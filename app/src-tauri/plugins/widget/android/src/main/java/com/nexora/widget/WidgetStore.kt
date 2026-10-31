package com.nexora.widget

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** One light on the widget. `on` is null until a state is known. */
data class Light(
    val id: String,
    val name: String,
    val room: String,
    val kind: String,
    val deviceId: String?,
    val cmdKey: String?,
    val on: Boolean?,
    val canControl: Boolean,
) {
    /** The command payload that switches this light, as the dashboard sends it. */
    fun payload(on: Boolean): String = when (kind) {
        "dimmer" -> if (on) "100" else "0"
        else -> if (on) "ON" else "OFF"
    }

    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("name", name)
        .put("room", room)
        .put("kind", kind)
        .put("deviceId", deviceId ?: JSONObject.NULL)
        .put("cmdKey", cmdKey ?: JSONObject.NULL)
        .put("on", on ?: JSONObject.NULL)
        .put("canControl", canControl)

    companion object {
        fun fromJson(o: JSONObject): Light = Light(
            id = o.getString("id"),
            name = o.optString("name"),
            room = o.optString("room"),
            kind = o.optString("kind", "toggle"),
            deviceId = o.optStringOrNull("deviceId"),
            cmdKey = o.optStringOrNull("cmdKey"),
            on = if (o.isNull("on") || !o.has("on")) null else o.optBoolean("on"),
            canControl = o.optBoolean("canControl", true),
        )
    }
}

data class Endpoint(val ip: String, val port: Int)

/** Everything the widget knows, kept in the app's private storage. */
data class WidgetState(
    /** The API base, e.g. https://mqtt.trackbudget.app/api. */
    val apiUrl: String?,
    /** The app's session token; null when signed out. */
    val token: String?,
    /** The home the lights belong to: the LAN `uid`. */
    val homeId: String?,
    /** The home's LAN secret, which signs commands sent over the home Wi-Fi. */
    val lanSecret: String?,
    val lights: List<Light>,
    /** Last-known LAN address of each device, by device id. */
    val endpoints: Map<String, Endpoint>,
    /** The cloud refused the token: the app has to sign in again. */
    val signedOut: Boolean,
) {
    val canReachCloud get() = apiUrl != null && token != null && !signedOut
    val canReachLan get() = homeId != null && lanSecret != null

    fun toJson(): JSONObject {
        val eps = JSONObject()
        endpoints.forEach { (id, ep) -> eps.put(id, JSONObject().put("ip", ep.ip).put("port", ep.port)) }
        return JSONObject()
            .put("apiUrl", apiUrl ?: JSONObject.NULL)
            .put("token", token ?: JSONObject.NULL)
            .put("homeId", homeId ?: JSONObject.NULL)
            .put("lanSecret", lanSecret ?: JSONObject.NULL)
            .put("lights", JSONArray(lights.map { it.toJson() }))
            .put("endpoints", eps)
            .put("signedOut", signedOut)
    }

    /**
     * This state with the app's update applied. Keys the update leaves out
     * keep their value; a light the update lists keeps the state the widget
     * already knew for it.
     */
    fun merge(update: JSONObject): WidgetState {
        var next = this
        if (update.has("apiUrl")) next = next.copy(apiUrl = update.optStringOrNull("apiUrl"))
        if (update.has("token")) {
            val token = update.optStringOrNull("token")
            next = next.copy(token = token, signedOut = token == null)
        }
        if (update.has("homeId")) next = next.copy(homeId = update.optStringOrNull("homeId"))
        if (update.has("lanSecret")) next = next.copy(lanSecret = update.optStringOrNull("lanSecret"))
        update.optJSONArray("lights")?.let { arr ->
            val known = lights.associateBy { it.id }
            val picked = (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                val fresh = Light.fromJson(o)
                val old = known[fresh.id]
                fresh.copy(
                    deviceId = fresh.deviceId ?: old?.deviceId,
                    cmdKey = fresh.cmdKey ?: old?.cmdKey,
                    on = if (o.has("on")) fresh.on else old?.on,
                    canControl = if (o.has("canControl")) fresh.canControl else old?.canControl ?: true,
                )
            }
            next = next.copy(lights = picked.take(MAX_LIGHTS))
        }
        update.optJSONObject("endpoints")?.let { eps ->
            val merged = endpoints.toMutableMap()
            eps.keys().forEach { id ->
                val ep = eps.optJSONObject(id)
                if (ep == null) merged.remove(id) else merged[id] = Endpoint(ep.getString("ip"), ep.optInt("port", LanClient.PORT))
            }
            next = next.copy(endpoints = merged)
        }
        return next
    }

    /**
     * The cloud's answer for the picked lights. Lights it left out are gone
     * or hidden from this member now, so the widget drops them too.
     */
    fun withServerLights(server: List<Light>): WidgetState {
        val byId = server.associateBy { it.id }
        return copy(lights = lights.mapNotNull { byId[it.id] }, signedOut = false)
    }

    fun withLight(id: String, change: (Light) -> Light): WidgetState =
        copy(lights = lights.map { if (it.id == id) change(it) else it })

    companion object {
        const val MAX_LIGHTS = 6
        val EMPTY = WidgetState(null, null, null, null, emptyList(), emptyMap(), false)

        fun fromJson(o: JSONObject): WidgetState {
            val arr = o.optJSONArray("lights") ?: JSONArray()
            val eps = o.optJSONObject("endpoints") ?: JSONObject()
            val endpoints = mutableMapOf<String, Endpoint>()
            eps.keys().forEach { id ->
                eps.optJSONObject(id)?.let { endpoints[id] = Endpoint(it.getString("ip"), it.optInt("port", LanClient.PORT)) }
            }
            return WidgetState(
                apiUrl = o.optStringOrNull("apiUrl"),
                token = o.optStringOrNull("token"),
                homeId = o.optStringOrNull("homeId"),
                lanSecret = o.optStringOrNull("lanSecret"),
                lights = (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(Light::fromJson) },
                endpoints = endpoints,
                signedOut = o.optBoolean("signedOut", false),
            )
        }
    }
}

/** Reads and writes the widget's state. Every change goes through [update]. */
object WidgetStore {
    private const val PREFS = "nexora_widget"
    private const val KEY = "state"
    private val lock = Any()

    fun load(ctx: Context): WidgetState = synchronized(lock) {
        val raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)
            ?: return WidgetState.EMPTY
        try {
            WidgetState.fromJson(JSONObject(raw))
        } catch (e: Exception) {
            WidgetState.EMPTY
        }
    }

    fun update(ctx: Context, change: (WidgetState) -> WidgetState): WidgetState = synchronized(lock) {
        val next = change(load(ctx))
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY, next.toJson().toString())
            .apply()
        next
    }
}

internal fun JSONObject.optStringOrNull(key: String): String? =
    if (!has(key) || isNull(key)) null else optString(key).takeIf { it.isNotEmpty() }
