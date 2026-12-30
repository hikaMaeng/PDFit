import { createContext, useContext, useState, type ComponentType } from 'react';
import { Box, ButtonBase, IconButton, Paper, Typography } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import PictureAsPdfOutlinedIcon from '@mui/icons-material/PictureAsPdfOutlined';
import { LIBRARIAN_PATH, type LibrarianImage, type LibrarianTurn } from '../../common/protocol/librarian/index.js';
import type { LibrarianText } from '../messages.js';
import type { Conversation } from '../model/Conversation.js';

export type ImagePopup = ComponentType<{ name: string; src: string; onClose: () => void }>;
export const PreviewContext = createContext<ImagePopup | null>(null);

type Props = {
  t: LibrarianText;
  images?: LibrarianImage[] | LibrarianTurn['images'];
  uploads?: LibrarianTurn['uploads'];
  draft?: Conversation;
};

export function Attachments({ t, images, uploads, draft }: Props) {
  const Preview = useContext(PreviewContext);
  const [preview, setPreview] = useState<{ src: string; name: string }>();
  if (!images?.length && !uploads?.length) return null;
  const size = draft ? 88 : 76;
  return <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', minWidth: 0,
    ...(draft ? { overflowX: 'auto', mb: 1 } : { justifyContent: 'flex-end', flexWrap: 'wrap' }) }}>
    {images?.map((image, index) => {
      const src = 'id' in image ? LIBRARIAN_PATH + '/assets/' + image.id : 'data:' + image.mimeType + ';base64,' + image.base64;
      const name = image.name || t.imageAttachment;
      return <Box key={index} sx={{ position: 'relative', flexShrink: 0 }}>
        <ButtonBase title={name} onClick={() => setPreview({ src, name })}
          sx={{ width: size, height: size, borderRadius: 2, border: 1, borderColor: 'divider', overflow: 'hidden', bgcolor: 'action.hover' }}>
          <Box component="img" loading={draft ? 'eager' : 'lazy'} src={src} alt={name}
            sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        </ButtonBase>
        {draft && <IconButton size="small" aria-label={t.remove(name)}
          sx={{ position: 'absolute', right: 3, top: 3, p: 0.25, color: 'white', bgcolor: '#000a', '&:hover': { bgcolor: '#000d' } }}
          onClick={() => draft.images.set(items => items.filter((_, i) => i !== index))}><CloseIcon fontSize="small" /></IconButton>}
      </Box>;
    })}
    {uploads?.map((file, index) => <Paper key={index} variant="outlined" title={file.name}
      sx={{ flexShrink: 0, display: 'flex', gap: 0.75, alignItems: 'center', p: 1, borderRadius: 2, maxWidth: '100%' }}>
      <PictureAsPdfOutlinedIcon color="error" />
      <Typography variant="body2" noWrap sx={{ maxWidth: 144 }}>{file.name}</Typography>
      {draft && <IconButton size="small" aria-label={t.remove(file.name)}
        onClick={() => draft.pdfs.set(items => items.filter((_, i) => i !== index))}><CloseIcon fontSize="small" /></IconButton>}
    </Paper>)}
    {preview && Preview && <Preview {...preview} onClose={() => setPreview(undefined)} />}
  </Box>;
}
