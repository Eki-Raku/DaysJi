package cn.daysji.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.security.cert.Certificate
import javax.net.ssl.HttpsURLConnection

class AppUpdateSourceTest {
    private val api = AppUpdateRelease.latest
    private val manifest = AppUpdateRelease.manifest
    private val requests = mutableListOf<String>()
    private var now = 1000L
    private var status = 403
    private var backupStatus = 200
    private var headers = mapOf("X-RateLimit-Reset" to "1040")
    private val valid = """
        {"tag_name":"v0.1.4","draft":false,"prerelease":false,
         "html_url":"https://github.com/Eki-Raku/DaysJi/releases/tag/v0.1.4",
         "assets":[{"name":"DaysJi-0.1.4-Android.apk","size":123,"state":"uploaded",
           "browser_download_url":"https://github.com/Eki-Raku/DaysJi/releases/download/v0.1.4/DaysJi-0.1.4-Android.apk",
           "digest":"sha256:${"a".repeat(64)}"}]}
    """.trimIndent()
    private var body = valid
    private val lookup = AppUpdateNetwork.ReleaseLookup({ now }) { uri ->
        requests.add(uri.toString())
        val primary = uri.toString() == api
        object : HttpsURLConnection(uri.toURL()) {
            override fun getResponseCode(): Int {
                assertFalse(instanceFollowRedirects)
                assertNull(getRequestProperty("Authorization"))
                if (!primary) assertNull(getRequestProperty("X-GitHub-Api-Version"))
                return if (primary) status else backupStatus
            }
            override fun getHeaderField(name: String) = headers[name]
            override fun getContentLengthLong() = -1L
            override fun getInputStream() = body.byteInputStream()
            override fun connect() = Unit
            override fun disconnect() = Unit
            override fun usingProxy() = false
            override fun getCipherSuite() = ""
            override fun getLocalCertificates(): Array<Certificate>? = null
            override fun getServerCertificates(): Array<Certificate> = emptyArray()
        }
    }

    @Test fun usesTheSameSelectionAndWaitsForReset() {
        val result = lookup.latest()!!
        assertEquals("0.1.4", AppUpdateRelease.select(result, "0.1.3")!!.version)
        assertNull(AppUpdateRelease.select(result, "0.1.4"))
        assertNull(AppUpdateRelease.select(result, "0.1.5"))
        now = 1039
        lookup.latest()
        now = 1040
        status = 200
        lookup.latest()
        assertEquals(listOf(api, manifest, manifest, api), requests)
    }

    @Test fun retryAfterTakesPrecedence() {
        status = 429
        headers = headers + ("Retry-After" to "90")
        lookup.latest()
        now += 89
        lookup.latest()
        now++
        status = 404
        assertNull(lookup.latest())
        assertEquals(listOf(api, manifest, manifest, api), requests)
    }

    @Test fun neverTreatsABrokenMirrorAsCurrentOrUnpublished() {
        for (code in listOf(302, 404, 429, 500)) {
            backupStatus = code
            assertThrows(AppUpdateFailure::class.java) { lookup.latest() }
        }
        backupStatus = 200
        for (bad in listOf("?", " ".repeat(512 * 1024 + 1), valid.replace("sha256:", "md5:"),
                valid.replace("Eki-Raku", "elsewhere"))) {
            body = bad
            assertThrows(AppUpdateFailure::class.java) {
                AppUpdateRelease.select(lookup.latest()!!, "0.1.3")
            }
        }
        assertEquals(1, requests.count { it == api })
    }

    @Test fun leavesNormalErrorsAndUnpublishedResultsAlone() {
        status = 404
        assertNull(lookup.latest())
        status = 503
        assertThrows(AppUpdateFailure::class.java) { lookup.latest() }
        status = 200
        body = "invalid"
        assertThrows(AppUpdateFailure::class.java) { lookup.latest() }
        assertEquals(listOf(api, api, api), requests)
    }
}
