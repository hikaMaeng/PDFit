import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { useTheme } from '@mui/material/styles';
import type { Components } from 'react-markdown';
import { diagramBlock, renderDiagram } from './markdown.js';

const Formula = lazy(() => import('./Formula.js').catch(() => ({
  default: ({ original }: { original: string }) => <code>{original}</code>,
})));

function Diagram({ source, children }: { source: string; children: ReactNode }) {
  const dark = useTheme().palette.mode === 'dark';
  const [image, setImage] = useState<Awaited<ReturnType<typeof renderDiagram>>>();
  useEffect(() => {
    let active = true;
    renderDiagram(source, dark).then(result => {
      if (active) setImage(result);
    }).catch(() => { if (active) setImage(undefined); });
    return () => { active = false; };
  }, [source, dark]);

  return image ? <div className="pdfit-diagram">
    <img src={image.src} width={Math.ceil(image.width)} alt={source} onError={() => setImage(undefined)} />
  </div> : <pre>{children}</pre>;
}

export const MarkdownPre: Components['pre'] = ({ node, children, ...props }) => {
  const code = node?.children[0];
  if (code?.type === 'element' && code.tagName === 'code') {
    const text = code.children[0];
    const classes = code.properties.className;
    const language = Array.isArray(classes) ? String(classes[0]).replace(/^language-/, '') : '';
    if (text?.type === 'text' && diagramBlock(language, text.value)) {
      return <Diagram key={text.value} source={text.value}>{children}</Diagram>;
    }
    if (/^(math|tex|latex)$/i.test(language)) return <>{children}</>;
  }
  return <pre {...props}>{children}</pre>;
};

export function markdownCode(body: string): Components['code'] {
  return ({ node, children, className, ...props }) => {
    if (typeof children !== 'string' || !/^language-(math|tex|latex)(?:\s|$)/i.test(className ?? '')) {
      return <code {...props} className={className}>{children}</code>;
    }
    const original = node?.position ? body.slice(node.position.start.offset, node.position.end.offset) : children;
    const display = !className?.includes('math-inline') || original.startsWith('$$');
    return <Suspense fallback={<code>{original}</code>}>
      <Formula source={children} display={display} original={original} />
    </Suspense>;
  };
}
