package cn.daysji.android

import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.io.OutputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.TimeUnit

// All access is serialized on the updater's worker, including across Activity instances.
internal class AppUpdateCache(private val directory: File) {
    fun find(asset: AppUpdateRelease.Asset, verifyApk: (File) -> Unit): File? {
        val apk = fileFor(asset)
        if (!apk.isFile) return null
        try {
            if (apk.length() != asset.size) throw AppUpdateFailure("安装包大小与发布信息不符")
            apk.inputStream().use { AppUpdateNetwork.verifyCached(it, asset) }
            verifyApk(apk)
            return apk
        } catch (error: InterruptedIOException) {
            throw error
        } catch (_: IOException) {
            apk.delete()
            return null
        }
    }

    fun prepare(
        asset: AppUpdateRelease.Asset,
        download: (OutputStream) -> Unit,
        verifyApk: (File) -> Unit,
    ): File {
        find(asset, verifyApk)?.let { return it }
        if (!directory.mkdirs() && !directory.isDirectory) throw AppUpdateFailure("无法创建应用更新缓存")
        val partial = File(directory, "${UUID.randomUUID()}.part.apk")
        try {
            // The network transfer verifies exact length and digest while writing the temporary APK.
            partial.outputStream().buffered().use(download)
            if (Thread.currentThread().isInterrupted) throw InterruptedIOException()
            verifyApk(partial)
            if (Thread.currentThread().isInterrupted) throw InterruptedIOException()
            val apk = fileFor(asset)
            if (!partial.renameTo(apk)) throw AppUpdateFailure("无法保存已下载的安装包")
            return apk
        } finally {
            partial.delete()
        }
    }

    fun cleanExpired(now: Long = System.currentTimeMillis()) {
        val cutoff = now - lifetime
        directory.listFiles()?.forEach { file ->
            if (cacheName.matches(file.name) && file.isFile && file.lastModified() < cutoff) file.delete()
        }
    }

    private fun fileFor(asset: AppUpdateRelease.Asset): File {
        val identity = "${asset.version}\n${asset.url}\n${asset.size}\n${asset.sha256}"
        val key = MessageDigest.getInstance("SHA-256").digest(identity.toByteArray()).toHexString()
        return File(directory, "$key.apk")
    }

    private companion object {
        val cacheName = Regex("(?:[0-9a-f]{64}\\.apk|[0-9a-f-]{36}\\.(?:part\\.apk|part|apk))")
        val lifetime = TimeUnit.HOURS.toMillis(24)
    }
}
