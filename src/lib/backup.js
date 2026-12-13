// Automatic account backup & restore.
//
// While signed in, the whole app state (shared groups + the separate
// Personal Expenses ledger + settings/profile) is snapshotted to a
// per-user Firestore doc: users/{uid}/backup/main. On a new phone,
// signing in with the same account restores everything automatically;
// when both phones have data, groups merge per-group by updatedAt so
// the newer copy always wins and nothing newer is lost.
//
// Personal Expenses travel in their OWN field (state.personal), never
// inside the shared groups list, so they can never mix with group
// accounts. Receipt photos are stripped (hasReceipt flag kept): shared
// photos live in groups/{id}/receipts and re-fetch on open.
import { normalizeGroup, isPersonalGroup } from './household.js';

export const BACKUP_DOC_LIMIT_BYTES = 950 * 1024;

const stripReceipts = (g) => ({
  ...g,
  expenses: (g.expenses ?? []).map(({ receipt, ...e }) => ({
    ...e,
    // Deleted photo stays deleted in backups too.
    hasReceipt: Boolean(receipt || (e.hasReceipt && !e.receiptDeletedAt)),
  })),
});

export function estimateBackupBytes(docData) {
  return new TextEncoder().encode(JSON.stringify(docData)).length;
}

// Snapshot of the full state for users/{uid}/backup/main.
export function makeAccountBackup(state, { uid, email = '', appVersion = '', now = Date.now(), device = '' } = {}) {
  const groups = state?.groups ?? [];
  const personal = groups.find(isPersonalGroup) ?? null;
  return {
    app: 'roommate',
    kind: 'account-backup',
    version: 1,
    appVersion,
    uid: uid ?? null,
    email,
    device,
    updatedAt: now,
    state: {
      me: state?.me ?? null,
      settings: state?.settings ?? {},
      settingsUpdatedAt: state?.settingsUpdatedAt ?? 0,
      // Shared groups only — personal is separate, always.
      groups: groups.filter((g) => !isPersonalGroup(g)).map(stripReceipts),
      personal: personal ? stripReceipts(personal) : null,
      activeGroupId: state?.activeGroupId ?? null,
      deletedGroupIds: state?.deletedGroupIds ?? [],
    },
  };
}

// Validate a fetched backup doc. Returns it, or null if unusable.
export function parseAccountBackup(docData) {
  if (!docData || typeof docData !== 'object') return null;
  if (docData.app !== 'roommate' || docData.kind !== 'account-backup') return null;
  const s = docData.state;
  if (!s || typeof s !== 'object' || !Array.isArray(s.groups)) return null;
  const validGroup = (g) => g && g.id && Array.isArray(g.members) && g.members.length;
  if (!s.groups.every(validGroup)) return null;
  if (s.personal != null && !validGroup(s.personal)) return null;
  return docData;
}

// Local state counts as empty/new-device when there is no profile yet
// or no group/personal data at all (e.g. profile just created from the
// sign-in account on a fresh install).
export function isEmptyState(state) {
  if (!state?.me) return true;
  return !(state.groups ?? []).length;
}

const groupStamp = (g) => g?.updatedAt ?? 0;
const expenseCount = (g) => (g?.expenses ?? []).length;

// Newer copy wins; on a timestamp tie the copy with more expenses wins
// (never silently drop data). Local receipt photos are preserved.
function pickNewerGroup(local, remote) {
  if (!local) return remote;
  if (!remote) return local;
  const remoteWins = groupStamp(remote) > groupStamp(local)
    || (groupStamp(remote) === groupStamp(local)
      && expenseCount(remote) > expenseCount(local));
  const winner = remoteWins ? remote : local;
  const loser = remoteWins ? local : remote;
  const receipts = new Map((loser.expenses ?? [])
    .filter((e) => e.receipt).map((e) => [e.id, e.receipt]));
  const localReceipts = new Map((local.expenses ?? [])
    .filter((e) => e.receipt).map((e) => [e.id, e.receipt]));
  return {
    ...winner,
    creatorId: winner.creatorId ?? loser.creatorId ?? null,
    creatorUid: winner.creatorUid ?? loser.creatorUid ?? null,
    expenses: (winner.expenses ?? []).map((e) => {
      // A deleted photo (receiptDeletedAt tombstone) must never come
      // back via backup; a local-only photo without a tombstone is
      // preserved so it is not lost before upload.
      if (e.receiptDeletedAt) {
        const { receipt, ...rest } = e;
        return { ...rest, hasReceipt: false };
      }
      const photo = localReceipts.get(e.id) ?? receipts.get(e.id);
      return photo ? { ...e, receipt: photo, hasReceipt: true } : e;
    }),
  };
}

// Merge a backup into local state. Used for auto-restore on a new
// phone (local empty -> full restore) and for two-phones-with-data
// (per-group newer-wins merge). Personal stays separate throughout.
export function mergeAccountBackup(local, backup, { uid = null } = {}) {
  const remote = backup.state;
  const localGroups = local?.groups ?? [];
  const localShared = localGroups.filter((g) => !isPersonalGroup(g));
  const localPersonal = localGroups.find(isPersonalGroup) ?? null;

  const deleted = new Set([
    ...(local?.deletedGroupIds ?? []),
    ...(remote.deletedGroupIds ?? []),
  ]);

  const byId = new Map(localShared.map((g) => [g.id, g]));
  for (const rg of remote.groups ?? []) {
    if (deleted.has(rg.id) && !byId.has(rg.id)) continue; // tombstoned
    byId.set(rg.id, pickNewerGroup(byId.get(rg.id), rg));
  }
  // Tombstoned groups stay deleted on every phone.
  const shared = [...byId.values()].filter((g) => !deleted.has(g.id));

  // Personal: exactly one ledger, newer wins, never merged into groups.
  let personal = pickNewerGroup(localPersonal, remote.personal ?? null);
  if (personal) personal = { ...personal, personal: true };

  const groups = [...shared, ...(personal ? [personal] : [])]
    .map((g) => normalizeGroup(g, (remote.me ?? local?.me)?.id));

  // Profile/settings: from whichever side changed them most recently.
  const remoteSettingsNewer = (remote.settingsUpdatedAt ?? 0) > (local?.settingsUpdatedAt ?? 0);
  const empty = isEmptyState(local);
  const meBase = (empty || remoteSettingsNewer ? remote.me : local.me) ?? local?.me ?? remote.me;
  const me = meBase ? { ...meBase, uid: uid ?? meBase.uid ?? null } : null;
  // Keep member ids consistent: if the restored profile id is not a
  // member anywhere but the uid is, adopt that member id.
  let finalMe = me;
  if (me && uid && !groups.some((g) => g.members.some((m) => m.id === me.id))) {
    const mine = groups.flatMap((g) => g.members).find((m) => m.uid === uid);
    if (mine) finalMe = { ...me, id: mine.id };
  }

  const activeGroupId = groups.some((g) => g.id === local?.activeGroupId)
    ? local.activeGroupId
    : groups.some((g) => g.id === remote.activeGroupId)
      ? remote.activeGroupId
      : groups[0]?.id ?? null;

  return {
    ...local,
    lang: 'english',
    me: finalMe,
    settings: (empty || remoteSettingsNewer)
      ? { ...(local?.settings ?? {}), ...(remote.settings ?? {}) }
      : (local?.settings ?? remote.settings ?? {}),
    settingsUpdatedAt: Math.max(local?.settingsUpdatedAt ?? 0, remote.settingsUpdatedAt ?? 0),
    groups,
    activeGroupId,
    deletedGroupIds: [...deleted],
  };
}
