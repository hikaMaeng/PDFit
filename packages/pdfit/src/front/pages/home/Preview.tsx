import { useState } from 'react';
import { Box, Button, Stack } from '@mui/material';
import OpenInNewOutlined from '@mui/icons-material/OpenInNewOutlined';
import PlayArrowOutlined from '@mui/icons-material/PlayArrowOutlined';
import StopOutlined from '@mui/icons-material/StopOutlined';
import { usePdfitI18n } from '../../i18n/usePdfitI18n';
import { RSC } from './resource';

export const homeMedia = {
  library: { still: new URL('./media/library.webp', import.meta.url).href, description: RSC.libraryMedia },
  reading: {
    still: new URL('./media/reading.webp', import.meta.url).href,
    motion: new URL('./media/reading.gif', import.meta.url).href,
    description: RSC.readingMedia,
  },
  notes: { still: new URL('./media/notes.webp', import.meta.url).href, description: RSC.notesMedia },
  ocr: { still: new URL('./media/ocr.webp', import.meta.url).href, description: RSC.ocrMedia },
  ai: { still: new URL('./media/ai.webp', import.meta.url).href, description: RSC.aiMedia },
  drive: {
    still: new URL('./media/drive.webp', import.meta.url).href,
    motion: new URL('./media/drive.gif', import.meta.url).href,
    description: RSC.driveMedia,
  },
} as const;

export function HomePreview({ section }: { section: keyof typeof homeMedia }) {
  const { t } = usePdfitI18n();
  const [playing, setPlaying] = useState(false);
  const media = homeMedia[section];
  const motion = 'motion' in media ? media.motion : undefined;
  const src = playing && motion ? motion : media.still;
  return <Stack component="figure" spacing={0.75} sx={{ m: 0, minWidth: 0 }}>
    <Box component="img" src={src} alt={t(media.description)} loading="lazy" decoding="async" width={1280} height={720}
      sx={{ display: 'block', width: '100%', height: 'auto', aspectRatio: '16 / 9', border: '1px solid', borderColor: 'divider', borderRadius: 2, bgcolor: 'background.default' }} />
    <Stack component="figcaption" direction="row" justifyContent="space-between" gap={0.5} flexWrap="wrap">
      <Button component="a" href={media.still} target="_blank" rel="noreferrer" size="small"
        endIcon={<OpenInNewOutlined />}>{t(RSC.mediaOpen)}</Button>
      {motion && <Button size="small" onClick={() => setPlaying(value => !value)}
        startIcon={playing ? <StopOutlined /> : <PlayArrowOutlined />}>
        {t(playing ? RSC.mediaStop : RSC.mediaPlay)}
      </Button>}
    </Stack>
  </Stack>;
}
