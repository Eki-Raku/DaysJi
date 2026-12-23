import SwiftUI
import WebKit
import UserNotifications

@main
struct DaysJiApp: App {
    var body: some Scene {
        WindowGroup {
            Book().ignoresSafeArea(.container)
        }
    }
}

private struct Book: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> BookController { BookController() }
    func updateUIViewController(_ controller: BookController, context: Context) {}
}

private final class Channel: NSObject, WKScriptMessageHandler {
    weak var owner: BookController?
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let owner,
              owner.browser.url?.standardizedFileURL == owner.index.standardizedFileURL,
              let request = message.body as? [String: Any], let id = request["id"] as? String,
              let op = request["op"] as? String, let args = request["args"] as? [String: Any] else { return }
        Task { await owner.handle(id, op, args) }
    }
}

final class BookController: UIViewController, WKNavigationDelegate, UNUserNotificationCenterDelegate {
    fileprivate let index = Bundle.main.url(forResource: "index", withExtension: "html")!
    fileprivate var browser: WKWebView!
    private let veil = UIView()
    private let store = LocalStore()
    private let reminders = Reminders()
    private var backgrounded = false
    var scanID: String?

    override func viewDidLoad() {
        super.viewDidLoad()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let handler = Channel()
        handler.owner = self
        config.userContentController.add(handler, name: "daysji")
        browser = WKWebView(frame: view.bounds, configuration: config)
        browser.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        browser.navigationDelegate = self
        browser.allowsBackForwardNavigationGestures = false
        browser.scrollView.contentInsetAdjustmentBehavior = .never
        browser.scrollView.bounces = false
        browser.allowsLinkPreview = false
        view.addSubview(browser)
        veil.frame = view.bounds
        veil.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        veil.backgroundColor = .systemBackground
        veil.isHidden = true
        view.addSubview(veil)
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(cover), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(suspend), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
        UNUserNotificationCenter.current().delegate = self
        browser.loadFileURL(index, allowingReadAccessTo: index)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let local = action.targetFrame?.isMainFrame == true && action.request.url?.standardizedFileURL == index.standardizedFileURL
        decisionHandler(local ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Task { await store.lock() }
        webView.loadFileURL(index, allowingReadAccessTo: index)
    }

    @objc private func cover() { veil.isHidden = false }
    @objc private func suspend() {
        cover()
        backgrounded = true
        cancelScan()
        Task { await store.lock() }
        browser.evaluateJavaScript("window.daysjiEvent?.('background')")
    }
    @objc private func resume() {
        guard backgrounded else { veil.isHidden = true; return }
        backgrounded = false
        browser.evaluateJavaScript("window.daysjiEvent?.('foreground')") { [weak self] _, _ in
            guard let self, UIApplication.shared.applicationState == .active else { return }
            self.veil.isHidden = true
        }
    }

    func reply(_ id: String, value: Any = NSNull(), error: DeviceError? = nil) {
        var result: [String: Any] = ["id": id, "ok": error == nil, "value": value]
        if let error { result["error"] = error.message }
        browser.callAsyncJavaScript("window.daysjiReply(reply)", arguments: ["reply": result],
                                     in: nil, in: .page, completionHandler: nil)
    }

    fileprivate func handle(_ id: String, _ op: String, _ args: [String: Any]) async {
        do {
            switch op {
            case "load":
                let ordinary = try await store.load()
                reply(id, value: ["ordinary": ordinary as Any? ?? NSNull()])
            case "unlock":
                guard !backgrounded else { throw DeviceError.locked }
                let vault = try await store.unlock()
                guard !backgrounded else { await store.lock(); throw DeviceError.locked }
                reply(id, value: ["vault": vault as Any? ?? NSNull()])
            case "lock":
                await store.lock()
                reply(id)
            case "save":
                guard let plain = args["ordinary"] as? String else { throw DeviceError.invalid }
                try await store.save(ordinary: plain, vault: args["vault"] as? String)
                reply(id)
            case "theme":
                let dark = args["dark"] as? Bool == true
                view.window?.overrideUserInterfaceStyle = dark ? .dark : .light
                browser.underPageBackgroundColor = dark ? UIColor(red: 0.08, green: 0.13, blue: 0.1, alpha: 1) : .white
                reply(id)
            case "notifications":
                let buffer = try JSONSerialization.data(withJSONObject: args["items"] ?? [])
                let notifications = try JSONDecoder().decode([Reminder].self, from: buffer)
                let enabled = try await reminders.replace(notifications, request: args["request"] as? Bool == true)
                reply(id, value: ["enabled": enabled])
            case "scan":
                guard !backgrounded else { throw DeviceError.scan }
                try await scan(id: id, camera: args["source"] as? String == "camera")
            default: throw DeviceError.invalid
            }
        } catch let error as DeviceError { reply(id, error: error) }
          catch { reply(id, error: .storage) }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
        willPresent notification: UNNotification) async -> UNNotificationPresentationOptions { [.banner, .sound] }
}
