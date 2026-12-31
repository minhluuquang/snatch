import AppKit
import Foundation

struct SetupStep: Identifiable, Equatable {
    enum State: Equatable {
        case pending, active, done, error
    }

    let id: String
    let label: String
    var state: State
    var detail: String
}

enum WizardScreen: Equatable {
    case existingHub
    case installing
    case pickBrowser
    case floatingGuide(InstalledBrowser)
    case connected
    case uninstalled
    case error(String)
}

@MainActor
final class InstallerEngine: ObservableObject {
    nonisolated static let hostName = "com.snatch.helper"
    nonisolated static let extID = "ceaiggihgebfgkjkjalhkjbdobmilbkp"

    @Published var screen: WizardScreen = .installing
    @Published var progress: Double = 0.06
    @Published var steps: [SetupStep] = []
    @Published var browsers: [InstalledBrowser] = []
    @Published var registeredBrowserNames: [String] = []
    @Published var copiedFeedback = false
    @Published var copiedUrlFeedback = false

    var onScreenChange: ((WizardScreen) -> Void)?

    private var setupStartEpoch: TimeInterval = Date().timeIntervalSince1970
    private var beaconTimer: Timer?

    var dataDir: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".snatch", isDirectory: true)
    }

    var binDir: URL {
        dataDir.appendingPathComponent("bin", isDirectory: true)
    }

    var extensionDir: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Snatch/extension", isDirectory: true)
    }

    var helperPath: URL {
        binDir.appendingPathComponent("snatch-helper")
    }

    var beaconPath: URL {
        dataDir.appendingPathComponent("connected.json")
    }

    var isAlreadyInstalled: Bool {
        let fm = FileManager.default
        return fm.fileExists(atPath: extensionDir.appendingPathComponent("manifest.json").path)
            && fm.isExecutableFile(atPath: helperPath.path)
    }

    init() {
        self.browsers = BrowserDetector.detectInstalled()
        resetSteps()
    }

    func start() {
        self.browsers = BrowserDetector.detectInstalled()
        if isAlreadyInstalled {
            transition(to: .existingHub)
        } else {
            runInstall()
        }
    }

    func transition(to next: WizardScreen) {
        screen = next
        onScreenChange?(next)
        if case .floatingGuide = next {
            startConnectionWatcher()
        } else {
            stopConnectionWatcher()
        }
    }

    func resetSteps() {
        progress = 0.06
        steps = [
            SetupStep(id: "ext", label: "Unpack Snatch extension", state: .pending, detail: ""),
            SetupStep(id: "helper", label: "Install local helper", state: .pending, detail: ""),
            SetupStep(id: "ytdlp", label: "Set up yt-dlp engine", state: .pending, detail: ""),
            SetupStep(id: "ffmpeg", label: "Set up ffmpeg merger", state: .pending, detail: ""),
            SetupStep(id: "browsers", label: "Register browsers", state: .pending, detail: ""),
        ]
    }

    func runInstall() {
        setupStartEpoch = Date().timeIntervalSince1970
        resetSteps()
        transition(to: .installing)

        Task {
            do {
                try await performInstallPipeline()
                self.browsers = BrowserDetector.detectInstalled()
                copyExtensionPath()
                try? await Task.sleep(nanoseconds: 350_000_000)
                transition(to: .pickBrowser)
            } catch {
                transition(to: .error(error.localizedDescription))
            }
        }
    }

    func selectBrowser(_ browser: InstalledBrowser) {
        setupStartEpoch = Date().timeIntervalSince1970
        copyExtensionPath()
        BrowserDetector.activateAndOpenExtensions(browser)
        transition(to: .floatingGuide(browser))
    }

    func copyExtensionPath() {
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(extensionDir.path, forType: .string)
        copiedFeedback = true
        Task {
            try? await Task.sleep(nanoseconds: 1_800_000_000)
            copiedFeedback = false
        }
    }

    func copyExtensionsURL(_ urlString: String) {
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(urlString, forType: .string)
        copiedUrlFeedback = true
        Task {
            try? await Task.sleep(nanoseconds: 1_800_000_000)
            copiedUrlFeedback = false
        }
    }

    func openExtensionFolder() {
        NSWorkspace.shared.activateFileViewerSelecting([extensionDir])
    }

    func uninstallSnatch() {
        let fm = FileManager.default
        let snatchAppSupport = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Snatch", isDirectory: true)
        try? fm.removeItem(at: snatchAppSupport)
        try? fm.removeItem(at: dataDir)

        for entry in BrowserDetector.allNativeHostDirs() {
            let manifest = entry.dir
                .appendingPathComponent("NativeMessagingHosts", isDirectory: true)
                .appendingPathComponent("\(Self.hostName).json")
            try? fm.removeItem(at: manifest)
        }
        transition(to: .uninstalled)
    }

    private func setStep(_ id: String, state: SetupStep.State, detail: String, pct: Double) {
        if let idx = steps.firstIndex(where: { $0.id == id }) {
            steps[idx].state = state
            steps[idx].detail = detail
        }
        if pct > progress {
            progress = pct
        }
    }

    private func performInstallPipeline() async throws {
        let targetExtDir = extensionDir
        let targetBinDir = binDir
        let targetHelperPath = helperPath
        try FileManager.default.createDirectory(at: targetBinDir, withIntermediateDirectories: true)

        // 1. Unpack bundled extension.zip
        setStep("ext", state: .active, detail: "Extracting…", pct: 0.14)
        let extZipURL = try locateBundledResource(named: "extension.zip")
        try await runDetached {
            try FileManager.default.createDirectory(at: targetExtDir, withIntermediateDirectories: true)
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
            p.arguments = ["-xk", extZipURL.path, targetExtDir.path]
            try p.run()
            p.waitUntilExit()
            if p.terminationStatus != 0 {
                throw NSError(domain: "SnatchSetup", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to unpack extension bundle"])
            }
            Self.stripQuarantine(targetExtDir)
        }
        setStep("ext", state: .done, detail: "Installed", pct: 0.28)

        // 2. Install universal snatch-helper binary
        setStep("helper", state: .active, detail: "Installing…", pct: 0.36)
        let bundledHelper = try locateBundledResource(named: "snatch-helper")
        try await runDetached {
            let localFM = FileManager.default
            try? localFM.removeItem(at: targetHelperPath)
            try localFM.copyItem(at: bundledHelper, to: targetHelperPath)
            try localFM.setAttributes([.posixPermissions: 0o755], ofItemAtPath: targetHelperPath.path)
            Self.stripQuarantine(targetHelperPath)
            let sign = Process()
            sign.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
            sign.arguments = ["-s", "-", "--force", targetHelperPath.path]
            sign.standardOutput = Pipe()
            sign.standardError = Pipe()
            try? sign.run()
            sign.waitUntilExit()
        }
        setStep("helper", state: .done, detail: "Installed", pct: 0.48)

        // 3. Bootstrap standalone yt-dlp_macos.zip (onedir bundle) into ~/.snatch/bin/yt-dlp-bundle/
        // CRITICAL: Never use single-file yt-dlp_macos (PyInstaller onefile) because Chrome sets
        // LSFileQuarantineEnabled=YES and propagates quarantine to runtime-extracted Python.framework,
        // triggering Gatekeeper "'Python.framework' is damaged and can't be opened".
        // The pre-extracted onedir bundle extracts ZERO Mach-O frameworks at runtime and starts ~5x faster.
        setStep("ytdlp", state: .active, detail: "Installing standalone…", pct: 0.56)
        let ytStatus = try await runDetached { () throws -> String in
            let bundleDir = targetBinDir.appendingPathComponent("yt-dlp-bundle", isDirectory: true)
            let bundleBin = bundleDir.appendingPathComponent("yt-dlp_macos")
            let symlinkDst = targetBinDir.appendingPathComponent("yt-dlp")

            if FileManager.default.isExecutableFile(atPath: bundleBin.path) {
                Self.stripQuarantine(bundleDir)
                if Self.binaryRunsCleanly(bundleBin.path, args: ["--version"]) {
                    Self.ensureSymlink(at: symlinkDst, to: bundleBin)
                    return "Ready"
                }
            }

            let url = URL(string: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos.zip")!
            let tmpZip = targetBinDir.appendingPathComponent("yt-dlp_macos.zip")
            let stageDir = targetBinDir.appendingPathComponent("yt-dlp_stage", isDirectory: true)
            defer {
                try? FileManager.default.removeItem(at: tmpZip)
                try? FileManager.default.removeItem(at: stageDir)
            }
            try Self.downloadFileSync(from: url, to: tmpZip, executable: false)
            try? FileManager.default.removeItem(at: stageDir)
            try FileManager.default.createDirectory(at: stageDir, withIntermediateDirectories: true)

            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
            p.arguments = ["-xk", tmpZip.path, stageDir.path]
            try p.run()
            p.waitUntilExit()
            if p.terminationStatus != 0 {
                throw NSError(domain: "SnatchSetup", code: 5, userInfo: [NSLocalizedDescriptionKey: "Failed to unpack yt-dlp bundle"])
            }

            let stagedBin = stageDir.appendingPathComponent("yt-dlp_macos")
            guard FileManager.default.fileExists(atPath: stagedBin.path) else {
                throw NSError(domain: "SnatchSetup", code: 6, userInfo: [NSLocalizedDescriptionKey: "yt-dlp_macos binary missing in archive"])
            }
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: stagedBin.path)
            Self.stripQuarantine(stageDir)

            try? FileManager.default.removeItem(at: bundleDir)
            try FileManager.default.moveItem(at: stageDir, to: bundleDir)
            Self.stripQuarantine(bundleDir)
            Self.ensureSymlink(at: symlinkDst, to: bundleBin)

            guard Self.binaryRunsCleanly(bundleBin.path, args: ["--version"]) else {
                throw NSError(domain: "SnatchSetup", code: 7, userInfo: [NSLocalizedDescriptionKey: "yt-dlp failed self-check after install"])
            }
            return "Downloaded"
        }
        setStep("ytdlp", state: .done, detail: ytStatus, pct: 0.72)

        // 4. Bootstrap static ffmpeg strictly into ~/.snatch/bin/ffmpeg (never rely on machine ffmpeg)
        setStep("ffmpeg", state: .active, detail: "Installing standalone…", pct: 0.78)
        let ffStatus = try await runDetached { () throws -> String in
            let dst = targetBinDir.appendingPathComponent("ffmpeg")
            if FileManager.default.isExecutableFile(atPath: dst.path) {
                Self.stripQuarantine(dst)
                Self.stripQuarantine(targetBinDir)
                if Self.binaryRunsCleanly(dst.path, args: ["-version"]) {
                    return "Ready"
                }
            }
            #if arch(arm64)
            let urlStr = "https://ffmpeg.martin-riedl.de/redirect/latest/macos/arm64/release/ffmpeg.zip"
            #else
            let urlStr = "https://ffmpeg.martin-riedl.de/redirect/latest/macos/amd64/release/ffmpeg.zip"
            #endif
            let url = URL(string: urlStr)!
            let tmpZip = targetBinDir.appendingPathComponent("ffmpeg.zip")
            let tmpDir = targetBinDir.appendingPathComponent("ffmpeg_stage", isDirectory: true)
            defer {
                try? FileManager.default.removeItem(at: tmpZip)
                try? FileManager.default.removeItem(at: tmpDir)
            }
            try Self.downloadFileSync(from: url, to: tmpZip, executable: false)
            try FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
            p.arguments = ["-xk", tmpZip.path, tmpDir.path]
            try p.run()
            p.waitUntilExit()
            guard let found = Self.findFileNamed("ffmpeg", under: tmpDir) else {
                throw NSError(domain: "SnatchSetup", code: 4, userInfo: [NSLocalizedDescriptionKey: "ffmpeg binary missing in archive"])
            }
            try? FileManager.default.removeItem(at: dst)
            try FileManager.default.copyItem(at: found, to: dst)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dst.path)
            Self.stripQuarantine(dst)
            Self.stripQuarantine(targetBinDir)
            return "Downloaded"
        }
        setStep("ffmpeg", state: .done, detail: ffStatus, pct: 0.88)

        // 5. Register all installed Chromium browsers
        setStep("browsers", state: .active, detail: "Configuring…", pct: 0.94)
        let hostDirs = BrowserDetector.allNativeHostDirs()
        let names = try await runDetached { () throws -> [String] in
            let localFM = FileManager.default
            let manifestObj: [String: Any] = [
                "name": Self.hostName,
                "description": "Snatch local yt-dlp + extension updater helper",
                "path": targetHelperPath.path,
                "type": "stdio",
                "allowed_origins": ["chrome-extension://\(Self.extID)/"],
            ]
            let data = try JSONSerialization.data(withJSONObject: manifestObj, options: [.prettyPrinted, .sortedKeys])

            var seen = Set<String>()
            var result: [String] = []
            for entry in hostDirs {
                var isDir: ObjCBool = false
                if !entry.force && (!localFM.fileExists(atPath: entry.dir.path, isDirectory: &isDir) || !isDir.boolValue) {
                    continue
                }
                let nmDir = entry.dir.appendingPathComponent("NativeMessagingHosts", isDirectory: true)
                try? localFM.createDirectory(at: nmDir, withIntermediateDirectories: true)
                let manifestFile = nmDir.appendingPathComponent("\(Self.hostName).json")
                try? data.write(to: manifestFile, options: .atomic)
                if seen.insert(entry.name).inserted {
                    result.append(entry.name)
                }
            }
            return result
        }
        self.registeredBrowserNames = names
        setStep("browsers", state: .done, detail: "\(names.count) configured", pct: 1.0)
    }

    private func locateBundledResource(named filename: String) throws -> URL {
        if let url = Bundle.main.resourceURL?.appendingPathComponent(filename),
           FileManager.default.fileExists(atPath: url.path) {
            return url
        }
        // Fallback when running via `swift run` during local dev
        let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        let devCandidates = [
            cwd.appendingPathComponent("../release/\(filename)"),
            cwd.appendingPathComponent("../bin/\(filename)"),
            cwd.appendingPathComponent("Resources/\(filename)"),
        ]
        for c in devCandidates where FileManager.default.fileExists(atPath: c.path) {
            return c
        }
        throw NSError(
            domain: "SnatchSetup",
            code: 2,
            userInfo: [NSLocalizedDescriptionKey: "Missing bundled asset: \(filename)"]
        )
    }

    nonisolated private static func stripQuarantine(_ url: URL) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/xattr")
        p.arguments = ["-dr", "com.apple.quarantine", url.path]
        p.standardOutput = Pipe()
        p.standardError = Pipe()
        try? p.run()
        p.waitUntilExit()
    }

    nonisolated private static func ensureSymlink(at link: URL, to target: URL) {
        let fm = FileManager.default
        try? fm.removeItem(at: link)
        try? fm.createSymbolicLink(atPath: link.path, withDestinationPath: target.path)
    }

    nonisolated private static func binaryRunsCleanly(_ path: String, args: [String]) -> Bool {
        guard FileManager.default.isExecutableFile(atPath: path) else { return false }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        // Test with minimal launchd PATH (same as Chrome Native Messaging)
        p.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": NSHomeDirectory()]
        p.standardOutput = Pipe()
        p.standardError = Pipe()
        guard (try? p.run()) != nil else { return false }
        p.waitUntilExit()
        return p.terminationStatus == 0
    }

    nonisolated private static func findExistingBinary(_ name: String, extras: [String]) -> String? {
        let fm = FileManager.default
        for p in extras where fm.isExecutableFile(atPath: p) {
            return p
        }
        let which = Process()
        which.executableURL = URL(fileURLWithPath: "/usr/bin/which")
        which.arguments = [name]
        let out = Pipe()
        which.standardOutput = out
        which.standardError = Pipe()
        if (try? which.run()) != nil {
            which.waitUntilExit()
            if which.terminationStatus == 0 {
                let s = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                if let s, !s.isEmpty { return s }
            }
        }
        return nil
    }

    nonisolated private static func downloadFileSync(from url: URL, to dst: URL, executable: Bool) throws {
        let tmp = dst.appendingPathExtension("tmp")
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
        p.arguments = ["-fL", "--silent", "--show-error", "--connect-timeout", "20", "-o", tmp.path, url.absoluteString]
        let errPipe = Pipe()
        p.standardError = errPipe
        try p.run()
        p.waitUntilExit()
        if p.terminationStatus != 0 {
            try? FileManager.default.removeItem(at: tmp)
            let errStr = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? "Download failed"
            throw NSError(domain: "SnatchSetup", code: 3, userInfo: [NSLocalizedDescriptionKey: errStr.trimmingCharacters(in: .whitespacesAndNewlines)])
        }
        let fm = FileManager.default
        try? fm.removeItem(at: dst)
        try fm.moveItem(at: tmp, to: dst)
        if executable {
            try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dst.path)
        }
    }

    nonisolated private static func findFileNamed(_ name: String, under dir: URL) -> URL? {
        guard let en = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil) else { return nil }
        for case let fileURL as URL in en {
            if fileURL.lastPathComponent == name { return fileURL }
        }
        return nil
    }

    private func runDetached<T: Sendable>(_ work: @escaping @Sendable () throws -> T) async throws -> T {
        try await Task.detached(priority: .userInitiated) {
            try work()
        }.value
    }

    private func runDetachedBestEffort<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
        await Task.detached(priority: .userInitiated) {
            work()
        }.value
    }

    private func startConnectionWatcher() {
        stopConnectionWatcher()
        beaconTimer = Timer.scheduledTimer(withTimeInterval: 0.7, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.checkConnectionBeacon()
            }
        }
    }

    private func stopConnectionWatcher() {
        beaconTimer?.invalidate()
        beaconTimer = nil
    }

    private func checkConnectionBeacon() {
        guard let data = try? Data(contentsOf: beaconPath),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let ts = obj["connectedAt"] as? Double else {
            return
        }
        if ts >= setupStartEpoch - 1 {
            stopConnectionWatcher()
            NSSound(named: "Glass")?.play()
            transition(to: .connected)
        }
    }
}
