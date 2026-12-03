import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BULK_DROP_MAX_INDIVIDUAL_TABS,
  WEBKIT_DIR_SCAN_MAX_ENTRIES,
  analyzeDropIntake,
  classifyExtension,
  entriesFromDroppedPaths,
  formatFileSizeShort,
  isCorpusEligibleFileName,
  pairPriorityForAudio,
  readWebKitDirTopLevelFiles
} from '../src/utils/dropIntake.ts';

function makeFileEntry(name, opts = {}) {
  const dir = opts.parentDir ?? 'C:\\Corpus\\Session1';
  const path = opts.path === undefined ? `${dir}\\${name}` : opts.path;
  return {
    id: opts.id ?? `entry_${name}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    isDir: false,
    size: opts.size ?? 1024,
    path,
    parentDir: path ? dir : null,
    file: opts.file ?? null
  };
}

function makeDirEntry(name, path = `C:\\Corpus\\${name}`) {
  return {
    id: `dir_${name}`,
    name,
    isDir: true,
    size: 0,
    path,
    parentDir: 'C:\\Corpus'
  };
}

test('dropIntake: extension classification ignores dotfiles and unsupported extensions', () => {
  assert.equal(classifyExtension('001.TextGrid'), 'doc');
  assert.equal(classifyExtension('demo.Collection'), 'doc');
  assert.equal(classifyExtension('sample.WAV'), 'audio');
  assert.equal(classifyExtension('clip.m4a'), 'audio');
  assert.equal(classifyExtension('clip.opus'), 'audio');
  assert.equal(classifyExtension('report.pdf'), 'unsupported');
  assert.equal(classifyExtension('script.praat'), 'unsupported');
  assert.equal(classifyExtension('.DS_Store'), 'unsupported');
  assert.equal(classifyExtension('Thumbs.db'), 'unsupported');
});

test('dropIntake: single folder, single audio, and single paired TextGrid+wav pass directly', () => {
  // 1. 单个文件夹直通，且仅直接拖入目录本身时生成 tauri-dir 词表推荐
  const singleDir = analyzeDropIntake([makeDirEntry('WordListA')]);
  assert.equal(singleDir.decision, 'direct');
  assert.equal(singleDir.directories.length, 1);
  assert.equal(singleDir.estimatedNewTabs, 1);
  assert.ok(singleDir.corpusRecommendation);
  assert.equal(singleDir.corpusRecommendation.mode, 'tauri-dir');
  assert.equal(singleDir.corpusRecommendation.dirPath, 'C:\\Corpus\\WordListA');

  // 2. 单个音频直通（挂载当前页，不新增标签）
  const singleAudio = analyzeDropIntake([makeFileEntry('001.wav', { size: 48000 })]);
  assert.equal(singleAudio.decision, 'direct');
  assert.equal(singleAudio.standaloneAudioCount, 1);
  assert.equal(singleAudio.estimatedNewTabs, 0);

  // 3. 1 对同名 TextGrid + wav 自动配对合入 1 个标签页直通
  const singlePair = analyzeDropIntake([
    makeFileEntry('001_ba.TextGrid'),
    makeFileEntry('001_ba.WAV', { size: 64000 })
  ]);
  assert.equal(singlePair.decision, 'direct');
  assert.equal(singlePair.pairedCount, 1);
  assert.equal(singlePair.standaloneDocCount, 0);
  assert.equal(singlePair.standaloneAudioCount, 0);
  assert.equal(singlePair.estimatedNewTabs, 1);
  assert.equal(singlePair.openUnits[0].kind, 'paired');
});

test('dropIntake: 4 new docs pass directly; 5+ loose docs trigger confirmation WITHOUT scanning parent directory', () => {
  const fourDocs = analyzeDropIntake([
    makeFileEntry('a.TextGrid'),
    makeFileEntry('b.TextGrid'),
    makeFileEntry('c.TextGrid'),
    makeFileEntry('d.TextGrid')
  ]);
  assert.equal(fourDocs.decision, 'direct');
  assert.equal(fourDocs.estimatedNewTabs, 4);

  // 散落文件严禁越权生成 tauri-dir 扫父目录（如 ~/Downloads）
  const downloadsDir = '/Users/linguist/Downloads';
  const loosePairsFromDownloads = [];
  for (let i = 1; i <= 5; i++) {
    loosePairsFromDownloads.push(
      makeFileEntry(`0${i}.TextGrid`, {
        parentDir: downloadsDir,
        path: `${downloadsDir}/0${i}.TextGrid`
      })
    );
    loosePairsFromDownloads.push(
      makeFileEntry(`0${i}.wav`, {
        parentDir: downloadsDir,
        path: `${downloadsDir}/0${i}.wav`
      })
    );
  }
  const fivePairs = analyzeDropIntake(loosePairsFromDownloads);
  assert.equal(fivePairs.decision, 'confirm');
  assert.equal(fivePairs.estimatedNewTabs, 5);
  assert.ok(fivePairs.corpusRecommendation);
  assert.notEqual(fivePairs.corpusRecommendation.mode, 'tauri-dir');
  assert.equal(fivePairs.corpusRecommendation.mode, 'web-files');
  assert.equal(fivePairs.corpusRecommendation.files.length, 10);
  assert.equal(fivePairs.corpusRecommendation.itemCount, 5);
  assert.deepEqual(fivePairs.corpusRecommendation.filePaths?.length, 10);
});

test('dropIntake: multiple standalone audios trigger confirmation and build selected-files corpus without parent dir scan', () => {
  const multiAudio = analyzeDropIntake([
    makeFileEntry('001.wav'),
    makeFileEntry('002.wav'),
    makeFileEntry('003.wav')
  ]);
  assert.equal(multiAudio.decision, 'confirm');
  assert.equal(multiAudio.standaloneAudioCount, 3);
  assert.equal(multiAudio.estimatedNewTabs, 3);
  assert.ok(multiAudio.corpusRecommendation);
  assert.equal(multiAudio.corpusRecommendation.mode, 'web-files');
  assert.equal(multiAudio.corpusRecommendation.files.length, 3);
  assert.equal(multiAudio.corpusRecommendation.itemCount, 3);
});

test('dropIntake: web paired batch recommends web-files corpus mode', () => {
  const fakeFile = (name) => ({ name, size: 1200, lastModified: 1000 });
  const entries = [];
  for (let i = 1; i <= 6; i++) {
    const tg = fakeFile(`00${i}.TextGrid`);
    const wav = fakeFile(`00${i}.wav`);
    entries.push(makeFileEntry(tg.name, { path: null, file: tg }));
    entries.push(makeFileEntry(wav.name, { path: null, file: wav }));
  }
  const plan = analyzeDropIntake(entries);
  assert.equal(plan.decision, 'confirm');
  assert.equal(plan.pairedCount, 6);
  assert.equal(plan.estimatedNewTabs, 6);
  assert.ok(plan.corpusRecommendation);
  assert.equal(plan.corpusRecommendation.mode, 'web-files');
  assert.equal(plan.corpusRecommendation.files.length, 12);
  assert.equal(plan.corpusRecommendation.itemCount, 6);
});

test('dropIntake: pairs macOS Finder NFD Hangul and tone-marked Pinyin stems with NFC counterparts', () => {
  // Hangul '가': NFD U+1100 U+1161 vs NFC U+AC00
  const hangulPlan = analyzeDropIntake([
    makeFileEntry('01_\u1100\u1161.TextGrid', { parentDir: '/Users/mac/Field\u0301' }),
    makeFileEntry('01_\uAC00.wav', { parentDir: '/Users/mac/Fie\u0301ld'.replace('e\u0301', 'e') ? '/Users/mac/Field\u0301'.normalize('NFC') : '/Users/mac/Field\u0301' })
  ]);
  assert.equal(hangulPlan.pairedCount, 1);
  assert.equal(hangulPlan.standaloneDocCount, 0);
  assert.equal(hangulPlan.standaloneAudioCount, 0);

  // Pinyin 'mǎ': NFC U+01CE vs NFD 'a' + U+030C
  const pinyinPlan = analyzeDropIntake([
    makeFileEntry('02_m\u01CE.TextGrid', { parentDir: '/Users/mac/Session' }),
    makeFileEntry('02_ma\u030C.flac', { parentDir: '/Users/mac/Session' })
  ]);
  assert.equal(pinyinPlan.pairedCount, 1);
  assert.equal(pinyinPlan.openUnits[0].kind, 'paired');
  assert.equal(pinyinPlan.openUnits[0].stem, '02_m\u01CE');
});

test('dropIntake: enforces unified audio priority wav > flac > mp3 > m4a > ogg > aac > opus', () => {
  const ordered = ['a.wav', 'a.flac', 'a.mp3', 'a.m4a', 'a.ogg', 'a.aac', 'a.opus'];
  for (let i = 0; i < ordered.length - 1; i++) {
    assert.ok(
      pairPriorityForAudio(ordered[i]) < pairPriorityForAudio(ordered[i + 1]),
      `expected ${ordered[i]} priority < ${ordered[i + 1]}`
    );
  }

  // Tie-break among ogg / aac / opus when wav/flac/mp3/m4a are absent
  const plan = analyzeDropIntake([
    makeFileEntry('utt01.TextGrid'),
    makeFileEntry('utt01.opus'),
    makeFileEntry('utt01.aac'),
    makeFileEntry('utt01.ogg')
  ]);
  assert.equal(plan.pairedCount, 1);
  assert.equal(plan.openUnits[0].audio?.name, 'utt01.ogg');
  assert.equal(plan.standaloneAudioCount, 2);
});

test('dropIntake: includes .csv/.tsv/.xlsx and .tgrid-project.json in corpusEligibleEntries', () => {
  assert.equal(isCorpusEligibleFileName('wordlist.csv'), true);
  assert.equal(isCorpusEligibleFileName('wordlist.tsv'), true);
  assert.equal(isCorpusEligibleFileName('wordlist.xlsx'), true);
  assert.equal(isCorpusEligibleFileName('.tgrid-project.json'), true);
  assert.equal(isCorpusEligibleFileName('.DS_Store'), false);

  const plan = analyzeDropIntake([
    makeFileEntry('001.wav'),
    makeFileEntry('002.wav'),
    makeFileEntry('prompts.xlsx'),
    makeFileEntry('gloss.tsv'),
    makeFileEntry('speakers.csv'),
    makeFileEntry('.tgrid-project.json')
  ]);
  assert.equal(plan.unsupported.length, 0);
  assert.equal(plan.corpusEligibleEntries.length, 6);
  assert.ok(plan.corpusRecommendation);
  assert.equal(plan.corpusRecommendation.mode, 'web-files');
  assert.equal(plan.corpusRecommendation.files.length, 6);
  assert.equal(plan.corpusRecommendation.itemCount, 2);
});

test('dropIntake: readWebKitDirTopLevelFiles pre-filters extensions before entry.file() and caps at 2500 entries', async () => {
  let irrelevantFileCalls = 0;
  const makeEntry = (name, isRelevant) => ({
    isFile: true,
    isDirectory: false,
    name,
    file(cb) {
      if (!isRelevant) irrelevantFileCalls += 1;
      cb({ name, size: 128, lastModified: 1 });
    }
  });

  const mixedEntries = [
    makeEntry('.DS_Store', false),
    makeEntry('photo.jpg', false),
    makeEntry('archive.zip', false),
    makeEntry('001.wav', true),
    makeEntry('001.TextGrid', true),
    makeEntry('list.xlsx', true),
    makeEntry('.tgrid-project.json', true)
  ];
  let yielded = false;
  const mixedDir = {
    isFile: false,
    isDirectory: true,
    name: 'CorpusDir',
    createReader() {
      return {
        readEntries(cb) {
          if (!yielded) {
            yielded = true;
            cb(mixedEntries);
          } else {
            cb([]);
          }
        }
      };
    }
  };

  const extracted = await readWebKitDirTopLevelFiles(mixedDir);
  assert.equal(irrelevantFileCalls, 0);
  assert.deepEqual(
    extracted.map((f) => f.name),
    ['001.wav', '001.TextGrid', 'list.xlsx', '.tgrid-project.json']
  );

  // Verify 2500-entry circuit breaker on massive directory
  assert.equal(WEBKIT_DIR_SCAN_MAX_ENTRIES, 2500);
  let remaining = 3200;
  let seq = 0;
  const hugeDir = {
    isFile: false,
    isDirectory: true,
    name: 'HugeDir',
    createReader() {
      return {
        readEntries(cb) {
          if (remaining <= 0) {
            cb([]);
            return;
          }
          const take = Math.min(100, remaining);
          remaining -= take;
          const batch = [];
          for (let i = 0; i < take; i++) {
            seq += 1;
            const n = `item_${seq}.wav`;
            batch.push(makeEntry(n, true));
          }
          cb(batch);
        }
      };
    }
  };
  const cappedFiles = await readWebKitDirTopLevelFiles(hugeDir);
  assert.equal(cappedFiles.length, WEBKIT_DIR_SCAN_MAX_ENTRIES);
});

test('dropIntake: deduplicates already-open files and switches directly when all are open', () => {
  const openMap = new Map([
    ['c:/corpus/session1/001.textgrid', 'tab_1'],
    ['c:/corpus/session1/002.textgrid', 'tab_2']
  ]);
  const matcher = {
    findOpenFileTabId: (p) => openMap.get(p.replace(/\\/g, '/').toLowerCase()) ?? null
  };

  const allOpen = analyzeDropIntake(
    [makeFileEntry('001.TextGrid'), makeFileEntry('002.TextGrid')],
    matcher
  );
  assert.equal(allOpen.decision, 'switch-existing');
  assert.equal(allOpen.alreadyOpen.length, 2);
  assert.equal(allOpen.estimatedNewTabs, 0);

  // 混入 2 个已打开 + 3 个新文件 => 预计新增 3 个标签页，直接放行
  const mixed = analyzeDropIntake(
    [
      makeFileEntry('001.TextGrid'),
      makeFileEntry('002.TextGrid'),
      makeFileEntry('003.TextGrid'),
      makeFileEntry('004.TextGrid'),
      makeFileEntry('005.TextGrid')
    ],
    matcher
  );
  assert.equal(mixed.decision, 'direct');
  assert.equal(mixed.alreadyOpen.length, 2);
  assert.equal(mixed.estimatedNewTabs, 3);
});

test('dropIntake: unsupported files only return empty; total raw > 8 with valid triggers confirm', () => {
  const onlyJunk = analyzeDropIntake([
    makeFileEntry('a.pdf'),
    makeFileEntry('b.jpg'),
    makeFileEntry('c.docx')
  ]);
  assert.equal(onlyJunk.decision, 'empty');
  assert.equal(onlyJunk.unsupported.length, 3);

  const manyMixed = analyzeDropIntake([
    makeFileEntry('valid.TextGrid'),
    ...Array.from({ length: 8 }, (_, idx) => makeFileEntry(`photo_${idx}.jpg`))
  ]);
  assert.equal(manyMixed.totalRawCount, 9);
  assert.equal(manyMixed.unsupported.length, 8);
  assert.equal(manyMixed.decision, 'confirm');
});

test('dropIntake: multiple directories trigger confirmation and 20-tab hard cap is flagged', () => {
  const twoDirs = analyzeDropIntake([makeDirEntry('DirA'), makeDirEntry('DirB')]);
  assert.equal(twoDirs.decision, 'confirm');
  assert.equal(twoDirs.directories.length, 2);
  assert.equal(twoDirs.corpusRecommendation, null);

  const manyFiles = analyzeDropIntake(
    Array.from({ length: 26 }, (_, i) => makeFileEntry(`item_${String(i + 1).padStart(2, '0')}.TextGrid`))
  );
  assert.equal(manyFiles.decision, 'confirm');
  assert.equal(manyFiles.selectableNewCount, 26);
  assert.equal(manyFiles.exceedsIndividualCap, true);
  assert.equal(BULK_DROP_MAX_INDIVIDUAL_TABS, 20);
});

test('dropIntake: entriesFromDroppedPaths filters missing paths and deduplicates case-insensitively', () => {
  const entries = entriesFromDroppedPaths([
    {
      path: 'C:\\Data\\001.TextGrid',
      name: '001.TextGrid',
      parentDir: 'C:\\Data',
      isDir: false,
      size: 512,
      exists: true
    },
    {
      path: 'c:/data/001.textgrid',
      name: '001.textgrid',
      parentDir: 'c:/data',
      isDir: false,
      size: 512,
      exists: true
    },
    {
      path: 'C:\\Data\\missing.TextGrid',
      name: 'missing.TextGrid',
      parentDir: 'C:\\Data',
      isDir: false,
      size: 0,
      exists: false
    }
  ]);
  assert.equal(entries.length, 1);
  assert.equal(formatFileSizeShort(512), '512 B');
  assert.equal(formatFileSizeShort(1536), '1.5 KB');
});

test('dropIntake: recognizes .tgstyle.json sidecars and .svg files cleanly', () => {
  assert.equal(classifyExtension('001_ba.tgstyle.json'), 'style');
  assert.equal(classifyExtension('001_ba.TGSTYLE.JSON'), 'style');
  assert.equal(classifyExtension('.tgstyle.json'), 'unsupported');
  assert.equal(classifyExtension('figure.svg'), 'svg');
  assert.equal(classifyExtension('figure.SVG'), 'svg');

  // TextGrid + matching .tgstyle.json pairs into 1 tab without unsupported items
  const pairedStyle = analyzeDropIntake([
    makeFileEntry('001_ba.TextGrid'),
    makeFileEntry('001_ba.tgstyle.json', { size: 512 })
  ]);
  assert.equal(pairedStyle.decision, 'direct');
  assert.equal(pairedStyle.unsupported.length, 0);
  assert.equal(pairedStyle.estimatedNewTabs, 1);
  assert.equal(pairedStyle.openUnits.length, 1);
  assert.equal(pairedStyle.openUnits[0].styleSidecar?.name, '001_ba.tgstyle.json');
  assert.equal(pairedStyle.standaloneStyleFiles.length, 0);

  // Standalone .tgstyle.json passes directly to apply onto current tab (0 new tabs)
  const standaloneStyle = analyzeDropIntake([
    makeFileEntry('theme.tgstyle.json', { size: 640 })
  ]);
  assert.equal(standaloneStyle.decision, 'direct');
  assert.equal(standaloneStyle.unsupported.length, 0);
  assert.equal(standaloneStyle.estimatedNewTabs, 0);
  assert.equal(standaloneStyle.openUnits.length, 0);
  assert.equal(standaloneStyle.standaloneStyleFiles.length, 1);

  // Standalone .svg passes directly as an svg open unit (1 new tab)
  const svgDrop = analyzeDropIntake([
    makeFileEntry('export_fig.svg', { size: 4096 })
  ]);
  assert.equal(svgDrop.decision, 'direct');
  assert.equal(svgDrop.unsupported.length, 0);
  assert.equal(svgDrop.svgCount, 1);
  assert.equal(svgDrop.estimatedNewTabs, 1);
  assert.equal(svgDrop.openUnits[0].kind, 'svg');
});
