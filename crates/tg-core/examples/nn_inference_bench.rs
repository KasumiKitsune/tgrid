use std::path::PathBuf;
use std::time::Instant;
use tg_core::nn::{SegNetV2, SegNetV3, VadNetV2, FEATURE_DIM_V2, SEG_V3_IN_DIM};

fn synth_features(n_frames: usize, dim: usize) -> Vec<f32> {
    (0..n_frames * dim)
        .map(|i| {
            let t = (i / dim) as f32;
            let c = (i % dim) as f32;
            0.45 * (t * 0.023 + c * 0.11).sin() + 0.25 * (t * 0.071 - c * 0.07).cos()
        })
        .collect()
}

fn bench_median_ms<F: FnMut() -> f32>(iters: usize, mut f: F) -> (f64, f64, f64, f32) {
    // 1 warmup iteration
    let mut checksum = f();
    let mut times = Vec::with_capacity(iters);
    for _ in 0..iters {
        let t0 = Instant::now();
        checksum = f();
        times.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    times.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let min = times[0];
    let median = times[times.len() / 2];
    let max = times[times.len() - 1];
    (min, median, max, checksum)
}

fn main() {
    let weights_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/nn/weights");
    let seg3_bytes = std::fs::read(weights_dir.join("tgrid-seg-3.0.tgnn"))
        .expect("read tgrid-seg-3.0.tgnn");
    let seg2_bytes = std::fs::read(weights_dir.join("tgrid-seg-2.0.tgnn"))
        .expect("read tgrid-seg-2.0.tgnn");
    let vad2_bytes = std::fs::read(weights_dir.join("tgrid-vad-1.0.tgnn"))
        .expect("read tgrid-vad-1.0.tgnn");

    let seg3 = SegNetV3::from_bytes(&seg3_bytes).expect("parse SegNetV3");
    let seg2 = SegNetV2::from_bytes(&seg2_bytes).expect("parse SegNetV2");
    let vad2 = VadNetV2::from_bytes(&vad2_bytes).expect("parse VadNetV2");

    let parallel_enabled = cfg!(all(feature = "parallel", not(target_arch = "wasm32")));
    let cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    println!(
        "=== tg-core NN Inference Benchmark (parallel={parallel_enabled}, cpus={cpus}) ==="
    );

    for (label, n_frames, iters) in [("10s", 1000usize, 5usize), ("30s", 3000, 5), ("60s", 6000, 3)] {
        let feats = synth_features(n_frames, SEG_V3_IN_DIM);
        let (min, med, max, sum) = bench_median_ms(iters, || {
            let out = seg3.forward(&feats, n_frames);
            out.phone_bnd_5ms.iter().copied().sum::<f32>()
        });
        println!(
            "SegNetV3::forward ({label}, {n_frames}f): median={med:.2} ms (min={min:.2}, max={max:.2}, checksum={sum:.4})"
        );
    }

    let feats_v2_30s = synth_features(3000, FEATURE_DIM_V2);
    {
        let (min, med, max, sum) = bench_median_ms(5, || {
            let logits = seg2.forward_features(&feats_v2_30s, 3000);
            logits.iter().copied().sum::<f32>()
        });
        println!(
            "SegNetV2::forward_features (30s, 3000f): median={med:.2} ms (min={min:.2}, max={max:.2}, checksum={sum:.4})"
        );
    }
    {
        let (min, med, max, sum) = bench_median_ms(5, || {
            let logits = vad2.forward_features(&feats_v2_30s, 3000);
            logits.iter().copied().sum::<f32>()
        });
        println!(
            "VadNetV2::forward_features (30s, 3000f): median={med:.2} ms (min={min:.2}, max={max:.2}, checksum={sum:.4})"
        );
    }
}
