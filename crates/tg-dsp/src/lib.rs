pub mod analysis;
pub mod fft;
pub mod spectrogram;
pub mod wav;

pub use analysis::{
    analyze_acoustics_with_config, analyze_pcm_f32, analyze_pcm_lazy, compute_acoustics_tracks,
    compute_intensity_track, extract_formant_poles_from_lpc, lowpass_zero_phase_butterworth_2nd,
    pack_audio_analysis_tracks_le, summarize_pcm_f32, unpack_audio_analysis_summary_le,
    AcousticConfig, AudioAnalysis, AudioAnalysisSummary, AudioSummary, FormantPoint,
    IntensityPoint, PitchPoint, PACKED_AUDIO_ANALYSIS_HEADER_BYTES, PACKED_AUDIO_ANALYSIS_MAGIC,
    PACKED_AUDIO_ANALYSIS_VERSION,
};
pub use fft::{try_fft_in_place, try_ifft_in_place, MAX_SPEC_FFT_SIZE};
pub use spectrogram::{
    build_palette_lut, colorize_spectrogram_rgba, colorize_spectrogram_rgba_packed,
    compute_spectrogram_grid, compute_spectrogram_raster_matrix, render_spectrogram_rgba,
    MAX_SPECTROGRAM_PIXELS,
};
pub use wav::{decode_wav_bytes, DecodedWav};

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};
use tg_core::acoustic_split::{
    AcousticClass, AcousticSplitInput, AcousticSplitOutput, F0Frame, PinnedCut, SplitGranularity,
};
use tg_core::model::{ContourBox, ContourPath, LinearSeg};
use tg_core::nn::{AcousticSnapPeak, AcousticSnapResult, VadParams, VadSegment};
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

fn insert_analysis_session(analysis: AudioAnalysis) -> Result<AudioAnalysisSummary, DspError> {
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

fn insert_analysis_session_packed(analysis: AudioAnalysis) -> Result<Vec<u8>, DspError> {
    let mut guard = session_store()
        .lock()
        .map_err(|_| DspError::InvalidAudio("Audio session lock poisoned".into()))?;
    let mut id = guard.next_id;
    while id == 0 || guard.sessions.contains_key(&id) {
        id = id.wrapping_add(1).max(1);
    }
    let packed = analysis.pack_summary_le(id)?;
    guard.next_id = id.wrapping_add(1).max(1);
    guard.sessions.insert(id, SessionEntry::new(analysis));
    Ok(packed)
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

/// Load & analyze raw mono PCM f32 samples into a new multi-session audio entry and return
/// the packed little-endian binary summary directly without cloning track vectors.
pub fn load_pcm_session_packed(
    samples: Vec<f32>,
    sample_rate: u32,
    offset: f64,
) -> Result<Vec<u8>, DspError> {
    let analysis =
        analyze_acoustics_with_config(samples, sample_rate, offset, &AcousticConfig::default())?;
    insert_analysis_session_packed(analysis)
}

/// Fast lazy PCM session loader: computes pre-emphasis + spectrogram peak dB for instant
/// waveform/spectrogram rendering while deferring F0/formant/intensity until [`compute_session_acoustics`].
pub fn load_pcm_session_lazy(
    samples: Vec<f32>,
    sample_rate: u32,
    offset: f64,
) -> Result<AudioAnalysisSummary, DspError> {
    let analysis = analyze_pcm_lazy(samples, sample_rate, offset, &AcousticConfig::default())?;
    insert_analysis_session(analysis)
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
    insert_analysis_session(analysis)
}

/// Decode WAV bytes and analyze into a new multi-session audio entry
/// using default [`AcousticConfig`] parameters.
pub fn load_wav_session(bytes: &[u8], offset: f64) -> Result<AudioAnalysisSummary, DspError> {
    let wav = decode_wav_bytes(bytes)?;
    load_pcm_session(wav.mono, wav.sample_rate, offset)
}

/// Decode WAV bytes and analyze into a new multi-session audio entry, returning the packed
/// little-endian binary summary directly without cloning track vectors.
pub fn load_wav_session_packed(bytes: &[u8], offset: f64) -> Result<Vec<u8>, DspError> {
    let wav = decode_wav_bytes(bytes)?;
    load_pcm_session_packed(wav.mono, wav.sample_rate, offset)
}

/// Decode WAV bytes into a lazy audio session (instant waveform/spectrogram, deferred F0/formants/intensity).
pub fn load_wav_session_lazy(bytes: &[u8], offset: f64) -> Result<AudioAnalysisSummary, DspError> {
    let wav = decode_wav_bytes(bytes)?;
    load_pcm_session_lazy(wav.mono, wav.sample_rate, offset)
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

/// Compute F0 pitch, LPC formants (F1-F3), and intensity tracks on demand for a lazy session.
/// Idempotent: returns cached tracks immediately if already computed.
pub fn compute_session_acoustics(session_id: u32) -> Result<AudioAnalysisSummary, DspError> {
    let analysis = {
        let guard = session_store()
            .lock()
            .map_err(|_| DspError::InvalidAudio("Audio session lock poisoned".into()))?;
        let entry = guard
            .sessions
            .get(&session_id)
            .ok_or(DspError::SessionNotFound(session_id))?;
        if entry.analysis.acoustics_computed {
            return Ok(entry.analysis.to_summary(session_id));
        }
        Arc::clone(&entry.analysis)
    };

    let (pitch_track, f0_floor, f0_ceil, formant_track, intensity_track) =
        compute_acoustics_tracks(&analysis, &AcousticConfig::default())?;

    let summary = AudioAnalysisSummary {
        session_id,
        sample_rate: analysis.sample_rate,
        sample_count: analysis.raw.len(),
        duration: analysis.raw.len() as f64 / analysis.sample_rate as f64,
        offset: analysis.offset,
        peak_amplitude: analysis.peak_amplitude,
        spec_max_db: analysis.spec_max_db,
        f0_floor,
        f0_ceil,
        pitch_track: pitch_track.clone(),
        formant_track: formant_track.clone(),
        intensity_track: intensity_track.clone(),
    };

    // Drop our local Arc clone first so `Arc::make_mut` updates in-place when uncontended;
    // even if a concurrent reader holds a reference, immutable PCM/window buffers are Arc-shared
    // so cloning `AudioAnalysis` only bumps refcounts with zero PCM heap allocation.
    drop(analysis);

    if let Ok(mut guard) = session_store().lock() {
        if let Some(entry) = guard.sessions.get_mut(&session_id) {
            if !entry.analysis.acoustics_computed {
                let updated = Arc::make_mut(&mut entry.analysis);
                updated.pitch_track = pitch_track;
                updated.f0_floor = f0_floor;
                updated.f0_ceil = f0_ceil;
                updated.formant_track = formant_track;
                updated.intensity_track = intensity_track;
                updated.acoustics_computed = true;
            }
        }
    }

    Ok(summary)
}

/// Compute F0 pitch, LPC formants (F1-F3), and intensity tracks on demand for a lazy session,
/// returning a packed little-endian binary summary directly without cloning track vectors.
pub fn compute_session_acoustics_packed(session_id: u32) -> Result<Vec<u8>, DspError> {
    let analysis = {
        let guard = session_store()
            .lock()
            .map_err(|_| DspError::InvalidAudio("Audio session lock poisoned".into()))?;
        let entry = guard
            .sessions
            .get(&session_id)
            .ok_or(DspError::SessionNotFound(session_id))?;
        if entry.analysis.acoustics_computed {
            return entry.analysis.pack_summary_le(session_id);
        }
        Arc::clone(&entry.analysis)
    };

    let (pitch_track, f0_floor, f0_ceil, formant_track, intensity_track) =
        compute_acoustics_tracks(&analysis, &AcousticConfig::default())?;

    let packed = pack_audio_analysis_tracks_le(
        session_id,
        analysis.sample_rate,
        analysis.raw.len(),
        analysis.raw.len() as f64 / analysis.sample_rate as f64,
        analysis.offset,
        analysis.peak_amplitude,
        analysis.spec_max_db,
        f0_floor,
        f0_ceil,
        &pitch_track,
        &formant_track,
        &intensity_track,
    )?;

    drop(analysis);

    if let Ok(mut guard) = session_store().lock() {
        if let Some(entry) = guard.sessions.get_mut(&session_id) {
            if !entry.analysis.acoustics_computed {
                let updated = Arc::make_mut(&mut entry.analysis);
                updated.pitch_track = pitch_track;
                updated.f0_floor = f0_floor;
                updated.f0_ceil = f0_ceil;
                updated.formant_track = formant_track;
                updated.intensity_track = intensity_track;
                updated.acoustics_computed = true;
            }
        }
    }

    Ok(packed)
}

/// Lightweight metadata summary of an active session without passing PCM over IPC.
pub fn session_summarize(session_id: u32) -> Result<AudioSummary, DspError> {
    with_session(session_id, |analysis| AudioSummary {
        sample_rate: analysis.sample_rate,
        sample_count: analysis.raw.len(),
        duration: analysis.raw.len() as f64 / analysis.sample_rate as f64,
        peak_amplitude: analysis.peak_amplitude,
    })
}

/// Borrow the raw mono PCM slice, sample rate, and time offset of an active session with zero copying.
pub fn session_with_pcm<R, F>(session_id: u32, f: F) -> Result<R, DspError>
where
    F: FnOnce(&[f32], u32, f64) -> R,
{
    with_session(session_id, |analysis| {
        f(&analysis.raw, analysis.sample_rate, analysis.offset)
    })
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
fn session_get_or_compute_spec_matrix(
    session_id: u32,
    segs: &[LinearSeg],
    band_origin_x: f64,
    band_content_w: f64,
    spec_h: f64,
    max_freq: f64,
    scale: f64,
    dyn_range: f64,
) -> Result<Option<Arc<CachedSpecMatrix>>, DspError> {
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
        return Ok(None);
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
    Ok(Some(matrix))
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
    let Some(matrix) = session_get_or_compute_spec_matrix(
        session_id,
        segs,
        band_origin_x,
        band_content_w,
        spec_h,
        max_freq,
        scale,
        dyn_range,
    )?
    else {
        return Ok(SpectrogramRgbaOutput {
            width: 0,
            height: 0,
            rgba: Vec::new(),
        });
    };

    let rgba = colorize_spectrogram_rgba(matrix.width, matrix.height, &matrix.values, palette_key);
    Ok(SpectrogramRgbaOutput {
        width: matrix.width,
        height: matrix.height,
        rgba,
    })
}

/// Render a session spectrogram directly into `[u32 BE width][u32 BE height][RGBA...]` in a single allocation.
#[allow(clippy::too_many_arguments)]
pub fn session_render_spectrogram_rgba_packed(
    session_id: u32,
    segs: &[LinearSeg],
    band_origin_x: f64,
    band_content_w: f64,
    spec_h: f64,
    max_freq: f64,
    scale: f64,
    dyn_range: f64,
    palette_key: &str,
) -> Result<Vec<u8>, DspError> {
    let Some(matrix) = session_get_or_compute_spec_matrix(
        session_id,
        segs,
        band_origin_x,
        band_content_w,
        spec_h,
        max_freq,
        scale,
        dyn_range,
    )?
    else {
        return Ok(vec![0u8; 8]);
    };

    Ok(colorize_spectrogram_rgba_packed(
        matrix.width,
        matrix.height,
        &matrix.values,
        palette_key,
    ))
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

/// Align split boundaries directly against an active audio session's PCM buffer (zero PCM copy).
#[allow(clippy::too_many_arguments)]
pub fn session_align_split_boundaries(
    session_id: u32,
    xmin: f64,
    xmax: f64,
    granularity: SplitGranularity,
    duration_weights: &[f64],
    acoustic_classes: &[AcousticClass],
    f0_frames: Option<&[F0Frame]>,
    use_nn: bool,
    pause_after_indices: &[usize],
    pinned_cuts: &[PinnedCut],
) -> Result<AcousticSplitOutput, String> {
    session_with_pcm(session_id, |samples, sample_rate, offset| {
        let input = AcousticSplitInput {
            samples,
            sample_rate,
            samples_origin_sec: offset,
            xmin,
            xmax,
            granularity,
            duration_weights,
            acoustic_classes,
            f0_frames,
            pause_after_indices,
            pinned_cuts,
        };
        if use_nn {
            tg_core::nn::try_align_split_boundaries_active(&input)
        } else {
            Ok(tg_core::align_split_boundaries(&input))
        }
    })
    .map_err(|e| e.to_string())?
}

/// Detect speech segments using active TGrid-VAD directly on a session's PCM buffer (zero PCM copy).
pub fn session_detect_speech_segments_nn(
    session_id: u32,
    params: &VadParams,
) -> Result<Vec<VadSegment>, String> {
    session_with_pcm(session_id, |samples, sample_rate, _offset| {
        tg_core::nn::try_detect_speech_segments_active(samples, sample_rate, params)
    })
    .map_err(|e| e.to_string())?
}

/// Extract acoustic snap peaks directly on a session's PCM buffer (zero PCM copy).
pub fn session_extract_acoustic_snap_peaks(
    session_id: u32,
    xmin: f64,
    xmax: f64,
) -> Result<Vec<AcousticSnapPeak>, String> {
    session_with_pcm(session_id, |samples, sample_rate, offset| {
        tg_core::nn::try_extract_acoustic_snap_peaks(samples, sample_rate, offset, xmin, xmax)
    })
    .map_err(|e| e.to_string())?
}

/// Snap a boundary timestamp to the nearest acoustic edge directly on a session's PCM buffer (zero PCM copy).
pub fn session_snap_acoustic_boundary(
    session_id: u32,
    target_time_sec: f64,
    window_sec: f64,
) -> Result<AcousticSnapResult, String> {
    session_with_pcm(session_id, |samples, sample_rate, offset| {
        tg_core::nn::try_snap_boundary_to_acoustic_edge(
            samples,
            sample_rate,
            offset,
            target_time_sec,
            window_sec,
        )
    })
    .map_err(|e| e.to_string())?
}
