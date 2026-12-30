import type { PdfitMessageKey } from '../../i18n/messages.js';
import type { ViewerBackgroundName } from '../../model/viewerBackgroundPreference.js';

export const VIEWER_FULLSCREEN_ENTER_BUTTON = 'viewer.fullscreen.enter.button';
export const VIEWER_FULLSCREEN_EXIT_BUTTON = 'viewer.fullscreen.exit.button';
export const VIEWER_DISPLAY_SETTINGS_BUTTON = 'viewer.display.settings.button';

// Visible toolbar captions are English in every UI locale.
export const toolbarLabels = {
  controls: 'viewer controls',
  display: 'Display',
  single: '1 Page',
  double: '2 Pages',
  cover: 'Cover',
  scroll: 'Scroll',
  fitWidth: 'Fit Width',
  fitHeight: 'Fit Height',
  zoomOut: 'Zoom −',
  zoomIn: 'Zoom +',
  image: 'Image',
  text: 'Text',
  download: 'Download',
  comments: 'Comments',
  search: 'Search',
  contents: 'Contents',
  index: 'Index',
  scan: 'Scan',
  pages: 'Pages',
} as const;

export const deskewKeys = {
  toggle: 'viewer.deskew.toggle.button',
} as const;

export const backgroundKeys = {
  button: 'viewer.background.palette.button',
  colors: {
    darkGray: 'viewer.background.darkGray.label',
    nearBlack: 'viewer.background.nearBlack.label',
    charcoal: 'viewer.background.charcoal.label',
    gray: 'viewer.background.gray.label',
    silver: 'viewer.background.silver.label',
    white: 'viewer.background.white.label',
    warmGray: 'viewer.background.warmGray.label',
    taupe: 'viewer.background.taupe.label',
    sand: 'viewer.background.sand.label',
    parchment: 'viewer.background.parchment.label',
    slate: 'viewer.background.slate.label',
    navy: 'viewer.background.navy.label',
    steelBlue: 'viewer.background.steelBlue.label',
    mistBlue: 'viewer.background.mistBlue.label',
    teal: 'viewer.background.teal.label',
    forest: 'viewer.background.forest.label',
    sage: 'viewer.background.sage.label',
    aubergine: 'viewer.background.aubergine.label',
    dustyRose: 'viewer.background.dustyRose.label',
    lavender: 'viewer.background.lavender.label',
  } satisfies Record<ViewerBackgroundName, PdfitMessageKey>,
} as const;

export const scanKeys = {
  estimate: 'scanEstimate',
  start: 'scanStart',
  preparing: 'scanPreparing',
  queued: 'scanQueued',
  modelQueued: 'aiModelQueued',
  modelRunning: 'aiModelRunning',
  progress: 'scanProgress',
  activePages: 'scanActivePages',
  activeCount: 'scanActiveCount',
  cancelling: 'scanCancelling',
  completed: 'scanCompleted',
  cancelled: 'scanCancelled',
  failed: 'scanFailed',
  sourceChanged: 'scanSourceChanged',
  requestFailed: 'scanRequestFailed',
  pagesFailed: 'scanPagesFailed',
  unavailable: 'ocrUnavailable',
  loading: 'loading',
  saved: 'scanSaved',
  blank: 'viewer.ocr.no-result.status',
  unsaved: 'scanUnscanned',
  pageQueued: 'scanPageQueued',
  pageInferring: 'scanPageInferring',
  pageStatus: 'scanPageStatus',
  script: 'viewer.ocr.speech.script.label',
  audio: 'viewer.scrollbar.audio.status',
  audioReady: 'viewer.scrollbar.audioReady.status',
  scriptHint: 'scanLegendScriptHint',
  legend: [
    ['unsaved', 'scanUnscanned'],
    ['queued', 'scanLegendQueue'],
    ['inferring', 'scanLegendRunning'],
    ['blank', 'scanLegendBlank'],
    ['saved', 'scanLegendDone'],
    ['script', 'scanLegendScript'],
    ['audio', 'scanLegendAudio'],
  ],
  goToPage: 'viewer.ocr.goToPage.button',
} as const;
