import SwiftUI

enum Theme {
    static let bg = Color(red: 22/255, green: 21/255, blue: 20/255)
    static let surface = Color(red: 30/255, green: 28/255, blue: 26/255)
    static let hover = Color(red: 39/255, green: 36/255, blue: 33/255)
    static let border = Color(red: 245/255, green: 243/255, blue: 239/255).opacity(0.09)
    static let borderStrong = Color(red: 245/255, green: 243/255, blue: 239/255).opacity(0.17)
    static let text = Color(red: 245/255, green: 243/255, blue: 239/255)
    static let muted = Color(red: 168/255, green: 162/255, blue: 158/255)
    static let dim = Color(red: 107/255, green: 101/255, blue: 96/255)
    static let accent = Color(red: 229/255, green: 154/255, blue: 84/255)
    static let accentSoft = Color(red: 229/255, green: 154/255, blue: 84/255).opacity(0.15)
    static let sage = Color(red: 110/255, green: 231/255, blue: 183/255)
    static let sageSoft = Color(red: 110/255, green: 231/255, blue: 183/255).opacity(0.14)
    static let coral = Color(red: 248/255, green: 113/255, blue: 113/255)
    static let coralSoft = Color(red: 248/255, green: 113/255, blue: 113/255).opacity(0.13)
}

struct RootWizardView: View {
    @ObservedObject var engine: InstallerEngine
    var onQuit: () -> Void

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()

            Group {
                switch engine.screen {
                case .existingHub:
                    ExistingHubView(engine: engine)
                case .installing:
                    InstallingView(engine: engine)
                case .pickBrowser:
                    BrowserPickerView(engine: engine)
                case .floatingGuide(let browser):
                    FloatingGuideView(engine: engine, browser: browser)
                case .connected:
                    ConnectedView(onQuit: onQuit)
                case .uninstalled:
                    UninstalledView(onQuit: onQuit)
                case .error(let msg):
                    ErrorView(message: msg, onRetry: { engine.runInstall() }, onQuit: onQuit)
                }
            }
            .transition(.opacity.combined(with: .scale(scale: 0.98)))
        }
        .animation(.spring(response: 0.36, dampingFraction: 0.86), value: engine.screen)
        .preferredColorScheme(.dark)
    }
}

struct BrandHeader: View {
    let badge: String

    var body: some View {
        HStack {
            HStack(spacing: 10) {
                ZStack {
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(Theme.surface)
                        .overlay(
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .stroke(Theme.borderStrong, lineWidth: 1)
                        )
                    Image(systemName: "arrow.down.to.line")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(Theme.accent)
                }
                .frame(width: 32, height: 32)

                Text("Snatch")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(Theme.text)
            }

            Spacer()

            Text(badge)
                .font(.system(size: 11, weight: .medium))
                .foregroundColor(Theme.muted)
                .padding(.horizontal, 9)
                .padding(.vertical, 4)
                .background(Theme.surface)
                .clipShape(Capsule())
                .overlay(Capsule().stroke(Theme.border, lineWidth: 1))
        }
    }
}

struct InstallingView: View {
    @ObservedObject var engine: InstallerEngine

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            BrandHeader(badge: "Setting up")

            VStack(alignment: .leading, spacing: 6) {
                Text("Installing Snatch…")
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundColor(Theme.text)
                Text("Preparing the local video engine and configuring your browsers.")
                    .font(.system(size: 13))
                    .foregroundColor(Theme.muted)
            }

            VStack(spacing: 12) {
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Theme.border)
                        Capsule()
                            .fill(Theme.accent)
                            .frame(width: max(12, geo.size.width * engine.progress))
                            .animation(.easeOut(duration: 0.28), value: engine.progress)
                    }
                }
                .frame(height: 4)

                VStack(spacing: 10) {
                    ForEach(engine.steps) { step in
                        HStack(spacing: 10) {
                            stepIndicator(step.state)
                            Text(step.label)
                                .font(.system(size: 13))
                                .foregroundColor(step.state == .pending ? Theme.muted : Theme.text)
                            Spacer()
                            Text(step.detail)
                                .font(.system(size: 11.5))
                                .foregroundColor(step.state == .error ? Theme.coral : Theme.muted)
                        }
                    }
                }
            }
            .padding(16)
            .background(Theme.surface)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(Theme.border, lineWidth: 1)
            )

            Spacer()
        }
        .padding(24)
        .padding(.top, 10)
    }

    @ViewBuilder
    private func stepIndicator(_ state: SetupStep.State) -> some View {
        switch state {
        case .pending:
            Circle().fill(Theme.dim).frame(width: 8, height: 8)
        case .active:
            Circle()
                .fill(Theme.accent)
                .frame(width: 8, height: 8)
                .shadow(color: Theme.accent.opacity(0.65), radius: 5)
        case .done:
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 13))
                .foregroundColor(Theme.sage)
        case .error:
            Image(systemName: "exclamationmark.circle.fill")
                .font(.system(size: 13))
                .foregroundColor(Theme.coral)
        }
    }
}

struct ExistingHubView: View {
    @ObservedObject var engine: InstallerEngine

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            BrandHeader(badge: "Installed")

            VStack(alignment: .leading, spacing: 6) {
                Text("Snatch is already installed")
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundColor(Theme.text)
                Text("Add Snatch to another browser, refresh your local engine, or remove it cleanly.")
                    .font(.system(size: 13))
                    .foregroundColor(Theme.muted)
            }

            VStack(spacing: 10) {
                HubActionRow(
                    icon: "plus.app",
                    iconColor: Theme.accent,
                    title: "Add to a browser",
                    subtitle: "Floating 3-step guide for Chrome, BrowserOS & more"
                ) {
                    engine.transition(to: .pickBrowser)
                }

                HubActionRow(
                    icon: "arrow.triangle.2.circlepath",
                    iconColor: Theme.sage,
                    title: "Repair or update engine",
                    subtitle: "Reinstall extension, helper & browser bridges"
                ) {
                    engine.runInstall()
                }

                HubActionRow(
                    icon: "trash",
                    iconColor: Theme.coral,
                    title: "Uninstall Snatch",
                    subtitle: "Remove local helper, extension & browser configs"
                ) {
                    engine.uninstallSnatch()
                }
            }

            Spacer()
        }
        .padding(24)
        .padding(.top, 10)
    }
}

struct HubActionRow: View {
    let icon: String
    let iconColor: Color
    let title: String
    let subtitle: String
    let action: () -> Void
    @State private var isHovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                ZStack {
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(iconColor.opacity(0.14))
                    Image(systemName: icon)
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(iconColor)
                }
                .frame(width: 34, height: 34)

                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundColor(Theme.text)
                    Text(subtitle)
                        .font(.system(size: 11.5))
                        .foregroundColor(Theme.muted)
                        .lineLimit(1)
                }

                Spacer()

                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(Theme.dim)
            }
            .padding(12)
            .background(isHovered ? Theme.hover : Theme.surface)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(isHovered ? Theme.borderStrong : Theme.border, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
    }
}

struct BrowserPickerView: View {
    @ObservedObject var engine: InstallerEngine

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            BrandHeader(badge: "Step 2 of 2")

            VStack(alignment: .leading, spacing: 6) {
                Text("Choose your browser")
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundColor(Theme.text)
                Text("We'll float a tiny 3-step guide in the corner while you add Snatch.")
                    .font(.system(size: 13))
                    .foregroundColor(Theme.muted)
            }

            ScrollView {
                VStack(spacing: 8) {
                    ForEach(engine.browsers) { browser in
                        BrowserRowButton(browser: browser) {
                            engine.selectBrowser(browser)
                        }
                    }
                }
            }

            if engine.browsers.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("No Chromium browser detected in /Applications.")
                        .font(.system(size: 13))
                        .foregroundColor(Theme.muted)
                    Button("Open extension folder") {
                        engine.openExtensionFolder()
                    }
                    .buttonStyle(WarmButtonStyle(primary: true))
                }
                .padding(14)
                .background(Theme.surface)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
        }
        .padding(24)
        .padding(.top, 10)
    }
}

struct BrowserRowButton: View {
    let browser: InstalledBrowser
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(nsImage: browser.icon)
                    .resizable()
                    .interpolation(.high)
                    .frame(width: 30, height: 30)

                VStack(alignment: .leading, spacing: 2) {
                    Text(browser.name)
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundColor(Theme.text)
                    Text(browser.extensionsURL)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundColor(Theme.muted)
                }

                Spacer()

                Text("Add")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(hovered ? Theme.accent : Theme.muted)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(hovered ? Theme.accentSoft : Theme.bg)
                    .clipShape(Capsule())
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(hovered ? Theme.hover : Theme.surface)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(hovered ? Theme.borderStrong : Theme.border, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
    }
}

struct FloatingGuideView: View {
    @ObservedObject var engine: InstallerEngine
    let browser: InstalledBrowser
    @State private var pulse = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 9) {
                Image(nsImage: browser.icon)
                    .resizable()
                    .frame(width: 22, height: 22)
                Text("Add to \(browser.name)")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundColor(Theme.text)
                Spacer()
                Button {
                    engine.transition(to: .pickBrowser)
                } label: {
                    Image(systemName: "arrow.left")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(Theme.muted)
                        .frame(width: 24, height: 24)
                        .background(Theme.surface)
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Pick another browser")
            }

            VStack(alignment: .leading, spacing: 11) {
                guideStep(1) {
                    HStack(spacing: 4) {
                        Text("Open")
                        Button {
                            engine.copyExtensionsURL(browser.extensionsURL)
                        } label: {
                            Text(engine.copiedUrlFeedback ? "Copied ✓" : browser.extensionsURL)
                                .font(.system(size: 11, design: .monospaced))
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Theme.bg)
                                .foregroundColor(engine.copiedUrlFeedback ? Theme.sage : Theme.accent)
                                .clipShape(RoundedRectangle(cornerRadius: 5))
                                .overlay(RoundedRectangle(cornerRadius: 5).stroke(Theme.borderStrong, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                        .help("Click to copy URL")
                    }
                    Text("Turn on **Developer mode** (top-right)")
                        .font(.system(size: 11.5))
                        .foregroundColor(Theme.muted)
                }

                guideStep(2) {
                    Text("Click **Load unpacked** (top-left)")
                }

                guideStep(3) {
                    HStack(spacing: 4) {
                        Text("Press")
                        Keycap("⌘⇧G")
                        Text("→")
                        Keycap("⌘V")
                        Text("→ **Select**")
                    }
                    Text("Folder path is already on your clipboard")
                        .font(.system(size: 11.5))
                        .foregroundColor(Theme.muted)
                }
            }
            .padding(12)
            .background(Theme.surface)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(Theme.border, lineWidth: 1)
            )

            HStack(spacing: 8) {
                Button(engine.copiedFeedback ? "Path Copied ✓" : "Copy Path") {
                    engine.copyExtensionPath()
                }
                .buttonStyle(WarmButtonStyle(primary: true))

                Button("Open Folder") {
                    engine.openExtensionFolder()
                }
                .buttonStyle(WarmButtonStyle(primary: false))
            }

            HStack(spacing: 7) {
                Circle()
                    .fill(Theme.accent)
                    .frame(width: 7, height: 7)
                    .opacity(pulse ? 1 : 0.3)
                    .scaleEffect(pulse ? 1.15 : 0.85)
                    .animation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true), value: pulse)
                Text("Listening for Snatch connection…")
                    .font(.system(size: 11.5))
                    .foregroundColor(Theme.muted)
            }
            .frame(maxWidth: .infinity)
            .onAppear { pulse = true }
        }
        .padding(16)
        .padding(.top, 8)
    }

    @ViewBuilder
    private func guideStep<Content: View>(_ n: Int, @ViewBuilder content: () -> Content) -> some View {
        HStack(alignment: .top, spacing: 9) {
            Text("\(n)")
                .font(.system(size: 11, weight: .semibold))
                .foregroundColor(Theme.accent)
                .frame(width: 20, height: 20)
                .background(Theme.accentSoft)
                .clipShape(Circle())
            VStack(alignment: .leading, spacing: 2) {
                content()
            }
            .font(.system(size: 12.5))
            .foregroundColor(Theme.text)
        }
    }
}

struct Keycap: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .medium, design: .monospaced))
            .foregroundColor(Theme.text)
            .padding(.horizontal, 5)
            .padding(.vertical, 1.5)
            .background(Theme.bg)
            .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 4, style: .continuous).stroke(Theme.borderStrong, lineWidth: 1))
    }
}

struct ConnectedView: View {
    let onQuit: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            ZStack {
                Circle()
                    .fill(Theme.sageSoft)
                    .overlay(Circle().stroke(Theme.sage.opacity(0.4), lineWidth: 1))
                Image(systemName: "checkmark")
                    .font(.system(size: 20, weight: .bold))
                    .foregroundColor(Theme.sage)
            }
            .frame(width: 48, height: 48)

            Text("Connected!")
                .font(.system(size: 20, weight: .semibold))
                .foregroundColor(Theme.text)

            Text("Snatch is live in your browser. Hover any video on YouTube or X to grab it in 1 click.")
                .font(.system(size: 12.5))
                .foregroundColor(Theme.muted)
                .multilineTextAlignment(.center)

            Button("Done", action: onQuit)
                .buttonStyle(WarmButtonStyle(primary: true, sage: true))
                .padding(.top, 4)
        }
        .padding(22)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct UninstalledView: View {
    let onQuit: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "checkmark.circle")
                .font(.system(size: 36, weight: .light))
                .foregroundColor(Theme.muted)
            Text("Snatch uninstalled")
                .font(.system(size: 20, weight: .semibold))
                .foregroundColor(Theme.text)
            Text("All local helper files and browser configs have been removed. You can remove the extension from chrome://extensions if still listed.")
                .font(.system(size: 12.5))
                .foregroundColor(Theme.muted)
                .multilineTextAlignment(.center)
            Button("Close", action: onQuit)
                .buttonStyle(WarmButtonStyle(primary: false))
                .padding(.top, 6)
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct ErrorView: View {
    let message: String
    let onRetry: () -> Void
    let onQuit: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 32))
                .foregroundColor(Theme.coral)
            Text("Setup couldn't finish")
                .font(.system(size: 19, weight: .semibold))
                .foregroundColor(Theme.text)
            Text(message)
                .font(.system(size: 12.5))
                .foregroundColor(Theme.muted)
                .multilineTextAlignment(.center)
                .padding(10)
                .background(Theme.coralSoft)
                .clipShape(RoundedRectangle(cornerRadius: 8))
            HStack(spacing: 10) {
                Button("Try Again", action: onRetry)
                    .buttonStyle(WarmButtonStyle(primary: true))
                Button("Close", action: onQuit)
                    .buttonStyle(WarmButtonStyle(primary: false))
            }
        }
        .padding(26)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct WarmButtonStyle: ButtonStyle {
    let primary: Bool
    var sage: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12.5, weight: .semibold))
            .frame(maxWidth: .infinity)
            .padding(.vertical, 9)
            .padding(.horizontal, 12)
            .background(bgColor(pressed: configuration.isPressed))
            .foregroundColor(fgColor)
            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .stroke(borderColor, lineWidth: 1)
            )
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }

    private func bgColor(pressed: Bool) -> Color {
        if sage { return Theme.sage.opacity(pressed ? 0.25 : 0.16) }
        if primary { return Theme.accent.opacity(pressed ? 0.28 : 0.16) }
        return pressed ? Theme.hover : Theme.surface
    }

    private var fgColor: Color {
        if sage { return Theme.sage }
        if primary { return Theme.accent }
        return Theme.text
    }

    private var borderColor: Color {
        if sage { return Theme.sage.opacity(0.4) }
        if primary { return Theme.accent.opacity(0.4) }
        return Theme.borderStrong
    }
}
