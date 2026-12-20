import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_TIME_ZONE,
  getDateKey,
  getMonthKey,
  getYearKey,
  getWeekRange,
  isWithinDateRange,
  formatMonthLabel,
  compareDatesDesc,
} from '../src/utils/dateUtils.js';

describe('Client Asia/Colombo Date Utilities', () => {
  it('converts UTC timestamps accurately into Asia/Colombo calendar date keys', () => {
    assert.equal(DEFAULT_TIME_ZONE, 'Asia/Colombo');
    // 2026-11-30T18:30:00.000Z === 2026-12-01T00:00:00+05:30
    assert.equal(getDateKey('2026-11-30T18:30:00.000Z'), '2026-12-01');
    assert.equal(getMonthKey('2026-11-30T18:30:00.000Z'), '2026-12');
    assert.equal(getYearKey('2026-12-31T18:30:00.000Z'), '2027');
  });

  it('computes Monday–Sunday week ranges, inclusive ranges, month labels, and descending sort', () => {
    const week = getWeekRange(new Date('2026-12-20T12:00:00.000Z'));
    assert.deepEqual(week, { startDate: '2026-12-14', endDate: '2026-12-20' });

    assert.equal(isWithinDateRange('2026-12-14', '2026-12-14', '2026-12-20'), true);
    assert.equal(isWithinDateRange('2026-12-13', '2026-12-14', '2026-12-20'), false);
    assert.equal(formatMonthLabel('2026-12'), 'December 2026');

    const sorted = ['2026-01-01', '2026-12-20', '2026-06-15'].sort(compareDatesDesc);
    assert.deepEqual(sorted, ['2026-12-20', '2026-06-15', '2026-01-01']);
  });
});
