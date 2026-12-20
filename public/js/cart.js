// The cart lives on the shopper's device (localStorage): [{ sku, qty }].
// Prices are always re-read from the store, never trusted from the device.
(function () {
  var KEY = "cb-cart-v1";
  function read() { try { var a = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(a) ? a.filter(function (l) { return l && l.sku && l.qty > 0; }) : []; } catch (e) { return []; } }
  function write(a) { try { localStorage.setItem(KEY, JSON.stringify(a)); } catch (e) {} count(); }
  function count() {
    var n = read().reduce(function (s, l) { return s + l.qty; }, 0);
    document.querySelectorAll("[data-cart-count]").forEach(function (el) { el.textContent = n; el.hidden = n === 0; });
  }
  function money(c) { return "$" + (c / 100).toFixed(2); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  function product() {
    var box = document.querySelector("[data-product]");
    if (!box) return;
    var variants = JSON.parse(box.getAttribute("data-variants") || "[]");
    var add = box.querySelector("[data-add]");
    var qty = 1;
    box.addEventListener("click", function (e) {
      var pick = e.target.closest("[data-pick] [data-sku]");
      if (pick) {
        box.querySelectorAll("[data-pick] [data-sku]").forEach(function (b) { b.classList.toggle("on", b === pick); });
        var v = variants.find(function (x) { return x.sku === pick.getAttribute("data-sku"); });
        if (v) {
          add.setAttribute("data-sku", v.sku);
          box.querySelector("[data-price]").textContent = v.price;
          var st = box.querySelector("[data-stock]"); st.textContent = v.stock; st.className = "stock stock--" + v.tone;
        }
      }
      var q = e.target.closest("[data-qty]");
      if (q) { qty = Math.max(1, Math.min(99, qty + Number(q.getAttribute("data-qty")))); box.querySelector("[data-qty-n]").textContent = qty; }
      if (e.target.closest("[data-add]")) {
        var sku = add.getAttribute("data-sku"), a = read(), hit = a.find(function (l) { return l.sku === sku; });
        if (hit) hit.qty = Math.min(99, hit.qty + qty); else a.push({ sku: sku, qty: qty });
        write(a);
        box.querySelector("[data-added]").hidden = false;
      }
    });
  }

  function cart() {
    var box = document.querySelector("[data-cart-lines]");
    if (!box) return;
    function draw() {
      var a = read();
      if (!a.length) { box.innerHTML = '<p class="mute">Your cart is empty. <a href="/hardware">Shop hardware</a></p>'; document.querySelector("[data-cart-total]").hidden = true; return; }
      fetch("/api/prices?skus=" + encodeURIComponent(a.map(function (l) { return l.sku; }).join(","))).then(function (r) { return r.json(); }).then(function (d) {
        var by = {}; (d.items || []).forEach(function (i) { by[i.sku] = i; });
        var kept = a.filter(function (l) { return by[l.sku]; });
        if (kept.length !== a.length) write(kept);
        var sub = 0;
        box.innerHTML = kept.map(function (l) {
          var i = by[l.sku]; sub += i.priceCents * l.qty;
          return '<div class="line"><img src="' + esc(i.img) + '" alt=""><div class="grow"><a href="' + esc(i.href) + '"><b>' + esc(i.name) + '</b></a><div class="mute">' + esc(i.label) + ' · ' + i.packQty + ' pack · ' + esc(i.stock) + '</div><div class="mute">' + l.qty + ' × ' + money(i.priceCents) + ' <button class="x" data-remove="' + esc(l.sku) + '">Remove</button></div></div><b>' + money(i.priceCents * l.qty) + '</b></div>';
        }).join("") || '<p class="mute">Your cart is empty. <a href="/hardware">Shop hardware</a></p>';
        document.querySelector("[data-subtotal]").textContent = money(sub);
        document.querySelector("[data-cart-total]").hidden = !kept.length;
      }).catch(function () { box.innerHTML = '<p class="mute">Couldn\'t load prices. Refresh to try again.</p>'; });
    }
    var go = document.querySelector("[data-checkout]");
    if (go) go.addEventListener("click", function () {
      var msg = document.querySelector("[data-checkout-msg]");
      go.disabled = true; go.textContent = "Opening checkout…"; msg.hidden = true;
      fetch("/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cart: read() }) })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (x) {
          if (x.ok && x.d.url) { location.href = x.d.url; return; }
          throw new Error(x.d && x.d.message);
        })
        .catch(function (err) {
          msg.textContent = (err && err.message) || "Checkout didn't open. Try again in a minute."; msg.hidden = false;
          go.disabled = false; go.textContent = "Check out";
        });
    });
    box.addEventListener("click", function (e) {
      var r = e.target.closest("[data-remove]");
      if (r) { write(read().filter(function (l) { return l.sku !== r.getAttribute("data-remove"); })); draw(); }
    });
    draw();
  }

  function thanks() { if (document.querySelector("[data-clear-cart]")) write([]); }

  document.addEventListener("DOMContentLoaded", function () { thanks(); count(); product(); cart(); });
})();
