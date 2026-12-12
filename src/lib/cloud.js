// RoomMate cloud sync — Firebase Auth (Google) + Cloud Firestore.
// Local-first: the app works fully logged-out; signing in uploads local
// groups and keeps them live-synced across phones.
//
// Firestore model:
//   groups/{groupId}      whole group object + memberUids[] + inviteCode
//                         + updatedAt (ms) + updatedBy (uid)
//   inviteCodes/{code}    { groupId } — join lookup
import { initializeApp } from 'firebase/app';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, signOut, onAuthStateChanged,
} from 'firebase/auth';
import {
  initializeFirestore, getFirestore, persistentLocalCache,
  doc, setDoc, getDoc, updateDoc, arrayUnion,
  collection, query, where, onSnapshot,
} from 'firebase/firestore';
import { firebaseConfig } from './firebaseConfig.js';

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

export function onAuth(cb) {
  ensure();
  return onAuthStateChanged(auth, (u) => cb(u ? {
    uid: u.uid, name: u.displayName ?? '', email: u.email ?? '',
    photo: u.photoURL ?? '',
  } : null));
}

export async function signInGoogle() {
  ensure();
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

export async function signOutCloud() {
  ensure();
  await signOut(auth);
}

// Strip local-only fields before writing; keep the group shape intact.
function groupDoc(group, uid) {
  const { memberUids, ...rest } = group;
  return {
    ...rest,
    inviteCode: group.code,
    memberUids: [...new Set([...(memberUids ?? []), uid])],
    updatedAt: Date.now(),
    updatedBy: uid,
  };
}

export async function uploadGroup(group, uid) {
  ensure();
  const data = groupDoc(group, uid);
  await setDoc(doc(db, 'groups', group.id), data);
  if (group.code) {
    await setDoc(doc(db, 'inviteCodes', group.code), { groupId: group.id });
  }
  return data;
}

export async function uploadAll(groups, uid) {
  const out = [];
  for (const g of groups) out.push(await uploadGroup(g, uid));
  return out;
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
    if (!l || (r.updatedAt ?? 0) >= (l.updatedAt ?? 0)) byId.set(r.id, r);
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
    group.members = [...(group.members ?? []),
      { id: me?.id ?? user.uid, name: user.name || me?.name || 'Dost', upiId: me?.upiId ?? '', uid: user.uid }];
    group.updatedAt = Date.now();
    group.updatedBy = user.uid;
    await setDoc(ref, group);
  }
  if (group.code) {
    await setDoc(doc(db, 'inviteCodes', group.code), { groupId: group.id });
  }
  return group;
}
