package com.nexora.widget

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** One switch a command sends: what the widget needs to send it over the LAN. */
data class LanAction(
    /** The component it switches, so a light tile showing it can follow. */
    val componentId: String,
    val deviceId: String,
    val key: String,
    val payload: String,
    val on: Boolean,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("componentId", componentId)
        .put("deviceId", deviceId)
        .put("key", key)
        .put("payload", payload)
        .put("on", on)

    companion object {
        fun fromJson(o: JSONObject): LanAction = LanAction(
            componentId = o.optString("componentId"),
            deviceId = o.getString("deviceId"),
            key = o.getString("key"),
            payload = o.getString("payload"),
            on = o.optBoolean("on"),
        )
    }
}

/**
 * One tile on the widget: a light (`type` "light", `on` null until a state is
 * known; gauges and sensors are lights with a `value` instead) or a command
 * (`type` "command", run with each tap).
 */
data class Light(
    val id: String,
    val name: String,
    val room: String,
    val kind: String,
    val deviceId: String?,
    val cmdKey: String?,
    val on: Boolean?,
    val canControl: Boolean,
    val type: String = TYPE_LIGHT,
    /** Commands: their icon name and colour, as the app shows them. */
    val icon: String? = null,
    val color: String? = null,
    /** Commands: the switches the widget can send over the LAN itself. */
    val actions: List<LanAction> = emptyList(),
    /** Commands: every switch is in `actions`, so the LAN alone can run it. */
    val allLan: Boolean = false,
    /** Gauges and sensors: the last reading, labelled as the app shows it. */
    val value: String? = null,
) {
    val isCommand get() = type == TYPE_COMMAND
    val isReading get() = !isCommand && (kind == "gauge" || kind == "sensor")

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
        .put("type", type)
        .put("icon", icon ?: JSONObject.NULL)
        .put("color", color ?: JSONObject.NULL)
        .put("actions", JSONArray(actions.map { it.toJson() }))
        .put("allLan", allLan)
        .put("value", value ?: JSONObject.NULL)

    companion object {
        const val TYPE_LIGHT = "light"
        const val TYPE_COMMAND = "command"

        fun fromJson(o: JSONObject): Light {
            val arr = o.optJSONArray("actions") ?: JSONArray()
            return Light(
                id = o.getString("id"),
                name = o.optString("name"),
                room = o.optString("room"),
                kind = o.optString("kind", "toggle"),
                deviceId = o.optStringOrNull("deviceId"),
                cmdKey = o.optStringOrNull("cmdKey"),
                on = if (o.isNull("on") || !o.has("on")) null else o.optBoolean("on"),
                canControl = o.optBoolean("canControl", true),
                type = o.optString("type", TYPE_LIGHT),
                icon = o.optStringOrNull("icon"),
                color = o.optStringOrNull("color"),
                actions = (0 until arr.length()).mapNotNull { i ->
                    arr.optJSONObject(i)?.let { runCatching { LanAction.fromJson(it) }.getOrNull() }
                },
                allLan = o.optBoolean("allLan", false),
                value = o.optStringOrNull("value"),
            )
        }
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
    /** The owner's MQTT password: signs LAN commands to devices set up before device logins. */
    val lanSecret: String?,
    /** Each device's own LAN key, which signs commands sent to it over the home Wi-Fi. */
    val lanKeys: Map<String, String>,
    val lights: List<Light>,
    /** Last-known LAN address of each device, by device id. */
    val endpoints: Map<String, Endpoint>,
    /** The cloud refused the token: the app has to sign in again. */
    val signedOut: Boolean,
) {
    val canReachCloud get() = apiUrl != null && token != null && !signedOut
    val canReachLan get() = homeId != null && (lanSecret != null || lanKeys.isNotEmpty())

    /** The key `deviceId` signs with, as the app's LAN transport picks it (lan.rs secret_for). */
    fun keyFor(deviceId: String): String? = lanKeys[deviceId] ?: lanSecret

    fun toJson(): JSONObject {
        val eps = JSONObject()
        endpoints.forEach { (id, ep) -> eps.put(id, JSONObject().put("ip", ep.ip).put("port", ep.port)) }
        return JSONObject()
            .put("apiUrl", apiUrl ?: JSONObject.NULL)
            .put("token", token ?: JSONObject.NULL)
            .put("homeId", homeId ?: JSONObject.NULL)
            .put("lanSecret", lanSecret ?: JSONObject.NULL)
            .put("lanKeys", JSONObject(lanKeys))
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
        update.optJSONObject("lanKeys")?.let { next = next.copy(lanKeys = it.toStringMap()) }
        update.optJSONArray("lights")?.let { arr ->
            val known = lights.associateBy { it.id }
            val picked = (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                val fresh = Light.fromJson(o)
                val old = known[fresh.id]
                if (fresh.isCommand) return@mapNotNull fresh
                fresh.copy(
                    deviceId = fresh.deviceId ?: old?.deviceId,
                    cmdKey = fresh.cmdKey ?: old?.cmdKey,
                    on = if (o.has("on")) fresh.on else old?.on,
                    value = if (o.has("value")) fresh.value else old?.value,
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
     * The cloud's answer for the picked lights and commands. Ones it left out
     * are gone or hidden from this member now, so the widget drops them too.
     */
    fun withServer(serverLights: List<Light>, serverCommands: List<Light>): WidgetState {
        val lightsById = serverLights.associateBy { it.id }
        val commandsById = serverCommands.associateBy { it.id }
        return copy(
            lights = lights.mapNotNull { tile ->
                if (tile.isCommand) {
                    commandsById[tile.id]?.let { c -> tile.copy(name = c.name, icon = c.icon, color = c.color) }
                } else {
                    lightsById[tile.id]
                }
            },
            signedOut = false,
        )
    }

    /** Light tiles a command just switched follow it. */
    fun withCommandRun(actions: List<LanAction>): WidgetState {
        val target = actions.associate { it.componentId to it.on }
        return copy(lights = lights.map { t -> target[t.id]?.let { on -> if (t.isCommand) t else t.copy(on = on) } ?: t })
    }

    fun withLight(id: String, change: (Light) -> Light): WidgetState =
        copy(lights = lights.map { if (it.id == id) change(it) else it })

    companion object {
        const val MAX_LIGHTS = 4
        val EMPTY = WidgetState(null, null, null, null, emptyMap(), emptyList(), emptyMap(), false)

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
                lanKeys = o.optJSONObject("lanKeys")?.toStringMap() ?: emptyMap(),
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

internal fun JSONObject.toStringMap(): Map<String, String> {
    val out = mutableMapOf<String, String>()
    keys().forEach { k -> optStringOrNull(k)?.let { out[k] = it } }
    return out
}

internal fun JSONObject.optStringOrNull(key: String): String? =
    if (!has(key) || isNull(key)) null else optString(key).takeIf { it.isNotEmpty() }
