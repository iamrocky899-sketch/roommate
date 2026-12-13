import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeAccountBackup, parseAccountBackup, mergeAccountBackup, isEmptyState,
} from './backup.js';
import { homeTotals } from './household.js';

const expense = (id, amountPaise, memberId, extra = {}) => ({
  id, desc: id, category: 'Other', amountPaise, payerId: memberId,
  shares: [{ memberId, sharePaise: amountPaise }], createdAt: Date.now(),
  comments: [], ...extra,
});
const group = (id, updatedAt, expenses = [], extra = {}) => ({
  id, name: id, type: 'Flat / Roommates', code: 'ABC123', updatedAt,
  members: [{ id: 'me1', name: 'Rocky', uid: 'uid1' }, { id: 'm2', name: 'Amit' }],
  adminId: 'me1', creatorId: 'me1', creatorUid: 'uid1',
  expenses, settlements: [], chat: [], recurring: [], ...extra,
});
const personal = (updatedAt, expenses = []) => ({
  ...group('personal1', updatedAt, expenses),
  name: 'Personal Expenses', personal: true,
  members: [{ id: 'me1', name: 'Rocky', uid: 'uid1' }],
});
const state = (groups, extra = {}) => ({
  me: { id: 'me1', name: 'Rocky', upiId: 'rocky@upi', uid: 'uid1' },
  lang: 'english', groups, activeGroupId: groups[0]?.id ?? null,
  settings: { appearance: 'dark', email: 'r@example.com' },
  settingsUpdatedAt: 100, ...extra,
});

test('account backup round-trip restores everything on a new phone', () => {
  const original = state([
    group('g1', 500, [expense('e1', 25000, 'me1', { receipt: 'data:image/jpeg;base64,AAAA' })]),
    personal(600, [expense('p1', 9900, 'me1')]),
  ]);
  const backup = makeAccountBackup(original, { uid: 'uid1', email: 'r@example.com', appVersion: '1.6.0', now: 1000 });
  // Personal is separate, receipt photo stripped but flag kept.
  assert.equal(backup.state.groups.length, 1);
  assert.equal(backup.state.personal.id, 'personal1');
  assert.equal(backup.state.groups[0].expenses[0].receipt, undefined);
  assert.equal(backup.state.groups[0].expenses[0].hasReceipt, true);
  assert.ok(parseAccountBackup(backup));
  assert.equal(parseAccountBackup({ app: 'other' }), null);
  assert.equal(parseAccountBackup(null), null);

  // New phone: fresh profile from sign-in, no data.
  const fresh = { me: { id: 'uid1', name: 'Rocky', uid: 'uid1' }, groups: [], settings: {} };
  assert.ok(isEmptyState(fresh));
  assert.ok(isEmptyState(null));
  assert.ok(!isEmptyState(original));
  const restored = mergeAccountBackup(fresh, backup, { uid: 'uid1' });
  assert.equal(restored.me.id, 'me1'); // adopts backed-up member id
  assert.equal(restored.me.upiId, 'rocky@upi');
  assert.equal(restored.settings.appearance, 'dark');
  assert.equal(restored.groups.length, 2);
  const totals = homeTotals(restored.groups, restored.me.id);
  assert.equal(totals.sharedCount, 1);
  assert.equal(totals.hasPersonal, true);
});

test('merge keeps the newer copy per group and never loses newer data', () => {
  const local = state([
    group('g1', 900, [expense('e-new', 10000, 'me1')]), // newer locally
    group('g2', 100, []), // older locally
    personal(100, [expense('p-old', 1000, 'me1')]),
  ], { settingsUpdatedAt: 50, settings: { appearance: 'light' } });
  const remote = state([
    group('g1', 500, [expense('e-old', 5000, 'me1')]),
    group('g2', 800, [expense('e2', 7000, 'm2')]), // newer in backup
    group('g3', 800, []), // only in backup
    personal(700, [expense('p-new', 2000, 'me1')]),
  ], { settingsUpdatedAt: 300, settings: { appearance: 'dark' } });
  const backup = makeAccountBackup(remote, { uid: 'uid1', now: 1000 });
  const merged = mergeAccountBackup(local, backup, { uid: 'uid1' });
  const byId = Object.fromEntries(merged.groups.map((g) => [g.id, g]));
  assert.deepEqual(byId.g1.expenses.map((e) => e.id).sort(), ['e-new', 'e-old']); // Phase B per-record merge: both survive
  assert.deepEqual(byId.g2.expenses.map((e) => e.id), ['e2']);
  assert.ok(byId.g3);
  assert.deepEqual(byId.personal1.expenses.map((e) => e.id).sort(), ['p-new', 'p-old']);
  assert.equal(byId.personal1.personal, true);
  assert.equal(merged.settings.appearance, 'dark'); // newer settings win
  // Personal never mixes into group totals.
  const totals = homeTotals(merged.groups, 'me1');
  assert.equal(totals.sharedCount, 3);
});

test('deleted groups stay deleted and local receipt photos survive merge', () => {
  const local = state([
    group('g1', 900, [expense('e1', 10000, 'me1', { receipt: 'data:image/jpeg;base64,BBBB' })]),
    group('gone', 900, []),
  ]);
  const remote = state(
    [group('g1', 950, [expense('e1', 10000, 'me1', { hasReceipt: true })])],
    { deletedGroupIds: ['gone'] },
  );
  const merged = mergeAccountBackup(local, makeAccountBackup(remote, { uid: 'uid1' }), { uid: 'uid1' });
  assert.equal(merged.groups.some((g) => g.id === 'gone'), false);
  assert.equal(merged.groups[0].expenses[0].receipt, 'data:image/jpeg;base64,BBBB');
});

test('deleted receipt photo never comes back via backup merge', () => {
  const local = state([
    group('g1', 900, [expense('e1', 10000, 'me1',
      { receipt: 'data:image/jpeg;base64,BBBB', hasReceipt: true })]),
  ]);
  const remote = state([
    group('g1', 1000, [expense('e1', 10000, 'me1',
      { hasReceipt: false, receiptDeletedAt: 950 })]),
  ]);
  const backup = makeAccountBackup(remote, { uid: 'uid1', now: 1000 });
  assert.equal(backup.state.groups[0].expenses[0].hasReceipt, false);
  const merged = mergeAccountBackup(local, backup, { uid: 'uid1' });
  assert.equal(merged.groups[0].expenses[0].receipt, undefined);
  assert.equal(merged.groups[0].expenses[0].hasReceipt, false);
});
