package cn.daysji.android

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URL
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

internal object Cloud {
    val worker = Executors.newFixedThreadPool(2)
    private val deadlines = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }
    private val reminderDeadlines = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }
    private val reminderRequests = ThreadPoolExecutor(0, 2, 30, TimeUnit.SECONDS, SynchronousQueue())
    private const val TIMEOUT_MS = 15_000
    private const val REMINDER_TIMEOUT_MS = 2_500
    private const val RESPONSE_LIMIT = 8 * 1024 * 1024
    private val operations = setOf(
        "auth/code", "auth/login", "me", "logout", "account/delete", "devices/revoke",
        "ai/consent", "ai/clear", "ai/run", "ai/photo", "ai/results", "sync"
    )
    private val nativeOperations = setOf("auth/google/challenge", "auth/google", "account/delete/google")
    private val syncKinds = setOf("entry", "chain", "plan", "preferences")

    internal fun validateSync(body: JSONObject) {
        fun reject(): Nothing = throw BridgeFailure("同步请求仅支持普通记录")
        if (body.keys().asSequence().any { it != "changes" && it != "history" && it != "page" }) reject()
        if (body.has("page")) {
            val page = body.optJSONObject("page") ?: reject()
            if (body.has("history") || page.keys().asSequence().any { it !in setOf("snapshot", "after") }) reject()
            if (page.has("snapshot") && !Regex("[a-f0-9]{32}").matches(page.opt("snapshot") as? String ?: "")) reject()
            if (page.has("after")) {
                val cursor = page.optJSONObject("after") ?: reject()
                if (!page.has("snapshot") || body.has("changes") || cursor.length() != 2 ||
                    cursor.optString("kind") !in syncKinds || cursor.opt("id") !is String) reject()
            }
        }
        if (!body.has("changes")) return
        val changes = body.optJSONArray("changes") ?: reject()
        for (index in 0 until changes.length()) {
            val row = changes.optJSONObject(index) ?: reject()
            if (row.optString("kind") !in syncKinds || !row.has("value")) reject()
            if (row.isNull("value")) continue
            val value = row.optJSONObject("value") ?: reject()
            if (!value.isNull("private") && value.opt("private") != false) reject()
        }
    }
    // Only known user-facing errors may cross the bridge for Google requests.
    private val googleErrors = setOf(
        "此平台暂未配置 Google 登录", "请输入有效的设备名称", "请求格式无效，请检查后重试",
        "Google 验证请求过于频繁，请稍后再试", "Google 验证已失效，请重新获取验证请求",
        "Google 验证服务暂不可用，请稍后再试", "Google 凭证无效，请重新验证",
        "此邮箱已用于其他大世记账号，请使用原登录方式", "请用当前大世记账号绑定的 Google 账号验证",
        "请先登录", "登录已失效，请重新登录"
    )

    fun endpoint(config: String, op: String, debug: Boolean, nativeOnly: Boolean = false): URL {
        val allowed = if (nativeOnly) nativeOperations else operations
        if (op !in allowed) throw BridgeFailure("不支持此云端操作")
        if (config.isBlank()) throw BridgeFailure("未配置云端服务地址")
        val base = runCatching { URI(config) }.getOrNull()
        val localDebug = debug && base?.scheme == "http" && base.host in setOf("127.0.0.1", "10.0.2.2")
        if (base?.host == null || (base.scheme != "https" && !localDebug) ||
            base.rawUserInfo != null || base.rawQuery != null || base.rawFragment != null ||
            base.port == 0 || base.port > 65535
        ) throw BridgeFailure("云端服务地址无效")
        return URI(config.trimEnd('/') + "/" + op).toURL()
    }

    fun post(op: String, token: String?, body: JSONObject, nativeOnly: Boolean = false): JSONObject =
        request(op, token, body, nativeOnly)

    fun reminderCheck(
        token: String, deviceId: String, config: String = BuildConfig.DAYSJI_API_URL
    ): CompletableFuture<ReminderPolicy.Check> {
        val result = CompletableFuture<ReminderPolicy.Check>()
        // A separate timer bounds the broadcast even if DNS or disconnect stalls.
        val timeout = reminderDeadlines.schedule(
            { result.complete(ReminderPolicy.Check.Unavailable) }, REMINDER_TIMEOUT_MS.toLong(), TimeUnit.MILLISECONDS
        )
        result.whenComplete { _, _ -> timeout.cancel(false) }
        try {
            reminderRequests.execute {
                val check = try {
                    ReminderPolicy.check(request("sync", token, JSONObject(), reminder = true, config = config), deviceId)
                } catch (_: ReminderSessionExpired) {
                    ReminderPolicy.Check.Revoked
                } catch (_: Exception) {
                    ReminderPolicy.Check.Unavailable
                }
                result.complete(check)
            }
        } catch (_: RejectedExecutionException) {
            result.complete(ReminderPolicy.Check.Unavailable)
        }
        return result
    }

    private class ReminderSessionExpired : Exception()

    internal fun request(
        op: String, token: String?, body: JSONObject, nativeOnly: Boolean = false, reminder: Boolean = false,
        config: String = BuildConfig.DAYSJI_API_URL,
        openConnection: (URL) -> HttpURLConnection = { it.openConnection(Proxy.NO_PROXY) as HttpURLConnection }
    ): JSONObject {
        val url = endpoint(config, op, BuildConfig.DEBUG, nativeOnly)
        if (op == "sync") validateSync(body)
        if (op == "ai/photo") {
            if (token.isNullOrBlank()) throw BridgeFailure("请登录后重试")
            Inference.photoContent(body)
        } else if (containsPageImage(body)) throw BridgeFailure("此操作不支持发送图片")
        if (token?.any { it.isISOControl() } == true) throw BridgeFailure("云端认证参数无效")
        val hasToken = !token.isNullOrBlank()
        val payload = body.toString().toByteArray(Charsets.UTF_8)
        val connection = openConnection(url)
        val timeout = when {
            reminder -> REMINDER_TIMEOUT_MS
            op == "ai/photo" && body.opt("kind") == "image" -> Inference.PHOTO_TIMEOUT_MS
            else -> TIMEOUT_MS
        }
        val expiresAt = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeout.toLong())
        val deadline = deadlines.schedule({ connection.disconnect() }, timeout.toLong(), TimeUnit.MILLISECONDS)
        try {
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = minOf(TIMEOUT_MS, timeout)
            connection.readTimeout = timeout
            connection.useCaches = false
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.setRequestProperty("Accept", "application/json")
            if (reminder) connection.setRequestProperty("X-DaysJi-View", "reminders")
            if (hasToken) connection.setRequestProperty("Authorization", "Bearer $token")
            connection.setFixedLengthStreamingMode(payload.size)
            connection.outputStream.use { it.write(payload) }
            val status = connection.responseCode
            if (status == HttpURLConnection.HTTP_UNAUTHORIZED) {
                if (reminder) throw ReminderSessionExpired()
                val emailLoginWithoutToken = !hasToken && (op == "auth/code" || op == "auth/login")
                if (!nativeOnly && !emailLoginWithoutToken) throw BridgeFailure("登录已失效，请重新登录")
            }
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
                val message = (json?.opt("error") as? String)?.takeIf {
                    if (nativeOnly) it in googleErrors else it.isNotBlank()
                }
                throw BridgeFailure(message ?: "云端请求未成功（$status）")
            }
            return json ?: throw BridgeFailure("云端响应格式无效")
        } catch (error: IOException) {
            // Disconnecting at the overall deadline can surface as an ordinary I/O error.
            if (error is SocketTimeoutException || System.nanoTime() - expiresAt >= 0) {
                throw BridgeFailure("云端请求超时，请重试")
            }
            throw BridgeFailure("无法连接云端服务，请重试")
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
