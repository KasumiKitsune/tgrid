use crate::model::ZipEntryInput;
use crate::CoreError;
use std::sync::OnceLock;

fn crc32_table() -> &'static [u32; 256] {
    static TABLE: OnceLock<[u32; 256]> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut t = [0u32; 256];
        for (i, slot) in t.iter_mut().enumerate() {
            let mut c = i as u32;
            for _ in 0..8 {
                c = if (c & 1) != 0 {
                    0xEDB8_8320 ^ (c >> 1)
                } else {
                    c >> 1
                };
            }
            *slot = c;
        }
        t
    })
}

/// Standard IEEE 802.3 CRC-32.
pub fn crc32(bytes: &[u8]) -> u32 {
    let table = crc32_table();
    let mut c = 0xFFFF_FFFFu32;
    for &b in bytes {
        c = table[((c ^ (b as u32)) & 0xFF) as usize] ^ (c >> 8);
    }
    c ^ 0xFFFF_FFFF
}

/// Validate and normalize a ZIP entry path to prevent Zip Slip / path traversal.
///
/// Rejects empty paths, NUL bytes, leading `/` or `\`, Windows drive prefixes (`C:...`),
/// and any `..` parent-directory segments. Normalizes `\` separators to `/`.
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

/// Fallible pure-Rust PKWARE ZIP archive builder (STORE method 0, UTF-8 EFS flag 0x0800).
///
/// Validates all entry paths against Zip Slip traversal and uses checked integer conversions
/// so oversized archives or names fail explicitly instead of silently truncating.
pub fn try_build_zip_store(entries: &[ZipEntryInput]) -> Result<Vec<u8>, CoreError> {
    let count = u16::try_from(entries.len()).map_err(|_| {
        CoreError::InvalidArgument(format!(
            "ZIP entry count {} exceeds 16-bit limit {}",
            entries.len(),
            u16::MAX
        ))
    })?;

    // Fixed deterministic DOS timestamp (2025-01-01 00:00:00) for reproducible archive output
    let dos_time: u16 = 0;
    let dos_date: u16 = ((2025 - 1980) << 9) | (1 << 5) | 1;

    struct Prepared<'a> {
        name_bytes: Vec<u8>,
        name_len: u16,
        data: &'a [u8],
        data_len: u32,
        crc: u32,
        offset: u32,
    }

    let mut prepared = Vec::with_capacity(entries.len());
    let mut local_size: usize = 0;
    let mut cd_size: usize = 0;

    for ent in entries {
        let safe_name = sanitize_zip_entry_name(&ent.name)?;
        let name_bytes = safe_name.into_bytes();
        let name_len = u16::try_from(name_bytes.len()).map_err(|_| {
            CoreError::InvalidArgument(format!(
                "ZIP entry name '{}' byte length {} exceeds u16::MAX",
                ent.name,
                name_bytes.len()
            ))
        })?;

        let data = ent.data.as_slice();
        let data_len = u32::try_from(data.len()).map_err(|_| {
            CoreError::InvalidArgument(format!(
                "ZIP entry '{}' size {} exceeds u32::MAX",
                ent.name,
                data.len()
            ))
        })?;

        let offset = u32::try_from(local_size).map_err(|_| {
            CoreError::InvalidArgument(format!(
                "ZIP local header offset {local_size} exceeds u32::MAX"
            ))
        })?;

        let local_entry_size = 30usize
            .checked_add(name_bytes.len())
            .and_then(|n| n.checked_add(data.len()))
            .ok_or_else(|| CoreError::InvalidArgument("ZIP local entry size overflow".into()))?;
        local_size = local_size
            .checked_add(local_entry_size)
            .ok_or_else(|| CoreError::InvalidArgument("ZIP archive size overflow".into()))?;

        let cd_entry_size = 46usize
            .checked_add(name_bytes.len())
            .ok_or_else(|| CoreError::InvalidArgument("ZIP central directory size overflow".into()))?;
        cd_size = cd_size
            .checked_add(cd_entry_size)
            .ok_or_else(|| CoreError::InvalidArgument("ZIP central directory size overflow".into()))?;

        prepared.push(Prepared {
            name_bytes,
            name_len,
            data,
            data_len,
            crc: crc32(data),
            offset,
        });
    }

    let cd_offset = u32::try_from(local_size).map_err(|_| {
        CoreError::InvalidArgument(format!(
            "ZIP central directory offset {local_size} exceeds u32::MAX"
        ))
    })?;
    let cd_size_u32 = u32::try_from(cd_size).map_err(|_| {
        CoreError::InvalidArgument(format!(
            "ZIP central directory size {cd_size} exceeds u32::MAX"
        ))
    })?;
    let total_size = local_size
        .checked_add(cd_size)
        .and_then(|n| n.checked_add(22))
        .ok_or_else(|| CoreError::InvalidArgument("ZIP total size overflow".into()))?;

    let mut out = Vec::with_capacity(total_size);

    // Local File Headers + File Data
    for item in &prepared {
        out.extend_from_slice(&0x0403_4B50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0x0800u16.to_le_bytes()); // UTF-8 filename flag
        out.extend_from_slice(&0u16.to_le_bytes()); // STORE method 0
        out.extend_from_slice(&dos_time.to_le_bytes());
        out.extend_from_slice(&dos_date.to_le_bytes());
        out.extend_from_slice(&item.crc.to_le_bytes());
        out.extend_from_slice(&item.data_len.to_le_bytes());
        out.extend_from_slice(&item.data_len.to_le_bytes());
        out.extend_from_slice(&item.name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&item.name_bytes);
        out.extend_from_slice(item.data);
    }

    debug_assert_eq!(out.len(), local_size);

    // Central Directory Headers
    for item in &prepared {
        out.extend_from_slice(&0x0201_4B50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0x0800u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&dos_time.to_le_bytes());
        out.extend_from_slice(&dos_date.to_le_bytes());
        out.extend_from_slice(&item.crc.to_le_bytes());
        out.extend_from_slice(&item.data_len.to_le_bytes());
        out.extend_from_slice(&item.data_len.to_le_bytes());
        out.extend_from_slice(&item.name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&item.offset.to_le_bytes());
        out.extend_from_slice(&item.name_bytes);
    }

    // End of Central Directory Record
    out.extend_from_slice(&0x0605_4B50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_size_u32.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());

    Ok(out)
}

/// Pure-Rust PKWARE ZIP archive builder (STORE method 0, UTF-8 EFS flag 0x0800).
///
/// Backwards-compatible infallible wrapper around [`try_build_zip_store`].
/// Panics if an entry name is unsafe (Zip Slip) or exceeds ZIP32 limits.
pub fn build_zip_store(entries: &[ZipEntryInput]) -> Vec<u8> {
    try_build_zip_store(entries).unwrap_or_else(|err| panic!("build_zip_store failed: {err}"))
}

fn read_u16_le(bytes: &[u8], off: usize) -> Result<u16, CoreError> {
    let end = off
        .checked_add(2)
        .ok_or_else(|| CoreError::Parse("ZIP u16 offset overflow".into()))?;
    let slice = bytes
        .get(off..end)
        .ok_or_else(|| CoreError::Parse("ZIP unexpected EOF reading u16".into()))?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(bytes: &[u8], off: usize) -> Result<u32, CoreError> {
    let end = off
        .checked_add(4)
        .ok_or_else(|| CoreError::Parse("ZIP u32 offset overflow".into()))?;
    let slice = bytes
        .get(off..end)
        .ok_or_else(|| CoreError::Parse("ZIP unexpected EOF reading u32".into()))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

/// Safe reader for STORE-encoded PKWARE ZIP archives.
///
/// Enforces Zip Slip path sanitization, checked bounds/offsets, STORE compression (method 0),
/// and CRC-32 payload verification.
pub fn read_zip_store(bytes: &[u8]) -> Result<Vec<ZipEntryInput>, CoreError> {
    if bytes.len() < 22 {
        return Err(CoreError::Parse("ZIP archive shorter than EOCD".into()));
    }

    // Locate EOCD (allowing optional up-to-64KiB archive comment)
    let min_eocd = bytes.len().saturating_sub(22 + u16::MAX as usize);
    let max_eocd = bytes.len() - 22;
    let mut eocd_off = None;
    let mut pos = max_eocd;
    loop {
        if bytes.get(pos..pos + 4) == Some(&0x0605_4B50u32.to_le_bytes()) {
            let comment_len = read_u16_le(bytes, pos + 20)? as usize;
            if pos + 22 + comment_len == bytes.len() {
                eocd_off = Some(pos);
                break;
            }
        }
        if pos == min_eocd {
            break;
        }
        pos -= 1;
    }

    let eocd_off =
        eocd_off.ok_or_else(|| CoreError::Parse("ZIP EOCD signature not found".into()))?;

    let disk_num = read_u16_le(bytes, eocd_off + 4)?;
    let cd_disk = read_u16_le(bytes, eocd_off + 6)?;
    let disk_entries = read_u16_le(bytes, eocd_off + 8)?;
    let total_entries = read_u16_le(bytes, eocd_off + 10)?;
    if disk_num != 0 || cd_disk != 0 || disk_entries != total_entries {
        return Err(CoreError::Parse(
            "Multi-disk ZIP archives are not supported".into(),
        ));
    }

    let cd_size = read_u32_le(bytes, eocd_off + 12)? as usize;
    let cd_offset = read_u32_le(bytes, eocd_off + 16)? as usize;
    let cd_end = cd_offset
        .checked_add(cd_size)
        .ok_or_else(|| CoreError::Parse("ZIP central directory range overflow".into()))?;
    if cd_end > eocd_off {
        return Err(CoreError::Parse(
            "ZIP central directory extends past EOCD".into(),
        ));
    }

    let mut entries = Vec::with_capacity(total_entries as usize);
    let mut cursor = cd_offset;

    for _ in 0..total_entries {
        let sig = read_u32_le(bytes, cursor)?;
        if sig != 0x0201_4B50 {
            return Err(CoreError::Parse(
                "Invalid ZIP central directory signature".into(),
            ));
        }
        let method = read_u16_le(bytes, cursor + 10)?;
        if method != 0 {
            return Err(CoreError::Parse(format!(
                "Unsupported ZIP compression method {method} (only STORE 0 supported)"
            )));
        }
        let expected_crc = read_u32_le(bytes, cursor + 16)?;
        let comp_size = read_u32_le(bytes, cursor + 20)? as usize;
        let uncomp_size = read_u32_le(bytes, cursor + 24)? as usize;
        if comp_size != uncomp_size {
            return Err(CoreError::Parse(
                "ZIP STORE entry compressed and uncompressed sizes differ".into(),
            ));
        }

        let name_len = read_u16_le(bytes, cursor + 28)? as usize;
        let extra_len = read_u16_le(bytes, cursor + 30)? as usize;
        let comment_len = read_u16_le(bytes, cursor + 32)? as usize;
        let local_off = read_u32_le(bytes, cursor + 42)? as usize;

        let name_start = cursor
            .checked_add(46)
            .ok_or_else(|| CoreError::Parse("ZIP CD header overflow".into()))?;
        let name_end = name_start
            .checked_add(name_len)
            .ok_or_else(|| CoreError::Parse("ZIP CD filename overflow".into()))?;
        let next_cursor = name_end
            .checked_add(extra_len)
            .and_then(|n| n.checked_add(comment_len))
            .ok_or_else(|| CoreError::Parse("ZIP CD entry overflow".into()))?;
        if next_cursor > cd_end {
            return Err(CoreError::Parse(
                "ZIP central directory entry exceeds directory bounds".into(),
            ));
        }

        let raw_name = std::str::from_utf8(&bytes[name_start..name_end])
            .map_err(|_| CoreError::Parse("ZIP entry filename is not valid UTF-8".into()))?;
        let safe_name = sanitize_zip_entry_name(raw_name)?;

        let lfh_sig = read_u32_le(bytes, local_off)?;
        if lfh_sig != 0x0403_4B50 {
            return Err(CoreError::Parse(
                "Invalid ZIP local file header signature".into(),
            ));
        }
        let lfh_name_len = read_u16_le(bytes, local_off + 26)? as usize;
        let lfh_extra_len = read_u16_le(bytes, local_off + 28)? as usize;
        let lfh_name_start = local_off
            .checked_add(30)
            .ok_or_else(|| CoreError::Parse("ZIP LFH offset overflow".into()))?;
        let lfh_name_end = lfh_name_start
            .checked_add(lfh_name_len)
            .ok_or_else(|| CoreError::Parse("ZIP LFH filename overflow".into()))?;
        let data_start = lfh_name_end
            .checked_add(lfh_extra_len)
            .ok_or_else(|| CoreError::Parse("ZIP data offset overflow".into()))?;
        let data_end = data_start
            .checked_add(comp_size)
            .ok_or_else(|| CoreError::Parse("ZIP data end overflow".into()))?;
        if data_end > cd_offset {
            return Err(CoreError::Parse(
                "ZIP entry payload extends past local section".into(),
            ));
        }

        let lfh_raw_name = std::str::from_utf8(&bytes[lfh_name_start..lfh_name_end])
            .map_err(|_| CoreError::Parse("ZIP LFH filename is not valid UTF-8".into()))?;
        let lfh_safe_name = sanitize_zip_entry_name(lfh_raw_name)?;
        if lfh_safe_name != safe_name {
            return Err(CoreError::Parse(
                "ZIP local file header name mismatches central directory".into(),
            ));
        }

        let data = &bytes[data_start..data_end];
        let actual_crc = crc32(data);
        if actual_crc != expected_crc {
            return Err(CoreError::Parse(format!(
                "ZIP CRC-32 mismatch for '{safe_name}': expected 0x{expected_crc:08x}, got 0x{actual_crc:08x}"
            )));
        }

        entries.push(ZipEntryInput {
            name: safe_name,
            data: data.to_vec(),
        });
        cursor = next_cursor;
    }

    if cursor != cd_end {
        return Err(CoreError::Parse(
            "ZIP central directory size does not match entry count".into(),
        ));
    }

    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_rejects_zip_slip_and_unsafe_paths() {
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
    fn try_build_and_read_zip_round_trip() {
        let entries = vec![
            ZipEntryInput {
                name: "图谱\\score.svg".to_string(),
                data: b"<svg/>".to_vec(),
            },
            ZipEntryInput {
                name: "assets/data.bin".to_string(),
                data: vec![1, 2, 3, 4, 5],
            },
        ];
        let bytes = try_build_zip_store(&entries).expect("valid entries should build");
        let decoded = read_zip_store(&bytes).expect("valid zip should read");
        assert_eq!(decoded.len(), 2);
        assert_eq!(decoded[0].name, "图谱/score.svg");
        assert_eq!(decoded[0].data, b"<svg/>");
        assert_eq!(decoded[1].name, "assets/data.bin");
        assert_eq!(decoded[1].data, vec![1, 2, 3, 4, 5]);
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

        // Patch "safe/file.txt" (13 bytes) in both LFH and CD to "../evil.txt\0\0" or "../../evil.tx"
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
    fn read_zip_store_rejects_crc_mismatch() {
        let mut archive = try_build_zip_store(&[ZipEntryInput {
            name: "file.txt".to_string(),
            data: b"hello".to_vec(),
        }])
        .unwrap();
        // Corrupt the first byte of file payload right after LFH (30 + 8 = 38)
        archive[38] ^= 0xFF;
        let err = read_zip_store(&archive).unwrap_err();
        assert!(err.to_string().contains("CRC-32 mismatch"));
    }
}
