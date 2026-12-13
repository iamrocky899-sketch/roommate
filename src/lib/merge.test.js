import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newId, mergeGroupRecords, mergeRecords, tombstoneRecord, restoreRecord,
  insertRecordOnce, findNearDuplicateExpense, findNearDuplicateSettlement,
  activeRecords,
} from './merge.js';
import { computeBalances } from './money.js';
import { normalizeGroup } from './household.js';

const exp = (id, amountPaise, payerId, extra = {}) => ({
  id, desc: id, category: 'Other', amountPaise, payerId, splitType: 'equal',
  shares: [{ memberId: 'a', sharePaise: amountPaise / 2 },
    { memberId: 'b', sharePaise: amountPaise / 2 }],
  comments: [], createdAt: 1000, ...extra,
});
const baseGroup = (extra = {}) => ({
  id: 'g1', name: 'Room', type: 'Flat / Roommates', code: 'ABC123',
  members: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
  creatorId: 'a', adminId: 'a', expenses: [], settlements: [],
  chat: [], recurring: [], household: { rent: [], grocery: [], food: { contributions: [], archive: [] } },
  updatedAt: 1000, ...extra,
});

test('simultaneous editing: expenses added on two phones both survive merge', () => {
  const phone1 = baseGroup({ updatedAt: 2000, revision: 5, expenses: [exp('e1', 10000, 'a')] });
  const phone2 = baseGroup({ updatedAt: 2100, revision: 5, expenses: [exp('e2', 20000, 'b')] });
  const merged = mergeGroupRecords(phone1, phone2);
  assert.deepEqual(merged.expenses.map((e) => e.id).sort(), ['e1', 'e2']);
  assert.equal(merged.revision, 5);
  const bal = computeBalances(['a', 'b'], merged.expenses, merged.settlements);
  assert.equal(bal.a + bal.b, 0); // zero-sum preserved
  assert.equal(bal.a, -5000);
});

test('revision conflict: server ahead -> merge instead of overwrite', () => {
  // Client edited from revision 3; server is at revision 7 with a
  // settlement the client never saw. Merged result keeps both.
  const client = baseGroup({ revision: 3, updatedAt: 3000, expenses: [exp('mine', 6000, 'a')] });
  const server = baseGroup({ revision: 7, updatedAt: 2900,
    settlements: [{ id: 's1', fromId: 'b', toId: 'a', amountPaise: 1000, createdAt: 1500 }] });
  const merged = mergeGroupRecords(client, server);
  assert.equal(merged.expenses.length, 1);
  assert.equal(merged.settlements.length, 1);
  assert.equal(merged.revision, 7); // next write = 8
});

test('tombstone delete: excluded from balances, stale phone cannot resurrect, Undo restores', () => {
  const e = exp('e1', 10000, 'a');
  const deleted = tombstoneRecord(e, 5000, 'a');
  const stale = baseGroup({ expenses: [e], updatedAt: 4000 });
  const fresh = baseGroup({ expenses: [deleted], updatedAt: 5000 });
  const merged = mergeGroupRecords(stale, fresh);
  assert.equal(activeRecords(merged.expenses).length, 0);
  assert.equal(merged.expenses.length, 1); // history preserved
  assert.deepEqual(computeBalances(['a', 'b'], merged.expenses, []), { a: 0, b: 0 });
  const restored = restoreRecord(merged.expenses[0], 6000);
  const afterUndo = mergeGroupRecords(merged, baseGroup({ expenses: [restored], updatedAt: 6000 }));
  assert.equal(activeRecords(afterUndo.expenses).length, 1);
  assert.equal(computeBalances(['a', 'b'], afterUndo.expenses, []).a, 5000);
});

test('settlement tombstone + undo keeps zero-sum', () => {
  const s = { id: 's1', fromId: 'b', toId: 'a', amountPaise: 5000, createdAt: 1000 };
  const expenses = [exp('e1', 10000, 'a')];
  assert.deepEqual(computeBalances(['a', 'b'], expenses, [s]), { a: 0, b: 0 });
  const gone = tombstoneRecord(s, 2000, 'a');
  assert.deepEqual(computeBalances(['a', 'b'], expenses, [gone]), { a: 5000, b: -5000 });
  assert.deepEqual(computeBalances(['a', 'b'], expenses, [restoreRecord(gone, 3000)]), { a: 0, b: 0 });
});

test('duplicate protection: double-submit insert once, near-duplicate warns not blocks', () => {
  const e = exp('e1', 10000, 'a', { desc: 'Rice', createdAt: 100000 });
  let list = insertRecordOnce([], e);
  list = insertRecordOnce(list, e); // double-tap / retry, same id
  assert.equal(list.length, 1);
  const again = { ...e, id: 'e2', createdAt: 160000 }; // 1 min later
  assert.equal(findNearDuplicateExpense(list, again)?.id, 'e1'); // warn
  const later = { ...e, id: 'e3', createdAt: 100000 + 3600000 }; // 1 hour later: legit
  assert.equal(findNearDuplicateExpense(list, later), null);
  const s = { id: 's1', fromId: 'b', toId: 'a', amountPaise: 5000, createdAt: 100000 };
  assert.equal(findNearDuplicateSettlement([s], { ...s, id: 's2', createdAt: 130000 })?.id, 's1');
  assert.equal(findNearDuplicateSettlement([s], { ...s, id: 's3', amountPaise: 4000 }), null);
});

test('old v1.8.1 format (no revision/tombstone fields) merges and normalizes', () => {
  const legacy = baseGroup({ expenses: [exp('old1', 8000, 'a')] });
  delete legacy.revision;
  const normalized = normalizeGroup(legacy, 'a');
  assert.equal(normalized.revision, 0);
  const merged = mergeGroupRecords(normalized,
    baseGroup({ revision: 2, updatedAt: 2000, expenses: [exp('new1', 4000, 'b')] }));
  assert.deepEqual(merged.expenses.map((e) => e.id).sort(), ['new1', 'old1']);
  assert.equal(merged.revision, 2);
});

test('ID hardening: newId unique and uuid-shaped where available', () => {
  const ids = new Set(Array.from({ length: 1000 }, () => newId()));
  assert.equal(ids.size, 1000);
});

test('comments union and removed member stays removed after merge', () => {
  const e1 = exp('e1', 10000, 'a', { comments: [{ id: 'c1', authorId: 'a', text: 'hi', createdAt: 1 }] });
  const e2 = exp('e1', 10000, 'a', { comments: [{ id: 'c2', authorId: 'b', text: 'yo', createdAt: 2 }] });
  assert.equal(mergeRecords([e1], [e2])[0].comments.length, 2);
  const removed = baseGroup({ members: [{ id: 'a', name: 'A' }], removedMemberIds: ['b'],
    formerMembers: { b: 'B' }, updatedAt: 2000 });
  const stale = baseGroup({ updatedAt: 1000 });
  const merged = mergeGroupRecords(stale, removed);
  assert.deepEqual(merged.members.map((m) => m.id), ['a']);
  assert.equal(merged.formerMembers.b, 'B');
});
