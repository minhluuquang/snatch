// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "SnatchSetup",
    platforms: [
        .macOS(.v13),
    ],
    products: [
        .executable(name: "SnatchSetup", targets: ["SnatchSetup"]),
    ],
    targets: [
        .executableTarget(
            name: "SnatchSetup",
            path: "Sources/SnatchSetup"
        ),
    ]
)
