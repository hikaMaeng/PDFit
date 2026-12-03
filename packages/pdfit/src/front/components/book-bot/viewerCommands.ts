import type { BookBotImage, BookBotQuestion } from '../../../common/protocol/book-bot/index.js';
import type { ViewerOperation } from '../../../common/protocol/book-bot/operation.js';
import { PDF_PAGE_EDIT_MAX_BYTES, type PdfPageEditOperation } from '../../../common/protocol/pdf-page-edit/index.js';
import { downloadExportFile, exportBaseName, formatDocumentExportMarkdown, loadDocumentExportBundle, originalPdfDownloadUrl } from '../../export/documentExport.js';
import { applyCover, applyLocalCover, restoreCover, type BookCoverSource } from '../../api/covers.js';
import type { OnPageEditSaved, PageEditModel } from '../page-edit/model.js';

export type ViewerCommandInput = {
  images?: readonly BookBotImage[];
  selectedText?: string;
  revision?: string;
};

export type BookBotViewerPort = {
  snapshot(): Pick<BookBotQuestion, 'viewer' | 'selectedText'>;
  execute(operation: ViewerOperation, input: ViewerCommandInput): Promise<boolean>;
};

export type ViewerPanelRequest = Pick<ViewerOperation, 'args'>['args'];

function attachmentFile(input: ViewerCommandInput, index: unknown) {
  const image = typeof index === 'number' ? input.images?.[index - 1] : undefined;
  return image && new File([Uint8Array.from(atob(image.base64), value => value.charCodeAt(0))], image.name, { type: image.mimeType });
}

export async function runPdfDocumentCommand(operation: ViewerOperation, input: ViewerCommandInput, source: {
  url: string; documentId: string; folder: string; filename: string; pageCount: number;
  pageEdit?: { model: PageEditModel; onSaved: OnPageEditSaved };
}) {
  const { args, action } = operation;
  if (action === 'copy') {
    const text = args.text as string | undefined ?? input.selectedText;
    if (!text || !navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  }
  if (action === 'edit') {
    const editor = source.pageEdit;
    if (!editor || !input.revision || editor.model.getDocumentRevision() !== input.revision || editor.model.saving) return false;
    const image = attachmentFile(input, args.attachment);
    if (args.attachment !== undefined && !image) return false;
    let saved = false;
    await editor.model.save({ page: args.page as number, pageCount: source.pageCount, operation: args.operation as PdfPageEditOperation, image },
      (...values) => { saved = true; editor.onSaved(...values); });
    return saved;
  }
  if (action === 'set_cover') {
    const title = args.title as string | undefined ?? source.filename;
    if (typeof args.imageUrl === 'string' && args.source) {
      await applyCover(source.folder, source.filename, { imageUrl: args.imageUrl, source: args.source as BookCoverSource, title, pageUrl: '', score: 0 });
    } else {
      const file = attachmentFile(input, args.attachment);
      if (!file) return false;
      await applyLocalCover(source.folder, source.filename, file, 'upload', title);
    }
    return true;
  }
  if (action === 'restore_cover') {
    await restoreCover(source.folder, source.filename);
    return true;
  }
  if (action !== 'download') return false;
  const filename = exportBaseName(source.filename);
  if (args.format === 'json' || args.format === 'markdown') {
    const bundle = await loadDocumentExportBundle({ ...source, documentId: source.documentId });
    if (args.format === 'json') downloadExportFile(filename + '.json', JSON.stringify(bundle, null, 2), 'application/json;charset=utf-8');
    else downloadExportFile(filename + '.md', formatDocumentExportMarkdown(bundle), 'text/markdown;charset=utf-8');
    return true;
  }
  if (args.startPage === undefined && args.endPage === undefined) {
    const link = document.createElement('a');
    link.href = originalPdfDownloadUrl(source.url);
    link.download = source.filename;
    link.click();
    return true;
  }
  const response = await fetch(source.url, { cache: 'no-cache' });
  if (!response.ok || Number(response.headers.get('content-length')) > PDF_PAGE_EDIT_MAX_BYTES) return false;
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > PDF_PAGE_EDIT_MAX_BYTES) return false;
  const { PDFDocument } = await import('pdf-lib');
  const inputPdf = await PDFDocument.load(bytes);
  const first = args.startPage as number | undefined ?? 1;
  const last = args.endPage as number | undefined ?? inputPdf.getPageCount();
  if (last > inputPdf.getPageCount() || last < first) return false;
  const output = await PDFDocument.create();
  const pages = await output.copyPages(inputPdf, Array.from({ length: last - first + 1 }, (_, offset) => first - 1 + offset));
  for (const page of pages) output.addPage(page);
  downloadExportFile(filename + '-' + first + '-' + last + '.pdf',
    new Blob([new Uint8Array(await output.save())], { type: 'application/pdf' }));
  return true;
}
