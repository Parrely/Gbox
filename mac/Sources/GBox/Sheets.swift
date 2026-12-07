import SwiftUI

// MARK: PIN entry

struct PINField: View {
    @Binding var pin: String
    var placeholder = "PIN"
    var tint: Color = Theme.azure
    var autofocus = true
    var onSubmit: () -> Void = {}
    @FocusState private var focused: Bool

    var body: some View {
        SecureField(placeholder, text: $pin)
            .textFieldStyle(.plain)
            .font(.system(size: 17, weight: .semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(Theme.text)
            .padding(.horizontal, 12)
            .frame(height: 42)
            .background(Color.black.opacity(0.22), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.m, style: .continuous)
                .strokeBorder(focused ? tint.opacity(0.8) : Color.white.opacity(0.1), lineWidth: 1))
            .shadow(color: tint.opacity(focused ? 0.28 : 0), radius: 10)
            .animation(.easeOut(duration: 0.2), value: focused)
            .focused($focused)
            .onSubmit(onSubmit)
            .onChange(of: pin) { _, new in
                let digits = String(new.filter { $0.isASCII && $0.isNumber }.prefix(12))
                if digits != new { pin = digits }
            }
            .onAppear {
                if autofocus { DispatchQueue.main.async { focused = true } }
            }
    }
}

/// The line under a PIN field: a wrong-PIN note, or the cool-down after too many tries.
struct PINStatus: View {
    @EnvironmentObject private var store: BoxStore
    let wrong: Bool
    let wrongText: String

    var body: some View {
        if let until = store.lockoutUntil, until > Date() {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                Text("Too many tries. Try again in \(max(1, Int(until.timeIntervalSince(context.date).rounded(.up)))) s")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.warn)
            }
        } else if wrong {
            Text(wrongText)
                .font(.system(size: 12))
                .foregroundStyle(Theme.danger)
        } else {
            Color.clear
        }
    }
}

struct Shake: GeometryEffect {
    var animatableData: CGFloat
    func effectValue(size: CGSize) -> ProjectionTransform {
        ProjectionTransform(CGAffineTransform(translationX: 7 * sin(animatableData * .pi * 4), y: 0))
    }
}

/// "Use Touch ID", with the system's fingerprint glyph.
struct TouchIDButton: View {
    var tint: Color
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Image(systemName: "touchid")
                    .font(.system(size: 15))
                Text("Use Touch ID")
            }
        }
        .buttonStyle(TextLinkStyle(color: tint))
    }
}

// MARK: Unlock by PIN

/// Unlocks whichever box a PIN belongs to. This is the only way to a hidden box.
struct UnlockSheet: View {
    @EnvironmentObject private var store: BoxStore
    @Environment(\.dismiss) private var dismiss
    @State private var pin = ""
    @State private var wrong = false
    @State private var attempts = 0
    @State private var noTouchMatch = false

    var body: some View {
        VStack(spacing: 0) {
            Image(systemName: "lock.fill")
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(Theme.text)
                .frame(width: 46, height: 46)
                .surface(Radius.l, fill: 0.06)
            Text("Unlock a box")
                .font(.system(size: 18, weight: .semibold))
                .tracking(-0.4)
                .foregroundStyle(Theme.text)
                .padding(.top, 14)
            Text(store.touchIDAvailable ? "Enter a box's PIN, or use Touch ID." : "Enter a box's PIN to unlock it.")
                .font(.system(size: 13))
                .foregroundStyle(Theme.dim)
                .padding(.top, 4)
            PINField(pin: $pin, onSubmit: submit)
                .frame(width: 200)
                .modifier(Shake(animatableData: CGFloat(attempts)))
                .padding(.top, 20)
            PINStatus(wrong: wrong || noTouchMatch,
                      wrongText: noTouchMatch ? "No locked box opens with Touch ID" : "No locked box uses that PIN")
                .frame(height: 18)
                .padding(.top, 10)
            HStack(spacing: 10) {
                Button("Cancel") { dismiss() }
                    .buttonStyle(OutlineButtonStyle())
                    .keyboardShortcut(.cancelAction)
                Button("Unlock", action: submit)
                    .buttonStyle(PrimaryButtonStyle(hex: "35E0A1"))
                    .disabled(pin.count < 4)
            }
            .padding(.top, 10)
            // Offered on every Mac with Touch ID, so the button itself says nothing about hidden boxes.
            if store.touchIDAvailable {
                TouchIDButton(tint: Theme.mint) {
                    Task {
                        switch await store.unlockAnyWithTouchID() {
                        case .unlocked: dismiss()
                        case .nothing: noTouchMatch = true
                        case .cancelled: break
                        }
                    }
                }
                .padding(.top, 16)
            }
        }
        .padding(28)
        .frame(width: 340)
        .frosted()
        .preferredColorScheme(.dark)
        .onChange(of: pin) { _, _ in wrong = false; noTouchMatch = false }
    }

    private func submit() {
        guard pin.count >= 4 else { return }
        if store.unlockAny(pin: pin) {
            dismiss()
        } else {
            pin = ""
            wrong = true
            withAnimation(.linear(duration: 0.35)) { attempts += 1 }
        }
    }
}

// MARK: Create / edit

struct BoxEditorSheet: View {
    @EnvironmentObject private var store: BoxStore
    @Environment(\.dismiss) private var dismiss
    let mode: EditorMode

    @State private var name = ""
    @State private var suite: Suite = .claude
    @State private var colorHex = Theme.palette[0].hex
    @State private var symbol: String?
    @State private var letters = ""
    @State private var formHeight: CGFloat = 0
    @FocusState private var lettersFocused: Bool
    @State private var requirePIN = false
    @State private var pin = ""
    @State private var hideWhenLocked = false
    @State private var useTouchID = false
    @FocusState private var nameFocused: Bool

    private var editing: BoxProfile? {
        if case .edit(let box) = mode { return box }
        return nil
    }
    private var hadPIN: Bool { editing?.hasPIN ?? false }
    private var cleanName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var glyph: String? {
        if let symbol { return "sf:" + symbol }
        let clean = BoxProfile.cleanLetters(letters)
        return clean.isEmpty ? nil : clean
    }
    private var preview: BoxProfile {
        var box = BoxProfile(name: cleanName.isEmpty ? "?" : cleanName, colorHex: colorHex, slug: "")
        box.glyph = glyph
        return box
    }
    private var customColour: Bool { !Theme.palette.contains { $0.hex == colorHex } }
    /// Room for the form on this screen; past it the form scrolls.
    private var formRoom: CGFloat {
        let screen = NSScreen.main?.visibleFrame.height ?? 800
        return max(260, screen - 250)
    }

    private func swatch(_ hex: String, name: String) -> some View {
        Circle()
            .fill(LinearGradient(colors: [Theme.shade(hex, 0.18), Color(hex: hex), Theme.shade(hex, -0.2)],
                                 startPoint: .top, endPoint: .bottom))
            .frame(width: 22, height: 22)
            .overlay(Circle().strokeBorder(Color.white.opacity(0.28), lineWidth: 0.5))
            .shadow(color: Color(hex: hex).opacity(colorHex == hex ? 0.6 : 0), radius: 7)
            .overlay(Circle().strokeBorder(Color.white.opacity(colorHex == hex ? 0.9 : 0), lineWidth: 1.5).padding(-3.5))
            .scaleEffect(colorHex == hex ? 1.06 : 1)
            .animation(Motion.snap, value: colorHex)
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
            .onTapGesture { colorHex = hex }
            .help(name)
            .accessibilityLabel(name)
            .accessibilityAddTraits(colorHex == hex ? [.isButton, .isSelected] : .isButton)
    }

    /// Any colour at all, from the Mac's colour picker.
    private var customSwatch: some View {
        Circle()
            .fill(AngularGradient(colors: [.red, .yellow, .green, .cyan, .blue, .purple, .red], center: .center))
            .frame(width: 22, height: 22)
            .overlay {
                if customColour {
                    Circle().fill(Color(hex: colorHex)).padding(4)
                } else {
                    Circle().fill(Color(hex: "1C1C1F")).padding(4)
                    Image(systemName: "plus").font(.system(size: 8, weight: .bold)).foregroundStyle(Theme.text)
                }
            }
            .overlay(Circle().strokeBorder(Color.white.opacity(customColour ? 0.9 : 0), lineWidth: 1.5).padding(-3.5))
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
            .onTapGesture {
                ColourPanel.shared.open(start: colorHex) { colorHex = $0 }
            }
            .help("Pick any colour")
            .accessibilityLabel("Custom colour")
            .accessibilityAddTraits(.isButton)
    }

    private func glyphCell(_ option: String, name: String) -> some View {
        let chosen = symbol == option
        let tint = Color(hex: colorHex)
        return Image(systemName: option)
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(chosen ? Theme.ink(on: colorHex) : Theme.dim)
            .frame(width: 28, height: 28)
            .background(chosen ? tint : Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Color.white.opacity(chosen ? 0.3 : 0.06), lineWidth: 0.5))
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
            .onTapGesture { withAnimation(Motion.snap) { symbol = chosen ? nil : option } }
            .help(name)
            .accessibilityLabel(name + " icon")
            .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : .isButton)
    }

    /// Your own one or two characters for the tile; empty means the name's first letter.
    private var lettersCell: some View {
        let chosen = symbol == nil
        let tint = Color(hex: colorHex)
        return TextField(preview.initial, text: $letters)
            .textFieldStyle(.plain)
            .multilineTextAlignment(.center)
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(Theme.text)
            .focused($lettersFocused)
            .frame(width: 28, height: 28)
            .background(Color.black.opacity(0.25), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(chosen ? tint.opacity(0.85) : Color.white.opacity(0.1), lineWidth: chosen ? 1.25 : 0.5))
            .frame(maxWidth: .infinity)
            .onChange(of: letters) { _, typed in
                let clean = String(typed.prefix(2))
                if clean != typed { letters = clean }
                if !typed.isEmpty { symbol = nil }
            }
            .onChange(of: lettersFocused) { _, on in if on { symbol = nil } }
            .onSubmit(commit)
            .help("Type one or two letters, or an emoji. Empty uses the name's first letter.")
            .accessibilityLabel("Tile letters")
    }

    /// One of the two AI suites a new box can run.
    private func suiteCard(_ option: Suite) -> some View {
        let chosen = suite == option
        let tint = Color(hex: colorHex)
        return Button {
            withAnimation(Motion.snap) { suite = option }
        } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    SuiteMark(suite: option, size: 24, dimmed: !chosen)
                    Text(option.name)
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(chosen ? Theme.text : Theme.dim)
                    Spacer(minLength: 0)
                    Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 13))
                        .foregroundStyle(chosen ? tint : Theme.faint.opacity(0.6))
                }
                Text(option.pitch)
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.dim)
                    .lineSpacing(1.5)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(11)
            .frame(maxWidth: .infinity, minHeight: 80, alignment: .topLeading)
            .background(Color.black.opacity(chosen ? 0.3 : 0.18), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.m, style: .continuous)
                .strokeBorder(chosen ? tint.opacity(0.7) : Color.white.opacity(0.08), lineWidth: 1))
            .shadow(color: tint.opacity(chosen ? 0.16 : 0), radius: 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(option.name) box")
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
    private var previewCommand: String {
        let taken = Set(store.boxes.filter { $0.id != editing?.id }.map(\.slug))
        return "gbox-" + Slug.make(from: cleanName, taken: taken)
    }
    private var pinOK: Bool {
        if !requirePIN { return true }
        if hadPIN && pin.isEmpty { return true }
        return PIN.isValid(pin)
    }
    private var canSave: Bool { !cleanName.isEmpty && pinOK }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 14) {
                BoxAvatar(box: preview, size: 46)
                VStack(alignment: .leading, spacing: 3) {
                    Text(editing == nil ? "New box" : "Edit box")
                        .font(.system(size: 18, weight: .semibold))
                        .tracking(-0.4)
                        .foregroundStyle(Theme.text)
                    Text(editing == nil
                         ? "A separate \(suite.name) with its own sign-in and data."
                         : "Renaming keeps the box's sign-in and data.")
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.dim)
                }
            }
            .padding(.bottom, 22)

            ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: 0) {
            if editing == nil {
                label("Runs")
                HStack(spacing: 10) {
                    suiteCard(.claude)
                    suiteCard(.codex)
                }
                .padding(.bottom, 18)
            }

            label("Name")
            TextField("Work, Personal, Client…", text: $name)
                .textFieldStyle(.plain)
                .font(.system(size: 14))
                .foregroundStyle(Theme.text)
                .padding(.horizontal, 12)
                .frame(height: 36)
                .background(Color.black.opacity(0.22), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Radius.m, style: .continuous)
                    .strokeBorder(nameFocused ? Color(hex: colorHex).opacity(0.8) : Color.white.opacity(0.1), lineWidth: 1))
                .shadow(color: Color(hex: colorHex).opacity(nameFocused ? 0.28 : 0), radius: 10)
                .animation(.easeOut(duration: 0.2), value: nameFocused)
                .focused($nameFocused)
                .onSubmit(commit)
            Group {
                if cleanName.isEmpty {
                    Text(" ")
                } else {
                    Text("Terminal command: ").foregroundStyle(Theme.faint)
                        + Text(previewCommand).font(.system(size: 11.5, design: .monospaced)).foregroundStyle(Theme.dim)
                }
            }
            .font(.system(size: 11.5))
            .padding(.top, 7)
            .padding(.bottom, 14)

            label("Color")
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 12), spacing: 11) {
                ForEach(Theme.palette) { swatch($0.hex, name: $0.name) }
                customSwatch
            }
            .padding(.vertical, 4)
            .padding(.bottom, 16)

            label("Icon")
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 12), spacing: 6) {
                lettersCell
                ForEach(Theme.glyphs, id: \.symbol) { glyphCell($0.symbol, name: $0.name) }
            }
            .padding(.bottom, 20)

            label("Privacy")
            VStack(alignment: .leading, spacing: 0) {
                Toggle(isOn: $requirePIN.animation(.easeOut(duration: 0.18))) {
                    optionText("Require a PIN", "Asked for whenever you open or switch to this box.")
                }
                .toggleStyle(.switch)
                .controlSize(.small)
                .tint(Color(hex: colorHex))
                if requirePIN {
                    PINField(pin: $pin, placeholder: hadPIN ? "New PIN (optional)" : "4 to 12 digits",
                             tint: Color(hex: colorHex), autofocus: false, onSubmit: commit)
                        .frame(width: 210)
                        .padding(.top, 12)
                    if store.touchIDAvailable || useTouchID {
                        Hairline().padding(.vertical, 14)
                        Toggle(isOn: $useTouchID) {
                            optionText("Unlock with Touch ID",
                                       "Your fingerprint opens this box as well as its PIN. So does any other fingerprint set up on this Mac.")
                        }
                        .toggleStyle(.switch)
                        .controlSize(.small)
                        .tint(Color(hex: colorHex))
                    }
                    Hairline().padding(.vertical, 14)
                    Toggle(isOn: $hideWhenLocked) {
                        optionText("Hide this box when locked",
                                   "It vanishes from GBox, the menu bar and Terminal until it's unlocked under “Unlock a box”.")
                    }
                    .toggleStyle(.switch)
                    .controlSize(.small)
                    .tint(Color(hex: colorHex))
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .surface(Radius.m, fill: 0.035)
            }
            // Room for focus glows, which the scroll area would otherwise cut off.
            .padding(.horizontal, 14)
            .padding(.vertical, 2)
            .background(GeometryReader { space in
                Color.clear
                    .onAppear { formHeight = space.size.height }
                    .onChange(of: space.size.height) { _, tall in formHeight = tall }
            })
            }
            .scrollIndicators(formHeight > formRoom ? .automatic : .never)
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: formHeight > 0 ? min(formHeight, formRoom) : nil)
            .padding(.horizontal, -14)

            HStack(spacing: 10) {
                Spacer()
                Button("Cancel") { dismiss() }
                    .buttonStyle(OutlineButtonStyle())
                    .keyboardShortcut(.cancelAction)
                Button(editing == nil ? "Create box" : "Save", action: commit)
                    .buttonStyle(PrimaryButtonStyle(hex: colorHex))
                    .keyboardShortcut(.defaultAction)
                    .disabled(!canSave)
            }
            .padding(.top, 22)
        }
        .padding(26)
        .frame(width: 440)
        .frosted()
        .preferredColorScheme(.dark)
        .onDisappear { ColourPanel.shared.close() }
        .onAppear {
            if let editing {
                name = editing.name
                colorHex = editing.colorHex
                symbol = editing.symbol
                if editing.symbol == nil, editing.glyph != nil { letters = editing.letters }
                requirePIN = editing.hasPIN
                hideWhenLocked = editing.isHidden
                useTouchID = editing.usesTouchID
            } else {
                // Start on a color no other box uses, so boxes are easy to tell apart.
                let used = Set(store.visibleBoxes.map(\.colorHex))
                colorHex = Theme.palette.first { !used.contains($0.hex) }?.hex ?? Theme.palette[0].hex
            }
            DispatchQueue.main.async { nameFocused = true }
        }
    }

    private func label(_ text: String) -> some View {
        Text(text)
            .eyebrow()
            .padding(.bottom, 8)
    }

    private func optionText(_ title: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(Theme.text)
            Text(detail)
                .font(.system(size: 11.5))
                .foregroundStyle(Theme.dim)
                .lineSpacing(1.5)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.trailing, 8)
    }

    private func commit() {
        guard canSave else { return }
        if let editing {
            let change: PINChange = requirePIN ? (pin.isEmpty ? .keep : .set(pin)) : (hadPIN ? .remove : .keep)
            store.update(editing, name: cleanName, colorHex: colorHex, pin: change,
                         hidden: requirePIN && hideWhenLocked, touchID: requirePIN && useTouchID, glyph: .some(glyph))
        } else {
            store.addBox(name: cleanName, colorHex: colorHex, suite: suite, pin: requirePIN ? pin : nil,
                         hidden: requirePIN && hideWhenLocked, touchID: requirePIN && useTouchID, glyph: glyph)
        }
        dismiss()
    }
}

/// The Mac's colour picker, feeding one box's colour while its editor is open.
@MainActor
final class ColourPanel: NSObject {
    static let shared = ColourPanel()
    private var pick: ((String) -> Void)?

    func open(start: String, pick: @escaping (String) -> Void) {
        let panel = NSColorPanel.shared
        self.pick = nil
        panel.showsAlpha = false
        panel.isContinuous = true
        panel.color = NSColor(Color(hex: start))
        panel.setTarget(self)
        panel.setAction(#selector(changed(_:)))
        self.pick = pick
        panel.orderFront(nil)
    }

    func close() {
        guard pick != nil else { return }
        pick = nil
        NSColorPanel.shared.setTarget(nil)
        NSColorPanel.shared.setAction(nil)
        NSColorPanel.shared.close()
    }

    @objc private func changed(_ sender: NSColorPanel) {
        pick?(Theme.legible(sender.color))
    }
}

// MARK: First sign-in guard

/// Shown before a box's first sign-in when another Claude is running, so the
/// sign-in link from the browser can only land in the box being signed in.
struct SignInGuardSheet: View {
    @EnvironmentObject private var store: BoxStore
    @Environment(\.dismiss) private var dismiss
    let box: BoxProfile

    var body: some View {
        let others = store.othersRunning(besides: box)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 14) {
                BoxAvatar(box: box, size: 46)
                VStack(alignment: .leading, spacing: 3) {
                    Text("Sign in to \(box.name) on its own")
                        .font(.system(size: 18, weight: .semibold))
                        .tracking(-0.4)
                        .foregroundStyle(Theme.text)
                    Text("The safest way to keep accounts apart.")
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.dim)
                }
            }
            .padding(.bottom, 18)

            Text("Claude finishes sign-in by sending a link from your browser back to the app. With more than one Claude open, macOS may hand that link to the wrong one. Closing the others first makes sure this account lands in \(box.name) and nowhere else.")
                .font(.system(size: 13))
                .foregroundStyle(Theme.dim)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 16)

            VStack(alignment: .leading, spacing: 8) {
                Text("OPEN RIGHT NOW")
                    .font(.system(size: 10.5, weight: .semibold))
                    .kerning(0.8)
                    .foregroundStyle(Theme.faint)
                ForEach(Array(others.enumerated()), id: \.offset) { _, name in
                    HStack(spacing: 8) {
                        Circle().fill(Theme.ok).frame(width: 6, height: 6)
                        Text(name).font(.system(size: 13)).foregroundStyle(Theme.text)
                    }
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.white.opacity(0.04), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))

            Text("Reopen them as soon as you're signed in. This only matters for a box's first sign-in.")
                .font(.system(size: 12))
                .foregroundStyle(Theme.faint)
                .lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 12)

            HStack(spacing: 10) {
                Button("Open anyway") {
                    dismiss()
                    store.launch(box)
                }
                .buttonStyle(TextLinkStyle())
                Spacer()
                Button("Cancel") { dismiss() }
                    .buttonStyle(OutlineButtonStyle())
                    .keyboardShortcut(.cancelAction)
                Button("Close others & open") {
                    dismiss()
                    store.closeOthersAndOpen(box)
                }
                .buttonStyle(PrimaryButtonStyle(hex: box.colorHex))
                .keyboardShortcut(.defaultAction)
            }
            .padding(.top, 22)
        }
        .padding(26)
        .frame(width: 470)
        .frosted()
        .preferredColorScheme(.dark)
    }
}
