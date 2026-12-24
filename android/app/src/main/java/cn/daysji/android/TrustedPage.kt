package cn.daysji.android

import android.net.Uri
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.io.ByteArrayInputStream

internal class TrustedPage(
    val view: WebView,
    private val onMessage: (String) -> Unit,
    private val onFailure: () -> Unit
) {
    private var port: WebMessagePort? = null

    init {
        WebView.setWebContentsDebuggingEnabled(false)
        CookieManager.getInstance().setAcceptCookie(false)
        view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        view.importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = false
            allowFileAccess = false
            allowContentAccess = false
            blockNetworkLoads = true
            safeBrowsingEnabled = false
            cacheMode = WebSettings.LOAD_NO_CACHE
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
            setGeolocationEnabled(false)
            disabledActionModeMenuItems = WebSettings.MENU_ITEM_SHARE or
                WebSettings.MENU_ITEM_WEB_SEARCH or WebSettings.MENU_ITEM_PROCESS_TEXT
        }
        view.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(message: ConsoleMessage): Boolean = true
        }
        view.setDownloadListener { _, _, _, _, _ -> }
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (request.isForMainFrame && request.method == "GET" && request.url == ENTRY) {
                    return try {
                        val html = view.context.assets.open("index.html").bufferedReader().use { it.readText() }
                        val head = checkNotNull(HEAD.find(html))
                        val document = html.replaceRange(head.range, head.value + BOOTSTRAP)
                        WebResourceResponse(
                            "text/html", "UTF-8", 200, "OK",
                            mapOf("Content-Security-Policy" to CSP, "Cache-Control" to "no-store"),
                            document.byteInputStream()
                        )
                    } catch (_: Exception) {
                        view.post { onFailure() }
                        WebResourceResponse("text/plain", "UTF-8", 500, "Failed", emptyMap(), ByteArrayInputStream(byteArrayOf()))
                    }
                }
                val scheme = request.url.scheme
                if (!request.isForMainFrame && (scheme == "data" || scheme == "blob")) return null
                return WebResourceResponse(
                    "text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(byteArrayOf())
                )
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (url != ENTRY.toString() || port != null) return
                val (native, page) = view.createWebMessageChannel()
                port = native
                native.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
                    override fun onMessage(port: WebMessagePort, message: WebMessage) {
                        if (native === this@TrustedPage.port && view.url == ENTRY.toString()) {
                            message.data?.let(this@TrustedPage.onMessage)
                        }
                    }
                })
                view.postWebMessage(WebMessage("daysji::bridge", arrayOf(page)), ORIGIN)
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) onFailure()
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                onFailure()
                return true
            }
        }
    }

    fun load() {
        // Serve the packaged file via the exact, intercepted app URL. The
        // inlined artwork makes this document too large for a data URL.
        view.loadUrl(ENTRY.toString())
    }

    fun send(message: JSONObject) {
        if (view.url == ENTRY.toString()) port?.postMessage(WebMessage(message.toString()))
    }

    fun sendVoiceLevel(session: String, level: Double) {
        val detail = JSONObject().put("session", session).put("level", level)
        send(JSONObject().put("event", "daysji-voice-level").put("detail", detail))
    }

    fun sendVoiceInterrupted(session: String) {
        val detail = JSONObject().put("session", session)
        runCatching { send(JSONObject().put("event", "daysji-voice-interrupted").put("detail", detail)) }
    }

    fun sendVoicePartial(session: String, text: String) {
        val detail = JSONObject().put("session", session).put("text", text)
        // The recognizer may clear a preview after the renderer has retired its port.
        runCatching { send(JSONObject().put("event", "daysji-voice-partial").put("detail", detail)) }
    }

    fun close() {
        val connected = port
        port = null
        // A terminated renderer may have already closed its end of the channel.
        runCatching { connected?.close() }
    }

    companion object {
        private val ORIGIN = Uri.parse("https://daysji.invalid")
        private val ENTRY = ORIGIN.buildUpon().appendPath("index.html").build()
        private val HEAD = Regex("<head(?:\\s[^>]*)?>", RegexOption.IGNORE_CASE)
        private const val CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
            "img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'"
        private val BOOTSTRAP = """
            <script>
            (() => {
              let port;
              const queue = [];
              Object.defineProperty(window, 'DaysJi', {
                value: Object.freeze({
                  postMessage(message) {
                    if (typeof message !== 'string') return;
                    if (port) port.postMessage(message);
                    else queue.push(message);
                  }
                })
              });
              function connect(event) {
                if (event.data !== 'daysji::bridge' || event.ports.length !== 1) return;
                window.removeEventListener('message', connect);
                port = event.ports[0];
                port.onmessage = ({data}) => {
                  const packet = JSON.parse(data);
                  if (packet.event) {
                    try {
                      if (packet.event === 'daysji-appearance' || packet.event === 'daysji-notification') {
                        window.dispatchEvent(new Event(packet.event));
                      } else if (packet.event === 'daysji-keyboard') {
                        window.dispatchEvent(new CustomEvent(packet.event, {detail: packet.detail}));
                      } else if (packet.event === 'daysji-voice-level' || packet.event === 'daysji-voice-partial' ||
                                 packet.event === 'daysji-voice-interrupted') {
                        if (document.visibilityState === 'visible') {
                          window.dispatchEvent(new CustomEvent(packet.event, {detail: packet.detail}));
                        }
                      } else {
                        window.daysjiEvent?.(packet.event);
                      }
                    }
                    finally {
                      if (packet.paint !== undefined) {
                        requestAnimationFrame(() => requestAnimationFrame(() => {
                          port.postMessage(JSON.stringify({paint: packet.paint}));
                        }));
                      }
                    }
                  } else {
                    window.daysjiReply?.(packet);
                  }
                };
                port.postMessage(JSON.stringify({ready: true}));
                for (const message of queue.splice(0)) port.postMessage(message);
              }
              window.addEventListener('message', connect);
            })();
            </script>
        """.trimIndent()
    }
}
