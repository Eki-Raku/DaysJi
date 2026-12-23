# Android 应用更新

## GitHub 发布约定

- 更新器匿名请求 `Eki-Raku/DaysJi` 的 GitHub Releases `latest`。HTTP `404` 表示「暂无可用公开版本」，覆盖仓库私有和没有公开正式版的情形。网络失败、限流和无效发布信息会作为错误返回。 [GitHub Releases API](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)
- 发布正式版标签 `vMAJOR.MINOR.PATCH`，把目标版本设为 GitHub 的 Latest Release。三个数字分量按 SemVer 比较，`versionName` 使用去掉 `v` 的版本串，例如 `0.1.2`。每个数字分量禁止前导零，稳定发布标签和 APK `versionName` 均不带预发布或构建后缀。 [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html)
- 上传唯一可直接安装的通用 APK，文件名为 `DaysJi-MAJOR.MINOR.PATCH-Android.apk`，例如 `DaysJi-0.1.2-Android.apk`。GitHub 资产必须为 `uploaded`，大小在 1 字节到 256 MiB 之间，`digest` 必须为 `sha256:` 加 64 位小写十六进制字符。上传后在 Release API 核对文件名、`size` 和 `digest`。 [GitHub Release Assets API](https://docs.github.com/en/rest/releases/assets)
- APK 的包名固定为 `cn.daysji.android`。每次公开发布使用同一组现行生产签名证书。Debug 签名、不同商店的签名及签名轮换需要独立迁移方案。`versionCode` 用独立的正整数序列，每一版严格大于之前所有同渠道的值，禁止重复使用或回退。 [Android 应用版本](https://developer.android.com/studio/publish/versioning) [Android 签名信息](https://developer.android.com/reference/android/content/pm/SigningInfo)

## 原生接入

Activity 创建一个 `AppUpdate(this)`，在主线程调用 `handle(op, args, reply)`，并在 `onDestroy` 调用 `close()`。回调为 `(JSONObject?, String?)`，成功时错误参数为 `null`。所有操作传空对象 `{}`。

| 操作 | 结果 |
| --- | --- |
| `updateCheck` | 同版或较旧版本返回 `{available: false}`。GitHub 返回 404 时附带 `unpublished: true`。有新版时返回 `{available: true, version, notes, size, url}`，`size` 为字节数，`notes` 作为普通文本呈现，`url` 供显示。 |
| `updateInstall` | 使用本次 Activity 最近一次检查通过的资产。缺少本应用的未知来源安装权限时返回 `{status: "permission"}`，并且不会开始下载。验证完成并提交系统安装界面后返回 `{status: "launched"}`，安装结果以系统界面和重启后版本为准。 |
| `updateSettings` | 打开本应用的「安装未知应用」设置，调用成功时返回 `null`。返回应用后由用户重新点击安装，`updateInstall` 会重新查询权限。Activity 若被系统重建，先重新检查更新。 |
| `updateProgress` | 返回 `{received, total}`，单位为字节。无下载时两项均为 `0`。下载进度达到 `total` 后仍需完成 APK 检验和系统交接。 |

Activity 的 `onActivityResult` 在原有分支之前转交 `appUpdate.onActivityResult(requestCode)`，返回 `true` 时结束分派。这样系统安装结束或取消时可清理本次 APK，并解锁下一次安装。`close()` 会取消在途任务，系统安装器已获得的 APK 保留至结果回调或过期清理。 [Android 安装 Intent](https://developer.android.com/reference/android/content/Intent#ACTION_INSTALL_PACKAGE) [Android 未知来源设置](https://developer.android.com/reference/android/provider/Settings#ACTION_MANAGE_UNKNOWN_APP_SOURCES)

清单需保留 `INTERNET`，加入 `android.permission.REQUEST_INSTALL_PACKAGES`，并合并以下查询到已有 `<queries>`，供原生代码筛选系统活动。 [Android 软件包可见性](https://developer.android.com/training/package-visibility/declaring)

```xml
<intent>
    <action android:name="android.intent.action.INSTALL_PACKAGE" />
    <data android:scheme="content" android:mimeType="application/vnd.android.package-archive" />
</intent>
<intent>
    <action android:name="android.settings.MANAGE_UNKNOWN_APP_SOURCES" />
    <data android:scheme="package" />
</intent>
```

在 `<application>` 添加独立的 Provider。`@xml/update_paths` 对应的 `<paths>` 中只放 `<cache-path name="updates" path="updates/" />`。安装 URI 只向选中的系统活动授予临时读取权限。 [AndroidX FileProvider](https://developer.android.com/reference/androidx/core/content/FileProvider)

```xml
<provider
    android:name=".AppUpdateFileProvider"
    android:authorities="cn.daysji.android.update"
    android:exported="false"
    android:grantUriPermissions="true">
    <meta-data
        android:name="android.support.FILE_PROVIDER_PATHS"
        android:resource="@xml/update_paths" />
</provider>
```

## 验证与验收

原生代码根据标签推导 APK URL 并与 GitHub 资产中的 URL 比对，下载最多接受一次指向 GitHub Release CDN 的 HTTPS 302 跳转。下载流逐段计算 SHA-256，按元数据约束实际字节数。通过摘要检查后，再用 Android 读取 APK 的包名、`versionName`、`longVersionCode` 和现行签名证书。下载取消和各项失败会删除临时文件。若进程退出前未收到安装结果，下次初始化时清理在 `cache/updates/` 中超过 24 小时的更新文件。

在 `android/` 目录运行定向 JVM 测试。

```sh
./gradlew :app:testDebugUnitTest --tests 'cn.daysji.android.AppUpdateTest'
```

### 主代理接线后的验收

1. 私有仓库或没有公开正式版时，检查提示「暂无可用公开版本」。同版本或较旧版本提示已是最新。
2. 取得授权后，用同一签名的低版本与高版本验证覆盖升级。先验证拒绝未知来源权限，再打开本应用设置并授权，返回后重新点击安装。系统安装确认页应显示大世记，取消后可重试，成功后重启回读新版及原有记录。
3. 验证断网、取消系统安装、APK 摘要不符、包名不符、签名不符和 `versionCode` 不递增。记录用户提示与缓存清理结果，校验失败时系统安装界面应保持关闭。
