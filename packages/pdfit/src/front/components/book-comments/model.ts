import {
  BOOK_COMMENT_IMAGE_BYTES, BOOK_COMMENT_IMAGE_LIMIT, BOOK_COMMENT_IMAGE_NAME_LIMIT,
  bookCommentUrl, isBookCommentImageType, parseBookComment, parseBookCommentQuiz, parseBookCommentPage, parseBookCommentReferencePages,
  BOOK_COMMENT_QUIZ_MAX_CHOICES, BOOK_COMMENT_QUIZ_MIN_CHOICES,
  type BookCommentImage, type BookCommentPage, type BookCommentQuiz, type CommentBook,
} from '../../../common/protocol/book-comments/index.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { publishBookCommentChange } from './countModel.js';
import { subscribeBookContentChanges } from '../../model/bookContentEvents.js';
import { localPageRevision, pageRevisionHeaders } from '../../api/pageRevision.js';

type Mode = 'read' | 'create' | 'edit' | 'delete';
type ListFilter = 'latest' | 'current';
type DraftImage = BookCommentImage & { file?: File };
type DraftChoice = { key: string; text: string; note: string };
type DraftQuiz = { choices: DraftChoice[]; correct: number; explanation: string };

const draftChoice = (text = '', note = ''): DraftChoice => ({ key: createBrowserUuid(), text, note });

function toDraftQuiz(quiz?: BookCommentQuiz): DraftQuiz {
  return quiz
    ? { choices: quiz.choices.map((text, i) => draftChoice(text, quiz.feedback?.[i])), correct: quiz.correct, explanation: quiz.explanation ?? '' }
    : { choices: [draftChoice(), draftChoice(), draftChoice()], correct: -1, explanation: '' };
}

/** Untouched rows are dropped; anything else incomplete is rejected. */
function fromDraftQuiz({ choices, correct, explanation }: DraftQuiz) {
  const kept = choices.map((choice, index) => ({ ...choice, index })).filter(({ text, note }) => text.trim() || note.trim());
  return parseBookCommentQuiz({ choices: kept.map(({ text }) => text), feedback: kept.map(({ note }) => note),
    correct: kept.findIndex(({ index }) => index === correct), explanation });
}

function parseReferencePageInput(value: string) {
  const tokens = value.split(/[,，、،\s]+/).filter(Boolean);
  if (tokens.some((token) => !/^\d+$/.test(token))) return null;
  return parseBookCommentReferencePages(tokens.map(Number));
}

async function encodeImage({ id, name, file }: DraftImage) {
  if (!file) return { id };
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return { id, name, mimeType: file.type, base64 };
}

class BookCommentsModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private boardVersion = 0;
  private book: CommentBook | null = null;
  private changeOrigin: string | undefined;
  private unsubscribeChanges: (() => void) | undefined;
  private readRequest: AbortController | null = null;
  private draftId = '';
  private requestedPage = 1;
  private viewerPage: number | undefined;
  private refreshOnRead = false;
  private targetId?: string;
  private revision?: string | null;
  private nextRevision?: string | null;

  page: BookCommentPage | null = null;
  filter: ListFilter = 'latest';
  // Chosen quiz answers, keyed by comment id and revision. One book's session; cleared by open().
  readonly quizAnswers = new Map<string, number>();
  mode: Mode = 'read';
  selectedId: string | null = null;
  loading = false;
  saving = false;
  error: 'load' | 'save' | null = null;
  get library() { return this.book?.library === true; }
  draftBook: CommentBook | null = null;
  setDraftBook(book: CommentBook | null) { this.draftBook = book; this.emit(true); }
  draftImages: DraftImage[] = [];
  draftReferencePages = '';
  imageError = false;
  referencePagesError = false;
  draftQuiz: DraftQuiz | null = null;
  quizError = false;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getVersion = () => this.version;

  getBoardVersion = () => this.boardVersion;

  private emit(draftOnly = false) {
    if (!draftOnly) this.boardVersion += 1;
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }

  open(book: CommentBook, viewerPage?: number, targetId?: string, revision?: string | null) {
    this.unsubscribeChanges?.();
    this.changeOrigin = createBrowserUuid();
    this.book = book;
    const refresh = () => {
      if (this.mode === 'read') void this.load(this.requestedPage);
      else this.refreshOnRead = true;
    };
    if (book.library) {
      window.addEventListener('library-comments-changed', refresh);
      this.unsubscribeChanges = () => window.removeEventListener('library-comments-changed', refresh);
    } else this.unsubscribeChanges = subscribeBookContentChanges(book, (kind) => {
      if (kind === 'comments') refresh();
    }, this.changeOrigin);
    this.revision = this.nextRevision = revision;
    this.page = null;
    this.viewerPage = viewerPage;
    this.targetId = targetId;
    this.filter = 'latest';
    this.refreshOnRead = false;
    this.mode = 'read';
    this.selectedId = null;
    this.saving = false;
    this.draftImages = [];
    this.imageError = false;
    this.referencePagesError = false;
    this.draftQuiz = null;
    this.quizError = false;
    this.quizAnswers.clear();
    void this.load(1);
  }

  refreshPageRevision(revision?: string | null) {
    if (!this.book || this.nextRevision === revision) return;
    this.nextRevision = revision;
    if (this.mode === 'read') void this.load(this.requestedPage);
    else this.refreshOnRead = true;
  }

  close() {
    const wasLibrary = this.library;
    this.unsubscribeChanges?.();
    this.unsubscribeChanges = undefined;
    this.readRequest?.abort();
    this.book = null;
    this.page = null;
    this.draftImages = [];
    if (wasLibrary) this.emit();
  }

  async load(page: number) {
    if (!this.book) return;
    this.requestedPage = page;
    this.readRequest?.abort();
    const request = new AbortController();
    this.readRequest = request;
    this.loading = true;
    this.error = null;
    this.emit();
    try {
      const query = new URLSearchParams({ page: String(page) });
      if (this.targetId) query.set('id', this.targetId);
      if (this.filter === 'current' && this.viewerPage !== undefined) query.set('referencePage', String(this.viewerPage));
      const book = this.book;
      const revision = this.nextRevision ?? (book.library || book.driveFileId ? undefined :
        await localPageRevision(book.folder, book.filename, request.signal));
      const response = await fetch(`${bookCommentUrl(book)}&${query}`, { signal: request.signal });
      const result = response.ok ? parseBookCommentPage(await response.json()) : null;
      if (!result) throw new Error('Unable to load book comments.');
      if (!request.signal.aborted) {
        this.revision = revision;
        this.page = result;
      }
    } catch {
      if (!request.signal.aborted) this.error = 'load';
    } finally {
      if (!request.signal.aborted) {
        this.loading = false;
        this.emit();
      }
    }
  }

  retry = () => void this.load(this.requestedPage);

  setViewerPage = (page: number) => {
    if (!this.book || page === this.viewerPage) return;
    this.viewerPage = page;
    if (this.filter !== 'current') return;
    this.requestedPage = 1;
    if (this.mode === 'read') {
      void this.load(1);
    } else {
      this.refreshOnRead = true;
    }
  };

  answerQuiz(key: string, choice: number | undefined) {
    if (choice === undefined) this.quizAnswers.delete(key);
    else this.quizAnswers.set(key, choice);
    this.emit();
  }

  setFilter(filter: ListFilter) {
    if (filter === this.filter || this.mode !== 'read') return;
    this.filter = filter;
    return this.load(1);
  }

  setMode(mode: Mode, commentId: string | null = null) {
    this.mode = mode;
    this.selectedId = commentId;
    this.error = null;
    this.imageError = false;
    this.referencePagesError = false;
    const comment = mode === 'edit' ? this.page?.comments.find(({ id }) => id === commentId) : undefined;
    this.draftBook = comment?.referenceBook ?? null;
    this.draftImages = comment?.images?.slice() ?? [];
    this.draftQuiz = comment?.quiz ? toDraftQuiz(comment.quiz) : null;
    this.quizError = false;
    this.draftReferencePages = comment?.referencePages?.join(', ') ?? String(this.viewerPage ?? '');
    if (mode === 'create') this.draftId = createBrowserUuid();
    if (mode === 'read' && this.refreshOnRead) {
      this.refreshOnRead = false;
      void this.load(this.requestedPage);
    } else {
      this.emit();
    }
  }

  private editQuiz(change: (quiz: DraftQuiz) => DraftQuiz) {
    if (this.saving || !this.draftQuiz) return;
    this.draftQuiz = change(this.draftQuiz);
    this.quizError = false;
    this.emit(true);
  }

  toggleQuiz() {
    if (this.saving || (this.mode !== 'create' && this.mode !== 'edit')) return;
    this.draftQuiz = this.draftQuiz ? null : toDraftQuiz();
    this.quizError = false;
    this.emit(true);
  }

  setChoice(index: number, field: 'text' | 'note', value: string) {
    this.editQuiz((quiz) => ({ ...quiz, choices: quiz.choices.map((choice, i) => i === index ? { ...choice, [field]: value } : choice) }));
  }

  setCorrectChoice(correct: number) { this.editQuiz((quiz) => ({ ...quiz, correct })); }

  setExplanation(explanation: string) { this.editQuiz((quiz) => ({ ...quiz, explanation })); }

  addChoice() {
    this.editQuiz((quiz) => quiz.choices.length >= BOOK_COMMENT_QUIZ_MAX_CHOICES ? quiz
      : { ...quiz, choices: [...quiz.choices, draftChoice()] });
  }

  removeChoice(index: number) {
    this.editQuiz((quiz) => quiz.choices.length <= BOOK_COMMENT_QUIZ_MIN_CHOICES ? quiz : {
      ...quiz,
      choices: quiz.choices.filter((_, i) => i !== index),
      correct: quiz.correct === index ? -1 : quiz.correct > index ? quiz.correct - 1 : quiz.correct,
    });
  }

  dismissQuizError = () => {
    this.quizError = false;
    this.emit(true);
  };

  addImages(files: File[]) {
    if (this.saving || (this.mode !== 'create' && this.mode !== 'edit')) return;
    this.imageError = false;
    for (const file of files) {
      const name = file.name.trim().slice(0, BOOK_COMMENT_IMAGE_NAME_LIMIT);
      if (!name || !file.size || file.size > BOOK_COMMENT_IMAGE_BYTES || !isBookCommentImageType(file.type) ||
        this.draftImages.length >= BOOK_COMMENT_IMAGE_LIMIT) {
        this.imageError = true;
        continue;
      }
      this.draftImages.push({ id: createBrowserUuid(), name, file });
    }
    this.emit(true);
  }

  removeImage(id: string) {
    if (this.saving) return;
    this.draftImages = this.draftImages.filter((image) => image.id !== id);
    this.imageError = false;
    this.emit(true);
  }

  dismissImageError = () => {
    this.imageError = false;
    this.emit(true);
  };

  clearReferencePagesError = () => {
    if (!this.referencePagesError) return;
    this.referencePagesError = false;
    this.emit(true);
  };

  async save(body?: string, pageInput = '') {
    const book = this.book;
    const mode = this.mode;
    const revision = this.revision;
    const origin = this.changeOrigin;
    if (!book || mode === 'read' || this.saving) return;
    const id = mode === 'create' ? this.draftId : this.selectedId;
    if (!id || (mode !== 'delete' && !body?.trim() && !this.draftImages.length)) return;
    const referencePages = mode === 'delete' ? undefined : parseReferencePageInput(pageInput);
    this.referencePagesError = referencePages === null;
    if (this.referencePagesError) {
      this.emit(true);
      return;
    }
    // undefined keeps the stored quiz, null removes it.
    let quiz: BookCommentQuiz | null | undefined;
    if (mode !== 'delete' && this.draftQuiz) {
      quiz = body?.trim() ? fromDraftQuiz(this.draftQuiz) : null;
      this.quizError = !quiz;
      if (this.quizError) {
        this.emit(true);
        return;
      }
    } else if (mode === 'edit' && this.page?.comments.find((comment) => comment.id === id)?.quiz) {
      quiz = null;
    }
    this.saving = true;
    this.error = null;
    this.emit();
    try {
      const images = mode === 'delete' ? undefined : await Promise.all(this.draftImages.map(encodeImage));
      const response = await fetch(`${bookCommentUrl(book)}&id=${encodeURIComponent(id)}`, mode === 'delete'
        ? { method: 'DELETE' }
        : { method: mode === 'create' ? 'POST' : 'PATCH', headers: { 'Content-Type': 'application/json', ...pageRevisionHeaders(revision) }, body: JSON.stringify({ body: body ?? '', images, referencePages, quiz, ...(book.library && { referenceBook: this.draftBook }) }) });
      if (!response.ok || (mode !== 'delete' && !parseBookComment(await response.json()))) throw new Error('Unable to save book comment.');
      if (!book.library) publishBookCommentChange(book, mode !== 'edit', origin);
      if (this.changeOrigin !== origin || this.book !== book) return;
      this.mode = 'read';
      this.selectedId = null;
      this.draftImages = [];
      this.imageError = false;
      this.refreshOnRead = false;
      void this.load(mode === 'create' ? 1 : this.requestedPage);
    } catch {
      if (this.changeOrigin === origin && this.book === book) this.error = 'save';
    } finally {
      if (this.changeOrigin === origin && this.book === book) {
        this.saving = false;
        this.emit();
      }
    }
  }
}

export const bookCommentsModel = new BookCommentsModel();
// The modeless library panel can stay open while a book card uses its own editor.
export const libraryCommentsModel = new BookCommentsModel();
export const viewerBookCommentsModel = new BookCommentsModel();
