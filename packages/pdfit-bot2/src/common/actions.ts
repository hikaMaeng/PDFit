import type { Bot2Context } from './protocol/bot2/index.js';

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
export const commentIdPattern = '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$';
const commentId = { ...id, pattern: commentIdPattern, description: 'Full UUID from comments.list. Omit id when listing comments. Never shorten it.' };
const name = nonempty(500);
const filename = { ...name, pattern: '^[^/\\\\]+\\.pdf$' };
const color = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const page = integer(1);
const book = { folder: name, filename, driveFileId: id };
const calendarBook = { ...book, folder: string(1024), source: string(1024), mountId: id };
const planId = { ...id, pattern: '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$' };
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
const normalizedRect = object({ x: number(0, 1), y: number(0, 1), width: number(0, 1), height: number(0, 1) });
const mediaRole = choices('ocr', 'image', 'imageEdit', 'video', 'tts');
const role = choices('llm', 'embedding', 'ocr', 'image', 'imageEdit', 'video', 'tts');
const modelCandidate = { anyOf: [
  object({ role: choices('llm'), id, name: nonempty(300), contextTokens: nullable(integer(1, 10_000_000)), temperature: number(0, 2), reasoning: boolean, reasoningReserve: integer(1, 10_000_000) }, ['role','name']),
  object({ role: choices('embedding'), id, name: nonempty(300), dimensions: integer(1, 1_000_000), indexDimensions: integer(1, 1_000_000), embeddingConcurrency: integer(1, 1000), maxInputTokens: integer(1, 10_000_000), matryoshka: boolean, revision: string(1000), documentPrefix: string(10000), queryPrefix: string(10000) }, ['role','name','dimensions','indexDimensions','embeddingConcurrency','maxInputTokens','matryoshka','revision','documentPrefix','queryPrefix']),
  object({ role: mediaRole, id, name: nonempty(300), voice: string(300), temperature: number(0, 2), quality: choices('auto','low','medium','high'), useForEdits: boolean, durationSeconds: integer(1, 100_000) }, ['role','name']),
] };
const gestureCondition = object({ target: choices('leftFingers','rightFingers','leftHand','rightHand','head','mouth','leftEye','rightEye','handPose'), action: choices('extend','fold','showPalm','showBack','nod','shake','tiltLeft','tiltRight','mouthOpen','mouthClosed','smile','pucker','blink','lookLeft','lookRight','lookUp','lookDown','Pointing_Up','Victory','Closed_Fist','Open_Palm','Thumb_Up','Thumb_Down','ILoveYou'), finger: choices('thumb','index','middle','ring','pinky') }, ['target','action']);
const gestureRule = object({ id, name: string(512), conditions: array(gestureCondition,128), command: choices('none','nextPage','previousPage','firstPage','lastPage','zoomIn','zoomOut','fitWidth','fitHeight'), trigger: choices('once','repeat'), intervalMs: integer(1,1000000), mix: boolean }, ['id','name','conditions','command','trigger','mix']);
const driveBook = { mountId: id, fileId: id };
// The comment body is the question. `correct` is the 0-based index of the right choice.
const commentQuiz = object({ choices: { ...array(nonempty(200), 6), minItems: 2 }, correct: integer(0, 5), explanation: string(1000), feedback: array(string(1000), 6) }, ['choices', 'correct']);
const viewerPanel = choices('outline','index','search','ocr','translation','comments','clips','export','summary','metadata','scan');
const studyStage = choices('summary','objectives','scenario','visuals','storyboard','episode_match','layout','review','assemble','image','lettering');
const speechLine = object({ id, text: nonempty(10000) }, ['text']);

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
  action('library.navigate', '서재 화면 이동', 'Open a supported library screen.', 'viewer', { screen: choices('home', 'folder', 'recent', 'favorites', 'tags', 'search', 'calendar', 'shared', 'drive', 'settings','bookmarks','untagged','tag','drive-mount','shared-book'), name, tab: choices('account','ai','mcp','education','media'), mountId:id, folderId:id, senderId:id, bookId:id, query:string(200) }, ['screen'], ['library']),
  action('library.preferences', '서재 표시와 언어 설정', 'Set the actual display layout, interface language or theme preferences.', 'viewer', { theme: choices('light','dark'), language:nonempty(16), view:choices('list','covers') }),
  action('library.search', '제목 검색', 'Find books across the library by a title or filename query.', 'read', { query: nonempty(200) }, ['query']),
  action('library.find_content', '서재 내용 검색', 'Search saved text in library outline, OCR and clips. Returns 10 hits by default. Use nextOffset as offset for more.', 'read', { offset: integer(0, 99), limit: integer(1, 100), query: nonempty(200), scope: choices('outline', 'page-ocr', 'clip-ocr', 'clip-memo') }, ['query', 'scope']),
  action('library.book_content', '책 내용 검색', 'Search saved content in a specific book, including book comments. Returns 10 hits by default. Use nextOffset as offset for more.', 'read', { offset: integer(0, 99), limit: integer(1, 100), ...book, query: nonempty(200), scope: choices('outline', 'page-ocr', 'clip-ocr', 'clip-memo', 'book-comment') }, ['query', 'scope']),
  action('library.favorite_books', '즐겨찾기 목록', 'List favorite books.', 'read'),
  action('library.favorite_set', '즐겨찾기 변경', 'Set or remove a book favorite.', 'change', { ...book, enabled: boolean }, ['enabled']),
  action('bookstore.read', '서점 링크 조회', 'Read stored YES24 and Kyobo product link lookup state for a local book.', 'read', book),
  action('bookstore.find', '서점 링크 검색', 'Start the normal book title lookup for YES24 and Kyobo links, then check bookstore.read if still polling.', 'job', book),
  action('bookstore.edit', '서점 링크 수정', 'Save or clear explicitly supplied bookstore product links, using the normal URL checks.', 'change', { ...book, yes24:nullable(nonempty(2048)), kyobo:nullable(nonempty(2048)) }),
  action('cover.list', '책 표지 목록', 'Read saved custom cover metadata.', 'read'),
  action('cover.find', '책 표지 후보 검색', 'Find real cover candidates through the allowed cover providers.', 'read', { query: nonempty(200), source: choices('YES24', 'Open Library') }, ['query']),
  action('cover.apply', '책 표지 적용', 'Set a previously found cover candidate. The existing API validates allowed image hosts.', 'change', { ...book, imageUrl: nonempty(500), source: choices('YES24', 'Open Library'), title: string(300), pageUrl: string(500) }, ['imageUrl', 'source']),
  action('cover.upload', '첨부 이미지 표지 적용', 'Use an image attached by the reader as the book cover. Pass only its explicit 1-based attachment number.', 'change', { ...book, attachment: integer(1, 3), title: string(300) }, ['attachment']),
  action('cover.restore', '기본 책 표지 복구', 'Remove the custom cover and restore the PDF default.', 'change', book),
  action('library.reading_progress', '읽기 위치 조회', 'Get the saved reading page of a book.', 'read', book),
  action('library.set_reading_progress', '읽기 위치 설정', 'Set a saved reading page.', 'change', current, ['page']),
  action('tags.list', '태그 목록', 'List all tags, counts and colors.', 'read'),
  action('tags.index', '태그 책 인덱스', 'List the same local and connected Drive tag-book associations shown in the tag index.', 'read'),
  action('tags.untagged_count', '미분류 책 수', 'Read the number of untagged local books.', 'read'),
  action('tags.folder', '폴더별 태그 조회', 'Read all tag associations for a named folder.', 'read', { folder:name }, ['folder']),
  action('tags.books', '태그 책 조회', 'List books carrying one tag.', 'read', { tag: name }, ['tag']),
  action('tags.untagged', '미분류 책', 'List untagged books.', 'read'),
  action('tags.book', '책 태그 조회', 'Get tags attached to a book.', 'read', book),
  action('tags.add', '책 태그 추가', 'Attach a tag to a specific book.', 'change', { ...book, tag: name }, ['tag']),
  action('tags.remove', '책 태그 제거', 'Remove one tag from a specific book.', 'change', { ...book, tag: name }, ['tag']),
  action('tags.delete', '태그 삭제', 'Delete a tag and all its links, when explicitly requested.', 'change', { tag: name }, ['tag']),
  action('tags.delete_all', '모든 태그 삭제', 'Delete all library tags and their assignments, subject to confirmation.', 'change'),
  action('tags.color', '태그 색상 변경', 'Set a tag display color.', 'change', { tag: name, color }, ['tag', 'color']),
  action('tags.details', '태그 이름·아이콘 편집', 'Change the selected tag name, color or icon using its current tag ID and previous name.', 'change', { id, previousName:name, name:nonempty(200), color, icon:nonempty(100) }, ['id','previousName']),
  action('tags.auto', 'AI 도서 분류', 'Have the configured classification model update a book tags.', 'change', book),
  action('tags.auto_folder', '폴더 도서 일괄 분류', 'Classify all books within a named library folder through the configured AI tagger.', 'change', { folder:name }, ['folder']),
  action('tag_folders.list', '태그 폴더 목록', 'Read the tag-folder hierarchy.', 'read'),
  action('tag_folders.create', '태그 폴더 추가', 'Create a named tag folder.', 'change', { name }, ['name']),
  action('tag_folders.edit', '태그 폴더 편집', 'Change name or color using the tag folder ID.', 'change', { id, name, color: nullable(color) }, ['id']),
  action('tag_folders.move', '태그 폴더 순서 변경', 'Move a tag folder up or down relative to a neighbor ID.', 'change', { id, direction: choices('up', 'down'), neighborId: id }, ['id', 'direction', 'neighborId']),
  action('tag_folders.remove', '태그 폴더 삭제', 'Delete the named tag folder.', 'change', { name }, ['name']),
  action('tag_folders.add_tag', '태그 폴더에 태그 추가', 'Add a tag to a named tag folder.', 'change', { name, tag: name }, ['name', 'tag']),
  action('tag_folders.remove_tag', '태그 폴더에서 태그 제거', 'Remove the membership of a tag.', 'change', { name, tag: name }, ['name', 'tag']),
  action('viewer.state', '뷰어 상태', 'Read the actual current viewer tab, page, layout, selection and revision.', 'read', {}, [], viewerOnly),
  action('viewer.outline', '표시된 목차 조회', 'Read the actual visible viewer outline, including unsaved or unlinked rows, and whether it is still loading; offset and limit page the rows returned to the model.', 'read', { offset:integer(0), limit:integer(1,100) }, [], viewerOnly),
  action('viewer.navigate', '쪽 이동', 'Navigate the open PDF to a physical 1-based page.', 'viewer', { page }, ['page'], viewerOnly),
  action('viewer.configure', '보기 설정', 'Change display layout, fit, zoom, deskew, colors, continuous mode or canvas positioning.', 'viewer', {
    zoom: number(25, 800), zoomStep: choices('in', 'out'), fit: choices('width', 'height', 'page'), layout: choices('single', 'double'),
    continuous: boolean, coverAlone: boolean, deskew: boolean, invert: boolean, brightness: number(-1, 1), contrast: number(0, 2), saturation: number(0, 2),
    background: color, canvas: choices('left', 'right', 'reset', 'enable', 'disable'), panX: number(-2, 2), panY: number(-2, 2), imagePreset:choices('reset','night','grayscale','high-contrast'), fullscreen:boolean,
  }, [], viewerOnly),
  action('viewer.open', '뷰어 패널 열기', 'Open a visible panel in the current PDF reader.', 'viewer', { panel:viewerPanel, page, query: string(), scope: choices('outline', 'page-ocr', 'book-comment', 'clip-ocr', 'clip-memo', 'semantic') }, ['panel'], viewerOnly),
  action('viewer.panel', '뷰어 패널 상태·종료·갱신', 'Inspect, close or refresh the specified actual reader panel.', 'viewer', { panel:viewerPanel, operation:choices('close','refresh','state') }, ['panel','operation'], viewerOnly),
  action('viewer.annotation_style', '주석 도구 스타일', 'Change the selected annotation tool color, opacity, width or fill.', 'viewer', { color,strokeWidth:number(0.1,100),opacity:number(0,1),fillColor:nullable(color),fillOpacity:number(0,1) }, [], viewerOnly),
  action('viewer.annotation_select', '주석 선택', 'Select a stored annotation by ID, or clear the selection with null.', 'viewer', { id:nullable(id) }, ['id'], viewerOnly),
  action('viewer.annotation_sync', '주석 새로고침·재시도', 'Refresh or retry the actual annotation model synchronization.', 'viewer', { operation:choices('refresh','retry') }, ['operation'], viewerOnly),
  action('viewer.outline_regenerate', '목차 다시 찾기', 'Use the actual viewer outline regeneration flow.', 'change', {}, [], viewerOnly),
  action('viewer.outline_import', '원문으로 목차 만들기', 'Use the viewer text outline import and matching, optionally set the printed-to-physical page offset and save.', 'change', { text:nonempty(100000), printedPage:page,pdfPage:page, save:boolean }, ['text'], viewerOnly),
  action('viewer.outline_set_page', '목차 페이지 지정', 'Set one outline item to a physical PDF page, or remove its destination with null.', 'change', { key:id,page:nullable(page) }, ['key','page'], viewerOnly),
  action('viewer.outline_log', '목차 생성 로그 조회', 'Read the actual outline discovery and match progress log.', 'read', {}, [], viewerOnly),
  action('viewer.index_import', '색인 텍스트 가져오기', 'Parse index entries from reader-provided source text using the normal index import model.', 'change', { text:nonempty(100000),firstPdfPage:page,save:boolean }, ['text'], viewerOnly),
  action('viewer.ocr_control', 'OCR 패널 조작', 'Control OCR/summary viewer panel follow mode, tab, offset, refresh or close.', 'viewer', { operation:choices('state','follow','tab','move','refresh','close'),enabled:boolean,tab:choices('ocr','summary'),offset:integer(-1000000,1000000) }, ['operation'], viewerOnly),
  action('viewer.speech_control', '낭독 조작', 'Play, pause, stop, seek or change viewer reading volume (0–100 percent) or rate by one step (+1/-1).', 'viewer', { operation:choices('state','play','pause','stop','volume','rate','seek'), volume:number(0,100),step:{enum:[-1,1],type:'integer'},lineId:id }, ['operation'], viewerOnly),
  action('viewer.gesture', '뷰어 제스처 제어', 'Read, start, or stop the actual camera gesture session with the normal browser permission flow.', 'viewer', {operation:choices('state','start','stop')}, ['operation'], viewerOnly),
  action('viewer.index_filter', '색인 검색', 'Set the visible index panel search query.', 'viewer', {query:string(1000)}, ['query'], viewerOnly),
  action('viewer.robo', '뉴런 로봇 말풍선 조작', 'The robot companion (로봇, 뉴런) on the viewer that talks in a speech bubble (말풍선) about the page being read. state reads its bubble and the reader\'s rating of it (1 liked, -1 disliked, 0 none). previous/next turn it; answer or retry its quiz (choice is 0-based); comment saves it as a book comment; minimize/restore fold it. like/dislike rate the shown bubble, optionally with reasons (like: fresh, useful, fun; dislike: obvious, hard, wrong, tone, offtopic) and a note saying what the reader wants from the robot; clear_rating removes the rating. dismiss removes the shown bubble for good and undo_dismiss brings it back within a few seconds. card opens the list of instructions the robot follows for this reader (로봇이 참고하는 내용) and returns it with the quiz level, waiting reactions and last reflection; card_close closes it. card_add writes a line (text, when: line for all lessons, core, concept, compare, condition, example, steps, quiz, or all; scope: book for this book, reader for every book), card_edit changes the line guideId, card_remove deletes it. reflect makes the robot fold the waiting reactions into the card now.', 'change', { operation:choices('state','previous','next','answer','retry','comment','minimize','restore','like','dislike','clear_rating','dismiss','undo_dismiss','card','card_close','card_add','card_edit','card_remove','reflect'), choice:integer(0,5), reasons:array(choices('fresh','useful','fun','obvious','hard','wrong','tone','offtopic'), 5), note:nonempty(300), guideId:{ type:'string', pattern:'^[1-9]\\d{0,18}$' }, text:nonempty(200), when:choices('line','core','concept','compare','condition','example','steps','quiz','all'), scope:choices('book','reader') }, ['operation'], viewerOnly),
  action('viewer.back', '서재로 돌아가기', 'Leave the reader for the folder of this book, like the back button in its header. The reader closes, so make it the last step.', 'viewer', {}, [], viewerOnly),
  action('viewer.outline_stop', '목차 쪽 매칭 중지', 'Stop matching imported table-of-contents rows to PDF pages and keep what was matched.', 'viewer', {}, [], viewerOnly),
  action('viewer.comic_open', '학습만화 창 열기', 'Show the study comic window of a saved table-of-contents section; manual opens the storyboard editor. section is the same section key the study actions use.', 'viewer', { section:nonempty(200), manual:boolean }, ['section'], viewerOnly),
  action('viewer.comments_control', '코멘트 창 조작', 'Use the open comment panel: read what it shows (state), switch between latest and current-page comments (filter), turn the list page, choose an answer of a comment quiz (choice is 0-based) or try it again. Open the panel first with viewer.open.', 'viewer', { operation:choices('state','filter','list_page','answer','retry'), filter:choices('latest','current'), listPage:integer(1,100000), commentId:id, choice:integer(0,5) }, ['operation'], viewerOnly),
  action('viewer.scroll', '확대 화면 스크롤', 'Scroll inside an enlarged page. x and y are fractions 0..1 of the scrollable distance.', 'viewer', { x:number(0,1), y:number(0,1) }, [], viewerOnly),
  action('viewer.sample_add', '맛보기 책 서재 등록', 'Add the currently viewed sample book to the library, where this feature is available.', 'change', {}, [], viewerOnly),
  action('viewer.highlight_text', '본문 형광펜', 'Highlight an exact phrase of the text on a physical page at its real position and save it. Quote the phrase from that page; never guess coordinates.', 'change', { page, text: nonempty(5000), color }, ['page', 'text'], viewerOnly),
  action('viewer.select_text', '본문 선택', 'Select an exact phrase on a known physical page.', 'viewer', { page, text: nonempty(5000) }, ['page', 'text'], viewerOnly),
  action('viewer.select_tool', '편집 도구 선택', 'Choose the tool currently active in the reader.', 'viewer', { tool: choices('select', 'bookmark', 'highlight', 'text', 'pen', 'rectangle', 'circle', 'line', 'arrow') }, ['tool'], viewerOnly),
  action('viewer.undo', '실행 취소', 'Undo the latest reversible annotation action in the tab.', 'viewer', {}, [], viewerOnly),
  action('viewer.redo', '다시 실행', 'Redo the latest undone annotation action in the tab.', 'viewer', {}, [], viewerOnly),
  action('viewer.edit_pdf', 'PDF 페이지 편집', 'Rotate, delete, replace or insert a page in the current PDF. Use the optional reader attachment number for image insertion or replacement. This changes the actual PDF revision.', 'change', { page, operation: choices('left', 'right', 'delete', 'replace', 'insert-before', 'insert-after'), attachment: integer(1, 3) }, ['page', 'operation'], viewerOnly),
  action('viewer.export', '책 내보내기', 'Download the current document or range in an available PDFit format.', 'viewer', { startPage: page, endPage: page, format: choices('pdf', 'markdown', 'json') }, [], viewerOnly),
  action('viewer.copy', '클립보드 복사', 'Copy current selection or supplied text into the clipboard.', 'viewer', { text: string(32000) }, [], viewerOnly),
  action('viewer.read_image', '페이지 이미지 보기', 'Read the actual rendered PDF page image where supported.', 'read', { page, rect: object({ x: number(0, 1), y: number(0, 1), width: number(0, 1), height: number(0, 1) }) }, ['page'], viewerOnly),
  action('viewer.clip_create', '클립 캡처', 'Capture a rectangle on an open PDF page as a clip, using normalized page coordinates from 0 to 1.', 'change', { page, rect: object({ x: number(0, 1), y: number(0, 1), width: number(0, 1), height: number(0, 1) }), comment: string(10000), borderColor: color, fillColor: nullable(color), fillOpacity: number(0, 1) }, ['page', 'rect'], viewerOnly),
  action('viewer.clip_recapture', '클립 영역 다시 캡처', 'Update the capture rectangle of an actual clip on a supported viewer using normalized page coordinates.', 'change', {id,rect:normalizedRect,page}, ['id','rect'], viewerOnly),
  action('ocr.read', '저장 OCR 조회', 'Read saved OCR for a PDF page, with explicit missing results for unscanned pages.', 'read', current),
  action('ocr.read_pages', '여러 쪽 OCR 조회', 'Read saved OCR for a whole chapter or section in one call (inclusive physical PDF pages, at most 40 per call). Unscanned pages are listed in missing.', 'read', { ...book, from: page, to: page }, ['from', 'to']),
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
  action('outline.align', '목차 제목 실제 페이지 연결', 'Match unlinked visible outline titles against the actual PDF text-layer and unique saved OCR evidence. Save verified links only; queue missing OCR when useful and report unresolved entries. The server resumes this action with its recorded expectedOutline after a pending scan completes.', 'change', { scanMissing:boolean, expectedOutline: { type:'string', pattern:'^[a-fA-F0-9]{64}$' } }, [], viewerOnly),
  action('index.read', '색인 읽기', 'Read the subject index and its revision.', 'read', book),
  action('index.save', '색인 저장', 'Save index entries atomically with expected revision. Null expected revision means no stored index.', 'change', { ...book, firstPdfPage: page, entries: array(indexEntry, 5000), expectedRevision: nullable(id) }, ['firstPdfPage', 'entries', 'expectedRevision']),
  action('index.reset', '색인 초기화', 'Clear a book index with its expected revision.', 'change', { ...book, expectedRevision: nullable(id) }, ['expectedRevision']),
  action('comments.list', '코멘트 목록', 'Read book comments by list-page, optionally filtered by referenced PDF page.', 'read', { ...book, listPage: page, referencePage: page, id: commentId }),
  action('comments.attach_diagram', '코멘트에 다이어그램 추가', 'Append a diagram to an existing comment without replacing text or images. Use the comment id from comments.list and diagramId from create_diagram or latest.', 'change', { id: commentId, diagramId: id }, ['id'], ['viewer']),
  action('comments.create', '코멘트 작성', 'Create a book comment with optional physical-page references and reader-provided image attachment indices. To save a multiple-choice quiz, pass quiz: body is then the question, choices are 2-6 distinct options, correct is the 0-based answer, explanation and per-choice feedback are optional. One comment holds one question.', 'change', { ...book, body: string(10000), referencePages: array(page, 100), quiz: commentQuiz, diagramId:{...id,description:'create_diagram artifactId or latest. attachments are ONLY user uploads.'},attachments:array(integer(1,3),3) }, ['body']),
  action('comments.edit', '코멘트 편집', 'Replace the text and optional page references of a selected comment, preserving existing images unless retainedImageIds is supplied. Add images by reader attachment index. quiz replaces the stored quiz, removeQuiz deletes it, omitting both keeps it.', 'change', { ...book, id: commentId, body: string(10000), referencePages: array(page, 100), quiz: commentQuiz, removeQuiz: boolean, retainedImageIds:array(id,20), diagramId:{...id,description:'create_diagram artifactId or latest. attachments are ONLY user uploads.'},attachments:array(integer(1,3),3) }, ['id', 'body']),
  action('comments.delete', '코멘트 삭제', 'Delete the specified comment from this book.', 'change', { ...book, id: commentId }, ['id']),
  action('clips.list', '책 클립 목록', 'Read saved clips, their OCR, and notes.', 'read', book),
  action('clips.all', '모든 서재 클립', 'Read all saved local library clips and their book associations.', 'read'),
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
  action('speech.summary_edit', '쪽 요약 편집', 'Save a modified summary using the context and previous script revision from speech.summary_status.', 'change', { ...current,context:id,expected:id,text:nonempty(100000) }, ['context','expected','text']),
  action('speech.script', '낭독 스크립트 생성', 'Generate a saved reading script for the selected OCR revision.', 'change', { ...current, revision: id }, ['revision']),
  action('speech.status', '낭독 스크립트 상태', 'Read the status of a saved reading script at the selected OCR revision.', 'read', { ...current, revision: id }, ['revision']),
  action('speech.script_edit', '낭독 스크립트 편집', 'Save edited text or line IDs using current OCR revision and current speech script revision.', 'change', { ...current,revision:id,scriptRevision:id,text:nonempty(100000),lines:array(speechLine,10000) }, ['revision','scriptRevision']),
  action('speech.script_reset', '낭독 스크립트 삭제', 'Delete one stored speech script using its current OCR and script revisions.', 'change', { ...current,revision:id,scriptRevision:id }, ['revision','scriptRevision']),
  action('speech.clear_audio', '낭독 줄 음성 재생성 준비', 'Clear cached audio for exactly the specified line ID using the current speech script revision.', 'change', { ...current,revision:id,scriptRevision:id,lineId:id }, ['revision','scriptRevision','lineId']),
  action('calendar.month', '학습달력 조회', 'Read reading history and plans including IDs. first is YYYY-MM-01. Use viewer.today for relative dates.', 'read', { first: { ...name, pattern: '^\\d{4}-\\d{2}-01$' }, zone: string(100) }, ['first']),
  action('calendar.books', '학습달력 책 검색', 'Search other books for reading plans. Use the exact folder, filename and source returned.', 'read', { query: string(2048) }, ['query']),
  action('calendar.count', '학습달력 총 쪽수 조회', 'Get the page count for a reading plan. Omit book fields for the open book.', 'read', calendarBook),
  action('calendar.plan', '학습계획 저장', 'Register or edit a reading plan (독서계획) in 학습달력. For 이 책 omit book fields and total. To register with defaults call once with {}. Defaults: viewer.today, every day, 10 pages/day. start is YYYY-MM-DD, weekdays 0 Sunday to 6 Saturday, daily is pages/day. For edits supply the plan id from calendar.month and the full schedule, preserving unchanged fields. Report the saved schedule.', 'change',
    { ...calendarBook, id: planId, start: { ...name, pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, weekdays: { ...array(integer(0, 6), 7), minItems: 1 }, daily: page, total: page }),
  action('calendar.delete_plan', '학습계획 삭제', 'Remove the whole reading plan only on explicit request. Use the matching id from calendar.month.', 'change', { id: planId }, ['id']),
  action('sharing.recipients', '공유 대상 목록', 'List users to whom the current account may share PDF books.', 'read'),
  action('sharing.inbox', '받은 책', 'List books shared with the current account.', 'read'),
  action('sharing.grants', '책 공유 상태', 'List existing access grants for one PDF.', 'read', book),
  action('sharing.send_book', '책 공유', 'Share a specific book with an explicitly requested recipient ID from sharing.recipients.', 'change', { ...book, recipient: id }, ['recipient']),
  action('sharing.send_tag', '태그 책 공유', 'Share every book with a specified tag with the requested recipient.', 'change', { tag: name, recipient: id }, ['tag', 'recipient']),
  action('sharing.revoke', '공유 취소', 'Revoke the explicit grant ID.', 'change', { id }, ['id']),
  action('sharing.dismiss', '받은 책 숨기기', 'Dismiss the shared-book inbox entry by ID.', 'change', { id }, ['id']),
  action('sharing.book', '공유 받은 책 정보', 'Read a shared book and its actual version ID.', 'read', { id }, ['id']),
  action('sharing.progress', '공유 받은 책 읽기 위치', 'Read the saved shared-document page for its version.', 'read', { id,version:id }, ['id']),
  action('sharing.set_progress', '공유 받은 책 위치 저장', 'Save the reading position of a shared document using its version.', 'change', { id,version:id,page }, ['id','page']),
  action('drive.books', '외부 드라이브 책 목록', 'List a collection of PDF books indexed in external drives. Credentials are excluded from results.', 'read', { collection: choices('favorites', 'tags', 'myClips') }),
  action('drive.open_book', '외부 드라이브 책 열기', 'Open the exact mounted Drive PDF through its actual reader URL.', 'viewer', { ...driveBook,filename,folderName:name,folderId:id,clips:boolean }, ['mountId','fileId','filename']),
  action('drive.mounts', '외부 드라이브 연결 목록', 'Read available drive accounts and mount IDs with credential fields excluded.', 'read'),
  action('drive.connect', '외부 드라이브 계정 연결', 'Start the regular Google Drive sign-in and consent flow in the native browser interface.', 'job', {}, [], ['library']),
  action('drive.cancel_connect', '외부 드라이브 연결 취소', 'Cancel the pending native Drive-account pairing.', 'change', {}, [], ['library']),
  action('drive.connection_state', '외부 드라이브 인증 상태', 'Read pending Drive sign-in state and connected account count without returning authorization codes or pairing tokens.', 'read', {}, [], ['library']),
  action('drive.account_folders', '외부 계정 폴더', 'List a linked drive account folders by account ID.', 'read', { id, pageToken: nonempty(2000) }, ['id']),
  action('drive.mount_folders', '연결 폴더 내용', 'List the content of a mounted drive folder.', 'read', { id, folder: id }, ['id']),
  action('drive.refresh_mount', '연결 폴더 새로고침', 'Refresh and list an existing mounted folder.', 'change', { id, folder: id }, ['id']),
  action('drive.add_mount', '외부 폴더 연결', 'Mount a folder by its ID or folder URL using an already connected account ID.', 'change', { accountId: id, folder: nonempty(2048) }, ['accountId', 'folder']),
  action('drive.remove_mount', '외부 드라이브 연결 삭제', 'Remove an existing external mount by ID.', 'change', { id }, ['id']),
  action('drive.remove_account', '외부 계정 연결 해제', 'Remove a connected drive account, along with its library mounts.', 'change', { id }, ['id']),
  action('drive.favorite', '외부 책 즐겨찾기 변경', 'Set or remove a favorite of a specific mounted Drive book.', 'change', { mountId: id, fileId: id, favorite: boolean }, ['mountId', 'fileId', 'favorite']),
  action('drive.tag', '외부 책 태그 변경', 'Assign or remove a tag of a specific mounted Drive book.', 'change', { mountId: id, fileId: id, tag: nonempty(200), assigned: boolean }, ['mountId', 'fileId', 'tag', 'assigned']),
  action('drive.cover_status', '외부 책 표지 상태', 'Read the custom cover override version of an attached Drive book.', 'read', driveBook, ['mountId','fileId']),
  action('drive.cover_apply', '외부 책 표지 적용', 'Set a previously found allowed cover image for a mounted Drive book.', 'change', { ...driveBook,imageUrl:nonempty(500),source:choices('YES24','Open Library'),title:string(300),pageUrl:string(500) }, ['mountId','fileId','imageUrl','source']),
  action('drive.cover_upload', '외부 책 첨부 표지 적용', 'Set a mounted Drive book cover from an image attached by the reader.', 'change', { ...driveBook,attachment:integer(1,3),title:string(300) }, ['mountId','fileId','attachment']),
  action('drive.cover_restore', '외부 책 표지 복구', 'Remove a Drive-book custom cover.', 'change', driveBook, ['mountId','fileId']),
  action('drive.clips', '외부 책 클립 목록', 'Read mounted Drive book clips with their saved text comments.', 'read', driveBook, ['mountId','fileId']),
  action('drive.clip_edit', '외부 책 클립 편집', 'Save color or comment changes to a particular Drive clip.', 'change', { ...driveBook,id,comment:nullable(string(10000)),borderColor:color,fillColor:nullable(color),fillOpacity:number(0,1) }, ['mountId','fileId','id']),
  action('drive.clip_delete', '외부 책 클립 삭제', 'Delete a specified Drive-book clip by ID.', 'change', { ...driveBook,id }, ['mountId','fileId','id']),
  action('drive.comments', '외부 책 코멘트 목록', 'Read comments of a mounted Drive book.', 'read', { ...driveBook,filename, listPage:page,referencePage:page,id }, ['mountId','fileId','filename']),
  action('drive.comment_create', '외부 책 코멘트 작성', 'Create a comment with optional attached reader images for a mounted Drive book.', 'change', { ...driveBook,filename,body:string(10000),referencePages:array(page,100),quiz:commentQuiz,diagramId:{...id,description:'create_diagram artifactId or latest. attachments are ONLY user uploads.'},attachments:array(integer(1,3),3) }, ['mountId','fileId','filename','body']),
  action('drive.comment_edit', '외부 책 코멘트 편집', 'Edit a Drive-book comment, retaining images unless retainedImageIds is specified.', 'change', { ...driveBook,filename,id,body:string(10000),referencePages:array(page,100),quiz:commentQuiz,removeQuiz:boolean,retainedImageIds:array(id,20),diagramId:{...id,description:'create_diagram artifactId or latest. attachments are ONLY user uploads.'},attachments:array(integer(1,3),3) }, ['mountId','fileId','filename','id','body']),
  action('drive.comment_delete', '외부 책 코멘트 삭제', 'Delete a specified Drive-book comment.', 'change', { ...driveBook,filename,id }, ['mountId','fileId','filename','id']),
  action('settings.model_defaults', 'AI 기본 모델 조회', 'Read the account default AI role selections without authentication data.', 'read'),
  action('settings.model_list', 'AI 모델 목록', 'List configured server display names and candidates; excludes auth headers and credentials.', 'read'),
  action('settings.select_model', '기본 AI 모델 지정', 'Choose a configured model for an explicit AI role, or clear its selection.', 'change', { role: choices('llm', 'embedding', 'ocr', 'image', 'tts'), choice: nullable(object({ serverId: integer(1), modelId: nonempty(100) })) }, ['role', 'choice']),
  action('settings.model_limits', 'AI 모델 요청 설정', 'Set role concurrency or request timeout minutes using the existing account settings.', 'change', { role: choices('llm', 'embedding', 'ocr', 'image', 'tts'), concurrency: integer(1, 100), timeoutMinutes: integer(1, 1440) }, ['role']),
  action('settings.server_create', 'AI 서버 추가', 'Register a server with the supplied non-secret model configuration. Credentials must be edited directly in Settings.', 'change', { name, type: choices('lm-studio', 'openai-compat'), url: nonempty(2048), models: mediaModels, requestTimeoutMinutes: integer(1, 1440), botContextTokens: nullable(integer(1, 10_000_000)) }, ['name', 'type', 'url']),
  action('settings.server_edit', 'AI 서버 편집', 'Update non-secret server settings without replacing saved credentials or changing their destination URL. Supply connectionVersion from settings.model_list.', 'change', { id: integer(1), expectedVersion: id, name, type: choices('lm-studio', 'openai-compat'), models: mediaModels, requestTimeoutMinutes: integer(1, 1440), botContextTokens: nullable(integer(1, 10_000_000)) }, ['id', 'expectedVersion']),
  action('settings.server_delete', 'AI 서버 삭제', 'Remove a configured AI server by numeric ID.', 'change', { id: integer(1) }, ['id']),
  action('settings.embedding_tables', '임베딩 테이블 조회', 'Read current embedding model/index table information.', 'read'),
  action('settings.model_candidate_save', 'AI 후보 모델 추가·편집', 'Add or edit one language, embedding or media model in the exact server revision. Omitting the candidate ID adds a new entry.', 'change', { serverId:integer(1),expectedVersion:id,candidate:modelCandidate }, ['serverId','expectedVersion','candidate']),
  action('settings.model_candidate_delete', 'AI 후보 모델 삭제', 'Delete one inactive AI role candidate by server, model ID and acknowledged connection version.', 'change', { serverId:integer(1),expectedVersion:id,role,id }, ['serverId','expectedVersion','role','id']),
  action('settings.mcp_list', 'MCP 서버 목록', 'Read MCP enabled state, selected tools, revisions and whether a token is configured. Never return credentials.', 'read'),
  action('settings.mcp_create', 'MCP 서버 등록', 'Register and discover a plain MCP endpoint without authentication; enter credentials in the native settings interface.', 'change', { name:nonempty(100),url:nonempty(2048) }, ['name','url']),
  action('settings.mcp_refresh', 'MCP 도구 새로고침', 'Reconnect to the existing server endpoint and refresh tool discovery using its current revision.', 'change', { id,revision:id }, ['id','revision']),
  action('settings.mcp_edit', 'MCP 서버 편집', 'Edit the name of an existing MCP service. URL changes for token-bearing services require native credential management.', 'change', { id,revision:id,name:nonempty(100),url:nonempty(2048) }, ['id','revision','name']),
  action('settings.mcp_select', 'MCP 사용 도구 설정', 'Set local MCP enablement and selected tool names using current service revision.', 'change', { id,revision:id,enabled:boolean,selected:array(nonempty(300),1000) }, ['id','revision','enabled','selected']),
  action('settings.mcp_delete', 'MCP 서버 삭제', 'Delete the identified MCP service with its acknowledged revision.', 'change', { id,revision:id }, ['id','revision']),
  action('settings.gestures', '제스처 규칙 조회', 'Read saved gesture control rules from account preferences.', 'read'),
  action('settings.gestures_save', '제스처 규칙 저장', 'Save the supplied validated gesture control bindings.', 'change', { rules:array(gestureRule,256) }, ['rules']),
  action('settings.media', '카메라·마이크 설정', 'List, select or verify the real browser camera or microphone input while using its browser permission controls.', 'viewer', { kind:choices('camera','microphone'),operation:choices('list','select','verify'),deviceId:string(1000) }, ['kind','operation']),
  action('settings.account_open', '계정 보안 설정 열기', 'Open the native account settings interface for password changes, sign-out or account deletion. Passwords are entered directly there.', 'viewer', {}, [], ['library']),
  action('study.comic_sections', '학습 만화 생성 상태', 'Read published study-comic sections and setup status for a book.', 'read', book),
  action('study.comic_status', '학습 만화 상태', 'Read the job and saved revision of a specific section.', 'read', section, ['section', 'first', 'last']),
  action('study.comic_generate', '학습 만화 생성', 'Start a comic generation job for the selected section and prepared education set.', 'job', { ...section, mode: choices('initial', 'rewrite', 'render', 'resume'), language: nonempty(10), revision: nullable(id), setId: id, bookSummary: string(24000) }, ['section', 'first', 'last', 'mode', 'language', 'revision']),
  action('study.comic_delete', '학습 만화 삭제', 'Delete the comic record identified by section and revision.', 'change', { ...section, revision: id }, ['section', 'first', 'last', 'revision']),
  action('study.comic_saved', '저장 학습 만화 조회', 'Read the saved draft, publication and active job for the outline section.', 'read', section, ['section','first','last']),
  action('study.comic_freshness', '학습 만화 원문 변경 확인', 'Check whether the saved comic still matches the source PDF evidence.', 'read', section, ['section','first','last']),
  action('study.pipeline', '학습 만화 단계별 작업', 'Read the production pipeline and its stage outputs for a section.', 'read', section, ['section','first','last']),
  action('study.pipeline_rework', '학습 만화 단계 다시 실행', 'Rerun a stage using the existing job and acknowledged saved comic revision. Optionally submit a corrected stage value using JSON.', 'job', { ...section,from:id,stage:studyStage,page,valueJson:string(1000000),revision:nullable(id) }, ['section','first','last','from','stage','revision']),
  action('study.tasks', '학습 만화 세부 작업 조회', 'Read the individual production task statuses filtered by job IDs and active state.', 'read', { ids:array(id,100),active:boolean,review:id }),
  action('study.task_result', '학습 작업 결과 조회', 'Read the exact task output or review detail.', 'read', { id }, ['id']),
  action('study.preview_image', '학습 만화 이미지 확인', 'Inspect a generated image using the configured vision-capable model. For task use id. Otherwise use the exact book, section and saved revision; use panel (zero-based, 0–5) for legacy panels and page (one-based) for assembled/editor/candidate images. Candidate also requires its exact attempt ID.', 'read', { ...book, section:id, source:choices('task','panel','assembled','editor','candidate'), id, revision:id, panel:integer(0,5), page, attempt:id }, ['source']),
  action('study.editor', '학습 만화 콘티 조회', 'Read the manual storyboard editor snapshot, including image placeholders and revision.', 'read', section, ['section','first','last']),
  action('study.lettering', '학습 만화 말풍선 배치 조회', 'Read the currently saved balloon coordinates and revision for one panel page.', 'read', { ...section,panel:page }, ['section','first','last','panel']),
  action('study.lettering_edit', '학습 만화 말풍선 배치 저장', 'Update normalized balloon rectangles using the acknowledged saved revision and clearInk option.', 'change', { ...section,panel:page,revision:id,balloons:array(normalizedRect,100),clearInk:boolean }, ['section','first','last','panel','revision','balloons','clearInk']),
  action('study.manual_save', '학습 만화 수동 콘티·이미지 저장', 'Save a validated manual storyboard JSON from the actual editor, preserving or moving page images based on source page indices. Reader image attachments can replace or insert panels.', 'change', { ...section,revision:nullable(id),storyboardJson:nonempty(300000),language:educationLanguage,stopActive:boolean,pages:array(object({from:nullable(page),attachment:integer(1,3),clearInk:boolean,balloons:nullable(array(normalizedRect,100)),candidate:object({attempt:id,use:boolean})},['from','clearInk']),100) }, ['section','first','last','revision','storyboardJson','language','pages']),
  action('study.jobs', '학습 작업 조회', 'Read local and remote study-comic jobs, filtered by IDs or active state.', 'read', { ids: array(id, 100), active: boolean }),
  action('study.cancel_job', '학습 작업 취소', 'Cancel a specified study job.', 'change', { id }, ['id']),
  action('study.retry_job', '학습 작업 재시도', 'Queue a retry of a specified failed study task.', 'job', { id }, ['id']),
  action('study.education_sets', '교육 세트 조회', 'Read the saved prepared education sets.', 'read'),
  action('study.education_set', '교육 세트 상세', 'Read a prepared education set and episodes.', 'read', { id }, ['id']),
  action('study.education_create', '교육 세트 만들기', 'Create a new empty education set.', 'change', { name: nonempty(120) }, ['name']),
  action('study.education_rename', '교육 세트 이름 변경', 'Rename a set using the revision read from study.education_set.', 'change', { id, revision: id, name: nonempty(120) }, ['id', 'revision', 'name']),
  action('study.education_edit', '교육 세트 배경과 캐릭터 편집', 'Save a set background and characters, preserving existing image references for unchanged character IDs.', 'change', { id, revision: id, background: string(10000), characters: array(educationCharacter, 100) }, ['id', 'revision', 'background', 'characters']),
  action('study.education_reference_add', '교육 캐릭터 참고 사진 추가', 'Add an image attached by the reader as a reference photo for one character in the acknowledged education set revision.', 'change', { id,revision:id,characterId:id,attachment:integer(1,3) }, ['id','revision','characterId','attachment']),
  action('study.education_reference_remove', '교육 캐릭터 참고 사진 제거', 'Remove a selected zero-based reference photo index of a character from the acknowledged education set.', 'change', { id,revision:id,characterId:id,index:integer(0,100) }, ['id','revision','characterId','index']),
  action('study.comicai_settings', 'ComicAI 설정 조회', 'Read whether the current ComicAI endpoint is configured.', 'read'),
  action('study.comicai_set_url', 'ComicAI 연결 주소 설정', 'Set the explicitly requested plain ComicAI endpoint URL without credentials.', 'change', { url:string(2048) }, ['url']),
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
    case 'array': return Array.isArray(value) && value.length >= Number(schema.minItems ?? 0) && value.length <= Number(schema.maxItems ?? Infinity) &&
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

const localViewerOnly = new Set([
  'comments.attach_diagram','outline.align','viewer.outline_import','viewer.outline_set_page','viewer.index_import','viewer.index_filter',
  'viewer.ocr_control','viewer.speech_control','viewer.robo','viewer.outline_stop','viewer.comic_open','viewer.comments_control','viewer.edit_pdf','viewer.annotation_style','viewer.annotation_select','viewer.annotation_sync',
  'viewer.undo','viewer.redo','annotations.list','annotations.create','annotations.edit','annotations.delete',
]);
const readonlyAnnotationActions = new Set(['viewer.annotation_style','viewer.annotation_select','viewer.annotation_sync','viewer.undo','viewer.redo','annotations.create','annotations.edit','annotations.delete']);

export function isActionAvailable(spec:ActionSpec, context:Bot2Context):boolean {
  if(spec.surfaces&&!spec.surfaces.includes(context.surface))return false;
  if(context.surface!=='viewer')return true;
  const access=context.viewer?.access??'local';
  if(spec.id==='viewer.sample_add')return access==='sample';
  if(access!=='local'&&localViewerOnly.has(spec.id))return false;
  if(context.viewer?.readOnly===true&&readonlyAnnotationActions.has(spec.id))return false;
  if(access==='sample'&&['viewer.clip_create','viewer.clip_recapture'].includes(spec.id))return false;
  return true;
}

export function validateActionContext(spec:ActionSpec,args:Record<string,unknown>,context:Bot2Context):boolean {
  if(!isActionAvailable(spec,context))return false;
  if (spec.id === 'calendar.plan' || spec.id === 'calendar.count') {
    if (args.folder !== undefined || args.filename !== undefined || args.driveFileId !== undefined) {
      if (args.folder === undefined || args.filename === undefined) return false;
    } else if (!context.book || args.source || args.mountId) return false;
    if (args.id && (!args.start || !args.daily || !args.weekdays)) return false;
    if (Array.isArray(args.weekdays) && new Set(args.weekdays).size !== args.weekdays.length) return false;
  }
  if(context.surface!=='viewer')return true;
  const access=context.viewer?.access??'local';
  if((spec.id==='viewer.open'||spec.id==='viewer.panel')&&args.panel==='metadata'&&context.viewer?.metadataEnabled!==true)return false;
  if(access!=='local') {
    const localBookApi=spec.id.startsWith('ocr.')||spec.id.startsWith('outline.')||spec.id.startsWith('index.')||spec.id.startsWith('comments.')||spec.id.startsWith('translation.')||spec.id.startsWith('speech.')||spec.id.startsWith('bookstore.')||['clips.list','library.open_book','library.rename_book','library.move_book','library.delete_book','library.favorite_set','library.reading_progress','library.set_reading_progress','tags.book','tags.add','tags.remove','tags.auto','cover.apply','cover.upload','cover.restore','sharing.grants','sharing.send_book','library.book_content'].includes(spec.id)||spec.id.startsWith('study.comic_')||['study.pipeline','study.pipeline_rework','study.editor','study.lettering','study.lettering_edit','study.manual_save'].includes(spec.id);
    if(localBookApi || (spec.id==='study.preview_image'&&args.source!=='task')) {
      if(typeof args.folder!=='string'||typeof args.filename!=='string')return false;
      if(args.folder===context.book?.folder&&args.filename===context.book?.filename&&args.driveFileId===context.book?.driveFileId)return false;
    }
    if((spec.id==='viewer.open'||spec.id==='viewer.panel')&&!['outline','export',...(access==='free-drive'?['clips','comments']:[])].includes(String(args.panel)))return false;
    if(spec.id==='viewer.export'&&args.format!==undefined&&args.format!=='pdf')return false;
  }
  if(spec.id==='viewer.select_tool'&&(access==='sample'||context.viewer?.readOnly===true)&&!['select',...(access==='free-drive'?['bookmark']:[])].includes(String(args.tool)))return false;
  return true;
}
