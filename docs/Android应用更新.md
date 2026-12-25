# Android 应用更新

## 双端如何检查更新

| 入口 | 先读取 | 什么时候切换 |
| --- | --- | --- |
| 冷启动、从后台返回 | [仓库静态清单](https://raw.githubusercontent.com/Eki-Raku/DaysJi/main/releases/latest.json) | 网络失败、HTTP 异常、内容损坏或校验不通过时，查一次 [GitHub Latest API](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) |
| 设置 → 关于大世记 → 检查更新 | GitHub Latest API | 遇到 403 或 429 时，改读一次静态清单 |

有效清单即使与本机同版或更旧，也不会触发第二次请求。刚发版时清单生成和缓存刷新需要时间，手动检查可直接查询 GitHub。只有 API 的 404 表示「暂无可用公开版本」。两条路径均失败时，自动检查保持安静，手动检查允许重试。

遇到 API 限流时，两端优先遵守 `Retry-After`，其次使用 `X-RateLimit-Reset`，缺少时等待 60 秒，最长等待 24 小时。等待期内两个入口都只读清单。一次检查最多访问每个来源一次，取消检查后停止请求。

两端均校验正式标签、发布页地址和版本。Android 还核对 APK 下载地址、大小和 SHA-256，并在安装前核验包名、版本和签名。iOS 仅读取版本和发布说明。

## GitHub 发布约定

- 发布正式版标签 `vMAJOR.MINOR.PATCH`，把目标版本设为 GitHub 的 Latest Release。三个数字分量按 SemVer 比较，`versionName` 使用去掉 `v` 的版本串，例如 `0.1.2`。每个数字分量禁止前导零，稳定发布标签和 APK `versionName` 均不带预发布或构建后缀。 [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html)
- 上传唯一可直接安装的通用 APK，文件名为 `DaysJi-MAJOR.MINOR.PATCH-Android.apk`，例如 `DaysJi-0.1.2-Android.apk`。GitHub 资产必须为 `uploaded`，大小在 1 字节到 256 MiB 之间，`digest` 必须为 `sha256:` 加 64 位小写十六进制字符。上传后在 Release API 核对文件名、`size` 和 `digest`。 [GitHub Release Assets API](https://docs.github.com/en/rest/releases/assets)
- APK 的包名固定为 `cn.daysji.android`。每次公开发布使用同一组现行生产签名证书。Debug 签名、不同商店的签名及签名轮换需要独立迁移方案。正式新版本的 `versionCode` 沿用独立的正整数序列，严格大于之前所有同渠道的值。 [Android 应用版本](https://developer.android.com/studio/publish/versioning) [Android 签名信息](https://developer.android.com/reference/android/content/pm/SigningInfo)

### 0.1.8 同版本应急修订

本次两端维持 0.1.8 和既有构建版本号。原 `v0.1.8` 标签继续指向原发布提交。在该 GitHub Release 的说明中补充固定到完整提交 SHA 的修订源码链接，使修订包能对应到实际源码。Android 原 0.1.8 与修订包版本相同，应用内检查仍返回同版，已安装原版的用户从 Release 手动下载并覆盖安装。后续正式发布恢复版本递增规则。

### 发布简介

每版只写一到两条，保留用户能感受到的变化。每条一句，以句号结尾，含标点不超过 24 字。可写「优化语音转文字功能。」「引入端侧语音识别模型。」技术实现放到开发文档。

发版前更新 [本版说明](../releases/notes.md) 的「这次更新」段。应用内的「更新记录」在构建时读取它，GitHub Release 创建时使用 `--notes-file releases/notes.md`。安装与许可说明放在独立段落。手动编辑 GitHub 简介后，如属当前 Latest，补跑一次清单同步。已经安装的应用内置更新记录会在下一次安装时替换。

### 发布后同步清单

1. 在 GitHub 发布带有正式 APK 的 Release 并设为 Latest。发布标签和 `main` 均应包含[同步工作流](../.github/workflows/sync-release-manifest.yml)。工作流监听 [release.published](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#release)，跳过草稿和预发布。
2. 工作流从 `main` 读取生成脚本，按 GitHub Latest 选择 APK。版本刚发布或资产仍在上传时会短暂重试。脚本核对下载地址、文件大小和 SHA-256，下载后再次确认 Latest 和资产未变更。旧事件不会把清单回退到更低版本。
3. 工作流只在内容变化时提交 `releases/latest.json`，以普通推送更新 `main`。若有并发提交，重新检出最新主分支再验证，最多尝试三次。在 Actions 查看「同步正式发布清单」，再从上方静态地址核对版本和摘要。

### 补跑与本地核验

如遇资产上传延迟或需要重新同步发布说明，可从 `main` 手动运行同一工作流。需要允许工作流以 `contents: write` 推送到主分支。如果以后使用另一个工作流的 `GITHUB_TOKEN` 创建 Release，需在发布成功后显式触发 `workflow_dispatch`。[GitHub 对工作流触发的限制](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)

也可以在仓库根目录用 Python 3.11 及以上版本和 GitHub CLI 本地核验。以下两种方式都会写入本地清单，不会提交。

```sh
# 从 GitHub 下载并核对当前 Latest
python3 android/tools/update_manifest.py --github

# 已有本地签名 APK 时，直接和对应版本的 GitHub Latest 比对
gh api repos/Eki-Raku/DaysJi/releases/latest | python3 android/tools/update_manifest.py output/0.1.4-release/DaysJi-0.1.4-Android.apk
```

## 使用方式

两端冷启动和从后台重新打开应用时，异步查询 GitHub 正式版。请求不带账号、记录、设备标识或凭据。当前没有新版、网络异常或本机已跳过时，自动检查不打断用户。正在录入、查看私密区或处理通知时，等回到普通主页再展示。手动检查位于「设置 → 关于大世记」，会显示结果，也能找回跳过的版本。

手动检查没有新版本时，原按钮显示「已是最新版本」，本次访问内保持该状态。离开关于页后重置。检查失败可直接重试。更新记录仅显示本机版本，其他版本由 GitHub Releases 提供。

弹窗只将版本说明作为文本渲染。下载前关闭仅推迟到下次打开，跳过只对当前版本生效。Android 点「下载」后，弹窗和关于页的按钮同步显示实际进度。关闭弹窗或离开关于页，当前进程继续下载。安装包校验成功后按钮变为「安装」。系统终止进程时，中断的下载需要重试。首次安装可能需要先在系统中授权，返回后仍需主动点「安装」。iOS 展示同一发布说明和跳过操作，下载、安装置灰且可点按查看提示，不向系统提交 APK。

## 原生接入

| 操作 | 结果 |
| --- | --- |
| `updateCheck({automatic: boolean})` | 同版或较旧返回 `{available:false}`。API 的 404 附加 `unpublished:true`。新版返回 `{available:true, version, notes, skipped}`。Android 另有 `size`、`url` 和 `ready`，仅在同一资产的缓存重新通过校验时为就绪。 |
| `updateSkip({version})` | 只持久化本次检查选中的精确版本，成功返回 `null`。 |
| `updateDownload({version})` | 仅下载和校验选定资产。成功返回 `{status:"ready"}`，不启动安装程序。 |
| `updateProgress()` | `{received,total}` 单位为字节。下载完成仍需校验。 |
| `updateInstall({version})` | 复验缓存后返回 `permission`、`missing` 或 `launched` 状态。缺文件要重新下载，交给系统后仍须用户确认。 |
| `updateSettings()` | 只打开本应用的未知来源安装设置。 |

Activity 将安装结果交给 `appUpdate.onActivityResult(requestCode)`。用户取消安装后保留通过校验的 APK，再次安装前复验。销毁时调用 `close()` 取消任务。详见 [Android 安装 Intent](https://developer.android.com/reference/android/content/Intent#ACTION_INSTALL_PACKAGE) 和 [Android 未知来源设置](https://developer.android.com/reference/android/provider/Settings#ACTION_MANAGE_UNKNOWN_APP_SOURCES)。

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

原生代码根据标签推导 APK URL 并与 GitHub 资产中的 URL 比对，下载最多接受一次指向 GitHub Release CDN 的 HTTPS 302 跳转。下载流逐段计算 SHA-256，按元数据约束实际字节数。通过摘要检查后，再用 Android 读取 APK 的包名、`versionName`、`longVersionCode` 和现行签名证书。下载取消和各项失败会删除临时文件。每次初始化时清理在 `cache/updates/` 中超过 24 小时的更新文件。

在仓库根目录验证清单生成、重复执行、异常资产及双端查询顺序。

```sh
python3 -B -m unittest discover -s android/tools -p 'test_update_manifest.py'
(cd android && ./gradlew :app:testDebugUnitTest --tests 'cn.daysji.android.AppUpdate*')
swiftc ios/DaysJi/AppUpdates.swift ios/tests/AppUpdateTests.swift -o /tmp/daysji-update-tests && /tmp/daysji-update-tests
```

### 发版验收

1. 私有仓库或没有公开正式版时，检查提示「暂无可用公开版本」。同版本或较旧版本提示已是最新。
2. 取得授权后，用同一签名的低版本与高版本验证覆盖升级。先验证拒绝未知来源权限，再打开本应用设置并授权，返回后重新点击安装。系统安装确认页应显示大世记，取消后可重试，成功后重启，确认版本、账号及普通记录能读回。0.1.8 修订版单独核对同版本手动覆盖、私密区初始为空，以及 Release 中修订源码链接和实际构建提交一致。
3. 验证断网、取消系统安装、APK 摘要不符、包名不符、签名不符和 `versionCode` 不递增。记录用户提示与缓存清理结果，校验失败时系统安装界面应保持关闭。


### 0.1.2 签名轮换

Android 13 及以上启用新证书，旧系统沿用原证书。正式构建在仓库外使用签名轮换证明，保留原应用数据的授权。原 0.1.1 测试包在应用内严格比较当前签名，首次迁移请从发布页下载，由系统验证签名轮换后覆盖安装。之后的更新沿用当前证书，应用内不接受任意换签。Google 登录需为同一包名的两张证书分别登记 Android 客户端。

1. 先构建共享页面，再运行 `cd android && ./gradlew :app:assembleRelease`。用 Android SDK 的 zipalign 与 apksigner 在仓库外签名，保留正式包的不可调试配置。
2. 核对版本号、签名链、包名和 SHA-256。分发时同时保留对应源码、GPL 第 2 版和平台依赖例外。
3. 在隔离设备验证旧版直接覆盖、应用内下载及取消安装后重试。不要在真机创建验收记录。
