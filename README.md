# 大世记

当前开发版本为 **0.1.1**。[大世记v0.1.1-s1业务需求说明书](docs/大世记v0.1.1-s1业务需求说明书.md)列出本轮交付目标和验收条件。本分支提供双端开发包和可在本地启动的账号服务。

Android 和 iOS 共享 React 19、TypeScript 和 CSS，Android 用 Kotlin 和 WebView，iOS 用 Swift 和 WKWebView。设计依据见[技术方案](docs/大世记应用技术可行性设计方案.md)和[原生接口](mobile/bridge.md)。

## 先选试用方式

| 目的 | 操作 | 需要注意 |
| --- | --- | --- |
| 在本机记事 | 构建后直接打开，无需登录 | 未同步的资料会随卸载或清除数据丢失 |
| 两端接着记 | 按[服务端说明](server/README.md)配置 Google 测试登录或邮箱验证码，构建两端时传入同一个服务的 `DAYSJI_API_URL`，从顶部齿轮「设置 → 账号与同步」登录 | 首次登录可选择是否合入本机普通资料。私密同步需在账号页单独验证并保存恢复码 |
| 使用自己的文字模型 | 在「设置 → AI 服务」添加 HTTPS 渠道和密钥，获取模型列表或手填模型名 | 配置留在当前设备。先核对服务商和费用，在同一页单独授权。更换服务地址需要重填密钥 |
| 让两端共享整理结果 | 服务端配置模型与留存说明，登录后在「设置 → AI 服务」开启账号云端整理 | 新授权只处理新增普通记录。历史记录由本人选取，私密内容始终在手机处理 |

默认构建没有预设账号服务、邮件或推理密钥。仅调试包支持本机回环地址，例如 Android 模拟器用 `http://10.0.2.2:8000/v1`，iOS 模拟器用 `http://127.0.0.1:8000/v1`。真实环境使用 HTTPS。请勿将密钥放进构建参数或提交到仓库。

使用 DaysJi 测试项目时，先在启动服务端的终端执行 `source server/google-test.env.example`。Android Debug 需匹配已登记的包名和签名证书，iOS 需匹配已登记的应用标识。测试账号由 Google Auth Platform 管理。密钥和用户令牌均无需填入客户端。

iOS 开发签名到期后，请使用原团队和同一应用标识重新签名并覆盖安装。

## 记录与更新

- 选择「＋ → 手动录入」，按住麦克风说普通话，原生提供中间结果时边说边预览替换，松手最终确认只插一次，上滑后松手取消并恢复原文，滑回可继续；系统不提供中间结果则仅在最终返回。原文保留在计时与声波上方。首次授权可能中断手势，授权后重新按住即可。Android 需要支持端侧识别的 Android 12 或更高版本和本机中文模型，iOS 需要本机中文听写能力。两端均不回退到联网转写。
- 「＋ → 照片识别」默认使用本机 OCR。识别结果按首页的记录样式排列。核对后点「通过」即保存当前一条，只有要修改时才需点「编辑」。未完成时可加密续校。
- 若要让 AI 读整页，在取图前打开 [AI 增强](docs/大世记产品信息架构与核心交互设计规范.md#发送前的选择)。拍照或选图后直接编辑照片，按需遮盖敏感内容。点「发送整页给 AI」后可继续使用其他页面。点贴边浮标查看进度，完成后逐条校对。已有草稿、私密记录和后台自动整理均不走这条通路。
- 「设置 → 关于大世记」提供版本、更新记录、隐私政策、使用协议、第三方许可和反馈。Android 可手动[检查并安装 GitHub 正式版](docs/Android应用更新.md)，须在系统界面确认。仓库私有期间不会获取到公开安装包。iOS 沿用原签名覆盖安装。

## 构建

从仓库根目录执行，使用 Node.js 22.22 或兼容版本。每次修改共享层后先重新生成内置页面。

```sh
(cd prototype && npm ci && npm run build)
TZ=Asia/Shanghai node --test prototype/tests/*.test.mjs
```

Android 需要 JDK 17 或兼容版本、Android SDK 36 和平台工具。配置好 `JAVA_HOME` 与 `ANDROID_HOME` 后执行以下命令，`SERIAL` 为目标设备的 ADB 序列号。

```sh
(cd android && ./gradlew :app:assembleDebug :app:testDebugUnitTest)
adb -s "$SERIAL" install -r android/app/build/outputs/apk/debug/app-debug.apk
```

iOS 需要 Xcode、XcodeGen、可用的开发签名及已配对的设备。`DEVICE` 为设备标识，`TEAM` 为本地开发团队标识。

```sh
ios/build.sh -destination "platform=iOS,id=$DEVICE" DEVELOPMENT_TEAM="$TEAM" -allowProvisioningUpdates
xcrun devicectl device install app --device "$DEVICE" ios/build/Build/Products/Debug-iphoneos/DaysJi.app
```

## 试用与验证

用已安装 `server/requirements.txt` 和 Playwright 的 Python 环境运行以下检查。界面回归使用 Chromium 和 WebKit。联调脚本只在内存中模拟手机接口、收件箱和模型，使用临时 SQLite 验证账号与双向同步。测试结束即清理，不能据此判断真机识别、系统通知、邮件送达或外部模型效果。

```sh
python3 -m unittest discover -s server/tests -v
python3 prototype/tests/mobile_ui.py chromium webkit
python3 prototype/tests/mobile_photo.py chromium webkit
python3 prototype/tests/mobile_experience.py chromium webkit
PYTHONPATH=. python3 prototype/tests/mobile_integration.py
```

- 真机只验证覆盖安装、启动和首页显示。会生成记录、照片或其他测试数据的操作仅在 Mac 上与目标机参数匹配的专用模拟器中执行。
- Android 模拟器安装后运行 `python3 android/test_home.py "$EMULATOR_SERIAL"`，验证冷启动后能读到首页和底部导航。追加 `--check-capture` 可检查「＋ → 照片识别 → 返回」的系统无障碍树，不取图。iOS 在 Xcode 中选择专用模拟器运行 `DaysJiUITests`。命令行构建模拟器时可用 `-sdk iphonesimulator CODE_SIGN_IDENTITY=-` 本地签名。关闭签名会导致钥匙串写入失败，无法验证重启读回。
- 普通区新导入的条目预选「普通」，可在通过前切换为「私密」。日期不明时保留「待定」。私密区从顶部齿轮「设置」打开。普通记录的系统提醒在「设置 → 通知偏好」授权，最多安排 48 条，实际送达时间受系统调度影响。
- 浏览器预览包含样例数据，认证等能力仅作演示，请勿录入隐私信息。
