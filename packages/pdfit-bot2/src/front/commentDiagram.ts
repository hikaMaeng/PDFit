import { isRecord, type Bot2Artifact } from '../common/protocol/bot2/index.js';

// One directed relationship per row keeps branching diagrams legible on a phone.
export function diagramImage(artifact: Bot2Artifact) {
  const { data } = artifact;
  if (artifact.kind !== 'diagram' || !isRecord(data) || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) throw new Error();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error();
  const font = '24px "Malgun Gothic", sans-serif';
  ctx.font = font;
  function lines(text: string, width: number) {
    const result: string[] = [];
    let line = '';
    for (const c of text) {
      if (c === '\n' || ctx!.measureText(line + c).width > width) {
        result.push(line);
        line = '';
      }
      if (c !== '\n') line += c;
    }
    return [...result, line];
  }
  const nodes = new Map<string, string>(data.nodes.map(node => [node.id, node.label]));
  const remaining = new Set(nodes.keys());
  const rows = data.edges.map(edge => {
    remaining.delete(edge.from);
    remaining.delete(edge.to);
    return [lines(nodes.get(edge.from)!, 410), lines(edge.label ?? '', 200), lines(nodes.get(edge.to)!, 410)];
  });
  for (const id of remaining) rows.push([lines(nodes.get(id)!, 1100)]);
  const title = lines(artifact.title, 1100);
  const heights = rows.map(row => 54 + 34 * Math.max(...row.map(cell => cell.length)));
  canvas.width = 1200;
  canvas.height = 64 + title.length * 34 + heights.reduce((n, h) => n + h + 16, 0);
  if (canvas.height > 16000) throw new Error();
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#152747';
  ctx.font = 'bold ' + font;
  title.forEach((line, i) => ctx.fillText(line, 600, 36 + 34 * i));
  ctx.font = font;
  let top = 48 + title.length * 34;
  rows.forEach((row, i) => {
    const h = heights[i];
    row.forEach((cell, j) => {
      const x = row.length === 1 ? 600 : [260, 600, 940][j];
      if (j !== 1) {
        ctx.fillStyle = j === 0 ? '#e8f0ff' : '#d9f6ee';
        const w = row.length === 1 ? 1144 : 452;
        ctx.beginPath();
        ctx.roundRect(x - w / 2, top, w, h, 16);
        ctx.fill();
      } else {
        ctx.fillStyle = '#3257a3';
        const y = top + h / 2 + 16;
        ctx.fillRect(488, y, 208, 4);
        ctx.beginPath();
        ctx.moveTo(694, y - 9); ctx.lineTo(713, y + 2); ctx.lineTo(694, y + 13);
        ctx.fill();
      }
      ctx.fillStyle = '#182f52';
      cell.forEach((line, k) => ctx.fillText(line, x, top + h / 2 + 34 * (k - (cell.length - 1) / 2) - (j === 1 ? 20 : 0)));
    });
    top += h + 16;
  });
  const url = canvas.toDataURL('image/png');
  if (!url.startsWith('data:image/png;base64,') || url.length > 4 * 1024 * 1024 + 22) throw new Error();
  return { id: artifact.id, name: 'diagram.png', mimeType: 'image/png', base64: url.slice(22) };
}
