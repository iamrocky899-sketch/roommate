import { useEffect, useMemo, useRef, useState } from 'react';
import {
  toPaise, formatINR, splitEqual, splitExact, splitPercent, splitItems,
  categoryTotals, expensesToCsv, computeBalances, simplifyDebts,
  computeAwards, upiLink, inviteCode,
} from './lib/money.js';
import { LANGS, makeT } from './lib/i18n.js';
import { APP_ICON } from './lib/icon.js';
import QRCode from 'qrcode';

const STORAGE_KEY = 'roommate-v1';
const CATEGORIES = ['Khana', 'Grocery', 'Rent', 'Bijli', 'Travel', 'Other'];
const GROUP_TYPES = ['Flat / Roommates', 'Trip', 'Couple', 'Family', 'Office', 'Other'];

const uid = () => Math.random().toString(36).slice(2, 10);
const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

function emptyGroup({ name, type, members }) {
  return {
    id: uid(), name, type, code: inviteCode(), members,
    expenses: [], settlements: [], chat: [], recurring: [],
  };
}

// Migrate v0.2 state { me, group, members, expenses, settlements } to
// v1.0 { me, lang, groups: [...], activeGroupId } without losing data.
function migrate(raw) {
  if (!raw) return null;
  if (Array.isArray(raw.groups)) return raw;
  if (raw.me && raw.group) {
    const g = {
      ...raw.group, members: raw.members ?? [], expenses: raw.expenses ?? [],
      settlements: raw.settlements ?? [], chat: [], recurring: [],
    };
    return { me: raw.me, lang: 'hinglish', groups: [g], activeGroupId: g.id };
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
    const recurring = (g.recurring ?? []).map((r) => {
      if (r.lastAdded !== mk && now.getDate() >= r.dayOfMonth) {
        changed = true;
        expenses = [...expenses, {
          id: uid(), desc: r.desc, category: r.category, payerId: r.payerId,
          amountPaise: r.amountPaise, splitType: 'equal',
          shares: splitEqual(r.amountPaise, r.participantIds),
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

export default function App() {
  const [state, setState] = useState(() => {
    const loaded = loadState();
    return loaded ? applyRecurring(loaded)
      : { me: null, lang: 'hinglish', groups: [], activeGroupId: null };
  });
  const [tab, setTab] = useState('home');
  const [showNewGroup, setShowNewGroup] = useState(false);
  const t = makeT(state.lang);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }, [state]);

  const group = state.groups.find((g) => g.id === state.activeGroupId) ?? state.groups[0];
  const updateGroup = (fn) =>
    setState((s) => ({ ...s, groups: s.groups.map((g) => (g.id === group.id ? fn(g) : g)) }));

  const balances = useMemo(
    () => (group ? computeBalances(group.members.map((m) => m.id), group.expenses, group.settlements) : {}),
    [group],
  );
  const payments = useMemo(() => simplifyDebts(balances), [balances]);

  if (!state.me || !group) {
    return (
      <Onboarding
        onDone={({ myName, myUpi, groupName, groupType, friendNames }) => {
          const me = { id: uid(), name: myName, upiId: myUpi };
          const members = [me, ...friendNames.map((name) => ({ id: uid(), name, upiId: '' }))];
          const g = emptyGroup({ name: groupName, type: groupType, members });
          setState({ me, lang: 'hinglish', groups: [g], activeGroupId: g.id });
        }}
      />
    );
  }

  const nameOf = (id) => group.members.find((m) => m.id === id)?.name ?? '—';
  const upiOf = (id) => group.members.find((m) => m.id === id)?.upiId ?? '';
  const myBalance = balances[state.me.id] ?? 0;
  const allSettled = payments.length === 0 && group.expenses.length > 0;

  const exportPdf = () => {
    const rows = group.expenses.map((e) =>
      `<tr><td>${new Date(e.createdAt).toLocaleDateString('en-IN')}</td><td>${e.desc}</td>` +
      `<td>${e.category}</td><td>${nameOf(e.payerId)}</td><td style="text-align:right">${formatINR(e.amountPaise)}</td></tr>`).join('');
    const balRows = group.members.map((m) =>
      `<tr><td>${m.name}</td><td style="text-align:right">${formatINR(balances[m.id] ?? 0)}</td></tr>`).join('');
    const payRows = payments.map((p) =>
      `<tr><td>${nameOf(p.fromId)} → ${nameOf(p.toId)}</td><td style="text-align:right">${formatINR(p.amountPaise)}</td></tr>`).join('');
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(`<html><head><title>RoomMate — ${group.name}</title>
      <style>body{font-family:system-ui;padding:24px}table{width:100%;border-collapse:collapse;margin:12px 0}
      td,th{border-bottom:1px solid #ddd;padding:8px;text-align:left}</style></head><body>
      <h1>🏠 RoomMate — ${group.name}</h1><p>${group.type} · ${new Date().toLocaleDateString('en-IN')}</p>
      <h2>Kharche</h2><table><tr><th>Date</th><th>Kharcha</th><th>Category</th><th>Kisne diya</th><th>Amount</th></tr>${rows}</table>
      <h2>Balance</h2><table>${balRows}</table>
      <h2>Kaun kisko dega</h2><table>${payRows || '<tr><td>Sab settle hai 🎉</td></tr>'}</table>
      </body></html>`);
    w.document.close();
    w.focus();
    w.print();
  };

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <select
            className="group-switcher" value={group.id} aria-label="Group"
            onChange={(e) => { setState((s) => ({ ...s, activeGroupId: e.target.value })); setTab('home'); }}
          >
            {state.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
          <p>{group.type} · {t('inviteCode')} <strong>{group.code}</strong></p>
        </div>
        <div className="top-actions">
          <select
            className="lang-select" value={state.lang} aria-label="Language"
            onChange={(e) => setState((s) => ({ ...s, lang: e.target.value }))}
          >
            {LANGS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </select>
          <button className="ghost" onClick={() => setShowNewGroup((v) => !v)}>{t('newGroup')}</button>
          <button
            className="ghost"
            onClick={() => {
              const text = `RoomMate group "${group.name}" join karo, code: ${group.code}`;
              window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
            }}
>{t('invite')}</button>
          <button className="ghost" onClick={() => setTab('about')} aria-label={t('about')}>ℹ️</button>
        </div>
      </header>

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
            setTab('home');
          }}
        />
      )}

      {tab === 'home' && (
        <main>
          <section className={`balance-card ${myBalance >= 0 ? 'positive' : 'negative'}`}>
            <p>{myBalance >= 0 ? t('youReceive') : t('youPay')}</p>
            <h2>{formatINR(Math.abs(myBalance))}</h2>
            <p className="muted">{group.members.length} {t('members')} · {group.expenses.length} {t('expenses')}</p>
          </section>

          {allSettled && <Celebration />}

          <section className="card">
            <h3>📷 Group Invite QR</h3>
            <QrImage
              value={`RoomMate group "${group.name}" join karo, invite code: ${group.code}`}
              label={`Scan karke join karo · Code: ${group.code}`}
            />
          </section>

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
              <button className="primary wide" onClick={() => setTab('settle')}>{t('settleNow')}</button>
            )}
          </section>

          <section className="card">
            <h3>{t('recent')}</h3>
            {group.expenses.length === 0 && <p className="muted">{t('noExpense')}</p>}
            {[...group.expenses].reverse().slice(0, 15).map((e) => (
              <ExpenseRow
                key={e.id} expense={e} nameOf={nameOf} meId={state.me.id} t={t}
                paidByLabel={t('paidBy')}
                onDelete={() => updateGroup((g) => ({ ...g, expenses: g.expenses.filter((x) => x.id !== e.id) }))}
                onComment={(text) => updateGroup((g) => ({
                  ...g,
                  expenses: g.expenses.map((x) => x.id === e.id
                    ? { ...x, comments: [...(x.comments ?? []), { id: uid(), authorId: state.me.id, text, createdAt: Date.now() }] }
                    : x),
                }))}
              />
            ))}
          </section>

          {group.expenses.length > 0 && (
            <section className="card">
              <h3>{t('categoryWise')}</h3>
              {categoryTotals(group.expenses).map((c) => (
                <div className="row" key={c.category}>
                  <span>{c.category}</span><strong>{formatINR(c.totalPaise)}</strong>
                </div>
              ))}
              <button className="ghost wide" onClick={() => {
                const blob = new Blob([expensesToCsv(group.expenses, nameOf)], { type: 'text/csv' });
                const a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = 'roommate-kharcha.csv';
                a.click();
                URL.revokeObjectURL(a.href);
              }}>{t('csvExport')}</button>
              <button className="ghost wide" onClick={exportPdf}>{t('pdfExport')}</button>
            </section>
          )}

          <Recurring group={group} nameOf={nameOf} meId={state.me.id} t={t} updateGroup={updateGroup} />

          <Members
            group={group} meId={state.me.id} balances={balances} t={t}
            onAdd={(name) => updateGroup((g) => ({ ...g, members: [...g.members, { id: uid(), name, upiId: '' }] }))}
            onUpi={(id, upiId) => updateGroup((g) => ({
              ...g, members: g.members.map((m) => (m.id === id ? { ...m, upiId } : m)),
            }))}
          />
        </main>
      )}

      {tab === 'add' && (
        <AddExpense
          members={group.members} meId={state.me.id} t={t}
          onSave={(expense) => {
            updateGroup((g) => ({ ...g, expenses: [...g.expenses, expense] }));
            setTab('home');
          }}
        />
      )}

      {tab === 'trip' && (
        <Trip
          group={group} meId={state.me.id} nameOf={nameOf} t={t} allSettled={allSettled}
          onChat={(text) => updateGroup((g) => ({
            ...g, chat: [...(g.chat ?? []), { id: uid(), authorId: state.me.id, text, createdAt: Date.now() }],
          }))}
        />
      )}

      {tab === 'activity' && <Activity group={group} nameOf={nameOf} t={t} />}

      {tab === 'settle' && (
        <main>
          <section className="card">
            <h3>{t('settleUp')}</h3>
            {payments.length === 0 && <p className="muted">{t('allSettled')}</p>}
            {payments.map((p, i) => (
              <SettleRow
                key={i} payment={p} fromName={nameOf(p.fromId)} toName={nameOf(p.toId)} toUpi={upiOf(p.toId)}
                onUpiSave={(upiId) => updateGroup((g) => ({
                  ...g, members: g.members.map((m) => (m.id === p.toId ? { ...m, upiId } : m)),
                }))}
                onDone={(amountPaise) => updateGroup((g) => ({
                  ...g,
                  settlements: [...g.settlements, { id: uid(), fromId: p.fromId, toId: p.toId, amountPaise, createdAt: Date.now() }],
                }))}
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

      {tab === 'about' && (
        <main>
          <section className="card about-card">
            <img className="about-icon" src={APP_ICON} alt="RoomMate app icon" width="112" height="112" />
            <h2>RoomMate</h2>
            <p className="muted">Split Expenses · Version 1.0.0</p>
            <p>Roommates, doston aur family ke beech kharcha baantne ka
              simple app — group banao, kharcha add karo, dekho kaun
              kisko kitna dega, aur UPI se settle karo.</p>
            <p><strong>No ads · No limits · Bilkul free</strong></p>
          </section>
          <section className="card">
            <h3>{t('developedBy')}</h3>
            <div className="row"><span>👨‍💻 Developer</span><strong>Rakibul Islam (Rocky)</strong></div>
            <div className="row"><span>🐙 GitHub</span>
              <a href="https://github.com/iamrocky899-sketch/roommate" target="_blank" rel="noreferrer">
                iamrocky899-sketch/roommate
              </a>
            </div>
            <div className="row"><span>📜 License</span><strong>MIT — free &amp; open source</strong></div>
            <p className="muted">Ye app har koi free me use, badal aur baant sakta hai.
              Made with ❤️ in Assam, India.</p>
          </section>
        </main>
      )}

      <nav className="tabbar">
        <button className={tab === 'home' ? 'active' : ''} onClick={() => setTab('home')}>{t('home')}</button>
        <button className={tab === 'trip' ? 'active' : ''} onClick={() => setTab('trip')}>{t('trip')}</button>
        <button className="fab" onClick={() => setTab('add')} aria-label={t('addExpense')}>+</button>
        <button className={tab === 'activity' ? 'active' : ''} onClick={() => setTab('activity')}>{t('activity')}</button>
        <button className={tab === 'settle' ? 'active' : ''} onClick={() => setTab('settle')}>{t('settle')}</button>
      </nav>
    </div>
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
      <div className="logo">🏠</div>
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
        friendNames: friends.split(',').map((f) => f.trim()).filter(Boolean),
      })}>Group Banao</button>
      <p className="muted small">
        Data abhi isi phone/browser me save hota hai. Firebase login aur multi-phone sync jald aayega.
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
          friendNames: friends.split(',').map((f) => f.trim()).filter(Boolean),
        })}>Group Banao</button>
      </div>
    </section>
  );
}

function Members({ group, meId, balances, t, onAdd, onUpi }) {
  const [name, setName] = useState('');
  return (
    <section className="card">
      <h3>{t('membersTitle')}</h3>
      {group.members.map((m) => (
        <div className="row" key={m.id}>
          <span>
            {m.name}{m.id === meId ? ` (${t('you')})` : ''}
            <br />
            <input className="inline-input" placeholder="UPI ID (optional)" defaultValue={m.upiId}
              onBlur={(e) => onUpi(m.id, e.target.value.trim())} />
          </span>
          <strong className={(balances[m.id] ?? 0) >= 0 ? 'pos' : 'neg'}>
            {formatINR(balances[m.id] ?? 0)}
          </strong>
        </div>
      ))}
      <div className="row">
        <input placeholder={t('addMember')} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={!name.trim()} onClick={() => { onAdd(name.trim()); setName(''); }}>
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
        </span>
        <span>
          <strong>{formatINR(e.amountPaise)}</strong>{' '}
          <button className="ghost small" aria-label="Delete expense" onClick={onDelete}>✕</button>
        </span>
      </div>
      {open && (
        <div className="comments">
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
    const amountPaise = toPaise(amount);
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

function AddExpense({ members, meId, t, onSave }) {
  const [amount, setAmount] = useState('');
  const [desc, setDesc] = useState('');
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [payerId, setPayerId] = useState(meId);
  const [participants, setParticipants] = useState(members.map((m) => m.id));
  const [splitType, setSplitType] = useState('equal');
  const [custom, setCustom] = useState({});
  const [items, setItems] = useState([{ id: uid(), name: '', amount: '', memberIds: members.map((m) => m.id) }]);

  const toggle = (id) =>
    setParticipants((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const itemData = items
    .filter((it) => it.name.trim() && Number(it.amount) > 0)
    .map((it) => ({ name: it.name.trim(), amountPaise: toPaise(it.amount), memberIds: it.memberIds }));
  let itemResult = null;
  if (splitType === 'items' && itemData.length) {
    try { itemResult = splitItems(itemData); } catch { itemResult = null; }
  }
  const amountPaise = splitType === 'items'
    ? (itemResult?.totalPaise ?? 0)
    : (amount ? toPaise(amount) : 0);

  function buildShares() {
    if (splitType === 'treat') return [{ memberId: payerId, sharePaise: amountPaise }];
    if (splitType === 'items') return itemResult.shares;
    if (splitType === 'exact') {
      return splitExact(amountPaise,
        participants.map((id) => ({ memberId: id, sharePaise: toPaise(custom[id] || 0) })));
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

        {splitError && amountPaise > 0 && <p className="neg">{splitError}</p>}
        {ready && splitType === 'equal' && (
          <p className="muted">Har ek ka share: {formatINR(Math.round(amountPaise / participants.length))}</p>
        )}
        <button className="primary wide" disabled={!ready} onClick={() => onSave({
          id: uid(), desc: desc.trim(), category, payerId, amountPaise, splitType, shares,
          items: splitType === 'items' ? itemData : undefined,
          comments: [], createdAt: Date.now(),
        })}>{t('save')}</button>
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

function Activity({ group, nameOf, t }) {
  const events = [];
  for (const e of group.expenses) {
    events.push({ id: `e-${e.id}`, at: e.createdAt, icon: e.recurring ? '🔁' : '🧾',
      text: `${nameOf(e.payerId)} ne "${e.desc}" ke ${formatINR(e.amountPaise)} diye` });
    for (const c of e.comments ?? []) {
      events.push({ id: `c-${c.id}`, at: c.createdAt, icon: '💬',
        text: `${nameOf(c.authorId)} ne "${e.desc}" par comment kiya: ${c.text}` });
    }
  }
  for (const s of group.settlements) {
    events.push({ id: `s-${s.id}`, at: s.createdAt, icon: '✅',
      text: `${nameOf(s.fromId)} ne ${nameOf(s.toId)} ko ${formatINR(s.amountPaise)} settle kiye` });
  }
  for (const msg of group.chat ?? []) {
    events.push({ id: `m-${msg.id}`, at: msg.createdAt, icon: '💬',
      text: `${nameOf(msg.authorId)}: ${msg.text}` });
  }
  events.sort((a, b) => b.at - a.at);
  return (
    <main>
      <section className="card">
        <h3>{t('activity')}</h3>
        {events.length === 0 && <p className="muted">Abhi koi activity nahi.</p>}
        {events.slice(0, 50).map((ev) => (
          <div className="row" key={ev.id}>
            <span>{ev.icon} {ev.text}</span>
            <span className="muted small">{new Date(ev.at).toLocaleDateString('en-IN')}</span>
          </div>
        ))}
      </section>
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
  const [partial, setPartial] = useState('');
  const [showQr, setShowQr] = useState(false);
  const payAmount = partial ? Math.min(toPaise(partial), payment.amountPaise) : payment.amountPaise;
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
        <button className="ghost" onClick={() => onDone(payAmount)}>Paid mark karo</button>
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
