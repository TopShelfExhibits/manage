import { html, Requests } from '../../index.js';

/**
 * Keyword used in NameOverrides table to indicate "ignore forever" (permanently suppress alerts).
 * This must match the IGNORE_KEYWORD constant in production-utils.js.
 */
const IGNORE_KEYWORD = '__IGNORE__';

/**
 * Apply a resolution option to the client/show index: add the name, an abbreviation, a custom name
 * (one the index already has takes the value as an abbreviation instead) or a name override. The
 * schedule, the pack lists and the index mismatch report all apply their picks through it.
 * @param {'client'|'show'} referenceType
 * @param {{ actionType: string, canonicalName?: string, abbreviation?: string, scheduleId?: string, packlistId?: string }} option
 * @returns {Promise<{ applied: boolean, message?: string }>} message: why the index refused the write
 */
export async function applyIndexOption(referenceType, { actionType, canonicalName, abbreviation, scheduleId, packlistId }) {
    let result;
    if (actionType === 'add-new') {
        await Requests.addScheduleReferenceName(referenceType, canonicalName);
        return { applied: true };
    } else if (actionType === 'add-override-link' || actionType === 'add-override-ignore') {
        await Requests.addNameOverride(scheduleId || '', packlistId || '');
        return { applied: true };
    } else if (actionType === 'add-abbreviation') {
        result = await Requests.appendScheduleReferenceAbbreviation(referenceType, canonicalName, abbreviation);
    } else if (actionType === 'add-custom') {
        result = await Requests.addCustomScheduleReferenceEntry(referenceType, canonicalName, abbreviation);
        if (!result?.applied && result?.conflict?.field === 'name' && result.conflict.existingName) {
            result = await Requests.appendScheduleReferenceAbbreviation(referenceType, result.conflict.existingName, abbreviation);
        }
    } else {
        return { applied: false };
    }
    if (result?.applied) return { applied: true };
    const { field, value, existingName } = result?.conflict || {};
    const shown = value || (actionType === 'add-abbreviation' ? abbreviation : canonicalName);
    return { applied: false, message: `The ${field === 'abbreviation' ? 'abbreviation' : 'name'} "${shown}" already exists${existingName ? ` on ${existingName}` : ''}.` };
}

/**
 * A modal asking for one new index value: a custom client/show name, or an abbreviation. Its nodes
 * go straight into the modal's .content.
 * onSubmit(value) → { applied, message }: closes when applied, else shows the message.
 */
export const IndexValueEntryComponent = {
    inheritAttrs: false,
    props: {
        label: String,
        placeholder: String,
        initialValue: { type: String, default: '' },
        onSubmit: Function
    },
    data() {
        return {
            value: this.initialValue,
            isSubmitting: false,
            errorMessage: ''
        };
    },
    methods: {
        async submit() {
            if (this.isSubmitting) return;
            const nextValue = this.value.trim();
            if (!nextValue) {
                this.errorMessage = 'Enter a value before submitting.';
                return;
            }
            this.isSubmitting = true;
            this.errorMessage = '';
            try {
                const result = await this.onSubmit?.(nextValue);
                if (result?.applied) {
                    this.$emit('close-modal');
                    return;
                }
                this.errorMessage = result?.message || 'That value already exists in the index or abbreviations.';
            } catch (error) {
                this.errorMessage = error?.message || 'Unable to add the entry.';
            } finally {
                this.isSubmitting = false;
            }
        }
    },
    template: html`
        <label>{{ label }}</label>
        <input
            type="text"
            v-model="value"
            :disabled="isSubmitting"
            :placeholder="placeholder"
            class="search-input"
            @keydown.enter.prevent="submit"
        />
        <p v-if="errorMessage" class="red">{{ errorMessage }}</p>
        <div class="button-bar">
            <button @click="submit" :disabled="isSubmitting || !value.trim()" class="blue">Submit</button>
            <button @click="$emit('close-modal')" :disabled="isSubmitting" class="gray">Cancel</button>
        </div>
    `
};

/**
 * The canonical name a schedule client/show value is given through the index (its white card,
 * Requests.checkScheduleReferenceState): how it matched, the name's abbreviations, and Add
 * Abbreviation, which asks for a new one (filled in with the value when it matched by closeness,
 * so adding it makes the match exact).
 *
 * Props:
 *   issue              { referenceType, rawValue, canonicalName, status: 'abbreviation'|'fuzzy', matchedAbbreviation, abbreviations }
 *   onAddAbbreviation  async (abbreviation) => { applied, message }; omitted when the user can't edit
 */
export const IndexNameComponent = {
    inject: ['$modal'],
    props: {
        issue: Object,
        onAddAbbreviation: { type: Function, default: null }
    },
    computed: {
        kind() {
            return this.issue.referenceType === 'show' ? 'show' : 'client';
        },
        matchText() {
            return this.issue.status === 'abbreviation'
                ? `"${this.issue.rawValue}" is an abbreviation of ${this.issue.canonicalName} in the ${this.kind} index.`
                : `"${this.issue.rawValue}" is not in the ${this.kind} index; the closest name, ${this.issue.canonicalName}, is used.`;
        },
        abbreviations() {
            return this.issue.abbreviations || [];
        }
    },
    methods: {
        openAddAbbreviation() {
            this.$modal.custom(IndexValueEntryComponent, {
                label: `A new abbreviation for ${this.issue.canonicalName}. It must not already be a name or abbreviation in the ${this.kind} index.`,
                placeholder: 'abbreviation...',
                initialValue: this.issue.status === 'fuzzy' ? this.issue.rawValue : '',
                onSubmit: async (abbreviation) => {
                    const result = await this.onAddAbbreviation(abbreviation);
                    if (result?.applied) this.$emit('close-modal');
                    return result;
                },
                modalClass: 'hamburger-menu'
            }, `Add abbreviation for ${this.issue.canonicalName}`);
        }
    },
    template: html`
        <p>{{ matchText }}</p>
        <label>{{ abbreviations.length ? 'Abbreviations of ' + issue.canonicalName : issue.canonicalName + ' has no abbreviations.' }}</label>
        <ul v-if="abbreviations.length">
            <li v-for="abbreviation in abbreviations" :key="abbreviation">
                <div class="card" :class="abbreviation === issue.matchedAbbreviation ? 'white' : ''">{{ abbreviation }}</div>
            </li>
        </ul>
        <button v-if="onAddAbbreviation" class="blue" @click="openAddAbbreviation">Add abbreviation</button>
    `,
    inheritAttrs: false
};

/**
 * Shared modal component for resolving missing client/show index entries. Open it with
 * openIndexResolutionModal (ScheduleTable, the pack list pages, IndexMismatchReport).
 *
 * Props:
 *   issue             { referenceType, rawValue }
 *   options           Array of resolution option objects from getReferenceResolutionOptions
 *   includeAllCandidates  Boolean — switches to full-list browse mode with filter input
 *   onSelectOption    async (option) => { applied, browsedAll, message }: closes when applied or
 *                     browsedAll, else stays open. The schedule and pack lists apply the pick at once
 *                     (applyIndexOption); the mismatch report keeps it for its Save.
 */
export const IndexResolutionComponent = {
    inject: ['$modal'],
    props: {
        issue: Object,
        options: Array,
        includeAllCandidates: Boolean,
        onSelectOption: Function,
        showDescription: { type: Boolean, default: true },
        // Override feature: sources driving this mismatch (array of {sourceType, identifier})
        sources: { type: Array, default: () => [] },
        // async (sourceType) => string[] — fetches available link targets for the given domain
        onFetchOverrideTargets: { type: Function, default: null },
        // async (scheduleId, packlistId) => { applied } — persists the override
        onAddOverride: { type: Function, default: null }
    },
    data() {
        return {
            filterText: '',
            isSubmitting: false
        };
    },
    computed: {
        filteredOptions() {
            if (!this.includeAllCandidates || !this.filterText.trim()) {
                return this.options;
            }
            const search = this.filterText.trim().toLowerCase();
            // A name is found by its abbreviations too
            return this.options.filter(option => {
                const searchableText = [option.canonicalName || option.label, ...(option.abbreviations || [])].join(' ');
                return searchableText.toLowerCase().includes(search);
            });
        },
        hasOverrideOption() {
            return !!this.onAddOverride && !!this.onFetchOverrideTargets &&
                Array.isArray(this.sources) && this.sources.length > 0;
        }
    },
    methods: {
        async selectOption(option) {
            if (this.isSubmitting) return;
            this.isSubmitting = true;
            try {
                let result;
                if (this.onSelectOption) {
                    result = await this.onSelectOption(option);
                }
                if (!result || result.applied || result.browsedAll) {
                    this.$emit('close-modal');
                } else {
                    this.isSubmitting = false;
                }
            } catch (error) {
                this.isSubmitting = false;
            }
        },
        async openCustomEntryModal() {
            if (this.isSubmitting) return;

            this.$modal.custom(IndexValueEntryComponent, {
                label: 'The new name must not already exist in the index or abbreviations.',
                placeholder: `new ${this.issue.referenceType} name...`,
                onSubmit: async (customName) => {
                    if (this.onSelectOption) {
                        const result = await this.onSelectOption({
                            actionType: 'add-custom',
                            label: `[NEW] ${customName}`,
                            canonicalName: customName,
                            abbreviation: this.issue.rawValue
                        });
                        if (result?.applied) {
                            this.$emit('close-modal');
                        }
                        return result;
                    }
                    return { applied: false, message: 'Unable to submit the custom entry.' };
                },
                modalClass: 'hamburger-menu'
            }, `Enter custom new ${this.issue.referenceType}`);
        },

        async openOverrideModal(source) {
            if (this.isSubmitting || !this.onFetchOverrideTargets || !this.onAddOverride) return;
            if (!source || !source.identifier) return;

            const sourceType = source.sourceType;
            const sourceIdentifier = source.identifier;

            // Extract year from source identifier for filtering
            const yearMatch = String(sourceIdentifier || '').match(/\b(\d{4})\b/);
            const year = yearMatch ? yearMatch[1] : null;

            let allTargets = [];
            try {
                allTargets = await this.onFetchOverrideTargets(sourceType);
            } catch (e) {
                return;
            }

            // Filter to matching year only
            const targets = year
                ? allTargets.filter(t => t.includes(year))
                : allTargets;

            const self = this;
            const OverrideSelectModal = {
                inject: ['$modal'],
                props: {
                    sourceType: String,
                    sourceIdentifier: String,
                    targets: Array,
                    onConfirm: Function
                },
                data() {
                    return { filterText: '', isSubmitting: false };
                },
                computed: {
                    filteredTargets() {
                        const search = this.filterText.trim().toLowerCase();
                        if (!search) return this.targets;
                        return this.targets.filter(t => t.toLowerCase().includes(search));
                    },
                    targetDomainLabel() {
                        return this.sourceType === 'packlist' ? 'schedule entry' : 'packlist';
                    }
                },
                methods: {
                    async selectTarget(targetId) {
                        if (this.isSubmitting) return;
                        this.isSubmitting = true;
                        try {
                            const scheduleId = this.sourceType === 'packlist' ? targetId : this.sourceIdentifier;
                            const packlistId = this.sourceType === 'packlist' ? this.sourceIdentifier : targetId;
                            const result = await this.onConfirm?.(scheduleId, packlistId);
                            if (result?.applied !== false) this.$emit('close-modal');
                            else this.isSubmitting = false;
                        } catch (e) {
                            this.isSubmitting = false;
                        }
                    },
                    async ignoreForever() {
                        if (this.isSubmitting) return;
                        this.isSubmitting = true;
                        try {
                            const scheduleId = this.sourceType === 'schedule' ? this.sourceIdentifier : IGNORE_KEYWORD;
                            const packlistId = this.sourceType === 'packlist' ? this.sourceIdentifier : IGNORE_KEYWORD;
                            const result = await this.onConfirm?.(scheduleId, packlistId);
                            if (result?.applied !== false) this.$emit('close-modal');
                            else this.isSubmitting = false;
                        } catch (e) {
                            this.isSubmitting = false;
                        }
                    }
                },
                template: html`
                    <div :style="isSubmitting ? 'opacity: 0.7;' : ''">
                        <div v-if="targets.length" class="input-container" style="margin-bottom: 0.5rem;">
                            <input type="text" v-model="filterText" :disabled="isSubmitting" placeholder="Search..." class="search-input" style="width: 100%;" />
                        </div>
                        <ul>
                            <li v-if="!targets.length" class="card">No available {{ targetDomainLabel }}s found for this year.</li>
                            <li>
                                <button @click="ignoreForever" :disabled="isSubmitting" class="red" style="text-align: left; width: 100%;">
                                    Permanently ignore errors for this entry
                                </button>
                            </li>
                            <li v-for="target in filteredTargets" :key="target">
                                <button @click="selectTarget(target)" :disabled="isSubmitting" class="white" style="text-align: left;">
                                    {{ target }}
                                </button>
                            </li>
                        </ul>
                    </div>
                `
            };

            const targetDomainLabel = sourceType === 'packlist' ? 'schedule entry' : 'packlist';
            this.$modal.custom(OverrideSelectModal, {
                sourceType,
                sourceIdentifier,
                targets,
                onConfirm: async (scheduleId, packlistId) => {
                    const result = await self.onAddOverride(scheduleId, packlistId);
                    // Close the parent modal on successful override
                    if (result?.applied !== false) {
                        self.$emit('close-modal');
                    }
                    return result;
                },
                modalClass: 'hamburger-menu'
            }, `Link to ${targetDomainLabel}`);
        }
    },
    template: html`
        <div :style="isSubmitting ? 'opacity: 0.7;' : ''">
            <div v-if="includeAllCandidates" class="input-container" style="margin-bottom: 0.5rem;">
                <input type="text" v-model="filterText" :disabled="isSubmitting" placeholder="Filter options..." class="search-input" style="width: 100%;" />
            </div>
            <div v-else-if="showDescription" style="margin-bottom: 1rem;">
                <p>A production schedule index entry was missing.</p>
                <p v-if="isSubmitting">Applying update...</p>
                <p v-else>Resolve below to prevent analytics issues:</p>
            </div>
            <ul>
                <li v-for="option in filteredOptions" :key="option.actionType + '-' + option.label">
                    <button
                        @click="selectOption(option)"
                        :disabled="isSubmitting"
                        :class="option.buttonClass || 'white'"
                        style="text-align: left;"
                    >
                        {{ option.label }}<small v-if="option.abbreviations?.length">, {{ option.abbreviations.join(', ') }}</small>
                    </button>
                </li>
                <li>
                    <button
                        @click="openCustomEntryModal"
                        :disabled="isSubmitting"
                        class="blue"
                        style="text-align: left; width: 100%;"
                    >
                        Enter custom new {{ issue.referenceType }}
                    </button>
                </li>
                <template v-if="hasOverrideOption && !includeAllCandidates">
                    <li v-for="source in sources" :key="source.sourceType + '-' + source.identifier">
                        <button
                            @click="openOverrideModal(source)"
                            :disabled="isSubmitting"
                            class=""
                            style="text-align: left; width: 100%;"
                        >
                            Override {{ source.identifier }}
                        </button>
                    </li>
                </template>
            </ul>
        </div>
    `
};

/**
 * Open IndexResolutionComponent for a client/show value the index doesn't name: the closest names
 * (Requests.getScheduleReferenceResolutionOptions), or every name once the user browses all, which
 * reopens it here. onSelectOption(option) → { applied, message } takes every other pick; an error
 * it throws is shown. The other props (sources, onAddOverride, showDescription) pass through.
 * @param {Object} modal - The page's $modal
 */
export async function openIndexResolutionModal(modal, { referenceType, rawValue, includeAllCandidates = false, onSelectOption, ...props }) {
    let options;
    try {
        options = (await Requests.getScheduleReferenceResolutionOptions(referenceType, rawValue, includeAllCandidates))?.options || [];
    } catch (error) {
        modal.error(`Failed to load resolution options: ${error.message}`, 'Index Resolution Error');
        return;
    }
    if (!options.length) {
        modal.alert('No resolution options available for this value.', 'Missing');
        return;
    }
    modal.custom(IndexResolutionComponent, {
        issue: { referenceType, rawValue },
        options,
        includeAllCandidates,
        onFetchOverrideTargets: (sourceType) => Requests.getOverrideTargets(sourceType),
        modalClass: 'hamburger-menu',
        ...props,
        onSelectOption: async (option) => {
            if (option.actionType === 'browse-all') {
                await openIndexResolutionModal(modal, { referenceType, rawValue, includeAllCandidates: true, onSelectOption, ...props });
                return { browsedAll: true };
            }
            try {
                return await onSelectOption(option);
            } catch (error) {
                modal.error(`Failed to apply resolution: ${error.message}`, 'Index Resolution Error');
                return { applied: false, message: error.message };
            }
        }
    }, includeAllCandidates ? `Select ${referenceType}` : `${referenceType === 'show' ? 'Show' : 'Client'} Missing`);
}

export const packlistIndexResolutionMixin = {
    methods: {
        // Override in consumer to reload state after an attachment change
        async _reloadAfterPacklistAttachmentChange(packlistTitle) {},

        async openSuggestedMatchModal(packlistTitle, scheduleIdentifier) {
            const ConfirmLinkModal = {
                inject: ['$modal'],
                props: { packlistTitle: String, scheduleIdentifier: String, onConfirm: Function },
                data() { return { isSubmitting: false }; },
                methods: {
                    async confirm() {
                        if (this.isSubmitting) return;
                        this.isSubmitting = true;
                        try {
                            await this.onConfirm();
                            this.$emit('close-modal');
                        } catch (e) {
                            this.isSubmitting = false;
                        }
                    }
                },
                template: html`
                    <div :style="isSubmitting ? 'opacity: 0.7;' : ''">
                        <p>This packlist appears to be a variant of a schedule entry:</p>
                        <p><strong>{{ scheduleIdentifier }}</strong></p>
                        <p>Link "{{ packlistTitle }}" to this schedule entry?</p>
                        <div class="button-bar">
                            <button @click="confirm" :disabled="isSubmitting" class="blue">Yes, Link</button>
                            <button @click="$emit('close-modal')" :disabled="isSubmitting" class="gray">Cancel</button>
                        </div>
                    </div>
                `
            };

            this.$modal.custom(ConfirmLinkModal, {
                packlistTitle,
                scheduleIdentifier,
                modalClass: 'hamburger-menu',
                onConfirm: async () => {
                    await Requests.addNameOverride(scheduleIdentifier, packlistTitle);
                    await this._reloadAfterPacklistAttachmentChange(packlistTitle);
                }
            }, 'Link Packlist to Schedule');
        },

        // A pick is applied at once; the page then reloads what the attachment changed
        openPacklistIndexResolutionModal(packlistTitle, referenceType, rawValue) {
            const reload = () => this._reloadAfterPacklistAttachmentChange(packlistTitle);
            return openIndexResolutionModal(this.$modal, {
                referenceType,
                rawValue,
                sources: packlistTitle ? [{ sourceType: 'packlist', identifier: packlistTitle }] : [],
                onAddOverride: async (scheduleId, packlistId) => {
                    await Requests.addNameOverride(scheduleId, packlistId);
                    await reload();
                    return { applied: true };
                },
                onSelectOption: async (option) => {
                    const result = await applyIndexOption(referenceType, option);
                    if (result.applied) await reload();
                    return result;
                }
            });
        }
    }
};
