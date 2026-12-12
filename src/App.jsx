import { useEffect, useMemo, useRef, useState } from 'react';
import {
  toPaise, formatINR, splitEqual, splitExact, splitPercent, splitItems,
  categoryTotals, expensesToCsv, computeBalances, simplifyDebts,
  computeAwards, upiLink, inviteCode, toPaiseSafe,
} from './lib/money.js';
import {
  emptyHousehold, normalizeGroup, isValidPeriod, rentPending, rentStatus,
  rentSummary, applyRentPayment, foodSummary, pendingDues,
  whatsappReminderUrl, groupToExcelHtml, makeBackup, parseBackup,
  isGroupCreator, membersBlockingDelete,
} from './lib/household.js';
import { LANGS, makeT } from './lib/i18n.js';
import { TERMS_META, TERMS_SUMMARY_HINGLISH, TERMS_SECTIONS } from './lib/terms.js';
import { APP_ICON } from './lib/icon.js';
import QRCode from 'qrcode';
import {
  mergeReceiptsIntoGroup, pendingReceipts, dataUrlBytes, RECEIPT_TARGET_BYTES,
} from './lib/receipts.js';
// Firebase loads lazily (only after sign-in) so the local app stays light.
let cloudPromise = null;
const loadCloud = () => (cloudPromise ??= import('./lib/cloud.js'));

const STORAGE_KEY = 'roommate-v1';
const DELETED_RECEIPTS_KEY = 'roommate-deleted-receipts';
const readDeletedReceipts = () => {
  try { return JSON.parse(localStorage.getItem(DELETED_RECEIPTS_KEY)) ?? []; }
  catch { return []; }
};
const queueDeletedReceipt = (groupId, expenseId) => {
  try {
    const q = readDeletedReceipts();
    q.push({ groupId, expenseId });
    localStorage.setItem(DELETED_RECEIPTS_KEY, JSON.stringify(q));
  } catch { /* storage full — orphan receipt doc is harmless */ }
};
const CATEGORIES = ['Khana', 'Grocery', 'Rent', 'Bijli', 'Travel', 'Other'];
const GROUP_TYPES = ['Flat / Roommates', 'Trip', 'Couple', 'Family', 'Office', 'Other'];

const uid = () => Math.random().toString(36).slice(2, 10);
const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

function emptyGroup({ name, type, members }) {
  return {
    id: uid(), name, type, code: inviteCode(), members,
    adminId: members[0]?.id ?? null,
    creatorId: members[0]?.id ?? null,
    creatorUid: members[0]?.uid ?? null,
    expenses: [], settlements: [], chat: [], recurring: [],
    household: emptyHousehold(),
  };
}

const escHtml = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Migrate v0.2 state { me, group, members, expenses, settlements } to
// v1.0 { me, lang, groups: [...], activeGroupId } without losing data.
function migrate(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (Array.isArray(raw.groups)) {
    const groups = raw.groups.filter((g) => g && g.id && Array.isArray(g.members) && g.members.length)
      .map((g) => normalizeGroup(g, raw.me?.id));
    if (!raw.me?.id || !groups.length) return null;
    return { ...raw, groups,
      activeGroupId: groups.some((g) => g.id === raw.activeGroupId) ? raw.activeGroupId : groups[0].id };
  }
  if (raw.me && raw.group) {
    const g = {
      ...raw.group, members: raw.members ?? [], expenses: raw.expenses ?? [],
      settlements: raw.settlements ?? [], chat: [], recurring: [],
    };
    const ng = normalizeGroup(g, raw.me.id);
    return { me: raw.me, lang: 'hinglish', groups: [ng], activeGroupId: ng.id };
  }
  return null;
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return migrate(JSON.parse(raw));
  } catch { /* fresh start */ }
  return null;
}

// Add due recurring expenses (monthly) — runs on load.
function applyRecurring(state) {
  const now = new Date();
  const mk = monthKey(now);
  let changed = false;
  const groups = state.groups.map((g) => {
    let expenses = g.expenses;
    const memberIds = new Set(g.members.map((m) => m.id));
    const recurring = (g.recurring ?? []).map((r) => {
      const participants = (r.participantIds ?? []).filter((id) => memberIds.has(id));
      if (r.lastAdded !== mk && now.getDate() >= r.dayOfMonth &&
          memberIds.has(r.payerId) && participants.length && r.amountPaise > 0) {
        changed = true;
        expenses = [...expenses, {
          id: uid(), desc: r.desc, category: r.category, payerId: r.payerId,
          amountPaise: r.amountPaise, splitType: 'equal',
          shares: splitEqual(r.amountPaise, participants),
          recurring: true, comments: [], createdAt: Date.now(),
        }];
        return { ...r, lastAdded: mk };
      }
      return r;
    });
    return { ...g, expenses, recurring };
  });
  return changed ? { ...state, groups } : state;
}

const DEFAULT_SETTINGS = {
  appearance: 'dark', sound: false, email: '', notifDismissed: false,
  notif: { expenses: true, settlements: true, groups: true, reminders: true },
};

function groupBalances(g) {
  return computeBalances(g.members.map((m) => m.id), g.expenses, g.settlements);
}
function initials(name) {
  return String(name ?? '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase() || '?';
}
const AVATAR_COLORS = ['#2563eb', '#7c3aed', '#0891b2', '#db2777', '#ea580c', '#16a34a'];
function Avatar({ name, size = 40 }) {
  const idx = [...String(name ?? '?')].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR_COLORS.length;
  return (
    <span className="avatar" style={{ width: size, height: size, background: AVATAR_COLORS[idx], fontSize: size * 0.38 }}>
      {initials(name)}
    </span>
  );
}
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator(); const gain = ctx.createGain();
    osc.frequency.value = 880; gain.gain.value = 0.08;
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.12);
  } catch { /* no audio */ }
}

export default function App() {
  const [state, setState] = useState(() => {
    const loaded = loadState();
    const base = loaded ? applyRecurring(loaded)
      : { me: null, lang: 'hinglish', groups: [], activeGroupId: null };
    return { ...base, settings: { ...DEFAULT_SETTINGS, ...(base.settings ?? {}),
      notif: { ...DEFAULT_SETTINGS.notif, ...(base.settings?.notif ?? {}) } } };
  });
  const [tab, setTab] = useState('home');
  const [view, setView] = useState(null); // null | 'group' | 'add' | 'settle'
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [showJoin, setShowJoin] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [joinMsg, setJoinMsg] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [prefill, setPrefill] = useState(null);
  const [groupSeg, setGroupSeg] = useState('expenses');
  const [menuOpen, setMenuOpen] = useState(false);
  const [showInviteQr, setShowInviteQr] = useState(false);
  const [helpModal, setHelpModal] = useState(null);
  const [deleteModal, setDeleteModal] = useState(null); // {type, member?}
  const [notifPerm, setNotifPerm] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');
  const t = makeT(state.lang);
  const settings = state.settings;
  const [cloudUser, setCloudUser] = useState(null);
  const [storageError, setStorageError] = useState('');
  const [syncMsg, setSyncMsg] = useState('');
  const stateRef = useRef(state);
  stateRef.current = state;
  const syncedRef = useRef(new Map()); // groupId -> JSON last synced
  const receiptSyncedRef = useRef(new Map()); // groupId/expenseId -> dataUrl uploaded

  const cloudRef = useRef(null);
  // Firebase Auth state — only load Firebase if user signed in before.
  useEffect(() => {
    if (!localStorage.getItem('roommate-cloud')) return undefined;
    let unsub = null; let dead = false;
    loadCloud().then((cloud) => {
      cloudRef.current = cloud;
      if (!dead) unsub = cloud.onAuth(setCloudUser);
    }).catch(() => {});
    return () => { dead = true; unsub?.(); };
  }, []);

  const handleSignIn = async () => {
    try {
      const cloud = await loadCloud();
      cloudRef.current = cloud;
      localStorage.setItem('roommate-cloud', '1');
      cloud.onAuth(setCloudUser);
      await cloud.signInGoogle();
    } catch { setSyncMsg('⚠️ Sign in nahi ho paya — dobara try karo.'); }
  };
  const handleSignOut = async () => {
    try { await cloudRef.current?.signOutCloud(); } catch { /* ignore */ }
    localStorage.removeItem('roommate-cloud');
    setCloudUser(null); setSyncMsg('');
  };

  // On sign-in: tag self with uid, upload local groups, then live-watch.
  useEffect(() => {
    if (!cloudUser) return undefined;
    let unwatch = null;
    let cancelled = false;
    (async () => {
      try {
        setSyncMsg('☁️ Sync ho raha hai…');
        const cur = stateRef.current;
        if (cur.me && cur.me.uid !== cloudUser.uid) {
          setState((st) => ({
            ...st,
            me: { ...st.me, uid: cloudUser.uid },
            groups: st.groups.map((g) => {
              const ng = normalizeGroup(g, st.me.id);
              return {
                ...ng,
                // Main creator hoon to meri Firebase uid creatorUid banegi,
                // taaki dusre phone par bhi delete ka haq sirf mujhe rahe.
                creatorUid: ng.creatorId === st.me.id ? cloudUser.uid : ng.creatorUid,
                members: ng.members.map((m) => (m.id === st.me.id ? { ...m, uid: cloudUser.uid } : m)),
              };
            }),
          }));
        }
        const cloud = cloudRef.current ?? await loadCloud();
        cloudRef.current = cloud;
        const { groups: uploaded, receiptErrors } =
          await cloud.uploadAll(stateRef.current.groups, cloudUser.uid);
        uploaded.forEach((g) => syncedRef.current.set(g.id, JSON.stringify(g)));
        // Pending local receipts went up with uploadAll; remember them so the
        // receipt effect does not re-upload, and clear queued deletions.
        const failed = new Set(receiptErrors.map((r) => `${r.groupId}/${r.expenseId}`));
        for (const g of stateRef.current.groups) {
          for (const e of g.expenses ?? []) {
            if (e.receipt && !failed.has(`${g.id}/${e.id}`)) {
              receiptSyncedRef.current.set(`${g.id}/${e.id}`, e.receipt);
            }
          }
        }
        if (receiptErrors.length) {
          setSyncMsg('⚠️ Kuch receipt photos upload nahi hui — photo badi ho sakti hai ya rules publish nahi hue.');
        }
        for (const d of readDeletedReceipts()) {
          try { await cloud.deleteReceipt(d.groupId, d.expenseId); } catch { /* already gone */ }
        }
        try { localStorage.removeItem(DELETED_RECEIPTS_KEY); } catch { /* ignore */ }
        if (cancelled) return;
        unwatch = cloud.watchGroups(cloudUser.uid, (remote) => {
          remote.forEach((g) => syncedRef.current.set(g.id, JSON.stringify(g)));
          setState((st) => {
            const deleted = new Set(st.deletedGroupIds ?? []);
            const groups = cloud.mergeGroups(st.groups, remote.filter((g) => !deleted.has(g.id)));
            const activeGroupId = groups.some((g) => g.id === st.activeGroupId)
              ? st.activeGroupId : groups[0]?.id ?? st.activeGroupId;
            return { ...st, groups, activeGroupId };
          });
          setSyncMsg('☁️ Live sync on hai — sabke phone par ek hi hisaab dikhega.');
        }, () => setSyncMsg('⚠️ Sync ruk gaya — Firestore rules publish hue hain ya nahi, check karo.'));
      } catch {
        if (!cancelled) setSyncMsg('⚠️ Sync nahi ho paya — internet ya Firestore rules check karo.');
      }
    })();
    return () => { cancelled = true; unwatch?.(); };
  }, [cloudUser]);

  // Debounced write-through: local group changes go to Firestore.
  useEffect(() => {
    if (!cloudUser) return undefined;
    const timer = setTimeout(() => {
      for (const g of state.groups) {
        const json = JSON.stringify(g);
        if (syncedRef.current.get(g.id) === json) continue;
        (cloudRef.current?.uploadGroup(g, cloudUser.uid) ?? Promise.reject())
          .then(() => syncedRef.current.set(g.id, json))
          .catch(() => setSyncMsg('⚠️ Ek change sync nahi hua — dobara try hoga.'));
      }
    }, 800);
    return () => clearTimeout(timer);
  }, [state.groups, cloudUser]);

  // Shared receipts: upload any local receipt not yet in the cloud
  // (new expense, or pending from logged-out time). Group doc goes first
  // so Firestore rules can see our membership.
  useEffect(() => {
    if (!cloudUser) return undefined;
    const pending = pendingReceipts(state.groups, receiptSyncedRef.current);
    if (!pending.length) return undefined;
    let dead = false;
    (async () => {
      const cloud = cloudRef.current ?? await loadCloud().catch(() => null);
      if (!cloud || dead) return;
      cloudRef.current = cloud;
      for (const { group, expense, key } of pending) {
        try {
          await cloud.uploadGroup(group, cloudUser.uid);
          await cloud.uploadReceipt(group.id, expense, cloudUser.uid);
          receiptSyncedRef.current.set(key, expense.receipt);
        } catch (err) {
          if (!dead) {
            setSyncMsg(err?.message?.includes('badi')
              ? `⚠️ ${err.message}`
              : '⚠️ Receipt photo sabko bhejna nahi ho paya — internet ya Firestore rules check karo, dobara try hoga.');
          }
        }
      }
    })();
    return () => { dead = true; };
  }, [state.groups, cloudUser]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      if (storageError) setStorageError('');
    } catch {
      try {
        const slim = { ...state, groups: state.groups.map((g) => ({
          ...g, expenses: g.expenses.map(({ receipt, ...e }) =>
            ({ ...e, hasReceipt: Boolean(receipt || e.hasReceipt) })),
        })) };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(slim));
        setStorageError('⚠️ Phone storage full hai — receipt photos save nahi ho payi, baki data save hai.');
      } catch {
        setStorageError('⚠️ Data save nahi ho paya — phone storage full hai. Settings se JSON backup lekar kuch data delete karo.');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  useEffect(() => {
    const apply = () => {
      const dark = settings.appearance === 'dark' ||
        (settings.appearance === 'system' &&
          window.matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener?.('change', apply);
    return () => mq.removeEventListener?.('change', apply);
  }, [settings.appearance]);

  const rawGroup = state.groups.find((g) => g.id === state.activeGroupId) ?? state.groups[0];
  const group = rawGroup ? normalizeGroup(rawGroup, state.me?.id) : rawGroup;
  const updateGroup = (fn) =>
    setState((s) => ({ ...s, groups: s.groups.map((g) =>
      (g.id === group.id
        ? { ...normalizeGroup(fn(normalizeGroup(g, s.me?.id)), s.me?.id), updatedAt: Date.now() }
        : g)) }));
  const setSettings = (patch) =>
    setState((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
  const playSound = () => { if (settings.sound) beep(); };

  // Shared receipts: listen to the open group's receipts subcollection and
  // merge photos into local expenses (cached in localStorage via state).
  const activeGroupId = group?.id;
  useEffect(() => {
    if (!cloudUser || !activeGroupId) return undefined;
    let unwatch = null; let dead = false;
    loadCloud().then((cloud) => {
      if (dead) return;
      cloudRef.current = cloud;
      unwatch = cloud.watchReceipts(activeGroupId, (byExpense) => {
        // Mark as synced so the upload effect does not echo them back.
        for (const [expenseId, dataUrl] of Object.entries(byExpense)) {
          receiptSyncedRef.current.set(`${activeGroupId}/${expenseId}`, dataUrl);
        }
        setState((st) => {
          let changed = false;
          const groups = st.groups.map((g) => {
            if (g.id !== activeGroupId) return g;
            const merged = mergeReceiptsIntoGroup(g, byExpense);
            if (merged !== g) changed = true;
            return merged;
          });
          return changed ? { ...st, groups } : st;
        });
      }, () => setSyncMsg('⚠️ Receipt photos load nahi hui — Firestore rules publish hue hain ya nahi, check karo.'));
    }).catch(() => {});
    return () => { dead = true; unwatch?.(); };
  }, [cloudUser, activeGroupId]);

  const balances = useMemo(() => (group ? groupBalances(group) : {}), [group]);
  const payments = useMemo(() => simplifyDebts(balances), [balances]);

  if (!state.me || !group) {
    return (
      <Onboarding
        onDone={({ myName, myUpi, groupName, groupType, friendNames }) => {
          const me = { id: uid(), name: myName, upiId: myUpi };
          const members = [me, ...friendNames.map((name) => ({ id: uid(), name, upiId: '' }))];
          const g = emptyGroup({ name: groupName, type: groupType, members });
          setState((s) => ({ ...s, me, lang: 'hinglish', groups: [g], activeGroupId: g.id }));
        }}
      />
    );
  }

  const nameOf = (id) => group.members.find((m) => m.id === id)?.name ?? '—';
  const upiOf = (id) => group.members.find((m) => m.id === id)?.upiId ?? '';
  const myBalance = balances[state.me.id] ?? 0;
  const allSettled = payments.length === 0 && group.expenses.length > 0;
  const isAdmin = group.adminId === state.me.id;
  const isCreator = isGroupCreator(group, state.me.id, cloudUser?.uid ?? state.me.uid);
  const dues = state.groups.flatMap((g) => pendingDues(g).map((d) => ({
    ...d, groupId: g.id, groupName: g.name,
    memberName: g.members.find((m) => m.id === d.memberId)?.name ?? '—',
  })));

  // Across all groups (Home)
  const totalBalance = state.groups.reduce(
    (sum, g) => sum + (groupBalances(g)[state.me.id] ?? 0), 0);
  const now = new Date();
  const monthName = now.toLocaleDateString('en-IN', { month: 'long' }).toUpperCase();
  const monthSpending = state.groups.reduce((sum, g) => sum + g.expenses
    .filter((e) => {
      const d = new Date(e.createdAt);
      return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    })
    .reduce((s2, e) => s2 + (e.shares.find((sh) => sh.memberId === state.me.id)?.sharePaise ?? 0), 0), 0);
  const groupMonthSpent = group.expenses
    .filter((e) => {
      const d = new Date(e.createdAt);
      return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    })
    .reduce((s2, e) => s2 + e.amountPaise, 0);
  const standings = state.groups.flatMap((g) => {
    const nm = (id) => g.members.find((m) => m.id === id)?.name ?? '—';
    return simplifyDebts(groupBalances(g)).map((p) => ({
      ...p, groupId: g.id, groupName: g.name, fromName: nm(p.fromId), toName: nm(p.toId),
    }));
  });

  const openGroup = (id, seg = 'expenses') => {
    setState((s) => ({ ...s, activeGroupId: id }));
    setGroupSeg(seg); setView('group'); setTab('groups'); setMenuOpen(false);
  };
  const goTab = (next) => { setTab(next); setView(null); setMenuOpen(false); playSound(); };
  const openAdd = (pre = null) => { setPrefill(pre); setView('add'); };

  const requestNotifications = async () => {
    if (typeof Notification === 'undefined') return;
    try {
      const perm = await Notification.requestPermission();
      setNotifPerm(perm);
      if (perm === 'granted') {
        try {
          new Notification('RoomMate notifications on 🔔', {
            body: 'Ab kharcha add ya settle hone par khabar milegi.',
          });
        } catch { /* mobile browsers need a service worker; permission is enough */ }
      }
    } catch { /* unsupported */ }
  };

  const joinGroup = async () => {
    const code = joinCode.trim().toUpperCase();
    const found = state.groups.find((g) => g.code === code);
    if (found) {
      setJoinMsg(''); setShowJoin(false); setJoinCode('');
      openGroup(found.id);
      return;
    }
    if (!cloudUser) {
      setJoinMsg('Dost ke group me join karne ke liye pehle Settings me Google se sign in karo, phir ye code dalo — group live sync ke saath aa jayega.');
      return;
    }
    setJoinMsg('☁️ Group dhoondh raha hai…');
    try {
      const cloud = cloudRef.current ?? await loadCloud();
      const joined = await cloud.joinByCode(code, cloudUser, state.me);
      if (!joined) {
        setJoinMsg('Ye invite code nahi mila. Code dobara check karo — dost ko apne app me Google sign in karke group sync karna hoga.');
        return;
      }
      syncedRef.current.set(joined.id, JSON.stringify(joined));
      setState((st) => ({ ...st, groups: cloud.mergeGroups(st.groups, [joined]) }));
      setJoinMsg(''); setShowJoin(false); setJoinCode('');
      openGroup(joined.id);
    } catch {
      setJoinMsg('Join nahi ho paya — internet ya Firestore rules check karo, phir dobara try karo.');
    }
  };

  const exportCsv = (g = group) => {
    const nm = (id) => g.members.find((m) => m.id === id)?.name ?? '—';
    const blob = new Blob([expensesToCsv(g.expenses, nm)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `roommate-${g.name.toLowerCase().replace(/\s+/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const exportPdf = () => {
    const rows = group.expenses.map((e) =>
      `<tr><td>${new Date(e.createdAt).toLocaleDateString('en-IN')}</td><td>${escHtml(e.desc)}</td>` +
      `<td>${escHtml(e.category)}</td><td>${escHtml(nameOf(e.payerId))}</td><td style="text-align:right">${formatINR(e.amountPaise)}</td></tr>`).join('');
    const balRows = group.members.map((m) =>
      `<tr><td>${escHtml(m.name)}</td><td style="text-align:right">${formatINR(balances[m.id] ?? 0)}</td></tr>`).join('');
    const payRows = payments.map((p) =>
      `<tr><td>${escHtml(nameOf(p.fromId))} → ${escHtml(nameOf(p.toId))}</td><td style="text-align:right">${formatINR(p.amountPaise)}</td></tr>`).join('');
    const w = window.open('', '_blank');
    if (!w) { window.alert('PDF ke liye browser popup allow karo, phir dobara try karo.'); return; }
    w.document.write(`<html><head><title>RoomMate — ${escHtml(group.name)}</title>
      <style>body{font-family:system-ui;padding:24px}table{width:100%;border-collapse:collapse;margin:12px 0}
      td,th{border-bottom:1px solid #ddd;padding:8px;text-align:left}</style></head><body>
      <h1>🏠 RoomMate — ${escHtml(group.name)}</h1><p>${escHtml(group.type)} · ${new Date().toLocaleDateString('en-IN')}</p>
      <h2>Kharche</h2><table><tr><th>Date</th><th>Kharcha</th><th>Category</th><th>Kisne diya</th><th>Amount</th></tr>${rows}</table>
      <h2>Balance</h2><table>${balRows}</table>
      <h2>Kaun kisko dega</h2><table>${payRows || '<tr><td>Sab settle hai 🎉</td></tr>'}</table>
      <p>Developer: Rakibul Islam (Rocky) · RoomMate — free &amp; open source</p>
      </body></html>`);
    w.document.close();
    w.focus();
    w.print();
  };

  const importCsv = async (file) => {
    if (!file) return;
    const text = await file.text();
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    const parseLine = (line) => {
      const cells = []; let cur = ''; let quoted = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (quoted) {
          if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; }
          else if (ch === '"') quoted = false;
          else cur += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { cells.push(cur); cur = ''; }
        else cur += ch;
      }
      cells.push(cur);
      return cells.map((c) => c.trim());
    };
    const header = parseLine(lines[0] ?? '').map((h) => h.toLowerCase());
    const idx = (names) => header.findIndex((h) => names.some((n) => h.includes(n)));
    const iDesc = idx(['description', 'desc', 'title', 'name']);
    const iAmt = idx(['amount', 'total']);
    const iCat = idx(['category']);
    const iPayer = idx(['paid by', 'payer', 'paidby']);
    const iDate = idx(['date']);
    if (iDesc < 0 || iAmt < 0) { window.alert('CSV me Description aur Amount columns chahiye.'); return; }
    const imported = [];
    for (const line of lines.slice(1)) {
      const cells = parseLine(line);
      const amountPaise = toPaiseSafe(cells[iAmt]);
      if (!cells[iDesc] || !(amountPaise > 0)) continue;
      const payer = group.members.find(
        (m) => m.name.toLowerCase() === (cells[iPayer] ?? '').toLowerCase());
      const when = iDate >= 0 ? Date.parse(cells[iDate]) : NaN;
      imported.push({
        id: uid(), desc: cells[iDesc],
        category: CATEGORIES.includes(cells[iCat]) ? cells[iCat] : 'Other',
        payerId: payer?.id ?? state.me.id, amountPaise, splitType: 'equal',
        shares: splitEqual(amountPaise, group.members.map((m) => m.id)),
        comments: [], createdAt: Number.isNaN(when) ? Date.now() : when,
      });
    }
    const fresh = imported.filter((e) => !group.expenses.some((x) =>
      x.desc === e.desc && x.amountPaise === e.amountPaise &&
      x.payerId === e.payerId && Math.abs(x.createdAt - e.createdAt) < 86400000));
    if (!fresh.length) { window.alert('CSV se koi naya kharcha import nahi hua (duplicate ya kharab rows).'); return; }
    updateGroup((g) => ({ ...g, expenses: [...g.expenses, ...fresh] }));
    window.alert(`${fresh.length} kharche "${group.name}" me import ho gaye ✅`);
  };

  const shareStandingsWhatsApp = () => {
    const lines = standings.length
      ? standings.map((p) => `${p.fromName} → ${p.toName}: ${formatINR(p.amountPaise)} (${p.groupName})`)
      : ['Sab settle hai 🎉'];
    const text = `🏠 RoomMate hisaab\n${lines.join('\n')}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
  };

  const download = (content, filename, type) => {
    const blob = new Blob([content], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const exportExcel = (g = group) => {
    const nm = (id) => g.members.find((m) => m.id === id)?.name ?? '—';
    download(groupToExcelHtml(g, groupBalances(g), nm, formatINR),
      `roommate-${g.name.toLowerCase().replace(/\s+/g, '-')}.xls`, 'application/vnd.ms-excel');
  };
  const exportBackup = () => download(makeBackup(state),
    `roommate-backup-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
  const importBackup = async (file) => {
    if (!file) return;
    try {
      const restored = parseBackup(await file.text());
      if (!window.confirm('Backup import karne se is phone ka current RoomMate data replace ho jayega. Pakka?')) return;
      setState(() => ({ ...restored,
        settings: { ...DEFAULT_SETTINGS, ...(restored.settings ?? {}),
          notif: { ...DEFAULT_SETTINGS.notif, ...(restored.settings?.notif ?? {}) } } }));
      goTab('home');
      window.alert('Backup import ho gaya ✅');
    } catch (err) { window.alert(`Backup import nahi hua: ${err.message}`); }
  };
  const removeMember = (member) => {
    if ((!isAdmin && !isCreator) || member.id === state.me.id) return;
    if (member.id === group.creatorId) {
      setDeleteModal({ type: 'creator-remove', member });
      return;
    }
    if ((balances[member.id] ?? 0) !== 0) {
      setDeleteModal({ type: 'balance', member });
      return;
    }
    setDeleteModal({ type: 'remove-confirm', member });
  };
  const confirmRemoveMember = (member) => {
    updateGroup((g) => ({
      ...g,
      members: g.members.filter((m) => m.id !== member.id),
      recurring: g.recurring.map((r) => ({
        ...r, participantIds: (r.participantIds ?? []).filter((id) => id !== member.id),
      })),
    }));
    setDeleteModal(null);
  };
  // Group delete ke niyam: (1) sirf creator delete kar sakta hai,
  // (2) pehle baki sab members remove karna mandatory hai.
  const requestDeleteGroup = () => {
    setMenuOpen(false);
    if (!isCreator) { setDeleteModal({ type: 'not-creator' }); return; }
    if (membersBlockingDelete(group).length) {
      setDeleteModal({ type: 'members-remain' });
      return;
    }
    if (state.groups.length <= 1) { setDeleteModal({ type: 'last-group' }); return; }
    setDeleteModal({ type: 'confirm' });
  };
  const confirmDeleteGroup = () => {
    if (!isCreator || membersBlockingDelete(group).length) {
      setDeleteModal({ type: isCreator ? 'members-remain' : 'not-creator' });
      return;
    }
    if (cloudUser) {
      loadCloud().then((cloud) => cloud.deleteCloudGroup(group)).catch(() => {
        setSyncMsg('⚠️ Cloud se group delete nahi ho paya — internet/rules check karo.');
      });
    }
    setState((st) => {
      const groups = st.groups.filter((g) => g.id !== group.id);
      return { ...st, groups, activeGroupId: groups[0]?.id ?? st.activeGroupId,
        deletedGroupIds: [...(st.deletedGroupIds ?? []), group.id] };
    });
    setDeleteModal(null); setMenuOpen(false); setView(null); setTab('groups');
  };
  const goToMembers = () => {
    setDeleteModal(null);
    setTab('groups'); setView('group'); setGroupSeg('expenses');
    setTimeout(() => {
      document.getElementById('members-section')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  };
  const searchResults = query.trim() ? {
    groups: state.groups.filter((g) => g.name.toLowerCase().includes(query.toLowerCase())),
    expenses: state.groups.flatMap((g) => g.expenses
      .filter((e) => `${escHtml(e.desc)} ${escHtml(e.category)}`.toLowerCase().includes(query.toLowerCase()))
      .map((e) => ({ ...e, groupId: g.id, groupName: g.name }))),
  } : { groups: [], expenses: [] };

  const expenseRowProps = (e) => ({
    expense: e, nameOf, meId: state.me.id, t, paidByLabel: t('paidBy'),
    onDelete: () => {
      updateGroup((g) => ({ ...g, expenses: g.expenses.filter((x) => x.id !== e.id) }));
      receiptSyncedRef.current.delete(`${group.id}/${e.id}`);
      if (e.receipt || e.hasReceipt) {
        if (cloudUser) {
          loadCloud().then((cloud) => cloud.deleteReceipt(group.id, e.id)).catch(() => {
            queueDeletedReceipt(group.id, e.id);
          });
        } else {
          queueDeletedReceipt(group.id, e.id);
        }
      }
    },
    onComment: (text) => updateGroup((g) => ({
      ...g,
      expenses: g.expenses.map((x) => x.id === e.id
        ? { ...x, comments: [...(x.comments ?? []), { id: uid(), authorId: state.me.id, text, createdAt: Date.now() }] }
        : x),
    })),
  });

  return (
    <div className="app">
      <header className="topbar">
        <button className="brand" onClick={() => goTab('home')}>
          <img src={APP_ICON} alt="RoomMate" width="40" height="40" />
          <span>Room<strong>Mate</strong></span>
        </button>
        <button className="icon-btn" aria-label="Search" onClick={() => setSearchOpen((v) => !v)}>🔍</button>
      </header>

      {storageError && <section className="card"><p className="neg">{storageError}</p></section>}

      {searchOpen && (
        <section className="card search-card">
          <input autoFocus placeholder="Group ya kharcha khojo…" value={query}
            onChange={(e) => setQuery(e.target.value)} />
          {query.trim() && searchResults.groups.length === 0 && searchResults.expenses.length === 0 &&
            <p className="muted">Kuch nahi mila.</p>}
          {searchResults.groups.map((g) => (
            <button key={g.id} className="search-hit" onClick={() => { setSearchOpen(false); openGroup(g.id); }}>
              👥 {g.name} <span className="muted">· {g.members.length} members</span>
            </button>
          ))}
          {searchResults.expenses.slice(0, 10).map((e) => (
            <button key={`${e.groupId}-${e.id}`} className="search-hit" onClick={() => { setSearchOpen(false); openGroup(e.groupId); }}>
              🧾 {e.desc} <span className="muted">· {e.groupName} · {formatINR(e.amountPaise)}</span>
            </button>
          ))}
        </section>
      )}

      {showNewGroup && (
        <NewGroup
          me={state.me}
          onCancel={() => setShowNewGroup(false)}
          onCreate={({ groupName, groupType, friendNames }) => {
            const members = [
              { ...state.me },
              ...friendNames.map((name) => ({ id: uid(), name, upiId: '' })),
            ];
            const g = emptyGroup({ name: groupName, type: groupType, members });
            setState((s) => ({ ...s, groups: [...s.groups, g], activeGroupId: g.id }));
            setShowNewGroup(false);
            setTab('groups'); setView('group'); setGroupSeg('expenses');
          }}
        />
      )}

      {showJoin && (
        <section className="card">
          <h3>👥 Join Group</h3>
          <label>Invite code dalo
            <input value={joinCode} autoFocus placeholder="Jaise K7PX2A"
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())} />
          </label>
          {joinMsg && <p className="muted">{joinMsg}</p>}
          <div className="row">
            <button className="ghost" onClick={() => { setShowJoin(false); setJoinMsg(''); }}>Cancel</button>
            <button className="primary" disabled={!joinCode.trim()} onClick={joinGroup}>Join Karo</button>
          </div>
        </section>
      )}

      {/* ---------- HOME ---------- */}
      {tab === 'home' && !view && (
        <main>
          <p className="eyebrow">TOTAL BALANCE</p>
          <h1 className={`total-balance ${totalBalance >= 0 ? 'pos' : 'neg'}`}>
            {totalBalance >= 0 ? '+' : '−'}{formatINR(Math.abs(totalBalance))} <span className="trend">↗</span>
          </h1>
          <p className="muted">{totalBalance >= 0 ? t('youReceive') : t('youPay')} · sab groups milakar</p>
          <span className="pill-badge">✨ {state.groups.length} Active Group{state.groups.length === 1 ? '' : 's'}</span>

          <div className="big-actions">
            <button className="primary big" onClick={() => setShowNewGroup(true)}>＋ Create Group</button>
            <button className="ghost big" onClick={() => setShowJoin(true)}>👥 Join Group</button>
          </div>

          <section className="card">
            <div className="row">
              <span className="eyebrow">YOUR SPENDING · {monthName}</span>
              <button className="link-btn" onClick={() => openGroup(group.id, 'analytics')}>Open</button>
            </div>
            <h2 className="spending-amount">{formatINR(monthSpending)}</h2>
            <p className="muted">
              {monthSpending > 0
                ? 'Is mahine tumhara hissa, sab groups milakar.'
                : 'Is mahine abhi kuch add nahi hua.'}
            </p>
          </section>

          {notifPerm !== 'granted' && !settings.notifDismissed && (
            <section className="card">
              <div className="notif-head">
                <span className="notif-bell">🔔</span>
                <strong>Kharcha add ho ya koi paisa wapas kare, tumhe turant khabar milegi</strong>
              </div>
              <div className="row">
                <button className="ghost" onClick={() => setSettings({ notifDismissed: true })}>Not now</button>
                <button className="primary" onClick={requestNotifications}>Turn on notifications</button>
              </div>
            </section>
          )}

          {dues.length > 0 && (
            <>
              <h2 className="section-title">⏰ Pending Dues</h2>
              <section className="card">
                {dues.slice(0, 8).map((d) => (
                  <div className="row" key={`${d.groupId}-${d.id}`}>
                    <span>
                      <strong>{d.memberName}</strong> · {d.kind === 'rent' ? '🏠 Rent' : '🍲 Food'} {d.period}
                      <br /><span className="muted small">{d.groupName}</span>
                    </span>
                    <span>
                      <strong className="neg">{formatINR(d.amountPaise)}</strong>{' '}
                      {d.memberId !== state.me.id && (
                        <a className="ghost small button-link" target="_blank" rel="noreferrer"
                          href={whatsappReminderUrl({
                            name: d.memberName, amountText: formatINR(d.amountPaise),
                            what: d.kind === 'rent' ? `rent (${d.period})` : `food contribution (${d.period})`,
                            groupName: d.groupName,
                          })}>💬 Reminder</a>
                      )}
                    </span>
                  </div>
                ))}
              </section>
            </>
          )}

          <h2 className="section-title">Recent Standings</h2>
          {standings.length === 0 ? (
            <section className="card center"><p className="muted">Sabke saath hisaab barabar hai. 🎉</p></section>
          ) : (
            <section className="card">
              {standings.slice(0, 8).map((p, i) => (
                <button key={i} className="standing-row"
                  onClick={() => { setState((s) => ({ ...s, activeGroupId: p.groupId })); setTab('groups'); setView('settle'); }}>
                  <Avatar name={p.fromName} size={36} />
                  <span className="standing-text">
                    <strong>{p.fromName}</strong> → <strong>{p.toName}</strong>
                    <span className="muted"> · {p.groupName}</span>
                  </span>
                  <strong>{formatINR(p.amountPaise)}</strong>
                </button>
              ))}
            </section>
          )}
        </main>
      )}

      {/* ---------- GROUPS LIST ---------- */}
      {tab === 'groups' && !view && (
        <main>
          <h1 className="page-title">Groups</h1>
          <p className="muted">Har group ka hisaab alag, saaf aur simple.</p>
          {state.groups.map((g) => {
            const bal = groupBalances(g)[state.me.id] ?? 0;
            return (
              <button key={g.id} className="card group-card" onClick={() => openGroup(g.id)}>
                <span className="group-card-main">
                  <strong className="group-card-name">{g.name}</strong>
                  <span className="muted">{g.type} · {g.members.length} members · {g.expenses.length} kharche</span>
                  <span className="avatar-stack">
                    {g.members.slice(0, 5).map((m) => <Avatar key={m.id} name={m.name} size={30} />)}
                    {g.members.length > 5 && <span className="avatar more">+{g.members.length - 5}</span>}
                  </span>
                </span>
                <span className={bal >= 0 ? 'pos' : 'neg'}>
                  <strong>{bal >= 0 ? '+' : '−'}{formatINR(Math.abs(bal))}</strong>
                  <br /><span className="muted small">{bal >= 0 ? 'milna hai' : 'dena hai'}</span>
                </span>
              </button>
            );
          })}
          <button className="primary wide" onClick={() => setShowNewGroup(true)}>＋ Create Group</button>
          <button className="ghost wide" onClick={() => setShowJoin(true)}>👥 Join Group (invite code)</button>
        </main>
      )}

      {/* ---------- GROUP DETAIL ---------- */}
      {tab === 'groups' && view === 'group' && (
        <main>
          <div className="group-head">
            <button className="icon-btn" aria-label="Back" onClick={() => setView(null)}>←</button>
            <h1 className="group-title">{group.name}</h1>
            <span className="pill-badge">🇮🇳 INR</span>
            <span className="menu-wrap">
              <button className="icon-btn" aria-label="Group menu" onClick={() => setMenuOpen((v) => !v)}>⋮</button>
              {menuOpen && (
                <span className="menu">
                  <button onClick={() => { setShowInviteQr((v) => !v); setMenuOpen(false); }}>📷 Invite QR / Code</button>
                  <button onClick={() => {
                    setMenuOpen(false);
                    const text = `RoomMate group "${group.name}" join karo, code: ${group.code}`;
                    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
                  }}>💬 WhatsApp par invite bhejo</button>
                  <button onClick={() => { setMenuOpen(false); goTab('settings'); }}>ℹ️ About App</button>
                  {isCreator && <button onClick={requestDeleteGroup}>🗑️ Group delete karo</button>}
                </span>
              )}
            </span>
          </div>

          <section className="card spent-card">
            <p className="eyebrow">SPENT THIS MONTH</p>
            <h2 className="spending-amount">{formatINR(groupMonthSpent)}</h2>
            <p className="muted">
              {group.type} · {t('inviteCode')} <strong>{group.code}</strong> · 👑 Admin: {nameOf(group.adminId)}{isAdmin ? ' (tum)' : ''} · 🏠 Creator: {nameOf(group.creatorId)}{isCreator ? ' (tum)' : ''} · tumhara balance{' '}
              <strong className={myBalance >= 0 ? 'pos' : 'neg'}>
                {myBalance >= 0 ? '+' : '−'}{formatINR(Math.abs(myBalance))}
              </strong>
            </p>
            <div className="avatar-row">
              {group.members.map((m) => (
                <span key={m.id} className="avatar-with-name">
                  <Avatar name={m.name} size={44} />
                  <span className="small muted">{m.name}</span>
                </span>
              ))}
              <button className="avatar add-person" aria-label="Add person"
                onClick={() => document.getElementById('add-member-input')?.focus()}>👤＋</button>
            </div>
          </section>

          {showInviteQr && (
            <section className="card">
              <h3>📷 Group Invite QR</h3>
              <QrImage
                value={`RoomMate group "${group.name}" join karo, invite code: ${group.code}`}
                label={`Scan karke join karo · Code: ${group.code}`}
              />
            </section>
          )}

          {allSettled && <Celebration />}

          <div className="segmented" role="tablist">
            {[['expenses', 'Expenses'], ['ghar', 'Ghar 🏠'], ['analytics', 'Analytics'], ['trip', 'Trip 🎡']].map(([seg, label]) => (
              <button key={seg} role="tab" aria-selected={groupSeg === seg}
                className={groupSeg === seg ? 'active' : ''} onClick={() => setGroupSeg(seg)}>{label}</button>
            ))}
          </div>

          {groupSeg === 'expenses' && (
            <>
              {group.members.length <= 1 && (
                <section className="card dashed-card">
                  <span>👤</span>
                  <span><strong>Is group me abhi sirf tum ho</strong><br />
                    <span className="muted">Jab baantna ho, doston ko add kar lo.</span></span>
                  <button className="link-btn"
                    onClick={() => document.getElementById('add-member-input')?.focus()}>Add people</button>
                </section>
              )}

              {group.expenses.length === 0 ? (
                <section className="card empty-state">
                  <div className="empty-icon">🧾</div>
                  <h3>Hisaab bilkul saaf hai</h3>
                  <p className="muted">Pehla kharcha add karo, phir dikhega kaun kisko kitna dega.</p>
                  <button className="primary big" onClick={() => openAdd()}>Add first expense</button>
                  <div className="quick-start">
                    <span className="muted">Quick start:</span>
                    {[['Dinner', 'Khana'], ['Groceries', 'Grocery'], ['Cab', 'Travel'], ['Rent', 'Rent']]
                      .map(([desc, category]) => (
                        <button key={desc} className="chip"
                          onClick={() => openAdd({ desc, category })}>+ {desc}</button>
                      ))}
                  </div>
                </section>
              ) : (
                <section className="card">
                  <h3>{t('recent')}</h3>
                  {[...group.expenses].reverse().map((e) => (
                    <ExpenseRow key={e.id} {...expenseRowProps(e)} />
                  ))}
                </section>
              )}

              <section className="card">
                <h3>{t('whoPaysWhom')}</h3>
                {payments.length === 0 ? <p className="muted">{t('allSettled')}</p> :
                  payments.map((p, i) => (
                    <div className="row" key={i}>
                      <span><strong>{nameOf(p.fromId)}</strong> → <strong>{nameOf(p.toId)}</strong></span>
                      <strong>{formatINR(p.amountPaise)}</strong>
                    </div>
                  ))}
                {payments.length > 0 && (
                  <button className="primary wide" onClick={() => setView('settle')}>{t('settleNow')}</button>
                )}
              </section>

              <Recurring key={group.id} group={group} nameOf={nameOf} meId={state.me.id} t={t} updateGroup={updateGroup} />

              <Members
                group={group} meId={state.me.id} balances={balances} t={t}
                isAdmin={isAdmin || isCreator} onRemove={removeMember}
                onAdd={(name) => updateGroup((g) => ({ ...g, members: [...g.members, { id: uid(), name, upiId: '' }] }))}
                onUpi={(id, upiId) => updateGroup((g) => ({
                  ...g, members: g.members.map((m) => (m.id === id ? { ...m, upiId } : m)),
                }))}
              />
            </>
          )}

          {groupSeg === 'ghar' && (
            <Household key={group.id} group={group} meId={state.me.id} isAdmin={isAdmin}
              nameOf={nameOf} updateGroup={updateGroup}
              onConvertGrocery={(item, amountPaise) => updateGroup((g) => ({
                ...g,
                expenses: [...g.expenses, {
                  id: uid(), desc: `Grocery: ${item.name}`, category: 'Grocery',
                  payerId: item.boughtBy ?? state.me.id, amountPaise, splitType: 'equal',
                  shares: splitEqual(amountPaise, g.members.map((m) => m.id)),
                  comments: [], createdAt: Date.now(),
                }],
                household: { ...g.household, grocery: g.household.grocery.map((x) =>
                  (x.id === item.id ? { ...x, expenseAdded: true } : x)) },
              }))} />
          )}

          {groupSeg === 'analytics' && (
            <section className="card">
              <h3>{t('categoryWise')}</h3>
              {group.expenses.length === 0
                ? <p className="muted">Abhi koi kharcha nahi — pehla add karo, analytics apne aap banega.</p>
                : categoryTotals(group.expenses).map((c) => (
                  <div className="row" key={c.category}>
                    <span>{c.category}</span><strong>{formatINR(c.totalPaise)}</strong>
                  </div>
                ))}
              <h3 style={{ marginTop: 20 }}>Member balances</h3>
              {group.members.map((m) => (
                <div className="row" key={m.id}>
                  <span><Avatar name={m.name} size={28} /> {m.name}</span>
                  <strong className={(balances[m.id] ?? 0) >= 0 ? 'pos' : 'neg'}>
                    {formatINR(balances[m.id] ?? 0)}
                  </strong>
                </div>
              ))}
              <button className="ghost wide" onClick={() => exportCsv()}>{t('csvExport')}</button>
              <button className="ghost wide" onClick={() => exportExcel()}>📗 Excel Export (.xls)</button>
              <button className="ghost wide" onClick={exportPdf}>{t('pdfExport')}</button>
            </section>
          )}

          {groupSeg === 'trip' && (
            <Trip
              group={group} meId={state.me.id} nameOf={nameOf} t={t} allSettled={allSettled}
              onChat={(text) => updateGroup((g) => ({
                ...g, chat: [...(g.chat ?? []), { id: uid(), authorId: state.me.id, text, createdAt: Date.now() }],
              }))}
            />
          )}
        </main>
      )}

      {/* ---------- ADD EXPENSE ---------- */}
      {view === 'add' && (
        <>
          <button className="ghost" onClick={() => { setView('group'); setTab('groups'); }}>← {group.name}</button>
          <AddExpense
            key={`${group.id}-${prefill?.desc ?? ''}`}
            members={group.members} meId={state.me.id} t={t} prefill={prefill}
            onSave={(expense) => {
              updateGroup((g) => ({ ...g, expenses: [...g.expenses, expense] }));
              playSound();
              setPrefill(null); setTab('groups'); setView('group'); setGroupSeg('expenses');
            }}
          />
        </>
      )}

      {/* ---------- SETTLE ---------- */}
      {view === 'settle' && (
        <main>
          <button className="ghost" onClick={() => { setTab('groups'); setView('group'); }}>← {group.name}</button>
          <section className="card">
            <h3>{t('settleUp')} · {group.name}</h3>
            {payments.length === 0 && <p className="muted">{t('allSettled')}</p>}
            {payments.map((p, i) => (
              <SettleRow
                key={i} payment={p} fromName={nameOf(p.fromId)} toName={nameOf(p.toId)} toUpi={upiOf(p.toId)}
                onUpiSave={(upiId) => updateGroup((g) => ({
                  ...g, members: g.members.map((m) => (m.id === p.toId ? { ...m, upiId } : m)),
                }))}
                onDone={(amountPaise) => {
                  updateGroup((g) => ({
                    ...g,
                    settlements: [...g.settlements, { id: uid(), fromId: p.fromId, toId: p.toId, amountPaise, createdAt: Date.now() }],
                  }));
                  playSound();
                }}
              />
            ))}
          </section>
          {group.settlements.length > 0 && (
            <section className="card">
              <h3>{t('settleHistory')}</h3>
              {[...group.settlements].reverse().map((st) => (
                <div className="row" key={st.id}>
                  <span>{nameOf(st.fromId)} → {nameOf(st.toId)}</span>
                  <span>
                    <strong>{formatINR(st.amountPaise)}</strong>{' '}
                    <button className="ghost small" onClick={() => updateGroup((g) => ({
                      ...g, settlements: g.settlements.filter((x) => x.id !== st.id),
                    }))}>Undo</button>
                  </span>
                </div>
              ))}
            </section>
          )}
        </main>
      )}

      {/* ---------- ACTIVITY ---------- */}
      {tab === 'activity' && !view && (
        <Activity groups={state.groups} meId={state.me.id} t={t} />
      )}

      {/* ---------- SETTINGS ---------- */}
      {tab === 'settings' && !view && (
        <main>
          <h1 className="page-title">Settings</h1>

          <section className="card profile-card">
            <Avatar name={state.me.name} size={52} />
            <span className="profile-fields">
              <input key={state.me.name} aria-label="Tumhara naam" defaultValue={state.me.name}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  if (!name) return;
                  setState((s) => ({
                    ...s, me: { ...s.me, name },
                    groups: s.groups.map((g) => ({
                      ...g, members: g.members.map((m) => (m.id === s.me.id ? { ...m, name } : m)),
                    })),
                  }));
                }} />
              <input aria-label="Email" placeholder="tumhara@email.com" defaultValue={settings.email}
                onBlur={(e) => setSettings({ email: e.target.value.trim() })} />
            </span>
          </section>

          <p className="eyebrow">CLOUD SYNC</p>
          <section className="card">
            {cloudUser ? (
              <>
                <div className="row">
                  <span>
                    {cloudUser.photo
                      ? <img src={cloudUser.photo} alt="" width="36" height="36" style={{ borderRadius: '50%', verticalAlign: 'middle', marginRight: 8 }} />
                      : null}
                    <strong>{cloudUser.name || 'Google user'}</strong>
                    <br /><span className="muted">{cloudUser.email}</span>
                  </span>
                  <button className="ghost" onClick={handleSignOut}>Sign out</button>
                </div>
                <p className="muted">{syncMsg || '☁️ Live sync on hai.'}</p>
              </>
            ) : (
              <>
                <strong>☁️ Sabke phone par live hisaab</strong>
                <p className="muted">Google se sign in karo — tumhare groups cloud me sync ho jayenge,
                  dost invite code se join karke wahi hisaab live dekhenge. Bina sign in ke bhi app pura chalta hai.</p>
                <button className="primary wide" onClick={handleSignIn}>
                  Google se Sign in karo
                </button>
                {syncMsg && <p className="muted">{syncMsg}</p>}
              </>
            )}
          </section>

          <p className="eyebrow">PREFERENCES</p>
          <section className="card">
            <div className="row"><span>🎨 Appearance</span></div>
            <div className="segmented">
              {[['light', '☀️ Light'], ['dark', '🌙 Dark'], ['system', '◐ System']].map(([mode, label]) => (
                <button key={mode} className={settings.appearance === mode ? 'active' : ''}
                  onClick={() => setSettings({ appearance: mode })}>{label}</button>
              ))}
            </div>
            <div className="row"><span>💱 Currency</span><strong>₹ INR</strong></div>
            <div className="row">
              <span>🌐 Language</span>
              <select className="lang-select" value={state.lang} aria-label="Language"
                onChange={(e) => setState((s) => ({ ...s, lang: e.target.value }))}>
                {LANGS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>
            </div>
            <div className="row">
              <span>🔊 Sound effects</span>
              <Toggle on={settings.sound} onChange={(v) => { setSettings({ sound: v }); if (v) beep(); }} />
            </div>
          </section>

          <p className="eyebrow">NOTIFICATIONS</p>
          <section className="card">
            {notifPerm !== 'granted' ? (
              <>
                <strong>Notifications band hain</strong>
                <p className="muted">Dost kharcha add kare ya settle kare to khabar pao.</p>
                <button className="primary wide" onClick={requestNotifications}>Turn on notifications</button>
              </>
            ) : <p>🔔 Notifications on hain.</p>}
            {[
              ['expenses', '🧾 Expenses', 'Tumse juda kharcha add, change, delete ya comment ho'],
              ['settlements', '🤝 Settlements', 'Koi tumhe pay kare ya tum pay karo'],
              ['groups', '👥 Group updates', 'Koi invite se join kare ya trip khatm ho'],
              ['reminders', '⏰ Reminders', 'Kuch din baad bhi paisa dena baki ho'],
            ].map(([key, label, desc]) => (
              <div className="row" key={key}>
                <span>{label}<br /><span className="muted small">{desc}</span></span>
                <Toggle on={settings.notif[key]}
                  onChange={(v) => setSettings({ notif: { ...settings.notif, [key]: v } })} />
              </div>
            ))}
          </section>

          <p className="eyebrow">PAYMENTS</p>
          <section className="card">
            <strong>📷 UPI ID</strong>
            <p className="muted">Settle karte waqt dost tumhe seedha pay kar sakenge.</p>
            <input key={state.me.upiId} placeholder="yourname@upi" defaultValue={state.me.upiId}
              onBlur={(e) => {
                const upiId = e.target.value.trim();
                setState((s) => ({
                  ...s, me: { ...s.me, upiId },
                  groups: s.groups.map((g) => ({
                    ...g, members: g.members.map((m) => (m.id === s.me.id ? { ...m, upiId } : m)),
                  })),
                }));
              }} />
            <button className="settings-row" onClick={shareStandingsWhatsApp}>
              <span>💬 WhatsApp sharing<br />
                <span className="muted small">Hisaab/standings WhatsApp par bhejo</span></span>
              <span>›</span>
            </button>
          </section>

          <p className="eyebrow">DATA</p>
          <section className="card">
            <label className="settings-row file-row">
              <span>⬆️ Import data<br />
                <span className="muted small">CSV file se kharche "{group.name}" me lao</span></span>
              <span>›</span>
              <input type="file" accept=".csv,text/csv" hidden
                onChange={(e) => { importCsv(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            <button className="settings-row" onClick={() => exportCsv()}>
              <span>⬇️ Export CSV<br /><span className="muted small">"{group.name}" ke kharche CSV me</span></span>
              <span>›</span>
            </button>
            <button className="settings-row" onClick={exportPdf}>
              <span>🖨️ Export PDF / Print<br /><span className="muted small">"{group.name}" ki report</span></span>
              <span>›</span>
            </button>
            <button className="settings-row" onClick={() => exportExcel()}>
              <span>📗 Export Excel (.xls)<br /><span className="muted small">Kharche, balance, rent ledger, food — Excel/Sheets me khulega</span></span>
              <span>›</span>
            </button>
            <button className="settings-row" onClick={exportBackup}>
              <span>💾 JSON Backup download<br /><span className="muted small">Poora data ek file me — Drive me rakh sakte ho (Drive backup ka substitute)</span></span>
              <span>›</span>
            </button>
            <label className="settings-row file-row">
              <span>♻️ JSON Backup import<br /><span className="muted small">Backup file se data wapas lao (current data replace hoga)</span></span>
              <span>›</span>
              <input type="file" accept=".json,application/json" hidden
                onChange={(e) => { importBackup(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          </section>

          <p className="eyebrow">HELP</p>
          <section className="card">
            <a className="settings-row" href="mailto:iamrocky899@gmail.com?subject=RoomMate%20feedback">
              <span>✉️ Send feedback<br /><span className="muted small">Ideas, requests, kuch bhi</span></span><span>›</span>
            </a>
            <button className="settings-row" onClick={() => setHelpModal('privacy')}>
              <span>🛡️ Privacy policy</span><span>›</span>
            </button>
            <button className="settings-row" onClick={() => setHelpModal('terms')}>
              <span>📜 Terms of use<br /><span className="muted small">Terms &amp; Conditions · Version 1.3.1</span></span><span>›</span>
            </button>
          </section>

          <p className="eyebrow">{t('about').toUpperCase()}</p>
          <section className="card about-card">
            <img className="about-icon" src={APP_ICON} alt="RoomMate app icon" width="96" height="96" />
            <h2>RoomMate</h2>
            <p className="muted">Split Expenses · Version 1.3.1</p>
            <p>Roommates, doston aur family ke beech kharcha baantne ka
              simple app — group banao, kharcha add karo, dekho kaun
              kisko kitna dega, aur UPI se settle karo.</p>
            <p><strong>No ads · No limits · Bilkul free</strong></p>
            <div className="row"><span>👨‍💻 {t('developedBy')}</span><strong>Rakibul Islam (Rocky)</strong></div>
            <div className="row"><span>🐙 GitHub</span>
              <a href="https://github.com/iamrocky899-sketch/roommate" target="_blank" rel="noreferrer">
                iamrocky899-sketch/roommate
              </a>
            </div>
            <div className="row"><span>📜 License</span><strong>MIT — free &amp; open source</strong></div>
            <p className="muted">Ye app har koi free me use, badal aur baant sakta hai.
              Made with ❤️ in Assam, India.</p>
          </section>

          <section className="card">
            <button className="danger wide" onClick={() => {
              if (window.confirm('Pakka? Is phone ka saara RoomMate data (groups, kharche, settings) delete ho jayega.')) {
                localStorage.removeItem(STORAGE_KEY);
                localStorage.removeItem('roommate-cloud');
                window.location.reload();
              }
            }}>🗑️ Delete data (is phone se)</button>
          </section>
          <p className="muted small center">RoomMate 1.3.1 · Developer: Rakibul Islam (Rocky)</p>
        </main>
      )}

      {deleteModal && (
        <div className="modal-backdrop" onClick={() => setDeleteModal(null)}>
          <section className="card modal" role="dialog" aria-modal="true"
            onClick={(e) => e.stopPropagation()}>
            {deleteModal.type === 'not-creator' && (
              <>
                <h3>🔒 Group delete nahi hoga</h3>
                <p>Sirf group banane wala hi group delete kar sakta hai.</p>
                <p className="muted">Is group ke creator <strong>{nameOf(group.creatorId)}</strong> hain.
                  Baad me add hue members group delete nahi kar sakte.</p>
                <button className="primary wide" onClick={() => setDeleteModal(null)}>Samajh gaya</button>
              </>
            )}
            {deleteModal.type === 'members-remain' && (
              <>
                <h3>👥 Pehle members remove karo</h3>
                <p>Group delete karne se pehle sab members ko remove karna zaroori hai.</p>
                <p className="muted">Abhi ye {membersBlockingDelete(group).length} member(s) group me hain.
                  Ek-ek karke sabko remove karo — jiska balance baki hai, use pehle settle karna hoga.</p>
                {membersBlockingDelete(group).map((m) => (
                  <div className="row" key={m.id}>
                    <span>{m.name}</span>
                    <strong className={(balances[m.id] ?? 0) === 0 ? 'pos' : 'neg'}>
                      {(balances[m.id] ?? 0) === 0
                        ? 'Balance saaf ✅'
                        : `Balance baki: ${formatINR(balances[m.id])}`}
                    </strong>
                  </div>
                ))}
                <button className="primary wide" onClick={goToMembers}>Members remove karne jao</button>
                <button className="ghost wide" onClick={() => setDeleteModal(null)}>Cancel</button>
              </>
            )}
            {deleteModal.type === 'balance' && deleteModal.member && (
              <>
                <h3>⚖️ Pehle settle karo</h3>
                <p><strong>{deleteModal.member.name}</strong> ka balance{' '}
                  <strong>{formatINR(balances[deleteModal.member.id] ?? 0)}</strong> baki hai —
                  pehle settle karo, tabhi remove hoga. Hisaab adhoora chhodkar
                  member remove nahi hota.</p>
                <button className="primary wide" onClick={() => {
                  setDeleteModal(null); setTab('groups'); setView('settle');
                }}>Settle karne jao</button>
                <button className="ghost wide" onClick={() => setDeleteModal(null)}>Cancel</button>
              </>
            )}
            {deleteModal.type === 'creator-remove' && deleteModal.member && (
              <>
                <h3>🏠 Creator remove nahi hoga</h3>
                <p><strong>{deleteModal.member.name}</strong> is group ke creator hain —
                  creator ko group se remove nahi kiya ja sakta.</p>
                <button className="primary wide" onClick={() => setDeleteModal(null)}>Samajh gaya</button>
              </>
            )}
            {deleteModal.type === 'remove-confirm' && deleteModal.member && (
              <>
                <h3>👤 Member remove karein?</h3>
                <p><strong>{deleteModal.member.name}</strong> ko "{group.name}" se remove karein?
                  Purana hisaab history me rahega, lekin unka group access khatm ho jayega.</p>
                <button className="danger wide"
                  onClick={() => confirmRemoveMember(deleteModal.member)}>Haan, remove karo</button>
                <button className="ghost wide" onClick={() => setDeleteModal(null)}>Cancel</button>
              </>
            )}
            {deleteModal.type === 'last-group' && (
              <>
                <h3>🏠 Aakhri group hai</h3>
                <p>Ye tumhara aakhri group hai — pehle ek aur group banao,
                  phir ise delete kar sakte ho.</p>
                <button className="primary wide" onClick={() => {
                  setDeleteModal(null); setShowNewGroup(true);
                }}>Naya group banao</button>
                <button className="ghost wide" onClick={() => setDeleteModal(null)}>Cancel</button>
              </>
            )}
            {deleteModal.type === 'confirm' && (
              <>
                <h3>🗑️ Group delete karein?</h3>
                <p>"{group.name}" group hamesha ke liye delete ho jayega —
                  iska saara hisaab, chat aur receipt photos ud jayenge.
                  Ye wapas nahi aayega.</p>
                <button className="danger wide" onClick={confirmDeleteGroup}>
                  Haan, group delete karo</button>
                <button className="ghost wide" onClick={() => setDeleteModal(null)}>Cancel</button>
              </>
            )}
          </section>
        </div>
      )}

      {helpModal && (
        <div className="modal-backdrop" onClick={() => setHelpModal(null)}>
          <section className={`card modal ${helpModal === 'terms' ? 'terms-modal' : ''}`}
            role="dialog" aria-modal="true"
            onClick={(e) => e.stopPropagation()}>
            {helpModal === 'privacy' ? (
              <>
                <h3>🛡️ Privacy policy</h3>
                <p>RoomMate tumhara data bechta nahi hai, ads nahi dikhata,
                  aur koi analytics tracker nahi hai. Bina Google sign-in ke
                  data sirf tumhare phone/browser me rehta hai. Sign-in karne
                  par group ka data Firebase (Google, Mumbai region) par sync
                  hota hai aur sirf us group ke members ko dikhta hai —
                  public preview band hai. Receipt photo group ke sab members
                  ko dikhti hai. UPI payment tumhare apne UPI app se hota hai —
                  RoomMate tumhara PIN kabhi nahi dekhta aur paisa apne paas
                  nahi rakhta. Poori jaankari Terms of use ke section 8 me hai.</p>
              </>
            ) : (
              <TermsView />
            )}
            <button className="primary wide" onClick={() => setHelpModal(null)}>Samajh gaya</button>
          </section>
        </div>
      )}

      {(tab === 'home' || tab === 'groups') && !view && (
        <button className="add-expense-fab" onClick={() => openAdd()}>＋ ADD EXPENSE</button>
      )}

      <nav className="tabbar">
        {[['home', '🏠', t('home')], ['groups', '👥', 'Groups'],
          ['activity', '🔔', t('activity')], ['settings', '⚙️', 'Settings']].map(([key, icon, label]) => (
          <button key={key} className={tab === key && !view ? 'active' : ''} onClick={() => goTab(key)}>
            <span className="tab-icon">{icon}</span>
            <span>{label}</span>
            {tab === key && !view && <span className="tab-dot" />}
          </button>
        ))}
      </nav>
    </div>
  );
}

// Renders **bold** segments inside plain terms text.
function richText(text) {
  return text.split('**').map((part, i) => (i % 2 === 1
    ? <strong key={i}>{part}</strong>
    : <span key={i}>{part}</span>));
}

function TermsView() {
  return (
    <div className="terms-scroll">
      <h3>📜 {TERMS_META.title}</h3>
      <p className="muted small">
        Effective: {TERMS_META.effectiveDate} · Version {TERMS_META.version}<br />
        Developer: {TERMS_META.developer}
      </p>
      <h4>Short me samjho (Hinglish summary)</h4>
      <ul className="terms-list">
        {TERMS_SUMMARY_HINGLISH.map((line, i) => <li key={i}>{richText(line)}</li>)}
      </ul>
      <p className="muted small">Neeche poora English text hai — wahi asli agreement hai.
        Summary aur English text me kabhi farak ho to English text maana jayega.</p>
      {TERMS_SECTIONS.map((section) => (
        <div key={section.heading}>
          <h4>{section.heading}</h4>
          {section.body.map((para, i) => <p key={i}>{richText(para)}</p>)}
        </div>
      ))}
    </div>
  );
}

function Toggle({ on, onChange }) {
  return (
    <button type="button" role="switch" aria-checked={on}
      className={`toggle ${on ? 'on' : ''}`} onClick={() => onChange(!on)}>
      <span className="toggle-knob" />
    </button>
  );
}

function Celebration() {
  return (
    <section className="card celebration">
      <div className="confetti" aria-hidden="true">
        {['🎉', '🎊', '✨', '🎉', '🎊', '✨', '🎉'].map((e, i) => (
          <span key={i} style={{ animationDelay: `${i * 0.15}s` }}>{e}</span>
        ))}
      </div>
      <h3>Sab settle ho gaya! 🎉</h3>
      <p className="muted">Koi kisi ko kuch nahi dena. Hisaab bilkul saaf hai.</p>
    </section>
  );
}

function Onboarding({ onDone }) {
  const [myName, setMyName] = useState('');
  const [myUpi, setMyUpi] = useState('');
  const [groupName, setGroupName] = useState('');
  const [groupType, setGroupType] = useState(GROUP_TYPES[0]);
  const [friends, setFriends] = useState('');
  const ready = myName.trim() && groupName.trim();
  return (
    <div className="app onboarding">
      <img className="about-icon" src={APP_ICON} alt="RoomMate app icon" width="96" height="96" />
      <h1>RoomMate</h1>
      <p className="muted">Kharcha baanto, hisaab saaf rakho. No ads, no limits.</p>
      <label>Tumhara naam
        <input value={myName} onChange={(e) => setMyName(e.target.value)} placeholder="Rocky" />
      </label>
      <label>Tumhari UPI ID (optional)
        <input value={myUpi} onChange={(e) => setMyUpi(e.target.value)} placeholder="rocky@okaxis" />
      </label>
      <label>Group ka naam
        <input value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="Hamara Room" />
      </label>
      <label>Group type
        <select value={groupType} onChange={(e) => setGroupType(e.target.value)}>
          {GROUP_TYPES.map((tp) => <option key={tp}>{tp}</option>)}
        </select>
      </label>
      <label>Doston ke naam (comma se alag karo, app na ho tab bhi chalega)
        <input value={friends} onChange={(e) => setFriends(e.target.value)} placeholder="Amit, Sana, Rahul" />
      </label>
      <button className="primary wide" disabled={!ready} onClick={() => onDone({
        myName: myName.trim(), myUpi: myUpi.trim(), groupName: groupName.trim(), groupType,
        friendNames: [...new Map(friends.split(',').map((f) => f.trim()).filter(Boolean)
        .map((f) => [f.toLowerCase(), f])).values()],
      })}>Group Banao</button>
      <p className="muted small">
        Data isi phone me save hota hai; Settings me Google sign-in karne par sabke phone par live sync bhi hoga.
      </p>
    </div>
  );
}

function NewGroup({ onCreate, onCancel }) {
  const [groupName, setGroupName] = useState('');
  const [groupType, setGroupType] = useState(GROUP_TYPES[0]);
  const [friends, setFriends] = useState('');
  return (
    <section className="card">
      <h3>Naya group</h3>
      <label>Group ka naam
        <input value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="Goa Trip" autoFocus />
      </label>
      <label>Group type
        <select value={groupType} onChange={(e) => setGroupType(e.target.value)}>
          {GROUP_TYPES.map((tp) => <option key={tp}>{tp}</option>)}
        </select>
      </label>
      <label>Doston ke naam (comma se alag karo)
        <input value={friends} onChange={(e) => setFriends(e.target.value)} placeholder="Amit, Sana" />
      </label>
      <div className="row">
        <button className="ghost" onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={!groupName.trim()} onClick={() => onCreate({
          groupName: groupName.trim(), groupType,
          friendNames: [...new Map(friends.split(',').map((f) => f.trim()).filter(Boolean)
        .map((f) => [f.toLowerCase(), f])).values()],
        })}>Group Banao</button>
      </div>
    </section>
  );
}

function Members({ group, meId, balances, t, onAdd, onUpi, isAdmin, onRemove }) {
  const [name, setName] = useState('');
  return (
    <section className="card" id="members-section">
      <h3>{t('membersTitle')}</h3>
      {group.members.map((m) => (
        <div className="row" key={m.id}>
          <span>
            {m.name}{m.id === meId ? ` (${t('you')})` : ''}
            <br />
            <input className="inline-input" placeholder="UPI ID (optional)" defaultValue={m.upiId}
              onBlur={(e) => onUpi(m.id, e.target.value.trim())} />
          </span>
          <span>
            <strong className={(balances[m.id] ?? 0) >= 0 ? 'pos' : 'neg'}>
              {formatINR(balances[m.id] ?? 0)}
            </strong>
            {group.adminId === m.id && <span className="muted small"> 👑 Admin</span>}
            {group.creatorId === m.id && <span className="muted small"> 🏠 Creator</span>}
            {isAdmin && m.id !== meId && (
              <> <button className="ghost small" onClick={() => onRemove(m)}>Remove</button></>
            )}
          </span>
        </div>
      ))}
      <div className="row">
        <input id="add-member-input" placeholder={t('addMember')} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="primary"
          disabled={!name.trim() || group.members.some((m) => m.name.toLowerCase() === name.trim().toLowerCase())}
          onClick={() => { onAdd(name.trim()); setName(''); }}>
          {t('add')}
        </button>
      </div>
    </section>
  );
}

function ExpenseRow({ expense: e, nameOf, t, paidByLabel, onDelete, onComment }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const comments = e.comments ?? [];
  return (
    <div className="expense-block">
      <div className="row">
        <span>
          {e.desc} {e.recurring ? '🔁' : ''}{' '}
          <span className="muted">· {e.category} · {nameOf(e.payerId)} {paidByLabel}</span>
          <br />
          <button className="ghost small" onClick={() => setOpen((v) => !v)}>
            💬 {comments.length}
          </button>
          {(e.receipt || e.hasReceipt) && (
            <button className="ghost small" onClick={() => setOpen(true)}>🧾 Receipt</button>
          )}
        </span>
        <span>
          <strong>{formatINR(e.amountPaise)}</strong>{' '}
          <button className="ghost small" aria-label="Delete expense" onClick={onDelete}>✕</button>
        </span>
      </div>
      {open && (
        <div className="comments">
          {e.receipt ? (
            <a href={e.receipt} target="_blank" rel="noreferrer">
              <img className="receipt-thumb" src={e.receipt} alt={`Receipt: ${e.desc}`} />
            </a>
          ) : e.hasReceipt && (
            <p className="muted small">🧾 Receipt photo load ho rahi hai — sign in aur internet on rakho, group ke sab members ko dikhegi.</p>
          )}
          {e.items?.length > 0 && (
            <p className="muted small">
              {e.items.map((it) => `${it.name} ${formatINR(it.amountPaise)}`).join(' · ')}
            </p>
          )}
          {comments.map((c) => (
            <p key={c.id} className="small"><strong>{nameOf(c.authorId)}:</strong> {c.text}</p>
          ))}
          <div className="row">
            <input placeholder={t('comment')} value={text} onChange={(ev) => setText(ev.target.value)} />
            <button className="primary" disabled={!text.trim()}
              onClick={() => { onComment(text.trim()); setText(''); }}>{t('send')}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Recurring({ group, nameOf, meId, t, updateGroup }) {
  const [desc, setDesc] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('Rent');
  const [payerId, setPayerId] = useState(meId);
  const [day, setDay] = useState('1');
  const recurring = group.recurring ?? [];

  const add = () => {
    const amountPaise = toPaiseSafe(amount);
    const dayOfMonth = Math.min(28, Math.max(1, Number(day) || 1));
    const r = {
      id: uid(), desc: desc.trim(), category, payerId, amountPaise, dayOfMonth,
      participantIds: group.members.map((m) => m.id), lastAdded: '',
    };
    updateGroup((g) => applyRecurringToGroup({ ...g, recurring: [...(g.recurring ?? []), r] }));
    setDesc(''); setAmount('');
  };

  return (
    <section className="card">
      <h3>🔁 {t('recurring')}</h3>
      {recurring.length === 0 && (
        <p className="muted">Rent, bijli bill jaise har mahine wale kharche yahan lagao — date aate hi apne aap add ho jayenge.</p>
      )}
      {recurring.map((r) => (
        <div className="row" key={r.id}>
          <span>{r.desc} <span className="muted">· har mahine ki {r.dayOfMonth} tareekh · {nameOf(r.payerId)}</span></span>
          <span>
            <strong>{formatINR(r.amountPaise)}</strong>{' '}
            <button className="ghost small" aria-label="Delete recurring"
              onClick={() => updateGroup((g) => ({ ...g, recurring: g.recurring.filter((x) => x.id !== r.id) }))}>✕</button>
          </span>
        </div>
      ))}
      <div className="row">
        <input placeholder="Rent / Bijli bill" value={desc} onChange={(e) => setDesc(e.target.value)} />
        <input placeholder="₹ amount" inputMode="decimal" value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} />
      </div>
      <div className="row">
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
        </select>
        <select value={payerId} onChange={(e) => setPayerId(e.target.value)}>
          {group.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <input placeholder="Tareekh (1-28)" inputMode="numeric" value={day}
          onChange={(e) => setDay(e.target.value.replace(/[^0-9]/g, ''))} />
      </div>
      <button className="primary wide" disabled={!desc.trim() || !(Number(amount) > 0)} onClick={add}>
        Recurring Lagao
      </button>
    </section>
  );
}

function applyRecurringToGroup(g) {
  const wrapped = applyRecurring({ groups: [g] });
  return wrapped.groups[0];
}

// Downscale receipt photo to a small JPEG dataURL (target <= ~90KB) so it
// fits a Firestore doc and the free 1GiB quota holds ~10k receipts.
async function compressReceipt(file) {
  const bitmap = await createImageBitmap(file);
  let maxSide = 900;
  let best = '';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.72, 0.55, 0.4, 0.28, 0.2]) {
      const url = canvas.toDataURL('image/jpeg', quality);
      best = url;
      if (dataUrlBytes(url) <= RECEIPT_TARGET_BYTES) return url;
    }
    maxSide = Math.round(maxSide * 0.7);
  }
  return best;
}

function AddExpense({ members, meId, t, onSave, prefill }) {
  const [amount, setAmount] = useState('');
  const [desc, setDesc] = useState(prefill?.desc ?? '');
  const [category, setCategory] = useState(prefill?.category ?? CATEGORIES[0]);
  const [payerId, setPayerId] = useState(meId);
  const [participants, setParticipants] = useState(members.map((m) => m.id));
  const [splitType, setSplitType] = useState('equal');
  const [custom, setCustom] = useState({});
  const [items, setItems] = useState([{ id: uid(), name: '', amount: '', memberIds: members.map((m) => m.id) }]);
  const [receipt, setReceipt] = useState('');
  const [receiptMsg, setReceiptMsg] = useState('');
  const attachReceipt = async (file) => {
    if (!file) return;
    try {
      const url = await compressReceipt(file);
      setReceipt(url);
      setReceiptMsg(`🧾 Receipt lag gayi (${Math.round(dataUrlBytes(url) / 1024)} KB) — sign in par group ke sab members ko dikhegi.`);
    } catch { setReceiptMsg('⚠️ Photo nahi lagi — doosri photo try karo.'); }
  };

  const toggle = (id) =>
    setParticipants((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const itemData = items
    .filter((it) => it.name.trim() && Number(it.amount) > 0)
    .map((it) => ({ name: it.name.trim(), amountPaise: toPaiseSafe(it.amount), memberIds: it.memberIds }));
  let itemResult = null;
  if (splitType === 'items' && itemData.length) {
    try { itemResult = splitItems(itemData); } catch { itemResult = null; }
  }
  const amountPaise = splitType === 'items'
    ? (itemResult?.totalPaise ?? 0)
    : (amount ? toPaiseSafe(amount) : 0);

  function buildShares() {
    if (splitType === 'treat') return [{ memberId: payerId, sharePaise: amountPaise }];
    if (splitType === 'items') return itemResult.shares;
    if (splitType === 'exact') {
      return splitExact(amountPaise,
        participants.map((id) => ({ memberId: id, sharePaise: toPaiseSafe(custom[id] || 0) })));
    }
    if (splitType === 'percent') {
      return splitPercent(amountPaise,
        participants.map((id) => ({ memberId: id, percent: Number(custom[id] || 0) })));
    }
    return splitEqual(amountPaise, participants);
  }

  let shares = null;
  let splitError = '';
  if (amountPaise > 0 && (splitType === 'items' || participants.length > 0)) {
    try { shares = buildShares(); } catch {
      splitError = splitType === 'exact'
        ? `Exact shares ka total ${formatINR(amountPaise)} hona chahiye`
        : 'Percentages ka total 100 hona chahiye';
    }
  }
  const ready = amountPaise > 0 && desc.trim() && shares &&
    (splitType === 'items' ? itemData.every((it) => it.memberIds.length > 0) : participants.length > 0);

  const updateItem = (id, patch) =>
    setItems((list) => list.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  const toggleItemMember = (item, memberId) =>
    updateItem(item.id, {
      memberIds: item.memberIds.includes(memberId)
        ? item.memberIds.filter((x) => x !== memberId)
        : [...item.memberIds, memberId],
    });

  return (
    <main>
      <section className="card">
        <h3>{t('addExpense')}</h3>
        {splitType !== 'items' ? (
          <label className="amount-label">₹
            <input className="amount-input" inputMode="decimal" placeholder="0" value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} autoFocus />
          </label>
        ) : (
          <p className="amount-label">₹ {formatINR(amountPaise)} <span className="muted small">(items ka total)</span></p>
        )}
        <label>{t('whatFor')}
          <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Dinner, sabzi, cab…" />
        </label>
        <div className="chips">
          {CATEGORIES.map((c) => (
            <button key={c} className={category === c ? 'chip active' : 'chip'} onClick={() => setCategory(c)}>{c}</button>
          ))}
        </div>
        <label>{t('whoPaid')}
          <select value={payerId} onChange={(e) => setPayerId(e.target.value)}>
            {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>

        <p className="muted">{t('howSplit')}</p>
        <div className="chips">
          {[['equal', 'Equal'], ['exact', 'Exact ₹'], ['percent', 'Percentage %'],
            ['items', 'Item-by-item 🧾'], ['treat', 'My Treat 🎉']].map(([type, label]) => (
            <button key={type} className={splitType === type ? 'chip active' : 'chip'}
              onClick={() => setSplitType(type)}>{label}</button>
          ))}
        </div>

        {splitType === 'treat' && <p className="muted">{t('treatNote')}</p>}

        {splitType === 'items' && (
          <div>
            {items.map((item) => (
              <div className="item-block" key={item.id}>
                <div className="row">
                  <input placeholder="Item ka naam (Pizza, Chai…)" value={item.name}
                    onChange={(e) => updateItem(item.id, { name: e.target.value })} />
                  <input placeholder="₹" inputMode="decimal" value={item.amount}
                    onChange={(e) => updateItem(item.id, { amount: e.target.value.replace(/[^0-9.]/g, '') })} />
                  <button className="ghost small" aria-label="Delete item"
                    onClick={() => setItems((list) => list.filter((x) => x.id !== item.id))}>✕</button>
                </div>
                <div className="chips">
                  {members.map((m) => (
                    <button key={m.id}
                      className={item.memberIds.includes(m.id) ? 'chip active' : 'chip'}
                      onClick={() => toggleItemMember(item, m.id)}>{m.name}</button>
                  ))}
                </div>
              </div>
            ))}
            <button className="ghost wide"
              onClick={() => setItems((list) => [...list, { id: uid(), name: '', amount: '', memberIds: members.map((m) => m.id) }])}>
              + Item add karo
            </button>
            {itemData.some((it) => it.memberIds.length === 0) && (
              <p className="neg">Har item ke liye kam se kam ek member chuno.</p>
            )}
            {itemResult && (
              <p className="muted">
                {itemResult.shares.map((s) =>
                  `${members.find((m) => m.id === s.memberId)?.name}: ${formatINR(s.sharePaise)}`).join(' · ')}
              </p>
            )}
          </div>
        )}

        {splitType !== 'treat' && splitType !== 'items' && (
          <>
            <p className="muted">{t('whoShares')}</p>
            <div className="chips">
              {members.map((m) => (
                <button key={m.id} className={participants.includes(m.id) ? 'chip active' : 'chip'}
                  onClick={() => toggle(m.id)}>{m.name}</button>
              ))}
            </div>
            {(splitType === 'exact' || splitType === 'percent') && participants.map((id) => (
              <div className="row" key={id}>
                <span>{members.find((m) => m.id === id)?.name}</span>
                <input className="inline-input narrow" inputMode="decimal"
                  placeholder={splitType === 'exact' ? '₹ amount' : '% percent'}
                  value={custom[id] ?? ''}
                  onChange={(e) => setCustom((c) => ({ ...c, [id]: e.target.value.replace(/[^0-9.]/g, '') }))} />
              </div>
            ))}
          </>
        )}

        <label>🧾 Receipt photo (optional)
          <input type="file" accept="image/*"
            onChange={(e) => { attachReceipt(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {receipt && <img className="receipt-thumb" src={receipt} alt="Receipt" />}
        {receiptMsg && <p className="muted small">{receiptMsg}</p>}
        {splitError && amountPaise > 0 && <p className="neg">{splitError}</p>}
        {ready && splitType === 'equal' && (
          <p className="muted">Har ek ka share: {formatINR(Math.round(amountPaise / participants.length))}</p>
        )}
        <button className="primary wide" disabled={!ready} onClick={() => onSave({
          id: uid(), desc: desc.trim(), category, payerId, amountPaise, splitType, shares,
          items: splitType === 'items' ? itemData : undefined,
          receipt: receipt || undefined,
          hasReceipt: Boolean(receipt),
          comments: [], createdAt: Date.now(),
        })}>{t('save')}</button>
      </section>
    </main>
  );
}

function Household({ group, meId, isAdmin, nameOf, updateGroup, onConvertGrocery }) {
  const h = group.household;
  const [rentMember, setRentMember] = useState(meId);
  const [rentPeriod, setRentPeriod] = useState(monthKey());
  const [rentAmount, setRentAmount] = useState('');
  const [rentDue, setRentDue] = useState('5');
  const [rentMsg, setRentMsg] = useState('');
  const [payInputs, setPayInputs] = useState({});
  const [foodMember, setFoodMember] = useState(meId);
  const [foodAmount, setFoodAmount] = useState('');
  const [foodNote, setFoodNote] = useState('');
  const [gName, setGName] = useState('');
  const [gQty, setGQty] = useState('');
  const [convertInputs, setConvertInputs] = useState({});

  const setHousehold = (patch) =>
    updateGroup((g) => ({ ...g, household: { ...g.household, ...patch } }));
  const setFood = (patch) =>
    updateGroup((g) => ({
      ...g, household: { ...g.household, food: { ...g.household.food, ...patch } },
    }));

  const addRent = () => {
    const amountPaise = toPaiseSafe(rentAmount);
    if (!isValidPeriod(rentPeriod) || amountPaise <= 0) {
      setRentMsg('Mahina (YYYY-MM) aur sahi rent amount dalo.');
      return;
    }
    if (h.rent.some((e) => e.memberId === rentMember && e.period === rentPeriod)) {
      setRentMsg(`${nameOf(rentMember)} ka ${rentPeriod} rent pehle se laga hai — neeche se payment mark karo ya purana delete karke dobara lagao.`);
      return;
    }
    setRentMsg('');
    setHousehold({
      rent: [...h.rent, {
        id: uid(), memberId: rentMember, period: rentPeriod, amountPaise,
        paidPaise: 0, dueDay: Math.min(28, Math.max(1, Number(rentDue) || 5)),
        createdAt: Date.now(),
      }],
    });
    setRentAmount('');
  };

  const payRent = (entry, full) => {
    const amount = full ? rentPending(entry) : toPaiseSafe(payInputs[entry.id]);
    if (amount <= 0) return;
    setHousehold({
      rent: h.rent.map((e) => (e.id === entry.id ? applyRentPayment(e, amount) : e)),
    });
    setPayInputs((p) => ({ ...p, [entry.id]: '' }));
  };

  const summary = rentSummary(h.rent);
  const food = h.food;
  const foodRows = foodSummary(food, group.members.map((m) => m.id));

  const addContribution = () => {
    const amountPaise = toPaiseSafe(foodAmount);
    if (amountPaise <= 0) return;
    setFood({
      contributions: [...food.contributions, {
        id: uid(), memberId: foodMember, amountPaise,
        period: food.period || monthKey(), note: foodNote.trim(), createdAt: Date.now(),
      }],
    });
    setFoodAmount(''); setFoodNote('');
  };

  const addGrocery = () => {
    if (!gName.trim()) return;
    setHousehold({
      grocery: [...h.grocery, {
        id: uid(), name: gName.trim(), qty: gQty.trim(), addedBy: meId,
        done: false, boughtBy: null, expenseAdded: false, createdAt: Date.now(),
      }],
    });
    setGName(''); setGQty('');
  };

  return (
    <main>
      <section className="card">
        <h3>🏠 Rent Ledger</h3>
        {h.rent.length === 0 && <p className="muted">Har member ka mahine ka rent lagao — kaun kitna diya, kitna baki, sab yahan dikhega.</p>}
        {[...h.rent].sort((a, b) => b.period.localeCompare(a.period)).map((e) => {
          const pending = rentPending(e);
          const status = rentStatus(e);
          return (
            <div className="household-block" key={e.id}>
              <div className="row">
                <span>
                  <strong>{nameOf(e.memberId)}</strong> · {e.period}
                  <span className="muted small"> · due {e.dueDay} tareekh</span>
                  <br />
                  <span className={status === 'paid' ? 'pos small' : 'neg small'}>
                    {status === 'paid' ? '✅ Paid' : status === 'partial'
                      ? `🟡 Partial — ${formatINR(pending)} baki` : `🔴 Pending — ${formatINR(pending)} baki`}
                  </span>
                </span>
                <span>
                  <strong>{formatINR(e.amountPaise)}</strong>
                  {(isAdmin || e.memberId === meId) && (
                    <> <button className="ghost small" aria-label="Delete rent entry"
                      onClick={() => setHousehold({ rent: h.rent.filter((x) => x.id !== e.id) })}>✕</button></>
                  )}
                </span>
              </div>
              {pending > 0 && (
                <div className="row">
                  <input placeholder="Partial ₹" inputMode="decimal" value={payInputs[e.id] ?? ''}
                    onChange={(ev) => setPayInputs((p) => ({ ...p, [e.id]: ev.target.value.replace(/[^0-9.]/g, '') }))} />
                  <button className="ghost" disabled={!(toPaiseSafe(payInputs[e.id]) > 0)}
                    onClick={() => payRent(e, false)}>Payment mark</button>
                  <button className="primary" onClick={() => payRent(e, true)}>Poora paid ✓</button>
                  {e.memberId !== meId && (
                    <a className="ghost button-link" target="_blank" rel="noreferrer"
                      href={whatsappReminderUrl({
                        name: nameOf(e.memberId), amountText: formatINR(pending),
                        what: `rent (${e.period})`, groupName: group.name,
                      })}>💬 Reminder</a>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {Object.keys(summary).length > 0 && (
          <>
            <h4>Pending summary</h4>
            {group.members.filter((m) => summary[m.id]).map((m) => (
              <div className="row" key={m.id}>
                <span>{m.name}</span>
                <span className="muted small">
                  diya {formatINR(summary[m.id].paid)} / {formatINR(summary[m.id].assigned)}
                </span>
                <strong className={summary[m.id].pending ? 'neg' : 'pos'}>
                  {summary[m.id].pending ? `${formatINR(summary[m.id].pending)} baki` : '✅ saaf'}
                </strong>
              </div>
            ))}
          </>
        )}
        <div className="row">
          <select value={rentMember} onChange={(e) => setRentMember(e.target.value)}>
            {group.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <input type="month" value={rentPeriod} onChange={(e) => setRentPeriod(e.target.value)} />
        </div>
        <div className="row">
          <input placeholder="Rent ₹" inputMode="decimal" value={rentAmount}
            onChange={(e) => setRentAmount(e.target.value.replace(/[^0-9.]/g, ''))} />
          <input placeholder="Due tareekh" inputMode="numeric" value={rentDue}
            onChange={(e) => setRentDue(e.target.value.replace(/[^0-9]/g, ''))} />
        </div>
        {rentMsg && <p className="neg">{rentMsg}</p>}
        <button className="primary wide" disabled={!(toPaiseSafe(rentAmount) > 0)} onClick={addRent}>
          Rent Lagao
        </button>
      </section>

      <section className="card">
        <h3>🍲 Food Contribution</h3>
        <div className="segmented">
          {[['fixed', 'Fixed Daily ₹'], ['ondemand', 'On-Demand']].map(([mode, label]) => (
            <button key={mode} className={food.mode === mode ? 'active' : ''}
              onClick={() => setFood({ mode, period: food.period || monthKey() })}>{label}</button>
          ))}
        </div>
        {food.mode === 'fixed' && (
          <>
            <div className="row">
              <label>Roz ka ₹ / member
                <input inputMode="decimal" placeholder="100"
                  defaultValue={food.dailyPaise ? food.dailyPaise / 100 : ''}
                  onBlur={(e) => setFood({ dailyPaise: toPaiseSafe(e.target.value) })} />
              </label>
              <label>Mahina
                <input type="month" value={food.period || monthKey()}
                  onChange={(e) => setFood({ period: e.target.value })} />
              </label>
            </div>
            {group.members.map((m) => {
              const row = foodRows[m.id];
              return (
                <div className="row" key={m.id}>
                  <span>{m.name}
                    <br /><span className="muted small">
                      hona chahiye {formatINR(row.expected)} · diya {formatINR(row.paid)}
                    </span>
                  </span>
                  <label className="days-label">din
                    <input className="inline-input narrow" inputMode="numeric"
                      defaultValue={row.days || ''}
                      onBlur={(e) => setFood({
                        days: { ...food.days, [m.id]: Math.max(0, Math.min(31, Number(e.target.value) || 0)) },
                      })} />
                  </label>
                  <strong className={row.balance >= 0 ? 'pos' : 'neg'}>
                    {row.balance >= 0 ? `+${formatINR(row.balance)}` : `${formatINR(-row.balance)} baki`}
                  </strong>
                  {row.balance < 0 && m.id !== meId && (
                    <a className="ghost small button-link" target="_blank" rel="noreferrer"
                      href={whatsappReminderUrl({
                        name: m.name, amountText: formatINR(-row.balance),
                        what: `food contribution (${food.period || monthKey()})`, groupName: group.name,
                      })}>💬</a>
                  )}
                </div>
              );
            })}
          </>
        )}
        {food.mode === 'ondemand' && group.members.map((m) => (
          <div className="row" key={m.id}>
            <span>{m.name}</span>
            <strong className="pos">diya {formatINR(foodRows[m.id].paid)}</strong>
          </div>
        ))}
        <h4>Contribution add karo</h4>
        <div className="row">
          <select value={foodMember} onChange={(e) => setFoodMember(e.target.value)}>
            {group.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <input placeholder="₹ amount" inputMode="decimal" value={foodAmount}
            onChange={(e) => setFoodAmount(e.target.value.replace(/[^0-9.]/g, ''))} />
        </div>
        <input placeholder="Note (optional) — sabzi, doodh…" value={foodNote}
          onChange={(e) => setFoodNote(e.target.value)} />
        <button className="primary wide" disabled={!(toPaiseSafe(foodAmount) > 0)} onClick={addContribution}>
          Contribution Add Karo
        </button>
        {food.contributions.length > 0 && (
          <>
            <h4>History</h4>
            {[...food.contributions].reverse().slice(0, 15).map((c) => (
              <div className="row" key={c.id}>
                <span>{nameOf(c.memberId)} <span className="muted small">
                  · {new Date(c.createdAt).toLocaleDateString('en-IN')}{c.note ? ` · ${c.note}` : ''}</span></span>
                <span><strong>{formatINR(c.amountPaise)}</strong>{' '}
                  <button className="ghost small" aria-label="Delete contribution"
                    onClick={() => setFood({ contributions: food.contributions.filter((x) => x.id !== c.id) })}>✕</button>
                </span>
              </div>
            ))}
          </>
        )}
      </section>

      <section className="card">
        <h3>🛒 Grocery List</h3>
        {h.grocery.length === 0 && <p className="muted">Kya lana hai, yahan likho — jo le aaye, tick kar do.</p>}
        {h.grocery.map((item) => (
          <div className="household-block" key={item.id}>
            <div className="row">
              <label className="grocery-check">
                <input type="checkbox" checked={item.done}
                  onChange={(e) => setHousehold({
                    grocery: h.grocery.map((x) => (x.id === item.id
                      ? { ...x, done: e.target.checked, boughtBy: e.target.checked ? meId : null } : x)),
                  })} />
                <span className={item.done ? 'done-text' : ''}>
                  {item.name}{item.qty ? ` · ${item.qty}` : ''}
                  <br /><span className="muted small">
                    {nameOf(item.addedBy)} ne likha{item.done && item.boughtBy ? ` · ${nameOf(item.boughtBy)} le aaya` : ''}
                    {item.expenseAdded ? ' · kharcha add ho gaya ✅' : ''}
                  </span>
                </span>
              </label>
              <button className="ghost small" aria-label="Delete grocery item"
                onClick={() => setHousehold({ grocery: h.grocery.filter((x) => x.id !== item.id) })}>✕</button>
            </div>
            {item.done && !item.expenseAdded && (
              <div className="row">
                <input placeholder="Kitne ka aaya ₹" inputMode="decimal" value={convertInputs[item.id] ?? ''}
                  onChange={(e) => setConvertInputs((p) => ({ ...p, [item.id]: e.target.value.replace(/[^0-9.]/g, '') }))} />
                <button className="ghost" disabled={!(toPaiseSafe(convertInputs[item.id]) > 0)}
                  onClick={() => onConvertGrocery(item, toPaiseSafe(convertInputs[item.id]))}>
                  Kharcha banao (sab me baanto)
                </button>
              </div>
            )}
          </div>
        ))}
        <div className="row">
          <input placeholder="Item — Atta, doodh, sabzi…" value={gName} onChange={(e) => setGName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') addGrocery(); }} />
          <input placeholder="Qty — 5 kg" value={gQty} onChange={(e) => setGQty(e.target.value)} />
          <button className="primary" disabled={!gName.trim()} onClick={addGrocery}>Add</button>
        </div>
        {h.grocery.some((x) => x.done) && (
          <button className="ghost wide"
            onClick={() => setHousehold({ grocery: h.grocery.filter((x) => !x.done) })}>
            Tick kiye hue saaf karo
          </button>
        )}
      </section>
    </main>
  );
}


function Trip({ group, meId, nameOf, t, allSettled, onChat }) {
  const [text, setText] = useState('');
  const [wheelName, setWheelName] = useState('');
  const [spinning, setSpinning] = useState(false);
  const timer = useRef(null);
  const awards = useMemo(() => computeAwards(group.expenses), [group.expenses]);
  const chat = group.chat ?? [];

  useEffect(() => () => clearInterval(timer.current), []);

  const spin = () => {
    if (spinning || group.members.length === 0) return;
    setSpinning(true);
    const winner = group.members[Math.floor(Math.random() * group.members.length)];
    let ticks = 0;
    const totalTicks = 24;
    clearInterval(timer.current);
    timer.current = setInterval(() => {
      ticks += 1;
      setWheelName(group.members[Math.floor(Math.random() * group.members.length)].name);
      if (ticks >= totalTicks) {
        clearInterval(timer.current);
        setWheelName(winner.name);
        setSpinning(false);
      }
    }, 90);
  };

  return (
    <main>
      {allSettled && <Celebration />}

      <section className="card">
        <h3>🎡 {t('wheel')}</h3>
        <div className={`wheel ${spinning ? 'spinning' : ''}`}>{wheelName || '?'}</div>
        <button className="primary wide" disabled={spinning} onClick={spin}>{t('spin')}</button>
        {wheelName && !spinning && <p className="muted">Agla kharcha <strong>{wheelName}</strong> dega! 😄</p>}
      </section>

      <section className="card">
        <h3>{t('awards')}</h3>
        {!awards ? <p className="muted">Pehla kharcha add karo, awards apne aap banenge.</p> : (
          <>
            <div className="row"><span>💰 Top payer</span>
              <strong>{nameOf(awards.topPayer.memberId)} · {formatINR(awards.topPayer.amountPaise)}</strong></div>
            <div className="row"><span>🎉 Most generous (treats)</span>
              <strong>{awards.mostGenerous
                ? `${nameOf(awards.mostGenerous.memberId)} · ${formatINR(awards.mostGenerous.amountPaise)}`
                : 'Abhi koi treat nahi'}</strong></div>
            <div className="row"><span>🧾 Biggest bill</span>
              <strong>{awards.biggestBill.desc} · {formatINR(awards.biggestBill.amountPaise)}</strong></div>
          </>
        )}
      </section>

      <section className="card">
        <h3>💬 {t('chat')}</h3>
        {chat.length === 0 && <p className="muted">Pehla message bhejo!</p>}
        <div className="chat-list">
          {chat.map((msg) => (
            <div key={msg.id} className={`chat-msg ${msg.authorId === meId ? 'mine' : ''}`}>
              <strong>{nameOf(msg.authorId)}</strong>
              <p>{msg.text}</p>
              <span className="muted small">
                {new Date(msg.createdAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}
              </span>
            </div>
          ))}
        </div>
        <div className="row">
          <input placeholder="Message likho…" value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && text.trim()) { onChat(text.trim()); setText(''); } }} />
          <button className="primary" disabled={!text.trim()}
            onClick={() => { onChat(text.trim()); setText(''); }}>{t('send')}</button>
        </div>
      </section>
    </main>
  );
}

function Activity({ groups, meId, t }) {
  const events = [];
  for (const group of groups) {
    const nameOf = (id) => group.members.find((m) => m.id === id)?.name ?? '—';
    for (const e of group.expenses) {
      events.push({ id: `e-${group.id}-${e.id}`, at: e.createdAt, icon: e.recurring ? '🔁' : '🧾',
        text: `${escHtml(nameOf(e.payerId))} ne "${escHtml(e.desc)}" ke ${formatINR(e.amountPaise)} diye`, groupName: group.name });
      for (const c of e.comments ?? []) {
        events.push({ id: `c-${group.id}-${c.id}`, at: c.createdAt, icon: '💬',
          text: `${nameOf(c.authorId)} ne "${escHtml(e.desc)}" par comment kiya: ${c.text}`, groupName: group.name });
      }
    }
    for (const st of group.settlements) {
      events.push({ id: `s-${group.id}-${st.id}`, at: st.createdAt, icon: '✅',
        text: `${nameOf(st.fromId)} ne ${nameOf(st.toId)} ko ${formatINR(st.amountPaise)} settle kiye`, groupName: group.name });
    }
    const hh = group.household ?? {};
    for (const r of hh.rent ?? []) {
      events.push({ id: `r-${group.id}-${r.id}`, at: r.createdAt ?? 0, icon: '🏠',
        text: `${nameOf(r.memberId)} ka ${r.period} rent ${formatINR(r.amountPaise)} laga`, groupName: group.name });
    }
    for (const c of hh.food?.contributions ?? []) {
      events.push({ id: `f-${group.id}-${c.id}`, at: c.createdAt, icon: '🍲',
        text: `${nameOf(c.memberId)} ne food me ${formatINR(c.amountPaise)} diye`, groupName: group.name });
    }
    for (const item of hh.grocery ?? []) {
      events.push({ id: `g-${group.id}-${item.id}`, at: item.createdAt ?? 0, icon: '🛒',
        text: `${nameOf(item.addedBy)} ne grocery list me "${item.name}" likha`, groupName: group.name });
    }
    for (const msg of group.chat ?? []) {
      events.push({ id: `m-${group.id}-${msg.id}`, at: msg.createdAt, icon: '💬',
        text: `${nameOf(msg.authorId)}: ${msg.text}`, groupName: group.name });
    }
  }
  events.sort((a, b) => b.at - a.at);
  return (
    <main>
      <h1 className="page-title big">{t('activity')}</h1>
      <p className="muted">Sab groups ke kharche, settle aur baatein — ek timeline me.</p>
      {events.length === 0 ? (
        <section className="empty-state plain">
          <div className="empty-icon">🗂️</div>
          <h3>Abhi koi activity nahi</h3>
          <p className="muted">Kharcha add karo ya settle karo, timeline yahan dikhegi.</p>
        </section>
      ) : (
        <section className="card">
          {events.slice(0, 80).map((ev) => (
            <div className="row" key={ev.id}>
              <span>{ev.icon} {ev.text}<br /><span className="muted small">{ev.groupName}</span></span>
              <span className="muted small">{new Date(ev.at).toLocaleDateString('en-IN')}</span>
            </div>
          ))}
        </section>
      )}
    </main>
  );
}

function QrImage({ value, size = 200, label }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(value, { width: size, margin: 2 })
      .then((url) => { if (live) setSrc(url); })
      .catch(() => {});
    return () => { live = false; };
  }, [value, size]);
  if (!src) return null;
  return (
    <div className="qr-box">
      <img src={src} alt={label || 'QR code'} width={size} height={size} />
      {label && <p className="muted">{label}</p>}
    </div>
  );
}

function SettleRow({ payment, fromName, toName, toUpi, onUpiSave, onDone }) {
  const [upi, setUpi] = useState(toUpi);
  useEffect(() => { setUpi(toUpi); }, [toUpi]);
  const [partial, setPartial] = useState('');
  const [showQr, setShowQr] = useState(false);
  const payAmount = partial ? Math.min(toPaiseSafe(partial), payment.amountPaise) : payment.amountPaise;
  return (
    <div className="settle-row">
      <div className="row">
        <span><strong>{fromName}</strong> → <strong>{toName}</strong></span>
        <strong>{formatINR(payment.amountPaise)}</strong>
      </div>
      <div className="row">
        <input placeholder={`${toName} ki UPI ID`} value={upi}
          onChange={(e) => setUpi(e.target.value)} onBlur={() => onUpiSave(upi.trim())} />
        <input placeholder="Partial ₹ (optional)" inputMode="decimal" value={partial}
          onChange={(e) => setPartial(e.target.value.replace(/[^0-9.]/g, ''))} />
      </div>
      <div className="row">
        <a className={`primary button-link ${upi.trim() ? '' : 'disabled'}`}
          href={upi.trim() ? upiLink({ upiId: upi.trim(), name: toName, amountPaise: payAmount }) : undefined}>
          UPI se {formatINR(payAmount)} bhejo
        </a>
        <button className="ghost" disabled={payAmount <= 0} onClick={() => onDone(payAmount)}>Paid mark karo</button>
      </div>
      {upi.trim() && (
        <div className="row">
          <button className="ghost wide" onClick={() => setShowQr((v) => !v)}>
            {showQr ? 'QR chhupao' : '📷 QR dikhao — scan karke pay karo'}
          </button>
        </div>
      )}
      {showQr && upi.trim() && (
        <QrImage
          value={upiLink({ upiId: upi.trim(), name: toName, amountPaise: payAmount })}
          label={`${toName} ko ${formatINR(payAmount)} — kisi bhi UPI app se scan karo`}
        />
      )}
    </div>
  );
}
