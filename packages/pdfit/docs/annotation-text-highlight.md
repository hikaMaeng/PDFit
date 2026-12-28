# Text selection, highlights, and text boxes

The viewer shares the left toolbar's `select` state with the annotation
tools. In that state, a [`DocumentTextLayer`][layer] lets the browser select
text over the open page. Pressing an annotation or clip tool takes the layer
out of the viewport. A mouse drag that starts just beside a letter also
selects text. Drag farther into the blank space to pan the page.

[PageTextSource][source] reads the embedded text with PDF.js. It checks the
text rendering mode when the shared hidden-layer quality check flags the
text. For a scan it requests a full-page raster from the existing PDFGPU
provider, then uses a single Tesseract.js worker with the bundled Korean and
English [tessdata_fast 4.1.0 models][models]. The browser fetches the worker
and models from the viewer origin when a scan first needs them. Image data
stays in the browser. This path uses single-block OCR, so copied reading
order can vary on pages with multiple columns or tables.

[PageTextModel][model] prioritizes the active page and keeps up to 24 page
results per open document. It stores coordinates in display-oriented PDF
points. The text layer applies `getPageTransform()` on zoom, scroll, and
Deskew updates. Clipboard copy uses the selected offsets. For scans,
[OCR layout][layout] infers word gaps and joins wrapped lines of Korean
prose using the OCR boxes. The selectable boxes keep their original
positions.

## Touch scrolling

Swipe over text or a margin to scroll. Hold a word for 650 ms to select it
and show **Copy text**. Drag after the hold to extend the selection. Moving
more than 10 CSS pixels before the hold completes, scrolling the page or
adding a second finger cancels the hold.

The viewer mounts the text layer inside the PDFGPU scroll area. Its sticky
host follows the canvas, so the page transform accounts for scrolling once.
Only a completed hold blocks a single-finger drag. A mouse drag selects
across text boxes. Chrome handles double-click word selection.
Dragging on empty space still pans the page.
See the [touch handler](../src/front/viewer/text-selection/touchSelection.ts)
and [regression plan](../../../apps/pdfit/tests/plans/viewer-touch-scroll-20261228.md).

Highlights saved by the palette use the dragged area's existing vector
geometry. A future text-based highlight would need to convert the selection
ranges to PDF rectangles and store the multiple rectangles as one annotation.

## Editing marks

Choose the matching tool in the left toolbar to select a mark. For example,
**Highlighter** selects highlights even where they overlap a rectangle.
Drag the mark to move it. Drag a corner to resize a box, circle or pen stroke.
Lines and arrows have handles at their two endpoints. Select a pen stroke
after drawing to show its controls.

The toolbar below the selection offers color, opacity and deletion. Shapes
and strokes have a width setting. Rectangles and circles also have a fill
palette. Press the active tool again to read and select the PDF text.

## Text boxes

Turn on **Text** in the left toolbar, then click the page to add a box. Click
outside the editor or press Ctrl+Enter (Command+Enter on macOS) to save.
With **Text** on, drag an existing box to move it, drag a corner to resize it,
or double-click to edit its text. Press **Text** again to turn off editing and
clear its blue highlight. Tab still shows a focus outline on the button.

Select a box to open its toolbar at the lower-right corner. The arrows change
the font size by one point. The font and background palettes each have an
opacity slider. Choose **Transparent** in the background palette to clear the
fill. The trash button deletes the box. Use **Undo** in the left toolbar to
restore it. [Text box gestures][text-tool] and the [formatting toolbar][text-toolbar]
share the [annotation save flow](annotation-persistence.md#save-flow).

[text-tool]: ../src/front/components/PdfGpuViewer/AnnotationLayer.tsx#L130
[text-toolbar]: ../src/front/components/PdfGpuViewer/AnnotationToolbar.tsx#AnnotationToolbar
[layer]: ../src/front/components/PdfGpuViewer/DocumentTextLayer.tsx
[source]: ../src/front/viewer/text-selection/pageTextSource.ts
[model]: ../src/front/viewer/text-selection/pageTextModel.ts
[layout]: ../src/front/viewer/text-selection/ocrLayout.ts
[models]: https://github.com/tesseract-ocr/tessdata_fast/tree/4.1.0
