pub mod analysis;
pub mod fft;
pub mod spectrogram;
pub mod wav;

pub use analysis::{
    analyze_acoustics_with_config, analyze_pcm_f32, compute_intensity_track,
    extract_formant_poles_from_lpc, lowpass_zero_phase_butterworth_2nd, summarize_pcm_f32,
    AcousticConfig, AudioAnalysis, AudioAnalysisSummary, AudioSummary, FormantPoint,
    IntensityPoint, PitchPoint,
};
pub use fft::{try_fft_in_place, try_ifft_in_place, MAX_SPEC_FFT_SIZE};
pub use spectrogram::{
    build_palette_lut, colorize_spectrogram_rgba, compute_spectrogram_grid,
    compute_spectrogram_raster_matrix, render_spectrogram_rgba, MAX_SPECTROGRAM_PIXELS,
};
pub use wav::{decode_wav_bytes, DecodedWav};

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};
use tg_core::model::{ContourBox, ContourPath, LinearSeg};
use thiserror::Error;

const MAX_SPEC_CACHE_PER_SESSION: usize = 24;

#[derive(Debug, Error)]
pub enum DspError {
    #[error("Invalid audio data: {0}")]
    InvalidAudio(String),
    #[error("Audio session not found: {0}")]
    SessionNotFound(u32),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectrogramRgbaOutput {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct SpecCacheKey {
    kind: u8, // 0 = raster matrix, 1 = contour grid
    width: usize,
    height: usize,
    band_origin_x_bits: u64,
    band_content_w_bits: u64,
    max_freq_bits: u64,
    dyn_range_bits: u64,
    smooth: bool,
    segs_sig: Vec<(u64, u64, u64, u64, bool)>,
}

impl SpecCacheKey {
    fn quant_bits(v: f64) -> u64 {
        if !v.is_finite() {
            0
        } else {
            ((v * 1e6).round() as i64) as u64
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn new(
        kind: u8,
        width: usize,
        height: usize,
        band_origin_x: f64,
        band_content_w: f64,
        max_freq: f64,
        dyn_range: f64,
        smooth: bool,
        segs: &[LinearSeg],
    ) -> Self {
        let segs_sig = segs
            .iter()
            .map(|s| {
                (
                    Self::quant_bits(s.x0),
                    Self::quant_bits(s.x1),
                    Self::quant_bits(s.t0),
                    Self::quant_bits(s.t1),
                    s.collapsed,
                )
            })
            .collect();
        Self {
            kind,
            width,
            height,
            band_origin_x_bits: Self::quant_bits(band_origin_x),
            band_content_w_bits: Self::quant_bits(band_content_w),
            max_freq_bits: Self::quant_bits(max_freq),
            dyn_range_bits: Self::quant_bits(dyn_range),
            smooth,
            segs_sig,
        }
    }
}

struct CachedSpecMatrix {
    width: u32,
    height: u32,
    values: Vec<f32>,
}

struct SessionEntry {
    analysis: Arc<AudioAnalysis>,
    global_energy_profile: Option<tg_core::nn::GlobalEnergyProfile>,
    spec_cache: HashMap<SpecCacheKey, Arc<CachedSpecMatrix>>,
    spec_cache_order: VecDeque<SpecCacheKey>,
    spec_cache_hits: usize,
}

impl SessionEntry {
    fn new(analysis: AudioAnalysis) -> Self {
        Self {
            analysis: Arc::new(analysis),
            global_energy_profile: None,
            spec_cache: HashMap::new(),
            spec_cache_order: VecDeque::new(),
            spec_cache_hits: 0,
        }
    }

    fn insert_spec_cache(&mut self, key: SpecCacheKey, val: Arc<CachedSpecMatrix>) {
        if self.spec_cache.contains_key(&key) {
            self.spec_cache.insert(key, val);
            return;
        }
        while self.spec_cache_order.len() >= MAX_SPEC_CACHE_PER_SESSION {
            if let Some(oldest) = self.spec_cache_order.pop_front() {
                self.spec_cache.remove(&oldest);
            }
        }
        self.spec_cache_order.push_back(key.clone());
        self.spec_cache.insert(key, val);
    }
}

struct SessionSlot {
    next_id: u32,
    sessions: HashMap<u32, SessionEntry>,
}

fn session_store() -> &'static Mutex<SessionSlot> {
    static STORE: OnceLock<Mutex<SessionSlot>> = OnceLock::new();
    STORE.get_or_init(|| {
        Mutex::new(SessionSlot {
            next_id: 1,
            sessions: HashMap::new(),
        })
    })
}

/// Load & analyze raw mono PCM f32 samples into a new multi-session audio entry
/// using default [`AcousticConfig`] parameters.
pub fn load_pcm_session(
    samples: Vec<f32>,
    sample_rate: u32,
    offset: f64,
) -> Result<AudioAnalysisSummary, DspError> {
    load_pcm_session_with_config(samples, sample_rate, offset, &AcousticConfig::default())
}

/// Load & analyze raw mono PCM f32 samples into a new multi-session audio entry
/// using caller-specified [`AcousticConfig`] parameters.
pub fn load_pcm_session_with_config(
    samples: Vec<f32>,
    sample_rate: u32,
    offset: f64,
    config: &AcousticConfig,
) -> Result<AudioAnalysisSummary, DspError> {
    let analysis = analyze_acoustics_with_config(samples, sample_rate, offset, config)?;
    let mut guard = session_store()
        .lock()
        .map_err(|_| DspError::InvalidAudio("Audio session lock poisoned".into()))?;
    let mut id = guard.next_id;
    while id == 0 || guard.sessions.contains_key(&id) {
        id = id.wrapping_add(1).max(1);
    }
    guard.next_id = id.wrapping_add(1).max(1);
    let summary = analysis.to_summary(id);
    guard.sessions.insert(id, SessionEntry::new(analysis));
    Ok(summary)
}

/// Decode WAV bytes and analyze into a new multi-session audio entry
/// using default [`AcousticConfig`] parameters.
pub fn load_wav_session(bytes: &[u8], offset: f64) -> Result<AudioAnalysisSummary, DspError> {
    let wav = decode_wav_bytes(bytes)?;
    load_pcm_session(wav.mono, wav.sample_rate, offset)
}

/// Decode WAV bytes and analyze into a new multi-session audio entry
/// using caller-specified [`AcousticConfig`] parameters.
pub fn load_wav_session_with_config(
    bytes: &[u8],
    offset: f64,
    config: &AcousticConfig,
) -> Result<AudioAnalysisSummary, DspError> {
    let wav = decode_wav_bytes(bytes)?;
    load_pcm_session_with_config(wav.mono, wav.sample_rate, offset, config)
}

/// Remove a single audio session by ID. Returns true if it existed.
pub fn remove_audio_session(session_id: u32) -> bool {
    if let Ok(mut guard) = session_store().lock() {
        guard.sessions.remove(&session_id).is_some()
    } else {
        false
    }
}

/// Clear all audio sessions.
pub fn clear_audio_session() {
    if let Ok(mut guard) = session_store().lock() {
        guard.sessions.clear();
    }
}

/// Diagnostic helper returning `(cached_entries, cache_hits)` for a session's normalized dB matrix cache.
pub fn session_spec_cache_stats(session_id: u32) -> Result<(usize, usize), DspError> {
    let guard = session_store()
        .lock()
        .map_err(|_| DspError::InvalidAudio("Audio session lock poisoned".into()))?;
    match guard.sessions.get(&session_id) {
        Some(entry) => Ok((entry.spec_cache.len(), entry.spec_cache_hits)),
        None => Err(DspError::SessionNotFound(session_id)),
    }
}

pub fn with_session<R, F>(session_id: u32, f: F) -> Result<R, DspError>
where
    F: FnOnce(&AudioAnalysis) -> R,
{
    let analysis = {
        let guard = session_store()
            .lock()
            .map_err(|_| DspError::InvalidAudio("Audio session lock poisoned".into()))?;
        guard
            .sessions
            .get(&session_id)
            .map(|entry| Arc::clone(&entry.analysis))
            .ok_or(DspError::SessionNotFound(session_id))?
    };
    Ok(f(&analysis))
}

#[allow(clippy::too_many_arguments)]
pub fn session_render_spectrogram_rgba(
    session_id: u32,
    segs: &[LinearSeg],
    band_origin_x: f64,
    band_content_w: f64,
    spec_h: f64,
    max_freq: f64,
    scale: f64,
    dyn_range: f64,
    palette_key: &str,
) -> Result<SpectrogramRgbaOutput, DspError> {
    if !band_origin_x.is_finite()
        || !band_content_w.is_finite()
        || !spec_h.is_finite()
        || !max_freq.is_finite()
        || !scale.is_finite()
        || !dyn_range.is_finite()
        || max_freq <= 0.0
        || scale <= 0.0
        || dyn_range <= 0.0
    {
        return Err(DspError::InvalidAudio(
            "Spectrogram parameters must be finite and positive".into(),
        ));
    }
    if band_content_w < 2.0 || spec_h < 4.0 {
        return Ok(SpectrogramRgbaOutput {
            width: 0,
            height: 0,
            rgba: Vec::new(),
        });
    }
    let eff_scale = scale.clamp(0.5, 6.0);
    let px_w_f = (band_content_w * eff_scale).round().max(2.0);
    let px_h_f = (spec_h * eff_scale).round().max(4.0);
    if !px_w_f.is_finite()
        || !px_h_f.is_finite()
        || px_w_f > (u32::MAX as f64)
        || px_h_f > (u32::MAX as f64)
    {
        return Err(DspError::InvalidAudio(
            "Spectrogram dimensions overflow u32".into(),
        ));
    }
    let px_w = px_w_f as usize;
    let px_h = px_h_f as usize;
    let total_px = px_w
        .checked_mul(px_h)
        .ok_or_else(|| DspError::InvalidAudio("Spectrogram pixel count overflow".into()))?;
    if total_px > MAX_SPECTROGRAM_PIXELS {
        return Err(DspError::InvalidAudio(format!(
            "Spectrogram dimensions {px_w}x{px_h} exceed maximum pixel cap ({MAX_SPECTROGRAM_PIXELS})"
        )));
    }

    let key = SpecCacheKey::new(
        0,
        px_w,
        px_h,
        band_origin_x,
        band_content_w,
        max_freq,
        dyn_range,
        false,
        segs,
    );

    let cached_or_analysis = {
        let mut guard = session_store()
            .lock()
            .map_err(|_| DspError::InvalidAudio("Audio session lock poisoned".into()))?;
        let entry = guard
            .sessions
            .get_mut(&session_id)
            .ok_or(DspError::SessionNotFound(session_id))?;
        if let Some(cached) = entry.spec_cache.get(&key) {
            entry.spec_cache_hits += 1;
            Ok(Arc::clone(cached))
        } else {
            Err(Arc::clone(&entry.analysis))
        }
    };

    let matrix = match cached_or_analysis {
        Ok(cached) => cached,
        Err(analysis) => {
            let (width, height, values) = compute_spectrogram_raster_matrix(
                &analysis,
                segs,
                band_origin_x,
                band_content_w,
                spec_h,
                max_freq,
                scale,
                dyn_range,
            );
            let arc = Arc::new(CachedSpecMatrix {
                width,
                height,
                values,
            });
            if let Ok(mut guard) = session_store().lock() {
                if let Some(entry) = guard.sessions.get_mut(&session_id) {
                    entry.insert_spec_cache(key, Arc::clone(&arc));
                }
            }
            arc
        }
    };

    let rgba = colorize_spectrogram_rgba(matrix.width, matrix.height, &matrix.values, palette_key);
    Ok(SpectrogramRgbaOutput {
        width: matrix.width,
        height: matrix.height,
        rgba,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn session_compute_contours(
    session_id: u32,
    segs: &[LinearSeg],
    band_origin_x: f64,
    band_content_w: f64,
    max_freq: f64,
    cols: usize,
    rows: usize,
    dyn_range: f64,
    smooth: bool,
    box_rect: ContourBox,
    levels: usize,
    palette_key: &str,
) -> Result<Vec<ContourPath>, DspError> {
    if !band_origin_x.is_finite()
        || !band_content_w.is_finite()
        || !max_freq.is_finite()
        || !dyn_range.is_finite()
        || band_content_w <= 0.0
        || max_freq <= 0.0
        || dyn_range <= 0.0
    {
        return Err(DspError::InvalidAudio(
            "Spectrogram contour parameters must be finite and positive".into(),
        ));
    }
    let total_cells = cols
        .checked_mul(rows)
        .ok_or_else(|| DspError::InvalidAudio("Spectrogram grid dimensions overflow".into()))?;
    if total_cells > MAX_SPECTROGRAM_PIXELS {
        return Err(DspError::InvalidAudio(format!(
            "Spectrogram grid {cols}x{rows} exceeds maximum pixel cap ({MAX_SPECTROGRAM_PIXELS})"
        )));
    }

    let key = SpecCacheKey::new(
        1,
        cols,
        rows,
        band_origin_x,
        band_content_w,
        max_freq,
        dyn_range,
        smooth,
        segs,
    );

    let cached_or_analysis = {
        let mut guard = session_store()
            .lock()
            .map_err(|_| DspError::InvalidAudio("Audio session lock poisoned".into()))?;
        let entry = guard
            .sessions
            .get_mut(&session_id)
            .ok_or(DspError::SessionNotFound(session_id))?;
        if let Some(cached) = entry.spec_cache.get(&key) {
            entry.spec_cache_hits += 1;
            Ok(Arc::clone(cached))
        } else {
            Err(Arc::clone(&entry.analysis))
        }
    };

    let grid = match cached_or_analysis {
        Ok(cached) => cached,
        Err(analysis) => {
            let values = compute_spectrogram_grid(
                &analysis,
                segs,
                band_origin_x,
                band_content_w,
                max_freq,
                cols,
                rows,
                dyn_range,
                smooth,
            );
            let arc = Arc::new(CachedSpecMatrix {
                width: cols as u32,
                height: rows as u32,
                values,
            });
            if let Ok(mut guard) = session_store().lock() {
                if let Some(entry) = guard.sessions.get_mut(&session_id) {
                    entry.insert_spec_cache(key, Arc::clone(&arc));
                }
            }
            arc
        }
    };

    Ok(tg_core::generate_spectrogram_contours(
        &grid.values,
        cols,
        rows,
        box_rect,
        levels,
        palette_key,
    ))
}

pub fn session_waveform_path(
    session_id: u32,
    segs: &[LinearSeg],
    y: f64,
    h: f64,
) -> Result<String, DspError> {
    with_session(session_id, |analysis| analysis.compute_waveform_path(segs, y, h))
}

pub fn session_zero_crossing(
    session_id: u32,
    t: f64,
    max_window_sec: f64,
) -> Result<f64, DspError> {
    with_session(session_id, |analysis| {
        analysis.find_nearest_zero_crossing(t, max_window_sec)
    })
}

/// Clamped padded mono PCM window sliced directly from an active session's `AudioAnalysis.raw`,
/// accompanied by the lazily cached whole-recording `GlobalEnergyProfile` for seamless chunked VAD.
#[derive(Debug, Clone)]
pub struct SessionPcmWindow {
    pub samples: Vec<f32>,
    pub sample_rate: u32,
    pub pad_origin_sec: f64,
    pub start_sec: f64,
    pub end_sec: f64,
    pub duration_sec: f64,
    pub global_profile: tg_core::nn::GlobalEnergyProfile,
}

/// Extract a padded mono PCM slice for audio-relative `[start_sec, end_sec]` from an active session.
/// Clones `Arc<AudioAnalysis>` under a brief lock, computes any uncached `GlobalEnergyProfile` and
/// window copy outside the mutex, and writes the profile back if the session still exists.
pub fn session_pcm_window(
    session_id: u32,
    start_sec: f64,
    end_sec: f64,
    pad_sec: f64,
) -> Result<SessionPcmWindow, DspError> {
    let (analysis, cached_profile) = {
        let guard = session_store()
            .lock()
            .map_err(|_| DspError::InvalidAudio("Audio session lock poisoned".into()))?;
        let entry = guard
            .sessions
            .get(&session_id)
            .ok_or(DspError::SessionNotFound(session_id))?;
        (Arc::clone(&entry.analysis), entry.global_energy_profile)
    };

    let global_profile = match cached_profile {
        Some(prof) => prof,
        None => {
            let prof = tg_core::nn::prescan_global_energy_profile(&analysis.raw, analysis.sample_rate);
            if let Ok(mut guard) = session_store().lock() {
                if let Some(entry) = guard.sessions.get_mut(&session_id) {
                    entry.global_energy_profile = Some(prof);
                }
            }
            prof
        }
    };

    let sr = analysis.sample_rate;
    let len = analysis.raw.len();
    if sr == 0 || len == 0 {
        return Ok(SessionPcmWindow {
            samples: Vec::new(),
            sample_rate: sr,
            pad_origin_sec: 0.0,
            start_sec: 0.0,
            end_sec: 0.0,
            duration_sec: 0.0,
            global_profile,
        });
    }
    let fs = sr as f64;
    let duration_sec = (len as f64) / fs;
    let s0 = if start_sec.is_finite() {
        start_sec.clamp(0.0, duration_sec)
    } else {
        0.0
    };
    let s1 = if end_sec.is_finite() {
        end_sec.clamp(s0, duration_sec)
    } else {
        duration_sec
    };
    let pad = if pad_sec.is_finite() && pad_sec > 0.0 {
        pad_sec
    } else {
        0.0
    };
    let pad_l = (s0 - pad).max(0.0);
    let pad_r = (s1 + pad).min(duration_sec);
    let lo = ((pad_l * fs).floor() as usize).min(len);
    let hi = ((pad_r * fs).ceil() as usize).min(len);
    let pad_origin_sec = (lo as f64) / fs;
    let samples = if hi > lo {
        analysis.raw[lo..hi].to_vec()
    } else {
        Vec::new()
    };
    Ok(SessionPcmWindow {
        samples,
        sample_rate: sr,
        pad_origin_sec,
        start_sec: s0,
        end_sec: s1,
        duration_sec,
        global_profile,
    })
}
