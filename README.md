# RoomMate — Split Expenses (Free & Open Source)

**Har koi free me use kar sakta hai.** Roommates, doston aur family ke
beech kharcha baantne ka simple app — group banao, kharcha add karo,
dekho kaun kisko kitna dega, aur UPI se settle karo. No ads, no limits.

![RoomMate Interface](docs/interface.png)

## Features

- Group banana, doston ko sirf naam se add karna, invite code
- 4 split types: Equal, Exact amount, Percentage, My Treat
- Balance card + debt simplification (sabse kam payments)
- UPI settle-up (GPay/PhonePe/Paytm), partial payment, Undo
- Category-wise kharcha insights, CSV export
- Lightweight: poora build ~244 KB, dark mode support
- Paise ka hisaab integer paise me, unit tests ke saath

## Free me chalao

```bash
npm install
npm run dev
```

Browser me khul jayega. Data abhi browser me save hota hai;
Firebase multi-phone sync jald aa raha hai.

## License

MIT — free hai, use karo, badlo, baanto. Bas license notice rakho.

---

## Abhi kya bana hai (v0.2 — Modules 1–3 + split types)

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

- React + Vite (Rocky ka existing stack), plain CSS, dark mode support
- `src/lib/money.js` — split/balance/settle/UPI engine, tested
- Aage: Capacitor se Android APK, Firebase Auth + Firestore se
  multi-phone sync, Cloudflare Workers backend

## Roadmap (spec: RoomMate_SplitSimple_Style_Spec.md)

1. ✅ Account + Group (local version)
2. ✅ Kharcha equal/exact/percentage/My Treat split (item-by-item baki)
3. ✅ Balance + Settle/UPI (partial + undo sahit)
4. ⏳ Firebase login + multi-phone sync, invite link se join
5. ⏳ Exact/percentage/item split, my treat, comments, activity feed
6. ⏳ Recurring rent/bijli, PDF export (insights + CSV ho gaya)
7. ⏳ Trip chat, wheel, awards, stickers
8. ⏳ 9 languages, receipt AI scan
9. ⏳ Capacitor Android build, Play Store release

## Privacy rules (SplitSimple se better)

- Public preview hamesha OFF
- Analytics off ka switch milega
- Account delete = data sach me delete
- UPI PIN app kabhi nahi dekhega, paisa hold nahi hoga
