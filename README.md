# RoomMate — Split Expenses (Free & Open Source)

**Har koi free me use kar sakta hai.** Roommates, doston aur family ke
beech kharcha baantne ka simple app — group banao, kharcha add karo,
dekho kaun kisko kitna dega, aur UPI se settle karo. No ads, no limits.

![RoomMate Interface](docs/interface.png)

## Features

- Multiple groups + switcher, doston ko sirf naam se add karna, invite code
- 5 split types: Equal, Exact amount, Percentage, Item-by-item, My Treat
- Balance card + debt simplification (sabse kam payments)
- UPI settle-up (GPay/PhonePe/Paytm), partial payment, Undo
- Expense comments + activity feed
- Recurring kharche (rent/bijli) — date aate hi apne aap add
- Trip tab: group chat, who-pays-next wheel, awards, settle celebration
- 3 languages: Hinglish / हिंदी / বাংলা
- Category-wise kharcha insights, CSV + PDF export
- **Ghar 🏠 module** (purane RoomMate MD se): rent ledger (mahine-wise,
  partial/paid, pending summary), food contribution (fixed-daily ₹/din
  ya on-demand), grocery list (tick karke kharcha banao), receipt photo
  attach (group ke sab members ko dikhti hai), WhatsApp payment reminders, Home par Pending Dues card
- Admin role: group banane wala admin — member remove
- Group delete sirf **creator** kar sakta hai (baad me add hua member nahi);
  delete se pehle baki **sab members remove karna mandatory** hai — popup
  remaining members dikhata hai, balance baki ho to pehle settle karna hoga
- Excel (.xls) export + JSON backup export/import (Drive me rakh sakte ho)
- Lightweight, dark/light/system theme
- Paise ka hisaab integer paise me, unit tests ke saath

## Free me chalao

```bash
npm install
npm run dev
```

Browser me khul jayega. Data phone me save hota hai; Settings me
Google sign-in karne par Firebase se sabke phone par live sync hota hai.

## License

MIT — free hai, use karo, badlo, baanto. Bas license notice rakho.

---

## Abhi kya bana hai (v1.2.0)

- Onboarding: naam + UPI ID, 2-step group create, doston ko naam se add
- Invite code + WhatsApp invite share
- Kharcha add: amount-first form, category chips, payer select,
  participants select, equal / exact ₹ / percentage % / My Treat split
- Category-wise kharcha insights + CSV export
- Balance card: "Tumhe milna hai / dena hai"
- Debt simplification: kaun kisko kitna dega, sabse kam payments me
- Settle up: UPI deep link (GPay/PhonePe/Paytm amount bhara khulta hai),
  partial payment, Paid mark, Undo
- Members list with per-member balance aur UPI ID
- Data abhi browser/phone ke localStorage me save hota hai
- Paise ka hisaab integer paise me, unit tests ke saath (`npm test`)

## Chalana kaise hai

```bash
npm install
npm run dev     # browser me khulega
npm test        # money engine tests
npm run build   # production build (dist/)
```

Phone par try karne ke liye `npm run dev -- --host` chalao aur
computer ke IP se phone browser me kholo.

## Tech stack

- React + Vite (Rocky ka existing stack), plain CSS, dark/light theme
- `src/lib/money.js` — split/balance/settle/UPI engine, tested
- `src/lib/household.js` — rent/food/grocery/backup logic, tested
- `src/lib/cloud.js` — Firebase Auth + Firestore live sync (lazy-loaded)
- Aage: Capacitor se Android APK, Play Store release

## Roadmap (spec: RoomMate_SplitSimple_Style_Spec.md)

1. ✅ Account + multiple groups (local version)
2. ✅ Kharcha equal/exact/percentage/item-by-item/My Treat split
3. ✅ Balance + Settle/UPI (partial + undo sahit)
4. ✅ Firebase login + multi-phone sync, invite code se join
5. ✅ Comments, activity feed
6. ✅ Recurring rent/bijli, PDF export, insights + CSV
7. ✅ Trip chat, wheel, awards, celebration (stickers baki)
8. ✅ Hinglish/हिंदी/বাংলা (aur languages + receipt AI scan baki)
9. ⏳ Capacitor Android build, Play Store release

## Privacy rules (SplitSimple se better)

- Public preview hamesha OFF
- Analytics off ka switch milega
- Account delete = data sach me delete
- UPI PIN app kabhi nahi dekhega, paisa hold nahi hoga

## ☁️ Live sync (v1.1.0)

Settings me **Google se sign in** karo — groups Firebase (project
`roommate-98e3a`, free Spark plan) me live sync ho jate hain. Dost
**invite code** se join karke wahi hisaab apne phone par live dekhta hai.
Bina sign in ke app pura local chalta hai (offline bhi).

**Ek baar ke setup steps (developer ke liye):**

1. Firebase Console → Firestore Database → **Rules** me repo ki
   `firestore.rules` file paste karke **Publish** karo (production mode
   locked hota hai, bina rules ke sync nahi hoga).
2. Firebase Console → Authentication → Settings → **Authorized domains**
   me `iamrocky899-sketch.github.io` add karo, warna GitHub Pages par
   Google sign-in block hoga.

## 🏠 Ghar module (v1.2.0)

Group ke andar **Ghar** tab: rent ledger (member × mahina, partial
payment, WhatsApp reminder), food contribution (fixed-daily ya
on-demand, expected vs paid), grocery list (done tick → kharcha
banao). Kharche me receipt photo attach hoti hai (compress karke,
~120KB). Home par **Pending Dues** card. Admin member remove / group
delete kar sakta hai. Excel (.xls) export aur JSON backup
export/import Settings me hai. Deep QA: 23 unit tests (money fuzz
500 random groups sahit) — `npm test`.

## 🧾 Shared receipt photos (v1.3.0)

Koi bhi member receipt photo lagaye to **group ke sab members ko dikhti
hai**. Photo compress hokar (~90KB) Firestore ke
`groups/{groupId}/receipts/{expenseId}` doc me jaati hai — paid Firebase
Storage/Blaze ki zaroorat nahi, sab **₹0** hai. Free Spark Firestore me
1 GiB storage milta hai; ~90KB/photo par lagbhag **10,000 receipts** aa
jayengi. Bina sign-in ke photo phone me rehti hai aur sign-in hote hi
apne aap upload ho jati hai. Kharcha delete karne par receipt bhi cloud
se delete ho jati hai. Dhyan do: iske liye `firestore.rules` ka naya
version Firebase Console me dobara **Publish** karna hoga.
