package cn.daysji.android

import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URISyntaxException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection

internal data class VoiceAsset(val name: String, val url: String, val size: Long, val sha256: String)

internal data class VoicePackState(val state: String, val received: Long, val total: Long, val error: String? = null)

internal class VoicePack(
    root: File,
    assets: List<VoiceAsset>,
    private val openConnection: (URI) -> HttpsURLConnection = { it.toURL().openConnection() as HttpsURLConnection },
    private val usableSpace: (File) -> Long = { it.usableSpace },
) {
    private val root = root.absoluteFile
    private val parent = requireNotNull(this.root.parentFile)
    private val staging = File(parent, "${this.root.name}.part")
    private val marker = File(this.root, markerName)
    private val assets = assets.toList()
    private val total = this.assets.fold(0L) { bytes, asset ->
        require(asset.name.isNotEmpty() && asset.name !in listOf(".", "..", markerName) &&
            '/' !in asset.name && '\\' !in asset.name && '\u0000' !in asset.name)
        require(asset.size >= 0 && asset.sha256.matches(sha256Pattern))
        Math.addExact(bytes, asset.size)
    }

    init {
        require(this.assets.isNotEmpty() && this.assets.distinctBy { it.name }.size == this.assets.size)
    }

    private val lock = Any()
    private val worker = Executors.newSingleThreadExecutor { daemon("voice-pack", it) }
    private var active: Transfer? = null
    private var lastFailure: VoicePackState? = null
    private var invalidated = false
    private var revision = 0L

    fun status(): VoicePackState = synchronized(lock) { snapshot() }

    fun download(): VoicePackState = synchronized(lock) {
        if (active != null || hasInstalled()) return@synchronized snapshot()
        val transfer = Transfer()
        active = transfer
        lastFailure = null
        worker.execute { downloadInBackground(transfer) }
        snapshot()
    }

    fun cancel(): VoicePackState = synchronized(lock) {
        val transfer = active ?: return@synchronized snapshot()
        active = null
        transfer.thread?.interrupt()
        transfer.connection?.let { connection ->
            transfer.connection = null
            daemon("voice-pack-cancel", Runnable { disconnect(connection) }).start()
        }
        snapshot()
    }

    fun installed(): File? = synchronized(lock) { root.takeIf { hasInstalled() } }

    fun verifyInstalled(): Boolean {
        val expectedRevision = synchronized(lock) { if (hasInstalled()) revision else return false }
        return try {
            for (asset in assets) File(root, asset.name).inputStream().use { verifyBytes(it, asset) }
            synchronized(lock) { revision == expectedRevision && hasInstalled() }
        } catch (_: Exception) {
            false
        }
    }

    fun invalidate(): Unit = synchronized(lock) {
        invalidated = true
        revision++
        lastFailure = null
        if (Files.isDirectory(root.toPath(), NOFOLLOW_LINKS) && !marker.delete() && marker.exists()) {
            lastFailure = VoicePackState("failed", 0, total, storageError)
        }
    }

    private fun snapshot(): VoicePackState {
        active?.let { return VoicePackState("downloading", it.received, total) }
        return if (hasInstalled()) VoicePackState("ready", total, total)
        else lastFailure ?: VoicePackState("missing", 0, total)
    }

    private fun hasInstalled(): Boolean = !invalidated && Files.isDirectory(root.toPath(), NOFOLLOW_LINKS) &&
        Files.isRegularFile(marker.toPath(), NOFOLLOW_LINKS) && assets.all { asset ->
            val file = File(root, asset.name)
            Files.isRegularFile(file.toPath(), NOFOLLOW_LINKS) && file.length() == asset.size
        }

    private fun downloadInBackground(transfer: Transfer) {
        synchronized(lock) {
            if (active !== transfer) return
            transfer.thread = Thread.currentThread()
        }
        var failure = downloadError
        try {
            removeTree(staging)
            checkActive(transfer)
            removeTree(root)
            Files.createDirectories(parent.toPath())
            if (usableSpace(parent) < total) throw Failure(spaceError)
            Files.createDirectory(staging.toPath())
            for (asset in assets) receive(transfer, asset)
            Files.createFile(File(staging, markerName).toPath())
            synchronized(lock) {
                checkActive(transfer)
                Files.move(staging.toPath(), root.toPath(), ATOMIC_MOVE)
                invalidated = false
                revision++
                active = null
            }
        } catch (error: Failure) {
            failure = error.message
        } catch (_: SocketTimeoutException) {
            failure = timeoutError
        } catch (_: Exception) {
            val remaining = maxOf(1L, total - transfer.received)
            if (runCatching { parent.isDirectory && usableSpace(parent) < remaining }.getOrDefault(false)) {
                failure = spaceError
            }
        } finally {
            // The same worker cleans up before any queued retry can use this directory.
            runCatching { removeTree(staging) }
            synchronized<Unit>(lock) {
                transfer.thread = null
                if (active === transfer) {
                    lastFailure = VoicePackState("failed", transfer.received, total, failure)
                    active = null
                }
            }
        }
    }

    private fun receive(transfer: Transfer, asset: VoiceAsset) {
        var uri = parseUri(asset.url)
        repeat(maxRedirects + 1) { hop ->
            checkActive(transfer)
            val connection = openConnection(checkUri(uri))
            try {
                synchronized(lock) {
                    transfer.connection = connection
                    checkActive(transfer)
                }
                connection.instanceFollowRedirects = false
                connection.useCaches = false
                connection.connectTimeout = timeoutMillis
                connection.readTimeout = timeoutMillis
                connection.setRequestProperty("Accept-Encoding", "identity")
                checkActive(transfer)
                when (connection.responseCode) {
                    200 -> {
                        checkActive(transfer)
                        val length = connection.contentLengthLong
                        if (length >= 0 && length != asset.size) throw Failure(sizeError)
                        connection.inputStream.use { input ->
                            FileOutputStream(File(staging, asset.name)).use { output ->
                                verifyBytes(input, asset, { checkActive(transfer) }) { buffer, count ->
                                    output.write(buffer, 0, count)
                                    synchronized(lock) { transfer.received += count }
                                }
                                output.fd.sync()
                            }
                        }
                        return
                    }
                    301, 302, 303, 307, 308 -> {
                        if (hop == maxRedirects) throw Failure("语音包下载重定向次数过多")
                        val location = connection.getHeaderField("Location") ?: throw Failure(addressError)
                        uri = uri.resolve(parseUri(location))
                    }
                    else -> throw Failure(downloadError)
                }
            } finally {
                val closeHere = synchronized(lock) {
                    if (transfer.connection !== connection) return@synchronized false
                    transfer.connection = null
                    true
                }
                if (closeHere) disconnect(connection)
            }
        }
    }

    private fun checkActive(transfer: Transfer) {
        if (synchronized(lock) { active !== transfer }) throw InterruptedIOException()
        if (System.nanoTime() - transfer.started >= maxDownloadNanos) throw Failure(timeoutError)
    }

    private class Transfer {
        val started = System.nanoTime()
        var received = 0L
        var thread: Thread? = null
        var connection: HttpsURLConnection? = null
    }

    private class Failure(override val message: String) : Exception(message)

    private companion object {
        const val markerName = ".complete"
        const val timeoutMillis = 15_000
        const val maxRedirects = 5
        const val downloadError = "语音包下载失败，请重试"
        const val timeoutError = "语音包下载超时，请重试"
        const val spaceError = "存储空间不足，无法下载语音包"
        const val storageError = "无法更新语音包存储，请重试"
        const val addressError = "语音包下载地址不受信任"
        const val sizeError = "语音包文件大小校验失败"
        val sha256Pattern = Regex("[0-9a-fA-F]{64}")
        val maxDownloadNanos = TimeUnit.MINUTES.toNanos(60)

        fun daemon(name: String, task: Runnable): Thread = Thread(task, name).apply { isDaemon = true }

        fun disconnect(connection: HttpsURLConnection) {
            runCatching { connection.disconnect() }
        }

        fun parseUri(value: String): URI = try {
            URI(value)
        } catch (_: URISyntaxException) {
            throw Failure(addressError)
        }

        fun checkUri(uri: URI): URI {
            val host = uri.host?.lowercase(Locale.ROOT) ?: throw Failure(addressError)
            if (!"https".equals(uri.scheme, ignoreCase = true) || uri.rawUserInfo != null ||
                uri.rawFragment != null || uri.port !in listOf(-1, 443) ||
                !(host == "huggingface.co" || host.endsWith(".hf.co") || host.endsWith(".huggingface.co"))
            ) throw Failure(addressError)
            return uri
        }

        fun removeTree(file: File) {
            val path = file.toPath()
            if (Files.isDirectory(path, NOFOLLOW_LINKS)) {
                file.listFiles()?.forEach { removeTree(it) }
            }
            Files.deleteIfExists(path)
        }

        fun verifyBytes(
            input: InputStream,
            asset: VoiceAsset,
            checkpoint: () -> Unit = {},
            write: (ByteArray, Int) -> Unit = { _, _ -> },
        ) {
            val digest = MessageDigest.getInstance("SHA-256")
            val buffer = ByteArray(64 * 1024)
            var received = 0L
            while (true) {
                checkpoint()
                val count = input.read(buffer)
                checkpoint()
                if (count < 0) break
                if (count > asset.size - received) throw Failure(sizeError)
                write(buffer, count)
                digest.update(buffer, 0, count)
                received += count
            }
            if (received != asset.size) throw Failure(sizeError)
            val sha256 = digest.digest().joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
            if (!sha256.equals(asset.sha256, ignoreCase = true)) throw Failure("语音包 SHA-256 校验失败")
        }
    }
}
