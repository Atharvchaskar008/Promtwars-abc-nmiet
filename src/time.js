const formatters = new Map();

/**
 * The calendar date (YYYY-MM-DD) of a moment in a time zone. Business dates such as
 * "overdue as of today" follow the company's zone, not the server's.
 * @param {number} ms epoch milliseconds
 * @param {string} timeZone IANA zone, e.g. Asia/Kolkata
 * @returns {string}
 */
export function todayIn(ms, timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }));
  }
  return formatters.get(timeZone).format(new Date(ms));
}
