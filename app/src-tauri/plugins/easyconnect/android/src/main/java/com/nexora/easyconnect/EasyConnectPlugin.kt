package com.nexora.easyconnect

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.provider.Settings
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

/** See ../../../../../../src/lib.rs. */
@TauriPlugin
class EasyConnectPlugin(private val activity: Activity) : Plugin(activity) {

    /** `{ supported, reason }`: `reason` says why not, for the setup screen. */
    @Command
    fun supported(invoke: Invoke) {
        val reason = unavailableReason()
        val out = JSObject()
        out.put("supported", reason == null)
        out.put("reason", reason)
        invoke.resolve(out)
    }

    @Command
    fun share(invoke: Invoke) {
        val uri = invoke.getArgs().getString("uri", null)
        if (uri.isNullOrEmpty() || !uri.startsWith("DPP:")) return invoke.reject("Not a Wi-Fi Easy Connect code")
        unavailableReason()?.let { return invoke.reject(it) }
        val intent = Intent(Settings.ACTION_PROCESS_WIFI_EASY_CONNECT_URI).setData(Uri.parse(uri))
        startActivityForResult(invoke, intent, "shareResult")
    }

    @ActivityCallback
    private fun shareResult(invoke: Invoke, result: ActivityResult) {
        val out = JSObject()
        out.put("ok", result.resultCode == Activity.RESULT_OK)
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            result.data?.getIntExtra(Settings.EXTRA_EASY_CONNECT_ERROR_CODE, 0) ?: 0
        } else 0
        out.put("error", if (code != 0) errorMessage(code) else null)
        invoke.resolve(out)
    }

    private fun unavailableReason(): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return "it needs Android 10 or newer (this phone has Android ${Build.VERSION.RELEASE})"
        }
        val wifi = activity.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        if (!wifi.isEasyConnectSupported) {
            return "this phone's Wi-Fi doesn't support Wi-Fi Easy Connect (${Build.MANUFACTURER} ${Build.MODEL})"
        }
        return null
    }

    // Settings.EXTRA_EASY_CONNECT_ERROR_CODE values: EasyConnectStatusCallback's
    // EASY_CONNECT_EVENT_FAILURE_* codes, which aren't in the public SDK.
    private fun errorMessage(code: Int): String = when (code) {
        -2, -11 -> "The device and your phone couldn't pair. Try again."
        -3 -> "The device doesn't support this network's security."
        -6 -> "The device didn't answer in time. Keep the phone close to it and try again."
        -9 -> "This network can't be shared this way."
        -10, -14 -> "The device couldn't find your Wi-Fi. It needs a 2.4 GHz network, in range."
        -12 -> "The device couldn't use that network."
        else -> "Wi-Fi sharing failed ($code)."
    }
}
