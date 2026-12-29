import { isRecord, type Bot2Context, type Bot2ReceiptStatus } from '../common/protocol/bot2/index.js';

export type DirectOperation = {
  kind: 'outline-read' | 'viewer-read' | 'outline-align' | 'read-aloud';
  lastCount?: number;
  actions: { action: string; args: Record<string, unknown> }[];
  results: { action: string; status: Bot2ReceiptStatus; data?: unknown; message?: string }[];
};

// These operations have exact, structured answers from the current viewer. Do not route
// interpretation, compound instructions, or uncertain modification requests through this path.
export function requestsOutlineChange(text: string): boolean {
  // Only an affirmative command can enter the automatic save / scan path.
  return !/하지\s*마|하지\s*말|말아|아니|않아\s*(?:도|줘)|마세요|가능|여부|될지|될까|되나|하면|어떻|방법|설명|가정|예시|인용|질문|[?？]/.test(text)
    && /(?:연결|링크|매핑)\s*(?:하라|하세요|해(?:\s*(?:줘|주세요|주십시오|줄래))?|부탁(?:해|합니다)?)[.!。\s]*$/.test(text);
}

export function directOperation(question: string, context: Bot2Context): DirectOperation | undefined {
  if (context.surface !== 'viewer' || !context.book) return undefined;
  const text = question.normalize('NFKC').trim();
  if (/달력|캘린더|(?:독서|학습|읽기)\s*계획/.test(text)) return undefined;
  if (!/[가-힣]/.test(text) || /요약|설명|분석|비교|의견|토론|퀴즈|아이디어|다이어그램|이미지|낭독|번역|추천|그려|만들|방법|어떻게|왜|가능한지|다른\s*책|외부|웹\s*검색/.test(text)) return undefined;
  if (/^(?:현재|지금)\s*(?:PDF\s*)?(?:페이지|쪽)(?:를|을)?\s*읽어\s*(?:줘|주세요)[.!]*$/i.test(text)) {
    return { kind: 'read-aloud', actions: [{ action: 'viewer.speech_control', args: { operation: 'play' } }], results: [] };
  }
  const tail = /^(?:현재\s*)?목차(?:에서|의)?\s*마지막\s*(\d+)\s*개\s*(?:항목|제목)?(?:을|를|만)?\s*(?:알려|보여)\s*(?:줘|주세요)[.!]*$/.exec(text);
  if (tail && Number(tail[1]) > 0 && Number(tail[1]) <= 100) {
    return { kind: 'outline-read', lastCount: Number(tail[1]), actions: [{ action: 'viewer.outline', args: { offset: 0, limit: 1 } }], results: [] };
  }
  const hasOutline = /목\s*차/.test(text);
  const hasRead = /조회|읽고|읽어|알려|확인|몇\s*개|몇\s*쪽|몇\s*페이지|보여|개수|항목\s*수/.test(text);
  const readOnly = /조회만|읽기\s*전용|(?:연결|수정|변경|저장|삭제|편집)하지\s*(?:말|마|않)/.test(text);
  const align = /(?:페이지|PDF\s*쪽|쪽수|목적지).{0,30}(?:연결하라|연결해|연결\s*해|연결\s*부탁|링크해|매핑해)|목차.{0,18}(?:연결하라|연결해|연결\s*해|링크해)/.test(text);
  const restricted = /(?:첫|처음|마지막)\s*(?:\d+|한|두|세|네|다섯)|\d+\s*(?:번째|번|장|절|항목)|\d+\s*개\s*(?:항목|제목)?\s*만|(?:항목|제목|절|장)\s*하나만|\d+(?:\.\d+)+\s*절|제\s*\d+\s*장|선택한|특정|지정한|일부/.test(text);
  if (hasOutline && align && requestsOutlineChange(text) && !readOnly && !restricted && !/삭제|초기화|파일\s*편집|코멘트|주석/.test(text)) {
    return { kind: 'outline-align', actions: [{ action: 'outline.align', args: {} }], results: [] };
  }
  // Only remove explicit negative clauses. An affirmative request to change a document
  // must remain with the language model and its action validation.
  const positive = text.replace(/(?:목차나?\s*|책(?:을|이나)?\s*|문서(?:를)?\s*)*(?:연결|수정|변경|저장|삭제|편집)하지\s*(?:마세요|마십시오|말아\s*주세요|말고|않고|않도록)/g, '');
  if (!hasRead || align || /(?:수정|변경|저장|삭제|편집|초기화|재생성|추가|이동|열기|열어|다운로드)\s*(?:해|하라|하세요|해줘|하기|부탁)|공유|주석|코멘트|검색/.test(positive)) return undefined;
  const wantsState = /(?:현재|전체|총)\s*(?:PDF\s*)?(?:페이지|쪽|뷰어\s*상태|페이지\s*수|쪽수)|현재\s*(?:읽기\s*위치|화면)/.test(text);
  const positionOnly = /^(?:지금\s*)?(?:현재|전체|총)\s*(?:PDF\s*)?(?:읽기\s*위치|쪽수?|페이지(?:\s*수)?|뷰어\s*상태)(?:가|를|을|는|만)?\s*(?:(?:몇\s*(?:쪽|페이지))?(?:인지|야|인가요)?)?\s*(?:알려|보여|조회해|확인해)?\s*(?:줘|주세요)?[.!?]*$/i;
  if (!hasOutline) return wantsState && positionOnly.test(text) ? { kind: 'viewer-read', actions: [{ action: 'viewer.state', args: {} }], results: [] } : undefined;
  if (/마지막|끝에서|뒤에서|맨\s*뒤|읽어\s*(?:줘|주세요)|주장|의미|무슨|어떤|찾아/.test(text)) return undefined;
  const range = /(?:제?\s*)(\d+)\s*(?:번째\s*)?(?:부터|에서|[~～\-])\s*(\d+)\s*번째/.exec(text);
  const first = /(?:첫|처음)\s*(\d+)\s*개/.exec(text);
  const single = /(?:제?\s*)(\d+)\s*번째\s*(?:목차|항목|제목)/.exec(text);
  const offset = range ? Number(range[1]) - 1 : single ? Number(single[1]) - 1 : 0;
  const explicit = range ? Number(range[2]) - offset : first ? Number(first[1]) : single ? 1 : undefined;
  const all = /전체\s*목차\s*(?:제목|목록|항목)(?!\s*(?:수|개수))|모든\s*(?:목차|항목|제목)|목차(?:를|의)?\s*전부/.test(text);
  if (all || offset < 0 || explicit !== undefined && (explicit < 1 || explicit > 100)) return undefined;
  const actions: DirectOperation['actions'] = [{ action: 'viewer.outline', args: { offset, limit: explicit ?? 25 } }];
  if (wantsState) actions.push({ action: 'viewer.state', args: {} });
  return { kind: 'outline-read', actions, results: [] };
}

const cell = (value: unknown) => String(value ?? '').replaceAll('\\', '\\\\').replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');

export function directOperationAnswer(operation: DirectOperation): string {
  const results = operation.results;
  if (operation.kind === 'read-aloud') {
    return results[0]?.status === 'done' ? '현재 페이지 낭독을 요청했습니다.' : results[0]?.message || '낭독을 시작하지 못했습니다.';
  }
  if (operation.kind === 'outline-align') {
    const result = results.at(-1);
    const data = isRecord(result?.data) ? result.data : {};
    const linked = data.linked;
    const total = data.total;
    const unresolved = data.unresolved;
    if (typeof linked === 'number' && typeof total === 'number' && typeof unresolved === 'number') {
      const lines = [`목차 ${total}개 중 **${linked}개 연결, ${unresolved}개 미연결**입니다.`,
        `확인한 연결 ${typeof data.matched === 'number' ? data.matched : 0}개를 이번 작업에서 추가했습니다.`];
      if (typeof data.corrected === 'number' && data.corrected > 0) lines.push(`장 표지나 목차 쪽을 가리키던 연결 ${data.corrected}개를 본문 쪽으로 바로잡았습니다.`);
      if (isRecord(data.coverage)) lines.push(`OCR 확인 범위 ${String(data.coverage.saved ?? '미확인')} / ${String(data.coverage.total ?? '미확인')}쪽`);
      if (unresolved > 0) {
        const open = Array.isArray(data.unresolvedEntries) ? data.unresolvedEntries.filter(isRecord) : [];
        lines.push('본문 제목을 찾지 못한 항목은 비워 두었습니다.' + (open.length ? '\n\n' + open.map(item => `- ${cell(item.title)}`).join('\n') : ''));
      }
      return lines.join('\n\n');
    }
    return result?.message || '목차 연결 결과를 확인하지 못했습니다. 작업 기록을 확인해 주세요.';
  }
  const lines: string[] = [];
  const outline = [...results].reverse().find(result => result.action === 'viewer.outline');
  if (outline && outline.status === 'done' && isRecord(outline.data) && outline.data.status === 'ok' && typeof outline.data.total === 'number') {
    const { total, linked, unlinked, source, saved, entries, offset, nextOffset } = outline.data;
    lines.push(`**목차 총 ${total}개 · 연결 ${String(linked)}개 · 미연결 ${String(unlinked)}개**`);
    if (source) lines.push(`목차 출처 ${cell(source)}${saved === false ? ' · 아직 미저장' : saved === true ? ' · 저장됨' : ''}`);
    if (Array.isArray(entries) && entries.length) {
      lines.push('| 순서 | 제목 | PDF 페이지 |\n| ---: | --- | ---: |\n' + entries.map((entry, index) => isRecord(entry)
        ? `| ${Number(offset ?? 0) + index + 1} | ${cell(entry.title)} | ${entry.page === null ? '미연결' : `${String(entry.page)}쪽`} |` : '').filter(Boolean).join('\n'));
      if (nextOffset !== null && nextOffset !== undefined) lines.push(`표시한 범위 ${Number(offset ?? 0) + 1}~${Number(offset ?? 0) + entries.length}번 항목.`);
    }
  } else if (outline) lines.push(outline.message || '현재 목차의 준비 상태를 확인하지 못했습니다.');
  const viewer = results.find(result => result.action === 'viewer.state');
  if (viewer?.status === 'done' && isRecord(viewer.data)) {
    const { page, pageCount } = viewer.data;
    if (typeof page === 'number' && typeof pageCount === 'number') lines.push(`현재 PDF 위치 **${page} / ${pageCount}쪽**`);
    else lines.push('현재 PDF 페이지를 확인하지 못했습니다.');
  } else if (viewer) lines.push(viewer.message || '뷰어 상태를 확인하지 못했습니다.');
  return lines.join('\n\n') || '조회 결과를 확인하지 못했습니다.';
}
