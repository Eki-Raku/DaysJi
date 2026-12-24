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
    private var manifestStatus = 200
    private var headers = mapOf("X-RateLimit-Reset" to "1040")
    private val valid = """
        {"tag_name":"v0.1.4","draft":false,"prerelease":false,
         "html_url":"https://github.com/Eki-Raku/DaysJi/releases/tag/v0.1.4",
         "assets":[{"name":"DaysJi-0.1.4-Android.apk","size":123,"state":"uploaded",
           "browser_download_url":"https://github.com/Eki-Raku/DaysJi/releases/download/v0.1.4/DaysJi-0.1.4-Android.apk",
           "digest":"sha256:${"a".repeat(64)}"}]}
    """.trimIndent()
    private var manifestBody = valid
    private var apiBody = valid
    private var timeout = false
    private val lookup = AppUpdateNetwork.ReleaseLookup({ now }) { uri ->
        requests.add(uri.toString())
        val isApi = uri.toString() == api
        object : HttpsURLConnection(uri.toURL()) {
            override fun getResponseCode(): Int {
                assertFalse(instanceFollowRedirects)
                assertNull(getRequestProperty("Authorization"))
                if (!isApi) assertNull(getRequestProperty("X-GitHub-Api-Version"))
                if (!isApi && timeout) throw java.net.SocketTimeoutException()
                return if (isApi) status else manifestStatus
            }
            override fun getHeaderField(name: String) = headers[name]
            override fun getContentLengthLong() = -1L
            override fun getInputStream() = (if (isApi) apiBody else manifestBody).byteInputStream()
            override fun connect() = Unit
            override fun disconnect() = Unit
            override fun usingProxy() = false
            override fun getCipherSuite() = ""
            override fun getLocalCertificates(): Array<Certificate>? = null
            override fun getServerCertificates(): Array<Certificate> = emptyArray()
        }
    }

    @Test fun automaticUsesOnlyManifestEvenWhenCurrentAndManualRefreshesFromApi() {
        status = 200
        apiBody = valid.replace("0.1.4", "0.1.5")
        val fromFile = lookup.latest(automatic = true)!!
        assertNull(AppUpdateRelease.select(fromFile, "0.1.4"))
        assertEquals("0.1.4", AppUpdateRelease.select(fromFile, "0.1.3")!!.version)
        assertEquals("0.1.5", lookup.latest(automatic = false)!!.version)
        assertEquals(listOf(manifest, api), requests)
    }

    @Test fun automaticFallsBackOnTransportAndInvalidMetadata() {
        status = 200
        for (invalid in listOf("?", " ".repeat(512 * 1024 + 1), valid.replace("sha256:", "md5:"),
                valid.replace("Eki-Raku", "another"), valid.replace("0.1.4", "01.1.4"),
                valid.replace("uploaded", "new"))) {
            requests.clear()
            manifestBody = invalid
            assertEquals("0.1.4", lookup.latest(automatic = true)!!.version)
            assertEquals(listOf(manifest, api), requests)
        }
        manifestBody = valid
        for (code in listOf(302, 404, 503, 200)) {
            requests.clear()
            manifestStatus = code
            timeout = code == 200
            assertEquals("0.1.4", lookup.latest(automatic = true)!!.version)
            assertEquals(listOf(manifest, api), requests)
        }
    }

    @Test fun automaticNeverRetriesFailedManifestAfterRateLimit() {
        manifestStatus = 500
        status = 429
        assertThrows(AppUpdateFailure::class.java) { lookup.latest(automatic = true) }
        assertEquals(listOf(manifest, api), requests)
        requests.clear()
        assertThrows(AppUpdateFailure::class.java) { lookup.latest(automatic = true) }
        assertEquals(listOf(manifest), requests)
        manifestStatus = 200
        assertEquals("0.1.4", lookup.latest(automatic = false)!!.version)
        assertEquals(listOf(manifest, manifest), requests)
    }

    @Test fun usesTheSameSelectionAndWaitsForReset() {
        val result = lookup.latest(automatic = false)!!
        assertEquals("0.1.4", AppUpdateRelease.select(result, "0.1.3")!!.version)
        assertNull(AppUpdateRelease.select(result, "0.1.4"))
        assertNull(AppUpdateRelease.select(result, "0.1.5"))
        now = 1039
        lookup.latest(automatic = false)
        now = 1040
        status = 200
        lookup.latest(automatic = false)
        assertEquals(listOf(api, manifest, manifest, api), requests)
    }

    @Test fun retryAfterTakesPrecedence() {
        status = 429
        headers = headers + ("Retry-After" to "90")
        lookup.latest(automatic = false)
        now += 89
        lookup.latest(automatic = false)
        now++
        status = 404
        assertNull(lookup.latest(automatic = false))
        assertEquals(listOf(api, manifest, manifest, api), requests)
    }

    @Test fun neverTreatsABrokenMirrorAsCurrentOrUnpublished() {
        for (code in listOf(302, 404, 429, 500)) {
            manifestStatus = code
            assertThrows(AppUpdateFailure::class.java) { lookup.latest(automatic = false) }
        }
        manifestStatus = 200
        for (bad in listOf("?", " ".repeat(512 * 1024 + 1), valid.replace("sha256:", "md5:"),
                valid.replace("Eki-Raku", "elsewhere"))) {
            manifestBody = bad
            assertThrows(AppUpdateFailure::class.java) {
                AppUpdateRelease.select(lookup.latest(automatic = false)!!, "0.1.3")
            }
        }
        assertEquals(1, requests.count { it == api })
    }

    @Test fun leavesNormalErrorsAndUnpublishedResultsAlone() {
        status = 404
        assertNull(lookup.latest(automatic = false))
        status = 503
        assertThrows(AppUpdateFailure::class.java) { lookup.latest(automatic = false) }
        status = 200
        apiBody = "invalid"
        assertThrows(AppUpdateFailure::class.java) { lookup.latest(automatic = false) }
        assertEquals(listOf(api, api, api), requests)
    }
}
