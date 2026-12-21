import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CURRENCY_MAP,
  escapeCsvCell,
  formatMoney,
  roundMoney,
} from '../src/utils/formatUtils.js';

describe('Client Currency Formatting & CSV Export Security', () => {
  it('rounds tricky IEEE-754 numbers and formats negative/zero-decimal currencies cleanly', () => {
    assert.equal(roundMoney(1.005, 2), 1.01);
    assert.equal(roundMoney(-1.005, 2), -1.01);
    assert.equal(roundMoney(35.855, 2), 35.86);
    assert.equal(roundMoney(-1.015, 2), -1.02);
    assert.equal(roundMoney(0.1 + 0.2, 2), 0.3);
    assert.equal(Object.is(roundMoney(-0.001, 2), 0), true);
    assert.equal(roundMoney(1_000_000_000.005, 2), 1_000_000_000.01);
    assert.equal(roundMoney(-1_000_000_000.005, 2), -1_000_000_000.01);

    assert.equal(formatMoney(12500.5, 'LKR', { showFixedDecimals: true }), 'Rs. 12,500.50');
    assert.equal(formatMoney(-5000, 'LKR', { showFixedDecimals: true }), '-Rs. 5,000.00');
    assert.equal(formatMoney(1549.6, 'JPY'), '¥1,550');
    assert.equal(formatMoney(-42.5, 'USD', { showFixedDecimals: true }), '-$42.50');
    assert.equal(formatMoney(250, 'EUR', { showPlusSign: true }), '+€250');
    assert.ok(CURRENCY_MAP.JPY);
  });

  it('neutralizes CSV formula injection payloads including leading whitespace and newlines', () => {
    assert.equal(escapeCsvCell('=SUM(A1:A5)'), `"'=SUM(A1:A5)"`);
    assert.equal(escapeCsvCell('  =1+1'), `"'  =1+1"`);
    assert.equal(escapeCsvCell('\n+CMD|calc'), `"'\n+CMD|calc"`);
    assert.equal(escapeCsvCell('@HYPERLINK("http://evil")'), `"'@HYPERLINK(""http://evil"")"`);
    assert.equal(escapeCsvCell('Groceries "Fresh"'), `"Groceries ""Fresh"""`);
    assert.equal(escapeCsvCell(1250.5), `"1250.5"`);
  });
});
