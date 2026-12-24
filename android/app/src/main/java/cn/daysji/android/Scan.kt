package cn.daysji.android

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.util.Base64
import androidx.core.content.FileProvider
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt

internal class Scan(private val context: Context) {
    data class Capture(val file: File, val uri: Uri) {
        fun delete(context: Context) {
            try {
                context.revokeUriPermission(uri, CAMERA_GRANT)
            } finally {
                file.delete()
            }
        }
    }

    private val directory = File(context.cacheDir, "captures")

    fun removeOrphans() {
        if (orphansRemoved.compareAndSet(false, true)) {
            directory.listFiles()?.filter { it.name.startsWith("capture-") }?.forEach { it.delete() }
        }
    }

    fun newCapture(): Capture {
        check(directory.isDirectory || directory.mkdirs())
        val file = File.createTempFile("capture-", ".jpg", directory)
        return try {
            Capture(file, FileProvider.getUriForFile(context, "${context.packageName}.capture", file))
        } catch (error: Exception) {
            file.delete()
            throw error
        }
    }

    fun camera(capture: Capture): Intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
        putExtra(MediaStore.EXTRA_OUTPUT, capture.uri)
        clipData = ClipData.newRawUri("大世记", capture.uri)
        addFlags(CAMERA_GRANT or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
    }

    fun photos(): Intent {
        val action = if (Build.VERSION.SDK_INT >= 33) MediaStore.ACTION_PICK_IMAGES else Intent.ACTION_OPEN_DOCUMENT
        return photoIntent(action)
    }

    fun localDocuments(): Intent = photoIntent(Intent.ACTION_OPEN_DOCUMENT)

    private fun photoIntent(action: String): Intent = Intent(action).apply {
        type = "image/*"
        putExtra(Intent.EXTRA_LOCAL_ONLY, true)
        if (action == Intent.ACTION_OPEN_DOCUMENT) addCategory(Intent.CATEGORY_OPENABLE)
        addFlags(Intent.FLAG_ACTIVITY_NO_USER_ACTION)
    }

    fun read(uri: Uri, capture: Capture?, imageOnly: Boolean): JSONObject {
        val image = try {
            decode(ImageDecoder.createSource(context.contentResolver, uri))
        } finally {
            capture?.delete(context)
        }
        return recognize(image, imageOnly)
    }

    fun recognize(dataURL: String): JSONObject {
        val comma = dataURL.indexOf(',')
        if (comma < 0 || dataURL.length > MAX_DATA_URL || dataURL.substring(0, comma) !in FORMATS) {
            throw BridgeFailure("图像格式或大小无效")
        }
        val bytes = Base64.decode(dataURL.substring(comma + 1), Base64.DEFAULT)
        return recognize(decode(ImageDecoder.createSource(ByteBuffer.wrap(bytes))))
    }

    private fun decode(source: ImageDecoder.Source): Bitmap =
        ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            // ImageDecoder reads the source orientation, including mirrored EXIF variants.
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val longest = maxOf(info.size.width, info.size.height)
            if (longest > MAX_EDGE) {
                val ratio = MAX_EDGE.toDouble() / longest
                decoder.setTargetSize(
                    (info.size.width * ratio).roundToInt().coerceAtLeast(1),
                    (info.size.height * ratio).roundToInt().coerceAtLeast(1)
                )
            }
        }

    private fun recognize(image: Bitmap, imageOnly: Boolean = false): JSONObject {
        try {
            val compressed = ByteArrayOutputStream().use { output ->
                check(image.compress(Bitmap.CompressFormat.JPEG, 85, output))
                Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
            }
            val result = JSONObject().put("image", "data:image/jpeg;base64,$compressed")
            if (imageOnly) return result.put("lines", JSONArray()).put("boxes", JSONArray())

            val recognizer = TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
            val lines = try {
                val text = Tasks.await(recognizer.process(InputImage.fromBitmap(image, 0)))
                text.textBlocks.flatMap { it.lines }
            } finally {
                recognizer.close()
            }
            result.put("lines", JSONArray(lines.map { it.text }))
            val boxes = lines.mapNotNull { line ->
                val box = line.boundingBox ?: return@mapNotNull null
                val x = box.left.coerceIn(0, image.width)
                val y = box.top.coerceIn(0, image.height)
                JSONObject()
                    .put("x", x.toDouble() / image.width)
                    .put("y", y.toDouble() / image.height)
                    .put("width", (box.right.coerceIn(x, image.width) - x).toDouble() / image.width)
                    .put("height", (box.bottom.coerceIn(y, image.height) - y).toDouble() / image.height)
            }
            if (boxes.size == lines.size) result.put("boxes", JSONArray(boxes))
            return result
        } finally {
            image.recycle()
        }
    }

    companion object {
        val worker = Executors.newSingleThreadExecutor()
        private val orphansRemoved = AtomicBoolean()
        private const val MAX_EDGE = 1800
        private const val MAX_DATA_URL = 16 * 1024 * 1024
        private val FORMATS = setOf("data:image/jpeg;base64", "data:image/png;base64", "data:image/webp;base64")
        private const val CAMERA_GRANT = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    }
}
