import SwiftUI

/// Everything for one unlocked box: built-in Chat and Code, the suite's website, and the box's overview.
struct BoxPane: View {
    @EnvironmentObject private var store: BoxStore
    let box: BoxProfile

    var body: some View {
        PaneBody(box: box, controller: store.chat.controller(for: box), auth: store.engines.auth(for: box),
                 tab: store.tabs[box.id] ?? .chat)
    }
}

private struct PaneBody: View {
    @EnvironmentObject private var store: BoxStore
    let box: BoxProfile
    @ObservedObject var controller: ChatController
    @ObservedObject var auth: EngineAuth
    let tab: BoxTab

    var body: some View {
        let web = tab == .web
        let tint = Color(hex: box.colorHex)
        // On claude.ai, the strip takes the page's own colour so GBox and Claude read as one surface.
        let surface = web ? (controller.pageColor ?? Theme.bg) : Theme.bg
        let ink: Ink = web && controller.pageIsLight ? .onLight : .onDark
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                HStack(spacing: 8) {
                    Circle()
                        .fill(tint)
                        .frame(width: 8, height: 8)
                        .shadow(color: tint.opacity(0.8), radius: 4)
                    Text(box.name)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(ink.primary)
                        .lineLimit(1)
                    // Which AI this box runs, once you have both kinds side by side.
                    if store.visibleBoxes.contains(where: { $0.kind != .claude }) {
                        HStack(spacing: 5) {
                            SuiteMark(suite: box.kind, size: 10.5, plate: false, tone: ink.primary)
                            Text(box.kind.name)
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundStyle(ink.secondary)
                        }
                        .padding(.leading, 6.5)
                        .padding(.trailing, 7.5)
                        .frame(height: 18)
                        .background(ink.fill.opacity(0.08), in: Capsule())
                    }
                }
                if web {
                    ChatNavButtons(controller: controller, ink: ink)
                        .padding(.leading, 4)
                        .transition(.opacity)
                }
                Spacer()
                TabSwitch(selection: Binding(get: { tab }, set: { store.tabs[box.id] = $0 }),
                          tint: tint, ink: ink, site: box.kind.webName)
            }
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .frame(height: 40)
            if !web { Hairline() }
            if web, auth.state == .signingIn {
                HStack(spacing: 9) {
                    Image(systemName: "person.crop.circle.badge.checkmark")
                        .font(.system(size: 13))
                        .foregroundStyle(tint)
                    Text(box.kind == .codex ? "Sign in to ChatGPT for \(box.name) on this page."
                                            : "Approve Claude for \(box.name) on this page.")
                        .fontWeight(.medium)
                        .foregroundStyle(Theme.text)
                    Text("You'll be taken back to GBox's chat automatically.")
                        .foregroundStyle(Theme.dim)
                        .lineLimit(1)
                    Spacer()
                    if box.kind == .codex, let link = auth.signInURL {
                        // The same sign-in, finished in your own browser, if the page won't work in here.
                        Button("Use my browser instead") { NSWorkspace.shared.open(link) }
                            .buttonStyle(TextLinkStyle())
                            .help("Opens this sign-in in your default browser. Check it is the account you want for this box.")
                    }
                    Button("Cancel") { store.cancelEngineSignIn(box) }
                        .buttonStyle(TextLinkStyle())
                }
                .font(.system(size: 12.5))
                .padding(.horizontal, 16)
                .frame(height: 36)
                .background(Theme.raised)
            }
            ZStack {
                // claude.ai stays mounted so a page is never reloaded by a tab switch.
                ChatView(controller: controller, box: box, quiet: auth.state == .signingIn)
                    .opacity(web ? 1 : 0)
                    .allowsHitTesting(web)
                if let mode = tab.engineMode {
                    EnginePane(box: box, mode: mode)
                        .id(mode)
                        .transition(.opacity)
                } else if tab == .overview {
                    DetailView(box: box)
                        .transition(.opacity)
                }
            }
        }
        .background(alignment: .topLeading) {
            ZStack(alignment: .topLeading) {
                surface
                if !web {
                    // The box's own light, falling faintly across the top of the stage.
                    LinearGradient(colors: [tint.opacity(0.085), tint.opacity(0.02), .clear], startPoint: .top, endPoint: .bottom)
                        .frame(height: 260)
                        .allowsHitTesting(false)
                }
                // Continue the page's own sidebar column up through the strip.
                if web, let side = controller.pageSideColor, controller.pageSplit > 0 {
                    side.frame(width: controller.pageSplit, height: 40)
                }
            }
        }
        .animation(.easeOut(duration: 0.15), value: tab)
        .animation(.easeOut(duration: 0.3), value: controller.pageIsLight)
    }
}

private struct TabSwitch: View {
    @Binding var selection: BoxTab
    let tint: Color
    let ink: Ink
    var site = "claude.ai"
    @Namespace private var pill

    var body: some View {
        HStack(spacing: 1) {
            segment(.chat, "Chat", "bubble.left.fill", "⌘1")
            segment(.code, "Code", "chevron.left.forwardslash.chevron.right", "⌘2")
            segment(.web, site, "globe", "⌘3")
            segment(.overview, "Overview", "square.grid.2x2.fill", "⌘4")
        }
        .padding(2)
        .background(ink.fill.opacity(0.055), in: RoundedRectangle(cornerRadius: Radius.row, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.row, style: .continuous).strokeBorder(ink.fill.opacity(0.05), lineWidth: 1))
        .animation(Motion.snap, value: selection)
    }

    private func segment(_ tab: BoxTab, _ title: String, _ symbol: String, _ key: String) -> some View {
        let active = selection == tab
        return Button {
            selection = tab
        } label: {
            HStack(spacing: 6) {
                Image(systemName: symbol)
                    .font(.system(size: 10))
                    .foregroundStyle(active ? tint : ink.faint)
                Text(title)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(active ? ink.primary : ink.secondary)
            }
            .padding(.horizontal, 11)
            .frame(height: 24)
            .background {
                // One pill, which slides to the tab you pick.
                if active {
                    RoundedRectangle(cornerRadius: Radius.s, style: .continuous)
                        .fill(ink.fill.opacity(0.13))
                        .overlay(RoundedRectangle(cornerRadius: Radius.s, style: .continuous)
                            .strokeBorder(LinearGradient(colors: [ink.fill.opacity(0.16), ink.fill.opacity(0.03)],
                                                         startPoint: .top, endPoint: .bottom), lineWidth: 1))
                        .shadow(color: .black.opacity(0.22), radius: 3, y: 1)
                        .matchedGeometryEffect(id: "pill", in: pill)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help("\(title)  \(key)")
    }
}
