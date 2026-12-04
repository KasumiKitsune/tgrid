import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CustomSelect, type CustomSelectOption } from '../../../components/CustomSelect';
import type { PluginRibbonProps } from '../../types';
import {
  LocalPluginSvg,
  collectIntervalTiers,
  countMandarinTargets,
  findDefaultHanziTierIndex,
  getSelectedIndicesForTier,
  publishMandarinPolyphoneCount,
  runMandarinGeneration,
  useMandarinConfigSync,
  useMandarinDocumentSnapshot,
  useMandarinPolyphoneCount,
  useMandarinPolyphoneOverrides
} from './configSync';
import { buildMandarinConversionPlan } from './tierBuilder';
import {
  getPresetIpaGranular,
  type IpaPreset,
  type IpaToneStyle,
  type PinyinFormat
} from 'mandarin-ipa';
import type {
  AlignMode,
  MandarinPluginConfig
} from './types';
import customDictSvg from './icons/customDict.svg?raw';
import generateDualSvg from './icons/generateDual.svg?raw';
import generateIpaSvg from './icons/generateIpa.svg?raw';
import generatePinyinSvg from './icons/generatePinyin.svg?raw';
import polyphoneCheckSvg from './icons/polyphoneCheck.svg?raw';

const MAX_AUTO_POLYPHONE_SCAN_ROWS = 200;

const preventBlur = (e: React.MouseEvent) => {
  e.preventDefault();
};

const IPA_TONE_OPTIONS: ReadonlyArray<CustomSelectOption<IpaToneStyle>> = [
  { value: 'chao-contour', label: '五度 ˥˥', title: '五度连字调号 (如 ˥˥ / ˧˥ / ˨˩˦ / ˥˩)' },
  { value: 'chao-single', label: '单符 ˥', title: '简化单符号五度调' },
  { value: 'superscript', label: '上标 ⁵⁵', title: '上标数字调值 (⁵⁵ / ³⁵ / ²¹⁴ / ⁵¹)' },
  { value: 'digits', label: '数字 55', title: '普通数字调值 (55 / 35 / 214 / 51)' },
  { value: 'none', label: '无调', title: '省略 IPA 声调记号' }
];

const PINYIN_FORMAT_OPTIONS: ReadonlyArray<CustomSelectOption<PinyinFormat>> = [
  { value: 'tone-marks', label: '标调', title: '带声调符号 (pīn)' },
  { value: 'tone-numbers', label: '数字', title: '数字声调 (pin1)' },
  { value: 'tone-numbers-v', label: 'MFA v', title: '数字声调且 v 替 ü (lv4)' },
  { value: 'toneless', label: '无调', title: '不标声调 (pin)' }
];

const RIBBON_LOCAL_CSS = `
.ribbon-bar button.tg-select-trigger.mp-ribbon-select {
  height: 22px;
  padding: 0 5px 0 7px;
  font-size: 11px;
  gap: 4px;
  background: var(--bg-sheet);
  border: 1px solid var(--rule);
  color: var(--ink);
  flex-shrink: 0;
}
.ribbon-bar button.tg-select-trigger.mp-ribbon-select:hover:not(:disabled) {
  border-color: var(--rule-hover);
  background: var(--bg-sheet);
}
.ribbon-bar button.tg-select-trigger.mp-ribbon-select.is-open,
.ribbon-bar button.tg-select-trigger.mp-ribbon-select.is-open:hover:not(:disabled) {
  border-color: var(--ink);
  background: var(--bg-sheet);
}
.ribbon-bar button.tg-select-trigger.mp-ribbon-select .chev {
  width: 9px;
  height: 9px;
}
.ribbon-bar button.tg-select-trigger.mp-ribbon-tier-select {
  width: 158px;
  min-width: 0;
}
.ribbon-bar button.tg-select-trigger.mp-ribbon-tone-select {
  width: 82px;
  min-width: 0;
}
.ribbon-bar button.tg-select-trigger.mp-ribbon-pinyin-select {
  width: 72px;
  min-width: 0;
}
.mp-ribbon-icon-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.mp-ribbon-badge {
  position: absolute;
  top: -3px;
  right: -9px;
  min-width: 15px;
  height: 14px;
  padding: 0 3px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 600;
  line-height: 1;
  color: #ffffff;
  background: var(--accent-blue);
  pointer-events: none;
}
`;

export const MandarinPinyinIpaRibbon: React.FC<PluginRibbonProps> = ({
  ctx,
  pluginId,
  onOpenSidebar
}) => {
  void pluginId;

  const { snapshot, docKey, hasAudio } = useMandarinDocumentSnapshot(ctx);
  const { config, updateConfig } = useMandarinConfigSync(ctx);
  const [polyphoneOverrides] = useMandarinPolyphoneOverrides(docKey);
  const [busy, setBusy] = useState(false);

  const isReadOnly = snapshot.mode === 'read';
  const intervalTiers = useMemo(() => collectIntervalTiers(snapshot.tg), [snapshot.tg]);
  const hasIntervalTiers = intervalTiers.length > 0;

  const effectiveSourceTierIndex = useMemo(() => {
    if (intervalTiers.some((t) => t.index === config.sourceTierIndex)) {
      return config.sourceTierIndex;
    }
    return findDefaultHanziTierIndex(intervalTiers);
  }, [intervalTiers, config.sourceTierIndex]);

  const effectiveConfig = useMemo<MandarinPluginConfig>(() => {
    if (effectiveSourceTierIndex === config.sourceTierIndex) return config;
    return { ...config, sourceTierIndex: effectiveSourceTierIndex };
  }, [config, effectiveSourceTierIndex]);

  const selectedIntervalIndices = useMemo(
    () => getSelectedIndicesForTier(snapshot, effectiveSourceTierIndex),
    [snapshot, effectiveSourceTierIndex]
  );

  const tierTargetCount = useMemo(
    () =>
      countMandarinTargets(
        snapshot,
        { ...effectiveConfig, inputMode: 'tier' },
        effectiveSourceTierIndex,
        selectedIntervalIndices
      ),
    [effectiveConfig, effectiveSourceTierIndex, selectedIntervalIndices, snapshot]
  );

  const polyphoneCount = useMandarinPolyphoneCount(docKey);
  const scanSeqRef = useRef(0);

  // Passive debounced polyphone count scan so the badge stays live on normal-sized tiers
  useEffect(() => {
    if (!hasIntervalTiers || tierTargetCount === 0) {
      publishMandarinPolyphoneCount(docKey, 0);
      return;
    }
    if (tierTargetCount > MAX_AUTO_POLYPHONE_SCAN_ROWS) {
      publishMandarinPolyphoneCount(docKey, 0);
      return;
    }
    const seq = ++scanSeqRef.current;
    const timer = window.setTimeout(() => {
      void buildMandarinConversionPlan(
        snapshot.tg,
        { ...effectiveConfig, inputMode: 'tier' },
        {
          selectedIntervalIndices,
          playRange: snapshot.playRange,
          polyphoneOverrides
        }
      )
        .then((plan) => {
          if (seq === scanSeqRef.current) {
            publishMandarinPolyphoneCount(docKey, plan.polyphones.length);
          }
        })
        .catch(() => {
          // ignore background scan errors
        });
    }, 260);
    return () => window.clearTimeout(timer);
  }, [
    docKey,
    effectiveConfig,
    hasIntervalTiers,
    polyphoneOverrides,
    selectedIntervalIndices,
    snapshot.playRange,
    snapshot.tg,
    tierTargetCount
  ]);

  const tierOptions = useMemo<CustomSelectOption<string>[]>(
    () =>
      intervalTiers.map((t) => ({
        value: String(t.index),
        label: t.name,
        meta: `#${t.index + 1} · ${t.nonEmptyCount}/${t.totalCount}`
      })),
    [intervalTiers]
  );

  const runQuickGenerate = useCallback(
    async (opts: { generatePinyin: boolean; generateIpa: boolean }) => {
      if (busy) return;
      setBusy(true);
      try {
        await runMandarinGeneration(ctx, effectiveConfig, {
          inputMode: 'tier',
          generatePinyin: opts.generatePinyin,
          generateIpa: opts.generateIpa,
          polyphoneOverrides
        });
      } finally {
        setBusy(false);
      }
    },
    [busy, ctx, effectiveConfig, polyphoneOverrides]
  );

  const genDisabled = isReadOnly || !hasIntervalTiers || busy;
  const genDisabledHint = isReadOnly
    ? '仅编辑模式下可用，请先切至编辑模式'
    : !hasIntervalTiers
      ? '当前文档没有可用的区间层'
      : busy
        ? '正在生成转写层…'
        : null;

  const sandhiEnabled =
    effectiveConfig.sandhi.thirdTone ||
    effectiveConfig.sandhi.yiSandhi ||
    effectiveConfig.sandhi.buSandhi;
  const erhuaEnabled = effectiveConfig.erhua === 'auto';
  const halfThirdEnabled = effectiveConfig.sandhi.halfThirdTone;
  const customDictCount = Object.keys(effectiveConfig.customDict).length;

  const handleSelectPreset = (preset: IpaPreset) => {
    updateConfig((c) => ({
      ...c,
      ipaPreset: preset,
      ipaGranular: getPresetIpaGranular(preset)
    }));
  };

  const handleSelectAlign = (alignMode: AlignMode) => {
    updateConfig((c) => ({ ...c, alignMode }));
  };

  return (
    <>
      <style>{RIBBON_LOCAL_CSS}</style>

      {/* 1. 一键生成 */}
      <div className="ribbon-group">
        <div className="ribbon-group-body">
          <button
            type="button"
            className="ribbon-big-btn ipa-ctrl-noblur"
            disabled={genDisabled}
            title={genDisabledHint ?? '一键从来源汉字层生成拼音与 IPA 双层（支持 Ctrl+Z 撤销）'}
            onMouseDown={preventBlur}
            onClick={() => void runQuickGenerate({ generatePinyin: true, generateIpa: true })}
          >
            <LocalPluginSvg svg={generateDualSvg} size={22} />
            <span>{busy ? '生成中…' : '生成双层'}</span>
          </button>

          <div className="ribbon-stack">
            <div className="ribbon-row">
              <button
                type="button"
                className="ribbon-sm-btn ipa-ctrl-noblur"
                disabled={genDisabled}
                title={genDisabledHint ?? '仅生成拼音标注层（支持 Ctrl+Z 撤销）'}
                onMouseDown={preventBlur}
                onClick={() => void runQuickGenerate({ generatePinyin: true, generateIpa: false })}
              >
                <LocalPluginSvg svg={generatePinyinSvg} size={14} />
                <span>仅拼音层</span>
              </button>
            </div>
            <div className="ribbon-row">
              <button
                type="button"
                className="ribbon-sm-btn ipa-ctrl-noblur"
                disabled={genDisabled}
                title={genDisabledHint ?? '仅生成 IPA 音标标注层（支持 Ctrl+Z 撤销）'}
                onMouseDown={preventBlur}
                onClick={() => void runQuickGenerate({ generatePinyin: false, generateIpa: true })}
              >
                <LocalPluginSvg svg={generateIpaSvg} size={14} />
                <span>仅 IPA 层</span>
              </button>
            </div>
          </div>
        </div>
        <div className="ribbon-group-label">一键生成</div>
      </div>

      {/* 2. 输入范围 */}
      <div className="ribbon-group">
        <div className="ribbon-group-body">
          <div className="ribbon-stack">
            <div className="ribbon-row">
              <span className="ribbon-field" style={{ gap: 4 }}>
                <span className="ribbon-field-lbl" style={{ minWidth: 'auto' }}>
                  来源层
                </span>
                <CustomSelect<string>
                  size="compact"
                  className="mp-ribbon-select mp-ribbon-tier-select"
                  ariaLabel="选择来源汉字区间层"
                  placeholder="无区间层"
                  disabled={!hasIntervalTiers}
                  value={hasIntervalTiers ? String(effectiveSourceTierIndex) : ''}
                  options={tierOptions}
                  onChange={(val) =>
                    updateConfig((c) => ({
                      ...c,
                      sourceTierIndex: Number(val)
                    }))
                  }
                />
              </span>
            </div>

            <div className="ribbon-row" style={{ gap: 5 }}>
              <div className="ribbon-seg" role="group" aria-label="转写区间范围">
                <button
                  type="button"
                  className={`ipa-ctrl-noblur ${effectiveConfig.tierScope === 'all' ? 'is-active' : ''}`}
                  aria-pressed={effectiveConfig.tierScope === 'all'}
                  title="转写来源层的全部区间"
                  onMouseDown={preventBlur}
                  onClick={() => updateConfig((c) => ({ ...c, tierScope: 'all' }))}
                >
                  整层
                </button>
                <button
                  type="button"
                  className={`ipa-ctrl-noblur ${effectiveConfig.tierScope === 'selected' ? 'is-active' : ''}`}
                  aria-pressed={effectiveConfig.tierScope === 'selected'}
                  disabled={
                    selectedIntervalIndices.length === 0 &&
                    effectiveConfig.tierScope !== 'selected'
                  }
                  title={
                    selectedIntervalIndices.length > 0
                      ? `仅转写已选中的 ${selectedIntervalIndices.length} 个区间`
                      : '请先在来源层选中至少一个区间'
                  }
                  onMouseDown={preventBlur}
                  onClick={() =>
                    updateConfig((c) => ({ ...c, tierScope: 'selected' }))
                  }
                >
                  选区
                </button>
              </div>

              <div className="ribbon-seg" role="group" aria-label="区间切分对齐方式">
                <button
                  type="button"
                  className={`ipa-ctrl-noblur ${effectiveConfig.alignMode === 'mirror-1to1' ? 'is-active' : ''}`}
                  aria-pressed={effectiveConfig.alignMode === 'mirror-1to1'}
                  title="与来源区间 1:1 对齐"
                  onMouseDown={preventBlur}
                  onClick={() => handleSelectAlign('mirror-1to1')}
                >
                  1:1
                </button>
                <button
                  type="button"
                  className={`ipa-ctrl-noblur ${effectiveConfig.alignMode === 'split-equal' ? 'is-active' : ''}`}
                  aria-pressed={effectiveConfig.alignMode === 'split-equal'}
                  title="多字区间按音节等分切分"
                  onMouseDown={preventBlur}
                  onClick={() => handleSelectAlign('split-equal')}
                >
                  等分
                </button>
                <button
                  type="button"
                  className={`ipa-ctrl-noblur ${effectiveConfig.alignMode === 'split-acoustic' ? 'is-active' : ''}`}
                  aria-pressed={effectiveConfig.alignMode === 'split-acoustic'}
                  disabled={!hasAudio}
                  title={hasAudio ? '按声学边界对齐切分多音节区间' : '需先载入配套录音'}
                  onMouseDown={preventBlur}
                  onClick={() => handleSelectAlign('split-acoustic')}
                >
                  声学
                </button>
              </div>
            </div>
          </div>
        </div>
        <div className="ribbon-group-label">输入范围</div>
      </div>

      {/* 3. 音标与声调 */}
      <div className="ribbon-group">
        <div className="ribbon-group-body">
          <div className="ribbon-stack">
            <div className="ribbon-row">
              <div className="ribbon-seg" role="group" aria-label="IPA 转写规范预设">
                <button
                  type="button"
                  className={`ipa-ctrl-noblur ${effectiveConfig.ipaPreset === 'sinological' ? 'is-active' : ''}`}
                  aria-pressed={effectiveConfig.ipaPreset === 'sinological'}
                  title="汉学传统方言学音标：舌尖元音 ɿ/ʅ、清不送气 ʈʂ、脚本体 ɡ"
                  onMouseDown={preventBlur}
                  onClick={() => handleSelectPreset('sinological')}
                >
                  方言学
                </button>
                <button
                  type="button"
                  className={`ipa-ctrl-noblur ${effectiveConfig.ipaPreset === 'broad' ? 'is-active' : ''}`}
                  aria-pressed={effectiveConfig.ipaPreset === 'broad'}
                  title="国际语音学会教学宽式音标"
                  onMouseDown={preventBlur}
                  onClick={() => handleSelectPreset('broad')}
                >
                  宽式
                </button>
                <button
                  type="button"
                  className={`ipa-ctrl-noblur ${effectiveConfig.ipaPreset === 'strict' ? 'is-active' : ''}`}
                  aria-pressed={effectiveConfig.ipaPreset === 'strict'}
                  title="严式音位变体转写：拱线连符 t͡s、擦音化舌尖元音、窄元音"
                  onMouseDown={preventBlur}
                  onClick={() => handleSelectPreset('strict')}
                >
                  严式
                </button>
              </div>
            </div>

            <div className="ribbon-row" style={{ gap: 5 }}>
              <CustomSelect<IpaToneStyle>
                size="compact"
                className="mp-ribbon-select mp-ribbon-tone-select"
                ariaLabel="IPA 声调记法"
                title="IPA 声调记法"
                value={effectiveConfig.ipaToneStyle}
                options={IPA_TONE_OPTIONS}
                onChange={(ipaToneStyle) => updateConfig((c) => ({ ...c, ipaToneStyle }))}
              />
              <CustomSelect<PinyinFormat>
                size="compact"
                className="mp-ribbon-select mp-ribbon-pinyin-select"
                ariaLabel="拼音输出格式"
                title="拼音输出格式"
                value={effectiveConfig.pinyinFormat}
                options={PINYIN_FORMAT_OPTIONS}
                onChange={(pinyinFormat) => updateConfig((c) => ({ ...c, pinyinFormat }))}
              />
            </div>
          </div>
        </div>
        <div className="ribbon-group-label">音标与声调</div>
      </div>

      {/* 4. 语音规则 */}
      <div className="ribbon-group">
        <div className="ribbon-group-body">
          <div className="ribbon-stack">
            <div className="ribbon-row">
              <button
                type="button"
                className={`ribbon-sm-btn ipa-ctrl-noblur ${sandhiEnabled ? 'ribbon-soft-active' : ''}`}
                aria-pressed={sandhiEnabled}
                title="开关普通话连读变调（上声连读 / 「一」「不」变调）"
                onMouseDown={preventBlur}
                onClick={() =>
                  updateConfig((c) => {
                    const next = !sandhiEnabled;
                    return {
                      ...c,
                      sandhi: {
                        ...c.sandhi,
                        thirdTone: next,
                        yiSandhi: next,
                        buSandhi: next
                      }
                    };
                  })
                }
              >
                <span>连读变调</span>
              </button>
              <button
                type="button"
                className={`ribbon-sm-btn ipa-ctrl-noblur ${halfThirdEnabled ? 'ribbon-soft-active' : ''}`}
                aria-pressed={halfThirdEnabled}
                title="上声在非三声前的半上调 ˨˩ 处理"
                onMouseDown={preventBlur}
                onClick={() =>
                  updateConfig((c) => ({
                    ...c,
                    sandhi: { ...c.sandhi, halfThirdTone: !c.sandhi.halfThirdTone }
                  }))
                }
              >
                <span>半上 ˨˩</span>
              </button>
            </div>

            <div className="ribbon-row">
              <button
                type="button"
                className={`ribbon-sm-btn ipa-ctrl-noblur ${erhuaEnabled ? 'ribbon-soft-active' : ''}`}
                aria-pressed={erhuaEnabled}
                title="自动识别词级儿化音并合音转写"
                onMouseDown={preventBlur}
                onClick={() =>
                  updateConfig((c) => ({
                    ...c,
                    erhua: c.erhua === 'auto' ? 'off' : 'auto'
                  }))
                }
              >
                <span>词级儿化音</span>
              </button>
            </div>
          </div>
        </div>
        <div className="ribbon-group-label">语音规则</div>
      </div>

      {/* 5. 校对与词典 */}
      <div className="ribbon-group">
        <div className="ribbon-group-body">
          <button
            type="button"
            className="ribbon-big-btn ipa-ctrl-noblur"
            title={
              polyphoneCount > 0
                ? `检测到 ${polyphoneCount} 处多音字，点击在右侧栏展开校对与预览`
                : '在右侧栏打开多音字校对与实时转写预览'
            }
            onMouseDown={preventBlur}
            onClick={() => onOpenSidebar('polyphones')}
          >
            <span className="mp-ribbon-icon-wrap">
              <LocalPluginSvg svg={polyphoneCheckSvg} size={22} />
              {polyphoneCount > 0 && (
                <span className="mp-ribbon-badge" aria-label={`检测到 ${polyphoneCount} 处多音字`}>
                  {polyphoneCount > 99 ? '99+' : polyphoneCount}
                </span>
              )}
            </span>
            <span>多音字校对</span>
          </button>

          <div className="ribbon-stack">
            <div className="ribbon-row">
              <button
                type="button"
                className="ribbon-sm-btn ipa-ctrl-noblur"
                title="在右侧栏打开自定义词典覆写与进阶语音学细项"
                onMouseDown={preventBlur}
                onClick={() => onOpenSidebar('dict')}
              >
                <LocalPluginSvg svg={customDictSvg} size={14} />
                <span>词典与高级</span>
                {customDictCount > 0 && (
                  <span className="ribbon-count-pill">{customDictCount}</span>
                )}
              </button>
            </div>
          </div>
        </div>
        <div className="ribbon-group-label">校对与词典</div>
      </div>
    </>
  );
};
