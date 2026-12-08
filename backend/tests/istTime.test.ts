import { describe, expect, it } from 'vitest';
import {
  addDaysIST,
  assertDateEditable,
  CutoffError,
  getISTDateString,
  getISTTimeHHMM,
  getOrderCutoffStatus,
  isAfterOrderCutoff,
  isAfterRiderLockout,
} from '../src/utils/istTime';

describe('IST Time Engine (Cutoff & Lockout)', () => {
  it('converts UTC timestamps accurately to IST (UTC+05:30)', () => {
    // 2026-12-08 14:29:00 UTC === 2026-12-08 19:59:00 IST
    const utcJustBefore8pmIST = new Date('2026-12-08T14:29:00.000Z');
    expect(getISTDateString(utcJustBefore8pmIST)).toBe('2026-12-08');
    expect(getISTTimeHHMM(utcJustBefore8pmIST)).toBe('19:59');

    // 2026-12-08 19:00:00 UTC === 2026-12-09 00:30:00 IST (next calendar day in IST!)
    const utcEveningNextDayIST = new Date('2026-12-08T19:00:00.000Z');
    expect(getISTDateString(utcEveningNextDayIST)).toBe('2026-12-09');
    expect(getISTTimeHHMM(utcEveningNextDayIST)).toBe('00:30');
  });

  it('enforces 8:00 PM IST nightly order cutoff', () => {
    const at1959IST = new Date('2026-12-08T14:29:00.000Z'); // 19:59 IST
    const at2000IST = new Date('2026-12-08T14:30:00.000Z'); // 20:00 IST
    const at2005IST = new Date('2026-12-08T14:35:00.000Z'); // 20:05 IST

    expect(isAfterOrderCutoff('20:00', at1959IST)).toBe(false);
    expect(isAfterOrderCutoff('20:00', at2000IST)).toBe(true);
    expect(isAfterOrderCutoff('20:00', at2005IST)).toBe(true);

    const statusBefore = getOrderCutoffStatus('20:00', at1959IST);
    expect(statusBefore.isAfterCutoff).toBe(false);
    expect(statusBefore.earliestEditableDate).toBe('2026-12-09');

    const statusAfter = getOrderCutoffStatus('20:00', at2005IST);
    expect(statusAfter.isAfterCutoff).toBe(true);
    expect(statusAfter.earliestEditableDate).toBe('2026-12-10');

    // Skipping tomorrow at 8:05 PM IST throws CutoffError pointing to day after tomorrow
    expect(() => assertDateEditable('2026-12-09', '20:00', at2005IST)).toThrowError(CutoffError);
    expect(() => assertDateEditable('2026-12-10', '20:00', at2005IST)).not.toThrow();
  });

  it('enforces 7:00 AM IST rider delivery lockout and supports configurable times', () => {
    const at0655IST = new Date('2026-12-08T01:25:00.000Z'); // 06:55 IST
    const at0700IST = new Date('2026-12-08T01:30:00.000Z'); // 07:00 IST
    const at0720IST = new Date('2026-12-08T01:50:00.000Z'); // 07:20 IST

    expect(isAfterRiderLockout('07:00', at0655IST)).toBe(false);
    expect(isAfterRiderLockout('07:00', at0700IST)).toBe(true);
    expect(isAfterRiderLockout('07:00', at0720IST)).toBe(true);

    // Custom admin lockout time 07:30 IST
    expect(isAfterRiderLockout('07:30', at0720IST)).toBe(false);
    expect(addDaysIST('2026-12-31', 1)).toBe('2027-01-01');
  });
});
