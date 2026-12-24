package cn.daysji.android

import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VaultPromptTest {
    @Test
    fun biometricsFirstAndExplicitPasswordChoiceAreSeparatePrompts() {
        assertEquals(BIOMETRIC_STRONG, VaultPrompt.authenticators(BiometricManager.BIOMETRIC_SUCCESS, false))
        assertEquals(DEVICE_CREDENTIAL, VaultPrompt.authenticators(BiometricManager.BIOMETRIC_SUCCESS, true))
        assertEquals(DEVICE_CREDENTIAL, VaultPrompt.authenticators(null, true))
    }

    @Test
    fun unreliableOrUnavailableSensorDoesNotExcludeTheDeviceCredential() {
        for (status in listOf(null, BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED,
            BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE, BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE)) {
            assertEquals(BIOMETRIC_STRONG or DEVICE_CREDENTIAL, VaultPrompt.authenticators(status, false))
        }
    }

    @Test
    fun lockoutOrUnavailableSensorCanFallBackOnlyOnce() {
        for (code in listOf(BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT, BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT,
            BiometricPrompt.BIOMETRIC_ERROR_HW_UNAVAILABLE, BiometricPrompt.BIOMETRIC_ERROR_NO_BIOMETRICS,
            BiometricPrompt.BIOMETRIC_ERROR_HW_NOT_PRESENT, BiometricPrompt.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED)) {
            assertTrue(VaultPrompt.retryWithCredential(BIOMETRIC_STRONG, code))
            assertFalse(VaultPrompt.retryWithCredential(DEVICE_CREDENTIAL, code))
            assertFalse(VaultPrompt.retryWithCredential(BIOMETRIC_STRONG or DEVICE_CREDENTIAL, code))
        }
    }

    @Test
    fun cancelTimeoutAndUnknownErrorsDoNotLaunchAnotherPrompt() {
        for (code in listOf(BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED, BiometricPrompt.BIOMETRIC_ERROR_CANCELED,
            BiometricPrompt.BIOMETRIC_ERROR_TIMEOUT, BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL, -1)) {
            assertFalse(VaultPrompt.retryWithCredential(BIOMETRIC_STRONG, code))
        }
    }
}
