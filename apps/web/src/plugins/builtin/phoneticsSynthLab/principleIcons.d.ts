export type PrincipleKey =
  | 'openPhaseBreath'
  | 'fastLandmarks'
  | 'piriformNotch'
  | 'unvoicedPostMix'
  | 'eddyFlutter'
  | 'allPassPhase';

export declare const PRINCIPLE_KEYS: readonly [
  'openPhaseBreath',
  'fastLandmarks',
  'piriformNotch',
  'unvoicedPostMix',
  'eddyFlutter',
  'allPassPhase',
];

export declare function renderPrincipleGlyph(key: string, active?: boolean): string;
