import { commentKey, isCommentCreate, wantsDiagram } from './commentDiagram.js';
import { actionFor, commentIdPattern } from '../common/actions.js';
import { isRecord, type Bot2Command } from '../common/protocol/bot2/index.js';
import { attemptKey, unfinished } from './reconcile.js';
import type { RunState } from './types.js';

type Step = RunState['turn']['steps'][number];

function settle(state: RunState, step: Step, reason: Step['recovered'] = 'retry') {
  step.recovered = reason;
  if (!state.recoveredSteps.includes(step.id)) state.recoveredSteps.push(step.id);
}

// A schema rejection has no side effect. Only a successful correction on the same target can settle it.
function target(action: string, args: Record<string, unknown>) {
  return JSON.stringify([action, args.folder, args.filename, args.driveFileId, args.id, args.key, args.mountId, args.fileId]);
}

export function rejected(state: RunState, step: Step, args: Record<string, unknown>) {
  (state.rejectedTargets ??= {})[step.id] = target(step.action, args);
}

export function corrected(state: RunState, action: string, args: Record<string, unknown>, data?: unknown) {
  if (!state.rejectedTargets) return;
  const keys = new Set([target(action, args)]);
  // An abbreviated ID rejected before dispatch is resolved only by evidence
  // for the same book and comment. Never use a prefix to select a write target.
  if (action.startsWith('comments.') && isRecord(data)) {
    const rows = action === 'comments.list' && Array.isArray(data.comments) ? data.comments : [data];
    const ids = rows.flatMap(row => isRecord(row) && typeof row.id === 'string' &&
      new RegExp(commentIdPattern).test(row.id) ? [row.id.slice(0, 8)] : []);
    for (const id of ids) if (ids.indexOf(id) === ids.lastIndexOf(id)) keys.add(target(action, { ...args, id }));
  }
  for (const step of state.turn.steps) {
    if (step.status === 'failed' && keys.has(state.rejectedTargets[step.id])) settle(state, step);
  }
}

export function priorChange(state: RunState, command: Bot2Command) {
  if (command.kind === 'read') return;
  const key = attemptKey(state, command.action, command.args);
  const created = isCommentCreate(command.action) && state.commentWrites?.[commentKey(state, command)];
  const prior = state.turn.steps.find(step => (step.id === created || state.attemptKeys[step.id] === key) && step.status !== 'failed');
  if (prior) return { status: prior.status, previousCommandId: prior.id,
    message: '이미 요청한 작업입니다. 이전 실행 결과를 사용하고 다시 실행하지 마세요.' };
}

export function requiresNewDecision(state: RunState, command: Bot2Command) {
  if (command.kind === 'read') return false;
  // An earlier action in this batch was chosen without seeing its receipt.
  return state.batchStart !== undefined && state.turn.steps.length > state.batchStart;
}

export function reconcileOutline(state: RunState, command: Bot2Command, status: Step['status'], data: unknown) {
  if (command.action === 'outline.align' && status === 'failed' && isRecord(data) && Array.isArray(data.unresolvedEntries)) {
    const keys = [...new Set(data.unresolvedEntries.flatMap(row => isRecord(row) && typeof row.key === 'string' ? [row.key] : []))];
    if (keys.length && keys.length === data.unresolved) {
      state.outlineRepairs = { keys, stepIds: [command.id, ...(state.deferredOutline ? [state.deferredOutline.stepId] : [])] };
    }
  }
  const repair = state.outlineRepairs;
  if (!repair || status !== 'done' || command.action !== 'viewer.outline_set_page' || typeof command.args.page !== 'number') return;
  repair.keys = repair.keys.filter(key => key !== command.args.key);
  if (!repair.keys.length) {
    for (const step of state.turn.steps) if (repair.stepIds.includes(step.id)) settle(state, step);
    delete state.outlineRepairs;
  }
}

export function optionalWeb(question: string) {
  return /(?:필요하?다면|필요[할\s]*시|필요하면|가능하면|선택적으로|if (?:necessary|needed)|optional)[^.!?\n]{0,60}(?:웹|인터넷|덕덕고|web|duckduckgo)/i.test(question);
}

// A supplemental search is settled once it succeeds, or after one correction.
export function webSettled(state: RunState) {
  if (!optionalWeb(state.turn.question)) return false;
  const searches = state.turn.steps.filter(step => step.action === 'search_web');
  return searches.some(step => step.status === 'done') || searches.length >= 2;
}

export function verifiedAnswer(state: RunState, content: string) {
  const { question, steps, artifacts } = state.turn;
  const incomplete = (answer: string) => ({ answer, status: 'incomplete' as const });
  if (!content.trim() && !artifacts.length) return incomplete('모델이 답변이나 결과물을 반환하지 않았습니다.');

  const confirmed = steps.filter(step => step.status === 'done' && ['change', 'viewer', 'job'].includes(actionFor(step.action)?.kind ?? ''));
  const comment = /코멘트|댓글|\bcomments?\b/i;
  const commentRequest = comment.test(question) && /(?:저장|작성|등록|남겨|만들어?|추가|수정|편집|붙여)\s*(?:해|하라|하세요|줘|주세요|주세)|\b(?:save|create|post|add)\b/i.test(question);
  const claimsChange = /(?:저장|추가|작성|삭제|등록|수정|변경|이동|연결|적용)(?:을|를)?\s*(?:했(?:습니다|어요)|하였습니다|됐습니다|되었습니다|완료)|\b(?:I(?:'ve| have)?|successfully)\s+(?:saved|created|deleted|updated|moved|added)\b/i.test(content);
  const savedComment = confirmed.some(step => /^(?:comments\.(?:create|edit|attach_diagram)|drive\.comment_(?:create|edit))$/.test(step.action));
  if (commentRequest && wantsDiagram(question) && !state.diagramSaved) {
    return incomplete(savedComment ? '코멘트 본문은 저장했지만 다이어그램 첨부를 확인하지 못했습니다. 같은 코멘트에 그림만 추가해 주세요.'
      : '다이어그램이 포함된 코멘트 저장을 확인하지 못했습니다.');
  }
  const deletedComment = confirmed.some(step => /^(?:comments\.delete|drive\.comment_delete)$/.test(step.action));
  const unconfirmed = steps.some(step => !step.recovered && step.status !== 'done' && actionFor(step.action)?.kind === 'change');
  if (claimsChange && (!confirmed.length || unconfirmed || (commentRequest || comment.test(content)) && !savedComment && !deletedComment)) {
    return incomplete('요청한 변경을 모두 확인하지 못했습니다. 작업별 실행 결과를 확인해 주세요.');
  }
  if (commentRequest && !savedComment && !state.declinedActions?.some(action => /^(?:comments\.create|drive\.comment_create)$/.test(action))) return incomplete(content + '\n\n코멘트 저장을 확인하지 못했습니다.');

  const webFailed = steps.filter(step => step.action === 'search_web' && step.status === 'failed' && !step.recovered);
  const optional = optionalWeb(question);
  let answer = content;
  if (webFailed.length && optional && content.trim()) {
    for (const step of webFailed) settle(state, step, 'optional');
    if (!steps.some(step => step.action === 'search_web' && step.status === 'done')) {
      answer += state.rejectedTargets?.[webFailed.at(-1)!.id]
        ? '\n\n이번 질문에서 공개 검색어를 고르지 못해 웹으로 자료를 확인하지 못했습니다.'
        : '\n\n보조 웹 검색을 마치지 못했습니다. ' + (webFailed.at(-1)?.message ?? '');
    }
  }
  return { answer, status: unfinished(state) ? 'incomplete' as const : 'complete' as const };
}
