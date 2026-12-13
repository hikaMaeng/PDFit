import { isStudyBatchSupplement, type StudyBatch, type StudyBatchSection } from '../../common/protocol/study-comic/batch.js';
import { defineTask } from '../tasks/taskProtocol.js';

export type Lane = 'prepare' | 'comic';
export type Input = { lane: Lane; batch: StudyBatch | null };
export type Selection = { id: string; book: number; section?: number; inspect?: boolean } | null;

function headingNumber(title: string) {
  const heading = title.normalize('NFKC').trim();
  const chapter = /^(?:chapter\s+(\d+)|(?:제\s*)?(\d+)\s*장)(?=$|[\s.:：])/iu.exec(heading);
  const number = chapter?.[1] ?? chapter?.[2] ?? /^(\d+(?:\.\d+)*)(?:[.)])?(?=$|\s)/u.exec(heading)?.[1];
  return number?.split('.').map(part => part.replace(/^0+(?=\d)/, '')).join('.');
}

function sectionRanks(sections: StudyBatchSection[]) {
  const supplemental = sections.map(item => item.priority === 'supplement' ||
    (item.priority === undefined && isStudyBatchSupplement(item.title)));
  // Existing batches did not store outline depth. Dotted keys and numbered headings
  // supply parent relationships without moving or replacing any saved row.
  const parents = new Set<string>();
  const parentHeadings = new Set<string>();
  const headings = sections.map(item => headingNumber(item.title));
  const addAncestors = (value: string | undefined, target: Set<string>) => {
    if (value === undefined) return;
    for (let at = value.lastIndexOf('.'); at > 0; at = value.lastIndexOf('.', at - 1)) target.add(value.slice(0, at));
  };
  for (const [index, item] of sections.entries()) {
    if (supplemental[index]) continue;
    addAncestors(item.key, parents);
    addAncestors(headings[index], parentHeadings);
  }
  return sections.map((item, index) => {
    if (supplemental[index]) return 2;
    if (item.priority === 'body') return 0;
    const heading = headings[index];
    return item.priority === 'overview' || parents.has(item.key) || (heading !== undefined && parentHeadings.has(heading)) ? 1 : 0;
  });
}

function selectComic(batch: StudyBatch): Selection {
  const { id, books } = batch;
  const ready = books.flatMap((book, index) => book.stage === 'comic' && book.sections?.length
    ? [{ book: index, sections: book.sections }] : []);
  let linked: { book: number; section: number; checkAfter: number } | undefined;
  for (const entry of ready) {
    for (const [section, item] of entry.sections.entries()) {
      if (item.state !== 'waiting' || !item.jobId) continue;
      const checkAfter = item.checkAfter ?? 0;
      if (!linked || checkAfter < linked.checkAfter) linked = { book: entry.book, section, checkAfter };
    }
  }
  if (linked) return { id, book: linked.book, section: linked.section };
  for (const entry of ready) {
    const section = entry.sections.findIndex(item => item.state === 'waiting');
    if (section >= 0) return { id, book: entry.book, section };
  }

  // Explicit single-section recovery should not wait behind every unstarted book.
  for (const entry of ready) {
    const section = entry.sections.findIndex(item => item.state === 'pending' && item.retry && item.jobId && item.retryStages?.length);
    if (section >= 0) return { id, book: entry.book, section };
  }
  const candidates = ready.flatMap(({ book, sections }) => {
    const ranks = sectionRanks(sections);
    let section = -1;
    for (const [index, item] of sections.entries()) {
      if (item.state === 'pending' && (section === -1 || ranks[index]! < ranks[section]!)) section = index;
    }
    if (section === -1) return [];
    const rank = ranks[section]!;
    const supplement = rank === 2;
    const outcomes = sections.filter((item, index) => (ranks[index] === 2) === supplement &&
      (item.state === 'done' || item.state === 'failed'));
    return [{ book, section, rank, supplement, first: !outcomes.some(item => item.state === 'done'),
      lastFinished: outcomes.reduce((latest, item) => Math.max(latest, item.finishedAt ?? 0), 0), outcomes: outcomes.length }];
  });
  candidates.sort((a, b) => Number(a.supplement) - Number(b.supplement) || Number(b.first) - Number(a.first) ||
    a.lastFinished - b.lastFinished || a.outcomes - b.outcomes || a.rank - b.rank || a.book - b.book);
  const next = candidates[0];
  return next ? { id, book: next.book, section: next.section } : null;
}

// Keep preparation independent while the current comic is still being checked.
export function selectNext({ lane, batch }: Input): Selection {
  if (!batch || batch.status !== 'running') return null;
  if (lane === 'comic') return selectComic(batch);
  const ready = batch.books.findIndex(b => b.stage === 'outline');
  if (ready >= 0) return { id: batch.id, book: ready };
  for (const [index, book] of batch.books.entries()) {
    if (book.stage !== 'ocr') continue;
    if ((book.checkAfter ?? 0) > Date.now()) {
      const next = batch.books.findIndex(b => b.stage === 'ocr' && !b.checked && !b.startedAt);
      if (next >= 0) return { id: batch.id, book: next, inspect: true };
    }
    return { id: batch.id, book: index };
  }
  return null;
}
export default defineTask<Input, Selection>({ run: selectNext });
