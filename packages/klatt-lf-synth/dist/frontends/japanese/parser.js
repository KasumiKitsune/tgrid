/**
 * klatt-lf-synth — Pure-Rule Hiragana, Katakana & Hepburn/Kunrei Romaji Mora Parser
 * and Phonological Context Resolver (Sokuon, 4-Way Moraic Nasal & High-Vowel Devoicing)
 */
import { ACCENT_CHARS, KANA_DIGRAPHS, KANA_MONOGRAPHS, MACRON_MAP, ROMAJI_CV_TABLE, TOKYO_ACCENT_LEXICON, katakanaToHiraganaPreserveChoon, resolveBunsetsuStemAndParticle, resolveSurfaceChunkToSubWords, } from './lexicon.js';
export const VOICELESS_OBSTRUENTS = new Set([
    'p',
    'pj',
    't',
    'k',
    'kj',
    'ts',
    'tɕ',
    's',
    'ɕ',
    'ç',
    'ɸ',
    'h',
]);
export function isJapaneseSyllableToken(tok) {
    return tok.kind === 'syllable';
}
export function isJapanesePauseToken(tok) {
    return tok.kind === 'pause';
}
function countKanaMoras(hira) {
    const chars = Array.from(hira);
    let count = 0;
    let i = 0;
    while (i < chars.length) {
        const ch = chars[i];
        const two = i + 1 < chars.length ? ch + chars[i + 1] : '';
        if (two && KANA_DIGRAPHS[two]) {
            count += 1;
            i += 2;
            continue;
        }
        if (ch === 'っ' || ch === 'ん' || ch === 'ー' || KANA_MONOGRAPHS[ch]) {
            count += 1;
        }
        i += 1;
    }
    return count;
}
export function parseWordToMoras(rawWord) {
    let w = rawWord.trim();
    if (!w)
        return [];
    let forceHeiban = false;
    if (w.endsWith('=')) {
        forceHeiban = true;
        w = w.slice(0, -1);
    }
    if (!w)
        return [];
    const hadMarkerBeforeTrailingHa = !isAsciiOnly(w) &&
        w.endsWith('は') &&
        /['’↓＼˥*=].*は$/.test(rawWord);
    const hadMarkerBeforeTrailingHe = !isAsciiOnly(w) &&
        w.endsWith('へ') &&
        /['’↓＼˥*=].*へ$/.test(rawWord);
    const isAsciiWord = isAsciiOnly(w);
    const rawMoras = [];
    if (isAsciiWord) {
        const s = w.toLowerCase();
        let i = 0;
        while (i < s.length) {
            const ch = s[i];
            if (ch === '=') {
                forceHeiban = true;
                i++;
                continue;
            }
            if (ch === '-') {
                const last = rawMoras[rawMoras.length - 1];
                if (last && last.vowel) {
                    rawMoras.push({ type: 'R', kana: 'ー', romaji: 'ー', accentAfter: false });
                }
                i++;
                continue;
            }
            if (ACCENT_CHARS.has(ch)) {
                const last = rawMoras[rawMoras.length - 1];
                if (last)
                    last.accentAfter = true;
                i++;
                continue;
            }
            let normRest = '';
            const macronAtPos = new Set();
            for (let p = i; p < Math.min(s.length, i + 6); p++) {
                const c = s[p];
                const mac = MACRON_MAP[c];
                if (mac) {
                    macronAtPos.add(normRest.length);
                    normRest += mac;
                }
                else {
                    normRest += c;
                }
            }
            if (normRest.startsWith('tch') ||
                normRest.startsWith('cch') ||
                (normRest.length >= 2 &&
                    normRest[0] === normRest[1] &&
                    'kstpzdgbcfhj'.includes(normRest[0]))) {
                rawMoras.push({ type: 'Q', kana: 'っ', romaji: 'Q', accentAfter: false });
                i += 1;
                continue;
            }
            if (ch === 'm' && i + 1 < s.length && 'bpm'.includes(s[i + 1])) {
                rawMoras.push({ type: 'N', kana: 'ん', romaji: 'n', accentAfter: false });
                i += 1;
                continue;
            }
            if (ch === 'n') {
                const nextCh = s[i + 1] ?? '';
                const nextNorm = MACRON_MAP[nextCh] ?? nextCh;
                if (!nextCh) {
                    rawMoras.push({ type: 'N', kana: 'ん', romaji: 'n', accentAfter: false });
                    i += 1;
                    continue;
                }
                if (ACCENT_CHARS.has(nextCh)) {
                    const afterTick = s[i + 2] ?? '';
                    const afterNorm = MACRON_MAP[afterTick] ?? afterTick;
                    const isDisambiguator = Boolean(afterNorm && 'aiueoy'.includes(afterNorm));
                    rawMoras.push({
                        type: 'N',
                        kana: 'ん',
                        romaji: 'n',
                        accentAfter: !isDisambiguator,
                    });
                    i += 2;
                    continue;
                }
                if (!'aiueoy'.includes(nextNorm)) {
                    rawMoras.push({ type: 'N', kana: 'ん', romaji: 'n', accentAfter: false });
                    i += 1;
                    continue;
                }
            }
            let matched = null;
            for (const entry of ROMAJI_CV_TABLE) {
                if (normRest.startsWith(entry[0])) {
                    matched = entry;
                    break;
                }
            }
            if (matched) {
                const [pat, cons, vowel, kana, rom] = matched;
                const hadMacron = macronAtPos.has(pat.length - 1);
                i += pat.length;
                let accentOnFirst = false;
                while (i < s.length && ACCENT_CHARS.has(s[i])) {
                    accentOnFirst = true;
                    i++;
                }
                rawMoras.push({
                    type: 'cv',
                    cons,
                    vowel,
                    kana,
                    romaji: rom || pat,
                    accentAfter: accentOnFirst,
                });
                if (hadMacron) {
                    rawMoras.push({ type: 'R', kana: 'ー', romaji: vowel, accentAfter: false });
                }
            }
            else {
                i++;
            }
        }
    }
    else {
        const origChars = Array.from(w);
        const hiraStr = katakanaToHiraganaPreserveChoon(w);
        const hiraChars = Array.from(hiraStr);
        let i = 0;
        while (i < hiraChars.length) {
            const ch = hiraChars[i];
            if (ch === '=') {
                forceHeiban = true;
                i++;
                continue;
            }
            if (ACCENT_CHARS.has(ch)) {
                const last = rawMoras[rawMoras.length - 1];
                if (last)
                    last.accentAfter = true;
                i++;
                continue;
            }
            if (ch === 'っ') {
                rawMoras.push({ type: 'Q', kana: origChars[i] ?? 'っ', romaji: 'Q', accentAfter: false });
                i++;
                continue;
            }
            if (ch === 'ん') {
                let acc = false;
                const disp = origChars[i] ?? 'ん';
                i++;
                while (i < hiraChars.length && ACCENT_CHARS.has(hiraChars[i])) {
                    acc = true;
                    i++;
                }
                rawMoras.push({ type: 'N', kana: disp, romaji: 'n', accentAfter: acc });
                continue;
            }
            if (ch === 'ー') {
                let acc = false;
                i++;
                while (i < hiraChars.length && ACCENT_CHARS.has(hiraChars[i])) {
                    acc = true;
                    i++;
                }
                rawMoras.push({ type: 'R', kana: 'ー', romaji: 'ー', accentAfter: acc });
                continue;
            }
            const two = i + 1 < hiraChars.length ? ch + hiraChars[i + 1] : '';
            const digraph = two ? KANA_DIGRAPHS[two] : undefined;
            if (digraph) {
                const [cons, vowel, rom] = digraph;
                const disp = (origChars[i] ?? '') + (origChars[i + 1] ?? '');
                i += 2;
                let acc = false;
                while (i < hiraChars.length && ACCENT_CHARS.has(hiraChars[i])) {
                    acc = true;
                    i++;
                }
                rawMoras.push({ type: 'cv', cons, vowel, kana: disp, romaji: rom, accentAfter: acc });
                continue;
            }
            const monograph = KANA_MONOGRAPHS[ch];
            if (monograph) {
                const [cons, vowel, rom] = monograph;
                const disp = origChars[i] ?? ch;
                i += 1;
                let acc = false;
                while (i < hiraChars.length && ACCENT_CHARS.has(hiraChars[i])) {
                    acc = true;
                    i++;
                }
                rawMoras.push({ type: 'cv', cons, vowel, kana: disp, romaji: rom, accentAfter: acc });
                continue;
            }
            i++;
        }
    }
    if (rawMoras.length === 0)
        return [];
    const cleanKanaKey = katakanaToHiraganaPreserveChoon(rawMoras.map((m) => m.kana).join(''));
    const directLexEntry = TOKYO_ACCENT_LEXICON.get(cleanKanaKey);
    const bunsetsu = resolveBunsetsuStemAndParticle(cleanKanaKey);
    // Convert topic particle は -> wa and directional particle へ -> e
    const shouldReadFinalWa = Boolean((directLexEntry && directLexEntry.finalWa) ||
        (bunsetsu.particle && bunsetsu.particle.finalWa) ||
        (!directLexEntry && hadMarkerBeforeTrailingHa) ||
        (!directLexEntry &&
            rawMoras.length >= 4 &&
            (cleanKanaKey.endsWith('には') ||
                cleanKanaKey.endsWith('では') ||
                cleanKanaKey.endsWith('とは') ||
                cleanKanaKey.endsWith('からは') ||
                cleanKanaKey.endsWith('までは'))));
    if (shouldReadFinalWa) {
        const lastM = rawMoras[rawMoras.length - 1];
        if (lastM.type === 'cv' && lastM.cons === 'h' && lastM.vowel === 'a') {
            lastM.cons = 'w';
            lastM.romaji = 'wa';
        }
    }
    const shouldReadFinalE = Boolean((directLexEntry && directLexEntry.finalE) ||
        (bunsetsu.particle && bunsetsu.particle.finalE) ||
        (!directLexEntry && hadMarkerBeforeTrailingHe));
    if (shouldReadFinalE) {
        const lastM = rawMoras[rawMoras.length - 1];
        if (lastM.type === 'cv' && lastM.cons === 'h' && lastM.vowel === 'e') {
            lastM.cons = 'zero';
            lastM.romaji = 'e';
        }
    }
    let explicitAccent = null;
    for (let idx = 0; idx < rawMoras.length; idx++) {
        if (rawMoras[idx].accentAfter) {
            explicitAccent = idx + 1;
            break;
        }
    }
    const totalMoras = rawMoras.length;
    let accentKernel = 0;
    if (forceHeiban) {
        // If Heiban stem is followed by enclitic copula です/でした (e.g. がくせい=です),
        // Tokyo Japanese places the accent on で (stemMoras + 1) so final す is L and devoices.
        if (bunsetsu.particle && bunsetsu.particle.copula) {
            const stemMoras = countKanaMoras(bunsetsu.stemKana);
            accentKernel = stemMoras + 1;
        }
        else {
            accentKernel = 0;
        }
    }
    else if (explicitAccent !== null) {
        accentKernel = explicitAccent;
    }
    else if (directLexEntry && typeof directLexEntry.accent === 'number') {
        accentKernel = directLexEntry.accent;
    }
    else if (bunsetsu.stemEntry && typeof bunsetsu.stemEntry.accent === 'number') {
        const stemAcc = bunsetsu.stemEntry.accent;
        const stemMoras = countKanaMoras(bunsetsu.stemKana);
        if (bunsetsu.particle && bunsetsu.particle.copula) {
            accentKernel = stemAcc === 0 ? stemMoras + 1 : stemAcc;
        }
        else if (bunsetsu.particle &&
            bunsetsu.particle.flattenOdaka &&
            stemMoras >= 2 &&
            stemAcc === stemMoras) {
            // Genitive の neutralizes Odaka nouns (e.g. やま' + の -> やまの= Heiban)
            accentKernel = 0;
        }
        else {
            accentKernel = stemAcc;
        }
    }
    else {
        accentKernel = 0;
    }
    const moraPitches = new Array(totalMoras);
    for (let mIdx = 0; mIdx < totalMoras; mIdx++) {
        const pos = mIdx + 1;
        if (totalMoras === 1) {
            moraPitches[mIdx] = accentKernel === 1 ? 'H*' : 'H';
        }
        else if (accentKernel === 1) {
            moraPitches[mIdx] = pos === 1 ? 'H*' : 'L';
        }
        else if (accentKernel === 0) {
            moraPitches[mIdx] = pos === 1 ? 'L' : 'H';
        }
        else {
            if (pos === 1)
                moraPitches[mIdx] = 'L';
            else if (pos < accentKernel)
                moraPitches[mIdx] = 'H';
            else if (pos === accentKernel)
                moraPitches[mIdx] = 'H*';
            else
                moraPitches[mIdx] = 'L';
        }
    }
    const syllables = [];
    let pendingGeminate = false;
    let pendingGemPitch = null;
    let pendingGemKana = '';
    for (let idx = 0; idx < rawMoras.length; idx++) {
        const rm = rawMoras[idx];
        const mPitch = moraPitches[idx];
        if (rm.type === 'Q') {
            pendingGeminate = true;
            pendingGemPitch = mPitch;
            pendingGemKana += rm.kana;
            continue;
        }
        if (rm.type === 'R') {
            const prev = syllables[syllables.length - 1];
            if (prev && prev.unitType === 'cv') {
                prev.long = true;
                prev.moraCount += 1;
                prev.moraPitches.push(mPitch);
                prev.kana += rm.kana;
                prev.romaji += prev.vowel;
                if (mPitch === 'H*')
                    prev.accentedMoraOffset = prev.moraPitches.length - 1;
            }
            continue;
        }
        if (rm.type === 'N') {
            syllables.push({
                kind: 'syllable',
                unitType: 'N',
                cons: 'N',
                vowel: '',
                geminate: false,
                long: false,
                moraCount: 1,
                moraPitches: [mPitch],
                accentedMoraOffset: mPitch === 'H*' ? 0 : -1,
                wordAccent: accentKernel,
                wordMoras: totalMoras,
                kana: rm.kana,
                romaji: 'n',
                isApInitial: false,
                isApFinal: false,
            });
            continue;
        }
        const cons = rm.cons ?? 'zero';
        const vowel = rm.vowel ?? 'a';
        const prev = syllables[syllables.length - 1];
        if (!pendingGeminate && cons === 'zero' && prev && prev.unitType === 'cv' && !prev.long) {
            const sameVowel = prev.vowel === vowel;
            const isOu = prev.vowel === 'o' && vowel === 'u';
            const isEi = prev.vowel === 'e' && vowel === 'i';
            if (sameVowel || isOu || isEi) {
                prev.long = true;
                prev.moraCount += 1;
                prev.moraPitches.push(mPitch);
                prev.kana += rm.kana;
                prev.romaji += rm.romaji;
                if (mPitch === 'H*')
                    prev.accentedMoraOffset = prev.moraPitches.length - 1;
                continue;
            }
        }
        const gemConsRom = pendingGeminate
            ? rm.romaji.startsWith('ch')
                ? 't' + rm.romaji
                : (rm.romaji[0] ?? '') + rm.romaji
            : rm.romaji;
        const pitches = pendingGeminate && pendingGemPitch ? [pendingGemPitch, mPitch] : [mPitch];
        syllables.push({
            kind: 'syllable',
            unitType: 'cv',
            cons,
            vowel,
            geminate: pendingGeminate,
            long: false,
            moraCount: pendingGeminate ? 2 : 1,
            moraPitches: pitches,
            accentedMoraOffset: pitches.indexOf('H*'),
            wordAccent: accentKernel,
            wordMoras: totalMoras,
            kana: pendingGemKana + rm.kana,
            romaji: gemConsRom,
            isApInitial: false,
            isApFinal: false,
        });
        pendingGeminate = false;
        pendingGemPitch = null;
        pendingGemKana = '';
    }
    if (pendingGeminate && syllables.length > 0) {
        const last = syllables[syllables.length - 1];
        last.glottalCut = true;
        last.kana += pendingGemKana;
    }
    for (let k = 0; k < syllables.length; k++) {
        syllables[k].isApInitial = k === 0;
        syllables[k].isApFinal = k === syllables.length - 1;
    }
    return syllables;
}
function isAsciiOnly(w) {
    return /^[a-zA-ZāīūēōâîûêôĀĪŪĒŌ'’↓＼˥*\-=]+$/.test(w);
}
const JP_DIGIT_KANA = [
    "ぜ'ろ", "い'ち", "に'", 'さん=', "よ'ん", "ご'", "ろ'く", "な'な", "は'ち", "きゅ'う",
];
function intToJapaneseKana(n) {
    if (!Number.isFinite(n) || n < 0)
        return '';
    if (n === 0)
        return "ぜ'ろ";
    if (n === 100)
        return "ひゃ'く";
    if (n === 1000)
        return "せ'ん";
    if (n < 10)
        return JP_DIGIT_KANA[n] ?? '';
    const parts = [];
    let rem = Math.trunc(n);
    if (rem >= 1000) {
        const th = Math.floor(rem / 1000);
        rem %= 1000;
        parts.push(th === 1 ? 'せん' : th === 3 ? 'さんぜん' : th === 8 ? 'はっせん' : `${(JP_DIGIT_KANA[th] ?? '').replace(/'|=/g, '')}せん`);
    }
    if (rem >= 100) {
        const h = Math.floor(rem / 100);
        rem %= 100;
        parts.push(h === 1 ? "ひゃ'く" : h === 3 ? 'さんびゃく' : h === 6 ? 'ろっぴゃく' : h === 8 ? 'はっぴゃく' : `${(JP_DIGIT_KANA[h] ?? '').replace(/'|=/g, '')}ひゃく`);
    }
    if (rem >= 10) {
        const t = Math.floor(rem / 10);
        rem %= 10;
        parts.push(t === 1 ? "じゅ'う" : `${(JP_DIGIT_KANA[t] ?? '').replace(/'|=/g, '')}じゅう`);
    }
    if (rem > 0) {
        parts.push(JP_DIGIT_KANA[rem] ?? '');
    }
    return parts.join('');
}
function normalizeJapaneseInlineTokens(src) {
    let out = src
        .replace(/(\d+)\s*[%％]/g, (_m, d) => ` ${intToJapaneseKana(Number(d))} パーセ'ント `)
        .replace(/[%％]/g, " パーセ'ント ")
        .replace(/\b\d{1,4}\b/g, (d) => ` ${intToJapaneseKana(Number(d))} `);
    // Leading topic particle は directly before Katakana/Kanji or になりました (e.g. "morning meeting はキャンセルになりました")
    out = out.replace(/(^|[\s,，、/|])は(?=[ァ-ヴー\p{Script=Han}]|になり|です|でし)/gu, '$1わ ');
    return out;
}
export function parseJapaneseSequence(input) {
    let rawStr = '';
    if (typeof input === 'string') {
        rawStr = input;
    }
    else if (input && typeof input === 'object') {
        rawStr = String(input.kana ||
            input.phonetic ||
            input.romaji ||
            input.roman ||
            input.pinyin ||
            input.text ||
            input.input ||
            '');
    }
    const parts = normalizeJapaneseInlineTokens(rawStr)
        .trim()
        .split(/([\/,，、;；|。\.?!？！\n]+|\s+)/)
        .filter((p) => p.length > 0);
    const tokens = [];
    for (const part of parts) {
        if (/^[\/,，、;；|。\.?!？！\n]+$/.test(part)) {
            const isQuestion = /[?？]/.test(part);
            const lastTok = tokens[tokens.length - 1];
            if (isQuestion && lastTok && lastTok.kind === 'syllable') {
                lastTok.isQuestionFinal = true;
            }
            if (lastTok && lastTok.kind !== 'pause') {
                const isMajor = /[。\.?!？！\n;；]/.test(part);
                const isMinorClause = /[\/,，、|]/.test(part);
                const pauseTok = {
                    kind: 'pause',
                    durationSec: isMajor ? 0.34 : isMinorClause ? 0.24 : 0.16,
                    isMajor,
                };
                tokens.push(pauseTok);
            }
            continue;
        }
        if (/^\s+$/.test(part))
            continue;
        const subWords = resolveSurfaceChunkToSubWords(part);
        for (const sw of subWords) {
            const syls = parseWordToMoras(sw);
            for (const sy of syls) {
                tokens.push(sy);
            }
        }
    }
    while (tokens.length > 0 && tokens[tokens.length - 1].kind === 'pause') {
        tokens.pop();
    }
    return tokens;
}
export function resolveMoraicNasalAllophone(nextSyl) {
    if (!nextSyl || nextSyl.kind !== 'syllable') {
        return { phoneLabel: 'ɰ̃', vowelKey: 'N_uvular', wNas: 0.76, nasZeroFemale: 1180 };
    }
    const c = nextSyl.cons;
    if (c === 'p' || c === 'pj' || c === 'b' || c === 'bj' || c === 'm' || c === 'mj') {
        return { phoneLabel: 'm', vowelKey: 'N_m', wNas: 0.92, nasZeroFemale: 790 };
    }
    if (c === 'tɕ' || c === 'dʑ' || c === 'ɲ') {
        return { phoneLabel: 'n', vowelKey: 'N_np', wNas: 0.90, nasZeroFemale: 1640 };
    }
    if (c === 't' || c === 'd' || c === 'n' || c === 'ɾ' || c === 'ɾj' || c === 'ts' || c === 'dz') {
        return { phoneLabel: 'n', vowelKey: 'N_n', wNas: 0.90, nasZeroFemale: 1520 };
    }
    if (c === 'k' || c === 'kj' || c === 'g' || c === 'gj') {
        const frontVelar = nextSyl.vowel === 'i' || c === 'kj' || c === 'gj';
        return {
            phoneLabel: 'ŋ',
            vowelKey: frontVelar ? 'N_ng_i' : 'N_ng',
            wNas: 0.90,
            nasZeroFemale: 2180,
        };
    }
    return { phoneLabel: 'ɰ̃', vowelKey: 'N_uvular', wNas: 0.76, nasZeroFemale: 1180 };
}
export function annotatePhraseProsodyAndDevoicing(tokens, devoicingEnabled) {
    const phrases = [];
    let cur = [];
    for (const t of tokens) {
        if (isJapanesePauseToken(t)) {
            if (cur.length > 0)
                phrases.push(cur);
            cur = [];
        }
        else if (isJapaneseSyllableToken(t)) {
            cur.push(t);
        }
    }
    if (cur.length > 0)
        phrases.push(cur);
    for (const phr of phrases) {
        const totalSyls = phr.length;
        const totalMorasInPhrase = phr.reduce((acc, s) => acc + s.moraCount, 0);
        // Pass 1: Phrase boundary & Fujisaki catathesis metadata
        let catathesisSteps = 0;
        let seenAccentInCurrentAp = false;
        for (let i = 0; i < totalSyls; i++) {
            const sy = phr[i];
            if (sy.isApInitial && i > 0) {
                catathesisSteps += seenAccentInCurrentAp ? 1.0 : 0.25;
            }
            if (sy.isApInitial) {
                seenAccentInCurrentAp = false;
            }
            sy.isPhraseInitial = i === 0;
            sy.isPhraseFinal = i === totalSyls - 1;
            sy.phrasePos = totalSyls > 1 ? i / (totalSyls - 1) : 0.0;
            sy.phraseMoras = totalMorasInPhrase;
            sy.downstepLevel = catathesisSteps;
            sy.devoiced = false;
            if (sy.moraPitches.includes('H*'))
                seenAccentInCurrentAp = true;
        }
        // Pass 2: Context-sensitive High-Vowel Devoicing ([i̥, ɯ̥])
        let prevDevoiced = false;
        for (let i = 0; i < totalSyls; i++) {
            const sy = phr[i];
            if (devoicingEnabled &&
                !prevDevoiced &&
                totalMorasInPhrase >= 2 &&
                sy.unitType === 'cv' &&
                !sy.long &&
                (sy.vowel === 'i' || sy.vowel === 'u') &&
                VOICELESS_OBSTRUENTS.has(sy.cons)) {
                const vowelPitch = sy.moraPitches[sy.moraPitches.length - 1];
                const isLowMora = vowelPitch === 'L';
                const nextSy = phr[i + 1];
                const prevSy = i > 0 ? phr[i - 1] : null;
                const beforeVoiceless = Boolean(nextSy &&
                    nextSy.unitType === 'cv' &&
                    !nextSy.geminate &&
                    VOICELESS_OBSTRUENTS.has(nextSy.cons));
                const isFinalSu = Boolean(sy.isPhraseFinal && sy.cons === 's' && sy.vowel === 'u' && i > 0 && !sy.isQuestionFinal);
                const isCopulaBeforeParticle = sy.cons === 's' &&
                    sy.vowel === 'u' &&
                    Boolean(prevSy && (prevSy.romaji === 'de' || prevSy.romaji === 'ma')) &&
                    Boolean(nextSy &&
                        nextSy.isPhraseFinal &&
                        (nextSy.romaji === 'ne' || nextSy.romaji === 'yo' || nextSy.romaji === 'ka'));
                if (isLowMora && (beforeVoiceless || isFinalSu || isCopulaBeforeParticle)) {
                    sy.devoiced = true;
                }
            }
            prevDevoiced = Boolean(sy.devoiced);
        }
    }
}
