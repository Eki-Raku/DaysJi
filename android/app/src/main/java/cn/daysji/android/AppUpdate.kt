package cn.daysji.android

import android.app.Activity
import android.content.ClipData
import android.content.Context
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
import java.util.concurrent.Executors
import java.util.concurrent.Future

class AppUpdateFileProvider : FileProvider()

private typealias UpdateReply = (JSONObject?, String?) -> Unit

internal class AppUpdate(private val activity: Activity) {
    private val main = Handler(Looper.getMainLooper())
    private val cache = AppUpdateCache(File(activity.cacheDir, "updates"))
    private val preferences by lazy { activity.getSharedPreferences("app_update", Context.MODE_PRIVATE) }
    private var checking: Check? = null
    private var action: Future<*>? = null
    private var closed = false
    private var selected: AppUpdateRelease.Asset? = null
    private var installerOpen = false
    private var progress: Progress? = null

    private class Check(val reply: UpdateReply) {
        var job: Future<*>? = null
    }

    private class Progress(val total: Long) {
        @Volatile var received = 0L
    }

    init {
        worker.execute { cache.cleanExpired() }
    }

    fun handle(op: String, args: JSONObject, reply: UpdateReply) {
        requireMainThread()
        if (closed) return reply(null, "应用更新已关闭")
        if (op == "updateCheck") {
            val automatic = args.opt("automatic")
            if (args.length() != 1 || automatic !is Boolean) return reply(null, "检查更新参数无效")
            return checkRelease(automatic, reply)
        }
        val needsVersion = op == "updateSkip" || op == "updateDownload" || op == "updateInstall"
        val version = if (needsVersion) args.opt("version") as? String else null
        if (needsVersion && (args.length() != 1 || version.isNullOrEmpty())) {
            return reply(null, "应用更新版本参数无效")
        }
        if (!needsVersion && args.length() != 0) return reply(null, "应用更新操作不接受参数")
        when (op) {
            "updateSkip" -> skip(version, reply)
            "updateDownload" -> download(version, reply)
            "updateInstall" -> install(version, reply)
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
        installerOpen = false
        return true
    }

    fun close() {
        requireMainThread()
        closed = true
        checking?.job?.cancel(true)
        checking = null
        action?.cancel(true)
        action = null
        selected = null
        progress = null
    }

    private fun checkRelease(automatic: Boolean, reply: UpdateReply) {
        val previous = checking
        val check = Check(reply)
        checking = check
        // A newer check supersedes any installer handoff waiting on the previous selection.
        selected = null
        previous?.job?.cancel(true)
        previous?.reply?.invoke(null, selectionChanged)
        check.job = runOnWorker(work = {
            val release = AppUpdateNetwork.latest(automatic) ?: return@runOnWorker CheckResult(unpublished = true)
            val asset = AppUpdateRelease.select(release, installed(0).versionName.orEmpty())
            CheckResult(asset, ready = asset != null && findApk(asset) != null)
        }) { result ->
            if (checking !== check) return@runOnWorker
            checking = null
            sendResult(result.mapCatching { found ->
                val asset = found.asset
                val response = if (asset != null) {
                    asset.reply(skipped = asset.version in skippedVersions(), ready = found.ready)
                } else {
                    JSONObject().put("available", false).apply {
                        if (found.unpublished) put("unpublished", true)
                    }
                }
                selected = asset
                response
            }, check.reply)
        }
    }

    private data class CheckResult(
        val asset: AppUpdateRelease.Asset? = null,
        val ready: Boolean = false,
        val unpublished: Boolean = false,
    )

    private fun skip(version: String?, reply: UpdateReply) {
        val asset = selected?.takeIf { it.version == version } ?: return reply(null, selectionChanged)
        val result = runCatching {
            if (!preferences.edit().putStringSet(skippedKey, skippedVersions() + asset.version).commit()
            ) throw AppUpdateFailure("无法保存跳过的应用版本，请重试")
            null
        }
        sendResult(result, reply)
    }

    private fun skippedVersions(): Set<String> = preferences.getStringSet(skippedKey, emptySet()).orEmpty()

    private fun download(version: String?, reply: UpdateReply) {
        val asset = selected?.takeIf { it.version == version } ?: return reply(null, selectionChanged)
        if (action != null) return reply(null, busy)
        val download = Progress(asset.size)
        progress = download
        runAction(asset, reply, work = {
            cache.prepare(asset, download = { output ->
                AppUpdateNetwork.download(asset, output) { download.received = it }
            }) { apk -> verifyApk(asset, apk) }
        }) { status("ready") }
    }

    private fun install(version: String?, reply: UpdateReply) {
        val asset = selected?.takeIf { it.version == version } ?: return reply(status("missing"), null)
        if (action != null || installerOpen) return reply(null, busy)
        runCatching { requireForeground() }.exceptionOrNull()?.let { return reply(null, displayError(it)) }
        runAction(asset, reply, stale = status("missing"), work = {
            // Renew the cache timestamp before handing a URI to another Activity.
            findApk(asset)?.also { it.setLastModified(System.currentTimeMillis()) }
        }) { apk ->
            if (apk == null || !apk.isFile) return@runAction status("missing")
            requireForeground()
            if (!activity.packageManager.canRequestPackageInstalls()) return@runAction status("permission")
            launchInstaller(apk)
            status("launched")
        }
    }

    private fun findApk(asset: AppUpdateRelease.Asset): File? = cache.find(asset) { apk -> verifyApk(asset, apk) }

    private fun verifyApk(asset: AppUpdateRelease.Asset, apk: File) {
        val current = installed(PackageManager.GET_SIGNING_CERTIFICATES).toApk()
        if (current.versionName == asset.version) throw AppUpdateFailure("当前应用已是此版本")
        val candidate = archive(apk) ?: throw AppUpdateFailure("无法读取安装包信息")
        AppUpdateRelease.verifyApk(asset, current, candidate.toApk())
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
        installerOpen = true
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

    private fun <T> runAction(
        asset: AppUpdateRelease.Asset,
        reply: UpdateReply,
        stale: JSONObject? = null,
        work: () -> T,
        complete: (T) -> JSONObject,
    ) {
        action = runOnWorker(work) { result ->
            action = null
            progress = null
            if (selected !== asset) {
                reply(stale, if (stale == null) selectionChanged else null)
            } else {
                sendResult(result.mapCatching(complete), reply)
            }
        }
    }

    private fun <T> runOnWorker(work: () -> T, complete: (Result<T>) -> Unit): Future<*> = worker.submit {
        val result = runCatching(work)
        main.post {
            if (!closed && !activity.isDestroyed && !activity.isFinishing) complete(result)
        }
    }

    private fun sendResult(result: Result<JSONObject?>, reply: UpdateReply) {
        reply(result.getOrNull(), result.exceptionOrNull()?.let(::displayError))
    }

    private fun requireMainThread() = check(Looper.myLooper() == Looper.getMainLooper())

    private fun status(value: String) = JSONObject().put("status", value)

    private fun displayError(error: Throwable): String = when (error) {
        is AppUpdateFailure -> error.message ?: "应用更新失败，请重试"
        is InterruptedIOException -> "应用更新已中断或请求超时，请重试"
        else -> "应用更新失败，请重试"
    }

    private companion object {
        const val installRequest = 7410
        const val busy = "正在处理应用更新，请稍候"
        const val selectionChanged = "应用更新已变化，请重新确认可用版本"
        const val skippedKey = "skipped_versions"
        val worker = Executors.newSingleThreadExecutor()
    }
}
