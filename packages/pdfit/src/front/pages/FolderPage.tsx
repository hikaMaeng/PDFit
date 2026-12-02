import type { TagIconName } from '../../shared/tagDetails.js';
import { compareUnicode } from '../../shared/unicodeOrder.js';
import { libraryFolderLabel, normalizeNewFolderName } from '../../common/protocol/library-folder/index.js';
import FolderDestinationPicker from '../components/FolderDestinationPicker';
import React, { useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { Box, Typography, IconButton, Tooltip, Button, CircularProgress, Alert, LinearProgress, Dialog, DialogTitle, DialogContent, DialogActions, ToggleButton, ToggleButtonGroup, TextField, useTheme, InputAdornment, List, ListItem, ListItemButton, ListItemIcon, ListItemText } from '@mui/material';
import PictureAsPdfIcon from '@mui/icons-material/PictureAsPdf';
import DescriptionOutlinedIcon from '@mui/icons-material/DescriptionOutlined';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import DeleteIcon from '@mui/icons-material/Delete';
import DriveFileMoveIcon from '@mui/icons-material/DriveFileMove';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import CreateNewFolderOutlinedIcon from '@mui/icons-material/CreateNewFolderOutlined';
import LocalOfferIcon from '@mui/icons-material/LocalOffer';
import RefreshIcon from '@mui/icons-material/Refresh';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import ClearIcon from '@mui/icons-material/Clear';
import SearchIcon from '@mui/icons-material/Search';
import FindInPageOutlinedIcon from '@mui/icons-material/FindInPageOutlined';
import ViewListIcon from '@mui/icons-material/ViewList';
import GridViewIcon from '@mui/icons-material/GridView';
import { foldersApi, FolderInfo, type PdfInfo } from '../api/folders';
import { prepareDroppedPdfFile } from '../upload/resumableUpload';
import { tagsApi } from '../api/tags';
import LibraryBookItem from '../components/LibraryBookItem.js';
import LibraryBookCollection, { libraryRowKeys } from '../components/LibraryBookCollection.js';
import PdfListHeader from '../components/PdfListHeader';
import LibraryFixedControls from '../components/LibraryFixedControls';
import BookMetadataDialog, { type BookMetadataTarget } from '../components/BookMetadataDialog';
import { queueAutomaticCoverLookup } from '../api/bookMetadata';
import { fileIdentity, folderLibraryModel } from '../model/folderLibraryModel';
import { libraryFoldersModel, localFolderParent } from '../model/libraryFoldersModel.js';
import NameDialog from '../components/NameDialog.js';
import { useFolderLibrary } from '../hooks/useFolderLibrary';
import { usePdfitI18n } from '../i18n/usePdfitI18n';
import { isPendingUploadDriveFileId } from '../viewer/openViewer';
import { usePdfitFrontConfig } from '../context';
import { publishTagSummaryOptimistic } from '../model/tagSummaryEvents';
import TagNoticeSnackbar, { type TagNotice } from '../components/TagNoticeSnackbar';
import ManualTagInput from '../components/ManualTagInput.js';
import TagColorPicker, { lastTagInputColor, rememberTagInputColor } from '../components/TagColorPicker';
import TagManagementDialog from '../components/TagManagementDialog.js';
import TagChip from '../components/TagChip';
import HashTagIcon from '../components/HashTagIcon';
import { useTagMutationLocks } from '../components/useTagMutationLocks';
import { synchronizeLibraryMetadata } from '../model/libraryMetadataSync.js';
const folderBookIdentity = (file: PdfInfo) => fileIdentity(file.name, file.driveFileId);
function normalizePdfSearch(value: string): string { return value.normalize('NFC').toLocaleLowerCase().replace(/\s+/g, ' ').trim(); }
interface TagDialogState {
    file: string;
    driveFileId?: string;
    currentTags: string[];
}
function FolderPage({ folderName: requestedFolderName }: {
    folderName?: string;
}) {
    const { t, ui } = usePdfitI18n();
    const theme = useTheme();
    const aiAccentColor = theme.palette.mode === 'light' ? '#b7791f' : '#f59e0b';
    const aiAccentHover = theme.palette.mode === 'light' ? '#956318' : '#fbbf24';
    const aiAccentContrast = theme.palette.mode === 'light' ? '#ffffff' : '#251703';
    const { aiAutoTagAccess, onAiTagRemoved, bookMetadataEnabled, bookResearchAccess, serverThumbnails } = usePdfitFrontConfig();
    const canUseAiAutoTag = aiAutoTagAccess?.() ?? true;
    const { name } = useParams<{
        name: string;
    }>();
    const navigate = useNavigate();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const dragDepthRef = useRef(0);
    const folderName = requestedFolderName ?? name ?? '';
    useSyncExternalStore(libraryFoldersModel.subscribe, libraryFoldersModel.version, libraryFoldersModel.version);
    const folderEntry = libraryFoldersModel.folders.find((folder) => folder.name === folderName);
    const parent = folderEntry && localFolderParent(folderEntry);
    const subfolders = libraryFoldersModel.folders.filter((folder) => localFolderParent(folder) === folderName);
    const [creatingSubfolder, setCreatingSubfolder] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const folderModel = folderLibraryModel.get(folderName);
    const { files, fileTags, isRootFolder, loading, error: loadError } = useFolderLibrary(folderName);
    // 업로드
    const [uploading, setUploading] = useState(false);
    const [uploadProgress, setUploadProgress] = useState(0);
    const [uploadPhase, setUploadPhase] = useState<'uploading' | 'indexing' | 'refreshing'>('uploading');
    const [dragActive, setDragActive] = useState(false); // 이동 다이얼로그
    const [moveDialog, setMoveDialog] = useState<{
        file: string;
        driveFileId?: string;
    } | null>(null);
    const [allFolders, setAllFolders] = useState<FolderInfo[]>([]);
    const [moveTarget, setMoveTarget] = useState('');
    const [moving, setMoving] = useState(false); // 태그 다이얼로그
    const [tagDialog, setTagDialog] = useState<TagDialogState | null>(null);
    const [allTags, setAllTags] = useState<string[]>([]);
    const [tagInput, setTagInput] = useState('');
    const [tagInputColor, setTagInputColor] = useState(lastTagInputColor);
    const [tagLoading, setTagLoading] = useState(false);
    // 폴더 전체 태그를 비우는 동안 문서별 태그 편집을 잠근다.
    const [folderMutation, setFolderMutation] = useState<string | null>(null);
    // 책 하나에 대한 작업은 그 책만 잠근다.
    const locks = useTagMutationLocks();
    /** 태그 다이얼로그가 연 책. 다이얼로그 안의 잠금은 그 책 하나만 따른다. */
    const dialogBookKey = tagDialog ? (tagDialog.driveFileId ?? tagDialog.file) : null;
    const dialogBusy = dialogBookKey !== null && locks.isBookBusy(dialogBookKey);
    const dialogAutoTagging = dialogBookKey !== null && locks.isAutoTagging(dialogBookKey);
    const dialogAutoTagPhase = dialogBookKey === null ? undefined : locks.autoTagPhase(dialogBookKey);
    const [tagNotice, setTagNotice] = useState<TagNotice | null>(null);
    const [confirmClearFolderTags, setConfirmClearFolderTags] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [tagColors, setTagColors] = useState<Record<string, string>>({});
    const [tagIcons, setTagIcons] = useState<Record<string, TagIconName | undefined>>({});
    const [confirmDelete, setConfirmDelete] = useState<{
        kind: 'file';
        name: string;
        driveFileId?: string;
    } | {
        kind: 'folder';
        name: string;
    } | null>(null);
    const [pdfSearch, setPdfSearch] = useState('');
    const [searchOpen, setSearchOpen] = useState(false);
    const [libraryView, setLibraryView] = useState<'list' | 'covers'>(() => window.localStorage.getItem('pdfit.library.view') === 'covers' ? 'covers' : 'list');
    const [metadataTarget, setMetadataTarget] = useState<BookMetadataTarget | null>(null);
    const [coverVersions, setCoverVersions] = useState<Record<string, number>>({});
    const normalizedPdfSearch = normalizePdfSearch(pdfSearch);
    const sortedFiles = useMemo(() => [...files].sort((left, right) => compareUnicode(left.name, right.name)), [files]);
    const visibleFiles = useMemo(() => {
        if (!normalizedPdfSearch) return sortedFiles;
        const terms = normalizedPdfSearch.split(' ');
        return sortedFiles.filter((file) => {
            const tags = fileTags[folderBookIdentity(file)] ?? fileTags[file.name] ?? [];
            const searchable = normalizePdfSearch(`${file.name} ${tags.join(' ')}`);
            return terms.every((term) => searchable.includes(term));
        });
    }, [fileTags, normalizedPdfSearch, sortedFiles]);
    const keys = useMemo(() => libraryRowKeys(visibleFiles, folderBookIdentity), [visibleFiles]);
    useEffect(() => { setPdfSearch(''); setSearchOpen(false); setCreatingSubfolder(false); }, [folderName]);
    useEffect(() => {
        let active = true;
        let request = 0;
        const loadTagDetails = () => {
            const current = ++request;
            void tagsApi.listSummary().then((items) => {
                if (!active || current !== request) return;
                setTagColors(Object.fromEntries(items.map((item) => [item.name, item.color])));
                setTagIcons(Object.fromEntries(items.map((item) => [item.name, item.icon])));
            }).catch(() => undefined);
        };
        loadTagDetails();
        window.addEventListener('tags-changed', loadTagDetails);
        return () => { active = false; window.removeEventListener('tags-changed', loadTagDetails); };
    }, []);
    const handleRefresh = async () => {
        setRefreshing(true);
        try {
            await foldersApi.refresh();
            await synchronizeLibraryMetadata();
            await folderModel.refresh();
            window.dispatchEvent(new Event('folders-changed'));
            window.dispatchEvent(new Event('tags-changed'));
        }
        catch (e) {
            setError(e instanceof Error ? e.message : ui("새로고침에 실패했습니다."));
        }
        finally {
            setRefreshing(false);
        }
    }; // LNB 드래그 드롭으로 태그가 추가됐을 때 즉시 반영
    useEffect(() => {
        const onTagAdded = (e: Event) => {
            const { folder, filename, driveFileId, tag } = (e as CustomEvent<{
                folder: string;
                filename: string;
                driveFileId?: string;
                tag: string;
            }>).detail;
            if (folder !== folderName)
                return;
            folderModel.addTag(filename, tag, driveFileId);
        };
        window.addEventListener('tag-added', onTagAdded);
        return () => window.removeEventListener('tag-added', onTagAdded);
    }, [folderName, folderModel]);
    const uploadFiles = useCallback(async (selected: File[]) => {
        if (selected.length === 0 || uploading)
            return;
        setError(null);
        setUploading(true);
        setUploadProgress(0);
        setUploadPhase('uploading');
        try {
            await foldersApi.upload(folderName, selected, setUploadProgress, setUploadPhase);
            setUploadProgress(100);
        }
        catch (e) {
            setError(e instanceof Error ? e.message : ui("업로드 실패"));
        }
        finally {
            setUploading(false);
            setUploadProgress(0);
        }
    }, [folderModel, folderName, uploading]);
    const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => { const selected = Array.from(e.target.files ?? []); e.target.value = ''; await uploadFiles(selected); };
    const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
        if (!e.dataTransfer.types.includes('Files') || uploading)
            return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragActive(true);
    };
    const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
        if (!e.dataTransfer.types.includes('Files') || uploading)
            return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
    };
    const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
        if (!e.dataTransfer.types.includes('Files'))
            return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0)
            setDragActive(false);
    };
    const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
        if (!e.dataTransfer.types.includes('Files'))
            return;
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragActive(false);
        if (uploading)
            return;
        const transferredFiles = Array.from(e.dataTransfer.files);
        const dropped = transferredFiles.length > 0 ? transferredFiles : Array.from(e.dataTransfer.items).filter((item) => item.kind === 'file').map((item) => item.getAsFile()).filter((file): file is File => file !== null);
        const pdfFiles = (await Promise.all(dropped.map(prepareDroppedPdfFile))).filter((file): file is File => file !== null);
        if (pdfFiles.length === 0) {
            setError(ui("PDF 파일만 업로드할 수 있습니다."));
            return;
        }
        await uploadFiles(pdfFiles);
        if (pdfFiles.length !== dropped.length) {
            setError(ui("PDF가 아닌 파일 {p0}개를 제외했습니다.", { p0: dropped.length - pdfFiles.length }));
        }
    };
    const handleDelete = useCallback((_rowFolder: string, filename: string, driveFileId?: string) => { setConfirmDelete({ kind: 'file', name: filename, driveFileId }); }, []);
    const openDocumentMetadata = useCallback(async (file: {
        name: string;
        driveFileId?: string;
    }) => {
        if (isPendingUploadDriveFileId(file.driveFileId)) {
            setTagNotice({ message: t('pdfStillUploading'), severity: 'info' });
            return;
        }
        let driveFileId = file.driveFileId;
        if (!driveFileId) {
            try {
                await foldersApi.refresh();
                driveFileId = (await foldersApi.listFiles(folderName)).find((candidate) => candidate.name === file.name)?.driveFileId;
            }
            catch {
                driveFileId = undefined;
            }
        }
        if (!driveFileId) {
            setTagNotice({ message: ui("문서 정보를 열기 위한 파일 ID를 확인하지 못했습니다. 새로고침 후 다시 시도해 주세요."), severity: 'error' });
            return;
        }
        setMetadataTarget({ driveFileId, filename: file.name });
    }, [folderName, t]);
    const confirmDeleteItem = async () => {
        if (!confirmDelete)
            return;
        const target = confirmDelete;
        setConfirmDelete(null);
        try {
            if (target.kind === 'file') {
                await foldersApi.deleteFile(folderName, target.name, target.driveFileId);
                folderModel.removeFile(target.name, target.driveFileId);
            }
            else {
                await foldersApi.delete(target.name);
                window.dispatchEvent(new Event('folders-changed'));
                navigate('/');
            }
            window.dispatchEvent(new Event('folders-changed'));
        }
        catch (e) {
            setError(e instanceof Error ? e.message : ui("삭제 실패"));
        }
    };
    const openMoveDialog = useCallback(async (_rowFolder: string, filename: string, driveFileId?: string) => { const folders = await foldersApi.list(); setAllFolders(folders.filter((f) => f.name !== folderName)); setMoveTarget(''); setMoveDialog({ file: filename, driveFileId }); }, [folderName]);
    const handleMove = async () => {
        if (!moveDialog || !moveTarget)
            return;
        setMoving(true);
        try {
            await foldersApi.moveFile(folderName, moveTarget, moveDialog.file, moveDialog.driveFileId);
            folderModel.removeFile(moveDialog.file, moveDialog.driveFileId);
            window.dispatchEvent(new Event('folders-changed'));
            setMoveDialog(null);
        }
        catch (e) {
            setError(e instanceof Error ? e.message : ui("이동 실패"));
        }
        finally {
            setMoving(false);
        }
    }; // ─── 태그 다이얼로그 ──────────────────────────────────────
    const openTagDialog = useCallback(async (_rowFolder: string, filename: string, driveFileId?: string) => {
        if (isPendingUploadDriveFileId(driveFileId)) {
            setTagNotice({ message: t('pdfStillUploading'), severity: 'info' });
            return;
        }
        setTagDialog({ file: filename, driveFileId, currentTags: fileTags[fileIdentity(filename, driveFileId)] ?? fileTags[filename] ?? [] });
        setTagLoading(true);
        setTagInput('');
        try {
            const [currentTags, globalTags] = await Promise.all([tagsApi.listForBook(folderName, filename, driveFileId), tagsApi.list(),]);
            setTagDialog({ file: filename, driveFileId, currentTags });
            setAllTags(globalTags);
        }
        catch {
            setError(ui("태그 로드 실패"));
        }
        finally {
            setTagLoading(false);
        }
    }, [fileTags, folderName, t]);
    const handleAddTag = async (tag: string) => {
        if (!tagDialog || !tag.trim() || folderMutation)
            return false;
        const trimmed = tag.trim();
        const isNewTag = !allTags.includes(trimmed);
        if (tagDialog.currentTags.includes(trimmed)) {
            setTagInput('');
            setTagNotice({ message: ui("\"{p0}\"은(는) 이미 추가된 태그입니다.", { p0: trimmed }), severity: 'info' });
            return true;
        }
        const filename = tagDialog.file;
        const driveFileId = tagDialog.driveFileId;
        const bookKey = driveFileId ?? filename;
        if (!locks.begin('tag', bookKey))
            return false;
        setTagNotice({ message: ui("\"{p0}\" 태그를 추가하는 중입니다…", { p0: trimmed }), severity: 'info' });
        try {
            await tagsApi.addTag(folderName, filename, trimmed, driveFileId);
            if (isNewTag) {
                try {
                    await tagsApi.updateColor(trimmed, tagInputColor);
                    setTagColors((current) => ({ ...current, [trimmed]: tagInputColor }));
                }
                catch {
                    setTagNotice({ message: ui("태그는 추가했지만 색상을 저장하지 못했습니다."), severity: 'error' });
                    window.dispatchEvent(new Event('tags-changed'));
                    return true;
                }
            }
            setTagDialog((prev) => prev ? { ...prev, currentTags: [...prev.currentTags, trimmed] } : prev);
            folderModel.addTag(filename, trimmed, driveFileId);
            publishTagSummaryOptimistic(trimmed, 1);
            setAllTags((prev) => prev.includes(trimmed) ? prev : [...prev, trimmed].sort());
            setTagInput('');
            window.dispatchEvent(new Event('tags-changed'));
            setTagNotice({ message: ui("\"{p0}\" 태그가 추가되었습니다.", { p0: trimmed }), severity: 'success' });
            return true;
        }
        catch (e) {
            await tagsApi.restoreCachedRelation(folderName, filename, trimmed, false, driveFileId);
            setAllTags(await tagsApi.list());
            setTagDialog((prev) => prev ? { ...prev, currentTags: prev.currentTags.filter((item) => item !== trimmed) } : prev);
            folderModel.removeTag(filename, trimmed, driveFileId);
            const message = e instanceof Error ? e.message : ui("태그 추가 실패");
            setTagNotice({ message: ui("태그를 추가하지 못했습니다. {p0}", { p0: message }), severity: 'error' });
            return false;
        }
        finally {
            locks.end('tag', bookKey);
        }
    };
    const handleCloseTagDialog = async () => {
        if (dialogBusy)
            return;
        if (tagInput.trim() && !tagDialog?.currentTags.includes(tagInput.trim())) {
            void handleAddTag(tagInput);
        }
        setTagDialog(null);
        setTagInput('');
    };
    const handleRemoveTag = async (tag: string) => {
        if (!tagDialog || folderMutation)
            return;
        const filename = tagDialog.file;
        const driveFileId = tagDialog.driveFileId;
        const bookKey = driveFileId ?? filename;
        if (!locks.begin('tag', bookKey))
            return;
        setTagNotice({ message: ui("\"{p0}\" 태그를 삭제하는 중입니다…", { p0: tag }), severity: 'info' });
        setTagDialog((prev) => prev ? { ...prev, currentTags: prev.currentTags.filter((item) => item !== tag) } : prev);
        folderModel.removeTag(filename, tag, driveFileId);
        publishTagSummaryOptimistic(tag, -1);
        try {
            await tagsApi.removeTag(folderName, filename, tag, driveFileId);
            await onAiTagRemoved?.({ folder: folderName, filename, driveFileId, tag });
            window.dispatchEvent(new Event('tags-changed'));
            setTagNotice({ message: ui("\"{p0}\" 태그가 삭제되었습니다.", { p0: tag }), severity: 'success' });
        }
        catch (e) {
            await tagsApi.restoreCachedRelation(folderName, filename, tag, true, driveFileId);
            setTagDialog((prev) => prev && !prev.currentTags.includes(tag) ? { ...prev, currentTags: [...prev.currentTags, tag] } : prev);
            folderModel.addTag(filename, tag, driveFileId);
            publishTagSummaryOptimistic(tag, 1);
            const message = e instanceof Error ? e.message : ui("태그 삭제 실패");
            setTagNotice({ message: ui("태그를 삭제하지 못했습니다. {p0}", { p0: message }), severity: 'error' });
        }
        finally {
            locks.end('tag', bookKey);
        }
    };
    const handleAutoTag = async (file = tagDialog?.file, driveFileId = tagDialog?.driveFileId) => {
        if (!file || folderMutation)
            return;
        if (!canUseAiAutoTag) {
            setTagNotice({ message: t('aiAutoTagPaidOnly'), severity: 'error' });
            return;
        }
        const bookKey = driveFileId ?? file;
        if (!locks.begin('ai', bookKey))
            return;
        setTagNotice({ message: t('aiTaggingInProgress'), severity: 'info' });
        try {
            const result = await tagsApi.autoTag(folderName, file, driveFileId, (phase) => locks.setAutoTagPhase(bookKey, phase));
            if (result.addedTags.length === 0) {
                setTagNotice({ message: t('aiTagsAlreadyApplied'), severity: 'info' });
                return;
            }
            setTagDialog((previous) => previous ? { ...previous, currentTags: [...new Set([...previous.currentTags.filter((tag) => !result.removedTags.includes(tag)), ...result.addedTags])], } : previous);
            for (const tag of result.addedTags)
                folderModel.addTag(file, tag, driveFileId);
            for (const tag of result.removedTags)
                folderModel.removeTag(file, tag, driveFileId);
            setAllTags((previous) => [...new Set([...previous, ...result.addedTags])].sort());
            if (result.removedTags.length > 0)
                setAllTags((previous) => previous.filter((tag) => !result.removedTags.includes(tag)));
            window.dispatchEvent(new Event('tags-changed'));
            setTagNotice({ message: t('aiTagsAdded', { tags: result.addedTags.join(', ') }), severity: 'success' });
        }
        catch (cause) {
            const message = cause instanceof Error ? cause.message : t('aiTaggingFailed');
            setTagNotice({ message: `${t('aiTaggingFailed')} ${message}`, severity: 'error' });
        }
        finally {
            locks.end('ai', bookKey);
        }
    };
    const { folderTagRelations, taggedBookCount } = useMemo(() => {
        const relations: { filename: string; driveFileId?: string; tag: string }[] = [];
        const taggedBooks = new Set<string>();
        for (const file of files) {
            const identity = folderBookIdentity(file);
            const tags = fileTags[identity] ?? fileTags[file.name] ?? [];
            if (tags.length > 0) taggedBooks.add(identity);
            for (const tag of tags) relations.push({ filename: file.name, driveFileId: file.driveFileId, tag });
        }
        return { folderTagRelations: relations, taggedBookCount: taggedBooks.size };
    }, [files, fileTags]);
    const handleClearFolderTags = async () => {
        if (folderMutation || locks.anyBusy || folderTagRelations.length === 0)
            return;
        const targets = [...folderTagRelations];
        setFolderMutation('__clear_folder_tags__');
        setTagNotice({ message: t('clearingFolderTags', { total: targets.length }), severity: 'info' });
        try {
            const result = await tagsApi.clearFolderTags(folderName);
            await onAiTagRemoved?.({ folder: folderName });
            for (const target of targets)
                folderModel.removeTag(target.filename, target.tag, target.driveFileId);
            window.dispatchEvent(new Event('tags-changed'));
            setTagNotice({ message: t('folderTagsCleared', { count: result.removed || targets.length }), severity: 'success' });
        }
        catch (cause) {
            const detail = cause instanceof Error ? cause.message : '';
            const message = `${t('clearFolderTagsFailed')}${detail ? ` ${detail}` : ''}`;
            setTagNotice({ message, severity: 'error' });
        }
        finally {
            setFolderMutation(null);
        }
    };
    const handleInlineRemoveTag = useCallback(async (_rowFolder: string, filename: string, tag: string, driveFileId?: string) => {
        if (folderMutation)
            return;
        const bookKey = driveFileId ?? filename;
        if (!locks.begin('tag', bookKey))
            return;
        setTagNotice({ message: ui("\"{p0}\" 태그를 삭제하는 중입니다…", { p0: tag }), severity: 'info' });
        folderModel.removeTag(filename, tag, driveFileId);
        try {
            await tagsApi.removeTag(folderName, filename, tag, driveFileId);
            await onAiTagRemoved?.({ folder: folderName, filename, driveFileId, tag });
            window.dispatchEvent(new Event('tags-changed'));
            setTagNotice({ message: ui("\"{p0}\" 태그가 삭제되었습니다.", { p0: tag }), severity: 'success' });
        }
        catch (e) {
            await tagsApi.restoreCachedRelation(folderName, filename, tag, true, driveFileId);
            folderModel.addTag(filename, tag, driveFileId);
            const message = e instanceof Error ? e.message : ui("태그 삭제 실패");
            setTagNotice({ message: ui("태그를 삭제하지 못했습니다. {p0}", { p0: message }), severity: 'error' });
        }
        finally {
            locks.end('tag', bookKey);
        }
    }, [folderModel, folderName, folderMutation, locks]);
    if (loading) {
        return <Box sx={{ display: 'flex', justifyContent: 'center', mt: 8 }}><CircularProgress /></Box>;
    }
    return (<Box data-testid="folder-drop-zone" aria-label={t('dropPdf')} onDragEnter={handleDragEnter} onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={(e) => void handleDrop(e)} sx={{ position: 'relative', minHeight: 'calc(100vh - 96px)' }}>
    {dragActive && (<Box data-testid="pdf-drop-overlay" role="status" aria-live="polite" sx={{ position: 'absolute', inset: 0, zIndex: 10, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 1, border: '2px dashed', borderColor: 'primary.main', borderRadius: 2, bgcolor: 'rgba(18, 25, 38, 0.92)', backdropFilter: 'blur(2px)', pointerEvents: 'none', }}>
    <UploadFileIcon color="primary" sx={{ fontSize: 56 }}/>
    <Typography variant="h6" fontWeight={700}>{t('dropPdf')}</Typography>
    <Typography variant="body2" color="text.secondary">{t('dropPdfCopy')}</Typography>
    </Box>)}
    {/* 폴더 헤더 */}
    <Box sx={{ px: 1, py: 0, mb: 0.5 }}>
    <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5 }}>
    <Box data-testid="folder-title-row" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
    <FolderOpenIcon sx={{ fontSize: 32, color: 'primary.main' }}/>
    <Box data-testid="folder-title-summary" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
    {parent && <Button component={Link} to={`/folder/${encodeURIComponent(parent)}`} size="small" translate="no">{parent}</Button>}
    <Typography variant="h5" fontWeight={700} translate="no">{parent ? libraryFolderLabel(folderName) : folderName}</Typography>
    </Box>
    </Box>
        {searchOpen ? <TextField autoFocus onKeyDown={(event) => {
                if (event.key === 'Escape') {
                    setPdfSearch('');
                    setSearchOpen(false);
                }
            }} value={pdfSearch} onChange={(event) => setPdfSearch(event.target.value)} placeholder={t('searchPdfs')} size="small" inputProps={{ 'aria-label': t('searchPdfs'), 'data-testid': 'pdf-search-input' }} InputProps={{ startAdornment: (<InputAdornment position="start">
            <SearchIcon sx={{ fontSize: 19, color: 'text.secondary' }}/>
            </InputAdornment>), endAdornment: (<InputAdornment position="end" sx={{ gap: 0.25 }}>
            <IconButton aria-label={t('closeSearch')} size="small" onClick={() => { setPdfSearch(''); setSearchOpen(false); }} edge="end">
            <ClearIcon sx={{ fontSize: 17 }}/>
            </IconButton>
            </InputAdornment>), }} sx={{ flex: '1 1 240px', width: { xs: '100%', sm: 'auto' }, minWidth: { sm: 210 }, maxWidth: { xs: 'none', sm: 360 }, '& .MuiOutlinedInput-root': { height: 32, bgcolor: 'background.paper' }, }}/> : <Button data-testid="pdf-search-button" size="small" startIcon={<SearchIcon />} onClick={() => setSearchOpen(true)} sx={{ flexShrink: 0 }}>{t('searchPdfs')}</Button>}
    <Box data-testid="folder-header-actions" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 1.5, ml: 'auto' }}>
    {folderEntry?.canCreateSubfolder && <Button size="small" variant="outlined" startIcon={<CreateNewFolderOutlinedIcon />} onClick={() => setCreatingSubfolder(true)}>{t('createFolder')}</Button>}
    <Button data-testid="upload-pdf" variant="outlined" size="small" startIcon={<UploadFileIcon />} onClick={() => fileInputRef.current?.click()} disabled={uploading} sx={{ transition: 'background-color 160ms ease', '&:hover': { bgcolor: theme.palette.mode === 'light' ? '#edf4ff' : 'rgba(59,130,246,.18)', borderColor: 'primary.main' } }}>
    {t('upload')}
    </Button>
    <Button data-testid="refresh-folder" variant="outlined" size="small" startIcon={refreshing ? <CircularProgress size={16} color="inherit"/> : <RefreshIcon />} onClick={() => void handleRefresh()} disabled={refreshing || loading} sx={{ transition: 'background-color 160ms ease', '&:hover': { bgcolor: theme.palette.mode === 'light' ? '#edf4ff' : 'rgba(59,130,246,.18)', borderColor: 'primary.main' } }}>
    {t('refresh')}
    </Button>
    <Button data-testid="clear-folder-tags" sx={theme.palette.mode === 'light' ? { color: 'text.secondary', borderColor: '#ccd3dd', '&:hover': { borderColor: '#9298a2', bgcolor: 'action.hover' } } : undefined} variant="outlined" size="small" startIcon={folderMutation === '__clear_folder_tags__' ? <CircularProgress size={16} color="inherit"/> : <LocalOfferIcon />} disabled={folderTagRelations.length === 0 || folderMutation !== null || locks.anyBusy} onClick={() => setConfirmClearFolderTags(true)}>
    {t('clearAllFolderTags')}
    </Button>
    </Box>
    </Box>
    </Box>
    <LibraryFixedControls>
        {files.length > 0 && (<Box data-testid="folder-list-toolbar" role="toolbar" aria-label={t('bookList')} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1.5, mt: 2, px: 0.5, py: 0.5, minHeight: 44, borderTop: '1px solid', borderBottom: '1px solid', borderColor: 'divider', }}>
        <Typography data-testid="folder-document-count" variant="body2" color="text.secondary" sx={{ mx: 0.75, whiteSpace: 'nowrap' }}>{t('pdfCount', { count: files.length })}</Typography>
        <ToggleButtonGroup exclusive size="small" value={libraryView} onChange={(_, value: 'list' | 'covers' | null) => {
                if (!value)
                    return;
                setLibraryView(value);
                window.localStorage.setItem('pdfit.library.view', value);
            }} aria-label={libraryView === 'list' ? t('listView') : t('coverView')} sx={{ ml: 1.5, p: 0.25, flexShrink: 0, borderRadius: 1.25, bgcolor: 'action.hover', '& .MuiToggleButton-root': { px: 1, border: 0, borderRadius: 1, color: 'text.secondary' }, '& .Mui-selected': { bgcolor: 'rgba(148, 163, 184, 0.18)', color: 'text.primary' }, }}>
        <ToggleButton value="list" aria-label={t('listView')}>
        <Tooltip title={t('listView')} arrow><Box component="span" sx={{ display: 'flex' }}><ViewListIcon fontSize="small"/></Box></Tooltip>
        </ToggleButton>
        <ToggleButton value="covers" aria-label={t('coverView')}>
        <Tooltip title={t('coverView')} arrow><Box component="span" sx={{ display: 'flex' }}><GridViewIcon fontSize="small"/></Box></Tooltip>
        </ToggleButton>
        </ToggleButtonGroup>
        </Box>)}
    {uploading && (<Box sx={{ mt: 2 }}>
    <LinearProgress variant="determinate" value={uploadProgress}/>
    <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
    {uploadPhase === 'uploading' ? t('transferringFiles') : uploadPhase === 'indexing' ? t('indexingMetadata') : t('refreshingList')}
    {uploadProgress}%            </Typography>
    </Box>)}
    {files.length > 0 && visibleFiles.length > 0 && libraryView === 'list' && <PdfListHeader />}
    </LibraryFixedControls>
    {(loadError ?? error) && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{loadError ?? error}</Alert>}
    {subfolders.length > 0 && <List dense aria-label={t('folders')} sx={{ mb: 2 }}>
      {subfolders.map((folder) => <ListItem key={folder.name} disablePadding>
        <ListItemButton component={Link} to={`/folder/${encodeURIComponent(folder.name)}`}>
          <ListItemIcon><FolderOpenIcon fontSize="small" /></ListItemIcon>
          <ListItemText primary={libraryFolderLabel(folder.name)} primaryTypographyProps={{ translate: 'no' }} />
          <Typography variant="caption" color="text.secondary">{t('pdfCount', { count: folder.pdfCount })}</Typography>
        </ListItemButton>
      </ListItem>)}
    </List>}
    {/* PDF 목록 */}
    <Box>
        {files.length === 0 ? (subfolders.length ? null : <Box sx={{ py: 6, textAlign: 'center' }}>
        <DescriptionOutlinedIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 1 }}/>
        <Typography color="text.secondary">{t('noPdfs')}</Typography>
        <Typography variant="body2" color="text.disabled" sx={{ mt: 0.5 }}>
        {t('uploadEmptyHint')}
        </Typography>
        <Button startIcon={<UploadFileIcon />} onClick={() => fileInputRef.current?.click()} sx={{ mt: 2 }}>
        {t('upload')}
        </Button>
        </Box>) : visibleFiles.length === 0 ? (<Box data-testid="pdf-search-empty" sx={{ py: 8, textAlign: 'center' }}>
        <FindInPageOutlinedIcon sx={{ fontSize: 44, color: 'text.disabled', mb: 1 }}/>
        <Typography color="text.secondary">{t('noPdfSearchResults')}</Typography>
        <Button startIcon={<ClearIcon />} onClick={() => setPdfSearch('')} sx={{ mt: 1.5 }}>
        {t('clearPdfSearch')}
        </Button>
        </Box>) : (<>
        <LibraryBookCollection view={libraryView} resetKey={folderName} items={visibleFiles}
            renderItem={(file, index) => {
                const actionKey = file.driveFileId ?? file.name;
                const autoTagging = locks.isAutoTagging(actionKey);
                return <LibraryBookItem key={keys[index]} view={libraryView}
                    folder={folderName} filename={file.name} driveFileId={file.driveFileId}
                    size={file.size} modifiedAt={file.modifiedAt} clipCount={file.clipCount} clipCountRevision={file.clipCountRevision}
                    serverCover={serverThumbnails} coverVersion={file.driveFileId ? coverVersions[file.driveFileId] : undefined}
                    tags={fileTags[fileIdentity(file.name, file.driveFileId)] ?? fileTags[file.name] ?? []} tagColors={tagColors} tagIcons={tagIcons}
                    onTagDelete={(folder, filename, tag) => handleInlineRemoveTag(folder, filename, tag, file.driveFileId)}
                    onManageTags={(folder, filename) => openTagDialog(folder, filename, file.driveFileId)}
                    onAutoTag={canUseAiAutoTag ? (_folder, filename) => void handleAutoTag(filename, file.driveFileId) : undefined}
                    autoTagging={autoTagging}
                    autoTagPhase={locks.autoTagPhase(actionKey)}
                    autoTagDisabled={!canUseAiAutoTag || folderMutation !== null || locks.isBookBusy(actionKey) || (locks.autoTagSlotsFull && !autoTagging)}
                    onEditMetadata={bookMetadataEnabled && !isPendingUploadDriveFileId(file.driveFileId) ? () => void openDocumentMetadata(file) : undefined}
                    onCoverVisible={bookMetadataEnabled ? (driveFileId) => queueAutomaticCoverLookup(driveFileId, () => setCoverVersions((current) => ({ ...current, [driveFileId]: Date.now() }))) : undefined}
                    onMove={(folder, filename) => void openMoveDialog(folder, filename, file.driveFileId)}
                    onDelete={(folder, filename) => handleDelete(folder, filename, file.driveFileId)}
                />;
            }} />
        </>)}
    </Box>
    <BookMetadataDialog target={metadataTarget} onClose={() => setMetadataTarget(null)} onCoverChanged={(driveFileId) => setCoverVersions((current) => ({ ...current, [driveFileId]: Date.now() }))} canUseAiResearch={bookResearchAccess?.() ?? false} onUpgrade={() => { setMetadataTarget(null); navigate('/pricing'); }}/>
    {/* 숨겨진 파일 input */}
    <input ref={fileInputRef} type="file" accept=".pdf" multiple hidden onChange={handleUpload}/>
    {/* 파일 이동 다이얼로그 */}
    {creatingSubfolder && folderEntry?.canCreateSubfolder && <NameDialog key={folderName} title={t('createFolder')} label={t('folderName')} submitLabel={t('create')}
      pendingLabel={t('creating')} fallbackError={ui('요청에 실패했습니다.')} normalize={normalizeNewFolderName}
      onClose={() => setCreatingSubfolder(false)} onSubmit={async (name) => {
        libraryFoldersModel.add(await foldersApi.create(name, folderName));
        void libraryFoldersModel.load();
      }} />}
    <Dialog open={!!moveDialog} onClose={() => setMoveDialog(null)} maxWidth="xs" fullWidth>
    <DialogTitle>{t('moveToFolder')}</DialogTitle>
    <DialogContent>
    <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
    {t('chooseMoveFolder')}
    <Box component="span" data-testid="move-document-filename" sx={{ display: 'block', mt: .75, overflowWrap: 'anywhere' }}>{ui("파일명")} : <Box component="span" translate="no">{moveDialog?.file}</Box></Box>
    </Typography>
    <FolderDestinationPicker folders={allFolders} value={moveTarget} onChange={setMoveTarget} disabled={moving}/>
    </DialogContent>
    <DialogActions>
    <Button onClick={() => setMoveDialog(null)} disabled={moving}>{t('cancel')}</Button>
    <Button variant="contained" onClick={handleMove} disabled={!moveTarget || moving}>
    {moving ? t('moving') : t('move')}
    </Button>
    </DialogActions>
    </Dialog>
    <Dialog open={!!confirmDelete} onClose={() => setConfirmDelete(null)} maxWidth="xs" fullWidth>
    <DialogTitle>{t('deleteConfirmation')}</DialogTitle>
    <DialogContent>
    <Typography>
    {confirmDelete?.kind === 'folder' ? t('deleteFolderQuestion', { name: confirmDelete.name }) : t('deletePdfQuestion', { name: confirmDelete?.name ?? '' })}
    </Typography>
    </DialogContent>
    <DialogActions>
    <Button color="error" onClick={() => setConfirmDelete(null)}>{t('cancel')}</Button>
    <Button color="error" variant="contained" sx={{ bgcolor: "error.dark", "&:hover": { bgcolor: "error.main" } }} onClick={() => void confirmDeleteItem()}>{t('delete')}</Button>
    </DialogActions>
    </Dialog>
    <Dialog open={confirmClearFolderTags} onClose={() => setConfirmClearFolderTags(false)} maxWidth="sm" fullWidth>
    <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
    <LocalOfferIcon sx={{ color: aiAccentColor }}/>
    {t('clearFolderTags')}
    </DialogTitle>
    <DialogContent>
    <Typography sx={{ whiteSpace: { sm: 'nowrap' } }}>{t('clearFolderTagsQuestionPrimary', { bookCount: taggedBookCount, tagCount: folderTagRelations.length })}</Typography>
    <Typography color="text.secondary" sx={{ mt: 0.5 }}>{t('clearFolderTagsQuestionSecondary')}</Typography>
    </DialogContent>
    <DialogActions>
    <Button onClick={() => setConfirmClearFolderTags(false)}>{t('cancel')}</Button>
    <Button variant="contained" startIcon={<LocalOfferIcon />} onClick={() => { setConfirmClearFolderTags(false); void handleClearFolderTags(); }} sx={{ color: aiAccentContrast, bgcolor: aiAccentColor, '&:hover': { bgcolor: aiAccentHover } }}>
    {t('clearFolderTagsAction')}
    </Button>
    </DialogActions>
    </Dialog>
    {/* 태그 관리 다이얼로그 */}
    <TagManagementDialog open={!!tagDialog} onClose={() => void handleCloseTagDialog()}>
    <DialogTitle sx={{ pb: 1 }}>
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
    <HashTagIcon color="primary" fontSize="small"/>
    {t('manageTags')}
    </Box>
    </DialogTitle>
    <DialogContent>
        {tagLoading ? (<Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
        <CircularProgress size={24}/>
        </Box>) : (<>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
        {ui("파일명 :")}{' '}<Box component="span" translate="no">{tagDialog?.file}</Box>
        </Typography>
        {/* 현재 태그 목록 */}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mb: 2, minHeight: 32 }}>
        {tagDialog?.currentTags.length === 0 ? (<Typography variant="caption" color="text.disabled">{t('noTags')}</Typography>) : (tagDialog?.currentTags.map((tag) => (<TagChip hashLabel key={tag} tag={tag} color={tagColors[tag]} disabled={dialogBusy} onDelete={() => void handleRemoveTag(tag)}/>)))}
        </Box>
        {/* 태그 추가 (자동완성 + 자유입력) */}
        <ManualTagInput tags={allTags} assignedTags={tagDialog?.currentTags} value={tagInput}
          disabled={dialogBusy} onInputChange={setTagInput} onAdd={(tag) => void handleAddTag(tag)}>
        <TagColorPicker color={tagInputColor} onChange={(color) => { setTagInputColor(color); rememberTagInputColor(color); }} label={ui("새 태그 색상")} variant="swatch"/>
        <Button data-testid="add-tag-button" variant="contained" size="small" disabled={dialogBusy} onClick={(event) => {
                if (tagInput.trim())
                    void handleAddTag(tagInput);
                else
                    event.currentTarget.parentElement?.querySelector('input')?.focus();
            }} sx={{ flexShrink: 0, bgcolor: '#3b82f6', color: '#ffffff', '&:hover': { bgcolor: '#2563eb' } }}>{ui("추가")}</Button>
        </ManualTagInput>
        {!canUseAiAutoTag && <Typography data-testid="pdf-auto-classify-access-guide" variant="body2" color="text.secondary" sx={{ mt: 2, fontSize: 14, lineHeight: 1.6 }}>{ui('유료 이용권 결제 시 AI 자동태그를 사용할 수 있습니다.')}</Typography>}
        </>)}
    </DialogContent>
    <DialogActions sx={{ justifyContent: canUseAiAutoTag ? 'space-between' : 'flex-end' }}>
    {canUseAiAutoTag && <Box sx={{ minWidth: 0 }}>
    <Button startIcon={dialogAutoTagging ? <CircularProgress size={16}/> : <AutoAwesomeIcon />} disabled={!canUseAiAutoTag || tagLoading || dialogBusy || folderMutation !== null} title={!canUseAiAutoTag ? t('aiAutoTagPaidOnly') : t('aiAutoTag')} onClick={() => void handleAutoTag()} sx={{ color: aiAccentColor, '&:hover': { bgcolor: `${aiAccentColor}1f` } }}>
    {dialogAutoTagPhase ? t(dialogAutoTagPhase === 'queued' ? 'aiModelQueued' : 'aiModelRunning') : t(dialogAutoTagging ? 'aiTagging' : 'aiAutoTag')}
    </Button>
    </Box>}
    <Button disabled={dialogBusy} onClick={() => void handleCloseTagDialog()}>{t('close')}</Button>
    </DialogActions>
    </TagManagementDialog>
    <TagNoticeSnackbar notice={tagNotice} onClose={() => setTagNotice(null)}/>
    </Box>);
}
export default React.memo(FolderPage);
