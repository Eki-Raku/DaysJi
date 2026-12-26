<p align="center"><img src="mobile/icon.png" alt="大世记的铅笔图标" width="92"></p>

# 大世记 DaysJi

记下搬进新家的第一天，明年同日再翻出来读。记下这次给车做保养的日子，办妥后再接着算下一次提醒。大世记把日常记录、往年今日和周期提醒放在一起，打开就能写，不用先注册。

[下载 Android 安装包](https://github.com/Eki-Raku/DaysJi/releases/latest) · [查看更新记录](https://github.com/Eki-Raku/DaysJi/releases) · [反馈问题](https://github.com/Eki-Raku/DaysJi/issues)

## 从一条记录开始

- **随手记。** 点「＋」直接打字或按住说话，也能拍下旧笔记，用本机 OCR 识别后逐条核对日期和原文。
- **找回来。** 支持按日期、标签或对象搜索。时间线留着每天的记录，事件链把同一件事的进展串起来。月度和年度大事记都可以自己调整。
- **按时提醒。** 可以定一个到期日，也可以按固定周期，或从上次实际完成的日期起算下一次。
- **分开保存。** 普通记录和私密记录分开保存。私密记录及其整理结果永久只保存在写入的本机。

## 安装与更新

- **Android 11 及以上** 可在发布页下载 APK。使用 0.1.1 测试包的用户请从发布页下载后直接覆盖安装。卸载或清除数据会删除私密记录及其他仅保存在本机的资料。
- **iOS 16 及以上** 可按下方步骤，在 Mac 上自行签名安装。

Android 和 iOS 打开应用时优先读取[发布清单](releases/latest.json)，清单不可用时再查询 GitHub Releases。想立即查看最新发布，可以到「设置 → 关于大世记」手动检查。手动检查优先查询 GitHub Releases，遇到限流会改读清单。正式发布后由 [GitHub Actions](.github/workflows/sync-release-manifest.yml) 自动核验安装包并更新清单。

不想立刻升级可以跳过当前版本。Android 端下载并校验完成后，由你点「安装」并在系统界面确认。iOS 端可查看更新说明，下载和安装按钮呈置灰状态，点按可以查看原因。

0.1.9 可从 0.1.8 原版或修订版直接覆盖升级。升级前如能打开旧版私密记录，建议先单独导出并妥善保管。[发布约定](docs/Android应用更新.md#018-同版本应急修订)

## 同步与 AI

| 目的 | 操作 | 需要注意 |
| --- | --- | --- |
| 在本机记事 | 构建后直接打开，不用登录 | 未同步的资料会随卸载或清除数据一起丢失 |
| 两端接着记 | 参照[服务端说明](server/README.md)配好 Google 测试登录或邮箱验证码，构建两端时传入同一个服务的 `DAYSJI_API_URL`，再从顶部齿轮「设置 → 账号与同步」登录 | 首次登录时可决定是否合入本机普通资料。只有普通记录跨端同步 |
| 使用自己的文字模型 | 在「设置 → AI 服务」添加 HTTPS 渠道和密钥，获取模型列表或手动填写模型名 | 配置只留在当前设备。请先核对服务商和费用，在同一页单独授权。更换服务地址后需要重填密钥 |
| 让两端共享整理结果 | 在服务端配好模型与留存说明，登录后于「设置 → AI 服务」开启账号云端整理 | 新授权只处理新增普通记录。仅可另选普通历史记录。已保存私密内容及其整理结果绝不发送给 AI |

公开 APK 的账号服务地址由发布时的构建配置决定。Google 登录仍处于测试阶段，使用范围以测试账号为准。自行构建时默认不连接账号服务，也不包含邮件或模型密钥。只有调试包支持本机回环地址，例如 Android 模拟器用 `http://10.0.2.2:8000/v1`，iOS 模拟器用 `http://127.0.0.1:8000/v1`。真实环境请使用 HTTPS，也不要把密钥写进构建参数或提交到仓库。

使用 DaysJi 测试项目时，先在启动服务端的终端里执行 `source server/google-test.env.example`。Android Debug 需要匹配已登记的包名和签名证书，iOS 需要匹配已登记的应用标识。测试账号由 Google Auth Platform 管理，密钥和用户令牌都不必填进客户端。

iOS 开发签名到期后，请用原团队和同一应用标识重新签名并覆盖安装。

使用下方真机命令时，`ios/build.sh` 会尝试刷新当前团队为大世记签发的 Personal Team 七天描述文件，核验应用签名并输出包内实际有效期。覆盖安装后，手机上的应用才会使用新期限。模拟器、手动签名和其他应用不受影响。离线需要沿用有效缓存时，可在构建命令前加 `DAYSJI_REFRESH_PROFILE=0`。

## 私密区

- 从「设置 → 私密区」进入，由 Android 或 iOS 系统验证本人，只打开当前设备和资料区的私密内容。静态加密的本机密钥独立于锁屏密码。退出或切换账号会锁定私密区，未登录区和各账号分开保存。
- 私密记录及其整理结果只保存在写入的设备，排除账号同步、系统备份、换机迁移及云端 AI。普通导出不含私密记录。用户主动单独导出私密记录时需再次验证，生成的明文文件由本人保管。
- 检测到旧版私密资料时，默认保留本机旧密文和密钥，仅在用户明确确认永久清理后移除。当前版本无法读取、导回或同步旧密文。服务端拒绝旧入口访问，并须永久删除在线库、历史快照和现有备份中的旧私密密文及相关授权。普通记录、账号和普通历史备份继续可用。
- 普通记录移入私密区后，本机会撤下普通副本。有云端普通副本时，联网后撤回。服务端确认前显示待撤回，其他离线设备可能仍有旧副本。此前已送达的通知、外部副本及第三方已处理的内容无法保证追回。

## 录入细节

- 选择「＋ → 手动录入」，按住麦克风即可说普通话。原生提供中间结果时，文字会边说边预览替换，松手后最终确认并只插入一次。想放弃时上滑松手即可取消并恢复原文，滑回原位则能继续说。系统不提供中间结果时，文字会在说完后一并返回。原文会留在计时与声波上方。首次授权可能打断手势，授完权重新按住就好。iOS 端需要本机中文听写能力。两端都只在本机转写。
- Android 优先使用系统的离线中文识别。系统不支持或缺少中文模型时，按住麦克风会询问是否下载[离线语音包](docs/Android离线语音包.md)（约 77 MB）。下载完成后重新按住就能用，断网和重启后仍可用。安装包只包含识别引擎。
- 「＋ → 照片识别」默认使用本机 OCR，识别出的内容按首页记录样式排列。核对无误点「通过」就能保存这一条，只有要修改时才需点「编辑」。中途没校完，也能加密续校。
- 想让 AI 读整页的话，在取图前打开 [AI 增强](docs/大世记产品信息架构与核心交互设计规范.md#发送前的选择)。拍照或选图后可以直接编辑照片，按需遮盖敏感内容。点「发送整页给 AI」后不必停在当前页，可以继续用其他页面，点贴边浮标就能查看进度，完成后再逐条校对。这次授权只覆盖本次编辑后的原始纸页。已有校对草稿（含续校）、当前批次已标私密的纸页和已保存私密记录均无发送入口。

## 构建

Android 和 iOS 共用一套 React 19、TypeScript 和 CSS 界面，分别通过 Kotlin WebView 与 Swift WKWebView 接入系统能力。更多细节可参阅[技术方案](docs/大世记应用技术可行性设计方案.md)、[原生接口](mobile/bridge.md)和[发布与更新](docs/Android应用更新.md)。

以下命令都在仓库根目录执行，需要 Node.js 22.22 或兼容版本。每次修改共享层后，记得先重新生成内置页面。

```sh
(cd prototype && npm ci && npm run build)
TZ=Asia/Shanghai node --test prototype/tests/*.test.mjs
```

构建 Android 需要 JDK 17 或兼容版本、Android SDK 36 和平台工具。首次构建需联网从 GitHub 下载固定版本的 sherpa-onnx 引擎，Gradle 会校验 SHA-256 并缓存。配好 `JAVA_HOME` 与 `ANDROID_HOME` 后运行以下命令，其中 `SERIAL` 为目标设备的 ADB 序列号。

```sh
(cd android && ./gradlew :app:assembleDebug :app:testDebugUnitTest)
adb -s "$SERIAL" install -r android/app/build/outputs/apk/debug/app-debug.apk
```

构建 iOS 需要 Xcode、XcodeGen、可用的开发签名和已配对的设备，其中 `DEVICE` 为设备标识，`TEAM` 为本地开发团队标识。

```sh
ios/build.sh -destination "platform=iOS,id=$DEVICE" DEVELOPMENT_TEAM="$TEAM" -allowProvisioningUpdates
xcrun devicectl device install app --device "$DEVICE" ios/build/Build/Products/Debug-iphoneos/DaysJi.app
```

## 试用与验证

在已安装 `server/requirements.txt` 和 Playwright 的 Python 环境里，可以运行以下检查。界面回归跑在 Chromium 和 WebKit 上，联调脚本只在内存中模拟手机接口、收件箱和模型，并用临时 SQLite 检查账号与双向同步。测试数据在结束后就会清理，不能据此判断真机识别、系统通知、邮件送达或外部模型的实际效果。

```sh
python3 -m unittest discover -s server/tests -v
python3 prototype/tests/mobile_ui.py chromium webkit
python3 prototype/tests/mobile_photo.py chromium webkit
python3 prototype/tests/mobile_experience.py chromium webkit
PYTHONPATH=. python3 prototype/tests/mobile_integration.py
```

- 真机只检查覆盖安装、启动和首页显示。会生成记录、照片或其他测试数据的操作，都在 Mac 上与目标机参数匹配的专用模拟器中运行。
- Android 模拟器安装后，运行 `python3 android/test_home.py "$EMULATOR_SERIAL"`，检查冷启动后能否读到首页和底部导航。追加 `--check-capture` 可顺带检查「＋ → 照片识别 → 返回」的系统无障碍树，不会真的取图。iOS 可在 Xcode 里选好专用模拟器运行 `DaysJiUITests`。用命令行构建模拟器时，可加上 `-sdk iphonesimulator CODE_SIGN_IDENTITY=-` 进行本地签名。关闭签名会导致钥匙串写入失败，无法检查重启后的读回。
- 普通区新导入的条目默认预选「普通」，点通过前可切换为「私密」，日期不明时保留「待定」。私密区从顶部齿轮的「设置」打开。普通记录的系统提醒需要在「设置 → 通知偏好」里授权，最多安排 48 条，实际送达时间会受系统调度影响。
- 浏览器预览带有样例数据，认证等能力仅作演示，请勿在里面录入隐私信息。

## 许可

大世记自有代码采用 [GNU GPL 第 2 版](LICENSE)（GPL-2.0-only），附[平台依赖例外](LICENSE-EXCEPTION.md)。第三方组件保留各自的许可证。Android 语音引擎的[许可及第三方声明](android/app/src/main/assets/licenses)随 APK 提供。签名密钥、账号服务凭据和个人数据不随源码分发。

## 升级与复验

新版首次写入启用本机加密分块。需要安装旧客户端前，请先在「设置 → 存储格式回退」验证身份并等待转换成功，再关闭应用。不要卸载应用，也不要直接降级。未处理的旧私密密文存在时应继续保留在本机，旧程序可能自动清除它。[本机格式与恢复](mobile/bridge.md)及[服务端预检与分页](server/README.md)列出了边界。

使用 Node 24、Python 3.13 和一个隔离的 Python 环境。从仓库根目录执行下列核心复验，Python 联调从仓库根目录导入 server，需将 PYTHONPATH 设为当前目录。浏览器验收和双端构建见 [baseline.yml](.github/workflows/baseline.yml)。

```sh
npm ci --prefix prototype
npm run build --prefix prototype
node --test "prototype/tests/*.test.mjs" "ios/tests/*.test.mjs"
python -m pip install -r server/requirements.txt -r prototype/tests/requirements.txt
python -m unittest discover -s server/tests -v
python -m unittest discover -s android/tools -v
python prototype/tests/sync_scale.py
python android/tools/check_versions.py
```

每次正式发布需同时递增营销版本号与构建号，保留原标签和历史清单。标签工作流使用 `check_versions.py --release` 校验版本。发布前仍需执行真机验证、备份核验和签名检查。
