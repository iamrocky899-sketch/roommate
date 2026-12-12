import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeGroup, isValidPeriod, rentPending, rentStatus, rentSummary,
  applyRentPayment, foodSummary, pendingDues, whatsappReminderUrl,
  groupToExcelHtml, makeBackup, parseBackup,
} from './household.js';
import { formatINR } from './money.js';

const group = () => normalizeGroup({
  id: 'g1', name: 'Our Room', type: 'Flat', code: 'ABC123',
  members: [{ id: 'a', name: 'Rocky' }, { id: 'b', name: 'Amit' }],
  expenses: [], settlements: [],
  household: {
    rent: [
      { id: 'r1', memberId: 'a', period: '2026-12', amountPaise: 500000, paidPaise: 200000, dueDay: 5 },
      { id: 'r2', memberId: 'b', period: '2026-12', amountPaise: 500000, paidPaise: 500000, dueDay: 5 },
      { id: 'r3', memberId: 'a', period: '2026-11', amountPaise: 500000, paidPaise: 0, dueDay: 5 },
    ],
    food: {
      mode: 'fixed', dailyPaise: 10000, period: '2026-12',
      days: { a: 30, b: 20 },
      contributions: [
        { id: 'c1', memberId: 'a', amountPaise: 300000, period: '2026-12', createdAt: 1 },
        { id: 'c2', memberId: 'b', amountPaise: 150000, period: '2026-12', createdAt: 2 },
        { id: 'c3', memberId: 'b', amountPaise: 99900, period: '2026-11', createdAt: 3 },
      ],
    },
    grocery: [{ id: 'i1', name: 'Flour', qty: '5kg', addedBy: 'a', done: false }],
  },
}, 'a');

test('normalizeGroup fills household + admin on old shapes', () => {
  const g = normalizeGroup({ id: 'x', members: [{ id: 'm1', name: 'A' }] });
  assert.equal(g.adminId, 'm1');
  assert.deepEqual(g.household.rent, []);
  assert.equal(g.household.food.mode, 'fixed');
  assert.deepEqual(g.expenses, []);
  const g2 = normalizeGroup({ id: 'x', members: [{ id: 'm1' }], adminId: 'boss' }, 'me');
  assert.equal(g2.adminId, 'boss');
});

test('rent pending/status/summary and capped partial payment', () => {
  const g = group();
  assert.equal(rentPending(g.household.rent[0]), 300000);
  assert.equal(rentStatus(g.household.rent[0]), 'partial');
  assert.equal(rentStatus(g.household.rent[1]), 'paid');
  assert.equal(rentStatus(g.household.rent[2]), 'pending');
  const sum = rentSummary(g.household.rent);
  assert.deepEqual(sum.a, { assigned: 1000000, paid: 200000, pending: 800000 });
  assert.deepEqual(sum.b, { assigned: 500000, paid: 500000, pending: 0 });
  const paid = applyRentPayment(g.household.rent[0], 99999999);
  assert.equal(paid.paidPaise, 500000);
  assert.throws(() => applyRentPayment(g.household.rent[0], 0));
  assert.throws(() => applyRentPayment(g.household.rent[0], -5));
  assert.ok(isValidPeriod('2026-12'));
  assert.ok(!isValidPeriod('2026-13'));
  assert.ok(!isValidPeriod('Dec 2026'));
});

test('food fixed-daily expected vs paid, period-filtered', () => {
  const g = group();
  const rows = foodSummary(g.household.food, ['a', 'b']);
  assert.deepEqual(rows.a, { days: 30, expected: 300000, paid: 300000, balance: 0 });
  assert.deepEqual(rows.b, { days: 20, expected: 200000, paid: 150000, balance: -50000 });
  const onDemand = foodSummary({ ...g.household.food, mode: 'ondemand' }, ['a', 'b']);
  assert.equal(onDemand.b.expected, 0);
  assert.equal(onDemand.b.balance, 150000);
});

test('pendingDues combines rent + food deficit, biggest first', () => {
  const dues = pendingDues(group());
  assert.equal(dues.length, 3);
  assert.equal(dues[0].amountPaise, 500000);
  assert.ok(dues.some((d) => d.kind === 'food' && d.memberId === 'b' && d.amountPaise === 50000));
});

test('whatsapp reminder url encodes text', () => {
  const url = whatsappReminderUrl({
    name: 'Amit Kumar', amountText: '₹3,000', what: 'rent (2026-12)', groupName: 'Our Room',
  });
  assert.ok(url.startsWith('https://wa.me/?text='));
  assert.ok(decodeURIComponent(url).includes('Amit Kumar'));
  assert.ok(decodeURIComponent(url).includes('₹3,000'));
});

test('excel html escapes and includes rent ledger', () => {
  const g = group();
  g.expenses = [{
    id: 'e1', desc: '<script>alert(1)</script>', category: 'Khana', payerId: 'a',
    amountPaise: 90000, splitType: 'equal', createdAt: Date.UTC(2026, 11, 1),
    shares: [{ memberId: 'a', sharePaise: 45000 }, { memberId: 'b', sharePaise: 45000 }],
  }];
  const html = groupToExcelHtml(g, { a: 45000, b: -45000 },
    (id) => (id === 'a' ? 'Rocky' : 'Amit'), formatINR);
  assert.ok(!html.includes('<script>alert'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('Rent Ledger'));
  assert.ok(html.includes('partial'));
});

test('backup round-trip and validation', () => {
  const state = {
    me: { id: 'a', name: 'Rocky' }, lang: 'hindi',
    groups: [group()], activeGroupId: 'g1',
  };
  const restored = parseBackup(makeBackup(state));
  assert.equal(restored.groups[0].household.rent.length, 3);
  assert.equal(restored.activeGroupId, 'g1');
  assert.equal(restored.lang, 'english'); // saved 'hindi' migrates to English
  assert.throws(() => parseBackup('not json'));
  assert.throws(() => parseBackup('{"app":"other"}'));
  assert.throws(() => parseBackup(JSON.stringify({ me: { id: 'a' }, groups: [{ id: 'g', members: [] }] })));
  const fixed = parseBackup(JSON.stringify({ ...state, activeGroupId: 'gone' }));
  assert.equal(fixed.activeGroupId, 'g1');
});

test('creator tracking: new, legacy migration, delete blockers', async () => {
  const { isGroupCreator, membersBlockingDelete } = await import('./household.js');
  // New group: creatorId/creatorUid stay as provided.
  const g = normalizeGroup({
    id: 'g', adminId: 'a', creatorId: 'a', creatorUid: 'uid-a',
    members: [{ id: 'a', name: 'Rocky', uid: 'uid-a' }, { id: 'b', name: 'Amit', uid: 'uid-b' }],
  });
  assert.equal(g.creatorId, 'a');
  assert.equal(g.creatorUid, 'uid-a');
  assert.ok(isGroupCreator(g, 'a', null));
  assert.ok(isGroupCreator(g, 'other-local-id', 'uid-a')); // other phone, uid match
  assert.ok(!isGroupCreator(g, 'b', 'uid-b')); // member added later
  assert.deepEqual(membersBlockingDelete(g).map((m) => m.id), ['b']);

  // Older group without creator fields: admin is creator, uid from member.
  const legacy = normalizeGroup({
    id: 'g2', adminId: 'b',
    members: [{ id: 'a', name: 'Rocky' }, { id: 'b', name: 'Amit', uid: 'uid-b' }],
  }, 'a');
  assert.equal(legacy.creatorId, 'b');
  assert.equal(legacy.creatorUid, 'uid-b');
  assert.ok(!isGroupCreator(legacy, 'a', null));

  // No valid admin/member: first member is creator.
  const noAdmin = normalizeGroup({
    id: 'g3', adminId: 'boss',
    members: [{ id: 'a', name: 'Rocky' }, { id: 'b', name: 'Amit' }],
  }, 'me');
  assert.equal(noAdmin.creatorId, 'a');
  assert.equal(noAdmin.creatorUid, null);

  // Creator alone: no delete blockers.
  const solo = normalizeGroup({
    id: 'g4', creatorId: 'a', members: [{ id: 'a', name: 'Rocky' }],
  });
  assert.deepEqual(membersBlockingDelete(solo), []);
});
