package cn.daysji.android

import android.content.Context

/** Immutable model revision and digest for each uncompressed INT8 asset. */
internal object VoiceModels {
    private const val version = "25585345e5c2d0e243996d99162b453905d3738d"
    private const val base = "https://huggingface.co/pkufool/icefall-asr-zipformer-streaming-wenetspeech-20230615/resolve/$version/"
    private val files = listOf(
        VoiceAsset("tokens.txt", base + "data/lang_char/tokens.txt", 48697L,
            "8b294db9045d6e5f94647f4c1eec1af4da143a75053c399611444b378ff966ac"),
        VoiceAsset("decoder.onnx", base + "exp/decoder-epoch-12-avg-4-chunk-16-left-128.int8.onnx", 3118429L,
            "bcf8ab930217be31121a15d3cad302c25e0d7f580aeb27f85e21840d705cbeab"),
        VoiceAsset("joiner.onnx", base + "exp/joiner-epoch-12-avg-4-chunk-16-left-128.int8.onnx", 2858432L,
            "e83d53ba61442128c165d001946ffebdb4580aa14d280e58899f006046f5593d"),
        VoiceAsset("encoder.onnx", base + "exp/encoder-epoch-12-avg-4-chunk-16-left-128.int8.onnx", 71083163L,
            "e56efb02f33c6b050dacace54d262ffe40487fc18b4e8139a5c5a52baa12d8a9")
    )

    private var instance: VoicePack? = null

    @Synchronized
    fun pack(context: Context): VoicePack = instance ?: VoicePack(
        context.noBackupFilesDir.resolve("voice/$version"), files
    ).also { instance = it }
}
