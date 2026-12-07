// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "GBox",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(name: "GBox", path: "Sources/GBox")
    ]
)
