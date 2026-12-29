import { DismissibleAlert } from '../DismissibleAlert.js';
import { Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useState, useSyncExternalStore } from 'react';
import { COMIC_LLM_STAGES, COMIC_PRODUCTION_STAGES, type ComicStoryboard, type ComicTask } from '../../../common/protocol/study-comic/index.js';
import { COMIC_BALLOON_PURPOSES } from '../../../common/protocol/study-comic/balloonEdit.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { ComicPlotFigure } from './ComicPlotFigure.js';
import { ComicTaskPreview } from './ComicTaskPreview.js';
import { ProductionBalloonEditor } from './ProductionBalloonEditor.js';
import type { ProductionReviewDraft, StudyComicModel } from './model.js';
import { comicBalloonPurposeKeys, comicKeys as k, comicStageKeys, comicTaskStatusKeys, studyComicErrorKeys } from './resource.js';

const fieldNames: Record<string, typeof k[keyof typeof k]> = {
  position: k.position, line: k.lineNumber, item: k.visualNumber, panel: k.cutNumber, dialogue: k.dialogue,
  text: k.dialogue, goal: k.goal, misconception: k.misconception, check: k.check,
  action: k.action, page: k.source, kind: k.kind, brief: k.brief, scene: k.scene, title: k.title,
  cast: k.cast, lesson: k.lesson, speaker: k.speaker, figureLabels: k.figureLabels, purpose: k.balloonPurpose,
};
type Path = Array<string | number>;

export function PipelineEditor({ model, disabled }: { model: StudyComicModel; disabled: boolean }) {
  const { t } = usePdfitI18n();
  const [preview, selectPreview] = useState<{ task: ComicTask; stage: string } | null>(null);
  useSyncExternalStore(model.stageChanges.subscribe, model.stageChanges.getVersion, model.stageChanges.getVersion);
  const { pipeline, stageEditor: editing, section } = model;
  if (model.stagesLoading && !pipeline) return <Typography role="status" sx={{ p: 1.5 }}>{t(k.loading)}</Typography>;
  if (!pipeline?.tasks.length || !section) return <Typography sx={{ p: 1.5 }}>{t(k.stagesEmpty)}</Typography>;
  const found = editing && pipeline.tasks.find((task) => task.stage === editing.stage && task.page === editing.page);
  const draft = pipeline.artifacts.storyboard as ComicStoryboard | undefined;
  const productionCut = pipeline.kind === 'production' && editing?.stage === 'image';
  const cutFields = productionCut ? editing?.value as Record<string, unknown> : null;
  const reviewFields = pipeline.kind === 'production' && editing?.stage === 'review' ? editing.value as ProductionReviewDraft : null;
  const balloonFields = reviewFields && 'lines' in reviewFields ? reviewFields : null;
  const tailFields = reviewFields && 'sides' in reviewFields ? reviewFields : null;
  const tailDialogue = tailFields && draft?.panels[tailFields.panel - 1]?.dialogue;
  const plannedPages = (pipeline.artifacts.layout as { pages?: Array<{ panelNumbers?: number[]; layout?: { id?: string } }> } | undefined)?.pages;
  const canMoveToMargins = tailFields && plannedPages?.some(page =>
    page.layout?.id !== 'wide-dialogue-bands' && page.panelNumbers?.includes(tailFields.panel));

  function fields(value: unknown, path: Path, key: string): React.ReactNode {
    if (key === 'plot' && typeof path[1] === 'number' && draft?.panels[path[1]]) {
      return <ComicPlotFigure key={path.join('.')} value={value} page={draft.panels[path[1]]!.page}/>;
    }
    if (Array.isArray(value) && key !== 'cast') {
      const first = section!.first;
      const fixedDialogue = productionCut && path.length === 1 && key === 'dialogue';
      const sample = key === 'visuals' ? { item: 0, brief: '' } :
        key === 'directions' ? { panel: editing?.page ?? 0, text: '' } :
        key === 'figureLabels' ? '' : key === 'dialogue' ? (productionCut ? { line: 0, text: '' } : { speaker: 'narrator', text: '' }) : key === 'scenes'
        ? { action: '', page: first, dialogue: [{ speaker: 'narrator', text: '' }] } : key === 'panels'
        ? { scene: '', lesson: '', page: first, cast: [], figureLabels: [], dialogue: [{ speaker: 'narrator', text: '' }] }
        : editing?.stage === 'summary' ? { text: '', page: first }
        : editing?.stage === 'objectives' ? { goal: '', misconception: '', check: '', page: first }
        : { kind: 'diagram', scene: 1, page: first, brief: '' };
      return <Stack key={path.join('.')} spacing={1.25}>
        {value.map((entry, index) => <Box key={index} component="fieldset" sx={{ display: 'grid', gap: 1.25,
          px: 1, pb: 1, minWidth: 0, border: 1, borderColor: 'divider', borderRadius: 1 }}>
          <Typography component="legend" variant="caption">{t(key === 'panels' ? k.panel : k.listEntry, { number: index + 1 })}</Typography>
          {fields(entry, [...path, index], key)}
          {!fixedDialogue && !disabled && <Button size="small" sx={{ justifySelf: 'start' }}
            onClick={() => model.updateStageValue(path, value.filter((_, item) => item !== index))}>{t(k.removeEntry)}</Button>}
        </Box>)}
        {!fixedDialogue && <Button size="small" sx={{ alignSelf: 'start' }} disabled={disabled}
          onClick={() => model.updateStageValue(path, [...value, sample])}>{t(k.addEntry)}</Button>}
      </Stack>;
    }
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      return Object.entries(value).filter(([property]) => property !== 'background' && property !== 'characters')
        .map(([property, item]) => fields(item, [...path, property], property));
    }
    const label = t(key === 'scene' && typeof value === 'number' ? k.sceneNumber :
      key === 'text' && editing?.stage === 'summary' ? k.summary :
      key === 'text' && path[0] === 'directions' ? k.scene : (fieldNames[key] ?? k.scene));
    const choices = key === 'kind' ? [{ value: 'diagram', name: t(k.diagram) }, { value: 'reference', name: t(k.reference) }]
      : key === 'purpose' && path.includes('dialogue') ? COMIC_BALLOON_PURPOSES.map(value => ({ value, name: t(comicBalloonPurposeKeys[value]) }))
      : key === 'speaker' && draft ? [{ value: 'narrator', name: t(k.narrator) },
        ...draft.characters.map(({ id, name }) => ({ value: id, name }))] : null;
    return <TextField key={path.join('.')} label={label} size="small" fullWidth disabled={disabled}
      select={Boolean(choices)} multiline={!choices && typeof value === 'string' && key !== 'speaker'}
      maxRows={6} type={typeof value === 'number' ? 'number' : 'text'}
      value={Array.isArray(value) ? value.join(', ') : value}
      onChange={(event) => {
        const next = event.target.value;
        model.updateStageValue(path, typeof value === 'number' ? Number(next) :
          Array.isArray(value) ? next.split(',').map((id) => id.trim()) : next);
      }}>
      {choices?.map(({ value: option, name }) => <MenuItem key={option} value={option}>{name}</MenuItem>)}
    </TextField>;
  }

  if (editing && found && editing.stage !== 'lettering') {
    const label = editing.stage === 'image' ? t(pipeline.kind === 'production' ? k.panelImage : k.imagePage, { page: editing.page }) : t(comicStageKeys[editing.stage]);
    return <Stack spacing={1.5} component="section" aria-label={t(k.editStage, { stage: label })} sx={{ p: 1.5 }}>
      <Typography component="h3" variant="subtitle2">{label}</Typography>
      {reviewFields ? <>
        <TextField label={t(k.cutNumber)} type="number" size="small" value={reviewFields.panel || ''} disabled={disabled}
          inputProps={{ min: 1, max: draft?.panels.length }}
          onChange={event => model.setReviewPanel(Number(event.target.value))}/>
        {balloonFields && draft && <ProductionBalloonEditor model={model} story={draft} panel={balloonFields.panel}
          lines={balloonFields.lines} disabled={disabled} />}
        {tailFields && tailDialogue?.map(({ speaker, text }, index) => speaker === 'narrator' ? null :
          <Stack key={index} spacing={0.75}>
            <Typography variant="body2">{draft?.characters.find(actor => actor.id === speaker)?.name ?? speaker} · {text}</Typography>
            <TextField select label={t(k.tailDirection, { number: index + 1 })} size="small" disabled={disabled}
              value={tailFields.sides[index] ?? ''} onChange={event => model.updateStageValue(['sides', index], event.target.value)}>
              <MenuItem value="">{t(k.tailKeep)}</MenuItem>
              <MenuItem value="left">{t(k.tailLeft)}</MenuItem>
              <MenuItem value="right">{t(k.tailRight)}</MenuItem>
            </TextField>
          </Stack>)}
      </> : cutFields ? <>
          {fields(cutFields.scene, ['scene'], 'scene')}
          {fields(cutFields.lesson, ['lesson'], 'lesson')}
          {fields(cutFields.dialogue, ['dialogue'], 'dialogue')}
          <Box component="details">
            <Box component="summary">{t(k.scenario)}</Box>
            {fields(cutFields.scenario, ['scenario'], 'scenario')}
          </Box>
          <Box component="details">
            <Box component="summary">{t(k.visuals)}</Box>
            {fields(cutFields.visuals, ['visuals'], 'visuals')}
          </Box>
          <Box component="details">
            <Box component="summary">{t(k.layout)}</Box>
            {fields(cutFields.directions, ['directions'], 'directions')}
          </Box>
      </> : fields(editing.value, [], editing.stage === 'image' ? 'scene' : '')}
      <Stack direction="row" gap={1} justifyContent="end">
        <Button onClick={model.closeStageEditor}>{t('cancel')}</Button>
        {tailFields && canMoveToMargins && <Button disabled={disabled} onClick={() => void model.rework(found, false, tailFields.panel)}>
          {t(k.moveToMargins)}
        </Button>}
        <Button variant="contained" disabled={disabled || (tailFields !== null && !tailFields.sides.some(Boolean)) ||
          (balloonFields !== null && !model.balloonEdit(balloonFields))}
          onClick={() => void model.rework(found, true)}>{t(k.applyStage)}</Button>
      </Stack>
    </Stack>;
  }

  const stageOrder: readonly string[] = pipeline.kind === 'production'
    ? COMIC_PRODUCTION_STAGES.map(stage => stage === 'art' ? 'image' : stage) : [...COMIC_LLM_STAGES, 'image', 'lettering'];
  const rank = (stage: typeof pipeline.tasks[number]['stage']) => stageOrder.indexOf(stage);
  const tasks = [...pipeline.tasks].sort((a, b) => rank(a.stage) - rank(b.stage) || a.page - b.page);
  return <><Stack component="ul" aria-label={t(k.stages)} sx={{ p: 0, m: 0, listStyle: 'none' }}>
    {tasks.map((task) => {
      const label = task.stage === 'image' ? t(pipeline.kind === 'production' ? k.panelImage : k.imagePage, { page: task.page })
        : task.stage === 'lettering' ? t(k.letteringPage, { page: task.page }) : t(comicStageKeys[task.stage]);
      const editable = pipeline.kind === 'production' && task.stage === 'review' ? Boolean(draft) :
        (pipeline.kind !== 'production' || task.stage === 'scenario' || task.stage === 'image') &&
        (task.stage === 'lettering' || (task.stage === 'image' ? Boolean(draft?.panels[task.page - 1]) : Boolean(pipeline.artifacts[task.stage])));
      const canRedo = task.stage !== 'storyboard' || Boolean(pipeline.artifacts.visuals) || task.canRetry;
      return <Stack key={task.id} component="li" direction="row" flexWrap="wrap" alignItems="center"
        sx={{ py: 0.5, px: 1.5, gap: 0.5, borderBottom: 1, borderColor: 'divider' }}>
        <Box sx={{ flexGrow: 1 }}>
          <Typography variant="body2">{label}</Typography>
          <Typography variant="caption" color="text.secondary">{t(comicTaskStatusKeys[task.status])}</Typography>
          {task.artObservation && <Typography variant="body2" dir="auto">
            {task.reviewPanel ? t(k.panel, { number: task.reviewPanel }) + ' · ' : ''}{task.artObservation}
          </Typography>}
          {task.error && !task.reviewPanel && <DismissibleAlert severity="error">{t(studyComicErrorKeys[task.error])}</DismissibleAlert>}
        </Box>
        {pipeline.kind === 'production' && task.status === 'done' &&
          <Button size="small" onClick={() => selectPreview({ task, stage: label })}>{t(k.previewTask, { stage: label })}</Button>}
        {editable && <Button size="small" disabled={model.editorLoading || (disabled && task.stage !== 'lettering' && task.stage !== 'storyboard')}
          onClick={() => task.stage === 'storyboard' ? void model.edit() : model.editStage(task.stage, task.page)}>
          {t(k.editStage, { stage: label })}</Button>}
        {canRedo && <Button size="small" disabled={disabled}
          onClick={() => void model.rework(task)}>{t(k.reworkStage, { stage: label })}</Button>}
      </Stack>;
    })}
  </Stack>{preview && <ComicTaskPreview key={preview.task.id} {...preview} onClose={() => selectPreview(null)} />}</>;
}
