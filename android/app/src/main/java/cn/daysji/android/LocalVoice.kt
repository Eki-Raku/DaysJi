package cn.daysji.android

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineRecognizer
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import java.io.File
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Executors
import kotlin.concurrent.thread
import kotlin.math.sqrt

internal const val PACK_REQUIRED = "VOICE_PACK_REQUIRED"
private const val RATE = 16000
private const val FRAME = RATE / 10

/** CPU-only streaming. Called on a worker, including model load and native teardown. */
internal class VoiceDecoder(folder: File) : AutoCloseable {
    private val engine = OnlineRecognizer(
        config = OnlineRecognizerConfig(
            featConfig = FeatureConfig(sampleRate = RATE, featureDim = 80),
            modelConfig = OnlineModelConfig(
                transducer = OnlineTransducerModelConfig(
                    encoder = folder.resolve("encoder.onnx").path,
                    decoder = folder.resolve("decoder.onnx").path,
                    joiner = folder.resolve("joiner.onnx").path
                ),
                tokens = folder.resolve("tokens.txt").path, numThreads = 2, provider = "cpu"
            ),
            enableEndpoint = false, decodingMethod = "greedy_search"
        )
    )
    private val stream = engine.createStream()

    fun accept(samples: FloatArray, final: Boolean = false): String {
        stream.acceptWaveform(samples, RATE)
        if (final) stream.inputFinished()
        while (engine.isReady(stream)) engine.decode(stream)
        return engine.getResult(stream).text.trim()
    }

    // Flush the model's right context once, after the last captured frame.
    fun finish(): String = accept(FloatArray(RATE / 2), final = true)

    override fun close() {
        stream.release()
        engine.release()
    }
}

/** One push-to-talk session. Never writes PCM to storage or forwards it to the network. */
internal class LocalVoice(
    private val pack: VoicePack,
    private val ready: () -> Unit,
    private val level: (Double) -> Unit,
    private val partial: (String) -> Unit,
    private val complete: (Result<String?>) -> Unit
) {
    private val main = Handler(Looper.getMainLooper())
    // Keep capture independent of cold start and decoding. Bound the backlog on slow phones.
    private val frames = ArrayBlockingQueue<FloatArray>(60)
    @Volatile private var stopped = false
    @Volatile private var cancelled = false

    fun start() {
        worker.execute {
            if (cancelled) return@execute
            try {
                val folder = pack.installed()
                if (folder == null || !pack.verifyInstalled()) {
                    if (!cancelled) {
                        pack.invalidate()
                        fail(PACK_REQUIRED)
                    }
                    return@execute
                }
                if (cancelled) return@execute
                thread(name = "DaysJi-Microphone") { capture() }
                VoiceDecoder(folder).use { decoder ->
                    var previous = ""
                    while (!cancelled) {
                        val frame = frames.take()
                        if (cancelled) return@use
                        if (frame.isEmpty()) break
                        val text = decoder.accept(frame)
                        if (text != previous && !stopped) {
                            previous = text
                            main.post { if (!cancelled && !stopped) partial(text) }
                        }
                    }
                    if (cancelled) return@use
                    val result = decoder.finish()
                    if (result.isBlank()) fail("未识别到语音，请重试")
                    else main.post { if (!cancelled) complete(Result.success(result)) }
                }
            } catch (_: LinkageError) {
                fail("当前系统无法加载离线识别引擎")
            } catch (_: Exception) {
                fail("离线识别未完成，请重试")
            }
        }
    }

    fun stop() { stopped = true }

    fun cancel() {
        cancelled = true
        stopped = true
        frames.clear()
        frames.offer(END)
    }

    private fun fail(message: String) {
        cancel()
        main.post { complete(Result.failure(BridgeFailure(message))) }
    }

    @SuppressLint("MissingPermission") // Voice owns the foreground and RECORD_AUDIO checks.
    private fun capture() {
        var record: AudioRecord? = null
        try {
            if (stopped) return
            val mono = AudioFormat.CHANNEL_IN_MONO
            val pcm = AudioFormat.ENCODING_PCM_16BIT
            val buffer = AudioRecord.getMinBufferSize(RATE, mono, pcm)
            check(buffer > 0)
            record = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, mono, pcm,
                maxOf(buffer * 2, FRAME * 4))
            if (stopped) return
            record.startRecording()
            check(record.recordingState == AudioRecord.RECORDSTATE_RECORDING)
            main.post { if (!stopped) ready() }
            val data = ShortArray(FRAME)
            while (!stopped) {
                val count = record.read(data, 0, data.size)
                if (cancelled) return
                check(count > 0)
                var power = 0.0
                val frame = FloatArray(count) { i ->
                    val sample = data[i] / 32768f
                    power += sample * sample
                    sample
                }
                if (!frames.offer(frame)) return fail("识别速度较慢，请分段录入")
                val rms = (sqrt(power / count) * 8).coerceIn(0.0, 1.0)
                main.post { if (!stopped) level(rms) }
            }
            if (!cancelled && !frames.offer(END)) fail("识别速度较慢，请分段录入")
        } catch (_: SecurityException) {
            fail("麦克风权限未获授权，请在系统设置中允许大世记使用麦克风")
        } catch (_: RuntimeException) {
            if (!cancelled) fail("麦克风暂不可用，请重试")
        } finally {
            record?.release()
        }
    }

    private companion object {
        val END = FloatArray(0)
        val worker = Executors.newSingleThreadExecutor()
    }
}
