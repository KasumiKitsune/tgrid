/**
 * klatt-lf-synth/singing — Scientific Pitch, MIDI, & Compact Jianpu/Note-Score DSL Parser
 */
const NOTE_CLASS_SEMITONES = Object.freeze({
    C: 0,
    D: 2,
    E: 4,
    F: 5,
    G: 7,
    A: 9,
    B: 11,
});
const JIANPU_DEGREE_SEMITONES = Object.freeze([0, 0, 2, 4, 5, 7, 9, 11]);
export function midiToHz(midi) {
    return 440.0 * Math.pow(2.0, (midi - 69.0) / 12.0);
}
export function hzToMidi(hz) {
    return 69.0 + 12.0 * Math.log2(Math.max(20.0, hz) / 440.0);
}
export function midiToCents(midi) {
    return (midi - 69.0) * 100.0;
}
export function centsToHz(centsFromA4) {
    return 440.0 * Math.pow(2.0, centsFromA4 / 1200.0);
}
/**
 * Parse scientific pitch ('C4' -> 60, 'F#4' -> 66, 'Eb5' -> 75), Jianpu degree ('1'..'7',
 * `1'` octave up, `5,` octave down relative to `keyBaseMidi`), MIDI number (12..114),
 * or raw Hz (>114). Returns `null` for rests (`null`, `0`, `'0'`, `'R'`, `'rest'`, `'_'`).
 */
export function parsePitchToMidi(pitch, keyBaseMidi = 60) {
    if (pitch === null || pitch === undefined)
        return null;
    if (typeof pitch === 'number') {
        if (!Number.isFinite(pitch) || pitch <= 0)
            return null;
        if (pitch <= 114)
            return pitch;
        return hzToMidi(pitch);
    }
    const raw = String(pitch).trim();
    if (!raw)
        return null;
    const lower = raw.toLowerCase();
    if (lower === '0' || lower === 'r' || lower === 'rest' || lower === 'sil' || lower === '_') {
        return null;
    }
    // Scientific pitch notation: e.g., C4, F#4, Bb3, Eb5
    const sciMatch = raw.match(/^([A-Ga-g])([#♯b♭]?)(-?\d)$/);
    if (sciMatch) {
        const letter = sciMatch[1].toUpperCase();
        const acc = sciMatch[2];
        const oct = Number(sciMatch[3]);
        const base = NOTE_CLASS_SEMITONES[letter];
        if (base === undefined) {
            throw new Error(`Invalid note pitch "${raw}"`);
        }
        const accOffset = acc === '#' || acc === '♯' ? 1 : acc === 'b' || acc === '♭' ? -1 : 0;
        return (oct + 1) * 12 + base + accOffset;
    }
    // Jianpu scale degree: e.g., 1, 5, #4, b7, 1', 2'', 6,, 5.
    const jpMatch = raw.match(/^([#♯b♭]?)([1-7])(['’+]*|[.,_]*)$/);
    if (jpMatch) {
        const acc = jpMatch[1];
        const deg = Number(jpMatch[2]);
        const octMarks = jpMatch[3] ?? '';
        const accOffset = acc === '#' || acc === '♯' ? 1 : acc === 'b' || acc === '♭' ? -1 : 0;
        let octShift = 0;
        for (const ch of octMarks) {
            if (ch === "'" || ch === '’' || ch === '+')
                octShift += 12;
            else if (ch === ',' || ch === '.' || ch === '_')
                octShift -= 12;
        }
        return keyBaseMidi + (JIANPU_DEGREE_SEMITONES[deg] ?? 0) + accOffset + octShift;
    }
    // Numeric MIDI or raw Hz string (e.g. "60", "440hz")
    const hzMatch = lower.match(/^(\d+(?:\.\d+)?)hz$/);
    if (hzMatch) {
        return hzToMidi(Number(hzMatch[1]));
    }
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 0) {
        return asNum <= 114 ? asNum : hzToMidi(asNum);
    }
    throw new Error(`Unable to parse singing pitch "${raw}". Expected scientific pitch (e.g. "G4", "Eb5"), Jianpu ("5", "1'"), MIDI (60), or "R"/"0" for rest.`);
}
const BREATH_LYRICS = new Set(['breath', 'br', 'inhale', '换气', '吸气', '^']);
function isNoteDurationToken(tok) {
    return /^[^/\s]+\/[0-9.]+[~^*!]*(?:\[[^\]]*\])?(?:[=:].*)?$/.test(tok);
}
function parseBracketNoteAttrs(attrText) {
    const out = {};
    const parts = attrText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    for (const part of parts) {
        const eqIdx = part.indexOf('=');
        const key = (eqIdx >= 0 ? part.slice(0, eqIdx) : part).trim().toLowerCase();
        const val = (eqIdx >= 0 ? part.slice(eqIdx + 1) : '').trim().toLowerCase();
        const boolVal = val === '' || !(val === 'false' || val === '0' || val === 'off' || val === 'no');
        if (key === 'sigh')
            out.sigh = boolVal;
        else if (key === 'no-sigh' || key === 'nosigh')
            out.sigh = false;
        else if (key === 'ornament' || key === 'orn')
            out.ornament = boolVal;
        else if (key === 'no-ornament' || key === 'noornament' || key === 'neutral')
            out.ornament = false;
        else if (key === 'portamento' || key === 'port')
            out.portamento = boolVal;
        else if (key === 'legato')
            out.legato = boolVal;
        else if (key === 'staccato' || key === 'nonlegato')
            out.legato = false;
        else if ((key === 'dyn' || key === 'dynamics') && val) {
            const n = Number(val);
            if (Number.isFinite(n)) {
                out.dynamics = Math.min(1.0, Math.max(0.08, n));
            }
        }
    }
    return out;
}
/**
 * Parse a compact human-readable singing DSL string into a structured `VocalScore`.
 *
 * Supported syntax:
 * ```text
 * @bpm 88 @lang zh @voice female @style pop @tonemode ornamental @key Eb4 @transpose 0 @leadsilence 0 @autodynamics on
 * 3/1 好  3/0.5 一  5/0.5 朵  6/0.5 美  1'/0.5 丽  1'/0.5 的  6/0.5 茉  5/1 莉  5/0.5 -  6/0.5 -  5/1 花
 * 0/0.5 换气
 * ```
 * Or universal IPA (`@lang ipa` or inline `[...]` / `/.../`):
 * ```text
 * @bpm 92 @lang ipa @voice female
 * C4/1 [kʷɔːŋ]  D4/1 -  E4/2 [tʊŋ]
 * ```
 */
export function parseSingingDsl(dsl) {
    const cleanedLines = String(dsl ?? '')
        .split(/\r?\n/)
        .map((line) => line.replace(/(?:\/\/|(?:^|\s)#(?![1-7])).*$/, '').trim())
        .filter((line) => line.length > 0);
    let bpm = 92;
    let lang = 'auto';
    let voice;
    let style = 'pop';
    let toneMode = 'neutral';
    let f1Tracking = true;
    let autoDynamics;
    let transposeSemitones = 0;
    let keyBaseMidi = 60; // C4 default for Jianpu
    let leadSilenceSec;
    let tailSilenceSec;
    const tokens = [];
    for (const line of cleanedLines) {
        const parts = line.split(/\s+/).filter(Boolean);
        tokens.push(...parts);
    }
    const notes = [];
    let i = 0;
    while (i < tokens.length) {
        const tok = tokens[i];
        if (tok === '|') {
            i++;
            continue;
        }
        if (tok.startsWith('@')) {
            const directive = tok.slice(1).toLowerCase();
            const val = tokens[i + 1] ?? '';
            if (directive === 'bpm' && val) {
                const n = Number(val);
                if (Number.isFinite(n) && n > 20 && n <= 320)
                    bpm = n;
                i += 2;
                continue;
            }
            if (directive === 'lang' && val) {
                const l = val.toLowerCase();
                if (l === 'zh' || l === 'ja' || l === 'en' || l === 'ipa' || l === 'auto') {
                    lang = l;
                }
                else if (l === 'xsampa' || l === 'x-sampa' || l === 'phonetic') {
                    lang = 'ipa';
                }
                else if (l.startsWith('en-') || l === 'english') {
                    lang = 'en';
                }
                else if (l.startsWith('zh-') || l === 'mandarin' || l === 'chinese') {
                    lang = 'zh';
                }
                else if (l.startsWith('ja-') || l === 'japanese') {
                    lang = 'ja';
                }
                i += 2;
                continue;
            }
            if (directive === 'voice' && val) {
                voice = val;
                i += 2;
                continue;
            }
            if (directive === 'style' && val) {
                const s = val.toLowerCase();
                if (s === 'pop' || s === 'ballad' || s === 'classical')
                    style = s;
                i += 2;
                continue;
            }
            if ((directive === 'tone' || directive === 'tonemode') && val) {
                const tm = val.toLowerCase();
                if (tm === 'neutral' || tm === 'ornamental')
                    toneMode = tm;
                i += 2;
                continue;
            }
            if (directive === 'key' && val) {
                const parsedKey = parsePitchToMidi(val, 60);
                if (parsedKey !== null)
                    keyBaseMidi = parsedKey;
                i += 2;
                continue;
            }
            if ((directive === 'transpose' || directive === 'transposesemitones') && val) {
                const tr = Number(val);
                if (Number.isFinite(tr))
                    transposeSemitones = tr;
                i += 2;
                continue;
            }
            if (directive === 'f1track' || directive === 'f1tracking') {
                const vLow = val.toLowerCase();
                f1Tracking = !(vLow === 'false' || vLow === 'off' || vLow === '0');
                i += 2;
                continue;
            }
            if ((directive === 'autodynamics' ||
                directive === 'auto-dynamics' ||
                directive === 'autodyn') &&
                val !== '') {
                const vLow = val.toLowerCase();
                autoDynamics = !(vLow === 'false' || vLow === 'off' || vLow === '0' || vLow === 'no');
                i += 2;
                continue;
            }
            if ((directive === 'leadsilence' ||
                directive === 'lead-silence' ||
                directive === 'leadsilencesec') &&
                val !== '') {
                const ls = Number(val);
                if (Number.isFinite(ls) && ls >= 0 && ls <= 10) {
                    leadSilenceSec = ls;
                }
                i += 2;
                continue;
            }
            if ((directive === 'tailsilence' ||
                directive === 'tail-silence' ||
                directive === 'tailsilencesec') &&
                val !== '') {
                const ts = Number(val);
                if (Number.isFinite(ts) && ts >= 0 && ts <= 10) {
                    tailSilenceSec = ts;
                }
                i += 2;
                continue;
            }
            i++;
            continue;
        }
        // Match note token: <pitch>/<beats>[flags][attrs][=<lyric>|:<lyric>]
        const slashIdx = tok.indexOf('/');
        if (slashIdx > 0 && !tok.startsWith('/')) {
            const rawPitchPart = tok.slice(0, slashIdx);
            const restPart = tok.slice(slashIdx + 1);
            const eqMatch = restPart.match(/^([0-9.]+)([~^*!]*)(?:\[([^\]]*)\])?(?:[=:](.*))?$/);
            if (!eqMatch) {
                throw new Error(`Invalid note duration token "${tok}" in singing DSL`);
            }
            const beats = Number(eqMatch[1]);
            if (!Number.isFinite(beats) || beats <= 0) {
                throw new Error(`Invalid beat duration in "${tok}"`);
            }
            const modFlags = eqMatch[2] ?? '';
            const bracketRaw = eqMatch[3];
            let inlineLyric = eqMatch[4];
            if (inlineLyric === undefined && i + 1 < tokens.length) {
                const peek = tokens[i + 1];
                if (!peek.startsWith('@') && peek !== '|' && !isNoteDurationToken(peek)) {
                    inlineLyric = peek;
                    i++;
                    if (inlineLyric.startsWith('[') && !inlineLyric.includes(']')) {
                        while (i + 1 < tokens.length) {
                            const nxtTok = tokens[i + 1];
                            if (nxtTok.startsWith('@') || nxtTok === '|' || isNoteDurationToken(nxtTok))
                                break;
                            inlineLyric += ` ${nxtTok}`;
                            i++;
                            if (nxtTok.includes(']'))
                                break;
                        }
                    }
                }
            }
            const midi = parsePitchToMidi(rawPitchPart, keyBaseMidi);
            let portamento = modFlags.includes('~');
            const hasCaretFlag = modFlags.includes('^');
            let ornament = modFlags.includes('*')
                ? true
                : modFlags.includes('!')
                    ? false
                    : undefined;
            let sigh = midi !== null && hasCaretFlag ? true : undefined;
            let breath = midi === null && hasCaretFlag;
            if (bracketRaw !== undefined) {
                const parsedAttrs = parseBracketNoteAttrs(bracketRaw);
                if (parsedAttrs.portamento !== undefined)
                    portamento = parsedAttrs.portamento;
                if (parsedAttrs.ornament !== undefined)
                    ornament = parsedAttrs.ornament;
                if (parsedAttrs.sigh !== undefined)
                    sigh = parsedAttrs.sigh;
                let lyric = (inlineLyric ?? '').trim();
                if (!lyric.startsWith('/') && !lyric.startsWith('[')) {
                    while (lyric.length > 1) {
                        const tail = lyric[lyric.length - 1];
                        if (tail === '~') {
                            portamento = true;
                            lyric = lyric.slice(0, -1);
                        }
                        else if (tail === '*') {
                            ornament = true;
                            lyric = lyric.slice(0, -1);
                        }
                        else if (tail === '^') {
                            if (midi === null)
                                breath = true;
                            else
                                sigh = true;
                            lyric = lyric.slice(0, -1);
                        }
                        else {
                            break;
                        }
                    }
                }
                if (midi === null) {
                    if (BREATH_LYRICS.has(lyric.toLowerCase())) {
                        breath = true;
                    }
                    notes.push({
                        pitch: null,
                        beats,
                        lyric: '',
                        breath,
                    });
                }
                else {
                    const noteObj = {
                        pitch: midi,
                        beats,
                        lyric: lyric || 'a',
                        portamento,
                    };
                    if (ornament !== undefined)
                        noteObj.ornament = ornament;
                    if (sigh !== undefined)
                        noteObj.sigh = sigh;
                    if (parsedAttrs.legato !== undefined)
                        noteObj.legato = parsedAttrs.legato;
                    if (parsedAttrs.dynamics !== undefined)
                        noteObj.dynamics = parsedAttrs.dynamics;
                    notes.push(noteObj);
                }
                i++;
                continue;
            }
            let lyric = (inlineLyric ?? '').trim();
            if (!lyric.startsWith('/') && !lyric.startsWith('[')) {
                while (lyric.length > 1) {
                    const tail = lyric[lyric.length - 1];
                    if (tail === '~') {
                        portamento = true;
                        lyric = lyric.slice(0, -1);
                    }
                    else if (tail === '*') {
                        ornament = true;
                        lyric = lyric.slice(0, -1);
                    }
                    else if (tail === '^') {
                        if (midi === null)
                            breath = true;
                        else
                            sigh = true;
                        lyric = lyric.slice(0, -1);
                    }
                    else {
                        break;
                    }
                }
            }
            if (midi === null) {
                if (BREATH_LYRICS.has(lyric.toLowerCase())) {
                    breath = true;
                }
                notes.push({
                    pitch: null,
                    beats,
                    lyric: '',
                    breath,
                });
            }
            else {
                const noteObj = {
                    pitch: midi,
                    beats,
                    lyric: lyric || 'a',
                    portamento,
                };
                if (ornament !== undefined)
                    noteObj.ornament = ornament;
                if (sigh !== undefined)
                    noteObj.sigh = sigh;
                notes.push(noteObj);
            }
            i++;
            continue;
        }
        i++;
    }
    const outScore = {
        bpm,
        lang,
        voice,
        style,
        toneMode,
        f1Tracking,
        transposeSemitones,
        notes,
    };
    if (autoDynamics !== undefined)
        outScore.autoDynamics = autoDynamics;
    if (leadSilenceSec !== undefined)
        outScore.leadSilenceSec = leadSilenceSec;
    if (tailSilenceSec !== undefined)
        outScore.tailSilenceSec = tailSilenceSec;
    return outScore;
}
