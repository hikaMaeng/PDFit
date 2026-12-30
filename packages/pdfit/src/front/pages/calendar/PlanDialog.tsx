import { PopupDialog } from '../../components/viewer-popup/Popup.js';
import { useState, useSyncExternalStore } from 'react';
import { Alert, Autocomplete, Box, Button, DialogActions, DialogContent, DialogTitle, Stack, TextField,
  ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { bookKey } from '../../../common/protocol/calendar/index.js';
import { editor } from '../../model/calendar/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { RSC } from './resource.js';

function DeletePlan() {
  const [confirm, setConfirm] = useState(false);
  const { t } = usePdfitI18n();
  useSyncExternalStore(editor.subscribe, editor.getVersion);
  return <>
    <Button color="error" disabled={editor.saving} sx={{ marginInlineEnd: 'auto' }}
      onClick={() => setConfirm(true)}>{t('delete')}</Button>
    <PopupDialog open={confirm} onClose={() => setConfirm(false)} maxWidth="xs">
      <DialogTitle>{t(RSC.CALENDAR_REMOVE_ALERT)}</DialogTitle>
      <DialogActions>
        <Button autoFocus color="inherit" onClick={() => setConfirm(false)}>{t('cancel')}</Button>
        <Button variant="contained" color="error" disabled={editor.saving}
          onClick={() => { setConfirm(false); void editor.submit(true); }}>{t('delete')}</Button>
      </DialogActions>
    </PopupDialog>
  </>;
}

export function PlanDialog({ weekdays }: { weekdays: string[] }) {
  useSyncExternalStore(editor.subscribe, editor.getVersion);
  const { t, language } = usePdfitI18n();
  const { open, book, options, saving, draft, id } = editor;
  if (!open) return null;
  return <PopupDialog open fullWidth maxWidth="xs" onClose={editor.close}>
    <DialogTitle>{t(RSC.CALENDAR_PLAN_BUTTON)}</DialogTitle>
    <DialogContent>
      <Stack spacing={2.5} sx={{ pt: 1 }}>
        {editor.failed && <Alert severity="error">{t(RSC.CALENDAR_ERROR_ALERT)}</Alert>}
        <Autocomplete value={book} options={options} disabled={saving} loading={editor.searching}
          loadingText={t('loading')} noOptionsText={t(RSC.CALENDAR_NONE_MESSAGE)}
          getOptionKey={bookKey} isOptionEqualToValue={(a, b) => bookKey(a) === bookKey(b)}
          getOptionLabel={b => b.filename} filterOptions={list => list}
          onChange={(_, value) => void editor.choose(value)}
          onInputChange={(_, value, reason) => { if (reason === 'input' || reason === 'clear') void editor.search(value); }}
          renderOption={({ key, ...props }, item) => <li {...props} key={key}>
            <Box sx={{ overflowWrap: 'anywhere' }}>{item.filename}
              <Typography variant="caption" display="block" color="text.secondary">{item.folder}</Typography>
            </Box>
          </li>}
          renderInput={params => <TextField {...params} label={t(RSC.CALENDAR_BOOK_LABEL)} />}/>
        <TextField type="date" label={t(RSC.CALENDAR_START_LABEL)} value={editor.start}
          disabled={saving} onChange={e => editor.set({ start: e.target.value })} InputLabelProps={{ shrink: true }}/>
        <Box>
          <Typography variant="body2" color="text.secondary" mb={1}>{t(RSC.CALENDAR_WEEKDAYS_LABEL)}</Typography>
          <ToggleButtonGroup fullWidth size="small" color="primary" value={editor.weekdays}
            disabled={saving} aria-label={t(RSC.CALENDAR_WEEKDAYS_LABEL)}
            onChange={(_, value: number[]) => editor.set({ weekdays: value })}>
            {weekdays.map((day, index) => <ToggleButton key={index} sx={{ px: 0, minWidth: 0 }} value={index}>{day}</ToggleButton>)}
          </ToggleButtonGroup>
        </Box>
        <TextField type="number" value={editor.daily} label={t(RSC.CALENDAR_DAILY_LABEL)}
          inputProps={{ min: 1, max: 1000000, step: 1 }} disabled={saving}
          onChange={e => editor.set({ daily: e.target.value })}/>
        {editor.counting ? <Typography>{t('loading')}</Typography> : draft &&
          <Box sx={{ bgcolor: 'action.hover', p: 1.75, borderRadius: 2 }} role="status">
            <Typography color="text.secondary" variant="body2">{t(RSC.CALENDAR_PAGES_TEXT, { n: editor.total })} · {t(RSC.CALENDAR_DAYS_TEXT, { n: draft.days })}</Typography>
            <Typography fontWeight={600} mt={0.5}>{t(RSC.CALENDAR_FINISH_TEXT)} · {new Date(draft.last).toLocaleDateString(language, { dateStyle: 'long', timeZone: 'UTC' })}</Typography>
          </Box>}
        {id && <Typography variant="caption" color="text.secondary">{t(RSC.CALENDAR_SERIES_MESSAGE)}</Typography>}
      </Stack>
    </DialogContent>
    <DialogActions sx={{ px: 3, pb: 2 }}>
      {id && <DeletePlan />}
      <Button color="inherit" disabled={saving} onClick={editor.close}>{t('cancel')}</Button>
      <Button variant="contained" disabled={saving || !draft} onClick={() => void editor.submit()}>{t('save')}</Button>
    </DialogActions>
  </PopupDialog>;
}
