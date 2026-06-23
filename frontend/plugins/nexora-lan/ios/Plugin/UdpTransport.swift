import Foundation
import Network

/**
 * UDP transport using Network.framework NWConnection.
 * Supports send and receive on a shared UDP socket bound to an ephemeral port.
 */
class UdpTransport {
    private var listener: NWListener?
    private let receiveQueue = DispatchQueue(label: "com.nexora.lan.udp", qos: .userInitiated)

    var onPacket: ((String, Int, Data) -> Void)?

    func start(port: UInt16 = 0) {
        guard let port = NWEndpoint.Port(rawValue: port) else {
            print("[UdpTransport] invalid port: \(port)")
            return
        }
        do {
            listener = try NWListener(using: .udp, on: port)
        } catch {
            print("[UdpTransport] failed to create listener: \(error)")
            return
        }
        listener?.stateUpdateHandler = { state in
            switch state {
            case .ready: break
            case .failed(let err):
                print("[UdpTransport] listener failed: \(err)")
            default: break
            }
        }
        listener?.newConnectionHandler = { [weak self] conn in
            self?.receive(from: conn)
        }
        listener?.start(queue: receiveQueue)
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }

    func send(host: String, port: UInt16, data: Data, completion: @escaping (Error?) -> Void) {
        guard let endpointPort = NWEndpoint.Port(rawValue: port) else {
            completion(NSError(domain: "UdpTransport", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid port"]))
            return
        }
        let endpoint = NWEndpoint.hostPort(host: .init(host), port: endpointPort)
        let conn = NWConnection(to: endpoint, using: .udp)
        conn.stateUpdateHandler = { state in
            switch state {
            case .ready:
                conn.send(content: data, completion: .contentProcessed { error in
                    completion(error)
                    conn.cancel()
                })
            case .failed(let error):
                completion(error)
                conn.cancel()
            default:
                break
            }
        }
        conn.start(queue: receiveQueue)
    }

    func receive(from conn: NWConnection) {
        conn.receiveMessage { [weak self] data, _, isComplete, error in
            if let data = data, let endpoint = conn.currentPath?.remoteEndpoint {
                if case .hostPort(let host, let port) = endpoint {
                    let hostStr = host.debugDescription.trimmingCharacters(in: .punctuationCharacters)
                    DispatchQueue.main.async {
                        self?.onPacket?(hostStr, Int(port.rawValue), data)
                    }
                }
            }
            if error == nil && !isComplete {
                self?.receive(from: conn)
            }
        }
    }
}
