// RoomMate Smart Settlement Reminders (Phase D) — pure functions,
// integer paise, no mutation of input data.
//
// In-app only: reminders are computed locally when the app opens or
// resumes. No background polling, no FCM, no cron, no Cloud
// Functions, no extra Firestore listeners — battery and the free
// Spark plan are untouched.
//
// Settings shape (stored in app settings, so it persists across
// restarts and travels with the account backup):
//   settlementReminders = {
//     enabled: true,          // default on
//     day: 1,                 // reminder day of month, default 1st
//     dismissed: { key: cycle } // dismissed/snoozed this cycle
//   }
// A "cycle" is the most recent monthly reminder date (YYYY-MM of
// that date). A reminder shows from its cycle date until it is
// settled or dismissed; dismissing hides it for that cycle only and
// it returns next cycle if still unpaid. Days 29-31 clamp to the
// last day of short months (e.g. 31 -> 28/29 Feb).
//
// Amounts come from the existing money engine (computeBalances +
// simplifyDebts), so partial settlement payments already reduce the
// outstanding amount and fully settled dues produce no reminder.
// Personal Expenses / Personal Budgets never generate reminders.
import { computeBalances, simplifyDebts } from './money.js';
import { isPersonalGroup, memberName } from './household.js';

export const DEFAULT_REMINDER_SETTINGS = { enabled: true, day: 1, dismissed: {} };

const clampDay = (v) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(31, Math.max(1, n)) : 1;
};

export function normalizeReminderSettings(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const dismissed = {};
  if (r.dismissed && typeof r.dismissed === 'object' && !Array.isArray(r.dismissed)) {
    for (const [key, cycle] of Object.entries(r.dismissed)) {
      if (typeof cycle === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(cycle)) {
        dismissed[key] = cycle;
      }
    }
  }
  return {
    enabled: r.enabled !== false, // default on; only explicit false disables
    day: clampDay(r.day ?? 1),
    dismissed,
  };
}

const daysInMonth = (year, monthIdx) => new Date(year, monthIdx + 1, 0).getDate();
const periodOf = (year, monthIdx) =>
  `${year}-${String(monthIdx + 1).padStart(2, '0')}`;

// The current reminder cycle for a date: the most recent monthly
// reminder date on or before `now` (catch-up safe — if the app was
// not opened on the reminder day, the reminder still shows after).
export function reminderCycle(now = new Date(), day = 1) {
  const d = now instanceof Date ? now : new Date(now);
  const wanted = clampDay(day);
  let year = d.getFullYear();
  let month = d.getMonth();
  let effectiveDay = Math.min(wanted, daysInMonth(year, month));
  if (d.getDate() < effectiveDay) {
    month -= 1;
    if (month < 0) { month = 11; year -= 1; }
    effectiveDay = Math.min(wanted, daysInMonth(year, month));
  }
  return {
    cycle: periodOf(year, month),
    dueDate: new Date(year, month, effectiveDay),
    day: effectiveDay,
  };
}

// Next reminder date strictly after `now` (for the Settings screen).
export function nextReminderDate(now = new Date(), day = 1) {
  const d = now instanceof Date ? now : new Date(now);
  const wanted = clampDay(day);
  const thisMonth = Math.min(wanted, daysInMonth(d.getFullYear(), d.getMonth()));
  if (d.getDate() < thisMonth) return new Date(d.getFullYear(), d.getMonth(), thisMonth);
  const next = new Date(d.getFullYear(), d.getMonth() + 1, 1);
  const eff = Math.min(wanted, daysInMonth(next.getFullYear(), next.getMonth()));
  return new Date(next.getFullYear(), next.getMonth(), eff);
}

export const reminderKey = (groupId, fromId, toId) => `${groupId}:${fromId}->${toId}`;

// All outstanding settlement reminders across shared groups.
// Returns [] when disabled. Personal ledgers are always skipped, so
// personal expenses/budgets can never generate a reminder. Groups
// stay isolated: every reminder carries its own group id/name and
// balances are computed per group, never mixed.
export function settlementReminders(groups, meId, rawSettings, now = new Date()) {
  const settings = normalizeReminderSettings(rawSettings);
  if (!settings.enabled) return [];
  const { cycle, dueDate } = reminderCycle(now, settings.day);
  const out = [];
  for (const g of groups ?? []) {
    if (!g || isPersonalGroup(g)) continue;
    const balances = computeBalances(
      (g.members ?? []).map((m) => m.id), g.expenses ?? [], g.settlements ?? []);
    for (const p of simplifyDebts(balances)) {
      if (p.amountPaise <= 0) continue;
      const key = reminderKey(g.id, p.fromId, p.toId);
      if (settings.dismissed[key] === cycle) continue; // snoozed this cycle
      out.push({
        key,
        groupId: g.id,
        groupName: g.name,
        fromId: p.fromId,
        fromName: memberName(g, p.fromId),
        toId: p.toId,
        toName: memberName(g, p.toId),
        amountPaise: p.amountPaise,
        cycle,
        dueDate,
        direction: p.fromId === meId ? 'youPay' : p.toId === meId ? 'youReceive' : 'other',
      });
    }
  }
  return out.sort((a, b) => b.amountPaise - a.amountPaise);
}

// Dismiss/snooze one reminder (or several) for the given cycle.
// Returns new settings; stale cycles are pruned so the map stays
// small. Financial records are never touched.
export function dismissReminders(rawSettings, keys, cycle) {
  const settings = normalizeReminderSettings(rawSettings);
  const dismissed = {};
  for (const [key, c] of Object.entries(settings.dismissed)) {
    if (c === cycle) dismissed[key] = c;
  }
  for (const key of keys ?? []) dismissed[key] = cycle;
  return { ...settings, dismissed };
}
