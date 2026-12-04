export function getPresetIpaGranular(preset) {
    switch (preset) {
        case 'sinological':
            return {
                apicalVowel: 'sinological',
                rInitial: 'ʐ',
                retroflex: 'ʈʂ',
                tieBar: false,
                narrowVowels: false,
                scriptG: true
            };
        case 'broad':
            return {
                apicalVowel: 'strict-approximant',
                rInitial: 'ɻ',
                retroflex: 'tʂ',
                tieBar: false,
                narrowVowels: false,
                scriptG: false
            };
        case 'strict':
            return {
                apicalVowel: 'strict-fricative',
                rInitial: 'ʐ',
                retroflex: 'ʈʂ',
                tieBar: true,
                narrowVowels: true,
                scriptG: true
            };
    }
}
export const DEFAULT_MANDARIN_CONFIG = {
    pinyinFormat: 'tone-marks',
    ipaPreset: 'sinological',
    ipaToneStyle: 'chao-contour',
    sandhi: {
        thirdTone: true,
        halfThirdTone: false,
        yiSandhi: true,
        buSandhi: true
    },
    erhua: 'auto',
    neutralTone: {
        mark: 'none',
        reduceVowel: true,
        voicingInNeutral: false
    },
    zeroInitial: 'bare',
    ipaGranular: getPresetIpaGranular('sinological'),
    punctuationMode: 'ignore',
    digitMode: 'verbalize',
    latinInIpa: 'keep',
    customDict: {}
};
export function createDefaultMandarinConfig(overrides) {
    const preset = overrides?.ipaPreset ?? DEFAULT_MANDARIN_CONFIG.ipaPreset;
    const presetGranular = getPresetIpaGranular(preset);
    return {
        pinyinFormat: overrides?.pinyinFormat ?? DEFAULT_MANDARIN_CONFIG.pinyinFormat,
        ipaPreset: preset,
        ipaToneStyle: overrides?.ipaToneStyle ?? DEFAULT_MANDARIN_CONFIG.ipaToneStyle,
        sandhi: {
            thirdTone: overrides?.sandhi?.thirdTone ?? DEFAULT_MANDARIN_CONFIG.sandhi.thirdTone,
            halfThirdTone: overrides?.sandhi?.halfThirdTone ?? DEFAULT_MANDARIN_CONFIG.sandhi.halfThirdTone,
            yiSandhi: overrides?.sandhi?.yiSandhi ?? DEFAULT_MANDARIN_CONFIG.sandhi.yiSandhi,
            buSandhi: overrides?.sandhi?.buSandhi ?? DEFAULT_MANDARIN_CONFIG.sandhi.buSandhi
        },
        erhua: overrides?.erhua ?? DEFAULT_MANDARIN_CONFIG.erhua,
        neutralTone: {
            mark: overrides?.neutralTone?.mark ?? DEFAULT_MANDARIN_CONFIG.neutralTone.mark,
            reduceVowel: overrides?.neutralTone?.reduceVowel ?? DEFAULT_MANDARIN_CONFIG.neutralTone.reduceVowel,
            voicingInNeutral: overrides?.neutralTone?.voicingInNeutral ??
                DEFAULT_MANDARIN_CONFIG.neutralTone.voicingInNeutral
        },
        zeroInitial: overrides?.zeroInitial ?? DEFAULT_MANDARIN_CONFIG.zeroInitial,
        ipaGranular: {
            apicalVowel: overrides?.ipaGranular?.apicalVowel ?? presetGranular.apicalVowel,
            rInitial: overrides?.ipaGranular?.rInitial ?? presetGranular.rInitial,
            retroflex: overrides?.ipaGranular?.retroflex ?? presetGranular.retroflex,
            tieBar: overrides?.ipaGranular?.tieBar ?? presetGranular.tieBar,
            narrowVowels: overrides?.ipaGranular?.narrowVowels ?? presetGranular.narrowVowels,
            scriptG: overrides?.ipaGranular?.scriptG ?? presetGranular.scriptG
        },
        punctuationMode: overrides?.punctuationMode ?? DEFAULT_MANDARIN_CONFIG.punctuationMode,
        digitMode: overrides?.digitMode ?? DEFAULT_MANDARIN_CONFIG.digitMode,
        latinInIpa: overrides?.latinInIpa ?? DEFAULT_MANDARIN_CONFIG.latinInIpa,
        customDict: overrides?.customDict ? { ...overrides.customDict } : {}
    };
}
