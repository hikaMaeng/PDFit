import type { Bot2Command } from '../common/protocol/bot2/index.js';
import { attemptKey } from './reconcile.js';
import type { RunState } from './types.js';

export const isCommentCreate = (action: string) => action === 'comments.create' || action === 'drive.comment_create';
export const wantsDiagram = (question: string) => /다이어그램|개념도|흐름도|\bdiagram\b|flowchart/i.test(question)
  && !/(?:다이어그램|개념도|흐름도)(?:은|을|는)?\s*(?:없이|제외|빼|넣지)|(?:without|no)\s+(?:a\s+)?diagram/i.test(question);

// A literal diagram supplied by the reader needs no document retrieval. Keep the
// normal search path for requests that also need a source, a page or a summary.
export function suppliedDiagram(question: string) {
  return wantsDiagram(question) && /코멘트|댓글|comments?/i.test(question) && /→|->|⇒/.test(question)
    && /본문에|본문으로|문구|그대로|노드|nodes?|literal/i.test(question)
    && /만들어|작성해|등록해|저장해|남겨|추가해|붙여|create|save|append/i.test(question)
    && !/하지|말고|금지|하지마|하지 마|하지말|하지 말|do not|don't/i.test(question)
    && !/찾아|검색|조회|목차|요약|근거|참고|바탕|기반|설명|분석|인용|페이지|쪽|내용을|search|look up|based on|summar|cite|from the book/i.test(question);
}

export const contentLookups = new Set(['search_library', 'search_book', 'search_web', 'library.book_content',
  'library.find_content', 'library.search', 'viewer.outline', 'outline.stored', 'ocr.read', 'ocr.read_pages']);

// Adding an image or spelling out the current book must not create a second copy.
export function commentKey(state: RunState, { action, args }: Bot2Command) {
  const book = state.context.book;
  return attemptKey(state, action, { folder: args.mountId ?? args.folder ?? book?.folder,
    filename: args.filename ?? book?.filename, fileId: args.fileId ?? args.driveFileId ?? book?.driveFileId,
    body: String(args.body).trim(), quiz: args.quiz, pages: Array.isArray(args.referencePages)
      ? [...new Set(args.referencePages)].sort() : [] });
}

export function bindComment(state: RunState, command: Bot2Command): string | undefined {
  const { action, args } = command;
  const attach = action === 'comments.attach_diagram';
  if (!attach && !isCommentCreate(action) && action !== 'comments.edit' && action !== 'drive.comment_edit') return;
  const diagrams = state.turn.artifacts.filter(item => item.kind === 'diagram');
  const requested = wantsDiagram(state.turn.question);
  const current = diagrams.at(-1);
  if (isCommentCreate(action) && /(?:마지막|방금|기존|직전|이전|해당|그)\s*(?:작성한\s*)?(?:코멘트|댓글)에|(?:last|existing|previous) comment/i.test(state.turn.question)) {
    return '기존 코멘트를 수정할 때는 새로 만들지 마세요. comments.list로 ID를 확인하고 comments.attach_diagram 또는 comments.edit를 사용하세요.';
  }
  if (!attach && !args.attachments && typeof args.body === 'string' && args.diagramId === undefined &&
      /마크다운|markdown/i.test(state.turn.question) && /→|←|⇒|->|[│├└]/.test(args.body)) return;
  const missing = Array.isArray(args.attachments) && args.attachments.some(i => Number(i) > (state.turn.images?.length ?? 0));
  if (missing) {
    if (!state.turn.images?.length && requested && current && args.attachments instanceof Array &&
        args.attachments.length === 1 && args.attachments[0] === 1) delete args.attachments;
    else return '독자가 올린 이미지 번호가 없습니다. 다이어그램은 diagramId로 지정하세요. 저장하지 않았습니다.';
  }
  if (!attach && args.diagramId === undefined && !requested) return;
  const selected = args.diagramId && args.diagramId !== 'latest'
    ? [...diagrams, state.previousDiagram].find(item => item?.id === args.diagramId)
    : current ?? (args.diagramId === 'latest' || attach ? state.previousDiagram : undefined);
  if (!selected) return '먼저 create_diagram을 호출하고 반환된 artifactId를 diagramId로 전달하세요. 저장하지 않았습니다.';
  command.diagram = selected;
  args.diagramId = selected.id;
}
