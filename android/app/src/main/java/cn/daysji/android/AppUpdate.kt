package cn.daysji.android

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.InterruptedIOException
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit

class AppUpdateFileProvider : FileProvider()

internal class AppUpdate(private val activity: Activity) {
    private val main = Handler(Looper.getMainLooper())
    private val cache = File(activity.cacheDir, "updates")
    private var job: Future<*>? = null
    private var closed = false
    private var selected: AppUpdateRelease.Asset? = null
    private var sharedApk: File? = null
    private var progress: Progress? = null

    private class Progress(val total: Long) {
        @Volatile var received = 0L
    }

    init {
        val directory = cache
        worker.execute { cleanExpired(directory) }
    }

    fun handle(op: String, args: JSONObject, reply: (JSONObject?, String?) -> Unit) {
        requireMainThread()
        if (closed) return reply(null, "应用更新已关闭")
        if (args.length() != 0) return reply(null, "应用更新操作不接受参数")
        when (op) {
            "updateCheck" -> checkRelease(reply)
            "updateInstall" -> install(reply)
            "updateSettings" -> {
                val result = runCatching { openSettings() }
                reply(null, result.exceptionOrNull()?.let(::displayError))
            }
            "updateProgress" -> reply(JSONObject()
                .put("received", progress?.received ?: 0L)
                .put("total", progress?.total ?: 0L), null)
            else -> reply(null, "不支持的应用更新操作")
        }
    }

    // Forward from the host Activity. The installer can finish through confirmation or cancellation.
    fun onActivityResult(requestCode: Int): Boolean {
        requireMainThread()
        if (requestCode != installRequest) return false
        sharedApk?.let(::discard)
        sharedApk = null
        return true
    }

    fun close() {
        requireMainThread()
        closed = true
        job?.cancel(true)
        job = null
        selected = null
        progress = null
        // Android may still need the shared URI after this Activity is destroyed.
        sharedApk = null
    }

    private fun checkRelease(reply: (JSONObject?, String?) -> Unit) {
        if (job != null) return reply(null, busy)
        selected = null
        runOnWorker(reply, work = {
            val release = AppUpdateNetwork.latest()
            if (release == null) {
                null to JSONObject().put("available", false).put("unpublished", true)
            } else {
                val asset = AppUpdateRelease.select(release, installed(0).versionName.orEmpty())
                asset to (asset?.reply() ?: JSONObject().put("available", false))
            }
        }) { (asset, response) ->
            selected = asset
            response
        }
    }

    private fun install(reply: (JSONObject?, String?) -> Unit) {
        if (job != null || sharedApk != null) return reply(null, busy)
        val asset = selected ?: return reply(null, "请先检查可用的应用更新")
        val permission = runCatching { activity.packageManager.canRequestPackageInstalls() }
        permission.exceptionOrNull()?.let { return reply(null, displayError(it)) }
        if (!permission.getOrThrow()) return reply(status("permission"), null)

        val download = Progress(asset.size)
        progress = download
        runOnWorker(reply, rejected = ::discard, work = { prepareApk(asset, download) }) { apk ->
            if (!activity.packageManager.canRequestPackageInstalls()) {
                discard(apk)
                status("permission")
            } else {
                launchInstaller(apk)
                status("launched")
            }
        }
    }

    private fun prepareApk(asset: AppUpdateRelease.Asset, download: Progress): File {
        val current = installed(PackageManager.GET_SIGNING_CERTIFICATES).toApk()
        if (current.versionName == asset.version) throw AppUpdateFailure("当前应用已是此版本")
        if (!cache.mkdirs() && !cache.isDirectory) throw AppUpdateFailure("无法创建应用更新缓存")
        val id = UUID.randomUUID().toString()
        val partial = File(cache, "$id.part")
        val apk = File(cache, "$id.apk")
        var ready = false
        try {
            partial.outputStream().buffered().use { output ->
                AppUpdateNetwork.download(asset, output) { download.received = it }
            }
            if (Thread.currentThread().isInterrupted) throw InterruptedIOException()
            if (!partial.renameTo(apk)) throw AppUpdateFailure("无法保存已下载的安装包")
            val candidate = archive(apk) ?: throw AppUpdateFailure("无法读取安装包信息")
            AppUpdateRelease.verifyApk(asset, current, candidate.toApk())
            ready = true
            return apk
        } finally {
            partial.delete()
            if (!ready) apk.delete()
        }
    }

    @Suppress("DEPRECATION")
    private fun installed(flags: Int): PackageInfo =
        activity.packageManager.getPackageInfo(activity.packageName, flags)

    @Suppress("DEPRECATION")
    private fun archive(apk: File): PackageInfo? =
        activity.packageManager.getPackageArchiveInfo(apk.absolutePath, PackageManager.GET_SIGNING_CERTIFICATES)

    private fun PackageInfo.toApk(): AppUpdateRelease.Apk {
        val currentSigners = signingInfo?.let { info ->
            if (info.hasMultipleSigners()) info.apkContentsSigners.orEmpty().asList()
            else listOfNotNull(info.signingCertificateHistory?.lastOrNull())
        }.orEmpty()
        return AppUpdateRelease.Apk(packageName, versionName, longVersionCode,
            currentSigners.map { it.toByteArray().toHexString() }.toSet())
    }

    private fun openSettings() {
        requireForeground()
        val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.fromParts("package", activity.packageName, null))
        activity.startActivity(systemIntent(intent, "无法打开本应用的安装权限设置"))
    }

    @Suppress("DEPRECATION")
    private fun launchInstaller(apk: File) {
        requireForeground()
        val uri = FileProvider.getUriForFile(activity, AppUpdateRelease.authority, apk)
        val intent = Intent(Intent.ACTION_INSTALL_PACKAGE)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .putExtra(Intent.EXTRA_RETURN_RESULT, true)
        intent.clipData = ClipData.newRawUri("DaysJi APK", uri)
        activity.startActivityForResult(systemIntent(intent, "未找到系统安装程序"), installRequest)
        sharedApk = apk
    }

    @Suppress("DEPRECATION")
    private fun systemIntent(intent: Intent, error: String): Intent {
        val target = activity.packageManager.queryIntentActivities(
            intent, PackageManager.MATCH_SYSTEM_ONLY or PackageManager.MATCH_DEFAULT_ONLY,
        ).firstOrNull { it.activityInfo.exported }?.activityInfo ?: throw AppUpdateFailure(error)
        return intent.setClassName(target.packageName, target.name)
    }

    private fun requireForeground() {
        if (activity.isFinishing || activity.isDestroyed || !activity.hasWindowFocus()) {
            throw AppUpdateFailure("请返回大世记后重试应用更新")
        }
    }

    private fun <T> runOnWorker(
        reply: (JSONObject?, String?) -> Unit,
        rejected: (T) -> Unit = {},
        work: () -> T,
        complete: (T) -> JSONObject,
    ) {
        job = worker.submit {
            val result = runCatching(work)
            main.post {
                job = null
                progress = null
                if (closed || activity.isDestroyed || activity.isFinishing) {
                    result.onSuccess(rejected)
                    return@post
                }
                val response = result.mapCatching { value ->
                    try {
                        complete(value)
                    } catch (failure: Exception) {
                        rejected(value)
                        throw failure
                    }
                }
                reply(response.getOrNull(), response.exceptionOrNull()?.let(::displayError))
            }
        }
    }

    private fun requireMainThread() = check(Looper.myLooper() == Looper.getMainLooper())

    private fun discard(file: File) {
        worker.execute { file.delete() }
    }

    private fun status(value: String) = JSONObject().put("status", value)

    private fun displayError(error: Throwable): String = when (error) {
        is AppUpdateFailure -> error.message ?: "应用更新失败，请重试"
        is InterruptedIOException -> "应用更新已中断或请求超时，请重试"
        else -> "应用更新失败，请重试"
    }

    private companion object {
        const val installRequest = 7410
        const val busy = "正在处理应用更新，请稍候"
        val worker = Executors.newSingleThreadExecutor()
        val cacheName = Regex("[0-9a-f-]{36}\\.(part|apk)")
        val cacheLifetime = TimeUnit.HOURS.toMillis(24)

        fun cleanExpired(directory: File) {
            val cutoff = System.currentTimeMillis() - cacheLifetime
            directory.listFiles()?.forEach { file ->
                if (cacheName.matches(file.name) && file.isFile && file.lastModified() < cutoff) file.delete()
            }
        }
    }
}
