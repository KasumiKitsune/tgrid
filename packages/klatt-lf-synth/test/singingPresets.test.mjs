import test from 'node:test';
import assert from 'node:assert/strict';

import { clearHanziResolver } from 'klatt-lf-synth/frontends';
import {
  MANDARIN_SINGING_PRESETS,
  JAPANESE_SINGING_PRESETS,
  ENGLISH_SINGING_PRESETS,
  SINGING_PRESETS,
  SINGING_PRESETS_BY_LANG,
  SINGING_PRESET_GROUPS,
  getSingingPresets,
  getSingingPresetById,
} from 'klatt-lf-synth/presets/singing';
import * as presetsRoot from 'klatt-lf-synth/presets';
import {
  parseSingingDsl,
  compileSingingScore,
  sing,
} from 'klatt-lf-synth/singing';

test('klatt-lf-synth/presets/singing metadata, immutability, lookup helpers, and 6-voice coverage', () => {
  // Re-export parity with klatt-lf-synth/presets
  assert.equal(presetsRoot.SINGING_PRESETS, SINGING_PRESETS);
  assert.equal(presetsRoot.MANDARIN_SINGING_PRESETS, MANDARIN_SINGING_PRESETS);
  assert.equal(presetsRoot.JAPANESE_SINGING_PRESETS, JAPANESE_SINGING_PRESETS);
  assert.equal(presetsRoot.ENGLISH_SINGING_PRESETS, ENGLISH_SINGING_PRESETS);
  assert.equal(presetsRoot.SINGING_PRESETS_BY_LANG, SINGING_PRESETS_BY_LANG);
  assert.equal(presetsRoot.SINGING_PRESET_GROUPS, SINGING_PRESET_GROUPS);
  assert.equal(presetsRoot.getSingingPresets, getSingingPresets);
  assert.equal(presetsRoot.getSingingPresetById, getSingingPresetById);

  // Counts & language partitioning
  assert.equal(MANDARIN_SINGING_PRESETS.length, 5);
  assert.equal(JAPANESE_SINGING_PRESETS.length, 3);
  assert.equal(ENGLISH_SINGING_PRESETS.length, 3);
  assert.equal(SINGING_PRESETS.length, 11);
  assert.equal(SINGING_PRESET_GROUPS.length, 3);

  // Lookup helper behavior
  assert.equal(getSingingPresets(), SINGING_PRESETS);
  assert.equal(getSingingPresets('all'), SINGING_PRESETS);
  assert.equal(getSingingPresets(null), SINGING_PRESETS);
  assert.equal(getSingingPresets('zh'), MANDARIN_SINGING_PRESETS);
  assert.equal(getSingingPresets('zh-CN'), MANDARIN_SINGING_PRESETS);
  assert.equal(getSingingPresets('ja'), JAPANESE_SINGING_PRESETS);
  assert.equal(getSingingPresets('en'), ENGLISH_SINGING_PRESETS);
  assert.equal(getSingingPresets('fr').length, 0);

  // Deep freeze & unique IDs
  assert.equal(Object.isFrozen(SINGING_PRESETS), true);
  assert.equal(Object.isFrozen(SINGING_PRESETS_BY_LANG), true);
  assert.equal(Object.isFrozen(SINGING_PRESET_GROUPS), true);

  const ids = new Set();
  const voices = new Set();
  const styles = new Set();
  const categories = new Set();

  for (const item of SINGING_PRESETS) {
    assert.equal(Object.isFrozen(item), true, `Preset ${item.id} must be frozen`);
    assert.equal(Object.isFrozen(item.highlights), true, `Preset ${item.id} highlights must be frozen`);
    assert.ok(item.highlights.length >= 2, `Preset ${item.id} must list acoustic highlights`);
    assert.equal(ids.has(item.id), false, `Duplicate preset id: ${item.id}`);
    ids.add(item.id);
    voices.add(item.voice);
    styles.add(item.style);
    categories.add(item.category);

    assert.equal(getSingingPresetById(item.id), item);
    assert.ok(item.title.length > 0);
    assert.ok(item.subtitle.length > 0);
    assert.ok(item.description.length > 10);
    assert.ok(item.lyricsPreview.length > 4);
    assert.ok(item.bpm >= 50 && item.bpm <= 180);
  }

  assert.equal(getSingingPresetById('non_existent_id'), undefined);
  assert.equal(getSingingPresetById(''), undefined);

  // Must cover all 6 built-in biomechanical vocal-tract profiles, 3 styles, and 4 categories
  assert.deepEqual(
    [...voices].sort(),
    ['female', 'female_bright', 'female_warm', 'male', 'male_bright', 'male_deep']
  );
  assert.deepEqual([...styles].sort(), ['ballad', 'classical', 'pop']);
  assert.deepEqual([...categories].sort(), ['ballad', 'classical', 'folk', 'pop']);
});

test('All 11 trilingual singing presets compile, align monotonically, and synthesize clean studio audio', () => {
  // Validate zero-dependency Hanzi resolution without external pinyin-pro
  clearHanziResolver();

  for (const item of SINGING_PRESETS) {
    const parsed = parseSingingDsl(item.dsl);
    assert.equal(parsed.bpm, item.bpm, `${item.id}: DSL @bpm must match preset metadata`);
    assert.equal(parsed.lang, item.lang, `${item.id}: DSL @lang must match preset metadata`);
    assert.equal(parsed.voice, item.voice, `${item.id}: DSL @voice must match preset metadata`);
    assert.equal(parsed.style, item.style, `${item.id}: DSL @style must match preset metadata`);
    if (item.toneMode) {
      assert.equal(parsed.toneMode, item.toneMode, `${item.id}: DSL @tonemode must match preset metadata`);
    }
    assert.ok(parsed.notes.length >= 10, `${item.id}: expected >= 10 score notes`);

    const compiled = compileSingingScore(item.dsl, { toneMode: item.toneMode });
    assert.equal(compiled.meta.lang, item.lang);
    assert.equal(compiled.meta.voice, item.voice);
    assert.equal(compiled.meta.style, item.style);
    assert.ok(compiled.meta.pitchedNoteCount >= 10, `${item.id}: expected >= 10 pitched notes`);

    // Ground-Truth syllable & gapless phone timeline checks
    const { duration, syllables, phones } = compiled.groundTruth;
    assert.ok(duration > 8.0 && duration < 40.0, `${item.id}: unexpected duration ${duration}`);
    assert.equal(syllables.length, parsed.notes.length);

    let prevBeat = -1;
    for (const syl of syllables) {
      assert.ok(syl.xmin >= -1e-6 && syl.xmin < syl.xmax, `${item.id}: invalid syllable interval`);
      assert.ok(syl.xmax <= duration + 1e-3, `${item.id}: syllable xmax exceeds duration`);
      assert.ok(syl.beatTime > prevBeat, `${item.id}: beatTime must be strictly monotonic`);
      if (!syl.isRest) {
        assert.ok(syl.midi !== null && syl.midi >= 36 && syl.midi <= 88, `${item.id}: MIDI out of vocal range`);
        assert.ok(syl.f0Hz > 65 && syl.f0Hz < 1200, `${item.id}: invalid f0Hz`);
      }
      prevBeat = syl.beatTime;
    }

    assert.ok(phones.length >= syllables.length, `${item.id}: expected phone intervals`);
    assert.ok(Math.abs(phones[0].xmin) < 1e-4, `${item.id}: phones must start at t=0`);
    assert.ok(
      Math.abs(phones[phones.length - 1].xmax - duration) < 1e-3,
      `${item.id}: phones must end at groundTruth.duration`
    );
    for (let i = 0; i < phones.length; i++) {
      const p = phones[i];
      assert.ok(p.xmax > p.xmin, `${item.id}: phone[${i}] "${p.text}" must have positive duration`);
      if (i > 0) {
        assert.ok(
          Math.abs(p.xmin - phones[i - 1].xmax) < 1e-4,
          `${item.id}: phone boundary gap at index ${i}`
        );
      }
    }

    // End-to-end 24 kHz physical waveform synthesis checks
    const rendered = sing(item.dsl, { sampleRate: 24000, toneMode: item.toneMode });
    assert.equal(rendered.sampleRate, 24000);
    assert.ok(rendered.pcm.length > 24000 * 8);

    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < rendered.pcm.length; i++) {
      const s = rendered.pcm[i];
      assert.ok(Number.isFinite(s), `${item.id}: non-finite sample at ${i}`);
      const a = Math.abs(s);
      if (a > peak) peak = a;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / rendered.pcm.length);
    assert.ok(peak > 0.25 && peak < 1.0, `${item.id}: expected unclipped peak in (0.25, 1.0), got ${peak}`);
    assert.ok(rms > 0.06 && rms < 0.45, `${item.id}: expected healthy RMS in (0.06, 0.45), got ${rms}`);
  }

  // Targeted linguistic feature verification on key presets
  const songbie = compileSingingScore(getSingingPresetById('zh_songbie').dsl);
  const songbieSyls = songbie.groundTruth.syllables.filter((s) => !s.isRest);
  assert.equal(songbieSyls[0].phonetic, 'cháng', '送别 "长 - 亭" must disambiguate 长 as cháng across melisma');
  assert.equal(songbieSyls[2].phonetic, 'tíng');

  const huaer = compileSingingScore(getSingingPresetById('zh_huaer_jianpu').dsl);
  const huaerSyls = huaer.groundTruth.syllables.filter((s) => !s.isRest);
  assert.equal(huaerSyls[1].midi, 65, '@key F4 degree 1 must compile to F4 (MIDI 65)');
  assert.equal(huaerSyls[1].phonetic, 'huār', '花儿 must resolve to erhua huār');
  assert.ok(
    huaerSyls.some((s) => s.text === '着' && s.phonetic === 'zhe'),
    '唱着歌 must disambiguate 着 to neutral-tone zhe'
  );

  const ogawa = compileSingingScore(getSingingPresetById('ja_haru_no_ogawa').dsl);
  assert.ok(
    ogawa.groundTruth.phones.some((p) => p.text === 'ŋ'),
    '春の小川 "れんげ" must assimilate moraic ん to velar [ŋ] before [g]'
  );

  const auld = compileSingingScore(getSingingPresetById('en_auld_lang_syne').dsl);
  assert.ok(
    auld.groundTruth.events.some((e) => e.kind === '连诵'),
    'Auld Lang Syne must trigger cross-beat English liaison'
  );
});
