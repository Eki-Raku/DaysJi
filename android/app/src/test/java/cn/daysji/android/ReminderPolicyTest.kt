package cn.daysji.android

import com.sun.net.httpserver.HttpServer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetSocketAddress
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

class ReminderPolicyTest {
    @Test
    fun validatesOnlyLiveMainPreferencesAndPreservesLegacyDeviceFallback() {
        assertEquals(ReminderPolicy.Check.Unavailable, ReminderPolicy.check(JSONObject("""{"items":[]}"""), "old"))
        assertEquals(ReminderPolicy.Check.Revoked, check("""{"deviceIds":[]}"""))
        assertEquals(ReminderPolicy.Check.Revoked, check("""{"deviceIds":["new"]}"""))
        assertTrue(check("""{"due":false}""") is ReminderPolicy.Check.Current)
        assertTrue(check("""{"deviceIds":["old"]}""") is ReminderPolicy.Check.Current)
    }

    @Test
    fun suppressesPlansAndReviewsIndependentlyAndHonorsTheReviewZone() {
        val baseline = state().preferences
        val plan = Reminders.Item("p" + "0".repeat(64), 0)
        val review = Reminders.Item("r20261224" + "0".repeat(64), Instant.parse("2026-12-24T01:00:00Z").toEpochMilli())
        val disabledDue = (check("""{"due":false,"deviceIds":["old"]}""") as ReminderPolicy.Check.Current).preferences
        assertFalse(disabledDue.allows(plan, baseline, ZoneOffset.UTC))
        assertTrue(disabledDue.allows(review, baseline, ZoneOffset.UTC))
        for (json in listOf("""{"memory":false}""", """{"month":false}""", """{"year":false}""",
            """{"delivery":"10:00"}""", """{"timeZone":"Asia/Tokyo"}""")
        ) {
            val changed = (check(json) as ReminderPolicy.Check.Current).preferences
            assertTrue(changed.allows(plan, baseline, ZoneOffset.UTC))
            assertFalse(changed.allows(review, baseline, ZoneOffset.UTC))
        }
        assertFalse(baseline.allows(review.copy(at = review.at + 60_000), baseline, ZoneId.of("Asia/Taipei")))
    }

    @Test
    fun oldAuthenticationResultCannotRevokeARenewedSession() {
        val original = state()
        val binding = ReminderPolicy.binding(original.binding.encode())
        assertFalse(original.binding.encode().contains("synthetic-token"))
        assertEquals(ReminderPolicy.Delivery.CHECKED,
            ReminderPolicy.delivery(binding, original, state(), ReminderPolicy.Check.Unavailable))
        assertEquals(ReminderPolicy.Delivery.CLEAR,
            ReminderPolicy.delivery(binding, original, state(), ReminderPolicy.Check.Revoked))
        assertEquals(ReminderPolicy.Delivery.RETRY,
            ReminderPolicy.delivery(binding, original, state(token = "renewed"), ReminderPolicy.Check.Revoked))
        assertEquals(ReminderPolicy.Delivery.CLEAR,
            ReminderPolicy.delivery(binding, original, state(device = "new"), ReminderPolicy.Check.Unavailable))
        assertEquals(ReminderPolicy.Delivery.CLEAR,
            ReminderPolicy.delivery(binding, original, ReminderPolicy.state(null), ReminderPolicy.Check.Unavailable))
    }

    @Test
    fun cloudPostsOnlyEmptySyncAndDistinguishesUnauthorizedFromUnavailable() {
        val requests = LinkedBlockingQueue<Triple<String, String?, String>>()
        val responses = LinkedBlockingQueue<Pair<Int, String>>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/v1/sync") { exchange ->
            exchange.use {
                requests.add(Triple(it.requestMethod, it.requestHeaders.getFirst("Authorization"),
                    it.requestBody.bufferedReader().readText()))
                val (status, body) = responses.remove()
                val bytes = body.toByteArray()
                it.sendResponseHeaders(status, bytes.size.toLong())
                it.responseBody.write(bytes)
            }
        }
        server.start()
        try {
            val config = "http://127.0.0.1:${server.address.port}/v1"
            for ((status, expected) in listOf(
                401 to ReminderPolicy.Check.Revoked,
                503 to ReminderPolicy.Check.Unavailable,
            )) {
                responses.add(status to "{}")
                assertEquals(expected, Cloud.reminderCheck("synthetic-token", "old", config).get(5, TimeUnit.SECONDS))
                assertEquals(Triple("POST", "Bearer synthetic-token", "{}"), requests.remove())
            }
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun cloudReturnsUnavailableWhenTheResponseStalls() {
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/v1/sync") { exchange ->
            exchange.use {
                entered.countDown()
                release.await(10, TimeUnit.SECONDS)
            }
        }
        server.start()
        try {
            val config = "http://127.0.0.1:${server.address.port}/v1"
            val result = Cloud.reminderCheck("synthetic-token", "old", config)
            assertTrue(entered.await(2, TimeUnit.SECONDS))
            assertEquals(ReminderPolicy.Check.Unavailable, result.get(4, TimeUnit.SECONDS))
        } finally {
            release.countDown()
            server.stop(0)
        }
    }

    private fun check(value: String): ReminderPolicy.Check = ReminderPolicy.check(JSONObject(
        """{"items":[{"kind":"preferences","id":"other","deleted":false,"value":{"deviceIds":[]}},
           {"kind":"preferences","id":"main","deleted":false,"value":$value}]}"""
    ), "old")

    private fun state(token: String = "synthetic-token", device: String = "old"): ReminderPolicy.State =
        ReminderPolicy.state("""{"session":{"userId":"user","deviceId":"$device","token":"$token"},
            "pref":{"delivery":"09:00","timeZone":"Asia/Taipei","deviceIds":["$device"]}}""")
}
