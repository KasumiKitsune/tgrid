use crate::model::{ContourBox, ContourPath};
use std::collections::HashMap;

#[inline]
fn point_dist_metric(a: [f64; 2], b: [f64; 2]) -> f64 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    if !dx.is_finite() || !dy.is_finite() {
        return 0.0;
    }
    dx.hypot(dy)
}

#[inline]
fn point_seg_dist(pt: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let px = pt[0] - a[0];
    let py = pt[1] - a[1];
    if !dx.is_finite() || !dy.is_finite() || !px.is_finite() || !py.is_finite() {
        return 0.0;
    }
    let scale = dx.abs().max(dy.abs()).max(px.abs()).max(py.abs());
    if scale <= 1e-30 {
        return 0.0;
    }
    // Scale-normalized projection prevents dx*dx + dy*dy overflow on huge box_rect coordinates
    let ndx = dx / scale;
    let ndy = dy / scale;
    let npx = px / scale;
    let npy = py / scale;
    let len_sq = ndx * ndx + ndy * ndy;
    if len_sq < 1e-18 {
        npx.hypot(npy) * scale
    } else {
        let t = ((npx * ndx + npy * ndy) / len_sq).clamp(0.0, 1.0);
        let cx = npx - t * ndx;
        let cy = npy - t * ndy;
        cx.hypot(cy) * scale
    }
}

fn rdp_open_chain(pts: &[[f64; 2]], eps: f64) -> Vec<[f64; 2]> {
    let n = pts.len();
    if n <= 2 || !eps.is_finite() || eps <= 0.0 {
        return pts.to_vec();
    }
    let mut keep = vec![false; n];
    keep[0] = true;
    keep[n - 1] = true;
    let mut stack = vec![(0usize, n - 1)];

    while let Some((a, b)) = stack.pop() {
        if b <= a + 1 {
            continue;
        }
        let mut max_d = -1.0_f64;
        let mut max_idx: Option<usize> = None;
        for (i, &pt) in pts.iter().enumerate().take(b).skip(a + 1) {
            let d = point_seg_dist(pt, pts[a], pts[b]);
            if d > max_d {
                max_d = d;
                max_idx = Some(i);
            }
        }
        if let Some(mid) = max_idx {
            if max_d > eps {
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

fn find_antipodal_pair(pts: &[[f64; 2]]) -> (usize, usize, f64) {
    let n = pts.len();
    let mut best_a = 0usize;
    let mut best_b = n / 2;
    let mut best_d = -1.0_f64;

    if n <= 512 {
        for i in 0..n {
            for j in (i + 1)..n {
                let d = point_dist_metric(pts[i], pts[j]);
                if d > best_d {
                    best_d = d;
                    best_a = i;
                    best_b = j;
                }
            }
        }
    } else {
        // 8-direction extreme vertices + double farthest-point sweep for O(N) large rings
        let mut seeds = Vec::with_capacity(12);
        seeds.push(0usize);
        let dirs: [[f64; 2]; 4] = [[1.0, 0.0], [0.0, 1.0], [1.0, 1.0], [1.0, -1.0]];
        for [ux, uy] in dirs {
            let mut min_i = 0usize;
            let mut max_i = 0usize;
            let mut min_v = f64::INFINITY;
            let mut max_v = f64::NEG_INFINITY;
            for (i, p) in pts.iter().enumerate() {
                let proj = p[0] * ux + p[1] * uy;
                if proj < min_v {
                    min_v = proj;
                    min_i = i;
                }
                if proj > max_v {
                    max_v = proj;
                    max_i = i;
                }
            }
            seeds.push(min_i);
            seeds.push(max_i);
        }
        seeds.sort_unstable();
        seeds.dedup();

        let mut far_from_0 = 0usize;
        for &s in &seeds {
            for (j, &pj) in pts.iter().enumerate() {
                let d = point_dist_metric(pts[s], pj);
                if d > best_d {
                    best_d = d;
                    best_a = s.min(j);
                    best_b = s.max(j);
                }
                if s == 0 && d >= point_dist_metric(pts[0], pts[far_from_0]) {
                    far_from_0 = j;
                }
            }
        }
        for (j, &pj) in pts.iter().enumerate() {
            let d = point_dist_metric(pts[far_from_0], pj);
            if d > best_d {
                best_d = d;
                best_a = far_from_0.min(j);
                best_b = far_from_0.max(j);
            }
        }
    }

    (best_a.min(best_b), best_a.max(best_b), best_d)
}

/// Simplify a closed polygon ring by splitting at the farthest antipodal vertex pair `(idx_a, idx_b)`,
/// simplifying each half-chain independently with RDP (so the arbitrary scan-order seam `pts[0]` is
/// never artificially pinned), and rescuing apex vertices if a flat/narrow ring would collapse to 2 points.
fn simplify_closed_ring(raw_pts: &[[f64; 2]], eps: f64) -> Vec<[f64; 2]> {
    if raw_pts.is_empty() {
        return Vec::new();
    }
    let pts = if raw_pts.len() >= 2
        && point_dist_metric(raw_pts[0], raw_pts[raw_pts.len() - 1]) <= 1e-9
    {
        &raw_pts[..raw_pts.len() - 1]
    } else {
        raw_pts
    };
    let n = pts.len();
    if n <= 3 || !eps.is_finite() || eps <= 0.0 {
        return pts.to_vec();
    }

    let (idx_a, idx_b, diam) = find_antipodal_pair(pts);
    if diam <= 1e-12 || idx_a == idx_b {
        return Vec::new();
    }

    let chain1: Vec<[f64; 2]> = pts[idx_a..=idx_b].to_vec();
    let mut chain2: Vec<[f64; 2]> = Vec::with_capacity(n - (idx_b - idx_a) + 1);
    chain2.extend_from_slice(&pts[idx_b..n]);
    chain2.extend_from_slice(&pts[..=idx_a]);

    let mut simp1 = rdp_open_chain(&chain1, eps);
    let mut simp2 = rdp_open_chain(&chain2, eps);

    // Rescue flat/narrow rings (where max deviation from diameter chord <= eps on both halves)
    // from collapsing to a degenerate 2-point segment `[pts[idx_a], pts[idx_b]]`.
    if simp1.len() + simp2.len() < 5 {
        let best_interior = |chain: &[[f64; 2]]| -> Option<(usize, f64)> {
            if chain.len() <= 2 {
                return None;
            }
            let mut best_i = None;
            let mut best_d = -1.0_f64;
            for (i, &p) in chain.iter().enumerate().take(chain.len() - 1).skip(1) {
                let d = point_seg_dist(p, chain[0], chain[chain.len() - 1]);
                if d > best_d {
                    best_d = d;
                    best_i = Some(i);
                }
            }
            best_i.map(|i| (i, best_d))
        };

        let cand1 = best_interior(&chain1);
        let cand2 = best_interior(&chain2);
        match (cand1, cand2) {
            (Some((i1, d1)), Some((i2, d2))) if d1 > 1e-12 && d2 > 1e-12 => {
                if simp1.len() == 2 {
                    simp1.insert(1, chain1[i1]);
                }
                if simp2.len() == 2 {
                    simp2.insert(1, chain2[i2]);
                }
            }
            (Some((i1, d1)), Some((i2, d2))) => {
                if d1 >= d2 && d1 > 1e-12 && simp1.len() == 2 {
                    simp1.insert(1, chain1[i1]);
                } else if d2 > 1e-12 && simp2.len() == 2 {
                    simp2.insert(1, chain2[i2]);
                }
            }
            (Some((i1, d1)), None) if d1 > 1e-12 && simp1.len() == 2 => {
                simp1.insert(1, chain1[i1]);
            }
            (None, Some((i2, d2))) if d2 > 1e-12 && simp2.len() == 2 => {
                simp2.insert(1, chain2[i2]);
            }
            _ => {}
        }
    }

    let mut out = Vec::with_capacity(simp1.len() + simp2.len() - 2);
    out.extend_from_slice(&simp1[..simp1.len() - 1]);
    out.extend_from_slice(&simp2[..simp2.len() - 1]);
    out
}

/// Origin-shifted polygon area (`0.5 * |sum (p_i - p_0) x (p_{i+1} - p_0)|`) to prevent
/// floating-point cancellation and `p[0] * q[1]` overflow when `box_rect.x` / `box_rect.y` are large.
fn ring_abs_area(pts: &[[f64; 2]]) -> f64 {
    let n = pts.len();
    if n < 3 {
        return 0.0;
    }
    let x0 = pts[0][0];
    let y0 = pts[0][1];
    let mut a = 0.0_f64;
    for i in 1..(n - 1) {
        let ax = pts[i][0] - x0;
        let ay = pts[i][1] - y0;
        let bx = pts[i + 1][0] - x0;
        let by = pts[i + 1][1] - y0;
        a += ax * by - bx * ay;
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

/// Grid-space vertex key independent of `box_rect` scale/offset so extreme `box_rect` coordinates
/// never overflow `i64` or collapse distinct Marching Squares edge crossings.
#[inline]
fn g_key(gp: [f64; 2]) -> Option<(i64, i64)> {
    let kx = (gp[0] * 16384.0).round();
    let ky = (gp[1] * 16384.0).round();
    if !kx.is_finite()
        || !ky.is_finite()
        || kx < (i64::MIN as f64) * 0.5
        || kx > (i64::MAX as f64) * 0.5
        || ky < (i64::MIN as f64) * 0.5
        || ky > (i64::MAX as f64) * 0.5
    {
        return None;
    }
    Some((kx as i64, ky as i64))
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

#[derive(Clone, Copy)]
struct GridSegment {
    start_key: (i64, i64),
    end_key: (i64, i64),
    p0: [f64; 2],
    p1: [f64; 2],
}

/// Format a traced chain into SVG path commands, emitting `'Z'` ONLY when `is_closed` is true.
fn append_svg_subpath(path_str: &mut String, pts: &[[f64; 2]], is_closed: bool) {
    let min_pts = if is_closed { 3 } else { 2 };
    if pts.len() < min_pts || !pts.iter().all(|p| p[0].is_finite() && p[1].is_finite()) {
        return;
    }
    path_str.push('M');
    path_str.push_str(&fmt_coord(pts[0][0]));
    path_str.push(' ');
    path_str.push_str(&fmt_coord(pts[0][1]));
    for pt in &pts[1..] {
        path_str.push('L');
        path_str.push_str(&fmt_coord(pt[0]));
        path_str.push(' ');
        path_str.push_str(&fmt_coord(pt[1]));
    }
    if is_closed {
        path_str.push('Z');
    }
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

    // Guard extreme box_rect coordinates where x + width, y + height, or area computation overflows f64
    let x_max = box_rect.x + box_rect.width;
    let y_max = box_rect.y + box_rect.height;
    let box_area = box_rect.width * box_rect.height;
    if !x_max.is_finite() || !y_max.is_finite() || !box_area.is_finite() {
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
    let map_pt = |gp: [f64; 2]| -> [f64; 2] {
        let u = ((gp[0] - 1.0) * inv_cols).clamp(0.0, 1.0);
        let v = ((gp[1] - 1.0) * inv_rows).clamp(0.0, 1.0);
        [
            box_rect.x + u * box_rect.width,
            box_rect.y + v * box_rect.height,
        ]
    };

    let mut result = Vec::with_capacity(thresholds.len());

    for (li, &thr) in thresholds.iter().enumerate() {
        let t_frac = if thresholds.len() > 1 {
            li as f64 / (thresholds.len() - 1) as f64
        } else {
            1.0
        };
        let fill = contour_fill(palette_key, t_frac);

        let mut segments: Vec<GridSegment> = Vec::new();
        let mut push_seg = |g0: [f64; 2], g1: [f64; 2]| {
            if let (Some(start_key), Some(end_key)) = (g_key(g0), g_key(g1)) {
                let p0 = map_pt(g0);
                let p1 = map_pt(g1);
                if p0[0].is_finite() && p0[1].is_finite() && p1[0].is_finite() && p1[1].is_finite()
                {
                    segments.push(GridSegment {
                        start_key,
                        end_key,
                        p0,
                        p1,
                    });
                }
            }
        };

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
                let top_g = || [cxf + interp(tl, tr, thr), cyf];
                let right_g = || [cxf + 1.0, cyf + interp(tr, br, thr)];
                let bottom_g = || [cxf + interp(bl, br, thr), cyf + 1.0];
                let left_g = || [cxf, cyf + interp(tl, bl, thr)];

                match mask {
                    1 => push_seg(bottom_g(), left_g()),
                    2 => push_seg(right_g(), bottom_g()),
                    3 => push_seg(right_g(), left_g()),
                    4 => push_seg(top_g(), right_g()),
                    5 => {
                        let avg = 0.25_f64 * (tl as f64 + tr as f64 + br as f64 + bl as f64);
                        if avg >= thr as f64 {
                            push_seg(top_g(), left_g());
                            push_seg(bottom_g(), right_g());
                        } else {
                            push_seg(top_g(), right_g());
                            push_seg(bottom_g(), left_g());
                        }
                    }
                    6 => push_seg(top_g(), bottom_g()),
                    7 => push_seg(top_g(), left_g()),
                    8 => push_seg(left_g(), top_g()),
                    9 => push_seg(bottom_g(), top_g()),
                    10 => {
                        let avg = 0.25_f64 * (tl as f64 + tr as f64 + br as f64 + bl as f64);
                        if avg >= thr as f64 {
                            push_seg(left_g(), bottom_g());
                            push_seg(right_g(), top_g());
                        } else {
                            push_seg(left_g(), top_g());
                            push_seg(right_g(), bottom_g());
                        }
                    }
                    11 => push_seg(right_g(), top_g()),
                    12 => push_seg(left_g(), right_g()),
                    13 => push_seg(bottom_g(), right_g()),
                    14 => push_seg(left_g(), bottom_g()),
                    _ => {}
                }
            }
        }

        if segments.is_empty() {
            continue;
        }

        let mut start_map: HashMap<(i64, i64), Vec<usize>> = HashMap::with_capacity(segments.len());
        for (i, seg) in segments.iter().enumerate() {
            start_map.entry(seg.start_key).or_default().push(i);
        }

        let mut used = vec![false; segments.len()];
        let mut path_str = String::new();

        for i in 0..segments.len() {
            if used[i] {
                continue;
            }
            used[i] = true;
            let mut chain = vec![segments[i].p0, segments[i].p1];
            let start_key = segments[i].start_key;
            let mut cur_key = segments[i].end_key;
            let mut is_closed = cur_key == start_key;
            let mut guard = 0usize;

            while !is_closed && guard < segments.len() + 2 {
                guard += 1;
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
                chain.push(segments[ni].p1);
                cur_key = segments[ni].end_key;
                if cur_key == start_key {
                    is_closed = true;
                    break;
                }
            }

            if is_closed {
                if chain.len() >= 3 {
                    chain.pop(); // remove duplicate closing vertex
                }
                if chain.len() < 3 {
                    continue;
                }
                let simp = simplify_closed_ring(&chain, 0.35);
                if simp.len() < 3 || !simp.iter().all(|p| p[0].is_finite() && p[1].is_finite()) {
                    continue;
                }
                let area = ring_abs_area(&simp);
                if !area.is_finite() || area < 0.45 {
                    continue;
                }
                append_svg_subpath(&mut path_str, &simp, true);
            } else {
                let simp = rdp_open_chain(&chain, 0.35);
                if simp.len() < 2
                    || point_dist_metric(simp[0], simp[simp.len() - 1]) < 1.0
                {
                    continue;
                }
                append_svg_subpath(&mut path_str, &simp, false);
            }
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

        // Non-finite, non-positive, or overflowing ContourBox fields return empty without panic
        for bad_box in [
            ContourBox { x: f64::NAN, ..b },
            ContourBox { y: f64::INFINITY, ..b },
            ContourBox { width: f64::NAN, ..b },
            ContourBox { height: f64::INFINITY, ..b },
            ContourBox { width: 0.0, ..b },
            ContourBox { height: -5.0, ..b },
            ContourBox {
                x: f64::MAX,
                width: f64::MAX,
                ..b
            },
            ContourBox {
                x: 0.0,
                y: 0.0,
                width: 1e200,
                height: 1e200,
            },
        ] {
            assert!(generate_spectrogram_contours(&grid, 4, 4, bad_box, 4, "bw").is_empty());
        }
    }

    #[test]
    fn simplify_closed_ring_eliminates_collinear_seam_and_rescues_flat_rings() {
        // 1. Square with an artificial collinear seam at pts[0] = (5, 0) and pts[n-1] = (2, 0):
        //    Antipodal split must NOT pin pts[0] or pts[n-1]; only the 4 true corners survive!
        let square_with_seam = [
            [5.0, 0.0],
            [10.0, 0.0],
            [10.0, 10.0],
            [0.0, 10.0],
            [0.0, 0.0],
            [2.0, 0.0],
        ];
        let simp = simplify_closed_ring(&square_with_seam, 0.35);
        assert_eq!(simp.len(), 4, "collinear seam points must be simplified away, got {simp:?}");
        assert!((ring_abs_area(&simp) - 100.0).abs() < 1e-9);

        // 2. Long flat diamond/ridge: width = 100, half-height = 0.25 (< eps = 0.35), area = 25.0 >> 0.45.
        //    Must NOT collapse to 2 points and be discarded!
        let flat_ring = [
            [0.0, 0.0],
            [25.0, 0.125],
            [50.0, 0.25],
            [75.0, 0.125],
            [100.0, 0.0],
            [75.0, -0.125],
            [50.0, -0.25],
            [25.0, -0.125],
        ];
        let simp_flat = simplify_closed_ring(&flat_ring, 0.35);
        assert!(
            simp_flat.len() >= 3,
            "flat high-area ring must not collapse to 2 points, got {simp_flat:?}"
        );
        assert!((ring_abs_area(&simp_flat) - 25.0).abs() < 1e-6);

        // 3. Open vs closed SVG subpath emission: 'Z' emitted ONLY when is_closed == true
        let mut open_svg = String::new();
        append_svg_subpath(&mut open_svg, &[[0.0, 0.0], [10.0, 5.0], [20.0, 0.0]], false);
        assert!(!open_svg.ends_with('Z'));

        let mut closed_svg = String::new();
        append_svg_subpath(&mut closed_svg, &[[0.0, 0.0], [10.0, 5.0], [20.0, 0.0]], true);
        assert!(closed_svg.ends_with('Z'));
    }

    #[test]
    fn large_offset_box_rect_preserves_contours_without_i64_key_collapse() {
        let cols = 24;
        let rows = 20;
        let grid = sample_peak_grid(cols, rows);
        // Large world offset (1e16 * 1000 would saturate i64::MAX under old world-space v_key!)
        let huge_offset_box = ContourBox {
            x: 1.0e16,
            y: -1.0e16,
            width: 200.0,
            height: 100.0,
        };
        let paths = generate_spectrogram_contours(&grid, cols, rows, huge_offset_box, 4, "bw");
        assert_eq!(
            paths.len(),
            4,
            "grid-space stitching + origin-shifted area must preserve contours at large offsets"
        );
        for p in &paths {
            assert!(p.d.starts_with('M') && p.d.ends_with('Z'));
            assert!(!p.d.contains("NaN") && !p.d.contains("inf"));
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
