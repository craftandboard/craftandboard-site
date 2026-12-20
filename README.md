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
