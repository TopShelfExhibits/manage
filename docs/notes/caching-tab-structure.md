# Caching, Connection and Persisted Results

How cached sheet data stays current across sessions (the Caching tab and the spreadsheet watch), how the connection state works, and the results saved to `CACHE/Analytics`.

## The Caching tab

`CACHE` spreadsheet, `Caching` tab: headers `Key | Timestamp`, then one row per changed source, in no fixed order.

| A (Key) | B (Timestamp) |
| --- | --- |
| `database:getData:"PACK_LISTS","NAB 2025"` | `2026-05-14T18:30:00.000Z` |
| `database:getTabs:"PACK_LISTS"` | `2026-05-14T19:00:00.000Z` |

- **Keys** are cache key prefixes: `namespace:method:` plus the arguments as `JSON.stringify([...])` without the brackets. `database:getData:"TABLE_ID","TAB_NAME"` names a tab (exact title, case-sensitive); `database:getTabs:"TABLE_ID"` a spreadsheet's tab list (written by `createTab`); `app_utils:getLocksData` the locks.
- Tables: `INVENTORY`, `PACK_LISTS`, `PROD_SCHED`. Reads of `CACHE` tabs are not stamped.
- **Timestamps** are ISO 8601 (`toISOString()`).

## Write rules

`stampDataChange(prefix)` (`caching.js`) queues a stamp, dated a second ahead. `ApplicationUtils.writeCacheTimestamps` writes the queue in batches, one batch at a time:

1. **Read the tab.** If the read fails, nothing is written. The stamps stay queued, and the next poll retries them. A tab is treated as empty only when a successful read finds it empty: then the header goes into `Caching!A1:B1`, a range write that truncates nothing.
2. **Update keys the tab has.** Each key's first row gets its column B in one `values.batchUpdate` (RAW, so the strings are stored as they are).
3. **Append new keys.** One `values.append` on `Caching!A:B` (RAW, INSERT_ROWS). Sheets places the rows, so two sessions adding new keys at once each get their own row. Duplicate rows of a key are harmless: the poller reads every row, and writers update the first.

**This session's own stamps.** The poller skips a `database:` stamp it reads back when the row still holds this session's own timestamp. The session's write already replaced its copy (whole-tab writes) or invalidated it (range writes), so a re-read would be wasted. Last write wins on a row. If a stamp write replaces a value other than the one this session last read or wrote there, another session's stamp was lost. The stamp then stops counting as this session's own, and the poll re-reads the data once. Lock stamps (`app_utils:getLocksData`) are never skipped: locks are always confirmed by a fresh read.

**External apps** write the data first, then the stamp: update the key's row, or append a row when the key is new.

## Access method

All reads and writes use `GoogleSheetsService` directly (same pattern as the `Locks` tab). Do not route through the cache layer or `Database`.

## Request cost

Google Sheets allows 60 read and 60 write requests per minute per user, and 300 each per project.

- **Polling.** A poll runs every 30 s (10 s on localhost), only while the browser tab is visible. A hidden tab skips its polls, and polls once when it comes back into view. Each poll first reads the Drive `modifiedTime` of the INVENTORY, PACK_LISTS, PROD_SCHED and CACHE spreadsheets, which costs Drive quota, not Sheets quota (see Spreadsheet watch). It then reads this tab only when it may hold new stamps: the CACHE spreadsheet or a watched one changed, or the last read is over 2 minutes old. While nothing changes, a poll costs no Sheets reads.
- **Stamps.** A batch of stamps is one read of this tab, plus one write for the keys it has and one append for new keys. A session applies each stamp it reads once (`_appliedStamps`): it invalidates the reads filled before the stamp's time, and the reads still in flight that started before it. A read made after that already holds the change, so reading the same stamp again does nothing. Stamps are dated a second ahead, so re-applying one would invalidate every read made within that second again.
- **Saves.** A whole-tab write asks for the written values in its response (`includeValuesInResponse`). The response is the tab exactly as a read returns it right after the write, formatted and with formulas computed. The save caches it instead of reading the tab again (`fillCache`). A read that was already in flight from before the save can't replace it: a result computed before a key's latest change is never cached, and later calls don't join it. A reactive store that was loading when its key changed shows that result, so it loads again once the load ends (`invalidatedWhileLoading`); without that second load it would keep the old result, and the change would have cut its key from the sources that announce later changes. Range writes (cell edits, appended rows, deleted rows) still invalidate and re-read, because their response covers only the range.
- **Expiry.** Sheet data never expires. It stays cached until a stamp, a local write or the spreadsheet watch says it changed. Shorter expiries on computed results cost no requests: a computed result is rebuilt from cached reads.
- **User data.** `storeUserData` calls made at the same moment are one read and one write of the user's tab, and writes to one tab never overlap. Autosave starts all its writes together.
- **Tab reads.** `getData`'s whole-tab read waits one turn in a queue per spreadsheet. It then goes out with every other tab asked for at the same moment, as one `values.batchGet` of up to 40 tabs. If one tab name is bad, the batch falls back to single reads, so only that caller gets the error. Each tab keeps its own cache entry, pending call and invalidation; the queue changes only the request. Code that reads tabs one at a time calls `Database.prefetch(tableId, tabNames)` first: `getAllInventoryData`, `extractItemsFromMultipleShows`, `extractAllItemsForShow` and `getItemInfo`. A stale saved result prefetches the tabs in its saved source list before it is recomputed. Fresh reads (verified writes, locks, the Caching and Analytics tabs) bypass the queue.
- **Prefixes.** The prefix `database:getData:"TABLE_ID","TAB_NAME"` is also the cache key of the tab's unmapped read. Every mapped read of a tab is computed from that read, so a tab costs one sheet read however many mappings read it.

## Spreadsheet watch

Set up at the bottom of `database.js` (`watchSpreadsheets`) and run by the poller (`caching.js`). Drive's `modifiedTime` covers a whole spreadsheet, not a tab. Each poll compares it with the value the previous poll saw, never with this computer's clock. A late `modifiedTime` only delays detection.

| Table | A change means | While Drive can't confirm it |
| --- | --- | --- |
| PROD_SCHED | Edited by hand, without stamps: every cached read of it is invalidated, and the stores built on its full rows reload. Quantity analysis reads only the date and identity columns, through early cutoff, so it reruns only for the shows and date windows a change affects (incremental-invalidation-plan.md). | Reads older than 4 minutes are invalidated. |
| PACK_LISTS | The stamps name the tab. A change that no stamp of the table accounts for is checked again at the next poll. If still unaccounted for, the table's older cached reads are invalidated (`[CacheWatch] … changed with no stamp` in the console). | Reads older than 30 minutes are invalidated. |
| INVENTORY | As PACK_LISTS. | Nothing is invalidated. |
| CACHE | Holds the stamps: a change means the Caching tab may hold new stamps. | Nothing is invalidated. |

Whatever the watch invalidates reaches the stores built on it, as a stamp does: each reloads, or is evicted if it is little used (`handleInvalidation`). A store that shows data is never left on a read that may be out of date.

- **Accounting for a change.** A stamp accounts for a change when its timestamp is no more than 60 seconds older than the change. This allows for other computers' clocks. A missed stamp can therefore go unnoticed when another stamped write to the same spreadsheet lands within a minute of it.
- **Blind spots.** `modifiedTime` doesn't move when values change through `IMPORTRANGE`, a Google Form, or volatile formulas such as `NOW()`.
- **Permissions.** Reading `modifiedTime` uses the `https://www.googleapis.com/auth/drive` scope the app already requests, through Drive API v3 `files.get`.
- **Other sources.** A source that isn't a spreadsheet is watched by the same poller through `watchSource` (`caching.js`). Its check gets the cached reads under its key prefix and names the ones that changed, which are invalidated, and the stores reload. It runs only while some read is cached, at most every `minIntervalMs` (a forced poll runs it). A check that fails confirms nothing: reads unconfirmed for `unconfirmedMs` are invalidated.
- **Dropbox watch.** `DropboxUtils.listFolder` results stay cached until Dropbox's change list reaches them (bottom of `dropbox-utils.js`). The session's first listing asks the sign-in service for a cursor, taken before the listing. At most once a minute, the poller asks `dropbox_changes` what changed since. A folder's listing changes when an entry in it changes, a recursive listing when an entry below it does, and either when it or a folder above it is deleted or added (which also finds a folder that was missing). When the service answers `reset`, or a look fails with an answer, every listing is read again. While the look can't be made, listings are invalidated after 5 minutes. File links are never cached. See "Dropbox" in [auth-audit-findings.md](auth-audit-findings.md).

## Connection

`networkState.js` (no imports, so any layer reads it) says how the connection to Google stands. Every Google request attempt in `withExponentialBackoff` reports how long it took and whether anything answered, Dropbox requests to the sign-in service included.

| Status | When | What changes |
| --- | --- | --- |
| online | Requests are answered. | Nothing. |
| slow | The fastest of the last 5 answers took over 4 s, a request has waited over 15 s, or the browser reports 2G. | The banner says so. The poller checks every 3 minutes. Only essential analysis runs, and thumbnails wait (`essentialAnalysisOnly()`). Persisted results aren't written. The request queue keeps its last slot for saves. |
| unreachable | 2 requests in a row got no answer, though the browser says it is online (Wi-Fi without internet, a sign-in portal, a dropped VPN). | `isOffline`: as offline. A probe (an opaque HEAD to the Sheets API: no sign-in, no quota) asks again every 15 s, when the tab shows, and on the banner's Try again. Any answer reconnects. |
| offline | The browser says it has no network. | `isOffline`: cached data stays (invalidations wait and run on reconnecting). Background reloads, autosave to the sheet and instant edits wait. Autosave backups go to localStorage (`tse_backup:<email>:<store key>`). |

- **No answer.** A failed fetch (a `TypeError` with one of the browsers' fetch messages), the API library's code -1 and a timeout (90 s; none for uploads) are all `classifyError` 'network'. Any other `TypeError` is a bug in the code: 'other', thrown at once without a retry, and never counted toward unreachable. A request with no answer is retried once with backoff, unless Google is already unreachable or the request may have landed and must not run twice. Those pass `{ once: true }`: appends, row deletes, the truncate after a whole-tab write, tab copies, new tabs and uploads.
- **Not cached.** A cached method's result isn't stored when any request went unanswered while it ran (`networkState.noAnswers`). Code that turns a failed read into an empty answer would otherwise cache that answer, since sheet data never expires. `getLocksData` rethrows instead: an empty answer would read as "nothing is locked".
- **Edits wait, never revert.** Instant edits stay queued and are written on reconnecting (`cellEdits.js`). A lock request with no answer keeps the edit and asks again once connected (`editLock.js`). A save with no answer keeps its edits; its error clears on reconnecting, and the store isn't flagged as changed elsewhere. A reload with no answer keeps the rows already loaded.
- **A blocked change is not an outage.** Cached values are frozen (`CacheManager.set`), so code that changes one throws where it does (`classifyError` 'integrity'), and the value stays as read. It is never retried, never held for the connection and never shown as "Can't reach Google". `reportIntegrityError` announces it once, and the app banner offers Refresh Now: it backs up unsaved table edits and reloads the page, which drops every cache. While Google is unreachable the button waits for the connection, because a reload without one would leave a blank page. One inside a write (a mutation-list method, a store save, a lock) turns data writes off until the refresh (`assertAppCurrent`: `DATA_INTEGRITY`); bookkeeping writes such as backups still run. A lock request that hits one keeps the edit unsaved for the refresh. An instant edit is reverted, as it is for an out-of-date session, with the reason in its message: instant edits have no backup to carry them through a reload.
- **Backups in the browser.** Besides the outage, a backup goes to localStorage when the tab closes (`pagehide`) with edits the sheet's backup doesn't hold, and when a backup write fails. Restoring takes the newer of the browser's and the sheet's backup. A backup to the sheet, a save or a discard removes it.
- **Trying it locally.** `FakeGoogleSheetsService.network` takes the fake Google away (`down: true`) or slows it (`latencyMs`).

## Persisted results (the Analytics tab)

Some cached API results take long enough to compute that a new session should start from the last saved copy. A method opts in through `wrapMethods`' last argument, `persistentMethods` (see the bottom of `api.js`). The persisted methods are `getInventoryShortageAlerts`, `getItemThumbnails` (item thumbnails for report pages; it reads every inventory tab), and `getInventoryProjection` with `getInventoryProjectionBasis` and `getInventoryProjectionMonths` (the inventory projection report: the items likely to run short, one entry per category and selected proposal; what the projection learned from, and its months in words, one each per category; the model is in `utils/inventory-projection.js`), and `getExpectedWork` (the expected work report: hours by work category and month, from the same shows, `getProjectionShows`, less the work the schedule's Elev, Panels and Setups boxes mark done, read through the cutoff method `ProductionUtils.getShowWorkDone`; one entry for whole months and one from today, which the report reads when its date filter starts today: this month then leaves out the work of shows already shipped and carries in the work behind schedule; the model is in `utils/work-projection.js`).

## Tab location and layout

Spreadsheet `CACHE`, tab `Analytics`. Row 1 holds the headers; each later row holds one saved result.

| A (Key)                            | B (SavedAt)                | C (Sources)                                         | D (Value)               | E (Version)            |
| ---------------------------------- | -------------------------- | --------------------------------------------------- | ----------------------- | ---------------------- |
| `api:getInventoryShortageAlerts:` | `2026-11-04T16:19:54.842Z` | `["database:getData:\"CACHE\",\"Preferences\",…"]` | `[{"itemId":"CAB-004"…}]` | `2026-11-06T15:05:52Z` |

- **Key:** the method's cache key, from `generateCacheKey`.
- **SavedAt:** an ISO timestamp, written like the Caching tab's. This is when the oldest source read was filled, which can be earlier than the save itself.
- **Sources:** a JSON list of the leaf cache keys the result was computed from, gathered from the recorded dependency chain (`collectSourceKeys`). Only keys a stamp can name are kept (the store's `sourcePrefixes`: `database:` reads and the `app_utils:` sources, the clock and the locks). Pure cached leaves such as `findBestProjectIdentifierMatch` are left out: their keys embed every show name and can never mark the row stale.
- **Value:** the result as JSON. A row is written only if every cell stays under the 50,000-character Sheets cell limit; otherwise the save is skipped with a console warning.
- **Version:** the deploy that saved the row (`version.json` as the session loaded it, `loadedAppVersion` in `caching.js`). A session that doesn't know its version neither saves nor restores. Saving into a tab whose header row lacks the column writes the header first.

Reads and writes use `GoogleSheetsService` directly, in `application-utils.js` (`setPersistentStore`), the same way as the Caching tab. Saving a result therefore never invalidates cached reads. If the tab is missing, restores and saves fail quietly (with a console warning) and results are computed as before.

## Rules

- **Saving.** Every computation of a persisted method writes its row, after the result is cached in memory. The write isn't awaited.
- **Restoring.** Only the first cache miss of a session (or after `clearCache`) reads the row. The row is used only if it was saved by this session's deploy (a new deploy may change a result's shape, so each deploy computes its persisted results once), and no source has a newer timestamp than `SavedAt`. A source is checked against every Caching tab key it starts with, and `app_utils:getToday:` is checked against local midnight. When a row is restored, its sources are linked back as dependencies and marked as filled at `SavedAt`. From then on, a local save or a timestamp the poller picks up invalidates the restored value exactly as if it had been computed in this session.
- **Stale rows** are never deleted. A stale row is ignored on read and overwritten by the next computation.
- **Allowed sources.** A persisted method's result must be JSON, and it may depend only on `Database` reads and `ApplicationUtils.getToday`, since only those are checked on restore. In memory, persisted results never expire; only their sources invalidate them.
- **Self-stamped writes.** `writeCacheTimestamp` adds one second to every stamp, so a result computed in the second after a source was saved is seen as stale by the next session. That costs one extra computation and never restores stale data.

## Today and the date rollover

`helpers.js` is the one source of "now" (`currentDate`, `todayISOString`, `startOfTodayMs`, `offsetToISO`), and it uses the browser's local calendar. Cached functions whose results depend on today read it with `deps.call(ApplicationUtils.getToday)`. `checkDateRollover` runs every minute; when the local date changes, it invalidates `getToday`. The invalidation cascades to every result computed from today, and their reactive stores reload. Tests pin the date with `setTestToday`.

The UI follows the same rollover. An inventory read takes its reference date as an ISO date or as a day offset from today (`0` is today), which `InventoryUtils` resolves through `getToday`; a page that wants today's quantities passes `0`, so its store key holds no date and the store reloads at the rollover. A comparison with today in a component calls `today()` (`reactiveStores.js`): a reactive date read from `Requests.getToday` and read again when the rollover invalidates it. Pure helpers (`getDateColorClass`, `colorFor`, `rowsToCards`) take today as an argument from the component. The schedule filter (`ScheduleFilterSelect`) passes its window on as given (`filterWindow`): its `startDate` and `endDate` are ISO dates or day offsets, never offsets turned into dates. The reports send them to the API; the item timeline, the expected work and the date range card count them from `today()` in a computed. One-time defaults, such as a filter's first date, keep `todayISOString()`, so a value the user may have chosen never moves at midnight.

## Schedule dates and the year boundary

Every Schedule date but S. Start is read through `scheduleRowDate(row, column)` (`data_management/utils/ship-date.js`). An M/D date takes the Year column; the date then goes through `alignYear` (`helpers.js`), which moves it a year toward S. Start when it is more than nine months away, in either direction. The ship estimate, the return date, `normalizeEndDate` and the date filters' generic columns all use it. S. Start is read as written.

Both directions matter. A December ship date for a January show (M/D with the show's Year) moves back. Sheets fills in the year a date is typed in, so "1/7" typed in November 2026 for a January 2027 show is stored as 1/7/2026 and moves forward. Tests: YEAR BOUNDARY DATES.

## Shortage alerts

- **Preference.** `InventoryShortageAlertDays` sets how many days ahead the alerts look. Missing or `0` turns the alerts off.
- **What's checked.** `getInventoryShortageAlerts` runs the item shortage report on shows dated from today through that many days ahead, and keeps the periods where an item's minimum quantity drops below 0.
- **Where the alerts show** (`application/utils/shortageAlerts.js`):
  - an app banner that links to the report;
  - a "Short N" card on the item number, in the inventory overview and the category tables;
  - an "N short" card on each affected category card, which opens the report filtered to that category.

## Item variants

- **Matching** (`resolveItemVariant`, `helpers.js`). A standard item number plus one letter, in either case (`CAB-004b`), counts as its base item when the variant isn't an item, the base is, and no item in the tab is a letter variant of the base. Tabs with nonstandard item numbers (InventoryCustomItemNumbers) don't use variants: their item numbers match only whole, longest first, so `X-1b` matches neither `X-1` nor a later row. Only a variant-shaped item number reads its inventory tab during extraction, so other extractions don't depend on inventory edits.
- **Declaring** (`parseItemVariants`). The base item's inventory description declares variants on lines in the pack list format, `(3) CAB-004b with larger top`. The count is optional, and the base QTY includes the variants. A variant's description is the other lines followed by its line's text.
- **Where variants show:**
  - Description matching compares a variant line with its variant's description and a base line with the base description. A variant the description doesn't declare gets an "Undeclared variant" card in place of the mismatch alert.
  - The pack list's variant check (`checkVariantLevel`) compares the demand of this and the overlapping shows with the declared count. Counts and QTY are read as of the show's ship date. A shortage is red. A base line whose unmodified pieces (QTY less the variant counts) run short gets a soft orange card.
  - The inventory description cell shows a card per declared variant (`itemVariantCards`). Its hover text and modal show the variant's description. A family with a real letter variant item (`itemVariantFamilies`) gets one red "Variants off" card instead, since its variant lines don't count.
