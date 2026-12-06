//! Zero-dependency OS native primitives for desktop size & speed optimization:
//! 1. Legacy CJK text decoding via Win32 `MultiByteToWideChar` (`kernel32.dll`, 0 KB table cost)
//!    replacing `encoding_rs` + `chardetng` (~300 KB `.text`/`.rdata`).
//! 2. Native external URL launch & file-manager reveal replacing `tauri-plugin-opener`.

use std::path::Path;

// =========================================================================
// 1. Legacy CJK Decoding (Win32 MultiByteToWideChar — 0 KB Binary Cost)
// =========================================================================

#[cfg(windows)]
mod win32_cjk {
    const CP_SHIFT_JIS: u32 = 932;
    const CP_GBK: u32 = 936;
    const CP_EUC_KR: u32 = 949;
    const CP_BIG5: u32 = 950;
    const CP_GB18030: u32 = 54936;
    const MB_ERR_INVALID_CHARS: u32 = 0x0000_0008;

    #[link(name = "kernel32")]
    extern "system" {
        fn MultiByteToWideChar(
            code_page: u32,
            dw_flags: u32,
            lp_multi_byte_str: *const u8,
            cb_multi_byte: i32,
            lp_wide_char_str: *mut u16,
            cch_wide_char: i32,
        ) -> i32;
    }

    pub fn decode_codepage(bytes: &[u8], code_page: u32, strict: bool) -> Option<String> {
        if bytes.is_empty() {
            return Some(String::new());
        }
        let len = i32::try_from(bytes.len()).ok()?;
        let flags = if strict { MB_ERR_INVALID_CHARS } else { 0 };
        // SAFETY: `bytes` is a valid slice of length `len`, and `lp_wide_char_str` is null for sizing.
        let wide_len = unsafe {
            MultiByteToWideChar(code_page, flags, bytes.as_ptr(), len, std::ptr::null_mut(), 0)
        };
        if wide_len <= 0 {
            return None;
        }
        let mut wide = vec![0u16; wide_len as usize];
        // SAFETY: `wide` has exact capacity `wide_len` allocated above.
        let written = unsafe {
            MultiByteToWideChar(
                code_page,
                flags,
                bytes.as_ptr(),
                len,
                wide.as_mut_ptr(),
                wide_len,
            )
        };
        if written <= 0 {
            return None;
        }
        wide.truncate(written as usize);
        Some(String::from_utf16_lossy(&wide))
    }

    pub fn decode_forced_cjk(bytes: &[u8], forced_encoding: &str) -> Option<(String, &'static str)> {
        let norm = forced_encoding.trim().to_ascii_lowercase();
        match norm.as_str() {
            "gb18030" | "gbk" | "gb2312" => {
                let s = decode_codepage(bytes, CP_GB18030, false)
                    .or_else(|| decode_codepage(bytes, CP_GBK, false))?;
                Some((s, "gb18030"))
            }
            "big5" => Some((decode_codepage(bytes, CP_BIG5, false)?, "big5")),
            "shift_jis" | "shift-jis" | "sjis" => {
                Some((decode_codepage(bytes, CP_SHIFT_JIS, false)?, "shift_jis"))
            }
            "euc-kr" | "euckr" => Some((decode_codepage(bytes, CP_EUC_KR, false)?, "euc-kr")),
            _ => None,
        }
    }

    fn is_cjk_or_kana_or_hangul(ch: char) -> bool {
        let c = ch as u32;
        matches!(
            c,
            0x3000..=0x303F // CJK symbols/punctuation
                | 0x3040..=0x30FF // Hiragana & Katakana
                | 0x3400..=0x4DBF // CJK Ext A
                | 0x4E00..=0x9FFF // CJK Unified Ideographs
                | 0xAC00..=0xD7AF // Hangul Syllables
                | 0xFF00..=0xFFEF // Fullwidth forms
        )
    }

    fn is_common_cjk_script_char(ch: char) -> bool {
        let c = ch as u32;
        matches!(
            c,
            0x3040..=0x30FF | 0x4E00..=0x9FFF | 0xAC00..=0xD7AF | 0x3001..=0x3011 | 0xFF01..=0xFF1F
        )
    }

    fn score_decoded_cjk(s: &str) -> (usize, usize, usize) {
        let mut non_ascii = 0usize;
        let mut cjk = 0usize;
        let mut weird = 0usize;
        for ch in s.chars() {
            if ch.is_ascii() {
                continue;
            }
            non_ascii += 1;
            if is_common_cjk_script_char(ch) {
                cjk += 1;
            } else if is_cjk_or_kana_or_hangul(ch) {
                // neutral CJK punctuation/ext
            } else if ch == '\u{FFFD}' || ch.is_control() || (ch as u32) >= 0xE000 {
                weird += 1;
            }
        }
        (cjk, non_ascii, weird)
    }

    /// Auto-detects legacy CJK encodings (GB18030 / Big5 / Shift-JIS / EUC-KR) for
    /// non-UTF-8, non-UTF-16, non-binary text files without false-triggering on Win-1252.
    pub fn autodetect_cjk(bytes: &[u8]) -> Option<(String, &'static str)> {
        // Quick scan: count high bytes and adjacent high-byte pairs (CJK multibyte signature).
        let mut high_bytes = 0usize;
        let mut multibyte_pairs = 0usize;
        let mut i = 0usize;
        while i < bytes.len() {
            if bytes[i] >= 0x81 {
                high_bytes += 1;
                if i + 1 < bytes.len() && bytes[i + 1] >= 0x40 && bytes[i + 1] != 0x7F {
                    multibyte_pairs += 1;
                    i += 2;
                    continue;
                }
            }
            i += 1;
        }
        if high_bytes == 0 || multibyte_pairs == 0 {
            return None;
        }

        // Probe strict Win32 decoding in priority order: GB18030 -> Shift-JIS -> Big5 -> EUC-KR.
        // Note: Shift-JIS has distinctive Hiragana/Katakana; EUC-KR has Hangul; GB18030/Big5 have Hanzi.
        let candidates: &[(u32, &'static str)] = &[
            (CP_GB18030, "gb18030"),
            (CP_SHIFT_JIS, "shift_jis"),
            (CP_BIG5, "big5"),
            (CP_EUC_KR, "euc-kr"),
        ];

        let mut best: Option<(i64, String, &'static str)> = None;
        for &(cp, label) in candidates {
            let decoded = match decode_codepage(bytes, cp, true) {
                Some(s) => s,
                None if cp == CP_GB18030 => match decode_codepage(bytes, CP_GBK, true) {
                    Some(s) => s,
                    None => continue,
                },
                None => continue,
            };
            let (cjk, non_ascii, weird) = score_decoded_cjk(&decoded);
            if non_ascii == 0 || weird > 0 {
                continue;
            }
            // Require genuine CJK/Kana/Hangul presence (>= 50% of non-ASCII chars)
            if cjk * 2 < non_ascii {
                continue;
            }
            // Bonus for Kana (strongly disambiguates Shift-JIS) or Hangul (EUC-KR)
            let script_bonus: i64 = match label {
                "shift_jis" => {
                    let kana = decoded
                        .chars()
                        .filter(|c| matches!(*c as u32, 0x3040..=0x30FF))
                        .count();
                    (kana as i64) * 4
                }
                "euc-kr" => {
                    let hangul = decoded
                        .chars()
                        .filter(|c| matches!(*c as u32, 0xAC00..=0xD7AF))
                        .count();
                    (hangul as i64) * 4
                }
                // Slight tie-breaker favoring GB18030 for Hanzi-only files (primary TGrid user base)
                "gb18030" => 2,
                _ => 0,
            };
            let score = (cjk as i64) * 3 - ((non_ascii - cjk) as i64) * 2 + script_bonus;
            if best.as_ref().map(|b| score > b.0).unwrap_or(true) {
                best = Some((score, decoded, label));
            }
        }

        best.map(|(_, s, label)| (s, label))
    }
}

/// If `bytes` requires desktop legacy CJK decoding (either via explicit `forced_encoding`
/// or auto-detection on non-UTF-8/non-UTF-16/non-binary input), transcodes it to UTF-8
/// using the OS native codepage converter (Win32 `MultiByteToWideChar`) and returns
/// `Some((utf8_bytes, detected_label))`. Returns `None` on fast paths (UTF-8, UTF-16, binary).
pub(crate) fn maybe_transcode_legacy_cjk(
    bytes: &[u8],
    forced_encoding: Option<&str>,
) -> Option<(Vec<u8>, &'static str)> {
    #[cfg(windows)]
    {
        if let Some(forced) = forced_encoding.map(str::trim).filter(|s| !s.is_empty()) {
            return win32_cjk::decode_forced_cjk(bytes, forced)
                .map(|(s, label)| (s.into_bytes(), label));
        }

        // Fast path: empty, UTF-8 BOM, UTF-16 BOM, Praat binary header, or valid UTF-8
        if bytes.is_empty()
            || bytes.starts_with(b"ooBinaryFile")
            || (bytes.len() >= 2 && matches!((bytes[0], bytes[1]), (0xFE, 0xFF) | (0xFF, 0xFE)))
            || std::str::from_utf8(bytes).is_ok()
        {
            return None;
        }

        // Heuristic: skip UTF-16 without BOM (high NUL byte ratio)
        let sample_len = bytes.len().min(512);
        let nul_count = bytes[..sample_len].iter().filter(|&&b| b == 0).count();
        if nul_count * 4 >= sample_len {
            return None;
        }

        win32_cjk::autodetect_cjk(bytes).map(|(s, label)| (s.into_bytes(), label))
    }

    #[cfg(not(windows))]
    {
        let _ = (bytes, forced_encoding);
        None
    }
}

// =========================================================================
// 2. Native External URL Open & File Manager Reveal (Replaces tauri-plugin-opener)
// =========================================================================

#[cfg(windows)]
mod win32_shell {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    const SW_SHOWNORMAL: i32 = 1;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut core::ffi::c_void,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
        fn ILCreateFromPathW(psz_path: *const u16) -> *mut core::ffi::c_void;
        fn SHOpenFolderAndSelectItems(
            pidl_folder: *const core::ffi::c_void,
            cidl: u32,
            apidl: *const *const core::ffi::c_void,
            dw_flags: u32,
        ) -> i32;
        fn ILFree(pidl: *mut core::ffi::c_void);
    }

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv_reserved: *mut core::ffi::c_void, dw_coinit: u32) -> i32;
        fn CoUninitialize();
    }

    fn to_wide_null(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    pub fn open_url(url: &str) -> Result<(), String> {
        let op = to_wide_null(OsStr::new("open"));
        let target = to_wide_null(OsStr::new(url));
        // SAFETY: `op` and `target` are NUL-terminated UTF-16 buffers valid for the call duration.
        let rc = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if rc <= 32 {
            Err(format!("ShellExecuteW 失败 (code {rc})"))
        } else {
            Ok(())
        }
    }

    pub fn reveal_item(path: &Path) -> Result<(), String> {
        let wide = to_wide_null(path.as_os_str());
        // SAFETY: Standard Shell32 COM sequence to open Explorer and highlight the exact item,
        // safe for paths containing `&`, `%`, `;`, `^`, `,`, spaces, or CJK characters.
        unsafe {
            let hr_init = CoInitializeEx(std::ptr::null_mut(), 0x2); // COINIT_APARTMENTTHREADED
            let did_init = hr_init == 0 || hr_init == 1; // S_OK or S_FALSE
            let pidl = ILCreateFromPathW(wide.as_ptr());
            let result = if !pidl.is_null() {
                let hr = SHOpenFolderAndSelectItems(pidl, 0, std::ptr::null(), 0);
                ILFree(pidl);
                if hr >= 0 {
                    Ok(())
                } else {
                    Err(format!("SHOpenFolderAndSelectItems 失败 (0x{:08X})", hr as u32))
                }
            } else {
                Err("无法为目标路径创建 Shell PIDL".to_string())
            };
            if did_init {
                CoUninitialize();
            }
            if result.is_ok() {
                return Ok(());
            }
        }

        // Fallback to explorer.exe /select,"<path>"
        use std::os::windows::process::CommandExt;
        let path_str = path.to_string_lossy();
        let arg = format!("/select,\"{path_str}\"");
        std::process::Command::new("explorer.exe")
            .raw_arg(arg)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法启动资源管理器: {e}"))
    }
}

pub(crate) fn open_external_url_native(url: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        win32_shell::open_url(url)
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开外部浏览器: {e}"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开外部浏览器: {e}"))
    }
}

pub(crate) fn reveal_item_in_dir_native(path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        win32_shell::reveal_item(path)
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开 Finder: {e}"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let target = if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        };
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开文件管理器: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn win32_cjk_decodes_gb18030_big5_sjis_euckr_and_skips_utf8_and_win1252() {
        // UTF-8 must be fast-path skipped (returns None)
        assert!(maybe_transcode_legacy_cjk("普通话测试".as_bytes(), None).is_none());

        // GB18030 bytes for "语音标注" (D3 EF D2 F4 B1 EA D7 A2)
        let gb_bytes = b"text = \"\xD3\xEF\xD2\xF4\xB1\xEA\xD7\xA2\"";
        let (utf8, enc) = maybe_transcode_legacy_cjk(gb_bytes, None).expect("detect gb18030");
        assert_eq!(enc, "gb18030");
        assert_eq!(String::from_utf8(utf8).unwrap(), "text = \"语音标注\"");

        // Forced Big5 bytes for "繁體" (C1 63 C5 E9)
        let big5_bytes = b"\xC1\x63\xC5\xE9";
        let (utf8_b5, enc_b5) =
            maybe_transcode_legacy_cjk(big5_bytes, Some("big5")).expect("forced big5");
        assert_eq!(enc_b5, "big5");
        assert_eq!(String::from_utf8(utf8_b5).unwrap(), "繁體");

        // Shift-JIS bytes for "あいう" (82 A0 82 A2 82 A4)
        let sjis_bytes = b"mark = \"\x82\xA0\x82\xA2\x82\xA4\"";
        let (utf8_sj, enc_sj) = maybe_transcode_legacy_cjk(sjis_bytes, None).expect("detect sjis");
        assert_eq!(enc_sj, "shift_jis");
        assert_eq!(String::from_utf8(utf8_sj).unwrap(), "mark = \"あいう\"");

        // EUC-KR bytes for "한글" (C7 D1 B1 DB)
        let euckr_bytes = b"mark = \"\xC7\xD1\xB1\xDB\"";
        let (utf8_kr, enc_kr) =
            maybe_transcode_legacy_cjk(euckr_bytes, None).expect("detect euckr");
        assert_eq!(enc_kr, "euc-kr");
        assert_eq!(String::from_utf8(utf8_kr).unwrap(), "mark = \"한글\"");

        // Pure Western Win-1252 accented text ("café résumé") must NOT mis-trigger CJK detection
        let win1252 = b"caf\xE9 r\xE9sum\xE9 \xFCber";
        assert!(maybe_transcode_legacy_cjk(win1252, None).is_none());
    }
}
