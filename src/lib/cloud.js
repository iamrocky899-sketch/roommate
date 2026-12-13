// RoomMate cloud sync — Firebase Auth (Google) + Cloud Firestore.
// Local-first: the app works fully logged-out; signing in uploads local
// groups and keeps them live-synced across phones.
//
// Firestore model:
//   groups/{groupId}      whole group object + memberUids[] + inviteCode
//                         + updatedAt (ms) + updatedBy (uid)
//                         (expenses carry hasReceipt flag, never the photo)
//   groups/{groupId}/receipts/{expenseId}
//                         { dataUrl, uploadedBy, updatedAt } — shared receipt
//                         photo (~90KB compressed), visible to all members,
//                         no paid Firebase Storage needed
//   inviteCodes/{code}    { groupId } — join lookup
//   users/{uid}/backup/main
//                         full account backup snapshot (shared groups +
//                         separate Personal ledger + settings/profile),
//                         auto-saved while signed in, auto-restored on
//                         sign-in on a new phone. Only the owner uid
//                         can read/write it (see firestore.rules).
import { initializeApp } from 'firebase/app';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  signInWithCredential,
  getRedirectResult, signOut, onAuthStateChanged,
  signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendPasswordResetEmail, updateProfile,
} from 'firebase/auth';
import {
  initializeFirestore, getFirestore, persistentLocalCache,
  doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, arrayUnion,
  collection, query, where, onSnapshot, enableNetwork, disableNetwork,
} from 'firebase/firestore';
import { firebaseConfig } from './firebaseConfig.js';
import { expenseForCloud, receiptTooLarge } from './receipts.js';
import {
  makeAccountBackup, parseAccountBackup, estimateBackupBytes, BACKUP_DOC_LIMIT_BYTES,
} from './backup.js';

let app = null;
let auth = null;
let db = null;

function ensure() {
  if (app) return;
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  try {
    // Offline persistence so sync survives no-network periods.
    db = initializeFirestore(app, { localCache: persistentLocalCache() });
  } catch {
    db = getFirestore(app);
  }
  // Complete a redirect sign-in if we just came back from one.
  getRedirectResult(auth).catch(() => {});
}

// Battery: Firestore network is switched off while the app is in the
// background (no listeners/polling draining battery), back on when the
// app is opened again. Writes made offline queue in the local cache.
export async function setCloudNetwork(on) {
  ensure();
  try { await (on ? enableNetwork(db) : disableNetwork(db)); } catch { /* ignore */ }
}

export function onAuth(cb) {
  ensure();
  return onAuthStateChanged(auth, (u) => cb(u ? {
    uid: u.uid, name: u.displayName ?? '', email: u.email ?? '',
    photo: u.photoURL ?? '',
  } : null));
}

// True inside the Android APK (Capacitor), false in a normal browser.
export function isNativeApp() {
  return Boolean(globalThis.Capacitor?.isNativePlatform?.());
}

// Native Google sign-in (Android app): Google blocks OAuth inside a
// WebView (disallowed_useragent), so the APK uses the phone's real
// Google account picker via @codetrix-studio/capacitor-google-auth,
// then signs into Firebase with that ID token — same Firebase uid as
// web Google sign-in, so sync/backup just work.
// Needs the Firebase WEB client ID in capacitor.config.json
// (plugins.GoogleAuth.androidClientId) + the app's SHA-1 registered
// in Firebase Console; see README "Native Google Sign-In (Android)".
async function signInGoogleNative() {
  const { GoogleAuth } = await import('@codetrix-studio/capacitor-google-auth');
  let googleUser;
  try {
    googleUser = await GoogleAuth.signIn();
  } catch (err) {
    // Plugin rejects with Google status codes: 12501 = user cancelled,
    // 10 = developer error (SHA-1 / client ID not registered yet),
    // 7 = network error. Map to codes lib/authMessages.js understands.
    const raw = String(err?.code ?? err?.message ?? '');
    const code = raw.includes('12501') ? 'auth/cancelled-popup-request'
      : raw.includes('7') && /network/i.test(raw) ? 'auth/network-request-failed'
        : 'auth/google-native-failed';
    const mapped = new Error(err?.message ?? 'Google sign-in failed');
    mapped.code = code;
    throw mapped;
  }
  const idToken = googleUser?.authentication?.idToken;
  if (!idToken) {
    const err = new Error('Google did not return an ID token');
    err.code = 'auth/google-native-failed';
    throw err;
  }
  await signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
}

export async function signInGoogle() {
  ensure();
  if (isNativeApp()) {
    await signInGoogleNative();
    return;
  }
  const provider = new GoogleAuthProvider();
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    if (['auth/popup-blocked', 'auth/popup-closed-by-user',
      'auth/cancelled-popup-request', 'auth/operation-not-supported-in-this-environment']
      .includes(err?.code)) {
      await signInWithRedirect(auth, provider);
    } else {
      throw err;
    }
  }
}

// Email + password sign-in. NOTE: the Email/Password provider must be
// enabled in Firebase Console (Authentication -> Sign-in method);
// until then Firebase throws auth/operation-not-allowed and the UI
// shows a clear English message (see lib/authMessages.js).
export async function signInEmail(email, password) {
  ensure();
  await signInWithEmailAndPassword(auth, email.trim(), password);
}

export async function createAccountEmail(email, password, name) {
  ensure();
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (name?.trim()) {
    try { await updateProfile(cred.user, { displayName: name.trim() }); }
    catch { /* name is cosmetic; account is created */ }
  }
}

export async function resetPasswordEmail(email) {
  ensure();
  await sendPasswordResetEmail(auth, email.trim());
}

export async function signOutCloud() {
  ensure();
  await signOut(auth);
  if (isNativeApp()) {
    // Also forget the native Google account so the account picker
    // shows again next time (best-effort; Firebase is already out).
    try {
      const { GoogleAuth } = await import('@codetrix-studio/capacitor-google-auth');
      await GoogleAuth.signOut();
    } catch { /* ignore */ }
  }
}

// Firestore hard limit is 1 MiB per document. A year of group data is
// far below this; the guard turns a silent sync failure into a clear
// message long before the limit if chat/comments grow for years.
export const GROUP_DOC_LIMIT_BYTES = 950 * 1024;
export function estimateDocBytes(docData) {
  return new TextEncoder().encode(JSON.stringify(docData)).length;
}

// Strip local-only fields before writing; keep the group shape intact.
export function groupDocForCloud(group, uid) {
  const { memberUids, ...rest } = group;
  // Access follows current members: a removed member's uid drops out.
  // Receipt photos live in the receipts subcollection; the group doc only
  // carries hasReceipt so it stays far under the 1MB doc limit.
  const memberUidList = (group.members ?? []).map((m) => m.uid).filter(Boolean);
  // The creator uid always travels with the group — the delete right
  // is checked from it in the rules. If known, it is creatorUid.
  const creatorMember = (group.members ?? []).find((m) => m.id === group.creatorId);
  return {
    ...rest,
    creatorUid: group.creatorUid ?? creatorMember?.uid ?? null,
    expenses: (group.expenses ?? []).map(expenseForCloud),
    inviteCode: group.code,
    memberUids: [...new Set([...memberUidList, uid])],
    updatedAt: group.updatedAt ?? Date.now(),
    updatedBy: uid,
  };
}

export async function deleteCloudGroup(group) {
  ensure();
  // Receipts subcollection first (Firestore does not cascade deletes).
  // Errors are NOT swallowed: if a receipt photo cannot be deleted
  // from the server, the group must stay, otherwise the photos would
  // be orphaned on the server forever (rules need the group doc).
  const snap = await getDocs(collection(db, 'groups', group.id, 'receipts'));
  await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
  // Invite code before the group: its rules get() the group doc, so
  // if the group goes first, the code cannot be deleted.
  if (group.code) {
    try { await deleteDoc(doc(db, 'inviteCodes', group.code)); } catch { /* already gone */ }
  }
  await deleteDoc(doc(db, 'groups', group.id));
}

export async function uploadGroup(group, uid) {
  ensure();
  const data = groupDocForCloud(group, uid);
  if (estimateDocBytes(data) > GROUP_DOC_LIMIT_BYTES) {
    throw new Error('This group has grown too large to sync (over ~950 KB). '
      + 'Please take a JSON backup from Settings, then start a fresh group for the new period.');
  }
  await setDoc(doc(db, 'groups', group.id), data);
  if (group.personal) {
    // Personal Expenses are private and solo: never publish an invite
    // code for them, so nobody can ever join the personal ledger.
    // (Also removes a code an older app version may have published.)
    if (group.code) {
      try { await deleteDoc(doc(db, 'inviteCodes', group.code)); } catch { /* none */ }
    }
  } else if (group.code) {
    await setDoc(doc(db, 'inviteCodes', group.code), { groupId: group.id });
  }
  return data;
}

export async function uploadAll(groups, uid) {
  const out = [];
  const receiptErrors = [];
  for (const g of groups) {
    out.push(await uploadGroup(g, uid));
    for (const e of g.expenses ?? []) {
      if (!e.receipt || e.receiptDeletedAt) continue;
      try { await uploadReceipt(g.id, e, uid); }
      catch (err) { receiptErrors.push({ groupId: g.id, expenseId: e.id, err }); }
    }
  }
  return { groups: out, receiptErrors };
}

// --- Shared receipt photos -------------------------------------------------
// One doc per expense receipt. Throws an English message when too large.
export async function uploadReceipt(groupId, expense, uid) {
  ensure();
  if (!expense?.receipt) return;
  if (receiptTooLarge(expense.receipt)) {
    throw new Error('Receipt photo is too large — please attach a smaller photo so everyone can see it.');
  }
  await setDoc(doc(db, 'groups', groupId, 'receipts', expense.id), {
    dataUrl: expense.receipt,
    uploadedBy: uid,
    updatedAt: Date.now(),
  });
}

export async function deleteReceipt(groupId, expenseId) {
  ensure();
  await deleteDoc(doc(db, 'groups', groupId, 'receipts', expenseId));
}

// Live listener for one group's receipts:
// cb({expenseId: dataUrl}, {expenseId: {updatedAt, uploadedBy}}).
// The meta lets the app spot deleted/orphan receipt docs safely.
export function watchReceipts(groupId, cb, onError) {
  ensure();
  return onSnapshot(collection(db, 'groups', groupId, 'receipts'), (snap) => {
    const byExpense = {};
    const metaByExpense = {};
    for (const d of snap.docs) {
      const { dataUrl, updatedAt, uploadedBy } = d.data();
      metaByExpense[d.id] = { updatedAt: updatedAt ?? null, uploadedBy: uploadedBy ?? null };
      if (typeof dataUrl === 'string' && dataUrl) byExpense[d.id] = dataUrl;
    }
    cb(byExpense, metaByExpense);
  }, (err) => onError?.(err));
}

// Live listener: every group this uid belongs to.
export function watchGroups(uid, cb, onError) {
  ensure();
  const q = query(collection(db, 'groups'), where('memberUids', 'array-contains', uid));
  return onSnapshot(q, (snap) => {
    cb(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
  }, (err) => onError?.(err));
}

// Merge remote groups into local: remote wins when its updatedAt is newer;
// purely-local groups (not yet uploaded) are kept.
export function mergeGroups(local, remote) {
  const byId = new Map(local.map((g) => [g.id, g]));
  for (const r of remote) {
    const l = byId.get(r.id);
    // Strictly-newer remote wins; equal timestamps keep local (echo-safe).
    if (!l || (r.updatedAt ?? 0) > (l.updatedAt ?? 0)) {
      // Preserve local-only receipt photos the cloud copy doesn't carry.
      const receipts = new Map((l?.expenses ?? [])
        .filter((e) => e.receipt).map((e) => [e.id, e.receipt]));
      byId.set(r.id, {
        ...r,
        // Never lose creator fields: keep the local ones if remote lacks them.
        creatorId: r.creatorId ?? l?.creatorId ?? null,
        creatorUid: r.creatorUid ?? l?.creatorUid ?? null,
        // A receipt deleted by any member carries receiptDeletedAt
        // in the newer group doc: it must disappear here too — never
        // resurrect it from the local copy or re-upload it. Without
        // the tombstone, a local-only photo (not uploaded yet) is
        // preserved so a rename by another member cannot lose it.
        expenses: (r.expenses ?? []).map((e) => (!e.receiptDeletedAt && receipts.has(e.id)
          ? { ...e, receipt: receipts.get(e.id), hasReceipt: true }
          : { ...e, hasReceipt: Boolean(e.hasReceipt && !e.receiptDeletedAt) })),
      });
    }
  }
  return [...byId.values()];
}

// Join a group by invite code. Adds uid to memberUids and self as a member
// (matched by member.uid) if not already present. Returns the group object.
export async function joinByCode(code, user, me) {
  ensure();
  const inviteSnap = await getDoc(doc(db, 'inviteCodes', code));
  if (!inviteSnap.exists()) return null;
  const { groupId } = inviteSnap.data();
  const ref = doc(db, 'groups', groupId);
  await updateDoc(ref, { memberUids: arrayUnion(user.uid) });
  const snap = await getDoc(ref);
  if (!snap.exists()) return null;
  const group = { ...snap.data(), id: snap.id };
  const already = group.members?.some((m) => m.uid === user.uid);
  if (!already) {
    const takenIds = new Set((group.members ?? []).map((m) => m.id));
    const myId = me?.id && !takenIds.has(me.id) ? me.id : user.uid;
    group.members = [...(group.members ?? []),
      { id: myId, name: user.name || me?.name || 'Friend', upiId: me?.upiId ?? '', uid: user.uid }];
    // A new member shares future recurring expenses too.
    group.recurring = (group.recurring ?? []).map((r) => ({
      ...r, participantIds: [...new Set([...(r.participantIds ?? []), myId])],
    }));
    group.updatedAt = Date.now();
    group.updatedBy = user.uid;
    await setDoc(ref, group);
  }
  if (group.code) {
    await setDoc(doc(db, 'inviteCodes', group.code), { groupId: group.id });
  }
  return group;
}

// --- Automatic account backup & restore -----------------------------------
// users/{uid}/backup/main — the whole app state for this account.
// Signing in on another phone restores it; see lib/backup.js for the
// merge rules (per-group newer-wins, personal always separate).
export async function uploadAccountBackup(state, user, appVersion = '') {
  ensure();
  const data = makeAccountBackup(state, {
    uid: user.uid,
    email: user.email ?? '',
    appVersion,
    device: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 120) : '',
  });
  if (estimateBackupBytes(data) > BACKUP_DOC_LIMIT_BYTES) {
    throw new Error('Your backup has grown too large for automatic cloud backup '
      + '(over ~950 KB). Please download a backup file from Settings and save it '
      + 'to Google Drive, then start a fresh group for the new period.');
  }
  await setDoc(doc(db, 'users', user.uid, 'backup', 'main'), data);
  return data;
}

export async function fetchAccountBackup(uid) {
  ensure();
  const snap = await getDoc(doc(db, 'users', uid, 'backup', 'main'));
  if (!snap.exists()) return null;
  return parseAccountBackup(snap.data());
}
