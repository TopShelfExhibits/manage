import { html, Requests, getReactiveStore, modalManager, canEdit } from '../../index.js';
import { modalLockMixin } from '../../utils/editLock.js';
import { editAreaOfPage } from '../../../data_management/utils/helpers.js';

// Shared store for all page notes — loaded once, reused across all container instances
function getNotesStore() {
    return getReactiveStore(
        Requests.getPageNotes,
        Requests.savePageNotes,
        []
    );
}

// Modal component rendered inside the ModalManager for editing/adding a note
const PageNoteEditModal = {
    mixins: [modalLockMixin],
    props: {
        existingNote: { type: Object, default: null },
        containerPath: { type: String, required: true },
        onSaved: { type: Function, required: true },
        onRemoved: { type: Function, required: true }
    },
    data() {
        return {
            noteText: '',
            noteColor: '',
            noteSize: 'Normal',
            modalLock: { namespace: 'CACHE', key: 'Notes', what: 'Page notes' },
            isSaving: false,
            colorOptions: [
                { value: '', label: 'Normal' },
                { value: 'blue', label: 'Blue' },
                { value: 'green', label: 'Green' },
                { value: 'yellow', label: 'Yellow' },
                { value: 'orange', label: 'Orange' },
                { value: 'red', label: 'Red' },
                { value: 'purple', label: 'Purple' }
            ],
            sizeOptions: [
                { value: 'Normal', label: 'Normal' },
                { value: 'Medium', label: 'Medium' },
                { value: 'Large', label: 'Large' }
            ]
        };
    },
    mounted() {
        this.noteText = this.existingNote?.Note || '';
        this.noteColor = this.existingNote?.Color || '';
        this.noteSize = this.existingNote?.Size || 'Normal';
    },
    computed: {
        canSave() {
            return !this.lockError && !this.isSaving;
        }
    },
    methods: {
        async save() {
            if (!this.canSave) return;
            this.isSaving = true;
            try {
                await this.onSaved(this.noteText.trim(), this.noteColor, this.noteSize);
                this.$emit('close-modal');
            } catch (e) {
                modalManager.error(e?.message || 'Failed to save page note.', 'Save Failed');
            } finally {
                this.isSaving = false;
            }
        },
        async remove() {
            if (!this.canSave) return;
            this.isSaving = true;
            try {
                await this.onRemoved();
                this.$emit('close-modal');
            } catch (e) {
                modalManager.error(e?.message || 'Failed to remove page note.', 'Remove Failed');
            } finally {
                this.isSaving = false;
            }
        },
        cancel() {
            this.$emit('close-modal');
        }
    },
    template: html`
      <div class="page-note-edit-menu">
        <div v-if="lockError" class="card red">
            <p>{{ lockError }}</p>
        </div>
        <template v-else>
            <div class="page-note-edit-field">
                <label>Note</label>
                <textarea v-model="noteText"
                            :disabled="isSaving"
                            class="page-note-textarea"
                            placeholder="Enter a note for this page..."></textarea>
            </div>
            <div class="button-bar">
                <div class="page-note-edit-field">
                    <label for="note-color">Color</label>
                    <select id="note-color" v-model="noteColor" :disabled="isSaving">
                        <option v-for="color in colorOptions" :key="color.value" :value="color.value">
                            {{ color.label }}
                        </option>
                    </select>
                </div>
                <div class="page-note-edit-field">
                    <label for="note-size">Size</label>
                    <select id="note-size" v-model="noteSize" :disabled="isSaving">
                        <option v-for="size in sizeOptions" :key="size.value" :value="size.value">
                            {{ size.label }}
                        </option>
                    </select>
                </div>
            </div>
        </template>
        <div class="button-bar">
            <button :disabled="!canSave" @click="save">Save</button>
            <button v-if="existingNote && !lockError"
                    :disabled="!canSave"
                    class="gray"
                    @click="remove">Remove Note</button>
            <button class="gray" @click="cancel">Cancel</button>
        </div>
      </div>
    `
};

// Menu component for hamburger menu integration
export const PageNoteMenuComponent = {
    props: {
        containerPath: { type: String, required: true }
    },
    computed: {
        notesStore() {
            return getNotesStore();
        },
        cleanPath() {
            return this.containerPath ? this.containerPath.split('?')[0] : '';
        },
        currentNote() {
            if (!Array.isArray(this.notesStore.data) || !this.cleanPath) return null;
            return this.notesStore.data.find(n => n.Path === this.cleanPath) || null;
        },
        // A note belongs to its page's edit area (pages outside inventory, pack lists and the schedule: admin)
        mayEdit() {
            return canEdit(editAreaOfPage(this.cleanPath));
        }
    },
    methods: {
        openEditModal() {
            modalManager.custom(
                PageNoteEditModal,
                {
                    existingNote: this.currentNote,
                    size: 'card',
                    containerPath: this.cleanPath,
                    onSaved: (text, color, size) => this.saveNote(text, color, size),
                    onRemoved: () => this.removeNote()
                },
                this.currentNote ? 'Modify Page Note' : 'Add Page Note'
            );
        },
        async saveNote(text, color, size) {
            // History is recorded by the database layer on save (Requests.savePageNotes)
            const store = this.notesStore;
            const existingIndex = store.data.findIndex(n => n.Path === this.cleanPath);

            if (existingIndex >= 0) {
                store.data[existingIndex].Note = text;
                store.data[existingIndex].Color = color;
                store.data[existingIndex].Size = size;
            } else {
                store.addRow({ Path: this.cleanPath, Note: text, Color: color, Size: size, edithistory: '' });
            }
            const saved = await store.save('Saving note...');
            if (!saved) {
                throw new Error(store.error || 'Page note could not be saved.');
            }
        },
        async removeNote() {
            const store = this.notesStore;
            const existingIndex = store.data.findIndex(n => n.Path === this.cleanPath);
            if (existingIndex >= 0) {
                store.markRowForDeletion(existingIndex);
            }
            const saved = await store.save('Removing note...');
            if (!saved) {
                throw new Error(store.error || 'Page note could not be removed.');
            }
        }
    },
    template: html`
        <div v-if="mayEdit" class="page-note-menu-item">
            <button @click="openEditModal">
                {{ currentNote ? 'Modify Page Note' : 'Add Page Note' }}
            </button>
        </div>
    `
};

export const PageNoteComponent = {
    props: {
        containerPath: { type: String, required: true }
    },
    computed: {
        notesStore() {
            return getNotesStore();
        },
        // Strip query params for matching
        cleanPath() {
            return this.containerPath ? this.containerPath.split('?')[0] : '';
        },
        currentNote() {
            if (!Array.isArray(this.notesStore.data) || !this.cleanPath) return null;
            return this.notesStore.data.find(n => n.Path === this.cleanPath) || null;
        }
    },

    template: html`
        <transition name="expand">
            <div v-if="!notesStore.isLoading && currentNote" class="content">
                <p v-if="currentNote.Size === 'Normal' || !currentNote.Size" :class="currentNote.Color || ''">{{ currentNote.Note }}</p>
                <h3 v-else-if="currentNote.Size === 'Medium'" :class="currentNote.Color || ''">{{ currentNote.Note }}</h3>
                <h2 v-else-if="currentNote.Size === 'Large'" :class="currentNote.Color || ''">{{ currentNote.Note }}</h2>
            </div>
        </transition>
    `
};
