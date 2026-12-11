# Bot web and library OCR search

Created on 2026-12-11. Use the Free deployment at `http://127.0.0.1:15203` in Google Chrome with Browser Use. A tool-capable default LLM and at least two books with indexed page OCR are required for cross-book results.

1. Open a PDF and click **Bot**. In the **Question** textbox, ask Bot to find a topic by searching OCR across the whole library. Expand `search_library_ocr` in the transcript. Look for the excerpt, book title, folder, filename, PDF page and viewer link on each result. Follow a citation for another book and compare its destination with the tool result. Repeat with citations written as `「Book title」(p. 28)` and check that they open the named book.
2. Ask Bot to find the official Python documentation with DuckDuckGo. Expand `search_web` and check the title, snippet and page address. Follow a source from the answer and check that it opens in another tab.
3. Reopen the chat or reload the viewer. Check that the tool results and cited links still appear.
4. With Korean selected as the viewer language and `qwen4-35b` as the default LLM, run a search and verify that Bot completes its tool and answer rounds. Run the isolated request test in `ai-model-timeout.test.mjs` to check the `logit_bias` field on each round, including its absence for other models and languages.

Record the deployed revision, Docker health, Chrome URL, tool activity and link destinations. For missing configuration, connectivity or upstream errors, record the exact tool outcome. [Chrome procedure](../../../../docs/08-verification-and-evidence.md#chrome-실증-테스트)
