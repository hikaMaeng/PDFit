import { memo, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Box, Button, ButtonBase, Chip, IconButton, Link, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import LocalOfferOutlinedIcon from '@mui/icons-material/LocalOfferOutlined';
import type { Sticker } from '../../../common/protocol/stickers/index.js';
import type { AnnotationRect } from '../../../common/protocol/annotations/index.js';
import { useViewerPopupLayer } from '../../hooks/useViewerPopupLayer.js';
import { stickerUrl } from '../../api/stickers.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { sortedStickers, stickerTags, StickerPickerModel } from '../../model/stickers.js';
import { ViewerPopupFrame } from '../viewer-popup/ViewerPopupFrame.js';
import { StickerEditPage } from './StickerEditPage.js';
import { RSC } from './resource.js';

type Props = { bookKey: string; onPick(item: Sticker): AnnotationRect | null; onClose(): void };

// Page projections change during every gesture. Only the handlers need the latest projection.
export function StickerPicker(props: Props) {
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  const handlers = useMemo(() => ({
    onPick: (item: Sticker) => latest.current.onPick(item),
    onClose: () => latest.current.onClose(),
  }), []);
  return <StickerPopup bookKey={props.bookKey} {...handlers} />;
}

const StickerPopup = memo(function StickerPopup({ bookKey, onPick, onClose }: Props) {
  const model = useMemo(() => new StickerPickerModel(), []);
  useSyncExternalStore(model.subscribe, model.snapshot);
  useEffect(() => { void model.refresh(); }, [model]);
  const { t, language } = usePdfitI18n();
  const { busy, collapsed, editor, failed, offline, filter, items } = model;
  const { zIndex } = useViewerPopupLayer(collapsed);
  const tags = useMemo(() => stickerTags(items, language), [items, language]);
  const shown = useMemo(() => sortedStickers(model.visible(), language), [items, filter, language, model]);
  const recent = model.recent();
  function pick(item: Sticker, button: HTMLElement) {
    const popup = button.closest('[role="dialog"]')?.getBoundingClientRect();
    model.picked(item.id, button.querySelector('img')?.naturalWidth ? onPick(item) : null, popup);
  }
  const title = editor ? editor.remove ? RSC.delete : editor.item ? RSC.manage : RSC.add : RSC.title;
  return <>
    {collapsed && createPortal(<Button variant="contained" startIcon={<ExpandMoreIcon />}
      title={t(RSC.expand)} aria-expanded={false} onClick={() => model.setCollapsed(false)}
      sx={{ position: 'fixed', top: 8, right: 48, zIndex }}>{t(RSC.title)}</Button>, document.body)}
    <ViewerPopupFrame kind="stickers" bookKey={bookKey} testId="sticker-picker" open={!collapsed}
    title={t(title)} onClose={onClose} closeDisabled={busy} autoFocus={!editor}
    onEscape={() => {
      if (busy) return;
      if (editor) model.back();
      else onClose();
    }}
    actions={!editor && <>
      <Button size="small" startIcon={<AddIcon />} disabled={busy} onClick={() => model.edit()}>{t(RSC.add)}</Button>
      <IconButton size="small" title={t(RSC.collapse)} aria-label={t(RSC.collapse)}
        onClick={() => model.setCollapsed(true)}><ExpandLessIcon /></IconButton>
    </>}>
    <Box data-popup-body="" key={editor ? 'editor' : 'list'} sx={{ overflowY: 'auto', overscrollBehavior: 'contain', minHeight: 0, flex: 1, p: 1.5, pb: 3 }}>
      {offline && !editor && <Alert severity="warning">{t(RSC.offline)}</Alert>}
      {failed && <Alert severity="error" action={!editor && <Button onClick={() => void model.refresh()}>{t(RSC.retry)}</Button>}>{t(RSC.error)}</Alert>}
      {editor ? <StickerEditPage model={model} editor={editor} tags={tags} /> : <>
        {recent.length > 0 && <Box role="group" aria-label={t(RSC.recent)}
          sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1, flexWrap: 'wrap' }}>
          <Typography variant="caption" color="text.secondary">{t(RSC.recent)}</Typography>
          {recent.map((item, index) => <ButtonBase key={item.id} disabled={busy}
            aria-label={t(RSC.recent) + ' ' + (index + 1) + ' · ' + (item.tags?.join(', ') || t(RSC.none))}
            title={item.tags?.join(', ') || t(RSC.none)} onClick={event => pick(item, event.currentTarget)}
            sx={{ width: 44, height: 44, borderRadius: 2, bgcolor: 'action.hover',
              '&:hover, &:focus-visible': { bgcolor: 'action.selected' } }}>
            <img src={stickerUrl(item.id, true)} alt="" draggable={false} width={36} height={36} style={{ objectFit: 'contain' }} />
          </ButtonBase>)}
        </Box>}
        <Box role="group" aria-label={t(RSC.title)} sx={{ display: 'flex', flexWrap: 'wrap', gap: .625, mb: 1.5 }}>
          {[null, ...tags].map(tag => <Chip key={tag ?? ''} size="small" label={tag ?? t(RSC.all)}
            aria-pressed={filter === tag} title={tag ?? t(RSC.all)} onClick={() => model.select(tag)}
            color={filter === tag ? 'primary' : 'default'} variant={filter === tag ? 'filled' : 'outlined'}
            sx={{ fontSize: 12, height: 20, maxWidth: '100%' }} />)}
        </Box>
        {busy ? t(RSC.loading) : !shown.length && t(RSC.empty)}
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(min(104px,100%),1fr))', gap: 1 }}>
          {shown.map((item, index) => {
            const personal = item.id.startsWith('private-');
            const group = t(personal ? RSC.personal : RSC.common);
            const label = item.tags.join(', ') || t(RSC.none);
            const number = ' ' + (index + 1);
            return <Box key={item.id} sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 2, minWidth: 0,
              contentVisibility: 'auto', containIntrinsicHeight: 'auto 116px',
              '&:hover, &:focus-within': { borderColor: 'primary.main' } }}>
              <ButtonBase disabled={busy} title={group} aria-label={group + number + ' · ' + label}
                sx={{ width: '100%', height: 88, borderRadius: 2, '&:hover, &:focus-visible': { bgcolor: 'action.hover' } }}
                onClick={event => pick(item, event.currentTarget)}>
                <img src={stickerUrl(item.id, true)} alt="" loading="lazy" draggable={false} width={72} height={72} style={{ objectFit: 'contain' }} />
              </ButtonBase>
              <Box sx={{ display: 'flex', alignItems: 'center', pl: .75, pr: .25, pb: .25 }}>
                <Typography noWrap flex={1} title={label} variant="caption">{item.tags.filter(tag => tag !== filter).join(', ') || label}</Typography>
                <IconButton size="small" disabled={busy} title={t(RSC.manage)} aria-label={t(RSC.manage) + number} onClick={() => model.edit(item)}>
                  <LocalOfferOutlinedIcon sx={{ fontSize: 16 }} />
                </IconButton>
                {personal && <IconButton size="small" disabled={busy} title={t(RSC.delete)} aria-label={t(RSC.delete) + number}
                  onClick={() => model.edit(item, true)}><DeleteOutlineIcon sx={{ fontSize: 17 }} /></IconButton>}
              </Box>
            </Box>;
          })}
        </Box>
        <Typography component="footer" variant="caption" color="text.secondary" mt={2}>
          <Link href="https://github.com/jdecked/twemoji" target="_blank" rel="noreferrer">Twemoji</Link>
          {' © Twitter, Inc. and other contributors · SVG → PNG · '}
          <Link href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</Link>
        </Typography>
      </>}
    </Box>
  </ViewerPopupFrame>
  </>;
});
