// Phase G final regression — end-to-end workflows across modules:
// splits/treat/settlements/UPI-QR, dashboard+budget+reminders+archive
// together, realistic account backup/restore, v1.8.1 compatibility.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import QRCode from 'qrcode';
import {
  splitEqual, splitExact, splitPercent, splitItems, computeBalances,
  simplifyDebts, upiLink, expensesToCsv,
} from './money.js';
import { monthlyDashboard } from './dashboard.js';
import { budgetStatus, setMonthlyBudget } from './budget.js';
import { settlementReminders } from './reminders.js';
import { makeArchiveBackup, verifyArchiveBackup, archivePeriod, storageStatus } from './storage.js';
import { makeAccountBackup, parseAccountBackup, mergeAccountBackup } from './backup.js';
import { mergeGroupRecords, insertRecordOnce, findNearDuplicateExpense } from './merge.js';
import { normalizeGroup } from './household.js';

const at = (y, m, d) => new Date(y, m - 1, d, 12).getTime();
const members = [{ id: 'a', name: 'Amit' }, { id: 'b', name: 'Sana' }, { id: 'c', name: 'Kabir' }];

function sharedGroup() {
  return normalizeGroup({
    id: 'g1', name: 'Our Room', code: 'ABC123', members,
    creatorId: 'a', adminId: 'a', memberUids: ['ua'],
    expenses: [
      { id: 'e1', desc: 'Groceries', category: 'Grocery', amountPaise: 90001, payerId: 'a',
        createdAt: at(2026, 12, 5), splitType: 'equal', shares: splitEqual(90001, ['a', 'b', 'c']), comments: [] },
      { id: 'e2', desc: 'Dinner treat', category: 'Khana', amountPaise: 60000, payerId: 'b',
        createdAt: at(2026, 12, 6), splitType: 'treat',
        shares: [{ memberId: 'b', sharePaise: 60000 }], comments: [] },
      { id: 'e3', desc: 'Cab', category: 'Travel', amountPaise: 30000, payerId: 'c',
        createdAt: at(2026, 12, 7), splitType: 'percent',
        shares: splitPercent(30000, [{ memberId: 'a', percent: 50 }, { memberId: 'b', percent: 50 }]), comments: [] },
    ],
    settlements: [{ id: 's1', fromId: 'b', toId: 'a', amountPaise: 10000, createdAt: at(2026, 12, 10) }],
    chat: [{ id: 'm1', memberId: 'a', text: 'hi', createdAt: at(2026, 12, 5) }],
    recurring: [],
    household: { rent: [], food: { mode: 'ondemand', contributions: [] }, grocery: [] },
  });
}

test('G1 all split types + My Treat keep zero-sum; full settlement clears', () => {
  const g = sharedGroup();
  assert.equal(splitExact(1000, [{ memberId: 'a', sharePaise: 600 }, { memberId: 'b', sharePaise: 400 }])
    .reduce((s, x) => s + x.sharePaise, 0), 1000);
  const items = splitItems([{ name: 'Rice', amountPaise: 5000, memberIds: ['a', 'b'] }]);
  assert.equal(items.totalPaise, 5000);
  const bal = computeBalances(['a', 'b', 'c'], g.expenses, g.settlements);
  assert.equal(Object.values(bal).reduce((s, v) => s + v, 0), 0);
  // My Treat: payer bears all, others owe nothing for e2.
  const treatOnly = computeBalances(['a', 'b', 'c'], [g.expenses[1]], []);
  assert.deepEqual(treatOnly, { a: 0, b: 0, c: 0 });
  const debts = simplifyDebts(bal);
  const settled = debts.map((d, i) => ({ id: `pay${i}`, ...d, createdAt: at(2026, 12, 20) }));
  const after = computeBalances(['a', 'b', 'c'], g.expenses, [...g.settlements, ...settled]);
  assert.deepEqual(after, { a: 0, b: 0, c: 0 });
});

test('G2 UPI link is QR-encodable with exact amount', async () => {
  const link = upiLink({ upiId: 'amit@okhdfc', name: 'Amit Kumar', amountPaise: 12345, note: 'RoomMate settle' });
  assert.ok(link.startsWith('upi://pay?'));
  assert.ok(link.includes('am=123.45') && link.includes('cu=INR'));
  const svg = await QRCode.toString(link, { type: 'svg' });
  assert.ok(svg.includes('<svg'));
});

test('G3 concurrent edits merge, duplicate guard, near-duplicate warns only', () => {
  const base = sharedGroup();
  const phone1 = structuredClone(base);
  phone1.expenses.push({ id: 'x1', desc: 'Milk', category: 'Grocery', amountPaise: 6000, payerId: 'a',
    createdAt: at(2026, 12, 8), shares: splitEqual(6000, ['a', 'b']), comments: [] });
  const phone2 = structuredClone(base);
  phone2.expenses.push({ id: 'x2', desc: 'Eggs', category: 'Grocery', amountPaise: 9000, payerId: 'b',
    createdAt: at(2026, 12, 8), shares: splitEqual(9000, ['a', 'b']), comments: [] });
  const merged = mergeGroupRecords(phone1, phone2);
  assert.ok(merged.expenses.some((e) => e.id === 'x1') && merged.expenses.some((e) => e.id === 'x2'));
  const once = insertRecordOnce(merged.expenses, merged.expenses[0]);
  assert.equal(once.length, merged.expenses.length);
  const dup = findNearDuplicateExpense(merged.expenses,
    { desc: 'Milk', amountPaise: 6000, payerId: 'a', createdAt: at(2026, 12, 8) + 60000 });
  assert.ok(dup); // warning source; UI lets user add anyway
});

test('G4 dashboard + reminders agree; personal budget never leaks in', () => {
  const g = sharedGroup();
  const personal = normalizeGroup({
    id: 'p1', name: 'Personal', personal: true, members: [{ id: 'a', name: 'Amit' }],
    expenses: [{ id: 'pe1', desc: 'Shoes', category: 'Other', amountPaise: 200000, payerId: 'a',
      createdAt: at(2026, 12, 3), shares: [{ memberId: 'a', sharePaise: 200000 }], comments: [] }],
    settlements: [], chat: [], recurring: [],
    household: { rent: [], food: { mode: 'ondemand', contributions: [] }, grocery: [] },
  });
  const withBudget = setMonthlyBudget(personal, 250000, new Date(2026, 11, 1));
  assert.equal(budgetStatus(withBudget, '2026-12').level, 'warning'); // 80%
  const dash = monthlyDashboard(g, '2026-12');
  assert.equal(dash.totalExpensesPaise, 90001 + 60000 + 30000);
  const reminders = settlementReminders([g, withBudget], 'a', undefined, new Date(2027, 0, 1));
  assert.ok(reminders.length > 0 && reminders.every((r) => r.groupId === 'g1'));
});

test('G5 archive keeps balances + dashboard totals identical', () => {
  const g = sharedGroup();
  const beforeBal = computeBalances(['a', 'b', 'c'], g.expenses, g.settlements);
  const beforeDash = monthlyDashboard(g, '2026-12').totalExpensesPaise;
  const backup = makeArchiveBackup(g, '2026-12');
  assert.equal(verifyArchiveBackup(backup, g).ok, true);
  const archived = archivePeriod(g, { throughPeriod: '2026-12', backup, confirmed: true });
  assert.deepEqual(computeBalances(['a', 'b', 'c'], archived.expenses, archived.settlements), beforeBal);
  assert.equal(monthlyDashboard(archived, '2026-12').totalExpensesPaise, beforeDash);
  assert.equal(storageStatus(g).level, 'ok');
});

test('G6 realistic account backup restores on empty phone, personal separate', () => {
  const g = sharedGroup();
  const personal = normalizeGroup({
    id: 'p1', name: 'Personal', personal: true, members: [{ id: 'a', name: 'Amit' }],
    expenses: [{ id: 'pe1', desc: 'Book', category: 'Other', amountPaise: 45000, payerId: 'a',
      createdAt: at(2026, 12, 2), shares: [{ memberId: 'a', sharePaise: 45000 }], comments: [] }],
    settlements: [], chat: [], recurring: [],
    household: { rent: [], food: { mode: 'ondemand', contributions: [] }, grocery: [] },
  });
  const state = { groups: [g, personal], settings: { theme: 'dark' }, profile: { name: 'Amit' } };
  const doc = makeAccountBackup(state, { uid: 'ua', email: 'a@example.com', appVersion: '1.9.0' });
  const parsed = parseAccountBackup(doc);
  const restored = mergeAccountBackup({ groups: [], settings: {}, profile: {} }, parsed, { uid: 'ua' });
  assert.equal(restored.groups.length, 2);
  assert.equal(restored.groups.find((x) => x.id === 'g1').expenses.length, 3);
  assert.equal(restored.groups.find((x) => x.personal).expenses[0].amountPaise, 45000);
});

test('G7 v1.8.1 legacy group (no new fields) normalizes and calculates', () => {
  const legacy = normalizeGroup({
    id: 'old', name: 'Old Room', members: [{ id: 'a', name: 'Amit' }, { id: 'b', name: 'Sana' }],
    expenses: [{ id: 'e1', desc: 'Rent share', category: 'Rent', amountPaise: 500000, payerId: 'a',
      createdAt: at(2026, 11, 1), shares: splitEqual(500000, ['a', 'b']) }],
    settlements: [],
  });
  assert.equal(legacy.revision, 0);
  assert.deepEqual(computeBalances(['a', 'b'], legacy.expenses, []), { a: 250000, b: -250000 });
  assert.ok(expensesToCsv(legacy.expenses, (id) => id).includes('Rent share'));
});
