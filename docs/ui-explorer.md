# Xpeed UI Explorer

Local address: **http://127.0.0.1:5200/ui-explorer/**. Start from the repository:

```powershell
npm run ui:explorer:open
```

Built on 2026-11-29 in an isolated worktree from development revision `be22bd38b9cc77b925149ec96e724453cddb1f1b`, and merged into `dev` on 2026-12-21. It now runs from the main checkout, so an edit saved in the Explorer changes the files of that checkout. `scripts/open-ui-explorer.ps1 -NoBrowser` starts only the background loopback server. It uses the installed dependencies.

## Actual UI and scope

The gray workbench has Skale Club blue details and uses the actual Xpeed `BrandLogo` with the canonical generated SVG. The product's yellow brand, dark surfaces and semantic colors are preserved inside previews. Eighteen actual page scenarios cover Real dashboard, garage, history list/calendar, trip and disconnected live readings; Virtual overview, empty/loading sessions, a session, tracks, game cars and lap analysis. Thirty-seven actual shared component fixtures include the official mark, game/track/car identity widgets, map, stats, controls and advanced folds. Other source inventory entries are explicitly source-only.

All previews import the existing React implementation. Fictional data comes from the existing screen harness, configured independently from its unsafe-for-this-purpose Vite server. Real providers use fake auth/data, per-frame memory storage/IndexedDB and a MemoryRouter. The lap comparison runs the actual analysis and waits for the rendered result before capture. Live readings deliberately show the genuine disconnected view; no connected hardware is claimed.

The native Rust Companion is not rendered or edited by this React workbench. Existing canonical car/game assets not available in the local checkout use the product's own fallback UI. Remote font imports are omitted only in the Explorer transform, so offline font fallbacks may differ from the live site. No artwork or substitute Xpeed mark is invented.

## Editing and approved design

Allowlisted React UI sources can be edited in the checkout it runs from, with syntax validation, exact-byte backups and revision-based conflict checks. Invalid source, traversal, noncanonical paths and linked files are rejected. After a meaningful product edit, run the app's appropriate type and behavior checks; a syntax check alone does not prove the UI is correct.

The 56 canonical `:root` color declarations, `src/lib/design-tokens.ts` mirror and official logo components are read-only. Branding assets, Rust and backend code are outside the editable inventory. Color pickers support temporary iframe experiments and reset; the save control and the token-write endpoint remain disabled. Approved product values are not replaced by the Explorer palette. Any later approved design change follows the app Journal protocol before application.

## Isolation

The independent Vite config uses `configFile:false`, disabled environment loading, loopback and separate test/build/live caches. It does not import the normal Vite/harness config or boot PWA, API handlers, proxies, analytics or the ordinary application entry. The harness's synthetic switches are explicit per frame, including matching development/build semantics. Normal storage, auth providers, hardware, workers, clipboard, popups, service workers and alternate transports are blocked or replaced by in-memory test implementations before app imports. Lap/track gzip payloads are synthesized locally. App requests resolve in the browser; writes, unknown endpoints, external requests and harness-control routes fail closed. Real API routes on the local HTTP server remain unavailable.

No production/development database, credentials, identity session, payment, AI answer, email/SMS, download, Companion process, deployment or public service is used. Thumbnails use a task-owned browser session and retain prior successful images while replacements render. Capture revisions include the actual source graph and the preview renderer.

## Verification

```powershell
npm run ui:explorer:test
npm run ui:explorer:check
npm run ui:explorer:build
npm run ui:explorer:verify
npm run ui:explorer:fixtures
node ui-explorer/verify-fixtures-playwright.mjs --phone
```

The phone verifier adapts the app's no-sideways measurement to isolated preview URLs: screen widths 320, 360, 412, 768 and 1280 in English, Brazilian Portuguese and Spanish; component viewports 1440, 768 and 390. It checks semantics, page width, sideways scrolling, clipped/offscreen content, local resource isolation, real logo, native controls and read-only color experiments. It uses the already-installed Playwright/Chromium, like the existing app phone check; if unavailable, `npm run ui:explorer:fixtures:cli -- --phone` uses the installed browser CLI instead. Neither helper installs packages or a browser. This replaces running the normal harness server, whose inherited plugins can expose actual services. Physical-device acceptance and the full production app suite remain separate checks. Evidence and actual results are recorded under `.local/ui-explorer/evidence/` and in the app Journal.

## Delivery record — 2026-11-29

Installed typecheck/build and 21 tests PASS. The final installed matrix passed 381 measurements: 270 page scenarios at five widths in three languages plus 111 shared component views. Zero sideways/clipped-content failures; native semantics, local resource isolation, real mark, button interaction and temporary color/reset with disabled save passed. Exact installed revision was stable from start to finish and checked again afterward. Matrix duration 440796 ms. Browser evidence: .local/ui-explorer/evidence/2026-11-29T16-31-07-096Z/; complete matrix: .local/ui-explorer/evidence/fixtures-playwright.json.

Seven protected sources retain the original content; raw hashes and normalized hashes record the one Rust-file checkout line-ending difference. No product UI source or Companion changed. Staging and installation have different dependency-graph namespaces because installed preview files become graph inputs; the full matrix was repeated after installation. Earlier failed/interrupted logs are retained.

Notion [XPD-168](https://app.notion.com/p/427b7a68612181e4a476e29749751da1) and the affected Current State were written and read back. Decision XPD-D-168 and aesthetic acceptance remain Under Evaluation. Global studio validation separately completed 35,117 checks with 655 failures and one warning; this is not a global pass. The concise host-output receipt is copied into local evidence. No full app/native suite, physical device, real service or publication was exercised. Both tools completed within the initial approximately 80-minute batch estimate.
