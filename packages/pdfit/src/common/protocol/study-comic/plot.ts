export type ComicPoint = [number, number];
export type ComicPlot = {
  basis: 'source' | 'example';
  quote: string;
  title: string;
  caption: string;
  xLabel: string;
  yLabel: string;
  series: Array<{ name: string; segments: ComicPoint[][] }>;
};

function object(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key));
}

function label(value: unknown, max: number): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= max && !value.includes('\0');
}

export function parseComicPlot(value: unknown): ComicPlot | null {
  if (!object(value, ['basis', 'quote', 'title', 'caption', 'xLabel', 'yLabel', 'series'])) return null;
  const { basis, quote, title, caption, xLabel, yLabel, series } = value;
  if ((basis !== 'source' && basis !== 'example') || !label(quote, 400) || quote.trim().length < 8 ||
      !label(title, 100) || !label(caption, 240) || !label(xLabel, 40) || !label(yLabel, 40) ||
      !Array.isArray(series) || series.length !== 2) return null;
  const parsed: ComicPlot['series'] = [];
  const ys = new Set<number>();
  for (const entry of series) {
    if (!object(entry, ['name', 'segments']) || !label(entry.name, 60) || !Array.isArray(entry.segments) ||
        !entry.segments.length || entry.segments.length > 4 || parsed.some(item => item.name === entry.name)) return null;
    const segments: ComicPoint[][] = [];
    for (const segment of entry.segments) {
      if (!Array.isArray(segment) || segment.length < 2 || segment.length > 16) return null;
      const points: ComicPoint[] = [];
      for (const point of segment) {
        if (!Array.isArray(point) || point.length !== 2 ||
            !point.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e6)) return null;
        const [x, y] = point as ComicPoint;
        const last = points.at(-1);
        const previousEnd = segments.at(-1)?.at(-1);
        if (last ? x <= last[0] : previousEnd && x < previousEnd[0]) return null;
        ys.add(y);
        points.push([x, y]);
      }
      segments.push(points);
    }
    parsed.push({ name: entry.name.trim(), segments });
  }
  if (ys.size < 2 || parsed[0]!.name === parsed[1]!.name) return null;
  return { basis, quote: quote.trim(), title: title.trim(), caption: caption.trim(), xLabel: xLabel.trim(), yLabel: yLabel.trim(), series: parsed };
}

export function plotMatchesPage(plot: ComicPlot, body: string): boolean {
  const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/gu, '');
  if (!normalize(body).includes(normalize(plot.quote))) return false;
  if (plot.basis === 'example') return true;
  // A page number or unrelated number elsewhere on the page cannot certify a coordinate.
  const pairs = new Set([...plot.quote.normalize('NFKC').matchAll(/\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*\)/gu)]
    .map(match => JSON.stringify([Number(match[1]), Number(match[2])])));
  return plot.series.every(series => series.segments.every(segment => segment.every(point => pairs.has(JSON.stringify(point)))));
}

type PlottedPanel = { page: number; plot?: ComicPlot };
export function plotsNeedEvidence(panels: readonly PlottedPanel[], previous: readonly PlottedPanel[] = []): PlottedPanel[] {
  return panels.filter(panel => panel.plot && !previous.some(old =>
    old.page === panel.page && old.plot && JSON.stringify(old.plot) === JSON.stringify(panel.plot)));
}

export function plotEvidenceMatches(panels: readonly PlottedPanel[], pages: readonly { page: number; text: string }[]): boolean {
  return panels.every(panel => !panel.plot || pages.some(page => page.page === panel.page && plotMatchesPage(panel.plot!, page.text)));
}

export function plotCoordinates(plot: ComicPlot) {
  const points = plot.series.flatMap(series => series.segments.flat());
  const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
  const xMin = Math.min(...xs), xMax = Math.max(...xs), yMin = Math.min(...ys), yMax = Math.max(...ys);
  const x = (value: number) => 46 + ((value - xMin) / (xMax - xMin)) * 197;
  const y = (value: number) => 100 - ((value - yMin) / (yMax - yMin)) * 85;
  return { xMin, xMax, yMin, yMax, series: plot.series.map(series => ({
    name: series.name, segments: series.segments.map((segment, index) => {
      const end = segment.at(-1)!, next = series.segments[index + 1]?.[0];
      // At an instantaneous jump, the next segment supplies the value at that time.
      const openEnd = next && next[0] === end[0] && next[1] !== end[1];
      return { points: segment.map(([px, py], i) => ({ x: x(px), y: y(py), open: Boolean(openEnd && i === segment.length - 1) })) };
    }),
  })) };
}
