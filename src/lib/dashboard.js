// RoomMate monthly financial dashboard — pure calculations, integer
// paise, read-only. One group at a time: a shared group's dashboard
// never includes Personal Expenses and the personal dashboard never
// includes group money (personal isolation is tested).
import { computeBalances, simplifyDebts, categoryTotals } from './money.js';
import {
  normalizeGroup, isValidPeriod, rentPending, foodSummary,
  pendingDues, categoryLabel, memberName, isPersonalGroup,
} from './household.js';

export function periodOfDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function shiftPeriod(period, delta) {
  if (!isValidPeriod(period)) return periodOfDate();
  const [y, m] = period.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return periodOfDate(d);
}

export function periodLabel(period) {
  if (!isValidPeriod(period)) return period ?? '';
  const [y, m] = period.split('-').map(Number);
  return new Date(y, m - 1, 1)
    .toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}

// Local-calendar month window [start, end) for expense timestamps.
function monthWindow(period) {
  const [y, m] = period.split('-').map(Number);
  return [new Date(y, m - 1, 1).getTime(), new Date(y, m, 1).getTime()];
}

const inPeriod = (createdAt, [start, end]) =>
  Number.isFinite(createdAt) && createdAt >= start && createdAt < end;

function delta(currentPaise, previousPaise) {
  const deltaPaise = currentPaise - previousPaise;
  return {
    currentPaise,
    previousPaise,
    deltaPaise,
    // null percent = previous month was zero (UI shows "new");
    // both zero is a genuine 0% change.
    percent: previousPaise === 0
      ? (currentPaise === 0 ? 0 : null)
      : Math.round((deltaPaise / previousPaise) * 1000) / 10,
  };
}

// Core totals for one period (also used for the previous month).
function periodTotals(g, period) {
  const window = monthWindow(period);
  const expenses = g.expenses.filter((e) => !e.deletedAt && inPeriod(e.createdAt, window));
  const rentEntries = g.household.rent.filter((e) => e.period === period);
  const foodContributions = g.household.food.contributions
    .filter((c) => (c.period ?? g.household.food.period) === period);
  return {
    expenses,
    expensesPaise: expenses.reduce((s, e) => s + e.amountPaise, 0),
    rentAssignedPaise: rentEntries.reduce((s, e) => s + (e.amountPaise ?? 0), 0),
    rentPaidPaise: rentEntries.reduce(
      (s, e) => s + Math.min(e.paidPaise ?? 0, e.amountPaise ?? 0), 0),
    rentPendingPaise: rentEntries.reduce((s, e) => s + rentPending(e), 0),
    foodContributionsPaise: foodContributions
      .reduce((s, c) => s + (c.amountPaise ?? 0), 0),
    groceryPaise: expenses
      .filter((e) => e.category === 'Grocery')
      .reduce((s, e) => s + e.amountPaise, 0),
  };
}

// monthlyDashboard(group, 'YYYY-MM') -> everything the Analytics
// dashboard renders. Tombstoned records never count. Pending dues
// and settlement payments are current outstanding amounts (all
// periods), matching the Home pending-dues card.
export function monthlyDashboard(group, period = periodOfDate()) {
  const g = normalizeGroup(group);
  const safePeriod = isValidPeriod(period) ? period : periodOfDate();
  const previousPeriod = shiftPeriod(safePeriod, -1);
  const cur = periodTotals(g, safePeriod);
  const prev = periodTotals(g, previousPeriod);
  const memberIds = g.members.map((m) => m.id);

  // Food expected/deficit for the selected period, from the archived
  // snapshot when the period is an old one (same source as dues).
  const food = g.household.food;
  const foodConfig = food.period === safePeriod
    ? { period: food.period, dailyPaise: food.dailyPaise, days: food.days }
    : (food.archive ?? []).find((a) => a.period === safePeriod) ?? null;
  const foodRows = foodConfig ? foodSummary(food, memberIds, foodConfig) : {};
  const foodExpectedPaise = Object.values(foodRows)
    .reduce((s, r) => s + r.expected, 0);
  const foodDeficitPaise = Object.values(foodRows)
    .reduce((s, r) => s + Math.max(0, -r.balance), 0);

  const balances = computeBalances(memberIds, g.expenses, g.settlements);
  const dues = pendingDues(g);
  const payments = simplifyDebts(balances);

  const members = g.members.map((m) => {
    const paidPaise = cur.expenses
      .filter((e) => e.payerId === m.id)
      .reduce((s, e) => s + e.amountPaise, 0);
    const sharePaise = cur.expenses.reduce(
      (s, e) => s + (e.shares.find((sh) => sh.memberId === m.id)?.sharePaise ?? 0), 0);
    const rentEntries = g.household.rent
      .filter((e) => e.period === safePeriod && e.memberId === m.id);
    return {
      memberId: m.id,
      name: m.name,
      paidPaise,
      sharePaise,
      monthNetPaise: paidPaise - sharePaise,
      balancePaise: balances[m.id] ?? 0,
      rentAssignedPaise: rentEntries.reduce((s, e) => s + (e.amountPaise ?? 0), 0),
      rentPaidPaise: rentEntries.reduce(
        (s, e) => s + Math.min(e.paidPaise ?? 0, e.amountPaise ?? 0), 0),
      rentPendingPaise: rentEntries.reduce((s, e) => s + rentPending(e), 0),
      foodPaidPaise: foodRows[m.id]?.paid ?? g.household.food.contributions
        .filter((c) => c.memberId === m.id
          && (c.period ?? food.period) === safePeriod)
        .reduce((s, c) => s + (c.amountPaise ?? 0), 0),
      foodExpectedPaise: foodRows[m.id]?.expected ?? 0,
      pendingDuesPaise: dues
        .filter((d) => d.memberId === m.id)
        .reduce((s, d) => s + d.amountPaise, 0),
      // Outstanding = household dues + settlement amount owed.
      // Separate ledgers, so adding them is not double-counting.
      outstandingPaise: dues
        .filter((d) => d.memberId === m.id)
        .reduce((s, d) => s + d.amountPaise, 0)
        + Math.max(0, -(balances[m.id] ?? 0)),
    };
  }).sort((a, b) => b.sharePaise - a.sharePaise || b.paidPaise - a.paidPaise);

  const categories = categoryTotals(cur.expenses).map((c) => ({
    ...c,
    label: categoryLabel(c.category),
    percent: cur.expensesPaise === 0
      ? 0 : Math.round((c.totalPaise / cur.expensesPaise) * 1000) / 10,
  }));

  return {
    period: safePeriod,
    periodLabel: periodLabel(safePeriod),
    previousPeriod,
    previousPeriodLabel: periodLabel(previousPeriod),
    isPersonal: isPersonalGroup(g),
    expenseCount: cur.expenses.length,
    totalExpensesPaise: cur.expensesPaise,
    rent: {
      assignedPaise: cur.rentAssignedPaise,
      paidPaise: cur.rentPaidPaise,
      pendingPaise: cur.rentPendingPaise,
    },
    food: {
      contributionsPaise: cur.foodContributionsPaise,
      expectedPaise: foodExpectedPaise,
      deficitPaise: foodDeficitPaise,
      mode: food.mode,
    },
    groceryPaise: cur.groceryPaise,
    categories,
    members,
    pending: {
      dues: dues.map((d) => ({ ...d, memberName: memberName(g, d.memberId) })),
      duesPaise: dues.reduce((s, d) => s + d.amountPaise, 0),
      payments: payments.map((p) => ({
        ...p, fromName: memberName(g, p.fromId), toName: memberName(g, p.toId),
      })),
      settlementPaise: payments.reduce((s, p) => s + p.amountPaise, 0),
    },
    comparison: {
      expenses: delta(cur.expensesPaise, prev.expensesPaise),
      rent: delta(cur.rentAssignedPaise, prev.rentAssignedPaise),
      food: delta(cur.foodContributionsPaise, prev.foodContributionsPaise),
      grocery: delta(cur.groceryPaise, prev.groceryPaise),
    },
  };
}
