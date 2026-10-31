package com.nexora.widget

import android.app.Activity
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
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

    @Command
    fun clear(invoke: Invoke) {
        val ctx = activity.applicationContext
        WidgetStore.update(ctx) { it.copy(token = null, lanSecret = null, homeId = null, signedOut = false, lights = emptyList()) }
        LightsWidget.render(ctx)
        invoke.resolve()
    }
}
