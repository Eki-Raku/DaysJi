package cn.daysji.android

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

internal object Cloud {
    val worker = Executors.newFixedThreadPool(2)
    private val deadlines = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }
    private const val TIMEOUT_MS = 15_000
    private const val RESPONSE_LIMIT = 8 * 1024 * 1024
    private val operations = setOf(
        "auth/code", "auth/login", "me", "logout", "account/delete", "devices/revoke",
        "ai/consent", "ai/clear", "ai/run", "ai/results", "sync"
    )

    fun endpoint(config: String, op: String, debug: Boolean): URL {
        if (op !in operations) throw BridgeFailure("不支持此云端操作")
        if (config.isBlank()) throw BridgeFailure("未配置云端服务地址")
        val base = runCatching { URI(config) }.getOrNull()
        val localDebug = debug && base?.scheme == "http" && base.host in setOf("127.0.0.1", "10.0.2.2")
        if (base?.host == null || (base.scheme != "https" && !localDebug) ||
            base.rawUserInfo != null || base.rawQuery != null || base.rawFragment != null ||
            base.port == 0 || base.port > 65535
        ) throw BridgeFailure("云端服务地址无效")
        return URI(config.trimEnd('/') + "/" + op).toURL()
    }

    fun post(op: String, token: String?, body: JSONObject): JSONObject {
        val url = endpoint(BuildConfig.DAYSJI_API_URL, op, BuildConfig.DEBUG)
        if (containsPageImage(body)) throw BridgeFailure("纸页图片仅在本机处理")
        if (token?.any { it.isISOControl() } == true) throw BridgeFailure("云端认证参数无效")
        val payload = body.toString().toByteArray(Charsets.UTF_8)
        val connection = url.openConnection(Proxy.NO_PROXY) as HttpURLConnection
        val expiresAt = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(TIMEOUT_MS.toLong())
        val deadline = deadlines.schedule({ connection.disconnect() }, TIMEOUT_MS.toLong(), TimeUnit.MILLISECONDS)
        try {
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            connection.useCaches = false
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.setRequestProperty("Accept", "application/json")
            if (!token.isNullOrBlank()) connection.setRequestProperty("Authorization", "Bearer $token")
            connection.setFixedLengthStreamingMode(payload.size)
            connection.outputStream.use { it.write(payload) }
            val status = connection.responseCode
            if (connection.contentLengthLong > RESPONSE_LIMIT) throw BridgeFailure("云端响应过大")
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { readResponse(it, expiresAt) }
            val json = bytes?.let {
                runCatching {
                    val parser = JSONTokener(it.toString(Charsets.UTF_8))
                    (parser.nextValue() as? JSONObject).takeIf { parser.nextClean() == '\u0000' }
                }.getOrNull()
            }
            if (status !in 200..299) {
                val message = (json?.opt("error") as? String)?.takeIf { it.isNotBlank() }
                throw BridgeFailure(message ?: "云端请求未成功（$status）")
            }
            return json ?: throw BridgeFailure("云端响应格式无效")
        } catch (_: SocketTimeoutException) {
            throw BridgeFailure("云端请求超时，请重试")
        } finally {
            deadline.cancel(false)
            connection.disconnect()
        }
    }

    private fun readResponse(input: InputStream, expiresAt: Long): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
            if (System.nanoTime() - expiresAt >= 0) throw SocketTimeoutException()
            val count = input.read(buffer)
            if (count < 0) return output.toByteArray()
            if (output.size() + count > RESPONSE_LIMIT) throw BridgeFailure("云端响应过大")
            output.write(buffer, 0, count)
        }
    }

    private fun containsPageImage(value: Any?): Boolean = when (value) {
        is JSONObject -> value.keys().asSequence().any { containsPageImage(it) || containsPageImage(value.opt(it)) }
        is JSONArray -> (0 until value.length()).any { containsPageImage(value.opt(it)) }
        is String -> value.contains("data:image/", ignoreCase = true)
        else -> false
    }
}
