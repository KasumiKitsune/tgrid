import type { MultilingualGroundTruth } from 'klatt-lf-synth/frontends';
import type { MandarinGroundTruth } from 'klatt-lf-synth/frontends/mandarin';
import type { StyleDocument } from '../../../style/types';

export type PracticeDifficultyLevel = 'L1' | 'L2' | 'L3';

export interface GradeIntervalInput {
  xmin: number;
  xmax: number;
  text?: string;
}

export interface BoundaryMatchRecord {
  refIndex: number;
  refTime: number;
  studentTime: number | null;
  deltaSec: number | null;
  deltaMs: number | null;
  absMs: number | null;
  status: 'strict' | 'pass' | 'warn' | 'missed';
  direction: 'exact' | 'early' | 'late' | 'missed';
  strictThresholdMs?: number;
  passThresholdMs?: number;
  category: string;
  kind: string;
  label: string;
  leftPhone: string;
  rightPhone: string;
  diagnosis: string;
  visualCue: string;
  fixAction: string;
}

export interface ExtraBoundaryInsidePhone {
  label: string;
  role: string;
  xmin: number;
  xmax: number;
  kind: string;
}

export interface ExtraBoundaryRecord {
  time: number;
  nearestRefTime: number | null;
  nearestDeltaMs: number | null;
  insidePhone: ExtraBoundaryInsidePhone | null;
  diagnosis: string;
  visualCue: string;
  fixAction: string;
  shortTag: string;
}

export interface CategoryFeedbackItem {
  category: string;
  title: string;
  count: number;
  matched: number;
  missed: number;
  meanAbsMs: number | null;
  meanBiasMs: number | null;
  status: 'good' | 'ok' | 'warn' | 'miss';
  advice: string;
}

export interface GradeAnnotationResult {
  duration: number;
  level: PracticeDifficultyLevel | null;
  toleranceStrictMs: number;
  tolerancePassMs: number;
  effectiveStrictMs: number;
  effectivePassMs: number;
  baseToleranceStrictMs: number;
  baseTolerancePassMs: number;
  maxMatchWindowMs: number;
  totalRef: number;
  totalStudent: number;
  matchedCount: number;
  missedCount: number;
  extraCount: number;
  strictCount: number;
  passCount: number;
  strictRate: number;
  passRate: number;
  precision: number;
  recall: number;
  f1: number;
  evaluationMode: string;
  meanAbsErrorMs: number;
  meanSignedBiasMs: number;
  score: number;
  stars: number;
  summary: string;
  biasDiagnosis: string | null;
  topMistakeSummary: string | null;
  matches: BoundaryMatchRecord[];
  missedBoundaries: BoundaryMatchRecord[];
  extraBoundaries: ExtraBoundaryRecord[];
  categoryFeedback: CategoryFeedbackItem[];
  studentIntervals: GradeIntervalInput[];
}

export declare function gradeAnnotation(params: {
  studentIntervals: GradeIntervalInput[];
  groundTruth: MultilingualGroundTruth | MandarinGroundTruth;
  toleranceStrict?: number;
  tolerancePass?: number;
  level?: PracticeDifficultyLevel | string;
  speed?: number;
  lang?: string;
}): GradeAnnotationResult;

export declare function buildDiffIntervals(
  gradeResult: GradeAnnotationResult
): Array<{ xmin: number; xmax: number; text: string }>;

export declare function buildGradingOverlayStyle(
  prevStyle: StyleDocument | null | undefined,
  studentTierIdx: number,
  gtTierIdx: number,
  diffTierIdx: number | null | undefined,
  gradeResult: GradeAnnotationResult,
  options?: {
    studentTierName?: string;
    gtTierName?: string;
    diffTierName?: string;
    warnBoundaryMs?: number;
    studentIntervals?: GradeIntervalInput[];
  }
): StyleDocument;
