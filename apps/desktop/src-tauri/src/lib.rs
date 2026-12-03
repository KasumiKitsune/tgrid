use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock, RwLock};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use tg_core::acoustic_split::{AcousticSplitInput, AcousticSplitOutput, AcousticSplitParams};
use tg_core::model::{
    CollectionFormat, CollectionItem, ContourBox, ContourPath, EngineInfo, IpaCandidate,
    IpaConvertResult, IpaSymbolInfo, LinearSeg, ParsedDocument, PraatMatch, SliceOptions, TextGrid,
    TextGridFormat, TierDiagnostics, YunlongStepResult, ZipEntryInput,
};
use tg_core::nn::{
    AcousticSnapPeak, AcousticSnapResult, ActiveModelsInfo, ModelProfileMeta, SegFinetuneConfig,
    SegFinetuneSession, VadFinetuneConfig, VadFinetuneSession, VadParams, VadSegment,
};
use tg_dsp::{AudioAnalysisSummary, AudioSummary};

// =========================================================================
// Raw Binary IPC Framing Helpers (Zero-JSON Binary Transfer)
// =========================================================================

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
    let mut out = Vec::with_capacity(bytes.len() / 4);
    for chunk in bytes.chunks_exact(4) {
        out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok(out)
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
// Thread-Safe PathScope Guard (Least-Privilege Local File Access Control)
// =========================================================================

const MAX_SCOPED_ENTRIES: usize = 256;
const SCOPE_PERSIST_FILENAME: &str = "authorized-scope.json";

#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedPathScope {
    #[serde(default)]
    allowed_dirs: Vec<String>,
    #[serde(default)]
    allowed_files: Vec<String>,
}

#[derive(Debug, Default)]
struct PathScopeInner {
    allowed_dirs: Vec<PathBuf>,
    allowed_files: Vec<PathBuf>,
    scope_file: Option<PathBuf>,
    home_dir: Option<PathBuf>,
}

struct PathScope {
    inner: RwLock<PathScopeInner>,
}

static PATH_SCOPE: OnceLock<PathScope> = OnceLock::new();

fn path_scope() -> &'static PathScope {
    PATH_SCOPE.get_or_init(|| PathScope {
        inner: RwLock::new(PathScopeInner::default()),
    })
}

fn strip_windows_verbatim(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(s) = path.to_str() {
            if let Some(rest) = s.strip_prefix(r"\\?\") {
                if !rest.to_ascii_uppercase().starts_with("UNC\\") {
                    return PathBuf::from(rest);
                }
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

fn validate_raw_path_hygiene(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("路径不能为空".to_string());
    }
    if trimmed.chars().any(|c| c == '\0' || c.is_control()) {
        return Err("路径包含非法控制字符".to_string());
    }
    if trimmed.starts_with("\\\\") || trimmed.starts_with("//") {
        return Err("出于安全限制，不允许访问网络共享 (UNC) 路径".to_string());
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
                    Prefix::Disk(_) | Prefix::VerbatimDisk(_) => {}
                    _ => {
                        return Err("不支持的路径前缀（禁止 UNC 或设备路径）".to_string());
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
    #[cfg(windows)]
    {
        use std::path::Prefix;
        if let Some(Component::Prefix(prefix)) = canonical.components().next() {
            return !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_));
        }
        false
    }
    #[cfg(not(windows))]
    {
        let _ = canonical;
        false
    }
}

fn is_sensitive_system_path(canonical: &Path, scope_file: Option<&Path>) -> bool {
    let key = normalize_scope_key(canonical);

    if let Some(sf) = scope_file {
        if key == normalize_scope_key(sf) {
            return true;
        }
    }

    // Reject sensitive credential directories/files on every OS
    for comp in key.components() {
        if let Component::Normal(seg) = comp {
            let s = seg.to_string_lossy();
            let lower = s.to_ascii_lowercase();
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
        }
    }

    #[cfg(windows)]
    {
        let key_str = key.to_string_lossy();
        let sys_root = std::env::var_os("SystemRoot")
            .or_else(|| std::env::var_os("WINDIR"))
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        let denied_prefixes = [
            normalize_scope_key(&sys_root),
            normalize_scope_key(Path::new(r"C:\Program Files")),
            normalize_scope_key(Path::new(r"C:\Program Files (x86)")),
            normalize_scope_key(Path::new(r"C:\ProgramData")),
            normalize_scope_key(Path::new(r"C:\System Volume Information")),
            normalize_scope_key(Path::new(r"C:\$Recycle.Bin")),
        ];
        if denied_prefixes.iter().any(|d| key.starts_with(d)) {
            return true;
        }
        if key_str.contains(r"\appdata\local\google\chrome\user data")
            || key_str.contains(r"\appdata\local\microsoft\edge\user data")
            || key_str.contains(r"\appdata\roaming\mozilla\firefox\profiles")
        {
            return true;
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

fn push_bounded_unique(list: &mut Vec<PathBuf>, item: PathBuf) -> bool {
    let key = normalize_scope_key(&item);
    if let Some(idx) = list.iter().position(|p| normalize_scope_key(p) == key) {
        if idx + 1 == list.len() {
            return false;
        }
        let existing = list.remove(idx);
        list.push(existing);
        return false;
    }
    list.push(item);
    if list.len() > MAX_SCOPED_ENTRIES {
        let excess = list.len() - MAX_SCOPED_ENTRIES;
        list.drain(0..excess);
    }
    true
}

impl PathScope {
    fn initialize(&self, app_data_dir: Option<PathBuf>, home_dir: Option<PathBuf>) {
        let canonical_home = home_dir.and_then(|h| std::fs::canonicalize(&h).ok().or(Some(h)));
        let scope_file = app_data_dir.map(|dir| {
            let _ = std::fs::create_dir_all(&dir);
            let canonical_dir = std::fs::canonicalize(&dir).unwrap_or(dir);
            canonical_dir.join(SCOPE_PERSIST_FILENAME)
        });

        let mut loaded_dirs = Vec::new();
        let mut loaded_files = Vec::new();

        if let Some(sf) = &scope_file {
            if let Ok(raw) = std::fs::read(sf) {
                if let Ok(persisted) = serde_json::from_slice::<PersistedPathScope>(&raw) {
                    for d in persisted.allowed_dirs {
                        if validate_raw_path_hygiene(&d).is_ok() {
                            if let Ok(c) = std::fs::canonicalize(&d) {
                                if c.is_dir()
                                    && !is_canonical_prefix_unsafe(&c)
                                    && !is_sensitive_system_path(&c, Some(sf))
                                    && !is_too_broad_dir(&c, canonical_home.as_deref())
                                {
                                    push_bounded_unique(&mut loaded_dirs, c);
                                }
                            }
                        }
                    }
                    for f in persisted.allowed_files {
                        if validate_raw_path_hygiene(&f).is_ok() {
                            if let Ok(c) = std::fs::canonicalize(&f) {
                                if c.is_file()
                                    && !is_canonical_prefix_unsafe(&c)
                                    && !is_sensitive_system_path(&c, Some(sf))
                                {
                                    push_bounded_unique(&mut loaded_files, c);
                                }
                            }
                        }
                    }
                }
            }
        }

        if let Ok(mut guard) = self.inner.write() {
            guard.home_dir = canonical_home;
            guard.scope_file = scope_file;
            for d in loaded_dirs {
                push_bounded_unique(&mut guard.allowed_dirs, d);
            }
            for f in loaded_files {
                push_bounded_unique(&mut guard.allowed_files, f);
            }
        }
    }

    fn persist_snapshot(inner: &PathScopeInner) {
        let Some(sf) = inner.scope_file.as_ref() else {
            return;
        };
        let payload = PersistedPathScope {
            allowed_dirs: inner
                .allowed_dirs
                .iter()
                .map(|p| strip_windows_verbatim(p).to_string_lossy().into_owned())
                .collect(),
            allowed_files: inner
                .allowed_files
                .iter()
                .map(|p| strip_windows_verbatim(p).to_string_lossy().into_owned())
                .collect(),
        };
        let Ok(bytes) = serde_json::to_vec_pretty(&payload) else {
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

    fn is_canonical_allowed_locked(inner: &PathScopeInner, canonical: &Path) -> bool {
        if is_canonical_prefix_unsafe(canonical)
            || is_sensitive_system_path(canonical, inner.scope_file.as_deref())
        {
            return false;
        }
        let key = normalize_scope_key(canonical);
        if inner
            .allowed_files
            .iter()
            .any(|f| normalize_scope_key(f) == key)
        {
            return true;
        }
        inner
            .allowed_dirs
            .iter()
            .any(|d| key.starts_with(normalize_scope_key(d)))
    }

    fn allow_trusted_dir(&self, dir: &Path) -> Result<PathBuf, String> {
        let canonical = std::fs::canonicalize(dir)
            .map_err(|e| format!("无法解析目录路径 {}: {e}", dir.display()))?;
        if !canonical.is_dir() {
            return Err(format!("目标不是有效目录: {}", dir.display()));
        }
        if is_canonical_prefix_unsafe(&canonical) {
            return Err("出于安全限制，不允许授权网络共享或设备目录".to_string());
        }
        let mut guard = self
            .inner
            .write()
            .map_err(|_| "path scope lock poisoned".to_string())?;
        if is_sensitive_system_path(&canonical, guard.scope_file.as_deref()) {
            return Err("出于安全限制，不允许授权敏感系统目录".to_string());
        }
        if is_too_broad_dir(&canonical, guard.home_dir.as_deref()) {
            return Err("出于安全限制，不允许授权根目录或用户主目录根路径".to_string());
        }
        if push_bounded_unique(&mut guard.allowed_dirs, canonical.clone()) {
            Self::persist_snapshot(&guard);
        }
        Ok(canonical)
    }

    fn allow_trusted_file(&self, file: &Path) -> Result<PathBuf, String> {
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
            return Err("出于安全限制，不允许授权网络共享或设备路径".to_string());
        }
        let mut guard = self
            .inner
            .write()
            .map_err(|_| "path scope lock poisoned".to_string())?;
        if is_sensitive_system_path(&resolved, guard.scope_file.as_deref()) {
            return Err("出于安全限制，不允许授权敏感系统文件".to_string());
        }
        let mut changed = push_bounded_unique(&mut guard.allowed_files, resolved.clone());
        if let Some(parent) = resolved.parent() {
            if parent.is_dir()
                && !is_canonical_prefix_unsafe(parent)
                && !is_sensitive_system_path(parent, guard.scope_file.as_deref())
                && !is_too_broad_dir(parent, guard.home_dir.as_deref())
                && push_bounded_unique(&mut guard.allowed_dirs, parent.to_path_buf())
            {
                changed = true;
            }
        }
        if changed {
            Self::persist_snapshot(&guard);
        }
        Ok(resolved)
    }

    fn allow_trusted_entry(&self, path: &Path) {
        if path.is_dir() {
            let _ = self.allow_trusted_dir(path);
        } else {
            let _ = self.allow_trusted_file(path);
        }
    }

    fn allow_companion_in_same_dir(&self, companion: &Path) {
        if is_canonical_prefix_unsafe(companion) {
            return;
        }
        if let Ok(mut guard) = self.inner.write() {
            if is_sensitive_system_path(companion, guard.scope_file.as_deref()) {
                return;
            }
            if push_bounded_unique(&mut guard.allowed_files, companion.to_path_buf()) {
                Self::persist_snapshot(&guard);
            }
        }
    }

    fn resolve_existing_file(&self, raw: &str) -> Result<PathBuf, String> {
        let clean = validate_raw_path_hygiene(raw)?;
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
        let clean = validate_raw_path_hygiene(raw)?;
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
        let clean = validate_raw_path_hygiene(raw)?;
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
        let clean = validate_raw_path_hygiene(raw)?;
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
        let clean = validate_raw_path_hygiene(raw)?;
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
        // authorized directory return Ok(None) while unauthorized targets return Err.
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
    sample_rate: u32,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoadPcmSessionMeta {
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
struct AlignSplitMeta {
    params: AcousticSplitParams,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct DetectVadMeta {
    sample_rate: u32,
    #[serde(default)]
    params: Option<VadParams>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtractVadPcmMeta {
    sample_rate: u32,
    origin_sec: f64,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtractSnapPeaksMeta {
    sample_rate: u32,
    samples_origin_sec: f64,
    xmin: f64,
    xmax: f64,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapBoundaryMeta {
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
    sample_rate: u32,
    phone_bounds_sec: Vec<f64>,
    syl_bounds_sec: Vec<f64>,
    speech_spans_json: String,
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
        tg_core::parse_praat_bytes(&bytes, &filename).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("parse worker panicked: {e}"))?
}

#[tauri::command]
async fn parse_textgrid_bytes(request: tauri::ipc::Request<'_>) -> Result<TextGrid, String> {
    let bytes = extract_raw_body(&request)?.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        tg_core::parse_textgrid_bytes(&bytes).map_err(|e| e.to_string())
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
fn slice_textgrid(tg: TextGrid, opts: SliceOptions) -> TextGrid {
    tg_core::slice_textgrid(&tg, &opts)
}

#[tauri::command]
fn scan_diagnostics(tg: TextGrid) -> Vec<TierDiagnostics> {
    tg_core::scan_diagnostics(&tg)
}

#[tauri::command]
async fn build_zip_store(
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let (meta, payload) = unpack_binary_frame::<BuildZipMeta>(&request)?;
    let mut entries = Vec::with_capacity(meta.entries.len());
    let mut offset = 0usize;
    for entry_meta in meta.entries {
        let end = offset
            .checked_add(entry_meta.len)
            .filter(|&e| e <= payload.len())
            .ok_or_else(|| "ZIP entry payload length out of bounds".to_string())?;
        entries.push(ZipEntryInput {
            name: entry_meta.name,
            data: payload[offset..end].to_vec(),
        });
        offset = end;
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || tg_core::try_build_zip_store(&entries))
        .await
        .map_err(|e| format!("zip worker panicked: {e}"))?
        .map_err(|e| e.to_string())?;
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
    let samples = decode_le_f32_slice(payload)?;
    let sample_rate = meta.sample_rate;
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::summarize_pcm_f32(&samples, sample_rate).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("audio summary worker panicked: {e}"))?
}

#[tauri::command]
async fn load_pcm_session(
    request: tauri::ipc::Request<'_>,
) -> Result<AudioAnalysisSummary, String> {
    let (meta, payload) = unpack_binary_frame::<LoadPcmSessionMeta>(&request)?;
    let samples = decode_le_f32_slice(payload)?;
    let sample_rate = meta.sample_rate;
    let offset = meta.offset;
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::load_pcm_session(samples, sample_rate, offset).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("PCM session worker panicked: {e}"))?
}

#[tauri::command]
async fn load_wav_session(
    request: tauri::ipc::Request<'_>,
) -> Result<AudioAnalysisSummary, String> {
    let (meta, payload) = unpack_binary_frame::<LoadWavSessionMeta>(&request)?;
    let bytes = payload.to_vec();
    let offset = meta.offset;
    tauri::async_runtime::spawn_blocking(move || {
        tg_dsp::load_wav_session(&bytes, offset).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("WAV session worker panicked: {e}"))?
}

#[tauri::command]
async fn load_wav_file_session(path: String, offset: f64) -> Result<AudioAnalysisSummary, String> {
    let canonical = path_scope().resolve_existing_file(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&canonical)
            .map_err(|e| format!("无法读取音频文件 {}: {e}", canonical.display()))?;
        tg_dsp::load_wav_session(&bytes, offset).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("WAV file session worker panicked: {e}"))?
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
        let out = tg_dsp::session_render_spectrogram_rgba(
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
        .map_err(|e| e.to_string())?;
        let mut packed = Vec::with_capacity(8 + out.rgba.len());
        packed.extend_from_slice(&out.width.to_be_bytes());
        packed.extend_from_slice(&out.height.to_be_bytes());
        packed.extend_from_slice(&out.rgba);
        Ok::<Vec<u8>, String>(packed)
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
    let samples = decode_le_f32_slice(payload)?;
    let params = meta.params;
    tauri::async_runtime::spawn_blocking(move || {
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
            tg_core::nn::align_split_boundaries_active(&input)
        } else {
            tg_core::align_split_boundaries(&input)
        }
    })
    .await
    .map_err(|e| format!("align split worker panicked: {e}"))
}

#[tauri::command]
async fn detect_speech_segments_nn(
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<VadSegment>, String> {
    let (meta, payload) = unpack_binary_frame::<DetectVadMeta>(&request)?;
    let samples = decode_le_f32_slice(payload)?;
    let sample_rate = meta.sample_rate;
    let params = meta.params.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        tg_core::nn::detect_speech_segments_active(&samples, sample_rate, &params)
    })
    .await
    .map_err(|e| format!("VAD worker panicked: {e}"))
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
        let track = tg_core::nn::hybrid::extract_vad_posteriors_nn_window_with_profile(
            &win.samples,
            win.sample_rate,
            win.pad_origin_sec,
            win.start_sec,
            win.end_sec,
            Some(win.global_profile),
        );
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
    let samples = decode_le_f32_slice(payload)?;
    let sample_rate = meta.sample_rate;
    let origin_sec = meta.origin_sec;
    let packed = tauri::async_runtime::spawn_blocking(move || {
        let track =
            tg_core::nn::hybrid::extract_vad_posteriors_nn(&samples, sample_rate, origin_sec);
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
    let samples = decode_le_f32_slice(payload)?;
    tauri::async_runtime::spawn_blocking(move || {
        tg_core::nn::extract_acoustic_snap_peaks(
            &samples,
            meta.sample_rate,
            meta.samples_origin_sec,
            meta.xmin,
            meta.xmax,
        )
    })
    .await
    .map_err(|e| format!("snap peaks worker panicked: {e}"))
}

#[tauri::command]
async fn snap_acoustic_boundary(
    request: tauri::ipc::Request<'_>,
) -> Result<AcousticSnapResult, String> {
    let (meta, payload) = unpack_binary_frame::<SnapBoundaryMeta>(&request)?;
    let samples = decode_le_f32_slice(payload)?;
    tauri::async_runtime::spawn_blocking(move || {
        tg_core::nn::snap_boundary_to_acoustic_edge(
            &samples,
            meta.sample_rate,
            meta.samples_origin_sec,
            meta.target_time_sec,
            meta.window_sec,
        )
    })
    .await
    .map_err(|e| format!("snap boundary worker panicked: {e}"))
}

// =========================================================================
// Runtime ModelRegistry Hot-Swap & On-Device Incremental Fine-Tuning
// =========================================================================

enum FinetuneSessionSlot {
    Seg(SegFinetuneSession),
    Vad(VadFinetuneSession),
}

static FINETUNE_SESSIONS: OnceLock<Mutex<HashMap<u32, FinetuneSessionSlot>>> = OnceLock::new();
static NEXT_FINETUNE_SESSION_ID: AtomicU32 = AtomicU32::new(1);

fn finetune_sessions() -> &'static Mutex<HashMap<u32, FinetuneSessionSlot>> {
    FINETUNE_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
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

fn to_bridge_prepare_summary(s: tg_core::nn::PrepareSummary) -> BridgePrepareSummary {
    BridgePrepareSummary {
        total_samples: s.total_samples,
        train_samples: s.train_samples,
        val_samples: s.val_samples,
        total_frames: s.train_frames + s.val_frames,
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
fn finetune_create_session(kind: String, config_json: String) -> Result<u32, String> {
    let slot = match kind.as_str() {
        "seg" => {
            let cfg: SegFinetuneConfig = if config_json.trim().is_empty() {
                SegFinetuneConfig::default()
            } else {
                serde_json::from_str(&config_json).map_err(|e| e.to_string())?
            };
            FinetuneSessionSlot::Seg(SegFinetuneSession::from_builtin(cfg)?)
        }
        "vad" => {
            let cfg: VadFinetuneConfig = if config_json.trim().is_empty() {
                VadFinetuneConfig::default()
            } else {
                serde_json::from_str(&config_json).map_err(|e| e.to_string())?
            };
            FinetuneSessionSlot::Vad(VadFinetuneSession::from_builtin(cfg)?)
        }
        other => return Err(format!("Unknown finetune kind: {other}")),
    };

    let mut guard = finetune_sessions()
        .lock()
        .map_err(|_| "finetune session lock poisoned".to_string())?;
    let mut id = NEXT_FINETUNE_SESSION_ID.fetch_add(1, Ordering::Relaxed);
    while id == 0 || guard.contains_key(&id) {
        id = NEXT_FINETUNE_SESSION_ID.fetch_add(1, Ordering::Relaxed);
    }
    guard.insert(id, slot);
    Ok(id)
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

    let mut guard = finetune_sessions()
        .lock()
        .map_err(|_| "finetune session lock poisoned".to_string())?;
    let slot = guard
        .get_mut(&session_id)
        .ok_or_else(|| format!("Finetune session not found: {session_id}"))?;

    let stats = match slot {
        FinetuneSessionSlot::Seg(sess) => {
            sess.add_sample(pcm, sample_rate, phone_bounds_sec, syl_bounds_sec, &speech_spans)?
        }
        FinetuneSessionSlot::Vad(sess) => sess.add_sample(pcm, sample_rate, &speech_spans)?,
    };

    Ok(to_bridge_sample_stats(stats, pcm.len(), sample_rate))
}

#[tauri::command]
async fn finetune_add_sample_pcm(
    request: tauri::ipc::Request<'_>,
) -> Result<BridgeSampleStats, String> {
    let (meta, payload) = unpack_binary_frame::<FinetuneAddSamplePcmMeta>(&request)?;
    let pcm = decode_le_f32_slice(payload)?;
    tauri::async_runtime::spawn_blocking(move || {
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
async fn finetune_add_sample_wav_file(
    session_id: u32,
    wav_path: String,
    phone_bounds_sec: Vec<f64>,
    syl_bounds_sec: Vec<f64>,
    speech_spans_json: String,
) -> Result<BridgeSampleStats, String> {
    let canonical = path_scope().resolve_existing_file(&wav_path)?;
    tauri::async_runtime::spawn_blocking(move || {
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
        let mut guard = finetune_sessions()
            .lock()
            .map_err(|_| "finetune session lock poisoned".to_string())?;
        let slot = guard
            .get_mut(&session_id)
            .ok_or_else(|| format!("Finetune session not found: {session_id}"))?;

        let summary = match slot {
            FinetuneSessionSlot::Seg(sess) => sess.prepare()?,
            FinetuneSessionSlot::Vad(sess) => sess.prepare()?,
        };
        Ok(to_bridge_prepare_summary(summary))
    })
    .await
    .map_err(|e| format!("finetune worker panicked: {e}"))?
}

#[tauri::command]
async fn finetune_step_epoch(session_id: u32) -> Result<BridgeEpochMetrics, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = finetune_sessions()
            .lock()
            .map_err(|_| "finetune session lock poisoned".to_string())?;
        let slot = guard
            .get_mut(&session_id)
            .ok_or_else(|| format!("Finetune session not found: {session_id}"))?;

        let metrics = match slot {
            FinetuneSessionSlot::Seg(sess) => sess.step_epoch()?,
            FinetuneSessionSlot::Vad(sess) => sess.step_epoch()?,
        };
        Ok(to_bridge_epoch_metrics(metrics))
    })
    .await
    .map_err(|e| format!("finetune worker panicked: {e}"))?
}

#[tauri::command]
async fn finetune_finish_session(
    session_id: u32,
    model_tag: String,
) -> Result<tauri::ipc::Response, String> {
    let packed = tauri::async_runtime::spawn_blocking(move || {
        let guard = finetune_sessions()
            .lock()
            .map_err(|_| "finetune session lock poisoned".to_string())?;
        let slot = guard
            .get(&session_id)
            .ok_or_else(|| format!("Finetune session not found: {session_id}"))?;

        let out = match slot {
            FinetuneSessionSlot::Seg(sess) => sess.finish(&model_tag)?,
            FinetuneSessionSlot::Vad(sess) => sess.finish(&model_tag)?,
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
    if validate_raw_path_hygiene(&raw).is_err() {
        return builder;
    }
    let dp: PathBuf = PathBuf::from(&raw).components().collect();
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

fn probe_wav_duration_from_header(path: &Path, file_size: u64) -> Option<f64> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).ok()?;
    let mut buf = [0u8; 4096];
    let mut read_len = 0usize;
    while read_len < buf.len() {
        match file.read(&mut buf[read_len..]) {
            Ok(0) => break,
            Ok(n) => read_len += n,
            Err(_) => return None,
        }
    }
    if read_len < 44 || &buf[0..4] != b"RIFF" || &buf[8..12] != b"WAVE" {
        return None;
    }

    let mut pos = 12usize;
    let mut eff_byte_rate: Option<f64> = None;
    let mut data_bytes: Option<f64> = None;

    while pos + 8 <= read_len {
        let chunk_id = &buf[pos..pos + 4];
        let chunk_size = u32::from_le_bytes([
            buf[pos + 4],
            buf[pos + 5],
            buf[pos + 6],
            buf[pos + 7],
        ]);
        pos += 8;

        if chunk_id == b"fmt " {
            if pos + 16 > read_len {
                break;
            }
            let num_channels = u16::from_le_bytes([buf[pos + 2], buf[pos + 3]]);
            let sample_rate = u32::from_le_bytes([
                buf[pos + 4],
                buf[pos + 5],
                buf[pos + 6],
                buf[pos + 7],
            ]);
            let byte_rate = u32::from_le_bytes([
                buf[pos + 8],
                buf[pos + 9],
                buf[pos + 10],
                buf[pos + 11],
            ]);
            let bits_per_sample = u16::from_le_bytes([buf[pos + 14], buf[pos + 15]]);

            if byte_rate > 0 {
                eff_byte_rate = Some(byte_rate as f64);
            } else if sample_rate > 0 && num_channels > 0 && bits_per_sample >= 8 {
                eff_byte_rate = Some(
                    (sample_rate as f64)
                        * (num_channels as f64)
                        * ((bits_per_sample / 8) as f64),
                );
            }
        } else if chunk_id == b"data" {
            let size = if chunk_size > 0 && chunk_size != u32::MAX {
                chunk_size as f64
            } else {
                file_size.saturating_sub(pos as u64) as f64
            };
            data_bytes = Some(size);
            if eff_byte_rate.is_some() {
                break;
            }
        }

        let step = (chunk_size as usize).saturating_add((chunk_size as usize) & 1);
        pos = match pos.checked_add(step) {
            Some(next) if next <= read_len => next,
            _ => break,
        };
    }

    let rate = eff_byte_rate?;
    let bytes = data_bytes?;
    if rate > 0.0 && bytes > 0.0 {
        let dur = bytes / rate;
        if dur.is_finite() && dur > 0.0 {
            return Some(dur);
        }
    }
    None
}

fn scan_corpus_dir_impl(dir: String) -> Result<CorpusDirScanResult, String> {
    let root = path_scope().resolve_existing_dir(&dir)?;
    let display_root = strip_windows_verbatim(&root);

    let entries = std::fs::read_dir(&root)
        .map_err(|e| format!("无法读取目录 {}: {e}", display_root.display()))?;

    let mut audio_files: Vec<CorpusScannedAudioFile> = Vec::new();
    let mut text_grid_files: Vec<CorpusScannedFileEntry> = Vec::new();
    let mut word_list_files: Vec<String> = Vec::new();
    let mut has_project_file = false;
    let mut project_file_rel_path = ".tgrid-project.json".to_string();

    for entry in entries.flatten() {
        let ep = entry.path();
        let Ok(canonical_ep) = std::fs::canonicalize(&ep) else {
            continue;
        };
        if !canonical_ep.starts_with(&root) {
            continue;
        }
        let meta = match std::fs::metadata(&canonical_ep) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if !meta.is_file() {
            continue;
        }
        let file_name = entry.file_name().to_string_lossy().into_owned();
        if file_name.eq_ignore_ascii_case(".tgrid-project.json") {
            has_project_file = true;
            project_file_rel_path = file_name;
            continue;
        }
        if file_name.starts_with('.') {
            continue;
        }

        let size_bytes = meta.len();
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let ext = ep
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let stem = ep
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        if stem.is_empty() {
            continue;
        }

        if ext == "wav" {
            let duration = probe_wav_duration_from_header(&canonical_ep, size_bytes);
            audio_files.push(CorpusScannedAudioFile {
                rel_path: file_name,
                stem,
                duration,
                size_bytes,
                modified_ms,
            });
        } else if matches!(
            ext.as_str(),
            "mp3" | "flac" | "ogg" | "m4a" | "aac" | "opus"
        ) {
            audio_files.push(CorpusScannedAudioFile {
                rel_path: file_name,
                stem,
                duration: None,
                size_bytes,
                modified_ms,
            });
        } else if ext == "textgrid" {
            text_grid_files.push(CorpusScannedFileEntry {
                rel_path: file_name,
                stem,
                size_bytes,
                modified_ms,
            });
        } else if matches!(ext.as_str(), "csv" | "tsv" | "xlsx") {
            word_list_files.push(file_name);
        }
    }

    audio_files.sort_by(|a, b| a.rel_path.to_lowercase().cmp(&b.rel_path.to_lowercase()));
    text_grid_files.sort_by(|a, b| a.rel_path.to_lowercase().cmp(&b.rel_path.to_lowercase()));
    word_list_files.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));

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
        let resolved = path_scope().resolve_optional_for_read(&trimmed)?;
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
fn inspect_dropped_paths(paths: Vec<String>) -> Result<Vec<DroppedPathInfo>, String> {
    inspect_dropped_paths_impl(paths)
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
fn stat_local_file(path: String) -> Result<LocalFileStat, String> {
    stat_local_file_impl(path)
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
        match read_local_file_if_exists_impl(path)? {
            Some(bytes) => {
                let mut out = Vec::with_capacity(1 + bytes.len());
                out.push(1u8);
                out.extend_from_slice(&bytes);
                Ok::<Vec<u8>, String>(out)
            }
            None => Ok(vec![0u8]),
        }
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

fn write_local_file_atomic_impl(path: String, bytes: Vec<u8>) -> Result<(), String> {
    use std::io::Write;
    use std::time::Duration;

    static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

    let target = path_scope().resolve_for_write(&path)?;
    let parent = target
        .parent()
        .ok_or_else(|| format!("写入目标缺少父目录: {path}"))?;
    let fname = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "file".to_string());
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".{fname}.tmp.{}.{}", std::process::id(), seq));

    {
        let mut file = std::fs::File::create(&tmp_path)
            .map_err(|e| format!("无法创建临时文件 {}: {e}", tmp_path.display()))?;
        if let Err(e) = file.write_all(&bytes).and_then(|_| file.flush()) {
            drop(file);
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("无法写入临时文件 {path}: {e}"));
        }
        let _ = file.sync_data();
    }

    let retry_delays = [15u64, 40, 90];
    let mut last_err: Option<std::io::Error> = None;
    for attempt in 0..=retry_delays.len() {
        match std::fs::rename(&tmp_path, &target) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                if attempt < retry_delays.len() {
                    std::thread::sleep(Duration::from_millis(retry_delays[attempt]));
                }
            }
        }
    }

    let _ = std::fs::remove_file(&tmp_path);
    Err(format!(
        "无法保存文件 {path}: {}",
        last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "未知错误".to_string())
    ))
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
    let stem = target.file_stem()?.to_string_lossy().to_lowercase();
    let entries = std::fs::read_dir(parent).ok()?;
    for entry in entries.flatten() {
        let ep = entry.path();
        let Ok(canonical_ep) = std::fs::canonicalize(&ep) else {
            continue;
        };
        if !canonical_ep.is_file() {
            continue;
        }
        // Reject symlinks escaping the TextGrid's directory
        if canonical_ep.parent() != Some(parent) {
            continue;
        }
        let ext_matches = canonical_ep
            .extension()
            .map(|ext| ext.to_string_lossy().eq_ignore_ascii_case("wav"))
            .unwrap_or(false);
        if !ext_matches {
            continue;
        }
        let stem_matches = canonical_ep
            .file_stem()
            .map(|s| s.to_string_lossy().to_lowercase() == stem)
            .unwrap_or(false);
        if stem_matches {
            path_scope().allow_companion_in_same_dir(&canonical_ep);
            return Some(
                strip_windows_verbatim(&canonical_ep)
                    .to_string_lossy()
                    .into_owned(),
            );
        }
    }
    None
}

#[tauri::command]
fn find_companion_audio(tg_path: String) -> Option<String> {
    find_companion_audio_impl(tg_path)
}

fn validate_reveal_path(raw: &str) -> Result<(PathBuf, String), String> {
    let canonical = path_scope().resolve_existing_entry(raw)?;
    let clean_buf = strip_windows_verbatim(&canonical);
    let clean_str = clean_buf
        .to_str()
        .ok_or_else(|| "路径包含无法处理的非 UTF-8 字符".to_string())?;
    if clean_str.is_empty() || clean_str.starts_with("\\\\") || clean_str.starts_with("//") {
        return Err("不允许在文件管理器中打开 UNC 或空路径".to_string());
    }
    if clean_str.chars().any(|c| {
        c.is_control()
            || matches!(
                c,
                '"' | '&' | '|' | '<' | '>' | '^' | ';' | '`' | '%' | '\n' | '\r'
            )
    }) {
        return Err("路径包含不安全字符，已拒绝打开文件管理器".to_string());
    }
    Ok((canonical, clean_str.to_string()))
}

#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    let (canonical, clean_str) = validate_reveal_path(&path)?;
    #[cfg(target_os = "windows")]
    {
        let explorer_exe = std::env::var_os("SystemRoot")
            .map(|root| PathBuf::from(root).join("explorer.exe"))
            .filter(|p| p.is_file())
            .unwrap_or_else(|| PathBuf::from("explorer.exe"));
        let mut cmd = std::process::Command::new(explorer_exe);
        if canonical.is_file() {
            cmd.arg("/select,").arg(&clean_str);
        } else {
            cmd.arg(&clean_str);
        }
        cmd.spawn()
            .map_err(|e| format!("无法打开文件夹: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let _ = clean_str;
        std::process::Command::new("open")
            .arg("-R")
            .arg(&canonical)
            .spawn()
            .map_err(|e| format!("无法打开访达: {e}"))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = clean_str;
        let dir = if canonical.is_dir() {
            canonical.as_path()
        } else {
            canonical.parent().unwrap_or_else(|| Path::new("."))
        };
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("无法打开文件夹: {e}"))?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("当前系统不支持定位文件夹".to_string())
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
fn open_external_url(url: String) -> Result<(), String> {
    let clean = validate_external_url(&url)?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", clean])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("无法打开外部浏览器: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(clean)
            .spawn()
            .map_err(|e| format!("无法打开外部浏览器: {e}"))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(clean)
            .spawn()
            .map_err(|e| format!("无法打开外部浏览器: {e}"))?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("当前系统不支持打开外部链接".to_string())
}

fn authorize_launch_file_arg() -> Option<String> {
    let arg = std::env::args().nth(1)?;
    if arg.starts_with('-') {
        return None;
    }
    if validate_raw_path_hygiene(&arg).is_err() {
        return None;
    }
    let p = Path::new(&arg);
    if !p.is_file() {
        return None;
    }
    let resolved = path_scope().allow_trusted_file(p).ok()?;
    Some(
        strip_windows_verbatim(&resolved)
            .to_string_lossy()
            .into_owned(),
    )
}

#[tauri::command]
fn get_launch_file_arg() -> Option<String> {
    authorize_launch_file_arg()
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

#[cfg(target_os = "windows")]
mod native_clipboard {
    use std::ffi::c_void;
    use std::ptr;
    use std::thread;
    use std::time::Duration;

    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(hwnd_new_owner: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn IsClipboardFormatAvailable(format: u32) -> i32;
        fn GetClipboardData(format: u32) -> *mut c_void;
        fn SetClipboardData(format: u32, mem: *mut c_void) -> *mut c_void;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalSize(mem: *mut c_void) -> usize;
        fn GlobalLock(mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(mem: *mut c_void) -> i32;
        fn GlobalFree(mem: *mut c_void) -> *mut c_void;
    }

    struct ClipboardGuard;

    impl ClipboardGuard {
        fn open() -> Result<Self, String> {
            for _ in 0..8 {
                // SAFETY: NULL associates the open clipboard with the current task.
                if unsafe { OpenClipboard(ptr::null_mut()) } != 0 {
                    return Ok(Self);
                }
                thread::sleep(Duration::from_millis(5));
            }
            Err("剪贴板正被其他程序占用，请稍后重试".to_string())
        }
    }

    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            // SAFETY: Only constructed after a successful OpenClipboard call.
            unsafe {
                CloseClipboard();
            }
        }
    }

    struct GlobalLockGuard(*mut c_void);

    impl Drop for GlobalLockGuard {
        fn drop(&mut self) {
            // SAFETY: Constructed only after a successful GlobalLock call.
            unsafe {
                GlobalUnlock(self.0);
            }
        }
    }

    pub fn read_text() -> Result<String, String> {
        let _guard = ClipboardGuard::open()?;
        // SAFETY: Clipboard is open via ClipboardGuard; reads are strictly bounded by GlobalSize.
        unsafe {
            if IsClipboardFormatAvailable(CF_UNICODETEXT) == 0 {
                return Ok(String::new());
            }
            let handle = GetClipboardData(CF_UNICODETEXT);
            if handle.is_null() {
                return Ok(String::new());
            }
            let byte_len = GlobalSize(handle);
            let max_u16 = byte_len / std::mem::size_of::<u16>();
            if max_u16 == 0 {
                return Ok(String::new());
            }
            let ptr_u16 = GlobalLock(handle) as *const u16;
            if ptr_u16.is_null() {
                return Err("无法锁定剪贴板数据".to_string());
            }
            let _lock_guard = GlobalLockGuard(handle);
            let mut len = 0usize;
            while len < max_u16 && *ptr_u16.add(len) != 0 {
                len += 1;
            }
            let slice = std::slice::from_raw_parts(ptr_u16, len);
            let text = String::from_utf16_lossy(slice);
            Ok(super::normalize_clipboard_newlines(&text))
        }
    }

    pub fn write_text(text: &str) -> Result<(), String> {
        let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
        let byte_len = wide.len() * std::mem::size_of::<u16>();

        let _guard = ClipboardGuard::open()?;
        // SAFETY: Clipboard is open via ClipboardGuard; ownership of hmem transfers to Windows on SetClipboardData success.
        unsafe {
            if EmptyClipboard() == 0 {
                return Err("清空剪贴板失败".to_string());
            }
            let hmem = GlobalAlloc(GMEM_MOVEABLE, byte_len);
            if hmem.is_null() {
                return Err("分配剪贴板内存失败".to_string());
            }
            let dst = GlobalLock(hmem) as *mut u16;
            if dst.is_null() {
                GlobalFree(hmem);
                return Err("锁定剪贴板内存失败".to_string());
            }
            ptr::copy_nonoverlapping(wide.as_ptr(), dst, wide.len());
            GlobalUnlock(hmem);

            if SetClipboardData(CF_UNICODETEXT, hmem).is_null() {
                GlobalFree(hmem);
                return Err("写入剪贴板失败".to_string());
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod native_clipboard {
    use std::io::Write;
    use std::process::{Command, Stdio};

    pub fn read_text() -> Result<String, String> {
        let out = Command::new("pbpaste")
            .env("LANG", "en_US.UTF-8")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map_err(|e| format!("读取剪贴板失败: {e}"))?;
        if !out.status.success() {
            return Err("读取剪贴板失败".to_string());
        }
        Ok(super::normalize_clipboard_newlines(
            &String::from_utf8_lossy(&out.stdout),
        ))
    }

    pub fn write_text(text: &str) -> Result<(), String> {
        let mut child = Command::new("pbcopy")
            .env("LANG", "en_US.UTF-8")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("写入剪贴板失败: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(text.as_bytes())
                .map_err(|e| format!("写入剪贴板失败: {e}"))?;
            drop(stdin);
        }
        let status = child.wait().map_err(|e| format!("写入剪贴板失败: {e}"))?;
        if !status.success() {
            return Err("写入剪贴板失败".to_string());
        }
        Ok(())
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
mod native_clipboard {
    use std::io::Write;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    pub fn read_text() -> Result<String, String> {
        for (cmd, args) in [
            ("wl-paste", vec!["--no-newline"]),
            ("xclip", vec!["-selection", "clipboard", "-o"]),
            ("xsel", vec!["--clipboard", "--output"]),
        ] {
            if let Ok(out) = Command::new(cmd)
                .args(&args)
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output()
            {
                if out.status.success() {
                    return Ok(super::normalize_clipboard_newlines(
                        &String::from_utf8_lossy(&out.stdout),
                    ));
                }
            }
        }
        Err("读取剪贴板失败".to_string())
    }

    pub fn write_text(text: &str) -> Result<(), String> {
        for (cmd, args) in [
            ("wl-copy", vec![]),
            ("xclip", vec!["-selection", "clipboard", "-i"]),
            ("xsel", vec!["--clipboard", "--input"]),
        ] {
            // Redirect stdout and stderr to /dev/null so daemonized clipboard holders
            // (notably `xclip -i` and `wl-copy`) do not inherit open pipes and hang.
            if let Ok(mut child) = Command::new(cmd)
                .args(&args)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                let wrote_ok = if let Some(mut stdin) = child.stdin.take() {
                    let res = stdin.write_all(text.as_bytes()).and_then(|_| stdin.flush());
                    drop(stdin);
                    res.is_ok()
                } else {
                    false
                };
                if !wrote_ok {
                    let _ = child.kill();
                    let _ = child.wait();
                    continue;
                }

                // Bounded wait so an un-daemonized helper can never deadlock the IPC worker.
                let deadline = Instant::now() + Duration::from_secs(2);
                loop {
                    match child.try_wait() {
                        Ok(Some(status)) => {
                            if status.success() {
                                return Ok(());
                            }
                            break;
                        }
                        Ok(None) => {
                            if Instant::now() >= deadline {
                                // Tool stayed alive serving clipboard ownership after reading EOF.
                                return Ok(());
                            }
                            std::thread::sleep(Duration::from_millis(15));
                        }
                        Err(_) => break,
                    }
                }
            }
        }
        Err("写入剪贴板失败".to_string())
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
    // Windows frameless window (decorations: false + visible: false) can fail to
    // initialize non-client drag/hit-test bounds until the first WM_SIZE/WM_NCCALCSIZE.
    // A 1-physical-pixel nudge and immediate restore forces the OS to recalculate bounds.
    #[cfg(target_os = "windows")]
    {
        if !window.is_maximized().unwrap_or(false) {
            if let Ok(size) = window.inner_size() {
                if size.width > 10 && size.height > 10 {
                    let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(
                        size.width + 1,
                        size.height,
                    )));
                    let _ = window.set_size(tauri::Size::Physical(size));
                }
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir().ok();
            let home_dir = app.path().home_dir().ok();
            path_scope().initialize(app_data_dir, home_dir);
            let _ = authorize_launch_file_arg();
            Ok(())
        })
        .on_window_event(|_window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                for p in paths {
                    path_scope().allow_trusted_entry(p);
                }
            }
        })
        .on_webview_event(|_webview, event| {
            if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                for p in paths {
                    path_scope().allow_trusted_entry(p);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            engine_info,
            parse_praat_bytes,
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
            load_pcm_session,
            load_wav_session,
            load_wav_file_session,
            remove_audio_session,
            clear_audio_session,
            render_spectrogram_rgba_packed,
            compute_band_contours,
            compute_waveform_path,
            find_zero_crossing,
            align_split_boundaries,
            detect_speech_segments_nn,
            extract_vad_posteriors_chunk,
            extract_vad_posteriors_pcm,
            extract_acoustic_snap_peaks,
            snap_acoustic_boundary,
            set_active_seg_model_bytes,
            set_active_vad_model_bytes,
            reset_builtin_model,
            inspect_tgnn_bytes,
            get_active_models_info,
            finetune_create_session,
            finetune_add_sample_pcm,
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
            find_companion_audio,
            reveal_in_explorer,
            open_external_url,
            get_launch_file_arg,
            read_clipboard_text,
            write_clipboard_text,
            reveal_main_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running T·Grid - TextGrid Editor");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_case_insensitive_companion_wav() {
        let dir = std::env::temp_dir().join(format!(
            "tgrid_companion_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        path_scope().allow_trusted_dir(&dir).unwrap();

        let tg_file = dir.join("Sample_01.TextGrid");
        let wav_file = dir.join("sample_01.WAV");
        std::fs::write(&tg_file, b"tg").unwrap();
        std::fs::write(&wav_file, b"wav").unwrap();

        let found = find_companion_audio(tg_file.to_string_lossy().into_owned());
        assert!(found.is_some());
        assert!(found.unwrap().to_lowercase().ends_with("sample_01.wav"));

        let _ = std::fs::remove_dir_all(&dir);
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

        let inspected = inspect_dropped_paths_impl(vec![
            dir.to_string_lossy().into_owned(),
            target.to_string_lossy().into_owned(),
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
    fn path_scope_blocks_traversal_unc_and_unauthorized_paths() {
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
        let allowed_file = allowed_dir.join("ok.TextGrid");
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

        // Traversal, UNC, NUL, and shell metacharacters must be rejected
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

        // Authorized file succeeds for read, write, and reveal validation
        assert_eq!(
            read_local_file_impl(allowed_file.to_string_lossy().into_owned()).unwrap(),
            b"ok".to_vec()
        );
        let (_, reveal_str) = validate_reveal_path(&allowed_file.to_string_lossy()).unwrap();
        assert!(!reveal_str.starts_with(r"\\?\"));

        let _ = std::fs::remove_dir_all(&allowed_dir);
        let _ = std::fs::remove_dir_all(&outside_dir);
    }

    #[test]
    fn binary_ipc_frame_roundtrips_unicode_meta_and_f32_pcm() {
        #[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct DemoMeta {
            filename: String,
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
    }
}
