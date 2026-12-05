/**
 * klatt-lf-synth — Public & Internal Type Definitions for the Unified Klatt-LF Physical DSP Kernel
 */
export type VoiceGender = 'female' | 'male';
export type PhoneticsVoice = 'female' | 'female_warm' | 'female_bright' | 'male' | 'male_bright' | 'male_deep';
export interface VoiceProfile {
    readonly id: PhoneticsVoice;
    readonly gender: VoiceGender;
    readonly labelZh: string;
    readonly labelEn: string;
    readonly f0Scale: number;
    readonly f0SpanMul: number;
    readonly formantScale: readonly [number, number, number, number];
    readonly highFormantScale: number;
    readonly bwScale: readonly [number, number, number, number];
    readonly rdOffset: number;
    readonly chestBodyMul: number;
    readonly presenceDbOffset: number;
    readonly larynxCoupling: number;
}
/**
 * Acoustic voiceprint extracted via realtime (<12 ms) LPC inverse filtering + real-cepstrum
 * minimum-phase anatomical cavity liftering from a reference human speech slice.
 */
export interface VoicePrint {
    readonly id: string;
    /** Reference sample rate of `cavityFir64` (standard: `24000` Hz). */
    readonly sampleRate: number;
    /** Estimated modal median fundamental frequency (Hz) of the speaker. */
    readonly f0MedianHz: number;
    /**
     * 256-point single-cycle mucosal closure micro-texture wavetable:
     * zero-mean, unit-RMS, GCI negative peak strictly locked at `u_gci = 0.60`,
     * containing only harmonics `H_3..H_{28}` (zero DC and zero `H_1/H_2`).
     */
    readonly glottalResidual256: Float32Array;
    /**
     * 64-tap causal minimum-phase anatomical cavity micro-resonance + studio lip-radiation air FIR:
     * `h[0]` is the zero-latency main impulse, unity linear gain (`1.000`, `0 dB`) across `150-1200 Hz`,
     * speaker-specific micro-peaks/valleys (`+-2.4 dB`) and studio air shelf across `1.2-9.5 kHz`.
     */
    readonly cavityFir64: Float32Array;
    /** Harmonic glottal residual blend weight (typical `0.13 - 0.17`, default `0.15`). */
    readonly residualMix: number;
    /** Dry/wet causal cavity FIR blend (`0..1`, `h_eff = (1 - m) * delta + m * h`, default `1.0`). */
    readonly cavityMix: number;
    /** Physiological 1/f laryngeal micro-flutter depth in cents (default `3.8` cents in speech). */
    readonly flutterCents: number;
}
/**
 * Raw mono PCM speech slice input for on-the-fly acoustic voiceprint inversion.
 */
export interface VoiceSliceInput {
    pcm: Float32Array | Float64Array;
    sampleRate: number;
}
/**
 * Options for `extractVoicePrint()`.
 */
export interface ExtractVoicePrintOptions {
    id?: string;
    /** Target FIR design sample rate in Hz (default: `24000`). */
    targetSampleRate?: number;
    /** Minimum F0 search bound in Hz (default: `65`). */
    f0MinHz?: number;
    /** Maximum F0 search bound in Hz (default: `460`). */
    f0MaxHz?: number;
    /** Glottal residual harmonic mix factor (default: `0.15`). */
    residualMix?: number;
    /** Cavity FIR wet mix `0..1` (default: `1.0`). */
    cavityMix?: number;
    /** Physiological laryngeal micro-flutter depth in cents (default: `3.8`). */
    flutterCents?: number;
    /** Studio lip-radiation high-frequency air compensation shelf in dB (default: `2.65`). */
    airShelfDb?: number;
    /** Whether to memoize extraction results in a WeakMap keyed by the `pcm` TypedArray (default: `true`). */
    useCache?: boolean;
}
export interface PhoneticsPrinciples {
    openPhaseBreath: boolean;
    fastLandmarks: boolean;
    piriformNotch: boolean;
    unvoicedPostMix: boolean;
    eddyFlutter: boolean;
    allPassPhase: boolean;
    /** Enable GCI-locked glottal residual + 64-tap causal studio voiceprint FIR (default: `true`). */
    studioVoicePrint?: boolean;
}
export interface SynthesisKnot {
    t: number;
    f0?: number;
    av?: number;
    rd?: number;
    ah?: number;
    tiltDb?: number;
    wNas?: number;
    nasZeroHz?: number;
    wLat?: number;
    voicedStop?: number;
    creak?: number;
    f1?: number;
    f2?: number;
    f3?: number;
    f4?: number;
    bw1?: number;
    bw2?: number;
    bw3?: number;
    bw4?: number;
    [key: string]: unknown;
}
export interface StopClosureInterval {
    start: number;
    end: number;
}
export interface SynthesisPlan {
    duration: number;
    voice: PhoneticsVoice;
    f0Ref: number;
    vtScale: number;
    seed: number;
    noiseFloorDb: number | null;
    knots: SynthesisKnot[];
    landmarks: number[];
    stopClosures: Array<{
        start: number;
        end: number;
    }>;
    consonants: Array<Record<string, unknown>>;
    /** Optional custom Gaussian smoothing sigma (seconds) for F0 knots (e.g. 0.0032 for dense singing curves). */
    pitchSmoothSec?: number;
    /** Optional flag to bypass automatic speech larynx-height formant shift when singing F1-F0 tuning is pre-applied. */
    disableLarynxCoupling?: boolean;
    /** Optional custom VoicePrint, or `false` to bypass studio voiceprint processing. */
    voicePrint?: VoicePrint | false | null;
    /** Optional real speech slice `{ pcm, sampleRate }` for realtime voiceprint inversion. */
    voiceSlice?: VoiceSliceInput | null;
    /** Optional singing mode flag (stabilizes laryngeal micro-flutter to `<= 1.2` cents). */
    isSinging?: boolean;
}
export interface SynthesisCurves {
    times: number[];
    f0: number[];
    f1: number[];
    f2: number[];
    f3: number[];
}
export interface SynthesisOutput {
    pcm: Float32Array;
    sampleRate: number;
    duration: number;
    curves: SynthesisCurves;
}
export interface SynthesizePlanOptions {
    sampleRate?: number;
    oversample?: number;
    principles?: Partial<PhoneticsPrinciples>;
    maxDurationSec?: number;
    /** Optional custom VoicePrint, or `false` to bypass studio voiceprint processing. */
    voicePrint?: VoicePrint | false | null;
    /** Optional real speech slice `{ pcm, sampleRate }` for realtime voiceprint inversion. */
    voiceSlice?: VoiceSliceInput | null;
    /** Optional singing mode flag (stabilizes laryngeal micro-flutter to `<= 1.2` cents). */
    isSinging?: boolean;
}
export type NumericSignal = Float64Array | Float32Array | number[];
export type TrajectoryMode = 'source' | 'fast' | 'pitch' | 'formant';
export interface BiquadCoeffs {
    b0: number;
    b1: number;
    b2: number;
    a1: number;
    a2: number;
}
export interface GlottalSourceParams {
    f0Arr: Float64Array;
    avArr: Float64Array;
    rdArr: Float64Array;
    creakArr?: Float64Array | null;
    f0Ref: number;
    sr: number;
    oversample: number;
    seed: number;
    voicePrint?: VoicePrint | null;
    isSinging?: boolean;
}
export interface GlottalSourceOutput {
    glottal: Float64Array;
    openEnv: Float64Array;
    periodBoundary: Uint8Array;
    glottalMod50: Float64Array;
}
export interface ParallelTractTracks {
    f2Arr: Float64Array;
    f3Arr: Float64Array;
    f4Arr: Float64Array;
    f5Arr: Float64Array;
    f6Arr: Float64Array;
    bw2Arr: Float64Array;
    bw3Arr: Float64Array;
    bw4Arr: Float64Array;
    bw5Arr: Float64Array;
    bw6Arr: Float64Array;
    periodBoundary: Uint8Array;
    glottalMod50: Float64Array;
    avArr: Float64Array;
}
export interface ConsonantDescriptor {
    kind?: string;
    manner?: string;
    start: number;
    end: number;
    attackMs?: number;
    releaseMs?: number;
    decayFrac?: number;
    stepMix?: number;
    burstPeakMul?: number;
    useJetModel?: boolean;
    bpLow?: number;
    bpHigh?: number;
    hpStages?: number;
    lpStages?: number;
    zeroHz?: number;
    zeroDepthDb?: number;
    zeroQ?: number;
    zeroBw?: number;
    peak1?: number;
    peak2?: number;
    peak1End?: number;
    peak2End?: number;
    bw1?: number;
    bw2?: number;
    glideStart?: number;
    jetLow?: number;
    jetHigh?: number;
    tiltDbPerOct?: number;
    jetShelfDb?: number;
    w1?: number;
    w2?: number;
    jetMix?: number;
    peak2Mix?: number;
    earDipDb?: number;
    earDipHz?: number;
    softLpHz?: number;
    holdFrac?: number;
    endFloor?: number;
    crestFrac?: number;
    ampRel?: number;
    voiceMod?: number;
    [key: string]: unknown;
}
export interface MasteringChainParams {
    voicedBody: Float64Array;
    closureMask: Float64Array;
    avArr: Float64Array;
    vStopArr: Float64Array;
    openEnv: Float64Array;
    scratchA: Float64Array;
    scratchB: Float64Array;
    voice: 'female' | 'male';
    sr: number;
    seed: number;
    noiseFloorDb: number | null;
    stopClosures: ReadonlyArray<StopClosureInterval>;
    consonants: ReadonlyArray<Record<string, unknown>>;
    principles: PhoneticsPrinciples;
    tractTracks?: ParallelTractTracks;
    voicePrint?: VoicePrint | null;
    isSinging?: boolean;
}
