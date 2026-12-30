import { PdfitMarkdown } from '../markdown/PdfitMarkdown.js';
import { Box, Button } from '@mui/material';

export type QuizContent = { choices: string[]; correct: number; explanation?: string; feedback?: string[] };

/** Answering UI shared by the viewer robot and comments. The owner keeps the selection. */
export function QuizChoices({ quiz, selected, onSelect, correctLabel, wrongLabel }: {
  quiz: QuizContent;
  selected: number | undefined;
  onSelect: (index: number) => void;
  correctLabel: string;
  wrongLabel: string;
}) {
  const note = selected === undefined ? undefined : quiz.feedback?.[selected] || quiz.explanation;
  return <Box sx={{ display: 'grid', gap: .5, mt: 1 }}>
    {quiz.choices.map((label, i) => {
      const right = selected !== undefined && i === quiz.correct;
      const wrong = selected === i && !right;
      return <Button key={i} type="button" variant="outlined" onClick={() => onSelect(i)}
        disabled={selected !== undefined} aria-pressed={selected === i}
        aria-label={right ? label + ' · ' + correctLabel : label}
        sx={{ justifyContent: 'flex-start', textAlign: 'start', lineHeight: 1.35, textTransform: 'none',
          fontSize: 13, fontWeight: 500, gap: 1, minHeight: 34, px: 1, borderRadius: '10px', color: 'text.primary',
          borderColor: 'divider', '&.Mui-disabled': {
            color: right ? 'success.main' : wrong ? 'error.main' : 'text.secondary',
            borderColor: right || wrong ? 'currentColor' : 'divider',
          } }}>
        <Box component="span" aria-hidden sx={{ fontWeight: 700 }}>{right ? '✓' : wrong ? '×' : i + 1}</Box>
        <PdfitMarkdown body={label} inline />
      </Button>;
    })}
    {selected !== undefined && <Box role="status" sx={{ mt: .5, fontSize: 13 }}>
      <Box sx={{ fontWeight: 700 }}>{selected === quiz.correct ? correctLabel : wrongLabel}</Box>
      {note && <PdfitMarkdown body={note} />}
    </Box>}
  </Box>;
}
