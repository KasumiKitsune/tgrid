use crate::model::{
    CollectionFormat, CollectionItem, Interval, ParsedDocument, SoundObject, TextGrid,
    TextGridFormat, TextPoint, Tier, TierKind,
};
use crate::CoreError;
use std::fmt::Write as _;

const MAX_INITIAL_CAPACITY: usize = 4096;
const MAX_COLLECTION_DEPTH: usize = 32;
const MAX_SOUND_CHANNELS: usize = 4096;

const WIN1252_HIGH: [char; 32] = [
    '\u{20AC}', '\u{0081}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{008D}', '\u{017D}', '\u{008F}',
    '\u{0090}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{009D}', '\u{017E}', '\u{0178}',
];

#[inline]
pub(crate) fn is_praat_space(ch: char) -> bool {
    matches!(
        ch as u32,
        0x09 | 0x0A
            | 0x0B
            | 0x0C
            | 0x0D
            | 0x20
            | 0x0085
            | 0x00A0
            | 0x1680
            | 0x2000..=0x200A
            | 0x2028
            | 0x2029
            | 0x202F
            | 0x205F
            | 0x3000
    )
}

#[inline]
fn push_praat_double(out: &mut String, val: f64) {
    if !val.is_finite() {
        out.push_str("--undefined--");
    } else if val == 0.0 {
        out.push('0');
    } else {
        let _ = write!(out, "{val}");
    }
}

pub fn format_praat_double(val: f64) -> String {
    if !val.is_finite() {
        return "--undefined--".to_string();
    }
    if val == 0.0 {
        return "0".to_string();
    }
    val.to_string()
}

#[inline]
fn push_praat_str(out: &mut String, s: &str) {
    out.push('"');
    if !s.as_bytes().contains(&b'"') {
        out.push_str(s);
    } else {
        for ch in s.chars() {
            if ch == '"' {
                out.push_str("\"\"");
            } else {
                out.push(ch);
            }
        }
    }
    out.push('"');
}

pub fn escape_praat_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    push_praat_str(&mut out, s);
    out
}

#[derive(Debug, Clone)]
pub(crate) struct DecodedTextInfo {
    pub text: String,
    pub encoding: String,
    pub confidence: f32,
    pub had_replacements: bool,
    pub utf16_odd_tail: bool,
    pub utf16_lone_surrogates: usize,
}

fn normalize_utf16_newlines(decoded: &str) -> String {
    // Normalize \r\u0085, \r\n, \r, \u0085, \u000C, \u2028, \u2029 -> \n
    let mut out = String::with_capacity(decoded.len());
    let mut chars = decoded.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' => {
                if matches!(chars.peek(), Some('\n') | Some('\u{0085}')) {
                    chars.next();
                }
                out.push('\n');
            }
            '\u{0085}' | '\u{000C}' | '\u{2028}' | '\u{2029}' => out.push('\n'),
            _ => out.push(c),
        }
    }
    out
}

fn decode_utf16_bytes_detailed(
    bytes: &[u8],
    big_endian: bool,
    allow_lossy: bool,
) -> Result<(String, bool, usize), CoreError> {
    let odd_tail = !bytes.len().is_multiple_of(2);
    if odd_tail && !allow_lossy {
        return Err(CoreError::Parse(
            "Invalid UTF-16 input: odd byte length".into(),
        ));
    }
    let usable = if odd_tail {
        &bytes[..bytes.len() - 1]
    } else {
        bytes
    };
    let count = usable.len() / 2;
    let mut units = Vec::with_capacity(count);
    for chunk in usable.chunks_exact(2) {
        let pair = [chunk[0], chunk[1]];
        let u = if big_endian {
            u16::from_be_bytes(pair)
        } else {
            u16::from_le_bytes(pair)
        };
        units.push(u);
    }
    if !allow_lossy {
        let decoded = String::from_utf16(&units)
            .map_err(|_| CoreError::Parse("Invalid UTF-16 surrogate sequence".into()))?;
        return Ok((normalize_utf16_newlines(&decoded), false, 0));
    }
    let mut decoded = String::with_capacity(units.len());
    let mut lone_surrogates = 0usize;
    for res in char::decode_utf16(units) {
        match res {
            Ok(c) => decoded.push(c),
            Err(_) => {
                lone_surrogates += 1;
                decoded.push('\u{FFFD}');
            }
        }
    }
    Ok((normalize_utf16_newlines(&decoded), odd_tail, lone_surrogates))
}

fn detect_bomless_utf16(bytes: &[u8]) -> Option<bool> {
    if bytes.len() < 4 || !bytes.contains(&0) {
        return None;
    }
    let classify_window = |limit: usize| -> Option<bool> {
        let win = &bytes[..bytes.len().min(limit)];
        let total_pairs = win.len() / 2;
        if total_pairs < 2 {
            return None;
        }
        let mut be_ascii = 0usize;
        let mut le_ascii = 0usize;
        for pair in win.chunks_exact(2) {
            if pair[0] == 0 && pair[1] != 0 && pair[1] < 0x80 {
                be_ascii += 1;
            } else if pair[1] == 0 && pair[0] != 0 && pair[0] < 0x80 {
                le_ascii += 1;
            }
        }
        let (dom, opp, is_be) = if be_ascii >= le_ascii {
            (be_ascii, le_ascii, true)
        } else {
            (le_ascii, be_ascii, false)
        };
        // Require >= 2 ASCII+NUL pairs, dominant side >= 30% of sampled pairs, and opposite side
        // == 0 or negligible (<= 5% of pairs and <= 1/6 of dominant side, accommodating CJK U+4E00).
        if dom >= 2
            && dom * 10 >= total_pairs * 3
            && (opp == 0 || (opp * 20 <= total_pairs && opp * 6 <= dom))
        {
            Some(is_be)
        } else {
            None
        }
    };

    classify_window(256).or_else(|| classify_window(1024))
}

fn decode_win1252_bytes(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        if (0x80..=0x9F).contains(&b) {
            out.push(WIN1252_HIGH[(b - 0x80) as usize]);
        } else {
            out.push(b as char);
        }
    }
    out
}

#[cfg(not(feature = "legacy-cjk-encoding"))]
fn decode_legacy_8bit_detailed(bytes: &[u8]) -> (String, String, f32, bool) {
    (
        decode_win1252_bytes(bytes),
        "windows-1252".to_string(),
        0.6,
        false,
    )
}

#[cfg(feature = "legacy-cjk-encoding")]
fn decode_legacy_8bit_detailed(bytes: &[u8]) -> (String, String, f32, bool) {
    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(bytes, true);
    let guessed = detector.guess(None, false);
    let (enc, label) = if guessed == encoding_rs::GBK {
        (encoding_rs::GB18030, "gb18030".to_string())
    } else {
        (guessed, guessed.name().to_ascii_lowercase())
    };
    let (decoded, had_errors) = enc.decode_without_bom_handling(bytes);
    let conf = if had_errors { 0.6 } else { 0.85 };
    (decoded.into_owned(), label, conf, had_errors)
}

fn normalize_crlf(s: &str) -> String {
    if !s.as_bytes().contains(&b'\r') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(c);
        }
    }
    out
}

pub(crate) fn decode_text_with_info(
    bytes: &[u8],
    forced_encoding: Option<&str>,
    allow_lossy_utf16: bool,
) -> Result<DecodedTextInfo, CoreError> {
    if let Some(raw_enc) = forced_encoding.map(str::trim).filter(|s| !s.is_empty()) {
        let norm = raw_enc.to_ascii_lowercase();
        match norm.as_str() {
            "utf-8" | "utf8" | "utf-8-bom" => {
                let slice = if bytes.len() >= 3
                    && bytes[0] == 0xEF
                    && bytes[1] == 0xBB
                    && bytes[2] == 0xBF
                {
                    &bytes[3..]
                } else {
                    bytes
                };
                let (text, had_repl) = match std::str::from_utf8(slice) {
                    Ok(s) => (s.to_string(), false),
                    Err(_) => (String::from_utf8_lossy(slice).into_owned(), true),
                };
                return Ok(DecodedTextInfo {
                    text: normalize_crlf(&text),
                    encoding: "utf-8".to_string(),
                    confidence: 1.0,
                    had_replacements: had_repl,
                    utf16_odd_tail: false,
                    utf16_lone_surrogates: 0,
                });
            }
            "utf-16le" | "utf16le" | "utf-16-le" => {
                let slice = if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
                    &bytes[2..]
                } else {
                    bytes
                };
                let (text, odd_tail, lone) =
                    decode_utf16_bytes_detailed(slice, false, allow_lossy_utf16)?;
                return Ok(DecodedTextInfo {
                    text,
                    encoding: "utf-16le".to_string(),
                    confidence: 1.0,
                    had_replacements: odd_tail || lone > 0,
                    utf16_odd_tail: odd_tail,
                    utf16_lone_surrogates: lone,
                });
            }
            "utf-16be" | "utf16be" | "utf-16-be" => {
                let slice = if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
                    &bytes[2..]
                } else {
                    bytes
                };
                let (text, odd_tail, lone) =
                    decode_utf16_bytes_detailed(slice, true, allow_lossy_utf16)?;
                return Ok(DecodedTextInfo {
                    text,
                    encoding: "utf-16be".to_string(),
                    confidence: 1.0,
                    had_replacements: odd_tail || lone > 0,
                    utf16_odd_tail: odd_tail,
                    utf16_lone_surrogates: lone,
                });
            }
            "windows-1252" | "win1252" | "latin1" | "iso-8859-1" => {
                return Ok(DecodedTextInfo {
                    text: normalize_crlf(&decode_win1252_bytes(bytes)),
                    encoding: "windows-1252".to_string(),
                    confidence: 1.0,
                    had_replacements: false,
                    utf16_odd_tail: false,
                    utf16_lone_surrogates: 0,
                });
            }
            "gb18030" | "gbk" | "gb2312" | "big5" | "shift_jis" | "shift-jis" | "sjis"
            | "euc-kr" | "euckr" => {
                #[cfg(feature = "legacy-cjk-encoding")]
                {
                    let (enc, label) = match norm.as_str() {
                        "gb18030" | "gbk" | "gb2312" => (encoding_rs::GB18030, "gb18030"),
                        "big5" => (encoding_rs::BIG5, "big5"),
                        "shift_jis" | "shift-jis" | "sjis" => {
                            (encoding_rs::SHIFT_JIS, "shift_jis")
                        }
                        "euc-kr" | "euckr" => (encoding_rs::EUC_KR, "euc-kr"),
                        _ => unreachable!(),
                    };
                    let (decoded, had_errors) = enc.decode_without_bom_handling(bytes);
                    return Ok(DecodedTextInfo {
                        text: normalize_crlf(&decoded),
                        encoding: label.to_string(),
                        confidence: 1.0,
                        had_replacements: had_errors,
                        utf16_odd_tail: false,
                        utf16_lone_surrogates: 0,
                    });
                }
                #[cfg(not(feature = "legacy-cjk-encoding"))]
                {
                    return Err(CoreError::InvalidArgument(format!(
                        "Encoding '{raw_enc}' requires legacy-cjk-encoding support"
                    )));
                }
            }
            other => {
                return Err(CoreError::InvalidArgument(format!(
                    "Unsupported forced encoding: {other}"
                )));
            }
        }
    }

    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let (text, odd_tail, lone) =
            decode_utf16_bytes_detailed(&bytes[2..], true, allow_lossy_utf16)?;
        return Ok(DecodedTextInfo {
            text,
            encoding: "utf-16be".to_string(),
            confidence: 1.0,
            had_replacements: odd_tail || lone > 0,
            utf16_odd_tail: odd_tail,
            utf16_lone_surrogates: lone,
        });
    }
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        let (text, odd_tail, lone) =
            decode_utf16_bytes_detailed(&bytes[2..], false, allow_lossy_utf16)?;
        return Ok(DecodedTextInfo {
            text,
            encoding: "utf-16le".to_string(),
            confidence: 1.0,
            had_replacements: odd_tail || lone > 0,
            utf16_odd_tail: odd_tail,
            utf16_lone_surrogates: lone,
        });
    }
    let has_utf8_bom =
        bytes.len() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF;
    let slice = if has_utf8_bom { &bytes[3..] } else { bytes };
    if !has_utf8_bom {
        if let Some(big_endian) = detect_bomless_utf16(slice) {
            let (text, odd_tail, lone) =
                decode_utf16_bytes_detailed(slice, big_endian, allow_lossy_utf16)?;
            return Ok(DecodedTextInfo {
                text,
                encoding: if big_endian {
                    "utf-16be".to_string()
                } else {
                    "utf-16le".to_string()
                },
                confidence: 0.95,
                had_replacements: odd_tail || lone > 0,
                utf16_odd_tail: odd_tail,
                utf16_lone_surrogates: lone,
            });
        }
    }
    match std::str::from_utf8(slice) {
        Ok(s) => Ok(DecodedTextInfo {
            text: normalize_crlf(s),
            encoding: "utf-8".to_string(),
            confidence: 1.0,
            had_replacements: false,
            utf16_odd_tail: false,
            utf16_lone_surrogates: 0,
        }),
        Err(_) => {
            let (decoded, enc_name, conf, had_repl) = decode_legacy_8bit_detailed(slice);
            Ok(DecodedTextInfo {
                text: normalize_crlf(&decoded),
                encoding: enc_name,
                confidence: conf,
                had_replacements: had_repl,
                utf16_odd_tail: false,
                utf16_lone_surrogates: 0,
            })
        }
    }
}

pub fn decode_praat_text_bytes(bytes: &[u8]) -> Result<String, CoreError> {
    decode_text_with_info(bytes, None, false).map(|d| d.text)
}

/* ============================================================================
 * AbcioTextScanner (Long Text, Short Text, Hybrid, Chronological)
 * ============================================================================ */

struct AbcioTextScanner {
    chars: Vec<char>,
    pos: usize,
}

impl AbcioTextScanner {
    fn new(text: &str) -> Self {
        Self {
            chars: text.chars().collect(),
            pos: 0,
        }
    }

    fn has_more_tokens(&self) -> bool {
        let mut p = self.pos;
        let n = self.chars.len();
        while p < n {
            let c = self.chars[p];
            if is_praat_space(c) {
                p += 1;
                continue;
            }
            if c == '!' {
                while p < n && self.chars[p] != '\n' {
                    p += 1;
                }
                if p < n {
                    p += 1;
                }
                continue;
            }
            return true;
        }
        false
    }

    fn remaining_chars(&self) -> usize {
        self.chars.len().saturating_sub(self.pos)
    }

    fn remaining_text(&self) -> String {
        if self.pos >= self.chars.len() {
            String::new()
        } else {
            self.chars[self.pos..].iter().collect()
        }
    }

    fn check_count(
        &self,
        count: i32,
        min_chars_per_item: usize,
        label: &str,
    ) -> Result<usize, CoreError> {
        if count < 0 {
            return Err(CoreError::Parse(format!("Negative {label}")));
        }
        let n = count as usize;
        if min_chars_per_item > 0 {
            let max_possible = self.remaining_chars() / min_chars_per_item;
            if n > max_possible {
                return Err(CoreError::Parse(format!(
                    "{label} ({n}) exceeds remaining text input"
                )));
            }
        }
        Ok(n)
    }

    fn scan_to_start(&mut self, valid: &str, err_starts: &str) -> Result<char, CoreError> {
        self.scan_to_start_inner(valid, err_starts, false)
    }

    fn scan_to_start_inner(
        &mut self,
        valid: &str,
        err_starts: &str,
        reject_nonfinite_labels: bool,
    ) -> Result<char, CoreError> {
        let n = self.chars.len();
        loop {
            if self.pos >= n {
                return Err(CoreError::Parse("Early end of text".into()));
            }
            let c = self.chars[self.pos];
            self.pos += 1;
            if is_praat_space(c) {
                continue;
            }
            if c == '!' {
                while self.pos < n && self.chars[self.pos] != '\n' {
                    self.pos += 1;
                }
                if self.pos < n {
                    self.pos += 1;
                }
                continue;
            }
            if valid.contains(c) {
                return Ok(c);
            }
            if err_starts.contains(c) {
                return Err(CoreError::Parse(format!(
                    "Unexpected token start '{c}' at char offset {}",
                    self.pos - 1
                )));
            }
            // Skip label word until whitespace
            let word_start = self.pos - 1;
            loop {
                if self.pos >= n {
                    if reject_nonfinite_labels {
                        let len = n - word_start;
                        if len == 3 || len == 8 {
                            let label: String = self.chars[word_start..n].iter().collect();
                            if is_nonfinite_keyword(&label) {
                                return Err(CoreError::Parse(format!(
                                    "Non-finite floating-point token: {label}"
                                )));
                            }
                        }
                    }
                    return Err(CoreError::Parse(
                        "Early end of text after label word".into(),
                    ));
                }
                let nc = self.chars[self.pos];
                self.pos += 1;
                if is_praat_space(nc) {
                    if reject_nonfinite_labels {
                        let word_end = self.pos - 1;
                        let len = word_end - word_start;
                        if len == 3 || len == 8 {
                            let label: String = self.chars[word_start..word_end].iter().collect();
                            if is_nonfinite_keyword(&label) {
                                return Err(CoreError::Parse(format!(
                                    "Non-finite floating-point token: {label}"
                                )));
                            }
                        }
                    }
                    break;
                }
            }
        }
    }

    fn read_string(&mut self) -> Result<String, CoreError> {
        self.scan_to_start("\"", "0123456789+-<")?;
        let mut out = String::new();
        let n = self.chars.len();
        loop {
            if self.pos >= n {
                return Err(CoreError::Parse("Unclosed string literal".into()));
            }
            let c = self.chars[self.pos];
            self.pos += 1;
            if c == '"' {
                if self.pos >= n {
                    return Ok(out);
                }
                let nxt = self.chars[self.pos];
                if nxt == '"' {
                    self.pos += 1;
                    out.push('"');
                } else if is_praat_space(nxt) {
                    self.pos += 1;
                    return Ok(out);
                } else {
                    return Err(CoreError::Parse(format!(
                        "Character '{nxt}' following closing quote"
                    )));
                }
            } else {
                out.push(c);
            }
        }
    }

    fn read_enum(&mut self) -> Result<String, CoreError> {
        self.scan_to_start("<", "0123456789+-\"")?;
        let mut buf = String::new();
        let n = self.chars.len();
        loop {
            if self.pos >= n {
                return Err(CoreError::Parse("Unclosed <enum> token".into()));
            }
            let c = self.chars[self.pos];
            self.pos += 1;
            if c == '>' {
                if buf.is_empty() {
                    return Err(CoreError::Parse("Empty <> enum token".into()));
                }
                return Ok(buf);
            }
            if is_praat_space(c) && c != ' ' {
                return Err(CoreError::Parse(
                    "Illegal non-space whitespace inside <enum>".into(),
                ));
            }
            if buf.chars().count() >= 39 {
                return Err(CoreError::Parse("<enum> token exceeds 39 chars".into()));
            }
            buf.push(c);
        }
    }

    fn read_exists(&mut self) -> Result<bool, CoreError> {
        let tok = self.read_enum()?;
        if tok == "exists" || tok == "Exists" {
            Ok(true)
        } else if tok == "absent" || tok == "Absent" {
            Ok(false)
        } else {
            Err(CoreError::Parse(format!("Invalid existence token <{tok}>")))
        }
    }

    fn read_numeric_word(&mut self, first: char) -> Result<String, CoreError> {
        let mut word = String::with_capacity(16);
        word.push(first);
        let n = self.chars.len();
        while self.pos < n {
            let c = self.chars[self.pos];
            self.pos += 1;
            if is_praat_space(c) {
                break;
            }
            if (c as u32) > 127 || word.len() >= 40 {
                return Err(CoreError::Parse("Invalid or overlong numeric token".into()));
            }
            word.push(c);
        }
        Ok(word)
    }

    fn read_i32(&mut self) -> Result<i32, CoreError> {
        let first = self.scan_to_start("0123456789+-", "\"<")?;
        let word = self.read_numeric_word(first)?;
        if !is_valid_int_word(&word) {
            return Err(CoreError::Parse(format!("Invalid integer token: {word}")));
        }
        let val: i64 = word
            .parse()
            .map_err(|_| CoreError::Parse(format!("Invalid integer token: {word}")))?;
        if val < (i32::MIN as i64) || val > (i32::MAX as i64) {
            return Err(CoreError::Parse(format!("i32 out of range: {val}")));
        }
        Ok(val as i32)
    }

    fn read_r64(&mut self) -> Result<f64, CoreError> {
        let word = loop {
            let first = self.scan_to_start_inner("0123456789+-.", "\"<", true)?;
            let w = self.read_numeric_word(first)?;
            if w != "+" {
                break w;
            }
        };
        if let Some(slash) = word.find('/') {
            if word[slash + 1..].contains('/') {
                return Err(CoreError::Parse(format!(
                    "Invalid rational floating-point token: {word}"
                )));
            }
            let num = melder_atof(&word[..slash])?;
            let den = melder_atof(&word[slash + 1..])?;
            if den == 0.0 {
                return Err(CoreError::Parse(format!(
                    "Division by zero in floating-point token: {word}"
                )));
            }
            let r = num / den;
            if !r.is_finite() {
                return Err(CoreError::Parse(format!(
                    "Non-finite rational floating-point value: {word}"
                )));
            }
            return Ok(r);
        }
        melder_atof(&word)
    }
}

pub(crate) fn is_nonfinite_keyword(word: &str) -> bool {
    word.eq_ignore_ascii_case("nan")
        || word.eq_ignore_ascii_case("inf")
        || word.eq_ignore_ascii_case("infinity")
}

fn is_valid_int_word(w: &str) -> bool {
    let bytes = w.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    let start = if bytes[0] == b'+' || bytes[0] == b'-' {
        1
    } else {
        0
    };
    if start >= bytes.len() {
        return false;
    }
    bytes[start..].iter().all(|b| b.is_ascii_digit())
}

fn parse_hex_float(token: &str) -> Option<f64> {
    let bytes = token.as_bytes();
    let (sign, rest) = if bytes.first() == Some(&b'-') {
        (-1.0, &token[1..])
    } else if bytes.first() == Some(&b'+') {
        (1.0, &token[1..])
    } else {
        (1.0, token)
    };
    let body = rest
        .strip_prefix("0x")
        .or_else(|| rest.strip_prefix("0X"))?;
    let (mant, exp_part) = match body.find(['p', 'P']) {
        Some(idx) => (&body[..idx], Some(&body[idx + 1..])),
        None => (body, None),
    };
    let (int_h, frac_h) = match mant.find('.') {
        Some(idx) => (&mant[..idx], &mant[idx + 1..]),
        None => (mant, ""),
    };
    if int_h.is_empty() || !int_h.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    if !frac_h.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut val = 0.0_f64;
    for b in int_h.bytes() {
        val = val * 16.0 + hex_digit(b)? as f64;
    }
    let mut scale = 1.0 / 16.0;
    for b in frac_h.bytes() {
        val += hex_digit(b)? as f64 * scale;
        scale /= 16.0;
    }
    let exp: i32 = match exp_part {
        Some(ep) => {
            if !is_valid_int_word(ep) {
                return None;
            }
            ep.parse().ok()?
        }
        None => 0,
    };
    let res = sign * val * 2.0_f64.powi(exp);
    if res.is_finite() {
        Some(res)
    } else {
        None
    }
}

fn hex_digit(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn is_valid_dec_float(token: &str) -> bool {
    let bytes = token.as_bytes();
    let mut i = 0;
    let n = bytes.len();
    if i < n && (bytes[i] == b'+' || bytes[i] == b'-') {
        i += 1;
    }
    let int_start = i;
    while i < n && bytes[i].is_ascii_digit() {
        i += 1;
    }
    let has_int_digits = i > int_start;
    let mut has_frac_digits = false;
    if i < n && bytes[i] == b'.' {
        i += 1;
        let frac_start = i;
        while i < n && bytes[i].is_ascii_digit() {
            i += 1;
        }
        has_frac_digits = i > frac_start;
    }
    if !has_int_digits && !has_frac_digits {
        return false;
    }
    if i < n && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < n && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < n && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return false;
        }
    }
    if i < n && bytes[i] == b'%' {
        i += 1;
    }
    i == n
}

pub(crate) fn melder_atof(token: &str) -> Result<f64, CoreError> {
    if token.is_empty() {
        return Err(CoreError::Parse("Empty floating-point token".into()));
    }
    let bytes = token.as_bytes();
    let idx = if bytes[0] == b'+' || bytes[0] == b'-' {
        1
    } else {
        0
    };
    if idx >= bytes.len() || (!bytes[idx].is_ascii_digit() && bytes[idx] != b'.') {
        return Err(CoreError::Parse(format!(
            "Invalid floating-point token: {token}"
        )));
    }
    if token[idx..].starts_with("0x") || token[idx..].starts_with("0X") {
        return parse_hex_float(token).ok_or_else(|| {
            CoreError::Parse(format!("Invalid hex floating-point token: {token}"))
        });
    }
    if !is_valid_dec_float(token) {
        return Err(CoreError::Parse(format!(
            "Invalid floating-point token: {token}"
        )));
    }
    let (core, pct) = match token.strip_suffix('%') {
        Some(c) => (c, true),
        None => (token, false),
    };
    let mut v = core
        .parse::<f64>()
        .map_err(|_| CoreError::Parse(format!("Invalid floating-point token: {token}")))?;
    if pct {
        v *= 0.01;
    }
    if !v.is_finite() {
        return Err(CoreError::Parse(format!(
            "Non-finite floating-point value: {token}"
        )));
    }
    Ok(v)
}

/* ============================================================================
 * BinaryReader / BinaryWriter (ooBinaryFile, Big-Endian)
 * ============================================================================ */

pub(crate) struct BinaryReader<'a> {
    bytes: &'a [u8],
    pub(crate) pos: usize,
}

impl<'a> BinaryReader<'a> {
    pub(crate) fn new(bytes: &'a [u8], pos: usize) -> Self {
        Self { bytes, pos }
    }

    pub(crate) fn remaining_bytes(&self) -> usize {
        self.bytes.len().saturating_sub(self.pos)
    }

    pub(crate) fn check_count(
        &self,
        count: i32,
        min_bytes_per_item: usize,
        label: &str,
    ) -> Result<usize, CoreError> {
        if count < 0 {
            return Err(CoreError::Parse(format!("Negative {label}")));
        }
        let n = count as usize;
        if min_bytes_per_item > 0 {
            let required = n.checked_mul(min_bytes_per_item).ok_or_else(|| {
                CoreError::Parse(format!("{label} ({n}) overflows remaining binary input"))
            })?;
            if required > self.remaining_bytes() {
                return Err(CoreError::Parse(format!(
                    "{label} ({n}) exceeds remaining binary input"
                )));
            }
        }
        Ok(n)
    }

    fn ensure(&self, n: usize) -> Result<(), CoreError> {
        if self.pos.checked_add(n).is_none_or(|end| end > self.bytes.len()) {
            return Err(CoreError::Parse("Unexpected EOF in binary stream".into()));
        }
        Ok(())
    }

    pub(crate) fn read_u8(&mut self) -> Result<u8, CoreError> {
        self.ensure(1)?;
        let v = self.bytes[self.pos];
        self.pos += 1;
        Ok(v)
    }

    pub(crate) fn read_bool8(&mut self) -> Result<bool, CoreError> {
        Ok(self.read_u8()? != 0)
    }

    pub(crate) fn read_u16(&mut self) -> Result<u16, CoreError> {
        self.ensure(2)?;
        let v = u16::from_be_bytes([self.bytes[self.pos], self.bytes[self.pos + 1]]);
        self.pos += 2;
        Ok(v)
    }

    pub(crate) fn read_i32(&mut self) -> Result<i32, CoreError> {
        self.ensure(4)?;
        let v = i32::from_be_bytes([
            self.bytes[self.pos],
            self.bytes[self.pos + 1],
            self.bytes[self.pos + 2],
            self.bytes[self.pos + 3],
        ]);
        self.pos += 4;
        Ok(v)
    }

    pub(crate) fn read_r32(&mut self) -> Result<f32, CoreError> {
        self.ensure(4)?;
        let v = f32::from_be_bytes([
            self.bytes[self.pos],
            self.bytes[self.pos + 1],
            self.bytes[self.pos + 2],
            self.bytes[self.pos + 3],
        ]);
        self.pos += 4;
        if !v.is_finite() {
            return Err(CoreError::Parse(
                "Non-finite f32 value in binary stream".into(),
            ));
        }
        Ok(v)
    }

    pub(crate) fn read_r64_raw(&mut self) -> Result<f64, CoreError> {
        self.ensure(8)?;
        let mut arr = [0u8; 8];
        arr.copy_from_slice(&self.bytes[self.pos..self.pos + 8]);
        self.pos += 8;
        Ok(f64::from_be_bytes(arr))
    }

    pub(crate) fn read_r64(&mut self) -> Result<f64, CoreError> {
        let v = self.read_r64_raw()?;
        if !v.is_finite() {
            return Err(CoreError::Parse(
                "Non-finite f64 value in binary stream".into(),
            ));
        }
        Ok(v)
    }

    pub(crate) fn read_w8(&mut self) -> Result<String, CoreError> {
        let len = self.read_u8()?;
        if len == 0xFF {
            let cp_count = self.read_u8()? as usize;
            return self.read_utf16be_codepoints(cp_count);
        }
        let n = len as usize;
        self.ensure(n)?;
        let mut s = String::with_capacity(n);
        for i in 0..n {
            s.push(self.bytes[self.pos + i] as char);
        }
        self.pos += n;
        Ok(s)
    }

    pub(crate) fn read_w16(&mut self) -> Result<String, CoreError> {
        let prefix = self.read_u16()?;
        if prefix != 0xFFFF {
            let n = prefix as usize;
            self.ensure(n)?;
            let mut s = String::with_capacity(n.min(MAX_INITIAL_CAPACITY));
            for i in 0..n {
                s.push(self.bytes[self.pos + i] as char);
            }
            self.pos += n;
            Ok(s)
        } else {
            let cp_count = self.read_u16()? as usize;
            self.read_utf16be_codepoints(cp_count)
        }
    }

    fn read_utf16be_codepoints(&mut self, cp_count: usize) -> Result<String, CoreError> {
        self.ensure(cp_count.saturating_mul(2))?;
        let mut out = String::with_capacity(cp_count.min(MAX_INITIAL_CAPACITY));
        for _ in 0..cp_count {
            let u1 = self.read_u16()?;
            if (0xD800..=0xDBFF).contains(&u1) {
                let u2 = self.read_u16()?;
                if !(0xDC00..=0xDFFF).contains(&u2) {
                    return Err(CoreError::Parse("Corrupted UTF-16BE surrogate pair".into()));
                }
                let cp = 0x10000 + (((u1 as u32) - 0xD800) << 10) + ((u2 as u32) - 0xDC00);
                let ch = char::from_u32(cp)
                    .ok_or_else(|| CoreError::Parse("Invalid Unicode scalar value".into()))?;
                out.push(ch);
            } else if (0xDC00..=0xDFFF).contains(&u1) {
                return Err(CoreError::Parse("Lone UTF-16BE low surrogate".into()));
            } else {
                let ch = char::from_u32(u1 as u32)
                    .ok_or_else(|| CoreError::Parse("Invalid BMP scalar value".into()))?;
                out.push(ch);
            }
        }
        Ok(out)
    }
}

struct BinaryWriter {
    buf: Vec<u8>,
}

impl BinaryWriter {
    fn new() -> Self {
        Self {
            buf: Vec::with_capacity(1024),
        }
    }

    fn write_ascii_raw(&mut self, s: &str) {
        self.buf.extend_from_slice(s.as_bytes());
    }

    fn write_u8(&mut self, v: u8) {
        self.buf.push(v);
    }

    fn write_i32(&mut self, v: i32) {
        self.buf.extend_from_slice(&v.to_be_bytes());
    }

    fn write_r64(&mut self, v: f64) {
        let val = if v.is_finite() { v } else { f64::NAN };
        self.buf.extend_from_slice(&val.to_be_bytes());
    }

    fn write_w8(&mut self, s: &str) -> Result<(), CoreError> {
        let mut count = 0usize;
        let mut all_ascii = true;
        for c in s.chars() {
            count += 1;
            if count > u8::MAX as usize {
                return Err(CoreError::Serialize(format!(
                    "Binary w8 string exceeds maximum length ({} chars)",
                    u8::MAX
                )));
            }
            if (c as u32) > 0x7F {
                all_ascii = false;
            }
        }
        if all_ascii && count < 0xFF {
            self.buf.push(count as u8);
            self.buf.extend_from_slice(s.as_bytes());
        } else {
            self.buf.push(0xFF);
            self.buf.push(count as u8);
            let mut u16_buf = [0u16; 2];
            for c in s.chars() {
                for u in c.encode_utf16(&mut u16_buf) {
                    self.buf.extend_from_slice(&u.to_be_bytes());
                }
            }
        }
        Ok(())
    }

    fn write_w16(&mut self, s: &str) -> Result<(), CoreError> {
        let mut count = 0usize;
        let mut all_ascii = true;
        for c in s.chars() {
            count += 1;
            if count > u16::MAX as usize {
                return Err(CoreError::Serialize(format!(
                    "Binary w16 string exceeds maximum length ({} chars)",
                    u16::MAX
                )));
            }
            if (c as u32) > 0x7F {
                all_ascii = false;
            }
        }
        if all_ascii && count < 0xFFFF {
            self.buf.extend_from_slice(&(count as u16).to_be_bytes());
            self.buf.extend_from_slice(s.as_bytes());
        } else {
            self.buf.extend_from_slice(&0xFFFFu16.to_be_bytes());
            self.buf.extend_from_slice(&(count as u16).to_be_bytes());
            let mut u16_buf = [0u16; 2];
            for c in s.chars() {
                for u in c.encode_utf16(&mut u16_buf) {
                    self.buf.extend_from_slice(&u.to_be_bytes());
                }
            }
        }
        Ok(())
    }

    fn into_bytes(self) -> Vec<u8> {
        self.buf
    }
}

/* ============================================================================
 * Object Readers (Text & Binary)
 * ============================================================================ */

pub(crate) fn split_class_token(tok: &str) -> (&str, i32) {
    match tok.find(' ') {
        Some(sp) => {
            let ver = tok[sp + 1..].trim().parse::<i32>().unwrap_or(0);
            (&tok[..sp], ver)
        }
        None => (tok, 0),
    }
}

fn cmp_interval_key(a: &Interval, b: &Interval) -> std::cmp::Ordering {
    let a_fin = a.xmin.is_finite() && a.xmax.is_finite();
    let b_fin = b.xmin.is_finite() && b.xmax.is_finite();
    match (a_fin, b_fin) {
        (true, true) => a.xmin.total_cmp(&b.xmin).then_with(|| a.xmax.total_cmp(&b.xmax)),
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        (false, false) => std::cmp::Ordering::Equal,
    }
}

/// Insert interval in stable ascending `(xmin, xmax)` order without dropping intervals that share `xmin`
/// (e.g. a zero-duration `[t, t]` immediately followed by `[t, xmax]`).
pub(crate) fn insert_sorted_interval(list: &mut Vec<Interval>, item: Interval) {
    if !item.xmin.is_finite() || !item.xmax.is_finite() {
        list.push(item);
        return;
    }
    if let Some(last) = list.last() {
        if cmp_interval_key(last, &item) != std::cmp::Ordering::Greater {
            list.push(item);
            return;
        }
    } else {
        list.push(item);
        return;
    }
    let pos = list.partition_point(|cur| cmp_interval_key(cur, &item) != std::cmp::Ordering::Greater);
    list.insert(pos, item);
}

pub(crate) fn insert_sorted_unique<T, F>(list: &mut Vec<T>, item: T, key_fn: F)
where
    F: Fn(&T) -> f64,
{
    let k = key_fn(&item);
    if !k.is_finite() {
        list.push(item);
        return;
    }
    if let Some(last) = list.last() {
        let lk = key_fn(last);
        if lk.is_finite() {
            if k > lk {
                list.push(item);
                return;
            }
            if k == lk {
                return;
            }
        }
    } else {
        list.push(item);
        return;
    }
    let mut lo = 0usize;
    let mut hi = list.len();
    while lo < hi {
        let mid = (lo + hi) >> 1;
        let mk = key_fn(&list[mid]);
        if !mk.is_finite() {
            hi = mid;
        } else if mk < k {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    if lo < list.len() && key_fn(&list[lo]) == k {
        return;
    }
    list.insert(lo, item);
}

fn finalize_sorted_intervals(list: &mut Vec<Interval>, sorted: bool) {
    if !sorted {
        list.sort_by(cmp_interval_key);
    }
}

fn finalize_sorted_unique_points(list: &mut Vec<TextPoint>, sorted_unique: bool) {
    if !sorted_unique {
        list.sort_by(|a, b| match (a.number.is_finite(), b.number.is_finite()) {
            (true, true) => a.number.total_cmp(&b.number),
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            (false, false) => std::cmp::Ordering::Equal,
        });
        let mut write_idx = 0usize;
        for read_idx in 0..list.len() {
            let cur_num = list[read_idx].number;
            if write_idx > 0 && cur_num.is_finite() && list[write_idx - 1].number == cur_num {
                continue;
            }
            if write_idx != read_idx {
                list.swap(write_idx, read_idx);
            }
            write_idx += 1;
        }
        list.truncate(write_idx);
    }
}

fn read_interval_tier_text(sc: &mut AbcioTextScanner, name: String) -> Result<Tier, CoreError> {
    let xmin = sc.read_r64()?;
    let xmax = sc.read_r64()?;
    if xmin > xmax {
        return Err(CoreError::Parse("IntervalTier xmin > xmax".into()));
    }
    let raw_size = sc.read_i32()?;
    let size = sc.check_count(raw_size, 5, "IntervalTier size")?;
    let mut intervals = Vec::with_capacity(size.min(MAX_INITIAL_CAPACITY));
    let mut sorted = true;
    for _ in 0..size {
        let a = sc.read_r64()?;
        let b = sc.read_r64()?;
        if a > b {
            return Err(CoreError::Parse("Interval xmin > xmax".into()));
        }
        let text = sc.read_string()?;
        let item = Interval {
            xmin: a,
            xmax: b,
            text,
        };
        if sorted {
            if let Some(prev) = intervals.last() {
                if cmp_interval_key(prev, &item) == std::cmp::Ordering::Greater {
                    sorted = false;
                }
            }
        }
        intervals.push(item);
    }
    finalize_sorted_intervals(&mut intervals, sorted);
    Ok(Tier {
        kind: TierKind::IntervalTier,
        name,
        xmin,
        xmax,
        intervals,
        points: Vec::new(),
        display_num: None,
    })
}

fn read_text_tier_text(sc: &mut AbcioTextScanner, name: String) -> Result<Tier, CoreError> {
    let xmin = sc.read_r64()?;
    let xmax = sc.read_r64()?;
    if xmin > xmax {
        return Err(CoreError::Parse("TextTier xmin > xmax".into()));
    }
    let raw_size = sc.read_i32()?;
    let size = sc.check_count(raw_size, 4, "TextTier size")?;
    let mut points: Vec<TextPoint> = Vec::with_capacity(size.min(MAX_INITIAL_CAPACITY));
    let mut sorted_unique = true;
    for _ in 0..size {
        let number = sc.read_r64()?;
        let mark = sc.read_string()?;
        if sorted_unique {
            if let Some(prev) = points.last() {
                if prev.number.is_finite() && number.is_finite() {
                    if number == prev.number {
                        continue;
                    }
                    if number < prev.number {
                        sorted_unique = false;
                    }
                } else if !prev.number.is_finite() && number.is_finite() {
                    sorted_unique = false;
                }
            }
        }
        points.push(TextPoint { number, mark });
    }
    finalize_sorted_unique_points(&mut points, sorted_unique);
    Ok(Tier {
        kind: TierKind::TextTier,
        name,
        xmin,
        xmax,
        intervals: Vec::new(),
        points,
        display_num: None,
    })
}

fn read_textgrid_text(sc: &mut AbcioTextScanner, name: String) -> Result<TextGrid, CoreError> {
    let xmin = sc.read_r64()?;
    let xmax = sc.read_r64()?;
    if xmin > xmax {
        return Err(CoreError::Parse("TextGrid xmin > xmax".into()));
    }
    if !sc.read_exists()? {
        return Err(CoreError::Parse("TextGrid tiers marked <absent>".into()));
    }
    let raw_size = sc.read_i32()?;
    let size = sc.check_count(raw_size, 10, "tier count")?;
    let mut tiers = Vec::with_capacity(size.min(MAX_INITIAL_CAPACITY));
    for _ in 0..size {
        let cls_tok = sc.read_string()?;
        let (class_name, version) = split_class_token(&cls_tok);
        if version > 0 {
            return Err(CoreError::Parse(format!("Unsupported tier version: {cls_tok}")));
        }
        let tier_name = sc.read_string()?;
        match class_name {
            "IntervalTier" => {
                tiers.push(read_interval_tier_text(sc, tier_name)?);
            }
            "TextTier" | "MarkTier" => {
                tiers.push(read_text_tier_text(sc, tier_name)?);
            }
            other => {
                return Err(CoreError::Parse(format!("Unknown tier class \"{other}\"")));
            }
        }
    }
    Ok(TextGrid {
        name,
        xmin,
        xmax,
        tiers,
    })
}

fn validate_sound_header(xmin: f64, xmax: f64, dx: f64, x1: f64) -> Result<(), CoreError> {
    if !xmin.is_finite() || !xmax.is_finite() || xmin > xmax {
        return Err(CoreError::Parse("Sound xmin > xmax or non-finite".into()));
    }
    if !dx.is_finite() || dx <= 0.0 {
        return Err(CoreError::Parse("Sound dx must be finite and > 0".into()));
    }
    if !x1.is_finite() {
        return Err(CoreError::Parse("Sound x1 must be finite".into()));
    }
    Ok(())
}

fn read_sound_text(sc: &mut AbcioTextScanner, name: String) -> Result<SoundObject, CoreError> {
    let xmin = sc.read_r64()?;
    let xmax = sc.read_r64()?;
    let nx = sc.read_i32()?;
    if nx < 0 {
        return Err(CoreError::Parse("Negative Sound nx".into()));
    }
    let dx = sc.read_r64()?;
    let x1 = sc.read_r64()?;
    validate_sound_header(xmin, xmax, dx, x1)?;
    let _ymin = sc.read_r64()?;
    let _ymax = sc.read_r64()?;
    let ny = sc.read_i32()?;
    if ny < 0 {
        return Err(CoreError::Parse("Negative Sound ny".into()));
    }
    let _dy = sc.read_r64()?;
    let _y1 = sc.read_r64()?;
    let nx_usize = nx as usize;
    let ny_usize = ny as usize;
    if ny_usize > MAX_SOUND_CHANNELS {
        return Err(CoreError::Parse(format!(
            "Sound channel count ny ({ny_usize}) exceeds maximum ({MAX_SOUND_CHANNELS})"
        )));
    }
    let total_samples = ny_usize
        .checked_mul(nx_usize)
        .ok_or_else(|| CoreError::Parse("Sound sample count overflows".into()))?;
    let max_samples = sc.remaining_chars().saturating_add(1) / 2;
    if total_samples > max_samples {
        return Err(CoreError::Parse(format!(
            "Sound sample count ({total_samples}) exceeds remaining text input"
        )));
    }
    let mut channels = Vec::with_capacity(ny_usize.min(MAX_INITIAL_CAPACITY));
    for _ in 0..ny_usize {
        let mut ch = Vec::with_capacity(nx_usize.min(MAX_INITIAL_CAPACITY));
        for _ in 0..nx_usize {
            let sample = sc.read_r64()? as f32;
            if !sample.is_finite() {
                return Err(CoreError::Parse(
                    "Sound sample overflows finite f32 range".into(),
                ));
            }
            ch.push(sample);
        }
        channels.push(ch);
    }
    Ok(SoundObject {
        name,
        xmin,
        xmax,
        nx: nx_usize,
        dx,
        x1,
        ny: ny_usize,
        channels,
    })
}

fn read_object_text(
    sc: &mut AbcioTextScanner,
    class_tok: &str,
    name: String,
    depth: usize,
) -> Result<Vec<CollectionItem>, CoreError> {
    let (class_name, version) = split_class_token(class_tok);
    match class_name {
        "TextGrid" => {
            if version > 0 {
                return Err(CoreError::Parse(format!(
                    "Unsupported TextGrid version: {class_tok}"
                )));
            }
            Ok(vec![CollectionItem::TextGrid(read_textgrid_text(sc, name)?)])
        }
        "IntervalTier" => {
            let t = read_interval_tier_text(sc, name.clone())?;
            let (xmin, xmax) = (t.xmin, t.xmax);
            Ok(vec![CollectionItem::TextGrid(TextGrid {
                name,
                xmin,
                xmax,
                tiers: vec![t],
            })])
        }
        "TextTier" | "MarkTier" => {
            let t = read_text_tier_text(sc, name.clone())?;
            let (xmin, xmax) = (t.xmin, t.xmax);
            Ok(vec![CollectionItem::TextGrid(TextGrid {
                name,
                xmin,
                xmax,
                tiers: vec![t],
            })])
        }
        "Sound" => Ok(vec![CollectionItem::Sound(read_sound_text(sc, name)?)]),
        "Collection" => {
            if depth >= MAX_COLLECTION_DEPTH {
                return Err(CoreError::Parse(format!(
                    "Collection nesting depth exceeds maximum ({MAX_COLLECTION_DEPTH})"
                )));
            }
            let raw_size = sc.read_i32()?;
            let size = sc.check_count(raw_size, 6, "Collection size")?;
            let mut items = Vec::with_capacity(size.min(MAX_INITIAL_CAPACITY));
            for _ in 0..size {
                let sub_cls = sc.read_string()?;
                let sub_name = sc.read_string()?;
                items.extend(read_object_text(sc, &sub_cls, sub_name, depth + 1)?);
            }
            Ok(items)
        }
        other => Err(CoreError::Parse(format!(
            "Unsupported Praat object class \"{other}\""
        ))),
    }
}

fn read_chronological_textgrid(
    text: &str,
    name: String,
) -> Result<Vec<CollectionItem>, CoreError> {
    let mut sc = AbcioTextScanner::new(text);
    if sc.read_string()? != "Praat chronological TextGrid text file" {
        return Err(CoreError::Parse("Invalid chronological header".into()));
    }
    let xmin = sc.read_r64()?;
    let xmax = sc.read_r64()?;
    if xmin > xmax {
        return Err(CoreError::Parse("TextGrid xmin > xmax".into()));
    }
    let raw_num_tiers = sc.read_i32()?;
    let num_tiers = sc.check_count(raw_num_tiers, 10, "tier count")?;
    let mut tiers = Vec::with_capacity(num_tiers.min(MAX_INITIAL_CAPACITY));
    for _ in 0..num_tiers {
        let cls = sc.read_string()?;
        let t_name = sc.read_string()?;
        let t_min = sc.read_r64()?;
        let t_max = sc.read_r64()?;
        if t_min > t_max {
            return Err(CoreError::Parse("Tier xmin > xmax".into()));
        }
        match cls.as_str() {
            "IntervalTier" => tiers.push(Tier {
                kind: TierKind::IntervalTier,
                name: t_name,
                xmin: t_min,
                xmax: t_max,
                intervals: Vec::new(),
                points: Vec::new(),
                display_num: None,
            }),
            "TextTier" => tiers.push(Tier {
                kind: TierKind::TextTier,
                name: t_name,
                xmin: t_min,
                xmax: t_max,
                intervals: Vec::new(),
                points: Vec::new(),
                display_num: None,
            }),
            other => {
                return Err(CoreError::Parse(format!(
                    "Unsupported tier class \"{other}\" in chronological file"
                )));
            }
        }
    }

    while sc.has_more_tokens() {
        let tier_num = sc.read_i32()?;
        if tier_num < 1 || (tier_num as usize) > tiers.len() {
            return Err(CoreError::Parse(format!("Invalid tier number {tier_num}")));
        }
        let tier = &mut tiers[(tier_num - 1) as usize];
        match tier.kind {
            TierKind::IntervalTier => {
                let a = sc.read_r64()?;
                let b = sc.read_r64()?;
                if a > b {
                    return Err(CoreError::Parse("Interval xmin > xmax".into()));
                }
                let txt = sc.read_string()?;
                insert_sorted_interval(
                    &mut tier.intervals,
                    Interval {
                        xmin: a,
                        xmax: b,
                        text: txt,
                    },
                );
            }
            TierKind::TextTier => {
                let number = sc.read_r64()?;
                let mark = sc.read_string()?;
                insert_sorted_unique(&mut tier.points, TextPoint { number, mark }, |pt| pt.number);
            }
        }
    }

    Ok(vec![CollectionItem::TextGrid(TextGrid {
        name,
        xmin,
        xmax,
        tiers,
    })])
}

fn read_interval_tier_binary(br: &mut BinaryReader<'_>, name: String) -> Result<Tier, CoreError> {
    let xmin = br.read_r64()?;
    let xmax = br.read_r64()?;
    if xmin > xmax {
        return Err(CoreError::Parse("IntervalTier xmin > xmax".into()));
    }
    let raw_size = br.read_i32()?;
    let size = br.check_count(raw_size, 18, "IntervalTier size")?;
    let mut intervals = Vec::with_capacity(size.min(MAX_INITIAL_CAPACITY));
    let mut sorted = true;
    for _ in 0..size {
        let a = br.read_r64()?;
        let b = br.read_r64()?;
        if a > b {
            return Err(CoreError::Parse("Interval xmin > xmax".into()));
        }
        let text = br.read_w16()?;
        let item = Interval {
            xmin: a,
            xmax: b,
            text,
        };
        if sorted {
            if let Some(prev) = intervals.last() {
                if cmp_interval_key(prev, &item) == std::cmp::Ordering::Greater {
                    sorted = false;
                }
            }
        }
        intervals.push(item);
    }
    finalize_sorted_intervals(&mut intervals, sorted);
    Ok(Tier {
        kind: TierKind::IntervalTier,
        name,
        xmin,
        xmax,
        intervals,
        points: Vec::new(),
        display_num: None,
    })
}

fn read_text_tier_binary(br: &mut BinaryReader<'_>, name: String) -> Result<Tier, CoreError> {
    let xmin = br.read_r64()?;
    let xmax = br.read_r64()?;
    if xmin > xmax {
        return Err(CoreError::Parse("TextTier xmin > xmax".into()));
    }
    let raw_size = br.read_i32()?;
    let size = br.check_count(raw_size, 10, "TextTier size")?;
    let mut points: Vec<TextPoint> = Vec::with_capacity(size.min(MAX_INITIAL_CAPACITY));
    let mut sorted_unique = true;
    for _ in 0..size {
        let number = br.read_r64()?;
        let mark = br.read_w16()?;
        if sorted_unique {
            if let Some(prev) = points.last() {
                if prev.number.is_finite() && number.is_finite() {
                    if number == prev.number {
                        continue;
                    }
                    if number < prev.number {
                        sorted_unique = false;
                    }
                } else if !prev.number.is_finite() && number.is_finite() {
                    sorted_unique = false;
                }
            }
        }
        points.push(TextPoint { number, mark });
    }
    finalize_sorted_unique_points(&mut points, sorted_unique);
    Ok(Tier {
        kind: TierKind::TextTier,
        name,
        xmin,
        xmax,
        intervals: Vec::new(),
        points,
        display_num: None,
    })
}

fn read_textgrid_binary(br: &mut BinaryReader<'_>, name: String) -> Result<TextGrid, CoreError> {
    let xmin = br.read_r64()?;
    let xmax = br.read_r64()?;
    if xmin > xmax {
        return Err(CoreError::Parse("TextGrid xmin > xmax".into()));
    }
    if !br.read_bool8()? {
        return Err(CoreError::Parse(
            "Binary TextGrid tiers marked absent".into(),
        ));
    }
    let raw_size = br.read_i32()?;
    let size = br.check_count(raw_size, 23, "tier count")?;
    let mut tiers = Vec::with_capacity(size.min(MAX_INITIAL_CAPACITY));
    for _ in 0..size {
        let cls_tok = br.read_w8()?;
        let (class_name, version) = split_class_token(&cls_tok);
        if version > 0 {
            return Err(CoreError::Parse(format!("Unsupported tier version: {cls_tok}")));
        }
        let tier_name = br.read_w16()?;
        match class_name {
            "IntervalTier" => {
                tiers.push(read_interval_tier_binary(br, tier_name)?);
            }
            "TextTier" | "MarkTier" => {
                tiers.push(read_text_tier_binary(br, tier_name)?);
            }
            other => {
                return Err(CoreError::Parse(format!("Unknown tier class \"{other}\"")));
            }
        }
    }
    Ok(TextGrid {
        name,
        xmin,
        xmax,
        tiers,
    })
}

fn read_sound_binary(
    br: &mut BinaryReader<'_>,
    name: String,
    version: i32,
) -> Result<SoundObject, CoreError> {
    let xmin = br.read_r64()?;
    let xmax = br.read_r64()?;
    let nx = br.read_i32()?;
    if nx < 0 {
        return Err(CoreError::Parse("Negative Sound nx".into()));
    }
    let dx = br.read_r64()?;
    let x1 = br.read_r64()?;
    validate_sound_header(xmin, xmax, dx, x1)?;
    let _ymin = br.read_r64()?;
    let _ymax = br.read_r64()?;
    let ny = br.read_i32()?;
    if ny < 0 {
        return Err(CoreError::Parse("Negative Sound ny".into()));
    }
    let _dy = br.read_r64()?;
    let _y1 = br.read_r64()?;
    let nx_usize = nx as usize;
    let ny_usize = ny as usize;
    if ny_usize > MAX_SOUND_CHANNELS {
        return Err(CoreError::Parse(format!(
            "Sound channel count ny ({ny_usize}) exceeds maximum ({MAX_SOUND_CHANNELS})"
        )));
    }
    let bytes_per_sample = if version >= 2 { 8usize } else { 4usize };
    let required_bytes = ny_usize
        .checked_mul(nx_usize)
        .and_then(|total| total.checked_mul(bytes_per_sample))
        .ok_or_else(|| CoreError::Parse("Sound byte size overflows".into()))?;
    if required_bytes > br.remaining_bytes() {
        return Err(CoreError::Parse(format!(
            "Sound sample payload ({required_bytes} bytes) exceeds remaining binary input"
        )));
    }
    let mut channels = Vec::with_capacity(ny_usize.min(MAX_INITIAL_CAPACITY));
    for _ in 0..ny_usize {
        let mut ch = Vec::with_capacity(nx_usize.min(MAX_INITIAL_CAPACITY));
        if version >= 2 {
            for _ in 0..nx_usize {
                let sample = br.read_r64()? as f32;
                if !sample.is_finite() {
                    return Err(CoreError::Parse(
                        "Sound sample overflows finite f32 range".into(),
                    ));
                }
                ch.push(sample);
            }
        } else {
            for _ in 0..nx_usize {
                ch.push(br.read_r32()?);
            }
        }
        channels.push(ch);
    }
    Ok(SoundObject {
        name,
        xmin,
        xmax,
        nx: nx_usize,
        dx,
        x1,
        ny: ny_usize,
        channels,
    })
}

fn read_object_binary(
    br: &mut BinaryReader<'_>,
    class_tok: &str,
    name: String,
    depth: usize,
) -> Result<Vec<CollectionItem>, CoreError> {
    let (class_name, version) = split_class_token(class_tok);
    match class_name {
        "TextGrid" => {
            if version > 0 {
                return Err(CoreError::Parse(format!(
                    "Unsupported TextGrid version: {class_tok}"
                )));
            }
            Ok(vec![CollectionItem::TextGrid(read_textgrid_binary(
                br, name,
            )?)])
        }
        "IntervalTier" => {
            let t = read_interval_tier_binary(br, name.clone())?;
            let (xmin, xmax) = (t.xmin, t.xmax);
            Ok(vec![CollectionItem::TextGrid(TextGrid {
                name,
                xmin,
                xmax,
                tiers: vec![t],
            })])
        }
        "TextTier" | "MarkTier" => {
            let t = read_text_tier_binary(br, name.clone())?;
            let (xmin, xmax) = (t.xmin, t.xmax);
            Ok(vec![CollectionItem::TextGrid(TextGrid {
                name,
                xmin,
                xmax,
                tiers: vec![t],
            })])
        }
        "Sound" => Ok(vec![CollectionItem::Sound(read_sound_binary(
            br, name, version,
        )?)]),
        "Collection" => {
            if depth >= MAX_COLLECTION_DEPTH {
                return Err(CoreError::Parse(format!(
                    "Collection nesting depth exceeds maximum ({MAX_COLLECTION_DEPTH})"
                )));
            }
            let raw_size = br.read_i32()?;
            let size = br.check_count(raw_size, 7, "Collection size")?;
            let mut items = Vec::with_capacity(size.min(MAX_INITIAL_CAPACITY));
            for _ in 0..size {
                let sub_cls = br.read_w8()?;
                let sub_name = br.read_w16()?;
                items.extend(read_object_binary(br, &sub_cls, sub_name, depth + 1)?);
            }
            Ok(items)
        }
        other => Err(CoreError::Parse(format!(
            "Unsupported embedded class \"{other}\" in binary stream"
        ))),
    }
}

/* ============================================================================
 * Public Entry Points: Parse & Serialize
 * ============================================================================ */

pub(crate) struct StrictParseResult {
    pub document: ParsedDocument,
    pub top_object_class: String,
    pub trailing_text: String,
    pub detected_encoding: String,
    pub encoding_confidence: f32,
    pub had_encoding_replacements: bool,
}

pub(crate) fn parse_praat_text_strict(
    text: &str,
    filename: &str,
) -> Result<(ParsedDocument, String, String), CoreError> {
    if text
        .trim_start()
        .starts_with("\"Praat chronological TextGrid text file\"")
    {
        let items = read_chronological_textgrid(text, filename.to_string())?;
        return Ok((
            ParsedDocument {
                source_format: "chronological".to_string(),
                items,
            },
            "TextGrid".to_string(),
            String::new(),
        ));
    }

    let (line1, rest) = match text.find('\n') {
        Some(idx) => (&text[..idx], &text[idx + 1..]),
        None => (text, ""),
    };
    if line1.contains("ooText2File") {
        return Err(CoreError::Parse(
            "Unsupported future ooText2File format".into(),
        ));
    }
    if line1.contains("ooTextFile") {
        let mut sc = AbcioTextScanner::new(rest);
        let top_cls = sc.read_string()?;
        let (cls_name, _) = split_class_token(&top_cls);
        let items = read_object_text(&mut sc, &top_cls, filename.to_string(), 0)?;
        let trailing = sc.remaining_text();
        let fmt = if rest.contains("xmin =") || rest.contains("item [") {
            "longText"
        } else {
            "shortText"
        };
        return Ok((
            ParsedDocument {
                source_format: fmt.to_string(),
                items,
            },
            cls_name.to_string(),
            trailing,
        ));
    }

    Err(CoreError::Parse(
        "Unrecognized Praat TextGrid or Collection file".into(),
    ))
}

pub(crate) fn parse_praat_strict_detailed(
    bytes: &[u8],
    filename: &str,
) -> Result<StrictParseResult, CoreError> {
    if bytes.is_empty() {
        return Err(CoreError::Parse("Empty input".into()));
    }

    if bytes.len() > 13 && &bytes[..12] == b"ooBinaryFile" {
        let mut br = BinaryReader::new(bytes, 12);
        let top_cls = br.read_w8()?;
        let (cls_name, _) = split_class_token(&top_cls);
        let items = read_object_binary(&mut br, &top_cls, filename.to_string(), 0)?;
        return Ok(StrictParseResult {
            document: ParsedDocument {
                source_format: "binary".to_string(),
                items,
            },
            top_object_class: cls_name.to_string(),
            trailing_text: String::new(),
            detected_encoding: "binary".to_string(),
            encoding_confidence: 1.0,
            had_encoding_replacements: false,
        });
    }

    let decoded = decode_text_with_info(bytes, None, false)?;
    let (document, top_object_class, trailing_text) =
        parse_praat_text_strict(&decoded.text, filename)?;
    Ok(StrictParseResult {
        document,
        top_object_class,
        trailing_text,
        detected_encoding: decoded.encoding,
        encoding_confidence: decoded.confidence,
        had_encoding_replacements: decoded.had_replacements,
    })
}

pub fn parse_praat_bytes(bytes: &[u8], filename: &str) -> Result<ParsedDocument, CoreError> {
    parse_praat_strict_detailed(bytes, filename).map(|r| r.document)
}

pub fn parse_textgrid_bytes(bytes: &[u8]) -> Result<TextGrid, CoreError> {
    let doc = parse_praat_bytes(bytes, "")?;
    for item in doc.items {
        if let CollectionItem::TextGrid(tg) = item {
            return Ok(tg);
        }
    }
    Err(CoreError::Parse(
        "No TextGrid found inside Praat document".into(),
    ))
}

pub fn serialize_textgrid(tg: &TextGrid, format: TextGridFormat) -> Result<Vec<u8>, CoreError> {
    match format {
        TextGridFormat::LongText => Ok(serialize_long_text(tg).into_bytes()),
        TextGridFormat::ShortText => Ok(serialize_short_text(tg).into_bytes()),
        TextGridFormat::Binary => serialize_binary(tg),
        TextGridFormat::Chronological => Ok(serialize_chronological(tg).into_bytes()),
    }
}

fn estimate_long_text_capacity(tg: &TextGrid) -> usize {
    let mut cap = 256usize;
    for tier in &tg.tiers {
        cap = cap.saturating_add(192);
        cap = cap.saturating_add(tier.intervals.len().saturating_mul(96));
        cap = cap.saturating_add(tier.points.len().saturating_mul(64));
    }
    cap
}

pub fn serialize_long_text(tg: &TextGrid) -> String {
    let mut out = String::with_capacity(estimate_long_text_capacity(tg));
    out.push_str("File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = ");
    push_praat_double(&mut out, tg.xmin);
    out.push_str(" \nxmax = ");
    push_praat_double(&mut out, tg.xmax);
    let _ = writeln!(out, " \ntiers? <exists> \nsize = {} ", tg.tiers.len());
    if tg.tiers.is_empty() {
        out.push_str("item []: (empty)\n");
    } else {
        out.push_str("item []: \n");
    }

    for (idx, tier) in tg.tiers.iter().enumerate() {
        let _ = writeln!(out, "    item [{}]:", idx + 1);
        out.push_str("        class = ");
        push_praat_str(&mut out, tier.kind.praat_class_name());
        out.push_str(" \n        name = ");
        push_praat_str(&mut out, &tier.name);
        out.push_str(" \n        xmin = ");
        push_praat_double(&mut out, tier.xmin);
        out.push_str(" \n        xmax = ");
        push_praat_double(&mut out, tier.xmax);
        out.push_str(" \n");
        match tier.kind {
            TierKind::IntervalTier => {
                let _ = writeln!(out, "        intervals: size = {} ", tier.intervals.len());
                for (j, iv) in tier.intervals.iter().enumerate() {
                    let _ = writeln!(out, "        intervals [{}]:", j + 1);
                    out.push_str("            xmin = ");
                    push_praat_double(&mut out, iv.xmin);
                    out.push_str(" \n            xmax = ");
                    push_praat_double(&mut out, iv.xmax);
                    out.push_str(" \n            text = ");
                    push_praat_str(&mut out, &iv.text);
                    out.push_str(" \n");
                }
            }
            TierKind::TextTier => {
                let _ = writeln!(out, "        points: size = {} ", tier.points.len());
                for (j, pt) in tier.points.iter().enumerate() {
                    let _ = writeln!(out, "        points [{}]:", j + 1);
                    out.push_str("            number = ");
                    push_praat_double(&mut out, pt.number);
                    out.push_str(" \n            mark = ");
                    push_praat_str(&mut out, &pt.mark);
                    out.push_str(" \n");
                }
            }
        }
    }

    out
}

pub fn serialize_short_text(tg: &TextGrid) -> String {
    let mut cap = 128usize;
    for tier in &tg.tiers {
        cap = cap.saturating_add(64);
        cap = cap.saturating_add(tier.intervals.len().saturating_mul(32));
        cap = cap.saturating_add(tier.points.len().saturating_mul(24));
    }
    let mut out = String::with_capacity(cap);
    out.push_str("File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\n");
    push_praat_double(&mut out, tg.xmin);
    out.push('\n');
    push_praat_double(&mut out, tg.xmax);
    let _ = writeln!(out, "\n<exists>\n{}", tg.tiers.len());

    for tier in &tg.tiers {
        push_praat_str(&mut out, tier.kind.praat_class_name());
        out.push('\n');
        push_praat_str(&mut out, &tier.name);
        out.push('\n');
        push_praat_double(&mut out, tier.xmin);
        out.push('\n');
        push_praat_double(&mut out, tier.xmax);
        out.push('\n');
        match tier.kind {
            TierKind::IntervalTier => {
                let _ = writeln!(out, "{}", tier.intervals.len());
                for iv in &tier.intervals {
                    push_praat_double(&mut out, iv.xmin);
                    out.push('\n');
                    push_praat_double(&mut out, iv.xmax);
                    out.push('\n');
                    push_praat_str(&mut out, &iv.text);
                    out.push('\n');
                }
            }
            TierKind::TextTier => {
                let _ = writeln!(out, "{}", tier.points.len());
                for pt in &tier.points {
                    push_praat_double(&mut out, pt.number);
                    out.push('\n');
                    push_praat_str(&mut out, &pt.mark);
                    out.push('\n');
                }
            }
        }
    }

    out
}

fn write_textgrid_body_binary(bw: &mut BinaryWriter, tg: &TextGrid) -> Result<(), CoreError> {
    bw.write_r64(tg.xmin);
    bw.write_r64(tg.xmax);
    bw.write_u8(1);
    let tier_count = i32::try_from(tg.tiers.len())
        .map_err(|_| CoreError::Serialize("TextGrid tier count exceeds i32::MAX".into()))?;
    bw.write_i32(tier_count);
    for tier in &tg.tiers {
        bw.write_w8(tier.kind.praat_class_name())?;
        bw.write_w16(&tier.name)?;
        bw.write_r64(tier.xmin);
        bw.write_r64(tier.xmax);
        match tier.kind {
            TierKind::IntervalTier => {
                let iv_count = i32::try_from(tier.intervals.len()).map_err(|_| {
                    CoreError::Serialize("IntervalTier size exceeds i32::MAX".into())
                })?;
                bw.write_i32(iv_count);
                for iv in &tier.intervals {
                    bw.write_r64(iv.xmin);
                    bw.write_r64(iv.xmax);
                    bw.write_w16(&iv.text)?;
                }
            }
            TierKind::TextTier => {
                let pt_count = i32::try_from(tier.points.len())
                    .map_err(|_| CoreError::Serialize("TextTier size exceeds i32::MAX".into()))?;
                bw.write_i32(pt_count);
                for pt in &tier.points {
                    bw.write_r64(pt.number);
                    bw.write_w16(&pt.mark)?;
                }
            }
        }
    }
    Ok(())
}

pub fn serialize_binary(tg: &TextGrid) -> Result<Vec<u8>, CoreError> {
    let mut bw = BinaryWriter::new();
    bw.write_ascii_raw("ooBinaryFile");
    bw.write_w8("TextGrid")?;
    write_textgrid_body_binary(&mut bw, tg)?;
    Ok(bw.into_bytes())
}

pub fn serialize_chronological(tg: &TextGrid) -> String {
    enum Ev<'a> {
        Iv(&'a Interval),
        Pt(&'a TextPoint),
    }
    struct ChronoEvent<'a> {
        t: f64,
        tier_idx: usize,
        tier_name: &'a str,
        ev: Ev<'a>,
    }

    let total_events: usize = tg
        .tiers
        .iter()
        .map(|t| match t.kind {
            TierKind::IntervalTier => t.intervals.len(),
            TierKind::TextTier => t.points.len(),
        })
        .sum();
    let mut out = String::with_capacity(256 + total_events * 64);
    out.push_str("\"Praat chronological TextGrid text file\"\n");
    push_praat_double(&mut out, tg.xmin);
    out.push(' ');
    push_praat_double(&mut out, tg.xmax);
    let _ = write!(out, "   ! Time domain.\n{}   ! Number of tiers.", tg.tiers.len());

    let mut events = Vec::with_capacity(total_events);
    for (idx, tier) in tg.tiers.iter().enumerate() {
        out.push('\n');
        push_praat_str(&mut out, tier.kind.praat_class_name());
        out.push(' ');
        push_praat_str(&mut out, &tier.name);
        out.push(' ');
        push_praat_double(&mut out, tier.xmin);
        out.push(' ');
        push_praat_double(&mut out, tier.xmax);
        match tier.kind {
            TierKind::IntervalTier => {
                for iv in &tier.intervals {
                    events.push(ChronoEvent {
                        t: iv.xmin,
                        tier_idx: idx,
                        tier_name: &tier.name,
                        ev: Ev::Iv(iv),
                    });
                }
            }
            TierKind::TextTier => {
                for pt in &tier.points {
                    events.push(ChronoEvent {
                        t: pt.number,
                        tier_idx: idx,
                        tier_name: &tier.name,
                        ev: Ev::Pt(pt),
                    });
                }
            }
        }
    }

    events.sort_by(|a, b| {
        a.t.total_cmp(&b.t)
            .then_with(|| a.tier_idx.cmp(&b.tier_idx))
            .then_with(|| match (&a.ev, &b.ev) {
                (Ev::Iv(ia), Ev::Iv(ib)) => ia.xmax.total_cmp(&ib.xmax),
                _ => std::cmp::Ordering::Equal,
            })
    });

    for item in events {
        out.push_str("\n\n");
        if !item.tier_name.is_empty() {
            out.push_str("! ");
            if item.tier_name.as_bytes().iter().any(|&b| b == b'\r' || b == b'\n') {
                for ch in item.tier_name.chars() {
                    out.push(if ch == '\r' || ch == '\n' { ' ' } else { ch });
                }
            } else {
                out.push_str(item.tier_name);
            }
            out.push_str(":\n");
        }
        match item.ev {
            Ev::Iv(iv) => {
                let _ = write!(out, "{} ", item.tier_idx + 1);
                push_praat_double(&mut out, iv.xmin);
                out.push(' ');
                push_praat_double(&mut out, iv.xmax);
                out.push('\n');
                push_praat_str(&mut out, &iv.text);
            }
            Ev::Pt(pt) => {
                let _ = write!(out, "{} ", item.tier_idx + 1);
                push_praat_double(&mut out, pt.number);
                out.push_str(" \n");
                push_praat_str(&mut out, &pt.mark);
            }
        }
    }

    out
}

fn write_sound_body_binary(bw: &mut BinaryWriter, sound: &SoundObject) -> Result<(), CoreError> {
    let ny = sound.ny.max(sound.channels.len()).max(1);
    let nx = sound
        .nx
        .max(sound.channels.first().map(|c| c.len()).unwrap_or(0));
    let nx_i32 = i32::try_from(nx)
        .map_err(|_| CoreError::Serialize("Sound nx exceeds i32::MAX".into()))?;
    let ny_i32 = i32::try_from(ny)
        .map_err(|_| CoreError::Serialize("Sound ny exceeds i32::MAX".into()))?;
    let dx = if sound.dx > 0.0 {
        sound.dx
    } else {
        1.0 / 16000.0
    };
    let xmin = if sound.xmin.is_finite() {
        sound.xmin
    } else {
        0.0
    };
    let xmax = if sound.xmax.is_finite() {
        sound.xmax
    } else {
        xmin + (nx as f64) * dx
    };
    let x1 = if sound.x1.is_finite() {
        sound.x1
    } else {
        xmin + 0.5 * dx
    };

    bw.write_r64(xmin);
    bw.write_r64(xmax);
    bw.write_i32(nx_i32);
    bw.write_r64(dx);
    bw.write_r64(x1);
    bw.write_r64(1.0);
    bw.write_r64(ny as f64);
    bw.write_i32(ny_i32);
    bw.write_r64(1.0);
    bw.write_r64(1.0);

    for ch in 0..ny {
        let samples = sound.channels.get(ch);
        for i in 0..nx {
            let v = samples.and_then(|s| s.get(i)).copied().unwrap_or(0.0) as f64;
            bw.write_r64(if v.is_finite() { v } else { 0.0 });
        }
    }
    Ok(())
}

pub fn serialize_collection(
    items: &[CollectionItem],
    format: CollectionFormat,
) -> Result<Vec<u8>, CoreError> {
    match format {
        CollectionFormat::Binary => {
            let mut bw = BinaryWriter::new();
            bw.write_ascii_raw("ooBinaryFile");
            bw.write_w8("Collection")?;
            let item_count = i32::try_from(items.len()).map_err(|_| {
                CoreError::Serialize("Collection size exceeds i32::MAX".into())
            })?;
            bw.write_i32(item_count);
            for item in items {
                match item {
                    CollectionItem::TextGrid(tg) => {
                        bw.write_w8("TextGrid")?;
                        bw.write_w16(&tg.name)?;
                        write_textgrid_body_binary(&mut bw, tg)?;
                    }
                    CollectionItem::Sound(snd) => {
                        bw.write_w8("Sound 2")?;
                        bw.write_w16(&snd.name)?;
                        write_sound_body_binary(&mut bw, snd)?;
                    }
                }
            }
            Ok(bw.into_bytes())
        }
        CollectionFormat::LongText => {
            let mut out = String::with_capacity(256 + items.len() * 512);
            out.push_str("File type = \"ooTextFile\"\nObject class = \"Collection\"\n\n");
            let _ = writeln!(out, "size = {} ", items.len());
            if items.is_empty() {
                out.push_str("item []: (empty)\n");
            } else {
                out.push_str("item []: \n");
            }
            for (idx, item) in items.iter().enumerate() {
                let _ = writeln!(out, "    item [{}]:", idx + 1);
                match item {
                    CollectionItem::Sound(snd) => {
                        let ny = snd.ny.max(snd.channels.len()).max(1);
                        let nx = snd
                            .nx
                            .max(snd.channels.first().map(|c| c.len()).unwrap_or(0));
                        let dx = if snd.dx > 0.0 { snd.dx } else { 1.0 / 16000.0 };
                        let xmin = if snd.xmin.is_finite() { snd.xmin } else { 0.0 };
                        let xmax = if snd.xmax.is_finite() {
                            snd.xmax
                        } else {
                            xmin + (nx as f64) * dx
                        };
                        let x1 = if snd.x1.is_finite() {
                            snd.x1
                        } else {
                            xmin + 0.5 * dx
                        };
                        out.push_str("        class = \"Sound 2\" \n        name = ");
                        push_praat_str(&mut out, &snd.name);
                        out.push_str(" \n        xmin = ");
                        push_praat_double(&mut out, xmin);
                        out.push_str(" \n        xmax = ");
                        push_praat_double(&mut out, xmax);
                        let _ = write!(out, " \n        nx = {nx} \n        dx = ");
                        push_praat_double(&mut out, dx);
                        out.push_str(" \n        x1 = ");
                        push_praat_double(&mut out, x1);
                        let _ = writeln!(
                            out,
                            " \n        ymin = 1 \n        ymax = {ny} \n        ny = {ny} \n        dy = 1 \n        y1 = 1 \n        z [] []: "
                        );
                        for ch in 0..ny {
                            let _ = writeln!(out, "            z [{}] []:", ch + 1);
                            let samples = snd.channels.get(ch);
                            for i in 0..nx {
                                let v = samples.and_then(|s| s.get(i)).copied().unwrap_or(0.0)
                                    as f64;
                                let _ = write!(out, "                z [{}] [{}] = ", ch + 1, i + 1);
                                push_praat_double(&mut out, v);
                                out.push_str(" \n");
                            }
                        }
                    }
                    CollectionItem::TextGrid(tg) => {
                        out.push_str("        class = \"TextGrid\" \n        name = ");
                        push_praat_str(&mut out, &tg.name);
                        out.push_str(" \n        xmin = ");
                        push_praat_double(&mut out, tg.xmin);
                        out.push_str(" \n        xmax = ");
                        push_praat_double(&mut out, tg.xmax);
                        let _ = writeln!(
                            out,
                            " \n        tiers? <exists> \n        size = {} ",
                            tg.tiers.len()
                        );
                        if tg.tiers.is_empty() {
                            out.push_str("        item []: (empty)\n");
                        } else {
                            out.push_str("        item []: \n");
                        }
                        for (t_idx, tier) in tg.tiers.iter().enumerate() {
                            let _ = writeln!(out, "            item [{}]:", t_idx + 1);
                            out.push_str("                class = ");
                            push_praat_str(&mut out, tier.kind.praat_class_name());
                            out.push_str(" \n                name = ");
                            push_praat_str(&mut out, &tier.name);
                            out.push_str(" \n                xmin = ");
                            push_praat_double(&mut out, tier.xmin);
                            out.push_str(" \n                xmax = ");
                            push_praat_double(&mut out, tier.xmax);
                            out.push_str(" \n");
                            match tier.kind {
                                TierKind::IntervalTier => {
                                    let _ = writeln!(
                                        out,
                                        "                intervals: size = {} ",
                                        tier.intervals.len()
                                    );
                                    for (j, iv) in tier.intervals.iter().enumerate() {
                                        let _ = writeln!(
                                            out,
                                            "                intervals [{}]:",
                                            j + 1
                                        );
                                        out.push_str("                    xmin = ");
                                        push_praat_double(&mut out, iv.xmin);
                                        out.push_str(" \n                    xmax = ");
                                        push_praat_double(&mut out, iv.xmax);
                                        out.push_str(" \n                    text = ");
                                        push_praat_str(&mut out, &iv.text);
                                        out.push_str(" \n");
                                    }
                                }
                                TierKind::TextTier => {
                                    let _ = writeln!(
                                        out,
                                        "                points: size = {} ",
                                        tier.points.len()
                                    );
                                    for (j, pt) in tier.points.iter().enumerate() {
                                        let _ = writeln!(
                                            out,
                                            "                points [{}]:",
                                            j + 1
                                        );
                                        out.push_str("                    number = ");
                                        push_praat_double(&mut out, pt.number);
                                        out.push_str(" \n                    mark = ");
                                        push_praat_str(&mut out, &pt.mark);
                                        out.push_str(" \n");
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Ok(out.into_bytes())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            let bytes = if big_endian {
                u.to_be_bytes()
            } else {
                u.to_le_bytes()
            };
            out.extend_from_slice(&bytes);
        }
        out
    }

    #[test]
    fn test_giant_counts_rejected_text() {
        let cases: &[(&str, &str)] = &[
            (
                "IntervalTier giant size",
                "File type = \"ooTextFile\"\nObject class = \"IntervalTier\"\n0 1 2147483647\n",
            ),
            (
                "TextTier giant size",
                "File type = \"ooTextFile\"\nObject class = \"TextTier\"\n0 1 2147483647\n",
            ),
            (
                "TextGrid giant tier count",
                "File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n0 1 <exists> 2147483647\n",
            ),
            (
                "Collection giant size",
                "File type = \"ooTextFile\"\nObject class = \"Collection\"\n2147483647\n",
            ),
            (
                "Chronological giant tier count",
                "\"Praat chronological TextGrid text file\"\n0 1\n2147483647\n",
            ),
            (
                "Sound giant nx",
                "File type = \"ooTextFile\"\nObject class = \"Sound\"\n0 1 2147483647 0.001 0.0005 1 1 1 1 1\n",
            ),
            (
                "Sound giant ny with zero nx",
                "File type = \"ooTextFile\"\nObject class = \"Sound\"\n0 1 0 0.001 0.0005 1 1 2147483647 1 1\n",
            ),
        ];

        for (label, input) in cases {
            assert!(
                parse_praat_bytes(input.as_bytes(), "malformed").is_err(),
                "expected Err for {label}"
            );
        }
    }

    #[test]
    fn test_giant_counts_rejected_binary() {
        // 1. Binary TextGrid with huge tier count
        let mut bw = BinaryWriter::new();
        bw.write_ascii_raw("ooBinaryFile");
        bw.write_w8("TextGrid").unwrap();
        bw.write_r64(0.0);
        bw.write_r64(1.0);
        bw.write_u8(1);
        bw.write_i32(i32::MAX);
        assert!(parse_praat_bytes(&bw.into_bytes(), "tg.bin").is_err());

        // 2. Binary IntervalTier with huge interval count
        let mut bw = BinaryWriter::new();
        bw.write_ascii_raw("ooBinaryFile");
        bw.write_w8("IntervalTier").unwrap();
        bw.write_r64(0.0);
        bw.write_r64(1.0);
        bw.write_i32(i32::MAX);
        assert!(parse_praat_bytes(&bw.into_bytes(), "iv.bin").is_err());

        // 3. Binary TextTier with huge point count
        let mut bw = BinaryWriter::new();
        bw.write_ascii_raw("ooBinaryFile");
        bw.write_w8("TextTier").unwrap();
        bw.write_r64(0.0);
        bw.write_r64(1.0);
        bw.write_i32(i32::MAX);
        assert!(parse_praat_bytes(&bw.into_bytes(), "pt.bin").is_err());

        // 4. Binary Collection with huge size
        let mut bw = BinaryWriter::new();
        bw.write_ascii_raw("ooBinaryFile");
        bw.write_w8("Collection").unwrap();
        bw.write_i32(i32::MAX);
        assert!(parse_praat_bytes(&bw.into_bytes(), "col.bin").is_err());

        // 5. Binary Sound 2 with huge nx
        let mut bw = BinaryWriter::new();
        bw.write_ascii_raw("ooBinaryFile");
        bw.write_w8("Sound 2").unwrap();
        bw.write_r64(0.0);
        bw.write_r64(1.0);
        bw.write_i32(i32::MAX);
        bw.write_r64(0.001);
        bw.write_r64(0.0005);
        bw.write_r64(1.0);
        bw.write_r64(1.0);
        bw.write_i32(1);
        bw.write_r64(1.0);
        bw.write_r64(1.0);
        assert!(parse_praat_bytes(&bw.into_bytes(), "snd_nx.bin").is_err());

        // 6. Binary Sound v1 with huge ny and nx = 0
        let mut bw = BinaryWriter::new();
        bw.write_ascii_raw("ooBinaryFile");
        bw.write_w8("Sound").unwrap();
        bw.write_r64(0.0);
        bw.write_r64(1.0);
        bw.write_i32(0);
        bw.write_r64(0.001);
        bw.write_r64(0.0005);
        bw.write_r64(1.0);
        bw.write_r64(1.0);
        bw.write_i32(i32::MAX);
        bw.write_r64(1.0);
        bw.write_r64(1.0);
        assert!(parse_praat_bytes(&bw.into_bytes(), "snd_ny.bin").is_err());

        // 7. Truncated UTF-16BE w16 string declaring 65535 codepoints
        let truncated_w16 = [0xFFu8, 0xFF, 0xFF, 0xFF, 0x00, 0x41];
        let mut br = BinaryReader::new(&truncated_w16, 0);
        assert!(br.read_w16().is_err());
    }

    #[test]
    fn test_collection_recursion_depth_limit_text_and_binary() {
        let make_nested_text = |levels: usize| -> String {
            let mut s = String::from("File type = \"ooTextFile\"\nObject class = \"Collection\"\n");
            for _ in 0..levels.saturating_sub(1) {
                s.push_str("1 \"Collection\" \"nested\"\n");
            }
            s.push_str("1 \"TextGrid\" \"leaf\"\n0 1 <exists> 0\n");
            s
        };

        let ok_text = make_nested_text(MAX_COLLECTION_DEPTH);
        let parsed = parse_praat_bytes(ok_text.as_bytes(), "ok.Collection")
            .expect("depth == MAX_COLLECTION_DEPTH should succeed");
        assert_eq!(parsed.items.len(), 1);

        let too_deep_text = make_nested_text(MAX_COLLECTION_DEPTH + 1);
        assert!(
            parse_praat_bytes(too_deep_text.as_bytes(), "deep.Collection").is_err(),
            "depth > MAX_COLLECTION_DEPTH must fail in text Collection"
        );

        let make_nested_binary = |levels: usize| -> Vec<u8> {
            let mut bw = BinaryWriter::new();
            bw.write_ascii_raw("ooBinaryFile");
            bw.write_w8("Collection").unwrap();
            for _ in 0..levels.saturating_sub(1) {
                bw.write_i32(1);
                bw.write_w8("Collection").unwrap();
                bw.write_w16("nested").unwrap();
            }
            bw.write_i32(1);
            bw.write_w8("TextGrid").unwrap();
            bw.write_w16("leaf").unwrap();
            bw.write_r64(0.0);
            bw.write_r64(1.0);
            bw.write_u8(1);
            bw.write_i32(0);
            bw.into_bytes()
        };

        let ok_bin = make_nested_binary(MAX_COLLECTION_DEPTH);
        let parsed_bin = parse_praat_bytes(&ok_bin, "ok.Collection")
            .expect("binary depth == MAX_COLLECTION_DEPTH should succeed");
        assert_eq!(parsed_bin.items.len(), 1);

        let too_deep_bin = make_nested_binary(MAX_COLLECTION_DEPTH + 1);
        assert!(
            parse_praat_bytes(&too_deep_bin, "deep.Collection").is_err(),
            "depth > MAX_COLLECTION_DEPTH must fail in binary Collection"
        );
    }

    #[test]
    fn test_dirty_and_nonfinite_floats_rejected() {
        let bad_tokens = [
            "NaN",
            "nan",
            "Inf",
            "inf",
            "-inf",
            "+inf",
            "Infinity",
            "--undefined--",
            "1e999",
            "-1e999",
            "1/0",
            "0/0",
            "1/2/3",
            "1.2.3",
            "12abc",
            ".",
            "-.",
            "+.",
            ".e5",
            ".%",
        ];

        for tok in bad_tokens {
            let doc = format!(
                "File type = \"ooTextFile\"\nObject class = \"TextGrid\"\nxmin = {tok}\nxmax = 1.0\ntiers? <exists>\nsize = 0\n"
            );
            assert!(
                parse_praat_bytes(doc.as_bytes(), "bad_float.TextGrid").is_err(),
                "dirty float token '{tok}' must be rejected"
            );
        }

        // Binary NaN and Infinity in TextGrid xmin/xmax must be rejected
        for bad_val in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let mut bw = BinaryWriter::new();
            bw.write_ascii_raw("ooBinaryFile");
            bw.write_w8("TextGrid").unwrap();
            bw.buf.extend_from_slice(&bad_val.to_be_bytes());
            bw.write_r64(1.0);
            bw.write_u8(1);
            bw.write_i32(0);
            assert!(
                parse_praat_bytes(&bw.into_bytes(), "bad_bin.TextGrid").is_err(),
                "non-finite binary f64 {bad_val:?} must be rejected"
            );
        }

        // Binary NaN in Sound v1 f32 sample must be rejected
        for bad_f32 in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let mut bw = BinaryWriter::new();
            bw.write_ascii_raw("ooBinaryFile");
            bw.write_w8("Sound").unwrap();
            bw.write_r64(0.0);
            bw.write_r64(1.0);
            bw.write_i32(1);
            bw.write_r64(1.0);
            bw.write_r64(0.5);
            bw.write_r64(1.0);
            bw.write_r64(1.0);
            bw.write_i32(1);
            bw.write_r64(1.0);
            bw.write_r64(1.0);
            bw.buf.extend_from_slice(&bad_f32.to_be_bytes());
            assert!(
                parse_praat_bytes(&bw.into_bytes(), "bad_snd.Sound").is_err(),
                "non-finite binary f32 {bad_f32:?} must be rejected"
            );
        }
    }

    #[test]
    fn test_leading_decimal_floats_parse_accurately() {
        let raw = r#"File type = "ooTextFile"
Object class = "TextGrid"

xmin = -.5
xmax = +.5
tiers? <exists>
size = 2
item []:
    item [1]:
        class = "IntervalTier"
        name = "leading_dots"
        xmin = -.5
        xmax = +.5
        intervals: size = 3
        intervals [1]:
            xmin = -.5
            xmax = .0
            text = "neg_half"
        intervals [2]:
            xmin = .0
            xmax = .25
            text = "quarter"
        intervals [3]:
            xmin = .25
            xmax = .5
            text = "half"
    item [2]:
        class = "TextTier"
        name = "pts"
        xmin = -.5
        xmax = +.5
        points: size = 3
        points [1]:
            number = -.25
            mark = "p1"
        points [2]:
            number = +.5%
            mark = "p2"
        points [3]:
            number = .5e-1
            mark = "p3"
"#;

        let tg = parse_textgrid_bytes(raw.as_bytes()).expect("parse leading-dot floats");
        assert!((tg.xmin - (-0.5)).abs() < 1e-12);
        assert!((tg.xmax - 0.5).abs() < 1e-12);
        assert_eq!(tg.tiers.len(), 2);

        let ivs = &tg.tiers[0].intervals;
        assert_eq!(ivs.len(), 3);
        assert!((ivs[0].xmin - (-0.5)).abs() < 1e-12);
        assert!((ivs[0].xmax - 0.0).abs() < 1e-12);
        assert!((ivs[1].xmin - 0.0).abs() < 1e-12);
        assert!((ivs[1].xmax - 0.25).abs() < 1e-12);
        assert!((ivs[2].xmin - 0.25).abs() < 1e-12);
        assert!((ivs[2].xmax - 0.5).abs() < 1e-12);

        let pts = &tg.tiers[1].points;
        assert_eq!(pts.len(), 3);
        assert!((pts[0].number - (-0.25)).abs() < 1e-12);
        assert!((pts[1].number - 0.005).abs() < 1e-12);
        assert!((pts[2].number - 0.05).abs() < 1e-12);
    }

    #[test]
    fn test_bomless_and_bom_utf16_chinese_and_ipa_lossless() {
        let tier_name = "汉语与国际音标_一二三";
        let interval_text = "你好世界 [ʃæŋʰ˥] [ʂʅ˥] 一二三 🎙️";
        let source = format!(
            "File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = 0\nxmax = 1\ntiers? <exists>\nsize = 1\nitem []:\n    item [1]:\n        class = \"IntervalTier\"\n        name = \"{tier_name}\"\n        xmin = 0\n        xmax = 1\n        intervals: size = 1\n        intervals [1]:\n            xmin = 0\n            xmax = 1\n            text = \"{interval_text}\"\n"
        );

        let encodings: Vec<(&str, Vec<u8>)> = vec![
            ("BOM-less UTF-16LE", encode_utf16(&source, false, false)),
            ("BOM-less UTF-16BE", encode_utf16(&source, true, false)),
            ("BOM UTF-16LE", encode_utf16(&source, false, true)),
            ("BOM UTF-16BE", encode_utf16(&source, true, true)),
            ("UTF-8 BOM", {
                let mut v = vec![0xEF, 0xBB, 0xBF];
                v.extend_from_slice(source.as_bytes());
                v
            }),
            ("UTF-8", source.as_bytes().to_vec()),
        ];

        for (label, bytes) in encodings {
            let tg = parse_textgrid_bytes(&bytes)
                .unwrap_or_else(|e| panic!("{label} parse failed: {e}"));
            assert_eq!(tg.tiers.len(), 1, "{label} tier count");
            assert_eq!(tg.tiers[0].name, tier_name, "{label} tier name mismatch");
            assert_eq!(
                tg.tiers[0].intervals[0].text, interval_text,
                "{label} interval text mismatch"
            );
        }

        // Odd-length BOM-less UTF-16LE must error rather than corrupting text
        let mut odd_le = encode_utf16(&source, false, false);
        odd_le.pop();
        assert!(decode_praat_text_bytes(&odd_le).is_err());

        // Odd-length BOM-less UTF-16BE must error
        let mut odd_be = encode_utf16(&source, true, false);
        odd_be.pop();
        assert!(decode_praat_text_bytes(&odd_be).is_err());

        // Lone surrogate in BOM-less UTF-16LE must error
        let mut bad_surrogate_le = encode_utf16("File type = \"ooTextFile\"\n", false, false);
        bad_surrogate_le.extend_from_slice(&0xD800u16.to_le_bytes());
        assert!(decode_praat_text_bytes(&bad_surrogate_le).is_err());

        // Lone surrogate in BOM-present UTF-16BE must error
        let mut bad_surrogate_be = encode_utf16("File type = \"ooTextFile\"\n", true, true);
        bad_surrogate_be.extend_from_slice(&0xDC00u16.to_be_bytes());
        assert!(decode_praat_text_bytes(&bad_surrogate_be).is_err());
    }

    #[test]
    fn test_binary_string_length_limits_no_silent_truncation() {
        // w8 boundary tests: 254 ASCII, 255 ASCII, 255 CJK round-trip; 256 fails
        for sample in [
            "a".repeat(254),
            "b".repeat(255),
            "中".repeat(255),
        ] {
            let mut bw = BinaryWriter::new();
            bw.write_w8(&sample).expect("w8 within u8::MAX must succeed");
            let bytes = bw.into_bytes();
            let mut br = BinaryReader::new(&bytes, 0);
            assert_eq!(br.read_w8().expect("read_w8"), sample);
        }
        for overlong in ["a".repeat(256), "中".repeat(256)] {
            let mut bw = BinaryWriter::new();
            assert!(
                matches!(bw.write_w8(&overlong), Err(CoreError::Serialize(_))),
                "w8 > u8::MAX must return CoreError::Serialize"
            );
        }

        // w16 boundary tests: 65534 ASCII, 65535 ASCII, 65535 CJK round-trip; 65536 fails
        for sample in [
            "a".repeat(65534),
            "b".repeat(65535),
            "音".repeat(65535),
        ] {
            let mut bw = BinaryWriter::new();
            bw.write_w16(&sample)
                .expect("w16 within u16::MAX must succeed");
            let bytes = bw.into_bytes();
            let mut br = BinaryReader::new(&bytes, 0);
            assert_eq!(br.read_w16().expect("read_w16"), sample);
        }
        for overlong in ["a".repeat(65536), "音".repeat(65536)] {
            let mut bw = BinaryWriter::new();
            assert!(
                matches!(bw.write_w16(&overlong), Err(CoreError::Serialize(_))),
                "w16 > u16::MAX must return CoreError::Serialize"
            );
        }

        // End-to-end binary TextGrid & Collection serialization reject overlong w16 strings
        let overlong_tg = TextGrid {
            name: "x".repeat(65536),
            xmin: 0.0,
            xmax: 1.0,
            tiers: vec![Tier {
                kind: TierKind::IntervalTier,
                name: "words".to_string(),
                xmin: 0.0,
                xmax: 1.0,
                intervals: vec![Interval {
                    xmin: 0.0,
                    xmax: 1.0,
                    text: "a".repeat(65536),
                }],
                points: Vec::new(),
                display_num: None,
            }],
        };
        assert!(matches!(
            serialize_binary(&overlong_tg),
            Err(CoreError::Serialize(_))
        ));
        assert!(matches!(
            serialize_textgrid(&overlong_tg, TextGridFormat::Binary),
            Err(CoreError::Serialize(_))
        ));
        assert!(matches!(
            serialize_collection(
                &[CollectionItem::TextGrid(overlong_tg)],
                CollectionFormat::Binary
            ),
            Err(CoreError::Serialize(_))
        ));
    }

    #[test]
    fn test_utf8_with_trailing_nul_padding_not_misdetected_as_utf16() {
        let base_utf8 = "File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = 0\nxmax = 1\ntiers? <exists>\nsize = 1\nitem []:\n    item [1]:\n        class = \"IntervalTier\"\n        name = \"中文层\"\n        xmin = 0\n        xmax = 1\n        intervals: size = 1\n        intervals [1]:\n            xmin = 0\n            xmax = 1\n            text = \"你好\"\n";

        for nul_count in [1usize, 2] {
            let mut padded = base_utf8.as_bytes().to_vec();
            padded.resize(padded.len() + nul_count, 0u8);
            assert_eq!(
                detect_bomless_utf16(&padded),
                None,
                "UTF-8 with {nul_count} trailing NUL byte(s) must NOT be misclassified as UTF-16"
            );
            let decoded = decode_praat_text_bytes(&padded).expect("decode UTF-8 with trailing NUL");
            assert!(decoded.starts_with("File type = \"ooTextFile\""));
            assert!(decoded.contains("中文层"));
        }

        // Also short UTF-8 snippets with 1-2 trailing NULs
        assert_eq!(detect_bomless_utf16(b"hello\0"), None);
        assert_eq!(detect_bomless_utf16(b"hello!\0\0"), None);
        assert_eq!(detect_bomless_utf16(b"a\0"), None);
    }

    #[test]
    fn test_sound_text_and_binary_reject_invalid_domain_dx_and_x1() {
        // 1. Text Sound: xmin > xmax, dx == 0, dx < 0, non-finite x1
        for (label, hdr) in [
            ("xmin > xmax", "2.0 1.0 1 0.001 0.5 1 1 1 1 1\n0.0\n"),
            ("dx == 0", "0.0 1.0 1 0.0 0.5 1 1 1 1 1\n0.0\n"),
            ("dx < 0", "0.0 1.0 1 -0.01 0.5 1 1 1 1 1\n0.0\n"),
            ("x1 NaN", "0.0 1.0 1 0.001 NaN 1 1 1 1 1\n0.0\n"),
            ("x1 Inf", "0.0 1.0 1 0.001 1e999 1 1 1 1 1\n0.0\n"),
        ] {
            let doc = format!("File type = \"ooTextFile\"\nObject class = \"Sound\"\n{hdr}");
            assert!(
                parse_praat_bytes(doc.as_bytes(), "bad.Sound").is_err(),
                "Sound text ({label}) must be rejected"
            );
        }

        // 2. Binary Sound: xmin > xmax, dx == 0, dx < 0, non-finite x1
        let make_bin_sound = |xmin: f64, xmax: f64, dx: f64, x1: f64| -> Vec<u8> {
            let mut bw = BinaryWriter::new();
            bw.write_ascii_raw("ooBinaryFile");
            bw.write_w8("Sound 2").unwrap();
            bw.buf.extend_from_slice(&xmin.to_be_bytes());
            bw.buf.extend_from_slice(&xmax.to_be_bytes());
            bw.write_i32(1);
            bw.buf.extend_from_slice(&dx.to_be_bytes());
            bw.buf.extend_from_slice(&x1.to_be_bytes());
            bw.write_r64(1.0);
            bw.write_r64(1.0);
            bw.write_i32(1);
            bw.write_r64(1.0);
            bw.write_r64(1.0);
            bw.write_r64(0.0);
            bw.into_bytes()
        };

        for (label, bytes) in [
            ("bin xmin > xmax", make_bin_sound(2.0, 1.0, 0.001, 0.5)),
            ("bin dx == 0", make_bin_sound(0.0, 1.0, 0.0, 0.5)),
            ("bin dx < 0", make_bin_sound(0.0, 1.0, -0.001, 0.5)),
            ("bin x1 NaN", make_bin_sound(0.0, 1.0, 0.001, f64::NAN)),
            ("bin x1 Inf", make_bin_sound(0.0, 1.0, 0.001, f64::INFINITY)),
        ] {
            assert!(
                parse_praat_bytes(&bytes, "bad_bin.Sound").is_err(),
                "Sound binary ({label}) must be rejected"
            );
        }
    }

    #[cfg(feature = "legacy-cjk-encoding")]
    #[test]
    fn test_legacy_cjk_gb18030_big5_shift_jis_and_win1252_lossless() {
        let build_tg = |tier_name: &str, items: &[&str]| -> String {
            let mut s = format!(
                "File type = \"ooTextFile\"\nObject class = \"TextGrid\"\n\nxmin = 0\nxmax = 1\ntiers? <exists>\nsize = 1\nitem []:\n    item [1]:\n        class = \"IntervalTier\"\n        name = \"{tier_name}\"\n        xmin = 0\n        xmax = 1\n        intervals: size = {}\n",
                items.len()
            );
            let step = 1.0 / (items.len() as f64);
            for (idx, text) in items.iter().enumerate() {
                let a = (idx as f64) * step;
                let b = ((idx + 1) as f64) * step;
                s.push_str(&format!(
                    "        intervals [{}]:\n            xmin = {a}\n            xmax = {b}\n            text = \"{text}\"\n",
                    idx + 1
                ));
            }
            s
        };

        let cases: &[(&str, &'static encoding_rs::Encoding, &str, &[&str])] = &[
            (
                "GB18030",
                encoding_rs::GB18030,
                "中文标注层",
                &["你好世界", "语音学实验测试"],
            ),
            (
                "Big5",
                encoding_rs::BIG5,
                "語音標註",
                &["這是繁體中文臺灣語言學測試資料", "聲調分析"],
            ),
            (
                "Shift_JIS",
                encoding_rs::SHIFT_JIS,
                "音声層",
                &["こんにちは世界", "テキストグリッド音声学"],
            ),
            (
                "Windows-1252",
                encoding_rs::WINDOWS_1252,
                "français",
                &["café", "über", "Straße"],
            ),
        ];

        for &(label, enc, tier_name, intervals) in cases {
            let source = build_tg(tier_name, intervals);
            let (encoded, _, had_unmappable) = enc.encode(&source);
            assert!(
                !had_unmappable,
                "{label} test fixture must encode without unmappable chars"
            );
            assert!(
                std::str::from_utf8(&encoded).is_err(),
                "{label} fixture bytes must not be valid UTF-8"
            );

            let tg = parse_textgrid_bytes(&encoded)
                .unwrap_or_else(|e| panic!("{label} parse failed: {e}"));
            assert_eq!(tg.tiers.len(), 1, "{label} tier count");
            assert_eq!(tg.tiers[0].name, tier_name, "{label} tier name mismatch");
            assert_eq!(
                tg.tiers[0].intervals.len(),
                intervals.len(),
                "{label} interval count"
            );
            for (idx, expected) in intervals.iter().enumerate() {
                assert_eq!(
                    tg.tiers[0].intervals[idx].text, *expected,
                    "{label} interval[{idx}] text mismatch"
                );
            }
        }
    }
}
