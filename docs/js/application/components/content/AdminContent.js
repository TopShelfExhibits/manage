import { html, getPreferencesStore, getReactiveStore, Requests, editAccess, authState, modalManager, editPreferences } from '../../index.js';
import { acquireSheetLock } from '../../utils/editLock.js';
import { EDIT_ACCESS_PREFERENCES, EDIT_AREA_LABELS } from '../../../data_management/utils/helpers.js';

// The preference rows a missing edit access setting is added as (Page 'admin': edited here)
const ACCESS_ROWS = {
    admin: { name: 'Admins', description: 'usernames (the email before @) who edit everything and open the admin page' },
    inventory: { name: 'Inventory Editors', description: 'usernames who may edit inventory, proposals and inventory parameters; "*" for everyone' },
    packlists: { name: 'Pack List Editors', description: 'usernames who may edit pack lists and pack list parameters; "*" for everyone' },
    schedule: { name: 'Schedule Editors', description: 'usernames who may edit the schedule (design queue, transships, show names and links) and schedule parameters; "*" for everyone' }
};

// What a setting's value means, in words
function describeAccess(area, row) {
    if (!row) return area === 'admin' ? 'Not set: the default admin' : 'Not set: everyone';
    let list;
    try { list = JSON.parse(row.value || '[]'); } catch { return 'Unreadable: admins only'; }
    if (!Array.isArray(list)) return 'Unreadable: admins only';
    if (list.includes('*')) return 'Everyone';
    if (!list.length) return area === 'admin' ? 'Empty: the default admin' : 'Admins only';
    return list.join(', ');
}

/**
 * Admin page (route 'admin', in the navigation for admins only): who may edit what. Each area's
 * editors are a preference row (EDIT_ACCESS_PREFERENCES, Page 'admin'); this page shows them,
 * edits them in the shared preferences editor, and adds the ones missing. The API applies them to
 * every write (MUTATION_AREAS, api.js).
 */
export const AdminContent = {
    props: {
        containerPath: { type: String, default: 'admin' }
    },
    data() {
        return { adding: false, EDIT_AREA_LABELS, usersStore: getReactiveStore(Requests.getUsernames) };
    },
    computed: {
        prefsStore() {
            return getPreferencesStore();
        },
        access() {
            return editAccess();
        },
        // One per area: its row (null while missing) and what it means
        settings() {
            const rows = Array.isArray(this.prefsStore.originalData) ? this.prefsStore.originalData : [];
            return Object.entries(EDIT_ACCESS_PREFERENCES).map(([area, id]) => {
                const row = rows.find(p => p.id === id) || null;
                return { area, id, row, label: ACCESS_ROWS[area].name, summary: describeAccess(area, row) };
            });
        },
        missing() {
            return this.settings.filter(setting => !setting.row);
        },
        // Everyone with saved user data (nearly everyone who has signed in)
        usernames() {
            return Array.isArray(this.usersStore.data) ? this.usersStore.data : [];
        },
        username() {
            return String(authState.user?.email || '').split('@')[0];
        }
    },
    methods: {
        editAccessSettings() {
            const ids = new Set(this.settings.filter(s => s.row).map(s => s.id));
            editPreferences((this.prefsStore.data || []).filter(p => ids.has(p.id)), 'Edit Access');
        },
        // Add the missing rows: admins start as this admin, editors as everyone (as when missing)
        async addMissing() {
            if (this.adding) return;
            this.adding = true;
            let release = null;
            try {
                release = await acquireSheetLock('CACHE', 'Preferences', 'Global parameters', 'Nothing was added.');
                const store = this.prefsStore;
                for (const { area, id } of this.missing) {
                    store.addRow({
                        id, ...ACCESS_ROWS[area], page: 'admin', type: 'json',
                        value: JSON.stringify(area === 'admin' ? [this.username] : ['*']), edithistory: ''
                    });
                }
                if (!await store.save('Adding edit access settings...')) {
                    throw new Error(store.error || 'The settings could not be added.');
                }
            } catch (error) {
                modalManager.error(error.message, 'Edit Access');
            } finally {
                release?.();
                this.adding = false;
            }
        }
    },
    template: html`
        <div v-if="!access.loaded" class="content"><p>Loading...</p></div>
        <div v-else-if="!access.admin" class="card red"><p>The admin page is for admins.</p></div>
        <template v-else>
            <!-- Titled cards (content-header, then a content column that spaces its blocks), as the cards view draws them -->
            <div class="card">
                <div class="content-header"><h3>Edit access</h3></div>
                <div class="content">
                    <p>Who may edit each part of the app, by username (the email before @). Editors of a part also edit its page parameters and page notes; other parameters and notes are for admins. Admins edit everything.</p>
                    <div class="details-grid">
                        <div v-for="setting in settings" :key="setting.id" class="detail-item">
                            <label>{{ setting.label }}</label>
                            <span>{{ setting.summary }}</span>
                        </div>
                    </div>
                    <div class="button-bar">
                        <button :disabled="missing.length === settings.length" @click="editAccessSettings">Edit Access</button>
                        <button v-if="missing.length" :disabled="adding" class="white" @click="addMissing">
                            {{ adding ? 'Adding...' : 'Add missing settings (' + missing.length + ')' }}
                        </button>
                    </div>
                </div>
            </div>
            <div class="card">
                <div class="content-header"><h3>Users</h3></div>
                <div class="content">
                    <p v-if="usersStore.isLoading && !usernames.length">Loading...</p>
                    <template v-else>
                        <p>Everyone who has signed in and saved settings ({{ usernames.length }}):</p>
                        <p>{{ usernames.join(', ') || 'None yet.' }}</p>
                    </template>
                </div>
            </div>
            <div class="card">
                <div class="content-header"><h3>Your access</h3></div>
                <div class="content">
                    <div class="details-grid">
                        <div v-for="area in ['inventory', 'packlists', 'schedule', 'admin']" :key="area" class="detail-item">
                            <label>{{ EDIT_AREA_LABELS[area] }}</label>
                            <span>{{ access[area] ? 'Edit' : 'View' }}</span>
                        </div>
                    </div>
                </div>
            </div>
        </template>
    `
};
