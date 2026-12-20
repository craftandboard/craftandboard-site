// STORE-1 — the Craft & Board store reads FieldMetriQ's catalog with its own key.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import { buildApp } from "../server.js";
import { createCatalog } from "../src/catalog.js";
import { stockLine, presentProduct, money, aisleFor } from "../src/present.js";

const CATALOG = {
  products: [
    { id: "p1", kind: "part", name: "Round-Top Acorn Nut", title: "Round-Top Acorn Nuts, 5/8-11", description: "Threads on by hand.", bullets: [{ head: "One thread", body: "Fits every plate." }],
      variants: [
        { sku: "CB-BH-ACN-58-ASA-DBR-12", options: { finish: "Desert Brass" }, packQty: 12, priceCents: 2499, onHand: 34, inStock: true },
        { sku: "CB-BH-ACN-58-ASA-MBK-12", options: { finish: "Forge Black" }, packQty: 12, priceCents: 2499, onHand: 3, inStock: true },
      ] },
    { id: "k1", kind: "kit", name: "Faux Beam Kit", includes: [{ name: "Round-Top Acorn Nut", qty: 8 }], variants: [{ sku: "CB-KT-FB-OS-XX-MBK-1", options: { finish: "Forge Black" }, packQty: 1, priceCents: 8900, onHand: 0 }] },
    { id: "s1", kind: "part", name: "Rivet Line Strap", variants: [{ sku: "CB-ST-RL-9-ASA-MBK-6", options: {}, packQty: 6, priceCents: 3900, onHand: null }] },
  ],
};

function fakeFetch(body = CATALOG, status = 200) {
  const calls = [];
  const fn = async (url, opts) => { calls.push({ url, opts }); if (status === "down") throw new Error("ECONNREFUSED"); return { ok: status === 200, status, json: async () => body }; };
  fn.calls = calls; return fn;
}
function serve(app) { return new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); }); }
async function get(s, path) { const r = await fetch(`http://127.0.0.1:${s.address().port}${path}`, { redirect: "manual" }); return { status: r.status, text: await r.text(), loc: r.headers.get("location") }; }

test("words: never says how it's made; only today / only N left / 3–5 days", () => {
  assert.deepEqual([34, 10, 9, 1, 0, null].map((n) => stockLine(n).text), ["Ready to ship today", "Ready to ship today", "Only 9 left", "Only 1 left", "Ships in 3–5 days", "Ships in 3–5 days"]);
  assert.equal(money(2499), "$24.99"); assert.equal(money(123456), "$1,234.56");
  assert.equal(aisleFor({ kind: "kit" }).key, "kits"); assert.equal(aisleFor({ name: "Clavo, 1-1/2 in" }).key, "clavos");
  const views = ["home", "aisle", "product", "cart", "notfound", "thanks"].map((v) => fs.readFileSync(new URL(`../views/${v}.ejs`, import.meta.url), "utf8")).join("\n");
  assert.ok(!/print/i.test(views + fs.readFileSync(new URL("../src/present.js", import.meta.url), "utf8").replace(/\/\/.*$/gm, "")), "no printer talk anywhere a shopper can see");
  assert.ok(!/\b4[ -]pack/i.test(views));
});

test("catalog: sends the key server-side, keeps the last good copy when FieldMetriQ is down", async () => {
  const f = fakeFetch();
  let t = 0;
  const cat = createCatalog({ key: "fmq_live_" + "a".repeat(32), api: "https://fm.test/api/connect/v1/", fetchFn: f, now: () => t, log: { error() {} } });
  assert.equal((await cat.get()).length, 3);
  assert.equal(f.calls[0].url, "https://fm.test/api/connect/v1/catalog");
  assert.equal(f.calls[0].opts.headers.authorization, "Bearer fmq_live_" + "a".repeat(32));
  const down = createCatalog({ key: "k", fetchFn: fakeFetch(null, "down"), log: { error() {} } });
  assert.equal((await down.get()).length, 0);
  assert.match(down.status().lastError, /ECONNREFUSED/);
  // once it has a copy, a failure keeps the copy
  let up = true; t = 0;
  const flaky = async () => { if (!up) throw new Error("down"); return { ok: true, status: 200, json: async () => CATALOG }; };
  const cat2 = createCatalog({ key: "k", fetchFn: flaky, now: () => t, log: { error() {} } });
  assert.equal((await cat2.get()).length, 3);
  up = false; t = 10 * 60 * 1000;
  assert.equal(await cat2.refresh(), false);
  assert.equal((await cat2.get()).length, 3, "still selling from the last good copy");
  const noKey = createCatalog({ key: "", fetchFn: f });
  assert.equal(await noKey.refresh(), false);
});

test("pages: home, aisle, product, cart, prices API, 404, health — and the key never reaches a page", async () => {
  const key = "fmq_live_" + "Z".repeat(32);
  const cat = createCatalog({ key, fetchFn: fakeFetch(), log: { error() {} } });
  const s = await serve(buildApp({ catalog: cat }));
  try {
    const home = await get(s, "/");
    assert.equal(home.status, 200); assert.match(home.text, /The details that finish a house\./); assert.match(home.text, /Acorn nuts &amp; studs/);
    const aisle = await get(s, "/hardware?aisle=heads");
    assert.match(aisle.text, /Round-Top Acorn Nut/); assert.ok(!/Faux Beam Kit/.test(aisle.text));
    const prod = await get(s, "/p/p1/round-top-acorn-nut");
    assert.equal(prod.status, 200); assert.match(prod.text, /\$24\.99/); assert.match(prod.text, /Ready to ship today/); assert.match(prod.text, /Desert Brass/); assert.match(prod.text, /12 pack/);
    assert.equal((await get(s, "/p/p1/wrong-name")).loc, "/p/p1/round-top-acorn-nut");
    const kit = await get(s, "/p/k1/faux-beam-kit");
    assert.match(kit.text, /IN THE BOX/); assert.match(kit.text, /8 × Round-Top Acorn Nut/); assert.match(kit.text, /Ships in 3–5 days/);
    assert.equal((await get(s, "/p/nope/x")).status, 404);
    const prices = JSON.parse((await get(s, "/api/prices?skus=CB-BH-ACN-58-ASA-MBK-12,BOGUS")).text);
    assert.deepEqual(prices.items.map((i) => [i.sku, i.priceCents, i.stock]), [["CB-BH-ACN-58-ASA-MBK-12", 2499, "Only 3 left"]]);
    const health = JSON.parse((await get(s, "/health")).text);
    assert.equal(health.catalog.products, 3); assert.equal(health.catalog.keySet, true);
    for (const p of ["/", "/hardware", "/p/p1/round-top-acorn-nut", "/cart", "/health", "/api/prices?skus=CB-BH-ACN-58-ASA-DBR-12"]) {
      assert.ok(!(await get(s, p)).text.includes(key), `key leaked on ${p}`);
    }
  } finally { s.close(); }
});

test("an empty or unreachable catalog shows 'opens soon', never a broken page", async () => {
  const s = await serve(buildApp({ catalog: createCatalog({ key: "", fetchFn: fakeFetch(), log: { error() {} } }) }));
  try {
    const home = await get(s, "/");
    assert.equal(home.status, 200); assert.match(home.text, /The shop opens soon\./);
    assert.match((await get(s, "/hardware")).text, /Nothing here yet/);
  } finally { s.close(); }
});
