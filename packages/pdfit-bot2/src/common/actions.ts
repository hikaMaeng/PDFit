export type ActionKind = 'read' | 'change' | 'viewer' | 'job';
export type ActionSpec = {
  id: string;
  label: string;
  description: string;
  kind: ActionKind;
  parameters: Record<string, unknown>;
  surfaces?: ('viewer' | 'library')[];
};

type Schema = Record<string, unknown>;
const string = (maxLength = 1000): Schema => ({ type: 'string', maxLength });
const nonempty = (maxLength = 1000): Schema => ({ ...string(maxLength), minLength: 1 });
const integer = (minimum = 0, maximum = 1_000_000): Schema => ({ type: 'integer', minimum, maximum });
const number = (minimum = 0, maximum = 1_000_000): Schema => ({ type: 'number', minimum, maximum });
const boolean = { type: 'boolean' };
const choices = (...values: string[]): Schema => ({ type: 'string', enum: values });
const nullable = (schema: Schema): Schema => ({ anyOf: [schema, { type: 'null' }] });
const array = (items: Schema, maxItems = 1000): Schema => ({ type: 'array', items, maxItems });
const object = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({
  type: 'object', properties, required, additionalProperties: false,
});
const id = nonempty(256);
const name = nonempty(500);
const filename = { ...name, pattern: '^[^/\\\\]+\\.pdf$' };
const color = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const page = integer(1);
const book = { folder: name, filename, driveFileId: id };
const current = { ...book, page };
const viewerOnly: ActionSpec['surfaces'] = ['viewer'];
const action = (id: string, label: string, description: string, kind: ActionKind,
  properties: Record<string, Schema> = {}, required: string[] = [], surfaces?: ActionSpec['surfaces']): ActionSpec => ({
    id, label, description, kind, parameters: object(properties, required), ...(surfaces && { surfaces }),
  });
const outlineEntry = object({ key: { ...name, pattern: '^\\d+(?:\\.\\d+)*$' }, title: string(), depth: integer(0, 31), page: nullable(page) });
const indexEntry = object({ term: nonempty(250), pages: array(page, 500) });
const point = object({ x: number(-1_000_000), y: number(-1_000_000) });
const annotationGeometry = object({ x: number(-1_000_000), y: number(-1_000_000), width: number(), height: number(), text: string(20_000), fontSize: number(1, 1000),
  start: point, end: point, points: array(point, 10_000) }, []);
const annotationStyle = object({ color, opacity: number(0, 1), strokeWidth: number(0, 100), fillColor: nullable(color), fillOpacity: number(0, 1) }, ['color', 'opacity', 'strokeWidth', 'fillColor']);
const section = { ...book, section: id, first: page, last: page };
const mediaModels = object({ llm: nonempty(250), embedding: nonempty(250), ocr: nonempty(250), tts: nonempty(250), ttsVoice: nonempty(250), image: nonempty(250), imageEdit: nonempty(250), video: nonempty(250) }, []);
const educationLanguage = choices('en', 'ko', 'zh', 'es', 'hi', 'ar', 'fr', 'pt', 'ru', 'ms', 'bn', 'ja');
const educationCharacter = object({ id, name: nonempty(120), persona: nonempty(4000), appearance: nonempty(4000), importance: number(0, 100) }, ['id', 'name', 'persona', 'appearance']);
const episodeDraft = object({ title: nonempty(500), characterIds: array(id, 100), premise: nonempty(4000), conflict: nonempty(4000), turningPoint: nonempty(4000), resolution: nonempty(4000), adaptationHooks: array(nonempty(500), 8) });

export const actionCatalog: ActionSpec[] = [
  action('library.list_folders', '폴더 목록', 'List library folders and book counts.', 'read'),
  action('library.list_books', '폴더 책 목록', 'List PDF books inside one folder. Use exact folder name from list_folders.', 'read', { folder: name }, ['folder']),
  action('library.upload_pdf', 'PDF 파일 등록', 'Upload a reader-selected PDF attachment to the explicitly requested library folder. Use the 1-based PDF upload index from the current question.', 'change', { folder: name, attachment: integer(1, 3) }, ['folder', 'attachment']),
  action('library.recent', '최근 책', 'List recently read books.', 'read'),
  action('library.refresh', '서재 새로고침', 'Refresh the library catalog from available files.', 'change'),
  action('library.create_folder', '폴더 만들기', 'Create a library folder or child folder.', 'change', { name, parent: name }, ['name']),
  action('library.rename_folder', '폴더 이름 변경', 'Rename an existing folder.', 'change', { folder: name, newName: name }, ['folder', 'newName']),
  action('library.folder_color', '폴더 색상 변경', 'Set a folder display color.', 'change', { folder: name, color }, ['folder', 'color']),
  action('library.delete_folder', '폴더 삭제', 'Delete the exact folder requested by the user.', 'change', { folder: name }, ['folder']),
  action('library.rename_book', '책 이름 변경', 'Rename a PDF, including its metadata.', 'change', { ...book, newName: filename }, ['newName']),
  action('library.move_book', '책 이동', 'Move a PDF to a different library folder.', 'change', { ...book, toFolder: name }, ['toFolder']),
  action('library.delete_book', '책 삭제', 'Delete the exact PDF requested by the user.', 'change', book),
  action('library.open_book', '책 열기', 'Open a book in the PDFit reader, optionally at the specified page. This changes the current tab or opens a reader tab.', 'viewer', current),
  action('library.navigate', '서재 화면 이동', 'Open a supported library screen.', 'viewer', { screen: choices('home', 'folder', 'recent', 'favorites', 'tags', 'search', 'calendar', 'shared', 'drive', 'settings'), name }, ['screen'], ['library']),
  action('library.search', '제목 검색', 'Find books across the library by a title or filename query.', 'read', { query: nonempty(200) }, ['query']),
  action('library.find_content', '서재 내용 검색', 'Search saved text in library outline, OCR and clips.', 'read', { query: nonempty(200), scope: choices('outline', 'page-ocr', 'clip-ocr', 'clip-memo') }, ['query', 'scope']),
  action('library.book_content', '책 내용 검색', 'Search saved content in a specific book, including book comments and previous chats.', 'read', { ...book, query: nonempty(200), scope: choices('outline', 'page-ocr', 'clip-ocr', 'clip-memo', 'book-comment', 'bot-session') }, ['query', 'scope']),
  action('library.favorite_books', '즐겨찾기 목록', 'List favorite books.', 'read'),
  action('library.favorite_set', '즐겨찾기 변경', 'Set or remove a book favorite.', 'change', { ...book, enabled: boolean }, ['enabled']),
  action('cover.list', '책 표지 목록', 'Read saved custom cover metadata.', 'read'),
  action('cover.find', '책 표지 후보 검색', 'Find real cover candidates through the allowed cover providers.', 'read', { query: nonempty(200), source: choices('YES24', 'Open Library') }, ['query']),
  action('cover.apply', '책 표지 적용', 'Set a previously found cover candidate. The existing API validates allowed image hosts.', 'change', { ...book, imageUrl: nonempty(500), source: choices('YES24', 'Open Library'), title: string(300), pageUrl: string(500) }, ['imageUrl', 'source']),
  action('cover.upload', '첨부 이미지 표지 적용', 'Use an image attached by the reader as the book cover. Pass only its explicit 1-based attachment number.', 'change', { ...book, attachment: integer(1, 3), title: string(300) }, ['attachment']),
  action('cover.restore', '기본 책 표지 복구', 'Remove the custom cover and restore the PDF default.', 'change', book),
  action('library.reading_progress', '읽기 위치 조회', 'Get the saved reading page of a book.', 'read', book),
  action('library.set_reading_progress', '읽기 위치 설정', 'Set a saved reading page.', 'change', current, ['page']),
  action('tags.list', '태그 목록', 'List all tags, counts and colors.', 'read'),
  action('tags.books', '태그 책 조회', 'List books carrying one tag.', 'read', { tag: name }, ['tag']),
  action('tags.untagged', '미분류 책', 'List untagged books.', 'read'),
  action('tags.book', '책 태그 조회', 'Get tags attached to a book.', 'read', book),
  action('tags.add', '책 태그 추가', 'Attach a tag to a specific book.', 'change', { ...book, tag: name }, ['tag']),
  action('tags.remove', '책 태그 제거', 'Remove one tag from a specific book.', 'change', { ...book, tag: name }, ['tag']),
  action('tags.delete', '태그 삭제', 'Delete a tag and all its links, when explicitly requested.', 'change', { tag: name }, ['tag']),
  action('tags.color', '태그 색상 변경', 'Set a tag display color.', 'change', { tag: name, color }, ['tag', 'color']),
  action('tags.auto', 'AI 도서 분류', 'Have the configured classification model update a book tags.', 'change', book),
  action('tag_folders.list', '태그 폴더 목록', 'Read the tag-folder hierarchy.', 'read'),
  action('tag_folders.create', '태그 폴더 추가', 'Create a named tag folder.', 'change', { name }, ['name']),
  action('tag_folders.edit', '태그 폴더 편집', 'Change name or color using the tag folder ID.', 'change', { id, name, color: nullable(color) }, ['id']),
  action('tag_folders.move', '태그 폴더 순서 변경', 'Move a tag folder up or down relative to a neighbor ID.', 'change', { id, direction: choices('up', 'down'), neighborId: id }, ['id', 'direction', 'neighborId']),
  action('tag_folders.remove', '태그 폴더 삭제', 'Delete the named tag folder.', 'change', { name }, ['name']),
  action('tag_folders.add_tag', '태그 폴더에 태그 추가', 'Add a tag to a named tag folder.', 'change', { name, tag: name }, ['name', 'tag']),
  action('tag_folders.remove_tag', '태그 폴더에서 태그 제거', 'Remove the membership of a tag.', 'change', { name, tag: name }, ['name', 'tag']),
  action('viewer.state', '뷰어 상태', 'Read the actual current viewer tab, page, layout, selection and revision.', 'read', {}, [], viewerOnly),
  action('viewer.outline', '표시된 목차 조회', 'Read the actual visible viewer outline, including unsaved or unlinked rows, and whether it is still loading.', 'read', {}, [], viewerOnly),
  action('viewer.navigate', '쪽 이동', 'Navigate the open PDF to a physical 1-based page.', 'viewer', { page }, ['page'], viewerOnly),
  action('viewer.configure', '보기 설정', 'Change display layout, fit, zoom, deskew, colors, continuous mode or canvas positioning.', 'viewer', {
    zoom: number(25, 800), zoomStep: choices('in', 'out'), fit: choices('width', 'height', 'page'), layout: choices('single', 'double'),
    continuous: boolean, coverAlone: boolean, deskew: boolean, invert: boolean, brightness: number(-1, 1), contrast: number(0, 2), saturation: number(0, 2),
    background: color, canvas: choices('left', 'right', 'reset', 'enable', 'disable'), panX: number(-2, 2), panY: number(-2, 2),
  }, [], viewerOnly),
  action('viewer.open', '뷰어 패널 열기', 'Open a visible panel in the current PDF reader.', 'viewer', { panel: choices('outline', 'index', 'search', 'ocr', 'translation', 'comments', 'clips', 'export'), page, query: string(), scope: choices('outline', 'page-ocr', 'book-comment', 'clip-ocr', 'clip-memo', 'bot-session', 'semantic') }, ['panel'], viewerOnly),
  action('viewer.select_text', '본문 선택', 'Select an exact phrase on a known physical page.', 'viewer', { page, text: nonempty(5000) }, ['page', 'text'], viewerOnly),
  action('viewer.select_tool', '편집 도구 선택', 'Choose the tool currently active in the reader.', 'viewer', { tool: choices('select', 'bookmark', 'highlight', 'text', 'pen', 'rectangle', 'circle', 'line', 'arrow') }, ['tool'], viewerOnly),
  action('viewer.undo', '실행 취소', 'Undo the latest reversible annotation action in the tab.', 'viewer', {}, [], viewerOnly),
  action('viewer.redo', '다시 실행', 'Redo the latest undone annotation action in the tab.', 'viewer', {}, [], viewerOnly),
  action('viewer.edit_pdf', 'PDF 페이지 편집', 'Rotate, delete, replace or insert a page in the current PDF. Use the optional reader attachment number for image insertion or replacement. This changes the actual PDF revision.', 'change', { page, operation: choices('left', 'right', 'delete', 'replace', 'insert-before', 'insert-after'), attachment: integer(1, 3) }, ['page', 'operation'], viewerOnly),
  action('viewer.export', '책 내보내기', 'Download the current document or range in an available PDFit format.', 'viewer', { startPage: page, endPage: page, format: choices('pdf', 'markdown', 'json') }, [], viewerOnly),
  action('viewer.copy', '클립보드 복사', 'Copy current selection or supplied text into the clipboard.', 'viewer', { text: string(32000) }, [], viewerOnly),
  action('viewer.read_image', '페이지 이미지 보기', 'Read the actual rendered PDF page image where supported.', 'read', { page, rect: object({ x: number(0, 1), y: number(0, 1), width: number(0, 1), height: number(0, 1) }) }, ['page'], viewerOnly),
  action('viewer.clip_create', '클립 캡처', 'Capture a rectangle on an open PDF page as a clip, using normalized page coordinates from 0 to 1.', 'change', { page, rect: object({ x: number(0, 1), y: number(0, 1), width: number(0, 1), height: number(0, 1) }), comment: string(10000), borderColor: color, fillColor: nullable(color), fillOpacity: number(0, 1) }, ['page', 'rect'], viewerOnly),
  action('ocr.read', '저장 OCR 조회', 'Read saved OCR for a PDF page, with explicit missing results for unscanned pages.', 'read', current),
  action('ocr.text_layer', '텍스트 레이어 읽기', 'Read the native PDF text layer for this page and establish its source.', 'read', current),
  action('ocr.scan_page', '쪽 OCR 실행', 'Recognize a specific page and save the OCR result using configured OCR.', 'change', { ...current, refreshEmpty: boolean }),
  action('ocr.status', '스캔 작업 상태', 'Read the OCR job state and ID. A queued or active job is incomplete.', 'read', book),
  action('ocr.coverage', '문서 스캔 범위', 'Read scanned pages and blank-page positions. Pages are returned by the API as physical page indices.', 'read', book),
  action('ocr.scan_document', '문서 스캔 시작', 'Start the background OCR scan from the requested physical page.', 'job', { ...book, startPage: page }, ['startPage']),
  action('ocr.cancel_scan', '문서 스캔 취소', 'Cancel a particular OCR scan job by ID.', 'change', { ...book, id }, ['id']),
  action('ocr.edit', 'OCR 내용 편집', 'Update saved page text using the OCR revision from ocr.read.', 'change', { ...current, revision: id, text: string(1_000_000) }, ['revision', 'text']),
  action('ocr.blank', '빈 페이지 지정', 'Mark one page blank using the current OCR revision, or null if absent.', 'change', { ...current, revision: nullable(id) }, ['revision']),
  action('ocr.delete', 'OCR 삭제', 'Remove the saved OCR for a page, using its current revision.', 'change', { ...current, revision: id }, ['revision']),
  action('outline.stored', '저장 목차 읽기', 'Read a stored outline separately from viewer.outline. Missing, deleted, and unlinked entries differ.', 'read', book),
  action('outline.save', '목차 저장', 'Replace the stored outline with provided verified entries. Use null for unknown page destinations.', 'change', { ...book, entries: array(outlineEntry, 5000) }, ['entries']),
  action('outline.delete', '목차 삭제', 'Explicitly delete the saved outline and preserve its deleted state.', 'change', book),
  action('outline.align', 'OCR 기반 목차 연결', 'Match unlinked visible outline rows against exact unique saved OCR headings, then save supported page destinations with revision and preserve unresolved titles.', 'change', {}, [], viewerOnly),
  action('index.read', '색인 읽기', 'Read the subject index and its revision.', 'read', book),
  action('index.save', '색인 저장', 'Save index entries atomically with expected revision. Null expected revision means no stored index.', 'change', { ...book, firstPdfPage: page, entries: array(indexEntry, 5000), expectedRevision: nullable(id) }, ['firstPdfPage', 'entries', 'expectedRevision']),
  action('index.reset', '색인 초기화', 'Clear a book index with its expected revision.', 'change', { ...book, expectedRevision: nullable(id) }, ['expectedRevision']),
  action('comments.list', '코멘트 목록', 'Read book comments by list-page, optionally filtered by referenced PDF page.', 'read', { ...book, listPage: page, referencePage: page, id }),
  action('comments.create', '코멘트 작성', 'Create a book comment with optional physical-page references.', 'change', { ...book, body: nonempty(10000), referencePages: array(page, 100) }, ['body']),
  action('comments.edit', '코멘트 편집', 'Replace the text and optional page references of a selected comment, preserving images.', 'change', { ...book, id, body: nonempty(10000), referencePages: array(page, 100) }, ['id', 'body']),
  action('comments.delete', '코멘트 삭제', 'Delete the specified comment from this book.', 'change', { ...book, id }, ['id']),
  action('clips.list', '책 클립 목록', 'Read saved clips, their OCR, and notes.', 'read', book),
  action('clips.edit', '클립 편집', 'Update the specified clip comment or style.', 'change', { id, comment: nullable(string(10000)), borderColor: color, fillColor: nullable(color), fillOpacity: number(0, 1) }, ['id']),
  action('clips.delete', '클립 삭제', 'Delete a specific saved clip by ID.', 'change', { id }, ['id']),
  action('clips.retry_ocr', '클립 OCR 재실행', 'Queue a new OCR job for one existing clip.', 'job', { id }, ['id']),
  action('annotations.list', '주석 목록', 'Read annotations of the current physical document.', 'read', {}, [], viewerOnly),
  action('annotations.create', '주석 작성', 'Create an annotation in page coordinates. Get viewer state and geometry first.', 'change', { page, type: choices('highlight', 'text', 'ink', 'rectangle', 'circle', 'line', 'arrow'), geometry: annotationGeometry, style: annotationStyle }, ['page', 'type', 'geometry', 'style'], viewerOnly),
  action('annotations.edit', '주석 편집', 'Update an existing annotation geometry and style.', 'change', { id, geometry: annotationGeometry, style: annotationStyle }, ['id', 'geometry', 'style'], viewerOnly),
  action('annotations.delete', '주석 삭제', 'Delete a particular annotation by ID.', 'change', { id }, ['id'], viewerOnly),
  action('translation.read', '쪽 번역 조회', 'Read saved translation and language preferences.', 'read', current),
  action('translation.generate', '쪽 번역 생성', 'Translate OCR text or manual input through the configured LLM and save the translation.', 'change', { ...current, source: nonempty(10), target: nonempty(10), text: nonempty(100000) }, ['source', 'target']),
  action('translation.edit', '번역 수정', 'Edit saved translation with the previousMarkdown value obtained from translation.read.', 'change', { ...current, markdown: nonempty(100000), previousMarkdown: nullable(string(100000)) }, ['markdown', 'previousMarkdown']),
  action('translation.language', '번역 언어 설정', 'Set source or target translation language for this book.', 'change', { ...book, field: choices('source', 'target'), language: nonempty(10) }, ['field', 'language']),
  action('speech.summary_status', '쪽 요약 상태', 'Read summary status and missing OCR pages.', 'read', current),
  action('speech.summary', '쪽 요약 생성', 'Generate the PDFit page-summary record from saved OCR, after checking its current summary context.', 'change', current),
  action('speech.script', '낭독 스크립트 생성', 'Generate a saved reading script for the selected OCR revision.', 'change', { ...current, revision: id }, ['revision']),
  action('speech.status', '낭독 스크립트 상태', 'Read the status of a saved reading script at the selected OCR revision.', 'read', { ...current, revision: id }, ['revision']),
  action('calendar.month', '독서 달력', 'Read reading history and plans for a month; first is YYYY-MM-01.', 'read', { first: { ...name, pattern: '^\\d{4}-\\d{2}-01$' }, zone: string(100) }, ['first']),
  action('calendar.books', '독서 계획용 책 검색', 'Search books to use in reading plans.', 'read', { query: string(2048) }, ['query']),
  action('calendar.plan', '독서 계획 저장', 'Add or edit a reading plan. weekdays are integers 0 Sunday to 6 Saturday.', 'change', { ...book, source: string(), mountId: id, id, start: { ...name, pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, weekdays: array(integer(0, 6), 7), daily: page, total: page }, ['start', 'weekdays', 'daily', 'total']),
  action('calendar.delete_plan', '독서 계획 삭제', 'Remove the plan with the supplied plan id.', 'change', { id }, ['id']),
  action('sharing.recipients', '공유 대상 목록', 'List users to whom the current account may share PDF books.', 'read'),
  action('sharing.inbox', '받은 책', 'List books shared with the current account.', 'read'),
  action('sharing.grants', '책 공유 상태', 'List existing access grants for one PDF.', 'read', book),
  action('sharing.send_book', '책 공유', 'Share a specific book with an explicitly requested recipient ID from sharing.recipients.', 'change', { ...book, recipient: id }, ['recipient']),
  action('sharing.send_tag', '태그 책 공유', 'Share every book with a specified tag with the requested recipient.', 'change', { tag: name, recipient: id }, ['tag', 'recipient']),
  action('sharing.revoke', '공유 취소', 'Revoke the explicit grant ID.', 'change', { id }, ['id']),
  action('sharing.dismiss', '받은 책 숨기기', 'Dismiss the shared-book inbox entry by ID.', 'change', { id }, ['id']),
  action('drive.books', '외부 드라이브 책 목록', 'List a collection of PDF books indexed in external drives. Credentials are excluded from results.', 'read', { collection: choices('favorites', 'tags', 'myClips') }),
  action('drive.mounts', '외부 드라이브 연결 목록', 'Read available drive accounts and mount IDs with credential fields excluded.', 'read'),
  action('drive.account_folders', '외부 계정 폴더', 'List a linked drive account folders by account ID.', 'read', { id, pageToken: nonempty(2000) }, ['id']),
  action('drive.mount_folders', '연결 폴더 내용', 'List the content of a mounted drive folder.', 'read', { id, folder: id }, ['id']),
  action('drive.refresh_mount', '연결 폴더 새로고침', 'Refresh and list an existing mounted folder.', 'change', { id, folder: id }, ['id']),
  action('drive.add_mount', '외부 폴더 연결', 'Mount a folder by its ID or folder URL using an already connected account ID.', 'change', { accountId: id, folder: nonempty(2048) }, ['accountId', 'folder']),
  action('drive.remove_mount', '외부 드라이브 연결 삭제', 'Remove an existing external mount by ID.', 'change', { id }, ['id']),
  action('drive.remove_account', '외부 계정 연결 해제', 'Remove a connected drive account, along with its library mounts.', 'change', { id }, ['id']),
  action('drive.favorite', '외부 책 즐겨찾기 변경', 'Set or remove a favorite of a specific mounted Drive book.', 'change', { mountId: id, fileId: id, favorite: boolean }, ['mountId', 'fileId', 'favorite']),
  action('drive.tag', '외부 책 태그 변경', 'Assign or remove a tag of a specific mounted Drive book.', 'change', { mountId: id, fileId: id, tag: nonempty(200), assigned: boolean }, ['mountId', 'fileId', 'tag', 'assigned']),
  action('settings.model_defaults', 'AI 기본 모델 조회', 'Read the account default AI role selections without authentication data.', 'read'),
  action('settings.model_list', 'AI 모델 목록', 'List configured server display names and candidates; excludes auth headers and credentials.', 'read'),
  action('settings.select_model', '기본 AI 모델 지정', 'Choose a configured model for an explicit AI role, or clear its selection.', 'change', { role: choices('llm', 'embedding', 'ocr', 'image', 'tts'), choice: nullable(object({ serverId: integer(1), modelId: nonempty(100) })) }, ['role', 'choice']),
  action('settings.model_limits', 'AI 모델 요청 설정', 'Set role concurrency or request timeout minutes using the existing account settings.', 'change', { role: choices('llm', 'embedding', 'ocr', 'image', 'tts'), concurrency: integer(1, 100), timeoutMinutes: integer(1, 1440) }, ['role']),
  action('settings.server_create', 'AI 서버 추가', 'Register a server with the supplied non-secret model configuration. Credentials must be edited directly in Settings.', 'change', { name, type: choices('lm-studio', 'openai-compat'), url: nonempty(2048), models: mediaModels, requestTimeoutMinutes: integer(1, 1440), botContextTokens: nullable(integer(1, 10_000_000)) }, ['name', 'type', 'url']),
  action('settings.server_edit', 'AI 서버 편집', 'Update non-secret server settings without replacing saved credentials or changing their destination URL. Supply connectionVersion from settings.model_list.', 'change', { id: integer(1), expectedVersion: id, name, type: choices('lm-studio', 'openai-compat'), models: mediaModels, requestTimeoutMinutes: integer(1, 1440), botContextTokens: nullable(integer(1, 10_000_000)) }, ['id', 'expectedVersion']),
  action('settings.server_delete', 'AI 서버 삭제', 'Remove a configured AI server by numeric ID.', 'change', { id: integer(1) }, ['id']),
  action('study.comic_sections', '학습 만화 생성 상태', 'Read published study-comic sections and setup status for a book.', 'read', book),
  action('study.comic_status', '학습 만화 상태', 'Read the job and saved revision of a specific section.', 'read', section, ['section', 'first', 'last']),
  action('study.comic_generate', '학습 만화 생성', 'Start a comic generation job for the selected section and prepared education set.', 'job', { ...section, mode: choices('initial', 'rewrite', 'render', 'resume'), language: nonempty(10), revision: nullable(id), setId: id, bookSummary: string(24000) }, ['section', 'first', 'last', 'mode', 'language', 'revision']),
  action('study.comic_delete', '학습 만화 삭제', 'Delete the comic record identified by section and revision.', 'change', { ...section, revision: id }, ['section', 'first', 'last', 'revision']),
  action('study.jobs', '학습 작업 조회', 'Read local and remote study-comic jobs, filtered by IDs or active state.', 'read', { ids: array(id, 100), active: boolean }),
  action('study.cancel_job', '학습 작업 취소', 'Cancel a specified study job.', 'change', { id }, ['id']),
  action('study.retry_job', '학습 작업 재시도', 'Queue a retry of a specified failed study task.', 'job', { id }, ['id']),
  action('study.education_sets', '교육 세트 조회', 'Read the saved prepared education sets.', 'read'),
  action('study.education_set', '교육 세트 상세', 'Read a prepared education set and episodes.', 'read', { id }, ['id']),
  action('study.education_create', '교육 세트 만들기', 'Create a new empty education set.', 'change', { name: nonempty(120) }, ['name']),
  action('study.education_rename', '교육 세트 이름 변경', 'Rename a set using the revision read from study.education_set.', 'change', { id, revision: id, name: nonempty(120) }, ['id', 'revision', 'name']),
  action('study.education_edit', '교육 세트 배경과 캐릭터 편집', 'Save a set background and characters, preserving existing image references for unchanged character IDs.', 'change', { id, revision: id, background: string(10000), characters: array(educationCharacter, 100) }, ['id', 'revision', 'background', 'characters']),
  action('study.episode_create', '교육 에피소드 추가', 'Create an episode draft in a prepared education set.', 'change', { id, episode: episodeDraft }, ['id', 'episode']),
  action('study.episode_edit', '교육 에피소드 편집', 'Replace an existing episode draft in a prepared set.', 'change', { id, episodeId: id, episode: episodeDraft }, ['id', 'episodeId', 'episode']),
  action('study.episode_delete', '교육 에피소드 삭제', 'Remove an episode by ID from its education set.', 'change', { id, episodeId: id }, ['id', 'episodeId']),
  action('study.education_delete', '교육 세트 삭제', 'Delete the education set explicitly named by ID.', 'change', { id }, ['id']),
  action('study.education_generation', '교육 생성 상태', 'Read generation progress for a prepared education set.', 'read', { id }, ['id']),
  action('study.education_generate', '교육 에피소드 생성', 'Start generating episode drafts in the selected prepared set.', 'job', { id, language: educationLanguage, count: integer(1, 1000) }, ['id', 'language', 'count']),
  action('study.education_cancel', '교육 생성 취소', 'Cancel an active generation job by job ID in a set.', 'change', { id, jobId: id }, ['id', 'jobId']),
  action('study.education_retry', '교육 생성 재시도', 'Retry a failed/cancelled generation by job ID in a set.', 'job', { id, jobId: id }, ['id', 'jobId']),
  action('study.batch_status', '일괄 학습 작업 상태', 'Read the current study batch state.', 'read'),
  action('study.batch_start', '일괄 학습 작업 시작', 'Queue all current local books tagged with the requested tag for OCR, outline and comic generation.', 'job', { tag: name, setId: id, language: educationLanguage }, ['tag', 'setId', 'language']),
  action('study.batch_control', '일괄 학습 작업 관리', 'Pause or resume the current batch, or retry its failed work.', 'job', { id, action: choices('pause', 'resume', 'retry') }, ['id', 'action']),
  action('study.batch_retry_section', '일괄 학습 절 재시도', 'Retry a failed section using its exact snapshot state read from study.batch_status.', 'job', { id, bookIndex: integer(0), key: id, jobId: id, finishedAt: integer(1, Number.MAX_SAFE_INTEGER), refreshSource: boolean }, ['id', 'bookIndex', 'key', 'jobId', 'finishedAt']),
  action('study.batch_retry_preparation', '일괄 학습 준비 재시도', 'Retry OCR or outline preparation from the exact book failure snapshot.', 'job', { id, bookIndex: integer(0), failedStage: choices('ocr', 'outline'), startedAt: integer(1, Number.MAX_SAFE_INTEGER), detail: nonempty(2000) }, ['id', 'bookIndex', 'failedStage', 'startedAt', 'detail']),
];

export function actionFor(id: string): ActionSpec | undefined {
  return actionCatalog.find(action => action.id === id);
}

function matches(value: unknown, schema: Schema): boolean {
  if (Array.isArray(schema.anyOf)) return schema.anyOf.some(candidate => matches(value, candidate as Schema));
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
  switch (schema.type) {
    case 'null': return value === null;
    case 'boolean': return typeof value === 'boolean';
    case 'number':
    case 'integer': return typeof value === 'number' && Number.isFinite(value) &&
      (schema.type !== 'integer' || Number.isSafeInteger(value)) && value >= Number(schema.minimum ?? -Infinity) && value <= Number(schema.maximum ?? Infinity);
    case 'string': return typeof value === 'string' && !value.includes('\0') && value.length >= Number(schema.minLength ?? 0) &&
      value.length <= Number(schema.maxLength ?? Infinity) && (typeof schema.pattern !== 'string' || new RegExp(schema.pattern, 'i').test(value));
    case 'array': return Array.isArray(value) && value.length <= Number(schema.maxItems ?? Infinity) &&
      value.every(item => matches(item, schema.items as Schema));
    case 'object': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
      const record = value as Record<string, unknown>;
      const properties = schema.properties as Record<string, Schema>;
      return (schema.required as string[]).every(key => Object.hasOwn(record, key)) &&
        Object.entries(record).every(([key, item]) => Object.hasOwn(properties, key) && matches(item, properties[key]));
    }
    default: return false;
  }
}

export function validateActionArgs(spec: ActionSpec, args: unknown): boolean {
  return matches(args, spec.parameters);
}
