package cn.daysji.android

import org.json.JSONObject
import java.io.IOException
import java.net.URI

internal class AppUpdateFailure(message: String) : IOException(message)

internal object AppUpdateRelease {
    const val latest = "https://api.github.com/repos/Eki-Raku/DaysJi/releases/latest"
    const val manifest = "https://raw.githubusercontent.com/Eki-Raku/DaysJi/main/releases/latest.json"
    const val packageName = "cn.daysji.android"
    const val authority = "$packageName.update"
    const val maxApkBytes = 256L * 1024 * 1024

    private const val releases = "https://github.com/Eki-Raku/DaysJi/releases"
    private const val badRelease = "GitHub 发布信息无效"
    private val versionPattern = Regex("(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)")
    private val digestPattern = Regex("sha256:[0-9a-f]{64}")

    data class Asset(val version: String, val notes: String, val size: Long, val url: URI, val sha256: String) {
        fun reply(skipped: Boolean, ready: Boolean): JSONObject = JSONObject()
            .put("available", true)
            .put("version", version)
            .put("notes", notes)
            .put("size", size)
            .put("url", url.toString())
            .put("skipped", skipped)
            .put("ready", ready)
    }

    data class Apk(val packageName: String, val versionName: String?, val versionCode: Long, val signers: Set<String>)

    fun parse(release: JSONObject): Asset {
        val tag = release.opt("tag_name") as? String ?: throw AppUpdateFailure(badRelease)
        val version = tag.removePrefix("v")
        val candidate = versionPattern.matchEntire(version)
        if (tag == version || candidate == null || release.opt("draft") != false ||
            release.opt("prerelease") != false || release.opt("html_url") != "$releases/tag/$tag"
        ) throw AppUpdateFailure(badRelease)

        val name = "DaysJi-$version-Android.apk"
        val url = "$releases/download/$tag/$name"
        val assets = release.optJSONArray("assets") ?: throw AppUpdateFailure(badRelease)
        val asset = (0 until assets.length()).mapNotNull { assets.optJSONObject(it) }
            .filter { it.opt("name") == name }.singleOrNull()
            ?: throw AppUpdateFailure("GitHub 发布缺少唯一的 DaysJi Android 安装包")
        val value = asset.opt("size")
        val size = when {
            value is Int -> value.toLong()
            value is Long -> value
            else -> 0L
        }
        val digest = asset.opt("digest") as? String
        if (asset.opt("state") != "uploaded" || asset.opt("browser_download_url") != url ||
            size !in 1..maxApkBytes || digest == null || !digestPattern.matches(digest)
        ) throw AppUpdateFailure("GitHub 安装包发布信息校验失败")

        return Asset(version, release.opt("body") as? String ?: "", size, URI(url), digest.removePrefix("sha256:"))
    }

    fun select(release: Asset, installedVersion: String): Asset? {
        val installed = versionPattern.matchEntire(installedVersion)
            ?: throw AppUpdateFailure("当前应用版本号格式无效")
        val compare = release.version.split('.').zip(installed.groupValues.drop(1))
            .asSequence().map { (left, right) ->
                left.length.compareTo(right.length).takeIf { it != 0 } ?: left.compareTo(right)
            }.firstOrNull { it != 0 } ?: 0
        return release.takeIf { compare > 0 }
    }

    fun redirect(location: String?): URI {
        val uri = location?.let { runCatching { URI(it) }.getOrNull() }
            ?: throw AppUpdateFailure("安装包下载地址无效")
        val path = uri.rawPath.orEmpty()
        if (uri.scheme != "https" || uri.rawAuthority != "release-assets.githubusercontent.com" ||
            uri.rawFragment != null || !(path.startsWith("/github-production-release-asset/") ||
                path.startsWith("/github-production-release-asset-2e65be/"))
        ) throw AppUpdateFailure("安装包下载重定向不受信任")
        return uri
    }

    fun verifyApk(asset: Asset, installed: Apk, candidate: Apk) {
        if (installed.packageName != packageName || candidate.packageName != installed.packageName) {
            throw AppUpdateFailure("安装包应用标识与当前应用不符")
        }
        if (candidate.versionName != asset.version || candidate.versionCode <= installed.versionCode) {
            throw AppUpdateFailure("安装包版本与发布信息不符或未高于当前版本")
        }
        if (installed.signers.isEmpty() || candidate.signers != installed.signers) {
            throw AppUpdateFailure("安装包签名与当前应用不符")
        }
    }
}
