use serde::Deserialize;
use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::Path;
use std::time::Instant;
use tg_core::acoustic_split::{
    align_split_boundaries, AcousticClass, AcousticSplitInput, AcousticSplitOutput,
    SplitGranularity,
};
use tg_core::model::TierKind;
use tg_core::nn::{
    align_split_boundaries_hybrid, align_split_boundaries_seg_v2, align_split_boundaries_seg_v3,
    extract_features_v3, prescan_global_energy_profile, GlobalEnergyProfile, MicroSegNet,
    SegNetV2, SegNetV3,
};
use tg_core::parse_textgrid_bytes;

fn read_wav_mono(path: &Path) -> Result<(Vec<f32>, u32), String> {
    let bytes = fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(format!("not a valid WAV: {}", path.display()));
    }
    let mut off = 12usize;
    let mut audio_fmt = 0u16;
    let mut channels = 0u16;
    let mut sample_rate = 0u32;
    let mut bits_per_sample = 0u16;
    let mut data_slice: Option<&[u8]> = None;

    while off + 8 <= bytes.len() {
        let id = &bytes[off..off + 4];
        let size = u32::from_le_bytes([
            bytes[off + 4],
            bytes[off + 5],
            bytes[off + 6],
            bytes[off + 7],
        ]) as usize;
        off += 8;
        if off + size > bytes.len() {
            break;
        }
        if id == b"fmt " && size >= 16 {
            audio_fmt = u16::from_le_bytes([bytes[off], bytes[off + 1]]);
            channels = u16::from_le_bytes([bytes[off + 2], bytes[off + 3]]);
            sample_rate = u32::from_le_bytes([
                bytes[off + 4],
                bytes[off + 5],
                bytes[off + 6],
                bytes[off + 7],
            ]);
            bits_per_sample = u16::from_le_bytes([bytes[off + 14], bytes[off + 15]]);
        } else if id == b"data" {
            data_slice = Some(&bytes[off..off + size]);
        }
        off += size + (size & 1);
    }

    let data = data_slice.ok_or_else(|| "missing data chunk".to_string())?;
    let ch = channels.max(1) as usize;
    let samples = match (audio_fmt, bits_per_sample) {
        (1, 16) => {
            let n_frames = data.len() / (2 * ch);
            let mut out = Vec::with_capacity(n_frames);
            for f in 0..n_frames {
                let mut acc = 0.0f32;
                for c in 0..ch {
                    let p = (f * ch + c) * 2;
                    acc += (i16::from_le_bytes([data[p], data[p + 1]]) as f32) / 32768.0;
                }
                out.push(acc / (ch as f32));
            }
            out
        }
        (3, 32) => {
            let n_frames = data.len() / (4 * ch);
            let mut out = Vec::with_capacity(n_frames);
            for f in 0..n_frames {
                let mut acc = 0.0f32;
                for c in 0..ch {
                    let p = (f * ch + c) * 4;
                    acc += f32::from_le_bytes([data[p], data[p + 1], data[p + 2], data[p + 3]]);
                }
                out.push(acc / (ch as f32));
            }
            out
        }
        _ => return Err(format!("unsupported WAV fmt={audio_fmt} bits={bits_per_sample}")),
    };
    Ok((samples, sample_rate))
}

/// Parse L2-ARCTIC comma-triplet labels (`"CPL,PPL,err_type"`, e.g. `"Z,S,s"` -> spoken `"S"`,
/// `"T,sil,d"` -> `"sil"`, `"sil,AH,a"` -> `"AH"`), strip stress/distortion markers, and classify
/// ARPAbet (both UPPERCASE L2-ARCTIC and lowercase TIMIT, including `"JH"` -> `VoicedObs`) and IPA.
fn extract_spoken_phone_token(label: &str) -> String {
    let trimmed = label.trim();
    let spoken = if trimmed.contains(',') {
        let mut parts = trimmed.split(',').map(|p| p.trim());
        let first = parts.next().unwrap_or("");
        let second = parts.next().unwrap_or(first);
        second
    } else {
        trimmed
    };
    spoken
        .trim_end_matches(|c: char| c == '*' || c.is_ascii_digit())
        .trim()
        .to_string()
}

fn infer_acoustic_class(label: &str, granularity: SplitGranularity) -> (AcousticClass, f64) {
    if matches!(granularity, SplitGranularity::Syllable | SplitGranularity::Word) {
        return (AcousticClass::Syllable, 1.0);
    }
    let tok = extract_spoken_phone_token(label);
    if tok.is_empty() {
        return (AcousticClass::Other, 1.0);
    }

    let low = tok.to_lowercase();
    // Silence / non-speech / unknown tokens
    if matches!(
        low.as_str(),
        "sil" | "sp" | "spn" | "pau" | "epi" | "h#" | "nsn" | "err" | "unk" | "<unk>" | "[spn]"
    ) {
        return (AcousticClass::Other, 1.0);
    }

    // Multi-char ARPAbet / TIMIT phones (must run BEFORE single-char IPA fallback so "JH" -> VoicedObs!)
    match low.as_str() {
        // Voiced affricates / fricatives / stop closures
        "jh" | "zh" | "dh" | "bcl" | "dcl" | "gcl" | "hv" => {
            return (AcousticClass::VoicedObs, 0.85);
        }
        // Voiceless affricates / fricatives / stop closures
        "ch" | "sh" | "th" | "hh" | "pcl" | "tcl" | "kcl" => {
            return (AcousticClass::VoicelessObs, 0.85);
        }
        // Nasals / syllabic sonorants / alveolar flap
        "ng" | "nx" | "em" | "en" | "el" | "eng" | "dx" => {
            return (AcousticClass::NasalLiquid, 0.90);
        }
        // ARPAbet / TIMIT vowels
        "aa" | "ae" | "ah" | "ao" | "aw" | "ay" | "eh" | "er" | "ey" | "ih" | "iy" | "ow"
        | "oy" | "uh" | "uw" | "ax" | "axr" | "ax-h" | "ix" | "ux" => {
            return (AcousticClass::Vowel, 1.25);
        }
        _ => {}
    }

    let first = low.chars().next().unwrap_or(' ');
    if matches!(
        first,
        'p' | 't' | 'k' | 'q' | 'ʔ' | 'f' | 's' | 'ʃ' | 'ʂ' | 'ɕ' | 'x' | 'χ' | 'h' | 'θ' | 'ç'
            | 'ɬ' | 'c' | 'ʦ' | 'ʧ' | 'ʨ' | 'ʜ' | 'ʡ' | 'ǀ' | 'ǃ' | 'ǁ'
    ) {
        return (AcousticClass::VoicelessObs, 0.85);
    }
    if matches!(
        first,
        'b' | 'd' | 'g' | 'ɡ' | 'v' | 'z' | 'ʒ' | 'ʐ' | 'ʑ' | 'ð' | 'ɣ' | 'ʁ' | 'ɦ' | 'ɖ' | 'ɟ'
            | 'ʣ' | 'ʤ' | 'ʥ' | 'ȡ' | 'ʢ'
    ) {
        return (AcousticClass::VoicedObs, 0.85);
    }
    if matches!(
        first,
        'm' | 'n' | 'ŋ' | 'ɲ' | 'ɳ' | 'ȵ' | 'l' | 'ɭ' | 'ȴ' | 'r' | 'ɹ' | 'ɻ' | 'ɾ' | 'ɺ' | 'ⱱ'
            | 'ʙ' | 'j' | 'w' | 'ɥ' | 'ʋ' | 'y'
    ) {
        return (AcousticClass::NasalLiquid, 0.90);
    }
    (AcousticClass::Vowel, 1.25)
}

// =========================================================================
// Constrained K-Cut Metrics (Fixes `.zip()` Missing-Cut Silent Ignore)
// =========================================================================

#[derive(Default)]
struct SplitMetrics {
    name: String,
    n_cases: usize,
    n_cuts: usize,
    missing_cuts: usize,
    extra_cuts: usize,
    fallbacks: usize,
    errors_ms: Vec<f64>,
    total_time_ms: f64,
}

impl SplitMetrics {
    fn record(&mut self, out: &AcousticSplitOutput, gt_cuts: &[f64], span_sec: f64, ms: f64) {
        self.n_cases += 1;
        self.total_time_ms += ms;
        if out.fallback_to_equal {
            self.fallbacks += 1;
        }
        let n_pred = out.cuts.len();
        let n_gt = gt_cuts.len();
        let matched = n_pred.min(n_gt);
        for i in 0..matched {
            self.n_cuts += 1;
            self.errors_ms.push((out.cuts[i] - gt_cuts[i]).abs() * 1000.0);
        }
        if n_pred < n_gt {
            // Never silently ignore missing cuts: penalize each missing cut with the slice span (>= 100 ms).
            let penalty_ms = (span_sec * 1000.0).max(100.0);
            let miss = n_gt - n_pred;
            self.missing_cuts += miss;
            for _ in 0..miss {
                self.n_cuts += 1;
                self.errors_ms.push(penalty_ms);
            }
        } else if n_pred > n_gt {
            self.extra_cuts += n_pred - n_gt;
        }
    }

    fn summary_json(&self) -> String {
        let n = self.errors_ms.len();
        if n == 0 {
            return format!(
                "{{\"name\":\"{}\",\"cases\":{},\"cuts\":0,\"missing_cuts\":{},\"extra_cuts\":{}}}",
                self.name, self.n_cases, self.missing_cuts, self.extra_cuts
            );
        }
        let mae = self.errors_ms.iter().sum::<f64>() / (n as f64);
        let mut sorted = self.errors_ms.clone();
        sorted.sort_by(|a, b| a.total_cmp(b));
        let p50 = sorted[n / 2];
        let p90 = sorted[((n - 1) as f64 * 0.90).round() as usize];
        let hit10 =
            100.0 * (self.errors_ms.iter().filter(|&&e| e <= 10.0).count() as f64) / (n as f64);
        let hit20 =
            100.0 * (self.errors_ms.iter().filter(|&&e| e <= 20.0).count() as f64) / (n as f64);
        let hit25 =
            100.0 * (self.errors_ms.iter().filter(|&&e| e <= 25.0).count() as f64) / (n as f64);
        let gt40 =
            100.0 * (self.errors_ms.iter().filter(|&&e| e > 40.0).count() as f64) / (n as f64);
        let gt50 =
            100.0 * (self.errors_ms.iter().filter(|&&e| e > 50.0).count() as f64) / (n as f64);
        let fb_rate = 100.0 * (self.fallbacks as f64) / (self.n_cases.max(1) as f64);
        let avg_ms = self.total_time_ms / (self.n_cases.max(1) as f64);
        format!(
            "{{\"name\":\"{}\",\"cases\":{},\"cuts\":{},\"missing_cuts\":{},\"extra_cuts\":{},\"mae_ms\":{:.2},\"p50_ms\":{:.2},\"p90_ms\":{:.2},\"hit10_pct\":{:.2},\"hit20_pct\":{:.2},\"hit25_pct\":{:.2},\"err_gt40_pct\":{:.2},\"err_gt50_pct\":{:.2},\"fallback_pct\":{:.2},\"avg_latency_ms\":{:.3}}}",
            self.name,
            self.n_cases,
            n,
            self.missing_cuts,
            self.extra_cuts,
            mae,
            p50,
            p90,
            hit10,
            hit20,
            hit25,
            gt40,
            gt50,
            fb_rate,
            avg_ms
        )
    }
}

// =========================================================================
// Unconstrained Boundary Detection Evaluator (Event-F1@10/20ms, P/R, R-value, OS%, MAE)
// =========================================================================

#[derive(Default)]
struct UnconstrainedMetrics {
    name: String,
    n_cases: usize,
    total_gt: usize,
    total_pred: usize,
    tp_10ms: usize,
    tp_20ms: usize,
    err_10ms: Vec<f64>,
    err_20ms: Vec<f64>,
}

/// Minimum-error greedy 1-to-1 matching between predicted and GT boundary times within `tol_sec`.
fn match_boundaries_1to1(pred: &[f64], gt: &[f64], tol_sec: f64) -> (usize, Vec<f64>) {
    if pred.is_empty() || gt.is_empty() {
        return (0, Vec::new());
    }
    let mut pairs: Vec<(f64, usize, usize)> = Vec::new();
    for (i, &p) in pred.iter().enumerate() {
        for (j, &g) in gt.iter().enumerate() {
            let d = (p - g).abs();
            if d <= tol_sec {
                pairs.push((d, i, j));
            }
        }
    }
    pairs.sort_by(|a, b| a.0.total_cmp(&b.0));

    let mut used_p = vec![false; pred.len()];
    let mut used_g = vec![false; gt.len()];
    let mut errs_ms = Vec::new();
    for (d, i, j) in pairs {
        if !used_p[i] && !used_g[j] {
            used_p[i] = true;
            used_g[j] = true;
            errs_ms.push(d * 1000.0);
        }
    }
    (errs_ms.len(), errs_ms)
}

impl UnconstrainedMetrics {
    fn record(&mut self, pred: &[f64], gt: &[f64]) {
        self.n_cases += 1;
        self.total_pred += pred.len();
        self.total_gt += gt.len();

        let (tp10, e10) = match_boundaries_1to1(pred, gt, 0.010);
        self.tp_10ms += tp10;
        self.err_10ms.extend(e10);

        let (tp20, e20) = match_boundaries_1to1(pred, gt, 0.020);
        self.tp_20ms += tp20;
        self.err_20ms.extend(e20);
    }

    fn summary_json(&self) -> String {
        let calc = |tp: usize, pred: usize, gt: usize| -> (f64, f64, f64, f64, f64) {
            let p = if pred > 0 {
                (tp as f64) / (pred as f64)
            } else {
                0.0
            };
            let r = if gt > 0 {
                (tp as f64) / (gt as f64)
            } else {
                0.0
            };
            let f1 = if p + r > 0.0 {
                2.0 * p * r / (p + r)
            } else {
                0.0
            };
            let os = if gt > 0 {
                (pred as f64) / (gt as f64) - 1.0
            } else {
                0.0
            };
            // Standard Räsänen et al. (2009) R-value
            let r1 = ((1.0 - r).powi(2) + os.powi(2)).sqrt();
            let r2 = (-os + r - 1.0) / std::f64::consts::SQRT_2;
            let r_val = 1.0 - (r1.abs() + r2.abs()) * 0.5;
            (p * 100.0, r * 100.0, f1 * 100.0, r_val * 100.0, os * 100.0)
        };

        let (p10, r10, f10, _rv10, _) = calc(self.tp_10ms, self.total_pred, self.total_gt);
        let (p20, r20, f20, rv20, os_pct) = calc(self.tp_20ms, self.total_pred, self.total_gt);
        let mae10 = if self.err_10ms.is_empty() {
            0.0
        } else {
            self.err_10ms.iter().sum::<f64>() / (self.err_10ms.len() as f64)
        };
        let mae20 = if self.err_20ms.is_empty() {
            0.0
        } else {
            self.err_20ms.iter().sum::<f64>() / (self.err_20ms.len() as f64)
        };
        format!(
            "{{\"name\":\"{}\",\"cases\":{},\"gt\":{},\"pred\":{},\"event_f1_10ms_pct\":{:.2},\"event_f1_20ms_pct\":{:.2},\"precision_10ms_pct\":{:.2},\"recall_10ms_pct\":{:.2},\"precision_20ms_pct\":{:.2},\"recall_20ms_pct\":{:.2},\"r_value_20ms_pct\":{:.2},\"os_pct\":{:.2},\"mae_10ms_ms\":{:.2},\"mae_20ms_ms\":{:.2}}}",
            self.name,
            self.n_cases,
            self.total_gt,
            self.total_pred,
            f10,
            f20,
            p10,
            r10,
            p20,
            r20,
            rv20,
            os_pct,
            mae10,
            mae20
        )
    }
}

/// Unconstrained local-maximum peak picker with optional sub-frame `dt_ms` (v3) or
/// 3-point parabolic refinement (v1/v2) + greedy descending-height NMS.
#[allow(clippy::too_many_arguments)]
fn pick_unconstrained_peaks(
    curve: &[f32],
    dt_ms: Option<&[f32]>,
    origin_sec: f64,
    step_sec: f64,
    offset_sec: f64,
    xmin: f64,
    xmax: f64,
    threshold: f32,
    min_sep_sec: f64,
) -> Vec<f64> {
    let n = curve.len();
    if n == 0 {
        return Vec::new();
    }
    let lo_bound = xmin + 0.005;
    let hi_bound = xmax - 0.005;
    if hi_bound <= lo_bound {
        return Vec::new();
    }

    let mut cands: Vec<(f32, f64)> = Vec::new();
    let mut i = 0usize;
    while i < n {
        let v = curve[i];
        if !v.is_finite() || v < threshold {
            i += 1;
            continue;
        }
        // Handle flat plateaus by taking the plateau center if both edges are lower.
        let left_ok = i == 0 || v > curve[i - 1];
        let mut end = i;
        while end + 1 < n && curve[end + 1] == v {
            end += 1;
        }
        let right_ok = end + 1 == n || v > curve[end + 1];
        if left_ok && right_ok {
            let center_idx = (i + end) / 2;
            let t = if let Some(dts) = dt_ms {
                let d_sec = (dts[center_idx] as f64) * 0.001;
                origin_sec + (center_idx as f64) * step_sec + offset_sec + d_sec
            } else if i == end && center_idx > 0 && center_idx + 1 < n {
                let y0 = curve[center_idx - 1] as f64;
                let y1 = v as f64;
                let y2 = curve[center_idx + 1] as f64;
                let denom = y0 - 2.0 * y1 + y2;
                let delta = if denom.abs() > 1e-9 {
                    (0.5 * (y0 - y2) / denom).clamp(-0.5, 0.5)
                } else {
                    0.0
                };
                origin_sec + (center_idx as f64 + delta) * step_sec + offset_sec
            } else {
                origin_sec + (0.5 * ((i + end) as f64)) * step_sec + offset_sec
            };
            if t > lo_bound && t < hi_bound {
                cands.push((v, t));
            }
        }
        i = end + 1;
    }

    cands.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut kept: Vec<f64> = Vec::new();
    for (_, t) in cands {
        if kept.iter().all(|&kt| (t - kt).abs() >= min_sep_sec) {
            kept.push(t);
        }
    }
    kept.sort_by(|a, b| a.total_cmp(b));
    kept
}

fn slice_with_context<'a>(
    samples: &'a [f32],
    sr: u32,
    xmin: f64,
    xmax: f64,
    pad_sec: f64,
) -> (&'a [f32], f64) {
    let s0 = (((xmin - pad_sec).max(0.0) * (sr as f64)).floor() as usize).min(samples.len());
    let s1 = (((xmax + pad_sec) * (sr as f64)).ceil() as usize).min(samples.len());
    let s1 = s1.max(s0);
    (&samples[s0..s1], (s0 as f64) / (sr as f64))
}

#[derive(Deserialize)]
struct ManifestTask {
    group: String,
    wav: String,
    granularity: String,
    xmin: f64,
    xmax: f64,
    gt_cuts: Vec<f64>,
    #[serde(default)]
    labels: Vec<String>,
    #[serde(default)]
    label_source: String,
}

struct CachedWav {
    samples: Vec<f32>,
    sr: u32,
    profile: GlobalEnergyProfile,
}

fn eval_blind_manifest(
    manifest_path: &Path,
    m1: &MicroSegNet,
    m2: &SegNetV2,
    m3: Option<&SegNetV3>,
    peak_threshold: f32,
) {
    let base_dir = manifest_path.parent().unwrap_or_else(|| Path::new("."));
    let text = fs::read_to_string(manifest_path).expect("read blind_manifest.jsonl");
    let mut wav_cache: HashMap<String, CachedWav> = HashMap::new();
    let mut buckets: HashMap<String, SplitMetrics> = HashMap::new();
    let mut unc_buckets: HashMap<String, UnconstrainedMetrics> = HashMap::new();

    let mut rec = |key: &str, out: &AcousticSplitOutput, gt: &[f64], span_sec: f64, ms: f64| {
        buckets
            .entry(key.to_string())
            .or_insert_with(|| SplitMetrics {
                name: key.to_string(),
                ..Default::default()
            })
            .record(out, gt, span_sec, ms);
    };
    let mut rec_unc = |key: &str, pred: &[f64], gt: &[f64]| {
        unc_buckets
            .entry(key.to_string())
            .or_insert_with(|| UnconstrainedMetrics {
                name: key.to_string(),
                ..Default::default()
            })
            .record(pred, gt);
    };

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(task) = serde_json::from_str::<ManifestTask>(trimmed) else {
            continue;
        };
        let is_unconstrained_only = matches!(
            task.granularity.as_str(),
            "unconstrained_phone" | "unconstrained_syllable"
        );
        if !is_unconstrained_only
            && (task.labels.len() < 2 || task.gt_cuts.len() + 1 != task.labels.len())
        {
            continue;
        }
        if task.gt_cuts.is_empty() {
            continue;
        }
        let wav_path = if Path::new(&task.wav).is_absolute() {
            Path::new(&task.wav).to_path_buf()
        } else {
            base_dir.join(&task.wav)
        };
        let key_w = wav_path.to_string_lossy().into_owned();
        if !wav_cache.contains_key(&key_w) {
            if let Ok((samples, sr)) = read_wav_mono(&wav_path) {
                let profile = prescan_global_energy_profile(&samples, sr);
                wav_cache.insert(
                    key_w.clone(),
                    CachedWav {
                        samples,
                        sr,
                        profile,
                    },
                );
            } else {
                continue;
            }
        }
        let cached = &wav_cache[&key_w];
        let gran = match task.granularity.as_str() {
            "phone" | "unconstrained_phone" => SplitGranularity::Phone,
            "onset_rime" => SplitGranularity::OnsetRime,
            "word" => SplitGranularity::Word,
            _ => SplitGranularity::Syllable,
        };
        let is_phone = matches!(gran, SplitGranularity::Phone | SplitGranularity::OnsetRime);
        let sub_tag = if is_unconstrained_only {
            task.granularity.as_str()
        } else if is_phone {
            "phone"
        } else {
            "syl"
        };
        let is_manual_gold = task.label_source.eq_ignore_ascii_case("manual");
        let nms_sep = if is_phone { 0.020 } else { 0.060 };
        let span_sec = (task.xmax - task.xmin).max(0.01);

        if !is_unconstrained_only {
            let mut weights = Vec::with_capacity(task.labels.len());
            let mut classes = Vec::with_capacity(task.labels.len());
            for lbl in &task.labels {
                let (cls, w) = infer_acoustic_class(lbl, gran);
                classes.push(cls);
                weights.push(w);
            }

            let k_segs = task.labels.len();
            let eq_cuts: Vec<f64> = (1..k_segs)
                .map(|i| task.xmin + (i as f64 / k_segs as f64) * (task.xmax - task.xmin))
                .collect();
            let eq_out = AcousticSplitOutput {
                cuts: eq_cuts,
                confidence: 0.0,
                fallback_to_equal: false,
                speech_span: (task.xmin, task.xmax),
                cut_confidences: Vec::new(),
                candidate_peaks: Vec::new(),
            };

            let inp = AcousticSplitInput {
                samples: &cached.samples,
                sample_rate: cached.sr,
                samples_origin_sec: 0.0,
                xmin: task.xmin,
                xmax: task.xmax,
                granularity: gran,
                duration_weights: &weights,
                acoustic_classes: &classes,
                f0_frames: None,
                pause_after_indices: &[],
                pinned_cuts: &[],
            };

            let t0 = Instant::now();
            let r_out = align_split_boundaries(&inp);
            let r_ms = t0.elapsed().as_secs_f64() * 1000.0;

            let t1 = Instant::now();
            let o1 = align_split_boundaries_hybrid(&inp, m1);
            let ms1 = t1.elapsed().as_secs_f64() * 1000.0;

            let t2 = Instant::now();
            let o2 = align_split_boundaries_seg_v2(&inp, m2);
            let ms2 = t2.elapsed().as_secs_f64() * 1000.0;

            for (method, out, ms) in [
                ("equal", &eq_out, 0.0),
                ("dsp", &r_out, r_ms),
                ("acouseg1", &o1, ms1),
                ("seg2", &o2, ms2),
            ] {
                rec(
                    &format!("{method}__{}__{sub_tag}", task.group),
                    out,
                    &task.gt_cuts,
                    span_sec,
                    ms,
                );
                rec(
                    &format!("{method}__ALL_BLIND__{sub_tag}"),
                    out,
                    &task.gt_cuts,
                    span_sec,
                    ms,
                );
                if is_manual_gold {
                    rec(
                        &format!("{method}__MANUAL_GOLD__{sub_tag}"),
                        out,
                        &task.gt_cuts,
                        span_sec,
                        ms,
                    );
                }
            }

            if let Some(net3) = m3 {
                let t3 = Instant::now();
                let o3 = align_split_boundaries_seg_v3(&inp, net3);
                let ms3 = t3.elapsed().as_secs_f64() * 1000.0;
                rec(
                    &format!("seg3__{}__{sub_tag}", task.group),
                    &o3,
                    &task.gt_cuts,
                    span_sec,
                    ms3,
                );
                rec(
                    &format!("seg3__ALL_BLIND__{sub_tag}"),
                    &o3,
                    &task.gt_cuts,
                    span_sec,
                    ms3,
                );
                if is_manual_gold {
                    rec(
                        &format!("seg3__MANUAL_GOLD__{sub_tag}"),
                        &o3,
                        &task.gt_cuts,
                        span_sec,
                        ms3,
                    );
                }
            }
        }

        // Unconstrained boundary detection evaluation on context-padded slice
        let (ctx_slice, ctx_origin) =
            slice_with_context(&cached.samples, cached.sr, task.xmin, task.xmax, 0.5);

        let (_, post1) = m1.forward_pcm(ctx_slice, cached.sr);
        let pred1 = if is_phone {
            pick_unconstrained_peaks(
                &post1.phone_bnd_5ms,
                None,
                ctx_origin,
                0.005,
                0.0025,
                task.xmin,
                task.xmax,
                peak_threshold,
                nms_sep,
            )
        } else {
            pick_unconstrained_peaks(
                &post1.syl_bnd_10ms,
                None,
                ctx_origin,
                0.010,
                0.005,
                task.xmin,
                task.xmax,
                peak_threshold,
                nms_sep,
            )
        };
        rec_unc(&format!("acouseg1__{}__{sub_tag}", task.group), &pred1, &task.gt_cuts);
        rec_unc(&format!("acouseg1__ALL_BLIND__{sub_tag}"), &pred1, &task.gt_cuts);
        if is_manual_gold {
            rec_unc(&format!("acouseg1__MANUAL_GOLD__{sub_tag}"), &pred1, &task.gt_cuts);
        }

        let (_, post2) = m2.forward_pcm(ctx_slice, cached.sr, Some(cached.profile));
        let pred2 = if is_phone {
            pick_unconstrained_peaks(
                &post2.phone_bnd_5ms,
                None,
                ctx_origin,
                0.005,
                0.0025,
                task.xmin,
                task.xmax,
                peak_threshold,
                nms_sep,
            )
        } else {
            pick_unconstrained_peaks(
                &post2.syl_bnd_10ms,
                None,
                ctx_origin,
                0.010,
                0.005,
                task.xmin,
                task.xmax,
                peak_threshold,
                nms_sep,
            )
        };
        rec_unc(&format!("seg2__{}__{sub_tag}", task.group), &pred2, &task.gt_cuts);
        rec_unc(&format!("seg2__ALL_BLIND__{sub_tag}"), &pred2, &task.gt_cuts);
        if is_manual_gold {
            rec_unc(&format!("seg2__MANUAL_GOLD__{sub_tag}"), &pred2, &task.gt_cuts);
        }

        if let Some(net3) = m3 {
            let feats3 = extract_features_v3(ctx_slice, cached.sr, Some(cached.profile));
            let out3 = net3.forward(&feats3.data, feats3.num_frames);
            let pred3 = if is_phone {
                pick_unconstrained_peaks(
                    &out3.phone_bnd_5ms,
                    Some(&out3.phone_dt_5ms),
                    ctx_origin,
                    0.005,
                    0.0025,
                    task.xmin,
                    task.xmax,
                    peak_threshold,
                    nms_sep,
                )
            } else {
                pick_unconstrained_peaks(
                    &out3.syl_bnd_10ms,
                    Some(&out3.syl_dt_10ms),
                    ctx_origin,
                    0.010,
                    0.005,
                    task.xmin,
                    task.xmax,
                    peak_threshold,
                    nms_sep,
                )
            };
            rec_unc(&format!("seg3__{}__{sub_tag}", task.group), &pred3, &task.gt_cuts);
            rec_unc(&format!("seg3__ALL_BLIND__{sub_tag}"), &pred3, &task.gt_cuts);
            if is_manual_gold {
                rec_unc(&format!("seg3__MANUAL_GOLD__{sub_tag}"), &pred3, &task.gt_cuts);
            }
        }
    }

    let mut keys: Vec<String> = buckets.keys().cloned().collect();
    keys.sort();
    println!("=== CONSTRAINED K-CUT BLIND BENCHMARK (Equal vs DSP vs AcouSeg 1.0 vs Seg 2.0/3.0) ===");
    for k in keys {
        println!("{}", buckets[&k].summary_json());
    }

    let mut ukeys: Vec<String> = unc_buckets.keys().cloned().collect();
    ukeys.sort();
    println!("=== UNCONSTRAINED BOUNDARY DETECTION BENCHMARK (Event-F1@10/20ms, P/R, R-value, OS%, MAE) ===");
    for k in ukeys {
        println!("{}", unc_buckets[&k].summary_json());
    }
}

fn eval_local_samples_smoke_and_latency(
    repo_root: &Path,
    m1: &MicroSegNet,
    m2: &SegNetV2,
    m3: Option<&SegNetV3>,
    peak_threshold: f32,
) {
    let pairs = [
        (
            "samples/tts_stress_tests/01_code_switch_fast_pause.wav",
            "samples/tts_stress_tests/01_code_switch_fast_pause.TextGrid",
            "word",
            "syllable_ipa",
            SplitGranularity::Syllable,
        ),
        (
            "samples/tts_stress_tests/02_fricatives_whisper_short.wav",
            "samples/tts_stress_tests/02_fricatives_whisper_short.TextGrid",
            "word",
            "phone_ipa",
            SplitGranularity::Phone,
        ),
        (
            "samples/tts_stress_tests/04_fieldwork_carrier_ipa.wav",
            "samples/tts_stress_tests/04_fieldwork_carrier_ipa.TextGrid",
            "word",
            "phone_ipa",
            SplitGranularity::Phone,
        ),
    ];

    let mut m_eq = SplitMetrics {
        name: "local_smoke_equal".into(),
        ..Default::default()
    };
    let mut m_dsp = SplitMetrics {
        name: "local_smoke_dsp".into(),
        ..Default::default()
    };
    let mut m_v1 = SplitMetrics {
        name: "local_smoke_acouseg1".into(),
        ..Default::default()
    };
    let mut m_v2 = SplitMetrics {
        name: "local_smoke_seg2".into(),
        ..Default::default()
    };
    let mut m_v3 = SplitMetrics {
        name: "local_smoke_seg3".into(),
        ..Default::default()
    };
    let mut u_v1 = UnconstrainedMetrics {
        name: "local_smoke_unc_acouseg1".into(),
        ..Default::default()
    };
    let mut u_v2 = UnconstrainedMetrics {
        name: "local_smoke_unc_seg2".into(),
        ..Default::default()
    };
    let mut u_v3 = UnconstrainedMetrics {
        name: "local_smoke_unc_seg3".into(),
        ..Default::default()
    };

    for (wav_rel, tg_rel, p_name, c_name, gran) in pairs {
        let Ok((samples, sr)) = read_wav_mono(&repo_root.join(wav_rel)) else {
            continue;
        };
        let Ok(tg_bytes) = fs::read(repo_root.join(tg_rel)) else {
            continue;
        };
        let Ok(tg) = parse_textgrid_bytes(&tg_bytes) else {
            continue;
        };
        let profile = prescan_global_energy_profile(&samples, sr);
        let find_t = |n: &str| {
            tg.tiers
                .iter()
                .find(|t| t.kind == TierKind::IntervalTier && t.name == n)
        };
        let (Some(pt), Some(ct)) = (find_t(p_name), find_t(c_name)) else {
            continue;
        };
        let is_phone = matches!(gran, SplitGranularity::Phone | SplitGranularity::OnsetRime);
        let nms_sep = if is_phone { 0.020 } else { 0.060 };

        for p_iv in &pt.intervals {
            if p_iv.text.trim().is_empty() || p_iv.xmax - p_iv.xmin < 0.045 {
                continue;
            }
            let children: Vec<_> = ct
                .intervals
                .iter()
                .filter(|c| {
                    !c.text.trim().is_empty()
                        && c.xmin >= p_iv.xmin - 0.006
                        && c.xmax <= p_iv.xmax + 0.006
                })
                .collect();
            if children.len() < 2 {
                continue;
            }
            let xmin = children.first().unwrap().xmin;
            let xmax = children.last().unwrap().xmax;
            if xmax - xmin < 0.045 || xmax - xmin > 24.0 {
                continue;
            }
            let span_sec = xmax - xmin;
            let gt_cuts: Vec<f64> = children[..children.len() - 1].iter().map(|c| c.xmax).collect();
            let (classes, weights): (Vec<_>, Vec<_>) = children
                .iter()
                .map(|c| infer_acoustic_class(&c.text, gran))
                .unzip();
            let inp = AcousticSplitInput {
                samples: &samples,
                sample_rate: sr,
                samples_origin_sec: 0.0,
                xmin,
                xmax,
                granularity: gran,
                duration_weights: &weights,
                acoustic_classes: &classes,
                f0_frames: None,
                pause_after_indices: &[],
                pinned_cuts: &[],
            };
            let k = children.len();
            let eq = AcousticSplitOutput {
                cuts: (1..k)
                    .map(|i| xmin + (i as f64 / k as f64) * (xmax - xmin))
                    .collect(),
                confidence: 0.0,
                fallback_to_equal: false,
                speech_span: (xmin, xmax),
                cut_confidences: Vec::new(),
                candidate_peaks: Vec::new(),
            };
            let t0 = Instant::now();
            let rd = align_split_boundaries(&inp);
            let md = t0.elapsed().as_secs_f64() * 1000.0;
            let t1 = Instant::now();
            let r1 = align_split_boundaries_hybrid(&inp, m1);
            let m1_ms = t1.elapsed().as_secs_f64() * 1000.0;
            let t2 = Instant::now();
            let r2 = align_split_boundaries_seg_v2(&inp, m2);
            let m2_ms = t2.elapsed().as_secs_f64() * 1000.0;

            m_eq.record(&eq, &gt_cuts, span_sec, 0.0);
            m_dsp.record(&rd, &gt_cuts, span_sec, md);
            m_v1.record(&r1, &gt_cuts, span_sec, m1_ms);
            m_v2.record(&r2, &gt_cuts, span_sec, m2_ms);

            let (ctx_slice, ctx_origin) = slice_with_context(&samples, sr, xmin, xmax, 0.5);
            let (_, post1) = m1.forward_pcm(ctx_slice, sr);
            let p1 = if is_phone {
                pick_unconstrained_peaks(
                    &post1.phone_bnd_5ms,
                    None,
                    ctx_origin,
                    0.005,
                    0.0025,
                    xmin,
                    xmax,
                    peak_threshold,
                    nms_sep,
                )
            } else {
                pick_unconstrained_peaks(
                    &post1.syl_bnd_10ms,
                    None,
                    ctx_origin,
                    0.010,
                    0.005,
                    xmin,
                    xmax,
                    peak_threshold,
                    nms_sep,
                )
            };
            u_v1.record(&p1, &gt_cuts);

            let (_, post2) = m2.forward_pcm(ctx_slice, sr, Some(profile));
            let p2 = if is_phone {
                pick_unconstrained_peaks(
                    &post2.phone_bnd_5ms,
                    None,
                    ctx_origin,
                    0.005,
                    0.0025,
                    xmin,
                    xmax,
                    peak_threshold,
                    nms_sep,
                )
            } else {
                pick_unconstrained_peaks(
                    &post2.syl_bnd_10ms,
                    None,
                    ctx_origin,
                    0.010,
                    0.005,
                    xmin,
                    xmax,
                    peak_threshold,
                    nms_sep,
                )
            };
            u_v2.record(&p2, &gt_cuts);

            if let Some(net3) = m3 {
                let t3 = Instant::now();
                let r3 = align_split_boundaries_seg_v3(&inp, net3);
                let m3_ms = t3.elapsed().as_secs_f64() * 1000.0;
                m_v3.record(&r3, &gt_cuts, span_sec, m3_ms);

                let f3 = extract_features_v3(ctx_slice, sr, Some(profile));
                let out3 = net3.forward(&f3.data, f3.num_frames);
                let p3 = if is_phone {
                    pick_unconstrained_peaks(
                        &out3.phone_bnd_5ms,
                        Some(&out3.phone_dt_5ms),
                        ctx_origin,
                        0.005,
                        0.0025,
                        xmin,
                        xmax,
                        peak_threshold,
                        nms_sep,
                    )
                } else {
                    pick_unconstrained_peaks(
                        &out3.syl_bnd_10ms,
                        Some(&out3.syl_dt_10ms),
                        ctx_origin,
                        0.010,
                        0.005,
                        xmin,
                        xmax,
                        peak_threshold,
                        nms_sep,
                    )
                };
                u_v3.record(&p3, &gt_cuts);
            }
        }
    }
    println!("=== LOCAL SAMPLES REGRESSION SMOKE (Constrained K-Cut, Secondary Reference Only) ===");
    for m in [&m_eq, &m_dsp, &m_v1, &m_v2] {
        println!("{}", m.summary_json());
    }
    if m3.is_some() {
        println!("{}", m_v3.summary_json());
    }
    println!("=== LOCAL SAMPLES REGRESSION SMOKE (Unconstrained Detection) ===");
    println!("{}", u_v1.summary_json());
    println!("{}", u_v2.summary_json());
    if m3.is_some() {
        println!("{}", u_v3.summary_json());
    }

    println!("=== LATENCY MICRO-BENCHMARK (Native Rust Release, 1.5s slice) ===");
    let pcm_1_5s: Vec<f32> = (0..(16_000 * 3 / 2))
        .map(|i| 0.15 * ((i as f32) * 0.08).sin())
        .collect();
    let _ = m1.forward_pcm(&pcm_1_5s, 16_000);
    let _ = m2.forward_pcm(&pcm_1_5s, 16_000, None);
    let t1 = Instant::now();
    for _ in 0..20 {
        let _ = m1.forward_pcm(&pcm_1_5s, 16_000);
    }
    let ms1 = t1.elapsed().as_secs_f64() * 1000.0 / 20.0;
    let t2 = Instant::now();
    for _ in 0..20 {
        let _ = m2.forward_pcm(&pcm_1_5s, 16_000, None);
    }
    let ms2 = t2.elapsed().as_secs_f64() * 1000.0 / 20.0;

    if let Some(net3) = m3 {
        let f_warm = extract_features_v3(&pcm_1_5s, 16_000, None);
        let _ = net3.forward(&f_warm.data, f_warm.num_frames);
        let t3 = Instant::now();
        for _ in 0..10 {
            let f3 = extract_features_v3(&pcm_1_5s, 16_000, None);
            let _ = net3.forward(&f3.data, f3.num_frames);
        }
        let ms3 = t3.elapsed().as_secs_f64() * 1000.0 / 10.0;
        println!(
            "{{\"acouseg1_1_5s_ms\":{:.3},\"seg2_1_5s_ms\":{:.3},\"seg3_1_5s_ms\":{:.3}}}",
            ms1, ms2, ms3
        );
    } else {
        println!(
            "{{\"acouseg1_1_5s_ms\":{:.3},\"seg2_1_5s_ms\":{:.3}}}",
            ms1, ms2
        );
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 4 {
        eprintln!(
            "Usage: seg_v2_bench <repo_root> <acouseg1.tgnn> <seg2.tgnn> [blind_manifest.jsonl] [--seg3 <seg3.tgnn>] [--threshold <f32>]"
        );
        std::process::exit(1);
    }
    let repo_root = Path::new(&args[1]);
    let b1 = fs::read(&args[2]).expect("read acouseg1.tgnn");
    let b2 = fs::read(&args[3]).expect("read seg2.tgnn");
    let m1 = MicroSegNet::from_bytes(&b1).expect("parse acouseg1");
    let m2 = SegNetV2::from_bytes(&b2).expect("parse seg2");

    let mut manifest_path: Option<String> = None;
    let mut seg3_path: Option<String> = None;
    let mut peak_threshold: f32 = 0.35;

    let mut idx = 4usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--seg3" => {
                idx += 1;
                seg3_path = args.get(idx).cloned();
            }
            "--manifest" => {
                idx += 1;
                manifest_path = args.get(idx).cloned();
            }
            "--threshold" => {
                idx += 1;
                if let Some(s) = args.get(idx) {
                    peak_threshold = s.parse::<f32>().unwrap_or(0.35).clamp(0.05, 0.95);
                }
            }
            positional if !positional.starts_with("--") && manifest_path.is_none() => {
                manifest_path = Some(positional.to_string());
            }
            other => {
                eprintln!("warning: ignoring unrecognized argument `{other}`");
            }
        }
        idx += 1;
    }

    let m3 = seg3_path.as_deref().map(|p| {
        let b3 = fs::read(p).unwrap_or_else(|e| panic!("read seg3.tgnn ({p}): {e}"));
        let net = SegNetV3::from_bytes(&b3).unwrap_or_else(|e| panic!("parse seg3.tgnn ({p}): {e}"));
        eprintln!(
            "Loaded TGrid-Seg 3.0 ({} B = {:.2} MiB, tag='{}')",
            b3.len(),
            b3.len() as f64 / (1024.0 * 1024.0),
            net.tag()
        );
        net
    });

    eprintln!(
        "Loaded AcouSeg 1.0 ({} B) & TGrid-Seg 2.0 ({} B = {:.2} KiB)",
        b1.len(),
        b2.len(),
        b2.len() as f64 / 1024.0
    );

    if let Some(manifest) = manifest_path.as_deref() {
        eval_blind_manifest(Path::new(manifest), &m1, &m2, m3.as_ref(), peak_threshold);
    }
    eval_local_samples_smoke_and_latency(repo_root, &m1, &m2, m3.as_ref(), peak_threshold);
}
