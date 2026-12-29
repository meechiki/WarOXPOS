import test from 'node:test';
import assert from 'node:assert/strict';
import { lineTotal, roundBaht, salesForDay } from '../src/domain/pos-sales.mjs';

test('a bill and its payment amounts are rounded to satang', () => {
  assert.equal(lineTotal([{ price: 0.1, qty: 3 }, { price: 50, qty: 1 }]), 50.3);
  assert.equal(roundBaht(50.5 - 50.3), 0.2);
});

test('dashboard totals only recorded receipts inside the same Bangkok day', () => {
  const receipts = [
    { id: 'POS-1', at: Date.parse('2026-07-12T16:59:59Z'), total: 25 },
    { id: 'POS-2', at: Date.parse('2026-07-12T17:00:00Z'), total: 34.5 },
    { id: 'POS-3', at: Date.parse('2026-07-13T05:30:00Z'), total: 50 },
    { id: 'POS-4', at: Date.parse('2026-07-13T16:59:59Z'), total: 51.75 },
    { id: 'POS-5', at: Date.parse('2026-07-13T17:00:00Z'), total: 15 },
    { id: 'unconfirmed', total: 12 }
  ];
  assert.equal(salesForDay(receipts, '2026-07-13'), 136.25);
  assert.equal(salesForDay(receipts, '2026-07-14'), 15);
  assert.equal(salesForDay(receipts, '2026-07-15'), 0);
});
