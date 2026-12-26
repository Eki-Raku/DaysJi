package cn.daysji.android

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class CloudEndpointTest {
    @Test fun syncRejectsPrivateRowsAndRetiredFieldsBeforeNetworking() {
        Cloud.validateSync(JSONObject("""{"changes":[{"kind":"entry","value":{"private":false}},{"kind":"plan","value":null}]}"""))
        Cloud.validateSync(JSONObject("""{"history":"id"}"""))
        Cloud.validateSync(JSONObject("""{"page":{"snapshot":"11111111111111111111111111111111","after":{"kind":"entry","id":"e"}}}"""))
        for (body in listOf(
            """{"changes":[{"kind":"entry","value":{"private":true}}]}""",
            """{"changes":[{"kind":"vault","value":null}]}""",
            """{"changes":[{"kind":"envelope","value":{}}]}""",
            """{"page":{"vault":"hidden"}}""",
            """{"page":{"snapshot":"11111111111111111111111111111111","after":{"kind":"vault","id":"e"}}}""",
            """{"vaultProof":"test"}"""
        )) assertThrows(BridgeFailure::class.java) { Cloud.validateSync(JSONObject(body)) }
    }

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
    fun ordinaryUnauthorizedResponsesIgnoreTheBody() {
        val unauthorized = listOf(
            StubConnection(401),
            StubConnection(401, "not json"),
            StubConnection(401, """{"error":"account@example.invalid"}"""),
            StubConnection(401, length = 9 * 1024 * 1024)
        )
        for (connection in unauthorized) {
            assertEquals("登录已失效，请重新登录", failure(connection))
            assertEquals(0, connection.errorStreamReads)
        }
        assertEquals("登录已失效，请重新登录", failure(StubConnection(401), token = null))
        assertEquals("登录已失效，请重新登录", failure(StubConnection(401), op = "auth/login"))
    }

    @Test
    fun keepsEmailGoogleAndBusinessErrors() {
        val codeError = "验证码无效或已失效，请重新获取"
        for (op in listOf("auth/code", "auth/login")) {
            assertEquals(codeError, failure(StubConnection(401, """{"error":"$codeError"}"""), op, token = null))
        }
        val googleError = "Google 凭证无效，请重新验证"
        assertEquals(googleError, failure(StubConnection(401, """{"error":"$googleError"}"""),
            "auth/google", token = null, nativeOnly = true))
        assertEquals("云端请求未成功（401）", failure(StubConnection(401, """{"error":"private"}"""),
            "auth/google", token = null, nativeOnly = true))
        assertEquals("请用当前大世记账号绑定的 Google 账号验证", failure(
            StubConnection(403, """{"error":"请用当前大世记账号绑定的 Google 账号验证"}"""),
            "account/delete/google", nativeOnly = true))
        assertEquals("同步内容无效", failure(StubConnection(400, """{"error":"同步内容无效"}""")))
    }

    @Test
    fun distinguishesTransportFailuresFromTimeoutsWithoutExposingDetails() {
        val detail = "https://account@example.invalid/sync"
        for (error in listOf(ConnectException(detail), UnknownHostException(detail))) {
            assertEquals("无法连接云端服务，请重试", failure(StubConnection(ioError = error)))
        }
        assertEquals("云端请求超时，请重试", failure(StubConnection(ioError = SocketTimeoutException(detail))))
    }

    @Test
    fun disconnectAtTheOverallDeadlineStillReportsATimeout() {
        val connection = StubConnection(ioError = SocketException("Socket closed"), waitForDisconnect = true)
        val error = assertThrows(BridgeFailure::class.java) {
            Cloud.request("sync", "fixture-token", JSONObject(), reminder = true,
                config = "https://example.invalid/v1") { connection }
        }
        assertEquals("云端请求超时，请重试", error.message)
    }

    private fun failure(
        connection: StubConnection, op: String = "sync", token: String? = "fixture-token", nativeOnly: Boolean = false
    ): String? = assertThrows(BridgeFailure::class.java) {
        Cloud.request(op, token, JSONObject(), nativeOnly, config = "https://example.invalid/v1") { connection }
    }.message

    private class StubConnection(
        private val status: Int = 200,
        private val errorBody: String? = null,
        private val length: Long = -1,
        private val ioError: IOException? = null,
        private val waitForDisconnect: Boolean = false
    ) : HttpURLConnection(URL("https://example.invalid/v1")) {
        private val disconnected = CountDownLatch(1)
        var errorStreamReads = 0
            private set

        override fun getResponseCode(): Int {
            if (waitForDisconnect) assertTrue("Request deadline did not disconnect", disconnected.await(10, TimeUnit.SECONDS))
            ioError?.let { throw it }
            return status
        }
        override fun getContentLengthLong(): Long = length
        override fun getOutputStream() = ByteArrayOutputStream()
        override fun getErrorStream() = errorBody?.byteInputStream().also { errorStreamReads++ }
        override fun connect() = Unit
        override fun disconnect() = disconnected.countDown()
        override fun usingProxy() = false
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
