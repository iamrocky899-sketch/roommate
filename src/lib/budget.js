// RoomMate Personal Expense Budget (Phase E) — pure functions,
// integer paise, no mutation of input data.
//
// STRICT SEPARATION: a budget belongs only to the Personal Expenses
// ledger (personal: true). Every function here ignores / refuses
// shared groups, so personal budget data can never appear in group
// summaries, roommate balances, or another member's view. It travels
// with the personal ledger in the separate account-backup field.
//
// Data shape (on the personal group object):
//   budget = {
//     monthlyPaise: 0,              // overall monthly limit, 0 = not set
//     categories: { Khana: paise }, // per-category limits, set ones only
//     history: [{ period, monthlyPaise, categories, closedAt }],
//     activePeriod: 'YYYY-MM',      // month current settings apply to
//     updatedAt: ms,                // last settings edit (merge key)
//   }
// History entries snapshot the BUDGET that applied to a finished
// month and are never overwritten. Actual spending for a history
// month is computed live from expenses, so it stays paise-exact even
// if a backdated expense is added later. At month change the budget
// rolls over: finished months are snapshotted into history and the
// same limits keep applying to the new month until edited.
import { categoryTotals } from './money.js';

// Category ids are stable in saved data; labels are English only
// (same ids/labels as household.js CATEGORY_LABELS).
export const BUDGET_CATEGORIES = [
  { id: 'Khana', label: 'Food' }, { id: 'Grocery', label: 'Grocery' },
  { id: 'Rent', label: 'Rent' }, { id: 'Bijli', label: 'Electricity' },
  { id: 'Travel', label: 'Travel' }, { id: 'Other', label: 'Other' },
];
const CATEGORY_IDS = new Set(BUDGET_CATEGORIES.map((c) => c.id));

const isValidPeriod = (p) => /^\d{4}-(0[1-9]|1[0-2])$/.test(p ?? '');
export function budgetPeriodOf(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function shiftPeriod(period, delta) {
  const [y, m] = period.split('-').map(Number);
  return budgetPeriodOf(new Date(y, m - 1 + delta, 1));
}

const cleanPaise = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);
function cleanCategories(raw) {
  const out = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const id of CATEGORY_IDS) {
      const v = cleanPaise(raw[id]);
      if (v > 0) out[id] = v;
    }
  }
  return out;
}

export function emptyBudget() {
  return { monthlyPaise: 0, categories: {}, history: [], activePeriod: '', updatedAt: 0 };
}

// Sanitize any saved/legacy budget shape. Missing budget (older app
// versions) -> empty budget, so existing data works unchanged.
export function normalizeBudget(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyBudget();
  const seen = new Set();
  const history = (Array.isArray(raw.history) ? raw.history : [])
    .filter((h) => h && isValidPeriod(h.period) && !seen.has(h.period) && seen.add(h.period))
    .map((h) => ({
      period: h.period,
      monthlyPaise: cleanPaise(h.monthlyPaise),
      categories: cleanCategories(h.categories),
      closedAt: Number.isFinite(h.closedAt) ? h.closedAt : 0,
    }))
    .sort((a, b) => a.period.localeCompare(b.period));
  return {
    monthlyPaise: cleanPaise(raw.monthlyPaise),
    categories: cleanCategories(raw.categories),
    history,
    activePeriod: isValidPeriod(raw.activePeriod) ? raw.activePeriod : '',
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  };
}

const hasAnyBudget = (b) => b.monthlyPaise > 0 || Object.keys(b.categories).length > 0;

// Warning level from exact paise (no float thresholds):
//   no budget -> 'none', <75% -> 'normal',
//   >=75% and <100% -> 'warning' (amber), >=100% -> 'exceeded' (red).
export function budgetLevel(spentPaise, budgetPaise) {
  if (!budgetPaise || budgetPaise <= 0) return 'none';
  if (spentPaise >= budgetPaise) return 'exceeded';
  if (spentPaise * 4 >= budgetPaise * 3) return 'warning';
  return 'normal';
}

function utilization(spentPaise, budgetPaise) {
  return {
    budgetPaise,
    spentPaise,
    remainingPaise: budgetPaise - spentPaise,
    // One-decimal percent for display; null when no budget is set.
    percent: budgetPaise > 0
      ? Math.round((spentPaise / budgetPaise) * 1000) / 10 : null,
    level: budgetLevel(spentPaise, budgetPaise),
  };
}

// Spending (active expenses only — tombstones never count) for one
// local-calendar month, overall and per category.
function monthSpending(personal, period) {
  const [y, m] = period.split('-').map(Number);
  const start = new Date(y, m - 1, 1).getTime();
  const end = new Date(y, m, 1).getTime();
  const expenses = (personal?.expenses ?? []).filter((e) => e
    && !e.deletedAt && Number.isFinite(e.amountPaise)
    && e.createdAt >= start && e.createdAt < end);
  const byCategory = Object.fromEntries(
    categoryTotals(expenses).map((c) => [c.category, c.totalPaise]));
  return {
    expenseCount: expenses.length,
    spentPaise: expenses.reduce((s, e) => s + e.amountPaise, 0),
    byCategory,
  };
}

function statusFor(personal, period, settings, source) {
  const spend = monthSpending(personal, period);
  const overall = utilization(spend.spentPaise, settings.monthlyPaise);
  return {
    period,
    source, // 'history' | 'current' | 'none'
    hasBudget: settings.monthlyPaise > 0,
    hasAnyBudget: hasAnyBudget(settings),
    ...overall,
    expenseCount: spend.expenseCount,
    categories: BUDGET_CATEGORIES.map(({ id, label }) => ({
      id, label,
      ...utilization(spend.byCategory[id] ?? 0, settings.categories[id] ?? 0),
    })),
  };
}

// budgetStatus(personal, 'YYYY-MM') -> everything the Personal
// budget card renders: overall + category utilization with warning
// levels, plus computed monthly history (newest first). A shared
// group always returns an empty, budget-free status.
export function budgetStatus(personal, period = budgetPeriodOf(), now = new Date()) {
  const safePeriod = isValidPeriod(period) ? period : budgetPeriodOf(now);
  if (!personal?.personal) {
    return {
      ...statusFor({ expenses: [] }, safePeriod, emptyBudget(), 'none'),
      isPersonal: false, history: [],
    };
  }
  const budget = normalizeBudget(personal.budget);
  const currentPeriod = budgetPeriodOf(now);
  const historyEntry = budget.history.find((h) => h.period === safePeriod);
  let settings; let source;
  if (historyEntry) {
    settings = historyEntry; source = 'history';
  } else if (safePeriod >= currentPeriod
    || (budget.activePeriod && safePeriod >= budget.activePeriod)) {
    settings = budget; source = hasAnyBudget(budget) ? 'current' : 'none';
  } else {
    // A past month with no snapshot: the budget did not exist then.
    settings = emptyBudget(); source = 'none';
  }
  const history = [...budget.history]
    .sort((a, b) => b.period.localeCompare(a.period))
    .map((h) => statusFor(personal, h.period, h, 'history'));
  return {
    ...statusFor(personal, safePeriod, settings, source),
    isPersonal: true,
    currentPeriod,
    history,
  };
}

// Month rollover: snapshot every finished month since activePeriod
// into history (existing history entries are never overwritten) and
// keep the same limits applying to the new month. Pure; returns the
// same object when nothing needs to change.
export function rolloverBudget(personal, now = new Date()) {
  if (!personal?.personal) return personal;
  const budget = normalizeBudget(personal.budget);
  if (!hasAnyBudget(budget)) return personal;
  const currentPeriod = budgetPeriodOf(now);
  if (!budget.activePeriod) {
    return { ...personal, budget: { ...budget, activePeriod: currentPeriod } };
  }
  if (budget.activePeriod >= currentPeriod) return personal;
  const known = new Set(budget.history.map((h) => h.period));
  const history = [...budget.history];
  let p = budget.activePeriod;
  for (let i = 0; p < currentPeriod && i < 240; i += 1) {
    if (!known.has(p)) {
      history.push({
        period: p,
        monthlyPaise: budget.monthlyPaise,
        categories: { ...budget.categories },
        closedAt: now instanceof Date ? now.getTime() : new Date(now).getTime(),
      });
    }
    p = shiftPeriod(p, 1);
  }
  history.sort((a, b) => a.period.localeCompare(b.period));
  return { ...personal, budget: { ...budget, history, activePeriod: currentPeriod } };
}

// Settings edits. Each first rolls over any finished months with the
// OLD settings (so history keeps the budget that actually applied),
// then applies the edit to the current month onwards. Amount 0
// removes that budget. Shared groups are returned untouched.
function editBudget(personal, now, edit) {
  if (!personal?.personal) return personal;
  const rolled = rolloverBudget(personal, now);
  const budget = normalizeBudget(rolled.budget);
  const next = edit(budget);
  return {
    ...rolled,
    budget: {
      ...next,
      activePeriod: budgetPeriodOf(now),
      updatedAt: now instanceof Date ? now.getTime() : new Date(now).getTime(),
    },
  };
}

export function setMonthlyBudget(personal, monthlyPaise, now = new Date()) {
  return editBudget(personal, now, (b) => ({ ...b, monthlyPaise: cleanPaise(monthlyPaise) }));
}
export function setCategoryBudget(personal, categoryId, paise, now = new Date()) {
  if (!CATEGORY_IDS.has(categoryId)) return personal;
  return editBudget(personal, now, (b) => {
    const categories = { ...b.categories };
    const v = cleanPaise(paise);
    if (v > 0) categories[categoryId] = v; else delete categories[categoryId];
    return { ...b, categories };
  });
}

// Merge two copies of the personal budget (two phones / backup
// restore): settings from the most recently edited copy, history is
// the union by period and an existing history entry is never
// overwritten (earliest closedAt wins a conflict).
export function mergeBudgets(a, b) {
  const ba = normalizeBudget(a);
  const bb = normalizeBudget(b);
  const newer = bb.updatedAt > ba.updatedAt ? bb : ba;
  const byPeriod = new Map();
  for (const h of [...ba.history, ...bb.history]) {
    const existing = byPeriod.get(h.period);
    if (!existing || (h.closedAt && h.closedAt < existing.closedAt)) {
      byPeriod.set(h.period, h);
    }
  }
  return {
    monthlyPaise: newer.monthlyPaise,
    categories: { ...newer.categories },
    history: [...byPeriod.values()].sort((x, y) => x.period.localeCompare(y.period)),
    activePeriod: ba.activePeriod > bb.activePeriod ? ba.activePeriod : bb.activePeriod,
    updatedAt: Math.max(ba.updatedAt, bb.updatedAt),
  };
}
