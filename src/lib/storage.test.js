// Phase F tests: Storage Monitoring & Safe Archiving.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIRESTORE_DOC_LIMIT_BYTES, STORAGE_WARN_BYTES, STORAGE_NOTICE_BYTES,
  estimateGroupBytes, formatBytes, storageStatus, cloudShapedGroup,
  makeArchiveBackup, verifyArchiveBackup, archivePeriod, restoreArchive,
  restoreFromArchiveBackup, rolloverGroup, archivedRecords,
  isRecordArchived, isGroupReadOnly, mergeArchives,
} from './storage.js';
import { computeBalances } from './money.js';
import { normalizeGroup, makeBackup, parseBackup, applyRecurringToGroup } from './household.js';
import { monthlyDashboard } from './dashboard.js';
import { makeAccountBackup, mergeAccountBackup } from './backup.js';
import { mergeGroupRecords } from './merge.js';
import { settlementReminders } from './reminders.js';
import { budgetStatus } from './budget.js';

const members = [
  { id: 'rocky', name: 'Rocky' }, { id: 'amit', name: 'Amit' }, { id: 'sana', name: 'Sana' },
];
const at = (y, m, d = 10) => new Date(y, m - 1, d, 10, 0, 0).getTime();
const expense = (id, amountPaise, y, m, over = {}) => ({
  id, desc: `Expense ${id}`, category: 'Khana', payerId: 'rocky',
  amountPaise, splitType: 'equal', createdAt: at(y, m), comments: [],
  shares: members.map((mm) => ({ memberId: mm.id, sharePaise: Math.floor(amountPaise / 3) })),
  ...over,
});
const group = (over = {}) => normalizeGroup({
  id: 'g1', name: 'Hamara Room', type: 'Flat / Roommates', personal: false,
  code: 'ABC123', members, adminId: 'rocky', creatorId: 'rocky',
  expenses: [
    expense('e-nov', 90001, 2026, 11),
    expense('e-dec', 60000, 2026, 12),
    expense('e-jan', 30000, 2027, 1),
  ],
  settlements: [{
    id: 's-dec', fromId: 'amit', toId: 'rocky', amountPaise: 20000, createdAt: at(2026, 12, 20),
  }],
  chat: [{ id: 'c1', authorId: 'amit', text: 'hello', createdAt: at(2026, 12) }],
  recurring: [{
    id: 'r-wifi', desc: 'WiFi', category: 'Other', payerId: 'rocky',
    amountPaise: 99900, participantIds: ['rocky', 'amit', 'sana'],
    dayOfMonth: 5, lastAdded: '2026-12',
  }],
  household: {
    rent: [{ id: 'rent-dec', memberId: 'amit', period: '2026-12', amountPaise: 500000, paidPaise: 500000, createdAt: at(2026, 12, 1) }],
    grocery: [],
    food: {
      mode: 'fixed', dailyPaise: 10000, period: '2027-01', days: {},
      contributions: [{ id: 'f-dec', memberId: 'sana', amountPaise: 150000, period: '2026-12', createdAt: at(2026, 12, 15) }],
      archive: [],
    },
  },
  ...over,
}, 'rocky');
const personal = () => normalizeGroup({
  id: 'p1', name: 'Personal Expenses', personal: true,
  members: [{ id: 'rocky', name: 'Rocky' }],
  expenses: [expense('pe1', 12345, 2026, 12, {
    shares: [{ memberId: 'rocky', sharePaise: 12345 }],
  })],
  settlements: [], chat: [], recurring: [],
  budget: { monthlyPaise: 1000000, categories: {}, history: [], activePeriod: '2027-01' },
  archives: [{ id: 'x', throughPeriod: '2026-12', archivedAt: 1 }],
  archivedThrough: '2026-12', archivedAt: 123,
}, 'rocky');
const balances = (g) => computeBalances(g.members.map((m) => m.id), g.expenses, g.settlements);
const bigGroup = (targetBytes) => {
  // Pad chat text until the estimate crosses the target.
  let g = group();
  let n = 0;
  while (estimateGroupBytes(g) < targetBytes) {
    n += 1;
    g = { ...g, chat: [...g.chat, { id: `pad-${n}`, authorId: 'amit', text: 'x'.repeat(20000), createdAt: at(2026, 12) }] };
  }
  return g;
};

test('1. storage size estimation: local, receipt photos stripped, grows with data', () => {
  const g = group();
  const bytes = estimateGroupBytes(g);
  assert.ok(bytes > 0 && bytes < 100 * 1024);
  assert.equal(storageStatus(g).isEstimate, true);
  // A receipt photo on the phone does not inflate the doc estimate:
  // photos live in the receipts subcollection, only the flag travels.
  const withPhoto = group({
    expenses: g.expenses.map((e, i) => (i === 0
      ? { ...e, receipt: `data:image/jpeg;base64,${'A'.repeat(120000)}` } : e)),
  });
  assert.ok(Math.abs(estimateGroupBytes(withPhoto) - bytes) < 100);
  assert.equal(cloudShapedGroup(withPhoto).expenses[0].hasReceipt, true);
  assert.equal(cloudShapedGroup(withPhoto).expenses[0].receipt, undefined);
  // More records -> bigger estimate; unicode counted as bytes.
  const more = group({ chat: [{ id: 'u', authorId: 'amit', text: '₹'.repeat(1000), createdAt: 1 }] });
  assert.ok(estimateGroupBytes(more) > bytes);
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(950 * 1024), '950 KB');
  assert.equal(formatBytes(1024 * 1024), '1.00 MB');
});

test('2. warning threshold around 950 KB, notice before it, critical at 1 MiB', () => {
  assert.equal(STORAGE_WARN_BYTES, 950 * 1024);
  assert.equal(FIRESTORE_DOC_LIMIT_BYTES, 1024 * 1024);
  assert.equal(storageStatus(group()).level, 'ok');
  assert.equal(storageStatus(bigGroup(STORAGE_NOTICE_BYTES + 1)).level, 'notice');
  const warn = storageStatus(bigGroup(STORAGE_WARN_BYTES + 1));
  assert.equal(warn.level, 'warning');
  assert.match(warn.recommendation, /950 KB/);
  assert.match(warn.recommendation, /1 MiB/);
  const crit = storageStatus(bigGroup(FIRESTORE_DOC_LIMIT_BYTES + 1));
  assert.equal(crit.level, 'critical');
  assert.ok(crit.percentOfLimit >= 100);
});

test('3. safe behavior near the 1 MiB limit: archive + rollover still work', () => {
  const g = bigGroup(FIRESTORE_DOC_LIMIT_BYTES + 1);
  const backup = makeArchiveBackup(g, '2026-12');
  assert.equal(verifyArchiveBackup(backup, g).ok, true);
  const archived = archivePeriod(g, {
    throughPeriod: '2026-12', backup, confirmed: true, now: at(2027, 1, 2),
  });
  assert.equal(archived.archivedThrough, '2026-12');
  assert.equal(archived.expenses.length, g.expenses.length); // nothing deleted
  const { archivedGroup, newGroup } = rolloverGroup(archived, {
    newGroupId: 'g2', code: 'XYZ789', now: at(2027, 1, 2),
  });
  assert.ok(isGroupReadOnly(archivedGroup));
  assert.ok(estimateGroupBytes(newGroup) < 10 * 1024); // fresh doc is small
});

test('4. backup creation and verification: tamper/corruption detected', () => {
  const g = group();
  const backup = makeArchiveBackup(g, '2026-12', at(2027, 1, 1));
  assert.equal(backup.kind, 'group-archive-backup');
  assert.equal(backup.counts.expenses, 2); // Nov + Dec, not Jan
  assert.equal(backup.totalsPaise.expenses, 150001);
  assert.equal(backup.totalsPaise.settlements, 20000);
  assert.equal(backup.totalsPaise.rentPaid, 500000);
  assert.equal(verifyArchiveBackup(backup).ok, true);
  assert.equal(verifyArchiveBackup(backup, g).ok, true);
  // Tampered amount inside the snapshot -> checksum mismatch.
  const tampered = JSON.parse(JSON.stringify(backup));
  tampered.group.expenses[0].amountPaise += 100;
  assert.equal(verifyArchiveBackup(tampered).ok, false);
  // Tampered totals -> mismatch.
  const tampered2 = { ...backup, totalsPaise: { ...backup.totalsPaise, expenses: 1 } };
  assert.equal(verifyArchiveBackup(tampered2).ok, false);
  // Records changed after backup -> current-group check fails.
  const changed = group({ expenses: [...g.expenses, expense('e-dec2', 100, 2026, 12)] });
  assert.equal(verifyArchiveBackup(backup, changed).ok, false);
  // Garbage inputs never throw, just fail verification.
  for (const bad of [null, undefined, 42, 'x', {}, { app: 'roommate' }]) {
    assert.equal(verifyArchiveBackup(bad).ok, false);
  }
});

test('5. archive cancellation: no confirmation / bad backup / personal', () => {
  const g = group();
  const backup = makeArchiveBackup(g, '2026-12');
  assert.throws(
    () => archivePeriod(g, { throughPeriod: '2026-12', backup, confirmed: false }),
    /cancelled/);
  assert.throws(
    () => archivePeriod(g, { throughPeriod: '2026-12', backup: null, confirmed: true }),
    /verification failed/);
  const tampered = JSON.parse(JSON.stringify(backup));
  tampered.group.expenses[0].amountPaise += 1;
  assert.throws(
    () => archivePeriod(g, { throughPeriod: '2026-12', backup: tampered, confirmed: true }),
    /verification failed/);
  // Backup for a different month than requested cancels too.
  assert.throws(
    () => archivePeriod(g, { throughPeriod: '2026-11', backup, confirmed: true }),
    /cancelled/);
  assert.throws(() => makeArchiveBackup(personal(), '2026-12'), /Personal/);
  assert.throws(
    () => archivePeriod(personal(), { throughPeriod: '2026-12', backup, confirmed: true }),
    /Personal/);
  // Group untouched by every cancelled attempt.
  assert.equal(g.archivedThrough, null);
  assert.deepEqual(g.archives, []);
});

test('6. archive and restore: read-only lock, history view, idempotent', () => {
  const g = group();
  const backup = makeArchiveBackup(g, '2026-12');
  const archived = archivePeriod(g, {
    throughPeriod: '2026-12', backup, confirmed: true, now: at(2027, 1, 2), byId: 'rocky',
  });
  assert.equal(archived.archivedThrough, '2026-12');
  assert.equal(archived.archives.length, 1);
  assert.equal(archived.archives[0].backupVerified, true);
  assert.ok(isRecordArchived(archived, archived.expenses[0])); // Nov
  assert.ok(!isRecordArchived(archived, archived.expenses[2])); // Jan stays editable
  const history = archivedRecords(archived);
  assert.equal(history.counts.expenses, 2);
  assert.equal(history.counts.settlements, 1);
  // Archiving the same period again is a no-op (no duplicate entry).
  const again = archivePeriod(archived, {
    throughPeriod: '2026-12', backup, confirmed: true, now: at(2027, 1, 3),
  });
  assert.equal(again, archived);
  // Restore lifts the lock; records identical.
  const restored = restoreArchive(archived, archived.archives[0].id, at(2027, 1, 4));
  assert.equal(restored.archivedThrough, null);
  assert.equal(restored.archives[0].restoredAt, at(2027, 1, 4));
  assert.deepEqual(restored.expenses, g.expenses);
  assert.deepEqual(restored.settlements, g.settlements);
});

test('7. duplicate prevention during restore from archive backup', () => {
  const g = group();
  const backup = makeArchiveBackup(g, '2026-12');
  // Simulate records lost on this phone, then recover from backup.
  const damaged = group({
    expenses: g.expenses.filter((e) => e.id !== 'e-dec'),
    settlements: [],
  });
  const first = restoreFromArchiveBackup(damaged, backup);
  assert.equal(first.added.expenses, 1);
  assert.equal(first.added.settlements, 1);
  assert.equal(first.group.expenses.length, 3);
  // IDs / timestamps / member references preserved exactly.
  const recovered = first.group.expenses.find((e) => e.id === 'e-dec');
  assert.deepEqual(recovered, backup.group.expenses.find((e) => e.id === 'e-dec'));
  // Restoring the same backup again adds nothing.
  const second = restoreFromArchiveBackup(first.group, backup);
  assert.deepEqual(second.added, {
    expenses: 0, settlements: 0, chat: 0, rent: 0, grocery: 0, foodContributions: 0,
  });
  assert.equal(second.group.expenses.length, 3);
  // Wrong group / corrupted backup refuse.
  assert.throws(
    () => restoreFromArchiveBackup(group({ id: 'other' }), backup), /different group/);
  const bad = JSON.parse(JSON.stringify(backup));
  bad.group.settlements[0].amountPaise += 5;
  assert.throws(() => restoreFromArchiveBackup(g, bad), /verification failed/);
});

test('8. financial balance invariance across archive, restore, rollover', () => {
  const g = group();
  const before = balances(g);
  const backup = makeArchiveBackup(g, '2026-12');
  const archived = archivePeriod(g, { throughPeriod: '2026-12', backup, confirmed: true });
  assert.deepEqual(balances(archived), before);
  const restored = restoreArchive(archived, archived.archives[0].id);
  assert.deepEqual(balances(restored), before);
  const { archivedGroup, newGroup } = rolloverGroup(archived, {
    newGroupId: 'g2', code: 'XYZ789', now: at(2027, 1, 2),
  });
  assert.deepEqual(balances(archivedGroup), before); // old balances intact
  assert.deepEqual(balances(newGroup), { rocky: 0, amit: 0, sana: 0 });
  assert.deepEqual(newGroup.members, g.members);
  // Zero-sum still holds (odd paise expense included).
  assert.equal(Object.values(before).reduce((s, v) => s + v, 0),
    90001 + 60000 + 30000 - 3 * (30000 + 20000 + 10000));
});

test('9. historical total invariance: dashboard identical after archiving', () => {
  const g = group();
  const decBefore = monthlyDashboard(g, '2026-12');
  const backup = makeArchiveBackup(g, '2026-12');
  const archived = archivePeriod(g, { throughPeriod: '2026-12', backup, confirmed: true });
  const decAfter = monthlyDashboard(archived, '2026-12');
  assert.equal(decAfter.totalExpensesPaise, decBefore.totalExpensesPaise);
  assert.equal(decAfter.rent.assignedPaise, decBefore.rent.assignedPaise);
  assert.equal(decAfter.food.contributionsPaise, decBefore.food.contributionsPaise);
  assert.deepEqual(decAfter.categories, decBefore.categories);
  assert.deepEqual(decAfter.members, decBefore.members);
});

test('10. personal/group isolation: archive fields stripped, budget untouched', () => {
  const p = personal();
  assert.deepEqual(p.archives, []);
  assert.equal(p.archivedThrough, null);
  assert.equal(p.archivedAt, null);
  assert.throws(() => rolloverGroup(p, { newGroupId: 'x' }), /Personal/);
  assert.throws(() => restoreFromArchiveBackup(p, makeArchiveBackup(group(), '2026-12')),
    /Personal/);
  // Archiving a shared group does not touch the personal budget.
  const g = group();
  archivePeriod(g, {
    throughPeriod: '2026-12', backup: makeArchiveBackup(g, '2026-12'), confirmed: true,
  });
  const status = budgetStatus(p, '2027-01');
  assert.equal(status.budgetPaise, 1000000);
  // Merge never lets archive state onto the personal ledger.
  const merged = mergeGroupRecords(p, { ...p, archives: [{ id: 'a', throughPeriod: '2026-12', archivedAt: 1 }], archivedThrough: '2026-12' });
  assert.deepEqual(merged.archives, []);
  assert.equal(merged.archivedThrough, null);
});

test('11. existing backup/restore compatibility + legacy v1.8.1 data', () => {
  const g = group();
  const archived = archivePeriod(g, {
    throughPeriod: '2026-12', backup: makeArchiveBackup(g, '2026-12'), confirmed: true,
  });
  const state = {
    me: { id: 'rocky', name: 'Rocky' }, settings: {}, settingsUpdatedAt: 1,
    groups: [archived, personal()], activeGroupId: 'g1', deletedGroupIds: [],
  };
  // File backup (Drive) round-trip preserves archive state.
  const restoredFile = parseBackup(makeBackup(state));
  const rg = restoredFile.groups.find((x) => x.id === 'g1');
  assert.equal(rg.archivedThrough, '2026-12');
  assert.equal(rg.archives.length, 1);
  // Account cloud backup round-trip preserves it; personal separate.
  const cloud = makeAccountBackup(state, { uid: 'u1', now: 1000 });
  assert.equal(cloud.state.personal.id, 'p1');
  assert.equal(cloud.state.groups[0].archivedThrough, '2026-12');
  const merged = mergeAccountBackup(
    { me: null, groups: [], settings: {}, deletedGroupIds: [] }, cloud, { uid: 'u1' });
  assert.equal(merged.groups.find((x) => x.id === 'g1').archivedThrough, '2026-12');
  // Legacy group without any archive fields normalizes to defaults.
  const legacy = normalizeGroup({
    id: 'old', name: 'Old', members, expenses: [], settlements: [],
  }, 'rocky');
  assert.deepEqual(legacy.archives, []);
  assert.equal(legacy.archivedThrough, null);
  assert.equal(legacy.archivedAt, null);
});

test('12. offline/failure scenarios: pure local logic, reminders unbroken', () => {
  // Everything above ran with no network/Firebase: archive, verify,
  // restore and rollover are pure local functions (offline-safe).
  const g = group();
  // Settlement reminders still see unpaid balances in an archived
  // period — archiving must not hide money still owed.
  const archived = archivePeriod(g, {
    throughPeriod: '2026-12', backup: makeArchiveBackup(g, '2026-12'), confirmed: true,
  });
  const reminders = settlementReminders(
    [archived], 'rocky', { enabled: true, day: 1, dismissed: {} }, new Date(2027, 0, 1));
  assert.ok(reminders.length > 0);
  // Recurring never backfills into archived months or a frozen group.
  const after = applyRecurringToGroup(archived, new Date(2027, 0, 10));
  assert.ok(!after.expenses.some((e) => e.id === 'rec-r-wifi-2026-12'));
  const { archivedGroup } = rolloverGroup(g, {
    newGroupId: 'g2', code: 'XYZ789', now: at(2027, 1, 2),
  });
  const frozen = applyRecurringToGroup(archivedGroup, new Date(2027, 2, 10));
  assert.deepEqual(frozen.expenses, archivedGroup.expenses);
  assert.equal(frozen.archivedThrough, '2027-01');
  // Rollover recurring carries over without backfilling old months.
  const { newGroup } = rolloverGroup(g, {
    newGroupId: 'g3', code: 'XYZ789', now: at(2027, 1, 2),
  });
  assert.equal(newGroup.recurring[0].lastAdded, '2027-01');
  const feb = applyRecurringToGroup(newGroup, new Date(2027, 1, 10));
  assert.deepEqual(feb.expenses.map((e) => e.id), ['rec-r-wifi-2027-02']);
  // Two-phone archive merge: restore on one phone lifts the lock.
  const entry = archived.archives[0];
  const merged = mergeArchives([entry], [{ ...entry, restoredAt: 999 }]);
  assert.equal(merged.archivedThrough, null);
  const mergedGroup = mergeGroupRecords(archived, restoreArchive(archived, entry.id, 999));
  assert.equal(mergedGroup.archivedThrough, null);
  // Input never mutated.
  const snapshot = JSON.stringify(g);
  archivePeriod(g, {
    throughPeriod: '2026-12', backup: makeArchiveBackup(g, '2026-12'), confirmed: true,
  });
  assert.equal(JSON.stringify(g), snapshot);
});
