import type { IpaProsodyOptions, IpaProsodyPlan, IpaScheduledItem } from './types.js';
/**
 * Asymmetric Chao 5-level pitch-scale mapping to semitones relative to `f0Ref`.
 * Default `toneRangeSt = 11.0 st`:
 *   5 -> +5.00 st
 *   4 -> +2.33 st (+2.325)
 *   3 -> -0.35 st
 *   2 -> -3.18 st (-3.175)
 *   1 -> -6.00 st
 */
export declare function chaoLevelToSemitones(level: number, toneRangeSt?: number): number;
export declare function buildIpaProsodyPlan(schedule: readonly IpaScheduledItem[], options: IpaProsodyOptions): IpaProsodyPlan;
