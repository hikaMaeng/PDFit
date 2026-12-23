import { Box, Button, IconButton, Radio, Stack, TextField } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import CloseIcon from '@mui/icons-material/Close';
import {
  BOOK_COMMENT_QUIZ_CHOICE_LIMIT, BOOK_COMMENT_QUIZ_MAX_CHOICES, BOOK_COMMENT_QUIZ_MIN_CHOICES, BOOK_COMMENT_QUIZ_NOTE_LIMIT,
} from '../../../common/protocol/book-comments/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import type { bookCommentsModel } from './model.js';
import { COMMENT } from './resource.js';

const showError = (element: HTMLElement | null) => element?.scrollIntoView({ block: 'nearest' });

/** Rendered inside the comment form; the parent re-renders it on model changes. */
export function CommentQuizEditor({ model }: { model: typeof bookCommentsModel }) {
  const { t } = usePdfitI18n();
  const { draftQuiz: quiz, quizError, saving } = model;
  return <Box sx={{ mt: 1 }}>
    <Button type="button" disabled={saving} aria-expanded={!!quiz} onClick={() => model.toggleQuiz()}
      startIcon={quiz ? <CloseIcon /> : <AddIcon />}>{t(quiz ? COMMENT.QUIZ_REMOVE : COMMENT.QUIZ_ADD)}</Button>
    {quiz && <Box data-testid="comment-quiz-editor" role="group" aria-label={t(COMMENT.QUIZ)}>
      {quiz.choices.map((choice, index) => {
        const number = index + 1;
        return <Stack key={choice.key} direction="row" alignItems="flex-start" spacing={.5} sx={{ mt: 1 }}>
          <Radio checked={quiz.correct === index} disabled={saving} onChange={() => model.setCorrectChoice(index)}
            inputProps={{ 'aria-label': t(COMMENT.QUIZ_CORRECT_CHOICE, { number }) }} />
          <Stack spacing={.5} sx={{ flex: 1, minWidth: 0 }}>
            <TextField fullWidth size="small" dir="auto" label={t(COMMENT.QUIZ_CHOICE, { number })} value={choice.text}
              onChange={(event) => model.setChoice(index, 'text', event.target.value)}
              inputProps={{ maxLength: BOOK_COMMENT_QUIZ_CHOICE_LIMIT, readOnly: saving }} />
            <TextField fullWidth size="small" dir="auto" variant="standard" label={t(COMMENT.QUIZ_NOTE, { number })} value={choice.note}
              onChange={(event) => model.setChoice(index, 'note', event.target.value)}
              inputProps={{ maxLength: BOOK_COMMENT_QUIZ_NOTE_LIMIT, readOnly: saving }} />
          </Stack>
          <IconButton size="small" disabled={saving || quiz.choices.length <= BOOK_COMMENT_QUIZ_MIN_CHOICES}
            aria-label={t(COMMENT.QUIZ_REMOVE_CHOICE, { number })} onClick={() => model.removeChoice(index)}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Stack>;
      })}
      <Button type="button" size="small" startIcon={<AddIcon />} sx={{ mt: 1 }}
        disabled={saving || quiz.choices.length >= BOOK_COMMENT_QUIZ_MAX_CHOICES}
        onClick={() => model.addChoice()}>{t(COMMENT.QUIZ_ADD_CHOICE)}</Button>
      <TextField fullWidth multiline dir="auto" label={t(COMMENT.QUIZ_EXPLANATION)} value={quiz.explanation} sx={{ mt: 1 }}
        onChange={(event) => model.setExplanation(event.target.value)}
        inputProps={{ maxLength: BOOK_COMMENT_QUIZ_NOTE_LIMIT, readOnly: saving }} />
      {/* The form is taller than the popup, so bring a refused save into view. */}
      {quizError && <Box ref={showError}>
        <DismissibleAlert severity="warning" onDismiss={model.dismissQuizError}>{t(COMMENT.QUIZ_ERROR)}</DismissibleAlert>
      </Box>}
    </Box>}
  </Box>;
}
