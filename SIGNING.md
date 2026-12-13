# RoomMate Signing Architecture

Package `com.roommate.app` · version 1.9.0 (191) · set up 2026-12-13.
**No passwords or private keys are in this document or in Git. Ever.**

Distribution target is BOTH direct APK to roommates AND future Google
Play. Both use the **same app-signing certificate**, so a user who
installed the direct APK can later update from Play (and vice versa)
without uninstalling.

## The three keys

| Key | File (outside repo) | Alias | Used for |
|---|---|---|---|
| **App-signing** (permanent) | `~/workspace/tools/roommate-signing/roommate-app-signing.keystore` | `roommate-app-signing` | Direct release APKs. The same certificate is supplied to **Play App Signing** at first Play release, so Play-delivered APKs carry this certificate too. |
| **Upload** | `~/workspace/tools/roommate-signing/roommate-upload.keystore` | `roommate-upload` | Signing AAB files uploaded to Play Console **only**. Never sign a direct APK with it. |
| **Debug** (retained) | `~/workspace/tools/roommate-debug.keystore` | `androiddebugkey` | Local development builds only. |

- App-signing + upload keys: RSA 4096-bit, SHA256withRSA, PKCS12,
  valid 2026-12-13 → 2056-12-05 (beyond 22 Oct 2033 requirement).
- Passwords: strong generated values stored only in
  `~/workspace/tools/roommate-signing/signing.properties`
  (chmod 600, directory chmod 700, outside the repo, gitignored
  patterns in `.gitignore`). PKCS12 note: key password = store password.
- Gradle reads that file (override path with env
  `ROOMMATE_SIGNING_PROPERTIES`). No password is hardcoded in Gradle.

## Certificate fingerprints (public, safe to share)

### App-signing — register in Firebase (runtime Google Sign-In)
- SHA-1: `88:A0:63:4F:F4:BB:3C:F0:C2:49:8E:D7:44:11:CF:7A:76:45:87:0D`
- SHA-256: `FA:46:90:F6:8B:22:58:77:B0:6F:F2:CC:AA:7D:A2:29:1A:C7:46:FD:CC:24:DF:81:A4:B5:CF:70:52:28:C3:1E`

### Upload — do NOT register for runtime sign-in
- SHA-1: `5B:D4:CA:01:10:80:B1:4C:3E:FA:70:F5:5A:BE:56:BC:B5:CE:E7:A7`
- SHA-256: `3F:E1:62:F2:2A:10:43:1E:34:5C:85:7B:DD:CA:8D:8E:E4:4A:B0:37:03:09:3C:53:B6:4E:B3:35:23:C3:3C:FC`
- Play Console shows this as the upload certificate. Users never run
  an APK signed with it, so Firebase does not need it.

### Debug — register in Firebase only if testing debug builds
- SHA-1: `0E:69:F2:C6:C1:C4:F9:72:76:09:55:14:95:DA:E0:9F:1B:02:D4:34`
- SHA-256: `F8:98:DA:38:A7:83:B8:0B:18:22:F6:13:AD:58:E5:78:5F:C2:5C:20:77:1B:B9:81:76:24:AD:C2:A9:0F:79:EC`

## Build commands

```bash
cd android
./gradlew assembleRelease                          # direct APK, app-signing key
./gradlew bundleRelease -Proommate.signing=upload  # Play AAB, upload key
./gradlew assembleDebug                            # debug key
```

Gradle refuses the wrong combination: `assembleRelease` with the
upload key fails, and `bundleRelease` without
`-Proommate.signing=upload` fails. Outputs:
`app/build/outputs/apk/release/app-release.apk`,
`app/build/outputs/bundle/release/app-release.aab`.

## Firebase manual steps (do not skip before sharing the release APK)

Native Google Sign-In checks the **running APK's** certificate against
Firebase. The release APK will not Google-sign-in until its SHA-1 is
registered. Manual steps (nothing was changed automatically):

1. Firebase Console → project `roommate-98e3a` → Project settings →
   Your apps → Android app `com.roommate.app`.
2. **Add fingerprint**: app-signing SHA-1 and SHA-256 above.
   (Optionally also the debug SHA-1 for debug-build testing.
   Do not add the upload fingerprints for runtime sign-in.)
3. Download the fresh `google-services.json`, replace
   `android/app/google-services.json`, rebuild the release APK.
   The web client ID should stay the same; if it changes, also update
   `capacitor.config.json` and `res/values/strings.xml`.
4. Test Google Sign-In on a real phone with the release APK.
   Email/password and guest mode work regardless.

## First Play Store release (future)

1. Create the app in Play Console, enrol in **Play App Signing** and
   choose to supply your own app-signing key: export
   `roommate-app-signing.keystore` per Google's instructions
   (PEPK tool) so Play signs with the **same certificate** as the
   direct APK.
2. Register `roommate-upload.keystore`'s certificate as the upload key.
3. Upload AABs signed with the upload key only.
4. If the upload key is ever lost/compromised, Google can reset it.
   The app-signing key cannot be reset — protect it accordingly.

## Backup & recovery (critical)

Losing the app-signing keystore or its password means: direct-APK
users can never update in place again, and Play App Signing with the
same certificate becomes impossible. Treat it like a bank locker key.

- Keep **at least two offline copies** of the whole
  `roommate-signing/` folder (both keystores + `signing.properties`)
  plus `roommate-debug.keystore`: e.g. an encrypted USB drive at home
  and an encrypted archive (7z/zip with a strong passphrase kept in a
  password manager) in a second location.
- Store the passwords also in a password manager, separate from the
  keystore copies where possible.
- Never email/chat/cloud-drive the raw keystores or passwords
  unencrypted. Never commit them to Git (`.gitignore` blocks
  `*.keystore`, `*.jks`, `signing.properties`, etc. — verify with
  `git status` before every push).
- Recovery = restore the folder to
  `~/workspace/tools/roommate-signing/`, chmod 700/600, rebuild.
  Verify with the fingerprints above before releasing anything.

## User migration (debug-signed → app-signing-signed)

Earlier shared APKs were debug-signed (and that debug key itself
changed once), so Android will refuse to install the new release APK
over them ("app not installed" / signature mismatch). One-time steps
for each user:

1. Open the old app, sign in (Google/email) and confirm
   Settings → Cloud Sync shows a recent "Last backed up" time.
   Guests: use Settings → Backup file export first.
2. Uninstall the old RoomMate.
3. Install the new release APK.
4. Sign in with the same account — groups, personal expenses and
   settings restore from the account backup. Guests import the
   backup file.
5. From now on updates install in place: every future direct APK and
   the Play version share this app-signing certificate.

## Verified 2026-12-13

- 105/105 tests pass; production web build succeeds.
- Release APK (5.2 MB): `apksigner verify` OK (v1+v2), signer =
  app-signing cert above, package `com.roommate.app`, 1.9.0/191.
- Release AAB (5.0 MB): `jarsigner -verify` OK, signer = upload cert
  above, package `com.roommate.app`, version 1.9.0.
- Debug APK still signs with the retained debug cert.
- No physical-device test was performed.
