import { html, Requests, NavigationRegistry, DataView, ScheduleFilterSelect, getReactiveStore, toISODateString, offsetToISO, today, THUMBNAIL_FIELD, getItemThumbnailsStore, itemThumbnailMap } from '../../index.js';
import { CellRenderer } from '../interface/cells.js';
import { valueMatchesAny, searchWords } from '../../utils/views/searchMatch.js';
import { viewPacklistCard } from '../../utils/packlistLinks.js';

// A show event's note names the show: its View Packlist card goes there
const TIMELINE_DECORATION_KEYS = ['note'];

// What each timeline key is (calendarStart/End are derived on a computed copy of the rows)
const TIMELINE_FIELDS = [
    { key: 'date', label: 'Date', format: 'date', type: 'date' },
    { key: 'quantity', label: 'Quantity', format: 'number', type: 'number' },
    { key: 'event', label: 'Event' },
    { key: 'note', label: 'Note' },
    { key: 'change', label: 'Change' },
    { key: 'calendarStart', label: 'Start', format: 'date', type: 'date' },
    { key: 'calendarEnd', label: 'End', format: 'date', type: 'date' }
];

// Timeline view registry (views-and-renderers-plan §4.3, §5)
const TIMELINE_VIEWS = {
    id: 'item-timeline',
    default: 'table',
    theme: 'purple',
    sortable: ['date'],
    views: [
        {
            id: 'table',
            name: 'Timeline',
            icon: 'table',
            layout: 'table',
            columns: ['date', 'quantity', 'event', 'note', 'change'],
            hidden: ['calendarStart', 'calendarEnd'],
            table: { hideRowsOnSearch: false },
            style: {
                date: { width: 120 },
                quantity: { width: 90, color: 'auto' },
                event: { width: 120 },
                change: { width: 160 }
            }
        },
        {
            id: 'calendar',
            name: 'Calendar',
            icon: 'calendar_month',
            layout: 'calendar',
            calendar: {
                start: 'calendarStart',
                end: 'calendarEnd',
                chip: [['quantity', 'event', 'note'], ['change']]
            },
            hidden: ['calendarStart', 'calendarEnd'],
            rowColor: { field: 'quantity', rule: 'auto', fallback: 'green' },
            action: 'row'
        },
        {
            // The quantity over the window: a day per point; each quantity lasts until the next
            // change (calendarStart to calendarEnd, the last to the window's end)
            id: 'chart',
            name: 'Chart',
            icon: 'timeline',
            layout: 'chart',
            chart: {
                bucket: { by: 'calendarStart', until: 'calendarEnd', unit: 'day' },
                series: [{ last: 'quantity', label: 'Quantity' }],
                stepped: true,
                yLabel: 'Quantity'
            }
        }
    ]
};

/**
 * Lightweight item timeline component.
 * Mountable as a subpage at inventory/<category>/<item#>
 * or in a modal. Accepts date range via URL path params.
 *
 * URL path params used (on the container path):
 *   startDate  YYYY-MM-DD
 *   endDate    YYYY-MM-DD
 *   searchTerm the timeline's search box (synced like every page's); the item details above the
 *              timeline highlight the same words. A details button on an inventory table opens
 *              this page with its search, so the matched values show here.
 */
export const InventoryItemTimeline = {
    components: { DataView, ScheduleFilterSelect, CellRenderer },
    inject: ['$modal', 'appContext'],
    props: {
        containerPath: { type: String, default: '' },
        navigateToPath: Function,
        // When used directly (not as a route), these can be passed as props
        itemId: { type: String, default: null },
        startDate: { type: String, default: null },
        endDate: { type: String, default: null }
    },
    data() {
        return {
            // The date filter's window (ISO dates or day offsets; null for an open end)
            filterStart: null,
            filterEnd: null,
            resolvedItemId: null,
            itemThumbnailsStore: getItemThumbnailsStore(),
            // The item's thumbnail, read only here (it is edited on its category page)
            thumbnailField: { ...THUMBNAIL_FIELD, cell: 'thumbnail', cellOptions: { itemKey: 'itemNumber', size: 96 } },
            TIMELINE_FIELDS,
            TIMELINE_VIEWS,
            TIMELINE_DECORATION_KEYS
        };
    },
    computed: {
        // The search box's words (it writes them to the URL), for highlighting the item details
        searchWords() {
            if (!this.containerPath) return [];
            const params = NavigationRegistry.getParametersForContainer(this.containerPath, this.appContext?.currentPath);
            return searchWords(params?.searchTerm || '');
        },
        // The item as a row for the thumbnail cell (no thumbnail field when its tab has none)
        thumbnailRow() {
            const map = itemThumbnailMap(this.itemThumbnailsStore?.data);
            const row = { itemNumber: this.resolvedItemId };
            if (map.has(this.resolvedItemId)) row.thumbnail = map.get(this.resolvedItemId);
            return row;
        },
        // The window as ISO dates, offsets counted from today (so the range follows the date)
        filterStartDate() {
            return offsetToISO(this.filterStart, today());
        },
        filterEndDate() {
            return offsetToISO(this.filterEnd, today());
        },
        timelineStore() {
            if (!this.resolvedItemId) return null;
            const effectiveStart = this.startDate || this.filterStartDate;
            const effectiveEnd   = this.endDate   || this.filterEndDate;
            return getReactiveStore(
                Requests.getItemTimeline,
                null,
                [this.resolvedItemId, effectiveStart, effectiveEnd]
            );
        },
        itemInfoStore() {
            if (!this.resolvedItemId) return null;
            return getReactiveStore(
                Requests.getInventoryInfo,
                null,
                [this.resolvedItemId, ['description', 'notes', 'quantity']]
            );
        },
        itemInfo() {
            const data = this.itemInfoStore?.data;
            if (!data || !data.length) return null;
            return data[0];
        },
        itemInfoEntries() {
            if (!this.itemInfo) return null;
            return Object.entries(this.itemInfo)
                .filter(([key, value]) => key !== 'itemName' && !(value !== null && typeof value === 'object'));
        },
        calendarData() {
            const raw = this.timelineStore?.data ?? [];
            if (!raw.length) return [];
            const effectiveEnd = this.endDate || this.filterEndDate || today();
            return raw.map((row, i) => {
                const nextRow = raw[i + 1];
                let calendarEnd;
                if (nextRow && nextRow.date > row.date) {
                    const d = new Date(nextRow.date + 'T00:00:00');
                    d.setDate(d.getDate() - 1);
                    calendarEnd = toISODateString(d);
                } else {
                    calendarEnd = nextRow ? row.date : effectiveEnd;
                }
                return { ...row, calendarStart: row.date, calendarEnd };
            });
        },
        // Decorations (§4.14): a show event (Ships, Returns, Transship) opens the show's packlist
        decorations() {
            const context = { modal: this.$modal, navigate: (path) => this.navigateToPath?.(path) };
            return (row, key) => {
                if (key !== 'note') return [];
                // Beside the show's name, at the end of the cell
                const card = viewPacklistCard(row.packlists, context);
                return card ? [{ ...card, end: true }] : [];
            };
        }
    },
    watch: {
        'appContext.currentPath': {
            handler(newPath, oldPath) {
                if (!this.containerPath || !oldPath) return;
                const newParams = NavigationRegistry.getParametersForContainer(this.containerPath, newPath);
                const oldParams = NavigationRegistry.getParametersForContainer(this.containerPath, oldPath);
                if (JSON.stringify(newParams) === JSON.stringify(oldParams)) return;
                this.resolveItemIdFromPath();
            }
        },
        resolvedItemId: {
            immediate: true,
            handler() {
                this.resolveItemIdFromPath();
            }
        }
    },
    methods: {
        resolveItemIdFromPath() {
            // Path shape: inventory/<category>/<item>
            if (this.itemId) {
                this.resolvedItemId = this.itemId;
                return;
            }
            const path = (this.containerPath || '').split('?')[0];
            const segments = path.split('/');
            // segments[0]=inventory, [1]=category, [2]=item
            if (segments.length >= 3) {
                this.resolvedItemId = segments[2] ? decodeURIComponent(segments[2]) : null;
            } else {
                this.resolvedItemId = null;
            }
        },
        handleScheduleSearch(searchData) {
            // The timelineStore computed reacts to the change
            this.filterStart = searchData?.startDate ?? null;
            this.filterEnd = searchData?.endDate ?? null;
        },
        hasSearchMatch(value) {
            return valueMatchesAny(value, this.searchWords);
        }
    },
    mounted() {
        this.resolveItemIdFromPath();
    },
    template: html`
        <!-- Loading state while resolving identifier -->
        <div v-if="!itemInfoStore || itemInfoStore.isLoading" class="loading-message">
            <img src="assets/loading.gif" alt="..."/>
            <p>Finding item...</p>
        </div>
        <!-- 404 state when item not found (aka when the store returns null) -->
        <div v-else-if="itemInfoStore && itemInfoStore.data && itemInfoStore.data.length === 0">
            <div class="card red">
                <h3>Item Not Found</h3>
                <p>"{{ resolvedItemId }}" could not be found.</p>
            </div>
        </div>
        <div v-else>
            <div v-if="resolvedItemId" style="margin-bottom: var(--padding-md);">
                <div style="display: flex; gap: var(--padding-md); align-items: flex-start;">
                    <CellRenderer :row="thumbnailRow" :field="thumbnailField" renderer="details" />
                    <div class="details-grid" style="--details-grid-min-column-width: 300px;">
                        <div class="detail-item">
                            <label>Item#:</label>
                            <span :class="{ 'search-match': hasSearchMatch(resolvedItemId) }">{{ resolvedItemId }}</span>
                        </div>
                        <template v-if="itemInfoEntries">
                            <div v-for="[key, value] in itemInfoEntries" :key="key" class="detail-item">
                                <label>{{ key.charAt(0).toUpperCase() + key.slice(1) }}:</label>
                                <span :class="{ 'search-match': hasSearchMatch(value) }">{{ value != null && value !== '' ? value : '—' }}</span>
                            </div>
                        </template>
                        <template v-else>
                            <div class="detail-item"><span>...</span></div>
                        </template>
                    </div>
                </div>
            </div>
            <DataView
                :fields="TIMELINE_FIELDS"
                :rows="calendarData"
                :registry="TIMELINE_VIEWS"
                :container-path="containerPath"
                :navigate-to-path="navigateToPath"
                :decorations="decorations"
                :decoration-keys="TIMELINE_DECORATION_KEYS"
                :details-title="row => [row.event, row.note].filter(Boolean).join(' — ') || 'Event Details'"
                :show-search="true"
                :sync-search-with-url="true"
                :show-refresh="false"
                :is-loading="timelineStore?.isLoading ?? false"
                :loading-message="timelineStore?.loadingMessage || 'Loading timeline...'"
                :error="timelineStore?.error ?? null"
                :empty-message="(filterStartDate || filterEndDate) ? 'No inventory usage found in this date range. Try expanding the date filters.' : 'This item has no inventory changes. Set a date filter to see usage data.'"
            >
                <template #header-area>
                    <div class="button-bar">
                        <ScheduleFilterSelect
                            :container-path="containerPath"
                            :navigate-to-path="navigateToPath"
                            :show-advanced-button="true"
                            @search-selected="handleScheduleSearch"
                        />
                    </div>
                </template>
            </DataView>
        </div>
    `
};
