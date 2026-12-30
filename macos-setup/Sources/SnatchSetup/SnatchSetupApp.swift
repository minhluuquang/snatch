import AppKit
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow!
    private let engine = InstallerEngine()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)

        let rootView = RootWizardView(engine: engine) {
            NSApp.terminate(nil)
        }

        let hosting = NSHostingController(rootView: rootView)
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 460, height: 470),
            styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        win.contentViewController = hosting
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.isMovableByWindowBackground = true
        win.backgroundColor = NSColor(red: 22/255, green: 21/255, blue: 20/255, alpha: 1)
        win.center()
        win.makeKeyAndOrderFront(nil)
        self.window = win

        engine.onScreenChange = { [weak self] screen in
            self?.adaptWindow(for: screen)
        }

        NSApp.activate(ignoringOtherApps: true)
        engine.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    private func adaptWindow(for screen: WizardScreen) {
        guard let screenFrame = NSScreen.main?.visibleFrame else { return }

        let targetFrame: NSRect
        let floating: Bool

        switch screen {
        case .floatingGuide:
            // Shrink smoothly into a crisp 336x316 always-on-top corner companion card!
            let w: CGFloat = 336
            let h: CGFloat = 326
            let margin: CGFloat = 22
            targetFrame = NSRect(
                x: screenFrame.maxX - w - margin,
                y: screenFrame.minY + margin,
                width: w,
                height: h
            )
            floating = true

        case .connected:
            let w: CGFloat = 336
            let h: CGFloat = 264
            let margin: CGFloat = 22
            targetFrame = NSRect(
                x: screenFrame.maxX - w - margin,
                y: screenFrame.minY + margin,
                width: w,
                height: h
            )
            floating = true

        default:
            let w: CGFloat = 460
            let h: CGFloat = 470
            targetFrame = NSRect(
                x: screenFrame.midX - w / 2,
                y: screenFrame.midY - h / 2,
                width: w,
                height: h
            )
            floating = false
        }

        window.level = floating ? .floating : .normal
        window.collectionBehavior = floating
            ? [.canJoinAllSpaces, .fullScreenAuxiliary]
            : [.moveToActiveSpace]

        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0.34
            ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)
            window.animator().setFrame(targetFrame, display: true)
        }
    }
}

@main
enum SnatchSetupMain {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.run()
    }
}
