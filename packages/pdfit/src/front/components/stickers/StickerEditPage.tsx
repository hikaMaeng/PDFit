import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import ContentPasteOutlined from '@mui/icons-material/ContentPasteOutlined';
import FileUploadOutlined from '@mui/icons-material/FileUploadOutlined';
import { stickerUrl } from '../../api/stickers.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { StickerEditor, StickerPickerModel } from '../../model/stickers.js';
import ManualTagInput from '../ManualTagInput.js';
import TagChip from '../TagChip.js';
import { RSC } from './resource.js';

const limits = 'PNG · 5 MiB · 4096 × 4096';
type Props = { editor: StickerEditor; model: StickerPickerModel; tags: string[] };

export function StickerEditPage({ editor, model, tags }: Props) {
  const { t } = usePdfitI18n();
  const { item, image, error, remove, draft, reading } = editor;
  const { busy } = model;
  const input = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string>();
  useEffect(() => { body.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (!image) { setUrl(undefined); return; }
    const src = URL.createObjectURL(image);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [image]);
  const preview = item ? stickerUrl(item.id) : url;
  return <Box ref={body} tabIndex={-1} sx={{ display: 'grid', gap: 1.5, outline: 'none', gridTemplateColumns: 'minmax(0, 1fr)' }}
    onPaste={event => {
      if (item || busy) return;
      const files = Array.from(event.clipboardData.files);
      if (!files.length) return;
      event.preventDefault();
      event.stopPropagation();
      void editor.choose(files.find(file => file.type === 'image/png') ?? files[0]);
    }}>
    <Box sx={{ height: 150, border: '1px dashed', borderColor: 'divider', borderRadius: 2, display: 'grid', placeItems: 'center',
      backgroundImage: 'conic-gradient(#8882 25%, transparent 0 50%, #8882 0 75%, transparent 0)', backgroundSize: '20px 20px' }}>
      {preview ? <img src={preview} alt={item?.tags?.join(', ') ?? 'PNG'} width={132} height={132} style={{ objectFit: 'contain' }} />
        : <Typography variant="body2" color="text.secondary">{reading ? t(RSC.loading) : limits}</Typography>}
    </Box>
    {!item && <Box sx={{ display: 'flex', justifyContent: 'center', gap: 1, flexWrap: 'wrap' }}>
      <input ref={input} hidden type="file" accept="image/png,.png" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void editor.choose(file);
      }} />
      <Button size="small" startIcon={<FileUploadOutlined />} variant="outlined" disabled={busy}
        onClick={() => input.current?.click()}>{t(RSC.upload)}</Button>
      <Button size="small" startIcon={<ContentPasteOutlined />} variant="outlined" disabled={busy}
        onClick={() => void editor.choose()}>{t(RSC.paste)} (Ctrl+V)</Button>
    </Box>}
    {error && <Alert severity="warning">{error === 'tags' ? t(RSC.tags) : error === 'paste' ? t(RSC.clipboard) : limits}</Alert>}
    {remove ? <Typography variant="body2">{t(RSC.remove)}</Typography> : <>
      <Box sx={{ display: 'flex', gap: .5, flexWrap: 'wrap', alignItems: 'center', minHeight: 30 }}>
        {!editor.tags.length && <Typography variant="caption" color="text.secondary">{t(RSC.none)}</Typography>}
        {editor.tags.map(tag => <TagChip hashLabel key={tag} tag={tag} disabled={busy} onDelete={() => editor.removeTag(tag)} />)}
      </Box>
      <ManualTagInput tags={tags} assignedTags={editor.tags} value={draft} disabled={busy}
        onInputChange={editor.setDraft} onAdd={editor.addTag}>
        <Button size="small" variant="outlined" disabled={busy || !draft.trim()} onClick={() => editor.addTag(draft)}>{t(RSC.add)}</Button>
      </ManualTagInput>
    </>}
    <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
      <Button disabled={busy} onClick={() => model.back()}>{t(RSC.cancel)}</Button>
      <Button variant="contained" color={remove ? 'error' : 'primary'} disabled={busy || reading || error === 'tags' || (!item && !image)}
        onClick={() => void model.save()}>{t(remove ? RSC.delete : RSC.save)}</Button>
    </Box>
    {!remove && <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: .5, pt: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
      {tags.filter(tag => !editor.tags.includes(tag)).map(tag => <TagChip key={tag} tag={tag} compact hashLabel
        disabled={busy} onClick={() => editor.addTag(tag)} />)}
    </Box>}
  </Box>;
}
