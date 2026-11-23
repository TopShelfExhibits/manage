import { acquireSheetLock } from './editLock.js';
import { Requests, authState, getReactiveStore, getInventoryNoteMaxLength, ProposalUtils, PROPOSAL_LOCK_NAMESPACE, NavigationRegistry, todayISOString, isMarkedForDeletion, findMatchingStores, generateStoreKey } from '../index.js';

/**
 * Inventory proposal helpers for the application layer: the shared proposal list store, route
 * registration, and the two-pass commit. Plan: docs/notes/inventory-proposals-plan.md
 */

// Proposals are a page under Inventory. They were a report (reports/inventory-proposals): links and
// dashboard cards to that path are redirected (redirectPath, urlRouter.js).
export const PROPOSALS_ROUTE = 'proposals';
export const PROPOSALS_PATH = `inventory/${PROPOSALS_ROUTE}`;

/** Shared read-only store of every proposal entry (see ProposalUtils.parseRows) */
export function getProposalsStore() {
    return getReactiveStore(Requests.getInventoryProposals, null, []);
}

/**
 * Reload the proposal list. Called after every proposal write: an empty list is not cached, so
 * cache invalidation alone does not refresh a store that started out empty.
 */
export async function reloadProposals() {
    await getProposalsStore().load('Loading proposals...');
}

/**
 * Register one child route of inventory/proposals per proposal (breadcrumb names, deep links).
 * The parent route is registered by InventoryContent, which calls this whenever the list changes.
 */
export function registerProposalRoutes(proposals = []) {
    // getRoute returns the deepest existing ancestor for a missing child, so read children directly
    const registered = NavigationRegistry.getRoute('inventory')?.children?.[PROPOSALS_ROUTE]?.children || {};
    for (const proposal of proposals) {
        if (registered[proposal.slug]?.displayName !== proposal.name) {
            NavigationRegistry.addDynamicRoute(PROPOSALS_PATH, proposal.slug, { displayName: proposal.name });
        }
    }
}

export function proposalPath(name) {
    return `${PROPOSALS_PATH}/${ProposalUtils.slugify(name)}`;
}

/** A proposal page's table store (the proposal's rows; saving replaces its active entries) */
export function proposalTableStore(name) {
    return getReactiveStore(Requests.getInventoryProposalTable, Requests.saveInventoryProposalTable, [name]);
}

// A store row's values, without its runtime AppData and row metadata (a deletion mark)
const rowValues = ({ AppData, metadata, ...values }) => values;
const hasChanges = (row) => ProposalUtils.changesFromTableRow(row).length > 0;

/**
 * Whether a proposal has unsaved edits in this session's open store for it. Null when no store
 * for it is open: then only its autosave backup can tell (hasProposalBackup).
 */
export function proposalStoreModified(name) {
    const open = findMatchingStores(Requests.getInventoryProposalTable, [name]);
    return open.length > 0 ? open.some(match => match.isModified) : null;
}

/** Whether this user has an autosave backup of unsaved edits to a proposal */
export async function hasProposalBackup(name) {
    const user = authState.user?.email;
    if (!user) return false;
    const key = generateStoreKey(Requests.getInventoryProposalTable, Requests.saveInventoryProposalTable, [name], null);
    return await Requests.hasUserDataKey(user, key);
}

/**
 * Save a proposal's unsaved edits away from its page (the Save card on the proposals page). Takes
 * the proposal's edit lock (refused when someone else, or this user on another device, holds it)
 * and releases it once saved; a failed save keeps it, as the page keeps it while it has edits.
 * @throws {Error} When the lock can't be taken or the save fails
 */
export async function saveProposalEdits(name) {
    const store = proposalTableStore(name);
    await waitForLoad(store);
    if (!store.isModified) return;
    const release = await acquireSheetLock(PROPOSAL_LOCK_NAMESPACE, name, `The ${name} proposal`, 'Nothing was saved.');
    const saved = await store.save('Saving proposal...');
    if (saved === false || store.isModified) throw new Error(store.error || `Could not save the ${name} proposal`);
    await release();
    await reloadProposals();
}

/**
 * Create a proposal from proposal page rows (Duplicate, Split). The name is checked again under
 * its lock against a freshly read list, since saving under an existing name would replace that
 * proposal's items. Rows without changes save nothing.
 * @param {string} name - New proposal name
 * @param {Array<Object>} rows - Proposal page rows (see ProposalUtils.toTableRow)
 * @returns {Promise<number>} How many items the new proposal holds
 * @throws {Error} When no row has a change, the name is invalid or taken, or the save fails
 */
export async function createProposal(name, rows) {
    if (!authState.user?.email) throw new Error('Log in to create a proposal');
    const trimmed = String(name || '').trim();
    const items = (rows || []).filter(hasChanges).map(rowValues);
    if (items.length === 0) throw new Error('No item has a change to put in the new proposal.');
    const release = await acquireSheetLock(PROPOSAL_LOCK_NAMESPACE, trimmed, `The ${trimmed} proposal`, 'Nothing was created.');
    try {
        await reloadProposals();
        const names = ProposalUtils.groupProposals(getProposalsStore().data || []).map(proposal => proposal.name);
        const error = ProposalUtils.validateName(trimmed, names, getInventoryNoteMaxLength());
        if (error) throw new Error(error);
        await Requests.saveInventoryProposalTable(items, trimmed);
    } finally {
        await release();
    }
    await reloadProposals();
    return items.length;
}

/**
 * Archive a proposal, or restore it. Archived proposals are hidden from proposal lists (the
 * proposals page, the save dialog, merge targets, the projection report, category tables); their
 * page still opens from a link, and their names stay taken.
 * @param {string} name - Proposal name
 * @param {boolean} archived - true to archive, false to restore
 */
export async function setProposalArchived(name, archived) {
    if (!authState.user?.email) throw new Error('Log in to archive a proposal');
    await Requests.setInventoryProposalArchived(name, archived);
    await reloadProposals();
}

/**
 * A new proposal of a proposal's unsaved edits (Split; see ProposalUtils.splitRows). The source
 * keeps its edits, unsaved, so saving it afterwards takes them out of (or adds them to) it.
 * @param {Object} store - The source proposal's table store
 * @param {string} name - New proposal name
 * @param {boolean} subtract - The edits are subtractions (the new proposal gets them reversed)
 * @returns {Promise<number>} How many items the new proposal holds
 */
export async function splitProposal(store, name, subtract) {
    const edited = (store.data || []).filter(row => !isMarkedForDeletion(row));
    return await createProposal(name, ProposalUtils.splitRows(store.originalData, edited, subtract));
}

/**
 * Add a proposal's items to another proposal as unsaved edits there (Merge). Each item merges into
 * the target's row for it (ProposalUtils.mergeTableRow: quantities add up) or adds a row; a row
 * marked for removal is unmarked and takes the item's changes. Nothing is saved: the user saves or
 * discards on the target's page. The target's edit lock is taken first and kept, as its page keeps
 * it while it has edits.
 * @param {string} target - Target proposal name
 * @param {Array<Object>} sourceRows - The source proposal's saved rows
 * @returns {Promise<number>} How many items were merged
 * @throws {Error} When the source has no changes or the target's lock can't be taken
 */
export async function mergeIntoProposal(target, sourceRows) {
    const items = (sourceRows || []).filter(hasChanges).map(rowValues);
    if (items.length === 0) throw new Error('This proposal has no changes to merge.');
    const store = proposalTableStore(target);
    await waitForLoad(store);
    await acquireSheetLock(PROPOSAL_LOCK_NAMESPACE, target, `The ${target} proposal`, 'Nothing was merged.');
    for (const item of items) {
        const row = store.data.find(other => other.category === item.category && other.itemNumber === item.itemNumber);
        if (!row) {
            store.addRow({ ...item });
        } else if (isMarkedForDeletion(row)) {
            store.toggleRowDeletion(row);
            Object.assign(row, item);
        } else {
            Object.assign(row, ProposalUtils.mergeTableRow(rowValues(row), item));
        }
    }
    return items.length;
}

/**
 * A category store's edits as proposal items: each edited item's saved row and its changes
 * (ProposalUtils.diffRow). An item new to the category counts from quantity 0.
 * @returns {Array<{ inventoryRow: Object, changes: Array<{n, ne}> }>}
 */
export function proposalItemsFromStore(store) {
    const savedByItem = new Map((store.originalData || []).map(row => [row.itemNumber, row]));
    return (store.data || [])
        .filter(row => row.itemNumber)
        .map(row => {
            const saved = savedByItem.get(row.itemNumber) || { ...row, quantity: '0' };
            return { inventoryRow: saved, changes: ProposalUtils.diffRow(saved, row) };
        })
        .filter(item => item.changes.length > 0);
}

/**
 * Add items to a proposal, new or existing, the way the proposal page saves: through the
 * proposal's table store, under its edit lock. Each item's changes merge into its row
 * (ProposalUtils.mergeChanges: one row per item), or add a row; then the store saves.
 * @param {string} name - Proposal name
 * @param {string} category - Inventory tab of the items
 * @param {Array<{ inventoryRow: Object, changes: Array<{n, ne}> }>} items - see proposalItemsFromStore
 * @throws {Error} When the proposal has unsaved edits, is locked by someone else, or the save fails
 *   (the proposal is then left as it was)
 */
export async function saveToProposal(name, category, items) {
    const user = authState.user?.email;
    if (!user) throw new Error('Log in to update a proposal');
    const store = proposalTableStore(name);
    await waitForLoad(store);
    if (store.isModified) throw new Error(`Save or discard the unsaved changes in the ${name} proposal first.`);
    const release = await acquireSheetLock(PROPOSAL_LOCK_NAMESPACE, name, `The ${name} proposal`, 'Nothing was added.');
    try {
        for (const { inventoryRow, changes } of items) {
            const itemNumber = inventoryRow.itemNumber;
            const row = store.data.find(other => other.category === category && other.itemNumber === itemNumber);
            const merged = ProposalUtils.mergeChanges(row ? ProposalUtils.changesFromTableRow(row) : [], changes);
            const next = ProposalUtils.toTableRow({ category, itemNumber, changes: merged }, inventoryRow);
            if (row) Object.assign(row, next);
            else store.addRow(next);
        }
        const saved = await store.save('Saving proposal...');
        if (saved === false || store.isModified) {
            const message = store.error || `Could not save the ${name} proposal`;
            store.setData(store.originalData);
            throw new Error(message);
        }
    } finally {
        await release();
    }
    await reloadProposals();
}

/**
 * Send a category store's edits to a proposal instead of inventory (the save dialog's Proposal
 * button, from the category table or the categories view). Items new to the category are first
 * created in inventory at quantity 0, once confirmNewItems() agrees, so the proposal can commit
 * them; the proposal holds their quantity. The edits are then dropped from the store.
 * @param {Object} store - The category's inventory store
 * @param {string} category - Inventory tab
 * @param {string} name - Proposal name, new or existing
 * @param {Function} confirmNewItems - async () => boolean, asked only when there are new items
 * @returns {Promise<boolean>} false when the user declined to create the new items
 * @throws {Error} When saving the new items or the proposal fails (see saveToProposal)
 */
export async function sendEditsToProposal(store, category, name, confirmNewItems) {
    const savedItems = new Set((store.originalData || []).map(row => row.itemNumber));
    const newRows = (store.data || []).filter(row => row.itemNumber && !savedItems.has(row.itemNumber));
    if (newRows.length > 0 && !await confirmNewItems()) return false;
    const items = proposalItemsFromStore(store);
    if (newRows.length > 0) {
        const rows = [...store.originalData.map(row => ({ ...row })), ...newRows.map(row => ({ ...row, quantity: '0' }))];
        await Requests.saveInventoryTabData(rows, category, undefined, undefined, undefined, {
            note: ProposalUtils.commitNote(name, getInventoryNoteMaxLength())
        });
    }
    if (items.length > 0) await saveToProposal(name, category, items);
    await store.load('Loading...');
    return true;
}

function inventoryStore(category) {
    return getReactiveStore(Requests.getInventoryTabData, Requests.saveInventoryTabData, [category, undefined, undefined, undefined]);
}

async function waitForLoad(store) {
    for (let i = 0; i < 600 && (store.isLoading || store.initialLoad); i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (store.isLoading || store.initialLoad) throw new Error('Timed out loading inventory');
}

/**
 * Commit a proposal into inventory.
 *
 * Pass 1: refuse if any affected category has unsaved edits, lock every category, then apply the
 * proposal's changes to each category's store. Any failure restores the stores and releases the
 * locks taken, so nothing is saved unless every category locked.
 * Pass 2: save each category with the date and note (normal inventory save: history, scheduled
 * changes), release its lock, and mark that category's proposal rows committed.
 *
 * @param {string} name - Proposal name
 * @param {string} scheduledDate - ISO date (today = apply now, future = schedule)
 * @param {string} note - Save note
 * @returns {Promise<{committed: string[], failed: string[]}>} Categories saved / not saved
 * @throws {Error} When pass 1 fails (nothing was changed)
 */
export async function commitInventoryProposal(name, scheduledDate, note) {
    const user = authState.user?.email;
    if (!user) throw new Error('Log in to commit a proposal');

    await reloadProposals();
    const entries = ProposalUtils.activeEntries(getProposalsStore().data, name);
    if (entries.length === 0) throw new Error(`Proposal "${name}" has nothing left to commit`);

    const byCategory = new Map();
    for (const entry of entries) {
        if (!byCategory.has(entry.category)) byCategory.set(entry.category, []);
        byCategory.get(entry.category).push(entry);
    }
    const categories = [...byCategory.keys()];
    const stores = new Map(categories.map(category => [category, inventoryStore(category)]));
    for (const store of stores.values()) await waitForLoad(store);

    const dirty = categories.filter(category => stores.get(category).isModified);
    if (dirty.length > 0) {
        throw new Error(`Save or discard the unsaved changes in ${dirty.join(', ')} before committing this proposal.`);
    }

    // ── Pass 1: lock every category, then apply the changes ──
    const releases = new Map();
    const edited = [];
    try {
        for (const category of categories) {
            releases.set(category, await acquireSheetLock('INVENTORY', category, category, 'Nothing was committed.'));
        }
        for (const category of categories) {
            const store = stores.get(category);
            edited.push(category);
            for (const entry of byCategory.get(category)) {
                const index = store.data.findIndex(row => row.itemNumber === entry.itemNumber);
                if (index === -1) throw new Error(`${entry.itemNumber} no longer exists in ${category}. Nothing was committed.`);
                Object.assign(store.data[index], ProposalUtils.applyChanges(store.data[index], entry.changes));
            }
        }
    } catch (error) {
        for (const category of edited) {
            const store = stores.get(category);
            store.setData(store.originalData);
        }
        for (const release of releases.values()) await release();
        throw error;
    }

    // ── Pass 2: save each category and release its lock ──
    const committed = [];
    const failed = [];
    const isFuture = scheduledDate > todayISOString();
    for (const category of categories) {
        const store = stores.get(category);
        const result = await store.save('Committing proposal...', { scheduledDate, note });
        if (result === false || store.isModified) {
            failed.push(category);
            store.setData(store.originalData);
        } else {
            committed.push(category);
            // A scheduled save keeps today's values and records pending entries: show the saved state
            if (isFuture) await store.load('Loading...');
        }
        await releases.get(category)();
    }

    if (committed.length > 0) {
        await Requests.markInventoryProposalCommitted(name, committed);
    }
    await reloadProposals();
    return { committed, failed };
}
