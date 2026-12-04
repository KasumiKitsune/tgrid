export interface PolyphoneCandidateOption {
  num: string;
  marked: string;
}

export type UtteranceItemKind = 'hanzi' | 'pause' | 'pinyin' | 'number';

export interface UtteranceResolvedItem {
  index: number;
  kind: UtteranceItemKind;
  char: string;
  pinyinNum: string;
  pinyinMarked: string;
  defaultNum: string;
  candidates: PolyphoneCandidateOption[];
  isPolyphone: boolean;
  overridden: boolean;
}

export interface UtteranceResolution {
  raw: string;
  hasHanzi: boolean;
  displayText: string;
  pinyin: string;
  markedPinyin: string;
  hanziCount: number;
  polyphoneCount: number;
  items: UtteranceResolvedItem[];
}

export type PolyphoneOverrideInput =
  | Readonly<Record<string | number, string>>
  | ReadonlyMap<number | string, string>;

export declare function containsHanzi(input: string): boolean;

export declare function resolveUtteranceInput(
  rawInput: string,
  polyphoneOverrides?: PolyphoneOverrideInput
): UtteranceResolution;

export declare function installHanziResolver(): void;
