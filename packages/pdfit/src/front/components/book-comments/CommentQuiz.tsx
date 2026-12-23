import { Box, Button, Typography } from '@mui/material';
import { useState } from 'react';
import type { BookCommentQuiz } from '../../../common/protocol/book-comments/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { QuizChoices } from '../quiz/QuizChoices.js';
import { COMMENT } from './resource.js';

/** The chosen answer lives only while the comment is on screen. */
export function CommentQuiz({ quiz }: { quiz: BookCommentQuiz }) {
  const { t } = usePdfitI18n();
  const [selected, setSelected] = useState<number>();
  return <Box data-testid="comment-quiz" role="group" aria-label={t(COMMENT.QUIZ)}>
    <QuizChoices quiz={quiz} selected={selected} onSelect={setSelected}
      correctLabel={t(COMMENT.QUIZ_CORRECT)} wrongLabel={t(COMMENT.QUIZ_WRONG)} />
    {selected !== undefined && <Typography component="div" variant="inherit" sx={{ textAlign: 'end' }}>
      <Button size="small" onClick={() => setSelected(undefined)}>{t(COMMENT.QUIZ_RETRY)}</Button>
    </Typography>}
  </Box>;
}
