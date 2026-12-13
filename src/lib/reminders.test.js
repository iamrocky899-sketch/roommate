// Phase D tests: Smart Settlement Reminders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REMINDER_SETTINGS, normalizeReminderSettings, reminderCycle,
  nextReminderDate, settlementReminders, dismissReminders, reminderKey,
} from './reminders.js';

const members = (...names) => names.map((name) => ({ id: name.toLowerCase(), name }));
// Rocky paid ₹900 split equally among Rocky/Amit/Sana => each owes 300.
const group = (over = {}) => ({
  id: 'g1', name: 'Hamara Room', personal: false,
  members: members('Rocky', 'Amit', 'Sana'),
  expenses: [{
    id: 'e1', payerId: 'rocky', amountPaise: 90000, category: 'Khana',
    description: 'Groceries', createdAt: Date.now(),
    shares: [
      { memberId: 'rocky', sharePaise: 30000 },
      { memberId: 'amit', sharePaise: 30000 },
      { memberId: 'sana', sharePaise: 30000 },
    ],
  }],
  settlements: [],
  household: { rent: [], food: { mode: 'ondemand', contributions: [] }, grocery: [] },
  ...over,
});
const jan = (day, y = 2027) => new Date(y, 0, day, 10, 0, 0);

test('1. default reminder date is the 1st, enabled', () => {
  assert.deepEqual(DEFAULT_REMINDER_SETTINGS, { enabled: true, day: 1, dismissed: {} });
  assert.deepEqual(normalizeReminderSettings(undefined), DEFAULT_REMINDER_SETTINGS);
  assert.deepEqual(normalizeReminderSettings(null), DEFAULT_REMINDER_SETTINGS);
  // Legacy v1.8.1 settings have no settlementReminders field at all.
  assert.equal(normalizeReminderSettings({}).day, 1);
  const { cycle, dueDate } = reminderCycle(jan(1), 1);
  assert.equal(cycle, '2027-01');
  assert.equal(dueDate.getDate(), 1);
  const r = settlementReminders([group()], 'rocky', undefined, jan(1));
  assert.equal(r.length, 2);
  assert.equal(r[0].dueDate.getDate(), 1);
});

test('2. custom reminder date, clamped in short months', () => {
  const s = { enabled: true, day: 15, dismissed: {} };
  // On the 14th the current cycle is still December's 15th (catch-up).
  assert.equal(reminderCycle(jan(14), 15).cycle, '2026-12');
  assert.equal(reminderCycle(jan(15), 15).cycle, '2027-01');
  assert.equal(nextReminderDate(jan(14), 15).getDate(), 15);
  assert.equal(nextReminderDate(jan(15), 15).getMonth(), 1); // Feb 15
  // Day 31 clamps to Feb 28 (2027 not leap) and Feb 29 (2028 leap).
  assert.equal(reminderCycle(new Date(2027, 1, 28), 31).dueDate.getDate(), 28);
  assert.equal(reminderCycle(new Date(2028, 1, 29), 31).dueDate.getDate(), 29);
  assert.equal(normalizeReminderSettings({ day: 99 }).day, 31);
  assert.equal(normalizeReminderSettings({ day: 0 }).day, 1);
  assert.equal(settlementReminders([group()], 'rocky', s, jan(15)).length, 2);
});

test('3. disabled reminders show nothing', () => {
  const s = { enabled: false, day: 1, dismissed: {} };
  assert.deepEqual(settlementReminders([group()], 'rocky', s, jan(1)), []);
});

test('4. unpaid settlements remind with exact outstanding amount', () => {
  const r = settlementReminders([group()], 'rocky', undefined, jan(1));
  assert.equal(r.length, 2);
  assert.ok(r.every((x) => x.amountPaise === 30000 && x.toId === 'rocky'
    && x.direction === 'youReceive' && x.groupName === 'Hamara Room'));
  assert.deepEqual(r.map((x) => x.fromName).sort(), ['Amit', 'Sana']);
});

test('5. partial payment reduces the remaining reminder amount', () => {
  const g = group({ settlements: [{ id: 's1', fromId: 'amit', toId: 'rocky', amountPaise: 12000, createdAt: 1 }] });
  const r = settlementReminders([g], 'rocky', undefined, jan(1));
  const amit = r.find((x) => x.fromId === 'amit');
  assert.equal(amit.amountPaise, 18000); // 30000 - 12000, paise-exact
  // Tombstoned settlement does not count as paid.
  const g2 = group({ settlements: [{ id: 's1', fromId: 'amit', toId: 'rocky', amountPaise: 12000, createdAt: 1, deletedAt: 2 }] });
  assert.equal(settlementReminders([g2], 'rocky', undefined, jan(1))
    .find((x) => x.fromId === 'amit').amountPaise, 30000);
});

test('6. fully settled dues generate no reminder', () => {
  const g = group({
    settlements: [
      { id: 's1', fromId: 'amit', toId: 'rocky', amountPaise: 30000, createdAt: 1 },
      { id: 's2', fromId: 'sana', toId: 'rocky', amountPaise: 30000, createdAt: 2 },
    ],
  });
  assert.deepEqual(settlementReminders([g], 'rocky', undefined, jan(1)), []);
  assert.deepEqual(settlementReminders([group({ expenses: [] })], 'rocky', undefined, jan(1)), []);
});

test('7+11. duplicate suppression persists across restarts, returns next cycle', () => {
  const key = reminderKey('g1', 'amit', 'rocky');
  let s = dismissReminders(undefined, [key], '2027-01');
  // Simulate app restart: settings round-trip through JSON storage.
  s = JSON.parse(JSON.stringify(s));
  const r = settlementReminders([group()], 'rocky', s, jan(20));
  assert.equal(r.length, 1);
  assert.equal(r[0].fromId, 'sana'); // Amit snoozed this cycle only
  // Next cycle (Feb 1) the unpaid reminder returns.
  const feb = settlementReminders([group()], 'rocky', s, new Date(2027, 1, 1));
  assert.equal(feb.length, 2);
  // Dismissing prunes stale cycles so the map stays small.
  const s2 = dismissReminders(s, [key], '2027-02');
  assert.deepEqual(s2.dismissed, { [key]: '2027-02' });
});

test('8. multiple groups stay isolated, never mixed', () => {
  const g2 = group({
    id: 'g2', name: 'Trip',
    expenses: [{
      id: 'e9', payerId: 'amit', amountPaise: 60000, category: 'Travel',
      description: 'Cab', createdAt: 1,
      shares: [
        { memberId: 'rocky', sharePaise: 20000 },
        { memberId: 'amit', sharePaise: 20000 },
        { memberId: 'sana', sharePaise: 20000 },
      ],
    }],
  });
  const r = settlementReminders([group(), g2], 'rocky', undefined, jan(1));
  const trip = r.filter((x) => x.groupId === 'g2');
  assert.equal(trip.length, 2);
  assert.ok(trip.every((x) => x.groupName === 'Trip' && x.toId === 'amit'
    && x.amountPaise === 20000));
  assert.equal(trip.find((x) => x.fromId === 'rocky').direction, 'youPay');
  // Dismissing a Trip reminder does not affect the room group.
  const s = dismissReminders(undefined, [trip[0].key], '2027-01');
  const after = settlementReminders([group(), g2], 'rocky', s, jan(2));
  assert.equal(after.filter((x) => x.groupId === 'g1').length, 2);
});

test('9. personal expenses/budget never generate reminders', () => {
  const personal = group({
    id: 'p1', name: 'Personal Expenses', personal: true,
    members: members('Rocky'),
    budget: { monthlyPaise: 500000, categories: {}, history: [], activePeriod: '2027-01', updatedAt: 1 },
    expenses: [{
      id: 'pe1', payerId: 'rocky', amountPaise: 99900, category: 'Khana',
      description: 'Dinner', createdAt: 1,
      shares: [{ memberId: 'rocky', sharePaise: 99900 }],
    }],
  });
  assert.deepEqual(settlementReminders([personal], 'rocky', undefined, jan(1)), []);
  const mixed = settlementReminders([personal, group()], 'rocky', undefined, jan(1));
  assert.ok(mixed.every((x) => x.groupId === 'g1'));
});

test('10. month transition, year boundary and offline (pure local) behavior', () => {
  // Dec 31 -> Jan 1 rolls the cycle; dismissal in Dec does not hide Jan.
  const key = reminderKey('g1', 'amit', 'rocky');
  const s = dismissReminders({ day: 1 }, [key], '2026-12');
  assert.equal(settlementReminders([group()], 'rocky', s, new Date(2026, 11, 31)).length, 1);
  assert.equal(settlementReminders([group()], 'rocky', s, jan(1)).length, 2);
  assert.equal(reminderCycle(new Date(2027, 0, 1), 1).cycle, '2027-01');
  // Device date moved backwards: still a valid earlier cycle, no crash.
  assert.equal(reminderCycle(new Date(2026, 11, 15), 20).cycle, '2026-11');
  // Offline = same pure computation, no network involved.
  assert.equal(settlementReminders([group()], 'rocky', undefined, jan(5)).length, 2);
});

test('12. integer-paise accuracy with odd paise, input not mutated', () => {
  const g = group({
    expenses: [{
      id: 'e1', payerId: 'rocky', amountPaise: 100001, category: 'Other',
      description: 'Odd', createdAt: 1,
      shares: [
        { memberId: 'rocky', sharePaise: 33334 },
        { memberId: 'amit', sharePaise: 33334 },
        { memberId: 'sana', sharePaise: 33333 },
      ],
    }],
    settlements: [{ id: 's1', fromId: 'amit', toId: 'rocky', amountPaise: 1, createdAt: 2 }],
  });
  const before = JSON.stringify(g);
  const r = settlementReminders([g], 'rocky', undefined, jan(1));
  assert.equal(r.find((x) => x.fromId === 'amit').amountPaise, 33333);
  assert.equal(r.find((x) => x.fromId === 'sana').amountPaise, 33333);
  assert.ok(r.every((x) => Number.isSafeInteger(x.amountPaise)));
  assert.equal(JSON.stringify(g), before);
});
