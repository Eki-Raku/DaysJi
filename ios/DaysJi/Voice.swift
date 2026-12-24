import AVFoundation
import Speech
import Foundation
import os

@MainActor
final class Voice {
    struct Failure: Error {
        let message: String
        init(_ message: String) { self.message = message }
    }

    typealias Reply = (Result<String?, Failure>) -> Void

    @MainActor private final class Attempt {
        let session: String
        let recognizer: SFSpeechRecognizer
        var start: Reply?
        var stop: Reply?
        var engine: AVAudioEngine?
        var request: SFSpeechAudioBufferRecognitionRequest?
        var task: SFSpeechRecognitionTask?
        var previousAudio: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
        var audioActive = false
        var observers: [NSObjectProtocol] = []
        var timeout: Task<Void, Never>?
        var levelUpdates: Task<Void, Never>?
        var permissionInterrupted = false
        var terminal: Result<String?, Failure>?
        var partial = ""

        init(_ session: String, recognizer: SFSpeechRecognizer, start: @escaping Reply) {
            self.session = session
            self.recognizer = recognizer
            self.start = start
        }
    }

    private let canRecord: () -> Bool
    private let onLevel: (String, Double) -> Void
    private let onPartial: (String, String) -> Void
    private let onInterrupted: (String) -> Void
    private var active: Attempt?
    private var permissionRequest: Attempt?
    private let audio = AVAudioSession.sharedInstance()

    init(
        canRecord: @escaping () -> Bool, onLevel: @escaping (String, Double) -> Void,
        onPartial: @escaping (String, String) -> Void, onInterrupted: @escaping (String) -> Void
    ) {
        self.canRecord = canRecord
        self.onLevel = onLevel
        self.onPartial = onPartial
        self.onInterrupted = onInterrupted
    }

    func start(_ session: String, reply: @escaping Reply) {
        guard canRecord(), permissionRequest == nil else {
            reply(.failure(Failure("请在大世记前台完成当前操作后再使用语音输入")))
            return
        }
        guard active == nil else {
            reply(.failure(Failure("上一次语音输入尚未结束")))
            return
        }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")) else {
            reply(.failure(Failure("此设备不支持中文端侧语音识别")))
            return
        }

        let attempt = Attempt(session, recognizer: recognizer, start: reply)
        active = attempt
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized:
            authorizeMicrophone(attempt)
        case .notDetermined:
            requestPermission(attempt, denied: Self.speechDenied) { complete in
                SFSpeechRecognizer.requestAuthorization { complete($0 == .authorized) }
            } next: { [weak self] attempt in
                self?.authorizeMicrophone(attempt)
            }
        default:
            discard(attempt, Self.speechDenied)
        }
    }

    func stop(_ session: String, reply: @escaping Reply) {
        guard let attempt = active, attempt.session == session else {
            reply(.failure(Failure("语音会话已结束或过期，请重新按住说话")))
            return
        }
        guard canRecord() else {
            let message = "语音输入已中断，请重新按住说话"
            discard(attempt, message)
            reply(.failure(Failure(message)))
            return
        }
        if attempt.start != nil {
            let message = "语音输入尚未就绪，请重新按住说话"
            discard(attempt, message)
            reply(.failure(Failure(message)))
            return
        }
        if let result = attempt.terminal {
            remove(attempt, cancelTask: false)
            reply(result)
            return
        }
        guard attempt.stop == nil else {
            reply(.failure(Failure("语音识别正在收尾")))
            return
        }

        attempt.stop = reply
        publishPartial(attempt, "")
        timeout(attempt, seconds: 7) { [weak self] attempt in
            self?.finish(attempt, .failure(Failure("端侧语音识别超时，请重试")), cancelTask: true)
        }
        stopCapture(attempt)
        attempt.request?.endAudio()
    }

    func cancel(_ session: String) {
        guard let attempt = active, attempt.session == session else { return }
        discard(attempt, "语音输入已取消")
    }

    func pause() {
        guard let attempt = active else { return }
        if permissionRequest === attempt {
            // Keep the authorization reply, but the press cannot start capture after a system prompt.
            attempt.permissionInterrupted = true
        } else {
            cancelAll()
        }
    }

    func cancelAll() {
        if let attempt = active { discard(attempt, "语音输入已中断，请重新按住说话") }
    }

    private func authorizeMicrophone(_ attempt: Attempt) {
        // Speech cannot distinguish an unsupported offline locale from a missing asset here.
        guard attempt.recognizer.supportsOnDeviceRecognition else {
            discard(attempt, "此设备不支持中文端侧语音识别，或缺少中文离线语音资源")
            return
        }
        let granted: Bool
        let undetermined: Bool
        if #available(iOS 17.0, *) {
            let status = AVAudioApplication.shared.recordPermission
            granted = status == .granted
            undetermined = status == .undetermined
        } else {
            let status = audio.recordPermission
            granted = status == .granted
            undetermined = status == .undetermined
        }
        if granted {
            beginCapture(attempt)
        } else if undetermined {
            requestPermission(attempt, denied: Self.micDenied) { complete in
                if #available(iOS 17.0, *) {
                    AVAudioApplication.requestRecordPermission(completionHandler: complete)
                } else {
                    audio.requestRecordPermission(complete)
                }
            } next: { [weak self] attempt in
                self?.beginCapture(attempt)
            }
        } else {
            discard(attempt, Self.micDenied)
        }
    }

    private func requestPermission(
        _ attempt: Attempt,
        denied: String,
        request: (@escaping @Sendable (Bool) -> Void) -> Void,
        next: @escaping @MainActor (Attempt) -> Void
    ) {
        permissionRequest = attempt
        timeout(attempt, seconds: 60) { [weak self] attempt in
            self?.discard(attempt, "语音授权超时，请重新按住说话")
        }
        request { [weak self, weak attempt] granted in
            Task { @MainActor in
                guard let self, let attempt, self.permissionRequest === attempt else { return }
                self.permissionRequest = nil
                guard self.active === attempt else { return }
                if !granted {
                    self.discard(attempt, denied)
                } else if attempt.permissionInterrupted || !self.canRecord() {
                    self.discard(attempt, "授权状态已更新，请重新按住说话")
                } else {
                    next(attempt)
                }
            }
        }
    }

    private func beginCapture(_ attempt: Attempt) {
        guard canRecord() else {
            discard(attempt, "请返回大世记后重新按住说话")
            return
        }
        let recognizer = attempt.recognizer
        guard recognizer.supportsOnDeviceRecognition else {
            discard(attempt, "此设备不支持中文端侧语音识别，或缺少中文离线语音资源")
            return
        }
        guard recognizer.isAvailable else {
            discard(attempt, "中文端侧语音识别暂不可用，请检查系统语音设置")
            return
        }

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        attempt.request = request
        let meter = VoiceMeter()

        do {
            attempt.previousAudio = (audio.category, audio.mode, audio.categoryOptions)
            try audio.setCategory(.record, mode: .measurement)
            try audio.setActive(true)
            attempt.audioActive = true
            observeInterruptions(attempt)

            let engine = AVAudioEngine()
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else {
                discard(attempt, "麦克风暂不可用，请检查设备的音频输入")
                return
            }
            Self.installTap(on: input, format: format, request: request, meter: meter)
            attempt.engine = engine
            attempt.task = recognizer.recognitionTask(with: request) { @Sendable [weak self, weak attempt] result, error in
                let text = result?.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                let isFinal = result?.isFinal == true
                let message = error.map(Self.recognitionError)
                guard text != nil || message != nil else { return }
                DispatchQueue.main.async { [weak self, weak attempt] in
                    guard let self, let attempt else { return }
                    if isFinal, let text {
                        self.finish(attempt, text.isEmpty
                            ? .failure(Failure("未识别到语音，请重试")) : .success(text))
                    } else if let message {
                        self.finish(attempt, .failure(Failure(message)), cancelTask: true)
                    } else if let text, self.active === attempt, attempt.start == nil, attempt.stop == nil,
                              attempt.terminal == nil, self.canRecord(), self.microphoneGranted,
                              SFSpeechRecognizer.authorizationStatus() == .authorized {
                        self.publishPartial(attempt, text)
                    }
                }
            }
            engine.prepare()
            try engine.start()
        } catch {
            discard(attempt, "无法启动麦克风，请检查音频输入后重试")
            return
        }

        let reply = attempt.start
        attempt.start = nil
        timeout(attempt, seconds: 45) { [weak self] attempt in
            self?.finish(attempt, .failure(Failure("语音输入时间过长，请分段重试")), cancelTask: true)
        }
        reply?(.success(nil))
        startLevelUpdates(attempt, meter: meter)
    }

    private nonisolated static func installTap(
        on input: AVAudioInputNode, format: AVAudioFormat, request: SFSpeechAudioBufferRecognitionRequest,
        meter: VoiceMeter
    ) {
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            request.append(buffer)
            meter.sample(buffer)
        }
    }

    private func startLevelUpdates(_ attempt: Attempt, meter: VoiceMeter) {
        attempt.levelUpdates = Task { @MainActor [weak self, weak attempt] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 80_000_000)
                guard !Task.isCancelled, let self, let attempt, self.active === attempt,
                      attempt.stop == nil, attempt.terminal == nil, attempt.audioActive else { return }
                guard let power = meter.takePower(), power.isFinite, self.canRecord(),
                      self.microphoneGranted, SFSpeechRecognizer.authorizationStatus() == .authorized else { continue }
                let decibels = 10 * log10(max(power, 1e-8))
                let level = min(1, max(0, (Double(decibels) + 55) / 40))
                self.onLevel(attempt.session, level)
            }
        }
    }

    private var microphoneGranted: Bool {
        if #available(iOS 17.0, *) { return AVAudioApplication.shared.recordPermission == .granted }
        return audio.recordPermission == .granted
    }

    private nonisolated static func recognitionError(_ error: Error) -> String {
        if #available(iOS 17.0, *), (error as? SFSpeechError)?.code == .timeout {
            return "端侧语音识别超时，请重试"
        }
        return "端侧语音识别未完成，请确认系统中文语音资源可用后重试"
    }

    private func observeInterruptions(_ attempt: Attempt) {
        let center = NotificationCenter.default
        attempt.observers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: audio, queue: .main) {
                [weak self, weak attempt] notification in
                guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                      raw == AVAudioSession.InterruptionType.began.rawValue else { return }
                MainActor.assumeIsolated {
                    guard let self, let attempt, self.active === attempt else { return }
                    self.interrupt(attempt, "麦克风被系统中断，请重新按住说话")
                }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: audio, queue: .main) {
                [weak self, weak attempt] _ in
                MainActor.assumeIsolated {
                    guard let self, let attempt, self.active === attempt else { return }
                    self.interrupt(attempt, "系统音频已重置，请重新按住说话")
                }
            }
        ]
    }

    private func finish(_ attempt: Attempt, _ result: Result<String?, Failure>, cancelTask: Bool = false) {
        guard active === attempt, attempt.terminal == nil else { return }
        if let reply = attempt.stop {
            remove(attempt, cancelTask: cancelTask)
            reply(result)
        } else {
            // The speech task can finish during the press. Keep the reply until release.
            attempt.terminal = result
            if case .failure = result { publishPartial(attempt, "") }
            releaseEngine(attempt, cancelTask: cancelTask)
            timeout(attempt, seconds: 60) { [weak self] attempt in
                self?.remove(attempt, cancelTask: false)
            }
        }
    }

    private func publishPartial(_ attempt: Attempt, _ text: String) {
        guard attempt.partial != text else { return }
        attempt.partial = text
        onPartial(attempt.session, text)
    }

    private func interrupt(_ attempt: Attempt, _ message: String) {
        let holding = attempt.start == nil && attempt.stop == nil
        discard(attempt, message)
        if holding { onInterrupted(attempt.session) }
    }

    private func discard(_ attempt: Attempt, _ message: String) {
        let start = attempt.start
        let stop = attempt.stop
        remove(attempt, cancelTask: true)
        start?(.failure(Failure(message)))
        stop?(.failure(Failure(message)))
    }

    private func remove(_ attempt: Attempt, cancelTask: Bool) {
        active = nil
        attempt.timeout?.cancel()
        attempt.timeout = nil
        publishPartial(attempt, "")
        releaseEngine(attempt, cancelTask: cancelTask)
    }

    private func releaseEngine(_ attempt: Attempt, cancelTask: Bool) {
        stopCapture(attempt)
        if cancelTask { attempt.task?.cancel() }
        attempt.task = nil
        attempt.request = nil
    }

    private func stopCapture(_ attempt: Attempt) {
        attempt.levelUpdates?.cancel()
        attempt.levelUpdates = nil
        attempt.observers.forEach(NotificationCenter.default.removeObserver)
        attempt.observers.removeAll()
        if let engine = attempt.engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            attempt.engine = nil
        }
        if attempt.audioActive {
            try? audio.setActive(false, options: .notifyOthersOnDeactivation)
            attempt.audioActive = false
        }
        if let (category, mode, options) = attempt.previousAudio {
            try? audio.setCategory(category, mode: mode, options: options)
            attempt.previousAudio = nil
        }
    }

    private func timeout(
        _ attempt: Attempt, seconds: UInt64, action: @escaping (Attempt) -> Void
    ) {
        attempt.timeout?.cancel()
        attempt.timeout = Task { @MainActor [weak self, weak attempt] in
            try? await Task.sleep(nanoseconds: seconds * 1_000_000_000)
            guard !Task.isCancelled, let self, let attempt, self.active === attempt else { return }
            action(attempt)
        }
    }

    private static let speechDenied = "语音识别权限未获授权，请在系统设置中允许大世记使用语音识别"
    private static let micDenied = "麦克风权限未获授权，请在系统设置中允许大世记使用麦克风"
}

private struct VoiceMeter: Sendable {
    private struct Sample: Sendable {
        var time: UInt64 = 0
        var power: Float?
    }

    private let latest = OSAllocatedUnfairLock(initialState: Sample())

    func sample(_ buffer: AVAudioPCMBuffer) {
        // The tap skips measurement if the main actor is reading the latest sample.
        _ = latest.withLockIfAvailable { sample in
            let now = DispatchTime.now().uptimeNanoseconds
            guard now - sample.time >= 50_000_000, buffer.frameLength > 0 else { return }
            sample.time = now
            if let channels = buffer.floatChannelData {
                sample.power = Self.power(buffer, channels: channels) { $0 }
            } else if let channels = buffer.int16ChannelData {
                sample.power = Self.power(buffer, channels: channels) { Float($0) / 32_768 }
            } else if let channels = buffer.int32ChannelData {
                sample.power = Self.power(buffer, channels: channels) { Float($0) / 2_147_483_648 }
            }
        }
    }

    func takePower() -> Float? {
        latest.withLock { sample in
            let power = sample.power
            sample.power = nil
            return power
        }
    }

    private static func power<Value>(
        _ buffer: AVAudioPCMBuffer, channels: UnsafePointer<UnsafeMutablePointer<Value>>,
        amplitude: (Value) -> Float
    ) -> Float {
        let frameCount = Int(buffer.frameLength)
        let step = (frameCount + 127) / 128
        let stride = buffer.stride
        let sampleCount = (frameCount - 1) / step + 1
        var peakPower: Float = 0
        for channel in 0..<Int(buffer.format.channelCount) {
            let samples = channels[channel]
            var sum: Float = 0
            for frame in Swift.stride(from: 0, to: frameCount, by: step) {
                let value = amplitude(samples[frame * stride])
                sum += value * value
            }
            peakPower = max(peakPower, sum / Float(sampleCount))
        }
        return peakPower
    }
}
