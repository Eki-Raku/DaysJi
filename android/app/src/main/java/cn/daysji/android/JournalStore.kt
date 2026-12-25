package cn.daysji.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption
import java.security.KeyStore
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class JournalStore(context: Context) {
    private val file = File(context.noBackupFilesDir, "journal.v1")
    private val temporary = File(file.parentFile, "journal.v1.tmp")

    // Authentication gates visibility. Storage uses the same device-only key
    // as ordinary records and survives removal of the screen lock.
    fun load(): String? {
        val body = read() ?: return null
        val ordinary = body.get("ordinary") as String
        if (body.has("wrapped") || body.has("vault")) {
            val store = androidKeyStore()
            if (store.containsAlias(OLD_ALIAS)) store.deleteEntry(OLD_ALIAS)
            body.remove("wrapped")
            body.remove("vault")
            write(body, false) { install -> install() }
        }
        return ordinary
    }

    fun loadVault(session: VaultSession, generation: Long): String? {
        session.requireOpen(generation)
        val body = read()
        val value = if (body != null && body.has("localVault")) body.getString("localVault") else null
        session.requireOpen(generation)
        return value
    }

    fun save(ordinary: String, vault: String?, session: VaultSession, generation: Long) {
        val previous = read()
        val body = (previous ?: JSONObject()).put("ordinary", ordinary)
        if (vault != null) {
            session.requireOpen(generation)
            body.put("localVault", vault)
        }
        write(body, previous == null) { install ->
            if (vault == null) install() else session.commit(generation, install)
        }
    }

    private fun write(body: JSONObject, create: Boolean, commit: (() -> Unit) -> Unit) {
        val encrypted = sealText(encrypting(ordinaryKey(create), STORE_AAD), body.toString())
        try {
            FileOutputStream(temporary).use { output ->
                output.write(encrypted)
                output.fd.sync()
            }
            commit {
                Files.move(temporary.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING)
            }
        } finally {
            temporary.delete()
        }
    }

    private fun read(): JSONObject? {
        val encoded = try {
            Files.readAllBytes(file.toPath())
        } catch (_: NoSuchFileException) {
            return null
        }
        return JSONObject(readText(open(decrypting(ordinaryKey(false), STORE_AAD, encoded), encoded)))
    }

    private fun androidKeyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun ordinaryKey(create: Boolean): SecretKey {
        androidKeyStore().getKey(ORDINARY_ALIAS, null)?.let { return it as SecretKey }
        check(create) { "Missing Android Keystore key" }
        val builder = KeyGenParameterSpec.Builder(ORDINARY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        return KeyGenerator.getInstance("AES", "AndroidKeyStore").apply { init(builder.build()) }.generateKey()
    }

    private fun encrypting(key: SecretKey, aad: ByteArray?): Cipher =
        Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(Cipher.ENCRYPT_MODE, key)
            if (aad != null) updateAAD(aad)
        }

    private fun decrypting(key: SecretKey, aad: ByteArray?, encoded: ByteArray): Cipher {
        require(encoded.size >= IV_BYTES + TAG_BYTES)
        return Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BYTES * 8, encoded, 0, IV_BYTES))
            if (aad != null) updateAAD(aad)
        }
    }

    private fun seal(cipher: Cipher, plaintext: ByteArray): ByteArray {
        require(cipher.iv.size == IV_BYTES)
        return cipher.iv + cipher.doFinal(plaintext)
    }

    private fun open(cipher: Cipher, encoded: ByteArray): ByteArray =
        cipher.doFinal(encoded, IV_BYTES, encoded.size - IV_BYTES)

    private fun sealText(cipher: Cipher, text: String): ByteArray {
        val bytes = text.toByteArray(Charsets.UTF_8)
        return try {
            seal(cipher, bytes)
        } finally {
            bytes.fill(0)
        }
    }

    private fun readText(plaintext: ByteArray): String = try {
        plaintext.toString(Charsets.UTF_8)
    } finally {
        plaintext.fill(0)
    }

    companion object {
        val worker = Executors.newSingleThreadExecutor()
        private const val ORDINARY_ALIAS = "cn.daysji.android.journal.v1"
        private const val OLD_ALIAS = "cn.daysji.android.vault-wrap.v1"
        private const val IV_BYTES = 12
        private const val TAG_BYTES = 16
        private val STORE_AAD = "DaysJi journal v1".toByteArray()
    }
}
