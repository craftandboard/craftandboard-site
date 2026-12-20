// STORE-2 — checkout on Craft & Board's own Stripe; orders kept here and handed to FieldMetriQ.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import Stripe from "stripe";
import { newDb } from "pg-mem";
import { buildApp } from "../server.js";
import { createOrders } from "../src/orders.js";
import { createSender } from "../src/fieldmetriq.js";
import { priceCart, sessionParams } from "../src/checkout.js";
import { presentProduct } from "../src/present.js";

const RAW = [
  { id: "p1", kind: "part", name: "Round-Top Acorn Nut", variants: [
    { sku: "CB-BH-ACN-58-ASA-DBR-12", options: { finish: "Desert Brass" }, packQty: 12, priceCents: 2499, onHand: 34 },
    { sku: "CB-BH-ACN-58-ASA-MBK-24", options: { finish: "Forge Black" }, packQty: 24, priceCents: 4499, onHand: 0 } ] },
];
const PRODUCTS = RAW.map(presentProduct);
const catalog = { get: async () => PRODUCTS, find: async () => null, status: () => ({}) };
const WHSEC = "whsec_test_" + "x".repeat(24);
const realStripe = new Stripe("sk_test_fake");

function fakeStripe() {
  const made = [];
  return {
    made,
    webhooks: realStripe.webhooks,
    checkout: { sessions: {
      create: async (params, opts) => { made.push({ params, opts }); return { id: "cs_test_" + "a".repeat(20) + made.length, url: "https://checkout.stripe.com/c/pay/x" }; },
      retrieve: async () => null,
    } },
  };
}
function db() { const { Pool } = newDb().adapters.createPg(); return new Pool(); }
function serve(app) { return new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); }); }
const url = (s, p) => `http://127.0.0.1:${s.address().port}${p}`;
function signed(event) { const payload = JSON.stringify(event); return { payload, header: realStripe.webhooks.generateTestHeaderString({ payload, secret: WHSEC }) }; }
function paidEvent(number, sessionId, total = 5793) {
  return { id: "evt_1", type: "checkout.session.completed", data: { object: {
    id: sessionId, client_reference_id: number, payment_status: "paid", amount_total: total,
    customer_details: { email: "buyer@example.com", name: "Pat Buyer" },
    shipping_details: { name: "Pat Buyer", address: { line1: "1 Main St", city: "Henderson", state: "NV", postal_code: "89074", country: "US" } },
    total_details: { amount_shipping: 795, amount_tax: 0 } } } };
}

test("prices come from the catalog, never the browser", () => {
  const r = priceCart([{ sku: "CB-BH-ACN-58-ASA-DBR-12", qty: 2, priceCents: 1 }], PRODUCTS);
  assert.equal(r.ok, true);
  assert.equal(r.lines[0].priceCents, 2499, "browser's priceCents ignored");
  assert.equal(r.subtotalCents, 4998);
  assert.equal(priceCart([], PRODUCTS).ok, false);
  assert.equal(priceCart([{ sku: "NOPE", qty: 1 }], PRODUCTS).ok, false);
  assert.equal(priceCart([{ sku: "CB-BH-ACN-58-ASA-DBR-12", qty: 0 }], PRODUCTS).ok, false);
  assert.equal(priceCart([{ sku: "CB-BH-ACN-58-ASA-DBR-12", qty: 500 }], PRODUCTS).ok, false);
  const twice = priceCart([{ sku: "CB-BH-ACN-58-ASA-DBR-12", qty: 1 }, { sku: "CB-BH-ACN-58-ASA-DBR-12", qty: 2 }], PRODUCTS);
  assert.equal(twice.lines.length, 1); assert.equal(twice.lines[0].qty, 3);
});

test("shipping: $7.95, free at $75; US only; order number rides along", () => {
  const small = sessionParams({ number: "CB-1001", lines: [{ sku: "a", qty: 1, name: "N", label: "L", packQty: 6, priceCents: 2499 }], subtotalCents: 2499, siteUrl: "https://craftandboard.com", env: {} });
  assert.equal(small.shipping_options[0].shipping_rate_data.fixed_amount.amount, 795);
  assert.equal(small.client_reference_id, "CB-1001");
  assert.deepEqual(small.shipping_address_collection.allowed_countries, ["US"]);
  assert.equal(small.success_url, "https://craftandboard.com/thanks?session_id={CHECKOUT_SESSION_ID}");
  const big = sessionParams({ number: "CB-1002", lines: [], subtotalCents: 7500, siteUrl: "x", env: {} });
  assert.equal(big.shipping_options[0].shipping_rate_data.fixed_amount.amount, 0);
});

test("checkout → Stripe → signed webhook → paid order → handed to FieldMetriQ once", async () => {
  const stripe = fakeStripe();
  const orders = createOrders({ db: db() });
  await orders.migrate();
  const s = await serve(buildApp({ catalog, stripe, orders, webhookSecret: WHSEC, siteUrl: "https://craftandboard.com" }));
  try {
    const off = await fetch(url(s, "/health")).then((r) => r.json());
    assert.equal(off.checkout, true);

    const r = await fetch(url(s, "/checkout"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cart: [{ sku: "CB-BH-ACN-58-ASA-DBR-12", qty: 2 }] }) });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).url, "https://checkout.stripe.com/c/pay/x");
    const sent = stripe.made[0];
    assert.equal(sent.params.line_items[0].price_data.unit_amount, 2499);
    assert.equal(sent.opts.idempotencyKey, "cb-CB-1001");
    const sessionId = "cs_test_" + "a".repeat(20) + "1";

    // a forged webhook is refused and changes nothing
    const forged = JSON.stringify(paidEvent("CB-1001", sessionId));
    const bad = await fetch(url(s, "/stripe/webhook"), { method: "POST", headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=deadbeef" }, body: forged });
    assert.equal(bad.status, 400);
    assert.equal((await orders.bySession(sessionId)).status, "open");

    // the real one marks it paid; sending it twice is harmless
    const ev = signed(paidEvent("CB-1001", sessionId));
    for (let i = 0; i < 2; i++) {
      const ok = await fetch(url(s, "/stripe/webhook"), { method: "POST", headers: { "content-type": "application/json", "stripe-signature": ev.header }, body: ev.payload });
      assert.equal(ok.status, 200);
    }
    const o = await orders.bySession(sessionId);
    assert.equal(o.status, "paid"); assert.equal(o.totalCents, 5793); assert.equal(o.shipName, "Pat Buyer");

    const thanks = await fetch(url(s, `/thanks?session_id=${sessionId}`)).then((x) => x.text());
    assert.match(thanks, /CB-1001 is in/); assert.match(thanks, /data-clear-cart/);

    // FieldMetriQ down → order waits; FieldMetriQ up → sent once, with the order number as the idempotency key
    let up = false; const calls = [];
    const fm = async (u, opts) => { calls.push({ u, opts }); if (!up) return { status: 503, json: async () => ({}) }; return { status: 201, json: async () => ({ order: { id: "fm_1" } }) }; };
    const sender = createSender({ orders, key: "fmq_live_" + "b".repeat(32), api: "https://fm.test/api/connect/v1", fetchFn: fm, log: { error() {} } });
    assert.equal(await sender.drain(), 0);
    assert.equal((await orders.waitingForFieldMetriQ()).length, 1, "still waiting, not lost");
    up = true;
    assert.equal(await sender.drain(), 1);
    assert.equal(await sender.drain(), 0, "never sent twice");
    const last = calls.at(-1);
    assert.equal(last.u, "https://fm.test/api/connect/v1/orders");
    assert.equal(last.opts.headers["idempotency-key"], "CB-1001");
    const body = JSON.parse(last.opts.body);
    assert.deepEqual(body.lines, [{ sku: "CB-BH-ACN-58-ASA-DBR-12", qty: 2, priceCents: 2499 }]);
    assert.ok(!("email" in body) && !JSON.stringify(body).includes("buyer@example.com"), "shopper email stays with Craft & Board");
  } finally { s.close(); }
});

test("checkout off until Stripe is set up: cart says 'opens soon', /checkout refuses, webhook 404", async () => {
  const s = await serve(buildApp({ catalog }));
  try {
    assert.match(await fetch(url(s, "/cart")).then((r) => r.text()), /Checkout opens soon/);
    assert.equal((await fetch(url(s, "/checkout"), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 503);
    assert.equal((await fetch(url(s, "/stripe/webhook"), { method: "POST", body: "{}" })).status, 404);
  } finally { s.close(); }
});

test("no secrets or printer talk in anything a shopper sees", () => {
  const seen = ["cart", "thanks"].map((v) => fs.readFileSync(new URL(`../views/${v}.ejs`, import.meta.url), "utf8")).join("\n") + fs.readFileSync(new URL("../public/js/cart.js", import.meta.url), "utf8");
  assert.ok(!/print/i.test(seen.replace(/\/\/.*$/gm, "")));
  assert.ok(!/STRIPE_SECRET|sk_live|sk_test|whsec_|FIELDMETRIQ_KEY/.test(seen));
});
