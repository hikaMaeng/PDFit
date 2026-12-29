import { accountScopedName } from '../model/browserAccount.js';
import { LibraryControl } from '../model/libraryControls.js';
import React, { memo, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Box,
  Button,
  CircularProgress,
  Collapse,
  collapseClasses,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Drawer,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import CreateNewFolderIcon from '@mui/icons-material/CreateNewFolder';
import DeleteIcon from '@mui/icons-material/Delete';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import LabelOffOutlinedIcon from '@mui/icons-material/LabelOffOutlined';
import ViewQuiltOutlinedIcon from '@mui/icons-material/ViewQuiltOutlined';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import FolderIcon from '@mui/icons-material/Folder';
import ScheduleIcon from '@mui/icons-material/Schedule';
import FolderOutlinedIcon from '@mui/icons-material/FolderOutlined';
import ShareOutlinedIcon from '@mui/icons-material/ShareOutlined';
import FolderOffOutlinedIcon from '@mui/icons-material/FolderOffOutlined';
import CreateNewFolderOutlinedIcon from '@mui/icons-material/CreateNewFolderOutlined';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import TagIcon from '../components/HashTagIcon.js';
import TagEditDialog from '../components/TagEditDialog.js';
import TagFolderEditDialog from '../components/TagFolderEditDialog.js';
import TagGlyph from '../components/TagGlyph.js';
import TagNoticeSnackbar from '../components/TagNoticeSnackbar.js';
import { LibraryCommentsButton, LibraryCommentsPopup } from '../components/book-comments/LibraryCommentsButton.js';
import CalendarMonthOutlinedIcon from '@mui/icons-material/CalendarMonthOutlined';
import { RSC as CalendarRsc } from '../pages/calendar/resource.js';
import { CALENDAR_PAGE } from '../../common/protocol/calendar/index.js';
import LanguageIcon from '@mui/icons-material/Language';
import RefreshIcon from '@mui/icons-material/Refresh';
import SearchIcon from '@mui/icons-material/Search';
import ClearIcon from '@mui/icons-material/Clear';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { usePdfitFrontConfig } from '../context';
import { foldersApi, type FolderInfo } from '../api/folders';
import NameDialog from '../components/NameDialog.js';
import { isFolderOrChild, libraryFolderLabel, parentLibraryFolder } from '../../common/protocol/library-folder/index.js';
import { libraryFoldersModel, localFolderParent } from '../model/libraryFoldersModel.js';
import { tagsApi, type TagSummary } from '../api/tags';
import { normalizeTagFolderName, TAG_FOLDER_NAME_MAX, type TagFolder, type TagFolderDirection } from '../../common/protocol/tagFolders/index.js';
import { tagFoldersModel, type TagDragPayload } from '../model/tagFoldersModel.js';
import { folderLibraryModel } from '../model/folderLibraryModel';
import { listAllBookmarks } from '../api/bookmarks';
import { refreshCoverOverrides } from '../api/covers';
import { subscribeBookmarkChanges, type BookmarkChangeTarget } from '../model/bookmarkEvents.js';
import { bookClipCountModel } from '../model/bookClipCountModel.js';
import { bookCommentCountModel } from '../components/book-comments/countModel.js';
import type { PdfitLanguage } from '../model/languagePreference.js';
import { distinctTagColor } from '../../shared/tagColor.js';
import { UNTAGGED_CHANGED_EVENT, UNTAGGED_PATH } from '../model/untagged.js';
import { FAVORITES_PATH } from '../model/favorites.js';
import { RECENT_BOOKS_CHANGED_EVENT, RECENT_BOOKS_PATH } from '../model/recentBooks.js';
import { favoritesModel } from '../model/favoritesModel.js';
import { chunkStatusModel } from '../model/chunkStatusModel.js';
import StarRoundedIcon from '@mui/icons-material/StarRounded';
import { TAG_INDEX_PATH } from '../model/tagIndex.js';
import { TAG_SUMMARY_OPTIMISTIC_EVENT, type TagSummaryOptimisticDetail } from '../model/tagSummaryEvents.js';
import { subscribeTagDetailsChanges, tagNameFromPath, tagPath } from '../model/tagDetailsEvents.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { RSC } from './resource.js';
import SidebarPreferencesDialog from './SidebarPreferencesDialog.js';
import SidebarFolderSection from './SidebarFolderSection.js';
import { pdfitAppearancePreferenceModel } from '../model/appearancePreference.js';
import { backgroundSyncModel } from '../model/backgroundSyncModel.js';
import { useLibraryPointerDrag } from '../components/LibraryDragHandle.js';
import { sameSnapshot } from '../model/sameSnapshot.js';

export const LNB_WIDTH = 288;

export interface DragPayload {
  folder: string;
  filename: string;
  driveFileId?: string;
}

export const DRAG_TYPE = 'application/pdf-item';

const tagActionsSx = {
  display: 'flex', alignItems: 'center', alignSelf: 'stretch', flexShrink: 0, gap: 0.25,
  opacity: 0, transition: 'opacity 120ms ease',
  '&:hover, &:has(:focus-visible)': { opacity: 1 },
  '@media (hover: none)': { opacity: 1 },
} as const;

// Folder IDs keep collapsed rows closed after a rename. See docs/internals.md#태그-폴더.
const COLLAPSED_TAG_FOLDERS_KEY = 'pdfit.lnb.collapsedTagFolders';
type CollapsedTagFolders = { ids: Set<string>; legacyNames?: Set<string> };
function readCollapsedTagFolders(): CollapsedTagFolders {
  try {
    const value = JSON.parse(localStorage.getItem(accountScopedName(COLLAPSED_TAG_FOLDERS_KEY)) ?? 'null') as unknown;
    if (Array.isArray(value)) {
      return { ids: new Set(), legacyNames: new Set(value.filter((name): name is string => typeof name === 'string')) };
    }
    if (value && typeof value === 'object' && 'ids' in value && Array.isArray(value.ids)) {
      return { ids: new Set(value.ids.filter((id): id is string => typeof id === 'string')) };
    }
  } catch { /* Use the default when local storage is unavailable. */ }
  return { ids: new Set() };
}
function writeCollapsedTagFolders(ids: Set<string>): void {
  try { localStorage.setItem(accountScopedName(COLLAPSED_TAG_FOLDERS_KEY), JSON.stringify({ ids: [...ids] })); } catch { /* 저장소를 못 써도 이번 화면에서는 동작한다 */ }
}

const noopSubscribe = (_listener: () => void) => () => undefined;
const zeroVersion = () => 0;

function SidebarSearch({ query, contentSearch, onSubmit, sidebarDivider, sidebarHover, sidebarTextSecondary, selectedAccent }: {
  query: string | null;
  contentSearch: boolean;
  onSubmit: (value: string) => void;
  sidebarDivider: string;
  sidebarHover: string;
  sidebarTextSecondary: string;
  selectedAccent: string;
}) {
  const { t } = usePdfitI18n();
  const [searchText, setSearchText] = useState(query ?? '');
  useEffect(() => { if (query !== null) setSearchText(query); }, [query]);
  return (
    <Box
      component="form"
      role="search"
      data-testid="lnb-search"
      aria-label={t(contentSearch ? 'searchLibraryPlaceholder' : 'searchBooksPlaceholder')}
      onSubmit={(event) => {
        event.preventDefault();
        const value = searchText.trim();
        if (value) onSubmit(value);
      }}
      sx={{ display: 'flex', alignItems: 'center', gap: 0.75, px: 1.5, py: 1, flexShrink: 0, borderBottom: '1px solid', borderColor: sidebarDivider }}
    >
      <TextField
        fullWidth
        size="small"
        type="search"
        value={searchText}
        onChange={(event) => setSearchText(event.target.value)}
        placeholder={t(contentSearch ? 'searchLibraryPlaceholder' : 'searchBooksPlaceholder')}
        inputProps={{ 'aria-label': t(contentSearch ? 'searchLibraryPlaceholder' : 'searchBooksPlaceholder'), 'data-testid': 'lnb-search-input', maxLength: 200, enterKeyHint: 'search' }}
        InputProps={{
          endAdornment: searchText ? (
            <IconButton size="small" edge="end" data-testid="lnb-search-clear" aria-label={t('clearPdfSearch')} onClick={() => setSearchText('')} sx={{ color: sidebarTextSecondary }}>
              <ClearIcon sx={{ fontSize: 16 }} />
            </IconButton>
          ) : undefined,
        }}
        sx={{
          '& .MuiOutlinedInput-root': { height: 34, fontSize: '0.85rem' },
          // 브라우저 기본 검색 지우기 버튼은 위의 지우기 버튼과 겹치므로 숨긴다.
          '& input[type="search"]::-webkit-search-cancel-button': { display: 'none' },
        }}
      />
      <Tooltip title={t('searchButton')} placement="bottom" arrow>
        <span>
          <IconButton type="submit" data-testid="lnb-search-submit" aria-label={t('searchButton')} disabled={!searchText.trim()} size="small" sx={{ width: 34, height: 34, borderRadius: 1, color: selectedAccent, border: '1px solid', borderColor: sidebarDivider, '&:hover': { bgcolor: sidebarHover } }}>
            <SearchIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
    </Box>
  );
}

const getSidebarFavoriteCount = () => favoritesModel.isAvailable() ? favoritesModel.count() : -1;

function SidebarFavorites({ active, onSelect, sidebarTextPrimary, sidebarTextDisabled, sidebarHover, selectedNavigationBackground, selectedAccent }: {
  active: boolean;
  onSelect: () => void;
  sidebarTextPrimary: string;
  sidebarTextDisabled: string;
  sidebarHover: string;
  selectedNavigationBackground: string;
  selectedAccent: string;
}) {
  const { t } = usePdfitI18n();
  const favoriteCount = useSyncExternalStore(favoritesModel.subscribe, getSidebarFavoriteCount, getSidebarFavoriteCount);
  if (favoriteCount < 0) return null;
  return (
    <List dense disablePadding sx={{ pt: 0.5, pb: 0.25 }}>
      <ListItemButton
        data-testid="lnb-favorites"
        aria-label={t('favorites')}
        selected={active}
        onClick={onSelect}
        sx={{ borderRadius: 1, mx: 1, py: 0.6, color: sidebarTextPrimary, '&:hover': { bgcolor: sidebarHover }, '&.Mui-selected': { color: sidebarTextPrimary, backgroundColor: selectedNavigationBackground, boxShadow: `inset 3px 0 0 ${selectedAccent}`, '&:hover': { backgroundColor: selectedNavigationBackground } } }}
      >
        <ListItemIcon sx={{ minWidth: 28 }}><StarRoundedIcon aria-hidden sx={{ fontSize: 18, color: '#fbbf24' }} /></ListItemIcon>
        <ListItemText primary={<Typography variant="caption" fontWeight={700}>{t('favorites')}</Typography>} />
        <Typography data-testid="lnb-favorites-count" variant="caption" aria-hidden="true" sx={{ color: sidebarTextDisabled, fontSize: '0.68rem' }}>{favoriteCount}</Typography>
      </ListItemButton>
    </List>
  );
}

function SidebarSectionContent({ render }: { render: () => React.ReactNode }) {
  return render();
}

interface LNBProps {
  mobileOpen: boolean;
  onMobileClose: () => void;
}

function SidebarDisclosure({ control, children }: {
  control: LibraryControl<boolean>;
  children: (open: boolean, toggle: () => void) => React.ReactNode;
}) {
  const open = useSyncExternalStore(control.subscribe, control.read, control.read);
  return <>{children(open, () => control.set(!control.read()))}</>;
}

function TagFolderDisclosure({ control, folder, children }: {
  control: LibraryControl<CollapsedTagFolders>;
  folder: TagFolder;
  children: (open: boolean) => React.ReactNode;
}) {
  const isOpen = () => {
    const collapsed = control.read();
    return !collapsed.ids.has(folder.id) && !collapsed.legacyNames?.has(folder.name);
  };
  const open = useSyncExternalStore(control.subscribe, isOpen, isOpen);
  return <>{children(open)}</>;
}

const LNB = memo(function LNB({ mobileOpen, onMobileClose }: LNBProps) {
  const { language, t, ui } = usePdfitI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const activeTag = tagNameFromPath(location.pathname);
  const { appName, appVersion, extraSidebarItems, extraSidebarFooter, beforeFolders, extraFolderSections, navigationGuard, contentSearch, recentBooks, ShareDialog } = usePdfitFrontConfig();
  const go = (path: string) => navigate(navigationGuard?.(path) ?? path);
  const { languagePreference } = usePdfitFrontConfig();
  const sidebarLabel = (item: { path: string; label: string; localizedLabels?: Partial<Record<PdfitLanguage, string>> }) => item.path === '/settings'
    ? t('settings')
    : item.localizedLabels?.[language] ?? item.label;
  const commentsPanelId = useId();
  const commentsLauncher = useRef<HTMLButtonElement>(null);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  useSyncExternalStore(
    languagePreference?.model.subscribe ?? noopSubscribe,
    languagePreference?.model.getVersion ?? zeroVersion,
    languagePreference?.model.getVersion ?? zeroVersion,
  );
  const selectedLanguage = languagePreference?.model.language;
  useSyncExternalStore(pdfitAppearancePreferenceModel.subscribe, pdfitAppearancePreferenceModel.getVersion, pdfitAppearancePreferenceModel.getVersion);
  const colorMode = pdfitAppearancePreferenceModel.mode;
  const theme = useTheme();
  const sidebarBackground = colorMode === 'light' ? '#ffffff' : '#1b1b1d';
  const selectedNavigationBackground = colorMode === 'light' ? '#edf4ff' : '#2a2f36';
  const sidebarTextPrimary = colorMode === 'light' ? '#30343b' : theme.palette.text.primary;
  const sidebarTextSecondary = colorMode === 'light' ? '#626975' : theme.palette.text.secondary;
  const sidebarTextDisabled = colorMode === 'light' ? '#9298a2' : theme.palette.text.disabled;
  const sidebarDivider = colorMode === 'light' ? '#d2d2d2' : theme.palette.divider;
  const sidebarHover = colorMode === 'light' ? '#f7faff' : 'action.hover';
  const sidebarAccent = colorMode === 'light' ? '#626975' : theme.palette.primary.main;
  const selectedAccent = theme.palette.primary.main;
  const folderRowSx = {
    minWidth: 0,
    borderRadius: 1,
    mx: 1,
    marginInlineStart: 1,
    py: 0.5,
    color: sidebarTextPrimary,
    '&:hover': { backgroundColor: sidebarHover },
    '&.Mui-selected': {
      color: sidebarTextPrimary,
      backgroundColor: selectedNavigationBackground,
      boxShadow: `inset 3px 0 0 ${selectedAccent}`,
      '&:hover': { backgroundColor: selectedNavigationBackground },
    },
  };
  const subfolderRowSx = {
    ...folderRowSx,
    marginInlineStart: 3,
  };
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  const [dragDrawerOpen, setDragDrawerOpen] = useState(false);
  const folderHover = useRef<{ id: string; timer: number }>();

  useSyncExternalStore(libraryFoldersModel.subscribe, libraryFoldersModel.version, libraryFoldersModel.version);
  const { folders, loading } = libraryFoldersModel;
  const orderedFolders = useMemo(() => {
    const children = new Map<string, FolderInfo[]>();
    const top: FolderInfo[] = [];
    for (const folder of folders) {
      const parent = localFolderParent(folder);
      if (!parent) top.push(folder);
      else {
        const siblings = children.get(parent);
        if (siblings) siblings.push(folder);
        else children.set(parent, [folder]);
      }
    }
    return top.flatMap((folder) => [folder, ...(children.get(folder.name) ?? [])]);
  }, [folders]);
  const folderToReveal = useRef<string | null>(null);
  const createdFolderRow = useRef<HTMLLIElement | null>(null);
  const [tags, setTags] = useState<TagSummary[]>([]);
  const tagsRequest = useRef(0);
  const [shareTag, setShareTag] = useState<string | null>(null);
  const [editTag, setEditTag] = useState<(TagSummary & { id: string }) | null>(null);
  const [untaggedCount, setUntaggedCount] = useState(0);
  const [bookmarkCount, setBookmarkCount] = useState(0);
  const bookmarkIds = useRef<Set<string>>();
  const bookmarkLoadChanges = useRef<Map<string, boolean>>();
  const watchBookmarkCount = useCallback((signal: BookmarkChangeTarget) => {
    if (signal.kind === 'updated') return;
    const id = signal.id ?? signal.record?.id;
    if (!id) return;
    const present = signal.kind === 'created';
    bookmarkLoadChanges.current?.set(id, present);
    const keys = bookmarkIds.current;
    if (!keys) return;
    if (present) keys.add(id);
    else keys.delete(id);
    setBookmarkCount(keys.size);
  }, []);

  // 태그 폴더는 모델이 들고 있다. 한 번 읽고 나서는 모델 변경(생성·삭제·이동·서버 이벤트)을 구독한다.
  useSyncExternalStore(tagFoldersModel.subscribe, tagFoldersModel.getVersion, tagFoldersModel.getVersion);
  const tagFolders = tagFoldersModel.list();
  const tagFoldersAvailable = tagFoldersModel.isAvailable();
  const tagDrag = useLibraryPointerDrag();
  const collapsedTagFolders = useMemo(() => new LibraryControl(readCollapsedTagFolders()), []);
  const [dragOverTagFolder, setDragOverTagFolder] = useState<string | null>(null);
  const tagFolderMenuId = useId();
  const [tagFolderMenu, setTagFolderMenu] = useState<{ anchor: HTMLElement; tag: string } | null>(null);
  const [sidebarError, setSidebarError] = useState<string | null>(null);
  /** Folders whose deletion is still waiting for the server; a sleeping disk can take a minute. */
  const [deletingFolders, setDeletingFolders] = useState<ReadonlySet<string>>(new Set());
  const [tagFolderDialogOpen, setTagFolderDialogOpen] = useState(false);
  const [editTagFolder, setEditTagFolder] = useState<TagFolder | null>(null);
  const foldersSection = useMemo(() => new LibraryControl(true), []);
  const tagsSection = useMemo(() => new LibraryControl(true), []);
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);
  const [dragOverTag, setDragOverTag] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<FolderInfo | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<{ kind: 'folder' | 'tag' | 'all_tags' | 'tag_folder'; name: string; count?: number } | null>(null);

  const revealCreatedFolder = useCallback(() => {
    const row = createdFolderRow.current;
    if (dialogOpen || (isMobile && !mobileOpen) || !folderToReveal.current || !row?.closest('.' + collapseClasses.entered)) return;
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    folderToReveal.current = null;
  }, [dialogOpen, isMobile, mobileOpen]);

  useEffect(() => {
    revealCreatedFolder();
  }, [folders, revealCreatedFolder]);

  // 태그는 이름의 유니코드(UTF-16 코드 유닛) 순으로 정렬한다. 로케일 비교나 분류 그룹 순서는 쓰지 않는다.
  const orderedTags = useMemo(
    () => [...tags].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)),
    [tags],
  );
  const tagsByName = useMemo(() => new Map(tags.map((tag) => [tag.name, tag])), [tags]);
  // 폴더에 들어간 태그는 폴더 안에서만 보이고 아래 일반 목록에서는 가린다.
  const rootTags = useMemo(() => {
    const groupedTagNames = tagFoldersModel.groupedTagNames();
    return orderedTags.filter((tag) => !groupedTagNames.has(tag.name));
  }, [orderedTags, tagFolders]);
  const tagFolderMembers = useMemo(() => new Map(tagFolders.map((folder) => [
    folder.id, folder.tags.map((name) => tagsByName.get(name)).filter((tag): tag is TagSummary => Boolean(tag)),
  ])), [tagFolders, tagsByName]);
  const totalTagAssignments = useMemo(
    () => tags.reduce((total, tag) => total + tag.bookCount, 0),
    [tags],
  );

  const loadFolders = useCallback(() => libraryFoldersModel.load(), []);

  const loadTags = useCallback(async () => {
    const request = ++tagsRequest.current;
    await Promise.allSettled([
      tagsApi.listSummary().then((data) => {
        if (request === tagsRequest.current) setTags((current) => sameSnapshot(current, data) ? current : data);
      }),
      tagsApi.countUntaggedBooks().then((count) => {
        if (request === tagsRequest.current) setUntaggedCount(count);
      }),
    ]);
  }, []);

  useEffect(() => subscribeTagDetailsChanges(({ previousName, name }) => {
    if (previousName !== name) {
      void tagFoldersModel.load();
      if (activeTag === previousName) {
        const path = tagPath(name);
        navigate(navigationGuard?.(path) ?? path, { replace: true });
      }
    }
    window.dispatchEvent(new Event('tags-changed'));
  }), [activeTag, navigate, navigationGuard]);

  const loadBookmarkCount = useCallback(async () => {
    const changes = new Map<string, boolean>();
    bookmarkLoadChanges.current = changes;
    try {
      const rows = await listAllBookmarks();
      if (bookmarkLoadChanges.current !== changes) return;
      const ids = new Set(rows.map((bookmark) => bookmark.id));
      for (const [id, present] of changes) {
        if (present) ids.add(id);
        else ids.delete(id);
      }
      bookmarkIds.current = ids;
      setBookmarkCount(ids.size);
    } catch {
      // Keep the last known count if bookmark loading fails.
    } finally {
      if (bookmarkLoadChanges.current === changes) bookmarkLoadChanges.current = undefined;
    }
  }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    setSidebarError(null);
    try {
      await foldersApi.refresh();
      folderLibraryModel.invalidateFiles();
      folderLibraryModel.invalidateTags();
      await Promise.all([loadFolders(), loadTags(), loadBookmarkCount(), favoritesModel.load(), tagFoldersModel.load()]);
    } catch (caught) {
      setSidebarError(caught instanceof Error ? caught.message : ui("새로고침에 실패했습니다."));
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    let active = true;
    void favoritesModel.load();
    void tagFoldersModel.load();
    void Promise.all([loadFolders(), loadTags(), loadBookmarkCount()]).finally(() => {
      if (active) {
        window.dispatchEvent(new Event('pdfit-initial-rendered'));
      }
    });
    return () => {
      active = false;
    };
  }, [loadBookmarkCount, loadFolders, loadTags]);

  useEffect(() => {
    const onFolderChange = () => void loadFolders();
    const onTagChange = () => void loadTags();
    const onOptimisticTagChange = (event: Event) => {
      const { name, delta } = (event as CustomEvent<TagSummaryOptimisticDetail>).detail;
      setTags((current) => {
        const existing = current.find((tag) => tag.name === name);
        if (!existing && delta > 0) {
          return [...current, {
            name,
            bookCount: 1,
            color: distinctTagColor(name, current.map((tag) => tag.color)),
          }].sort((left, right) => left.name.localeCompare(right.name, 'ko'));
        }
        if (!existing) return current;
        const bookCount = existing.bookCount + delta;
        if (bookCount <= 0) return current.filter((tag) => tag.name !== name);
        return current.map((tag) => tag.name === name ? { ...tag, bookCount } : tag);
      });
    };

    window.addEventListener('folders-changed', onFolderChange);
    window.addEventListener('tags-changed', onTagChange);
    // A tag renamed or deleted outside this sidebar also changes what the tag folders list.
    const onBookTagsChange = () => void tagFoldersModel.load();
    window.addEventListener('book-tags-changed', onBookTagsChange);
    window.addEventListener(TAG_SUMMARY_OPTIMISTIC_EVENT, onOptimisticTagChange);
    const unsubscribeBookmarks = subscribeBookmarkChanges(watchBookmarkCount);
    const disconnectBookClipCounts = bookClipCountModel.connect();
    const disconnectBookCommentCounts = bookCommentCountModel.connect();

    return () => {
      window.removeEventListener('folders-changed', onFolderChange);
      window.removeEventListener('tags-changed', onTagChange);
      window.removeEventListener('book-tags-changed', onBookTagsChange);
      window.removeEventListener(TAG_SUMMARY_OPTIMISTIC_EVENT, onOptimisticTagChange);
      unsubscribeBookmarks();
      disconnectBookClipCounts();
      disconnectBookCommentCounts();
    };
  }, [loadFolders, loadTags, watchBookmarkCount]);

  useEffect(() => {
    let source: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let folderChangesPending = false;

    const revalidateFolders = () => {
      if (!folderChangesPending || backgroundSyncModel.getEntries().some((entry) => entry.status !== 'synced')) return;
      folderChangesPending = false;
      // The open folder loads the new snapshot through its existing model subscription.
      folderLibraryModel.invalidateFiles();
    };
    const disconnectSync = backgroundSyncModel.subscribe(revalidateFolders);
    window.addEventListener('focus', chunkStatusModel.refresh);

    const connect = () => {
      source = new EventSource('/api/events');
      if (retryTimer) source.onopen = () => chunkStatusModel.refresh();
      source.onmessage = (event) => {
        if (event.data === 'chunks-changed') chunkStatusModel.refresh();
        if (event.data === 'folders-changed') {
          void loadFolders();
          folderChangesPending = true;
          revalidateFolders();
          if (recentBooks) window.dispatchEvent(new Event(RECENT_BOOKS_CHANGED_EVENT));
        }
        if (event.data === 'tags-changed') {
          void loadTags();
          window.dispatchEvent(new Event(UNTAGGED_CHANGED_EVENT));
          // 태그가 지워지면 폴더 소속도 서버에서 함께 지워진다.
          void tagFoldersModel.load();
        }
        if (event.data === 'tag-folders-changed') {
          void tagFoldersModel.load();
        }
        // 즐겨찾기를 켜고 끈 경우, 또는 파일 점검이 사라진 파일의 즐겨찾기를 지운 경우.
        if (event.data === 'favorites-changed') {
          void favoritesModel.load();
          window.dispatchEvent(new Event('favorites-changed'));
        }
        // A cover replaced elsewhere: reload the small version list only, not the folders.
        if (event.data === 'covers-changed') {
          void refreshCoverOverrides();
        }
      };
      source.onerror = () => {
        source?.close();
        retryTimer = setTimeout(connect, 5_000);
      };
    };

    connect();
    return () => {
      source?.close();
      disconnectSync();
      window.removeEventListener('focus', chunkStatusModel.refresh);
      if (retryTimer) {
        clearTimeout(retryTimer);
      }
    };
  }, [loadFolders, loadTags, recentBooks]);

  // Resolve old name-based preferences and remove records of deleted folders.
  useEffect(() => {
    if (!tagFoldersModel.isLoaded()) return;
    collapsedTagFolders.update((current) => {
      const ids = new Set(tagFolders.filter(({ id, name }) => current.ids.has(id) || current.legacyNames?.has(name)).map(({ id }) => id));
      if (!current.legacyNames && ids.size === current.ids.size) return current;
      writeCollapsedTagFolders(ids);
      return { ids };
    });
  }, [collapsedTagFolders, tagFolders]);

  const isActive = (path: string) => location.pathname === path;

  const urlSearchQuery = location.pathname === '/search' ? new URLSearchParams(location.search).get('q') ?? '' : null;
  const submitSearch = (query: string) => {
    go(`/search?q=${encodeURIComponent(query)}`);
    onMobileClose();
  };

  const handleCreate = async (name: string) => {
    const created = await foldersApi.create(name);
    folderToReveal.current = created.name;
    libraryFoldersModel.add(created);
    foldersSection.set(true);
    void loadFolders();
    go(`/folder/${encodeURIComponent(created.name)}`);
    onMobileClose();
  };

  const handleDeleteFolder = async (folderName: string, event: React.MouseEvent) => {
    event.stopPropagation();
    setConfirmDelete({ kind: 'folder', name: folderName });
  };

  const openRenameFolder = (folder: FolderInfo, event: React.MouseEvent) => {
    event.stopPropagation();
    setRenameTarget(folder);
  };

  const handleRenameFolder = async (newName: string) => {
    if (!renameTarget) return;
    const parent = localFolderParent(renameTarget);
    const destination = parent ? `${parent}/${newName}` : newName;
    if (folders.some((folder) => folder.name === destination)) throw new Error(ui('이미 사용 중인 폴더 이름입니다.'));
    const saved = await foldersApi.renameConfirmed(renameTarget.name, newName);
    folderLibraryModel.drop(renameTarget.name);
    await loadFolders();
    if (location.pathname.startsWith('/folder/')) {
      const selected = decodeURIComponent(location.pathname.slice('/folder/'.length));
      if (isFolderOrChild(selected, renameTarget.name)) {
        go(`/folder/${encodeURIComponent(saved.name + selected.slice(renameTarget.name.length))}`);
      }
    }
  };

  const confirmDeleteItem = async () => {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setConfirmDelete(null);
    setSidebarError(null);

    try {
      if (target.kind === 'folder') {
        setDeletingFolders((current) => new Set(current).add(target.name));
        try { await foldersApi.deleteConfirmed(target.name); }
        finally {
          setDeletingFolders((current) => {
            const next = new Set(current);
            next.delete(target.name);
            return next;
          });
        }
        folderLibraryModel.drop(target.name);
        await loadFolders();
        if (location.pathname.startsWith('/folder/') && isFolderOrChild(decodeURIComponent(location.pathname.slice('/folder/'.length)), target.name)) {
          const parent = parentLibraryFolder(target.name);
          go(parent ? `/folder/${encodeURIComponent(parent)}` : '/');
        }
      } else if (target.kind === 'tag') {
        setTags((current) => current.filter((item) => item.name !== target.name));
        await tagsApi.delete(target.name);
        folderLibraryModel.invalidateTags();
        void tagFoldersModel.load();
        window.dispatchEvent(new Event('tags-changed'));
      } else if (target.kind === 'tag_folder') {
        await tagFoldersModel.remove(target.name);
      } else {
        await tagsApi.deleteAll();
        setTags([]);
        folderLibraryModel.invalidateTags();
        void tagFoldersModel.load();
        window.dispatchEvent(new Event('tags-changed'));
      }
      // BrowserRouter updates history before a lazy destination can finish rendering.
      const pathname = window.location.pathname;
      if (target.kind === 'folder' && pathname === `/folder/${encodeURIComponent(target.name)}`) {
        go('/');
        onMobileClose();
      }
      // A successful delete only redirects an active route for a removed tag. See apps/pdfit/docs/usage.md#delete-a-tag.
      const tagOnScreen = tagNameFromPath(pathname);
      if (tagOnScreen !== undefined && (target.kind === 'all_tags' || (target.kind === 'tag' && tagOnScreen === target.name))) {
        navigate(navigationGuard?.('/') ?? '/', { replace: true });
        onMobileClose();
      }
    } catch (caught) {
      setSidebarError(caught instanceof Error ? caught.message : ui("요청에 실패했습니다."));
      await Promise.allSettled([loadFolders(), loadTags(), tagFoldersModel.load()]);
    }
  };

  const parsePayload = (event: React.DragEvent): DragPayload | null => {
    try {
      return JSON.parse(event.dataTransfer.getData(DRAG_TYPE)) as DragPayload;
    } catch {
      return null;
    }
  };

  const handleDropOnFolder = async (targetFolder: string, event: React.DragEvent) => {
    event.preventDefault();
    setDragOverFolder(null);
    const payload = parsePayload(event);
    if (!payload || payload.folder === targetFolder) {
      return;
    }

    try {
      await foldersApi.moveFile(payload.folder, targetFolder, payload.filename, payload.driveFileId);
      folderLibraryModel.get(payload.folder).removeFile(payload.filename, payload.driveFileId);
      folderLibraryModel.invalidateFiles([targetFolder]);
      await loadFolders();
    } catch {
      // keep current UI state on error
    }
  };

  const handleDropOnTag = async (tag: string, event: React.DragEvent) => {
    event.preventDefault();
    setDragOverTag(null);
    const payload = parsePayload(event);
    if (!payload) {
      return;
    }

    setSidebarError(null);
    try {
      const currentTags = await tagsApi.listForBook(payload.folder, payload.filename, payload.driveFileId);
      if (currentTags.includes(tag)) {
        return;
      }

      await tagsApi.addTag(payload.folder, payload.filename, tag, payload.driveFileId);
      folderLibraryModel.get(payload.folder).addTag(payload.filename, tag, payload.driveFileId);
      window.dispatchEvent(
        new CustomEvent('tag-added', {
          detail: { folder: payload.folder, filename: payload.filename, driveFileId: payload.driveFileId, tag },
        }),
      );
      await loadTags();
    } catch {
      setSidebarError(ui('요청에 실패했습니다.'));
    }
  };

  const handleDeleteTag = async (tag: TagSummary, event: React.MouseEvent) => {
    event.stopPropagation();
    setConfirmDelete({ kind: 'tag', name: tag.name, count: tag.bookCount });
  };

  const isBookDrag = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes(DRAG_TYPE);
  const isTagDrag = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes(tagFoldersModel.dragType);

  function cancelFolderHover(id?: string) {
    const hover = folderHover.current;
    if (!hover || (id !== undefined && hover.id !== id)) return;
    window.clearTimeout(hover.timer);
    folderHover.current = undefined;
  }

  useEffect(() => {
    const start = (event: DragEvent) => {
      const types = event.dataTransfer?.types;
      if (types?.includes(DRAG_TYPE)) {
        setDragDrawerOpen(true);
        tagsSection.set(true);
      }
    };
    const finish = () => {
      cancelFolderHover();
      setDragDrawerOpen(false);
      setDragOverTag(null);
      setDragOverTagFolder(null);
      setDragOverFolder(null);
    };
    window.addEventListener('dragstart', start);
    window.addEventListener('dragend', finish);
    window.addEventListener('drop', finish);
    return () => {
      cancelFolderHover();
      window.removeEventListener('dragstart', start);
      window.removeEventListener('dragend', finish);
      window.removeEventListener('drop', finish);
    };
  }, []);

  const expandTagFolderOnHover = (id: string) => {
    if (folderHover.current?.id === id) return;
    cancelFolderHover();
    folderHover.current = { id, timer: window.setTimeout(() => {
      folderHover.current = undefined;
      collapsedTagFolders.update((current) => {
        if (!current.ids.has(id)) return current;
        const next = { ...current, ids: new Set(current.ids) };
        next.ids.delete(id);
        writeCollapsedTagFolders(next.ids);
        return next;
      });
    }, 450) };
  };

  const toggleTagFolder = (id: string) => {
    collapsedTagFolders.update((current) => {
      const ids = new Set(current.ids);
      if (ids.has(id)) ids.delete(id); else ids.add(id);
      writeCollapsedTagFolders(ids);
      return { ids };
    });
  };

  const handleCreateTagFolder = async (name: string) => {
    if (tagFolders.some((folder) => folder.name === name)) throw new Error(t('tagFolderDuplicate'));
    try {
      await tagFoldersModel.create(name);
    } catch (caught) {
      if ((caught as { status?: number }).status === 409) throw new Error(t('tagFolderDuplicate'));
      throw caught;
    }
  };

  const moveTagFolder = (id: string, direction: TagFolderDirection) => {
    setSidebarError(null);
    void tagFoldersModel.move(id, direction).catch(() => setSidebarError(t(RSC.SIDEBAR_TAGFOLDER_REORDERFAILED_ALERT)));
  };

  const addTagToFolder = (folderName: string, tag: string) => {
    setSidebarError(null);
    void tagFoldersModel.addTag(folderName, tag).catch(() => setSidebarError(t(RSC.SIDEBAR_TAGFOLDER_ASSIGNFAILED_ALERT)));
  };

  const handleDropOnTagFolder = (folderName: string, event: React.DragEvent) => {
    event.preventDefault();
    setDragOverTagFolder(null);
    try {
      const payload = JSON.parse(event.dataTransfer.getData(tagFoldersModel.dragType)) as TagDragPayload;
      if (typeof payload?.tag === 'string') addTagToFolder(folderName, payload.tag);
    } catch {
      // 태그가 아닌 것을 놓았다
    }
  };

  // Only a tag of the same folder is reordered; any other drop bubbles to the folder, which adds it.
  const handleDropOnFolderTag = (folderName: string, target: string, event: React.DragEvent) => {
    setDragOverTag(null);
    let payload: TagDragPayload;
    try {
      payload = JSON.parse(event.dataTransfer.getData(tagFoldersModel.dragType)) as TagDragPayload;
    } catch {
      return;
    }
    if (payload?.fromFolder !== folderName || typeof payload.tag !== 'string') return;
    event.preventDefault();
    event.stopPropagation();
    setDragOverTagFolder(null);
    setSidebarError(null);
    void tagFoldersModel.reorder(folderName, payload.tag, target).catch(() => setSidebarError(t(RSC.SIDEBAR_TAGFOLDER_REORDERFAILED_ALERT)));
  };

  const renderTagRow = (tag: TagSummary, folderName?: string) => {
    const editId = tag.id;
    const path = tagPath(tag.name);
    const rowKey = `${folderName ?? ''}\u0000${tag.name}`;
    const dragOver = dragOverTag === rowKey;
    const dragPayload: TagDragPayload = { tag: tag.name, ...(folderName !== undefined ? { fromFolder: folderName } : {}) };
    const menuOpen = tagFolderMenu?.tag === tag.name && folderName === undefined;
    const tagButtonSx = {
      p: 0.25, color: sidebarTextSecondary, opacity: 0.8,
      '&:focus-visible, &:hover': { opacity: 1, color: sidebarTextPrimary, bgcolor: sidebarHover },
    };
    return (
      <ListItem
        key={rowKey}
        data-testid={folderName === undefined ? 'lnb-tag-row' : 'lnb-folder-tag-row'}
        draggable={tagFoldersAvailable}
        onDragStart={(event) => {
          if (!tagFoldersAvailable || event.defaultPrevented || event.target !== event.currentTarget) return;
          event.dataTransfer.setData(tagFoldersModel.dragType, JSON.stringify(dragPayload));
          event.dataTransfer.effectAllowed = 'copyMove';
        }}
        onDragEnd={() => { setDragOverTagFolder(null); setDragOverTag(null); }}
        sx={{ px: 1, columnGap: 0.5, userSelect: 'none' }}
        disablePadding
        onDragOver={(event) => {
          // A tag dropped on a row inside a folder reorders it there.
          if (!isBookDrag(event) && !(folderName !== undefined && isTagDrag(event))) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDragOverTag(rowKey);
        }}
        onDragLeave={(event) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setDragOverTag((current) => current === rowKey ? null : current);
        }}
        onDrop={(event) => {
          if (isBookDrag(event)) void handleDropOnTag(tag.name, event);
          else if (folderName !== undefined && isTagDrag(event)) handleDropOnFolderTag(folderName, tag.name, event);
        }}
      >
        <ListItemButton
          disableGutters
          selected={activeTag === tag.name}
          onClick={() => { go(path); onMobileClose(); }}
          onPointerDown={(event) => {
            if (tagFoldersAvailable && event.pointerType !== 'mouse') tagDrag.start(event, true);
          }}
          onPointerMove={(event) => tagDrag.move(event, tagFoldersModel.dragType, dragPayload, true)}
          onPointerUp={tagDrag.end}
          onPointerCancel={tagDrag.cancel}
          onLostPointerCapture={tagDrag.cancel}
          sx={{
            borderRadius: 1,
            paddingInlineStart: folderName === undefined ? 1.5 : 2.25,
            py: 0.4,
            outline: dragOver ? '2px solid' : 'none',
            outlineColor: 'secondary.main',
            backgroundColor: dragOver ? 'rgba(34, 197, 94, 0.16)' : undefined,
            color: sidebarTextPrimary,
            '&:hover': { backgroundColor: dragOver ? 'rgba(34, 197, 94, 0.16)' : sidebarHover },
            '&.Mui-selected': {
              color: sidebarTextPrimary,
              backgroundColor: dragOver ? 'rgba(34, 197, 94, 0.16)' : `${tag.color}29`,
              boxShadow: `inset 3px 0 0 ${tag.color}`,
              '&:hover': { backgroundColor: 'rgba(34, 197, 94, 0.16)' },
            },
          }}
        >
          <ListItemText
            primary={
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <TagGlyph icon={tag.icon} data-testid="lnb-tag-icon" sx={{ fontSize: 14, flexShrink: 0, color: tag.color }} />
                <Typography noWrap variant="body2" translate="no" sx={{ fontSize: '0.8rem', flex: 1 }}>
                  {tag.name}
                </Typography>
                <Typography variant="caption" sx={{ color: sidebarTextDisabled, fontSize: '0.68rem', flexShrink: 0 }}>
                  {tag.bookCount}
                </Typography>
              </Box>
            }
            disableTypography
          />
        </ListItemButton>
        <Box sx={tagActionsSx}>
          {folderName !== undefined && (
            <Tooltip title={t('removeTagFromFolder')} placement="right" arrow>
              <IconButton
                size="small"
                data-testid="lnb-folder-tag-remove"
                aria-label={`${tag.name} ${t('removeTagFromFolder')}`}
                onClick={(event) => { event.stopPropagation(); void tagFoldersModel.removeTag(folderName, tag.name).catch(() => undefined); }}
                sx={tagButtonSx}
              >
                <FolderOffOutlinedIcon sx={{ fontSize: 14 }} />
              </IconButton>
            </Tooltip>
          )}
          {folderName === undefined && tagFoldersAvailable && (
            <Tooltip title={t(RSC.SIDEBAR_TAGFOLDER_MOVE_BUTTON)} placement="right" arrow>
              <IconButton
                size="small"
                aria-label={t(RSC.SIDEBAR_TAGFOLDER_MOVE_BUTTON)}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-controls={menuOpen ? tagFolderMenuId : undefined}
                onClick={(event) => setTagFolderMenu({ anchor: event.currentTarget, tag: tag.name })}
                sx={tagButtonSx}
              >
                <FolderOutlinedIcon sx={{ fontSize: 14 }} />
              </IconButton>
            </Tooltip>
          )}
          {ShareDialog && tag.bookCount > 0 && (
            <Tooltip title={language === 'ko' ? '공유' : 'Share'} placement="right" arrow>
              <IconButton size="small" aria-label={language === 'ko' ? `${tag.name} 공유` : `Share ${tag.name}`}
                aria-haspopup="dialog" onClick={(event) => { event.stopPropagation(); setShareTag(tag.name); }}
                sx={tagButtonSx}>
                <ShareOutlinedIcon sx={{ fontSize: 14 }} />
              </IconButton>
            </Tooltip>
          )}
          {editId && (
            <Tooltip title={t(RSC.SIDEBAR_TAG_EDIT_BUTTON, { name: tag.name })} slotProps={{ tooltip: { translate: 'no' } }} placement="right" arrow>
              <IconButton size="small" aria-label={t(RSC.SIDEBAR_TAG_EDIT_BUTTON, { name: tag.name })}
                aria-haspopup="dialog" onClick={() => setEditTag({ ...tag, id: editId })}
                sx={tagButtonSx}>
                <EditOutlinedIcon sx={{ fontSize: 14 }} />
              </IconButton>
            </Tooltip>
          )}
          <Tooltip title={t('deleteTag')} placement="right" arrow>
            <IconButton
              size="small"
              aria-label={t('deleteTag')}
              onClick={(event) => void handleDeleteTag(tag, event)}
              sx={{ ...tagButtonSx, '&:focus-visible, &:hover': { opacity: 1, color: 'error.main', bgcolor: sidebarHover } }}
            >
              <DeleteIcon sx={{ fontSize: 14 }} />
            </IconButton>
          </Tooltip>
        </Box>
      </ListItem>
    );
  };

  const renderTagFolder = (folder: TagFolder, index: number) => {
    const editLabel = t(RSC.SIDEBAR_TAGFOLDER_EDIT_BUTTON, { name: folder.name });
    const actionSx = {
      p: 0.25, width: 21, height: 25, color: sidebarTextSecondary,
      '&:focus-visible, &:hover:not([aria-disabled="true"])': { color: sidebarTextPrimary, bgcolor: sidebarHover },
      '&[aria-disabled="true"]': { opacity: 0.3, cursor: 'default' },
      '@media (hover: none)': { width: 30, height: 32 },
    } as const;
    const dragOver = dragOverTagFolder === folder.name;
    const members = tagFolderMembers.get(folder.id) ?? [];
    return (
      <TagFolderDisclosure key={folder.id} control={collapsedTagFolders} folder={folder}>{open => (
      <Box
        component="li"
        data-testid="lnb-tag-folder"
        onDragOver={(event) => {
          if (!open && members.length > 0 && isBookDrag(event)) expandTagFolderOnHover(folder.id);
          if (!isTagDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDragOverTagFolder(folder.name);
        }}
        onDragLeave={(event) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          cancelFolderHover(folder.id);
          setDragOverTagFolder((current) => current === folder.name ? null : current);
        }}
        onDrop={(event) => { if (isTagDrag(event)) handleDropOnTagFolder(folder.name, event); }}
        sx={{
          borderRadius: 1,
          outline: dragOver ? '2px solid' : 'none',
          outlineColor: sidebarAccent,
          outlineOffset: -2,
          backgroundColor: dragOver ? 'action.selected' : undefined,
        }}
      >
        <ListItem
          component="div"
          disablePadding
          sx={{ px: 1, columnGap: 0.25 }}
        >
          <ListItemButton
            disableGutters
            data-testid="lnb-tag-folder-toggle"
            aria-expanded={open}
            aria-label={folder.name}
            title={folder.name}
            onClick={() => toggleTagFolder(folder.id)}
            sx={{
              minWidth: 0,
              borderRadius: 1,
              paddingInlineStart: 0.75,
              py: 0.4,
              color: sidebarTextPrimary,
              '&:hover': { backgroundColor: sidebarHover },
            }}
          >
            <ListItemText
              primary={
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  {open
                    ? <ExpandMoreIcon aria-hidden sx={{ fontSize: 16, flexShrink: 0, color: sidebarTextSecondary }} />
                    : <ChevronRightIcon aria-hidden sx={{ fontSize: 16, flexShrink: 0, color: sidebarTextSecondary }} />}
                  <FolderOutlinedIcon aria-hidden data-testid="lnb-tag-folder-icon"
                    sx={{ fontSize: 15, flexShrink: 0, color: folder.color ?? sidebarAccent }} />
                  <Typography noWrap variant="body2" translate="no" sx={{ fontSize: '0.8rem', flex: 1 }}>
                    {folder.name}
                  </Typography>
                  <Typography data-testid="lnb-tag-folder-count" variant="caption" sx={{ color: sidebarTextDisabled, fontSize: '0.68rem', flexShrink: 0 }}>
                    {members.length}
                  </Typography>
                </Box>
              }
              disableTypography
            />
          </ListItemButton>
          <Box sx={tagActionsSx}>
            <Tooltip title={editLabel} arrow>
              <IconButton size="small" aria-label={editLabel} aria-haspopup="dialog"
                onClick={() => setEditTagFolder(folder)} sx={actionSx}>
                <EditOutlinedIcon sx={{ fontSize: 15 }} />
              </IconButton>
            </Tooltip>
            {([
              { direction: 'up', Icon: ArrowUpwardIcon, label: RSC.SIDEBAR_TAGFOLDER_UP_BUTTON, atEdge: index === 0 },
              { direction: 'down', Icon: ArrowDownwardIcon, label: RSC.SIDEBAR_TAGFOLDER_DOWN_BUTTON, atEdge: index === tagFolders.length - 1 },
            ] as const).map(({ direction, Icon, label, atEdge }) => {
              const buttonLabel = t(label, { name: folder.name });
              const disabled = atEdge || tagFoldersModel.isMoving();
              return (
                <Tooltip key={direction} title={buttonLabel} arrow>
                  <IconButton size="small" aria-label={buttonLabel} aria-disabled={disabled}
                    onClick={() => { if (!disabled) moveTagFolder(folder.id, direction); }} sx={actionSx}>
                    <Icon sx={{ fontSize: 15 }} />
                  </IconButton>
                </Tooltip>
              );
            })}
            <Tooltip title={t('deleteTagFolder')} placement="right" arrow>
              <IconButton
                size="small"
                data-testid="lnb-tag-folder-delete"
                aria-label={`${folder.name} ${t('deleteTagFolder')}`}
                onClick={(event) => { event.stopPropagation(); setConfirmDelete({ kind: 'tag_folder', name: folder.name }); }}
                sx={{ ...actionSx, '&:focus-visible, &:hover': { color: 'error.main', bgcolor: sidebarHover } }}
              >
                <DeleteIcon sx={{ fontSize: 14 }} />
              </IconButton>
            </Tooltip>
          </Box>
        </ListItem>
        {open && (
          <List dense disablePadding data-testid="lnb-tag-folder-tags">
            {members.length === 0
              ? <Typography component="li" variant="caption" sx={{ color: sidebarTextDisabled, paddingInlineStart: 3.25, paddingInlineEnd: 2, display: 'block', py: 0.25 }}>{t('tagFolderEmpty')}</Typography>
              : members.map((tag) => renderTagRow(tag, folder.name))}
          </List>
        )}
      </Box>
      )}</TagFolderDisclosure>
    );
  };

  return (
    <>
      <Drawer
        anchor={language === 'ar' ? 'right' : 'left'}
        variant={isMobile ? 'temporary' : 'permanent'}
        open={!isMobile || mobileOpen || dragDrawerOpen}
        onClose={onMobileClose}
        ModalProps={dragDrawerOpen && !mobileOpen ? { disableAutoFocus: true, disableEnforceFocus: true, disableRestoreFocus: true } : undefined}
        sx={{
          width: { md: LNB_WIDTH },
          flexShrink: 0,
          '& .MuiDrawer-root': { width: LNB_WIDTH },
          '& .MuiDrawer-paper': {
            width: LNB_WIDTH,
            height: '100dvh',
            top: 0,
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            backgroundColor: sidebarBackground,
            color: sidebarTextPrimary,
            borderInlineEnd: '1px solid',
            borderColor: sidebarDivider,
          },
        }}
      >
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: '40px minmax(0, 1fr) auto',
            alignItems: 'center',
            gap: 1.25,
            px: 1.75,
            py: 1.5,
            flexShrink: 0,
            borderBottom: '1px solid', borderColor: sidebarDivider,
          }}
        >
          <Box component={Link} to="/" data-testid="lnb-home-link" aria-label={ui('메인화면으로 이동')} title={ui('메인화면으로 이동')} sx={{ gridColumn: '1 / 3', display: 'grid', gridTemplateColumns: '40px minmax(0, 1fr)', alignItems: 'center', gap: 1.25, minWidth: 0, textDecoration: 'none', borderRadius: 1, '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 3 }, '&:hover': { bgcolor: sidebarHover } }}>
          <Box component="img" src="/brand/pdfit-logo-dark.png" alt="" aria-hidden="true" sx={{ width: 48, height: 48, objectFit: 'contain' }} />
          <Box sx={{ minWidth: 0 }}>
            <Typography
              variant="subtitle1"
              fontWeight={700}
              sx={{ overflow: 'hidden', color: sidebarTextPrimary, textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: 1.2 }}
            >
              {appName}
            </Typography>
            <Typography
              variant="caption"
              sx={{ display: 'block', mt: 0.35, color: sidebarTextSecondary, fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.08em' }}
            >
              v{appVersion}
            </Typography>
          </Box>
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center' }}>
            <LibraryCommentsButton color={sidebarTextSecondary} panelId={commentsPanelId}
              launcher={commentsLauncher} onMobileClose={onMobileClose} />
            <Tooltip title={t(CalendarRsc.CALENDAR_TITLE_TEXT)} placement="bottom" arrow>
              <IconButton size="small" aria-label={t(CalendarRsc.CALENDAR_TITLE_TEXT)}
                onClick={() => { go(CALENDAR_PAGE); onMobileClose(); }}
                sx={{ color: isActive(CALENDAR_PAGE) ? sidebarAccent : sidebarTextSecondary,
                  '&:hover': { color: sidebarTextPrimary, bgcolor: sidebarHover } }}>
                <CalendarMonthOutlinedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title={t('language')} placement="bottom" arrow>
              <IconButton data-testid="lnb-preferences" size="small" aria-label={t('language')} aria-haspopup="dialog" onClick={() => setPreferencesOpen(true)} sx={{ color: sidebarTextSecondary, '&:hover': { color: sidebarTextPrimary, bgcolor: sidebarHover } }}>
                <LanguageIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            {extraSidebarItems.filter((item) => !item.placement || item.placement === 'header').map((item) => (
              <Tooltip key={item.path} title={sidebarLabel(item)} placement="bottom" arrow>
                <IconButton
                  size="small"
                  aria-label={sidebarLabel(item)}
                  onClick={() => { go(item.path); onMobileClose(); }}
                  color={isActive(item.path) ? 'primary' : 'inherit'}
                  sx={{
                    color: isActive(item.path) ? sidebarAccent : sidebarTextSecondary,
                    '&:hover': { color: sidebarTextPrimary, bgcolor: sidebarHover },
                  }}
                >
                  {item.icon}
                </IconButton>
              </Tooltip>
            ))}
          </Box>
        </Box>

        <SidebarSearch query={urlSearchQuery} contentSearch={Boolean(contentSearch)} onSubmit={submitSearch}
          sidebarDivider={sidebarDivider} sidebarHover={sidebarHover} sidebarTextSecondary={sidebarTextSecondary} selectedAccent={selectedAccent} />

        <Box data-library-drop-scroll sx={{ flex: 1, overflowY: 'auto', overflowX: 'hidden' }}>
          {extraSidebarItems.some((item) => item.placement === 'primary') && (
            <List dense disablePadding sx={{ pt: 0.75, pb: 0.25 }}>
              {extraSidebarItems.filter((item) => item.placement === 'primary').map((item) => (
                <ListItemButton
                  key={item.path}
                  data-testid={`lnb-primary-${item.path.replace(/^\//, '').replace(/\//g, '-')}`}
                  selected={isActive(item.path)}
                  onClick={() => { go(item.path); onMobileClose(); }}
                  sx={{ borderRadius: 1, mx: 1, py: 0.75, color: sidebarTextPrimary, '&:hover': { bgcolor: sidebarHover }, '&.Mui-selected': { color: sidebarTextPrimary, backgroundColor: selectedNavigationBackground, boxShadow: `inset 3px 0 0 ${selectedAccent}`, '&:hover': { backgroundColor: selectedNavigationBackground } } }}
                >
                  <ListItemIcon sx={{ minWidth: 28, color: isActive(item.path) ? selectedAccent : sidebarTextSecondary }}>{item.icon}</ListItemIcon>
                  <ListItemText primary={<Typography variant="caption" fontWeight={700} letterSpacing={0.7}>{sidebarLabel(item)}</Typography>} />
                </ListItemButton>
              ))}
            </List>
          )}
          <SidebarFavorites active={isActive(FAVORITES_PATH)} onSelect={() => { go(FAVORITES_PATH); onMobileClose(); }}
            sidebarTextPrimary={sidebarTextPrimary} sidebarTextDisabled={sidebarTextDisabled} sidebarHover={sidebarHover}
            selectedNavigationBackground={selectedNavigationBackground} selectedAccent={selectedAccent} />
          <SidebarDisclosure control={tagsSection}>{(tagsOpen, toggleTags) => (
          <Box>
            <Box
              role="button"
              tabIndex={0}
              aria-label={t('tags')}
              aria-expanded={tagsOpen}
              data-testid="lnb-tags-section"
              sx={{
                px: 1.5,
                py: 0.75,
                display: 'flex',
                alignItems: 'center',
                cursor: 'pointer',
                color: sidebarTextSecondary,
                '&:hover': { backgroundColor: sidebarHover },
              }}
              onClick={toggleTags}
              onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggleTags(); } }}
            >
              {tagsOpen ? (
                <ExpandMoreIcon sx={{ fontSize: 16, color: sidebarTextSecondary, mr: 0.5 }} />
              ) : (
                <ChevronRightIcon sx={{ fontSize: 16, color: sidebarTextSecondary, mr: 0.5 }} />
              )}
              <Tooltip title={t('tags')} placement="right" arrow><TagIcon sx={{ fontSize: 18, color: sidebarAccent }} /></Tooltip>
              <Typography variant="caption" sx={{ ml: 0.75, fontWeight: 700 }}>{t('tags')}</Typography>
              {/* 헤더 행 자체가 접기/펼치기 버튼이므로 클릭이 행으로 올라가지 않게 막는다. */}
              {tagFoldersAvailable && (
                <Tooltip title={t('createTagFolder')} placement="bottom" arrow>
                  <IconButton
                    data-testid="lnb-create-tag-folder"
                    size="small"
                    aria-label={t('createTagFolder')}
                    aria-haspopup="dialog"
                    onClick={(event) => { event.stopPropagation(); setTagFolderDialogOpen(true); }}
                    sx={{ ml: 'auto', mr: 0.5, p: 0.25, color: sidebarTextSecondary, '&:hover': { color: sidebarTextPrimary, bgcolor: sidebarHover } }}
                  >
                    <CreateNewFolderOutlinedIcon sx={{ fontSize: 18 }} />
                  </IconButton>
                </Tooltip>
              )}
              <Tooltip title={t('tagIndexOpen')} placement="bottom" arrow>
                <IconButton
                  data-testid="lnb-tag-index"
                  size="small"
                  aria-label={t('tagIndexOpen')}
                  aria-current={isActive(TAG_INDEX_PATH) ? 'page' : undefined}
                  onClick={(event) => { event.stopPropagation(); go(TAG_INDEX_PATH); onMobileClose(); }}
                  sx={{
                    ml: tagFoldersAvailable ? 0 : 'auto',
                    mr: 0.5,
                    p: 0.25,
                    color: isActive(TAG_INDEX_PATH) ? selectedAccent : sidebarTextSecondary,
                    '&:hover': { color: sidebarTextPrimary, bgcolor: sidebarHover },
                  }}
                >
                  <ViewQuiltOutlinedIcon sx={{ fontSize: 18 }} />
                </IconButton>
              </Tooltip>
              <Typography
                data-testid="tag-assignment-total"
                variant="caption"
                title={t('tagAssignmentTotal', { count: totalTagAssignments })}
                aria-label={t('tagAssignmentTotal', { count: totalTagAssignments })}
                sx={{ color: sidebarTextSecondary, minWidth: 24, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
              >
                {totalTagAssignments}
              </Typography>
            </Box>

            <Collapse in={tagsOpen} timeout="auto" unmountOnExit>
              <SidebarSectionContent render={() => <>
              <List dense disablePadding sx={{ pb: tags.length === 0 ? 0 : undefined }}>
                <ListItem disablePadding data-testid="lnb-untagged-row">
                  <ListItemButton
                    data-testid="lnb-untagged"
                    selected={location.pathname === UNTAGGED_PATH}
                    onClick={() => { go(UNTAGGED_PATH); onMobileClose(); }}
                    sx={{
                      borderRadius: 1,
                      mx: 1,
                      pl: 1.5,
                      py: 0.4,
                      color: sidebarTextPrimary,
                      '&:hover': { backgroundColor: sidebarHover },
                      '&.Mui-selected': {
                        color: sidebarTextPrimary,
                        backgroundColor: selectedNavigationBackground,
                        boxShadow: `inset 3px 0 0 ${selectedAccent}`,
                        '&:hover': { backgroundColor: selectedNavigationBackground },
                      },
                    }}
                  >
                    <ListItemText
                      primary={
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          <LabelOffOutlinedIcon aria-hidden data-testid="lnb-untagged-icon" sx={{ fontSize: 14, flexShrink: 0, color: sidebarTextSecondary }} />
                          <Typography noWrap variant="body2" sx={{ fontSize: '0.8rem', flex: 1 }}>{t('untagged')}</Typography>
                          <Typography data-testid="lnb-untagged-count" variant="caption" sx={{ color: sidebarTextDisabled, fontSize: '0.68rem', flexShrink: 0 }}>
                            {untaggedCount}
                          </Typography>
                        </Box>
                      }
                      disableTypography
                    />
                  </ListItemButton>
                </ListItem>
              </List>
              {tagFoldersAvailable && tagFolders.length > 0 && (
                <List dense disablePadding data-testid="lnb-tag-folders">
                  {tagFolders.map(renderTagFolder)}
                </List>
              )}
              {tags.length === 0 ? (
                <Typography variant="caption" sx={{ color: sidebarTextDisabled, px: 2, display: 'block', py: 0.5, pb: 1 }}>
                  {t('addTagHint')}
                </Typography>
              ) : (
                <List dense disablePadding sx={{ pb: 1 }}>
                  {rootTags.map((tag) => renderTagRow(tag))}
                </List>
              )}
              </>} />
            </Collapse>
          </Box>
          )}</SidebarDisclosure>
          {beforeFolders?.(onMobileClose, folderRowSx)}
          <SidebarDisclosure control={foldersSection}>{(foldersOpen, toggleFolders) => (
          <SidebarFolderSection label={t('folders')} testId="lnb-folders-section" open={foldersOpen}
            onToggle={toggleFolders} onEntered={revealCreatedFolder} unmountOnExit
            icon={<FolderIcon sx={{ fontSize: 18, color: sidebarAccent }} />}
            actions={<>
                <Tooltip title={t('refreshFolders')} placement="right" arrow>
                  <span>
                    <IconButton
                      size="small"
                      aria-label={t('refreshFolders')}
                      onClick={() => void handleRefresh()}
                      disabled={refreshing}
                      sx={{ p: 0.25, color: sidebarTextSecondary, '&:hover': { color: sidebarTextPrimary, bgcolor: sidebarHover } }}
                    >
                      {refreshing ? <CircularProgress size={14} /> : <RefreshIcon sx={{ fontSize: 16 }} />}
                    </IconButton>
                  </span>
                </Tooltip>
                <Tooltip title={t('createFolder')} placement="right" arrow>
                  <IconButton
                    size="small"
                    data-testid="create-folder-button"
                    onClick={() => setDialogOpen(true)}
                    sx={{ p: 0.25, color: sidebarTextSecondary, '&:hover': { color: sidebarTextPrimary, bgcolor: sidebarHover } }}
                  >
                    <CreateNewFolderIcon sx={{ fontSize: 16 }} />
                  </IconButton>
                </Tooltip>
            </>}>
              <SidebarSectionContent render={() => <>
              {recentBooks && (
                <List dense disablePadding>
                  <ListItem disablePadding sx={{ pr: 7 }}>
                    <ListItemButton
                      component={Link}
                      to={navigationGuard?.(RECENT_BOOKS_PATH) ?? RECENT_BOOKS_PATH}
                      selected={isActive(RECENT_BOOKS_PATH)}
                      aria-current={isActive(RECENT_BOOKS_PATH) ? 'page' : undefined}
                      onClick={onMobileClose}
                      sx={{ borderRadius: 1, mx: 1, py: 0.5, color: sidebarTextPrimary, '&:hover': { bgcolor: sidebarHover }, '&.Mui-selected': { backgroundColor: selectedNavigationBackground, boxShadow: `inset 3px 0 0 ${selectedAccent}`, '&:hover': { backgroundColor: selectedNavigationBackground } } }}
                    >
                      <ListItemIcon sx={{ minWidth: 24, color: sidebarTextSecondary }}><ScheduleIcon aria-hidden sx={{ fontSize: 16 }} /></ListItemIcon>
                      <ListItemText disableTypography primary={<Typography noWrap variant="body2" sx={{ fontSize: '0.8rem' }}>{t(RSC.SIDEBAR_FOLDERS_RECENT_BUTTON)}</Typography>} />
                    </ListItemButton>
                  </ListItem>
                </List>
              )}
              {loading ? (
                <Box sx={{ display: 'flex', justifyContent: 'center', py: 1 }}>
                  <CircularProgress size={14} />
                </Box>
              ) : folders.length === 0 ? (
                <Typography variant="caption" sx={{ color: sidebarTextDisabled, px: 2, display: 'block', pb: 1 }}>
                  {t('createFolderHint')}
                </Typography>
              ) : (
                <List dense disablePadding>
                  {orderedFolders.map((folder) => {
                    const folderPath = `/folder/${encodeURIComponent(folder.name)}`;
                    const selected = location.pathname === folderPath;
                    const dragOver = dragOverFolder === folder.name;
                    const parent = localFolderParent(folder);
                    const label = parent ? libraryFolderLabel(folder.name) : folder.name;

                    return (
                      <ListItem
                        key={folder.name}
                        ref={folder.name === folderToReveal.current ? createdFolderRow : undefined}
                        data-testid="lnb-folder-row"
                        data-depth={parent ? 1 : 0}
                        disablePadding
                        secondaryAction={
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
                            <Tooltip title={t('renameFolder')} placement="right" arrow>
                              <IconButton
                                size="small"
                                data-testid="lnb-folder-rename"
                                aria-label={`${label} ${t('renameFolder')}`}
                                onClick={(event) => openRenameFolder(folder, event)}
                                sx={{ p: 0.5, color: sidebarTextSecondary, opacity: 0.8, '&:hover': { opacity: 1, color: sidebarTextPrimary, bgcolor: sidebarHover } }}
                              >
                                <EditOutlinedIcon sx={{ fontSize: 16 }} />
                              </IconButton>
                            </Tooltip>
                            {!folder.isRoot && <Tooltip title={t(deletingFolders.has(folder.name) ? 'deleting' : 'deleteFolder')} placement="right" arrow>
                              <IconButton
                                size="small"
                                data-testid="lnb-folder-delete"
                                aria-label={`${label} ${t(deletingFolders.has(folder.name) ? 'deleting' : 'deleteFolder')}`}
                                aria-busy={deletingFolders.has(folder.name)}
                                aria-disabled={deletingFolders.has(folder.name)}
                                onClick={(event) => {
                                  if (deletingFolders.has(folder.name)) event.stopPropagation();
                                  else void handleDeleteFolder(folder.name, event);
                                }}
                                sx={{ p: 0.5, color: sidebarTextSecondary, opacity: 0.8, '&:hover': { opacity: 1, color: 'error.main', bgcolor: sidebarHover } }}
                              >
                                {deletingFolders.has(folder.name) ? <CircularProgress size={16} color="inherit" /> : <DeleteIcon sx={{ fontSize: 16 }} />}
                              </IconButton>
                            </Tooltip>}
                            {folder.isRoot && <Box aria-hidden="true" sx={{ width: 24, height: 24 }} />}
                          </Box>
                        }
                        sx={{ pr: 7 }}
                        onDragOver={(event) => {
                          if (!isBookDrag(event)) return;
                          event.preventDefault();
                          event.dataTransfer.dropEffect = 'move';
                          setDragOverFolder(folder.name);
                        }}
                        onDragLeave={() => setDragOverFolder(null)}
                        onDrop={(event) => { if (isBookDrag(event)) void handleDropOnFolder(folder.name, event); }}
                      >
                        <ListItemButton
                          selected={selected}
                          aria-current={selected ? 'page' : undefined}
                          onClick={() => { go(folderPath); onMobileClose(); }}
                          sx={{
                            ...(parent ? subfolderRowSx : folderRowSx),
                            outline: dragOver ? '2px solid' : 'none',
                            outlineColor: sidebarAccent,
                            backgroundColor: dragOver ? 'action.selected' : undefined,
                          }}
                        >
                          <ListItemText
                            primary={
                              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                                <Typography noWrap variant="body2" translate="no" sx={{ fontSize: '0.8rem', flex: 1 }}>
                                    {label}
                                </Typography>
                                <Typography
                                  variant="caption"
                                  sx={{ color: selected ? sidebarTextPrimary : sidebarTextDisabled, fontSize: '0.68rem', flexShrink: 0, minWidth: 32, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
                                >
                                  {t('pdfCount', { count: folder.pdfCount })}
                                </Typography>
                              </Box>
                            }
                            disableTypography
                          />
                        </ListItemButton>
                      </ListItem>
                    );
                  })}
                </List>
              )}
              </>} />
          </SidebarFolderSection>
          )}</SidebarDisclosure>
          {extraFolderSections?.(onMobileClose, folderRowSx, subfolderRowSx)}

          <List dense disablePadding sx={{ py: 0.5 }}>
            <Tooltip title={t('bookmarks')} placement="right" arrow>
              <ListItemButton
                data-testid="lnb-bookmarks"
                aria-label={t('bookmarks')}
                selected={isActive('/bookmarks')}
                onClick={() => { go('/bookmarks'); onMobileClose(); }}
                sx={{ borderRadius: 1, mx: 1, py: 0.6, color: sidebarTextPrimary, '&:hover': { bgcolor: sidebarHover }, '&.Mui-selected': { color: sidebarTextPrimary, backgroundColor: selectedNavigationBackground, boxShadow: `inset 3px 0 0 ${selectedAccent}`, '&:hover': { backgroundColor: selectedNavigationBackground } } }}
              >
                <ListItemIcon sx={{ minWidth: 28 }}><AttachFileIcon sx={{ fontSize: 17, color: sidebarAccent }} /></ListItemIcon>
                <ListItemText primary={<Typography variant="caption" fontWeight={700}>{t('bookmarks')}</Typography>} />
                <Typography variant="caption" aria-hidden="true" sx={{ color: sidebarTextDisabled, fontSize: '0.68rem' }}>{bookmarkCount}</Typography>
              </ListItemButton>
            </Tooltip>
          </List>
        </Box>
        {extraSidebarItems.some((item) => item.placement === 'footer') && (
          <List dense disablePadding sx={{ flexShrink: 0, py: 0.5, borderTop: '1px solid', borderColor: sidebarDivider }}>
            {extraSidebarItems.filter((item) => item.placement === 'footer').map((item) => (
              <ListItemButton
                key={item.path}
                data-testid={`lnb-footer-${item.path.replace(/^\//, '').replace(/\//g, '-')}`}
                selected={isActive(item.path)}
                onClick={() => { go(item.path); onMobileClose(); }}
                sx={{ borderRadius: 1, mx: 1, py: 0.65, color: sidebarTextPrimary, '&:hover': { bgcolor: sidebarHover }, '&.Mui-selected': { color: sidebarTextPrimary, backgroundColor: selectedNavigationBackground, boxShadow: `inset 3px 0 0 ${selectedAccent}`, '&:hover': { backgroundColor: selectedNavigationBackground } } }}
              >
                <ListItemIcon sx={{ minWidth: 28, color: isActive(item.path) ? selectedAccent : sidebarTextSecondary }}>{item.icon}</ListItemIcon>
                <ListItemText primary={<Typography variant="caption" fontWeight={700} letterSpacing={0.5}>{sidebarLabel(item)}</Typography>} />
              </ListItemButton>
            ))}
          </List>
        )}
        {extraSidebarFooter && (
          <Box sx={{ flexShrink: 0, color: sidebarTextPrimary, borderTop: '1px solid', borderColor: sidebarDivider }}>
            {extraSidebarFooter}
          </Box>
        )}
      </Drawer>
      <LibraryCommentsPopup panelId={commentsPanelId} launcher={commentsLauncher} />

      {editTag && <TagEditDialog tag={editTag} onClose={() => setEditTag(null)}
        onShare={ShareDialog && editTag.bookCount > 0 ? () => { setShareTag(editTag.name); setEditTag(null); } : undefined} />}
      {shareTag && ShareDialog && <ShareDialog source={{ kind: 'tag', tag: shareTag }} onClose={() => setShareTag(null)} />}
      {editTagFolder && <TagFolderEditDialog folder={editTagFolder} defaultColor={sidebarAccent} onClose={() => setEditTagFolder(null)} />}

      <Menu
        anchorEl={tagFolderMenu?.anchor}
        open={tagFolderMenu !== null}
        onClose={() => setTagFolderMenu(null)}
        MenuListProps={{ id: tagFolderMenuId, 'aria-label': t(RSC.SIDEBAR_TAGFOLDER_MOVE_BUTTON) }}
        PaperProps={{ sx: { maxHeight: 320, maxWidth: 'min(320px, calc(100vw - 32px))' } }}
      >
        {tagFolders.length === 0
          ? <MenuItem disabled>{t(RSC.SIDEBAR_TAGFOLDER_NOFOLDERS_MESSAGE)}</MenuItem>
          : tagFolders.map((folder) => (
            <MenuItem
              key={folder.name}
              onClick={() => {
                if (!tagFolderMenu) return;
                setTagFolderMenu(null);
                addTagToFolder(folder.name, tagFolderMenu.tag);
              }}
            >
              <Typography noWrap variant="body2" translate="no">{folder.name}</Typography>
            </MenuItem>
          ))}
      </Menu>
      <TagNoticeSnackbar
        notice={sidebarError ? { severity: 'error', message: sidebarError } : null}
        onClose={() => setSidebarError(null)}
      />

      <SidebarPreferencesDialog
        open={preferencesOpen}
        onClose={() => setPreferencesOpen(false)}
        t={t}
        colorMode={colorMode}
        onColorModeChange={(value) => pdfitAppearancePreferenceModel.setMode(value)}
        language={languagePreference && selectedLanguage ? {
          value: selectedLanguage,
          labels: languagePreference.labels(selectedLanguage),
          onChange: (value) => languagePreference.model.setLanguage(value),
        } : undefined}
      />

      {dialogOpen && <NameDialog title={t('createFolder')} label={t('folderName')} submitLabel={t('create')}
        pendingLabel={t('creating')} fallbackError={ui('요청에 실패했습니다.')}
        onSubmit={handleCreate} onClose={() => setDialogOpen(false)} />}
      {tagFolderDialogOpen && <NameDialog title={t('createTagFolder')} label={t('tagFolderName')} submitLabel={t('create')}
        pendingLabel={t('creating')} fallbackError={ui('요청에 실패했습니다.')} normalize={normalizeTagFolderName} maxLength={TAG_FOLDER_NAME_MAX}
        testId="create-tag-folder-dialog" inputTestId="create-tag-folder-input" submitTestId="create-tag-folder-save"
        onSubmit={handleCreateTagFolder} onClose={() => setTagFolderDialogOpen(false)} />}
      {renameTarget && <NameDialog key={renameTarget.name} title={t('renameFolder')} label={t('folderName')} submitLabel={t('save')}
        pendingLabel={t('renaming')} fallbackError={ui('폴더 이름을 변경하지 못했습니다.')} initialValue={localFolderParent(renameTarget) ? libraryFolderLabel(renameTarget.name) : renameTarget.name}
        inputTestId="rename-folder-input" submitTestId="rename-folder-save"
        onSubmit={handleRenameFolder} onClose={() => setRenameTarget(null)} />}
      <Dialog open={!!confirmDelete} onClose={() => setConfirmDelete(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{t('deleteConfirmation')}</DialogTitle>
        <DialogContent>
          <Typography translate="no" sx={{ whiteSpace: confirmDelete?.kind === 'all_tags' ? 'pre-line' : 'normal' }}>
            {confirmDelete?.kind === 'folder'
              ? t('deleteFolderQuestion', { name: confirmDelete.name })
              : confirmDelete?.kind === 'tag_folder'
                ? t('deleteTagFolderQuestion', { name: confirmDelete.name })
              : confirmDelete?.kind === 'all_tags'
                ? t('deleteAllTagsQuestion', { count: confirmDelete.count ?? 0 })
                : t('deleteTagQuestion', { name: confirmDelete?.name ?? '', count: confirmDelete?.count ?? 0 })}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button color="error" onClick={() => setConfirmDelete(null)}>{t('cancel')}</Button>
          <Button color="error" variant="contained" sx={{ bgcolor: "error.dark", "&:hover": { bgcolor: "error.main" } }} onClick={() => void confirmDeleteItem()}>{t('delete')}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
});

export default LNB;
