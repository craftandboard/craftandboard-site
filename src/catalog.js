// The store's own copy of the product list, read from FieldMetriQ's Connect
// API with this store's key. The store keeps selling from the last good copy
// if FieldMetriQ is slow or down (CONNECT-0 rule: neither company depends on
// the other to run).
//
//   FIELDMETRIQ_KEY   the key from FieldMetriQ › Settings › Websites & API
//   FIELDMETRIQ_API   default https://fieldmetriq.com/api/connect/v1
//   CATALOG_SNAPSHOT  where the last good copy is kept on disk (optional)

import fs from "node:fs/promises";
import { presentProduct } from "./present.js";

const FIVE_MIN = 5 * 60 * 1000;

export function createCatalog({
  key = process.env.FIELDMETRIQ_KEY || "",
  api = process.env.FIELDMETRIQ_API || "https://fieldmetriq.com/api/connect/v1",
  snapshotPath = process.env.CATALOG_SNAPSHOT || "",
  fetchFn = globalThis.fetch,
  everyMs = FIVE_MIN,
  now = () => Date.now(),
  log = console,
} = {}) {
  let products = [];
  let fetchedAt = 0;
  let lastError = "";
  let inFlight = null;

  function load(raw) {
    const list = Array.isArray(raw?.products) ? raw.products : [];
    products = list.map(presentProduct).filter((p) => p.variants.length);
  }

  async function readSnapshot() {
    if (!snapshotPath) return;
    try { load(JSON.parse(await fs.readFile(snapshotPath, "utf8"))); } catch { /* none yet */ }
  }

  async function refresh() {
    if (!key) { lastError = "no key"; return false; }
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const r = await fetchFn(`${api.replace(/\/$/, "")}/catalog`, {
          headers: { authorization: `Bearer ${key}`, accept: "application/json" },
          signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok) throw new Error(`FieldMetriQ answered ${r.status}`);
        const raw = await r.json();
        load(raw);
        fetchedAt = now();
        lastError = "";
        if (snapshotPath) await fs.writeFile(snapshotPath, JSON.stringify(raw)).catch(() => {});
        return true;
      } catch (err) {
        lastError = err?.message || String(err);
        log.error?.("[catalog] refresh failed, keeping the last good copy:", lastError);
        return false;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  /** Never waits on FieldMetriQ once a copy exists: stale copies refresh in the background. */
  async function get() {
    if (!fetchedAt && !products.length) await refresh();
    else if (now() - fetchedAt > everyMs) refresh();
    return products;
  }

  return {
    get,
    refresh,
    readSnapshot,
    find: async (id) => (await get()).find((p) => p.id === id) || null,
    status: () => ({ products: products.length, fetchedAt: fetchedAt ? new Date(fetchedAt).toISOString() : null, keySet: !!key, lastError }),
  };
}
