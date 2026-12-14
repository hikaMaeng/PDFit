import type { ComicAiSet } from './education.js';
import type { ComicLlmStage, ComicProductionStage } from './index.js';
import { isBookPreface } from '../../outlines/preface.js';

export type StudyBatchSectionPriority = 'body' | 'overview' | 'supplement';
export type StudyBatchRetryStage = ComicLlmStage | ComicProductionStage | 'lettering' | 'unknown';

const SUPPLEMENT_TITLE = /^(?:(?:(?:지은이|저자|글쓴이|옮긴이|역자|번역자)(?:\s*[,，·와과/&]\s*(?:지은이|저자|글쓴이|옮긴이|역자|번역자))*)(?:\s*소개|(?:의)?\s*(?:말|머리말|머릿말|서문))|(?:베타\s*리더|독자|추천인)(?:의)?\s*(?:후기|추천의\s*글)|감사(?:의)?\s*(?:말|글)|감사말|추천사|차례|목차|판권|표지|찾아\s*보기|색인|참고\s*문헌|참고\s*자료|부록|about\s+the\s+(?:authors?|translators?)|authors?|translators?|acknowledg(?:e)?ments?|table\s+of\s+contents|copyright|credits|index|references|bibliography|appendix)$/iu;

export function isStudyBatchSupplement(title: string): boolean {
  const heading = title.normalize('NFKC').trim().replace(/[.:：。]+$/, '').trimEnd();
  if (SUPPLEMENT_TITLE.test(heading)) return true;
  if (!isBookPreface(heading)) return false;
  // Book context uses prefix matching. In the queue a qualified title such as
  // "Introduction to Transformers" is eligible as instructional content.
  for (const separator of heading.matchAll(/[\s.:：]+(?=\S)/g)) {
    if (isBookPreface(heading.slice(0, separator.index))) return false;
  }
  return true;
}

export interface StudyBatchSection {
  key: string;
  title: string;
  priority?: StudyBatchSectionPriority;
  state: 'pending' | 'waiting' | 'done' | 'failed';
  jobId?: string;
  detail?: string;
  attempts?: number;
  retryStages?: StudyBatchRetryStage[];
  startedAt?: number;
  finishedAt?: number;
  retry?: boolean;
  refreshSource?: boolean;
  checkAfter?: number;
  connectionFailures?: number;
}

export interface StudyBatchBook {
  folder: string;
  filename: string;
  stage: 'ocr' | 'outline' | 'comic' | 'done' | 'failed';
  failedStage?: 'ocr' | 'outline';
  detail?: string;
  done?: number;
  total?: number;
  sections?: StudyBatchSection[];
  startedAt?: number;
  scannedAt?: number;
  outlinedAt?: number;
  checked?: boolean;
  checkAfter?: number;
  attempts?: number;
}

export interface StudyBatch {
  id: string;
  tag: string;
  language: string;
  setId: string;
  status: 'running' | 'paused' | 'attention' | 'done';
  pauseReason?: 'storage';
  updatedAt: number;
  books: StudyBatchBook[];
}

export type StudyBatchResponse = { sets: ComicAiSet[]; batch: StudyBatch | null };
