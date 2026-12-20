// STORE-2 — Craft & Board's own order book (its own Postgres, DATABASE_URL).
// An order is written when checkout starts (status "open"), marked "paid" by
// the Stripe webhook, then handed to FieldMetriQ through an outbox that
// retries until FieldMetriQ says it has it. The store never waits on FieldMetriQ.

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS cb_order (
  id SERIAL PRIMARY KEY,
  number TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  stripe_session_id TEXT UNIQUE,
  email TEXT,
  ship_name TEXT,
  ship_json TEXT,
  lines_json TEXT NOT NULL,
  subtotal_cents INTEGER NOT NULL,
  shipping_cents INTEGER,
  tax_cents INTEGER,
  total_cents INTEGER,
  paid_at TIMESTAMPTZ,
  fm_sent_at TIMESTAMPTZ,
  fm_attempts INTEGER NOT NULL DEFAULT 0,
  fm_last_error TEXT,
  fm_order_ref TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE SEQUENCE IF NOT EXISTS cb_order_number START 1001;
`;

export function createOrders({ db }) {
  async function migrate() { await db.query(SCHEMA); }

  async function nextNumber() {
    const r = await db.query("SELECT nextval('cb_order_number') AS n");
    return `CB-${r.rows[0].n}`;
  }

  async function createOpen({ lines, subtotalCents }) {
    const number = await nextNumber();
    await db.query("INSERT INTO cb_order (number, lines_json, subtotal_cents) VALUES ($1, $2, $3)", [number, JSON.stringify(lines), subtotalCents]);
    return number;
  }

  async function attachSession(number, sessionId) {
    await db.query("UPDATE cb_order SET stripe_session_id = $1 WHERE number = $2", [sessionId, number]);
  }

  /** From the verified Stripe webhook. Safe to run twice for the same session. */
  async function markPaid({ number, sessionId, email, shipName, ship, shippingCents, taxCents, totalCents }) {
    const r = await db.query(
      `UPDATE cb_order SET status = 'paid', stripe_session_id = $2, email = $3, ship_name = $4, ship_json = $5,
         shipping_cents = $6, tax_cents = $7, total_cents = $8, paid_at = COALESCE(paid_at, now())
       WHERE number = $1 AND status IN ('open', 'paid') RETURNING number`,
      [number, sessionId, email || null, shipName || null, JSON.stringify(ship || {}), shippingCents ?? 0, taxCents ?? 0, totalCents ?? 0]);
    return r.rows.length > 0;
  }

  async function bySession(sessionId) {
    const r = await db.query("SELECT * FROM cb_order WHERE stripe_session_id = $1", [sessionId]);
    return r.rows[0] ? shape(r.rows[0]) : null;
  }

  async function waitingForFieldMetriQ(limit = 20) {
    const r = await db.query("SELECT * FROM cb_order WHERE status = 'paid' AND fm_sent_at IS NULL ORDER BY id LIMIT $1", [limit]);
    return r.rows.map(shape);
  }

  async function sent(number, ref) {
    await db.query("UPDATE cb_order SET fm_sent_at = now(), fm_order_ref = $2, fm_attempts = fm_attempts + 1, fm_last_error = NULL WHERE number = $1", [number, ref || null]);
  }

  async function failed(number, error) {
    await db.query("UPDATE cb_order SET fm_attempts = fm_attempts + 1, fm_last_error = $2 WHERE number = $1", [number, String(error).slice(0, 300)]);
  }

  function shape(row) {
    return {
      number: row.number, status: row.status, email: row.email, shipName: row.ship_name,
      ship: row.ship_json ? JSON.parse(row.ship_json) : null, lines: JSON.parse(row.lines_json),
      subtotalCents: row.subtotal_cents, shippingCents: row.shipping_cents, taxCents: row.tax_cents, totalCents: row.total_cents,
      paidAt: row.paid_at, fmSentAt: row.fm_sent_at, fmAttempts: row.fm_attempts, fmLastError: row.fm_last_error,
    };
  }

  return { migrate, createOpen, attachSession, markPaid, bySession, waitingForFieldMetriQ, sent, failed };
}
