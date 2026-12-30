import { PopupDialog } from '../viewer-popup/Popup.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import { memo, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Box, Button, CircularProgress, DialogActions, DialogContent, DialogTitle, IconButton, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import { publishedComments } from '../../model/publishedComments.js';
import { PublishedCommentsPanel, PublicationRefresh } from './PublishedComments.js';
import AddIcon from '@mui/icons-material/Add';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import CloseIcon from '@mui/icons-material/Close';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import { CommentAssets } from './CommentAssets.js';
import { ThreadPanel } from './Thread.js';
import { CommentQuiz } from './CommentQuiz.js';
import { CommentQuizEditor } from './CommentQuizEditor.js';
import {
  BOOK_COMMENT_IMAGE_BYTES, BOOK_COMMENT_IMAGE_LIMIT, BOOK_COMMENT_IMAGE_TYPES, BOOK_COMMENT_LIMIT,
  bookCommentImageUrl, bookCommentPageCount, type BookComment, type CommentBook,
} from '../../../common/protocol/book-comments/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { PdfitMarkdown } from '../markdown/PdfitMarkdown.js';
import { bookCommentsModel, libraryCommentsModel, viewerBookCommentsModel } from './model.js';
import { COMMENT } from './resource.js';
import { viewerPopupBookKey } from '../../model/viewerPopupGeometry.js';
import { ViewerPopupFrame } from '../viewer-popup/ViewerPopupFrame.js';
import { VIEWER_POPUP_CLOSE_INSET, ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { ViewerPopupText } from '../viewer-popup/ViewerPopupText.js';

type BoardProps = { book: CommentBook; onClose: () => void };

function BookCommentContent({ book, comment, model }: { book: CommentBook; comment: BookComment; model: BoardModel }) {
  const { t } = usePdfitI18n();
  return <>
    {comment.referenceBook && <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
      {comment.referenceBook.folder} / {comment.referenceBook.filename}
    </Typography>}
    {Boolean(comment.referencePages?.length) && <Typography variant="body2" color="text.secondary" sx={{ mb: .5, overflowWrap: 'anywhere' }}>
      {t(COMMENT.REFERENCE_PAGES)} · {comment.referencePages?.join(', ')}
    </Typography>}
    {comment.body.trim() && <PdfitMarkdown body={comment.body} renderImages />}
    {comment.quiz && <CommentQuiz quiz={comment.quiz} model={model} answerKey={`${comment.id}:${comment.updatedAt}`} />}
    {comment.images?.map(({ id, name }) => <Box component="img" key={id} alt={name}
      src={bookCommentImageUrl(book, comment.id, id)} loading="lazy"
      sx={{ display: 'block', width: '100%', height: 'auto', mt: 1 }} />)}
  </>;
}

type CommentListProps = {
  book: CommentBook;
  model: typeof bookCommentsModel;
  dateFormat: Intl.DateTimeFormat;
  disabled: boolean;
};

const CommentList = memo(function CommentList({ comments, ...props }: CommentListProps & { comments: BookComment[] }) {
  return <ViewerPopupText kind="comments" bookKey={viewerPopupBookKey(props.book)}>
    {comments.map((entry) => <CommentRow key={entry.id} {...props} entry={entry} />)}
  </ViewerPopupText>;
});

const CommentRow = memo(function CommentRow({ book, model, entry, disabled, dateFormat }: CommentListProps & { entry: BookComment }) {
  const { t } = usePdfitI18n();
  return <Box component="article" sx={{
    py: 1.5,
    '&:first-of-type': { pt: 0 },
    '&:not(:last-of-type)': { borderBottom: '1px solid', borderColor: 'divider' },
  }}>
    <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={.5}>
      <Stack direction="row" alignItems="center" spacing={.75}>
        {entry.source === 'robo' && <Box component="span" role="img" aria-label={t(COMMENT.FROM_ROBO)} title={t(COMMENT.FROM_ROBO)}
          data-testid="comment-from-robo" sx={{ display: 'inline-flex', color: 'primary.main' }}>
          <SmartToyOutlinedIcon fontSize="small" />
        </Box>}
        <Typography component="time" variant="caption" color="text.secondary" dateTime={entry.updatedAt}>{dateFormat.format(new Date(entry.updatedAt))}</Typography>
      </Stack>
      <Stack direction="row" spacing={.5}>
        <Button size="small" disabled={disabled} onClick={() => model.setMode('edit', entry.id)}>{t('edit')}</Button>
        <Button size="small" color="error" disabled={disabled} onClick={() => model.setMode('delete', entry.id)}>{t('delete')}</Button>
      </Stack>
    </Stack>
    <BookCommentContent book={book} comment={entry} model={model} />
    <ThreadPanel book={book} id={entry.id} summary={entry.discussion} />
  </Box>;
});

const CommentEditor = memo(function CommentEditor({ model, formId, comment }: {
  model: typeof bookCommentsModel; formId: string; comment?: BookComment;
}) {
  const { t } = usePdfitI18n();
  const bodyInput = useRef<HTMLTextAreaElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const { mode, saving, draftImages, draftReferencePages, imageError, referencePagesError, draftQuiz } = model;
  return <Box component="form" id={formId} onSubmit={(event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = form.get('body');
    const pages = form.get('referencePages');
    if (typeof body === 'string' && typeof pages === 'string') void model.save(body, pages);
  }}>
    <TextField inputRef={bodyInput} autoFocus fullWidth multiline required={!!draftQuiz || !draftImages.length} minRows={draftQuiz ? 2 : 5} maxRows={12} name="body"
      label={t(draftQuiz ? COMMENT.QUIZ_QUESTION : COMMENT.BODY)} defaultValue={mode === 'edit' ? comment?.body : ''}
      inputProps={{ maxLength: BOOK_COMMENT_LIMIT, readOnly: saving }} />
    <CommentQuizEditor model={model} />
    <TextField fullWidth name="referencePages" label={t(COMMENT.REFERENCE_PAGES)}
      defaultValue={draftReferencePages} error={referencePagesError} onChange={model.clearReferencePagesError}
      helperText={referencePagesError ? <DismissibleAlert compact onDismiss={model.clearReferencePagesError}>
        {t(COMMENT.REFERENCE_PAGES_ERROR)}
      </DismissibleAlert> : t(COMMENT.REFERENCE_PAGES_HINT)}
      inputProps={{ readOnly: saving, dir: 'ltr' }} sx={{ mt: 2 }} />
    <CommentAssets model={model} bodyInput={bodyInput} />
    <Button startIcon={<AttachFileIcon />} disabled={saving || draftImages.length >= BOOK_COMMENT_IMAGE_LIMIT}
      onClick={() => imageInput.current?.click()} sx={{ mt: 1 }}>{t(COMMENT.ATTACH_IMAGES)}</Button>
    <input ref={imageInput} type="file" hidden multiple aria-label={t(COMMENT.ATTACH_IMAGES)}
      accept={BOOK_COMMENT_IMAGE_TYPES.join(',')} onChange={(event) => {
        model.addImages(Array.from(event.currentTarget.files ?? []));
        event.currentTarget.value = '';
      }} />
    {imageError && <DismissibleAlert severity="warning" onDismiss={model.dismissImageError}>{t(COMMENT.IMAGE_LIMIT, {
      count: BOOK_COMMENT_IMAGE_LIMIT, size: BOOK_COMMENT_IMAGE_BYTES / 1024 / 1024,
    })}</DismissibleAlert>}
    {draftImages.length > 0 && <Stack component="ul" spacing={.5} sx={{ px: 0, my: 1, listStyle: 'none' }}>
      {draftImages.map(({ id, name }) => <Stack component="li" key={id} direction="row" alignItems="center" spacing={1}>
        <Typography variant="body2" noWrap sx={{ flex: 1 }} title={name}>{name}</Typography>
        <IconButton size="small" disabled={saving} aria-label={t(COMMENT.REMOVE_IMAGE, { name })}
          onClick={() => model.removeImage(id)}><CloseIcon fontSize="small" /></IconButton>
      </Stack>)}
    </Stack>}
  </Box>;
});

type BoardModel = typeof bookCommentsModel;

function useBoard(model: BoardModel) {
  useSyncExternalStore(model.subscribe, model.getBoardVersion, model.getBoardVersion);
  return model;
}

function CommentFilters({ model }: { model: BoardModel }) {
  const { t } = usePdfitI18n();
  const { mode, filter } = useBoard(model);
  return <>
    <Button size="small" variant={filter === 'latest' ? 'outlined' : 'text'} aria-pressed={filter === 'latest'}
      disabled={mode !== 'read'} onClick={() => model.setFilter('latest')} sx={{ minWidth: 0, flexShrink: 0 }}>{t(COMMENT.LATEST)}</Button>
    <Button size="small" variant={filter === 'current' ? 'outlined' : 'text'} aria-pressed={filter === 'current'}
      disabled={mode !== 'read'} onClick={() => model.setFilter('current')} sx={{ minWidth: 0, flexShrink: 0 }}>{t(COMMENT.CURRENT_PAGE)}</Button>
  </>;
}

function CommentRefresh({ model, size }: { model: BoardModel; size?: 'small' | 'medium' }) {
  const { loading, saving, mode } = useBoard(model);
  return <ViewerPopupRefreshButton size={size} onRefresh={model.retry} busy={loading} disabled={saving || mode !== 'read'} />;
}

/** The list, the editor and their buttons, shared by the modal dialog and the floating popup. */
function BookCommentsBoard({ book, model, floating }: { book: CommentBook; model: BoardModel; floating?: boolean }) {
  const { language, t } = usePdfitI18n();
  const formId = useId();
  const content = useRef<HTMLDivElement>(null);
  useBoard(model);
  const { loading, saving, error, mode, page, selectedId, filter } = model;
  const comment = page?.comments.find((entry) => entry.id === selectedId);
  const visiblePage = loading || error === 'load' ? null : page;
  const pageCount = bookCommentPageCount(visiblePage?.total ?? 0);
  const composing = mode === 'create' || mode === 'edit';
  const reading = mode === 'read';
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }), [language]);
  const { folder, filename, freeDrive, driveFileId, library } = book;
  const listBook = useMemo(() => ({ folder, filename, freeDrive, driveFileId, library }), [folder, filename, freeDrive, driveFileId, library]);

  useLayoutEffect(() => { if (content.current) content.current.scrollTop = 0; }, [mode, visiblePage]);

  return <>
    <DialogContent ref={content} dividers tabIndex={0} data-testid="book-comments-content" aria-busy={loading || saving}
      sx={{ minHeight: 0, overflowY: 'auto', overscrollBehaviorY: 'contain', px: { xs: 2, sm: 3 } }}>
      {error === 'load' && <DismissibleAlert severity="error" action={<Button color="inherit" onClick={model.retry}>{t('retry')}</Button>}>{t(COMMENT.LOAD_ERROR)}</DismissibleAlert>}
      {error === 'save' && <DismissibleAlert severity="error" sx={{ mb: 2 }}>{t(COMMENT.SAVE_ERROR)}</DismissibleAlert>}
      {loading && <Box role="status" aria-label={t('loading')} sx={{ display: 'grid', placeItems: 'center', py: 4 }}><CircularProgress size={24} /></Box>}
      {composing && <CommentEditor model={model} formId={formId} comment={comment} />}
      {!error && visiblePage?.total === 0 && reading &&
        <Typography color="text.secondary">{t(filter === 'current' ? COMMENT.CURRENT_PAGE_EMPTY : library ? COMMENT.LIBRARY_EMPTY : COMMENT.EMPTY)}</Typography>}
      {reading && visiblePage && visiblePage.total > 0 &&
        <CommentList book={listBook} comments={visiblePage.comments} model={model} disabled={Boolean(error)} dateFormat={dateFormat} />}
      {mode === 'delete' && comment && <ViewerPopupText kind="comments" bookKey={viewerPopupBookKey(book)} sx={{ mb: 2 }}>
        <Box component="article">
          <Typography component="time" variant="caption" color="text.secondary" dateTime={comment.updatedAt}>{dateFormat.format(new Date(comment.updatedAt))}</Typography>
          <BookCommentContent book={book} comment={comment} model={model} />
        </Box>
      </ViewerPopupText>}
      {mode === 'delete' && <Alert severity="warning">{t(COMMENT.DELETE_CONFIRM)}</Alert>}
    </DialogContent>
    {reading ? <DialogActions disableSpacing sx={{ flexWrap: 'wrap', gap: .75, pl: { xs: 1, sm: 2 },
      pr: floating ? 4 : { xs: 1, sm: 2 } }}>
      {visiblePage && visiblePage.total > 0 && <Stack component="nav" aria-label={t(COMMENT.BUTTON)} direction="row" gap={.5} flexWrap="wrap" alignItems="center">
        <Button disabled={visiblePage.page <= 1} onClick={() => void model.load(visiblePage.page - 1)}>{t('previousPage')}</Button>
        <Typography variant="body2" aria-live="polite">{t(COMMENT.PAGE, { page: visiblePage.page, total: pageCount })}</Typography>
        <Button disabled={visiblePage.page >= pageCount} onClick={() => void model.load(visiblePage.page + 1)}>{t('nextPage')}</Button>
      </Stack>}
      <Button variant="contained" startIcon={<AddIcon />} disabled={loading || Boolean(error)} onClick={() => model.setMode('create')}
        sx={{ marginInlineStart: 'auto' }}>{t(COMMENT.CREATE)}</Button>
    </DialogActions> : <DialogActions sx={{ paddingRight: floating ? 4 : undefined }}>
      <Button disabled={saving} onClick={() => model.setMode('read')}>{t('cancel')}</Button>
      {composing
        ? <Button variant="contained" disabled={saving} type="submit" form={formId}>{t('save')}</Button>
        : <Button variant="contained" color="error" disabled={saving} onClick={() => void model.save()}>{t('delete')}</Button>}
    </DialogActions>}
  </>;
}

export default function BookCommentsDialog({ book, onClose }: BoardProps) {
  const titleId = useId();
  const { t } = usePdfitI18n();
  const model = bookCommentsModel;
  const saving = useSyncExternalStore(model.subscribe, () => model.saving, () => model.saving);
  return <PopupDialog open fullWidth maxWidth={false} onClose={() => { if (!model.saving) onClose(); }} aria-labelledby={titleId}
    PaperProps={{ sx: {
      m: { xs: 1, sm: 2, md: 3 },
      width: { xs: 'calc(100% - 16px)', sm: 'calc(100% - 32px)', md: 'calc(100% - 48px)' },
      height: { xs: 'calc(100dvh - 16px)', sm: 'calc(100dvh - 32px)', md: 'calc(100dvh - 48px)' },
      maxWidth: 1200,
      maxHeight: 'none',
      overflow: 'hidden',
    } }}>
    <DialogTitle id={`${titleId}-heading`} sx={{ display: 'flex', direction: 'ltr', alignItems: 'center', gap: .5,
      pl: { xs: 2, sm: 3 }, paddingRight: VIEWER_POPUP_CLOSE_INSET, py: { xs: 1.5, sm: 2 } }}>
      <Typography noWrap dir="auto" component="span" variant="h6" id={titleId} sx={{ flex: 1, minWidth: 0 }}>{t(book.library ? COMMENT.LIBRARY : COMMENT.BUTTON)}</Typography>
      <CommentRefresh model={model} size="medium" />
      <ViewerPopupCloseButton size="medium" onClose={onClose} disabled={saving} />
    </DialogTitle>
    <BookCommentsBoard book={book} model={model} />
  </PopupDialog>;
}

const floatingCommentsRect = ({ width }: { width: number }) => ({ x: width - 480 - 8, y: 12, width: 480, height: 620 });

export const FloatingBookComments = memo(function FloatingBookComments({ id, book, onClose }: BoardProps & { id: string }) {
  const { t } = usePdfitI18n();
  const library = book.library === true;
  const model = library ? libraryCommentsModel : viewerBookCommentsModel;
  const [published, showPublished] = useState(false);
  const reading = useSyncExternalStore(model.subscribe, () => model.mode === 'read');
  const saving = useSyncExternalStore(model.subscribe, () => model.saving, () => model.saving);
  return <ViewerPopupFrame kind="comments" book={library ? undefined : book} id={id} position={library ? 'fixed' : 'absolute'}
    title={t(library ? COMMENT.LIBRARY : COMMENT.BUTTON)} moveLabel={t(COMMENT.MOVE)}
    ariaLabel={library ? t(COMMENT.LIBRARY) : undefined}
    heading={library && <Tabs value={published ? 1 : 0} aria-label={t(COMMENT.BUTTON)}
      onChange={(_, value) => {
        if (value === 1) void publishedComments.load(1);
        else model.retry();
        showPublished(value === 1);
      }}
      sx={{ minWidth: 0, minHeight: 34, '& .MuiTab-root': { minWidth: 0, minHeight: 34, py: .5, px: .75,
        fontWeight: 600, textTransform: 'none', flexShrink: 1, lineHeight: 1.3 } }}>
      <Tab icon={<ForumOutlinedIcon sx={{ fontSize: 17 }} />} iconPosition="start" label={t(COMMENT.LIBRARY)} />
      <Tab disabled={!reading || saving} label={t(COMMENT.PUBLISHED)} />
    </Tabs>}
    testId={library ? 'library-comments-panel' : undefined}
    headerTestId={library ? 'library-comments-drag-handle' : 'viewer-comments-drag-handle'}
    defaultRect={library ? undefined : floatingCommentsRect} closeDisabled={saving} onClose={onClose}
    actions={published ? <PublicationRefresh /> : <>{!library && <CommentFilters model={model} />}<CommentRefresh model={model} /></>}>
    {published ? <PublishedCommentsPanel /> : <BookCommentsBoard book={book} model={model} floating />}
  </ViewerPopupFrame>;
});
