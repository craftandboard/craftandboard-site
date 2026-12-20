// craftandboard.com — the Craft & Board store (STORE-1).
// Its own company, codebase and server. Products, prices and shelf counts come
// from FieldMetriQ's Connect API with this store's key (src/catalog.js).
// Checkout on Craft & Board's own Stripe account is STORE-2.

import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCatalog } from "./src/catalog.js";
import { AISLES, FINISH_HEX } from "./src/present.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

export function buildApp({ catalog = createCatalog() } = {}) {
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

  const page = (res, view, data) => res.render(view, { AISLES, FINISH_HEX, ...data });

  app.get("/health", (_req, res) => res.json({ ok: true, catalog: catalog.status() }));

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
  const port = Number(process.env.PORT) || 3000;
  buildApp({ catalog }).listen(port, () => console.log(`[store] listening on ${port}`));
}
