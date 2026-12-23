import type { BookIndexModel } from '../model/book-index/model.js';

export async function runAssistantIndexAction(model: BookIndexModel, action: string, args: Record<string, unknown>, pageCount: number) {
  const mode = () => model.mode;
  if (action === 'viewer.index_filter') {
    if (typeof args.query !== 'string') throw new Error('Invalid index filter.');
    model.setFilter(args.query);
    return { filter: model.filter, mode: model.mode };
  }
  if (model.pending || model.mode !== 'view') throw new Error('The book index is already being edited.');
  await model.load();
  if (model.pending || model.error) throw new Error('The book index could not be loaded.');
  if (typeof args.text !== 'string' || !args.text.trim()) throw new Error('The index source text is required.');
  model.edit();
  if (typeof args.firstPdfPage === 'number') model.setFirstPdfPage(String(args.firstPdfPage));
  model.importText();
  model.setRawText(args.text);
  model.organize();
  if (model.error || mode() !== 'edit') throw new Error('The index text could not be organized.');
  const review = [...model.review];
  const entries = [...model.draft];
  if (args.save === true) {
    await model.save(pageCount);
    if (model.error || mode() !== 'view') throw new Error('The imported index was not saved.');
  }
  return { mode: mode(), saved: args.save === true, entries, review, firstPdfPage: mode() === 'view' ? model.savedIndex.firstPdfPage : model.getDraftFirstPdfPage(pageCount) };
}
