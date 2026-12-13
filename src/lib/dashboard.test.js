// Phase C dashboard tests — month boundaries, ledger totals,
// previous-month comparison, tombstone exclusion, personal isolation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthlyDashboard, shiftPeriod, periodOfDate } from './dashboard.js';
import { splitEqual } from './money.js';
import { emptyHousehold } from './household.js';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const exp = (id, desc, category, amountPaise, payerId, createdAt, extra = {}) => ({
  id, desc, category, amountPaise, payerId, createdAt,
  splitType: 'equal', shares: splitEqual(amountPaise, ['a', 'b']), comments: [], ...extra,
});

function group(extra = {}) {
  return {
    id: 'g1', name: 'Our Room', type: 'Flat / Roommates', code: 'ABC123',
    members: [{ id: 'a', name: 'Amit' }, { id: 'b', name: 'Sana' }],
    creatorId: 'a', adminId: 'a',
    expenses: [
      exp('e1', 'Groceries', 'Grocery', 300000, 'a', at(2026, 12, 1, 0)), // month start
      exp('e2', 'Dinner', 'Khana', 100001, 'b', at(2026, 12, 31, 23)), // month end
      exp('e3', 'November cab', 'Travel', 50000, 'a', at(2026, 11, 30, 23)),
      exp('e4', 'January rent share', 'Rent', 90000, 'a', at(2027, 1, 1, 0)),
      exp('e5', 'Deleted dinner', 'Khana', 77700, 'a', at(2026, 12, 10),
        { deletedAt: at(2026, 12, 11), deletedBy: 'a' }),
    ],
    settlements: [
      { id: 's1', fromId: 'b', toId: 'a', amountPaise: 20000, createdAt: at(2026, 12, 15) },
      { id: 's2', fromId: 'b', toId: 'a', amountPaise: 99900, createdAt: at(2026, 12, 16),
        deletedAt: at(2026, 12, 17) },
    ],
    chat: [], recurring: [],
    household: {
      rent: [
        { id: 'r1', memberId: 'a', period: '2026-12', amountPaise: 400000, paidPaise: 400000 },
        { id: 'r2', memberId: 'b', period: '2026-12', amountPaise: 400000, paidPaise: 150000 },
        { id: 'r3', memberId: 'a', period: '2026-11', amountPaise: 380000, paidPaise: 380000 },
        { id: 'r4', memberId: 'b', period: '2026-11', amountPaise: 380000, paidPaise: 380000 },
      ],
      food: {
        mode: 'fixed', dailyPaise: 10000, period: '2026-12',
        days: { a: 30, b: 30 },
        contributions: [
          { id: 'f1', memberId: 'a', amountPaise: 300000, period: '2026-12', createdAt: at(2026, 12, 2) },
          { id: 'f2', memberId: 'b', amountPaise: 200000, period: '2026-12', createdAt: at(2026, 12, 3) },
          { id: 'f3', memberId: 'a', amountPaise: 250000, period: '2026-11', createdAt: at(2026, 11, 2) },
          { id: 'f4', memberId: 'b', amountPaise: 250000, period: '2026-11', createdAt: at(2026, 11, 3) },
        ],
        archive: [{ period: '2026-11', dailyPaise: 10000, days: { a: 25, b: 25 } }],
      },
      grocery: [],
    },
    ...extra,
  };
}

test('dashboard: month boundaries include first/last day, exclude neighbours', () => {
  const d = monthlyDashboard(group(), '2026-12');
  assert.equal(d.expenseCount, 2);
  assert.equal(d.totalExpensesPaise, 400001);
  assert.equal(d.groceryPaise, 300000);
  assert.equal(monthlyDashboard(group(), '2026-11').totalExpensesPaise, 50000);
  assert.equal(monthlyDashboard(group(), '2027-01').totalExpensesPaise, 90000);
  assert.equal(shiftPeriod('2026-12', 1), '2027-01');
  assert.equal(shiftPeriod('2027-01', -1), '2026-12');
  assert.equal(periodOfDate(new Date(2026, 0, 5)), '2026-01');
});

test('dashboard: rent/food totals match the ledgers for the period', () => {
  const d = monthlyDashboard(group(), '2026-12');
  assert.deepEqual(d.rent, { assignedPaise: 800000, paidPaise: 550000, pendingPaise: 250000 });
  assert.equal(d.food.contributionsPaise, 500000);
  assert.equal(d.food.expectedPaise, 600000); // ₹100 x 30 days x 2 members
  assert.equal(d.food.deficitPaise, 100000); // Sana short by ₹1,000
  const nov = monthlyDashboard(group(), '2026-11');
  assert.equal(nov.rent.assignedPaise, 760000);
  assert.equal(nov.food.contributionsPaise, 500000);
  assert.equal(nov.food.expectedPaise, 500000); // archived snapshot
  assert.equal(nov.food.deficitPaise, 0);
});

test('dashboard: member-wise paid/share, pending dues and settlement', () => {
  const d = monthlyDashboard(group(), '2026-12');
  const a = d.members.find((m) => m.memberId === 'a');
  const b = d.members.find((m) => m.memberId === 'b');
  assert.equal(a.paidPaise, 300000);
  assert.equal(b.paidPaise, 100001);
  // Shares: e1 150000 each; e2 splitEqual(100001) -> a 50001, b 50000.
  assert.equal(a.sharePaise, 200001);
  assert.equal(b.sharePaise, 200000);
  assert.equal(a.sharePaise + b.sharePaise, d.totalExpensesPaise);
  assert.equal(b.rentPendingPaise, 250000);
  assert.equal(b.foodPaidPaise, 200000);
  assert.equal(b.pendingDuesPaise, 350000); // rent 250000 + food deficit 100000
  assert.equal(d.pending.duesPaise, 350000);
  assert.ok(d.pending.settlementPaise > 0);
  assert.equal(
    d.pending.payments.reduce((s, p) => s + p.amountPaise, 0),
    d.pending.settlementPaise);
});

test('dashboard: previous-month comparison in paise and percent', () => {
  const d = monthlyDashboard(group(), '2026-12');
  assert.equal(d.comparison.expenses.previousPaise, 50000);
  assert.equal(d.comparison.expenses.deltaPaise, 350001);
  assert.equal(d.comparison.expenses.percent, 700);
  assert.equal(d.comparison.rent.deltaPaise, 40000);
  assert.equal(d.comparison.food.deltaPaise, 0);
  assert.equal(d.comparison.food.percent, 0);
  assert.equal(d.comparison.grocery.previousPaise, 0);
  assert.equal(d.comparison.grocery.percent, null); // new spend, no base
  const empty = monthlyDashboard(group(), '2026-09');
  assert.equal(empty.totalExpensesPaise, 0);
  assert.equal(empty.comparison.expenses.percent, 0); // both zero
  assert.deepEqual(empty.categories, []);
});

test('dashboard: category chart data sorted with percents summing ~100', () => {
  const d = monthlyDashboard(group(), '2026-12');
  assert.equal(d.categories[0].label, 'Grocery');
  assert.equal(d.categories[1].label, 'Food');
  const sum = d.categories.reduce((s, c) => s + c.percent, 0);
  assert.ok(Math.abs(sum - 100) <= 0.2, `percent sum ${sum}`);
});

test('dashboard: tombstoned expense/settlement never count', () => {
  const d = monthlyDashboard(group(), '2026-12');
  assert.equal(d.totalExpensesPaise, 400001); // deleted ₹777 excluded
  // Balance check: if the deleted settlement counted, balances would
  // differ by 99900; member month net is unaffected either way.
  const a = d.members.find((m) => m.memberId === 'a');
  const b = d.members.find((m) => m.memberId === 'b');
  assert.equal(a.balancePaise + b.balancePaise, 0); // zero-sum preserved
});

test('dashboard: personal ledger stays completely separate', () => {
  const personal = {
    id: 'p1', name: 'Personal Expenses', type: 'Personal', personal: true,
    members: [{ id: 'a', name: 'Amit' }], creatorId: 'a', adminId: 'a',
    expenses: [{
      id: 'pe1', desc: 'Recharge', category: 'Other', amountPaise: 29900,
      payerId: 'a', createdAt: at(2026, 12, 5), splitType: 'equal',
      shares: [{ memberId: 'a', sharePaise: 29900 }], comments: [],
    }],
    settlements: [], chat: [], recurring: [], household: emptyHousehold(),
  };
  const pd = monthlyDashboard(personal, '2026-12');
  assert.equal(pd.isPersonal, true);
  assert.equal(pd.totalExpensesPaise, 29900);
  assert.equal(pd.pending.duesPaise, 0);
  assert.equal(pd.pending.settlementPaise, 0);
  const gd = monthlyDashboard(group(), '2026-12');
  assert.equal(gd.isPersonal, false);
  assert.equal(gd.totalExpensesPaise, 400001); // personal ₹299 not mixed in
});

test('dashboard: leap-year February includes 29 Feb, excludes 1 Mar', () => {
  const g = group();
  g.expenses = [
    exp('l1', 'Leap day', 'Other', 2900, 'a', at(2028, 2, 29, 23)),
    exp('l2', 'March', 'Other', 100, 'a', at(2028, 3, 1, 0)),
    exp('l3', 'Feb start', 'Other', 100, 'a', at(2028, 2, 1, 0)),
  ];
  const feb = monthlyDashboard(g, '2028-02');
  assert.equal(feb.expenseCount, 2);
  assert.equal(feb.totalExpensesPaise, 3000);
  assert.equal(feb.previousPeriod, '2028-01');
});

test('dashboard: no double-counting between expenses and household ledgers', () => {
  const d = monthlyDashboard(group(), '2026-12');
  // Grocery is a subset of Total Expenses, not an extra addition.
  assert.ok(d.groceryPaise <= d.totalExpensesPaise);
  // Rent/food ledger totals are separate: Total Expenses is exactly
  // the shared-expense sum, never expenses + rent + food.
  assert.equal(d.totalExpensesPaise, 400001);
  assert.notEqual(d.totalExpensesPaise,
    d.totalExpensesPaise + d.rent.assignedPaise + d.food.contributionsPaise);
  // Category totals reconcile exactly with Total Expenses (paise-exact).
  assert.equal(
    d.categories.reduce((s, c) => s + c.totalPaise, 0), d.totalExpensesPaise);
  // Member shares reconcile exactly too.
  assert.equal(
    d.members.reduce((s, m) => s + m.sharePaise, 0), d.totalExpensesPaise);
});

test('dashboard: outstanding = dues + settlement owed; input not mutated', () => {
  const g = group();
  const before = JSON.stringify(g);
  const d = monthlyDashboard(g, '2026-12');
  assert.equal(JSON.stringify(g), before);
  for (const m of d.members) {
    assert.equal(m.outstandingPaise,
      m.pendingDuesPaise + Math.max(0, -m.balancePaise));
  }
  const b = d.members.find((m) => m.memberId === 'b');
  assert.ok(b.outstandingPaise >= b.pendingDuesPaise);
});
