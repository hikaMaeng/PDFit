import type { MarkdownView } from './Transcript.js';
import { useState } from 'react';
import { Alert, Box, Button, Paper, Stack, Typography } from '@mui/material';
import { LIBRARIAN_PATH, isRecord, type LibrarianArtifact } from '../common/protocol/librarian/index.js';
import { librarianText } from './messages.js';

type Question = { question: string; choices: string[]; correctIndex: number; explanation: string };

function Quiz({ data, Markdown }: { Markdown: MarkdownView; data: Record<string, unknown> }) {
  const questions = Array.isArray(data.questions) ? data.questions.filter((value): value is Question =>
    isRecord(value) && typeof value.question === 'string' && Array.isArray(value.choices) && value.choices.every(choice => typeof choice === 'string') &&
    typeof value.correctIndex === 'number' && value.correctIndex >= 0 && value.correctIndex < value.choices.length && typeof value.explanation === 'string') : [];
  const [selected, setSelected] = useState<Record<number, number>>({});
  const t = librarianText();
  return <Stack spacing={2}>{questions.map((question, index) => <Box key={index}>
    <Typography component="div" fontWeight={600} sx={{ mb: 1 }}><Markdown body={String(index + 1) + '\\. ' + question.question} /></Typography>
    <Stack spacing={0.75}>{question.choices.map((choice, choiceIndex) => <Button key={choiceIndex} size="small"
      variant={selected[index] === choiceIndex ? 'contained' : 'outlined'} aria-pressed={selected[index] === choiceIndex}
      disabled={selected[index] !== undefined} sx={{ justifyContent: 'flex-start', textAlign: 'left', textTransform: 'none' }}
      onClick={() => setSelected(previous => ({ ...previous, [index]: choiceIndex }))}><Markdown body={choice} inline /></Button>)}</Stack>
    {selected[index] !== undefined && <Alert sx={{ mt: 1 }} severity={selected[index] === question.correctIndex ? 'success' : 'info'}>
      <Markdown body={(selected[index] === question.correctIndex ? t.correct : t.correctAnswer(question.choices[question.correctIndex])) + ' · ' + question.explanation} />
    </Alert>}
  </Box>)}{questions.length > 0 && Object.keys(selected).length === questions.length && <Button onClick={() => setSelected({})}>{t.retryQuiz}</Button>}</Stack>;
}

type Node = { id: string; label: string };
type Edge = { from: string; to: string; label?: string };

function Diagram({ data, title }: { data: Record<string, unknown>; title: string }) {
  const nodes = Array.isArray(data.nodes) ? data.nodes.filter((node): node is Node => isRecord(node) && typeof node.id === 'string' && typeof node.label === 'string') : [];
  const edges = Array.isArray(data.edges) ? data.edges.filter((edge): edge is Edge => isRecord(edge) && typeof edge.from === 'string' && typeof edge.to === 'string' && (edge.label === undefined || typeof edge.label === 'string')) : [];
  const width = 560, nodeWidth = 230, nodeHeight = 72, gap = 38;
  const height = Math.max(108, Math.ceil(nodes.length / 2) * (nodeHeight + gap) + 20);
  const positions = new Map(nodes.map((node, i) => [node.id, { x: 10 + i % 2 * 308, y: 12 + Math.floor(i / 2) * (nodeHeight + gap) }]));
  return <Box sx={{ overflow: 'auto' }}><Box component="svg" role="img" aria-label={title} viewBox={`0 0 ${width} ${height}`} sx={{ width: '100%', minWidth: 320, color: 'text.secondary' }}>
    {edges.map((edge, index) => {
      const from = positions.get(edge.from), to = positions.get(edge.to);
      if (!from || !to) return null;
      const x1 = from.x + nodeWidth / 2, y1 = from.y + nodeHeight, x2 = to.x + nodeWidth / 2, y2 = to.y;
      const direction = Math.atan2(y2 - y1, x2 - x1), markerX = x2 - Math.cos(direction) * 9, markerY = y2 - Math.sin(direction) * 9;
      return <g key={index} stroke="currentColor" fill="currentColor"><path d={`M${x1},${y1} L${x2},${y2}`} fill="none" strokeWidth="1.5" />
        <path d={`M${x2},${y2} L${markerX - Math.sin(direction) * 4},${markerY + Math.cos(direction) * 4} L${markerX + Math.sin(direction) * 4},${markerY - Math.cos(direction) * 4} Z`} />
        {edge.label && <text stroke="none" x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 6} textAnchor="middle" fontSize="11">{edge.label.slice(0, 34)}</text>}</g>;
    })}
    {nodes.map(node => { const position = positions.get(node.id)!; return <g key={node.id}><rect x={position.x} y={position.y} rx="9" width={nodeWidth} height={nodeHeight} fill="rgba(63,81,181,0.18)" stroke="currentColor" />
      <foreignObject x={position.x + 8} y={position.y + 4} width={nodeWidth - 16} height={nodeHeight - 8}>
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', overflow: 'hidden', textAlign: 'center', color: 'currentColor', fontSize: 14 }}>{node.label}</div>
      </foreignObject></g>; })}
  </Box><details><summary>{librarianText().relationships}</summary><ul>{edges.map((edge, index) => <li key={index}>{nodes.find(node => node.id === edge.from)?.label} → {nodes.find(node => node.id === edge.to)?.label}{edge.label && ` (${edge.label})`}</li>)}</ul></details></Box>;
}

export function Artifact({ artifact, Markdown }: { Markdown: MarkdownView; artifact: LibrarianArtifact }) {
  const data = isRecord(artifact.data) ? artifact.data : {};
  const assetUrl = `${LIBRARIAN_PATH}/assets/${encodeURIComponent(artifact.id)}`;
  return <Paper variant="outlined" sx={{ p: 1.5, mb: 1, maxWidth: '100%', overflow: 'hidden' }}>
    <Typography variant="subtitle2" sx={{ mb: 1 }}><Markdown body={artifact.title} inline /></Typography>
    {artifact.kind === 'quiz' && <Quiz Markdown={Markdown} data={data} />}
    {artifact.kind === 'diagram' && <Diagram title={artifact.title} data={data} />}
    {artifact.kind === 'image' && <Box component="img" src={assetUrl} alt={artifact.title} sx={{ width: '100%', display: 'block', objectFit: 'contain' }} />}
    {artifact.kind === 'audio' && <Box component="audio" src={assetUrl} aria-label={artifact.title} controls preload="metadata" sx={{ width: '100%' }} />}
    {(artifact.kind === 'image' || artifact.kind === 'audio') && <Button href={assetUrl} download size="small">{librarianText().download}</Button>}
  </Paper>;
}
