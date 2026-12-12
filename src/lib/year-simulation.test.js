// Deep 1-year simulation: one realistic group, Jan–Dec 2026, exercised
// the way the app uses the lib functions. Seeded RNG => repeatable.
// Run: npm test (this file is part of the suite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  splitEqual, splitExact, splitPercent, splitItems, computeBalances,
  simplifyDebts, expensesToCsv, amountInWords, formatINR, categoryTotals,
  computeAwards,
} from './money.js';
import {
  normalizeGroup, rentSummary, rentPending, applyRentPayment, foodSummary,
  archiveFoodPeriod, pendingDues, memberRemovalBlockers, memberName,
  applyRecurringToGroup, buildActivityEvents, groupToExcelHtml,
  groupToPdfHtml, makeBackup, parseBackup, emptyHousehold,
} from './household.js';
import { expenseForCloud, mergeReceiptsIntoGroup } from './receipts.js';
import { mergeGroups, groupDocForCloud, estimateDocBytes, GROUP_DOC_LIMIT_BYTES } from './cloud.js';

// Deterministic RNG (mulberry32).
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MONTHS = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);
const CATS = ['Khana', 'Grocery', 'Rent', 'Bijli', 'Travel', 'Other'];
const DESCS = ['Dinner', 'Vegetables', 'Cab ride', 'Milk & bread', 'Rice, dal "special"',
  'Movie <night>', 'Cleaning supplies', 'Tea & snacks', 'Bus pass', 'Fruits'];

function simulateYear() {
  const rand = rng(20261212);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  let seq = 0;
  const id = (p) => `${p}${++seq}`;

  const members = [
    { id: 'rocky', name: 'Rocky', upiId: 'rocky@upi', uid: 'uid-rocky' },
    { id: 'amit', name: 'Amit', upiId: 'amit@upi', uid: 'uid-amit' },
    { id: 'sana', name: 'Sana', upiId: '', uid: 'uid-sana' },
    { id: 'rohit', name: 'Rohit', upiId: '', uid: 'uid-rohit' },
    { id: 'priya', name: 'Priya', upiId: 'priya@upi', uid: 'uid-priya' },
    { id: 'deepak', name: 'Deepak', upiId: '', uid: 'uid-deepak' },
  ];
  let group = normalizeGroup({
    id: 'year-group', name: 'Our Room', type: 'Flat / Roommates', code: 'YEAR26',
    members, adminId: 'rocky', creatorId: 'rocky', creatorUid: 'uid-rocky',
    expenses: [], settlements: [], chat: [],
    recurring: [
      { id: 'rec-elec', desc: 'Electricity bill', category: 'Bijli', payerId: 'rocky',
        amountPaise: 180000, dayOfMonth: 5, participantIds: members.map((m) => m.id), lastAdded: '' },
      { id: 'rec-wifi', desc: 'WiFi bill', category: 'Other', payerId: 'amit',
        amountPaise: 99900, dayOfMonth: 10, participantIds: members.map((m) => m.id), lastAdded: '' },
    ],
    household: emptyHousehold(),
    updatedAt: Date.UTC(2026, 0, 1),
  }, 'rocky');
  group.household.food = { mode: 'fixed', dailyPaise: 12000, period: '2026-01', days: {}, contributions: [], archive: [] };

  const stats = { expensesBySplit: {}, settlements: 0, undos: 0, comments: 0, chat: 0,
    groceryConverted: 0, receipts: 0 };
  const expectedRentPending = {}; // memberId -> paise, tracked independently
  const monthlyChecks = [];

  const currentIds = () => group.members.map((m) => m.id);
  const subset = (min = 2) => {
    const ids = currentIds().filter(() => rand() < 0.75);
    while (ids.length < min) {
      const c = pick(currentIds());
      if (!ids.includes(c)) ids.push(c);
    }
    return ids;
  };

  function addExpense(monthIdx, splitType) {
    const payerId = pick(currentIds());
    const participants = subset();
    const amountPaise = int(8000, 450000) + int(0, 99); // odd paise on purpose
    let shares; let items;
    if (splitType === 'equal') shares = splitEqual(amountPaise, participants);
    else if (splitType === 'treat') shares = [{ memberId: payerId, sharePaise: amountPaise }];
    else if (splitType === 'exact') {
      const weights = participants.map(() => int(1, 10));
      const wSum = weights.reduce((a, b) => a + b, 0);
      let used = 0;
      const entries = participants.map((memberId, i) => {
        const sharePaise = i === participants.length - 1
          ? amountPaise - used : Math.floor((amountPaise * weights[i]) / wSum);
        used += sharePaise;
        return { memberId, sharePaise };
      });
      shares = splitExact(amountPaise, entries);
    } else if (splitType === 'percent') {
      let left = 100;
      const entries = participants.map((memberId, i) => {
        const percent = i === participants.length - 1 ? left : int(1, Math.max(1, left - (participants.length - i - 1)));
        left -= percent;
        return { memberId, percent };
      });
      shares = splitPercent(amountPaise, entries);
    } else { // items
      items = Array.from({ length: int(2, 4) }, (_, i) => ({
        name: `Item ${i + 1}`, amountPaise: int(5000, 90000), memberIds: subset(1),
      }));
      const r = splitItems(items);
      shares = r.shares;
      return pushExpense(monthIdx, payerId, r.totalPaise, shares, 'items', items);
    }
    return pushExpense(monthIdx, payerId, amountPaise, shares, splitType, items);
  }

  function pushExpense(monthIdx, payerId, amountPaise, shares, splitType, items) {
    const e = {
      id: id('e'), desc: pick(DESCS), category: pick(CATS), payerId, amountPaise,
      splitType, shares, comments: [],
      createdAt: Date.UTC(2026, monthIdx, int(1, 28), int(0, 23)),
    };
    if (items) e.items = items;
    if (rand() < 0.2) { e.hasReceipt = true; stats.receipts += 1; }
    if (rand() < 0.3) {
      const n = int(1, 2);
      for (let i = 0; i < n; i += 1) {
        e.comments.push({ id: id('c'), authorId: pick(currentIds()),
          text: pick(['Thanks!', 'I will settle on Friday', 'Receipt attached', 'Split looks right']),
          createdAt: e.createdAt + 3600000 });
        stats.comments += 1;
      }
    }
    stats.expensesBySplit[splitType] = (stats.expensesBySplit[splitType] ?? 0) + 1;
    group.expenses.push(e);
    return e;
  }

  for (let m = 0; m < 12; m += 1) {
    const period = MONTHS[m];

    // --- membership changes -------------------------------------------------
    if (m === 5) { // Kabir joins in June
      const kabir = { id: 'kabir', name: 'Kabir', upiId: 'kabir@upi', uid: 'uid-kabir' };
      group.members.push(kabir);
      group.recurring = group.recurring.map((r) => ({
        ...r, participantIds: [...new Set([...r.participantIds, 'kabir'])],
      }));
    }
    if (m === 9) { // Deepak leaves in October, after clearing everything
      const balances = computeBalances(currentIds(), group.expenses, group.settlements);
      if (balances.deepak !== 0) {
        group.settlements.push({
          id: id('s'), fromId: balances.deepak < 0 ? 'deepak' : 'rocky',
          toId: balances.deepak < 0 ? 'rocky' : 'deepak',
          amountPaise: Math.abs(balances.deepak), createdAt: Date.UTC(2026, m, 1),
        });
        stats.settlements += 1;
      }
      // Clear any rent/food dues of his first.
      group.household.rent = group.household.rent.map((e) => (
        e.memberId === 'deepak' && rentPending(e) > 0
          ? applyRentPayment(e, rentPending(e)) : e));
      expectedRentPending.deepak = 0;
      const foodDue = pendingDues(group).filter((d) => d.memberId === 'deepak' && d.kind === 'food');
      for (const d of foodDue) {
        group.household.food.contributions.push({
          id: id('f'), memberId: 'deepak', amountPaise: d.amountPaise,
          period: d.period, note: 'final food', createdAt: Date.UTC(2026, m, 1),
        });
      }
      const bal2 = computeBalances(currentIds(), group.expenses, group.settlements);
      assert.deepEqual(memberRemovalBlockers(group, 'deepak', bal2), [],
        'Deepak must have no blockers before removal');
      group.formerMembers = { ...group.formerMembers, deepak: 'Deepak' };
      group.members = group.members.filter((x) => x.id !== 'deepak');
      group.recurring = group.recurring.map((r) => ({
        ...r, participantIds: r.participantIds.filter((x) => x !== 'deepak'),
      }));
    }

    // --- recurring: app opened on the 6th and again on the 12th;
    // March is skipped entirely (catch-up must fire it in April).
    if (m !== 2) {
      group = applyRecurringToGroup(group, new Date(2026, m, 6));
      group = applyRecurringToGroup(group, new Date(2026, m, 12));
      group = applyRecurringToGroup(group, new Date(2026, m, 12)); // duplicate open
    }

    // --- expenses: ~45/month, all split types ------------------------------
    const splitCycle = ['equal', 'equal', 'exact', 'equal', 'percent', 'items', 'equal', 'treat'];
    for (let i = 0; i < 45; i += 1) addExpense(m, splitCycle[i % splitCycle.length]);

    // --- grocery: 12 items, 8 bought -> converted to expense ---------------
    for (let i = 0; i < 12; i += 1) {
      const item = { id: id('g'), name: pick(['Flour', 'Milk', 'Vegetables', 'Rice', 'Oil', 'Eggs']),
        qty: `${int(1, 5)} kg`, addedBy: pick(currentIds()), done: false,
        boughtBy: null, expenseAdded: false, createdAt: Date.UTC(2026, m, int(1, 28)) };
      if (i < 8) {
        item.done = true;
        item.boughtBy = pick(currentIds());
        item.expenseAdded = true;
        const amountPaise = int(15000, 120000);
        group.expenses.push({
          id: id('e'), desc: item.name, category: 'Grocery', payerId: item.boughtBy,
          amountPaise, splitType: 'equal',
          shares: splitEqual(amountPaise, currentIds()), comments: [],
          createdAt: item.createdAt + 86400000,
        });
        stats.expensesBySplit.equal += 1;
        stats.groceryConverted += 1;
      }
      group.household.grocery.push(item);
    }
    group.household.grocery = group.household.grocery.filter((x) => !x.done); // clear ticked

    // --- rent ledger ---------------------------------------------------------
    for (const memberId of currentIds()) {
      const entry = { id: id('r'), memberId, period, amountPaise: 400000,
        paidPaise: 0, dueDay: 5, createdAt: Date.UTC(2026, m, 1) };
      group.household.rent.push(entry);
      expectedRentPending[memberId] = (expectedRentPending[memberId] ?? 0) + 400000;
      const roll = rand();
      let pay = 400000;
      if (roll < 0.15) pay = 200000; // partial, rest stays pending
      else if (roll < 0.2) pay = 0; // late / unpaid this month
      if (pay > 0) {
        const idx = group.household.rent.findIndex((e) => e.id === entry.id);
        group.household.rent[idx] = applyRentPayment(entry, pay);
        expectedRentPending[memberId] -= pay;
      }
      // Sometimes clear an old pending rent.
      if (rand() < 0.3) {
        const old = group.household.rent.find((e) => e.memberId === memberId && rentPending(e) > 0);
        if (old) {
          const amt = rentPending(old);
          group.household.rent = group.household.rent.map((e) => (e.id === old.id
            ? applyRentPayment(e, amt) : e));
          expectedRentPending[memberId] -= amt;
        }
      }
    }

    // --- food: fixed daily, archive previous month on transition -----------
    if (m > 0) {
      group.household.food = { ...archiveFoodPeriod(group.household.food), period };
    }
    const days = {};
    for (const memberId of currentIds()) days[memberId] = int(24, 30);
    group.household.food.days = days;
    for (const memberId of currentIds()) {
      const expected = 12000 * days[memberId];
      // Sana underpays February by ₹600, clears it in March (tagged Feb).
      let pay = expected;
      if (memberId === 'sana' && period === '2026-02') pay = expected - 60000;
      const half = Math.floor(pay / 2);
      group.household.food.contributions.push(
        { id: id('f'), memberId, amountPaise: half, period, note: '', createdAt: Date.UTC(2026, m, 10) },
        { id: id('f'), memberId, amountPaise: pay - half, period, note: '', createdAt: Date.UTC(2026, m, 24) },
      );
      if (memberId === 'sana' && period === '2026-03') {
        group.household.food.contributions.push({
          id: id('f'), memberId, amountPaise: 60000, period: '2026-02',
          note: 'Feb balance', createdAt: Date.UTC(2026, m, 5),
        });
      }
    }

    // --- trip chat ------------------------------------------------------------
    for (let i = 0; i < 15; i += 1) {
      group.chat.push({ id: id('m'), authorId: pick(currentIds()),
        text: pick(['Dinner at 9?', 'I bought milk', 'Rent reminder please', 'Movie tonight?']),
        createdAt: Date.UTC(2026, m, int(1, 28), int(0, 23)) });
      stats.chat += 1;
    }

    // --- month-end settlements: partial/full, one undo in May ----------------
    const balances = computeBalances(currentIds(), group.expenses, group.settlements);
    const payments = simplifyDebts(balances);
    payments.forEach((p, i) => {
      if (i % 4 === 3) return; // leave some for next month
      const amountPaise = i % 4 === 2 ? Math.floor(p.amountPaise / 2) : p.amountPaise;
      if (amountPaise <= 0) return;
      group.settlements.push({ id: id('s'), fromId: p.fromId, toId: p.toId,
        amountPaise, createdAt: Date.UTC(2026, m, 28) });
      stats.settlements += 1;
    });
    if (m === 4 && group.settlements.length) { // undo last settlement
      const before = computeBalances(currentIds(), group.expenses, group.settlements);
      const last = group.settlements[group.settlements.length - 1];
      group.settlements = group.settlements.slice(0, -1);
      const after = computeBalances(currentIds(), group.expenses, group.settlements);
      assert.equal(after[last.fromId], before[last.fromId] - last.amountPaise);
      assert.equal(after[last.toId], before[last.toId] + last.amountPaise);
      stats.undos += 1;
    }

    group.updatedAt = Date.UTC(2026, m, 28);
    group = normalizeGroup(group, 'rocky');

    // --- monthly invariants ---------------------------------------------------
    const knownIds = new Set([...currentIds(), ...Object.keys(group.formerMembers)]);
    for (const e of group.expenses) {
      assert.equal(e.shares.reduce((a, s) => a + s.sharePaise, 0), e.amountPaise,
        `${period}: shares must sum to total (${e.id})`);
      assert.ok(knownIds.has(e.payerId), `${period}: payer known`);
      for (const s of e.shares) assert.ok(knownIds.has(s.memberId), `${period}: share member known`);
    }
    assert.equal(new Set(group.expenses.map((e) => e.id)).size, group.expenses.length,
      `${period}: expense ids unique`);
    const bal = computeBalances(currentIds(), group.expenses, group.settlements);
    assert.equal(Object.values(bal).reduce((a, b) => a + b, 0), 0, `${period}: balances sum zero`);
    const cleared = computeBalances(currentIds(), group.expenses,
      [...group.settlements, ...simplifyDebts(bal)]);
    for (const [mid, v] of Object.entries(cleared)) {
      assert.equal(v, 0, `${period}: debt simplification clears ${mid}`);
    }
    const rentSum = rentSummary(group.household.rent);
    for (const memberId of knownIds) {
      assert.equal(rentSum[memberId]?.pending ?? 0, expectedRentPending[memberId] ?? 0,
        `${period}: rent pending for ${memberId}`);
    }
    const recThisYear = group.expenses.filter((e) => e.recurring);
    const expectedRecurring = m === 2 ? 4 : (m + 1) * 2; // March not opened yet in March
    assert.equal(recThisYear.length, expectedRecurring,
      `${period}: recurring fired exactly once per month`);
    assert.equal(new Set(recThisYear.map((e) => e.id)).size, recThisYear.length,
      `${period}: no duplicate recurring`);
    monthlyChecks.push({ period, expenses: group.expenses.length,
      balanceSum: 0, dues: pendingDues(group).length });
  }

  return { group, stats, monthlyChecks, expectedRentPending };
}

test('1-year simulation: 6 members, join + removal, all features, invariants monthly', (t) => {
  const { group, stats, monthlyChecks } = simulateYear();
  assert.equal(monthlyChecks.length, 12);
  assert.equal(group.members.length, 6); // 6 + Kabir - Deepak
  assert.ok(group.members.some((m) => m.id === 'kabir'));
  assert.equal(memberName(group, 'deepak'), 'Deepak'); // former member name kept
  for (const type of ['equal', 'exact', 'percent', 'items', 'treat']) {
    assert.ok(stats.expensesBySplit[type] > 40, `split type ${type} exercised: ${stats.expensesBySplit[type]}`);
  }
  assert.ok(group.expenses.length > 600, `year expenses: ${group.expenses.length}`);
  assert.equal(group.expenses.filter((e) => e.recurring).length, 24, '12 months x 2 recurring');
  assert.equal(group.household.rent.length, 6 * 5 + 7 * 4 + 6 * 3, 'rent entries Jan-Dec');
  assert.ok(stats.groceryConverted === 96 && stats.chat === 180 && stats.undos === 1);
  // Sana's February food deficit was cleared by her March payment tagged Feb:
  // no food due for sana/2026-02 remains, archived periods are tracked.
  assert.ok(!pendingDues(group).some((d) => d.kind === 'food' && d.memberId === 'sana' && d.period === '2026-02'));
  assert.equal(group.household.food.archive.length, 11);
  const awards = computeAwards(group.expenses);
  assert.ok(awards.topPayer && awards.biggestBill);
  assert.ok(categoryTotals(group.expenses).length >= 5);
  t.diagnostic(`expenses=${group.expenses.length} settlements=${group.settlements.length} `
    + `comments=${stats.comments} chat=${stats.chat} receipts=${stats.receipts} `
    + `rent=${group.household.rent.length} foodContrib=${group.household.food.contributions.length}`);
});

test('1-year data: backup round-trip, exports, sizes, performance', (t) => {
  const { group } = simulateYear();
  const state = { me: { id: 'rocky', name: 'Rocky', upiId: 'rocky@upi' }, lang: 'english',
    groups: [group], activeGroupId: group.id,
    settings: { appearance: 'dark', sound: false, email: '', notifDismissed: true,
      notif: { expenses: true, settlements: true, groups: true, reminders: true } } };

  // Backup export -> import must be identical (canonical normalized form).
  const restored = parseBackup(makeBackup(state));
  assert.deepEqual(restored.groups[0], normalizeGroup(group, 'rocky'));
  assert.equal(restored.activeGroupId, group.id);

  // CSV / Excel / PDF generation with a year of data + escaping.
  const nameOf = (mid) => memberName(group, mid);
  const csv = expensesToCsv(group.expenses, nameOf);
  assert.equal(csv.split('\n').length, group.expenses.length + 1);
  assert.ok(csv.includes('"Rice, dal ""special"""') || !csv.includes('Rice, dal "special",'),
    'CSV quotes commas/quotes in descriptions');
  const balances = computeBalances(group.members.map((m) => m.id), group.expenses, group.settlements);
  const excel = groupToExcelHtml(group, balances, nameOf, formatINR);
  assert.ok(!excel.includes('Movie <night>'), 'Excel escapes HTML in descriptions');
  assert.ok(excel.includes('Movie &lt;night&gt;'));
  const pdf = groupToPdfHtml(group, balances, simplifyDebts(balances), nameOf, formatINR, '31 Dec 2026');
  assert.ok(!pdf.includes('Movie <night>'), 'PDF escapes HTML in descriptions');
  assert.ok(pdf.includes('Who pays whom') && pdf.includes('Rakibul Islam (Rocky)'));

  // Activity timeline: complete, sorted, no double-escaped text.
  const events = buildActivityEvents([group]);
  assert.ok(events.length > 900, `activity events: ${events.length}`);
  for (let i = 1; i < events.length; i += 1) assert.ok(events[i - 1].at >= events[i].at);
  assert.ok(!events.some((e) => e.text.includes('&amp;') || e.text.includes('&lt;')),
    'activity text must not be pre-escaped');

  // Sizes: localStorage (slim, receipts in cloud) and Firestore group doc.
  const slim = { ...state, groups: [{ ...group,
    expenses: group.expenses.map((e) => expenseForCloud(e)) }] };
  const localBytes = new TextEncoder().encode(JSON.stringify(slim)).length;
  const docBytes = estimateDocBytes(groupDocForCloud(group, 'uid-rocky'));
  const receiptCount = group.expenses.filter((e) => e.hasReceipt).length;
  t.diagnostic(`localStorage slim=${(localBytes / 1024).toFixed(0)}KB `
    + `firestoreDoc=${(docBytes / 1024).toFixed(0)}KB limit=${GROUP_DOC_LIMIT_BYTES / 1024}KB `
    + `receipts=${receiptCount} (~${(receiptCount * 90 / 1024).toFixed(1)}MB if all photos cached locally)`);
  assert.ok(localBytes < 1024 * 1024, 'slim localStorage well under 5MB quota');
  assert.ok(docBytes < GROUP_DOC_LIMIT_BYTES, 'Firestore doc under 1MB after 1 year');
  // Group doc must never carry receipt photos.
  assert.ok(groupDocForCloud(group, 'uid-rocky').expenses.every((e) => !('receipt' in e)));

  // Performance: balances + debts + activity over year data.
  const start = performance.now();
  for (let i = 0; i < 50; i += 1) {
    const b = computeBalances(group.members.map((m) => m.id), group.expenses, group.settlements);
    simplifyDebts(b);
    buildActivityEvents([group]);
    pendingDues(group);
  }
  const ms = performance.now() - start;
  t.diagnostic(`50x balances+debts+activity+dues = ${ms.toFixed(0)}ms`);
  assert.ok(ms < 5000, `performance ok (${ms.toFixed(0)}ms for 50 rounds)`);
});

test('recurring catch-up: missed months, Dec->Jan, no duplicates, removed payer', () => {
  const base = normalizeGroup({
    id: 'g', name: 'G', members: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    expenses: [], settlements: [], chat: [],
    recurring: [{ id: 'r1', desc: 'Rent share', category: 'Rent', payerId: 'a',
      amountPaise: 100000, dayOfMonth: 5, participantIds: ['a', 'b'], lastAdded: '2026-10' }],
  }, 'a');
  // App not opened Nov/Dec; opened 3 Jan 2027 (before day 5): Nov+Dec catch up, Jan waits.
  let g = applyRecurringToGroup(base, new Date(2027, 0, 3));
  assert.deepEqual(g.expenses.map((e) => e.id), ['rec-r1-2026-11', 'rec-r1-2026-12']);
  assert.equal(new Date(g.expenses[0].createdAt).getMonth(), 10, 'expense dated in its own month');
  // Opened again 6 Jan: January fires; reopening adds nothing.
  g = applyRecurringToGroup(g, new Date(2027, 0, 6));
  g = applyRecurringToGroup(g, new Date(2027, 0, 20));
  assert.deepEqual(g.expenses.map((e) => e.id),
    ['rec-r1-2026-11', 'rec-r1-2026-12', 'rec-r1-2027-01']);
  assert.equal(g.recurring[0].lastAdded, '2027-01');
  // Payer removed: does not fire, does not advance lastAdded.
  const noPayer = { ...g, members: g.members.filter((m) => m.id !== 'a') };
  const g2 = applyRecurringToGroup(noPayer, new Date(2027, 1, 6));
  assert.equal(g2.expenses.length, 3);
  assert.equal(g2.recurring[0].lastAdded, '2027-01');
});

test('food deficit survives month change (archive), removal blockers include dues', () => {
  let food = { mode: 'fixed', dailyPaise: 10000, period: '2026-11',
    days: { a: 30, b: 30 }, contributions: [
      { id: 'f1', memberId: 'a', amountPaise: 300000, period: '2026-11', createdAt: 1 },
      { id: 'f2', memberId: 'b', amountPaise: 100000, period: '2026-11', createdAt: 2 },
    ], archive: [] };
  food = { ...archiveFoodPeriod(food), period: '2026-12', days: { a: 0, b: 0 } };
  const group = normalizeGroup({
    id: 'g', name: 'G', members: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    expenses: [], settlements: [], chat: [], recurring: [],
    household: { rent: [{ id: 'r1', memberId: 'b', period: '2026-11', amountPaise: 400000, paidPaise: 0, dueDay: 5 }],
      grocery: [], food },
  }, 'a');
  const dues = pendingDues(group);
  assert.ok(dues.some((d) => d.kind === 'food' && d.memberId === 'b'
    && d.period === '2026-11' && d.amountPaise === 200000), 'Nov food deficit still due in Dec');
  const blockers = memberRemovalBlockers(group, 'b', { a: 0, b: 0 });
  assert.deepEqual(blockers.map((x) => x.kind).sort(), ['food', 'rent'],
    'member with rent/food dues cannot be removed');
  assert.deepEqual(memberRemovalBlockers(group, 'a', { a: 0, b: 0 }), []);
  const rows = foodSummary(group.household.food, ['a', 'b'],
    group.household.food.archive[0]);
  assert.equal(rows.b.balance, -200000);
});

test('cloud merge with year data: newer/older, receipts, creator fields', () => {
  const { group } = simulateYear();
  const local = { ...group, updatedAt: 2000,
    expenses: group.expenses.map((e, i) => (i === 0
      ? { ...e, receipt: 'data:image/jpeg;base64,LOCAL', hasReceipt: true } : e)) };
  // Older remote must not overwrite local.
  const older = { ...group, name: 'Old name', updatedAt: 1000 };
  assert.equal(mergeGroups([local], [older])[0].name, group.name);
  // Newer remote wins, local receipt photo + creator fields preserved.
  const newer = { ...group, name: 'Renamed', updatedAt: 3000, creatorId: null, creatorUid: null,
    expenses: group.expenses.map((e) => expenseForCloud(e)) };
  const merged = mergeGroups([local], [newer])[0];
  assert.equal(merged.name, 'Renamed');
  assert.equal(merged.creatorId, 'rocky');
  assert.equal(merged.creatorUid, 'uid-rocky');
  assert.equal(merged.expenses[0].receipt, 'data:image/jpeg;base64,LOCAL');
  // Receipt subcollection merge fills photos for other members.
  const withPhoto = mergeReceiptsIntoGroup(merged, { [merged.expenses[1].id]: 'data:image/jpeg;base64,REMOTE' });
  assert.equal(withPhoto.expenses[1].receipt, 'data:image/jpeg;base64,REMOTE');
  assert.equal(withPhoto.expenses[1].hasReceipt, true);
});

test('amountInWords spot checks incl. year-scale amounts', () => {
  assert.equal(amountInWords(25000), 'Rupees Two Hundred Fifty Only');
  assert.equal(amountInWords(4800000), 'Rupees Forty Eight Thousand Only'); // year rent/member
  assert.equal(amountInWords(12345678),
    'Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Paise Seventy Eight Only');
  assert.equal(amountInWords(1000000000), 'Rupees One Crore Only');
});
