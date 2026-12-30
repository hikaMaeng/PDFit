import { usePopupRequest } from '../viewer-popup/Popup.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Box, Button, Container, CssBaseline, Divider, Link, MenuItem, Stack, TextField, ThemeProvider, Typography, createTheme } from '@mui/material';
import { createPdfitBaseTheme } from '../../../client/shared/theme.js';
import type { PostAppearance } from '../../model/postAppearance.js';
import { PostHeader } from './PostHeader.js';
import { UnpublishDialog } from './UnpublishDialog.js';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import { LIBRARY_COMMENTS_PATH, bookCommentsPath, type BookCommentQuiz, type CommentBook, type CommentDiscussionSummary } from '../../../common/protocol/book-comments/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { PdfitMarkdown } from '../markdown/PdfitMarkdown.js';
import { CommentQuiz } from './CommentQuiz.js';
import { bookCommentsModel } from './model.js';
import { COMMENT as R } from './resource.js';

const access = { off: R.OFF, public: R.PUBLIC, private: R.PRIVATE };
const policies = { none: R.NONE, anyone: R.ANYONE, members: R.MEMBERS };
const authors = { owner: R.OWNER, member: R.MEMBER, guest: R.GUEST };
type Thread = {
  visibility: keyof typeof access; policy: keyof typeof policies; postId: string | null; signedIn: boolean;
  replies: { id: string; body: string; author: keyof typeof authors; createdAt: string }[];
  body?: string; referencePages?: number[]; quiz?: BookCommentQuiz; images?: string[]; updatedAt?: string;
};

export function ThreadPanel({ book, id, summary }: { book: CommentBook; id: string; summary?: CommentDiscussionSummary }) {
  const url = book.freeDrive ? bookCommentsPath(true) + '/thread' : LIBRARY_COMMENTS_PATH + (book.library ? '/thread' : '/book-thread');
  return <Discussion url={url + '/' + id} owner summary={summary} />;
}

export function CommentPost({ id, appearance }: { id: string; appearance: PostAppearance }) {
  useSyncExternalStore(appearance.subscribe, appearance.snapshot);
  const mode = appearance.mode();
  const theme = useMemo(() => createTheme(createPdfitBaseTheme(mode)), [mode]);
  useLayoutEffect(() => {
    document.documentElement.style.colorScheme = mode;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.palette.background.default);
  }, [mode, theme]);
  return <ThemeProvider theme={theme}>
    <CssBaseline />
    <Container maxWidth="sm" component="main" sx={{ pt: { xs: 1, sm: 2 }, pb: 5, overflowWrap: 'anywhere' }}>
      <PostHeader appearance={appearance} id={id} />
      <Discussion url={'/api/posts/' + id} />
    </Container>
  </ThemeProvider>;
}

function Discussion({ url, owner = false, summary }: { url: string; owner?: boolean; summary?: CommentDiscussionSummary }) {
  const { t, language } = usePdfitI18n();
  const [open, setOpen] = useState(!owner);
  const [data, setData] = useState<Thread>();
  const [busy, setBusy] = useState(true);
  const { ask, dialog } = usePopupRequest();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  const [revocation, setRevocation] = useState<{ postId: string; policy: FormDataEntryValue | null }>();
  const login = '/login?returnTo=' + encodeURIComponent(window.location.pathname);
  const viewed = useRef<string>();
  useEffect(() => {
    if (owner || !data?.postId || url !== '/api/posts/' + data.postId || viewed.current === url) return;
    viewed.current = url;
    void fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ view: true }), keepalive: true }).catch(() => {});
  }, [owner, data?.postId, url]);

  async function request(method = 'GET', value?: unknown, suffix = '', signal?: AbortSignal) {
    setBusy(true);
    setError(false);
    setCopied(false);
    try {
      const response = await fetch(url + suffix, { method, signal, cache: 'no-store',
        ...(value ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) } : {}) });
      if (!owner && response.status === 401) { window.location.replace(login); return false; }
      if (!response.ok) {
        if (!owner && response.status === 404) setData(undefined);
        throw new Error();
      }
      if (response.status === 201) { await request(); return true; }
      const result = await response.json();
      if (!signal?.aborted) setData(result);
      return true;
    } catch {
      if (!signal?.aborted) setError(true);
      return false;
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  const needsThread = open || !summary;
  useEffect(() => {
    if (!needsThread) return;
    const controller = new AbortController();
    void request('GET', undefined, '', controller.signal);
    return () => controller.abort();
  }, [url, needsThread]);

  const badge = data ? { visibility: data.visibility, count: data.replies.length } : summary;
  const shared = data?.postId ? window.location.origin + '/post/' + data.postId : undefined;
  return <Stack spacing={1.5} mt={1} aria-busy={needsThread && busy}>
    {dialog}
    {owner && <Button size="small" sx={{ alignSelf: 'start' }} startIcon={<ForumOutlinedIcon />} aria-expanded={open}
      onClick={() => setOpen(!open)}>
      {t(R.THREAD)} {badge && <> · {t(access[badge.visibility])} · {badge.count}</>}
    </Button>}
    {error && <Alert severity="error" action={<Button onClick={() => void request()}>{t('retry')}</Button>}>
      {t(!owner && !data ? R.MISSING : data ? R.SAVE_ERROR : R.LOAD_ERROR)}
    </Alert>}
    {open && !data && busy && <Typography role="status">{t('loading')}</Typography>}
    {open && data && <>
      {owner ? <Box component="form" key={data.visibility + data.policy} sx={{ p: 1.5, borderRadius: 2, bgcolor: 'action.hover' }}
        onSubmit={event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          if (data.postId && form.get('visibility') === 'off') {
            setRevocation({ postId: data.postId, policy: form.get('policy') });
            return;
          }
          void request('PUT', { visibility: form.get('visibility'), policy: form.get('policy'), postId: data.postId });
        }}>
        <Stack direction="row" flexWrap="wrap" gap={1.5} mt={1}>
          <TextField select size="small" sx={{ flex: '1 1 165px' }} name="visibility" defaultValue={data.visibility} label={t(R.ACCESS)} disabled={busy}>
            {Object.entries(access).map(([value, label]) => <MenuItem key={value} value={value}>{t(label)}</MenuItem>)}
          </TextField>
          <TextField select size="small" sx={{ flex: '1 1 155px' }} name="policy" defaultValue={data.policy} label={t(R.REPLIES)} disabled={busy}>
            {Object.entries(policies).map(([value, label]) => <MenuItem key={value} value={value}>{t(label)}</MenuItem>)}
          </TextField>
          <Button variant="outlined" type="submit" disabled={busy}>{t('save')}</Button>
        </Stack>
        <Typography variant="caption" color="text.secondary" display="block" mt={1}>{t(R.NOTICE)}</Typography>
        {shared && <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
          <Link href={shared} target="_blank" rel="noreferrer" sx={{ overflowWrap: 'anywhere' }}>{shared}</Link>
          <Button size="small" onClick={async () => {
            try { await navigator.clipboard.writeText(shared); setCopied(true); }
            catch { void ask(t(R.COPY), undefined, shared); }
          }}>{t(copied ? 'ocrCopied' : R.COPY)}</Button>
        </Stack>}
      </Box> : <Box component="article">
        <Typography color="text.secondary" variant="body2">
          {new Date(data.updatedAt!).toLocaleString(language)} · {t(access[data.visibility])}
        </Typography>
        {!!data.referencePages?.length && <Typography variant="body2">{t(R.REFERENCE_PAGES)} · {data.referencePages.join(', ')}</Typography>}
        <PdfitMarkdown body={data.body ?? ''} renderImages={false} />
        {data.quiz && <CommentQuiz quiz={data.quiz} model={bookCommentsModel} answerKey={url + data.updatedAt} />}
        {data.images?.map(image => <Box component="img" key={image} src={url + '/' + image}
          alt="" loading="lazy" sx={{ maxWidth: '100%', display: 'block', my: 2 }} />)}
      </Box>}
      {owner && revocation && <UnpublishDialog onCancel={() => setRevocation(undefined)} onConfirm={() => {
        setRevocation(undefined);
        void request('PUT', { ...revocation, visibility: 'off' });
      }} />}
      {(data.policy !== 'none' || data.replies.length > 0) && <>
        <Divider />
        <Stack direction="row" alignItems="center" justifyContent="space-between">
          <Typography fontWeight={600}>{t(R.REPLIES)} · {data.replies.length}</Typography>
          <Button size="small" disabled={busy} onClick={() => void request()}>{t('refresh')}</Button>
        </Stack>
        {data.replies.map(reply => <Box key={reply.id}>
          <Typography variant="caption" color="text.secondary">{t(authors[reply.author])} · {new Date(reply.createdAt).toLocaleString(language)}</Typography>
          {owner && <Button size="small" color="error" disabled={busy} onClick={() => void request('DELETE', undefined, '?reply=' + reply.id)}>{t('delete')}</Button>}
          <PdfitMarkdown body={reply.body} />
        </Box>)}
        {data.policy !== 'none' && (data.policy === 'members' && !data.signedIn
          ? <Link href={login}>{t(R.MEMBERS)} · {t(R.LOGIN)}</Link>
          : <Box component="form" onSubmit={event => {
            event.preventDefault();
            const form = event.currentTarget;
            const body = String(new FormData(form).get('body')).trim();
            if (body) void request('POST', { body }).then(ok => { if (ok) form.reset(); });
          }}>
            <TextField name="body" label={t(R.REPLY)} size="small" fullWidth required multiline minRows={2} inputProps={{ maxLength: 2000, readOnly: busy }} />
            <Button type="submit" disabled={busy} sx={{ mt: 1 }}>{t(R.REPLY)}</Button>
          </Box>)}
      </>}
    </>}
  </Stack>;
}
