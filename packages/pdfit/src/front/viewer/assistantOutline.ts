import { parseBookOutlineEntries } from '../../common/protocol/outlines/index.js';
import { parseOutlineText, type OutlineTextRow } from '../../common/outlines/bookstoreOutline.js';
import { tryReadPdfOutline, type OutlineReader } from './storedOutline.js';
import type { OutlineModel } from './outlineModel.js';

export function assistantOutlineState(model: OutlineModel) {
  return { ...(model.visibleOutline ?? { status: 'unloaded' as const }), pending: model.pending, needsLoad: model.needsLoad,
    mode: model.mode, error: model.error, canSave: model.canSave, retained: model.retained };
}

export async function matchAssistantOutline(read: OutlineReader, value: unknown) {
  const entries = parseBookOutlineEntries(value);
  if (!entries) throw new Error('Invalid outline entries.');
  const imported: OutlineTextRow[] = entries.map(entry => ({ title: entry.title, depth: entry.depth, printed: null,
    index: parseOutlineText(entry.title)[0]?.index ?? '' }));
  const result = await tryReadPdfOutline((signal, observer) => read(signal, observer, imported, true));
  if (result.status !== 'ok') return { ...result, entries };
  // The shared matcher assigns string indices to imported rows.
  const pages = new Map(result.entries.map(entry => [entry.key, entry.page]));
  return { ...result, entries: entries.map((entry, index) => ({ ...entry, page: entry.page ?? pages.get(String(index)) ?? null })) };
}

export async function runAssistantOutlineAction(model: OutlineModel, action: string, args: Record<string, unknown>, pageCount: number) {
  if (action === 'viewer.outline_log') return { ...assistantOutlineState(model), steps: [...model.progress.steps.values()] };
  if (!model.pending && model.needsLoad && model.mode === 'view') await model.load();
  if (action === 'viewer.outline') return assistantOutlineState(model);
  if (model.pending || model.mode !== 'view' || model.needsLoad) throw new Error('The table of contents is being edited or loaded.');
  if (action === 'viewer.outline_regenerate') {
    await model.regenerate();
    return assistantOutlineState(model);
  }
  if (!model.canSave) throw new Error('The document does not support a saved table of contents.');
  if (action === 'viewer.outline_set_page') {
    const page = args.page;
    const key = args.key;
    if (typeof key !== 'string' || page !== null && (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > pageCount)) throw new Error('Invalid outline entry or physical PDF page.');
    const previous = model.result?.status === 'ok' ? model.result.entries.find(entry => entry.key === key) : undefined;
    if (!previous) throw new Error('The outline entry is unavailable.');
    if (previous.page !== page) await model.setEntryPage(key, page as number | null, pageCount);
    if (model.error || model.result?.status !== 'ok' || model.result.entries.find(entry => entry.key === key)?.page !== page) throw new Error('The outline entry was not saved.');
    return assistantOutlineState(model);
  }
  if (action !== 'viewer.outline_import' || typeof args.text !== 'string' || !args.text.trim()) throw new Error('Outline text is required.');
  model.openImport();
  model.setRawText(args.text);
  await model.extract();
  if (model.error || assistantOutlineState(model).mode !== 'review' || model.visibleOutline?.status !== 'ok') throw new Error('No reviewable outline was extracted.');
  if (typeof args.printedPage === 'number' && typeof args.pdfPage === 'number' && model.hasUnlinkedPrintedPages) {
    const offsets = new FormData();
    offsets.set('printed', String(args.printedPage)); offsets.set('physical', String(args.pdfPage));
    model.applyImportOffset(offsets, pageCount);
    if (model.error) throw new Error('The printed-page offset could not be applied.');
  }
  if (args.save === true) {
    model.edit();
    const values = new FormData();
    for (const row of model.draft) {
      if (!row.entry) throw new Error('The extracted outline is incomplete.');
      values.set(`title-${row.id}`, row.entry.title);
      values.set(`page-${row.id}`, row.entry.page === null ? '' : String(row.entry.page));
      values.set(`level-${row.id}`, String(row.entry.depth + 1));
    }
    await model.save(values, pageCount);
    if (model.error || assistantOutlineState(model).mode !== 'view' || model.result?.status !== 'ok') throw new Error('The imported outline was not saved.');
  }
  return assistantOutlineState(model);
}
