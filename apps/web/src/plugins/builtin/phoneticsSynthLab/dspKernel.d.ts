export interface PhoneticsPrinciples {
  openPhaseBreath: boolean;
  fastLandmarks: boolean;
  piriformNotch: boolean;
  unvoicedPostMix: boolean;
  eddyFlutter: boolean;
  allPassPhase: boolean;
}

export declare const DEFAULT_PRINCIPLES: Readonly<PhoneticsPrinciples>;

export interface SynthesisKnot {
  t: number;
  f0?: number;
  av?: number;
  rd?: number;
  ah?: number;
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

export interface SynthesisPlan {
  duration: number;
  voice: 'female' | 'male';
  f0Ref: number;
  vtScale: number;
  seed: number;
  noiseFloorDb: number | null;
  knots: SynthesisKnot[];
  landmarks: number[];
  stopClosures: Array<{ start: number; end: number }>;
  consonants: Array<Record<string, unknown>>;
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
}

export declare function synthesizeFromPlan(
  plan: SynthesisPlan,
  options?: SynthesizePlanOptions
): SynthesisOutput;
