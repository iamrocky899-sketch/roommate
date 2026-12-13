// Shared receipt photos — pure helpers (no Firebase imports, unit-tested).
//
// Receipts live in Firestore at groups/{groupId}/receipts/{expenseId} as a
// compressed base64 dataUrl, so every group member sees the same photo
// without paid Firebase Storage. Free Spark Firestore = 1 GiB stored;
// at ~90 KB/photo that is roughly 10,000 receipts.
export const RECEIPT_TARGET_BYTES = 90 * 1024;
export const RECEIPT_MAX_BYTES = 700 * 1024; // hard cap, safely under 1MB doc limit

// Approximate decoded byte size of a base64 data URL.
export function dataUrlBytes(dataUrl) {
  if (typeof dataUrl !== 'string') return 0;
  const comma = dataUrl.indexOf(',');
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

export function receiptTooLarge(dataUrl) {
  return dataUrlBytes(dataUrl) > RECEIPT_MAX_BYTES;
}

// Strip the photo itself from an expense for the group doc; keep the flag
// so other members know a receipt exists in the subcollection.
export function expenseForCloud(expense) {
  const { receipt, ...rest } = expense ?? {};
  // A deleted photo stays deleted: receiptDeletedAt wins over a stale
  // hasReceipt flag unless a new photo was attached afterwards.
  return { ...rest, hasReceipt: Boolean(receipt || (expense?.hasReceipt && !expense?.receiptDeletedAt)) };
}

// Remove only the photo from an expense (the expense itself stays).
// receiptDeletedAt is the tombstone that stops other phones / backups
// from resurrecting the photo; the server doc is deleted separately.
export function removeReceiptFromExpense(expense, now = Date.now()) {
  const { receipt, ...rest } = expense ?? {};
  return { ...rest, hasReceipt: false, receiptDeletedAt: now };
}

// Apply queued server deletions to local groups before upload, so a
// photo deleted while logged out / offline is never re-uploaded when
// the user signs in again. Matching expenses keep existing, photo gone.
export function applyDeletedReceiptQueue(groups, queue) {
  const keys = new Set((queue ?? []).map((d) => `${d.groupId}/${d.expenseId}`));
  if (!keys.size) return groups;
  return (groups ?? []).map((g) => {
    if (!(g.expenses ?? []).some((e) => keys.has(`${g.id}/${e.id}`) && (e.receipt || e.hasReceipt))) return g;
    return { ...g, expenses: g.expenses.map((e) => (keys.has(`${g.id}/${e.id}`)
      ? removeReceiptFromExpense(e, e.receiptDeletedAt ?? Date.now())
      : e)) };
  });
}

// Receipt docs whose expense no longer exists (orphans wasting server
// storage). Only old docs are returned: a brand-new receipt can arrive
// a moment before its expense in the group doc, so recent docs are
// never touched. meta = {expenseId: {updatedAt}} from the listener.
export const ORPHAN_RECEIPT_MIN_AGE_MS = 24 * 60 * 60 * 1000;
export function orphanReceiptIds(group, metaByExpenseId, now = Date.now(),
  minAgeMs = ORPHAN_RECEIPT_MIN_AGE_MS) {
  const expenseIds = new Set((group?.expenses ?? []).map((e) => e.id));
  return Object.entries(metaByExpenseId ?? {})
    .filter(([expenseId, meta]) => !expenseIds.has(expenseId)
      && typeof meta?.updatedAt === 'number'
      && now - meta.updatedAt >= minAgeMs)
    .map(([expenseId]) => expenseId);
}

// Merge receipt docs ({expenseId: dataUrl}) into one group's expenses.
// Returns the same group reference when nothing changed (echo-safe).
export function mergeReceiptsIntoGroup(group, receiptsByExpenseId, metaByExpenseId = {}) {
  if (!group || !receiptsByExpenseId) return group;
  let changed = false;
  const expenses = (group.expenses ?? []).map((e) => {
    const dataUrl = receiptsByExpenseId[e.id];
    const docUpdatedAt = metaByExpenseId[e.id]?.updatedAt ?? 0;
    // Deleted photo: a stale server doc older than the deletion must
    // not bring the photo back.
    if (e.receiptDeletedAt && (!dataUrl || docUpdatedAt <= e.receiptDeletedAt)) {
      if (e.receipt || e.hasReceipt) {
        changed = true;
        return removeReceiptFromExpense(e, e.receiptDeletedAt);
      }
      return e;
    }
    if (dataUrl && (e.receipt !== dataUrl || e.receiptDeletedAt)) {
      changed = true;
      const { receiptDeletedAt, ...rest } = e;
      return { ...rest, receipt: dataUrl, hasReceipt: true };
    }
    if (!dataUrl && e.hasReceipt && !e.receipt) return e; // still loading / local-only
    return e;
  });
  return changed ? { ...group, expenses } : group;
}

// Local receipts waiting to upload: [{groupId, expense}] for signed-in sync.
export function pendingReceipts(groups, alreadySynced) {
  const out = [];
  for (const g of groups ?? []) {
    for (const e of g.expenses ?? []) {
      if (!e.receipt || e.receiptDeletedAt) continue;
      const key = `${g.id}/${e.id}`;
      if (alreadySynced?.get(key) === e.receipt) continue;
      out.push({ groupId: g.id, group: g, expense: e, key });
    }
  }
  return out;
}
