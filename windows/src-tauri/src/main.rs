//! GBox for Windows: the window, and everything that needs one. The core (lib.rs) does the rest.
//!
//! The interface (windows/ui) is one web view, "main". A box's web tab and a preview are separate
//! web views laid over it, each with its own store, and none of them can call into this program:
//! only "main" may use `call`.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use gbox::core::Core;
use gbox::engine::Emit;
use gbox::model::{BoxProfile, Paths, Suite};
use gbox::store::{ChatState, Host};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, EventTarget, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

const MAIN: &str = "main";

/// One web view laid over the interface: a box's web tab, or a preview.
struct View {
    webview: tauri::Webview,
    box_id: String,
    kind: String,
    url: String,
    title: String,
    loading: bool,
    pages: u32,
}

struct Shell {
    app: AppHandle,
    core: OnceLock<Arc<Core>>,
    views: Mutex<HashMap<String, View>>,
    /// Web view work, done one at a time and in the order it was asked for.
    jobs: Mutex<Option<mpsc::Sender<(u64, String, Value)>>>,
    labels: AtomicU64,
}

fn text(args: &Value, key: &str) -> Result<String, String> {
    args.get(key).and_then(Value::as_str).map(String::from).ok_or_else(|| format!("Missing \"{key}\"."))
}

fn rect(args: &Value) -> Result<(f64, f64, f64, f64), String> {
    let r = args.get("rect").ok_or("Missing \"rect\".")?;
    let n = |key: &str| r.get(key).and_then(Value::as_f64).filter(|v| v.is_finite()).ok_or_else(|| format!("Missing \"{key}\"."));
    Ok((n("x")?, n("y")?, n("width")?.max(1.0), n("height")?.max(1.0)))
}

fn is_this_pc(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") && matches!(url.host_str().map(|h| h.to_lowercase()).as_deref(), Some("localhost") | Some("127.0.0.1") | Some("::1") | Some("[::1]"))
}

/// Pages of the suite's own site, which stay inside the box. (ChatController.isOwn)
fn is_own(suite: Suite, url: &Url) -> bool {
    let Some(host) = url.host_str().map(|h| h.to_lowercase()) else { return false };
    matches!(url.scheme(), "http" | "https") && suite.own_hosts().iter().any(|own| host == *own || host.ends_with(&format!(".{own}")))
}

/// Sign-in pages a suite's site opens in a window of its own. They open inside the box, with the box's store.
fn is_sign_in(url: &Url) -> bool {
    let host = url.host_str().map(|h| h.to_lowercase()).unwrap_or_default();
    url.scheme() == "https" && ["accounts.google.com", "appleid.apple.com", "login.microsoftonline.com", "login.live.com"].contains(&host.as_str())
}

fn home(suite: Suite) -> Url {
    Url::parse(if suite == Suite::Codex { "https://chatgpt.com/" } else { "https://claude.ai/" }).expect("a fixed address")
}

/// Hands an address to the person's own browser. Only ordinary web and mail links are ever handed on.
fn open_outside(url: &Url) {
    if !matches!(url.scheme(), "http" | "https" | "mailto") { return; }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("rundll32.exe").arg("url.dll,FileProtocolHandler").arg(url.as_str()).creation_flags(0x0800_0000).spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("/usr/bin/open").arg(url.as_str()).spawn();
    }
}

impl Shell {
    fn core(&self) -> &Arc<Core> { self.core.get().expect("the core is set before anything can call it") }

    fn send(&self, event: &str, data: Value) {
        // Only the interface hears events. A box's web page never does.
        let _ = self.app.emit_to(EventTarget::webview(MAIN), "gbox", json!({ "event": event, "data": data }));
    }

    fn done(&self, id: u64, outcome: Result<Value, String>) {
        self.send("call.done", match outcome {
            Ok(value) => json!({ "id": id, "ok": true, "value": value }),
            Err(error) => json!({ "id": id, "ok": false, "error": error }),
        });
    }

    fn main_window(&self) -> Option<tauri::Window> { self.app.get_window(MAIN) }

    // MARK: Calls

    /// Runs on the main thread, in the order the interface asked. Quick things are answered at once;
    /// anything that could take a moment answers later with "call.done".
    fn dispatch(self: &Arc<Self>, id: u64, name: String, args: Value) -> Result<Value, String> {
        const AT_ONCE: [&str; 7] = ["store.get", "store.select", "store.setTab", "store.selectAdjacent", "engine.send", "engine.stop", "engine.start"];
        if let Some(action) = name.strip_prefix("window.") {
            return self.window_call(action).map(|value| json!({ "value": value }));
        }
        if AT_ONCE.contains(&name.as_str()) {
            return self.core().call(&name, &args).map(|value| json!({ "value": value }));
        }
        if name.starts_with("webview.") || name == "chat.controller" {
            if let Some(jobs) = self.jobs.lock().unwrap().as_ref() { let _ = jobs.send((id, name, args)); }
            return Ok(json!({ "pending": true }));
        }
        let shell = self.clone();
        std::thread::spawn(move || {
            let outcome = match name.as_str() {
                "frame.pickFolder" | "frame.pickFiles" => shell.pick(&name, &args),
                _ => shell.core().call(&name, &args),
            };
            shell.done(id, outcome);
        });
        Ok(json!({ "pending": true }))
    }

    /// The system's own dialog for choosing a folder or files. What comes back is all the interface learns:
    /// the paths the person chose.
    fn pick(&self, name: &str, args: &Value) -> Result<Value, String> {
        let mut dialog = rfd::FileDialog::new();
        if let Some(window) = self.main_window() { dialog = dialog.set_parent(&window); }
        if name == "frame.pickFolder" {
            let chosen = dialog.set_title("Choose a folder for this box to work in").pick_folder();
            return Ok(json!(chosen.map(|path| path.display().to_string())));
        }
        // Windows has one dialog for files and another for folders; the interface says which it wants.
        let chosen = if args.get("kind").and_then(Value::as_str) == Some("folders") {
            dialog.set_title("Attach folders").pick_folders()
        } else {
            dialog.set_title("Attach files").pick_files()
        };
        Ok(self.core().handed.hand(&chosen.unwrap_or_default()))
    }

    /// Files dragged over the interface from the file manager. The page never learns a path any other way.
    fn dragged(&self, event: &tauri::DragDropEvent, held: &Mutex<Vec<std::path::PathBuf>>) {
        let scale = self.main_window().and_then(|window| window.scale_factor().ok()).unwrap_or(1.0);
        let at = |position: &tauri::PhysicalPosition<f64>| (position.x / scale, position.y / scale);
        let (phase, (x, y), items) = match event {
            tauri::DragDropEvent::Enter { paths, position } => {
                *held.lock().unwrap() = paths.clone();
                ("over", at(position), paths.iter().map(|path| gbox::frame::entry(path)).collect())
            }
            tauri::DragDropEvent::Over { position } => ("over", at(position), held.lock().unwrap().iter().map(|path| gbox::frame::entry(path)).collect()),
            tauri::DragDropEvent::Drop { paths, position } => {
                held.lock().unwrap().clear();
                ("drop", at(position), self.core().handed.hand(paths))
            }
            _ => {
                held.lock().unwrap().clear();
                ("leave", (0.0, 0.0), Value::Array(vec![]))
            }
        };
        let items = if let Value::Array(_) = items { items } else { Value::Array(vec![]) };
        self.send("frame.drop", json!({ "phase": phase, "x": x, "y": y, "items": items }));
    }

    fn window_call(&self, action: &str) -> Result<Value, String> {
        let window = self.main_window().ok_or("GBox's window isn't open.")?;
        let outcome = match action {
            "minimize" => window.minimize(),
            "toggleMaximize" => if window.is_maximized().unwrap_or(false) { window.unmaximize() } else { window.maximize() },
            // GBox stays alive in the tray with its window closed, so shortcuts keep working.
            "close" => if cfg!(windows) { window.hide() } else { self.quit(); Ok(()) },
            "quit" => { self.quit(); Ok(()) }
            _ => return Err(format!("GBox doesn't know \"window.{action}\".")),
        };
        outcome.map(|_| Value::Null).map_err(|e| e.to_string())
    }

    fn quit(&self) {
        self.core().store.shut_down();
        self.app.exit(0);
    }

    // MARK: Web views

    fn web_call(self: &Arc<Self>, name: &str, args: &Value) -> Result<Value, String> {
        if name == "chat.controller" { return self.chat_controller(args); }
        let id = text(args, "id")?;
        match name {
            "webview.show" => self.show_view(&id, args),
            "webview.bounds" => {
                let (x, y, width, height) = rect(args)?;
                if let Some(view) = self.views.lock().unwrap().get(&id) {
                    let _ = view.webview.set_position(LogicalPosition::new(x, y));
                    let _ = view.webview.set_size(LogicalSize::new(width, height));
                }
                Ok(Value::Null)
            }
            "webview.hide" => {
                if let Some(view) = self.views.lock().unwrap().get(&id) { let _ = view.webview.hide(); }
                Ok(Value::Null)
            }
            "webview.close" => { self.close_view(&id); Ok(Value::Null) }
            "webview.navigate" => {
                let (webview, box_id, kind) = { let views = self.views.lock().unwrap(); let view = views.get(&id).ok_or("That page isn't open.")?; (view.webview.clone(), view.box_id.clone(), view.kind.clone()) };
                let b = self.core().store.usable(&box_id)?;
                let url = self.allowed(&b, &kind, &text(args, "url")?)?;
                webview.navigate(url).map(|_| Value::Null).map_err(|e| e.to_string())
            }
            "webview.back" | "webview.forward" => {
                let webview = self.views.lock().unwrap().get(&id).map(|view| view.webview.clone()).ok_or("That page isn't open.")?;
                let back = name == "webview.back";
                let _ = webview.eval(if back { "history.back()" } else { "history.forward()" });
                Ok(Value::Null)
            }
            "webview.reload" => {
                let webview = self.views.lock().unwrap().get(&id).map(|view| view.webview.clone()).ok_or("That page isn't open.")?;
                webview.reload().map(|_| Value::Null).map_err(|e| e.to_string())
            }
            _ => Err(format!("GBox doesn't know \"{name}\".")),
        }
    }

    /// The address a view may open, or a refusal. The interface cannot widen this.
    fn allowed(&self, b: &BoxProfile, kind: &str, wanted: &str) -> Result<Url, String> {
        if kind == "web" {
            // The box's web tab starts on, and is only ever sent to, the suite's own site.
            let url = Url::parse(wanted).map_err(|_| "That isn't an address.".to_string())?;
            return if is_own(b.kind(), &url) && url.scheme() == "https" { Ok(url) } else { Err(format!("A {} box's web tab only opens {}'s own site.", b.kind().name(), b.kind().name())) };
        }
        // A preview shows a file on this PC, or a page served from this PC. Never the web.
        if let Ok(url) = Url::parse(wanted) {
            if is_this_pc(&url) && url.username().is_empty() { return Ok(url); }
            if url.scheme().len() > 1 { return Err("A preview only shows files and pages on this PC.".into()); }
        }
        let path = std::path::Path::new(wanted);
        if !path.is_absolute() || !path.is_file() { return Err("That file isn't there any more.".into()); }
        Url::from_file_path(path).map_err(|_| "That file can't be shown.".to_string())
    }

    /// A box's own web page, made if it isn't there yet so it loads whether or not it is on screen. (ChatSessions.controller)
    fn chat_controller(self: &Arc<Self>, args: &Value) -> Result<Value, String> {
        let b = self.core().store.usable(&text(args, "id")?)?;
        let id = format!("web:{}", b.id);
        if !self.views.lock().unwrap().contains_key(&id) {
            self.show_view(&id, &json!({ "box": b.id, "kind": "web", "rect": { "x": 0, "y": 0, "width": 800, "height": 600 } }))?;
            if let Some(view) = self.views.lock().unwrap().get(&id) { let _ = view.webview.hide(); }
        }
        let views = self.views.lock().unwrap();
        let view = views.get(&id).ok_or("That page isn't open.")?;
        Ok(json!({ "id": id, "url": view.url, "title": view.title, "loading": view.loading, "progress": if view.loading { 0.1 } else { 1.0 },
                   "canGoBack": view.pages > 1, "canGoForward": false, "failure": null }))
    }

    fn show_view(self: &Arc<Self>, id: &str, args: &Value) -> Result<Value, String> {
        let (x, y, width, height) = rect(args)?;
        if let Some(view) = self.views.lock().unwrap().get(id) {
            let _ = view.webview.set_position(LogicalPosition::new(x, y));
            let _ = view.webview.set_size(LogicalSize::new(width, height));
            let _ = view.webview.show();
            return Ok(Value::Null);
        }
        let kind = args.get("kind").and_then(Value::as_str).unwrap_or("web").to_string();
        if kind != "web" && kind != "preview" { return Err("GBox doesn't know that kind of page.".into()); }
        let b = self.core().store.usable(&text(args, "box")?)?;
        let suite = b.kind();
        let url = match args.get("url").and_then(Value::as_str) {
            Some(wanted) => self.allowed(&b, &kind, wanted)?,
            None if kind == "web" => home(suite),
            None => return Err("Missing \"url\".".into()),
        };
        let window = self.main_window().ok_or("GBox's window isn't open.")?;
        let label = format!("view-{}", self.labels.fetch_add(1, Ordering::SeqCst) + 1);
        let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(url.clone()));
        builder = if kind == "web" {
            // The box's own browser profile: cookies, sign-in and site storage live in the box's folder and nowhere else.
            let folder = self.core().paths().web(&b);
            gbox::engine::make_private_dir(&folder);
            builder.data_directory(folder)
        } else {
            // A preview keeps nothing: no cookies, no sign-in, nothing that outlives it.
            builder.incognito(true)
        };
        let web = kind == "web";
        builder = builder.on_navigation(move |next| match next.scheme() {
            "about" | "blob" | "data" => true,
            "http" | "https" => web || is_this_pc(next),
            "file" => !web,
            // claude:// and codex:// would wake whichever desktop app Windows picks, so they go nowhere.
            "claude" | "codex" | "chatgpt" => false,
            _ => { if web { open_outside(next); } false }
        });
        if web {
            builder = builder.on_new_window(move |next, _features| {
                // The suite's own pages and its sign-in windows open inside the box. Any other link goes to your browser.
                if is_own(suite, &next) || is_sign_in(&next) { return NewWindowResponse::Allow; }
                open_outside(&next);
                NewWindowResponse::Deny
            });
        }
        let (shell, view_id) = (self.clone(), id.to_string());
        builder = builder.on_page_load(move |_webview, payload| {
            shell.page_event(&view_id, Some(payload.url().to_string()), None, Some(matches!(payload.event(), PageLoadEvent::Started)));
        });
        let (shell, view_id) = (self.clone(), id.to_string());
        builder = builder.on_document_title_changed(move |_webview, title| shell.page_event(&view_id, None, Some(title), None));

        let webview = window.add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(width, height)).map_err(|e| e.to_string())?;
        self.views.lock().unwrap().insert(id.to_string(), View { webview, box_id: b.id.clone(), kind, url: url.to_string(), title: String::new(), loading: true, pages: 0 });
        Ok(Value::Null)
    }

    /// A page started or finished loading, or changed its title: tell the interface, and after a load
    /// look once at whether the box's site is signed in.
    fn page_event(self: &Arc<Self>, id: &str, url: Option<String>, title: Option<String>, started: Option<bool>) {
        let (state, check) = {
            let mut views = self.views.lock().unwrap();
            let Some(view) = views.get_mut(id) else { return };
            if let Some(url) = url { view.url = url; }
            if let Some(title) = title { view.title = title; }
            if let Some(started) = started {
                view.loading = started;
                if !started { view.pages += 1; }
            }
            (json!({ "id": id, "url": view.url, "title": view.title, "loading": view.loading, "progress": if view.loading { 0.3 } else { 1.0 },
                     "canGoBack": view.pages > 1, "canGoForward": false, "failure": null }),
             (started == Some(false) && view.kind == "web").then(|| view.box_id.clone()))
        };
        self.send("webview.state", state);
        if let Some(box_id) = check {
            let shell = self.clone();
            // Reading cookies waits on the web view, which must not happen on the thread that drives it.
            std::thread::spawn(move || shell.read_sign_in(&box_id));
        }
    }

    /// Reads whether this box's store holds a session for its site. Only the cookie's presence is
    /// checked (and, for Claude, which organisation it names); its value never leaves this function.
    fn read_sign_in(&self, box_id: &str) {
        let Ok(b) = self.core().store.usable(box_id) else { return };
        let webview = self.views.lock().unwrap().values().find(|view| view.box_id == box_id && view.kind == "web").map(|view| view.webview.clone());
        let Some(webview) = webview else { return };
        let Ok(cookies) = webview.cookies_for_url(home(b.kind())) else { return };
        let state = if b.kind() == Suite::Codex {
            // ChatGPT keeps its session in one cookie, or in numbered pieces of it.
            ChatState { signed_in: cookies.iter().any(|c| c.name().starts_with("__Secure-next-auth.session-token") && !c.value().is_empty()), org: None }
        } else {
            let signed_in = cookies.iter().any(|c| c.name() == "sessionKey" && !c.value().is_empty());
            let org = cookies.iter().find(|c| c.name() == "lastActiveOrg").map(|c| c.value().to_string());
            ChatState { signed_in, org: if signed_in { org } else { None } }
        };
        self.core().store.set_chat_state(box_id, state);
    }

    fn close_view(&self, id: &str) {
        if let Some(view) = self.views.lock().unwrap().remove(id) { let _ = view.webview.close(); }
    }

    fn close_box_views(&self, box_id: &str) {
        let gone: Vec<View> = {
            let mut views = self.views.lock().unwrap();
            let ids: Vec<String> = views.iter().filter(|(_, view)| view.box_id == box_id).map(|(id, _)| id.clone()).collect();
            ids.into_iter().filter_map(|id| views.remove(&id)).collect()
        };
        for view in gone { let _ = view.webview.close(); }
    }

    // MARK: Tray and shortcuts (Windows; on a developer's Mac these belong to the Mac app)

    #[cfg(windows)]
    fn refresh_tray(&self, state: &Value) {
        use tauri::menu::{MenuBuilder, MenuItemBuilder};
        let Some(tray) = self.app.tray_by_id("gbox") else { return };
        let app = &self.app;
        let mut menu = MenuBuilder::new(app);
        let boxes = state.get("boxes").and_then(Value::as_array).cloned().unwrap_or_default();
        for (index, b) in boxes.iter().enumerate() {
            let name = b.get("name").and_then(Value::as_str).unwrap_or("Box");
            let id = b.get("id").and_then(Value::as_str).unwrap_or("");
            let mark = if b.get("locked").and_then(Value::as_bool) == Some(true) { "\u{1F512} " }
                       else if state.get("running").and_then(|r| r.get(id)).is_some() { "\u{25CF} " } else { "\u{25CB} " };
            let label = if index < 9 { format!("{mark}{name}\tCtrl+Alt+{}", index + 1) } else { format!("{mark}{name}") };
            if let Ok(item) = MenuItemBuilder::with_id(format!("box:{index}"), label).build(app) { menu = menu.item(&item); }
        }
        if !boxes.is_empty() { menu = menu.separator(); }
        let lock = MenuItemBuilder::with_id("lock", "Lock Boxes").enabled(state.get("anyUnlocked").and_then(Value::as_bool) == Some(true)).build(app);
        let (open, quit) = (MenuItemBuilder::with_id("open", "Open GBox").build(app), MenuItemBuilder::with_id("quit", "Quit GBox").build(app));
        let (new, unlock) = (MenuItemBuilder::with_id("new", "New Box…").build(app), MenuItemBuilder::with_id("unlock", "Unlock a Box…").build(app));
        if let (Ok(open), Ok(lock), Ok(quit), Ok(new), Ok(unlock)) = (open, lock, quit, new, unlock) {
            if let Ok(menu) = menu.item(&open).item(&new).separator().item(&lock).item(&unlock).separator().item(&quit).build() { let _ = tray.set_menu(Some(menu)); }
        }
    }

    #[cfg(windows)]
    fn make_tray(self: &Arc<Self>) {
        use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
        let Some(icon) = self.app.default_window_icon().cloned() else { return };
        let (for_menu, for_click) = (self.clone(), self.clone());
        let _ = TrayIconBuilder::with_id("gbox").icon(icon).tooltip("GBox").show_menu_on_left_click(false)
            .on_menu_event(move |_app, event| {
                let id = event.id().as_ref().to_string();
                match id.as_str() {
                    "open" => for_menu.show_main_window(),
                    "new" | "unlock" => {
                        for_menu.show_main_window();
                        for_menu.send("shell.command", json!({ "command": if id == "new" { "newBox" } else { "unlockBox" } }));
                    }
                    "lock" => { let shell = for_menu.clone(); std::thread::spawn(move || shell.core().store.lock_all(true)); }
                    "quit" => for_menu.quit(),
                    other => if let Some(index) = other.strip_prefix("box:").and_then(|n| n.parse::<usize>().ok()) { for_menu.core().store.show(index); },
                }
            })
            .on_tray_icon_event(move |_tray, event| {
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event { for_click.show_main_window(); }
            })
            .build(&self.app);
    }
}

impl Host for Shell {
    fn show_main_window(&self) {
        if let Some(window) = self.main_window() {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }

    fn hello_available(&self) -> bool {
        #[cfg(windows)]
        { gbox::win::hello_available() }
        #[cfg(not(windows))]
        { false }
    }

    fn hello_confirm(&self, reason: &str) -> bool {
        #[cfg(windows)]
        {
            let Some(window) = self.main_window().and_then(|w| w.hwnd().ok()) else { return false };
            gbox::win::hello_confirm(window.0 as isize, &format!("GBox wants to {reason}."))
        }
        #[cfg(not(windows))]
        { let _ = reason; false }
    }

    fn close_web(&self, box_id: &str) { self.close_box_views(box_id); }
    fn wipe_web(&self, box_id: &str) {
        self.close_box_views(box_id);
        // The browser behind the page lets go of the box's folder a moment after the page closes.
        std::thread::sleep(std::time::Duration::from_millis(if cfg!(windows) { 600 } else { 50 }));
    }

    fn shortcuts(&self, count: usize) {
        // Ctrl+Alt+1…9 jump to a box from anywhere. Only on Windows: on a developer's Mac the same keys are the Mac app's.
        #[cfg(windows)]
        {
            use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};
            let keys = [Code::Digit1, Code::Digit2, Code::Digit3, Code::Digit4, Code::Digit5, Code::Digit6, Code::Digit7, Code::Digit8, Code::Digit9];
            let app = self.app.clone();
            let _ = self.app.run_on_main_thread(move || {
                let shortcuts = app.global_shortcut();
                let _ = shortcuts.unregister_all();
                for key in keys.iter().take(count.min(9)) {
                    let _ = shortcuts.register(Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), *key));
                }
            });
        }
        #[cfg(not(windows))]
        { let _ = count; }
    }

    fn session_locked(&self) -> bool {
        #[cfg(windows)]
        { gbox::win::session_locked() }
        #[cfg(not(windows))]
        { false }
    }
}

#[tauri::command]
fn call(webview: tauri::Webview, shell: tauri::State<'_, Arc<Shell>>, id: u64, name: String, args: Value) -> Result<Value, String> {
    // A box's web page, or a preview, is never allowed to ask the core for anything.
    if webview.label() != MAIN { return Err("Not available here.".into()); }
    shell.inner().dispatch(id, name, args)
}

fn main() {
    // Started by a box's engine as its "browser": write the address down for the GBox that is running, and go.
    if gbox::engine::hand_off_if_asked() { return; }
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _arguments, _folder| {
            // Opened a second time: bring the one that is running forward.
            if let Some(shell) = app.try_state::<Arc<Shell>>() { shell.show_main_window(); }
        }));
    #[cfg(windows)]
    {
        use tauri_plugin_global_shortcut::{Code, ShortcutState};
        builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().with_handler(|app, shortcut, event| {
            if event.state() != ShortcutState::Pressed { return; }
            let keys = [Code::Digit1, Code::Digit2, Code::Digit3, Code::Digit4, Code::Digit5, Code::Digit6, Code::Digit7, Code::Digit8, Code::Digit9];
            let Some(index) = keys.iter().position(|key| *key == shortcut.key) else { return };
            if let Some(shell) = app.try_state::<Arc<Shell>>() { shell.core().store.show(index); }
        }).build());
    }
    builder = builder.setup(|app| {
        let shell = Arc::new(Shell { app: app.handle().clone(), core: OnceLock::new(), views: Mutex::new(HashMap::new()), jobs: Mutex::new(None), labels: AtomicU64::new(0) });

        let events = shell.clone();
        let emit: Emit = Arc::new(move |event: &str, data: Value| {
            #[cfg(windows)]
            if event == "store" {
                let (shell, state) = (events.clone(), data.clone());
                let _ = events.app.run_on_main_thread(move || shell.refresh_tray(&state));
            }
            events.send(event, data);
        });
        let core = Arc::new(Core::new(Paths::from_environment(), emit, shell.clone(), true));
        let _ = shell.core.set(core);

        // Web views are made and moved by one worker, in order, away from the thread that drives the window.
        let (jobs, work) = mpsc::channel::<(u64, String, Value)>();
        *shell.jobs.lock().unwrap() = Some(jobs);
        let worker = shell.clone();
        std::thread::spawn(move || {
            for (id, name, args) in work {
                let outcome = worker.web_call(&name, &args);
                worker.done(id, outcome);
            }
        });
        // A sign-out on the site is noticed without waiting for the next page load.
        let watcher = shell.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(6));
            let boxes: Vec<String> = watcher.views.lock().unwrap().values().filter(|view| view.kind == "web").map(|view| view.box_id.clone()).collect();
            for box_id in boxes { watcher.read_sign_in(&box_id); }
        });

        // Dragging a file out of the window has to start on the thread that drives the window.
        let handle = app.handle().clone();
        gbox::rows::set_ui_thread(Box::new(move |work| { let _ = handle.run_on_main_thread(work); }));

        app.manage(shell.clone());

        // The window has no title bar of its own: the interface draws the whole of it, as the Mac app does.
        let window = tauri::window::WindowBuilder::new(app, MAIN)
            .title("GBox").inner_size(1220.0, 820.0).min_inner_size(980.0, 640.0)
            .decorations(false).shadow(true).center()
            .background_color(tauri::webview::Color(14, 14, 16, 255))
            .build()?;
        let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
        window.add_child(
            WebviewBuilder::new(MAIN, WebviewUrl::App("index.html".into())).auto_resize().background_color(tauri::webview::Color(14, 14, 16, 255)),
            LogicalPosition::new(0.0, 0.0), LogicalSize::new(size.width, size.height),
        )?;
        let closing = shell.clone();
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::Focused(active) = event { closing.send("window.active", json!({ "active": active })); }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // On Windows GBox keeps running in the tray; "Quit GBox" there ends it.
                if cfg!(windows) {
                    api.prevent_close();
                    if let Some(window) = closing.main_window() { let _ = window.hide(); }
                } else {
                    closing.core().store.shut_down();
                }
            }
        });
        #[cfg(windows)]
        {
            shell.make_tray();
            shell.refresh_tray(&shell.core().store.snapshot());
            shell.shortcuts(shell.core().store.visible_count());
        }
        Ok(())
    }).on_webview_event(|webview, event| {
        // Only the interface takes dropped files. A box's web page handles its own drops, as a browser would.
        if webview.label() != MAIN { return; }
        if let tauri::WebviewEvent::DragDrop(drag) = event {
            static HELD: Mutex<Vec<std::path::PathBuf>> = Mutex::new(Vec::new());
            if let Some(shell) = webview.app_handle().try_state::<Arc<Shell>>() { shell.dragged(drag, &HELD); }
        }
    }).invoke_handler(tauri::generate_handler![call]);

    builder.run(tauri::generate_context!()).expect("GBox couldn't start");
}
