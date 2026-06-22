package com.nexora.lan

import android.annotation.SuppressLint
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.net.InetAddress
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Capacitor plugin for local-first UDP device discovery and control.
 * Implements the nexora-lan/1 protocol with HMAC-SHA256 authentication.
 *
 * Key design decisions:
 * - UDP broadcast (not mDNS) is primary for discovery on mobile; mDNS multicast is unreliable
 *   across Android vendors.
 * - All crypto (HKDF + HMAC) uses Android stdlib only; no third-party crypto libraries.
 * - Retry (3x, 150ms) is handled natively for CMD and PING so we don't pay the JS-bridge
 *   round-trip latency on every retry.
 * - Native-to-JS events flow through Capacitor's notifyListeners() for deviceFound,
 *   deviceLost, and stateUpdate.
 */
@SuppressLint("MissingPermission")
@CapacitorPlugin(name = "NexoraLan")
class NexoraLanPlugin : Plugin() {

    companion object {
        private const val TAG = "NexoraLan"
        private const val NEXORA_PORT = 51999
        private const val BROADCAST_ADDR = "255.255.255.255"
        private const val DISCOVER_INTERVAL_MS = 5000L
        private const val DEVICE_TIMEOUT_MS = 10000L
        private const val CMD_RETRY_COUNT = 3
        private const val CMD_RETRY_DELAY_MS = 150L
        private const val PING_RETRY_COUNT = 3
        private const val PING_RETRY_DELAY_MS = 150L
    }

    private val pluginScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val handler = Handler(Looper.getMainLooper())

    private var transport: UdpTransport? = null
    private var auth: HmacAuth? = null
    private var discoveryRunnable: Runnable? = null
    private var userId: String? = null
    private var mqttSecret: String? = null
    private var discoveryActive = false

    // deviceId -> LanDevice (last known good)
    private val knownDevices = mutableMapOf<String, LanDevice>()
    // deviceId -> lastSeenEpochMillis (for deviceLost timeout)
    private val lastSeen = mutableMapOf<String, Long>()
    // Pending command/pong response matchers keyed by message id
    private val pendingResponses = ConcurrentHashMap<String, CompletableDeferred<JSONObject>>()

    override fun handleOnDestroy() {
        super.handleOnDestroy()
        stopDiscoveryInternal()
        pluginScope.cancel()
    }

    // ── Discovery lifecycle ────────────────────────────────────────────────────

    @PluginMethod
    fun startDiscovery(call: PluginCall) {
        val uid = call.getString("userId")
        val secret = call.getString("mqttSecret")
        if (uid.isNullOrBlank() || secret.isNullOrBlank()) {
            call.reject("Missing userId or mqttSecret")
            return
        }

        userId = uid
        mqttSecret = secret
        auth = HmacAuth(secret)

        if (transport == null) {
            transport = UdpTransport().also { t ->
                t.onPacket = { addr, port, data ->
                    handleIncomingPacket(addr, port, data)
                }
                t.start(NEXORA_PORT)
            }
        }

        discoveryActive = true
        startDiscoveryLoop()
        call.resolve()
    }

    @PluginMethod
    fun stopDiscovery(call: PluginCall) {
        stopDiscoveryInternal()
        call.resolve()
    }

    private fun stopDiscoveryInternal() {
        discoveryActive = false
        discoveryRunnable?.let { handler.removeCallbacks(it) }
        discoveryRunnable = null
        transport?.stop()
        transport = null
        auth = null
        knownDevices.clear()
        lastSeen.clear()
        pendingResponses.clear()
    }

    private fun startDiscoveryLoop() {
        if (!discoveryActive) return
        val uid = userId ?: return

        val r = Runnable {
            if (!discoveryActive) return@Runnable
            try {
                sendDiscoverBroadcast(uid)
            } catch (e: Exception) {
                Log.w(TAG, "Discovery broadcast failed", e)
            }
            // Check for timed-out devices
            val now = System.currentTimeMillis()
            val lost = lastSeen.filter { (_, t) -> now - t > DEVICE_TIMEOUT_MS }.keys.toList()
            lost.forEach { did ->
                lastSeen.remove(did)
                if (knownDevices.remove(did) != null) {
                    notifyDeviceLost(did)
                }
            }
            // Schedule next
            handler.postDelayed(this, DISCOVER_INTERVAL_MS)
        }
        discoveryRunnable = r
        handler.postDelayed(r, 0) // immediate first broadcast
    }

    private fun sendDiscoverBroadcast(userId: String) {
        val id = UUID.randomUUID().toString().take(12)
        val ts = System.currentTimeMillis() / 1000
        val json = JSONObject().apply {
            put("v", 1)
            put("t", "DISCOVER")
            put("uid", userId)
            put("id", id)
            put("ts", ts)
            put("body", JSONObject())
        }.toString()
        transport?.send(BROADCAST_ADDR, NEXORA_PORT, json.toByteArray(Charsets.UTF_8))
    }

    // ── Incoming packet handling ───────────────────────────────────────────────

    private fun handleIncomingPacket(addr: InetAddress, port: Int, data: ByteArray) {
        val str = String(data, Charsets.UTF_8)
        val obj = try {
            JSONObject(str)
        } catch (_: Exception) {
            return
        }
        val type = obj.optString("t", "")

        // First, try to match ACK/PONG against pending commands
        when (type) {
            "ACK", "PONG" -> {
                val msgId = obj.optString("id", "")
                if (msgId.isNotEmpty()) {
                    pendingResponses.remove(msgId)?.complete(obj)
                }
            }
            "ANNOUNCE" -> handleAnnounce(obj)
            "STATE" -> handleState(obj)
            else -> Log.d(TAG, "Unknown packet type: $type")
        }
    }

    // ── Authenticated commands ─────────────────────────────────────────────────

    @PluginMethod
    fun sendCommand(call: PluginCall) {
        val deviceId = call.getString("deviceId") ?: run { call.reject("Missing deviceId"); return }
        val ip = call.getString("ip") ?: run { call.reject("Missing ip"); return }
        val port = call.getInt("port") ?: NEXORA_PORT
        val key = call.getString("key") ?: run { call.reject("Missing key"); return }
        val payload = call.getString("payload") ?: run { call.reject("Missing payload"); return }
        val authLocal = auth ?: run { call.reject("Not initialized"); return }

        pluginScope.launch {
            var lastRtt = -1L
            var ok = false

            for (attempt in 0 until CMD_RETRY_COUNT) {
                val result = try {
                    doSendCommand(ip, port, deviceId, key, payload, authLocal)
                } catch (e: Exception) {
                    Log.w(TAG, "CMD attempt $attempt failed", e)
                    null
                }
                if (result != null && result.ok) {
                    ok = true
                    lastRtt = result.rttMs
                    break
                }
                if (attempt < CMD_RETRY_COUNT - 1) {
                    kotlinx.coroutines.delay(CMD_RETRY_DELAY_MS.toLong())
                }
            }

            val res = JSObject().apply {
                put("ok", ok)
                put("rttMs", if (lastRtt >= 0) lastRtt else -1)
            }
            call.resolve(res)
        }
    }

    private suspend fun doSendCommand(
        ip: String, port: Int, deviceId: String,
        key: String, payload: String, authLocal: HmacAuth
    ): CommandResult? {
        val id = UUID.randomUUID().toString().take(16)
        val ts = System.currentTimeMillis() / 1000
        val bodyObj = JSONObject().apply {
            put("key", key)
            put("payload", payload)
        }
        val json = JSONObject().apply {
            put("v", 1)
            put("t", "CMD")
            put("did", deviceId)
            put("uid", userId ?: "")
            put("id", id)
            put("ts", ts)
            put("body", bodyObj)
        }
        val mac = authLocal.computeMac(json)
        json.put("mac", mac)

        val data = json.toString().toByteArray(Charsets.UTF_8)
        val t = transport ?: return null

        val deferred = CompletableDeferred<JSONObject>()
        pendingResponses[id] = deferred

        val sendTime = System.currentTimeMillis()
        try {
            t.send(ip, port, data)
            val response = withTimeoutOrNull(500) { deferred.await() }
            val rtt = System.currentTimeMillis() - sendTime
            if (response == null) return null
            val ok = response.optJSONObject("body")?.optBoolean("ok", false) ?: false
            return CommandResult(ok, rtt)
        } finally {
            pendingResponses.remove(id)
        }
    }

    // ── Ping ───────────────────────────────────────────────────────────────────

    @PluginMethod
    fun ping(call: PluginCall) {
        val deviceId = call.getString("deviceId") ?: run { call.reject("Missing deviceId"); return }
        val ip = call.getString("ip") ?: run { call.reject("Missing ip"); return }
        val port = call.getInt("port") ?: NEXORA_PORT
        val authLocal = auth ?: run { call.reject("Not initialized"); return }

        pluginScope.launch {
            var lastResult: PingResult? = null
            for (attempt in 0 until PING_RETRY_COUNT) {
                val result = try {
                    doPing(ip, port, deviceId, authLocal)
                } catch (e: Exception) {
                    Log.w(TAG, "PING attempt $attempt failed", e)
                    null
                }
                if (result != null) {
                    lastResult = result
                    break
                }
                if (attempt < PING_RETRY_COUNT - 1) {
                    kotlinx.coroutines.delay(PING_RETRY_DELAY_MS.toLong())
                }
            }

            if (lastResult != null) {
                val res = JSObject().apply {
                    put("rttMs", lastResult.rttMs)
                    put("fw", lastResult.fw)
                    put("uptime", lastResult.uptime)
                }
                call.resolve(res)
            } else {
                call.reject("Ping failed (all retries exhausted)")
            }
        }
    }

    private suspend fun doPing(ip: String, port: Int, deviceId: String, authLocal: HmacAuth): PingResult? {
        val id = UUID.randomUUID().toString().take(16)
        val ts = System.currentTimeMillis() / 1000
        val json = JSONObject().apply {
            put("v", 1)
            put("t", "PING")
            put("did", deviceId)
            put("uid", userId ?: "")
            put("id", id)
            put("ts", ts)
            put("body", JSONObject())
        }
        val mac = authLocal.computeMac(json)
        json.put("mac", mac)

        val data = json.toString().toByteArray(Charsets.UTF_8)
        val t = transport ?: return null

        val deferred = CompletableDeferred<JSONObject>()
        pendingResponses[id] = deferred

        val sendTime = System.currentTimeMillis()
        try {
            t.send(ip, port, data)
            val response = withTimeoutOrNull(500) { deferred.await() }
            val rtt = System.currentTimeMillis() - sendTime
            if (response == null) return null
            val body = response.optJSONObject("body") ?: return null
            return PingResult(
                rttMs = rtt,
                fw = body.optString("fw", ""),
                uptime = body.optLong("uptime", 0)
            )
        } finally {
            pendingResponses.remove(id)
        }
    }

    // ── ANNOUNCE / STATE events ────────────────────────────────────────────────

    private fun handleAnnounce(obj: JSONObject) {
        val did = obj.optString("did", "")
        if (did.isBlank()) return
        val body = obj.optJSONObject("body") ?: return

        val device = LanDevice(
            deviceId = did,
            ip = body.optString("ip", ""),
            port = body.optInt("port", NEXORA_PORT),
            fw = body.optString("fw", ""),
            caps = body.optString("caps", ""),
            name = body.optString("name", did.take(8))
        )

        val isNew = !knownDevices.containsKey(did)
        knownDevices[did] = device
        lastSeen[did] = System.currentTimeMillis()

        if (isNew) {
            notifyDeviceFound(device)
        }
    }

    private fun handleState(obj: JSONObject) {
        val did = obj.optString("did", "")
        if (did.isBlank()) return
        val body = obj.optJSONObject("body") ?: return
        val entriesObj = body.optJSONObject("entries") ?: return

        val entries = mutableMapOf<String, String>()
        val it = entriesObj.keys()
        while (it.hasNext()) {
            val k = it.next()
            entries[k] = entriesObj.optString(k, "")
        }

        val data = JSObject().apply {
            put("deviceId", did)
            val entriesJs = JSObject()
            entries.forEach { (k, v) -> entriesJs.put(k, v) }
            put("entries", entriesJs)
        }
        notifyListeners("stateUpdate", data)
    }

    // ── JS event helpers ───────────────────────────────────────────────────────

    private fun notifyDeviceFound(device: LanDevice) {
        val data = JSObject().apply {
            put("deviceId", device.deviceId)
            put("ip", device.ip)
            put("port", device.port)
            put("fw", device.fw)
            put("caps", device.caps)
            put("name", device.name)
        }
        handler.post { notifyListeners("deviceFound", data) }
    }

    private fun notifyDeviceLost(deviceId: String) {
        val data = JSObject().apply { put("deviceId", deviceId) }
        handler.post { notifyListeners("deviceLost", data) }
    }

    // Internal structs
    private data class CommandResult(val ok: Boolean, val rttMs: Long)
    private data class PingResult(val rttMs: Long, val fw: String, val uptime: Long)
}
