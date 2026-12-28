# Page translation test plan

Created 2026-12-02.

Deploy an isolated Free Docker instance with its own database and library. Open the test URL in Chrome with Browser Use and WebGPU. Upload two synthetic books and register a test translation model that the container can reach. Use a model fixture that can hold a response for the cases that compare streaming and saved results.

1. Open **OCR** and select **Translation** to the right of **Summary**. Check English → Korean and the disabled **Translate** button. Select **Run OCR** and confirm **OCR** is selected after the page text is available.
2. Submit an OCR translation. Hold the upstream response after the first Markdown heading. Verify that the heading appears, the API still has an empty saved result and a simultaneous request for that page reports busy. Move to page 2 before releasing the fixture. Return to page 1 and check the bold text and list after the save.
3. Select the page number between the arrows to open page 2 in the viewer. Choose manual input and enter whitespace, then text. Change both languages and confirm that a fresh book still gets the default pair. Interrupt a replacement stream and read the previous successful result again.
4. Leave the viewer on page 2 and use the popup’s previous arrow to show page 1. Check that the viewer stays on page 2. Use the viewer toolbar to go forward to page 3 and back to page 2. Check that the open popup shows each page and restores the saved translation on page 2.
5. Clear page 1 OCR text. In a fresh 375px browser context, open page 2 and inspect the restored radio, input, language pair, and translation. Browse back to page 1 and check that **Run OCR** and its saved translation are both visible. Run OCR again and confirm translation is enabled while the saved translation stays visible. Delete the physical page and confirm the next page’s translation moves to its new page number.
6. Check that **OCR** and **Manual input** are radios and that **Translate** is a separate action. Select **Edit** at the right and change the **Translation result** textbox. Check that **Cancel** restores the original result and **Done** saves the change without changing the saved source.
7. Open a page with no saved result, enter Markdown in the result editor, and save. Reload and confirm the edited results for both pages. While editing, write a different result through the API and check that the next save reports a conflict and keeps the draft. Check that the textarea and both edit actions fit within 375px.

Scope the controls to the OCR dialog with the Translation tab selected. Use combobox and radio roles, the named **Original text** box, and page buttons by accessible name. `page-translation-result` marks the Markdown region. Capture partial and restored screenshots, a trace, and browser errors. Run the shared OCR and PDF cache regression tests separately.
