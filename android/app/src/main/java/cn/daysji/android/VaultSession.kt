package cn.daysji.android

internal class BridgeFailure(message: String) : Exception(message)

internal data class VaultKey(val bytes: ByteArray, val wrapped: ByteArray)

internal class VaultSession {
    private var generation = 0L
    private var key: VaultKey? = null

    @Synchronized
    fun generation(): Long = generation

    @Synchronized
    fun isOpen(): Boolean = key != null

    @Synchronized
    fun lock() {
        generation++
        key?.bytes?.fill(0)
        key = null
    }

    @Synchronized
    fun activate(expected: Long, material: VaultKey): Boolean {
        if (expected != generation || key != null) {
            material.bytes.fill(0)
            return false
        }
        key = material
        return true
    }

    @Synchronized
    fun borrow(expected: Long): VaultKey {
        val current = key
        if (expected != generation || current == null) {
            throw BridgeFailure("请先解锁私密区")
        }
        return VaultKey(current.bytes.copyOf(), current.wrapped)
    }

    @Synchronized
    fun commit(expected: Long, install: () -> Unit) {
        if (expected != generation || key == null) {
            throw BridgeFailure("私密区已锁定，本次保存未完成")
        }
        install()
    }
}
