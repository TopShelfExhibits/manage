import { EditHistoryUtils, DEFAULT_INVENTORY_NOTE_MAX_LENGTH } from './metadata-utils.js';

/**
 * Inventory proposals: proposed inventory changes kept apart from real inventory until committed.
 * Plan: docs/notes/inventory-proposals-plan.md
 *
 * Stored one row per proposed item change in the CACHE tab below. Nothing else reads this tab and
 * it has no EditHistory column, so proposals never reach edit history, pending changes or reports.
 */

/** CACHE tab holding all proposals */
export const PROPOSALS_TAB_NAME = 'InventoryProposals';

/** Row object key → sheet header */
export const PROPOSAL_MAPPING = {
    proposal: 'Proposal',
    category: 'Category',
    itemNumber: 'ItemNumber',
    changes: 'Changes',
    updatedBy: 'UpdatedBy',
    updated: 'Updated',
    committedBy: 'CommittedBy',
    committed: 'Committed',
    // Set on every row of an archived proposal. Added after launch: a tab without these columns
    // reads them as blank (not archived), and the next write adds them.
    archivedBy: 'ArchivedBy',
    archived: 'Archived'
};

/** Inventory fields a proposal can change. Quantity is stored as a signed delta, others as the new value. */
export const PROPOSAL_FIELDS = ['quantity', 'description', 'notes', 'thumbnail'];

/** Lock namespace for editing a proposal (lock key: INVENTORY_PROPOSALS:<name>) */
export const PROPOSAL_LOCK_NAMESPACE = 'INVENTORY_PROPOSALS';

const PROPOSAL_NOTE_PREFIX = 'proposal: ';

// Proposal page row text fields → the key of the item's current value (a change when they differ).
// Thumbnail is present only for items whose tab has a Thumbnail column.
const TABLE_TEXT_FIELDS = { description: 'currentDescription', notes: 'currentNotes', thumbnail: 'currentThumbnail' };

const toNumber = (value) => {
    const n = parseFloat(value);
    return Number.isFinite(n) ? n : 0;
};
const formatDelta = (delta) => (delta > 0 ? `+${delta}` : String(delta));
const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const itemKey = (entry) => `${entry.category}\u0000${entry.itemNumber}`;
const newEntry = (proposal, category, itemNumber, changes, user, now) => ({
    proposal, category, itemNumber, changes: [...changes], updatedBy: user, updated: now, committedBy: '', committed: 0, archivedBy: '', archived: 0
});

export class ProposalUtils {
    /** URL segment for a proposal name: lowercase, non-alphanumerics as '-' */
    static slugify(name) {
        return String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    }

    /**
     * Longest proposal name: names fit the default commit note "proposal: <name>" within the
     * InventoryNoteMaxLength preference (25 → 15 characters).
     * @param {number} [noteMaxLength] - InventoryNoteMaxLength preference
     */
    static nameMaxLength(noteMaxLength = DEFAULT_INVENTORY_NOTE_MAX_LENGTH) {
        return Math.max(1, noteMaxLength - PROPOSAL_NOTE_PREFIX.length);
    }

    /**
     * Default commit note, e.g. "proposal: Spring buy"
     * @param {number} [noteMaxLength] - InventoryNoteMaxLength preference
     */
    static commitNote(name, noteMaxLength = DEFAULT_INVENTORY_NOTE_MAX_LENGTH) {
        return `${PROPOSAL_NOTE_PREFIX}${name}`.slice(0, noteMaxLength);
    }

    /** Signed text for a quantity change, e.g. "+8", "-2", "" for none */
    static formatQuantityChange(value) {
        const delta = toNumber(value);
        return delta === 0 ? '' : formatDelta(delta);
    }

    /**
     * Validate a name for a new proposal.
     * @param {string} name
     * @param {Array<string>} existingNames - Every proposal name, active and committed
     * @param {number} [noteMaxLength] - InventoryNoteMaxLength preference
     * @returns {string|null} Error message, or null when valid
     */
    static validateName(name, existingNames = [], noteMaxLength = DEFAULT_INVENTORY_NOTE_MAX_LENGTH) {
        const trimmed = String(name || '').trim();
        const maxLength = this.nameMaxLength(noteMaxLength);
        if (!trimmed) return 'Enter a proposal name';
        if (trimmed.length > maxLength) return `Use at most ${maxLength} characters`;
        const slug = this.slugify(trimmed);
        if (!slug) return 'Use at least one letter or number';
        if (existingNames.some(existing => this.slugify(existing) === slug)) return 'A proposal with this name already exists';
        return null;
    }

    /**
     * Parse sheet rows (PROPOSAL_MAPPING keys) into entries.
     * @returns {Array<{proposal, category, itemNumber, changes: Array<{n, ne}>, updatedBy, updated, committedBy, committed}>}
     */
    static parseRows(rows) {
        return (rows || [])
            .filter(row => row && row.proposal && row.category && row.itemNumber)
            .map(row => {
                let changes = [];
                try { changes = JSON.parse(row.changes || '[]'); } catch { /* unreadable row: no changes */ }
                return {
                    proposal: String(row.proposal),
                    category: String(row.category),
                    itemNumber: String(row.itemNumber),
                    changes: Array.isArray(changes) ? changes.filter(ch => ch && PROPOSAL_FIELDS.includes(ch.n)) : [],
                    updatedBy: row.updatedBy || '',
                    updated: Number(row.updated) || 0,
                    committedBy: row.committedBy || '',
                    committed: Number(row.committed) || 0,
                    archivedBy: row.archivedBy || '',
                    archived: Number(row.archived) || 0
                };
            });
    }

    /** Entries back to sheet rows (PROPOSAL_MAPPING keys) */
    static toRows(entries) {
        return entries.map(entry => ({
            proposal: entry.proposal,
            category: entry.category,
            itemNumber: entry.itemNumber,
            changes: JSON.stringify(entry.changes),
            updatedBy: entry.updatedBy || '',
            updated: entry.updated ? String(entry.updated) : '',
            committedBy: entry.committedBy || '',
            committed: entry.committed ? String(entry.committed) : '',
            archivedBy: entry.archivedBy || '',
            archived: entry.archived ? String(entry.archived) : ''
        }));
    }

    /** Entries of one proposal (names match ignoring case) */
    static entriesOf(entries, name) {
        return (entries || []).filter(entry => sameName(entry.proposal, name));
    }

    /** A proposal is committed when it has rows and every one of them is committed */
    static isCommitted(proposalEntries) {
        return proposalEntries.length > 0 && proposalEntries.every(entry => entry.committed);
    }

    /** A proposal is archived when its rows are (archiving marks every row; see setArchived) */
    static isArchived(proposalEntries) {
        return proposalEntries.some(entry => entry.archived);
    }

    /**
     * Group entries into proposals: active first (most recently updated first), then committed.
     * Archived proposals are included (archived set): lists hide them, while their names stay taken.
     * @returns {Array<{name, slug, entries, categories, itemCount, updatedBy, updated, committed, committedBy, archived, archivedBy}>}
     */
    static groupProposals(entries) {
        const byName = new Map();
        for (const entry of entries || []) {
            const key = entry.proposal.toLowerCase();
            if (!byName.has(key)) byName.set(key, { name: entry.proposal, slug: this.slugify(entry.proposal), entries: [] });
            byName.get(key).entries.push(entry);
        }
        return [...byName.values()]
            .map(proposal => {
                const newest = proposal.entries.reduce((a, b) => (b.updated > a.updated ? b : a));
                const lastCommit = this.isCommitted(proposal.entries)
                    ? proposal.entries.reduce((a, b) => (b.committed > a.committed ? b : a))
                    : null;
                const archive = proposal.entries.find(entry => entry.archived);
                return {
                    ...proposal,
                    categories: [...new Set(proposal.entries.map(entry => entry.category))],
                    itemCount: proposal.entries.length,
                    updatedBy: newest.updatedBy,
                    updated: newest.updated,
                    committed: lastCommit ? lastCommit.committed : 0,
                    committedBy: lastCommit ? lastCommit.committedBy : '',
                    archived: archive ? archive.archived : 0,
                    archivedBy: archive ? archive.archivedBy : ''
                };
            })
            .sort((a, b) => (!!a.committed - !!b.committed)
                || (a.committed ? b.committed - a.committed : b.updated - a.updated));
    }

    /** Active (uncommitted) entries, optionally only those of one proposal */
    static activeEntries(entries, name = null) {
        return (name === null ? (entries || []) : this.entriesOf(entries, name)).filter(entry => !entry.committed);
    }

    /**
     * Quantity changes of a proposal's active entries in one inventory tab, by item number.
     * @returns {Object<string, number>}
     */
    static quantityDeltas(entries, name, category) {
        return this.quantityDeltasByCategory(entries, name)[category] || {};
    }

    /**
     * Quantity changes of a proposal's active entries, by inventory tab, then item number.
     * @returns {Object<string, Object<string, number>>}
     */
    static quantityDeltasByCategory(entries, name) {
        const deltas = {};
        for (const entry of this.activeEntries(entries, name)) {
            const delta = toNumber(entry.changes.find(ch => ch.n === 'quantity')?.ne);
            if (!delta) continue;
            const tab = (deltas[entry.category] ||= {});
            tab[entry.itemNumber] = (tab[entry.itemNumber] || 0) + delta;
        }
        return deltas;
    }

    /**
     * Proposal changes from a saved inventory row to an edited one.
     * @returns {Array<{n, ne}>} quantity as a signed delta ("+8"), other fields as the new value
     */
    static diffRow(savedRow, editedRow) {
        const changes = [];
        for (const field of PROPOSAL_FIELDS) {
            const before = savedRow?.[field] ?? '';
            const after = editedRow?.[field] ?? '';
            if (String(before) === String(after)) continue;
            if (field === 'quantity') {
                const delta = toNumber(after) - toNumber(before);
                if (delta !== 0) changes.push({ n: field, ne: formatDelta(delta) });
            } else {
                changes.push({ n: field, ne: String(after) });
            }
        }
        return changes;
    }

    /**
     * An item's proposal changes with new changes merged in: each new change replaces the change
     * to the same field, and the item's other changes stay (one entry per item).
     * @param {Array<{n, ne}>} existing
     * @param {Array<{n, ne}>} incoming
     * @returns {Array<{n, ne}>}
     */
    static mergeChanges(existing, incoming) {
        const replaced = new Set((incoming || []).map(ch => ch.n));
        return [...(existing || []).filter(ch => !replaced.has(ch.n)), ...(incoming || [])];
    }

    /**
     * Replace a proposal's active entries with the changes in proposal page rows (save from the
     * proposal page). Rows without changes are dropped; an entry whose changes did not change keeps
     * its UpdatedBy/Updated. Other proposals and committed rows are kept. An archived proposal's
     * new entries are archived with it.
     * @throws {Error} When the proposal is committed
     */
    static replaceActiveEntries(entries, name, rows, user, now) {
        const own = this.entriesOf(entries, name);
        if (this.isCommitted(own)) throw new Error(`Proposal "${name}" is committed and can no longer be edited`);
        const storedName = own[0]?.proposal || String(name).trim();
        const archive = own.find(entry => entry.archived);
        const previous = new Map(this.activeEntries(own).map(entry => [itemKey(entry), entry]));
        // One entry per item, whatever the rows: the last row for an item wins (two entries would
        // apply its change twice at commit)
        const replacements = new Map();
        for (const row of rows || []) {
            const changes = this.changesFromTableRow(row);
            const key = itemKey(row);
            if (changes.length === 0) {
                replacements.delete(key);
                continue;
            }
            const before = previous.get(key);
            const entry = newEntry(storedName, row.category, row.itemNumber, changes, user, now);
            if (archive) Object.assign(entry, { archivedBy: archive.archivedBy, archived: archive.archived });
            if (before && JSON.stringify(before.changes) === JSON.stringify(changes)) {
                entry.updatedBy = before.updatedBy;
                entry.updated = before.updated;
            }
            replacements.delete(key);
            replacements.set(key, entry);
        }
        return [...entries.filter(entry => entry.committed || !sameName(entry.proposal, name)), ...replacements.values()];
    }

    /**
     * Archive a proposal, or restore it: marks or clears every one of its rows, active and committed.
     * @param {boolean} archived - true to archive, false to restore
     */
    static setArchived(entries, name, archived, user, now) {
        return entries.map(entry => (
            sameName(entry.proposal, name)
                ? { ...entry, archivedBy: archived ? user : '', archived: archived ? now : 0 }
                : entry
        ));
    }

    /** Mark a proposal's active rows in the given categories as committed */
    static markCommitted(entries, name, categories, user, now) {
        const committedTabs = new Set(categories);
        return entries.map(entry => (
            !entry.committed && committedTabs.has(entry.category) && sameName(entry.proposal, name)
                ? { ...entry, committedBy: user, committed: now }
                : entry
        ));
    }

    /**
     * Apply proposal changes to an inventory row (returns a new row). Only quantity is a delta;
     * text fields are set as-is, so a description like "-5 ft pole" is never read as a number.
     */
    static applyChanges(row, changes) {
        const next = { ...row };
        for (const ch of changes || []) {
            next[ch.n] = ch.n === 'quantity'
                ? EditHistoryUtils.applyNeValue(row?.quantity ?? '', ch.ne)
                : String(ch.ne ?? '');
        }
        return next;
    }

    /**
     * Proposal page row: the entry joined with the item's current inventory values.
     * Description, notes and thumbnail hold the proposed value (the current value when unchanged).
     * Thumbnail is present only for items whose tab has a Thumbnail column.
     */
    static toTableRow(entry, inventoryRow) {
        const change = (field) => entry.changes.find(ch => ch.n === field);
        const currentDescription = inventoryRow?.description ?? '';
        const currentNotes = inventoryRow?.notes ?? '';
        const thumbnail = inventoryRow && 'thumbnail' in inventoryRow
            ? { thumbnail: change('thumbnail') ? String(change('thumbnail').ne) : inventoryRow.thumbnail, currentThumbnail: inventoryRow.thumbnail }
            : {};
        return {
            ...thumbnail,
            category: entry.category,
            itemNumber: entry.itemNumber,
            currentQuantity: inventoryRow?.quantity ?? '',
            quantityChange: String(toNumber(change('quantity')?.ne)),
            description: change('description') ? String(change('description').ne) : currentDescription,
            notes: change('notes') ? String(change('notes').ne) : currentNotes,
            currentDescription,
            currentNotes,
            edithistory: inventoryRow?.edithistory ?? '',
            missing: !inventoryRow
        };
    }

    /** Changes described by a proposal page row (inverse of toTableRow) */
    static changesFromTableRow(row) {
        const changes = [];
        const delta = toNumber(row.quantityChange);
        if (delta !== 0) changes.push({ n: 'quantity', ne: formatDelta(delta) });
        for (const [field, current] of Object.entries(TABLE_TEXT_FIELDS)) {
            if (field in row && String(row[field] ?? '') !== String(row[current] ?? '')) {
                changes.push({ n: field, ne: String(row[field] ?? '') });
            }
        }
        return changes;
    }

    /**
     * Proposal page rows for a new proposal made of another proposal's unsaved edits (Split).
     * One row per item of either list, paired by category and item number; an item missing from a
     * list counts as having no change there (an added item, or one marked for removal: leave
     * marked rows out of editedRows).
     * - Quantity: the edit's change, `after - before`. Subtractions reverse it: the edits took
     *   that amount out of this proposal for the new one (+30 lowered to +20 gives +10).
     * - Text: where the edit changed the value, the edited value; subtractions take the value the
     *   edit replaced. Unedited text proposes no change. An item with no edit gets no change.
     * @param {Array<Object>} savedRows - The proposal's saved rows (store.originalData)
     * @param {Array<Object>} editedRows - Its edited rows, without those marked for removal
     * @param {boolean} [subtract=false] - The edits are subtractions
     * @returns {Array<Object>} Rows to save as the new proposal (rows without changes save nothing)
     */
    static splitRows(savedRows, editedRows, subtract = false) {
        const saved = new Map((savedRows || []).map(row => [itemKey(row), row]));
        const edited = new Map((editedRows || []).map(row => [itemKey(row), row]));
        return [...new Set([...edited.keys(), ...saved.keys()])].map(key => {
            const before = saved.get(key);
            const after = edited.get(key);
            const base = after || before;
            const delta = toNumber(after?.quantityChange) - toNumber(before?.quantityChange);
            const row = { ...base, quantityChange: String(subtract ? -delta : delta) };
            for (const [field, current] of Object.entries(TABLE_TEXT_FIELDS)) {
                if (!(field in base)) continue;
                const was = before ? before[field] : base[current];
                const is = after ? after[field] : base[current];
                row[field] = String(was ?? '') === String(is ?? '') ? base[current] : (subtract ? was : is);
            }
            return row;
        });
    }

    /**
     * A proposal page row with another proposal's row for the same item merged in (Merge):
     * quantity changes add up, and the source's text changes replace the target's.
     * @param {Object} target - The target proposal's row for the item
     * @param {Object} source - The source proposal's row
     * @returns {Object} The target row's new values
     */
    static mergeTableRow(target, source) {
        const merged = { ...target, quantityChange: String(toNumber(target.quantityChange) + toNumber(source.quantityChange)) };
        for (const [field, current] of Object.entries(TABLE_TEXT_FIELDS)) {
            if (field in source && String(source[field] ?? '') !== String(source[current] ?? '')) merged[field] = source[field];
        }
        return merged;
    }

    /**
     * Projected owned quantity on a date: current quantity, plus scheduled changes due by that
     * date, plus the proposal's change. Owned total, not availability (show usage not subtracted).
     * @param {Object} row - Proposal page row
     * @param {number} referenceDeciseconds - Projection date
     */
    static projectQuantity(row, referenceDeciseconds) {
        const { updatedItems } = EditHistoryUtils.applyPendingChangesToData(
            [{ quantity: row.currentQuantity, edithistory: row.edithistory }],
            referenceDeciseconds
        );
        return toNumber(updatedItems[0]?.quantity) + toNumber(row.quantityChange);
    }
}
