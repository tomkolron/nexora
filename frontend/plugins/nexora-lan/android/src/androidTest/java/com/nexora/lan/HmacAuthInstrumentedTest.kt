package com.nexora.lan

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class HmacAuthInstrumentedTest {

    @Test
    fun hkdfProduces32Bytes() {
        val auth = HmacAuth("my-secret-key-123")
        val key = auth.getDeviceKey("dev-abc")
        assertEquals(32, key.size)
    }

    @Test
    fun macIsStableForSameInput() {
        val auth = HmacAuth("secret")
        val json = JSONObject().apply {
            put("v", 1)
            put("t", "PING")
            put("did", "dev-1")
            put("uid", "user-1")
            put("id", "abc")
            put("ts", 1739551234)
            put("body", JSONObject())
        }
        val mac1 = auth.computeMac(json)
        val mac2 = auth.computeMac(json)
        assertEquals(mac1, mac2)
    }

    @Test
    fun macChangesWithDeviceId() {
        val auth = HmacAuth("secret")
        val json1 = JSONObject().apply {
            put("v", 1); put("t", "PING"); put("did", "dev-a")
            put("uid", "u"); put("id", "x"); put("ts", 1); put("body", JSONObject())
        }
        val json2 = JSONObject().apply {
            put("v", 1); put("t", "PING"); put("did", "dev-b")
            put("uid", "u"); put("id", "x"); put("ts", 1); put("body", JSONObject())
        }
        assertNotEquals(auth.computeMac(json1), auth.computeMac(json2))
    }
}
