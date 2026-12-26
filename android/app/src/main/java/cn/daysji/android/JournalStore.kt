package cn.daysji.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import org.json.JSONArray
import java.util.UUID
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

internal class JournalStore(
    private val file: File,
    private val keys: JournalKeys = DeviceJournalKeys,
) {
    constructor(context: Context) : this(File(context.noBackupFilesDir, "journal.v1"))
    private val temporary = File(file.parentFile, "journal.v1.tmp")
    private val blocks = File(file.parentFile, "journal.blocks")

    // Alarm delivery needs the preferences and session only.
    fun load(): String? = read()?.getString("ordinary")

    private fun legacy(body: JSONObject) = body.has("wrapped") || body.has("vault")

    fun loadBook(): JSONObject {
        val current = read()
        val body = current ?: JSONObject()
        return JSONObject().put("ordinary", current?.getString("ordinary") ?: JSONObject.NULL)
            .put("storage", 2).put("revision", body.optString("revision", ""))
            .put("legacy", legacy(body)).put("parts", readBlocks(body, "parts"))
    }

    fun discardLegacy(revision: String) {
        val body = checkNotNull(read())
        check(legacy(body) && body.optString("revision", "") == revision)
        keys.removeLegacy()
        body.remove("wrapped")
        body.remove("vault")
        body.put("revision", UUID.randomUUID().toString())
        write(body, false) { install -> install() }
    }

    fun loadVault(session: VaultSession, generation: Long): JSONObject {
        session.requireOpen(generation)
        val body = read() ?: JSONObject()
        val result = JSONObject().put("vault", body.opt("localVault") ?: JSONObject.NULL)
            .put("parts", readBlocks(body, "privateParts"))
        session.requireOpen(generation)
        return result
    }

    private fun blockAAD(scope: String, id: String) = "DaysJi v2 $scope $id".toByteArray()

    private fun readBlocks(body: JSONObject, scope: String): JSONArray? {
        if (!body.has(scope)) return null
        val ids = body.getJSONArray(scope)
        require(ids.length() > 0)
        val key = keys.ordinary(false)
        return JSONArray().apply {
            for (i in 0 until ids.length()) {
                val id = UUID.fromString(ids.getString(i)).toString()
                val bytes = Files.readAllBytes(File(blocks, id).toPath())
                put(readText(open(decrypting(key, blockAAD(scope, id), bytes), bytes)))
            }
        }
    }

    // Publish fresh immutable blocks before replacing the authenticated
    // manifest. Losing the process before the rename leaves v1/v2 readable.
    private fun stage(body: JSONObject, scope: String, parts: JSONArray, key: SecretKey) {
        require(parts.length() > 0)
        val prior = body.optJSONArray(scope)
        val ids = JSONArray()
        for (i in 0 until parts.length()) {
            when (val part = parts.get(i)) {
                is Int -> ids.put(checkNotNull(prior).getString(part))
                is String -> {
                    require(part.isNotEmpty())
                    val id = UUID.randomUUID().toString()
                    val bytes = sealText(encrypting(key, blockAAD(scope, id)), part)
                    FileOutputStream(File(blocks, id)).use {
                        it.write(bytes)
                        it.fd.sync()
                    }
                    ids.put(id)
                }
                else -> error("Invalid block")
            }
        }
        body.put(scope, ids)
    }

    private fun prune(body: JSONObject) {
        val keep = mutableSetOf<String>()
        for (scope in listOf("parts", "privateParts")) {
            val ids = body.optJSONArray(scope) ?: continue
            for (i in 0 until ids.length()) keep.add(ids.getString(i))
        }
        blocks.listFiles()?.forEach {
            if (it.name !in keep && runCatching { UUID.fromString(it.name) }.isSuccess) it.delete()
        }
    }

    fun save(args: JSONObject, session: VaultSession, generation: Long): JSONObject {
        val previous = read()
        val body = previous ?: JSONObject()
        check(body.optString("revision", "") == args.getString("revision")) {
            "Record revision changed"
        }
        val vault = args.has("vault")
        val rollback = args.optBoolean("rollback")
        if (vault || rollback) session.requireOpen(generation)
        if (rollback) {
            require(!legacy(body) && (!body.has("localVault") || vault))
            body.remove("parts")
            body.remove("privateParts")
        } else {
            val key = keys.ordinary(previous == null)
            check(blocks.isDirectory || blocks.mkdir())
            stage(body, "parts", args.getJSONArray("parts"), key)
            if (vault) stage(body, "privateParts", args.getJSONArray("privateParts"), key)
        }
        val revision = UUID.randomUUID().toString()
        body.put("revision", revision).put("ordinary", args.getString("ordinary"))
        if (vault) body.put("localVault", args.getString("vault"))
        write(body, false) { install ->
            if (vault || rollback) session.commit(generation, install) else install()
        }
        // Failure to collect orphans must never report a committed write as failed.
        runCatching { prune(body) }
        return JSONObject().put("revision", revision)
    }

    private fun write(body: JSONObject, create: Boolean, commit: (() -> Unit) -> Unit) {
        val encrypted = sealText(encrypting(keys.ordinary(create), STORE_AAD), body.toString())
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
        return JSONObject(readText(open(decrypting(keys.ordinary(false), STORE_AAD, encoded), encoded)))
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
        private const val IV_BYTES = 12
        private const val TAG_BYTES = 16
        private val STORE_AAD = "DaysJi journal v1".toByteArray()
    }
}

internal interface JournalKeys {
    fun ordinary(create: Boolean): SecretKey
    fun removeLegacy()
}

private object DeviceJournalKeys : JournalKeys {
    private const val ORDINARY_ALIAS = "cn.daysji.android.journal.v1"
    private const val OLD_ALIAS = "cn.daysji.android.vault-wrap.v1"
    private fun androidKeyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    override fun ordinary(create: Boolean): SecretKey {
        androidKeyStore().getKey(ORDINARY_ALIAS, null)?.let { return it as SecretKey }
        check(create) { "Missing Android Keystore key" }
        val builder = KeyGenParameterSpec.Builder(ORDINARY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        return KeyGenerator.getInstance("AES", "AndroidKeyStore").apply { init(builder.build()) }.generateKey()
    }

    override fun removeLegacy() {
        val store = androidKeyStore()
        if (store.containsAlias(OLD_ALIAS)) store.deleteEntry(OLD_ALIAS)
    }
}
