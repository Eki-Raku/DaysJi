package cn.daysji.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.InterruptedIOException
import java.net.URI
import java.util.concurrent.TimeUnit

class AppUpdateCacheTest {
    @get:Rule val temp = TemporaryFolder()

    private val directory get() = File(temp.root, "updates")
    private val cache get() = AppUpdateCache(directory)
    private val asset = AppUpdateRelease.Asset(
        "1.2.3", "", 3L,
        URI("https://github.com/Eki-Raku/DaysJi/releases/download/v1.2.3/DaysJi-1.2.3-Android.apk"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    )

    @Test
    fun reusesVerifiedApkAcrossCacheInstancesAndReleaseNotesChanges() {
        val apk = prepare()
        val refreshed = asset.copy(notes = "补充说明")
        assertEquals(apk, cache.find(refreshed) {})
        assertEquals(apk, cache.prepare(refreshed, { error("unexpected download") }) {})
        assertEquals(listOf(apk), directory.listFiles()?.toList())
    }

    @Test
    fun replacementAssetAndDifferentVersionCannotUseCachedApk() {
        val apk = prepare()
        for (different in listOf(
            asset.copy(version = "1.2.4"),
            asset.copy(url = URI("https://github.com/Eki-Raku/DaysJi/releases/download/v1.2.4/DaysJi-1.2.4-Android.apk")),
            asset.copy(size = 4),
            asset.copy(sha256 = "a".repeat(64)),
        )) {
            assertNull(cache.find(different) { error("unexpected APK validation") })
        }
        assertEquals(apk, cache.find(asset) {})
    }

    @Test
    fun rejectsTamperedFilesAndFilesThatNoLongerPassPackageValidation() {
        val corrupted = prepare().apply { writeText("xyz") }
        assertNull(cache.find(asset) { error("unexpected APK validation") })
        assertFalse(corrupted.exists())

        val invalid = prepare()
        assertNull(cache.find(asset) { throw AppUpdateFailure("安装包签名与当前应用不符") })
        assertFalse(invalid.exists())
        assertEquals(prepare(), cache.find(asset) {})
    }

    @Test
    fun failedTransferOrPackageValidationNeverPublishesPartialApk() {
        assertThrows(InterruptedIOException::class.java) {
            cache.prepare(asset, { output ->
                output.write('a'.code)
                throw InterruptedIOException()
            }) { error("unexpected APK validation") }
        }
        assertThrows(AppUpdateFailure::class.java) { prepare { throw AppUpdateFailure("版本不符") } }
        assertTrue(directory.listFiles()?.isEmpty() == true)
        assertNull(cache.find(asset) { error("unexpected APK validation") })
    }

    @Test
    fun interruptedRevalidationPreservesPublishedApk() {
        val apk = prepare()
        assertThrows(InterruptedIOException::class.java) {
            cache.find(asset) { throw InterruptedIOException() }
        }
        assertEquals(apk, cache.find(asset) {})
    }

    @Test
    fun expirationCleansUpdaterFilesOnly() {
        val apk = prepare()
        val partial = File(directory, "00000000-0000-0000-0000-000000000000.part.apk").apply { createNewFile() }
        val unrelated = File(directory, "other.apk").apply { createNewFile() }
        cache.cleanExpired(System.currentTimeMillis() + TimeUnit.HOURS.toMillis(25))
        assertFalse(apk.exists())
        assertFalse(partial.exists())
        assertTrue(unrelated.exists())
    }

    private fun prepare(verifyApk: (File) -> Unit = {}): File = cache.prepare(asset, { output ->
        AppUpdateNetwork.verifyDownload("abc".byteInputStream(), output, asset) {}
    }, verifyApk)
}
