import { Box, Paper, Stack, Typography } from '@mui/material';
import { usePdfitI18n } from '@pdfit/pdfit/client/service';
import { LIBRARY_API, libraryMethods, type LibraryAction } from '@pdfit/pdfit/common/protocol/library-api';
import { apiText, RSC } from './resource';

const query = '?folder=Books&filename=sample.pdf';
const file = { folder: 'Books', filename: 'sample.pdf' };
const examples: Record<LibraryAction, { body?: object; options?: string; suffix?: string; result: string }> = {
  folders: { result: '[{ "name": "Books", "pdfCount": 1, … }]' },
  create: { body: { name: 'Books' }, result: '{ "name": "Books", "pdfCount": 0, … }\n+ parent → {"parent":"Books","name":"2027"}' },
  files: { result: '[{ "name": "sample.pdf", "size": 1024, "modifiedAt": "…" }]' },
  upload: { options: "-F 'files=@sample.pdf'", result: '[{ "name": "sample.pdf", "size": 1024, "modifiedAt": "…" }]' },
  cover: { suffix: query + '&source=upload', options: "-H 'Content-Type: application/octet-stream' --data-binary @cover.jpg",
    result: '{ "source": "upload", "version": "…", … } · JPEG / PNG / WebP ≤ 8 MiB, 24 MP' },
  reset: { suffix: query, result: '{ "removed": true }' },
  tags: { result: '["read"]' },
  add: { body: { tag: 'read' }, result: '{ "ok": true }' },
  remove: { result: '{ "ok": true }' },
  rename: { body: { ...file, newName: 'guide.pdf' }, result: '{ "name": "guide.pdf", … }' },
  move: { body: { fromFolder: 'Books', toFolder: 'Archive', filename: 'sample.pdf' }, result: '{ "ok": true }' },
  delete: { result: '{ "ok": true }' },
};

export function ApiReference() {
  const { language, t } = usePdfitI18n();
  const text = (key: RSC) => apiText(language, key);
  const labels: Record<LibraryAction, string> = {
    folders: t('folders'), create: t('createFolder'), files: text(RSC.SETTINGS_API_FILES_TEXT), upload: t('uploadPdf'),
    cover: text(RSC.SETTINGS_API_COVER_TEXT), reset: t('realCoverRestore'), tags: t('tags'), add: t('addTag'),
    remove: text(RSC.SETTINGS_API_REMOVE_TEXT), rename: text(RSC.SETTINGS_API_RENAME_TEXT),
    move: t('moveToFolder'), delete: text(RSC.SETTINGS_API_DELETE_TEXT),
  };
  const base = window.location.origin + LIBRARY_API;
  return <Stack gap={1.25}>
    <Typography variant="h6">{text(RSC.SETTINGS_API_REFERENCE_TEXT)}</Typography>
    <Typography variant="body2">{text(RSC.SETTINGS_API_USAGE_MESSAGE)}</Typography>
    <Typography variant="body2" color="text.secondary">{text(RSC.SETTINGS_API_WRITES_MESSAGE)}</Typography>
    <Box component="code" dir="ltr" sx={{ overflowWrap: 'anywhere', color: 'text.secondary' }}>
      {base}<br />{'Authorization: Bearer $PDFIT_TOKEN'}
    </Box>
    <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
      {libraryMethods.map(([action, verb, path]) => {
        const { body, options, suffix = '', result } = examples[action];
        const method = verb.toUpperCase();
        const url = base + path.replace(':folder', 'Books').replace(':filename', 'sample.pdf').replace(':tag', 'read') + suffix;
        const args = body ? "-H 'Content-Type: application/json' -d '" + JSON.stringify(body) + "'" : options;
        const command = ['curl -X ' + method, '-H "Authorization: Bearer $PDFIT_TOKEN"', args, "'" + url + "'"].filter(Boolean).join(' \\\n  ');
        return <Box component="details" key={action} sx={{ '& + details': { borderTop: 1, borderColor: 'divider' } }}>
          <Box component="summary" sx={{ cursor: 'pointer', px: 2, py: 1.5, '&:hover': { bgcolor: 'action.hover' } }}>
            <Typography component="span" variant="body2" fontWeight={600} sx={{ display: 'inline-block', minWidth: 182 }}>
              {labels[action]}
            </Typography>
            <Box component="code" dir="ltr" sx={{ display: 'inline-block', maxWidth: '100%', fontSize: 13, overflowWrap: 'anywhere' }}>
              <Box component="b" sx={{ color: verb === 'delete' ? 'error.main' : 'primary.main' }}>{method}</Box> {path}
            </Box>
          </Box>
          <Box dir="ltr" sx={{ px: 2, pb: 2, overflowWrap: 'anywhere' }}>
            <Box component="pre" sx={{ mt: 0, p: 1.5, bgcolor: 'action.hover', whiteSpace: 'pre-wrap', borderRadius: 1, userSelect: 'all' }}>{command}</Box>
            <Box component="code" sx={{ whiteSpace: 'pre-wrap' }}>{'200 → ' + result}</Box>
          </Box>
        </Box>;
      })}
    </Paper>
    <Typography dir="ltr" variant="caption" color="text.secondary">
      {'400 Bad Request · 401 Invalid/expired token · 404 Not Found · 409 Conflict · 413 Payload Too Large · 503 Service Unavailable'}
    </Typography>
  </Stack>;
}
