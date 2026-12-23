package cn.daysji.android

import android.app.Activity
import android.content.MutableContextWrapper
import android.os.CancellationSignal
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import org.json.JSONObject

internal class GoogleAuth(
    private val post: (String, String?, JSONObject) -> JSONObject = { op, token, body ->
        Cloud.post(op, token, body, nativeOnly = true)
    }
) {
    fun challenge(device: String): String {
        val response = post("auth/google/challenge", null, request(device))
        if (response.opt("clientId") != WEB_CLIENT_ID) {
            throw BridgeFailure("Google 登录配置不一致，请更新大世记后重试")
        }
        val nonce = response.opt("nonce") as? String
        return nonce?.takeIf(NONCE::matches) ?: throw BridgeFailure("Google 验证请求无效，请重试")
    }

    fun selectCredential(
        activity: Activity, nonce: String, cancellation: CancellationSignal, complete: (Result<String>) -> Unit
    ) {
        val option = GetSignInWithGoogleOption.Builder(WEB_CLIENT_ID).setNonce(nonce).build()
        val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
        CredentialManager.create(activity.applicationContext).getCredentialAsync(
            MutableContextWrapper(activity), request, cancellation, activity.mainExecutor,
            object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
                override fun onResult(result: GetCredentialResponse) {
                    complete(runCatching {
                        val credential = result.credential
                        if (credential !is CustomCredential ||
                            credential.type != GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
                        ) {
                            throw BridgeFailure("无法读取 Google 凭证，请重试")
                        }
                        GoogleIdTokenCredential.createFrom(credential.data).idToken.takeUnless(String::isBlank)
                            ?: throw BridgeFailure("无法读取 Google 凭证，请重试")
                    })
                }

                override fun onError(e: GetCredentialException) {
                    val message = when (e) {
                        is GetCredentialCancellationException -> "已取消 Google 验证，可重新发起"
                        is NoCredentialException -> "没有可用的 Google 账号，请添加账号后重试"
                        else -> "无法完成 Google 验证，请检查 Google Play 服务后重试"
                    }
                    complete(Result.failure(BridgeFailure(message)))
                }
            }
        )
    }

    fun exchange(device: String, token: String?, nonce: String, idToken: String): JSONObject {
        val body = request(device).put("nonce", nonce).put("idToken", idToken)
        if (token != null) {
            post("account/delete/google", token, body)
            return JSONObject()
        }
        val response = post("auth/google", null, body)
        val session = JSONObject()
        for (field in SESSION_FIELDS) {
            val value = response.opt(field) as? String
            if (value.isNullOrBlank()) throw BridgeFailure("Google 登录响应无效，请重试")
            session.put(field, value)
        }
        return session.put("provider", "google")
    }

    private fun request(device: String): JSONObject = JSONObject().put("platform", "android").put("device", device)

    companion object {
        internal const val WEB_CLIENT_ID = "725931151399-3ud1novsr4dt2u3ia79a8c34ejiv7ogn.apps.googleusercontent.com"
        private val NONCE = Regex("[A-Za-z0-9_-]{43}")
        private val SESSION_FIELDS = listOf("token", "userId", "email", "deviceId")
    }
}
