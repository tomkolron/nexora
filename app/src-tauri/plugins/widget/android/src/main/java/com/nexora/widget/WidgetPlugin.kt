package com.nexora.widget

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.os.Build
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

/** The app's side of the widget: see ../../../../../../src/lib.rs. */
@TauriPlugin
class WidgetPlugin(private val activity: Activity) : Plugin(activity) {

    @Command
    fun configure(invoke: Invoke) {
        try {
            val update = invoke.getArgs()
            val ctx = activity.applicationContext
            WidgetStore.update(ctx) { it.merge(update) }
            LightsWidget.refresh(ctx)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message)
        }
    }

    /** Re-reads the lights from the cloud, after `delayMs` (see lib.rs). */
    @Command
    fun refresh(invoke: Invoke) {
        val delayMs = invoke.getArgs().optLong("delayMs", 0L).coerceIn(0L, 10_000L)
        LightsWidget.refreshLater(activity.applicationContext, delayMs)
        invoke.resolve()
    }

    @Command
    fun clear(invoke: Invoke) {
        val ctx = activity.applicationContext
        WidgetStore.update(ctx) { it.copy(token = null, lanSecret = null, lanKeys = emptyMap(), homeId = null, signedOut = false, lights = emptyList()) }
        LightsWidget.render(ctx)
        invoke.resolve()
    }

    @Command
    fun status(invoke: Invoke) {
        val mgr = AppWidgetManager.getInstance(activity)
        val placed = mgr.getAppWidgetIds(ComponentName(activity, LightsWidget::class.java)).isNotEmpty()
        val result = JSObject()
        result.put("placed", placed)
        result.put("canPin", canPin(mgr))
        invoke.resolve(result)
    }

    @Command
    fun requestPin(invoke: Invoke) {
        val mgr = AppWidgetManager.getInstance(activity)
        val requested = canPin(mgr) &&
            mgr.requestPinAppWidget(ComponentName(activity, LightsWidget::class.java), null, null)
        val result = JSObject()
        result.put("requested", requested)
        invoke.resolve(result)
    }

    private fun canPin(mgr: AppWidgetManager): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && mgr.isRequestPinAppWidgetSupported
}
