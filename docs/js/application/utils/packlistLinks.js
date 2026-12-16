import { html } from '../index.js';

/**
 * The "View Packlist" card, shared by the pages that name a show (Schedule, item timeline).
 * It opens the show's packlist, or a picker when the show has several (one per booth).
 */

// One button per tab, straight into the modal's .content (several root nodes)
const PacklistSelectModal = {
    inheritAttrs: false,
    props: ['tabs', 'onNavigate'],
    emits: ['close-modal'],
    template: html`
        <button v-for="tab in tabs" :key="tab"
            class="card-button white"
            @click="() => { onNavigate(tab); $emit('close-modal') }">
            {{ tab }}
        </button>
    `
};

/**
 * @param {string[]} tabs - the show's packlist tab titles
 * @param {{ modal: Object, navigate: Function }} context - the page's $modal and navigate(path)
 * @returns {Object|null} a decoration card ({ message, action, ... }), or null with no tabs. Beside a
 *   value it is a plain card; a page whose column holds only the card adds `button: true` (full width).
 */
export function viewPacklistCard(tabs, { modal, navigate }) {
    if (!Array.isArray(tabs) || tabs.length === 0) return null;
    const open = (tab) => navigate(`packlist/${tab}`);
    return {
        message: tabs.length > 1 ? `View Packlist (${tabs.length})` : 'View Packlist',
        class: 'white',
        title: tabs.join('\n'),
        action: () => tabs.length === 1
            ? open(tabs[0])
            : modal.custom(PacklistSelectModal, { tabs, onNavigate: open }, 'Select Packlist')
    };
}
