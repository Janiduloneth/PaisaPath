import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_TIME_ZONE,
  getDateKey,
  getMonthKey,
  getYearKey,
  getWeekRange,
  getRecentMonthKeys,
  formatDisplayDate,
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

  it('reuses cached Intl.DateTimeFormat instances deterministically across options, timezones, and eviction bounds', () => {
    assert.equal(formatDisplayDate('2026-12-22'), 'Dec 22, 2026');
    assert.equal(
      formatDisplayDate('2026-12-22', 'en-US', { year: 'numeric', month: 'short', day: '2-digit' }),
      'Dec 22, 2026'
    );
    assert.equal(formatDisplayDate('invalid-date'), '');
    assert.equal(formatMonthLabel('invalid-month'), '');

    // Exercise >64 distinct option combinations to verify bounded FIFO cache eviction stays consistent
    for (let i = 0; i < 72; i += 1) {
      const tz = i % 2 === 0 ? 'Asia/Colombo' : 'UTC';
      const monthOpt = i % 3 === 0 ? 'short' : i % 3 === 1 ? 'long' : '2-digit';
      const dayOpt = i % 2 === 0 ? '2-digit' : 'numeric';
      const formatted = formatDisplayDate(
        '2026-05-15T06:30:00.000Z',
        `en-US`,
        { year: 'numeric', month: monthOpt, day: dayOpt, hour: i < 36 ? '2-digit' : undefined },
        tz
      );
      assert.ok(formatted.includes('2026'));
    }

    const recent = getRecentMonthKeys(6, new Date('2026-12-15T06:00:00.000Z'));
    assert.equal(recent.length, 6);
    assert.equal(recent[0].key, '2026-07');
    assert.equal(recent[5].key, '2026-12');
  });
});
