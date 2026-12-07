import LocalAuthentication

/// Touch ID as a second way past a box's PIN. GBox never sees the fingerprint;
/// macOS only reports whether one enrolled on this Mac matched.
enum Biometrics {
    /// Touch ID is set up and usable right now (false with the lid closed, for instance).
    static var available: Bool {
        let context = LAContext()
        var error: NSError?
        return context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
            && context.biometryType == .touchID
    }

    /// Shows the system Touch ID prompt. `reason` completes "GBox is trying to …".
    static func confirm(_ reason: String) async -> Bool {
        let context = LAContext()
        // No Mac-password fallback: the fallback for a box is its own PIN.
        context.localizedFallbackTitle = ""
        context.localizedCancelTitle = "Use PIN"
        do {
            return try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)
        } catch {
            return false
        }
    }
}
