// Phase E personal budget tests — thresholds, paise exactness,
// rollover/history preservation, backup/restore, strict isolation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  budgetStatus, budgetLevel, setMonthlyBudget, setCategoryBudget,
  rolloverBudget, normalizeBudget, mergeBudgets,
} from './budget.js';
import { normalizeGroup, homeTotals, emptyHousehold } from './household.js';
import { makeAccountBackup, mergeAccountBackup, parseAccountBackup } from './backup.js';
import { monthlyDashboard } from './dashboard.js';
import { splitEqual } from './money.js';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const exp = (id, category, amountPaise, createdAt, extra = {}) => ({
  id, desc: id, category, amountPaise, payerId: 'me', createdAt,
  splitType: 'equal', shares: splitEqual(amountPaise, ['me']), comments: [], ...extra,
});
const personal = (extra = {}) => ({
  id: 'p1', name: 'Personal Expenses', type: 'Personal', personal: true,
  members: [{ id: 'me', name: 'Rocky' }], creatorId: 'me', adminId: 'me',
  expenses: [], settlements: [], chat: [], recurring: [],
  household: emptyHousehold(), ...extra,
});
const DEC = new Date(2026, 11, 15); // 15 Dec 2026

test('budget: 75% amber and 100% red thresholds are paise-exact', () => {
  assert.equal(budgetLevel(74999, 100000), 'normal');
  assert.equal(budgetLevel(75000, 100000), 'warning'); // exactly 75%
  assert.equal(budgetLevel(99999, 100000), 'warning');
  assert.equal(budgetLevel(100000, 100000), 'exceeded'); // exactly 100%
  assert.equal(budgetLevel(100001, 100000), 'exceeded');
  assert.equal(budgetLevel(5000, 0), 'none');
  // Odd paise: 3/4 of 100001 is 75000.75 -> 75000 normal, 75001 warning.
  assert.equal(budgetLevel(75000, 100001), 'normal');
  assert.equal(budgetLevel(75001, 100001), 'warning');
});

test('budget: overall status, remaining and percent (odd paise)', () => {
  let p = personal({ expenses: [
    exp('e1', 'Khana', 123456, at(2026, 12, 2)),
    exp('e2', 'Travel', 76543, at(2026, 12, 20)),
    exp('e3', 'Khana', 999999, at(2026, 11, 30)), // other month
    exp('e4', 'Other', 55555, at(2026, 12, 10), { deletedAt: at(2026, 12, 11) }),
  ] });
  p = setMonthlyBudget(p, 200001, DEC);
  const s = budgetStatus(p, '2026-12', DEC);
  assert.equal(s.spentPaise, 199999);
  assert.equal(s.remainingPaise, 2);
  assert.equal(s.percent, 100); // 99.999% rounds to 100.0 for display…
  assert.equal(s.level, 'warning'); // …but level uses exact paise
  assert.equal(s.expenseCount, 2);
});

test('budget: category budgets are independent (set/edit/remove)', () => {
  let p = personal({ expenses: [
    exp('e1', 'Khana', 80000, at(2026, 12, 2)),
    exp('e2', 'Grocery', 30000, at(2026, 12, 3)),
  ] });
  p = setCategoryBudget(p, 'Khana', 100000, DEC);
  p = setCategoryBudget(p, 'Grocery', 20000, DEC);
  let s = budgetStatus(p, '2026-12', DEC);
  const food = s.categories.find((c) => c.id === 'Khana');
  const grocery = s.categories.find((c) => c.id === 'Grocery');
  assert.equal(food.level, 'warning'); // 80%
  assert.equal(food.remainingPaise, 20000);
  assert.equal(grocery.level, 'exceeded'); // 150%
  assert.equal(s.hasBudget, false); // no overall budget set
  assert.equal(s.hasAnyBudget, true);
  // Removing one category leaves the other untouched.
  p = setCategoryBudget(p, 'Khana', 0, DEC);
  s = budgetStatus(p, '2026-12', DEC);
  assert.equal(s.categories.find((c) => c.id === 'Khana').level, 'none');
  assert.equal(s.categories.find((c) => c.id === 'Grocery').budgetPaise, 20000);
  // Unknown category ids are refused.
  assert.equal(setCategoryBudget(p, 'Nope', 100, DEC), p);
});

test('budget: empty month and missing budget are safe', () => {
  const s = budgetStatus(personal(), '2026-12', DEC);
  assert.equal(s.spentPaise, 0);
  assert.equal(s.percent, null);
  assert.equal(s.level, 'none');
  assert.equal(s.categories.length, 6);
  // Legacy personal ledger with no budget field at all.
  const legacy = budgetStatus(personal({ expenses: [exp('e1', 'Rent', 500000, at(2026, 12, 1))] }), '2026-12', DEC);
  assert.equal(legacy.spentPaise, 500000);
  assert.equal(legacy.hasAnyBudget, false);
  assert.deepEqual(normalizeBudget(undefined).history, []);
  assert.deepEqual(normalizeBudget({ monthlyPaise: -5, categories: { Khana: 'x' } }).categories, {});
});

test('budget: rollover snapshots finished months, limits carry forward', () => {
  let p = personal({ expenses: [
    exp('e1', 'Khana', 90000, at(2026, 12, 5)),
    exp('e2', 'Khana', 10000, at(2027, 2, 5)),
  ] });
  p = setMonthlyBudget(p, 100000, DEC);
  p = setCategoryBudget(p, 'Khana', 60000, DEC);
  // App not opened in January; opened 10 Feb 2027.
  const feb = new Date(2027, 1, 10);
  const rolled = rolloverBudget(p, feb);
  assert.deepEqual(rolled.budget.history.map((h) => h.period), ['2026-12', '2027-01']);
  assert.equal(rolled.budget.monthlyPaise, 100000); // rolled over
  assert.equal(rolled.budget.activePeriod, '2027-02');
  const s = budgetStatus(rolled, '2027-02', feb);
  assert.equal(s.source, 'current');
  assert.equal(s.spentPaise, 10000);
  // History shows December actuals vs the budget that applied then.
  const dec = s.history.find((h) => h.period === '2026-12');
  assert.equal(dec.budgetPaise, 100000);
  assert.equal(dec.spentPaise, 90000);
  assert.equal(dec.percent, 90);
  assert.equal(dec.categories.find((c) => c.id === 'Khana').level, 'exceeded');
  // Rollover is idempotent within the same month.
  assert.equal(rolloverBudget(rolled, feb), rolled);
});

test('budget: history is never overwritten by later edits', () => {
  let p = setMonthlyBudget(personal(), 100000, DEC);
  const jan = new Date(2027, 0, 5);
  // Editing in January first snapshots December at the OLD budget.
  p = setMonthlyBudget(p, 150000, jan);
  assert.equal(p.budget.history.length, 1);
  assert.equal(p.budget.history[0].monthlyPaise, 100000);
  assert.equal(budgetStatus(p, '2026-12', jan).budgetPaise, 100000);
  assert.equal(budgetStatus(p, '2027-01', jan).budgetPaise, 150000);
  // Removing the budget later still preserves history.
  p = setMonthlyBudget(p, 0, new Date(2027, 1, 5));
  assert.deepEqual(p.budget.history.map((h) => [h.period, h.monthlyPaise]),
    [['2026-12', 100000], ['2027-01', 150000]]);
});

test('budget: strict personal/group isolation', () => {
  const shared = {
    id: 'g1', name: 'Our Room', type: 'Flat / Roommates', personal: false,
    members: [{ id: 'me', name: 'Rocky' }, { id: 'b', name: 'Sana' }],
    creatorId: 'me', adminId: 'me',
    expenses: [exp('g-e1', 'Grocery', 200000, at(2026, 12, 3))],
    settlements: [], chat: [], recurring: [], household: emptyHousehold(),
    budget: { monthlyPaise: 999999, categories: { Khana: 1 }, history: [] },
  };
  // normalizeGroup strips a budget from a shared group.
  assert.equal(normalizeGroup(shared).budget, undefined);
  // budgetStatus refuses shared groups; setters return them untouched.
  assert.equal(budgetStatus(shared, '2026-12', DEC).isPersonal, false);
  assert.equal(budgetStatus(shared, '2026-12', DEC).budgetPaise, 0);
  assert.equal(setMonthlyBudget(shared, 100, DEC), shared);
  // Group dashboard + home totals never include personal budget/spending.
  let p = personal({ expenses: [exp('p-e1', 'Khana', 70000, at(2026, 12, 4))] });
  p = setMonthlyBudget(p, 100000, DEC);
  const dash = monthlyDashboard(normalizeGroup(shared), '2026-12');
  assert.equal(dash.totalExpensesPaise, 200000);
  const totals = homeTotals([normalizeGroup(shared), normalizeGroup(p)], 'me', DEC);
  assert.equal(totals.monthSpending, 200000); // shared share only (solo share in group)
  assert.equal(totals.personalMonthSpent, 70000); // reported separately
});

test('budget: backup/restore keeps budget separate and intact', () => {
  let p = personal({ expenses: [exp('e1', 'Travel', 45000, at(2026, 12, 6))] });
  p = setMonthlyBudget(p, 120000, DEC);
  p = setCategoryBudget(p, 'Travel', 50000, DEC);
  p = rolloverBudget(p, new Date(2027, 0, 3));
  const shared = normalizeGroup({
    id: 'g1', name: 'Our Room', type: 'Flat / Roommates',
    members: [{ id: 'me', name: 'Rocky' }], creatorId: 'me', adminId: 'me',
    expenses: [], settlements: [], chat: [], recurring: [], household: emptyHousehold(),
  });
  const state = { me: { id: 'me', name: 'Rocky' }, groups: [shared, p], settings: {} };
  const backup = makeAccountBackup(state, { uid: 'u1', now: 1000 });
  // Budget travels only in the separate personal field.
  assert.equal(backup.state.groups[0].budget, undefined);
  assert.equal(backup.state.personal.budget.monthlyPaise, 120000);
  assert.equal(backup.state.personal.budget.history.length, 1);
  // Restore onto an empty phone.
  const restored = mergeAccountBackup({ me: null, groups: [] },
    parseAccountBackup(JSON.parse(JSON.stringify(backup))), { uid: 'u1' });
  const rp = restored.groups.find((g) => g.personal);
  assert.equal(rp.budget.monthlyPaise, 120000);
  assert.equal(rp.budget.categories.Travel, 50000);
  assert.equal(rp.budget.history[0].period, '2026-12');
  assert.equal(restored.groups.find((g) => !g.personal).budget, undefined);
});

test('budget: two-phone merge — newer settings, history union', () => {
  let a = setMonthlyBudget(personal(), 100000, DEC);
  a = rolloverBudget(a, new Date(2027, 0, 2)); // history: Dec @100000
  let b = setMonthlyBudget(personal(), 80000, new Date(2026, 11, 20));
  b = rolloverBudget(b, new Date(2027, 0, 2)); // history: Dec @80000 (later close)
  const merged = mergeBudgets(a.budget, b.budget);
  // Settings: b edited later (20 Dec) wins.
  assert.equal(merged.monthlyPaise, 80000);
  // History: one Dec entry, earliest snapshot preserved, never overwritten.
  assert.equal(merged.history.length, 1);
  assert.equal(merged.history[0].monthlyPaise, 100000);
});

test('budget: input data is not mutated', () => {
  const p = personal({ expenses: [exp('e1', 'Khana', 1000, at(2026, 12, 1))] });
  const snapshot = JSON.stringify(p);
  budgetStatus(p, '2026-12', DEC);
  setMonthlyBudget(p, 5000, DEC);
  rolloverBudget(p, new Date(2027, 2, 1));
  assert.equal(JSON.stringify(p), snapshot);
});
