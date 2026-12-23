mod audio_probe;
mod os_native;

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use tg_core::acoustic_split::{
    AcousticClass, AcousticSplitInput, AcousticSplitOutput, F0Frame, PinnedCut, SplitGranularity,
};
use tg_core::model::{
    CollectionFormat, CollectionItem, ContourBox, ContourPath, EngineInfo, IpaCandidate,
    IpaConvertResult, IpaSymbolInfo, LinearSeg, ParsedDocument, PraatMatch, SliceOptions, TextGrid,
    TextGridFormat, TierDiagnostics, YunlongStepResult,
};
use tg_core::nn::finetune::{SegFinetuneOptions, VadFinetuneOptions};
use tg_core::nn::{
    AcousticSnapPeak, AcousticSnapResult, ActiveModelsInfo, ModelProfileMeta, SegFinetuneSession,
    VadFinetuneSession, VadParams, VadSegment,
};
use tg_dsp::{AudioAnalysisSummary, AudioSummary};

// =========================================================================
// Raw Binary IPC Framing Helpers & Tolerant SampleRate Deserializer
// =========================================================================

fn deserialize_sample_rate_u32<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    struct SampleRateVisitor;

    impl<'de> serde::de::Visitor<'de> for SampleRateVisitor {
        type Value = u32;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("a positive integer or finite floating-point sample rate")
        }

        fn visit_u64<E>(self, v: u64) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            u32::try_from(v).map_err(|_| E::custom(format!("sampleRate out of u32 range: {v}")))
        }

        fn visit_i64<E>(self, v: i64) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            if v < 0 {
                return Err(E::custom(format!("negative sampleRate: {v}")));
            }
            u32::try_from(v as u64)
                .map_err(|_| E::custom(format!("sampleRate out of u32 range: {v}")))
        }

        fn visit_f64<E>(self, v: f64) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            if !v.is_finite() || v < 0.0 {
                return Err(E::custom(format!("invalid floating-point sampleRate: {v}")));
            }
            let rounded = v.round();
            if rounded > (u32::MAX as f64) {
                return Err(E::custom(format!("sampleRate out of u32 range: {v}")));
            }
            Ok(rounded as u32)
        }
    }

    deserializer.deserialize_any(SampleRateVisitor)
}

fn extract_raw_body<'a>(request: &'a tauri::ipc::Request<'_>) -> Result<&'a [u8], String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(bytes.as_slice()),
        tauri::ipc::InvokeBody::Json(_) => Err("expected raw binary IPC payload".to_string()),
    }
}

fn unpack_binary_frame_raw<'a, M: serde::de::DeserializeOwned>(
    raw: &'a [u8],
) -> Result<(M, &'a [u8]), String> {
    if raw.len() < 4 {
        return Err("truncated binary IPC frame header".to_string());
    }
    let meta_len = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize;
    let payload_start = 4usize
        .checked_add(meta_len)
        .filter(|&end| end <= raw.len())
        .ok_or_else(|| "invalid binary IPC metadata length".to_string())?;
    let meta: M = serde_json::from_slice(&raw[4..payload_start])
        .map_err(|e| format!("invalid binary IPC metadata JSON: {e}"))?;
    Ok((meta, &raw[payload_start..]))
}

fn unpack_binary_frame<'a, M: serde::de::DeserializeOwned>(
    request: &'a tauri::ipc::Request<'_>,
) -> Result<(M, &'a [u8]), String> {
    let raw = extract_raw_body(request)?;
    unpack_binary_frame_raw(raw)
}

/// Packs a binary IPC frame: `[u32 meta_json_len LE][meta_json utf-8][payload...]`.
/// Paired with `unpackBinaryFrame` (Little-Endian) in `TauriBridge.ts` and `tg-wasm`.
fn pack_binary_frame<M: serde::Serialize>(meta: &M, payload: &[u8]) -> Result<Vec<u8>, String> {
    let meta_bytes =
        serde_json::to_vec(meta).map_err(|e| format!("failed to serialize IPC metadata: {e}"))?;
    let meta_len = u32::try_from(meta_bytes.len())
        .map_err(|_| "IPC metadata exceeds 4 GiB limit".to_string())?;
    let mut frame = Vec::with_capacity(4 + meta_bytes.len() + payload.len());
    frame.extend_from_slice(&meta_len.to_le_bytes());
    frame.extend_from_slice(&meta_bytes);
    frame.extend_from_slice(payload);
    Ok(frame)
}

fn decode_le_f32_slice(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if bytes.len() % 4 != 0 {
        return Err(format!("invalid f32 PCM byte length: {}", bytes.len()));
    }
    let count = bytes.len() / 4;
    #[cfg(target_endian = "little")]
    {
        let mut out = vec![0.0f32; count];
        if count > 0 {
            // SAFETY: Little-endian target; `bytes.len() == count * 4`, copying raw bytes into initialized `Vec<f32>`.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    bytes.as_ptr(),
                    out.as_mut_ptr() as *mut u8,
                    bytes.len(),
                );
            }
        }
        Ok(out)
    }
    #[cfg(not(target_endian = "little"))]
    {
        let mut out = Vec::with_capacity(count);
        for &chunk in bytes.as_chunks::<4>().0 {
            out.push(f32::from_le_bytes(chunk));
        }
        Ok(out)
    }
}

fn pack_vad_posterior_track(
    track: &tg_core::nn::hybrid::VadPosteriorTrack,
) -> Result<Vec<u8>, String> {
    let num_frames = u32::try_from(track.num_frames)
        .map_err(|_| "VAD posterior frame count overflow".to_string())?;
    let vad_len = u32::try_from(track.p_vad.len())
        .map_err(|_| "VAD posterior buffer overflow".to_string())?;
    let obs_len = u32::try_from(track.p_obstruent.len())
        .map_err(|_| "VAD obstruent buffer overflow".to_string())?;
    let stop_len = u32::try_from(track.p_stop_cl.len())
        .map_err(|_| "VAD stop-closure buffer overflow".to_string())?;

    let mut out = Vec::with_capacity(
        28 + track.p_vad.len() + track.p_obstruent.len() + track.p_stop_cl.len(),
    );
    out.extend_from_slice(&track.hop_ms.to_le_bytes());
    out.extend_from_slice(&track.origin_sec.to_le_bytes());
    out.extend_from_slice(&num_frames.to_le_bytes());
    out.extend_from_slice(&vad_len.to_le_bytes());
    out.extend_from_slice(&obs_len.to_le_bytes());
    out.extend_from_slice(&stop_len.to_le_bytes());
    out.extend_from_slice(&track.p_vad);
    out.extend_from_slice(&track.p_obstruent);
    out.extend_from_slice(&track.p_stop_cl);
    Ok(out)
}

// =========================================================================
// Thread-Safe PathScope Guard (Least-Privilege + Companion Stem Scope)
// =========================================================================

const MAX_ALLOWED_DIRS: usize = 1024;
const MAX_ALLOWED_FILES: usize = 1024;
const MAX_COMPANION_STEMS: usize = 1024;
const SCOPE_PERSIST_FILENAME: &str = "authorized-scope.json";
const STYLE_SIDECAR_SUFFIX: &str = ".tgstyle.json";

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedCompanionStem {
    dir: String,
    stem: String,
}

#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedPathScope {
    #[serde(default)]
    allowed_dirs: Vec<String>,
    #[serde(default)]
    allowed_files: Vec<String>,
    #[serde(default)]
    companion_stems: Vec<PersistedCompanionStem>,
}

#[derive(Debug, Clone)]
struct CompanionStemEntry {
    dir: PathBuf,
    dir_key: PathBuf,
    stem_lower: String,
}

#[derive(Debug, Default)]
struct PathScopeInner {
    allowed_dirs: Vec<(PathBuf, PathBuf)>,
    allowed_dir_keys: HashSet<PathBuf>,
    allowed_files: Vec<(PathBuf, PathBuf)>,
    allowed_file_keys: HashSet<PathBuf>,
    companion_stems: Vec<CompanionStemEntry>,
    companion_stem_keys: HashSet<(PathBuf, String)>,
    app_data_dir: Option<PathBuf>,
    scope_file: Option<PathBuf>,
    home_dir: Option<PathBuf>,
}

struct PathScope {
    inner: RwLock<PathScopeInner>,
    persist_scheduled: AtomicBool,
}

static PATH_SCOPE: OnceLock<PathScope> = OnceLock::new();
static OPENED_LAUNCH_FILES: OnceLock<Mutex<VecDeque<String>>> = OnceLock::new();

fn path_scope() -> &'static PathScope {
    PATH_SCOPE.get_or_init(|| PathScope {
        inner: RwLock::new(PathScopeInner::default()),
        persist_scheduled: AtomicBool::new(false),
    })
}

fn opened_launch_files() -> &'static Mutex<VecDeque<String>> {
    OPENED_LAUNCH_FILES.get_or_init(|| Mutex::new(VecDeque::new()))
}

fn is_ascii_drive_prefix(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes.len() == 2 || bytes[2] == b'\\' || bytes[2] == b'/')
}

fn is_windows_verbatim_disk_str(s: &str) -> bool {
    s.strip_prefix(r"\\?\")
        .map(is_ascii_drive_prefix)
        .unwrap_or(false)
}

fn strip_ascii_prefix_ignore_case<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    debug_assert!(prefix.is_ascii());
    let head = s.as_bytes().get(..prefix.len())?;
    if head.eq_ignore_ascii_case(prefix.as_bytes()) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

fn strip_ascii_suffix_ignore_case<'a>(s: &'a str, suffix: &str) -> Option<&'a str> {
    debug_assert!(suffix.is_ascii());
    let tail_start = s.len().checked_sub(suffix.len())?;
    if s.as_bytes()[tail_start..].eq_ignore_ascii_case(suffix.as_bytes()) {
        Some(&s[..tail_start])
    } else {
        None
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn strip_windows_verbatim_str(s: &str) -> Option<String> {
    let rest = s.strip_prefix(r"\\?\")?;
    if let Some(tail) = strip_ascii_prefix_ignore_case(rest, r"UNC\") {
        if !tail.is_empty() {
            return Some(format!(r"\\{tail}"));
        }
        return None;
    }
    if is_ascii_drive_prefix(rest) {
        return Some(rest.to_string());
    }
    None
}

fn strip_windows_verbatim(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(s) = path.to_str() {
            if let Some(stripped) = strip_windows_verbatim_str(s) {
                return PathBuf::from(stripped);
            }
        }
        path.to_path_buf()
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

fn normalize_scope_key(path: &Path) -> PathBuf {
    let stripped = strip_windows_verbatim(path);
    #[cfg(windows)]
    {
        PathBuf::from(stripped.to_string_lossy().to_lowercase())
    }
    #[cfg(not(windows))]
    {
        stripped
    }
}

/// Extracts normalized `"//server/share"` from a raw UNC or VerbatimUNC string,
/// returning `Ok(None)` for non-UNC local paths (`C:\...`, `\\?\C:\...`, `/unix/...`)
/// and `Err(...)` for malformed UNC or device namespace strings.
fn extract_raw_unc_share_key(trimmed: &str) -> Result<Option<String>, String> {
    if is_windows_verbatim_disk_str(trimmed) {
        return Ok(None);
    }
    if trimmed.starts_with(r"\\.\") || trimmed.starts_with("//./") || trimmed.starts_with("//?/") {
        return Err("出于安全限制，不允许访问设备命名空间路径".to_string());
    }

    let unc_body = if let Some(rest) = trimmed.strip_prefix(r"\\?\") {
        if let Some(tail) = strip_ascii_prefix_ignore_case(rest, r"UNC\") {
            Some(tail)
        } else {
            return Err("出于安全限制，不允许访问非磁盘设备或卷路径".to_string());
        }
    } else if let Some(rest) = trimmed.strip_prefix(r"\\") {
        Some(rest)
    } else if let Some(rest) = trimmed.strip_prefix("//") {
        Some(rest)
    } else {
        None
    };

    let Some(body) = unc_body else {
        return Ok(None);
    };

    let mut segs = body.split(['\\', '/']).filter(|s| !s.is_empty());
    let Some(server) = segs.next() else {
        return Err("无效的网络共享 (UNC) 路径".to_string());
    };
    let Some(share) = segs.next() else {
        return Err("无效的网络共享 (UNC) 路径".to_string());
    };
    if matches!(server, "." | "?" | "..") || matches!(share, "." | "..") {
        return Err("无效的网络共享 (UNC) 主机或共享名".to_string());
    }
    if server.contains(':') || share.contains(':') {
        return Err("UNC 主机或共享名包含非法冒号字符".to_string());
    }
    for seg in segs {
        if seg == ".." {
            return Err("路径中不允许包含上级目录遍历 (..)".to_string());
        }
        #[cfg(windows)]
        if seg.contains(':') {
            return Err("文件名包含非法冒号字符".to_string());
        }
    }

    Ok(Some(format!(
        "//{}/{}",
        server.to_ascii_lowercase(),
        share.to_ascii_lowercase()
    )))
}

/// Validates path hygiene (empty, control chars, `..` traversal, device namespaces,
/// illegal Windows colons). Allows `VerbatimDisk` (`\\?\C:\...`) and syntactically
/// well-formed UNC paths; callers handling untrusted IPC strings additionally enforce
/// `PathScope::ensure_raw_unc_preauthorized` before touching the filesystem.
fn validate_raw_path_hygiene(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("路径不能为空".to_string());
    }
    if trimmed.chars().any(|c| c == '\0' || c.is_control()) {
        return Err("路径包含非法控制字符".to_string());
    }

    // Reject device namespaces while allowing VerbatimDisk (`\\?\C:\...`) and valid UNC syntax.
    let _ = extract_raw_unc_share_key(trimmed)?;

    // If this is a Windows `\\?\C:\...` verbatim disk path on a non-Windows host (e.g. unit tests)
    // or Windows host, check traversal on the stripped view as well so `\\?\C:\a\..\b` is caught
    // even though Win32 verbatim prefixes disable OS-level `.`/`..` normalization.
    let check_slice = if is_windows_verbatim_disk_str(trimmed) {
        &trimmed[4..]
    } else {
        trimmed
    };
    if check_slice
        .split(['\\', '/'])
        .any(|seg| seg == "..")
    {
        return Err("路径中不允许包含上级目录遍历 (..)".to_string());
    }

    let p = Path::new(trimmed);
    for comp in p.components() {
        match comp {
            Component::ParentDir => {
                return Err("路径中不允许包含上级目录遍历 (..)".to_string());
            }
            #[cfg(windows)]
            Component::Prefix(prefix) => {
                use std::path::Prefix;
                match prefix.kind() {
                    Prefix::Disk(_)
                    | Prefix::VerbatimDisk(_)
                    | Prefix::UNC(_, _)
                    | Prefix::VerbatimUNC(_, _) => {}
                    _ => {
                        return Err("不支持的路径前缀（禁止设备或卷命名空间路径）".to_string());
                    }
                }
            }
            #[cfg(windows)]
            Component::Normal(seg) => {
                if seg.to_string_lossy().contains(':') {
                    return Err("文件名包含非法冒号字符".to_string());
                }
            }
            _ => {}
        }
    }
    Ok(trimmed)
}

fn is_canonical_prefix_unsafe(canonical: &Path) -> bool {
    let s = canonical.to_string_lossy();
    if s.starts_with(r"\\.\") || s.starts_with("//./") {
        return true;
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        if let Some(Component::Prefix(prefix)) = canonical.components().next() {
            return match prefix.kind() {
                Prefix::Disk(_) | Prefix::VerbatimDisk(_) => false,
                Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
                    let srv = server.to_string_lossy();
                    let shr = share.to_string_lossy();
                    srv.is_empty()
                        || shr.is_empty()
                        || srv == "."
                        || srv == "?"
                }
                _ => true,
            };
        }
        false
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn extract_unc_share_key_from_path(path: &Path) -> Option<String> {
    let s = path.to_string_lossy();
    extract_raw_unc_share_key(s.trim()).ok().flatten()
}

fn contains_component_subseq(haystack: &[String], needle: &[&str]) -> bool {
    if needle.is_empty() || haystack.len() < needle.len() {
        return false;
    }
    haystack
        .windows(needle.len())
        .any(|win| win.iter().zip(needle.iter()).all(|(a, b)| a == b))
}

fn is_protected_app_file(
    canonical: &Path,
    app_data_dir: Option<&Path>,
    scope_file: Option<&Path>,
) -> bool {
    let key = normalize_scope_key(canonical);
    if let Some(app_dir) = app_data_dir {
        let app_key = normalize_scope_key(app_dir);
        if !app_key.as_os_str().is_empty() && (key == app_key || key.starts_with(&app_key)) {
            return true;
        }
    }
    if let Some(sf) = scope_file {
        let sf_key = normalize_scope_key(sf);
        if key == sf_key {
            return true;
        }
        if let Some(sf_parent) = sf.parent() {
            let parent_key = normalize_scope_key(sf_parent);
            if !parent_key.as_os_str().is_empty()
                && (key == parent_key || key.starts_with(&parent_key))
            {
                return true;
            }
        }
    }
    false
}

fn is_sensitive_system_path(
    canonical: &Path,
    app_data_dir: Option<&Path>,
    scope_file: Option<&Path>,
) -> bool {
    if is_protected_app_file(canonical, app_data_dir, scope_file) {
        return true;
    }

    let key = normalize_scope_key(canonical);
    let stripped = strip_windows_verbatim(canonical);

    // Collect lowercased normal path segments for cross-OS sensitive directory/profile checks.
    let mut lower_comps: Vec<String> = Vec::new();
    for comp in stripped.components() {
        if let Component::Normal(seg) = comp {
            let lower = seg.to_string_lossy().to_ascii_lowercase();
            if matches!(
                lower.as_str(),
                ".ssh"
                    | ".gnupg"
                    | ".aws"
                    | ".kube"
                    | ".azure"
                    | ".netrc"
                    | ".npmrc"
                    | ".pypirc"
                    | ".git-credentials"
            ) {
                return true;
            }
            lower_comps.push(lower);
        }
    }

    // Cross-platform user credential stores, browser profiles, and autostart persistence dirs:
    // - macOS: Library/Keychains, Library/Cookies, Library/LaunchAgents, Library/LaunchDaemons,
    //          Chrome/Firefox/Chromium/Edge/Brave profiles
    // - Linux: .config/google-chrome, .mozilla/firefox, .local/share/keyrings, .config/autostart
    // - Windows: Chrome/Edge/Firefox User Data & Profiles, Windows Credentials/Protect
    const DENIED_SUBPATHS: &[&[&str]] = &[
        // macOS
        &["library", "keychains"],
        &["library", "cookies"],
        &["library", "launchagents"],
        &["library", "launchdaemons"],
        &["library", "application support", "google", "chrome"],
        &["library", "application support", "chromium"],
        &["library", "application support", "microsoft edge"],
        &["library", "application support", "bravesoftware"],
        &["library", "application support", "firefox"],
        &["library", "application support", "mozilla"],
        // Linux
        &[".config", "google-chrome"],
        &[".config", "chromium"],
        &[".config", "microsoft-edge"],
        &[".config", "bravesoftware"],
        &[".mozilla", "firefox"],
        &[".local", "share", "keyrings"],
        &[".local", "share", "kwalletd"],
        &[".config", "autostart"],
        // Windows
        &["appdata", "local", "google", "chrome", "user data"],
        &["appdata", "local", "microsoft", "edge", "user data"],
        &["appdata", "local", "bravesoftware", "brave-browser", "user data"],
        &["appdata", "roaming", "mozilla", "firefox", "profiles"],
        &["appdata", "roaming", "microsoft", "credentials"],
        &["appdata", "local", "microsoft", "credentials"],
        &["appdata", "roaming", "microsoft", "protect"],
    ];
    if DENIED_SUBPATHS
        .iter()
        .any(|seq| contains_component_subseq(&lower_comps, seq))
    {
        return true;
    }

    #[cfg(windows)]
    {
        static WINDOWS_DENIED_PREFIXES: OnceLock<[PathBuf; 6]> = OnceLock::new();
        let denied_prefixes = WINDOWS_DENIED_PREFIXES.get_or_init(|| {
            let sys_root = std::env::var_os("SystemRoot")
                .or_else(|| std::env::var_os("WINDIR"))
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
            [
                normalize_scope_key(&sys_root),
                normalize_scope_key(Path::new(r"C:\Program Files")),
                normalize_scope_key(Path::new(r"C:\Program Files (x86)")),
                normalize_scope_key(Path::new(r"C:\ProgramData")),
                normalize_scope_key(Path::new(r"C:\System Volume Information")),
                normalize_scope_key(Path::new(r"C:\$Recycle.Bin")),
            ]
        });
        if denied_prefixes.iter().any(|d| key.starts_with(d)) {
            return true;
        }
        if let Some(first_norm) = lower_comps.first() {
            if matches!(first_norm.as_str(), "system volume information" | "$recycle.bin") {
                return true;
            }
        }
    }

    #[cfg(not(windows))]
    {
        let denied_prefixes = [
            Path::new("/etc"),
            Path::new("/proc"),
            Path::new("/sys"),
            Path::new("/dev"),
            Path::new("/boot"),
            Path::new("/root"),
            Path::new("/sbin"),
            Path::new("/usr/sbin"),
            Path::new("/var/run"),
            Path::new("/private/etc"),
            Path::new("/private/var/db"),
            Path::new("/System"),
            Path::new("/Library/Keychains"),
            Path::new("/Library/LaunchAgents"),
            Path::new("/Library/LaunchDaemons"),
        ];
        if denied_prefixes.iter().any(|d| key.starts_with(d)) {
            return true;
        }
    }

    false
}

fn is_too_broad_dir(canonical: &Path, home_dir: Option<&Path>) -> bool {
    let stripped = strip_windows_verbatim(canonical);
    if stripped.parent().is_none() {
        return true;
    }
    if let Some(home) = home_dir {
        if normalize_scope_key(canonical) == normalize_scope_key(home) {
            return true;
        }
    }
    false
}

/// Inserts `item` at the MRU tail (or promotes an existing matching entry to the MRU tail)
/// while bounding capacity to `max_entries`. Returns `true` whenever `list` was mutated
/// (either a new item was appended OR an existing non-tail item was promoted to MRU).
#[cfg_attr(not(test), allow(dead_code))]
fn push_bounded_unique_with_cap(
    list: &mut Vec<PathBuf>,
    item: PathBuf,
    max_entries: usize,
) -> bool {
    let key = normalize_scope_key(&item);
    if let Some(idx) = list.iter().position(|p| normalize_scope_key(p) == key) {
        if idx + 1 == list.len() {
            return false;
        }
        let existing = list.remove(idx);
        list.push(existing);
        return true;
    }
    list.push(item);
    if list.len() > max_entries {
        let excess = list.len() - max_entries;
        list.drain(0..excess);
    }
    true
}

#[cfg_attr(not(test), allow(dead_code))]
fn push_bounded_unique(list: &mut Vec<PathBuf>, item: PathBuf) -> bool {
    push_bounded_unique_with_cap(list, item, MAX_ALLOWED_FILES)
}

fn push_indexed_path_with_cap(
    list: &mut Vec<(PathBuf, PathBuf)>,
    key_set: &mut HashSet<PathBuf>,
    item: PathBuf,
    max_entries: usize,
) -> bool {
    let key = normalize_scope_key(&item);
    if key_set.contains(&key) {
        if let Some(last) = list.last() {
            if last.1 == key {
                return false;
            }
        }
        if let Some(idx) = list.iter().position(|(_, k)| k == &key) {
            let existing = list.remove(idx);
            list.push(existing);
            return true;
        }
    }
    key_set.insert(key.clone());
    list.push((item, key));
    if list.len() > max_entries {
        let excess = list.len() - max_entries;
        for (_, evicted_key) in list.drain(0..excess) {
            key_set.remove(&evicted_key);
        }
    }
    true
}

fn push_bounded_companion_stem(
    list: &mut Vec<CompanionStemEntry>,
    key_set: &mut HashSet<(PathBuf, String)>,
    dir: PathBuf,
    stem_lower: String,
) -> bool {
    if stem_lower.is_empty() {
        return false;
    }
    let dir_key = normalize_scope_key(&dir);
    let pair = (dir_key.clone(), stem_lower.clone());
    if key_set.contains(&pair) {
        if let Some(last) = list.last() {
            if last.stem_lower == stem_lower && last.dir_key == dir_key {
                return false;
            }
        }
        if let Some(idx) = list
            .iter()
            .position(|e| e.stem_lower == stem_lower && e.dir_key == dir_key)
        {
            let existing = list.remove(idx);
            list.push(existing);
            return true;
        }
    }
    key_set.insert(pair);
    list.push(CompanionStemEntry {
        dir,
        dir_key,
        stem_lower,
    });
    if list.len() > MAX_COMPANION_STEMS {
        let excess = list.len() - MAX_COMPANION_STEMS;
        for evicted in list.drain(0..excess) {
            key_set.remove(&(evicted.dir_key, evicted.stem_lower));
        }
    }
    true
}

/// Extracts the normalized lowercase stem for an explicitly authorized file so same-directory
/// companion files (`.TextGrid`, `.Collection`, audio files, `.tgstyle.json`, atomic `.tmp`) work.
fn extract_stem_for_authorized_file(file_path: &Path) -> Option<String> {
    let fname = file_path.file_name()?.to_string_lossy();
    if fname.is_empty() {
        return None;
    }
    if let Some(stem) = strip_ascii_suffix_ignore_case(fname.as_ref(), STYLE_SIDECAR_SUFFIX) {
        if !stem.is_empty() {
            return Some(stem.to_lowercase());
        }
    }
    let stem = Path::new(fname.as_ref()).file_stem()?.to_string_lossy();
    if stem.is_empty() {
        None
    } else {
        Some(stem.to_lowercase())
    }
}

/// Checks if `fname` has a legal companion extension (case-insensitive) and returns its lowercase stem.
fn extract_valid_companion_stem(fname: &str) -> Option<String> {
    if fname.is_empty() {
        return None;
    }
    if let Some(stem) = strip_ascii_suffix_ignore_case(fname, STYLE_SIDECAR_SUFFIX) {
        return (!stem.is_empty()).then(|| stem.to_lowercase());
    }

    let p = Path::new(fname);
    let ext = p.extension()?.to_string_lossy();
    let is_allowed_ext = ext.eq_ignore_ascii_case("textgrid")
        || ext.eq_ignore_ascii_case("collection")
        || ext.eq_ignore_ascii_case("wav")
        || ext.eq_ignore_ascii_case("mp3")
        || ext.eq_ignore_ascii_case("flac")
        || ext.eq_ignore_ascii_case("ogg")
        || ext.eq_ignore_ascii_case("m4a")
        || ext.eq_ignore_ascii_case("aac")
        || ext.eq_ignore_ascii_case("opus");
    if !is_allowed_ext {
        return None;
    }
    let stem = p.file_stem()?.to_string_lossy();
    (!stem.is_empty()).then(|| stem.to_lowercase())
}

fn is_safe_tmp_token(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// Extracts candidate base filenames from atomic write temporary names:
/// - `.{filename}.tmp.{pid}.{seq}` or `.{filename}.tmp`
/// - `.{filename}.{nonce}.tmp`
fn extract_atomic_tmp_base_candidates(fname: &str) -> Vec<&str> {
    let Some(rest) = fname.strip_prefix('.') else {
        return Vec::new();
    };
    let mut out = Vec::new();

    if let Some(idx) = rest.rfind(".tmp.") {
        let base = &rest[..idx];
        let tail = &rest[idx + 5..];
        if !base.is_empty() && is_safe_tmp_token(tail) {
            out.push(base);
        }
    }

    if let Some(without_tmp) = rest.strip_suffix(".tmp") {
        if !without_tmp.is_empty() {
            out.push(without_tmp);
            // Support `.{filename}.*.tmp` where `*` may have 1..=3 dot-separated tokens.
            let mut slice = without_tmp;
            for _ in 0..3 {
                let Some(dot_idx) = slice.rfind('.') else {
                    break;
                };
                let base = &slice[..dot_idx];
                let mid = &without_tmp[dot_idx + 1..];
                if !base.is_empty() && is_safe_tmp_token(mid) {
                    out.push(base);
                }
                slice = base;
            }
        }
    }

    out
}

impl PathScope {
    fn initialize(&self, app_data_dir: Option<PathBuf>, home_dir: Option<PathBuf>) {
        let canonical_home = home_dir.and_then(|h| std::fs::canonicalize(&h).ok().or(Some(h)));
        let canonical_app_data = app_data_dir.map(|dir| {
            let _ = std::fs::create_dir_all(&dir);
            std::fs::canonicalize(&dir).unwrap_or(dir)
        });
        let scope_file = canonical_app_data
            .as_ref()
            .map(|dir| dir.join(SCOPE_PERSIST_FILENAME));

        // Fast non-blocking startup load: avoid calling `std::fs::canonicalize()` on up to
        // 3,072 persisted entries during `.setup()` (which stalls startup on slow/offline drives).
        // Every file/dir access still canonicalizes the live target path and re-checks hygiene.
        let mut loaded_dirs: Vec<(PathBuf, PathBuf)> = Vec::new();
        let mut loaded_dir_keys: HashSet<PathBuf> = HashSet::new();
        let mut loaded_files: Vec<(PathBuf, PathBuf)> = Vec::new();
        let mut loaded_file_keys: HashSet<PathBuf> = HashSet::new();
        let mut loaded_stems: Vec<CompanionStemEntry> = Vec::new();
        let mut loaded_stem_keys: HashSet<(PathBuf, String)> = HashSet::new();

        if let Some(sf) = &scope_file {
            if let Ok(raw) = std::fs::read(sf) {
                if let Ok(persisted) = serde_json::from_slice::<PersistedPathScope>(&raw) {
                    for d in persisted.allowed_dirs {
                        if let Ok(clean) = validate_raw_path_hygiene(&d) {
                            let p = PathBuf::from(clean);
                            if p.is_absolute()
                                && !is_canonical_prefix_unsafe(&p)
                                && !is_sensitive_system_path(
                                    &p,
                                    canonical_app_data.as_deref(),
                                    Some(sf),
                                )
                                && !is_too_broad_dir(&p, canonical_home.as_deref())
                            {
                                push_indexed_path_with_cap(
                                    &mut loaded_dirs,
                                    &mut loaded_dir_keys,
                                    p,
                                    MAX_ALLOWED_DIRS,
                                );
                            }
                        }
                    }
                    for f in persisted.allowed_files {
                        if let Ok(clean) = validate_raw_path_hygiene(&f) {
                            let p = PathBuf::from(clean);
                            if p.is_absolute()
                                && !is_canonical_prefix_unsafe(&p)
                                && !is_sensitive_system_path(
                                    &p,
                                    canonical_app_data.as_deref(),
                                    Some(sf),
                                )
                            {
                                if let (Some(parent), Some(stem)) =
                                    (p.parent(), extract_stem_for_authorized_file(&p))
                                {
                                    if !is_sensitive_system_path(
                                        parent,
                                        canonical_app_data.as_deref(),
                                        Some(sf),
                                    ) {
                                        push_bounded_companion_stem(
                                            &mut loaded_stems,
                                            &mut loaded_stem_keys,
                                            parent.to_path_buf(),
                                            stem,
                                        );
                                    }
                                }
                                push_indexed_path_with_cap(
                                    &mut loaded_files,
                                    &mut loaded_file_keys,
                                    p,
                                    MAX_ALLOWED_FILES,
                                );
                            }
                        }
                    }
                    for cs in persisted.companion_stems {
                        let stem_trim = cs.stem.trim();
                        if !stem_trim.is_empty() {
                            if let Ok(clean_dir) = validate_raw_path_hygiene(&cs.dir) {
                                let p_dir = PathBuf::from(clean_dir);
                                if p_dir.is_absolute()
                                    && !is_canonical_prefix_unsafe(&p_dir)
                                    && !is_sensitive_system_path(
                                        &p_dir,
                                        canonical_app_data.as_deref(),
                                        Some(sf),
                                    )
                                {
                                    push_bounded_companion_stem(
                                        &mut loaded_stems,
                                        &mut loaded_stem_keys,
                                        p_dir,
                                        stem_trim.to_lowercase(),
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }

        if let Ok(mut guard) = self.inner.write() {
            let inner = &mut *guard;
            inner.home_dir = canonical_home;
            inner.app_data_dir = canonical_app_data;
            inner.scope_file = scope_file;
            if inner.allowed_dirs.is_empty() {
                inner.allowed_dirs = loaded_dirs;
                inner.allowed_dir_keys = loaded_dir_keys;
            } else {
                for (d, _) in loaded_dirs {
                    push_indexed_path_with_cap(
                        &mut inner.allowed_dirs,
                        &mut inner.allowed_dir_keys,
                        d,
                        MAX_ALLOWED_DIRS,
                    );
                }
            }
            if inner.allowed_files.is_empty() {
                inner.allowed_files = loaded_files;
                inner.allowed_file_keys = loaded_file_keys;
            } else {
                for (f, _) in loaded_files {
                    push_indexed_path_with_cap(
                        &mut inner.allowed_files,
                        &mut inner.allowed_file_keys,
                        f,
                        MAX_ALLOWED_FILES,
                    );
                }
            }
            if inner.companion_stems.is_empty() {
                inner.companion_stems = loaded_stems;
                inner.companion_stem_keys = loaded_stem_keys;
            } else {
                for cs in loaded_stems {
                    push_bounded_companion_stem(
                        &mut inner.companion_stems,
                        &mut inner.companion_stem_keys,
                        cs.dir,
                        cs.stem_lower,
                    );
                }
            }
        }
    }

    fn write_snapshot_to_disk(sf: &Path, payload: &PersistedPathScope) {
        let Ok(bytes) = serde_json::to_vec(payload) else {
            return;
        };
        if let Some(parent) = sf.parent() {
            let _ = std::fs::create_dir_all(parent);
            let tmp = parent.join(format!(".{SCOPE_PERSIST_FILENAME}.tmp.{}", std::process::id()));
            if std::fs::write(&tmp, &bytes).is_ok() {
                if std::fs::rename(&tmp, sf).is_err() {
                    let _ = std::fs::remove_file(&tmp);
                }
            }
        }
    }

    /// Debounced background persistence outside the global `RwLock` write lock:
    /// coalesces multi-file drag-drop bursts into a single compact JSON write.
    fn schedule_persist(&'static self) {
        if self.persist_scheduled.swap(true, Ordering::AcqRel) {
            return;
        }
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(120));
            self.persist_scheduled.store(false, Ordering::Release);
            let snapshot = {
                let Ok(guard) = self.inner.read() else {
                    return;
                };
                let Some(sf) = guard.scope_file.clone() else {
                    return;
                };
                let payload = PersistedPathScope {
                    allowed_dirs: guard
                        .allowed_dirs
                        .iter()
                        .map(|(p, _)| strip_windows_verbatim(p).to_string_lossy().into_owned())
                        .collect(),
                    allowed_files: guard
                        .allowed_files
                        .iter()
                        .map(|(p, _)| strip_windows_verbatim(p).to_string_lossy().into_owned())
                        .collect(),
                    companion_stems: guard
                        .companion_stems
                        .iter()
                        .map(|e| PersistedCompanionStem {
                            dir: strip_windows_verbatim(&e.dir).to_string_lossy().into_owned(),
                            stem: e.stem_lower.clone(),
                        })
                        .collect(),
                };
                (sf, payload)
            };
            Self::write_snapshot_to_disk(&snapshot.0, &snapshot.1);
        });
    }

    fn is_unc_share_authorized_locked(inner: &PathScopeInner, share_key: &str) -> bool {
        inner
            .allowed_dirs
            .iter()
            .map(|(p, _)| p)
            .chain(inner.allowed_files.iter().map(|(p, _)| p))
            .chain(inner.companion_stems.iter().map(|e| &e.dir))
            .any(|p| extract_unc_share_key_from_path(p).as_deref() == Some(share_key))
    }

    fn validate_untrusted_raw<'a>(&self, raw: &'a str) -> Result<&'a str, String> {
        let clean = validate_raw_path_hygiene(raw)?;
        if let Some(unc_share_key) = extract_raw_unc_share_key(clean)? {
            let guard = self
                .inner
                .read()
                .map_err(|_| "path scope lock poisoned".to_string())?;
            if !Self::is_unc_share_authorized_locked(&guard, &unc_share_key) {
                return Err("出于安全限制，不允许访问未授权的网络共享 (UNC) 路径".to_string());
            }
        }
        Ok(clean)
    }

    fn is_direct_or_companion_file_allowed_locked(
        inner: &PathScopeInner,
        canonical_parent_key: &Path,
        candidate_key: &Path,
        fname: &str,
    ) -> bool {
        if inner.allowed_file_keys.contains(candidate_key) {
            return true;
        }
        if let Some(cand_stem) = extract_valid_companion_stem(fname) {
            if inner
                .companion_stem_keys
                .contains(&(canonical_parent_key.to_path_buf(), cand_stem))
            {
                return true;
            }
        }
        false
    }

    fn is_canonical_allowed_locked(inner: &PathScopeInner, canonical: &Path) -> bool {
        if is_canonical_prefix_unsafe(canonical)
            || is_sensitive_system_path(
                canonical,
                inner.app_data_dir.as_deref(),
                inner.scope_file.as_deref(),
            )
        {
            return false;
        }
        let key = normalize_scope_key(canonical);
        if inner.allowed_file_keys.contains(&key) {
            return true;
        }
        if inner
            .allowed_dirs
            .iter()
            .any(|(_, dir_key)| key.starts_with(dir_key))
        {
            return true;
        }

        // Companion Stem Scope: same directory + matching stem + allowed companion extension,
        // or atomic write temp file `.{filename}.*.tmp` / `.{filename}.tmp.*` for an allowed target.
        if let (Some(parent), Some(fname_os)) = (canonical.parent(), canonical.file_name()) {
            let parent_key = normalize_scope_key(parent);
            let fname = fname_os.to_string_lossy();
            if Self::is_direct_or_companion_file_allowed_locked(
                inner,
                &parent_key,
                &key,
                &fname,
            ) {
                return true;
            }
            for base_fname in extract_atomic_tmp_base_candidates(&fname) {
                let base_path = parent.join(base_fname);
                if is_sensitive_system_path(
                    &base_path,
                    inner.app_data_dir.as_deref(),
                    inner.scope_file.as_deref(),
                ) {
                    continue;
                }
                let base_key = normalize_scope_key(&base_path);
                if Self::is_direct_or_companion_file_allowed_locked(
                    inner,
                    &parent_key,
                    &base_key,
                    base_fname,
                ) {
                    return true;
                }
            }
        }

        false
    }

    fn allow_trusted_dir(&'static self, dir: &Path) -> Result<PathBuf, String> {
        let canonical = std::fs::canonicalize(dir)
            .map_err(|e| format!("无法解析目录路径 {}: {e}", dir.display()))?;
        if !canonical.is_dir() {
            return Err(format!("目标不是有效目录: {}", dir.display()));
        }
        if is_canonical_prefix_unsafe(&canonical) {
            return Err("出于安全限制，不允许授权设备命名空间目录".to_string());
        }
        let changed = {
            let mut guard = self
                .inner
                .write()
                .map_err(|_| "path scope lock poisoned".to_string())?;
            let inner = &mut *guard;
            if is_sensitive_system_path(
                &canonical,
                inner.app_data_dir.as_deref(),
                inner.scope_file.as_deref(),
            ) {
                return Err("出于安全限制，不允许授权敏感系统目录或应用数据目录".to_string());
            }
            if is_too_broad_dir(&canonical, inner.home_dir.as_deref()) {
                return Err("出于安全限制，不允许授权根目录或用户主目录根路径".to_string());
            }
            push_indexed_path_with_cap(
                &mut inner.allowed_dirs,
                &mut inner.allowed_dir_keys,
                canonical.clone(),
                MAX_ALLOWED_DIRS,
            )
        };
        if changed {
            self.schedule_persist();
        }
        Ok(canonical)
    }

    fn allow_trusted_file(&'static self, file: &Path) -> Result<PathBuf, String> {
        let resolved = if std::fs::symlink_metadata(file).is_ok() {
            std::fs::canonicalize(file)
                .map_err(|e| format!("无法解析文件路径 {}: {e}", file.display()))?
        } else {
            let parent = file
                .parent()
                .ok_or_else(|| format!("文件缺少父目录: {}", file.display()))?;
            let fname = file
                .file_name()
                .ok_or_else(|| format!("无效文件名: {}", file.display()))?;
            let canonical_parent = std::fs::canonicalize(parent)
                .map_err(|e| format!("无法解析父目录 {}: {e}", parent.display()))?;
            canonical_parent.join(fname)
        };

        if is_canonical_prefix_unsafe(&resolved) {
            return Err("出于安全限制，不允许授权设备命名空间路径".to_string());
        }
        let changed = {
            let mut guard = self
                .inner
                .write()
                .map_err(|_| "path scope lock poisoned".to_string())?;
            let inner = &mut *guard;
            if is_sensitive_system_path(
                &resolved,
                inner.app_data_dir.as_deref(),
                inner.scope_file.as_deref(),
            ) {
                return Err("出于安全限制，不允许授权敏感系统文件或应用内部文件".to_string());
            }

            // Single-file authorization NEVER adds `parent` to `allowed_dirs` (preventing over-broad
            // exposure of e.g. `~/Downloads`). Instead, register Companion Stem Scope in `parent` so
            // `.tgstyle.json`, companion audio, and atomic `.tmp` files work even at `~` or `D:\`.
            let mut changed = push_indexed_path_with_cap(
                &mut inner.allowed_files,
                &mut inner.allowed_file_keys,
                resolved.clone(),
                MAX_ALLOWED_FILES,
            );
            if let (Some(parent), Some(stem)) =
                (resolved.parent(), extract_stem_for_authorized_file(&resolved))
            {
                if !is_canonical_prefix_unsafe(parent)
                    && !is_sensitive_system_path(
                        parent,
                        inner.app_data_dir.as_deref(),
                        inner.scope_file.as_deref(),
                    )
                    && push_bounded_companion_stem(
                        &mut inner.companion_stems,
                        &mut inner.companion_stem_keys,
                        parent.to_path_buf(),
                        stem,
                    )
                {
                    changed = true;
                }
            }
            changed
        };
        if changed {
            self.schedule_persist();
        }
        Ok(resolved)
    }

    fn allow_trusted_entries_batch(&'static self, paths: &[PathBuf]) {
        if paths.is_empty() {
            return;
        }
        // Resolve canonical paths outside the global write lock
        let mut resolved_items: Vec<(bool, PathBuf)> = Vec::with_capacity(paths.len());
        for p in paths {
            let Ok(canonical) = std::fs::canonicalize(p) else {
                continue;
            };
            if is_canonical_prefix_unsafe(&canonical) {
                continue;
            }
            let is_dir = canonical.is_dir();
            resolved_items.push((is_dir, canonical));
        }
        if resolved_items.is_empty() {
            return;
        }

        let changed = {
            let Ok(mut guard) = self.inner.write() else {
                return;
            };
            let inner = &mut *guard;
            let mut any_changed = false;
            for (is_dir, canonical) in resolved_items {
                if is_sensitive_system_path(
                    &canonical,
                    inner.app_data_dir.as_deref(),
                    inner.scope_file.as_deref(),
                ) {
                    continue;
                }
                if is_dir {
                    if is_too_broad_dir(&canonical, inner.home_dir.as_deref()) {
                        continue;
                    }
                    if push_indexed_path_with_cap(
                        &mut inner.allowed_dirs,
                        &mut inner.allowed_dir_keys,
                        canonical,
                        MAX_ALLOWED_DIRS,
                    ) {
                        any_changed = true;
                    }
                } else {
                    if push_indexed_path_with_cap(
                        &mut inner.allowed_files,
                        &mut inner.allowed_file_keys,
                        canonical.clone(),
                        MAX_ALLOWED_FILES,
                    ) {
                        any_changed = true;
                    }
                    if let (Some(parent), Some(stem)) =
                        (canonical.parent(), extract_stem_for_authorized_file(&canonical))
                    {
                        if !is_canonical_prefix_unsafe(parent)
                            && !is_sensitive_system_path(
                                parent,
                                inner.app_data_dir.as_deref(),
                                inner.scope_file.as_deref(),
                            )
                            && push_bounded_companion_stem(
                                &mut inner.companion_stems,
                                &mut inner.companion_stem_keys,
                                parent.to_path_buf(),
                                stem,
                            )
                        {
                            any_changed = true;
                        }
                    }
                }
            }
            any_changed
        };
        if changed {
            self.schedule_persist();
        }
    }

    fn allow_companion_in_same_dir(&'static self, companion: &Path) {
        if is_canonical_prefix_unsafe(companion) {
            return;
        }
        let changed = {
            let Ok(mut guard) = self.inner.write() else {
                return;
            };
            let inner = &mut *guard;
            if is_sensitive_system_path(
                companion,
                inner.app_data_dir.as_deref(),
                inner.scope_file.as_deref(),
            ) {
                return;
            }
            push_indexed_path_with_cap(
                &mut inner.allowed_files,
                &mut inner.allowed_file_keys,
                companion.to_path_buf(),
                MAX_ALLOWED_FILES,
            )
        };
        if changed {
            self.schedule_persist();
        }
    }

    fn resolve_existing_file(&self, raw: &str) -> Result<PathBuf, String> {
        let clean = self.validate_untrusted_raw(raw)?;
        let canonical = std::fs::canonicalize(clean)
            .map_err(|e| format!("无法访问文件 {clean}: {e}"))?;
        let guard = self
            .inner
            .read()
            .map_err(|_| "path scope lock poisoned".to_string())?;
        if !Self::is_canonical_allowed_locked(&guard, &canonical) {
            return Err("路径未获授权访问，请通过文件对话框或拖放打开".to_string());
        }
        if !canonical.is_file() {
            return Err(format!("目标不是有效文件: {clean}"));
        }
        Ok(canonical)
    }

    fn resolve_existing_dir(&self, raw: &str) -> Result<PathBuf, String> {
        let clean = self.validate_untrusted_raw(raw)?;
        let canonical = std::fs::canonicalize(clean)
            .map_err(|e| format!("目录不存在或无法访问: {clean} ({e})"))?;
        let guard = self
            .inner
            .read()
            .map_err(|_| "path scope lock poisoned".to_string())?;
        if !Self::is_canonical_allowed_locked(&guard, &canonical) {
            return Err("目录未获授权访问，请通过文件夹选择器或拖放打开".to_string());
        }
        if !canonical.is_dir() {
            return Err(format!("目标不是有效目录: {clean}"));
        }
        Ok(canonical)
    }

    fn resolve_existing_entry(&self, raw: &str) -> Result<PathBuf, String> {
        let clean = self.validate_untrusted_raw(raw)?;
        let canonical = std::fs::canonicalize(clean)
            .map_err(|e| format!("目标路径不存在或无法访问: {clean} ({e})"))?;
        let guard = self
            .inner
            .read()
            .map_err(|_| "path scope lock poisoned".to_string())?;
        if !Self::is_canonical_allowed_locked(&guard, &canonical) {
            return Err("路径未获授权访问".to_string());
        }
        Ok(canonical)
    }

    fn resolve_for_write(&self, raw: &str) -> Result<PathBuf, String> {
        let clean = self.validate_untrusted_raw(raw)?;
        let p = Path::new(clean);
        let target = if std::fs::symlink_metadata(p).is_ok() {
            let canonical = std::fs::canonicalize(p)
                .map_err(|e| format!("无法解析写入目标路径 {clean}: {e}"))?;
            if canonical.is_dir() {
                return Err(format!("不能覆盖目录路径: {clean}"));
            }
            canonical
        } else {
            let parent = p
                .parent()
                .filter(|par| !par.as_os_str().is_empty())
                .ok_or_else(|| format!("写入目标缺少父目录: {clean}"))?;
            let fname = p
                .file_name()
                .ok_or_else(|| format!("无效的写入文件名: {clean}"))?;
            let mut name_comps = Path::new(fname).components();
            match (name_comps.next(), name_comps.next()) {
                (Some(Component::Normal(_)), None) => {}
                _ => return Err(format!("非法文件名: {clean}")),
            }
            let canonical_parent = std::fs::canonicalize(parent)
                .map_err(|e| format!("写入目标父目录不存在或无法访问: {clean} ({e})"))?;
            if !canonical_parent.is_dir() {
                return Err(format!("写入目标父路径不是目录: {clean}"));
            }
            canonical_parent.join(fname)
        };

        let guard = self
            .inner
            .read()
            .map_err(|_| "path scope lock poisoned".to_string())?;
        if !Self::is_canonical_allowed_locked(&guard, &target) {
            return Err("写入路径未获授权，请通过保存对话框或已授权目录保存".to_string());
        }
        Ok(target)
    }

    fn resolve_optional_for_read(&self, raw: &str) -> Result<Option<PathBuf>, String> {
        let clean = self.validate_untrusted_raw(raw)?;
        let p = Path::new(clean);
        let guard = self
            .inner
            .read()
            .map_err(|_| "path scope lock poisoned".to_string())?;

        if std::fs::symlink_metadata(p).is_ok() {
            let canonical = std::fs::canonicalize(p)
                .map_err(|e| format!("无法解析路径 {clean}: {e}"))?;
            if !Self::is_canonical_allowed_locked(&guard, &canonical) {
                return Err("路径未获授权访问".to_string());
            }
            return Ok(Some(canonical));
        }

        // Walk up to the nearest existing ancestor so nonexistent targets inside an
        // authorized directory or companion-stem scope return Ok(None) while unauthorized
        // targets return Err.
        let mut tail: Vec<std::ffi::OsString> = Vec::new();
        let mut cursor = p;
        let canonical_ancestor = loop {
            if std::fs::symlink_metadata(cursor).is_ok() {
                break std::fs::canonicalize(cursor)
                    .map_err(|e| format!("无法解析祖先路径 {clean}: {e}"))?;
            }
            let Some(fname) = cursor.file_name() else {
                return Err("路径未获授权访问".to_string());
            };
            tail.push(fname.to_os_string());
            let Some(parent) = cursor.parent() else {
                return Err("路径未获授权访问".to_string());
            };
            if parent.as_os_str().is_empty() {
                return Err("路径未获授权访问".to_string());
            }
            cursor = parent;
        };

        let mut candidate = canonical_ancestor;
        for seg in tail.into_iter().rev() {
            candidate.push(seg);
        }
        if !Self::is_canonical_allowed_locked(&guard, &candidate) {
            return Err("路径未获授权访问".to_string());
        }
        Ok(None)
    }
}

// =========================================================================
// Core Engine, Parsing, Serialization & IPA Commands
// =========================================================================

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParsePraatMeta {
    filename: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParsePraatRecoveryMeta {
    #[serde(default)]
    filename: Option<String>,
    #[serde(default)]
    options: Option<tg_core::ParseOptions>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParsePraatRecoveryJsonArgs {
    bytes: Vec<u8>,
    #[serde(default)]
    filename: Option<String>,
    #[serde(default)]
    options: Option<tg_core::ParseOptions>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupWriteLocalFileJsonArgs {
    path: String,
    bytes: Vec<u8>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ZipEntryMeta {
    name: String,
    len: usize,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BuildZipMeta {
    entries: Vec<ZipEntryMeta>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SummarizeAudioMeta {
    #[serde(deserialize_with = "deserialize_sample_rate_u32")]
    sample_rate: u32,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoadPcmSessionMeta {
    #[serde(deserialize_with = "deserialize_sample_rate_u32")]
    sample_rate: u32,
    offset: f64,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoadWavSessionMeta {
    offset: f64,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeAcousticSplitParams {
    #[serde(deserialize_with = "deserialize_sample_rate_u32")]
    sample_rate: u32,
    #[serde(default)]
    samples_origin_sec: f64,
    xmin: f64,
    xmax: f64,
    granularity: SplitGranularity,
    duration_weights: Vec<f64>,
    #[serde(default)]
    acoustic_classes: Vec<AcousticClass>,
    #[serde(default)]
    f0_frames: Option<Vec<F0Frame>>,
    #[serde(default)]
    use_nn: Option<bool>,
    #[serde(default)]
    pause_after_indices: Vec<usize>,
    #[serde(default)]
    pinned_cuts: Vec<PinnedCut>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AlignSplitMeta {
    params: BridgeAcousticSplitParams,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct DetectVadMeta {
    #[serde(deserialize_with = "deserialize_sample_rate_u32")]
    sample_rate: u32,
    #[serde(default)]
    params: Option<VadParams>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtractVadPcmMeta {
    #[serde(deserialize_with = "deserialize_sample_rate_u32")]
    sample_rate: u32,
    origin_sec: f64,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtractSnapPeaksMeta {
    #[serde(deserialize_with = "deserialize_sample_rate_u32")]
    sample_rate: u32,
    samples_origin_sec: f64,
    xmin: f64,
    xmax: f64,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapBoundaryMeta {
    #[serde(deserialize_with = "deserialize_sample_rate_u32")]
    sample_rate: u32,
    samples_origin_sec: f64,
    target_time_sec: f64,
    window_sec: f64,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelBytesMeta {
    profile_id: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct FinetuneAddSamplePcmMeta {
    session_id: u32,
    #[serde(deserialize_with = "deserialize_sample_rate_u32")]
    sample_rate: u32,
    phone_bounds_sec: Vec<f64>,
    syl_bounds_sec: Vec<f64>,
    speech_spans_json: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionAcousticSplitParams {
    xmin: f64,
    xmax: f64,
    granularity: SplitGranularity,
    duration_weights: Vec<f64>,
    #[serde(default)]
    acoustic_classes: Vec<AcousticClass>,
    #[serde(default)]
    f0_frames: Option<Vec<F0Frame>>,
    #[serde(default)]
    use_nn: Option<bool>,
    #[serde(default)]
    pause_after_indices: Vec<usize>,
    #[serde(default)]
    pinned_cuts: Vec<PinnedCut>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveNnWeightsMeta {
    kind: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BuiltinNnWeightsStatus {
    seg_loaded: bool,
    vad_loaded: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveNnWeightsResult {
    ok: bool,
    byte_len: usize,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteLocalFileMeta {
    path: String,
}

#[tauri::command]
fn engine_info() -> EngineInfo {
    tg_core::engine_info("tauri-native")
}

#[tauri::command]
async fn parse_praat_bytes(request: tauri::ipc::Request<'_>) -> Result<ParsedDocument, String> {
    let (meta, payload) = unpack_binary_frame::<ParsePraatMeta>(&request)?;
    let bytes = payload.to_vec();
    let filename = meta.filename;
    tauri::async_runtime::spawn_blocking(move || {
        if let Some((utf8_bytes, _label)) = os_native::maybe_transcode_legacy_cjk(&bytes, None) {
            tg_core::parse_praat_bytes(&utf8_bytes, &filename).map_err(|e| e.to_string())
        } else {
            tg_core::parse_praat_bytes(&bytes, &filename).map_err(|e| e.to_string())
        }
    })
    .await
    .map_err(|e| format!("parse worker panicked: {e}"))?
}

#[tauri::command]
async fn parse_praat_bytes_with_recovery(
    request: tauri::ipc::Request<'_>,
) -> Result<tg_core::ParseOutcome, String> {
    let (bytes, filename, options) = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => {
            let (meta, payload) = unpack_binary_frame_raw::<ParsePraatRecoveryMeta>(raw)?;
            (
                payload.to_vec(),
                meta.filename.unwrap_or_default(),
                meta.options.unwrap_or_default(),
            )
        }
        tauri::ipc::InvokeBody::Json(val) => {
            let args: ParsePraatRecoveryJsonArgs = serde_json::from_value(val.clone())
                .map_err(|e| format!("invalid parse_praat_bytes_with_recovery args: {e}"))?;
            (
                args.bytes,
                args.filename.unwrap_or_default(),
                args.options.unwrap_or_default(),
            )
        }
    };
    tauri::async_runtime::spawn_blocking(move || {
        if let Some((utf8_bytes, label)) =
            os_native::maybe_transcode_legacy_cjk(&bytes, options.forced_encoding.as_deref())
        {
            let mut opts = options;
            opts.forced_encoding = Some("utf-8".to_string());
            let mut outcome =
                tg_core::parse_praat_with_recovery(&utf8_bytes, &filename, &opts)
                    .map_err(|e| e.to_string())?;
            outcome.detected_encoding = label.to_string();
            Ok(outcome)
        } else {
            tg_core::parse_praat_with_recovery(&bytes, &filename, &options)
                .map_err(|e| e.to_string())
        }
    })
    .await
    .map_err(|e| format!("recovery parse worker panicked: {e}"))?
}

#[tauri::command]
async fn parse_textgrid_bytes(request: tauri::ipc::Request<'_>) -> Result<TextGrid, String> {
    let bytes = extract_raw_body(&request)?.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some((utf8_bytes, _label)) = os_native::maybe_transcode_legacy_cjk(&bytes, None) {
            tg_core::parse_textgrid_bytes(&utf8_bytes).map_err(|e| e.to_string())
        } else {
            tg_core::parse_textgrid_bytes(&bytes).map_err(|e| e.to_string())
        }
    })
    .await
    .map_err(|e| format!("parse worker panicked: {e}"))?
}

#[tauri::command]
async fn serialize_textgrid(
    tg: TextGrid,
    format: TextGridFormat,
) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        tg_core::serialize_textgrid(&tg, format).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("serialize worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn serialize_collection(
    items: Vec<CollectionItem>,
    format: CollectionFormat,
) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        tg_core::serialize_collection(&items, format).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("serialize worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn slice_textgrid(tg: TextGrid, opts: SliceOptions) -> Result<TextGrid, String> {
    tauri::async_runtime::spawn_blocking(move || tg_core::slice_textgrid(&tg, &opts))
        .await
        .map_err(|e| format!("slice worker panicked: {e}"))
}

#[tauri::command]
async fn scan_diagnostics(tg: TextGrid) -> Result<Vec<TierDiagnostics>, String> {
    tauri::async_runtime::spawn_blocking(move || tg_core::scan_diagnostics(&tg))
        .await
        .map_err(|e| format!("diagnostics worker panicked: {e}"))
}

#[tauri::command]
async fn build_zip_store(
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let (meta, payload) = unpack_binary_frame::<BuildZipMeta>(&request)?;
    let raw_payload = payload.to_vec();
    let meta_entries = meta.entries;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let mut ranges: Vec<(String, usize, usize)> = Vec::with_capacity(meta_entries.len());
        let mut offset = 0usize;
        for entry_meta in meta_entries {
            let end = offset
                .checked_add(entry_meta.len)
                .filter(|&e| e <= raw_payload.len())
                .ok_or_else(|| "ZIP entry payload length out of bounds".to_string())?;
            ranges.push((entry_meta.name, offset, end));
            offset = end;
        }
        let slices: Vec<(&str, &[u8])> = ranges
            .iter()
            .map(|(name, start, end)| (name.as_str(), &raw_payload[*start..*end]))
            .collect();
        tg_core::zip::try_build_zip_store_slices(&slices).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("zip worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn decode_praat_trigraphs(input: String) -> IpaConvertResult {
    tg_core::decode_praat_trigraphs(&input)
}

#[tauri::command]
fn encode_praat_trigraphs(input: String) -> IpaConvertResult {
    tg_core::encode_praat_trigraphs(&input)
}

#[tauri::command]
fn has_praat_trigraphs(input: String) -> bool {
    tg_core::has_praat_trigraphs(&input)
}

#[tauri::command]
fn get_yunlong_candidates(buffer: String) -> Vec<IpaCandidate> {
    tg_core::get_yunlong_candidates(&buffer)
}

#[tauri::command]
fn step_yunlong_char(buffer: String, ch: String) -> Result<YunlongStepResult, String> {
    let c = ch
        .chars()
        .next()
        .ok_or_else(|| "Empty character".to_string())?;
    Ok(tg_core::step_yunlong_char(&buffer, c))
}

#[tauri::command]
fn get_praat_matches(first_char: Option<String>) -> Vec<PraatMatch> {
    let fc = first_char.and_then(|s| s.chars().next());
    tg_core::get_praat_matches(fc)
}

#[tauri::command]
fn lookup_ipa_symbol(sym: String) -> IpaSymbolInfo {
    tg_core::lookup_ipa_symbol(&sym)
}

// =========================================================================
// Async Non-Blocking Audio DSP & NN Inference Commands
// =========================================================================

#[tauri::command]
async fn summarize_audio(request: tauri::ipc::Request<'_>) -> Result<AudioSummary, String> {
    let (meta, payload) = unpack_binary_frame::<SummarizeAudioMeta>(&request)?;
    let raw_pcm = payload.to_vec();
    let sample_rate = meta.sample_rate;
    tauri::async_runtime::spawn_blocking(move || {
        let samples = decode_le_f32_slice(&raw_pcm)?;
        tg_dsp::summarize_pcm_f32(&samples, sample_rate).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("audio summary worker panicked: {e}"))?
}

#[tauri::command]
async fn summarize_audio_session(session_id: u32) -> Result<AudioSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::session_summarize(session_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("audio summary session worker panicked: {e}"))?
}

#[tauri::command]
async fn load_pcm_session(
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let (meta, payload) = unpack_binary_frame::<LoadPcmSessionMeta>(&request)?;
    let raw_pcm = payload.to_vec();
    let sample_rate = meta.sample_rate;
    let offset = meta.offset;
    let packed = tauri::async_runtime::spawn_blocking(move || {
        let samples = decode_le_f32_slice(&raw_pcm)?;
        tg_dsp::load_pcm_session_packed(samples, sample_rate, offset).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("PCM session worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(packed))
}

#[tauri::command]
async fn load_pcm_session_lazy(
    request: tauri::ipc::Request<'_>,
) -> Result<AudioAnalysisSummary, String> {
    let (meta, payload) = unpack_binary_frame::<LoadPcmSessionMeta>(&request)?;
    let raw_pcm = payload.to_vec();
    let sample_rate = meta.sample_rate;
    let offset = meta.offset;
    tauri::async_runtime::spawn_blocking(move || {
        let samples = decode_le_f32_slice(&raw_pcm)?;
        tg_dsp::load_pcm_session_lazy(samples, sample_rate, offset).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("lazy PCM session worker panicked: {e}"))?
}

#[tauri::command]
async fn load_wav_session(
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let (meta, payload) = unpack_binary_frame::<LoadWavSessionMeta>(&request)?;
    let bytes = payload.to_vec();
    let offset = meta.offset;
    let packed = tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::load_wav_session_packed(&bytes, offset).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("WAV session worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(packed))
}

#[tauri::command]
async fn load_wav_session_lazy(
    request: tauri::ipc::Request<'_>,
) -> Result<AudioAnalysisSummary, String> {
    let (meta, payload) = unpack_binary_frame::<LoadWavSessionMeta>(&request)?;
    let bytes = payload.to_vec();
    let offset = meta.offset;
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::load_wav_session_lazy(&bytes, offset).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("lazy WAV session worker panicked: {e}"))?
}

#[tauri::command]
async fn load_wav_file_session(
    path: String,
    offset: f64,
) -> Result<tauri::ipc::Response, String> {
    let packed = tauri::async_runtime::spawn_blocking(move || {
        let canonical = path_scope().resolve_existing_file(&path)?;
        let bytes = std::fs::read(&canonical)
            .map_err(|e| format!("无法读取音频文件 {}: {e}", canonical.display()))?;
        tg_dsp::load_wav_session_packed(&bytes, offset).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("WAV file session worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(packed))
}

#[tauri::command]
async fn load_wav_file_session_lazy(
    path: String,
    offset: f64,
) -> Result<AudioAnalysisSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = path_scope().resolve_existing_file(&path)?;
        let bytes = std::fs::read(&canonical)
            .map_err(|e| format!("无法读取音频文件 {}: {e}", canonical.display()))?;
        tg_dsp::load_wav_session_lazy(&bytes, offset).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("lazy WAV file session worker panicked: {e}"))?
}

#[tauri::command]
async fn compute_session_acoustics(session_id: u32) -> Result<tauri::ipc::Response, String> {
    let packed = tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::compute_session_acoustics_packed(session_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("session acoustics worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(packed))
}

#[tauri::command]
fn remove_audio_session(session_id: u32) -> bool {
    tg_dsp::remove_audio_session(session_id)
}

#[tauri::command]
fn clear_audio_session() {
    tg_dsp::clear_audio_session();
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn render_spectrogram_rgba_packed(
    session_id: u32,
    segs: Vec<LinearSeg>,
    band_origin_x: f64,
    band_content_w: f64,
    spec_h: f64,
    max_freq: f64,
    scale: f64,
    dyn_range: f64,
    palette_key: String,
) -> Result<tauri::ipc::Response, String> {
    let packed = tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::session_render_spectrogram_rgba_packed(
            session_id,
            &segs,
            band_origin_x,
            band_content_w,
            spec_h,
            max_freq,
            scale,
            dyn_range,
            &palette_key,
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("spectrogram worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(packed))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn compute_band_contours(
    session_id: u32,
    segs: Vec<LinearSeg>,
    band_origin_x: f64,
    band_content_w: f64,
    max_freq: f64,
    cols: usize,
    rows: usize,
    dyn_range: f64,
    smooth: bool,
    box_rect: ContourBox,
    levels: usize,
    palette_key: String,
) -> Result<Vec<ContourPath>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::session_compute_contours(
            session_id,
            &segs,
            band_origin_x,
            band_content_w,
            max_freq,
            cols,
            rows,
            dyn_range,
            smooth,
            box_rect,
            levels,
            &palette_key,
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("contour worker panicked: {e}"))?
}

#[tauri::command]
async fn compute_waveform_path(
    session_id: u32,
    segs: Vec<LinearSeg>,
    y: f64,
    h: f64,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::session_waveform_path(session_id, &segs, y, h).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("waveform worker panicked: {e}"))?
}

#[tauri::command]
async fn find_zero_crossing(
    session_id: u32,
    t: f64,
    max_window_sec: f64,
) -> Result<f64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::session_zero_crossing(session_id, t, max_window_sec).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("zero-crossing worker panicked: {e}"))?
}

#[tauri::command]
async fn align_split_boundaries(
    request: tauri::ipc::Request<'_>,
) -> Result<AcousticSplitOutput, String> {
    let (meta, payload) = unpack_binary_frame::<AlignSplitMeta>(&request)?;
    let raw_pcm = payload.to_vec();
    let params = meta.params;
    tauri::async_runtime::spawn_blocking(move || {
        let samples = decode_le_f32_slice(&raw_pcm)?;
        let input = AcousticSplitInput {
            samples: &samples,
            sample_rate: params.sample_rate,
            samples_origin_sec: params.samples_origin_sec,
            xmin: params.xmin,
            xmax: params.xmax,
            granularity: params.granularity,
            duration_weights: &params.duration_weights,
            acoustic_classes: &params.acoustic_classes,
            f0_frames: params.f0_frames.as_deref(),
            pause_after_indices: &params.pause_after_indices,
            pinned_cuts: &params.pinned_cuts,
        };
        if params.use_nn.unwrap_or(true) {
            tg_core::nn::try_align_split_boundaries_active(&input)
        } else {
            Ok(tg_core::align_split_boundaries(&input))
        }
    })
    .await
    .map_err(|e| format!("align split worker panicked: {e}"))?
}

#[tauri::command]
async fn align_split_boundaries_session(
    session_id: u32,
    params: SessionAcousticSplitParams,
) -> Result<AcousticSplitOutput, String> {
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::session_align_split_boundaries(
            session_id,
            params.xmin,
            params.xmax,
            params.granularity,
            &params.duration_weights,
            &params.acoustic_classes,
            params.f0_frames.as_deref(),
            params.use_nn.unwrap_or(true),
            &params.pause_after_indices,
            &params.pinned_cuts,
        )
    })
    .await
    .map_err(|e| format!("align split session worker panicked: {e}"))?
}

#[tauri::command]
async fn detect_speech_segments_nn(
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<VadSegment>, String> {
    let (meta, payload) = unpack_binary_frame::<DetectVadMeta>(&request)?;
    let raw_pcm = payload.to_vec();
    let sample_rate = meta.sample_rate;
    let params = meta.params.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let samples = decode_le_f32_slice(&raw_pcm)?;
        tg_core::nn::try_detect_speech_segments_active(&samples, sample_rate, &params)
    })
    .await
    .map_err(|e| format!("VAD worker panicked: {e}"))?
}

#[tauri::command]
async fn detect_speech_segments_nn_session(
    session_id: u32,
    params: Option<VadParams>,
) -> Result<Vec<VadSegment>, String> {
    let params = params.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::session_detect_speech_segments_nn(session_id, &params)
    })
    .await
    .map_err(|e| format!("VAD session worker panicked: {e}"))?
}

#[tauri::command]
async fn extract_vad_posteriors_chunk(
    session_id: u32,
    start_sec: f64,
    end_sec: f64,
) -> Result<tauri::ipc::Response, String> {
    let packed = tauri::async_runtime::spawn_blocking(move || {
        let win = tg_dsp::session_pcm_window(session_id, start_sec, end_sec, 2.0)
            .map_err(|e| e.to_string())?;
        let track = tg_core::nn::try_extract_vad_posteriors_nn_window_with_profile(
            &win.samples,
            win.sample_rate,
            win.pad_origin_sec,
            win.start_sec,
            win.end_sec,
            Some(win.global_profile),
        )?;
        pack_vad_posterior_track(&track)
    })
    .await
    .map_err(|e| format!("VAD chunk worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(packed))
}

#[tauri::command]
async fn extract_vad_posteriors_pcm(
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let (meta, payload) = unpack_binary_frame::<ExtractVadPcmMeta>(&request)?;
    let raw_pcm = payload.to_vec();
    let sample_rate = meta.sample_rate;
    let origin_sec = meta.origin_sec;
    let packed = tauri::async_runtime::spawn_blocking(move || {
        let samples = decode_le_f32_slice(&raw_pcm)?;
        let track =
            tg_core::nn::try_extract_vad_posteriors_nn(&samples, sample_rate, origin_sec)?;
        pack_vad_posterior_track(&track)
    })
    .await
    .map_err(|e| format!("VAD PCM worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(packed))
}

#[tauri::command]
async fn extract_acoustic_snap_peaks(
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<AcousticSnapPeak>, String> {
    let (meta, payload) = unpack_binary_frame::<ExtractSnapPeaksMeta>(&request)?;
    let raw_pcm = payload.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        let samples = decode_le_f32_slice(&raw_pcm)?;
        tg_core::nn::try_extract_acoustic_snap_peaks(
            &samples,
            meta.sample_rate,
            meta.samples_origin_sec,
            meta.xmin,
            meta.xmax,
        )
    })
    .await
    .map_err(|e| format!("snap peaks worker panicked: {e}"))?
}

#[tauri::command]
async fn extract_acoustic_snap_peaks_session(
    session_id: u32,
    xmin: f64,
    xmax: f64,
) -> Result<Vec<AcousticSnapPeak>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::session_extract_acoustic_snap_peaks(session_id, xmin, xmax)
    })
    .await
    .map_err(|e| format!("snap peaks session worker panicked: {e}"))?
}

#[tauri::command]
async fn snap_acoustic_boundary(
    request: tauri::ipc::Request<'_>,
) -> Result<AcousticSnapResult, String> {
    let (meta, payload) = unpack_binary_frame::<SnapBoundaryMeta>(&request)?;
    let raw_pcm = payload.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        let samples = decode_le_f32_slice(&raw_pcm)?;
        tg_core::nn::try_snap_boundary_to_acoustic_edge(
            &samples,
            meta.sample_rate,
            meta.samples_origin_sec,
            meta.target_time_sec,
            meta.window_sec,
        )
    })
    .await
    .map_err(|e| format!("snap boundary worker panicked: {e}"))?
}

#[tauri::command]
async fn snap_acoustic_boundary_session(
    session_id: u32,
    target_time_sec: f64,
    window_sec: f64,
) -> Result<AcousticSnapResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::session_snap_acoustic_boundary(session_id, target_time_sec, window_sec)
    })
    .await
    .map_err(|e| format!("snap boundary session worker panicked: {e}"))?
}

// =========================================================================
// Externalized Built-in NN Weight Local Cache (<app_data_dir>/models/)
// =========================================================================

const SEG3_MODEL_FILENAME: &str = tg_core::nn::BUILTIN_SEG3_FILENAME;
const SEG2_MODEL_FILENAME: &str = tg_core::nn::BUILTIN_SEG2_FILENAME;
const VAD1_MODEL_FILENAME: &str = tg_core::nn::BUILTIN_VAD1_FILENAME;

fn try_autoload_cached_nn_weights(app_data_dir: &Path) {
    let models_dir = app_data_dir.join("models");
    if !tg_core::nn::has_builtin_seg3_weights() {
        let seg3_path = models_dir.join(SEG3_MODEL_FILENAME);
        if let Ok(bytes) = std::fs::read(&seg3_path) {
            let _ = tg_core::nn::register_builtin_seg3_weights(&bytes);
        }
    }
    if !tg_core::nn::has_builtin_seg_weights() {
        let seg2_path = models_dir.join(SEG2_MODEL_FILENAME);
        if let Ok(bytes) = std::fs::read(&seg2_path) {
            let _ = tg_core::nn::register_builtin_seg2_weights(&bytes);
        }
    }
    if !tg_core::nn::has_builtin_vad1_weights() {
        let vad_path = models_dir.join(VAD1_MODEL_FILENAME);
        if let Ok(bytes) = std::fs::read(&vad_path) {
            let _ = tg_core::nn::register_builtin_vad1_weights(&bytes);
        }
    }
}

#[tauri::command]
async fn get_builtin_nn_weights_status(
    app: tauri::AppHandle,
) -> Result<BuiltinNnWeightsStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !tg_core::nn::has_builtin_seg3_weights() || !tg_core::nn::has_builtin_vad1_weights() {
            if let Ok(app_data_dir) = app.path().app_data_dir() {
                try_autoload_cached_nn_weights(&app_data_dir);
            }
        }
        Ok(BuiltinNnWeightsStatus {
            seg_loaded: tg_core::nn::has_builtin_seg_weights(),
            vad_loaded: tg_core::nn::has_builtin_vad1_weights(),
        })
    })
    .await
    .map_err(|e| format!("NN weights status worker panicked: {e}"))?
}

#[tauri::command]
async fn save_and_register_nn_weights(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<SaveNnWeightsResult, String> {
    let (meta, payload) = unpack_binary_frame::<SaveNnWeightsMeta>(&request)?;
    let kind = meta.kind;
    let bytes = payload.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        let filename = match kind.as_str() {
            "seg" => {
                tg_core::nn::register_builtin_seg_weights(&bytes)?;
                let is_v3 = bytes.len() >= 8
                    && u16::from_le_bytes([bytes[4], bytes[5]]) == tg_core::nn::TGNN_VERSION_V3
                    && u16::from_le_bytes([bytes[6], bytes[7]]) == tg_core::nn::SEG_V3_ARCH_ID;
                if is_v3 {
                    SEG3_MODEL_FILENAME
                } else {
                    SEG2_MODEL_FILENAME
                }
            }
            "vad" => {
                tg_core::nn::register_builtin_vad1_weights(&bytes)?;
                VAD1_MODEL_FILENAME
            }
            other => return Err(format!("Unknown NN weight kind: {other}")),
        };
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
        let models_dir = app_data_dir.join("models");
        std::fs::create_dir_all(&models_dir)
            .map_err(|e| format!("无法创建模型缓存目录: {e}"))?;
        let target = models_dir.join(filename);
        let display = target.to_string_lossy().into_owned();
        atomic_write_to_resolved_path(&target, &display, &bytes)?;
        Ok(SaveNnWeightsResult {
            ok: true,
            byte_len: bytes.len(),
        })
    })
    .await
    .map_err(|e| format!("save NN weights worker panicked: {e}"))?
}

// =========================================================================
// Runtime ModelRegistry Hot-Swap & On-Device Incremental Fine-Tuning
// =========================================================================

enum FinetuneSessionKind {
    Seg(SegFinetuneSession),
    Vad(VadFinetuneSession),
}

struct FinetuneSessionSlot {
    inner: FinetuneSessionKind,
    accumulated_valid_frames: usize,
}

static FINETUNE_SESSIONS: OnceLock<Mutex<HashMap<u32, Arc<Mutex<FinetuneSessionSlot>>>>> =
    OnceLock::new();
static NEXT_FINETUNE_SESSION_ID: AtomicU32 = AtomicU32::new(1);

fn finetune_sessions() -> &'static Mutex<HashMap<u32, Arc<Mutex<FinetuneSessionSlot>>>> {
    FINETUNE_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn get_finetune_session_arc(session_id: u32) -> Result<Arc<Mutex<FinetuneSessionSlot>>, String> {
    let guard = finetune_sessions()
        .lock()
        .map_err(|_| "finetune session map lock poisoned".to_string())?;
    guard
        .get(&session_id)
        .cloned()
        .ok_or_else(|| format!("Finetune session not found: {session_id}"))
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeSampleStats {
    frames: usize,
    duration_sec: f64,
    phone_boundaries: usize,
    syl_boundaries: usize,
    speech_sec: f64,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgePrepareSummary {
    total_samples: usize,
    train_samples: usize,
    val_samples: usize,
    total_frames: usize,
    speech_sec: f64,
    boundary_count: usize,
    before_score: f64,
    total_epochs: usize,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeEpochMetrics {
    epoch: usize,
    total_epochs: usize,
    train_loss: f32,
    val_score: f64,
    best_val_score: f64,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeFinetuneOutputMeta {
    before_score: f64,
    after_score: f64,
    speech_sec: f64,
    boundary_count: usize,
    file_count: usize,
    improved: bool,
}

fn to_bridge_sample_stats(
    s: tg_core::nn::SampleStats,
    pcm_len: usize,
    sample_rate: u32,
) -> BridgeSampleStats {
    let duration_sec = if sample_rate > 0 && pcm_len > 0 {
        (pcm_len as f64) / (sample_rate as f64)
    } else {
        (s.num_frames as f64) * 0.010
    };
    BridgeSampleStats {
        frames: s.num_frames,
        duration_sec,
        phone_boundaries: s.phone_boundary_count,
        syl_boundaries: s.syl_boundary_count,
        speech_sec: s.speech_sec,
    }
}

fn to_bridge_prepare_summary(
    s: tg_core::nn::PrepareSummary,
    accumulated_valid_frames: usize,
) -> BridgePrepareSummary {
    let split_frames = s.train_frames.saturating_add(s.val_frames);
    BridgePrepareSummary {
        total_samples: s.total_samples,
        train_samples: s.train_samples,
        val_samples: s.val_samples,
        // Include guard isolation frames carved out between train and validation windows.
        total_frames: accumulated_valid_frames.max(split_frames),
        speech_sec: s.speech_sec,
        boundary_count: s.boundary_count,
        before_score: s.before_score,
        total_epochs: s.total_epochs,
    }
}

fn to_bridge_epoch_metrics(m: tg_core::nn::EpochStepMetrics) -> BridgeEpochMetrics {
    BridgeEpochMetrics {
        epoch: m.epoch,
        total_epochs: m.total_epochs,
        train_loss: m.train_loss,
        val_score: m.val_score,
        best_val_score: m.best_val_score,
    }
}

#[tauri::command]
async fn set_active_seg_model_bytes(
    request: tauri::ipc::Request<'_>,
) -> Result<ModelProfileMeta, String> {
    let (meta, payload) = unpack_binary_frame::<ModelBytesMeta>(&request)?;
    let profile_id = meta.profile_id;
    let bytes = payload.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        tg_core::nn::set_active_seg2_model_bytes(profile_id, &bytes)
    })
    .await
    .map_err(|e| format!("model loader worker panicked: {e}"))?
}

#[tauri::command]
async fn set_active_vad_model_bytes(
    request: tauri::ipc::Request<'_>,
) -> Result<ModelProfileMeta, String> {
    let (meta, payload) = unpack_binary_frame::<ModelBytesMeta>(&request)?;
    let profile_id = meta.profile_id;
    let bytes = payload.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        tg_core::nn::set_active_vad2_model_bytes(profile_id, &bytes)
    })
    .await
    .map_err(|e| format!("model loader worker panicked: {e}"))?
}

#[tauri::command]
fn reset_builtin_model(kind: String) -> Result<(), String> {
    match kind.as_str() {
        "seg" => {
            tg_core::nn::reset_active_seg2_model();
            Ok(())
        }
        "vad" => {
            tg_core::nn::reset_active_vad2_model();
            Ok(())
        }
        other => Err(format!("Unknown model kind: {other}")),
    }
}

#[tauri::command]
async fn inspect_tgnn_bytes(request: tauri::ipc::Request<'_>) -> Result<ModelProfileMeta, String> {
    let bytes = extract_raw_body(&request)?.to_vec();
    tauri::async_runtime::spawn_blocking(move || tg_core::nn::inspect_tgnn_bytes(&bytes))
        .await
        .map_err(|e| format!("model inspect worker panicked: {e}"))?
}

#[tauri::command]
fn get_active_models_info() -> ActiveModelsInfo {
    tg_core::nn::active_models_info()
}

#[tauri::command]
async fn finetune_create_session(kind: String, config_json: String) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let inner = match kind.as_str() {
            "seg" => {
                let opts: SegFinetuneOptions = if config_json.trim().is_empty() {
                    SegFinetuneOptions::default()
                } else {
                    serde_json::from_str(&config_json).map_err(|e| e.to_string())?
                };
                FinetuneSessionKind::Seg(SegFinetuneSession::from_options(opts)?)
            }
            "vad" => {
                let opts: VadFinetuneOptions = if config_json.trim().is_empty() {
                    VadFinetuneOptions::default()
                } else {
                    serde_json::from_str(&config_json).map_err(|e| e.to_string())?
                };
                FinetuneSessionKind::Vad(VadFinetuneSession::from_options(opts)?)
            }
            other => return Err(format!("Unknown finetune kind: {other}")),
        };

        let mut guard = finetune_sessions()
            .lock()
            .map_err(|_| "finetune session map lock poisoned".to_string())?;
        let mut id = NEXT_FINETUNE_SESSION_ID.fetch_add(1, Ordering::Relaxed);
        while id == 0 || guard.contains_key(&id) {
            id = NEXT_FINETUNE_SESSION_ID.fetch_add(1, Ordering::Relaxed);
        }
        guard.insert(
            id,
            Arc::new(Mutex::new(FinetuneSessionSlot {
                inner,
                accumulated_valid_frames: 0,
            })),
        );
        Ok(id)
    })
    .await
    .map_err(|e| format!("finetune create worker panicked: {e}"))?
}

fn add_sample_pcm_sync(
    session_id: u32,
    pcm: &[f32],
    sample_rate: u32,
    phone_bounds_sec: &[f64],
    syl_bounds_sec: &[f64],
    speech_spans_json: &str,
) -> Result<BridgeSampleStats, String> {
    let speech_spans: Vec<(f64, f64)> = if speech_spans_json.trim().is_empty() {
        Vec::new()
    } else {
        serde_json::from_str(speech_spans_json).map_err(|e| e.to_string())?
    };

    let slot_arc = get_finetune_session_arc(session_id)?;
    let mut slot = slot_arc
        .lock()
        .map_err(|_| "finetune session lock poisoned".to_string())?;

    let stats = match &mut slot.inner {
        FinetuneSessionKind::Seg(sess) => {
            sess.add_sample(pcm, sample_rate, phone_bounds_sec, syl_bounds_sec, &speech_spans)?
        }
        FinetuneSessionKind::Vad(sess) => sess.add_sample(pcm, sample_rate, &speech_spans)?,
    };
    slot.accumulated_valid_frames = slot
        .accumulated_valid_frames
        .saturating_add(stats.valid_frames);

    Ok(to_bridge_sample_stats(stats, pcm.len(), sample_rate))
}

#[tauri::command]
async fn finetune_add_sample_pcm(
    request: tauri::ipc::Request<'_>,
) -> Result<BridgeSampleStats, String> {
    let (meta, payload) = unpack_binary_frame::<FinetuneAddSamplePcmMeta>(&request)?;
    let raw_pcm = payload.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        let pcm = decode_le_f32_slice(&raw_pcm)?;
        add_sample_pcm_sync(
            meta.session_id,
            &pcm,
            meta.sample_rate,
            &meta.phone_bounds_sec,
            &meta.syl_bounds_sec,
            &meta.speech_spans_json,
        )
    })
    .await
    .map_err(|e| format!("finetune worker panicked: {e}"))?
}

#[tauri::command]
async fn finetune_add_sample_session(
    session_id: u32,
    audio_session_id: u32,
    phone_bounds_sec: Vec<f64>,
    syl_bounds_sec: Vec<f64>,
    speech_spans_json: String,
) -> Result<BridgeSampleStats, String> {
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::session_with_pcm(audio_session_id, |pcm, sample_rate, _offset| {
            add_sample_pcm_sync(
                session_id,
                pcm,
                sample_rate,
                &phone_bounds_sec,
                &syl_bounds_sec,
                &speech_spans_json,
            )
        })
        .map_err(|e| e.to_string())?
    })
    .await
    .map_err(|e| format!("finetune session worker panicked: {e}"))?
}

#[tauri::command]
async fn finetune_add_sample_wav_file(
    session_id: u32,
    wav_path: String,
    phone_bounds_sec: Vec<f64>,
    syl_bounds_sec: Vec<f64>,
    speech_spans_json: String,
) -> Result<BridgeSampleStats, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = path_scope().resolve_existing_file(&wav_path)?;
        let bytes = std::fs::read(&canonical)
            .map_err(|e| format!("无法读取音频文件 {}: {e}", canonical.display()))?;
        let decoded = tg_dsp::wav::decode_wav_bytes(&bytes).map_err(|e| e.to_string())?;
        add_sample_pcm_sync(
            session_id,
            &decoded.mono,
            decoded.sample_rate,
            &phone_bounds_sec,
            &syl_bounds_sec,
            &speech_spans_json,
        )
    })
    .await
    .map_err(|e| format!("finetune worker panicked: {e}"))?
}

#[tauri::command]
async fn finetune_prepare_session(session_id: u32) -> Result<BridgePrepareSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let slot_arc = get_finetune_session_arc(session_id)?;
        let mut slot = slot_arc
            .lock()
            .map_err(|_| "finetune session lock poisoned".to_string())?;

        let summary = match &mut slot.inner {
            FinetuneSessionKind::Seg(sess) => sess.prepare()?,
            FinetuneSessionKind::Vad(sess) => sess.prepare()?,
        };
        Ok(to_bridge_prepare_summary(
            summary,
            slot.accumulated_valid_frames,
        ))
    })
    .await
    .map_err(|e| format!("finetune worker panicked: {e}"))?
}

#[tauri::command]
async fn finetune_step_epoch(session_id: u32) -> Result<BridgeEpochMetrics, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let slot_arc = get_finetune_session_arc(session_id)?;
        let mut slot = slot_arc
            .lock()
            .map_err(|_| "finetune session lock poisoned".to_string())?;

        let metrics = match &mut slot.inner {
            FinetuneSessionKind::Seg(sess) => sess.step_epoch()?,
            FinetuneSessionKind::Vad(sess) => sess.step_epoch()?,
        };
        Ok(to_bridge_epoch_metrics(metrics))
    })
    .await
    .map_err(|e| format!("finetune worker panicked: {e}"))?
}

/// Returns packed bytes: `[u32 meta_json_len LE][meta_json utf-8][tgnn_bytes...]`.
/// Unified Little-Endian header matching `tg-wasm::finetune_finish_session`.
#[tauri::command]
async fn finetune_finish_session(
    session_id: u32,
    model_tag: String,
) -> Result<tauri::ipc::Response, String> {
    let packed = tauri::async_runtime::spawn_blocking(move || {
        let slot_arc = get_finetune_session_arc(session_id)?;
        let slot = slot_arc
            .lock()
            .map_err(|_| "finetune session lock poisoned".to_string())?;

        let out = match &slot.inner {
            FinetuneSessionKind::Seg(sess) => sess.finish(&model_tag)?,
            FinetuneSessionKind::Vad(sess) => sess.finish(&model_tag)?,
        };
        let meta = BridgeFinetuneOutputMeta {
            before_score: out.before_score,
            after_score: out.after_score,
            speech_sec: out.speech_sec,
            boundary_count: out.boundary_count,
            file_count: out.file_count,
            improved: out.improved,
        };
        pack_binary_frame(&meta, &out.tgnn_bytes)
    })
    .await
    .map_err(|e| format!("finetune worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(packed))
}

#[tauri::command]
fn finetune_drop_session(session_id: u32) -> bool {
    if let Ok(mut guard) = finetune_sessions().lock() {
        guard.remove(&session_id).is_some()
    } else {
        false
    }
}

// =========================================================================
// Native Dialog Commands (Authorizes User-Selected Paths in PathScope)
// =========================================================================

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct NativeDialogFilter {
    name: String,
    extensions: Vec<String>,
}

fn configure_dialog_default_path<R: tauri::Runtime>(
    mut builder: tauri_plugin_dialog::FileDialogBuilder<R>,
    default_path: Option<String>,
    is_save: bool,
) -> tauri_plugin_dialog::FileDialogBuilder<R> {
    let Some(raw) = default_path.filter(|s| !s.trim().is_empty()) else {
        return builder;
    };
    let Ok(clean) = path_scope().validate_untrusted_raw(&raw) else {
        return builder;
    };
    let dp: PathBuf = PathBuf::from(clean).components().collect();
    if is_save {
        if dp.is_dir() {
            builder = builder.set_directory(dp);
        } else {
            if let Some(parent) = dp.parent() {
                if parent.components().count() > 0 && parent.is_dir() {
                    builder = builder.set_directory(parent);
                }
            }
            if let Some(fname) = dp.file_name() {
                builder = builder.set_file_name(fname.to_string_lossy());
            }
        }
    } else if dp.is_dir() {
        builder = builder.set_directory(dp);
    } else if let Some(parent) = dp.parent() {
        if parent.is_dir() {
            builder = builder.set_directory(parent);
        }
    }
    builder
}

#[tauri::command]
async fn pick_open_files(
    window: tauri::Window,
    title: Option<String>,
    filters: Vec<NativeDialogFilter>,
    multiple: bool,
    default_path: Option<String>,
) -> Result<Option<Vec<String>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut builder = window.dialog().file();
        #[cfg(any(windows, target_os = "macos"))]
        {
            builder = builder.set_parent(&window);
        }
        if let Some(t) = title {
            builder = builder.set_title(t);
        }
        builder = configure_dialog_default_path(builder, default_path, false);
        for f in &filters {
            let exts: Vec<&str> = f.extensions.iter().map(|s| s.as_str()).collect();
            builder = builder.add_filter(&f.name, &exts);
        }

        let picked: Vec<PathBuf> = if multiple {
            match builder.blocking_pick_files() {
                Some(list) => list
                    .into_iter()
                    .filter_map(|fp| fp.simplified().into_path().ok())
                    .collect(),
                None => return Ok(None),
            }
        } else {
            match builder.blocking_pick_file() {
                Some(fp) => match fp.simplified().into_path() {
                    Ok(p) => vec![p],
                    Err(_) => return Ok(None),
                },
                None => return Ok(None),
            }
        };

        if picked.is_empty() {
            return Ok(None);
        }

        let mut out = Vec::with_capacity(picked.len());
        for p in picked {
            let resolved = path_scope().allow_trusted_file(&p)?;
            out.push(strip_windows_verbatim(&resolved).to_string_lossy().into_owned());
        }
        Ok(Some(out))
    })
    .await
    .map_err(|e| format!("open dialog worker panicked: {e}"))?
}

#[tauri::command]
async fn pick_save_file(
    window: tauri::Window,
    title: Option<String>,
    filters: Vec<NativeDialogFilter>,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut builder = window.dialog().file();
        #[cfg(any(windows, target_os = "macos"))]
        {
            builder = builder.set_parent(&window);
        }
        if let Some(t) = title {
            builder = builder.set_title(t);
        }
        builder = configure_dialog_default_path(builder, default_path, true);
        for f in &filters {
            let exts: Vec<&str> = f.extensions.iter().map(|s| s.as_str()).collect();
            builder = builder.add_filter(&f.name, &exts);
        }

        let Some(fp) = builder.blocking_save_file() else {
            return Ok(None);
        };
        let path = fp
            .simplified()
            .into_path()
            .map_err(|e| format!("无法解析保存路径: {e}"))?;
        let resolved = path_scope().allow_trusted_file(&path)?;
        Ok(Some(
            strip_windows_verbatim(&resolved).to_string_lossy().into_owned(),
        ))
    })
    .await
    .map_err(|e| format!("save dialog worker panicked: {e}"))?
}

#[tauri::command]
async fn pick_open_directory(
    window: tauri::Window,
    title: Option<String>,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut builder = window.dialog().file();
        #[cfg(any(windows, target_os = "macos"))]
        {
            builder = builder.set_parent(&window);
        }
        if let Some(t) = title {
            builder = builder.set_title(t);
        }
        builder = configure_dialog_default_path(builder, default_path, false);

        let Some(fp) = builder.blocking_pick_folder() else {
            return Ok(None);
        };
        let path = fp
            .simplified()
            .into_path()
            .map_err(|e| format!("无法解析目录路径: {e}"))?;
        let canonical = path_scope().allow_trusted_dir(&path)?;
        Ok(Some(
            strip_windows_verbatim(&canonical).to_string_lossy().into_owned(),
        ))
    })
    .await
    .map_err(|e| format!("folder dialog worker panicked: {e}"))?
}

// =========================================================================
// Scoped Local File & Corpus Directory Commands
// =========================================================================

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CorpusScannedAudioFile {
    rel_path: String,
    stem: String,
    duration: Option<f64>,
    size_bytes: u64,
    modified_ms: u64,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CorpusScannedFileEntry {
    rel_path: String,
    stem: String,
    size_bytes: u64,
    modified_ms: u64,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CorpusDirScanResult {
    dir_path: String,
    dir_name: String,
    audio_files: Vec<CorpusScannedAudioFile>,
    text_grid_files: Vec<CorpusScannedFileEntry>,
    has_project_file: bool,
    project_file_rel_path: String,
    word_list_files: Vec<String>,
}

fn scan_corpus_dir_impl(dir: String) -> Result<CorpusDirScanResult, String> {
    let root = path_scope().resolve_existing_dir(&dir)?;
    let root_key = normalize_scope_key(&root);
    let display_root = strip_windows_verbatim(&root);

    let entries = std::fs::read_dir(&root)
        .map_err(|e| format!("无法读取目录 {}: {e}", display_root.display()))?;

    struct PendingAudioEntry {
        path: PathBuf,
        rel_path: String,
        stem: String,
        size_bytes: u64,
        modified_ms: u64,
    }

    let mut pending_audio: Vec<PendingAudioEntry> = Vec::new();
    let mut text_grid_files: Vec<CorpusScannedFileEntry> = Vec::new();
    let mut word_list_files: Vec<String> = Vec::new();
    let mut has_project_file = false;
    let mut project_file_rel_path = ".tgrid-project.json".to_string();

    for entry in entries.flatten() {
        let file_name = entry.file_name().to_string_lossy().into_owned();
        if file_name.eq_ignore_ascii_case(".tgrid-project.json") {
            if entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                has_project_file = true;
                project_file_rel_path = file_name;
            }
            continue;
        }
        if file_name.starts_with('.') {
            continue;
        }

        // Fast extension filter BEFORE any canonicalize / metadata syscalls
        let fname_path = Path::new(&file_name);
        let ext = fname_path
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let is_audio = matches!(
            ext.as_str(),
            "wav" | "mp3" | "flac" | "ogg" | "m4a" | "aac" | "opus"
        );
        let is_tg = ext == "textgrid";
        let is_wordlist = matches!(ext.as_str(), "csv" | "tsv" | "xlsx");
        if !is_audio && !is_tg && !is_wordlist {
            continue;
        }

        let stem = fname_path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        if stem.is_empty() {
            continue;
        }

        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let ep = entry.path();
        let (target_path, meta) = if ft.is_symlink() {
            let Ok(canonical_ep) = std::fs::canonicalize(&ep) else {
                continue;
            };
            if !normalize_scope_key(&canonical_ep).starts_with(&root_key) {
                continue;
            }
            let Ok(m) = std::fs::metadata(&canonical_ep) else {
                continue;
            };
            if !m.is_file() {
                continue;
            }
            (canonical_ep, m)
        } else if ft.is_file() {
            let Ok(m) = entry.metadata() else {
                continue;
            };
            (ep, m)
        } else {
            continue;
        };

        if is_wordlist {
            word_list_files.push(file_name);
            continue;
        }

        let size_bytes = meta.len();
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        if is_audio {
            pending_audio.push(PendingAudioEntry {
                path: target_path,
                rel_path: file_name,
                stem,
                size_bytes,
                modified_ms,
            });
        } else if is_tg {
            text_grid_files.push(CorpusScannedFileEntry {
                rel_path: file_name,
                stem,
                size_bytes,
                modified_ms,
            });
        }
    }

    // Probe audio header durations in parallel using bounded worker threads
    let mut durations: Vec<Option<f64>> = vec![None; pending_audio.len()];
    if pending_audio.len() <= 4 {
        for (item, slot) in pending_audio.iter().zip(durations.iter_mut()) {
            *slot = audio_probe::probe_audio_duration(&item.path);
        }
    } else {
        let workers = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(2, 8)
            .min(pending_audio.len());
        let chunk_size = (pending_audio.len() + workers - 1) / workers;
        std::thread::scope(|s| {
            for (in_chunk, out_chunk) in pending_audio
                .chunks(chunk_size)
                .zip(durations.chunks_mut(chunk_size))
            {
                s.spawn(move || {
                    for (item, slot) in in_chunk.iter().zip(out_chunk.iter_mut()) {
                        *slot = audio_probe::probe_audio_duration(&item.path);
                    }
                });
            }
        });
    }

    let mut audio_files: Vec<CorpusScannedAudioFile> = pending_audio
        .into_iter()
        .zip(durations)
        .map(|(item, duration)| CorpusScannedAudioFile {
            rel_path: item.rel_path,
            stem: item.stem,
            duration,
            size_bytes: item.size_bytes,
            modified_ms: item.modified_ms,
        })
        .collect();

    audio_files.sort_by_cached_key(|a| a.rel_path.to_lowercase());
    text_grid_files.sort_by_cached_key(|a| a.rel_path.to_lowercase());
    word_list_files.sort_by_cached_key(|a| a.to_lowercase());

    let dir_path = display_root.to_string_lossy().into_owned();
    let dir_name = display_root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| dir_path.clone());

    Ok(CorpusDirScanResult {
        dir_path,
        dir_name,
        audio_files,
        text_grid_files,
        has_project_file,
        project_file_rel_path,
        word_list_files,
    })
}

#[tauri::command]
async fn scan_corpus_dir(dir: String) -> Result<CorpusDirScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || scan_corpus_dir_impl(dir))
        .await
        .map_err(|e| format!("corpus scan worker panicked: {e}"))?
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalFileStat {
    exists: bool,
    size: u64,
    modified_ms: u64,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DroppedPathInfo {
    path: String,
    name: String,
    parent_dir: String,
    is_dir: bool,
    size: u64,
    exists: bool,
}

fn inspect_dropped_paths_impl(paths: Vec<String>) -> Result<Vec<DroppedPathInfo>, String> {
    let mut out = Vec::with_capacity(paths.len());
    for raw_path in paths {
        let trimmed = raw_path.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        // Skip individual non-compliant or unauthorized entries instead of aborting the batch.
        let Ok(resolved) = path_scope().resolve_optional_for_read(&trimmed) else {
            continue;
        };
        let display_p = resolved
            .as_deref()
            .map(strip_windows_verbatim)
            .unwrap_or_else(|| PathBuf::from(&trimmed));
        let display_str = display_p.to_string_lossy().into_owned();
        let name = display_p
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| display_str.clone());
        let parent_dir = display_p
            .parent()
            .map(|par| par.to_string_lossy().into_owned())
            .unwrap_or_default();

        match resolved.and_then(|c| std::fs::metadata(&c).ok()) {
            Some(meta) => {
                let is_dir = meta.is_dir();
                out.push(DroppedPathInfo {
                    path: display_str,
                    name,
                    parent_dir,
                    is_dir,
                    size: if is_dir { 0 } else { meta.len() },
                    exists: true,
                });
            }
            None => {
                out.push(DroppedPathInfo {
                    path: display_str,
                    name,
                    parent_dir,
                    is_dir: false,
                    size: 0,
                    exists: false,
                });
            }
        }
    }
    Ok(out)
}

#[tauri::command]
async fn inspect_dropped_paths(paths: Vec<String>) -> Result<Vec<DroppedPathInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_dropped_paths_impl(paths))
        .await
        .map_err(|e| format!("inspect dropped paths worker panicked: {e}"))?
}

fn stat_local_file_impl(path: String) -> Result<LocalFileStat, String> {
    let Some(canonical) = path_scope().resolve_optional_for_read(&path)? else {
        return Ok(LocalFileStat {
            exists: false,
            size: 0,
            modified_ms: 0,
        });
    };
    match std::fs::metadata(&canonical) {
        Ok(meta) if meta.is_file() => {
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            Ok(LocalFileStat {
                exists: true,
                size: meta.len(),
                modified_ms,
            })
        }
        Ok(_) => Ok(LocalFileStat {
            exists: false,
            size: 0,
            modified_ms: 0,
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(LocalFileStat {
            exists: false,
            size: 0,
            modified_ms: 0,
        }),
        Err(e) => Err(format!("无法获取文件状态 {path}: {e}")),
    }
}

#[tauri::command]
async fn stat_local_file(path: String) -> Result<LocalFileStat, String> {
    tauri::async_runtime::spawn_blocking(move || stat_local_file_impl(path))
        .await
        .map_err(|e| format!("stat file worker panicked: {e}"))?
}

fn read_local_file_impl(path: String) -> Result<Vec<u8>, String> {
    let canonical = path_scope().resolve_existing_file(&path)?;
    std::fs::read(&canonical).map_err(|e| format!("无法读取文件 {path}: {e}"))
}

#[tauri::command]
async fn read_local_file(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || read_local_file_impl(path))
        .await
        .map_err(|e| format!("file read worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg_attr(not(test), allow(dead_code))]
fn read_local_file_if_exists_impl(path: String) -> Result<Option<Vec<u8>>, String> {
    let Some(canonical) = path_scope().resolve_optional_for_read(&path)? else {
        return Ok(None);
    };
    if !canonical.is_file() {
        return Ok(None);
    }
    match std::fs::read(&canonical) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("无法读取文件 {path}: {e}")),
    }
}

#[tauri::command]
async fn read_local_file_if_exists(path: String) -> Result<tauri::ipc::Response, String> {
    let packed = tauri::async_runtime::spawn_blocking(move || {
        let Some(canonical) = path_scope().resolve_optional_for_read(&path)? else {
            return Ok::<Vec<u8>, String>(vec![0u8]);
        };
        let mut file = match std::fs::File::open(&canonical) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![0u8]),
            Err(e) => return Err(format!("无法读取文件 {path}: {e}")),
        };
        let meta = file
            .metadata()
            .map_err(|e| format!("无法获取文件元数据 {path}: {e}"))?;
        if !meta.is_file() {
            return Ok(vec![0u8]);
        }
        // Pre-seed [1u8] tag so the file reads directly into the final IPC buffer with zero extra copy
        let mut out = Vec::with_capacity(1usize.saturating_add(meta.len() as usize));
        out.push(1u8);
        file.read_to_end(&mut out)
            .map_err(|e| format!("无法读取文件 {path}: {e}"))?;
        Ok(out)
    })
    .await
    .map_err(|e| format!("file read worker panicked: {e}"))??;
    Ok(tauri::ipc::Response::new(packed))
}

fn write_local_file_impl(path: String, bytes: Vec<u8>) -> Result<(), String> {
    let target = path_scope().resolve_for_write(&path)?;
    std::fs::write(&target, &bytes).map_err(|e| format!("无法写入文件 {path}: {e}"))
}

#[tauri::command]
async fn write_local_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let (meta, payload) = unpack_binary_frame::<WriteLocalFileMeta>(&request)?;
    let path = meta.path;
    let bytes = payload.to_vec();
    tauri::async_runtime::spawn_blocking(move || write_local_file_impl(path, bytes))
        .await
        .map_err(|e| format!("file write worker panicked: {e}"))?
}

fn atomic_write_to_resolved_path(
    target: &Path,
    display_path: &str,
    bytes: &[u8],
) -> Result<(), String> {
    use std::io::Write;
    use std::time::Duration;

    let parent = target
        .parent()
        .ok_or_else(|| format!("写入目标缺少父目录: {display_path}"))?;

    let mut tmp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| format!("无法创建临时文件 {}: {e}", target.display()))?;
    tmp.write_all(bytes)
        .and_then(|_| tmp.flush())
        .map_err(|e| format!("无法写入临时文件 {display_path}: {e}"))?;
    let _ = tmp.as_file().sync_all();

    let retry_delays = [15u64, 40, 90];
    let mut attempt = 0usize;
    loop {
        match tmp.persist(target) {
            Ok(_) => return Ok(()),
            Err(err) => {
                if attempt >= retry_delays.len() {
                    return Err(format!("无法保存文件 {display_path}: {}", err.error));
                }
                tmp = err.file;
                std::thread::sleep(Duration::from_millis(retry_delays[attempt]));
                attempt += 1;
            }
        }
    }
}

fn format_utc_timestamp_compact() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;
    // Civil date from days since 1970-01-01 (Howard Hinnant algorithm)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}{m:02}{d:02}-{hour:02}{min:02}{sec:02}")
}

fn choose_safe_backup_path(target: &Path) -> Result<PathBuf, String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("目标文件缺少父目录: {}", target.display()))?;
    let orig_name = target
        .file_name()
        .ok_or_else(|| format!("无效文件名: {}", target.display()))?
        .to_string_lossy();

    let first = parent.join(format!("{orig_name}.bak"));
    if std::fs::symlink_metadata(&first).is_err() {
        return Ok(first);
    }
    let ts = format_utc_timestamp_compact();
    let second = parent.join(format!("{orig_name}.{ts}.bak"));
    if std::fs::symlink_metadata(&second).is_err() {
        return Ok(second);
    }
    for n in 1..=999u32 {
        let cand = parent.join(format!("{orig_name}.{ts}-{n}.bak"));
        if std::fs::symlink_metadata(&cand).is_err() {
            return Ok(cand);
        }
    }
    Err("无法生成唯一备份文件名".to_string())
}

fn write_local_file_atomic_impl(path: String, bytes: Vec<u8>) -> Result<(), String> {
    let target = path_scope().resolve_for_write(&path)?;
    atomic_write_to_resolved_path(&target, &path, &bytes)
}

fn backup_and_write_local_file_atomic_impl(path: String, bytes: Vec<u8>) -> Result<String, String> {
    let target = path_scope().resolve_for_write(&path)?;
    let mut backup_display = String::new();

    if std::fs::symlink_metadata(&target).is_ok() && target.is_file() {
        let backup_path = choose_safe_backup_path(&target)?;
        let backup_str = strip_windows_verbatim(&backup_path)
            .to_string_lossy()
            .into_owned();
        // Direct OS file copy avoids reading entire file into RAM + extra temp-file sync_all()
        std::fs::copy(&target, &backup_path)
            .map_err(|e| format!("无法创建原文件备份 {backup_str}: {e}"))?;
        path_scope().allow_companion_in_same_dir(&backup_path);
        backup_display = backup_str;
    }

    atomic_write_to_resolved_path(&target, &path, &bytes)?;
    Ok(backup_display)
}

#[tauri::command]
async fn write_local_file_atomic(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let (meta, payload) = unpack_binary_frame::<WriteLocalFileMeta>(&request)?;
    let path = meta.path;
    let bytes = payload.to_vec();
    tauri::async_runtime::spawn_blocking(move || write_local_file_atomic_impl(path, bytes))
        .await
        .map_err(|e| format!("atomic file write worker panicked: {e}"))?
}

#[tauri::command]
async fn backup_and_write_local_file_atomic(
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let (path, bytes) = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => {
            let (meta, payload) = unpack_binary_frame_raw::<WriteLocalFileMeta>(raw)?;
            (meta.path, payload.to_vec())
        }
        tauri::ipc::InvokeBody::Json(val) => {
            let args: BackupWriteLocalFileJsonArgs = serde_json::from_value(val.clone())
                .map_err(|e| format!("invalid backup_and_write_local_file_atomic args: {e}"))?;
            (args.path, args.bytes)
        }
    };
    tauri::async_runtime::spawn_blocking(move || {
        backup_and_write_local_file_atomic_impl(path, bytes)
    })
    .await
    .map_err(|e| format!("backup and atomic write worker panicked: {e}"))?
}

fn companion_audio_ext_priority(ext: &str) -> Option<u8> {
    if ext.eq_ignore_ascii_case("wav") {
        Some(0)
    } else if ext.eq_ignore_ascii_case("mp3") {
        Some(1)
    } else if ext.eq_ignore_ascii_case("flac") {
        Some(2)
    } else if ext.eq_ignore_ascii_case("ogg") {
        Some(3)
    } else if ext.eq_ignore_ascii_case("m4a") {
        Some(4)
    } else if ext.eq_ignore_ascii_case("aac") {
        Some(5)
    } else if ext.eq_ignore_ascii_case("opus") {
        Some(6)
    } else {
        None
    }
}

fn find_companion_audio_impl(tg_path: String) -> Option<String> {
    let resolved = path_scope().resolve_optional_for_read(&tg_path).ok()?;
    let target = match resolved {
        Some(c) => c,
        None => {
            let p = Path::new(tg_path.trim());
            let parent = std::fs::canonicalize(p.parent()?).ok()?;
            parent.join(p.file_name()?)
        }
    };
    let parent = target.parent()?;
    let parent_key = normalize_scope_key(parent);
    let stem = extract_stem_for_authorized_file(&target)?;
    let entries = std::fs::read_dir(parent).ok()?;

    let mut best: Option<(u8, String, PathBuf)> = None;
    for entry in entries.flatten() {
        // Filter by filename extension & stem BEFORE any filesystem canonicalize() syscall!
        // In a 5,000-file corpus dir this avoids ~4,995 CreateFileW/GetFinalPathNameByHandleW calls.
        let fname_os = entry.file_name();
        let fname_path = Path::new(&fname_os);
        let Some(ext) = fname_path.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        let Some(rank) = companion_audio_ext_priority(ext) else {
            continue;
        };
        let stem_matches = fname_path
            .file_stem()
            .map(|s| s.to_string_lossy().to_lowercase() == stem)
            .unwrap_or(false);
        if !stem_matches {
            continue;
        }

        let ep = entry.path();
        let Ok(canonical_ep) = std::fs::canonicalize(&ep) else {
            continue;
        };
        if !canonical_ep.is_file() {
            continue;
        }
        // Reject symlinks escaping the TextGrid's directory
        let Some(ep_parent) = canonical_ep.parent() else {
            continue;
        };
        if normalize_scope_key(ep_parent) != parent_key {
            continue;
        }

        let name_key = fname_os.to_string_lossy().to_lowercase();
        let is_better = match &best {
            None => true,
            Some((best_rank, best_name, _)) => {
                rank < *best_rank || (rank == *best_rank && name_key < *best_name)
            }
        };
        if is_better {
            best = Some((rank, name_key, canonical_ep));
        }
    }

    let (_, _, chosen) = best?;
    path_scope().allow_companion_in_same_dir(&chosen);
    Some(
        strip_windows_verbatim(&chosen)
            .to_string_lossy()
            .into_owned(),
    )
}

#[tauri::command]
async fn find_companion_audio(tg_path: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || find_companion_audio_impl(tg_path))
        .await
        .map_err(|e| format!("companion audio worker panicked: {e}"))
}

fn validate_reveal_path(raw: &str) -> Result<(PathBuf, String), String> {
    let canonical = path_scope().resolve_existing_entry(raw)?;
    let clean_buf = strip_windows_verbatim(&canonical);
    let clean_str = clean_buf
        .to_str()
        .ok_or_else(|| "路径包含无法处理的非 UTF-8 字符".to_string())?;
    if clean_str.is_empty()
        || clean_str.starts_with(r"\\.\")
        || clean_str.starts_with("//./")
        || clean_str.starts_with(r"\\?\")
    {
        return Err("不允许在文件管理器中打开空路径或设备命名空间路径".to_string());
    }
    if clean_str.chars().any(|c| c == '\0' || c.is_control()) {
        return Err("路径包含非法控制字符，已拒绝打开文件管理器".to_string());
    }
    Ok((canonical, clean_str.to_string()))
}

#[tauri::command]
async fn reveal_in_explorer(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_canonical, clean_str) = validate_reveal_path(&path)?;
        os_native::reveal_item_in_dir_native(Path::new(&clean_str))
            .map_err(|e| format!("无法打开文件夹: {e}"))
    })
    .await
    .map_err(|e| format!("reveal worker panicked: {e}"))?
}

// ============================================================================
// Managed Local Plugin Directory (<app_data_dir>/plugins/<plugin_id>/)
// ============================================================================

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ManagedPluginDirPayload {
    dir_path: String,
    manifest_json: String,
    source_code: String,
    css_text: Option<String>,
    icon_svg: Option<String>,
}

fn validate_managed_plugin_id(plugin_id: &str) -> Result<&str, String> {
    let trimmed = plugin_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err("插件 ID 长度无效".to_string());
    }
    let bytes = trimmed.as_bytes();
    if !bytes[0].is_ascii_alphanumeric() {
        return Err("插件 ID 必须以英文字母或数字开头".to_string());
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'.' || *b == b'_' || *b == b'-')
    {
        return Err("插件 ID 包含非法字符".to_string());
    }
    if trimmed.contains("..") {
        return Err("插件 ID 不能包含连续点号".to_string());
    }
    Ok(trimmed)
}

fn resolve_managed_plugin_dir(
    app: &tauri::AppHandle,
    plugin_id: &str,
) -> Result<PathBuf, String> {
    let clean_id = validate_managed_plugin_id(plugin_id)?;
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    Ok(app_data.join("plugins").join(clean_id))
}

fn read_managed_relative_text(dir: &Path, rel: &str) -> Result<Option<String>, String> {
    let cleaned = rel.trim().trim_start_matches("./").replace('\\', "/");
    if cleaned.is_empty()
        || cleaned.starts_with('/')
        || cleaned.contains('\0')
        || is_ascii_drive_prefix(&cleaned)
    {
        return Ok(None);
    }
    let mut candidate = dir.to_path_buf();
    for seg in cleaned.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Ok(None);
        }
        candidate.push(seg);
    }
    if !candidate.is_file() {
        return Ok(None);
    }
    let canonical_dir = fs::canonicalize(dir).map_err(|e| format!("读取插件目录失败: {e}"))?;
    let canonical_file =
        fs::canonicalize(&candidate).map_err(|e| format!("读取插件文件失败: {e}"))?;
    if !canonical_file.starts_with(&canonical_dir) {
        return Err("插件文件路径越界，已拒绝读取".to_string());
    }
    let text = fs::read_to_string(&canonical_file)
        .map_err(|e| format!("读取插件文件失败 ({cleaned}): {e}"))?;
    Ok(Some(text))
}

fn sync_managed_plugin_dir_impl(
    dir: &Path,
    manifest_json: &str,
    source_code: &str,
    css_text: Option<&str>,
    icon_svg: Option<&str>,
    overwrite: bool,
) -> Result<String, String> {
    fs::create_dir_all(dir).map_err(|e| format!("创建插件安装目录失败: {e}"))?;
    let manifest_path = dir.join("manifest.json");
    if overwrite || !manifest_path.exists() {
        fs::write(&manifest_path, manifest_json.as_bytes())
            .map_err(|e| format!("写入 manifest.json 失败: {e}"))?;
        fs::write(dir.join("main.js"), source_code.as_bytes())
            .map_err(|e| format!("写入 main.js 失败: {e}"))?;

        let css_path = dir.join("style.css");
        match css_text {
            Some(css) if !css.is_empty() => {
                fs::write(&css_path, css.as_bytes())
                    .map_err(|e| format!("写入 style.css 失败: {e}"))?;
            }
            _ => {
                if overwrite && css_path.exists() {
                    let _ = fs::remove_file(&css_path);
                }
            }
        }

        let icon_path = dir.join("icon.svg");
        match icon_svg {
            Some(svg) if !svg.trim().is_empty() => {
                fs::write(&icon_path, svg.as_bytes())
                    .map_err(|e| format!("写入 icon.svg 失败: {e}"))?;
            }
            _ => {
                if overwrite && icon_path.exists() {
                    let _ = fs::remove_file(&icon_path);
                }
            }
        }
    }
    let canonical = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    Ok(strip_windows_verbatim(&canonical)
        .to_string_lossy()
        .to_string())
}

fn read_managed_plugin_dir_impl(dir: &Path) -> Result<Option<ManagedPluginDirPayload>, String> {
    let manifest_path = dir.join("manifest.json");
    if !manifest_path.is_file() {
        return Ok(None);
    }
    let manifest_json = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("读取 manifest.json 失败: {e}"))?;
    let parsed: serde_json::Value = serde_json::from_str(&manifest_json)
        .map_err(|e| format!("manifest.json 解析失败: {e}"))?;

    let mut js_candidates: Vec<String> = Vec::new();
    if let Some(custom_main) = parsed.get("main").and_then(|v| v.as_str()) {
        js_candidates.push(custom_main.to_string());
    }
    js_candidates.push("main.js".to_string());
    js_candidates.push("index.js".to_string());

    let mut source_code: Option<String> = None;
    for rel in &js_candidates {
        if let Some(code) = read_managed_relative_text(dir, rel)? {
            source_code = Some(code);
            break;
        }
    }
    let source_code = source_code.ok_or_else(|| {
        format!(
            "插件目录中未找到入口脚本 ({})",
            js_candidates.join(" / ")
        )
    })?;

    let mut css_candidates: Vec<String> = Vec::new();
    if let Some(custom_style) = parsed.get("style").and_then(|v| v.as_str()) {
        css_candidates.push(custom_style.to_string());
    }
    css_candidates.push("style.css".to_string());
    css_candidates.push("styles.css".to_string());

    let mut css_text: Option<String> = None;
    for rel in &css_candidates {
        if let Some(css) = read_managed_relative_text(dir, rel)? {
            css_text = Some(css);
            break;
        }
    }

    let mut icon_candidates: Vec<String> = Vec::new();
    if let Some(custom_icon) = parsed.get("iconFile").and_then(|v| v.as_str()) {
        icon_candidates.push(custom_icon.to_string());
    } else if let Some(icon_field) = parsed.get("icon").and_then(|v| v.as_str()) {
        if icon_field.trim().to_ascii_lowercase().ends_with(".svg") {
            icon_candidates.push(icon_field.to_string());
        }
    }
    icon_candidates.push("icon.svg".to_string());

    let mut icon_svg: Option<String> = None;
    for rel in &icon_candidates {
        if let Some(svg) = read_managed_relative_text(dir, rel)? {
            icon_svg = Some(svg);
            break;
        }
    }

    let canonical = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    let dir_path = strip_windows_verbatim(&canonical)
        .to_string_lossy()
        .to_string();

    Ok(Some(ManagedPluginDirPayload {
        dir_path,
        manifest_json,
        source_code,
        css_text,
        icon_svg,
    }))
}

#[tauri::command]
async fn sync_managed_plugin_dir(
    app: tauri::AppHandle,
    plugin_id: String,
    manifest_json: String,
    source_code: String,
    css_text: Option<String>,
    icon_svg: Option<String>,
    overwrite: bool,
) -> Result<String, String> {
    let dir = resolve_managed_plugin_dir(&app, &plugin_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        sync_managed_plugin_dir_impl(
            &dir,
            &manifest_json,
            &source_code,
            css_text.as_deref(),
            icon_svg.as_deref(),
            overwrite,
        )
    })
    .await
    .map_err(|e| format!("sync plugin dir worker panicked: {e}"))?
}

#[tauri::command]
async fn read_managed_plugin_dir(
    app: tauri::AppHandle,
    plugin_id: String,
) -> Result<Option<ManagedPluginDirPayload>, String> {
    let dir = resolve_managed_plugin_dir(&app, &plugin_id)?;
    tauri::async_runtime::spawn_blocking(move || read_managed_plugin_dir_impl(&dir))
        .await
        .map_err(|e| format!("read plugin dir worker panicked: {e}"))?
}

#[tauri::command]
async fn remove_managed_plugin_dir(app: tauri::AppHandle, plugin_id: String) -> Result<(), String> {
    let dir = resolve_managed_plugin_dir(&app, &plugin_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        if dir.exists() {
            fs::remove_dir_all(&dir).map_err(|e| format!("删除插件安装目录失败: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("remove plugin dir worker panicked: {e}"))?
}

#[tauri::command]
async fn reveal_managed_plugin_dir(app: tauri::AppHandle, plugin_id: String) -> Result<(), String> {
    let dir = resolve_managed_plugin_dir(&app, &plugin_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !dir.exists() {
            return Err("插件安装目录不存在".to_string());
        }
        let manifest_path = dir.join("manifest.json");
        let target = if manifest_path.is_file() {
            manifest_path
        } else {
            dir
        };
        let canonical = fs::canonicalize(&target).unwrap_or(target);
        let clean = strip_windows_verbatim(&canonical);
        os_native::reveal_item_in_dir_native(&clean)
            .map_err(|e| format!("无法打开插件安装目录: {e}"))
    })
    .await
    .map_err(|e| format!("reveal plugin dir worker panicked: {e}"))?
}

fn validate_external_url(url: &str) -> Result<&str, String> {
    let trimmed = url.trim();
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .ok_or_else(|| "仅支持打开 http:// 或 https:// 链接".to_string())?;
    if rest.is_empty()
        || rest.starts_with('/')
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("链接格式无效".to_string());
    }
    Ok(trimmed)
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    let clean = validate_external_url(&url)?.to_string();
    tauri::async_runtime::spawn_blocking(move || os_native::open_external_url_native(&clean))
        .await
        .map_err(|e| format!("open url worker panicked: {e}"))?
}

fn authorize_cli_args_from_iter<'a, I>(args: I, cwd: Option<&Path>) -> Vec<String>
where
    I: IntoIterator<Item = &'a str>,
{
    let mut authorized = Vec::new();
    for raw_arg in args {
        let trimmed = raw_arg.trim();
        if trimmed.is_empty()
            || trimmed.starts_with('-')
            || trimmed.chars().any(|c| c == '\0' || c.is_control())
        {
            continue;
        }
        let candidate = if trimmed.starts_with("file://") {
            match tauri::Url::parse(trimmed).ok().and_then(|u| u.to_file_path().ok()) {
                Some(p) => p,
                None => continue,
            }
        } else {
            let p = Path::new(trimmed);
            if p.is_absolute() {
                p.to_path_buf()
            } else if let Some(base) = cwd {
                base.join(p)
            } else {
                p.to_path_buf()
            }
        };
        let Ok(canonical) = std::fs::canonicalize(&candidate) else {
            continue;
        };
        if !canonical.is_file() {
            continue;
        }
        if let Ok(resolved) = path_scope().allow_trusted_file(&canonical) {
            authorized.push(
                strip_windows_verbatim(&resolved)
                    .to_string_lossy()
                    .into_owned(),
            );
        }
    }
    authorized
}

fn authorize_launch_file_arg() -> Option<String> {
    let cwd = std::env::current_dir().ok();
    let raw_args: Vec<String> = std::env::args().skip(1).collect();
    let arg_refs: Vec<&str> = raw_args.iter().map(|s| s.as_str()).collect();
    authorize_cli_args_from_iter(arg_refs, cwd.as_deref())
        .into_iter()
        .next()
}

#[tauri::command]
async fn get_launch_file_arg() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        if let Ok(mut queue) = opened_launch_files().lock() {
            if let Some(opened) = queue.pop_front() {
                return Some(opened);
            }
        }
        authorize_launch_file_arg()
    })
    .await
    .map_err(|e| format!("launch file arg worker panicked: {e}"))
}

// =========================================================================
// Native OS Clipboard (Safe Bounds & Non-Deadlocking Subprocess Handling)
// =========================================================================

fn normalize_clipboard_newlines(s: &str) -> String {
    if s.contains('\r') {
        s.replace("\r\n", "\n").replace('\r', "\n")
    } else {
        s.to_string()
    }
}

mod native_clipboard {
    use std::sync::{Mutex, OnceLock};

    static CLIPBOARD: OnceLock<Mutex<Option<arboard::Clipboard>>> = OnceLock::new();

    fn with_clipboard<T>(
        f: impl FnOnce(&mut arboard::Clipboard) -> Result<T, arboard::Error>,
    ) -> Result<T, arboard::Error> {
        let lock = CLIPBOARD.get_or_init(|| Mutex::new(arboard::Clipboard::new().ok()));
        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            *guard = Some(arboard::Clipboard::new()?);
        }
        let cb = guard
            .as_mut()
            .ok_or(arboard::Error::ClipboardNotSupported)?;
        match f(cb) {
            Ok(val) => Ok(val),
            Err(err) => {
                if !matches!(err, arboard::Error::ContentNotAvailable) {
                    *guard = None;
                }
                Err(err)
            }
        }
    }

    pub fn read_text() -> Result<String, String> {
        match with_clipboard(|cb| cb.get_text()) {
            Ok(text) => Ok(super::normalize_clipboard_newlines(&text)),
            Err(arboard::Error::ContentNotAvailable) => Ok(String::new()),
            Err(e) => Err(format!("读取剪贴板失败: {e}")),
        }
    }

    pub fn write_text(text: &str) -> Result<(), String> {
        let owned = text.to_string();
        with_clipboard(|cb| cb.set_text(owned)).map_err(|e| format!("写入剪贴板失败: {e}"))
    }
}

#[tauri::command]
async fn read_clipboard_text() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(native_clipboard::read_text)
        .await
        .map_err(|e| format!("clipboard read worker panicked: {e}"))?
}

#[tauri::command]
async fn write_clipboard_text(text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || native_clipboard::write_text(&text))
        .await
        .map_err(|e| format!("clipboard write worker panicked: {e}"))?
}

#[tauri::command]
fn reveal_main_window(window: tauri::WebviewWindow) {
    let _ = window.show();
    let _ = window.set_focus();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir().ok();
            let home_dir = app.path().home_dir().ok();
            path_scope().initialize(app_data_dir.clone(), home_dir);
            let _ = authorize_launch_file_arg();
            if let Some(dir) = app_data_dir {
                std::thread::spawn(move || {
                    try_autoload_cached_nn_weights(&dir);
                });
            }
            Ok(())
        })
        .on_webview_event(|_webview, event| {
            if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                path_scope().allow_trusted_entries_batch(paths);
            }
        })
        .invoke_handler(tauri::generate_handler![
            engine_info,
            parse_praat_bytes,
            parse_praat_bytes_with_recovery,
            parse_textgrid_bytes,
            serialize_textgrid,
            serialize_collection,
            slice_textgrid,
            scan_diagnostics,
            build_zip_store,
            decode_praat_trigraphs,
            encode_praat_trigraphs,
            has_praat_trigraphs,
            get_yunlong_candidates,
            step_yunlong_char,
            get_praat_matches,
            lookup_ipa_symbol,
            summarize_audio,
            summarize_audio_session,
            load_pcm_session,
            load_pcm_session_lazy,
            load_wav_session,
            load_wav_session_lazy,
            load_wav_file_session,
            load_wav_file_session_lazy,
            compute_session_acoustics,
            remove_audio_session,
            clear_audio_session,
            render_spectrogram_rgba_packed,
            compute_band_contours,
            compute_waveform_path,
            find_zero_crossing,
            align_split_boundaries,
            align_split_boundaries_session,
            detect_speech_segments_nn,
            detect_speech_segments_nn_session,
            extract_vad_posteriors_chunk,
            extract_vad_posteriors_pcm,
            extract_acoustic_snap_peaks,
            extract_acoustic_snap_peaks_session,
            snap_acoustic_boundary,
            snap_acoustic_boundary_session,
            get_builtin_nn_weights_status,
            save_and_register_nn_weights,
            set_active_seg_model_bytes,
            set_active_vad_model_bytes,
            reset_builtin_model,
            inspect_tgnn_bytes,
            get_active_models_info,
            finetune_create_session,
            finetune_add_sample_pcm,
            finetune_add_sample_session,
            finetune_add_sample_wav_file,
            finetune_prepare_session,
            finetune_step_epoch,
            finetune_finish_session,
            finetune_drop_session,
            pick_open_files,
            pick_save_file,
            pick_open_directory,
            scan_corpus_dir,
            stat_local_file,
            inspect_dropped_paths,
            read_local_file,
            read_local_file_if_exists,
            write_local_file,
            write_local_file_atomic,
            backup_and_write_local_file_atomic,
            find_companion_audio,
            reveal_in_explorer,
            sync_managed_plugin_dir,
            read_managed_plugin_dir,
            remove_managed_plugin_dir,
            reveal_managed_plugin_dir,
            open_external_url,
            get_launch_file_arg,
            read_clipboard_text,
            write_clipboard_text,
            reveal_main_window
        ])
        .build(tauri::generate_context!())
        .expect("error while building T·Grid - TextGrid Editor");

    app.run(|_app_handle, _event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = _event {
            for url in urls {
                if url.scheme() != "file" {
                    continue;
                }
                if let Ok(path) = url.to_file_path() {
                    if path.is_dir() {
                        let _ = path_scope().allow_trusted_dir(&path);
                    } else if let Ok(resolved) = path_scope().allow_trusted_file(&path) {
                        let clean = strip_windows_verbatim(&resolved)
                            .to_string_lossy()
                            .into_owned();
                        if let Ok(mut queue) = opened_launch_files().lock() {
                            if !queue.iter().any(|existing| existing == &clean) {
                                queue.push_back(clean);
                            }
                        }
                    }
                }
            }
            if let Some(win) = _app_handle.get_webview_window("main") {
                let _ = win.show();
                let _ = win.set_focus();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_case_insensitive_companion_audio_and_prioritizes_wav() {
        let dir = std::env::temp_dir().join(format!(
            "tgrid_companion_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let tg_file = dir.join("Sample_01.TextGrid");
        let mp3_file = dir.join("sample_01.mp3");
        let flac_file = dir.join("sample_01.FLAC");
        std::fs::write(&tg_file, b"tg").unwrap();
        std::fs::write(&mp3_file, b"mp3").unwrap();
        std::fs::write(&flac_file, b"flac").unwrap();

        // Authorize ONLY the single TextGrid file (never the parent directory)
        path_scope().allow_trusted_file(&tg_file).unwrap();

        // Finds non-WAV companion audio when no WAV exists
        let found_non_wav = find_companion_audio_impl(tg_file.to_string_lossy().into_owned());
        assert!(found_non_wav.is_some());
        assert!(found_non_wav.unwrap().to_lowercase().ends_with("sample_01.mp3"));

        // Once a WAV companion is present, `.wav`/`.WAV` strictly takes priority
        let wav_file = dir.join("sample_01.WAV");
        std::fs::write(&wav_file, b"wav").unwrap();
        let found_wav = find_companion_audio_impl(tg_file.to_string_lossy().into_owned());
        assert!(found_wav.is_some());
        assert!(found_wav.unwrap().to_lowercase().ends_with("sample_01.wav"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn companion_stem_scope_prevents_parent_dir_leak_while_allowing_sidecar_and_tmp() {
        let downloads_dir = std::env::temp_dir().join(format!(
            "tgrid_downloads_isolation_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&downloads_dir);
        std::fs::create_dir_all(&downloads_dir).unwrap();

        let opened_tg = downloads_dir.join("utt_alpha.TextGrid");
        let sibling_secret = downloads_dir.join("bank_statement.pdf");
        let sibling_other_tg = downloads_dir.join("utt_beta.TextGrid");
        let companion_ogg = downloads_dir.join("UTT_ALPHA.ogg");
        let companion_style = downloads_dir.join("utt_alpha.tgstyle.json");
        let atomic_tmp_1 = downloads_dir.join(".utt_alpha.TextGrid.9912.tmp");
        let atomic_tmp_2 = downloads_dir.join(".utt_alpha.tgstyle.json.tmp.9912.1");
        let unauthorized_tmp = downloads_dir.join(".utt_beta.TextGrid.9912.tmp");

        std::fs::write(&opened_tg, b"tg-a").unwrap();
        std::fs::write(&sibling_secret, b"top-secret").unwrap();
        std::fs::write(&sibling_other_tg, b"tg-b").unwrap();
        std::fs::write(&companion_ogg, b"ogg-bytes").unwrap();

        // Single-file authorization MUST NOT authorize `downloads_dir`
        path_scope().allow_trusted_file(&opened_tg).unwrap();
        assert!(scan_corpus_dir_impl(downloads_dir.to_string_lossy().into_owned()).is_err());

        // Sibling unrelated files in the same folder MUST be rejected
        assert!(read_local_file_impl(sibling_secret.to_string_lossy().into_owned()).is_err());
        assert!(read_local_file_impl(sibling_other_tg.to_string_lossy().into_owned()).is_err());
        assert!(write_local_file_impl(
            unauthorized_tmp.to_string_lossy().into_owned(),
            b"bad".to_vec()
        )
        .is_err());

        // Same-stem `.tgstyle.json`, audio companions, and atomic `.tmp` files MUST work
        assert_eq!(
            read_local_file_if_exists_impl(companion_style.to_string_lossy().into_owned()).unwrap(),
            None
        );
        write_local_file_atomic_impl(
            companion_style.to_string_lossy().into_owned(),
            b"{\"paletteId\":\"classic\"}".to_vec(),
        )
        .unwrap();
        assert_eq!(
            read_local_file_impl(companion_style.to_string_lossy().into_owned()).unwrap(),
            b"{\"paletteId\":\"classic\"}".to_vec()
        );
        assert_eq!(
            read_local_file_impl(companion_ogg.to_string_lossy().into_owned()).unwrap(),
            b"ogg-bytes".to_vec()
        );
        write_local_file_impl(atomic_tmp_1.to_string_lossy().into_owned(), b"t1".to_vec())
            .unwrap();
        write_local_file_impl(atomic_tmp_2.to_string_lossy().into_owned(), b"t2".to_vec())
            .unwrap();

        let _ = std::fs::remove_dir_all(&downloads_dir);
    }

    #[test]
    fn validates_external_urls_safely() {
        assert_eq!(
            validate_external_url("https://github.com/KasumiKitsune/tgrid").unwrap(),
            "https://github.com/KasumiKitsune/tgrid"
        );
        assert_eq!(
            validate_external_url("  http://example.org/docs  ").unwrap(),
            "http://example.org/docs"
        );
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("file:///C:/Windows/System32/calc.exe").is_err());
        assert!(validate_external_url("https://").is_err());
        assert!(validate_external_url("https://example.org/a b").is_err());
        assert!(validate_external_url("https://example.org/\nfoo").is_err());
    }

    #[test]
    fn normalizes_clipboard_newlines() {
        assert_eq!(normalize_clipboard_newlines("a\r\nb\rc\nd"), "a\nb\nc\nd");
        assert_eq!(normalize_clipboard_newlines("plain ʃ 中文"), "plain ʃ 中文");
    }

    #[test]
    fn scans_corpus_dir_and_writes_atomically() {
        let dir = std::env::temp_dir().join(format!("tgrid_corpus_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        path_scope().allow_trusted_dir(&dir).unwrap();

        // Build minimal 16-bit mono 16kHz WAV header claiming 32000 bytes (1.0s)
        let mut wav = Vec::with_capacity(44);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36u32 + 32000).to_le_bytes());
        wav.extend_from_slice(b"WAVE");
        wav.extend_from_slice(b"fmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&16000u32.to_le_bytes());
        wav.extend_from_slice(&32000u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&32000u32.to_le_bytes());

        std::fs::write(dir.join("001_ba.WAV"), &wav).unwrap();
        std::fs::write(dir.join("001_ba.TextGrid"), b"tg").unwrap();
        std::fs::write(dir.join(".tgrid-project.json"), b"{}").unwrap();

        let res = scan_corpus_dir_impl(dir.to_string_lossy().into_owned()).unwrap();
        assert_eq!(res.audio_files.len(), 1);
        assert_eq!(res.text_grid_files.len(), 1);
        assert!(res.has_project_file);
        let dur = res.audio_files[0].duration.unwrap();
        assert!((dur - 1.0).abs() < 1e-6);

        let target = dir.join("001_ba.TextGrid");
        write_local_file_atomic_impl(target.to_string_lossy().into_owned(), b"updated".to_vec())
            .unwrap();
        assert_eq!(
            read_local_file_if_exists_impl(target.to_string_lossy().into_owned()).unwrap(),
            Some(b"updated".to_vec())
        );
        assert_eq!(
            read_local_file_if_exists_impl(
                dir.join("missing.TextGrid").to_string_lossy().into_owned()
            )
            .unwrap(),
            None
        );

        let present_stat = stat_local_file_impl(target.to_string_lossy().into_owned()).unwrap();
        assert!(present_stat.exists);
        assert_eq!(present_stat.size, b"updated".len() as u64);
        assert!(present_stat.modified_ms > 0);

        let missing_stat =
            stat_local_file_impl(dir.join("missing.TextGrid").to_string_lossy().into_owned())
                .unwrap();
        assert!(!missing_stat.exists);
        assert_eq!(missing_stat.size, 0);
        assert_eq!(missing_stat.modified_ms, 0);

        // Batch drop inspection skips invalid/unauthorized items instead of failing the batch
        let inspected = inspect_dropped_paths_impl(vec![
            dir.to_string_lossy().into_owned(),
            target.to_string_lossy().into_owned(),
            r"\\untrusted-host\share\leak.wav".to_string(),
            "bad\0item.TextGrid".to_string(),
            dir.join("missing.TextGrid").to_string_lossy().into_owned(),
        ])
        .unwrap();
        assert_eq!(inspected.len(), 3);
        assert!(inspected[0].exists && inspected[0].is_dir && inspected[0].size == 0);
        assert!(
            inspected[1].exists
                && !inspected[1].is_dir
                && inspected[1].size == b"updated".len() as u64
                && inspected[1].name == "001_ba.TextGrid"
        );
        assert!(!inspected[2].exists && !inspected[2].is_dir);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn path_scope_blocks_traversal_untrusted_unc_and_allows_special_reveal_chars() {
        let allowed_dir = std::env::temp_dir().join(format!(
            "tgrid_scope_allowed_{}",
            std::process::id()
        ));
        let outside_dir = std::env::temp_dir().join(format!(
            "tgrid_scope_outside_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&allowed_dir);
        let _ = std::fs::remove_dir_all(&outside_dir);
        std::fs::create_dir_all(&allowed_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let outside_file = outside_dir.join("secret.txt");
        std::fs::write(&outside_file, b"secret").unwrap();
        let allowed_file = allowed_dir.join("R&D_100%_a;b^c, (1).TextGrid");
        std::fs::write(&allowed_file, b"ok").unwrap();

        path_scope().allow_trusted_dir(&allowed_dir).unwrap();

        // Unauthorized outside path must be rejected for read, stat, write, reveal
        assert!(read_local_file_impl(outside_file.to_string_lossy().into_owned()).is_err());
        assert!(stat_local_file_impl(outside_file.to_string_lossy().into_owned()).is_err());
        assert!(write_local_file_impl(
            outside_file.to_string_lossy().into_owned(),
            b"pwn".to_vec()
        )
        .is_err());
        assert!(validate_reveal_path(&outside_file.to_string_lossy()).is_err());

        // Traversal, unauthorized UNC (NTLM guard), and NUL must be rejected
        let traversal = format!(
            "{}{}..{}tgrid_scope_outside_{}{}secret.txt",
            allowed_dir.display(),
            std::path::MAIN_SEPARATOR,
            std::path::MAIN_SEPARATOR,
            std::process::id(),
            std::path::MAIN_SEPARATOR
        );
        assert!(read_local_file_impl(traversal).is_err());
        assert!(read_local_file_impl(r"\\attacker-host\share\payload.wav".to_string()).is_err());
        assert!(read_local_file_impl("bad\0path.txt".to_string()).is_err());
        assert!(validate_reveal_path(r"\\attacker-host\share\foo").is_err());

        // VerbatimDisk (`\\?\C:\...`) passes hygiene while device namespaces are rejected
        assert!(validate_raw_path_hygiene(r"\\?\C:\VeryLongCorpusPath\001.TextGrid").is_ok());
        assert!(validate_raw_path_hygiene(r"\\?\C:\a\..\b.TextGrid").is_err());
        assert!(validate_raw_path_hygiene(r"\\.\PhysicalDrive0").is_err());
        assert!(validate_raw_path_hygiene(r"\\?\GLOBALROOT\Device\Harddisk0").is_err());
        assert_eq!(
            strip_windows_verbatim_str(r"\\?\C:\Corpus\01.TextGrid").as_deref(),
            Some(r"C:\Corpus\01.TextGrid")
        );
        assert_eq!(
            strip_windows_verbatim_str(r"\\?\UNC\lab-nas\phonetics\01.TextGrid").as_deref(),
            Some(r"\\lab-nas\phonetics\01.TextGrid")
        );

        // Authorized file with `&`, `%`, `;`, `^`, `,` succeeds for read and reveal validation
        assert_eq!(
            read_local_file_impl(allowed_file.to_string_lossy().into_owned()).unwrap(),
            b"ok".to_vec()
        );
        let (_, reveal_str) = validate_reveal_path(&allowed_file.to_string_lossy()).unwrap();
        assert!(!reveal_str.starts_with(r"\\?\"));
        assert!(reveal_str.contains("R&D_100%_a;b^c, (1).TextGrid"));

        let _ = std::fs::remove_dir_all(&allowed_dir);
        let _ = std::fs::remove_dir_all(&outside_dir);
    }

    #[test]
    fn lru_mru_promotion_sensitive_paths_app_data_guard_and_cli_dotdot() {
        assert_eq!(MAX_ALLOWED_DIRS, 1024);
        assert_eq!(MAX_ALLOWED_FILES, 1024);

        let mut lru = Vec::new();
        assert!(push_bounded_unique(&mut lru, PathBuf::from("/tmp/a")));
        assert!(push_bounded_unique(&mut lru, PathBuf::from("/tmp/b")));
        // Already at MRU tail -> false
        assert!(!push_bounded_unique(&mut lru, PathBuf::from("/tmp/b")));
        // Promoting `/tmp/a` to MRU tail mutates order -> MUST return true to trigger persistence!
        assert!(push_bounded_unique(&mut lru, PathBuf::from("/tmp/a")));
        assert_eq!(lru, vec![PathBuf::from("/tmp/b"), PathBuf::from("/tmp/a")]);

        // Protect entire `app_data_dir`
        let app_data = Path::new("/Users/alice/Library/Application Support/io.textgrideditor.app");
        let scope_f = app_data.join(SCOPE_PERSIST_FILENAME);
        assert!(is_protected_app_file(app_data, Some(app_data), Some(&scope_f)));
        assert!(is_sensitive_system_path(
            &app_data.join("Local Storage/leveldb/000003.log"),
            Some(app_data),
            Some(&scope_f),
        ));

        // macOS & Linux sensitive paths
        for blocked in [
            "/Users/alice/Library/Keychains/login.keychain-db",
            "/Users/alice/Library/Cookies/Cookies.binarycookies",
            "/Users/alice/Library/LaunchAgents/com.evil.plist",
            "/Users/alice/Library/Application Support/Google/Chrome/Default/Cookies",
            "/Users/alice/Library/Application Support/Firefox/Profiles/abc.default/logins.json",
            "/home/alice/.config/google-chrome/Default/Login Data",
            "/home/alice/.mozilla/firefox/xyz.default-release/cookies.sqlite",
            "/home/alice/.local/share/keyrings/login.keyring",
            "/home/alice/.config/autostart/backdoor.desktop",
        ] {
            assert!(
                is_sensitive_system_path(Path::new(blocked), Some(app_data), Some(&scope_f)),
                "expected sensitive path to be blocked: {blocked}"
            );
        }
        assert!(!is_sensitive_system_path(
            Path::new("/Users/alice/Documents/PhoneticsCorpus/001.TextGrid"),
            Some(app_data),
            Some(&scope_f),
        ));

        // CLI relative `..` resolution and multi-argument scanning
        let root = std::env::temp_dir().join(format!("tgrid_cli_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let cwd = root.join("work");
        let data = root.join("data");
        std::fs::create_dir_all(&cwd).unwrap();
        std::fs::create_dir_all(&data).unwrap();
        let f1 = data.join("01.TextGrid");
        let f2 = data.join("02.TextGrid");
        let secret = data.join("other_secret.txt");
        std::fs::write(&f1, b"tg1").unwrap();
        std::fs::write(&f2, b"tg2").unwrap();
        std::fs::write(&secret, b"nope").unwrap();

        let authorized = authorize_cli_args_from_iter(
            ["--flag", "../data/01.TextGrid", "../data/02.TextGrid"],
            Some(&cwd),
        );
        assert_eq!(authorized.len(), 2);
        assert!(authorized[0].ends_with("01.TextGrid"));
        assert!(authorized[1].ends_with("02.TextGrid"));
        assert_eq!(
            read_local_file_impl(f1.to_string_lossy().into_owned()).unwrap(),
            b"tg1".to_vec()
        );
        assert_eq!(
            read_local_file_impl(f2.to_string_lossy().into_owned()).unwrap(),
            b"tg2".to_vec()
        );
        // `data` directory itself was NOT authorized
        assert!(read_local_file_impl(secret.to_string_lossy().into_owned()).is_err());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn binary_ipc_frame_roundtrips_unicode_meta_float_sample_rate_and_f32_pcm() {
        #[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct DemoMeta {
            filename: String,
            #[serde(deserialize_with = "deserialize_sample_rate_u32")]
            sample_rate: u32,
        }

        let meta = DemoMeta {
            filename: "普通话_测试_ʃ.TextGrid".to_string(),
            sample_rate: 16000,
        };
        let samples = [0.25f32, -0.5, 1.0, 0.0];
        let mut pcm_bytes = Vec::with_capacity(samples.len() * 4);
        for s in samples {
            pcm_bytes.extend_from_slice(&s.to_le_bytes());
        }

        let frame = pack_binary_frame(&meta, &pcm_bytes).unwrap();
        let (decoded_meta, payload) = unpack_binary_frame_raw::<DemoMeta>(&frame).unwrap();
        assert_eq!(decoded_meta, meta);
        let decoded_pcm = decode_le_f32_slice(payload).unwrap();
        assert_eq!(decoded_pcm, samples);

        // Floating-point sampleRate JSON payloads round cleanly to u32 without panicking/failing
        let float_meta_1: SummarizeAudioMeta =
            serde_json::from_str(r#"{"sampleRate":44100.25}"#).unwrap();
        assert_eq!(float_meta_1.sample_rate, 44100);
        let float_meta_2: LoadPcmSessionMeta =
            serde_json::from_str(r#"{"sampleRate":22049.8,"offset":0.5}"#).unwrap();
        assert_eq!(float_meta_2.sample_rate, 22050);
        assert!(serde_json::from_str::<SummarizeAudioMeta>(r#"{"sampleRate":-100}"#).is_err());
    }

    #[test]
    fn managed_plugin_dir_validates_id_and_roundtrips_files() {
        assert_eq!(
            validate_managed_plugin_id("tgrid.wordlist-recorder").unwrap(),
            "tgrid.wordlist-recorder"
        );
        for bad in ["", "../escape", "foo/bar", r"foo\bar", ".hidden", "a..b"] {
            assert!(
                validate_managed_plugin_id(bad).is_err(),
                "expected invalid plugin id: {bad}"
            );
        }

        let tmp = tempfile::tempdir().unwrap();
        let plugin_dir = tmp.path().join("plugins").join("tgrid.wordlist-recorder");
        let manifest_v1 = r#"{"id":"tgrid.wordlist-recorder","version":"2.0.0","main":"main.js","style":"style.css","iconFile":"icon.svg"}"#;
        let synced = sync_managed_plugin_dir_impl(
            &plugin_dir,
            manifest_v1,
            "export const v = 1;",
            Some(".a{color:red}"),
            Some("<svg></svg>"),
            true,
        )
        .unwrap();
        assert!(Path::new(&synced).exists());

        // overwrite=false must preserve local user edits on disk
        fs::write(plugin_dir.join("main.js"), "export const v = 2;").unwrap();
        sync_managed_plugin_dir_impl(
            &plugin_dir,
            manifest_v1,
            "export const v = 1;",
            Some(".a{color:red}"),
            Some("<svg></svg>"),
            false,
        )
        .unwrap();
        let loaded = read_managed_plugin_dir_impl(&plugin_dir).unwrap().unwrap();
        assert_eq!(loaded.source_code, "export const v = 2;");
        assert_eq!(loaded.css_text.as_deref(), Some(".a{color:red}"));
        assert_eq!(loaded.icon_svg.as_deref(), Some("<svg></svg>"));
    }

    #[test]
    fn multibyte_utf8_filenames_and_verbatim_paths_never_panic() {
        // Exact crash reproducer: "示例.textgrid" is 15 bytes (15 - 13 = 2 inside '示')
        assert_eq!(
            extract_stem_for_authorized_file(Path::new("示例.textgrid")).as_deref(),
            Some("示例")
        );
        assert_eq!(
            extract_valid_companion_stem("示例.textgrid").as_deref(),
            Some("示例")
        );
        assert_eq!(
            extract_stem_for_authorized_file(Path::new("普通话1.wav")).as_deref(),
            Some("普通话1")
        );
        assert_eq!(
            extract_valid_companion_stem("普通话1.wav").as_deref(),
            Some("普通话1")
        );
        assert_eq!(
            extract_stem_for_authorized_file(Path::new("🎙示例.TextGrid")).as_deref(),
            Some("🎙示例")
        );
        assert_eq!(
            extract_valid_companion_stem("示例.tgstyle.json").as_deref(),
            Some("示例")
        );
        assert_eq!(
            extract_valid_companion_stem("示例.TGSTYLE.JSON").as_deref(),
            Some("示例")
        );
        assert_eq!(extract_valid_companion_stem(".tgstyle.json"), None);
        assert_eq!(strip_windows_verbatim_str(r"\\?\示例\a.wav"), None);
        assert!(extract_raw_unc_share_key(r"\\?\示例\a.wav").is_err());
        assert_eq!(
            strip_windows_verbatim_str(r"\\?\unc\server\share\示例.textgrid").as_deref(),
            Some(r"\\server\share\示例.textgrid")
        );
    }

    #[test]
    fn backup_and_write_atomic_works_on_single_file_cjk_scope_without_overwriting_existing_bak() {
        let dir = std::env::temp_dir().join(format!(
            "tgrid_backup_atomic_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // Multibyte CJK filename (exact 15-byte boundary case!)
        let target = dir.join("示例.textgrid");
        let unauthorized_sibling = dir.join("其他机密.textgrid");
        std::fs::write(&target, b"ORIGINAL_V1_BYTES").unwrap();
        std::fs::write(&unauthorized_sibling, b"DO_NOT_TOUCH").unwrap();

        // Authorize ONLY the single file `示例.textgrid` (never the parent directory)
        path_scope().allow_trusted_file(&target).unwrap();

        // Unauthorized sibling MUST be rejected
        assert!(backup_and_write_local_file_atomic_impl(
            unauthorized_sibling.to_string_lossy().into_owned(),
            b"HACKED".to_vec()
        )
        .is_err());
        assert_eq!(std::fs::read(&unauthorized_sibling).unwrap(), b"DO_NOT_TOUCH");

        // 1st backup+write creates `示例.textgrid.bak` and atomically writes V2
        let bak1 = backup_and_write_local_file_atomic_impl(
            target.to_string_lossy().into_owned(),
            b"REPAIRED_V2_BYTES".to_vec(),
        )
        .unwrap();
        assert!(
            bak1.ends_with("示例.textgrid.bak"),
            "expected .bak sibling path, got: {bak1}"
        );
        assert_eq!(std::fs::read(&bak1).unwrap(), b"ORIGINAL_V1_BYTES");
        assert_eq!(std::fs::read(&target).unwrap(), b"REPAIRED_V2_BYTES");
        // Backup file should be readable via PathScope (companion authorized)
        assert_eq!(read_local_file_impl(bak1.clone()).unwrap(), b"ORIGINAL_V1_BYTES");

        // 2nd backup+write MUST NOT overwrite `示例.textgrid.bak`; creates timestamped `.YYYYMMDD-HHMMSS.bak`
        let bak2 = backup_and_write_local_file_atomic_impl(
            target.to_string_lossy().into_owned(),
            b"REPAIRED_V3_BYTES".to_vec(),
        )
        .unwrap();
        assert_ne!(bak2, bak1);
        assert!(
            bak2.contains("示例.textgrid.") && bak2.ends_with(".bak"),
            "expected timestamped backup path, got: {bak2}"
        );
        assert_eq!(std::fs::read(&bak1).unwrap(), b"ORIGINAL_V1_BYTES");
        assert_eq!(std::fs::read(&bak2).unwrap(), b"REPAIRED_V2_BYTES");
        assert_eq!(std::fs::read(&target).unwrap(), b"REPAIRED_V3_BYTES");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
