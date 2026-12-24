import { Box, Button, Typography } from '@mui/material';
import { useSyncExternalStore } from 'react';
import type { BookCommentQuiz } from '../../../common/protocol/book-comments/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { QuizChoices } from '../quiz/QuizChoices.js';
import { COMMENT } from './resource.js';

type Answers = { subscribe: (listener: () => void) => () => void; quizAnswers: ReadonlyMap<string, number>;
  answerQuiz: (key: string, choice: number | undefined) => void };

/** The chosen answer belongs to the comment model, so the reader and the bot press the same choice. */
export function CommentQuiz({ quiz, model, answerKey }: { quiz: BookCommentQuiz; model: Answers; answerKey: string }) {
  const { t } = usePdfitI18n();
  const answer = () => model.quizAnswers.get(answerKey);
  const selected = useSyncExternalStore(model.subscribe, answer, answer);
  const setSelected = (choice: number | undefined) => model.answerQuiz(answerKey, choice);
  return <Box data-testid="comment-quiz" role="group" aria-label={t(COMMENT.QUIZ)}>
    <QuizChoices quiz={quiz} selected={selected} onSelect={setSelected}
      correctLabel={t(COMMENT.QUIZ_CORRECT)} wrongLabel={t(COMMENT.QUIZ_WRONG)} />
    {selected !== undefined && <Typography component="div" variant="inherit" sx={{ textAlign: 'end' }}>
      <Button size="small" onClick={() => setSelected(undefined)}>{t(COMMENT.QUIZ_RETRY)}</Button>
    </Typography>}
  </Box>;
}
