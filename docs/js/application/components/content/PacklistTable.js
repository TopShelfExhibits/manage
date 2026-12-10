import { html, TableComponent, Requests, getReactiveStore, NavigationRegistry, createAnalysisConfig, invalidateCache, Priority, undoRegistry, isMarkedForDeletion, readRowMetadata, writeRowMetadata, statusColor, severityColor, SEVERITY, getInventoryTabList, INVENTORY_TAB_PREFERENCES, reportIntegrityError } from '../../index.js';
import { resolveView } from '../../utils/views/resolveView.js';
import { printState } from '../../utils/printing.js';
import { InventorySelectorModal } from './InventorySelectorModal.js';
import { escapeHtml } from '../../utils/views/fieldFormat.js';
import { editLockMixin } from '../../utils/editLock.js';
import { packlistIndexResolutionMixin } from '../interface/IndexResolutionModal.js';

// Packlist Table Hamburger Menu Component
export const PacklistTableMenuComponent = {
    name: 'PacklistTableMenuComponent',
    props: {
        getTableRef: { type: Function, required: false }
    },
    inject: ['$modal'],
    computed: {
        menuItems() {
            return [
                { label: 'Refresh', action: 'refresh' },
                { label: 'Clear All Alerts', action: 'clearAllAlerts' },
                { label: 'Show All Groups', action: 'showAllGroups' },
                { label: 'Hide All Groups', action: 'hideAllGroups' }
            ];
        }
    },
    methods: {
        handleAction(action) {
            const table = this.getTableRef?.();
            switch (action) {
                case 'refresh':
                    if (table?.handleRefresh) {
                        table.handleRefresh();
                    }
                    this.$emit('close-modal');
                    break;
                case 'clearAllAlerts':
                    if (table?.clearAllAlerts) {
                        table.clearAllAlerts();
                    }
                    this.$emit('close-modal');
                    break;
                case 'showAllGroups':
                    if (table) {
                        table.itemGroupVisibilityOverride = 'open';
                        table.$nextTick(() => { table.itemGroupVisibilityOverride = null; });
                    }
                    this.$emit('close-modal');
                    break;
                case 'hideAllGroups':
                    if (table) {
                        table.itemGroupVisibilityOverride = 'closed';
                        table.$nextTick(() => { table.itemGroupVisibilityOverride = null; });
                    }
                    this.$emit('close-modal');
                    break;
                default:
                    this.$modal.alert(`Action ${action} not implemented yet.`, 'Info');
            }
        }
    },
    template: html`
        <ul>
            <li v-for="item in menuItems" :key="item.action">
                <button 
                    @click="handleAction(item.action)"
                    :disabled="item.disabled"
                    :class="item.class">
                    {{ item.label }}
                </button>
            </li>
        </ul>
    `
};

// Row Options Menu Component for selected rows
const RowOptionsMenuComponent = {
    props: {
        selectedRows: { type: Array, required: true },
        clearRowAlertsCallback: Function,
        highlightRowsCallback: Function
    },
    inject: ['$modal'],
    computed: {
        anyHighlighted() {
            return this.selectedRows.some(({ row }) => readRowMetadata(row).highlight?.class === 'yellow');
        },
        menuItems() {
            const highlightLabel = this.anyHighlighted ? 'Unhighlight row(s)' : 'Highlight row(s)';
            const highlightDesc = this.anyHighlighted 
                ? `Remove highlight from ${this.selectedRows.length} row(s)` 
                : `Highlight ${this.selectedRows.length} row(s) in yellow`;
            
            return [
                { label: 'Hide Alerts', action: 'hideAlerts', description: `Clear alerts from ${this.selectedRows.length} row(s)` },
                { label: highlightLabel, action: 'toggleHighlight', description: highlightDesc }
            ];
        }
    },
    methods: {
        handleAction(action) {
            switch (action) {
                case 'hideAlerts':
                    if (this.clearRowAlertsCallback) {
                        this.clearRowAlertsCallback(this.selectedRows);
                    }
                    this.$emit('close-modal');
                    break;
                case 'toggleHighlight':
                    if (this.highlightRowsCallback) {
                        this.highlightRowsCallback(this.selectedRows, this.anyHighlighted);
                    }
                    this.$emit('close-modal');
                    break;
                default:
                    this.$modal.alert(`Action ${action} not implemented yet.`, 'Info');
            }
        }
    },
    template: html`
        <ul>
            <li v-for="item in menuItems" :key="item.action">
                <button 
                    @click="handleAction(item.action)"
                    :disabled="item.disabled"
                    :class="item.class"
                    :title="item.description">
                    {{ item.label }}
                </button>
            </li>
        </ul>
    `
};

// Save: the lines whose item number the user changed while their text still describes the item
// before. Each line is a row of two cards, its current text and its new item's inventory
// description; the user picks one (colored, its header box checked; the other gray). The inventory
// description starts picked when only the item number changed (the user didn't also write their
// own text). onSave(selected) gets one boolean per line: true takes the inventory description.
// To be improved once new styling comes in.
const DescriptionUpdatesComponent = {
    props: ['updates', 'onSave'],
    data() {
        return { useInventory: this.updates.map(update => update.checked) };
    },
    methods: {
        save(useSelected) {
            this.$emit('close-modal');
            this.onSave(this.updates.map((_, i) => useSelected && this.useInventory[i]));
        }
    },
    // A click on a picked card's box leaves it picked (the box shows the pick; it never unpicks)
    template: html`
        <slot>
            <p>These lines name a different item than before. Pick the text to save for each line.</p>
            <div class="cards-grid two choices">
                <strong>Current text</strong>
                <strong>Inventory description</strong>
                <template v-for="(update, i) in updates" :key="i">
                    <div class="card clickable" :class="useInventory[i] ? 'gray' : 'orange'" @click="useInventory[i] = false">
                        <div class="content-header">
                            <input type="checkbox" :checked="!useInventory[i]" aria-label="Keep the current text" @click="$event.target.checked = true">
                        </div>
                        <div class="content">{{ update.current }}</div>
                    </div>
                    <div class="card clickable" :class="useInventory[i] ? 'purple' : 'gray'" @click="useInventory[i] = true">
                        <div class="content-header">
                            <input type="checkbox" :checked="useInventory[i]" aria-label="Use the inventory description" @click="$event.target.checked = true">
                        </div>
                        <div class="content">{{ update.suggested }}</div>
                    </div>
                </template>
            </div>
            <div class="button-bar">
                <button @click="save(true)">Save</button>
                <button @click="save(false)" class="gray">Save as is</button>
                <button @click="$emit('close-modal')" class="gray">Cancel</button>
            </div>
        </slot>
    `
};

// The analysis steps that read a line's Description and item number cheaply (no quantity checks)
const ITEM_STEPS = ['extractedItem', 'extractedQty'];

// Use getReactiveStore for packlist table data
// Item rows inside each crate (views-and-renderers-plan §4.12, §5). Resolved once and shared by
// every crate's nested table. Pack/Check are hidden on screen and shown in print (variants.print).
const PACKLIST_ITEMS_VIEW = {
    id: 'packlist-items',
    layout: 'table',
    hidden: ['Pack', 'Check', 'Extracted Item', 'Extracted Qty'],
    table: { hideRowsOnSearch: false },
    style: {
        '*': { width: 40, font: 'narrow' },
        'Description': { width: 200, font: '' },
        'Packing/shop notes': { width: 200, font: '' }
    },
    variants: { print: { hidden: ['Extracted Item', 'Extracted Qty'] } }
};

// Editable headers; edits apply only while the page is in edit mode (tableEditMode 'batch')
const CRATE_EDITABLE = ['Type', 'L', 'W', 'H', 'Weight'];
const ITEM_EDITABLE = ['Description', 'Packing/shop notes'];

// The crates table's row number column (drawn by the page: the visible row count)
const PIECE_NUMBER = 'Piece #';

// Width/font by header for the crates table (structural class packlist-table, R3.6)
function crateColumnStyle(label) {
    if (label === PIECE_NUMBER) return { width: 10, font: 'narrow' };
    const width = ['Description', 'Packing/shop notes'].includes(label) ? 200 : ['L', 'W', 'H'].includes(label) ? 20 : 40;
    const font = ['Pack', 'Check', 'Weight'].includes(label) ? 'narrow' : undefined;
    return font ? { width, font } : { width };
}

export const PacklistTable = {
    mixins: [editLockMixin, packlistIndexResolutionMixin],
    components: { TableComponent },
    inject: ['$modal', 'appContext', '$notify'],
    props: {
        content: { type: Object, required: false, default: () => ({}) },
        tabName: { type: String, default: '' },
        containerPath: { type: String, default: '' }
    },
    data() {
        return {
            packlistTableStore: null,
            databaseItemHeaders: null,
            NavigationRegistry,
            PIECE_NUMBER,
            editArea: 'packlists',
            editSubject: 'pack list',
            lockNamespace: 'PACK_LISTS',
            itemGroupVisibilityOverride: null,
            scheduleAttachment: null,
            checkingSave: false
        };
    },
    computed: {
        // Items view resolved once (print variant while printing); shared by all crates
        itemsResolved() {
            const fields = this.itemHeaders.map(key => ({ key, label: key, editable: ITEM_EDITABLE.includes(key) }));
            return resolveView(fields, PACKLIST_ITEMS_VIEW, { print: printState.active, editMode: this.tableEditMode });
        },
        tableEditMode() {
            return this.editMode ? 'batch' : 'none';
        },
        // Item headers hidden by the items view (screen: Pack, Check, Extracted…; print: Extracted…)
        hiddenColumns() {
            return this.itemHeaders.filter(k => this.itemsResolved.hidden.has(k));
        },
        // Crates view: the sheet's crate headers, in sheet order. Piece # and the nested item table
        // are page cells (#cell); the item table's cell spans the item headers after it.
        cratesResolved() {
            const fields = this.mainHeaders.map(key => ({ key, label: key, editable: CRATE_EDITABLE.includes(key) }));
            const style = {};
            for (const key of this.mainHeaders) style[key] = crateColumnStyle(key);
            if (style[PIECE_NUMBER]) style[PIECE_NUMBER].cell = 'slot';
            if (style[this.itemHeadersStart]) Object.assign(style[this.itemHeadersStart], { cell: 'slot', colspan: this.itemHeaders.length });
            return resolveView(fields, {
                id: 'packlist-crates',
                layout: 'table',
                className: 'packlist-table',
                columns: this.mainHeaders,
                style,
                table: { hideRowsOnSearch: false }
            }, { editMode: this.tableEditMode });
        },
        mainHeaders() {
            // Use headers from the first crate if available, else use default schema
            const crates = this.mainTableData;
            if (crates.length > 0 && Object.keys(crates[0]).length > 0) {
                return [...Object.keys(crates[0]), ...this.itemHeaders].filter(k => k !== 'Items').filter(k => !this.hiddenColumns.includes(k));
            }
            // Fallback to content headers if present
            if (this.content && this.content.length > 0 && Object.keys(this.content[0]).length > 0) {
                const headers = Object.keys(this.content[0]).filter(k => k !== 'Items');
                return [...headers, ...this.itemHeaders].filter(k => !this.hiddenColumns.includes(k));
            }
            // Default schema when no data is available
            return ['Piece #', 'Type', 'L', 'W', 'H', 'Weight', 'Pack', 'Check', 'Description', 'Packing/shop notes'];
        },
        mainTableData() {
            // Use the reactive array directly from the store
            if (this.packlistTableStore && Array.isArray(this.packlistTableStore.data)) {
                return this.packlistTableStore.data;
            }
            return [];
        },
        originalData() {
            if (this.packlistTableStore && Array.isArray(this.packlistTableStore.originalData)) {
                return JSON.parse(JSON.stringify(this.packlistTableStore.originalData));
            }
            return [];
        },
        // Loaded crates by row id, so a moved crate's item table compares with its own loaded items
        originalCratesById() {
            return new Map(this.originalData.map(crate => [crate?.AppData?._rowId, crate]));
        },
        // Loaded item lines by row id, in any crate (a line can move between crates)
        loadedItemsById() {
            const items = new Map();
            for (const crate of this.packlistTableStore?.originalData || []) {
                for (const item of crate?.Items || []) {
                    if (item?.AppData?._rowId) items.set(item.AppData._rowId, item);
                }
            }
            return items;
        },
        itemHeaders() {
            // Try to infer item headers from the first crate's Items array
            const crates = this.mainTableData;
            if (crates.length > 0 && Array.isArray(crates[0].Items) && crates[0].Items.length > 0) {
                return Object.keys(crates[0].Items[0]);
            }
            // fallback to content
            if (this.content && this.content.length > 0 && Array.isArray(this.content[0].Items) && this.content[0].Items.length > 0) {
                return Object.keys(this.content[0].Items[0]);
            }
            // Use database headers if available, otherwise use default schema
            return this.databaseItemHeaders || ['Pack', 'Check', 'Description', 'Packing/shop notes'];
        },
        itemHeadersStart() {
            return this.itemHeaders.filter(k => !this.hiddenColumns.includes(k))[0];
        },
        error() {
            return this.packlistTableStore ? this.packlistTableStore.error : null;
        },
        isLoading() {
            return this.packlistTableStore ? this.packlistTableStore.isLoading : false;
        },
        loadingMessage() {
            const store = this.packlistTableStore;
            if (store?.isAnalyzing && !store.isLoading) return store.analysisMessage || 'Analyzing data...';
            return store?.loadingMessage || 'Loading data...';
        },
        // Check if data has been modified (uses reactive store's computed property)
        isDirty() {
            return this.packlistTableStore?.isModified || false;
        },
        lockKey() {
            return this.tabName;
        },
        activeStore() {
            return this.packlistTableStore;
        },
        hasExternalConflict() {
            return this.packlistTableStore?.externalConflict ?? false;
        },
        banners() {
            const banners = [
                {
                    key: 'error',
                    severity: SEVERITY.critical,
                    message: `Error: ${this.error}`,
                    visible: !!this.error
                },
                this.editBanner,
                {
                    key: 'conflict',
                    severity: SEVERITY.critical,
                    message: 'Another session changed this data while you have unsaved edits. Save to keep your changes or discard them.',
                    visible: this.hasExternalConflict,
                    action: {
                        label: 'Discard', fn: () =>
                            this.$modal.confirm(
                                'Are you sure you want to discard your changes?',
                                () => {
                                    this.packlistTableStore?.load('Reloading...');
                                },
                                null,
                                'Discard Changes',
                                'Discard',
                                'Cancel'
                            )
                    }
                }
            ];
            
            // Add schedule attachment banners
            if (this.scheduleAttachment && !this.scheduleAttachment.attached && this.scheduleAttachment.hasIdentifierParts) {
                const clientIssue = this.scheduleAttachment.clientIssue;
                const showIssue = this.scheduleAttachment.showIssue;
                
                if (clientIssue) {
                    banners.push({
                        key: 'client-missing',
                        severity: SEVERITY.critical,
                        message: 'Client missing from production schedule index',
                        visible: true,
                        dismissible: true,
                        action: {
                            label: 'Resolve',
                            fn: () => this.openPacklistIndexResolutionModal(this.tabName, 'client', clientIssue.rawValue)
                        }
                    });
                }
                
                if (showIssue) {
                    banners.push({
                        key: 'show-missing',
                        severity: SEVERITY.critical,
                        message: 'Show missing from production schedule index',
                        visible: true,
                        dismissible: true,
                        action: {
                            label: 'Resolve',
                            fn: () => this.openPacklistIndexResolutionModal(this.tabName, 'show', showIssue.rawValue)
                        }
                    });
                }
                
                // If suffix variant found, prompt user to confirm the link
                const suggestedMatch = this.scheduleAttachment.suggestedMatch;
                if (suggestedMatch) {
                    banners.push({
                        key: 'suggested-match',
                        severity: SEVERITY.critical,
                        message: `Possible schedule match: "${suggestedMatch}"`,
                        visible: true,
                        dismissible: true,
                        action: {
                            label: 'Link',
                            fn: () => this.openSuggestedMatchModal(this.tabName, suggestedMatch)
                        }
                    });
                } else if (!clientIssue && !showIssue) {
                    banners.push({
                        key: 'not-on-schedule',
                        severity: SEVERITY.critical,
                        message: 'Packlist not found on production schedule',
                        visible: true,
                        dismissible: true
                    });
                }
            }
            
            return banners;
        },
        
        // Edit mode was asked for (the edit URL parameter)
        editRequested() {
            let path = this.containerPath;
            if (!path && this.tabName) {
                path = `packlist/${this.tabName}`;
            }
            const params = NavigationRegistry.getParametersForContainer(
                path,
                this.appContext?.currentPath
            );
            // Handle both boolean true and string "true" from URL parameters
            return params?.edit === true || params?.edit === 'true';
        },
        // Edit mode: asked for, and the page may edit (edit access, the lock free). While someone
        // else holds the lock the page shows read-only, and returns to editing when it's released.
        editMode() {
            return this.editRequested && this.allowEdit;
        },
        // Unsaved edits (a restored backup) open edit mode once the page may edit
        needsEditParam() {
            return !!this.tabName && this.isDirty && !this.editRequested && this.allowEdit;
        }
    },
    watch: {
        banners: {
            handler(newBanners) {
                this.$notify.setBanners(this.containerPath, newBanners);
            },
            immediate: true
        },
        // Entering edit is a parameter-only change (the page isn't remounted): re-check the lock
        editRequested(isEdit) {
            if (isEdit && this.tabName) this.checkLockStatus();
        },
        needsEditParam(needed) {
            if (!needed) return;
            const editPath = NavigationRegistry.buildPathWithCurrentParams(
                `packlist/${this.tabName}`,
                this.appContext?.currentPath,
                { edit: true }
            );
            this.$emit('navigate-to-path', { targetPath: editPath, replaceHistory: true });
        }
    },
    beforeUnmount() {
        this.$notify.clearBanners(this.containerPath);
    },
    async mounted() {
        // Initialize store if tabName is available
        if (this.tabName) {
            this.initializeStore();
            await this.checkLockStatus();
        }

        // Watch for tabName changes to handle direct URL navigation
        this.$watch('tabName', async (newTabName) => {
            if (newTabName && !this.packlistTableStore) {
                this.initializeStore();
                await this.checkLockStatus();
            }
        }, { immediate: true });
        
        // Watch for store loading completion to check schedule attachment
        this.$watch(() => this.packlistTableStore?.isLoading, async (isLoading, wasLoading) => {
            if (wasLoading && !isLoading && this.tabName) {
                // Store just finished loading, check schedule attachment
                try {
                    this.scheduleAttachment = await Requests.getPacklistScheduleAttachment(this.tabName);
                } catch (error) {
                    console.error('[PacklistTable] Failed to check schedule attachment:', error);
                }
            }
        });
    },
    methods: {
        isMarkedForDeletion,
async _reloadAfterPacklistAttachmentChange(packlistTitle) {
            this.scheduleAttachment = await Requests.getPacklistScheduleAttachment(packlistTitle);
        },
        initializeStore() {
            if (!this.tabName) return;
            
            // Create analysis configuration for item extraction
            const analysisConfig = [
                // Extract item number from Description and store in 'Extracted Item' column
                createAnalysisConfig(
                    Requests.extractItemNumber,
                    'extractedItem',
                    'Extracting item numbers...',
                    ['Description', 'Packing/shop notes'], // Try Description first, then notes
                    [],
                    'Extracted Item', // Target column name
                    false,
                    Priority.ANALYSIS,
                    false,
                    false // nonessential
                ),
                
                // Extract quantity from Description and store in 'Extracted Qty' column  
                createAnalysisConfig(
                    Requests.extractQuantity,
                    'extractedQty',
                    'Extracting quantities...',
                    ['Description', 'Packing/shop notes'], // Try Description first, then notes
                    [],
                    'Extracted Qty', // Target column name
                    false,
                    Priority.ANALYSIS,
                    false,
                    false // nonessential
                ),

                // Compare descriptions and store alert in AppData if mismatch
                createAnalysisConfig(
                    Requests.checkDescriptionMatch,
                    'descriptionAlert',
                    'Checking description match...',
                    ['Extracted Item', 'Description', 'Packing/shop notes'],
                    [],
                    null,
                    false,
                    Priority.ANALYSIS,
                    true, // extractColumnsAsObject
                    false // nonessential
                ),

                // Check inventory levels and create alerts for low quantities
                createAnalysisConfig(
                    Requests.checkInventoryLevel,
                    'inventoryAlert',
                    'Checking inventory levels...',
                    ['Description', 'Packing/shop notes'], // Source columns for nested detection (use existing columns, not generated ones)
                    [this.tabName], // Additional parameter: current project ID
                    null, // No targetColumn - results go to AppData
                    ['Extracted Item'], // passFields: only the field it reads (a stable cache key)
                    Priority.ANALYSIS,
                    false,
                    false // nonessential
                ),

                // Check declared variant counts (inventory description) against this and overlapping shows
                createAnalysisConfig(
                    Requests.checkVariantLevel,
                    'variantAlert',
                    'Checking variant quantities...',
                    ['Description', 'Packing/shop notes'],
                    [this.tabName],
                    null,
                    ['Extracted Item', 'Description', 'Packing/shop notes'], // passFields: the fields it reads
                    Priority.ANALYSIS,
                    false,
                    false // nonessential
                ),

                // Check edit history source flow and flag rows changed in CAD after prior web/app edits
                createAnalysisConfig(
                    Requests.checkCadSourceHistory,
                    'cadSourceAlert',
                    'Checking CAD source history...',
                    'edithistory',
                    [],
                    null,
                    false,
                    Priority.ANALYSIS,
                    false,
                    false // nonessential
                )
            ];
            
            // Pass Requests.savePackList as the save function with analysis
            this.packlistTableStore = getReactiveStore(
                Requests.getPackList,
                Requests.savePackList,
                [this.tabName],
                analysisConfig // Add analysis configuration
            );
            
            // Load database headers
            this.loadItemHeaders();
        },
        async loadItemHeaders() {
            if (!this.tabName) return;
            try {
                this.databaseItemHeaders = await Requests.getItemHeaders(this.tabName);
            } catch (error) {
                console.warn('Failed to load item headers from database:', error);
                this.databaseItemHeaders = ['Pack', 'Check', 'Description', 'Packing/shop notes'];
            }
        },
        async handleRefresh() {
            // create a function for use in the modal
            const refreshData = async () => {
                // Invalidate cache for database first, then API call for the current pack list in case it was empty
                // Clear undo/redo history for this route
                const routeKey = this.appContext?.currentPath?.split('?')[0];
                if (routeKey) {
                    undoRegistry.clearRouteHistory(routeKey);
                }
                invalidateCache([
                    { namespace: 'database', methodName: 'getData', args: ['PACK_LISTS', this.tabName] },
                ], true);
                this.packlistTableStore?.load('Refreshing data...');
            };
            
            // if not in edit mode, just refresh the data
            if (!this.editMode) {
                await refreshData();
            } else {
                this.$modal.confirm(
                    'This removes undo history and clears unsaved changes.',
                    () => {
                        refreshData();
                    },
                    null,
                    'Refresh Data',
                    'Refresh Data',
                    'Cancel'
                );
            }
        },
        
        // cell-edit contract: (rowIndex, columnKey, value). The value shows at once (editWithLock);
        // if someone else holds the lock it's put back, and the page shows read-only.
        async handleCellEdit(rowIdx, colKey, value) {
            await this.editCell(colKey && this.mainTableData[rowIdx], colKey, value);
        },
        // An item line's cell edit (the crate's nested table)
        async handleItemCellEdit(crate, itemRowIdx, colKey, value) {
            const item = colKey && crate?.Items?.[itemRowIdx];
            // The text before the user's first change to it, which description suggestions compare with
            if (item?.AppData && colKey === 'Description' && !('descriptionBefore' in item.AppData)) {
                item.AppData.descriptionBefore = item.Description || '';
            }
            await this.editCell(item, colKey, value);
        },
        async editCell(row, colKey, value) {
            if (!row) return;
            const previous = row[colKey];
            await this.editWithLock(() => { row[colKey] = value; }, () => { row[colKey] = previous; }, { action: 'edit' });
        },
        // The tables' edit gate (TableComponent lockEdit) for the row changes they make themselves:
        // drop, paste, mark for deletion, group. A refused lock puts back every unsaved edit, as a
        // refused lock does for the page (editLock.js handleLockState): none of them could be saved.
        lockTableEdit(apply) {
            return this.editWithLock(apply, () => this.discardUnsavedEdits(), { action: 'edit' });
        },
        discardUnsavedEdits() {
            const store = this.packlistTableStore;
            if (store) store.setData(store.originalData);
        },
        async handleAddCrate() {
            const store = this.packlistTableStore;
            if (!store) return;
            const crate = {};
            this.mainHeaders.filter(h => h !== 'Items').forEach(label => { crate[label] = ''; });
            crate['Piece #'] = this.mainTableData.length + 1;
            crate.Items = [];
            await this.editWithLock(
                () => store.addRow(crate),
                () => {
                    const index = store.indexOfRow(crate);
                    if (index !== -1) store.data.splice(index, 1);
                },
                { action: 'add crates', undo: 'add-row' }
            );
        },
        // Add an item line to a crate (the store's addNestedRow), through the lock
        async insertItem(crateIdx, itemObj, position = null) {
            const store = this.packlistTableStore;
            const crate = store?.data[crateIdx];
            if (!crate) return;
            await this.editWithLock(
                () => store.addNestedRow(crateIdx, 'Items', itemObj, null, position),
                () => {
                    const items = crate.Items || [];
                    const index = items.findIndex(item => item?.AppData?._rowId === itemObj.AppData?._rowId);
                    if (index !== -1) items.splice(index, 1);
                },
                { action: 'add items', undo: 'add-nested-row' }
            );
        },
        handleAddItem(crateIdx, position = null) {
            // Immediately show inventory selector modal
            // position: { position: 'above'|'below', targetIndex: number } or null
            this.showInventorySelector(crateIdx, position);
        },
        
        addEmptyItem(crateIdx, position = null) {
            const itemObj = {};
            this.itemHeaders.forEach(label => { itemObj[label] = ''; });
            return this.insertItem(crateIdx, itemObj, position);
        },
        
        // Pick an item from inventory (or an empty row) for a crate; quantities as of the ship date
        // position: { position: 'above'|'below', targetIndex: number } or null
        showInventorySelector(crateIdx, position = null) {
            const tabName = this.tabName;
            this.$modal.custom(InventorySelectorModal, {
                onItemSelected: (item) => this.addItemFromInventory(crateIdx, item, position),
                onAddEmpty: () => this.addEmptyItem(crateIdx, position),
                loadReferenceDate: () => Requests.getProjectShipDate(tabName),
                size: 'page',
                tall: true
            }, 'Add Item');
        },

        async addItemFromInventory(crateIdx, inventoryItem, position = null) {
            // Create a new item row populated with inventory data
            // position: { position: 'above'|'below', targetIndex: number } or null
            const itemHeaders = this.itemHeaders;
            const itemObj = {};
            
            // Initialize all fields to empty string
            itemHeaders.forEach(label => {
                itemObj[label] = '';
            });
            
            // Populate with inventory data
            // Format: (1) ITEM# Description
            // Description-only tabs (InventoryDescriptionOnly preference) add just the description, no item# or stub
            const itemNumber = inventoryItem.itemNumber || '';
            const description = inventoryItem.description || '';
            const itemTab = await Requests.getTabNameForItem(itemNumber).catch(() => null);
            const descriptionOnlyTabs = getInventoryTabList(INVENTORY_TAB_PREFERENCES.descriptionOnly);
            const formattedDescription = (itemTab && descriptionOnlyTabs.includes(itemTab))
                ? description
                : `(1) ${itemNumber} ${description}`;
            
            // Set the description field
            if (itemHeaders.includes('Description')) {
                itemObj['Description'] = formattedDescription;
            }
            
            // Set quantity if there's a field for it
            if (itemHeaders.includes('Qty')) {
                itemObj['Qty'] = '1';
            }
            
            await this.insertItem(crateIdx, itemObj, position);
        },

        // ── Description updates when an item number changes ─────────────────────────────────
        // Leaving a line's Description offers its new item's inventory description when the user
        // changed the item number (an inline card, never a modal); Save lists the ones still open.
        // Dismissals ("Keep my text") and suggestions live in AppData, which is never saved.

        /** The suggestion alert for a line's text change (Requests.suggestDescriptionUpdate), or null. */
        async descriptionSuggestion(previousText, text) {
            try {
                return await Requests.suggestDescriptionUpdate(previousText, text);
            } catch (error) {
                // A hint: its failure never blocks editing or saving
                reportIntegrityError(error, { source: 'description suggestion' });
                console.error('[PacklistTable] Description suggestion failed:', error);
                return null;
            }
        },

        /**
         * Re-run a line's item analysis from its current text. A line that now names another item
         * drops its quantity alerts, which describe the item before: Save's re-check brings them back.
         */
        async refreshItemAnalysis(item, crate, steps) {
            const before = item['Extracted Item'];
            await this.packlistTableStore?.reanalyzeRow(item, crate, steps);
            if (item['Extracted Item'] !== before && item.AppData) {
                delete item.AppData.inventoryAlert;
                delete item.AppData.variantAlert;
            }
        },

        // Focus left an item cell: a Description the user changed is checked against the text last
        // checked (at first, the text before their change)
        async handleItemCellBlur(crate, itemRowIdx, key) {
            const item = key === 'Description' && crate?.Items?.[itemRowIdx];
            if (!item?.AppData || !this.editMode || item.AppData.descriptionBefore === undefined) return;
            const text = item.Description || '';
            const previous = item.AppData.checkedDescription ?? item.AppData.descriptionBefore;
            if (text === previous) return;
            item.AppData.checkedDescription = text;

            const suggestion = await this.descriptionSuggestion(previous, text);
            const offer = !!suggestion && item.AppData.keptDescription !== suggestion.to;
            await this.refreshItemAnalysis(item, crate, offer ? ITEM_STEPS : [...ITEM_STEPS, 'descriptionAlert']);
            // Not when the text changed meanwhile (an update applied, or more typing)
            if (offer && item.Description === text) item.AppData.descriptionAlert = suggestion;
        },

        /** The changed lines Save should ask about: their item number changed and nobody kept the text. */
        async findDescriptionUpdates() {
            const lines = [];
            for (const crate of this.mainTableData) {
                if (isMarkedForDeletion(crate)) continue;
                for (const item of crate.Items || []) {
                    if (isMarkedForDeletion(item)) continue;
                    // A loaded line compares with its loaded text; a new line with its text before the
                    // user changed it (an added or pasted line's own text is no change)
                    const loaded = this.loadedItemsById.get(item.AppData?._rowId);
                    const previous = loaded ? loaded.Description || '' : item.AppData?.descriptionBefore;
                    const text = item.Description || '';
                    if (previous !== undefined && text && text !== previous) lines.push({ crate, item, previous, text });
                }
            }
            const checked = await Promise.all(lines.map(async line => ({ ...line, suggestion: await this.descriptionSuggestion(line.previous, line.text) })));
            return checked.filter(({ item, suggestion }) => suggestion && item.AppData?.keptDescription !== suggestion.to);
        },

        /** Give lines their suggested descriptions: one edit, one undo step. */
        applyDescriptionUpdates(lines) {
            const before = lines.map(({ item }) => ({ item, text: item.Description, alert: item.AppData?.descriptionAlert }));
            return this.editWithLock(
                () => lines.forEach(({ item, suggestion }) => {
                    item.Description = suggestion.suggestedDescription;
                    if (item.AppData) delete item.AppData.descriptionAlert;
                }),
                () => before.forEach(({ item, text, alert }) => {
                    item.Description = text;
                    if (alert && item.AppData) item.AppData.descriptionAlert = alert;
                }),
                { action: 'update descriptions', undo: 'restore' }
            );
        },

        /** Keep a line's own text for its item: no card, and Save doesn't ask again. */
        keepDescription(item, itemNumber) {
            if (!item.AppData) item.AppData = {};
            item.AppData.keptDescription = itemNumber;
            delete item.AppData.descriptionAlert;
        },

        // Save asks first about lines whose item number changed (the edit just made included: its
        // cell may not have reported leaving yet when Save is clicked)
        async handleSave() {
            if (!this.packlistTableStore || this.checkingSave) return;
            this.checkingSave = true;
            let lines;
            try {
                lines = await this.findDescriptionUpdates();
            } finally {
                this.checkingSave = false;
            }
            if (!lines.length) return this.saveWithConflictCheck();

            this.$modal.custom(DescriptionUpdatesComponent, {
                updates: lines.map(({ text, suggestion }) => ({
                    current: text,
                    suggested: suggestion.suggestedDescription,
                    checked: !suggestion.textEdited
                })),
                onSave: async (selected) => {
                    const chosen = lines.filter((_, i) => selected[i]);
                    lines.filter((_, i) => !selected[i]).forEach(({ item, suggestion }) => this.keepDescription(item, suggestion.to));
                    if (chosen.length && !(await this.applyDescriptionUpdates(chosen))) return;
                    // The lines' item numbers, for what reads them after the save
                    lines.forEach(({ item, crate }) => this.refreshItemAnalysis(item, crate, ITEM_STEPS));
                    await this.saveWithConflictCheck();
                },
                modalClass: 'reading-menu',
                size: 'wide'
            }, 'Item numbers changed');
        },
        async saveWithConflictCheck() {
            if (!this.packlistTableStore) return;
            if (this.hasExternalConflict) {
                this.$modal.confirm(
                    'Another session changed this data. Saving will overwrite their changes.',
                    async () => {
                        await this.packlistTableStore.save('Saving packlist...');
                    },
                    null,
                    'External Changes Detected',
                    'Save Anyway',
                    'Cancel'
                );
                return;
            }
            await this.packlistTableStore.save('Saving packlist...');
        },


        /**
         * Card colour of an analysis alert: its severity's colour (application/utils/severity.js).
         * An alert without a severity shows as critical.
         * @param {Object} alert
         * @returns {string} Color class name for the card
         */
        getAlertColor(alert) {
            return statusColor(alert) || severityColor(SEVERITY.critical);
        },

        getRowGrouping(row) {
            return readRowMetadata(row).grouping || null;
        },

        isGroupMasterRow(row) {
            const grouping = this.getRowGrouping(row);
            return grouping?.isGroupMaster === true;
        },

        getGroupChildRows(sourceArray, groupId) {
            if (!Array.isArray(sourceArray) || !groupId) return [];
            return sourceArray.filter(item => {
                const grouping = this.getRowGrouping(item);
                return grouping && grouping.groupId === groupId && grouping.isGroupMaster !== true;
            });
        },

        getAlertItemNumber(item) {
            const extracted = String(item?.['Extracted Item'] || '').trim();
            if (extracted) return extracted;

            const description = String(item?.Description || '').trim();
            const prefixedMatch = description.match(/^\(\s*\d+\s*\)\s*([^\s]+)/);
            if (prefixedMatch && prefixedMatch[1]) return prefixedMatch[1];

            return 'Unknown Item';
        },

        getAlertEntriesForItem(item, isSurfaced = false) {
            if (!item?.AppData || typeof item.AppData !== 'object') return [];

            return Object.entries(item.AppData)
                .filter(([key, value]) => value && typeof value === 'object' && value.message && !key.endsWith('_error'))
                .map(([key, alert]) => {
                    const itemNumber = this.getAlertItemNumber(item);
                    const message = isSurfaced ? `Item ${itemNumber}: ${alert.message}` : alert.message;

                    return {
                        key,
                        alert,
                        sourceItem: item,
                        message,
                        clickable: !!alert.clickable,
                        isSurfaced
                    };
                });
        },

        dedupeAlertEntries(entries) {
            if (!Array.isArray(entries) || entries.length === 0) return [];

            const seen = new Set();
            return entries.filter(entry => {
                const signature = [
                    entry?.isSurfaced ? 'surfaced' : 'row',
                    entry?.key || '',
                    entry?.message || ''
                ].join('|');

                if (seen.has(signature)) {
                    return false;
                }

                seen.add(signature);
                return true;
            });
        },

        getSurfacedAlertsForRow(sourceArray, row, areGroupMembersHidden = false) {
            if (!areGroupMembersHidden || !this.isGroupMasterRow(row)) {
                return [];
            }

            const grouping = this.getRowGrouping(row);
            const childRows = this.getGroupChildRows(sourceArray, grouping?.groupId);
            const surfacedChildAlerts = childRows.flatMap(child => this.getAlertEntriesForItem(child, true));

            return this.dedupeAlertEntries(surfacedChildAlerts);
        },

        shouldShowshowGroupCard(sourceArray, row, areGroupMembersHidden = false) {
            return this.getSurfacedAlertsForRow(sourceArray, row, areGroupMembersHidden).length > 0;
        },

        getRenderableAlertsForRow(sourceArray, row, areGroupMembersHidden = false) {
            const ownAlerts = this.getAlertEntriesForItem(row, false);
            const surfacedAlerts = this.getSurfacedAlertsForRow(sourceArray, row, areGroupMembersHidden);

            return this.dedupeAlertEntries([...ownAlerts, ...surfacedAlerts]);
        },

        clearAlertsFromItem(item) {
            if (!item?.AppData || typeof item.AppData !== 'object') return;

            Object.keys(item.AppData).forEach(key => {
                const value = item.AppData[key];
                if (value && typeof value === 'object' && value.message && !key.endsWith('_error')) {
                    delete item.AppData[key];
                }
            });
        },

        /**
         * Clear all alerts from all items in the table
         */
        clearAllAlerts() {
            if (!this.mainTableData || this.mainTableData.length === 0) {
                return;
            }

            // Iterate through all crates
            this.mainTableData.forEach(crate => {
                if (crate.Items && Array.isArray(crate.Items)) {
                    // Iterate through all items in the crate
                    crate.Items.forEach(item => {
                        this.clearAlertsFromItem(item);
                    });
                }
            });
        },

        /**
         * Handle click on an alert card
         * @param {Object} item - The item row containing the alert
         * @param {string} alertKey - The AppData key for this alert
         * @param {Object} alert - The alert object that was clicked
         */
        handleAlertClick(item, alertKey, alert) {
            // Handle different types of alerts
            if (alert.details) {
                // Variant alerts explain themselves, then lead to where they're resolved: an
                // undeclared variant to its base item's row (to declare it), a shortage to the
                // base item's timeline over this show
                const undeclared = alert.type === 'undeclared variant';
                this.$modal.confirm(
                    escapeHtml(alert.details),
                    () => undeclared ? this.navigateToInventoryItem(item) : this.navigateToInventoryDetails(item),
                    null,
                    alert.message,
                    undeclared ? 'Open item' : 'View timeline',
                    'Close'
                );
            } else if (alertKey === 'descriptionAlert' || alert.type === 'description mismatch') {
                this.showDescriptionMismatchModal(item, alert);
            } else if (alertKey === 'inventoryAlert' || ['item shortage', 'item warning', 'low-inventory'].includes(alert.type)) {
                this.navigateToInventoryDetails(item);
            } else if (alertKey === 'cadSourceAlert' || alert.type === 'cad-source-change') {
                this.showCadSourceRestoreModal(item, alert);
            } else {
                // Generic alert display
                this.$modal.alert(alert.message, alert.type || 'Info');
            }
        },

        /**
         * Apply a set of field changes to an item, capturing an undo snapshot first.
         * Used by modal callbacks to ensure undo is always recorded.
         * @param {Object} item - Reactive item object to mutate
         * @param {Array<{n: string, o: *}>} changes - Field changes: n=field name, o=value to apply
         * @param {string} alertKey - AppData key to clear after applying (e.g. 'cadSourceAlert')
         */
        applyItemChanges(item, changes, alertKey) {
            const fields = (Array.isArray(changes) ? changes : []).filter(change => change && change.n !== undefined);
            const before = fields.map(({ n }) => [n, item[n]]);
            const alert = alertKey ? item.AppData?.[alertKey] : undefined;
            return this.editWithLock(
                () => {
                    fields.forEach(({ n, o }) => { item[n] = o; });
                    if (alertKey && item.AppData) delete item.AppData[alertKey];
                },
                () => {
                    before.forEach(([n, value]) => { item[n] = value; });
                    if (alert && item.AppData) item.AppData[alertKey] = alert;
                },
                { action: 'edit', undo: 'restore' }
            );
        },

        /**
         * Show modal with pre-CAD edit context and option to restore previous values.
         * @param {Object} item - The item with CAD-source alert
         * @param {Object} alert - CAD alert payload from analysis
         */
        showCadSourceRestoreModal(item, alert) {
            const CadSourceRestoreComponent = {
                props: ['alert', 'editMode', 'onRestore', 'onClearAlert'],
                computed: {
                    previousSummary() {
                        return this.alert?.previousWebSummary || 'unknown';
                    },
                    restoreChanges() {
                        const changes = this.alert?.restoreChanges;
                        if (!Array.isArray(changes) || changes.length === 0) return [];
                        return changes;
                    }
                },
                methods: {
                    restore() {
                        if (!this.editMode) {
                            return;
                        }
                        if (this.onRestore) {
                            this.onRestore();
                        }
                        this.$emit('close-modal');
                    },
                    clearAlert() {
                        if (this.onClearAlert) {
                            this.onClearAlert();
                        }
                        this.$emit('close-modal');
                    },
                    close() {
                        this.$emit('close-modal');
                    }
                },
                template: html`
                    <slot>
                        <div>
                            <p>{{ alert.message }}</p>
                            <p>Previously: {{ previousSummary }}</p>
                            <div v-if="restoreChanges.length > 0">
                                <p>Restoring to:</p>
                                <p v-for="change in restoreChanges" :key="change.n">
                                    <strong>{{ change.n }}:</strong> {{ change.o }}
                                </p>
                            </div>
                        </div>
                        <div class="button-bar">
                            <button @click="restore" :disabled="!editMode" :title="!editMode ? 'Enable edit mode to restore values' : 'Restore values from before CAD changes'">Restore</button>
                            <button @click="clearAlert" class="gray">Clear Alert</button>
                            <button @click="close" class="gray">Close</button>
                        </div>
                    </slot>
                `
            };

            this.$modal.custom(CadSourceRestoreComponent, {
                alert,
                editMode: this.editMode,
                onRestore: () => {
                    if (!item || !Array.isArray(alert?.restoreChanges)) return;
                    this.applyItemChanges(item, alert.restoreChanges, 'cadSourceAlert');
                },
                onClearAlert: () => {
                    if (!item?.AppData) return;
                    delete item.AppData.cadSourceAlert;
                },
                modalClass: 'reading-menu',
                size: 'wide'
            }, 'CAD Source Change');
        },

        /**
         * Show detailed modal for description mismatch alerts, and for the suggestion offered when the
         * user changed a line's item number ('item changed': its suggestedDescription is the update)
         * @param {Object} item - The item with the mismatch
         * @param {Object} alert - The alert data
         */
        showDescriptionMismatchModal(item, alert) {
            // A variant line keeps its variant (CAB-004b) when its description is updated
            const itemNumber = alert.to || alert.variant || item['Extracted Item'] || 'Unknown';
            const extractedQty = item['Extracted Qty'] || '1';
            const newDescription = alert.suggestedDescription || `(${extractedQty}) ${itemNumber} ${alert.inventoryDescription || 'N/A'}`;

            const DescriptionMismatchComponent = {
                props: ['item', 'alert', 'editMode', 'onUpdate', 'onKeep'],
                computed: {
                    packlistDescription() {
                        return this.alert.packlistDescription || this.item.Description || 'N/A';
                    },
                    inventoryDescription() {
                        return this.alert.inventoryDescription || 'N/A';
                    }
                },
                methods: {
                    choose(action) {
                        action?.();
                        this.$emit('close-modal');
                    }
                },
                template: html`
                    <slot>
                        <div>
                            <p>Current Description:</p>
                            <div class="card orange">{{ packlistDescription }}</div>
                        </div>
                        <div>
                            <p>Inventory Description:</p>
                            <div class="card purple">{{ inventoryDescription }}</div>
                        </div>
                        <div v-if="editMode" class="button-bar">
                            <button @click="choose(onUpdate)">Update Description</button>
                            <button @click="choose(onKeep)" class="gray">Keep my text</button>
                            <button @click="choose()" class="gray">Cancel</button>
                        </div>
                    </slot>
                `
            };

            this.$modal.custom(DescriptionMismatchComponent, {
                item: item,
                alert: alert,
                editMode: this.editMode,
                onUpdate: () => this.applyItemChanges(item, [{ n: 'Description', o: newDescription }], 'descriptionAlert'),
                onKeep: () => this.keepDescription(item, itemNumber),
                modalClass: 'reading-menu',
                size: 'wide'
            }, `${itemNumber}`);
        },

        /**
         * Navigate to inventory item timeline page for an item
         * @param {Object} item - The item to view details for
         */
        async navigateToInventoryDetails(item) {
            const itemNumber = item['Extracted Item'];

            if (!itemNumber) {
                console.warn('Cannot navigate to details: no item number found');
                return;
            }

            // Resolve the inventory category tab for this item so we can build the correct path
            let tabName = item.AppData?.tabName || item.tabName || null;
            if (!tabName) {
                try {
                    tabName = await Requests.getTabNameForItem(itemNumber);
                } catch (_) {}
            }

            // Resolve the show's date window to pre-filter the timeline
            let dateFilters;
            try {
                const [shipDate, returnDate] = await Promise.all([
                    Requests.getProjectShipDate(this.tabName),
                    Requests.getProjectReturnDate(this.tabName)
                ]);
                if (shipDate && returnDate) {
                    dateFilters = [
                        { column: 'Date', value: shipDate,  type: 'after'  },
                        { column: 'Date', value: returnDate, type: 'before' }
                    ];
                }
            } catch (_) {}

            const basePath = tabName
                ? `inventory/${tabName.toLowerCase()}/${itemNumber}`
                : `packlist/${this.tabName}/details?searchTerm=${encodeURIComponent(itemNumber)}`;

            const finalPath = (tabName && dateFilters)
                ? NavigationRegistry.buildPath(basePath, { dateFilters })
                : basePath;

            this.$emit('navigate-to-path', finalPath);
        },

        /**
         * Navigate to the item's row in its inventory category (searched for), where its
         * description can be edited
         * @param {Object} item - The pack list item
         */
        async navigateToInventoryItem(item) {
            const itemNumber = item['Extracted Item'];
            if (!itemNumber) return;
            const tabName = await Requests.getTabNameForItem(itemNumber).catch(() => null);
            if (!tabName) return this.navigateToInventoryDetails(item);
            this.$emit('navigate-to-path', NavigationRegistry.buildPath(`inventory/${tabName.toLowerCase()}`, { searchTerm: itemNumber }));
        },

        handleRowOptions(selectedRows) {
            // Show modal with custom options for selected rows
            this.$modal.custom(RowOptionsMenuComponent, {
                selectedRows: selectedRows,
                clearRowAlertsCallback: this.clearRowAlerts.bind(this),
                highlightRowsCallback: this.highlightRows.bind(this),
                modalClass: 'hamburger-menu'
            }, `Options for ${selectedRows.length} Row(s)`);
        },

        highlightRows(selectedRows, shouldRemove = false) {
            const rows = selectedRows.map(({ row }) => row).filter(Boolean);
            const before = rows.map(row => row.metadata);
            return this.editWithLock(
                () => this.setHighlight(rows, shouldRemove),
                () => rows.forEach((row, i) => {
                    if (before[i] === undefined) delete row.metadata;
                    else row.metadata = before[i];
                }),
                { action: 'highlight rows', undo: 'highlight' }
            );
        },

        setHighlight(rows, shouldRemove) {
            // Toggle highlight class in metadata for selected rows
            rows.forEach(row => {
                if (row) {
                    const metadata = readRowMetadata(row);

                    if (shouldRemove) {
                        // Remove highlight
                        if (metadata.highlight) {
                            delete metadata.highlight.class;
                            // Clean up empty highlight object
                            if (Object.keys(metadata.highlight).length === 0) {
                                delete metadata.highlight;
                            }
                        }
                    } else {
                        // Add or update highlight class
                        if (!metadata.highlight) {
                            metadata.highlight = {};
                        }
                        metadata.highlight.class = 'yellow';
                    }
                    
                    writeRowMetadata(row, metadata);
                }
            });
        },

        clearRowAlerts(selectedRows) {
            selectedRows.forEach(({ row, sourceArray }) => {
                this.clearAlertsFromItem(row);

                const grouping = this.getRowGrouping(row);
                if (grouping?.isGroupMaster && Array.isArray(sourceArray)) {
                    const childRows = this.getGroupChildRows(sourceArray, grouping.groupId);
                    childRows.forEach(child => this.clearAlertsFromItem(child));
                }
            });
        }
    },
    template: html`
        <slot>


            <!-- Main Packlist View -->
            <TableComponent
                    ref="mainTableComponent"
                    :data="mainTableData"
                    :originalData="originalData"
                    :resolved="cratesResolved"
                    :edit-mode="tableEditMode"
                    :class="cratesResolved.className"
                    :rowKey="'AppData._rowId'"
                    :title="tabName"
                    :showRefresh="!editMode"
                    :showSearch="true"
                    :sync-search-with-url="true"
                    :container-path="containerPath || 'packlist/' + tabName"
                    :navigate-to-path="(path) => $emit('navigate-to-path', path)"
                    :emptyMessage="'No crates'"
                    :draggable="editMode"
                    :newRow="editMode"
                    :isLoading="isLoading"
                    :isAnalyzing="packlistTableStore ? packlistTableStore.isAnalyzing : false"
                    :loading-message="loadingMessage"
                    :loading-progress="packlistTableStore && packlistTableStore.isAnalyzing ? packlistTableStore.analysisProgress : -1"
                    :drag-id="'packlist-crates'"
                    :hide-group-members="true"
                    @refresh="handleRefresh"
                    :lock-edit="lockTableEdit"
                    @cell-edit="handleCellEdit"
                    @new-row="handleAddCrate"
                    @on-save="handleSave"
                    
                >
                    <template #header-area>
                        <!-- Navigation Controls -->
                        <div class="button-bar">
                            <!-- Edit Mode Toggle -->
                            <template v-if="!editMode">
                                <button v-if="editPermitted"
                                    @click="() => tabName ? $emit('navigate-to-path', NavigationRegistry.buildPathWithCurrentParams('packlist/' + tabName, appContext?.currentPath, { edit: true })) : null"
                                    :disabled="!allowEdit"
                                    :title="allowEdit ? 'Edit this pack list' : (lockCheckComplete ? 'Locked by ' + lockOwnerDisplay : 'Checking lock status...')"
                                    class="small"
                                >
                                    Edit
                                </button> 
                            </template>
                            <template v-else>
                                <button 
                                    @click="() => {
                                        if (tabName) {
                                            const currentParams = NavigationRegistry.getParametersForContainer('packlist/' + tabName, appContext?.currentPath);
                                            const { edit, ...paramsWithoutEdit } = currentParams;
                                            $emit('navigate-to-path', NavigationRegistry.buildPath('packlist/' + tabName, paramsWithoutEdit));
                                        }
                                    }"
                                    :disabled="isDirty"
                                    :title="isDirty ? 'Save or discard changes before returning to view mode' : 'Return to view mode'"
                                    class="small"
                                >
                                    View
                                </button>
                            </template>
                            <button @click="() => tabName ? $emit('navigate-to-path', 'packlist/' + tabName + '/details') : null" class="button-symbol" title="View Packlist Details">☷</button>
                        </div>
                    </template>
                    <template #cell="{ row, rowIndex, field: column, onInnerTableDirty }">
                        <template v-if="column && column.key === PIECE_NUMBER">
                            <!-- Only count visible (not marked-for-deletion) rows for Piece # -->
                            {{
                                mainTableData
                                    .filter(r => r && !isMarkedForDeletion(r))
                                    .findIndex(r => r === row) + 1
                            }}
                        </template>
                        <template v-else-if="column && column.key === itemHeadersStart">
                            <TableComponent
                                v-if="row.Items"
                                :data="row.Items"
                                :originalData="originalCratesById.get(row.AppData?._rowId)?.Items || []"
                                :rowKey="'AppData._rowId'"
                                :resolved="itemsResolved"
                                :edit-mode="tableEditMode"
                                :emptyMessage="'No items'"
                                :draggable="editMode"
                                :newRow="editMode"
                                :allowDropOnto="editMode"
                                :hide-group-members="true"
                                :group-visibility-override="itemGroupVisibilityOverride"
                                :showFooter="false"
                                :showHeader="false"
                                :isLoading="isLoading"
                                :drag-id="'packlist-items'"
                                :parent-search-value="$refs.mainTableComponent?.search?.debouncedValue?.value || ''"
                                :showSearch="true"
                                :showSelectionBubble="editMode"
                                :lock-edit="lockTableEdit"
                                @cell-edit="(itemRowIdx, itemColKey, value) => handleItemCellEdit(row, itemRowIdx, itemColKey, value)"
                                @cell-blur="(itemRowIdx, itemColKey) => handleItemCellBlur(row, itemRowIdx, itemColKey)"
                                @new-row="(positionData) => { handleAddItem(rowIndex, positionData); }"
                                @inner-table-dirty="onInnerTableDirty"
                                @row-options="handleRowOptions"
                                class="table-fixed"
                            >
                                <!-- Cell-extra slot for alerts (proper location for warnings/notifications) -->
                                <template #cell-extra="{ row: itemRow, column: itemColumn, isGroupMembersHidden, showGroup }">
                                    <!-- Display all AppData alerts as colored cards (visible in both view and edit modes) -->
                                    <template v-if="itemColumn.key === 'Packing/shop notes'">
                                        <div
                                            v-if="shouldShowshowGroupCard(row.Items, itemRow, isGroupMembersHidden)"
                                            class="card gray clickable"
                                            title="click to show grouped rows"
                                            @click="showGroup ? showGroup() : null"
                                        >
                                            hidden rows
                                        </div>
                                        <template v-for="(alertEntry, alertIndex) in getRenderableAlertsForRow(row.Items, itemRow, isGroupMembersHidden)" :key="alertEntry.key + '-' + alertIndex">
                                            <div 
                                                :class="['card', getAlertColor(alertEntry.alert), { 'clickable': alertEntry.clickable }]"
                                                @click="alertEntry.clickable ? handleAlertClick(alertEntry.sourceItem, alertEntry.key, alertEntry.alert) : null"
                                            >
                                                {{ alertEntry.message }}
                                            </div>
                                        </template>
                                    </template>
                                </template>
                            </TableComponent>
                        </template>
                        <template v-else>
                            {{ row[column.key] }}
                        </template>
                    </template>
                </TableComponent>
            </div>
        </slot>
    `
};

