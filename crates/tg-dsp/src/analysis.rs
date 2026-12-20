use crate::fft::{build_gaussian_window, pre_emphasis};
use crate::DspError;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::sync::Arc;
use tg_core::fft_pow2::{dot_f32_simd, plan_real_fft_f32, Pow2RealFftF32};
use tg_core::model::LinearSeg;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PitchPoint {
    pub t: f64,
    pub f0: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormantPoint {
    pub t: f64,
    pub freqs: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntensityPoint {
    pub t: f64,
    /// Gaussian-weighted frame RMS intensity in uncalibrated dB (re 2e-5 FS, Praat convention; floored at 0.0 dB).
    pub db: f64,
}

/// Configuration parameters for acoustic analysis (F0 pitch, LPC formants, and intensity).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AcousticConfig {
    /// Minimum detectable F0 in Hz (default: `68.0`).
    pub pitch_floor_hz: f64,
    /// Maximum detectable F0 in Hz (default: `700.0`).
    pub pitch_ceiling_hz: f64,
    /// Pitch analysis window duration in seconds (default: `0.028`;
    /// respected directly for time resolution and dynamically shortened on sub-window clips).
    pub pitch_window_sec: f64,
    /// Pitch frame hop in seconds (default: `0.006`).
    pub pitch_hop_sec: f64,
    /// Voice-band zero-phase Butterworth lowpass -3 dB cutoff in Hz for F0 pre-filtering (default: `1700.0`).
    pub pitch_lowpass_hz: f64,
    /// Maximum formant frequency / Nyquist target in Hz (default: `5500.0`;
    /// e.g. `5000.0` for adult male voices, `5500.0` for adult female / general speech, `8000.0` for young children).
    pub max_formant_hz: f64,
    /// Formant analysis window duration in seconds (default: `0.030`).
    pub formant_window_sec: f64,
    /// Formant frame hop in seconds (default: `0.010`).
    pub formant_hop_sec: f64,
    /// Optional explicit LPC order override (`None` = adaptive `round(eff_sr / 1000) + 2` clamped to `10..=24`).
    pub lpc_order: Option<usize>,
    /// Effective intensity analysis window duration in seconds (default: `0.032`;
    /// evaluated over a `2 * intensity_window_sec` Praat Gaussian span to suppress low-F0 ripple).
    pub intensity_window_sec: f64,
    /// Intensity frame hop in seconds (default: `0.010`).
    pub intensity_hop_sec: f64,
}

impl Default for AcousticConfig {
    fn default() -> Self {
        Self {
            pitch_floor_hz: 68.0,
            pitch_ceiling_hz: 700.0,
            pitch_window_sec: 0.028,
            pitch_hop_sec: 0.006,
            pitch_lowpass_hz: 1700.0,
            max_formant_hz: 5500.0,
            formant_window_sec: 0.030,
            formant_hop_sec: 0.010,
            lpc_order: None,
            intensity_window_sec: 0.032,
            intensity_hop_sec: 0.010,
        }
    }
}

impl AcousticConfig {
    fn validate(&self) -> Result<(), DspError> {
        let check_pos = |name: &str, v: f64| -> Result<(), DspError> {
            if !v.is_finite() || v <= 0.0 {
                return Err(DspError::InvalidAudio(format!(
                    "AcousticConfig.{name} must be finite and > 0, got {v}"
                )));
            }
            Ok(())
        };
        check_pos("pitch_floor_hz", self.pitch_floor_hz)?;
        check_pos("pitch_ceiling_hz", self.pitch_ceiling_hz)?;
        if self.pitch_ceiling_hz <= self.pitch_floor_hz {
            return Err(DspError::InvalidAudio(format!(
                "AcousticConfig.pitch_ceiling_hz ({}) must exceed pitch_floor_hz ({})",
                self.pitch_ceiling_hz, self.pitch_floor_hz
            )));
        }
        check_pos("pitch_window_sec", self.pitch_window_sec)?;
        check_pos("pitch_hop_sec", self.pitch_hop_sec)?;
        check_pos("pitch_lowpass_hz", self.pitch_lowpass_hz)?;
        check_pos("max_formant_hz", self.max_formant_hz)?;
        check_pos("formant_window_sec", self.formant_window_sec)?;
        check_pos("formant_hop_sec", self.formant_hop_sec)?;
        check_pos("intensity_window_sec", self.intensity_window_sec)?;
        check_pos("intensity_hop_sec", self.intensity_hop_sec)?;
        if let Some(ord) = self.lpc_order {
            if !(2..=64).contains(&ord) {
                return Err(DspError::InvalidAudio(format!(
                    "AcousticConfig.lpc_order must be in 2..=64, got {ord}"
                )));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSummary {
    pub sample_rate: u32,
    pub sample_count: usize,
    pub duration: f64,
    pub peak_amplitude: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioAnalysisSummary {
    pub session_id: u32,
    pub sample_rate: u32,
    pub sample_count: usize,
    pub duration: f64,
    pub offset: f64,
    pub peak_amplitude: f32,
    pub spec_max_db: f64,
    pub f0_floor: f64,
    pub f0_ceil: f64,
    pub pitch_track: Vec<PitchPoint>,
    pub formant_track: Vec<FormantPoint>,
    #[serde(default)]
    pub intensity_track: Vec<IntensityPoint>,
}

#[derive(Debug, Clone)]
pub struct AudioAnalysis {
    pub sample_rate: u32,
    pub offset: f64,
    pub raw: Arc<Vec<f32>>,
    pub pre: Arc<Vec<f32>>,
    pub fft_size: usize,
    pub half_win: usize,
    pub g_win: Arc<Vec<f64>>,
    pub g_win_f32: Arc<Vec<f32>>,
    pub peak_amplitude: f32,
    pub spec_max_db: f64,
    pub max_rms: f64,
    pub ref_rms: f64,
    pub acoustics_computed: bool,
    pub pitch_track: Vec<PitchPoint>,
    pub f0_floor: f64,
    pub f0_ceil: f64,
    pub formant_track: Vec<FormantPoint>,
    pub intensity_track: Vec<IntensityPoint>,
}

/// Magic bytes `"TGAS"` (little-endian `u32`) identifying a packed `AudioAnalysisSummary` binary frame.
pub const PACKED_AUDIO_ANALYSIS_MAGIC: u32 = u32::from_le_bytes(*b"TGAS");
/// Binary format version for packed `AudioAnalysisSummary` frames.
pub const PACKED_AUDIO_ANALYSIS_VERSION: u32 = 1;
/// Fixed header size in bytes (80 bytes, 8-byte aligned for zero-copy `Float64Array` track views).
pub const PACKED_AUDIO_ANALYSIS_HEADER_BYTES: usize = 80;

/// Pack `AudioAnalysisSummary` scalars and track slices directly into a compact little-endian
/// binary frame without cloning any track vectors.
///
/// Layout (all little-endian, header is 80 bytes):
/// - `[0..4]`   `u32` magic (`PACKED_AUDIO_ANALYSIS_MAGIC`)
/// - `[4..8]`   `u32` version (`PACKED_AUDIO_ANALYSIS_VERSION`)
/// - `[8..12]`  `u32` `session_id`
/// - `[12..16]` `u32` `sample_rate`
/// - `[16..24]` `u64` `sample_count`
/// - `[24..32]` `f64` `duration`
/// - `[32..40]` `f64` `offset`
/// - `[40..44]` `f32` `peak_amplitude`
/// - `[44..48]` `u32` `pitch_len`
/// - `[48..56]` `f64` `spec_max_db`
/// - `[56..64]` `f64` `f0_floor`
/// - `[64..72]` `f64` `f0_ceil`
/// - `[72..76]` `u32` `formant_len`
/// - `[76..80]` `u32` `intensity_len`
/// - Pitch section (`pitch_len * 16` bytes): `[f64 t, f64 f0_or_nan]` (`None` => `NaN`)
/// - Formant section (`formant_len * 32` bytes): `[f64 t, f64 f1_or_nan, f64 f2_or_nan, f64 f3_or_nan]`
/// - Intensity section (`intensity_len * 16` bytes): `[f64 t, f64 db]`
#[allow(clippy::too_many_arguments)]
pub fn pack_audio_analysis_tracks_le(
    session_id: u32,
    sample_rate: u32,
    sample_count: usize,
    duration: f64,
    offset: f64,
    peak_amplitude: f32,
    spec_max_db: f64,
    f0_floor: f64,
    f0_ceil: f64,
    pitch_track: &[PitchPoint],
    formant_track: &[FormantPoint],
    intensity_track: &[IntensityPoint],
) -> Result<Vec<u8>, DspError> {
    let pitch_len = u32::try_from(pitch_track.len())
        .map_err(|_| DspError::InvalidAudio("Pitch track length exceeds u32".into()))?;
    let formant_len = u32::try_from(formant_track.len())
        .map_err(|_| DspError::InvalidAudio("Formant track length exceeds u32".into()))?;
    let intensity_len = u32::try_from(intensity_track.len())
        .map_err(|_| DspError::InvalidAudio("Intensity track length exceeds u32".into()))?;

    let pitch_bytes = pitch_track
        .len()
        .checked_mul(16)
        .ok_or_else(|| DspError::InvalidAudio("Packed pitch track size overflow".into()))?;
    let formant_bytes = formant_track
        .len()
        .checked_mul(32)
        .ok_or_else(|| DspError::InvalidAudio("Packed formant track size overflow".into()))?;
    let intensity_bytes = intensity_track
        .len()
        .checked_mul(16)
        .ok_or_else(|| DspError::InvalidAudio("Packed intensity track size overflow".into()))?;
    let total_bytes = PACKED_AUDIO_ANALYSIS_HEADER_BYTES
        .checked_add(pitch_bytes)
        .and_then(|n| n.checked_add(formant_bytes))
        .and_then(|n| n.checked_add(intensity_bytes))
        .ok_or_else(|| DspError::InvalidAudio("Packed audio analysis size overflow".into()))?;

    let mut out = Vec::with_capacity(total_bytes);
    out.extend_from_slice(&PACKED_AUDIO_ANALYSIS_MAGIC.to_le_bytes());
    out.extend_from_slice(&PACKED_AUDIO_ANALYSIS_VERSION.to_le_bytes());
    out.extend_from_slice(&session_id.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_count as u64).to_le_bytes());
    out.extend_from_slice(&duration.to_le_bytes());
    out.extend_from_slice(&offset.to_le_bytes());
    out.extend_from_slice(&peak_amplitude.to_le_bytes());
    out.extend_from_slice(&pitch_len.to_le_bytes());
    out.extend_from_slice(&spec_max_db.to_le_bytes());
    out.extend_from_slice(&f0_floor.to_le_bytes());
    out.extend_from_slice(&f0_ceil.to_le_bytes());
    out.extend_from_slice(&formant_len.to_le_bytes());
    out.extend_from_slice(&intensity_len.to_le_bytes());
    debug_assert_eq!(out.len(), PACKED_AUDIO_ANALYSIS_HEADER_BYTES);

    for pt in pitch_track {
        out.extend_from_slice(&pt.t.to_le_bytes());
        out.extend_from_slice(&pt.f0.unwrap_or(f64::NAN).to_le_bytes());
    }
    for pt in formant_track {
        if pt.freqs.len() > 3 {
            return Err(DspError::InvalidAudio(format!(
                "FormantPoint has {} frequencies; packed frame supports at most 3",
                pt.freqs.len()
            )));
        }
        out.extend_from_slice(&pt.t.to_le_bytes());
        let f1 = pt.freqs.first().copied().unwrap_or(f64::NAN);
        let f2 = pt.freqs.get(1).copied().unwrap_or(f64::NAN);
        let f3 = pt.freqs.get(2).copied().unwrap_or(f64::NAN);
        out.extend_from_slice(&f1.to_le_bytes());
        out.extend_from_slice(&f2.to_le_bytes());
        out.extend_from_slice(&f3.to_le_bytes());
    }
    for pt in intensity_track {
        out.extend_from_slice(&pt.t.to_le_bytes());
        out.extend_from_slice(&pt.db.to_le_bytes());
    }
    debug_assert_eq!(out.len(), total_bytes);
    Ok(out)
}

/// Unpack a little-endian binary frame produced by [`pack_audio_analysis_tracks_le`] back into
/// an [`AudioAnalysisSummary`].
pub fn unpack_audio_analysis_summary_le(packed: &[u8]) -> Result<AudioAnalysisSummary, DspError> {
    if packed.len() < PACKED_AUDIO_ANALYSIS_HEADER_BYTES {
        return Err(DspError::InvalidAudio(format!(
            "Truncated packed audio analysis header: expected at least {} bytes, got {}",
            PACKED_AUDIO_ANALYSIS_HEADER_BYTES,
            packed.len()
        )));
    }
    let read_u32 = |off: usize| -> u32 {
        u32::from_le_bytes(packed[off..off + 4].try_into().expect("4 bytes"))
    };
    let read_u64 = |off: usize| -> u64 {
        u64::from_le_bytes(packed[off..off + 8].try_into().expect("8 bytes"))
    };
    let read_f32 = |off: usize| -> f32 {
        f32::from_le_bytes(packed[off..off + 4].try_into().expect("4 bytes"))
    };
    let read_f64 = |off: usize| -> f64 {
        f64::from_le_bytes(packed[off..off + 8].try_into().expect("8 bytes"))
    };

    let magic = read_u32(0);
    if magic != PACKED_AUDIO_ANALYSIS_MAGIC {
        return Err(DspError::InvalidAudio(format!(
            "Invalid packed audio analysis magic: 0x{magic:08x}"
        )));
    }
    let version = read_u32(4);
    if version != PACKED_AUDIO_ANALYSIS_VERSION {
        return Err(DspError::InvalidAudio(format!(
            "Unsupported packed audio analysis version: {version}"
        )));
    }

    let session_id = read_u32(8);
    let sample_rate = read_u32(12);
    let sample_count_u64 = read_u64(16);
    let sample_count = usize::try_from(sample_count_u64).map_err(|_| {
        DspError::InvalidAudio("Packed sample_count exceeds platform usize".into())
    })?;
    let duration = read_f64(24);
    let offset = read_f64(32);
    let peak_amplitude = read_f32(40);
    let pitch_len = read_u32(44) as usize;
    let spec_max_db = read_f64(48);
    let f0_floor = read_f64(56);
    let f0_ceil = read_f64(64);
    let formant_len = read_u32(72) as usize;
    let intensity_len = read_u32(76) as usize;

    let expected_bytes = PACKED_AUDIO_ANALYSIS_HEADER_BYTES
        .checked_add(pitch_len.checked_mul(16).ok_or_else(|| {
            DspError::InvalidAudio("Packed pitch track length overflow".into())
        })?)
        .and_then(|n| n.checked_add(formant_len.checked_mul(32)?))
        .and_then(|n| n.checked_add(intensity_len.checked_mul(16)?))
        .ok_or_else(|| DspError::InvalidAudio("Packed audio analysis size overflow".into()))?;
    if packed.len() < expected_bytes {
        return Err(DspError::InvalidAudio(format!(
            "Truncated packed audio analysis payload: expected {expected_bytes} bytes, got {}",
            packed.len()
        )));
    }

    let mut pos = PACKED_AUDIO_ANALYSIS_HEADER_BYTES;
    let mut pitch_track = Vec::with_capacity(pitch_len);
    for _ in 0..pitch_len {
        let t = read_f64(pos);
        let raw_f0 = read_f64(pos + 8);
        pos += 16;
        pitch_track.push(PitchPoint {
            t,
            f0: if raw_f0.is_nan() { None } else { Some(raw_f0) },
        });
    }

    let mut formant_track = Vec::with_capacity(formant_len);
    for _ in 0..formant_len {
        let t = read_f64(pos);
        let f1 = read_f64(pos + 8);
        let f2 = read_f64(pos + 16);
        let f3 = read_f64(pos + 24);
        pos += 32;
        let freqs = if f1.is_nan() {
            Vec::new()
        } else if f2.is_nan() {
            vec![f1]
        } else if f3.is_nan() {
            vec![f1, f2]
        } else {
            vec![f1, f2, f3]
        };
        formant_track.push(FormantPoint { t, freqs });
    }

    let mut intensity_track = Vec::with_capacity(intensity_len);
    for _ in 0..intensity_len {
        let t = read_f64(pos);
        let db = read_f64(pos + 8);
        pos += 16;
        intensity_track.push(IntensityPoint { t, db });
    }

    Ok(AudioAnalysisSummary {
        session_id,
        sample_rate,
        sample_count,
        duration,
        offset,
        peak_amplitude,
        spec_max_db,
        f0_floor,
        f0_ceil,
        pitch_track,
        formant_track,
        intensity_track,
    })
}

impl AudioAnalysisSummary {
    pub fn pack_le(&self) -> Result<Vec<u8>, DspError> {
        pack_audio_analysis_tracks_le(
            self.session_id,
            self.sample_rate,
            self.sample_count,
            self.duration,
            self.offset,
            self.peak_amplitude,
            self.spec_max_db,
            self.f0_floor,
            self.f0_ceil,
            &self.pitch_track,
            &self.formant_track,
            &self.intensity_track,
        )
    }
}

impl AudioAnalysis {
    pub fn to_summary(&self, session_id: u32) -> AudioAnalysisSummary {
        AudioAnalysisSummary {
            session_id,
            sample_rate: self.sample_rate,
            sample_count: self.raw.len(),
            duration: self.raw.len() as f64 / self.sample_rate as f64,
            offset: self.offset,
            peak_amplitude: self.peak_amplitude,
            spec_max_db: self.spec_max_db,
            f0_floor: self.f0_floor,
            f0_ceil: self.f0_ceil,
            pitch_track: self.pitch_track.clone(),
            formant_track: self.formant_track.clone(),
            intensity_track: self.intensity_track.clone(),
        }
    }

    /// Pack this analysis summary directly into a little-endian binary frame without cloning
    /// `pitch_track`, `formant_track`, or `intensity_track`.
    pub fn pack_summary_le(&self, session_id: u32) -> Result<Vec<u8>, DspError> {
        pack_audio_analysis_tracks_le(
            session_id,
            self.sample_rate,
            self.raw.len(),
            self.raw.len() as f64 / self.sample_rate as f64,
            self.offset,
            self.peak_amplitude,
            self.spec_max_db,
            self.f0_floor,
            self.f0_ceil,
            &self.pitch_track,
            &self.formant_track,
            &self.intensity_track,
        )
    }

    /// Find nearest waveform zero-crossing within `max_window_sec` around `t`.
    pub fn find_nearest_zero_crossing(&self, t: f64, max_window_sec: f64) -> f64 {
        if self.sample_rate == 0
            || !self.offset.is_finite()
            || !t.is_finite()
            || !max_window_sec.is_finite()
            || max_window_sec < 0.0
        {
            return t;
        }
        let sr = self.sample_rate as f64;
        let len = self.raw.len() as isize;
        if len < 2 {
            return t;
        }
        let rel_center = (t - self.offset) * sr;
        let rel_lo = (t - max_window_sec - self.offset) * sr;
        let rel_hi = (t + max_window_sec - self.offset) * sr;
        if !rel_center.is_finite() || !rel_lo.is_finite() || !rel_hi.is_finite() {
            return t;
        }
        let lo_bound = (rel_lo.floor() as isize).saturating_sub(1).max(0);
        let hi_bound = (rel_hi.ceil() as isize).min(len - 2);
        if lo_bound > hi_bound {
            return t;
        }
        let center_idx = (rel_center.floor() as isize).clamp(lo_bound, hi_bound);
        let max_rad = (center_idx - lo_bound).max(hi_bound - center_idx);

        let mut best_time: Option<f64> = None;
        let mut best_dist = f64::INFINITY;
        let mut stop_after: Option<isize> = None;

        for d in 0..=max_rad {
            if let Some(limit_d) = stop_after {
                if d > limit_d {
                    break;
                }
            }
            let pair = [-d, d];
            let offsets: &[isize] = if d == 0 { &[0] } else { &pair };
            for &off in offsets {
                let i = center_idx + off;
                if i >= lo_bound && i <= hi_bound {
                    let r0 = self.raw[i as usize];
                    let r1 = self.raw[(i + 1) as usize];
                    if !r0.is_finite() || !r1.is_finite() {
                        continue;
                    }
                    let s0 = r0 as f64;
                    let s1 = r1 as f64;
                    if s0 == 0.0 && s1 == 0.0 {
                        continue;
                    }
                    if (s0 <= 0.0 && s1 >= 0.0) || (s0 >= 0.0 && s1 <= 0.0) {
                        let denom = s0.abs() + s1.abs();
                        let raw_frac = if denom > 0.0 { s0.abs() / denom } else { 0.0 };
                        let frac = if raw_frac.is_finite() {
                            raw_frac.clamp(0.0, 1.0)
                        } else {
                            0.0
                        };
                        let zc_time = self.offset + (i as f64 + frac) / sr;
                        let dist = (zc_time - t).abs();
                        if dist <= max_window_sec + 1e-12 && dist < best_dist {
                            best_dist = dist;
                            best_time = Some(zc_time);
                            if stop_after.is_none() {
                                stop_after = Some(d.saturating_add(1));
                            }
                        }
                    }
                }
            }
        }
        best_time.unwrap_or(t)
    }

    /// Compute SVG `<path d="...">` waveform envelope polygon across piecewise-linear band segments.
    pub fn compute_waveform_path(&self, segs: &[LinearSeg], y: f64, h: f64) -> String {
        if self.raw.is_empty()
            || segs.is_empty()
            || self.sample_rate == 0
            || !y.is_finite()
            || !h.is_finite()
            || h <= 0.0
        {
            return String::new();
        }
        let sr = self.sample_rate as f64;
        let len = self.raw.len();
        let mid_y = y + h * 0.5;
        let amp_scale = (h * 0.46) / (self.peak_amplitude.max(1e-4) as f64);

        let mut out = String::new();
        for seg in segs {
            if seg.collapsed
                || !seg.x0.is_finite()
                || !seg.x1.is_finite()
                || !seg.t0.is_finite()
                || !seg.t1.is_finite()
            {
                continue;
            }
            let w = seg.x1 - seg.x0;
            let dt = seg.t1 - seg.t0;
            if !w.is_finite() || !dt.is_finite() || w < 0.5 || dt <= 0.0 {
                continue;
            }
            let cols = (w.ceil() as usize).clamp(2, 4096);
            let mut top_pts: Vec<(f64, f64)> = Vec::with_capacity(cols);
            let mut bot_pts: Vec<(f64, f64)> = Vec::with_capacity(cols);

            for c in 0..cols {
                let f0 = c as f64 / cols as f64;
                let f1 = (c + 1) as f64 / cols as f64;
                let ta = seg.t0 + f0 * dt - self.offset;
                let tb = seg.t0 + f1 * dt - self.offset;
                let ia = ((ta * sr).floor() as isize).clamp(0, len as isize - 1) as usize;
                let ib = ((tb * sr).ceil() as isize).clamp((ia + 1) as isize, len as isize) as usize;

                let mut vmin = 0.0_f32;
                let mut vmax = 0.0_f32;
                let mut any_finite = false;
                for &raw_s in &self.raw[ia..ib] {
                    let s = if raw_s.is_finite() { raw_s } else { 0.0 };
                    if !any_finite {
                        vmin = s;
                        vmax = s;
                        any_finite = true;
                    } else {
                        if s < vmin {
                            vmin = s;
                        }
                        if s > vmax {
                            vmax = s;
                        }
                    }
                }
                let x = seg.x0 + (c as f64 + 0.5) / (cols as f64) * w;
                let y_top = (mid_y - (vmax as f64) * amp_scale).clamp(y, y + h);
                let y_bot = (mid_y - (vmin as f64) * amp_scale).clamp(y, y + h);
                top_pts.push((x, y_top));
                bot_pts.push((x, y_bot));
            }

            if let Some(&(x0, y0)) = top_pts.first() {
                use std::fmt::Write;
                let _ = write!(out, "M{:.2},{:.2}", x0, y0);
                for &(px, py) in &top_pts[1..] {
                    let _ = write!(out, "L{:.2},{:.2}", px, py);
                }
                for &(px, py) in bot_pts.iter().rev() {
                    let _ = write!(out, "L{:.2},{:.2}", px, py);
                }
                out.push('Z');
            }
        }
        out
    }
}

pub fn summarize_pcm_f32(samples: &[f32], sample_rate: u32) -> Result<AudioSummary, DspError> {
    if sample_rate == 0 {
        return Err(DspError::InvalidAudio("sample_rate must be > 0".into()));
    }
    let peak_amplitude = samples.iter().fold(0.0_f32, |acc, &s| {
        if s.is_finite() {
            acc.max(s.abs())
        } else {
            acc
        }
    });
    Ok(AudioSummary {
        sample_rate,
        sample_count: samples.len(),
        duration: samples.len() as f64 / sample_rate as f64,
        peak_amplitude,
    })
}

fn percentile_sorted(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let pos = (q.clamp(0.0, 1.0) * (sorted.len() - 1) as f64).clamp(0.0, (sorted.len() - 1) as f64);
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    if lo == hi {
        sorted[lo]
    } else {
        let frac = pos - lo as f64;
        sorted[lo] * (1.0 - frac) + sorted[hi] * frac
    }
}

#[derive(Clone, Copy)]
struct PitchCand {
    f0: f64,
    score: f64,
}

#[derive(Clone, Copy)]
struct PitchFrameObs {
    t: f64,
    hf_ratio: f64,
    zcr_hz: f64,
    cands: [PitchCand; 4],
    cand_len: u8,
}

impl PitchFrameObs {
    #[inline]
    fn empty(t: f64, hf_ratio: f64, zcr_hz: f64) -> Self {
        Self {
            t,
            hf_ratio,
            zcr_hz,
            cands: [PitchCand { f0: 0.0, score: 0.0 }; 4],
            cand_len: 0,
        }
    }

    #[inline]
    fn cand_slice(&self) -> &[PitchCand] {
        &self.cands[..self.cand_len as usize]
    }
}

/// Solve all complex roots of monic polynomial `z^n + a[1]*z^{n-1} + ... + a[n] = 0`
/// into caller-owned scratch buffer `roots` using Aberth-Ehrlich simultaneous iteration
/// (converges cubically in ~3-8 iterations when warm-started from adjacent frames, or ~12-20
/// from cold circle initialization; capped at 40 iterations for high-order polynomials with
/// closely-spaced poles).
fn solve_lpc_roots_warm_into(
    a: &[f64],
    warm_roots: Option<&[(f64, f64)]>,
    roots: &mut Vec<(f64, f64)>,
) {
    roots.clear();
    let n = a.len().saturating_sub(1);
    if n == 0 {
        return;
    }
    if roots.capacity() < n {
        roots.reserve(n - roots.len());
    }
    if let Some(prev) = warm_roots.filter(|prev| {
        prev.len() == n && prev.iter().all(|&(r, i)| r.is_finite() && i.is_finite())
    }) {
        // Tiny symmetry-breaking perturbation keeps warm roots distinct if two drifted close
        roots.extend(prev.iter().enumerate().map(|(k, &(r, i))| {
            let eps = 1e-4 * ((k as f64) * 0.6180339887 - 0.5);
            (r + eps, i - eps)
        }));
    } else {
        let inv_n = 1.0 / (n as f64);
        roots.extend((0..n).map(|k| {
            let angle = 2.0 * PI * (k as f64 + 0.37) * inv_n + 0.07;
            let rad = 0.88;
            (rad * angle.cos(), rad * angle.sin())
        }));
    }

    for _iter in 0..40 {
        let mut max_step_sq = 0.0_f64;
        for i in 0..n {
            let (zr, zi) = roots[i];
            // Horner's method for P(z) and P'(z)
            let mut pr = 1.0_f64;
            let mut pi = 0.0_f64;
            let mut dpr = 0.0_f64;
            let mut dpi = 0.0_f64;
            for &coeff in &a[1..=n] {
                // dP = dP * z + P
                let ndpr = dpr * zr - dpi * zi + pr;
                let ndpi = dpr * zi + dpi * zr + pi;
                dpr = ndpr;
                dpi = ndpi;
                // P = P * z + coeff
                let npr = pr * zr - pi * zi + coeff;
                let npi = pr * zi + pi * zr;
                pr = npr;
                pi = npi;
            }
            let p_mag_sq = pr * pr + pi * pi;
            if p_mag_sq < 1e-26 {
                continue;
            }
            let dp_mag_sq = dpr * dpr + dpi * dpi;
            if dp_mag_sq < 1e-28 {
                continue;
            }
            // w = P(z) / P'(z)
            let wr = (pr * dpr + pi * dpi) / dp_mag_sq;
            let wi = (pi * dpr - pr * dpi) / dp_mag_sq;

            // Sum_{j != i} 1 / (z_i - z_j)
            let mut sr = 0.0_f64;
            let mut si = 0.0_f64;
            for (j, &(ojr, oji)) in roots.iter().enumerate() {
                if j == i {
                    continue;
                }
                let dr = zr - ojr;
                let di = zi - oji;
                let d2 = dr * dr + di * di;
                if d2 > 1e-24 {
                    sr += dr / d2;
                    si -= di / d2;
                }
            }

            // denom = 1 - w * sum
            let den_r = 1.0 - (wr * sr - wi * si);
            let den_i = -(wr * si + wi * sr);
            let den2 = den_r * den_r + den_i * den_i;
            if den2 > 1e-24 {
                let step_r = (wr * den_r + wi * den_i) / den2;
                let step_i = (wi * den_r - wr * den_i) / den2;
                roots[i].0 -= step_r;
                roots[i].1 -= step_i;
                let step2 = step_r * step_r + step_i * step_i;
                if step2 > max_step_sq {
                    max_step_sq = step2;
                }
            }
        }
        if max_step_sq < 1e-18 {
            break;
        }
    }
}

/// Precomputed bilinear-transformed 2nd-order Butterworth biquad coefficients for
/// zero-phase forward-backward lowpass filtering.
#[derive(Debug, Clone, Copy)]
struct Butterworth2ndCoeffs {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    pad: usize,
}

impl Butterworth2ndCoeffs {
    fn new(sample_rate: f64, cutoff_hz: f64) -> Option<Self> {
        if !sample_rate.is_finite()
            || sample_rate <= 0.0
            || !cutoff_hz.is_finite()
            || cutoff_hz <= 0.0
            || cutoff_hz >= sample_rate * 0.45
        {
            return None;
        }
        let fc = cutoff_hz.min(sample_rate * 0.42);
        let k_scale = (std::f64::consts::SQRT_2 - 1.0).powf(0.25);
        let k = (PI * fc / sample_rate).tan() / k_scale;
        let k2 = k * k;
        let norm = 1.0 / (1.0 + std::f64::consts::SQRT_2 * k + k2);
        let b0 = k2 * norm;
        let b1 = 2.0 * b0;
        let b2 = b0;
        let a1 = 2.0 * (k2 - 1.0) * norm;
        let a2 = (1.0 - std::f64::consts::SQRT_2 * k + k2) * norm;
        let pad = (2.0 * sample_rate / fc).round() as usize;
        Some(Self {
            b0,
            b1,
            b2,
            a1,
            a2,
            pad,
        })
    }

    /// Execute the forward and backward Direct Form II Transposed passes with odd-symmetric
    /// reflected warm-up on a pre-sanitized buffer (all samples finite).
    fn filter_zero_phase_sanitized(&self, buf: &mut [f64], tmp: &mut [f64]) {
        let n = buf.len();
        if n < 2 || tmp.len() < n {
            return;
        }
        let pad = self.pad.min(n - 1);
        let Self {
            b0,
            b1,
            b2,
            a1,
            a2,
            ..
        } = *self;

        // Forward pass (Direct Form II Transposed) with odd-symmetric reflected warm-up
        let x0 = buf[0];
        let x_init = 2.0 * x0 - buf[pad];
        let mut z1 = (1.0 - b0) * x_init;
        let mut z2 = (b2 - a2) * x_init;
        for k_idx in (1..=pad).rev() {
            let x = 2.0 * x0 - buf[k_idx];
            let y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
        }
        for i in 0..n {
            let x = buf[i];
            let y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            tmp[i] = if y.is_finite() { y } else { 0.0 };
        }

        // Backward pass with odd-symmetric reflected warm-up for exact zero phase
        let yn = tmp[n - 1];
        let y_init = 2.0 * yn - tmp[n - 1 - pad];
        let mut z1 = (1.0 - b0) * y_init;
        let mut z2 = (b2 - a2) * y_init;
        for k_idx in (1..=pad).rev() {
            let x = 2.0 * yn - tmp[n - 1 - k_idx];
            let y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
        }
        for i in (0..n).rev() {
            let x = tmp[i];
            let y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            buf[i] = if y.is_finite() { y } else { 0.0 };
        }
    }
}

/// Zero-phase forward-backward 2nd-order Butterworth lowpass filter (`O(N)` independent of `sample_rate`).
///
/// # Transfer Function
/// A single bilinear-transformed 2nd-order Butterworth section with warped parameter `K` has squared
/// magnitude response `|H_1(f)|^2 = 1 / (1 + (tan(pi * f / f_s) / K)^4)`. Applying `H_1` forward
/// and backward cancels phase exactly (`arg(H_eff(f)) = 0`) and yields combined magnitude response:
///
/// `|H_eff(f)| = |H_1(f)|^2 = 1 / (1 + (sqrt(2) - 1) * (tan(pi * f / f_s) / tan(pi * f_c / f_s))^4)`
///
/// where `K = tan(pi * f_c / f_s) / (sqrt(2) - 1)^(1/4)`. This places the combined `-3.01 dB`
/// (`1 / sqrt(2)`) cutoff faithfully at `f_c = cutoff_hz` across any sample rate (8 kHz to 192+ kHz)
/// with unity DC gain, `-24 dB/octave` stopband rolloff, and `C^1`-continuous odd-symmetric
/// boundary reflection warm-up to suppress finite-frame edge transients.
///
/// Non-finite (`NaN` / `±Inf`) samples in `buf` are cleared to `0.0` at entry so a single bad
/// sample never poisons the recursive IIR states.
pub fn lowpass_zero_phase_butterworth_2nd(
    buf: &mut [f64],
    tmp: &mut [f64],
    sample_rate: f64,
    cutoff_hz: f64,
) {
    for v in buf.iter_mut() {
        if !v.is_finite() {
            *v = 0.0;
        }
    }

    let n = buf.len();
    if n < 2 || tmp.len() < n {
        return;
    }
    if let Some(coeffs) = Butterworth2ndCoeffs::new(sample_rate, cutoff_hz) {
        coeffs.filter_zero_phase_sanitized(buf, tmp);
    }
}

/// Extract complex-conjugate vocal-tract formant poles `(freq_hz, bandwidth_hz)` from a
/// monic LPC polynomial's roots into caller-owned scratch buffer `poles`.
///
/// Slightly non-minimum-phase roots (`1.0 <= |z| < 1.05`) are reflected inside the unit circle via
/// their power-spectrum-equivalent conjugate reciprocal `mag_eff = (1.0 / |z|).min(0.9995)`,
/// while divergent roots (`|z| >= 1.05`) are strictly rejected.
fn extract_formant_poles_from_roots_into(
    roots: &[(f64, f64)],
    eff_sr: f64,
    f_nyq: f64,
    poles: &mut Vec<(f64, f64)>,
) {
    poles.clear();
    for &(zr, zi) in roots {
        if !zr.is_finite() || !zi.is_finite() || zi <= 1e-5 {
            continue;
        }
        let mag = (zr * zr + zi * zi).sqrt();
        if !mag.is_finite() || mag <= 0.30 || mag >= 1.05 {
            continue;
        }
        let mag_eff = if mag >= 1.0 {
            (1.0 / mag).min(0.9995)
        } else {
            mag.min(0.9995)
        };
        let theta = zi.atan2(zr);
        let freq = (theta / (2.0 * PI)) * eff_sr;
        let bw = (-mag_eff.ln() / PI) * eff_sr;
        let max_bw = 460.0 + 0.08 * freq;
        if freq >= 190.0 && freq <= f_nyq && bw.is_finite() && bw > 0.0 && bw <= max_bw {
            poles.push((freq, bw));
        }
    }
    poles.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
}

pub fn extract_formant_poles_from_lpc(
    lpc_a: &[f64],
    eff_sr: f64,
    f_nyq: f64,
) -> Vec<(f64, f64)> {
    if lpc_a.len() < 2
        || !eff_sr.is_finite()
        || eff_sr <= 0.0
        || !f_nyq.is_finite()
        || f_nyq <= 0.0
    {
        return Vec::new();
    }
    let mut roots = Vec::with_capacity(lpc_a.len().saturating_sub(1));
    let mut poles = Vec::with_capacity(lpc_a.len() / 2);
    solve_lpc_roots_warm_into(lpc_a, None, &mut roots);
    extract_formant_poles_from_roots_into(&roots, eff_sr, f_nyq, &mut poles);
    poles
}

/// Burg's lattice recursion for monic LPC polynomial estimation using zipped slices and a
/// separate `eb_next` scratch buffer so LLVM can auto-vectorize both the reflection dot product
/// and the forward/backward lattice update without loop-carried dependencies or bounds checks.
fn burg_lpc_recursion(
    ef: &mut [f64],
    eb: &mut [f64],
    eb_next: &mut [f64],
    lpc_a: &mut [f64],
    lpc_prev: &mut [f64],
    p_order: usize,
) -> bool {
    let n = ef.len();
    debug_assert_eq!(eb.len(), n);
    debug_assert_eq!(eb_next.len(), n);
    debug_assert!(p_order < n);
    debug_assert!(lpc_a.len() > p_order && lpc_prev.len() > p_order);

    lpc_a[..=p_order].fill(0.0);
    lpc_a[0] = 1.0;

    let mut eb_cur = eb;
    let mut eb_nxt = eb_next;

    for m in 1..=p_order {
        let ef_slice = &ef[m..n];
        let eb_slice = &eb_cur[m - 1..n - 1];

        let mut num4 = [0.0_f64; 4];
        let mut den4 = [0.0_f64; 4];
        let ef_chunks = ef_slice.chunks_exact(4);
        let eb_chunks = eb_slice.chunks_exact(4);
        let ef_rem = ef_chunks.remainder();
        let eb_rem = eb_chunks.remainder();
        for (fc, bc) in ef_chunks.zip(eb_chunks) {
            for lane in 0..4 {
                let f_val = fc[lane];
                let b_val = bc[lane];
                num4[lane] += f_val * b_val;
                den4[lane] += f_val * f_val + b_val * b_val;
            }
        }
        let mut num = (num4[0] + num4[1]) + (num4[2] + num4[3]);
        let mut den = (den4[0] + den4[1]) + (den4[2] + den4[3]);
        for (&f_val, &b_val) in ef_rem.iter().zip(eb_rem.iter()) {
            num += f_val * b_val;
            den += f_val * f_val + b_val * b_val;
        }

        if !den.is_finite() || !num.is_finite() || den <= 1e-14 {
            return false;
        }
        let k = (-2.0 * num / den).clamp(-0.9992, 0.9992);

        if m < p_order {
            for ((f_slot, &b_old), b_next_slot) in ef[m..n]
                .iter_mut()
                .zip(eb_cur[m - 1..n - 1].iter())
                .zip(eb_nxt[m..n].iter_mut())
            {
                let f_old = *f_slot;
                *f_slot = f_old + k * b_old;
                *b_next_slot = b_old + k * f_old;
            }
            std::mem::swap(&mut eb_cur, &mut eb_nxt);
        }

        for j in 1..m {
            lpc_prev[j] = lpc_a[j] + k * lpc_a[m - j];
        }
        lpc_a[1..m].copy_from_slice(&lpc_prev[1..m]);
        lpc_a[m] = k;
    }
    true
}

#[derive(Clone, Copy)]
struct FmCand {
    freqs: [f64; 3],
    len: u8,
    local_cost: f64,
}

impl FmCand {
    #[inline]
    fn slice(&self) -> &[f64] {
        &self.freqs[..self.len as usize]
    }
}

struct RawFmFrame {
    t: f64,
    cands: [FmCand; 6],
    cand_len: u8,
}

impl RawFmFrame {
    #[inline]
    fn cand_slice(&self) -> &[FmCand] {
        &self.cands[..self.cand_len as usize]
    }
}

#[derive(Clone, Copy)]
struct FormantExtractParams<'a> {
    dec_signal: &'a [f32],
    pitch_track: &'a [PitchPoint],
    win_weights: &'a [f64],
    offset: f64,
    eff_sr: f64,
    ref_rms: f64,
    f_win_dec: usize,
    f_hop_dec: usize,
    p_order: usize,
    f_nyq: f64,
    priors: [f64; 3],
    slot_bounds: [(f64, f64); 3],
    min_df12: f64,
    min_df23: f64,
    pre_alpha: f64,
}

#[inline]
fn is_voiced_near(pitch_track: &[PitchPoint], t: f64) -> bool {
    if pitch_track.is_empty() {
        return false;
    }
    let idx = pitch_track.partition_point(|p| p.t < t);
    let lo = idx.saturating_sub(2);
    let hi = (idx + 2).min(pitch_track.len().saturating_sub(1));
    pitch_track[lo..=hi]
        .iter()
        .any(|p| (p.t - t).abs() <= 0.022 && p.f0.is_some())
}

/// Extract raw formant candidates across a contiguous range of frame indices using
/// per-worker reusable scratch buffers (zero per-frame heap allocations).
fn extract_formant_frames_range(
    params: &FormantExtractParams<'_>,
    frame_range: std::ops::Range<usize>,
) -> Vec<RawFmFrame> {
    let f_win_dec = params.f_win_dec;
    let f_hop_dec = params.f_hop_dec;
    let p_order = params.p_order;
    let dec_signal = params.dec_signal;
    let win_weights = params.win_weights;

    let mut dec_buf = vec![0.0_f64; f_win_dec];
    let mut ef = vec![0.0_f64; f_win_dec];
    let mut eb = vec![0.0_f64; f_win_dec];
    let mut eb_next = vec![0.0_f64; f_win_dec];
    let mut lpc_a = vec![0.0_f64; p_order + 1];
    let mut lpc_prev = vec![0.0_f64; p_order + 1];
    let mut roots: Vec<(f64, f64)> = Vec::with_capacity(p_order);
    let mut warm_roots: Vec<(f64, f64)> = Vec::with_capacity(p_order);
    let mut warm_valid = false;
    let mut poles: Vec<(f64, f64)> = Vec::with_capacity(p_order / 2 + 1);
    let mut raw_frames: Vec<RawFmFrame> = Vec::with_capacity(frame_range.len());

    let inv_f_win = 1.0 / (f_win_dec as f64);
    let zcr_scale = 0.5 / (f_win_dec as f64 / params.eff_sr);

    for frame_idx in frame_range {
        let start = frame_idx * f_hop_dec;
        let frame_sig = &dec_signal[start..start + f_win_dec];
        let t_center = params.offset + (start as f64 + f_win_dec as f64 * 0.5) / params.eff_sr;

        let mut dc_sum = 0.0_f64;
        for &raw_s in frame_sig {
            if raw_s.is_finite() {
                dc_sum += raw_s as f64;
            }
        }
        let dc = dc_sum * inv_f_win;

        let mut e_sum = 0.0_f64;
        let mut zc = 0usize;
        let d0_raw = frame_sig[0];
        let mut prev_s = (if d0_raw.is_finite() { d0_raw as f64 } else { 0.0 }) - dc;
        for (i, (&di_raw, dec_slot)) in frame_sig.iter().zip(dec_buf.iter_mut()).enumerate() {
            let s = (if di_raw.is_finite() { di_raw as f64 } else { 0.0 }) - dc;
            e_sum += s * s;
            *dec_slot = s;
            if i > 0 && ((prev_s <= 0.0 && s > 0.0) || (prev_s >= 0.0 && s < 0.0)) {
                zc += 1;
            }
            prev_s = s;
        }
        let rms = (e_sum * inv_f_win).sqrt();
        let zcr_hz = (zc as f64) * zcr_scale;
        let voiced_here = is_voiced_near(params.pitch_track, t_center);

        if rms < params.ref_rms * 0.045
            || (!voiced_here && (rms < params.ref_rms * 0.12 || zcr_hz > 1950.0))
        {
            warm_valid = false;
            continue;
        }

        // Pre-emphasis + Gaussian window into forward/backward Burg lattice buffers
        let v0 = dec_buf[0] * (1.0 - params.pre_alpha) * win_weights[0];
        ef[0] = v0;
        eb[0] = v0;
        for i in 1..f_win_dec {
            let v = (dec_buf[i] - params.pre_alpha * dec_buf[i - 1]) * win_weights[i];
            ef[i] = v;
            eb[i] = v;
        }

        // Burg's lattice recursion (resolves closely-spaced F1/F2 without autocorrelation window smear)
        let valid = burg_lpc_recursion(
            &mut ef,
            &mut eb,
            &mut eb_next,
            &mut lpc_a,
            &mut lpc_prev,
            p_order,
        );
        if !valid {
            warm_valid = false;
            continue;
        }

        solve_lpc_roots_warm_into(
            &lpc_a,
            if warm_valid { Some(&warm_roots) } else { None },
            &mut roots,
        );
        extract_formant_poles_from_roots_into(&roots, params.eff_sr, params.f_nyq, &mut poles);
        std::mem::swap(&mut roots, &mut warm_roots);
        warm_valid = true;

        let m_poles = poles.len();
        let mut frame = RawFmFrame {
            t: t_center,
            cands: [FmCand {
                freqs: [0.0; 3],
                len: 0,
                local_cost: f64::INFINITY,
            }; 6],
            cand_len: 0,
        };
        if m_poles >= 3 {
            for i in 0..m_poles {
                for j in (i + 1)..m_poles {
                    for k in (j + 1)..m_poles {
                        let f = [poles[i].0, poles[j].0, poles[k].0];
                        let b = [poles[i].1, poles[j].1, poles[k].1];
                        if f[1] - f[0] < params.min_df12 || f[2] - f[1] < params.min_df23 {
                            continue;
                        }
                        let mut cost = 0.0_f64;
                        for s_idx in 0..3 {
                            let (lo, hi) = params.slot_bounds[s_idx];
                            if f[s_idx] < lo {
                                cost += 6.5 * (lo - f[s_idx]);
                            } else if f[s_idx] > hi {
                                cost += 6.5 * (f[s_idx] - hi);
                            }
                            cost += 0.24 * (f[s_idx] - params.priors[s_idx]).abs();
                            cost += 0.65 * b[s_idx];
                        }
                        let cand = FmCand {
                            freqs: f,
                            len: 3,
                            local_cost: cost,
                        };
                        let lc = frame.cand_len as usize;
                        if lc < 6 {
                            frame.cands[lc] = cand;
                            frame.cand_len += 1;
                            let mut pos = lc;
                            while pos > 0
                                && frame.cands[pos].local_cost < frame.cands[pos - 1].local_cost
                            {
                                frame.cands.swap(pos, pos - 1);
                                pos -= 1;
                            }
                        } else if cost < frame.cands[5].local_cost {
                            frame.cands[5] = cand;
                            let mut pos = 5;
                            while pos > 0
                                && frame.cands[pos].local_cost < frame.cands[pos - 1].local_cost
                            {
                                frame.cands.swap(pos, pos - 1);
                                pos -= 1;
                            }
                        }
                    }
                }
            }
        }

        if frame.cand_len == 0 && !poles.is_empty() {
            let mut fb = [0.0_f64; 3];
            let mut fb_len = 0usize;
            for &(f, _) in poles.iter().take(3) {
                if fb_len == 0 || f - fb[fb_len - 1] >= params.min_df12 {
                    fb[fb_len] = f;
                    fb_len += 1;
                }
            }
            if fb_len > 0 {
                frame.cands[0] = FmCand {
                    freqs: fb,
                    len: fb_len as u8,
                    local_cost: 0.0,
                };
                frame.cand_len = 1;
            }
        }

        if frame.cand_len > 0 {
            raw_frames.push(frame);
        }
    }

    raw_frames
}

/// Compute a Praat-style Gaussian-weighted RMS intensity contour in uncalibrated dB
/// (`re 2e-5 FS, Praat convention`, floored at `0.0 dB` for digital silence).
///
/// Uses a physical Gaussian support of `2.0 * window_sec` (`w(x) = (exp(-3 x^2) - e^{-3}) / (1 - e^{-3})`
/// over `[-window_sec, +window_sec]`) so `window_sec` represents the true effective duration `T_eff`
/// and suppresses pitch-synchronous ripple on low-F0 voices, while gracefully clamping down to
/// `samples.len()` when `samples.len() >= window_sec * sample_rate`.
pub fn compute_intensity_track(
    samples: &[f32],
    sample_rate: u32,
    offset: f64,
    window_sec: f64,
    hop_sec: f64,
) -> Vec<IntensityPoint> {
    if sample_rate == 0
        || samples.is_empty()
        || !offset.is_finite()
        || !window_sec.is_finite()
        || window_sec <= 0.0
        || !hop_sec.is_finite()
        || hop_sec <= 0.0
    {
        return Vec::new();
    }
    let sr = sample_rate as f64;
    let max_win = ((sr * 0.50).ceil() as usize).clamp(2048, 131_072);
    let min_req_win = ((sr * window_sec).round() as usize).clamp(32, max_win);
    if samples.len() < min_req_win {
        return Vec::new();
    }
    let desired_phys_win = ((sr * window_sec * 2.0).round() as usize).clamp(min_req_win, max_win);
    let win_len = desired_phys_win.min(samples.len());
    let hop = ((sr * hop_sec).round() as usize).max(16);

    let mut weights = Vec::with_capacity(win_len);
    let mut w_sum = 0.0_f64;
    let half = 0.5 * (win_len - 1).max(1) as f64;
    let e_edge = (-3.0_f64).exp();
    let denom = 1.0 - e_edge;
    for i in 0..win_len {
        let x = (i as f64 - half) / half;
        let w = ((-3.0 * x * x).exp() - e_edge) / denom;
        weights.push(w);
        w_sum += w;
    }
    let inv_w = if w_sum > 0.0 {
        1.0 / w_sum
    } else {
        1.0 / (win_len as f64)
    };
    for w in &mut weights {
        *w *= inv_w;
    }

    const REF_P0_SQ: f64 = 4e-10; // (2e-5)^2
    let mut track = Vec::with_capacity((samples.len() - win_len) / hop + 1);
    let mut start = 0usize;
    while start + win_len <= samples.len() {
        let slice = &samples[start..start + win_len];
        let mut mean = 0.0_f64;
        for i in 0..win_len {
            mean += weights[i] * (slice[i] as f64);
        }
        let mean_sq = if mean.is_finite() {
            let mut acc = 0.0_f64;
            for i in 0..win_len {
                let d = (slice[i] as f64) - mean;
                acc += weights[i] * d * d;
            }
            if acc.is_finite() {
                acc
            } else {
                let mut m = 0.0_f64;
                for i in 0..win_len {
                    let s = slice[i] as f64;
                    if s.is_finite() {
                        m += weights[i] * s;
                    }
                }
                let mut ms = 0.0_f64;
                for i in 0..win_len {
                    let s = slice[i] as f64;
                    let d = if s.is_finite() { s - m } else { -m };
                    ms += weights[i] * d * d;
                }
                ms
            }
        } else {
            let mut m = 0.0_f64;
            for i in 0..win_len {
                let s = slice[i] as f64;
                if s.is_finite() {
                    m += weights[i] * s;
                }
            }
            let mut ms = 0.0_f64;
            for i in 0..win_len {
                let s = slice[i] as f64;
                let d = if s.is_finite() { s - m } else { -m };
                ms += weights[i] * d * d;
            }
            ms
        };
        let db = if mean_sq > REF_P0_SQ {
            (10.0 * (mean_sq / REF_P0_SQ).log10()).max(0.0)
        } else {
            0.0
        };
        let t = offset + (start as f64 + win_len as f64 * 0.5) / sr;
        track.push(IntensityPoint { t, db });
        start += hop;
    }
    track
}

fn decimate_for_formants(
    samples: &[f32],
    sr: f64,
    max_formant_hz: f64,
) -> (usize, f64, Option<Vec<f32>>) {
    let target_sr = (max_formant_hz * 2.0).clamp(4000.0, 48_000.0);
    let dec = ((sr / target_sr).floor() as usize).max(1);
    let eff_sr = sr / (dec as f64);
    if dec <= 1 {
        return (dec, eff_sr, None);
    }
    let len = samples.len();
    let lpf_half = (dec * 4).clamp(12, 256);
    let tap_count = lpf_half * 2 + 1;
    let mut lpf_kernel = vec![0.0_f64; tap_count];
    let fc_norm = 0.45 / (dec as f64);
    let mut k_sum = 0.0_f64;
    for k in -(lpf_half as isize)..=(lpf_half as isize) {
        let kf = k as f64;
        let sinc = if k == 0 {
            2.0 * fc_norm
        } else {
            (2.0 * PI * fc_norm * kf).sin() / (PI * kf)
        };
        let hann = 0.5 * (1.0 + (PI * kf / (lpf_half as f64)).cos());
        let wv = sinc * hann;
        lpf_kernel[(k + lpf_half as isize) as usize] = wv;
        k_sum += wv;
    }
    if k_sum > 0.0 {
        for v in &mut lpf_kernel {
            *v /= k_sum;
        }
    }
    let lpf_kernel_f32: Vec<f32> = lpf_kernel.iter().map(|&v| v as f32).collect();
    let dec_len = len / dec;
    let mut ds = vec![0.0_f32; dec_len];
    for (n, slot) in ds.iter_mut().enumerate() {
        let center = n * dec;
        if center >= lpf_half && center + lpf_half < len {
            let base = center - lpf_half;
            let acc_fast = dot_f32_simd(&samples[base..base + tap_count], &lpf_kernel_f32);
            if acc_fast.is_finite() {
                *slot = acc_fast;
                continue;
            }
        }
        let center_i = center as isize;
        let mut acc = 0.0_f64;
        for k in -(lpf_half as isize)..=(lpf_half as isize) {
            let idx = center_i + k;
            if idx >= 0 && (idx as usize) < len {
                let sv = samples[idx as usize] as f64;
                if sv.is_finite() {
                    acc += sv * lpf_kernel[(k + lpf_half as isize) as usize];
                }
            }
        }
        *slot = if acc.is_finite() { acc as f32 } else { 0.0 };
    }
    (dec, eff_sr, Some(ds))
}

#[derive(Clone, Copy)]
struct PitchObsParams {
    sr: f64,
    eff_sr: f64,
    offset: f64,
    ref_rms: f64,
    pitch_floor: f64,
    pitch_ceil: f64,
    p_win: usize,
    p_win_dec: usize,
    p_hop: usize,
    dec: usize,
    min_lag_dec: usize,
    max_lag_dec: usize,
    end_lag_dec: usize,
    p_fft_n: usize,
    n_frames: usize,
    win_dur_sec: f64,
    lp_coeffs: Option<Butterworth2ndCoeffs>,
    chunk_step: usize,
    halo: usize,
}

/// Extract per-frame pitch observations for contiguous frame indices `[frame_start..frame_end)`.
/// Raw voicing/sibilant gates run at full native `sr`, while Butterworth-lowpassed autocorrelation,
/// NSDF normalization, and MPM lag search run at `eff_sr = sr / dec`.
fn extract_pitch_obs_range(
    samples: &[f32],
    pre: &[f32],
    rfft: &Pow2RealFftF32,
    params: &PitchObsParams,
    frame_start: usize,
    frame_end: usize,
) -> Vec<PitchFrameObs> {
    if frame_start >= frame_end {
        return Vec::new();
    }
    let len = samples.len();
    let p_win = params.p_win;
    let p_win_dec = params.p_win_dec;
    let p_hop = params.p_hop;
    let dec = params.dec;
    let sr = params.sr;
    let eff_sr = params.eff_sr;
    let min_lag_dec = params.min_lag_dec;
    let max_lag_dec = params.max_lag_dec;
    let end_lag_dec = params.end_lag_dec;

    let mut acf_in = vec![0.0_f32; params.p_fft_n];
    let mut acf_out = vec![0.0_f32; params.p_fft_n];
    let mut acf_scratch = rfft.make_scratch();
    let mut lp_chunk_buf: Vec<f64> = Vec::new();
    let mut lp_chunk_tmp: Vec<f64> = Vec::new();
    let mut chunk_raw_start = 0usize;
    let mut chunk_valid_start = 0usize;
    let mut chunk_valid_end = 0usize;
    let mut prefix_sq = vec![0.0_f64; p_win_dec + 1];
    let mut nsdf = vec![0.0_f64; end_lag_dec + 1];
    let mut frames: Vec<PitchFrameObs> = Vec::with_capacity(frame_end - frame_start);

    let full_range = frame_start == 0 && frame_end == params.n_frames;
    let worker_sample_start = frame_start * p_hop;
    let worker_sample_end = ((frame_end - 1) * p_hop + p_win).min(len);
    let max_chunk_len = if params.lp_coeffs.is_some() {
        if full_range && len <= params.chunk_step {
            len
        } else {
            params
                .chunk_step
                .min(worker_sample_end.saturating_sub(worker_sample_start))
                .saturating_add(params.halo.saturating_mul(2))
                .min(len)
        }
    } else {
        0
    };

    for frame_idx in frame_start..frame_end {
        let start = frame_idx * p_hop;
        let t_center = params.offset + (start as f64 + p_win as f64 * 0.5) / sr;

        let mut sum_v = 0.0_f64;
        for i in 0..p_win {
            let raw_s = samples[start + i];
            if raw_s.is_finite() {
                sum_v += raw_s as f64;
            }
        }
        let dc = sum_v / (p_win as f64);

        let mut raw_energy = 0.0_f64;
        let mut pre_energy = 0.0_f64;
        let mut zc_count = 0usize;
        let s0_raw = samples[start];
        let mut prev_s = (if s0_raw.is_finite() { s0_raw as f64 } else { 0.0 }) - dc;
        for i in 0..p_win {
            let sr_i = samples[start + i];
            let s = (if sr_i.is_finite() { sr_i as f64 } else { 0.0 }) - dc;
            let pr_i = pre[start + i];
            let ps = if pr_i.is_finite() { pr_i as f64 } else { 0.0 };
            raw_energy += s * s;
            pre_energy += ps * ps;
            if i > 0 && ((prev_s <= 0.0 && s > 0.0) || (prev_s >= 0.0 && s < 0.0)) {
                zc_count += 1;
            }
            prev_s = s;
        }

        let raw_rms = (raw_energy / p_win as f64).sqrt();
        let pre_rms = (pre_energy / p_win as f64).sqrt();
        let rel_rms = raw_rms / params.ref_rms.max(1e-9);
        let hf_ratio = pre_rms / raw_rms.max(1e-9);
        let zcr_hz = (zc_count as f64 * 0.5) / params.win_dur_sec;

        // Early silence / high-frequency sibilant gate BEFORE Butterworth lowpass & FFT!
        if rel_rms < 0.018 || (zcr_hz > 2800.0 && hf_ratio > 1.35) {
            frames.push(PitchFrameObs::empty(t_center, hf_ratio, zcr_hz));
            continue;
        }

        // Zero-phase forward-backward 2nd-order Butterworth voice-band lowpass at ~1.7 kHz:
        // precomputed coefficients and lazy chunked filtering with a 2*pad halo filter voiced
        // samples once per chunk instead of per overlapping 28 ms frame, while preserving
        // exact -3 dB cutoff and unity DC gain (so subtracting `dc` after filtering is exact).
        let mut lp_energy = 0.0_f64;
        prefix_sq[0] = 0.0;
        acf_in[p_win_dec..].fill(0.0);
        if let Some(coeffs) = params.lp_coeffs {
            if start < chunk_valid_start || start + p_win > chunk_valid_end {
                let (valid_start, valid_end, raw_start, raw_end) =
                    if full_range && len <= params.chunk_step {
                        (0, len, 0, len)
                    } else {
                        let v_start = start;
                        let v_end = (start + params.chunk_step).min(worker_sample_end);
                        let r_start = v_start.saturating_sub(params.halo);
                        let r_end = (v_end + params.halo).min(len);
                        (v_start, v_end, r_start, r_end)
                    };
                let raw_len = raw_end - raw_start;
                if lp_chunk_buf.capacity() < max_chunk_len {
                    lp_chunk_buf.reserve(max_chunk_len - lp_chunk_buf.len());
                    lp_chunk_tmp.reserve(max_chunk_len - lp_chunk_tmp.len());
                }
                lp_chunk_buf.resize(raw_len, 0.0);
                lp_chunk_tmp.resize(raw_len, 0.0);
                for (dst, &s) in lp_chunk_buf[..raw_len]
                    .iter_mut()
                    .zip(&samples[raw_start..raw_end])
                {
                    *dst = if s.is_finite() { s as f64 } else { 0.0 };
                }
                coeffs.filter_zero_phase_sanitized(
                    &mut lp_chunk_buf[..raw_len],
                    &mut lp_chunk_tmp[..raw_len],
                );
                chunk_raw_start = raw_start;
                chunk_valid_start = valid_start;
                chunk_valid_end = valid_end;
            }
            let chunk_offset = start - chunk_raw_start;
            let lp_slice = &lp_chunk_buf[chunk_offset..chunk_offset + p_win];
            for i in 0..p_win_dec {
                let lv = lp_slice[i * dec] - dc;
                acf_in[i] = lv as f32;
                let sq = lv * lv;
                lp_energy += sq;
                prefix_sq[i + 1] = lp_energy;
            }
        } else {
            for i in 0..p_win_dec {
                let sr_i = samples[start + i];
                let lv = (if sr_i.is_finite() { sr_i as f64 } else { 0.0 }) - dc;
                acf_in[i] = lv as f32;
                let sq = lv * lv;
                lp_energy += sq;
                prefix_sq[i + 1] = lp_energy;
            }
        }
        let lp_rms = (lp_energy / p_win_dec as f64).sqrt();
        // Voice-band energy ratio: near 1.0 for vowels/murmurs, < 0.50 for voiceless sibilants/whispers
        let vber = lp_rms / raw_rms.max(1e-9);

        // Allow quiet murmured speech down to rel_rms >= 0.018 (up to -35 dB below shouted peaks!),
        // while rejecting silent background or pure high-frequency sibilant/whisper turbulence.
        if (zcr_hz > 2800.0 && vber < 0.55) || vber < 0.34 {
            frames.push(PitchFrameObs::empty(t_center, hf_ratio, zcr_hz));
            continue;
        }

        // Exact autocorrelation of decimated voice-band signal via compact f32 N/2 real FFT
        rfft.autocorr(&acf_in, &mut acf_out, &mut acf_scratch);

        let total_sq = prefix_sq[p_win_dec];
        nsdf[0] = if total_sq > 1e-12 { 1.0 } else { 0.0 };
        for lag in 1..=end_lag_dec {
            let acf_val = acf_out[lag] as f64;
            let m = prefix_sq[p_win_dec - lag] + (total_sq - prefix_sq[lag]);
            let val = if m > 1e-12 { (2.0 * acf_val) / m } else { 0.0 };
            nsdf[lag] = if val.is_finite() {
                val.clamp(-1.0, 1.0)
            } else {
                0.0
            };
        }

        // McLeod MPM step 1: advance from lag 1 past the zero-lag mainlobe's first negative
        // zero-crossing (`nsdf[tau] <= 0.0`). If strong residual DC / subharmonic baseline
        // drift keeps the first period trough > 0.0 while a deep local valley (< 0.55)
        // followed by a significant periodic rise (+0.22) already occurs before any zero
        // crossing, fall back to that first valley so valid mid/high F0 peaks are never skipped.
        let mut raw_start = max_lag_dec;
        let mut min_val_seen = nsdf[0];
        let mut min_idx_seen = 1usize;
        for tau in 1..=max_lag_dec {
            let v = nsdf[tau];
            if v <= 0.0 {
                raw_start = tau;
                break;
            }
            if v < min_val_seen {
                min_val_seen = v;
                min_idx_seen = tau;
            } else if min_val_seen < 0.55 && v >= min_val_seen + 0.22 {
                raw_start = min_idx_seen;
                break;
            }
        }
        let start_search = raw_start.max(min_lag_dec).max(1);
        let search_hi = max_lag_dec.min(end_lag_dec.saturating_sub(1));

        // McLeod MPM step 2: compute `max_peak` strictly over positive local peaks in
        // `[start_search..=search_hi]` so zero-lag mainlobe skirts never mask true low-F0 peaks.
        let mut max_peak = -1.0_f64;
        if start_search <= search_hi {
            for lag in start_search..=search_hi {
                let v = nsdf[lag];
                if v > 0.0 && v >= nsdf[lag - 1] && v >= nsdf[lag + 1] && v > max_peak {
                    max_peak = v;
                }
            }
        }

        let mut obs = PitchFrameObs::empty(t_center, hf_ratio, zcr_hz);
        if max_peak >= 0.48 && start_search <= search_hi {
            let cand_floor = (max_peak * 0.70).max(0.46);
            for lag in start_search..=search_hi {
                if nsdf[lag] >= cand_floor
                    && nsdf[lag] >= nsdf[lag - 1]
                    && nsdf[lag] > nsdf[lag + 1]
                {
                    let y0 = nsdf[lag - 1];
                    let y1 = nsdf[lag];
                    let y2 = nsdf[lag + 1];
                    let denom = y0 - 2.0 * y1 + y2;
                    let (shift, peak_val) = if denom.abs() > 1e-9 {
                        let d = (0.5 * (y0 - y2) / denom).clamp(-0.5, 0.5);
                        let pv = (y1 - 0.25 * (y0 - y2) * d).clamp(-1.0, 1.0);
                        (d, pv)
                    } else {
                        (0.0, y1)
                    };
                    let f0 = eff_sr / (lag as f64 + shift);
                    if (params.pitch_floor..=params.pitch_ceil).contains(&f0) {
                        let oct_lag = ((lag as f64) / (min_lag_dec as f64)).log2();
                        // High-F0 (>380 Hz) requires genuine vocal energy or clear low-band dominance;
                        // quiet breathy whispers cannot fake 500-700 Hz formant ringing as F0!
                        let hi_f0_guard = if f0 > 420.0 && rel_rms < 0.30 {
                            0.22
                        } else if f0 > 320.0
                            && (hf_ratio > 0.95 || zcr_hz > 1550.0 || vber < 0.68)
                        {
                            0.18 + 0.12 * ((f0 - 320.0) / 200.0)
                        } else {
                            0.0
                        };
                        let breath_pen = if vber < 0.55 {
                            0.14 * ((0.55 - vber) / 0.25)
                        } else if hf_ratio > 1.45 {
                            0.10
                        } else {
                            0.0
                        };
                        let ultra_low_pen = if f0 < 88.0 && rel_rms < 0.12 { 0.09 } else { 0.0 };
                        let score =
                            peak_val - 0.018 * oct_lag - hi_f0_guard - breath_pen - ultra_low_pen;
                        if score > 0.43 {
                            let cand = PitchCand { f0, score };
                            let len_c = obs.cand_len as usize;
                            if len_c < 4 {
                                obs.cands[len_c] = cand;
                                obs.cand_len += 1;
                                // Keep top-4 sorted descending by score
                                let mut pos = len_c;
                                while pos > 0 && obs.cands[pos].score > obs.cands[pos - 1].score {
                                    obs.cands.swap(pos, pos - 1);
                                    pos -= 1;
                                }
                            } else if score > obs.cands[3].score {
                                obs.cands[3] = cand;
                                let mut pos = 3;
                                while pos > 0 && obs.cands[pos].score > obs.cands[pos - 1].score {
                                    obs.cands.swap(pos, pos - 1);
                                    pos -= 1;
                                }
                            }
                        }
                    }
                }
            }
        }

        frames.push(obs);
    }

    frames
}

fn extract_pitch_track(
    samples: &[f32],
    pre: &[f32],
    sr: f64,
    offset: f64,
    ref_rms: f64,
    config: &AcousticConfig,
) -> (Vec<PitchPoint>, f64, f64) {
    let len = samples.len();
    let mut pitch_track = Vec::new();
    let pitch_floor = config.pitch_floor_hz;
    let pitch_ceil = config.pitch_ceiling_hz.min(sr * 0.45);

    let min_abs_win = ((sr * 0.008).round() as usize).max(32);
    let p_win_max = ((sr * 0.20).ceil() as usize).clamp(2048, 65_536);
    let cfg_win = ((sr * config.pitch_window_sec).round() as usize).clamp(min_abs_win, p_win_max);
    // Respect explicit `config.pitch_window_sec` directly (default 28 ms already spans ~1.9 periods
    // of 68 Hz); only widen when `pitch_window_sec` is >= default 28 ms and `pitch_floor` is so low
    // (< ~64 Hz) that `max_lag` needs >= 1.8 periods on long recordings, and dynamically shrink to
    // `len` on short clips (e.g. 28-44 ms Mandarin neutral/checked-tone slices).
    let desired_win = if config.pitch_window_sec >= 0.028 - 1e-9 && (1.8 / pitch_floor) > config.pitch_window_sec {
        let floor_win = ((sr * (1.8 / pitch_floor)).round() as usize).clamp(min_abs_win, p_win_max);
        cfg_win.max(floor_win)
    } else {
        cfg_win
    };
    let p_win = desired_win.min(len);
    let p_hop = ((sr * config.pitch_hop_sec).round() as usize).max(8);
    let min_lag = ((sr / (pitch_ceil * 1.035)).floor() as usize).max(4);
    let raw_max_lag = (sr / pitch_floor).ceil() as usize;
    let max_lag = raw_max_lag.min(p_win.saturating_sub(12));

    if p_win >= min_abs_win && len >= p_win && pitch_ceil > pitch_floor && max_lag > min_lag + 2 {
        let lp_coeffs = Butterworth2ndCoeffs::new(sr, config.pitch_lowpass_hz);
        // Decimate the lowpassed voice-band signal before autocorrelation so `p_fft_n` drops
        // from 4096 to 512 at 48 kHz while keeping `eff_sr >= 8000 Hz` and safely above
        // `pitch_lowpass_hz` and `pitch_ceil`. Fall back to `dec = 1` when lowpass is bypassed
        // or when decimation would shrink the window below valid lag bounds.
        let (dec, eff_sr, p_win_dec, min_lag_dec, max_lag_dec) = if lp_coeffs.is_some() {
            let target_eff_sr = 8000.0_f64
                .max(config.pitch_lowpass_hz * 4.5)
                .max(pitch_ceil * 10.0);
            let cand_dec = ((sr / target_eff_sr).floor() as usize).max(1);
            if cand_dec > 1 {
                let cand_eff_sr = sr / (cand_dec as f64);
                let cand_p_win_dec = p_win.div_ceil(cand_dec);
                let cand_min_lag_dec = ((cand_eff_sr / (pitch_ceil * 1.035)).floor() as usize).max(4);
                let cand_raw_max_lag_dec = (cand_eff_sr / pitch_floor).ceil() as usize;
                let cand_lag_margin = 12usize.div_ceil(cand_dec).max(4);
                let cand_max_lag_dec =
                    cand_raw_max_lag_dec.min(cand_p_win_dec.saturating_sub(cand_lag_margin));
                if cand_p_win_dec >= 32 && cand_max_lag_dec > cand_min_lag_dec + 2 {
                    (
                        cand_dec,
                        cand_eff_sr,
                        cand_p_win_dec,
                        cand_min_lag_dec,
                        cand_max_lag_dec,
                    )
                } else {
                    (1, sr, p_win, min_lag, max_lag)
                }
            } else {
                (1, sr, p_win, min_lag, max_lag)
            }
        } else {
            (1, sr, p_win, min_lag, max_lag)
        };
        let end_lag_dec = (max_lag_dec + 1).min(p_win_dec - 1);
        let p_fft_n = (p_win_dec * 2).next_power_of_two();
        let rfft = plan_real_fft_f32(p_fft_n);
        let chunk_step = 32_768usize.max(p_win * 2);
        let halo = lp_coeffs.map_or(0, |c| {
            c.pad
                .min(len.saturating_sub(1))
                .saturating_mul(2)
                .min(len)
        });
        let n_frames = (len - p_win) / p_hop + 1;
        let params = PitchObsParams {
            sr,
            eff_sr,
            offset,
            ref_rms,
            pitch_floor,
            pitch_ceil,
            p_win,
            p_win_dec,
            p_hop,
            dec,
            min_lag_dec,
            max_lag_dec,
            end_lag_dec,
            p_fft_n,
            n_frames,
            win_dur_sec: p_win as f64 / sr,
            lp_coeffs,
            chunk_step,
            halo,
        };

        #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
        let frames: Vec<PitchFrameObs> = {
            const MIN_PARALLEL_PITCH_FRAMES: usize = 256;
            if n_frames >= MIN_PARALLEL_PITCH_FRAMES {
                let avail = std::thread::available_parallelism()
                    .map_or(1, |n| n.get())
                    .min(8);
                let num_workers = avail.min((n_frames / 128).max(1));
                if num_workers > 1 {
                    let chunk_frames = n_frames.div_ceil(num_workers);
                    let mut ranges: Vec<(usize, usize)> = Vec::with_capacity(num_workers);
                    let mut f_start = 0usize;
                    while f_start < n_frames {
                        let f_end = (f_start + chunk_frames).min(n_frames);
                        ranges.push((f_start, f_end));
                        f_start = f_end;
                    }
                    let (first_start, first_end) = ranges[0];
                    let rfft_ref: &Pow2RealFftF32 = &rfft;
                    let params_ref = &params;
                    std::thread::scope(|s| {
                        let handles: Vec<_> = ranges[1..]
                            .iter()
                            .map(|&(fs, fe)| {
                                s.spawn(move || {
                                    extract_pitch_obs_range(
                                        samples, pre, rfft_ref, params_ref, fs, fe,
                                    )
                                })
                            })
                            .collect();
                        let mut all_frames = Vec::with_capacity(n_frames);
                        all_frames.extend(extract_pitch_obs_range(
                            samples,
                            pre,
                            rfft_ref,
                            params_ref,
                            first_start,
                            first_end,
                        ));
                        for (handle, &(fs, fe)) in handles.into_iter().zip(&ranges[1..]) {
                            match handle.join() {
                                Ok(chunk) => all_frames.extend(chunk),
                                Err(_) => all_frames.extend(extract_pitch_obs_range(
                                    samples, pre, rfft_ref, params_ref, fs, fe,
                                )),
                            }
                        }
                        all_frames
                    })
                } else {
                    extract_pitch_obs_range(samples, pre, &rfft, &params, 0, n_frames)
                }
            } else {
                extract_pitch_obs_range(samples, pre, &rfft, &params, 0, n_frames)
            }
        };

        #[cfg(not(all(feature = "parallel", not(target_arch = "wasm32"))))]
        let frames = extract_pitch_obs_range(samples, pre, &rfft, &params, 0, n_frames);

        // Viterbi dynamic programming across all frames
        let n_frames = frames.len();
        const MAX_STATES: usize = 5;
        let mut dp_score = vec![[-1e18_f64; MAX_STATES]; n_frames];
        let mut dp_back = vec![[0usize; MAX_STATES]; n_frames];

        const VOICING_THRESHOLD: f64 = 0.545;
        const VU_SWITCH_COST: f64 = 0.105;
        const OCTAVE_SMOOTH_WEIGHT: f64 = 0.58;
        const OCTAVE_JUMP_PENALTY: f64 = 0.64;

        for (t_idx, obs) in frames.iter().enumerate() {
            let unvoiced_emit = VOICING_THRESHOLD
                + (if obs.hf_ratio > 1.35 || obs.zcr_hz > 2100.0 {
                    0.06
                } else {
                    0.0
                });

            if t_idx == 0 {
                dp_score[0][0] = unvoiced_emit;
                for (k, c) in obs.cand_slice().iter().enumerate() {
                    dp_score[0][k + 1] = c.score;
                }
                continue;
            }

            let prev_obs = &frames[t_idx - 1];
            let prev_cands = prev_obs.cand_slice();
            let prev_n_st = 1 + prev_cands.len();

            let mut best_u = dp_score[t_idx - 1][0];
            let mut best_u_prev = 0usize;
            for ps in 1..prev_n_st {
                let cand_u = dp_score[t_idx - 1][ps] - VU_SWITCH_COST;
                if cand_u > best_u {
                    best_u = cand_u;
                    best_u_prev = ps;
                }
            }
            dp_score[t_idx][0] = best_u + unvoiced_emit;
            dp_back[t_idx][0] = best_u_prev;

            for (k, c) in obs.cand_slice().iter().enumerate() {
                let s_st = k + 1;
                let mut best_v = dp_score[t_idx - 1][0] - VU_SWITCH_COST;
                let mut best_v_prev = 0usize;
                for (pk, pc) in prev_cands.iter().enumerate() {
                    let ps = pk + 1;
                    let d_oct = (c.f0 / pc.f0).log2().abs();
                    let jump_pen = OCTAVE_SMOOTH_WEIGHT * d_oct * d_oct
                        + if d_oct > 0.38 {
                            OCTAVE_JUMP_PENALTY * (d_oct - 0.32)
                        } else {
                            0.0
                        };
                    let cand_v = dp_score[t_idx - 1][ps] - jump_pen;
                    if cand_v > best_v {
                        best_v = cand_v;
                        best_v_prev = ps;
                    }
                }
                dp_score[t_idx][s_st] = best_v + c.score;
                dp_back[t_idx][s_st] = best_v_prev;
            }
        }

        let mut chosen_state = vec![0usize; n_frames];
        if n_frames > 0 {
            let last_n_st = 1 + frames[n_frames - 1].cand_len as usize;
            let mut best_s = 0usize;
            let mut best_val = dp_score[n_frames - 1][0];
            for s_st in 1..last_n_st {
                if dp_score[n_frames - 1][s_st] > best_val {
                    best_val = dp_score[n_frames - 1][s_st];
                    best_s = s_st;
                }
            }
            chosen_state[n_frames - 1] = best_s;
            for t_idx in (1..n_frames).rev() {
                chosen_state[t_idx - 1] = dp_back[t_idx][chosen_state[t_idx]];
            }
        }

        for (t_idx, obs) in frames.iter().enumerate() {
            let st = chosen_state[t_idx];
            let cands = obs.cand_slice();
            let f0_opt = if st >= 1 && st <= cands.len() {
                Some(cands[st - 1].f0)
            } else {
                None
            };
            pitch_track.push(PitchPoint {
                t: obs.t,
                f0: f0_opt,
            });
        }

        // Prune micro-blips shorter than ~30 ms (`min_voiced_frames` scaled adaptively to actual hop),
        // only on recordings long enough (`> 3 * min_voiced_frames`) so short syllable slices keep F0.
        let eff_hop_sec = (p_hop as f64) / sr;
        let min_voiced_frames = ((0.030 / eff_hop_sec).round().max(2.0)) as usize;
        let min_track_for_prune = min_voiced_frames.saturating_mul(3);
        if pitch_track.len() > min_track_for_prune {
            let mut run_start: Option<usize> = None;
            for i in 0..=pitch_track.len() {
                let is_v = i < pitch_track.len() && pitch_track[i].f0.is_some();
                if is_v && run_start.is_none() {
                    run_start = Some(i);
                } else if !is_v {
                    if let Some(rs) = run_start {
                        if i - rs < min_voiced_frames {
                            for item in &mut pitch_track[rs..i] {
                                item.f0 = None;
                            }
                        }
                        run_start = None;
                    }
                }
            }
        }

        // Speaker-coherent transient whistle/clink rejection (adaptive to hop duration)
        let max_whistle_frames = ((0.072 / eff_hop_sec).round().max(2.0)) as usize;
        let mut all_v: Vec<f64> = pitch_track.iter().filter_map(|p| p.f0).collect();
        if all_v.len() >= min_track_for_prune.max(16) {
            all_v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let med_f0 = all_v[all_v.len() / 2];
            if med_f0 < 310.0 {
                let hi_cap = (med_f0 * 2.15).max(430.0);
                let mut rs_opt: Option<usize> = None;
                for i in 0..=pitch_track.len() {
                    let is_v = i < pitch_track.len() && pitch_track[i].f0.is_some();
                    if is_v && rs_opt.is_none() {
                        rs_opt = Some(i);
                    } else if !is_v {
                        if let Some(rs) = rs_opt {
                            let run_len = i - rs;
                            if run_len <= max_whistle_frames {
                                let mut sum = 0.0;
                                for item in &pitch_track[rs..i] {
                                    sum += item.f0.unwrap_or(0.0);
                                }
                                if sum / (run_len as f64) > hi_cap {
                                    for item in &mut pitch_track[rs..i] {
                                        item.f0 = None;
                                    }
                                }
                            }
                            rs_opt = None;
                        }
                    }
                }
            }
        }
    }

    // 3-point median polish on voiced F0
    if pitch_track.len() >= 3 {
        let orig: Vec<Option<f64>> = pitch_track.iter().map(|p| p.f0).collect();
        for i in 1..(pitch_track.len() - 1) {
            if let (Some(a), Some(b), Some(c)) = (orig[i - 1], orig[i], orig[i + 1]) {
                let mut arr = [a, b, c];
                arr.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
                pitch_track[i].f0 = Some(arr[1]);
            }
        }
    }

    // Speaker-adaptive robust F0 display bounds (P2–P98 with 20 Hz margin snapped to 25 Hz ticks)
    let mut voiced_f0: Vec<f64> = Vec::new();
    let pt_len = pitch_track.len();
    for (i, p) in pitch_track.iter().enumerate() {
        let f0 = match p.f0 {
            Some(v) => v,
            None => continue,
        };
        if !f0.is_finite() {
            continue;
        }
        if pt_len >= 4 {
            let has_prev = i > 0 && pitch_track[i - 1].f0.is_some();
            let has_next = i + 1 < pt_len && pitch_track[i + 1].f0.is_some();
            if !has_prev && !has_next {
                continue;
            }
        }
        voiced_f0.push(f0);
    }

    let min_disp_floor = config.pitch_floor_hz.min(50.0);
    let max_disp_ceil = config.pitch_ceiling_hz.max(700.0);
    let (f0_floor, f0_ceil) = if voiced_f0.is_empty() {
        (65.0_f64.max(min_disp_floor), 500.0_f64.min(max_disp_ceil))
    } else {
        voiced_f0.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let p2 = percentile_sorted(&voiced_f0, 0.02);
        let p98 = percentile_sorted(&voiced_f0, 0.98);
        let mut floor =
            (((p2 - 20.0).max(min_disp_floor) / 25.0).floor() * 25.0).max(min_disp_floor);
        let mut ceil =
            (((p98 + 20.0).min(max_disp_ceil) / 25.0).ceil() * 25.0).clamp(175.0, max_disp_ceil);
        if ceil - floor < 125.0 {
            let mid = 0.5 * (p2 + p98);
            floor = (((mid - 62.5) / 25.0).floor() * 25.0).max(min_disp_floor);
            ceil = (floor + 125.0).min(max_disp_ceil);
            if ceil < p98 + 15.0 {
                ceil = (((p98 + 20.0) / 25.0).ceil() * 25.0).min(max_disp_ceil);
            }
            if ceil - floor < 125.0 {
                floor = (ceil - 125.0).max(min_disp_floor);
            }
        }
        (floor, ceil)
    };

    (pitch_track, f0_floor, f0_ceil)
}

/// Analyze mono PCM `f32` audio using default [`AcousticConfig`] parameters.
pub fn analyze_pcm_f32(
    samples: Vec<f32>,
    sample_rate: u32,
    offset: f64,
) -> Result<AudioAnalysis, DspError> {
    analyze_acoustics_with_config(samples, sample_rate, offset, &AcousticConfig::default())
}

/// Fast lazy initialization for waveform + spectrogram playback without running
/// F0 pitch, Burg LPC formants, or intensity contour extraction yet.
/// Call [`compute_acoustics_tracks`] later on demand (e.g. via `compute_session_acoustics`).
pub fn analyze_pcm_lazy(
    samples: Vec<f32>,
    sample_rate: u32,
    offset: f64,
    config: &AcousticConfig,
) -> Result<AudioAnalysis, DspError> {
    if sample_rate == 0 {
        return Err(DspError::InvalidAudio("sample_rate must be > 0".into()));
    }
    if !offset.is_finite() {
        return Err(DspError::InvalidAudio("offset must be finite".into()));
    }
    config.validate()?;

    let sr = sample_rate as f64;
    let len = samples.len();
    let peak_amplitude = samples.iter().fold(0.0_f32, |acc, &s| {
        if s.is_finite() {
            acc.max(s.abs())
        } else {
            acc
        }
    });
    let pre = pre_emphasis(&samples, sample_rate);
    let (fft_size, half_win, g_win) = build_gaussian_window(sample_rate);
    let g_win_f32: Vec<f32> = g_win.iter().map(|&w| w as f32).collect();
    let win_len = g_win.len();

    // Estimate robust P99.5 spectrogram peak dB across sampled frames so single-frame pop spikes
    // cannot raise the noise floor and wash out weak fricatives.
    let mut frame_peaks: Vec<f64> = Vec::new();
    let probe_step = ((sr * 0.008).round() as usize)
        .max(len / 420)
        .max(1);
    let max_bin = (fft_size >> 1).min(((8000.0 / sr) * (fft_size as f64)).ceil() as usize);

    if len > half_win * 2 {
        let r2c = plan_real_fft_f32(fft_size);
        let mut time_buf = vec![0.0_f32; fft_size];
        let mut power_buf = vec![0.0_f32; max_bin + 1];
        let mut scratch = r2c.make_scratch();
        let mut c = half_win;
        while c < len - half_win {
            time_buf[win_len..].fill(0.0);
            let slice = &pre[c - half_win..c - half_win + win_len];
            for k in 0..win_len {
                let pv = slice[k];
                time_buf[k] = if pv.is_finite() { pv * g_win_f32[k] } else { 0.0 };
            }
            r2c.forward_power(&time_buf, max_bin, &mut power_buf, &mut scratch);
            let mut max_p = 0.0_f32;
            for &p in &power_buf[1..=max_bin] {
                if p.is_finite() && p > max_p {
                    max_p = p;
                }
            }
            if max_p > 1e-18 {
                let db = 10.0 * (max_p as f64).log10();
                if db > -120.0 {
                    frame_peaks.push(db);
                }
            }
            c += probe_step;
        }
    }
    let mut spec_max_db = if frame_peaks.is_empty() {
        -120.0_f64
    } else {
        frame_peaks.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        percentile_sorted(&frame_peaks, 0.995)
    };
    if spec_max_db < -90.0 {
        spec_max_db = 0.0;
    }

    // Global peak RMS (and robust P96 voiced RMS) for voicing gate
    let mut max_rms = 1e-6_f64;
    let rms_win = ((sr * 0.02).round() as usize).max(64);
    let mut rms_vals: Vec<f64> = Vec::new();
    if len >= rms_win {
        let mut i = 0;
        while i + rms_win <= len {
            let mut s = 0.0_f64;
            for j in 0..rms_win {
                let v = samples[i + j] as f64;
                if v.is_finite() {
                    s += v * v;
                }
            }
            let r = (s / rms_win as f64).sqrt();
            if r.is_finite() {
                if r > max_rms {
                    max_rms = r;
                }
                if r > 1e-5 {
                    rms_vals.push(r);
                }
            }
            i += rms_win;
        }
    } else if len > 0 {
        let mut s = 0.0_f64;
        for &raw_v in &samples {
            let v = raw_v as f64;
            if v.is_finite() {
                s += v * v;
            }
        }
        let r = (s / len as f64).sqrt();
        if r.is_finite() && r > max_rms {
            max_rms = r;
        }
    }
    rms_vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let ref_rms = if rms_vals.is_empty() {
        max_rms
    } else {
        percentile_sorted(&rms_vals, 0.96).max(max_rms * 0.35).max(1e-6)
    };

    let min_disp_floor = config.pitch_floor_hz.min(50.0);
    let max_disp_ceil = config.pitch_ceiling_hz.max(700.0);
    Ok(AudioAnalysis {
        sample_rate,
        offset,
        raw: Arc::new(samples),
        pre: Arc::new(pre),
        fft_size,
        half_win,
        g_win: Arc::new(g_win),
        g_win_f32: Arc::new(g_win_f32),
        peak_amplitude,
        spec_max_db,
        max_rms,
        ref_rms,
        acoustics_computed: false,
        pitch_track: Vec::new(),
        f0_floor: 65.0_f64.max(min_disp_floor),
        f0_ceil: 500.0_f64.min(max_disp_ceil),
        formant_track: Vec::new(),
        intensity_track: Vec::new(),
    })
}

/// Compute F0 pitch, LPC formants (F1-F3), and Gaussian RMS intensity tracks from an existing
/// [`AudioAnalysis`] (typically initialized via [`analyze_pcm_lazy`]).
pub fn compute_acoustics_tracks(
    analysis: &AudioAnalysis,
    config: &AcousticConfig,
) -> Result<
    (
        Vec<PitchPoint>,
        f64,
        f64,
        Vec<FormantPoint>,
        Vec<IntensityPoint>,
    ),
    DspError,
> {
    config.validate()?;
    let samples: &[f32] = &analysis.raw;
    let pre: &[f32] = &analysis.pre;
    let sample_rate = analysis.sample_rate;
    let sr = sample_rate as f64;
    let offset = analysis.offset;
    let ref_rms = analysis.ref_rms;
    #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
    let len = samples.len();

    // =========================================================================
    // 1. Pitch F0 + Intensity Contour + Anti-Aliased Formant Decimation
    //    (parallelized via std::thread::scope when `parallel` feature is active on native targets,
    //     falling back cleanly to synchronous execution if a worker thread fails)
    // =========================================================================
    #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
    let ((pitch_track, f0_floor, f0_ceil), intensity_track, (_dec, eff_sr, dec_owned)) =
        if len >= 16_384 {
            std::thread::scope(|s| {
                let worker = s.spawn(|| {
                    let intensity = compute_intensity_track(
                        samples,
                        sample_rate,
                        offset,
                        config.intensity_window_sec,
                        config.intensity_hop_sec,
                    );
                    let dec_res = decimate_for_formants(samples, sr, config.max_formant_hz);
                    (intensity, dec_res)
                });
                let pitch = extract_pitch_track(samples, pre, sr, offset, ref_rms, config);
                let (intensity, dec_res) = match worker.join() {
                    Ok(res) => res,
                    Err(_) => {
                        let intensity = compute_intensity_track(
                            samples,
                            sample_rate,
                            offset,
                            config.intensity_window_sec,
                            config.intensity_hop_sec,
                        );
                        let dec_res = decimate_for_formants(samples, sr, config.max_formant_hz);
                        (intensity, dec_res)
                    }
                };
                (pitch, intensity, dec_res)
            })
        } else {
            let pitch = extract_pitch_track(samples, pre, sr, offset, ref_rms, config);
            let intensity = compute_intensity_track(
                samples,
                sample_rate,
                offset,
                config.intensity_window_sec,
                config.intensity_hop_sec,
            );
            let dec_res = decimate_for_formants(samples, sr, config.max_formant_hz);
            (pitch, intensity, dec_res)
        };

    #[cfg(not(all(feature = "parallel", not(target_arch = "wasm32"))))]
    let ((pitch_track, f0_floor, f0_ceil), intensity_track, (_dec, eff_sr, dec_owned)) = {
        let pitch = extract_pitch_track(samples, pre, sr, offset, ref_rms, config);
        let intensity = compute_intensity_track(
            samples,
            sample_rate,
            offset,
            config.intensity_window_sec,
            config.intensity_hop_sec,
        );
        let dec_res = decimate_for_formants(samples, sr, config.max_formant_hz);
        (pitch, intensity, dec_res)
    };

    // =========================================================================
    // 2. Formants F1-F3: Burg LPC Polynomial Root-Solving + DP Continuity
    // =========================================================================
    let mut formant_track = Vec::new();
    let dec_signal: &[f32] = match dec_owned.as_deref() {
        Some(ds) => ds,
        None => samples,
    };

    let dec_len = dec_signal.len();
    let f_win_dec = ((eff_sr * config.formant_window_sec).round() as usize).clamp(48, 4096);
    let f_hop_dec = ((eff_sr * config.formant_hop_sec).round() as usize).max(16);
    // Praat-standard adaptive order: ~2 poles per kHz of Nyquist + 2 for glottal/radiation tilt
    let p_order = config
        .lpc_order
        .unwrap_or_else(|| (((eff_sr / 1000.0).round() as usize) + 2).clamp(10, 24));

    if dec_len >= f_win_dec && p_order < f_win_dec {
        let max_fm_cap = (config.max_formant_hz - 800.0).max(config.max_formant_hz * 0.85);
        let f_nyq = (eff_sr * 0.47).min(max_fm_cap);

        // Gentle Gaussian window (Praat standard for Burg formant analysis)
        let win_weights: Vec<f64> = (0..f_win_dec)
            .map(|i| {
                let x = (i as f64 - 0.5 * (f_win_dec - 1) as f64)
                    / (0.5 * (f_win_dec - 1).max(1) as f64);
                ((-3.0 * x * x).exp() - (-3.0_f64).exp()) / (1.0 - (-3.0_f64).exp())
            })
            .collect();

        let fm_scale = (config.max_formant_hz / 5500.0).clamp(0.5, 3.0);
        let priors = [
            500.0 * fm_scale,
            1550.0 * fm_scale,
            2600.0 * fm_scale,
        ];
        let slot_bounds = [
            (200.0 * fm_scale, 1050.0 * fm_scale),
            (480.0 * fm_scale, 2950.0 * fm_scale),
            (1600.0 * fm_scale, 4450.0 * fm_scale),
        ];
        let min_df12 = 120.0 * fm_scale.min(1.0);
        let min_df23 = 200.0 * fm_scale.min(1.0);
        let pre_alpha = (-2.0 * PI * 50.0 / eff_sr).exp();

        let params = FormantExtractParams {
            dec_signal,
            pitch_track: &pitch_track,
            win_weights: &win_weights,
            offset,
            eff_sr,
            ref_rms,
            f_win_dec,
            f_hop_dec,
            p_order,
            f_nyq,
            priors,
            slot_bounds,
            min_df12,
            min_df23,
            pre_alpha,
        };

        let num_frames = (dec_len - f_win_dec) / f_hop_dec + 1;

        #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
        let raw_frames = {
            const MIN_PARALLEL_FORMANT_FRAMES: usize = 64;
            let max_workers = std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(1);
            let num_workers = if num_frames >= MIN_PARALLEL_FORMANT_FRAMES && max_workers > 1 {
                max_workers.min(num_frames / 32).max(1)
            } else {
                1
            };
            if num_workers > 1 {
                let chunk_size = num_frames.div_ceil(num_workers);
                let mut ranges = Vec::with_capacity(num_workers);
                let mut f0 = 0usize;
                while f0 < num_frames {
                    let f1 = (f0 + chunk_size).min(num_frames);
                    ranges.push(f0..f1);
                    f0 = f1;
                }
                let chunk_results: Vec<Vec<RawFmFrame>> = std::thread::scope(|s| {
                    let (first_range, rest_ranges) =
                        ranges.split_first().expect("non-empty formant frame ranges");
                    let handles: Vec<_> = rest_ranges
                        .iter()
                        .map(|range| {
                            let r = range.clone();
                            s.spawn(move || extract_formant_frames_range(&params, r))
                        })
                        .collect();
                    let mut out = Vec::with_capacity(ranges.len());
                    out.push(extract_formant_frames_range(&params, first_range.clone()));
                    for (handle, range) in handles.into_iter().zip(rest_ranges.iter()) {
                        let chunk = match handle.join() {
                            Ok(res) => res,
                            Err(_) => extract_formant_frames_range(&params, range.clone()),
                        };
                        out.push(chunk);
                    }
                    out
                });
                let total_frames: usize = chunk_results.iter().map(Vec::len).sum();
                let mut merged = Vec::with_capacity(total_frames);
                for chunk in chunk_results {
                    merged.extend(chunk);
                }
                merged
            } else {
                extract_formant_frames_range(&params, 0..num_frames)
            }
        };

        #[cfg(not(all(feature = "parallel", not(target_arch = "wasm32"))))]
        let raw_frames = extract_formant_frames_range(&params, 0..num_frames);

        // Global Viterbi DP beam search across each contiguous voiced run (gap <= 25 ms)
        // so single-frame pole splits/dropouts never cause slot-swapping F1/F2 jumps.
        let mut r0 = 0usize;
        while r0 < raw_frames.len() {
            let mut r1 = r0 + 1;
            while r1 < raw_frames.len() && (raw_frames[r1].t - raw_frames[r1 - 1].t) <= 0.025 {
                r1 += 1;
            }
            let seg = &raw_frames[r0..r1];
            let seg_len = seg.len();
            let mut dp = vec![[1e18_f64; 6]; seg_len];
            let mut back = vec![[0usize; 6]; seg_len];

            for (c_idx, c) in seg[0].cand_slice().iter().enumerate() {
                dp[0][c_idx] = c.local_cost;
            }
            for step in 1..seg_len {
                let cur_cands = seg[step].cand_slice();
                let prev_cands = seg[step - 1].cand_slice();
                for (c_idx, cur_c) in cur_cands.iter().enumerate() {
                    let cur_s = cur_c.slice();
                    let mut best = 1e18_f64;
                    let mut best_p = 0usize;
                    for (p_idx, prev_c) in prev_cands.iter().enumerate() {
                        let prev_s = prev_c.slice();
                        let k_min = cur_s.len().min(prev_s.len());
                        let mut trans = 0.0_f64;
                        for s_idx in 0..k_min {
                            let df = (cur_s[s_idx] - prev_s[s_idx]).abs();
                            let w = if s_idx == 0 {
                                2.2
                            } else if s_idx == 1 {
                                1.6
                            } else {
                                1.1
                            };
                            trans += w * df + 0.0025 * df * df;
                        }
                        if cur_s.len() != prev_s.len() {
                            trans += 350.0;
                        }
                        let total = dp[step - 1][p_idx] + trans + cur_c.local_cost;
                        if total < best {
                            best = total;
                            best_p = p_idx;
                        }
                    }
                    dp[step][c_idx] = best;
                    back[step][c_idx] = best_p;
                }
            }

            let mut pick = vec![0usize; seg_len];
            let mut best_last = 1e18_f64;
            let last_len = seg[seg_len - 1].cand_len as usize;
            for (c_idx, &val) in dp[seg_len - 1][..last_len].iter().enumerate() {
                if val < best_last {
                    best_last = val;
                    pick[seg_len - 1] = c_idx;
                }
            }
            for step in (1..seg_len).rev() {
                pick[step - 1] = back[step][pick[step]];
            }
            for (step, &c_idx) in pick.iter().enumerate() {
                formant_track.push(FormantPoint {
                    t: seg[step].t,
                    freqs: seg[step].cands[c_idx].slice().to_vec(),
                });
            }
            r0 = r1;
        }
    }

    // 3-point median + gentle Hann smoothing across contiguous 3-formant voiced runs (< 25ms hop)
    if formant_track.len() >= 3 {
        let orig_f: Vec<Vec<f64>> = formant_track.iter().map(|p| p.freqs.clone()).collect();
        let orig_t: Vec<f64> = formant_track.iter().map(|p| p.t).collect();
        let mut med_f = orig_f.clone();

        for i in 1..(formant_track.len() - 1) {
            if orig_f[i - 1].len() == 3
                && orig_f[i].len() == 3
                && orig_f[i + 1].len() == 3
                && (orig_t[i] - orig_t[i - 1]) <= 0.025
                && (orig_t[i + 1] - orig_t[i]) <= 0.025
            {
                for s_idx in 0..3 {
                    let mut arr = [
                        orig_f[i - 1][s_idx],
                        orig_f[i][s_idx],
                        orig_f[i + 1][s_idx],
                    ];
                    arr.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                    med_f[i][s_idx] = arr[1];
                }
            }
        }

        for i in 1..(formant_track.len() - 1) {
            if med_f[i - 1].len() == 3
                && med_f[i].len() == 3
                && med_f[i + 1].len() == 3
                && (orig_t[i] - orig_t[i - 1]) <= 0.025
                && (orig_t[i + 1] - orig_t[i]) <= 0.025
            {
                for s_idx in 0..3 {
                    formant_track[i].freqs[s_idx] = 0.24 * med_f[i - 1][s_idx]
                        + 0.52 * med_f[i][s_idx]
                        + 0.24 * med_f[i + 1][s_idx];
                }
            } else {
                formant_track[i].freqs.clone_from(&med_f[i]);
            }
        }
    }

    Ok((pitch_track, f0_floor, f0_ceil, formant_track, intensity_track))
}

/// Analyze mono PCM `f32` audio (STFT peak dB, F0 pitch track, LPC formant track, and RMS intensity
/// contour) using caller-specified [`AcousticConfig`] parameters.
pub fn analyze_acoustics_with_config(
    samples: Vec<f32>,
    sample_rate: u32,
    offset: f64,
    config: &AcousticConfig,
) -> Result<AudioAnalysis, DspError> {
    let mut analysis = analyze_pcm_lazy(samples, sample_rate, offset, config)?;
    let (pitch_track, f0_floor, f0_ceil, formant_track, intensity_track) =
        compute_acoustics_tracks(&analysis, config)?;
    analysis.pitch_track = pitch_track;
    analysis.f0_floor = f0_floor;
    analysis.f0_ceil = f0_ceil;
    analysis.formant_track = formant_track;
    analysis.intensity_track = intensity_track;
    analysis.acoustics_computed = true;
    Ok(analysis)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn butterworth_coeffs_passthrough_on_invalid_or_high_cutoff() {
        assert!(Butterworth2ndCoeffs::new(0.0, 1700.0).is_none());
        assert!(Butterworth2ndCoeffs::new(-48_000.0, 1700.0).is_none());
        assert!(Butterworth2ndCoeffs::new(f64::NAN, 1700.0).is_none());
        assert!(Butterworth2ndCoeffs::new(48_000.0, 0.0).is_none());
        assert!(Butterworth2ndCoeffs::new(48_000.0, -100.0).is_none());
        assert!(Butterworth2ndCoeffs::new(48_000.0, f64::INFINITY).is_none());
        assert!(Butterworth2ndCoeffs::new(48_000.0, 48_000.0 * 0.45).is_none());
        assert!(Butterworth2ndCoeffs::new(48_000.0, 48_000.0 * 0.449).is_some());
    }

    #[test]
    fn butterworth_chunked_with_2pad_halo_matches_whole_signal() {
        let sr = 48_000.0_f64;
        let cutoff = 1700.0_f64;
        let len = 80_000usize;
        let chunk_step = 32_768usize;
        let coeffs = Butterworth2ndCoeffs::new(sr, cutoff).expect("valid coeffs");
        let halo = coeffs.pad * 2;

        let signal: Vec<f64> = (0..len)
            .map(|i| {
                let t = i as f64 / sr;
                0.5 * (2.0 * PI * 180.0 * t).sin()
                    + 0.3 * (2.0 * PI * 900.0 * t).sin()
                    + 0.2 * (2.0 * PI * 4200.0 * t).sin()
                    + 0.05
            })
            .collect();

        let mut whole = signal.clone();
        let mut whole_tmp = vec![0.0_f64; len];
        lowpass_zero_phase_butterworth_2nd(&mut whole, &mut whole_tmp, sr, cutoff);

        let mut chunked = vec![0.0_f64; len];
        let mut buf = Vec::new();
        let mut tmp = Vec::new();
        let mut v_start = 0usize;
        while v_start < len {
            let v_end = (v_start + chunk_step).min(len);
            let r_start = v_start.saturating_sub(halo);
            let r_end = (v_end + halo).min(len);
            let raw_len = r_end - r_start;
            buf.resize(raw_len, 0.0);
            tmp.resize(raw_len, 0.0);
            buf.copy_from_slice(&signal[r_start..r_end]);
            coeffs.filter_zero_phase_sanitized(&mut buf, &mut tmp);
            let offset = v_start - r_start;
            chunked[v_start..v_end].copy_from_slice(&buf[offset..offset + (v_end - v_start)]);
            v_start = v_end;
        }

        let max_err = whole
            .iter()
            .zip(&chunked)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0_f64, f64::max);
        assert!(
            max_err < 1e-6,
            "chunked filtering with 2*pad halo diverged from whole-signal pass: max_err={max_err:.3e}"
        );
    }

    #[test]
    fn burg_lpc_recursion_matches_scalar_reference_and_rejects_silence() {
        let n = 480usize;
        let p_order = 18usize;
        let sr = 16_000.0_f64;
        let mut signal = vec![0.0_f64; n];
        for (i, slot) in signal.iter_mut().enumerate() {
            let t = i as f64 / sr;
            let x = (i as f64 - 0.5 * (n - 1) as f64) / (0.5 * (n - 1) as f64);
            let w = ((-3.0 * x * x).exp() - (-3.0_f64).exp()) / (1.0 - (-3.0_f64).exp());
            let dither = (((i.wrapping_mul(2654435761) >> 16) % 1024) as f64 / 512.0) - 1.0;
            *slot = w
                * (0.6 * (2.0 * PI * 500.0 * t).sin()
                    + 0.35 * (2.0 * PI * 1600.0 * t).sin()
                    + 0.2 * (2.0 * PI * 2600.0 * t).sin()
                    + 0.02 * dither);
        }

        // Reference scalar reverse-loop Burg
        let mut ref_ef = signal.clone();
        let mut ref_eb = signal.clone();
        let mut ref_a = vec![0.0_f64; p_order + 1];
        let mut ref_prev = vec![0.0_f64; p_order + 1];
        ref_a[0] = 1.0;
        for m in 1..=p_order {
            let mut num = 0.0_f64;
            let mut den = 0.0_f64;
            for i in m..n {
                let f_val = ref_ef[i];
                let b_val = ref_eb[i - 1];
                num += f_val * b_val;
                den += f_val * f_val + b_val * b_val;
            }
            let k = (-2.0 * num / den).clamp(-0.9992, 0.9992);
            for i in (m..n).rev() {
                let f_old = ref_ef[i];
                let b_old = ref_eb[i - 1];
                ref_ef[i] = f_old + k * b_old;
                ref_eb[i] = b_old + k * f_old;
            }
            for j in 1..m {
                ref_prev[j] = ref_a[j] + k * ref_a[m - j];
            }
            ref_a[1..m].copy_from_slice(&ref_prev[1..m]);
            ref_a[m] = k;
        }

        let mut ef = signal.clone();
        let mut eb = signal;
        let mut eb_next = vec![0.0_f64; n];
        let mut lpc_a = vec![0.0_f64; p_order + 1];
        let mut lpc_prev = vec![0.0_f64; p_order + 1];
        assert!(burg_lpc_recursion(
            &mut ef,
            &mut eb,
            &mut eb_next,
            &mut lpc_a,
            &mut lpc_prev,
            p_order
        ));
        let max_diff = ref_a
            .iter()
            .zip(&lpc_a)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0_f64, f64::max);
        assert!(
            max_diff < 1e-11,
            "burg_lpc_recursion diverged from scalar reference: max_diff={max_diff:.3e}"
        );

        // Silence must be cleanly rejected
        ef.fill(0.0);
        eb.fill(0.0);
        eb_next.fill(0.0);
        assert!(!burg_lpc_recursion(
            &mut ef,
            &mut eb,
            &mut eb_next,
            &mut lpc_a,
            &mut lpc_prev,
            p_order
        ));
    }

    #[test]
    fn multi_chunk_formant_extraction_matches_single_chunk() {
        let sr = 16_000u32;
        let dur_sec = 1.5_f64;
        let n = (sr as f64 * dur_sec).round() as usize;
        let mut pcm = vec![0.0_f32; n];
        let mut phase = 0.0_f64;
        let mut y1 = [0.0_f64; 3];
        let mut y2 = [0.0_f64; 3];
        let formants = [(500.0_f64, 60.0_f64), (1600.0, 90.0), (2600.0, 120.0)];
        let mut coefs = [(0.0_f64, 0.0_f64, 0.0_f64); 3];
        for (idx, &(f, bw)) in formants.iter().enumerate() {
            let rad = (-PI * bw / sr as f64).exp();
            let a1 = -2.0 * rad * (2.0 * PI * f / sr as f64).cos();
            let a2 = rad * rad;
            coefs[idx] = (1.0 + a1 + a2, a1, a2);
        }
        for sample in pcm.iter_mut() {
            phase += 120.0 / sr as f64;
            if phase >= 1.0 {
                phase -= 1.0;
            }
            let src = if phase < 0.06 { 1.0 } else { -0.064 };
            let mut x = src * 0.15;
            for r in 0..3 {
                let (gain, a1, a2) = coefs[r];
                let y = gain * x - a1 * y1[r] - a2 * y2[r];
                y2[r] = y1[r];
                y1[r] = y;
                x = y;
            }
            *sample = (x * 1.5).clamp(-0.95, 0.95) as f32;
        }

        let cfg = AcousticConfig::default();
        let analysis = analyze_pcm_lazy(pcm, sr, 0.0, &cfg).expect("lazy analysis");
        let eff_sr = sr as f64;
        let f_win_dec = ((eff_sr * cfg.formant_window_sec).round() as usize).clamp(48, 4096);
        let f_hop_dec = ((eff_sr * cfg.formant_hop_sec).round() as usize).max(16);
        let p_order = (((eff_sr / 1000.0).round() as usize) + 2).clamp(10, 24);
        let max_fm_cap = (cfg.max_formant_hz - 800.0).max(cfg.max_formant_hz * 0.85);
        let f_nyq = (eff_sr * 0.47).min(max_fm_cap);
        let win_weights: Vec<f64> = (0..f_win_dec)
            .map(|i| {
                let x = (i as f64 - 0.5 * (f_win_dec - 1) as f64)
                    / (0.5 * (f_win_dec - 1).max(1) as f64);
                ((-3.0 * x * x).exp() - (-3.0_f64).exp()) / (1.0 - (-3.0_f64).exp())
            })
            .collect();
        let (pitch_track, _, _) =
            extract_pitch_track(&analysis.raw, &analysis.pre, eff_sr, 0.0, analysis.ref_rms, &cfg);
        let fm_scale = (cfg.max_formant_hz / 5500.0).clamp(0.5, 3.0);
        let params = FormantExtractParams {
            dec_signal: &analysis.raw,
            pitch_track: &pitch_track,
            win_weights: &win_weights,
            offset: 0.0,
            eff_sr,
            ref_rms: analysis.ref_rms,
            f_win_dec,
            f_hop_dec,
            p_order,
            f_nyq,
            priors: [500.0 * fm_scale, 1550.0 * fm_scale, 2600.0 * fm_scale],
            slot_bounds: [
                (200.0 * fm_scale, 1050.0 * fm_scale),
                (480.0 * fm_scale, 2950.0 * fm_scale),
                (1600.0 * fm_scale, 4450.0 * fm_scale),
            ],
            min_df12: 120.0 * fm_scale.min(1.0),
            min_df23: 200.0 * fm_scale.min(1.0),
            pre_alpha: (-2.0 * PI * 50.0 / eff_sr).exp(),
        };

        let num_frames = (analysis.raw.len() - f_win_dec) / f_hop_dec + 1;
        assert!(num_frames >= 128, "expected multi-chunk frame count");

        let single = extract_formant_frames_range(&params, 0..num_frames);
        let chunk_size = num_frames.div_ceil(4);
        let mut multi = Vec::with_capacity(single.len());
        let mut f0 = 0usize;
        while f0 < num_frames {
            let f1 = (f0 + chunk_size).min(num_frames);
            multi.extend(extract_formant_frames_range(&params, f0..f1));
            f0 = f1;
        }

        assert_eq!(single.len(), multi.len(), "frame counts must match");
        let mut max_hz_diff = 0.0_f64;
        for (a, b) in single.iter().zip(&multi) {
            assert!((a.t - b.t).abs() < 1e-12, "timestamps must match");
            assert_eq!(a.cand_len, b.cand_len, "candidate counts must match");
            for (ca, cb) in a.cand_slice().iter().zip(b.cand_slice()) {
                assert_eq!(ca.len, cb.len);
                for (&fa, &fb) in ca.slice().iter().zip(cb.slice()) {
                    max_hz_diff = max_hz_diff.max((fa - fb).abs());
                }
            }
        }
        assert!(
            max_hz_diff < 1e-3,
            "multi-chunk formant candidates diverged from single-chunk: max_hz_diff={max_hz_diff:.3e} Hz"
        );
    }

    #[test]
    fn packed_audio_analysis_round_trip_matches_summary_exactly() {
        let summary = AudioAnalysisSummary {
            session_id: 7,
            sample_rate: 44_100,
            sample_count: 26_460_000,
            duration: 600.0,
            offset: 1.25,
            peak_amplitude: 0.875_f32,
            spec_max_db: -3.5,
            f0_floor: 72.5,
            f0_ceil: 412.25,
            pitch_track: vec![
                PitchPoint { t: 1.256, f0: None },
                PitchPoint {
                    t: 1.262,
                    f0: Some(184.75),
                },
                PitchPoint {
                    t: 601.244,
                    f0: Some(219.125),
                },
            ],
            formant_track: vec![
                FormantPoint {
                    t: 1.26,
                    freqs: vec![],
                },
                FormantPoint {
                    t: 1.27,
                    freqs: vec![512.5],
                },
                FormantPoint {
                    t: 1.28,
                    freqs: vec![520.0, 1480.25],
                },
                FormantPoint {
                    t: 1.29,
                    freqs: vec![530.0, 1510.5, 2610.75],
                },
            ],
            intensity_track: vec![
                IntensityPoint { t: 1.26, db: 0.0 },
                IntensityPoint { t: 1.27, db: 64.125 },
            ],
        };

        let packed = summary.pack_le().expect("pack_le succeeds");
        assert_eq!(
            packed.len(),
            PACKED_AUDIO_ANALYSIS_HEADER_BYTES + 3 * 16 + 4 * 32 + 2 * 16
        );

        let unpacked = unpack_audio_analysis_summary_le(&packed).expect("unpack succeeds");
        assert_eq!(unpacked.session_id, summary.session_id);
        assert_eq!(unpacked.sample_rate, summary.sample_rate);
        assert_eq!(unpacked.sample_count, summary.sample_count);
        assert_eq!(unpacked.duration.to_bits(), summary.duration.to_bits());
        assert_eq!(unpacked.offset.to_bits(), summary.offset.to_bits());
        assert_eq!(
            unpacked.peak_amplitude.to_bits(),
            summary.peak_amplitude.to_bits()
        );
        assert_eq!(unpacked.spec_max_db.to_bits(), summary.spec_max_db.to_bits());
        assert_eq!(unpacked.f0_floor.to_bits(), summary.f0_floor.to_bits());
        assert_eq!(unpacked.f0_ceil.to_bits(), summary.f0_ceil.to_bits());

        assert_eq!(unpacked.pitch_track.len(), summary.pitch_track.len());
        for (got, exp) in unpacked.pitch_track.iter().zip(&summary.pitch_track) {
            assert_eq!(got.t.to_bits(), exp.t.to_bits());
            assert_eq!(got.f0.map(f64::to_bits), exp.f0.map(f64::to_bits));
        }

        assert_eq!(unpacked.formant_track.len(), summary.formant_track.len());
        for (got, exp) in unpacked.formant_track.iter().zip(&summary.formant_track) {
            assert_eq!(got.t.to_bits(), exp.t.to_bits());
            assert_eq!(got.freqs.len(), exp.freqs.len());
            for (gf, ef) in got.freqs.iter().zip(&exp.freqs) {
                assert_eq!(gf.to_bits(), ef.to_bits());
            }
        }

        assert_eq!(unpacked.intensity_track.len(), summary.intensity_track.len());
        for (got, exp) in unpacked.intensity_track.iter().zip(&summary.intensity_track) {
            assert_eq!(got.t.to_bits(), exp.t.to_bits());
            assert_eq!(got.db.to_bits(), exp.db.to_bits());
        }

        // Truncated header & payload checks
        assert!(unpack_audio_analysis_summary_le(&packed[..16]).is_err());
        assert!(unpack_audio_analysis_summary_le(&packed[..packed.len() - 1]).is_err());

        // Invalid magic check
        let mut bad_magic = packed.clone();
        bad_magic[0] ^= 0xff;
        assert!(unpack_audio_analysis_summary_le(&bad_magic).is_err());
    }
}
