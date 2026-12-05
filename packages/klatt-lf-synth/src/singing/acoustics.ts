/**
 * klatt-lf-synth/singing — Physical Source-Filter Singing Coupling Rules
 *
 * Implements:
 *  1. Cantor Digitalis (Feugère et al. 2017, Eq. 25) & Sundberg (1978, 2004) smooth
 *     open-jaw F1–F0 resonance tuning:
 *     - Female: smooth `F1 >= F0 + 38 Hz` tracking above 160 Hz.
 *     - Male: strictly preserves close-vowel (/i/ ~278 Hz, /u/ ~310 Hz) speech F1 across
 *       low/mid chest register `G2–A3` (98–220 Hz), smoothly engaging `F1 >= F0 + 34 Hz`
 *       open-jaw resonance tuning across `C4–A4` (262–440 Hz) + coupled F2 relaxation.
 *  2. Male Tenor Mix epilaryngeal overtone ring (`2.8–3.26 kHz` F3/F4 clustering on high
 *     `C4–A4` strong dynamics while preserving low-F3 rhotic `[ɚ]` on erhua codas).
 *  3. High-pitch harmonic-formant collision protection (`B1/B2` proportional floor)
 *     eliminating vibrato/portamento "wolf-tone" amplitude pumping.
 *  4. Henrich et al. (2005) & Fant (1995) vocal effort (`pp..ff`) and M1/M2 register
 *     passaggio co-variation for LF `Rd` and `AV`, calibrated so high-register strong
 *     singing (`dynamics >= 0.78`, `f0 > f0Ref * 1.15`) releases octave attenuation and
 *     projects naturally with 4.0–6.5 dB macro-dynamic contrast over low-register soft phrases.
 */

import type { VoiceGender } from '../dsp.js';
import type { SingingStyle } from './types.js';

export type SingingFormantQuad = [number, number, number, number];

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

const cosSmooth = (u: number): number =>
  0.5 - 0.5 * Math.cos(Math.PI * clamp(u, 0.0, 1.0));

const dbToGain = (db: number): number => Math.pow(10.0, db / 20.0);

/**
 * Overflow-safe smooth maximum `~ max(a, b)` with softness `k` (Hz^-1).
 * Guarantees smooth first derivatives when pitch glides across `F0 + margin == F1_speech`.
 */
export function smoothMaxHz(a: number, b: number, k = 0.028): number {
  const m = a > b ? a : b;
  const d = Math.abs(a - b);
  if (k * d > 24.0) return m;
  return m + Math.log(1.0 + Math.exp(-k * d)) / k;
}

export interface TuneSingingFormantsOptions {
  baseFormants: readonly [number, number, number, number];
  f0Hz: number;
  dynamics: number;
  gender: VoiceGender;
  style: SingingStyle;
  f1Tracking: boolean;
  /** Instantaneous normalized vibrato wave in [-1, +1] for subtle laryngeal shimmer. */
  vibSignal?: number;
}

export function tuneSingingFormants({
  baseFormants,
  f0Hz,
  dynamics,
  gender,
  style,
  f1Tracking,
  vibSignal = 0.0,
}: TuneSingingFormantsOptions): SingingFormantQuad {
  const effort = clamp(dynamics, 0.08, 1.0);
  let [f1, f2, f3, f4] = baseFormants;

  // Protect rhotic vowels/offglides ('er_r' F3 ~1555–1710 Hz) from upward Singer's Formant pull
  const nonRhoticW = clamp((f3 - 1950.0) / 380.0, 0.0, 1.0);

  // 1. Style vocal-tract posture:
  //    - 'pop': neutral speech-like larynx (authentic modern Mandarin/J-Pop vowel clarity)
  //    - 'ballad': warm slightly relaxed pharynx
  //    - 'classical': lowered larynx (0.94x) + Sundberg Singer's Formant cluster (2.8–3.3 kHz)
  if (style === 'ballad') {
    f2 *= 0.986;
    f3 = f3 * (1.0 - 0.012 * nonRhoticW);
  } else if (style === 'classical') {
    f1 *= 0.955;
    f2 *= 0.945;
    const sfF3 = gender === 'male' ? 2780.0 : 3060.0;
    const sfF4 = gender === 'male' ? 3160.0 : 3490.0;
    const w3 = 0.38 * nonRhoticW;
    const w4 = 0.44 * nonRhoticW;
    f3 = f3 * (1.0 - w3) + sfF3 * w3;
    f4 = f4 * (1.0 - w4) + sfF4 * w4;
  } else if (gender === 'male' && f0Hz > 265.0) {
    // Male pop/folk Tenor Mix epilaryngeal ring (D4–A4 at mf..ff): adds balanced 2.85–3.3 kHz
    // overtone projection when belting without nasal/reedy coloration, staying relaxed in M2.
    const pitchDrive = clamp((f0Hz - 265.0) / 155.0, 0.0, 1.0);
    const beltDrive = clamp((effort - 0.62) / 0.32, 0.0, 1.0);
    const ringW = 0.11 * pitchDrive * beltDrive * nonRhoticW;
    if (ringW > 0.002) {
      f3 = f3 * (1.0 - ringW) + 2840.0 * ringW;
      f4 = f4 * (1.0 - ringW * 0.85) + 3290.0 * (ringW * 0.85);
    }
  }

  // 2. Vocal-effort jaw opening (~3.0 Hz per dB SPL on open vowels; restrained on male close vowels
  //    /i/, /u/, /y/ so low-chest G2–A3 close vowels retain pure crisp timbre without nasal boxiness)
  const jawOpenScale =
    gender === 'male' ? clamp((f1 - 245.0) / 290.0, 0.22, 1.0) : 1.0;
  const effortJawHz = 105.0 * (effort - 0.65) * jawOpenScale;
  const f1Effort = clamp(f1 + effortJawHz, 220.0, 980.0);

  // 3. Cantor Digitalis / Sundberg F1–F0 Open-Jaw Resonance Tuning:
  //    - Female: smooth tracking above 160 Hz (F1 >= F0 + 38 Hz).
  //    - Male: zero artificial lift in low/mid chest G2–A3 (98–220 Hz) so close vowels /i/ (278 Hz)
  //      and /u/ (310 Hz) stay 100% authentic; smooth C^1 ramp across 224..258 Hz into
  //      F1 >= F0 + 34 Hz across C4–A4 (262–440 Hz).
  let f1Tuned = f1Effort;
  if (f1Tracking) {
    if (gender === 'male') {
      if (f0Hz > 224.0) {
        const trackBlend = cosSmooth((f0Hz - 224.0) / 34.0);
        const f1Floor = f0Hz + 35.0;
        const tracked = Math.min(920.0, smoothMaxHz(f1Effort, f1Floor, 0.045));
        f1Tuned = f1Effort + trackBlend * (tracked - f1Effort);
      }
    } else if (f0Hz > 160.0) {
      const f1Floor = f0Hz + 38.0;
      f1Tuned = Math.min(1065.0, smoothMaxHz(f1Effort, f1Floor, 0.032));
    }

    // Coupled Sundberg open-jaw F2 vowel modification:
    // As the jaw opens wide to track high F0, extreme high-front /i/ F2 lowers slightly
    // and extreme back /u, o/ F2 rises slightly toward open-jaw neutral F2.
    const jawLift = Math.max(0.0, f1Tuned - f1Effort);
    if (jawLift > 4.0) {
      const wJaw = clamp(jawLift / (gender === 'male' ? 460.0 : 560.0), 0.0, 0.62);
      const openNeutralF2 = gender === 'male' ? 1275.0 : 1485.0;
      f2 = f2 + 0.40 * wJaw * (openNeutralF2 - f2);
    }
  }

  // 4. Micro-pharyngeal vibrato linkage (~±0.42% synchronous larynx motion eliminates plastic-pipe stasis)
  const vibMul = 1.0 + 0.0042 * clamp(vibSignal, -1.2, 1.2);
  return [
    clamp(f1Tuned * vibMul, 200.0, 1100.0),
    clamp(f2 * vibMul, 580.0, 3450.0),
    clamp(f3 * (1.0 + 0.0025 * vibSignal), 1420.0, 4400.0),
    clamp(f4, 2800.0, 4950.0),
  ];
}

/**
 * Compute formant bandwidths with high-pitch harmonic-collision protection.
 * Note: `synthesizeFromPlan` adds physiological wall loss (+50..90 Hz) and open-glottis
 * damping (+32 Hz), so a gentle proportional floor on `kBW1, kBW2` cleanly bridges
 * sparse high-F0 harmonics without muffling low/mid singing clarity.
 */
export function computeSingingBandwidths(
  bwBase: readonly [number, number, number, number],
  f0Hz: number,
  f1Tracking: boolean
): SingingFormantQuad {
  if (!f1Tracking || f0Hz <= 215.0) {
    return [bwBase[0], bwBase[1], bwBase[2], bwBase[3]];
  }
  // Detect male base bandwidth profile (bwBase[0] <= 70 Hz) to prevent 3*F0/4*F0 narrow-Q
  // reed resonance across male upper chest & passaggio (220–440 Hz), while preserving Stage-1 female floors.
  const isMaleTract = bwBase[0] <= 70.5;
  if (isMaleTract) {
    const bw1Floor = 0.235 * f0Hz + 4.0;
    const bw2Floor = 0.305 * f0Hz + 18.0;
    const bw3Floor = 0.120 * f0Hz + 108.0;
    return [
      Math.max(bwBase[0], bw1Floor),
      Math.max(bwBase[1], bw2Floor),
      Math.max(bwBase[2], bw3Floor),
      bwBase[3],
    ];
  }
  if (f0Hz <= 235.0) {
    return [bwBase[0], bwBase[1], bwBase[2], bwBase[3]];
  }
  const bw1Floor = 0.185 * f0Hz - 14.0;
  const bw2Floor = 0.130 * f0Hz - 6.0;
  return [
    Math.max(bwBase[0], bw1Floor),
    Math.max(bwBase[1], bw2Floor),
    bwBase[2],
    bwBase[3],
  ];
}

export interface SingingGlottalState {
  av: number;
  rd: number;
}

/**
 * Map vocal effort `dynamics` (`pp..ff`), pitch `f0Hz` across M1/M2 passaggio,
 * singing `style`, and instantaneous vibrato wave `vibSignal` to Fant LF `av` and `rd`.
 */
export function computeSingingGlottalParams(
  f0Hz: number,
  f0Ref: number,
  dynamics: number,
  gender: VoiceGender,
  baseRd: number,
  style: SingingStyle,
  vibSignal = 0.0
): SingingGlottalState {
  const effort = clamp(dynamics, 0.08, 1.0);
  const styleRdShift = style === 'ballad' ? 0.065 : style === 'classical' ? -0.025 : 0.0;

  if (gender === 'male') {
    // Male Baritone / Tenor / Bass-Baritone 2-Register Biomechanics (G2–A4, 98–440 Hz):
    //  - Low-mid chest (G2–C4, 98–262 Hz): grounded thyroarytenoid closure Rd ~ 0.74–1.16.
    //  - Passaggio (D4–G4, 293–392 Hz):
    //    * Strong Tenor Mix / Belting (dynamics >= 0.72): medial compression pushes M1->M2
    //      crossover up to ~405–443 Hz, holding firm mixed closure Rd ~ 0.82–1.15 with full ring.
    //    * Soft Lyric Head / Falsetto (dynamics <= 0.48): smoothly engages M2 head register
    //      around ~273 Hz, delivering gentle airy-free head resonance Rd ~ 1.25–1.58.
    const mixShift = cosSmooth((effort - 0.46) / 0.26);
    const highBeltPush = clamp((effort - 0.72) / 0.28, 0.0, 1.0);
    const passHz = 273.0 + 132.0 * mixShift + 38.0 * highBeltPush;
    const passWidth = 16.5 + 18.0 * mixShift;
    const mMix = 1.0 / (1.0 + Math.exp(-(f0Hz - passHz) / passWidth));

    const upperChestRelief = 0.105 * clamp((f0Hz - 235.0) / 165.0, 0.0, 1.0);
    const rdM1 = clamp(
      baseRd + styleRdShift + 0.25 * (0.72 - effort) + upperChestRelief,
      0.75,
      1.16
    );
    const rdM2 = clamp(
      baseRd + styleRdShift + 0.49 + 0.36 * (0.52 - effort),
      1.22,
      1.57
    );

    let rd = (1.0 - mMix) * rdM1 + mMix * rdM2;
    rd = clamp(rd - 0.038 * vibSignal, 0.70, 1.85);

    const rawAv = 0.24 + 0.72 * Math.pow(effort, 0.88);
    const safeRef = Math.max(65.0, f0Ref);
    const highEffortRelease = cosSmooth((effort - 0.68) / 0.14);
    const lowRefExp =
      f0Hz > safeRef
        ? 0.08 * (1.0 - 0.75 * mixShift) * (1.0 - 0.90 * highEffortRelease)
        : 0.08 * (1.0 - 0.75 * mixShift);
    const lowRefComp = Math.pow(
      clamp(safeRef / Math.max(safeRef * 0.86, f0Hz), 0.72, 1.04),
      lowRefExp
    );
    const softHeadAtten = 1.0 - 0.10 * mMix * clamp((0.58 - effort) / 0.32, 0.0, 1.0);
    const highBeltLift =
      effort > 0.76 && f0Hz > safeRef * 1.15
        ? 0.06 *
          cosSmooth((effort - 0.76) / 0.16) *
          clamp((f0Hz / safeRef - 1.15) / 0.65, 0.0, 1.0)
        : 0.0;
    const beltBloom =
      1.0 + 0.05 * mixShift * clamp((f0Hz - 270.0) / 150.0, 0.0, 1.0) + highBeltLift;
    const vibAm = dbToGain(0.62 * vibSignal);
    const av = clamp(rawAv * lowRefComp * softHeadAtten * beltBloom * vibAm, 0.18, 1.04);

    return { av, rd };
  }

  // Female Stage-1 Reference Coupling + Calibrated High-Register Subglottal Effort Bloom
  const passBaseHz = 490.0;
  const passHz = passBaseHz + 95.0 * (effort - 0.62);
  const mMix = 1.0 / (1.0 + Math.exp(-(f0Hz - passHz) / 72.0));

  const rdM1 = clamp(baseRd + styleRdShift + 0.30 * (0.70 - effort), 0.65, 1.38);
  const rdM2 = clamp(baseRd + styleRdShift + 0.15 + 0.30 * (0.70 - effort), 0.88, 1.52);
  let rd = (1.0 - mMix) * rdM1 + mMix * rdM2;

  rd = clamp(rd - 0.044 * vibSignal, 0.60, 2.25);

  const rawAv = 0.23 + 0.73 * Math.pow(effort, 0.90);
  const safeRef = Math.max(80.0, f0Ref);
  // Release downward octave attenuation smoothly as effort reaches f/ff (dynamics >= 0.78)
  const highEffortRelease = cosSmooth((effort - 0.68) / 0.14);
  const octaveExp = f0Hz > safeRef ? 0.14 * (1.0 - 0.90 * highEffortRelease) : 0.14;
  const octaveComp = Math.pow(
    clamp(safeRef / Math.max(safeRef * 0.88, f0Hz), 0.42, 1.03),
    octaveExp
  );
  // Natural subglottal projection lift in upper chorus / climax tessitura (f0 > f0Ref * 1.15)
  const highRegisterLift =
    effort > 0.76 && f0Hz > safeRef * 1.15
      ? 1.0 +
        0.072 *
          cosSmooth((effort - 0.76) / 0.16) *
          clamp((f0Hz / safeRef - 1.15) / 0.75, 0.0, 1.0)
      : 1.0;
  const vibAm = dbToGain(0.66 * vibSignal);
  const av = clamp(rawAv * octaveComp * highRegisterLift * vibAm, 0.18, 1.04);

  return { av, rd };
}
