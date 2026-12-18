# Shopfin POS

POS for "Shopfin", a household-goods shop where items start at 20 baht. There are 2 branches.
The user writes in Thai and is new to Git/Node. Reply in Thai, in short plain language.
Staff mostly scan barcodes or type a price into the barcode box (there is no price keypad; the owner had it removed).

## Hosting / deploy
- Static site, no build step: `index.html`, `style.css`, `app.js`, `bills.js`, `cloud.js`, `firebase-config.js`, `melody-*.png`, `pos/index.html` (redirects to root).
- Repo https://github.com/Ainlucar/POS-for-shopfin, served by GitHub Pages at https://ainlucar.github.io/POS-for-shopfin/
- **Always push to both branches:** `git push origin main && git push origin main:gh-pages`
- Commit as `user.name=Ainlucar`, `user.email=155597206+Ainlucar@users.noreply.github.com`. Never use the user's private email.
- `.impeccable/` is gitignored and must not be committed.
- `index.html` loads local CSS/JS with `?v=<version>`. Bump it on every change to those files. GitHub Pages caches files for about 10 minutes, and a new `index.html` with an old cached `cloud.js` hangs on "กำลังเชื่อมต่อ…".

## Architecture
- `app.js`: classic script, all UI except the three bill pages.
  - `RENDER` maps each view to its draw function. `go(view)` switches pages. `canSee(view)`: staff get only `sell` and `debt`.
  - Sell page is 50/50 above 1180px. `renderBoard()` fills the area above the total: debts, held bills, tap-to-add products (starred first).
  - Sell-page keys: F2 member, F4 qty, F8 barcode, F9 product search, F10 add line, Ctrl alone = pay.
  - Cart items carry `code` and `note`; lines with a different note stay separate. Keyed prices use pid `price-<n>`.
  - Cash drawer: `kickDrawer()` prints a short slip (or the receipt) after every cash payment; the receipt-printer driver opens the drawer. Mode is per device in localStorage `shopfin-drawer` (`slip | receipt | off`; touch devices default to `off`). Needs the driver's Cash Drawer option and Chrome `--kiosk-printing` to skip the print dialog.
  - Product import: `readTable()` detects the format from file content (.xlsx, .xls, HTML saved as .xls, CSV; UTF-8 or windows-874). SheetJS 0.20.3 loads from its CDN only when needed. `importDlg()` lets the user check the column mapping first.
  - `printHtml(html, a4)` sets the `@page` size through `#pageCss`. Do not put an `@page` rule in `style.css`.
  - Global state `S` holds the open shop: settings, products, bills, held, shifts, debtPays, seq, cart.
  - `save()` calls `CLOUD.save()`.
  - Globals: `ROLE` (`'admin' | 'staff'`), `SHOP` (`'tsh' | 'dmk'`), `isAdmin()`, `paintRole()`, `ownerGate(fn)`.
- `bills.js`: classic script, loaded after `app.js`. Admin pages `bills`, `detail`, `daily`, built by the shared `page()` helper, plus `doVoid` and `editBill`.
  - Deleting a bill means voiding it: the bill stays, struck through, and its stock is returned. Edits keep the old total in `b.edits`.
  - `CLOUD.range(shop, from, to)` reads bills once per request, at most 92 days. If it returns `live: true`, use `S.bills` instead.
- Icons come from the SVG sprite in `index.html`: `ico('name')` in JS. Emoji are only for products and cheer messages.
- `cloud.js`: Firebase JS SDK 13.5.0, dynamic `import()` from gstatic. Exposes `window.CLOUD`.
  - Login is username + password; email = `username@pos-for-shopfin.firebaseapp.com`. No real email is ever sent.
  - `push()` diffs `S` against `base` maps and writes changes.
  - Products must stay fast at 5,000+ items: the listener applies `docChanges()` only, `same()` compares fields, more than 50 writes go out as batches of 400, and lists draw 60/100 rows with a "more" button. `CLOUD.ready` is false until the first product snapshot; do not treat a barcode as unknown before that.
  - Stock is written as `increment(delta)`.
  - New bills go to `outbox` (localStorage) and are removed once the server acknowledges them. Staff devices keep only debt bills after sending.
  - Admin bill listeners: since yesterday, all debt bills, plus any day opened in the report (`needDay`).
  - `totals(day)` returns both shops' totals.
  - `adopt()` keeps object identity across snapshots. Watch out for the `o === d` case.
  - Firestore uses `persistentLocalCache` (IndexedDB), so queued writes such as stock increments survive an offline reload. Admin logout runs `logout()`, which clears that cache unless writes are still pending.
  - No service worker yet: a reload with no internet at all cannot load the page.
- localStorage keys:
  - `shopfin-cloud:{uid}:{shop}`: cart, held, seq, outbox, settings cache (products live only in Firestore's own cache)
  - `shopfin-me:{uid}`: profile cache for offline use
  - `shopfin-shop`: admin's last shop
  - `shopfin-pos-v2`: old pre-login data, used only by the migrate button
- Bill number: `T|D + yymmdd + '-' + 2-char uid tag + 2-char device tag + '-' + seq`. The device tag is random and stored in `shopfin-device`. Bills made before `642b684` have no device tag.

## Firebase (project `pos-for-shopfin`, Spark plan, Firestore in asia-southeast3 Bangkok)
- Data:
  - `users/{uid}` = `{role, shop?, user, name}`
  - `meta/owner` = `{uid}`: first admin, created once via a batch
  - `shops/{tsh|dmk}`: `{settings}`, with subcollections `products`, `bills`, `shifts`, `debtPays`
- Shops: `tsh` = ทุ่งสองห้อง, `dmk` = ดอนเมือง.
- `firestore.rules` is the real access control.
  - Staff: read own-shop settings and products, create own bills (`by` = uid, `void` = null), update product `stock` only.
  - Staff may list debt bills (`pay.method == 'debt'`) of their own shop, view only. The owner asked for this on 2026-12-18.
  - Staff must NOT read other bills, sales, shifts, debt payments or other users. This is a hard requirement from the owner.
  - If the published rules do not allow the debt list yet, `CLOUD.debtErr` is true and the page says so. Publish rules before pushing code that needs them.
- Rules are published by hand: Firebase console > Firestore > Rules. Set the CodeMirror text via `.cm-content.cmView.view.dispatch`, then click Publish.
- Free-tier limits: 50k reads and 20k writes per day. Avoid listeners over all bills.

## Testing
- Emulator test harness lives in the scratchpad (`fbtest/`, with `rules.test.js` covering 63 rule checks). Recreate it if missing:
  `npm i -D firebase-tools@14 @firebase/rules-unit-testing firebase`
- Java: `C:\Program Files\Microsoft\jdk-21.0.13.103-hotspot` (firebase-tools 15+ needs Java 25; set `JAVA_HOME` and `PATH` before `npx firebase emulators:...`).
- Local preview: `.claude/launch.json` "pos" serves http://localhost:8765. Add `?emu` to use the emulators (auth 9099, firestore 8080) instead of real Firebase.
- Never create test data on the real Firebase.
- Offline tests: run auth and Firestore emulators as separate processes (Firestore-only config uses hub port 4401), so you can stop Firestore alone. Restarting the auth emulator signs the browser out; that only happens in the emulator.

## Rules for working here
- After each task, append a Thai summary to `C:\Users\sayomes\Documents\POS PROJECT\POS for shopfin - บันทึกงาน.md`. Read it first; never overwrite it.
- Never type real passwords; the user enters them.
- Ask before accepting Google/Firebase terms.
- Keep the My Melody light theme (pink, Mitr + Noto Sans Thai).
- Staff screens must never show sales figures. Cheer messages are shown instead of sales stats.
