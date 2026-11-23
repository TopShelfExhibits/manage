// caching
export { invalidateCache, cutoffSettled, fillCache, wrapMethods, clearCache, stampDataChange, ProgressBus, CacheInvalidationBus, triggerCachePoll, holdScheduledPolls, watchSpreadsheets, watchSource, isAppOutdated, checkAppVersion, assertAppCurrent, reportIntegrityError, areWritesHeld, releaseWritesHeld } from './utils/caching.js';
export { networkState, CONNECTION, checkConnection, onConnectionChange, whenConnected } from './utils/networkState.js';

// Data management components
export { Database } from './abstraction/database.js';
export { InventoryUtils, DEFAULT_INVENTORY_MAPPING } from './abstraction/inventory-utils.js';
export { ApplicationUtils, checkDateRollover } from './abstraction/application-utils.js';
export { PackListUtils } from './abstraction/packlist-utils.js';
export { ProductionUtils } from './abstraction/production-utils.js';
export { InstantWriteUtils } from './abstraction/instant-write-utils.js';
export { DropboxUtils } from './abstraction/dropbox-utils.js';

// Utility classes
export { PROJECTION_SETTINGS, PROJECTION_PAGE, resolveProjectionSettings, monthOf, addMonths, monthRange, shiftYears, peakByMonth, itemUse, itemQuantity, growthMultiplier, projectVolume, fillShows, projectMeasure, projectInventory, itemShortages } from './utils/inventory-projection.js';
export { WORK_CATEGORIES, WORK_BOOTH_SIZES, WORK_ALL_DONE_COLUMN, WORK_DONE_COLUMNS, WORK_PAGE, resolveWorkSettings, workHours, workMonth, workDone, projectWork } from './utils/work-projection.js';
export { parseBoothSquareFeet, parseDate, toISODateString, toUSDateString, currentDate, setTestToday, todayISOString, startOfTodayMs, offsetToISO, SHORTAGE_ALERT_DAYS_PREFERENCE, resolveShortageAlertDays, PREFERENCES_MAPPING, EDIT_AREAS, EDIT_ACCESS_PREFERENCES, EDIT_AREA_LABELS, resolveEditAccess, editAreaOfPage, editAreaOfTable, editAreasOfRowChanges, INVENTORY_TAB_PREFERENCES, resolveInventoryTabList, shortageAlertDateFilters, searchFilter, mapWithConcurrency, GetTopFuzzyMatch, GetParagraphMatchRating, ITEM_NUMBER_CHAR, itemVariantBase, resolveItemVariant, itemVariantFamilies, itemVariantKey, parseItemVariants, normalizeHeaderName, resolveSheetMapping, isLocalhost, sanitizeTabName, normalizeText, normalizeMatchKey, getRandomLoadingQuote } from './utils/helpers.js';
export { SEVERITY, remainingSeverity } from './utils/severity.js';
export { EditHistoryUtils, MAX_HISTORY_ENTRIES, ARCHIVE_TAB_NAME, ARCHIVE_HEADERS, INVENTORY_NOTE_MAX_LENGTH_PREFERENCE, DEFAULT_INVENTORY_NOTE_MAX_LENGTH, resolveInventoryNoteMaxLength, readRowMetadata, writeRowMetadata } from './utils/metadata-utils.js';
export { ProposalUtils, PROPOSALS_TAB_NAME, PROPOSAL_MAPPING, PROPOSAL_LOCK_NAMESPACE } from './utils/proposal-utils.js';
export { THUMBNAIL_FIELD, MAX_UPLOAD_DIM, parseThumbnails, serializeThumbnails, parseThumbnailEntries, serializeThumbnailEntries, firstThumbnail, primaryThumbnail, primaryThumbnailValue, addThumbnails, removeThumbnailAt, setPrimaryThumbnail, setThumbnailNote, setThumbnailCrop, normalizeCrop, thumbnailKey } from './utils/thumbnail-values.js';
