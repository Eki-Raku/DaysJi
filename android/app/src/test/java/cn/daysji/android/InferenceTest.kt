package cn.daysji.android

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class InferenceTest {
    @Test
    fun usesTheFlattenedPngAsImageInput() {
        val png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk" +
            "+A8AAQUBAScY42YAAAAASUVORK5CYII="
        val photo = JSONObject().put("kind", "image").put("content", png)
            .put("provider", "example.test").put("confirmed", true)

        val parts = Inference.photoContent(photo) as JSONArray
        assertEquals(2, parts.length())
        assertEquals("text", parts.getJSONObject(0).getString("type"))
        assertEquals("image_url", parts.getJSONObject(1).getString("type"))
        assertEquals(png, parts.getJSONObject(1).getJSONObject("image_url").getString("url"))

        for (invalid in listOf(png.replace("image/png", "image/jpeg"), "data:image/png;base64,SGVsbG8=")) {
            assertThrows(BridgeFailure::class.java) {
                Inference.photoContent(photo.put("content", invalid))
            }
        }
        assertEquals("未买相纸", Inference.photoContent(photo.put("kind", "text").put("content", "未买相纸")))
    }

    @Test
    fun rejectsAnExplicitlyTruncatedImageReplyEvenWithValidJsonContent() {
        val output = """{"items":[{"text":"未买相纸","date":"","tags":[]}]}"""
        val choice = JSONObject().put("finish_reason", "length")
            .put("message", JSONObject().put("content", output))
        val response = JSONObject().put("choices", JSONArray().put(choice))

        val failure = assertThrows(BridgeFailure::class.java) {
            Inference.completionOutput(response, image = true)
        }
        assertTrue(failure.message.orEmpty().contains("截断"))
        assertEquals(output, Inference.completionOutput(response, image = false))
        choice.put("finish_reason", "stop")
        assertEquals(output, Inference.completionOutput(response, image = true))
        choice.remove("finish_reason")
        assertEquals(output, Inference.completionOutput(response, image = true))
    }
}
