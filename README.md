# 大世记

双端离线试用版共享 React 19、TypeScript 和 CSS，Android 用 Kotlin 和 WebView，iOS 用 Swift 和 WKWebView。设计依据见[技术方案](docs/大世记应用技术可行性设计方案.md)和[原生接口](mobile/bridge.md)。

两台手机各自保存加密记录，尚无账号、同步、备份恢复或云端 AI。卸载或清除数据会丢失记录。iOS 开发签名到期后，请使用原团队和同一应用标识重新签名并覆盖安装。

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

- 真机只验证覆盖安装、启动和首页显示。会生成记录、照片或其他测试数据的操作仅在 Mac 上与目标机参数匹配的专用模拟器中执行。
- Android 模拟器安装后运行 `python3 android/test_home.py "$EMULATOR_SERIAL"`，验证冷启动后能读到首页和底部导航。iOS 在 Xcode 中选择专用模拟器运行 `DaysJiUITests`。
- 纸页识别后逐条核对日期、正文和可见范围。私密区从「我的」打开。普通记录的系统提醒在「我的 → 通知偏好」授权，最多安排 48 条，实际送达时间受系统调度影响。
- 浏览器预览包含样例数据，认证等能力仅作演示，请勿录入隐私信息。
