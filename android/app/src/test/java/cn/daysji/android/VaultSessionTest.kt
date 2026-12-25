package cn.daysji.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class VaultSessionTest {
    @Test fun lockBlocksReadsAndQueuedPrivateWrites() {
        val session = VaultSession()
        val generation = session.generation()
        assertTrue(session.activate(generation))
        session.lock()
        assertFalse(session.isOpen())
        assertThrows(BridgeFailure::class.java) { session.requireOpen(generation) }
        assertThrows(BridgeFailure::class.java) {
            session.commit(generation) { throw AssertionError("A locked write must not commit") }
        }
    }

    @Test fun returnedAuthenticationFromPreviousGenerationCannotUnlock() {
        val session = VaultSession()
        val generation = session.generation()
        session.lock()
        assertFalse(session.activate(generation))
        assertFalse(session.isOpen())
    }

    @Test fun onlyTheCurrentSessionCanReadAndCommit() {
        val session = VaultSession()
        val first = session.generation()
        assertThrows(BridgeFailure::class.java) { session.requireOpen(first) }
        assertTrue(session.activate(first))
        assertFalse(session.activate(first))
        session.lock()
        val next = session.generation()
        assertTrue(session.activate(next))
        assertThrows(BridgeFailure::class.java) { session.requireOpen(first) }
        session.requireOpen(next)
        var installed = false
        session.commit(next) { installed = true }
        assertTrue(installed)
    }
}
