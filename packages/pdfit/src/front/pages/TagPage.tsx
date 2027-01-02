import { PopupDialog } from '../components/viewer-popup/Popup.js';
import { libraryViewPreference } from '../model/libraryViewPreference.js';
import RefreshIcon from '@mui/icons-material/Refresh';
import ViewListIcon from '@mui/icons-material/ViewList';
import GridViewIcon from '@mui/icons-material/GridView';
import FolderDestinationPicker from '../components/FolderDestinationPicker';
import { useEventCallback } from '@mui/material/utils';
import React, { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import { UNTAGGED_CHANGED_EVENT } from '../model/untagged.js';
import { RECENT_BOOKS_CHANGED_EVENT } from '../model/recentBooks.js';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Box, Typography, ToggleButton, ToggleButtonGroup,
  CircularProgress, Alert, Chip, IconButton, Tooltip,
  DialogTitle, DialogContent, DialogActions, Button,
  MenuItem, Select, FormControl, InputLabel, Autocomplete,
} from '@mui/material';
import PictureAsPdfIcon from '@mui/icons-material/PictureAsPdf';
import LocalOfferIcon from '@mui/icons-material/LocalOffer';
import LabelOffOutlinedIcon from '@mui/icons-material/LabelOffOutlined';
import StarIcon from '@mui/icons-material/Star';
import ScheduleIcon from '@mui/icons-material/Schedule';
import DriveFileMoveIcon from '@mui/icons-material/DriveFileMove';
import DeleteIcon from '@mui/icons-material/Delete';
import TagHeaderActions from './TagHeaderActions.js';
import { tagFoldersModel } from '../model/tagFoldersModel.js';
import { tagsApi, BookRef, type TagSummary } from '../api/tags';
import { LibraryRefreshEvent, refreshLibrary } from '../model/libraryRefresh.js';
import { foldersApi, FolderInfo } from '../api/folders';
import { favoritesApi } from '../api/favorites';
import { favoritesModel } from '../model/favoritesModel';
import { FAVORITE_COLOR } from '../components/FavoriteToggle';
import LibraryBookItem from '../components/LibraryBookItem.js';
import FreeDriveBookItem from '../components/FreeDriveBookItem.js';
import { preserveLibrarySnapshot } from '../model/libraryControls.js';
import LibraryBookCollection, { libraryRowKeys } from '../components/LibraryBookCollection.js';
import PdfListHeader from '../components/PdfListHeader';
import LibraryFixedControls from '../components/LibraryFixedControls';
import TagColorPicker from '../components/TagColorPicker';
import BookTagDialog from '../components/BookTagDialog.js';
import TagGlyph from '../components/TagGlyph.js';
import { DEFAULT_TAG_ICON, type TagIconName } from '../../shared/tagDetails.js';
import { useTagMutationLocks } from '../components/useTagMutationLocks';
import { folderLibraryModel } from '../model/folderLibraryModel';
import { usePdfitI18n } from '../i18n/usePdfitI18n';
import { publishTagSummaryOptimistic } from '../model/tagSummaryEvents';
import { subscribeTagChanges, subscribeTagDetailsChanges, tagNameFromPath, tagPath } from '../model/tagDetailsEvents.js';
import { changeFreeDriveBook } from '../model/freeDriveModel.js';
import TagNoticeSnackbar, { type TagNotice } from '../components/TagNoticeSnackbar';
import BookMetadataDialog, { type BookMetadataTarget } from '../components/BookMetadataDialog';
import { usePdfitFrontConfig } from '../context';
import { isPendingUploadDriveFileId } from '../viewer/openViewer';
import { RSC } from './resource.js';

interface TagDialogState {
  folder: string;
  file: string;
  driveFileId?: string;
  currentTags: string[];
}

const bookIdentity = (book: Pick<BookRef, 'folder' | 'filename' | 'driveFileId' | 'freeDrive'>) =>
  book.freeDrive ? `drive:${book.freeDrive.mountId}/${book.freeDrive.fileId}` : book.driveFileId ?? `${book.folder}/${book.filename}`;

/**
 * `untagged`이면 `/tag/:name` 대신 태그가 하나도 없는 문서를 보여 주는 "미분류" 보기이고,
 * `favorites`와 `recent`는 각각 즐겨찾기와 신규등록 문서를 모아 보여 준다.
 */
const skipFavoritesSubscription = () => () => {};
const emptyFavoritesSnapshot = () => 0;

type SelectionBook = BookRef & { removeFromSelection?: () => Promise<void> };

interface LibrarySelection {
  title: React.ReactNode;
  load: () => Promise<SelectionBook[]>;
  listTestId?: string;
  empty: string;
}

export default function TagPage({ untagged = false, favorites = false, recent = false, selection }: {
  untagged?: boolean; favorites?: boolean; recent?: boolean; selection?: LibrarySelection;
} = {}) {
  const loadSelection = selection?.load;
  const { t, ui } = usePdfitI18n();
  const { bookMetadataEnabled, bookResearchAccess, serverThumbnails, navigationGuard } = usePdfitFrontConfig();
  const { pathname } = useLocation();
  const navigate = useNavigate();

  const tagName = tagNameFromPath(pathname) ?? '';

  useSyncExternalStore(libraryViewPreference.subscribe, libraryViewPreference.getVersion);
  const libraryView = libraryViewPreference.view;
  const [refreshing, setRefreshing] = useState(false);
  const [books, setBooks] = useState<SelectionBook[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<TagSummary>();
  const activeTag = tagName && summary?.name === tagName && !selection && !recent && !untagged && !favorites ? summary : undefined;
  const tagColor = activeTag?.color ?? '#22c55e';
  const tagIcon = activeTag?.icon;
  const [tagColors, setTagColors] = useState<Record<string, string>>({});
  const [tagIcons, setTagIcons] = useState<Record<string, TagIconName | undefined>>({});
  const booksRequest = useRef(0);
  // 태그에 문서가 아무리 많아도 위에서부터 조금씩 붙여 첫 화면이 멈추지 않게 한다.

  /** `${folder}/${filename}` → 태그 목록 */
  const [bookTags, setBookTags] = useState<Record<string, string[]>>({});

  // ─── 이동 다이얼로그 ──────────────────────────────────────
  const [moveDialog, setMoveDialog] = useState<{ folder: string; file: string; driveFileId?: string } | null>(null);
  const [allFolders, setAllFolders] = useState<FolderInfo[]>([]);
  const [moveTarget, setMoveTarget] = useState('');
  const [moving, setMoving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<SelectionBook | null>(null);

  // ─── 태그 다이얼로그 ──────────────────────────────────────
  const [tagDialog, setTagDialog] = useState<TagDialogState | null>(null);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [tagLoading, setTagLoading] = useState(false);
  const tagRequest = useRef(0);
  const locks = useTagMutationLocks();
  /** 태그 다이얼로그가 연 책. 다이얼로그 안의 잠금은 그 책 하나만 따른다. */
  const dialogBookKey = tagDialog ? (tagDialog.driveFileId ?? `${tagDialog.folder}/${tagDialog.file}`) : null;
  const dialogBusy = dialogBookKey !== null && locks.isBookBusy(dialogBookKey);
  const [tagNotice, setTagNotice] = useState<TagNotice | null>(null);
  const [metadataTarget, setMetadataTarget] = useState<BookMetadataTarget | null>(null);

  const keys = useMemo(() => libraryRowKeys(books, bookIdentity), [books]);

  const openDocumentMetadata = async (book: BookRef) => {
    if (isPendingUploadDriveFileId(book.driveFileId)) { setTagNotice({ message: t('pdfStillUploading'), severity: 'info' }); return; }
    let driveFileId = book.driveFileId;
    if (!driveFileId) {
      try {
        await foldersApi.refresh();
        driveFileId = (await foldersApi.listFiles(book.folder)).find((file) => file.name === book.filename)?.driveFileId;
      } catch { driveFileId = undefined; }
    }
    if (!driveFileId) { setTagNotice({ message: ui("문서 정보를 열기 위한 파일 ID를 확인하지 못했습니다. 새로고침 후 다시 시도해 주세요."), severity: 'error' }); return; }
    setMetadataTarget({ driveFileId, filename: book.filename });
  };

  // ─── 초기 로드 ────────────────────────────────────────────
  const loadBooks = useCallback(async (background = false) => {
    if (!tagName && !untagged && !favorites && !recent && !loadSelection) return;
    const request = ++booksRequest.current;
    if (!background) setLoading(true);
    setError(null);
    try {
      const loadTaggedBooks = loadSelection ?? (recent ? foldersApi.listRecentBooks : favorites ? favoritesApi.listBooks : () => tagsApi.listBooks(tagName));
      const [data, summaries] = untagged
        ? [await tagsApi.listUntaggedBooks(), []] as const
        : await Promise.all([loadTaggedBooks(), tagsApi.listSummary()]);
      if (request !== booksRequest.current) return;
      if (!untagged) {
        setSummary(summaries.find(item => item.name === tagName));
        setTagColors(current => preserveLibrarySnapshot(current, Object.fromEntries(summaries.map((item) => [item.name, item.color]))));
        setTagIcons(current => preserveLibrarySnapshot(current, Object.fromEntries(summaries.map((item) => [item.name, item.icon]))));
      }
      setBooks(current => preserveLibrarySnapshot(current, data));
      const tags = Object.fromEntries(data.map(book => [bookIdentity(book), book.tags]));
      setBookTags(current => preserveLibrarySnapshot(current, tags));
    } catch (e) {
      if (request === booksRequest.current) setError(e instanceof Error ? e.message : ui("로드 실패"));
    } finally {
      if (request === booksRequest.current) setLoading(false);
    }
  }, [tagName, untagged, favorites, recent, loadSelection]);

  const refreshBooks = async () => {
    setRefreshing(true);
    try {
      if (recent) await refreshLibrary();
      else if (tagName) await Promise.all([loadBooks(true), tagFoldersModel.load()]);
      else await loadBooks(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ui("새로고침에 실패했습니다."));
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadBooks();
    return () => { booksRequest.current += 1; };
  }, [loadBooks]);
  useEffect(() => subscribeTagChanges(() => { if (tagName || loadSelection) void loadBooks(true); }), [loadBooks, tagName, loadSelection]);

  useEffect(() => {
    const reload = () => void loadBooks(true);
    window.addEventListener('book-renamed', reload);
    return () => window.removeEventListener('book-renamed', reload);
  }, [loadBooks]);

  useEffect(() => subscribeTagDetailsChanges(({ previousName, name }) => {
    if (previousName === name) return;
    if (previousName === tagName) {
      if (tagNameFromPath(window.location.pathname) === previousName) {
        const path = tagPath(name);
        navigate(navigationGuard?.(path) ?? path, { replace: true });
      }
      return;
    }
    void loadBooks(true);
    setTagDialog((current) => current && { ...current, currentTags: current.currentTags.map((tag) => tag === previousName ? name : tag) });
    setAllTags((current) => current.map((tag) => tag === previousName ? name : tag));
  }), [loadBooks, tagName, navigate, navigationGuard]);


  // 즐겨찾기 보기: 별을 꺼서 즐겨찾기가 아니게 된 책은 바로 목록에서 뺀다. 모델이 서버에서 한 번 받아오기 전에는
  // 모든 책이 '꺼짐'으로 보이므로 그때는 건드리지 않는다.
  const favoritesVersion = useSyncExternalStore(
    favorites ? favoritesModel.subscribe : skipFavoritesSubscription,
    favorites ? favoritesModel.getVersion : emptyFavoritesSnapshot,
    emptyFavoritesSnapshot,
  );
  useEffect(() => {
    if (!favorites || !favoritesModel.isLoaded()) return;
    setBooks((prev) => {
      const kept = prev.filter((book) => favoritesModel.stateOf(book.folder, book.filename) === 'on');
      return kept.length === prev.length ? prev : kept;
    });
  }, [favorites, favoritesVersion]);

  // 다른 창에서 즐겨찾기가 바뀌었거나 파일 점검이 행을 지웠을 때 목록을 다시 읽는다.
  useEffect(() => {
    if (!favorites) return;
    const reload = () => void loadBooks(true);
    window.addEventListener('favorites-changed', reload);
    return () => window.removeEventListener('favorites-changed', reload);
  }, [favorites, loadBooks]);

  useEffect(() => {
    const reload = (event: Event) => {
      if (event instanceof LibraryRefreshEvent) event.reads.push(loadBooks(true));
      else if (recent || loadSelection) void loadBooks(true);
    };
    if (loadSelection) window.addEventListener('focus', reload);
    window.addEventListener('folders-changed', reload);
    window.addEventListener(RECENT_BOOKS_CHANGED_EVENT, reload);
    return () => {
      if (loadSelection) window.removeEventListener('focus', reload);
      window.removeEventListener('folders-changed', reload);
      window.removeEventListener(RECENT_BOOKS_CHANGED_EVENT, reload);
    };
  }, [recent, loadBooks, loadSelection]);

  useEffect(() => {
    const reload = () => void loadBooks(true);
    window.addEventListener('tag-added', reload);
    if (tagName) window.addEventListener('book-tags-changed', reload);
    if (untagged) {
      window.addEventListener(UNTAGGED_CHANGED_EVENT, reload);
      window.addEventListener('tags-changed', reload);
    }
    return () => {
      window.removeEventListener('tag-added', reload);
      if (tagName) window.removeEventListener('book-tags-changed', reload);
      if (untagged) {
        window.removeEventListener(UNTAGGED_CHANGED_EVENT, reload);
        window.removeEventListener('tags-changed', reload);
      }
    };
  }, [untagged, loadBooks, tagName]);

  useEffect(() => {
    if (untagged) return;
    let active = true;
    let request = 0;
    const refreshColor = () => {
      const current = ++request;
      void tagsApi.listSummary().then((items) => {
        if (!active || current !== request) return;
        setTagColors(current => preserveLibrarySnapshot(current, Object.fromEntries(items.map((item) => [item.name, item.color]))));
        setTagIcons(current => preserveLibrarySnapshot(current, Object.fromEntries(items.map((item) => [item.name, item.icon]))));
        setSummary(items.find(item => item.name === tagName));
      }).catch(() => undefined);
    };
    window.addEventListener('tags-changed', refreshColor);
    return () => { active = false; window.removeEventListener('tags-changed', refreshColor); };
  }, [tagName, untagged]);

  // ─── 삭제 ─────────────────────────────────────────────────
  const confirmDeleteBook = async () => {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setConfirmDelete(null);
    try {
      if (target.removeFromSelection) {
        await target.removeFromSelection();
        window.dispatchEvent(new Event('folders-changed'));
        return;
      }
      await foldersApi.deleteFile(target.folder, target.filename, target.driveFileId);
      const targetIdentity = bookIdentity(target);
      setBooks((previous) => previous.filter((book) => bookIdentity(book) !== targetIdentity));
      folderLibraryModel.get(target.folder).removeFile(target.filename, target.driveFileId);
      window.dispatchEvent(new Event('folders-changed'));
    } catch (e) {
      setError(e instanceof Error ? e.message : ui("삭제 실패"));
    }
  };

  // ─── 이동 ─────────────────────────────────────────────────
  const openMoveDialog = useCallback(async (folder: string, filename: string, driveFileId?: string) => {
    const folders = await foldersApi.list();
    setAllFolders(folders.filter((f) => f.name !== folder));
    setMoveTarget('');
    setMoveDialog({ folder, file: filename, driveFileId });
  }, []);

  const handleMove = async () => {
    if (!moveDialog || !moveTarget) return;
    setMoving(true);
    try {
      await foldersApi.moveFile(moveDialog.folder, moveTarget, moveDialog.file, moveDialog.driveFileId);
      // 폴더가 바뀌어도 태그가 유지되므로 목록에서 폴더명만 갱신
      setBooks((prev) => prev.map((b) =>
        bookIdentity(b) === (moveDialog.driveFileId ?? `${moveDialog.folder}/${moveDialog.file}`)
          ? { ...b, folder: moveTarget }
          : b,
      ));
      const oldKey = moveDialog.driveFileId ?? `${moveDialog.folder}/${moveDialog.file}`;
      const newKey = moveDialog.driveFileId ?? `${moveTarget}/${moveDialog.file}`;
      setBookTags((prev) => {
        const { [oldKey]: tags, ...rest } = prev;
        return { ...rest, [newKey]: tags ?? [] };
      });
      folderLibraryModel.get(moveDialog.folder).removeFile(moveDialog.file, moveDialog.driveFileId);
      folderLibraryModel.invalidateFiles([moveTarget]);
      window.dispatchEvent(new Event('folders-changed'));
      setMoveDialog(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : ui("이동 실패"));
    } finally {
      setMoving(false);
    }
  };

  // ─── 태그 다이얼로그 ──────────────────────────────────────
  const openTagDialog = useCallback(async (folder: string, filename: string, driveFileId?: string) => {
    const key = driveFileId ?? `${folder}/${filename}`;
    setTagDialog({ folder, file: filename, driveFileId, currentTags: bookTags[key] ?? [] });
    const request = ++tagRequest.current;
    setTagLoading(true);
    try {
      const [currentTags, globalTags, summaries] = await Promise.all([
        tagsApi.listForBook(folder, filename, driveFileId),
        tagsApi.list(),
        tagsApi.listSummary(),
      ]);
      if (request !== tagRequest.current) return;
      setTagDialog({ folder, file: filename, driveFileId, currentTags });
      setAllTags(globalTags);
      setTagColors(prev => preserveLibrarySnapshot(prev, Object.fromEntries(summaries.map(item => [item.name, item.color]))));
      setTagIcons(prev => preserveLibrarySnapshot(prev, Object.fromEntries(summaries.map(item => [item.name, item.icon]))));
      setBookTags(prev => {
        const old = prev[key] ?? [];
        return old.length === currentTags.length && old.every((tag, i) => tag === currentTags[i])
          ? prev : { ...prev, [key]: currentTags };
      });
    } catch {
      if (request === tagRequest.current) setError(ui("태그 로드 실패"));
    } finally {
      if (request === tagRequest.current) setTagLoading(false);
    }
  }, [bookTags]);

  const handleAddTag = async (tag: string, tagInputColor: string) => {
    if (!tagDialog || !tag.trim()) return false;
    const trimmed = tag.trim();
    const isNewTag = !allTags.includes(trimmed);
    if (tagDialog.currentTags.includes(trimmed)) {
      setTagNotice({ message: ui("\"{p0}\"은(는) 이미 추가된 태그입니다.", { p0: trimmed }), severity: 'info' });
      return true;
    }
    const { folder, file, driveFileId } = tagDialog;
    const key = driveFileId ?? `${folder}/${file}`;
    if (!locks.begin('tag', key)) return false;
    setTagNotice({ message: ui("\"{p0}\" 태그를 추가하는 중입니다…", { p0: trimmed }), severity: 'info' });
    try {
      await tagsApi.addTag(folder, file, trimmed, driveFileId);
      if (isNewTag) {
        try {
          await tagsApi.updateColor(trimmed, tagInputColor);
          setTagColors((current) => ({ ...current, [trimmed]: tagInputColor }));
        } catch {
          setTagNotice({ message: ui("태그는 추가했지만 색상을 저장하지 못했습니다."), severity: 'error' });
          window.dispatchEvent(new Event('tags-changed'));
          return true;
        }
      }
      setTagDialog((prev) => prev && prev.file === tagDialog.file && prev.driveFileId === tagDialog.driveFileId && prev.folder === tagDialog.folder
        ? { ...prev, currentTags: [...prev.currentTags, trimmed] } : prev);
      setBookTags((prev) => ({ ...prev, [key]: [...(prev[key] ?? []), trimmed] }));
      setAllTags((prev) => prev.includes(trimmed) ? prev : [...prev, trimmed].sort());
      publishTagSummaryOptimistic(trimmed, 1);
      folderLibraryModel.get(folder).addTag(file, trimmed, driveFileId);
      // 미분류 목록에서는 태그가 붙은 순간 더 이상 미분류가 아니므로 목록에서 뺀다.
      if (untagged) setBooks((prev) => prev.filter((book) => bookIdentity(book) !== key));
      window.dispatchEvent(new Event('tags-changed'));
      setTagNotice({ message: ui("\"{p0}\" 태그가 추가되었습니다.", { p0: trimmed }), severity: 'success' });
      return true;
    } catch (e) {
      setTagDialog((prev) => prev && prev.file === tagDialog.file && prev.driveFileId === tagDialog.driveFileId && prev.folder === tagDialog.folder
        ? { ...prev, currentTags: prev.currentTags.filter((item) => item !== trimmed) } : prev);
      setBookTags((prev) => ({ ...prev, [key]: (prev[key] ?? []).filter((item) => item !== trimmed) }));
      folderLibraryModel.get(folder).removeTag(file, trimmed, driveFileId);
      const message = e instanceof Error ? e.message : ui("태그 추가 실패");
      setTagNotice({ message: ui("태그를 추가하지 못했습니다. {p0}", { p0: message }), severity: 'error' });
      return false;
    } finally {
      locks.end('tag', key);
    }
  };

  const handleRemoveTag = async (tag: string) => {
    if (!tagDialog) return;
    const { folder, file, driveFileId } = tagDialog;
    const key = driveFileId ?? `${folder}/${file}`;
    const removedBook = books.find((book) => bookIdentity(book) === key);
    if (!locks.begin('tag', key)) return;
    setTagNotice({ message: ui("\"{p0}\" 태그를 삭제하는 중입니다…", { p0: tag }), severity: 'info' });
    setTagDialog((prev) => prev ? { ...prev, currentTags: prev.currentTags.filter((item) => item !== tag) } : prev);
    setBookTags((prev) => ({ ...prev, [key]: (prev[key] ?? []).filter((item) => item !== tag) }));
    publishTagSummaryOptimistic(tag, -1);
    if (tag === tagName) setBooks((prev) => prev.filter((book) => bookIdentity(book) !== key));
    folderLibraryModel.get(folder).removeTag(file, tag, driveFileId);
    try {
      await tagsApi.removeTag(folder, file, tag, driveFileId);
      window.dispatchEvent(new Event('tags-changed'));
      setTagNotice({ message: ui("\"{p0}\" 태그가 삭제되었습니다.", { p0: tag }), severity: 'success' });
    } catch (e) {
      setTagDialog((prev) => prev && !prev.currentTags.includes(tag) ? { ...prev, currentTags: [...prev.currentTags, tag] } : prev);
      setBookTags((prev) => ({ ...prev, [key]: (prev[key] ?? []).includes(tag) ? (prev[key] ?? []) : [...(prev[key] ?? []), tag] }));
      publishTagSummaryOptimistic(tag, 1);
      if (tag === tagName && removedBook) setBooks((prev) => prev.some((book) => bookIdentity(book) === key) ? prev : [...prev, removedBook]);
      folderLibraryModel.get(folder).addTag(file, tag, driveFileId);
      const message = e instanceof Error ? e.message : ui("태그 삭제 실패");
      setTagNotice({ message: ui("태그를 삭제하지 못했습니다. {p0}", { p0: message }), severity: 'error' });
    } finally {
      locks.end('tag', key);
    }
  };

  const handleInlineRemoveTag = useCallback(async (folder: string, filename: string, tag: string, driveFileId?: string) => {
    const key = driveFileId ?? `${folder}/${filename}`;
    const removedBook = books.find((book) => bookIdentity(book) === key);
    if (!locks.begin('tag', key)) return;
    setTagNotice({ message: ui("\"{p0}\" 태그를 삭제하는 중입니다…", { p0: tag }), severity: 'info' });
    setBookTags((prev) => ({ ...prev, [key]: (prev[key] ?? []).filter((item) => item !== tag) }));
    if (tag === tagName) setBooks((prev) => prev.filter((book) => bookIdentity(book) !== key));
    folderLibraryModel.get(folder).removeTag(filename, tag, driveFileId);
    try {
      await tagsApi.removeTag(folder, filename, tag, driveFileId);
      window.dispatchEvent(new Event('tags-changed'));
      setTagNotice({ message: ui("\"{p0}\" 태그가 삭제되었습니다.", { p0: tag }), severity: 'success' });
    } catch (e) {
      setBookTags((prev) => ({ ...prev, [key]: (prev[key] ?? []).includes(tag) ? (prev[key] ?? []) : [...(prev[key] ?? []), tag] }));
      if (tag === tagName && removedBook) setBooks((prev) => prev.some((book) => bookIdentity(book) === key) ? prev : [...prev, removedBook]);
      folderLibraryModel.get(folder).addTag(filename, tag, driveFileId);
      const message = e instanceof Error ? e.message : ui("태그 삭제 실패");
      setTagNotice({ message: ui("태그를 삭제하지 못했습니다. {p0}", { p0: message }), severity: 'error' });
    } finally {
      locks.end('tag', key);
    }
  }, [books, locks, tagName]);

  const handleBookAutoTag = async (book: BookRef) => {
    const key = bookIdentity(book);
    if (!locks.begin('ai', key)) return;
    try {
      const result = await tagsApi.autoTag(book.folder, book.filename, book.driveFileId, (phase) => locks.setAutoTagPhase(key, phase));
      // 서버가 적용한 태그만 반영한다. 목록을 통째로 다시 불러오면 같은 화면에서
      // 동시에 돌고 있는 다른 책의 낙관적 갱신까지 덮어쓴다.
      setBookTags((prev) => {
        const current = prev[key] ?? [];
        const kept = current.filter((tag) => !result.removedTags.includes(tag));
        return { ...prev, [key]: [...kept, ...result.addedTags.filter((tag) => !kept.includes(tag))] };
      });
      const library = folderLibraryModel.get(book.folder);
      for (const tag of result.addedTags) { library.addTag(book.filename, tag, book.driveFileId); publishTagSummaryOptimistic(tag, 1); }
      for (const tag of result.removedTags) { library.removeTag(book.filename, tag, book.driveFileId); publishTagSummaryOptimistic(tag, -1); }
      // 보고 있는 태그가 떨어져 나갔다면 이 목록에 더는 속하지 않는다.
      if (tagName && result.removedTags.includes(tagName)) setBooks((prev) => prev.filter((item) => bookIdentity(item) !== key));
      window.dispatchEvent(new Event('tags-changed'));
    } catch (error) { setError(error instanceof Error ? error.message : t('aiTaggingFailed')); }
    finally { locks.end('ai', key); }
  };

  const openFolder = useCallback((folder: string, event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    navigate(`/folder/${encodeURIComponent(folder)}`);
  }, [navigate]);

  const { isAutoTagging, isBookBusy, autoTagPhase, autoTagSlotsFull } = locks;
  const moveRow = useEventCallback(openMoveDialog);
  const manageRowTags = useEventCallback(openTagDialog);
  const editRowMetadata = useEventCallback(openDocumentMetadata);
  const autoTagRow = useEventCallback(handleBookAutoTag);
  const removeRowTag = useEventCallback(handleInlineRemoveTag);
  const reloadRows = useEventCallback(loadBooks);
  const collection = useMemo(() => (
    <LibraryBookCollection view={libraryView} listTestId={recent ? 'recent-book-list' : selection?.listTestId} resetKey={pathname} items={books}
      renderItem={(book, index) => {
        const identity = bookIdentity(book);
        if (book.freeDrive) {
          const drive = book.freeDrive;
          return <FreeDriveBookItem key={keys[index]} view={libraryView} book={drive} folder={book.folder} filename={book.filename}
            size={book.size} modifiedAt={book.modified_at} tags={book.tags} tagColors={tagColors} tagIcons={tagIcons}
            change={async (value) => {
              await changeFreeDriveBook(drive.mountId, drive.fileId, value);
              await reloadRows(true);
            }} />;
        }
        const autoTagging = isAutoTagging(identity);
        return <LibraryBookItem key={keys[index]} view={libraryView}
          folder={book.folder} filename={book.filename} driveFileId={book.driveFileId}
          size={book.size} modifiedAt={book.modified_at} clipCount={book.clipCount} clipCountRevision={book.clipCountRevision}
          serverCover={serverThumbnails} tags={bookTags[identity] ?? []} tagColors={tagColors} tagIcons={tagIcons}
          onMove={(folder, filename) => void moveRow(folder, filename, book.driveFileId)}
          onDelete={() => setConfirmDelete(book)}
          onAutoTag={() => void autoTagRow(book)}
          autoTagging={autoTagging}
          autoTagPhase={autoTagPhase(identity)}
          autoTagDisabled={isBookBusy(identity) || (autoTagSlotsFull && !autoTagging)}
          onTagDelete={(folder, filename, tag) => removeRowTag(folder, filename, tag, book.driveFileId)}
          onManageTags={(folder, filename) => manageRowTags(folder, filename, book.driveFileId)}
          onEditMetadata={bookMetadataEnabled ? () => void editRowMetadata(book) : undefined}
        />;
      }} />
  ), [libraryView, recent, selection?.listTestId, pathname, books, keys, tagColors, tagIcons, bookTags, serverThumbnails,
    bookMetadataEnabled, isAutoTagging, autoTagPhase, isBookBusy, autoTagSlotsFull, moveRow, manageRowTags,
    editRowMetadata, autoTagRow, removeRowTag, reloadRows]);

  if (loading) {
    return <Box sx={{ display: 'flex', justifyContent: 'center', mt: 8 }}><CircularProgress /></Box>;
  }

  return (
    <Box>
      {/* 헤더 */}
      <Box sx={{ px: 1, py: 0, mb: 0.5 }}>
        <Box data-testid="tag-title-row" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, '& > .MuiIconButton-root': { p: 0 } }}>
          {selection ? selection.title : recent
            ? <ScheduleIcon aria-hidden sx={{ fontSize: 28, color: 'text.secondary' }} />
            : favorites
            ? <StarIcon aria-hidden data-testid="favorites-title-icon" sx={{ fontSize: 28, color: FAVORITE_COLOR }} />
            : untagged
            ? <LabelOffOutlinedIcon aria-hidden data-testid="untagged-title-icon" sx={{ fontSize: 28, color: 'text.secondary' }} />
            : <TagColorPicker icon={tagIcon && tagIcon !== DEFAULT_TAG_ICON
              ? <TagGlyph icon={tagIcon} sx={{ fontSize: 25, color: tagColor }} />
              : <Typography component="span" sx={{ fontSize: 28, fontWeight: 700, color: tagColor }}>#</Typography>}
              color={tagColor} size="medium" onChange={(color) => void tagsApi.updateColor(tagName, color).then(() => { setSummary(current => current?.name === tagName ? { ...current, color } : current); window.dispatchEvent(new Event('tags-changed')); })} />}
          <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, minWidth: 0 }}>
            {!selection && <Typography variant="h5" component={recent ? 'h1' : 'h5'} fontWeight={700} translate={favorites || untagged || recent ? undefined : 'no'} sx={{ minWidth: 0, overflowWrap: 'anywhere' }} data-testid={favorites ? 'favorites-title' : untagged ? 'untagged-title' : undefined}>{recent ? t(RSC.LIBRARY_RECENT_TITLE_TEXT) : favorites ? t('favorites') : untagged ? t('untagged') : tagName}</Typography>}
            <Chip data-testid="tag-document-count" label={t('pdfCount', { count: books.length })} size="small" color="primary" variant="outlined" sx={{ borderRadius: '4px', fontWeight: 600 }} />
          </Box>
          <Box data-testid="tag-header-actions" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, marginInlineStart: 'auto' }}>
            <Button data-testid="tag-refresh" size="small" variant="outlined" startIcon={<RefreshIcon />}
              disabled={refreshing} onClick={() => void refreshBooks()}>{t('refresh')}</Button>
            {activeTag && <TagHeaderActions key={activeTag.name} tag={activeTag} onError={setError} />}
          </Box>
        </Box>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}

      {/* PDF 목록 */}
      <Box>
        {books.length === 0 ? (
          <Box sx={{ py: 6, textAlign: 'center' }}>
            <PictureAsPdfIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 1 }} />
            <Typography color="text.secondary">{selection ? selection.empty : recent ? t(RSC.LIBRARY_RECENT_EMPTY_MESSAGE) : favorites ? t('noFavoritePdfs') : untagged ? t('noUntaggedPdfs') : t('noTaggedPdfs')}</Typography>
          </Box>
        ) : (
          <>
          <LibraryFixedControls>
          <Box data-testid="tag-list-toolbar" role="toolbar" aria-label={t('bookList')} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, px: 1, py: .5, borderTop: '1px solid', borderBottom: '1px solid', borderColor: 'divider' }}>
            <ToggleButtonGroup exclusive size="small" value={libraryView} onChange={(_, value: 'list' | 'covers' | null) => { if (value) libraryViewPreference.select(value); }} sx={{ ml: 'auto' }}>
              <ToggleButton value="list" aria-label={t('listView')}><ViewListIcon fontSize="small" /></ToggleButton>
              <ToggleButton value="covers" aria-label={t('coverView')}><GridViewIcon fontSize="small" /></ToggleButton>
            </ToggleButtonGroup>
          </Box>
          {libraryView === 'list' && <PdfListHeader />}
          </LibraryFixedControls>
          {collection}
          </>
        )}
      </Box>

      <BookMetadataDialog
        target={metadataTarget}
        onClose={() => setMetadataTarget(null)}
        onCoverChanged={() => window.dispatchEvent(new Event('folders-changed'))}
        canUseAiResearch={bookResearchAccess?.() ?? false}
      />

      {/* 이동 다이얼로그 */}
      <PopupDialog open={!!moveDialog} onClose={() => setMoveDialog(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{t('moveToFolder')}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {t('chooseMoveFolder')}
            <Box component="span" data-testid="move-document-filename" sx={{ display: 'block', mt: .75, overflowWrap: 'anywhere' }}>{ui("파일명")} : <Box component="span" translate="no">{moveDialog?.file}</Box></Box>
          </Typography>
          <FolderDestinationPicker folders={allFolders} value={moveTarget} onChange={setMoveTarget} disabled={moving} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setMoveDialog(null)} disabled={moving}>{t('cancel')}</Button>
          <Button variant="contained" onClick={handleMove} disabled={!moveTarget || moving}>
            {moving ? t('moving') : t('move')}
          </Button>
        </DialogActions>
      </PopupDialog>

      <PopupDialog open={!!confirmDelete} onClose={() => setConfirmDelete(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{t('deleteConfirmation')}</DialogTitle>
        <DialogContent><Typography translate="no">{t(confirmDelete?.removeFromSelection ? RSC.REMOVE_INCOMING : 'deletePdfQuestion', { name: confirmDelete?.filename ?? '' })}</Typography></DialogContent>
        <DialogActions>
          <Button color="error" onClick={() => setConfirmDelete(null)}>{t('cancel')}</Button>
          <Button color="error" variant="contained" sx={{ bgcolor: "error.dark", "&:hover": { bgcolor: "error.main" } }} onClick={() => void confirmDeleteBook()}>{t('delete')}</Button>
        </DialogActions>
      </PopupDialog>

      {/* 태그 관리 다이얼로그 */}
      {tagDialog && <BookTagDialog key={dialogBookKey} file={tagDialog.file} currentTags={tagDialog.currentTags}
        tags={allTags} colors={tagColors} loading={tagLoading} busy={dialogBusy}
        onAdd={handleAddTag} onRemove={handleRemoveTag} onClose={() => { ++tagRequest.current; setTagDialog(null); }} />}
      <TagNoticeSnackbar notice={tagNotice} onClose={() => setTagNotice(null)} />
    </Box>
  );
}
