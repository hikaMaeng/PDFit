import { Box, Typography } from '@mui/material';
import { memo, useCallback, useSyncExternalStore } from 'react';
import type { ViewerToolModel } from '../../viewer/toolModel.js';
import type { BookmarkRecord } from '../../../common/protocol/bookmarks/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { BookmarkActions, type ClipTools } from './BookmarkActions.js';
import { BookmarkPanel } from './BookmarkPanel.js';

type Props = {
  id: string;
  bookKey: string;
  armed: boolean;
  toolModel: ViewerToolModel;
  onRefresh?: () => void | Promise<unknown>;
  bookmarks: BookmarkRecord[];
  tools: ClipTools;
  onGoToPage: (page: number) => void;
};

export const BookmarkSidebar = memo(function BookmarkSidebar({ id, bookKey, armed, toolModel, onRefresh, bookmarks, tools, onGoToPage }: Props) {
  const open = useSyncExternalStore(toolModel.subscribe, toolModel.isClipPanelOpen, toolModel.isClipPanelOpen);
  const navigate = useCallback((page: number) => {
    toolModel.finishClipSelection();
    onGoToPage(page);
  }, [toolModel, onGoToPage]);
  if (!open) return null;
  return <BookmarkPanel id={id} bookKey={bookKey} armed={armed} count={bookmarks.length} onClose={toolModel.closeClipPanel} onRefresh={onRefresh}>
    {bookmarks.map(item => <BookmarkCard key={item.id} item={item} tools={tools} onGoToPage={navigate} />)}
  </BookmarkPanel>;
});

const BookmarkCard = memo(function BookmarkCard({ item, tools, onGoToPage }: Pick<Props, 'tools' | 'onGoToPage'> & { item: BookmarkRecord }) {
  const { t, ui } = usePdfitI18n();
  const page = t('clipPage', { page: item.pageIndex + 1 }).toUpperCase();
  return <Box component="article" sx={{
    position: 'relative', mb: 1, border: `2px solid ${item.borderColor}`, borderRadius: 1, overflow: 'hidden',
    contentVisibility: 'auto', containIntrinsicBlockSize: item.comment ? 'auto 152px' : 'auto 128px', bgcolor: 'background.paper',
  }}>
    <Box data-testid="bookmark-card" component="button" type="button" disabled={item.pageDeleted}
      aria-label={item.pageDeleted ? t('clipPageDeleted') : `${ui('북마크 페이지로 이동')} · ${page}`}
      onClick={() => onGoToPage(item.pageIndex + 1)}
      sx={{ display: 'block', width: '100%', border: 0, p: 0, bgcolor: 'transparent', color: 'text.primary',
        textAlign: 'left', cursor: item.pageDeleted ? 'default' : 'pointer',
        '&:hover:not(:disabled)': { bgcolor: 'action.hover' },
        '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 } }}>
      <Box component="span" sx={{ display: 'block', height: 92, bgcolor: '#161618', position: 'relative' }}>
        <Box component="img" src={item.imageUrl} alt="" loading="lazy" decoding="async"
          sx={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }} />
        {item.fillColor && <Box component="span" sx={{ position: 'absolute', inset: 0, bgcolor: item.fillColor, opacity: item.fillOpacity }} />}
      </Box>
      {item.comment && <Typography component="span" variant="caption" noWrap sx={{ display: 'block', px: 0.75, pt: 0.5 }}>{item.comment}</Typography>}
      <Typography component="span" variant="caption" noWrap title={item.pageDeleted ? t('clipPageDeleted') : page}
        sx={{ display: 'block', lineHeight: '32px', pl: 0.75, pr: '112px' }}>
        {item.pageDeleted ? t('clipPageDeleted') : page}
      </Typography>
    </Box>
    <Box sx={{ position: 'absolute', right: 2, bottom: 2 }}><BookmarkActions item={item} tools={tools} /></Box>
  </Box>;
});
