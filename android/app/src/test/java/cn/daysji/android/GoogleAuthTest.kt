package cn.daysji.android

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class GoogleAuthTest {
    private val device = "Android 测试设备"
    private val nonce = "_aB-" + "z".repeat(39)
    private val idToken = "test-google-id-token"

    @Test
    fun challengeUsesAndroidAndReturnsTheOriginalNonce() {
        val auth = GoogleAuth { op, token, body ->
            assertEquals("auth/google/challenge", op)
            assertNull(token)
            assertRequest(body)
            JSONObject().put("clientId", GoogleAuth.WEB_CLIENT_ID).put("nonce", nonce)
        }
        assertEquals(nonce, auth.challenge(device))
    }

    @Test
    fun rejectsClientIdMismatchAndInvalidNonce() {
        val response = JSONObject().put("clientId", "wrong-client-id").put("nonce", nonce)
        val auth = GoogleAuth { _, _, _ -> response }
        assertThrows(BridgeFailure::class.java) { auth.challenge(device) }
        response.put("clientId", GoogleAuth.WEB_CLIENT_ID).put("nonce", "$nonce ")
        assertThrows(BridgeFailure::class.java) { auth.challenge(device) }
    }

    @Test
    fun loginReturnsOnlyTheAppSessionAndProvider() {
        val auth = GoogleAuth { op, token, body ->
            assertEquals("auth/google", op)
            assertNull(token)
            assertRequest(body, credential = true)
            JSONObject().put("token", "app-session-token").put("userId", "user-1")
                .put("email", "test@example.org").put("deviceId", "device-1").put("provider", "google")
                .put("idToken", idToken).put("nonce", nonce)
        }
        val session = auth.exchange(device, null, nonce, idToken)
        assertEquals(setOf("token", "userId", "email", "deviceId", "provider"), session.keys().asSequence().toSet())
        assertEquals("app-session-token", session.getString("token"))
        assertEquals("user-1", session.getString("userId"))
        assertEquals("test@example.org", session.getString("email"))
        assertEquals("device-1", session.getString("deviceId"))
        assertEquals("google", session.getString("provider"))
    }

    @Test
    fun deletionUsesTheExistingSessionAndReturnsAnEmptyObject() {
        val auth = GoogleAuth { op, token, body ->
            assertEquals("account/delete/google", op)
            assertEquals("app-session-token", token)
            assertRequest(body, credential = true)
            JSONObject()
        }
        assertEquals(0, auth.exchange(device, "app-session-token", nonce, idToken).length())
    }

    private fun assertRequest(body: JSONObject, credential: Boolean = false) {
        val keys = if (credential) setOf("platform", "device", "nonce", "idToken") else setOf("platform", "device")
        assertEquals(keys, body.keys().asSequence().toSet())
        assertEquals("android", body.getString("platform"))
        assertEquals(device, body.getString("device"))
        if (credential) {
            assertEquals(nonce, body.getString("nonce"))
            assertEquals(idToken, body.getString("idToken"))
        }
    }
}
