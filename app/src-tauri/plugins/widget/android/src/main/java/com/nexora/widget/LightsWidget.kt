package com.nexora.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.RemoteViews
import java.util.Collections
import java.util.concurrent.Executors

/**
 * The home-screen widget: up to eight lights the user picked in the app, each a
 * tap to switch. A tap goes over the home Wi-Fi when the phone is on it and
 * knows where the device is, and through the cloud otherwise or when that
 * fails. Gauges and sensors show their last reading; tapping one reads again.
 * States come from the cloud (on placement, every 30 minutes, when the app
 * hands over new settings, and on a tap on a reading).
 */
class LightsWidget : AppWidgetProvider() {

    override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) {
        render(ctx)
        inBackground { refreshNow(ctx) }
    }

    override fun onReceive(ctx: Context, intent: Intent) {
        super.onReceive(ctx, intent)
        when (intent.action) {
            ACTION_TOGGLE -> {
                val id = intent.getStringExtra(EXTRA_LIGHT) ?: return
                inBackground { toggleNow(ctx.applicationContext, id) }
            }
            ACTION_REFRESH -> inBackground { refreshNow(ctx.applicationContext) }
        }
    }

    /** Runs `work` on the widget's thread, keeping the receiver alive until it ends. */
    private fun inBackground(work: () -> Unit) {
        val pending = goAsync()
        worker.execute {
            try {
                work()
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        private const val ACTION_TOGGLE = "com.nexora.widget.TOGGLE"
        private const val ACTION_REFRESH = "com.nexora.widget.REFRESH"
        private const val EXTRA_LIGHT = "light"

        /** One thread: taps and refreshes never interleave their state writes. */
        private val worker = Executors.newSingleThreadExecutor()

        /** Lights with a command on its way. In memory: a restart clears them. */
        private val sending: MutableSet<String> = Collections.synchronizedSet(mutableSetOf())

        /** A short line under the title, e.g. why the last tap failed. */
        @Volatile private var notice: String? = null

        private val SLOTS = intArrayOf(
            R.id.nexora_widget_slot0, R.id.nexora_widget_slot1, R.id.nexora_widget_slot2, R.id.nexora_widget_slot3,
            R.id.nexora_widget_slot4, R.id.nexora_widget_slot5, R.id.nexora_widget_slot6, R.id.nexora_widget_slot7,
        )
        private val NAMES = intArrayOf(
            R.id.nexora_widget_name0, R.id.nexora_widget_name1, R.id.nexora_widget_name2, R.id.nexora_widget_name3,
            R.id.nexora_widget_name4, R.id.nexora_widget_name5, R.id.nexora_widget_name6, R.id.nexora_widget_name7,
        )
        private val ICONS = intArrayOf(
            R.id.nexora_widget_icon0, R.id.nexora_widget_icon1, R.id.nexora_widget_icon2, R.id.nexora_widget_icon3,
            R.id.nexora_widget_icon4, R.id.nexora_widget_icon5, R.id.nexora_widget_icon6, R.id.nexora_widget_icon7,
        )
        private val DETAILS = intArrayOf(
            R.id.nexora_widget_detail0, R.id.nexora_widget_detail1, R.id.nexora_widget_detail2, R.id.nexora_widget_detail3,
            R.id.nexora_widget_detail4, R.id.nexora_widget_detail5, R.id.nexora_widget_detail6, R.id.nexora_widget_detail7,
        )
        private val ROWS = intArrayOf(
            R.id.nexora_widget_row0, R.id.nexora_widget_row1, R.id.nexora_widget_row2, R.id.nexora_widget_row3,
        )

        /**
         * Re-reads the cloud after `delayMs`, unless nothing is placed. The app
         * calls it on going to the background: the widget otherwise kept the
         * state from its last refresh, so a light switched in the app still
         * showed its old state.
         */
        fun refreshLater(ctx: Context, delayMs: Long) {
            val app = ctx.applicationContext
            val mgr = AppWidgetManager.getInstance(app)
            if (mgr.getAppWidgetIds(ComponentName(app, LightsWidget::class.java)).isEmpty()) return
            Handler(Looper.getMainLooper()).postDelayed({ worker.execute { refreshNow(app) } }, delayMs)
        }

        /** Re-reads the cloud in the background (the plugin calls this after a change). */
        fun refresh(ctx: Context) {
            render(ctx)
            worker.execute { refreshNow(ctx.applicationContext) }
        }

        private fun refreshNow(ctx: Context) {
            val state = WidgetStore.load(ctx)
            val homeId = state.homeId
            if (state.canReachLan && homeId != null && LanClient.onWifi(ctx)) {
                val devices = state.lights.flatMap { t -> t.actions.map { it.deviceId } + listOfNotNull(t.deviceId) }.toSet()
                rememberEndpoints(ctx, LanClient.discover(homeId, devices))
            }
            if (state.canReachCloud && state.lights.isNotEmpty()) {
                when (val r = CloudClient.lights(state)) {
                    is CloudClient.Result.Ok -> {
                        WidgetStore.update(ctx) { it.withServer(r.value.first, r.value.second) }
                        notice = null
                    }
                    CloudClient.Result.SignedOut -> WidgetStore.update(ctx) { it.copy(signedOut = true) }
                    CloudClient.Result.Failed -> notice = ctx.getString(R.string.nexora_widget_offline)
                }
            }
            render(ctx)
        }

        private fun toggleNow(ctx: Context, id: String) {
            val state = WidgetStore.load(ctx)
            val light = state.lights.firstOrNull { it.id == id } ?: return
            if (light.isCommand) return runCommandNow(ctx, state, light)
            if (!light.canControl || !sending.add(id)) return
            val target = light.on != true
            notice = null
            WidgetStore.update(ctx) { s -> s.withLight(id) { it.copy(on = target) } }
            render(ctx)

            val sent = try {
                sendOverLan(ctx, state, light, target) || sendOverCloud(ctx, state, light, target)
            } finally {
                sending.remove(id)
            }
            if (!sent) {
                WidgetStore.update(ctx) { s -> s.withLight(id) { it.copy(on = light.on) } }
                if (notice == null) notice = ctx.getString(R.string.nexora_widget_failed, light.name)
            }
            render(ctx)
        }

        private fun runCommandNow(ctx: Context, state: WidgetState, command: Light) {
            if (!sending.add(command.id)) return
            notice = null
            render(ctx)
            val ran = try {
                // Every switch over the home Wi-Fi when it can; else (or when
                // one doesn't answer) the whole command through the cloud,
                // where sending a switch again just keeps it where it is.
                runOverLan(ctx, state, command) || when (CloudClient.runCommand(state, command.id)) {
                    is CloudClient.Result.Ok -> true
                    CloudClient.Result.SignedOut -> {
                        WidgetStore.update(ctx) { it.copy(signedOut = true) }
                        false
                    }
                    CloudClient.Result.Failed -> false
                }
            } finally {
                sending.remove(command.id)
            }
            if (ran) {
                WidgetStore.update(ctx) { it.withCommandRun(command.actions) }
            } else {
                notice = ctx.getString(R.string.nexora_widget_failed, command.name)
            }
            render(ctx)
        }

        private fun runOverLan(ctx: Context, state: WidgetState, command: Light): Boolean {
            if (!command.allLan || command.actions.isEmpty()) return false
            val homeId = state.homeId ?: return false
            if (!LanClient.onWifi(ctx)) return false
            val wanted = command.actions.map { it.deviceId }.toSet()
            var endpoints = state.endpoints
            if (!endpoints.keys.containsAll(wanted)) {
                val found = LanClient.discover(homeId, wanted - endpoints.keys)
                rememberEndpoints(ctx, found)
                endpoints = endpoints + found
            }
            return command.actions.all { a ->
                val ep = endpoints[a.deviceId] ?: return@all false
                val secret = state.keyFor(a.deviceId) ?: return@all false
                LanClient.send(homeId, secret, a.deviceId, ep, a.key, a.payload)
            }
        }

        private fun sendOverLan(ctx: Context, state: WidgetState, light: Light, on: Boolean): Boolean {
            val deviceId = light.deviceId ?: return false
            val key = light.cmdKey ?: return false
            val homeId = state.homeId ?: return false
            val secret = state.keyFor(deviceId) ?: return false
            if (!LanClient.onWifi(ctx)) return false
            val known = state.endpoints[deviceId]
            if (known != null && LanClient.send(homeId, secret, deviceId, known, key, light.payload(on))) return true
            // Not known yet, or it moved (DHCP): ask the network where it is.
            val ep = LanClient.discover(homeId, setOf(deviceId))[deviceId] ?: return false
            rememberEndpoints(ctx, mapOf(deviceId to ep))
            return ep != known && LanClient.send(homeId, secret, deviceId, ep, key, light.payload(on))
        }

        private fun rememberEndpoints(ctx: Context, found: Map<String, Endpoint>) {
            if (found.isNotEmpty()) WidgetStore.update(ctx) { it.copy(endpoints = it.endpoints + found) }
        }

        private fun sendOverCloud(ctx: Context, state: WidgetState, light: Light, on: Boolean): Boolean {
            if (!state.canReachCloud) return false
            return when (CloudClient.setLight(state, light.id, on)) {
                is CloudClient.Result.Ok -> true
                CloudClient.Result.SignedOut -> {
                    WidgetStore.update(ctx) { it.copy(signedOut = true) }
                    false
                }
                CloudClient.Result.Failed -> false
            }
        }

        fun render(ctx: Context) {
            val mgr = AppWidgetManager.getInstance(ctx)
            val ids = mgr.getAppWidgetIds(ComponentName(ctx, LightsWidget::class.java))
            if (ids.isEmpty()) return
            mgr.updateAppWidget(ids, views(ctx, WidgetStore.load(ctx)))
        }

        private fun views(ctx: Context, state: WidgetState): RemoteViews {
            val v = RemoteViews(ctx.packageName, R.layout.nexora_widget)
            openApp(ctx)?.let { v.setOnClickPendingIntent(R.id.nexora_widget_message, it) }

            val message = when {
                state.token == null && !state.canReachLan -> ctx.getString(R.string.nexora_widget_sign_in)
                state.lights.isEmpty() -> ctx.getString(R.string.nexora_widget_pick)
                else -> null
            }
            val status = when {
                message != null -> null
                state.signedOut -> ctx.getString(R.string.nexora_widget_signed_out)
                else -> notice
            }
            v.setTextViewText(R.id.nexora_widget_status, status ?: "")
            v.setViewVisibility(R.id.nexora_widget_status, if (status == null) View.GONE else View.VISIBLE)
            v.setTextViewText(R.id.nexora_widget_message, message ?: "")
            v.setViewVisibility(R.id.nexora_widget_message, if (message == null) View.GONE else View.VISIBLE)
            v.setViewVisibility(R.id.nexora_widget_grid, if (message == null) View.VISIBLE else View.GONE)
            if (message != null) return v

            val lights = state.lights.take(SLOTS.size)
            ROWS.forEachIndexed { row, id ->
                v.setViewVisibility(id, if (row * 2 < lights.size) View.VISIBLE else View.GONE)
            }
            SLOTS.forEachIndexed { i, slot ->
                val light = lights.getOrNull(i)
                if (light == null) {
                    v.setViewVisibility(slot, View.INVISIBLE)
                    return@forEachIndexed
                }
                v.setViewVisibility(slot, View.VISIBLE)
                if (light.isCommand) {
                    v.setInt(slot, "setBackgroundResource", R.drawable.nexora_widget_tile_off)
                    v.setImageViewResource(ICONS[i], commandIcon(light.icon))
                    v.setInt(ICONS[i], "setColorFilter", commandColor(ctx, light.color))
                    v.setTextViewText(NAMES[i], light.name)
                    v.setTextViewText(
                        DETAILS[i],
                        ctx.getString(if (light.id in sending) R.string.nexora_widget_sending else R.string.nexora_widget_command),
                    )
                    v.setTextColor(DETAILS[i], ctx.getColor(R.color.nexora_widget_muted))
                    v.setOnClickPendingIntent(slot, broadcast(ctx, ACTION_TOGGLE, light.id, i + 1))
                    return@forEachIndexed
                }
                if (light.isReading) {
                    v.setInt(slot, "setBackgroundResource", R.drawable.nexora_widget_tile_off)
                    v.setImageViewResource(ICONS[i], readingIcon(light.value))
                    v.setInt(ICONS[i], "setColorFilter", ctx.getColor(R.color.nexora_widget_accent))
                    v.setTextViewText(NAMES[i], light.name)
                    v.setTextViewText(DETAILS[i], listOfNotNull(light.room.takeIf { it.isNotEmpty() }, light.value ?: "–").joinToString(" · "))
                    v.setTextColor(DETAILS[i], ctx.getColor(R.color.nexora_widget_text))
                    v.setOnClickPendingIntent(slot, broadcast(ctx, ACTION_REFRESH, null, i + 1))
                    return@forEachIndexed
                }
                val lit = light.on == true
                v.setInt(slot, "setBackgroundResource", if (lit) R.drawable.nexora_widget_tile_on else R.drawable.nexora_widget_tile_off)
                v.setImageViewResource(ICONS[i], icon(light.name))
                v.setInt(ICONS[i], "setColorFilter", ctx.getColor(if (lit) R.color.nexora_widget_accent else R.color.nexora_widget_muted))
                v.setTextViewText(NAMES[i], light.name)
                v.setTextViewText(DETAILS[i], detail(ctx, light))
                v.setTextColor(DETAILS[i], ctx.getColor(if (lit) R.color.nexora_widget_accent else R.color.nexora_widget_muted))
                if (light.canControl) {
                    v.setOnClickPendingIntent(slot, broadcast(ctx, ACTION_TOGGLE, light.id, i + 1))
                }
            }
            return v
        }

        /** A reading's icon, by its unit: temperature, humidity, else a gauge. */
        private fun readingIcon(value: String?): Int = when {
            value == null -> R.drawable.nexora_widget_icon_gauge
            value.endsWith("°C") || value.endsWith("°F") -> R.drawable.nexora_widget_icon_thermometer
            value.endsWith("%") -> R.drawable.nexora_widget_icon_droplets
            else -> R.drawable.nexora_widget_icon_gauge
        }

        /** A command's icon (shared/ui CommandIcons.tsx). */
        private fun commandIcon(name: String?): Int = when (name) {
            "power" -> R.drawable.nexora_widget_cmd_power
            "bolt" -> R.drawable.nexora_widget_cmd_bolt
            "home" -> R.drawable.nexora_widget_cmd_home
            "sun" -> R.drawable.nexora_widget_cmd_sun
            "film" -> R.drawable.nexora_widget_cmd_film
            else -> R.drawable.nexora_widget_cmd_moon
        }

        private fun commandColor(ctx: Context, color: String?): Int =
            try {
                android.graphics.Color.parseColor(color ?: "")
            } catch (e: IllegalArgumentException) {
                ctx.getColor(R.color.nexora_widget_accent)
            }

        /** The app's tile icon for a switch with this name (DeviceWidget.tsx toggleIcon). */
        private fun icon(name: String): Int = when {
            Regex("fan", RegexOption.IGNORE_CASE).containsMatchIn(name) -> R.drawable.nexora_widget_icon_fan
            Regex("plug|socket|outlet", RegexOption.IGNORE_CASE).containsMatchIn(name) -> R.drawable.nexora_widget_icon_plug
            Regex("heat|boiler", RegexOption.IGNORE_CASE).containsMatchIn(name) -> R.drawable.nexora_widget_icon_flame
            else -> R.drawable.nexora_widget_icon_lightbulb
        }

        private fun detail(ctx: Context, light: Light): String {
            val state = when {
                light.id in sending -> ctx.getString(R.string.nexora_widget_sending)
                light.on == true -> ctx.getString(R.string.nexora_widget_on)
                light.on == false -> ctx.getString(R.string.nexora_widget_off)
                else -> "–"
            }
            val parts = listOfNotNull(light.room.takeIf { it.isNotEmpty() }, state)
            val line = parts.joinToString(" · ")
            return if (light.canControl) line else "$line · ${ctx.getString(R.string.nexora_widget_view_only)}"
        }

        private fun broadcast(ctx: Context, action: String, light: String?, code: Int): PendingIntent {
            val intent = Intent(ctx, LightsWidget::class.java).setAction(action)
            if (light != null) intent.putExtra(EXTRA_LIGHT, light)
            return PendingIntent.getBroadcast(
                ctx, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }

        private fun openApp(ctx: Context): PendingIntent? {
            val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
            return PendingIntent.getActivity(
                ctx, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }
    }
}
