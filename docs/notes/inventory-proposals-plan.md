# Inventory Proposals

Proposals let users collect proposed inventory changes ("buy 8 more chairs, rename this table") without touching real inventory, review them on a dedicated page, and commit them later through the normal inventory save.

---

## Decisions

| Decision | Choice |
|---|---|
| What an entry stores | A **change**, not a target. Quantity is a delta (`+8`, `-2`); purchasing needs "how many to buy". Description and notes store their new value. |
| Fields | All editable inventory fields: `quantity`, `description`, `notes`. |
| New items | Allowed. On **Update Proposal**, a confirm dialog says new items are created in inventory immediately at quantity 0; the proposal holds their quantity change. Cancel aborts. |
| Updating from a category page | Merge: each edited field overwrites that item's previous change for the field; untouched items stay. Creating a new proposal navigates to it. |
| Row label | `<Name> proposal`, no date. |
| Names | Unique ignoring case (across active and committed proposals), no renaming. Length: the `InventoryNoteMaxLength` preference minus `proposal: ` (25 → 15 characters). |
| After commit | Kept, immutable. Committed cards are styled gray and sorted after active ones. No management UI yet. |
| Commit safety | Two passes. Pass 1 locks every category (`acquireSheetLock`: refused when another user holds the lock, or this user does on another device) and applies the edits to each category's store; any lock failure undoes everything. Pass 2 saves every category and releases its lock. If any affected category has unsaved edits, the commit refuses and asks the user to save or discard them first. |
| Overlapping proposals | Allowed. An item can show several proposal rows; each has an info button that opens that proposal, where the item can be removed (×). |
| Projected quantity | On the proposal page, for a date picked in the table header: saved quantity + scheduled changes due by that date + this proposal's change. This is the **owned total**, not availability (no show usage subtracted). |

---

## Storage

`CACHE` spreadsheet → `InventoryProposals` tab (created on first write). No other system reads CACHE tabs it does not know, and the tab has no `EditHistory` column, so proposals never reach edit history, pending changes, or quantity analysis. Reports read them only on request: the proposal select of the inventory projection and the item shortage report (below).

One row per proposed item change:

| Column | Meaning |
|---|---|
| `Proposal` | Proposal name |
| `Category` | Inventory tab (e.g. `FURNITURE`) |
| `ItemNumber` | Item number in that tab |
| `Changes` | JSON `[{n, ne}]` — the same shape as scheduled changes. `quantity` ne is a signed delta; other fields are the new value. |
| `UpdatedBy` / `Updated` | Short user name / deciseconds since epoch |
| `CommittedBy` / `Committed` | Blank while active; set per row when that row's category was committed |
| `ArchivedBy` / `Archived` | Blank unless archived; set on every row of an archived proposal (added after launch: a tab without these columns reads them as blank, and the next write adds them) |

A proposal exists while it has at least one row. It is committed when all of its rows are committed (rows are marked per category, so a failed save can be retried without applying committed categories twice).

Text fields are applied as plain values; only `quantity` goes through `applyNeValue`, so a description such as `-5 ft pole` is never read as a delta.

---

## Flows

### Proposal from a category page

1. Save → the save dialog gains a **Proposal** button between Apply/Schedule and Cancel. The category table and the categories view's Save card open the same dialog (`openInventorySaveDialog` in `InventoryTable.js`), and steps 3–4 are one function (`sendEditsToProposal` in `inventoryProposals.js`).
2. Proposal mode lists active proposals and a new-name field; **Update Proposal** confirms. Date and note are not used.
3. If the edits include new rows: confirm, then save those rows to inventory at quantity 0 (note `proposal: <name>`).
4. Add the diff (vs. the saved rows) to the proposal the way the proposal page saves (`saveToProposal` in `inventoryProposals.js`): load the proposal's table store, refuse if it has unsaved edits, take the proposal lock (`INVENTORY_PROPOSALS:<name>`; refuse if someone else holds it, or this user does on another device), merge each item's changes into its row (one row per item, `ProposalUtils.mergeChanges`) or add a row, run the store's save, release the lock. New and existing proposals take the same path; every proposal write is a table save (`saveInventoryProposalTable`).
   Then reload the category store (dropping the edits), which releases the category lock.
5. New proposal → navigate to `inventory/proposals/<slug>`.

### Category table

Under each item, after scheduled-change rows: one row per active proposal entry, labeled `<Name> proposal`, showing the quantity change (`+8`) and any new description/notes, with an info button that opens that proposal.

### View Proposals

The inventory overview table and the category cards show a **View Proposals** button in their header area, always → `inventory/proposals`. (The page menus no longer have it.)

### Pages

- `inventory/proposals` — cards grid, one card per proposal (active first, committed gray at the end). An active proposal with unsaved edits (in this session's open store, or in the user's autosave backup) shows **Unsaved changes** and a green **Save** card, as category cards do. Save (`saveProposalEdits`) takes the proposal lock, saves the store and releases the lock (its page, which would release it, isn't open).
- `inventory/proposals/<slug>` — the proposal page. `<slug>` is the lowercase name with non-alphanumerics as `-`.

`InventoryContent` (which hosts both pages) registers the `proposals` route and one child route per proposal from the shared proposal list, so breadcrumbs and deep links work. A category tab named PROPOSALS would get no route of its own. The old `reports/inventory-proposals` path redirects here.

### Proposals in reports

A report applies a proposal through `ProposalSelect` (`components/interface/proposalSelect.js`): a **Select Proposal** select listing the active proposals (a selected one stays listed after it is committed or archived, and the empty choice then reads **No Proposal**). The choice is the page's `proposal` URL parameter, read with `selectedProposal(containerPath, currentPath)`, so links and dashboard cards keep it. Only active entries count: a committed proposal is already in stock.

- **Inventory projection** (`reports/inventory-projection`): with a proposal selected, a **Proposed** column shows each shortage after the proposal's quantity changes in that category (`ProposalUtils.quantityDeltas`, applied in `Requests.getInventoryProjection`).
- **Item shortages** (`reports/item-shortages`): with a proposal selected, a **Proposal** column after Min Qty shows the minimum with the proposal's quantity change for the item in its tab (`ProposalUtils.quantityDeltasByCategory`, added on the page's computed rows). The rows are still the current shortages: the Min Qty filter reads Min Qty, so an item a proposal would make short is not listed.

### Proposal page

One table: image (read-only, as on the overview table), Category, Item#, Current Qty, Change (green `+` / red `-`), Projected Qty, Description, Notes, and a trash button that marks the item for removal (saving removes it; CLAUDE.md "Deleting rows").

- **New Item** picks an item from inventory (`InventorySelectorModal`, shared with the pack list) and adds it with no change. One row per item: an item already in the proposal isn't added again (if it was marked for removal, adding it unmarks it), and saving keeps one entry per item.

- Projected date picker in the table's button bar (`card white`, "Projected on:"), defaulting to today.
- Editable with the standard lock (`INVENTORY_PROPOSALS:<name>`) and Save/Discard. Edited Description/Notes that match the current value drop that change; a zero quantity change drops it.
- **Commit** (disabled while dirty or committed) → the standard inventory save dialog, note required and prefilled `proposal: <name>`, date starting at the projected date, then the two-pass commit.
- Committed proposals are read-only with a banner.

### Proposal page menu

The inventory menu shows four more items on a proposal page (`ProposalMenuComponent` in `InventoryProposals.js`; nothing on other inventory pages). Duplicate and Split create a proposal through `createProposal` (`inventoryProposals.js`): under the new name's lock it reads the list again and refuses a taken name, since a save under an existing name would replace that proposal's items. Rows without changes save nothing, so a new proposal holds only the items with a change.

- **Duplicate Proposal** — a new proposal with this one's saved items and changes. Unsaved edits stay where they are. Works on committed proposals too (it proposes the same changes again).
- **Split Using Unsaved Changes** (only while the page has unsaved edits) — a new proposal of the unsaved edits, one item per item of the proposal (`ProposalUtils.splitRows`). The modal picks the direction:
  - *Unsaved changes are additions*: each edit goes in as made (+30 lowered to +20 → −10).
  - *Unsaved changes are subtractions* (default): what the edit took out goes in (+30 lowered to +20 → +10). An item marked for removal moves its whole change; an added item is reversed.
  - Text edits: the edited value (additions) or the value it replaced (subtractions).
  - An item without an unsaved edit gets no change (0), so it isn't stored. The source keeps its edits unsaved, so saving it afterwards commits them; the dialog afterwards offers to open the new proposal.
- **Merge With Another Proposal** (needs another active proposal) — this proposal's saved items are added to the chosen one as **unsaved** edits there (`mergeIntoProposal`): quantity changes add up, the source's text changes replace the target's, an item the target lacks is added, and an item marked for removal there is unmarked and takes the source's changes. The target's lock is taken first and kept (its page keeps it while it has edits); the target opens, and nothing is saved until the user saves or discards there. The source is unchanged.
- **Archive Proposal** (not while the page has unsaved edits) — after a confirm, marks every row of the proposal archived (`setInventoryProposalArchived` → `ProposalUtils.setArchived`) and returns to the proposals page. For now archiving only hides: archived proposals are left out of the proposals page, the save dialog's proposal list, merge targets, the reports' proposal select and the proposal rows under category items. Nothing in the proposal changes, its name stays taken (`validateName` still sees it), and a save to it keeps its rows archived (`replaceActiveEntries` carries the mark to new rows). Its page still opens from a link, with an "Archived" banner, and there the item reads **Unarchive Proposal**, which clears the mark.

---

## Code Map

| Area | File |
|---|---|
| Constants and all entry logic as pure helpers: names, slugs, diff, merge, replace (page save), mark committed, apply, projection, quantity changes by item, split and merge rows (`splitRows`, `mergeTableRow`) | `docs/js/data_management/utils/proposal-utils.js` |
| Read and write the tab | `docs/js/data_management/api.js`: `getInventoryProposals`, `getInventoryProposalTable`; the three mutations (table save, mark committed, archive) are one-line wrappers over `_updateProposalEntries(transform)` (read → pure helper → write) |
| Shared proposal store, routes, two-pass commit, create / split / merge, saving from the grid, unsaved checks | `docs/js/application/utils/inventoryProposals.js` |
| Save dialog, proposal rows | `docs/js/application/components/content/InventoryTable.js` |
| Menu item | `docs/js/application/components/content/InventoryContent.js` |
| Reports' proposal select (`ProposalSelect`, `selectedProposal`) | `docs/js/application/components/interface/proposalSelect.js`, used by `InventoryProjectionReport.js` and `InventoryItemReport.js` |
| Cards grid, proposal page and its menu items (with their name and merge modals) | `docs/js/application/components/content/InventoryProposals.js`, routed from `InventoryContent.js` |
| Note length | `InventoryNoteMaxLength` preference (CACHE/Preferences, integer, default 25): `resolveInventoryNoteMaxLength` in `metadata-utils.js`, `Requests.getInventoryNoteMaxLength` for saves, `getInventoryNoteMaxLength()` (reactive) for the UI |

---

## Follow-Ups

- Proposal management (rename, delete) if the list grows; a way to list archived proposals (today only a link reaches one).
- `applyNeValue` treats any `+digit`/`-digit` string as a delta for every field; scheduled description changes starting with a sign have the same issue proposals avoid.
