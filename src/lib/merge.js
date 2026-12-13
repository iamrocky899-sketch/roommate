// Phase B financial data protection: per-record merging, tombstones,
// duplicate detection and strong IDs. Pure functions, unit-tested.
//
// Old (v1.8.1) groups have no revision / deletedAt / updatedAt fields
// on records — every function here treats missing fields as legacy
// defaults, so old data merges and restores unchanged.
import { mergeBudgets } from './budget.js';
import { mergeArchives } from './storage.js';

export function newId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* fall through */ }
  // Fallback keeps the old shape but with more entropy than before.
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}

export const isDeleted = (r) => Boolean(r?.deletedAt);
export const activeRecords = (list) => (list ?? []).filter((r) => !isDeleted(r));

// When a record last changed. Legacy records only have createdAt.
const stamp = (r) => Math.max(r?.updatedAt ?? 0, r?.deletedAt ?? 0, r?.createdAt ?? 0);

// Tombstone a record instead of removing it: history is preserved,
// balances ignore it, and a stale phone cannot resurrect it.
export function tombstoneRecord(record, now = Date.now(), byId = null) {
  return { ...record, deletedAt: now, deletedBy: byId, updatedAt: now };
}
export function restoreRecord(record, now = Date.now()) {
  const { deletedAt, deletedBy, ...rest } = record;
  return { ...rest, updatedAt: now };
}

function mergeComments(a, b) {
  const byId = new Map();
  for (const c of [...(a ?? []), ...(b ?? [])]) {
    if (c?.id && !byId.has(c.id)) byId.set(c.id, c);
  }
  return [...byId.values()].sort((x, y) => (x.createdAt ?? 0) - (y.createdAt ?? 0));
}

// Merge two versions of the SAME record id.
function mergeOne(a, b) {
  if (!a) return b;
  if (!b) return a;
  // A tombstone wins over any edit that is not strictly newer than
  // the deletion (an Undo/restore stamps a newer updatedAt).
  const aDel = a.deletedAt ?? 0;
  const bDel = b.deletedAt ?? 0;
  let winner;
  if (aDel && aDel >= stamp(b)) winner = a;
  else if (bDel && bDel >= stamp(a)) winner = b;
  else winner = stamp(b) > stamp(a) ? b : a;
  const loser = winner === a ? b : a;
  const merged = { ...loser, ...winner };
  if (!winner.deletedAt) { delete merged.deletedAt; delete merged.deletedBy; }
  if (a.comments || b.comments) merged.comments = mergeComments(a.comments, b.comments);
  // Receipt photo: keep a local-only photo; a receipt tombstone on
  // either side (newest) keeps the photo deleted.
  const receiptDel = Math.max(a.receiptDeletedAt ?? 0, b.receiptDeletedAt ?? 0);
  if (receiptDel) {
    delete merged.receipt;
    merged.hasReceipt = false;
    merged.receiptDeletedAt = receiptDel;
  } else if (!merged.receipt && (a.receipt || b.receipt)) {
    merged.receipt = a.receipt ?? b.receipt;
    merged.hasReceipt = true;
  }
  return merged;
}

// Union two record lists by id. Concurrent additions on two phones
// both survive; same-id conflicts resolve per mergeOne.
export function mergeRecords(local, remote) {
  const byId = new Map();
  for (const r of local ?? []) if (r?.id) byId.set(r.id, r);
  for (const r of remote ?? []) {
    if (!r?.id) continue;
    byId.set(r.id, byId.has(r.id) ? mergeOne(byId.get(r.id), r) : r);
  }
  // Preserve local order (existing UI/history), append remote-only.
  const localIds = new Set((local ?? []).map((r) => r?.id));
  return [...byId.values()].sort((x, y) =>
    (localIds.has(y.id) ? 1 : 0) - (localIds.has(x.id) ? 1 : 0));
}

function mergeHousehold(a, b, newer) {
  const ha = a ?? {}; const hb = b ?? {};
  const foodNewer = (newer === b ? hb.food : ha.food) ?? {};
  const archiveByPeriod = new Map();
  for (const x of [...(ha.food?.archive ?? []), ...(hb.food?.archive ?? [])]) {
    if (x?.period) archiveByPeriod.set(x.period, x);
  }
  return {
    rent: mergeRecords(ha.rent, hb.rent),
    grocery: mergeRecords(ha.grocery, hb.grocery),
    food: {
      ...foodNewer,
      contributions: mergeRecords(ha.food?.contributions, hb.food?.contributions),
      archive: [...archiveByPeriod.values()],
    },
  };
}

// Merge two copies of the same group (local + remote/backup) without
// losing records added on either side. Scalar fields come from the
// newer copy; records always union. Revision = max of both.
export function mergeGroupRecords(local, remote) {
  if (!local) return remote;
  if (!remote) return local;
  const newer = (remote.updatedAt ?? 0) > (local.updatedAt ?? 0) ? remote : local;
  const older = newer === local ? remote : local;
  const removed = new Set([
    ...(local.removedMemberIds ?? []), ...(remote.removedMemberIds ?? []),
  ]);
  const memberById = new Map();
  for (const m of [...(older.members ?? []), ...(newer.members ?? [])]) {
    if (m?.id) memberById.set(m.id, { ...(memberById.get(m.id) ?? {}), ...m });
  }
  const creatorId = newer.creatorId ?? older.creatorId ?? null;
  const members = [...memberById.values()]
    .filter((m) => !removed.has(m.id) || m.id === creatorId);
  return {
    ...older,
    ...newer,
    id: local.id,
    creatorId,
    creatorUid: newer.creatorUid ?? older.creatorUid ?? null,
    members: members.length ? members : newer.members,
    formerMembers: { ...(older.formerMembers ?? {}), ...(newer.formerMembers ?? {}) },
    removedMemberIds: [...removed],
    expenses: mergeRecords(local.expenses, remote.expenses),
    settlements: mergeRecords(local.settlements, remote.settlements),
    chat: mergeRecords(local.chat, remote.chat),
    recurring: mergeRecords(local.recurring, remote.recurring),
    household: mergeHousehold(local.household, remote.household, newer),
    // Personal budget merges only on the personal ledger (settings
    // newer-wins, history union, never overwritten); shared groups
    // never carry a budget.
    budget: (local.personal || remote.personal)
      ? mergeBudgets(local.budget, remote.budget) : undefined,
    // Archive state (Phase F): entries union by id, a restore on
    // either phone lifts the lock; whole-group freeze is sticky.
    // Personal ledgers never carry archive state.
    ...(local.personal || remote.personal
      ? { archives: [], archivedThrough: null, archivedAt: null }
      : (() => {
        const merged = mergeArchives(local.archives, remote.archives);
        return {
          archives: merged.archives,
          archivedThrough: merged.archivedThrough,
          archivedAt: Math.max(local.archivedAt ?? 0, remote.archivedAt ?? 0) || null,
        };
      })()),
    revision: Math.max(local.revision ?? 0, remote.revision ?? 0),
    updatedAt: Math.max(local.updatedAt ?? 0, remote.updatedAt ?? 0),
  };
}

// Soft near-duplicate check: same amount + payer + description (or
// settlement parties) within 2 minutes. Returns the matching record
// or null. Callers WARN and let the user proceed — never auto-block.
export function findNearDuplicateExpense(expenses, candidate, windowMs = 120000) {
  const desc = String(candidate?.desc ?? '').trim().toLowerCase();
  return activeRecords(expenses).find((e) => e.id !== candidate.id
    && e.amountPaise === candidate.amountPaise
    && e.payerId === candidate.payerId
    && String(e.desc ?? '').trim().toLowerCase() === desc
    && Math.abs((e.createdAt ?? 0) - (candidate.createdAt ?? Date.now())) <= windowMs) ?? null;
}
export function findNearDuplicateSettlement(settlements, candidate, windowMs = 120000) {
  return activeRecords(settlements).find((s) => s.id !== candidate.id
    && s.amountPaise === candidate.amountPaise
    && s.fromId === candidate.fromId && s.toId === candidate.toId
    && Math.abs((s.createdAt ?? 0) - (candidate.createdAt ?? Date.now())) <= windowMs) ?? null;
}

// Insert a record unless its id already exists (double-submit /
// retry idempotency). Returns the (possibly unchanged) list.
export function insertRecordOnce(list, record) {
  if (!record?.id || (list ?? []).some((r) => r.id === record.id)) return list;
  return [...(list ?? []), record];
}
