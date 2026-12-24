package cn.daysji.android

import org.json.JSONException
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.io.OutputStream
import java.net.HttpURLConnection.HTTP_NOT_FOUND
import java.net.HttpURLConnection.HTTP_OK
import java.net.URI
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection

internal object AppUpdateNetwork {
    private const val maxMetadataBytes = 512 * 1024
    private const val timeoutMillis = 15_000
    private val maxDownloadNanos = TimeUnit.MINUTES.toNanos(10)

    private val releases = ReleaseLookup()

    fun latest(automatic: Boolean): AppUpdateRelease.Asset? = releases.latest(automatic)

    internal class ReleaseLookup(
        private val now: () -> Long = { System.currentTimeMillis() / 1000 },
        private val open: (URI) -> HttpsURLConnection = ::connect,
    ) {
        @Volatile private var retryAt = 0L

        fun latest(automatic: Boolean): AppUpdateRelease.Asset? {
            if (now() < retryAt) return manifest()
            if (automatic) {
                try {
                    return manifest()
                } catch (failure: IOException) {
                    if (Thread.currentThread().isInterrupted || now() < retryAt) throw failure
                }
            }
            // Never bounce back to a manifest that already failed in this check.
            var limited = false
            val release = request(URI(AppUpdateRelease.latest), metadata = true, open = open) { response ->
                when (response.responseCode) {
                    HTTP_NOT_FOUND -> null
                    HTTP_OK -> parseMetadata(response)
                    403, 429 -> {
                        val time = now()
                        val delay = response.getHeaderField("Retry-After")?.toLongOrNull()
                        val reset = response.getHeaderField("X-RateLimit-Reset")?.toLongOrNull()
                        retryAt = when {
                            delay != null && delay > 0 -> time + delay.coerceAtMost(86400L)
                            reset != null && reset > time -> minOf(reset, time + 86400L)
                            else -> time + 60
                        }
                        limited = true
                        null
                    }
                    else -> throw AppUpdateFailure("GitHub 发布信息暂不可用，请稍后重试")
                }
            }
            if (!limited) return release
            if (automatic) throw AppUpdateFailure("暂时无法检查更新，请稍后重试")
            return manifest()
        }

        private fun manifest() = request(URI(AppUpdateRelease.manifest), open = open) { response ->
            if (response.responseCode != HTTP_OK) throw AppUpdateFailure("暂时无法读取发布清单")
            parseMetadata(response)
        }
    }

    private fun parseMetadata(response: HttpsURLConnection): AppUpdateRelease.Asset {
        if (response.contentLengthLong > maxMetadataBytes) throw AppUpdateFailure("GitHub 发布信息过大")
        val bytes = ByteArrayOutputStream()
        response.inputStream.use { input ->
            copy(input, bytes, maxMetadataBytes.toLong(), "GitHub 发布信息过大",
                TimeUnit.SECONDS.toNanos(30)) { _, _, _ -> }
        }
        return try {
            AppUpdateRelease.parse(JSONObject(bytes.toString(Charsets.UTF_8.name())))
        } catch (_: JSONException) {
            throw AppUpdateFailure("GitHub 发布信息无效")
        }
    }

    fun download(asset: AppUpdateRelease.Asset, output: OutputStream, progress: (Long) -> Unit) {
        val redirect = request(asset.url) { response ->
            when (response.responseCode) {
                HTTP_OK -> {
                    receive(response, asset, output, progress)
                    null
                }
                302 -> AppUpdateRelease.redirect(response.getHeaderField("Location"))
                else -> throw AppUpdateFailure("GitHub 安装包下载失败，请稍后重试")
            }
        }
        if (redirect != null) {
            request(redirect) { response ->
                if (response.responseCode != HTTP_OK) throw AppUpdateFailure("GitHub 安装包下载失败，请稍后重试")
                receive(response, asset, output, progress)
            }
        }
    }

    private fun receive(
        response: HttpsURLConnection,
        asset: AppUpdateRelease.Asset,
        output: OutputStream,
        progress: (Long) -> Unit,
    ) {
        val length = response.contentLengthLong
        if (length >= 0 && length != asset.size) throw AppUpdateFailure("安装包大小与发布信息不符")
        response.inputStream.use { verifyDownload(it, output, asset, progress) }
    }

    fun verifyDownload(
        input: InputStream,
        output: OutputStream,
        asset: AppUpdateRelease.Asset,
        progress: (Long) -> Unit,
    ) = verifyBytes(input, output, asset, progress)

    fun verifyCached(input: InputStream, asset: AppUpdateRelease.Asset) = verifyBytes(input, null, asset) {}

    private fun verifyBytes(
        input: InputStream,
        output: OutputStream?,
        asset: AppUpdateRelease.Asset,
        progress: (Long) -> Unit,
    ) {
        if (asset.size !in 1..AppUpdateRelease.maxApkBytes) throw AppUpdateFailure("安装包大小超出限制")
        val digest = MessageDigest.getInstance("SHA-256")
        val size = copy(input, output, asset.size, "安装包大小与发布信息不符", maxDownloadNanos) { data, count, total ->
            digest.update(data, 0, count)
            progress(total)
        }
        if (size != asset.size) throw AppUpdateFailure("安装包大小与发布信息不符")
        if (digest.digest().toHexString() != asset.sha256) throw AppUpdateFailure("安装包 SHA-256 校验失败")
    }

    private fun copy(
        input: InputStream,
        output: OutputStream?,
        limit: Long,
        overLimit: String,
        durationNanos: Long,
        onRead: (ByteArray, Int, Long) -> Unit,
    ): Long {
        val started = System.nanoTime()
        val buffer = ByteArray(32 * 1024)
        var total = 0L
        while (true) {
            if (Thread.currentThread().isInterrupted) throw InterruptedIOException()
            if (System.nanoTime() - started >= durationNanos) throw AppUpdateFailure("GitHub 请求超时，请重试")
            val count = input.read(buffer)
            if (count < 0) return total
            if (count > limit - total) throw AppUpdateFailure(overLimit)
            output?.write(buffer, 0, count)
            total += count
            onRead(buffer, count, total)
        }
    }

    private fun connect(uri: URI) = uri.toURL().openConnection() as HttpsURLConnection

    private fun <T> request(
        uri: URI,
        metadata: Boolean = false,
        open: (URI) -> HttpsURLConnection = ::connect,
        read: (HttpsURLConnection) -> T,
    ): T {
        if (Thread.currentThread().isInterrupted) throw InterruptedIOException()
        val connection = open(uri)
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = timeoutMillis
            connection.readTimeout = timeoutMillis
            connection.setRequestProperty("User-Agent", "DaysJi-Android-Updater")
            connection.setRequestProperty("Accept-Encoding", "identity")
            if (metadata) {
                connection.setRequestProperty("Accept", "application/vnd.github+json")
                connection.setRequestProperty("X-GitHub-Api-Version", "2026-03-10")
            }
            return read(connection)
        } finally {
            connection.disconnect()
        }
    }
}
