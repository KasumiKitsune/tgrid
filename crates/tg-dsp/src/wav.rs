use crate::DspError;
use hound::{SampleFormat, WavReader};
use std::io::Cursor;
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

    // Fallback for 64-bit IEEE float (not supported by hound)
    if info.fmt_tag == 3 && info.bits_per_sample == 64 {
        return Ok(decode_f64_downmix(
            &bytes[info.data_range],
            info.channels,
            info.sample_rate,
        ));
    }

    // Fallback for MSB-aligned <32-bit PCM in a 32-bit WAVE_FORMAT_EXTENSIBLE container
    // (hound masks off the top byte expecting LSB alignment)
    if info.fmt_tag == 1 && info.bits_per_sample == 32 && info.valid_bits < 32 {
        return Ok(decode_msb_i32_downmix(
            &bytes[info.data_range],
            info.channels,
            info.sample_rate,
        ));
    }

    let reader = WavReader::new(Cursor::new(bytes))
        .map_err(|e| DspError::InvalidAudio(format!("Invalid WAV: {e}")))?;
    let spec = reader.spec();
    let ch = spec.channels as usize;
    if ch == 0 || spec.sample_rate == 0 {
        return Err(DspError::InvalidAudio(
            "Invalid WAV channels or sample_rate".into(),
        ));
    }
    let inv_ch = 1.0_f64 / (ch as f64);
    let mut mono = Vec::with_capacity(reader.duration() as usize);

    match (spec.sample_format, spec.bits_per_sample) {
        (SampleFormat::Int, 8 | 16 | 24 | 32) => {
            let scale = 1.0_f64 / ((1u64 << (spec.bits_per_sample - 1)) as f64);
            let mut sum = 0.0_f64;
            let mut c = 0usize;
            for sample in reader.into_samples::<i32>() {
                let s = sample
                    .map_err(|e| DspError::InvalidAudio(format!("WAV sample decode error: {e}")))?;
                sum += (s as f64) * scale;
                c += 1;
                if c == ch {
                    mono.push((sum * inv_ch) as f32);
                    sum = 0.0;
                    c = 0;
                }
            }
            if c != 0 {
                return Err(DspError::InvalidAudio("Truncated WAV frame".into()));
            }
        }
        (SampleFormat::Float, 32) => {
            let mut sum = 0.0_f64;
            let mut c = 0usize;
            for sample in reader.into_samples::<f32>() {
                let s = sample.map_err(|e| {
                    DspError::InvalidAudio(format!("WAV float sample decode error: {e}"))
                })?;
                if s.is_finite() {
                    sum += s as f64;
                }
                c += 1;
                if c == ch {
                    mono.push(sanitize_downmixed_f64(sum * inv_ch));
                    sum = 0.0;
                    c = 0;
                }
            }
            if c != 0 {
                return Err(DspError::InvalidAudio("Truncated WAV frame".into()));
            }
        }
        _ => {
            return Err(DspError::InvalidAudio(format!(
                "Unsupported WAV format={:?} bits_per_sample={}",
                spec.sample_format, spec.bits_per_sample
            )));
        }
    }

    Ok(DecodedWav {
        sample_rate: spec.sample_rate,
        channels: spec.channels,
        mono,
    })
}
