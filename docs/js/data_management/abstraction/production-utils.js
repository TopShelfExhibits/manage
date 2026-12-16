import { Database, ApplicationUtils, offsetToISO, parseDate, toISODateString, toUSDateString, wrapMethods, searchFilter, GetTopFuzzyMatch, normalizeHeaderName, normalizeText, normalizeMatchKey, SEVERITY } from '../index.js';
import { estimateShipDate as _calculateShipDate, scheduleRowDate } from '../utils/ship-date.js'; // ship date with fallbacks; a row's dates in its show's year
import { parseBoothSquareFeet } from '../utils/helpers.js';
import { isCheckedValue } from '../utils/checkbox-values.js';
import { WORK_DONE_COLUMNS } from '../utils/work-projection.js';

/**
 * Keyword used in NameOverrides table to indicate "ignore forever" (permanently suppress alerts).
 * When an override has this keyword in one field, it means "ignore this identifier, don't link it".
 */
const IGNORE_KEYWORD = '__IGNORE__';

const SCHEDULE_TAB = 'Production Schedule';

/**
 * The Production Schedule columns that show dates and identities come from: Show, Client and Year
 * name the show, Identifier is the fallback name, and the rest are the dates (ship-date.js,
 * _calculateReturnDate). Quantity analysis reads only these (getScheduleDateRows), so edits to the
 * other columns, the task columns, don't rerun it.
 */
// The identity columns and Size: what show square feet read (getShowSquareFeet)
const SCHEDULE_SIZE_MAPPING = Object.fromEntries(
    ['Show', 'Client', 'Year', 'Identifier', 'Size'].map(header => [header, header])
);

// The identity columns and the work checkboxes: what finished work reads (getShowWorkDone)
const SCHEDULE_WORK_MAPPING = Object.fromEntries(
    ['Show', 'Client', 'Year', 'Identifier', ...WORK_DONE_COLUMNS].map(header => [header, header])
);

const SCHEDULE_DATE_MAPPING = Object.fromEntries(
    ['Show', 'Client', 'Year', 'Identifier', 'Ship', 'S. Install', 'S. Start', 'S. End', 'S. Dismantle', 'Recieved']
        .map(header => [header, header])
);

/**
 * Utility functions for production schedule operations
 */
class productionUtils_uncached {
    /**
     * Get mapping from ProductionSchedule table headers
     * @param {Object} deps - Dependency decorator for tracking calls
     * @returns {Promise<Object>} Mapping object where keys and values are the same (all available headers)
     */
    static async GetMappingFromProductionSchedule(deps) {
        const tabName = "Production Schedule";
        
        // Get the raw data (2D array) to extract headers from first row
        const rawData = await deps.call(Database.getData, 'PROD_SCHED', tabName);
        
        if (!rawData || rawData.length === 0) {
            //console.log('[production-utils] No data available to generate mapping');
            return {};
        }
        
        // Get headers from the first row of the 2D array and normalize them
        const headers = Array.isArray(rawData[0]) 
            ? rawData[0].map(h => normalizeHeaderName(h))
            : [];
        
        if (!Array.isArray(headers) || headers.length === 0) {
            //console.log('[production-utils] Invalid data structure, expected array of headers');
            return {};
        }
        
        // Create mapping where key equals value (identity mapping for all headers)
        const mapping = {};
        headers.forEach(header => {
            if (header && header.toString().trim()) { // Skip empty headers
                mapping[header] = header;
            }
        });
        
        //console.log('[production-utils] Generated mapping from ProductionSchedule headers:', mapping);
        return mapping;
    }

    /**
     * The schedule rows with only their date and identity columns (SCHEDULE_DATE_MAPPING), in sheet
     * order. Early cutoff: an edit to any other column leaves this value equal, so nothing computed
     * from it reruns.
     * @param {Object} deps
     * @returns {Promise<Array<Object>>}
     */
    static async getScheduleDateRows(deps) {
        return deps.call(Database.getData, 'PROD_SCHED', SCHEDULE_TAB, SCHEDULE_DATE_MAPPING);
    }

    /**
     * Square feet by canonical show identifier, from the Size column (parseBoothSquareFeet). Rows
     * sharing an identifier (a multi-booth show) add up; a show whose sizes can't be read is null.
     * Early cutoff: an edit to a column other than Size or the identity columns leaves this equal.
     * @param {Object} deps
     * @returns {Promise<Object<string, number|null>>}
     */
    static async getShowSquareFeet(deps) {
        const rows = await deps.call(Database.getData, 'PROD_SCHED', SCHEDULE_TAB, SCHEDULE_SIZE_MAPPING);
        const byId = {};
        for (const row of rows) {
            const identifier = await deps.call(ProductionUtils.getCanonicalIdentifierForScheduleRow, row);
            if (!identifier) continue;
            const sqft = parseBoothSquareFeet(row.Size);
            byId[identifier] = sqft === null ? (byId[identifier] ?? null) : (byId[identifier] || 0) + sqft;
        }
        return byId;
    }

    /**
     * The checked work columns (WORK_DONE_COLUMNS: Elev, Panels, Setups) by canonical show
     * identifier, for shows with any checked. A show on several rows (booths) has a column checked
     * only when every row has it. Early cutoff: an edit to another column leaves this equal.
     * @param {Object} deps
     * @returns {Promise<Object<string, string[]>>}
     */
    static async getShowWorkDone(deps) {
        const rows = await deps.call(Database.getData, 'PROD_SCHED', SCHEDULE_TAB, SCHEDULE_WORK_MAPPING);
        const byId = {};
        for (const row of rows) {
            const identifier = await deps.call(ProductionUtils.getCanonicalIdentifierForScheduleRow, row);
            if (!identifier) continue;
            const checked = WORK_DONE_COLUMNS.filter(column => isCheckedValue(row[column]));
            byId[identifier] = identifier in byId ? byId[identifier].filter(column => checked.includes(column)) : checked;
        }
        return Object.fromEntries(Object.entries(byId).filter(([, checked]) => checked.length));
    }

    /**
     * The schedule's date rows of one year (all rows when year is null) by computed identifier, the
     * first row winning, with the identifiers in schedule order. Shared by every getShowDates of
     * the year, so each is a lookup.
     * @param {Object} deps
     * @param {string|null} year
     * @returns {Promise<{byId: Object<string, Object>, candidates: string[]}>}
     */
    static async getScheduleDateMap(deps, year) {
        const rows = await deps.call(ProductionUtils.getScheduleDateRows);
        const byId = {};
        const candidates = [];
        for (const row of rows) {
            if (!row.Show || !row.Client || !row.Year) continue;
            if (year && String(parseInt(row.Year, 10)) !== year) continue;
            const computed = await deps.call(ProductionUtils.computeIdentifier, row.Show, row.Client, row.Year);
            if (computed && !Object.hasOwn(byId, computed)) {
                byId[computed] = row;
                candidates.push(computed);
            }
        }
        return { byId, candidates };
    }

    /**
     * Direction 2 (pack list → schedule): the date and identity columns of the show an identifier
     * names, a canonical schedule id or a pack list tab title, with the dates given full years; null
     * when no row matches. NameOverrides link a title to a schedule id; otherwise the title's year
     * narrows the schedule, so a title never matches another year's show, and the title is matched
     * against that year's identifiers. The date logic reads shows through this. Early cutoff: an edit
     * to another show leaves this value equal.
     * @param {Object} deps
     * @param {string} identifier
     * @returns {Promise<Object|null>}
     */
    static async getShowDates(deps, identifier) {
        if (!identifier) return null;
        const row = await _matchScheduleDateRow(deps, identifier);
        return row ? _withFullYearDates(row) : null;
    }

    /**
     * Canonical identifiers of the shows that pass the filters, once each, in schedule order (all
     * shows without filters). Date filters on the date columns read only the date rows; text
     * filters, and date filters on other columns, read the full rows (getOverlappingShows). Early
     * cutoff: a change that doesn't add or remove a show leaves this value equal.
     * @param {Object} deps
     * @param {Object|null} parameters - { dateFilters }, as getOverlappingShows takes
     * @param {Object|null} [searchParams] - Text filters, as getOverlappingShows takes
     * @returns {Promise<string[]>}
     */
    static async getOverlappingShowIds(deps, parameters = null, searchParams = null) {
        const dateFilters = parameters?.dateFilters || [];
        const narrow = !(searchParams && Object.keys(searchParams).length)
            && dateFilters.every(filter => filter.column === 'Return' || filter.column === 'Date' || Object.hasOwn(SCHEDULE_DATE_MAPPING, filter.column));
        const shows = narrow
            ? await _filterRowsByDates(deps, await deps.call(ProductionUtils.getScheduleDateRows), dateFilters,
                (identifier) => deps.call(ProductionUtils.getShowDates, identifier))
            : await deps.call(ProductionUtils.getOverlappingShows, parameters, searchParams);
        const ids = new Set();
        for (const row of shows) {
            const identifier = await deps.call(ProductionUtils.getCanonicalIdentifierForScheduleRow, row);
            if (identifier) ids.add(identifier);
        }
        return [...ids];
    }

    /**
     * Get overlapping shows based on parameters
     * @param {Object} deps - Dependency decorator for tracking calls
     * @param {Object} parameters - Filter parameters with dateFilters array
     * @param {Object} searchParams - Text search parameters
     * @returns {Promise<Array>} Array of filtered show data
     */
    static async getOverlappingShows(deps, parameters = null, searchParams = null) {
        //console.log('[production-utils] getOverlappingShows called with:', parameters);
        const tabName = "Production Schedule";
        
        // Get dynamic mapping from ProductionSchedule headers
        const mapping = await deps.call(ProductionUtils.GetMappingFromProductionSchedule);
        
        let data = await deps.call(Database.getData, 'PROD_SCHED', tabName, mapping);
        //console.log('[production-utils] Loaded schedule data:', data);

        // Apply text filters first
        if (searchParams) {
            data = searchFilter(data, searchParams);
        }

        // If no parameters or no date filters, return all data
        if (!parameters || !parameters.dateFilters || parameters.dateFilters.length === 0) {
            //console.log('[production-utils] No date filters provided, returning all data');
            return data;
        }

        const filtered = await _filterRowsByDates(deps, data, parameters.dateFilters,
            (identifier) => deps.call(ProductionUtils.getShowDetails, identifier));

        //console.log(`[production-utils] Filtered ${data.length} shows to ${filtered.length} matching date filters`);
        
        // Normalize all date columns to ensure correct years before returning.
        // This fixes user data entry errors (e.g., Dec ship dates for Jan shows).
        // NOTE: work on shallow copies — the source objects live in the Database.getData cache
        // and mutating them would corrupt dates for every subsequent cache hit.
        const normalizedRows = await Promise.all(filtered.map(async (row) => {
            const normalizedRow = _withFullYearDates(row);

            // Always publish canonical identifiers derived from (Client, Year, Show)
            // so stale/manual Identifier values cannot fork analytics keys.
            const canonicalIdentifier = await deps.call(ProductionUtils.getCanonicalIdentifierForScheduleRow, normalizedRow);
            if (canonicalIdentifier) {
                normalizedRow.Identifier = canonicalIdentifier;
            }

            return normalizedRow;
        }));

        return normalizedRows;
    }

    /**
     * Resolve a schedule row identifier to a canonical value.
     * Canonical form is always recomputed from Show/Client/Year when available.
     * Stored Identifier is only a fallback when row parts are incomplete.
     * @param {Object} deps
     * @param {Object} row
     * @returns {Promise<string>} Canonical identifier or empty string
     */
    static async getCanonicalIdentifierForScheduleRow(deps, row) {
        const storedIdentifier = normalizeText(row?.Identifier || '');
        const show = normalizeText(row?.Show || '');
        const client = normalizeText(row?.Client || '');
        const year = normalizeText(row?.Year || '');

        if (!show || !client || !year) {
            return storedIdentifier || '';
        }

        const computedIdentifier = await deps.call(ProductionUtils.computeIdentifier, show, client, year);
        if (!computedIdentifier) {
            return storedIdentifier || '';
        }

        if (
            storedIdentifier &&
            normalizeMatchKey(storedIdentifier) !== normalizeMatchKey(computedIdentifier)
        ) {
            console.warn(
                `[production-utils] Ignoring stale Identifier "${storedIdentifier}"; using canonical "${computedIdentifier}"`
            );
        }

        return computedIdentifier;
    }
    
    
    /**
     * Compute the "Identifier" value for a production schedule row
     * @param {string} showName - Show name
     * @param {string} clientName - Client name
     * @param {string} year - Production year
     * @param {Object} deps - Dependency decorator for tracking calls
     * @returns {Promise<string>} The computed identifier string
     */
    static async computeIdentifier(deps, showName, clientName, year) {
        if (!String(showName || '').trim()) return '';
        const referenceData = await deps.call(ProductionUtils.computeIdentifierReferenceData);
        const parts = _identifierParts(referenceData, showName, clientName, year);
        return `${parts.client} ${parts.year} ${parts.show}`.trim();
    }

    /**
     * The parts of a schedule row's identifier: client and show resolved through the index (name or
     * abbreviation; else the closest name, a look-alike character only under 6 characters), the year
     * as a number. computeIdentifier joins them. null when the show is blank.
     * @returns {Promise<{ client: string, year: string, show: string }|null>}
     */
    static async resolveIdentifierParts(deps, showName, clientName, year) {
        if (!String(showName || '').trim()) return null;
        const referenceData = await deps.call(ProductionUtils.computeIdentifierReferenceData);
        return _identifierParts(referenceData, showName, clientName, year);
    }

    /**
     * One client or show name resolved through the index: its canonical name when the name or one
     * of its abbreviations matches, else the name itself. fuzzy: when neither matches, the closest
     * index entry (for names under 6 characters, one look-alike character such as O/0), as schedule
     * rows are resolved. Names that aren't schedule
     * values (Dropbox folders, pack list tab parts) resolve strictly.
     * @param {'client'|'show'} kind
     * @param {string} name
     * @param {boolean} [fuzzy]
     * @returns {Promise<string>}
     */
    static async resolveIndexName(deps, kind, name, fuzzy = false) {
        const referenceData = await deps.call(ProductionUtils.computeIdentifierReferenceData);
        return _resolveIndexName(referenceData, kind, name, fuzzy);
    }

    /**
     * The client and show indexes (CACHE/Clients, CACHE/Shows), each name (trimmed; rows without
     * one skipped) with its abbreviations, in sheet order: what every index match reads.
     * @param {Object} deps - Dependency decorator for tracking calls
     * @returns {Promise<{clients:{indexData:Array<{name:string, abbreviations:string[]}>}, shows:{indexData:Array}}>}
     * @private
     */
    static async computeIdentifierReferenceData(deps) {
        const clientsData = await deps.call(Database.getData, 'CACHE', 'Clients', { name: 'Clients', abbr: 'Abbreviations' });
        const showsData = await deps.call(Database.getData, 'CACHE', 'Shows', { name: 'Shows', abbr: 'Abbreviations' });
        const buildRef = (data) => ({
            indexData: data
                .map(row => ({ name: normalizeText(row.name), abbreviations: _splitAbbreviations(row.abbr) }))
                .filter(entry => entry.name)
        });
        return { clients: buildRef(clientsData), shows: buildRef(showsData) };
    }

    /**
     * A client/show value the index doesn't name: a clickable alert, else null. The value is named
     * when it resolves as identifiers resolve it (resolveIndexName): by its name or an abbreviation,
     * and, for a schedule value (fuzzy), by the closest name; a pack list title part resolves strictly,
     * as titles match. If scheduleRow is provided, a NameOverride for the row suppresses the alert.
     * @param {Object} deps
     * @param {string} rawName
     * @param {'client'|'show'} referenceType
     * @param {Object} [scheduleRow] - Optional row with Client, Show, Year for override checking
     * @param {boolean} [fuzzy]
     * @returns {Promise<{message:string, type:'index-reference', severity:string, clickable:true, referenceType:string, rawValue:string}|null>}
     */
    static async checkReferenceNameState(deps, rawName, referenceType = 'client', scheduleRow = null, fuzzy = true) {
        // If we have schedule row context, check for overrides first
        // Check both schedule and packlist fields since identifiers should match
        if (scheduleRow && scheduleRow.Client && scheduleRow.Show && scheduleRow.Year) {
            const overrides = await deps.call(ProductionUtils.getNameOverrides);
            const identifier = await deps.call(ProductionUtils.computeIdentifier, 
                scheduleRow.Show, scheduleRow.Client, scheduleRow.Year);
            
            if (identifier && _findOverride(overrides, normalizeText(identifier).toLowerCase())) {
                return null;
            }
            // Fallback: the override may have been stored using the raw (unresolved) field values
            // when the show/client name fuzzy-matches to a different index entry.
            const rawIdentifier = [scheduleRow.Client, scheduleRow.Year, scheduleRow.Show].filter(Boolean).join(' ');
            if (rawIdentifier && _findOverride(overrides, normalizeText(rawIdentifier).toLowerCase())) {
                return null;
            }
        }
        
        const kind = referenceType === 'show' ? 'show' : 'client';
        const rawValue = normalizeText(rawName);

        if (!rawValue) {
            return null;
        }

        const refData = await deps.call(ProductionUtils.computeIdentifierReferenceData);
        if (_indexEntry(refData, kind, _resolveIndexName(refData, kind, rawValue, fuzzy))) return null;
        return { message: '⚠', type: 'index-reference', severity: SEVERITY.critical, clickable: true, referenceType: kind, rawValue };
    }

    /**
     * The canonical name a client/show value is given through the index, when it differs from the
     * value: one of the name's abbreviations, or the closest name (the fuzzy match identifiers use,
     * resolveIndexName). null when the value is an index name itself or nothing in the index matches.
     * @param {Object} deps
     * @param {string} rawName
     * @param {'client'|'show'} referenceType
     * @returns {Promise<{referenceType:string, rawValue:string, canonicalName:string,
     *          status:'abbreviation'|'fuzzy', matchedAbbreviation:string|null, abbreviations:string[]}|null>}
     */
    static async getReferenceNameResolution(deps, rawName, referenceType = 'client') {
        const kind = referenceType === 'show' ? 'show' : 'client';
        const rawValue = normalizeText(rawName);
        const rawKey = normalizeMatchKey(rawValue);
        if (!rawKey) return null;
        const refData = await deps.call(ProductionUtils.computeIdentifierReferenceData);
        const entry = _indexEntry(refData, kind, _resolveIndexName(refData, kind, rawValue, true));
        if (!entry || normalizeMatchKey(entry.name) === rawKey) return null;
        const abbreviations = entry.abbreviations || [];
        const matchedAbbreviation = abbreviations.find(abbr => normalizeMatchKey(abbr) === rawKey) || null;
        return {
            referenceType: kind,
            rawValue,
            canonicalName: entry.name,
            status: matchedAbbreviation ? 'abbreviation' : 'fuzzy',
            matchedAbbreviation,
            abbreviations
        };
    }

    /**
     * Build resolution options for an unresolved client/show value.
     * @param {Object} deps
     * @param {'client'|'show'} referenceType
     * @param {string} rawValue
     * @param {boolean} includeAllCandidates
     * @returns {Promise<{referenceType:string, rawValue:string, options:Array<Object>}>}
     */
    static async getReferenceResolutionOptions(deps, referenceType, rawValue, includeAllCandidates = false) {
        const kind = referenceType === 'show' ? 'show' : 'client';
        const normalizedRaw = normalizeText(rawValue);
        const refData = await deps.call(ProductionUtils.computeIdentifierReferenceData);
        const indexData = (kind === 'show' ? refData.shows : refData.clients).indexData;

        if (!normalizedRaw) {
            return { referenceType: kind, rawValue: '', options: [] };
        }

        const candidates = _rankReferenceCandidates(normalizedRaw, indexData);
        const topScore = candidates[0]?.score ?? 0;
        const topCandidates = includeAllCandidates
            ? candidates.sort((a, b) => a.name.localeCompare(b.name))
            : candidates.filter(c => c.score >= SUGGESTION_SCORE.strong || (c.score >= SUGGESTION_SCORE.floor && c.score >= topScore - SUGGESTION_SCORE.window));

        const options = [];

        if (!includeAllCandidates) {
            options.push({
                actionType: 'add-new',
                label: `Add ${normalizedRaw} to ${kind} index`,
                buttonClass: 'green',
                canonicalName: normalizedRaw,
                abbreviation: ''
            });
        }

        topCandidates.forEach((candidate) => {
            options.push({
                actionType: 'add-abbreviation',
                label: `Abbreviation for ${candidate.name}`,
                canonicalName: candidate.name,
                abbreviation: normalizedRaw,
                abbreviations: candidate.abbreviations,
                score: candidate.score
            });
        });

        if (!includeAllCandidates) {
            options.push({
                actionType: 'browse-all',
                label: `See all ${kind}s`,
                buttonClass: 'blue',
                canonicalName: '',
                abbreviation: normalizedRaw
            });
        }

        return {
            referenceType: kind,
            rawValue: normalizedRaw,
            options
        };
    }

    /**
     * Add a custom canonical client/show name and store the missing value as its abbreviation.
     * Mutation — uncached.
     * @param {Object} deps
     * @param {'client'|'show'} referenceType
     * @param {string} canonicalName
     * @param {string} abbreviation
     * @returns {Promise<{applied:boolean,addedRow:boolean,rowNumber:number|null,canonicalName:string,abbreviation:string,conflict:Object|null}>}
     */
    static async addCustomReferenceEntry(referenceType, canonicalName, abbreviation) {
        const kind = referenceType === 'show' ? 'show' : 'client';
        const tabName = kind === 'show' ? 'Shows' : 'Clients';
        const normalizedName = normalizeText(canonicalName);
        const normalizedAbbreviation = normalizeText(abbreviation);

        if (!normalizedName || !normalizedAbbreviation) {
            return {
                applied: false,
                addedRow: false,
                rowNumber: null,
                canonicalName: normalizedName,
                abbreviation: normalizedAbbreviation,
                conflict: {
                    field: !normalizedName ? 'name' : 'abbreviation',
                    value: !normalizedName ? canonicalName : abbreviation,
                    existingName: ''
                }
            };
        }

        const refData = await ProductionUtils.computeIdentifierReferenceData();
        const nameMatch = _indexEntry(refData, kind, normalizedName);
        if (nameMatch) {
            return { applied: false, addedRow: false, rowNumber: null, canonicalName: normalizedName, abbreviation: normalizedAbbreviation, conflict: { field: 'name', value: normalizedName, existingName: nameMatch.name } };
        }

        const abbrMatch = _indexEntry(refData, kind, normalizedAbbreviation);
        if (abbrMatch) {
            return { applied: false, addedRow: false, rowNumber: null, canonicalName: normalizedName, abbreviation: normalizedAbbreviation, conflict: { field: 'abbreviation', value: normalizedAbbreviation, existingName: abbrMatch.name } };
        }

        const { added, rowNumber, abbreviations } = await productionUtils_uncached.upsertReferenceEntry(tabName, normalizedName, normalizedAbbreviation);
        return {
            applied: true,
            addedRow: added,
            rowNumber,
            canonicalName: normalizedName,
            abbreviation: abbreviations,
            conflict: null
        };
    }

    /**
     * Add an abbreviation to an indexed client/show name (adding the name's row when missing). The
     * abbreviation must not already be a name or an abbreviation in that index. Mutation — uncached.
     * @param {'client'|'show'} referenceType
     * @param {string} canonicalName
     * @param {string} abbreviation
     * @returns {Promise<{applied:boolean, addedRow:boolean, rowNumber:number|null, abbreviations:string,
     *          conflict:{field:'abbreviation', value:string, existingName:string}|null}>}
     */
    static async addReferenceAbbreviation(referenceType, canonicalName, abbreviation) {
        const kind = referenceType === 'show' ? 'show' : 'client';
        const normalizedAbbreviation = normalizeText(abbreviation);
        const refData = await ProductionUtils.computeIdentifierReferenceData();
        const existing = _indexEntry(refData, kind, normalizedAbbreviation);
        if (!normalizeMatchKey(normalizedAbbreviation) || existing) {
            return { applied: false, addedRow: false, rowNumber: null, abbreviations: '', conflict: { field: 'abbreviation', value: normalizedAbbreviation, existingName: existing?.name || '' } };
        }
        const { added, rowNumber, abbreviations } = await productionUtils_uncached.upsertReferenceEntry(kind === 'show' ? 'Shows' : 'Clients', canonicalName, normalizedAbbreviation);
        return { applied: true, addedRow: added, rowNumber, abbreviations, conflict: null };
    }

    /**
     * Remove an abbreviation from an indexed client/show name: values it named stop resolving to the
     * name. Mutation — uncached.
     * @param {'client'|'show'} referenceType
     * @param {string} canonicalName
     * @param {string} abbreviation
     * @returns {Promise<{applied:boolean, abbreviations:string}>} applied false when the name doesn't have it
     */
    static async removeReferenceAbbreviation(referenceType, canonicalName, abbreviation) {
        const tabName = referenceType === 'show' ? 'Shows' : 'Clients';
        const rawData = await Database.getData('CACHE', tabName);
        const { rowNumber, abbrColIndex } = _locateReferenceRow(rawData, tabName, canonicalName);
        const key = normalizeMatchKey(abbreviation);
        const existingText = rowNumber ? String(rawData[rowNumber - 1]?.[abbrColIndex] || '').trim() : '';
        const tokens = _splitAbbreviations(existingText);
        const remaining = tokens.filter(token => normalizeMatchKey(token) !== key);
        if (!key || remaining.length === tokens.length) return { applied: false, abbreviations: existingText };
        const abbreviations = remaining.join(', ');
        await Database.setCellValue('CACHE', tabName, rowNumber, abbrColIndex + 1, abbreviations);
        return { applied: true, abbreviations };
    }

    /**
     * Ensure missing client/show index rows exist in CACHE reference tabs.
     * Only appends missing rows and never rewrites the whole table.
     * @param {Array<Object>} scheduleRows - Rows containing Client and Show fields
     * @returns {Promise<{clientsAdded:number, showsAdded:number}>}
     */
    static async ensureScheduleReferenceRows(scheduleRows) {
        const rows = Array.isArray(scheduleRows) ? scheduleRows : [];
        const uniqueClients = new Set();
        const uniqueShows = new Set();
        rows.forEach(row => {
            const client = normalizeText(row?.Client);
            const show = normalizeText(row?.Show);
            if (client) uniqueClients.add(client);
            if (show) uniqueShows.add(show);
        });

        const addMissing = async (tabName, names) => {
            if (names.size === 0) return 0;
            const rawData = await Database.getData('CACHE', tabName);
            const headers = Array.isArray(rawData) && Array.isArray(rawData[0])
                ? rawData[0].map(h => normalizeHeaderName(h)) : [];
            const nameColIndex = headers.findIndex(h => h === tabName);
            if (nameColIndex === -1) throw new Error(`[production-utils] Missing ${tabName} column in CACHE/${tabName}`);
            const existing = new Set(
                rawData.slice(1)
                    .map(r => normalizeText(Array.isArray(r) ? r[nameColIndex] : '')?.toLowerCase())
                    .filter(Boolean)
            );
            let added = 0;
            for (const name of names) {
                if (!existing.has(name.toLowerCase())) {
                    const rowValues = new Array(Math.max(headers.length, nameColIndex + 1)).fill('');
                    rowValues[nameColIndex] = name;
                    await Database.appendSheetRow('CACHE', tabName, rowValues);
                    added++;
                }
            }
            return added;
        };

        const [clientsAdded, showsAdded] = await Promise.all([
            addMissing('Clients', uniqueClients),
            addMissing('Shows', uniqueShows)
        ]);
        return { clientsAdded, showsAdded };
    }

    // Finds/creates a row; if abbreviation is given, merges it into the abbreviation cell.
    static async upsertReferenceEntry(referenceTab, name, abbreviation = null) {
        const tabName = referenceTab === 'Shows' ? 'Shows' : 'Clients';
        const normalizedName = normalizeText(name);
        if (!normalizedName) return { added: false, rowNumber: null, abbreviations: '' };

        const rawData = await Database.getData('CACHE', tabName);
        const located = _locateReferenceRow(rawData, tabName, normalizedName);
        const { headers, nameColIndex, abbrColIndex } = located;
        let { rowNumber } = located;
        let added = false;
        if (rowNumber === null) {
            const rowValues = new Array(Math.max(headers.length, nameColIndex + 1)).fill('');
            rowValues[nameColIndex] = normalizedName;
            rowNumber = await Database.appendSheetRow('CACHE', tabName, rowValues);
            added = true;
        }

        const nextAbbr = normalizeText(abbreviation || '');
        if (!nextAbbr) return { added, rowNumber, abbreviations: '' };
        if (abbrColIndex === -1 || !rowNumber) {
            throw new Error(`[production-utils] Missing Abbreviations column in CACHE/${tabName}`);
        }

        const existingAbbrText = added
            ? ''
            : String((Array.isArray(rawData[rowNumber - 1]) ? rawData[rowNumber - 1] : [])[abbrColIndex] || '').trim();
        const mergedAbbr = _mergeAbbreviations(existingAbbrText, nextAbbr);

        if (mergedAbbr !== existingAbbrText) {
            await Database.setCellValue('CACHE', tabName, rowNumber, abbrColIndex + 1, mergedAbbr);
        }

        return { added, rowNumber, abbreviations: mergedAbbr };
    }

    /**
     * Get all shows deduplicated with their earliest ship and latest return dates.
     * Used to populate the show overlap selector modal.
     * Deduplicates by show name (using abbreviation matching) + year, ignoring client differences.
     * @param {Object} deps
     * @param {Object|null} filter - Optional filter parameters with { dateFilters, textFilters }
     * @returns {Promise<Array<{show, year, shipDate, returnDate}>>}
     */
    static async getDeduplicatedShowDates(deps, filter = null) {
        // Split filter into parameters (dateFilters) and searchParams (textFilters)
        const filterParams = filter?.dateFilters ? { dateFilters: filter.dateFilters } : null;
        const searchParams = filter?.textFilters || null;
        
        // Get filtered production schedule data
        const data = await deps.call(ProductionUtils.getOverlappingShows, filterParams, searchParams);

        // Load reference data for show name normalization
        const referenceData = await deps.call(ProductionUtils.computeIdentifierReferenceData);

        // Group by normalized show name + year (ignoring client), taking earliest ship and latest return
        const showMap = new Map();

        for (const row of data) {
            // The show's name as identifiers resolve it
            const rawShowName = String(row.Show || '').trim();
            if (!rawShowName) continue; // Skip rows without show name
            const canonicalShowName = _resolveIndexName(referenceData, 'show', rawShowName, true);

            // Create key from canonical show name + year (NOT client)
            const year = row.Year || '';
            const key = `${canonicalShowName}|${year}`;
            
            const ship = _calculateShipDate(row);
            const ret = _calculateReturnDate(row, ship);

            if (!showMap.has(key)) {
                showMap.set(key, {
                    show: canonicalShowName,
                    year: year,
                    shipDate: ship ? toISODateString(ship) : null,
                    returnDate: ret ? toISODateString(ret) : null
                });
            } else {
                // Update existing entry with earlier ship or later return dates
                const existing = showMap.get(key);
                if (ship) {
                    const existingShip = existing.shipDate ? new Date(existing.shipDate + 'T12:00:00') : null;
                    if (!existingShip || ship < existingShip) existing.shipDate = toISODateString(ship);
                }
                if (ret) {
                    const existingRet = existing.returnDate ? new Date(existing.returnDate + 'T12:00:00') : null;
                    if (!existingRet || ret > existingRet) existing.returnDate = toISODateString(ret);
                }
            }
        }

        // Sort: soonest ship date first, then by year desc for undated shows
        return Array.from(showMap.values()).sort((a, b) => {
            if (a.shipDate && b.shipDate) return a.shipDate < b.shipDate ? -1 : 1;
            if (a.shipDate) return -1;
            if (b.shipDate) return 1;
            return (b.year || 0) > (a.year || 0) ? 1 : -1;
        });
    }

    /**
     * The schedule identifier a pack list tab would match if suffix words (right of the year) were
     * stripped one at a time, e.g. "NGAUS MEETING ROOM" → "NGAUS"; null when none would. Stripping
     * always stops before the year. diagnosePacklistAttachment offers it for the user to confirm.
     * @param {Object} deps
     * @param {string} packlistTitle
     * @returns {Promise<string|null>}
     */
    static async findSuffixVariantSuggestion(deps, packlistTitle) {
        if (!packlistTitle) return null;

        const words = packlistTitle.trim().split(/\s+/);
        const yearIndex = words.findIndex(w => /^\d{4}$/.test(w));
        const minWords = yearIndex >= 0 ? yearIndex + 2 : 1;
        if (words.length <= minWords) return null;

        const year = _parseIdentifierParts(packlistTitle)?.year ?? null;
        const { candidates } = await deps.call(ProductionUtils.getScheduleDateMap, year);
        if (candidates.length === 0) return null;

        for (let count = words.length - 1; count >= minWords; count--) {
            const candidate = words.slice(0, count).join(' ');
            const match = await deps.call(ProductionUtils.findBestProjectIdentifierMatch, candidate, candidates);
            if (match) return match;
        }

        return null;
    }

    /**
     * Get show details by project identifier (as getShowDates matches it): the full schedule row,
     * with the dates given full years. For the pages; the date logic reads getShowDates, which only
     * date and identity edits change.
     * @param {Object} deps
     * @param {string} identifier - Packlist identifier (may include suffix variant)
     * @returns {Promise<Object|null>} Schedule row or null
     */
    static async getShowDetails(deps, identifier) {
        const show = await deps.call(ProductionUtils.getShowDates, identifier);
        if (!show) return null;
        // The first full row with the matched row's Show, Client and Year is that row: both reads
        // keep every named row in sheet order, and dates don't change those three columns
        const mapping = await deps.call(ProductionUtils.GetMappingFromProductionSchedule);
        const rows = await deps.call(Database.getData, 'PROD_SCHED', SCHEDULE_TAB, mapping);
        const row = rows.find(r => r.Show === show.Show && r.Client === show.Client && r.Year === show.Year);
        return row ? _withFullYearDates(row) : null;
    }

    /**
     * Diagnose why a packlist tab is not attached to any schedule row.
     * Returns an attachment status object for use in the packlist overview UI.
     * - { attached: true } when a schedule row is found
     * - { attached: false, hasIdentifierParts: false } when the title has no CLIENT YEAR SHOW structure (custom packlist)
     * - { attached: false, hasIdentifierParts: true, clientIssue, showIssue } when the title parses but no schedule row
     *   matches; clientIssue/showIssue are clickable-alert payloads (same shape as checkReferenceNameState) or null
     * @param {Object} deps
     * @param {string} identifier - Packlist tab title
     * @returns {Promise<{attached:boolean, hasIdentifierParts:boolean, clientIssue:Object|null, showIssue:Object|null}>}
     */
    static async diagnosePacklistAttachment(deps, identifier) {
        if (!identifier) return { attached: false, hasIdentifierParts: false };

        const overrides = await deps.call(ProductionUtils.getNameOverrides);
        if (_findOverride(overrides, normalizeText(identifier).toLowerCase())) {
            return { attached: true, hasIdentifierParts: true };
        }

        const row = await deps.call(ProductionUtils.getShowDates, identifier);
        if (row) return { attached: true, hasIdentifierParts: true };

        const parts = _parseIdentifierParts(identifier);
        if (!parts) return { attached: false, hasIdentifierParts: false };

        // Check if suffix stripping would find a match — surface as suggestion for the user to confirm
        const suggestion = await deps.call(ProductionUtils.findSuffixVariantSuggestion, identifier);
        if (suggestion) {
            return {
                attached: false,
                hasIdentifierParts: true,
                suggestedMatch: suggestion
            };
        }

        // Title parts resolve strictly, as titles match
        const [clientIssue, showIssue] = await Promise.all([
            deps.call(ProductionUtils.checkReferenceNameState, parts.client, 'client', null, false),
            deps.call(ProductionUtils.checkReferenceNameState, parts.show, 'show', null, false)
        ]);

        return {
            attached: false,
            hasIdentifierParts: true,
            clientIssue: clientIssue || null,
            showIssue: showIssue || null
        };
    }

    /**
     * Direction 1: Schedule → Packlist.
     * Find all packlist tabs (primary + suffix variants) for a schedule row.
     * Eliminates the repeated computeIdentifier + findAllPackListTabsForShow boilerplate.
     * @param {Object} deps
     * @param {Object} scheduleRow - Schedule row with Show, Client, Year (and optional Identifier)
     * @param {Array<{title:string}>} tabs - Available packlist tabs
     * @returns {Promise<Array<{title:string}>>} Matching tabs; empty array if none found
     */
    static async findPacklistTabsForScheduleRow(deps, scheduleRow, tabs) {
        if (!scheduleRow || !Array.isArray(tabs)) return [];

        const computedForOverride = await deps.call(ProductionUtils.getCanonicalIdentifierForScheduleRow, scheduleRow);
        if (!computedForOverride) return [];

        const overrides = await deps.call(ProductionUtils.getNameOverrides);
        const scheduleNorm = normalizeText(computedForOverride).toLowerCase();

        // Ignore overrides take precedence over everything
        const anyOverride = _findOverride(overrides, scheduleNorm);
        if (anyOverride && _isIgnoreOverride(anyOverride)) return [];

        // All override-linked tabs for this schedule id (multiple overrides per schedule are supported)
        const overrideTabs = overrides
            .filter(o => !_isIgnoreOverride(o) && normalizeText(o.schedule || '').toLowerCase() === scheduleNorm)
            .map(o => tabs.find(t => normalizeText(t.title).toLowerCase() === normalizeText(o.packlist || '').toLowerCase()))
            .filter(Boolean);

        // Natural matching: fuzzy/abbreviation/suffix-variant search
        const naturalTabs = await deps.call(ProductionUtils.findAllPackListTabsForShow, computedForOverride, tabs);

        // Combine, deduplicate preserving order (override-linked first)
        const seen = new Set();
        return [...overrideTabs, ...naturalTabs].filter(t => {
            const k = normalizeText(t.title).toLowerCase();
            return seen.has(k) ? false : !!seen.add(k);
        });
    }


    static async getTransshipSourceForShow(deps, identifier) {
        if (!identifier) return null;
        const overrides = await deps.call(Database.getData, 'CACHE', 'ScheduleOverrides',
            { schedule: 'Schedule', override: 'Override' });
        const link = overrides.find(
            o => normalizeText(o.schedule || '').toLowerCase() === normalizeText(identifier).toLowerCase()
        );
        if (!link?.override) return null;
        // Validate ordering using show start dates (not ship dates, which are often missing/guessed)
        const [destRow, sourceRow] = await Promise.all([
            deps.call(ProductionUtils.getShowDates, identifier),
            deps.call(ProductionUtils.getShowDates, link.override)
        ]);
        const destOrder   = _getShowOrderDate(destRow);
        const sourceOrder = _getShowOrderDate(sourceRow);
        if (destOrder && sourceOrder && sourceOrder >= destOrder) return null;
        return link.override;
    }

    // extractColumnsAsObject passes {Show, Client, Year} as a single object
    static async getTransshipSourceForScheduleRow(deps, rowObj) {
        const show = rowObj?.Show;
        const client = rowObj?.Client;
        const year = rowObj?.Year;
        if (!show || !client || !year) return null;
        const identifier = await deps.call(ProductionUtils.getCanonicalIdentifierForScheduleRow, rowObj);
        if (!identifier) return null;
        return deps.call(ProductionUtils.getTransshipSourceForShow, identifier);
    }

    // Returns the first valid destination show that this show ships TO (inverse of getTransshipSourceForShow).
    static async getTransshipDestinationsForShow(deps, identifier) {
        if (!identifier) return null;
        const overrides = await deps.call(Database.getData, 'CACHE', 'ScheduleOverrides',
            { schedule: 'Schedule', override: 'Override' });
        const links = overrides.filter(
            o => normalizeText(o.override || '').toLowerCase() === normalizeText(identifier).toLowerCase()
        );
        if (!links.length) return null;
        const sourceRow = await deps.call(ProductionUtils.getShowDates, identifier);
        const sourceOrder = _getShowOrderDate(sourceRow);
        for (const link of links) {
            const destRow = await deps.call(ProductionUtils.getShowDates, link.schedule);
            const destOrder = _getShowOrderDate(destRow);
            if (sourceOrder && destOrder && sourceOrder < destOrder) return link.schedule;
        }
        return null;
    }

    // extractColumnsAsObject passes {Show, Client, Year} as a single object
    static async getTransshipDestinationsForScheduleRow(deps, rowObj) {
        const show = rowObj?.Show;
        const client = rowObj?.Client;
        const year = rowObj?.Year;
        if (!show || !client || !year) return null;
        const identifier = await deps.call(ProductionUtils.getCanonicalIdentifierForScheduleRow, rowObj);
        if (!identifier) return null;
        return deps.call(ProductionUtils.getTransshipDestinationsForShow, identifier);
    }

    // Returns the S. End of the transship source show for this row, or null if not a transship destination.
    static async getTransshipSourceEndDateForRow(deps, rowObj) {
        const show = rowObj?.Show;
        const client = rowObj?.Client;
        const year = rowObj?.Year;
        if (!show || !client || !year) return null;
        const identifier = await deps.call(ProductionUtils.getCanonicalIdentifierForScheduleRow, rowObj);
        if (!identifier) return null;
        const sourceIdentifier = await deps.call(ProductionUtils.getTransshipSourceForShow, identifier);
        if (!sourceIdentifier) return null;
        const sourceRow = await deps.call(ProductionUtils.getShowDates, sourceIdentifier);
        return sourceRow?.['S. End'] ?? null;
    }

    /**
     * Get the ship date for a project as an ISO date string (YYYY-MM-DD).
     * Returns null if the project cannot be found or has no resolvable ship date.
     * @param {Object} deps
     * @param {string} projectIdentifier
     * @returns {Promise<string|null>}
     */
    static async getProjectShipDate(deps, projectIdentifier) {
        if (!projectIdentifier) return null;
        const overrides = await deps.call(Database.getData, 'CACHE', 'ScheduleOverrides',
            { schedule: 'Schedule', override: 'Override' });
        return _resolveShipDate(deps, projectIdentifier, overrides, new Set());
    }

    static async getProjectReturnDateFromRow(deps, row) {
        if (!row) return null;
        const ship = _calculateShipDate(row);
        return toISODateString(_calculateReturnDate(row, ship));
    }

    static async getProjectReturnDate(deps, projectIdentifier) {
        if (!projectIdentifier) return null;
        const overrides = await deps.call(Database.getData, 'CACHE', 'ScheduleOverrides',
            { schedule: 'Schedule', override: 'Override' });
        return _resolveReturnDate(deps, projectIdentifier, overrides, new Set());
    }

    /**
     * Normalize ship date to include year, guessing if missing
     * API function used by reactive store analysis to ensure all ship dates have years
     * @param {Object} deps - Dependency decorator for tracking calls
     * @param {Object} row - Schedule row with date fields (Ship, S. Start, S. End, Year)
     * @returns {Promise<string|null>} Ship date in MM/DD/YYYY format or null
     */
    static async guessShipDate(deps, row) {
        try { return toUSDateString(_calculateShipDate(row)); } catch (e) { return null; }
    }

    static async normalizeStartDate(deps, row) {
        try { return toUSDateString(parseDate(row['S. Start'], true, row.Year)); } catch (e) { return null; }
    }

    static async normalizeEndDate(deps, row) {
        try { return toUSDateString(scheduleRowDate(row, 'S. End')); } catch (e) { return null; }
    }


    /**
     * Resolve the best matching project identifier candidate.
     * Matching order: exact -> case-insensitive -> normalized -> fuzzy/abbreviation fallback.
     * @param {string} identifier
     * @param {string[]} candidates
     * @returns {string|null}
     */
    static async findBestProjectIdentifierMatch(deps, identifier, candidates = []) {
        const rawIdentifier = normalizeText(identifier);
        if (!rawIdentifier || !Array.isArray(candidates) || candidates.length === 0) {
            return null;
        }

        const cleanCandidates = candidates
            .map(candidate => normalizeText(candidate))
            .filter(Boolean);

        if (cleanCandidates.length === 0) {
            return null;
        }

        // Quick sync checks — short-circuit before any async work
        const exact = cleanCandidates.find(candidate => candidate === rawIdentifier);
        if (exact) return exact;

        const lowerIdentifier = rawIdentifier.toLowerCase();
        const caseInsensitive = cleanCandidates.find(candidate => candidate.toLowerCase() === lowerIdentifier);
        if (caseInsensitive) return caseInsensitive;

        const normalizedIdentifier = normalizeMatchKey(rawIdentifier);
        const normalizedMatch = cleanCandidates.find(candidate => normalizeMatchKey(candidate) === normalizedIdentifier);
        if (normalizedMatch) return normalizedMatch;

        const queryParts = _parseIdentifierParts(rawIdentifier);

        // Component-level resolution: parse year out of identifiers, resolve client/show via index
        // Both query AND candidate parts are resolved to canonical form before comparing, so
        // abbreviated tab names like "AUSTAL 2026 SNA" match canonical "AUSTAL USA 2026 SURFACE NAVY".
        if (deps && queryParts) {
            const refData = await deps.call(ProductionUtils.computeIdentifierReferenceData);
            const resolvedQueryClient = _resolveIndexName(refData, 'client', queryParts.client, false);
            const resolvedQueryShow = _resolveIndexName(refData, 'show', queryParts.show, false);
            const resolvedQueryNormalized = normalizeMatchKey(`${resolvedQueryClient} ${queryParts.year} ${resolvedQueryShow}`);

            const sameYearCandidates = cleanCandidates.filter(candidate => {
                const parts = _parseIdentifierParts(candidate);
                return parts && parts.year === queryParts.year;
            });

            const strictMatches = sameYearCandidates.filter(candidate => {
                const candidateParts = _parseIdentifierParts(candidate);
                if (!candidateParts) return false;
                const resolvedClient = _resolveIndexName(refData, 'client', candidateParts.client, false);
                const resolvedShow = _resolveIndexName(refData, 'show', candidateParts.show, false);
                const resolvedCandidate = `${resolvedClient} ${candidateParts.year} ${resolvedShow}`.trim();
                return normalizeMatchKey(resolvedCandidate) === resolvedQueryNormalized;
            });

            if (strictMatches.length === 1) return strictMatches[0];
            // Parsed identifiers are strict-only: if not a unique strict match, fail closed.
            return null;
        }

        // Fuzzy fallback with year filtering
        // IMPORTANT: Always prefer matches within the same year to avoid cross-year mismatches
        try {
            const buildAbbrevSet = (id) => {
                const clean = normalizeText(id);
                if (!clean) return [];
                const v = new Set([clean, normalizeMatchKey(clean)]);
                _guessAbbreviations(clean).forEach(g => { if (g) { v.add(g); v.add(normalizeMatchKey(g)); } });
                return Array.from(v).filter(Boolean);
            };
            const fuzzyThreshold = rawIdentifier.length > 14 ? 3 : 2;
            if (queryParts) {
                const sameYearCandidates = cleanCandidates.filter(c => {
                    const p = _parseIdentifierParts(c);
                    return p && p.year === queryParts.year;
                });
                if (sameYearCandidates.length > 0) {
                    const match = GetTopFuzzyMatch(rawIdentifier, sameYearCandidates, sameYearCandidates.map(c => buildAbbrevSet(c).join(', ')), fuzzyThreshold);
                    if (match) return match;
                }
            }

            const match = GetTopFuzzyMatch(rawIdentifier, cleanCandidates, cleanCandidates.map(c => buildAbbrevSet(c).join(', ')), fuzzyThreshold);
            if (match) {
                const matchParts = _parseIdentifierParts(match);
                if (queryParts && matchParts && queryParts.year !== matchParts.year) {
                    console.warn(`[production-utils] Cross-year fuzzy match: "${rawIdentifier}" (${queryParts.year}) -> "${match}" (${matchParts.year})`);
                }
            }
            return match;
        } catch (error) {
            return null;
        }
    }

    
    /**
     * Aggregate all client/show name mismatches from the production schedule and all
     * packlist tabs. Deduplicates by rawValue + referenceType so that the same missing
     * name found in multiple sources is represented once with a merged sources list.
     * @param {Object} deps
     * @returns {Promise<Array<{rawValue:string, referenceType:'client'|'show', sources:Array<{sourceType:'schedule'|'packlist', identifier:string}>}>>}
     */
    static async getMissingIndexReferences(deps) {
        const mapping = await deps.call(ProductionUtils.GetMappingFromProductionSchedule);
        const scheduleRows = await deps.call(Database.getData, 'PROD_SCHED', 'Production Schedule', mapping);

        const allTabs = await deps.call(Database.getTabs, 'PACK_LISTS');
        const packlistTabs = allTabs.filter(tab => tab.title && !tab.title.startsWith('_'));

        const issueMap = new Map(); // key: `${rawValue}::${referenceType}`

        const addToMap = (issue, source) => {
            const key = `${issue.rawValue}::${issue.referenceType}`;
            if (!issueMap.has(key)) {
                issueMap.set(key, {
                    rawValue: issue.rawValue,
                    referenceType: issue.referenceType,
                    sources: []
                });
            }
            const entry = issueMap.get(key);
            const isDuplicate = entry.sources.some(
                s => s.sourceType === source.sourceType && s.identifier === source.identifier
            );
            if (!isDuplicate) {
                entry.sources.push(source);
            }
        };

        const scheduleResults = await Promise.all(
            scheduleRows.map(row => Promise.all([
                deps.call(ProductionUtils.checkReferenceNameState, row.Client || '', 'client', row),
                deps.call(ProductionUtils.checkReferenceNameState, row.Show || '', 'show', row)
            ]).then(([clientIssue, showIssue]) => ({ row, clientIssue, showIssue })))
        );

        for (const { row, clientIssue, showIssue } of scheduleResults) {
            const identifier = [row.Client, row.Year, row.Show].filter(Boolean).join(' ');
            if (clientIssue) addToMap(clientIssue, { sourceType: 'schedule', identifier });
            if (showIssue) addToMap(showIssue, { sourceType: 'schedule', identifier });
        }

        const packlistResults = await Promise.all(
            packlistTabs.map(tab =>
                deps.call(ProductionUtils.diagnosePacklistAttachment, tab.title)
                    .then(attachment => ({ tab, attachment }))
            )
        );

        for (const { tab, attachment } of packlistResults) {
            if (!attachment || attachment.attached || !attachment.hasIdentifierParts) continue;
            if (attachment.clientIssue) addToMap(attachment.clientIssue, { sourceType: 'packlist', identifier: tab.title });
            if (attachment.showIssue) addToMap(attachment.showIssue, { sourceType: 'packlist', identifier: tab.title });
        }

        return Array.from(issueMap.values()).sort((a, b) => {
            if (a.referenceType !== b.referenceType) return a.referenceType === 'client' ? -1 : 1;
            return a.rawValue.localeCompare(b.rawValue);
        }).map(entry => ({ ...entry, resolution: '' }));
    }

    /**
     * Find the matching packlist tab for an identifier string.
     * Tries in order: exact → case-insensitive → normalized (strip non-alphanumeric, uppercase).
     * This is the single source of truth for packlist tab resolution.
     * @param {string} identifier
     * @param {Array<{title:string}>} tabs
     * @returns {{title:string}|null}
     */
    static async findPackListTab(deps, identifier, tabs) {
        const results = await deps.call(ProductionUtils.findAllPackListTabsForShow, identifier, tabs);
        return results[0] ?? null;
    }

    /**
     * Read all name override mappings from CACHE/NameOverrides.
     * Returns empty array if the tab does not exist yet.
     * @param {Object} deps
     * @returns {Promise<Array<{schedule:string, packlist:string}>>}
     */
    static async getNameOverrides(deps) {
        try {
            const data = await deps.call(Database.getData, 'CACHE', 'NameOverrides', { schedule: 'Schedule', packlist: 'Packlist' });
            if (!Array.isArray(data)) return [];
            return data.map(r => ({
                schedule: String(r.schedule || '').trim(),
                packlist: String(r.packlist || '').trim()
            }));
        } catch (e) {
            return [];
        }
    }

    /**
     * Append a new row to CACHE/NameOverrides linking a schedule identifier to a packlist tab.
     * Pass an empty string for either side to create a "permanently ignore" entry.
     * Mutation — uncached.
     * @param {string} scheduleId - Computed schedule identifier (or '' to ignore)
     * @param {string} packlistId - Packlist tab name (or '' to ignore)
     * @returns {Promise<void>}
     */
    static async addNameOverride(scheduleId, packlistId) {
        await Database.appendSheetRow('CACHE', 'NameOverrides', [
            String(scheduleId || '').trim(),
            String(packlistId || '').trim()
        ]);
    }

    // Mutation — uncached. Creates or updates a transship link in CACHE/ScheduleOverrides.
    static async setTransshipLink(destinationIdentifier, sourceIdentifier) {
        // Enforce earlier→later ordering using show start dates, not ship dates.
        // Ship dates are often missing and the fallback (S.Start - 14d) can produce a
        // guessed date that is earlier than an explicit ship date on a prior show.
        try {
            const [destRow, srcRow] = await Promise.all([
                ProductionUtils.getShowDates(destinationIdentifier),
                ProductionUtils.getShowDates(sourceIdentifier)
            ]);
            if (destRow && srcRow) {
                const destOrder = _getShowOrderDate(destRow);
                const srcOrder  = _getShowOrderDate(srcRow);
                if (destOrder && srcOrder && destOrder <= srcOrder) {
                    [destinationIdentifier, sourceIdentifier] = [sourceIdentifier, destinationIdentifier];
                }
            }
        } catch (_) { /* if dates can't be resolved, save as-is; read-time validation guards usage */ }
        const normDest = normalizeText(destinationIdentifier || '').toLowerCase();
        const existing = await Database.getData('CACHE', 'ScheduleOverrides',
            { schedule: 'Schedule', override: 'Override' });
        const rows = Array.isArray(existing) ? [...existing] : [];
        const entry = {
            schedule: String(destinationIdentifier || '').trim(),
            override: String(sourceIdentifier || '').trim()
        };
        const idx = rows.findIndex(o => normalizeText(o.schedule || '').toLowerCase() === normDest);
        if (idx >= 0) {
            rows[idx] = entry;
        } else {
            rows.push(entry);
        }
        await Database.setData('CACHE', 'ScheduleOverrides', rows,
            { schedule: 'Schedule', override: 'Override' },
            { skipMetadata: true });
    }

    // Mutation — uncached. Removes a transship link for the given destination show.
    static async removeTransshipLink(destinationIdentifier) {
        const normDest = normalizeText(destinationIdentifier || '').toLowerCase();
        const existing = await Database.getData('CACHE', 'ScheduleOverrides',
            { schedule: 'Schedule', override: 'Override' });
        if (!Array.isArray(existing)) return;
        const filtered = existing.filter(
            o => normalizeText(o.schedule || '').toLowerCase() !== normDest
        );
        if (filtered.length < existing.length) {
            await Database.setData('CACHE', 'ScheduleOverrides', filtered,
                { schedule: 'Schedule', override: 'Override' },
                { skipMetadata: true });
        }
    }

    /**
     * Get all computed schedule identifiers, sorted alphabetically.
     * @param {Object} deps
     * @returns {Promise<string[]>}
     */
    static async getAllScheduleIdentifiers(deps) {
        const mapping = await deps.call(ProductionUtils.GetMappingFromProductionSchedule);
        const scheduleRows = await deps.call(Database.getData, 'PROD_SCHED', 'Production Schedule', mapping);
        const identifiers = new Map();
        for (const row of scheduleRows) {
            if (!row.Show || !row.Client || !row.Year) continue;
            const identifier = await deps.call(ProductionUtils.getCanonicalIdentifierForScheduleRow, row);
            if (identifier) identifiers.set(identifier, true);
        }
        return Array.from(identifiers.keys()).sort();
    }

    /**
     * Get all non-template packlist tab names that are NOT currently attached to any schedule row.
     * Filters out packlists that have overrides or successfully match to schedule rows.
     * Used for override modals to prevent overriding existing valid matches.
     * @param {Object} deps
     * @returns {Promise<string[]>}
     */
    static async getUnattachedPacklistTabNames(deps) {
        const allTabs = await deps.call(Database.getTabs, 'PACK_LISTS');
        const nonTemplateTabs = allTabs.filter(tab => tab.title && !tab.title.startsWith('_'));
        
        // Check attachment status for each packlist
        const attachmentResults = await Promise.all(
            nonTemplateTabs.map(tab =>
                deps.call(ProductionUtils.diagnosePacklistAttachment, tab.title)
                    .then(attachment => ({ title: tab.title, attached: attachment.attached }))
            )
        );
        
        // Return only unattached packlists, sorted
        return attachmentResults
            .filter(result => !result.attached)
            .map(result => result.title)
            .sort();
    }

    /** Finds all packlist tabs matching identifier, including suffix variants (e.g. "SNA MEETING ROOM"). */
    static async findAllPackListTabsForShow(deps, identifier, tabs) {
        if (!identifier || !Array.isArray(tabs)) return [];

        const titleToTab = new Map();
        const titles = [];

        tabs.forEach((tab) => {
            const title = normalizeText(tab?.title);
            if (!title || titleToTab.has(title)) return;
            titleToTab.set(title, tab);
            titles.push(title);
        });

        // Find primary match using full fuzzy/abbreviation/misspelling logic
        const primaryTitle = await deps.call(ProductionUtils.findBestProjectIdentifierMatch, identifier, titles);
        if (!primaryTitle) return [];

        const results = [];
        const primaryTab = titleToTab.get(primaryTitle);
        if (primaryTab) results.push(primaryTab);

        // Find suffix variants: tabs whose title starts with the canonical primary title + space
        // The space separator prevents false matches (e.g., "SNA" vs "SNAP")
        const canonicalPrefix = primaryTitle.trim().toUpperCase();
        for (const title of titles) {
            if (title === primaryTitle) continue;
            if (title.trim().toUpperCase().startsWith(canonicalPrefix + ' ')) {
                const tab = titleToTab.get(title);
                if (tab) results.push(tab);
            }
        }

        return results;
    }

}

export const ProductionUtils = wrapMethods(
    productionUtils_uncached,
    'production_utils',
    [
        'ensureScheduleReferenceRows',
        'upsertReferenceEntry',
        'addCustomReferenceEntry',
        'addReferenceAbbreviation',
        'removeReferenceAbbreviation',
        'addNameOverride',
        'setTransshipLink',
        'removeTransshipLink'
    ],
    ['computeIdentifier'],
    {},
    [],
    // Early cutoff: the narrow values quantity analysis reads the schedule through. A task-column
    // edit stops at getScheduleDateRows; a date edit stops at the shows and windows it didn't change.
    [
        'getScheduleDateRows',
        'getShowSquareFeet',
        'getShowWorkDone',
        'getShowDates',
        'getOverlappingShowIds',
        'getProjectShipDate',
        'getProjectReturnDate',
        'getTransshipSourceForShow',
        'getTransshipDestinationsForShow'
    ]
);





// Helper functions not exposed via API

/**
 * A schedule row's date for a date filter's column. Handles the calculated columns (Ship, Return,
 * Date) and any raw date column via parseDate. filterType ('after'|'before') picks the fallback
 * when a raw column is empty or unparseable, maximising recall over precision:
 *   'before' → ship date  (earliest the show could be relevant)
 *   'after'  → return date (latest  the show could be relevant)
 */
function _rowDate(row, column, filterType) {
    if (column === 'Ship') {
        return _calculateShipDate(row);
    } else if (column === 'Return') {
        const ship = _calculateShipDate(row);
        return _calculateReturnDate(row, ship);
    } else if (column === 'Date') {
        // Try to get date from S. Start field
        let showDate = parseDate(row['S. Start'], true, row.Year);

        // If date not available, try other date fields to infer it
        if (!showDate) {
            const ship = _calculateShipDate(row);
            if (ship) {
                // Typical show is ~7-14 days after ship
                showDate = new Date(ship.getTime() + 10 * 86400000);
            }
        }
        return showDate;
    }

    // Generic date column, in the show's year
    const parsed = scheduleRowDate(row, column);
    if (parsed) return parsed;

    // Column is empty or unparseable — fall back to a show boundary estimate
    // so rows without this field are not silently excluded.
    if (filterType === 'before') {
        // For "before" searches use ship date: the earliest the show is relevant
        return _calculateShipDate(row);
    }
    // For "after" searches (including unknown type) use return date:
    // the latest the show is relevant
    const ship = _calculateShipDate(row);
    return _calculateReturnDate(row, ship);
}

/**
 * Apply date filters ([{ column, value, type }], all must pass) to schedule rows, as
 * getOverlappingShows and getOverlappingShowIds do. A filter value is a day offset from today, an
 * ISO date, or a show identifier: findRow gives that show's row, and its chain dates apply where
 * they matter (a transship destination uses the whole chain's window).
 * @param {Object} deps
 * @param {Array<Object>} data - Schedule rows, full or date columns only
 * @param {Array<Object>} dateFilters
 * @param {function(string): Promise<Object|null>} findRow - The row a show identifier names
 * @returns {Promise<Array<Object>>} The rows that pass every filter
 */
async function _filterRowsByDates(deps, data, dateFilters, findRow) {
    if (!dateFilters.length) return data;
    const resolveFilterValue = async (filter) => {
        const value = filter.value;

        // If it's a number, treat as a day offset from today (local noon, like the row dates)
        if (typeof value === 'number') {
            return parseDate(offsetToISO(value, await deps.call(ApplicationUtils.getToday)));
        }

        // If it looks like a date string (YYYY-MM-DD), parse it
        if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
            return new Date(value + 'T12:00:00');  // noon — matches _calculateShipDate/_calculateReturnDate
        }

        // Otherwise, treat as identifier - find the show and get its date
        if (typeof value === 'string') {
            const row = await findRow(value);
            if (!row) {
                console.warn('[production-utils] No show found for identifier:', value);
                return null;
            }
            // Use chain-aware dates so transship destinations use the full chain window
            const shipIso = await deps.call(ProductionUtils.getProjectShipDate, value);
            const retIso  = await deps.call(ProductionUtils.getProjectReturnDate, value);
            if (filter.column === 'Return' && filter.type === 'after') {
                return shipIso ? parseDate(shipIso) : _calculateShipDate(row);
            } else if (filter.column === 'Ship' && filter.type === 'before') {
                const rawShip = _calculateShipDate(row);
                return retIso ? parseDate(retIso) : _calculateReturnDate(row, rawShip);
            }
            return _rowDate(row, filter.column, filter.type);
        }

        return null;
    };

    const filterDates = await Promise.all(dateFilters.map(resolveFilterValue));
    if (!filterDates.some(d => d !== null)) return [];

    // Derive year bounds from filter directions so open-ended filters work correctly.
    // 'after' filters only constrain the lower bound; 'before' filters only constrain the
    // upper bound. A single 'after 2026' filter must include 2027, 2028, etc., and a
    // single 'before 2025' filter must include 2024, 2023, etc.
    let minYear = -Infinity;
    let maxYear = Infinity;
    dateFilters.forEach((filter, i) => {
        const fd = filterDates[i];
        if (!fd) return;
        const y = fd.getFullYear();
        if (filter.type === 'after' && y > minYear) minYear = y;
        else if (filter.type === 'before' && y < maxYear) maxYear = y;
    });

    return data.filter(row => {
        // Year optimization: quickly exclude rows outside the plausible year range
        const rowYear = parseInt(row.Year);
        if (!row.Year || (minYear !== -Infinity && rowYear < minYear) || (maxYear !== Infinity && rowYear > maxYear)) {
            return false;
        }

        // Apply all date filters (AND logic - must pass all)
        return dateFilters.every((filter, i) => {
            const rowDate = _rowDate(row, filter.column, filter.type);
            const filterDate = filterDates[i];
            // A date that can't be found, on either side, filters the row out
            if (!rowDate || !filterDate) return false;
            if (filter.type === 'after') return rowDate >= filterDate;
            if (filter.type === 'before') return rowDate <= filterDate;
            return true;
        });
    });
}

// Returns the date used for ordering shows relative to each other.
// S.Start is used instead of ship date because ship dates are often missing and
// the fallback (S.Start - 14d) can land before an earlier show's explicit ship date.
function _getShowOrderDate(row) {
    if (!row) return null;
    const start = parseDate(row['S. Start'], true, row.Year);
    if (start) return start;
    return _calculateShipDate(row); // last resort if show has no start date
}

// Resolves the effective ship date for a show, following transship chains.
// Called by getProjectShipDate; runs under that function's deps/cache entry so
// all deps.call dependencies are attributed to the single per-identifier cache key.
async function _resolveShipDate(deps, identifier, overrides, visited) {
    if (!identifier || visited.has(identifier)) return null;
    visited.add(identifier);
    const row = await deps.call(ProductionUtils.getShowDates, identifier);
    if (!row) return null;
    const link = overrides.find(
        o => normalizeText(o.schedule || '').toLowerCase() === normalizeText(identifier).toLowerCase()
    );
    if (link?.override) {
        const sourceRow   = await deps.call(ProductionUtils.getShowDates, link.override);
        const destOrder   = _getShowOrderDate(row);
        const sourceOrder = sourceRow ? _getShowOrderDate(sourceRow) : null;
        if (sourceOrder && destOrder && sourceOrder < destOrder) {
            return _resolveShipDate(deps, link.override, overrides, visited);
        }
    }
    return toISODateString(_calculateShipDate(row));
}

// Resolves the effective return date for a show, extending through transship destinations.
// Called by getProjectReturnDate; same single-entry dep-tracking rationale as _resolveShipDate.
async function _resolveReturnDate(deps, identifier, overrides, visited) {
    if (!identifier || visited.has(identifier)) return null;
    visited.add(identifier);
    const row = await deps.call(ProductionUtils.getShowDates, identifier);
    if (!row) return null;
    const destinations = overrides.filter(
        o => normalizeText(o.override || '').toLowerCase() === normalizeText(identifier).toLowerCase()
    );
    if (destinations.length > 0) {
        const thisOrder = _getShowOrderDate(row);
        const destReturns = await Promise.all(
            destinations.map(async d => {
                const destRow   = await deps.call(ProductionUtils.getShowDates, d.schedule);
                const destOrder = _getShowOrderDate(destRow);
                if (!thisOrder || !destOrder || destOrder <= thisOrder) return null;
                return _resolveReturnDate(deps, d.schedule, overrides, visited);
            })
        );
        const validReturns = destReturns.filter(Boolean);
        if (validReturns.length > 0) return validReturns.sort().reverse()[0];
    }
    const ship = _calculateShipDate(row);
    return toISODateString(_calculateReturnDate(row, ship));
}


/**
 * Calculate return date from row data with fallbacks
 * Shared helper used by overlap calculations
 * @param {Object} row - Schedule row with date fields
 * @param {Date|null} shipDate - Already calculated ship date (optional)
 * @returns {Date|null} Return date or null
 * @private
 */
function _calculateReturnDate(row, shipDate = null) {
    // The received date, else S. Dismantle + 7, S. End + 14 or S. Start + 21 days, each in the
    // show's year (scheduleRowDate); last, the ship date + 30 days
    const ret = scheduleRowDate(row, 'Recieved');
    if (ret) return ret;
    const fallbacks = [['S. Dismantle', 7], ['S. End', 14], ['S. Start', 21]];
    for (const [column, days] of fallbacks) {
        const date = scheduleRowDate(row, column);
        if (date) return new Date(date.getTime() + days * 86400000);
    }
    return shipDate ? new Date(shipDate.getTime() + 30 * 86400000) : null;
}

function _splitAbbreviations(value) {
    return String(value || '')
        .split(',')
        .map(part => part.trim())
        .filter(Boolean);
}

function _parseIdentifierParts(identifier) {
    const match = String(identifier || '').trim().match(/^(.+?)\s+(\d{4})\s+(.+)$/);
    if (!match) return null;
    return { client: match[1].trim(), year: match[2], show: match[3].trim() };
}

function _mergeAbbreviations(existingText, nextToken) {
    const tokens = _splitAbbreviations(existingText);
    const normalizedTokens = new Set(tokens.map(token => normalizeMatchKey(token)));
    if (!normalizedTokens.has(normalizeMatchKey(nextToken))) {
        tokens.push(nextToken);
    }
    return tokens.join(', ');
}

// Index names ranked by closeness to a value missing from the index (getReferenceResolutionOptions):
// for the name or its closest abbreviation, the edit distance plus bonuses for a shared start and
// shared words; plus a bonus for an abbreviation the value's initials suggest (_guessAbbreviations).
// Suggestions only, for a person to choose from: the index match (_resolveIndexName) is stricter.
function _rankReferenceCandidates(rawValue, indexData) {
    const rawKey = normalizeMatchKey(rawValue);
    const guessed = new Set(_guessAbbreviations(rawValue).map(normalizeMatchKey));
    const words = (text) => new Set(normalizeText(text).toUpperCase().split(/\s+/).filter(Boolean));
    const rawWords = words(rawValue);
    const tokenScore = (token) => {
        const key = normalizeMatchKey(token);
        const tokenWords = words(token);
        const shared = [...rawWords].filter(word => tokenWords.has(word)).length;
        return 1 - _editDistance(rawKey, key) / Math.max(rawKey.length, key.length, 1)
            + (key.startsWith(rawKey) || rawKey.startsWith(key) ? 0.2 : 0)
            + (rawWords.size && tokenWords.size ? shared / Math.max(rawWords.size, tokenWords.size) * 0.25 : 0);
    };
    return (indexData || []).map(entry => ({
        name: entry.name,
        abbreviations: entry.abbreviations,
        score: Math.max(...[entry.name, ...entry.abbreviations].map(tokenScore))
            + (entry.abbreviations.some(abbr => guessed.has(normalizeMatchKey(abbr))) ? 0.35 : 0)
    })).sort((a, b) => b.score - a.score);
}

// Levenshtein edit distance: every insertion, deletion or substitution counts 1
function _editDistance(s, t) {
    let previous = Array.from({ length: t.length + 1 }, (_, j) => j);
    for (let i = 1; i <= s.length; i++) {
        const current = [i];
        for (let j = 1; j <= t.length; j++) {
            current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
        }
        previous = current;
    }
    return previous[t.length];
}

function _guessAbbreviations(rawValue) {
    const cleaned = normalizeText(rawValue);
    if (!cleaned) return [];

    const words = cleaned
        .split(/\s+/)
        .map(w => w.replace(/[^A-Za-z0-9]/g, ''))
        .filter(Boolean);

    const stopWords = new Set(['THE', 'AND', 'OF', 'FOR', 'TO', 'IN', 'AT', 'ON', 'BY']);
    const significant = words.filter(w => !stopWords.has(w.toUpperCase()));
    const basis = significant.length > 0 ? significant : words;

    const candidates = new Set();
    candidates.add(cleaned);

    if (basis.length > 0) {
        candidates.add(basis.map(w => w[0]).join('').toUpperCase());
        candidates.add(basis.map(w => w.slice(0, 2)).join('').toUpperCase());
        candidates.add(basis.map(w => w.slice(0, 3)).join('').toUpperCase());
    }

    const alnum = cleaned.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (alnum) {
        candidates.add(alnum);
        candidates.add(alnum.replace(/[AEIOU]/g, ''));
        candidates.add(alnum.slice(0, 6));
    }

    return Array.from(candidates).filter(Boolean);
}

// Finds the first override where either field case-insensitively equals identifierLower.
function _findOverride(overrides, identifierLower) {
    return overrides.find(o => {
        const s = normalizeText(o.schedule || '').toLowerCase();
        const p = normalizeText(o.packlist || '').toLowerCase();
        return (s && s === identifierLower) || (p && p === identifierLower);
    });
}

// Returns true if the override marks either side as permanently ignored.
function _isIgnoreOverride(override) {
    return override.schedule === IGNORE_KEYWORD || override.packlist === IGNORE_KEYWORD;
}

// The resolution modal's suggestions (_rankReferenceCandidates scores): every candidate scoring
// strong, and those within window of the best above floor. Looser than the index match: the user
// decides.
const SUGGESTION_SCORE = { strong: 0.9, floor: 0.45, window: 0.2 };

// Fuzzy thresholds per index: show names vary more than client names
const INDEX_FUZZY_THRESHOLD = { client: 2, show: 2.5 };
// Shorter names match only one look-alike character (O/0 costs 0.5, under this threshold): one
// letter apart, or a keyboard neighbour (0.7), is another name (AANS, AANA)
const INDEX_FUZZY_MIN_LENGTH = 6;
const INDEX_SHORT_FUZZY_THRESHOLD = 0.6;

// A client or show name through its index (resolveIndexName), the one index match: its canonical
// name when the name or one of its abbreviations matches; else, when fuzzy, the one closest name or
// abbreviation within the threshold (GetTopFuzzyMatch; a tie matches nothing). Names under 6
// characters match a look-alike character only; longer ones only names with the same short words.
// Else the name itself.
function _resolveIndexName(referenceData, kind, name, fuzzy) {
    const raw = normalizeText(name);
    const entry = _indexEntry(referenceData, kind, raw);
    if (entry) return entry.name;
    const rawKey = normalizeMatchKey(raw);
    if (!fuzzy || !rawKey) return raw;
    const isShort = rawKey.length < INDEX_FUZZY_MIN_LENGTH;
    const words = _shortWords(raw);
    // Each candidate token (a name or an abbreviation) with the name it stands for
    const nameOf = new Map();
    for (const e of (kind === 'show' ? referenceData.shows : referenceData.clients).indexData) {
        for (const token of [e.name, ...e.abbreviations]) {
            if (!nameOf.has(token) && (isShort || _shortWords(token) === words)) nameOf.set(token, e.name);
        }
    }
    try {
        return nameOf.get(GetTopFuzzyMatch(raw, [...nameOf.keys()], null, isShort ? INDEX_SHORT_FUZZY_THRESHOLD : INDEX_FUZZY_THRESHOLD[kind])) || raw;
    } catch (e) {
        return raw; // nothing within the threshold, or a tie
    }
}

// A name's words of 1-3 characters (letters and digits, upper case, sorted). They tell shows apart
// (STAGE C, STAGE D; SHOPTALK, SHOPTALK EU), so a fuzzy match must keep every one: none changed,
// added or dropped.
function _shortWords(text) {
    return String(text || '').toUpperCase().split(/[^A-Z0-9]+/).filter(w => w && w.length <= 3).sort().join(' ');
}

// The index entry a name names exactly: by its name, else one of its abbreviations (null when none)
function _indexEntry(referenceData, kind, name) {
    const key = normalizeMatchKey(name);
    if (!key) return null;
    const { indexData } = kind === 'show' ? referenceData.shows : referenceData.clients;
    return indexData.find(e => normalizeMatchKey(e.name) === key)
        || indexData.find(e => e.abbreviations.some(a => normalizeMatchKey(a) === key)) || null;
}

// A CACHE/Clients or CACHE/Shows row by its name (case-insensitive): the header indexes, and its
// sheet row number (null when the name has no row)
function _locateReferenceRow(rawData, tabName, name) {
    const headers = Array.isArray(rawData?.[0]) ? rawData[0].map(h => normalizeHeaderName(h)) : [];
    const nameColIndex = headers.indexOf(tabName);
    if (nameColIndex === -1) throw new Error(`[production-utils] Missing ${tabName} column in CACHE/${tabName}`);
    const lower = normalizeText(name).toLowerCase();
    const index = lower ? rawData.findIndex((row, i) => i > 0 && normalizeText(row?.[nameColIndex]).toLowerCase() === lower) : -1;
    return { headers, nameColIndex, abbrColIndex: headers.indexOf('Abbreviations'), rowNumber: index > 0 ? index + 1 : null };
}

// A schedule row's identifier parts (resolveIdentifierParts). Inputs are normalized so every caller
// gets the same result whatever the type or whitespace.
function _identifierParts(referenceData, showName, clientName, year) {
    return {
        client: _resolveIndexName(referenceData, 'client', String(clientName || '').trim(), true),
        year: String(parseInt(year, 10) || '').replace('NaN', '').trim(),
        show: _resolveIndexName(referenceData, 'show', String(showName || '').trim(), true)
    };
}

// The date row a pack list title or schedule identifier names, or null (getShowDates documents the
// matching).
async function _matchScheduleDateRow(deps, title) {
    const overrides = await deps.call(ProductionUtils.getNameOverrides);
    const override = _findOverride(overrides, normalizeText(title).toLowerCase());
    if (override) {
        if (_isIgnoreOverride(override)) return null;
        const schedNorm = normalizeText(override.schedule).toLowerCase();
        for (const row of await deps.call(ProductionUtils.getScheduleDateRows)) {
            if (!row.Show || !row.Client || !row.Year) continue;
            const raw = normalizeText([row.Client, row.Year, row.Show].join(' ')).toLowerCase();
            if (raw === schedNorm) return row;
            const computed = await deps.call(ProductionUtils.computeIdentifier, row.Show, row.Client, row.Year);
            if (computed && normalizeText(computed).toLowerCase() === schedNorm) return row;
        }
        return null;
    }

    const year = _parseIdentifierParts(title)?.year ?? null;
    const { byId, candidates } = await deps.call(ProductionUtils.getScheduleDateMap, year);
    if (candidates.length === 0) return null;
    const match = await deps.call(ProductionUtils.findBestProjectIdentifierMatch, title, candidates);
    return match ? byId[match] ?? null : null;
}

// A copy of a schedule row with its Ship, S. Start, S. End and Recieved dates given full years
// (user entries often leave the year out, or give December ship dates for January shows).
function _withFullYearDates(row) {
    const copy = { ...row };
    const correctedShip = _calculateShipDate(copy);
    if (correctedShip) copy.Ship = toUSDateString(correctedShip);

    const sStart = parseDate(copy['S. Start'], true, copy.Year);
    if (sStart) copy['S. Start'] = toUSDateString(sStart);

    const sEnd = scheduleRowDate(copy, 'S. End');
    if (sEnd) copy['S. End'] = toUSDateString(sEnd);

    const correctedReturn = _calculateReturnDate(copy, correctedShip);
    if (correctedReturn && copy['Recieved']) copy['Recieved'] = toUSDateString(correctedReturn);
    return copy;
}

