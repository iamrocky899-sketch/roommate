import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dataUrlBytes, receiptTooLarge, expenseForCloud,
  mergeReceiptsIntoGroup, pendingReceipts, RECEIPT_MAX_BYTES,
} from './receipts.js';

const url = (bytes) => `data:image/jpeg;base64,${'A'.repeat(Math.ceil(bytes / 3) * 4)}`;

test('dataUrlBytes approximates decoded size', () => {
  assert.equal(dataUrlBytes('data:image/jpeg;base64,AAAA'), 3);
  assert.equal(dataUrlBytes(''), 0);
  assert.equal(dataUrlBytes(null), 0);
  assert.ok(Math.abs(dataUrlBytes(url(90 * 1024)) - 90 * 1024) < 4);
});

test('receiptTooLarge enforces hard cap', () => {
  assert.equal(receiptTooLarge(url(90 * 1024)), false);
  assert.equal(receiptTooLarge(url(RECEIPT_MAX_BYTES + 3000)), true);
});

test('expenseForCloud strips photo, keeps hasReceipt flag', () => {
  const e = expenseForCloud({ id: 'e1', desc: 'Dinner', receipt: url(1000) });
  assert.equal(e.receipt, undefined);
  assert.equal(e.hasReceipt, true);
  assert.equal(expenseForCloud({ id: 'e2' }).hasReceipt, false);
  assert.equal(expenseForCloud({ id: 'e3', hasReceipt: true }).hasReceipt, true);
});

test('mergeReceiptsIntoGroup merges and is echo-safe', () => {
  const group = { id: 'g1', expenses: [
    { id: 'e1', desc: 'Dinner', hasReceipt: true },
    { id: 'e2', desc: 'Cab' },
  ] };
  const merged = mergeReceiptsIntoGroup(group, { e1: 'data:x' });
  assert.equal(merged.expenses[0].receipt, 'data:x');
  assert.equal(merged.expenses[0].hasReceipt, true);
  // Same data again -> same reference, no state churn / sync loop.
  assert.equal(mergeReceiptsIntoGroup(merged, { e1: 'data:x' }), merged);
  // Unknown expense receipt (not yet in group doc) is ignored, no crash.
  assert.equal(mergeReceiptsIntoGroup(group, { nope: 'data:y' }), group);
});

test('pendingReceipts skips already-synced photos', () => {
  const groups = [{ id: 'g1', expenses: [
    { id: 'e1', receipt: 'data:a' },
    { id: 'e2', receipt: 'data:b' },
    { id: 'e3', hasReceipt: true },
  ] }];
  const synced = new Map([['g1/e1', 'data:a']]);
  const pending = pendingReceipts(groups, synced);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].expense.id, 'e2');
  // Changed photo for same expense uploads again.
  const changed = pendingReceipts(
    [{ id: 'g1', expenses: [{ id: 'e1', receipt: 'data:new' }] }], synced);
  assert.equal(changed.length, 1);
});
