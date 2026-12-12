import { useEffect, useMemo, useState } from 'react';
import {
  toPaise,
  formatINR,
  splitEqual,
  splitExact,
  splitPercent,
  categoryTotals,
  expensesToCsv,
  computeBalances,
  simplifyDebts,
  upiLink,
  inviteCode,
} from './lib/money.js';

const STORAGE_KEY = 'roommate-v1';
const CATEGORIES = ['Khana', 'Grocery', 'Rent', 'Bijli', 'Travel', 'Other'];
const GROUP_TYPES = ['Flat / Roommates', 'Trip', 'Couple', 'Family', 'Office', 'Other'];

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    /* fresh start */
  }
  return null;
}

export default function App() {
  const [state, setState] = useState(
    () =>
      loadState() ?? {
        me: null, // { id, name, upiId }
        group: null, // { id, name, type, code }
        members: [], // { id, name, upiId }
        expenses: [], // { id, desc, category, payerId, amountPaise, shares, createdAt }
        settlements: [], // { id, fromId, toId, amountPaise, createdAt }
      },
  );
  const [tab, setTab] = useState('home');

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }, [state]);

  const memberIds = state.members.map((m) => m.id);
  const balances = useMemo(
    () => computeBalances(memberIds, state.expenses, state.settlements),
    [state],
  );
  const payments = useMemo(() => simplifyDebts(balances), [balances]);
  const nameOf = (id) => state.members.find((m) => m.id === id)?.name ?? '—';
  const upiOf = (id) => state.members.find((m) => m.id === id)?.upiId ?? '';

  if (!state.me || !state.group) {
    return (
      <Onboarding
        onDone={({ myName, myUpi, groupName, groupType, friendNames }) => {
          const me = { id: uid(), name: myName, upiId: myUpi };
          const friends = friendNames.map((name) => ({ id: uid(), name, upiId: '' }));
          setState({
            me,
            group: { id: uid(), name: groupName, type: groupType, code: inviteCode() },
            members: [me, ...friends],
            expenses: [],
            settlements: [],
          });
        }}
      />
    );
  }

  const myBalance = balances[state.me.id] ?? 0;

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>{state.group.name}</h1>
          <p>
            {state.group.type} · Invite code <strong>{state.group.code}</strong>
          </p>
        </div>
        <button
          className="ghost"
          onClick={() => {
            const text = `RoomMate group "${state.group.name}" join karo, code: ${state.group.code}`;
            window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
          }}
        >
          Invite
        </button>
      </header>

      {tab === 'home' && (
        <main>
          <section className={`balance-card ${myBalance >= 0 ? 'positive' : 'negative'}`}>
            <p>{myBalance >= 0 ? 'Tumhe milna hai' : 'Tumhe dena hai'}</p>
            <h2>{formatINR(Math.abs(myBalance))}</h2>
            <p className="muted">
              {state.members.length} members · {state.expenses.length} kharche
            </p>
          </section>

          <section className="card">
            <h3>Kaun kisko dega</h3>
            {payments.length === 0 ? (
              <p className="muted">Sab settle hai. 🎉</p>
            ) : (
              payments.map((p, i) => (
                <div className="row" key={i}>
                  <span>
                    <strong>{nameOf(p.fromId)}</strong> → <strong>{nameOf(p.toId)}</strong>
                  </span>
                  <strong>{formatINR(p.amountPaise)}</strong>
                </div>
              ))
            )}
            {payments.length > 0 && (
              <button className="primary wide" onClick={() => setTab('settle')}>
                Settle Karo
              </button>
            )}
          </section>

          <section className="card">
            <h3>Recent kharche</h3>
            {state.expenses.length === 0 && (
              <p className="muted">Abhi koi kharcha nahi. Neeche + dabakar pehla add karo.</p>
            )}
            {[...state.expenses].reverse().slice(0, 10).map((e) => (
              <div className="row" key={e.id}>
                <span>
                  {e.desc} <span className="muted">· {e.category} · {nameOf(e.payerId)} ne diya</span>
                </span>
                <span>
                  <strong>{formatINR(e.amountPaise)}</strong>{' '}
                  <button
                    className="ghost small"
                    aria-label="Delete expense"
                    onClick={() =>
                      setState((s) => ({ ...s, expenses: s.expenses.filter((x) => x.id !== e.id) }))
                    }
                  >
                    ✕
                  </button>
                </span>
              </div>
            ))}
          </section>

          {state.expenses.length > 0 && (
            <section className="card">
              <h3>Category-wise kharcha</h3>
              {categoryTotals(state.expenses).map((c) => (
                <div className="row" key={c.category}>
                  <span>{c.category}</span>
                  <strong>{formatINR(c.totalPaise)}</strong>
                </div>
              ))}
              <button
                className="ghost wide"
                onClick={() => {
                  const blob = new Blob([expensesToCsv(state.expenses, nameOf)], {
                    type: 'text/csv',
                  });
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(blob);
                  a.download = 'roommate-kharcha.csv';
                  a.click();
                  URL.revokeObjectURL(a.href);
                }}
              >
                CSV Export Karo
              </button>
            </section>
          )}

          <Members
            state={state}
            balances={balances}
            onAdd={(name) =>
              setState((s) => ({ ...s, members: [...s.members, { id: uid(), name, upiId: '' }] }))
            }
            onUpi={(id, upiId) =>
              setState((s) => ({
                ...s,
                members: s.members.map((m) => (m.id === id ? { ...m, upiId } : m)),
              }))
            }
          />
        </main>
      )}

      {tab === 'add' && (
        <AddExpense
          members={state.members}
          meId={state.me.id}
          onSave={(expense) => {
            setState((s) => ({ ...s, expenses: [...s.expenses, expense] }));
            setTab('home');
          }}
        />
      )}

      {tab === 'settle' && (
        <main>
          <section className="card">
            <h3>Settle up</h3>
            {payments.length === 0 && <p className="muted">Sab settle hai. 🎉</p>}
            {payments.map((p, i) => (
              <SettleRow
                key={i}
                payment={p}
                fromName={nameOf(p.fromId)}
                toName={nameOf(p.toId)}
                toUpi={upiOf(p.toId)}
                onUpiSave={(upiId) =>
                  setState((s) => ({
                    ...s,
                    members: s.members.map((m) => (m.id === p.toId ? { ...m, upiId } : m)),
                  }))
                }
                onDone={(amountPaise) =>
                  setState((s) => ({
                    ...s,
                    settlements: [
                      ...s.settlements,
                      { id: uid(), fromId: p.fromId, toId: p.toId, amountPaise, createdAt: Date.now() },
                    ],
                  }))
                }
              />
            ))}
          </section>
          {state.settlements.length > 0 && (
            <section className="card">
              <h3>Settle history</h3>
              {[...state.settlements].reverse().map((st) => (
                <div className="row" key={st.id}>
                  <span>
                    {nameOf(st.fromId)} → {nameOf(st.toId)}
                  </span>
                  <span>
                    <strong>{formatINR(st.amountPaise)}</strong>{' '}
                    <button
                      className="ghost small"
                      onClick={() =>
                        setState((s) => ({
                          ...s,
                          settlements: s.settlements.filter((x) => x.id !== st.id),
                        }))
                      }
                    >
                      Undo
                    </button>
                  </span>
                </div>
              ))}
            </section>
          )}
        </main>
      )}

      <nav className="tabbar">
        <button className={tab === 'home' ? 'active' : ''} onClick={() => setTab('home')}>
          Home
        </button>
        <button className="fab" onClick={() => setTab('add')} aria-label="Kharcha add karo">
          +
        </button>
        <button className={tab === 'settle' ? 'active' : ''} onClick={() => setTab('settle')}>
          Settle
        </button>
      </nav>
    </div>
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

      <label>
        Tumhara naam
        <input value={myName} onChange={(e) => setMyName(e.target.value)} placeholder="Rocky" />
      </label>
      <label>
        Tumhari UPI ID (optional)
        <input value={myUpi} onChange={(e) => setMyUpi(e.target.value)} placeholder="rocky@okaxis" />
      </label>
      <label>
        Group ka naam
        <input
          value={groupName}
          onChange={(e) => setGroupName(e.target.value)}
          placeholder="Hamara Room"
        />
      </label>
      <label>
        Group type
        <select value={groupType} onChange={(e) => setGroupType(e.target.value)}>
          {GROUP_TYPES.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <label>
        Doston ke naam (comma se alag karo, app na ho tab bhi chalega)
        <input
          value={friends}
          onChange={(e) => setFriends(e.target.value)}
          placeholder="Amit, Sana, Rahul"
        />
      </label>

      <button
        className="primary wide"
        disabled={!ready}
        onClick={() =>
          onDone({
            myName: myName.trim(),
            myUpi: myUpi.trim(),
            groupName: groupName.trim(),
            groupType,
            friendNames: friends.split(',').map((f) => f.trim()).filter(Boolean),
          })
        }
      >
        Group Banao
      </button>
      <p className="muted small">
        Ye pehla version hai — data abhi isi phone/browser me save hota hai. Firebase login aur
        multi-phone sync agle module me aayega.
      </p>
    </div>
  );
}

function Members({ state, balances, onAdd, onUpi }) {
  const [name, setName] = useState('');
  return (
    <section className="card">
      <h3>Members</h3>
      {state.members.map((m) => (
        <div className="row" key={m.id}>
          <span>
            {m.name}
            {m.id === state.me.id ? ' (tum)' : ''}
            <br />
            <input
              className="inline-input"
              placeholder="UPI ID (optional)"
              defaultValue={m.upiId}
              onBlur={(e) => onUpi(m.id, e.target.value.trim())}
            />
          </span>
          <strong className={(balances[m.id] ?? 0) >= 0 ? 'pos' : 'neg'}>
            {formatINR(balances[m.id] ?? 0)}
          </strong>
        </div>
      ))}
      <div className="row">
        <input
          placeholder="Naya member naam se add karo"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          className="primary"
          disabled={!name.trim()}
          onClick={() => {
            onAdd(name.trim());
            setName('');
          }}
        >
          Add
        </button>
      </div>
    </section>
  );
}

function AddExpense({ members, meId, onSave }) {
  const [amount, setAmount] = useState('');
  const [desc, setDesc] = useState('');
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [payerId, setPayerId] = useState(meId);
  const [participants, setParticipants] = useState(members.map((m) => m.id));
  const [splitType, setSplitType] = useState('equal'); // equal | exact | percent | treat
  const [custom, setCustom] = useState({}); // memberId -> typed value (₹ or %)

  const amountPaise = amount ? toPaise(amount) : 0;

  const toggle = (id) =>
    setParticipants((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  function buildShares() {
    if (splitType === 'treat') return [{ memberId: payerId, sharePaise: amountPaise }];
    if (splitType === 'exact') {
      return splitExact(
        amountPaise,
        participants.map((id) => ({ memberId: id, sharePaise: toPaise(custom[id] || 0) })),
      );
    }
    if (splitType === 'percent') {
      return splitPercent(
        amountPaise,
        participants.map((id) => ({ memberId: id, percent: Number(custom[id] || 0) })),
      );
    }
    return splitEqual(amountPaise, participants);
  }

  let shares = null;
  let splitError = '';
  if (amountPaise > 0 && participants.length > 0) {
    try {
      shares = buildShares();
    } catch (e) {
      splitError =
        splitType === 'exact'
          ? `Exact shares ka total ${formatINR(amountPaise)} hona chahiye`
          : 'Percentages ka total 100 hona chahiye';
    }
  }
  const ready = amountPaise > 0 && desc.trim() && participants.length > 0 && shares;

  return (
    <main>
      <section className="card">
        <h3>Kharcha add karo</h3>
        <label className="amount-label">
          ₹
          <input
            className="amount-input"
            inputMode="decimal"
            placeholder="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))}
            autoFocus
          />
        </label>
        <label>
          Kis cheez ka kharcha?
          <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Dinner, sabzi, cab…" />
        </label>
        <div className="chips">
          {CATEGORIES.map((c) => (
            <button key={c} className={category === c ? 'chip active' : 'chip'} onClick={() => setCategory(c)}>
              {c}
            </button>
          ))}
        </div>
        <label>
          Kisne diya?
          <select value={payerId} onChange={(e) => setPayerId(e.target.value)}>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>

        <p className="muted">Split kaise karna hai?</p>
        <div className="chips">
          {[
            ['equal', 'Equal'],
            ['exact', 'Exact ₹'],
            ['percent', 'Percentage %'],
            ['treat', 'My Treat 🎉'],
          ].map(([type, label]) => (
            <button
              key={type}
              className={splitType === type ? 'chip active' : 'chip'}
              onClick={() => setSplitType(type)}
            >
              {label}
            </button>
          ))}
        </div>

        {splitType === 'treat' ? (
          <p className="muted">Ye kharcha dene wale ki treat hai — koi share nahi dega.</p>
        ) : (
          <>
            <p className="muted">Kaun-kaun share karega?</p>
            <div className="chips">
              {members.map((m) => (
                <button
                  key={m.id}
                  className={participants.includes(m.id) ? 'chip active' : 'chip'}
                  onClick={() => toggle(m.id)}
                >
                  {m.name}
                </button>
              ))}
            </div>
            {(splitType === 'exact' || splitType === 'percent') &&
              participants.map((id) => (
                <div className="row" key={id}>
                  <span>{members.find((m) => m.id === id)?.name}</span>
                  <input
                    className="inline-input narrow"
                    inputMode="decimal"
                    placeholder={splitType === 'exact' ? '₹ amount' : '% percent'}
                    value={custom[id] ?? ''}
                    onChange={(e) =>
                      setCustom((c) => ({ ...c, [id]: e.target.value.replace(/[^0-9.]/g, '') }))
                    }
                  />
                </div>
              ))}
          </>
        )}

        {splitError && amountPaise > 0 && <p className="neg">{splitError}</p>}
        {ready && splitType === 'equal' && (
          <p className="muted">
            Har ek ka share: {formatINR(Math.round(amountPaise / participants.length))}
          </p>
        )}
        <button
          className="primary wide"
          disabled={!ready}
          onClick={() =>
            onSave({
              id: uid(),
              desc: desc.trim(),
              category,
              payerId,
              amountPaise,
              splitType,
              shares,
              createdAt: Date.now(),
            })
          }
        >
          Save Karo
        </button>
      </section>
    </main>
  );
}

function SettleRow({ payment, fromName, toName, toUpi, onUpiSave, onDone }) {
  const [upi, setUpi] = useState(toUpi);
  const [partial, setPartial] = useState('');
  const payAmount = partial ? Math.min(toPaise(partial), payment.amountPaise) : payment.amountPaise;

  return (
    <div className="settle-row">
      <div className="row">
        <span>
          <strong>{fromName}</strong> → <strong>{toName}</strong>
        </span>
        <strong>{formatINR(payment.amountPaise)}</strong>
      </div>
      <div className="row">
        <input
          placeholder={`${toName} ki UPI ID`}
          value={upi}
          onChange={(e) => setUpi(e.target.value)}
          onBlur={() => onUpiSave(upi.trim())}
        />
        <input
          placeholder="Partial ₹ (optional)"
          inputMode="decimal"
          value={partial}
          onChange={(e) => setPartial(e.target.value.replace(/[^0-9.]/g, ''))}
        />
      </div>
      <div className="row">
        <a
          className={`primary button-link ${upi.trim() ? '' : 'disabled'}`}
          href={
            upi.trim()
              ? upiLink({ upiId: upi.trim(), name: toName, amountPaise: payAmount })
              : undefined
          }
        >
          UPI se {formatINR(payAmount)} bhejo
        </a>
        <button className="ghost" onClick={() => onDone(payAmount)}>
          Paid mark karo
        </button>
      </div>
    </div>
  );
}
