// How the store words and pictures a product. Pure, no network.
// Brandon, Dec 20: never tell customers how a part is made. Stock lines are
// only "Ready to ship today", "Only N left" or "Ships in 3–5 days".

export function money(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n)) return "";
  return "$" + (n / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function stockLine(onHand) {
  if (!Number.isInteger(onHand) || onHand <= 0) return { text: "Ships in 3–5 days", tone: "wait" };
  if (onHand < 10) return { text: `Only ${onHand} left`, tone: "low" };
  return { text: "Ready to ship today", tone: "ok" };
}

export function slugify(s) {
  return String(s || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "item";
}

// SKU-1 family (CB-<FAMILY>-...) → aisle and picture. Real photos replace these later.
export const AISLES = [
  { key: "heads", label: "Acorn nuts & studs", img: "heads.jpg", families: ["BH", "AC", "SQ"] },
  { key: "clavos", label: "Clavos", img: "clavos.jpg", families: ["CL", "CV"] },
  { key: "straps", label: "Straps & plates", img: "straps.jpg", families: ["ST", "TP"] },
  { key: "plugs", label: "Plugs, bolts & key", img: "plugs.jpg", families: ["PL", "MP", "SP", "KY", "MB"] },
  { key: "kits", label: "Kits by project", img: "kit.jpg", families: ["KT"] },
];

export function familyOf(sku) {
  const m = /^CB-([A-Z0-9]+)-/i.exec(String(sku || ""));
  return m ? m[1].toUpperCase() : "";
}

export function aisleFor(product) {
  if (product?.kind === "kit") return AISLES.find((a) => a.key === "kits");
  const name = String(product?.name || "").toLowerCase();
  if (/clavo/.test(name)) return AISLES.find((a) => a.key === "clavos");
  if (/strap|plate/.test(name)) return AISLES.find((a) => a.key === "straps");
  if (/plug|bolt|key/.test(name)) return AISLES.find((a) => a.key === "plugs");
  const fam = familyOf(product?.variants?.[0]?.sku);
  return AISLES.find((a) => a.families.includes(fam)) || AISLES[0];
}

/** One product from the FieldMetriQ catalog → what the pages need. */
export function presentProduct(p) {
  const aisle = aisleFor(p);
  const variants = (p.variants || []).map((v) => ({
    sku: v.sku,
    options: v.options || {},
    label: Object.values(v.options || {}).join(" · ") || "Standard",
    packQty: v.packQty || 1,
    priceCents: v.priceCents,
    price: money(v.priceCents),
    onHand: Number.isInteger(v.onHand) ? v.onHand : null,
    stock: stockLine(v.onHand),
  }));
  const prices = variants.map((v) => v.priceCents).filter(Number.isFinite);
  const low = prices.length ? Math.min(...prices) : null;
  const best = variants.reduce((m, v) => Math.max(m, v.onHand ?? 0), 0);
  const finishes = [];
  for (const v of variants) {
    const f = v.options.finish;
    if (f && !finishes.includes(f)) finishes.push(f);
  }
  return {
    id: p.id,
    slug: slugify(p.name),
    href: `/p/${encodeURIComponent(p.id)}/${slugify(p.name)}`,
    kind: p.kind,
    name: p.name,
    title: p.title || p.name,
    description: p.description || "",
    bullets: (p.bullets || []).filter((b) => b.head || b.body),
    includes: p.includes || [],
    aisle,
    img: `/img/${aisle.img}`,
    packLabel: p.kind === "kit" ? "One box" : `${variants[0]?.packQty || 1} pack`,
    fromPrice: low == null ? "" : (prices.length > 1 && new Set(prices).size > 1 ? "From " : "") + money(low),
    stock: stockLine(best),
    finishes,
    variants,
  };
}

export const FINISH_HEX = {
  "Forge Black": "#1D1D1F", "Cannon Gunmetal": "#4A4F56", "Desert Brass": "#8A7346",
  "Saddle Bronze": "#6B4F2E", "Burnished Bronze": "#7A5A3A", "Silk Brass": "#B8954A",
};
