import { Requests, getReactiveStore, getPreferencesStore, getInventoryTabList, INVENTORY_TAB_PREFERENCES, resolveShortageAlertDays, shortageAlertDateFilters, NavigationRegistry, Priority, SEVERITY } from '../index.js';
import { escapeHtml } from './views/fieldFormat.js';

/**
 * Inventory shortage alerts (Requests.getInventoryShortageAlerts): the app-wide store, the app
 * banner, and the warning cards on inventory items and categories, and the Untracked card on
 * categories they never cover.
 */

/**
 * The app-wide alerts store: loaded at background priority and never evicted.
 * @returns {Object} Reactive store
 */
export function getShortageAlertsStore() {
    return getReactiveStore(Requests.getInventoryShortageAlerts, null, [], null, true, { load: Priority.BACKGROUND }, true);
}

/**
 * Days ahead the alerts look (InventoryShortageAlertDays preference; 0 = off).
 * Reactive: computed properties that call it update when the preference changes.
 * @returns {number}
 */
export function getShortageAlertDays() {
    return resolveShortageAlertDays(getPreferencesStore().data);
}

/**
 * The item shortage report on the alerts' shows.
 * @param {number} days
 * @param {string|null} [category] - Inventory tab title to filter the report to
 * @returns {string} Path
 */
export function shortageReportPath(days, category = null) {
    return NavigationRegistry.buildPath('reports/item-shortages', { dateFilters: shortageAlertDateFilters(days), ctgFilter: category || undefined });
}

// "1 item runs short", "3 items run short"
function itemsRunShort(count, noun = 'item') {
    return count === 1 ? `1 ${noun} runs short` : `${count} ${noun}s run short`;
}

/**
 * The app banner, or null when nothing is short.
 * @param {Array} alerts - Alert rows
 * @param {number} days
 * @param {Function} navigateToPath
 * @returns {Object|null} Banner (bannerNotifications.js)
 */
export function shortageBanner(alerts, days, navigateToPath) {
    const count = new Set((alerts || []).map(alert => alert.itemId)).size;
    if (!count || !days) return null;
    return {
        key: 'inventory-shortages',
        severity: SEVERITY.critical,
        message: `${itemsRunShort(count, 'inventory item')} in the next ${days} days.`,
        visible: true,
        dismissible: true,
        action: { label: 'View Report', fn: () => navigateToPath(shortageReportPath(days)) }
    };
}

/**
 * Alert rows grouped by item number.
 * @param {Array} alerts
 * @returns {Map<string, Array>}
 */
export function shortagesByItem(alerts) {
    const byItem = new Map();
    for (const alert of alerts || []) {
        if (!byItem.has(alert.itemId)) byItem.set(alert.itemId, []);
        byItem.get(alert.itemId).push(alert);
    }
    return byItem;
}

/**
 * The item's timeline over its shortage periods (the earliest start to the latest end), where the
 * shows that take it below zero are listed. Pack list shortage alerts open the same page.
 * @param {Array} periods - One item's alert rows ({ itemId, tabName, startDate, endDate })
 * @returns {string|null} Path, or null without a category
 */
export function shortageTimelinePath(periods) {
    const { itemId, tabName } = periods?.[0] || {};
    if (!itemId || !tabName) return null;
    const starts = periods.map(period => period.startDate).filter(Boolean).sort();
    const ends = periods.map(period => period.endDate || period.startDate).filter(Boolean).sort();
    const dateFilters = starts.length ? [
        { column: 'Date', value: starts[0], type: 'after' },
        { column: 'Date', value: ends[ends.length - 1], type: 'before' }
    ] : null;
    return NavigationRegistry.buildPath(`inventory/${tabName.toLowerCase()}/${itemId}`, dateFilters ? { dateFilters } : {});
}

/**
 * Decoration cards (views-and-renderers-plan §4.14) for one item's shortage periods. The card
 * opens the item's timeline over the periods (shortageTimelinePath).
 * @param {Array|undefined} periods - The item's alert rows
 * @param {number} days
 * @param {Function} [navigateToPath]
 * @returns {Object[]}
 */
export function itemShortageCards(periods, days, navigateToPath = null) {
    if (!periods?.length) return [];
    const lowest = Math.min(...periods.map(period => period.minQty));
    const lines = periods.map(period => {
        const range = period.endDate && period.endDate !== period.startDate ? `${period.startDate} to ${period.endDate}` : period.startDate;
        const shows = period.shows.length ? ` (${period.shows.join(', ')})` : '';
        return `${range}: ${period.minQty}${shows}`;
    });
    const path = shortageTimelinePath(periods);
    return [{
        message: `Short ${-lowest}`,
        severity: SEVERITY.critical,
        title: `Runs short in the next ${days} days:\n${lines.join('\n')}`,
        action: path && navigateToPath ? () => navigateToPath(path) : null
    }];
}

/**
 * Decoration card for a category with items that run short; it opens the report on the category.
 * @param {Array} alerts
 * @param {string} tabName - Inventory tab title
 * @param {number} days
 * @param {Function} navigateToPath
 * @returns {Object[]}
 */
export function categoryShortageCards(alerts, tabName, days, navigateToPath) {
    const count = new Set((alerts || []).filter(alert => alert.tabName === tabName).map(alert => alert.itemId)).size;
    if (!count) return [];
    return [{
        message: `${count} short`,
        severity: SEVERITY.critical,
        title: `${itemsRunShort(count)} in the next ${days} days`,
        action: () => navigateToPath(shortageReportPath(days, tabName))
    }];
}

/**
 * Decoration card for a category that quantity analysis skips: one the InventorySuppressCategoryAnalysis
 * preference lists (left out of the shortage alerts, the pack list quantity alerts and the item
 * reports), or one the InventoryDescriptionOnly preference lists (no quantities to check). The card
 * opens an explanation that names the parameters as the page menu shows them.
 * Reactive: reads the preferences store.
 * @param {string} tabName - Inventory tab title
 * @param {Function} openModal - (message, title) → shows the explanation
 * @returns {Object[]}
 */
export function categoryUntrackedCards(tabName, openModal) {
    const reasons = [];
    const nameOf = (id) => (getPreferencesStore().data || []).find(p => p?.id === id)?.name || id;
    if (getInventoryTabList(INVENTORY_TAB_PREFERENCES.skipAnalysis).includes(tabName)) {
        reasons.push(`It is listed in the "${nameOf(INVENTORY_TAB_PREFERENCES.skipAnalysis)}" inventory parameter, so its items are left out of the shortage alerts, the pack list quantity alerts and the Item Shortages and Show Usage reports.`);
    }
    if (getInventoryTabList(INVENTORY_TAB_PREFERENCES.descriptionOnly).includes(tabName)) {
        reasons.push(`It is listed in the "${nameOf(INVENTORY_TAB_PREFERENCES.descriptionOnly)}" inventory parameter: it has no quantities, and pack lists take its items as descriptions only.`);
    }
    if (!reasons.length) return [];
    const message = `Quantities in this inventory aren't checked for shortages.\n\n${reasons.join('\n\n')}`;
    return [{
        message: 'Untracked',
        class: 'red',
        title: message,
        action: () => openModal(escapeHtml(message), 'Untracked inventory')
    }];
}
