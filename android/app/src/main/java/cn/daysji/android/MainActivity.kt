package cn.daysji.android

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.app.KeyguardManager
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.PowerManager
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.WebView
import android.widget.FrameLayout
import android.window.OnBackInvokedDispatcher
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import org.json.JSONObject
import java.util.concurrent.Executor

class MainActivity : Activity() {
    private enum class SystemFlow { AUTHENTICATION, CAMERA, PHOTOS, NOTIFICATION_PERMISSION }

    private class Authentication(val id: String, val generation: Long) {
        val cancellation = CancellationSignal()
        var completion: (() -> Unit)? = null
    }

    private data class ScanRequest(val id: String, var capture: Scan.Capture?)
    private data class Outcome(val value: Any?, val error: String?)

    private lateinit var root: FrameLayout
    private lateinit var cover: View
    private lateinit var page: TrustedPage
    private lateinit var store: JournalStore
    private lateinit var scan: Scan
    private lateinit var reminders: Reminders
    private val session = VaultSession()

    private var pageClosed = false
    private var ready = false
    private var resumed = false
    private var background = false
    private var paintSequence = 0
    private var waitingForPaint: Int? = null
    private var systemFlow: SystemFlow? = null
    private var authentication: Authentication? = null
    private var scanRequest: ScanRequest? = null
    private var scanResult: Outcome? = null
    private var permissionRequest: String? = null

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
        page = TrustedPage(WebView(this), ::receive, ::pageFailed)
        root = FrameLayout(this)
        cover = View(this).apply {
            isClickable = true
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        root.addView(page.view, FrameLayout.LayoutParams(-1, -1))
        root.addView(cover, FrameLayout.LayoutParams(-1, -1))
        root.setOnApplyWindowInsetsListener { view, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsets.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
            WindowInsets.CONSUMED
        }
        setContentView(root)
        val dark = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
            Configuration.UI_MODE_NIGHT_YES
        theme(dark)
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

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (::page.isInitialized && hasFocus) returnToForeground()
        refreshCover()
    }

    override fun onPause() {
        resumed = false
        refreshCover()
        if (systemFlow == null || (systemFlow == SystemFlow.NOTIFICATION_PERMISSION && session.isOpen())) {
            enterBackground()
        }
        if (!pageClosed) page.view.onPause()
        super.onPause()
    }

    override fun onStop() {
        if (systemFlow == null) enterBackground()
        super.onStop()
    }

    override fun onDestroy() {
        session.lock()
        authentication?.cancellation?.cancel()
        authentication = null
        scanRequest?.capture?.delete(applicationContext)
        scanRequest = null
        scanResult = null
        unregisterReceiver(screenEvents)
        closePage()
        super.onDestroy()
    }

    private fun enterBackground() {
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
            when (packet.string("op")) {
                "load" -> work(id, JournalStore.worker, "无法读取本机记录") {
                    nullable("ordinary", store.load())
                }
                "unlock" -> unlock(id)
                "save" -> save(id, args)
                "lock" -> {
                    lock()
                    reply(id, Outcome(null, null))
                }
                "scan" -> startScan(id, args.string("source"))
                "notifications" -> notifications(id, args)
                "theme" -> {
                    theme(args.boolean("dark"))
                    reply(id, Outcome(null, null))
                }
                else -> throw BridgeFailure("不支持此操作")
            }
        } catch (error: BridgeFailure) {
            reply(id, Outcome(null, error.message))
        }
    }

    private fun save(id: String, args: JSONObject) {
        val ordinary = args.string("ordinary")
        val privateText = if (args.has("vault")) args.string("vault") else null
        if (privateText != null && (!interactive() || background || !session.isOpen())) {
            throw BridgeFailure("请先解锁私密区")
        }
        val generation = session.generation()
        work(id, JournalStore.worker, "保存失败，请重试") {
            store.save(ordinary, privateText, session, generation)
        }
    }

    private fun unlock(id: String) {
        if (!interactive() || background || systemFlow != null || authentication != null || scanRequest != null) {
            throw BridgeFailure("请返回大世记后再解锁私密区")
        }
        if (!keyguard.isDeviceSecure) throw BridgeFailure("请先在系统设置中启用屏幕锁")
        val generation = session.generation()
        if (session.isOpen()) {
            work(id, JournalStore.worker, "无法读取私密区", privateGeneration = generation) {
                nullable("vault", store.loadVault(session, generation))
            }
            return
        }

        val attempt = Authentication(id, generation)
        authentication = attempt
        JournalStore.worker.execute {
            val prepared = runCatching { store.prepareUnlock() }.getOrNull()
            runOnUiThread {
                if (authentication !== attempt) return@runOnUiThread
                if (prepared == null || !interactive() || background) {
                    finishAuthentication(attempt, "无法解锁私密区，请重试")
                } else {
                    prompt(attempt, prepared)
                }
            }
        }
    }

    private fun prompt(attempt: Authentication, operation: JournalStore.UnlockOperation) {
        systemFlow = SystemFlow.AUTHENTICATION
        try {
            BiometricPrompt.Builder(this)
                .setTitle("解锁私密区")
                .setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL)
                .build()
                .authenticate(
                    BiometricPrompt.CryptoObject(operation.cipher),
                    attempt.cancellation,
                    mainExecutor,
                    object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationError(code: Int, message: CharSequence) {
                            finishAuthentication(attempt, "系统认证未完成")
                        }

                        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                            if (authentication !== attempt) return
                            val cipher = result.cryptoObject?.cipher
                            if (cipher == null) {
                                finishAuthentication(attempt, "系统认证未完成")
                                return
                            }
                            attempt.completion = { completeAuthentication(attempt, operation, cipher) }
                            returnToForeground()
                        }
                    }
                )
        } catch (_: Exception) {
            finishAuthentication(attempt, "无法启动系统认证")
        }
    }

    private fun completeAuthentication(
        attempt: Authentication, operation: JournalStore.UnlockOperation, cipher: javax.crypto.Cipher
    ) {
        systemFlow = null
        JournalStore.worker.execute {
            if (attempt.generation != session.generation()) return@execute
            val unlocked = runCatching { store.completeUnlock(operation, cipher) }.getOrNull()
            if (attempt.generation != session.generation()) {
                unlocked?.key?.bytes?.fill(0)
                return@execute
            }
            runOnUiThread {
                if (authentication !== attempt || !interactive() || background) {
                    unlocked?.key?.bytes?.fill(0)
                    finishAuthentication(attempt, "私密区已锁定，请重新解锁")
                } else if (unlocked != null && session.activate(attempt.generation, unlocked.key)) {
                    authentication = null
                    reply(attempt.id, Outcome(nullable("vault", unlocked.vault), null))
                } else {
                    finishAuthentication(attempt, "无法读取私密区")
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
        val attempt = authentication ?: return
        finishAuthentication(attempt, "私密区已锁定")
        attempt.cancellation.cancel()
    }

    private fun startScan(id: String, source: String) {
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
        scanRequest = ScanRequest(id, capture)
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
        if (requestCode != IMAGE_REQUEST) return
        val pending = scanRequest ?: return
        val capture = pending.capture
        pending.capture = null
        systemFlow = null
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
            val result = runCatching { scan.recognize(uri, capture) }.getOrNull()
            runOnUiThread {
                if (scanRequest === pending) completeScan(result, if (result == null) "无法识别图像，请重试" else null)
            }
        }
    }

    private fun completeScan(value: JSONObject?, error: String?) {
        scanResult = Outcome(value, error)
        returnToForeground()
    }

    private fun notifications(id: String, args: JSONObject) {
        val request = args.boolean("request")
        val items = args.optJSONArray("items") ?: throw BridgeFailure("提醒项目无效")
        if (items.length() > 48) throw BridgeFailure("最多可设置 48 条提醒")
        val now = System.currentTimeMillis()
        val times = List(items.length()) { index ->
            val item = items.optJSONObject(index) ?: throw BridgeFailure("提醒项目无效")
            item.string("id")
            val at = (item.opt("at") as? Number)?.toDouble()
            if (at == null || at > 9_007_199_254_740_991.0 || at <= now || at != kotlin.math.floor(at)) {
                throw BridgeFailure("提醒时间必须是未来时间")
            }
            at.toLong()
        }
        Reminders.worker.execute {
            val written = runCatching {
                reminders.channel()
                reminders.replace(times)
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

    @Deprecated("Legacy Android permission callback")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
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
    }
}
