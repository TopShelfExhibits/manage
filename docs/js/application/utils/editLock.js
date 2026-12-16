import { Requests, authState, CacheInvalidationBus, undoRegistry, isNetworkError, reportIntegrityError, editAccess } from '../index.js';
import { whenConnected } from '../../data_management/utils/networkState.js';
import { EDIT_AREA_LABELS } from '../../data_management/utils/helpers.js';

/**
 * Editing, in one place: whether the user may edit (edit access, auth.js) and whether they may
 * edit now (the tab's lock). A page edits when both say yes; otherwise it is read-only and its
 * edit banner says why. Every edit gate in the UI asks one of these:
 *  - a page that edits a locked tab: editLockMixin's allowEdit
 *  - a modal that edits a whole shared tab (page notes, preferences): modalLockMixin
 *  - anything else: canEdit(area) (auth.js)
 * The API checks edit access again on every write (MUTATION_AREAS, api.js).
 */

/**
 * A stable identifier for this browser profile, kept in localStorage, so a lock knows which of a
 * user's devices holds it. Clearing localStorage or a private window makes a new one, which is
 * safe: it shows the "Claim this device" banner rather than silently releasing another's lock.
 */
function getDeviceId() {
    let id = localStorage.getItem('_tse_device_id');
    if (!id) {
        id = crypto.randomUUID();
        localStorage.setItem('_tse_device_id', id);
    }
    return id;
}

/**
 * Take a sheet's edit lock for an operation that runs outside the page that edits the sheet
 * (adding to a proposal, committing one, a modal editing a shared tab). Refuses when someone else
 * holds the lock, or when this user holds it on another device: that session may have unsaved
 * edits, and releasing its lock afterwards would leave them unguarded (pages hand a lock over
 * with the Claim banner instead).
 * @param {string} namespace - Lock namespace, e.g. 'INVENTORY'
 * @param {string} key - Lock key, e.g. a tab name
 * @param {string} what - What is locked, for the error, e.g. "The Spring buy proposal"
 * @param {string} [consequence] - Appended to the error, e.g. "Nothing was added."
 * @returns {Promise<Function>} release() — call it when done (it never throws)
 * @throws {Error} When the lock can't be taken
 */
export async function acquireSheetLock(namespace, key, what, consequence = '') {
    const user = authState.user?.email;
    if (!user) throw new Error('Log in first');
    const refuse = (holder) => new Error(`${what} is ${holder}.${consequence ? ' ' + consequence : ''}`);
    const held = await Requests.getSheetLock(namespace, key);
    if (held && held.user === user && held.deviceId && held.deviceId !== getDeviceId()) {
        throw refuse('being edited on another of your devices');
    }
    if (!await Requests.lockSheet(namespace, key, user, getDeviceId())) {
        const lockInfo = await Requests.getSheetLock(namespace, key, user);
        throw refuse(`locked${lockInfo?.user ? ` by ${lockInfo.user}` : ''}`);
    }
    return () => Requests.unlockSheet(namespace, key, user).catch(() => {});
}

/**
 * modalLockMixin — a modal that edits a whole shared tab holds its lock while open.
 * The component provides `modalLock: { namespace, key, what }` (data). Provided: lockError, the
 * reason it can't edit (draw it instead of the form). The lock is released when the modal closes.
 * A lock request that gets no answer doesn't stop the edit: its save waits for the connection.
 */
export const modalLockMixin = {
    data() {
        return { lockError: null };
    },
    async mounted() {
        const { namespace, key, what } = this.modalLock;
        try {
            this._releaseLock = await acquireSheetLock(namespace, key, what);
        } catch (error) {
            if (!isNetworkError(error)) this.lockError = error.message;
        }
    },
    beforeUnmount() {
        this._releaseLock?.();
    }
};

/**
 * editLockMixin — Vue Options API mixin for a page that edits one locked tab.
 *
 * Only one user edits a tab at a time: the first edit takes the tab's lock (editWithLock), saving
 * or discarding releases it, and other sessions see the page read-only with a banner.
 *
 * ─── CONTRACT ────────────────────────────────────────────────────────────────
 * The component MUST provide (data or computed):
 *   editArea       String  — The edit area ('inventory', 'packlists'): edit access (auth.js)
 *   lockNamespace  String  — Lock namespace, e.g. 'INVENTORY' or 'PACK_LISTS'
 *   lockKey        String  — The tab locked, e.g. `this.tabTitle`
 *   activeStore    Object  — The page's reactive store (its first load is awaited before a
 *                            stale own lock is released; refused edits are reverted in it)
 *   isDirty        Boolean — Whether the page has unsaved edits
 * And MAY provide:
 *   editBlocked    Boolean — (computed) A page's own reason to be read-only (a committed proposal)
 *   editSubject    String  — (data) What the page edits, for messages (default 'table')
 *
 * ─── PROVIDED ────────────────────────────────────────────────────────────────
 * computed: allowEdit (edit access, the lock checked and free, not editBlocked: the one gate for
 *           the page's edit controls), editPermitted (edit access alone), editBanner (why the page
 *           is read-only: add it to the page's banners), lockOwnerDisplay
 * data:     lockedByOther (another user, or this user on another device: lockedBySelf), lockOwner,
 *           isLocked (this session holds it), lockCheckComplete
 * methods:  editWithLock (an edit applied at once, the lock taken behind it: the way to edit),
 *           checkLockStatus, claimLock, acquireLockForEdit
 */
export const editLockMixin = {
    data() {
        return {
            isLocked: false,
            lockingInProgress: false,
            lockedByOther: false,
            lockedBySelf: false,
            lockOwner: null,
            lockCheckComplete: false,
            editSubject: 'table'
        };
    },

    created() {
        this._lockInvalidationHandler = () => this.checkLockStatus();
        CacheInvalidationBus.on('api:getSheetLock', this._lockInvalidationHandler);
    },

    beforeUnmount() {
        if (this._lockInvalidationHandler) {
            CacheInvalidationBus.off('api:getSheetLock', this._lockInvalidationHandler);
        }
        this._cancelLockRetry?.();
    },

    computed: {
        editBlocked() {
            return false;
        },
        editPermitted() {
            return !!editAccess()[this.editArea];
        },
        allowEdit() {
            return this.editPermitted && this.lockCheckComplete && !this.lockedByOther && !this.editBlocked;
        },
        editBanner() {
            const access = editAccess();
            if (access.loaded && !access[this.editArea]) {
                return {
                    key: 'edit',
                    message: `View only: you don't have edit access to ${EDIT_AREA_LABELS[this.editArea]}.`,
                    visible: true
                };
            }
            return {
                key: 'edit',
                message: this.lockedBySelf
                    ? `You have this ${this.editSubject} open for editing on another device.`
                    : `Locked for edit by: ${this.lockOwnerDisplay}`,
                visible: this.lockedByOther,
                dismissible: false,
                action: this.lockedBySelf ? { label: 'Claim this device', fn: () => this.claimLock() } : null
            };
        },
        lockOwnerDisplay() {
            return this.lockOwner && this.lockOwner.includes('@')
                ? this.lockOwner.split('@')[0]
                : (this.lockOwner || 'Unknown');
        }
    },

    watch: {
        // The first edit takes the lock; saving or discarding releases it
        isDirty(value) {
            this.handleLockState(value);
        },

        'activeStore.lockConflictOwner'(newOwner) {
            if (!newOwner) return;
            this.setLockState(false, newOwner);
            if (this.activeStore) {
                this.$nextTick(() => {
                    if (this.activeStore.lockConflictOwner === newOwner) {
                        this.activeStore.lockConflictOwner = null;
                    }
                });
            }
        },

        'activeStore.error'(newError) {
            if (!newError) return;
            const match = newError.match(/locked by (.+)$/i);
            if (match) {
                this.setLockState(false, match[1]);
                this.$modal.alert(`Cannot save: locked by ${match[1]}`, 'Locked');
            }
        }
    },

    methods: {
        setLockState(isLocked, owner = null, isSelf = false) {
            this.isLocked = isLocked;
            this.lockedBySelf = isSelf;
            // isSelf means same user, different device — treat as foreign lock for all edit guards
            this.lockedByOther = !!(owner && (owner !== authState.user?.email || isSelf));
            this.lockOwner = owner;
        },

        /**
         * Reads the current lock for this tab and reconciles the page's state.
         *
         * - If another user holds the lock: marks lockedByOther = true.
         * - If this user holds a stale lock and has no unsaved edits: releases it.
         * - If no lock exists: clears lock state.
         *
         * Always sets lockCheckComplete = true when done. Called on mount, and again whenever a
         * lock changes (api:getSheetLock).
         */
        async checkLockStatus() {
            const user = authState.user?.email;
            if (!user || !this.lockKey) return;

            try {
                const lockInfo = await Requests.getSheetLock(this.lockNamespace, this.lockKey);

                if (lockInfo && lockInfo.user !== user) {
                    this.setLockState(false, lockInfo.user);
                    return;
                }

                if (lockInfo && lockInfo.user === user) {
                    // Lock belongs to this user — check whether it's from a different device.
                    // If so, don't release it: that would destroy the other session's work.
                    // Instead block editing on this device and show the "Claim" banner.
                    if (lockInfo.deviceId && lockInfo.deviceId !== getDeviceId()) {
                        this.setLockState(false, user, true); // isSelf = true
                        return;
                    }

                    this.setLockState(true, user);

                    // Wait for store to finish its initial load before deciding whether
                    // this is a stale own-lock. activeStore.initialLoad covers stores that
                    // track a separate "first load" flag; isLoading covers stores that don't.
                    if (this.activeStore && (this.activeStore.isLoading || this.activeStore.initialLoad)) {
                        await new Promise(resolve => {
                            const unwatch = this.$watch(
                                () => this.activeStore && !this.activeStore.isLoading && !this.activeStore.initialLoad,
                                (isReady) => {
                                    if (!isReady) return;
                                    unwatch();
                                    resolve();
                                }
                            );
                        });
                    }

                    if (!this.isDirty) {
                        const unlocked = await Requests.unlockSheet(this.lockNamespace, this.lockKey, user);
                        if (!unlocked) {
                            console.warn(`[editLock] Failed to remove stale lock for ${this.lockKey}`);
                        }
                        this.setLockState(false, null);
                    }
                } else {
                    this.setLockState(false, null);
                }
            } catch (error) {
                console.error(`[editLock] Failed to check lock status for ${this.lockKey}:`, error);
            } finally {
                this.lockCheckComplete = true;
            }
        },

        /**
         * Acquires or releases the lock as isDirty changes: dirty takes it (when the user may edit),
         * clean releases it. When it can't be had and edits are still in the store, they are
         * dropped (editWithLock drops them itself when its own lock request is refused).
         */
        async handleLockState(isDirty) {
            if (!this.lockCheckComplete || this.lockingInProgress || this.lockedByOther) return;
            if (isDirty && !this.editPermitted) return;

            const user = authState.user?.email;
            if (!user || !this.lockKey) return;

            this.lockingInProgress = true;

            try {
                if (isDirty && !this.isLocked) {
                    // Shares an edit's request (editWithLock)
                    const lockAcquired = await this.acquireLockForEdit();
                    if (!lockAcquired && this.lockedByOther && this.isDirty) {
                        console.warn(`[editLock] Sheet locked by ${this.lockOwner}`);
                        this.activeStore?.setData(this.activeStore.originalData);
                        this.$modal.alert(`Your unsaved changes were undone: this ${this.editSubject} is locked for editing by ${this.lockOwnerDisplay}.`, 'Locked');
                    }
                } else if (!isDirty && this.isLocked) {
                    const unlocked = await Requests.unlockSheet(this.lockNamespace, this.lockKey, user);
                    if (unlocked) {
                        this.setLockState(false, null);
                        // An edit made while the release was out still needs the lock
                        if (this.isDirty) Vue.nextTick(() => this.handleLockState(this.isDirty));
                    } else {
                        console.warn(`[editLock] Failed to release lock for ${this.lockKey}`);
                    }
                }
            } catch (error) {
                // A blocked change to cached data: the app banner says so and offers the refresh
                if (reportIntegrityError(error, { write: true, source: 'sheet lock' })) return;
                console.error(`[editLock] Lock operation failed for ${this.lockKey}:`, error);
                this.$modal.alert(
                    error.message?.includes('Failed to acquire write lock')
                        ? `Unable to acquire lock for ${this.lockKey}. The system is experiencing high concurrency. Please try again in a moment.`
                        : `Lock operation failed: ${error.message}`,
                    'Error'
                );
            } finally {
                this.lockingInProgress = false;
            }
        },

        /**
         * Claims this tab's lock for the current device, applies the other session's last autosave
         * so its edits are not lost, then refreshes the lock state so the banner clears.
         */
        async claimLock() {
            const user = authState.user?.email;
            if (!user || !this.lockKey) return;

            await Requests.lockSheet(this.lockNamespace, this.lockKey, user, getDeviceId());

            // Restore the other device's last autosave onto this device's store
            if (this.activeStore?.applyLatestBackup) {
                await this.activeStore.applyLatestBackup();
            }

            await this.checkLockStatus();
        },

        /**
         * Take the edit lock, or confirm it's held. Calls made while a request is out (several
         * quick edits, the isDirty watcher) share that one request.
         * @returns {Promise<boolean|null>} whether this session holds the lock; null when Google
         *   didn't answer (the lock is asked for again on reconnecting), or when the app blocked a
         *   change to cached data (saving is off until a refresh)
         */
        acquireLockForEdit() {
            if (this.isLocked) return Promise.resolve(true);
            if (!this._lockRequest) {
                this._lockRequest = this._requestLock().finally(() => { this._lockRequest = null; });
            }
            return this._lockRequest;
        },

        /**
         * An optimistic edit: apply() changes the store at once and the lock is taken behind it,
         * so an edit never waits on the lock. If the lock can't be had, every unsaved edit is put
         * back (the store returns to its loaded rows), as a refused lock does for the page
         * (handleLockState): without the lock none of them could be saved.
         * Offer edits only while allowEdit.
         * @param {Function} apply - Makes the edit
         * @param {Object} [options]
         * @param {string} [options.action] - What the edit does ("delete"): a refused edit then tells
         *   the user who holds the lock (cell edits leave it out; the edit banner says so)
         * @param {string} [options.undo] - Undo step type ("deletion"): the store's rows are captured
         *   for undo first, and the step is dropped again if the edit is reverted
         * @returns {Promise<boolean>} whether the edit stands
         */
        async editWithLock(apply, { action = null, undo = null } = {}) {
            const store = this.activeStore;
            const rows = store?.data;
            const routeKey = undo && rows ? this.appContext?.currentPath?.split('?')[0] : null;
            if (routeKey) undoRegistry.capture(rows, routeKey, { type: undo });
            apply();
            // null: no answer (the edit stands, and the lock is asked for again on reconnecting), or
            // a blocked change to cached data (the edit stands unsaved; saving waits for the refresh)
            if (await this.acquireLockForEdit() !== false) return true;
            store?.setData(store.originalData);
            if (routeKey) undoRegistry.discardLastSnapshotIfUnchanged(rows, routeKey);
            if (action) {
                this.$modal.alert(`Cannot ${action}: ${this.lockKey} is locked for editing by ${this.lockOwner ? this.lockOwnerDisplay : 'another user'}.`, 'Locked');
            }
            return false;
        },

        async _requestLock() {
            const user = authState.user?.email;
            if (!user || !this.lockKey) return false;

            try {
                const lockInfo = await Requests.getSheetLock(this.lockNamespace, this.lockKey, user);
                if (lockInfo) {
                    this.setLockState(false, lockInfo.user);
                    return false;
                }

                const lockAcquired = await Requests.lockSheet(this.lockNamespace, this.lockKey, user, getDeviceId());
                if (lockAcquired) {
                    this.setLockState(true, user);
                    return true;
                }

                const recheckInfo = await Requests.getSheetLock(this.lockNamespace, this.lockKey, user);
                if (recheckInfo) {
                    this.setLockState(false, recheckInfo.user);
                }
                return false;
            } catch (error) {
                if (isNetworkError(error)) {
                    this._retryLockWhenConnected();
                    return null;
                }
                // The app blocked a change to cached data: saving is off until the banner's refresh,
                // so the edit stays unsaved (its backup keeps it through the refresh), never retried
                if (reportIntegrityError(error, { write: true, source: 'sheet lock' })) return null;
                console.error(`[editLock] acquireLockForEdit failed for ${this.lockKey}:`, error);
                return false;
            }
        },

        // The lock request got no answer: ask again once requests go out, while edits still need
        // it. Someone else holding it by then is handled as on any refused lock (handleLockState).
        _retryLockWhenConnected() {
            if (this._cancelLockRetry) return;
            this._cancelLockRetry = whenConnected(() => {
                this._cancelLockRetry = null;
                if (this.isDirty && !this.isLocked) this.handleLockState(true);
            });
        }
    }
};
