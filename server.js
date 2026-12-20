// craftandboard.com — the Craft & Board store (STORE-1).
// Its own company, codebase and server. Products, prices and shelf counts come
// from FieldMetriQ's Connect API with this store's key (src/catalog.js).
// STORE-2: checkout on Craft & Board's OWN Stripe account (src/checkout.js),
// orders kept in this store's own Postgres (src/orders.js) and handed to
// FieldMetriQ for packing (src/fieldmetriq.js).

import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCatalog } from "./src/catalog.js";
import { AISLES, FINISH_HEX, money } from "./src/present.js";
import { priceCart, sessionParams, paidFromSession } from "./src/checkout.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

export function buildApp({ catalog = createCatalog(), stripe = null, orders = null, webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || "", siteUrl = process.env.SITE_URL || "", afterPaid = () => {} } = {}) {
  const checkoutOn = Boolean(stripe && orders && webhookSecret);
  const app = express();
  app.disable("x-powered-by");
  app.set("view engine", "ejs");
  app.set("views", path.join(ROOT, "views"));
  app.set("trust proxy", 1);

  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "strict-origin-when-cross-origin");
    res.set("X-Frame-Options", "SAMEORIGIN");
    next();
  });
  app.use(express.static(path.join(ROOT, "public"), { maxAge: "1d" }));

  const page = (res, view, data) => res.render(view, { AISLES, FINISH_HEX, checkoutOn, ...data });

  // Stripe tells us a payment went through. Raw body: the signature is checked
  // against the exact bytes Stripe sent, so this sits before any JSON parser.
  app.post("/stripe/webhook", express.raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
    if (!checkoutOn) return res.status(404).end();
    let event;
    try { event = stripe.webhooks.constructEvent(req.body, req.get("stripe-signature") || "", webhookSecret); }
    catch { return res.status(400).send("bad signature"); }
    try {
      if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
        const s = event.data.object;
        if (s.payment_status === "paid") {
          const paid = paidFromSession(s);
          if (paid.number && await orders.markPaid(paid)) afterPaid(paid.number);
        }
      }
      res.json({ received: true });
    } catch (err) {
      console.error("[stripe webhook]", err?.message || err);
      res.status(500).send("try again");
    }
  });

  // The shopper's cart → a Stripe Checkout page. Only SKUs and quantities come
  // from the browser; prices come from the catalog.
  app.post("/checkout", express.json({ limit: "20kb" }), async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!checkoutOn) return res.status(503).json({ message: "Checkout opens soon. Your cart is saved on this device." });
    try {
      const priced = priceCart(req.body?.cart, await catalog.get());
      if (!priced.ok) return res.status(400).json({ message: priced.message });
      const number = await orders.createOpen(priced);
      const base = siteUrl || `${req.protocol}://${req.get("host")}`;
      const session = await stripe.checkout.sessions.create(sessionParams({ number, ...priced, siteUrl: base }), { idempotencyKey: `cb-${number}` });
      await orders.attachSession(number, session.id);
      res.json({ url: session.url });
    } catch (err) {
      console.error("[checkout]", err?.message || err);
      res.status(502).json({ message: "Checkout didn't open. Try again in a minute." });
    }
  });

  app.get("/thanks", async (req, res, next) => {
    try {
      const id = String(req.query.session_id || "");
      let order = checkoutOn && /^cs_[A-Za-z0-9_]{10,200}$/.test(id) ? await orders.bySession(id) : null;
      if (order && order.status !== "paid") {
        const s = await stripe.checkout.sessions.retrieve(id).catch(() => null);
        if (s?.payment_status === "paid" && await orders.markPaid(paidFromSession(s))) { afterPaid(order.number); order = await orders.bySession(id); }
      }
      res.set("Cache-Control", "no-store");
      page(res, "thanks", { title: "Thank you · Craft & Board", order, money });
    } catch (e) { next(e); }
  });

  app.get("/health", (_req, res) => res.json({ ok: true, catalog: catalog.status(), checkout: checkoutOn }));

  app.get("/", async (_req, res, next) => {
    try {
      const products = await catalog.get();
      const aisles = AISLES.map((a) => {
        const inIt = products.filter((p) => p.aisle.key === a.key);
        return { ...a, count: inIt.length, from: inIt.map((p) => p.variants).flat().reduce((m, v) => Math.min(m, v.priceCents), Infinity) };
      }).filter((a) => a.count > 0);
      page(res, "home", { title: "Craft & Board · The details that finish a house", aisles, products });
    } catch (e) { next(e); }
  });

  app.get("/hardware", async (req, res, next) => {
    try {
      const products = await catalog.get();
      const want = String(req.query.aisle || "");
      const shown = want ? products.filter((p) => p.aisle.key === want) : products;
      const aisles = AISLES.filter((a) => products.some((p) => p.aisle.key === a.key));
      page(res, "aisle", { title: "Hardware · Craft & Board", aisles, want, shown, total: products.length });
    } catch (e) { next(e); }
  });

  app.get("/p/:id/:slug?", async (req, res, next) => {
    try {
      const p = await catalog.find(req.params.id);
      if (!p) return res.status(404).render("notfound", { AISLES, title: "Not found · Craft & Board" });
      if (req.params.slug !== p.slug) return res.redirect(301, p.href);
      page(res, "product", { title: `${p.title} · Craft & Board`, p });
    } catch (e) { next(e); }
  });

  // The cart lives in the shopper's browser; this page reads it and shows today's prices.
  app.get("/cart", (_req, res) => page(res, "cart", { title: "Your cart · Craft & Board" }));
  app.get("/api/prices", async (req, res, next) => {
    try {
      const skus = String(req.query.skus || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 50);
      const all = (await catalog.get()).flatMap((p) => p.variants.map((v) => ({ ...v, name: p.name, href: p.href, img: p.img })));
      res.set("Cache-Control", "no-store");
      res.json({ items: all.filter((v) => skus.includes(v.sku)).map((v) => ({ sku: v.sku, name: v.name, label: v.label, packQty: v.packQty, priceCents: v.priceCents, stock: v.stock.text, href: v.href, img: v.img })) });
    } catch (e) { next(e); }
  });

  app.use((req, res) => res.status(404).render("notfound", { AISLES, title: "Not found · Craft & Board" }));
  app.use((err, _req, res, _next) => {
    console.error("[store]", err?.stack || err);
    res.status(500).render("notfound", { AISLES, title: "Something went wrong · Craft & Board", oops: true });
  });
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const catalog = createCatalog();
  await catalog.readSnapshot();
  catalog.refresh();

  let stripe = null, orders = null, sender = null;
  if (process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET && process.env.DATABASE_URL) {
    const { default: Stripe } = await import("stripe");
    const pg = (await import("pg")).default;
    const { createOrders } = await import("./src/orders.js");
    const { createSender } = await import("./src/fieldmetriq.js");
    const ssl = /localhost|127\.0\.0\.1|\.railway\.internal/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false };
    const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl, max: 5 });
    orders = createOrders({ db });
    await orders.migrate();
    stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    sender = createSender({ orders });
    const tick = () => sender.drain().catch((e) => console.error("[orders]", e?.message || e));
    setInterval(tick, 3 * 60_000).unref();
    tick();
    console.log("[store] checkout is on");
  } else {
    console.log("[store] checkout is off (needs STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, DATABASE_URL)");
  }

  const port = Number(process.env.PORT) || 3000;
  buildApp({ catalog, stripe, orders, afterPaid: () => sender?.drain().catch(() => {}) })
    .listen(port, () => console.log(`[store] listening on ${port}`));
}
