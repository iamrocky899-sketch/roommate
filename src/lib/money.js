// RoomMate money engine. All amounts are integer paise — never floats.

export function toPaise(rupees) {
  // String-exact parse: '1.005' -> 101 (half-up), never float drift.
  const str = String(rupees ?? '').trim().replace(/,/g, '');
  const m = /^(\d+)(?:\.(\d+))?$/.exec(str);
  if (!m) throw new Error('Invalid amount');
  const whole = Number(m[1]);
  const frac = (m[2] ?? '').padEnd(3, '0');
  let paise = whole * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) paise += 1;
  if (!Number.isSafeInteger(paise)) throw new Error('Amount too large');
  return paise;
}

// Safe variant for render paths: invalid input -> 0 instead of crashing.
export function toPaiseSafe(rupees) {
  try { return toPaise(rupees); } catch { return 0; }
}

export function formatINR(paise) {
  if (!Number.isFinite(paise)) return '₹0';
  paise = Math.round(paise);
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const grouped = rupees.toLocaleString('en-IN');
  return rem === 0
    ? `${sign}₹${grouped}`
    : `${sign}₹${grouped}.${String(rem).padStart(2, '0')}`;
}

// Split totalPaise equally among memberIds. Remainder paise go to the
// first members so the shares always add up exactly to the total.
export function splitEqual(totalPaise, memberIds) {
  if (!Number.isSafeInteger(totalPaise) || totalPaise < 0) throw new Error('Invalid total');
  memberIds = [...new Set(memberIds)];
  if (memberIds.length === 0) throw new Error('No members to split among');
  const base = Math.floor(totalPaise / memberIds.length);
  let remainder = totalPaise - base * memberIds.length;
  return memberIds.map((memberId) => {
    const extra = remainder > 0 ? 1 : 0;
    remainder -= extra;
    return { memberId, sharePaise: base + extra };
  });
}

// Split by exact amounts (paise). Must add up to the total.
export function splitExact(totalPaise, entries) {
  if (!entries.length) throw new Error('No exact shares');
  if (entries.some((e) => !Number.isSafeInteger(e.sharePaise) || e.sharePaise < 0)) {
    throw new Error('Exact shares cannot be negative');
  }
  const sum = entries.reduce((a, e) => a + e.sharePaise, 0);
  if (sum !== totalPaise) throw new Error('Exact shares must add up to the total');
  return entries;
}

// Slider split: set one member's exact share, auto-adjust the others
// proportionally so the total always matches exactly (integer paise).
// entries: [{memberId, sharePaise}] current shares (may not sum to
// total yet — e.g. total just changed; then everyone rescales).
export function adjustExactShares(totalPaise, entries, changedId, newSharePaise) {
  if (!entries.length || totalPaise <= 0) return entries.map((e) => ({ ...e, sharePaise: 0 }));
  const clamped = Math.max(0, Math.min(totalPaise, Math.round(newSharePaise)));
  const others = entries.filter((e) => e.memberId !== changedId);
  if (!others.length) return [{ memberId: changedId, sharePaise: totalPaise }];
  const rest = totalPaise - clamped;
  const otherSum = others.reduce((a, e) => a + Math.max(0, e.sharePaise), 0);
  let assigned = 0;
  const adjusted = others.map((e, i) => {
    let share;
    if (i === others.length - 1) share = rest - assigned;
    else if (otherSum > 0) share = Math.round((rest * Math.max(0, e.sharePaise)) / otherSum);
    else share = Math.round(rest / others.length);
    share = Math.max(0, Math.min(rest - assigned, share));
    assigned += share;
    return { memberId: e.memberId, sharePaise: share };
  });
  return entries.map((e) => (e.memberId === changedId
    ? { memberId: e.memberId, sharePaise: clamped }
    : adjusted.find((a) => a.memberId === e.memberId)));
}

// Split by percentage (numbers that add up to 100).
export function splitPercent(totalPaise, entries) {
  if (!entries.length) throw new Error('No percentage shares');
  if (entries.some((e) => !Number.isFinite(e.percent) || e.percent < 0 || e.percent > 100)) {
    throw new Error('Percentage must be between 0 and 100');
  }
  const pctSum = entries.reduce((a, e) => a + e.percent, 0);
  if (Math.abs(pctSum - 100) > 0.001) throw new Error('Percentages must add up to 100');
  const shares = entries.map((e) => ({
    memberId: e.memberId,
    sharePaise: Math.floor((totalPaise * e.percent) / 100),
  }));
  let remainder = totalPaise - shares.reduce((a, s) => a + s.sharePaise, 0);
  for (let i = 0; remainder > 0; i = (i + 1) % shares.length) {
    shares[i].sharePaise += 1;
    remainder -= 1;
  }
  return shares;
}

// Net balance per member: positive = should receive, negative = should pay.
// expenses: [{ payerId, amountPaise, shares: [{ memberId, sharePaise }] }]
// settlements: [{ fromId, toId, amountPaise }]
export function computeBalances(memberIds, expenses, settlements) {
  const bal = Object.fromEntries(memberIds.map((id) => [id, 0]));
  for (const exp of expenses) {
    if (exp.deletedAt) continue; // tombstoned: history kept, balance ignores
    bal[exp.payerId] = (bal[exp.payerId] ?? 0) + exp.amountPaise;
    for (const s of exp.shares) {
      bal[s.memberId] = (bal[s.memberId] ?? 0) - s.sharePaise;
    }
  }
  for (const st of settlements) {
    if (st.deletedAt) continue;
    bal[st.fromId] = (bal[st.fromId] ?? 0) + st.amountPaise;
    bal[st.toId] = (bal[st.toId] ?? 0) - st.amountPaise;
  }
  return bal;
}

// Fewest payments that clear all balances (greedy debtor/creditor match).
export function simplifyDebts(balances) {
  const debtors = [];
  const creditors = [];
  for (const [id, amount] of Object.entries(balances)) {
    if (amount < 0) debtors.push({ id, amount: -amount });
    else if (amount > 0) creditors.push({ id, amount });
  }
  debtors.sort((a, b) => b.amount - a.amount);
  creditors.sort((a, b) => b.amount - a.amount);

  const payments = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i].amount, creditors[j].amount);
    if (pay > 0) {
      payments.push({ fromId: debtors[i].id, toId: creditors[j].id, amountPaise: pay });
    }
    debtors[i].amount -= pay;
    creditors[j].amount -= pay;
    if (debtors[i].amount === 0) i += 1;
    if (creditors[j].amount === 0) j += 1;
  }
  return payments;
}

// UPI deep link. RoomMate never sees the PIN and never holds money —
// the user's own UPI app (GPay/PhonePe/Paytm) completes the payment.
export function upiLink({ upiId, name, amountPaise, note }) {
  const params = new URLSearchParams({
    pa: upiId,
    pn: name || 'RoomMate',
    am: (amountPaise / 100).toFixed(2),
    cu: 'INR',
    tn: note || 'RoomMate settle up',
  });
  return `upi://pay?${params.toString()}`;
}

export function inviteCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

// Total spent per category, biggest first. For the insights card.
export function categoryTotals(expenses) {
  const totals = {};
  for (const e of expenses) {
    if (e.deletedAt) continue;
    totals[e.category] = (totals[e.category] ?? 0) + e.amountPaise;
  }
  return Object.entries(totals)
    .map(([category, totalPaise]) => ({ category, totalPaise }))
    .sort((a, b) => b.totalPaise - a.totalPaise);
}

function csvCell(value) {
  const s = String(value ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Expenses as CSV text (Excel/Sheets ready). Amounts in rupees.
export function expensesToCsv(expenses, nameOf) {
  const header = 'Date,Description,Category,Paid By,Amount (INR),Split Type,Shares,Status';
  const lines = expenses.map((e) => {
    const shares = e.shares
      .map((s) => `${nameOf(s.memberId)}: ${(s.sharePaise / 100).toFixed(2)}`)
      .join('; ');
    return [
      new Date(e.createdAt).toISOString().slice(0, 10),
      e.desc,
      e.category,
      nameOf(e.payerId),
      (e.amountPaise / 100).toFixed(2),
      e.splitType ?? 'equal',
      shares,
      e.deletedAt ? 'Deleted' : 'Active',
    ]
      .map(csvCell)
      .join(',');
  });
  return [header, ...lines].join('\n');
}

// Item-by-item split: items [{ name, amountPaise, memberIds }]
// Each item is split equally among its assigned members.
// Returns { totalPaise, shares } with shares aggregated per member.
export function splitItems(items) {
  if (!items.length) throw new Error('No items');
  const byMember = {};
  let totalPaise = 0;
  for (const item of items) {
    if (!item.memberIds?.length) throw new Error('Item has no members');
    if (!Number.isSafeInteger(item.amountPaise) || item.amountPaise <= 0) {
      throw new Error('Item amount must be positive');
    }
    totalPaise += item.amountPaise;
    for (const s of splitEqual(item.amountPaise, item.memberIds)) {
      byMember[s.memberId] = (byMember[s.memberId] ?? 0) + s.sharePaise;
    }
  }
  return {
    totalPaise,
    shares: Object.entries(byMember).map(([memberId, sharePaise]) => ({ memberId, sharePaise })),
  };
}

// Trip awards from expense data.
export function computeAwards(expenses) {
  if (!expenses.length) return null;
  const paid = {};
  const treats = {};
  let biggest = null;
  for (const e of expenses) {
    if (e.deletedAt) continue;
    paid[e.payerId] = (paid[e.payerId] ?? 0) + e.amountPaise;
    if (e.splitType === 'treat') treats[e.payerId] = (treats[e.payerId] ?? 0) + e.amountPaise;
    if (!biggest || e.amountPaise > biggest.amountPaise) biggest = e;
  }
  const top = (obj) => {
    const entries = Object.entries(obj).sort((a, b) => b[1] - a[1]);
    return entries.length ? { memberId: entries[0][0], amountPaise: entries[0][1] } : null;
  };
  return { topPayer: top(paid), mostGenerous: top(treats), biggestBill: biggest };
}

// Amount in words, Indian numbering (Thousand / Lakh / Crore), English.
// amountInWords(25000) -> "Rupees Two Hundred Fifty Only"
// amountInWords(123450) -> "Rupees One Thousand Two Hundred Thirty Four and Paise Fifty Only"
// Invalid / empty input -> "" so the UI can simply hide the line.
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight',
  'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigitWords(n) {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : '');
}

function rupeesInWords(n) {
  if (n === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const hundred = Math.floor((n % 1000) / 100);
  const rest = n % 100;
  if (crore) parts.push(`${rupeesInWords(crore)} Crore`);
  if (lakh) parts.push(`${twoDigitWords(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigitWords(thousand)} Thousand`);
  if (hundred) parts.push(`${ONES[hundred]} Hundred`);
  if (rest) parts.push(twoDigitWords(rest));
  return parts.join(' ');
}

export function amountInWords(paise) {
  if (!Number.isFinite(paise)) return '';
  paise = Math.round(paise);
  if (paise < 0) return '';
  if (paise === 0) return 'Rupees Zero Only';
  const rupees = Math.floor(paise / 100);
  const rem = paise % 100;
  if (rupees === 0) return `Paise ${twoDigitWords(rem)} Only`;
  const base = `Rupees ${rupeesInWords(rupees)}`;
  return rem ? `${base} and Paise ${twoDigitWords(rem)} Only` : `${base} Only`;
}
