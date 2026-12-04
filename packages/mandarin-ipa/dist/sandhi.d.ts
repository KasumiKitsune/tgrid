import type { MandarinTone, SandhiConfig } from './types.js';
export interface SandhiSyllableInput {
    char?: string;
    bare: string;
    tone: MandarinTone;
    isHanzi?: boolean;
    isErhua?: boolean;
    isDomainBreak?: boolean;
    wordId?: number;
    posInWord?: number;
    wordLength?: number;
    lockedTone?: boolean;
    explicitHalfThird?: boolean;
}
export interface SandhiSyllableOutput {
    tone: MandarinTone;
    isHalfThird: boolean;
    sandhiApplied?: 'third-tone' | 'half-third' | 'yi' | 'bu' | 'neutral-particle' | 'reduplication';
}
/**
 * Accepts full SandhiConfig as well as legacy 4-field configs where
 * neutralParticles and reduplication default to true when omitted.
 */
export type SandhiConfigInput = Omit<SandhiConfig, 'neutralParticles' | 'reduplication'> & {
    neutralParticles?: boolean;
    reduplication?: boolean;
};
export declare function applyMandarinSandhi(items: readonly SandhiSyllableInput[], sandhiConfig: SandhiConfigInput): SandhiSyllableOutput[];
