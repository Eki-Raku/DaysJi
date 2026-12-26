package cn.daysji.android

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import javax.crypto.Cipher
import javax.crypto.KeyGenerator

class JournalStoreTest {
    @get:Rule val folder = TemporaryFolder()
    private val secret = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private var discarded = false
    private val keys = object : JournalKeys {
        override fun ordinary(create: Boolean) = secret
        override fun removeLegacy() { discarded = true }
    }
    private val file get() = File(folder.root, "journal.v1")
    private fun open() = JournalStore(file, keys)
    private val session = VaultSession()
    private fun fixture() {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secret)
        cipher.updateAAD("DaysJi journal v1".toByteArray())
        val body = JSONObject().put("ordinary", "old").put("localVault", "other")
            .put("wrapped", "legacy").put("vault", "legacy")
        file.writeBytes(cipher.iv + cipher.doFinal(body.toString().toByteArray()))
    }
    private fun request(version: String, vararg parts: Any) = JSONObject()
        .put("revision", version).put("ordinary", "{}").put("parts", JSONArray(parts.toList()))

    @Test fun upgradeRetainExplicitDiscardAndReconstructLatestV1() {
        fixture()
        val original = file.readBytes()
        assertTrue(open().loadBook().getBoolean("legacy"))
        assertEquals("old", open().load())
        assertArrayEquals(original, file.readBytes())
        val one = open().save(request("", "before", "same"), session, 0).getString("revision")
        val files = File(folder.root, "journal.blocks")
        val first = files.listFiles()!!.toSet()
        val two = open().save(request(one, "after", 1), session, 0).getString("revision")
        assertEquals(1, first.intersect(files.listFiles()!!.toSet()).size)
        assertTrue(files.listFiles()!!.all { !it.readText().contains("after") })
        assertEquals("""["after","same"]""", open().loadBook().getJSONArray("parts").toString())
        assertTrue(open().loadBook().getBoolean("legacy"))
        assertFalse(discarded)
        assertThrows(IllegalStateException::class.java) { open().discardLegacy(one) }
        open().discardLegacy(two)
        assertTrue(discarded)
        assertFalse(open().loadBook().getBoolean("legacy"))
        session.activate(0)
        assertEquals("other", open().loadVault(session, 0).getString("vault"))
        val current = open().loadBook().getString("revision")
        val back = request(current).put("ordinary", "aftersame").put("vault", "other").put("rollback", true)
        open().save(back, session, 0)
        assertEquals("aftersame", open().load())
        assertFalse(open().loadBook().has("parts"))
        assertEquals(0, files.listFiles()!!.size)
    }

    @Test fun interruptionStaleWriterAndLockedVaultNeverPublishHalfABook() {
        fixture()
        val original = file.readBytes()
        val request = request("", "public").put("vault", "{}").put("privateParts", JSONArray(listOf("private")))
        assertThrows(BridgeFailure::class.java) { open().save(request, session, 0) }
        assertArrayEquals(original, file.readBytes())
        session.activate(0)
        val blocked = File(folder.root, "journal.v1.tmp")
        blocked.mkdir()
        assertThrows(java.io.IOException::class.java) { open().save(request, session, 0) }
        assertArrayEquals(original, file.readBytes())
        open().save(request, session, 0)
        assertThrows(IllegalStateException::class.java) { open().save(request, session, 0) }
        assertEquals("public", open().loadBook().getJSONArray("parts").getString(0))
        assertEquals("private", open().loadVault(session, 0).getJSONArray("parts").getString(0))
        session.lock()
        assertThrows(BridgeFailure::class.java) { open().loadVault(session, 0) }
        val files = File(folder.root, "journal.blocks").listFiles()!!
        assertEquals(2, files.size)
        files.forEach { it.writeText("damaged") }
        assertThrows(Exception::class.java) { open().loadBook() }
    }
}
