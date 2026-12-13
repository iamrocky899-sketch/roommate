import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toPaise,
  formatINR,
  splitEqual,
  splitExact,
  splitPercent,
  computeBalances,
  simplifyDebts,
  upiLink,
} from './money.js';

test('toPaise and formatINR use Indian grouping', () => {
  assert.equal(toPaise('1250.50'), 125050);
  assert.equal(formatINR(12500000), '₹1,25,000');
  assert.equal(formatINR(125050), '₹1,250.50');
  assert.equal(formatINR(-50000), '-₹500');
});

test('splitEqual shares always add up to the total', () => {
  const shares = splitEqual(10000, ['a', 'b', 'c']); // ₹100 among 3
  assert.equal(shares.reduce((s, x) => s + x.sharePaise, 0), 10000);
  assert.deepEqual(shares.map((s) => s.sharePaise), [3334, 3333, 3333]);
});

test('splitExact rejects shares that do not add up', () => {
  assert.throws(() => splitExact(10000, [{ memberId: 'a', sharePaise: 9000 }]));
  assert.equal(
    splitExact(10000, [
      { memberId: 'a', sharePaise: 6000 },
      { memberId: 'b', sharePaise: 4000 },
    ]).length,
    2,
  );
});

test('splitPercent adds up exactly', () => {
  const shares = splitPercent(9999, [
    { memberId: 'a', percent: 60 },
    { memberId: 'b', percent: 40 },
  ]);
  assert.equal(shares.reduce((s, x) => s + x.sharePaise, 0), 9999);
});

test('balances and debt simplification clear the group', () => {
  const members = ['rocky', 'amit', 'sana'];
  const expenses = [
    // Rocky paid ₹900 dinner, split equally
    { payerId: 'rocky', amountPaise: 90000, shares: splitEqual(90000, members) },
    // Amit paid ₹300 cab, split equally
    { payerId: 'amit', amountPaise: 30000, shares: splitEqual(30000, members) },
  ];
  const balances = computeBalances(members, expenses, []);
  assert.equal(balances.rocky, 50000); // paid 900, shares 300 + 100
  assert.equal(balances.amit, -10000); // paid 300, shares 300 + 100
  assert.equal(balances.sana, -40000); // shares 300 + 100

  const payments = simplifyDebts(balances);
  const settled = computeBalances(
    members,
    expenses,
    payments.map((p) => ({ fromId: p.fromId, toId: p.toId, amountPaise: p.amountPaise })),
  );
  for (const id of members) assert.equal(settled[id], 0);
});

test('partial settlement reduces the balance', () => {
  const members = ['a', 'b'];
  const expenses = [
    { payerId: 'a', amountPaise: 100000, shares: splitEqual(100000, members) },
  ];
  const balances = computeBalances(members, expenses, [
    { fromId: 'b', toId: 'a', amountPaise: 20000 },
  ]);
  assert.equal(balances.b, -30000);
  assert.equal(balances.a, 30000);
});

test('upiLink builds a valid UPI deep link', () => {
  const link = upiLink({ upiId: 'rocky@okaxis', name: 'Rocky', amountPaise: 45050 });
  assert.ok(link.startsWith('upi://pay?'));
  assert.ok(link.includes('pa=rocky%40okaxis'));
  assert.ok(link.includes('am=450.50'));
  assert.ok(link.includes('cu=INR'));
});

import { categoryTotals, expensesToCsv } from './money.js';

test('categoryTotals sorts biggest first', () => {
  const totals = categoryTotals([
    { category: 'Khana', amountPaise: 90000 },
    { category: 'Travel', amountPaise: 30000 },
    { category: 'Khana', amountPaise: 10000 },
  ]);
  assert.deepEqual(totals, [
    { category: 'Khana', totalPaise: 100000 },
    { category: 'Travel', totalPaise: 30000 },
  ]);
});

test('expensesToCsv escapes commas and quotes', () => {
  const csv = expensesToCsv(
    [
      {
        desc: 'Dinner, "special"',
        category: 'Khana',
        payerId: 'a',
        amountPaise: 90000,
        splitType: 'equal',
        createdAt: Date.UTC(2026, 11, 12),
        shares: [{ memberId: 'a', sharePaise: 45000 }],
      },
    ],
    (id) => (id === 'a' ? 'Rocky' : id),
  );
  assert.ok(csv.startsWith('Date,Description,Category'));
  assert.ok(csv.includes('"Dinner, ""special"""'));
  assert.ok(csv.includes('900.00'));
});

import { splitItems, computeAwards } from './money.js';

test('splitItems aggregates per-member shares and total', () => {
  const { totalPaise, shares } = splitItems([
    { name: 'Pizza', amountPaise: 60000, memberIds: ['a', 'b'] },
    { name: 'Cold drink', amountPaise: 9000, memberIds: ['a', 'b', 'c'] },
  ]);
  assert.equal(totalPaise, 69000);
  assert.equal(shares.reduce((s, x) => s + x.sharePaise, 0), 69000);
  assert.equal(shares.find((s) => s.memberId === 'c').sharePaise, 3000);
  assert.throws(() => splitItems([{ name: 'X', amountPaise: 100, memberIds: [] }]));
});

test('computeAwards finds top payer, generous and biggest bill', () => {
  const awards = computeAwards([
    { payerId: 'a', amountPaise: 90000, splitType: 'equal', desc: 'Dinner' },
    { payerId: 'b', amountPaise: 30000, splitType: 'treat', desc: 'Tea treat' },
    { payerId: 'a', amountPaise: 10000, splitType: 'equal', desc: 'Cab' },
  ]);
  assert.equal(awards.topPayer.memberId, 'a');
  assert.equal(awards.mostGenerous.memberId, 'b');
  assert.equal(awards.biggestBill.desc, 'Dinner');
  assert.equal(computeAwards([]), null);
});

// ---- Deep QA: edge cases + fuzz (v1.2) ----
import { toPaiseSafe, splitItems as splitItems2 } from './money.js';

test('toPaise string-exact decimals and rejects junk', () => {
  assert.equal(toPaise('1.005'), 101);
  assert.equal(toPaise('0.1'), 10);
  assert.equal(toPaise('10'), 1000);
  assert.equal(toPaise(' 1,250.5 '), 125050);
  assert.throws(() => toPaise('-5'));
  assert.throws(() => toPaise('1.2.3'));
  assert.throws(() => toPaise('abc'));
  assert.throws(() => toPaise(''));
  assert.equal(toPaiseSafe('1.2.3'), 0);
  assert.equal(toPaiseSafe('-5'), 0);
  assert.equal(toPaiseSafe(''), 0);
});

test('split guards: negative, duplicates, zero, single member', () => {
  assert.deepEqual(splitEqual(0, ['a', 'b']).map((s) => s.sharePaise), [0, 0]);
  assert.deepEqual(splitEqual(500, ['a']), [{ memberId: 'a', sharePaise: 500 }]);
  assert.equal(splitEqual(100, ['a', 'a', 'b']).length, 2);
  assert.throws(() => splitEqual(-100, ['a']));
  assert.throws(() => splitEqual(100, []));
  assert.throws(() => splitExact(100, [{ memberId: 'a', sharePaise: -50 }, { memberId: 'b', sharePaise: 150 }]));
  assert.throws(() => splitExact(100, []));
  assert.throws(() => splitPercent(100, [{ memberId: 'a', percent: 120 }, { memberId: 'b', percent: -20 }]));
  assert.throws(() => splitPercent(100, []));
  assert.throws(() => splitItems2([{ name: 'X', amountPaise: 0, memberIds: ['a'] }]));
  assert.throws(() => splitItems2([]));
});

test('splitPercent decimal percents still sum exactly', () => {
  const shares = splitPercent(10001, [
    { memberId: 'a', percent: 33.33 },
    { memberId: 'b', percent: 33.33 },
    { memberId: 'c', percent: 33.34 },
  ]);
  assert.equal(shares.reduce((s, x) => s + x.sharePaise, 0), 10001);
});

test('formatINR survives junk input', () => {
  assert.equal(formatINR(NaN), '₹0');
  assert.equal(formatINR(undefined), '₹0');
  assert.equal(formatINR(100.6), '₹1.01');
});

// Deterministic fuzz: random groups/expenses/settlements always balance
// to zero and simplified debts fully clear everyone.
test('fuzz: balances sum zero and debts clear (500 random groups)', () => {
  let seed = 42;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let iter = 0; iter < 500; iter += 1) {
    const n = 2 + Math.floor(rand() * 6);
    const members = Array.from({ length: n }, (_, i) => `m${i}`);
    const expenses = [];
    const expCount = Math.floor(rand() * 12);
    for (let e = 0; e < expCount; e += 1) {
      const amount = 1 + Math.floor(rand() * 500000);
      const payer = members[Math.floor(rand() * n)];
      const participants = members.filter(() => rand() > 0.3);
      if (!participants.length) participants.push(payer);
      const shares = splitEqual(amount, participants);
      assert.equal(shares.reduce((s, x) => s + x.sharePaise, 0), amount);
      expenses.push({ payerId: payer, amountPaise: amount, shares });
    }
    const balances = computeBalances(members, expenses, []);
    assert.equal(Object.values(balances).reduce((a, b) => a + b, 0), 0);
    const payments = simplifyDebts(balances);
    assert.ok(payments.length <= Math.max(0, n - 1) || payments.length <= n);
    for (const p of payments) {
      assert.ok(p.amountPaise > 0);
      assert.notEqual(p.fromId, p.toId);
    }
    const cleared = computeBalances(members, expenses,
      payments.map((p) => ({ fromId: p.fromId, toId: p.toId, amountPaise: p.amountPaise })));
    for (const id of members) assert.equal(cleared[id], 0);
    // Partial settlements never overshoot into opposite sign beyond payment
    if (payments.length) {
      const first = payments[0];
      const partial = Math.floor(first.amountPaise / 2);
      const after = computeBalances(members, expenses,
        [{ fromId: first.fromId, toId: first.toId, amountPaise: partial }]);
      assert.equal(after[first.fromId], balances[first.fromId] + partial);
    }
  }
});

test('amountInWords uses Indian numbering (Lakh/Crore)', async () => {
  const { amountInWords } = await import('./money.js');
  assert.equal(amountInWords(25000), 'Rupees Two Hundred Fifty Only');
  assert.equal(amountInWords(100000), 'Rupees One Thousand Only');
  assert.equal(amountInWords(10000000), 'Rupees One Lakh Only');
  assert.equal(amountInWords(1000000000), 'Rupees One Crore Only');
  assert.equal(amountInWords(123450),
    'Rupees One Thousand Two Hundred Thirty Four and Paise Fifty Only');
  assert.equal(amountInWords(12500000), 'Rupees One Lakh Twenty Five Thousand Only');
  assert.equal(amountInWords(0), 'Rupees Zero Only');
  assert.equal(amountInWords(50), 'Paise Fifty Only');
  assert.equal(amountInWords(NaN), '');
  assert.equal(amountInWords(-100), '');
  assert.equal(amountInWords('abc'), '');
  assert.equal(amountInWords(undefined), '');
});

test('adjustExactShares slider keeps total exact and auto-adjusts others', async () => {
  const { adjustExactShares } = await import('./money.js');
  const start = [
    { memberId: 'a', sharePaise: 25000 },
    { memberId: 'b', sharePaise: 25000 },
    { memberId: 'c', sharePaise: 25000 },
  ];
  const out = adjustExactShares(75000, start, 'a', 45000);
  assert.equal(out.find((e) => e.memberId === 'a').sharePaise, 45000);
  assert.equal(out.reduce((s, e) => s + e.sharePaise, 0), 75000);
  assert.equal(out.find((e) => e.memberId === 'b').sharePaise, 15000);
  // Clamp beyond total, single member, zero total, odd paise.
  assert.equal(adjustExactShares(10001, start, 'b', 999999)
    .reduce((s, e) => s + e.sharePaise, 0), 10001);
  assert.deepEqual(adjustExactShares(5000, [{ memberId: 'a', sharePaise: 1 }], 'a', 100),
    [{ memberId: 'a', sharePaise: 5000 }]);
  assert.ok(adjustExactShares(0, start, 'a', 100).every((e) => e.sharePaise === 0));
  const odd = adjustExactShares(10001, start, 'c', 3333);
  assert.equal(odd.reduce((s, e) => s + e.sharePaise, 0), 10001);
  assert.ok(odd.every((e) => e.sharePaise >= 0));
});
