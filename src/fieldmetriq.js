// STORE-2 — hand paid orders to FieldMetriQ (POST /api/connect/v1/orders, built
// in CONNECT-2). Each order carries its number as an Idempotency-Key, so a
// retry can never make a second order. Until FieldMetriQ answers, the order
// waits here and is retried every few minutes. Only the ship-to goes over:
// no card, no email.

export function createSender({ orders, key = process.env.FIELDMETRIQ_KEY || "", api = process.env.FIELDMETRIQ_API || "https://fieldmetriq.com/api/connect/v1", fetchFn = globalThis.fetch, log = console }) {
  async function sendOne(o) {
    const r = await fetchFn(`${api.replace(/\/$/, "")}/orders`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "idempotency-key": o.number },
      body: JSON.stringify({
        orderNumber: o.number,
        paidAt: o.paidAt ? new Date(o.paidAt).toISOString() : null,
        lines: o.lines.map((l) => ({ sku: l.sku, qty: l.qty, priceCents: l.priceCents })),
        shipTo: { name: o.shipName, ...(o.ship || {}) },
        totals: { subtotalCents: o.subtotalCents, shippingCents: o.shippingCents, taxCents: o.taxCents, totalCents: o.totalCents },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (r.status === 200 || r.status === 201) {
      const body = await r.json().catch(() => ({}));
      await orders.sent(o.number, body?.order?.id || body?.id || null);
      return true;
    }
    throw new Error(`FieldMetriQ answered ${r.status}`);
  }

  async function drain() {
    if (!key) return 0;
    let n = 0;
    for (const o of await orders.waitingForFieldMetriQ()) {
      try { if (await sendOne(o)) n++; }
      catch (err) { await orders.failed(o.number, err?.message || err); log.error?.(`[orders] ${o.number} not handed to FieldMetriQ yet:`, err?.message || err); }
    }
    return n;
  }

  return { drain, sendOne };
}
