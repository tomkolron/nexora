package com.nexora.widget

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.util.Base64
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.util.UUID
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Sends a command straight to a device over the home Wi-Fi, the way the app's
 * LAN transport does (app/src-tauri/src/plugins/lan.rs, firmware NexoraLan.cpp):
 * a CMD signed with a per-device key, answered by a signed ACK.
 */
object LanClient {
    const val PORT = 51999
    private const val REPLY_TIMEOUT_MS = 400
    private const val ATTEMPTS = 2

    fun onWifi(ctx: Context): Boolean {
        val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
            return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
        }
        @Suppress("DEPRECATION")
        return cm.activeNetworkInfo?.type == ConnectivityManager.TYPE_WIFI
    }

    /** True once the device acknowledged the command. Blocks; call off the main thread. */
    fun send(
        homeId: String,
        secret: String,
        deviceId: String,
        ep: Endpoint,
        key: String,
        payload: String,
    ): Boolean {
        val auth = LanAuth(secret)
        repeat(ATTEMPTS) {
            try {
                if (attempt(auth, homeId, deviceId, ep, key, payload)) return true
            } catch (e: Exception) {
                // Unreachable address, no route, … — the cloud takes over.
            }
        }
        return false
    }

    private fun attempt(auth: LanAuth, homeId: String, deviceId: String, ep: Endpoint, key: String, payload: String): Boolean {
        val id = UUID.randomUUID().toString().replace("-", "").take(16)
        val ts = System.currentTimeMillis() / 1000
        val packet = auth.command(homeId, deviceId, id, ts, key, payload).toByteArray(Charsets.UTF_8)

        DatagramSocket().use { socket ->
            socket.send(DatagramPacket(packet, packet.size, InetAddress.getByName(ep.ip), ep.port))
            val deadline = System.currentTimeMillis() + REPLY_TIMEOUT_MS
            val buf = ByteArray(2048)
            while (true) {
                val left = deadline - System.currentTimeMillis()
                if (left <= 0) break
                socket.soTimeout = left.toInt()
                val reply = DatagramPacket(buf, buf.size)
                try {
                    socket.receive(reply)
                } catch (e: SocketTimeoutException) {
                    break
                }
                val obj = try {
                    JSONObject(String(reply.data, 0, reply.length, Charsets.UTF_8))
                } catch (e: Exception) {
                    continue
                }
                if (obj.optString("t") == "ACK" && obj.optString("id") == id && auth.verifyAck(obj)) {
                    return obj.optJSONObject("body")?.optBoolean("ok", false) ?: false
                }
            }
        }
        return false
    }
}

/**
 * The nexora-lan/1 signature: base64(HMAC-SHA256(key, "v|t|did|uid|id|ts|body"))
 * where key = HKDF-SHA256(secret, zero salt, info = device id). `body` is the
 * compact JSON the firmware's ArduinoJson writes, so it is built by hand here:
 * Android's JSONObject would escape "/" and break the signature.
 */
class LanAuth(private val secret: String) {

    fun command(homeId: String, deviceId: String, id: String, ts: Long, key: String, payload: String): String {
        val body = "{\"key\":${quote(key)},\"payload\":${quote(payload)}}"
        val mac = mac(1, "CMD", deviceId, homeId, id, ts, body)
        return "{\"v\":1,\"t\":\"CMD\",\"did\":${quote(deviceId)},\"uid\":${quote(homeId)},\"id\":${quote(id)}," +
            "\"ts\":$ts,\"body\":$body,\"mac\":${quote(mac)}}"
    }

    /** The firmware's ACK body is {"id":…,"ok":…}, in that order. */
    fun verifyAck(ack: JSONObject): Boolean {
        val claimed = ack.optString("mac").takeIf { it.isNotEmpty() } ?: return false
        val b = ack.optJSONObject("body") ?: return false
        val body = "{\"id\":${quote(b.optString("id"))},\"ok\":${b.optBoolean("ok")}}"
        val expected = mac(
            ack.optInt("v", 1), ack.optString("t"), ack.optString("did"), ack.optString("uid"),
            ack.optString("id"), ack.optLong("ts"), body,
        )
        return java.security.MessageDigest.isEqual(expected.toByteArray(), claimed.toByteArray())
    }

    fun mac(v: Int, t: String, did: String, uid: String, id: String, ts: Long, body: String): String {
        val signed = "$v|$t|$did|$uid|$id|$ts|$body".toByteArray(Charsets.UTF_8)
        return Base64.encodeToString(hmac(deviceKey(did), signed), Base64.NO_WRAP)
    }

    /** HKDF-SHA256 with a 32-byte zero salt; one block is all 32 bytes need. */
    fun deviceKey(deviceId: String): ByteArray {
        val prk = hmac(ByteArray(32), secret.toByteArray(Charsets.UTF_8))
        return hmac(prk, deviceId.toByteArray(Charsets.UTF_8) + byteArrayOf(1))
    }

    private fun hmac(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    companion object {
        /** A JSON string literal as ArduinoJson writes it. */
        fun quote(s: String): String {
            val out = StringBuilder(s.length + 2).append('"')
            for (c in s) {
                when (c) {
                    '"' -> out.append("\\\"")
                    '\\' -> out.append("\\\\")
                    '\n' -> out.append("\\n")
                    '\r' -> out.append("\\r")
                    '\t' -> out.append("\\t")
                    '\b' -> out.append("\\b")
                    '\u000C' -> out.append("\\f")
                    else -> if (c < ' ') out.append(String.format("\\u%04x", c.code)) else out.append(c)
                }
            }
            return out.append('"').toString()
        }
    }
}
