package cn.daysji.android

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.app.KeyguardManager
import android.app.admin.DevicePolicyManager
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.PowerManager
import android.provider.DocumentsContract
import android.provider.Settings
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.WebView
import android.widget.FrameLayout
import android.window.OnBackInvokedDispatcher
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executor
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private enum class SystemFlow { AUTHENTICATION, CAMERA, PHOTOS, NOTIFICATION_PERMISSION, EXPORT, GOOGLE_AUTH, VOICE_PERMISSION }

    private class Authentication(val id: String, val generation: Long) {
        val cancellation = CancellationSignal()
        var completion: (() -> Unit)? = null
    }

    private class GoogleAttempt(val id: String) {
        val cancellation = CancellationSignal()
    }

    private data class ScanRequest(val id: String, var capture: Scan.Capture?, val imageOnly: Boolean = false)
    private data class ExportRequest(val id: String, var text: String?, val generation: Long?)
    private data class Outcome(val value: Any?, val error: String?)

    private lateinit var root: FrameLayout
    private lateinit var cover: View
    private lateinit var page: TrustedPage
    private lateinit var store: JournalStore
    private lateinit var scan: Scan
    private lateinit var reminders: Reminders
    private val session = VaultSession()
    private val googleAuth = GoogleAuth()
    private val updater by lazy { AppUpdate(this) }
    private val voicePack by lazy { VoiceModels.pack(applicationContext) }
    private val voice by lazy {
        Voice(this, voicePack, ::canStartVoice, ::requestVoicePermission, page::sendVoiceLevel,
            page::sendVoicePartial, page::sendVoiceInterrupted)
    }

    private var pageClosed = false
    private var ready = false
    private var resumed = false
    private var background = false
    private var paintSequence = 0
    private var waitingForPaint: Int? = null
    private var systemFlow: SystemFlow? = null
    private var authentication: Authentication? = null
    private var googleAttempt: GoogleAttempt? = null
    private var scanRequest: ScanRequest? = null
    private var scanResult: Outcome? = null
    private var exportRequest: ExportRequest? = null
    private var exportAuthorization: Long? = null
    private var permissionRequest: String? = null
    private var lastAppearance: Boolean? = null
    private var notificationID: String? = null
    private var notificationAnnounced = false

    private val keyguard by lazy { getSystemService(KeyguardManager::class.java) }
    private val power by lazy { getSystemService(PowerManager::class.java) }
    private val screenEvents = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == Intent.ACTION_SCREEN_OFF) enterBackground()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        WindowCompat.enableEdgeToEdge(window)

        store = JournalStore(applicationContext)
        scan = Scan(applicationContext)
        reminders = Reminders(applicationContext)
        notificationID = if (savedInstanceState == null) reminders.target(intent)
                         else savedInstanceState.getString(NOTIFICATION_TARGET)
        page = TrustedPage(WebView(this), ::receive, ::pageFailed)
        root = FrameLayout(this)
        cover = View(this).apply {
            isClickable = true
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        root.addView(page.view, FrameLayout.LayoutParams(-1, -1))
        root.addView(cover, FrameLayout.LayoutParams(-1, -1))
        var imeVisible = false
        root.setOnApplyWindowInsetsListener { view, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsets.Type.ime())
            // Back can dismiss the keyboard while the WebView keeps its text selection.
            val visible = insets.isVisible(WindowInsets.Type.ime())
            if (visible != imeVisible && !pageClosed) {
                imeVisible = visible
                page.send(JSONObject().put("event", "daysji-keyboard")
                    .put("detail", JSONObject().put("visible", visible)))
            }
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
            WindowInsets.CONSUMED
        }
        setContentView(root)
        val appearance = getSharedPreferences("appearance", MODE_PRIVATE)
        theme(appearance.getBoolean("fixedDark", systemDark()))
        refreshCover()
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, ::backFromSystem
            )
        }
        ContextCompat.registerReceiver(
            this, screenEvents, IntentFilter(Intent.ACTION_SCREEN_OFF), ContextCompat.RECEIVER_NOT_EXPORTED
        )

        scan.removeOrphans()
        Reminders.worker.execute {
            runCatching {
                reminders.channel()
                reminders.restore()
            }
        }
        page.load()
        root.postDelayed({
            if (!ready && !pageClosed && !isFinishing && !isDestroyed) pageFailed()
        }, 12_000)
    }

    override fun onPostResume() {
        super.onPostResume()
        resumed = true
        if (!pageClosed) page.view.onResume()
        returnToForeground()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        reminders.target(intent)?.let { id ->
            notificationID = id
            notificationAnnounced = false
            returnToForeground()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(NOTIFICATION_TARGET, notificationID)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        theme.rebase()
        refreshAppearance()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (::page.isInitialized) {
            if (hasFocus) {
                returnToForeground()
            } else {
                voice.pause()
                // Recents can take focus without pausing the top activity. Never
                // reuse an open vault on return. Leave our system prompts intact.
                if (systemFlow == null && session.isOpen()) enterBackground()
            }
        }
        refreshCover()
    }

    override fun onPause() {
        resumed = false
        voice.pause()
        refreshCover()
        if (systemFlow == null ||
            ((systemFlow == SystemFlow.NOTIFICATION_PERMISSION || systemFlow == SystemFlow.GOOGLE_AUTH ||
                systemFlow == SystemFlow.VOICE_PERMISSION) && session.isOpen())
        ) {
            enterBackground()
        }
        if (!pageClosed) page.view.onPause()
        super.onPause()
    }

    override fun onStop() {
        voice.cancelAll()
        if (systemFlow == null) enterBackground()
        super.onStop()
    }

    override fun onDestroy() {
        updater.close()
        session.lock()
        authentication?.cancellation?.cancel()
        authentication = null
        scanRequest?.capture?.delete(applicationContext)
        scanRequest = null
        scanResult = null
        exportRequest = null
        unregisterReceiver(screenEvents)
        closePage()
        super.onDestroy()
    }

    private fun enterBackground() {
        voice.cancelAll()
        if (background && waitingForPaint == null) return
        background = true
        waitingForPaint = null
        refreshCover()
        lock()
        if (ready) page.send(JSONObject().put("event", "background"))
    }

    private fun returnToForeground() {
        if (!interactive() || !ready) return
        if (background && waitingForPaint == null) {
            val paint = ++paintSequence
            waitingForPaint = paint
            refreshCover()
            page.send(JSONObject().put("event", "foreground").put("paint", paint))
        }
        if (background) return
        refreshAppearance()
        if (notificationID != null && !notificationAnnounced) {
            notificationAnnounced = true
            page.send(JSONObject().put("event", "daysji-notification"))
        }

        authentication?.completion?.let { complete ->
            authentication?.completion = null
            complete()
        }
        scanResult?.let { completed ->
            val pending = scanRequest
            scanResult = null
            scanRequest = null
            if (pending != null) reply(pending.id, completed)
        }
        requestNotificationPermission()
        refreshCover()
    }

    private fun interactive(): Boolean =
        resumed && hasWindowFocus() && power.isInteractive && !keyguard.isKeyguardLocked && !isFinishing

    private fun refreshCover() {
        if (!::cover.isInitialized) return
        val show = !ready || !interactive() || background
        cover.visibility = if (show) View.VISIBLE else View.GONE
        if (pageClosed) return
        page.view.importantForAccessibility =
            if (show) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
    }

    private fun theme(dark: Boolean) {
        val color = getColor(if (dark) R.color.paper_dark else R.color.paper_light)
        root.setBackgroundColor(color)
        cover.setBackgroundColor(color)
        val lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
            WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
        window.insetsController?.setSystemBarsAppearance(if (dark) 0 else lightBars, lightBars)
    }

    private fun systemDark(): Boolean =
        applicationContext.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
            Configuration.UI_MODE_NIGHT_YES

    private fun refreshAppearance() {
        val dark = systemDark()
        if (!ready || dark == lastAppearance) return
        lastAppearance = dark
        page.send(JSONObject().put("event", "daysji-appearance"))
    }

    // Android 13+ registers backFromSystem with OnBackInvokedDispatcher in onCreate.
    // The fallback below lets the same sheet consume Back on Android 11 and 12.
    @android.annotation.SuppressLint("GestureBackNavigation")
    @Deprecated("Legacy Android system-back callback")
    override fun onBackPressed() = backFromSystem()

    private fun backFromSystem() {
        if (!ready || !interactive() || background) return
        page.view.evaluateJavascript(
            "window.daysjiBack?.()"
        ) { result ->
            if (result == "false" && interactive()) finish()
        }
    }

    private fun pageFailed() {
        if (isFinishing || isDestroyed || pageClosed) return
        enterBackground()
        closePage()
        AlertDialog.Builder(this)
            .setTitle("没有打开大世记")
            .setMessage("本地页面未能加载，已保存的记录会保留。")
            .setPositiveButton("重试") { _, _ -> recreate() }
            .setNegativeButton("退出") { _, _ -> finish() }
            .setCancelable(false)
            .show()
    }

    private fun closePage() {
        if (pageClosed) return
        pageClosed = true
        ready = false
        voice.cancelAll()
        val attempt = googleAttempt
        googleAttempt = null
        attempt?.cancellation?.cancel()
        root.removeView(page.view)
        page.close()
        page.view.destroy()
    }

    private fun receive(raw: String) {
        if (isDestroyed || isFinishing) return
        val packet = runCatching { JSONObject(raw) }.getOrNull() ?: return
        if (packet.opt("ready") == true && !ready) {
            ready = true
            if (background) page.send(JSONObject().put("event", "background"))
            returnToForeground()
            return
        }
        if (waitingForPaint != null && packet.opt("paint") == waitingForPaint) {
            waitingForPaint = null
            background = false
            returnToForeground()
            return
        }
        val id = packet.opt("id") as? String ?: return
        if (!ready) return
        try {
            val args = packet.optJSONObject("args") ?: throw BridgeFailure("操作参数无效")
            when (val op = packet.string("op")) {
                "appInfo" -> reply(id, Outcome(JSONObject().put("version", BuildConfig.VERSION_NAME)
                    .put("build", BuildConfig.VERSION_CODE.toString()).put("platform", "android"), null))
                "updateCheck", "updateSkip", "updateDownload", "updateInstall", "updateSettings", "updateProgress" ->
                    updater.handle(op, args) { value, error -> reply(id, Outcome(value, error)) }
                "openProject" -> {
                    val path = when (args.string("page")) {
                        "repository" -> ""
                        "issues" -> "/issues"
                        "releases" -> "/releases"
                        else -> throw BridgeFailure("无法打开此页面")
                    }
                    val link = Uri.parse("https://github.com/Eki-Raku/DaysJi$path")
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, link))
                        reply(id, Outcome(null, null))
                    } catch (_: android.content.ActivityNotFoundException) {
                        throw BridgeFailure("没有可用的浏览器")
                    }
                }
                "load" -> work(id, JournalStore.worker, "无法读取本机记录") {
                    store.loadBook()
                }
                "discardLegacy" -> {
                    if (!interactive() || background || args.opt("confirmed") != true)
                        throw BridgeFailure("请确认清理旧资料")
                    work(id, JournalStore.worker, "未能完成清理，请重新读取") {
                        store.discardLegacy(args.string("revision"))
                        JSONObject.NULL
                    }
                }
                "unlock" -> unlock(id)
                "save" -> save(id, args)
                "lock" -> {
                    voice.cancelAll()
                    lock()
                    reply(id, Outcome(null, null))
                    if (scanRequest?.imageOnly == true) returnToForeground()
                }
                "scan" -> {
                    val imageOnly = args.has("imageOnly") && args.boolean("imageOnly")
                    startScan(id, args.string("source"), imageOnly)
                }
                "scanImage" -> scanImage(id, args.string("image"))
                "voicePackStatus", "voicePackDownload", "voicePackCancel" -> {
                    if (args.length() != 0) throw BridgeFailure("语音包参数无效")
                    val state = when (op) {
                        "voicePackDownload" -> {
                            if (!canStartVoice()) throw BridgeFailure("请在前台确认下载")
                            voicePack.download()
                        }
                        "voicePackCancel" -> voicePack.cancel()
                        else -> voicePack.status()
                    }
                    reply(id, Outcome(JSONObject().put("state", state.state).put("received", state.received)
                        .put("total", state.total).put("error", state.error), null))
                }
                "voiceStart" -> voice.start(voiceSession(args)) { result -> replyVoice(id, result) }
                "voiceStop" -> voice.stop(voiceSession(args)) { result -> replyVoice(id, result) }
                "voiceCancel" -> {
                    voice.cancel(voiceSession(args))
                    reply(id, Outcome(null, null))
                }
                "notifications" -> notifications(id, args)
                "notificationTarget" -> {
                    reply(id, Outcome(nullable("id", notificationID), null))
                    notificationID = null
                    notificationAnnounced = false
                }
                "appearance" -> reply(id, Outcome(JSONObject().put("dark", systemDark()), null))
                "inference" -> work(id, Cloud.worker, "无法连接所选服务，请检查配置") {
                    Inference.request(args)
                }
                "exportRecords" -> exportRecords(id, args.string("text"), args.boolean("private"))
                "googleAuth" -> startGoogleAuth(id, args)
                "cloud" -> {
                    val op = args.string("op")
                    val token = if (args.isNull("token")) null else args.string("token")
                    val body = args.optJSONObject("body") ?: throw BridgeFailure("操作参数无效")
                    work(id, Cloud.worker, "无法连接云端服务，请重试") { Cloud.post(op, token, body) }
                }
                "theme" -> {
                    val dark = args.boolean("dark")
                    getSharedPreferences("appearance", MODE_PRIVATE).edit().apply {
                        if (args.optBoolean("system", true)) remove("fixedDark")
                        else putBoolean("fixedDark", dark)
                    }.apply()
                    theme(dark)
                    reply(id, Outcome(null, null))
                }
                else -> throw BridgeFailure("不支持此操作")
            }
        } catch (error: BridgeFailure) {
            reply(id, Outcome(null, error.message))
        }
    }

    private fun startGoogleAuth(id: String, args: JSONObject) {
        if (googleAttempt != null) throw BridgeFailure("Google 验证正在进行，请稍候")
        if (!canSelectGoogleCredential()) throw BridgeFailure("请返回大世记并完成当前操作后重试")
        val device = args.string("device")
        val token = if (args.has("token")) args.string("token") else null
        if (token != null && (token.isBlank() || token.any { it.isISOControl() })) {
            throw BridgeFailure("云端认证参数无效")
        }

        val attempt = GoogleAttempt(id)
        googleAttempt = attempt
        Cloud.worker.execute {
            val challenge = runCatching { googleAuth.challenge(device) }
            runOnUiThread {
                if (googleAttempt !== attempt) return@runOnUiThread
                val nonce = challenge.getOrElse {
                    finishGoogleAuth(attempt, Result.failure(it))
                    return@runOnUiThread
                }
                if (!canSelectGoogleCredential()) {
                    finishGoogleAuth(attempt, Result.failure(BridgeFailure("请返回大世记后重新发起 Google 验证")))
                    return@runOnUiThread
                }
                systemFlow = SystemFlow.GOOGLE_AUTH
                try {
                    googleAuth.selectCredential(this, nonce, attempt.cancellation) { credential ->
                        if (googleAttempt === attempt) submitGoogleCredential(attempt, device, token, nonce, credential)
                    }
                } catch (_: Exception) {
                    finishGoogleAuth(attempt, Result.failure(BridgeFailure("无法打开 Google 验证，请重试")))
                }
            }
        }
    }

    private fun canSelectGoogleCredential(): Boolean =
        interactive() && !background && systemFlow == null && authentication == null &&
            scanRequest == null && exportRequest == null

    private fun submitGoogleCredential(
        attempt: GoogleAttempt, device: String, token: String?, nonce: String, credential: Result<String>
    ) {
        val idToken = credential.getOrElse {
            finishGoogleAuth(attempt, Result.failure(it))
            return
        }
        if (!power.isInteractive || keyguard.isKeyguardLocked || isFinishing) {
            finishGoogleAuth(attempt, Result.failure(BridgeFailure("请返回大世记后重新发起 Google 验证")))
            return
        }
        systemFlow = null
        returnToForeground()
        Cloud.worker.execute {
            val result = runCatching { googleAuth.exchange(device, token, nonce, idToken) }
            runOnUiThread { finishGoogleAuth(attempt, result) }
        }
    }

    private fun finishGoogleAuth(attempt: GoogleAttempt, result: Result<JSONObject>) {
        if (googleAttempt !== attempt) return
        googleAttempt = null
        if (systemFlow == SystemFlow.GOOGLE_AUTH) systemFlow = null
        val outcome = result.fold(
            onSuccess = { Outcome(it, null) },
            onFailure = { Outcome(null, (it as? BridgeFailure)?.message ?: "Google 验证未完成，请重试") }
        )
        reply(attempt.id, outcome)
        returnToForeground()
    }

    private fun save(id: String, args: JSONObject) {
        args.string("ordinary")
        val privateText = if (args.has("vault")) args.string("vault") else null
        if ((privateText != null || args.optBoolean("rollback")) && (!interactive() || background || !session.isOpen())) {
            throw BridgeFailure("请先解锁私密区")
        }
        val generation = session.generation()
        work(id, JournalStore.worker, "保存失败，请重试") {
            store.save(args, session, generation)
        }
    }

    private fun unlock(id: String) {
        if (!interactive() || background || systemFlow != null || authentication != null || scanRequest != null) {
            throw BridgeFailure("请返回大世记后再解锁私密区")
        }
        val generation = session.generation()
        exportAuthorization = null
        if (session.isOpen()) {
            work(id, JournalStore.worker, "无法读取私密区", privateGeneration = generation) {
                store.loadVault(session, generation)
            }
            return
        }

        prepareAuthentication(Authentication(id, generation), credentialOnly = false)
    }

    private fun prepareAuthentication(attempt: Authentication, credentialOnly: Boolean) {
        authentication = attempt
        JournalStore.worker.execute {
            // A combined capability check can succeed on the strength of a PIN alone.
            val manager = getSystemService(BiometricManager::class.java)
            val strongStatus = if (credentialOnly) null else runCatching {
                manager.canAuthenticate(BIOMETRIC_STRONG)
            }.getOrNull()
            val missingCredential = strongStatus != BiometricManager.BIOMETRIC_SUCCESS && runCatching {
                !keyguard.isDeviceSecure &&
                    manager.canAuthenticate(DEVICE_CREDENTIAL) != BiometricManager.BIOMETRIC_SUCCESS
            }.getOrDefault(false)
            runOnUiThread {
                if (authentication !== attempt) return@runOnUiThread
                when {
                    !interactive() || background -> finishAuthentication(attempt, "请返回大世记后再解锁私密区")
                    missingCredential -> openScreenLockSettings(attempt)
                    else -> prompt(attempt, VaultPrompt.authenticators(strongStatus, credentialOnly))
                }
            }
        }
    }

    private fun openScreenLockSettings(attempt: Authentication) {
        if (authentication !== attempt || attempt.completion != null) return
        // Returning from Settings is not authentication. A new tap must verify the user.
        attempt.completion = {
            finishAuthentication(attempt, VaultPrompt.SET_UP_CREDENTIAL)
            for (action in listOf(DevicePolicyManager.ACTION_SET_NEW_PASSWORD, Settings.ACTION_SECURITY_SETTINGS)) {
                try {
                    startActivity(Intent(action))
                    break
                } catch (_: ActivityNotFoundException) {
                    continue
                } catch (_: SecurityException) {
                    continue
                }
            }
        }
        returnToForeground()
    }

    private fun useCredential(attempt: Authentication) {
        if (authentication !== attempt || attempt.completion != null) return
        // Each system sheet owns its cancellation signal.
        attempt.completion = {
            if (authentication === attempt && attempt.generation == session.generation()) {
                systemFlow = null
                prepareAuthentication(Authentication(attempt.id, attempt.generation), credentialOnly = true)
            } else {
                finishAuthentication(attempt, "私密区已锁定")
            }
        }
        returnToForeground()
    }

    private fun prompt(attempt: Authentication, allowed: Int) {
        systemFlow = SystemFlow.AUTHENTICATION
        try {
            val builder = BiometricPrompt.Builder(this)
                .setTitle("解锁私密区")
                .setAllowedAuthenticators(allowed)
            if (allowed == BIOMETRIC_STRONG) {
                builder.setNegativeButton("使用锁屏密码", mainExecutor) { _, _ -> useCredential(attempt) }
            }
            builder.build()
                .authenticate(
                    attempt.cancellation,
                    mainExecutor,
                    object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationError(code: Int, message: CharSequence) {
                            if (authentication !== attempt || attempt.completion != null) return
                            if (VaultPrompt.retryWithCredential(allowed, code)) {
                                useCredential(attempt)
                                return
                            }
                            if (code == BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL) {
                                openScreenLockSettings(attempt)
                                return
                            }
                            finishAuthentication(attempt, when (code) {
                                BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED,
                                BiometricPrompt.BIOMETRIC_ERROR_CANCELED -> "已取消验证"
                                else -> "系统验证未完成，请重试"
                            })
                        }

                        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                            if (authentication !== attempt || attempt.completion != null) return
                            attempt.completion = { completeAuthentication(attempt) }
                            returnToForeground()
                        }
                    }
                )
        } catch (_: Exception) {
            finishAuthentication(attempt, "无法启动系统认证")
        }
    }

    private fun completeAuthentication(attempt: Authentication) {
        systemFlow = null
        if (!session.activate(attempt.generation)) {
            finishAuthentication(attempt, "私密区已锁定")
            return
        }
        JournalStore.worker.execute {
            val result = runCatching { store.loadVault(session, attempt.generation) }
            runOnUiThread {
                if (authentication !== attempt) return@runOnUiThread
                if (!interactive() || background || attempt.generation != session.generation() || result.isFailure) {
                    session.lock()
                    finishAuthentication(attempt, if (result.isFailure) "无法读取私密区" else "私密区已锁定")
                } else {
                    authentication = null
                    exportAuthorization = attempt.generation
                    reply(attempt.id, Outcome(result.getOrThrow(), null))
                }
            }
        }
    }

    private fun finishAuthentication(attempt: Authentication, message: String) {
        if (authentication !== attempt) return
        authentication = null
        if (systemFlow == SystemFlow.AUTHENTICATION) systemFlow = null
        reply(attempt.id, Outcome(null, message))
        returnToForeground()
    }

    private fun lock() {
        session.lock()
        scanRequest?.takeIf { it.imageOnly }?.let { pending ->
            scanResult = Outcome(null, null)
            val capture = pending.capture
            pending.capture = null
            if (capture != null) runCatching { capture.delete(applicationContext) }
            if (systemFlow == SystemFlow.CAMERA || systemFlow == SystemFlow.PHOTOS) finishActivity(IMAGE_REQUEST)
        }
        exportAuthorization = null
        exportRequest?.takeIf { it.generation != null }?.text = null
        val attempt = authentication ?: return
        finishAuthentication(attempt, "私密区已锁定")
        attempt.cancellation.cancel()
    }

    private fun exportRecords(id: String, text: String, privateRecords: Boolean) {
        if (!interactive() || background || systemFlow != null || authentication != null ||
            scanRequest != null || exportRequest != null) {
            throw BridgeFailure("请完成当前操作后再导出记录")
        }
        val generation = if (privateRecords) session.generation() else null
        if (generation != null && (exportAuthorization != generation || !session.isOpen())) {
            throw BridgeFailure("请重新验证后导出私密记录")
        }
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "application/json"
            putExtra(Intent.EXTRA_TITLE, "大世记记录.json")
        }
        exportRequest = ExportRequest(id, text, generation)
        systemFlow = SystemFlow.EXPORT
        try {
            startActivityForResult(intent, EXPORT_REQUEST)
            if (privateRecords) exportAuthorization = null
        } catch (_: Exception) {
            exportRequest = null
            systemFlow = null
            throw BridgeFailure("无法打开系统保存面板")
        }
    }

    private fun finishExport(resultCode: Int, uri: Uri?) {
        if (systemFlow == SystemFlow.EXPORT) systemFlow = null
        val pending = exportRequest
        exportRequest = null
        if (resultCode == RESULT_CANCELED) {
            if (pending != null) reply(pending.id, Outcome(null, "已取消导出"))
            return
        }
        if (resultCode != RESULT_OK || uri?.scheme != "content") {
            if (pending != null) reply(pending.id, Outcome(null, "无法打开所选保存位置"))
            return
        }
        val text = pending?.text
        val generation = pending?.generation
        exportWorker.execute {
            val error = try {
                if (text == null) {
                    throw BridgeFailure("请重新验证后导出私密记录")
                }
                checkExportAuthorization(generation)
                val output = checkNotNull(contentResolver.openOutputStream(uri, "wt"))
                output.bufferedWriter(Charsets.UTF_8).use { writer ->
                    checkExportAuthorization(generation)
                    writer.write(text)
                }
                null
            } catch (failure: Exception) {
                runCatching { DocumentsContract.deleteDocument(contentResolver, uri) }
                (failure as? BridgeFailure)?.message ?: "导出失败，请检查所选保存位置后重试"
            }
            if (pending != null) runOnUiThread { reply(pending.id, Outcome(null, error)) }
        }
    }

    private fun checkExportAuthorization(generation: Long?) {
        if (generation != null &&
            (session.generation() != generation || !power.isInteractive || keyguard.isKeyguardLocked)) {
            throw BridgeFailure("请重新验证后导出私密记录")
        }
    }

    private fun startScan(id: String, source: String, imageOnly: Boolean) {
        if (!interactive() || background || systemFlow != null || scanRequest != null) {
            throw BridgeFailure("请完成当前操作后再导入图像")
        }
        if (session.isOpen() || authentication != null) throw BridgeFailure("请先退出私密区")
        if (source != "camera" && source != "photos") throw BridgeFailure("图像来源无效")

        val capture = try {
            if (source == "camera") scan.newCapture() else null
        } catch (_: Exception) {
            throw BridgeFailure("无法创建拍照临时文件")
        }
        scanRequest = ScanRequest(id, capture, imageOnly)
        systemFlow = if (capture == null) SystemFlow.PHOTOS else SystemFlow.CAMERA
        try {
            if (capture == null) {
                try {
                    startActivityForResult(scan.photos(), IMAGE_REQUEST)
                } catch (_: ActivityNotFoundException) {
                    startActivityForResult(scan.localDocuments(), IMAGE_REQUEST)
                }
            } else {
                startActivityForResult(scan.camera(capture), IMAGE_REQUEST)
            }
        } catch (_: Exception) {
            capture?.delete(applicationContext)
            scanRequest = null
            systemFlow = null
            throw BridgeFailure("无法打开系统相机或照片选择器")
        }
    }

    @Deprecated("Legacy Android activity-result callback")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (updater.onActivityResult(requestCode)) return
        if (requestCode == EXPORT_REQUEST) {
            finishExport(resultCode, data?.data)
            return
        }
        if (requestCode != IMAGE_REQUEST ||
            (systemFlow != SystemFlow.CAMERA && systemFlow != SystemFlow.PHOTOS)) return
        systemFlow = null
        val pending = scanRequest ?: return
        if (scanResult != null) {
            returnToForeground()
            return
        }
        val capture = pending.capture
        pending.capture = null
        if (resultCode == RESULT_CANCELED) {
            capture?.delete(applicationContext)
            completeScan(null, null)
            return
        }
        val uri: Uri? = capture?.uri ?: data?.data
        if (resultCode != RESULT_OK || uri?.scheme != "content") {
            capture?.delete(applicationContext)
            completeScan(null, "无法读取选择的图像")
            return
        }
        Scan.worker.execute {
            val result = runCatching { scan.read(uri, capture, pending.imageOnly) }.getOrNull()
            runOnUiThread {
                if (scanRequest !== pending || scanResult != null) return@runOnUiThread
                val error = when {
                    result != null -> null
                    pending.imageOnly -> "无法读取选择的图像，请重试"
                    else -> "无法识别图像，请重试"
                }
                completeScan(result, error)
            }
        }
    }

    private fun completeScan(value: JSONObject?, error: String?) {
        scanResult = Outcome(value, error)
        returnToForeground()
    }

    private fun scanImage(id: String, image: String) {
        if (!interactive() || background || systemFlow != null || scanRequest != null) {
            throw BridgeFailure("请完成当前操作后再识别图像")
        }
        val pending = ScanRequest(id, null)
        scanRequest = pending
        val privateGeneration = if (session.isOpen()) session.generation() else null
        Scan.worker.execute {
            val result = runCatching { scan.recognize(image) }.getOrNull()
            runOnUiThread {
                if (scanRequest !== pending) return@runOnUiThread
                if (privateGeneration != null && privateGeneration != session.generation()) {
                    completeScan(null, "私密区已锁定，请重新解锁")
                } else {
                    completeScan(result, if (result == null) "无法识别图像，请重试" else null)
                }
            }
        }
    }

    private fun notifications(id: String, args: JSONObject) {
        val request = args.boolean("request")
        val items = args.optJSONArray("items") ?: throw BridgeFailure("提醒项目无效")
        if (items.length() > 48) throw BridgeFailure("最多可设置 48 条提醒")
        val queue = if (!args.has("waiting")) JSONArray() else
            args.optJSONArray("waiting") ?: throw BridgeFailure("提醒项目无效")
        fun parseRows(rows: JSONArray) = List(rows.length()) { index ->
            val item = rows.optJSONObject(index) ?: throw BridgeFailure("提醒项目无效")
            val target = item.string("id")
            if (!Reminders.idPattern.matches(target)) throw BridgeFailure("提醒项目无效")
            val at = (item.opt("at") as? Number)?.toDouble()
            if (at == null || at > 9_007_199_254_740_991.0 || at <= 0 || at != kotlin.math.floor(at)) {
                throw BridgeFailure("提醒时间无效")
            }
            val localAt = if (item.has("localAt")) {
                val wall = (item.opt("localAt") as? Number)?.toDouble()
                if (wall == null || wall !in 0.0..Reminders.MAX_LOCAL_AT.toDouble() || wall % 60_000 != 0.0) {
                    throw BridgeFailure("提醒时间无效")
                }
                wall.toLong()
            } else null
            Reminders.Item(target, at.toLong(), localAt)
        }
        val keepDelivered = args.optJSONArray("keepDelivered")?.let { ids ->
            List(ids.length()) { ids.getString(it) }.toSet().also { kept ->
                if (!kept.all(Reminders.idPattern::matches)) throw BridgeFailure("提醒项目无效")
            }
        }.orEmpty()
        val selected = parseRows(items)
        val waiting = parseRows(queue)
        val targets = HashSet<String>()
        if (selected.any { !targets.add(it.id) } || waiting.any { !targets.add(it.id) })
            throw BridgeFailure("提醒项目重复")
        Reminders.worker.execute {
            val written = runCatching {
                reminders.channel()
                reminders.replace(selected, waiting, keepDelivered)
            }.isSuccess
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (!written) {
                    reply(id, Outcome(null, "无法更新提醒，请重试"))
                } else if (request && Build.VERSION.SDK_INT >= 33 && permissionRequest == null &&
                    checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                ) {
                    permissionRequest = id
                    requestNotificationPermission()
                } else {
                    reply(id, Outcome(JSONObject().put("enabled", reminders.enabled()), null))
                }
            }
        }
    }

    private fun requestNotificationPermission() {
        val id = permissionRequest ?: return
        if (!interactive() || background || systemFlow != null || authentication != null || scanRequest != null) return
        systemFlow = SystemFlow.NOTIFICATION_PERMISSION
        try {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFICATION_REQUEST)
        } catch (_: Exception) {
            permissionRequest = null
            systemFlow = null
            reply(id, Outcome(null, "无法打开系统通知授权"))
        }
    }

    private fun canStartVoice(): Boolean = ready && interactive() && !background && systemFlow == null

    private fun requestVoicePermission() {
        systemFlow = SystemFlow.VOICE_PERMISSION
        try {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), VOICE_REQUEST)
        } catch (error: RuntimeException) {
            systemFlow = null
            throw error
        }
    }

    private fun voiceSession(args: JSONObject): String = args.string("session").also {
        if (it.isBlank()) throw BridgeFailure("语音会话参数无效")
    }

    private fun replyVoice(id: String, result: Result<String?>) {
        reply(id, Outcome(result.getOrNull()?.let { JSONObject().put("text", it) }, result.exceptionOrNull()?.message))
    }

    @Deprecated("Legacy Android permission callback")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode == VOICE_REQUEST) {
            if (systemFlow == SystemFlow.VOICE_PERMISSION) systemFlow = null
            val microphone = permissions.indexOf(Manifest.permission.RECORD_AUDIO)
            voice.permissionResult(results.getOrNull(microphone) == PackageManager.PERMISSION_GRANTED)
            returnToForeground()
            return
        }
        if (requestCode != NOTIFICATION_REQUEST) return
        val id = permissionRequest ?: return
        systemFlow = null
        permissionRequest = null
        reply(id, Outcome(JSONObject().put("enabled", reminders.enabled()), null))
        returnToForeground()
    }

    private fun work(
        id: String, executor: Executor, failure: String, privateGeneration: Long? = null, action: () -> Any?
    ) {
        executor.execute {
            val result = try {
                Outcome(action(), null)
            } catch (error: BridgeFailure) {
                Outcome(null, error.message)
            } catch (_: Exception) {
                Outcome(null, failure)
            }
            runOnUiThread {
                if (privateGeneration != null &&
                    (privateGeneration != session.generation() || !interactive() || background)
                ) {
                    reply(id, Outcome(null, "私密区已锁定，请重新解锁"))
                } else {
                    reply(id, result)
                }
            }
        }
    }

    private fun reply(id: String, outcome: Outcome) {
        if (!ready || isDestroyed || isFinishing) return
        val result = JSONObject().put("id", id).put("ok", outcome.error == null)
        if (outcome.error == null) result.put("value", outcome.value ?: JSONObject.NULL)
        else result.put("error", outcome.error)
        page.send(result)
    }

    private fun nullable(field: String, text: String?): JSONObject = JSONObject().put(field, text ?: JSONObject.NULL)
    private fun JSONObject.string(field: String): String =
        opt(field) as? String ?: throw BridgeFailure("操作参数无效")

    private fun JSONObject.boolean(field: String): Boolean =
        opt(field) as? Boolean ?: throw BridgeFailure("操作参数无效")

    companion object {
        private const val IMAGE_REQUEST = 1
        private const val NOTIFICATION_REQUEST = 2
        private const val EXPORT_REQUEST = 3
        private const val VOICE_REQUEST = 4
        private const val NOTIFICATION_TARGET = "notificationTarget"
        private val exportWorker = Executors.newSingleThreadExecutor()
    }
}
