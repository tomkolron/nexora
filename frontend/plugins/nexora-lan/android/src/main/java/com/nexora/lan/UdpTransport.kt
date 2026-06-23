package com.nexora.lan

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONObject

/**
 * Thin UDP transport using java.net.DatagramSocket.
 * Binds an ephemeral port for sending; also receives responses
 * and unsolicited packets on the same socket.
 *
 * Thread-safe: send() and start/stop are called from the plugin
 * CoroutineScope/Handler; receive() is called from those same threads.
 */
class UdpTransport {

    var onPacket: ((java.net.InetAddress, Int, ByteArray) -> Unit)? = null

    private var socket: java.net.DatagramSocket? = null
    private var receiveThread: Thread? = null
    @Volatile private var running = false

    /**
     * Bind the socket. We bind to an ephemeral port (port=0) so we don't
     * conflict with another app or another instance. We still send TO
     * port 51999 on the remote side.
     */
    fun start(@Suppress("UNUSED_PARAMETER") listenPort: Int) {
        if (running) return
        running = true
        // Bind to an ephemeral port (0) so we don't conflict with other apps.
        // Outgoing sends still target NEXORA_PORT (51999) on the remote device;
        // the device replies to whatever source port the OS assigned us.
        val sock = java.net.DatagramSocket(0).also { socket = it }
        // Set a short timeout so the loop can check [running] periodically
        sock.soTimeout = 500

        receiveThread = Thread {
            val buf = ByteArray(508)
            while (running) {
                val pkt = java.net.DatagramPacket(buf, buf.size)
                try {
                    sock.receive(pkt)
                    val data = pkt.data.copyOfRange(pkt.offset, pkt.offset + pkt.length)
                    onPacket?.invoke(pkt.address, pkt.port, data)
                } catch (_: java.net.SocketTimeoutException) {
                    // expected — loop back to check running flag
                } catch (_: InterruptedException) {
                    break
                } catch (_: Exception) {
                    if (!running) break
                }
            }
        }.apply { isDaemon = true; start() }
    }

    fun stop() {
        running = false
        socket?.close()
        socket = null
        receiveThread?.interrupt()
        receiveThread = null
    }

    fun send(ip: String, port: Int, data: ByteArray) {
        val sock = socket ?: throw IllegalStateException("Socket not started")
        val addr = java.net.InetAddress.getByName(ip)
        val pkt = java.net.DatagramPacket(data, data.size, addr, port)
        sock.send(pkt)
    }
}
