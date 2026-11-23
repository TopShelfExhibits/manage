# Incremental Invalidation Plan

**Status:** phases 1 and 2 and the first slice of 3b are done. 3a, the rest of 3b and phase 4 remain; questions 3–5 and 7–9 below need answers first.

## Goal

When data changes, recompute only what the change affects, and tell stores only about values
that actually changed. A store row whose inputs didn't change is never blanked, re-analyzed or
re-rendered. A store whose main data comes back identical is not reloaded.

Keep the API layer (`data_management/`) and the reactive stores (`application/utils/reactiveStores.js`)
separate, so the API layer can later move to a server. The contract between them stays one kind
of message: "cache key K (method + args) has a new value".

## Done

**Phase 1, targeted re-analysis.** Each analysis run records which rows produced which cache key. An analysis event re-runs only the rows behind that key (after a 150 ms debounce), keeping current values on screen; a result equal to the current one isn't written. An analysis gets its source value or the fields it names (`passFields`), never the whole row, so every key can be predicted. Tests: TARGETED ANALYSIS.

**Phase 2, cached values are frozen.** `CacheManager.set` deep-freezes every value (`FREEZE_CACHED_VALUES`); see "Cached values are frozen" in `CLAUDE.md`. Stores copy cached rows on load.

**Phase 3b, first slice: early cutoff for listed methods** (`EARLY_CUTOFF`, `cutoffMethods` in `wrapMethods`).

- When a cutoff key with dependents is invalidated, its dependents keep their values and nothing is announced (`_deferCascade`). After the current invalidation (so a save's `fillCache` lands first), the key is recomputed and its value's hash compared (`_verify`). Equal: done. Changed, failed or not kept: the held cascade runs and the key is announced. A key that changes again during verification is verified again; `cutoffSettled()` waits for verification (tests). A connection that drops during verification holds the cascade for the reconnect.
- **Applied to the schedule** (production-utils.js), so quantity analysis reads only the schedule's date and identity columns: `getScheduleDateRows` (a task-column edit stops here), `getShowDates(id)` (a date edit to another show stops here), `getOverlappingShowIds(filters)` (a change that moves no show in or out of a window stops here), and `getShowSquareFeet` (the Size column), `getShowWorkDone` (the Elev, Panels and Setups boxes), `getProjectShipDate`, `getProjectReturnDate`, `getTransshipSourceForShow`, `getTransshipDestinationsForShow`. `getScheduleDateMap(year)` is the lookup they share. `getOverlappingShows` and `getShowDetails` still return full rows for the pages.
- **Not covered:** stores built on full rows (the Schedule page) still reload and re-analyze on every hand edit (3a and 4). Persisted results restored from CACHE/Analytics link to the raw tab read, so the first hand edit after a restore recomputes them once. Sorting the schedule changes every id list, so windows rerun (show dates still cut off).
- **Tests:** EARLY CUTOFF (schedule behaviour, and 145 date filters giving the same ids on the date rows and the full rows), EARLY CUTOFF MECHANISM (synthetic chains), and the transship, name override and abbreviation tests in CACHE INVALIDATION. With `EARLY_CUTOFF = false` the transship test and the first two EARLY CUTOFF tests fail.

## Phase 3a: cutoff at the sources

When the poller (a stamp or a hand edit) or the date rollover invalidates a source, read the new value first and compare it with the old one, which is kept (frozen) until the new read arrives. Only a source whose value changed runs the cascade.

- **Cost:** none extra; the stores' reloads read those tabs anyway, batched per spreadsheet.
- **Effect:** a hand edit in one Production Schedule tab reloads only stores built on that tab; a stamp from another session that wrote identical data is ignored.
- **Scope:** the source keys `collectSourceKeys` names (raw tab reads, `getTabs`, `getToday`), and only invalidations from outside. A local save keeps today's path (invalidate, then `fillCache`).
- **Size:** small to medium; ships on its own.

## Phase 3b: cutoff through the graph

Widen the first slice from listed methods to every key.

**Compare lazily.** Cached values are frozen, so a stale value is exactly what was computed. Keep the old value of a key marked stale and compare it with the recomputed one only when the key is verified, by a structural equality that stops at the first difference (identical objects compare equal at once), instead of hashing every value as it is cached. Moving the first slice to this comparison is the first step, after which `valueHashes` goes.

1. **Mark, don't delete.** A changed source marks its transitive dependents stale (keep dependency records, don't announce) and keeps their values.
2. **Verify bottom-up.** Recompute the direct dependents of what changed and compare; stop where a value comes out the same. A dependent with several dependencies recomputes once, after all are verified. Generations (`_changedSince`) guard every step.
3. **Announce changes only.**
4. **Dependencies are replaced, not cleared,** on every recompute.
5. **Reverse index** (dependency → dependents), replacing the full scan in `invalidate` and `expire`.
6. **Who verifies:** keys with a live store subscriber right away; others on their next read (question 5).
7. **Persisted results** compare like any other value.
8. **Contracts to restate:** the ordering rules in `invalidate`'s comment block, the poller's use of `filled`/`filledAt` (it becomes "verified at"), the stamp ordering in `stampDataChange`, and `fillCache`'s "a read still in flight keeps its result" rule.
9. **Outages:** a change found while Google is unreachable cascades through `invalidate`, which holds it for the reconnect.

## Phase 4: row matching on main-data reloads

When a store's main data does change, match rows instead of replacing them, with `EditHistoryUtils.matchRows` (metadata-utils.js, the row identity contract in metadata-implementation.md): `EditHistory.i` first, then identical content, then most equal fields between matched neighbours. Production Schedule rows (no history column) match by content.

- Matched unchanged rows keep their objects and analysis; matched changed rows update in place and re-analyze; new rows are added, missing ones removed; order follows the new data by moves.
- Stores with unsaved edits keep today's behaviour: flag the conflict and don't reload.

## Testing approach

- Edit one cell of one tab through the FakeGoogle fault hooks and the fake `modifiedTime`, then assert which `api:` keys emitted and which store rows were written.
- Assert no event for unchanged values: an edit to another tab, a rewrite of the same value, a stamp for identical data, a date rollover that changes no result.
- Counters (events emitted, functions rerun, rows written) on localhost, shared with the cache-usage metric in notes.md.
- For 3b, seeded random edit sequences must leave every cached value equal to a from-scratch recompute.

## Questions

3. **Ship 3a first?** It handles the Production Schedule hand-edit case alone, at low risk.
4. **Silent expiry:** unconfirmed reads expire silently, so stores keep showing their data until something else reloads them. With old values kept, a refill that comes back different could announce it. Should it?
5. **Unwatched keys:** is it OK that keys no store watches stay stale until their next read?
7. **Lock listener:** sheetLockMixin re-checks locks on `api:getSheetLock` events. Under 3b it would hear only real changes. Does anything rely on the event firing for an unchanged lock?
8. **Server shape:** should change events for a future server carry only the key (the client asks again), or the new value too? The plan assumes key-only.
9. **Undo history:** a matched reload changes rows in place under the undo system, which holds row references. For editable stores with no unsaved edits, should a reload clear the undo history, as a full reload does today?

## Order and size

| Phase | Work | Risk |
|---|---|---|
| 3a | Small to medium | Low; sources only |
| 3b | Large | Medium; behind `EARLY_CUTOFF`, with randomized tests |
| 4 | Medium | Medium; touches undo and editable stores |

Phase 4 is independent and could run alongside 3a.
