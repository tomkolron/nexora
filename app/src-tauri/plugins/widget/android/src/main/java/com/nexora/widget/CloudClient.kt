package com.nexora.widget

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/** The widget's cloud path: backend/src/widget.rs. Blocking; call off the main thread. */
object CloudClient {
    private const val TIMEOUT_MS = 5000

    sealed class Result<out T> {
        data class Ok<T>(val value: T) : Result<T>()
        /** The session expired or was revoked. */
        object SignedOut : Result<Nothing>()
        object Failed : Result<Nothing>()
    }

    /** The picked lights and commands as the server has them now. */
    fun lights(state: WidgetState): Result<Pair<List<Light>, List<Light>>> {
        val (cmds, lights) = state.lights.partition { it.isCommand }
        val ids = URLEncoder.encode(lights.joinToString(",") { it.id }, "UTF-8")
        val commands = URLEncoder.encode(cmds.joinToString(",") { it.id }, "UTF-8")
        return request(state, "GET", "/widget/lights?ids=$ids&commands=$commands", null) { body ->
            val obj = JSONObject(body)
            val arr = obj.getJSONArray("lights")
            val serverLights = (0 until arr.length()).map { i ->
                val o = arr.getJSONObject(i)
                Light(
                    id = o.getString("id"),
                    name = o.optString("name"),
                    room = o.optString("room"),
                    kind = o.optString("kind", "toggle"),
                    deviceId = o.optStringOrNull("device_id"),
                    cmdKey = o.optStringOrNull("cmd_key"),
                    on = if (o.isNull("on")) null else o.optBoolean("on"),
                    canControl = o.optBoolean("can_control", true),
                    value = o.optStringOrNull("value"),
                )
            }
            val carr = obj.optJSONArray("commands") ?: org.json.JSONArray()
            val serverCommands = (0 until carr.length()).map { i ->
                val o = carr.getJSONObject(i)
                Light(
                    id = o.getString("id"), name = o.optString("name"), room = "", kind = "command",
                    deviceId = null, cmdKey = null, on = null, canControl = true, type = Light.TYPE_COMMAND,
                    icon = o.optStringOrNull("icon"), color = o.optStringOrNull("color"),
                )
            }
            serverLights to serverCommands
        }
    }

    fun runCommand(state: WidgetState, id: String): Result<Unit> =
        request(state, "POST", "/widget/commands/${URLEncoder.encode(id, "UTF-8")}", "{}") {}

    fun setLight(state: WidgetState, id: String, on: Boolean): Result<Unit> =
        request(state, "POST", "/widget/lights/${URLEncoder.encode(id, "UTF-8")}", JSONObject().put("on", on).toString()) {}

    private fun <T> request(state: WidgetState, method: String, path: String, body: String?, parse: (String) -> T): Result<T> {
        val base = state.apiUrl?.trimEnd('/') ?: return Result.Failed
        val token = state.token ?: return Result.SignedOut
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(base + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = TIMEOUT_MS
                readTimeout = TIMEOUT_MS
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Accept", "application/json")
                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                }
            }
            when (val code = conn.responseCode) {
                401 -> Result.SignedOut
                in 200..299 -> Result.Ok(parse(conn.inputStream.bufferedReader().use { it.readText() }))
                else -> {
                    android.util.Log.w("NexoraWidget", "$method $path → $code")
                    Result.Failed
                }
            }
        } catch (e: Exception) {
            android.util.Log.w("NexoraWidget", "$method $path failed: $e")
            Result.Failed
        } finally {
            conn?.disconnect()
        }
    }
}
