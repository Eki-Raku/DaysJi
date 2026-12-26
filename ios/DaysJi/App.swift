import CoreFoundation
import UIKit
import UniformTypeIdentifiers
import WebKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, willFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        Reminders.registerBackgroundRefresh()
        NotificationCenter.default.addObserver(self, selector: #selector(restoreLegacyWindow),
                                               name: UIScene.didActivateNotification, object: nil)
        return true
    }

    // 0.1.0 used SwiftUI. UIKit may restore its scene delegate without asking
    // for a new configuration, leaving the upgraded app with no window.
    @objc private func restoreLegacyWindow(_ event: Notification) {
        guard let scene = event.object as? UIWindowScene, scene.session.role == .windowApplication,
              !(scene.delegate is BookScene), !scene.windows.contains(where: { $0.isKeyWindow }) else { return }
        let delegate = BookScene()
        scene.delegate = delegate
        delegate.installWindow(in: scene)
        delegate.sceneDidBecomeActive(scene)
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.sceneClass = UIWindowScene.self
        configuration.delegateClass = BookScene.self
        return configuration
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
        willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        Task { _ = try? await Reminders.shared.refill() }
        return [.banner, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse) async {
        await NotificationTarget.record(response)
    }
}

final class BookScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var book: BookController? { window?.rootViewController as? BookController }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        if let response = options.notificationResponse { NotificationTarget.record(response) }
        installWindow(in: scene)
    }

    func installWindow(in scene: UIWindowScene) {
        let window = UIWindow(windowScene: scene)
        window.rootViewController = BookController()
        self.window = window
        window.makeKeyAndVisible()
    }

    func sceneWillResignActive(_ scene: UIScene) { book?.resignActive() }
    func sceneDidEnterBackground(_ scene: UIScene) { book?.suspend() }
    func sceneDidBecomeActive(_ scene: UIScene) {
        book?.resume()
        Task { _ = try? await Reminders.shared.refill() }
    }
    func sceneDidDisconnect(_ scene: UIScene) { book?.suspend() }
}

@MainActor
private enum NotificationTarget {
    static let changed = Notification.Name("DaysJiNotificationTarget")
    private(set) static var pending: String?
    private static var previous: (id: String, deliveredAt: Date)?

    static func record(_ response: UNNotificationResponse) {
        let notification = response.notification
        let id = notification.request.identifier
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier, Reminder.validID(id),
              previous?.id != id || previous?.deliveredAt != notification.date else { return }
        previous = (id, notification.date)
        pending = id
        NotificationCenter.default.post(name: changed, object: nil)
    }

    static func take() -> String? {
        let id = pending
        pending = nil
        return id
    }
}

private final class Channel: NSObject, WKScriptMessageHandler {
    weak var owner: BookController?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let owner,
              message.frameInfo.request.url?.standardizedFileURL == owner.index.standardizedFileURL,
              owner.browser.url?.standardizedFileURL == owner.index.standardizedFileURL,
              let request = message.body as? [String: Any], let id = request["id"] as? String,
              let op = request["op"] as? String, let args = request["args"] as? [String: Any] else { return }
        switch op {
        case "voiceStart", "voiceStop", "voiceCancel":
            owner.handleVoice(id, op, args)
            return
        default: break
        }
        Task { await owner.handle(id, op, args) }
    }
}

final class BookController: UIViewController, WKNavigationDelegate, UIDocumentPickerDelegate {
    private enum SafeFrame: String {
        case lock, background
    }

    private struct RecordExport {
        let id: String
        let text: String
        let pageGeneration: Int
        let vaultGeneration: Int?
        let picker: UIDocumentPickerViewController
    }

    fileprivate let index = Bundle.main.url(forResource: "index", withExtension: "html")!
    fileprivate var browser: WKWebView!
    private let veil = UIView()
    private let store = LocalStore.shared
    private let reminders = Reminders.shared
    private let googleAuth = GoogleAuth()
    private let updates = AppUpdates()
    private lazy var voice = Voice(canRecord: { [weak self] in
        guard let self else { return false }
        return self.pageReady && !self.backgrounded && self.presentedViewController == nil &&
            self.viewIfLoaded?.window?.windowScene?.activationState == .foregroundActive
    }, onLevel: { [weak self] session, level in
        guard let self, self.viewIfLoaded?.window?.isKeyWindow == true else { return }
        self.sendVoiceEvent("daysji-voice-level", detail: ["session": session, "level": level])
    }, onPartial: { [weak self] session, text in
        guard let self, text.isEmpty || self.viewIfLoaded?.window?.isKeyWindow == true else { return }
        self.sendVoiceEvent("daysji-voice-partial", detail: ["session": session, "text": text])
    }, onInterrupted: { [weak self] session in
        self?.sendVoiceEvent("daysji-voice-interrupted", detail: ["session": session])
    })
    private var sceneActive = false
    private var protectedDataAvailable = false
    private var safeFrame: SafeFrame?
    private var safeFrameCheck: UUID?
    private var retriedSafeFrame = false
    private var backgroundLock: Task<Void, Never>?
    private var backgrounded: Bool { safeFrame == .background }
    private var pageReady = false
    private var pageGeneration = 0
    private var vaultGeneration = 0
    private var vaultAccessGeneration: Int?
    private var vaultUnlocked = false
    private var exportAuthorization: Int?
    private var recordExport: RecordExport?
    private var lastAppearance: Bool?
    private var barAppearance: Bool?
    var scanRequest: ScanRequest?

    var canReturnPickedImage: Bool {
        pageReady && !backgrounded && vaultAccessGeneration == nil &&
            UIApplication.shared.isProtectedDataAvailable &&
            viewIfLoaded?.window?.windowScene?.activationState == .foregroundActive
    }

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
        veil.isAccessibilityElement = true
        veil.accessibilityLabel = "大世记"
        view.addSubview(veil)
        applyTheme(UserDefaults.standard.object(forKey: "fixedDark") as? Bool ?? systemDark)
        protectedDataAvailable = UIApplication.shared.isProtectedDataAvailable
        updatePrivacyCover()
        NotificationCenter.default.addObserver(self, selector: #selector(protectedDataUnavailable(_:)),
                                               name: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(protectedDataAvailableAgain(_:)),
                                               name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(notifyTarget),
                                               name: NotificationTarget.changed, object: nil)
        for name in [UIResponder.keyboardWillShowNotification, UIResponder.keyboardDidHideNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(keyboardChanged(_:)),
                                                   name: name, object: nil)
        }

        // The packaged HTML also denies connections through its Content Security Policy.
        let rules = """
            [
              {"trigger":{"url-filter":"^http"},"action":{"type":"block"}},
              {"trigger":{"url-filter":"^ws"},"action":{"type":"block"}},
              {"trigger":{"url-filter":"^ftp:"},"action":{"type":"block"}}
            ]
            """
        WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "DaysJiLocalPage", encodedContentRuleList: rules
        ) { [weak self] list, _ in
            guard let self, let list else { return }
            config.userContentController.add(list)
            self.browser.loadFileURL(self.index, allowingReadAccessTo: self.index)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let local = action.targetFrame?.isMainFrame == true && action.request.httpMethod == "GET" &&
            action.request.url?.absoluteURL == index.absoluteURL
        if local && pageReady {
            pageReady = false
            safeFrameCheck = nil
            updatePrivacyCover()
            voice.cancelAll()
            cancelScan(replyToPage: false)
        }
        decisionHandler(local ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pageReady = true
        updateTextSize()
        refreshAppearance()
        revealWhenSafe()
        notifyTarget()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        reloadPage()
    }

    private func reloadPage() {
        pageReady = false
        safeFrameCheck = nil
        updatePrivacyCover()
        pageGeneration += 1
        voice.cancelAll()
        cancelScan(replyToPage: false)
        googleAuth.cancelPresentation()
        lastAppearance = nil
        invalidateExportAuthorization()
        cancelRecordExport("已取消导出")
        Task { await store.lock() }
        browser.loadFileURL(index, allowingReadAccessTo: index)
    }

    private var canRevealPage: Bool {
        pageReady && sceneActive && protectedDataAvailable &&
            viewIfLoaded?.window?.windowScene?.activationState == .foregroundActive
    }

    private func updatePrivacyCover() {
        guard browser != nil else { return }
        let covered = !canRevealPage || safeFrame != nil
        if covered { browser.accessibilityElementsHidden = true }
        browser.isUserInteractionEnabled = !covered
        veil.accessibilityViewIsModal = covered
        veil.isHidden = !covered
        if !covered { browser.accessibilityElementsHidden = false }
    }

    func resignActive() {
        sceneActive = false
        safeFrameCheck = nil
        updatePrivacyCover()
        voice.pause()
        // The app switcher can return directly without a background transition.
        // Do not interrupt the system prompt that is authorizing a new unlock.
        if vaultUnlocked && recordExport == nil { lockForBackground() }
    }

    func suspend() {
        sceneActive = false
        lockForBackground()
    }

    @objc private func protectedDataUnavailable(_: Notification) {
        protectedDataAvailable = false
        lockForBackground()
    }

    @objc private func protectedDataAvailableAgain(_: Notification) {
        protectedDataAvailable = true
        revealWhenSafe()
    }

    private func lockForBackground() {
        safeFrame = .background
        safeFrameCheck = nil
        retriedSafeFrame = false
        updatePrivacyCover()
        voice.cancelAll()
        cancelScan()
        invalidateExportAuthorization()
        let pendingLock = backgroundLock
        backgroundLock = Task {
            await pendingLock?.value
            await store.lock()
        }
        if pageReady { browser.evaluateJavaScript("window.daysjiEvent?.('background')") }
    }

    func resume() {
        sceneActive = true
        retriedSafeFrame = false
        refreshAppearance()
        revealWhenSafe()
        if !backgrounded { notifyTarget() }
    }

    private func revealWhenSafe() {
        updatePrivacyCover()
        guard canRevealPage, let safeFrame, safeFrameCheck == nil else { return }
        let check = UUID()
        safeFrameCheck = check
        let pendingLock = backgroundLock
        Task { [weak self] in
            await pendingLock?.value
            guard let self, self.safeFrameCheck == check else { return }
            defer {
                if self.safeFrameCheck == check { self.safeFrameCheck = nil }
            }
            guard self.canRevealPage else { return }
            // Replay background cleanup in case WebKit was suspended before it ran.
            var safe = await self.waitForSafePaint(safeFrame.rawValue)
            guard self.safeFrameCheck == check, self.canRevealPage else { return }
            if safe, safeFrame == .background {
                safe = await self.waitForSafePaint("foreground")
                guard self.safeFrameCheck == check, self.canRevealPage else { return }
            }
            guard safe else {
                if !self.retriedSafeFrame {
                    self.retriedSafeFrame = true
                    self.reloadPage()
                }
                return
            }
            self.safeFrame = nil
            self.backgroundLock = nil
            self.retriedSafeFrame = false
            self.updatePrivacyCover()
            if safeFrame == .background { self.notifyTarget() }
        }
    }

    private func waitForSafePaint(_ event: String) async -> Bool {
        let result = try? await browser.callAsyncJavaScript(
            Self.waitForSafeFrame, arguments: ["event": event], contentWorld: .page
        )
        return result as? Bool == true
    }

    // Match the transitions in useStore. An explicit vault lock can also be
    // part of a foreground photo flow, so only a background lock clears it.
    private static let waitForSafeFrame = """
        const sensitiveLayers = [
            '[data-vault]', '[data-private-draft]', '[data-page="ocr"]',
            '[data-page="providers"]', '[data-page="account"]',
            '[data-page="export"]', '.photo-tab'
        ];
        const selector = event === 'lock' ? '[data-vault]' : sensitiveLayers.join(',');
        const isSafe = () => !document.querySelector(selector);
        if (event !== 'lock') {
            if (typeof window.daysjiEvent !== 'function') return false;
            window.daysjiEvent(event);
        }
        return await new Promise(resolve => {
            let frame;
            let safeFrames = 0;
            const timeout = setTimeout(() => {
                cancelAnimationFrame(frame);
                resolve(false);
            }, 2000);
            function paint() {
                safeFrames = isSafe() ? safeFrames + 1 : 0;
                if (safeFrames < 2) {
                    frame = requestAnimationFrame(paint);
                    return;
                }
                clearTimeout(timeout);
                resolve(true);
            }
            frame = requestAnimationFrame(paint);
        });
        """

    private var systemDark: Bool { traitCollection.userInterfaceStyle == .dark }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        if previousTraitCollection?.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory {
            updateTextSize()
        }
        if browser != nil { refreshAppearance() }
    }

    private func updateTextSize() {
        guard pageReady else { return }
        // The WebView's default rem does not track the system Dynamic Type setting.
        let size = UIFontMetrics(forTextStyle: .body).scaledValue(for: 16, compatibleWith: traitCollection)
        browser.evaluateJavaScript("document.documentElement.style.fontSize = '\(min(size, 32))px'")
    }

    @objc private func keyboardChanged(_ note: Notification) {
        guard pageReady else { return }
        let visible = note.name == UIResponder.keyboardWillShowNotification
        browser.evaluateJavaScript("window.dispatchEvent(new CustomEvent('daysji-keyboard',{detail:{visible:\(visible)}}))")
    }

    private func refreshAppearance() {
        let dark = systemDark
        guard pageReady, lastAppearance != dark else { return }
        lastAppearance = dark
        browser.evaluateJavaScript("window.dispatchEvent(new Event('daysji-appearance'))")
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        guard let barAppearance else { return .default }
        return barAppearance ? .lightContent : .darkContent
    }

    private func applyTheme(_ dark: Bool) {
        barAppearance = dark
        let color = dark ? UIColor(red: 18/255, green: 19/255, blue: 22/255, alpha: 1) :
            UIColor(red: 250/255, green: 249/255, blue: 253/255, alpha: 1)
        view.backgroundColor = color
        veil.backgroundColor = color
        browser.underPageBackgroundColor = color
        setNeedsStatusBarAppearanceUpdate()
    }

    @objc private func notifyTarget() {
        guard pageReady, !backgrounded, NotificationTarget.pending != nil,
              view.window?.windowScene?.activationState == .foregroundActive else { return }
        browser.evaluateJavaScript("window.dispatchEvent(new Event('daysji-notification'))")
    }

    func reply(_ id: String, value: Any = NSNull(), error: DeviceError? = nil) {
        reply(id, value: value, errorMessage: error?.message)
    }

    private func reply(_ id: String, value: Any = NSNull(), errorMessage: String?) {
        var result: [String: Any] = ["id": id, "ok": errorMessage == nil, "value": value]
        if let errorMessage { result["error"] = errorMessage }
        browser.callAsyncJavaScript("window.daysjiReply(reply)", arguments: ["reply": result],
                                     in: nil, in: .page, completionHandler: nil)
    }

    private func sendVoiceEvent(_ name: String, detail: [String: Any]) {
        guard pageReady, browser.url?.standardizedFileURL == index.standardizedFileURL else { return }
        browser.callAsyncJavaScript(
            """
            if (document.visibilityState === 'visible') {
                window.dispatchEvent(new CustomEvent(name, {detail}));
            }
            """,
            arguments: ["name": name, "detail": detail], in: nil, in: .page, completionHandler: nil
        )
    }

    fileprivate func handleVoice(_ id: String, _ op: String, _ args: [String: Any]) {
        guard pageReady else { return }
        guard let session = args["session"] as? String,
              !session.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            reply(id, errorMessage: "语音会话参数无效")
            return
        }
        let generation = pageGeneration
        let complete: Voice.Reply = { [weak self] outcome in
            guard let self, self.pageReady, generation == self.pageGeneration else { return }
            switch outcome {
            case .success(let text):
                if let text { self.reply(id, value: ["text": text]) }
                else { self.reply(id) }
            case .failure(let error): self.reply(id, errorMessage: error.message)
            }
        }
        switch op {
        case "voiceStart": voice.start(session, reply: complete)
        case "voiceStop": voice.stop(session, reply: complete)
        case "voiceCancel":
            voice.cancel(session)
            reply(id)
        default: break
        }
    }

    private func invalidateExportAuthorization() {
        vaultGeneration += 1
        vaultAccessGeneration = nil
        vaultUnlocked = false
        exportAuthorization = nil
        if recordExport?.vaultGeneration != nil {
            cancelRecordExport("请重新验证后导出私密记录")
        }
    }

    private func exportRecords(_ id: String, _ args: [String: Any]) throws {
        guard let text = args["text"] as? String, let scope = args["private"] as? NSNumber,
              CFGetTypeID(scope) == CFBooleanGetTypeID() else { throw DeviceError.invalid }
        guard pageReady, !backgrounded, view.window?.windowScene?.activationState == .foregroundActive,
              presentedViewController == nil, scanRequest == nil, recordExport == nil else {
            reply(id, errorMessage: "请完成当前操作后再导出记录")
            return
        }
        let generation = scope.boolValue ? vaultGeneration : nil
        if let generation, exportAuthorization != generation || !UIApplication.shared.isProtectedDataAvailable {
            reply(id, errorMessage: "请重新验证后导出私密记录")
            return
        }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
        picker.delegate = self
        picker.modalPresentationStyle = .fullScreen
        recordExport = RecordExport(id: id, text: text, pageGeneration: pageGeneration,
                                    vaultGeneration: generation, picker: picker)
        if generation != nil { exportAuthorization = nil }
        present(picker, animated: true)
    }

    private func cancelRecordExport(_ message: String) {
        guard let pending = recordExport else { return }
        recordExport = nil
        pending.picker.dismiss(animated: true)
        if pending.pageGeneration == pageGeneration { reply(pending.id, errorMessage: message) }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard recordExport?.picker === controller else { return }
        cancelRecordExport("已取消导出")
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let pending = recordExport, pending.picker === controller else { return }
        recordExport = nil
        guard pending.pageGeneration == pageGeneration else { return }
        if let generation = pending.vaultGeneration,
           generation != vaultGeneration || backgrounded || !UIApplication.shared.isProtectedDataAvailable {
            reply(pending.id, errorMessage: "请重新验证后导出私密记录")
            return
        }
        guard let folder = urls.first else {
            reply(pending.id, errorMessage: "无法打开所选保存位置")
            return
        }
        let (id, text, generation) = (pending.id, pending.text, pending.pageGeneration)
        Task {
            let saved = await Task.detached(priority: .userInitiated) {
                Self.writeExport(text, in: folder)
            }.value
            if generation == pageGeneration {
                reply(id, errorMessage: saved ? nil : "导出失败，请检查所选保存位置后重试")
            }
        }
    }

    private nonisolated static func writeExport(_ text: String, in folder: URL) -> Bool {
        guard folder.startAccessingSecurityScopedResource() else { return false }
        defer { folder.stopAccessingSecurityScopedResource() }
        let file = folder.appendingPathComponent("大世记记录-\(UUID().uuidString.prefix(8)).json")
        var coordinationError: NSError?
        var saved = false
        NSFileCoordinator().coordinate(writingItemAt: file, options: [], error: &coordinationError) { destination in
            guard !FileManager.default.fileExists(atPath: destination.path) else { return }
            do {
                try Data(text.utf8).write(to: destination, options: .atomic)
                saved = true
            } catch { return }
        }
        return saved && coordinationError == nil
    }

    fileprivate func handle(_ id: String, _ op: String, _ args: [String: Any]) async {
        let generation = pageGeneration
        do {
            switch op {
            case "appInfo":
                reply(id, value: ["platform": "ios",
                                  "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
                                  "build": Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""])
            case "updateCheck":
                guard args.count == 1, let flag = args["automatic"] as? NSNumber,
                      CFGetTypeID(flag) == CFBooleanGetTypeID() else { throw DeviceError.invalid }
                do {
                    let result = try await updates.check(automatic: flag.boolValue)
                    if generation == pageGeneration { reply(id, value: result) }
                } catch {
                    if generation == pageGeneration { reply(id, errorMessage: "暂时无法检查更新，请稍后重试") }
                }
            case "updateSkip":
                guard args.count == 1, let version = args["version"] as? String, updates.skip(version) else {
                    reply(id, errorMessage: "请重新检查更新")
                    return
                }
                reply(id)
            case "openProject":
                let paths = ["repository": "", "issues": "/issues", "releases": "/releases"]
                guard let key = args["page"] as? String, let path = paths[key],
                      let url = URL(string: "https://github.com/Eki-Raku/DaysJi" + path) else { throw DeviceError.invalid }
                let opened = await UIApplication.shared.open(url)
                reply(id, errorMessage: opened ? nil : "无法打开浏览器")
            case "load":
                let book = try await store.loadBook()
                var payload: [String: Any] = ["ordinary": book.text as Any? ?? NSNull(),
                                             "storage": 2, "revision": book.revision, "legacy": book.legacy]
                payload["parts"] = book.parts
                reply(id, value: payload)
            case "discardLegacy":
                guard canRevealPage, !backgrounded, args["confirmed"] as? Bool == true,
                      let revision = args["revision"] as? String else { throw DeviceError.invalid }
                try await store.discardLegacy(revision: revision)
                reply(id)
            case "unlock":
                guard canRevealPage, !backgrounded,
                      scanRequest?.imageOnly != true else { throw DeviceError.locked }
                invalidateExportAuthorization()
                let attempt = vaultGeneration
                vaultAccessGeneration = attempt
                defer {
                    if vaultAccessGeneration == attempt && exportAuthorization != attempt {
                        vaultAccessGeneration = nil
                    }
                }
                let vault = try await store.unlockBook()
                guard attempt == vaultGeneration, !backgrounded else { throw DeviceError.locked }
                vaultUnlocked = true
                exportAuthorization = attempt
                var response: [String: Any] = ["vault": vault.text as Any? ?? NSNull()]
                response["parts"] = vault.parts
                reply(id, value: response)
            case "lock":
                if !backgrounded, vaultAccessGeneration != nil {
                    safeFrame = .lock
                    safeFrameCheck = nil
                    updatePrivacyCover()
                }
                voice.cancelAll()
                if scanRequest?.imageOnly == true { cancelScan() }
                invalidateExportAuthorization()
                await store.lock()
                reply(id)
                revealWhenSafe()
            case "save":
                guard let plain = args["ordinary"] as? String, let revision = args["revision"] as? String
                else { throw DeviceError.invalid }
                let next = try await store.save(ordinary: plain, vault: args["vault"] as? String,
                    revision: revision, parts: LocalStore.Block.parse(args["parts"]),
                    privateParts: LocalStore.Block.parse(args["privateParts"]), rollback: args["rollback"] as? Bool == true)
                reply(id, value: ["revision": next])
            case "theme":
                guard let dark = args["dark"] as? Bool else { throw DeviceError.invalid }
                if args["system"] as? Bool == false {
                    UserDefaults.standard.set(dark, forKey: "fixedDark")
                } else {
                    UserDefaults.standard.removeObject(forKey: "fixedDark")
                }
                applyTheme(dark)
                reply(id)
            case "appearance":
                reply(id, value: ["dark": systemDark])
            case "inference":
                let value = try await Inference.request(args)
                if generation == pageGeneration { reply(id, value: value) }
            case "exportRecords":
                try exportRecords(id, args)
            case "cloud":
                let value = try await Cloud.post(args)
                if generation == pageGeneration { reply(id, value: value) }
            case "googleAuth":
                let value = try await googleAuth.run(args, presentationWindow: {
                    guard generation == self.pageGeneration, self.pageReady, !self.backgrounded,
                          self.presentedViewController == nil, let window = self.viewIfLoaded?.window,
                          window.windowScene?.activationState == .foregroundActive else { return nil }
                    return window
                }, isCurrent: { generation == self.pageGeneration })
                if generation == pageGeneration { reply(id, value: value) }
            case "notifications":
                guard let items = args["items"] as? [[String: Any]], let request = args["request"] as? Bool
                else { throw DeviceError.invalid }
                let buffer = try JSONSerialization.data(withJSONObject: items)
                let notifications = try JSONDecoder().decode([Reminder].self, from: buffer)
                guard let rows = (args["waiting"] ?? []) as? [[String: Any]] else { throw DeviceError.invalid }
                let waiting = try JSONDecoder().decode([Reminder].self, from: JSONSerialization.data(withJSONObject: rows))
                let keep = Set(args["keepDelivered"] as? [String] ?? [])
                let enabled = try await reminders.replace(notifications, waiting: waiting, request: request, keepDelivered: keep)
                reply(id, value: ["enabled": enabled])
            case "notificationTarget":
                reply(id, value: ["id": NotificationTarget.take() as Any? ?? NSNull()])
            case "scan":
                guard !backgrounded else { throw DeviceError.scan }
                guard let source = args["source"] as? String, ["camera", "photos"].contains(source)
                else { throw DeviceError.invalid }
                let imageOnly: Bool
                if let value = args["imageOnly"] {
                    guard let flag = value as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID()
                    else { throw DeviceError.invalid }
                    imageOnly = flag.boolValue
                } else {
                    imageOnly = false
                }
                try await scan(id: id, camera: source == "camera", imageOnly: imageOnly)
            case "scanImage":
                guard !backgrounded, let image = args["image"] as? String else { throw DeviceError.scan }
                try scanImage(id: id, image: image)
            default: throw DeviceError.invalid
            }
        } catch {
            if generation == pageGeneration { reply(id, error: error as? DeviceError ?? .storage) }
        }
    }
}
