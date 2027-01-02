import AVFoundation
import Speech
import SwiftUI
import Voice

@MainActor @Observable
final class VoiceModels {
    static let shared = VoiceModels()
    var installed = Redux.installed
    var progress: Double?
    var error: String?
    var usingRedux = false

    func download() {
        guard progress == nil else { return }
        progress = 0
        Task {
            defer { progress = nil }
            do {
                try await Redux.install { fraction in
                    Task { @MainActor in
                        if self.progress != nil { self.progress = fraction }
                    }
                }
                installed = Redux.installed
                if installed { UserDefaults.standard.set(true, forKey: "voice.redux") }
                else { error = "The download is incomplete. Try again." }
            } catch { self.error = error.localizedDescription }
        }
    }
}

struct VoiceSettings: View {
    @State private var models = VoiceModels.shared
    @AppStorage("voice.redux") private var redux = false

    var body: some View {
        List {
            Section {
                Picker("Voice input", selection: $redux) {
                    Text("Apple").tag(false)
                    if models.installed { Text("Parakeet Redux").tag(true) }
                }.pickerStyle(.inline).labelsHidden()
            } footer: {
                Text("Apple transcribes as you speak. Parakeet Redux transcribes when you stop. Both keep audio on this device.")
            }
            Section {
                if models.installed {
                    Button("Remove Parakeet Redux", role: .destructive) {
                        do {
                            try Redux.remove()
                            redux = false
                            models.installed = false
                        } catch { models.error = error.localizedDescription }
                    }.disabled(models.usingRedux)
                } else if let fraction = models.progress {
                    ProgressView(value: fraction, total: 1) {
                        Text(fraction >= 1 ? "Preparing Parakeet Redux…" : "Downloading Parakeet Redux…")
                    }
                } else {
                    Button("Download Parakeet Redux") { models.download() }
                }
            } footer: {
                Text("About 220 MB for 25 European languages, including English and German.")
            }
        }
        .navigationTitle("Voice input")
        .onAppear { if !models.installed { redux = false } }
        .alert("Voice input", isPresented: Binding(get: { models.error != nil }, set: { if !$0 { models.error = nil } })) {
            Button("OK") { models.error = nil }
        } message: { Text(models.error ?? "") }
    }
}

private enum VoiceError: LocalizedError {
    case permission, unavailable, input, empty
    var errorDescription: String? {
        switch self {
        case .permission: "Allow microphone access for Gleam in Settings to dictate a message."
        case .unavailable: "Apple transcription isn’t available for this device or language."
        case .input: "Couldn’t read the microphone. Check your audio input and try again."
        case .empty: "No speech detected. Try again."
        }
    }
}

// The tap runs on the audio thread. Only converted, independently owned buffers
// cross into the async sequence, never the engine's reusable input buffer.
private func installTap(_ node: AVAudioInputNode, format: AVAudioFormat,
                        output: AsyncStream<AVAudioPCMBuffer>.Continuation) throws {
    let input = node.outputFormat(forBus: 0)
    guard input.sampleRate > 0, input.channelCount > 0,
          let converter = AVAudioConverter(from: input, to: format) else { throw VoiceError.input }
    converter.primeMethod = .none
    node.installTap(onBus: 0, bufferSize: 2048, format: input) { buffer, _ in
        let capacity = ceil(Double(buffer.frameLength) * format.sampleRate / input.sampleRate) + 16
        guard let copy = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(capacity)) else { return }
        var consumed = false
        let status = converter.convert(to: copy, error: nil) { _, flag in
            if consumed { flag.pointee = .noDataNow; return nil }
            consumed = true
            flag.pointee = .haveData
            return buffer
        }
        if status == .error { output.finish() }
        else if copy.frameLength > 0 { output.yield(copy) }
    }
}

@MainActor @Observable
final class VoiceInput {
    enum Phase { case idle, preparing, listening, finishing }
    private(set) var phase = Phase.idle
    private(set) var preview = ""
    var problem: String?
    private(set) var missed = 0
    private var engine: AVAudioEngine?
    private var continuation: AsyncStream<AVAudioPCMBuffer>.Continuation?
    private var task: Task<Void, Never>?
    var active: Bool { phase != .idle }

    func start(commit: @escaping (String) -> Void) {
        guard !active else { return }
        let redux = UserDefaults.standard.bool(forKey: "voice.redux") && VoiceModels.shared.installed
        phase = .preparing
        preview = ""
        if redux { VoiceModels.shared.usingRedux = true }
        task = Task {
            defer {
                closeInput()
                if redux { VoiceModels.shared.usingRedux = false }
                phase = .idle
                preview = ""
                task = nil
            }
            do {
                guard await AVAudioApplication.requestRecordPermission() else { throw VoiceError.permission }
                try Task.checkCancellation()
                if redux {
                    guard let format = AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1) else { throw VoiceError.input }
                    var samples = [Float]()
                    for await buffer in try microphone(format) {
                        if let pcm = buffer.floatChannelData {
                            samples.append(contentsOf: UnsafeBufferPointer(start: pcm[0], count: Int(buffer.frameLength)))
                        }
                        if samples.count >= 16000 * 600 { stop() }
                    }
                    try Task.checkCancellation()
                    guard !samples.isEmpty else { throw VoiceError.empty }
                    preview = try await Redux.transcribe(samples)
                } else {
                    try await apple()
                }
                try Task.checkCancellation()
                guard !preview.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw VoiceError.empty }
            } catch VoiceError.empty {
                if !Task.isCancelled { missed += 1 }
            } catch {
                if !Task.isCancelled { problem = error.localizedDescription }
            }
            let text = preview.trimmingCharacters(in: .whitespacesAndNewlines)
            if !text.isEmpty { commit(text) }
        }
    }

    func stop() {
        if phase == .preparing { task?.cancel() }
        guard phase == .listening else { return }
        phase = .finishing
        closeInput()
    }

    private func closeInput() {
        continuation?.finish()
        continuation = nil
        if let engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            self.engine = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    private func microphone(_ format: AVAudioFormat) throws -> AsyncStream<AVAudioPCMBuffer> {
        try Task.checkCancellation()
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement, options: [.allowBluetoothHFP])
        try session.setActive(true)
        let engine = AVAudioEngine()
        let (stream, output) = AsyncStream<AVAudioPCMBuffer>.makeStream()
        do { try installTap(engine.inputNode, format: format, output: output) }
        catch {
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            throw error
        }
        self.engine = engine
        continuation = output
        try engine.start()
        phase = .listening
        return stream
    }

    private func apple() async throws {
        guard SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: .current) else { throw VoiceError.unavailable }
        let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try await request.downloadAndInstall()
        }
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
            throw VoiceError.unavailable
        }
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        try await analyzer.prepareToAnalyze(in: format)
        let audio = try microphone(format)
        let results = Task {
            var finalized = ""
            do {
                for try await result in transcriber.results {
                    let text = String(result.text.characters)
                    preview = finalized + text
                    if result.isFinal { finalized = preview }
                }
            } catch { stop(); throw error }
        }
        do {
            _ = try await analyzer.analyzeSequence(audio.map { AnalyzerInput(buffer: $0) })
            try await analyzer.finalizeAndFinishThroughEndOfInput()
            try await results.value
        } catch {
            results.cancel()
            await analyzer.cancelAndFinishNow()
            throw error
        }
    }
}
