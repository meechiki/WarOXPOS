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
Pure billing module and test suite. UI, Firebase, authentication, persistence and payment verification are not implemented yet.
Run tests with Node.js 20+: `node --test tests/billing.test.mjs`.

## Proposed stack
Next.js, TypeScript, Tailwind, Firebase Auth, Firestore and Cloud Functions. Separate from WarOXGuide.
Pending: Save Pass rules, real stock/barcodes, approval thresholds, K SHOP API access, production configuration. Pilot alongside Sheets before cutover.
