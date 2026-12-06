use std::collections::HashMap;
use tg_core::model::{
    CollectionItem, Interval, ParseMode, ParseOptions, RepairCategory, RepairSeverity, TextGrid,
    TextGridFormat, TextPoint, Tier, TierKind,
};
use tg_core::{parse_praat_with_recovery, serialize_textgrid};

fn first_tg(outcome: &tg_core::ParseOutcome) -> &TextGrid {
    outcome
        .document
        .items
        .iter()
        .find_map(|item| match item {
            CollectionItem::TextGrid(tg) => Some(tg),
            _ => None,
        })
        .expect("expected TextGrid in ParseOutcome")
}

fn has_code(outcome: &tg_core::ParseOutcome, code: &str) -> bool {
    outcome.issues.iter().any(|i| i.code == code)
}

fn sample_clean_tg() -> TextGrid {
    TextGrid {
        name: "sample.TextGrid".to_string(),
        xmin: 0.0,
        xmax: 2.0,
        tiers: vec![
            Tier {
                kind: TierKind::IntervalTier,
                name: "words".to_string(),
                xmin: 0.0,
                xmax: 2.0,
                intervals: vec![
                    Interval {
                        xmin: 0.0,
                        xmax: 1.0,
                        text: "hello".to_string(),
                    },
                    Interval {
                        xmin: 1.0,
                        xmax: 2.0,
                        text: "world".to_string(),
                    },
                ],
                points: Vec::new(),
                display_num: None,
            },
            Tier {
                kind: TierKind::TextTier,
                name: "tones".to_string(),
                xmin: 0.0,
                xmax: 2.0,
                intervals: Vec::new(),
                points: vec![TextPoint {
                    number: 0.5,
                    mark: "H*".to_string(),
                }],
                display_num: None,
            },
        ],
    }
}

fn assert_strict_roundtrip_idempotent(tg: &TextGrid) {
    let serialized = serialize_textgrid(tg, TextGridFormat::LongText).expect("serialize repaired");
    let reparsed = parse_praat_with_recovery(&serialized, "repaired.TextGrid", &ParseOptions::default())
        .expect("reparse serialized repaired TextGrid");
    assert_eq!(
        reparsed.mode,
        ParseMode::Strict,
        "serialized repaired TextGrid must re-parse in Strict mode, issues: {:?}",
        reparsed.issues
    );
    assert!(
        reparsed.issues.is_empty(),
        "expected 0 issues after round-trip, got: {:?}",
        reparsed.issues
    );
    assert!(reparsed.strict_error.is_none());
    let tg2 = first_tg(&reparsed);
    assert_eq!(tg2.tiers.len(), tg.tiers.len());
    for (t1, t2) in tg.tiers.iter().zip(tg2.tiers.iter()) {
        assert_eq!(t1.kind, t2.kind);
        assert_eq!(t1.name, t2.name);
        assert_eq!(t1.intervals.len(), t2.intervals.len());
        assert_eq!(t1.points.len(), t2.points.len());
    }
}

fn encode_utf16(text: &str, big_endian: bool, with_bom: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len() * 2 + 2);
    if with_bom {
        if big_endian {
            out.extend_from_slice(&[0xFE, 0xFF]);
        } else {
            out.extend_from_slice(&[0xFF, 0xFE]);
        }
    }
    for u in text.encode_utf16() {
        out.extend_from_slice(&if big_endian {
            u.to_be_bytes()
        } else {
            u.to_le_bytes()
        });
    }
    out
}

/* ============================================================================
 * Stage 0: Strict Fast-Path, Silent Truncation Guard & Extension Mismatch
 * ============================================================================ */

#[test]
fn t01_strict_valid_long_text_fastpath_zero_issues() {
    let bytes = serialize_textgrid(&sample_clean_tg(), TextGridFormat::LongText).unwrap();
    let out = parse_praat_with_recovery(&bytes, "clean.TextGrid", &ParseOptions::default()).unwrap();
    assert_eq!(out.mode, ParseMode::Strict);
    assert_eq!(out.detected_encoding, "utf-8");
    assert!(!out.had_encoding_replacements);
    assert!(out.strict_error.is_none());
    assert!(out.issues.is_empty());
    assert!(!out.original_bytes_hash.is_empty());
    assert_eq!(first_tg(&out).tiers.len(), 2);
}

#[test]
fn t02_strict_valid_short_text_fastpath_zero_issues() {
    let bytes = serialize_textgrid(&sample_clean_tg(), TextGridFormat::ShortText).unwrap();
    let out = parse_praat_with_recovery(&bytes, "clean.TextGrid", &ParseOptions::default()).unwrap();
    assert_eq!(out.mode, ParseMode::Strict);
    assert!(out.issues.is_empty());
    assert_eq!(first_tg(&out).tiers[0].intervals.len(), 2);
}

#[test]
fn t03_strict_valid_binary_fastpath_zero_issues() {
    let bytes = serialize_textgrid(&sample_clean_tg(), TextGridFormat::Binary).unwrap();
    let out = parse_praat_with_recovery(&bytes, "clean.TextGrid", &ParseOptions::default()).unwrap();
    assert_eq!(out.mode, ParseMode::Strict);
    assert_eq!(out.detected_encoding, "binary");
    assert!(out.issues.is_empty());
    assert_eq!(first_tg(&out).tiers[1].points[0].mark, "H*");
}

#[test]
fn t04_strict_valid_chronological_fastpath_zero_issues() {
    let bytes = serialize_textgrid(&sample_clean_tg(), TextGridFormat::Chronological).unwrap();
    let out = parse_praat_with_recovery(&bytes, "clean.TextGrid", &ParseOptions::default()).unwrap();
    assert_eq!(out.mode, ParseMode::Strict);
    assert!(out.issues.is_empty());
    assert_eq!(first_tg(&out).tiers[0].intervals[1].text, "world");
}

#[test]
fn t05_strict_valid_zero_tier_textgrid_no_false_trailing_trigger() {
    let empty_tg = TextGrid {
        name: "empty.TextGrid".to_string(),
        xmin: 0.0,
        xmax: 1.0,
        tiers: Vec::new(),
    };
    let bytes = serialize_textgrid(&empty_tg, TextGridFormat::LongText).unwrap();
    let out = parse_praat_with_recovery(&bytes, "empty.TextGrid", &ParseOptions::default()).unwrap();
    assert_eq!(out.mode, ParseMode::Strict);
    assert!(out.issues.is_empty());
    assert_eq!(first_tg(&out).tiers.len(), 0);
}

#[test]
fn t06_stage0_silent_truncation_guard_rescues_trailing_intervals() {
    // Declares `intervals: size = 1` when 3 intervals actually exist!
    let raw = r#"File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 3
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "words"
        xmin = 0
        xmax = 3
        intervals: size = 1
        intervals [1]:
            xmin = 0
            xmax = 1
            text = "one"
        intervals [2]:
            xmin = 1
            xmax = 2
            text = "two"
        intervals [3]:
            xmin = 2
            xmax = 3
            text = "three"
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "drop.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L2_COUNT_MISMATCH"));
    let ivs = &first_tg(&out).tiers[0].intervals;
    assert_eq!(ivs.len(), 3, "trailing intervals beyond declared size must be rescued");
    assert_eq!(ivs[2].text, "three");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t07_stage0_silent_truncation_guard_rescues_trailing_tiers() {
    // Declares `size = 1` at root when 2 tiers exist!
    let raw = r#"File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 1
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "t1"
        xmin = 0
        xmax = 1
        intervals: size = 1
        intervals [1]:
            xmin = 0
            xmax = 1
            text = "a"
    item [2]:
        class = "TextTier"
        name = "t2"
        xmin = 0
        xmax = 1
        points: size = 1
        points [1]:
            number = 0.5
            mark = "p"
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "tiers.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L2_COUNT_MISMATCH"));
    let tg = first_tg(&out);
    assert_eq!(tg.tiers.len(), 2);
    assert_eq!(tg.tiers[1].name, "t2");
    assert_eq!(tg.tiers[1].points[0].mark, "p");
    assert_strict_roundtrip_idempotent(tg);
}

#[test]
fn t08_ext_mismatch_textgrid_containing_collection_compatible_mode() {
    let raw = r#"File type = "ooTextFile"
Object class = "Collection"

size = 1
item []:
    item [1]:
        class = "TextGrid"
        name = "inner"
        xmin = 0
        xmax = 1
        tiers? <exists>
        size = 0
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "mislabeled.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Compatible);
    assert!(has_code(&out, "L4_EXT_MISMATCH"));
    let issue = out.issues.iter().find(|i| i.code == "L4_EXT_MISMATCH").unwrap();
    assert_eq!(issue.category, RepairCategory::Container);
    assert_eq!(issue.severity, RepairSeverity::SafeAuto);
    assert!(issue.applied);
}

#[test]
fn t09_ext_mismatch_textgrid_containing_standalone_interval_tier() {
    let raw = r#"File type = "ooTextFile"
Object class = "IntervalTier"

xmin = 0
xmax = 1
intervals: size = 1
intervals [1]:
    xmin = 0
    xmax = 1
    text = "solo"
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "tier.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Compatible);
    assert!(has_code(&out, "L4_EXT_MISMATCH"));
    assert_eq!(first_tg(&out).tiers[0].intervals[0].text, "solo");
}

/* ============================================================================
 * Stage A: Container & Wrapper Stripping
 * ============================================================================ */

#[test]
fn t10_stage_a_leading_blanks_and_markdown_code_fence_stripped() {
    let raw = "\n\n```textgrid\nFile type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = 0\nxmax = 1\ntiers? <exists>\nsize = 1\nitem []:\n    item [1]:\n        class = \"IntervalTier\"\n        name = \"w\"\n        xmin = 0\n        xmax = 1\n        intervals: size = 1\n        intervals [1]:\n            xmin = 0\n            xmax = 1\n            text = \"fenced\"\n```\n";
    let out = parse_praat_with_recovery(raw.as_bytes(), "md.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L4_WRAPPER_STRIPPED"));
    assert_eq!(first_tg(&out).tiers[0].intervals[0].text, "fenced");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t11_stage_a_html_pre_code_wrapper_stripped() {
    let raw = "<pre><code>\nFile type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = 0\nxmax = 1\ntiers? <exists>\nsize = 1\nitem []:\n    item [1]:\n        class = \"IntervalTier\"\n        name = \"html\"\n        xmin = 0\n        xmax = 1\n        intervals: size = 1\n        intervals [1]:\n            xmin = 0\n            xmax = 1\n            text = \"wrapped\"\n</code></pre>";
    let out = parse_praat_with_recovery(raw.as_bytes(), "web.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L4_WRAPPER_STRIPPED"));
    assert_eq!(first_tg(&out).tiers[0].intervals[0].text, "wrapped");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t12_stage_a_uniform_line_number_prefixes_stripped() {
    let raw = r#" 1: File type = "ooTextFile"
 2: Object class = "TextGrid"
 3:
 4: xmin = 0
 5: xmax = 1
 6 | tiers? <exists>
 7 | size = 1
 8 | item []:
 9 |     item [1]:
10 |         class = "IntervalTier"
11 |         name = "numbered"
12:         xmin = 0
13:         xmax = 1
14:         intervals: size = 1
15:         intervals [1]:
16:             xmin = 0
17:             xmax = 1
18:             text = "ok"
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "ln.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L4_WRAPPER_STRIPPED"));
    assert_eq!(first_tg(&out).tiers[0].name, "numbered");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

/* ============================================================================
 * Stage B: Encoding & Text Hygiene
 * ============================================================================ */

#[test]
fn t13_stage_b_utf16le_odd_tail_byte_recovery() {
    let clean = String::from_utf8(
        serialize_textgrid(&sample_clean_tg(), TextGridFormat::LongText).unwrap(),
    )
    .unwrap();
    let mut bytes = encode_utf16(&clean, false, true);
    bytes.push(0x0A); // corrupt odd trailing byte
    let out = parse_praat_with_recovery(&bytes, "odd16.TextGrid", &ParseOptions::default()).unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert_eq!(out.detected_encoding, "utf-16le");
    assert!(out.had_encoding_replacements);
    assert!(has_code(&out, "L1_UTF16_LOSSY"));
    assert_eq!(first_tg(&out).tiers.len(), 2);
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t14_stage_b_utf16be_lone_surrogate_lossy_replacement() {
    let prefix = "File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = 0\nxmax = 1\ntiers? <exists>\nsize = 1\nitem []:\n    item [1]:\n        class = \"IntervalTier\"\n        name = \"s\"\n        xmin = 0\n        xmax = 1\n        intervals: size = 1\n        intervals [1]:\n            xmin = 0\n            xmax = 1\n            text = \"hi";
    let suffix = "\"\n";
    let mut bytes = encode_utf16(prefix, true, true);
    bytes.extend_from_slice(&0xD800u16.to_be_bytes()); // lone high surrogate
    bytes.extend_from_slice(&encode_utf16(suffix, true, false));

    let out = parse_praat_with_recovery(&bytes, "surr.TextGrid", &ParseOptions::default()).unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert_eq!(out.detected_encoding, "utf-16be");
    assert!(out.had_encoding_replacements);
    assert!(has_code(&out, "L1_UTF16_LOSSY"));
    assert_eq!(first_tg(&out).tiers[0].intervals[0].text, "hi\u{FFFD}");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t15_stage_b_forced_encoding_windows1252() {
    // Windows-1252 "café" -> 0x63 0x61 0x66 0xE9
    let mut raw = b"File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = 0\nxmax = 1\ntiers? <exists>\nsize = 1\nitem []:\n    item [1]:\n        class = \"IntervalTier\"\n        name = \"fr\"\n        xmin = 0\n        xmax = 1\n        intervals: size = 1\n        intervals [1]:\n            xmin = 0\n            xmax = 1\n            text = \"caf".to_vec();
    raw.push(0xE9);
    raw.extend_from_slice(b"\"\n");

    let opts = ParseOptions {
        forced_encoding: Some("windows-1252".to_string()),
        ..Default::default()
    };
    let out = parse_praat_with_recovery(&raw, "fr.TextGrid", &opts).unwrap();
    assert_eq!(out.detected_encoding, "windows-1252");
    assert_eq!(out.mode, ParseMode::Compatible);
    assert_eq!(first_tg(&out).tiers[0].intervals[0].text, "café");
}

#[test]
fn t16_stage_b_html_entities_unescaped() {
    let raw = r#"File type = &quot;ooTextFile&quot;
Object class = &quot;TextGrid&quot;

xmin = 0
xmax = 1
tiers? &lt;exists&gt;
size = 1
item []:
    item [1]:
        class = &quot;IntervalTier&quot;
        name = &quot;A &amp; B&quot;
        xmin = 0
        xmax = 1
        intervals: size = 1
        intervals [1]:
            xmin = 0
            xmax = 1
            text = &quot;it&#39;s &lt;ok&gt;&quot;
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "ent.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L1_HTML_ENTITY"));
    let tg = first_tg(&out);
    assert_eq!(tg.tiers[0].name, "A & B");
    assert_eq!(tg.tiers[0].intervals[0].text, "it's <ok>");
    assert_strict_roundtrip_idempotent(tg);
}

#[test]
fn t17_stage_b_nul_and_illegal_control_chars_stripped() {
    let raw = "File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = 0\x00\nxmax = 1\x07\ntiers? <exists>\nsize = 1\nitem []:\n    item [1]:\n        class = \"IntervalTier\"\n        name = \"ctrl\x1b\"\n        xmin = 0\n        xmax = 1\n        intervals: size = 1\n        intervals [1]:\n            xmin = 0\n            xmax = 1\n            text = \"clean\x00me\"\n";
    let out = parse_praat_with_recovery(raw.as_bytes(), "ctrl.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L1_CONTROL_CHARS"));
    let tg = first_tg(&out);
    assert_eq!(tg.tiers[0].name, "ctrl");
    assert_eq!(tg.tiers[0].intervals[0].text, "cleanme");
    assert_strict_roundtrip_idempotent(tg);
}

#[test]
fn t18_stage_b_fullwidth_syntax_normalized_without_corrupting_chinese_labels() {
    let raw = "File type ＝ “ooTextFile”\nObject class ＝ “TextGrid”\n\nxmin ＝ 0\nxmax ＝ 2\ntiers? ＜exists＞\nsize ＝ 1\nitem ［］：\n    item ［1］：\n        class ＝ “IntervalTier”\n        name ＝ “汉语层”\n        xmin ＝ 0\n        xmax ＝ 2\n        intervals: size ＝ 2\n        intervals ［1］：\n            xmin ＝ 0\n            xmax ＝ 1\n            text = \"他说“你好”，真好！\"\n        intervals ［2］：\n            xmin ＝ 1\n            xmax ＝ 2\n            text ＝ “第二段”\n";
    let out = parse_praat_with_recovery(raw.as_bytes(), "fw.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L1_FULLWIDTH_SYNTAX"));
    let tg = first_tg(&out);
    assert_eq!(tg.tiers[0].name, "汉语层");
    assert_eq!(
        tg.tiers[0].intervals[0].text, "他说“你好”，真好！",
        "Chinese curly quotes inside ASCII-quoted label MUST NOT be corrupted"
    );
    assert_eq!(tg.tiers[0].intervals[1].text, "第二段");
    assert_strict_roundtrip_idempotent(tg);
}

/* ============================================================================
 * Stage C: Anchor-Guided Fault-Tolerant Parsing
 * ============================================================================ */

#[test]
fn t19_stage_c_missing_file_type_and_object_class_header_inferred() {
    let raw = r#"xmin = 0
xmax = 1
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "headless"
        xmin = 0
        xmax = 1
        intervals: size = 1
        intervals [1]:
            xmin = 0
            xmax = 1
            text = "inferred"
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "nohdr.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L2_HEADER_REPAIRED"));
    assert_eq!(first_tg(&out).tiers[0].intervals[0].text, "inferred");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t20_stage_c_missing_tiers_exists_inserted() {
    let raw = r#"File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 1
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "no_flag"
        xmin = 0
        xmax = 1
        intervals: size = 1
        intervals [1]:
            xmin = 0
            xmax = 1
            text = "ok"
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "noflag.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L2_HEADER_REPAIRED"));
    assert_eq!(first_tg(&out).tiers[0].name, "no_flag");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t21_stage_c_tiers_absent_opens_as_valid_zero_tier_textgrid() {
    let raw = "File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = 0\nxmax = 2.5\ntiers? <absent>\n";
    let out = parse_praat_with_recovery(raw.as_bytes(), "absent.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L2_HEADER_REPAIRED"));
    let tg = first_tg(&out);
    assert_eq!(tg.tiers.len(), 0);
    assert!((tg.xmax - 2.5).abs() < 1e-12);
    assert_strict_roundtrip_idempotent(tg);
}

#[test]
fn t22_stage_c_declared_size_greater_than_actual_recounted() {
    let raw = r#"File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 2
tiers? <exists>
size = 3
item []:
    item [1]:
        class = "IntervalTier"
        name = "short"
        xmin = 0
        xmax = 2
        intervals: size = 10
        intervals [1]:
            xmin = 0
            xmax = 1
            text = "a"
        intervals [2]:
            xmin = 1
            xmax = 2
            text = "b"
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "bigsz.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    let count_issues: Vec<_> = out
        .issues
        .iter()
        .filter(|i| i.code == "L2_COUNT_MISMATCH")
        .collect();
    assert_eq!(count_issues.len(), 2, "expected both tier and root size mismatch");
    let tg = first_tg(&out);
    assert_eq!(tg.tiers.len(), 1);
    assert_eq!(tg.tiers[0].intervals.len(), 2);
    assert_strict_roundtrip_idempotent(tg);
}

#[test]
fn t23_stage_c_non_sequential_and_duplicate_indices_normalized() {
    let raw = r#"File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 3
tiers? <exists>
size = 1
item []:
    item [5]:
        class = "IntervalTier"
        name = "dup_idx"
        xmin = 0
        xmax = 3
        intervals: size = 3
        intervals [1]:
            xmin = 0
            xmax = 1
            text = "first"
        intervals [3]:
            xmin = 1
            xmax = 2
            text = "second"
        intervals [3]:
            xmin = 2
            xmax = 3
            text = "third"
"#;
    // Notice this passes strict AbcioTextScanner because scanner ignores label words,
    // wait: if we also add a minor syntax fault or duplicate indices, let's check both!
    let with_mismatch = raw.replace("intervals: size = 3", "intervals: size = 4");
    let out = parse_praat_with_recovery(
        with_mismatch.as_bytes(),
        "idx.TextGrid",
        &ParseOptions::default(),
    )
    .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L2_INDEX_NORMALIZED"));
    let ivs = &first_tg(&out).tiers[0].intervals;
    assert_eq!(ivs.len(), 3);
    assert_eq!(ivs[1].text, "second");
    assert_eq!(ivs[2].text, "third");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t24_stage_c_unescaped_inner_double_quotes_repaired() {
    let raw = r#"File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 2
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "quotes"
        xmin = 0
        xmax = 2
        intervals: size = 2
        intervals [1]:
            xmin = 0
            xmax = 1
            text = "he said "hi" ok"
        intervals [2]:
            xmin = 1
            xmax = 2
            text = "normal"
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "q.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L2_UNESCAPED_QUOTE"));
    let issue = out
        .issues
        .iter()
        .find(|i| i.code == "L2_UNESCAPED_QUOTE")
        .unwrap();
    assert_eq!(issue.severity, RepairSeverity::HeuristicLossy);
    assert!(issue.before_snippet.is_some());
    assert!(issue.after_snippet.is_some());
    let ivs = &first_tg(&out).tiers[0].intervals;
    assert_eq!(ivs[0].text, "he said \"hi\" ok");
    assert_eq!(ivs[1].text, "normal");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t25_stage_c_valid_multiline_and_escaped_quotes_preserved_with_other_repair() {
    let raw = "File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = 0\nxmax = 1\ntiers? <exists>\nsize = 1\nitem []:\n    item [1]:\n        class = \"IntervalTier\"\n        name = \"multi\"\n        xmin = 0\n        xmax = 1\n        intervals: size = 99\n        intervals [1]:\n            xmin = 0\n            xmax = 1\n            text = \"line1 \"\"quoted\"\"\nline2\"\n";
    let out = parse_praat_with_recovery(raw.as_bytes(), "ml.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(!has_code(&out, "L2_UNESCAPED_QUOTE"));
    assert_eq!(
        first_tg(&out).tiers[0].intervals[0].text,
        "line1 \"quoted\"\nline2"
    );
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t26_stage_c_truncated_tail_record_fill_default_and_drop_override() {
    let raw = r#"File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 3.0
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "cut"
        xmin = 0
        xmax = 3.0
        intervals: size = 3
        intervals [1]:
            xmin = 0
            xmax = 1.0
            text = "keep1"
        intervals [2]:
            xmin = 1.0
            xmax = 2.1
            text = "keep2"
        intervals [3]:
            xmin = 2.1
"#;
    // Default strategy: fillToTierMax because tier xmax (3.0) > xmin (2.1)
    let out_default =
        parse_praat_with_recovery(raw.as_bytes(), "cut.TextGrid", &ParseOptions::default())
            .unwrap();
    assert_eq!(out_default.mode, ParseMode::Repaired);
    let trunc_issue = out_default
        .issues
        .iter()
        .find(|i| i.code == "L2_TRUNCATED_RECORD")
        .expect("expected L2_TRUNCATED_RECORD");
    assert_eq!(
        trunc_issue.configurable_strategies,
        vec!["dropTruncated", "fillToTierMax"]
    );
    assert_eq!(
        trunc_issue.selected_strategy.as_deref(),
        Some("fillToTierMax")
    );
    let ivs = &first_tg(&out_default).tiers[0].intervals;
    assert_eq!(ivs.len(), 3);
    assert_eq!(ivs[0].text, "keep1");
    assert_eq!(ivs[1].text, "keep2");
    assert!((ivs[2].xmin - 2.1).abs() < 1e-12);
    assert!((ivs[2].xmax - 3.0).abs() < 1e-12);
    assert_strict_roundtrip_idempotent(first_tg(&out_default));

    // Override to dropTruncated using exact deterministic issue ID
    let mut overrides = HashMap::new();
    overrides.insert(trunc_issue.id.clone(), "dropTruncated".to_string());
    let opts_drop = ParseOptions {
        strategy_overrides: overrides,
        ..Default::default()
    };
    let out_drop = parse_praat_with_recovery(raw.as_bytes(), "cut.TextGrid", &opts_drop).unwrap();
    let trunc_issue2 = out_drop
        .issues
        .iter()
        .find(|i| i.code == "L2_TRUNCATED_RECORD")
        .unwrap();
    assert_eq!(
        trunc_issue2.selected_strategy.as_deref(),
        Some("dropTruncated")
    );
    let ivs_drop = &first_tg(&out_drop).tiers[0].intervals;
    assert_eq!(ivs_drop.len(), 2);
    assert_eq!(ivs_drop[0].text, "keep1");
    assert_eq!(ivs_drop[1].text, "keep2");
}

#[test]
fn t27_stage_c_truncated_tail_unclosed_quote_preserves_prior_records() {
    let raw = "File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = 0\nxmax = 2\ntiers? <exists>\nsize = 1\nitem []:\n    item [1]:\n        class = \"IntervalTier\"\n        name = \"unclosed\"\n        xmin = 0\n        xmax = 2\n        intervals: size = 2\n        intervals [1]:\n            xmin = 0\n            xmax = 1\n            text = \"complete\"\n        intervals [2]:\n            xmin = 1\n            xmax = 2\n            text = \"partial_end";
    let out = parse_praat_with_recovery(raw.as_bytes(), "uq.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L2_TRUNCATED_RECORD"));
    let ivs = &first_tg(&out).tiers[0].intervals;
    assert_eq!(ivs.len(), 2);
    assert_eq!(ivs[0].text, "complete");
    assert_eq!(ivs[1].text, "partial_end");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t28_stage_c_comments_and_trailing_garbage_skipped() {
    let raw = r#"# Generated by custom script
// Version 1.2
File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 1
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "commented"
        xmin = 0
        xmax = 1
        intervals: size = 1
        intervals [1]:
            xmin = 0
            xmax = 1
            text = "valid"
! trailing praat comment
--- TRAILING GARBAGE FOOTER ---
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "cmt.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L2_COMMENTS_OR_GARBAGE"));
    assert_eq!(first_tg(&out).tiers[0].intervals[0].text, "valid");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t29_stage_c_short_text_headerless_and_count_mismatch() {
    let raw = "0\n2\n<exists>\n1\n\"IntervalTier\"\n\"w\"\n0\n2\n5\n0\n1\n\"a\"\n1\n2\n\"b\"\n";
    let out = parse_praat_with_recovery(raw.as_bytes(), "short.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L2_HEADER_REPAIRED"));
    assert!(has_code(&out, "L2_COUNT_MISMATCH"));
    let ivs = &first_tg(&out).tiers[0].intervals;
    assert_eq!(ivs.len(), 2);
    assert_eq!(ivs[0].text, "a");
    assert_eq!(ivs[1].text, "b");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

#[test]
fn t30_stage_c_p2_binary_truncated_mid_tier_and_mid_interval_recovers_complete_prefix() {
    let tg = TextGrid {
        name: "bin.TextGrid".to_string(),
        xmin: 0.0,
        xmax: 3.0,
        tiers: vec![
            Tier {
                kind: TierKind::IntervalTier,
                name: "tier1".to_string(),
                xmin: 0.0,
                xmax: 3.0,
                intervals: vec![
                    Interval {
                        xmin: 0.0,
                        xmax: 1.0,
                        text: "alpha".to_string(),
                    },
                    Interval {
                        xmin: 1.0,
                        xmax: 2.0,
                        text: "beta".to_string(),
                    },
                    Interval {
                        xmin: 2.0,
                        xmax: 3.0,
                        text: "gamma".to_string(),
                    },
                ],
                points: Vec::new(),
                display_num: None,
            },
            Tier {
                kind: TierKind::IntervalTier,
                name: "tier2".to_string(),
                xmin: 0.0,
                xmax: 3.0,
                intervals: vec![
                    Interval {
                        xmin: 0.0,
                        xmax: 1.5,
                        text: "delta".to_string(),
                    },
                    Interval {
                        xmin: 1.5,
                        xmax: 3.0,
                        text: "epsilon_long_tail".to_string(),
                    },
                ],
                points: Vec::new(),
                display_num: None,
            },
        ],
    };
    let full_bin = serialize_textgrid(&tg, TextGridFormat::Binary).unwrap();
    // Truncate inside the 2nd interval of tier2 (drop last 10 bytes)
    let trunc_bin = &full_bin[..full_bin.len() - 10];

    let out =
        parse_praat_with_recovery(trunc_bin, "trunc.TextGrid", &ParseOptions::default()).unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert_eq!(out.detected_encoding, "binary");
    assert!(has_code(&out, "L2_BINARY_TRUNCATED"));
    let rec = first_tg(&out);
    assert_eq!(rec.tiers.len(), 2);
    assert_eq!(rec.tiers[0].intervals.len(), 3, "tier1 must be 100% preserved");
    assert_eq!(rec.tiers[0].intervals[2].text, "gamma");
    assert_eq!(
        rec.tiers[1].intervals.len(),
        1,
        "tier2's 1st complete interval must be preserved"
    );
    assert_eq!(rec.tiers[1].intervals[0].text, "delta");
    assert_strict_roundtrip_idempotent(rec);
}

#[test]
fn t31_stage_c_p2_chronological_dirty_lines_and_out_of_range_tier_skipped() {
    let raw = r#""Praat chronological TextGrid text file"
0 2   ! Time domain.
1   ! Number of tiers.
"IntervalTier" "words" 0 2

1 0 1
"first"

99 0.5 1.0
"ghost_tier_ignored"

GARBAGE_CORRUPT_LINE

1 1 2
"second"
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "chr.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L2_CHRONO_SKIPPED"));
    let ivs = &first_tg(&out).tiers[0].intervals;
    assert_eq!(ivs.len(), 2);
    assert_eq!(ivs[0].text, "first");
    assert_eq!(ivs[1].text, "second");
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

/* ============================================================================
 * Stage D: Semantic Guards
 * ============================================================================ */

#[test]
fn t32_stage_d_european_decimal_comma_repaired() {
    let raw = r#"File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0,0
xmax = 2,5
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "eu"
        xmin = 0,0
        xmax = 2,5
        intervals: size = 2
        intervals [1]:
            xmin = 0,0
            xmax = 1,25
            text = "eins"
        intervals [2]:
            xmin = 1,25
            xmax = 2,5
            text = "zwei"
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "eu.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L3_DECIMAL_COMMA"));
    let tg = first_tg(&out);
    assert!((tg.xmax - 2.5).abs() < 1e-12);
    assert!((tg.tiers[0].intervals[0].xmax - 1.25).abs() < 1e-12);
    assert_strict_roundtrip_idempotent(tg);
}

#[test]
fn t33_stage_d_inverted_bounds_swap_default_and_keep_raw_override() {
    let raw = r#"File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 2
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "inv"
        xmin = 0
        xmax = 2
        intervals: size = 1
        intervals [1]:
            xmin = 1.8
            xmax = 0.4
            text = "swapped"
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "inv.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    let inv_issue = out
        .issues
        .iter()
        .find(|i| i.code == "L3_INVERTED_BOUNDS")
        .expect("expected L3_INVERTED_BOUNDS");
    assert_eq!(
        inv_issue.configurable_strategies,
        vec!["swapBounds", "keepRaw"]
    );
    assert_eq!(inv_issue.selected_strategy.as_deref(), Some("swapBounds"));
    assert!(inv_issue.applied);
    let iv = &first_tg(&out).tiers[0].intervals[0];
    assert!((iv.xmin - 0.4).abs() < 1e-12);
    assert!((iv.xmax - 1.8).abs() < 1e-12);
    assert_strict_roundtrip_idempotent(first_tg(&out));

    // Strategy override -> keepRaw
    let mut overrides = HashMap::new();
    overrides.insert(inv_issue.id.clone(), "keepRaw".to_string());
    let out_raw = parse_praat_with_recovery(
        raw.as_bytes(),
        "inv.TextGrid",
        &ParseOptions {
            strategy_overrides: overrides,
            ..Default::default()
        },
    )
    .unwrap();
    let iv_raw = &first_tg(&out_raw).tiers[0].intervals[0];
    assert!((iv_raw.xmin - 1.8).abs() < 1e-12);
    assert!((iv_raw.xmax - 0.4).abs() < 1e-12);

    // Disabled issue ID -> keepRaw & applied == false
    let out_dis = parse_praat_with_recovery(
        raw.as_bytes(),
        "inv.TextGrid",
        &ParseOptions {
            disabled_issue_ids: vec![inv_issue.id.clone()],
            ..Default::default()
        },
    )
    .unwrap();
    let dis_issue = out_dis
        .issues
        .iter()
        .find(|i| i.id == inv_issue.id)
        .unwrap();
    assert!(!dis_issue.applied);
    let iv_dis = &first_tg(&out_dis).tiers[0].intervals[0];
    assert!((iv_dis.xmin - 1.8).abs() < 1e-12);
}

#[test]
fn t34_stage_d_nonfinite_nan_inf_undefined_interpolated() {
    let raw = r#"File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 3
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "nf"
        xmin = 0
        xmax = 3
        intervals: size = 3
        intervals [1]:
            xmin = 0
            xmax = 1
            text = "a"
        intervals [2]:
            xmin = NaN
            xmax = --undefined--
            text = "mid"
        intervals [3]:
            xmin = 2
            xmax = Inf
            text = "end"
"#;
    let out = parse_praat_with_recovery(raw.as_bytes(), "nf.TextGrid", &ParseOptions::default())
        .unwrap();
    assert_eq!(out.mode, ParseMode::Repaired);
    assert!(has_code(&out, "L3_NONFINITE_NUMBER"));
    let ivs = &first_tg(&out).tiers[0].intervals;
    assert_eq!(ivs.len(), 3);
    for iv in ivs {
        assert!(iv.xmin.is_finite() && iv.xmax.is_finite());
        assert!(iv.xmin <= iv.xmax);
    }
    assert!((ivs[1].xmin - 1.0).abs() < 1e-12);
    assert!((ivs[1].xmax - 2.0).abs() < 1e-12);
    assert!((ivs[2].xmax - 3.0).abs() < 1e-12);
    assert_strict_roundtrip_idempotent(first_tg(&out));
}

/* ============================================================================
 * Options, Contract JSON Shape, & Fuzz / Truncation Zero-Panic Tests
 * ============================================================================ */

#[test]
fn t35_options_allow_recovery_false_and_include_snippets_false() {
    let malformed = "xmin = 0\nxmax = 1\nitem [1]:\nclass = \"IntervalTier\"\nname = \"a\"\nxmin = 0\nxmax = 1\nintervals: size = 1\nintervals [1]:\nxmin = 0\nxmax = 1\ntext = \"x\"\n";
    let err = parse_praat_with_recovery(
        malformed.as_bytes(),
        "bad.TextGrid",
        &ParseOptions {
            allow_recovery: false,
            ..Default::default()
        },
    );
    assert!(err.is_err(), "allow_recovery=false must reject malformed file");

    let out = parse_praat_with_recovery(
        malformed.as_bytes(),
        "bad.TextGrid",
        &ParseOptions {
            include_snippets: false,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(!out.issues.is_empty());
    for issue in &out.issues {
        assert!(issue.before_snippet.is_none());
        assert!(issue.after_snippet.is_none());
    }
}

#[test]
fn t36_json_contract_camel_case_schema_matches_frontend() {
    let raw = "File type = &quot;ooTextFile&quot;\nObject class = &quot;TextGrid&quot;\nxmin = 0\nxmax = 1\ntiers? &lt;exists&gt;\nsize = 1\nitem []:\nitem [1]:\nclass = &quot;IntervalTier&quot;\nname = &quot;t&quot;\nxmin = 0\nxmax = 1\nintervals: size = 1\nintervals [1]:\nxmin = 0\nxmax = 1\ntext = &quot;ok&quot;\n";
    let out = parse_praat_with_recovery(raw.as_bytes(), "j.TextGrid", &ParseOptions::default())
        .unwrap();
    let json = serde_json::to_value(&out).unwrap();
    assert_eq!(json["mode"], "repaired");
    assert_eq!(json["detectedEncoding"], "utf-8");
    assert!(json.get("encodingConfidence").is_some());
    assert_eq!(json["hadEncodingReplacements"], false);
    assert!(json.get("strictError").is_some());
    assert!(json.get("originalBytesHash").is_some());
    let issue0 = &json["issues"][0];
    assert_eq!(issue0["code"], "L1_HTML_ENTITY");
    assert_eq!(issue0["category"], "hygiene");
    assert_eq!(issue0["severity"], "safeAuto");
    assert!(issue0["span"]["lineStart"].as_u64().unwrap() >= 1);
    assert!(issue0["span"]["lineEnd"].as_u64().unwrap() >= 1);
    assert_eq!(issue0["applied"], true);
    assert!(issue0["configurableStrategies"].is_array());
}

#[test]
fn t37_non_praat_plain_text_and_empty_rejected_cleanly() {
    assert!(parse_praat_with_recovery(b"", "empty.TextGrid", &ParseOptions::default()).is_err());
    assert!(
        parse_praat_with_recovery(
            b"Just a random markdown note\nwithout any Praat structure.",
            "note.TextGrid",
            &ParseOptions::default()
        )
        .is_err()
    );
}

#[test]
fn t38_byte_prefix_truncation_and_fuzz_zero_panic() {
    let tg = sample_clean_tg();
    let formats = [
        ("long", serialize_textgrid(&tg, TextGridFormat::LongText).unwrap()),
        ("short", serialize_textgrid(&tg, TextGridFormat::ShortText).unwrap()),
        ("bin", serialize_textgrid(&tg, TextGridFormat::Binary).unwrap()),
        ("chrono", serialize_textgrid(&tg, TextGridFormat::Chronological).unwrap()),
    ];

    for (label, bytes) in &formats {
        for cut in 0..=bytes.len() {
            let prefix = &bytes[..cut];
            if let Ok(outcome) =
                parse_praat_with_recovery(prefix, &format!("{label}.TextGrid"), &ParseOptions::default())
            {
                // Every returned numeric field MUST be finite!
                for item in &outcome.document.items {
                    if let CollectionItem::TextGrid(t) = item {
                        assert!(t.xmin.is_finite() && t.xmax.is_finite());
                        for tier in &t.tiers {
                            assert!(tier.xmin.is_finite() && tier.xmax.is_finite());
                            for iv in &tier.intervals {
                                assert!(iv.xmin.is_finite() && iv.xmax.is_finite());
                            }
                            for pt in &tier.points {
                                assert!(pt.number.is_finite());
                            }
                        }
                    }
                }
            }
        }
    }

    // Deterministic xorshift fuzzing: 200 random corrupted buffers -> MUST NEVER panic
    let mut seed: u64 = 0x5EED_CAFE_1234_5678;
    let mut next_u8 = || -> u8 {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed & 0xFF) as u8
    };
    for case_idx in 0..200usize {
        let len = (next_u8() as usize) % 192;
        let mut buf = Vec::with_capacity(len);
        if case_idx % 4 == 0 {
            buf.extend_from_slice(b"ooBinaryFile");
        } else if case_idx % 4 == 1 {
            buf.extend_from_slice(&[0xFF, 0xFE]);
        }
        for _ in 0..len {
            buf.push(next_u8());
        }
        let _ = parse_praat_with_recovery(&buf, "fuzz.TextGrid", &ParseOptions::default());
    }
}

#[cfg(feature = "legacy-cjk-encoding")]
#[test]
fn t39_stage_b_legacy_cjk_forced_encoding_gb18030_big5_shift_jis_euckr() {
    let make_tg = |label: &str| {
        format!(
            "File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = 0\nxmax = 1\ntiers? <exists>\nsize = 1\nitem []:\n    item [1]:\n        class = \"IntervalTier\"\n        name = \"t\"\n        xmin = 0\n        xmax = 1\n        intervals: size = 1\n        intervals [1]:\n            xmin = 0\n            xmax = 1\n            text = \"{label}\"\n"
        )
    };
    let cases = [
        ("gb18030", encoding_rs::GB18030, "简体中文语音标注"),
        ("big5", encoding_rs::BIG5, "繁體中文臺灣語音"),
        ("shift_jis", encoding_rs::SHIFT_JIS, "日本語音声ラベル"),
        ("euc-kr", encoding_rs::EUC_KR, "한국어음성표기"),
    ];
    for (enc_name, enc, text) in cases {
        let src = make_tg(text);
        let (encoded, _, unmappable) = enc.encode(&src);
        assert!(!unmappable);
        let opts = ParseOptions {
            forced_encoding: Some(enc_name.to_string()),
            ..Default::default()
        };
        let out = parse_praat_with_recovery(&encoded, "cjk.TextGrid", &opts).unwrap();
        assert_eq!(out.detected_encoding, enc_name);
        assert_eq!(first_tg(&out).tiers[0].intervals[0].text, text);
    }
}
