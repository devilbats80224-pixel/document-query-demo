# Stacked draft: in-place TypeScript document UI migration

Baseline: exact original document-query-demo PR #10 candidate
8855ea8c0834afda814c5e72e1087d72d31fd22f. The rehearsal repo and isolated
prototype page are not the visual or functional reference. Production is
neither updated nor deployed by this branch.

## Scope

Migrated two inline scripts on the existing /knowledge page: real file
selection and upload, native drag/drop, duplicate and unsupported errors,
per-file deletion and clear confirmation, query submissions and example
links, concurrent-query cancellation, and labelled transport errors. Kept the
original layout HTML, full CSS, buttons, ownership/permissions, session
cookies and FastAPI routes. Untouched: other page scripts, chat, analysis,
manufacturing, extraction, API playground, deployment ports, any new OCR
capability or full TypeScript rewrite. Existing CI still exercises all nine
routes, actual JSON/HTML export and model/offline/hosted fixtures.

The choice is to migrate by route instead of replacing the proven UI or
backend wholesale. This makes regressions visible against a stable reference.
Upload response validation is stricter. On transport error, the previous
citation remains visible but is explicitly labelled as the last successful
result, never as the result of the failed lookup.

## Gate

The new Playwright suite starts isolated original and candidate FastAPI
versions, checks exact cited PDF/line content and records paired screenshots
at desktop 1365px and mobile 320/390/430px, then tests no-citation behavior.
Additional cases exercise real drop/remove/cancel, failed query/retry, native
example links, aborting superseded queries, and unsupported or malformed uploads.

Package smoke checks the actual ARM64 image contains and serves the generated
asset and that the original upload-to-citation HTTP path works without network.
Font, browser and screenshot evidence are synthetic; no physical phone,
provider credentials or production surface is used.

Run npm ci --prefix frontend, npm run check --prefix frontend, and
npm run build --prefix frontend after editing TypeScript. Commit the generated
assets/knowledge.js; CI rejects a non-reproducible asset. The generated file
is packaged exactly in Docker; Vercel includes it by configuration, but that
alone does not verify live production.
