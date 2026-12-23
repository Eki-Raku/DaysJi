package cn.daysji.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class VaultSessionTest {
    @Test
    fun lockWipesKeyAndRejectsQueuedPrivateWrite() {
        val session = VaultSession()
        val generation = session.generation()
        val raw = byteArrayOf(1, 2, 3)
        assertTrue(session.activate(generation, VaultKey(raw, byteArrayOf(4))))
        session.lock()
        assertArrayEquals(ByteArray(3), raw)
        assertFalse(session.isOpen())
        assertThrows(BridgeFailure::class.java) { session.borrow(generation) }
        assertThrows(BridgeFailure::class.java) {
            session.commit(generation) { throw AssertionError("A locked write must not commit") }
        }
    }

    @Test
    fun returnedAuthenticationFromPreviousGenerationCannotUnlock() {
        val session = VaultSession()
        val generation = session.generation()
        session.lock()
        val lateKey = byteArrayOf(1, 2, 3)
        assertFalse(session.activate(generation, VaultKey(lateKey, byteArrayOf(4))))
        assertArrayEquals(ByteArray(3), lateKey)
        assertFalse(session.isOpen())
    }

    @Test
    fun privateSaveCanClearItsKeyCopyWithoutClearingCurrentSession() {
        val session = VaultSession()
        val generation = session.generation()
        session.activate(generation, VaultKey(byteArrayOf(1, 2, 3), byteArrayOf(4)))
        session.borrow(generation).bytes.fill(0)
        assertArrayEquals(byteArrayOf(1, 2, 3), session.borrow(generation).bytes)
        var installed = false
        session.commit(generation) { installed = true }
        assertTrue(installed)
    }
}
