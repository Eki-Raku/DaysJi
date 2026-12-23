package cn.daysji.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class CloudEndpointTest {
    @Test
    fun usesOnlyAllowlistedRoutesUnderTheConfiguredBase() {
        val operations = listOf(
            "auth/code", "auth/login", "me", "logout", "account/delete", "devices/revoke",
            "ai/consent", "ai/clear", "ai/run", "ai/results", "sync"
        )
        for (operation in operations) {
            assertEquals("https://example.org/v1/$operation",
                Cloud.endpoint("https://example.org/v1/", operation, false).toString())
        }
        for (operation in listOf("../me", "/me", "me?x=y", "https://example.org/me", "auth/Code")) {
            assertThrows(BridgeFailure::class.java) {
                Cloud.endpoint("https://example.org/v1", operation, true)
            }
        }
        assertEquals("未配置云端服务地址", assertThrows(BridgeFailure::class.java) {
            Cloud.endpoint("", "me", false)
        }.message)
    }

    @Test
    fun googleRoutesAreOnlyAvailableToNativeCode() {
        val base = "https://example.org/v1"
        for (operation in listOf("auth/google/challenge", "auth/google", "account/delete/google")) {
            assertThrows(BridgeFailure::class.java) { Cloud.endpoint(base, operation, true) }
            assertEquals("$base/$operation", Cloud.endpoint(base, operation, false, nativeOnly = true).toString())
        }
        assertThrows(BridgeFailure::class.java) { Cloud.endpoint(base, "auth/login", true, nativeOnly = true) }
        assertEquals("未配置云端服务地址", assertThrows(BridgeFailure::class.java) {
            Cloud.endpoint("", "auth/google/challenge", true, nativeOnly = true)
        }.message)
    }

    @Test
    fun allowsHttpOnlyForTheTwoDebugAddresses() {
        for (host in listOf("127.0.0.1", "10.0.2.2")) {
            val base = "http://$host:8080/v1"
            assertEquals("$base/me", Cloud.endpoint(base, "me", true).toString())
            assertThrows(BridgeFailure::class.java) { Cloud.endpoint(base, "me", false) }
        }
        for (base in listOf(
            "http://example.org", "http://localhost", "http://127.0.0.2", "http://127.0.0.1.example.org",
            "http://127.0.0.1@example.org", "https://user@example.org", "https://example.org/v1?x=1",
            "https://example.org/v1#fragment", "https://example.org:65536"
        )) {
            assertThrows(BridgeFailure::class.java) { Cloud.endpoint(base, "me", true) }
        }
    }

    @Test
    fun notificationIdsAreOpaqueAsciiTokens() {
        assertTrue(Reminders.idPattern.matches("qa-QA_01"))
        assertTrue(Reminders.idPattern.matches("a".repeat(80)))
        for (id in listOf("", "a".repeat(81), "a/b", "a:b", "提醒", "id\n")) {
            assertFalse(Reminders.idPattern.matches(id))
        }
    }
}
