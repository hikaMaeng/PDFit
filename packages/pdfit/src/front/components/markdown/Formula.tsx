import katex from 'katex';
import 'katex/dist/katex.min.css';

export default function Formula({ source, display, original }: {
  source: string; display: boolean; original: string;
}) {
  try {
    const html = katex.renderToString(source, {
      displayMode: display, trust: false, throwOnError: true, maxSize: 20, maxExpand: 1000,
    });
    return <span dangerouslySetInnerHTML={{ __html: html }} />;
  } catch {
    return <code>{original}</code>;
  }
}
