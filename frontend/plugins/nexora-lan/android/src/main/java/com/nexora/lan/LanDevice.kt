package com.nexora.lan

/**
 * Data class representing a device discovered on the local network.
 */
data class LanDevice(
    val deviceId: String,
    val ip: String,
    val port: Int,
    val fw: String,
    val caps: String,
    val name: String,
)
