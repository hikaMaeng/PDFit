import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectPopups, verifyPopups } from '../../../scripts/check-popups.mjs';

test('workspace popup roots use the shared popup module', verifyPopups);
test('popup bypasses fail even behind an alias, re-export or namespace', () => {
  const inspect = source => inspectPopups('src/front/Feature.tsx', source);
  for (const example of [
    "import { Dialog as D } from '@mui/material';",
    "import P from '@mui/material/Popover';",
    "import * as UI from '@mui/material';",
    "export { Modal as M } from '@mui/material';",
    "const m = import('@mui/material/Dialog');",
    "const { Dialog } = require('@mui/material');",
    '<dialog open />', '<Box role="dialog" />', "<Box role={'alertdialog'} />",
    '<Box component="dialog"/>', '<div popover="auto"/>', "document.createElement('dialog')",
    '<Portal><Card /></Portal>', 'createPortal(<Box />, document.body)',
    "<Paper sx={{position:'fixed'}}/>", "<Box sx={{position:'fixed', inset:0}}/>",
    'window.confirm(text)', "globalThis['prompt'](text)", 'alert(text)', 'ref.current.showModal()',
  ]) assert.ok(inspect(example).length, example);
  for (const example of [
    "import { DialogTitle, DialogContent, DialogActions } from '@mui/material';",
    "import Slider from '@mui/material/Slider';", "<PopupDialog open />", "<ViewerPopupFrame />",
    '<Button aria-haspopup="dialog"/>', 'const message = "confirm()";',
  ]) assert.deepEqual(inspect(example), [], example);
});
