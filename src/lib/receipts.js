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
  return { ...rest, hasReceipt: Boolean(receipt || expense?.hasReceipt) };
}

// Merge receipt docs ({expenseId: dataUrl}) into one group's expenses.
// Returns the same group reference when nothing changed (echo-safe).
export function mergeReceiptsIntoGroup(group, receiptsByExpenseId) {
  if (!group || !receiptsByExpenseId) return group;
  let changed = false;
  const expenses = (group.expenses ?? []).map((e) => {
    const dataUrl = receiptsByExpenseId[e.id];
    if (dataUrl && e.receipt !== dataUrl) {
      changed = true;
      return { ...e, receipt: dataUrl, hasReceipt: true };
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
      if (!e.receipt) continue;
      const key = `${g.id}/${e.id}`;
      if (alreadySynced?.get(key) === e.receipt) continue;
      out.push({ groupId: g.id, group: g, expense: e, key });
    }
  }
  return out;
}
