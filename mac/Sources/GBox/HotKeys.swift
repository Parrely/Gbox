import AppKit
import Carbon.HIToolbox

/// Global ⌃⌘1…⌃⌘9 shortcuts. Uses Carbon hot keys, which need no extra permissions.
final class HotKeyCenter {
    static let shared = HotKeyCenter()

    private var refs: [EventHotKeyRef] = []
    private var handlerInstalled = false
    fileprivate var action: ((Int) -> Void)?

    private let keyCodes = [kVK_ANSI_1, kVK_ANSI_2, kVK_ANSI_3, kVK_ANSI_4, kVK_ANSI_5,
                            kVK_ANSI_6, kVK_ANSI_7, kVK_ANSI_8, kVK_ANSI_9]

    func register(count: Int, action: @escaping (Int) -> Void) {
        for ref in refs { UnregisterEventHotKey(ref) }
        refs.removeAll()
        self.action = action

        if !handlerInstalled {
            var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard),
                                     eventKind: UInt32(kEventHotKeyPressed))
            InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
                var hotKey = EventHotKeyID()
                GetEventParameter(event, EventParamName(kEventParamDirectObject),
                                  EventParamType(typeEventHotKeyID), nil,
                                  MemoryLayout<EventHotKeyID>.size, nil, &hotKey)
                let index = Int(hotKey.id)
                DispatchQueue.main.async { HotKeyCenter.shared.action?(index) }
                return noErr
            }, 1, &spec, nil, nil)
            handlerInstalled = true
        }

        for i in 0..<min(count, keyCodes.count) {
            var ref: EventHotKeyRef?
            let id = EventHotKeyID(signature: OSType(0x4742_4F58), id: UInt32(i))  // 'GBOX'
            let status = RegisterEventHotKey(UInt32(keyCodes[i]), UInt32(controlKey | cmdKey), id,
                                             GetApplicationEventTarget(), 0, &ref)
            if status == noErr, let ref { refs.append(ref) }
        }
    }
}
