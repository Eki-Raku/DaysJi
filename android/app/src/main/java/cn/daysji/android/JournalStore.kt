package cn.daysji.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption
import java.security.KeyStore
import java.security.SecureRandom
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

internal class JournalStore(context: Context) {
    private val file = File(context.noBackupFilesDir, "journal.v1")
    private val temporary = File(file.parentFile, "journal.v1.tmp")

    private data class Vault(val wrapped: ByteArray, val sealed: ByteArray)
    private data class Snapshot(val ordinary: String, val vault: Vault?)

    class UnlockOperation internal constructor(
        val cipher: Cipher,
        internal val wrapped: ByteArray?,
        internal val sealed: ByteArray?
    )

    data class Unlocked(val vault: String?, val key: VaultKey)

    fun load(): String? = read()?.ordinary

    fun loadVault(session: VaultSession, generation: Long): String? {
        val vault = read()?.vault ?: return null
        val material = session.borrow(generation)
        try {
            return decryptVault(material.bytes, vault.sealed)
        } finally {
            material.bytes.fill(0)
        }
    }

    fun prepareUnlock(): UnlockOperation {
        val vault = read()?.vault
        val wrappingKey = key(VAULT_ALIAS, authenticated = true, create = vault == null)
        val cipher = if (vault == null) {
            encrypting(wrappingKey, null)
        } else {
            decrypting(wrappingKey, null, vault.wrapped)
        }
        return UnlockOperation(cipher, vault?.wrapped, vault?.sealed)
    }

    fun completeUnlock(operation: UnlockOperation, authenticated: Cipher): Unlocked {
        authenticated.updateAAD(WRAP_AAD)
        val existing = operation.wrapped
        if (existing == null) {
            val raw = ByteArray(32).also(SecureRandom()::nextBytes)
            try {
                return Unlocked(null, VaultKey(raw, seal(authenticated, raw)))
            } catch (error: Exception) {
                raw.fill(0)
                throw error
            }
        }
        val raw = open(authenticated, existing)
        try {
            require(raw.size == 32)
            return Unlocked(decryptVault(raw, checkNotNull(operation.sealed)), VaultKey(raw, existing))
        } catch (error: Exception) {
            raw.fill(0)
            throw error
        }
    }

    fun save(ordinary: String, vault: String?, session: VaultSession, generation: Long) {
        val previous = read()
        val privatePartition = if (vault == null) {
            previous?.vault
        } else {
            val material = session.borrow(generation)
            try {
                val cipher = encrypting(SecretKeySpec(material.bytes, "AES"), VAULT_AAD)
                Vault(material.wrapped, sealText(cipher, vault))
            } finally {
                material.bytes.fill(0)
            }
        }
        val body = JSONObject().put("ordinary", ordinary)
        if (privatePartition != null) {
            body.put("wrapped", Base64.encodeToString(privatePartition.wrapped, Base64.NO_WRAP))
            body.put("vault", Base64.encodeToString(privatePartition.sealed, Base64.NO_WRAP))
        }
        val ordinaryKey = key(ORDINARY_ALIAS, authenticated = false, create = previous == null)
        val encrypted = sealText(encrypting(ordinaryKey, STORE_AAD), body.toString())
        try {
            FileOutputStream(temporary).use { output ->
                output.write(encrypted)
                output.fd.sync()
            }
            val install = {
                Files.move(temporary.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING)
                Unit
            }
            if (vault == null) install() else session.commit(generation, install)
        } finally {
            temporary.delete()
        }
    }

    private fun decryptVault(raw: ByteArray, sealed: ByteArray): String =
        readText(open(decrypting(SecretKeySpec(raw, "AES"), VAULT_AAD, sealed), sealed))

    private fun read(): Snapshot? {
        val encoded = try {
            Files.readAllBytes(file.toPath())
        } catch (_: NoSuchFileException) {
            return null
        }
        val ordinaryKey = key(ORDINARY_ALIAS, authenticated = false, create = false)
        val body = JSONObject(readText(open(decrypting(ordinaryKey, STORE_AAD, encoded), encoded)))
        val ordinary = body.get("ordinary") as String
        val vault = if (body.has("wrapped") || body.has("vault")) {
            val wrapped = Base64.decode(body.get("wrapped") as String, Base64.NO_WRAP)
            val sealed = Base64.decode(body.get("vault") as String, Base64.NO_WRAP)
            require(wrapped.size == IV_BYTES + TAG_BYTES + 32 && sealed.size >= IV_BYTES + TAG_BYTES)
            Vault(wrapped, sealed)
        } else {
            null
        }
        return Snapshot(ordinary, vault)
    }

    private fun key(alias: String, authenticated: Boolean, create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        store.getKey(alias, null)?.let { return it as SecretKey }
        check(create) { "Missing Android Keystore key" }
        val builder = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        if (authenticated) {
            builder.setUserAuthenticationRequired(true)
                .setUserAuthenticationParameters(
                    0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL
                )
        }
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
        private const val VAULT_ALIAS = "cn.daysji.android.vault-wrap.v1"
        private const val IV_BYTES = 12
        private const val TAG_BYTES = 16
        private val STORE_AAD = "DaysJi journal v1".toByteArray()
        private val WRAP_AAD = "DaysJi vault key v1".toByteArray()
        private val VAULT_AAD = "DaysJi vault contents v1".toByteArray()
    }
}
