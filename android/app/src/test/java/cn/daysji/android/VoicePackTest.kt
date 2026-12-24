package cn.daysji.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.InputStream
import java.net.SocketTimeoutException
import java.net.URI
import java.security.cert.Certificate
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.HttpsURLConnection

class VoicePackTest {
    @get:Rule val temp = TemporaryFolder()

    private val root get() = File(temp.root, "voice-v1")
    private val staging get() = File(temp.root, "voice-v1.part")
    private val asset = VoiceAsset(
        "model.bin", "https://huggingface.co/org/repo/resolve/main/model.bin", 3L,
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    )

    @Test
    fun publishesAllFilesAfterRedirectsAndFindsThemOnRestart() {
        val second = asset.copy(name = "tokens.txt", url = asset.url.replace("model.bin", "tokens.txt"))
        val routes = mapOf(
            asset.url to Response(code = 302, location = "/next"),
            "https://huggingface.co/next" to Response(code = 307, location = "https://cdn-lfs.hf.co/model"),
            "https://cdn-lfs.hf.co/model" to Response(code = 302, location = "https://cdn-lfs.huggingface.co/model"),
            "https://cdn-lfs.huggingface.co/model" to Response(body = "abc".byteInputStream(), length = 3L),
            second.url to Response(body = "abc".byteInputStream()),
        )
        val calls = AtomicInteger()
        // Files from an interrupted earlier process are incomplete until the next download replaces them.
        staging.mkdirs()
        File(staging, asset.name).writeText("old")
        File(staging, ".complete").createNewFile()
        val pack = VoicePack(root, listOf(asset, second), { uri ->
            calls.incrementAndGet()
            FakeConnection(uri, routes.getValue(uri.toString()))
        })

        assertEquals(VoicePackState("missing", 0, 6), pack.status())
        assertNull(pack.installed())
        assertEquals(0, calls.get())
        assertEquals(VoicePackState("downloading", 0, 6), pack.download())
        assertEquals(VoicePackState("ready", 6, 6), awaitState(pack, "ready"))
        assertEquals(5, calls.get())
        assertEquals(root, pack.installed())
        assertFalse(staging.exists())
        assertEquals("abc", File(root, asset.name).readText())
        assertEquals("abc", File(root, second.name).readText())

        val restarted = VoicePack(root, listOf(asset, second), { error("unexpected network request") })
        assertEquals(VoicePackState("ready", 6, 6), restarted.download())
        assertTrue(restarted.verifyInstalled())
        assertTrue(File(root, second.name).delete())
        assertEquals(VoicePackState("missing", 0, 6), restarted.status())
        assertNull(restarted.installed())
        assertFalse(restarted.verifyInstalled())
    }

    @Test
    fun invalidatesSameLengthCorruptionAndDownloadsAgain() {
        val pack = pack { Response(body = "abc".byteInputStream()) }
        pack.download()
        awaitState(pack, "ready")
        File(root, asset.name).writeText("xyz")
        assertEquals(root, pack.installed())
        assertFalse(pack.verifyInstalled())

        pack.invalidate()
        assertEquals(VoicePackState("missing", 0, 3), pack.status())
        assertNull(VoicePack(root, listOf(asset)).installed())
        pack.download()
        awaitState(pack, "ready")
        assertTrue(pack.verifyInstalled())
    }

    @Test
    fun rejectsIncorrectHeaderShortLongAndCorruptResponsesThenRetries() {
        val responses = listOf(
            Response(body = "abc".byteInputStream(), length = 4L),
            Response(body = "ab".byteInputStream()),
            Response(body = "abcd".byteInputStream()),
            Response(body = "xyz".byteInputStream(), length = 3L),
            Response(body = "abc".byteInputStream()),
        ).iterator()
        val pack = pack { responses.next() }
        for (expected in listOf("大小", "大小", "大小", "SHA-256")) {
            pack.download()
            assertTrue(awaitState(pack, "failed").error.orEmpty().contains(expected))
            assertNull(pack.installed())
            assertFalse(root.exists())
            assertFalse(staging.exists())
        }
        pack.download()
        awaitState(pack, "ready")
        assertTrue(pack.verifyInstalled())
    }

    @Test
    fun cancellationAbortsTheConnectionAndSerializesAnImmediateRetry() {
        val reading = CountDownLatch(1)
        val disconnected = CountDownLatch(1)
        val finishRead = Semaphore(0)
        val calls = AtomicInteger()
        val blocking = object : InputStream() {
            private var first = true

            override fun read(): Int = error("expected bulk read")

            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                if (first) {
                    first = false
                    buffer[offset] = 'a'.code.toByte()
                    return 1
                }
                reading.countDown()
                finishRead.acquireUninterruptibly()
                return -1
            }
        }
        val pack = pack {
            if (calls.incrementAndGet() == 1) Response(body = blocking, onDisconnect = { disconnected.countDown() })
            else Response(body = "abc".byteInputStream())
        }
        try {
            pack.download()
            assertTrue(reading.await(5, TimeUnit.SECONDS))
            assertEquals(VoicePackState("downloading", 1, 3), pack.download())
            assertEquals(1, calls.get())
            assertEquals(VoicePackState("missing", 0, 3), pack.cancel())
            assertTrue(disconnected.await(5, TimeUnit.SECONDS))
            assertNull(pack.installed())
            assertFalse(root.exists())

            assertEquals(VoicePackState("downloading", 0, 3), pack.download())
            assertEquals(1, calls.get())
            finishRead.release()
            assertEquals(VoicePackState("ready", 3, 3), awaitState(pack, "ready"))
            assertEquals(2, calls.get())
            assertFalse(staging.exists())
            assertTrue(pack.verifyInstalled())
        } finally {
            finishRead.release()
        }
    }

    @Test
    fun rejectsUntrustedUrlsBeforeOpeningTheConnection() {
        for (url in listOf(
            "http://huggingface.co/model",
            "https://hf.co/model",
            "https://huggingface.co.evil.example/model",
            "https://fakehf.co/model",
            "https://user@huggingface.co/model",
            "https://huggingface.co:8443/model",
        )) {
            val calls = AtomicInteger()
            val pack = VoicePack(root, listOf(asset.copy(url = url)), { uri ->
                calls.incrementAndGet()
                FakeConnection(uri, Response())
            })
            pack.download()
            assertTrue(awaitState(pack, "failed").error.orEmpty().contains("地址"))
            assertEquals(0, calls.get())
        }
    }

    @Test
    fun validatesEveryRedirectAndCapsTheirNumber() {
        val calls = AtomicInteger()
        val untrusted = pack {
            calls.incrementAndGet()
            Response(code = 302, location = "//hf.co.evil.example/model?token=private")
        }
        untrusted.download()
        assertEquals("语音包下载地址不受信任", awaitState(untrusted, "failed").error)
        assertEquals(1, calls.get())

        calls.set(0)
        val loop = pack {
            calls.incrementAndGet()
            Response(code = 302, location = "/loop")
        }
        loop.download()
        assertTrue(awaitState(loop, "failed").error.orEmpty().contains("重定向"))
        assertEquals(6, calls.get())
    }

    @Test
    fun reportsTimeoutWithoutExposingTheExceptionMessage() {
        val pack = pack { throw SocketTimeoutException("https://huggingface.co/model?token=private") }
        pack.download()
        assertEquals("语音包下载超时，请重试", awaitState(pack, "failed").error)
        assertNull(pack.installed())
    }

    @Test
    fun reportsInsufficientStorageBeforeOpeningAConnection() {
        val pack = VoicePack(root, listOf(asset), { error("unexpected network request") }, { 2L })
        pack.download()
        assertEquals("存储空间不足，无法下载语音包", awaitState(pack, "failed").error)
        assertNull(pack.installed())
        assertFalse(staging.exists())
    }

    private fun pack(response: () -> Response) = VoicePack(root, listOf(asset), { uri -> FakeConnection(uri, response()) })

    private fun awaitState(pack: VoicePack, expected: String): VoicePackState {
        val started = System.nanoTime()
        var state = pack.status()
        while (state.state == "downloading" && System.nanoTime() - started < TimeUnit.SECONDS.toNanos(5)) {
            Thread.sleep(5)
            state = pack.status()
        }
        assertEquals(state.toString(), expected, state.state)
        return state
    }

    private class Response(
        val code: Int = 200,
        val body: InputStream = "".byteInputStream(),
        val length: Long = -1L,
        val location: String? = null,
        val onDisconnect: () -> Unit = {},
    )

    private class FakeConnection(uri: URI, private val response: Response) : HttpsURLConnection(uri.toURL()) {
        override fun getResponseCode(): Int {
            assertFalse(instanceFollowRedirects)
            assertTrue(connectTimeout > 0)
            assertTrue(readTimeout > 0)
            return response.code
        }

        override fun getHeaderField(name: String): String? = response.location.takeIf { name == "Location" }
        override fun getContentLengthLong(): Long = response.length
        override fun getInputStream(): InputStream = response.body
        override fun connect() = Unit
        override fun disconnect() = response.onDisconnect()
        override fun usingProxy(): Boolean = false
        override fun getCipherSuite(): String = ""
        override fun getLocalCertificates(): Array<Certificate>? = null
        override fun getServerCertificates(): Array<Certificate> = emptyArray()
    }
}
