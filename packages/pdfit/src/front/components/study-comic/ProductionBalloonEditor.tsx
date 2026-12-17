import { DismissibleAlert } from '../DismissibleAlert.js';
import { Box, Checkbox, FormControlLabel, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useLayoutEffect, useRef, useState } from 'react';
import { COMIC_BALLOON_PURPOSES, canUseComicBalloonPurpose, comicBalloonShape, readComicBalloonPanel,
  type ComicBalloonEditLine, type ComicBalloonPanel } from '../../../common/protocol/study-comic/balloonEdit.js';
import { STUDY_COMIC_PATH, type ComicStoryboard } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { StudyComicModel } from './model.js';
import { fitPreviewBalloonText } from './previewBalloonTextFit.js';
import { comicBalloonPurposeKeys, comicKeys as k } from './resource.js';

const burst = 'polygon(0% 36%, 9% 29%, 6% 12%, 22% 16%, 29% 0%, 40% 11%, 50% 0%, 61% 10%, 72% 1%, 77% 16%, 94% 11%, 91% 29%, 100% 36%, 93% 51%, 100% 65%, 89% 72%, 94% 89%, 77% 85%, 72% 100%, 61% 89%, 50% 100%, 40% 89%, 29% 100%, 22% 85%, 6% 89%, 10% 72%, 0% 65%, 7% 51%)';
const percentage = (coordinate: number) => `${coordinate / 10}%`;

// A centered rectangular text area stays inside the curved or clipped balloon body.
const textInsets = { caption: ['7%', '5%'], oval: ['16%', '16%'], cloud: ['20%', '18%'], burst: ['20%', '20%'] } as const;

function BalloonPreviewText({ shape, text, preferredSize }: { shape: ReturnType<typeof comicBalloonShape>;
  text: string; preferredSize: string }) {
  const areaRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = areaRef.current;
    const words = textRef.current;
    if (!area || !words) return;
    const fit = () => fitPreviewBalloonText(area, words);
    const observer = new ResizeObserver(fit);
    const fonts = area.ownerDocument.fonts;
    let active = true;
    observer.observe(area);
    fonts?.addEventListener('loadingdone', fit);
    fonts?.addEventListener('loadingerror', fit);
    void fonts?.ready.then(() => { if (active) fit(); });
    fit();
    return () => {
      active = false;
      observer.disconnect();
      fonts?.removeEventListener('loadingdone', fit);
      fonts?.removeEventListener('loadingerror', fit);
    };
  }, [shape, text, preferredSize]);

  const [vertical, horizontal] = textInsets[shape];
  return <Box ref={areaRef} sx={{ position: 'absolute', inset: `${vertical} ${horizontal}` }}>
    <Box ref={textRef} dir="auto" sx={{ position: 'absolute', top: '50%', left: 0, width: '100%',
      transform: 'translateY(-50%) scale(var(--comic-preview-text-scale, 1))',
      overflowWrap: 'anywhere', whiteSpace: 'pre-line', textAlign: 'center', lineHeight: 1.12, fontSize: preferredSize }}>
      {text}
    </Box>
  </Box>;
}

function BalloonOverlay({ plan, lines, dialogue, src, panel }: { plan: ComicBalloonPanel; lines: ComicBalloonEditLine[];
  dialogue: ComicStoryboard['panels'][number]['dialogue']; src: string; panel: number }) {
  const { t } = usePdfitI18n();
  const [failed, setFailed] = useState(false);
  if (failed) return <DismissibleAlert severity="warning">{t(k.resultUnavailable)}</DismissibleAlert>;
  return <Box component="figure" sx={{ m: 0 }}>
    <Box sx={{ position: 'relative', isolation: 'isolate', overflow: 'hidden', width: '100%',
      maxWidth: 520, mx: 'auto', containerType: 'inline-size', aspectRatio: `${plan.width} / ${plan.height}` }}>
      <Box component="img" src={src} onError={() => setFailed(true)} alt={t(k.panelImage, { page: panel })}
        sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
      {plan.slots.map(({ box: [x, y, width, height], tail }, index) => {
        const slot = index + 1;
        const line = lines.find(item => item.slot === slot);
        const shape = line && comicBalloonShape(line.purpose);
        const centerX = x + width / 2;
        const centerY = y + height / 2;
        return <Box key={slot} aria-hidden="true" sx={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          {line && tail && shape !== 'caption' && (shape === 'cloud' ? [0.65, 1].map((step, i) =>
            <Box key={step} sx={{ position: 'absolute', bgcolor: '#fff', border: '1px solid #171717', borderRadius: '50%',
              width: i === 0 ? 7 : 4, height: i === 0 ? 7 : 4, transform: 'translate(-50%,-50%)',
              left: percentage(centerX + (tail[0] - centerX) * step), top: percentage(centerY + (tail[1] - centerY) * step) }} />
          ) : <Box sx={{ position: 'absolute', inset: 0, bgcolor: '#fff', clipPath:
            `polygon(${percentage(centerX - 25)} ${percentage(centerY - 25)}, ${percentage(centerX + 25)} ${percentage(centerY + 25)}, ${percentage(tail[0])} ${percentage(tail[1])})` }} />)}
          <Box sx={{ position: 'absolute', left: percentage(x), top: percentage(y), width: percentage(width), height: percentage(height),
            boxSizing: 'border-box', display: 'grid', placeItems: 'center',
            border: line ? '1px solid #171717' : '1px dashed #fff',
            bgcolor: line ? '#fff' : 'rgba(0,0,0,0.25)', color: line ? '#171717' : '#fff',
            borderRadius: shape === 'cloud' ? '45% 55% 42% 58% / 56% 41% 59% 44%' : shape === 'oval' ? '50%' : 0,
            clipPath: shape === 'burst' ? burst : undefined, boxShadow: line ? undefined : '0 0 0 1px #303030' }}>
            {line && shape && <BalloonPreviewText shape={shape} text={dialogue[line.line - 1]?.text ?? ''}
              preferredSize={`${100 * (line.forceFit ? 14 : 20) / plan.width}cqw`} />}
          </Box>
          <Box sx={{ position: 'absolute', left: percentage(x), top: percentage(y), borderRadius: 8, px: 0.5,
            color: '#fff', bgcolor: line?.forceFit ? '#9c4900' : '#282828', fontSize: 10, lineHeight: 1.35 }}>{slot}</Box>
        </Box>;
      })}
    </Box>
    <Typography component="figcaption" variant="caption" color="text.secondary">{t(k.balloonPreview)}</Typography>
  </Box>;
}

export function ProductionBalloonEditor({ model, story, panel, lines, disabled }: { model: StudyComicModel;
  story: ComicStoryboard; panel: number; lines: ComicBalloonEditLine[]; disabled: boolean }) {
  const { t } = usePdfitI18n();
  const dialogue = story.panels[panel - 1]?.dialogue;
  const plan = dialogue && readComicBalloonPanel(model.pipeline?.artifacts.layout, panel, dialogue, model.pipeline?.balloonDraft);
  const art = model.pipeline?.tasks.find(task => task.stage === 'image' && task.page === panel && task.status === 'done');
  if (!dialogue?.length) return <Typography variant="body2">{t(k.balloonNoDialogue)}</Typography>;
  if (!plan || !art) return <DismissibleAlert severity="info">{t(k.resultUnavailable)}</DismissibleAlert>;
  const src = `${STUDY_COMIC_PATH}/tasks/${art.id}/art`;
  return <Stack spacing={1.5}>
    <BalloonOverlay key={src} plan={plan} lines={lines} dialogue={dialogue} src={src} panel={panel} />
    {lines.map(({ line, speaker, slot, purpose, forceFit }, i) => {
      const minimum = lines[i - 1]?.slot ?? 0;
      const maximum = lines[i + 1]?.slot ?? plan.slots.length + 1;
      const [, , width, height] = plan.slots[slot - 1]!.box;
      return <Box key={line} component="fieldset" sx={{ m: 0, minWidth: 0, border: 1, borderColor: 'divider', borderRadius: 1 }}>
        <Typography component="legend" variant="caption">{t(k.listEntry, { number: line })}</Typography>
        <Stack spacing={1}>
          <Typography variant="body2" dir="auto">
            <b>{speaker === 'narrator' ? t(k.narrator) : story.characters.find(actor => actor.id === speaker)?.name ?? speaker}</b>
            {' · '}{dialogue[line - 1]?.text}
          </Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <TextField select fullWidth size="small" label={t(k.balloonSlot)} value={slot} disabled={disabled}
              onChange={event => model.updateStageValue(['lines', i, 'slot'], Number(event.target.value))}>
              {plan.slots.map((_, index) => <MenuItem key={index} value={index + 1} disabled={index + 1 <= minimum || index + 1 >= maximum}>
                {t(k.balloonSlotOption, { number: index + 1 })}
              </MenuItem>)}
            </TextField>
            <TextField select fullWidth size="small" label={t(k.balloonPurpose)} value={purpose} disabled={disabled}
              onChange={event => model.updateStageValue(['lines', i, 'purpose'], event.target.value)}>
              {COMIC_BALLOON_PURPOSES.filter(option => canUseComicBalloonPurpose(speaker, option)).map(option =>
                <MenuItem key={option} value={option}>{t(comicBalloonPurposeKeys[option])}</MenuItem>)}
            </TextField>
          </Stack>
          <Typography variant="caption" color="text.secondary">{t(k.balloonSpace, {
            width: Math.round(width * plan.width / 1000), height: Math.round(height * plan.height / 1000),
          })}</Typography>
          <FormControlLabel label={t(k.balloonForceFit)} control={<Checkbox checked={forceFit} size="small" disabled={disabled}
            onChange={event => model.updateStageValue(['lines', i, 'forceFit'], event.target.checked)} />} />
          {forceFit && <DismissibleAlert severity="warning" sx={{ py: 0 }}>{t(k.balloonForceFitWarning)}</DismissibleAlert>}
        </Stack>
      </Box>;
    })}
  </Stack>;
}
