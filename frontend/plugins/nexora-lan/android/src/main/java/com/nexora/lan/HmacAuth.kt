package com.nexora.lan

import android.util.Base64
import org.json.JSONObject
import java.security.spec.KeySpec
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * HMAC-SHA256 authentication for the nexora-lan/1 protocol.
 *
 * Per-device key derivation:
 *   device_key = HKDF-SHA256(ikm = mqtt_secret, salt = "", info = device_id, length = 32)
 *
 * MAC computation:
 *   mac = Base64(HMAC-SHA256(device_key, "v|t|did|uid|id|ts|body_json"))
 *
 * Uses only Android/JVM stdlib:
 *   - HKDF: manual extract+expand via HMAC-SHA256
 *   - HMAC: javax.crypto.Mac
 */
class HmacAuth(private val mqttSecret: String) {

    private val keyCache = mutableMapOf<String, ByteArray>()

    /** Derive (or retrieve cached) per-device key. */
    fun getDeviceKey(deviceId: String): ByteArray {
        return keyCache.getOrPut(deviceId) {
            hkdfSha256(
                ikm = mqttSecret.toByteArray(Charsets.UTF_8),
                salt = ByteArray(32) { 0 },
                info = deviceId.toByteArray(Charsets.UTF_8),
                okmLen = 32
            )
        }
    }

    /**
     * Compute the MAC string for a JSON payload.
     * `jsonObj` must contain v, t, did, uid, id, ts, body (but NOT mac).
     */
    fun computeMac(jsonObj: JSONObject): String {
        val v  = jsonObj.optInt("v", 1)
        val t  = jsonObj.optString("t", "")
        val did = jsonObj.optString("did", "")
        val uid = jsonObj.optString("uid", "")
        val id  = jsonObj.optString("id", "")
        val ts  = jsonObj.optLong("ts", 0)
        val body = jsonObj.optJSONObject("body")?.toString() ?: "{}"

        val payload = "$v|$t|$did|$uid|$id|$ts|$body"
        val deviceId = did
        val key = getDeviceKey(deviceId)
        val mac = hmacSha256(key, payload.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(mac, Base64.NO_WRAP)
    }

    // ── HKDF-SHA256 (manual, stdlib only) ─────────────────────────────────────

    private fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray, okmLen: Int): ByteArray {
        // Extract: PRK = HMAC-SHA256(salt, ikm)
        val prk = hmacSha256(salt, ikm)

        // Expand: for 32 bytes we need one block.
        // T(1) = HMAC-SHA256(PRK, info || 0x01)
        val input = ByteArray(info.size + 1)
        System.arraycopy(info, 0, input, 0, info.size)
        input[info.size] = 0x01

        return hmacSha256(prk, input).copyOf(okmLen)
    }

    private fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }
}
