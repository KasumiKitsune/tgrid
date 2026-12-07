//! Real-audio on-device adaptation benchmark for TGrid-Seg 3.0 (`tgrid-seg-3.0.tgnn`).
//!
//! Benchmarks `SegFinetuneSession::new_v3` across:
//! - Tier-1 `SegFinetuneMode::FastIrls` (`<100 ms` closed-form prior-anchored logistic IRLS)
//! - Tier-2 `SegFinetuneMode::FilmLora` (`~1 s` merged Trunk-FiLM + Rank-4/8 LoRA, `train_manner` false & true)
//!
//! Strictly uses online-fetched blind evaluation suites (NEVER local `samples/` / `01-14`):
//! - `en_l2arctic_manual` (speaker-disjoint L2-ARCTIC non-native speaker `l2a_THV`, manual gold)
//! - `en_timit_manual` (TIMIT test speakers, manual gold)
//! - `dialect_unseen_region` (unseen Chinese dialect regions)
//! - `unseen_lang_es` (completely unseen Spanish MLS language)
//! - `zh_real` (unrelated known Mandarin THCHS-30 for zero-regression check)

use serde::Deserialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;
use tg_core::acoustic_split::{
    AcousticClass, AcousticSplitInput, AcousticSplitOutput, SplitGranularity,
};
use tg_core::nn::finetune::SegFinetuneMode;
use tg_core::nn::{
    align_split_boundaries_seg_v3, extract_features_v3, prescan_global_energy_profile,
    FinetuneIntensity, SegFinetuneConfig, SegFinetuneSession, SegNetV3,
};

const EXPECTED_SEG3_BYTES: usize = 3_661_496;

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

fn extract_spoken_phone_token(label: &str) -> String {
    let trimmed = label.trim();
    let spoken = if trimmed.contains(',') {
        let mut parts = trimmed.split(',').map(|p| p.trim());
        let first = parts.next().unwrap_or("");
        parts.next().unwrap_or(first)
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
    if matches!(
        low.as_str(),
        "sil" | "sp" | "spn" | "pau" | "epi" | "h#" | "nsn" | "err" | "unk" | "<unk>" | "[spn]"
    ) {
        return (AcousticClass::Other, 1.0);
    }
    match low.as_str() {
        "jh" | "zh" | "dh" | "bcl" | "dcl" | "gcl" | "hv" => {
            return (AcousticClass::VoicedObs, 0.85);
        }
        "ch" | "sh" | "th" | "hh" | "pcl" | "tcl" | "kcl" => {
            return (AcousticClass::VoicelessObs, 0.85);
        }
        "ng" | "nx" | "em" | "en" | "el" | "eng" | "dx" => {
            return (AcousticClass::NasalLiquid, 0.90);
        }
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

#[derive(Deserialize, Clone)]
struct ManifestTask {
    group: String,
    wav: String,
    granularity: String,
    xmin: f64,
    xmax: f64,
    gt_cuts: Vec<f64>,
    #[serde(default)]
    labels: Vec<String>,
}

struct CachedWav {
    samples: Vec<f32>,
    sr: u32,
    duration_sec: f64,
    feats_v3: Vec<f32>,
    feats_v3_frames: usize,
}

#[derive(Default, Clone)]
struct SplitMetrics {
    n_cases: usize,
    n_cuts: usize,
    missing_cuts: usize,
    errors_ms: Vec<f64>,
}

impl SplitMetrics {
    fn record(&mut self, out: &AcousticSplitOutput, gt_cuts: &[f64], span_sec: f64) {
        self.n_cases += 1;
        let n_pred = out.cuts.len();
        let n_gt = gt_cuts.len();
        let matched = n_pred.min(n_gt);
        for i in 0..matched {
            self.n_cuts += 1;
            self.errors_ms.push((out.cuts[i] - gt_cuts[i]).abs() * 1000.0);
        }
        if n_pred < n_gt {
            let penalty_ms = (span_sec * 1000.0).max(100.0);
            let miss = n_gt - n_pred;
            self.missing_cuts += miss;
            for _ in 0..miss {
                self.n_cuts += 1;
                self.errors_ms.push(penalty_ms);
            }
        }
    }

    fn summary(&self) -> (f64, f64, f64, f64) {
        let n = self.errors_ms.len();
        if n == 0 {
            return (0.0, 0.0, 0.0, 0.0);
        }
        let mae = self.errors_ms.iter().sum::<f64>() / (n as f64);
        let hit10 =
            100.0 * (self.errors_ms.iter().filter(|&&e| e <= 10.0).count() as f64) / (n as f64);
        let hit20 =
            100.0 * (self.errors_ms.iter().filter(|&&e| e <= 20.0).count() as f64) / (n as f64);
        let hit25 =
            100.0 * (self.errors_ms.iter().filter(|&&e| e <= 25.0).count() as f64) / (n as f64);
        (hit10, hit20, hit25, mae)
    }
}

#[derive(Default, Clone)]
struct UnconstrainedMetrics {
    n_cases: usize,
    total_gt: usize,
    total_pred: usize,
    tp_20ms: usize,
    err_20ms: Vec<f64>,
}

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
        let (tp20, e20) = match_boundaries_1to1(pred, gt, 0.020);
        self.tp_20ms += tp20;
        self.err_20ms.extend(e20);
    }

    /// Returns `(f1_20ms_pct, r_value_20ms_pct, os_pct, mae_20ms_ms)`
    fn summary(&self) -> (f64, f64, f64, f64) {
        let p = if self.total_pred > 0 {
            (self.tp_20ms as f64) / (self.total_pred as f64)
        } else {
            0.0
        };
        let r = if self.total_gt > 0 {
            (self.tp_20ms as f64) / (self.total_gt as f64)
        } else {
            0.0
        };
        let f1 = if p + r > 0.0 {
            2.0 * p * r / (p + r)
        } else {
            0.0
        };
        let os = if self.total_gt > 0 {
            (self.total_pred as f64) / (self.total_gt as f64) - 1.0
        } else {
            0.0
        };
        let r1 = ((1.0 - r).powi(2) + os.powi(2)).sqrt();
        let r2 = (-os + r - 1.0) / std::f64::consts::SQRT_2;
        let r_val = 1.0 - (r1.abs() + r2.abs()) * 0.5;
        let mae = if self.err_20ms.is_empty() {
            0.0
        } else {
            self.err_20ms.iter().sum::<f64>() / (self.err_20ms.len() as f64)
        };
        (f1 * 100.0, r_val * 100.0, os * 100.0, mae)
    }
}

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

struct SuiteEval {
    kcut_phone: SplitMetrics,
    kcut_syl: SplitMetrics,
    unc_phone: UnconstrainedMetrics,
    unc_full_phone: UnconstrainedMetrics,
    unc_syl: UnconstrainedMetrics,
    sil_f1_pct: f64,
}

fn evaluate_suite(
    net: &SegNetV3,
    tasks: &[ManifestTask],
    base_dir: &Path,
    wav_cache: &HashMap<String, CachedWav>,
    peak_threshold: f32,
) -> SuiteEval {
    let mut kcut_phone = SplitMetrics::default();
    let mut kcut_syl = SplitMetrics::default();
    let mut unc_phone = UnconstrainedMetrics::default();
    let mut unc_full_phone = UnconstrainedMetrics::default();
    let mut unc_syl = UnconstrainedMetrics::default();

    let mut sil_tp = 0usize;
    let mut sil_fp = 0usize;
    let mut sil_fn = 0usize;

    // Run net.forward ONCE per unique WAV for all unconstrained evaluations on that WAV (6x faster!)
    let mut wav_out_cache: HashMap<String, tg_core::nn::tgnn_v3::SegV3Output> = HashMap::new();

    for task in tasks {
        let wav_path = if Path::new(&task.wav).is_absolute() {
            PathBuf::from(&task.wav)
        } else {
            base_dir.join(&task.wav)
        };
        let key = wav_path.to_string_lossy().into_owned();
        let Some(cached) = wav_cache.get(&key) else {
            continue;
        };
        if task.gt_cuts.is_empty() {
            continue;
        }
        let is_unc_only = matches!(
            task.granularity.as_str(),
            "unconstrained_phone" | "unconstrained_syllable"
        );
        let gran = match task.granularity.as_str() {
            "phone" | "unconstrained_phone" => SplitGranularity::Phone,
            "onset_rime" => SplitGranularity::OnsetRime,
            "word" => SplitGranularity::Word,
            _ => SplitGranularity::Syllable,
        };
        let is_phone = matches!(gran, SplitGranularity::Phone | SplitGranularity::OnsetRime);
        let span_sec = (task.xmax - task.xmin).max(0.01);

        if !is_unc_only && task.labels.len() >= 2 && task.gt_cuts.len() + 1 == task.labels.len() {
            let mut weights = Vec::with_capacity(task.labels.len());
            let mut classes = Vec::with_capacity(task.labels.len());
            for lbl in &task.labels {
                let (cls, w) = infer_acoustic_class(lbl, gran);
                classes.push(cls);
                weights.push(w);
            }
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
            let out = align_split_boundaries_seg_v3(&inp, net);
            if is_phone {
                kcut_phone.record(&out, &task.gt_cuts, span_sec);
            } else {
                kcut_syl.record(&out, &task.gt_cuts, span_sec);
            }
        }

        let out3 = wav_out_cache.entry(key.clone()).or_insert_with(|| {
            net.forward(&cached.feats_v3, cached.feats_v3_frames)
        });
        let nms_sep = if is_phone { 0.020 } else { 0.060 };
        let pred = if is_phone {
            pick_unconstrained_peaks(
                &out3.phone_bnd_5ms,
                Some(&out3.phone_dt_5ms),
                0.0,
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
                0.0,
                0.010,
                0.005,
                task.xmin,
                task.xmax,
                peak_threshold,
                nms_sep,
            )
        };
        if task.granularity == "unconstrained_phone" {
            unc_full_phone.record(&pred, &task.gt_cuts);
            // Measure SIL frame F1 on leading/trailing silence vs speech interior
            if let (Some(&first_cut), Some(&last_cut)) = (task.gt_cuts.first(), task.gt_cuts.last()) {
                for f in 0..out3.n_frames {
                    let t_sec = (f as f64) * 0.010 + 0.005;
                    if t_sec < 0.0 || t_sec > cached.duration_sec {
                        continue;
                    }
                    let gt_sil = t_sec < first_cut || t_sec > last_cut;
                    let p_sil = out3.manner_probs[f * 8];
                    let pred_sil = p_sil >= 0.5;
                    match (pred_sil, gt_sil) {
                        (true, true) => sil_tp += 1,
                        (true, false) => sil_fp += 1,
                        (false, true) => sil_fn += 1,
                        (false, false) => {}
                    }
                }
            }
        } else if is_phone {
            unc_phone.record(&pred, &task.gt_cuts);
        } else {
            unc_syl.record(&pred, &task.gt_cuts);
        }
    }

    let sil_f1_pct = if sil_tp + sil_fp + sil_fn == 0 {
        0.0
    } else {
        100.0 * (2.0 * sil_tp as f64) / ((2 * sil_tp + sil_fp + sil_fn) as f64)
    };

    SuiteEval {
        kcut_phone,
        kcut_syl,
        unc_phone,
        unc_full_phone,
        unc_syl,
        sil_f1_pct,
    }
}

struct WavBundle {
    wav_rel: String,
    wav_abs: String,
    phone_tasks: Vec<ManifestTask>,
    syl_tasks: Vec<ManifestTask>,
    unc_phone_task: Option<ManifestTask>,
    adapt_annotated_sec: f64,
}

fn load_group_bundles(
    manifest_path: &Path,
    group_name: &str,
    wav_cache: &mut HashMap<String, CachedWav>,
) -> (PathBuf, Vec<WavBundle>) {
    let base_dir = manifest_path.parent().unwrap_or_else(|| Path::new(".")).to_path_buf();
    let text = fs::read_to_string(manifest_path)
        .unwrap_or_else(|e| panic!("read {}: {e}", manifest_path.display()));
    let mut by_wav: BTreeMap<String, Vec<ManifestTask>> = BTreeMap::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(task) = serde_json::from_str::<ManifestTask>(trimmed) else {
            continue;
        };
        if task.group != group_name {
            continue;
        }
        by_wav.entry(task.wav.clone()).or_default().push(task);
    }

    let mut bundles = Vec::new();
    for (wav_rel, tasks) in by_wav {
        let wav_path = if Path::new(&wav_rel).is_absolute() {
            PathBuf::from(&wav_rel)
        } else {
            base_dir.join(&wav_rel)
        };
        let wav_abs = wav_path.to_string_lossy().into_owned();
        if !wav_cache.contains_key(&wav_abs) {
            let Ok((samples, sr)) = read_wav_mono(&wav_path) else {
                continue;
            };
            let duration_sec = (samples.len() as f64) / (sr as f64);
            let profile = prescan_global_energy_profile(&samples, sr);
            let fv3 = extract_features_v3(&samples, sr, Some(profile));
            wav_cache.insert(
                wav_abs.clone(),
                CachedWav {
                    samples,
                    sr,
                    duration_sec,
                    feats_v3: fv3.data,
                    feats_v3_frames: fv3.num_frames,
                },
            );
        }
        let mut phone_tasks = Vec::new();
        let mut syl_tasks = Vec::new();
        let mut unc_phone_task = None;
        for t in tasks {
            match t.granularity.as_str() {
                "unconstrained_phone" => unc_phone_task = Some(t),
                "phone" | "onset_rime" => phone_tasks.push(t),
                "syllable" | "word" => syl_tasks.push(t),
                _ => {}
            }
        }
        let ann_sec = if let Some(ref ut) = unc_phone_task {
            (ut.xmax - ut.xmin).max(0.0)
        } else {
            let p_sec: f64 = phone_tasks.iter().map(|t| (t.xmax - t.xmin).max(0.0)).sum();
            let s_sec: f64 = syl_tasks.iter().map(|t| (t.xmax - t.xmin).max(0.0)).sum();
            p_sec.max(s_sec)
        };
        bundles.push(WavBundle {
            wav_rel,
            wav_abs,
            phone_tasks,
            syl_tasks,
            unc_phone_task,
            adapt_annotated_sec: ann_sec,
        });
    }
    (base_dir, bundles)
}

fn dedup_sorted(vals: &mut Vec<f64>) {
    vals.sort_by(|a, b| a.total_cmp(b));
    vals.dedup_by(|a, b| (*a - *b).abs() < 1e-4);
}

fn collect_tasks(bundles: &[WavBundle]) -> Vec<ManifestTask> {
    let mut out = Vec::new();
    for b in bundles {
        out.extend(b.phone_tasks.iter().cloned());
        out.extend(b.syl_tasks.iter().cloned());
        if let Some(ref ut) = b.unc_phone_task {
            out.push(ut.clone());
        }
    }
    out
}

struct AdaptRunResult {
    net: SegNetV3,
    tgnn_bytes_len: usize,
    extract_ms: f64,
    prep_ms: f64,
    steps_ms: f64,
    finish_ms: f64,
    adapt_ms: f64,
    before_val_score: f64,
    after_val_score: f64,
    improved: bool,
    actual_adapt_sec: f64,
    adapt_wavs: usize,
    frozen_rows_intact: bool,
    manner_rows_changed: bool,
}

#[allow(clippy::too_many_arguments)]
fn run_adaptation(
    base_net: &Arc<SegNetV3>,
    adapt_pool: &[WavBundle],
    wav_cache: &HashMap<String, CachedWav>,
    target_sec: f64,
    mode: SegFinetuneMode,
    intensity: FinetuneIntensity,
    train_manner: bool,
    tag: &str,
) -> Result<AdaptRunResult, String> {
    let mut chosen: Vec<&WavBundle> = Vec::new();
    let mut acc_sec = 0.0f64;
    for b in adapt_pool {
        chosen.push(b);
        acc_sec += b.adapt_annotated_sec;
        if acc_sec >= target_sec {
            break;
        }
    }

    let has_full_utt = chosen.iter().all(|b| b.unc_phone_task.is_some());
    let blank_is_silence = train_manner && has_full_utt;
    let train_syl = !blank_is_silence && chosen.iter().any(|b| !b.syl_tasks.is_empty());

    let cfg = SegFinetuneConfig {
        intensity,
        blank_is_silence,
        train_phone: true,
        train_syl,
    };

    let mut sess = SegFinetuneSession::new_v3(base_net.clone(), cfg)?
        .with_mode(mode)
        .with_train_manner(train_manner);

    let t_ext = Instant::now();
    for b in &chosen {
        let wav = &wav_cache[&b.wav_abs];
        if let Some(ref ut) = b.unc_phone_task {
            // Full-utterance manual phone boundaries
            let mut pb = ut.gt_cuts.clone();
            dedup_sorted(&mut pb);
            let spans = if let (Some(&first_c), Some(&last_c)) = (pb.first(), pb.last()) {
                if last_c > first_c + 0.02 {
                    vec![(first_c, last_c)]
                } else {
                    vec![(ut.xmin, ut.xmax)]
                }
            } else {
                vec![(ut.xmin, ut.xmax)]
            };
            sess.add_sample(&wav.samples, wav.sr, &pb, &[], &spans)?;
        } else if !b.phone_tasks.is_empty() {
            let mut pb = Vec::new();
            let mut spans = Vec::new();
            for pt in &b.phone_tasks {
                pb.push(pt.xmin);
                pb.push(pt.xmax);
                pb.extend_from_slice(&pt.gt_cuts);
                // Keep valid_mask inside annotated span even with finetune.rs +/-2 frame padding
                let s0 = (pt.xmin + 0.01).min(pt.xmax);
                let s1 = (pt.xmax - 0.01).max(s0 + 0.01);
                spans.push((s0, s1));
            }
            dedup_sorted(&mut pb);
            sess.add_sample(&wav.samples, wav.sr, &pb, &[], &spans)?;
        }

        if train_syl && !b.syl_tasks.is_empty() {
            let mut sb = Vec::new();
            let mut spans = Vec::new();
            for st in &b.syl_tasks {
                sb.push(st.xmin);
                sb.push(st.xmax);
                sb.extend_from_slice(&st.gt_cuts);
                let s0 = (st.xmin + 0.01).min(st.xmax);
                let s1 = (st.xmax - 0.01).max(s0 + 0.01);
                spans.push((s0, s1));
            }
            dedup_sorted(&mut sb);
            sess.add_sample(&wav.samples, wav.sr, &[], &sb, &spans)?;
        }
    }
    let extract_ms = t_ext.elapsed().as_secs_f64() * 1000.0;

    let t_adapt = Instant::now();
    let t_p = Instant::now();
    let prep = sess.prepare()?;
    let prep_ms = t_p.elapsed().as_secs_f64() * 1000.0;
    let t_s = Instant::now();
    for _ in 0..prep.total_epochs {
        let _ = sess.step_epoch()?;
    }
    let steps_ms = t_s.elapsed().as_secs_f64() * 1000.0;
    let t_f = Instant::now();
    let out = sess.finish(tag)?;
    let finish_ms = t_f.elapsed().as_secs_f64() * 1000.0;
    let adapt_ms = t_adapt.elapsed().as_secs_f64() * 1000.0;

    let tgnn_bytes_len = out.tgnn_bytes.len();
    if tgnn_bytes_len != EXPECTED_SEG3_BYTES {
        return Err(format!(
            "tgnn size invariant violated: got {} B, expected {} B",
            tgnn_bytes_len, EXPECTED_SEG3_BYTES
        ));
    }

    let adapted = SegNetV3::from_bytes(&out.tgnn_bytes)?;
    let base_h = base_net.extract_head_weights_f32();
    let new_h = adapted.extract_head_weights_f32();
    let p_in = base_h.head_phone_1.c_in;
    let s_in = base_h.head_syl_1.c_in;
    let frozen_rows_intact = new_h.head_phone_1.weights[2 * p_in..7 * p_in]
        == base_h.head_phone_1.weights[2 * p_in..7 * p_in]
        && new_h.head_phone_1.biases[2..7] == base_h.head_phone_1.biases[2..7]
        && new_h.head_syl_1.weights[s_in..2 * s_in] == base_h.head_syl_1.weights[s_in..2 * s_in]
        && new_h.head_syl_1.biases[1] == base_h.head_syl_1.biases[1];
    let manner_rows_changed = new_h.head_phon_1.weights != base_h.head_phon_1.weights
        || new_h.head_phon_1.biases != base_h.head_phon_1.biases;

    Ok(AdaptRunResult {
        net: adapted,
        tgnn_bytes_len,
        extract_ms,
        prep_ms,
        steps_ms,
        finish_ms,
        adapt_ms,
        before_val_score: out.before_score,
        after_val_score: out.after_score,
        improved: out.improved,
        actual_adapt_sec: acc_sec,
        adapt_wavs: chosen.len(),
        frozen_rows_intact,
        manner_rows_changed,
    })
}

fn print_eval_row(label: &str, ev: &SuiteEval, extra: &str) {
    let (ph10, ph20, ph25, pmae) = ev.kcut_phone.summary();
    let (sh10, sh20, sh25, smae) = ev.kcut_syl.summary();
    let (uf1, urv, uos, umae) = if ev.unc_full_phone.n_cases > 0 {
        ev.unc_full_phone.summary()
    } else {
        ev.unc_phone.summary()
    };
    let (sf1, srv, sos, _smae) = ev.unc_syl.summary();
    println!(
        "{:<34} | P-KCut H10/20/25={:5.2}/{:5.2}/{:5.2} MAE={:5.2} | S-KCut H20={:5.2} MAE={:5.2} | P-Unc F1={:5.2} R={:5.2} OS={:+6.2}% MAE={:4.2} | S-Unc F1={:5.2} R={:5.2} OS={:+6.2}% | {}",
        label, ph10, ph20, ph25, pmae, sh20, smae, uf1, urv, uos, umae, sf1, srv, sos, extra
    );
    let _ = (sh10, sh25);
}

fn verify_rollback_guard(
    base_net: &Arc<SegNetV3>,
    adapt_pool: &[WavBundle],
    wav_cache: &HashMap<String, CachedWav>,
    test_tasks: &[ManifestTask],
    base_dir: &Path,
    peak_threshold: f32,
) {
    println!("\n=== ROLLBACK GUARD VERIFICATION (Real SegNetV3 + Unlearnable Random-Noise Labels) ===");
    // Feed 4 wavs with chaotic random boundary timestamps + 1 clean wav (so val has real labels
    // while train has pure garbage, guaranteeing regression unless rollback guard catches it!)
    let mut sess = SegFinetuneSession::new_v3(
        base_net.clone(),
        SegFinetuneConfig {
            intensity: FinetuneIntensity::Thorough,
            blank_is_silence: true,
            train_phone: true,
            train_syl: false,
        },
    )
    .expect("init rollback sess")
    .with_mode(SegFinetuneMode::FilmLora);

    let mut rng_state = 0xBAD0_C0DE_1234_5678u64;
    for (idx, b) in adapt_pool.iter().take(5).enumerate() {
        let wav = &wav_cache[&b.wav_abs];
        if let Some(ref ut) = b.unc_phone_task {
            let pb: Vec<f64> = if idx == 2 {
                // Keep 1 wav clean so holdout validation tests real boundary accuracy
                ut.gt_cuts.clone()
            } else {
                // Pure pseudo-random garbage timestamps
                let mut v: Vec<f64> = (0..ut.gt_cuts.len())
                    .map(|_| {
                        rng_state = rng_state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                        let u = ((rng_state >> 33) as f64) / ((1u64 << 31) as f64);
                        0.05 + u * (wav.duration_sec - 0.10).max(0.1)
                    })
                    .collect();
                dedup_sorted(&mut v);
                v
            };
            sess.add_sample(&wav.samples, wav.sr, &pb, &[], &[(0.05, wav.duration_sec - 0.05)])
                .expect("add rollback sample");
        }
    }
    let prep = sess.prepare().expect("prepare rollback");
    for _ in 0..prep.total_epochs {
        let _ = sess.step_epoch().expect("step rollback");
    }
    let out = sess.finish("v3-rollback-test").expect("finish rollback");
    assert_eq!(out.tgnn_bytes.len(), EXPECTED_SEG3_BYTES);
    let guard_passed = out.after_score + 1e-4 >= out.before_score;
    let net_after = SegNetV3::from_bytes(&out.tgnn_bytes).expect("reparse rollback");
    let ev_base = evaluate_suite(base_net, &test_tasks[..test_tasks.len().min(60)], base_dir, wav_cache, peak_threshold);
    let ev_after = evaluate_suite(&net_after, &test_tasks[..test_tasks.len().min(60)], base_dir, wav_cache, peak_threshold);
    let (bf1, _, _, _) = ev_base.unc_full_phone.summary();
    let (af1, _, _, _) = ev_after.unc_full_phone.summary();
    println!(
        "Corrupted-label test: val before={:.2} -> after={:.2} (guard_ok={}, improved={}) | bytes={} B | Disjoint test Unc-F1: base={:.2} -> after={:.2}",
        out.before_score, out.after_score, guard_passed, out.improved, out.tgnn_bytes.len(), bf1, af1
    );
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut model_path =
        String::from(r"tools\microseg-train\artifacts\seg3_colab\tgrid-seg-3.0.tgnn");
    let mut blind_v3_path = String::from(
        r"C:\Users\Sager\.gemini\antigravity\brain\117ad68c-8b14-4210-bbfc-5368fa8a64df\scratch\blind_v3\blind_eval_v3\blind_manifest_v3.jsonl",
    );
    let mut blind_eval_path =
        String::from(r"tools\microseg-train\artifacts\blind_eval\blind_manifest.jsonl");
    let mut peak_threshold = 0.35f32;
    let mut intensity = FinetuneIntensity::Balanced;
    let mut suite_filter: Option<String> = None;
    let mut skip_zero_reg = false;
    let mut baseline_only = false;

    let mut i = 1usize;
    while i < args.len() {
        match args[i].as_str() {
            "--model" => {
                i += 1;
                if let Some(v) = args.get(i) { model_path = v.clone(); }
            }
            "--blind-v3" => {
                i += 1;
                if let Some(v) = args.get(i) { blind_v3_path = v.clone(); }
            }
            "--blind-eval" => {
                i += 1;
                if let Some(v) = args.get(i) { blind_eval_path = v.clone(); }
            }
            "--threshold" => {
                i += 1;
                if let Some(v) = args.get(i) { peak_threshold = v.parse().unwrap_or(0.35); }
            }
            "--intensity" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    intensity = match v.to_lowercase().as_str() {
                        "conservative" => FinetuneIntensity::Conservative,
                        "thorough" => FinetuneIntensity::Thorough,
                        _ => FinetuneIntensity::Balanced,
                    };
                }
            }
            "--suite" => {
                i += 1;
                suite_filter = args.get(i).cloned();
            }
            "--skip-zero-reg" => {
                skip_zero_reg = true;
            }
            "--baseline-only" => {
                baseline_only = true;
            }
            _ => {}
        }
        i += 1;
    }

    let raw_bytes = fs::read(&model_path).unwrap_or_else(|e| panic!("read {model_path}: {e}"));
    assert_eq!(
        raw_bytes.len(),
        EXPECTED_SEG3_BYTES,
        "base model size mismatch"
    );
    let base_net = Arc::new(SegNetV3::from_bytes(&raw_bytes).expect("parse SegNetV3"));
    let h = base_net.extract_head_weights_f32();
    let [p0, p1, s0, s1, m0, m1] = base_net.head_layer_indices();
    println!("=== TGrid-Seg 3.0 ON-DEVICE ADAPTATION BENCHMARK ===");
    println!(
        "Model: {} ({} B, tag='{}', in_dim={}, trunk_dim={}, out_dim={}, intensity={:?}, peak_th={:.2})",
        model_path,
        raw_bytes.len(),
        base_net.tag(),
        base_net.in_dim(),
        base_net.trunk_dim(),
        base_net.out_dim(),
        intensity,
        peak_threshold
    );
    println!(
        "Heads: phone=({}x{} k={} q={} act={} -> {}x{} q={}) | syl=({}x{} k={} q={} act={} -> {}x{} q={}) | phon=({}x{} k={} q={} act={} -> {}x{} q={})",
        h.head_phone_0.c_in, h.head_phone_0.c_out, h.head_phone_0.kernel, base_net.layers[p0].quant_kind, base_net.layers[p0].act_kind,
        h.head_phone_1.c_in, h.head_phone_1.c_out, base_net.layers[p1].quant_kind,
        h.head_syl_0.c_in, h.head_syl_0.c_out, h.head_syl_0.kernel, base_net.layers[s0].quant_kind, base_net.layers[s0].act_kind,
        h.head_syl_1.c_in, h.head_syl_1.c_out, base_net.layers[s1].quant_kind,
        h.head_phon_0.c_in, h.head_phon_0.c_out, h.head_phon_0.kernel, base_net.layers[m0].quant_kind, base_net.layers[m0].act_kind,
        h.head_phon_1.c_in, h.head_phon_1.c_out, base_net.layers[m1].quant_kind,
    );

    let mut wav_cache: HashMap<String, CachedWav> = HashMap::new();

    // Load zero-regression reference set: zh_real (Mandarin THCHS-30)
    let (zh_dir, zh_bundles, zh_tasks, zh_base_eval) = if !skip_zero_reg {
        let (d, b) = load_group_bundles(Path::new(&blind_eval_path), "zh_real", &mut wav_cache);
        let t = collect_tasks(&b);
        let ev = evaluate_suite(&base_net, &t, &d, &wav_cache, peak_threshold);
        println!("\n=== ZERO-REGRESSION REFERENCE BASELINE: zh_real ({} wavs, {} tasks) ===", b.len(), t.len());
        print_eval_row("zh_real_base_0s", &ev, "baseline");
        (d, b, t, Some(ev))
    } else {
        (PathBuf::new(), Vec::new(), Vec::new(), None)
    };
    let _ = &zh_bundles;

    let suite_specs: Vec<(&str, &str, bool)> = vec![
        ("en_l2arctic_manual", &blind_v3_path, true),
        ("en_timit_manual", &blind_v3_path, true),
        ("dialect_unseen_region", &blind_eval_path, false),
        ("unseen_lang_es", &blind_eval_path, false),
    ];

    let mut zero_reg_models: Vec<(String, SegNetV3)> = Vec::new();
    let mut ran_rollback = false;

    for (group, mpath, has_manner_test) in suite_specs {
        if let Some(ref flt) = suite_filter {
            if !group.contains(flt.as_str()) {
                continue;
            }
        }
        let (base_dir, bundles) = load_group_bundles(Path::new(mpath), group, &mut wav_cache);
        let split_idx = bundles.len() / 2;
        let adapt_pool = &bundles[..split_idx];
        let test_pool = &bundles[split_idx..];

        // Strict disjointness assertion
        let adapt_set: HashSet<&str> = adapt_pool.iter().map(|b| b.wav_rel.as_str()).collect();
        for tb in test_pool {
            assert!(
                !adapt_set.contains(tb.wav_rel.as_str()),
                "LEAKAGE DETECTED in {group}: {}",
                tb.wav_rel
            );
        }

        let test_tasks = collect_tasks(test_pool);
        println!(
            "\n========================================================================================================="
        );
        println!(
            "SUITE: {} | total_wavs={} | adapt_pool={} wavs | STRICTLY DISJOINT test_set={} wavs ({} tasks)",
            group,
            bundles.len(),
            adapt_pool.len(),
            test_pool.len(),
            test_tasks.len()
        );
        println!(
            "========================================================================================================="
        );

        let base_ev = evaluate_suite(&base_net, &test_tasks, &base_dir, &wav_cache, peak_threshold);
        print_eval_row("0s_baseline", &base_ev, &format!("SIL_F1={:.2}", base_ev.sil_f1_pct));
        if baseline_only {
            continue;
        }

        for &budget_sec in &[15.0f64, 30.0f64, 60.0f64] {
            // Tier-1: FastIrls
            match run_adaptation(
                &base_net,
                adapt_pool,
                &wav_cache,
                budget_sec,
                SegFinetuneMode::FastIrls,
                intensity,
                false,
                &format!("v3-irls-{}s", budget_sec as u32),
            ) {
                Ok(res) => {
                    let ev = evaluate_suite(&res.net, &test_tasks, &base_dir, &wav_cache, peak_threshold);
                    let extra = format!(
                        "adapt={:.1}ms(p={:.0}/s={:.0}/f={:.0}) ext={:.0}ms wavs={}({:.1}s) val={:.2}->{:.2} imp={} frozen={} bytes={}",
                        res.adapt_ms, res.prep_ms, res.steps_ms, res.finish_ms, res.extract_ms, res.adapt_wavs, res.actual_adapt_sec,
                        res.before_val_score, res.after_val_score, res.improved, res.frozen_rows_intact, res.tgnn_bytes_len
                    );
                    print_eval_row(&format!("{}s_FastIrls", budget_sec as u32), &ev, &extra);
                    if (budget_sec - 60.0).abs() < 1e-3 {
                        zero_reg_models.push((format!("{group}_60s_FastIrls"), res.net));
                    }
                }
                Err(e) => println!("{}s_FastIrls ERROR: {e}", budget_sec as u32),
            }

            // Tier-2: FilmLora (train_manner=false)
            match run_adaptation(
                &base_net,
                adapt_pool,
                &wav_cache,
                budget_sec,
                SegFinetuneMode::FilmLora,
                intensity,
                false,
                &format!("v3-lora-{}s", budget_sec as u32),
            ) {
                Ok(res) => {
                    let ev = evaluate_suite(&res.net, &test_tasks, &base_dir, &wav_cache, peak_threshold);
                    let extra = format!(
                        "adapt={:.1}ms(p={:.0}/s={:.0}/f={:.0}) ext={:.0}ms wavs={}({:.1}s) val={:.2}->{:.2} imp={} frozen={} bytes={}",
                        res.adapt_ms, res.prep_ms, res.steps_ms, res.finish_ms, res.extract_ms, res.adapt_wavs, res.actual_adapt_sec,
                        res.before_val_score, res.after_val_score, res.improved, res.frozen_rows_intact, res.tgnn_bytes_len
                    );
                    print_eval_row(&format!("{}s_FilmLora_m0", budget_sec as u32), &ev, &extra);
                    if (budget_sec - 60.0).abs() < 1e-3 {
                        zero_reg_models.push((format!("{group}_60s_FilmLora"), res.net));
                    }
                }
                Err(e) => println!("{}s_FilmLora_m0 ERROR: {e}", budget_sec as u32),
            }

            // Tier-2: FilmLora (train_manner=true) on full-utterance suites
            if has_manner_test {
                match run_adaptation(
                    &base_net,
                    adapt_pool,
                    &wav_cache,
                    budget_sec,
                    SegFinetuneMode::FilmLora,
                    intensity,
                    true,
                    &format!("v3-loram-{}s", budget_sec as u32),
                ) {
                    Ok(res) => {
                        let ev = evaluate_suite(&res.net, &test_tasks, &base_dir, &wav_cache, peak_threshold);
                        let extra = format!(
                            "adapt={:.1}ms ext={:.0}ms wavs={}({:.1}s) val={:.2}->{:.2} imp={} SIL_F1={:.2} m_chg={} frozen={}",
                            res.adapt_ms, res.extract_ms, res.adapt_wavs, res.actual_adapt_sec,
                            res.before_val_score, res.after_val_score, res.improved, ev.sil_f1_pct, res.manner_rows_changed, res.frozen_rows_intact
                        );
                        print_eval_row(&format!("{}s_FilmLora_m1", budget_sec as u32), &ev, &extra);
                    }
                    Err(e) => println!("{}s_FilmLora_m1 ERROR: {e}", budget_sec as u32),
                }
            }
        }

        if has_manner_test && !ran_rollback {
            verify_rollback_guard(&base_net, adapt_pool, &wav_cache, &test_tasks, &base_dir, peak_threshold);
            ran_rollback = true;
        }
    }

    if let Some(ref zbe) = zh_base_eval {
        println!("\n=== ZERO-REGRESSION CHECK ON UNRELATED KNOWN LANGUAGE (zh_real) ===");
        print_eval_row("zh_real_base_0s", zbe, "baseline");
        for (name, net) in &zero_reg_models {
            let ev = evaluate_suite(net, &zh_tasks, &zh_dir, &wav_cache, peak_threshold);
            print_eval_row(name, &ev, "zero-reg check");
        }
    }
}
