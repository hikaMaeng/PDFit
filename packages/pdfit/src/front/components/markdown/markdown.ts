import type { Processor, PluggableList } from 'unified';
import type {} from 'remark-parse';
import remarkBreaks from 'remark-breaks';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math-extended';

// Reject a price before consuming the next opening dollar (e.g. "$5 and $x^2$").
function pdfitMath(this: Processor, source: string) {
  remarkMath.call(this);
  const extensions = this.data().micromarkExtensions!;
  const extension = extensions[extensions.length - 1];
  // A flow opener treats trailing text as metadata and accepts EOF as a close.
  // Let inline math handle $$a + ... b$$, including across line breaks.
  const flow = extension.flow?.[36];
  if (flow && !Array.isArray(flow)) {
    const block = flow.tokenize;
    // The parser shares its flow construct across documents.
    extension.flow![36] = { ...flow, tokenize(effects, ok, nok) {
      const start = this.now().offset;
      if (!/^\$\$[ \t]*[\r\n]/.test(source.slice(start)) || source.indexOf('$$', start + 2) < 0) return nok;
      return block.call(this, effects, ok, nok);
    } };
  }
  const dollar = extension.text?.[36];
  if (!dollar || Array.isArray(dollar)) return;
  const tokenize = dollar.tokenize;
  dollar.tokenize = function (effects, ok, nok) {
    const start = this.now().offset;
    return tokenize.call(this, effects, code => {
      const end = this.now().offset;
      const price = source[start + 1] !== '$' && /^\d/.test(source[start + 1]) &&
        (/\s/.test(source[end - 2]) || /\d/.test(source[end]));
      return price ? nok(code) : ok(code);
    }, nok);
  };
}

export function markdownPlugins(body: string): PluggableList {
  return [[remarkGfm, { singleTilde: false }], remarkCjkFriendly, [pdfitMath, body], remarkBreaks];
}

export function diagramBlock(language: string, source: string) {
  if (/^(mermaid|mmd)$/i.test(language)) return true;
  return !language && /^\s*(?:(?:flowchart|graph)\s+(?:TD|TB|BT|LR|RL)\b|sequenceDiagram\b|classDiagram\b|stateDiagram(?:-v2)?\b|erDiagram\b|mindmap\b)/.test(source);
}

export async function renderDiagram(source: string, dark: boolean) {
  const { render } = await import('mermaid');
  const { svg, width } = await render('diagram', source, {
    config: {
      theme: dark ? 'dark' : 'default',
      linkSchemes: [],
      limits: { maxNodes: 300, maxEdges: 500 },
    },
  });
  // Keep SVG, styles and any embedded links out of the document's DOM.
  return { src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg), width };
}
