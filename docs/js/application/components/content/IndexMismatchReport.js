import { html, DataView, Requests, getReactiveStore, NavigationRegistry, canEdit } from '../../index.js';
import { applyIndexOption, openIndexResolutionModal } from '../interface/IndexResolutionModal.js';

/**
 * Keyword used in NameOverrides table to indicate "ignore forever" (permanently suppress alerts).
 * This must match the IGNORE_KEYWORD constant in production-utils.js.
 */
const IGNORE_KEYWORD = '__IGNORE__';

// What each mismatch key is. Resolution is edited (in the resolution modal) and saved in batch.
const MISMATCH_FIELDS = [
    { key: 'rawValue', label: 'Name' },
    { key: 'typeLabel', label: 'Type' },
    { key: 'sourcesSummary', label: 'Sources' },
    { key: 'resolution', label: 'Resolution', editable: true }
];

// Index mismatch report view (views-and-renderers-plan §5, Phase 4)
const MISMATCH_VIEWS = {
    id: 'index-mismatches',
    default: 'table',
    theme: 'blue',
    views: [{
        id: 'table',
        name: 'Index Mismatches',
        layout: 'table',
        columns: ['rawValue', 'typeLabel', 'sourcesSummary', 'resolution'],
        sortable: ['rawValue', 'typeLabel'],
        // The page draws Sources and Resolution (#cell); Resolution is edited outside the cell
        style: { typeLabel: { width: 80 }, sourcesSummary: { cell: 'slot' }, resolution: { cell: 'external-edit' } }
    }]
};

export const IndexMismatchReport = {
    components: { DataView },
    inject: ['$modal', 'appContext'],
    props: {
        containerPath: { type: String, default: 'reports/index-mismatches' },
        navigateToPath: Function
    },
    data() {
        return {
            reportStore: null,
            MISMATCH_FIELDS,
            MISMATCH_VIEWS
        };
    },
    computed: {
        isLoading() {
            return this.reportStore?.isLoading || false;
        },
        isAnalyzing() {
            return this.reportStore?.isAnalyzing || false;
        },
        loadingMessage() {
            return this.reportStore?.loadingMessage || 'Scanning index references...';
        },
        // Resolving edits the schedule's references: offered to users who may edit the schedule
        mayResolve() {
            return canEdit('schedule');
        },
        // Primary action: Resolve (in-place, labelled; the trailing action cell)
        resolveAction() {
            if (!this.mayResolve) return null;
            return { run: (row) => this.openResolutionModal(row), label: 'Resolve' };
        },
        tableData() {
            if (!this.reportStore?.data) return [];
            return this.reportStore.data.map(row => ({
                ...row,
                typeLabel: row.referenceType === 'client' ? 'Client' : 'Show'
            }));
        },
        emptyMessage() {
            if (!this.isLoading && !this.isAnalyzing) {
                return 'No index mismatches found. All client and show names resolve correctly.';
            }
            return '';
        }
    },
    methods: {
        handleRefresh() {
            if (this.reportStore) {
                this.reportStore.load();
            }
        },
        clearResolution(row) {
            const originalRow = this.reportStore.data.find(
                r => r.rawValue === row.rawValue && r.referenceType === row.referenceType
            );
            if (originalRow) {
                originalRow.resolution = '';
                if (originalRow.AppData) {
                    delete originalRow.AppData.pendingResolutions;
                }
            }
        },
        async saveResolutions() {
            for (const row of this.reportStore.data) {
                for (const option of row.AppData?.pendingResolutions || []) {
                    const result = await applyIndexOption(row.referenceType, option).catch(error => ({ applied: false, message: error.message }));
                    if (!result.applied) throw new Error(`Failed to apply resolution for "${row.rawValue}": ${result.message || 'not applied'}`);
                }
            }

            // Immediately reload the report to clear resolved rows
            await this.reportStore.load();

            return true;
        },
        initializeStore() {
            this.reportStore = getReactiveStore(
                Requests.getIndexMismatches,
                async () => await this.saveResolutions(),
                [],
                [],
                true
            );
        },
        // A pick waits for Save (saveResolutions): the row's pending resolutions, listed in Resolution
        openResolutionModal(row) {
            const addPending = (resolution) => {
                const originalRow = this.reportStore.data.find(
                    r => r.rawValue === row.rawValue && r.referenceType === row.referenceType
                );
                if (!originalRow) return { applied: false };
                if (!originalRow.AppData) originalRow.AppData = {};
                (originalRow.AppData.pendingResolutions ||= []).push(resolution);
                originalRow.resolution = originalRow.AppData.pendingResolutions.map(r => r.label).join('\n');
                return { applied: true };
            };
            return openIndexResolutionModal(this.$modal, {
                referenceType: row.referenceType,
                rawValue: row.rawValue,
                showDescription: false,
                sources: row.sources || [],
                onAddOverride: async (scheduleId, packlistId) => {
                    const isIgnore = scheduleId === IGNORE_KEYWORD || packlistId === IGNORE_KEYWORD;
                    const ignoredIdentifier = isIgnore ? (scheduleId === IGNORE_KEYWORD ? packlistId : scheduleId) : '';
                    return addPending({
                        actionType: isIgnore ? 'add-override-ignore' : 'add-override-link',
                        scheduleId: scheduleId || '',
                        packlistId: packlistId || '',
                        label: isIgnore ? `ignore failure to resolve "${ignoredIdentifier}"` : `link "${scheduleId}" to "${packlistId}"`
                    });
                },
                onSelectOption: async (option) => addPending({ ...option })
            });
        }
    },
    mounted() {
        this.initializeStore();
    },
    template: html`
        <DataView
            :fields="MISMATCH_FIELDS"
            :rows="tableData"
            :registry="MISMATCH_VIEWS"
            :edit-mode="mayResolve ? 'batch' : 'none'"
            :action="resolveAction"
            :original-data="reportStore?.originalData || []"
            :is-loading="isLoading"
            :is-analyzing="isAnalyzing"
            :loading-message="loadingMessage"
            :empty-message="emptyMessage"
            :show-search="true"
            :show-refresh="false"
            :show-undo-redo="false"
            :sync-search-with-url="true"
            :container-path="containerPath || 'reports/index-mismatches'"
            :navigate-to-path="navigateToPath"
            @refresh="handleRefresh"
            @on-save="() => reportStore.save()"
        >
            <!-- Page cells (field.cell = 'slot') -->
            <template #cell="{ row, field: column }">
                <div v-if="column.key === 'resolution'" style="line-height: 1.6;">
                    <template v-if="row.resolution">
                        <div v-for="(line, idx) in row.resolution.split('\n')" :key="idx">
                            {{ line }}
                        </div>
                        <button
                            @click="clearResolution(row)"
                            class="red column-button"
                            title="Clear all resolutions"
                        >
                            ✕
                        </button>
                    </template>
                    <span v-else>—</span>
                </div>
                <div v-else-if="column.key === 'sourcesSummary'" style="line-height: 1.6;">
                    <div v-for="(source, idx) in row.sources" :key="idx">
                        [{{ source.sourceType }}] {{ source.identifier }}
                    </div>
                </div>
            </template>
        </DataView>
    `
};
