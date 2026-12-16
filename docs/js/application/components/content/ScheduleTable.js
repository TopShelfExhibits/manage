import { html, Requests, parseDate, toUSDateString, parseBoothSquareFeet, DataView, getReactiveStore, createAnalysisConfig, invalidateCache, Priority, runNonessentialAnalysisOnAllStores, SEVERITY, canEdit } from '../../index.js';
import { IndexResolutionComponent, IndexNameComponent, indexConflictMessage } from '../interface/IndexResolutionModal.js';
import { TransshipmentModal } from '../interface/ScheduleModals.js';
import { ShowOutputFiles } from './ShowOutputFiles.js';
import { buildScheduleFields } from '../../../data_management/abstraction/scheduleFields.js';
import { shipReturnAnalysis, withShipDate, estimatedShipText, shipReturnCards } from '../../utils/scheduleShipping.js';

/**
 * Schedule page view registry (views-and-renderers-plan §4.3). Presentation only: which fields
 * show where, widths, colours and the action trigger. Fields come from scheduleFields.js.
 * The table reproduces the original columns; narrow containers stack Client under Show (Phase 6).
 * The chart counts the shows and adds up their square feet (the derived sqft field) by ship month.
 */
const SCHEDULE_VIEWS = {
    id: 'schedule',
    default: 'table',
    theme: '',
    // Sortable in every view: the shown columns, except the packlist actions
    sortable: ['Show', 'Client', 'City', 'Size', 'S. Start', 'S. End', 'Ship', 'Recieved'],
    views: [
        {
            id: 'table',
            name: 'Schedule',
            icon: 'table',
            layout: 'table',
            columns: ['Show', 'Client', 'City', 'Size', ['S. Start', 'S. End'], ['Ship', 'Recieved'], 'packlist'],
            style: {
                'Show': { width: 200 },
                'Client': { width: 150 },
                'City': { width: 150 },
                'Size': { width: 140 },
                'S. Start': { width: 120 },
                'Ship': { width: 120, color: 'auto' },
                'packlist': { width: 120 }
            },
            // Search highlights and navigates; it doesn't hide non-matching rows by default
            table: { hideRowsOnSearch: false },
            hidden: ['sqft'],
            variants: {
                // Narrow containers (phone, 360px dashboard card): stack Client under Show; City and Size move to details
                narrow: {
                    columns: [['Show', 'Client'], ['Ship', 'Recieved'], ['S. Start', 'S. End'], 'packlist']
                }
            },
            action: 'button'
        },
        {
            id: 'calendar',
            name: 'Calendar',
            icon: 'calendar_month',
            layout: 'calendar',
            calendar: {
                start: 'S. Start',
                end: 'S. End',
                weekStart: 'sunday',
                yearColumn: 'Year',
                chip: [['Show', 'Client'], ['City', 'Size']]
            },
            hidden: ['sqft'],
            action: 'button'
        },
        {
            id: 'chart',
            name: 'Chart',
            icon: 'timeline',
            layout: 'chart',
            chart: {
                bucket: { by: 'Ship', unit: 'month' },
                series: [
                    { count: true, label: 'Shows' },
                    { sum: 'sqft', label: 'Square feet', axis: 'right' }
                ],
                yLabel: 'Shows',
                y2Label: 'Square feet'
            }
        }
    ]
};

// Keys the Schedule page decorates (packlist actions, index issues, transship badges)
const SCHEDULE_DECORATION_KEYS = ['packlist', 'Client', 'Show', 'Ship', 'Recieved'];

const PacklistSelectModal = {
    props: ['tabs', 'onNavigate'],
    template: html`
        <div style="display:flex;flex-direction:column;gap:8px;padding:8px 0">
            <button v-for="tab in tabs" :key="tab"
                class="card-button white"
                @click="() => { onNavigate(tab); $emit('close-modal') }">
                {{ tab }}
            </button>
        </div>
    `
};

export const ScheduleTableComponent = {
    components: {
        DataView,
        ShowOutputFiles
    },
    props: {
        filter: {
            type: [Object, String],
            default: null
        },
        searchParams: {
            type: Object,
            default: null
        },
        // View patches (e.g. a picker that hides non-matching rows: { table: { hideRowsOnSearch: true } })
        patches: {
            type: Array,
            default: () => []
        },
        templateName: {
            type: String,
            default: '_TEMPLATE'
        },
        containerPath: {
            type: String,
            default: ''
        },
        navigateToPath: {
            type: Function,
            default: null
        },
    },
    inject: ['$modal'],
    emits: ['navigate-to-path', 'packlist-created'],
    data() {
        return {
            scheduleTableStore: null,
            columnTypesStore: null,
            SCHEDULE_VIEWS,
            SCHEDULE_DECORATION_KEYS
        };
    },

    computed: {
        // FieldDefs built from the sheet headers (shared with other Schedule pages), typed by ColumnTypes,
        // and the derived square feet
        fields() {
            return [
                ...buildScheduleFields(this.scheduleTableStore ? this.scheduleTableStore.data : [], { types: this.columnTypesStore?.data }),
                { key: 'sqft', label: 'Square Feet', format: 'number', type: 'number' }
            ];
        },
        tableData() {
            const rawData = this.scheduleTableStore ? this.scheduleTableStore.data : [];
            // Use source show's end date as the sort/display ship date for transship rows; sqft is the
            // Size's square feet (parseBoothSquareFeet, as show square feet read it; blank when unreadable)
            return rawData.map(withShipDate).map(row => ({ ...row, sqft: parseBoothSquareFeet(row.Size) }));
        },
        originalData() {
            return this.scheduleTableStore && Array.isArray(this.scheduleTableStore.originalData)
                ? JSON.parse(JSON.stringify(this.scheduleTableStore.originalData))
                : [];
        },
        error() {
            return this.scheduleTableStore ? this.scheduleTableStore.error : null;
        },
        // A client or show name of these rows the index doesn't name (red; a white card names it): the
        // page's header shows an alert that opens the index mismatch report
        hasIndexIssues() {
            const isError = (issue) => issue?.severity === SEVERITY.critical;
            return this.tableData.some(row => isError(row.AppData?.clientIndexIssue) || isError(row.AppData?.showIndexIssue));
        },
        loadingMessage() {
            return this.scheduleTableStore ? (this.scheduleTableStore.loadingMessage || 'Loading schedule...') : 'Loading schedule...';
        },
        isLoading() {
            return this.scheduleTableStore ? this.scheduleTableStore.isLoading : false;
        },
        isAnalyzing() {
            return this.scheduleTableStore ? this.scheduleTableStore.isAnalyzing : false;
        },
        analysisProgress() {
            return this.scheduleTableStore ? this.scheduleTableStore.analysisProgress : -1;
        },
        tableTitle() {
            const fmtVal = (v) => {
                if (typeof v === 'number') return toUSDateString(new Date(Date.now() + v * 86400000)) ?? '';
                return toUSDateString(parseDate(v)) ?? String(v);
            };
            if (this.filter && this.filter.dateFilters && this.filter.dateFilters.length > 0) {
                const afterFilter = this.filter.dateFilters.find(f => f.type === 'after');
                const beforeFilter = this.filter.dateFilters.find(f => f.type === 'before');
                if (afterFilter && beforeFilter) {
                    const startVal = afterFilter.value;
                    const endVal = beforeFilter.value;
                    if (typeof startVal === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(startVal)) {
                        return `Shows during ${startVal}`;
                    }
                    return `Shows between ${fmtVal(startVal)} and ${fmtVal(endVal)}`;
                }
            }
            if (this.filter && typeof this.filter === 'object' && this.filter.startDate && this.filter.endDate) {
                return `Shows between ${fmtVal(this.filter.startDate)} and ${fmtVal(this.filter.endDate)}`;
            }
            if (this.filter && (typeof this.filter === 'string' || this.filter.identifier)) {
                const id = typeof this.filter === 'string' ? this.filter : this.filter.identifier;
                return `Shows during ${id}`;
            }
            return 'Production Schedule';
        },
        // Decorations (§4.14): decorations(row, key) → Card[]; renderers place them by key
        decorations() {
            return (row, key) => {
                switch (key) {
                    case 'packlist': return this.getPacklistCards(row, 'packlist').map(c => ({ ...c, button: true }));
                    case 'Client':
                    case 'Show':
                        return this.getIndexIssueCards(row, key).map(c => ({
                            ...c,
                            severity: c.severity || SEVERITY.critical,
                            title: c.canonicalName
                                ? `${c.rawValue} is named ${c.canonicalName} through the index`
                                : 'Missing from index: ' + c.rawValue,
                            // The canonical name stands in for the schedule's value (still searched; in the title)
                            replacesValue: !!c.canonicalName,
                            action: c.clickable ? c.action : null
                        }));
                    case 'Ship':
                    case 'Recieved':
                        return shipReturnCards(row, key, this.$modal);
                    default: return [];
                }
            };
        }
    },
    watch: {
        // Watch for filter or searchParams changes and recreate store with new parameters
        filter: {
            handler(newFilter, oldFilter) {
                if (JSON.stringify(newFilter) !== JSON.stringify(oldFilter)) {
                    this.recreateStore();
                }
            },
            deep: true,
            immediate: false
        },
        searchParams: {
            handler(newSearchParams, oldSearchParams) {
                if (JSON.stringify(newSearchParams) !== JSON.stringify(oldSearchParams)) {
                    this.recreateStore();
                }
            },
            deep: true,
            immediate: false
        }
    },
    async mounted() {
        this.columnTypesStore = getReactiveStore(Requests.getColumnTypes, null, ['PROD_SCHED', 'Production Schedule']);
        this.recreateStore();
        // A show's details look in Dropbox: its client folders are read ahead
        Requests.prefetchShowFolders();
    },
    methods: {
        canEdit,
recreateStore() {
            // If no filter is provided, don't create a store (show empty table)
            if (this.filter === null) {
                this.scheduleTableStore = null;
                return;
            }
            
            // Transshipment info (shared with the Design Queue); the shown Ship date comes from withShipDate
            const transship = shipReturnAnalysis();
            // Create analysis configuration to check packlist existence for each row
            const analysisConfig = [
                createAnalysisConfig(
                    Requests.checkPacklistExists,
                    'packlist',
                    'Checking packlists...',
                    ['Show', 'Client', 'Year'],
                    [],
                    null,
                    false,
                    Priority.ANALYSIS,
                    true // extractColumnsAsObject
                ),
                // Normalize show start dates to always include year
                createAnalysisConfig(
                    Requests.normalizeStartDate,
                    'normalizedStartDate',
                    'Normalizing start dates...',
                    ['S. Start', 'Year'],
                    [],
                    'S. Start', // Store directly in S. Start column
                    false,
                    Priority.ANALYSIS,
                    true // extractColumnsAsObject
                ),
                // Normalize show end dates to always include year
                createAnalysisConfig(
                    Requests.normalizeEndDate,
                    'normalizedEndDate',
                    'Normalizing end dates...',
                    ['S. End', 'Year'],
                    [],
                    'S. End', // Store directly in S. End column
                    false,
                    Priority.ANALYSIS,
                    true // extractColumnsAsObject
                ),
                // Transship rows before index checks so the ship cell annotation is visible first
                ...transship,
                createAnalysisConfig(
                    Requests.checkScheduleReferenceState,
                    'clientIndexIssue',
                    'Checking client index health...',
                    ['Client', 'Show', 'Year'],
                    ['client'],
                    null,
                    false,
                    Priority.ANALYSIS,
                    true, // extractColumnsAsObject
                    false  // nonessential
                ),
                createAnalysisConfig(
                    Requests.checkScheduleReferenceState,
                    'showIndexIssue',
                    'Checking show index health...',
                    ['Show', 'Client', 'Year'],
                    ['show'],
                    null,
                    false,
                    Priority.ANALYSIS,
                    true, // extractColumnsAsObject
                    false  // nonessential
                )
            ];

            // Create a new reactive store with the updated filter, searchParams, and analysis
            this.scheduleTableStore = getReactiveStore(
                Requests.getProductionScheduleData,
                null,
                [this.filter, this.searchParams],
                analysisConfig
            );
        },
        async handleRefresh() {
            // Reload schedule data (cache will be automatically invalidated)
            invalidateCache([
                { namespace: 'database', methodName: 'getData', args: ['CACHE', 'Clients'] }, // invalidate all prod sched index to force refresh of client and show ref info as well
                { namespace: 'database', methodName: 'getData', args: ['CACHE', 'Shows'] },
                { namespace: 'database', methodName: 'getData', args: ['PROD_SCHED'] },
                { namespace: 'database', methodName: 'getTabs', args: ['PACK_LISTS'] }
            ], true);
        },
        async handlePacklistClick(packlistInfo) {
            if (!packlistInfo.exists || !packlistInfo.identifiers?.length) {
                this.$modal.alert('No packlist available for this show', 'Info');
                return;
            }
            
            if (packlistInfo.identifiers.length === 1) {
                this.$emit('navigate-to-path', `packlist/${packlistInfo.identifiers[0]}`);
                return;
            }

            this.$modal.custom(PacklistSelectModal, {
                tabs: packlistInfo.identifiers,
                onNavigate: (tab) => this.$emit('navigate-to-path', `packlist/${tab}`)
            }, 'Select Packlist');
        },
        async handleCreatePacklist(identifier, scheduleRow) {
            try {
                // Validate identifier exists
                if (!identifier) {
                    this.$modal.error('Cannot create packlist: Invalid identifier', 'Error');
                    return;
                }
                
                // Confirm with user (show client, show, year info)
                const client = scheduleRow.Client || '';
                const show = scheduleRow.Show || '';
                const year = scheduleRow.Year || '';
                const startDate = scheduleRow['S. Start'] || 'TBD';
                
                const isDuplicate = this.templateName !== '_TEMPLATE';
                const confirmMessage = isDuplicate 
                    ? `Duplicate "${this.templateName}" and attach to:\n\nClient: ${client}\nShow: ${show}\nYear: ${year}\nStart Date: ${startDate}\n\nNew packlist will be named: ${identifier}`
                    : `Create new empty packlist for:\n\nClient: ${client}\nShow: ${show}\nYear: ${year}\nStart Date: ${startDate}`;
                
                this.$modal.confirm(
                    confirmMessage,
                    async () => {
                        try {
                            // Create the tab from template
                            await Requests.createNewTab('PACK_LISTS', this.templateName, identifier);
                            
                            // Success message
                            //this.$modal.alert(`Packlist "${identifier}" created successfully!`, 'Success');
                            
                            // Emit event for parent to handle (e.g., close modal)
                            this.$emit('packlist-created', identifier);
                            
                        } catch (createError) {
                            console.error('Error in create confirmation:', createError);
                            this.$modal.error(`Failed to create packlist: ${createError.message}`, 'Error');
                        }
                    },
                    null,
                    'Create Packlist',
                    'Create'
                );
            } catch (error) {
                console.error('Error creating packlist:', error);
                this.$modal.error(`Failed to create packlist: ${error.message}`, 'Error');
            }
        },
        getPacklistCards(row, columnKey) {
            // Only show packlist cards in the packlist column
            if (columnKey !== 'packlist') {
                return [];
            }
            
            const packlistInfo = row.AppData?.packlist;
            
            // If no packlist info yet or still analyzing, show loading state
            if (!packlistInfo || packlistInfo.exists === undefined) {
                return [{
                    message: 'Checking...',
                    disabled: true
                }];
            }
            
            if (packlistInfo.exists) {
                return [{
                    message: packlistInfo.identifiers.length > 1
                        ? `View Packlist (${packlistInfo.identifiers.length})`
                        : 'View Packlist',
                    disabled: false,
                    class: 'white',
                    action: () => this.handlePacklistClick(packlistInfo)
                }];
            } else if (canEdit('packlists')) {
                return [{
                    message: 'Create Packlist',
                    disabled: false,
                    action: () => this.handleCreatePacklist(packlistInfo.identifier, row)
                }];
            } else {
                return [{ message: 'No Packlist', disabled: true }];
            }
        },
        getIndexIssueCards(row, columnKey) {
            if (!row || !row.AppData) {
                return [];
            }

            const issue = columnKey === 'Client' ? row.AppData.clientIndexIssue
                : columnKey === 'Show' ? row.AppData.showIndexIssue
                : null;
            if (!issue) return [];
            // Fixing a name edits the schedule's references; a canonical name (white card) opens for
            // anyone, to show the name's abbreviations
            const opens = issue.clickable && (issue.canonicalName || canEdit('schedule'));
            return [{ ...issue, action: opens ? () => this.handleIndexIssueClick(row, issue) : null }];
        },
        async handleIndexIssueClick(row, issue) {
            if (!issue?.referenceType || !issue?.rawValue) {
                return;
            }
            if (issue.canonicalName) {
                this.showIndexNameModal(issue);
                return;
            }

            await this.showIndexResolutionModal(row, issue, false);
        },
        // The canonical name a value is given, its abbreviations, and Add Abbreviation (IndexNameComponent)
        showIndexNameModal(issue) {
            const kind = issue.referenceType === 'show' ? 'Show' : 'Client';
            this.$modal.custom(IndexNameComponent, {
                issue,
                onAddAbbreviation: canEdit('schedule')
                    ? async (abbreviation) => {
                        const result = await Requests.appendScheduleReferenceAbbreviation(issue.referenceType, issue.canonicalName, abbreviation);
                        return result?.applied ? { applied: true } : { applied: false, message: indexConflictMessage(result, abbreviation) };
                    }
                    : null,
                modalClass: 'hamburger-menu'
            }, `${kind}: ${issue.canonicalName}`);
        },
        async showIndexResolutionModal(row, issue, includeAllCandidates = false) {
            try {
                const resolutionData = await Requests.getScheduleReferenceResolutionOptions(
                    issue.referenceType,
                    issue.rawValue,
                    includeAllCandidates
                );

                const sourceIdentifier = [row?.Client, row?.Year, row?.Show].filter(Boolean).join(' ');

                const options = resolutionData?.options || [];
                if (options.length === 0) {
                    this.$modal.alert('No resolution options available for this value.', 'Missing');
                    return;
                }

                const modalTitle = includeAllCandidates
                    ? `Select ${issue.referenceType}`
                    : `${issue.referenceType === 'show' ? 'Show' : 'Client'} Missing`;

                this.$modal.custom(IndexResolutionComponent, {
                    issue,
                    options,
                    includeAllCandidates,
                    sources: sourceIdentifier ? [{ sourceType: 'schedule', identifier: sourceIdentifier }] : [],
                    onFetchOverrideTargets: (sourceType) => Requests.getOverrideTargets(sourceType),
                    onAddOverride: async (scheduleId, packlistId) => {
                        await Requests.addNameOverride(scheduleId, packlistId);
                        await this.handleRefresh();
                        return { applied: true };
                    },
                    onSelectOption: async (option) => {
                        return await this.applyIndexResolutionOption(option, row, issue);
                    },
                    modalClass: 'hamburger-menu'
                }, modalTitle);
            } catch (error) {
                console.error('[ScheduleTable] Failed to open index resolution modal:', error);
                this.$modal.error(`Failed to load resolution options: ${error.message}`, 'Index Resolution Error');
            }
        },
        openTransshipModal(row, direction = null) {
            // Use original store row so the Ship date is present (tableData clears it for transship rows)
            const originalRow = this.scheduleTableStore?.data?.find(r =>
                r.Client === row.Client && String(r.Year) === String(row.Year) && r.Show === row.Show
            ) || row;
            // The modal windows its show list around this Ship date: give it the estimate with its year
            const shipText = estimatedShipText(originalRow);
            this.$modal.custom(TransshipmentModal, {
                preselectedRow: shipText ? { ...originalRow, Ship: shipText } : originalRow,
                preselectedDirection: direction,
                size: 'page',
                tall: true
            }, 'Set Transshipment');
        },
        async removeTransshipTo(row) {
            const destinationId = row.AppData?.transshipDestination;
            if (!destinationId) return;
            try {
                await Requests.removeTransshipLink(destinationId);
                runNonessentialAnalysisOnAllStores();
            } catch (e) {
                this.$modal.alert('Failed to remove transshipment: ' + e.message, 'Error');
            }
        },
        async removeTransship(row) {
            const identifier = await Requests.computeIdentifier(row.Show, row.Client, row.Year).catch(() => null);
            if (!identifier) return;
            try {
                await Requests.removeTransshipLink(identifier);
                runNonessentialAnalysisOnAllStores();
            } catch (e) {
                this.$modal.alert('Failed to remove transshipment: ' + e.message, 'Error');
            }
        },
        async applyIndexResolutionOption(option, row, issue) {
            try {
                if (!option || !issue) {
                    return { applied: false };
                }

                if (option.actionType === 'browse-all') {
                    await this.showIndexResolutionModal(row, issue, true);
                    return { applied: false, browsedAll: true };
                }

                if (option.actionType === 'add-new') {
                    await Requests.addScheduleReferenceName(issue.referenceType, option.canonicalName);
                    return { applied: true };
                } else if (option.actionType === 'add-abbreviation') {
                    const result = await Requests.appendScheduleReferenceAbbreviation(
                        issue.referenceType,
                        option.canonicalName,
                        option.abbreviation
                    );
                    return result?.applied ? { applied: true } : { applied: false, message: indexConflictMessage(result, option.abbreviation) };
                } else if (option.actionType === 'add-custom') {
                    const result = await Requests.addCustomScheduleReferenceEntry(
                        issue.referenceType,
                        option.canonicalName,
                        option.abbreviation
                    );
                    return result?.applied ? { applied: true } : { applied: false, message: indexConflictMessage(result, option.canonicalName) };
                } else {
                    return { applied: false };
                }
            } catch (error) {
                console.error('[ScheduleTable] Failed to apply index resolution:', error);
                this.$modal.error(`Failed to apply resolution: ${error.message}`, 'Index Resolution Error');
                return { applied: false, message: error.message };
            }
        }
    },
    template: html`
        <DataView
            :fields="fields"
            :rows="tableData"
            :original-data="originalData"
            :registry="SCHEDULE_VIEWS"
            :container-path="containerPath"
            :navigate-to-path="navigateToPath"
            :decorations="decorations"
            :decoration-keys="SCHEDULE_DECORATION_KEYS"
            :details-title="row => row.Show || row.Client || 'Show Details'"
            :is-loading="isLoading"
            :is-analyzing="isAnalyzing"
            :loading-progress="analysisProgress"
            :error="error"
            :show-refresh="true"
            :title="tableTitle"
            empty-message="No shows found."
            :loading-message="loadingMessage"
            :show-search="true"
            :sync-search-with-url="true"
            :patches="patches"
            @refresh="handleRefresh"
        >
            <template #header-area>
                <slot name="header-area" :has-index-issues="hasIndexIssues"></slot>
            </template>
            <template #row-details="{ row }">
                <div v-if="canEdit('schedule') || row.AppData?.transshipSource" class="button-bar" style="margin-top: var(--padding-sm)">
                    <template v-if="row.AppData?.transshipSource">
                        <div class="card gray" style="white-space:nowrap">ships from: {{ row.AppData.transshipSource }}</div>
                        <button v-if="canEdit('schedule')" @click="removeTransship(row)" class="red button-symbol" title="Remove ships-from link"><span class="material-symbols-outlined">close</span></button>
                    </template>
                    <button v-if="canEdit('schedule')" @click="openTransshipModal(row, 'from')" class="white small">
                        {{ row.AppData?.transshipSource ? 'Change From' : 'Set Transship From' }}
                    </button>
                </div>
                <div v-if="canEdit('schedule') || row.AppData?.transshipDestination" class="button-bar" style="margin-top: var(--padding-sm)">
                    <template v-if="row.AppData?.transshipDestination">
                        <div class="card gray" style="white-space:nowrap">ships to: {{ row.AppData.transshipDestination }}</div>
                        <button v-if="canEdit('schedule')" @click="removeTransshipTo(row)" class="red button-symbol" title="Remove ships-to link"><span class="material-symbols-outlined">close</span></button>
                    </template>
                    <button v-if="canEdit('schedule')" @click="openTransshipModal(row, 'to')" class="white small">
                        {{ row.AppData?.transshipDestination ? 'Change To' : 'Set Transship To' }}
                    </button>
                </div>
                <ShowOutputFiles :show="row.Show" :client="row.Client" :year="row.Year" style="margin-top: var(--padding-sm)" />
            </template>
        </DataView>
    `
};
