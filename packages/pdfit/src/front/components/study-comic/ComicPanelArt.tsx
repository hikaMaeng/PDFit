import { Box, Typography } from '@mui/material';
import { comicFigureLabels, comicSceneWithoutLiteralText, type ComicCharacter, type ComicPanel } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { comicKeys as k } from './resource.js';

export function ComicPanelArt({ panel, cast, src, eager }: {
  panel: ComicPanel; cast: ComicCharacter[]; src: string; eager: boolean;
}) {
  const { t } = usePdfitI18n();
  const labels = comicFigureLabels(panel);
  return <Box component="figure" sx={{ m: 0, containerType: 'inline-size' }}>
    <Box sx={{ overflow: 'hidden', isolation: 'isolate', bgcolor: '#e6e3dc' }}>
      <Box component="ol" aria-label={t(k.dialogue)} sx={{
        position: 'relative', zIndex: 1, listStyle: 'none', m: 0,
        p: 'clamp(10px, 3cqi, 20px)', pb: 'clamp(14px, 3.5cqi, 24px)',
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 14rem), 1fr))',
        alignItems: 'start', gap: 'clamp(12px, 2.5cqi, 20px)',
        background: 'linear-gradient(#e6e3dc 65%, transparent)',
      }}>
        {panel.dialogue.map(({ speaker, text }, index) => {
          const character = cast.find(({ id }) => id === speaker);
          return <Box component="li" key={index} data-comic-speech-balloon sx={{
            position: 'relative', minWidth: 0, px: 1.6, py: 0.85,
            border: '1.5px solid #25282e', borderRadius: character ? '20px' : '5px',
            bgcolor: '#fffefa', color: '#17191d', boxShadow: '0 2px 3px #0002',
            ...(character && { '&::after': {
              content: '""', position: 'absolute', bottom: -6, insetInlineStart: '20%', width: 10, height: 10,
              backgroundColor: 'inherit', borderRight: '1.5px solid #25282e', borderBottom: '1.5px solid #25282e',
              transform: 'rotate(45deg)',
            } }),
          }}>
            <Typography component="b" dir="auto" sx={{ display: 'block', fontSize: '0.72rem', lineHeight: 1.35, color: '#485160' }}>
              {character?.name ?? t(k.narrator)}
            </Typography>
            <Typography component="p" dir="auto" sx={{
              m: 0, fontSize: 'clamp(0.875rem, 2.7cqi, 1.075rem)', lineHeight: 1.45, whiteSpace: 'pre-line', overflowWrap: 'anywhere',
            }}>{text}</Typography>
          </Box>;
        })}
      </Box>
      <Box component="img" src={src} alt={comicSceneWithoutLiteralText(panel.scene)} loading={eager ? 'eager' : 'lazy'}
        width="1024" height="1024" sx={{ display: 'block', width: '100%', height: 'auto', aspectRatio: '1',
          objectFit: 'contain', mt: '-28px' }} />
    </Box>
    {labels.length > 0 && <Box component="figcaption" sx={{ px: 2, pt: 1.25 }}>
      <Typography component="span" variant="caption" fontWeight={700}>{t(k.figureLabels)}</Typography>
      <Box component="ul" sx={{ my: 0, ps: 2, color: 'text.secondary', overflowWrap: 'anywhere' }}>
        {labels.map((text, index) => <Typography key={index} component="li" variant="body2" dir="auto">{text}</Typography>)}
      </Box>
    </Box>}
  </Box>;
}
