# craftandboard.com

The Craft & Board store. Its own company, its own code, its own server.

- Products, prices and shelf counts come from FieldMetriQ's Connect API using this store's key (FieldMetriQ › Settings › Websites & API). The store keeps its own copy, so it keeps selling if FieldMetriQ is down.
- Payments (STORE-2) go to Craft & Board's own Stripe account.
- The old ops-platform code that used to live here is in git history before the STORE-1 commit (tag `archive/old-platform`).

## Run it

    npm install
    FIELDMETRIQ_KEY=fmq_live_... npm run dev

Open http://localhost:3000

## Railway variables

- `FIELDMETRIQ_KEY` — the key from FieldMetriQ. Never put it in the browser or in git.
- `FIELDMETRIQ_API` — optional, defaults to https://fieldmetriq.com/api/connect/v1

## Checkout (STORE-2)

Checkout runs on Craft & Board's own Stripe account. It stays off ("Checkout opens soon") until all three are set in Railway: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `DATABASE_URL`.

- `POST /checkout` — cart (SKUs + quantities only) → Stripe Checkout page. Prices come from the catalog.
- `POST /stripe/webhook` — Stripe event `checkout.session.completed`; signature checked.
- `GET /thanks` — order confirmation; clears the cart.
- Paid orders sit in table `cb_order` and are sent to FieldMetriQ (`POST /api/connect/v1/orders`, Idempotency-Key = order number) every 3 minutes until FieldMetriQ accepts them. Only the ship-to goes over — no card, no email.
