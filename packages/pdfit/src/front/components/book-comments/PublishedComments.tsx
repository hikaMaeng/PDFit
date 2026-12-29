import { useState, useSyncExternalStore } from 'react';
import { Avatar, Box, Button, CircularProgress, DialogActions, DialogContent, IconButton, Link, Stack, Tooltip, Typography } from '@mui/material';
import { UnpublishDialog } from './UnpublishDialog.js';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import ChevronRight from '@mui/icons-material/ChevronRight';
import KeyOutlined from '@mui/icons-material/KeyOutlined';
import ChatBubbleOutline from '@mui/icons-material/ChatBubbleOutline';
import VisibilityOutlined from '@mui/icons-material/VisibilityOutlined';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import LocalLibraryOutlined from '@mui/icons-material/LocalLibraryOutlined';
import MenuBookOutlined from '@mui/icons-material/MenuBookOutlined';
import { FREE_DRIVE_PATH, freeDriveBookPath } from '../../../common/protocol/free-drive/index.js';
import type { CommentBook, PublishedComment } from '../../../common/protocol/book-comments/index.js';
import { withCoverVersion } from '../../api/covers.js';
import { foldersApi } from '../../api/folders.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { pageNumbers, publishedComments as model } from '../../model/publishedComments.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { COMMENT as R } from './resource.js';

function cover(book: CommentBook) {
  if (book.freeDrive) return book.folder && book.driveFileId
    ? FREE_DRIVE_PATH + freeDriveBookPath(book.folder, book.driveFileId) + '/cover' : undefined;
  return withCoverVersion(foldersApi.localThumbnailUrl(book.folder, book.filename), book.folder, book.filename);
}

export function PublicationRefresh() {
  useSyncExternalStore(model.subscribe, model.getVersion);
  return <ViewerPopupRefreshButton onRefresh={() => model.load()} busy={model.loading} disabled={model.removing} />;
}

function PublicationRow({ item, onRemove }: { item: PublishedComment; onRemove: () => void }) {
  const { t, language } = usePdfitI18n();
  const { book, title, publishedAt, createdAt, views, replies } = item;
  const stamp = publishedAt ?? createdAt;
  const date = new Date(stamp);
  const source = book?.filename ?? t(R.SHELF);
  const dateLabel = t(publishedAt ? R.DATE : R.ORIGINAL_DATE);
  return <Stack component="li" direction="row" alignItems="center" gap={1.25}
    sx={{ py: 1.25, '& + li': { borderTop: 1, borderColor: 'divider' } }}>
    <Avatar variant="rounded" alt="" src={book ? cover(book) : undefined}
      sx={{ width: 36, height: 48, bgcolor: 'action.hover', color: 'primary.main', '& img': { objectFit: 'contain' } }}>
      {book ? <MenuBookOutlined fontSize="small" /> : <LocalLibraryOutlined fontSize="small" />}
    </Avatar>
    <Stack minWidth={0} flex={1} gap={.5}>
      <Stack direction="row" alignItems="center" gap={.75}>
        <Link href={'/post/' + item.postId} target="_blank" rel="noreferrer" title={title} dir="auto"
          color="text.primary" variant="body2" fontWeight={600} underline="hover" noWrap>{title}</Link>
        {item.visibility === 'private' && <KeyOutlined color="warning" titleAccess={t(R.PRIVATE)} sx={{ fontSize: 17 }} />}
        <Stack component="span" direction="row" gap={.5} alignItems="center" color="text.secondary" fontSize={12}>
          <ChatBubbleOutline titleAccess={t(R.REPLIES)} sx={{ fontSize: 14 }} />{replies.toLocaleString(language)}
        </Stack>
      </Stack>
      <Stack direction="row" alignItems="center" gap={1} color="text.secondary" fontSize={12}>
        <Typography variant="caption" noWrap dir="auto" title={book && !book.freeDrive ? book.folder + ' / ' + source : source}
          sx={{ flex: 1 }}>{source}</Typography>
        <Box component="time" dateTime={stamp} title={dateLabel + ' ' + date.toLocaleString(language)} whiteSpace="nowrap">
          {dateLabel} {date.toLocaleDateString(language, { year: 'numeric', month: 'numeric', day: 'numeric' })}
        </Box>
        <Stack component="span" direction="row" gap={.5} alignItems="center">
          <VisibilityOutlined titleAccess={t(R.VIEWS)} sx={{ fontSize: 16 }} />{views.toLocaleString(language)}
        </Stack>
      </Stack>
    </Stack>
    <Tooltip title={t(R.UNPUBLISH)}>
      <IconButton size="small" aria-label={t(R.UNPUBLISH)} onClick={onRemove} sx={{ '&:hover': { color: 'error.main' } }}>
        <DeleteOutline fontSize="small" />
      </IconButton>
    </Tooltip>
  </Stack>;
}

export function PublishedCommentsPanel() {
  const { t } = usePdfitI18n();
  const [confirm, setConfirm] = useState<PublishedComment>();
  useSyncExternalStore(model.subscribe, model.getVersion);
  const { result, loading, order, error, removing, pages } = model;
  const page = result?.page ?? 1;
  return <>
    <Stack direction="row" gap={.5} alignItems="center" justifyContent="flex-end" sx={{ px: 1.5, py: .5 }}>
      {(['latest', 'oldest'] as const).map(value => <Button key={value} size="small" aria-pressed={value === order}
        disabled={removing} variant={value === order ? 'outlined' : 'text'} onClick={() => void model.load(1, value)}>
        {t(value === 'latest' ? R.LATEST : R.OLDEST)}
      </Button>)}
    </Stack>
    <DialogContent dividers tabIndex={0} aria-busy={loading || removing} sx={{ px: 1.75, py: 0, overscrollBehavior: 'contain' }}>
      {error && <DismissibleAlert severity="error" action={<Button onClick={() => void model.load()}>{t('retry')}</Button>}>
        {t(error === 'load' ? R.LOAD_ERROR : R.SAVE_ERROR)}
      </DismissibleAlert>}
      {loading || removing ? <Box role="status" aria-label={t('loading')} sx={{ textAlign: 'center', py: 4 }}>
        <CircularProgress size={24} />
      </Box> : error !== 'load' && result && (result.total ?
        <Box component="ul" key={order + page} sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {result.items.map(item => <PublicationRow key={item.postId} item={item} onRemove={() => setConfirm(item)} />)}
        </Box> : <Typography color="text.secondary" variant="body2" align="center" py={4}>{t(R.PUBLISHED_EMPTY)}</Typography>)}
    </DialogContent>
    {pages > 0 && error !== 'load' && <DialogActions sx={{ justifyContent: 'center' }}>
      <Stack component="nav" direction="row" dir="ltr" aria-label={t(R.PUBLISHED)} gap={.5}>
        <IconButton size="small" aria-label={t('previousPage')} disabled={page <= 1 || removing}
          onClick={() => void model.load(page - 1)}><ChevronLeft /></IconButton>
        {pageNumbers(page, pages).map(n => <Button key={n} size="small" aria-current={n === page ? 'page' : undefined}
          variant={n === page ? 'contained' : 'text'} disabled={removing} sx={{ minWidth: 32 }}
          onClick={() => void model.load(n)}>{n}</Button>)}
        <IconButton size="small" aria-label={t('nextPage')} disabled={page >= pages || removing}
          onClick={() => void model.load(page + 1)}><ChevronRight /></IconButton>
      </Stack>
    </DialogActions>}
    {confirm && <UnpublishDialog title={confirm.title} onCancel={() => setConfirm(undefined)} onConfirm={() => {
      setConfirm(undefined);
      void model.remove(confirm);
    }} />}
  </>;
}
