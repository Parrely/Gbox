//! What the conversation's rows and previews ask of the core: is a file there, a picture of it, its text,
//! open it, and pictures a reply links to on the web. The contract is windows/bridge/rows.md; the Mac's
//! side of it is Previews.swift (`Built`, `PictureLoader`, `WebPictures`).
//!
//! The page names a box, a path and the session's folder. None of that is trusted here: the folder is
//! checked against what the box's own engine state says, and a path is used only when, with every link
//! followed, it lies inside this box's own folders or that folder, and outside every other box.

use crate::model::{BoxProfile, Paths};
use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

const PICTURES: [&str; 9] = ["png", "jpg", "jpeg", "gif", "webp", "heic", "tiff", "tif", "bmp"];
const PAGES: [&str; 3] = ["html", "htm", "svg"];
const DOCUMENTS: [&str; 19] = ["pdf", "md", "csv", "rtf", "mp4", "mov", "m4v", "mp3", "wav", "m4a", "docx", "xlsx", "pptx", "key", "pages",
                               "numbers", "usdz", "obj", "stl"];

const MOST_PATHS: usize = 64;
const PICTURE_BYTES: u64 = 64 * 1024 * 1024;
const PICTURE_SIDE: u32 = 16_384;
const PICTURE_PIXELS: u64 = 120_000_000;
const TEXT_LIMIT: u64 = 4 * 1024 * 1024;
const TEXT_USUAL: u64 = 512 * 1024;
/// The picture that goes on the clipboard beside the file is no larger than this on its longer side.
const CLIPBOARD_SIDE: u32 = 4096;

/// Answers one `rows.*` call, or `None` when the name is not one. The caller has checked that the box is open.
pub fn call(paths: &Paths, b: &BoxProfile, all: &[BoxProfile], name: &str, args: &Value) -> Option<Result<Value, String>> {
    if !name.starts_with("rows.") { return None; }
    let scope = || Scope::new(paths, b, all, args.get("folder").and_then(Value::as_str));
    let path = || args.get("path").and_then(Value::as_str).unwrap_or("");
    let number = |key: &str, otherwise: u64| args.get(key).and_then(|v| v.as_u64().or_else(|| v.as_f64().map(|f| f.max(0.0) as u64))).unwrap_or(otherwise);
    Some(match name {
        "rows.stat" => Ok(stat(&scope(), args.get("paths").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]))),
        "rows.pictureShape" => Ok(scope().file(path()).and_then(|file| shape(&file)).map(|ratio| json!(ratio)).unwrap_or(Value::Null)),
        "rows.picture" => Ok(scope().file(path()).and_then(|file| picture(&file, number("max", 1100).clamp(16, 3200) as u32))
            .map(|made| json!({ "url": made.url, "width": made.width, "height": made.height })).unwrap_or(Value::Null)),
        "rows.thumbnail" => Ok(scope().file(path()).and_then(|file| thumbnail(&file, number("side", 64).clamp(16, 256) as u32))
            .map(Value::String).unwrap_or(Value::Null)),
        "rows.readText" => Ok(scope().readable(path()).and_then(|file| read_text(&file, number("limit", TEXT_USUAL).min(TEXT_LIMIT))).unwrap_or(Value::Null)),
        "rows.open" => open_target(&scope(), path()).and_then(|file| {
            if open(&file) { Ok(Value::Null) } else { Err("Couldn't open that file.".into()) }
        }),
        "rows.reveal" => match scope().entry(path()) {
            Some(file) => { crate::frame::show_in_file_manager(&shown(&file)); Ok(Value::Null) }
            None => Err(GONE.into()),
        },
        "rows.copyPicture" => match picture_target(&scope(), path()) {
            Some(file) => copy_picture(&file).map(Value::Bool),
            None => Ok(Value::Bool(false)),
        },
        // Only what a conversation can show is ever handed to the shell to look at, drag or open.
        "rows.startDrag" => match scope().file(path()).filter(|file| showable(file)) {
            Some(file) => start_drag(&file).map(|_| Value::Null),
            None => Err(GONE.into()),
        },
        "rows.openLink" => match link(args.get("url").and_then(Value::as_str).unwrap_or("")) {
            Some(url) => { crate::frame::open_in_browser(url.as_str()); Ok(Value::Null) }
            None => Err("Only web addresses can be opened.".into()),
        },
        "rows.webPictureKept" => {
            let address = args.get("url").and_then(Value::as_str).unwrap_or("");
            Ok(allowed(address).and_then(|_| kept(paths, b, address)).map(Value::String).unwrap_or(Value::Null))
        }
        "rows.webPictureLoad" => Ok(match load(&Net::STRICT, paths, b, args.get("url").and_then(Value::as_str).unwrap_or("")) {
            Ok(path) => json!({ "path": path }),
            Err(problem) => json!({ "problem": problem.name() }),
        }),
        _ => Err(format!("GBox doesn't know \"{name}\".")),
    })
}

const GONE: &str = "That file isn't there.";

// MARK: Which files a box may touch

/// The folders a call may reach into, each written the one true way (links and junctions followed).
struct Scope {
    /// The box's own folder and its temp space, then the session's folder when the claim held.
    roots: Vec<PathBuf>,
    /// Other boxes, and the regular un-boxed apps' folders: never, whatever contains them.
    foreign: Vec<PathBuf>,
    /// The box's own folder, where a few files hold sign-ins and keys.
    own: Option<PathBuf>,
    /// The session's folder as the page spelled it, once checked.
    folder: Option<String>,
}

impl Scope {
    fn new(paths: &Paths, b: &BoxProfile, all: &[BoxProfile], claim: Option<&str>) -> Scope {
        let real = |dir: PathBuf| std::fs::canonicalize(dir).ok();
        let own = real(paths.box_root(b));
        let mut roots: Vec<PathBuf> = own.iter().cloned().chain(real(paths.temp(b))).collect();
        let folder = claim.filter(|claim| folder_is_the_boxes(paths, b, claim));
        if let Some(dir) = folder.and_then(|claim| real(PathBuf::from(claim))).filter(|dir| dir.is_dir()) { roots.push(dir); }
        let mut foreign: Vec<PathBuf> = all.iter().filter(|other| other.id != b.id)
            .flat_map(|other| [paths.box_root(other), paths.temp(other)]).collect();
        foreign.extend([paths.default_claude_data.clone(), paths.default_claude_config.clone(),
                        paths.default_codex_home.clone(), paths.default_codex_data.clone()]);
        // A folder that isn't there has nothing in it to protect, and nothing real can resolve into it.
        let foreign = foreign.into_iter().filter_map(real).collect();
        Scope { roots, foreign, own, folder: folder.map(String::from) }
    }

    /// Anything that exists at an allowed path, as its real path. `None` for everything else: a path that is
    /// not allowed is answered exactly like one that is not there.
    fn entry(&self, raw: &str) -> Option<PathBuf> {
        if !plain(raw) { return None; }
        // A network path is touched only when it is spelled inside the session's own (checked) network folder:
        // merely asking a server whether a file exists hands it this Windows account's sign-in.
        if is_network(raw) && !self.folder.as_deref().is_some_and(|folder| is_network(folder) && spelled_inside(raw, folder)) { return None; }
        let real = std::fs::canonicalize(raw).ok()?;
        if self.foreign.iter().any(|other| real.starts_with(other)) { return None; }
        self.roots.iter().any(|root| real.starts_with(root)).then_some(real)
    }

    /// An existing, regular file (not a folder, a pipe or a device) at an allowed path.
    fn file(&self, raw: &str) -> Option<PathBuf> {
        self.entry(raw).filter(|real| std::fs::metadata(real).map(|meta| meta.is_file()).unwrap_or(false))
    }

    /// A file whose text may be handed to the page: not the box's own sign-ins, keys or browser profile.
    fn readable(&self, raw: &str) -> Option<PathBuf> {
        let real = self.file(raw)?;
        if let Some(inside) = self.own.as_ref().and_then(|own| real.strip_prefix(own).ok()) {
            let first = inside.components().next().map(|part| part.as_os_str().to_string_lossy().to_lowercase()).unwrap_or_default();
            let name = real.file_name().map(|name| name.to_string_lossy().to_lowercase()).unwrap_or_default();
            if ["web", "data"].contains(&first.as_str()) { return None; }
            if ["secrets.env", ".credentials.json", "auth.json", ".claude.json", "config.toml", "chat.json"].contains(&name.as_str()) { return None; }
        }
        Some(real)
    }
}

/// The page says which folder the session works in. That holds only when the box's own records agree: it is
/// the box's chat folder, or a folder its Code tab is in or has been in.
fn folder_is_the_boxes(paths: &Paths, b: &BoxProfile, claim: &str) -> bool {
    if !plain(claim) { return false; }
    let state = crate::engine::load_state(paths, b);
    let mut known = crate::frame::known_folders(&state);
    if let Some(folder) = state.get("codeFolder").and_then(Value::as_str) { known.push(folder.to_string()); }
    known.push(paths.chat_home(b).display().to_string());
    if known.iter().any(|folder| same_spelling(folder, claim)) { return true; }
    // Two spellings of one folder. Never asked of a network path: see `Scope::entry`.
    if is_network(claim) { return false; }
    let real = crate::engine::resolved(Path::new(claim));
    known.iter().any(|folder| !is_network(folder) && plain(folder) && crate::engine::resolved(Path::new(folder)) == real)
}

fn tidy(path: &str) -> String {
    let text = if cfg!(windows) { path.replace('/', "\\").to_lowercase() } else { path.to_string() };
    let trimmed = text.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() { text } else { trimmed.to_string() }
}

fn same_spelling(a: &str, b: &str) -> bool { tidy(a) == tidy(b) }

/// By its spelling alone, with no `..` to climb back out.
fn spelled_inside(path: &str, folder: &str) -> bool {
    let (path, folder) = (tidy(path), tidy(folder));
    let separator = if cfg!(windows) { '\\' } else { '/' };
    !path.split(separator).any(|part| part == "..") && path.strip_prefix(&folder).is_some_and(|rest| rest.starts_with(separator))
}

/// `\\server\share\…`: reaching it means talking to another machine.
fn is_network(path: &str) -> bool {
    cfg!(windows) && (path.starts_with("\\\\") || path.starts_with("//"))
}

/// An absolute path that names a file and nothing stranger.
fn plain(raw: &str) -> bool {
    if raw.is_empty() || raw.contains('\0') || !Path::new(raw).is_absolute() { return false; }
    !cfg!(windows) || windows_plain(raw)
}

/// Windows reads far more into a path than a name on a disk: devices (`\\.\`, `CON`, `NUL`), raw paths
/// (`\\?\`), a second stream inside a file (`file.png:stream`), and names it quietly rewrites (a trailing
/// dot or space). Only `C:\…`, `\\?\C:\…` and `\\server\share\…` with ordinary names pass.
fn windows_plain(raw: &str) -> bool {
    let text = raw.replace('/', "\\");
    let rest = if let Some(long) = text.strip_prefix("\\\\?\\") {
        match drive_rest(long) { Some(rest) => rest.to_string(), None => return false }
    } else if text.starts_with("\\\\.\\") || text.starts_with("\\??\\") {
        return false;
    } else if let Some(network) = text.strip_prefix("\\\\") {
        let mut parts = network.splitn(3, '\\');
        let (server, share) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        if server.is_empty() || share.is_empty() || server == "." || server == "?" || server.contains(':') || share.contains(':') { return false; }
        parts.next().unwrap_or("").to_string()
    } else {
        match drive_rest(&text) { Some(rest) => rest.to_string(), None => return false }
    };
    if rest.chars().any(|c| (c as u32) < 0x20 || matches!(c, ':' | '<' | '>' | '"' | '|' | '?' | '*')) { return false; }
    rest.split('\\').filter(|part| !part.is_empty()).all(|part| {
        if part == "." || part == ".." { return true; }
        if part.ends_with('.') || part.ends_with(' ') { return false; }
        let stem = part.split('.').next().unwrap_or("").trim_end().to_uppercase();
        let numbered = |prefix: &str| stem.strip_prefix(prefix).is_some_and(|n| matches!(n, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "\u{b9}" | "\u{b2}" | "\u{b3}"));
        !(matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") || numbered("COM") || numbered("LPT"))
    })
}

/// What follows `C:\`, or nothing when the path does not start that way.
fn drive_rest(text: &str) -> Option<&str> {
    let bytes = text.as_bytes();
    (bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\').then(|| &text[3..])
}

/// A resolved path the way people and other programs write it: `C:\…`, not `\\?\C:\…`.
fn shown(real: &Path) -> PathBuf {
    let text = real.display().to_string();
    if let Some(network) = text.strip_prefix("\\\\?\\UNC\\") { return PathBuf::from(format!("\\\\{network}")); }
    text.strip_prefix("\\\\?\\").map(PathBuf::from).unwrap_or_else(|| real.to_path_buf())
}

fn extension(file: &Path) -> String {
    file.extension().map(|ext| ext.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// Built.showable: the kinds a conversation can bring up. Nothing Windows would run is among them.
fn showable(file: &Path) -> bool {
    let ext = extension(file);
    let ext = ext.as_str();
    PICTURES.contains(&ext) || PAGES.contains(&ext) || DOCUMENTS.contains(&ext)
}

// MARK: Files

fn stat(scope: &Scope, wanted: &[Value]) -> Value {
    Value::Array(wanted.iter().enumerate().map(|(index, path)| {
        let found = path.as_str().filter(|_| index < MOST_PATHS).and_then(|raw| scope.file(raw))
            .and_then(|real| std::fs::metadata(real).ok());
        match found {
            Some(meta) => {
                let modified = meta.modified().ok().and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64);
                json!({ "path": path, "isFile": true, "size": meta.len(), "modified": modified.unwrap_or(0) })
            }
            None => json!({ "path": path, "isFile": false, "size": 0, "modified": null }),
        }
    }).collect())
}

fn read_text(file: &Path, limit: u64) -> Option<Value> {
    let size = std::fs::metadata(file).ok()?.len();
    let mut bytes = Vec::with_capacity(limit.min(size) as usize);
    std::fs::File::open(file).ok()?.take(limit).read_to_end(&mut bytes).ok()?;
    let truncated = size > bytes.len() as u64;
    if truncated { drop_half_character(&mut bytes); }
    Some(json!({ "text": String::from_utf8_lossy(&bytes), "truncated": truncated, "size": size }))
}

/// Where a read stopped in the middle of a UTF-8 character, that character goes.
fn drop_half_character(bytes: &mut Vec<u8>) {
    for back in 1..=bytes.len().min(4) {
        let byte = bytes[bytes.len() - back];
        if byte & 0b1100_0000 == 0b1000_0000 { continue; }
        let needs = match byte { b if b >= 0xF0 => 4, b if b >= 0xE0 => 3, b if b >= 0xC0 => 2, _ => 1 };
        if needs > back { bytes.truncate(bytes.len() - back); }
        return;
    }
}

/// The file `rows.open` may hand to the program Windows uses for it: there, allowed, and of a showable kind.
fn open_target(scope: &Scope, raw: &str) -> Result<PathBuf, String> {
    let file = scope.file(raw).ok_or(GONE)?;
    // Judged by the real file, so a harmless name that leads to a program is still a program.
    if !showable(&file) || !showable(Path::new(raw)) { return Err("GBox doesn't open that kind of file.".into()); }
    Ok(file)
}

fn picture_target(scope: &Scope, raw: &str) -> Option<PathBuf> {
    scope.file(raw).filter(|file| PICTURES.contains(&extension(file).as_str()))
}

/// The shell's own "open" for the file: no command line is ever built from the path.
fn open(file: &Path) -> bool {
    #[cfg(windows)]
    { let file = shown(file); native::on_com_thread(move || native::open(&file)).unwrap_or(false) }
    #[cfg(target_os = "macos")]
    { std::process::Command::new("/usr/bin/open").arg(file).spawn().is_ok() }
    #[cfg(not(any(windows, target_os = "macos")))]
    { let _ = file; false }
}

/// A link in a reply: http or https, parsed here, with no sign-in in it.
fn link(text: &str) -> Option<url::Url> {
    if text.chars().count() > 2000 || text.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\') { return None; }
    let lower = text.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) { return None; }
    let url = url::Url::parse(text).ok()?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() || url.host().is_none() { return None; }
    Some(url)
}

fn copy_picture(file: &Path) -> Result<bool, String> {
    #[cfg(windows)]
    {
        // HEIC and TIFF are not decoded here: those go on the clipboard as the file alone.
        let image = decoded(file).map(|image| fitted(image, CLIPBOARD_SIDE).to_rgba8());
        Ok(native::copy(&shown(file), image.as_ref()))
    }
    #[cfg(not(windows))]
    { let _ = (file, CLIPBOARD_SIDE); Err(ELSEWHERE.into()) }
}

type OnUiThread = Box<dyn Fn(Box<dyn FnOnce() + Send>) + Send + Sync>;
static UI_THREAD: OnceLock<OnUiThread> = OnceLock::new();

/// A drag out of the window has to begin on the thread that owns the window. The shell (main.rs) says once,
/// at start-up, how to get there (`AppHandle::run_on_main_thread`); until it has, `rows.startDrag` answers
/// with an error. Nothing but work this file made itself is ever sent through it.
pub fn set_ui_thread(run: OnUiThread) { let _ = UI_THREAD.set(run); }

fn start_drag(file: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        let run = UI_THREAD.get().ok_or("Dragging a file out isn't connected in this build.")?;
        let file = shown(file);
        run(Box::new(move || { native::drag_out(&file); }));
        Ok(())
    }
    #[cfg(not(windows))]
    { let _ = (file, &UI_THREAD); Err(ELSEWHERE.into()) }
}

#[cfg(not(windows))]
const ELSEWHERE: &str = "Not available in this build.";

// MARK: Pictures

struct Made { url: String, width: u32, height: u32 }

/// The picture's size and turn, from the start of the file alone. Nothing is decoded, and a picture too big
/// to decode safely is not a picture here.
fn header(file: &Path) -> Option<(impl image::ImageDecoder, u32, u32, image::metadata::Orientation)> {
    use image::ImageDecoder as _;
    if std::fs::metadata(file).ok()?.len() > PICTURE_BYTES { return None; }
    let mut reader = image::ImageReader::new(std::io::BufReader::new(std::fs::File::open(file).ok()?)).with_guessed_format().ok()?;
    reader.limits(limits());
    let mut decoder = reader.into_decoder().ok()?;
    let (width, height) = decoder.dimensions();
    if !sized(width, height) { return None; }
    let turn = decoder.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    Some((decoder, width, height, turn))
}

fn limits() -> image::Limits {
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(PICTURE_SIDE);
    limits.max_image_height = Some(PICTURE_SIDE);
    limits
}

fn sized(width: u32, height: u32) -> bool {
    width > 0 && height > 0 && width <= PICTURE_SIDE && height <= PICTURE_SIDE && width as u64 * height as u64 <= PICTURE_PIXELS
}

/// PictureLoader.shape: width over height as it will be drawn.
fn shape(file: &Path) -> Option<f64> {
    use image::metadata::Orientation::*;
    let (_, width, height, turn) = header(file)?;
    let sideways = matches!(turn, Rotate90 | Rotate270 | Rotate90FlipH | Rotate270FlipH);
    Some(if sideways { height as f64 / width as f64 } else { width as f64 / height as f64 })
}

/// The first frame, the right way up.
fn decoded(file: &Path) -> Option<image::DynamicImage> {
    let (decoder, _, _, turn) = header(file)?;
    let mut image = image::DynamicImage::from_decoder(decoder).ok()?;
    image.apply_orientation(turn);
    Some(image)
}

/// Scaled down so the longer side is at most `max`. Never up.
fn fitted(image: image::DynamicImage, max: u32) -> image::DynamicImage {
    let (width, height) = (image.width(), image.height());
    let longest = width.max(height);
    if longest <= max { return image; }
    let scale = max as f64 / longest as f64;
    let (wide, tall) = (((width as f64 * scale).round() as u32).max(1), ((height as f64 * scale).round() as u32).max(1));
    // A big step is taken roughly first: the careful filter then has little left to do.
    let near = if longest / max >= 3 { image.thumbnail_exact(wide * 2, tall * 2) } else { image };
    near.resize_exact(wide, tall, image::imageops::FilterType::CatmullRom)
}

/// A `data:` URL: PNG when the picture has see-through parts, JPEG when it has none.
fn data_url(image: &image::DynamicImage) -> Option<String> {
    use image::ImageEncoder as _;
    let mut out = Vec::new();
    let kind = if image.color().has_alpha() {
        let pixels = image.to_rgba8();
        image::codecs::png::PngEncoder::new_with_quality(&mut out, image::codecs::png::CompressionType::Fast, image::codecs::png::FilterType::Adaptive)
            .write_image(pixels.as_raw(), pixels.width(), pixels.height(), image::ExtendedColorType::Rgba8).ok()?;
        "png"
    } else {
        let pixels = image.to_rgb8();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 88)
            .write_image(pixels.as_raw(), pixels.width(), pixels.height(), image::ExtendedColorType::Rgb8).ok()?;
        "jpeg"
    };
    Some(format!("data:image/{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(out)))
}

fn png_url(pixels: &image::RgbaImage) -> Option<String> {
    data_url(&image::DynamicImage::ImageRgba8(pixels.clone()))
}

fn picture(file: &Path, max: u32) -> Option<Made> {
    let image = fitted(decoded(file)?, max);
    Some(Made { url: data_url(&image)?, width: image.width(), height: image.height() })
}

/// A small picture of the file as the file manager shows it. A picture this build can read is drawn here;
/// anything else is asked of the Windows shell (its thumbnail, else its icon), which looks and never opens.
/// The shell is asked only about kinds a conversation can show: a shortcut, say, can name an icon on
/// another machine, and looking at it would go there.
fn thumbnail(file: &Path, side: u32) -> Option<String> {
    if let Some(made) = picture(file, side) { return Some(made.url); }
    if !showable(file) { return None; }
    #[cfg(windows)]
    {
        let file = shown(file);
        let pixels = native::on_com_thread(move || native::thumbnail(&file, side)).flatten()?;
        png_url(&pixels)
    }
    #[cfg(not(windows))]
    { let _ = png_url; None }
}

// MARK: Pictures on the web (WebPictures)

const WEB_LIMIT: u64 = 12 * 1024 * 1024;
/// A drawing is text, and a large one is a way to keep this PC busy: far less is plenty for a logo.
const SVG_LIMIT: usize = 4 * 1024 * 1024;
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) GBox";
const HOPS: usize = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Problem { NotAllowed, NotAPicture, TooBig, Unreachable }

impl Problem {
    fn name(self) -> &'static str {
        match self {
            Problem::NotAllowed => "notAllowed",
            Problem::NotAPicture => "notAPicture",
            Problem::TooBig => "tooBig",
            Problem::Unreachable => "unreachable",
        }
    }
}

/// WebPictures.allowed: only a public https address, judged by the host this parser reports.
fn allowed(text: &str) -> Option<url::Url> {
    if text.chars().count() > 2000 || text.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\') { return None; }
    // As written, before any parser tidies it: nothing escaped, no sign-in, no trailing dot in the host.
    let written = text.get(..8).filter(|start| start.eq_ignore_ascii_case("https://")).map(|_| &text[8..])?;
    let authority = written.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains(['%', '@']) { return None; }
    let url = url::Url::parse(text).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() { return None; }
    let Some(url::Host::Domain(host)) = url.host() else { return None };
    let host = host.to_lowercase();
    if !host.contains('.') || host.contains(':') || host.ends_with('.') || host.starts_with('.') { return None; }
    if host.chars().all(|c| c.is_ascii_digit() || c == '.') { return None; }
    if [".local", ".localhost", ".internal", ".lan", ".home", ".home.arpa", ".test", ".invalid"].iter().any(|ending| host.ends_with(ending)) { return None; }
    (url.as_str().chars().count() <= 2000).then_some(url)
}

/// An address out on the internet: not this PC, the local network, or anything set aside for special use.
fn public(address: std::net::IpAddr) -> bool {
    use std::net::{IpAddr, Ipv4Addr};
    fn four(ip: Ipv4Addr) -> bool {
        let [a, b, c, _] = ip.octets();
        !(a == 0 || a == 10 || a == 127 || a >= 224
            || (a == 100 && (64..128).contains(&b))
            || (a == 169 && b == 254)
            || (a == 172 && (16..32).contains(&b))
            || (a == 192 && b == 168)
            || (a == 192 && b == 0 && (c == 0 || c == 2))
            || (a == 192 && b == 88 && c == 99)
            || (a == 198 && (b == 18 || b == 19))
            || (a == 198 && b == 51 && c == 100)
            || (a == 203 && b == 0 && c == 113))
    }
    match address {
        IpAddr::V4(ip) => four(ip),
        IpAddr::V6(ip) => {
            let parts = ip.segments();
            let inner = |high: u16, low: u16| four(Ipv4Addr::new((high >> 8) as u8, high as u8, (low >> 8) as u8, low as u8));
            // An IPv4 address carried inside an IPv6 one is judged as the IPv4 address it is.
            if parts[..5] == [0, 0, 0, 0, 0] && (parts[5] == 0xffff || parts[5] == 0) { return parts[5] == 0xffff && inner(parts[6], parts[7]); }
            if parts[..6] == [0x64, 0xff9b, 0, 0, 0, 0] { return inner(parts[6], parts[7]); }
            if parts[0] == 0x2002 { return inner(parts[1], parts[2]); }
            // Only the global unicast block, less the parts set aside for documentation and tunnels to elsewhere.
            parts[0] & 0xe000 == 0x2000 && !(parts[0] == 0x2001 && (parts[1] == 0x0db8 || parts[1] == 0))
        }
    }
}

/// The rules a fetch goes by. Outside this file's own tests there is one set, `STRICT`, and no way to another.
struct Net {
    #[cfg(test)]
    this_computer: bool,
}

impl Net {
    #[cfg(not(test))]
    const STRICT: Net = Net {};
    #[cfg(test)]
    const STRICT: Net = Net { this_computer: false };

    fn allowed(&self, text: &str) -> Option<url::Url> {
        #[cfg(test)]
        if self.this_computer {
            return url::Url::parse(text).ok().filter(|url| url.scheme() == "http" && url.host_str() == Some("127.0.0.1"));
        }
        allowed(text)
    }

    fn reachable(&self, address: std::net::IpAddr) -> bool {
        #[cfg(test)]
        if self.this_computer { return address.is_loopback(); }
        public(address)
    }

    fn https_only(&self) -> bool {
        #[cfg(test)]
        if self.this_computer { return false; }
        true
    }
}

/// Looks a name up once, refuses it when any of its addresses points inwards, and hands back exactly the
/// addresses it checked: the connection goes to those and is never looked up again.
struct Checked(&'static Net);

impl ureq::Resolver for Checked {
    fn resolve(&self, netloc: &str) -> std::io::Result<Vec<std::net::SocketAddr>> {
        let found: Vec<std::net::SocketAddr> = std::net::ToSocketAddrs::to_socket_addrs(netloc)?.collect();
        if found.is_empty() || found.iter().any(|address| !self.0.reachable(address.ip())) {
            return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "not a public address"));
        }
        Ok(found)
    }
}

/// One GET that carries nothing of the user's: no cookies sent or kept, no sign-in, no cache, no proxy.
/// Each redirect is judged like a first address. Answers the bytes and the type the server gave them.
fn fetch(net: &'static Net, first: url::Url) -> Result<(Vec<u8>, Option<String>), Problem> {
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .try_proxy_from_env(false)
        .https_only(net.https_only())
        .max_idle_connections(0)
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(15))
        .timeout_write(Duration::from_secs(15))
        .user_agent(USER_AGENT)
        .resolver(Checked(net))
        .build();
    let deadline = Instant::now() + Duration::from_secs(40);
    let mut url = first;
    for _ in 0..=HOPS {
        if Instant::now() >= deadline { return Err(Problem::Unreachable); }
        // A status of 400 or more (a sign-in challenge among them) comes back as an error: never answered.
        let response = agent.request_url("GET", &url).set("Accept", "image/*").call().map_err(|_| Problem::Unreachable)?;
        let status = response.status();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            url = response.header("Location").and_then(|to| url.join(to).ok()).and_then(|next| net.allowed(next.as_str())).ok_or(Problem::Unreachable)?;
            continue;
        }
        if status != 200 { return Err(Problem::Unreachable); }
        if response.header("Content-Length").and_then(|length| length.trim().parse::<u64>().ok()).is_some_and(|length| length > WEB_LIMIT) {
            return Err(Problem::TooBig);
        }
        let kind = response.header("Content-Type").map(|kind| kind.split(';').next().unwrap_or("").trim().to_lowercase()).filter(|kind| !kind.is_empty());
        if !kind_allowed(kind.as_deref()) { return Err(Problem::NotAPicture); }
        let mut reader = response.into_reader();
        let mut data = Vec::new();
        let mut piece = [0u8; 64 * 1024];
        loop {
            let count = reader.read(&mut piece).map_err(|_| Problem::Unreachable)?;
            if count == 0 { break; }
            data.extend_from_slice(&piece[..count]);
            if data.len() as u64 > WEB_LIMIT { return Err(Problem::TooBig); }
            if Instant::now() >= deadline { return Err(Problem::Unreachable); }
        }
        return Ok((data, kind));
    }
    Err(Problem::Unreachable)
}

fn kind_allowed(kind: Option<&str>) -> bool {
    match kind {
        None => true,
        Some(kind) => kind.starts_with("image/") || matches!(kind, "application/octet-stream" | "binary/octet-stream" | "text/xml" | "application/xml"),
    }
}

/// FNV-1a, 64 bits, of the address: the name a fetched picture is kept under. (The Mac app starts from
/// 1469598103934665603, the usual starting value less its last digit, so its names differ; nothing reads both.)
fn stem(address: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in address.bytes() { hash = (hash ^ byte as u64).wrapping_mul(1_099_511_628_211); }
    format!("web-{hash:x}")
}

fn pictures_folder(paths: &Paths, b: &BoxProfile) -> PathBuf { paths.temp(b).join("pictures") }

/// WebPictures.kept: where this box keeps the picture, if it has fetched it. Never touches the network.
fn kept(paths: &Paths, b: &BoxProfile, address: &str) -> Option<String> {
    let folder = pictures_folder(paths, b);
    ["png", "jpg", "gif", "webp"].iter().map(|ext| folder.join(format!("{}.{ext}", stem(address))))
        .find(|file| file.is_file()).map(|file| file.display().to_string())
}

type Shared = Arc<(Mutex<Option<Result<String, Problem>>>, Condvar)>;
static UNDERWAY: OnceLock<Mutex<HashMap<String, Shared>>> = OnceLock::new();

/// WebPictures.load: fetches a picture into the box's temp space and answers its file there. Two asks for
/// the same box and address share one fetch.
fn load(net: &'static Net, paths: &Paths, b: &BoxProfile, address: &str) -> Result<String, Problem> {
    let url = net.allowed(address).ok_or(Problem::NotAllowed)?;
    if let Some(path) = kept(paths, b, address) { return Ok(path); }
    let key = format!("{}|{address}", b.id);
    let underway = UNDERWAY.get_or_init(Default::default);
    let (slot, mine) = {
        let mut all = underway.lock().unwrap();
        match all.get(&key) {
            Some(slot) => (slot.clone(), false),
            None => {
                let slot: Shared = Arc::new((Mutex::new(None), Condvar::new()));
                all.insert(key.clone(), slot.clone());
                (slot, true)
            }
        }
    };
    if !mine {
        let mut answer = slot.0.lock().unwrap();
        while answer.is_none() { answer = slot.1.wait(answer).unwrap(); }
        return answer.clone().unwrap();
    }
    let result = fetch(net, url).and_then(|(data, kind)| store(paths, b, address, &data, kind.as_deref()));
    underway.lock().unwrap().remove(&key);
    *slot.0.lock().unwrap() = Some(result.clone());
    slot.1.notify_all();
    result
}

/// WebPictures.save: what came back is kept only if it is a picture, and a drawing only as a picture of itself.
fn store(paths: &Paths, b: &BoxProfile, address: &str, data: &[u8], kind: Option<&str>) -> Result<String, Problem> {
    if data.is_empty() { return Err(Problem::NotAPicture); }
    if data.len() as u64 > WEB_LIMIT { return Err(Problem::TooBig); }
    if !kind_allowed(kind) { return Err(Problem::NotAPicture); }
    let (bytes, ext) = match pixels(data) {
        Some((format, _)) if matches!(format, image::ImageFormat::Png | image::ImageFormat::Jpeg | image::ImageFormat::Gif | image::ImageFormat::WebP) => {
            let ext = match format { image::ImageFormat::Png => "png", image::ImageFormat::Jpeg => "jpg", image::ImageFormat::Gif => "gif", _ => "webp" };
            (data.to_vec(), ext)
        }
        // Anything else that decodes is kept as a PNG.
        Some((_, image)) => {
            let mut out = std::io::Cursor::new(Vec::new());
            image.write_to(&mut out, image::ImageFormat::Png).map_err(|_| Problem::NotAPicture)?;
            (out.into_inner(), "png")
        }
        None => (drawn(data).ok_or(Problem::NotAPicture)?, "png"),
    };
    let folder = pictures_folder(paths, b);
    crate::engine::make_private_dir(&paths.temp(b));
    crate::engine::make_private_dir(&folder);
    let file = folder.join(format!("{}.{ext}", stem(address)));
    crate::engine::write_private(&file, &bytes).map_err(|_| Problem::Unreachable)?;
    Ok(file.display().to_string())
}

/// What the bytes are and their first frame, if they decode as a picture of a reasonable size.
fn pixels(data: &[u8]) -> Option<(image::ImageFormat, image::DynamicImage)> {
    use image::ImageDecoder as _;
    let mut reader = image::ImageReader::new(std::io::Cursor::new(data)).with_guessed_format().ok()?;
    let format = reader.format()?;
    reader.limits(limits());
    let decoder = reader.into_decoder().ok()?;
    let (width, height) = decoder.dimensions();
    if !sized(width, height) { return None; }
    Some((format, image::DynamicImage::from_decoder(decoder).ok()?))
}

/// An SVG drawing, drawn once into a PNG. Drawing it runs nothing: there is no script engine here at all,
/// text is left out (no fonts are loaded), and a picture it refers to, in a file, on the web or inside
/// itself, is never read.
fn drawn(data: &[u8]) -> Option<Vec<u8>> {
    use resvg::{tiny_skia, usvg};
    if data.len() > SVG_LIMIT { return None; }
    let head = String::from_utf8_lossy(&data[..data.len().min(2048)]).to_lowercase();
    if !head.contains("<svg") { return None; }
    let mut options = usvg::Options::default();
    options.resources_dir = None;
    options.image_href_resolver = usvg::ImageHrefResolver { resolve_data: Box::new(|_, _, _| None), resolve_string: Box::new(|_, _| None) };
    let tree = usvg::Tree::from_data(data, &options).ok()?;
    let (width, height) = (tree.size().width(), tree.size().height());
    if !(width > 0.0 && height > 0.0) { return None; }
    let longest = width.max(height);
    let scale = (1600.0 / longest).min((800.0 / longest).max(1.0));
    let (wide, tall) = (((width * scale).round() as u32).max(1), ((height * scale).round() as u32).max(1));
    if wide > 4096 || tall > 4096 { return None; }
    let mut canvas = tiny_skia::Pixmap::new(wide, tall)?;
    resvg::render(&tree, tiny_skia::Transform::from_scale(wide as f32 / width, tall as f32 / height), &mut canvas.as_mut());
    canvas.encode_png().ok()
}

// MARK: What only Windows can do

#[cfg(windows)]
mod native {
    use std::path::Path;
    use windows::core::{implement, w, BOOL, HRESULT, HSTRING, PCWSTR};
    use windows::Win32::Foundation::{GlobalFree, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, HANDLE, HGLOBAL, SIZE, S_OK};
    use windows::Win32::Graphics::Gdi::{CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, HGDIOBJ};
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, IBindCtx, IDataObject, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData};
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    use windows::Win32::System::Ole::{DoDragDrop, IDropSource, IDropSource_Impl, OleInitialize, OleUninitialize, DROPEFFECT, DROPEFFECT_COPY};
    use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows::Win32::UI::Shell::{IShellItem, IShellItemImageFactory, SHCreateItemFromParsingName, ShellExecuteW, BHID_DataObject, SIIGBF_RESIZETOFIT};
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    const CF_DIB: u32 = 8;
    const CF_HDROP: u32 = 15;

    fn wide(path: &Path) -> HSTRING { HSTRING::from(path.as_os_str()) }

    /// The shell's own objects want a thread set up for them, and the thread a call arrives on is not ours
    /// to set up: the work is done on one made for it.
    pub fn on_com_thread<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        std::thread::spawn(move || unsafe {
            let ready = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).is_ok();
            let out = work();
            if ready { CoUninitialize(); }
            out
        }).join().ok()
    }

    /// The "open" verb on the file itself. There are no parameters and no command line.
    pub fn open(file: &Path) -> bool {
        let result = unsafe { ShellExecuteW(None, w!("open"), &wide(file), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
        result.0 as usize > 32
    }

    /// IShellItemImageFactory::GetImage: the file's thumbnail, else its icon, as Explorer would show it.
    pub fn thumbnail(file: &Path, side: u32) -> Option<image::RgbaImage> {
        unsafe {
            let factory: IShellItemImageFactory = SHCreateItemFromParsingName(&wide(file), None::<&IBindCtx>).ok()?;
            let bitmap = factory.GetImage(SIZE { cx: side as i32, cy: side as i32 }, SIIGBF_RESIZETOFIT).ok()?;
            let object = HGDIOBJ(bitmap.0);
            let mut about = BITMAP::default();
            let known = GetObjectW(object, std::mem::size_of::<BITMAP>() as i32, Some(&mut about as *mut BITMAP as *mut _)) != 0;
            let (width, height) = (about.bmWidth, about.bmHeight.abs());
            let mut pixels = vec![0u8; if known && width > 0 && height > 0 && width <= 1024 && height <= 1024 { (width * height * 4) as usize } else { 0 }];
            let mut read = 0;
            if !pixels.is_empty() {
                // Asked for top row first, four bytes a pixel, whatever the bitmap itself is.
                let mut info = BITMAPINFO { bmiHeader: BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: width,
                                                                         biHeight: -height, biPlanes: 1, biBitCount: 32, ..Default::default() },
                                            ..Default::default() };
                let screen = CreateCompatibleDC(None);
                read = GetDIBits(screen, bitmap, 0, height as u32, Some(pixels.as_mut_ptr() as *mut _), &mut info, DIB_RGB_COLORS);
                let _ = DeleteDC(screen);
            }
            let _ = DeleteObject(object);
            if read != height || pixels.is_empty() { return None; }
            // Blue first, and colour already multiplied by how solid it is. A bitmap with no solidity at all
            // is a plain one that never had any.
            let solid = pixels.chunks_exact(4).all(|pixel| pixel[3] == 0);
            for pixel in pixels.chunks_exact_mut(4) {
                pixel.swap(0, 2);
                let alpha = pixel[3] as u32;
                if solid { pixel[3] = 255; }
                else if alpha > 0 && alpha < 255 { for part in &mut pixel[..3] { *part = ((*part as u32 * 255 + alpha / 2) / alpha).min(255) as u8; } }
            }
            image::RgbaImage::from_raw(width as u32, height as u32, pixels)
        }
    }

    /// Memory the clipboard can take over.
    unsafe fn global(bytes: &[u8]) -> Option<HGLOBAL> {
        let handle = GlobalAlloc(GMEM_MOVEABLE, bytes.len()).ok()?;
        let to = GlobalLock(handle) as *mut u8;
        if to.is_null() {
            let _ = GlobalFree(Some(handle));
            return None;
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), to, bytes.len());
        let _ = GlobalUnlock(handle);
        Some(handle)
    }

    /// Once the clipboard has taken the memory it is the clipboard's; until then it is ours to free.
    unsafe fn put(format: u32, bytes: &[u8]) -> bool {
        let Some(handle) = global(bytes) else { return false };
        if SetClipboardData(format, Some(HANDLE(handle.0))).is_ok() { return true; }
        let _ = GlobalFree(Some(handle));
        false
    }

    /// The file itself (so it pastes as a file) and its picture (so it pastes as a picture).
    pub fn copy(file: &Path, picture: Option<&image::RgbaImage>) -> bool {
        // DROPFILES: where the names start, a point, two flags (the second: the names are wide), then the names.
        let mut files: Vec<u8> = Vec::new();
        for field in [20u32, 0, 0, 0, 1] { files.extend_from_slice(&field.to_le_bytes()); }
        for unit in std::os::windows::ffi::OsStrExt::encode_wide(file.as_os_str()).chain([0, 0]) { files.extend_from_slice(&unit.to_le_bytes()); }

        let mut bitmap: Vec<u8> = Vec::new();
        let mut png: Vec<u8> = Vec::new();
        if let Some(picture) = picture {
            let (width, height) = picture.dimensions();
            let header = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: width as i32, biHeight: height as i32,
                                            biPlanes: 1, biBitCount: 32, biSizeImage: width * height * 4, ..Default::default() };
            bitmap.extend_from_slice(unsafe { std::slice::from_raw_parts(&header as *const BITMAPINFOHEADER as *const u8, std::mem::size_of::<BITMAPINFOHEADER>()) });
            // Bottom row first, blue first, on white: most programs that take a bitmap know nothing of see-through.
            for row in picture.rows().rev() {
                for pixel in row {
                    let [red, green, blue, alpha] = pixel.0.map(u32::from);
                    let on_white = |part: u32| ((part * alpha + 255 * (255 - alpha) + 127) / 255) as u8;
                    bitmap.extend_from_slice(&[on_white(blue), on_white(green), on_white(red), 255]);
                }
            }
            let mut out = std::io::Cursor::new(Vec::new());
            if picture.write_to(&mut out, image::ImageFormat::Png).is_ok() { png = out.into_inner(); }
        }
        unsafe {
            // Another program may be holding the clipboard for a moment.
            let mut open = false;
            for _ in 0..10 {
                if OpenClipboard(None).is_ok() { open = true; break; }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            if !open { return false; }
            let mut done = false;
            if EmptyClipboard().is_ok() {
                done = put(CF_HDROP, &files);
                if !bitmap.is_empty() { done = put(CF_DIB, &bitmap) || done; }
                // Programs that understand see-through pictures look for this one first.
                let named = RegisterClipboardFormatW(w!("PNG"));
                if !png.is_empty() && named != 0 { put(named, &png); }
            }
            let _ = CloseClipboard();
            done
        }
    }

    /// Lets the drag go on while the button is held, and ends it when the button comes up or Esc is pressed.
    #[implement(IDropSource)]
    struct Source;

    impl IDropSource_Impl for Source_Impl {
        fn QueryContinueDrag(&self, escape: BOOL, keys: MODIFIERKEYS_FLAGS) -> HRESULT {
            if escape.as_bool() { DRAGDROP_S_CANCEL } else if keys.0 & MK_LBUTTON.0 == 0 { DRAGDROP_S_DROP } else { S_OK }
        }
        fn GiveFeedback(&self, _effect: DROPEFFECT) -> HRESULT { DRAGDROP_S_USEDEFAULTCURSORS }
    }

    /// Hands the file to whatever it is dragged onto, as a copy: a drag never moves a file out of a box.
    /// Runs on the thread that owns the window, and returns when the drag is over.
    pub fn drag_out(file: &Path) -> bool {
        unsafe {
            // The button came up before the message got here: there is no drag to begin, and beginning one
            // now would drop the file wherever the pointer happens to be.
            if GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000 == 0 { return false; }
            let ready = OleInitialize(None).is_ok();
            let dragged = (|| -> windows::core::Result<()> {
                let item: IShellItem = SHCreateItemFromParsingName(&wide(file), None::<&IBindCtx>)?;
                let data: IDataObject = item.BindToHandler(None::<&IBindCtx>, &BHID_DataObject)?;
                let source: IDropSource = Source.into();
                let mut effect = DROPEFFECT(0);
                DoDragDrop(&data, &source, DROPEFFECT_COPY, &mut effect).ok()
            })().is_ok();
            if ready { OleUninitialize(); }
            dragged
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// Only here: fetches go to a stand-in server on this computer, by the same code as the real ones.
    static HERE: Net = Net { this_computer: true };
    static STRICT: Net = Net::STRICT;

    struct World { home: PathBuf, paths: Paths, work: BoxProfile, personal: BoxProfile }

    impl World {
        fn all(&self) -> [BoxProfile; 2] { [self.work.clone(), self.personal.clone()] }
        fn ask(&self, b: &BoxProfile, name: &str, args: Value) -> Value {
            call(&self.paths, b, &self.all(), name, &args).expect("a rows call").expect("an answer")
        }
        fn refused(&self, b: &BoxProfile, name: &str, args: Value) -> bool {
            call(&self.paths, b, &self.all(), name, &args).expect("a rows call").is_err()
        }
        fn scope(&self, b: &BoxProfile, folder: Option<&Path>) -> Scope {
            Scope::new(&self.paths, b, &self.all(), folder.map(|f| f.display().to_string()).as_deref())
        }
    }

    impl Drop for World {
        fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.home); }
    }

    fn boxed(id: &str, name: &str, slug: &str) -> BoxProfile {
        BoxProfile { id: id.into(), name: name.into(), color_hex: "4C8DFF".into(), suite: None, created_at: "2026-12-07T00:00:00Z".into(),
                     slug: slug.into(), pin_salt: None, pin_hash: None, hidden: None, touch_id: None, pinned_org: None,
                     pinned_account: None, glyph: None, web_pictures: None }
    }

    /// Two boxes in a throwaway folder: nothing real is read or written.
    fn world(name: &str) -> World {
        let home = std::env::temp_dir().join(format!("gbox-rows-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let paths = Paths::new(home.join("user"), Some(home.clone()));
        let work = boxed("0A1B2C3D-0000-4000-8000-000000000001", "Work", "work");
        let personal = boxed("1B2C3D4E-0000-4000-8000-000000000002", "Personal", "personal");
        for b in [&work, &personal] { crate::engine::prepare_folders(&paths, b); }
        World { home, paths, work, personal }
    }

    fn put(file: &Path, bytes: &[u8]) -> String {
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, bytes).unwrap();
        file.display().to_string()
    }

    fn png(width: u32, height: u32) -> Vec<u8> {
        let image = image::RgbaImage::from_fn(width, height, |x, _| image::Rgba([(x % 256) as u8, 60, 200, if x < width / 2 { 255 } else { 120 }]));
        let mut out = std::io::Cursor::new(Vec::new());
        image.write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    fn encoded(width: u32, height: u32, format: image::ImageFormat) -> Vec<u8> {
        let image = image::RgbImage::from_fn(width, height, |x, y| image::Rgb([(x * 5 % 256) as u8, (y * 9 % 256) as u8, 90]));
        let mut out = std::io::Cursor::new(Vec::new());
        image.write_to(&mut out, format).unwrap();
        out.into_inner()
    }

    /// A JPEG that says, in its EXIF, which way up it is to be shown.
    fn turned_jpeg(width: u32, height: u32, orientation: u8) -> Vec<u8> {
        let plain = encoded(width, height, image::ImageFormat::Jpeg);
        let mut exif = b"Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0".to_vec();
        exif.extend_from_slice(&[orientation, 0, 0, 0, 0, 0, 0]);
        let mut out = plain[..2].to_vec();
        out.extend_from_slice(&[0xFF, 0xE1]);
        out.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
        out.extend_from_slice(&exif);
        out.extend_from_slice(&plain[2..]);
        out
    }

    fn from_data_url(url: &str) -> (String, image::DynamicImage) {
        let (head, data) = url.split_once(";base64,").unwrap();
        let bytes = base64::engine::general_purpose::STANDARD.decode(data).unwrap();
        (head.to_string(), image::load_from_memory(&bytes).unwrap())
    }

    #[test]
    fn other_calls_are_not_rows_calls() {
        let w = world("names");
        assert!(call(&w.paths, &w.work, &w.all(), "store.get", &json!({})).is_none());
        assert!(call(&w.paths, &w.work, &w.all(), "rows.everything", &json!({})).unwrap().is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_box_sees_its_own_files_and_the_sessions_folder_and_nothing_else() {
        let w = world("stat");
        let project = w.home.join("project");
        let elsewhere = w.home.join("elsewhere");
        let mine = put(&w.paths.chat_home(&w.work).join("mine.png"), b"x");
        let theirs = put(&w.paths.chat_home(&w.personal).join("theirs.png"), b"xy");
        let report = put(&project.join("my report.pdf"), b"xyz");
        let outside = put(&elsewhere.join("x.png"), b"x");
        let temp = put(&w.paths.temp(&w.work).join("pictures").join("shot.png"), b"x");
        crate::engine::save_state(&w.paths, &w.work, &json!({ "folder": project.display().to_string(), "recentFolders": [] }));
        let folder = project.display().to_string();
        let files = |b: &BoxProfile, folder: Value, paths: Vec<String>| -> Vec<bool> {
            w.ask(b, "rows.stat", json!({ "box": b.id, "folder": folder, "paths": paths })).as_array().unwrap().iter()
                .map(|answer| answer["isFile"].as_bool().unwrap()).collect()
        };

        let climbing = format!("{folder}/../elsewhere/x.png");
        let asked = vec![mine.clone(), theirs.clone(), report.clone(), outside.clone(), temp.clone(), "mine.png".to_string(),
                         format!("{mine}\0.png"), folder.clone(), climbing, format!("{folder}/missing.png"), String::new()];
        let answer = w.ask(&w.work, "rows.stat", json!({ "box": w.work.id, "folder": folder, "paths": asked }));
        let found: Vec<bool> = answer.as_array().unwrap().iter().map(|a| a["isFile"].as_bool().unwrap()).collect();
        assert_eq!(found, [true, false, true, false, true, false, false, false, false, false, false]);
        // Each answer carries the path exactly as it was asked, in order.
        assert_eq!(answer.as_array().unwrap().iter().map(|a| a["path"].as_str().unwrap().to_string()).collect::<Vec<_>>(), asked);
        assert_eq!(answer[2]["size"], 3);
        assert!(answer[2]["modified"].as_u64().unwrap() > 1_600_000_000_000);
        assert_eq!(answer[1], json!({ "path": theirs, "isFile": false, "size": 0, "modified": null }));

        // The folder is a claim. One the box's own records don't back is no folder at all.
        assert_eq!(files(&w.work, json!(elsewhere.display().to_string()), vec![outside.clone(), report.clone(), mine.clone()]), [false, false, true]);
        assert_eq!(files(&w.work, Value::Null, vec![report.clone(), mine.clone()]), [false, true]);
        assert_eq!(files(&w.personal, json!(folder), vec![report.clone(), mine.clone(), theirs.clone()]), [false, false, true]);
        // The same folder spelled another way is still the box's folder.
        assert_eq!(files(&w.work, json!(format!("{folder}/")), vec![report.clone()]), [true]);
        assert_eq!(files(&w.work, json!(format!("{}/elsewhere/../project", w.home.display())), vec![report.clone()]), [true]);

        // A link out of the box, or out of the folder, leads nowhere.
        std::os::unix::fs::symlink(w.paths.chat_home(&w.personal), w.paths.chat_home(&w.work).join("borrowed")).unwrap();
        std::os::unix::fs::symlink(&theirs, project.join("link.png")).unwrap();
        std::os::unix::fs::symlink(&outside, project.join("out.png")).unwrap();
        std::os::unix::fs::symlink(&mine, project.join("in.png")).unwrap();
        let through = w.paths.chat_home(&w.work).join("borrowed").join("theirs.png").display().to_string();
        assert_eq!(files(&w.work, json!(folder), vec![through, format!("{folder}/link.png"), format!("{folder}/out.png"), format!("{folder}/in.png")]),
                   [false, false, false, true]);

        // A session working in a folder that holds every box still never sees another box.
        crate::engine::save_state(&w.paths, &w.work, &json!({ "folder": "/nowhere", "recentFolders": [w.home.display().to_string()] }));
        assert_eq!(files(&w.work, json!(w.home.display().to_string()), vec![theirs.clone(), outside.clone(), mine.clone()]), [false, true, true]);
        // And never the regular, un-boxed apps' own folders.
        let regular = put(&w.paths.default_claude_config.join("shot.png"), b"x");
        assert_eq!(files(&w.work, json!(w.home.display().to_string()), vec![regular]), [false]);

        // No more than 64 paths are looked at.
        let many = files(&w.work, Value::Null, vec![mine.clone(); 70]);
        assert!(many[..64].iter().all(|found| *found) && many[64..].iter().all(|found| !*found) && many.len() == 70);
    }

    #[cfg(unix)]
    #[test]
    fn only_showable_kinds_are_ever_opened() {
        let w = world("open");
        let project = w.home.join("project");
        crate::engine::save_state(&w.paths, &w.work, &json!({ "folder": project.display().to_string() }));
        let report = put(&project.join("report.pdf"), b"x");
        let script = put(&project.join("run.sh"), b"#!/bin/sh\n");
        let program = put(&project.join("tool.EXE"), b"MZ");
        let shortcut = put(&project.join("page.lnk"), b"x");
        let bare = put(&project.join("Makefile"), b"x");
        let theirs = put(&w.paths.chat_home(&w.personal).join("theirs.png"), b"x");
        let mine = put(&w.paths.chat_home(&w.work).join("mine.PNG"), b"x");
        std::os::unix::fs::symlink(&script, project.join("safe.pdf")).unwrap();
        let scope = w.scope(&w.work, Some(&project));
        assert!(open_target(&scope, &report).is_ok() && open_target(&scope, &mine).is_ok());
        for refused in [&script, &program, &shortcut, &bare, &project.join("safe.pdf").display().to_string()] {
            assert_eq!(open_target(&scope, refused).unwrap_err(), "GBox doesn't open that kind of file.", "{refused}");
        }
        for gone in [&theirs, &project.join("missing.pdf").display().to_string(), &project.display().to_string()] {
            assert_eq!(open_target(&scope, gone).unwrap_err(), GONE, "{gone}");
        }
        for kind in ["exe", "com", "bat", "cmd", "ps1", "vbs", "js", "msi", "lnk", "scr", "hta", "url", "swift", "txt", ""] {
            assert!(!showable(Path::new(&format!("/a/b.{kind}"))), "{kind}");
        }
        assert!(showable(Path::new("/a/b.JPG")) && showable(Path::new("/a/b.svg")) && showable(Path::new("/a/b.pdf")));
        // Only a picture goes on the clipboard.
        assert!(picture_target(&scope, &mine).is_some() && picture_target(&scope, &report).is_none() && picture_target(&scope, &theirs).is_none());
        // Through the front door, nothing that is refused is started.
        assert!(w.refused(&w.work, "rows.open", json!({ "box": w.work.id, "folder": project.display().to_string(), "path": script })));
        assert!(w.refused(&w.work, "rows.open", json!({ "box": w.work.id, "folder": null, "path": report })));
        assert!(w.refused(&w.work, "rows.reveal", json!({ "box": w.work.id, "folder": null, "path": theirs })));
        assert!(w.refused(&w.work, "rows.startDrag", json!({ "box": w.work.id, "folder": null, "path": theirs })));
        assert!(w.refused(&w.work, "rows.startDrag", json!({ "box": w.work.id, "folder": project.display().to_string(), "path": shortcut })));
        assert_eq!(w.ask(&w.work, "rows.thumbnail", json!({ "box": w.work.id, "folder": project.display().to_string(), "path": shortcut, "side": 64 })), Value::Null);
        assert_eq!(w.ask(&w.work, "rows.copyPicture", json!({ "box": w.work.id, "folder": null, "path": theirs })), false);
        #[cfg(not(windows))]
        for name in ["rows.copyPicture", "rows.startDrag"] {
            let answer = call(&w.paths, &w.work, &w.all(), name, &json!({ "box": w.work.id, "folder": null, "path": mine })).unwrap();
            assert_eq!(answer.unwrap_err(), "Not available in this build.");
        }
    }

    #[test]
    fn only_web_links_are_handed_to_the_browser() {
        for good in ["http://example.com", "https://example.com/a?b=1#c", "http://localhost:3000/app", "HTTPS://Example.com/"] {
            assert!(link(good).is_some(), "{good}");
        }
        let long = format!("https://example.com/{}", "a".repeat(2000));
        for bad in ["file:///etc/hosts", "claude://open", "codex://x", "mailto:a@b.c", "ms-settings:privacy", "javascript:alert(1)",
                    "https://user:pw@example.com/", "https://user@example.com/", "https://a b.com/", "https://example.com/\n", " https://example.com/",
                    "https:\\\\example.com", "example.com", "", "https://", long.as_str()] {
            assert!(link(bad).is_none(), "{bad}");
        }
        let w = world("link");
        assert!(w.refused(&w.work, "rows.openLink", json!({ "box": w.work.id, "url": "file:///etc/hosts" })));
    }

    #[test]
    fn windows_paths_that_are_more_than_a_name_are_refused() {
        for good in [r"C:\Users\me\a.png", "C:/Users/me/a.png", r"\\?\C:\long\a.png", r"\\server\share\a.png", r"C:\a\..\b.png", r"d:\a b\c.d.png",
                     r"C:\a\console.png", r"C:\a\com10.png", r"C:\"] {
            assert!(windows_plain(good), "{good}");
        }
        for bad in [r"\\.\C:\a", r"\\.\pipe\x", r"//./pipe/x", r"\\?\UNC\server\share\a", r"\\?\Volume{1}\a", r"\\?\GLOBALROOT\Device\x", r"\??\C:\a",
                    r"C:\a\CON", r"C:\a\nul.png", r"C:\a\NUL", r"C:\a\COM1", r"C:\a\lpt9.txt", r"C:\a\aux\b.png", r"C:\a\prn .txt", r"C:\a\conin$",
                    r"C:\a\file.png:stream", r"C:\a\file.png::$DATA", r"C:a.png", r"\a.png", "a.png", r"C:\a\b.png.", r"C:\a\b.png ",
                    r"C:\a\b?.png", r"C:\a\b*.png", "C:\\a\\b\u{1}.png", r"\\server", r"\\server\sh:are\a", r"\\\share\a", ""] {
            assert!(!windows_plain(bad), "{bad}");
        }
        assert_eq!(shown(Path::new(r"\\?\C:\a\b.png")), PathBuf::from(r"C:\a\b.png"));
        assert_eq!(shown(Path::new(r"\\?\UNC\server\share\b.png")), PathBuf::from(r"\\server\share\b.png"));
        assert_eq!(shown(Path::new("/a/b.png")), PathBuf::from("/a/b.png"));
        assert!(!plain("") && !plain("a/b.png") && !plain("/a/b\0.png"));
    }

    #[test]
    fn pictures_come_back_scaled_turned_and_never_too_big() {
        let w = world("pictures");
        let home = w.paths.chat_home(&w.work);
        let see_through = put(&home.join("a.png"), &png(400, 200));
        let turned = put(&home.join("turned.jpg"), &turned_jpeg(40, 20, 6));
        let bitmap = put(&home.join("b.bmp"), &encoded(30, 60, image::ImageFormat::Bmp));
        let wide = put(&home.join("wide.png"), &png(17_000, 2));
        let not_one = put(&home.join("fake.png"), b"<html>not a picture</html>");
        let drawing = put(&home.join("logo.svg"), br#"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"/>"#);
        let theirs = put(&w.paths.chat_home(&w.personal).join("theirs.png"), &png(40, 20));
        let args = |path: &str| json!({ "box": w.work.id, "folder": null, "path": path });
        let with = |path: &str, key: &str, value: u32| { let mut args = args(path); args[key] = json!(value); args };

        assert_eq!(w.ask(&w.work, "rows.pictureShape", args(&see_through)), 2.0);
        assert_eq!(w.ask(&w.work, "rows.pictureShape", args(&bitmap)), 0.5);
        // Shown on its side: the shape is the turned one, and so is the picture.
        assert_eq!(w.ask(&w.work, "rows.pictureShape", args(&turned)), 0.5);
        for none in [&wide, &not_one, &drawing, &theirs, &home.display().to_string()] {
            assert_eq!(w.ask(&w.work, "rows.pictureShape", args(none)), Value::Null, "{none}");
            assert_eq!(w.ask(&w.work, "rows.picture", with(none, "max", 1100)), Value::Null, "{none}");
        }

        let small = w.ask(&w.work, "rows.picture", with(&see_through, "max", 100));
        assert_eq!((small["width"].as_u64(), small["height"].as_u64()), (Some(100), Some(50)));
        let (kind, image) = from_data_url(small["url"].as_str().unwrap());
        assert_eq!(kind, "data:image/png");
        assert_eq!((image.width(), image.height()), (100, 50));
        assert!(image.color().has_alpha());
        // Never scaled up, and `max` is kept between 16 and 3200.
        let whole = w.ask(&w.work, "rows.picture", with(&see_through, "max", 50_000));
        assert_eq!((whole["width"].as_u64(), whole["height"].as_u64()), (Some(400), Some(200)));
        let least = w.ask(&w.work, "rows.picture", with(&see_through, "max", 1));
        assert_eq!((least["width"].as_u64(), least["height"].as_u64()), (Some(16), Some(8)));

        let upright = w.ask(&w.work, "rows.picture", with(&turned, "max", 1100));
        assert_eq!((upright["width"].as_u64(), upright["height"].as_u64()), (Some(20), Some(40)));
        let (kind, image) = from_data_url(upright["url"].as_str().unwrap());
        assert_eq!(kind, "data:image/jpeg");
        assert_eq!((image.width(), image.height()), (20, 40));

        // A thumbnail is at most 256 on a side, whatever is asked.
        let thumb = w.ask(&w.work, "rows.thumbnail", with(&see_through, "side", 9999));
        assert_eq!(from_data_url(thumb.as_str().unwrap()).1.width(), 256);
        let thumb = w.ask(&w.work, "rows.thumbnail", with(&see_through, "side", 32));
        assert_eq!(from_data_url(thumb.as_str().unwrap()).1.width(), 32);
        assert_eq!(w.ask(&w.work, "rows.thumbnail", with(&theirs, "side", 32)), Value::Null);

        assert!(sized(16_384, 7000) && !sized(16_385, 10) && !sized(12_000, 12_000) && !sized(0, 10));
        // A file too large to be a picture is not read at all.
        let big = home.join("big.png");
        let file = std::fs::File::create(&big).unwrap();
        file.set_len(PICTURE_BYTES + 1).unwrap();
        assert!(header(&big).is_none());
    }

    #[test]
    fn text_is_read_up_to_a_limit_and_secrets_never() {
        let w = world("text");
        let home = w.paths.chat_home(&w.work);
        let read = |path: &str, limit: u64| w.ask(&w.work, "rows.readText", json!({ "box": w.work.id, "folder": null, "path": path, "limit": limit }));
        let note = put(&home.join("note.md"), "a\u{e9}\u{20ac}z".as_bytes());
        assert_eq!(read(&note, 100), json!({ "text": "a\u{e9}\u{20ac}z", "truncated": false, "size": 7 }));
        // A character cut in half at the end is dropped.
        assert_eq!(read(&note, 2), json!({ "text": "a", "truncated": true, "size": 7 }));
        assert_eq!(read(&note, 3), json!({ "text": "a\u{e9}", "truncated": true, "size": 7 }));
        assert_eq!(read(&note, 5), json!({ "text": "a\u{e9}", "truncated": true, "size": 7 }));
        assert_eq!(read(&note, 6), json!({ "text": "a\u{e9}\u{20ac}", "truncated": true, "size": 7 }));
        assert_eq!(read(&note, 0), json!({ "text": "", "truncated": true, "size": 7 }));
        let broken = put(&home.join("broken.txt"), &[b'a', 0xFF, b'b']);
        assert_eq!(read(&broken, 100)["text"], "a\u{fffd}b");
        let long = put(&home.join("long.txt"), &vec![b'a'; TEXT_LIMIT as usize + 10]);
        let most = read(&long, u64::MAX / 2);
        assert_eq!((most["text"].as_str().unwrap().len() as u64, most["truncated"].as_bool()), (TEXT_LIMIT, Some(true)));

        assert_eq!(read(&home.display().to_string(), 100), Value::Null);
        assert_eq!(read(&put(&w.paths.chat_home(&w.personal).join("theirs.md"), b"private"), 100), Value::Null);
        // The box's own keys, sign-ins and browser profile stay where they are.
        for secret in [w.paths.secrets_file(&w.work), w.paths.claude_config(&w.work).join(".credentials.json"), w.paths.code_config(&w.work),
                       w.paths.codex_home(&w.work).join("auth.json"), w.paths.codex_config(&w.work), w.paths.web(&w.work).join("Cookies"),
                       w.paths.data(&w.work).join("config.json")] {
            assert_eq!(read(&put(&secret, b"KEY=sk-not-a-real-one"), 100), Value::Null, "{}", secret.display());
        }
        assert_eq!(read(&put(&w.paths.claude_config(&w.work).join("plans").join("plan.md"), b"1. plan"), 100)["text"], "1. plan");

        // A pipe is not a file: asking for it answers at once instead of waiting on it for ever.
        #[cfg(unix)]
        {
            let pipe = home.join("pipe.txt");
            if std::process::Command::new("mkfifo").arg(&pipe).status().map(|s| s.success()).unwrap_or(false) {
                assert_eq!(read(&pipe.display().to_string(), 100), Value::Null);
            }
        }
    }

    #[test]
    fn only_a_public_https_address_is_ever_fetched() {
        for good in ["https://img.example.com/a/mark.png", "https://cdn.example.com/logo?id=7", "https://files.example.com:8443/x/photo.JPG",
                     "HTTPS://Example.COM/x.png"] {
            assert!(allowed(good).is_some(), "{good}");
        }
        let long = format!("https://example.com/{}.png", "a".repeat(2000));
        for bad in ["http://plain.example.com/a.png", "https://localhost/a.png", "https://127.0.0.1/a.png", "https://user:pw@host.example.com/a.png",
                    "https://user@host.example.com/a.png", "https://printer.local/a.png", "https://intranet/a.png", "file:///etc/hosts",
                    "https://[::1]/a.png", "https://[2606:4700::1111]/a.png", "https://0x7f.1/a.png", "https://2130706433/a.png", "https://127.1/a.png",
                    "https://0177.0.0.1/a.png", "https://1.2.3.4/a.png", "https://example.com./a.png", "https://exam%70le.com/a.png",
                    "https://%6c%6fcalhost/a.png", "https://box.home.arpa/a.png", "https://a.test/a.png", "https://nas.lan/a.png", "https://x.internal/a.png",
                    "https://a.localhost/a.png", "https://router.home/a.png", "https://x.invalid/a.png", "https://example.com\\@printer.local/a.png",
                    " https://example.com/a.png", "https://example.com/a b.png", "https://exa\tmple.com/a.png", "https:///example.com/a.png",
                    "https:/example.com/a.png", "https://.example.com/a.png", "ftp://example.com/a.png", "", long.as_str()] {
            assert!(allowed(bad).is_none(), "{bad}");
        }
        for inward in ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
                       "255.255.255.255", "198.18.0.1", "192.0.2.1", "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1",
                       "::ffff:192.168.1.1", "64:ff9b::7f00:1", "2002:7f00:1::1", "2001:db8::1", "::7f00:1"] {
            assert!(!public(inward.parse().unwrap()), "{inward}");
        }
        for outward in ["1.1.1.1", "93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:1.1.1.1", "64:ff9b::101:101"] {
            assert!(public(outward.parse().unwrap()), "{outward}");
        }
        // A public name that points inwards is refused where the name is looked up, before any connection.
        use ureq::Resolver as _;
        assert!(Checked(&STRICT).resolve("127.0.0.1:443").is_err());
        assert!(Checked(&STRICT).resolve("localhost:443").is_err());
        assert!(Checked(&HERE).resolve("127.0.0.1:443").is_ok());
        assert_eq!(stem("https://img.example.com/a/mark.png"), format!("web-{:x}", {
            let mut hash = 0xcbf29ce484222325u64;
            for byte in "https://img.example.com/a/mark.png".bytes() { hash = (hash ^ byte as u64).wrapping_mul(0x100000001b3); }
            hash
        }));
        assert_eq!(stem(""), "web-cbf29ce484222325");
    }

    /// A stand-in for the web on this computer. Remembers every request it was sent, word for word.
    struct Web { port: u16, seen: Arc<Mutex<Vec<String>>> }

    impl Web {
        fn start() -> Web {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let seen: Arc<Mutex<Vec<String>>> = Default::default();
            let record = seen.clone();
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    let Ok(mut stream) = stream else { continue };
                    let record = record.clone();
                    std::thread::spawn(move || {
                        let mut head = Vec::new();
                        let mut byte = [0u8; 1];
                        while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).map(|n| n == 1).unwrap_or(false) { head.push(byte[0]); }
                        let head = String::from_utf8_lossy(&head).to_string();
                        let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
                        record.lock().unwrap().push(head);
                        answer(&mut stream, &path, port);
                    });
                }
            });
            Web { port, seen }
        }
        fn at(&self, path: &str) -> String { format!("http://127.0.0.1:{}{path}", self.port) }
        fn asked(&self, path: &str) -> usize {
            self.seen.lock().unwrap().iter().filter(|head| head.split_whitespace().nth(1) == Some(path)).count()
        }
        fn count(&self) -> usize { self.seen.lock().unwrap().len() }
    }

    fn answer(stream: &mut std::net::TcpStream, path: &str, port: u16) {
        let mut send = |status: &str, headers: &str, body: &[u8], length: bool| {
            let length = if length { format!("Content-Length: {}\r\n", body.len()) } else { String::new() };
            let _ = stream.write_all(format!("HTTP/1.1 {status}\r\n{headers}{length}Connection: close\r\n\r\n").as_bytes());
            let _ = stream.write_all(body);
        };
        let svg = br##"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#00338D"/><script>alert(1)</script><image href="file:///etc/hosts" width="10" height="10"/></svg>"##;
        match path.split('?').next().unwrap_or("") {
            "/logo.svg" => send("200 OK", "Content-Type: image/svg+xml\r\n", svg, true),
            "/plain.svg" => send("200 OK", "Content-Type: text/xml; charset=utf-8\r\n", svg, true),
            "/page.png" => send("200 OK", "Content-Type: text/html; charset=utf-8\r\n", b"<html><body>not a picture</body></html>", true),
            "/junk.png" => send("200 OK", "Content-Type: image/png\r\n", &[7u8; 400], true),
            "/empty.png" => send("200 OK", "Content-Type: image/png\r\n", b"", true),
            "/huge.png" => send("200 OK", "Content-Type: image/png\r\nContent-Length: 12582913\r\n", b"", false),
            "/endless.png" => {
                send("200 OK", "Content-Type: image/png\r\n", b"", false);
                let piece = vec![7u8; 1024 * 1024];
                for _ in 0..14 { if stream.write_all(&piece).is_err() { break; } }
            }
            "/moved.png" => send("302 Found", "Location: /dot.png?moved\r\n", b"", true),
            "/away.png" => send("302 Found", "Location: http://10.255.255.1/a.png\r\n", b"", true),
            "/down.png" => send("301 Moved", "Location: http://localhost/a.png\r\n", b"", true),
            "/round.png" => send("302 Found", &format!("Location: http://127.0.0.1:{port}/round.png\r\n"), b"", true),
            "/secret.png" => send("401 Unauthorized", "WWW-Authenticate: Basic realm=\"x\"\r\n", b"", true),
            "/missing.png" => send("404 Not Found", "Content-Type: image/png\r\n", &png(8, 8), true),
            "/picture.bmp" => send("200 OK", "Content-Type: application/octet-stream\r\n", &encoded(12, 6, image::ImageFormat::Bmp), true),
            "/photo.jpg" => send("200 OK", "", &encoded(12, 6, image::ImageFormat::Jpeg), true),
            "/slow.png" => {
                std::thread::sleep(Duration::from_millis(400));
                send("200 OK", "Content-Type: image/png\r\n", &png(8, 8), true);
            }
            _ => send("200 OK", "Content-Type: image/png\r\nSet-Cookie: seen=yes; Path=/\r\n", &png(8, 8), true),
        }
    }

    #[test]
    fn pictures_on_the_web_are_fetched_checked_and_kept_in_the_boxs_own_space() {
        let w = world("web");
        let web = Web::start();
        let get = |b: &BoxProfile, path: &str| load(&HERE, &w.paths, b, &web.at(path));
        let work_space = w.paths.temp(&w.work).join("pictures");

        // An SVG is drawn once and only the PNG is kept: wider than tall, as the drawing was.
        let drawing = get(&w.work, "/logo.svg").unwrap();
        assert!(drawing.ends_with(".png") && Path::new(&drawing).starts_with(&work_space));
        let read = image::open(&drawing).unwrap();
        assert_eq!((read.width(), read.height()), (800, 400));
        assert_eq!(read.to_rgba8().get_pixel(400, 200).0, [0x00, 0x33, 0x8D, 0xFF]);
        assert!(!std::fs::read(&drawing).unwrap().windows(4).any(|part| part == b"<svg"));
        assert!(std::fs::read_dir(&work_space).unwrap().count() == 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&work_space).unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(std::fs::metadata(&drawing).unwrap().permissions().mode() & 0o777, 0o600);
        }
        // The same picture is not fetched twice.
        assert_eq!(get(&w.work, "/logo.svg").as_deref(), Ok(drawing.as_str()));
        assert_eq!(web.asked("/logo.svg"), 1);
        assert_eq!(kept(&w.paths, &w.work, &web.at("/logo.svg")).as_deref(), Some(drawing.as_str()));
        // Another box fetches its own copy into its own space.
        assert_eq!(kept(&w.paths, &w.personal, &web.at("/logo.svg")), None);
        let other = get(&w.personal, "/logo.svg").unwrap();
        assert!(other != drawing && Path::new(&other).starts_with(w.paths.temp(&w.personal)));
        assert_eq!(web.asked("/logo.svg"), 2);
        assert!(get(&w.work, "/plain.svg").unwrap().ends_with(".png"));

        // PNG and JPEG are kept as they came; anything else that decodes is written again as PNG.
        let dot = get(&w.work, "/dot.png").unwrap();
        assert_eq!(std::fs::read(&dot).unwrap(), png(8, 8));
        assert!(get(&w.work, "/photo.jpg").unwrap().ends_with(".jpg"));
        let bitmap = get(&w.work, "/picture.bmp").unwrap();
        assert!(bitmap.ends_with(".png") && image::open(&bitmap).unwrap().width() == 12);

        // What is not a picture is not kept.
        for path in ["/page.png", "/junk.png", "/empty.png"] {
            assert_eq!(get(&w.work, path), Err(Problem::NotAPicture), "{path}");
            assert_eq!(kept(&w.paths, &w.work, &web.at(path)), None);
        }
        // Too big: by what the server says, and by what actually arrives when it says nothing.
        assert_eq!(get(&w.work, "/huge.png"), Err(Problem::TooBig));
        assert_eq!(get(&w.work, "/endless.png"), Err(Problem::TooBig));
        for path in ["/missing.png", "/secret.png"] { assert_eq!(get(&w.work, path), Err(Problem::Unreachable), "{path}"); }
        // A sign-in challenge is never answered: asked once, and left.
        assert_eq!(web.asked("/secret.png"), 1);

        // A redirect is followed only to an address a first request could go to, and not for ever.
        assert!(get(&w.work, "/moved.png").is_ok());
        assert_eq!(web.asked("/dot.png?moved"), 1);
        for path in ["/away.png", "/down.png", "/round.png"] { assert_eq!(get(&w.work, path), Err(Problem::Unreachable), "{path}"); }
        assert_eq!(web.asked("/round.png"), HOPS + 1);

        // Two asks at once for the same box and address share one fetch.
        let (first, second) = std::thread::scope(|scope| {
            let one = scope.spawn(|| get(&w.work, "/slow.png"));
            let two = scope.spawn(|| get(&w.work, "/slow.png"));
            (one.join().unwrap(), two.join().unwrap())
        });
        assert!(first.is_ok() && first == second);
        assert_eq!(web.asked("/slow.png"), 1);

        // Nothing of the user's went along, on any request: the server offered a cookie early on.
        let seen = web.seen.lock().unwrap().clone();
        assert!(seen.len() > 20);
        for head in &seen {
            let lower = head.to_lowercase();
            let names: Vec<&str> = lower.lines().skip(1).filter_map(|line| line.split_once(':').map(|(name, _)| name)).collect();
            assert!(names.iter().all(|name| ["host", "user-agent", "accept"].contains(name)), "{head}");
            assert!(lower.starts_with("get ") && lower.contains("accept: image/*\r\n") && head.contains(&format!("User-Agent: {USER_AGENT}\r\n")), "{head}");
        }
        drop(seen);

        // The real rules refuse this computer without asking the network, whatever the page sends.
        let before = web.count();
        for address in [web.at("/dot.png"), "https://localhost/a.png".to_string(), format!("https://127.0.0.1:{}/dot.png", web.port)] {
            assert_eq!(load(&STRICT, &w.paths, &w.work, &address), Err(Problem::NotAllowed));
            assert_eq!(w.ask(&w.work, "rows.webPictureLoad", json!({ "box": w.work.id, "url": address })), json!({ "problem": "notAllowed" }));
            assert_eq!(w.ask(&w.work, "rows.webPictureKept", json!({ "box": w.work.id, "url": address })), Value::Null);
        }
        assert_eq!(web.count(), before);
    }

    #[test]
    fn a_kept_picture_is_found_again_by_its_own_box_only() {
        let w = world("kept");
        let address = "https://img.example.com/a/mark.png";
        let path = store(&w.paths, &w.work, address, &png(8, 8), Some("image/png")).unwrap();
        assert_eq!(Path::new(&path), w.paths.temp(&w.work).join("pictures").join(format!("{}.png", stem(address))));
        assert_eq!(w.ask(&w.work, "rows.webPictureKept", json!({ "box": w.work.id, "url": address })), json!(path));
        assert_eq!(w.ask(&w.personal, "rows.webPictureKept", json!({ "box": w.personal.id, "url": address })), Value::Null);
        // Already kept: answered from the disk, with no fetch at all.
        assert_eq!(w.ask(&w.work, "rows.webPictureLoad", json!({ "box": w.work.id, "url": address })), json!({ "path": path }));
        // And the rows can show it.
        let shown = w.ask(&w.work, "rows.picture", json!({ "box": w.work.id, "folder": null, "path": path, "max": 1100 }));
        assert_eq!(shown["width"], 8);
        assert_eq!(w.ask(&w.personal, "rows.picture", json!({ "box": w.personal.id, "folder": null, "path": path, "max": 1100 })), Value::Null);

        assert_eq!(store(&w.paths, &w.work, "https://img.example.com/b.png", &png(8, 8), Some("text/html")), Err(Problem::NotAPicture));
        assert_eq!(store(&w.paths, &w.work, "https://img.example.com/c.png", &png(17_000, 2), Some("image/png")), Err(Problem::NotAPicture));
        assert!(kind_allowed(None) && kind_allowed(Some("image/avif")) && kind_allowed(Some("application/xml")) && !kind_allowed(Some("text/plain")));
        // A long thin drawing is scaled to fit; what is not a drawing is not drawn.
        assert!(drawn(br#"<svg xmlns="http://www.w3.org/2000/svg" width="5000" height="10"/>"#).is_some());
        assert!(drawn(b"<html><svg></html>").is_none() && drawn(b"not a drawing").is_none());
    }
}
