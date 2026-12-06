use crate::codec::{
    decode_text_with_info, insert_sorted_interval, insert_sorted_unique, is_nonfinite_keyword,
    is_praat_space, melder_atof, parse_praat_strict_detailed, parse_praat_text_strict,
    split_class_token, BinaryReader,
};
use crate::model::{
    CollectionItem, Interval, ParseMode, ParseOptions, ParseOutcome, ParseRepairIssue,
    ParsedDocument, RepairCategory, RepairSeverity, SourceSpan, TextGrid, TextPoint, Tier,
    TierKind,
};
use crate::CoreError;

const MAX_RECOVERED_TIERS: usize = 4096;
const MAX_RECOVERED_ITEMS_PER_TIER: usize = 1_000_000;
const MAX_RECOVERED_COLLECTION_ITEMS: usize = 4096;

/* ============================================================================
 * Deterministic Byte Hash & Issue Helpers
 * ============================================================================ */

fn compute_bytes_hash(bytes: &[u8]) -> String {
    let crc = crc32fast::hash(bytes);
    let mut fnv: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        fnv ^= b as u64;
        fnv = fnv.wrapping_mul(0x100000001b3);
    }
    format!("{crc:08x}{fnv:016x}")
}

fn truncate_snippet(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim_end_matches(['\r', '\n']);
    let mut out = String::new();
    for (idx, ch) in trimmed.chars().enumerate() {
        if idx >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

fn is_issue_disabled(options: &ParseOptions, id: &str) -> bool {
    options.disabled_issue_ids.iter().any(|x| x == id)
}

fn strategy_override<'a>(options: &'a ParseOptions, id: &str) -> Option<&'a str> {
    options.strategy_overrides.get(id).map(|s| s.as_str())
}

fn finalize_issues(issues: &mut [ParseRepairIssue], include_snippets: bool) {
    if !include_snippets {
        for issue in issues.iter_mut() {
            issue.before_snippet = None;
            issue.after_snippet = None;
        }
    }
}

fn check_extension_mismatch(
    filename: &str,
    top_object_class: &str,
    options: &ParseOptions,
) -> Option<ParseRepairIssue> {
    let lower = filename.trim().to_ascii_lowercase();
    if lower.is_empty() || top_object_class.is_empty() {
        return None;
    }
    let mismatch = if lower.ends_with(".textgrid") && top_object_class != "TextGrid" {
        Some(("TextGrid", top_object_class))
    } else if lower.ends_with(".collection") && top_object_class != "Collection" {
        Some(("Collection", top_object_class))
    } else {
        None
    };

    let (expected, actual) = mismatch?;
    let id = "L4_EXT_MISMATCH#1".to_string();
    let applied = !is_issue_disabled(options, &id);
    Some(ParseRepairIssue {
        id,
        code: "L4_EXT_MISMATCH".to_string(),
        category: RepairCategory::Container,
        severity: RepairSeverity::SafeAuto,
        summary: format!("文件扩展名与实际对象类型不一致（{actual}）"),
        detail: format!(
            "文件名 \"{filename}\" 预期为 {expected}，但实际内容为 Praat {actual} 对象，已按实际类型兼容解析。"
        ),
        span: Some(SourceSpan {
            line_start: 1,
            line_end: 2,
            col_start: None,
        }),
        tier_index: None,
        item_index: None,
        before_snippet: Some(filename.to_string()),
        after_snippet: Some(format!("Object class = \"{actual}\"")),
        applied,
        configurable_strategies: Vec::new(),
        selected_strategy: None,
    })
}

/// Checks whether trailing unconsumed text after strict `AbcioTextScanner` parsing contains
/// structural records (e.g., extra `intervals [k]:`, `points [k]:`, `item [k]:` dropped when
/// declared `size < actual`) or non-Praat garbage lines.
fn has_suspicious_trailing_text(trailing: &str) -> bool {
    for raw_line in trailing.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('!') {
            continue;
        }
        // Legal empty-array footers emitted by Praat / T·Grid serializer
        let low = trimmed.to_ascii_lowercase();
        if matches!(
            low.as_str(),
            "item []:"
                | "item []: (empty)"
                | "item[]:"
                | "item[]: (empty)"
                | "intervals []:"
                | "intervals []: (empty)"
                | "points []:"
                | "points []: (empty)"
        ) {
            continue;
        }
        return true;
    }
    false
}

fn is_standard_encoding(enc: &str) -> bool {
    matches!(enc, "utf-8" | "utf-16le" | "utf-16be" | "binary")
}

/* ============================================================================
 * Public Entry Point
 * ============================================================================ */

pub fn parse_praat_with_recovery(
    bytes: &[u8],
    filename: &str,
    options: &ParseOptions,
) -> Result<ParseOutcome, CoreError> {
    if bytes.is_empty() {
        return Err(CoreError::Parse("Empty input".into()));
    }

    let original_bytes_hash = compute_bytes_hash(bytes);
    let is_binary = bytes.len() >= 12 && &bytes[..12] == b"ooBinaryFile";

    // Stage 0: Strict Fast-Path + Silent Truncation Guard
    let mut strict_error: Option<String> = None;
    let can_use_stage0_fastpath = options.forced_encoding.is_none()
        && options.disabled_issue_ids.is_empty()
        && options.strategy_overrides.is_empty();

    if can_use_stage0_fastpath {
        match parse_praat_strict_detailed(bytes, filename) {
            Ok(strict) => {
                if !has_suspicious_trailing_text(&strict.trailing_text) {
                    let mut issues = Vec::new();
                    if let Some(ext_issue) =
                        check_extension_mismatch(filename, &strict.top_object_class, options)
                    {
                        issues.push(ext_issue);
                    }
                    finalize_issues(&mut issues, options.include_snippets);
                    let mode = if !issues.is_empty()
                        || !is_standard_encoding(&strict.detected_encoding)
                        || strict.had_encoding_replacements
                    {
                        ParseMode::Compatible
                    } else {
                        ParseMode::Strict
                    };
                    return Ok(ParseOutcome {
                        document: strict.document,
                        mode,
                        detected_encoding: strict.detected_encoding,
                        encoding_confidence: strict.encoding_confidence,
                        had_encoding_replacements: strict.had_encoding_replacements,
                        strict_error: None,
                        issues,
                        original_bytes_hash,
                    });
                } else {
                    if !options.allow_recovery {
                        return Err(CoreError::Parse(
                            "Trailing unconsumed records detected beyond declared size".into(),
                        ));
                    }
                    strict_error = Some(
                        "检测到声明数量（size）之外的尾部记录或多余内容，已进入容错恢复模式"
                            .to_string(),
                    );
                }
            }
            Err(err) => {
                if !options.allow_recovery {
                    return Err(err);
                }
                strict_error = Some(err.to_string());
            }
        }
    } else if !options.allow_recovery {
        // Forced encoding with recovery disabled: decode with forced encoding and strict-parse only
        if is_binary {
            let strict = parse_praat_strict_detailed(bytes, filename)?;
            let mut issues = Vec::new();
            if let Some(ext_issue) =
                check_extension_mismatch(filename, &strict.top_object_class, options)
            {
                issues.push(ext_issue);
            }
            finalize_issues(&mut issues, options.include_snippets);
            return Ok(ParseOutcome {
                document: strict.document,
                mode: if issues.is_empty() {
                    ParseMode::Strict
                } else {
                    ParseMode::Compatible
                },
                detected_encoding: strict.detected_encoding,
                encoding_confidence: strict.encoding_confidence,
                had_encoding_replacements: strict.had_encoding_replacements,
                strict_error: None,
                issues,
                original_bytes_hash,
            });
        }
        let decoded = decode_text_with_info(bytes, options.forced_encoding.as_deref(), false)?;
        let (doc, top_cls, trailing) = parse_praat_text_strict(&decoded.text, filename)?;
        if has_suspicious_trailing_text(&trailing) {
            return Err(CoreError::Parse(
                "Trailing unconsumed records detected beyond declared size".into(),
            ));
        }
        let mut issues = Vec::new();
        if let Some(ext_issue) = check_extension_mismatch(filename, &top_cls, options) {
            issues.push(ext_issue);
        }
        finalize_issues(&mut issues, options.include_snippets);
        return Ok(ParseOutcome {
            document: doc,
            mode: if issues.is_empty()
                && options.forced_encoding.is_none()
                && !decoded.had_replacements
            {
                ParseMode::Strict
            } else {
                ParseMode::Compatible
            },
            detected_encoding: decoded.encoding,
            encoding_confidence: decoded.confidence,
            had_encoding_replacements: decoded.had_replacements,
            strict_error: None,
            issues,
            original_bytes_hash,
        });
    }

    // P2 Binary Recovery path
    if is_binary {
        return recover_binary_praat(
            bytes,
            filename,
            options,
            strict_error,
            original_bytes_hash,
        );
    }

    // Stage B.1: Lossy-capable Text Decoding
    let decoded = decode_text_with_info(bytes, options.forced_encoding.as_deref(), true)?;
    let mut issues: Vec<ParseRepairIssue> = Vec::new();

    if decoded.utf16_odd_tail || decoded.utf16_lone_surrogates > 0 {
        let id = "L1_UTF16_LOSSY#1".to_string();
        let mut parts = Vec::new();
        if decoded.utf16_odd_tail {
            parts.push("丢弃尾部 1 个孤立奇数字节".to_string());
        }
        if decoded.utf16_lone_surrogates > 0 {
            parts.push(format!(
                "将 {} 处孤立 UTF-16 代理项替换为 U+FFFD",
                decoded.utf16_lone_surrogates
            ));
        }
        issues.push(ParseRepairIssue {
            id,
            code: "L1_UTF16_LOSSY".to_string(),
            category: RepairCategory::Encoding,
            severity: RepairSeverity::HeuristicLossy,
            summary: "修复 UTF-16 编码截断或损坏代理项".to_string(),
            detail: format!("检测到 {} 编码异常：{}。", decoded.encoding, parts.join("，")),
            span: None,
            tier_index: None,
            item_index: None,
            before_snippet: None,
            after_snippet: None,
            applied: true,
            configurable_strategies: Vec::new(),
            selected_strategy: None,
        });
    }

    // If user forced encoding (or passed options) and strict parse succeeds right away without
    // suspicious trailing tokens, return Compatible/Strict cleanly!
    if !can_use_stage0_fastpath && !decoded.utf16_odd_tail && decoded.utf16_lone_surrogates == 0 {
        match parse_praat_text_strict(&decoded.text, filename) {
            Ok((doc, top_cls, trailing)) => {
                if !has_suspicious_trailing_text(&trailing) {
                    if let Some(ext_issue) = check_extension_mismatch(filename, &top_cls, options) {
                        issues.push(ext_issue);
                    }
                    finalize_issues(&mut issues, options.include_snippets);
                    let mode = if options.forced_encoding.is_some()
                        || !issues.is_empty()
                        || !is_standard_encoding(&decoded.encoding)
                        || decoded.had_replacements
                    {
                        ParseMode::Compatible
                    } else {
                        ParseMode::Strict
                    };
                    return Ok(ParseOutcome {
                        document: doc,
                        mode,
                        detected_encoding: decoded.encoding,
                        encoding_confidence: decoded.confidence,
                        had_encoding_replacements: decoded.had_replacements,
                        strict_error: None,
                        issues,
                        original_bytes_hash,
                    });
                } else {
                    strict_error = Some(
                        "检测到声明数量（size）之外的尾部记录或多余内容，已进入容错恢复模式"
                            .to_string(),
                    );
                }
            }
            Err(err) => {
                strict_error = Some(err.to_string());
            }
        }
    }

    // Build tracked lines with original 1-based line numbers
    let mut tracked_lines: Vec<TrackedLine> = decoded
        .text
        .split('\n')
        .enumerate()
        .map(|(i, s)| TrackedLine {
            line_no: i + 1,
            text: s.to_string(),
        })
        .collect();

    // Stage A: Container & Wrapper Stripping
    stage_a_strip_wrappers(&mut tracked_lines, options, &mut issues);

    // Stage B.2: Hygiene (control chars, HTML entities, fullwidth syntax)
    stage_b_hygiene(&mut tracked_lines, options, &mut issues);

    // Quick strict retry after Stage A + B
    let cleaned_text = join_tracked_lines(&tracked_lines);
    if let Ok((mut doc, top_cls, trailing)) = parse_praat_text_strict(&cleaned_text, filename) {
        if !has_suspicious_trailing_text(&trailing) {
            stage_d_semantic_guards(&mut doc, options, &mut issues);
            if let Some(ext_issue) = check_extension_mismatch(filename, &top_cls, options) {
                issues.push(ext_issue);
            }
            finalize_issues(&mut issues, options.include_snippets);
            let mode = determine_mode(
                strict_error.as_deref(),
                &issues,
                &decoded.encoding,
                decoded.had_replacements,
                options.forced_encoding.is_some(),
            );
            return Ok(ParseOutcome {
                document: doc,
                mode,
                detected_encoding: decoded.encoding,
                encoding_confidence: decoded.confidence,
                had_encoding_replacements: decoded.had_replacements,
                strict_error,
                issues,
                original_bytes_hash,
            });
        }
    }

    // Stage C: Anchor-Guided Fault-Tolerant Parsing
    let (mut doc, top_cls) = stage_c_parse_tolerant(&tracked_lines, filename, options, &mut issues)
        .map_err(|rec_err| {
            if let Some(se) = &strict_error {
                CoreError::Parse(format!("{se} (recovery failed: {rec_err})"))
            } else {
                rec_err
            }
        })?;

    // Stage D: Semantic Guards
    stage_d_semantic_guards(&mut doc, options, &mut issues);

    if let Some(ext_issue) = check_extension_mismatch(filename, &top_cls, options) {
        issues.push(ext_issue);
    }

    finalize_issues(&mut issues, options.include_snippets);
    let mode = determine_mode(
        strict_error.as_deref(),
        &issues,
        &decoded.encoding,
        decoded.had_replacements,
        options.forced_encoding.is_some(),
    );

    Ok(ParseOutcome {
        document: doc,
        mode,
        detected_encoding: decoded.encoding,
        encoding_confidence: decoded.confidence,
        had_encoding_replacements: decoded.had_replacements,
        strict_error,
        issues,
        original_bytes_hash,
    })
}

fn determine_mode(
    strict_error: Option<&str>,
    issues: &[ParseRepairIssue],
    encoding: &str,
    had_replacements: bool,
    forced_encoding: bool,
) -> ParseMode {
    let has_repair_issue = issues
        .iter()
        .any(|i| i.code != "L4_EXT_MISMATCH" && (i.applied || i.severity != RepairSeverity::SafeAuto));
    if strict_error.is_some() || has_repair_issue {
        ParseMode::Repaired
    } else if !issues.is_empty()
        || !is_standard_encoding(encoding)
        || had_replacements
        || forced_encoding
    {
        ParseMode::Compatible
    } else {
        ParseMode::Strict
    }
}

/* ============================================================================
 * Stage A: Container & Wrapper Stripping
 * ============================================================================ */

#[derive(Debug, Clone)]
struct TrackedLine {
    line_no: usize, // 1-based original line number
    text: String,
}

fn join_tracked_lines(lines: &[TrackedLine]) -> String {
    let mut out = String::new();
    for (idx, l) in lines.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        out.push_str(&l.text);
    }
    out
}

fn strip_line_number_prefix(line: &str) -> Option<&str> {
    let trimmed_start = line.trim_start_matches([' ', '\t']);
    let bytes = trimmed_start.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 || i > 7 || i >= bytes.len() {
        return None;
    }
    let after_digits = &trimmed_start[i..];
    // Pattern 1: `12: ...` or `  6 | ...`
    let after_ws = after_digits.trim_start_matches(' ');
    if let Some(rest) = after_ws.strip_prefix(':').or_else(|| after_ws.strip_prefix('|')) {
        // Strip at most 1 single space immediately after delimiter to preserve indentation
        let cleaned = rest.strip_prefix(' ').unwrap_or(rest);
        return Some(cleaned);
    }
    // Pattern 2: `12\t...` (only if followed by recognizable Praat syntax or quote or number)
    if let Some(rest) = after_digits.strip_prefix('\t') {
        return Some(rest);
    }
    None
}

fn is_html_open_wrapper(line: &str) -> bool {
    let low = line.trim().to_ascii_lowercase();
    low == "<pre>"
        || low == "<code>"
        || low == "<pre><code>"
        || (low.starts_with("<pre ") && low.ends_with('>'))
        || (low.starts_with("<code ") && low.ends_with('>'))
}

fn is_html_close_wrapper(line: &str) -> bool {
    let low = line.trim().to_ascii_lowercase();
    low == "</pre>" || low == "</code>" || low == "</code></pre>"
}

fn strip_inline_html_wrappers(lines: &mut Vec<TrackedLine>) -> bool {
    let mut changed = false;
    // Strip leading open tags
    while let Some(first) = lines.first() {
        if is_html_open_wrapper(&first.text) {
            lines.remove(0);
            changed = true;
        } else {
            break;
        }
    }
    // Also handle `<pre>File type = ...` on the same line
    if let Some(first) = lines.first_mut() {
        let t = first.text.trim_start();
        let low = t.to_ascii_lowercase();
        for tag in ["<pre><code>", "<pre>", "<code>"] {
            if low.starts_with(tag) {
                first.text = t[tag.len()..].to_string();
                changed = true;
                break;
            }
        }
    }
    // Strip trailing close tags
    while let Some(last) = lines.last() {
        if last.text.trim().is_empty() {
            break;
        }
        if is_html_close_wrapper(&last.text) {
            lines.pop();
            changed = true;
        } else {
            break;
        }
    }
    if let Some(last) = lines.last_mut() {
        let t = last.text.trim_end();
        let low = t.to_ascii_lowercase();
        for tag in ["</code></pre>", "</pre>", "</code>"] {
            if low.ends_with(tag) {
                last.text = t[..t.len() - tag.len()].to_string();
                changed = true;
                break;
            }
        }
    }
    changed
}

fn stage_a_strip_wrappers(
    lines: &mut Vec<TrackedLine>,
    options: &ParseOptions,
    issues: &mut Vec<ParseRepairIssue>,
) {
    let original_snapshot = lines.clone();
    let mut actions: Vec<&'static str> = Vec::new();
    let mut span_start = 1usize;
    let mut span_end = lines.len().max(1);
    let mut before_sample = String::new();

    // 1. Strip leading blank lines
    let first_non_empty = lines.iter().position(|l| !l.text.trim().is_empty());
    if let Some(idx) = first_non_empty {
        if idx > 0 {
            before_sample = format!("前 {idx} 行为空行");
            span_start = 1;
            span_end = idx;
            lines.drain(0..idx);
            actions.push("移除文件头部空行");
        }
    }

    // 2. Strip Markdown code fences (``` or ```textgrid / ```praat)
    if let Some(open_idx) = lines.iter().position(|l| l.text.trim_start().starts_with("```")) {
        // Only treat as wrapper fence if opening fence is near the top (e.g. before any Praat header)
        let has_praat_before = lines[..open_idx].iter().any(|l| {
            let t = l.text.trim();
            t.contains("ooTextFile") || t.starts_with("xmin =") || t.starts_with("item [")
        });
        if !has_praat_before {
            let fence_line = lines[open_idx].text.clone();
            let fence_line_no = lines[open_idx].line_no;
            let close_idx = lines[open_idx + 1..]
                .iter()
                .rposition(|l| l.text.trim().starts_with("```"))
                .map(|rel| open_idx + 1 + rel);
            if before_sample.is_empty() {
                before_sample = truncate_snippet(&fence_line, 80);
                span_start = fence_line_no;
            }
            if let Some(ci) = close_idx {
                span_end = lines[ci].line_no;
                lines.truncate(ci);
            }
            lines.drain(0..=open_idx);
            actions.push("剥离 Markdown 代码围栏 (```)");
        }
    }

    // Strip any trailing blank lines to expose closing tags, then check <pre>/<code>
    while lines.last().is_some_and(|l| l.text.trim().is_empty()) && lines.len() > 1 {
        lines.pop();
    }

    // 3. Strip <pre> / <code> HTML wrapper tags
    let pre_first = lines.first().map(|l| (l.line_no, l.text.clone()));
    if strip_inline_html_wrappers(lines) {
        if before_sample.is_empty() {
            if let Some((ln, txt)) = pre_first {
                span_start = ln;
                before_sample = truncate_snippet(&txt, 80);
            }
        }
        actions.push("剥离 HTML <pre>/<code> 包装标签");
    }

    // Re-trim leading blank lines exposed after stripping fences/tags
    if let Some(idx) = lines.iter().position(|l| !l.text.trim().is_empty()) {
        if idx > 0 {
            lines.drain(0..idx);
        }
    }

    // 4. Uniform line-number prefixes (`12: xmin = 0`, `  6 | tiers? <exists>`)
    let non_empty_count = lines.iter().filter(|l| !l.text.trim().is_empty()).count();
    let matched_count = lines
        .iter()
        .filter(|l| !l.text.trim().is_empty() && strip_line_number_prefix(&l.text).is_some())
        .count();
    if non_empty_count >= 2 && matched_count * 10 >= non_empty_count * 6 {
        if before_sample.is_empty() {
            if let Some(sample) = lines
                .iter()
                .find(|l| strip_line_number_prefix(&l.text).is_some())
            {
                span_start = sample.line_no;
                before_sample = truncate_snippet(&sample.text, 80);
            }
        }
        for l in lines.iter_mut() {
            if let Some(stripped) = strip_line_number_prefix(&l.text) {
                l.text = stripped.to_string();
            }
        }
        actions.push("剥离行号前缀");
    }

    if !actions.is_empty() {
        let id = "L4_WRAPPER_STRIPPED#1".to_string();
        let after_sample = lines
            .first()
            .map(|l| truncate_snippet(&l.text, 80))
            .unwrap_or_default();
        if is_issue_disabled(options, &id) {
            *lines = original_snapshot;
            issues.push(ParseRepairIssue {
                id,
                code: "L4_WRAPPER_STRIPPED".to_string(),
                category: RepairCategory::Container,
                severity: RepairSeverity::SafeAuto,
                summary: "剥离外层包装格式（已禁用）".to_string(),
                detail: format!("检测到外层包装（{}），但已被用户禁用。", actions.join("、")),
                span: Some(SourceSpan {
                    line_start: span_start,
                    line_end: span_end.max(span_start),
                    col_start: None,
                }),
                tier_index: None,
                item_index: None,
                before_snippet: Some(before_sample),
                after_snippet: Some(after_sample),
                applied: false,
                configurable_strategies: Vec::new(),
                selected_strategy: None,
            });
        } else {
            issues.push(ParseRepairIssue {
                id,
                code: "L4_WRAPPER_STRIPPED".to_string(),
                category: RepairCategory::Container,
                severity: RepairSeverity::SafeAuto,
                summary: "剥离外层包装与行号前缀".to_string(),
                detail: format!("已自动{}。", actions.join("、")),
                span: Some(SourceSpan {
                    line_start: span_start,
                    line_end: span_end.max(span_start),
                    col_start: None,
                }),
                tier_index: None,
                item_index: None,
                before_snippet: Some(before_sample),
                after_snippet: Some(after_sample),
                applied: true,
                configurable_strategies: Vec::new(),
                selected_strategy: None,
            });
        }
    }
}

/* ============================================================================
 * Stage B.2: Text Hygiene (Control Chars, HTML Entities, Fullwidth Syntax)
 * ============================================================================ */

fn is_illegal_control_char(c: char) -> bool {
    let code = c as u32;
    matches!(code, 0x00..=0x08 | 0x0B | 0x0C | 0x0E..=0x1F)
}

fn has_html_escaped_praat_syntax(lines: &[TrackedLine]) -> bool {
    for l in lines {
        let low = l.text.to_ascii_lowercase();
        if low.contains("&lt;exists&gt;")
            || low.contains("&lt;absent&gt;")
            || low.contains("&quot;ootextfile&quot;")
            || low.contains("&quot;textgrid&quot;")
            || low.contains("&quot;intervaltier&quot;")
            || low.contains("&quot;texttier&quot;")
            || low.contains("&quot;collection&quot;")
            || low.contains("= &quot;")
            || low.contains("=&quot;")
            || low.trim_start().starts_with("&quot;")
        {
            return true;
        }
    }
    false
}

fn unescape_html_entities_single_pass(s: &str) -> (String, bool) {
    let mut out = String::with_capacity(s.len());
    let mut changed = false;
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            let rest = &s[i..];
            let lower_prefix: String = rest.chars().take(8).collect::<String>().to_ascii_lowercase();
            if lower_prefix.starts_with("&quot;") {
                out.push('"');
                i += 6;
                changed = true;
                continue;
            } else if lower_prefix.starts_with("&lt;") {
                out.push('<');
                i += 4;
                changed = true;
                continue;
            } else if lower_prefix.starts_with("&gt;") {
                out.push('>');
                i += 4;
                changed = true;
                continue;
            } else if lower_prefix.starts_with("&apos;") {
                out.push('\'');
                i += 6;
                changed = true;
                continue;
            } else if lower_prefix.starts_with("&#39;") {
                out.push('\'');
                i += 5;
                changed = true;
                continue;
            } else if lower_prefix.starts_with("&#34;") {
                out.push('"');
                i += 5;
                changed = true;
                continue;
            } else if lower_prefix.starts_with("&amp;") {
                out.push('&');
                i += 5;
                changed = true;
                continue;
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    (out, changed)
}

fn is_fullwidth_quote(c: char) -> bool {
    matches!(c, '“' | '”' | '＂')
}

fn normalize_outer_fullwidth_quotes(val: &str) -> Option<String> {
    let trimmed = val.trim();
    if trimmed.starts_with('"') {
        // Already delimited by ASCII double quotes: NEVER touch inner Chinese punctuation!
        return None;
    }
    let mut chars = trimmed.chars();
    let first = chars.next()?;
    if !is_fullwidth_quote(first) {
        return None;
    }
    let last = trimmed.chars().last()?;
    if trimmed.chars().count() >= 2 && is_fullwidth_quote(last) {
        let inner_start = first.len_utf8();
        let inner_end = trimmed.len() - last.len_utf8();
        let inner = &trimmed[inner_start..inner_end];
        Some(format!("\"{inner}\""))
    } else {
        // Unclosed curly quote at start: replace leading quote only
        let inner = &trimmed[first.len_utf8()..];
        Some(format!("\"{inner}"))
    }
}

fn normalize_fullwidth_praat_line(line: &str) -> (String, bool) {
    let mut changed = false;

    // Preserve leading whitespace
    let lead_len = line.len() - line.trim_start().len();
    let indent = &line[..lead_len];
    let body = line[lead_len..].trim_end();

    // Case 1: Fullwidth `<exists>` / `<absent>` syntax
    let body_low = body.to_ascii_lowercase();
    if body_low.contains("＜exists＞")
        || body_low.contains("＜absent＞")
        || body_low.starts_with("tiers?")
        || body_low.starts_with("tiers？")
    {
        if body.contains('＜') || body.contains('＞') || body.contains('？') {
            let replaced = body
                .replace('？', "?")
                .replace("＜exists＞", "<exists>")
                .replace("＜Exists＞", "<exists>")
                .replace("＜absent＞", "<absent>")
                .replace("＜Absent＞", "<absent>")
                .replace('＜', "<")
                .replace('＞', ">");
            if replaced != body {
                return (format!("{indent}{replaced}"), true);
            }
        }
    }

    // Case 2: Bracket structural lines (`item ［1］：`, `intervals ［2］：`, `points ［1］：`, `item ［］：`)
    if (body_low.starts_with("item")
        || body_low.starts_with("intervals")
        || body_low.starts_with("points"))
        && (body.contains('［') || body.contains('］') || body.contains('：') || body.contains('＝'))
        && !body.contains('"')
    {
        let replaced = body
            .replace('［', "[")
            .replace('］', "]")
            .replace('：', ":")
            .replace('＝', "=");
        if replaced != body {
            return (format!("{indent}{replaced}"), true);
        }
    }

    // Case 3: Key-value lines (`File type = ...`, `text = ...`, `xmin ＝ ...`, etc.)
    // Split at first ASCII `=` or fullwidth `＝`
    let eq_pos = body.find(['=', '＝']);
    if let Some(pos) = eq_pos {
        let eq_char = body[pos..].chars().next().unwrap();
        let lhs_raw = &body[..pos];
        let rhs_raw = &body[pos + eq_char.len_utf8()..];
        let lhs_norm = lhs_raw.replace('：', ":").replace('［', "[").replace('］', "]");
        let lhs_key = lhs_norm.trim().to_ascii_lowercase();
        let is_praat_key = matches!(
            lhs_key.as_str(),
            "file type"
                | "object class"
                | "xmin"
                | "xmax"
                | "size"
                | "class"
                | "name"
                | "text"
                | "number"
                | "mark"
                | "intervals: size"
                | "points: size"
        );
        if is_praat_key {
            let mut new_lhs = lhs_norm;
            if new_lhs != lhs_raw {
                changed = true;
            }
            if eq_char == '＝' {
                changed = true;
            }
            let rhs_trimmed = rhs_raw.trim();
            let is_string_key = matches!(
                lhs_key.as_str(),
                "file type" | "object class" | "class" | "name" | "text" | "mark"
            );
            let new_rhs = if is_string_key {
                if let Some(norm_q) = normalize_outer_fullwidth_quotes(rhs_trimmed) {
                    changed = true;
                    norm_q
                } else {
                    rhs_trimmed.to_string()
                }
            } else {
                rhs_trimmed.to_string()
            };
            if changed {
                let lhs_trim_end = new_lhs.trim_end().to_string();
                new_lhs = lhs_trim_end;
                return (format!("{indent}{new_lhs} = {new_rhs}"), true);
            }
        }
    }

    // Case 4: Standalone ShortText quoted line (`“IntervalTier”`, `“words”`, `“你好”`)
    if !body.starts_with('"') && body.chars().next().is_some_and(is_fullwidth_quote) {
        if let Some(norm_q) = normalize_outer_fullwidth_quotes(body) {
            return (format!("{indent}{norm_q}"), true);
        }
    }

    (line.to_string(), false)
}

fn stage_b_hygiene(
    lines: &mut [TrackedLine],
    options: &ParseOptions,
    issues: &mut Vec<ParseRepairIssue>,
) {
    // 1. Control chars (NUL / illegal control chars)
    let mut ctrl_count = 0usize;
    let mut ctrl_first_line = None;
    let mut ctrl_before = None;
    let mut ctrl_after = None;
    let ctrl_id = "L1_CONTROL_CHARS#1".to_string();
    let ctrl_disabled = is_issue_disabled(options, &ctrl_id);

    for l in lines.iter_mut() {
        if l.text.chars().any(is_illegal_control_char) {
            let removed = l.text.chars().filter(|&c| is_illegal_control_char(c)).count();
            ctrl_count += removed;
            let cleaned: String = l
                .text
                .chars()
                .filter(|&c| !is_illegal_control_char(c))
                .collect();
            if ctrl_first_line.is_none() {
                ctrl_first_line = Some(l.line_no);
                ctrl_before = Some(truncate_snippet(
                    &l.text.replace('\0', "\\0"),
                    80,
                ));
                ctrl_after = Some(truncate_snippet(&cleaned, 80));
            }
            if !ctrl_disabled {
                l.text = cleaned;
            }
        }
    }
    if ctrl_count > 0 {
        let ln = ctrl_first_line.unwrap_or(1);
        issues.push(ParseRepairIssue {
            id: ctrl_id,
            code: "L1_CONTROL_CHARS".to_string(),
            category: RepairCategory::Hygiene,
            severity: RepairSeverity::SafeAuto,
            summary: "清除非法控制字符 / NUL 字节".to_string(),
            detail: format!("共发现 {ctrl_count} 个 NUL 或非法控制字符（首见于第 {ln} 行）。"),
            span: Some(SourceSpan {
                line_start: ln,
                line_end: ln,
                col_start: None,
            }),
            tier_index: None,
            item_index: None,
            before_snippet: ctrl_before,
            after_snippet: ctrl_after,
            applied: !ctrl_disabled,
            configurable_strategies: Vec::new(),
            selected_strategy: None,
        });
    }

    // 2. Context-aware HTML entity unescaping
    if has_html_escaped_praat_syntax(lines) {
        let html_id = "L1_HTML_ENTITY#1".to_string();
        let html_disabled = is_issue_disabled(options, &html_id);
        let mut html_lines = 0usize;
        let mut first_ln = None;
        let mut before = None;
        let mut after = None;
        for l in lines.iter_mut() {
            let (unescaped, changed) = unescape_html_entities_single_pass(&l.text);
            if changed {
                html_lines += 1;
                if first_ln.is_none() {
                    first_ln = Some(l.line_no);
                    before = Some(truncate_snippet(&l.text, 80));
                    after = Some(truncate_snippet(&unescaped, 80));
                }
                if !html_disabled {
                    l.text = unescaped;
                }
            }
        }
        if html_lines > 0 {
            let ln = first_ln.unwrap_or(1);
            issues.push(ParseRepairIssue {
                id: html_id,
                code: "L1_HTML_ENTITY".to_string(),
                category: RepairCategory::Hygiene,
                severity: RepairSeverity::SafeAuto,
                summary: "修复 HTML 实体转义".to_string(),
                detail: format!(
                    "第 {ln} 行等共 {html_lines} 行包含 HTML 转义实体（如 &lt;exists&gt; / &quot;），已还原为标准 Praat 语法字符。"
                ),
                span: Some(SourceSpan {
                    line_start: ln,
                    line_end: ln,
                    col_start: None,
                }),
                tier_index: None,
                item_index: None,
                before_snippet: before,
                after_snippet: after,
                applied: !html_disabled,
                configurable_strategies: Vec::new(),
                selected_strategy: None,
            });
        }
    }

    // 3. Fullwidth syntax normalization (only in Praat syntax positions)
    let fw_id = "L1_FULLWIDTH_SYNTAX#1".to_string();
    let fw_disabled = is_issue_disabled(options, &fw_id);
    let mut fw_lines = 0usize;
    let mut fw_first_ln = None;
    let mut fw_before = None;
    let mut fw_after = None;
    for l in lines.iter_mut() {
        let (norm, changed) = normalize_fullwidth_praat_line(&l.text);
        if changed {
            fw_lines += 1;
            if fw_first_ln.is_none() {
                fw_first_ln = Some(l.line_no);
                fw_before = Some(truncate_snippet(&l.text, 80));
                fw_after = Some(truncate_snippet(&norm, 80));
            }
            if !fw_disabled {
                l.text = norm;
            }
        }
    }
    if fw_lines > 0 {
        let ln = fw_first_ln.unwrap_or(1);
        issues.push(ParseRepairIssue {
            id: fw_id,
            code: "L1_FULLWIDTH_SYNTAX".to_string(),
            category: RepairCategory::Hygiene,
            severity: RepairSeverity::Reviewable,
            summary: "规范化语法位置的全角符号与引号".to_string(),
            detail: format!(
                "第 {ln} 行等共 {fw_lines} 行的 Praat 语法符号（如 ＝ / ＜exists＞ / “”）已转为半角 ASCII，标注文本内部标点保持不变。"
            ),
            span: Some(SourceSpan {
                line_start: ln,
                line_end: ln,
                col_start: None,
            }),
            tier_index: None,
            item_index: None,
            before_snippet: fw_before,
            after_snippet: fw_after,
            applied: !fw_disabled,
            configurable_strategies: Vec::new(),
            selected_strategy: None,
        });
    }
}

/* ============================================================================
 * Numeric Parsing Helpers (Decimal Comma + Non-Finite Detection)
 * ============================================================================ */

enum ParsedNumber {
    Finite(f64),
    DecimalComma { value: f64, raw: String, fixed: String },
    NonFinite,
}

fn is_european_decimal_comma(tok: &str) -> bool {
    let bytes = tok.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    let mut i = 0;
    if bytes[i] == b'+' || bytes[i] == b'-' {
        i += 1;
    }
    let int_start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == int_start || i >= bytes.len() || bytes[i] != b',' {
        return false;
    }
    i += 1; // skip ','
    let frac_start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == frac_start {
        return false;
    }
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return false;
        }
    }
    i == bytes.len()
}

fn is_nonfinite_token(tok: &str) -> bool {
    let t = tok.trim();
    if t.eq_ignore_ascii_case("--undefined--") {
        return true;
    }
    let stripped = t.trim_start_matches(['+', '-']);
    is_nonfinite_keyword(stripped)
}

fn parse_tolerant_f64(raw_tok: &str) -> Option<ParsedNumber> {
    let tok = raw_tok.trim();
    if tok.is_empty() {
        return None;
    }
    if is_nonfinite_token(tok) {
        return Some(ParsedNumber::NonFinite);
    }
    if let Ok(v) = melder_atof(tok) {
        return Some(ParsedNumber::Finite(v));
    }
    // Check rational form `a/b`
    if let Some(slash) = tok.find('/') {
        if !tok[slash + 1..].contains('/') {
            if let (Ok(num), Ok(den)) = (melder_atof(&tok[..slash]), melder_atof(&tok[slash + 1..]))
            {
                if den != 0.0 {
                    let r = num / den;
                    if r.is_finite() {
                        return Some(ParsedNumber::Finite(r));
                    }
                }
                return Some(ParsedNumber::NonFinite);
            }
        }
    }
    // Check European decimal comma (`1,25` -> `1.25`)
    if is_european_decimal_comma(tok) {
        let fixed = tok.replacen(',', ".", 1);
        if let Ok(v) = fixed.parse::<f64>() {
            if v.is_finite() {
                return Some(ParsedNumber::DecimalComma {
                    value: v,
                    raw: tok.to_string(),
                    fixed,
                });
            }
            return Some(ParsedNumber::NonFinite);
        }
    }
    // Check overflowing decimal float (`1e999`) -> NonFinite
    if let Ok(v) = tok.parse::<f64>() {
        if !v.is_finite() {
            return Some(ParsedNumber::NonFinite);
        }
    }
    None
}

fn parse_number_with_issue(
    raw_tok: &str,
    line_no: usize,
    tier_index: Option<usize>,
    item_index: Option<usize>,
    options: &ParseOptions,
    issues: &mut Vec<ParseRepairIssue>,
) -> Option<f64> {
    match parse_tolerant_f64(raw_tok)? {
        ParsedNumber::Finite(v) => Some(v),
        ParsedNumber::DecimalComma { value, raw, fixed } => {
            let base_id = format!("L3_DECIMAL_COMMA#l{line_no}");
            let mut id = base_id.clone();
            let mut dup = 2usize;
            while issues.iter().any(|x| x.id == id) {
                id = format!("{base_id}_{dup}");
                dup += 1;
            }
            let disabled = is_issue_disabled(options, &id);
            issues.push(ParseRepairIssue {
                id,
                code: "L3_DECIMAL_COMMA".to_string(),
                category: RepairCategory::Semantic,
                severity: RepairSeverity::Reviewable,
                summary: "修复欧式小数逗号为小数点".to_string(),
                detail: format!("第 {line_no} 行：数值 \"{raw}\" 已转换为标准小数 \"{fixed}\"。"),
                span: Some(SourceSpan {
                    line_start: line_no,
                    line_end: line_no,
                    col_start: None,
                }),
                tier_index,
                item_index,
                before_snippet: Some(raw),
                after_snippet: Some(fixed),
                applied: !disabled,
                configurable_strategies: Vec::new(),
                selected_strategy: None,
            });
            if disabled {
                None
            } else {
                Some(value)
            }
        }
        ParsedNumber::NonFinite => {
            // Defer reporting & interpolation to Stage D so neighboring boundaries are known
            Some(f64::NAN)
        }
    }
}

/* ============================================================================
 * Stage C: Anchor-Guided Fault-Tolerant Text Parsing
 * ============================================================================ */

fn is_comment_line(trimmed: &str) -> bool {
    trimmed.starts_with('#') || trimmed.starts_with("//") || trimmed.starts_with('!')
}

fn is_nonstandard_comment(trimmed: &str) -> bool {
    trimmed.starts_with('#') || trimmed.starts_with("//") || trimmed.starts_with('!')
}

fn has_long_text_anchors(lines: &[TrackedLine]) -> bool {
    for l in lines {
        let low = l.text.trim().to_ascii_lowercase();
        if low.starts_with("xmin =")
            || low.starts_with("xmax =")
            || low.starts_with("item [")
            || low.starts_with("intervals [")
            || low.starts_with("intervals: size")
            || low.starts_with("points [")
            || low.starts_with("points: size")
            || low.starts_with("tiers?")
            || low.starts_with("class =")
            || low.starts_with("text =")
            || low.starts_with("mark =")
        {
            return true;
        }
    }
    false
}

fn is_chronological_doc(lines: &[TrackedLine]) -> bool {
    for l in lines {
        let t = l.text.trim();
        if t.is_empty() || is_comment_line(t) {
            continue;
        }
        return t
            .to_ascii_lowercase()
            .contains("praat chronological textgrid text file");
    }
    false
}

fn has_any_praat_anchor(lines: &[TrackedLine]) -> bool {
    let mut has_xmin = false;
    let mut has_xmax = false;
    for l in lines {
        let t = l.text.trim();
        let low = t.to_ascii_lowercase();
        if low.contains("ootextfile")
            || low.contains("object class")
            || low.contains("praat chronological textgrid")
            || low.contains("tiers?")
            || low.contains("<exists>")
            || low.contains("<absent>")
            || low.contains("\"intervaltier\"")
            || low.contains("\"texttier\"")
            || low.contains("\"marktier\"")
            || low.starts_with("item [")
            || low.starts_with("intervals [")
            || low.starts_with("points [")
            || low.starts_with("intervals: size")
            || low.starts_with("points: size")
        {
            return true;
        }
        if low.starts_with("xmin =") {
            has_xmin = true;
        }
        if low.starts_with("xmax =") {
            has_xmax = true;
        }
    }
    has_xmin && has_xmax
}

fn stage_c_parse_tolerant(
    lines: &[TrackedLine],
    filename: &str,
    options: &ParseOptions,
    issues: &mut Vec<ParseRepairIssue>,
) -> Result<(ParsedDocument, String), CoreError> {
    if !has_any_praat_anchor(lines) {
        return Err(CoreError::Parse(
            "Unrecognized Praat TextGrid or Collection file".into(),
        ));
    }

    if is_chronological_doc(lines) {
        let tg = parse_chronological_tolerant(lines, filename, options, issues)?;
        return Ok((
            ParsedDocument {
                source_format: "chronological".to_string(),
                items: vec![CollectionItem::TextGrid(tg)],
            },
            "TextGrid".to_string(),
        ));
    }

    if has_long_text_anchors(lines) {
        return parse_long_text_tolerant(lines, filename, options, issues);
    }

    parse_short_text_tolerant(lines, filename, options, issues)
}

/* ============================================================================
 * LongText Anchor-Guided Fault-Tolerant Parser
 * ============================================================================ */

fn is_structural_anchor_line(trimmed: &str) -> bool {
    if trimmed.is_empty() {
        return false;
    }
    let low = trimmed.to_ascii_lowercase();
    low.starts_with("intervals [")
        || low.starts_with("intervals[")
        || low.starts_with("intervals:")
        || low.starts_with("points [")
        || low.starts_with("points[")
        || low.starts_with("points:")
        || low.starts_with("item [")
        || low.starts_with("item[")
        || low.starts_with("xmin =")
        || low.starts_with("xmin=")
        || low.starts_with("xmax =")
        || low.starts_with("xmax=")
        || low.starts_with("number =")
        || low.starts_with("number=")
        || low.starts_with("size =")
        || low.starts_with("size=")
        || low.starts_with("class =")
        || low.starts_with("class=")
        || low.starts_with("name =")
        || low.starts_with("name=")
        || low.starts_with("text =")
        || low.starts_with("text=")
        || low.starts_with("mark =")
        || low.starts_with("mark=")
        || low.starts_with("tiers?")
        || low.starts_with("file type")
        || low.starts_with("object class")
}

/// Checks if `raw` (trimmed) is a strictly valid Praat double-quoted literal:
/// starts with `"`, ends with `"`, and every interior `"` is paired (`""`).
fn try_decode_strict_praat_string(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.len() < 2 || !s.starts_with('"') || !s.ends_with('"') {
        return None;
    }
    let inner = &s[1..s.len() - 1];
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '"' {
            if chars.peek() == Some(&'"') {
                chars.next();
                out.push('"');
            } else {
                return None;
            }
        } else {
            out.push(c);
        }
    }
    Some(out)
}

enum DecodedPraatString {
    Clean(String),
    UnescapedInner {
        text: String,
        raw: String,
    },
    UnclosedTail {
        text: String,
        raw: String,
    },
}

/// Reads a Praat quoted string value starting on `lines[idx]` after `=`.
/// Advances `idx` past any continuation lines consumed by a multi-line string.
fn read_long_text_string_value(
    lines: &[TrackedLine],
    idx: &mut usize,
    first_rhs: &str,
) -> (DecodedPraatString, usize) {
    let start_line = lines[*idx].line_no;
    let first_trim = first_rhs.trim();

    // Fast path: strictly valid single-line Praat string
    if let Some(clean) = try_decode_strict_praat_string(first_trim) {
        return (DecodedPraatString::Clean(clean), start_line);
    }

    // If it doesn't start with `"`, return raw unquoted value
    if !first_trim.starts_with('"') {
        return (
            DecodedPraatString::UnescapedInner {
                text: first_trim.to_string(),
                raw: first_trim.to_string(),
            },
            start_line,
        );
    }

    // Check if the single line starts & ends with `"` AND the next non-empty line is a structural
    // anchor or EOF -> this is an unescaped inner quote on a single line (e.g. `text = "he said "hi" ok"`).
    let next_is_anchor_or_eof = {
        let mut k = *idx + 1;
        while k < lines.len() && lines[k].text.trim().is_empty() {
            k += 1;
        }
        k >= lines.len()
            || is_structural_anchor_line(lines[k].text.trim())
            || is_comment_line(lines[k].text.trim())
    };

    if first_trim.len() >= 2 && first_trim.ends_with('"') && next_is_anchor_or_eof {
        let inner = &first_trim[1..first_trim.len() - 1];
        let text = decode_unescaped_inner_quotes(inner);
        return (
            DecodedPraatString::UnescapedInner {
                text,
                raw: first_trim.to_string(),
            },
            start_line,
        );
    }

    // Speculative multi-line lookahead until closing valid string or structural anchor or EOF
    let mut acc = first_rhs.trim_start().to_string();
    let mut scan = *idx + 1;
    let mut best_unescaped: Option<(String, String, usize, usize)> = None;
    if first_trim.len() >= 2 && first_trim.ends_with('"') {
        let inner = &first_trim[1..first_trim.len() - 1];
        best_unescaped = Some((
            decode_unescaped_inner_quotes(inner),
            first_trim.to_string(),
            *idx,
            start_line,
        ));
    }

    while scan < lines.len() {
        let next_trim = lines[scan].text.trim();
        if is_structural_anchor_line(next_trim) {
            break;
        }
        acc.push('\n');
        acc.push_str(&lines[scan].text);
        let cur_line = lines[scan].line_no;
        if let Some(clean) = try_decode_strict_praat_string(acc.trim_end()) {
            *idx = scan;
            return (DecodedPraatString::Clean(clean), cur_line);
        }
        let after_is_anchor_or_eof = {
            let mut k = scan + 1;
            while k < lines.len() && lines[k].text.trim().is_empty() {
                k += 1;
            }
            k >= lines.len()
                || is_structural_anchor_line(lines[k].text.trim())
                || is_comment_line(lines[k].text.trim())
        };
        if acc.trim_end().ends_with('"') && after_is_anchor_or_eof {
            let trimmed = acc.trim_end();
            let inner = &trimmed[1..trimmed.len() - 1];
            let text = decode_unescaped_inner_quotes(inner);
            *idx = scan;
            return (
                DecodedPraatString::UnescapedInner {
                    text,
                    raw: trimmed.to_string(),
                },
                cur_line,
            );
        }
        scan += 1;
    }

    if let Some((text, raw, new_idx, end_ln)) = best_unescaped {
        *idx = new_idx;
        return (DecodedPraatString::UnescapedInner { text, raw }, end_ln);
    }

    // Truly unclosed string (missing closing `"`) — advance past non-anchor lines consumed
    let mut final_acc = first_rhs.trim_start().to_string();
    let mut end_line = start_line;
    let mut s2 = *idx + 1;
    while s2 < lines.len() {
        let next_trim = lines[s2].text.trim();
        if is_structural_anchor_line(next_trim) || is_comment_line(next_trim) {
            break;
        }
        final_acc.push('\n');
        final_acc.push_str(&lines[s2].text);
        end_line = lines[s2].line_no;
        *idx = s2;
        s2 += 1;
    }
    let trimmed = final_acc.trim_end();
    let inner = &trimmed[1..];
    let text = decode_unescaped_inner_quotes(inner);
    (
        DecodedPraatString::UnclosedTail {
            text,
            raw: trimmed.to_string(),
        },
        end_line,
    )
}

fn decode_unescaped_inner_quotes(inner: &str) -> String {
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '"' {
            if chars.peek() == Some(&'"') {
                chars.next();
            }
            out.push('"');
        } else {
            out.push(c);
        }
    }
    out
}

fn parse_bracket_index(trimmed: &str, keyword: &str) -> Option<Option<i64>> {
    let low = trimmed.to_ascii_lowercase();
    let rest = low.strip_prefix(keyword)?;
    let rest = rest.trim_start();
    let rest = rest.strip_prefix('[')?;
    let close = rest.find(']')?;
    let inside = rest[..close].trim();
    if inside.is_empty() {
        return Some(None); // e.g. `item []:`
    }
    let idx = inside.parse::<i64>().ok()?;
    Some(Some(idx))
}

fn split_kv_line(trimmed: &str) -> Option<(&str, &str)> {
    let eq = trimmed.find('=')?;
    Some((trimmed[..eq].trim(), trimmed[eq + 1..].trim()))
}

struct PendingInterval {
    xmin: Option<f64>,
    xmax: Option<f64>,
    text: Option<String>,
    unclosed_quote: bool,
    start_line: usize,
    end_line: usize,
    raw_snippet: String,
}

struct PendingPoint {
    number: Option<f64>,
    mark: Option<String>,
    unclosed_quote: bool,
    start_line: usize,
    end_line: usize,
    raw_snippet: String,
}

struct TierBuilder {
    kind: TierKind,
    name: String,
    xmin: Option<f64>,
    xmax: Option<f64>,
    declared_size: Option<(i64, usize)>,
    intervals: Vec<Interval>,
    points: Vec<TextPoint>,
    item_indices_seen: Vec<(i64, usize)>,
    pending_iv: Option<PendingInterval>,
    pending_pt: Option<PendingPoint>,
    tier_index: usize,
}

impl TierBuilder {
    fn new(tier_index: usize, kind: TierKind) -> Self {
        Self {
            kind,
            name: String::new(),
            xmin: None,
            xmax: None,
            declared_size: None,
            intervals: Vec::new(),
            points: Vec::new(),
            item_indices_seen: Vec::new(),
            pending_iv: None,
            pending_pt: None,
            tier_index,
        }
    }

    fn flush_pending(&mut self, options: &ParseOptions, issues: &mut Vec<ParseRepairIssue>) {
        if let Some(piv) = self.pending_iv.take() {
            let is_complete =
                piv.xmin.is_some() && piv.xmax.is_some() && piv.text.is_some() && !piv.unclosed_quote;
            if is_complete {
                self.intervals.push(Interval {
                    xmin: piv.xmin.unwrap(),
                    xmax: piv.xmax.unwrap(),
                    text: piv.text.unwrap(),
                });
            } else if piv.xmin.is_some() || piv.xmax.is_some() || piv.text.is_some() {
                let item_idx = self.intervals.len();
                let id = format!("L2_TRUNCATED_RECORD#t{}_i{item_idx}", self.tier_index);
                let disabled = is_issue_disabled(options, &id);
                let tier_xmax = self.xmax.unwrap_or(f64::NAN);
                let iv_xmin = piv.xmin.unwrap_or_else(|| {
                    self.intervals
                        .last()
                        .map(|iv| iv.xmax)
                        .or(self.xmin)
                        .unwrap_or(0.0)
                });
                let can_fill = iv_xmin.is_finite()
                    && (piv.xmax.is_some_and(|x| x.is_finite())
                        || (tier_xmax.is_finite() && tier_xmax > iv_xmin));
                let default_strat = if can_fill {
                    "fillToTierMax"
                } else {
                    "dropTruncated"
                };
                let chosen = if disabled {
                    "dropTruncated"
                } else {
                    match strategy_override(options, &id) {
                        Some("dropTruncated") => "dropTruncated",
                        Some("fillToTierMax") => "fillToTierMax",
                        _ => default_strat,
                    }
                };
                let filled_xmax = piv.xmax.unwrap_or_else(|| {
                    if tier_xmax.is_finite() && tier_xmax >= iv_xmin {
                        tier_xmax
                    } else {
                        iv_xmin
                    }
                });
                let filled_text = piv.text.unwrap_or_default();
                let reason = if piv.unclosed_quote {
                    "文本引号未闭合"
                } else if piv.xmax.is_none() {
                    "缺少 xmax 与 text 字段"
                } else {
                    "缺少 text 字段"
                };
                let action_desc = if chosen == "fillToTierMax" {
                    format!("按策略 fillToTierMax 补全至 xmax = {filled_xmax}")
                } else {
                    "按策略 dropTruncated 丢弃该残缺记录".to_string()
                };

                if chosen == "fillToTierMax" {
                    self.intervals.push(Interval {
                        xmin: iv_xmin,
                        xmax: filled_xmax,
                        text: filled_text.clone(),
                    });
                }

                issues.push(ParseRepairIssue {
                    id,
                    code: "L2_TRUNCATED_RECORD".to_string(),
                    category: RepairCategory::Syntax,
                    severity: RepairSeverity::HeuristicLossy,
                    summary: "恢复截断的尾部区间记录".to_string(),
                    detail: format!(
                        "第 {}–{} 行（第 {} 层第 {} 条记录）：{reason}，已保留前序全部完整记录并{action_desc}。",
                        piv.start_line,
                        piv.end_line,
                        self.tier_index + 1,
                        item_idx + 1
                    ),
                    span: Some(SourceSpan {
                        line_start: piv.start_line,
                        line_end: piv.end_line,
                        col_start: None,
                    }),
                    tier_index: Some(self.tier_index),
                    item_index: Some(item_idx),
                    before_snippet: Some(truncate_snippet(&piv.raw_snippet, 80)),
                    after_snippet: Some(if chosen == "fillToTierMax" {
                        format!("xmin = {iv_xmin}, xmax = {filled_xmax}, text = \"{filled_text}\"")
                    } else {
                        "(已丢弃残缺记录)".to_string()
                    }),
                    applied: !disabled,
                    configurable_strategies: vec![
                        "dropTruncated".to_string(),
                        "fillToTierMax".to_string(),
                    ],
                    selected_strategy: Some(chosen.to_string()),
                });
            }
        }

        if let Some(ppt) = self.pending_pt.take() {
            let is_complete = ppt.number.is_some() && ppt.mark.is_some() && !ppt.unclosed_quote;
            if is_complete {
                self.points.push(TextPoint {
                    number: ppt.number.unwrap(),
                    mark: ppt.mark.unwrap(),
                });
            } else if ppt.number.is_some() || ppt.mark.is_some() {
                let item_idx = self.points.len();
                let id = format!("L2_TRUNCATED_RECORD#t{}_i{item_idx}", self.tier_index);
                let disabled = is_issue_disabled(options, &id);
                let default_strat = if ppt.number.is_some() {
                    "fillToTierMax"
                } else {
                    "dropTruncated"
                };
                let chosen = if disabled {
                    "dropTruncated"
                } else {
                    match strategy_override(options, &id) {
                        Some("dropTruncated") => "dropTruncated",
                        Some("fillToTierMax") => "fillToTierMax",
                        _ => default_strat,
                    }
                };
                let num = ppt.number.unwrap_or_else(|| self.xmin.unwrap_or(0.0));
                let mark = ppt.mark.unwrap_or_default();
                if chosen == "fillToTierMax" {
                    self.points.push(TextPoint {
                        number: num,
                        mark: mark.clone(),
                    });
                }
                issues.push(ParseRepairIssue {
                    id,
                    code: "L2_TRUNCATED_RECORD".to_string(),
                    category: RepairCategory::Syntax,
                    severity: RepairSeverity::HeuristicLossy,
                    summary: "恢复截断的尾部点记录".to_string(),
                    detail: format!(
                        "第 {}–{} 行（第 {} 层第 {} 条点记录）不完整，已保留前序全部完整记录。",
                        ppt.start_line,
                        ppt.end_line,
                        self.tier_index + 1,
                        item_idx + 1
                    ),
                    span: Some(SourceSpan {
                        line_start: ppt.start_line,
                        line_end: ppt.end_line,
                        col_start: None,
                    }),
                    tier_index: Some(self.tier_index),
                    item_index: Some(item_idx),
                    before_snippet: Some(truncate_snippet(&ppt.raw_snippet, 80)),
                    after_snippet: Some(if chosen == "fillToTierMax" {
                        format!("number = {num}, mark = \"{mark}\"")
                    } else {
                        "(已丢弃残缺记录)".to_string()
                    }),
                    applied: !disabled,
                    configurable_strategies: vec![
                        "dropTruncated".to_string(),
                        "fillToTierMax".to_string(),
                    ],
                    selected_strategy: Some(chosen.to_string()),
                });
            }
        }
    }

    fn finish(
        mut self,
        tg_xmin: Option<f64>,
        tg_xmax: Option<f64>,
        options: &ParseOptions,
        issues: &mut Vec<ParseRepairIssue>,
    ) -> Tier {
        self.flush_pending(options, issues);

        // Check index sequence (`intervals [1]`, `[3]`, `[3]`)
        let mut idx_anomaly = None;
        for (pos, &(seen, ln)) in self.item_indices_seen.iter().enumerate() {
            if seen != (pos as i64) + 1 {
                idx_anomaly = Some((seen, pos + 1, ln));
                break;
            }
        }
        if let Some((seen, expected, ln)) = idx_anomaly {
            let id = format!("L2_INDEX_NORMALIZED#t{}", self.tier_index);
            let disabled = is_issue_disabled(options, &id);
            issues.push(ParseRepairIssue {
                id,
                code: "L2_INDEX_NORMALIZED".to_string(),
                category: RepairCategory::Syntax,
                severity: RepairSeverity::SafeAuto,
                summary: "规范化非连续或重复的条目编号".to_string(),
                detail: format!(
                    "第 {ln} 行（第 {} 层）：条目索引 [{seen}] 与预期 [{expected}] 不连续或重复，已自动重排为连续编号。",
                    self.tier_index + 1
                ),
                span: Some(SourceSpan {
                    line_start: ln,
                    line_end: ln,
                    col_start: None,
                }),
                tier_index: Some(self.tier_index),
                item_index: None,
                before_snippet: Some(format!("[{seen}]")),
                after_snippet: Some(format!("[{expected}]")),
                applied: !disabled,
                configurable_strategies: Vec::new(),
                selected_strategy: None,
            });
        }

        // Check declared size vs actual count
        let actual_len = match self.kind {
            TierKind::IntervalTier => self.intervals.len(),
            TierKind::TextTier => self.points.len(),
        };
        if let Some((decl, ln)) = self.declared_size {
            if decl != actual_len as i64 {
                let id = format!("L2_COUNT_MISMATCH#t{}", self.tier_index);
                let disabled = is_issue_disabled(options, &id);
                let kind_kw = match self.kind {
                    TierKind::IntervalTier => "intervals",
                    TierKind::TextTier => "points",
                };
                issues.push(ParseRepairIssue {
                    id,
                    code: "L2_COUNT_MISMATCH".to_string(),
                    category: RepairCategory::Syntax,
                    severity: RepairSeverity::SafeAuto,
                    summary: "修正层内条目数量声明 (size) 不一致".to_string(),
                    detail: format!(
                        "第 {ln} 行（第 {} 层 \"{}\"）：声明 {kind_kw}: size = {decl}，实际解析到 {actual_len} 条记录，已按实际数量重算。",
                        self.tier_index + 1,
                        self.name
                    ),
                    span: Some(SourceSpan {
                        line_start: ln,
                        line_end: ln,
                        col_start: None,
                    }),
                    tier_index: Some(self.tier_index),
                    item_index: None,
                    before_snippet: Some(format!("{kind_kw}: size = {decl}")),
                    after_snippet: Some(format!("{kind_kw}: size = {actual_len}")),
                    applied: !disabled,
                    configurable_strategies: Vec::new(),
                    selected_strategy: None,
                });
            }
        }

        let xmin = self.xmin.unwrap_or_else(|| {
            match self.kind {
                TierKind::IntervalTier => self
                    .intervals
                    .iter()
                    .map(|iv| iv.xmin)
                    .filter(|v| v.is_finite())
                    .fold(f64::INFINITY, f64::min),
                TierKind::TextTier => self
                    .points
                    .iter()
                    .map(|pt| pt.number)
                    .filter(|v| v.is_finite())
                    .fold(f64::INFINITY, f64::min),
            }
            .pipe_or_else(|v| if v.is_finite() { v } else { tg_xmin.unwrap_or(0.0) })
        });
        let xmax = self.xmax.unwrap_or_else(|| {
            match self.kind {
                TierKind::IntervalTier => self
                    .intervals
                    .iter()
                    .map(|iv| iv.xmax)
                    .filter(|v| v.is_finite())
                    .fold(f64::NEG_INFINITY, f64::max),
                TierKind::TextTier => self
                    .points
                    .iter()
                    .map(|pt| pt.number)
                    .filter(|v| v.is_finite())
                    .fold(f64::NEG_INFINITY, f64::max),
            }
            .pipe_or_else(|v| {
                if v.is_finite() {
                    v
                } else {
                    tg_xmax.unwrap_or(xmin.max(0.0))
                }
            })
        });

        Tier {
            kind: self.kind,
            name: self.name,
            xmin,
            xmax,
            intervals: self.intervals,
            points: self.points,
            display_num: None,
        }
    }
}

trait PipeExt: Sized {
    fn pipe_or_else<F: FnOnce(Self) -> Self>(self, f: F) -> Self {
        f(self)
    }
}
impl PipeExt for f64 {}

fn parse_long_text_tolerant(
    lines: &[TrackedLine],
    filename: &str,
    options: &ParseOptions,
    issues: &mut Vec<ParseRepairIssue>,
) -> Result<(ParsedDocument, String), CoreError> {
    let mut has_file_type = false;
    let mut has_object_class = false;
    let mut object_class = String::new();
    let mut has_tiers_flag = false;
    let mut tiers_absent = false;

    let mut tg_xmin: Option<f64> = None;
    let mut tg_xmax: Option<f64> = None;
    let mut declared_tier_count: Option<(i64, usize)> = None;
    let mut tier_indices_seen: Vec<(i64, usize)> = Vec::new();
    let mut tiers: Vec<Tier> = Vec::new();
    let mut current_tier: Option<TierBuilder> = None;

    let mut comment_or_garbage_count = 0usize;
    let mut first_garbage_line = None;
    let mut first_garbage_sample = None;
    let mut has_real_garbage = false;

    let mut idx = 0usize;
    while idx < lines.len() {
        let line_no = lines[idx].line_no;
        let trimmed = lines[idx].text.trim();

        if trimmed.is_empty() {
            idx += 1;
            continue;
        }

        if is_nonstandard_comment(trimmed) {
            comment_or_garbage_count += 1;
            if first_garbage_line.is_none() {
                first_garbage_line = Some(line_no);
                first_garbage_sample = Some(truncate_snippet(trimmed, 80));
            }
            idx += 1;
            continue;
        }

        let low = trimmed.to_ascii_lowercase();

        // Check `item [k]:` (new tier) or `item []:`
        if let Some(opt_idx) = parse_bracket_index(trimmed, "item") {
            if let Some(k) = opt_idx {
                if let Some(tb) = current_tier.take() {
                    tiers.push(tb.finish(tg_xmin, tg_xmax, options, issues));
                }
                if tiers.len() < MAX_RECOVERED_TIERS {
                    tier_indices_seen.push((k, line_no));
                    current_tier = Some(TierBuilder::new(tiers.len(), TierKind::IntervalTier));
                }
            }
            idx += 1;
            continue;
        }

        // Check `intervals [k]:`
        if let Some(opt_idx) = parse_bracket_index(trimmed, "intervals") {
            if let Some(k) = opt_idx {
                if current_tier.is_none() {
                    // Standalone IntervalTier without `item [1]:`
                    let mut tb = TierBuilder::new(tiers.len(), TierKind::IntervalTier);
                    tb.name = filename.to_string();
                    tb.xmin = tg_xmin;
                    tb.xmax = tg_xmax;
                    current_tier = Some(tb);
                }
                if let Some(tb) = current_tier.as_mut() {
                    tb.flush_pending(options, issues);
                    tb.kind = TierKind::IntervalTier;
                    if tb.intervals.len() < MAX_RECOVERED_ITEMS_PER_TIER {
                        tb.item_indices_seen.push((k, line_no));
                        tb.pending_iv = Some(PendingInterval {
                            xmin: None,
                            xmax: None,
                            text: None,
                            unclosed_quote: false,
                            start_line: line_no,
                            end_line: line_no,
                            raw_snippet: trimmed.to_string(),
                        });
                    }
                }
            }
            idx += 1;
            continue;
        }

        // Check `points [k]:`
        if let Some(opt_idx) = parse_bracket_index(trimmed, "points") {
            if let Some(k) = opt_idx {
                if current_tier.is_none() {
                    let mut tb = TierBuilder::new(tiers.len(), TierKind::TextTier);
                    tb.name = filename.to_string();
                    tb.xmin = tg_xmin;
                    tb.xmax = tg_xmax;
                    current_tier = Some(tb);
                }
                if let Some(tb) = current_tier.as_mut() {
                    tb.flush_pending(options, issues);
                    tb.kind = TierKind::TextTier;
                    if tb.points.len() < MAX_RECOVERED_ITEMS_PER_TIER {
                        tb.item_indices_seen.push((k, line_no));
                        tb.pending_pt = Some(PendingPoint {
                            number: None,
                            mark: None,
                            unclosed_quote: false,
                            start_line: line_no,
                            end_line: line_no,
                            raw_snippet: trimmed.to_string(),
                        });
                    }
                }
            }
            idx += 1;
            continue;
        }

        // Check `tiers? <exists>` / `tiers? <absent>`
        if low.starts_with("tiers?") || low == "<exists>" || low == "<absent>" {
            has_tiers_flag = true;
            if low.contains("<absent>") {
                tiers_absent = true;
            }
            idx += 1;
            continue;
        }

        // Key = Value lines
        if let Some((key_raw, rhs_raw)) = split_kv_line(trimmed) {
            let key = key_raw.to_ascii_lowercase();
            match key.as_str() {
                "file type" => {
                    has_file_type = true;
                    idx += 1;
                    continue;
                }
                "object class" => {
                    has_object_class = true;
                    let (decoded, _) = read_long_text_string_value(lines, &mut idx, rhs_raw);
                    let cls = match decoded {
                        DecodedPraatString::Clean(s)
                        | DecodedPraatString::UnescapedInner { text: s, .. }
                        | DecodedPraatString::UnclosedTail { text: s, .. } => s,
                    };
                    object_class = split_class_token(&cls).0.to_string();
                    idx += 1;
                    continue;
                }
                "class" => {
                    if current_tier.is_none() && tiers.len() < MAX_RECOVERED_TIERS {
                        current_tier = Some(TierBuilder::new(tiers.len(), TierKind::IntervalTier));
                    }
                    let (decoded, _) = read_long_text_string_value(lines, &mut idx, rhs_raw);
                    let cls = match decoded {
                        DecodedPraatString::Clean(s)
                        | DecodedPraatString::UnescapedInner { text: s, .. }
                        | DecodedPraatString::UnclosedTail { text: s, .. } => s,
                    };
                    let (cls_name, _) = split_class_token(&cls);
                    if let Some(tb) = current_tier.as_mut() {
                        tb.kind = match cls_name {
                            "TextTier" | "MarkTier" => TierKind::TextTier,
                            _ => TierKind::IntervalTier,
                        };
                    }
                    idx += 1;
                    continue;
                }
                "name" => {
                    if current_tier.is_none() && tiers.len() < MAX_RECOVERED_TIERS {
                        current_tier = Some(TierBuilder::new(tiers.len(), TierKind::IntervalTier));
                    }
                    let t_idx = current_tier.as_ref().map(|tb| tb.tier_index);
                    let (decoded, end_ln) = read_long_text_string_value(lines, &mut idx, rhs_raw);
                    let name_val = match decoded {
                        DecodedPraatString::Clean(s) => s,
                        DecodedPraatString::UnescapedInner { text, raw }
                        | DecodedPraatString::UnclosedTail { text, raw } => {
                            record_unescaped_quote_issue(
                                line_no,
                                end_ln,
                                t_idx,
                                None,
                                &raw,
                                &text,
                                options,
                                issues,
                            );
                            text
                        }
                    };
                    if let Some(tb) = current_tier.as_mut() {
                        tb.name = name_val;
                    }
                    idx += 1;
                    continue;
                }
                "intervals: size" | "points: size" => {
                    let kind = if key.starts_with("points") {
                        TierKind::TextTier
                    } else {
                        TierKind::IntervalTier
                    };
                    if current_tier.is_none() && tiers.len() < MAX_RECOVERED_TIERS {
                        let mut tb = TierBuilder::new(tiers.len(), kind);
                        tb.name = filename.to_string();
                        tb.xmin = tg_xmin;
                        tb.xmax = tg_xmax;
                        current_tier = Some(tb);
                    }
                    if let Some(tb) = current_tier.as_mut() {
                        tb.kind = kind;
                        if let Ok(n) = rhs_raw.split_whitespace().next().unwrap_or("").parse::<i64>()
                        {
                            tb.declared_size = Some((n, line_no));
                        }
                    }
                    idx += 1;
                    continue;
                }
                "size" => {
                    if let Ok(n) = rhs_raw.split_whitespace().next().unwrap_or("").parse::<i64>() {
                        if let Some(tb) = current_tier.as_mut() {
                            tb.declared_size = Some((n, line_no));
                        } else {
                            declared_tier_count = Some((n, line_no));
                        }
                    }
                    idx += 1;
                    continue;
                }
                "xmin" => {
                    let tok = rhs_raw.split_whitespace().next().unwrap_or("");
                    let (t_idx, i_idx) = match current_tier.as_ref() {
                        Some(tb) if tb.pending_iv.is_some() => {
                            (Some(tb.tier_index), Some(tb.intervals.len()))
                        }
                        Some(tb) => (Some(tb.tier_index), None),
                        None => (None, None),
                    };
                    if let Some(v) =
                        parse_number_with_issue(tok, line_no, t_idx, i_idx, options, issues)
                    {
                        if let Some(tb) = current_tier.as_mut() {
                            if let Some(piv) = tb.pending_iv.as_mut() {
                                piv.xmin = Some(v);
                                piv.end_line = line_no;
                                piv.raw_snippet.push_str(&format!("; xmin = {tok}"));
                            } else {
                                tb.xmin = Some(v);
                            }
                        } else {
                            tg_xmin = Some(v);
                        }
                    }
                    idx += 1;
                    continue;
                }
                "xmax" => {
                    let tok = rhs_raw.split_whitespace().next().unwrap_or("");
                    let (t_idx, i_idx) = match current_tier.as_ref() {
                        Some(tb) if tb.pending_iv.is_some() => {
                            (Some(tb.tier_index), Some(tb.intervals.len()))
                        }
                        Some(tb) => (Some(tb.tier_index), None),
                        None => (None, None),
                    };
                    if let Some(v) =
                        parse_number_with_issue(tok, line_no, t_idx, i_idx, options, issues)
                    {
                        if let Some(tb) = current_tier.as_mut() {
                            if let Some(piv) = tb.pending_iv.as_mut() {
                                piv.xmax = Some(v);
                                piv.end_line = line_no;
                                piv.raw_snippet.push_str(&format!("; xmax = {tok}"));
                            } else {
                                tb.xmax = Some(v);
                            }
                        } else {
                            tg_xmax = Some(v);
                        }
                    }
                    idx += 1;
                    continue;
                }
                "number" | "time" => {
                    let tok = rhs_raw.split_whitespace().next().unwrap_or("");
                    let (t_idx, i_idx) = match current_tier.as_ref() {
                        Some(tb) => (Some(tb.tier_index), Some(tb.points.len())),
                        None => (None, None),
                    };
                    if let Some(v) =
                        parse_number_with_issue(tok, line_no, t_idx, i_idx, options, issues)
                    {
                        if let Some(tb) = current_tier.as_mut() {
                            tb.kind = TierKind::TextTier;
                            if tb.pending_pt.is_none() {
                                tb.pending_pt = Some(PendingPoint {
                                    number: None,
                                    mark: None,
                                    unclosed_quote: false,
                                    start_line: line_no,
                                    end_line: line_no,
                                    raw_snippet: trimmed.to_string(),
                                });
                            }
                            if let Some(ppt) = tb.pending_pt.as_mut() {
                                ppt.number = Some(v);
                                ppt.end_line = line_no;
                            }
                        }
                    }
                    idx += 1;
                    continue;
                }
                "text" => {
                    let (t_idx, i_idx) = match current_tier.as_ref() {
                        Some(tb) => (Some(tb.tier_index), Some(tb.intervals.len())),
                        None => (None, None),
                    };
                    let (decoded, end_ln) = read_long_text_string_value(lines, &mut idx, rhs_raw);
                    if let Some(tb) = current_tier.as_mut() {
                        if let Some(piv) = tb.pending_iv.as_mut() {
                            piv.end_line = end_ln;
                            match decoded {
                                DecodedPraatString::Clean(s) => {
                                    piv.text = Some(s);
                                }
                                DecodedPraatString::UnescapedInner { text, raw } => {
                                    record_unescaped_quote_issue(
                                        line_no, end_ln, t_idx, i_idx, &raw, &text, options, issues,
                                    );
                                    piv.text = Some(text);
                                }
                                DecodedPraatString::UnclosedTail { text, raw } => {
                                    piv.text = Some(text);
                                    piv.unclosed_quote = true;
                                    piv.raw_snippet.push_str(&format!("; text = {raw}"));
                                }
                            }
                        }
                    }
                    idx += 1;
                    continue;
                }
                "mark" => {
                    let (t_idx, i_idx) = match current_tier.as_ref() {
                        Some(tb) => (Some(tb.tier_index), Some(tb.points.len())),
                        None => (None, None),
                    };
                    let (decoded, end_ln) = read_long_text_string_value(lines, &mut idx, rhs_raw);
                    if let Some(tb) = current_tier.as_mut() {
                        if let Some(ppt) = tb.pending_pt.as_mut() {
                            ppt.end_line = end_ln;
                            match decoded {
                                DecodedPraatString::Clean(s) => {
                                    ppt.mark = Some(s);
                                }
                                DecodedPraatString::UnescapedInner { text, raw } => {
                                    record_unescaped_quote_issue(
                                        line_no, end_ln, t_idx, i_idx, &raw, &text, options, issues,
                                    );
                                    ppt.mark = Some(text);
                                }
                                DecodedPraatString::UnclosedTail { text, raw } => {
                                    ppt.mark = Some(text);
                                    ppt.unclosed_quote = true;
                                    ppt.raw_snippet.push_str(&format!("; mark = {raw}"));
                                }
                            }
                        }
                    }
                    idx += 1;
                    continue;
                }
                _ => {}
            }
        }

        // Unrecognized garbage line
        comment_or_garbage_count += 1;
        has_real_garbage = true;
        if first_garbage_line.is_none() {
            first_garbage_line = Some(line_no);
            first_garbage_sample = Some(truncate_snippet(trimmed, 80));
        }
        idx += 1;
    }

    if let Some(tb) = current_tier.take() {
        tiers.push(tb.finish(tg_xmin, tg_xmax, options, issues));
    }

    // Header repair diagnostics (`L2_HEADER_REPAIRED`)
    let mut header_repairs: Vec<String> = Vec::new();
    let is_standalone_tier = matches!(
        object_class.as_str(),
        "IntervalTier" | "TextTier" | "MarkTier"
    );
    if !has_file_type || !has_object_class {
        header_repairs.push("补全缺失的 File type / Object class 文件头".to_string());
    }
    if tiers_absent {
        header_repairs.push("将 tiers? <absent> 兼容打开为空 0 层 TextGrid".to_string());
    } else if !has_tiers_flag && !is_standalone_tier {
        header_repairs.push("补全缺失的 tiers? <exists> 声明".to_string());
    }
    if tg_xmin.is_none() || tg_xmax.is_none() {
        header_repairs.push("从各层时间范围推断根级 xmin/xmax".to_string());
    }
    if !header_repairs.is_empty() {
        let id = "L2_HEADER_REPAIRED#1".to_string();
        let disabled = is_issue_disabled(options, &id);
        issues.push(ParseRepairIssue {
            id,
            code: "L2_HEADER_REPAIRED".to_string(),
            category: RepairCategory::Syntax,
            severity: RepairSeverity::SafeAuto,
            summary: "修复缺失或异常的 TextGrid 文件头".to_string(),
            detail: format!("已自动{}。", header_repairs.join("；")),
            span: Some(SourceSpan {
                line_start: 1,
                line_end: 6.min(lines.len().max(1)),
                col_start: None,
            }),
            tier_index: None,
            item_index: None,
            before_snippet: lines.first().map(|l| truncate_snippet(&l.text, 80)),
            after_snippet: Some(
                "File type = \"ooTextFile\" / Object class = \"TextGrid\" / tiers? <exists>"
                    .to_string(),
            ),
            applied: !disabled,
            configurable_strategies: Vec::new(),
            selected_strategy: None,
        });
    }

    // Root tier index sequence check
    let mut root_idx_anomaly = None;
    for (pos, &(seen, ln)) in tier_indices_seen.iter().enumerate() {
        if seen != (pos as i64) + 1 {
            root_idx_anomaly = Some((seen, pos + 1, ln));
            break;
        }
    }
    if let Some((seen, expected, ln)) = root_idx_anomaly {
        let id = "L2_INDEX_NORMALIZED#root".to_string();
        let disabled = is_issue_disabled(options, &id);
        issues.push(ParseRepairIssue {
            id,
            code: "L2_INDEX_NORMALIZED".to_string(),
            category: RepairCategory::Syntax,
            severity: RepairSeverity::SafeAuto,
            summary: "规范化非连续或重复的层编号".to_string(),
            detail: format!("第 {ln} 行：item [{seen}] 与预期 [{expected}] 不连续或重复，已重新顺次编号。"),
            span: Some(SourceSpan {
                line_start: ln,
                line_end: ln,
                col_start: None,
            }),
            tier_index: None,
            item_index: None,
            before_snippet: Some(format!("item [{seen}]:")),
            after_snippet: Some(format!("item [{expected}]:")),
            applied: !disabled,
            configurable_strategies: Vec::new(),
            selected_strategy: None,
        });
    }

    // Root tier count mismatch check
    if let Some((decl, ln)) = declared_tier_count {
        if decl != tiers.len() as i64 {
            let id = "L2_COUNT_MISMATCH#root".to_string();
            let disabled = is_issue_disabled(options, &id);
            issues.push(ParseRepairIssue {
                id,
                code: "L2_COUNT_MISMATCH".to_string(),
                category: RepairCategory::Syntax,
                severity: RepairSeverity::SafeAuto,
                summary: "修正层数量声明 (size) 不一致".to_string(),
                detail: format!(
                    "第 {ln} 行：声明 size = {decl}，实际解析到 {} 个标注层，已按实际数量重算。",
                    tiers.len()
                ),
                span: Some(SourceSpan {
                    line_start: ln,
                    line_end: ln,
                    col_start: None,
                }),
                tier_index: None,
                item_index: None,
                before_snippet: Some(format!("size = {decl}")),
                after_snippet: Some(format!("size = {}", tiers.len())),
                applied: !disabled,
                configurable_strategies: Vec::new(),
                selected_strategy: None,
            });
        }
    }

    // Comments or trailing garbage issue
    if comment_or_garbage_count > 0 {
        let ln = first_garbage_line.unwrap_or(1);
        let id = "L2_COMMENTS_OR_GARBAGE#1".to_string();
        let disabled = is_issue_disabled(options, &id);
        issues.push(ParseRepairIssue {
            id,
            code: "L2_COMMENTS_OR_GARBAGE".to_string(),
            category: RepairCategory::Syntax,
            severity: if has_real_garbage {
                RepairSeverity::Reviewable
            } else {
                RepairSeverity::SafeAuto
            },
            summary: if has_real_garbage {
                "跳过非标准注释或尾部杂乱文本"
            } else {
                "跳过非标准注释行"
            }
            .to_string(),
            detail: format!(
                "共跳过 {comment_or_garbage_count} 行注释或无效文本（首见于第 {ln} 行）。"
            ),
            span: Some(SourceSpan {
                line_start: ln,
                line_end: ln,
                col_start: None,
            }),
            tier_index: None,
            item_index: None,
            before_snippet: first_garbage_sample,
            after_snippet: Some("(已忽略)".to_string()),
            applied: !disabled,
            configurable_strategies: Vec::new(),
            selected_strategy: None,
        });
    }

    let final_xmin = tg_xmin.unwrap_or_else(|| {
        let m = tiers
            .iter()
            .map(|t| t.xmin)
            .filter(|v| v.is_finite())
            .fold(f64::INFINITY, f64::min);
        if m.is_finite() { m } else { 0.0 }
    });
    let final_xmax = tg_xmax.unwrap_or_else(|| {
        let m = tiers
            .iter()
            .map(|t| t.xmax)
            .filter(|v| v.is_finite())
            .fold(f64::NEG_INFINITY, f64::max);
        if m.is_finite() {
            m
        } else {
            final_xmin.max(1.0)
        }
    });

    let top_cls = if object_class.is_empty() {
        "TextGrid".to_string()
    } else {
        object_class
    };

    Ok((
        ParsedDocument {
            source_format: "longText".to_string(),
            items: vec![CollectionItem::TextGrid(TextGrid {
                name: filename.to_string(),
                xmin: final_xmin,
                xmax: final_xmax,
                tiers,
            })],
        },
        top_cls,
    ))
}

#[allow(clippy::too_many_arguments)]
fn record_unescaped_quote_issue(
    line_start: usize,
    line_end: usize,
    tier_index: Option<usize>,
    item_index: Option<usize>,
    raw: &str,
    decoded_text: &str,
    options: &ParseOptions,
    issues: &mut Vec<ParseRepairIssue>,
) {
    let id = format!("L2_UNESCAPED_QUOTE#l{line_start}");
    let disabled = is_issue_disabled(options, &id);
    let escaped = crate::codec::escape_praat_str(decoded_text);
    issues.push(ParseRepairIssue {
        id,
        code: "L2_UNESCAPED_QUOTE".to_string(),
        category: RepairCategory::Syntax,
        severity: RepairSeverity::HeuristicLossy,
        summary: "修复字符串内未转义的双引号".to_string(),
        detail: format!(
            "第 {line_start} 行：标注文本包含未按 Praat 规范双写转义的内嵌双引号，已启发式识别并转义。"
        ),
        span: Some(SourceSpan {
            line_start,
            line_end,
            col_start: None,
        }),
        tier_index,
        item_index,
        before_snippet: Some(truncate_snippet(raw, 80)),
        after_snippet: Some(truncate_snippet(&escaped, 80)),
        applied: !disabled,
        configurable_strategies: Vec::new(),
        selected_strategy: None,
    });
}

/* ============================================================================
 * ShortText Fault-Tolerant Parser
 * ============================================================================ */

#[derive(Debug, Clone)]
enum ShortToken {
    Quoted {
        text: String,
        raw: String,
        line_no: usize,
        unescaped: bool,
        unclosed: bool,
    },
    Enum {
        name: String,
        line_no: usize,
    },
    Word {
        raw: String,
        line_no: usize,
    },
}

fn tokenize_short_text(
    lines: &[TrackedLine],
    options: &ParseOptions,
    issues: &mut Vec<ParseRepairIssue>,
) -> Vec<ShortToken> {
    let mut tokens = Vec::new();
    let mut comment_count = 0usize;
    let mut first_comment_ln = None;
    let mut first_comment_sample = None;

    let mut i = 0usize;
    while i < lines.len() {
        let line_no = lines[i].line_no;
        let trimmed = lines[i].text.trim();
        if trimmed.is_empty() {
            i += 1;
            continue;
        }
        if is_comment_line(trimmed) {
            comment_count += 1;
            if first_comment_ln.is_none() {
                first_comment_ln = Some(line_no);
                first_comment_sample = Some(truncate_snippet(trimmed, 80));
            }
            i += 1;
            continue;
        }
        // Handle `File type = "ooTextFile"` / `Object class = "TextGrid"` header lines in ShortText
        if let Some((k, rhs)) = split_kv_line(trimmed) {
            let kl = k.to_ascii_lowercase();
            if kl == "file type" || kl == "object class" {
                let text = try_decode_strict_praat_string(rhs)
                    .unwrap_or_else(|| rhs.trim_matches('"').to_string());
                tokens.push(ShortToken::Word {
                    raw: kl,
                    line_no,
                });
                tokens.push(ShortToken::Quoted {
                    text,
                    raw: rhs.to_string(),
                    line_no,
                    unescaped: false,
                    unclosed: false,
                });
                i += 1;
                continue;
            }
        }
        // Quoted line
        if trimmed.starts_with('"') {
            if let Some(clean) = try_decode_strict_praat_string(trimmed) {
                tokens.push(ShortToken::Quoted {
                    text: clean,
                    raw: trimmed.to_string(),
                    line_no,
                    unescaped: false,
                    unclosed: false,
                });
            } else if trimmed.len() >= 2 && trimmed.ends_with('"') {
                let inner = &trimmed[1..trimmed.len() - 1];
                tokens.push(ShortToken::Quoted {
                    text: decode_unescaped_inner_quotes(inner),
                    raw: trimmed.to_string(),
                    line_no,
                    unescaped: true,
                    unclosed: false,
                });
            } else {
                // Multi-line or unclosed quote
                let mut acc = trimmed.to_string();
                let mut closed = false;
                let mut scan = i + 1;
                while scan < lines.len() {
                    let nxt = lines[scan].text.trim();
                    if parse_tolerant_f64(nxt).is_some()
                        || nxt == "\"IntervalTier\""
                        || nxt == "\"TextTier\""
                    {
                        break;
                    }
                    acc.push('\n');
                    acc.push_str(&lines[scan].text);
                    i = scan;
                    scan += 1;
                    if let Some(clean) = try_decode_strict_praat_string(acc.trim_end()) {
                        tokens.push(ShortToken::Quoted {
                            text: clean,
                            raw: acc.clone(),
                            line_no,
                            unescaped: false,
                            unclosed: false,
                        });
                        closed = true;
                        break;
                    }
                }
                if !closed {
                    let t = acc.trim_end();
                    let inner = &t[1..];
                    tokens.push(ShortToken::Quoted {
                        text: decode_unescaped_inner_quotes(inner),
                        raw: t.to_string(),
                        line_no,
                        unescaped: false,
                        unclosed: true,
                    });
                }
            }
            i += 1;
            continue;
        }

        // Split whitespace tokens on this line
        for part in trimmed.split(is_praat_space).filter(|p| !p.is_empty()) {
            if part.starts_with('<') && part.ends_with('>') && part.len() >= 3 {
                tokens.push(ShortToken::Enum {
                    name: part[1..part.len() - 1].to_string(),
                    line_no,
                });
            } else if part.starts_with('"') && part.ends_with('"') && part.len() >= 2 {
                let text = try_decode_strict_praat_string(part)
                    .unwrap_or_else(|| decode_unescaped_inner_quotes(&part[1..part.len() - 1]));
                tokens.push(ShortToken::Quoted {
                    text,
                    raw: part.to_string(),
                    line_no,
                    unescaped: false,
                    unclosed: false,
                });
            } else {
                tokens.push(ShortToken::Word {
                    raw: part.to_string(),
                    line_no,
                });
            }
        }
        i += 1;
    }

    if comment_count > 0 {
        let ln = first_comment_ln.unwrap_or(1);
        let id = "L2_COMMENTS_OR_GARBAGE#1".to_string();
        let disabled = is_issue_disabled(options, &id);
        issues.push(ParseRepairIssue {
            id,
            code: "L2_COMMENTS_OR_GARBAGE".to_string(),
            category: RepairCategory::Syntax,
            severity: RepairSeverity::SafeAuto,
            summary: "跳过短格式文本中的注释行".to_string(),
            detail: format!("共跳过 {comment_count} 行注释（首见于第 {ln} 行）。"),
            span: Some(SourceSpan {
                line_start: ln,
                line_end: ln,
                col_start: None,
            }),
            tier_index: None,
            item_index: None,
            before_snippet: first_comment_sample,
            after_snippet: Some("(已忽略)".to_string()),
            applied: !disabled,
            configurable_strategies: Vec::new(),
            selected_strategy: None,
        });
    }

    tokens
}

fn is_tier_class_token(tok: &ShortToken) -> bool {
    matches!(
        tok,
        ShortToken::Quoted { text, .. }
            if matches!(split_class_token(text).0, "IntervalTier" | "TextTier" | "MarkTier")
    )
}

fn parse_short_text_tolerant(
    lines: &[TrackedLine],
    filename: &str,
    options: &ParseOptions,
    issues: &mut Vec<ParseRepairIssue>,
) -> Result<(ParsedDocument, String), CoreError> {
    let tokens = tokenize_short_text(lines, options, issues);
    let mut pos = 0usize;
    let mut has_header = false;
    let mut top_cls = "TextGrid".to_string();

    // Optional header
    if matches!(tokens.get(pos), Some(ShortToken::Word { raw, .. }) if raw == "file type") {
        pos += 2; // skip `file type` and `"ooTextFile"`
        has_header = true;
    }
    if matches!(tokens.get(pos), Some(ShortToken::Word { raw, .. }) if raw == "object class") {
        if let Some(ShortToken::Quoted { text, .. }) = tokens.get(pos + 1) {
            top_cls = split_class_token(text).0.to_string();
        }
        pos += 2;
    } else if !has_header {
        let id = "L2_HEADER_REPAIRED#1".to_string();
        let disabled = is_issue_disabled(options, &id);
        issues.push(ParseRepairIssue {
            id,
            code: "L2_HEADER_REPAIRED".to_string(),
            category: RepairCategory::Syntax,
            severity: RepairSeverity::SafeAuto,
            summary: "补全短格式 TextGrid 缺失文件头".to_string(),
            detail: "未找到 File type / Object class 头部，已按短格式 TextGrid 兼容解析。"
                .to_string(),
            span: Some(SourceSpan {
                line_start: 1,
                line_end: 1,
                col_start: None,
            }),
            tier_index: None,
            item_index: None,
            before_snippet: lines.first().map(|l| truncate_snippet(&l.text, 80)),
            after_snippet: Some("File type = \"ooTextFile\" / Object class = \"TextGrid\"".to_string()),
            applied: !disabled,
            configurable_strategies: Vec::new(),
            selected_strategy: None,
        });
    }

    let read_num = |pos: &mut usize,
                    t_idx: Option<usize>,
                    i_idx: Option<usize>,
                    issues: &mut Vec<ParseRepairIssue>|
     -> Option<(f64, usize)> {
        if let Some(ShortToken::Word { raw, line_no }) = tokens.get(*pos) {
            if let Some(v) = parse_number_with_issue(raw, *line_no, t_idx, i_idx, options, issues) {
                *pos += 1;
                return Some((v, *line_no));
            }
        }
        None
    };

    let (tg_xmin, _) = read_num(&mut pos, None, None, issues)
        .ok_or_else(|| CoreError::Parse("ShortText missing TextGrid xmin".into()))?;
    let (tg_xmax, _) = read_num(&mut pos, None, None, issues)
        .ok_or_else(|| CoreError::Parse("ShortText missing TextGrid xmax".into()))?;

    let mut tiers_absent = false;
    if let Some(ShortToken::Enum { name, line_no }) = tokens.get(pos) {
        if name.eq_ignore_ascii_case("absent") {
            tiers_absent = true;
            let id = "L2_HEADER_REPAIRED#absent".to_string();
            let disabled = is_issue_disabled(options, &id);
            issues.push(ParseRepairIssue {
                id,
                code: "L2_HEADER_REPAIRED".to_string(),
                category: RepairCategory::Syntax,
                severity: RepairSeverity::SafeAuto,
                summary: "兼容打开空层标记 <absent>".to_string(),
                detail: format!("第 {line_no} 行：检测到 <absent>，已兼容打开为 0 层 TextGrid。"),
                span: Some(SourceSpan {
                    line_start: *line_no,
                    line_end: *line_no,
                    col_start: None,
                }),
                tier_index: None,
                item_index: None,
                before_snippet: Some("<absent>".to_string()),
                after_snippet: Some("<exists> (0 tiers)".to_string()),
                applied: !disabled,
                configurable_strategies: Vec::new(),
                selected_strategy: None,
            });
        }
        pos += 1;
    }

    if tiers_absent {
        return Ok((
            ParsedDocument {
                source_format: "shortText".to_string(),
                items: vec![CollectionItem::TextGrid(TextGrid {
                    name: filename.to_string(),
                    xmin: tg_xmin,
                    xmax: tg_xmax,
                    tiers: Vec::new(),
                })],
            },
            top_cls,
        ));
    }

    let declared_tiers: Option<(i64, usize)> = match tokens.get(pos) {
        Some(ShortToken::Word { raw, line_no }) => {
            if let Ok(n) = raw.parse::<i64>() {
                pos += 1;
                Some((n, *line_no))
            } else {
                None
            }
        }
        _ => None,
    };

    let mut tiers = Vec::new();
    while pos < tokens.len() && tiers.len() < MAX_RECOVERED_TIERS {
        let Some(ShortToken::Quoted { text: cls_raw, .. }) = tokens.get(pos) else {
            break;
        };
        let (cls_name, _) = split_class_token(cls_raw);
        let kind = match cls_name {
            "IntervalTier" => TierKind::IntervalTier,
            "TextTier" | "MarkTier" => TierKind::TextTier,
            _ => break,
        };
        pos += 1;

        let t_idx = tiers.len();
        let tier_name = match tokens.get(pos) {
            Some(ShortToken::Quoted { text, .. }) => {
                pos += 1;
                text.clone()
            }
            _ => String::new(),
        };
        let t_xmin = read_num(&mut pos, Some(t_idx), None, issues)
            .map(|(v, _)| v)
            .unwrap_or(tg_xmin);
        let t_xmax = read_num(&mut pos, Some(t_idx), None, issues)
            .map(|(v, _)| v)
            .unwrap_or(tg_xmax);
        let decl_items: Option<(i64, usize)> = match tokens.get(pos) {
            Some(ShortToken::Word { raw, line_no }) => {
                if let Ok(n) = raw.parse::<i64>() {
                    pos += 1;
                    Some((n, *line_no))
                } else {
                    None
                }
            }
            _ => None,
        };

        let mut intervals = Vec::new();
        let mut points = Vec::new();

        while pos < tokens.len() && !is_tier_class_token(&tokens[pos]) {
            match kind {
                TierKind::IntervalTier => {
                    if intervals.len() >= MAX_RECOVERED_ITEMS_PER_TIER {
                        break;
                    }
                    let i_idx = intervals.len();
                    let Some((a, start_ln)) =
                        read_num(&mut pos, Some(t_idx), Some(i_idx), issues)
                    else {
                        break;
                    };
                    let b_opt = read_num(&mut pos, Some(t_idx), Some(i_idx), issues);
                    let txt_tok = match tokens.get(pos) {
                        Some(ShortToken::Quoted {
                            text,
                            raw,
                            line_no,
                            unescaped,
                            unclosed,
                        }) => {
                            pos += 1;
                            Some((text.clone(), raw.clone(), *line_no, *unescaped, *unclosed))
                        }
                        _ => None,
                    };
                    match (b_opt, txt_tok) {
                        (Some((b, _)), Some((text, raw, ln, unescaped, false))) => {
                            if unescaped {
                                record_unescaped_quote_issue(
                                    ln,
                                    ln,
                                    Some(t_idx),
                                    Some(i_idx),
                                    &raw,
                                    &text,
                                    options,
                                    issues,
                                );
                            }
                            intervals.push(Interval {
                                xmin: a,
                                xmax: b,
                                text,
                            });
                        }
                        (b_pair, txt_info) => {
                            let id = format!("L2_TRUNCATED_RECORD#t{t_idx}_i{i_idx}");
                            let disabled = is_issue_disabled(options, &id);
                            let can_fill = a.is_finite()
                                && (b_pair.is_some_and(|(x, _)| x.is_finite())
                                    || (t_xmax.is_finite() && t_xmax > a));
                            let default_strat = if can_fill {
                                "fillToTierMax"
                            } else {
                                "dropTruncated"
                            };
                            let chosen = if disabled {
                                "dropTruncated"
                            } else {
                                match strategy_override(options, &id) {
                                    Some("dropTruncated") => "dropTruncated",
                                    Some("fillToTierMax") => "fillToTierMax",
                                    _ => default_strat,
                                }
                            };
                            let filled_b = b_pair.map(|(x, _)| x).unwrap_or(t_xmax.max(a));
                            let filled_txt = txt_info
                                .as_ref()
                                .map(|(t, _, _, _, _)| t.clone())
                                .unwrap_or_default();
                            if chosen == "fillToTierMax" {
                                intervals.push(Interval {
                                    xmin: a,
                                    xmax: filled_b,
                                    text: filled_txt.clone(),
                                });
                            }
                            issues.push(ParseRepairIssue {
                                id,
                                code: "L2_TRUNCATED_RECORD".to_string(),
                                category: RepairCategory::Syntax,
                                severity: RepairSeverity::HeuristicLossy,
                                summary: "恢复短格式截断的尾部区间记录".to_string(),
                                detail: format!(
                                    "第 {start_ln} 行（第 {} 层第 {} 条）：记录不完整，已按策略 {chosen} 处理。",
                                    t_idx + 1,
                                    i_idx + 1
                                ),
                                span: Some(SourceSpan {
                                    line_start: start_ln,
                                    line_end: start_ln,
                                    col_start: None,
                                }),
                                tier_index: Some(t_idx),
                                item_index: Some(i_idx),
                                before_snippet: Some(format!("{a}")),
                                after_snippet: Some(if chosen == "fillToTierMax" {
                                    format!("{a} {filled_b} \"{filled_txt}\"")
                                } else {
                                    "(已丢弃残缺记录)".to_string()
                                }),
                                applied: !disabled,
                                configurable_strategies: vec![
                                    "dropTruncated".to_string(),
                                    "fillToTierMax".to_string(),
                                ],
                                selected_strategy: Some(chosen.to_string()),
                            });
                            break;
                        }
                    }
                }
                TierKind::TextTier => {
                    if points.len() >= MAX_RECOVERED_ITEMS_PER_TIER {
                        break;
                    }
                    let i_idx = points.len();
                    let Some((num, start_ln)) =
                        read_num(&mut pos, Some(t_idx), Some(i_idx), issues)
                    else {
                        break;
                    };
                    if let Some(ShortToken::Quoted {
                        text,
                        raw,
                        line_no,
                        unescaped,
                        unclosed,
                    }) = tokens.get(pos)
                    {
                        pos += 1;
                        if *unescaped {
                            record_unescaped_quote_issue(
                                *line_no,
                                *line_no,
                                Some(t_idx),
                                Some(i_idx),
                                raw,
                                text,
                                options,
                                issues,
                            );
                        }
                        if !*unclosed {
                            points.push(TextPoint {
                                number: num,
                                mark: text.clone(),
                            });
                        } else {
                            let id = format!("L2_TRUNCATED_RECORD#t{t_idx}_i{i_idx}");
                            let disabled = is_issue_disabled(options, &id);
                            let chosen = if disabled {
                                "dropTruncated"
                            } else {
                                strategy_override(options, &id).unwrap_or("fillToTierMax")
                            };
                            if chosen == "fillToTierMax" {
                                points.push(TextPoint {
                                    number: num,
                                    mark: text.clone(),
                                });
                            }
                            issues.push(ParseRepairIssue {
                                id,
                                code: "L2_TRUNCATED_RECORD".to_string(),
                                category: RepairCategory::Syntax,
                                severity: RepairSeverity::HeuristicLossy,
                                summary: "恢复短格式截断的点记录".to_string(),
                                detail: format!("第 {start_ln} 行：点标记引号未闭合。"),
                                span: Some(SourceSpan {
                                    line_start: start_ln,
                                    line_end: *line_no,
                                    col_start: None,
                                }),
                                tier_index: Some(t_idx),
                                item_index: Some(i_idx),
                                before_snippet: Some(truncate_snippet(raw, 80)),
                                after_snippet: None,
                                applied: !disabled,
                                configurable_strategies: vec![
                                    "dropTruncated".to_string(),
                                    "fillToTierMax".to_string(),
                                ],
                                selected_strategy: Some(chosen.to_string()),
                            });
                            break;
                        }
                    } else {
                        break;
                    }
                }
            }
        }

        let actual_len = match kind {
            TierKind::IntervalTier => intervals.len(),
            TierKind::TextTier => points.len(),
        };
        if let Some((decl, ln)) = decl_items {
            if decl != actual_len as i64 {
                let id = format!("L2_COUNT_MISMATCH#t{t_idx}");
                let disabled = is_issue_disabled(options, &id);
                issues.push(ParseRepairIssue {
                    id,
                    code: "L2_COUNT_MISMATCH".to_string(),
                    category: RepairCategory::Syntax,
                    severity: RepairSeverity::SafeAuto,
                    summary: "修正短格式层内条目数量声明".to_string(),
                    detail: format!(
                        "第 {ln} 行（第 {} 层）：声明 {decl} 条，实际解析到 {actual_len} 条。",
                        t_idx + 1
                    ),
                    span: Some(SourceSpan {
                        line_start: ln,
                        line_end: ln,
                        col_start: None,
                    }),
                    tier_index: Some(t_idx),
                    item_index: None,
                    before_snippet: Some(decl.to_string()),
                    after_snippet: Some(actual_len.to_string()),
                    applied: !disabled,
                    configurable_strategies: Vec::new(),
                    selected_strategy: None,
                });
            }
        }

        tiers.push(Tier {
            kind,
            name: tier_name,
            xmin: t_xmin,
            xmax: t_xmax,
            intervals,
            points,
            display_num: None,
        });
    }

    if let Some((decl, ln)) = declared_tiers {
        if decl != tiers.len() as i64 {
            let id = "L2_COUNT_MISMATCH#root".to_string();
            let disabled = is_issue_disabled(options, &id);
            issues.push(ParseRepairIssue {
                id,
                code: "L2_COUNT_MISMATCH".to_string(),
                category: RepairCategory::Syntax,
                severity: RepairSeverity::SafeAuto,
                summary: "修正短格式层数量声明".to_string(),
                detail: format!("第 {ln} 行：声明 {decl} 层，实际解析到 {} 层。", tiers.len()),
                span: Some(SourceSpan {
                    line_start: ln,
                    line_end: ln,
                    col_start: None,
                }),
                tier_index: None,
                item_index: None,
                before_snippet: Some(decl.to_string()),
                after_snippet: Some(tiers.len().to_string()),
                applied: !disabled,
                configurable_strategies: Vec::new(),
                selected_strategy: None,
            });
        }
    }

    Ok((
        ParsedDocument {
            source_format: "shortText".to_string(),
            items: vec![CollectionItem::TextGrid(TextGrid {
                name: filename.to_string(),
                xmin: tg_xmin,
                xmax: tg_xmax,
                tiers,
            })],
        },
        top_cls,
    ))
}

/* ============================================================================
 * P2: Chronological TextGrid Fault-Tolerant Parser
 * ============================================================================ */

fn split_chrono_header_tokens(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        while i < chars.len() && is_praat_space(chars[i]) {
            i += 1;
        }
        if i >= chars.len() || chars[i] == '!' {
            break;
        }
        if chars[i] == '"' {
            let mut s = String::from('"');
            i += 1;
            while i < chars.len() {
                s.push(chars[i]);
                if chars[i] == '"' {
                    if i + 1 < chars.len() && chars[i + 1] == '"' {
                        s.push('"');
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            out.push(s);
        } else {
            let mut s = String::new();
            while i < chars.len() && !is_praat_space(chars[i]) {
                s.push(chars[i]);
                i += 1;
            }
            out.push(s);
        }
    }
    out
}

fn parse_chronological_tolerant(
    lines: &[TrackedLine],
    filename: &str,
    options: &ParseOptions,
    issues: &mut Vec<ParseRepairIssue>,
) -> Result<TextGrid, CoreError> {
    let mut idx = 0usize;
    // Skip to chronological header
    while idx < lines.len() {
        let t = lines[idx].text.trim();
        if t.is_empty() || is_comment_line(t) {
            idx += 1;
            continue;
        }
        if t.to_ascii_lowercase()
            .contains("praat chronological textgrid text file")
        {
            idx += 1;
            break;
        }
        return Err(CoreError::Parse("Invalid chronological header".into()));
    }

    let next_data_line = |idx: &mut usize| -> Option<&TrackedLine> {
        while *idx < lines.len() {
            let t = lines[*idx].text.trim();
            if t.is_empty() || t.starts_with('!') || t.starts_with('#') || t.starts_with("//") {
                *idx += 1;
                continue;
            }
            let l = &lines[*idx];
            *idx += 1;
            return Some(l);
        }
        None
    };

    // Time domain line: `xmin xmax`
    let dom_line = next_data_line(&mut idx)
        .ok_or_else(|| CoreError::Parse("Chronological TextGrid missing domain".into()))?;
    let dom_toks = split_chrono_header_tokens(&dom_line.text);
    if dom_toks.len() < 2 {
        return Err(CoreError::Parse("Chronological TextGrid invalid domain".into()));
    }
    let tg_xmin = parse_number_with_issue(&dom_toks[0], dom_line.line_no, None, None, options, issues)
        .ok_or_else(|| CoreError::Parse("Chronological invalid xmin".into()))?;
    let tg_xmax = parse_number_with_issue(&dom_toks[1], dom_line.line_no, None, None, options, issues)
        .ok_or_else(|| CoreError::Parse("Chronological invalid xmax".into()))?;

    // Number of tiers line
    let nt_line = next_data_line(&mut idx)
        .ok_or_else(|| CoreError::Parse("Chronological TextGrid missing tier count".into()))?;
    let nt_toks = split_chrono_header_tokens(&nt_line.text);
    let num_tiers: usize = nt_toks
        .first()
        .and_then(|s| s.parse::<usize>().ok())
        .ok_or_else(|| CoreError::Parse("Chronological invalid tier count".into()))?
        .min(MAX_RECOVERED_TIERS);

    let mut tiers = Vec::with_capacity(num_tiers.min(64));
    for t_idx in 0..num_tiers {
        let Some(tl) = next_data_line(&mut idx) else {
            break;
        };
        let toks = split_chrono_header_tokens(&tl.text);
        if toks.len() < 4 {
            continue;
        }
        let cls = try_decode_strict_praat_string(&toks[0])
            .unwrap_or_else(|| toks[0].trim_matches('"').to_string());
        let name = try_decode_strict_praat_string(&toks[1])
            .unwrap_or_else(|| toks[1].trim_matches('"').to_string());
        let t_min = parse_number_with_issue(&toks[2], tl.line_no, Some(t_idx), None, options, issues)
            .unwrap_or(tg_xmin);
        let t_max = parse_number_with_issue(&toks[3], tl.line_no, Some(t_idx), None, options, issues)
            .unwrap_or(tg_xmax);
        let kind = match cls.as_str() {
            "TextTier" | "MarkTier" => TierKind::TextTier,
            _ => TierKind::IntervalTier,
        };
        tiers.push(Tier {
            kind,
            name,
            xmin: t_min,
            xmax: t_max,
            intervals: Vec::new(),
            points: Vec::new(),
            display_num: None,
        });
    }

    // Event records: `<tier_num> <xmin> <xmax>` + next line `"text"`, or `<tier_num> <number>` + next line `"mark"`
    while let Some(ev_line) = next_data_line(&mut idx) {
        let toks = split_chrono_header_tokens(&ev_line.text);
        let tier_num_opt = toks.first().and_then(|s| s.parse::<i64>().ok());
        let valid_tier = tier_num_opt
            .filter(|&n| n >= 1 && (n as usize) <= tiers.len())
            .map(|n| (n - 1) as usize);

        let Some(t_idx) = valid_tier else {
            // Dirty line or out-of-range tier index -> skip (and skip an orphaned quoted line right after if present)
            let id = format!("L2_CHRONO_SKIPPED#l{}", ev_line.line_no);
            let disabled = is_issue_disabled(options, &id);
            issues.push(ParseRepairIssue {
                id,
                code: "L2_CHRONO_SKIPPED".to_string(),
                category: RepairCategory::Syntax,
                severity: RepairSeverity::HeuristicLossy,
                summary: "跳过时序 TextGrid 无效行或越界层索引".to_string(),
                detail: format!(
                    "第 {} 行：无法解析或层编号超出范围（共 {} 层），已跳过该条目。",
                    ev_line.line_no,
                    tiers.len()
                ),
                span: Some(SourceSpan {
                    line_start: ev_line.line_no,
                    line_end: ev_line.line_no,
                    col_start: None,
                }),
                tier_index: None,
                item_index: None,
                before_snippet: Some(truncate_snippet(&ev_line.text, 80)),
                after_snippet: Some("(已跳过)".to_string()),
                applied: !disabled,
                configurable_strategies: Vec::new(),
                selected_strategy: None,
            });
            // If the very next non-empty line is a standalone quoted text belonging to this invalid record, skip it too
            if idx < lines.len() && lines[idx].text.trim().starts_with('"') {
                idx += 1;
            }
            continue;
        };

        let kind = tiers[t_idx].kind;
        match kind {
            TierKind::IntervalTier => {
                let i_idx = tiers[t_idx].intervals.len();
                let a_opt = toks.get(1).and_then(|s| {
                    parse_number_with_issue(s, ev_line.line_no, Some(t_idx), Some(i_idx), options, issues)
                });
                let b_opt = toks.get(2).and_then(|s| {
                    parse_number_with_issue(s, ev_line.line_no, Some(t_idx), Some(i_idx), options, issues)
                });
                if let (Some(a), Some(b)) = (a_opt, b_opt) {
                    // Text might be on the same line (toks[3]) or the next non-empty line
                    let text_val = if let Some(inline_q) = toks.get(3) {
                        try_decode_strict_praat_string(inline_q).unwrap_or_else(|| {
                            decode_unescaped_inner_quotes(inline_q.trim_matches('"'))
                        })
                    } else if let Some(txt_line) = next_data_line(&mut idx) {
                        let t = txt_line.text.trim();
                        if let Some(clean) = try_decode_strict_praat_string(t) {
                            clean
                        } else if t.starts_with('"') {
                            let inner = t
                                .strip_prefix('"')
                                .unwrap_or(t)
                                .strip_suffix('"')
                                .unwrap_or(t.strip_prefix('"').unwrap_or(t));
                            decode_unescaped_inner_quotes(inner)
                        } else {
                            t.to_string()
                        }
                    } else {
                        String::new()
                    };
                    tiers[t_idx].intervals.push(Interval {
                        xmin: a,
                        xmax: b,
                        text: text_val,
                    });
                } else {
                    let id = format!("L2_CHRONO_SKIPPED#l{}", ev_line.line_no);
                    let disabled = is_issue_disabled(options, &id);
                    issues.push(ParseRepairIssue {
                        id,
                        code: "L2_CHRONO_SKIPPED".to_string(),
                        category: RepairCategory::Syntax,
                        severity: RepairSeverity::HeuristicLossy,
                        summary: "跳过时序 TextGrid 残缺区间行".to_string(),
                        detail: format!("第 {} 行：区间时间字段残缺或无效，已跳过。", ev_line.line_no),
                        span: Some(SourceSpan {
                            line_start: ev_line.line_no,
                            line_end: ev_line.line_no,
                            col_start: None,
                        }),
                        tier_index: Some(t_idx),
                        item_index: None,
                        before_snippet: Some(truncate_snippet(&ev_line.text, 80)),
                        after_snippet: Some("(已跳过)".to_string()),
                        applied: !disabled,
                        configurable_strategies: Vec::new(),
                        selected_strategy: None,
                    });
                }
            }
            TierKind::TextTier => {
                let i_idx = tiers[t_idx].points.len();
                let num_opt = toks.get(1).and_then(|s| {
                    parse_number_with_issue(s, ev_line.line_no, Some(t_idx), Some(i_idx), options, issues)
                });
                if let Some(num) = num_opt {
                    let mark_val = if let Some(inline_q) = toks.get(2) {
                        try_decode_strict_praat_string(inline_q).unwrap_or_else(|| {
                            decode_unescaped_inner_quotes(inline_q.trim_matches('"'))
                        })
                    } else if let Some(txt_line) = next_data_line(&mut idx) {
                        let t = txt_line.text.trim();
                        try_decode_strict_praat_string(t)
                            .unwrap_or_else(|| decode_unescaped_inner_quotes(t.trim_matches('"')))
                    } else {
                        String::new()
                    };
                    tiers[t_idx].points.push(TextPoint {
                        number: num,
                        mark: mark_val,
                    });
                } else {
                    let id = format!("L2_CHRONO_SKIPPED#l{}", ev_line.line_no);
                    let disabled = is_issue_disabled(options, &id);
                    issues.push(ParseRepairIssue {
                        id,
                        code: "L2_CHRONO_SKIPPED".to_string(),
                        category: RepairCategory::Syntax,
                        severity: RepairSeverity::HeuristicLossy,
                        summary: "跳过时序 TextGrid 残缺点行".to_string(),
                        detail: format!("第 {} 行：点时间字段无效，已跳过。", ev_line.line_no),
                        span: Some(SourceSpan {
                            line_start: ev_line.line_no,
                            line_end: ev_line.line_no,
                            col_start: None,
                        }),
                        tier_index: Some(t_idx),
                        item_index: None,
                        before_snippet: Some(truncate_snippet(&ev_line.text, 80)),
                        after_snippet: Some("(已跳过)".to_string()),
                        applied: !disabled,
                        configurable_strategies: Vec::new(),
                        selected_strategy: None,
                    });
                }
            }
        }
    }

    Ok(TextGrid {
        name: filename.to_string(),
        xmin: tg_xmin,
        xmax: tg_xmax,
        tiers,
    })
}

/* ============================================================================
 * P2: Binary (`ooBinaryFile`) Truncated Recovery
 * ============================================================================ */

fn recover_binary_interval_tier(
    br: &mut BinaryReader<'_>,
    name: String,
    tier_index: usize,
    issues: &mut Vec<ParseRepairIssue>,
) -> Result<(Tier, bool), CoreError> {
    let xmin = br.read_r64_raw()?;
    let xmax = br.read_r64_raw()?;
    let raw_size = br.read_i32()?;
    let declared = if raw_size < 0 { 0 } else { raw_size as usize };
    let cap = declared.min(MAX_RECOVERED_ITEMS_PER_TIER);
    let mut intervals = Vec::with_capacity(cap.min(4096));
    let mut truncated = false;

    for _ in 0..cap {
        let saved = br.pos;
        let step = (|| -> Result<Interval, CoreError> {
            let a = br.read_r64_raw()?;
            let b = br.read_r64_raw()?;
            let text = br.read_w16()?;
            Ok(Interval {
                xmin: a,
                xmax: b,
                text,
            })
        })();
        match step {
            Ok(iv) => intervals.push(iv),
            Err(_) => {
                br.pos = saved;
                truncated = true;
                break;
            }
        }
    }

    if truncated || declared > cap {
        issues.push(ParseRepairIssue {
            id: format!("L2_BINARY_TRUNCATED#t{tier_index}"),
            code: "L2_BINARY_TRUNCATED".to_string(),
            category: RepairCategory::Syntax,
            severity: RepairSeverity::HeuristicLossy,
            summary: "从截断的二进制层中抢救完整区间".to_string(),
            detail: format!(
                "第 {} 层 \"{name}\" 声明 {declared} 条区间，在文件提前结束前已完整抢救 {} 条区间。",
                tier_index + 1,
                intervals.len()
            ),
            span: None,
            tier_index: Some(tier_index),
            item_index: Some(intervals.len()),
            before_snippet: Some(format!("declared = {declared}")),
            after_snippet: Some(format!("recovered = {}", intervals.len())),
            applied: true,
            configurable_strategies: Vec::new(),
            selected_strategy: None,
        });
    }

    Ok((
        Tier {
            kind: TierKind::IntervalTier,
            name,
            xmin,
            xmax,
            intervals,
            points: Vec::new(),
            display_num: None,
        },
        truncated,
    ))
}

fn recover_binary_text_tier(
    br: &mut BinaryReader<'_>,
    name: String,
    tier_index: usize,
    issues: &mut Vec<ParseRepairIssue>,
) -> Result<(Tier, bool), CoreError> {
    let xmin = br.read_r64_raw()?;
    let xmax = br.read_r64_raw()?;
    let raw_size = br.read_i32()?;
    let declared = if raw_size < 0 { 0 } else { raw_size as usize };
    let cap = declared.min(MAX_RECOVERED_ITEMS_PER_TIER);
    let mut points = Vec::with_capacity(cap.min(4096));
    let mut truncated = false;

    for _ in 0..cap {
        let saved = br.pos;
        let step = (|| -> Result<TextPoint, CoreError> {
            let number = br.read_r64_raw()?;
            let mark = br.read_w16()?;
            Ok(TextPoint { number, mark })
        })();
        match step {
            Ok(pt) => points.push(pt),
            Err(_) => {
                br.pos = saved;
                truncated = true;
                break;
            }
        }
    }

    if truncated || declared > cap {
        issues.push(ParseRepairIssue {
            id: format!("L2_BINARY_TRUNCATED#t{tier_index}"),
            code: "L2_BINARY_TRUNCATED".to_string(),
            category: RepairCategory::Syntax,
            severity: RepairSeverity::HeuristicLossy,
            summary: "从截断的二进制层中抢救完整点标记".to_string(),
            detail: format!(
                "第 {} 层 \"{name}\" 声明 {declared} 条点标记，在文件提前结束前已完整抢救 {} 条。",
                tier_index + 1,
                points.len()
            ),
            span: None,
            tier_index: Some(tier_index),
            item_index: Some(points.len()),
            before_snippet: Some(format!("declared = {declared}")),
            after_snippet: Some(format!("recovered = {}", points.len())),
            applied: true,
            configurable_strategies: Vec::new(),
            selected_strategy: None,
        });
    }

    Ok((
        Tier {
            kind: TierKind::TextTier,
            name,
            xmin,
            xmax,
            intervals: Vec::new(),
            points,
            display_num: None,
        },
        truncated,
    ))
}

fn recover_binary_textgrid(
    br: &mut BinaryReader<'_>,
    name: String,
    issues: &mut Vec<ParseRepairIssue>,
) -> Result<(TextGrid, bool), CoreError> {
    let xmin = br.read_r64_raw()?;
    let xmax = br.read_r64_raw()?;
    let exists = br.read_bool8().unwrap_or(false);
    if !exists {
        issues.push(ParseRepairIssue {
            id: "L2_HEADER_REPAIRED#bin_absent".to_string(),
            code: "L2_HEADER_REPAIRED".to_string(),
            category: RepairCategory::Syntax,
            severity: RepairSeverity::SafeAuto,
            summary: "兼容打开二进制空层 TextGrid".to_string(),
            detail: "二进制 TextGrid 标记为 absent，已兼容打开为 0 层 TextGrid。".to_string(),
            span: None,
            tier_index: None,
            item_index: None,
            before_snippet: None,
            after_snippet: None,
            applied: true,
            configurable_strategies: Vec::new(),
            selected_strategy: None,
        });
        return Ok((
            TextGrid {
                name,
                xmin,
                xmax,
                tiers: Vec::new(),
            },
            false,
        ));
    }

    let raw_tiers = br.read_i32().unwrap_or(0);
    let declared_tiers = if raw_tiers < 0 { 0 } else { raw_tiers as usize };
    let cap = declared_tiers.min(MAX_RECOVERED_TIERS);
    let mut tiers = Vec::with_capacity(cap.min(64));
    let mut truncated = false;

    for t_idx in 0..cap {
        let saved = br.pos;
        let hdr = (|| -> Result<(String, String), CoreError> {
            let cls_tok = br.read_w8()?;
            let tier_name = br.read_w16()?;
            Ok((cls_tok, tier_name))
        })();
        let Ok((cls_tok, tier_name)) = hdr else {
            br.pos = saved;
            truncated = true;
            break;
        };
        let (cls_name, _) = split_class_token(&cls_tok);
        let tier_res = match cls_name {
            "IntervalTier" => recover_binary_interval_tier(br, tier_name, t_idx, issues),
            "TextTier" | "MarkTier" => recover_binary_text_tier(br, tier_name, t_idx, issues),
            _ => {
                br.pos = saved;
                truncated = true;
                break;
            }
        };
        match tier_res {
            Ok((tier, hit_eof)) => {
                tiers.push(tier);
                if hit_eof {
                    truncated = true;
                    break;
                }
            }
            Err(_) => {
                br.pos = saved;
                truncated = true;
                break;
            }
        }
    }

    if truncated && !issues.iter().any(|i| i.code == "L2_BINARY_TRUNCATED") {
        issues.push(ParseRepairIssue {
            id: "L2_BINARY_TRUNCATED#root".to_string(),
            code: "L2_BINARY_TRUNCATED".to_string(),
            category: RepairCategory::Syntax,
            severity: RepairSeverity::HeuristicLossy,
            summary: "从截断的二进制 TextGrid 抢救完整标注层".to_string(),
            detail: format!(
                "二进制 TextGrid 声明 {declared_tiers} 个层，文件提前结束前已抢救 {} 个完整层。",
                tiers.len()
            ),
            span: None,
            tier_index: None,
            item_index: None,
            before_snippet: Some(format!("declared_tiers = {declared_tiers}")),
            after_snippet: Some(format!("recovered_tiers = {}", tiers.len())),
            applied: true,
            configurable_strategies: Vec::new(),
            selected_strategy: None,
        });
    }

    Ok((
        TextGrid {
            name,
            xmin,
            xmax,
            tiers,
        },
        truncated,
    ))
}

fn recover_binary_praat(
    bytes: &[u8],
    filename: &str,
    options: &ParseOptions,
    strict_error: Option<String>,
    original_bytes_hash: String,
) -> Result<ParseOutcome, CoreError> {
    if bytes.len() <= 13 {
        return Err(CoreError::Parse("Truncated ooBinaryFile header".into()));
    }
    let mut br = BinaryReader::new(bytes, 12);
    let top_cls = br.read_w8()?;
    let (cls_name, _) = split_class_token(&top_cls);
    let mut issues = Vec::new();

    let items = match cls_name {
        "TextGrid" => {
            let (tg, _) = recover_binary_textgrid(&mut br, filename.to_string(), &mut issues)?;
            vec![CollectionItem::TextGrid(tg)]
        }
        "IntervalTier" => {
            let (tier, _) =
                recover_binary_interval_tier(&mut br, filename.to_string(), 0, &mut issues)?;
            let (xmin, xmax) = (tier.xmin, tier.xmax);
            vec![CollectionItem::TextGrid(TextGrid {
                name: filename.to_string(),
                xmin,
                xmax,
                tiers: vec![tier],
            })]
        }
        "TextTier" | "MarkTier" => {
            let (tier, _) =
                recover_binary_text_tier(&mut br, filename.to_string(), 0, &mut issues)?;
            let (xmin, xmax) = (tier.xmin, tier.xmax);
            vec![CollectionItem::TextGrid(TextGrid {
                name: filename.to_string(),
                xmin,
                xmax,
                tiers: vec![tier],
            })]
        }
        "Collection" => {
            let raw_size = br.read_i32()?;
            let declared = if raw_size < 0 { 0 } else { raw_size as usize };
            let cap = declared.min(MAX_RECOVERED_COLLECTION_ITEMS);
            let mut out = Vec::new();
            for _ in 0..cap {
                let Ok(sub_cls) = br.read_w8() else { break };
                let Ok(sub_name) = br.read_w16() else {
                    break;
                };
                let (sub_name_cls, _) = split_class_token(&sub_cls);
                match sub_name_cls {
                    "TextGrid" => {
                        if let Ok((tg, hit_eof)) =
                            recover_binary_textgrid(&mut br, sub_name, &mut issues)
                        {
                            out.push(CollectionItem::TextGrid(tg));
                            if hit_eof {
                                break;
                            }
                        } else {
                            break;
                        }
                    }
                    _ => break,
                }
            }
            if out.is_empty() {
                return Err(CoreError::Parse(
                    "Unable to recover any item from truncated binary Collection".into(),
                ));
            }
            out
        }
        other => {
            return Err(CoreError::Parse(format!(
                "Unsupported binary Praat class \"{other}\""
            )));
        }
    };

    let mut doc = ParsedDocument {
        source_format: "binary".to_string(),
        items,
    };
    stage_d_semantic_guards(&mut doc, options, &mut issues);
    if let Some(ext_issue) = check_extension_mismatch(filename, cls_name, options) {
        issues.push(ext_issue);
    }
    finalize_issues(&mut issues, options.include_snippets);

    Ok(ParseOutcome {
        document: doc,
        mode: ParseMode::Repaired,
        detected_encoding: "binary".to_string(),
        encoding_confidence: 1.0,
        had_encoding_replacements: false,
        strict_error,
        issues,
        original_bytes_hash,
    })
}

/* ============================================================================
 * Stage D: Semantic Guards (Non-Finite Interpolation + Inverted Bounds + Sort)
 * ============================================================================ */

fn stage_d_semantic_guards(
    doc: &mut ParsedDocument,
    options: &ParseOptions,
    issues: &mut Vec<ParseRepairIssue>,
) {
    for item in &mut doc.items {
        let CollectionItem::TextGrid(tg) = item else {
            continue;
        };

        // 1. Collect finite fallback bounds across the document
        let mut min_finite = f64::INFINITY;
        let mut max_finite = f64::NEG_INFINITY;
        let mut observe = |v: f64| {
            if v.is_finite() {
                if v < min_finite {
                    min_finite = v;
                }
                if v > max_finite {
                    max_finite = v;
                }
            }
        };
        observe(tg.xmin);
        observe(tg.xmax);
        for t in &tg.tiers {
            observe(t.xmin);
            observe(t.xmax);
            for iv in &t.intervals {
                observe(iv.xmin);
                observe(iv.xmax);
            }
            for pt in &t.points {
                observe(pt.number);
            }
        }
        let fallback_min = if min_finite.is_finite() {
            min_finite
        } else {
            0.0
        };
        let fallback_max = if max_finite.is_finite() {
            max_finite.max(fallback_min)
        } else {
            fallback_min + 1.0
        };

        // 2. Fix non-finite root xmin/xmax
        if !tg.xmin.is_finite() {
            let id = "L3_NONFINITE_NUMBER#root_xmin".to_string();
            let disabled = is_issue_disabled(options, &id);
            tg.xmin = fallback_min;
            issues.push(ParseRepairIssue {
                id,
                code: "L3_NONFINITE_NUMBER".to_string(),
                category: RepairCategory::Semantic,
                severity: RepairSeverity::HeuristicLossy,
                summary: "替换根级非有限数值 (NaN / Inf / --undefined--)".to_string(),
                detail: format!("TextGrid 根级 xmin 为非有限值，已安全回退为 {fallback_min}。"),
                span: None,
                tier_index: None,
                item_index: None,
                before_snippet: Some("xmin = NaN/--undefined--".to_string()),
                after_snippet: Some(format!("xmin = {fallback_min}")),
                applied: !disabled,
                configurable_strategies: Vec::new(),
                selected_strategy: None,
            });
        }
        if !tg.xmax.is_finite() {
            let id = "L3_NONFINITE_NUMBER#root_xmax".to_string();
            let disabled = is_issue_disabled(options, &id);
            tg.xmax = fallback_max;
            issues.push(ParseRepairIssue {
                id,
                code: "L3_NONFINITE_NUMBER".to_string(),
                category: RepairCategory::Semantic,
                severity: RepairSeverity::HeuristicLossy,
                summary: "替换根级非有限数值 (NaN / Inf / --undefined--)".to_string(),
                detail: format!("TextGrid 根级 xmax 为非有限值，已安全回退为 {fallback_max}。"),
                span: None,
                tier_index: None,
                item_index: None,
                before_snippet: Some("xmax = NaN/--undefined--".to_string()),
                after_snippet: Some(format!("xmax = {fallback_max}")),
                applied: !disabled,
                configurable_strategies: Vec::new(),
                selected_strategy: None,
            });
        }

        // 3. Check root xmin > xmax inversion
        if tg.xmin > tg.xmax {
            let id = "L3_INVERTED_BOUNDS#root".to_string();
            let disabled = is_issue_disabled(options, &id);
            let strat = if disabled {
                "keepRaw"
            } else {
                match strategy_override(options, &id) {
                    Some("keepRaw") => "keepRaw",
                    _ => "swapBounds",
                }
            };
            let (old_min, old_max) = (tg.xmin, tg.xmax);
            if strat == "swapBounds" {
                std::mem::swap(&mut tg.xmin, &mut tg.xmax);
            }
            issues.push(ParseRepairIssue {
                id,
                code: "L3_INVERTED_BOUNDS".to_string(),
                category: RepairCategory::Semantic,
                severity: RepairSeverity::HeuristicLossy,
                summary: "修复时间边界倒置 (xmin > xmax)".to_string(),
                detail: format!(
                    "TextGrid 根级时间边界倒置（{old_min} > {old_max}），当前策略：{strat}。"
                ),
                span: None,
                tier_index: None,
                item_index: None,
                before_snippet: Some(format!("xmin = {old_min}, xmax = {old_max}")),
                after_snippet: Some(format!("xmin = {}, xmax = {}", tg.xmin, tg.xmax)),
                applied: !disabled && strat == "swapBounds",
                configurable_strategies: vec!["swapBounds".to_string(), "keepRaw".to_string()],
                selected_strategy: Some(strat.to_string()),
            });
        }

        // 4. Per-tier non-finite & inverted bounds guards
        let doc_xmin = tg.xmin.min(tg.xmax);
        let doc_xmax = tg.xmin.max(tg.xmax);

        for (t_idx, tier) in tg.tiers.iter_mut().enumerate() {
            if !tier.xmin.is_finite() {
                let id = format!("L3_NONFINITE_NUMBER#t{t_idx}_xmin");
                let disabled = is_issue_disabled(options, &id);
                tier.xmin = doc_xmin;
                issues.push(ParseRepairIssue {
                    id,
                    code: "L3_NONFINITE_NUMBER".to_string(),
                    category: RepairCategory::Semantic,
                    severity: RepairSeverity::HeuristicLossy,
                    summary: "替换层边界非有限数值".to_string(),
                    detail: format!(
                        "第 {} 层 \"{}\" 的 xmin 为非有限值，已回退为文档起点 {doc_xmin}。",
                        t_idx + 1,
                        tier.name
                    ),
                    span: None,
                    tier_index: Some(t_idx),
                    item_index: None,
                    before_snippet: Some("xmin = NaN/--undefined--".to_string()),
                    after_snippet: Some(format!("xmin = {doc_xmin}")),
                    applied: !disabled,
                    configurable_strategies: Vec::new(),
                    selected_strategy: None,
                });
            }
            if !tier.xmax.is_finite() {
                let id = format!("L3_NONFINITE_NUMBER#t{t_idx}_xmax");
                let disabled = is_issue_disabled(options, &id);
                tier.xmax = doc_xmax;
                issues.push(ParseRepairIssue {
                    id,
                    code: "L3_NONFINITE_NUMBER".to_string(),
                    category: RepairCategory::Semantic,
                    severity: RepairSeverity::HeuristicLossy,
                    summary: "替换层边界非有限数值".to_string(),
                    detail: format!(
                        "第 {} 层 \"{}\" 的 xmax 为非有限值，已回退为文档终点 {doc_xmax}。",
                        t_idx + 1,
                        tier.name
                    ),
                    span: None,
                    tier_index: Some(t_idx),
                    item_index: None,
                    before_snippet: Some("xmax = NaN/--undefined--".to_string()),
                    after_snippet: Some(format!("xmax = {doc_xmax}")),
                    applied: !disabled,
                    configurable_strategies: Vec::new(),
                    selected_strategy: None,
                });
            }
            if tier.xmin > tier.xmax {
                let id = format!("L3_INVERTED_BOUNDS#t{t_idx}");
                let disabled = is_issue_disabled(options, &id);
                let strat = if disabled {
                    "keepRaw"
                } else {
                    match strategy_override(options, &id) {
                        Some("keepRaw") => "keepRaw",
                        _ => "swapBounds",
                    }
                };
                let (old_min, old_max) = (tier.xmin, tier.xmax);
                if strat == "swapBounds" {
                    std::mem::swap(&mut tier.xmin, &mut tier.xmax);
                }
                issues.push(ParseRepairIssue {
                    id,
                    code: "L3_INVERTED_BOUNDS".to_string(),
                    category: RepairCategory::Semantic,
                    severity: RepairSeverity::HeuristicLossy,
                    summary: "修复层时间边界倒置 (xmin > xmax)".to_string(),
                    detail: format!(
                        "第 {} 层 \"{}\" 的边界倒置（{old_min} > {old_max}），当前策略：{strat}。",
                        t_idx + 1,
                        tier.name
                    ),
                    span: None,
                    tier_index: Some(t_idx),
                    item_index: None,
                    before_snippet: Some(format!("xmin = {old_min}, xmax = {old_max}")),
                    after_snippet: Some(format!("xmin = {}, xmax = {}", tier.xmin, tier.xmax)),
                    applied: !disabled && strat == "swapBounds",
                    configurable_strategies: vec!["swapBounds".to_string(), "keepRaw".to_string()],
                    selected_strategy: Some(strat.to_string()),
                });
            }

            let t_min_safe = tier.xmin.min(tier.xmax);
            let t_max_safe = tier.xmin.max(tier.xmax);

            match tier.kind {
                TierKind::IntervalTier => {
                    let n = tier.intervals.len();
                    for i in 0..n {
                        if !tier.intervals[i].xmin.is_finite() {
                            let prev_end = if i > 0 && tier.intervals[i - 1].xmax.is_finite() {
                                tier.intervals[i - 1].xmax
                            } else {
                                t_min_safe
                            };
                            let id = format!("L3_NONFINITE_NUMBER#t{t_idx}_i{i}_xmin");
                            let disabled = is_issue_disabled(options, &id);
                            tier.intervals[i].xmin = prev_end;
                            issues.push(ParseRepairIssue {
                                id,
                                code: "L3_NONFINITE_NUMBER".to_string(),
                                category: RepairCategory::Semantic,
                                severity: RepairSeverity::HeuristicLossy,
                                summary: "插值修复非有限区间起点".to_string(),
                                detail: format!(
                                    "第 {} 层第 {} 条区间的 xmin 为非有限值，已由相邻边界插值为 {prev_end}。",
                                    t_idx + 1,
                                    i + 1
                                ),
                                span: None,
                                tier_index: Some(t_idx),
                                item_index: Some(i),
                                before_snippet: Some("xmin = NaN/--undefined--".to_string()),
                                after_snippet: Some(format!("xmin = {prev_end}")),
                                applied: !disabled,
                                configurable_strategies: Vec::new(),
                                selected_strategy: None,
                            });
                        }
                        if !tier.intervals[i].xmax.is_finite() {
                            let next_start = if i + 1 < n && tier.intervals[i + 1].xmin.is_finite() {
                                tier.intervals[i + 1].xmin
                            } else {
                                t_max_safe.max(tier.intervals[i].xmin)
                            };
                            let id = format!("L3_NONFINITE_NUMBER#t{t_idx}_i{i}_xmax");
                            let disabled = is_issue_disabled(options, &id);
                            tier.intervals[i].xmax = next_start;
                            issues.push(ParseRepairIssue {
                                id,
                                code: "L3_NONFINITE_NUMBER".to_string(),
                                category: RepairCategory::Semantic,
                                severity: RepairSeverity::HeuristicLossy,
                                summary: "插值修复非有限区间终点".to_string(),
                                detail: format!(
                                    "第 {} 层第 {} 条区间的 xmax 为非有限值，已由相邻边界插值为 {next_start}。",
                                    t_idx + 1,
                                    i + 1
                                ),
                                span: None,
                                tier_index: Some(t_idx),
                                item_index: Some(i),
                                before_snippet: Some("xmax = NaN/--undefined--".to_string()),
                                after_snippet: Some(format!("xmax = {next_start}")),
                                applied: !disabled,
                                configurable_strategies: Vec::new(),
                                selected_strategy: None,
                            });
                        }
                        if tier.intervals[i].xmin > tier.intervals[i].xmax {
                            let id = format!("L3_INVERTED_BOUNDS#t{t_idx}_i{i}");
                            let disabled = is_issue_disabled(options, &id);
                            let strat = if disabled {
                                "keepRaw"
                            } else {
                                match strategy_override(options, &id) {
                                    Some("keepRaw") => "keepRaw",
                                    _ => "swapBounds",
                                }
                            };
                            let (old_min, old_max) =
                                (tier.intervals[i].xmin, tier.intervals[i].xmax);
                            if strat == "swapBounds" {
                                let iv = &mut tier.intervals[i];
                                std::mem::swap(&mut iv.xmin, &mut iv.xmax);
                            }
                            issues.push(ParseRepairIssue {
                                id,
                                code: "L3_INVERTED_BOUNDS".to_string(),
                                category: RepairCategory::Semantic,
                                severity: RepairSeverity::HeuristicLossy,
                                summary: "修复区间边界倒置 (xmin > xmax)".to_string(),
                                detail: format!(
                                    "第 {} 层第 {} 条区间边界倒置（{old_min} > {old_max}），当前策略：{strat}。",
                                    t_idx + 1,
                                    i + 1
                                ),
                                span: None,
                                tier_index: Some(t_idx),
                                item_index: Some(i),
                                before_snippet: Some(format!("xmin = {old_min}, xmax = {old_max}")),
                                after_snippet: Some(format!(
                                    "xmin = {}, xmax = {}",
                                    tier.intervals[i].xmin, tier.intervals[i].xmax
                                )),
                                applied: !disabled && strat == "swapBounds",
                                configurable_strategies: vec![
                                    "swapBounds".to_string(),
                                    "keepRaw".to_string(),
                                ],
                                selected_strategy: Some(strat.to_string()),
                            });
                        }
                    }

                    // Stable sort intervals matching strict codec
                    let raw_ivs = std::mem::take(&mut tier.intervals);
                    let mut sorted = Vec::with_capacity(raw_ivs.len());
                    for iv in raw_ivs {
                        insert_sorted_interval(&mut sorted, iv);
                    }
                    tier.intervals = sorted;
                }
                TierKind::TextTier => {
                    let n = tier.points.len();
                    for i in 0..n {
                        if !tier.points[i].number.is_finite() {
                            let prev = if i > 0 && tier.points[i - 1].number.is_finite() {
                                tier.points[i - 1].number
                            } else {
                                t_min_safe
                            };
                            let next = if i + 1 < n && tier.points[i + 1].number.is_finite() {
                                tier.points[i + 1].number
                            } else {
                                t_max_safe
                            };
                            let interp = 0.5 * (prev + next);
                            let id = format!("L3_NONFINITE_NUMBER#t{t_idx}_i{i}");
                            let disabled = is_issue_disabled(options, &id);
                            tier.points[i].number = interp;
                            issues.push(ParseRepairIssue {
                                id,
                                code: "L3_NONFINITE_NUMBER".to_string(),
                                category: RepairCategory::Semantic,
                                severity: RepairSeverity::HeuristicLossy,
                                summary: "插值修复非有限点时间".to_string(),
                                detail: format!(
                                    "第 {} 层第 {} 条点记录的时间为非有限值，已由相邻点插值为 {interp}。",
                                    t_idx + 1,
                                    i + 1
                                ),
                                span: None,
                                tier_index: Some(t_idx),
                                item_index: Some(i),
                                before_snippet: Some("number = NaN/--undefined--".to_string()),
                                after_snippet: Some(format!("number = {interp}")),
                                applied: !disabled,
                                configurable_strategies: Vec::new(),
                                selected_strategy: None,
                            });
                        }
                    }

                    let raw_pts = std::mem::take(&mut tier.points);
                    let mut sorted = Vec::with_capacity(raw_pts.len());
                    for pt in raw_pts {
                        insert_sorted_unique(&mut sorted, pt, |p| p.number);
                    }
                    tier.points = sorted;
                }
            }
        }
    }
}
