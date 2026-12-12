// RoomMate Terms & Conditions — single source for the in-app page and TERMS.md.
// Developer: Rakibul Islam (Rocky). Keep TERMS.md in sync with this file.

export const TERMS_META = {
  title: 'RoomMate — Terms & Conditions',
  effectiveDate: '12 December 2026',
  version: '1.3.1',
  developer: 'Rakibul Islam (Rocky)',
  contact: 'https://github.com/iamrocky899-sketch/roommate',
};

// Short Hinglish summary shown at the top. The full English text below it
// is the actual agreement; if the two ever differ, the English text wins.
export const TERMS_SUMMARY_HINGLISH = [
  'RoomMate bilkul free aur open-source (MIT) hai — koi ads nahi, koi charge nahi.',
  'Ye sirf hisaab-kitab ka tool hai. Paisa RoomMate ke paas kabhi nahi aata — UPI payment tumhare apne UPI app se hota hai. Pay karne se pehle amount aur naam khud check karo.',
  '**Kisi bhi financial len-den, nuksaan, galat payment, fraud ya members ke beech paise ke jhagde me developer (Rakibul Islam / Rocky) ka koi role nahi hai aur koi zimmedari nahi hai. Saara len-den users ke beech seedha unke apne UPI/bank se hota hai — paisa app ya developer ke paas kabhi aata-jata nahi.**',
  'Google sign-in optional hai. Bina sign-in data sirf tumhare phone me rehta hai; sign-in karne par group ka data Firebase (Google) par sync hota hai aur sirf group members ko dikhta hai.',
  'Receipt photo group ke sab members ko dikhti hai — koi sensitive document (Aadhaar, bank paper wagera) upload mat karo.',
  'Invite code jise doge, wo group me aa sakta hai — code soch-samajh kar share karo.',
  'Group sirf banane wala (creator) delete kar sakta hai, wo bhi sab members ko remove karne ke baad. Delete hua data wapas nahi aayega, isliye apna backup (Export) khud rakho.',
  'App "jaisa hai" waisa milta hai, bina warranty ke. Members ke beech ke jhagde/payment ki zimmedari developer ki nahi hai.',
];

export const TERMS_SECTIONS = [
  {
    heading: '1. About RoomMate',
    body: [
      'RoomMate is a free expense-sharing app developed by Rakibul Islam (Rocky). It helps roommates, friends, family and small groups record shared expenses, split bills, keep rent, food-contribution and grocery ledgers, attach receipt photos, and calculate who should pay whom to settle up.',
      'By using RoomMate you agree to these Terms. If you do not agree, please do not use the app.',
    ],
  },
  {
    heading: '2. Free and open source',
    body: [
      'RoomMate is free to use. There are no ads, no subscription and no charges for using the app.',
      'The source code is open source under the MIT License, available at https://github.com/iamrocky899-sketch/roommate. You may use, copy, modify and share the code under that licence.',
      'The developer may add, change or remove features in future versions. If a future version ever introduces a paid feature, it will be clearly shown in the app before you are asked to pay anything; nothing will be charged silently.',
    ],
  },
  {
    heading: '3. RoomMate does not handle money',
    body: [
      'RoomMate is only a record-keeping and calculation tool. It is not a bank, wallet, payment service or money-transfer service. The developer never receives, holds or moves your money.',
      'When you settle up, payment happens inside your own UPI app (such as Google Pay, PhonePe, Paytm or your bank app) through a UPI link or QR code that RoomMate prepares. RoomMate does not see your UPI PIN and cannot complete, reverse or refund a payment.',
      'Before paying, always check the amount and the payee name/UPI ID yourself. If you pay the wrong person or the wrong amount, RoomMate and the developer cannot recover it for you.',
      'Balances shown in the app depend on the entries members make. The developer is not a party to any transaction, loan, rent arrangement or dispute between members, and is not responsible for settling disagreements within a group.',
      '**To be absolutely clear: the developer (Rakibul Islam / Rocky) has no role in, and no responsibility or liability for, any financial transaction, loss, wrong or mistaken payment, fraud, or money dispute between members or any other users. RoomMate is only a record-keeping tool. Money never passes through the app or the developer — every payment happens directly between users through their own UPI/bank accounts. Any claim about money paid, owed, lost or disputed is solely between the users involved.**',
    ],
  },
  {
    heading: '4. Account and your data',
    body: [
      'Google sign-in is optional. Without sign-in ("local mode"), your data stays on your own device/browser. If you clear the browser data, uninstall, or lose the device, local data can be lost — export a backup regularly (Settings → Export / JSON Backup).',
      'If you sign in with Google, cloud sync stores your groups, expenses, ledgers, chat and receipt photos in Firebase (a Google service), in the asia-south1 (Mumbai) region, so the same group can be seen on members\' phones.',
      'Group data and receipt photos are accessible only to members of that group. There is no public preview of groups.',
      'Anyone who has a group\'s invite code and signs in can join that group and see its data. Sharing the invite code is your responsibility — share it only with people you trust, the same way you would share a house key.',
    ],
  },
  {
    heading: '5. Receipt photos',
    body: [
      'A receipt photo you attach to an expense is visible to all members of that group. Do not upload sensitive documents such as Aadhaar/PAN cards, bank statements, passwords or anything you would not show your group members.',
      'You are responsible for the photos and content you add. Do not upload anything unlawful, harassing or belonging to someone else without their permission.',
    ],
  },
  {
    heading: '6. Your responsibilities',
    body: [
      'Enter correct amounts, names and UPI IDs, and check calculations before paying.',
      'Use RoomMate only for lawful purposes. Do not use it for fraud, harassment, threats, or to record transactions that are illegal.',
      'Respect other members\' privacy. Do not share another member\'s personal information, balances or receipt photos outside the group without their permission.',
      'Keep your Google account and device secure. Anyone who can use your signed-in device can see and change your groups.',
      'Keep your own backup of important records using the export options. The developer does not guarantee that data will never be lost.',
    ],
  },
  {
    heading: '7. Group rules',
    body: [
      'The person who creates a group is its creator/admin. Only the creator can delete the group; members who joined later cannot delete it.',
      'Before a group can be deleted, all other members must first be removed. A member with a pending balance must settle up before they can be removed.',
      'The creator/admin may remove members. A removed member loses access to the group; past entries may remain in the group history so the accounts stay correct.',
      'Deleting a group, an expense, a receipt or your data may be permanent and unrecoverable. There is no undo guarantee and no recovery service.',
    ],
  },
  {
    heading: '8. Privacy summary',
    body: [
      'RoomMate does not sell your data, does not show ads, and does not include advertising or analytics trackers. Your data is used only to run the app and, if you sign in, to sync your groups between members.',
      'If you use cloud sync, Google (Firebase Authentication and Cloud Firestore) processes and stores the data on the developer\'s behalf, under Google\'s own terms and privacy policy.',
      'You can delete the data stored on your device at any time from Settings → Delete data. Deleting a group removes its cloud data as described in section 7. For any privacy question, contact the developer through the GitHub page below.',
    ],
  },
  {
    heading: '9. Availability and changes to the service',
    body: [
      'RoomMate runs on free-tier services. Sync or other features may be slow, limited or temporarily unavailable if free quotas are reached, if Firebase/Google services are down, or if you have no internet connection. Offline entries sync when connectivity returns, but simultaneous edits on two phones may overwrite each other.',
      'The developer may change, suspend or stop the app or any feature at any time, with or without notice. Export your data regularly if it matters to you.',
    ],
  },
  {
    heading: '10. No warranty and limitation of liability',
    body: [
      'RoomMate is provided "as is" and "as available", without warranty of any kind, express or implied, including fitness for a particular purpose and accuracy of calculations.',
      'To the maximum extent permitted by law, the developer is not liable for any loss arising from use of the app — including wrong entries, wrong or mistaken payments, financial loss, fraud by any user or third party, lost data, money disputes between members, or service unavailability. Nothing in these Terms limits liability that cannot be limited under applicable law.',
    ],
  },
  {
    heading: '11. Age',
    body: [
      'RoomMate is meant for users aged 18 or above. If you are under 18, use the app and make any payments only with the consent and supervision of a parent or guardian.',
    ],
  },
  {
    heading: '12. Changes to these Terms',
    body: [
      'These Terms may be updated from time to time, for example when features change. The updated version will be published in the app and in the GitHub repository with a new effective date. Continuing to use RoomMate after an update means you accept the updated Terms.',
    ],
  },
  {
    heading: '13. Governing law and contact',
    body: [
      'These Terms are governed by the laws of India.',
      'Developer: Rakibul Islam (Rocky). For feedback, bug reports or questions about these Terms, contact through GitHub: https://github.com/iamrocky899-sketch/roommate',
    ],
  },
];
