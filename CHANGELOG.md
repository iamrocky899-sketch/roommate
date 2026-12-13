# RoomMate Changelog

## v1.9.0 — Professional Improvement & Stability Upgrade (13 Dec 2026)

Developer: **Rakibul Islam (Rocky)** · Package `com.roommate.app` · versionCode 191

### Phase B — Financial Data Protection
- Revision-checked transactional writes (app-layer) + per-record merge:
  simultaneous edits no longer overwrite each other.
- Tombstone + Undo for expense/settlement deletion; history preserved.
- Double-submit protection + soft near-duplicate warnings (never blocks).
- Strong IDs (`crypto.randomUUID`), v1.8.1 data fully compatible.

### Phase C — Monthly Financial Dashboard
- Analytics upgraded (no new tab): month selector, Total Expenses / Rent /
  Food Contributions / Grocery / Pending Dues cards, previous-month
  comparison (₹ + %), member-wise spending bars, category charts (CSS).
- No double-counting; personal dashboard completely separate.

### Phase E — Personal Expense Budget
- Overall + category-wise monthly budgets, set/edit/remove.
- In-app warnings: amber at 75%, red at 100%. No notifications.
- Monthly history + rollover; history never overwritten.

### Phase D — Smart Settlement Reminders
- In-app reminder on the 1st of every month by default (customizable,
  can be disabled). Checked on app open/resume only — no background
  polling, no FCM, battery-friendly.
- Only unpaid/partial settlements; dismiss for the cycle; Settle and
  one-tap WhatsApp actions. Never for Personal Expenses.

### Phase F — Storage Monitoring & Safe Archiving
- Estimated group document size with warning at ~950 KB (Firestore
  1 MiB limit explained in-app).
- Archive only after a verified backup; archived periods are read-only
  history; restore and guided rollover; nothing is auto-deleted.
- Balances and historical totals never change.

### Phase G — Final Regression & Release
- 105/105 automated tests pass (incl. 1-year simulation and new
  end-to-end regression tests), production web build, APK verified.

## v1.8.1 (13 Dec 2026)
- Native Google Sign-In configured (Firebase Android app registered),
  premium purple/peach UI with split sliders.

## Earlier
- v1.6.x: account backup/restore, battery-friendly sync, receipt
  server deletion. v1.5.x: welcome/login, big Create/Join/Personal
  options, final icon. v1.4.x: English-only, Terms, amount in words,
  1-year simulation fixes. v1.3.x: shared receipts, creator-only
  group delete. v1.2: Household (rent/food/grocery). v1.1: Firebase
  sync. v1.0: item splits, Trip chat/wheel/awards, exports.
