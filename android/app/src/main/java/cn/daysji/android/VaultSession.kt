package cn.daysji.android

internal class BridgeFailure(message: String) : Exception(message)

internal class VaultSession {
    private var generation = 0L
    private var open = false

    @Synchronized fun generation(): Long = generation
    @Synchronized fun isOpen(): Boolean = open

    @Synchronized fun lock() {
        generation++
        open = false
    }

    @Synchronized fun activate(expected: Long): Boolean {
        if (expected != generation || open) return false
        open = true
        return true
    }

    @Synchronized fun requireOpen(expected: Long) {
        if (expected != generation || !open) throw BridgeFailure("请先解锁私密区")
    }

    @Synchronized fun commit(expected: Long, install: () -> Unit) {
        requireOpen(expected)
        install()
    }
}
