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
    { payerId: 'b', amountPaise: 30000, splitType: 'treat', desc: 'Chai treat' },
    { payerId: 'a', amountPaise: 10000, splitType: 'equal', desc: 'Cab' },
  ]);
  assert.equal(awards.topPayer.memberId, 'a');
  assert.equal(awards.mostGenerous.memberId, 'b');
  assert.equal(awards.biggestBill.desc, 'Dinner');
  assert.equal(computeAwards([]), null);
});
