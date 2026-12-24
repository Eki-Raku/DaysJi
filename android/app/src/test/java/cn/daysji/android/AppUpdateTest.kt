package cn.daysji.android

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.InterruptedIOException

class AppUpdateTest {
    @Test
    fun parsesStableReleaseAndComparesNumericComponents() {
        val asset = AppUpdateRelease.select(release("1.10.0"), "1.9.99")!!
        assertEquals("1.10.0", asset.version)
        val response = asset.reply(skipped = true, ready = false)
        assertEquals(assetUrl("1.10.0"), response.getString("url"))
        assertEquals(true, response.getBoolean("available"))
        assertEquals(3L, response.getLong("size"))
        assertEquals("更新说明", response.getString("notes"))
        assertEquals(true, response.getBoolean("skipped"))
        assertEquals(false, response.getBoolean("ready"))
        assertEquals(true, asset.reply(skipped = true, ready = true).getBoolean("ready"))
        assertNull(AppUpdateRelease.select(release("1.10.0"), "1.10.0"))
        assertNull(AppUpdateRelease.select(release("1.10.0"), "1.10.1"))
        assertEquals("99999999999999999999.0.0",
            AppUpdateRelease.select(release("99999999999999999999.0.0"), "2147483647.0.0")?.version)
    }

    @Test
    fun rejectsUnstableAndNonCanonicalReleases() {
        for (version in listOf("1.02.3", "1.2", "1.2.3.4", "1.2.3-rc.1", "1.2.3+5", "１.2.3")) {
            reject(release(version))
        }
        reject(release().put("tag_name", "1.2.3"))
        reject(release().put("tag_name", "v1.2.3\n"))
        reject(release().put("prerelease", true))
        reject(release().put("draft", true))
        reject(release().put("draft", "false"))
        reject(release().put("html_url", "https://github.com/elsewhere/DaysJi/releases/tag/v1.2.3"))
        assertThrows(AppUpdateFailure::class.java) { AppUpdateRelease.select(release(), "1.0.0-dev") }
    }

    @Test
    fun rejectsMissingDuplicateOversizedAndUnverifiableAssets() {
        reject(release().put("assets", JSONArray()))
        reject(release().put("assets", JSONArray().put(asset()).put(asset())))
        for (invalid in listOf(
            asset().put("state", "new"),
            asset().put("size", 0),
            asset().put("size", "3"),
            asset().put("size", 3.5),
            asset().put("size", AppUpdateRelease.maxApkBytes + 1),
            asset().put("browser_download_url", "https://github.com/other/repo/releases/download/v1.2.3/DaysJi-1.2.3-Android.apk"),
            asset().put("browser_download_url", assetUrl("1.2.3") + "?extra=1"),
            asset().put("digest", JSONObject.NULL),
            asset().put("digest", "sha512:$abcDigest"),
            asset().put("digest", "sha256:abcd"),
        )) reject(release().put("assets", JSONArray().put(invalid)))
    }

    @Test
    fun acceptsOnlyExpectedGitHubAssetRedirects() {
        val host = "release-assets.githubusercontent.com"
        val url = "https://$host/github-production-release-asset/123/asset?x=1"
        assertEquals(url, AppUpdateRelease.redirect(url).toString())
        AppUpdateRelease.redirect("https://$host/github-production-release-asset-2e65be/123/asset")
        for (invalid in listOf(
            null, "http://$host/github-production-release-asset/123", "$url#x",
            "https://user@$host/github-production-release-asset/123",
            "https://$host.evil.example/github-production-release-asset/123",
            "https://$host:443/github-production-release-asset/123",
            "https://$host/other/123", "//${host}/github-production-release-asset/123",
        )) assertThrows(AppUpdateFailure::class.java) { AppUpdateRelease.redirect(invalid) }
    }

    @Test
    fun requiresExactSizeAndDigestBeforeAcceptingDownload() {
        val asset = AppUpdateRelease.select(release(), "1.0.0")!!
        val output = ByteArrayOutputStream()
        val progress = mutableListOf<Long>()
        AppUpdateNetwork.verifyDownload("abc".byteInputStream(), output, asset) { progress.add(it) }
        assertArrayEquals("abc".toByteArray(), output.toByteArray())
        assertEquals(listOf(3L), progress)
        for (bad in listOf("ab", "abcd", "xbc")) {
            assertThrows(AppUpdateFailure::class.java) {
                AppUpdateNetwork.verifyDownload(bad.byteInputStream(), ByteArrayOutputStream(), asset) {}
            }
        }
    }

    @Test
    fun interruptedTransferStopsBeforeWriting() {
        val asset = AppUpdateRelease.select(release(), "1.0.0")!!
        val output = ByteArrayOutputStream()
        val interrupted = try {
            Thread.currentThread().interrupt()
            runCatching { AppUpdateNetwork.verifyDownload("abc".byteInputStream(), output, asset) {} }
                .exceptionOrNull()
        } finally {
            Thread.interrupted()
        }
        assertEquals(InterruptedIOException::class.java, interrupted?.javaClass)
        assertEquals(0, output.size())
    }

    @Test
    fun verifiesPackageVersionCodeAndCurrentSignerSet() {
        val asset = AppUpdateRelease.select(release(), "1.0.0")!!
        val installed = AppUpdateRelease.Apk("cn.daysji.android", "1.0.0", 10, setOf("a", "b"))
        val candidate = installed.copy(versionName = "1.2.3", versionCode = 11, signers = setOf("b", "a"))
        AppUpdateRelease.verifyApk(asset, installed, candidate)
        for (bad in listOf(
            candidate.copy(packageName = "another.package"),
            candidate.copy(versionName = "1.2.4"),
            candidate.copy(versionCode = 10),
            candidate.copy(versionCode = 9),
            candidate.copy(signers = emptySet()),
            candidate.copy(signers = setOf("a")),
            candidate.copy(signers = setOf("a", "b", "c")),
        )) assertThrows(AppUpdateFailure::class.java) { AppUpdateRelease.verifyApk(asset, installed, bad) }
        assertThrows(AppUpdateFailure::class.java) {
            AppUpdateRelease.verifyApk(asset, installed.copy(signers = emptySet()), candidate.copy(signers = emptySet()))
        }
    }

    private fun reject(release: JSONObject) {
        assertThrows(AppUpdateFailure::class.java) { AppUpdateRelease.select(release, "1.0.0") }
    }

    private fun release(version: String = "1.2.3"): JSONObject = JSONObject()
        .put("tag_name", "v$version")
        .put("html_url", "https://github.com/Eki-Raku/DaysJi/releases/tag/v$version")
        .put("prerelease", false)
        .put("draft", false)
        .put("body", "更新说明")
        .put("assets", JSONArray().put(asset(version)))

    private fun asset(version: String = "1.2.3"): JSONObject = JSONObject()
        .put("name", "DaysJi-$version-Android.apk")
        .put("browser_download_url", assetUrl(version))
        .put("state", "uploaded")
        .put("size", 3)
        .put("digest", "sha256:$abcDigest")

    private fun assetUrl(version: String): String =
        "https://github.com/Eki-Raku/DaysJi/releases/download/v$version/DaysJi-$version-Android.apk"

    private companion object {
        const val abcDigest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    }
}
