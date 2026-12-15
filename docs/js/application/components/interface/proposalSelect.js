import { html, NavigationRegistry, ProposalUtils } from '../../index.js';
import { getProposalsStore } from '../../utils/inventoryProposals.js';

/** The proposal a page applies: its container's `proposal` URL parameter ('' for none) */
export function selectedProposal(containerPath, currentPath) {
    return NavigationRegistry.getParametersForContainer(containerPath, currentPath)?.proposal || '';
}

/**
 * A report's proposal dropdown: picks a proposal whose quantity changes the report shows beside
 * its own quantities, kept in the container's `proposal` URL parameter (read it with
 * selectedProposal). Lists the active proposals, most recently updated first; a selected one no
 * longer active (committed, archived) stays listed while it is selected.
 */
export const ProposalSelect = {
    inject: ['appContext'],
    props: {
        containerPath: { type: String, required: true },
        navigateToPath: Function
    },
    data() {
        return { proposalsStore: getProposalsStore() };
    },
    computed: {
        proposal() {
            return selectedProposal(this.containerPath, this.appContext?.currentPath);
        },
        proposalNames() {
            const names = ProposalUtils.groupProposals(this.proposalsStore?.data || [])
                .filter(p => !p.committed && !p.archived)
                .map(p => p.name);
            return !this.proposal || names.includes(this.proposal) ? names : [this.proposal, ...names];
        }
    },
    methods: {
        select(name) {
            NavigationRegistry.updateContainerParams(this.containerPath, this.appContext?.currentPath, { proposal: name || undefined }, this.navigateToPath);
        }
    },
    template: html`
        <select :value="proposal" title="Apply a proposal's quantity changes" @change="select($event.target.value)">
            <option value="">{{ proposal ? 'No Proposal' : 'Select Proposal' }}</option>
            <option v-for="name in proposalNames" :key="name" :value="name">{{ name }}</option>
        </select>
    `
};
