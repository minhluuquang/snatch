import AppKit
import Foundation

struct InstalledBrowser: Identifiable, Hashable {
    let id: String
    let name: String
    let appURL: URL
    let extensionsURL: String
    let nativeHostBaseDir: URL
    let alwaysRegister: Bool

    var icon: NSImage {
        let img = NSWorkspace.shared.icon(forFile: appURL.path)
        img.size = NSSize(width: 36, height: 36)
        return img
    }
}

enum BrowserDetector {
    struct Spec {
        let id: String
        let name: String
        let appPaths: [String]
        let extensionsURL: String
        let appSupportSubpath: String
        let alwaysRegister: Bool
    }

    static var specs: [Spec] {
        [
            Spec(
                id: "chrome",
                name: "Google Chrome",
                appPaths: ["/Applications/Google Chrome.app"],
                extensionsURL: "chrome://extensions",
                appSupportSubpath: "Google/Chrome",
                alwaysRegister: true
            ),
            Spec(
                id: "browseros",
                name: "BrowserOS",
                appPaths: [
                    "/Applications/BrowserOS neo.app",
                    "/Applications/BrowserOS.app",
                ],
                extensionsURL: "chrome://extensions",
                appSupportSubpath: "BrowserClaw",
                alwaysRegister: false
            ),
            Spec(
                id: "brave",
                name: "Brave",
                appPaths: ["/Applications/Brave Browser.app"],
                extensionsURL: "brave://extensions",
                appSupportSubpath: "BraveSoftware/Brave-Browser",
                alwaysRegister: false
            ),
            Spec(
                id: "arc",
                name: "Arc",
                appPaths: ["/Applications/Arc.app"],
                extensionsURL: "arc://extensions",
                appSupportSubpath: "Arc/User Data",
                alwaysRegister: false
            ),
            Spec(
                id: "edge",
                name: "Microsoft Edge",
                appPaths: ["/Applications/Microsoft Edge.app"],
                extensionsURL: "edge://extensions",
                appSupportSubpath: "Microsoft Edge",
                alwaysRegister: false
            ),
            Spec(
                id: "vivaldi",
                name: "Vivaldi",
                appPaths: ["/Applications/Vivaldi.app"],
                extensionsURL: "vivaldi://extensions",
                appSupportSubpath: "Vivaldi",
                alwaysRegister: false
            ),
            Spec(
                id: "opera",
                name: "Opera",
                appPaths: ["/Applications/Opera.app"],
                extensionsURL: "opera://extensions",
                appSupportSubpath: "com.operasoftware.Opera",
                alwaysRegister: false
            ),
            Spec(
                id: "chromium",
                name: "Chromium",
                appPaths: ["/Applications/Chromium.app"],
                extensionsURL: "chrome://extensions",
                appSupportSubpath: "Chromium",
                alwaysRegister: false
            ),
        ]
    }

    static var appSupportRoot: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support", isDirectory: true)
    }

    static func detectInstalled() -> [InstalledBrowser] {
        let fm = FileManager.default
        var found: [InstalledBrowser] = []

        for spec in specs {
            for path in spec.appPaths {
                if fm.fileExists(atPath: path) {
                    found.append(
                        InstalledBrowser(
                            id: spec.id,
                            name: spec.name,
                            appURL: URL(fileURLWithPath: path),
                            extensionsURL: spec.extensionsURL,
                            nativeHostBaseDir: appSupportRoot.appendingPathComponent(spec.appSupportSubpath, isDirectory: true),
                            alwaysRegister: spec.alwaysRegister
                        )
                    )
                    break
                }
            }
        }
        return found
    }

    static func allNativeHostDirs() -> [(name: String, dir: URL, force: Bool)] {
        var dirs: [(String, URL, Bool)] = specs.map {
            ($0.name, appSupportRoot.appendingPathComponent($0.appSupportSubpath, isDirectory: true), $0.alwaysRegister)
        }
        // Also cover alternate BrowserOS data dir if present
        dirs.append(("BrowserOS", appSupportRoot.appendingPathComponent("BrowserOS", isDirectory: true), false))
        return dirs
    }

    static func activateAndOpenExtensions(_ browser: InstalledBrowser) {
        // Launch/activate browser directly; try opening extensions URL as an arg if supported
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = true
        NSWorkspace.shared.openApplication(at: browser.appURL, configuration: cfg) { _, _ in
            // Copy extensions URL? No — keep extension folder path on clipboard!
            // Instead open a fresh chrome://extensions tab via `open -a` when supported,
            // or leave browser active so user clicks Cmd+L -> chrome://extensions cleanly.
        }
    }
}
