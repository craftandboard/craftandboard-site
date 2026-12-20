// STORE-2 — checkout on Craft & Board's OWN Stripe account (never FieldMetriQ's).
// The shopper's browser sends only SKUs and quantities; every price comes from
// the store's copy of the FieldMetriQ catalog. Card numbers stay on Stripe.
//
//   STRIPE_SECRET_KEY       Craft & Board's Stripe secret key (sk_live_… / sk_test_…)
//   STRIPE_WEBHOOK_SECRET   signing secret for /stripe/webhook (whsec_…)
//   SITE_URL                https://craftandboard.com (where Stripe sends shoppers back)
//   SHIP_FLAT_CENTS         default 795  ($7.95 standard shipping)
//   SHIP_FREE_OVER_CENTS    default 7500 (free shipping at $75)
//   STRIPE_AUTOMATIC_TAX    "1" once Stripe Tax is set up on the account

export const MAX_LINES = 30;
export const MAX_QTY = 99;

export function shippingRule(env = process.env) {
  const flat = Number.parseInt(env.SHIP_FLAT_CENTS ?? "795", 10);
  const freeOver = Number.parseInt(env.SHIP_FREE_OVER_CENTS ?? "7500", 10);
  return { flat: Number.isFinite(flat) && flat >= 0 ? flat : 795, freeOver: Number.isFinite(freeOver) && freeOver > 0 ? freeOver : 7500 };
}

/** Cart from the browser → priced lines, or a plain error. */
export function priceCart(cart, products) {
  if (!Array.isArray(cart) || !cart.length) return { ok: false, message: "Your cart is empty." };
  if (cart.length > MAX_LINES) return { ok: false, message: "That's too many different items for one order." };
  const bySku = new Map();
  for (const p of products) for (const v of p.variants) bySku.set(v.sku, { p, v });
  const lines = [];
  for (const raw of cart) {
    const sku = String(raw?.sku || "");
    const qty = Math.floor(Number(raw?.qty));
    const hit = bySku.get(sku);
    if (!hit) return { ok: false, message: "Something in your cart isn't for sale anymore. Remove it and try again." };
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) return { ok: false, message: "Check the quantities in your cart." };
    if (!Number.isInteger(hit.v.priceCents) || hit.v.priceCents <= 0) return { ok: false, message: "Something in your cart has no price yet." };
    const same = lines.find((l) => l.sku === sku);
    if (same) same.qty = Math.min(MAX_QTY, same.qty + qty);
    else lines.push({ sku, qty, name: hit.p.name, label: hit.v.label, packQty: hit.v.packQty, priceCents: hit.v.priceCents });
  }
  const subtotalCents = lines.reduce((s, l) => s + l.priceCents * l.qty, 0);
  return { ok: true, lines, subtotalCents };
}

export function sessionParams({ number, lines, subtotalCents, siteUrl, env = process.env }) {
  const ship = shippingRule(env);
  const free = subtotalCents >= ship.freeOver;
  return {
    mode: "payment",
    client_reference_id: number,
    metadata: { order: number },
    payment_intent_data: { metadata: { order: number } },
    line_items: lines.map((l) => ({
      quantity: l.qty,
      price_data: { currency: "usd", unit_amount: l.priceCents, product_data: { name: `${l.name} · ${l.label} · ${l.packQty} pack`, metadata: { sku: l.sku } } },
    })),
    shipping_address_collection: { allowed_countries: ["US"] },
    shipping_options: [{ shipping_rate_data: { type: "fixed_amount", display_name: free ? "Free shipping" : "Standard shipping", fixed_amount: { amount: free ? 0 : ship.flat, currency: "usd" }, delivery_estimate: { minimum: { unit: "business_day", value: 3 }, maximum: { unit: "business_day", value: 7 } } } }],
    phone_number_collection: { enabled: false },
    automatic_tax: { enabled: env.STRIPE_AUTOMATIC_TAX === "1" },
    success_url: `${siteUrl}/thanks?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl}/cart`,
  };
}

/** What we keep from a completed Checkout Session. */
export function paidFromSession(s) {
  const det = s.shipping_details || s.collected_information?.shipping_details || {};
  return {
    number: s.client_reference_id || s.metadata?.order,
    sessionId: s.id,
    email: s.customer_details?.email || null,
    shipName: det.name || s.customer_details?.name || null,
    ship: det.address || null,
    shippingCents: s.total_details?.amount_shipping ?? s.shipping_cost?.amount_total ?? 0,
    taxCents: s.total_details?.amount_tax ?? 0,
    totalCents: s.amount_total ?? 0,
  };
}
