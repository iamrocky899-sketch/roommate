// RoomMate household logic — rent ledger, food contributions,
// grocery list. Pure functions, integer paise, unit-tested.

export function emptyHousehold() {
  return {
    rent: [],
    food: { mode: 'fixed', dailyPaise: 0, period: '', days: {}, contributions: [] },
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
  return {
    ...g,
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
    household: {
      rent: Array.isArray(h.rent) ? h.rent : [],
      grocery: Array.isArray(h.grocery) ? h.grocery : [],
      food: {
        mode: food.mode === 'ondemand' ? 'ondemand' : 'fixed',
        dailyPaise: Number.isSafeInteger(food.dailyPaise) && food.dailyPaise > 0 ? food.dailyPaise : 0,
        period: typeof food.period === 'string' ? food.period : '',
        days: food.days && typeof food.days === 'object' && !Array.isArray(food.days) ? food.days : {},
        contributions: Array.isArray(food.contributions) ? food.contributions : [],
      },
    },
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
export function foodSummary(food, memberIds) {
  const period = food?.period ?? '';
  const paid = {};
  for (const c of food?.contributions ?? []) {
    if ((c.period ?? period) !== period) continue;
    paid[c.memberId] = (paid[c.memberId] ?? 0) + (c.amountPaise ?? 0);
  }
  const out = {};
  for (const id of memberIds) {
    const days = Math.max(0, Math.floor(Number(food?.days?.[id]) || 0));
    const expected = food?.mode === 'fixed' ? (food.dailyPaise ?? 0) * days : 0;
    const paidPaise = paid[id] ?? 0;
    out[id] = { days, expected, paid: paidPaise, balance: paidPaise - expected };
  }
  return out;
}

// All pending dues for the Home card: rent pending + food deficit (fixed mode).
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
    const summary = foodSummary(g.household.food, g.members.map((m) => m.id));
    for (const [memberId, row] of Object.entries(summary)) {
      if (row.balance < 0) {
        dues.push({
          kind: 'food', id: `food-${memberId}`, memberId,
          period: g.household.food.period, amountPaise: -row.balance,
        });
      }
    }
  }
  return dues.sort((a, b) => b.amountPaise - a.amountPaise);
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
    table('Expenses', ['Date', 'Description', 'Category', 'Paid By', 'Amount (INR)', 'Split Type'],
      g.expenses.map((e) => [
        new Date(e.createdAt).toISOString().slice(0, 10), e.desc, categoryLabel(e.category),
        nameOf(e.payerId), rupees(e.amountPaise), e.splitType ?? 'equal',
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
    app: 'roommate', version: 2, exportedAt: new Date().toISOString(), state,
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
