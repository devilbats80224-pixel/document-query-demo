# Original document-query-demo browser acceptance

This is for the original application, not the Herdr exercise. Execute
`node scripts/verify-browser.mjs` (Chrome and Node 22+), with the standard app,
`VERIFY_MODEL_FIXTURE=1`, and `VERIFY_CLOUD_FIXTURE=1`. GitHub Actions
`verify-demo.yml` runs the entry points and uploads screenshots and report JSON.
The control inventory records presence, stable labels where available, enabled
and rendered state at 390px; it is not proof each listed control works.
The JSON also reports the outcomes of real browser interactions. See that
exact run rather than carrying green results across commits.

| Page | Browser action → expected result (checked in CI) | Not exhaustively covered by these browser flows |
| --- | --- | --- |
| Workspace | Choose Markdown and CSV together → both indexed and listed | Every file format and upload limit, every suggested link |
| Knowledge | Upload PDF → citation expands to page 2; unmatched query → explicit empty answer; at 320px upload two files, remove one, cancel clearing all, then confirm clearing all → expected list each time | Every retrieval mode, OCR-only PDFs, malformed formats and upload limits |
| Analysis | Choose amount/group/currency and Sum → TWD 1550; download actual JSON → same values; upload synthetic CSV → data used in calculator | Every metric, selected-table combination and source format |
| Agent | Use grouped example → wide result pane; submit confirmed formula → TWD and 40.00% fit on separate unbroken value lines; download actual calculation JSON and HTML; query PDF → JSON and HTML contain PDF-200 | Every formula and offline report presentation; every model/operation combination |
| Manufacturing | Set L1 and CSV → result includes 3.40% | All native format choices, invalid line and imported report variants |
| Extract | Submit PDF fields → PDF-200, Ready, explicit missing Owner | Workbook sheet and field permutations, all supported document formats |
| Models | Type before choosing; submit initially blocked; select synthetic Qwen → input preserved, exact fixture reply and actual model shown | Physical Ollama/LM Studio/GGUF process, model installation, external authentication, every settings combination |
| Integration | Invalid model endpoint → explicit refusal; run local API → HTTP 200 and PDF evidence; actual downloaded JSON parses; block same fetch → stale export hidden, message shown, submit re-enabled | Real external provider credentials and connected-cloud requests |
| Guide | Use working example link → page with PDF citation | Every internal jump and link destination |

Layout checks cover all nine route entry states at 320, 390 and 430 CSS pixels:
no document overflow; visible forms/inputs/selects/buttons within viewport;
navigation touch targets at least 44px. Artifact screenshots record each
route at 390px and dedicated 320px calculation, found, and empty examples.
Chromium emulation does not replace physical iOS/Android Safari testing.
CI uses synthetic fixtures and never uses real external credentials or uploads.

The PDF extract flow also downloads the resulting structured JSON and verifies
the same PDF-200 and Ready values from the actual browser download.
