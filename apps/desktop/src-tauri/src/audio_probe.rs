//! Lightweight, zero-dependency audio container duration header parser.
//!
//! Replaces `symphonia` (10 crates) + `hound` for `scan_corpus_dir` duration
//! probing: reads only container headers (and tail page for Ogg) without
//! linking any audio codec decoders. Supports WAV (RIFF/RF64), FLAC, OGG
//! (Vorbis & Opus), MP4/M4A (`moov`/`mvhd` v0/v1), MP3 (Xing/Info/VBRI/CBR),
//! and raw ADTS AAC.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

fn valid_duration(d: f64) -> Option<f64> {
    (d.is_finite() && d > 0.0 && d < 86_400.0 * 30.0).then_some(d)
}

/// Probes the duration in seconds of a local audio file from its container headers.
pub(crate) fn probe_audio_duration(path: &Path) -> Option<f64> {
    let mut file = File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    if file_len < 12 {
        return None;
    }

    let mut magic = [0u8; 12];
    file.read_exact(&mut magic).ok()?;
    file.seek(SeekFrom::Start(0)).ok()?;

    // Magic-byte dispatch first (robust even when extension is wrong/uppercase)
    if (&magic[0..4] == b"RIFF" || &magic[0..4] == b"RF64") && &magic[8..12] == b"WAVE" {
        return probe_wav(&mut file, file_len);
    }
    if &magic[0..4] == b"fLaC" {
        return probe_flac(&mut file);
    }
    if &magic[0..4] == b"OggS" {
        return probe_ogg(&mut file, file_len);
    }
    if &magic[4..8] == b"ftyp" {
        return probe_mp4(&mut file, file_len);
    }
    if &magic[0..3] == b"ID3" {
        return probe_mp3(&mut file, file_len);
    }

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "wav" => probe_wav(&mut file, file_len),
        "flac" => probe_flac(&mut file),
        "ogg" | "opus" => probe_ogg(&mut file, file_len),
        "m4a" | "mp4" | "mov" => probe_mp4(&mut file, file_len),
        "mp3" => probe_mp3(&mut file, file_len),
        "aac" => probe_adts_aac(&mut file, file_len).or_else(|| probe_mp3(&mut file, file_len)),
        _ => probe_mp3(&mut file, file_len).or_else(|| probe_adts_aac(&mut file, file_len)),
    }
}

/// WAV (RIFF & RF64) header duration parser.
fn probe_wav(file: &mut File, file_len: u64) -> Option<f64> {
    let mut hdr = [0u8; 12];
    file.read_exact(&mut hdr).ok()?;
    let is_rf64 = &hdr[0..4] == b"RF64";
    if (!is_rf64 && &hdr[0..4] != b"RIFF") || &hdr[8..12] != b"WAVE" {
        return None;
    }

    let mut pos: u64 = 12;
    let mut sample_rate: u32 = 0;
    let mut channels: u16 = 0;
    let mut bits_per_sample: u16 = 0;
    let mut avg_bytes_per_sec: u32 = 0;
    let mut block_align: u16 = 0;
    let mut data_size: Option<u64> = None;
    let mut ds64_data_size: Option<u64> = None;
    let mut fact_samples: Option<u64> = None;

    let mut ch_hdr = [0u8; 8];
    let mut chunks_scanned = 0usize;
    while pos + 8 <= file_len && chunks_scanned < 256 {
        chunks_scanned += 1;
        file.seek(SeekFrom::Start(pos)).ok()?;
        if file.read_exact(&mut ch_hdr).is_err() {
            break;
        }
        let id = &ch_hdr[0..4];
        let raw_size = u32::from_le_bytes([ch_hdr[4], ch_hdr[5], ch_hdr[6], ch_hdr[7]]) as u64;
        let payload_pos = pos + 8;

        match id {
            b"ds64" if is_rf64 && raw_size >= 24 => {
                let mut buf = [0u8; 24];
                if file.read_exact(&mut buf).is_ok() {
                    let ds = u64::from_le_bytes(buf[8..16].try_into().ok()?);
                    let sc = u64::from_le_bytes(buf[16..24].try_into().ok()?);
                    if ds > 0 {
                        ds64_data_size = Some(ds);
                    }
                    if sc > 0 {
                        fact_samples = Some(sc);
                    }
                }
            }
            b"fmt " if raw_size >= 16 => {
                let mut buf = [0u8; 16];
                file.read_exact(&mut buf).ok()?;
                channels = u16::from_le_bytes([buf[2], buf[3]]);
                sample_rate = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]);
                avg_bytes_per_sec = u32::from_le_bytes([buf[8], buf[9], buf[10], buf[11]]);
                block_align = u16::from_le_bytes([buf[12], buf[13]]);
                bits_per_sample = u16::from_le_bytes([buf[14], buf[15]]);
            }
            b"fact" if raw_size >= 4 => {
                let mut buf = [0u8; 4];
                if file.read_exact(&mut buf).is_ok() {
                    let sc = u32::from_le_bytes(buf) as u64;
                    if sc > 0 && fact_samples.is_none() {
                        fact_samples = Some(sc);
                    }
                }
            }
            b"data" => {
                let sz = if is_rf64 && raw_size == 0xFFFF_FFFF {
                    ds64_data_size.unwrap_or(file_len.saturating_sub(payload_pos))
                } else {
                    raw_size
                };
                data_size = Some(sz);
                if sample_rate > 0 {
                    break;
                }
            }
            _ => {}
        }

        let effective_size = if id == b"data" && is_rf64 && raw_size == 0xFFFF_FFFF {
            ds64_data_size.unwrap_or(file_len.saturating_sub(payload_pos))
        } else {
            raw_size
        };
        let padded = effective_size.saturating_add(effective_size & 1);
        pos = payload_pos.saturating_add(padded);
    }

    if sample_rate == 0 {
        return None;
    }

    if let Some(ds) = data_size {
        if ds > 0 {
            let bytes_per_frame = if block_align > 0 {
                block_align as u64
            } else if channels > 0 && bits_per_sample >= 8 {
                (channels as u64) * ((bits_per_sample as u64) / 8)
            } else {
                0
            };
            if bytes_per_frame > 0 {
                let frames = ds / bytes_per_frame;
                if let Some(d) = valid_duration((frames as f64) / (sample_rate as f64)) {
                    return Some(d);
                }
            }
            if avg_bytes_per_sec > 0 {
                if let Some(d) = valid_duration((ds as f64) / (avg_bytes_per_sec as f64)) {
                    return Some(d);
                }
            }
        }
    }

    if let Some(samples) = fact_samples {
        return valid_duration((samples as f64) / (sample_rate as f64));
    }
    None
}

/// FLAC `STREAMINFO` duration parser (reads 42 bytes total).
fn probe_flac(file: &mut File) -> Option<f64> {
    let mut buf = [0u8; 42];
    file.read_exact(&mut buf).ok()?;
    if &buf[0..4] != b"fLaC" {
        return None;
    }
    // Metadata block 0 must be STREAMINFO (type == 0) with length >= 34
    let block_type = buf[4] & 0x7F;
    let block_len = ((buf[5] as usize) << 16) | ((buf[6] as usize) << 8) | (buf[7] as usize);
    if block_type != 0 || block_len < 34 {
        return None;
    }
    // STREAMINFO starts at buf[8..42]:
    // bytes 10..18 (buf[18..26]) contain:
    //   20 bits sample_rate | 3 bits (channels-1) | 5 bits (bps-1) | 36 bits total_samples
    let b = &buf[18..26];
    let sample_rate =
        ((b[0] as u32) << 12) | ((b[1] as u32) << 4) | ((b[2] as u32) >> 4);
    let total_samples = (((b[3] & 0x0F) as u64) << 32)
        | ((b[4] as u64) << 24)
        | ((b[5] as u64) << 16)
        | ((b[6] as u64) << 8)
        | (b[7] as u64);
    if sample_rate == 0 || total_samples == 0 {
        return None;
    }
    valid_duration((total_samples as f64) / (sample_rate as f64))
}

/// Ogg container (Vorbis & Opus) duration parser: reads first page for codec & rate,
/// then scans the tail 64 KB for the final granule position.
fn probe_ogg(file: &mut File, file_len: u64) -> Option<f64> {
    let head_len = file_len.min(4096) as usize;
    let mut head = vec![0u8; head_len];
    file.read_exact(&mut head).ok()?;
    if head.len() < 28 || &head[0..4] != b"OggS" {
        return None;
    }
    let serial = u32::from_le_bytes(head[14..18].try_into().ok()?);
    let page_segs = head[26] as usize;
    let payload_off = 27 + page_segs;
    if payload_off >= head.len() {
        return None;
    }
    let payload = &head[payload_off..];

    let (sample_rate, pre_skip): (u32, u64) = if payload.len() >= 16 && &payload[0..7] == b"\x01vorbis" {
        let sr = u32::from_le_bytes(payload[12..16].try_into().ok()?);
        (sr, 0)
    } else if payload.len() >= 12 && &payload[0..8] == b"OpusHead" {
        // Opus granule positions always use a 48 kHz clock regardless of input rate.
        let skip = u16::from_le_bytes(payload[10..12].try_into().ok()?) as u64;
        (48_000, skip)
    } else {
        return None;
    };

    if sample_rate == 0 {
        return None;
    }

    // Read tail window (up to 64 KB) to find the last valid OggS page for this stream serial.
    let tail_len = file_len.min(65_536) as usize;
    let tail_start = file_len - (tail_len as u64);
    file.seek(SeekFrom::Start(tail_start)).ok()?;
    let mut tail = vec![0u8; tail_len];
    file.read_exact(&mut tail).ok()?;

    let mut pos = tail.len().saturating_sub(27);
    loop {
        if &tail[pos..pos + 4] == b"OggS" && tail[pos + 4] == 0 {
            let page_serial = u32::from_le_bytes(tail[pos + 14..pos + 18].try_into().ok()?);
            let granule = u64::from_le_bytes(tail[pos + 6..pos + 14].try_into().ok()?);
            if page_serial == serial && granule != u64::MAX && granule > pre_skip {
                let effective = granule - pre_skip;
                return valid_duration((effective as f64) / (sample_rate as f64));
            }
        }
        if pos == 0 {
            break;
        }
        pos -= 1;
    }
    None
}

/// MP4 / M4A (ISO BMFF) duration parser: seeks across top-level boxes into `moov -> mvhd`.
fn probe_mp4(file: &mut File, file_len: u64) -> Option<f64> {
    let mut pos: u64 = 0;
    let mut boxes = 0usize;
    while pos + 8 <= file_len && boxes < 256 {
        boxes += 1;
        let (box_type, header_len, box_size) = read_mp4_box_header(file, pos, file_len)?;
        if &box_type == b"moov" {
            return scan_mp4_moov(file, pos + header_len, pos + box_size);
        }
        if box_size < header_len {
            break;
        }
        pos = pos.saturating_add(box_size);
    }
    None
}

fn read_mp4_box_header(file: &mut File, pos: u64, end: u64) -> Option<([u8; 4], u64, u64)> {
    if pos + 8 > end {
        return None;
    }
    file.seek(SeekFrom::Start(pos)).ok()?;
    let mut hdr = [0u8; 8];
    file.read_exact(&mut hdr).ok()?;
    let size32 = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as u64;
    let box_type = [hdr[4], hdr[5], hdr[6], hdr[7]];
    let (header_len, box_size) = match size32 {
        0 => (8u64, end.saturating_sub(pos)),
        1 => {
            if pos + 16 > end {
                return None;
            }
            let mut ext = [0u8; 8];
            file.read_exact(&mut ext).ok()?;
            (16u64, u64::from_be_bytes(ext))
        }
        s => (8u64, s),
    };
    if box_size < header_len || pos.saturating_add(box_size) > end {
        return None;
    }
    Some((box_type, header_len, box_size))
}

fn scan_mp4_moov(file: &mut File, mut pos: u64, end: u64) -> Option<f64> {
    let mut boxes = 0usize;
    while pos + 8 <= end && boxes < 256 {
        boxes += 1;
        let (box_type, header_len, box_size) = read_mp4_box_header(file, pos, end)?;
        if &box_type == b"mvhd" {
            let payload_len = box_size - header_len;
            if payload_len < 20 {
                return None;
            }
            let mut buf = [0u8; 32];
            let to_read = (payload_len as usize).min(buf.len());
            file.seek(SeekFrom::Start(pos + header_len)).ok()?;
            file.read_exact(&mut buf[..to_read]).ok()?;
            let version = buf[0];
            if version == 0 && to_read >= 20 {
                let timescale = u32::from_be_bytes(buf[12..16].try_into().ok()?) as f64;
                let duration = u32::from_be_bytes(buf[16..20].try_into().ok()?) as f64;
                if timescale > 0.0 {
                    return valid_duration(duration / timescale);
                }
            } else if version == 1 && to_read >= 32 {
                let timescale = u32::from_be_bytes(buf[20..24].try_into().ok()?) as f64;
                let duration = u64::from_be_bytes(buf[24..32].try_into().ok()?) as f64;
                if timescale > 0.0 {
                    return valid_duration(duration / timescale);
                }
            }
            return None;
        }
        pos = pos.saturating_add(box_size);
    }
    None
}

/// MP3 duration parser: skips ID3v2, parses first MPEG audio frame header,
/// prefers Xing/Info/VBRI VBR frame count, falls back to CBR bitrate calculation.
fn probe_mp3(file: &mut File, file_len: u64) -> Option<f64> {
    let mut start_off: u64 = 0;

    // Skip one or more ID3v2 tags at start of file
    let mut tag_hdr = [0u8; 10];
    for _ in 0..4 {
        if start_off + 10 > file_len {
            break;
        }
        file.seek(SeekFrom::Start(start_off)).ok()?;
        if file.read_exact(&mut tag_hdr).is_err() || &tag_hdr[0..3] != b"ID3" {
            break;
        }
        let tag_size = (((tag_hdr[6] & 0x7F) as u64) << 21)
            | (((tag_hdr[7] & 0x7F) as u64) << 14)
            | (((tag_hdr[8] & 0x7F) as u64) << 7)
            | ((tag_hdr[9] & 0x7F) as u64);
        let footer = if (tag_hdr[5] & 0x10) != 0 { 10u64 } else { 0u64 };
        start_off = start_off.saturating_add(10 + tag_size + footer);
    }

    if start_off + 4 > file_len {
        return None;
    }

    // Check for 128-byte ID3v1 tag at EOF
    let mut end_off = file_len;
    if file_len >= start_off + 128 {
        let mut id3v1 = [0u8; 3];
        if file.seek(SeekFrom::Start(file_len - 128)).is_ok()
            && file.read_exact(&mut id3v1).is_ok()
            && &id3v1 == b"TAG"
        {
            end_off = file_len - 128;
        }
    }

    // Read scan window (up to 64 KB) to locate first valid MPEG sync header
    let scan_len = (end_off.saturating_sub(start_off)).min(65_536) as usize;
    if scan_len < 4 {
        return None;
    }
    file.seek(SeekFrom::Start(start_off)).ok()?;
    let mut buf = vec![0u8; scan_len];
    file.read_exact(&mut buf).ok()?;

    let mut i = 0usize;
    while i + 4 <= buf.len() {
        if buf[i] == 0xFF && (buf[i + 1] & 0xE0) == 0xE0 {
            if let Some(frame) = parse_mpeg_header(&buf[i..i + 4]) {
                // Verify next frame sync when inside scan window (or accept if Xing/Info/VBRI present)
                let frame_slice = &buf[i..buf.len().min(i + frame.frame_len.max(256))];
                if let Some(total_frames) = parse_mp3_vbr_frames(frame_slice, &frame) {
                    let dur = (total_frames as f64) * (frame.samples_per_frame as f64)
                        / (frame.sample_rate as f64);
                    if let Some(d) = valid_duration(dur) {
                        return Some(d);
                    }
                }
                let next_ok = if frame.frame_len > 0 && i + frame.frame_len + 4 <= buf.len() {
                    let n = &buf[i + frame.frame_len..i + frame.frame_len + 4];
                    n[0] == 0xFF && (n[1] & 0xE0) == 0xE0 && parse_mpeg_header(n).is_some()
                } else {
                    true
                };
                if next_ok && frame.bitrate_bps > 0 {
                    let audio_bytes = end_off.saturating_sub(start_off + i as u64);
                    let dur = (audio_bytes as f64) * 8.0 / (frame.bitrate_bps as f64);
                    return valid_duration(dur);
                }
            }
        }
        i += 1;
    }
    None
}

struct MpegFrameInfo {
    version: u8, // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
    layer: u8,   // 3 = Layer I, 2 = Layer II, 1 = Layer III
    bitrate_bps: u32,
    sample_rate: u32,
    samples_per_frame: u32,
    frame_len: usize,
    is_mono: bool,
}

fn parse_mpeg_header(h: &[u8]) -> Option<MpegFrameInfo> {
    if h.len() < 4 || h[0] != 0xFF || (h[1] & 0xE0) != 0xE0 {
        return None;
    }
    let version = (h[1] >> 3) & 0x03;
    let layer = (h[1] >> 1) & 0x03;
    let br_idx = ((h[2] >> 4) & 0x0F) as usize;
    let sr_idx = ((h[2] >> 2) & 0x03) as usize;
    let padding = ((h[2] >> 1) & 0x01) as u32;
    let ch_mode = (h[3] >> 6) & 0x03;

    if version == 1 || layer == 0 || br_idx == 0 || br_idx == 15 || sr_idx == 3 {
        return None;
    }

    const SR_MPEG1: [u32; 3] = [44_100, 48_000, 32_000];
    const SR_MPEG2: [u32; 3] = [22_050, 24_000, 16_000];
    const SR_MPEG25: [u32; 3] = [11_025, 12_000, 8_000];
    let sample_rate = match version {
        3 => SR_MPEG1[sr_idx],
        2 => SR_MPEG2[sr_idx],
        0 => SR_MPEG25[sr_idx],
        _ => return None,
    };

    const BR_V1_L1: [u32; 15] = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448];
    const BR_V1_L2: [u32; 15] = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384];
    const BR_V1_L3: [u32; 15] = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    const BR_V2_L1: [u32; 15] = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256];
    const BR_V2_L23: [u32; 15] = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

    let kbps = match (version == 3, layer) {
        (true, 3) => BR_V1_L1[br_idx],
        (true, 2) => BR_V1_L2[br_idx],
        (true, 1) => BR_V1_L3[br_idx],
        (false, 3) => BR_V2_L1[br_idx],
        (false, 2 | 1) => BR_V2_L23[br_idx],
        _ => return None,
    };
    let bitrate_bps = kbps * 1000;

    let samples_per_frame = match (version == 3, layer) {
        (_, 3) => 384,
        (_, 2) => 1152,
        (true, 1) => 1152,
        (false, 1) => 576,
        _ => return None,
    };

    let frame_len = if layer == 3 {
        ((12 * bitrate_bps / sample_rate) + padding) as usize * 4
    } else {
        (((samples_per_frame / 8) * bitrate_bps / sample_rate) + padding) as usize
    };

    Some(MpegFrameInfo {
        version,
        layer,
        bitrate_bps,
        sample_rate,
        samples_per_frame,
        frame_len,
        is_mono: ch_mode == 3,
    })
}

fn parse_mp3_vbr_frames(frame_bytes: &[u8], info: &MpegFrameInfo) -> Option<u32> {
    if info.layer != 1 {
        return None;
    }
    let side_info_len = match (info.version == 3, info.is_mono) {
        (true, true) => 17usize,
        (true, false) => 32usize,
        (false, true) => 9usize,
        (false, false) => 17usize,
    };
    let xing_off = 4 + side_info_len;
    if xing_off + 12 <= frame_bytes.len() {
        let tag = &frame_bytes[xing_off..xing_off + 4];
        if tag == b"Xing" || tag == b"Info" {
            let flags = u32::from_be_bytes(frame_bytes[xing_off + 4..xing_off + 8].try_into().ok()?);
            if (flags & 0x01) != 0 {
                let frames =
                    u32::from_be_bytes(frame_bytes[xing_off + 8..xing_off + 12].try_into().ok()?);
                if frames > 0 {
                    return Some(frames);
                }
            }
        }
    }
    // VBRI tag is always at offset 4 + 32 = 36
    let vbri_off = 36usize;
    if vbri_off + 18 <= frame_bytes.len() && &frame_bytes[vbri_off..vbri_off + 4] == b"VBRI" {
        let frames =
            u32::from_be_bytes(frame_bytes[vbri_off + 14..vbri_off + 18].try_into().ok()?);
        if frames > 0 {
            return Some(frames);
        }
    }
    None
}

/// Raw ADTS AAC duration estimator (averages frame sizes across up to 64 initial frames).
fn probe_adts_aac(file: &mut File, file_len: u64) -> Option<f64> {
    const ADTS_SR: [u32; 13] = [
        96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025,
        8_000, 7_350,
    ];
    let read_len = file_len.min(65_536) as usize;
    if read_len < 7 {
        return None;
    }
    let mut buf = vec![0u8; read_len];
    file.read_exact(&mut buf).ok()?;

    let mut pos = 0usize;
    let mut sample_rate = 0u32;
    let mut frames = 0u64;
    let mut bytes_sum = 0u64;
    while pos + 7 <= buf.len() && frames < 64 {
        if buf[pos] != 0xFF || (buf[pos + 1] & 0xF6) != 0xF0 {
            if frames == 0 {
                pos += 1;
                continue;
            }
            break;
        }
        let sr_idx = ((buf[pos + 2] >> 2) & 0x0F) as usize;
        if sr_idx >= ADTS_SR.len() {
            break;
        }
        let frame_len = (((buf[pos + 3] & 0x03) as usize) << 11)
            | ((buf[pos + 4] as usize) << 3)
            | (((buf[pos + 5] >> 5) & 0x07) as usize);
        if frame_len < 7 || pos + frame_len > buf.len() {
            break;
        }
        sample_rate = ADTS_SR[sr_idx];
        bytes_sum += frame_len as u64;
        frames += 1;
        pos += frame_len;
    }
    if frames == 0 || bytes_sum == 0 || sample_rate == 0 {
        return None;
    }
    let avg_frame_bytes = (bytes_sum as f64) / (frames as f64);
    let est_frames = (file_len as f64) / avg_frame_bytes;
    valid_duration(est_frames * 1024.0 / (sample_rate as f64))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probes_wav_flac_ogg_mp4_mp3_headers_accurately() {
        let dir = tempfile::tempdir().unwrap();

        // 1. WAV: 16kHz 16-bit mono, 32000 bytes data = 1.0s
        let mut wav = Vec::with_capacity(44);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36u32 + 32_000).to_le_bytes());
        wav.extend_from_slice(b"WAVE");
        wav.extend_from_slice(b"fmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&16_000u32.to_le_bytes());
        wav.extend_from_slice(&32_000u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&32_000u32.to_le_bytes());
        let wav_p = dir.path().join("t.wav");
        std::fs::write(&wav_p, &wav).unwrap();
        assert!((probe_audio_duration(&wav_p).unwrap() - 1.0).abs() < 1e-6);

        // 2. FLAC: 44100 Hz, 88200 total_samples = 2.0s
        let mut flac = vec![0u8; 42];
        flac[0..4].copy_from_slice(b"fLaC");
        flac[4] = 0x80; // last metadata block, type 0 (STREAMINFO)
        flac[7] = 34; // block length 34
        let sr: u32 = 44_100;
        let samples: u64 = 88_200;
        flac[18] = (sr >> 12) as u8;
        flac[19] = (sr >> 4) as u8;
        flac[20] = ((sr & 0x0F) << 4) as u8;
        flac[21] = ((samples >> 32) & 0x0F) as u8;
        flac[22..26].copy_from_slice(&(samples as u32).to_be_bytes());
        let flac_p = dir.path().join("t.flac");
        std::fs::write(&flac_p, &flac).unwrap();
        assert!((probe_audio_duration(&flac_p).unwrap() - 2.0).abs() < 1e-6);

        // 3. OGG Opus: pre_skip=312, granule=144312 -> 144000 / 48000 = 3.0s
        let mut ogg = Vec::new();
        // Page 0: OpusHead
        ogg.extend_from_slice(b"OggS");
        ogg.push(0); // version
        ogg.push(2); // BOS
        ogg.extend_from_slice(&0u64.to_le_bytes()); // granule
        ogg.extend_from_slice(&0x11223344u32.to_le_bytes()); // serial
        ogg.extend_from_slice(&0u32.to_le_bytes()); // seq
        ogg.extend_from_slice(&0u32.to_le_bytes()); // crc
        ogg.push(1); // 1 segment
        ogg.push(19); // 19 bytes OpusHead
        ogg.extend_from_slice(b"OpusHead");
        ogg.push(1); // ver
        ogg.push(1); // ch
        ogg.extend_from_slice(&312u16.to_le_bytes()); // pre_skip
        ogg.extend_from_slice(&48_000u32.to_le_bytes());
        ogg.extend_from_slice(&[0u8; 3]);
        // Page 1: EOS with granule 144312
        ogg.extend_from_slice(b"OggS");
        ogg.push(0);
        ogg.push(4); // EOS
        ogg.extend_from_slice(&144_312u64.to_le_bytes());
        ogg.extend_from_slice(&0x11223344u32.to_le_bytes());
        ogg.extend_from_slice(&1u32.to_le_bytes());
        ogg.extend_from_slice(&0u32.to_le_bytes());
        ogg.push(1);
        ogg.push(4);
        ogg.extend_from_slice(&[0u8; 4]);
        let ogg_p = dir.path().join("t.opus");
        std::fs::write(&ogg_p, &ogg).unwrap();
        assert!((probe_audio_duration(&ogg_p).unwrap() - 3.0).abs() < 1e-6);

        // 4. MP4/M4A: ftyp + moov/mvhd v0 (timescale=1000, duration=4500 -> 4.5s)
        let mut mp4 = Vec::new();
        mp4.extend_from_slice(&16u32.to_be_bytes());
        mp4.extend_from_slice(b"ftypM4A \x00\x00\x00\x00");
        let mvhd_size = 8u32 + 24;
        let moov_size = 8u32 + mvhd_size;
        mp4.extend_from_slice(&moov_size.to_be_bytes());
        mp4.extend_from_slice(b"moov");
        mp4.extend_from_slice(&mvhd_size.to_be_bytes());
        mp4.extend_from_slice(b"mvhd");
        mp4.extend_from_slice(&[0u8; 12]); // version=0, flags, creation, mod
        mp4.extend_from_slice(&1000u32.to_be_bytes());
        mp4.extend_from_slice(&4500u32.to_be_bytes());
        mp4.extend_from_slice(&[0u8; 4]);
        let mp4_p = dir.path().join("t.m4a");
        std::fs::write(&mp4_p, &mp4).unwrap();
        assert!((probe_audio_duration(&mp4_p).unwrap() - 4.5).abs() < 1e-6);

        // 5. MP3 Xing VBR: MPEG1 Layer III 44100 Hz 128 kbps mono, 100 frames -> 100*1152/44100
        let mut mp3 = vec![0u8; 417];
        mp3[0] = 0xFF;
        mp3[1] = 0xFB; // MPEG1, Layer III, no CRC
        mp3[2] = 0x90; // 128 kbps (idx 9), 44100 Hz (idx 0), pad 0
        mp3[3] = 0xC0; // mono
        let xing_off = 4 + 17;
        mp3[xing_off..xing_off + 4].copy_from_slice(b"Xing");
        mp3[xing_off + 4..xing_off + 8].copy_from_slice(&1u32.to_be_bytes());
        mp3[xing_off + 8..xing_off + 12].copy_from_slice(&100u32.to_be_bytes());
        let mp3_p = dir.path().join("t.mp3");
        std::fs::write(&mp3_p, &mp3).unwrap();
        let expected_mp3 = (100.0 * 1152.0) / 44_100.0;
        assert!((probe_audio_duration(&mp3_p).unwrap() - expected_mp3).abs() < 1e-6);
    }
}
