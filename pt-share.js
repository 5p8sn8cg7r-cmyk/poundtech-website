/* PoundTech: share + favourites for products.
   Add after your Supabase client is created:

     <script src="pt-share.js"></script>
     <script> PT.init(supabaseClient); </script>

   Guests save favourites on their own device. Logged-in customers save to their account,
   and anything saved as a guest is moved across when they log in.            */

(function () {

    var FAV_KEY = "poundtechFavourites";

    var PT = window.PT = {};

    var client = null;
    var user = null;
    var favourites = new Set();
    var changeListeners = [];
    var toastTimer = null;


    /* ---------- tiny helpers ---------- */

    PT.esc = function (value) {
        return String(value == null ? "" : value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    };

    function esc(value) { return PT.esc(value); }

    function readLocal() {
        try {
            var list = JSON.parse(localStorage.getItem(FAV_KEY) || "[]");
            return Array.isArray(list) ? list.filter(function (x) { return typeof x === "string"; }) : [];
        } catch (e) {
            return [];
        }
    }

    function writeLocal(list) {
        try { localStorage.setItem(FAV_KEY, JSON.stringify(list)); } catch (e) { /* storage blocked */ }
    }

    function money(value) { return PT.money(value); }

    function productUrl(id) {
        return new URL("product.html?id=" + encodeURIComponent(id), window.location.href).href;
    }

    // Facebook/X/Reddit/WhatsApp etc. generate their link previews by fetching the URL
    // themselves, without running any JavaScript -- so a plain product.html link never
    // shows a photo (the page is empty until JS fills it in). This points shares at a
    // small server-side page (a Cloudflare Worker -- Supabase Edge Functions can't serve
    // real HTML on GET requests) that has the real photo/title baked into its HTML and
    // instantly forwards a visitor on to the actual product page.
    var SHARE_FN_URL = "https://poundtech-share.5p8sn8cg7r.workers.dev";

    function previewUrl(id) {
        return SHARE_FN_URL + "?id=" + encodeURIComponent(id);
    }


    /* ---------- styles ---------- */

    var style = document.createElement("style");

    style.textContent =
        ".pt-actions{position:absolute;top:8px;right:8px;display:flex;gap:6px;z-index:2;}" +
        ".pt-btn{width:36px;height:36px;border-radius:50%;border:none;background:rgba(255,255,255,.94);" +
        "box-shadow:0 2px 8px rgba(0,0,0,.18);display:inline-flex;align-items:center;justify-content:center;" +
        "cursor:pointer;padding:0;color:#111;transition:transform .15s;}" +
        ".pt-btn:hover{transform:scale(1.08);background:#fff;}" +
        ".pt-btn svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;" +
        "stroke-linecap:round;stroke-linejoin:round;}" +
        ".pt-btn.on{color:#e00000;}" +
        ".pt-btn.on svg{fill:#e00000;}" +
        ".pt-pill{display:inline-flex;align-items:center;gap:8px;padding:11px 18px;border-radius:8px;" +
        "border:1px solid #ccc;background:#fff;color:#111;font:bold 14px Arial,Helvetica,sans-serif;cursor:pointer;}" +
        ".pt-pill:hover{border-color:#e00000;}" +
        ".pt-pill svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;" +
        "stroke-linecap:round;stroke-linejoin:round;}" +
        ".pt-pill.on{color:#e00000;border-color:#e00000;}" +
        ".pt-pill.on svg{fill:#e00000;}" +
        "#pt-toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%) translateY(20px);" +
        "background:#111;color:#fff;padding:13px 20px;border-radius:8px;border-left:4px solid #e00000;" +
        "font:14px Arial,Helvetica,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25);opacity:0;" +
        "pointer-events:none;transition:opacity .25s,transform .25s;z-index:5000;max-width:90%;text-align:center;}" +
        "#pt-toast.show{opacity:1;transform:translateX(-50%) translateY(0);}" +
        "#pt-sheet-bg{position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:4000;display:flex;" +
        "align-items:flex-end;justify-content:center;}" +
        "#pt-sheet{background:#fff;width:100%;max-width:440px;border-radius:16px 16px 0 0;padding:22px 20px 26px;" +
        "font-family:Arial,Helvetica,sans-serif;color:#111;}" +
        "#pt-sheet h3{font-size:18px;margin:0 0 4px;}" +
        "#pt-sheet .pt-sub{color:#666;font-size:14px;margin:0 0 16px;}" +
        "#pt-sheet .pt-opt{display:flex;align-items:center;gap:14px;width:100%;padding:14px 12px;margin:0;" +
        "border:none;border-bottom:1px solid #eee;background:none;font:15px Arial,Helvetica,sans-serif;" +
        "color:#111;text-align:left;text-decoration:none;cursor:pointer;box-sizing:border-box;}" +
        "#pt-sheet .pt-opt:hover{background:#f6f6f6;}" +
        "#pt-sheet .pt-opt svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:1.8;" +
        "stroke-linecap:round;stroke-linejoin:round;flex-shrink:0;}" +
        "#pt-sheet .pt-opt small{display:block;color:#777;font-size:12px;margin-top:2px;}" +
        "#pt-sheet .pt-close{margin-top:14px;width:100%;padding:12px;border:none;border-radius:8px;" +
        "background:#111;color:#fff;font:bold 15px Arial,Helvetica,sans-serif;cursor:pointer;}" +
        "@media(max-width:700px){.pt-actions{top:5px;right:5px;gap:4px;}.pt-btn{width:30px;height:30px;}" +
        ".pt-btn svg{width:15px;height:15px;}}" +
        "@media(min-width:700px){#pt-sheet-bg{align-items:center;}#pt-sheet{border-radius:16px;}}";

    document.head.appendChild(style);



    /* ---------- prices, specials and faster product opening ---------- */

    function priceParts(value) {
        var n = Math.round(Number(value) * 100) / 100;
        var bits = n.toFixed(2).split(".");
        return { whole: bits[0].replace(/\B(?=(\d{3})+(?!\d))/g, " "), cents: bits[1] };
    }

    // Plain text price: R1 299.00 (always two decimals).
    PT.money = function (value) {
        if (value == null || value === "" || !isFinite(Number(value))) { return ""; }
        var p = priceParts(value);
        return "R" + p.whole + "." + p.cents;
    };

    // Works out whether a product has a live special. Must match the rule the database uses:
    // a special price below the normal price, and not past its end date.
    PT.sale = function (product) {
        var price = Number(product.price) || 0;
        var sp = product.sale_price == null ? null : Number(product.sale_price);
        var starts = product.sale_starts_at ? new Date(product.sale_starts_at) : null;
        var ends = product.sale_ends_at ? new Date(product.sale_ends_at) : null;
        var started = !starts || isNaN(starts.getTime()) || starts.getTime() <= Date.now();
        var notEnded = !ends || isNaN(ends.getTime()) || ends.getTime() > Date.now();
        var live = started && notEnded;
        var priced = live && sp != null && isFinite(sp) && sp > 0 && sp < price;
        var pct = priced ? Math.round((price - sp) / price * 100) : 0;
        return {
            priced: priced,
            now: priced ? sp : price,
            was: price,
            save: priced ? price - sp : 0,
            pct: pct,
            label: live && product.sale_label ? String(product.sale_label) : "",
            ends: live && ends && !isNaN(ends.getTime()) ? ends : null
        };
    };

    PT.endsText = function (product) {
        var s = PT.sale(product);
        if (!s.ends || !(s.priced || s.label)) { return ""; }
        var ms = s.ends.getTime() - Date.now();
        if (ms <= 24 * 3600 * 1000) { return "Ends today"; }
        var days = Math.ceil(ms / (24 * 3600 * 1000));
        if (days <= 7) { return "Ends in " + days + " days"; }
        return "Ends " + s.ends.toLocaleDateString("en-ZA", { day: "numeric", month: "short" });
    };

    // Price block: big price with small cents, old price struck through on specials.
    PT.price = function (product, opts) {
        opts = opts || {};
        var s = PT.sale(product);
        var p = priceParts(s.now);

        var html = '<div class="pt-pricebox' + (opts.large ? " pt-large" : "") + '">' +
            '<span class="pt-price' + (s.priced ? " pt-sale" : "") + '">' +
            '<span class="pt-cur">R</span><span class="pt-whole">' + esc(p.whole) + '</span>' +
            '<span class="pt-cents">.' + esc(p.cents) + '</span></span>';

        if (s.priced) {
            html += '<span class="pt-was">' + esc(PT.money(s.was)) + '</span>';
            if (opts.large) { html += '<span class="pt-save">You save ' + esc(PT.money(s.save)) + '</span>'; }
        }

        html += '</div>';

        var ends = PT.endsText(product);
        if (ends) { html += '<div class="pt-ends">' + esc(ends) + '</div>'; }

        return html;
    };

    // Corner tags for the image: percentage off, and the supplier's offer label.
    PT.ribbons = function (product) {
        var s = PT.sale(product);
        var out = "";
        if (s.priced && s.pct >= 1) { out += '<span class="pt-ribbon pt-red">-' + s.pct + '%</span>'; }
        if (s.label) { out += '<span class="pt-ribbon pt-red">' + esc(s.label) + '</span>'; }
        return out ? '<div class="pt-ribbons">' + out + '</div>' : "";
    };

    // Small thumbnail for lists. New uploads have one (name ends _f.jpg -> _t.jpg).
    PT.thumb = function (url) {
        var u = String(url || "");
        return /_f\.jpg(\?|$)/.test(u) ? u.replace(/_f\.jpg/, "_t.jpg") : u;
    };

    PT.img = function (url, alt) {
        var thumb = PT.thumb(url);
        return '<img src="' + esc(thumb) + '" data-full="' + esc(url) + '" alt="' + esc(alt) +
               '" loading="lazy" decoding="async" referrerpolicy="no-referrer" ' +
               'onerror="PT.imgFallback(this)" style="width:100%;height:100%;object-fit:cover;">';
    };

    PT.imgFallback = function (img) {
        var full = img.getAttribute("data-full");
        if (full && img.src !== full) {
            img.removeAttribute("onerror");
            img.src = full;
            return;
        }
        img.onerror = null;
        var placeholder = document.createElement("div");
        placeholder.className = "pt-image-unavailable";
        placeholder.setAttribute("role", "img");
        placeholder.setAttribute("aria-label", "Product image unavailable");
        placeholder.textContent = "Image temporarily unavailable";
        placeholder.style.cssText = "width:100%;height:100%;min-height:120px;display:flex;align-items:center;justify-content:center;padding:12px;box-sizing:border-box;background:#f1f1f1;color:#666;text-align:center;font:12px Arial,sans-serif;";
        img.replaceWith(placeholder);
    };

    // Remember the product you tapped so the product page can show it straight away.
    var stash = {};

    PT.stash = function (items) {
        (Array.isArray(items) ? items : [items]).forEach(function (p) { if (p && p.id) { stash[p.id] = p; } });
    };

    // Cache product details for a fast first paint when a normal product link is followed.
    PT.prepareOpen = function (id) {
        try {
            if (stash[id]) { sessionStorage.setItem("ptProduct:" + id, JSON.stringify({ t: Date.now(), p: stash[id] })); }
        } catch (e) { /* storage blocked */ }
    };

    PT.open = function (id) {
        PT.prepareOpen(id);
        window.location.href = "product.html?id=" + encodeURIComponent(id);
    };

    PT.cached = function (id) {
        try {
            var raw = JSON.parse(sessionStorage.getItem("ptProduct:" + id));
            if (raw && Date.now() - raw.t < 120000) { return raw.p; }
        } catch (e) { /* ignore */ }
        return null;
    };

    /* ---------- star ratings ---------- */

    PT.ratings = {};

    // avg 0-5 -> a row of five stars, filled to the average.
    PT.stars = function (avg) {
        var pct = Math.max(0, Math.min(5, Number(avg) || 0)) / 5 * 100;
        return '<span class="pt-stars" style="--p:' + pct.toFixed(0) + '%" role="img" aria-label="' +
               esc((Number(avg) || 0).toFixed(1)) + ' out of 5 stars">★★★★★</span>';
    };

    // Small "stars (12)" line for cards. Empty when a product has no reviews.
    PT.ratingLine = function (id) {
        var r = PT.ratings[id];
        if (!r || !r.count) { return ""; }
        return '<span class="pt-rating">' + PT.stars(r.avg) + '<span class="pt-rcount">(' + esc(r.count) + ')</span></span>';
    };

    // Looks up ratings for these products (ignored quietly if reviews are not set up yet).
    PT.fetchRatings = async function (ids) {
        if (!client || !ids || ids.length === 0) { return PT.ratings; }
        try {
            var res = await client.from("product_review_stats")
                .select("product_id, review_count, avg_rating").in("product_id", ids);
            if (!res.error && res.data) {
                res.data.forEach(function (r) {
                    PT.ratings[r.product_id] = { avg: Number(r.avg_rating), count: Number(r.review_count) };
                });
            }
        } catch (e) { /* no ratings available */ }
        return PT.ratings;
    };

    // Fills every <span data-rating-for="product id"> on the page.
    PT.paintRatings = function () {
        document.querySelectorAll("[data-rating-for]").forEach(function (el) {
            el.innerHTML = PT.ratingLine(el.getAttribute("data-rating-for"));
        });
    };

    var priceStyle = document.createElement("style");
    priceStyle.textContent =
        ".pt-pricebox{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 10px;margin:12px 0 2px;}" +
        ".pt-price{font-family:Arial,Helvetica,sans-serif;font-weight:700;color:#111;letter-spacing:-.02em;" +
        "font-variant-numeric:tabular-nums;white-space:nowrap;line-height:1;}" +
        ".pt-cur{font-size:.62em;font-weight:700;margin-right:2px;vertical-align:.32em;}" +
        ".pt-whole{font-size:1.5em;}" +
        ".pt-cents{font-size:.62em;font-weight:700;vertical-align:.32em;margin-left:1px;}" +
        ".pt-pricebox{font-size:15px;}" +
        ".pt-pricebox.pt-large{font-size:22px;margin:16px 0 4px;}" +
        ".pt-price.pt-sale{color:#d00000;}" +
        ".pt-was{color:#888;text-decoration:line-through;font-size:.92em;font-variant-numeric:tabular-nums;}" +
        ".pt-save{color:#16803c;font-weight:700;font-size:.8em;}" +
        ".pt-ends{color:#b45f00;font-size:12px;font-weight:700;margin-bottom:6px;}" +
        ".pt-ribbons{position:absolute;top:8px;left:8px;display:flex;flex-direction:column;align-items:flex-start;gap:4px;z-index:2;}" +
        ".pt-ribbon{padding:4px 9px;border-radius:4px;font:bold 12px Arial,Helvetica,sans-serif;color:#fff;" +
        "letter-spacing:.02em;text-transform:uppercase;box-shadow:0 1px 4px rgba(0,0,0,.25);}" +
        ".pt-red{background:#e00000;}" +
        ".pt-dark{background:#111;}" +
        ".pt-stars{display:inline-block;font-size:15px;letter-spacing:1px;line-height:1;" +
        "background:linear-gradient(90deg,#f2a900 var(--p,0%),#d9d9d9 var(--p,0%));" +
        "-webkit-background-clip:text;background-clip:text;color:transparent;-webkit-text-fill-color:transparent;}" +
        ".pt-rating{display:inline-flex;align-items:center;gap:5px;margin:4px 0 0;}" +
        ".pt-rcount{color:#777;font-size:12px;}" +
        "@media(max-width:700px){.pt-ribbons{top:5px;left:5px;}.pt-ribbon{font-size:10px;padding:3px 7px;}}";
    document.head.appendChild(priceStyle);

    /* ---------- icons ---------- */

    var HEART_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>';
    var SHARE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>';
    var CHAT_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
        '<circle cx="12" cy="12" r="12" fill="#25D366" stroke="none"/>' +
        '<path d="M12 5.5a6.5 6.5 0 0 0-5.6 9.8L5.5 18.5l3.3-.9A6.5 6.5 0 1 0 12 5.5z" fill="none" stroke="#fff" stroke-width="1.3"/>' +
        '<path d="M9.2 9.6c.2-.4.4-.4.6-.4h.4c.2 0 .4 0 .5.4.2.4.6 1.3.6 1.4.1.1.1.3 0 .4-.1.2-.2.3-.3.4-.1.2-.3.3-.1.6.2.3.8 1.2 1.7 1.7.8.5 1 .4 1.2.2.2-.2.5-.6.7-.8.2-.2.3-.2.5-.1.2.1 1.2.6 1.4.7.2.1.3.1.4.2 0 .2 0 .8-.3 1.1-.3.4-1.1.8-1.8.8-.6 0-2-.2-3.4-1.4-1.6-1.4-2.3-2.6-2.4-2.9-.1-.3-.7-1.1-.7-2.1 0-1 .5-1.5.7-1.7z" fill="#fff" stroke="none"/>' +
        '</svg>';
    var WRENCH_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.7 6.3a4 4 0 0 0 5 5L11 20a2.1 2.1 0 0 1-3-3l8.7-8.7z"/><path d="M14.7 6.3a4 4 0 0 1 5-1.6l-2.5 2.5.6 1.9 1.9.6 2.5-2.5a4 4 0 0 1-1.6 5"/></svg>';
    var LINK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/></svg>';
    var FB_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#1877F2" stroke="none"/><path d="M13.6 21v-7.3h2.4l.4-2.9h-2.8v-1.7c0-.8.2-1.4 1.4-1.4h1.5V5c-.3 0-1.2-.1-2.2-.1-2.2 0-3.7 1.3-3.7 3.8v2.1H8.2v2.9h2.4V21h3z" fill="#fff" stroke="none"/></svg>';
    var X_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#000" stroke="none"/><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/></svg>';
    var REDDIT_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
        '<circle cx="12" cy="12" r="12" fill="#FF4500" stroke="none"/>' +
        '<circle cx="12" cy="14" r="5" fill="#fff" stroke="none"/>' +
        '<circle cx="18.5" cy="9.5" r="1.6" fill="#fff" stroke="none"/>' +
        '<line x1="14.6" y1="10.2" x2="17.3" y2="9.8" stroke="#fff" stroke-width="0.9"/>' +
        '<circle cx="18.5" cy="9.5" r="0.7" fill="#FF4500" stroke="none"/>' +
        '<circle cx="9.8" cy="13.6" r="0.9" fill="#FF4500" stroke="none"/>' +
        '<circle cx="14.2" cy="13.6" r="0.9" fill="#FF4500" stroke="none"/>' +
        '<path d="M9.8 16c.6.5 1.4.8 2.2.8s1.6-.3 2.2-.8" fill="none" stroke="#FF4500" stroke-width="0.8" stroke-linecap="round"/>' +
        '<ellipse cx="7.3" cy="12.6" rx="1.3" ry="1" fill="#fff" stroke="none"/>' +
        '<ellipse cx="16.7" cy="12.6" rx="1.3" ry="1" fill="#fff" stroke="none"/>' +
        '</svg>';


    /* ---------- buttons you place on pages ---------- */

    // Round heart for product cards (put inside a position:relative box).
    PT.heartButton = function (id) {
        return '<button type="button" class="pt-btn" data-pt-fav="' + esc(id) + '"' +
               ' aria-label="Save to favourites" aria-pressed="false">' + HEART_SVG + '</button>';
    };

    // Round share button. Needs the product so the message can include name and price.
    PT.shareButton = function (product) {
        return '<button type="button" class="pt-btn" data-pt-share="' + esc(product.id) + '"' +
               ' data-name="' + esc(product.name) + '" data-price="' + esc(PT.sale(product).now) + '"' +
               ' aria-label="Share this product">' + SHARE_SVG + '</button>';
    };

    // Both together, positioned top-right of the nearest relative parent.
    PT.cardActions = function (product) {
        return '<div class="pt-actions">' + PT.heartButton(product.id) + PT.shareButton(product) + '</div>';
    };

    // Wider labelled buttons for the product page.
    PT.heartPill = function (id) {
        return '<button type="button" class="pt-pill" data-pt-fav="' + esc(id) + '"' +
               ' aria-pressed="false">' + HEART_SVG + '<span data-pt-fav-label>Save</span></button>';
    };

    PT.sharePill = function (product) {
        return '<button type="button" class="pt-pill" data-pt-share="' + esc(product.id) + '"' +
               ' data-name="' + esc(product.name) + '" data-price="' + esc(PT.sale(product).now) + '">' +
               SHARE_SVG + 'Share</button>';
    };


    /* ---------- favourites ---------- */

    PT.isFavourite = function (id) { return favourites.has(String(id)); };
    PT.favouriteIds = function () { return Array.from(favourites); };
    PT.count = function () { return favourites.size; };
    PT.isLoggedIn = function () { return !!user; };
    PT.onChange = function (fn) { changeListeners.push(fn); };

    function notifyChange() {
        PT.refresh();
        changeListeners.forEach(function (fn) {
            try { fn(PT.favouriteIds()); } catch (e) { console.error(e); }
        });
    }

    PT.refresh = function () {

        document.querySelectorAll("[data-pt-fav]").forEach(function (el) {
            var on = favourites.has(el.getAttribute("data-pt-fav"));
            el.classList.toggle("on", on);
            el.setAttribute("aria-pressed", on ? "true" : "false");

            var label = el.querySelector("[data-pt-fav-label]");
            if (label) { label.textContent = on ? "Saved" : "Save"; }
        });

        document.querySelectorAll("[data-pt-saved-count]").forEach(function (el) {
            el.textContent = favourites.size;
        });
    };

    PT.toggle = async function (id) {

        id = String(id);

        var wasSaved = favourites.has(id);

        // Update the screen straight away; undo if saving fails.
        if (wasSaved) { favourites.delete(id); } else { favourites.add(id); }
        notifyChange();

        if (user && client) {

            var result;

            if (wasSaved) {
                result = await client.from("product_favourites")
                    .delete().eq("product_id", id).eq("user_id", user.id);
            } else {
                result = await client.from("product_favourites").insert({ product_id: id });
                if (result.error && result.error.code === "23505") { result = { error: null }; }
            }

            if (result.error) {
                console.error(result.error);
                if (wasSaved) { favourites.add(id); } else { favourites.delete(id); }
                notifyChange();
                PT.toast("We couldn't update your saved items. Please try again.");
                return;
            }

        } else {
            writeLocal(Array.from(favourites));
        }

        PT.toast(wasSaved
            ? "Removed from your saved items"
            : (user ? "Saved to your account" : "Saved on this device. Log in to keep it on your account."));
    };

    PT.init = function (supabaseClient) {

        client = supabaseClient;

        return (async function () {

            var session = null;

            try {
                var res = await client.auth.getSession();
                session = res && res.data && res.data.session;
            } catch (e) {
                console.error(e);
            }

            user = session ? session.user : null;

            if (!user) {
                favourites = new Set(readLocal());
                notifyChange();
                return;
            }

            var saved = await client.from("product_favourites").select("product_id");

            if (saved.error) {
                console.error(saved.error);
            }

            favourites = new Set((saved.data || []).map(function (row) { return String(row.product_id); }));

            // Move anything saved as a guest into the account.
            var local = readLocal().filter(function (id) { return !favourites.has(id); });

            if (local.length) {

                var results = await Promise.all(local.map(function (id) {
                    return client.from("product_favourites").insert({ product_id: id })
                        .then(function (r) { return { id: id, ok: !r.error || r.error.code === "23505" }; });
                }));

                results.forEach(function (r) { if (r.ok) { favourites.add(r.id); } });
            }

            writeLocal([]);
            notifyChange();

        })();
    };


    /* ---------- toast ---------- */

    PT.toast = function (message) {

        var el = document.getElementById("pt-toast");

        if (!el) {
            el = document.createElement("div");
            el.id = "pt-toast";
            el.setAttribute("role", "status");
            document.body.appendChild(el);
        }

        el.textContent = message;
        el.classList.add("show");

        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2600);
    };


    /* ---------- share sheet ---------- */

    function copyText(text) {

        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text);
        }

        return new Promise(function (resolve, reject) {
            var box = document.createElement("textarea");
            box.value = text;
            box.style.position = "fixed";
            box.style.opacity = "0";
            document.body.appendChild(box);
            box.select();

            try {
                document.execCommand("copy") ? resolve() : reject(new Error("copy failed"));
            } catch (e) {
                reject(e);
            } finally {
                document.body.removeChild(box);
            }
        });
    }

    function closeSheet() {
        var bg = document.getElementById("pt-sheet-bg");
        if (bg) { bg.remove(); }
        document.removeEventListener("keydown", onSheetKey);
    }

    function onSheetKey(e) {
        if (e.key === "Escape") { closeSheet(); }
    }

    PT.share = function (product) {

        closeSheet();

        var url = previewUrl(product.id);
        var name = product.name || "this product";
        var price = money(product.price);

        var headline = name + (price ? " for " + price : "") + " on PoundTech";

        var whatsappText = headline + "\n" + url;

        var mechanicText =
            "Hi, can you check if this part fits my car and let me know what it would cost to fit?\n" +
            headline + "\n" + url;

        var fbShareUrl = "https://www.facebook.com/sharer/sharer.php?u=" + encodeURIComponent(url);
        var xShareUrl = "https://twitter.com/intent/tweet?text=" + encodeURIComponent(headline) +
            "&url=" + encodeURIComponent(url);
        var redditShareUrl = "https://www.reddit.com/submit?url=" + encodeURIComponent(url) +
            "&title=" + encodeURIComponent(headline);

        var canNativeShare = typeof navigator.share === "function";

        var bg = document.createElement("div");
        bg.id = "pt-sheet-bg";

        bg.innerHTML =
            '<div id="pt-sheet" role="dialog" aria-modal="true" aria-label="Share this product">' +
                '<h3>Share this product</h3>' +
                '<p class="pt-sub">' + esc(name) + (price ? " &middot; " + esc(price) : "") + '</p>' +
                (canNativeShare
                    ? '<button type="button" class="pt-opt" data-act="native">' + SHARE_SVG + '<span>Share&hellip;</span></button>'
                    : "") +
                '<a class="pt-opt" target="_blank" rel="noopener noreferrer" href="https://wa.me/?text=' +
                    encodeURIComponent(whatsappText) + '">' + CHAT_SVG + '<span>WhatsApp</span></a>' +
                '<a class="pt-opt" target="_blank" rel="noopener noreferrer" href="https://wa.me/?text=' +
                    encodeURIComponent(mechanicText) + '">' + WRENCH_SVG +
                    '<span>Ask my mechanic<small>Sends a WhatsApp asking if it fits and what fitting costs</small></span></a>' +
                '<a class="pt-opt" target="_blank" rel="noopener noreferrer" href="' + fbShareUrl + '">' +
                    FB_SVG + '<span>Facebook</span></a>' +
                '<a class="pt-opt" target="_blank" rel="noopener noreferrer" href="' + xShareUrl + '">' +
                    X_SVG + '<span>X (Twitter)</span></a>' +
                '<a class="pt-opt" target="_blank" rel="noopener noreferrer" href="' + redditShareUrl + '">' +
                    REDDIT_SVG + '<span>Reddit</span></a>' +
                '<button type="button" class="pt-opt" data-act="copy">' + LINK_SVG + '<span>Copy link</span></button>' +
                '<button type="button" class="pt-close" data-act="close">Close</button>' +
            '</div>';

        document.body.appendChild(bg);
        document.addEventListener("keydown", onSheetKey);

        bg.addEventListener("click", function (e) {

            if (e.target === bg) { closeSheet(); return; }

            var button = e.target.closest("[data-act]");

            if (!button) {
                if (e.target.closest("a.pt-opt")) { setTimeout(closeSheet, 150); }
                return;
            }

            var act = button.getAttribute("data-act");

            if (act === "close") {
                closeSheet();
            } else if (act === "copy") {
                copyText(url).then(function () {
                    closeSheet();
                    PT.toast("Link copied");
                }).catch(function () {
                    PT.toast("Couldn't copy. Long-press the page address instead.");
                });
            } else if (act === "native") {
                navigator.share({ title: headline, text: headline, url: url })
                    .then(closeSheet)
                    .catch(function () { /* cancelled */ });
            }
        });
    };


    /* ---------- vehicle fit (same rules as the homepage) ---------- */

    var MAKE_ALIASES = {
        "volkswagen": ["volkswagen", "vw"],
        "mercedes benz": ["mercedes benz", "mercedes"],
        "bmw": ["bmw"],
        "toyota": ["toyota"]
    };

    function normalise(value) {
        return String(value || "").trim().toLowerCase().replace(/[-_]/g, " ").replace(/\s+/g, " ");
    }

    // Year handling, pulled out so both the range and single-year cases share it.
    // IMPORTANT: this runs on the RAW (un-normalised) entry text, because normalise()
    // turns "-" into a space -- "2016-2020" would become "2016 2020" and look just
    // like two standalone years, silently breaking every ranged fitment.
    function yearMatches(rawEntry, vehicleYear) {

        var year = parseInt(vehicleYear, 10);
        if (!Number.isFinite(year)) { return true; } // no usable vehicle year: don't exclude on it

        // "2016-2020", "2016 - 2020", "2016 to 2020", or an en/em dash.
        var range = rawEntry.match(/\b((?:19|20)\d{2})\s*(?:-|–|—|to)\s*((?:19|20)\d{2})\b/i);
        if (range) {
            var lo = parseInt(range[1], 10), hi = parseInt(range[2], 10);
            if (lo > hi) { var t = lo; lo = hi; hi = t; }
            return year >= lo && year <= hi;
        }

        // Open-ended: "2016+", "2016 onwards", "2016 and up", "2016 or newer/later".
        // (no trailing \b after "+" -- a non-word character at end of string never
        // satisfies \b, so that branch would otherwise silently never match)
        var open = rawEntry.match(/\b((?:19|20)\d{2})\s*(?:\+|(?:onwards?|and up|or (?:newer|later))\b)/i);
        if (open) {
            return year >= parseInt(open[1], 10);
        }

        // Otherwise, a plain list of individual years, e.g. "2016, 2018, 2020".
        var years = rawEntry.match(/\b(?:19|20)\d{2}\b/g);
        return !years || years.map(Number).indexOf(year) !== -1;
    }

    // Returns "match", "universal", "unknown" or "mismatch".
    PT.fit = function (product, vehicle) {

        var raw = String(product.vehicle_compatibility || "").trim();

        if (!raw) { return "unknown"; }

        var rawEntries = raw.split(/[,;\n]+/).map(function (e) { return e.trim(); }).filter(Boolean);

        if (rawEntries.some(function (e) { return normalise(e) === "universal"; })) { return "universal"; }

        var make = normalise(vehicle.make);
        var model = normalise(vehicle.model);
        var makes = MAKE_ALIASES[make] || [make];
        var vehicleName = normalise(vehicle.make + " " + vehicle.model);

        var matches = rawEntries.some(function (rawEntry) {

            var entry = normalise(rawEntry);

            var nameMatches = entry.indexOf(vehicleName) !== -1 ||
                (makes.some(function (alias) { return entry.indexOf(alias) !== -1; }) &&
                 entry.indexOf(model) !== -1);

            if (!nameMatches) { return false; }

            return yearMatches(rawEntry, vehicle.year);
        });

        return matches ? "match" : "mismatch";
    };


    /* ---------- wiring ---------- */

    // Capture phase so a tap on a heart or share button never opens the product card underneath.
    document.addEventListener("click", function (e) {

        var heart = e.target.closest && e.target.closest("[data-pt-fav]");

        if (heart) {
            e.preventDefault();
            e.stopPropagation();
            PT.toggle(heart.getAttribute("data-pt-fav"));
            return;
        }

        var share = e.target.closest && e.target.closest("[data-pt-share]");

        if (share) {
            e.preventDefault();
            e.stopPropagation();
            PT.share({
                id: share.getAttribute("data-pt-share"),
                name: share.getAttribute("data-name"),
                price: share.getAttribute("data-price")
            });
        }
    }, true);

    // Buttons added later (when a page redraws its product list) pick up their saved state.
    var refreshTimer = null;

    new MutationObserver(function () {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(PT.refresh, 30);
    }).observe(document.documentElement, { childList: true, subtree: true });

})();
