use crate::model::{ContourBox, ContourPath};
use std::collections::HashMap;

fn simplify_closed_ring(pts: &[[f64; 2]], eps: f64) -> Vec<[f64; 2]> {
    let n = pts.len();
    if n <= 4 || eps <= 0.0 {
        return pts.to_vec();
    }
    let eps_sq = eps * eps;
    let mut keep = vec![false; n];
    keep[0] = true;
    keep[n - 1] = true;
    let mut stack = vec![(0usize, n - 1)];

    while let Some((a, b)) = stack.pop() {
        let mut max_d2 = -1.0_f64;
        let mut max_idx: Option<usize> = None;
        let ax = pts[a][0];
        let ay = pts[a][1];
        let dx = pts[b][0] - ax;
        let dy = pts[b][1] - ay;
        let len_sq = dx * dx + dy * dy;

        for (i, pt) in pts.iter().enumerate().take(b).skip(a + 1) {
            let px = pt[0] - ax;
            let py = pt[1] - ay;
            let d2 = if len_sq < 1e-12 {
                px * px + py * py
            } else {
                let t = ((px * dx + py * dy) / len_sq).clamp(0.0, 1.0);
                let cx = px - t * dx;
                let cy = py - t * dy;
                cx * cx + cy * cy
            };
            if d2 > max_d2 {
                max_d2 = d2;
                max_idx = Some(i);
            }
        }

        if let Some(mid) = max_idx {
            if max_d2 > eps_sq {
                keep[mid] = true;
                stack.push((a, mid));
                stack.push((mid, b));
            }
        }
    }

    pts.iter()
        .enumerate()
        .filter_map(|(i, &p)| if keep[i] { Some(p) } else { None })
        .collect()
}

fn ring_abs_area(pts: &[[f64; 2]]) -> f64 {
    let n = pts.len();
    let mut a = 0.0;
    for i in 0..n {
        let p = pts[i];
        let q = pts[(i + 1) % n];
        a += p[0] * q[1] - q[0] * p[1];
    }
    a.abs() * 0.5
}

fn fmt_coord(n: f64) -> String {
    if !n.is_finite() {
        return "0".to_string();
    }
    let s = format!("{:.2}", n);
    let trimmed = s.trim_end_matches('0').trim_end_matches('.');
    if trimmed == "-0" || trimmed.is_empty() {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

#[inline]
fn v_key(p: [f64; 2]) -> (i64, i64) {
    ((p[0] * 1000.0).round() as i64, (p[1] * 1000.0).round() as i64)
}

#[inline]
fn interp(v0: f32, v1: f32, thr: f32) -> f64 {
    if !v0.is_finite() || !v1.is_finite() || !thr.is_finite() {
        return 0.5;
    }
    let diff = (v1 as f64) - (v0 as f64);
    if !diff.is_finite() || diff.abs() < 1e-9 {
        0.5
    } else {
        (((thr as f64) - (v0 as f64)) / diff).clamp(0.0, 1.0)
    }
}

fn build_thresholds(levels: usize) -> Vec<f32> {
    match levels {
        0 => Vec::new(),
        1 => vec![0.50],
        4 => vec![0.11, 0.32, 0.55, 0.77],
        6 => vec![0.08, 0.22, 0.38, 0.54, 0.70, 0.84],
        8 => vec![0.07, 0.17, 0.28, 0.40, 0.53, 0.66, 0.78, 0.89],
        n => {
            let count = n.min(256);
            let denom = (count - 1) as f32;
            (0..count)
                .map(|i| 0.07 + 0.83 * (i as f32 / denom))
                .collect()
        }
    }
}

fn interpolate_palette(stops: &[[u8; 3]], t: f64) -> String {
    if stops.is_empty() {
        return "rgb(0,0,0)".to_string();
    }
    if stops.len() == 1 {
        let c = stops[0];
        return format!("rgb({},{},{})", c[0], c[1], c[2]);
    }
    let clamped = if t.is_finite() { t.clamp(0.0, 1.0) } else { 0.0 };
    let scaled = clamped * ((stops.len() - 1) as f64);
    let idx = (scaled.floor() as usize).min(stops.len() - 2);
    let frac = (scaled - idx as f64).clamp(0.0, 1.0);
    let c0 = stops[idx];
    let c1 = stops[idx + 1];
    let lerp = |a: u8, b: u8| -> u8 {
        ((a as f64) + ((b as f64) - (a as f64)) * frac)
            .round()
            .clamp(0.0, 255.0) as u8
    };
    format!(
        "rgb({},{},{})",
        lerp(c0[0], c1[0]),
        lerp(c0[1], c1[1]),
        lerp(c0[2], c1[2])
    )
}

fn contour_fill(palette_key: &str, t_frac: f64) -> String {
    const BW: &[[u8; 3]] = &[[230, 230, 230], [0, 0, 0]];
    const GRAYSCALE: &[[u8; 3]] = &[[240, 240, 240], [16, 16, 16]];
    const WARM: &[[u8; 3]] = &[[233, 231, 225], [20, 20, 19]];
    const COOL: &[[u8; 3]] = &[
        [230, 242, 250],
        [115, 178, 220],
        [38, 108, 178],
        [10, 32, 72],
    ];
    const VIRIDIS: &[[u8; 3]] = &[
        [68, 1, 84],
        [59, 82, 139],
        [33, 145, 140],
        [94, 201, 98],
        [253, 231, 37],
    ];
    const INFERNO: &[[u8; 3]] = &[
        [0, 0, 4],
        [87, 16, 110],
        [188, 55, 84],
        [249, 142, 9],
        [252, 255, 164],
    ];
    const MAGMA: &[[u8; 3]] = &[
        [0, 0, 4],
        [81, 18, 124],
        [183, 55, 121],
        [251, 136, 97],
        [252, 253, 191],
    ];

    let stops = match palette_key.trim().to_ascii_lowercase().as_str() {
        "bw" => BW,
        "grayscale" | "gray" => GRAYSCALE,
        "cool" | "ice" => COOL,
        "viridis" => VIRIDIS,
        "inferno" => INFERNO,
        "magma" => MAGMA,
        "warm" | _ => WARM,
    };
    interpolate_palette(stops, t_frac)
}

/// Marching Squares pure-vector contour generator with 1-cell border padding and saddle disambiguation.
pub fn generate_spectrogram_contours(
    grid: &[f32],
    cols: usize,
    rows: usize,
    box_rect: ContourBox,
    levels: usize,
    palette_key: &str,
) -> Vec<ContourPath> {
    if levels == 0
        || cols < 2
        || rows < 2
        || !box_rect.x.is_finite()
        || !box_rect.y.is_finite()
        || !box_rect.width.is_finite()
        || !box_rect.height.is_finite()
        || box_rect.width <= 0.0
        || box_rect.height <= 0.0
    {
        return Vec::new();
    }

    let Some(cell_count) = cols.checked_mul(rows) else {
        return Vec::new();
    };
    if grid.len() < cell_count {
        return Vec::new();
    }

    let Some(p_cols) = cols.checked_add(2) else {
        return Vec::new();
    };
    let Some(p_rows) = rows.checked_add(2) else {
        return Vec::new();
    };
    let Some(p_count) = p_cols.checked_mul(p_rows) else {
        return Vec::new();
    };

    let thresholds = build_thresholds(levels);
    if thresholds.is_empty() {
        return Vec::new();
    }

    let mut padded = vec![-1.0_f32; p_count];
    for r in 0..rows {
        let src_off = r * cols;
        let dst_off = (r + 1) * p_cols + 1;
        for c in 0..cols {
            let v = grid[src_off + c];
            padded[dst_off + c] = if v.is_finite() { v } else { 0.0 };
        }
    }

    let inv_cols = 1.0 / ((cols - 1).max(1) as f64);
    let inv_rows = 1.0 / ((rows - 1).max(1) as f64);
    let map_x = |gx: f64| -> f64 {
        let u = ((gx - 1.0) * inv_cols).clamp(0.0, 1.0);
        box_rect.x + u * box_rect.width
    };
    let map_y = |gy: f64| -> f64 {
        let v = ((gy - 1.0) * inv_rows).clamp(0.0, 1.0);
        box_rect.y + v * box_rect.height
    };

    let mut result = Vec::with_capacity(thresholds.len());

    for (li, &thr) in thresholds.iter().enumerate() {
        let t_frac = if thresholds.len() > 1 {
            li as f64 / (thresholds.len() - 1) as f64
        } else {
            1.0
        };
        let fill = contour_fill(palette_key, t_frac);

        let mut segments: Vec<([f64; 2], [f64; 2])> = Vec::new();
        for cy in 0..(p_rows - 1) {
            let row0 = cy * p_cols;
            let row1 = (cy + 1) * p_cols;
            for cx in 0..(p_cols - 1) {
                let tl = padded[row0 + cx];
                let tr = padded[row0 + cx + 1];
                let br = padded[row1 + cx + 1];
                let bl = padded[row1 + cx];

                let mask = (if tl >= thr { 8u8 } else { 0 })
                    | (if tr >= thr { 4u8 } else { 0 })
                    | (if br >= thr { 2u8 } else { 0 })
                    | (if bl >= thr { 1u8 } else { 0 });
                if mask == 0 || mask == 15 {
                    continue;
                }

                let cxf = cx as f64;
                let cyf = cy as f64;
                let top_pt = || [map_x(cxf + interp(tl, tr, thr)), map_y(cyf)];
                let right_pt = || [map_x(cxf + 1.0), map_y(cyf + interp(tr, br, thr))];
                let bottom_pt = || [map_x(cxf + interp(bl, br, thr)), map_y(cyf + 1.0)];
                let left_pt = || [map_x(cxf), map_y(cyf + interp(tl, bl, thr))];

                match mask {
                    1 => segments.push((bottom_pt(), left_pt())),
                    2 => segments.push((right_pt(), bottom_pt())),
                    3 => segments.push((right_pt(), left_pt())),
                    4 => segments.push((top_pt(), right_pt())),
                    5 => {
                        let avg = 0.25_f64 * (tl as f64 + tr as f64 + br as f64 + bl as f64);
                        if avg >= thr as f64 {
                            segments.push((top_pt(), left_pt()));
                            segments.push((bottom_pt(), right_pt()));
                        } else {
                            segments.push((top_pt(), right_pt()));
                            segments.push((bottom_pt(), left_pt()));
                        }
                    }
                    6 => segments.push((top_pt(), bottom_pt())),
                    7 => segments.push((top_pt(), left_pt())),
                    8 => segments.push((left_pt(), top_pt())),
                    9 => segments.push((bottom_pt(), top_pt())),
                    10 => {
                        let avg = 0.25_f64 * (tl as f64 + tr as f64 + br as f64 + bl as f64);
                        if avg >= thr as f64 {
                            segments.push((left_pt(), bottom_pt()));
                            segments.push((right_pt(), top_pt()));
                        } else {
                            segments.push((left_pt(), top_pt()));
                            segments.push((right_pt(), bottom_pt()));
                        }
                    }
                    11 => segments.push((right_pt(), top_pt())),
                    12 => segments.push((left_pt(), right_pt())),
                    13 => segments.push((bottom_pt(), right_pt())),
                    14 => segments.push((left_pt(), bottom_pt())),
                    _ => {}
                }
            }
        }

        if segments.is_empty() {
            continue;
        }

        let mut start_map: HashMap<(i64, i64), Vec<usize>> = HashMap::with_capacity(segments.len());
        for (i, seg) in segments.iter().enumerate() {
            start_map.entry(v_key(seg.0)).or_default().push(i);
        }

        let mut used = vec![false; segments.len()];
        let mut path_str = String::new();

        for i in 0..segments.len() {
            if used[i] {
                continue;
            }
            used[i] = true;
            let mut ring = vec![segments[i].0, segments[i].1];
            let start_key = v_key(ring[0]);
            let mut cur_pt = segments[i].1;
            let mut guard = 0usize;

            while guard < segments.len() + 2 {
                guard += 1;
                let cur_key = v_key(cur_pt);
                if cur_key == start_key {
                    break;
                }
                let Some(bucket) = start_map.get(&cur_key) else {
                    break;
                };
                let mut next_idx = None;
                for &idx in bucket {
                    if !used[idx] {
                        next_idx = Some(idx);
                        break;
                    }
                }
                let Some(ni) = next_idx else {
                    break;
                };
                used[ni] = true;
                cur_pt = segments[ni].1;
                ring.push(cur_pt);
            }

            if ring.len() >= 3 && v_key(ring[0]) == v_key(*ring.last().unwrap()) {
                ring.pop();
            }
            if ring.len() < 3 {
                continue;
            }
            let simp = simplify_closed_ring(&ring, 0.35);
            if simp.len() < 3
                || !simp.iter().all(|p| p[0].is_finite() && p[1].is_finite())
            {
                continue;
            }
            let area = ring_abs_area(&simp);
            if !area.is_finite() || area < 0.45 {
                continue;
            }
            path_str.push('M');
            path_str.push_str(&fmt_coord(simp[0][0]));
            path_str.push(' ');
            path_str.push_str(&fmt_coord(simp[0][1]));
            for pt in &simp[1..] {
                path_str.push('L');
                path_str.push_str(&fmt_coord(pt[0]));
                path_str.push(' ');
                path_str.push_str(&fmt_coord(pt[1]));
            }
            path_str.push('Z');
        }

        if !path_str.is_empty() {
            result.push(ContourPath {
                level: li,
                threshold: thr as f64,
                fill,
                d: path_str,
            });
        }
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_peak_grid(cols: usize, rows: usize) -> Vec<f32> {
        let mut grid = vec![0.0_f32; cols * rows];
        let cx = (cols as f32) * 0.5;
        let cy = (rows as f32) * 0.5;
        for r in 0..rows {
            for c in 0..cols {
                let dx = (c as f32 - cx) / 5.0;
                let dy = (r as f32 - cy) / 4.0;
                grid[r * cols + c] = (-0.5 * (dx * dx + dy * dy)).exp();
            }
        }
        grid
    }

    fn default_box() -> ContourBox {
        ContourBox {
            x: 10.0,
            y: 20.0,
            width: 200.0,
            height: 100.0,
        }
    }

    #[test]
    fn checked_mul_overflow_and_invalid_inputs_return_empty() {
        let grid = vec![0.5_f32; 16];
        let b = default_box();

        // cols * rows overflow must not panic
        assert!(generate_spectrogram_contours(&grid, usize::MAX, 2, b, 4, "bw").is_empty());
        assert!(generate_spectrogram_contours(&grid, (usize::MAX / 2) + 1, 2, b, 4, "bw").is_empty());
        // cols + 2 overflow must not panic
        assert!(generate_spectrogram_contours(&grid, usize::MAX - 1, 2, b, 4, "bw").is_empty());
        // grid shorter than cols * rows
        assert!(generate_spectrogram_contours(&grid, 5, 5, b, 4, "bw").is_empty());
        // levels == 0 returns empty
        assert!(generate_spectrogram_contours(&grid, 4, 4, b, 0, "bw").is_empty());

        // Non-finite or non-positive ContourBox fields return empty
        for bad_box in [
            ContourBox { x: f64::NAN, ..b },
            ContourBox { y: f64::INFINITY, ..b },
            ContourBox { width: f64::NAN, ..b },
            ContourBox { height: f64::INFINITY, ..b },
            ContourBox { width: 0.0, ..b },
            ContourBox { height: -5.0, ..b },
        ] {
            assert!(generate_spectrogram_contours(&grid, 4, 4, bad_box, 4, "bw").is_empty());
        }
    }

    #[test]
    fn nan_and_inf_values_never_leak_into_svg_paths() {
        let cols = 24;
        let rows = 20;
        let mut grid = sample_peak_grid(cols, rows);
        grid[0] = f32::NAN;
        grid[cols + 1] = f32::INFINITY;
        grid[2 * cols + 2] = f32::NEG_INFINITY;

        let paths = generate_spectrogram_contours(&grid, cols, rows, default_box(), 5, "viridis");
        assert!(!paths.is_empty());
        for p in &paths {
            assert!(!p.d.contains("NaN"));
            assert!(!p.d.contains("inf"));
            assert!(!p.d.contains("Inf"));
            assert!(p.threshold.is_finite());
        }

        let all_nan = vec![f32::NAN; cols * rows];
        assert!(
            generate_spectrogram_contours(&all_nan, cols, rows, default_box(), 4, "bw").is_empty()
        );
    }

    #[test]
    fn arbitrary_positive_levels_are_supported() {
        let cols = 32;
        let rows = 24;
        let grid = sample_peak_grid(cols, rows);
        let b = default_box();

        for levels in [1usize, 2, 3, 5, 7, 10] {
            let paths = generate_spectrogram_contours(&grid, cols, rows, b, levels, "warm");
            assert_eq!(
                paths.len(),
                levels,
                "expected {levels} contour levels for full [0,1] peak grid"
            );
            for w in paths.windows(2) {
                assert!(w[0].threshold < w[1].threshold);
            }
        }
    }

    #[test]
    fn palettes_are_distinct_and_interpolated() {
        let cols = 32;
        let rows = 24;
        let grid = sample_peak_grid(cols, rows);
        let b = default_box();

        let bw = generate_spectrogram_contours(&grid, cols, rows, b, 5, "bw");
        let gray = generate_spectrogram_contours(&grid, cols, rows, b, 5, "Gray");
        let warm = generate_spectrogram_contours(&grid, cols, rows, b, 5, "warm");
        let cool = generate_spectrogram_contours(&grid, cols, rows, b, 5, "cool");
        let ice = generate_spectrogram_contours(&grid, cols, rows, b, 5, "ICE");
        let viridis = generate_spectrogram_contours(&grid, cols, rows, b, 5, "Viridis");
        let inferno = generate_spectrogram_contours(&grid, cols, rows, b, 5, "inferno");
        let magma = generate_spectrogram_contours(&grid, cols, rows, b, 5, "magma");

        assert_eq!(cool, ice);

        let fills = |v: &[ContourPath]| -> Vec<String> { v.iter().map(|p| p.fill.clone()).collect() };
        assert_ne!(fills(&bw), fills(&warm));
        assert_ne!(fills(&warm), fills(&cool));
        assert_ne!(fills(&cool), fills(&viridis));
        assert_ne!(fills(&viridis), fills(&inferno));
        assert_ne!(fills(&inferno), fills(&magma));

        for p in bw.iter().chain(gray.iter()) {
            let inner = p
                .fill
                .strip_prefix("rgb(")
                .and_then(|s| s.strip_suffix(')'))
                .unwrap();
            let rgb: Vec<u8> = inner.split(',').map(|c| c.parse::<u8>().unwrap()).collect();
            assert_eq!(rgb.len(), 3);
            assert_eq!(rgb[0], rgb[1]);
            assert_eq!(rgb[1], rgb[2]);
        }
    }
}
