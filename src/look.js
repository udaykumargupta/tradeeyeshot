// The Pro theme — content script. Gives the trading site the Pro theme's colours, font and panel style while
// leaving the site itself alone: nothing on the page is moved, removed or relabelled, and no event is
// touched, so every site feature keeps working. All of it is CSS in three <style> elements:
//   - colours: the site's own stylesheets are read and every rule that sets a colour gets an
//     override with the Pro theme colour (src/look-palette.js), so classes the site adds later are
//     covered too;
//   - inline colours (style="…" and SVG fill/stroke attributes, set by the site's scripts): attribute
//     selectors, collected as they appear;
//   - base: the theme's font (Inter, bundled), the header, black gutters between panels, tabs and buttons;
//   - the order book's rows, Total column, depth bars and middle row: src/look-book.js.
// Every rule is scoped to html.tl-look, so turning the look off (popup, or the extension off) is a
// class removal. Runs after src/defaults.js and src/look-palette.js, on the trading site's pages only.
(function () {
  'use strict';

  const TL = globalThis.TL;
  const LOG = (TL && TL.LOG_PREFIX) || '[TradeEyeShot]';
  if (!TL || !TL.lookPalette || typeof TL.loadSettings !== 'function' || TL.lookStarted) return;
  TL.lookStarted = true;
  const host = location.hostname;
  const site = TL.siteFor && TL.siteFor(host);
  if (!site || !site.themePaths || !site.themePaths.test(location.pathname)) return; // the theme is per site (src/sites.js)

  const P = TL.lookPalette;
  const ROOT_CLASS = 'tl-look';
  const SCOPE = `html.${ROOT_CLASS}`;
  const OWN = '[data-tl-overlay],[data-tl-pill],[data-tl-look-tip],[data-tl-look-view]'; // the extension's own elements: never restyled
  const MAX_INLINE_RULES = 600;

  // ── Colours from the site's stylesheets ───────────────────────────────────────────────────────

  // One override block per style rule that sets a colour: html.tl-look { <selector> { … } }. CSS
  // nesting keeps any selector valid as written (pseudo-elements, escaped Tailwind classes) and adds
  // html.tl-look's specificity, so the override wins over the original rule.
  function overrideRule(rule) {
    const decls = [];
    for (const prop of rule.style) {
      const value = rule.style.getPropertyValue(prop);
      if (!P.hasColor(value)) continue;
      const mapped = P.mapValue(value, P.roleOf(prop, rule.selectorText));
      if (mapped === value) continue;
      decls.push(`${prop}: ${mapped}${rule.style.getPropertyPriority(prop) ? ' !important' : ''};`);
    }
    if (!decls.length) return '';
    return `${SCOPE} { ${rule.selectorText} { ${decls.join(' ')} } }\n`;
  }

  function overrideRules(rules) {
    let css = '';
    for (const r of rules) {
      if (r instanceof CSSStyleRule) {
        if (r.selectorText) css += overrideRule(r);
      } else if (r instanceof CSSMediaRule || (typeof CSSSupportsRule !== 'undefined' && r instanceof CSSSupportsRule)) {
        const inner = overrideRules(r.cssRules);
        if (inner) css += `@${r instanceof CSSMediaRule ? 'media' : 'supports'} ${r.conditionText} {\n${inner}}\n`;
      }
      // keyframes, font faces and imports carry no colour worth mapping
    }
    return css;
  }

  // The site's own sheets (its CSS host and inline <style>s), never ours.
  function siteSheets() {
    const out = [];
    for (const s of document.styleSheets) {
      const node = s.ownerNode;
      if (node && node.hasAttribute && node.hasAttribute('data-tl-look')) continue;
      if (s.href && !TL.isSiteUrl(site, s.href)) continue; // fonts, third parties
      out.push(s);
    }
    return out;
  }

  let sheetsSeen = '';
  function buildColours() {
    const sheets = siteSheets();
    const key = sheets.map((s) => `${s.href || 'inline'}:${(() => { try { return s.cssRules.length; } catch (_) { return 'x'; } })()}`).join('|');
    if (key === sheetsSeen) return false;
    sheetsSeen = key;
    let css = '';
    for (const s of sheets) {
      try {
        css += overrideRules(s.cssRules);
      } catch (_) {
        /* not readable (no CORS): its colours stay the site's */
      }
    }
    styleEl('colours').textContent = css;
    return true;
  }

  // ── Colours set inline by the site's scripts ──────────────────────────────────────────────────

  const inlineSeen = new Set();
  const inlineRules = [];

  // Top-level "prop: value" pieces of a style attribute (a value can hold ';' only inside parentheses
  // or quotes, which this respects).
  function declarations(text) {
    const out = [];
    let depth = 0;
    let quote = '';
    let start = 0;
    for (let i = 0; i <= text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
      else if ((c === ';' || i === text.length) && depth <= 0) {
        const d = text.slice(start, i).trim();
        if (d) out.push(d);
        start = i + 1;
      }
    }
    return out;
  }

  const attrValue = (v) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

  function noteInline(el) {
    if (inlineRules.length >= MAX_INLINE_RULES || (el.closest && el.closest(OWN))) return false;
    let added = false;
    const style = el.getAttribute('style');
    if (style && P.hasColor(style)) {
      for (const d of declarations(style)) {
        const i = d.indexOf(':');
        if (i < 0) continue;
        const prop = d.slice(0, i).trim().toLowerCase();
        const value = d.slice(i + 1).replace(/!important\s*$/i, '').trim();
        if (!P.hasColor(value) || inlineSeen.has(d)) continue;
        inlineSeen.add(d);
        const mapped = P.mapValue(value, P.roleOf(prop));
        if (mapped === value) continue;
        inlineRules.push(`${SCOPE} [style*="${attrValue(d)}"] { ${prop}: ${mapped} !important; }`);
        added = true;
      }
    }
    for (const attr of ['fill', 'stroke']) {
      const v = el.getAttribute(attr);
      if (!v || !P.hasColor(v) || inlineSeen.has(`${attr}=${v}`)) continue;
      inlineSeen.add(`${attr}=${v}`);
      const mapped = P.mapValue(v, 'fg');
      if (mapped === v) continue;
      inlineRules.push(`${SCOPE} [${attr}="${attrValue(v)}" i] { ${attr}: ${mapped}; }`);
      added = true;
    }
    return added;
  }

  function scanInline(root) {
    let added = false;
    const scope = root && root.querySelectorAll ? root : document;
    if (root && root.nodeType === 1 && (root.hasAttribute('style') || root.hasAttribute('fill') || root.hasAttribute('stroke'))) added = noteInline(root) || added;
    for (const el of scope.querySelectorAll('[style],[fill],[stroke]')) added = noteInline(el) || added;
    if (added) styleEl('inline').textContent = inlineRules.join('\n');
  }

  // ── Fixed styles: font, header, gutters, tabs, buttons ────────────────────────────────────────

  function baseCss() {
    const font = (w) => `@font-face { font-family: 'TL Inter'; font-style: normal; font-weight: ${w}; font-display: swap; src: url('${chrome.runtime.getURL(`vendor/fonts/inter-latin-${w}-normal.woff2`)}') format('woff2'); }`;
    const B = P.THEME;
    const c = (rgb) => `rgb(${rgb.join(', ')})`;
    // The three columns of the futures page (left coin rail | #main-class-div | order column) and the
    // tiles inside the middle one: ticker bar, chart + order book, positions.
    const tiles = [
      '#main-class-div > div:first-child',
      '#main-class-div > div:nth-child(2) > div',
      '#main-class-div > div:nth-child(3)',
      '#main-class-div + div',
      'div:has(+ #main-class-div)',
    ];
    return `${font(400)}\n${font(500)}\n${font(600)}
${SCOPE} {
  --tl-look-gutter: ${c(B.gutter)}; --tl-look-panel: ${c(B.panel)}; --tl-look-input: ${c(B.input)};
  --tl-look-text2: ${c(B.text2)}; --tl-look-accent: ${c(B.accent)};
  scrollbar-color: ${c(B.line)} transparent;
  background-color: ${c(B.gutter)};
}
${SCOPE} body,
${SCOPE} :is(button, input, select, textarea, .tw-font-roboto, [class*="tw-font-\\["]) {
  font-family: 'TL Inter', Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif !important;
  font-feature-settings: 'tnum' 0;
}
${SCOPE} body { -webkit-font-smoothing: antialiased; }
/* the Pro theme writes labels in title case, never in capitals */
${SCOPE} .tw-uppercase { text-transform: none !important; }

/* header bar */
${SCOPE} header, ${SCOPE} header > div > div { background-color: ${c(B.header)} !important; }

/* panels: black gutters between tiles, drawn inside each tile (outlines take no room, so the site's
   layout and every width stay exactly as they were) */
${tiles.map((t) => `${SCOPE} ${t}`).join(',\n')} {
  outline: 2px solid var(--tl-look-gutter) !important; outline-offset: -2px;
}
${SCOPE} #main-class-div, ${SCOPE} #main-class-div > div { border-color: var(--tl-look-gutter) !important; }
${SCOPE} :is(.tw-divide-x, .tw-divide-y) > :not([hidden]) ~ :not([hidden]) { border-color: var(--tl-look-gutter) !important; }
/* the chart row (the chart and the order book beside it): the theme's fixed 668 px, the chart panel's height on
   the theme's own trading page at any window height (the site's is 531 px or more, as tall as its order book) */
${SCOPE} #main-class-div > div:has(#chart_container):not(:has(h1)) { height: 668px !important; min-height: 668px !important; max-height: none !important; }
/* spot: the chart has its own fixed-height box under the pair's ticker bar */
${SCOPE} div[class*="tw-h-[580px]"]:has(> div > #chart_container) { height: 668px !important; min-height: 668px !important; max-height: none !important; }
/* the funding-rate strip at the bottom */
${SCOPE} .tw-sticky.tw-bottom-0, ${SCOPE} .tw-sticky.tw-bottom-0 > .tw-bg-gray-800 { background-color: ${c(B.footer)} !important; }

/* ticker bar: the theme's symbol and figures */
${SCOPE} #main-class-div > div:first-child h1 > div:first-child { font-weight: 600; }
${SCOPE} #main-class-div > div:first-child p { font-size: 12px; }

/* order book / last trades switch → the theme's panel tabs: plain text, left-aligned, an orange bar along
   the bottom edge under the active one. Only the inside of the switch's own box changes. The switch is a pair
   of clickable rounded buttons: the coin picker's search box, rounded too and in the same header, is no tab. */
${SCOPE} #main-class-div > div:first-child div:has(> .tw-rounded-lg.tw-cursor-pointer + .tw-rounded-lg.tw-cursor-pointer) {
  align-self: stretch; align-items: stretch !important; justify-content: flex-start !important; gap: 20px !important; padding-left: 10px;
}
${SCOPE} #main-class-div > div:first-child .tw-rounded-lg.tw-cursor-pointer {
  background: transparent !important; border-color: transparent !important; border-radius: 0 !important;
  height: auto !important; padding: 0 1px !important; font-size: 14px !important; font-weight: 500 !important;
  color: var(--tl-look-text2) !important; box-shadow: inset 0 -2px 0 transparent;
  /* as tall as the row the site gives the switch (53 px on futures, 24 px on spot), the label centred and on
     one line, as wide as its label: the orange bar then sits right under the label on both */
  display: flex !important; align-items: center !important; align-self: stretch !important; flex: none !important;
  white-space: nowrap !important; line-height: normal !important;
}
${SCOPE} #main-class-div > div:first-child .tw-rounded-lg.tw-cursor-pointer:is([class*="tw-bg-gold"], [class*="tw-bg-\\[\\#"], [class*="tw-bg-pro-gold"]) {
  color: ${c(B.text)} !important; box-shadow: inset 0 -2px 0 var(--tl-look-accent);
}
${SCOPE} #main-class-div > div:first-child .tw-rounded-lg.tw-cursor-pointer:hover { color: ${c(B.text)} !important; }
/* the theme's names: "Order Book" and "Recent Trades" (the site's "ORDER BOOK" / "LAST TRADES") */
${SCOPE} #main-class-div > div:first-child :is(.tw-rounded-lg.tw-cursor-pointer:has(+ .tw-rounded-lg.tw-cursor-pointer), .tw-rounded-lg.tw-cursor-pointer + .tw-rounded-lg.tw-cursor-pointer) { font-size: 0 !important; }
${SCOPE} #main-class-div > div:first-child .tw-rounded-lg.tw-cursor-pointer:has(+ .tw-rounded-lg.tw-cursor-pointer)::before { content: 'Order Book'; font-size: 14px; text-transform: none; }
${SCOPE} #main-class-div > div:first-child .tw-rounded-lg.tw-cursor-pointer + .tw-rounded-lg.tw-cursor-pointer::before { content: 'Recent Trades'; font-size: 14px; text-transform: none; }

/* the coin picker (the list that opens from the pair name), futures and spot: one dark panel, the search box
   as an input field, the tabs in grey with the chosen one white over the orange bar, plain column titles, no lines
   between rows, the current and the hovered row in the theme's light hover tint, sub-texts and the "/USDT" part grey,
   the leverage chip as a soft orange pill */
${SCOPE} div:has(> #futures-coin-list-search),
${SCOPE} #futures-coin-list-search,
${SCOPE} div:has(> #futures-coin-list-search) > div:nth-child(2),
${SCOPE} div.tw-block:has(> div > div > #coin_type_default),
${SCOPE} div.tw-block:has(> div > div > #coin_type_default) > div:first-child,
${SCOPE} div:has(> #coin_type_default),
${SCOPE} div:has(> div > #sort-pair) { background-color: var(--tl-look-panel) !important; }
${SCOPE} #futures-coin-list-search input,
${SCOPE} div.tw-block:has(> div > div > #coin_type_default) div[class*="bg-[#2D3748]"] {
  background-color: var(--tl-look-input) !important; border-color: var(--tl-look-input) !important; border-radius: 4px !important;
}
${SCOPE} #futures-coin-list-search input::placeholder,
${SCOPE} div.tw-block:has(> div > div > #coin_type_default) input::placeholder { color: var(--tl-look-text2) !important; }
${SCOPE} div:has(> #futures-coin-list-search) > div:nth-child(2),
${SCOPE} div:has(> #coin_type_default) { border-bottom: 1px solid var(--tl-look-input) !important; }
${SCOPE} div:has(> #futures-coin-list-search) > div:nth-child(2) button span { color: var(--tl-look-text2) !important; }
${SCOPE} div:has(> #futures-coin-list-search) > div:nth-child(2) button span[class*="text-gold"],
${SCOPE} [id^="coin_type_"][class*="border-gold"], ${SCOPE} [id^="coin_type_"][class*="border-gold"] p { color: ${c(B.text)} !important; }
${SCOPE} [id^="coin_type_"]:not([class*="border-gold"]), ${SCOPE} [id^="coin_type_"]:not([class*="border-gold"]) p { color: var(--tl-look-text2) !important; }
${SCOPE} #futures-coin-list-sort, ${SCOPE} div:has(> div > #sort-pair) { border-color: transparent !important; }
${SCOPE} div:has(> #futures-coin-list-search) div[class*="tw-h-14"][class*="cursor-pointer"],
${SCOPE} div.tw-block:has(> div > div > #coin_type_default) div[class*="tw-h-[46px]"][class*="cursor-pointer"] {
  border-bottom-color: transparent !important; background-color: transparent !important;
}
${SCOPE} div:has(> #futures-coin-list-search) div[class*="tw-h-14"][class*="cursor-pointer"]:is([class*="bg-gold-1000"], :hover),
${SCOPE} div.tw-block:has(> div > div > #coin_type_default) div[class*="tw-h-[46px]"][class*="cursor-pointer"]:is([class*="bg-gold-1000"], :hover) {
  background-color: rgba(192, 210, 231, 0.12) !important;
}
${SCOPE} div:has(> #futures-coin-list-search) div[class*="tw-h-14"] [class*="tw-text-gray-"],
${SCOPE} div.tw-block:has(> div > div > #coin_type_default) div[class*="tw-h-[46px]"] :is([class*="tw-text-gray-6"], [class*="4A5568"]) {
  color: var(--tl-look-text2) !important;
}
${SCOPE} div:has(> #futures-coin-list-search) [class*="tw-bg-pro-gold-1100"] {
  background-color: rgba(255, 156, 46, 0.16) !important; color: var(--tl-look-accent) !important;
}

/* order panel: Buy / Sell switch filled green or red, as in the Pro theme, order types as plain tabs */
${SCOPE} #future-side .tw-border-2 { border-color: transparent !important; background-color: var(--tl-look-input) !important; border-radius: 4px !important; }
${SCOPE} #future-side .tw-border-2 > span.tw-absolute { border-color: transparent !important; background-color: ${c(B.green)} !important; border-radius: 4px !important; }
${SCOPE} #future-side .tw-border-2 > span.tw-absolute:not([style*="left: 0px"]) { background-color: ${c(B.red)} !important; }
${SCOPE} #future-side .tw-border-2 > button { font-weight: 600; }
${SCOPE} #future-side .tw-border-2 > button:has(> .tw-text-white) { color: ${c(B.text)} !important; }
${SCOPE} #future-side .tw-border-2 > button:not(:has(> .tw-text-white)) { color: var(--tl-look-text2) !important; }
${SCOPE} #futures-type > div { border-bottom-color: transparent !important; background-color: transparent !important; }
${SCOPE} #futures-type > div > span.tw-absolute { visibility: hidden; }
${SCOPE} #futures-type button > span { font-size: 14px; font-weight: 500; }
${SCOPE} #futures-type button > span:not([class*="tw-text-gold"]) { color: var(--tl-look-text2); }
${SCOPE} [data-testid="orderpad-leverage-chip"], ${SCOPE} [data-testid="orderpad-leverage-chip"] + div { background-color: var(--tl-look-input) !important; }
${SCOPE} #futures-size > div:last-child { background-color: var(--tl-look-input) !important; }

/* buttons: the theme's pills — orange for the main action, grey for the second */
${SCOPE} #trade-widget-container-cta-mobile :is([data-test-id="login-btn"], [data-test-id="signup-btn"]) { border-radius: 999px !important; font-weight: 600 !important; font-size: 14px !important; }
${SCOPE} #trade-widget-container-cta-mobile [data-test-id="login-btn"] { background-color: var(--tl-look-accent) !important; color: ${c(B.onAccent)} !important; }
${SCOPE} #trade-widget-container-cta-mobile [data-test-id="signup-btn"] { background-color: ${c(B.raised)} !important; border-color: transparent !important; color: ${c(B.text)} !important; }
/* the header's "Login / Sign up" link: the theme's orange, same size */
${SCOPE} header [data-test-id="login-btn"] { color: var(--tl-look-accent) !important; }
`;
  }

  // ── Wiring ────────────────────────────────────────────────────────────────────────────────────

  const styles = {};
  function styleEl(name) {
    let s = styles[name];
    if (!s || !s.isConnected) {
      s = document.createElement('style');
      s.setAttribute('data-tl-look', name);
      (document.head || document.documentElement).append(s);
      styles[name] = s;
    }
    return s;
  }

  let observer = null;
  let pending = new Set();
  let timer = 0;
  function flush() {
    timer = 0;
    const roots = pending;
    pending = new Set();
    if (roots.has(document)) {
      buildColours();
      scanInline(document);
      return;
    }
    for (const r of roots) if (r.isConnected) scanInline(r);
  }
  function queue(root) {
    pending.add(root);
    if (!timer) timer = setTimeout(flush, 300);
  }

  function start() {
    if (observer) return;
    styleEl('base').textContent = baseCss();
    buildColours();
    scanInline(document);
    document.documentElement.classList.add(ROOT_CLASS);
    if (TL.lookBook) TL.lookBook.start(P); // the order book (src/look-book.js)
    observer = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'attributes') queue(r.target);
        else if (r.target === document.head || r.target === document.documentElement) queue(document); // a stylesheet came or went
        else for (const n of r.addedNodes) if (n.nodeType === 1) queue(n);
      }
    });
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'fill', 'stroke'] });
  }

  // a stylesheet that finishes loading after it was added
  document.addEventListener('load', (e) => { if (observer && e.target && e.target.tagName === 'LINK') queue(document); }, true);

  function stop() {
    document.documentElement.classList.remove(ROOT_CLASS);
    if (TL.lookBook) TL.lookBook.stop();
    if (observer) observer.disconnect();
    observer = null;
    clearTimeout(timer);
    timer = 0;
    pending.clear();
    for (const s of Object.values(styles)) s.remove();
    for (const k of Object.keys(styles)) delete styles[k];
    sheetsSeen = '';
    inlineSeen.clear();
    inlineRules.length = 0;
  }

  function apply(settings) {
    const on = !!(settings && settings.enabled && settings.proTheme);
    try {
      if (on) {
        start();
        if (TL.lookBook) TL.lookBook.configure(settings);
      } else stop();
    } catch (e) {
      console.warn(LOG, 'Pro theme failed:', (e && e.message) || e);
    }
  }

  TL.loadSettings().then(apply);
  TL.onSettingsChanged(apply);
})();
