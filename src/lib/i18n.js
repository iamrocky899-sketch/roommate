// RoomMate UI labels — English only.
export const LANGS = [['english', 'English']];

const STRINGS = {
  home: 'Home',
  trip: 'Trip',
  activity: 'Activity',
  settle: 'Settle',
  invite: 'Invite',
  inviteCode: 'Invite code',
  youReceive: 'You will receive',
  youPay: 'You have to pay',
  members: 'members',
  expenses: 'expenses',
  whoPaysWhom: 'Who pays whom',
  allSettled: 'All settled. 🎉',
  settleNow: 'Settle Now',
  recent: 'Recent expenses',
  noExpense: 'No expenses yet. Tap + below to add the first one.',
  paidBy: 'paid',
  categoryWise: 'Spending by category',
  csvExport: 'Export CSV',
  pdfExport: 'PDF / Print',
  membersTitle: 'Members',
  you: 'you',
  addMember: 'Add a new member by name',
  add: 'Add',
  addExpense: 'Add Expense',
  whatFor: 'What is this expense for?',
  whoPaid: 'Who paid?',
  howSplit: 'How should it be split?',
  whoShares: 'Who will share this?',
  save: 'Save',
  treatNote: 'This expense is the payer\'s treat — nobody else shares it.',
  settleUp: 'Settle up',
  settleHistory: 'Settlement history',
  newGroup: '+ New Group',
  recurring: 'Monthly recurring expenses',
  chat: 'Group chat',
  send: 'Send',
  wheel: 'Who pays next?',
  spin: 'Spin the Wheel 🎡',
  awards: 'Awards 🏆',
  about: 'About App',
  developedBy: 'Developer',
  comment: 'Write a comment…',
};

// English only: any saved language value is ignored.
export function makeT() {
  return (key) => STRINGS[key] ?? key;
}
