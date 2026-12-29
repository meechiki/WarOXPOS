# WAROX POS

Development only — not ready for live payments.

## Design baseline
Approved WarOX-POS(6).pdf, 13 desktop screens: Login, Dashboard, Sales, Payment, Customer Check-in/out, Tables, Membership, Inventory, Finance, Cash Reconciliation, Reports, Settings, Audit Log. Preserve navy sidebar, light workspace, blue primary and green confirmation buttons. F2 Sales, F3 Check-in/out.

## Updated requirements
- 7 regular tables (8–12 seats), 1 Private (8–10 seats), same rates; reservation recommended, walk-in only if compatible with bookings.
- General includes university students; hourly 50 THB, grace 10 minutes. School students hourly 50 THB, grace 15 minutes. Grace each hour, extra 50 THB, cap 200 THB.
- School student promotion weekdays 14:00–19:00, 100 THB, late arrivals allowed until 19:00; after 19:15 add 50, after 20:15 cap 200.
- Alerts five minutes before nominal end and grace end; stop hourly alerts at cap.
- Separate boardgame/card and food/drink cash boxes and bank accounts.
- Server-side authorization, atomic payment and stock changes, idempotency, append-only audit events, blind cash count, backup and restore.
- No production customer data or secrets in repository.

## Current status
The GitHub Pages demo runs from `index.html`. Run it locally with `python3 -m http.server 3000` and open `http://localhost:3000`. Run the billing and membership tests with Node.js 20+ using `npm test`.

## Membership and Save Pass demo

- Register a member and sell a pass from **สมาชิก**. The existing payment screen activates the pass after confirmation and records the receipt as Membership / Save Pass in the boardgame account. Transfers use manual confirmation in the demo.
- In **โต๊ะและลูกค้า**, open **ใช้ Save Pass** for each applicable tag. The pass is reserved at check-in and used at successful checkout. Select food, drinks, or other items from a tag's details. For group checkout, the payment screen keeps boardgame and food receipts separate.
- Eligibility uses Bangkok time. Check-in is available from 10:00 through 23:00 on eligible days. The expiration date is the calendar-month anniversary of the purchase and is usable through that day's closing time. A holiday follows the rules for its weekday. A same-day return reuses the original pass, including when the earlier checkout used the last visit.
- Owner and IT Administrator can edit and import members. Managers can restore a deducted visit, and administrators can do so as well. The original usage and the restoration both remain in history.
- For Google Sheets migration, export CSV or XLSX and use the import preview. The demo reads the first Excel worksheet, uses the first row as column headers, and accepts up to 5,000 records. Import one member and up to one existing package per row. The required columns are `name` and `phone`. Optional columns are `memberId`, `createdDate`, `packageId`, `purchaseDate`, `expiryDate`, and `remainingVisits`. Use A, B, or C for the package, YYYY-MM-DD for dates, and text formatting for phone numbers with a leading zero. A package requires an expiry date. A finite package also requires a remaining visit count.
- Use synthetic data. Records stay in the current browser profile. Web Locks serialize writes across tabs on the same origin. Use HTTPS or localhost with a Web Locks-capable browser for writes. The demo roles and payment confirmations run in the browser.
- Excel import uses the bundled SheetJS Community Edition 0.20.3, distributed under the [Apache 2.0 license](src/vendor/SheetJS-LICENSE.txt).

## Proposed stack
Next.js, TypeScript, Tailwind, Firebase Auth, Firestore and Cloud Functions. Separate from WarOXGuide.
Pending: real stock/barcodes, approval thresholds, K SHOP API access, production configuration. Pilot alongside Sheets before cutover.
