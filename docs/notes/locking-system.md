# Edit Locks

One user edits a sheet tab at a time. The lock is taken behind the first edit and released when the tab is saved or discarded.

## Storage

`CACHE` spreadsheet, `Locks` tab, a grid:

| A (`Lock Key`) | B… (one column per user email) |
| --- | --- |
| `PACK_LISTS:ATSC 2025 NAB` | `2026-11-20T15:04:11.000Z\|<deviceId>` |

- A row per lock key (`<SPREADSHEET>:<tab>`), a column per user, added as needed. A cell holds the time the user took the lock and the device that holds it; blank or `0` means not held.
- When several users hold a cell for one key, the oldest timestamp wins (`getOldestActiveLock`).
- Proposals lock under `INVENTORY_PROPOSALS:<name>` (`PROPOSAL_LOCK_NAMESPACE`).

## Data layer (`application-utils.js`)

- `getLocksData` reads the grid. It is cached, so it is frozen, and it is kept current like sheet data: every lock change stamps `app_utils:getLocksData` in the Caching tab, and the poller always re-reads it on a lock stamp. A read with no answer throws rather than returning "nothing locked".
- `lockSheet(spreadsheet, tab, user, deviceId)` and `unlockSheet` write one cell. A session's lock writes run one at a time (two new keys at once would claim the same row).
- `forceUnlockSheet` (the hamburger menu's force unlock) and `releaseAllUserLocks`.
- `Requests.getSheetLock`, `getPacklistLock`, `getInventoryLock` read one key; card grids show them through analysis configs ("Locked for edit by …").

## Pages (`editLock.js`)

`editLockMixin`'s header comment is the contract: the page provides `editArea`, `lockNamespace`, `lockKey`, `activeStore` and `isDirty`, and may provide `editBlocked` and `editSubject`. Who may edit at all is edit access (see "Who may edit" in [views-and-renderers-plan.md](views-and-renderers-plan.md)); the lock decides who edits now.

- **One gate.** `allowEdit` is edit access, a checked and free lock, and no `editBlocked`. It drives the table's edit mode and the page's edit buttons. `editBanner` says why the page is read-only (view only, locked by someone, open on another device); pages add it to their banners.

- **Edit through `editWithLock(apply, { action, undo })`.** It records the undo step, applies the change at once and takes the lock in the background. If someone else holds the lock it puts back every unsaved edit (the store's loaded rows: without the lock none could be saved), drops the undo step and, with `action`, says who holds it. Never wait on `acquireLockForEdit()` before an edit.
- **Devices.** A lock names the browser profile that holds it (`getDeviceId`, kept in localStorage). The same user on another device sees a "Claim this device" banner (`lockedBySelf`, `claimLock`) instead of a silent takeover, since that session may have unsaved edits.
- **On open**, `checkLockStatus` shows another user's lock at once, and releases this user's own stale lock once the store has loaded and holds no edits.
- **During an outage** a lock request with no answer keeps the edit and asks again once connected.
- **Outside a page** (adding to or committing a proposal), `acquireSheetLock` refuses when anyone else, or this user on another device, holds the lock. A modal that edits a whole shared tab (page notes, preferences) holds the lock while open through `modalLockMixin`.
