// swift-tools-version:5.9
// Swift binding over the navigation core's C interface (../nav.h). Build the
// core first: node navigation/scripts/native.mjs swift does both. Set
// NAV_CORE_LIB to the folder holding libforgesworn_navigation.a for other
// targets, such as an iOS build.
import Foundation
import PackageDescription

let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
let folder = Context.environment["NAV_CORE_LIB"] ?? here.appendingPathComponent("../../core/target/release").standardized.path
// The static library by path: Cargo puts a dylib beside it, which -l would prefer.
let library = folder + "/libforgesworn_navigation.a"

let package = Package(
    name: "NavCore",
    platforms: [.macOS(.v13), .iOS(.v16)],
    products: [.library(name: "NavCore", targets: ["NavCore"])],
    targets: [
        .systemLibrary(name: "CNav", path: "Sources/CNav"),
        .target(name: "NavCore", dependencies: ["CNav"], linkerSettings: [.unsafeFlags([library])]),
        .testTarget(name: "NavCoreTests", dependencies: ["NavCore"]),
    ]
)
