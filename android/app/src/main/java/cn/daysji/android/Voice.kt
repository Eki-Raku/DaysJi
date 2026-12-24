package cn.daysji.android

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import java.util.Locale

private typealias VoiceReply = (Result<String?>) -> Unit

/** One press per session. All state and recognizer calls are confined to the main thread. */
internal class Voice(
    private val context: Context,
    private val pack: VoicePack,
    private val canRecord: () -> Boolean,
    private val requestPermission: () -> Unit,
    private val onLevel: (session: String, level: Double) -> Unit,
    private val onPartial: (session: String, text: String) -> Unit,
    private val onInterrupted: (session: String) -> Unit
) {
    private class Attempt(val session: String, var start: VoiceReply?) {
        var stop: VoiceReply? = null
        var recognizer: SpeechRecognizer? = null
        var local: LocalVoice? = null
        var focus: AudioFocusRequest? = null
        var timeout: Runnable? = null
        var speechEnded = false
        var permissionInterrupted = false
        var terminal: Result<String?>? = null
        var lastLevelAt: Long? = null
        var partial = ""
    }

    private val main = Handler(Looper.getMainLooper())
    private val audio by lazy { context.getSystemService(AudioManager::class.java) }
    private var active: Attempt? = null
    private var permissionRequest: Attempt? = null

    fun start(session: String, reply: VoiceReply) {
        if (!canRecord() || permissionRequest != null) {
            reply(failure("请在大世记前台完成当前操作后再使用语音输入"))
            return
        }
        if (active != null) {
            reply(failure("上一次语音输入尚未结束"))
            return
        }
        // An explicit local install is a durable choice, even if the OEM service changes later.
        val state = pack.status().state
        if (state == "downloading" || (state != "ready" && (Build.VERSION.SDK_INT < 31 ||
            !runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }.getOrDefault(false)))) {
            reply(failure(PACK_REQUIRED))
            return
        }

        val attempt = Attempt(session, reply)
        active = attempt
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            prepare(attempt)
        } else {
            permissionRequest = attempt
            timeout(attempt, PERMISSION_TIMEOUT) { discard(attempt, "麦克风授权超时，请重新按住说话") }
            try {
                requestPermission()
            } catch (_: RuntimeException) {
                permissionRequest = null
                discard(attempt, "无法请求麦克风权限，请在系统设置中允许大世记使用麦克风")
            }
        }
    }

    fun permissionResult(granted: Boolean) {
        val attempt = permissionRequest ?: return
        permissionRequest = null
        if (active !== attempt) return
        when {
            !granted -> discard(attempt, MIC_DENIED)
            attempt.permissionInterrupted || !canRecord() ->
                discard(attempt, "麦克风已获授权，请重新按住说话")
            else -> prepare(attempt)
        }
    }

    fun pause() {
        val attempt = active ?: return
        if (permissionRequest === attempt) {
            // The permission UI can pause the Activity. Keep the reply for the authorization
            // outcome, but invalidate the press so granting permission cannot start recording.
            attempt.permissionInterrupted = true
        } else {
            cancelAll()
        }
    }

    fun stop(session: String, reply: VoiceReply) {
        val attempt = active
        if (attempt == null || attempt.session != session) {
            reply(failure("语音会话已结束或过期，请重新按住说话"))
            return
        }
        if (!canRecord()) {
            val message = "语音输入已中断，请重新按住说话"
            discard(attempt, message)
            reply(failure(message))
            return
        }
        if (attempt.start != null) {
            val message = "语音输入尚未就绪，请重新按住说话"
            discard(attempt, message)
            reply(failure(message))
            return
        }
        attempt.terminal?.let { result ->
            remove(attempt, cancelEngine = false)
            reply(result)
            return
        }
        if (attempt.stop != null) {
            reply(failure("语音识别正在收尾"))
            return
        }

        attempt.stop = reply
        publishPartial(attempt, "")
        if (attempt.speechEnded) return // The endpointer has already stopped the microphone.
        timeout(attempt, FINISH_TIMEOUT) { finish(attempt, failure(TIMEOUT), cancelEngine = true) }
        try {
            attempt.local?.stop() ?: attempt.recognizer?.stopListening()
        } catch (_: RuntimeException) {
            finish(attempt, failure("无法完成端侧语音识别，请重试"), cancelEngine = true)
        }
    }

    fun cancel(session: String) {
        active?.takeIf { it.session == session }?.let { discard(it, "语音输入已取消") }
    }

    fun cancelAll() {
        active?.let { discard(it, "语音输入已中断，请重新按住说话") }
    }

    private fun prepare(attempt: Attempt) {
        if (pack.installed() != null) {
            timeout(attempt, START_TIMEOUT) { discard(attempt, "启动离线识别超时，请重试") }
            if (!acquireFocus(attempt)) return
            attempt.local = LocalVoice(pack,
                ready = { markReady(attempt) },
                level = { if (active === attempt && canRecord()) onLevel(attempt.session, it) },
                partial = { if (active === attempt && canRecord()) publishPartial(attempt, it) },
                complete = { finish(attempt, it) }
            ).also { it.start() }
            return
        }
        if (Build.VERSION.SDK_INT < 31) return discard(attempt, PACK_REQUIRED)
        // Some ROMs advertise a recognizer but never bind to the service.
        timeout(attempt, SYSTEM_START_TIMEOUT) { discard(attempt, PACK_REQUIRED) }
        try {
            val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
            attempt.recognizer = recognizer
            recognizer.setRecognitionListener(listener(attempt))
            if (Build.VERSION.SDK_INT >= 33) {
                recognizer.checkRecognitionSupport(intent(MANDARIN), context.mainExecutor,
                    object : RecognitionSupportCallback {
                        override fun onSupportResult(support: RecognitionSupport) {
                            if (active !== attempt) return
                            val installed = support.installedOnDeviceLanguages.firstOrNull(::isMandarin)
                            if (installed != null) listen(attempt, recognizer, installed)
                            else discard(attempt, PACK_REQUIRED)
                        }

                        override fun onError(error: Int) {
                            if (active !== attempt) return
                            if (error == SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT) {
                                // Some offline services do not implement the support query.
                                listen(attempt, recognizer, MANDARIN)
                            } else {
                                discard(attempt, recognitionError(error))
                            }
                        }
                    })
            } else {
                listen(attempt, recognizer, MANDARIN)
            }
        } catch (_: UnsupportedOperationException) {
            discard(attempt, PACK_REQUIRED)
        } catch (_: SecurityException) {
            discard(attempt, MIC_DENIED)
        } catch (_: RuntimeException) {
            discard(attempt, PACK_REQUIRED)
        }
    }

    private fun acquireFocus(attempt: Attempt): Boolean {
        if (!canRecord()) {
            discard(attempt, "请返回大世记后重新按住说话")
            return false
        }
        try {
            val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
                .setAudioAttributes(AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build())
                .setOnAudioFocusChangeListener({ change ->
                    if (change < 0 && active === attempt && attempt.focus != null) {
                        // Unlike a normal end-of-speech, an interrupted take cannot be committed.
                        // While the user is holding, neither start nor stop has a pending reply.
                        val holding = attempt.start == null && attempt.stop == null
                        discard(attempt, "麦克风被其他应用中断，请重试")
                        if (holding) onInterrupted(attempt.session)
                    }
                }, main)
                .build()
            if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                discard(attempt, "暂时无法获取音频焦点，请重试")
                return false
            }
            attempt.focus = focus
            return true
        } catch (_: RuntimeException) {
            discard(attempt, "暂时无法获取音频焦点，请重试")
            return false
        }
    }

    private fun listen(attempt: Attempt, recognizer: SpeechRecognizer, language: String) {
        if (!acquireFocus(attempt)) return
        try {
            recognizer.startListening(intent(language))
        } catch (_: SecurityException) {
            discard(attempt, MIC_DENIED)
        } catch (_: RuntimeException) {
            discard(attempt, PACK_REQUIRED)
        }
    }

    private fun markReady(attempt: Attempt) {
        if (active !== attempt) return
        val reply = attempt.start ?: return
        if (!canRecord()) {
            discard(attempt, "请返回大世记后重新按住说话")
            return
        }
        attempt.start = null
        timeout(attempt, RECORDING_TIMEOUT) {
            finish(attempt, failure("语音输入时间过长，请分段重试"), cancelEngine = true)
        }
        reply(Result.success(null))
    }

    private fun listener(attempt: Attempt) = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) = markReady(attempt)

        override fun onEndOfSpeech() {
            if (active !== attempt || attempt.terminal != null || attempt.speechEnded) return
            attempt.speechEnded = true
            releaseFocus(attempt)
            timeout(attempt, FINISH_TIMEOUT) { finish(attempt, failure(TIMEOUT), cancelEngine = true) }
        }

        override fun onResults(results: Bundle?) {
            val text = transcript(results)
            finish(attempt, if (text.isEmpty()) failure("未识别到语音，请重试") else Result.success(text))
        }

        override fun onError(error: Int) = finish(attempt, failure(recognitionError(error)))
        override fun onBeginningOfSpeech() = Unit
        override fun onRmsChanged(rmsdB: Float) {
            if (active !== attempt || attempt.start != null || attempt.stop != null ||
                attempt.speechEnded || attempt.terminal != null || attempt.focus == null || !rmsdB.isFinite()
            ) return
            val now = SystemClock.elapsedRealtime()
            if (attempt.lastLevelAt?.let { now - it < LEVEL_INTERVAL } == true || !canRecord() ||
                context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
            ) return
            attempt.lastLevelAt = now
            // Recognizer RMS values are service-relative; map a speech-sized range for display.
            val level = ((rmsdB.toDouble() + 2.0) / 14.0).coerceIn(0.0, 1.0)
            onLevel(attempt.session, level)
        }
        override fun onBufferReceived(buffer: ByteArray?) = Unit
        override fun onPartialResults(partialResults: Bundle?) {
            if (active !== attempt || attempt.start != null || attempt.stop != null ||
                attempt.terminal != null || !canRecord() ||
                context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
            ) return
            publishPartial(attempt, transcript(partialResults))
        }
        override fun onEvent(eventType: Int, params: Bundle?) = Unit
    }

    private fun transcript(results: Bundle?): String =
        results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()

    private fun publishPartial(attempt: Attempt, text: String) {
        if (attempt.partial == text) return
        attempt.partial = text
        onPartial(attempt.session, text)
    }

    private fun finish(attempt: Attempt, result: Result<String?>, cancelEngine: Boolean = false) {
        if (active !== attempt || attempt.terminal != null) return
        val start = attempt.start
        val stop = attempt.stop
        when {
            start != null -> {
                remove(attempt, cancelEngine)
                start(if (result.isFailure) result else failure("语音输入已提前结束，请重试"))
            }
            stop != null -> {
                remove(attempt, cancelEngine)
                stop(result)
            }
            else -> {
                // The recognizer can finish before the press ends. Keep the reply until release.
                attempt.terminal = result
                if (result.isFailure) publishPartial(attempt, "")
                releaseEngine(attempt, cancelEngine)
                timeout(attempt, RESULT_TIMEOUT) { remove(attempt, cancelEngine = false) }
            }
        }
    }

    private fun discard(attempt: Attempt, message: String) {
        val start = attempt.start
        val stop = attempt.stop
        remove(attempt, cancelEngine = true)
        start?.invoke(failure(message))
        stop?.invoke(failure(message))
    }

    private fun remove(attempt: Attempt, cancelEngine: Boolean) {
        active = null
        attempt.timeout?.let(main::removeCallbacks)
        attempt.timeout = null
        publishPartial(attempt, "")
        releaseEngine(attempt, cancelEngine)
    }

    private fun releaseEngine(attempt: Attempt, cancel: Boolean) {
        attempt.local?.cancel()
        attempt.local = null
        val recognizer = attempt.recognizer
        attempt.recognizer = null
        if (cancel) runCatching { recognizer?.cancel() }
        runCatching { recognizer?.destroy() }
        releaseFocus(attempt)
    }

    private fun releaseFocus(attempt: Attempt) {
        val focus = attempt.focus ?: return
        attempt.focus = null
        runCatching { audio.abandonAudioFocusRequest(focus) }
    }

    private fun timeout(attempt: Attempt, delay: Long, action: () -> Unit) {
        attempt.timeout?.let(main::removeCallbacks)
        val work = Runnable { if (active === attempt) action() }
        attempt.timeout = work
        main.postDelayed(work, delay)
    }

    private fun intent(language: String) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
        .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
        .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)

    private fun isMandarin(tag: String): Boolean {
        val locale = Locale.forLanguageTag(tag)
        return locale.language in setOf("zh", "cmn") && locale.script in setOf("", "Hans") &&
            (locale.country == "CN" || (locale.country.isEmpty() && locale.script == "Hans"))
    }

    private fun recognitionError(error: Int) = when (error) {
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE,
        SpeechRecognizer.ERROR_SERVER_DISCONNECTED, SpeechRecognizer.ERROR_SERVER,
        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT,
        SpeechRecognizer.ERROR_CLIENT -> PACK_REQUIRED
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> MIC_DENIED
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "未在时限内检测到语音，请重试"
        SpeechRecognizer.ERROR_NO_MATCH -> "未识别到语音，请重试"
        SpeechRecognizer.ERROR_AUDIO, SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "麦克风暂不可用，请重试"
        else -> "端侧语音识别暂不可用，请重试"
    }

    private fun failure(message: String): Result<String?> = Result.failure(BridgeFailure(message))

    private companion object {
        const val MANDARIN = "zh-CN"
        const val MIC_DENIED = "麦克风权限未获授权，请在系统设置中允许大世记使用麦克风"
        const val TIMEOUT = "端侧语音识别超时，请重试"
        const val PERMISSION_TIMEOUT = 60_000L
        const val START_TIMEOUT = 10_000L
        const val SYSTEM_START_TIMEOUT = 3_500L
        const val RECORDING_TIMEOUT = 45_000L
        const val FINISH_TIMEOUT = 7_000L
        const val RESULT_TIMEOUT = 60_000L
        const val LEVEL_INTERVAL = 80L
    }
}
