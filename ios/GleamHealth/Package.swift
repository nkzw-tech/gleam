// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "GleamHealth",
    platforms: [.iOS(.v17)],
    products: [.library(name: "GleamHealth", targets: ["GleamHealth"])],
    targets: [.target(name: "GleamHealth")]
)
