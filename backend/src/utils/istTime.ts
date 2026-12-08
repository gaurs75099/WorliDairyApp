const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

function toISTShiftedDate(date: Date): Date {
  return new Date(date.getTime() + IST_OFFSET_MS);
}

/**
 * Returns YYYY-MM-DD in IST (UTC+05:30) regardless of host OS timezone.
 */
export function getISTDateString(now: Date = new Date()): string {
  const ist = toISTShiftedDate(now);
  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const day = String(ist.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns HH:MM (24-hour) in IST (UTC+05:30).
 */
export function getISTTimeHHMM(now: Date = new Date()): string {
  const ist = toISTShiftedDate(now);
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Returns total minutes since 00:00 IST.
 */
export function getISTMinutesSinceMidnight(now: Date = new Date()): number {
  const ist = toISTShiftedDate(now);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

/**
 * Parses "HH:MM" into minutes since midnight. Throws if invalid.
 */
export function parseTimeHHMM(hhmm: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) {
    throw new Error(`Invalid HH:MM time format: ${hhmm}`);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Adds deltaDays (positive or negative) to an IST YYYY-MM-DD string.
 */
export function addDaysIST(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const utcMs = Date.UTC(y, m - 1, d) + deltaDays * 86_400_000;
  const shifted = new Date(utcMs);
  const yy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Returns (dateB - dateA) in whole days for two YYYY-MM-DD strings.
 */
export function daysBetweenIST(dateA: string, dateB: string): number {
  const [yA, mA, dA] = dateA.split('-').map(Number);
  const [yB, mB, dB] = dateB.split('-').map(Number);
  const msA = Date.UTC(yA, mA - 1, dA);
  const msB = Date.UTC(yB, mB - 1, dB);
  return Math.round((msB - msA) / 86_400_000);
}

/**
 * Returns weekday index 0 (Sunday) .. 6 (Saturday) for an IST YYYY-MM-DD string.
 */
export function getWeekdayIST(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * True when current IST time is >= orderCutoffTime (default "20:00").
 */
export function isAfterOrderCutoff(cutoffTime: string, now: Date = new Date()): boolean {
  const currentMins = getISTMinutesSinceMidnight(now);
  const cutoffMins = parseTimeHHMM(cutoffTime);
  return currentMins >= cutoffMins;
}

/**
 * Returns cutoff status and the earliest editable delivery date (tomorrow before cutoff, day-after-tomorrow at/after cutoff).
 */
export function getOrderCutoffStatus(cutoffTime: string, now: Date = new Date()) {
  const todayIST = getISTDateString(now);
  const tomorrowIST = addDaysIST(todayIST, 1);
  const dayAfterTomorrowIST = addDaysIST(todayIST, 2);
  const afterCutoff = isAfterOrderCutoff(cutoffTime, now);

  return {
    todayIST,
    tomorrowIST,
    dayAfterTomorrowIST,
    currentTimeIST: getISTTimeHHMM(now),
    cutoffTime,
    isAfterCutoff: afterCutoff,
    earliestEditableDate: afterCutoff ? dayAfterTomorrowIST : tomorrowIST,
    message: afterCutoff
      ? `Nightly cutoff (${cutoffTime} IST) has passed. Changes now apply from ${dayAfterTomorrowIST} (day after tomorrow).`
      : `Changes made before ${cutoffTime} IST apply from tomorrow (${tomorrowIST}).`,
  };
}

/**
 * True when current IST time is >= riderLockoutTime (default "07:00").
 */
export function isAfterRiderLockout(lockoutTime: string, now: Date = new Date()): boolean {
  const currentMins = getISTMinutesSinceMidnight(now);
  const lockoutMins = parseTimeHHMM(lockoutTime);
  return currentMins >= lockoutMins;
}

export class CutoffError extends Error {
  public readonly statusCode = 400;
  public readonly earliestEditableDate: string;
  constructor(message: string, earliestEditableDate: string) {
    super(message);
    this.name = 'CutoffError';
    this.earliestEditableDate = earliestEditableDate;
  }
}

/**
 * Ensures targetDate is >= earliestEditableDate in IST.
 * Throws CutoffError if attempting to modify today or tomorrow after cutoff.
 */
export function assertDateEditable(
  targetDate: string,
  cutoffTime: string,
  now: Date = new Date()
): void {
  const status = getOrderCutoffStatus(cutoffTime, now);
  if (targetDate < status.earliestEditableDate) {
    if (targetDate === status.tomorrowIST && status.isAfterCutoff) {
      throw new CutoffError(
        `Changes made after the nightly cutoff (${cutoffTime} IST) apply from the day after tomorrow (${status.dayAfterTomorrowIST}). Tomorrow's orders are locked.`,
        status.earliestEditableDate
      );
    }
    throw new CutoffError(
      `Date ${targetDate} is locked. Earliest editable delivery date is ${status.earliestEditableDate}.`,
      status.earliestEditableDate
    );
  }
}
