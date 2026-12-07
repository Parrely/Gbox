//! The parts of GBox that only Windows can do: who may read a folder, Windows Hello, whether the PC is
//! locked, bringing another app's window forward.
//!
//! Reading a folder's permissions comes down to one piece of text (its SDDL), and the judgement of that
//! text is plain code that is tested on any machine. The calls into Windows themselves are below it.

/// Accounts that may always reach a box's folder: the system itself, this PC's administrators,
/// whoever owns the folder, and the placeholder Windows uses for "whoever creates a file here".
const ALWAYS: [&str; 6] = ["SY", "BA", "OW", "CO", "S-1-5-18", "S-1-5-32-544"];

/// True when a folder's permissions (as SDDL) let anyone in besides this account and the system.
/// A folder with no access list at all is open to everyone; an empty list lets nobody in.
pub fn sddl_is_open(sddl: &str, own_sid: &str) -> bool {
    let Some(at) = sddl.find("D:") else { return true };
    let mut dacl = &sddl[at + 2..];
    // The list ends where the audit list begins.
    if let Some(end) = dacl.find("S:") {
        // "S:" also appears inside SIDs ("S-1-…" never contains a colon, so a bare "S:" is the next section).
        dacl = &dacl[..end];
    }
    for entry in dacl.split('(').skip(1) {
        let Some(body) = entry.split(')').next() else { continue };
        let fields: Vec<&str> = body.split(';').collect();
        if fields.len() < 6 { continue; }
        // Only entries that allow something matter; a deny entry can't open a folder.
        if !matches!(fields[0], "A" | "XA" | "OA" | "ZA") { continue; }
        let who = fields[5];
        if ALWAYS.contains(&who) || who.eq_ignore_ascii_case(own_sid) { continue; }
        return true;
    }
    // "No access control" is Windows' way of writing a missing list, which lets everyone in.
    dacl.contains("NO_ACCESS_CONTROL")
}

/// The access list GBox gives a box's folder: this account, the system and administrators, and nothing inherited.
pub fn private_sddl(own_sid: &str, folder: bool) -> String {
    // A folder passes its list on to what is made inside it; a file has nothing to pass on.
    let flags = if folder { "OICI" } else { "" };
    format!("D:PAI(A;{flags};FA;;;SY)(A;{flags};FA;;;BA)(A;{flags};FA;;;{own_sid})")
}

#[cfg(windows)]
mod api {
    use std::path::Path;
    use windows::core::{HSTRING, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, LocalFree, HANDLE, HLOCAL, HWND, LPARAM, WPARAM};
    use windows::Win32::Security::Authorization::{
        ConvertSecurityDescriptorToStringSecurityDescriptorW, ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        GetNamedSecurityInfoW, SetNamedSecurityInfoW, SE_FILE_OBJECT,
    };
    use windows::Win32::Security::{
        GetSecurityDescriptorDacl, GetTokenInformation, TokenUser, ACL, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION,
        PSECURITY_DESCRIPTOR, TOKEN_QUERY, TOKEN_USER,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    fn wide(path: &Path) -> HSTRING { HSTRING::from(path.as_os_str()) }

    unsafe fn take(text: PWSTR) -> Option<String> {
        if text.is_null() { return None; }
        let out = text.to_string().ok();
        LocalFree(Some(HLOCAL(text.0 as _)));
        out
    }

    /// This Windows account, as the text Windows writes it in an access list ("S-1-5-21-…").
    pub fn own_sid() -> Option<String> {
        static OWN: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
        OWN.get_or_init(|| unsafe {
            let mut token = HANDLE::default();
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).ok()?;
            let mut needed = 0u32;
            let _ = GetTokenInformation(token, TokenUser, None, 0, &mut needed);
            let mut buffer = vec![0u8; needed as usize];
            let read = GetTokenInformation(token, TokenUser, Some(buffer.as_mut_ptr() as _), needed, &mut needed);
            let _ = CloseHandle(token);
            read.ok()?;
            let user = &*(buffer.as_ptr() as *const TOKEN_USER);
            let mut text = PWSTR::null();
            ConvertSidToStringSidW(user.User.Sid, &mut text).ok()?;
            take(text)
        }).clone()
    }

    /// A folder's access list as text.
    pub fn sddl(dir: &Path) -> Option<String> {
        unsafe {
            let mut descriptor = PSECURITY_DESCRIPTOR::default();
            let status = GetNamedSecurityInfoW(&wide(dir), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, None, None, None, None, &mut descriptor);
            if status.is_err() || descriptor.is_invalid() { return None; }
            let mut text = PWSTR::null();
            let converted = ConvertSecurityDescriptorToStringSecurityDescriptorW(descriptor, 1, DACL_SECURITY_INFORMATION, &mut text, None);
            LocalFree(Some(HLOCAL(descriptor.0)));
            converted.ok()?;
            take(text)
        }
    }

    pub fn is_open(dir: &Path) -> bool {
        // When the list can't be read at all, say so rather than assume the best.
        match (sddl(dir), own_sid()) {
            (Some(text), Some(own)) => super::sddl_is_open(&text, &own),
            _ => true,
        }
    }

    /// Replaces the folder's access list with one for this account alone. Files inside inherit it.
    pub fn make_private(dir: &Path) {
        let Some(own) = own_sid() else { return };
        unsafe {
            let mut descriptor = PSECURITY_DESCRIPTOR::default();
            let wanted = HSTRING::from(super::private_sddl(&own, dir.is_dir()));
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(&wanted, 1, &mut descriptor, None).is_err() { return; }
            let mut present = windows::core::BOOL(0);
            let mut defaulted = windows::core::BOOL(0);
            let mut dacl: *mut ACL = std::ptr::null_mut();
            if GetSecurityDescriptorDacl(descriptor, &mut present, &mut dacl, &mut defaulted).is_ok() && present.as_bool() && !dacl.is_null() {
                let _ = SetNamedSecurityInfoW(&wide(dir), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                                              None, None, Some(dacl as *const ACL), None);
            }
            LocalFree(Some(HLOCAL(descriptor.0)));
        }
    }

    /// Tells running programs (Explorer, so new terminals) that this account's environment changed.
    pub fn announce_environment_change() {
        use windows::Win32::UI::WindowsAndMessaging::{SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE};
        let name: Vec<u16> = "Environment".encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, WPARAM(0), LPARAM(name.as_ptr() as isize), SMTO_ABORTIFHUNG, 3000, None);
        }
    }

    /// True while this Windows session is locked (the lock screen is up).
    pub fn session_locked() -> bool {
        use windows::Win32::System::RemoteDesktop::{WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK};
        unsafe {
            let mut buffer = PWSTR::null();
            let mut size = 0u32;
            if WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut buffer, &mut size).is_err() || buffer.is_null() { return false; }
            let locked = if size as usize >= std::mem::size_of::<WTSINFOEXW>() {
                let info = &*(buffer.0 as *const WTSINFOEXW);
                info.Level == 1 && info.Data.WTSInfoExLevel1.SessionFlags as u32 == WTS_SESSIONSTATE_LOCK
            } else { false };
            WTSFreeMemory(buffer.0 as _);
            locked
        }
    }

    /// True when Windows Hello (fingerprint, face or the Hello PIN) is set up on this PC.
    pub fn hello_available() -> bool {
        use windows::Security::Credentials::UI::{UserConsentVerifier, UserConsentVerifierAvailability};
        UserConsentVerifier::CheckAvailabilityAsync().and_then(|ask| ask.join())
            .map(|answer| answer == UserConsentVerifierAvailability::Available).unwrap_or(false)
    }

    /// Asks Windows Hello to confirm it is really this person. Blocks until they answer; call it off the main thread.
    pub fn hello_confirm(window: isize, reason: &str) -> bool {
        use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier};
        use windows::Win32::System::WinRT::IUserConsentVerifierInterop;
        use windows_future::IAsyncOperation;
        let message = HSTRING::from(reason);
        let ask = || -> windows::core::Result<UserConsentVerificationResult> {
            // The prompt belongs to GBox's window, so it appears in front of it.
            let interop = windows::core::factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
            let pending: IAsyncOperation<UserConsentVerificationResult> = unsafe { interop.RequestVerificationForWindowAsync(HWND(window as _), &message)? };
            pending.join()
        };
        ask().map(|answer| answer == UserConsentVerificationResult::Verified).unwrap_or(false)
    }

    /// The files someone copied in File Explorer (CF_HDROP). Nothing else on the clipboard is looked at.
    pub fn clipboard_files() -> Vec<std::path::PathBuf> {
        use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard};
        use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};
        const CF_HDROP: u32 = 15;
        let mut out = Vec::new();
        unsafe {
            if IsClipboardFormatAvailable(CF_HDROP).is_err() || OpenClipboard(None).is_err() { return out; }
            if let Ok(handle) = GetClipboardData(CF_HDROP) {
                let drop = HDROP(handle.0);
                let count = DragQueryFileW(drop, u32::MAX, None);
                for index in 0..count.min(500) {
                    let length = DragQueryFileW(drop, index, None) as usize;
                    let mut name = vec![0u16; length + 1];
                    let written = DragQueryFileW(drop, index, Some(&mut name)) as usize;
                    if written > 0 { out.push(std::path::PathBuf::from(String::from_utf16_lossy(&name[..written.min(length)]))); }
                }
            }
            let _ = CloseClipboard();
        }
        out
    }

    /// Brings another program's main window to the front.
    pub fn activate(pid: u32) {
        use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindow, GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow, ShowWindow, GW_OWNER, SW_RESTORE};
        struct Search { pid: u32, found: Option<HWND> }
        unsafe extern "system" fn each(window: HWND, parameter: LPARAM) -> windows::core::BOOL {
            let search = &mut *(parameter.0 as *mut Search);
            let mut owner = 0u32;
            GetWindowThreadProcessId(window, Some(&mut owner));
            let top_level = GetWindow(window, GW_OWNER).map(|w| w.is_invalid()).unwrap_or(true);
            if owner == search.pid && IsWindowVisible(window).as_bool() && top_level {
                search.found = Some(window);
                return windows::core::BOOL(0);
            }
            windows::core::BOOL(1)
        }
        let mut search = Search { pid, found: None };
        unsafe {
            let _ = EnumWindows(Some(each), LPARAM(&mut search as *mut Search as isize));
            if let Some(window) = search.found {
                if IsIconic(window).as_bool() { let _ = ShowWindow(window, SW_RESTORE); }
                let _ = SetForegroundWindow(window);
            }
        }
    }
}

#[cfg(windows)]
pub use api::*;

#[cfg(test)]
mod tests {
    use super::*;

    const ME: &str = "S-1-5-21-1111111111-2222222222-3333333333-1001";

    #[test]
    fn a_private_folder_reads_as_private() {
        assert!(!sddl_is_open(&private_sddl(ME, true), ME));
        assert!(!sddl_is_open(&private_sddl(ME, false), ME));
        // What a folder under %LOCALAPPDATA% normally inherits.
        assert!(!sddl_is_open(&format!("D:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;{ME})"), ME));
        assert!(!sddl_is_open(&format!("O:{ME}G:{ME}D:PAI(A;OICI;FA;;;{ME})(A;OICIIO;GA;;;CO)S:AI(AU;SA;FA;;;WD)"), ME));
    }

    #[test]
    fn a_folder_others_can_read_is_caught() {
        // Users, Everyone, Authenticated Users, and another person's account.
        for who in ["BU", "WD", "AU", "S-1-5-21-1111111111-2222222222-3333333333-1002"] {
            assert!(sddl_is_open(&format!("D:AI(A;OICIID;FA;;;SY)(A;OICIID;0x1200a9;;;{who})(A;OICIID;FA;;;{ME})"), ME), "{who}");
        }
        // No access list at all means everyone.
        assert!(sddl_is_open("O:BAG:SY", ME));
        assert!(sddl_is_open("D:NO_ACCESS_CONTROL", ME));
        assert!(!sddl_is_open("D:P", ME));
        // A deny entry opens nothing.
        assert!(!sddl_is_open(&format!("D:(D;;FA;;;WD)(A;;FA;;;{ME})"), ME));
    }
}
