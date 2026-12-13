import { useEffect, useMemo, useRef, useState } from 'react';
import {
  toPaise, formatINR, splitEqual, splitExact, splitPercent, splitItems,
  expensesToCsv, computeBalances, simplifyDebts,
  computeAwards, upiLink, inviteCode, toPaiseSafe, amountInWords, adjustExactShares,
} from './lib/money.js';
import {
  emptyHousehold, normalizeGroup, isValidPeriod, rentPending, rentStatus,
  rentSummary, applyRentPayment, foodSummary, pendingDues,
  whatsappReminderUrl, groupToExcelHtml, makeBackup, parseBackup,
  isGroupCreator, membersBlockingDelete, categoryLabel, memberName,
  applyRecurringToGroup, archiveFoodPeriod, memberRemovalBlockers,
  buildActivityEvents, groupToPdfHtml, isPersonalGroup, sharedGroupsOf,
  personalGroupOf, canAddMembers, monthSpentPaise, homeTotals,
} from './lib/household.js';
import { monthlyDashboard, shiftPeriod, periodOfDate, periodLabel } from './lib/dashboard.js';
import {
  budgetStatus, setMonthlyBudget, setCategoryBudget, rolloverBudget,
} from './lib/budget.js';
import {
  DEFAULT_REMINDER_SETTINGS, normalizeReminderSettings,
  settlementReminders, dismissReminders, nextReminderDate,
} from './lib/reminders.js';
import { makeT } from './lib/i18n.js';
import { TERMS_META, TERMS_SUMMARY, TERMS_SECTIONS } from './lib/terms.js';
import { APP_ICON } from './lib/icon.js';
import { authErrorMessage } from './lib/authMessages.js';
import { makeAccountBackup, mergeAccountBackup, isEmptyState } from './lib/backup.js';
import {
  newId, tombstoneRecord, restoreRecord, insertRecordOnce,
  findNearDuplicateExpense, findNearDuplicateSettlement, activeRecords,
} from './lib/merge.js';
import {
  storageStatus, makeArchiveBackup, verifyArchiveBackup, archivePeriod,
  restoreArchive, restoreFromArchiveBackup, rolloverGroup, archivedRecords,
  isRecordArchived, currentPeriod as storageCurrentPeriod,
} from './lib/storage.js';
const APP_VERSION = '1.9.0';
import QRCode from 'qrcode';
import {
  mergeReceiptsIntoGroup, pendingReceipts, dataUrlBytes, RECEIPT_TARGET_BYTES,
  removeReceiptFromExpense, applyDeletedReceiptQueue, orphanReceiptIds,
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
const writeDeletedReceipts = (q) => {
  try { localStorage.setItem(DELETED_RECEIPTS_KEY, JSON.stringify(q)); } catch { /* ignore */ }
};
// Queue a server receipt deletion BEFORE trying it, so it survives
// app close / offline / logged-out and is retried on sign-in or
// reconnect. The photo must leave the server, not just this phone,
// otherwise server storage keeps growing with deleted bills.
const queueDeletedReceipt = (groupId, expenseId) => {
  const q = readDeletedReceipts();
  if (!q.some((d) => d.groupId === groupId && d.expenseId === expenseId)) {
    q.push({ groupId, expenseId });
    writeDeletedReceipts(q);
  }
};
const unqueueDeletedReceipt = (groupId, expenseId) => {
  writeDeletedReceipts(readDeletedReceipts()
    .filter((d) => !(d.groupId === groupId && d.expenseId === expenseId)));
};
// Delete every queued receipt doc from the server; failures stay
// queued for the next sign-in / reconnect (never silently dropped).
async function processDeletedReceiptQueue(cloud) {
  const q = readDeletedReceipts();
  if (!q.length) return 0;
  const failed = [];
  for (const d of q) {
    try { await cloud.deleteReceipt(d.groupId, d.expenseId); }
    catch { failed.push(d); }
  }
  writeDeletedReceipts(failed);
  return failed.length;
}
// Category ids stay stable in saved data; labels are English only.
const CATEGORIES = [
  { id: 'Khana', label: 'Food' }, { id: 'Grocery', label: 'Grocery' },
  { id: 'Rent', label: 'Rent' }, { id: 'Bijli', label: 'Electricity' },
  { id: 'Travel', label: 'Travel' }, { id: 'Other', label: 'Other' },
];
const GROUP_TYPES = ['Flat / Roommates', 'Trip', 'Couple', 'Family', 'Office', 'Personal', 'Other'];

const uid = () => newId(); // crypto.randomUUID (Phase B ID hardening)
const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

function emptyGroup({ name, type, members, personal = false }) {
  return {
    id: uid(), name, type, personal, code: inviteCode(), members,
    adminId: members[0]?.id ?? null,
    creatorId: members[0]?.id ?? null,
    creatorUid: members[0]?.uid ?? null,
    expenses: [], settlements: [], chat: [], recurring: [],
    household: emptyHousehold(),
  };
}

// Migrate v0.2 state { me, group, members, expenses, settlements } to
// v1.0 { me, lang, groups: [...], activeGroupId } without losing data.
// English only: any saved lang value migrates to 'english'.
function migrate(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (Array.isArray(raw.groups)) {
    const groups = raw.groups.filter((g) => g && g.id && Array.isArray(g.members) && g.members.length)
      .map((g) => normalizeGroup(g, raw.me?.id));
    if (!raw.me?.id) return null;
    return { ...raw, lang: 'english', groups,
      activeGroupId: groups.some((g) => g.id === raw.activeGroupId)
        ? raw.activeGroupId : groups[0]?.id ?? null };
  }
  if (raw.me && raw.group) {
    const g = {
      ...raw.group, members: raw.members ?? [], expenses: raw.expenses ?? [],
      settlements: raw.settlements ?? [], chat: [], recurring: [],
    };
    const ng = normalizeGroup(g, raw.me.id);
    return { me: raw.me, lang: 'english', groups: [ng], activeGroupId: ng.id };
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

// Add due recurring expenses (monthly, with catch-up for missed
// months) — runs on load. Logic lives in lib/household.js (tested).
function applyRecurring(state) {
  // Recurring catch-up + personal budget month rollover (Phase E):
  // finished months snapshot into budget history on app open, limits
  // carry forward. Personal only; shared groups are untouched.
  const groups = state.groups.map((g) => rolloverBudget(applyRecurringToGroup(g)));
  return groups.some((g, i) => g !== state.groups[i]) ? { ...state, groups } : state;
}

const DEFAULT_SETTINGS = {
  appearance: 'dark', sound: false, email: '', notifDismissed: false,
  notif: { expenses: true, settlements: true, groups: true, reminders: true },
  // Smart Settlement Reminders (Phase D): in-app only, 1st of month.
  settlementReminders: { ...DEFAULT_REMINDER_SETTINGS },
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

// Monthly Financial Dashboard (Phase C) — read-only analytics for one
// group. Personal Expenses get their own separate dashboard; group
// money and personal money are never mixed (tested in dashboard.test.js).
function deltaText(cmp) {
  if (cmp.deltaPaise === 0) return 'Same as last month';
  const arrow = cmp.deltaPaise > 0 ? '▲' : '▼';
  const pct = cmp.percent === null ? 'new' : `${Math.abs(cmp.percent)}%`;
  return `${arrow} ${formatINR(Math.abs(cmp.deltaPaise))} (${pct}) vs last month`;
}

// Personal Expense Budget (Phase E) — optional monthly limits that
// live only inside Personal Expenses. Warnings are in-app only:
// amber at 75%, red at 100%+. No push, no background work.
function PersonalBudget({ group, period, onBudgetChange }) {
  const s = useMemo(() => budgetStatus(group, period), [group, period]);
  const isCurrent = period === s.currentPeriod;
  const [overallInput, setOverallInput] = useState('');
  const [catInputs, setCatInputs] = useState({});
  const [msg, setMsg] = useState('');
  const rupees = (paise) => (paise > 0 ? String(paise / 100) : '');
  const save = (raw, apply, label) => {
    const paise = toPaiseSafe(raw);
    if (paise <= 0) { setMsg(`Enter a valid ${label} amount in rupees.`); return; }
    setMsg('');
    onBudgetChange((g) => apply(g, paise));
  };
  const bar = (row) => (
    <div className="dash-bar-track">
      <div className={`dash-bar-fill budget-fill level-${row.level}`}
        style={{ width: `${row.percent === null ? 0 : Math.min(100, Math.max(2, row.percent))}%` }} />
    </div>
  );
  const levelChip = (row) => row.level === 'exceeded'
    ? <span className="budget-chip exceeded">Over budget</span>
    : row.level === 'warning'
      ? <span className="budget-chip warning">75%+ used</span> : null;
  return (
    <section className="card budget-card">
      <h3>🎯 Monthly Budget · {periodLabel(period)}</h3>
      <p className="muted small">
        Only for your Personal Expenses — never mixed with any group.
        {!isCurrent && ' This is a past month (read-only); budget editing applies to the current month.'}
      </p>

      {s.hasBudget ? (
        <>
          <div className="budget-summary">
            <div>
              <span className="dash-stat-label">Spent</span>
              <strong className="budget-big">{formatINR(s.spentPaise)}</strong>
            </div>
            <div>
              <span className="dash-stat-label">Budget</span>
              <strong className="budget-big">{formatINR(s.budgetPaise)}</strong>
            </div>
            <div>
              <span className="dash-stat-label">{s.remainingPaise >= 0 ? 'Remaining' : 'Over by'}</span>
              <strong className={`budget-big ${s.remainingPaise >= 0 ? 'pos' : 'neg'}`}>
                {formatINR(Math.abs(s.remainingPaise))}
              </strong>
            </div>
          </div>
          {bar(s)}
          <p className="muted small">{s.percent}% of monthly budget used {levelChip(s)}</p>
          {s.level === 'warning' && (
            <p className="budget-alert warning">
              ⚠️ You have used {s.percent}% of your monthly budget.
              {' '}{formatINR(s.remainingPaise)} remaining.
            </p>
          )}
          {s.level === 'exceeded' && (
            <p className="budget-alert exceeded">
              🔴 Monthly budget exceeded by {formatINR(-s.remainingPaise)}.
            </p>
          )}
        </>
      ) : (
        <p className="muted">
          No overall budget set for this month. Spent so far: {formatINR(s.spentPaise)}.
        </p>
      )}

      {isCurrent && (
        <div className="budget-edit-row">
          <input type="number" inputMode="decimal" min="0" aria-label="Monthly budget in rupees"
            placeholder="Monthly budget (₹)"
            key={`overall-${s.budgetPaise}`}
            defaultValue={rupees(s.budgetPaise)}
            onChange={(e) => setOverallInput(e.target.value)} />
          <button className="primary"
            onClick={() => save(overallInput || rupees(s.budgetPaise),
              (g, p) => setMonthlyBudget(g, p), 'monthly budget')}>
            {s.hasBudget ? 'Update' : 'Set budget'}
          </button>
          {s.hasBudget && (
            <button className="ghost"
              onClick={() => onBudgetChange((g) => setMonthlyBudget(g, 0))}>
              Remove
            </button>
          )}
        </div>
      )}
      {msg && <p className="neg small">{msg}</p>}

      <h4 className="budget-subhead">Category budgets</h4>
      {s.categories.map((c) => (
        <div className="dash-bar-row" key={c.id}>
          <div className="dash-bar-head">
            <span>{c.label} {levelChip(c)}</span>
            <strong>
              {formatINR(c.spentPaise)}
              {c.budgetPaise > 0 && (
                <span className="muted small"> / {formatINR(c.budgetPaise)} · {c.percent}%</span>
              )}
            </strong>
          </div>
          {c.budgetPaise > 0 && bar(c)}
          {c.budgetPaise > 0 && (
            <p className="muted small dash-member-sub">
              {c.remainingPaise >= 0
                ? `${formatINR(c.remainingPaise)} remaining`
                : `Over by ${formatINR(-c.remainingPaise)}`}
            </p>
          )}
          {isCurrent && (
            <div className="budget-edit-row small-row">
              <input type="number" inputMode="decimal" min="0"
                aria-label={`${c.label} budget in rupees`}
                placeholder={`${c.label} budget (₹)`}
                key={`${c.id}-${c.budgetPaise}`}
                defaultValue={rupees(c.budgetPaise)}
                onChange={(e) => setCatInputs((v) => ({ ...v, [c.id]: e.target.value }))} />
              <button className="ghost small"
                onClick={() => save(catInputs[c.id] ?? rupees(c.budgetPaise),
                  (g, p) => setCategoryBudget(g, c.id, p), `${c.label} budget`)}>
                {c.budgetPaise > 0 ? 'Update' : 'Set'}
              </button>
              {c.budgetPaise > 0 && (
                <button className="ghost small"
                  onClick={() => onBudgetChange((g) => setCategoryBudget(g, c.id, 0))}>
                  Remove
                </button>
              )}
            </div>
          )}
        </div>
      ))}

      {s.history.length > 0 && (
        <>
          <h4 className="budget-subhead">Budget history</h4>
          {s.history.map((h) => (
            <div className="row budget-history-row" key={h.period}>
              <span>
                {periodLabel(h.period)}
                <br />
                <span className="muted small">
                  {h.categories.filter((c) => c.budgetPaise > 0 || c.spentPaise > 0)
                    .map((c) => `${c.label} ${formatINR(c.spentPaise)}${c.budgetPaise > 0 ? `/${formatINR(c.budgetPaise)}` : ''}`)
                    .join(' · ') || 'No spending'}
                </span>
              </span>
              <span className="dash-compare">
                <strong>{formatINR(h.spentPaise)}{h.budgetPaise > 0 ? ` / ${formatINR(h.budgetPaise)}` : ''}</strong>
                <span className={`small ${h.level === 'exceeded' ? 'neg' : h.level === 'warning' ? 'budget-warn-text' : 'muted'}`}>
                  {h.percent === null ? 'No budget' : `${h.percent}% used`}
                </span>
              </span>
            </div>
          ))}
          <p className="muted small">
            Past months keep the budget that applied then — editing today
            never changes history. Your budget rolls over to each new month.
          </p>
        </>
      )}
    </section>
  );
}

// Storage Monitoring & Safe Archiving (Phase F). Shared groups only —
// Personal Expenses/Budgets are never archived here. Archiving never
// deletes records: after a verified backup download and explicit
// confirmation the period becomes read-only, fully accessible below,
// and Restore lifts the lock. Guided rollover freezes this group and
// starts a fresh one with the same members.
function StorageArchive({ group, meId, nameOf, onArchiveChange, onRollover, onDownload }) {
  const status = useMemo(() => storageStatus(group), [group]);
  const history = useMemo(() => archivedRecords(group), [group]);
  const [through, setThrough] = useState(() => shiftPeriod(periodOfDate(), -1));
  const [verified, setVerified] = useState(null); // { period, backup }
  const [msg, setMsg] = useState('');
  const levelChip = {
    ok: ['✅ Healthy', 'ok'], notice: ['🟡 Growing', 'notice'],
    warning: ['⚠️ Near limit', 'warning'], critical: ['🔴 At limit', 'critical'],
  }[status.level];
  const downloadBackup = (period) => {
    try {
      const backup = makeArchiveBackup(group, period);
      const check = verifyArchiveBackup(backup, group);
      if (!check.ok) { setMsg(`⚠️ Backup verification failed. ${check.errors.join(' ')}`); return null; }
      onDownload(JSON.stringify(backup, null, 2),
        `roommate-archive-${group.name.toLowerCase().replace(/\s+/g, '-')}-${period}.json`,
        'application/json');
      setVerified({ period, backup });
      setMsg(`✅ Archive backup up to ${periodLabel(period)} downloaded and verified `
        + `(${backup.counts.expenses} expenses, ${backup.counts.settlements} settlements, `
        + `${formatINR(backup.totalsPaise.expenses)} total). Keep this file safe, `
        + 'then archive below.');
      return backup;
    } catch (err) { setMsg(`⚠️ ${err.message}`); return null; }
  };
  const archiveNow = () => {
    if (!verified || verified.period !== through) {
      setMsg('⚠️ First download the verified archive backup for this month.');
      return;
    }
    if (!window.confirm(
      `Archive "${group.name}" up to ${periodLabel(through)}?\n\n`
      + 'Nothing will be deleted. Records up to this month become read-only '
      + 'history (still visible to all members), balances and totals do not '
      + 'change, and you can restore (unlock) anytime.')) return;
    try {
      onArchiveChange((g) => archivePeriod(g, {
        throughPeriod: through, backup: verified.backup, confirmed: true, byId: meId,
      }));
      setVerified(null);
      setMsg(`🗄️ Archived up to ${periodLabel(through)}. History below is read-only; `
        + 'nothing was deleted.');
    } catch (err) { setMsg(`⚠️ ${err.message}`); }
  };
  const rolloverNow = () => {
    const period = storageCurrentPeriod();
    const backup = downloadBackup(period);
    if (!backup) return;
    if (!window.confirm(
      `Start a fresh group for the new period?\n\n`
      + `"${group.name}" will be frozen read-only (all history stays accessible, `
      + 'nothing is deleted) and a new group with the same members will open. '
      + 'A verified archive backup was just downloaded.')) return;
    try { onRollover(backup); } catch (err) { setMsg(`⚠️ ${err.message}`); }
  };
  const restoreFromFile = async (file) => {
    if (!file) return;
    try {
      const backup = JSON.parse(await file.text());
      const preview = restoreFromArchiveBackup(group, backup);
      const addedTotal = Object.values(preview.added).reduce((s, n) => s + n, 0);
      onArchiveChange((g) => restoreFromArchiveBackup(g, backup).group);
      setMsg(addedTotal
        ? `♻️ Recovered ${addedTotal} record(s) from the archive backup. No duplicates created.`
        : '✅ Archive backup verified — every record is already present, nothing duplicated.');
    } catch (err) { setMsg(`⚠️ ${err.message}`); }
  };
  return (
    <section className="card storage-card">
      <h3>🗄️ Storage &amp; Archive</h3>
      <div className="row">
        <span>Estimated group size<br />
          <span className="muted small">Estimate from this phone — not the exact server size.
            Firestore allows 1 MiB per group document; RoomMate warns at ~950 KB.</span></span>
        <span className="storage-size">
          <strong>{status.sizeText}</strong>
          <span className={`storage-chip level-${levelChip[1]}`}>{levelChip[0]}</span>
        </span>
      </div>
      <div className="dash-bar-track" role="img"
        aria-label={`Storage ${status.percentOfLimit}% of the 1 MiB limit`}>
        <div className={`dash-bar-fill storage-fill level-${status.level}`}
          style={{ width: `${Math.min(100, Math.max(2, status.percentOfLimit))}%` }} />
      </div>
      <p className="muted small">{status.percentOfLimit}% of the 1 MiB limit ·{' '}
        {status.counts.expenses} expenses · {status.counts.settlements} settlements ·{' '}
        {status.counts.chat} chat messages · {status.counts.comments} comments</p>
      <p className={status.level === 'ok' ? 'muted' : 'storage-recommend'}>{status.recommendation}</p>
      {group.archivedAt
        ? <p className="storage-alert">🔒 This group was frozen by guided rollover and is
            read-only. All history remains accessible; restore an archive below to unlock.</p>
        : group.archivedThrough && (
          <p className="storage-alert">🗄️ Archived up to {periodLabel(group.archivedThrough)} —
            those records are read-only history. Nothing was deleted.</p>)}
      {msg && <p className="muted">{msg}</p>}

      <h4 className="budget-subhead">Archive old months</h4>
      <p className="muted small">Step 1: download the verified backup. Step 2: confirm
        archiving. If verification fails, archiving is cancelled automatically.
        Personal Expenses are never included.</p>
      <div className="budget-edit-row">
        <input type="month" value={through} max={shiftPeriod(periodOfDate(), -1)}
          aria-label="Archive up to month"
          onChange={(e) => { setThrough(e.target.value); setVerified(null); }} />
        <button className="ghost" onClick={() => downloadBackup(through)}>
          💾 Verified backup
        </button>
      </div>
      <button className="primary wide" disabled={!verified || verified.period !== through}
        onClick={archiveNow}>
        🗄️ Archive up to {through ? periodLabel(through) : '…'}
      </button>
      <button className="ghost wide" onClick={rolloverNow}>
        🔄 Guided rollover — fresh group, same members
      </button>
      <label className="settings-row file-row">
        <span>♻️ Restore records from archive backup<br />
          <span className="muted small">Merges missing records back by ID — never duplicates</span></span>
        <span>›</span>
        <input type="file" accept=".json,application/json" hidden
          onChange={(e) => { restoreFromFile(e.target.files?.[0]); e.target.value = ''; }} />
      </label>

      {(group.archives ?? []).length > 0 && (
        <>
          <h4 className="budget-subhead">Archive history</h4>
          {[...group.archives].reverse().map((a) => (
            <div className="row" key={a.id}>
              <span>
                {a.rollover ? '🔄 Rollover archive' : '🗄️ Archive'} up to {periodLabel(a.throughPeriod)}
                <br /><span className="muted small">
                  {a.counts?.expenses ?? 0} expenses · {formatINR(a.totalsPaise?.expenses ?? 0)} ·{' '}
                  {a.backupVerified ? 'backup verified ✅' : 'backup not verified'} ·{' '}
                  {new Date(a.archivedAt).toLocaleDateString('en-IN')}
                  {a.restoredAt ? ' · restored' : ''}
                </span>
              </span>
              {!a.restoredAt && (
                <button className="ghost small" onClick={() => {
                  if (window.confirm(`Restore (unlock) the archive up to ${periodLabel(a.throughPeriod)}? Records stay exactly as they are.`)) {
                    onArchiveChange((g) => restoreArchive(g, a.id));
                    setMsg('♻️ Archive restored — the period is editable again.');
                  }
                }}>Restore</button>
              )}
            </div>
          ))}
        </>
      )}

      {(history.counts.expenses > 0 || history.counts.settlements > 0) && (
        <>
          <h4 className="budget-subhead">🔒 Read-only archived history</h4>
          {history.expenses.map((e) => (
            <div className="row" key={e.id}>
              <span>🧾 {e.desc}{e.deletedAt ? ' (deleted)' : ''}<br />
                <span className="muted small">{nameOf(e.payerId)} ·{' '}
                  {new Date(e.createdAt).toLocaleDateString('en-IN')}</span></span>
              <strong>{formatINR(e.amountPaise)}</strong>
            </div>
          ))}
          {history.settlements.map((s) => (
            <div className="row" key={s.id}>
              <span>✅ {nameOf(s.fromId)} → {nameOf(s.toId)}<br />
                <span className="muted small">{new Date(s.createdAt).toLocaleDateString('en-IN')}</span></span>
              <strong>{formatINR(s.amountPaise)}</strong>
            </div>
          ))}
          {(history.counts.expenses > history.expenses.length
            || history.counts.settlements > history.settlements.length) && (
            <p className="muted small">Showing the latest {history.expenses.length} of{' '}
              {history.counts.expenses} archived expenses and {history.settlements.length} of{' '}
              {history.counts.settlements} settlements. Full history stays in the group,
              exports and your archive backup.</p>
          )}
        </>
      )}
    </section>
  );
}

function AnalyticsDashboard({ group, isPersonal, isSolo, t, meId, nameOf, onExportCsv, onExportExcel, onExportPdf, onBudgetChange, onArchiveChange, onRollover, onDownload }) {
  const currentPeriod = periodOfDate();
  const [period, setPeriod] = useState(currentPeriod);
  const d = useMemo(() => monthlyDashboard(group, period), [group, period]);
  const maxCategory = Math.max(1, ...d.categories.map((c) => c.totalPaise));
  const maxShare = Math.max(1, ...d.members.map((m) => m.sharePaise));
  const stat = (label, value, sub) => (
    <div className="dash-stat">
      <span className="dash-stat-label">{label}</span>
      <strong className="dash-stat-value">{value}</strong>
      {sub && <span className="dash-stat-sub">{sub}</span>}
    </div>
  );
  const compareRow = (label, cmp) => (
    <div className="row" key={label}>
      <span>{label}<br /><span className="muted small">Last month {formatINR(cmp.previousPaise)}</span></span>
      <span className="dash-compare">
        <strong>{formatINR(cmp.currentPaise)}</strong>
        <span className={`small ${cmp.deltaPaise > 0 ? 'neg' : cmp.deltaPaise < 0 ? 'pos' : 'muted'}`}>
          {deltaText(cmp)}
        </span>
      </span>
    </div>
  );
  return (
    <>
      <section className="card dash-hero">
        <div className="dash-head">
          <h3>{isPersonal ? 'Personal Dashboard' : 'Monthly Dashboard'}</h3>
          <div className="dash-month-picker">
            <button className="icon-btn" aria-label="Previous month"
              onClick={() => setPeriod((p) => shiftPeriod(p, -1))}>‹</button>
            <input type="month" value={period} max={currentPeriod} aria-label="Select month"
              onChange={(e) => e.target.value && setPeriod(e.target.value)} />
            <button className="icon-btn" aria-label="Next month" disabled={period >= currentPeriod}
              onClick={() => setPeriod((p) => shiftPeriod(p, 1))}>›</button>
          </div>
        </div>
        <p className="hero-label">TOTAL EXPENSES · {d.periodLabel.toUpperCase()}</p>
        <h2 className="dash-total">{formatINR(d.totalExpensesPaise)}</h2>
        <p className="dash-hero-sub">
          {d.expenseCount} expense{d.expenseCount === 1 ? '' : 's'} · {deltaText(d.comparison.expenses)}
        </p>
        <div className="dash-stats">
          {!isPersonal && stat('Total Rent (ledger)', formatINR(d.rent.assignedPaise),
            `Paid ${formatINR(d.rent.paidPaise)} · Pending ${formatINR(d.rent.pendingPaise)}`)}
          {!isPersonal && stat('Total Food Contributions (ledger)', formatINR(d.food.contributionsPaise),
            d.food.expectedPaise > 0
              ? `Expected ${formatINR(d.food.expectedPaise)}${d.food.deficitPaise > 0 ? ` · Short ${formatINR(d.food.deficitPaise)}` : ' · Fully covered'}`
              : 'No fixed food target')}
          {stat('Total Grocery', formatINR(d.groceryPaise), deltaText(d.comparison.grocery))}
          {!isPersonal && stat('Pending Dues',
            formatINR(d.pending.duesPaise + d.pending.settlementPaise),
            `Rent/food ${formatINR(d.pending.duesPaise)} · Settlement ${formatINR(d.pending.settlementPaise)}`)}
        </div>
        {!isPersonal && (
          <p className="dash-note">
            Total Expenses counts shared expenses only (Grocery is part of it).
            Rent and Food cards are household-ledger totals shown separately —
            they are never added into Total Expenses, so nothing is double-counted.
          </p>
        )}
      </section>

      {isPersonal && (
        <PersonalBudget group={group} period={period} onBudgetChange={onBudgetChange} />
      )}

      <section className="card">
        <h3>Compared with {d.previousPeriodLabel}</h3>
        {compareRow('Total expenses', d.comparison.expenses)}
        {!isPersonal && compareRow('Rent', d.comparison.rent)}
        {!isPersonal && compareRow('Food contributions', d.comparison.food)}
        {compareRow('Grocery', d.comparison.grocery)}
      </section>

      <section className="card">
        <h3>{t('categoryWise')}</h3>
        {d.categories.length === 0
          ? <p className="muted">No expenses in {d.periodLabel} yet.</p>
          : d.categories.map((c, i) => (
            <div className="dash-bar-row" key={c.category}>
              <div className="dash-bar-head">
                <span>{c.label}</span>
                <strong>{formatINR(c.totalPaise)} <span className="muted small">· {c.percent}%</span></strong>
              </div>
              <div className="dash-bar-track">
                <div className={`dash-bar-fill tone-${i % 4}`}
                  style={{ width: `${Math.max(2, (c.totalPaise / maxCategory) * 100)}%` }} />
              </div>
            </div>
          ))}
      </section>

      {!isSolo && (
        <section className="card">
          <h3>Member-wise spending</h3>
          {d.members.map((m, i) => (
            <div className="dash-bar-row" key={m.memberId}>
              <div className="dash-bar-head">
                <span className="slider-person"><Avatar name={m.name} size={28} /> {m.name}</span>
                <strong>{formatINR(m.sharePaise)} <span className="muted small">share</span></strong>
              </div>
              <div className="dash-bar-track">
                <div className={`dash-bar-fill tone-${i % 4}`}
                  style={{ width: `${Math.max(2, (m.sharePaise / maxShare) * 100)}%` }} />
              </div>
              <p className="muted small dash-member-sub">
                Paid {formatINR(m.paidPaise)} · Balance{' '}
                <span className={m.balancePaise >= 0 ? 'pos' : 'neg'}>{formatINR(m.balancePaise)}</span>
                {' '}· Outstanding {formatINR(m.outstandingPaise)}
              </p>
            </div>
          ))}
        </section>
      )}

      {!isPersonal && (
        <section className="card">
          <h3>Pending dues</h3>
          {d.pending.dues.length === 0 && d.pending.payments.length === 0
            ? <p className="muted">All settled — nothing pending 🎉</p>
            : (
              <>
                {d.pending.dues.map((due) => (
                  <div className="row" key={due.id}>
                    <span>{due.memberName} · {due.kind === 'rent' ? 'Rent' : 'Food'} {due.period}</span>
                    <strong className="neg">{formatINR(due.amountPaise)}</strong>
                  </div>
                ))}
                {d.pending.payments.map((p, i) => (
                  <div className="row" key={i}>
                    <span>{p.fromName} → {p.toName}</span>
                    <strong>{formatINR(p.amountPaise)}</strong>
                  </div>
                ))}
              </>
            )}
        </section>
      )}

      {!isPersonal && (
        <StorageArchive group={group} meId={meId} nameOf={nameOf}
          onArchiveChange={onArchiveChange} onRollover={onRollover}
          onDownload={onDownload} />
      )}

      <section className="card">
        <h3>Reports</h3>
        <button className="ghost wide" onClick={onExportCsv}>{t('csvExport')}</button>
        <button className="ghost wide" onClick={onExportExcel}>📗 Excel Export (.xls)</button>
        <button className="ghost wide" onClick={onExportPdf}>{t('pdfExport')}</button>
      </section>
    </>
  );
}

export default function App() {
  const [state, setState] = useState(() => {
    const loaded = loadState();
    const base = loaded ? applyRecurring(loaded)
      : { me: null, lang: 'english', groups: [], activeGroupId: null };
    return { ...base, settings: { ...DEFAULT_SETTINGS, ...(base.settings ?? {}),
      notif: { ...DEFAULT_SETTINGS.notif, ...(base.settings?.notif ?? {}) },
      settlementReminders: normalizeReminderSettings(base.settings?.settlementReminders) } };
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
  const [deletingGroup, setDeletingGroup] = useState(false);
  const [notifPerm, setNotifPerm] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');
  const t = makeT(); // English only
  const settings = state.settings;
  const [cloudUser, setCloudUser] = useState(null);
  // First launch (no profile yet) opens on the welcome/login screen.
  // Existing users skip it; sign-out brings it back.
  const [showWelcome, setShowWelcome] = useState(() => !state.me);
  const [storageError, setStorageError] = useState('');
  const [syncMsg, setSyncMsg] = useState('');
  const [undoInfo, setUndoInfo] = useState(null); // {groupId,kind,id,label}
  const stateRef = useRef(state);
  stateRef.current = state;
  const [backupInfo, setBackupInfo] = useState({ lastAt: 0, busy: false, error: '' });
  // Battery: nothing runs in the background. Listeners/network pause
  // when the app is hidden; backup flushes instantly before that.
  const [appVisible, setAppVisible] = useState(
    typeof document === 'undefined' || document.visibilityState !== 'hidden');
  // Reminder check date: refreshed on app open/resume only (Phase D,
  // no polling) so a new month's settlement reminders appear then.
  const [today, setToday] = useState(() => new Date());
  const [backupReadyUid, setBackupReadyUid] = useState(null);
  const restoredRef = useRef(false);
  const flushBackupRef = useRef(null);
  const syncedRef = useRef(new Map()); // groupId -> JSON last synced
  const backupHashRef = useRef(''); // snapshot JSON last backed up
  const backupReadyRef = useRef(null); // uid whose restore check finished
  const receiptSyncedRef = useRef(new Map()); // groupId/expenseId -> dataUrl uploaded
  const orphanCleanupRef = useRef(new Set()); // receipt docs already cleanup-attempted
  const storageCacheRef = useRef({ groups: null, rows: [] }); // Phase F size estimates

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

  const ensureCloudAuth = async () => {
    const cloud = await loadCloud();
    cloudRef.current = cloud;
    localStorage.setItem('roommate-cloud', '1');
    cloud.onAuth(setCloudUser);
    return cloud;
  };
  const handleSignIn = async () => {
    try {
      const cloud = await ensureCloudAuth();
      await cloud.signInGoogle();
      return null;
    } catch (err) {
      const msg = authErrorMessage(err);
      setSyncMsg(`⚠️ ${msg}`);
      return msg;
    }
  };
  const handleEmailAuth = async (mode, email, password, name) => {
    try {
      const cloud = await ensureCloudAuth();
      if (mode === 'create') await cloud.createAccountEmail(email, password, name);
      else await cloud.signInEmail(email, password);
      return null;
    } catch (err) { return authErrorMessage(err); }
  };
  const handleResetPassword = async (email) => {
    try {
      const cloud = await ensureCloudAuth();
      await cloud.resetPasswordEmail(email);
      return null;
    } catch (err) { return authErrorMessage(err); }
  };
  const handleSignOut = async () => {
    try { await cloudRef.current?.signOutCloud(); } catch { /* ignore */ }
    localStorage.removeItem('roommate-cloud');
    setCloudUser(null); setSyncMsg('');
    backupReadyRef.current = null; backupHashRef.current = ''; setBackupReadyUid(null);
    setBackupInfo({ lastAt: 0, busy: false, error: '' });
    setView(null); setTab('home'); setShowWelcome(true);
  };

  // On sign-in: restore the account backup first (new phone = full
  // restore; both phones have data = per-group newer-wins merge),
  // then upload and live-watch. Personal Expenses restore too, always
  // separate from groups.
  useEffect(() => {
    if (!cloudUser) return undefined;
    setShowWelcome(false);
    let cancelled = false;
    (async () => {
      try {
        setSyncMsg('☁️ Syncing…');
        let cur = stateRef.current;
        // First launch + sign-in: profile comes from the account, then
        // straight to Home (Create/Join live there — no group form).
        if (!cur.me) {
          const name = cloudUser.name
            || cloudUser.email.split('@')[0] || 'RoomMate user';
          cur = { ...cur,
            me: { id: cloudUser.uid, name, upiId: '', uid: cloudUser.uid },
            settings: { ...cur.settings, email: cloudUser.email || cur.settings.email } };
        }
        if (cur.me.uid !== cloudUser.uid) {
          cur = { ...cur,
            me: { ...cur.me, uid: cloudUser.uid },
            groups: cur.groups.map((g) => {
              const ng = normalizeGroup(g, cur.me.id);
              return { ...ng,
                // If I am the creator, my Firebase uid becomes creatorUid,
                // so only I can delete the group from any phone.
                creatorUid: ng.creatorId === cur.me.id ? cloudUser.uid : ng.creatorUid,
                members: ng.members.map((m) => (m.id === cur.me.id ? { ...m, uid: cloudUser.uid } : m)) };
            }) };
        }
        const cloud = cloudRef.current ?? await loadCloud();
        cloudRef.current = cloud;
        let restored = false;
        try {
          const backup = await cloud.fetchAccountBackup(cloudUser.uid);
          if (backup) {
            const wasEmpty = isEmptyState(cur);
            cur = mergeAccountBackup(cur, backup, { uid: cloudUser.uid });
            restored = wasEmpty && cur.groups.length > 0;
            setBackupInfo((b) => ({ ...b, lastAt: backup.updatedAt ?? b.lastAt }));
          }
        } catch { /* backup rules may not be published yet; group sync still works */ }
        // Photos deleted while logged out/offline: strip them locally
        // first so uploadAll below can never re-upload them.
        cur = { ...cur, groups: applyDeletedReceiptQueue(cur.groups, readDeletedReceipts()) };
        cur = applyRecurring(cur);
        if (cancelled) return;
        stateRef.current = cur;
        setState(cur);
        const { groups: uploaded, receiptErrors } =
          await cloud.uploadAll(cur.groups, cloudUser.uid);
        uploaded.forEach((g) => syncedRef.current.set(g.id, JSON.stringify(g)));
        const failed = new Set(receiptErrors.map((r) => `${r.groupId}/${r.expenseId}`));
        for (const g of cur.groups) {
          for (const e of g.expenses ?? []) {
            if (e.receipt && !failed.has(`${g.id}/${e.id}`)) {
              receiptSyncedRef.current.set(`${g.id}/${e.id}`, e.receipt);
            }
          }
        }
        if (receiptErrors.length) {
          setSyncMsg('⚠️ Some receipt photos could not be uploaded — the photo may be too large, or the rules may not be published yet.');
        }
        const receiptDeleteFailures = await processDeletedReceiptQueue(cloud);
        if (receiptDeleteFailures) {
          setSyncMsg('⚠️ Some deleted receipt photos could not be removed from the server yet — they will be retried automatically.');
        }
        // Initial account backup of the merged state; from here the
        // auto-backup effect keeps it current on every change.
        backupReadyRef.current = cloudUser.uid; setBackupReadyUid(cloudUser.uid);
        restoredRef.current = restored;
        try {
          const saved = await cloud.uploadAccountBackup(cur, cloudUser, APP_VERSION);
          backupHashRef.current = JSON.stringify(
            makeAccountBackup(cur, { uid: cloudUser.uid, now: 0 }).state);
          setBackupInfo({ lastAt: saved.updatedAt, busy: false, error: '' });
        } catch (err) {
          setBackupInfo((b) => ({ ...b, busy: false,
            error: err?.message?.includes('too large')
              ? err.message
              : 'Automatic backup could not save yet — please check your internet or the Firestore rules.' }));
        }
      } catch {
        if (!cancelled) setSyncMsg('⚠️ Sync failed — please check your internet or the Firestore rules.');
      }
    })();
    return () => { cancelled = true; };
  }, [cloudUser]);


  // Live group listener — ONLY while the app is open/visible (battery).
  // Hidden/closed app = unsubscribed; reopening resubscribes and the
  // first snapshot brings everything up to date.
  useEffect(() => {
    if (!cloudUser || !appVisible || backupReadyUid !== cloudUser.uid) return undefined;
    let unwatch = null; let dead = false;
    loadCloud().then((cloud) => {
      if (dead) return;
      cloudRef.current = cloud;
      cloud.setCloudNetwork(true);
      unwatch = cloud.watchGroups(cloudUser.uid, (remote) => {
        remote.forEach((g) => syncedRef.current.set(g.id, JSON.stringify(g)));
        setState((st) => {
          const deleted = new Set(st.deletedGroupIds ?? []);
          const groups = cloud.mergeGroups(st.groups, remote.filter((g) => !deleted.has(g.id)));
          const activeGroupId = groups.some((g) => g.id === st.activeGroupId)
            ? st.activeGroupId : groups[0]?.id ?? st.activeGroupId;
          let me = st.me;
          if (me && !groups.some((g) => g.members.some((m) => m.id === me.id))) {
            const mine = groups.flatMap((g) => g.members)
              .find((m) => m.uid === cloudUser.uid);
            if (mine) me = { ...me, id: mine.id, name: mine.name || me.name, upiId: mine.upiId ?? me.upiId };
          }
          return { ...st, me, groups, activeGroupId };
        });
        setSyncMsg(restoredRef.current
          ? '☁️ Welcome back — your backup was restored to this phone, and live sync is on.'
          : '☁️ Live sync is on — everyone sees the same accounts on their phone.');
      }, () => setSyncMsg('⚠️ Sync stopped — please check whether the Firestore rules are published.'));
    }).catch(() => {});
    return () => { dead = true; unwatch?.(); };
  }, [cloudUser, appVisible, backupReadyUid]);

  // App open/close handling: on hide/pause, instantly flush the backup
  // (last change saved before closing), then switch Firestore network
  // off so nothing drains battery in the background. On show/resume,
  // network back on + flush any pending backup once.
  useEffect(() => {
    const onVis = () => {
      const visible = document.visibilityState !== 'hidden';
      setAppVisible(visible);
      if (!visible) {
        // Save the last change first, then switch network off.
        Promise.race([flushBackupRef.current?.() ?? Promise.resolve(),
          new Promise((r) => setTimeout(r, 3000))])
          .finally(() => cloudRef.current?.setCloudNetwork(false));
      } else {
        setToday(new Date()); // settlement reminder check on resume
        cloudRef.current?.setCloudNetwork(true);
        flushBackupRef.current?.();
      }
    };
    const onHide = () => { flushBackupRef.current?.(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onHide);
    let capHandles = [];
    try {
      const CapApp = window.Capacitor?.Plugins?.App;
      if (CapApp?.addListener) {
        capHandles = [
          CapApp.addListener('pause', () => { setAppVisible(false); Promise.race([flushBackupRef.current?.() ?? Promise.resolve(), new Promise((r) => setTimeout(r, 3000))]).finally(() => cloudRef.current?.setCloudNetwork(false)); }),
          CapApp.addListener('resume', () => { setAppVisible(true); setToday(new Date()); cloudRef.current?.setCloudNetwork(true); flushBackupRef.current?.(); }),
        ];
      }
    } catch { /* web build: visibility events are enough */ }
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onHide);
      capHandles.forEach((h) => { try { h?.remove?.(); } catch { /* ignore */ } });
    };
  }, []);

  // Automatic account backup: every change while signed in is saved
  // to users/{uid}/backup/main (debounced). Same account on another
  // phone restores groups + Personal Expenses + settings/profile.
  useEffect(() => {
    if (!cloudUser || !appVisible || backupReadyRef.current !== cloudUser.uid) return undefined;
    const hash = JSON.stringify(
      makeAccountBackup(state, { uid: cloudUser.uid, now: 0 }).state);
    if (hash === backupHashRef.current) return undefined;
    // Instant backup while using the app: 1.2s only batches fast typing.
    setBackupInfo((b) => ({ ...b, busy: true }));
    const timer = setTimeout(async () => {
      try {
        const cloud = cloudRef.current ?? await loadCloud();
        cloudRef.current = cloud;
        const cur = stateRef.current;
        const saved = await cloud.uploadAccountBackup(cur, cloudUser, APP_VERSION);
        backupHashRef.current = JSON.stringify(
          makeAccountBackup(cur, { uid: cloudUser.uid, now: 0 }).state);
        setBackupInfo({ lastAt: saved.updatedAt, busy: false, error: '' });
      } catch (err) {
        setBackupInfo((b) => ({ ...b, busy: false,
          error: err?.message?.includes('too large')
            ? err.message
            : 'Automatic backup could not save yet — it will retry on the next change.' }));
      }
    }, 1200);
    return () => clearTimeout(timer);
  }, [state, cloudUser, appVisible]);

  // Flush a pending backup right now (app closing/hiding, or reopening).
  flushBackupRef.current = () => {
    if (!cloudUser || backupReadyRef.current !== cloudUser.uid) return Promise.resolve();
    const hash = JSON.stringify(
      makeAccountBackup(stateRef.current, { uid: cloudUser.uid, now: 0 }).state);
    if (hash === backupHashRef.current) return Promise.resolve();
    setBackupInfo((b) => ({ ...b, busy: true }));
    return loadCloud().then(async (cloud) => {
      cloudRef.current = cloud;
      const cur = stateRef.current;
      const saved = await cloud.uploadAccountBackup(cur, cloudUser, APP_VERSION);
      backupHashRef.current = JSON.stringify(
        makeAccountBackup(cur, { uid: cloudUser.uid, now: 0 }).state);
      setBackupInfo({ lastAt: saved.updatedAt, busy: false, error: '' });
    }).catch(() => {
      setBackupInfo((b) => ({ ...b, busy: false,
        error: 'Automatic backup could not save yet — it will retry when you open the app.' }));
    });
  };

  const backupNow = async () => {
    if (!cloudUser) return;
    setBackupInfo((b) => ({ ...b, busy: true, error: '' }));
    try {
      const cloud = cloudRef.current ?? await loadCloud();
      cloudRef.current = cloud;
      const saved = await cloud.uploadAccountBackup(stateRef.current, cloudUser, APP_VERSION);
      backupHashRef.current = JSON.stringify(
        makeAccountBackup(stateRef.current, { uid: cloudUser.uid, now: 0 }).state);
      backupReadyRef.current = cloudUser.uid; setBackupReadyUid(cloudUser.uid);
      setBackupInfo({ lastAt: saved.updatedAt, busy: false, error: '' });
    } catch (err) {
      setBackupInfo((b) => ({ ...b, busy: false,
        error: err?.message?.includes('too large') ? err.message
          : 'Backup failed — please check your internet or the Firestore rules.' }));
    }
  };
  const restoreNow = async () => {
    if (!cloudUser) return;
    setBackupInfo((b) => ({ ...b, busy: true, error: '' }));
    try {
      const cloud = cloudRef.current ?? await loadCloud();
      cloudRef.current = cloud;
      const backup = await cloud.fetchAccountBackup(cloudUser.uid);
      if (!backup) {
        setBackupInfo((b) => ({ ...b, busy: false,
          error: 'No backup found for this account yet. Tap "Back up now" first.' }));
        return;
      }
      const when = backup.updatedAt
        ? new Date(backup.updatedAt).toLocaleString() : 'unknown time';
      if (!window.confirm(`Restore the backup from ${when}? Newer data on this phone is kept — groups merge by last change, nothing newer is lost.`)) {
        setBackupInfo((b) => ({ ...b, busy: false }));
        return;
      }
      const merged = applyRecurring(
        mergeAccountBackup(stateRef.current, backup, { uid: cloudUser.uid }));
      stateRef.current = merged;
      setState(merged);
      await cloud.uploadAll(merged.groups, cloudUser.uid);
      const saved = await cloud.uploadAccountBackup(merged, cloudUser, APP_VERSION);
      backupHashRef.current = JSON.stringify(
        makeAccountBackup(merged, { uid: cloudUser.uid, now: 0 }).state);
      backupReadyRef.current = cloudUser.uid; setBackupReadyUid(cloudUser.uid);
      setBackupInfo({ lastAt: saved.updatedAt, busy: false, error: '' });
      setSyncMsg('☁️ Backup restored — groups, Personal Expenses and settings are back.');
    } catch {
      setBackupInfo((b) => ({ ...b, busy: false,
        error: 'Restore failed — please check your internet or the Firestore rules.' }));
    }
  };

  // Debounced write-through: local group changes go to Firestore.
  useEffect(() => {
    if (!cloudUser || !appVisible) return undefined;
    const timer = setTimeout(() => {
      for (const g of state.groups) {
        const json = JSON.stringify(g);
        if (syncedRef.current.get(g.id) === json) continue;
        (cloudRef.current?.uploadGroup(g, cloudUser.uid) ?? Promise.reject())
          .then(() => syncedRef.current.set(g.id, json))
          .catch((err) => setSyncMsg(err?.message?.includes('too large to sync')
            ? `⚠️ ${err.message}`
            : '⚠️ One change did not sync — it will retry automatically.'));
      }
    }, 800);
    return () => clearTimeout(timer);
  }, [state.groups, cloudUser, appVisible]);

  // Shared receipts: upload any local receipt not yet in the cloud
  // (new expense, or pending from logged-out time). Group doc goes first
  // so Firestore rules can see our membership.
  useEffect(() => {
    if (!cloudUser || !appVisible) return undefined;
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
            setSyncMsg(err?.message?.includes('too large')
              ? `⚠️ ${err.message}`
              : '⚠️ The receipt photo could not be shared with everyone — check your internet or the Firestore rules; it will retry.');
          }
        }
      }
    })();
    return () => { dead = true; };
  }, [state.groups, cloudUser, appVisible]);

  // Reconnect/resume: retry queued server receipt deletions so a
  // photo deleted offline still leaves the server (storage cleanup).
  useEffect(() => {
    if (!cloudUser || !appVisible || backupReadyUid !== cloudUser.uid) return undefined;
    if (!readDeletedReceipts().length) return undefined;
    let dead = false;
    const run = () => {
      loadCloud().then(async (cloud) => {
        cloudRef.current = cloud;
        const failures = await processDeletedReceiptQueue(cloud);
        if (!dead && failures) {
          setSyncMsg('⚠️ Some deleted receipt photos could not be removed from the server yet — they will be retried automatically.');
        }
      }).catch(() => {});
    };
    run();
    window.addEventListener('online', run);
    return () => { dead = true; window.removeEventListener('online', run); };
  }, [cloudUser, appVisible, backupReadyUid]);

  useEffect(() => {
    // Signed in: receipt photos live in the cloud and are re-fetched
    // when the group opens, so do not cache a year of photos in
    // localStorage (that would blow the ~5MB phone quota). Logged
    // out, photos must persist locally, with a slim fallback.
    const slimState = () => ({ ...state, groups: state.groups.map((g) => ({
      ...g, expenses: g.expenses.map(({ receipt, ...e }) =>
        ({ ...e, hasReceipt: Boolean(receipt || e.hasReceipt) })),
    })) });
    try {
      localStorage.setItem(STORAGE_KEY,
        JSON.stringify(cloudUser ? slimState() : state));
      if (storageError) setStorageError('');
    } catch {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(slimState()));
        setStorageError('⚠️ Phone storage is full — receipt photos could not be saved, but the rest of your data is saved.');
      } catch {
        setStorageError('⚠️ Data could not be saved — phone storage is full. Take a JSON backup from Settings and delete some data.');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, cloudUser]);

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
    setState((s) => ({ ...s, settingsUpdatedAt: Date.now(),
      settings: { ...s.settings, ...patch } }));
  const playSound = () => { if (settings.sound) beep(); };

  // Shared receipts: listen to the open group's receipts subcollection and
  // merge photos into local expenses (cached in localStorage via state).
  const activeGroupId = group?.id;
  useEffect(() => {
    if (!cloudUser || !activeGroupId || !appVisible) return undefined;
    let unwatch = null; let dead = false;
    loadCloud().then((cloud) => {
      if (dead) return;
      cloudRef.current = cloud;
      unwatch = cloud.watchReceipts(activeGroupId, (byExpense, metaByExpense = {}) => {
        // A receipt doc we knew about is gone from the server: some
        // member deleted the photo. Remove it here too and never
        // re-upload it.
        const serverDeleted = [...receiptSyncedRef.current.keys()]
          .filter((key) => key.startsWith(`${activeGroupId}/`)
            && !(key.slice(activeGroupId.length + 1) in byExpense))
          .map((key) => key.slice(activeGroupId.length + 1));
        for (const expenseId of serverDeleted) {
          receiptSyncedRef.current.delete(`${activeGroupId}/${expenseId}`);
        }
        // Mark as synced so the upload effect does not echo them back.
        for (const [expenseId, dataUrl] of Object.entries(byExpense)) {
          receiptSyncedRef.current.set(`${activeGroupId}/${expenseId}`, dataUrl);
        }
        // Storage cleanup: old receipt docs whose expense is gone
        // (orphans) are deleted from the server. Recent docs are
        // never touched — their expense may still be syncing.
        const openGroup = stateRef.current.groups.find((g) => g.id === activeGroupId);
        if (openGroup) {
          for (const expenseId of orphanReceiptIds(openGroup, metaByExpense)) {
            const key = `${activeGroupId}/${expenseId}`;
            if (orphanCleanupRef.current.has(key)) continue;
            orphanCleanupRef.current.add(key);
            cloud.deleteReceipt(activeGroupId, expenseId).catch(() => {
              orphanCleanupRef.current.delete(key); // retry next open
            });
          }
        }
        setState((st) => {
          let changed = false;
          const groups = st.groups.map((g) => {
            if (g.id !== activeGroupId) return g;
            let merged = mergeReceiptsIntoGroup(g, byExpense, metaByExpense);
            if (serverDeleted.length
              && merged.expenses.some((e) => serverDeleted.includes(e.id) && (e.receipt || e.hasReceipt))) {
              merged = { ...merged, updatedAt: Date.now(),
                expenses: merged.expenses.map((e) => (serverDeleted.includes(e.id)
                  ? removeReceiptFromExpense(e, e.receiptDeletedAt ?? Date.now())
                  : e)) };
            }
            if (merged !== g) changed = true;
            return merged;
          });
          return changed ? { ...st, groups } : st;
        });
      }, () => setSyncMsg('⚠️ Receipt photos could not be loaded — please check whether the Firestore rules are published.'));
    }).catch(() => {});
    return () => { dead = true; unwatch?.(); };
  }, [cloudUser, activeGroupId, appVisible]);

  const balances = useMemo(() => (group ? groupBalances(group) : {}), [group]);
  const payments = useMemo(() => simplifyDebts(balances), [balances]);

  if (showWelcome || !state.me) {
    return (
      <>
        <Welcome
          existingName={state.me?.name ?? ''}
          onGoogle={handleSignIn}
          onEmail={handleEmailAuth}
          onReset={handleResetPassword}
          onGuest={(name) => {
            setState((s) => (s.me
              ? { ...s, me: { ...s.me, name } }
              : { ...s, lang: 'english',
                  me: { id: uid(), name, upiId: '' } }));
            setShowWelcome(false); setTab('home'); setView(null);
          }}
          onHelp={setHelpModal}
        />
        {helpModal && (
          <HelpModal kind={helpModal} onClose={() => setHelpModal(null)} />
        )}
      </>
    );
  }

  const nameOf = (id) => memberName(group, id);
  const upiOf = (id) => group?.members.find((m) => m.id === id)?.upiId ?? '';
  const myBalance = balances[state.me.id] ?? 0;
  const isSolo = (group?.members.length ?? 0) <= 1;
  const isPersonal = isPersonalGroup(group);
  const allSettled = !isSolo && payments.length === 0 && activeRecords(group?.expenses).length > 0;
  const isAdmin = group?.adminId === state.me.id;
  const isCreator = isGroupCreator(group, state.me.id, cloudUser?.uid ?? state.me.uid);
  // Personal Expenses are ALWAYS separate: never mixed into group
  // totals, standings, spending or dues (tested in household.test.js).
  const sharedGroups = sharedGroupsOf(state.groups);
  const personalGroup = personalGroupOf(state.groups);
  const now = new Date();
  const monthName = now.toLocaleDateString('en-IN', { month: 'long' }).toUpperCase();
  const totals = homeTotals(state.groups, state.me.id, now);
  const { totalBalance, monthSpending, personalMonthSpent } = totals;
  const dues = totals.dues.map((d) => ({
    ...d,
    memberName: sharedGroups.find((g) => g.id === d.groupId)
      ?.members.find((m) => m.id === d.memberId)?.name ?? '—',
  }));
  const groupMonthSpent = monthSpentPaise(group, now);
  const personalBudget = personalGroup
    ? budgetStatus(personalGroup, periodOfDate(now), now) : null;
  const standings = totals.standings.map((p) => {
    const g = sharedGroups.find((x) => x.id === p.groupId);
    return { ...p, fromName: memberName(g, p.fromId), toName: memberName(g, p.toId) };
  });
  // Smart Settlement Reminders (Phase D): computed locally on open/
  // resume from outstanding balances; personal never included.
  const reminderSettings = normalizeReminderSettings(settings.settlementReminders);
  const reminders = settlementReminders(state.groups, state.me.id, reminderSettings, today);
  // Storage monitoring (Phase F): local size estimate per shared
  // group, recomputed only when the groups array changes (no extra
  // Firestore reads, no repeated expensive calculation).
  if (storageCacheRef.current.groups !== state.groups) {
    storageCacheRef.current = {
      groups: state.groups,
      rows: sharedGroups.map((g) => ({ group: g, status: storageStatus(g) })),
    };
  }
  const storageRows = storageCacheRef.current.rows;
  const storageWarnings = storageRows.filter((r) => r.status.level === 'warning'
    || r.status.level === 'critical');
  const dismissReminderKeys = (keys, cycle) => setSettings({
    settlementReminders: dismissReminders(reminderSettings, keys, cycle),
  });
  const openSettle = (groupId) => {
    setState((s) => ({ ...s, activeGroupId: groupId }));
    setTab('groups'); setView('settle');
  };
  const openPersonal = () => {
    if (personalGroup) { openGroup(personalGroup.id); return; }
    const g = emptyGroup({
      name: 'Personal Expenses', type: 'Personal',
      members: [{ ...state.me }], personal: true,
    });
    setState((st) => ({ ...st, groups: [...st.groups, g], activeGroupId: g.id }));
    setTab('groups'); setView('group'); setGroupSeg('expenses');
  };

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
            body: 'You will now be notified when an expense is added or settled.',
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
      setJoinMsg('To join a friend\'s group, first sign in with Google in Settings, then enter this code — the group will arrive with live sync.');
      return;
    }
    setJoinMsg('☁️ Looking for the group…');
    try {
      const cloud = cloudRef.current ?? await loadCloud();
      const joined = await cloud.joinByCode(code, cloudUser, state.me);
      if (!joined) {
        setJoinMsg('This invite code was not found. Please check the code again — your friend must sign in with Google in their app so the group syncs.');
        return;
      }
      syncedRef.current.set(joined.id, JSON.stringify(joined));
      setState((st) => ({ ...st, groups: cloud.mergeGroups(st.groups, [joined]) }));
      setJoinMsg(''); setShowJoin(false); setJoinCode('');
      openGroup(joined.id);
    } catch {
      setJoinMsg('Could not join — check your internet or the Firestore rules, then try again.');
    }
  };

  const exportCsv = (g = group) => {
    const nm = (id) => memberName(g, id);
    const blob = new Blob([expensesToCsv(g.expenses, nm)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `roommate-${g.personal ? 'personal-expenses-separate' : g.name.toLowerCase().replace(/\s+/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const exportPdf = () => {
    const w = window.open('', '_blank');
    if (!w) { window.alert('Please allow browser popups for the PDF, then try again.'); return; }
    w.document.write(groupToPdfHtml(group, balances, payments, nameOf, formatINR,
      new Date().toLocaleDateString('en-IN')));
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
    if (iDesc < 0 || iAmt < 0) { window.alert('The CSV must have Description and Amount columns.'); return; }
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
        category: CATEGORIES.find((c) => c.id === cells[iCat] || c.label === cells[iCat])?.id ?? 'Other',
        payerId: payer?.id ?? state.me.id, amountPaise, splitType: 'equal',
        shares: splitEqual(amountPaise, group.members.map((m) => m.id)),
        comments: [], createdAt: Number.isNaN(when) ? Date.now() : when,
      });
    }
    const fresh = imported.filter((e) => !group.expenses.some((x) =>
      x.desc === e.desc && x.amountPaise === e.amountPaise &&
      x.payerId === e.payerId && Math.abs(x.createdAt - e.createdAt) < 86400000));
    if (!fresh.length) { window.alert('No new expenses were imported from the CSV (duplicates or invalid rows).'); return; }
    updateGroup((g) => ({ ...g, expenses: [...g.expenses, ...fresh] }));
    window.alert(`${fresh.length} expenses imported into "${group.name}" ✅`);
  };

  const shareStandingsWhatsApp = () => {
    const lines = standings.length
      ? standings.map((p) => `${p.fromName} → ${p.toName}: ${formatINR(p.amountPaise)} (${p.groupName})`)
      : ['All settled 🎉'];
    const text = `🏠 RoomMate accounts\n${lines.join('\n')}`;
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
    const nm = (id) => memberName(g, id);
    download(groupToExcelHtml(g, groupBalances(g), nm, formatINR),
      `roommate-${g.personal ? 'personal-expenses-separate' : g.name.toLowerCase().replace(/\s+/g, '-')}.xls`, 'application/vnd.ms-excel');
  };
  const exportBackup = () => download(makeBackup(state),
    `roommate-backup-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
  const importBackup = async (file) => {
    if (!file) return;
    try {
      const restored = parseBackup(await file.text());
      if (!window.confirm('Importing this backup will replace the current RoomMate data on this phone. Are you sure?')) return;
      setState(() => ({ ...restored,
        settings: { ...DEFAULT_SETTINGS, ...(restored.settings ?? {}),
          notif: { ...DEFAULT_SETTINGS.notif, ...(restored.settings?.notif ?? {}) },
          settlementReminders: normalizeReminderSettings(restored.settings?.settlementReminders) } }));
      goTab('home');
      window.alert('Backup imported ✅');
    } catch (err) { window.alert(`Backup import failed: ${err.message}`); }
  };
  const removeMember = (member) => {
    if ((!isAdmin && !isCreator) || member.id === state.me.id) return;
    if (member.id === group.creatorId) {
      setDeleteModal({ type: 'creator-remove', member });
      return;
    }
    const blockers = memberRemovalBlockers(group, member.id, balances);
    if (blockers.length) {
      setDeleteModal({ type: 'balance', member, blockers });
      return;
    }
    setDeleteModal({ type: 'remove-confirm', member });
  };
  const confirmRemoveMember = (member) => {
    updateGroup((g) => ({
      ...g,
      // Keep the name for past history (expenses/activity/exports).
      formerMembers: { ...(g.formerMembers ?? {}), [member.id]: member.name },
      members: g.members.filter((m) => m.id !== member.id),
      removedMemberIds: [...new Set([...(g.removedMemberIds ?? []), member.id])],
      recurring: g.recurring.map((r) => ({
        ...r, participantIds: (r.participantIds ?? []).filter((id) => id !== member.id),
      })),
    }));
    setDeleteModal(null);
  };
  // Group delete rules: (1) only the creator can delete,
  // (2) all other members must be removed first.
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
  const confirmDeleteGroup = async () => {
    if (!isCreator || membersBlockingDelete(group).length) {
      setDeleteModal({ type: isCreator ? 'members-remain' : 'not-creator' });
      return;
    }
    if (cloudUser) {
      // Delete from the server FIRST — including every receipt photo
      // in the subcollection. If that fails, keep the group so the
      // photos are not orphaned on the server forever.
      setDeletingGroup(true);
      try {
        const cloud = cloudRef.current ?? await loadCloud();
        cloudRef.current = cloud;
        await cloud.deleteCloudGroup(group);
      } catch {
        setDeletingGroup(false);
        setSyncMsg('⚠️ The group could not be deleted from the server (its receipt photos included) — check your internet and try again. Nothing was deleted.');
        return;
      }
      setDeletingGroup(false);
    } else {
      // Logged out: queue every receipt photo for server deletion on
      // next sign-in, so server storage is still cleaned up.
      for (const e of group.expenses ?? []) {
        if (e.receipt || e.hasReceipt) queueDeletedReceipt(group.id, e.id);
      }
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
      .filter((e) => !e.deletedAt && `${e.desc} ${categoryLabel(e.category)}`.toLowerCase().includes(query.toLowerCase()))
      .map((e) => ({ ...e, groupId: g.id, groupName: g.name }))),
  } : { groups: [], expenses: [] };

  // Delete a receipt photo from the SERVER too (not just this phone),
  // so server storage stays maintained. Queued first: offline or
  // logged-out deletions retry on reconnect/sign-in automatically.
  const deleteReceiptFromServer = (groupId, expenseId) => {
    queueDeletedReceipt(groupId, expenseId);
    receiptSyncedRef.current.delete(`${groupId}/${expenseId}`);
    if (!cloudUser) {
      setSyncMsg('🧾 Receipt photo removed from this phone — it will be deleted from the server when you sign in.');
      return;
    }
    loadCloud().then(async (cloud) => {
      cloudRef.current = cloud;
      await cloud.deleteReceipt(groupId, expenseId);
      unqueueDeletedReceipt(groupId, expenseId);
    }).catch(() => {
      setSyncMsg('⚠️ Receipt photo removed here, but the server copy could not be deleted yet — it will retry automatically when you are back online.');
    });
  };
  const archivedGuard = (record) => {
    // Phase F: archived records are read-only history.
    if (!isPersonalGroup(group) && isRecordArchived(group, record)) {
      window.alert('🔒 This record is in an archived period and is read-only. '
        + 'Restore the archive from Analytics → Storage & Archive to edit it.');
      return true;
    }
    return false;
  };
  const expenseRowProps = (e) => ({
    expense: e, nameOf, meId: state.me.id, t, paidByLabel: t('paidBy'),
    onDelete: () => {
      if (archivedGuard(e)) return;
      // Tombstone + Undo: history preserved, balance ignores it,
      // a stale phone cannot resurrect it.
      updateGroup((g) => ({ ...g, expenses: g.expenses.map((x) => (x.id === e.id
        ? tombstoneRecord(x, Date.now(), state.me.id) : x)) }));
      setUndoInfo({ groupId: group.id, kind: 'expense', id: e.id, label: `Expense "${e.desc}" deleted.` });
      if (e.receipt || e.hasReceipt) deleteReceiptFromServer(group.id, e.id);
      else receiptSyncedRef.current.delete(`${group.id}/${e.id}`);
    },
    // Photo-only delete: expense stays, photo leaves phone + server
    // for every member (hasReceipt flag syncs via the group doc).
    onRemoveReceipt: () => {
      if (archivedGuard(e)) return;
      updateGroup((g) => ({
        ...g,
        expenses: g.expenses.map((x) => (x.id === e.id
          ? removeReceiptFromExpense(x) : x)),
      }));
      deleteReceiptFromServer(group.id, e.id);
    },
    onComment: (text) => { if (archivedGuard(e)) return; updateGroup((g) => ({
      ...g,
      expenses: g.expenses.map((x) => x.id === e.id
        ? { ...x, comments: [...(x.comments ?? []), { id: uid(), authorId: state.me.id, text, createdAt: Date.now() }] }
        : x),
    })); },
  });

  return (
    <div className="app">
      <header className="topbar">
        <button className="brand" onClick={() => goTab('home')}>
          <img className="brand-logo" src={APP_ICON} alt="RoomMate" width="44" height="44" />
          <span>Room<strong>Mate</strong></span>
        </button>
        <button className="icon-btn" aria-label="Search" onClick={() => setSearchOpen((v) => !v)}>🔍</button>
      </header>

      {storageError && <section className="card"><p className="neg">{storageError}</p></section>}
      {undoInfo && (
        <section className="card row">
          <span>{undoInfo.label} History is preserved.</span>
          <span>
            <button className="primary small" onClick={() => {
              const key = undoInfo.kind === 'expense' ? 'expenses' : 'settlements';
              setState((st) => ({ ...st, groups: st.groups.map((g) => (g.id === undoInfo.groupId
                ? { ...g, updatedAt: Date.now(), [key]: g[key].map((x) => (x.id === undoInfo.id ? restoreRecord(x) : x)) }
                : g)) }));
              setUndoInfo(null);
            }}>Undo</button>{' '}
            <button className="ghost small" onClick={() => setUndoInfo(null)}>Dismiss</button>
          </span>
        </section>
      )}

      {searchOpen && (
        <section className="card search-card">
          <input autoFocus placeholder="Search groups or expenses…" value={query}
            onChange={(e) => setQuery(e.target.value)} />
          {query.trim() && searchResults.groups.length === 0 && searchResults.expenses.length === 0 &&
            <p className="muted">Nothing found.</p>}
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
          <label>Enter invite code
            <input value={joinCode} autoFocus placeholder="e.g. K7PX2A"
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())} />
          </label>
          {joinMsg && <p className="muted">{joinMsg}</p>}
          <div className="row">
            <button className="ghost" onClick={() => { setShowJoin(false); setJoinMsg(''); }}>Cancel</button>
            <button className="primary" disabled={!joinCode.trim()} onClick={joinGroup}>Join</button>
          </div>
        </section>
      )}

      {/* ---------- HOME ---------- */}
      {tab === 'home' && !view && sharedGroups.length === 0 && (
        <main className="empty-home">
          <p className="eyebrow">WELCOME{state.me?.name ? `, ${state.me.name.split(' ')[0].toUpperCase()}` : ''}</p>
          <h1 className="empty-home-title">Start your first group</h1>
          <p className="muted empty-home-sub">
            Create a group for your room, flat or trip, join one with an invite code — or track your own personal expenses.
          </p>
          <div className="empty-home-actions">
            <button className="empty-home-btn create" onClick={() => setShowNewGroup(true)}>
              <span className="empty-home-icon" aria-hidden="true">＋</span>
              <span className="empty-home-label">CREATE GROUP</span>
              <span className="empty-home-hint">Start a new group and invite your friends</span>
            </button>
            <button className="empty-home-btn join" onClick={() => setShowJoin(true)}>
              <span className="empty-home-icon" aria-hidden="true">👥</span>
              <span className="empty-home-label">JOIN GROUP</span>
              <span className="empty-home-hint">Enter an invite code from a friend</span>
            </button>
            <button className="empty-home-btn personal" onClick={openPersonal}>
              <span className="empty-home-icon" aria-hidden="true">🧾</span>
              <span className="empty-home-label">PERSONAL EXPENSES</span>
              <span className="empty-home-hint">{personalGroup
                ? `Your separate ledger · ${formatINR(personalMonthSpent)} spent this month`
                : 'Living alone? Track only your own expenses'}</span>
            </button>
          </div>
        </main>
      )}

      {tab === 'home' && !view && sharedGroups.length > 0 && (
        <main>
          <section className="hero-card">
            <div className="hero-main">
              <p className="hero-label">TOTAL BALANCE</p>
              <h1 className="hero-amount">
                {totalBalance >= 0 ? '+' : '−'}{formatINR(Math.abs(totalBalance))}
              </h1>
              <p className="hero-sub">{totalBalance >= 0 ? t('youReceive') : t('youPay')} · across all groups</p>
              <button className="hero-split-btn" onClick={() => openAdd()}>Split Now</button>
            </div>
            {group && !group.personal && (
              <div className="hero-split-with">
                <span className="hero-split-label">Split with</span>
                <div className="hero-avatars">
                  {group.members.slice(0, 4).map((m) => (
                    <span key={m.id} className="hero-avatar-wrap" title={m.name}>
                      <Avatar name={m.name} size={38} />
                    </span>
                  ))}
                  <button className="hero-avatar-add" aria-label="Add expense"
                    onClick={() => openAdd()}>＋</button>
                </div>
              </div>
            )}
          </section>
          <span className="pill-badge">✨ {sharedGroups.length} Active Group{sharedGroups.length === 1 ? '' : 's'}</span>

          <div className="big-actions">
            <button className="primary big" onClick={() => setShowNewGroup(true)}>＋ Create Group</button>
            <button className="ghost big" onClick={() => setShowJoin(true)}>👥 Join Group</button>
          </div>

          <section className="card">
            <div className="row">
              <span className="eyebrow">YOUR SPENDING · {monthName}</span>
              {group && (
                <button className="link-btn" onClick={() => openGroup(group.id, 'analytics')}>Open</button>
              )}
            </div>
            <h2 className="spending-amount">{formatINR(monthSpending)}</h2>
            <p className="muted">
              {monthSpending > 0
                ? 'Your share this month, across all groups (personal expenses not included).'
                : 'Nothing added yet this month.'}
            </p>
          </section>

          <button className="card personal-card" onClick={openPersonal}>
            <span className="personal-card-main">
              <strong>🧾 Personal Expenses</strong>
              <span className="muted">Your separate ledger — never mixed with group accounts.</span>
            </span>
            <span className="personal-card-amount">
              <strong>{formatINR(personalMonthSpent)}</strong>
              <span className="muted small">spent this month ›</span>
              {personalBudget?.hasBudget && (
                <span className={`small ${personalBudget.level === 'exceeded' ? 'neg'
                  : personalBudget.level === 'warning' ? 'budget-warn-text' : 'muted'}`}>
                  🎯 {personalBudget.percent}% of {formatINR(personalBudget.budgetPaise)} budget
                </span>
              )}
            </span>
          </button>

          {notifPerm !== 'granted' && !settings.notifDismissed && (
            <section className="card">
              <div className="notif-head">
                <span className="notif-bell">🔔</span>
                <strong>Get notified instantly when an expense is added or someone pays you back</strong>
              </div>
              <div className="row">
                <button className="ghost" onClick={() => setSettings({ notifDismissed: true })}>Not now</button>
                <button className="primary" onClick={requestNotifications}>Turn on notifications</button>
              </div>
            </section>
          )}

          {storageWarnings.length > 0 && (
            <section className="card storage-warning-card">
              <strong>🗄️ Storage warning</strong>
              {storageWarnings.map(({ group: g, status }) => (
                <div className="row" key={g.id}>
                  <span>{g.name} is about {status.sizeText} ({status.percentOfLimit}% of
                    Firestore&apos;s 1 MiB group limit). Archive old months after a
                    verified backup so syncing stays safe — nothing will be deleted.</span>
                  <button className="ghost small" onClick={() => openGroup(g.id, 'analytics')}>
                    Open
                  </button>
                </div>
              ))}
            </section>
          )}

          {reminders.length > 0 && (
            <>
              <div className="row">
                <h2 className="section-title">🔔 Settlement Reminders</h2>
                <button className="link-btn"
                  onClick={() => dismissReminderKeys(reminders.map((r) => r.key), reminders[0].cycle)}>
                  Dismiss all
                </button>
              </div>
              <section className="card reminder-card">
                <p className="muted small reminder-sub">
                  Monthly reminder · due {reminders[0].dueDate.toLocaleDateString('en-IN',
                    { day: 'numeric', month: 'long', year: 'numeric' })} ·
                  dismissing snoozes until next month
                </p>
                {reminders.slice(0, 8).map((r) => (
                  <div className="reminder-row" key={r.key}>
                    <Avatar name={r.fromName} size={36} />
                    <span className="standing-text">
                      <strong>{r.fromName}</strong> → <strong>{r.toName}</strong>
                      <span className="muted"> · {r.groupName}</span>
                      <br /><span className="muted small">
                        {r.direction === 'youPay' ? 'You still have to pay'
                          : r.direction === 'youReceive' ? 'Still to receive'
                            : 'Settlement pending'}
                      </span>
                    </span>
                    <span className="reminder-actions">
                      <strong className="neg">{formatINR(r.amountPaise)}</strong>
                      <span className="reminder-btns">
                        <button className="ghost small" onClick={() => openSettle(r.groupId)}>
                          Settle
                        </button>
                        {r.fromId !== state.me.id && (
                          <a className="ghost small button-link" target="_blank" rel="noreferrer"
                            href={whatsappReminderUrl({
                              name: r.fromName, amountText: formatINR(r.amountPaise),
                              what: `settlement to ${r.toName}`, groupName: r.groupName,
                            })}>💬</a>
                        )}
                        <button className="ghost small" aria-label="Dismiss reminder for this month"
                          onClick={() => dismissReminderKeys([r.key], r.cycle)}>✕</button>
                      </span>
                    </span>
                  </div>
                ))}
              </section>
            </>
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
            <section className="card center"><p className="muted">All accounts are settled with everyone. 🎉</p></section>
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
          <p className="muted">Every group's accounts — separate, clear and simple.</p>
          {sharedGroups.map((g) => {
            const bal = groupBalances(g)[state.me.id] ?? 0;
            return (
              <button key={g.id} className="card group-card" onClick={() => openGroup(g.id)}>
                <span className="group-card-main">
                  <strong className="group-card-name">{g.name}</strong>
                  <span className="muted">{g.type} · {g.members.length} members · {g.expenses.length} expenses</span>
                  <span className="avatar-stack">
                    {g.members.slice(0, 5).map((m) => <Avatar key={m.id} name={m.name} size={30} />)}
                    {g.members.length > 5 && <span className="avatar more">+{g.members.length - 5}</span>}
                  </span>
                </span>
                <span className={bal >= 0 ? 'pos' : 'neg'}>
                  <strong>{bal >= 0 ? '+' : '−'}{formatINR(Math.abs(bal))}</strong>
                  <br /><span className="muted small">{bal >= 0 ? 'to receive' : 'to pay'}</span>
                </span>
              </button>
            );
          })}
          <button className="primary wide" onClick={() => setShowNewGroup(true)}>＋ Create Group</button>
          <button className="ghost wide" onClick={() => setShowJoin(true)}>👥 Join Group (invite code)</button>

          <h2 className="section-title">Personal</h2>
          <p className="muted">Always separate — personal expenses never mix with any group.</p>
          <button className="card personal-card" onClick={openPersonal}>
            <span className="personal-card-main">
              <strong>🧾 Personal Expenses</strong>
              <span className="muted">{personalGroup
                ? `${personalGroup.expenses.length} expenses · only you`
                : 'Track only your own expenses'}</span>
            </span>
            <span className="personal-card-amount">
              <strong>{formatINR(personalMonthSpent)}</strong>
              <span className="muted small">spent this month ›</span>
            </span>
          </button>
        </main>
      )}

      {/* ---------- GROUP DETAIL ---------- */}
      {tab === 'groups' && view === 'group' && group && (
        <main>
          <div className="group-head">
            <button className="icon-btn" aria-label="Back" onClick={() => setView(null)}>←</button>
            <h1 className="group-title">{group.name}</h1>
            <span className="pill-badge">🇮🇳 INR</span>
            <span className="menu-wrap">
              <button className="icon-btn" aria-label="Group menu" onClick={() => setMenuOpen((v) => !v)}>⋮</button>
              {menuOpen && (
                <span className="menu">
                  {!isPersonal && <button onClick={() => { setShowInviteQr((v) => !v); setMenuOpen(false); }}>📷 Invite QR / Code</button>}
                  {!isPersonal && <button onClick={() => {
                    setMenuOpen(false);
                    const text = `Join my RoomMate group "${group.name}", code: ${group.code}`;
                    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
                  }}>💬 Send invite on WhatsApp</button>}
                  <button onClick={() => { setMenuOpen(false); goTab('settings'); }}>ℹ️ About App</button>
                  {isCreator && <button onClick={requestDeleteGroup}>🗑️ Delete group</button>}
                </span>
              )}
            </span>
          </div>

          <section className="card spent-card">
            <p className="eyebrow">SPENT THIS MONTH</p>
            <h2 className="spending-amount">{formatINR(groupMonthSpent)}</h2>
            {isPersonal ? (
              <p className="muted">🧾 Personal ledger · only you · no splitting, no settling.
                It always stays separate — if a roommate comes, create a group separately.</p>
            ) : (
              <p className="muted">
                {group.type} · {t('inviteCode')} <strong>{group.code}</strong> · 👑 Admin: {nameOf(group.adminId)}{isAdmin ? ' (you)' : ''} · 🏠 Creator: {nameOf(group.creatorId)}{isCreator ? ' (you)' : ''} · your balance{' '}
                <strong className={myBalance >= 0 ? 'pos' : 'neg'}>
                  {myBalance >= 0 ? '+' : '−'}{formatINR(Math.abs(myBalance))}
                </strong>
              </p>
            )}
            <div className="avatar-row">
              {group.members.map((m) => (
                <span key={m.id} className="avatar-with-name">
                  <Avatar name={m.name} size={44} />
                  <span className="small muted">{m.name}</span>
                </span>
              ))}
              {!isPersonal && (
                <button className="avatar add-person" aria-label="Add person"
                  onClick={() => document.getElementById('add-member-input')?.focus()}>👤＋</button>
              )}
            </div>
          </section>

          {showInviteQr && (
            <section className="card">
              <h3>📷 Group Invite QR</h3>
              <QrImage
                value={`Join my RoomMate group "${group.name}", invite code: ${group.code}`}
                label={`Scan to join · Code: ${group.code}`}
              />
            </section>
          )}

          {allSettled && <Celebration />}

          <div className="segmented" role="tablist">
            {[['expenses', 'Expenses'], ['ghar', 'Household 🏠'], ['analytics', 'Analytics'], ...(isPersonal ? [] : [['trip', 'Trip 🎡']])].map(([seg, label]) => (
              <button key={seg} role="tab" aria-selected={groupSeg === seg}
                className={groupSeg === seg ? 'active' : ''} onClick={() => setGroupSeg(seg)}>{label}</button>
            ))}
          </div>

          {groupSeg === 'expenses' && (
            <>
              {group.members.length <= 1 && (
                <section className="card dashed-card">
                  <span>👤</span>
                  <span><strong>{isPersonal ? 'Your personal ledger' : "It's just you in this group"}</strong><br />
                    <span className="muted">{isPersonal
                      ? 'Add your own expenses here. This ledger always stays separate from groups.'
                      : 'Add friends when you want to split.'}</span></span>
                  {isPersonal
                    ? <button className="link-btn" onClick={() => setShowNewGroup(true)}>Create a group</button>
                    : <button className="link-btn"
                        onClick={() => document.getElementById('add-member-input')?.focus()}>Add people</button>}
                </section>
              )}

              {activeRecords(group.expenses).length === 0 ? (
                <section className="card empty-state">
                  <div className="empty-icon">🧾</div>
                  <h3>The ledger is clean</h3>
                  <p className="muted">{isSolo ? 'Add your first expense and track where your money goes.' : 'Add the first expense, then see who pays whom and how much.'}</p>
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
                  {[...activeRecords(group.expenses)].reverse().map((e) => (
                    <ExpenseRow key={e.id} {...expenseRowProps(e)} />
                  ))}
                </section>
              )}

              {!isSolo && (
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
              )}

              <Recurring key={group.id} group={group} nameOf={nameOf} meId={state.me.id} t={t} updateGroup={updateGroup} />

              {!isPersonal && (
              <Members
                group={group} meId={state.me.id} balances={balances} t={t}
                isAdmin={isAdmin || isCreator} onRemove={removeMember}
                onAdd={(name) => {
                    if (!canAddMembers(group)) return; // personal stays solo, always
                    const id = uid();
                    updateGroup((g) => ({
                      ...g,
                      members: [...g.members, { id, name, upiId: '' }],
                      // New member shares future recurring expenses too.
                      recurring: (g.recurring ?? []).map((r) => ({
                        ...r, participantIds: [...new Set([...(r.participantIds ?? []), id])],
                      })),
                    }));
                  }}
                onUpi={(id, upiId) => updateGroup((g) => ({
                  ...g, members: g.members.map((m) => (m.id === id ? { ...m, upiId } : m)),
                }))}
              />
              )}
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
            <AnalyticsDashboard
              key={group.id} group={group} isPersonal={isPersonal} isSolo={isSolo} t={t}
              meId={state.me.id} nameOf={nameOf}
              onBudgetChange={(fn) => { if (isPersonal) updateGroup(fn); }}
              onArchiveChange={(fn) => { if (!isPersonal) updateGroup(fn); }}
              onDownload={download}
              onRollover={(backup) => {
                // Guided rollover (Phase F): freeze this group read-only,
                // open a fresh group with the same members. The verified
                // archive backup was downloaded before confirmation.
                const { archivedGroup, newGroup } = rolloverGroup(group, {
                  newGroupId: uid(), code: inviteCode(), backup, byId: state.me.id,
                });
                setState((st) => ({
                  ...st,
                  groups: [...st.groups.map((g) => (g.id === group.id
                    ? { ...archivedGroup, updatedAt: Date.now() } : g)), newGroup],
                  activeGroupId: newGroup.id,
                }));
                setGroupSeg('expenses');
              }}
              onExportCsv={() => exportCsv()}
              onExportExcel={() => exportExcel()}
              onExportPdf={exportPdf}
            />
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
      {view === 'add' && group && (
        <>
          <button className="ghost" onClick={() => { setView('group'); setTab('groups'); }}>← {group.name}</button>
          <AddExpense
            key={`${group.id}-${prefill?.desc ?? ''}`}
            members={group.members} meId={state.me.id} t={t} prefill={prefill}
            onSave={(expense) => {
              // Soft near-duplicate warning — never auto-block.
              const dup = findNearDuplicateExpense(group.expenses, expense);
              if (dup && !window.confirm(
                `This looks like the expense "${dup.desc}" (${formatINR(dup.amountPaise)}) added just now. Add it again anyway?`)) return;
              updateGroup((g) => ({ ...g, expenses: insertRecordOnce(g.expenses, expense) }));
              playSound();
              setPrefill(null); setTab('groups'); setView('group'); setGroupSeg('expenses');
            }}
          />
        </>
      )}

      {/* ---------- SETTLE ---------- */}
      {view === 'settle' && group && (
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
                  const record = { id: uid(), fromId: p.fromId, toId: p.toId, amountPaise, createdAt: Date.now() };
                  const dup = findNearDuplicateSettlement(group.settlements, record);
                  if (dup && !window.confirm(
                    `A settlement of ${formatINR(amountPaise)} between the same members was recorded just now. Record it again anyway?`)) return;
                  updateGroup((g) => ({
                    ...g,
                    settlements: insertRecordOnce(g.settlements, record),
                  }));
                  playSound();
                }}
              />
            ))}
          </section>
          {activeRecords(group.settlements).length > 0 && (
            <section className="card">
              <h3>{t('settleHistory')}</h3>
              {[...activeRecords(group.settlements)].reverse().map((st) => (
                <div className="row" key={st.id}>
                  <span>{nameOf(st.fromId)} → {nameOf(st.toId)}</span>
                  <span>
                    <strong>{formatINR(st.amountPaise)}</strong>{' '}
                    <button className="ghost small" onClick={() => {
                      if (archivedGuard(st)) return;
                      updateGroup((g) => ({
                        ...g, settlements: g.settlements.map((x) => (x.id === st.id
                          ? tombstoneRecord(x, Date.now(), state.me.id) : x)),
                      }));
                      setUndoInfo({ groupId: group.id, kind: 'settlement', id: st.id,
                        label: `Settlement of ${formatINR(st.amountPaise)} deleted.` });
                    }}>Delete</button>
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
              <input key={state.me.name} aria-label="Your name" defaultValue={state.me.name}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  if (!name) return;
                  setState((s) => ({
                    ...s, settingsUpdatedAt: Date.now(), me: { ...s.me, name },
                    groups: s.groups.map((g) => ({
                      ...g, members: g.members.map((m) => (m.id === s.me.id ? { ...m, name } : m)),
                    })),
                  }));
                }} />
              <input aria-label="Email" placeholder="your@email.com" defaultValue={settings.email}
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
                <p className="muted">{syncMsg || '☁️ Live sync is on.'}</p>
                <p className="muted">💾 <strong>Automatic backup is on</strong> for {cloudUser.email}. It saves instantly while you use the app and pauses when the app is closed, so it does not drain battery.
                  Your groups, Personal Expenses (always separate) and settings are
                  backed up to this account. Sign in with the same account on another
                  phone and everything is restored automatically.
                  {backupInfo.lastAt
                    ? <> Last backed up: <strong>{new Date(backupInfo.lastAt).toLocaleString()}</strong>.</>
                    : ' First backup is being saved…'}</p>
                {backupInfo.error && <p className="muted">⚠️ {backupInfo.error}</p>}
                <div className="row">
                  <button className="ghost" disabled={backupInfo.busy} onClick={backupNow}>
                    {backupInfo.busy ? 'Working…' : '💾 Back up now'}
                  </button>
                  <button className="ghost" disabled={backupInfo.busy} onClick={restoreNow}>
                    ♻️ Restore from backup
                  </button>
                </div>
              </>
            ) : (
              <>
                <strong>☁️ Live accounts on everyone's phone</strong>
                <p className="muted">Sign in with Google — your groups will sync to the cloud,
                  everything (including Personal Expenses) is backed up automatically to
                  your account, and friends can join with the invite code to see the same
                  accounts live. The app also works fully without sign-in.</p>
                <button className="primary wide" onClick={handleSignIn}>
                  Sign in with Google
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
              <strong>English</strong>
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
                <strong>Notifications are off</strong>
                <p className="muted">Get notified when a friend adds an expense or settles up.</p>
                <button className="primary wide" onClick={requestNotifications}>Turn on notifications</button>
              </>
            ) : <p>🔔 Notifications are on.</p>}
            {[
              ['expenses', '🧾 Expenses', 'An expense involving you is added, changed, deleted or commented on'],
              ['settlements', '🤝 Settlements', 'Someone pays you, or you pay someone'],
              ['groups', '👥 Group updates', 'Someone joins by invite, or a trip ends'],
              ['reminders', '⏰ Reminders', 'Money is still owed after a few days'],
            ].map(([key, label, desc]) => (
              <div className="row" key={key}>
                <span>{label}<br /><span className="muted small">{desc}</span></span>
                <Toggle on={settings.notif[key]}
                  onChange={(v) => setSettings({ notif: { ...settings.notif, [key]: v } })} />
              </div>
            ))}
          </section>

          <p className="eyebrow">SMART SETTLEMENT REMINDERS</p>
          <section className="card">
            <div className="row">
              <span>🔔 Monthly settlement reminders<br />
                <span className="muted small">Shown inside the app when you open it — no
                  background notifications, no battery drain. Personal Expenses are never included.</span></span>
              <Toggle on={reminderSettings.enabled}
                onChange={(v) => setSettings({
                  settlementReminders: { ...reminderSettings, enabled: v },
                })} />
            </div>
            <div className="row">
              <span>📅 Reminder day<br />
                <span className="muted small">
                  {reminderSettings.enabled
                    ? `Next reminder: ${nextReminderDate(today, reminderSettings.day)
                      .toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}`
                    : 'Reminders are off'}
                </span></span>
              <select className="lang-select" aria-label="Reminder day of month"
                value={reminderSettings.day} disabled={!reminderSettings.enabled}
                onChange={(e) => setSettings({
                  settlementReminders: { ...reminderSettings, day: Number(e.target.value) },
                })}>
                {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                  <option key={d} value={d}>{d}{d === 1 ? 'st' : d === 2 ? 'nd' : d === 3 ? 'rd' : 'th'}</option>
                ))}
              </select>
            </div>
            <p className="muted small">Only unpaid or partially paid settlements are reminded.
              Dismissing a reminder snoozes it until next month. Days 29–31 fall on the
              last day of shorter months.</p>
          </section>

          <p className="eyebrow">PAYMENTS</p>
          <section className="card">
            <strong>📷 UPI ID</strong>
            <p className="muted">Friends can pay you directly when settling up.</p>
            <input key={state.me.upiId} placeholder="yourname@upi" defaultValue={state.me.upiId}
              onBlur={(e) => {
                const upiId = e.target.value.trim();
                setState((s) => ({
                  ...s, settingsUpdatedAt: Date.now(), me: { ...s.me, upiId },
                  groups: s.groups.map((g) => ({
                    ...g, members: g.members.map((m) => (m.id === s.me.id ? { ...m, upiId } : m)),
                  })),
                }));
              }} />
            <button className="settings-row" onClick={shareStandingsWhatsApp}>
              <span>💬 WhatsApp sharing<br />
                <span className="muted small">Send accounts/standings on WhatsApp</span></span>
              <span>›</span>
            </button>
          </section>

          <p className="eyebrow">STORAGE &amp; ARCHIVE</p>
          <section className="card">
            <p className="muted small">Estimated size of each shared group on this phone
              (Firestore allows 1 MiB per group; RoomMate warns at ~950 KB).
              Tap a group to archive old months safely — archiving never deletes
              history. Personal Expenses are always separate.</p>
            {storageRows.length === 0 && <p className="muted">No shared groups yet.</p>}
            {storageRows.map(({ group: g, status }) => (
              <button className="settings-row" key={g.id}
                onClick={() => openGroup(g.id, 'analytics')}>
                <span>🗄️ {g.name}<br />
                  <span className="muted small">
                    {status.percentOfLimit}% of 1 MiB · {status.level === 'ok' ? 'healthy'
                      : status.level === 'notice' ? 'growing — archive soon'
                        : 'near limit — archive now'}
                    {g.archivedAt ? ' · frozen read-only (rollover)' : ''}
                    {g.archivedThrough && !g.archivedAt
                      ? ` · archived up to ${periodLabel(g.archivedThrough)}` : ''}
                  </span></span>
                <strong>{status.sizeText} ›</strong>
              </button>
            ))}
          </section>

          <p className="eyebrow">DATA</p>
          <section className="card">
            {group && (<>
            <label className="settings-row file-row">
              <span>⬆️ Import data<br />
                <span className="muted small">Import expenses from a CSV file into "{group.name}"</span></span>
              <span>›</span>
              <input type="file" accept=".csv,text/csv" hidden
                onChange={(e) => { importCsv(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            <button className="settings-row" onClick={() => exportCsv()}>
              <span>⬇️ Export CSV<br /><span className="muted small">Expenses of "{group.name}" as CSV</span></span>
              <span>›</span>
            </button>
            <button className="settings-row" onClick={exportPdf}>
              <span>🖨️ Export PDF / Print<br /><span className="muted small">Report for "{group.name}"</span></span>
              <span>›</span>
            </button>
            <button className="settings-row" onClick={() => exportExcel()}>
              <span>📗 Export Excel (.xls)<br /><span className="muted small">Expenses, balances, rent ledger, food — opens in Excel/Sheets</span></span>
              <span>›</span>
            </button>
            </>)}
            <button className="settings-row" onClick={exportBackup}>
              <span>💾 Backup file for Google Drive<br /><span className="muted small">Download all your data in one file and save it to your Google Drive</span></span>
              <span>›</span>
            </button>
            <label className="settings-row file-row">
              <span>♻️ Restore from backup file<br /><span className="muted small">Pick the backup file from Google Drive (replaces current data)</span></span>
              <span>›</span>
              <input type="file" accept=".json,application/json" hidden
                onChange={(e) => { importBackup(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          </section>

          <p className="eyebrow">HELP</p>
          <section className="card">
            <a className="settings-row" href="mailto:iamrocky899@gmail.com?subject=RoomMate%20feedback">
              <span>✉️ Send feedback<br /><span className="muted small">Ideas, requests, anything</span></span><span>›</span>
            </a>
            <button className="settings-row" onClick={() => setHelpModal('privacy')}>
              <span>🛡️ Privacy policy</span><span>›</span>
            </button>
            <button className="settings-row" onClick={() => setHelpModal('terms')}>
              <span>📜 Terms of use<br /><span className="muted small">Terms &amp; Conditions · Version 1.9.0</span></span><span>›</span>
            </button>
          </section>

          <p className="eyebrow">{t('about').toUpperCase()}</p>
          <section className="card about-card">
            <img className="about-icon" src={APP_ICON} alt="RoomMate app icon" width="96" height="96" />
            <h2>RoomMate</h2>
            <p className="muted">Split Expenses · Version 1.9.0</p>
            <p>A simple app for splitting expenses between roommates,
              friends and family — create a group, add expenses, see who
              pays whom and how much, and settle up with UPI.</p>
            <p><strong>No ads · No limits · Completely free</strong></p>
            <div className="developer-badge">
              <span className="developer-badge-label">👨‍💻 {t('developedBy')}</span>
              <strong className="developer-name">Rakibul Islam (Rocky)</strong>
            </div>
            <div className="row"><span>🐙 GitHub</span>
              <a href="https://github.com/iamrocky899-sketch/roommate" target="_blank" rel="noreferrer">
                iamrocky899-sketch/roommate
              </a>
            </div>
            <div className="row"><span>📜 License</span><strong>MIT — free &amp; open source</strong></div>
            <p className="muted">Anyone can use, modify and share this app for free.
              Made with ❤️ in Assam, India.</p>
          </section>

          <section className="card">
            <button className="danger wide" onClick={() => {
              if (window.confirm('Are you sure? All RoomMate data on this phone (groups, expenses, settings) will be deleted.')) {
                localStorage.removeItem(STORAGE_KEY);
                localStorage.removeItem('roommate-cloud');
                window.location.reload();
              }
            }}>🗑️ Delete data (from this phone)</button>
          </section>
          <p className="developer-credit">RoomMate 1.9.0 · Developed by <strong>Rakibul Islam (Rocky)</strong></p>
        </main>
      )}

      {deleteModal && group && (
        <div className="modal-backdrop" onClick={() => setDeleteModal(null)}>
          <section className="card modal" role="dialog" aria-modal="true"
            onClick={(e) => e.stopPropagation()}>
            {deleteModal.type === 'not-creator' && (
              <>
                <h3>🔒 This group cannot be deleted</h3>
                <p>Only the person who created the group can delete it.</p>
                <p className="muted">The creator of this group is <strong>{nameOf(group.creatorId)}</strong>.
                  Members who were added later cannot delete the group.</p>
                <button className="primary wide" onClick={() => setDeleteModal(null)}>Got it</button>
              </>
            )}
            {deleteModal.type === 'members-remain' && (
              <>
                <h3>👥 Remove the members first</h3>
                <p>Before deleting the group, all members must be removed.</p>
                <p className="muted">These {membersBlockingDelete(group).length} member(s) are still in the group.
                  Remove them one by one — anyone with a pending balance must settle up first.</p>
                {membersBlockingDelete(group).map((m) => (
                  <div className="row" key={m.id}>
                    <span>{m.name}</span>
                    <strong className={(balances[m.id] ?? 0) === 0 ? 'pos' : 'neg'}>
                      {(balances[m.id] ?? 0) === 0
                        ? 'Balance clear ✅'
                        : `Balance pending: ${formatINR(balances[m.id])}`}
                    </strong>
                  </div>
                ))}
                <button className="primary wide" onClick={goToMembers}>Go to remove members</button>
                <button className="ghost wide" onClick={() => setDeleteModal(null)}>Cancel</button>
              </>
            )}
            {deleteModal.type === 'balance' && deleteModal.member && (
              <>
                <h3>⚖️ Settle up first</h3>
                <p><strong>{deleteModal.member.name}</strong> still has unfinished accounts:
                  {(deleteModal.blockers ?? []).map((b, i) => (
                    <span key={i}><br />• {b.kind === 'balance'
                      ? `expense balance ${formatINR(b.amountPaise)}`
                      : `${b.kind} (${b.period}) ${formatINR(b.amountPaise)} pending`}</span>
                  ))}
                  <br />Please clear these first, then they can be removed.</p>
                <button className="primary wide" onClick={() => {
                  setDeleteModal(null); setTab('groups'); setView('settle');
                }}>Go to settle up</button>
                <button className="ghost wide" onClick={() => setDeleteModal(null)}>Cancel</button>
              </>
            )}
            {deleteModal.type === 'creator-remove' && deleteModal.member && (
              <>
                <h3>🏠 The creator cannot be removed</h3>
                <p><strong>{deleteModal.member.name}</strong> is the creator of this group —
                  the creator cannot be removed from the group.</p>
                <button className="primary wide" onClick={() => setDeleteModal(null)}>Got it</button>
              </>
            )}
            {deleteModal.type === 'remove-confirm' && deleteModal.member && (
              <>
                <h3>👤 Remove this member?</h3>
                <p>Remove <strong>{deleteModal.member.name}</strong> from "{group.name}"?
                  Past accounts will stay in the history, but their group access will end.</p>
                <button className="danger wide"
                  onClick={() => confirmRemoveMember(deleteModal.member)}>Yes, remove</button>
                <button className="ghost wide" onClick={() => setDeleteModal(null)}>Cancel</button>
              </>
            )}
            {deleteModal.type === 'last-group' && (
              <>
                <h3>🏠 This is your last group</h3>
                <p>This is your last group — create another group first,
                  then you can delete this one.</p>
                <button className="primary wide" onClick={() => {
                  setDeleteModal(null); setShowNewGroup(true);
                }}>Create a new group</button>
                <button className="ghost wide" onClick={() => setDeleteModal(null)}>Cancel</button>
              </>
            )}
            {deleteModal.type === 'confirm' && (
              <>
                <h3>🗑️ Delete this group?</h3>
                <p>The group "{group.name}" will be deleted forever —
                  all its accounts, chat and receipt photos will be gone.
                  This cannot be undone.</p>
                <button className="danger wide" disabled={deletingGroup} onClick={confirmDeleteGroup}>
                  {deletingGroup ? 'Deleting from server…' : 'Yes, delete the group'}</button>
                <button className="ghost wide" onClick={() => setDeleteModal(null)}>Cancel</button>
              </>
            )}
          </section>
        </div>
      )}

      {helpModal && (
        <HelpModal kind={helpModal} onClose={() => setHelpModal(null)} />
      )}

      {group && (tab === 'home' || tab === 'groups') && !view && (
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
        Developer: <strong className="developer-name-inline">{TERMS_META.developer}</strong>
      </p>
      <h4>Summary (in short)</h4>
      <ul className="terms-list">
        {TERMS_SUMMARY.map((line, i) => <li key={i}>{richText(line)}</li>)}
      </ul>
      <p className="muted small">The full text below is the actual agreement.
        If the summary and the full text ever differ, the full text wins.</p>
      {TERMS_SECTIONS.map((section) => (
        <div key={section.heading}>
          <h4>{section.heading}</h4>
          {section.body.map((para, i) => <p key={i}>{richText(para)}</p>)}
        </div>
      ))}
    </div>
  );
}

function HelpModal({ kind, onClose }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section className={`card modal ${kind === 'terms' ? 'terms-modal' : ''}`}
        role="dialog" aria-modal="true"
        onClick={(e) => e.stopPropagation()}>
        {kind === 'privacy' ? (
          <>
            <h3>🛡️ Privacy policy</h3>
            <p>RoomMate does not sell your data, does not show ads,
              and has no analytics trackers. Without sign-in,
              your data stays only on your phone/browser. With sign-in,
              group data syncs to Firebase (Google, Mumbai region) and
              is visible only to that group's members — there is no
              public preview. A receipt photo is visible to all members
              of the group. UPI payments happen in your own UPI app —
              RoomMate never sees your PIN and never holds your money.
              Full details are in section 8 of the Terms of use.</p>
          </>
        ) : (
          <TermsView />
        )}
        <button className="primary wide" onClick={onClose}>Got it</button>
      </section>
    </div>
  );
}

function GoogleG() {
  return (
    <svg className="google-g" viewBox="0 0 48 48" width="26" height="26" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/>
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/>
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/>
      <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/>
    </svg>
  );
}

// Welcome / login screen — first launch and after sign-out.
// Google, email+password, or continue without signing in (name only).
function Welcome({ existingName, onGoogle, onEmail, onReset, onGuest, onHelp }) {
  const [mode, setMode] = useState('main'); // main | email | guest
  const [emailMode, setEmailMode] = useState('signin'); // signin | create
  const [name, setName] = useState(existingName ?? '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');

  const run = async (key, fn) => {
    setBusy(key); setMsg('');
    const err = await fn();
    setBusy('');
    if (err) setMsg(err);
    return err;
  };
  const submitEmail = () => {
    if (!email.trim() || password.length < 6) {
      setMsg('Please enter your email and a password of at least 6 characters.');
      return;
    }
    if (emailMode === 'create' && !name.trim()) {
      setMsg('Please enter your name.');
      return;
    }
    run('email', () => onEmail(emailMode, email, password, name));
  };

  return (
    <div className="app welcome">
      <div className="welcome-brand">
        <img className="welcome-logo" src={APP_ICON} alt="RoomMate app icon" width="72" height="72" />
        <span>Room<strong>Mate</strong></span>
      </div>

      <h1 className="welcome-words">
        <span>TRACK</span>
        <span>SPLIT</span>
        <span>SETTLE</span>
      </h1>
      <p className="welcome-subtitle">Your reliable expense splitter</p>

      {mode === 'main' && (
        <div className="welcome-actions">
          <button className="welcome-google" disabled={Boolean(busy)}
            onClick={() => run('google', onGoogle)}>
            <span className="google-g-badge"><GoogleG /></span>
            {busy === 'google' ? 'SIGNING IN…' : 'SIGN IN WITH GOOGLE'}
          </button>
          <button className="welcome-email" disabled={Boolean(busy)}
            onClick={() => { setMode('email'); setMsg(''); }}>
            <span className="welcome-mail-icon" aria-hidden="true">✉️</span>
            SIGN IN WITH EMAIL
          </button>
          <button className="welcome-guest-link" disabled={Boolean(busy)}
            onClick={() => { setMode('guest'); setMsg(''); }}>
            Continue without signing in
          </button>
        </div>
      )}

      {mode === 'email' && (
        <div className="welcome-form">
          <div className="segmented">
            <button className={emailMode === 'signin' ? 'active' : ''}
              onClick={() => { setEmailMode('signin'); setMsg(''); }}>Sign in</button>
            <button className={emailMode === 'create' ? 'active' : ''}
              onClick={() => { setEmailMode('create'); setMsg(''); }}>Create account</button>
          </div>
          {emailMode === 'create' && (
            <label>Your name
              <input value={name} autoFocus autoComplete="name"
                onChange={(e) => setName(e.target.value)} placeholder="Rocky" />
            </label>
          )}
          <label>Email
            <input type="email" value={email} autoComplete="email"
              autoFocus={emailMode === 'signin'}
              onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          </label>
          <label>Password
            <input type="password" value={password}
              autoComplete={emailMode === 'create' ? 'new-password' : 'current-password'}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') submitEmail(); }}
              placeholder="At least 6 characters" />
          </label>
          <button className="primary wide" disabled={Boolean(busy)} onClick={submitEmail}>
            {busy === 'email' ? 'Please wait…'
              : emailMode === 'create' ? 'Create account' : 'Sign in'}
          </button>
          {emailMode === 'signin' && (
            <button className="welcome-guest-link" disabled={Boolean(busy)}
              onClick={async () => {
                if (!email.trim()) {
                  setMsg('Enter your email above first, then tap "Forgot password?".');
                  return;
                }
                const err = await run('reset', () => onReset(email));
                if (!err) setMsg('Password reset email sent — please check your inbox.');
              }}>
              {busy === 'reset' ? 'Sending…' : 'Forgot password?'}
            </button>
          )}
          <button className="welcome-guest-link" disabled={Boolean(busy)}
            onClick={() => { setMode('main'); setMsg(''); }}>
            ← Back
          </button>
        </div>
      )}

      {mode === 'guest' && (
        <div className="welcome-form">
          <label>Your name
            <input value={name} autoFocus autoComplete="name"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) onGuest(name.trim()); }}
              placeholder="Rocky" />
          </label>
          <p className="muted small">
            Your data will stay on this phone. You can sign in later
            from Settings for live sync on everyone's phone.
          </p>
          <button className="primary wide" disabled={!name.trim()}
            onClick={() => onGuest(name.trim())}>
            Continue
          </button>
          <button className="welcome-guest-link"
            onClick={() => { setMode('main'); setMsg(''); }}>
            ← Back
          </button>
        </div>
      )}

      {msg && <p className="welcome-msg" role="alert">{msg}</p>}

      <footer className="welcome-footer">
        <nav className="welcome-links">
          <button onClick={() => onHelp('privacy')}>PRIVACY</button>
          <span aria-hidden="true">·</span>
          <button onClick={() => onHelp('terms')}>TERMS</button>
          <span aria-hidden="true">·</span>
          <a href="mailto:iamrocky899@gmail.com?subject=RoomMate%20support">CONTACT</a>
        </nav>
        <p className="developer-credit">
          Developed by <strong>Rakibul Islam (Rocky)</strong>
        </p>
      </footer>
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
      <h3>Everything is settled! 🎉</h3>
      <p className="muted">Nobody owes anything. The accounts are completely clear.</p>
    </section>
  );
}

function NewGroup({ onCreate, onCancel }) {
  const [groupName, setGroupName] = useState('');
  const [groupType, setGroupType] = useState(GROUP_TYPES[0]);
  const [friends, setFriends] = useState('');
  return (
    <section className="card">
      <h3>New group</h3>
      <label>Group name
        <input value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="Goa Trip" autoFocus />
      </label>
      <label>Group type
        <select value={groupType} onChange={(e) => setGroupType(e.target.value)}>
          {GROUP_TYPES.map((tp) => <option key={tp}>{tp}</option>)}
        </select>
      </label>
      <label>Friends' names (separate with commas)
        <input value={friends} onChange={(e) => setFriends(e.target.value)} placeholder="Amit, Sana" />
      </label>
      <div className="row">
        <button className="ghost" onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={!groupName.trim()} onClick={() => onCreate({
          groupName: groupName.trim(), groupType,
          friendNames: [...new Map(friends.split(',').map((f) => f.trim()).filter(Boolean)
        .map((f) => [f.toLowerCase(), f])).values()],
        })}>Create Group</button>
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

function ExpenseRow({ expense: e, nameOf, t, paidByLabel, onDelete, onRemoveReceipt, onComment }) {
  const [open, setOpen] = useState(false);
  const [confirmRemoveReceipt, setConfirmRemoveReceipt] = useState(false);
  const [text, setText] = useState('');
  const comments = e.comments ?? [];
  return (
    <div className="expense-block">
      <div className="row">
        <span>
          {e.desc} {e.recurring ? '🔁' : ''}{' '}
          <span className="muted">· {categoryLabel(e.category)} · {nameOf(e.payerId)} {paidByLabel}</span>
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
            <p className="muted small">🧾 Receipt photo is loading — stay signed in with internet on; all group members can see it.</p>
          )}
          {(e.receipt || e.hasReceipt) && onRemoveReceipt && (
            <p>
              <button className="ghost small" onClick={() => setConfirmRemoveReceipt(true)}>
                🗑️ Delete receipt photo
              </button>
            </p>
          )}
          {confirmRemoveReceipt && (
            <div className="modal-backdrop" role="dialog" aria-modal="true">
              <section className="card modal">
                <h3>🗑️ Delete this receipt photo?</h3>
                <p>The bill photo for “{e.desc}” will be deleted from this
                  phone <strong>and from the server</strong>, for every group
                  member. The expense itself will stay. This cannot be undone.</p>
                <button className="danger wide" onClick={() => {
                  setConfirmRemoveReceipt(false);
                  onRemoveReceipt();
                }}>Yes, delete the photo everywhere</button>
                <button className="ghost wide" onClick={() => setConfirmRemoveReceipt(false)}>
                  Cancel
                </button>
              </section>
            </div>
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
        <p className="muted">Add monthly expenses like rent and electricity bills here — they will be added automatically on the date.</p>
      )}
      {recurring.map((r) => (
        <div className="row" key={r.id}>
          <span>{r.desc} <span className="muted">· on day {r.dayOfMonth} every month · {nameOf(r.payerId)}</span></span>
          <span>
            <strong>{formatINR(r.amountPaise)}</strong>{' '}
            <button className="ghost small" aria-label="Delete recurring"
              onClick={() => updateGroup((g) => ({ ...g, recurring: g.recurring.filter((x) => x.id !== r.id) }))}>✕</button>
          </span>
        </div>
      ))}
      <div className="row">
        <input placeholder="Rent / Electricity bill" value={desc} onChange={(e) => setDesc(e.target.value)} />
        <input placeholder="₹ amount" inputMode="decimal" value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} />
      </div>
      <div className="row">
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <select value={payerId} onChange={(e) => setPayerId(e.target.value)}>
          {group.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <input placeholder="Day (1-28)" inputMode="numeric" value={day}
          onChange={(e) => setDay(e.target.value.replace(/[^0-9]/g, ''))} />
      </div>
      <button className="primary wide" disabled={!desc.trim() || !(Number(amount) > 0)} onClick={add}>
        Add Recurring Expense
      </button>
    </section>
  );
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
  const solo = members.length <= 1;
  const [amount, setAmount] = useState('');
  const [desc, setDesc] = useState(prefill?.desc ?? '');
  const [category, setCategory] = useState(prefill?.category ?? CATEGORIES[0].id);
  const [payerId, setPayerId] = useState(meId);
  const [participants, setParticipants] = useState(members.map((m) => m.id));
  const [splitType, setSplitType] = useState('equal');
  const [custom, setCustom] = useState({});
  const [items, setItems] = useState([{ id: uid(), name: '', amount: '', memberIds: members.map((m) => m.id) }]);
  const [receipt, setReceipt] = useState('');
  const [saving, setSaving] = useState(false);
  const [receiptMsg, setReceiptMsg] = useState('');
  const attachReceipt = async (file) => {
    if (!file) return;
    try {
      const url = await compressReceipt(file);
      setReceipt(url);
      setReceiptMsg(`🧾 Receipt attached (${Math.round(dataUrlBytes(url) / 1024)} KB) — after sign-in, all group members can see it.`);
    } catch { setReceiptMsg('⚠️ The photo could not be attached — please try another photo.'); }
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
        ? `Exact shares must add up to ${formatINR(amountPaise)}`
        : 'Percentages must add up to 100';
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

  const setSliderShare = (id, paise) => {
    const entries = participants.map((pid) => ({
      memberId: pid, sharePaise: toPaiseSafe(custom[pid] || 0),
    }));
    const adjusted = adjustExactShares(amountPaise, entries, id, paise);
    setCustom(Object.fromEntries(adjusted.map((e) => [e.memberId, String(e.sharePaise / 100)])));
  };
  const chooseSplitType = (type) => {
    setSplitType(type);
    if (type === 'exact' && amountPaise > 0 && participants.length) {
      const equal = splitEqual(amountPaise, participants);
      setCustom(Object.fromEntries(equal.map((e) => [e.memberId, String(e.sharePaise / 100)])));
    }
  };

  return (
    <main>
      <section className="receipt-card">
        <div className="receipt-head"><span className="receipt-tag">Receipt</span></div>
        <div className="receipt-meta">
          <span><small>Title</small><strong>{desc.trim() || t('addExpense')}</strong></span>
          <span className="receipt-total"><small>Total Bill</small><strong>{formatINR(amountPaise)}</strong></span>
        </div>
        {!solo && (
          <div className="receipt-with">
            <div className="avatar-stack center-stack">
              {participants.slice(0, 5).map((id) => (
                <Avatar key={id} name={members.find((m) => m.id === id)?.name ?? '?'} size={34} />
              ))}
            </div>
            <span>Splitting With</span>
          </div>
        )}
      </section>
      <section className="card">
        <h3>{t('addExpense')}</h3>
        {splitType !== 'items' ? (
          <label className="amount-label">₹
            <input className="amount-input" inputMode="decimal" placeholder="0" value={amount}
              onChange={(e) => {
                const v = e.target.value.replace(/[^0-9.]/g, '');
                setAmount(v);
                // Exact/slider shares rescale with the total so they
                // always add up (proportional, paise-exact).
                if (splitType === 'exact' && participants.length) {
                  const entries = participants.map((pid) => ({
                    memberId: pid, sharePaise: toPaiseSafe(custom[pid] || 0),
                  }));
                  const oldSum = entries.reduce((a, x) => a + x.sharePaise, 0);
                  const first = entries[0];
                  const scaledFirst = oldSum > 0
                    ? Math.round((toPaiseSafe(v) * first.sharePaise) / oldSum)
                    : Math.round(toPaiseSafe(v) / entries.length);
                  const adjusted = adjustExactShares(toPaiseSafe(v), entries, first.memberId, scaledFirst);
                  setCustom(Object.fromEntries(adjusted.map((x) => [x.memberId, String(x.sharePaise / 100)])));
                }
              }} autoFocus />
          </label>
        ) : (
          <p className="amount-label">₹ {formatINR(amountPaise)} <span className="muted small">(items total)</span></p>
        )}
        {amountPaise > 0 && <p className="amount-words">{amountInWords(amountPaise)}</p>}
        <label>{t('whatFor')}
          <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Dinner, vegetables, cab…" />
        </label>
        <div className="chips">
          {CATEGORIES.map((c) => (
            <button key={c.id} className={category === c.id ? 'chip active' : 'chip'} onClick={() => setCategory(c.id)}>{c.label}</button>
          ))}
        </div>
        {!solo && (
          <>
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
                  onClick={() => chooseSplitType(type)}>{label}</button>
              ))}
            </div>
          </>
        )}

        {splitType === 'treat' && <p className="muted">{t('treatNote')}</p>}

        {splitType === 'items' && (
          <div>
            {items.map((item) => (
              <div className="item-block" key={item.id}>
                <div className="row">
                  <input placeholder="Item name (Pizza, Tea…)" value={item.name}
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
              + Add item
            </button>
            {itemData.some((it) => it.memberIds.length === 0) && (
              <p className="neg">Choose at least one member for every item.</p>
            )}
            {itemResult && (
              <p className="muted">
                {itemResult.shares.map((s) =>
                  `${members.find((m) => m.id === s.memberId)?.name}: ${formatINR(s.sharePaise)}`).join(' · ')}
              </p>
            )}
          </div>
        )}

        {!solo && splitType !== 'treat' && splitType !== 'items' && (
          <>
            <p className="muted">{t('whoShares')}</p>
            <div className="chips">
              {members.map((m) => (
                <button key={m.id} className={participants.includes(m.id) ? 'chip active' : 'chip'}
                  onClick={() => toggle(m.id)}>{m.name}</button>
              ))}
            </div>
            {splitType === 'exact' && participants.map((id, i) => {
              const member = members.find((m) => m.id === id);
              const sharePaise = toPaiseSafe(custom[id] || 0);
              return (
                <div className="slider-row" key={id}>
                  <div className="slider-head">
                    <span className="slider-person">
                      <Avatar name={member?.name ?? '?'} size={30} />
                      <strong>{id === meId ? 'Me' : member?.name}</strong>
                    </span>
                    <span className="slider-amount">
                      <input className="inline-input narrow" inputMode="decimal"
                        placeholder="₹ amount" aria-label={`${member?.name} share`}
                        value={custom[id] ?? ''}
                        onChange={(e) => {
                          const v = e.target.value.replace(/[^0-9.]/g, '');
                          if (v === '' || v.endsWith('.')) {
                            setCustom((c) => ({ ...c, [id]: v }));
                          } else setSliderShare(id, toPaiseSafe(v));
                        }} />
                    </span>
                  </div>
                  <input type="range" className={`split-slider tone-${i % 4}`}
                    min="0" max={Math.max(amountPaise, 0)} step="100"
                    value={Math.min(sharePaise, amountPaise)}
                    disabled={amountPaise <= 0}
                    aria-label={`Adjust ${member?.name} share`}
                    style={{ '--fill': amountPaise > 0 ? `${(sharePaise / amountPaise) * 100}%` : '0%' }}
                    onChange={(e) => setSliderShare(id, Number(e.target.value))} />
                </div>
              );
            })}
            {splitType === 'percent' && participants.map((id) => (
              <div className="row" key={id}>
                <span>{members.find((m) => m.id === id)?.name}</span>
                <input className="inline-input narrow" inputMode="decimal"
                  placeholder="% percent"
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
        {ready && !solo && splitType === 'equal' && (
          <p className="muted">Each person's share: {formatINR(Math.round(amountPaise / participants.length))}</p>
        )}
        <button className="primary wide" disabled={!ready || saving} onClick={() => {
          if (saving) return; // double-submit protection
          setSaving(true);
          onSave({
          id: uid(), desc: desc.trim(), category, payerId, amountPaise, splitType, shares,
          items: splitType === 'items' ? itemData : undefined,
          receipt: receipt || undefined,
          hasReceipt: Boolean(receipt),
          comments: [], createdAt: Date.now(),
          });
          setSaving(false);
        }}>{saving ? 'Saving…' : t('save')}</button>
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
      setRentMsg('Please enter the month (YYYY-MM) and a valid rent amount.');
      return;
    }
    if (h.rent.some((e) => e.memberId === rentMember && e.period === rentPeriod)) {
      setRentMsg(`${nameOf(rentMember)}'s rent for ${rentPeriod} is already added — mark the payment below, or delete the old entry and add it again.`);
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
        {h.rent.length === 0 && <p className="muted">Add each member's monthly rent — who paid how much and what is pending will all show here.</p>}
        {[...h.rent].sort((a, b) => b.period.localeCompare(a.period)).map((e) => {
          const pending = rentPending(e);
          const status = rentStatus(e);
          return (
            <div className="household-block" key={e.id}>
              <div className="row">
                <span>
                  <strong>{nameOf(e.memberId)}</strong> · {e.period}
                  <span className="muted small"> · due on day {e.dueDay}</span>
                  <br />
                  <span className={status === 'paid' ? 'pos small' : 'neg small'}>
                    {status === 'paid' ? '✅ Paid' : status === 'partial'
                      ? `🟡 Partial — ${formatINR(pending)} pending` : `🔴 Pending — ${formatINR(pending)} pending`}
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
                  <button className="primary" onClick={() => payRent(e, true)}>Mark fully paid ✓</button>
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
                  paid {formatINR(summary[m.id].paid)} / {formatINR(summary[m.id].assigned)}
                </span>
                <strong className={summary[m.id].pending ? 'neg' : 'pos'}>
                  {summary[m.id].pending ? `${formatINR(summary[m.id].pending)} pending` : '✅ clear'}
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
          <input placeholder="Due day" inputMode="numeric" value={rentDue}
            onChange={(e) => setRentDue(e.target.value.replace(/[^0-9]/g, ''))} />
        </div>
        {rentMsg && <p className="neg">{rentMsg}</p>}
        <button className="primary wide" disabled={!(toPaiseSafe(rentAmount) > 0)} onClick={addRent}>
          Add Rent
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
              <label>Daily ₹ / member
                <input inputMode="decimal" placeholder="100"
                  defaultValue={food.dailyPaise ? food.dailyPaise / 100 : ''}
                  onBlur={(e) => setFood({ dailyPaise: toPaiseSafe(e.target.value) })} />
              </label>
              <label>Month
                <input type="month" value={food.period || monthKey()}
                  onChange={(e) => updateGroup((g) => ({
                    ...g,
                    household: {
                      ...g.household,
                      // Archive the old month first so its unpaid food
                      // deficit stays visible in pending dues.
                      food: { ...archiveFoodPeriod(g.household.food), period: e.target.value },
                    },
                  }))} />
              </label>
            </div>
            {group.members.map((m) => {
              const row = foodRows[m.id];
              return (
                <div className="row" key={m.id}>
                  <span>{m.name}
                    <br /><span className="muted small">
                      expected {formatINR(row.expected)} · paid {formatINR(row.paid)}
                    </span>
                  </span>
                  <label className="days-label">days
                    <input className="inline-input narrow" inputMode="numeric"
                      defaultValue={row.days || ''}
                      onBlur={(e) => setFood({
                        days: { ...food.days, [m.id]: Math.max(0, Math.min(31, Number(e.target.value) || 0)) },
                      })} />
                  </label>
                  <strong className={row.balance >= 0 ? 'pos' : 'neg'}>
                    {row.balance >= 0 ? `+${formatINR(row.balance)}` : `${formatINR(-row.balance)} pending`}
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
            <strong className="pos">paid {formatINR(foodRows[m.id].paid)}</strong>
          </div>
        ))}
        <h4>Add a contribution</h4>
        <div className="row">
          <select value={foodMember} onChange={(e) => setFoodMember(e.target.value)}>
            {group.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <input placeholder="₹ amount" inputMode="decimal" value={foodAmount}
            onChange={(e) => setFoodAmount(e.target.value.replace(/[^0-9.]/g, ''))} />
        </div>
        <input placeholder="Note (optional) — vegetables, milk…" value={foodNote}
          onChange={(e) => setFoodNote(e.target.value)} />
        <button className="primary wide" disabled={!(toPaiseSafe(foodAmount) > 0)} onClick={addContribution}>
          Add Contribution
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
        {h.grocery.length === 0 && <p className="muted">Write what needs to be bought here — tick it off when someone brings it.</p>}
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
                    added by {nameOf(item.addedBy)}{item.done && item.boughtBy ? ` · bought by ${nameOf(item.boughtBy)}` : ''}
                    {item.expenseAdded ? ' · expense added ✅' : ''}
                  </span>
                </span>
              </label>
              <button className="ghost small" aria-label="Delete grocery item"
                onClick={() => setHousehold({ grocery: h.grocery.filter((x) => x.id !== item.id) })}>✕</button>
            </div>
            {item.done && !item.expenseAdded && (
              <div className="row">
                <input placeholder="How much did it cost ₹" inputMode="decimal" value={convertInputs[item.id] ?? ''}
                  onChange={(e) => setConvertInputs((p) => ({ ...p, [item.id]: e.target.value.replace(/[^0-9.]/g, '') }))} />
                <button className="ghost" disabled={!(toPaiseSafe(convertInputs[item.id]) > 0)}
                  onClick={() => onConvertGrocery(item, toPaiseSafe(convertInputs[item.id]))}>
                  Create expense (split with everyone)
                </button>
              </div>
            )}
          </div>
        ))}
        <div className="row">
          <input placeholder="Item — flour, milk, vegetables…" value={gName} onChange={(e) => setGName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') addGrocery(); }} />
          <input placeholder="Qty — 5 kg" value={gQty} onChange={(e) => setGQty(e.target.value)} />
          <button className="primary" disabled={!gName.trim()} onClick={addGrocery}>Add</button>
        </div>
        {h.grocery.some((x) => x.done) && (
          <button className="ghost wide"
            onClick={() => setHousehold({ grocery: h.grocery.filter((x) => !x.done) })}>
            Clear ticked items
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
        {wheelName && !spinning && <p className="muted"><strong>{wheelName}</strong> pays next! 😄</p>}
      </section>

      <section className="card">
        <h3>{t('awards')}</h3>
        {!awards ? <p className="muted">Add the first expense and awards will appear automatically.</p> : (
          <>
            <div className="row"><span>💰 Top payer</span>
              <strong>{nameOf(awards.topPayer.memberId)} · {formatINR(awards.topPayer.amountPaise)}</strong></div>
            <div className="row"><span>🎉 Most generous (treats)</span>
              <strong>{awards.mostGenerous
                ? `${nameOf(awards.mostGenerous.memberId)} · ${formatINR(awards.mostGenerous.amountPaise)}`
                : 'No treats yet'}</strong></div>
            <div className="row"><span>🧾 Biggest bill</span>
              <strong>{awards.biggestBill.desc} · {formatINR(awards.biggestBill.amountPaise)}</strong></div>
          </>
        )}
      </section>

      <section className="card">
        <h3>💬 {t('chat')}</h3>
        {chat.length === 0 && <p className="muted">Send the first message!</p>}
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
          <input placeholder="Write a message…" value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && text.trim()) { onChat(text.trim()); setText(''); } }} />
          <button className="primary" disabled={!text.trim()}
            onClick={() => { onChat(text.trim()); setText(''); }}>{t('send')}</button>
        </div>
      </section>
    </main>
  );
}

function Activity({ groups, meId, t }) {
  const events = buildActivityEvents(groups);
  return (
    <main>
      <h1 className="page-title big">{t('activity')}</h1>
      <p className="muted">Expenses, settlements and updates from all groups — in one timeline.</p>
      {events.length === 0 ? (
        <section className="empty-state plain">
          <div className="empty-icon">🗂️</div>
          <h3>No activity yet</h3>
          <p className="muted">Add an expense or settle up, and the timeline will show here.</p>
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
  const [marking, setMarking] = useState(false);
  const payAmount = partial ? Math.min(toPaiseSafe(partial), payment.amountPaise) : payment.amountPaise;
  return (
    <div className="settle-row">
      <div className="row">
        <span><strong>{fromName}</strong> → <strong>{toName}</strong></span>
        <strong>{formatINR(payment.amountPaise)}</strong>
      </div>
      <p className="amount-words">{amountInWords(payAmount)}</p>
      <div className="row">
        <input placeholder={`${toName}'s UPI ID`} value={upi}
          onChange={(e) => setUpi(e.target.value)} onBlur={() => onUpiSave(upi.trim())} />
        <input placeholder="Partial ₹ (optional)" inputMode="decimal" value={partial}
          onChange={(e) => setPartial(e.target.value.replace(/[^0-9.]/g, ''))} />
      </div>
      <div className="row">
        <a className={`primary button-link ${upi.trim() ? '' : 'disabled'}`}
          href={upi.trim() ? upiLink({ upiId: upi.trim(), name: toName, amountPaise: payAmount }) : undefined}>
          Pay {formatINR(payAmount)} with UPI
        </a>
        <button className="ghost" disabled={payAmount <= 0 || marking} onClick={() => {
          if (marking) return; setMarking(true); onDone(payAmount);
          setTimeout(() => setMarking(false), 1500);
        }}>{marking ? 'Saving…' : 'Mark as paid'}</button>
      </div>
      {upi.trim() && (
        <div className="row">
          <button className="ghost wide" onClick={() => setShowQr((v) => !v)}>
            {showQr ? 'Hide QR' : '📷 Show QR — scan to pay'}
          </button>
        </div>
      )}
      {showQr && upi.trim() && (
        <QrImage
          value={upiLink({ upiId: upi.trim(), name: toName, amountPaise: payAmount })}
          label={`${formatINR(payAmount)} to ${toName} — scan with any UPI app`}
        />
      )}
    </div>
  );
}
