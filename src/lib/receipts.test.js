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

import {
  removeReceiptFromExpense, applyDeletedReceiptQueue, orphanReceiptIds,
  ORPHAN_RECEIPT_MIN_AGE_MS,
} from './receipts.js';

test('photo-only delete: expense stays, tombstone stops resurrection', () => {
  const e = removeReceiptFromExpense(
    { id: 'e1', desc: 'Rice', amountPaise: 25000, receipt: 'data:a', hasReceipt: true }, 5000);
  assert.equal(e.desc, 'Rice');
  assert.equal(e.receipt, undefined);
  assert.equal(e.hasReceipt, false);
  assert.equal(e.receiptDeletedAt, 5000);
  // Cloud/backup flag stays false even if a stale flag is present.
  assert.equal(expenseForCloud({ ...e, hasReceipt: true }).hasReceipt, false);
  // Never queued for re-upload.
  assert.equal(pendingReceipts(
    [{ id: 'g1', expenses: [{ ...e, receipt: 'data:a' }] }], new Map()).length, 0);
  // A stale server doc older than the deletion does not bring it back.
  const group = { id: 'g1', expenses: [{ ...e, receipt: 'data:a', hasReceipt: true }] };
  const merged = mergeReceiptsIntoGroup(group, { e1: 'data:a' }, { e1: { updatedAt: 4000 } });
  assert.equal(merged.expenses[0].receipt, undefined);
  assert.equal(merged.expenses[0].hasReceipt, false);
  // A genuinely new photo uploaded after the deletion does show.
  const readded = mergeReceiptsIntoGroup(
    { id: 'g1', expenses: [e] }, { e1: 'data:new' }, { e1: { updatedAt: 6000 } });
  assert.equal(readded.expenses[0].receipt, 'data:new');
  assert.equal(readded.expenses[0].receiptDeletedAt, undefined);
});

test('applyDeletedReceiptQueue strips queued photos before re-upload', () => {
  const groups = [
    { id: 'g1', expenses: [
      { id: 'e1', receipt: 'data:a', hasReceipt: true },
      { id: 'e2', receipt: 'data:b', hasReceipt: true },
    ] },
    { id: 'g2', expenses: [{ id: 'e1', receipt: 'data:c', hasReceipt: true }] },
  ];
  const out = applyDeletedReceiptQueue(groups, [{ groupId: 'g1', expenseId: 'e1' }]);
  assert.equal(out[0].expenses[0].receipt, undefined);
  assert.equal(out[0].expenses[0].hasReceipt, false);
  assert.ok(out[0].expenses[0].receiptDeletedAt > 0);
  assert.equal(out[0].expenses[1].receipt, 'data:b'); // untouched
  assert.equal(out[1], groups[1]); // other group same reference
  assert.equal(applyDeletedReceiptQueue(groups, []), groups);
});

test('orphanReceiptIds only returns old docs with no expense', () => {
  const now = 10 * ORPHAN_RECEIPT_MIN_AGE_MS;
  const group = { id: 'g1', expenses: [{ id: 'e1' }] };
  const meta = {
    e1: { updatedAt: now - 2 * ORPHAN_RECEIPT_MIN_AGE_MS }, // expense exists
    goneOld: { updatedAt: now - ORPHAN_RECEIPT_MIN_AGE_MS - 1 }, // orphan, old
    goneNew: { updatedAt: now - 1000 }, // orphan but maybe still syncing
    goneNoDate: { updatedAt: null }, // unknown age: never touch
  };
  assert.deepEqual(orphanReceiptIds(group, meta, now), ['goneOld']);
  assert.deepEqual(orphanReceiptIds(group, {}, now), []);
  assert.deepEqual(orphanReceiptIds(null, meta, now), ['e1', 'goneOld']);
});
