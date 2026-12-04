import type { MandarinTone, SandhiConfig } from './types.js';
export interface SandhiSyllableInput {
    char?: string;
    bare: string;
    tone: MandarinTone;
    isHanzi?: boolean;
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
    sandhiApplied?: 'third-tone' | 'half-third' | 'yi' | 'bu' | 'neutral-particle';
}
export declare function applyMandarinSandhi(items: readonly SandhiSyllableInput[], sandhiConfig: SandhiConfig): SandhiSyllableOutput[];
