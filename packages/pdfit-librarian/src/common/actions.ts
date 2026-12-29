export type ActionKind = 'read' | 'change' | 'viewer' | 'job';
export type ActionSpec = {
  id: string;
  label: string;
  description: string;
  kind: ActionKind;
  parameters: Record<string, unknown>;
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
const current = { ...book, page };
const action = (id: string, label: string, description: string, kind: ActionKind,
  properties: Record<string, Schema> = {}, required: string[] = []): ActionSpec => ({
    id, label, description, kind, parameters: object(properties, required),
  });
const mediaModels = object({ llm: nonempty(250), embedding: nonempty(250), ocr: nonempty(250), tts: nonempty(250), ttsVoice: nonempty(250), image: nonempty(250), imageEdit: nonempty(250), video: nonempty(250) }, []);
const educationLanguage = choices('en', 'ko', 'zh', 'es', 'hi', 'ar', 'fr', 'pt', 'ru', 'ms', 'bn', 'ja');
const educationCharacter = object({ id, name: nonempty(120), persona: nonempty(4000), appearance: nonempty(4000), importance: number(0, 100) }, ['id', 'name', 'persona', 'appearance']);
const episodeDraft = object({ title: nonempty(500), characterIds: array(id, 100), premise: nonempty(4000), conflict: nonempty(4000), turningPoint: nonempty(4000), resolution: nonempty(4000), adaptationHooks: array(nonempty(500), 8) });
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

export const actionCatalog: ActionSpec[] = [
  action('library.bulk_change', '여러 권 일괄 변경', 'Change several books at once: add or remove one tag, move, delete, or set favorite. The user sees the whole list and approves it once. List every book with its exact folder and filename; give toFolder per book when destinations differ. Use this for any change of two or more books, and to undo a bulk change with the returned undo list.', 'change', { operation: choices('add_tag', 'remove_tag', 'move', 'delete', 'favorite', 'unfavorite'), books: { ...array(object({ folder: name, filename, driveFileId: id, toFolder: name }, ['folder', 'filename']), 100), minItems: 1 }, tag: name, toFolder: name }, ['operation', 'books']),
  action('library.list_folders', '폴더 목록', 'List library folders and book counts.', 'read'),
  action('library.list_books', '폴더 책 목록', 'List PDF books inside one folder. Use exact folder name from list_folders.', 'read', { folder: name }, ['folder']),
  action('library.upload_pdf', 'PDF 파일 등록', 'Upload a reader-selected PDF attachment to the explicitly requested library folder. Use the 1-based PDF upload index from the current question.', 'change', { folder: name, attachment: integer(1, 3) }, ['folder', 'attachment']),
  action('library.recent', '최근 책', 'List recently read books.', 'read'),
  action('library.refresh', '서재 새로고침', 'Refresh the library catalog from available files.', 'change'),
  action('library.create_folder', '폴더 만들기', 'Create a library folder or child folder.', 'change', { name, parent: name }, ['name']),
  action('library.rename_folder', '폴더 이름 변경', 'Rename an existing folder.', 'change', { folder: name, newName: name }, ['folder', 'newName']),
  action('library.folder_color', '폴더 색상 변경', 'Set a folder display color.', 'change', { folder: name, color }, ['folder', 'color']),
  action('library.delete_folder', '폴더 삭제', 'Delete the exact folder requested by the user.', 'change', { folder: name }, ['folder']),
  action('library.rename_book', '책 이름 변경', 'Rename a PDF, including its metadata.', 'change', { ...book, newName: filename }, ['folder', 'filename', 'newName']),
  action('library.move_book', '책 이동', 'Move a PDF to a different library folder.', 'change', { ...book, toFolder: name }, ['folder', 'filename', 'toFolder']),
  action('library.delete_book', '책 삭제', 'Delete the exact PDF requested by the user.', 'change', book, ['folder', 'filename']),
  action('library.open_book', '책 열기', 'Open a book in the PDFit reader, optionally at the specified page. This changes the current tab or opens a reader tab.', 'viewer', current, ['folder', 'filename']),
  action('library.navigate', '서재 화면 이동', 'Open a supported library screen.', 'viewer', { screen: choices('home', 'folder', 'recent', 'favorites', 'tags', 'search', 'calendar', 'shared', 'drive', 'settings','bookmarks','untagged','tag','drive-mount','shared-book'), name, tab: choices('account','ai','mcp','education','media'), mountId:id, folderId:id, senderId:id, bookId:id, query:string(200) }, ['screen']),
  action('library.preferences', '서재 표시와 언어 설정', 'Set the actual display layout, interface language or theme preferences.', 'viewer', { theme: choices('light','dark'), language:nonempty(16), view:choices('list','covers') }),
  action('library.search', '제목 검색', 'Find books across the library by a title or filename query.', 'read', { query: nonempty(200) }, ['query']),
  action('library.find_content', '서재 내용 검색', 'Search saved text in library outline, OCR and clips. Returns 10 hits by default. Use nextOffset as offset for more.', 'read', { offset: integer(0, 99), limit: integer(1, 100), query: nonempty(200), scope: choices('outline', 'page-ocr', 'clip-ocr', 'clip-memo') }, ['query', 'scope']),
  action('library.book_content', '책 내용 검색', 'Search saved content in a specific book, including book comments. savedTextPages 0 means the book has no saved page text: do not search it again, say so. Returns 10 hits by default. Use nextOffset as offset for more.', 'read', { offset: integer(0, 99), limit: integer(1, 100), ...book, query: nonempty(200), scope: choices('outline', 'page-ocr', 'clip-ocr', 'clip-memo', 'book-comment') }, ['folder', 'filename', 'query', 'scope']),
  action('library.favorite_books', '즐겨찾기 목록', 'List favorite books.', 'read'),
  action('library.favorite_set', '즐겨찾기 변경', 'Set or remove a book favorite.', 'change', { ...book, enabled: boolean }, ['folder', 'filename', 'enabled']),
  action('bookstore.read', '서점 링크 조회', 'Read stored YES24 and Kyobo product link lookup state for a local book.', 'read', book, ['folder', 'filename']),
  action('bookstore.find', '서점 링크 검색', 'Start the normal book title lookup for YES24 and Kyobo links, then check bookstore.read if still polling.', 'job', book, ['folder', 'filename']),
  action('bookstore.edit', '서점 링크 수정', 'Save or clear explicitly supplied bookstore product links, using the normal URL checks.', 'change', { ...book, yes24:nullable(nonempty(2048)), kyobo:nullable(nonempty(2048)) }, ['folder', 'filename']),
  action('cover.list', '책 표지 목록', 'Read saved custom cover metadata.', 'read'),
  action('cover.find', '책 표지 후보 검색', 'Find real cover candidates through the allowed cover providers.', 'read', { query: nonempty(200), source: choices('YES24', 'Open Library') }, ['query']),
  action('cover.apply', '책 표지 적용', 'Set a previously found cover candidate. The existing API validates allowed image hosts.', 'change', { ...book, imageUrl: nonempty(500), source: choices('YES24', 'Open Library'), title: string(300), pageUrl: string(500) }, ['folder', 'filename', 'imageUrl', 'source']),
  action('cover.upload', '첨부 이미지 표지 적용', 'Use an image attached by the reader as the book cover. Pass only its explicit 1-based attachment number.', 'change', { ...book, attachment: integer(1, 3), title: string(300) }, ['attachment']),
  action('cover.restore', '기본 책 표지 복구', 'Remove the custom cover and restore the PDF default.', 'change', book, ['folder', 'filename']),
  action('library.reading_progress', '읽기 위치 조회', 'Get the saved reading page of a book.', 'read', book, ['folder', 'filename']),
  action('library.set_reading_progress', '읽기 위치 설정', 'Set a saved reading page.', 'change', current, ['folder', 'filename', 'page']),
  action('tags.list', '태그 목록', 'List all tags, counts and colors.', 'read'),
  action('tags.index', '태그 책 인덱스', 'List the same local and connected Drive tag-book associations shown in the tag index.', 'read'),
  action('tags.untagged_count', '미분류 책 수', 'Read the number of untagged local books.', 'read'),
  action('tags.folder', '폴더별 태그 조회', 'Read all tag associations for a named folder.', 'read', { folder:name }, ['folder']),
  action('tags.books', '태그 책 조회', 'List books carrying one tag.', 'read', { tag: name }, ['tag']),
  action('tags.untagged', '미분류 책', 'List untagged books.', 'read'),
  action('tags.book', '책 태그 조회', 'Get tags attached to a book.', 'read', book, ['folder', 'filename']),
  action('tags.add', '책 태그 추가', 'Attach a tag to a specific book.', 'change', { ...book, tag: name }, ['folder', 'filename', 'tag']),
  action('tags.remove', '책 태그 제거', 'Remove one tag from a specific book.', 'change', { ...book, tag: name }, ['folder', 'filename', 'tag']),
  action('tags.delete', '태그 삭제', 'Delete a tag and all its links, when explicitly requested.', 'change', { tag: name }, ['tag']),
  action('tags.delete_all', '모든 태그 삭제', 'Delete all library tags and their assignments, subject to confirmation.', 'change'),
  action('tags.color', '태그 색상 변경', 'Set a tag display color.', 'change', { tag: name, color }, ['tag', 'color']),
  action('tags.details', '태그 이름·아이콘 편집', 'Change the selected tag name, color or icon using its current tag ID and previous name.', 'change', { id, previousName:name, name:nonempty(200), color, icon:nonempty(100) }, ['id','previousName']),
  action('tags.auto', 'AI 도서 분류', 'Have the configured classification model update a book tags.', 'change', book, ['folder', 'filename']),
  action('tags.auto_folder', '폴더 도서 일괄 분류', 'Classify all books within a named library folder through the configured AI tagger.', 'change', { folder:name }, ['folder']),
  action('tag_folders.list', '태그 폴더 목록', 'Read the tag-folder hierarchy.', 'read'),
  action('tag_folders.create', '태그 폴더 추가', 'Create a named tag folder.', 'change', { name }, ['name']),
  action('tag_folders.edit', '태그 폴더 편집', 'Change name or color using the tag folder ID.', 'change', { id, name, color: nullable(color) }, ['id']),
  action('tag_folders.move', '태그 폴더 순서 변경', 'Move a tag folder up or down relative to a neighbor ID.', 'change', { id, direction: choices('up', 'down'), neighborId: id }, ['id', 'direction', 'neighborId']),
  action('tag_folders.remove', '태그 폴더 삭제', 'Delete the named tag folder.', 'change', { name }, ['name']),
  action('tag_folders.add_tag', '태그 폴더에 태그 추가', 'Add a tag to a named tag folder.', 'change', { name, tag: name }, ['name', 'tag']),
  action('tag_folders.move_tag', '태그를 다른 태그 폴더로 이동', 'Move one tag from a tag folder to another in one step.', 'change', { tag: name, from: name, to: name }, ['tag', 'from', 'to']),
  action('tag_folders.order', '태그 폴더 안 순서 변경', 'Set the display order of the tags inside one tag folder. Pass every tag of the folder exactly once, in the new order (read tag_folders.list first).', 'change', { name, tags: { ...array(name, 1000), minItems: 1 } }, ['name', 'tags']),
  action('tag_folders.remove_tag', '태그 폴더에서 태그 제거', 'Remove the membership of a tag.', 'change', { name, tag: name }, ['name', 'tag']),
  action('ocr.read', '저장 OCR 조회', 'Read saved OCR for a PDF page, with explicit missing results for unscanned pages.', 'read', current, ['folder', 'filename', 'page']),
  action('ocr.read_pages', '여러 쪽 OCR 조회', 'Read saved OCR for a whole chapter or section in one call (inclusive physical PDF pages, at most 40 per call). Unscanned pages are listed in missing.', 'read', { ...book, from: page, to: page }, ['folder', 'filename', 'from', 'to']),
  action('ocr.status', '스캔 작업 상태', 'Read the OCR job state and ID. A queued or active job is incomplete.', 'read', book, ['folder', 'filename']),
  action('ocr.coverage', '문서 스캔 범위', 'Read scanned pages and blank-page positions. Pages are returned by the API as physical page indices.', 'read', book, ['folder', 'filename']),
  action('ocr.scan_document', '문서 스캔 시작', 'Start the background OCR scan from the requested physical page.', 'job', { ...book, startPage: page }, ['folder', 'filename', 'startPage']),
  action('ocr.cancel_scan', '문서 스캔 취소', 'Cancel a particular OCR scan job by ID.', 'change', { ...book, id }, ['folder', 'filename', 'id']),
  action('outline.stored', '저장 목차 읽기', 'Read a stored outline separately from viewer.outline. Missing, deleted, and unlinked entries differ.', 'read', book, ['folder', 'filename']),
  action('comments.create', '서재 코멘트 작성', 'Save a summary or text as one private library comment. Optional local referenceBook and 1-based referencePages. No book is required. Does not publish.', 'change',
    { body: nonempty(10000), referenceBook: object({ folder: name, filename }), referencePages: array(page, 100) }, ['body']),
  action('comments.list', '코멘트 목록', 'Read book comments by list-page, optionally filtered by referenced PDF page.', 'read', { ...book, listPage: page, referencePage: page, id: commentId }, ['folder', 'filename']),
  action('clips.list', '책 클립 목록', 'Read saved clips, their OCR, and notes.', 'read', book, ['folder', 'filename']),
  action('clips.all', '모든 서재 클립', 'Read all saved local library clips and their book associations.', 'read'),
  action('clips.edit', '클립 편집', 'Update the specified clip comment or style.', 'change', { id, comment: nullable(string(10000)), borderColor: color, fillColor: nullable(color), fillOpacity: number(0, 1) }, ['id']),
  action('clips.delete', '클립 삭제', 'Delete a specific saved clip by ID.', 'change', { id }, ['id']),
  action('clips.retry_ocr', '클립 OCR 재실행', 'Queue a new OCR job for one existing clip.', 'job', { id }, ['id']),
  action('calendar.month', '독서 달력', 'Read reading history and plans for a month; first is YYYY-MM-01.', 'read', { first: { ...name, pattern: '^\\d{4}-\\d{2}-01$' }, zone: string(100) }, ['first']),
  action('calendar.books', '독서 계획용 책 검색', 'Search books to use in reading plans.', 'read', { query: string(2048) }, ['query']),
  action('calendar.count', '독서 계획용 총 페이지 조회', 'Read the actual total page count used by the reading plan model.', 'read', { ...book,source:string(),mountId:id }, ['folder', 'filename']),
  action('calendar.plan', '독서 계획 저장', 'Add or edit a reading plan. weekdays are integers 0 Sunday to 6 Saturday.', 'change', { ...book, source: string(), mountId: id, id, start: { ...name, pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, weekdays: array(integer(0, 6), 7), daily: page, total: page }, ['folder', 'filename', 'start', 'weekdays', 'daily', 'total']),
  action('calendar.delete_plan', '독서 계획 삭제', 'Remove a plan by id. first is the month (YYYY-MM-01) in which calendar.month listed the plan; the approval card reads the plan from it.', 'change', { id, first: { ...name, pattern: '^\\d{4}-\\d{2}-01$' } }, ['id', 'first']),
  action('sharing.recipients', '공유 대상 목록', 'List users to whom the current account may share PDF books.', 'read'),
  action('sharing.inbox', '받은 책', 'List books shared with the current account.', 'read'),
  action('sharing.grants', '책 공유 상태', 'List existing access grants for one PDF.', 'read', book, ['folder', 'filename']),
  action('sharing.send_book', '책 공유', 'Share a specific book with an explicitly requested recipient ID from sharing.recipients.', 'change', { ...book, recipient: id }, ['folder', 'filename', 'recipient']),
  action('sharing.send_tag', '태그 책 공유', 'Share every book with a specified tag with the requested recipient.', 'change', { tag: name, recipient: id }, ['tag', 'recipient']),
  action('sharing.revoke', '공유 취소', 'Revoke the explicit grant ID.', 'change', { id }, ['id']),
  action('sharing.dismiss', '받은 책 숨기기', 'Dismiss the shared-book inbox entry by ID.', 'change', { id }, ['id']),
  action('sharing.book', '공유 받은 책 정보', 'Read a shared book and its actual version ID.', 'read', { id }, ['id']),
  action('sharing.progress', '공유 받은 책 읽기 위치', 'Read the saved shared-document page for its version.', 'read', { id,version:id }, ['id']),
  action('sharing.set_progress', '공유 받은 책 위치 저장', 'Save the reading position of a shared document using its version.', 'change', { id,version:id,page }, ['id','page']),
  action('drive.books', '외부 드라이브 책 목록', 'List a collection of PDF books indexed in external drives. Credentials are excluded from results.', 'read', { collection: choices('favorites', 'tags', 'myClips') }),
  action('drive.open_book', '외부 드라이브 책 열기', 'Open the exact mounted Drive PDF through its actual reader URL.', 'viewer', { ...driveBook,filename,folderName:name,folderId:id,clips:boolean }, ['mountId','fileId','filename']),
  action('drive.mounts', '외부 드라이브 연결 목록', 'Read available drive accounts and mount IDs with credential fields excluded.', 'read'),
  action('drive.connect', '외부 드라이브 계정 연결', 'Start the regular Google Drive sign-in and consent flow in the native browser interface.', 'job', {}, []),
  action('drive.cancel_connect', '외부 드라이브 연결 취소', 'Cancel the pending native Drive-account pairing.', 'change', {}, []),
  action('drive.connection_state', '외부 드라이브 인증 상태', 'Read pending Drive sign-in state and connected account count without returning authorization codes or pairing tokens.', 'read', {}, []),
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
  action('settings.model_defaults', 'AI 기본 모델 조회', 'Read the default AI model of each role with its server and model names. Answer with the names, not the ids. No authentication data.', 'read'),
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
  action('settings.account_open', '계정 보안 설정 열기', 'Open the native account settings interface for password changes, sign-out or account deletion. Passwords are entered directly there.', 'viewer', {}, []),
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
