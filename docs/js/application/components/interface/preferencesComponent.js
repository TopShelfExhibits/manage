import { html, getPreferencesStore, modalManager, canEdit } from '../../index.js';
import { modalLockMixin } from '../../utils/editLock.js';
import { editAreaOfPage } from '../../../data_management/utils/helpers.js';

// Returns true if containerPath satisfies a Page pattern (supports * wildcard suffix)
// A preference row's Page: a page, a prefix ending in *, * for every page, or several of these
// separated by commas (a setting two pages share)
function matchesPagePattern(containerPath, pattern) {
    const clean = (containerPath || '').split('?')[0];
    return String(pattern || '').split(',').map(part => part.trim()).filter(Boolean).some(part => {
        if (part === '*') return true;
        if (part.endsWith('*')) return clean.startsWith(part.slice(0, -1));
        return clean === part;
    });
}

function parseValue(value, type) {
    if (type === 'integer') return parseInt(value, 10) || 0;
    if (type === 'double') return parseFloat(value) || 0;
    if (type === 'boolean') return value === 'true' || value === true;
    return value ?? '';
}

function serializeValue(value, type) {
    if (type === 'boolean') return String(value);
    return String(value ?? '');
}

const PreferencesEditModal = {
    name: 'PreferencesEditModal',
    mixins: [modalLockMixin],
    props: {
        preferences: { type: Array, required: true },
        onSaved: { type: Function, required: true }
    },
    data() {
        const editValues = {};
        this.preferences.forEach(p => {
            editValues[p.id] = parseValue(p.value, p.type);
        });
        return {
            editValues,
            modalLock: { namespace: 'CACHE', key: 'Preferences', what: 'Global parameters' },
            isSaving: false,
            jsonErrors: {}
        };
    },
    computed: {
        canSave() {
            return !this.lockError && !this.isSaving;
        }
    },
    methods: {
        validateJson(id, value) {
            try {
                JSON.parse(value);
                this.jsonErrors[id] = null;
            } catch (e) {
                this.jsonErrors[id] = e.message;
            }
        },
        async save() {
            if (!this.canSave) return;
            for (const pref of this.preferences) {
                if (pref.type === 'json') {
                    this.validateJson(pref.id, this.editValues[pref.id]);
                    if (this.jsonErrors[pref.id]) {
                        modalManager.error(`Invalid JSON for "${pref.name}": ${this.jsonErrors[pref.id]}`, 'Validation Error');
                        return;
                    }
                }
            }
            this.isSaving = true;
            try {
                await this.onSaved(this.editValues);
                this.$emit('close-modal');
            } catch (e) {
                modalManager.error(e?.message || 'Failed to save global parameters.', 'Save Failed');
            } finally {
                this.isSaving = false;
            }
        },
        cancel() {
            this.$emit('close-modal');
        }
    },
    template: html`
        <div v-if="lockError" class="card red">
            <p>{{ lockError }}</p>
            <div class="button-bar">
                <button @click="cancel" class="gray">Close</button>
            </div>
        </div>
        <div v-else class="cards-grid">
            <div v-for="pref in preferences" :key="pref.id" class="card">
                <h5>{{ pref.name }}</h5>
                <!-- <div class="form-group"> -->
                    <label v-if="pref.description">{{ pref.description }}</label>
                    <input v-if="pref.type === 'integer'"
                        type="number" step="1"
                        v-model.number="editValues[pref.id]"
                        :disabled="isSaving" />
                    <input v-else-if="pref.type === 'double'"
                        type="number" step="any"
                        v-model.number="editValues[pref.id]"
                        :disabled="isSaving" />
                    <input v-else-if="pref.type === 'boolean'"
                        type="checkbox"
                        v-model="editValues[pref.id]"
                        :disabled="isSaving" />
                    <div v-else-if="pref.type === 'json'">
                        <textarea v-model="editValues[pref.id]"
                                :disabled="isSaving"
                                @input="validateJson(pref.id, editValues[pref.id])"
                                rows="3"></textarea>
                        <small v-if="jsonErrors[pref.id]" class="red">{{ jsonErrors[pref.id] }}</small>
                    </div>
                    <input v-else
                        type="text"
                        v-model="editValues[pref.id]"
                        :disabled="isSaving" />
                <!-- </div> -->
            </div>
            <div class="button-bar">
                <button @click="save" :disabled="!canSave">Save</button>
                <button @click="cancel" class="gray">Cancel</button>
            </div>
        </div>
    `
};

/**
 * Edit preference rows in the editor modal (it holds the Preferences lock while open), then save
 * the new values. The page menu and the admin page both edit through this.
 * @param {Array<Object>} preferences - Rows of the preferences store to edit
 * @param {string} [title]
 */
export function editPreferences(preferences, title = 'Edit Global Parameters') {
    const store = getPreferencesStore();
    modalManager.custom(PreferencesEditModal, {
        preferences,
        size: 'card',
        onSaved: async (editValues) => {
            for (const pref of preferences) {
                const idx = store.data.findIndex(p => p.id === pref.id);
                if (idx !== -1) store.data[idx].value = serializeValue(editValues[pref.id], pref.type);
            }
            const saved = await store.save('Saving global parameters...');
            if (!saved) throw new Error(store.error || 'Global parameters could not be saved.');
        }
    }, title);
}

// The page's global parameters in its menu: a View Parameters button first, then their values with
// Edit. The menu is built each time it opens, so it opens on the button again.
export const PreferencesMenuComponent = {
    name: 'PreferencesMenuComponent',
    props: {
        containerPath: { type: String, required: true }
    },
    data() {
        return { showing: false };
    },
    computed: {
        prefsStore() {
            return getPreferencesStore();
        },
        matchingPreferences() {
            if (!Array.isArray(this.prefsStore.data)) return [];
            return this.prefsStore.data.filter(p => matchesPagePattern(this.containerPath, p.page));
        },
        // The ones this user may edit: a row's Page decides its edit area (report and shared rows are admin)
        editablePreferences() {
            return this.matchingPreferences.filter(p => canEdit(editAreaOfPage(p.page)));
        }
    },
    methods: {
        openEditModal() {
            editPreferences(this.editablePreferences);
        }
    },
    template: html`
        <button v-if="matchingPreferences.length > 0 && !showing" @click="showing = true">View Parameters</button>
        <div v-else-if="matchingPreferences.length > 0" class="preferences-menu-section">
            <button v-if="editablePreferences.length > 0" @click="openEditModal">Edit Global Parameters</button>
            <div class="card details-grid" style="--details-grid-min-column-width: 140px;">
                <div v-for="pref in matchingPreferences" :key="pref.id" class="detail-item">
                    <label class="pref-label">{{ pref.name }}:</label>
                    <span class="pref-value" :title="pref.value">{{ pref.value }}</span>
                </div>
            </div>
        </div>
    `
};
