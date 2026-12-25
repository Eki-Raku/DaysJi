package cn.daysji.android

import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt

internal object VaultPrompt {
    const val SET_UP_CREDENTIAL = "请先设置锁屏密码、图案或 PIN"

    fun authenticators(strongStatus: Int?, credentialOnly: Boolean): Int = when {
        credentialOnly -> DEVICE_CREDENTIAL
        strongStatus == BiometricManager.BIOMETRIC_SUCCESS -> BIOMETRIC_STRONG
        // Preserve the system fallback when a vendor cannot reliably report eligibility.
        else -> BIOMETRIC_STRONG or DEVICE_CREDENTIAL
    }

    fun retryWithCredential(allowed: Int, error: Int): Boolean =
        allowed == BIOMETRIC_STRONG && when (error) {
            BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT,
            BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT,
            BiometricPrompt.BIOMETRIC_ERROR_HW_UNAVAILABLE,
            BiometricPrompt.BIOMETRIC_ERROR_HW_NOT_PRESENT,
            BiometricPrompt.BIOMETRIC_ERROR_NO_BIOMETRICS,
            BiometricPrompt.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED -> true
            else -> false
        }
}
