# Navigation and the Dashboard

Hash routing with JSON parameters: `#route?{"param":"value"}`. `appContext.currentPath` holds the full path and is the one source of truth. Dashboard cards keep their own paths, with their own parameters, in `DashboardRegistry`.

- `application/utils/navigationSystem.js`: `NavigationRegistry` (routes, paths, parameters, navigation).
- `application/utils/urlRouter.js`: browser history and the address bar.
- `application/utils/DashboardRegistry.js`, `dashboardLayout.js` (pure), `components/interface/dashboardComponents.js`: the dashboard.
- `application/utils/findScopes.js`: which pages share a search.

## Paths and parameters

- **Format:** `#schedule?{"dateFilters":[...],"view":"calendar"}`. The JSON is unencoded; a pasted encoded URL is decoded. Spaces become `+` in the address bar (`#packlist/GEARFIRE+2025+SHOT`); `%20` would name a tab literally.
- `parsePath(path)` → `{ path, fullPath, parameters, route, hasParameters }`. `buildPath(path, params)` merges `params` into the path's parameters.
- **Reading a page's parameters:** `NavigationRegistry.getParametersForContainer(containerPath, currentPath)`. On the dashboard it reads the card's stored path; on a page, the current path when it is that page; otherwise `{}`. Never parse `currentPath` directly: on the dashboard it is just `dashboard`.
- **Writing them:** only `NavigationRegistry.updateContainerParams(containerPath, currentPath, params, navigateToPath)`. It keeps the other parameters (`undefined`, `null` or `''` removes one) and, on the dashboard, updates the card's stored path instead of navigating. View switches and `ParamToggles` go through it.
- **Routes:** sections register with `registerNavigation(section, { routes })`; dynamic children (a pack list, a proposal) with `addDynamicRoute`. A route remembers its last parameters (`lastParameters`).

## Navigating

`handleNavigateToPath({ targetPath, isBrowserNavigation }, appContext)` checks sign-in, applies `redirectPath`, resolves the parameters (below), sets `appContext.currentPath` and updates the address bar (not for back/forward, which would loop). The page menu closes only when the base path changes. Components watch `appContext.currentPath` and re-read their parameters when they change.

**Moved pages:** `redirectPath` (`urlRouter.js`, `PATH_REDIRECTS`, e.g. `reports/inventory-proposals` → `inventory/proposals`) rewrites old links, history entries and stored dashboard cards.

### What a page opens with

`resolveTargetPath(targetPath, currentPath)` decides the parameters of every navigation:

- **The current page's search** is what its search box holds (`searchOn`), typed or not yet in the URL. Each box notes what it holds as it changes (`noteLiveSearch`), so typing never writes the URL or re-renders the page; a box that's gone falls back to its URL.
- **A dashboard card** opens as its page with what its box holds.
- **A target with parameters** opens exactly as given: links that name a search, dashboard cards opening their page, shared links.
- **A bare target** gets the route's remembered parameters (view, filters, toggles) **without their search**. It gets a search in one of two ways:
  - **The current page's search**, when both pages share a **find scope**.
  - **The search last left in the target's scope**, when that was under 5 minutes ago (`SEARCH_MEMORY_MS`). Leaving with an empty box forgets the scope's search.

  | Find scope | Pages |
  | --- | --- |
  | `inventory-items` | `inventory`, `inventory/categories`, `inventory/<category>`, `inventory/<category>/edit-history` |
  | `shows` | `schedule`, `schedule/design-queue`, and the pack list lists `packlist`, `packlist/pins`, `packlist/unlinked` |
  | `packlist:<tab>` | `packlist/<tab>` and its subpages: each pack list separately |
  | its own path | everything else (item timelines, each report) |

- **Browser back/forward** opens the history entry as it was and carries nothing.
- **Search box blur** (`useSearch.handleBlur`) writes the box's search and its selected result (`searchIndex`) to its own path (a card's stored path on the dashboard), only when they changed, after the click that left the box has run, and not after a click that navigated. While the box has focus nothing is written: a URL write re-renders the page, and mid-typing that stalls the keystrokes behind it.
- **The box is the page's search; the URL can trail it.** What a box holds is noted as it is typed (`noteLiveSearch`), and navigation reads it (`searchOn`). A link a page builds with its search uses `pathWithSearch(target, containerPath)`, never the URL's `searchTerm`. Leaving a page whose box holds a search its URL lacks writes that search into the page's history entry first (`recordLeavingSearch`, browser address only), so Back opens the page as it was left.
- **Item timelines** have the standard search box; a table's details button opens one with the table's search.

Only `searchTerm` carries. `searchIndex` (the selected result) belongs to one page's results.

## The dashboard

`DashboardRegistry` keeps the user's cards in user data (`dashboard_containers`), saving 5 seconds after a change. Cards match by clean path (without parameters). Methods: `has`, `getContainer`, `add(path, rect?)`, `updatePath`, `remove`, `getPlaced`, `layout`, `isFull`, `move`, `resize`, `placeAt`, `startArranging` / `stopArranging` / `arranging`, `undoLayout(redo)`.

**The grid.**

- **One screen:** a fixed grid of 4 × 2 cells in landscape, 2 × 4 in portrait. It doesn't scroll; each card's content scrolls by itself.
- **One layout:** a card covers a rect `{ x, y, w, h }` in landscape cells, at most 4 × 2. Portrait draws the transpose (`transpose`; `dashboardGridStyle` sets `--grid-cols` / `--grid-rows`, `gridAreaStyle` places each card). CSS holds no grid sizes. The grid has two tracks per cell (`GROUP_SIDE`), so half cells are grid items too.
- **Groups:** one cell split into four half cells holding small cards (one, two or four half cells each). A group moves by the bar at its centre; its half cells take drops (`planSlotDrop`), and a card in it resizes within it (`planSlotResize`). A card in a group is always a miniature.
- **Miniatures:** when a cell is smaller than `MINI_MIN_CELL` (300 × 200px), cards render 360px wide per column, scaled down (`--mini-scale`), and are `inert`; a click opens the page. They measure their unscaled width, so their views lay out as at that size.
- **Full:** "Add to Dashboard" is disabled when no cell or group slot is free. A new card takes the first free cell, else the first free group slot.

**Stored entries** (no migration; older deploys keep working):

- A card is `{ path, classes, x, y, w, h }`. Older entries (`{ path, classes }` or a plain path) are placed first-fit, sized from `wide` / `tall`, shrunk to 1 × 1 if needed, or left unplaced (kept, not drawn, offered in Arrange mode). The first layout change writes every card's rect. `classes` is still written for older deploys.
- A group is `{ path: 'dashboard/group:<id>', group: id, x, y, w, h }`; a card in it is `{ path, classes, inGroup: id, slot }`, its slot a rect in half cells. A card whose slot is taken moves to the group's first free half cell, else back to the grid.
- A user with no stored dashboard gets `DEFAULT_DASHBOARD` once (`_storeDefaultIfNeverSaved`); a dashboard emptied on purpose stays empty. Cards of moved pages follow them (`_redirectMovedPages`).

**Arrange mode** is a mode of the dashboard page, not an address (`DashboardRegistry.arranging`). It opens from the settings menu or the page menu's dashboard bar, and ends on Escape, Done or any page change. Every card is a miniature with a drag handle, a remove button and resize zones. Dropping a card in free space moves it; onto one other card swaps them (`planMove`); resizing follows the pointer's cell (`resizeRect`, `planResize`). Each change is one undo step (`undoRegistry`, `arrangeUndoKey`; Ctrl+Z / Ctrl+Y only in arrange mode). Show / Hide Headers (`appSettings.showDashboardHeaders`, per device) is in its bar.

**Cards and pages.**

- Every page container is wrapped in a `DashboardCell` (`display: contents` off the dashboard), so a card expanded to its page keeps its component and doesn't reload.
- Signed in, loading cards cover the grid while the user's cards load (`dashboardLoading` in `app.js`) and fade out over them. An address naming a page never draws the dashboard on the way there.
- **Notices:** the `notices` route draws the app banners as a page. As a card it is bare (no header or background); without it, the dashboard's banners go to the corner tray. A notices card in a group is too small, so its banners go to the tray too (`noticesOnDashboard`).
- Sticky headers inside a card stick to the card content's top (`useStickyHeader`, `--navbar-sticky-offset`).
