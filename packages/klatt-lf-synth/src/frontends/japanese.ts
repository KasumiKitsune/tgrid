/**
 * klatt-lf-synth — Japanese Phonetics Frontend & Ground-Truth Compiler Entrypoint
 *
 * Pedagogical presets and practice quiz banks live in `src/presets/japanese.ts`
 * (`klatt-lf-synth/presets/japanese`); only their TypeScript interfaces are
 * re-exported here as zero-cost type exports.
 */

export * from './japanese/index.js';

export type {
  JapanesePresetItem,
  JapanesePresetGroup,
  JapanesePracticeQuizItem,
} from '../presets/japanese.js';
