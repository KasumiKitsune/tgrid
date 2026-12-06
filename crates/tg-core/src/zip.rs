use crate::model::ZipEntryInput;
use crate::CoreError;
use std::collections::HashSet;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, ZipArchive, ZipWriter};

/// Maximum number of entries accepted by `read_zip_store`.
pub const MAX_ZIP_ENTRIES: usize = 4_096;

/// Maximum cumulative uncompressed payload size accepted by `read_zip_store` (256 MiB).
pub const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES: usize = 256 * 1024 * 1024;

/// Standard IEEE 802.3 CRC-32.
pub fn crc32(bytes: &[u8]) -> u32 {
    crc32fast::hash(bytes)
}

/// Validate and normalize a ZIP entry path to prevent Zip Slip, `./C:/...` drive bypass, and NTFS ADS.
///
/// Rejects empty paths, NUL bytes, leading `/` or `\`, and—after stripping `.` segments—rejects
/// `..`, Windows drive prefixes (`C:...`), and any segment containing `:` on EVERY path segment.
/// Normalizes `\` separators to `/`.
pub fn sanitize_zip_entry_name(name: &str) -> Result<String, CoreError> {
    if name.is_empty() {
        return Err(CoreError::InvalidArgument(
            "ZIP entry name must not be empty".to_string(),
        ));
    }
    if name.contains('\0') {
        return Err(CoreError::InvalidArgument(
            "ZIP entry name must not contain NUL bytes".to_string(),
        ));
    }
    if name.starts_with('/') || name.starts_with('\\') {
        return Err(CoreError::InvalidArgument(format!(
            "ZIP entry name must be relative, got absolute path: {name}"
        )));
    }
    let bytes = name.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(CoreError::InvalidArgument(format!(
            "ZIP entry name must not contain a Windows drive prefix: {name}"
        )));
    }

    let trailing_slash = name.ends_with('/') || name.ends_with('\\');
    let normalized_raw = name.replace('\\', "/");
    let mut segments = Vec::new();
    for seg in normalized_raw.split('/') {
        if seg == ".." {
            return Err(CoreError::InvalidArgument(format!(
                "ZIP entry name must not contain '..' path traversal: {name}"
            )));
        }
        if seg.is_empty() || seg == "." {
            continue;
        }
        let seg_bytes = seg.as_bytes();
        if seg_bytes.len() >= 2 && seg_bytes[0].is_ascii_alphabetic() && seg_bytes[1] == b':' {
            return Err(CoreError::InvalidArgument(format!(
                "ZIP entry segment must not contain a Windows drive prefix: {name}"
            )));
        }
        if seg.contains(':') {
            return Err(CoreError::InvalidArgument(format!(
                "ZIP entry segment must not contain ':' (drive or NTFS ADS): {name}"
            )));
        }
        segments.push(seg);
    }

    if segments.is_empty() {
        return Err(CoreError::InvalidArgument(format!(
            "ZIP entry name resolves to an empty path: {name}"
        )));
    }

    let mut out = segments.join("/");
    if trailing_slash {
        out.push('/');
    }
    Ok(out)
}

fn compression_for_entry(safe_name: &str) -> CompressionMethod {
    let ext = safe_name
        .rsplit('/')
        .next()
        .and_then(|base| base.rsplit_once('.'))
        .map(|(_, ext)| ext.to_ascii_lowercase());
    match ext.as_deref() {
        Some("png" | "jpg" | "jpeg" | "flac" | "mp3" | "ogg" | "m4a" | "zip" | "wasm") => {
            CompressionMethod::Stored
        }
        _ => CompressionMethod::Deflated,
    }
}

fn register_unique_entry_name(
    seen_names: &mut HashSet<String>,
    safe_name: &str,
    as_parse_error: bool,
) -> Result<(), CoreError> {
    let mk_err = |msg: String| {
        if as_parse_error {
            CoreError::Parse(msg)
        } else {
            CoreError::InvalidArgument(msg)
        }
    };
    if !seen_names.insert(safe_name.to_string()) {
        return Err(mk_err(format!(
            "Duplicate ZIP entry name after normalization: '{safe_name}'"
        )));
    }
    let canon_trimmed = safe_name.trim_end_matches('/');
    if (canon_trimmed != safe_name && seen_names.contains(canon_trimmed))
        || (canon_trimmed == safe_name && seen_names.contains(&format!("{safe_name}/")))
    {
        return Err(mk_err(format!(
            "Conflicting file/directory ZIP entry name after normalization: '{safe_name}'"
        )));
    }
    Ok(())
}

/// Fallible pure-Rust PKWARE ZIP archive builder taking borrowed `(name, data)` slices
/// to avoid cloning entry payload buffers across FFI/WASM boundaries.
pub fn try_build_zip_store_slices<'a>(entries: &[(&'a str, &'a [u8])]) -> Result<Vec<u8>, CoreError> {
    let _count = u16::try_from(entries.len()).map_err(|_| {
        CoreError::InvalidArgument(format!(
            "ZIP entry count {} exceeds 16-bit limit {}",
            entries.len(),
            u16::MAX
        ))
    })?;

    // Fixed deterministic DOS timestamp (2025-01-01 00:00:00) for reproducible archive output
    let fixed_time = DateTime::from_date_and_time(2025, 1, 1, 0, 0, 0).unwrap_or_default();
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let mut seen_names: HashSet<String> = HashSet::with_capacity(entries.len());

    for &(name, data) in entries {
        let safe_name = sanitize_zip_entry_name(name)?;
        register_unique_entry_name(&mut seen_names, &safe_name, false)?;

        let _name_len = u16::try_from(safe_name.len()).map_err(|_| {
            CoreError::InvalidArgument(format!(
                "ZIP entry name '{}' byte length {} exceeds u16::MAX",
                name,
                safe_name.len()
            ))
        })?;
        let _data_len = u32::try_from(data.len()).map_err(|_| {
            CoreError::InvalidArgument(format!(
                "ZIP entry '{}' size {} exceeds u32::MAX",
                name,
                data.len()
            ))
        })?;

        let base_opts = SimpleFileOptions::default().last_modified_time(fixed_time);
        if safe_name.ends_with('/') && data.is_empty() {
            writer
                .add_directory(&safe_name, base_opts)
                .map_err(|e| CoreError::Serialize(format!("ZIP add_directory failed: {e}")))?;
        } else {
            let opts = match compression_for_entry(&safe_name) {
                CompressionMethod::Deflated => base_opts
                    .compression_method(CompressionMethod::Deflated)
                    .compression_level(Some(6)),
                _ => base_opts
                    .compression_method(CompressionMethod::Stored)
                    .compression_level(None),
            };
            writer
                .start_file(&safe_name, opts)
                .map_err(|e| CoreError::Serialize(format!("ZIP start_file failed: {e}")))?;
            writer
                .write_all(data)
                .map_err(|e| CoreError::Serialize(format!("ZIP write failed: {e}")))?;
        }
    }

    let cursor = writer
        .finish()
        .map_err(|e| CoreError::Serialize(format!("ZIP finish failed: {e}")))?;
    Ok(cursor.into_inner())
}

/// Fallible pure-Rust PKWARE ZIP archive builder (DEFLATE level 6 for compressible files,
/// STORE for already-compressed media/archive formats, UTF-8 EFS flag 0x0800 for non-ASCII names).
///
/// Validates all entry paths against Zip Slip traversal, rejects duplicate normalized entry names,
/// and uses checked integer conversions so oversized archives or names fail explicitly.
pub fn try_build_zip_store(entries: &[ZipEntryInput]) -> Result<Vec<u8>, CoreError> {
    let slices: Vec<(&str, &[u8])> = entries
        .iter()
        .map(|ent| (ent.name.as_str(), ent.data.as_slice()))
        .collect();
    try_build_zip_store_slices(&slices)
}

/// Pure-Rust PKWARE ZIP archive builder.
///
/// Backwards-compatible infallible wrapper around [`try_build_zip_store`].
/// Panics if an entry name is unsafe (Zip Slip), duplicated, or exceeds ZIP32 limits.
pub fn build_zip_store(entries: &[ZipEntryInput]) -> Vec<u8> {
    try_build_zip_store(entries).unwrap_or_else(|err| panic!("build_zip_store failed: {err}"))
}

fn read_zip_with_limits(
    bytes: &[u8],
    max_entries: usize,
    max_total_bytes: usize,
) -> Result<Vec<ZipEntryInput>, CoreError> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| CoreError::Parse(format!("Invalid ZIP archive: {e}")))?;

    if archive.len() > max_entries {
        return Err(CoreError::Parse(format!(
            "ZIP entry count {} exceeds maximum allowed ({max_entries})",
            archive.len()
        )));
    }

    let mut entries = Vec::with_capacity(archive.len());
    let mut seen_names: HashSet<String> = HashSet::with_capacity(archive.len());
    let mut total_uncompressed: usize = 0;

    for i in 0..archive.len() {
        let file = archive
            .by_index(i)
            .map_err(|e| CoreError::Parse(format!("ZIP entry #{i} open failed: {e}")))?;
        let safe_name = sanitize_zip_entry_name(file.name())?;
        register_unique_entry_name(&mut seen_names, &safe_name, true)?;

        let remaining = max_total_bytes - total_uncompressed;
        if file.size() > remaining as u64 {
            return Err(CoreError::Parse(format!(
                "ZIP cumulative uncompressed size exceeds maximum allowed ({max_total_bytes} bytes)"
            )));
        }

        let expected_crc = file.crc32();
        let cap_hint = (file.size() as usize).min(remaining).min(1024 * 1024);
        let mut data = Vec::with_capacity(cap_hint);
        file.take((remaining as u64).saturating_add(1))
            .read_to_end(&mut data)
            .map_err(|e| {
                let msg = e.to_string();
                if msg.contains("Invalid checksum") {
                    CoreError::Parse(format!("ZIP CRC-32 mismatch for '{safe_name}': {msg}"))
                } else {
                    CoreError::Parse(format!("ZIP read error for '{safe_name}': {e}"))
                }
            })?;

        if data.len() > remaining {
            return Err(CoreError::Parse(format!(
                "ZIP cumulative uncompressed size exceeds maximum allowed ({max_total_bytes} bytes)"
            )));
        }

        let actual_crc = crc32(&data);
        if actual_crc != expected_crc {
            return Err(CoreError::Parse(format!(
                "ZIP CRC-32 mismatch for '{safe_name}': expected 0x{expected_crc:08x}, got 0x{actual_crc:08x}"
            )));
        }

        total_uncompressed += data.len();
        entries.push(ZipEntryInput {
            name: safe_name,
            data,
        });
    }

    Ok(entries)
}

/// Safe reader for STORE and DEFLATE PKWARE ZIP archives.
///
/// Enforces Zip Slip path sanitization, entry count cap (`MAX_ZIP_ENTRIES`), streaming Zip Bomb
/// protection (`MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES` via `Read::take`), and CRC-32 verification.
pub fn read_zip_store(bytes: &[u8]) -> Result<Vec<ZipEntryInput>, CoreError> {
    read_zip_with_limits(bytes, MAX_ZIP_ENTRIES, MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_rejects_zip_slip_drive_bypass_ads_and_unsafe_paths() {
        let bad_paths = [
            "",
            ".",
            "./",
            "./.",
            "..",
            "../secret.txt",
            "a/../../secret.txt",
            "a\\..\\..\\secret.txt",
            "/etc/passwd",
            "\\Windows\\System32\\cmd.exe",
            "\\\\server\\share\\file.txt",
            "C:\\Users\\evil.txt",
            "C:evil.txt",
            "d:/data.txt",
            "./C:/Windows/win.ini",
            ".\\D:\\secret.txt",
            "sub/C:/evil.txt",
            "sub/e:evil.txt",
            "safe/file.txt:Zone.Identifier",
            ":leading_colon.txt",
            "foo\0bar.txt",
        ];
        for path in bad_paths {
            assert!(
                sanitize_zip_entry_name(path).is_err(),
                "expected '{path}' to be rejected"
            );
        }
    }

    #[test]
    fn sanitize_normalizes_valid_relative_paths() {
        assert_eq!(
            sanitize_zip_entry_name("assets\\band_0.png").unwrap(),
            "assets/band_0.png"
        );
        assert_eq!(
            sanitize_zip_entry_name("./图谱//score.svg").unwrap(),
            "图谱/score.svg"
        );
        assert_eq!(sanitize_zip_entry_name("dir\\sub\\").unwrap(), "dir/sub/");
    }

    #[test]
    fn try_build_rejects_duplicate_normalized_entries() {
        let dup_entries = vec![
            ZipEntryInput {
                name: "./assets/score.svg".to_string(),
                data: b"v1".to_vec(),
            },
            ZipEntryInput {
                name: "assets\\score.svg".to_string(),
                data: b"v2".to_vec(),
            },
        ];
        let err = try_build_zip_store(&dup_entries).unwrap_err();
        assert!(err.to_string().contains("Duplicate"));

        let file_dir_conflict = vec![
            ZipEntryInput {
                name: "bundle".to_string(),
                data: b"file".to_vec(),
            },
            ZipEntryInput {
                name: "bundle/".to_string(),
                data: Vec::new(),
            },
        ];
        assert!(try_build_zip_store(&file_dir_conflict).is_err());
    }

    #[test]
    fn try_build_and_read_zip_round_trip_store_and_deflate() {
        let svg_payload = "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"
            .repeat(20)
            .into_bytes();
        let png_payload = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        let entries = vec![
            ZipEntryInput {
                name: "图谱\\score.svg".to_string(),
                data: svg_payload.clone(),
            },
            ZipEntryInput {
                name: "assets/band_0.png".to_string(),
                data: png_payload.clone(),
            },
            ZipEntryInput {
                name: "dir\\sub\\".to_string(),
                data: Vec::new(),
            },
        ];
        let bytes = try_build_zip_store(&entries).expect("valid entries should build");

        // Verify .svg uses DEFLATE and .png / directory use STORE
        {
            let mut ar = ZipArchive::new(Cursor::new(&bytes)).unwrap();
            assert_eq!(ar.by_index(0).unwrap().compression(), CompressionMethod::Deflated);
            assert_eq!(ar.by_index(1).unwrap().compression(), CompressionMethod::Stored);
            assert_eq!(ar.by_index(2).unwrap().compression(), CompressionMethod::Stored);
        }

        let decoded = read_zip_store(&bytes).expect("valid zip should read");
        assert_eq!(decoded.len(), 3);
        assert_eq!(decoded[0].name, "图谱/score.svg");
        assert_eq!(decoded[0].data, svg_payload);
        assert_eq!(decoded[1].name, "assets/band_0.png");
        assert_eq!(decoded[1].data, png_payload);
        assert_eq!(decoded[2].name, "dir/sub/");
        assert!(decoded[2].data.is_empty());

        // Also verify reading a pure STORE archive
        let mut store_writer = ZipWriter::new(Cursor::new(Vec::new()));
        let store_opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        store_writer.start_file("plain.txt", store_opts).unwrap();
        store_writer.write_all(b"hello store").unwrap();
        let store_bytes = store_writer.finish().unwrap().into_inner();
        let decoded_store = read_zip_store(&store_bytes).unwrap();
        assert_eq!(decoded_store.len(), 1);
        assert_eq!(decoded_store[0].data, b"hello store");
    }

    #[test]
    fn try_build_rejects_oversized_filename_and_entry_count() {
        let long_name = "a".repeat((u16::MAX as usize) + 1);
        let err = try_build_zip_store(&[ZipEntryInput {
            name: long_name,
            data: Vec::new(),
        }])
        .unwrap_err();
        assert!(err.to_string().contains("u16::MAX"));

        let too_many: Vec<ZipEntryInput> = (0..=(u16::MAX as usize))
            .map(|i| ZipEntryInput {
                name: format!("f_{i}"),
                data: Vec::new(),
            })
            .collect();
        let err = try_build_zip_store(&too_many).unwrap_err();
        assert!(err.to_string().contains("16-bit limit"));
    }

    #[test]
    fn read_zip_store_rejects_crafted_traversal_entry() {
        let mut archive = try_build_zip_store(&[ZipEntryInput {
            name: "safe/file.txt".to_string(),
            data: b"hello".to_vec(),
        }])
        .unwrap();

        let needle = b"safe/file.txt";
        let payload = b"../../evil.tx";
        assert_eq!(needle.len(), payload.len());
        let mut patched = 0usize;
        for i in 0..=archive.len() - needle.len() {
            if &archive[i..i + needle.len()] == needle {
                archive[i..i + needle.len()].copy_from_slice(payload);
                patched += 1;
            }
        }
        assert_eq!(patched, 2);
        assert!(read_zip_store(&archive).is_err());
    }

    #[test]
    fn read_zip_store_rejects_zip_bomb_and_entry_count_limit() {
        // 1. Entry count > MAX_ZIP_ENTRIES rejected
        let many_entries: Vec<ZipEntryInput> = (0..=MAX_ZIP_ENTRIES)
            .map(|i| ZipEntryInput {
                name: format!("e_{i}.png"),
                data: Vec::new(),
            })
            .collect();
        let many_zip = try_build_zip_store(&many_entries).unwrap();
        let count_err = read_zip_store(&many_zip).unwrap_err();
        assert!(
            count_err.to_string().contains("entry count"),
            "expected entry count limit error, got: {count_err}"
        );

        // 2. Cumulative uncompressed cap > 256 MiB in header rejected immediately before allocation
        let mut bomb = try_build_zip_store(&[ZipEntryInput {
            name: "big.png".to_string(),
            data: b"tiny".to_vec(),
        }])
        .unwrap();
        let b_eocd = bomb.len() - 22;
        let b_cd =
            u32::from_le_bytes(bomb[b_eocd + 16..b_eocd + 20].try_into().unwrap()) as usize;
        let huge_sz = (MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES as u32) + 1024;
        bomb[b_cd + 20..b_cd + 24].copy_from_slice(&huge_sz.to_le_bytes());
        bomb[b_cd + 24..b_cd + 28].copy_from_slice(&huge_sz.to_le_bytes());
        let bomb_err = read_zip_store(&bomb).unwrap_err();
        assert!(
            bomb_err.to_string().contains("exceeds maximum"),
            "expected cumulative size cap error, got: {bomb_err}"
        );

        // 3. Streaming Read::take bomb check catches DEFLATE payload expanding past budget
        //    even when header uncompressed_size lies (claims 4 bytes while stream emits 4096 bytes)
        let mut deflate_bomb = try_build_zip_store(&[ZipEntryInput {
            name: "bomb.txt".to_string(),
            data: vec![0u8; 4096],
        }])
        .unwrap();
        let d_eocd = deflate_bomb.len() - 22;
        let d_cd =
            u32::from_le_bytes(deflate_bomb[d_eocd + 16..d_eocd + 20].try_into().unwrap()) as usize;
        deflate_bomb[d_cd + 24..d_cd + 28].copy_from_slice(&4u32.to_le_bytes());
        let stream_err = read_zip_with_limits(&deflate_bomb, MAX_ZIP_ENTRIES, 1024).unwrap_err();
        assert!(
            stream_err.to_string().contains("exceeds maximum"),
            "expected streaming take() bomb rejection, got: {stream_err}"
        );
    }

    #[test]
    fn read_zip_store_rejects_crc_mismatch() {
        let mut archive = try_build_zip_store(&[ZipEntryInput {
            name: "file.png".to_string(),
            data: b"hello".to_vec(),
        }])
        .unwrap();
        let pos = archive
            .windows(5)
            .position(|w| w == b"hello")
            .expect("payload present in stored archive");
        archive[pos] ^= 0xFF;
        let err = read_zip_store(&archive).unwrap_err();
        assert!(
            err.to_string().contains("CRC-32 mismatch"),
            "expected CRC-32 mismatch error, got: {err}"
        );
    }
}
