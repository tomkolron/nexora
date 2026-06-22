import Foundation
import CryptoKit

/**
 * HMAC-SHA256 authentication for nexora-lan/1 (iOS).
 *
 * Per-device key: HKDF-SHA256(ikm=mqttSecret, salt=zeros, info=deviceId)
 * MAC: Base64(HMAC-SHA256(deviceKey, "v|t|did|uid|id|ts|body_json"))
 */
class HmacAuth {
    private let mqttSecret: String
    private var keyCache: [String: Data] = [:]

    init(mqttSecret: String) {
        self.mqttSecret = mqttSecret
    }

    func deviceKey(deviceId: String) -> Data {
        if let cached = keyCache[deviceId] { return cached }
        let ikm = Data(mqttSecret.utf8)
        let salt = Data(count: 32)
        let info = Data(deviceId.utf8)
        let key = hkdfSha256(ikm: ikm, salt: salt, info: info, length: 32)
        keyCache[deviceId] = key
        return key
    }

    func computeMac(json: [String: Any]) -> String? {
        guard let v = json["v"] as? Int,
              let t = json["t"] as? String,
              let did = json["did"] as? String,
              let uid = json["uid"] as? String,
              let id = json["id"] as? String,
              let ts = json["ts"] as? Int,
              let body = json["body"] else { return nil }

        let bodyData = try? JSONSerialization.data(withJSONObject: body, options: .sortedKeys)
        let bodyStr = bodyData.flatMap { String(data: $0, encoding: .utf8) } ?? "{}"

        let payload = "\(v)|\(t)|\(did)|\(uid)|\(id)|\(ts)|\(bodyStr)"
        let key = deviceKey(deviceId: did)
        let mac = hmacSha256(key: key, data: Data(payload.utf8))
        return mac.base64EncodedString()
    }

    // MARK: - HKDF-SHA256 via CryptoKit
    private func hkdfSha256(ikm: Data, salt: Data, info: Data, length: Int) -> Data {
        let prk = HMAC<SHA256>.authenticationCode(for: ikm, using: .init(data: salt))
        let prkData = Data(prk)
        var t = Data()
        var okm = Data()
        var counter: UInt8 = 1
        while okm.count < length {
            var input = t
            input.append(contentsOf: info)
            input.append(counter)
            t = Data(HMAC<SHA256>.authenticationCode(for: input, using: .init(data: prkData)))
            okm.append(t)
            counter += 1
        }
        return okm.prefix(length)
    }

    // MARK: - HMAC-SHA256 via CryptoKit (replaces CommonCrypto usage)
    private func hmacSha256(key: Data, data: Data) -> Data {
        let code = HMAC<SHA256>.authenticationCode(for: data, using: .init(data: key))
        return Data(code)
    }
}
