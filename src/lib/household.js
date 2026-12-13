// RoomMate household logic — rent ledger, food contributions,
// grocery list. Pure functions, integer paise, unit-tested.
import { splitEqual, formatINR, computeBalances, simplifyDebts } from './money.js';
import { normalizeBudget } from './budget.js';
import { normalizeArchiveState } from './storage.js';

export function emptyHousehold() {
  return {
    rent: [],
    food: { mode: 'fixed', dailyPaise: 0, period: '', days: {}, contributions: [], archive: [] },
    grocery: [],
  };
}

// Category ids are stable in saved data; labels are English only.
export const CATEGORY_LABELS = {
  Khana: 'Food', Grocery: 'Grocery', Rent: 'Rent',
  Bijli: 'Electricity', Travel: 'Travel', Other: 'Other',
};
export function categoryLabel(id) {
  return CATEGORY_LABELS[id] ?? id ?? 'Other';
}

// Fill household/admin defaults on any group (old local/cloud shapes).
export function normalizeGroup(g, fallbackAdminId) {
  if (!g || typeof g !== 'object') return g;
  const members = (Array.isArray(g.members) ? g.members : [])
    .filter((m) => m && m.id)
    .map((m) => ({ ...m, name: typeof m.name === 'string' && m.name.trim() ? m.name : 'Friend' }));
  const h = g.household && typeof g.household === 'object' ? g.household : {};
  const food = h.food && typeof h.food === 'object' ? h.food : {};
  const adminId = g.adminId ?? fallbackAdminId ?? members[0]?.id ?? null;
  // Creator = who created the group. Older groups have no creatorId:
  // then the admin (if a member), otherwise the first member, is creator.
  const creatorId = members.some((m) => m.id === g.creatorId) ? g.creatorId
    : members.some((m) => m.id === adminId) ? adminId
    : members[0]?.id ?? null;
  const creatorMember = members.find((m) => m.id === creatorId);
  const creatorUid = typeof g.creatorUid === 'string' && g.creatorUid
    ? g.creatorUid : creatorMember?.uid ?? null;
  // Archive state (Phase F) lives ONLY on shared groups; archive
  // fields on the personal ledger are stripped, never mixed.
  const archiveState = normalizeArchiveState(g);
  return {
    ...g,
    archives: archiveState.archives,
    archivedThrough: archiveState.archivedThrough,
    archivedAt: archiveState.archivedAt,
    // Personal budget (Phase E) lives ONLY on the personal ledger;
    // a budget field on a shared group is stripped, never shared.
    budget: g.personal ? normalizeBudget(g.budget) : undefined,
    revision: Number.isSafeInteger(g.revision) && g.revision > 0 ? g.revision : 0,
    removedMemberIds: Array.isArray(g.removedMemberIds) ? g.removedMemberIds : [],
    members,
    creatorId,
    creatorUid,
    expenses: (Array.isArray(g.expenses) ? g.expenses : [])
      .filter((e) => e && e.id && Number.isFinite(e.amountPaise) && Array.isArray(e.shares))
      .map((e) => ({ ...e, desc: e.desc ?? 'Expense', category: e.category ?? 'Other',
        createdAt: Number.isFinite(e.createdAt) ? e.createdAt : 0, comments: e.comments ?? [] })),
    settlements: (Array.isArray(g.settlements) ? g.settlements : [])
      .filter((x) => x && x.id && Number.isFinite(x.amountPaise)),
    chat: (Array.isArray(g.chat) ? g.chat : []).filter((x) => x && x.id && typeof x.text === 'string'),
    recurring: Array.isArray(g.recurring) ? g.recurring : [],
    adminId,
    formerMembers: g.formerMembers && typeof g.formerMembers === 'object' && !Array.isArray(g.formerMembers)
      ? g.formerMembers : {},
    household: {
      rent: Array.isArray(h.rent) ? h.rent : [],
      grocery: Array.isArray(h.grocery) ? h.grocery : [],
      food: {
        mode: food.mode === 'ondemand' ? 'ondemand' : 'fixed',
        dailyPaise: Number.isSafeInteger(food.dailyPaise) && food.dailyPaise > 0 ? food.dailyPaise : 0,
        period: typeof food.period === 'string' ? food.period : '',
        days: food.days && typeof food.days === 'object' && !Array.isArray(food.days) ? food.days : {},
        contributions: Array.isArray(food.contributions) ? food.contributions : [],
        archive: (Array.isArray(food.archive) ? food.archive : [])
          .filter((a) => a && isValidPeriod(a.period)),
      },
    },
  };
}


// --- Personal Expenses separation -------------------------------------
// Personal Expenses are a separate solo ledger. They NEVER mix with
// group accounts: not in total balance, standings, monthly group
// spending or pending dues, and members can never be added to them.
export const isPersonalGroup = (g) => Boolean(g?.personal);
export const sharedGroupsOf = (groups) => (groups ?? []).filter((g) => !isPersonalGroup(g));
export const personalGroupOf = (groups) => (groups ?? []).find(isPersonalGroup) ?? null;
export const canAddMembers = (g) => !isPersonalGroup(g);

export function monthSpentPaise(g, now = new Date()) {
  return (g?.expenses ?? [])
    .filter((e) => !e.deletedAt)
    .filter((e) => {
      const d = new Date(e.createdAt);
      return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    })
    .reduce((sum, e) => sum + e.amountPaise, 0);
}

// Home totals across SHARED groups only; personal reported separately.
export function homeTotals(groups, meId, now = new Date()) {
  const shared = sharedGroupsOf(groups);
  const personal = personalGroupOf(groups);
  const balancesOf = (g) => computeBalances(g.members.map((m) => m.id), g.expenses, g.settlements);
  return {
    sharedCount: shared.length,
    totalBalance: shared.reduce((sum, g) => sum + (balancesOf(g)[meId] ?? 0), 0),
    monthSpending: shared.reduce((sum, g) => sum + (g.expenses ?? [])
      .filter((e) => !e.deletedAt)
      .filter((e) => {
        const d = new Date(e.createdAt);
        return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
      })
      .reduce((s2, e) => s2 + (e.shares.find((sh) => sh.memberId === meId)?.sharePaise ?? 0), 0), 0),
    standings: shared.flatMap((g) => simplifyDebts(balancesOf(g))
      .map((p) => ({ ...p, groupId: g.id, groupName: g.name }))),
    dues: shared.flatMap((g) => pendingDues(g).map((d) => ({ ...d, groupId: g.id, groupName: g.name }))),
    personalMonthSpent: personal ? monthSpentPaise(personal, now) : 0,
    hasPersonal: Boolean(personal),
  };
}

// Only the group creator can delete the group. A match on either the
// local member id or the Firebase uid counts (the local id may differ
// on another phone, the uid stays the same).
export function isGroupCreator(group, meId, uid) {
  if (!group) return false;
  const g = normalizeGroup(group);
  if (meId && g.creatorId === meId) return true;
  if (uid && g.creatorUid && g.creatorUid === uid) return true;
  const creator = g.members.find((m) => m.id === g.creatorId);
  return Boolean(uid && creator?.uid && creator.uid === uid);
}

// Members who must be removed before deletion (everyone except creator).
export function membersBlockingDelete(group) {
  const g = normalizeGroup(group);
  return g.members.filter((m) => m.id !== g.creatorId);
}

// Display name for a member id, including members removed earlier
// (their past expenses stay in history with their name, not a dash).
export function memberName(group, id) {
  const g = group ?? {};
  return (g.members ?? []).find((m) => m.id === id)?.name
    ?? g.formerMembers?.[id] ?? '—';
}

export const isValidPeriod = (p) => /^\d{4}-(0[1-9]|1[0-2])$/.test(p ?? '');

// Rent: entries [{id, memberId, period, amountPaise, paidPaise, dueDay}]
export function rentPending(entry) {
  return Math.max(0, (entry.amountPaise ?? 0) - (entry.paidPaise ?? 0));
}
export function rentStatus(entry) {
  if (rentPending(entry) === 0 && entry.amountPaise > 0) return 'paid';
  if ((entry.paidPaise ?? 0) > 0) return 'partial';
  return 'pending';
}
// Per-member totals: { memberId: {assigned, paid, pending} }
export function rentSummary(rent) {
  const out = {};
  for (const e of rent ?? []) {
    const row = out[e.memberId] ?? { assigned: 0, paid: 0, pending: 0 };
    row.assigned += e.amountPaise ?? 0;
    row.paid += Math.min(e.paidPaise ?? 0, e.amountPaise ?? 0);
    row.pending += rentPending(e);
    out[e.memberId] = row;
  }
  return out;
}
// Apply a rent payment, capped at the pending amount. Returns new entry.
export function applyRentPayment(entry, payPaise) {
  if (!Number.isSafeInteger(payPaise) || payPaise <= 0) throw new Error('Invalid rent payment');
  const paidPaise = Math.min(entry.amountPaise, (entry.paidPaise ?? 0) + payPaise);
  return { ...entry, paidPaise };
}

// Food: fixed-daily expected = dailyPaise * days[memberId] for food.period.
// Contributions [{id, memberId, amountPaise, period, note, createdAt}] count
// toward the period they were made for (missing period = current period).
export function foodSummary(food, memberIds, periodOverride) {
  const period = periodOverride?.period ?? food?.period ?? '';
  const dailyPaise = periodOverride?.dailyPaise ?? food?.dailyPaise ?? 0;
  const daysMap = periodOverride?.days ?? food?.days ?? {};
  const paid = {};
  for (const c of food?.contributions ?? []) {
    if ((c.period ?? food?.period ?? '') !== period) continue;
    paid[c.memberId] = (paid[c.memberId] ?? 0) + (c.amountPaise ?? 0);
  }
  const out = {};
  for (const id of memberIds) {
    const days = Math.max(0, Math.floor(Number(daysMap?.[id]) || 0));
    const expected = food?.mode === 'fixed' ? dailyPaise * days : 0;
    const paidPaise = paid[id] ?? 0;
    out[id] = { days, expected, paid: paidPaise, balance: paidPaise - expected };
  }
  return out;
}

// Snapshot the current fixed-daily food period into food.archive before
// moving to a new month, so last month's unpaid food deficit does not
// silently vanish when the period changes. Contributions keep counting
// toward their own period, so paying an old deficit later still clears it.
export function archiveFoodPeriod(food) {
  if (!food || food.mode !== 'fixed' || !isValidPeriod(food.period)) return food;
  const archive = Array.isArray(food.archive) ? food.archive : [];
  if (archive.some((a) => a.period === food.period)) return food;
  return {
    ...food,
    archive: [...archive, {
      period: food.period, dailyPaise: food.dailyPaise ?? 0, days: { ...(food.days ?? {}) },
    }],
  };
}

// All pending dues for the Home card: rent pending + food deficits
// (current period and every archived period).
export function pendingDues(group) {
  const g = normalizeGroup(group);
  const dues = [];
  for (const e of g.household.rent) {
    const pending = rentPending(e);
    if (pending > 0) {
      dues.push({ kind: 'rent', id: e.id, memberId: e.memberId, period: e.period, amountPaise: pending });
    }
  }
  if (g.household.food.mode === 'fixed') {
    const memberIds = g.members.map((m) => m.id);
    const periods = [
      ...(g.household.food.archive ?? []),
      { period: g.household.food.period, dailyPaise: g.household.food.dailyPaise, days: g.household.food.days },
    ].filter((p, i, all) => p.period
      && all.findIndex((x) => x.period === p.period) === i);
    for (const p of periods) {
      const summary = foodSummary(g.household.food, memberIds, p);
      for (const [memberId, row] of Object.entries(summary)) {
        if (row.balance < 0) {
          dues.push({
            kind: 'food', id: `food-${p.period}-${memberId}`, memberId,
            period: p.period, amountPaise: -row.balance,
          });
        }
      }
    }
  }
  return dues.sort((a, b) => b.amountPaise - a.amountPaise);
}

// Why a member cannot be removed yet: unsettled expense balance, or
// pending rent / food dues (removing them would orphan those dues).
export function memberRemovalBlockers(group, memberId, balances) {
  const g = normalizeGroup(group);
  const blockers = [];
  const balance = balances?.[memberId] ?? 0;
  if (balance !== 0) blockers.push({ kind: 'balance', amountPaise: balance });
  for (const d of pendingDues(g)) {
    if (d.memberId === memberId) blockers.push(d);
  }
  return blockers;
}

export function whatsappReminderUrl({ name, amountText, what, groupName }) {
  const text = `Hello ${name} 🙏 RoomMate reminder: your ${what} of ${amountText} is pending in "${groupName}". Please settle it when you can. Thank you!`;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

// Excel-compatible (.xls) HTML table: expenses + balances + rent + food.
export function groupToExcelHtml(group, balances, nameOf, formatINR) {
  const g = normalizeGroup(group);
  const table = (title, head, rows) =>
    `<h2>${esc(title)}</h2><table border="1"><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>` +
    rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('') + '</table>';
  const rupees = (p) => (p / 100).toFixed(2);
  return '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8">' +
    `<title>RoomMate ${esc(g.name)}</title></head><body><h1>RoomMate — ${esc(g.name)}</h1>` +
    table('Expenses', ['Date', 'Description', 'Category', 'Paid By', 'Amount (INR)', 'Split Type', 'Status'],
      g.expenses.map((e) => [
        new Date(e.createdAt).toISOString().slice(0, 10), e.desc, categoryLabel(e.category),
        nameOf(e.payerId), rupees(e.amountPaise), e.splitType ?? 'equal', e.deletedAt ? 'Deleted' : 'Active',
      ])) +
    table('Balances', ['Member', 'Balance (INR)'],
      g.members.map((m) => [m.name, rupees(balances[m.id] ?? 0)])) +
    table('Rent Ledger', ['Period', 'Member', 'Rent (INR)', 'Paid (INR)', 'Pending (INR)', 'Status'],
      g.household.rent.map((e) => [
        e.period, nameOf(e.memberId), rupees(e.amountPaise),
        rupees(Math.min(e.paidPaise ?? 0, e.amountPaise)), rupees(rentPending(e)), rentStatus(e),
      ])) +
    table('Food Contributions', ['Date', 'Member', 'Amount (INR)', 'Period', 'Note'],
      g.household.food.contributions.map((c) => [
        new Date(c.createdAt).toISOString().slice(0, 10), nameOf(c.memberId),
        rupees(c.amountPaise), c.period ?? '', c.note ?? '',
      ])) +
    `<p>Developer: Rakibul Islam (Rocky) · RoomMate — ${esc(formatINR(0))} ads, completely free</p></body></html>`;
}

// JSON backup (Drive-backup substitute): full state export/import.
export function makeBackup(state) {
  return JSON.stringify({
    app: 'roommate', version: 2, exportedAt: new Date().toISOString(),
    // Personal Expenses are a separate ledger, never mixed with groups.
    sections: {
      personalExpenses: 'Separate personal ledger (only the owner, never mixed with group accounts)',
      groups: (state.groups ?? []).filter((g) => !g.personal).map((g) => g.name),
    },
    state,
  }, null, 2);
}

export function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('The backup file is not valid JSON'); }
  const state = data?.app === 'roommate' && data.state ? data.state : data;
  if (!state || typeof state !== 'object' || !state.me?.id || !Array.isArray(state.groups) || !state.groups.length) {
    throw new Error('This does not look like a RoomMate backup (me/groups missing)');
  }
  for (const g of state.groups) {
    if (!g?.id || !Array.isArray(g.members) || !g.members.length) {
      throw new Error('One group in the backup is damaged (members missing)');
    }
  }
  return {
    ...state,
    lang: 'english', // English only; older saved languages are migrated
    groups: state.groups.map((g) => normalizeGroup(g, state.me.id)),
    activeGroupId: state.groups.some((g) => g.id === state.activeGroupId)
      ? state.activeGroupId : state.groups[0].id,
  };
}

// --- Recurring monthly expenses -------------------------------------------
// Fires every month that is due, catching up months the app was not
// opened (lastAdded -> current month). Expense date = the due day of
// that month, id is deterministic per recurring+month so the same
// month can never be added twice. Pure: pass `now` in tests.
const periodOf = (y, m) => `${y}-${String(m + 1).padStart(2, '0')}`;
function nextPeriod(period) {
  const [y, m] = period.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : periodOf(y, m); // m is 1-based: next month index = m
}

export function applyRecurringToGroup(group, now = new Date()) {
  const g = normalizeGroup(group);
  // Phase F: a group frozen by guided rollover is read-only — no new
  // recurring expenses are ever added to archived history.
  if (g.archivedAt) return g;
  const memberIds = new Set(g.members.map((m) => m.id));
  const currentPeriod = periodOf(now.getFullYear(), now.getMonth());
  let expenses = g.expenses;
  const existingIds = new Set(expenses.map((e) => e.id));
  const recurring = (g.recurring ?? []).map((r) => {
    const participants = [...new Set(r.participantIds ?? [])].filter((id) => memberIds.has(id));
    if (!memberIds.has(r.payerId) || !participants.length
      || !Number.isSafeInteger(r.amountPaise) || r.amountPaise <= 0) return r;
    const dayOfMonth = Math.min(28, Math.max(1, Math.floor(r.dayOfMonth) || 1));
    // Months to fire: after lastAdded up to current month. A brand-new
    // recurring (no lastAdded) only fires for the current month.
    const months = [];
    if (isValidPeriod(r.lastAdded)) {
      let p = nextPeriod(r.lastAdded);
      while (p <= currentPeriod && months.length < 120) { months.push(p); p = nextPeriod(p); }
    } else if (currentPeriod >= (r.startPeriod ?? currentPeriod)) {
      months.push(currentPeriod);
    }
    let lastAdded = r.lastAdded ?? '';
    for (const period of months) {
      if (period === currentPeriod && now.getDate() < dayOfMonth) break;
      // Archived months are read-only: never backfill into them,
      // just advance lastAdded past them.
      if (g.archivedThrough && period <= g.archivedThrough) { lastAdded = period; continue; }
      const id = `rec-${r.id}-${period}`;
      if (!existingIds.has(id)) {
        const [y, m] = period.split('-').map(Number);
        expenses = [...expenses, {
          id, desc: r.desc, category: r.category, payerId: r.payerId,
          amountPaise: r.amountPaise, splitType: 'equal',
          shares: splitEqual(r.amountPaise, participants),
          recurring: true, comments: [],
          createdAt: new Date(y, m - 1, dayOfMonth).getTime(),
        }];
        existingIds.add(id);
      }
      lastAdded = period;
    }
    return lastAdded !== (r.lastAdded ?? '') ? { ...r, lastAdded } : r;
  });
  return expenses === g.expenses && recurring.every((r, i) => r === g.recurring[i])
    ? g : { ...g, expenses, recurring };
}

// --- Activity timeline -----------------------------------------------------
// Plain-text events (React escapes on render — never pre-escape here,
// that would show "&amp;" to the user). Sorted newest first.
export function buildActivityEvents(groups) {
  const events = [];
  for (const group of groups ?? []) {
    const g = normalizeGroup(group);
    const nameOf = (id) => memberName(g, id);
    const fmt = formatINR;
    for (const e of g.expenses) {
      events.push({ id: `e-${g.id}-${e.id}`, at: e.createdAt, icon: e.recurring ? '🔁' : '🧾',
        text: `${nameOf(e.payerId)} paid ${fmt(e.amountPaise)} for "${e.desc}"${e.deletedAt ? ' (deleted)' : ''}`, groupName: g.name });
      for (const c of e.comments ?? []) {
        events.push({ id: `c-${g.id}-${c.id}`, at: c.createdAt, icon: '💬',
          text: `${nameOf(c.authorId)} commented on "${e.desc}": ${c.text}`, groupName: g.name });
      }
    }
    for (const st of g.settlements) {
      events.push({ id: `s-${g.id}-${st.id}`, at: st.createdAt, icon: '✅',
        text: `${nameOf(st.fromId)} settled ${fmt(st.amountPaise)} with ${nameOf(st.toId)}${st.deletedAt ? ' (deleted)' : ''}`, groupName: g.name });
    }
    const hh = g.household;
    for (const r of hh.rent) {
      events.push({ id: `r-${g.id}-${r.id}`, at: r.createdAt ?? 0, icon: '🏠',
        text: `${nameOf(r.memberId)}'s rent for ${r.period} was added: ${fmt(r.amountPaise)}`, groupName: g.name });
    }
    for (const c of hh.food.contributions) {
      events.push({ id: `f-${g.id}-${c.id}`, at: c.createdAt, icon: '🍲',
        text: `${nameOf(c.memberId)} contributed ${fmt(c.amountPaise)} for food`, groupName: g.name });
    }
    for (const item of hh.grocery) {
      events.push({ id: `g-${g.id}-${item.id}`, at: item.createdAt ?? 0, icon: '🛒',
        text: `${nameOf(item.addedBy)} added "${item.name}" to the grocery list`, groupName: g.name });
    }
    for (const msg of g.chat) {
      events.push({ id: `m-${g.id}-${msg.id}`, at: msg.createdAt, icon: '💬',
        text: `${nameOf(msg.authorId)}: ${msg.text}`, groupName: g.name });
    }
  }
  return events.sort((a, b) => b.at - a.at);
}

// --- PDF (print) HTML -------------------------------------------------------
export function groupToPdfHtml(group, balances, payments, nameOf, formatINR, dateText) {
  const g = normalizeGroup(group);
  const rows = g.expenses.map((e) =>
    `<tr><td>${new Date(e.createdAt).toLocaleDateString('en-IN')}</td><td>${esc(e.desc)}</td>` +
    `<td>${esc(categoryLabel(e.category))}${e.deletedAt ? ' (deleted)' : ''}</td><td>${esc(nameOf(e.payerId))}</td>` +
    `<td style="text-align:right">${esc(formatINR(e.amountPaise))}</td></tr>`).join('');
  const balRows = g.members.map((m) =>
    `<tr><td>${esc(m.name)}</td><td style="text-align:right">${esc(formatINR(balances[m.id] ?? 0))}</td></tr>`).join('');
  const payRows = (payments ?? []).map((p) =>
    `<tr><td>${esc(nameOf(p.fromId))} → ${esc(nameOf(p.toId))}</td>` +
    `<td style="text-align:right">${esc(formatINR(p.amountPaise))}</td></tr>`).join('');
  return `<html><head><title>RoomMate — ${esc(g.name)}</title>` +
    '<style>body{font-family:system-ui;padding:24px}table{width:100%;border-collapse:collapse;margin:12px 0}' +
    'td,th{border-bottom:1px solid #ddd;padding:8px;text-align:left}</style></head><body>' +
    `<h1>🏠 RoomMate — ${esc(g.name)}</h1><p>${esc(g.type)} · ${esc(dateText ?? '')}</p>` +
    `<h2>Expenses</h2><table><tr><th>Date</th><th>Expense</th><th>Category</th><th>Paid by</th><th>Amount</th></tr>${rows}</table>` +
    `<h2>Balance</h2><table>${balRows}</table>` +
    `<h2>Who pays whom</h2><table>${payRows || '<tr><td>All settled 🎉</td></tr>'}</table>` +
    '<p>Developer: Rakibul Islam (Rocky) · RoomMate — free &amp; open source</p>' +
    '</body></html>';
}
