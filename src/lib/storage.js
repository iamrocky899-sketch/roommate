// RoomMate Storage Monitoring & Safe Archiving (Phase F) — pure
// functions, integer paise, no mutation of input data.
//
// Design (within the current data model, no migration, no new
// Firestore rules needed):
//   * Size is estimated LOCALLY from the JSON bytes of the
//     cloud-shaped group document (receipt photos stripped — they
//     live in the receipts subcollection). It is an estimate, not
//     the exact server-side size; Firestore's hard limit is 1 MiB
//     per document and RoomMate warns at ~950 KB, matching the
//     existing sync guard in lib/cloud.js.
//   * Archiving NEVER deletes or moves records. After a verified
//     backup export and explicit user confirmation, a period is
//     marked archived: its records stay in place, fully accessible
//     in a read-only history view, and balances / historical totals
//     are unchanged by construction. Restore simply lifts the lock.
//   * Guided rollover is the storage relief valve: the old group is
//     frozen read-only (still accessible) and a fresh group with the
//     same members starts the new period, so the new document is
//     small. Nothing is deleted; the old group can be restored.
//   * Personal Expenses / Personal Budgets are never archived here:
//     every function refuses personal ledgers, and normalizeGroup
//     strips archive fields from them.
export const FIRESTORE_DOC_LIMIT_BYTES = 1024 * 1024; // 1 MiB hard limit
export const STORAGE_WARN_BYTES = 950 * 1024; // warn ~950 KB (sync guard)
export const STORAGE_NOTICE_BYTES = 760 * 1024; // early notice at 80% of warn

const isValidPeriod = (p) => /^\d{4}-(0[1-9]|1[0-2])$/.test(p ?? '');
export { isValidPeriod as isValidArchivePeriod };

const periodOfMs = (ms) => {
  const d = new Date(ms ?? 0);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
export const currentPeriod = (now = new Date()) =>
  periodOfMs(now instanceof Date ? now.getTime() : now);

// The shape that actually travels to Firestore: receipt photos are
// replaced by the hasReceipt flag (photos live in the subcollection).
export function cloudShapedGroup(group) {
  if (!group || typeof group !== 'object') return {};
  const { memberUids, budget, ...rest } = group;
  return {
    ...rest,
    ...(group.personal && budget ? { budget } : {}),
    expenses: (group.expenses ?? []).map(({ receipt, ...e }) => ({
      ...e,
      hasReceipt: Boolean(receipt || (e.hasReceipt && !e.receiptDeletedAt)),
    })),
  };
}

export function estimateGroupBytes(group) {
  return new TextEncoder().encode(JSON.stringify(cloudShapedGroup(group))).length;
}

export function formatBytes(bytes) {
  const b = Math.max(0, Math.floor(Number(bytes) || 0));
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10 * 1024 ? 1 : 0)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

export function recordCounts(group) {
  const g = group ?? {};
  const hh = g.household ?? {};
  return {
    expenses: (g.expenses ?? []).length,
    settlements: (g.settlements ?? []).length,
    chat: (g.chat ?? []).length,
    comments: (g.expenses ?? []).reduce((s, e) => s + (e.comments ?? []).length, 0),
    rent: (hh.rent ?? []).length,
    foodContributions: (hh.food?.contributions ?? []).length,
    grocery: (hh.grocery ?? []).length,
  };
}

// Local size estimate + warning level. Cheap: one JSON pass over data
// already on the phone, no Firestore reads. Callers memoize on the
// group object so it does not rerun on every render.
export function storageStatus(group) {
  const bytes = estimateGroupBytes(group);
  const level = bytes >= FIRESTORE_DOC_LIMIT_BYTES ? 'critical'
    : bytes >= STORAGE_WARN_BYTES ? 'warning'
      : bytes >= STORAGE_NOTICE_BYTES ? 'notice' : 'ok';
  const recommendation = level === 'critical'
    ? 'This group is at Firestore\'s 1 MiB document limit and may stop syncing. '
      + 'Download a verified archive backup now, then use guided rollover to start '
      + 'a fresh group for the new period. Nothing will be deleted.'
    : level === 'warning'
      ? 'This group is near the ~950 KB safe limit (Firestore allows 1 MiB per '
        + 'document). Archive old months after a verified backup, and consider '
        + 'guided rollover to a fresh group for the new period.'
      : level === 'notice'
        ? 'This group is growing. Archiving old months (after a verified backup) '
          + 'keeps history read-only and safe; guided rollover starts a fresh '
          + 'group when you are ready.'
        : 'Storage is healthy. No action needed.';
  return {
    bytes,
    sizeText: formatBytes(bytes),
    limitBytes: FIRESTORE_DOC_LIMIT_BYTES,
    warnBytes: STORAGE_WARN_BYTES,
    percentOfLimit: Math.round((bytes / FIRESTORE_DOC_LIMIT_BYTES) * 1000) / 10,
    level,
    isEstimate: true,
    recommendation,
    counts: recordCounts(group),
  };
}

// --- Archive state ---------------------------------------------------------
// group.archives: [{ id, throughPeriod, archivedAt, archivedBy,
//   counts, totalsPaise, checksum, backupVerified, restoredAt? }]
// group.archivedThrough: 'YYYY-MM' | null (records up to and including
//   this period are read-only)
// group.archivedAt: ms | null (whole group frozen by guided rollover)
export function normalizeArchiveState(group) {
  if (!group || group.personal) {
    return { archives: [], archivedThrough: null, archivedAt: null };
  }
  const archives = (Array.isArray(group.archives) ? group.archives : [])
    .filter((a) => a && a.id && isValidPeriod(a.throughPeriod))
    .map((a) => ({
      ...a,
      archivedAt: Number.isFinite(a.archivedAt) ? a.archivedAt : 0,
      restoredAt: Number.isFinite(a.restoredAt) ? a.restoredAt : null,
    }));
  const active = archives.filter((a) => !a.restoredAt);
  const entryThrough = active.reduce(
    (max, a) => (a.throughPeriod > (max ?? '') ? a.throughPeriod : max), null);
  const archivedAt = Number.isFinite(group.archivedAt) && group.archivedAt > 0
    ? group.archivedAt : null;
  return {
    archives,
    // Derived from active entries so a restore on another phone
    // (merged entry with restoredAt) lifts the lock everywhere. A
    // whole-group rollover freeze also keeps its through-period.
    archivedThrough: archivedAt && isValidPeriod(group.archivedThrough)
      && group.archivedThrough > (entryThrough ?? '')
      ? group.archivedThrough : entryThrough,
    archivedAt,
  };
}

export const isGroupReadOnly = (group) => Boolean(group?.archivedAt);
export const isPeriodArchived = (group, period) =>
  Boolean(group?.archivedAt)
  || (isValidPeriod(period) && Boolean(group?.archivedThrough)
    && period <= group.archivedThrough);
export const recordPeriod = (record) =>
  isValidPeriod(record?.period) ? record.period : periodOfMs(record?.createdAt);
export const isRecordArchived = (group, record) =>
  isPeriodArchived(group, recordPeriod(record));

// Merge archive entries from two phones: union by id, a restored
// entry wins over a still-archived copy of the same entry.
export function mergeArchives(local, remote) {
  const byId = new Map();
  for (const a of [...(local ?? []), ...(remote ?? [])]) {
    if (!a?.id) continue;
    const prev = byId.get(a.id);
    if (!prev || (a.restoredAt && !prev.restoredAt)) byId.set(a.id, a);
  }
  const archives = [...byId.values()]
    .sort((x, y) => (x.archivedAt ?? 0) - (y.archivedAt ?? 0));
  const active = archives.filter((a) => !a.restoredAt && isValidPeriod(a.throughPeriod));
  return {
    archives,
    archivedThrough: active.reduce(
      (max, a) => (a.throughPeriod > (max ?? '') ? a.throughPeriod : max), null),
  };
}

// --- Archive summary / backup verification ---------------------------------
// FNV-1a checksum over a canonical projection of the records being
// archived (ids, amounts, timestamps, member references). Detects a
// corrupted or mismatched backup file before anything is archived.
function checksumOf(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `fnv1a-${hash.toString(16).padStart(8, '0')}-${text.length}`;
}

const inPeriod = (record, through) => recordPeriod(record) <= through;

export function archiveSummary(group, throughPeriod) {
  const g = group ?? {};
  const hh = g.household ?? {};
  const pick = (list) => (list ?? []).filter((r) => r?.id && inPeriod(r, throughPeriod));
  const expenses = pick(g.expenses);
  const settlements = pick(g.settlements);
  const rent = pick(hh.rent);
  const food = pick(hh.food?.contributions);
  const active = (list) => list.filter((r) => !r.deletedAt);
  const sum = (list, f) => list.reduce((s, r) => s + (f(r) || 0), 0);
  const canonical = JSON.stringify({
    e: expenses.map((e) => [e.id, e.amountPaise, e.payerId, e.createdAt, e.deletedAt ?? 0]),
    s: settlements.map((s) => [s.id, s.amountPaise, s.fromId, s.toId, s.createdAt, s.deletedAt ?? 0]),
    r: rent.map((r) => [r.id, r.amountPaise, r.paidPaise ?? 0, r.memberId, r.period]),
    f: food.map((c) => [c.id, c.amountPaise, c.memberId, c.period ?? '', c.createdAt]),
  });
  return {
    throughPeriod,
    counts: {
      expenses: expenses.length,
      settlements: settlements.length,
      rent: rent.length,
      foodContributions: food.length,
    },
    totalsPaise: {
      expenses: sum(active(expenses), (e) => e.amountPaise),
      settlements: sum(active(settlements), (s) => s.amountPaise),
      rentAssigned: sum(rent, (r) => r.amountPaise),
      rentPaid: sum(rent, (r) => Math.min(r.paidPaise ?? 0, r.amountPaise ?? 0)),
      foodContributions: sum(food, (c) => c.amountPaise),
    },
    checksum: checksumOf(canonical),
  };
}

// Recoverable archive backup file: full cloud-shaped group snapshot
// plus the summary that verification recomputes. Receipt photos are
// not duplicated (they stay in the receipts subcollection).
export function makeArchiveBackup(group, throughPeriod, now = Date.now()) {
  if (!group || group.personal) {
    throw new Error('Personal Expenses are never archived with a group.');
  }
  if (!isValidPeriod(throughPeriod)) throw new Error('Choose a valid month to archive up to.');
  const summary = archiveSummary(group, throughPeriod);
  return {
    app: 'roommate',
    kind: 'group-archive-backup',
    version: 1,
    groupId: group.id,
    groupName: group.name ?? '',
    throughPeriod,
    exportedAt: new Date(now).toISOString(),
    counts: summary.counts,
    totalsPaise: summary.totalsPaise,
    checksum: summary.checksum,
    group: cloudShapedGroup(group),
  };
}

// Verify a backup file: structure, internal checksum/counts/totals,
// and (when `group` is given) that it matches the current group
// records for the period. Any mismatch -> not ok -> archive cancels.
export function verifyArchiveBackup(backup, group = null) {
  const errors = [];
  if (!backup || typeof backup !== 'object') errors.push('Backup file is missing or damaged.');
  else if (backup.app !== 'roommate' || backup.kind !== 'group-archive-backup') {
    errors.push('This is not a RoomMate archive backup file.');
  } else if (!backup.group || backup.group.id !== backup.groupId
    || !Array.isArray(backup.group.members)) {
    errors.push('Archive backup group data is damaged.');
  } else if (!isValidPeriod(backup.throughPeriod)) {
    errors.push('Archive backup month is invalid.');
  } else {
    const recomputed = archiveSummary(backup.group, backup.throughPeriod);
    if (recomputed.checksum !== backup.checksum) {
      errors.push('Archive backup checksum does not match — the file may be corrupted.');
    }
    if (JSON.stringify(recomputed.counts) !== JSON.stringify(backup.counts)) {
      errors.push('Archive backup record counts do not match.');
    }
    if (JSON.stringify(recomputed.totalsPaise) !== JSON.stringify(backup.totalsPaise)) {
      errors.push('Archive backup totals do not match.');
    }
    if (group) {
      if (group.personal) errors.push('Personal Expenses are never archived with a group.');
      if (backup.groupId !== group.id) errors.push('Archive backup belongs to a different group.');
      const current = archiveSummary(group, backup.throughPeriod);
      if (current.checksum !== backup.checksum) {
        errors.push('Group records changed after the backup was taken. '
          + 'Download a fresh archive backup and try again.');
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

// Archive up to a period. Records are NOT deleted or moved — the
// period becomes read-only. Requires explicit confirmation and a
// verified backup; otherwise it throws and nothing changes.
// Idempotent: archiving an already-archived period is a no-op.
export function archivePeriod(group, {
  throughPeriod, backup, confirmed, now = Date.now(), byId = null, archiveId = null,
} = {}) {
  if (!group || group.personal) {
    throw new Error('Personal Expenses are never archived with a group.');
  }
  if (!isValidPeriod(throughPeriod)) throw new Error('Choose a valid month to archive up to.');
  if (!confirmed) throw new Error('Archive cancelled — confirmation is required.');
  const check = verifyArchiveBackup(backup, group);
  if (!check.ok || backup.throughPeriod !== throughPeriod) {
    throw new Error(`Archive cancelled — backup verification failed. ${check.errors.join(' ')}`.trim());
  }
  const state = normalizeArchiveState(group);
  if (state.archivedThrough && state.archivedThrough >= throughPeriod) return group;
  const entry = {
    id: archiveId ?? `arc-${group.id}-${throughPeriod}-${now}`,
    throughPeriod,
    archivedAt: now,
    archivedBy: byId,
    counts: backup.counts,
    totalsPaise: backup.totalsPaise,
    checksum: backup.checksum,
    backupVerified: true,
    restoredAt: null,
  };
  return {
    ...group,
    archives: [...state.archives, entry],
    archivedThrough: throughPeriod,
    archivedAt: state.archivedAt,
  };
}

// Restore = lift the read-only lock for one archive entry. Records
// never moved, so balances/totals are identical and no duplicate
// can be created.
export function restoreArchive(group, archiveId, now = Date.now()) {
  if (!group || group.personal) {
    throw new Error('Personal Expenses are never archived with a group.');
  }
  const state = normalizeArchiveState(group);
  if (!state.archives.some((a) => a.id === archiveId && !a.restoredAt)) return group;
  const archives = state.archives.map((a) =>
    (a.id === archiveId ? { ...a, restoredAt: now } : a));
  const merged = mergeArchives(archives, []);
  return {
    ...group,
    archives: merged.archives,
    archivedThrough: merged.archivedThrough,
    // A whole-group rollover freeze lifts only when every archive
    // entry is restored.
    archivedAt: merged.archivedThrough ? state.archivedAt : null,
  };
}

const unionById = (local, remote) => {
  const byId = new Map();
  for (const r of local ?? []) if (r?.id) byId.set(r.id, r);
  let added = 0;
  for (const r of remote ?? []) {
    if (r?.id && !byId.has(r.id)) { byId.set(r.id, r); added += 1; }
  }
  return { list: [...byId.values()], added };
};

// Recovery path: merge records from an archive backup file back into
// the group (e.g. after accidental edits on another phone). Union by
// record id — restoring twice never duplicates a record, ids /
// timestamps / member references are preserved exactly.
export function restoreFromArchiveBackup(group, backup) {
  if (!group || group.personal) {
    throw new Error('Personal Expenses are never archived with a group.');
  }
  const check = verifyArchiveBackup(backup);
  if (!check.ok) {
    throw new Error(`Restore cancelled — backup verification failed. ${check.errors.join(' ')}`.trim());
  }
  if (backup.groupId !== group.id) {
    throw new Error('Restore cancelled — this archive backup belongs to a different group.');
  }
  const src = backup.group;
  const expenses = unionById(group.expenses, src.expenses);
  const settlements = unionById(group.settlements, src.settlements);
  const chat = unionById(group.chat, src.chat);
  const rent = unionById(group.household?.rent, src.household?.rent);
  const grocery = unionById(group.household?.grocery, src.household?.grocery);
  const food = unionById(
    group.household?.food?.contributions, src.household?.food?.contributions);
  const archives = mergeArchives(group.archives, src.archives);
  return {
    group: {
      ...group,
      expenses: expenses.list,
      settlements: settlements.list,
      chat: chat.list,
      formerMembers: { ...(src.formerMembers ?? {}), ...(group.formerMembers ?? {}) },
      household: {
        ...(group.household ?? {}),
        rent: rent.list,
        grocery: grocery.list,
        food: { ...(group.household?.food ?? {}), contributions: food.list },
      },
      archives: archives.archives,
      archivedThrough: archives.archivedThrough,
    },
    added: {
      expenses: expenses.added,
      settlements: settlements.added,
      chat: chat.added,
      rent: rent.added,
      grocery: grocery.added,
      foodContributions: food.added,
    },
  };
}

// Guided rollover: freeze the old group read-only (fully accessible,
// nothing deleted) and start a fresh group with the same members for
// the new period. Recurring definitions carry over with lastAdded
// set to the current month so they never backfill the old period.
export function rolloverGroup(group, {
  newGroupId, code, now = Date.now(), name = null, backup = null, byId = null,
} = {}) {
  if (!group || group.personal) {
    throw new Error('Personal Expenses are never archived with a group.');
  }
  if (!newGroupId) throw new Error('A new group id is required for rollover.');
  const period = currentPeriod(now);
  const year = period.slice(0, 4);
  // A supplied backup must verify, or rollover cancels like archive.
  let backupVerified = false;
  if (backup) {
    const check = verifyArchiveBackup(backup, group);
    if (!check.ok) {
      throw new Error(`Rollover cancelled — backup verification failed. ${check.errors.join(' ')}`.trim());
    }
    backupVerified = true;
  }
  const summary = archiveSummary(group, period);
  const state = normalizeArchiveState(group);
  const hasActiveEntry = state.archives.some(
    (a) => !a.restoredAt && a.throughPeriod >= period);
  const archivedGroup = {
    ...group,
    archivedAt: now,
    archivedThrough: group.archivedThrough && group.archivedThrough > period
      ? group.archivedThrough : period,
    archives: hasActiveEntry ? state.archives : [...state.archives, {
      id: `arc-rollover-${group.id}-${period}-${now}`,
      throughPeriod: period,
      archivedAt: now,
      archivedBy: byId,
      counts: summary.counts,
      totalsPaise: summary.totalsPaise,
      checksum: summary.checksum,
      backupVerified,
      restoredAt: null,
      rollover: true,
    }],
  };
  const newGroup = {
    id: newGroupId,
    name: name ?? `${group.name} ${year}`,
    type: group.type ?? 'Flat / Roommates',
    personal: false,
    code: code ?? null,
    members: (group.members ?? []).map((m) => ({ ...m })),
    adminId: group.adminId ?? group.members?.[0]?.id ?? null,
    creatorId: group.creatorId ?? group.members?.[0]?.id ?? null,
    creatorUid: group.creatorUid ?? null,
    expenses: [],
    settlements: [],
    chat: [],
    recurring: (group.recurring ?? []).map((r) => ({ ...r, lastAdded: period })),
    household: {
      rent: [],
      grocery: [],
      food: { mode: 'fixed', dailyPaise: 0, period, days: {}, contributions: [], archive: [] },
    },
    formerMembers: {},
    removedMemberIds: [],
    archives: [],
    archivedThrough: null,
    archivedAt: null,
    rolledOverFrom: group.id,
    revision: 0,
    updatedAt: now,
  };
  return { archivedGroup, newGroup };
}

// Read-only history view data: archived records, newest first.
export function archivedRecords(group, limit = 30) {
  if (!group?.archivedThrough && !group?.archivedAt) {
    return { expenses: [], settlements: [], counts: { expenses: 0, settlements: 0 } };
  }
  const expenses = (group.expenses ?? [])
    .filter((e) => isRecordArchived(group, e))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  const settlements = (group.settlements ?? [])
    .filter((s) => isRecordArchived(group, s))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return {
    expenses: expenses.slice(0, limit),
    settlements: settlements.slice(0, limit),
    counts: { expenses: expenses.length, settlements: settlements.length },
  };
}
