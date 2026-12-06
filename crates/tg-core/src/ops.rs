use crate::model::{Interval, SliceOptions, TextGrid, Tier, TierDiagnostics, TierKind};

/// Non-mutating TextGrid tier-subsetting & time-domain slicing, preserving 1-based original tier indices.
///
/// Supports both two-sided (`t_min` + `t_max`) and single-sided (`t_min` only -> `t_max = tg.xmax`;
/// `t_max` only -> `t_min = tg.xmin`) slicing, rejects non-finite or inverted (`a >= b`) slice bounds,
/// enforces `tier.(xmin, xmax) == (a, b)` on sliced tiers, pads leading/interior/trailing blank
/// intervals for a continuous partition on `[a, b]`, and excludes degenerate `[b, b]` right-edge intervals.
pub fn slice_textgrid(tg: &TextGrid, opts: &SliceOptions) -> TextGrid {
    let base_min = if tg.xmin.is_finite() { tg.xmin } else { 0.0 };
    let base_max = if tg.xmax.is_finite() && tg.xmax >= base_min {
        tg.xmax
    } else {
        base_min
    };

    let (has_slice, t_min, t_max) = match (opts.t_min, opts.t_max) {
        (None, None) => (false, base_min, base_max),
        (opt_a, opt_b) => {
            let a = opt_a.unwrap_or(base_min);
            let b = opt_b.unwrap_or(base_max);
            if a.is_finite() && b.is_finite() && b > a {
                (true, a, b)
            } else {
                (false, base_min, base_max)
            }
        }
    };

    let selected: Vec<usize> = match &opts.tier_indices {
        Some(indices) if !indices.is_empty() => indices
            .iter()
            .copied()
            .filter(|&i| i < tg.tiers.len())
            .collect(),
        _ => (0..tg.tiers.len()).collect(),
    };

    let tiers = selected
        .into_iter()
        .map(|orig_idx| {
            let src = &tg.tiers[orig_idx];
            let (tier_xmin, tier_xmax) = if has_slice {
                (t_min, t_max)
            } else {
                let rmin = if src.xmin.is_finite() { src.xmin } else { t_min };
                let rmax = if src.xmax.is_finite() && src.xmax >= rmin {
                    src.xmax
                } else {
                    t_max.max(rmin)
                };
                (rmin, rmax)
            };

            match src.kind {
                TierKind::IntervalTier => {
                    let intervals = if !has_slice {
                        src.intervals
                            .iter()
                            .filter(|iv| {
                                iv.xmin.is_finite() && iv.xmax.is_finite() && iv.xmax >= iv.xmin
                            })
                            .cloned()
                            .collect()
                    } else {
                        slice_intervals_continuous(&src.intervals, t_min, t_max)
                    };

                    Tier {
                        kind: TierKind::IntervalTier,
                        name: src.name.clone(),
                        xmin: tier_xmin,
                        xmax: tier_xmax,
                        intervals,
                        points: Vec::new(),
                        display_num: Some(orig_idx + 1),
                    }
                }
                TierKind::TextTier => {
                    let points = src
                        .points
                        .iter()
                        .filter(|p| {
                            p.number.is_finite()
                                && (!has_slice || (p.number >= t_min && p.number <= t_max))
                        })
                        .cloned()
                        .collect();
                    Tier {
                        kind: TierKind::TextTier,
                        name: src.name.clone(),
                        xmin: tier_xmin,
                        xmax: tier_xmax,
                        intervals: Vec::new(),
                        points,
                        display_num: Some(orig_idx + 1),
                    }
                }
            }
        })
        .collect();

    TextGrid {
        name: tg.name.clone(),
        xmin: t_min,
        xmax: t_max,
        tiers,
    }
}

fn slice_intervals_continuous(src_intervals: &[Interval], a: f64, b: f64) -> Vec<Interval> {
    let mut clipped: Vec<Interval> = Vec::new();
    let mut already_sorted = true;
    for iv in src_intervals {
        if !iv.xmin.is_finite() || !iv.xmax.is_finite() || iv.xmax < iv.xmin {
            continue;
        }
        let next = if (iv.xmax - iv.xmin).abs() <= 1e-12 {
            // Preserve zero-duration point-intervals in [a, b), strictly excluding degenerate [b, b] at right edge
            if iv.xmin >= a && iv.xmin < b - 1e-12 {
                Some(Interval {
                    xmin: iv.xmin,
                    xmax: iv.xmin,
                    text: iv.text.clone(),
                })
            } else {
                None
            }
        } else if iv.xmax > a + 1e-12 && iv.xmin < b - 1e-12 {
            let ca = iv.xmin.max(a);
            let cb = iv.xmax.min(b);
            if cb > ca + 1e-12 {
                Some(Interval {
                    xmin: ca,
                    xmax: cb,
                    text: iv.text.clone(),
                })
            } else {
                None
            }
        } else {
            None
        };
        if let Some(item) = next {
            if already_sorted {
                if let Some(prev) = clipped.last() {
                    let ord = prev
                        .xmin
                        .total_cmp(&item.xmin)
                        .then_with(|| prev.xmax.total_cmp(&item.xmax));
                    if ord.is_gt() {
                        already_sorted = false;
                    }
                }
            }
            clipped.push(item);
        }
    }

    if !already_sorted {
        clipped.sort_by(|x, y| {
            x.xmin
                .total_cmp(&y.xmin)
                .then_with(|| x.xmax.total_cmp(&y.xmax))
        });
    }

    let mut out: Vec<Interval> = Vec::with_capacity(clipped.len() + 2);
    let mut cursor = a;

    for civ in clipped {
        if (civ.xmax - civ.xmin).abs() <= 1e-12 {
            if civ.xmin > cursor + 1e-9 {
                out.push(Interval {
                    xmin: cursor,
                    xmax: civ.xmin,
                    text: String::new(),
                });
                cursor = civ.xmin;
            }
            if (civ.xmin - cursor).abs() <= 1e-9 && cursor < b - 1e-12 {
                out.push(Interval {
                    xmin: cursor,
                    xmax: cursor,
                    text: civ.text,
                });
            }
        } else {
            if civ.xmin > cursor + 1e-9 {
                out.push(Interval {
                    xmin: cursor,
                    xmax: civ.xmin,
                    text: String::new(),
                });
                cursor = civ.xmin;
            }
            let eff_a = if civ.xmin > cursor { civ.xmin } else { cursor };
            if civ.xmax > eff_a + 1e-12 {
                out.push(Interval {
                    xmin: eff_a,
                    xmax: civ.xmax,
                    text: civ.text,
                });
                cursor = civ.xmax;
            }
        }
    }

    if out.is_empty() {
        out.push(Interval {
            xmin: a,
            xmax: b,
            text: String::new(),
        });
    } else if cursor < b - 1e-9 {
        out.push(Interval {
            xmin: cursor,
            xmax: b,
            text: String::new(),
        });
    } else if let Some(last) = out.last_mut() {
        if last.xmax > last.xmin {
            last.xmax = b;
        } else {
            out.push(Interval {
                xmin: cursor,
                xmax: b,
                text: String::new(),
            });
        }
    }

    out
}

/// Scans all tiers for structural issues: gaps, overlaps, zero-duration intervals, micro-segments (< 5ms),
/// inverted intervals, non-finite (`NaN`/`Inf`) coordinates, out-of-domain bounds, and `TextTier` point anomalies.
pub fn scan_diagnostics(tg: &TextGrid) -> Vec<TierDiagnostics> {
    const MICRO_THRESHOLD: f64 = 0.005 - 1e-9;
    let tg_finite = tg.xmin.is_finite() && tg.xmax.is_finite();
    let tg_domain_ok = tg_finite && tg.xmax >= tg.xmin - 1e-9;

    tg.tiers
        .iter()
        .enumerate()
        .map(|(tier_index, tier)| {
            let mut gap_count = 0usize;
            let mut overlap_count = 0usize;
            let mut zero_duration_count = 0usize;
            let mut micro_segment_count = 0usize;

            let tier_finite = tier.xmin.is_finite() && tier.xmax.is_finite();
            let tier_inverted = tier_finite && tier.xmax < tier.xmin - 1e-9;
            let tier_domain_ok = tier_finite && !tier_inverted;

            let mut out_of_domain = !tg_domain_ok
                || !tier_domain_ok
                || (tier.xmin - tg.xmin).abs() > 1e-9
                || (tier.xmax - tg.xmax).abs() > 1e-9;

            if !tier_finite {
                zero_duration_count += 1;
            } else if tier_inverted {
                overlap_count += 1;
            }

            match tier.kind {
                TierKind::IntervalTier => {
                    if tier.intervals.is_empty() {
                        if tier_domain_ok && tier.xmax > tier.xmin + 1e-9 {
                            gap_count += 1;
                        }
                    } else {
                        let mut seen_finite = false;
                        let mut max_xmax = f64::NEG_INFINITY;

                        for iv in &tier.intervals {
                            if !iv.xmin.is_finite() || !iv.xmax.is_finite() {
                                out_of_domain = true;
                                zero_duration_count += 1;
                                continue;
                            }

                            if tier_domain_ok
                                && (iv.xmin < tier.xmin - 1e-9
                                    || iv.xmax > tier.xmax + 1e-9
                                    || iv.xmax < tier.xmin - 1e-9
                                    || iv.xmin > tier.xmax + 1e-9)
                            {
                                out_of_domain = true;
                            }

                            let dur = iv.xmax - iv.xmin;
                            if dur < -1e-12 {
                                overlap_count += 1;
                            } else if dur <= 1e-12 {
                                zero_duration_count += 1;
                            } else if dur < MICRO_THRESHOLD {
                                micro_segment_count += 1;
                            }

                            let iv_lo = iv.xmin.min(iv.xmax);
                            let iv_hi = iv.xmax.max(iv.xmin);
                            if !seen_finite {
                                if tier_domain_ok && iv_lo > tier.xmin + 1e-9 {
                                    gap_count += 1;
                                }
                                seen_finite = true;
                                max_xmax = iv_hi;
                            } else {
                                let diff = iv.xmin - max_xmax;
                                if diff > 1e-9 {
                                    gap_count += 1;
                                } else if diff < -1e-9 {
                                    overlap_count += 1;
                                }
                                if iv_hi > max_xmax {
                                    max_xmax = iv_hi;
                                }
                            }
                        }

                        if seen_finite && tier_domain_ok && max_xmax < tier.xmax - 1e-9 {
                            gap_count += 1;
                        }
                    }
                }
                TierKind::TextTier => {
                    #[inline]
                    fn f64_to_ord(v: f64) -> u64 {
                        let norm = if v == 0.0 { 0.0 } else { v };
                        let bits = norm.to_bits();
                        if (bits >> 63) != 0 {
                            !bits
                        } else {
                            bits ^ (1u64 << 63)
                        }
                    }

                    let mut max_t: Option<f64> = None;
                    let mut seen_set: Option<std::collections::BTreeSet<u64>> = None;

                    for (idx, pt) in tier.points.iter().enumerate() {
                        if !pt.number.is_finite() {
                            out_of_domain = true;
                            zero_duration_count += 1;
                            continue;
                        }
                        if tier_domain_ok
                            && (pt.number < tier.xmin - 1e-9 || pt.number > tier.xmax + 1e-9)
                        {
                            out_of_domain = true;
                        }

                        if let Some(ref mut set) = seen_set {
                            let lo = f64_to_ord(pt.number - 1e-12);
                            let hi = f64_to_ord(pt.number + 1e-12);
                            let is_dup = set.range(lo..=hi).next().is_some();
                            if is_dup {
                                overlap_count += 1;
                                zero_duration_count += 1;
                            } else {
                                if let Some(prev_max) = max_t {
                                    if pt.number < prev_max - 1e-12 {
                                        overlap_count += 1;
                                    }
                                }
                                set.insert(f64_to_ord(pt.number));
                            }
                            max_t = Some(max_t.map_or(pt.number, |m| m.max(pt.number)));
                        } else if let Some(prev_max) = max_t {
                            if pt.number > prev_max + 1e-12 {
                                max_t = Some(pt.number);
                            } else if (pt.number - prev_max).abs() <= 1e-12 {
                                overlap_count += 1;
                                zero_duration_count += 1;
                                if pt.number > prev_max {
                                    max_t = Some(pt.number);
                                }
                            } else {
                                // First out-of-order point: promote to O(N log N) ordered set
                                let mut set = std::collections::BTreeSet::new();
                                for prev_pt in &tier.points[..idx] {
                                    if prev_pt.number.is_finite() {
                                        set.insert(f64_to_ord(prev_pt.number));
                                    }
                                }
                                let lo = f64_to_ord(pt.number - 1e-12);
                                let hi = f64_to_ord(pt.number + 1e-12);
                                let is_dup = set.range(lo..=hi).next().is_some();
                                if is_dup {
                                    overlap_count += 1;
                                    zero_duration_count += 1;
                                } else {
                                    overlap_count += 1;
                                    set.insert(f64_to_ord(pt.number));
                                }
                                seen_set = Some(set);
                            }
                        } else {
                            max_t = Some(pt.number);
                        }
                    }
                }
            }

            TierDiagnostics {
                tier_index,
                gap_count,
                overlap_count,
                zero_duration_count,
                micro_segment_count,
                out_of_domain,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::TextPoint;

    fn sample_tg() -> TextGrid {
        TextGrid {
            name: "sample".into(),
            xmin: 0.0,
            xmax: 4.0,
            tiers: vec![
                Tier {
                    kind: TierKind::IntervalTier,
                    name: "words".into(),
                    xmin: 0.5, // intentionally narrower than tg domain
                    xmax: 3.5,
                    intervals: vec![
                        Interval {
                            xmin: 1.0,
                            xmax: 2.0,
                            text: "hello".into(),
                        },
                        Interval {
                            xmin: 2.5,
                            xmax: 2.5,
                            text: "zero_at_cut".into(),
                        },
                        Interval {
                            xmin: 2.5,
                            xmax: 3.5,
                            text: "world".into(),
                        },
                    ],
                    points: vec![],
                    display_num: None,
                },
                Tier {
                    kind: TierKind::TextTier,
                    name: "tones".into(),
                    xmin: 0.5,
                    xmax: 3.5,
                    intervals: vec![],
                    points: vec![
                        TextPoint {
                            number: 0.2,
                            mark: "L".into(),
                        },
                        TextPoint {
                            number: 1.5,
                            mark: "H*".into(),
                        },
                        TextPoint {
                            number: 3.2,
                            mark: "L%".into(),
                        },
                    ],
                    display_num: None,
                },
            ],
        }
    }

    #[test]
    fn slice_textgrid_single_sided_continuous_padding_and_excludes_right_edge_zero() {
        let tg = sample_tg();

        // 1. Two-sided slice [0.5, 2.5]:
        //    - all sliced tiers must have exact domain (0.5, 2.5)
        //    - leading blank [0.5, 1.0], "hello" [1.0, 2.0], trailing blank [2.0, 2.5]
        //    - degenerate [2.5, 2.5] at right boundary b = 2.5 MUST be excluded!
        let s_both = slice_textgrid(
            &tg,
            &SliceOptions {
                tier_indices: None,
                t_min: Some(0.5),
                t_max: Some(2.5),
            },
        );
        assert_eq!((s_both.xmin, s_both.xmax), (0.5, 2.5));
        for tier in &s_both.tiers {
            assert_eq!((tier.xmin, tier.xmax), (0.5, 2.5));
        }
        let ivs = &s_both.tiers[0].intervals;
        assert_eq!(ivs.len(), 3);
        assert_eq!((ivs[0].xmin, ivs[0].xmax, ivs[0].text.as_str()), (0.5, 1.0, ""));
        assert_eq!((ivs[1].xmin, ivs[1].xmax, ivs[1].text.as_str()), (1.0, 2.0, "hello"));
        assert_eq!((ivs[2].xmin, ivs[2].xmax, ivs[2].text.as_str()), (2.0, 2.5, ""));
        assert!(
            ivs.iter().all(|iv| !(iv.xmin == 2.5 && iv.xmax == 2.5)),
            "degenerate [b, b] interval at right slice boundary must be excluded"
        );
        // Sliced TextGrid must pass scan_diagnostics with 0 gaps/overlaps/OOD
        let diags = scan_diagnostics(&s_both);
        assert_eq!(diags[0].gap_count, 0);
        assert_eq!(diags[0].overlap_count, 0);
        assert!(!diags[0].out_of_domain);

        // 2. Single-sided t_min only (t_max defaults to tg.xmax = 4.0)
        let s_min_only = slice_textgrid(
            &tg,
            &SliceOptions {
                tier_indices: None,
                t_min: Some(1.5),
                t_max: None,
            },
        );
        assert_eq!((s_min_only.xmin, s_min_only.xmax), (1.5, 4.0));
        assert_eq!((s_min_only.tiers[0].xmin, s_min_only.tiers[0].xmax), (1.5, 4.0));
        assert_eq!((s_min_only.tiers[1].xmin, s_min_only.tiers[1].xmax), (1.5, 4.0));
        assert_eq!(s_min_only.tiers[0].intervals.first().unwrap().xmin, 1.5);
        assert_eq!(s_min_only.tiers[0].intervals.last().unwrap().xmax, 4.0);
        assert_eq!(s_min_only.tiers[1].points.len(), 2); // 1.5 and 3.2

        // 3. Single-sided t_max only (t_min defaults to tg.xmin = 0.0)
        let s_max_only = slice_textgrid(
            &tg,
            &SliceOptions {
                tier_indices: None,
                t_min: None,
                t_max: Some(1.8),
            },
        );
        assert_eq!((s_max_only.xmin, s_max_only.xmax), (0.0, 1.8));
        assert_eq!((s_max_only.tiers[0].xmin, s_max_only.tiers[0].xmax), (0.0, 1.8));
        assert_eq!(s_max_only.tiers[0].intervals.first().unwrap().xmin, 0.0);
        assert_eq!(s_max_only.tiers[0].intervals.last().unwrap().xmax, 1.8);
        assert_eq!(s_max_only.tiers[1].points.len(), 2); // 0.2 and 1.5

        // 4. Reject non-finite or inverted (a >= b) slice bounds gracefully
        for bad_opts in [
            SliceOptions {
                tier_indices: None,
                t_min: Some(f64::NAN),
                t_max: Some(2.0),
            },
            SliceOptions {
                tier_indices: None,
                t_min: Some(1.0),
                t_max: Some(f64::INFINITY),
            },
            SliceOptions {
                tier_indices: None,
                t_min: Some(3.0),
                t_max: Some(1.0),
            },
            SliceOptions {
                tier_indices: None,
                t_min: Some(5.0), // > tg.xmax (4.0)
                t_max: None,
            },
        ] {
            let safe = slice_textgrid(&tg, &bad_opts);
            assert!(safe.xmin.is_finite() && safe.xmax.is_finite());
            assert!(safe.xmin <= safe.xmax);
            for t in &safe.tiers {
                assert!(t.xmin.is_finite() && t.xmax.is_finite() && t.xmin <= t.xmax);
            }
        }
    }

    #[test]
    fn scan_diagnostics_catches_nan_inf_inverted_intervals_and_texttier_anomalies() {
        let tg = TextGrid {
            name: "diag_torture".into(),
            xmin: 0.0,
            xmax: 3.0,
            tiers: vec![
                // Tier 0: NaN tier domain
                Tier {
                    kind: TierKind::IntervalTier,
                    name: "nan_domain".into(),
                    xmin: f64::NAN,
                    xmax: 3.0,
                    intervals: vec![Interval {
                        xmin: 0.0,
                        xmax: 3.0,
                        text: "ok".into(),
                    }],
                    points: vec![],
                    display_num: None,
                },
                // Tier 1: Interval exceeding tier domain + inverted interval + NaN interval
                Tier {
                    kind: TierKind::IntervalTier,
                    name: "bad_intervals".into(),
                    xmin: 0.0,
                    xmax: 3.0,
                    intervals: vec![
                        Interval {
                            xmin: -0.2,
                            xmax: 1.0,
                            text: "oob_left".into(),
                        },
                        Interval {
                            xmin: 2.0,
                            xmax: 1.5,
                            text: "inverted".into(),
                        },
                        Interval {
                            xmin: f64::NAN,
                            xmax: 3.0,
                            text: "nan_iv".into(),
                        },
                    ],
                    points: vec![],
                    display_num: None,
                },
                // Tier 2: TextTier with OOB, NaN, out-of-order, and duplicate points
                Tier {
                    kind: TierKind::TextTier,
                    name: "bad_points".into(),
                    xmin: 0.0,
                    xmax: 3.0,
                    intervals: vec![],
                    points: vec![
                        TextPoint {
                            number: -0.1,
                            mark: "oob".into(),
                        },
                        TextPoint {
                            number: 2.0,
                            mark: "p2".into(),
                        },
                        TextPoint {
                            number: 1.0,
                            mark: "unordered".into(),
                        },
                        TextPoint {
                            number: 1.0,
                            mark: "dup".into(),
                        },
                        TextPoint {
                            number: f64::NAN,
                            mark: "nan".into(),
                        },
                    ],
                    display_num: None,
                },
            ],
        };

        let diags = scan_diagnostics(&tg);
        assert_eq!(diags.len(), 3);

        // Tier 0: NaN domain caught
        assert!(diags[0].out_of_domain);
        assert!(diags[0].zero_duration_count >= 1);

        // Tier 1: OOB interval + inverted interval + NaN interval caught
        assert!(diags[1].out_of_domain);
        assert!(diags[1].overlap_count >= 1, "inverted interval must increment overlap_count");
        assert!(diags[1].zero_duration_count >= 1, "NaN interval must increment anomaly count");

        // Tier 2: TextTier OOB + NaN + unordered + duplicate caught
        assert!(diags[2].out_of_domain);
        assert!(
            diags[2].overlap_count >= 2,
            "unordered + duplicate points must be counted in overlap_count, got {}",
            diags[2].overlap_count
        );
        assert!(
            diags[2].zero_duration_count >= 2,
            "duplicate + NaN points must be counted in zero_duration_count, got {}",
            diags[2].zero_duration_count
        );
    }
}
