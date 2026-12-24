# Exhibition Billing Patch — 24 December 2026

## What changed
- Billing counter now has exactly two payment choices: **Cash / UPI** (one recorded-manual-payment option) and **Razorpay Payment Link**.
- Razorpay uses a hosted, fixed-amount Payment Link instead of the account-dependent QR-code resource. The final payable amount is sent in paise from the server-calculated order total.
- The customer bill page offers the Razorpay link and verifies Razorpay's signed return callback server-side. The webhook also verifies the Payment Link and captured payment directly with Razorpay before using the same atomic payment/inventory reconciliation RPC as the storefront.
- Fixed/percentage staff discounts are calculated by PostgreSQL from the catalog prices. Order totals, payment amount, line totals, line-level discount snapshots and GST snapshots are updated together. The original `price_snapshot` remains the catalog price for auditability.
- Manual Cash / UPI uses a single database transaction to settle the existing payment row, inventory movement, and confirmed order status together; it does not insert a duplicate payment row.
- Admin order exports retain sales channel, exhibition name, payment mode, order discount and allocated line-item discount.

## Required Supabase step
Before deploying this code, run this migration in the Supabase SQL Editor:

`supabase/migrations/20261224000001_counter_payment_links_and_discounts.sql`

The migration is additive. It creates a counter-order wrapper around the existing shared `create_order_with_inventory_reservation` function and a transactional Cash / UPI settlement function. It does not replace the online checkout RPC.

## Required Razorpay Dashboard step
In **Account & Settings → Webhooks**, keep the existing webhook URL configured as:

`https://vkvastram.in/api/payment/webhook`

Subscribe to **`payment_link.paid`** in addition to the events already used by online checkout. Keep the webhook secret in Render as `RAZORPAY_WEBHOOK_SECRET` (the webhook secret is separate from `RAZORPAY_KEY_SECRET`). The bill page callback can verify a returning customer even if a webhook is delayed, but the webhook is the server-to-server backup.

## Required Render environment
Ensure these existing values are set and match the same Razorpay account/mode:
- `RAZORPAY_KEY_ID`
- `RAZORPAY_KEY_SECRET`
- `RAZORPAY_WEBHOOK_SECRET`
- `SITE_URL=https://vkvastram.in`

Do not put the Razorpay secret in any `VITE_` variable or browser code.

## Inventory and reconciliation behavior
- Cash / UPI: stock is confirmed immediately and the order/payment are marked captured/confirmed.
- Razorpay Payment Link: stock is reserved for the existing 30-minute counter hold. Only a verified captured payment confirms/deducts stock. The unpaid-order sweeper releases expired reservations as it does for online checkout.
- For a past sale, only Cash / UPI is allowed; the existing stock-adjustment checkbox is retained.

## Verification still required in the live account
A ZIP cannot execute a Supabase migration or create a Razorpay Dashboard webhook subscription. After applying the migration and deploying, test a small live amount, verify the link's amount equals the bill total, confirm the order changes to Paid / Confirmed, and check that the variant stock decreases once. Also test the Cash / UPI path and an expired unpaid link before exhibition use.
