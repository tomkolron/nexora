import Foundation
import Capacitor
import Network

/**
 * Capacitor plugin: NexoraLan (iOS)
 * Local-first UDP discovery + control via nexora-lan/1 protocol.
 */
@objc(NexoraLanPlugin)
public class NexoraLanPlugin: CAPPlugin {
    private let nexoraPort: UInt16 = 51999
    private let discoverIntervalMs: Double = 5000
    private let deviceTimeoutMs: Double = 10000
    private let cmdRetryCount = 3
    private let cmdRetryDelayMs: UInt64 = 150_000_000 // nanoseconds
    private let pingRetryCount = 3
    private let pingRetryDelayMs: UInt64 = 150_000_000

    private var transport: UdpTransport?
    private var auth: HmacAuth?
    private var discoveryTimer: Timer?
    private var userId: String?
    private var mqttSecret: String?
    private var discoveryActive = false

    private var knownDevices: [String: LanDevice] = [:]
    private var lastSeen: [String: Date] = [:]
    private var pendingResponses: [String: ([String: Any]) -> Void] = [:]
    private let pendingQueue = DispatchQueue(label: "com.nexora.lan.pending")

    deinit {
        stopDiscoveryInternal()
    }

    // MARK: - Discovery

    @objc func startDiscovery(_ call: CAPPluginCall) {
        guard let uid = call.getString("userId"),
              let secret = call.getString("mqttSecret"),
              !uid.isEmpty, !secret.isEmpty else {
            call.reject("Missing userId or mqttSecret")
            return
        }

        userId = uid
        mqttSecret = secret
        auth = HmacAuth(mqttSecret: secret)

        if transport == nil {
            let t = UdpTransport()
            t.onPacket = { [weak self] host, port, data in
                self?.handleIncomingPacket(host: host, port: port, data: data)
            }
            t.start(port: 0)
            transport = t
        }

        discoveryActive = true
        DispatchQueue.main.async { [weak self] in
            self?.startDiscoveryLoop()
        }
        call.resolve()
    }

    @objc func stopDiscovery(_ call: CAPPluginCall) {
        stopDiscoveryInternal()
        call.resolve()
    }

    private func stopDiscoveryInternal() {
        discoveryActive = false
        discoveryTimer?.invalidate()
        discoveryTimer = nil
        transport?.stop()
        transport = nil
        auth = nil
        knownDevices.removeAll()
        lastSeen.removeAll()
        pendingQueue.sync { pendingResponses.removeAll() }
    }

    private func startDiscoveryLoop() {
        if !discoveryActive { return }
        sendDiscoverBroadcast()

        // Timeout check
        let now = Date()
        let lost = lastSeen.filter { now.timeIntervalSince($0.value) * 1000 > deviceTimeoutMs }.keys
        for did in lost {
            lastSeen.removeValue(forKey: did)
            if knownDevices.removeValue(forKey: did) != nil {
                notifyDeviceLost(deviceId: did)
            }
        }

        discoveryTimer = Timer.scheduledTimer(withTimeInterval: discoverIntervalMs / 1000, repeats: false) { [weak self] _ in
            self?.startDiscoveryLoop()
        }
    }

    private func sendDiscoverBroadcast() {
        guard let uid = userId else { return }
        let id = UUID().uuidString.prefix(12)
        let ts = Int(Date().timeIntervalSince1970)
        let json: [String: Any] = [
            "v": 1, "t": "DISCOVER", "uid": uid,
            "id": String(id), "ts": ts, "body": [:]
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: json) else { return }
        transport?.send(host: "255.255.255.255", port: nexoraPort, data: data) { _ in }
    }

    // MARK: - Commands

    @objc func sendCommand(_ call: CAPPluginCall) {
        guard let deviceId = call.getString("deviceId"),
              let ip = call.getString("ip"),
              let key = call.getString("key"),
              let payload = call.getString("payload"),
              let authLocal = auth else {
            call.reject("Missing parameters or not initialized")
            return
        }
        let port = UInt16(call.getInt("port") ?? Int(nexoraPort))

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var ok = false
            var lastRtt: Int = -1
            for attempt in 0..<self?.cmdRetryCount ?? 1 {
                if let result = self?.doSendCommand(ip: ip, port: port, deviceId: deviceId, key: key, payload: payload, auth: authLocal) {
                    if result.ok {
                        ok = true
                        lastRtt = result.rttMs
                        break
                    }
                }
                if attempt < (self?.cmdRetryCount ?? 1) - 1 {
                    usleep(self?.cmdRetryDelayMs ?? 150_000_000)
                }
            }
            call.resolve(["ok": ok, "rttMs": lastRtt])
        }
    }

    private func doSendCommand(ip: String, port: UInt16, deviceId: String, key: String, payload: String, auth: HmacAuth) -> CommandResult? {
        let id = UUID().uuidString.prefix(16)
        let ts = Int(Date().timeIntervalSince1970)
        var json: [String: Any] = [
            "v": 1, "t": "CMD", "did": deviceId,
            "uid": userId ?? "", "id": String(id), "ts": ts,
            "body": ["key": key, "payload": payload]
        ]
        guard let mac = auth.computeMac(json: json) else { return nil }
        json["mac"] = mac
        guard let data = try? JSONSerialization.data(withJSONObject: json) else { return nil }

        let sendTime = Date()
        let sem = DispatchSemaphore(value: 0)
        var ackObj: [String: Any]?

        pendingQueue.sync {
            pendingResponses[String(id)] = { obj in
                ackObj = obj
                sem.signal()
            }
        }

        transport?.send(host: ip, port: port, data: data) { _ in }
        let timeout = DispatchTime.now() + .milliseconds(500)
        let result = sem.wait(timeout: timeout)

        pendingQueue.sync {
            pendingResponses.removeValue(forKey: String(id))
        }

        let rtt = Int(Date().timeIntervalSince(sendTime) * 1000)
        guard result == .success, let ack = ackObj else { return nil }
        let ok = (ack["body"] as? [String: Any])?["ok"] as? Bool ?? false
        return CommandResult(ok: ok, rttMs: rtt)
    }

    // MARK: - Ping

    @objc func ping(_ call: CAPPluginCall) {
        guard let deviceId = call.getString("deviceId"),
              let ip = call.getString("ip"),
              let authLocal = auth else {
            call.reject("Missing parameters or not initialized")
            return
        }
        let port = UInt16(call.getInt("port") ?? Int(nexoraPort))

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var lastResult: PingResult?
            for attempt in 0..<self?.pingRetryCount ?? 1 {
                if let result = self?.doPing(ip: ip, port: port, deviceId: deviceId, auth: authLocal) {
                    lastResult = result
                    break
                }
                if attempt < (self?.pingRetryCount ?? 1) - 1 {
                    usleep(self?.pingRetryDelayMs ?? 150_000_000)
                }
            }
            if let res = lastResult {
                call.resolve(["rttMs": res.rttMs, "fw": res.fw, "uptime": res.uptime])
            } else {
                call.reject("Ping failed")
            }
        }
    }

    private func doPing(ip: String, port: UInt16, deviceId: String, auth: HmacAuth) -> PingResult? {
        let id = UUID().uuidString.prefix(16)
        let ts = Int(Date().timeIntervalSince1970)
        var json: [String: Any] = [
            "v": 1, "t": "PING", "did": deviceId,
            "uid": userId ?? "", "id": String(id), "ts": ts,
            "body": [:]
        ]
        guard let mac = auth.computeMac(json: json) else { return nil }
        json["mac"] = mac
        guard let data = try? JSONSerialization.data(withJSONObject: json) else { return nil }

        let start = Date()
        let sem = DispatchSemaphore(value: 0)
        var pongObj: [String: Any]?

        pendingQueue.sync {
            pendingResponses[String(id)] = { obj in
                pongObj = obj
                sem.signal()
            }
        }

        transport?.send(host: ip, port: port, data: data) { _ in }

        let timeout = DispatchTime.now() + .milliseconds(500)
        let result = sem.wait(timeout: timeout)

        pendingQueue.sync {
            pendingResponses.removeValue(forKey: String(id))
        }

        let rtt = Int(Date().timeIntervalSince(start) * 1000)
        guard result == .success, let pong = pongObj,
              let body = pong["body"] as? [String: Any] else {
            return nil
        }
        return PingResult(
            rttMs: rtt,
            fw: body["fw"] as? String ?? "",
            uptime: body["uptime"] as? Int ?? 0
        )
    }

    // MARK: - Packet handling

    private func handleIncomingPacket(host: String, port: Int, data: Data) {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = obj["t"] as? String else { return }

        switch type {
        case "ACK", "PONG":
            if let msgId = obj["id"] as? String {
                pendingQueue.sync {
                    if let handler = pendingResponses.removeValue(forKey: msgId) {
                        handler(obj)
                    }
                }
            }
        case "ANNOUNCE":
            handleAnnounce(obj)
        case "STATE":
            handleState(obj)
        default:
            break
        }
    }

    private func handleAnnounce(_ obj: [String: Any]) {
        guard let did = obj["did"] as? String, !did.isEmpty,
              let body = obj["body"] as? [String: Any] else { return }
        let device = LanDevice(
            deviceId: did,
            ip: body["ip"] as? String ?? "",
            port: body["port"] as? Int ?? Int(nexoraPort),
            fw: body["fw"] as? String ?? "",
            caps: body["caps"] as? String ?? "",
            name: body["name"] as? String ?? String(did.prefix(8))
        )
        let isNew = knownDevices[did] == nil
        knownDevices[did] = device
        lastSeen[did] = Date()
        if isNew { notifyDeviceFound(device) }
    }

    private func handleState(_ obj: [String: Any]) {
        guard let did = obj["did"] as? String,
              let body = obj["body"] as? [String: Any],
              let entries = body["entries"] as? [String: String] else { return }
        notifyListeners("stateUpdate", data: ["deviceId": did, "entries": entries])
    }

    // MARK: - JS events

    private func notifyDeviceFound(_ device: LanDevice) {
        notifyListeners("deviceFound", data: [
            "deviceId": device.deviceId,
            "ip": device.ip,
            "port": device.port,
            "fw": device.fw,
            "caps": device.caps,
            "name": device.name,
        ])
    }

    private func notifyDeviceLost(deviceId: String) {
        notifyListeners("deviceLost", data: ["deviceId": deviceId])
    }

    private struct CommandResult {
        let ok: Bool
        let rttMs: Int
    }
    private struct PingResult {
        let rttMs: Int
        let fw: String
        let uptime: Int
    }
}
