# RoomMate — Split Expenses (Free & Open Source)

**Free for everyone to use.** A simple app for splitting expenses between
roommates, friends and family — create a group, add expenses, see who pays
whom and how much, and settle up with UPI. No ads, no limits.

**Developed by Rakibul Islam (Rocky)**

![RoomMate Interface](docs/interface.png)

## Features

- Multiple groups + switcher, add friends by name only, invite code
- 5 split types: Equal, Exact amount, Percentage, Item-by-item, My Treat
- Balance card + debt simplification (fewest payments)
- UPI settle-up (GPay/PhonePe/Paytm), partial payment, Undo, payment QR
- Expense comments + activity feed
- Recurring expenses (rent/electricity) — added automatically on the date
- Trip tab: group chat, who-pays-next wheel, awards, settle celebration
- English-only interface
- Category-wise spending insights, CSV + PDF + Excel export
- **Household 🏠 tab**: rent ledger (month-wise, partial/paid, pending
  summary), food contribution (fixed-daily ₹/day or on-demand), grocery
  list (tick to create an expense), receipt photo attach (visible to all
  group members), WhatsApp payment reminders, Pending Dues card on Home
- Admin role: the group creator is admin and can remove members
- Only the group **creator** can delete the group (members added later
  cannot); before deleting, **all other members must be removed** — a
  popup lists the remaining members, and anyone with a pending balance
  must settle up first
- Excel (.xls) export + JSON backup export/import (keep it in Drive)
- Terms & Conditions in the app (Settings → Help → Terms of use) and in
  [TERMS.md](TERMS.md)
- Lightweight, dark/light/system theme
- Money is handled in integer paise, with unit tests

## Run it for free

```bash
npm install
npm run dev
```

It opens in the browser. Data is saved on the phone; sign in with Google
in Settings for live sync on everyone's phone through Firebase.

## License

MIT — free to use, modify and share. Just keep the license notice.

---

## What is built so far (v1.9.0)

- **v1.9.0 Professional Improvement & Stability Upgrade**: revision-checked
  writes + per-record merge (simultaneous edits no longer overwrite),
  tombstone + Undo delete, duplicate protection, Monthly Financial
  Dashboard (month selector, rent/food/grocery, member-wise, previous-month
  comparison), Personal Expense Budget (overall + category, 75%/100%
  in-app warnings, monthly history), Smart Settlement Reminders (default
  1st of month, customizable, in-app only, WhatsApp/Settle actions),
  Storage Monitoring & Safe Archiving (950 KB warning, verified backup
  before archive, read-only history, restore, guided rollover).
  105 automated tests. See CHANGELOG.md.


- Welcome/login opening screen (TRACK · SPLIT · SETTLE): sign in with Google or email+password, or continue without signing in; straight to Home after sign-in, Create/Join Group from Home. Email/password sign-in needs the Email/Password provider enabled in Firebase Console (Authentication -> Sign-in method).

- Onboarding: name + UPI ID, group creation, add friends by name
- Invite code + WhatsApp invite share + invite QR
- Add expense: amount-first form, category chips, payer select,
  participants select, equal / exact ₹ / percentage % / item-by-item /
  My Treat split, receipt photo
- Category-wise spending insights + CSV/PDF/Excel export
- Balance card: "You will receive / You have to pay"
- Debt simplification: who pays whom, in the fewest payments
- Settle up: UPI deep link (GPay/PhonePe/Paytm opens with the amount
  filled in), payment QR, partial payment, mark as paid, Undo
- Members list with per-member balance and UPI ID
- Household tab: rent ledger, food contributions, grocery list
- Google sign-in + Firebase live sync, shared receipt photos
- English-only interface; highlighted developer credit
- Data is saved in the browser/phone localStorage, and syncs to
  Firestore when signed in
- Money is handled in integer paise, with unit tests (`npm test`),
  including a repeatable 1-year simulation (6 members, ~660 expenses,
  rent/food/grocery/recurring/settlements, join + member removal)
- Recurring expenses catch up missed months; unpaid food deficits stay
  visible after the month changes; a member with pending rent/food
  dues cannot be removed until they clear them
- Long-term note: one heavy year of group data is ~330 KB in Firestore
  (limit ~950 KB per group document). After roughly 2-3 heavy years,
  take a JSON backup and start a fresh group for the new period — the
  app warns clearly instead of failing silently

## How to run

```bash
npm install
npm run dev     # opens in the browser
npm test        # money/household/receipts + 1-year simulation tests
npm run build   # production build (dist/)
```

To try it on a phone, run `npm run dev -- --host` and open the
computer's IP address in the phone browser.

## Tech stack

- React + Vite, plain CSS, dark/light theme
- `src/lib/money.js` — split/balance/settle/UPI engine, tested
- `src/lib/household.js` — rent/food/grocery/backup logic, tested
- `src/lib/cloud.js` — Firebase Auth + Firestore live sync (lazy-loaded)
- Next: Capacitor Android APK, Play Store release

## Roadmap

1. ✅ Account + multiple groups (local version)
2. ✅ Equal/exact/percentage/item-by-item/My Treat expense splits
3. ✅ Balance + Settle/UPI (including partial + undo)
4. ✅ Firebase login + multi-phone sync, join by invite code
5. ✅ Comments, activity feed
6. ✅ Recurring rent/electricity, PDF export, insights + CSV
7. ✅ Trip chat, wheel, awards, celebration (stickers pending)
8. ✅ English-only interface, Terms & Conditions
9. ⏳ Capacitor Android build, Play Store release

## Privacy rules

- No public preview of groups, ever
- No ads, no analytics trackers
- Group data and receipt photos are visible only to group members
- The app never sees your UPI PIN and never holds money

## ☁️ Live sync (v1.1.0)

Sign in with **Google** in Settings — groups sync live to Firebase
(project `roommate-98e3a`, free Spark plan). Friends join with the
**invite code** and see the same accounts live on their phone. Without
sign-in, the app works fully locally (including offline).

**One-time setup steps (for the developer):**

1. In Firebase Console → Firestore Database → **Rules**, paste the
   repo's `firestore.rules` file and **Publish** it (production mode is
   locked; sync will not work without the rules).
2. In Firebase Console → Authentication → Settings → **Authorized
   domains**, add `iamrocky899-sketch.github.io`, otherwise Google
   sign-in will be blocked on GitHub Pages.

## 🏠 Household tab (v1.2.0)

The **Household** tab inside a group: rent ledger (member × month,
partial payment, WhatsApp reminder), food contribution (fixed-daily or
on-demand, expected vs paid), grocery list (tick an item to create an
expense). Receipt photos attach to expenses (compressed to ~90KB).
Pending Dues card on Home. The admin can remove members; only the
creator can delete the group, after removing all members. Excel (.xls)
export and JSON backup export/import are in Settings. Deep QA: unit
tests including a money fuzz test — `npm test`.

## 🧾 Shared receipt photos (v1.3.0)

When any member attaches a receipt photo, **all group members can see
it**. The photo is compressed (~90KB) into a Firestore
`groups/{groupId}/receipts/{expenseId}` doc — no paid Firebase
Storage/Blaze needed, everything is **₹0**. Free Spark Firestore
includes 1 GiB of storage; at ~90KB/photo that is roughly **10,000
receipts**. Without sign-in the photo stays on the phone and uploads
automatically after sign-in. Deleting an expense also deletes its
cloud receipt, and **Delete receipt photo** on an expense removes
only the photo — from the phone *and from the server*, for every
member — so server storage stays maintained. Deletions made offline
or logged out are queued and retried on reconnect/sign-in, old
orphan receipt docs are cleaned up when a group opens, and deleting
a group deletes all its receipt photos from the server first.
Note: the updated `firestore.rules` must be **Published**
again in the Firebase Console for this to work.

## 💾 Automatic account backup & restore (v1.6.2)

While signed in (Google or email), the whole app — shared groups,
**Personal Expenses (always separate, never mixed with groups)** and
settings/profile — is backed up automatically on every change to
`users/{uid}/backup/main` in Firestore (free Spark plan, ₹0). Only
your own account can read or write your backup (enforced in
`firestore.rules` — republish the rules after updating).

- **New phone / app deleted:** sign in with the same account and
  everything is restored automatically.
- **Two phones with data:** groups merge per-group by last change, so
  the newer copy always wins and nothing newer is lost.
- Settings shows the backup account, last backed-up time, and
  **Back up now** / **Restore from backup** buttons.
- Receipt photos are not duplicated into the backup; shared photos
  live in the group receipts collection and re-fetch on open.
- A manual backup file is also available in Settings
  (**Backup file for Google Drive**) — download it and save it to
  your Google Drive; restore picks the file back from Drive.
  Automatic backup directly into Google Drive would need extra
  Google Drive permission from the user; the account cloud backup
  above covers automatic restore without it.

## 🔑 Native Google Sign-In (Android app, v1.8.1)

Google blocks OAuth inside a WebView, so in the APK the
**SIGN IN WITH GOOGLE** button uses the phone's real Google account
picker (`@codetrix-studio/capacitor-google-auth`) and then signs into
Firebase with the ID token — same Firebase uid as web sign-in, so
sync and backup work unchanged. The web version keeps the popup flow.

Firebase Console setup (project `roommate-98e3a`) — **done in v1.8.1**: Android app registered, `google-services.json` in `android/app/`, web client ID configured in `capacitor.config.json` and `strings.xml`. For reference, the one-time steps were:

1. **Add app → Android**, package name `com.roommate.app`.
2. Add the signing certificate fingerprints. Since v1.9.0 the shared
   APK uses the permanent app-signing key (see `SIGNING.md` for the
   full architecture, fingerprints, Firebase steps and migration):
   - SHA-1: `88:A0:63:4F:F4:BB:3C:F0:C2:49:8E:D7:44:11:CF:7A:76:45:87:0D`
   - SHA-256: `FA:46:90:F6:8B:22:58:77:B0:6F:F2:CC:AA:7D:A2:29:1A:C7:46:FD:CC:24:DF:81:A4:B5:CF:70:52:28:C3:1E`
3. Download `google-services.json` and put it in `android/app/`
   (build picks it up automatically; not required to compile).
4. From that file, take the **web client ID** (`oauth_client` with
   `client_type: 3`, ends with `.apps.googleusercontent.com`) and
   replace `540372308243-qf2qcbdujlgn22ck39r4b3ohvvrpk5i6.apps.googleusercontent.com` in
   `capacitor.config.json` (`plugins.GoogleAuth.androidClientId` and
   `serverClientId`) and in
   `android/app/src/main/res/values/strings.xml` (`server_client_id`).
5. Rebuild the APK.
