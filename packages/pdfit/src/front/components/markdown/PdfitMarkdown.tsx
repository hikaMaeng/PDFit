import { memo, useId, type ReactNode } from 'react';
import Typography from '@mui/material/Typography';
import Markdown from 'react-markdown';
import { markdownPlugins } from './markdown.js';
import { MarkdownPre, markdownCode } from './MarkdownCode.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { COMMENT } from '../book-comments/resource.js';
import { PDF_DELETED_PAGE_LINK } from '../../../common/protocol/pdf-page-edit/index.js';
import { popupTextFontSize } from '../viewer-popup/ViewerPopupText.js';

// See docs/usage.md#book-comments-markdown.
export const PdfitMarkdown = memo(function PdfitMarkdown({ body, renderImages = false, wrapCodeBlocks = false, inline = false, renderLink, skipHtml }: {
  body: string;
  inline?: boolean;
  skipHtml?: boolean;
  renderLink?: (href: string | undefined, children: ReactNode) => ReactNode;
  renderImages?: boolean;
  wrapCodeBlocks?: boolean;
}) {
  const { t } = usePdfitI18n();
  const prefix = `pdfit-${useId()}-`;
  const footnoteLabelId = `${prefix}footnote-label`;

  return <Typography component={inline ? 'span' : 'div'} variant="inherit" sx={{
    fontSize: inline ? 'inherit' : popupTextFontSize,
    lineHeight: 1.6,
    minWidth: 0,
    overflowWrap: 'anywhere',
    '& > :first-child': { mt: 0 },
    '& > :last-child': { mb: 0 },
    '& p, & ul, & ol, & blockquote, & pre': { my: 1 },
    '& ul, & ol': { paddingInlineStart: '1.75em' },
    '& ul.contains-task-list': { listStyle: 'none' },
    '& h1, & h2': { my: 1, fontSize: '1.25em', lineHeight: 1.35 },
    '& h3, & h4, & h5, & h6': { my: 1, fontSize: '1em', lineHeight: 1.4 },
    '& a[href]': theme => theme.palette.mode === 'dark' ? {
      color: '#8ab4f8', textUnderlineOffset: '0.15em', '&:visited': { color: '#c4a7ff' },
    } : { color: 'primary.main' },
    '& img': { maxWidth: '100%', height: 'auto', verticalAlign: 'middle' },
    '& blockquote': { mx: 0, paddingInlineStart: '0.75em', borderInlineStart: '3px solid', borderColor: 'divider', color: 'text.secondary' },
    '& code, & pre': { bgcolor: 'action.hover', borderRadius: 1 },
    '& :not(pre) > code': { px: .5 },
    '& pre': { p: 1, overflowX: wrapCodeBlocks ? 'visible' : 'auto', whiteSpace: wrapCodeBlocks ? 'break-spaces' : 'pre' },
    '& pre > code': { bgcolor: 'transparent', overflowWrap: wrapCodeBlocks ? 'anywhere' : 'normal' },
    '& .pdfit-markdown-table': { my: 1, overflowX: 'auto' },
    '& .pdfit-diagram, & .katex-display': { my: 1, overflowX: 'auto', overflowY: 'hidden', py: .5 },
    '& .pdfit-diagram img': { display: 'block', mx: 'auto', maxWidth: 'none' },
    '& .katex': { fontSize: '1.12em', overflowWrap: 'normal' },
    '& table': { borderCollapse: 'collapse' },
    '& th, & td': { border: '1px solid', borderColor: 'divider', px: 1, py: .5 },
    '& th': { bgcolor: 'action.hover' },
    '& hr': { border: 0, borderTop: '1px solid', borderColor: 'divider' },
    '& .footnotes': { mt: 2, borderTop: '1px solid', borderColor: 'divider', fontSize: '0.875em' },
  }}>
    <Markdown skipHtml={skipHtml} unwrapDisallowed={inline}
      allowedElements={inline ? ['strong', 'em', 'code', 'del', 'br', 'sup'] : undefined}
      remarkPlugins={markdownPlugins(body)} remarkRehypeOptions={{
      clobberPrefix: prefix,
      footnoteLabel: t(COMMENT.FOOTNOTES),
      footnoteLabelProperties: {},
      footnoteBackLabel: (index, occurrence) => t(COMMENT.FOOTNOTE_BACK, {
        reference: occurrence > 1 ? `${index}.${occurrence}` : index,
      }),
    }} components={{
      pre: MarkdownPre,
      code: markdownCode(body),
      // The generated heading ID and its label reference use a fixed ID upstream.
      h2: ({ node: _node, id, ...props }) => <h2 {...props} id={id === 'footnote-label' ? footnoteLabelId : id} />,
      a: ({ node: _node, href, 'aria-describedby': describedBy, ...props }) => href === PDF_DELETED_PAGE_LINK
        ? <span>{props.children}</span>
        : renderLink && !href?.startsWith('#' + prefix) ? <>{renderLink(href, props.children)}</>
        : <a {...props} href={href || undefined} aria-describedby={describedBy === 'footnote-label' ? footnoteLabelId : describedBy} />,
      img: ({ node: _node, src, alt, ...props }) => src && renderImages
        ? <img {...props} src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" />
        : <>{alt}</>,
      table: ({ node: _node, ...props }) => <div className="pdfit-markdown-table"><table {...props} /></div>,
    }}>{body}</Markdown>
  </Typography>;
});
