use crate::DspError;
use std::ops::Range;

const KSDATAFORMAT_SUBTYPE_PCM: [u8; 16] = [
    0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71,
];
const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: [u8; 16] = [
    0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71,
];

#[derive(Debug, Clone)]
pub struct DecodedWav {
    pub sample_rate: u32,
    pub channels: u16,
    pub mono: Vec<f32>,
}

struct WavHeaderInfo {
    fmt_tag: u16,
    channels: u16,
    sample_rate: u32,
    bits_per_sample: u16,
    valid_bits: u16,
    data_range: Range<usize>,
}

/// Validates RIFF/WAVE chunk framing (rejecting wraparound sizes and truncated/unpadded chunks),
/// `WAVE_FORMAT_EXTENSIBLE` SubFormat GUIDs, and `wValidBitsPerSample` invariants.
fn inspect_wav_headers(bytes: &[u8]) -> Result<WavHeaderInfo, DspError> {
    if bytes.len() < 44 {
        return Err(DspError::InvalidAudio("WAV file too short".into()));
    }
    if &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(DspError::InvalidAudio("Missing RIFF/WAVE header".into()));
    }

    let mut pos = 12usize;
    let mut fmt_info: Option<(u16, u16, u32, u16, u16)> = None;
    let mut data_range: Option<Range<usize>> = None;

    while pos < bytes.len() {
        let header_end = pos
            .checked_add(8)
            .ok_or_else(|| DspError::InvalidAudio("WAV chunk header offset overflow".into()))?;
        if header_end > bytes.len() {
            return Err(DspError::InvalidAudio("Truncated WAV chunk header".into()));
        }
        let chunk_id = &bytes[pos..pos + 4];
        let chunk_size_u32 = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]);
        let chunk_size = usize::try_from(chunk_size_u32).map_err(|_| {
            DspError::InvalidAudio("WAV chunk size exceeds platform addressable range".into())
        })?;

        let data_end = header_end
            .checked_add(chunk_size)
            .ok_or_else(|| DspError::InvalidAudio("WAV chunk size overflow".into()))?;
        if data_end > bytes.len() {
            return Err(DspError::InvalidAudio(
                "Truncated or out-of-bounds WAV chunk".into(),
            ));
        }
        let chunk_data = &bytes[header_end..data_end];

        if chunk_id == b"fmt " {
            if chunk_data.len() < 16 {
                return Err(DspError::InvalidAudio("Truncated fmt chunk".into()));
            }
            let mut fmt = u16::from_le_bytes([chunk_data[0], chunk_data[1]]);
            let channels = u16::from_le_bytes([chunk_data[2], chunk_data[3]]);
            let sample_rate = u32::from_le_bytes([
                chunk_data[4],
                chunk_data[5],
                chunk_data[6],
                chunk_data[7],
            ]);
            let bits_per_sample = u16::from_le_bytes([chunk_data[14], chunk_data[15]]);
            let mut valid_bits = bits_per_sample;
            if fmt == 0xFFFE {
                if chunk_data.len() < 40 {
                    return Err(DspError::InvalidAudio(
                        "Truncated WAVE_FORMAT_EXTENSIBLE fmt chunk (expected >= 40 bytes)".into(),
                    ));
                }
                valid_bits = u16::from_le_bytes([chunk_data[18], chunk_data[19]]);
                if valid_bits == 0 || valid_bits > bits_per_sample {
                    return Err(DspError::InvalidAudio(format!(
                        "Invalid WAVE_FORMAT_EXTENSIBLE wValidBitsPerSample={valid_bits} for bits_per_sample={bits_per_sample}"
                    )));
                }
                let subformat = &chunk_data[24..40];
                if subformat == KSDATAFORMAT_SUBTYPE_PCM {
                    fmt = 1;
                } else if subformat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT {
                    fmt = 3;
                } else {
                    return Err(DspError::InvalidAudio(
                        "Unsupported WAVE_FORMAT_EXTENSIBLE SubFormat GUID".into(),
                    ));
                }
            }
            fmt_info = Some((fmt, channels, sample_rate, bits_per_sample, valid_bits));
        } else if chunk_id == b"data" {
            data_range = Some(header_end..data_end);
        }

        if fmt_info.is_some() && data_range.is_some() {
            break;
        }

        let next_pos = data_end
            .checked_add(chunk_size & 1)
            .ok_or_else(|| DspError::InvalidAudio("WAV chunk padding offset overflow".into()))?;
        if next_pos > bytes.len() {
            return Err(DspError::InvalidAudio("Truncated WAV chunk padding".into()));
        }
        pos = next_pos;
    }

    let (fmt_tag, channels, sample_rate, bits_per_sample, valid_bits) =
        fmt_info.ok_or_else(|| DspError::InvalidAudio("Missing fmt chunk".into()))?;
    let data_range =
        data_range.ok_or_else(|| DspError::InvalidAudio("Missing data chunk".into()))?;
    if channels == 0 || sample_rate == 0 {
        return Err(DspError::InvalidAudio(
            "Invalid WAV channels or sample_rate".into(),
        ));
    }
    if bits_per_sample == 0 || (bits_per_sample % 8) != 0 {
        return Err(DspError::InvalidAudio("Invalid bits_per_sample".into()));
    }
    let frame_stride = ((bits_per_sample / 8) as usize)
        .checked_mul(channels as usize)
        .ok_or_else(|| DspError::InvalidAudio("WAV frame stride overflow".into()))?;
    if frame_stride == 0 {
        return Err(DspError::InvalidAudio("Invalid WAV frame stride".into()));
    }

    Ok(WavHeaderInfo {
        fmt_tag,
        channels,
        sample_rate,
        bits_per_sample,
        valid_bits,
        data_range,
    })
}

#[inline]
fn sanitize_downmixed_f64(avg: f64) -> f32 {
    if avg.is_finite() {
        let out = avg as f32;
        if out.is_finite() {
            return out;
        }
    }
    0.0
}

fn decode_f64_downmix(data: &[u8], channels: u16, sample_rate: u32) -> DecodedWav {
    let ch = channels as usize;
    let frame_stride = ch * 8;
    let frame_count = data.len() / frame_stride;
    let inv_ch = 1.0_f64 / (ch as f64);
    let mut mono = Vec::with_capacity(frame_count);

    for frame in data.chunks_exact(frame_stride) {
        let mut sum = 0.0_f64;
        for sample_bytes in frame.chunks_exact(8) {
            let s = f64::from_le_bytes(sample_bytes.try_into().unwrap());
            if s.is_finite() {
                sum += s;
            }
        }
        mono.push(sanitize_downmixed_f64(sum * inv_ch));
    }

    DecodedWav {
        sample_rate,
        channels,
        mono,
    }
}

fn decode_msb_i32_downmix(data: &[u8], channels: u16, sample_rate: u32) -> DecodedWav {
    let ch = channels as usize;
    let frame_stride = ch * 4;
    let frame_count = data.len() / frame_stride;
    let inv_ch = 1.0_f64 / (ch as f64);
    let mut mono = Vec::with_capacity(frame_count);

    for frame in data.chunks_exact(frame_stride) {
        let mut sum = 0.0_f64;
        for sample_bytes in frame.chunks_exact(4) {
            let s = i32::from_le_bytes(sample_bytes.try_into().unwrap());
            sum += (s as f64) / 2_147_483_648.0;
        }
        mono.push((sum * inv_ch) as f32);
    }

    DecodedWav {
        sample_rate,
        channels,
        mono,
    }
}

/// Pure-Rust WAV decoder supporting PCM 8/16/24/32-bit and IEEE float 32/64-bit
/// (including `WAVE_FORMAT_EXTENSIBLE`), downmixing multi-channel audio cleanly to mono `Vec<f32>`.
pub fn decode_wav_bytes(bytes: &[u8]) -> Result<DecodedWav, DspError> {
    let info = inspect_wav_headers(bytes)?;
    let data = &bytes[info.data_range];
    let ch = info.channels as usize;
    let bps = (info.bits_per_sample / 8) as usize;
    let frame_stride = ch * bps;

    // 64-bit IEEE float
    if info.fmt_tag == 3 && info.bits_per_sample == 64 {
        return Ok(decode_f64_downmix(data, info.channels, info.sample_rate));
    }

    // MSB-aligned <32-bit PCM in a 32-bit WAVE_FORMAT_EXTENSIBLE container
    if info.fmt_tag == 1 && info.bits_per_sample == 32 && info.valid_bits < 32 {
        return Ok(decode_msb_i32_downmix(data, info.channels, info.sample_rate));
    }

    if !data.len().is_multiple_of(frame_stride) {
        return Err(DspError::InvalidAudio("Truncated WAV frame".into()));
    }

    let frame_count = data.len() / frame_stride;
    let inv_ch = 1.0_f64 / (ch as f64);
    let mut mono = Vec::with_capacity(frame_count);

    match (info.fmt_tag, info.bits_per_sample) {
        (1, 8) => {
            const SCALE: f64 = 1.0 / 128.0;
            if ch == 1 {
                for &b in data {
                    mono.push((((b as i32) - 128) as f32) * (1.0 / 128.0));
                }
            } else {
                for frame in data.chunks_exact(frame_stride) {
                    let mut sum = 0.0_f64;
                    for &b in frame {
                        sum += ((b as i32) - 128) as f64 * SCALE;
                    }
                    mono.push((sum * inv_ch) as f32);
                }
            }
        }
        (1, 16) => {
            const SCALE_F32: f32 = 1.0 / 32768.0;
            const SCALE_F64: f64 = 1.0 / 32768.0;
            if ch == 1 {
                for sample_bytes in data.chunks_exact(2) {
                    let s = i16::from_le_bytes([sample_bytes[0], sample_bytes[1]]);
                    mono.push((s as f32) * SCALE_F32);
                }
            } else {
                for frame in data.chunks_exact(frame_stride) {
                    let mut sum = 0.0_f64;
                    for sample_bytes in frame.chunks_exact(2) {
                        let s = i16::from_le_bytes([sample_bytes[0], sample_bytes[1]]);
                        sum += (s as f64) * SCALE_F64;
                    }
                    mono.push((sum * inv_ch) as f32);
                }
            }
        }
        (1, 24) => {
            const SCALE: f64 = 1.0 / 8_388_608.0;
            if ch == 1 {
                for sample_bytes in data.chunks_exact(3) {
                    let s = (sample_bytes[0] as i32)
                        | ((sample_bytes[1] as i32) << 8)
                        | ((sample_bytes[2] as i8 as i32) << 16);
                    mono.push(((s as f64) * SCALE) as f32);
                }
            } else {
                for frame in data.chunks_exact(frame_stride) {
                    let mut sum = 0.0_f64;
                    for sample_bytes in frame.chunks_exact(3) {
                        let s = (sample_bytes[0] as i32)
                            | ((sample_bytes[1] as i32) << 8)
                            | ((sample_bytes[2] as i8 as i32) << 16);
                        sum += (s as f64) * SCALE;
                    }
                    mono.push((sum * inv_ch) as f32);
                }
            }
        }
        (1, 32) => {
            const SCALE: f64 = 1.0 / 2_147_483_648.0;
            if ch == 1 {
                for sample_bytes in data.chunks_exact(4) {
                    let s = i32::from_le_bytes([
                        sample_bytes[0],
                        sample_bytes[1],
                        sample_bytes[2],
                        sample_bytes[3],
                    ]);
                    mono.push(((s as f64) * SCALE) as f32);
                }
            } else {
                for frame in data.chunks_exact(frame_stride) {
                    let mut sum = 0.0_f64;
                    for sample_bytes in frame.chunks_exact(4) {
                        let s = i32::from_le_bytes([
                            sample_bytes[0],
                            sample_bytes[1],
                            sample_bytes[2],
                            sample_bytes[3],
                        ]);
                        sum += (s as f64) * SCALE;
                    }
                    mono.push((sum * inv_ch) as f32);
                }
            }
        }
        (3, 32) => {
            if ch == 1 {
                for sample_bytes in data.chunks_exact(4) {
                    let s = f32::from_le_bytes([
                        sample_bytes[0],
                        sample_bytes[1],
                        sample_bytes[2],
                        sample_bytes[3],
                    ]);
                    mono.push(if s.is_finite() { s } else { 0.0 });
                }
            } else {
                for frame in data.chunks_exact(frame_stride) {
                    let mut sum = 0.0_f64;
                    for sample_bytes in frame.chunks_exact(4) {
                        let s = f32::from_le_bytes([
                            sample_bytes[0],
                            sample_bytes[1],
                            sample_bytes[2],
                            sample_bytes[3],
                        ]);
                        if s.is_finite() {
                            sum += s as f64;
                        }
                    }
                    mono.push(sanitize_downmixed_f64(sum * inv_ch));
                }
            }
        }
        _ => {
            return Err(DspError::InvalidAudio(format!(
                "Unsupported WAV format={} bits_per_sample={}",
                info.fmt_tag, info.bits_per_sample
            )));
        }
    }

    Ok(DecodedWav {
        sample_rate: info.sample_rate,
        channels: info.channels,
        mono,
    })
}
