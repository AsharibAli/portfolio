/**
 * 365 Days of Portfolio: one new design a day, for a whole year.
 * Framework-free, so scripts/test-state-machines.mjs can load it directly.
 */

/** Day 1, on the calendar in Karachi, where the days are counted. */
export const LAUNCH_DATE = "2027-01-01";

/** How many days the run lasts, one design each. */
export const TOTAL_DAYS = 365;

/**
 * The date the portfolios are rendered for (YYYY-MM-DD): today in Karachi, and never before Day 1,
 * so a build made the evening before the launch already carries the launch date.
 */
export function referenceDate(now: Date = new Date()): string {
  // Swedish dates are written YYYY-MM-DD.
  const today = now.toLocaleDateString("sv-SE", { timeZone: "Asia/Karachi" });
  return today < LAUNCH_DATE ? LAUNCH_DATE : today;
}
