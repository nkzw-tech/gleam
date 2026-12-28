import Foundation
import FluidAudio

public enum Redux {
    private static var directory: URL { AsrModels.defaultCacheDirectory(for: .redux) }
    public static var installed: Bool { AsrModels.modelsExist(at: directory, version: .redux) }

    public static func install(progress: @escaping @Sendable (Double) -> Void) async throws {
        // Foreground dictation can use the GPU and avoid the multi-minute first ANE compilation.
        _ = try await AsrModels.downloadAndLoad(version: .redux, encoderComputeUnits: .cpuAndGPU) { progress($0.fractionCompleted) }
        var url = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
    }

    public static func remove() throws {
        try FileManager.default.removeItem(at: directory)
    }

    public static func transcribe(_ samples: [Float]) async throws -> String {
        let models = try AsrModels.loadLocal(from: directory, version: .redux, encoderComputeUnits: .cpuAndGPU)
        let manager = AsrManager(models: models)
        var state = try TdtDecoderState(decoderLayers: AsrModelVersion.redux.decoderLayers)
        return try await manager.transcribe(samples, decoderState: &state).text
    }
}
