# Views System

Every table, calendar, card grid and chart draws a **view**: plain data that says which fields show, where, in what colour, at what size, and how the row's primary action is triggered. Pages own the data, the domain logic, the edit mode and the actions. Renderers only draw a resolved view.

- **Engine** (pure, tested): `js/application/utils/views/`: `resolveView.js` (`resolveView`, `resolveAction`, patterns, variants, patches), `cardsAdapter.js`, `chartAdapter.js`, `buckets.js`, `fieldFormat.js` (`formatValue`, `escapeHtml`), `viewColor.js`, `searchMatch.js`, `decorations.js`; `utils/useContainerSize.js`.
- **Components:** `dataViewComponent.js` (`DataView`), `viewSelectComponent.js`, `contentHeaderComponent.js`, `rowDetailsComponent.js`, `cells.js` (the cell registry), the renderers `tableComponent.js`, `calendarComponent.js`, `cardsComponent.js`, `chartComponent.js`.
- **Data layer:** `abstraction/scheduleFields.js` (Schedule fields shared by pages), `instant-write-utils.js` (`writeCellsVerified`, `saveShowNote`), `utils/checkbox-values.js`, `utils/column-types.js`, `utils/instant-write-config.js`.

## Principle: page or view?

- **New page:** content different in purpose (its own analysis, endpoints or actions). Example: the design queue is its own page under Schedule.
- **New view:** a different visualization of the same data for the same purpose. Example: the Schedule table and calendar.

## Principle: data or view?

Every property has one home. When adding one, put it where its question is answered:

| Question | Home | Examples |
| --- | --- | --- |
| What is this value, and may it be written? | **Field** (page code, the data layer, preferences such as `ColumnTypes` and `InstantWriteTables`) | `key`, `label` (the field's name), `type`, `format`, `editable`, a select's `options` (allowed values) and `optionList` (list name) |
| Which columns show, in what order, and how do they look and behave? | **View** (`columns`, `sortable`, `style`, …; a registry may share `style` and `sortable` with all its views) | header text and icons (`style.label`, `labelHtml`, `title`), widths, fonts, colours, sortability, which cell draws a value (`style.cell`, `cellOptions`), column span |
| What does a row's data say? | **Derived field** computed by the page, holding a data state | `_unattached: true`, `_status` |
| What colour or style does that state get? | **View colour rule** | `rowColor: { field: '_unattached', rule: 'checked:red', fallback: 'gray' }` |

- A field never carries presentation. `resolveView` ignores presentation properties on fields, with a dev warning, so drift shows up on localhost.
- A view never decides data: types, write permission and allowed values come from fields.
- Cells that follow the data need no view setting: a `checkbox`, `select` or `thumbnail` field gets its type's cell (read-only ones render disabled), and an editable field without a cell gets the text editor. A view names a cell only for a display choice (`itemId`, the page's `slot`, `external-edit`).
- Presentation that comes from data at runtime (the assignee colours in a preference, a dynamic column's header) enters through the page as a view patch or the page's computed registry, never as field properties.
- Derived fields live on computed copies of the rows and never reach store save paths.

## Architecture

```
 Page component — data, domain logic, actions, edit mode
 ├─ rows     ← store data + derived fields (computed copy; never written to store.data)
 ├─ fields   ← FieldDef[]: what each key IS (label, type, format, editable, options)
 ├─ editMode ← 'none' | 'batch' | 'instant'  (page data, never view data)
 ├─ registry ← page view registry (a const in the page): views, shared style and sortable, default, theme
 └─ hooks    ← action · decorations · bucketDecorations · commitCells (instant mode)
        │
        ▼
 <DataView>  — the only producer of renderer presentation input
 ├─ viewId   ← ?view= (fallback ?layout=) → registry default; no URL (modal) → default
 ├─ size     ← useContainerSize() → 'wide' | 'medium' | 'narrow'
 ├─ patches  ← optional, from the component
 ├─ resolved ← resolveView(fields, view, { size, print, patches, editMode })
 ├─ action   ← resolveAction(hooks.action, resolved, editMode)
 └─ renderer ← resolved.layout
        ▼
 TableComponent · CalendarComponent · CardsComponent · ChartComponent   (draw only)
```

Renderers take `resolved`, `data`, `action` and the decorations, plus individual state props (`isLoading`, `error`, …). Cards build their cards with the adapter themselves. `PacklistTable` resolves its views directly, without `DataView`, because it resolves once for all its crates.

## Fields

```js
/** @typedef {Object} FieldDef           what the data is
 * @property {string}   key
 * @property {string}   [label]         the field's human name (headers, cards, details, sort menus)
 * @property {string}   [type]          'item', 'date', 'number', 'checkbox', 'select', 'thumbnail', …
 * @property {'date'|'currency'|'number'|'multiline'|string} [format]
 * @property {boolean}  [editable]
 * @property {string[]} [options]       select: the allowed values (the page supplies them)
 * @property {string}   [optionList]    select: the option list ColumnTypes names
 */
```

Renderers read `resolved.fields` / `resolved.fieldMap`: each field with the view's presentation merged in. Pages never build presented fields themselves.

Columns without data stay as bare fields (`key` + `label`) with their presentation in the view. The one left is the Schedule `packlist` column (see Later).

## Views

```js
/**
 * @typedef {string|string[]} Line      one key, or keys shown inline on one line
 * @typedef {string|Line[]}   Slot      one key, or a stack of lines (top → bottom)
 *
 * @typedef {Object} ViewDef
 * @property {string}  id                 stable, never renamed
 * @property {string}  name
 * @property {string}  [icon]
 * @property {'table'|'calendar'|'cards'|'chart'} layout
 * @property {string}  [theme]            header/footer/button colour; defaults to registry.theme
 * @property {string}  [className]        structural CSS hook (e.g. 'packlist-table'); never colour
 * @property {boolean} [fullWidth]        the page container drops its max-width
 *
 * @property {Slot[]}  [columns]          shown, in order
 * @property {string[]|'rest'} [details='rest']  'rest' = every field not listed elsewhere
 * @property {string[]|'rest'} [hidden]          never shown, never searched
 * @property {Array<{key:string, direction:'asc'|'desc'}>} [sort]
 * @property {string[]} [sortable]        keys (or patterns) the user can sort by
 * @property {'button'|'row'} [action='button']   how the primary action is triggered
 *
 * @property {Object<string,{ width?, font?, color?, columnColor?, label?, labelHtml?, title?,
 *           cell?, cellOptions?, colspan? }>} [style]   keyed by field key or pattern
 * @property {{ field:string, rule:string, fallback?:string }} [rowColor]
 *
 * @property {{ sticky?: {start?:string[], end?:string[]}, hideRowsOnSearch?: boolean }} [table]
 * @property {{ start, end, weekStart?, yearColumn?, chip:Line[], actions?:string[] }} [calendar]
 * @property {{ bucketBy?:string, card:Line[], footer?:Line[], hideOnSearch?:boolean }} [cards]
 * @property {{ x?, bucket?:{by, unit?:'day'|'month'|'year', until?}, series, type?:'line'|'bar',
 *           dashed?, yLabel?, y2Label?, stepped? }} [chart]
 *
 * @property {{ medium?: Partial<ViewDef>, narrow?: Partial<ViewDef>, print?: Partial<ViewDef> }} [variants]
 */
```

- **Key patterns:** a trailing `*` (`'show_*'`) works in every key list and in `style` keys; exact keys override patterns.
- **Variants:** `medium` applies at medium and narrow sizes, `narrow` on top of it at narrow size, `print` last. Objects merge deeply, arrays replace.
- **Registry defaults:** a registry's `style` and `sortable` apply to all its views; a view's own entries win.
- **Colour rules** (data only): `'auto'` (`getAutoColorClass`), `'value'` (the value is the class), `'checked:<class>'`, `'sign:<pos>:<neg>'`, `'differs:<key>:<class>'`, or a literal class. Logic becomes a derived field holding a state, which the view maps to a colour.
- **Validation:** dev warnings, never throws. Unknown keys are ignored; the first tier wins on duplicates; at most one of `details` and `hidden` is `'rest'`; editable fields inside a stack render read-only; a calendar missing its start or end field, or a chart without its x field or series, falls back to the default view; `action: 'row'` on an editable table falls back to `'button'`.
- **Single-view registries** have no switcher. Modal tables are single-view and have no URL.

## Visibility tiers and search

| Tier | Table | Calendar | Cards | Searched |
| --- | --- | --- | --- | --- |
| shown | column / stack line | chip line | card line | yes, highlighted |
| details | expand | modal | modal | yes; the action button glows, or the row gets `details-match` |
| hidden | not rendered | not rendered | not rendered | no |

`AppData`, `EditHistory` and `MetaData` are always hidden.

- **One matcher:** `matchRow(row, { shown, details }, words)` (AND across words), used by every renderer.
- **Minimum term length 2:** shorter words are dropped before matching and highlighting. With none left, search is inactive.
- **Broad-search abort:** over 100 rows with more than 80% matching, the search is ignored (no filter, highlight or glow) and the match counter shows `∞`. `matchRows` counts before any highlighting and stops early. `SEARCH_LIMITS` in `searchMatch.js` is the one app-wide setting.
- **Navigation carries `searchTerm`**, and the destination applies the same rules. Details fields stay searchable when the action navigates away; the destination must show them.
- **Bucket cards** search their member rows; matched member fields are listed on the card.

## Cards, buckets and charts

- `rowsToCards(rows, resolved, hooks)` gives one card per row; `bucketRowsToCards` one per distinct `row[cards.bucketBy]`, with `bucketKeys` seeding empty buckets and `bucketDecorations` supplying autosave, lock, Save, the shortage card and a red Untracked card on inventory categories that quantity analysis skips (the Skip Quantity Analysis and Omit Quantity Column inventory parameters; `categoryUntrackedCards`). `card[0]` is the title, other lines the content, `footer` the footer; values pass through `formatValue` and are escaped. `rowColor` colours the card. Bucket cards have no details; their action is the page's navigation.
- **Buckets** (`buckets.js`): `bucketRows(rows, by, { unit, until, keys })` groups by value or by a date's day, month or year (gaps filled; `until` puts a row in every bucket it spans). `aggregate(buckets, { count | sum | last })`. Unrelated to pack list row groups (`MetaData`).
- **Charts** (`chartComponent.js`, Chart.js `js/vendor/chart.umd.min.js` v4.5.1, loaded on the first chart): `rowsToChart` gives labels and series. A series is a key (patterns allowed) or `{ count: true } | { sum } | { last } | { value }` with its own label, colour, dashing and axis (`'right'` adds a second scale). Charts have the shared header, but no search, sort or row action. Used by the expected work report, the schedule (shows and square feet by ship month) and the item timeline.

## Calendar

`calendar.start/end/weekStart/yearColumn`, and `calendar.chip` lines. Values pass through `formatValue`; field colour renders as a badge, `rowColor` colours the chip. With `action: 'button'` the action button sits at the chip end; with `'row'` the chip body is the trigger. The calendar skips table group-master rows, so one row set serves both views.

## The primary action

Every row has at most one primary action. The page says what it is, the view how it is triggered.

```js
/** @typedef {Object} ActionDef            DataView prop `action`; exactly one of `to` and `run`
 *  @property {(row) => string} [to]       navigation path; DataView adds the current searchTerm
 *  @property {(row) => void}   [run]      in-place action (select, add)
 *  @property {string} [label]  [icon]  [headerIcon]  [title]
 *  @property {(row) => boolean} [disabled]
 */
```

`resolveAction` picks the page action, else details (tables expand inline; calendar and cards open `RowDetailsModal`), else none.

| Trigger | Table | Calendar | Cards |
| --- | --- | --- | --- |
| `'button'` (default) | one button in the trailing sticky cell | button at the chip end | button in the card footer |
| `'row'` | whole row (hover, `tabindex`, Enter/Space) | chip body | whole card |

- **In a column:** `style[key].cell = 'action'` draws the action as that value's button (the shortage report's Item# buttons); the renderer then draws no separate button.
- **Row-trigger guards:** clicks inside interactive elements, with text selected, or in clipboard or drag mode are ignored. Editable data never gets a row trigger.
- A `run` action hides details fields (dev warning): move them to shown or hidden.
- **`RowDetailsModal`**: the details grid (through the cell pipeline), then `#row-details` (passed as a function prop, since modals render in the root app), then row-level decorations. Table-only: `#row-detail-rows` (column-aligned rows, used by InventoryTable).

## Colour and theme

- **Theme** colours the header, footer and buttons only. Table bodies have no background unless the view colours rows, columns or cells. `className` is structural, never colour.
- **Precedence:** state classes (selected, unsaved, pending/failed, marked for deletion, search, drop target, analyzing) > cell colour > column colour > row colour.
- Table: row colour on `<tr>`, column colour on `<col>`, cell colour on the cell. Calendar and cards: row colour on the chip or card, cell colour as a badge.
- Colour is per view: the timeline calendar colours rows, its table doesn't.

## Sizes

Three tiers, measured on the container (`useContainerSize()`, CSS `@container`) for content, and on the viewport (`viewportChrome`, CSS `@media`) for app chrome.

| Tier | Container width | Typical container |
| --- | --- | --- |
| `wide` | ≥ 1000px | full page on a monitor, `page` modal |
| `medium` | 600–999px | portrait tablet, a 2–3 cell dashboard card, `wide` modal |
| `narrow` | < 600px | phone, a one-cell card or miniature (360px), `card` modal |

- Structural changes use `variants.medium` / `variants.narrow`; visual changes (`hide-when-narrow`, `hide-when-medium`, fonts) use CSS. JS and CSS use the same thresholds.
- `.container` has no padding, so a page or card measures its full width; `.modal > .content` widths add their padding back.
- **Compact chrome** (50px navbar, smaller padding) below 1024px wide or 500px tall. The thresholds include the page gutter: narrow below `calc(600px + 2 * 8px)`, wide from `calc(1000px + 2 * 12px)`.
- **Short viewport** (height < 500px): the nav turns onto the left edge, and sticky headers appear only when scrolling back up (`useStickyHeader`, `createScrollHider`). Short containers (`height-container`: dashboard cards, `#app-content`) draw bars and table headers compact (`--bar-padding-block`).
- **Constants** are defined once in `BREAKPOINTS` (`{ narrow: 600, wide: 1000, short: 500, gutterCompact: 8, gutterFull: 12 }`) and repeated as literals in CSS `calc()` with a comment, since media and container queries can't read variables.

## URL and view switcher

- `?view=<id>`; absent or unknown falls back to the registry default. `?layout=` is read when `view` is absent. Show-all is a filter: `?dateFilter=all`.
- View ids are never renamed.
- `ViewSelectComponent`: an icon toggle for two views; for three or more, a select-styled menu that drops a column of view icons. The default view removes the parameter.
- Switching views inside a dashboard card rewrites that card's stored path. The dashboard itself is in [navigation-system.md](navigation-system.md).

## Print, header, cells, decorations

- **Print:** printing is one app-wide mode (`printState`, `utils/printing.js`), on from the browser's `beforeprint` to `afterprint`, so it covers the page's Print action, Ctrl+P and the browser menu alike. `DataView` and PacklistTable apply `variants.print` while it is on.
  - **The page header** (logo, page name, filters in words, print date) is drawn once, by `ContainerComponent`, as the heading row of a print frame: a real `<table>` around the page, laid out on screen as if it weren't there (`display: contents`). Browsers repeat a table's heading row on every page and leave room for it; Chrome does so only for a real table, so the frame's cells are `<div>`s (the stylesheet's `td …` rules must not reach the page) and the frame has no `all: unset` (Chrome then repeats nothing). Pages put no print header of their own.
  - **The print stylesheet** (`@media print`, styles.css) hides controls and app chrome, keeps table headings repeating and rows whole, prints empty messages, lays the calendar out as breakable blocks and scales charts to the page. Paper always uses the light palette (theme.css keeps dark mode to the screen).
  - Checked by printing pages to PDF headlessly in Chrome (CDP `Page.printToPDF`) and Firefox (WebDriver BiDi `browsingContext.print`); dispatch `beforeprint` first, since neither fires it.
- **Shared header** (`ContentHeaderComponent`): `header-area`, search, refresh/discard, the view switch, the loading bar and an `#actions` slot, in a `ButtonBar`.
- **Cell registry.** A cell draws a value; renderers read `resolvedField.cell`. From the data: `checkbox`, `select`, `thumbnail`, and `text` for editable fields. From the view (`style[key].cell`): `itemId`, `action`, `showList` (show buttons; past `cellOptions.max`, one "N shows" button), `slot`, `external-edit`. Options come from `style[key].cellOptions`, so each view sets them for its layout. Props: `{ row, field, value, renderer, density, search }`. Table, chips, cards and the details grid all use this pipeline, so a new data type is added once.
- **Page slot:** `#cell` is called only for fields with `cell: 'slot'`; `'external-edit'` also draws through it, for values edited in a modal (no editor, no revert).
- **Decorations:** `decorations(row, key)` returns cards (`key = null` is row level). Table: after the cell; calendar: on the chip line or at its end; cards: after the line or as footer actions; details modal: its button bar. A decorated key a renderer doesn't display moves to row level. A card's colour is its `class`, or its `severity`'s colour (`statusColor`), in every renderer. `bucketDecorations(key, rows)` for bucket cards.
  - The schedule's Client and Show (`Requests.checkScheduleReferenceState`): a red ⚠ when the value is missing from the index (opens `IndexResolutionComponent`, whose options show each name's abbreviations in lighter text, and whose full list filters by them too); a white card (note) with the canonical name when the value is given another one, by an abbreviation or as the closest name (`ProductionUtils.getReferenceNameResolution`, the names identifiers use). The white card opens for anyone (`IndexNameComponent`): how the value matched, the name's abbreviations, and, with schedule edit access, Add abbreviation (refused when the abbreviation is already in that index). Red, white and the identifier all use one match, `_resolveIndexName`: a name, an abbreviation, else (schedule values only) the one closest name (`GetTopFuzzyMatch`: a look-alike character such as O/0 costs 0.5, a keyboard neighbour 0.7, any other change 1; names under 6 characters match a look-alike only, longer ones only names with the same words of 1-3 characters, so STAGE D is never STAGE C; a tie matches nothing); pack list title parts match exactly. The resolution options rank candidates separately and more loosely (`_rankReferenceCandidates`, by the name or its closest abbreviation; cut-off `SUGGESTION_SCORE`), for a person to choose from: STAGE D suggests STAGE A, B and C. Each option shows the name's abbreviations after it, comma-separated, in lighter text. The white card stands in for the schedule's value (`replacesValue`, below); the value is still searched and is in the card's title. The schedule menu's Client and Show Abbreviations (`IndexManagerModal`, `ScheduleModals.js`) lists both indexes, searchable by name and abbreviation, and adds and removes abbreviations with schedule edit access.
  - View Packlist (`viewPacklistCard`, `utils/packlistLinks.js`): one card per show, "View Packlist" or "View Packlist (N)" (a picker of the tabs). The schedule draws it as a full-width button (`button: true`) in its packlist column; the item timeline draws it as a plain card at the end (`end: true`) of the Note of each Ships, Returns and Transship event, from the event's `packlists` (`getItemTimeline`: the tabs of the show the note names, found as the schedule finds them).
  - A card with `replacesValue` stands in for its key's value (`placeDecorations` gives the keys, `replaced`): the table, calendar, details and cards renderers draw the cards without the value; an editable table cell keeps its editor, and the cards layout, which draws only plain cards inline, keeps the value beside an actionable one. Search still reads the value.
- Search highlighting (`searchMatch.makeHighlighter`) and HTML escaping (`fieldFormat.escapeHtml`) each have one implementation.

## Patches

A component may pass view patches: `{ patch: Partial<ViewDef>, sizes? }`, applied after variants in order, with the same merge rules. Scope is per page type (registry `id`). The one source today is the `DesignQueueFields` preference: the design queue passes `{ columns }`, the view's columns the preference names in the view's order, then other named columns. Code-defined views are the defaults; preferences only patch them.

## Edit modes

The page sets the edit mode with its data, never the view.

| Mode | Used by | Behaviour |
| --- | --- | --- |
| `none` | reports, modals, Schedule | Read-only; `editable` flags are ignored. |
| `batch` | InventoryTable, PacklistTable, proposals | An edit changes the store data, marks the cell unsaved by column key, and prompts Save. `cell-edit` is `(rowIndex, columnKey, value)`. |
| `instant` | Design queue | Each edit is a verified single-cell write after a short delay. No Save. |

- **One edit mechanism** (`cellEdits.js`): `useBatchEdits` (per table: changed cells, revert, nested tables, undo while typing) and `useInstantEdits` (per `DataView`: the delayed queue, write results), shown as `cell-unsaved` and `cell-failed`. Pack lists don't colour unsaved cells. Batch edits match rows by `rowKey`.
- **One editor per cell type.** A column is editable when the mode isn't `none` and the field is editable. The text cell is the only text editor. `NumberCellInput` shows the saved value (click to revert); typing `+` or `-` after a value starts a calculation from the saved value (`+3-1 = 22`), kept in the cell until the sheet is saved.
- **Instant writes:** the cell shows the new value at once. `DataView` queues the commit for `INSTANT_WRITE_DELAY_MS` (1200 ms) per cell; a value back at the loaded value writes nothing. Queued commits flush on unmount, and `beforeunload` prompts while any are pending. The page's `commitCells` calls `Requests.writeCellsVerified(database, tab, [{ row, column, value }])`, which finds the row by identity and the column by header, reads the cell, writes, re-reads to verify, re-locates and retries once if rows moved, and otherwise fails: the cell reverts, shows failed and the data refreshes.

**Preferences** (`CACHE/Preferences`, type `json`):

| ID | Page | Value |
| --- | --- | --- |
| `InstantWriteTables` | `schedule*` | `{"PROD_SCHED/Production Schedule": {"identity": ["Client", "Year", "Show"], "columns": ["Elev", "Panels", "Setups", "Assignee"]}}` |
| `DesignQueueFields` | `schedule/design-queue*` | `["Client", "Show", "Size", "Note", "Elev", "Panels", "Setups", "Assignee", "Account Manager", "Ship", "Booth#"]` |
| `DesignQueueAssignees` | `schedule/design-queue*` | `["<name>", ["<name>", "<colour word>"]]` |
| `ColumnTypes` | `schedule*` | `{"PROD_SCHED/Production Schedule": {"Elev": "checkbox", "Panels": "checkbox", "Setups": "checkbox", "Assignee": {"type": "select", "options": "DesignQueueAssignees"}}}` |

- `InstantWriteTables` is keyed by `<database>/<tab>`. `writeCellsVerified` refuses columns it doesn't list. Identity values compare trimmed and case-insensitively against the raw sheet values. Read through `instant-write-config.js` everywhere (writes, the design queue, `tests/sheetHealth.js`).
- `ColumnTypes` declares `checkbox`, `select`, `date`, `number`, `currency` or `text` (`column-types.js`); undeclared columns are text unless their name reads as a date, number or currency (`guessColumnType`). `Requests.getColumnTypes` is the one cached read.
- **Checkbox values:** `X` or `TRUE` is checked, anything else unchecked. Checking writes `X`, unchecking writes blank; a date in the cell is replaced and not restored.
- **Guards:** an instant table without an entry, or a loaded row whose identity repeats, renders read-only with a hint. The write never guesses.
- Every read of `CACHE/Preferences` uses `PREFERENCES_MAPPING` (helpers.js), so they share one cache entry.

### Who may edit

One rule set decides who may edit what, and every page's edit mode, lock and buttons follow from it. It knows nothing of Google: the rules read preference rows and the signed-in email, so they hold unchanged behind another store or a server.

- **Areas.** Every edit belongs to one area: `inventory` (inventory, proposals, thumbnails), `packlists`, `schedule` (the design queue, transships, show notes, show names and pack list links), or `admin`. A page's area comes from its path (`editAreaOfPage`): `inventory*`, `packlist*`, `schedule*`; any other page (reports, dashboard, admin) is admin. A preference row's or page note's area comes from its Page the same way. A Page pattern that spans sections, or `*`, is admin.
- **Rows** (`CACHE/Preferences`, Page `admin`, type `json`, edited on the admin page): `AdminUsers` (admins: they edit every area and open the admin page), `EditInventoryUsers`, `EditPacklistsUsers`, `EditScheduleUsers`. Each is a list of usernames (the email before @, any case), or `["*"]` for everyone. A missing editor row lets everyone edit. A missing or empty `AdminUsers` falls back to one built-in admin, so nobody can be locked out. An unreadable list lets only admins edit. Rules: `resolveEditAccess` ([helpers.js](../js/data_management/utils/helpers.js)).
- **Live setup.** Nothing changes until the rows exist. The admin page's **Add missing settings** adds them (`AdminUsers` as the admin adding them, the editor rows as `["*"]`); then edit the lists there.
- **Users list.** The admin page lists known usernames from `Requests.getUsernames`. It reads only the names of the `CACHE/UserData_*` tabs (one per user who has saved settings, nearly everyone who has signed in) and drops the last two `_` parts as the domain. A username with a dot reads with `_` instead. The list is for reference only: it doesn't limit what the access lists may hold.
- **The API checks every write.** `MUTATION_AREAS` ([api.js](../js/data_management/api.js)) is the mutation list, and it names each mutation's area (for a whole-tab preference or page note save: the areas of the rows it changes). A write outside the user's areas throws `NOT_PERMITTED` (status 403, `classifyError` `'permission'`) before it writes. When the rules can't be read for want of an answer or a sign-in, the write goes on and meets that failure itself. Locks, user data and backups are open to everyone. Removing someone's lock needs edit access to what it locks.
- **The UI offers what the API accepts.** `canEdit(area)` and `isAdmin()` ([auth.js](../js/application/utils/auth.js)) answer from the same rows as saved, and answer no until they have loaded. Every edit gate is one of three ([editLock.js](../js/application/utils/editLock.js)):
  - A page that edits a locked tab uses `editLockMixin`. `allowEdit` is edit access, a checked and free lock, and no page reason (`editBlocked`, e.g. a committed proposal). It drives the table's edit mode and the page's edit buttons, and `editBanner` says why the page is read-only (view only, locked by someone, open on another device). A pack list's `edit` URL parameter asks for edit mode; the page edits while `allowEdit`, and while someone else holds the lock it shows read-only rather than leaving edit mode.
  - A page with `editLockMixin` makes every edit through `editWithLock`, including the row changes a draggable table makes itself (drop, cut and paste, Delete marks, grouping). The page passes `TableComponent` a `lock-edit` function that calls `editWithLock`, and `tableRowSelectionState.asEdit` runs each change through the gate of a table registered for its drag id. A table registers while it is draggable, including one that becomes draggable after mounting. The pack list routes all of its edits through the gate: crate and item cells, added crates and items, highlights, restores and description updates. If the lock is refused, `editWithLock` puts back every unsaved edit, as a refused lock already does for the page (none could be saved).
  - A modal that edits a whole shared tab (page notes, preferences) uses `modalLockMixin`, which holds the tab's lock while it is open.
  - Anything else (the design queue, schedule actions, creating pack lists, the page menu's parameters, notes and lock removal) asks `canEdit(area)`.

### Pack list description updates

A pack list line names its item inside its text (`(qty) ITEM# description`). When the user changes the item number, the rest of the text still describes the old item, and the page offers the new item's inventory description.

- **One rule:** `Requests.suggestDescriptionUpdate(previousText, text)` (`PackListUtils.suggestDescriptionUpdate`, cached) returns an `item changed` alert: from, to, the suggested line `(qty) ITEM inventory text` (a variant keeps its variant), and `textEdited` (the user also changed the wording). It returns null in these cases: the item number as written didn't change, there is no item, the item is in a description-only tab, the variant is undeclared, or the text already matches.
- **When the user leaves the cell, never while typing.** `TableComponent` emits `cell-blur(rowIndex, key)` when focus leaves one of its own editable cells. The pack list checks a changed Description against the text it last checked. At first that is the text before the user's first change (`AppData.descriptionBefore`), so the text of an added or pasted line is no change. The suggestion goes into the line's `descriptionAlert` slot as a card. `reanalyzeRow` refreshes the line's `Extracted Item` and `Extracted Qty`, and a line that now names another item drops its quantity alerts until Save's re-check.
- **Save asks about the rest.** A click on Save makes the cell lose focus before the click lands, so Save runs its own check over the lines whose Description differs from the loaded one (or, for new lines, from the text before the user's change). A modal shows each line as a row of two cards under the headings Current text and Inventory description. A click on a card picks it (colored, its header box checked; the other card gray). The inventory description starts picked when only the item number changed. The buttons are **Save** (the picks), **Save as is**, **Cancel**. The layout is to be improved once new styling comes in. The updates are one undo step.
- **Keep my text** (the mismatch modal) or an unchecked line records `AppData.keptDescription`: the same item isn't offered again. Suggestions and dismissals live in AppData and are never saved.
- **The load-time check stays.** The store's `descriptionAlert` analysis still flags text changed by CAD, other sessions or the sheet, and a reload replaces any suggestion with its result.

## Design queue

`schedule/design-queue` (`DesignQueueContent.js`), one table view in `instant` mode, sharing `scheduleFields.js` with the Schedule page, which stays read-only.

- `Elev`, `Panels`, `Setups` are checkboxes; `Assignee` is a select from `DesignQueueAssignees`; `Note` is a text field.
- **Show notes** live in `CACHE/ShowNotes` (`Identifier | Note | EditHistory`, keyed by `ProductionUtils.computeIdentifier`), joined into rows as `Note`. `commitCells` routes `Note` to `Requests.saveShowNote` (an upsert, verified by re-reading) and every other column to `writeCellsVerified`.
- **Completed rows** stay in place, gray: `rowColor: { field: 'Setups', rule: 'checked:gray' }`. A row counts as complete when each of the three columns is `X`, `-` or `N/a`.
- Sorted by Ship; the initial filter is upcoming shows.
- **Row details** list the unshown schedule fields, then the show's Dropbox output PDFs (`ShowOutputFiles`). PDFs in an `OLD` folder at any depth are hidden behind one Show old button.

## Modal sizes

One `size` option on `$modal`, with layout and colour classes kept separate:

| `size` | Content width | Tier | For |
| --- | --- | --- | --- |
| `card` (default) | 360px | narrow | alerts, confirms, menus, settings, preferences, page notes, small prompts |
| `wide` | 750px | medium | reading modals with more content |
| `page` | `min(100vw − margins, 1000px)` | wide | modals hosting a `DataView`, every `RowDetailsModal` |
| `auto` | content-sized | — | images only |

A `tall` modifier keeps a fixed viewport height. Every size is capped at the viewport width. Layout classes that stay: `reading-menu`, `hamburger-menu` (button layout only), `red`.

## Thumbnails

Item images are data: an optional `Thumbnail` column on each inventory tab holds a JSON array of Drive file IDs, or `{ id, note, crop }` objects (`thumbnail-values.js`). The first entry is the item's icon; a crop is fractions of the file applied when drawn.

- **Optional column.** A tab without it has no thumbnails, and its page drops the column. The index (`CACHE/Inventory`) may have one too: a prefix's image shows for items without their own (`Requests.getCategoryThumbnails`).
- **Column-preserving saves.** `DEFAULT_INVENTORY_MAPPING` is column-preserving (`_preserveColumns`): saves write each mapped value under its header and leave other columns and their formulas alone.
- **Column type** `thumbnail`: never searched, pasted or copied; prints as "1 image".
- **Display and editing:** `thumbnails.js` (`ThumbnailImage` through `thumbnailCache.js`, `ThumbnailCell`) and `thumbnailModals.js` (gallery, crop editor, upload). Tables load only the primary image at thumbnail size; the gallery loads the image on screen at full size. Each change commits through the cell, so Save keeps it and edit history records it. Each image shows when it entered the item's history (`EditHistoryUtils.listItemOrigins`).
- **Uploads** happen at once, as a web-sized copy within 1000 × 1000. `uploadItemImage` never deletes files, names each upload uniquely and reuses an identical image already uploaded (SHA-256 in the file's `appProperties`).
- **Other pages** (reports, pack list summary, timeline) join the icon as a derived field (`itemThumbnails.js`, `Requests.getItemThumbnails`, persisted). Proposals carry thumbnail changes like other fields.
- **Still to remove** once the live migration is confirmed done: `CACHE/Thumbnails`, `data_management/migrations/thumbnail-column.js`, the fake `Thumbnails` tab and the migration tests.

## Later

- Other patch sources and a customization UI.
- Several row actions per table, each with its own styling, so the Schedule `packlist` column becomes an action.
- Instant-write checkboxes on the Schedule page itself, and a Task column aggregating design progress.
- Editable details cells (through the cell pipeline).
- Ship/return calendar view; dashboard "set as primary view".
- Cleaning up Drive files no cell or history references; the image count on report pages; thumbnail writes from the item timeline.
- Checkboxes in `batch` tables: the same as any editable cell (`cell-edit` with a value), added when a table first needs one.
