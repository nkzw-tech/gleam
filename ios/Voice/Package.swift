// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "Voice",
    platforms: [.iOS(.v26)],
    products: [.library(name: "Voice", targets: ["Voice"])],
    dependencies: [
        // ASR only. Exclude speech synthesis, text processing binaries and diarization.
        .package(url: "https://github.com/FluidInference/FluidAudio.git",
                 revision: "07346bf506b60968f88054d58d21e2e0fd66417a", traits: [])
    ],
    targets: [.target(name: "Voice", dependencies: [.product(name: "FluidAudio", package: "FluidAudio")])]
)
