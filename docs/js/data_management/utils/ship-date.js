import { parseDate, alignYear } from './helpers.js';

/**
 * A date column of a Production Schedule row, in its show's year (pure: no data access). An M/D
 * date takes the Year column; every column but S. Start then moves to the year that puts it within
 * nine months of the show start (alignYear), so a December ship date for a January show, or a
 * January date Sheets gave the year it was typed in, lands beside its show.
 * @param {Object} row - Schedule row (Year, S. Start and the column)
 * @param {string} column
 * @returns {Date|null}
 */
export function scheduleRowDate(row, column) {
    const date = parseDate(row?.[column], true, row?.Year);
    if (column === 'S. Start') return date;
    return alignYear(date, parseDate(row?.['S. Start'], true, row?.Year));
}

/**
 * Ship date for a Production Schedule row, with fallbacks (pure: no data access). Every date is
 * read in its show's year (scheduleRowDate).
 *   1. the Ship column
 *   2. S. Install minus 7 days
 *   3. S. Start minus 14 days
 *   4. S. End minus 21 days
 * Shared by ProductionUtils (overlaps, date inference) and the pages that show Schedule rows.
 * @param {Object} row - Schedule row with date fields (Ship, S. Install, S. Start, S. End, Year)
 * @returns {Date|null}
 */
export function estimateShipDate(row) {
    const ship = scheduleRowDate(row, 'Ship');
    if (ship) return ship;
    const fallbacks = [['S. Install', 7], ['S. Start', 14], ['S. End', 21]];
    for (const [column, days] of fallbacks) {
        const date = scheduleRowDate(row, column);
        if (date) return new Date(date.getTime() - days * 86400000);
    }
    return null;
}
