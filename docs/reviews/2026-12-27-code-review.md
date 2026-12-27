# Code review, 2026-12-27 (v1.2.8)

Whole-repo review for correctness bugs. Every finding below was checked against the code by hand before it was written down.

**Status: all six fixed in v1.2.9** (same day). Tests in `tests/` (`node --test`), plus a smoke test of each fix in Chrome on a local server.

## 1. Changing the loadout rewrites history (model.js:113)

`dayStats` grades every day, past days included, against **today's** loadout. Protocol status, streak and calendar markers are all derived live from it (model.js:175, 188, 224), so adding a core task drops every past day below 100%.

Three actions do this:
- **+ Add task**: new tasks default to `tier: "core"` (app.js:1117)
- Cycling a task's tier to core (app.js:1077)
- **Restore standard loadout** when it re-adds a missing core `std_*` task (app.js:969)

**What happens:** day 12 of a clean protocol, you add a task, and the 30 Days view shows PROTOCOL FAILED (day 1 becomes the breaking day). The streak goes to 0. Archived SUSTAINED protocols turn red on the calendar.

**Fix:** give each task and tier change the date it took effect (e.g. `since`), and have `dayStats` skip it for earlier days. Status stays derived, so backfill still works. At minimum: default new tasks to `bonus`, and warn before a change to core while a protocol is running.

## 2. Import backup replaces everything without asking (app.js:1449)

The Import row opens the file picker directly (app.js:1397). `importBackup` swaps `state` for the file and persists it at once, with no confirm and no undo. Wipe asks twice before the same kind of loss.

**What happens:** picking last month's date-stamped backup by mistake erases five weeks of check-offs and the running protocol.

**Fix:** after parsing, show `confirmHud` with what will be replaced (number of log days, protocols, backup date), and persist only on yes. Optional: save the current state to a `.pre-import` key first.

## 3. Persistent storage is only asked for once (app.js:53)

`storage.requestPersist()` runs only when `firstRun` is true. That first launch is usually a plain browser visit, where Chrome turns `persist()` down. After install, when Chrome would say yes, it is never asked again. The log stays in storage Android may evict when the phone is low on space.

**Fix:** call `requestPersist()` on every launch (it already returns early once `persisted()` is true), and also in the `appinstalled` handler.

## 4. Chrome's install prompt is blocked (app.js:1713)

The `beforeinstallprompt` handler calls `e.preventDefault()`, which hides Chrome's own install banner, and keeps the event for the System "Install app" row. That row is `hidden` (app.js:1226), so nothing can ever call `deferredInstall.prompt()`. The comment on the row says "the browser's own prompt does the job", but this handler is what stops that prompt.

**What happens:** a new visitor on a Pixel sees no install banner and no install button.

**Fix:** call `preventDefault()` only when the install row is shown, so the event passes through while the row is hidden.

## 5. A title can stay scrambled (fx.js:38)

With no `finalText`, `decode()` reads `el.textContent` as the text to end on. If a decode is still running on the element (about 300 ms), it reads the scrambled glyphs, then clears the timer that would have put the real text back.

Callers with no `finalText`: `openLoadout` (app.js:925), `openSystem` (app.js:1141), `setPreview` on `.brand b` (app.js:1574). Those titles are never re-rendered, so they stay scrambled until a reload.

**How to trigger it:** open Loadout, close it and open it again within ~300 ms. Or on desktop: preview on, Esc, preview on again quickly.

**Fix:** keep the final text in the `decodeTimers` WeakMap next to the timer, and reuse it when a decode is already running.

## 6. A swipe can land on the wrong tab (app.js:314)

When a flick is fast enough, the swipe takes its direction from the velocity alone. So if you drag toward one tab and then flick back, it goes to the tab on the other side instead of snapping back. It only works out on the first and last tab, because the index is clamped there. The comment just above says a flick back "must cancel".

**What happens:** on 30 DAYS, drag left 40 px, then flick right. The app slides to TODAY.

**Fix:** let the velocity decide only when its sign matches `dx` (or `dx` is near 0). Otherwise snap back.
