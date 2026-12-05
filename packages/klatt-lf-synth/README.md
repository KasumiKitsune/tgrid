# klatt-lf-synth

**Zero-dependency physical vocal-tract speech & singing synthesizer with millisecond-accurate Ground-Truth phonetic timelines (Mandarin · Japanese · English)**  
**零依赖物理声道语音与歌唱合成器及毫秒级真值音素边界引擎（普通话 · 日语 · 英语）**

[![npm version](https://img.shields.io/npm/v/klatt-lf-synth.svg)](https://www.npmjs.com/package/klatt-lf-synth)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![ESM Only](https://img.shields.io/badge/module-ESM-brightgreen.svg)](./package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](./tsconfig.json)

[English](#english) | [中文说明](#中文说明)

## English

`klatt-lf-synth` is a standalone, pure TypeScript/ESM **physical vocal-tract speech and singing synthesizer** paired with deterministic, millisecond-accurate **Ground-Truth phonetic & musical boundary compilers** for **Mandarin Chinese (`zh`)**, **Japanese (`ja`)**, and **American English (`en`)**.

Unlike black-box neural TTS/SVS models whose internal frame alignments must be estimated post-hoc, `klatt-lf-synth` compiles every spoken utterance or musical vocal score into explicit biomechanical control knots and exact acoustic landmark timestamps (`0 .. duration` with zero gaps) before synthesizing audio through a 4x-oversampled Fant LF glottal source and normal-form complex-pole Klatt vocal tract. Every vowel beat onset (P-Center), stop closure, burst/release, voice onset time (VOT), nasal/lateral pole-zero coupling, tap, melisma tie, and inhalation breath in the output waveform aligns deterministically with its returned `groundTruth` phone and syllable/note intervals—and exports directly to **16/32-bit `.wav`**, **Praat `.TextGrid`**, and **`.tsv`** files.

### Architecture Overview (Dual-Track Prosody over Shared Physical Tract)

```text
                 ┌──────────────────────────────────────────────────┐
                 │  Shared Trilingual Lexical & Acoustic Tables     │
                 │  Mandarin · Japanese · American English (0 deps) │
                 └───────────────┬──────────────────┬───────────────┘
                                 │                  │
        Speech Track (`./frontends`)              Singing Track (`./singing`)
  ┌──────────────────────────────┴───┐      ┌───────┴──────────────────────────────┐
  │ • Mandarin PENTA & Tone Sandhi   │      │ • Scientific Pitch / MIDI / Jianpu   │
  │ • Japanese Fujisaki Accent      │      │ • P-Center Consonant Pre-Utterance   │
  │ • English Pierrehumbert Prosody  │      │ • Saitou 2nd-Order F0 & Vibrato      │
  │ • Inline Code-Switching          │      │ • High-Pitch F1–F0 Open-Jaw Tuning   │
  └──────────────────────────────┬───┘      └───────┬──────────────────────────────┘
                                 │                  │
                                 ▼                  ▼
                 ┌──────────────────────────────────────────────────┐
                 │  Unified SynthesisPlan + Gapless GroundTruth     │
                 └────────────────────────┬─────────────────────────┘
                                          ▼
                 ┌──────────────────────────────────────────────────┐
                 │  Physical Klatt-LF Vocal Tract Kernel (`./dsp`)  │
                 │  4x Fant LF Source · Cascade/Parallel Resonators │
                 └────────────────────────┬─────────────────────────┘
                                          ▼
                 ┌──────────────────────────────────────────────────┐
                 │  Float32 PCM · WAV · Praat .TextGrid · .tsv      │
                 └──────────────────────────────────────────────────┘
```

### What's New in v0.5.1 (Real-Time `< 5 ms` Human Voice-Slice Acoustic Inverse Filtering, Same-Tract `VoicePrint` Cloning & 4-Language Conversational Prosody)

- **Real-Time Pure-TypeScript Acoustic `VoicePrint` Extractor (`klatt-lf-synth/voiceprint`, `dsp/voicePrint.ts`)**:
  - Zero-dependency `< 5 ms` (`~3.1–4.6 ms` on a 5 s `24 kHz` WAV slice; `< 0.02 ms` `WeakMap` cache hit) speaker inverse-filtering engine: `4x`-decimated + parabolic-refined autocorrelation $F_0$ tracking, 24th-order Levinson–Durbin LPC glottal-flow inverse filtering, GCI negative-peak phase alignment at $u_{	ext{gci}} = 0.60$, strict $H_3\dots H_{28}$ orthogonal mucosal harmonic reconstruction (zero DC, zero $H_1/H_2$), and packed `1024`-pt Radix-2 FFT real-cepstrum liftering (`0.42–1.90 ms`) into a causal 64-tap minimum-phase cavity micro-resonance FIR (`cavityFir64` with multi-sample-rate adaptation across `16 / 24 / 44.1 / 48 kHz`).
  - Automatic speaker pitch & covariant vocal-tract adaptation (`adaptVoicePrintCompileOverrides`) when `voiceSlice` or a custom `voicePrint` is passed to `synthesize()`, `synthesizeToWav()`, `synthesizeIpa()`, or `synthesizeAsync()`, plus **6 frozen `STUDIO_VOICE_PRINTS`** (`female`, `female_warm`, `female_bright`, `male`, `male_bright`, `male_deep`) lifting `3.5–9 kHz` studio air presence by `+2.6` to `+5.5 dB` while keeping modal vowel HNR `> +25 dB` broadband.
- **Unified Single-Tract GCI Mucosal Residual & $C^\infty$ $1/f$ Physiological Micro-Flutter (`dsp/glottalLf.ts`, `dsp/mastering.ts`)**:
  - Injects piecewise GCI-phase-warped mucosal contact harmonics directly inside the `4x`-oversampled Fant LF glottal loop (**zero raw waveform splicing** — 100% of voiced and voiceless excitations traverse the same dynamic Klatt vocal tract, preserving natural coarticulation with zero concatenation seams) alongside analytic skip-safe $1/f$ laryngeal micro-flutter (`~3.8 cents` in speech, automatically tightened to `<= 1.2 cents` in singing) at **`34x–41x` real-time** synthesis speed.
- **4-Language Respiratory Subglottal Arch, Sense-Group Elasticity & Lindblom Conversational Coarticulation (`mandarin/*`, `english/*`, `japanese/*`, `ipa/*`)**:
  - Models smooth breath-group subglottal pressure arches $P_{	ext{sub}}(u)$, 4-character Mandarin Prosodic Phrase (`PP`) pre-boundary lengthening + micro-caesura, grammatical bridge/particle tucking (`把/在/和/过/的`, `across/the/to`, post-nuclear Japanese tails), dynamic inverse effort–`tiltDb` coupling, and Lindblom conversational formant/pitch target undershoot on fast weak bridges (`SylRhythmCV` lifted from `0.397` to `>= 0.48`).

### What's New in v0.5.0 (Universal Tonal IPA & X-SAMPA Direct Synthesis, 4-Way Laryngeal VOT, Checked Entering Tones & Cross-Language IPA Singing)

- **Universal Tonal IPA & X-SAMPA Direct Frontend (`klatt-lf-synth/ipa`, `klatt-lf-synth/frontends/ipa`)**:
  - Synthesizes arbitrary narrow or broad IPA (and optional X-SAMPA) strings directly into physical speech waveforms + millisecond-accurate `.TextGrid` / `.tsv` alignments with zero runtime dependencies.
  - Selective NFD normalization (preserving palatal `[ç]`), homoglyph & legacy ligature cleanup (`ʦ..ꭦ`), full Sinological & East Asian phonetic extensions (`ɿ, ʅ, ʮ, ʯ, ᴀ, ᴇ, ȶ, ȡ, ȵ, ȴ, ɯᵝ`, prenasalized `ᵐb/ⁿd/ᵑɡ`), tie-bar & affricate disambiguation, and Sonority Sequencing + Maximal Onset + right-tone-boundary automatic syllabification.
- **Full-Format Tone Grammar & Causal Second-Order qTA Pitch Dynamics (`ipa/prosody.ts`)**:
  - Unified support for Chao 1–5 tone letters (`˥ ˦ ˧ ˨ ˩` + left-stem sandhi `꜒..꜖`), Chao/Mandarin tone digits & superscripts (`55, 35, 214, 51, ⁵⁵` + Cantonese/Wu checked entering tones `sɪk5, maʔ5`), dual-mode IPA vs. Pinyin tone diacritics (`toneDiacriticMode: 'ipa' | 'pinyin'`), pitch-accent downstep/upstep (`ꜜ / ꜛ`), and stress/boundary markers (`ˈ, ˌ, |, ‖, ↗, ↘`).
  - Closed-form causal 2nd-order critically damped Quantitative Target Approximation (qTA) ensuring $C^1$ cross-syllable pitch velocity continuity, asymmetric 5-level semitone mapping, post-pause silent $F_0$ pre-staging, and pitch-covariant `Rd` / `tiltDb` / low-register `creak`.
- **36-Vowel Space, 74-Consonant 4-Way VOT, Checked Codas & 12 Orthogonal Modifiers (`ipa/acousticMap.ts`, `ipa/compiler.ts`, `dsp/index.ts`)**:
  - Complete IPA vowel quadrilateral (including front rounded `y, ʏ, ø, œ, ɶ`, central/back unrounded `ɨ, ʉ, ɘ, ɵ, ɯ, ɤ`, apical `ɿ, ʅ, ʮ, ʯ`), 4-way stop/affricate phonation (`[p]` unaspirated, `[pʰ]` aspirated, `[b]` modal voiced, `[bʱ]` Wu slack / Hindi breathy-voiced), uvular/pharyngeal consonants, `~26 Hz` alveolar/uvular/bilabial trills (`[r, ʀ, ʙ]`), Cantonese/Min/Hakka unreleased checked codas (`[-p̚, -t̚, -k̚, -ʔ]`), and 12 composable diacritic operators (`◌̃, ː, ◌̥, ◌̤, ◌̰, ʷ, ʲ, ˠ, ˤ, ˞, ◌̩, ◌̚`).
- **5-Tier Zero-Regression Auto-Routing, Code-Switching & Cross-Language IPA Singing (`frontends.ts`, `singing/ipaLyrics.ts`)**:
  - Automatically routes tonal & cross-linguistic `/IPA/` (including inline Mandarin/English + `/IPA/` code-switching) to `'ipa'` while preserving 100% compatibility with American English `/ˈʃiːp/` routing; unlocks `@lang ipa` and per-note `[IPA]` lyrics inside `sing()` so any language or dialect (Cantonese, Shanghainese, French, German, Latin) can be sung with P-Center alignment, open-jaw $F_1 \ge F_0 + 38	ext{ Hz}$ tuning, and melisma coda deferral.

### What's New in v0.4.2 (Singing-to-Speech Backport: 10-Min Long Speech, 3,793 Zero-Dep Hanzi, Post-Pause F0 Pre-Staging, 2.5x Consonant Agility & Dynamic Tilt)

- **10-Minute Long-Form Speech Default & `maxDurationSec` Forwarding (`src/index.ts`, `src/browser.ts`)**:
  - Exports `MAX_SPEECH_DURATION_SEC = 600.0` (matching `MAX_SING_DURATION_SEC = 600.0` while preserving low-level `MAX_SYNTH_DURATION_SEC = 25.0` in `./dsp`) and forwards `options.maxDurationSec` through `synthesize()`, `synthesizeToWav()`, and `synthesizeAsync()`, eliminating the `25 s` paragraph truncation and `.TextGrid` alignment desync on multi-paragraph speech.
- **Unified Zero-Dependency 3,793-Character Hanzi & 467-Phrase Polyphone Lexicon (`mandarin/builtinHanzi.ts`, `mandarin/parser.ts`, `singing/mandarinSinging.ts`)**:
  - Consolidates GB2312 Level-1 common characters and classical poetic characters into a single lazy-unpacked string table shared across speech and singing (`3,793` characters + `467` context-disambiguated polyphone & lexical-neutral-tone phrases, zero runtime dependencies; external `registerHanziResolver()` retains top priority).
- **Trilingual Post-Pause Silent $F_0$ Pre-Staging (`mandarin/compiler.ts`, `japanese/compiler.ts`, `english/compiler.ts`, `frontends.ts`)**:
  - Replaces static pre-onset pause $F_0$ anchors (`0.93–0.94 * f0Ref`) with lookahead silent glottal pre-staging (`>= 25 ms` lead before voicing) targeting the upcoming syllable's PENTA tone, Fujisaki accent-phrase (`[1]` vs `[0]`), or Pierrehumbert (`H*` vs `L*`) onset frequency, eliminating `+300` to `+480 cent` voiced-consonant onset scoops.
- **Japanese Voiced Labiodental `v` (`ヴァ` Row), 18 Loanword Digraphs & Zero-Dep Tokyo Kanji Fallback (`japanese/{parser,acousticTables,compiler}.ts`)**:
  - Models true voiced labiodental frication `[v]` for `ヴァ/ヴィ/ヴ/ヴェ/ヴォ` (`va/vi/vu/ve/vo` + `[m]` moraic nasal assimilation before `v`), completes 18 extended loanword kana digraphs, backports crisp `[dz]/[dʑ]` post-`ん` affricate bursts and `[kɯ]` (`く`) transient clarity, and embeds a ~160-word Tokyo pitch-accented Kanji fallback (`千本桜`, `東京`, `世界`, `音楽`, etc.).
- **English Natural-Space Cross-Word C+V Linking, `0.5x–2.5x` Consonant Agility & Trilingual Dynamic `tiltDb` (`english/compiler.ts`, `japanese/compiler.ts`, `mandarin/compiler.ts`)**:
  - Enables automatic intervocalic word-final `/t/` alveolar flapping (`"check it out"`) and continuous sonorant C+V voicing (`"hold on"`, `"far away"`, `"in a moment"`) across natural spaces; unlocks `[0.5, 2.5]` speaking rate across all three frontends with singing-grade power-law consonant agility (`0.35x` floor + high-speed sibilant/burst clarity boost); and drives continuous Klatt `tiltDb` across focal peaks, neutral tones, downsteps, and phrase-final trails (plus Mandarin high-$F_0$ $F_1 \ge 1.06 F_0$ tracking).

### What's New in v0.4.1 (Long-Form Streaming DSP, Auto-Expressive Dynamics, Fast Pitch Stiffness & Full Japanese Multi-Mora Singing)

- **Long-Form Streaming DSP, Silent-Span Fast-Path & 10-Minute Default Singing Ceiling (`glottalLf.ts`, `dsp/index.ts`, `singing/index.ts`)**:
  - Replaces full-song `4x` oversampled `Float64Array` glottal buffers (`~582 MB` on a 4m12s song) with a fixed `4096`-sample overlap-save block decimator (`128.5 KB`, `-99.98%` scratch RAM) plus zero-allocation in-place trajectory evaluation and silent-interlude fast-path (`~29x` real-time speed), while raising default `MAX_SING_DURATION_SEC` to `600.0 s` (`900.0 s` DSP ceiling).
- **Zero-Hand-Tuning Physiological `autoDynamics` & Post-Rest Pitch Pre-Reset (`compiler.ts`, `acoustics.ts`, `pitchModel.ts`)**:
  - Automatically derives register-coupled subglottal effort (`[0.54, 0.94]`), phrase breath-arch contours, phrase-final sigh release, and same-pitch pure-vowel soft re-articulation whenever per-note `dynamics`/`legato` are omitted (`autoDynamics: true` default; `@autodynamics on|off`), while pre-resetting post-rest $F_0$ inside silent gaps so voiced consonant re-entries never inherit stale pre-interlude pitches.
- **High-BPM Short-Note Second-Order Pitch Stiffness & Preparatory Gate (`pitchModel.ts`)**:
  - Inverse-duration adaptive spring stiffness `omega` (`45–138 rad/s`) paired with near-critical damping (`zeta = 0.89–0.91`) for `< 220 ms` non-portamento notes, plus short-note `leadSec` boundary protection (`<= 14 ms` on 16th notes) and target-duration gating on Saitou preparatory pitch counter-deflection (`prepAmpCents = 0` below `160 ms`), cutting 154 BPM 16th-note vowel-core error down to `~1–5 cents` with zero slow-ballad regression.
- **Japanese Voiced Sibilant Affricates (`dz` / `dʑ`) & Single-Note Moraic Coda Splitting (`compiler.ts`)**:
  - Dual-source voiced closure + dipole jet frication release for Japanese voiced affricates (`ざ/ず/ぜ/ぞ` alveolar `[dz]` ~`5.85 kHz` vs. `じ/じゃ/じゅ/じょ` alveolo-palatal `[dʑ]` ~`4.45 kHz`) and crisp velar release burst on `く` (`[kɯ]`).
  - Complete single-note multi-mora Japanese lyric engine: trailing moraic nasals (`ん/ン` with 4-way place assimilation `[m, n, ŋ, ɴ]`), geminates (`っ/ッ`), combined nasal+geminate codas (`'わんっ'`), heterogeneous diphthongs (`'だい'`, `'かい'`, `'アイ'`, `'せい'`), and `50:50` dual-CV mora splitting (`'エム'`, `'ここ'`, `'らく'`).
- **Relaxed High-Velocity Consonant Compression (`0.35x`) & Zero-Offset DAW/MIDI Alignment (`leadSilenceSec: 0`)**:
  - Extends `consonantVelocity` compression floor from `0.55x` to `0.35x` with automatic `< 220 ms` short-note consonant agility scaling and high-BPM pop voiceless transient clarity; adds `leadSilenceSec` / `tailSilenceSec` (`@leadsilence 0` / `@tailsilence`) across `VocalScore`, `SingOptions`, `sing()`, `singToWav()`, and `singAsync()`.

### Core Capabilities from v0.4.0 (Trilingual Physical Singing Voice Synthesis & Score Presets)

- **Physical Trilingual Singing Synthesizer (`klatt-lf-synth/singing`)**:
  - **P-Center Vowel-On-Beat Alignment**: Anchors every musical beat (`beatTime`) to the primary vowel onset while stacking initial consonants and 2–3 phoneme English clusters (`tw-, st-, sk-, str-`) into the pre-utterance lead window (`<= 42%` of the preceding interval).
  - **Saitou Second-Order Damped $F_0$ & Progressive AM-FM Vibrato**: Models natural preparatory pitch counter-deflection, gentle note-entry overshoot, expressive portamento glides, delayed raised-cosine vibrato emergence with coupled glottal amplitude modulation, and zero-phase smooth crescendo/decrescendo dynamics contours (`buildSmoothDynamicsContour`).
  - **Open-Jaw $F_1\text{–}F_0$ Resonance Tuning vs. Constricted-Consonant Low-$F_1$ Law**: Tracks female high notes ($F_1 \ge F_0 + 38\text{ Hz}$) and male tenor notes above `258 Hz` ($F_1 \ge F_0 + 34\text{ Hz}$) with coupled open-jaw $F_2$ relaxation on vowels, while preserving pure close vowels (`/i, u/`) in male chest register (`G2–A3`) and strictly locking constricted consonants (`m, n, ng, l, r, b, d, g, v, z, [ɾ], ん`) to anatomical low $F_1$ (`200–358 Hz`). Models male passaggio (`D4–G4`) registration between firm chest-mix (`Rd ~ 0.85–1.14`) and soft head/M2 phonation (`Rd ~ 1.26–1.56`).
  - **85%–92% Steady Vowel Core & Melisma Coda Deferral**: Caps Mandarin glides (`<= 52 ms`) and sustains pure non-retroflex primary vowel nuclei across 82%–92% of diphthongs (`/aɪ, eɪ, oʊ, aʊ, ɔɪ/`), rhotic nuclei (`star, are`), and Mandarin Erhua (`花儿, 鸟儿`), deferring offglides, `[ɚ]` retroflexion, and nasal/stop codas (`-n, -ng, -t, -d, -k`) to the final `50–105 ms` of the last tied note.
  - **Language-Specific Singing Phonology**: Zero-dependency cross-melisma Mandarin polyphone disambiguation (`长 - 亭 -> cháng tíng` vs. `长大 -> zhǎng dà`, 900+ poetic characters) and `toneMode: 'ornamental'` (*yī zì xíng qiāng* classical grace inflections); Japanese pitched moraic nasal `ん` with place assimilation (`れんげ -> [ŋ]`), Sokuon `っ`, and `~21 ms` alveolar tap `[ɾ]`; English `+` multi-syllable word splitting, post-`/s/` stop de-aspiration, and cross-beat liaison resyllabification (`up above`, `like a`, `diamond in`).
- **Curated Trilingual Singing Score Preset Library (`klatt-lf-synth/presets/singing`)**:
  - 11 public-domain folk, classical poetry, shōka, and ballad scores across Mandarin (5), Japanese (3), and English (3), covering all **6 vocal-tract & register profiles** (`female`, `female_warm`, `female_bright`, `male`, `male_bright`, `male_deep`) in a **zero-import `5.99 KiB` gzipped** pure-data module.
- **Browser Async Singing Helper (`klatt-lf-synth/browser`)**:
  - Adds non-blocking `singAsync` alongside `synthesizeAsync` and WebAudio playback (`playPcm`, `stop`).

### Singing Voice Synthesis Guide (`klatt-lf-synth/singing`)

#### 1. Singing Score Quick Start (`sing`, `singToWav`, `parseSingingDsl`, `compileSingingScore`)

```ts
import { writeFileSync } from 'node:fs';
import {
  sing,
  singToWav,
  parseSingingDsl,
  compileSingingScore,
} from 'klatt-lf-synth/singing';

// 1) Synthesize directly from compact Score DSL (English "+" multi-syllable & cross-beat liaison)
const { wav, textGrid, tsv, groundTruth } = singToWav(
  `
  @bpm 96 @lang en @voice female @style pop
  C4/1 Twinkle  C4/1 +  G4/1 twinkle  G4/1 +  A4/1 little  A4/1 +  G4/2 star  0/0.5 br
  G4/1 up  G4/1 above  F4/1 +  F4/1 the  E4/1 world  E4/1 so  D4/2 high
  `,
  { sampleRate: 24000, bitDepth: 16 }
);

writeFileSync('twinkle.wav', wav);
writeFileSync('twinkle.TextGrid', textGrid, 'utf8');
writeFileSync('twinkle.tsv', tsv, 'utf8');
console.log(`Rendered ${groundTruth.syllables.length} score intervals (${groundTruth.duration.toFixed(2)}s)`);

// 2) Inspect parsed VocalScore or pre-compile SynthesisPlan + GroundTruth without rendering PCM
const score = parseSingingDsl(`
  @bpm 86 @lang zh @voice female @style ballad @tonemode ornamental @key D4
  3/1 好  3/0.5 一  5/0.5 朵  6/0.5 美  1'/0.5 丽  1'/0.5 的  6/0.5 -  |  5/1 茉  5/0.5 莉  6/0.5 -  5/2 花
`);
const compiled = compileSingingScore(score);
const audio = sing(score, { sampleRate: 24000 });
console.log(compiled.meta.pitchedNoteCount, audio.pcm.length);
```

#### 2. Built-In Trilingual Singing Presets & Browser WebAudio Playback

```ts
import { getSingingPresets, getSingingPresetById } from 'klatt-lf-synth/presets/singing';
import { singAsync, playPcm } from 'klatt-lf-synth/browser';

// Browse presets by language ('zh' | 'ja' | 'en' | 'all')
const zhSongs = getSingingPresets('zh');
const songbie = getSingingPresetById('zh_songbie')!;

// Render asynchronously in the browser and play via WebAudio
const result = await singAsync(songbie.dsl, {
  voice: songbie.voice,
  toneMode: songbie.toneMode,
  sampleRate: 24000,
});
await playPcm(result.pcm, result.sampleRate);
```

#### 3. Singing Score DSL Quick Reference

##### Header Directives

| Directive | Values / Example | Description |
| :--- | :--- | :--- |
| `@bpm` | `@bpm 88` (`20..320`) | Musical tempo in beats per minute (default: `92`). |
| `@lang` | `zh` \| `ja` \| `en` \| `auto` | Lyric language or automatic script/lexicon detection (default: `auto`). |
| `@voice` | `female` \| `female_warm` \| `female_bright` \| `male` \| `male_bright` \| `male_deep` | Physiological vocal-tract & register profile across soprano/mezzo/baritone/tenor/bass ranges. |
| `@style` | `pop` \| `ballad` \| `classical` | Vocal-tract resonance, dynamics, and vibrato depth preset. |
| `@key` | `@key C4`, `@key F4`, `@key Eb3` | Tonic reference pitch (`1 = Do`) for Jianpu numbered scale degrees (`1..7`). |
| `@tonemode` | `neutral` \| `ornamental` | Mandarin tone-melody mode (`neutral` pure melody vs. `ornamental` *yī zì xíng qiāng* grace scoop). |
| `@transpose` | `@transpose -12`, `@transpose 3` | Global semitone shift applied to all pitched notes in the score. |
| `@f1tracking` | `true` \| `false` | Toggle high-pitch open-jaw $F_1\text{–}F_0$ resonance tracking (default: `true`). |

##### Note, Pitch & Lyric Tokens

| Syntax | Example | Meaning |
| :--- | :--- | :--- |
| `Pitch/Beats Lyric` | `G4/1.5 star` or `F#4/1=star` | Scientific pitch (`C3`, `Eb4`, `F#4`, `D5`) + beat duration + lyric token. |
| Jianpu `1..7` + `'` / `,` | `5,/1 红  1'/0.5 丽  #4/1 风` | Scale degree relative to `@key` (`'` octave up, `,` octave down, `b` flat, `#`/`♯` sharp). |
| `+` | `C4/1 Twinkle  C4/1 +` | Assigns the next syllable of a multi-syllable English word (`Amazing + +`). |
| `-` / `~` / `ー` | `5/1 莉  6/0.5 -` | Melisma / tie continuation sustaining the preceding vowel nucleus and deferring codas. |
| Portamento & Expression | `D4/1~ 花`, `A4/1.5^ 月`, `G4/1[dyn=0.8,sigh] 天` | `~` slower portamento glide; `^` / `[sigh]` classical breathy sigh release; `*` / `!` per-note ornament toggle; `[dyn=0.08..1.0]` dynamics. |
| Rest & Breath | `0/0.5 br`, `R/1 breath`, `0/0.5 换气` | Silence (`0`, `R`, `rest`) or natural voiceless inhalation breath (`br`, `breath`, `换气`, `^`). |
| Inline `/IPA/` | `C3/1 /ˈkweɪn/  C4/2 /blaɪnd/` | Explicit IPA syllable override for custom names, Scots/archaic words, or vocalises. |
| Barline `\|` & `//` | `C4/1 do \| D4/1 re // phrase 1` | Optional visual barline separator `\|` and `//` or `#` line comments. |

### Highlights in v0.3.1 (Unified Klatt-LF Source-Tract Continuity & Zero-Coloration Upgrade)

- **Unified `klatt-syn` / `klsyn88` Source-Tract DSP Kernel (`./dsp`)**: Pitch-synchronous parameter latching (`periodBoundary`), zero post-cascade fixed-EQ / comb-reflection coloration, unity-DC `LpFilter1(3000 Hz)` dynamic spectral tilt, sample-rate-invariant `LpNoiseSource` aerodynamic turbulence with 50% glottal-cycle modulation, Fant (1997) open-glottis `B1/B2` tracheal damping, live coarticulated parallel formant bank (`-F2..F6 + AB`) for consonants, smooth `-48 dB` oral stop-closure attenuation, and static whole-utterance active-voiced RMS normalization.
- **Trilingual Coarticulation Continuity & dB-Domain Crossfades (`./frontends`)**: Continuous tongue formant trajectories across voiceless closures and fricatives (eliminating backward splices at `tVoicingOnset`), multi-knot linear-in-dB (`10–20 ms`) `ah/af <-> av` crossfades with soft `Rd` relaxation, and uninterrupted voiced sonorant liaisons.

### Highlights in v0.3.0 (Acoustic, Prosodic, Vocal-Tract Register & Code-Switching Overhaul)

- **6 Physiological Vocal-Tract Profiles & Anti-Vocoder Coupling (`./dsp`)**:
  - Built-in physiological vocal-tract profiles (`female`, `female_warm`, `female_bright`, `male`, `male_bright`, `male_deep`) with non-uniform formant/bandwidth geometry, subglottal chest coupling, dynamic larynx-height $F_0 \leftrightarrow \text{VT}$ tracking, effort-coupled spectral tilt, and pure modal phonation (`HNR > 37 dB` broadband, zero breathy/creaky rasp).
- **Mandarin PENTA Prosody, Half-T4 Sandhi, Erhua & Crisp Affricates (`./frontends/mandarin`)**:
  - Xu Yi PENTA cross-syllable pitch carryover, `T4 + T4 -> 53 + 51` half-fall sandhi, connected-speech pure low-falling `T3` (`21`), lexical Erhua coalescence (`一点儿 -> yì diǎnr`), continuous voiced zero-initial glides (`[j, w, ɥ]`), pure `-ing -> [iŋ]` & `-ian -> [iɛn]` trajectories, unrounded retroflex `[ʐ]`, and silent-closure + transient-burst affricates (`z, c, zh, ch, j, q`).
- **Native Inline Trilingual Code-Switching (`./frontends`)**:
  - Seamless single-speaker vocal-tract synthesis across mixed Mandarin/Japanese/English utterances (e.g. `我今天用 C++ 写了一个超轻量的 TTS engine，日本語のテストも 100% pass しました！` and `Please check the schedule, 明日の morning meeting はキャンセルになりました。`) with context-aware `100%` verbalization, post-English Japanese topic particle `は -> wa`, and click-free transitions.
- **De-Buzzed Fant LF Glottal Source & De-Boxed 24 kHz Vocal Tract (`./dsp`)**:
  - Smooth mucosal zipper closure rounding on the LF return phase eliminates metallic sawtooth harmonic comb buzz (`2.5–6 kHz`), paired with gated open-phase synchronous glottal chink breathiness (`> 2.35 kHz`), soft-wall $F_1$ damping (`380–750 Hz`), dipole-shaped zero-DC consonant bursts, and a `250 ms` phrase-scale loudness leveler that preserves syllable stress contrast.
- **Natural Stress-Timed American English (`./frontends/english`)**:
  - **Segmental & Allophonic Fidelity**: Crisp dipole release puffs on phrase-final stops (`/p, t, k, b, d, g/`), cross-word `/t, d/ + /j/` palatalization (`meet you`), strict pre-consonantal unreleased stops (`[p̚, t̚, k̚]`), vowel-coarticulated glottal `/h/`, American pre-voiceless `/aɪ/` raising (`nice, light, right`), labial locus equations, and 4-way sibilant vs. interdental spectral separation (`/s, ʃ/` vs. `/θ, ð/`).
  - **Pierrehumbert Intonation & Connected Reduction**: Multi-tier punctuation pauses, low anacrusis lead-ins, $L+H^*$ arched stepping heads with sagging unstressed valleys, $L\text{-}H\%$ comma continuation lifts, $L^* H\text{-}H\%$ Yes/No question rises, phonemic vowel-lookahead weak forms (`the hour` vs. `the university`, `to`), and an expanded **1,099-word lexicon** with intervocalic alveolar flaps (`DX` `[ɾ]` in `water, better, city`) plus compound/suffix G2P.
- **Agile Tokyo Japanese Acoustics & Continuous Fujisaki Prosody (`./frontends/japanese`)**:
  - **Segmental Clarity**: True `~21 ms` apico-alveolar tap `[ɾ]` (`ら行`, eliminating `[d]` stop plosion), bright alveolo-palatal `[ɕ, tɕ, dʑ]` & alveolar `[ts]` dipole sibilants, unrounded compressed `[ɯᵝ]`, and seamless high-vowel devoicing (`[i̥, ɯ̥]`) with natural breathy `-desu / -masu` tails.
  - **Bunsetsu Prosody**: Second-order critically damped **Fujisaki continuous $F_0$ contours**, enclitic particle attachment (`が/は/を/に/へ/で/と/も/の` with automatic `は -> wa`, `へ -> e`, preserving `桜が L H H H` vs. `橋が L H* L` vs. `箸が H* L L`), and calibrated Sokuon `っ` closure & `13.5 ms` unaspirated VOT.

### Installation

```bash
npm install klatt-lf-synth

# Optional: install pinyin-pro only if you need full CJK Hanzi polyphone disambiguation via `klatt-lf-synth/hanzi`
npm install pinyin-pro
```

### Subpath Exports & Self-Contained Bundle Sizes (v0.5.1)

Measured by bundling each entry's complete internal ESM closure via Rollup (`pinyin-pro` kept external), minifying with `esbuild`, and compressing with `gzip -9`:

| Subpath | Raw Bundle | Minified | Gzip (`-9`) | Description |
| :--- | ---: | ---: | ---: | :--- |
| `klatt-lf-synth` | 1684.07 KiB | 683.66 KiB | **228.68 KiB** | Universal main entry (`synthesize`, `synthesizeIpa`, `sing`, `./dsp`, `./voiceprint`, `./frontends`, `./singing`, `./export`) |
| `klatt-lf-synth/dsp` | 192.70 KiB | 74.79 KiB | **31.29 KiB** | 4x-oversampled GCI-hybrid Fant LF glottal source + 64-tap cavity FIR + normal-form Klatt DSP kernel |
| `klatt-lf-synth/voiceprint` | 64.99 KiB | 29.75 KiB | **12.67 KiB** | Real-time (`< 5 ms`) inverse-filtering `extractVoicePrint()` + 6 frozen `STUDIO_VOICE_PRINTS` |
| `klatt-lf-synth/ipa` | 460.33 KiB | 178.79 KiB | **63.10 KiB** | Standalone Universal Tonal IPA & X-SAMPA speech synthesizer (`synthesizeIpa`, `synthesizeIpaToWav`) |
| `klatt-lf-synth/singing` | 1040.34 KiB | 470.86 KiB | **155.93 KiB** | Multilingual & IPA physical singing synthesizer (P-Center, Saitou F0, vibrato, F1–F0 tracking, DSL) |
| `klatt-lf-synth/export` | 14.86 KiB | 6.18 KiB | **2.43 KiB** | 16/32-bit RIFF `.wav`, Praat `.TextGrid`, and `.tsv` ground-truth alignment exporters |
| `klatt-lf-synth/frontends` | 1097.28 KiB | 482.41 KiB | **158.08 KiB** | Complete Mandarin, Japanese, English & Universal Tonal IPA speech trajectory compilers |
| `klatt-lf-synth/frontends/mandarin` | 280.55 KiB | 142.78 KiB | **52.41 KiB** | Mandarin PENTA + subglottal arch, 3,793-char zero-dep Hanzi, sandhi, Erhua & trajectory compiler |
| `klatt-lf-synth/frontends/japanese` | 260.25 KiB | 123.72 KiB | **38.43 KiB** | Japanese mora acoustics, devoicing, 160-word Kanji fallback & Fujisaki pitch-accent compiler |
| `klatt-lf-synth/frontends/english` | 324.59 KiB | 134.32 KiB | **47.44 KiB** | American English allophones, C+V linking, Pierrehumbert breath-arch & 1,110+ word lexicon compiler |
| `klatt-lf-synth/frontends/ipa` | 280.38 KiB | 114.64 KiB | **37.38 KiB** | Universal Tonal IPA & X-SAMPA tokenizer, 36-vowel/74-consonant map & causal qTA compiler only |
| `klatt-lf-synth/presets` | 262.09 KiB | 181.73 KiB | **62.70 KiB** | Opt-in acoustic contrast examples (zh/ja/en/ipa) & 11 public-domain singing scores |
| `klatt-lf-synth/presets/mandarin` | 3.27 KiB | 3.47 KiB | **1.22 KiB** | Mandarin minimal-pair acoustic contrast examples only (zero imports) |
| `klatt-lf-synth/presets/japanese` | 8.08 KiB | 7.60 KiB | **2.14 KiB** | Japanese minimal-pair acoustic contrast examples only (zero imports) |
| `klatt-lf-synth/presets/english` | 4.72 KiB | 5.35 KiB | **1.77 KiB** | English minimal-pair acoustic contrast examples only (zero imports) |
| `klatt-lf-synth/presets/ipa` | 7.17 KiB | 7.53 KiB | **2.29 KiB** | Universal Tonal IPA & dialectal (Cantonese, Wu, French, Spanish, 4-way VOT) presets (zero imports) |
| `klatt-lf-synth/presets/singing` | 17.56 KiB | 17.11 KiB | **5.99 KiB** | Zero-import public-domain singing score presets (11 songs across 6 vocal-tract profiles) |
| `klatt-lf-synth/hanzi` | 117.36 KiB | 81.85 KiB | **29.66 KiB** | CJK Hanzi polyphone disambiguation bridge (`pinyin-pro` kept external) |
| `klatt-lf-synth/browser` | 1663.87 KiB | 673.66 KiB | **225.35 KiB** | WebAudio audition player + async speech/IPA/singing synthesis scheduler with live `voiceSlice` cloning |

### Speech Synthesis Quick Start

#### 1. Two-Line Speech Synthesis + Praat `.TextGrid` & Lossless `.wav` Export

```ts
import { writeFileSync } from 'node:fs';
import { synthesizeToWav } from 'klatt-lf-synth';

// Auto-detects language ('zh' | 'ja' | 'en') or accepts explicit `lang`
const { wav, textGrid, tsv, groundTruth } = synthesizeToWav(
  'Hello world, nice to meet you. Where are you going? Are you ready?',
  {
    voice: 'female',
    sampleRate: 24000,
    bitDepth: 32, // 16 (PCM Int16) or 32 (lossless IEEE Float32)
    textGridOptions: { includeEventsTier: true },
  }
);

writeFileSync('utterance.wav', wav);
writeFileSync('utterance.TextGrid', textGrid, 'utf8');
writeFileSync('utterance.tsv', tsv, 'utf8');
console.log(`Exported ${groundTruth.phones.length} gapless phone intervals.`);
```

#### 2. Pluggable External Dictionaries (CMUdict & Japanese Pitch Accent)

```ts
import { synthesize } from 'klatt-lf-synth';
import { registerEnglishG2P } from 'klatt-lf-synth/frontends/english';
import { registerJapaneseLexicon } from 'klatt-lf-synth/frontends/japanese';

registerEnglishG2P((word) => (word === 'klatt' ? 'K L AE1 T' : null));
registerJapaneseLexicon((surface) =>
  surface.startsWith('音声学') ? { kana: 'おんせいがく', accent: 3, length: 3 } : null
);

const enAudio = synthesize('Klatt formant synthesis', { lang: 'en' });
const jaAudio = synthesize('音声学の研究', { lang: 'ja', devoicing: true });
```

## 中文说明

`klatt-lf-synth` 是一个**零运行时依赖**、**100% 纯 TypeScript 模块化构建**的**物理声道语音与歌唱合成器**及**毫秒级真值音素/音符边界（Ground-Truth Alignment）引擎**，原生支持**普通话（`zh`）**、**日语（`ja`）**与**美式英语（`en`）**。

本库采用**“共享底层词法与物理声道，中层说话/歌唱双轨分叉”**架构：`./frontends` 说话韵律管线与 `./singing` 歌唱乐谱管线完全解耦互不干扰，共同输出无间隙 `SynthesisPlan` 控制结与毫秒级 `groundTruth` 真值标注，并交由统一的 4x 过采样 Fant LF 声门源与正规形 Klatt 级联/并联物理声道（`./dsp`）渲染成高保真波形，一键导出 **16/32-bit `.wav`**、**Praat `.TextGrid`** 与 **`.tsv`**。

### v0.5.1 更新亮点（实时 `< 5 ms` 人声切片物理声学反演、统一声道 `VoicePrint` 音色克隆与四语呼吸韵律去伪人感）

- **纯 TypeScript 零依赖实时 `< 5 ms` 人声切片声学反演器（`klatt-lf-synth/voiceprint`、`dsp/voicePrint.ts`）**：内置 24 阶 Levinson–Durbin 线性预测逆滤波、GCI 声门闭合负峰对齐（$u_{	ext{gci}} = 0.60$）、严格正交 $H_3\dots H_{28}$ 声带黏膜接触残差重构（零直流、零 $H_1/H_2$ 污染）以及双帧打包 `1024` 点倒谱同态最小相位反演，可在 **`3–5 ms`** 内从任意 3–5 秒真人干声切片提取声源与腔体声学指纹 `VoicePrint`（二次 `WeakMap` 缓存命中 `< 0.02 ms`）；传入 `voiceSlice` 时自动匹配说话人声部、中位基频与协变声道长度，并内置 **6 组录音棚级 `STUDIO_VOICE_PRINTS`**，将 `3.5–9 kHz` 空气泛音提升 `+2.6 ~ +5.5 dB`（彻底消除传统参数合成的“闷罐感”，同时保持元音宽带 `HNR > +25 dB`）。
- **100% 统一物理声道 GCI 动态相位锁定残差与 $C^\infty$ $1/f$ 生理微颤（`dsp/glottalLf.ts`、`dsp/mastering.ts`）**：拒绝早期拼接合成生硬粘贴辅音/元音波形片段的做法——全句清浊激励 100% 穿过同一个连续运动的 Klatt 动态声道（零拼接断层、零双声源撕裂），在 `4x` 过采样声门环路内按瞬时开商分段扭曲注入黏膜闭合谐波，叠加解析无漂移 $1/f$ 喉部生理微颤（说话约 `3.8 cents`，歌唱自动收紧至 `<= 1.2 cents`），24 kHz 合成吞吐率达 **`34x–41x` 实时**。
- **中/英/日/通用 IPA 四语声门下压呼吸弧线、四字意群弹性节奏与 Lindblom 协同弱化（`mandarin/*`、`english/*`、`japanese/*`、`ipa/*`）**：建立跨语种换气群声门下压呼吸弧线 $P_{	ext{sub}}(u)$、普通话四字韵律短语（`PP`）界前延展与微气口、语法桥接虚词/助词自然内收（`把/在/和/过/的`、`across/the/to`、日语调核后尾拍）、发力强度与 `tiltDb` 频谱倾角实时反向耦合，以及快速非焦点桥接音节的 Lindblom 共振峰/音高目标欠冲，消除“等时机关枪/字正腔圆播音机器感”（普通话长句节奏变异系数 `SylRhythmCV` 由 `0.397` 提升至 `>= 0.48`）。

### v0.5.0 更新亮点（通用带声调 IPA 与 X-SAMPA 直驱合成、四路喉部 VOT、方言入声唯闭韵尾与跨语种 IPA 歌词入乐）

- **通用带声调 IPA 与 X-SAMPA 独立前端（`klatt-lf-synth/ipa`、`klatt-lf-synth/frontends/ipa`）**：零运行时依赖直接将任意严式/宽式国际音标或 X-SAMPA 编译为高保真物理语音波形与毫秒级 `.TextGrid` / `.tsv` 真值标注；内置保护性选择性 NFD（保护硬腭擦音 `ç`）、同形异码与历史塞擦连字纠偏、完整汉学及东亚扩展音标（舌尖元音 `ɿ/ʅ/ʮ/ʯ`、`ᴀ/ᴇ`、龈腭 `ȶ/ȡ/ȵ/ȴ`、鼻冠塞音 `ᵐb/ⁿd/ᵑɡ`、日语 `ɯᵝ`），并结合响度阶梯（SSP）、最大声母原则（MOP）与声调右边界自动完成连写分音节。
- **全格式五度声调消歧与因果二阶 qTA 连续基频动力学（`ipa/prosody.ts`）**：统一支持赵元任五度竖标（`˥ ˦ ˧ ˨ ˩` 及左干连读变调符 `꜒..꜖`）、五度数字/上标（含粤语/吴语塞音尾单数字促声入调 `sɪk5, maʔ5`）、国际音标官方声调变音符与拼音变音符双模式（`toneDiacriticMode: 'ipa' | 'pinyin'`）、高低音调降阶/升阶（`ꜜ / ꜛ`）及语调群界（`|, ‖, ↗, ↘`）；基于闭式因果二阶临界阻尼目标逼近（qTA）实现跨音节 $C^1$ 速度连续、停顿后静音基频预置以及音高协变的 `Rd` / `tiltDb` / 底端微嘎裂 `creak`。
- **36 元音空间、74 辅音四路 VOT、入声促尾与 12 类正交变音符算子（`ipa/acousticMap.ts`、`ipa/compiler.ts`、`dsp/index.ts`）**：补齐全部国际音标前圆唇/央后展唇及舌尖元音，建立塞音/塞擦音四路喉部状态机（清不送气 `[p]`、清送气 `[pʰ]`、纯浊 `[b]`、吴语弛声/印地语浊送气 `[bʱ]`），覆盖双唇/硬腭/小舌/咽腔辅音与 `~26 Hz` 多周期拍击颤音（`[r, ʀ, ʙ]`）、粤闽客入声唯闭韵尾（`[-p̚, -t̚, -k̚]` 零爆破与喉塞 `[-ʔ]` 紧喉急收）及 12 类正交组合修饰算子，并在 DSP 内核完成高开商气声门控与节点 `tiltDb` 物理接线。
- **五级零回归自动路由、行内混排与跨语种 IPA 歌词入乐（`frontends.ts`、`singing/ipaLyrics.ts`）**：在保持美式英语无调音标 `/ˈʃiːp/` 原路由 100% 零回归的前提下，自动识别带调/跨语种 IPA 及中英+`/IPA/` 行内混排；歌唱引擎同步支持 `@lang ipa` 与单音符 `[IPA]` 歌词（自动剥离词调服从旋律，保留拍前声母簇、高音开颌追踪与连音线入声/鼻韵尾推迟），解锁粤语歌、沪语歌、法德意拉丁等多语种物理演唱。

### v0.4.2 更新亮点（歌唱成果全面反哺语音：10 分钟长文朗读、3,793 字零依赖词库、停顿基频预置、2.5x 敏捷倍速与三语动态频谱倾斜）

- **10 分钟长语音默认上限与 `maxDurationSec` 全链路透传（`src/index.ts`、`src/browser.ts`）**：新增导出 `MAX_SPEECH_DURATION_SEC = 600.0`（底层 `./dsp` 仍保持 `MAX_SYNTH_DURATION_SEC = 25.0` 安全契约），补齐 `synthesize()`、`synthesizeToWav()` 与 `synthesizeAsync()` 的 `maxDurationSec` 透传，彻底解决长段落语音在 `25 s` 处被截断及 `.TextGrid` 对齐错位问题。
- **语音与歌唱共享零依赖 `3,793` 字标准/古诗词汉字表与 `467` 条多音字词库（`mandarin/builtinHanzi.ts`）**：按带调音节压缩打包 GB2312 一级常用字与古诗词高频字（惰性解包，零外部运行时依赖，外部 `registerHanziResolver()` 仍具最高优先级），统一覆盖陈述轻声词、引证调与跨连音线多音字消歧，纯汉字直输不再漏字。
- **中/日/英及多语种混排停顿后静音期基频预置（三语 `compiler.ts` + `frontends.ts`）**：移除停顿末尾固定 `0.93–0.94 * f0Ref` 锚点，改为向后前瞻下一短语首音节的真实目标起调（普通话四声、日语头高/平板 Fujisaki 起音、英语 Pierrehumbert `H*`/`L*` 起调），在静音期后半程提前 `>= 25 ms` 无声对齐，消除停顿后鼻音/流音起振 `+300~+480 cents` 的上滑漂移。
- **日语物理唇齿浊擦音 `v`（`ヴァ` 行）、18 组外来语合拗音与东京音调汉字兜底（`japanese/*`）**：新增 `fricative_voiced` 唇齿浊擦音规格（修复 `ヴァイオリン` 退化为双唇塞音 `b` 的问题，并支持 `ん+v` 双唇鼻音同化），补齐 18 组外来语假名合拗音，同步歌唱端拨音后 `dz/dʑ` 浊塞擦与 `く` 除阻清晰度，并内置约 160 个带标准东京音调核的高频日语汉字词零依赖兜底。
- **英语自然空格跨词连读闪音、三语 `0.5x–2.5x` 辅音幂律敏捷倍速与全轨迹动态 `tiltDb` 耦合**：英语自然空格词界自动激活元音间词尾单 `/t/` 齿龈闪音（`"check it out"`）与响音持续浊化连读（`"hold on"`、`"far away"`、`"in a moment"`）；三语 `speed` 统一扩展至 `[0.5, 2.5]` 并引入歌唱级辅音非线性压缩（`0.35x` 下限 + 高倍速清阻塞音高频补偿）；中、日、英全轨迹驱动 Klatt 动态 `tiltDb`（重音/调核提亮、轻声/降阶/句尾柔和叹息阻尼），并为普通话高基频（`> 260 Hz`）增加 $F_1 \ge 1.06 F_0$ 防闷追踪。

### v0.4.1 更新亮点（长曲流式低内存 DSP、零调参自动乐句动态、快歌音高刚度与日语多拍全覆盖）

- **长曲流式分块过采样 DSP、静音快速路与 10 分钟默认歌唱上限（`glottalLf.ts`、`dsp/index.ts`、`singing/index.ts`）**：将整曲 `4x` 过采样声门缓冲重构为固定 `4096` 采样块流式抽取（过采样额外缓冲从 `581.7 MB` 降至 `128.5 KB`，降幅 `99.98%`），配合原地参数轨迹复用与长前奏/间奏纯静音快速路（4 分 12 秒全曲实时率达 `~29x`），并将 `MAX_SING_DURATION_SEC` 默认提升至 `600.0 s`（底层上限 `900.0 s`）。
- **零手工调参生理音区 + 乐句呼吸拱形 `autoDynamics` 与休止后 F0 预重置（`compiler.ts`、`acoustics.ts`、`pitchModel.ts`）**：未显式指定逐音符 `dynamics` 时自动推演音区声门压推进、乐句呼吸拱形、句尾叹息落尾及同音高纯元音跨词软重起音（可通过 `autoDynamics: false` 或 `@autodynamics off` 关闭）；修复长间奏/换气后浊辅音起唱残留旧音高滑移问题。
- **短音符二阶自适应音高刚度与预备弯音门限（`pitchModel.ts`）**：针对 `< 220 ms` 非滑音短音符按时长倒数平滑拉升二阶弹簧刚度 `omega`（`45–138 rad/s`）与近临界阻尼（`zeta = 0.89–0.91`），收紧短音符尾部 `leadSec` 提前抢占上限（16 分音符 `<= 14 ms`），并为 Saitou 反向预备弯音增加目标音符时长门限（`< 160 ms` 清零），消除 154 BPM 等高速切分旋律的短音欠冲与跑调，中慢速抒情曲目 100% 零回归。
- **日语浊塞擦音（`dz` / `dʑ`）摩擦源修复与单音符特殊拍自动切分（`compiler.ts`）**：补齐 `ざ/ず/ぜ/ぞ`（齿龈 `[dz]`）与 `じ/じゃ/じゅ/じょ`（龈腭 `[dʑ]`）的短浊闭塞 + 偶极喷流高频摩擦双声源合成，增强后元音前清软腭塞音 `く`（`[kɯ]`）除阻瞬态；完整覆盖单音符尾部拨音 `ん/ン`（四路逆向同化）、促音 `っ/ッ`、拨音+促音复合韵尾（`'わんっ'`）、双拍连元音滑移（`'だい'`、`'かい'`、`'アイ'`、`'せい'`）及双 CV 拍自动对半切分（`'エム'`、`'ここ'`、`'らく'`），实现真实日语长曲歌谱零丢字。
- **高速辅音压缩下限放宽（`0.35x`）与 `leadSilenceSec: 0` 零前置静音对齐**：将 `consonantVelocity` 压缩下限从 `0.55x` 放宽至 `0.35x` 并内置 `< 220 ms` 短音符辅音自适应敏捷缩放与高速流行曲风清辅音瞬态清晰度增益；在 `VocalScore`、`SingOptions` 及紧凑乐谱指令（`@leadsilence 0` / `@tailsilence`）中支持零前置静音采样级节拍对齐，同步透传 `sing()`、`singToWav()` 与 `singAsync()`。

### v0.4.0 核心架构能力（三语物理歌唱合成引擎与内置曲谱预设库）

- **三语物理歌唱合成子模块（`klatt-lf-synth/singing`）**：
  - **P-Center 元音踩拍与复辅音簇拍前堆叠**：音符拍点 `beatTime` 严格锚定主元音起振点；词首单辅音及英语 2–3 音素复辅音簇（`tw-, st-, sk-, str-`）自动排布在拍前预发声窗口（借时上限不超过前音符的 `42%`）。
  - **Saitou 二阶阻尼 $F_0$ 动力学与渐进 AM-FM 耦合颤音**：内置音符切换预备反跳（Preparation）、入拍微过冲（Overshoot）、圆滑揉弦滑音（Portamento）、长音延迟余弦淡入的声门幅度-基频耦合颤音，以及零相位双向平滑渐强渐弱包络（`buildSmoothDynamicsContour`）。
  - **高音开颌 $F_1\text{–}F_0$ 追踪 vs 闭口辅音低 $F_1$ 分离定律与男声换声区校准**：女高音（$F_1 \ge F_0 + 38\text{ Hz}$）及男高音 `> 258 Hz`（$F_1 \ge F_0 + 34\text{ Hz}$）开口元音自动执行平滑开颌共鸣抬升与极端 $F_2$ 内收，同时在男声低胸声区（`G2–A3`）完整保护闭元音 `/i, u/` 纯度；所有成阻/闭口辅音（`m, n, ng, l, r, b, d, g, v, z, [ɾ], ん`）严格关闭 `f1Tracking`，维持 `200–358 Hz` 解剖学低 $F_1$；男声 `D4–G4` 换声区支持强唱紧实胸混（`Rd ~ 0.85–1.14`）与弱唱柔和头声/假声（`Rd ~ 1.26–1.56`）平滑过渡。
  - **亚音节 85%–92% 稳态元音核与连音归韵延迟**：中文介音压缩至 `<= 52 ms`，中英双元音（`ai/ao`、`/aɪ, eɪ, oʊ, aʊ, ɔɪ/`）、英语卷舌核（`star/are`）及中文儿化韵（`花儿/鸟儿`）前 82%–92%（以及 `-` 拖腔中间音符 100%）锁定纯非卷舌主元音，仅在最末音符收尾 `50–105 ms` 执行归韵、卷舌 `[ɚ]` 或鼻/塞韵尾收束。
  - **三语专属歌唱音系规则**：中文支持零外部依赖跨连音多音字整句消歧（如 `长 - 亭 -> cháng tíng` vs `长大 -> zhǎng dà`，内置 900+ 古风/民歌字词表）、歌唱儿化拆分与 `toneMode: 'ornamental'` 古风**依字行腔**润腔；日语支持带音高拨音 `ん` 逆向发音部位同化（`れんげ -> [ŋ]`）、促音 `っ` 拍点闭塞、长音 `ー` 与 `~21 ms` 舌尖闪音 `[ɾ]`；英语支持 `+` 多音节自动分音节续接、`/s/+清塞音` 去送气、跨拍连读重音节化（`up above`, `like a`, `diamond in`）及内联 `/IPA/` 音节。
- **零导入三语公有领域歌唱曲谱预设库（`klatt-lf-synth/presets/singing`）**：
  - 精选 11 首公有领域民歌、宋词雅乐、日本唱歌与英语传统民谣（中文 5 首：《茉莉花》《水调歌头·明月几时有》《送别》《沧海一声笑》《花儿漫山开》；日语 3 首：《さくらさくら》《故郷》《春の小川》；英语 3 首：*Twinkle, Twinkle, Little Star*、*Amazing Grace*、*Auld Lang Syne*），完整覆盖全部 **6 组声道参数预设**，纯数据零运行时导入，Gzip 体积仅 **`5.99 KiB`**。
- **浏览器端异步歌唱合成（`klatt-lf-synth/browser`）**：
  - 新增 `singAsync` 非阻塞异步歌唱合成接口，与 `playPcm` / `stop` WebAudio 播放器无缝配合。

### 三语物理歌唱合成指南（`klatt-lf-synth/singing`）

#### 1. 快速上手示例（乐谱 DSL 合成、内置预设与浏览器播放）

```ts
import { writeFileSync } from 'node:fs';
import { sing, singToWav, compileSingingScore, parseSingingDsl } from 'klatt-lf-synth/singing';
import { getSingingPresets, getSingingPresetById } from 'klatt-lf-synth/presets/singing';
import { singAsync, playPcm } from 'klatt-lf-synth/browser';

// 1) 使用简谱 @key 模式与儿化韵/多音字直接合成 WAV + Praat TextGrid + TSV
const { wav, textGrid, tsv } = singToWav(
  `
  @bpm 108 @lang zh @voice female_bright @style pop @tonemode ornamental @key F4
  5,/1 红  1/1.5 花儿  2/0.5 -  3/1 开  |  2/1 满  1/2.5 山  0/0.5 换气
  5/1 鸟儿  6/1 唱  5/1 着  3/1 -  |  2/3.5 歌
  `,
  { sampleRate: 24000 }
);
writeFileSync('huaer.wav', wav);
writeFileSync('huaer.TextGrid', textGrid, 'utf8');
writeFileSync('huaer.tsv', tsv, 'utf8');

// 2) 读取内置三语歌唱曲谱预设并编译/合成
const allPresets = getSingingPresets(); // 11 首三语曲目（或传 'zh' | 'ja' | 'en'）
const shuidiao = getSingingPresetById('zh_shuidiao_guofeng')!;
const parsed = parseSingingDsl(shuidiao.dsl);
const compiled = compileSingingScore(parsed);
const rendered = sing(shuidiao.dsl, { sampleRate: 24000, toneMode: shuidiao.toneMode });
console.log(allPresets.length, compiled.meta.voice, rendered.duration);

// 3) 浏览器环境异步渲染并通过 WebAudio 播放
const webAudioRes = await singAsync(shuidiao.dsl, { toneMode: shuidiao.toneMode });
await playPcm(webAudioRes.pcm, webAudioRes.sampleRate);
```

#### 2. Singing Score DSL 完整语法速查表

##### 头部指令（Header Directives）

| 指令 | 取值与示例 | 说明 |
| :--- | :--- | :--- |
| `@bpm` | `@bpm 86`（`20..320`） | 乐曲速度（每分钟拍数，默认 `92`）。 |
| `@lang` | `zh` \| `ja` \| `en` \| `auto` | 歌词语言，默认 `auto` 自动根据文字脚本与词典识别。 |
| `@voice` | `female` \| `female_warm` \| `female_bright` \| `male` \| `male_bright` \| `male_deep` | 选择 6 组声道与声部参数预设（覆盖女高/女中/男高/男中/男低音域）。 |
| `@style` | `pop` \| `ballad` \| `classical` | 演唱声学风格预设（控制声道开阔度、动态范围与颤音深度）。 |
| `@key` | `@key D4`, `@key F4`, `@key Eb3` | 简谱调号基准音（指定简谱 `1` 对应的科学音名高度，默认 `C4`）。 |
| `@tonemode` | `neutral` \| `ornamental` | 中文声调与旋律融合模式：`neutral` 为纯旋律音高，`ornamental` 启用古风/民歌**依字行腔**字头润腔。 |
| `@transpose` | `@transpose -12`, `@transpose 2` | 全局半音移调偏移量（如 `-12` 整体降低八度）。 |
| `@f1tracking` | `true` \| `false` | 开关高音区开口元音 $F_1\text{–}F_0$ 共鸣追踪（默认 `true`）。 |

##### 音符、音高与歌词记法（Note & Lyric Syntax）

| 语法形式 | 示例 | 声学与音乐含义 |
| :--- | :--- | :--- |
| `Pitch/Beats Lyric` | `A4/1 さ  F#4/2 ら` 或 `G4/2=star` | 科学音名（`G2`、`Eb4`、`F#4`、`C5`）或 MIDI 数字 + 拍数 + 歌词单元。 |
| 简谱 `1..7` 高低八度 | `5,/1 红  1'/0.5 丽  #4/1 风` | 相对 `@key` 的简谱音级：`'` 升八度，`,` 降八度，`b` 降半音，`#`/`♯` 升半音。 |
| `+` 多音节续接 | `G3/1 Amazing  C4/2 +  E4/0.5 +` | 英语多音节词自动分音节续接符，将词典音节依次分配给后续音符。 |
| `-` / `~` / `ー` 连音 | `5/1 长  3/0.5 -  5/0.5 亭` | 一字多音拖腔/延音线，持续前接主元音核并将韵尾/复元音收尾自动推迟至连音链末尾。 |
| 表现力与润腔修饰 | `D4/1~ 花`、`A4/1.5^ 月`、`G4/1[dyn=0.8,sigh] 天` | `~` 慢速圆滑滑音；`^` / `[sigh]` 古风句尾气声叹息收韵；`*` / `!` 单音符润腔开关；`[dyn=0.08..1.0]` 音符力度。 |
| 休止与换气 | `0/0.5 换气`、`R/1 br`、`0/0.5 breath` | `0` / `R` / `rest` 表示休止；歌词标记 `换气` / `吸气` / `br` / `breath` / `^` 合成自然清吸气声。 |
| 内联 `/IPA/` | `C3/1 /ˈkweɪn/  C4/2 /blaɪnd/` | 显式指定单音节国际音标，适用于古英语/苏格兰民谣词汇、专有名词或练声曲。 |
| 小节线 `\|` 与注释 | `1/1 う \| 2/1 お // 第一乐句` | `\|` 为可选视觉小节分隔符（不影响时值），`//` 或 `#` 为行尾注释。 |

### v0.3.1 统一 Klatt-LF 物理声道连续性与零染色内核升级

- **统一单一声道级联+并联架构与零后置染色（`./dsp`）**：引入基音周期同步参数锁存（`periodBoundary`）、`klsyn88` 下行共振峰能量守恒缩放、零后置固定多段均衡/零梳状早反射/零 `12.7 ms` 辅音回声、`LpFilter1(3000 Hz)` 恒定直流动态频谱倾斜、`LpNoiseSource` 气动湍流源与 50% 声门开闭调制、Fant (1997) 开声门 `B1/B2` 气管阻尼耦合、实时锁定说话人 `F2..F6` 的并联辅音共振峰组，以及全句静态有声段有效值归一（彻底消除 `250 ms` 滑窗呼吸抽吸效应）。
- **三语连续舌位轨迹与分贝域平滑交叠（`./frontends`）**：打通清闭塞/送气/擦音内部的连续舌位运动，消除 `tVoicingOnset` 处的反向跳变，采用 `10–20 ms` 分贝域线性起振/收尾与起振软 `Rd` 弛豫曲线，保持全浊响音跨词连读不断流。

### v0.3.0 声学与韵律自然度全面升级

1. **底层物理声门源去蜂鸣与 24 kHz 声道去闷罐（`./dsp`）**：
   - 在 Fant LF 返回相引入黏膜拉链平滑闭合核消除高频金属锯齿电音感，加入开相门控高频微气息耦合（`> 2.35 kHz`），削减 `350–750 Hz` 箱体浑浊度并移除 `1 kHz` 纸筒共鸣隆起，塞音除阻采用零直流偶极气压释放波，母带平整器拓宽至 `250 ms` 短语窗口以完整保留轻重音能量起伏。
2. **美式英语音段协同发音与重音计时语调重构（`./frontends/english`）**：
   - **音段精度**：补齐句末塞音 `/p, t, k, b, d, g/` 偶极微释气（消除吞尾音，同时严格保留辅音前失爆 `[p̚, t̚, k̚]`）、跨词 `/t, d/ + /j/` 腭化过渡（`meet you`）、`/h/` 全声道元音预置协同发音、清音前 `/aɪ/` 美式抬高（`nice, light, right`）、双唇轨迹方程及 `/s, ʃ/` 与 `/θ, ð/` 频谱重心解耦。
   - **韵律与词典**：细化多级标点停顿，重构 Pierrehumbert 五类语调曲线（句首弱起、$L+H^*$ 主重音拱起与重音间凹谷、逗号 $L\text{-}H\%$ 微扬延续调、一般疑问句 $L^* H\text{-}H\%$ 上扬），支持真实首音素前瞻功能词弱读（自动区分 `the hour` 与 `the university`），内置词典扩充至 **1,099 词**（含 `water, better, city` 等美式 `DX` 闪音及复合词/后缀 G2P）。
3. **东京标准日语弹音、无声化与连续 Fujisaki 音调曲线（`./frontends/japanese`）**：
   - 修正 `ら行` 为约 `21 ms` 敏捷舌尖齿龈弹音 `[ɾ]`（彻底消除 `sakuda` 塞音爆破感），提亮龈腭音 `[ɕ, tɕ, dʑ]` 与 `[ts]` 偶极擦音谱重心，消除高元音无声化 `[i̥, ɯ̥]` 断层并实现句末 `です / ます` 柔和气声渐弱收尾；实现二阶临界阻尼 **Fujisaki 连续基频模型**与文节助词韵律依附（`が/は/を/に/へ/で/と/も/の` 自动继承前接词音调核并转写助词 `は -> wa`、`へ -> e`）。

### 子路径导出与自包含打包体积（v0.5.1 Self-Contained Closures）

以下为使用 Rollup 打包全部 19 个 JS 子路径完整内部闭包（`pinyin-pro` 保持 external）后，经 `esbuild` minify 与 `gzip -9` 实测的精确体积：

| 导入入口 | Raw 闭包 | Minified | Gzip (`-9`) | 说明 |
| :--- | ---: | ---: | ---: | :--- |
| `klatt-lf-synth` | 1684.07 KiB | 683.66 KiB | **228.68 KiB** | 全量主入口（`synthesize` + `synthesizeIpa` + `sing` + `./dsp` + `./voiceprint` + 四路 `./frontends` + `./singing` + `./export`） |
| `klatt-lf-synth/dsp` | 192.70 KiB | 74.79 KiB | **31.29 KiB** | 4x 过采样 GCI 混合声门源 + 64 阶最小相位腔体 FIR + 正规形 Klatt 物理声道内核 |
| `klatt-lf-synth/voiceprint` | 64.99 KiB | 29.75 KiB | **12.67 KiB** | 实时（`< 5 ms`）人声切片声学反演 `extractVoicePrint()` + 6 组内置 `STUDIO_VOICE_PRINTS` |
| `klatt-lf-synth/ipa` | 460.33 KiB | 178.79 KiB | **63.10 KiB** | 通用带声调 IPA 与 X-SAMPA 独立语音合成入口（`synthesizeIpa`、`synthesizeIpaToWav`） |
| `klatt-lf-synth/singing` | 1040.34 KiB | 470.86 KiB | **155.93 KiB** | 多语种与通用 IPA 物理歌唱合成引擎（P-Center 踩拍、Saitou 二阶 F0、颤音、开颌追踪、DSL） |
| `klatt-lf-synth/export` | 14.86 KiB | 6.18 KiB | **2.43 KiB** | 16/32-bit WAV + Praat `.TextGrid` + `.tsv` 真值对齐导出工具 |
| `klatt-lf-synth/frontends` | 1097.28 KiB | 482.41 KiB | **158.08 KiB** | 中/日/英/通用带调 IPA 四路完整说话前端聚合入口 |
| `klatt-lf-synth/frontends/mandarin` | 280.55 KiB | 142.78 KiB | **52.41 KiB** | 普通话 PENTA + 呼吸弧线、3,793 字零依赖词表、变调、儿化与声学轨迹编译器 |
| `klatt-lf-synth/frontends/japanese` | 260.25 KiB | 123.72 KiB | **38.43 KiB** | 日语拍音声学、无声化、160 词汉字兜底与连续 Fujisaki 音调轨迹编译器 |
| `klatt-lf-synth/frontends/english` | 324.59 KiB | 134.32 KiB | **47.44 KiB** | 美式英语音位变体、跨词连读、Pierrehumbert 呼吸弧线与 1,110+ 词编译器 |
| `klatt-lf-synth/frontends/ipa` | 280.38 KiB | 114.64 KiB | **37.38 KiB** | 通用带调 IPA / X-SAMPA 分词分音节、36 元音/74 辅音映射与因果 qTA 轨迹编译器 |
| `klatt-lf-synth/presets` | 262.09 KiB | 181.73 KiB | **62.70 KiB** | 可选四路声学/方言对立示例与 11 首歌唱曲谱预设聚合入口 |
| `klatt-lf-synth/presets/mandarin` | 3.27 KiB | 3.47 KiB | **1.22 KiB** | 普通话最小对立声学示例（纯数据零导入） |
| `klatt-lf-synth/presets/japanese` | 8.08 KiB | 7.60 KiB | **2.14 KiB** | 日语最小对立声学示例（纯数据零导入） |
| `klatt-lf-synth/presets/english` | 4.72 KiB | 5.35 KiB | **1.77 KiB** | 英语最小对立声学示例（纯数据零导入） |
| `klatt-lf-synth/presets/ipa` | 7.17 KiB | 7.53 KiB | **2.29 KiB** | 通用带调 IPA、粤语九声、吴语弛声、法西语与跨语种声学对立预设（纯数据零导入） |
| `klatt-lf-synth/presets/singing` | 17.56 KiB | 17.11 KiB | **5.99 KiB** | 零运行时导入的公有领域歌唱曲谱预设库（11 首曲目覆盖全部 6 组声道参数预设） |
| `klatt-lf-synth/hanzi` | 117.36 KiB | 81.85 KiB | **29.66 KiB** | 汉字多音字消歧桥接层（`pinyin-pro` 词典保持 external） |
| `klatt-lf-synth/browser` | 1663.87 KiB | 673.66 KiB | **225.35 KiB** | WebAudio 试听播放器 + 支持实时 `voiceSlice` 音色克隆的异步合成调度器 |

### 开发与校验命令

```bash
npm run build
npm run typecheck
npm test
```

### License

[MIT](./LICENSE) © 2026 KasumiKitsune & T·Grid Contributors
