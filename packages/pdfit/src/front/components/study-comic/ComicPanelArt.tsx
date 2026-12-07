import { useLayoutEffect, useRef } from 'react';
import { Box, Typography } from '@mui/material';
import { comicFigureLabels, comicSceneWithoutLiteralText, type ComicBalloon, type ComicCharacter, type ComicPanel } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { comicKeys as k } from './resource.js';
import { ComicPlotFigure } from './ComicPlotFigure.js';

function BalloonText({ rect, speaker, text, showName, composed }: { rect: ComicBalloon; speaker: string; text: string; showName: boolean; composed: boolean }) {
  const frame = useRef<HTMLLIElement>(null);
  const words = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const box = frame.current;
    const line = words.current;
    if (!box || !line) return;
    const fit = () => {
      const height = box.clientHeight;
      if (!height) return;
      const min = composed ? 13 : 10;
      const preferred = Math.min(20, Math.max(min, Math.round((box.parentElement?.clientWidth ?? box.clientWidth) * 0.037)));
      for (let size = preferred; size >= min; size--) {
        line.style.fontSize = `${size}px`;
        if (line.scrollHeight <= height) break;
      }
    };
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    fit();
    return () => observer.disconnect();
  }, [text, speaker, showName, composed]);
  return <Box ref={frame} component="li" data-comic-speech-balloon aria-label={speaker}
    sx={{ position: 'absolute', left: `${100 * rect.x}%`, top: `${100 * rect.y}%`,
      width: `${100 * rect.width}%`, height: `${100 * rect.height}%`, display: 'grid', alignItems: 'center',
      color: '#17191d', textAlign: 'center' }}>
    <Box ref={words} component="p" dir="auto" sx={{ m: 0, fontSize: 10, lineHeight: 1.22, maxHeight: '100%',
      overflow: 'auto', overflowWrap: 'anywhere', wordBreak: 'keep-all', whiteSpace: 'pre-line', scrollbarWidth: 'thin' }}>
      {showName && <Box component="b" sx={{ display: 'block', fontSize: '0.82em', lineHeight: 1.15,
        '@container (max-width: 360px)': { display: 'inline', marginInlineEnd: '0.5em' } }}>{speaker}</Box>}
      {text}</Box>
  </Box>;
}

export function ComicPanelArt({ panel, cast, src, eager }: {
  panel: ComicPanel; cast: ComicCharacter[]; src: string; eager: boolean;
}) {
  const { t } = usePdfitI18n();
  const labels = comicFigureLabels(panel);
  const balloons = panel.balloons?.length === panel.dialogue.length ? panel.balloons : undefined;
  const name = (speaker: string) => cast.find(({ id }) => id === speaker)?.name ?? t(k.narrator);
  return <Box component="figure" sx={{ m: 0 }}>
    <Box sx={{ position: 'relative', containerType: 'inline-size' }}>
      <Box component="img" src={src} alt={comicSceneWithoutLiteralText(panel.scene)} loading={eager ? 'eager' : 'lazy'}
        width="1024" height="1024" sx={{ display: 'block', width: '100%', height: 'auto' }} />
      {balloons && <Box component="ol" aria-label={t(k.dialogue)}
        sx={{ position: 'absolute', inset: 0, p: 0, m: 0, listStyle: 'none', pointerEvents: 'none', '& p': { pointerEvents: 'auto' } }}>
        {panel.dialogue.map(({ speaker, text }, index) =>
          <BalloonText key={index} rect={balloons[index]!} speaker={name(speaker)} text={text}
            composed={Boolean(panel.composedLettering)} showName={Boolean(panel.composedLettering && speaker !== 'narrator')} />)}
      </Box>}
    </Box>
    {!balloons && <Box component="ol" aria-label={t(k.dialogue)} sx={{ listStyle: 'none', m: 0, px: 2, pt: 1.25 }}>
      {panel.dialogue.map(({ speaker, text }, index) => <Typography component="li" key={index} variant="body2">
        <Box component="b" sx={{ marginInlineEnd: 1 }}>{name(speaker)}</Box>{text}
      </Typography>)}
    </Box>}
    {panel.plot !== undefined && <ComicPlotFigure value={panel.plot} page={panel.page}/>}
    {labels.length > 0 && <Box component="figcaption" sx={{ px: 2, pt: 1.25 }}>
      <Typography component="span" variant="caption" fontWeight={700}>{t(k.figureLabels)}</Typography>
      <Box component="ul" sx={{ my: 0, ps: 2, color: 'text.secondary', overflowWrap: 'anywhere' }}>
        {labels.map((text, index) => <Typography key={index} component="li" variant="body2" dir="auto">{text}</Typography>)}
      </Box>
    </Box>}
  </Box>;
}
