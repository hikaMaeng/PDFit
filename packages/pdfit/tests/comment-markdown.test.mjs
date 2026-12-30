import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { diagramBlock, renderDiagram } from '../dist/front/components/markdown/markdown.js';

// Use the Node entry of MUI and leave stylesheet loading to the Vite build.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@mui/material/Typography') {
      const { url } = next('@mui/material', context);
      return { shortCircuit: true, url: `data:text/javascript,export { Typography as default } from '${url}'` };
    }
    return next(specifier === '@mui/material/styles' ? '@mui/material/node/styles/index.js' : specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith('/katex.min.css')) return { shortCircuit: true, format: 'module', source: '' };
    return next(url, context);
  },
});
const { PdfitMarkdown } = await import('../dist/front/components/markdown/PdfitMarkdown.js');
await import('../dist/front/components/markdown/Formula.js');
hooks.deregister();

function render(body, options = {}) {
  const output = new PassThrough();
  const stream = renderToPipeableStream(createElement(PdfitMarkdown, { body, ...options }), {
    onAllReady: () => stream.pipe(output),
    onError: error => { output.destroy(error); },
  });
  return text(output);
}

test('page ranges in the same paragraph stay literal while double tildes strike through', async () => {
  const html = await render('11~13페이지, 2장(47~48쪽)의 볼츠만 분포와 4장 87~88쪽(스코어와 에너지), 98~101쪽 최적 운송. ~~이전 내용~~');
  assert.match(html, /11~13페이지, 2장\(47~48쪽\)의 볼츠만 분포와 4장 87~88쪽/);
  assert.match(html, /98~101쪽 최적 운송\. <del>이전 내용<\/del>/);
  assert.equal(html.match(/<del>/g).length, 1);
});

test('Korean endings after quotes and parentheses do not leave raw emphasis markers', async () => {
  const html = await render('답부터 말하면 **"매 스텝마다 무거운 VAE 디코더를 돌리는 건 아니고, 미리보기용 경량 방법을 쓴다"**입니다. **3번(사전분포/스케줄러 실험)**과 **5번(보존 실패 관찰)**이고');
  assert.match(html, /<strong>&quot;매 스텝마다 .*쓴다&quot;<\/strong>입니다/);
  assert.match(html, /실험\)<\/strong>과 <strong>5번/);
  assert.doesNotMatch(html, /\*\*/);
});

test('inline math, dollar prices and plain code can coexist', async () => {
  const html = await render('가격 $5와 $10, $x_i^2$ 및 \\(\\frac{1}{2}\\) 그리고 `$x$`');
  assert.match(html, /가격 \$5와 \$10/);
  assert.match(html, /<msubsup>/);
  assert.match(html, /<mfrac>/);
  assert.match(html, /<code>\$x\$<\/code>/);
  assert.equal(html.match(/<math /g).length, 2);
  assert.doesNotMatch(html, /class="katex-display"/);
});

test('TeX display math handles delimiters, matrices and fences in consecutive posts', async () => {
  for (const body of ['$$x^2$$', '$$\n\\sum_{i=1}^n i\n$$', '\\[\\sqrt{2}\\]',
    '\\[\n\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}\n\\]', '~~~math\nx+y\n~~~', '$$a +\nb$$']) {
    const html = await render(body);
    assert.match(html, /class="katex-display"/, body);
    if (body.includes('pmatrix')) assert.match(html, /<mtable/);
  }
});

test('invalid input stays readable and untrusted math cannot load external content', async () => {
  const html = await render('$\\notACommand{a}$\n\n$$\n미완성\n# 제목');
  assert.match(html, /\\notACommand/);
  assert.match(html, /<h1>제목<\/h1>/);
  const unsafe = await render('$\\includegraphics{https://example.org/img}$\n\n<script>x</script>');
  assert.doesNotMatch(unsafe, /<img|<script/);
});

test('GFM, line breaks, ordinary code and escaped dollars keep their meaning', async () => {
  const html = await render('|a|b|\n|-|-|\n|$x$|~~b~~|\n\n\\$5\nnext[^n]\n\n[^n]: note\n\n~~~js\n$x$\n~~~');
  for (const fragment of ['<table>', '<math ', '<del>b</del>', '$5<br/>', 'footnotes', 'class="language-js">$x$']) {
    assert.ok(html.includes(fragment), fragment);
  }
});

test('published posts block remote images, and bot citations keep their host action', async () => {
  const body = '![alt](https://example.org/img) [PDF p. 68](#pdfit-page-68)';
  assert.doesNotMatch(await render(body), /<img/);
  assert.match(await render(body, { renderImages: true }), /<img[^>]+referrerPolicy="no-referrer"/i);
  assert.match(await render(body, { renderLink: (href, children) => createElement('button', { title: href }, children) }),
    /<button title="#pdfit-page-68">PDF p. 68<\/button>/);
  const choice = await render('[**선택**](https://example.org) $x$', { inline: true });
  assert.doesNotMatch(choice, /<a |<p>/);
  assert.match(choice, /<strong>선택<\/strong>/);
  assert.match(choice, /<math /);
});

test('diagrams accept named fences and unlabelled flowcharts but respect explicit code languages', () => {
  assert.ok(diagramBlock('Mermaid', 'pie'));
  assert.ok(diagramBlock('', 'flowchart TD\nA --> B'));
  assert.ok(diagramBlock('', 'graph LR\nA --> B'));
  assert.ok(!diagramBlock('js', 'flowchart TD\nA --> B'));
  assert.ok(!diagramBlock('', 'graph theory'));
});

test('flowchart with Korean multiline labels and dotted edges produces an isolated image', async () => {
  const source = 'flowchart TD\n F["생성<br/>사전분포 → 모델 분포"]\n D["디퓨전"]\n FM["플로 매칭"]\n F --> D\n F --> FM\n D -.->|제약을 풀어 일반화| FM';
  for (const dark of [true, false]) {
    const { src, width } = await renderDiagram(source, dark);
    assert.ok(width > 0);
    assert.match(src, /^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
    const svg = decodeURIComponent(src);
    for (const label of ['생성', '디퓨전', '플로 매칭', '제약을']) assert.ok(svg.includes(label));
    assert.doesNotMatch(svg, /<br\/?>/);
  }
  await assert.rejects(renderDiagram('flowchart TD\nA[', false));
});
