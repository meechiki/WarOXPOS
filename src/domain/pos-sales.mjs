import { shopDateTime } from './membership.mjs';

export function roundBaht(value) {
  return Number(value.toFixed(2));
}

export function lineTotal(items) {
  return roundBaht(items.reduce((sum, item) => sum + item.price * item.qty, 0));
}

export function salesForDay(receipts, date) {
  return roundBaht(receipts.reduce((sum, receipt) =>
    Number.isFinite(receipt.at) && Number.isFinite(receipt.total) && shopDateTime(receipt.at).date === date
      ? sum + receipt.total : sum, 0));
}
