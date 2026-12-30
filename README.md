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

## Inventory demo

Open **สต็อกสินค้า** for the catalog, receiving, counting, and history. Front and reserve balances are combined into one balance, with the change recorded in inventory history. Historical receipts and lot expiry dates are preserved.

- Enter a barcode in Sales to see the product and its category, then press Enter or select the product to add it to the bill. Product cards show category labels. In the catalog each row has direct actions for edit, archive/restore, product history, and barcode labels. Archived products keep their stock and history. Find them using the **ลบออกจากรายการ** status filter.
- To receive goods, enter the delivery date and store, then scan or select the products and confirm quantities. An unknown barcode opens the short product form with the code filled in. Repeated scans of an existing product add units to the receipt draft. Receiving unit, purchase cost, and expiry are optional per line.
- Sales use the combined balance and post inventory movements after payment. Selling more than the recorded quantity requires staff confirmation. Existing expiry restrictions are still applied to known lots. Staff verify the actual item at checkout.
- To count stock, scan or select products and enter the total physically counted across the shop and back room in each row. Save the rows as one count. A later stock movement requires reviewing the affected item. Managers and administrators can confirm directly. Staff counts follow the adjustment approval threshold set by the Owner or IT Administrator.
- Use synthetic data. Records stay in the current browser profile. The prototype uses browser storage and Web Locks.

- Catalog import accepts CSV or the first worksheet of XLSX, including files exported from Google Sheets. Required headers are `sku`, `name`, `category`, `price`, and `baseUnit`. A category must already exist. Optional headers include `id`, `barcode`, `averageCost`, `stock`, `reserveStock`, `conversions`, `lowThreshold`, `expiryAlertDays`, and `isActive`. Enter base quantities as whole numbers and conversions as `ลัง=24; แพ็ก=6`. Opening movements are created for accepted positive quantities. Existing products and duplicate IDs, SKUs, or barcodes are not overwritten.
- The catalog and movement tables export filtered records as CSV. Scanning in Sales and Inventory uses a keyboard-mode barcode scanner with Enter after the code. Internal printable labels use Code 128.

## Finance demo

Open **การเงิน** for the four account balances, daily transactions, and the everyday receive, pay, and transfer-check actions. **งานการเงินเพิ่มเติม** contains charts, account management, payables, and approvals. Account labels identify board games and cards or snacks and drinks. The payment screen collects the method for each business unit. Earlier table receipts without a payment method appear in **บัญชีเงินและการโอน** for manual allocation. Opening balances are entered by the Owner.

In **สต็อกสินค้า → รับสินค้าเข้า**, open **การชำระเงิน (ถ้ามี)** to connect a receiving document to Finance immediately. Receivings saved without payment details appear in the Finance payables queue. Record amounts actually paid separately from expense approval. Purchases affect inventory and cash when applicable. Product costs enter the margin calculation from the sale receipt's cost snapshot.

Owner settings are in **รายการรออนุมัติ**. The expense threshold and Save Pass recognition policy start unset. Shared expenses stay at shop level until the approver supplies an allocation. Save Pass cash receipts stay deferred until an applicable Owner-confirmed policy recognizes usage or elapsed days.

Reconcile manually with a statement closing balance, or import CSV/XLSX with `date`, `amount`, and optional `reference` headers. Use ISO dates and signed amounts with money out negative. Export CSV, Excel, and Thai reports through the browser's print dialog. Finance uses browser-local demo storage and client-side roles. Cash closing uses the same transaction records and account IDs.

## Cash opening and closing demo

Open **เปิด-ปิดยอด** and enter the counted cash for both drawers. The POS accepts registered sales and check-ins after opening. The opening date stays attached to receipts for the business day when it runs past midnight. Finish the previous business day before opening a new one. The seeded demo has sample table sessions which can be settled after opening.

Before closing, settle active tables, held bills, carts, and payments. Enter the cash and transfer counts before viewing the expected amounts. Recounts preserve the earlier attempts. Differences require a reason for each affected account. At closing, keep cash, record a withdrawal, confirm a deposit, or leave a deposit pending until it reaches the bank. Withdrawals as capital or approved expenses use Finance permissions and accounting. Corrections are reviewed separately from the closing snapshot.

History supports CSV, Excel, and print-to-PDF, and closed rounds have a summary to copy to LINE. Statement checks, deposits, and LINE sharing are manual, and reminders appear while the POS is open. The prototype stores counts and optional evidence in the current browser profile, with no shared server or background notifications.

## Game rental 06B

Open **เช่าบอร์ดเกม**. The bundled catalog lists the 236 games in the public WAROX Guide library at https://warox-guide.web.app/?view=library as of December 30, 2026. An owner can select **ซิงก์จาก Guide** to refresh the list from the same public catalog. Sync uses the existing game IDs and keeps local rental settings and boxes. CSV/XLSX imports are also supported. Configure the rental fee and register each physical copy before booking it. The table module has no copy-level checkout, so verify availability at handover.

Use reservations for advance amounts and rental orders for pick-up. The existing payment screen accepts cash, bank transfer, or split payment after opening the cash day. Confirm the copy and inspect its condition before handover. Rental copies have their own inventory statuses. Return selected boxes, compare condition, then collect extra charges or request approval and record the actual deposit refund.

Finance separates actual receipts from deferred rental fees, advances, and deposit liabilities. Charges covered by the already-held deposit add revenue without generating a second cash inflow. Closing counts rental cash and reconciles bank receipts and bank refunds separately. Rental receipts and return slips support browser printing, and reminder text can be copied for manual sending.

Rental income recognition remains pending until the Owner approves a policy. The default late-day workflow asks staff to confirm the day count and record a reason. Existing paid reservations and unused time require a manual decision for cancellations, no-shows, or early returns. Renewal estimates use the original rate pending Owner confirmation. Private contact data stays in the browser-local prototype. No automatic messaging, banking or Guide sync is enabled.
