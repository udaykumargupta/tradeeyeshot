// The Pro theme for the trading site's order book: 22 px rows with a 2 px gap, a Total column,
// two-tone depth bars (running total faint, the level's own size stronger, both on one scale), the
// middle row with an arrow and the mark price, the theme's header, view buttons and switch, and a hover
// that highlights the rows from the middle and shows their average price and sums. A fourth view
// button adds a side-by-side view (bids left, asks right), drawn from the site's both-sides view.
//
// Everything shown comes from what the site already renders: the rows' prices and sizes, its
// Depth and Quantity/Amount switches, and the mark price in its ticker bar. Nothing on the page is
// written to: the figures go into the extension's own stylesheet (one rule per row position, updated
// through the CSSOM) and into its own hover card, so the site's rows, clicks and switches work as
// before. The one element added inside the site's book is the side-by-side button (its own node,
// next to the site's view buttons). Started and stopped by src/look.js with the rest of the look.
//
// The arithmetic is pure and lives on TL.lookBook too, for the unit tests.
(function () {
  'use strict';

  const TL = (globalThis.TL = globalThis.TL || {});

  // ── Arithmetic ────────────────────────────────────────────────────────────────────────────────

  // "76,043.0" → 76043, "1.2K" → 1200, "₹ 5" → 5; anything else → NaN.
  function parseNum(text) {
    const m = /(-?[\d,]*\.?\d+)\s*([KMB])?/i.exec(String(text || ''));
    if (!m) return NaN;
    const n = Number(m[1].replace(/,/g, ''));
    const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] || '').toLowerCase()] || 1;
    return n * mult;
  }

  function decimalsOf(text) {
    const m = /\.(\d+)/.exec(String(text || '').replace(/,/g, ''));
    return m ? m[1].length : 0;
  }

  function formatNum(v, decimals) {
    if (!Number.isFinite(v)) return '';
    return v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  }

  // One side's levels, nearest the middle first, as { lvl, cum }. `cumulative`: the site shows running
  // totals already (its Depth switch), so a level's own size is the step from the previous one.
  function sideLevels(values, cumulative) {
    const out = [];
    let cum = 0;
    let prev = 0;
    for (const v of values) {
      const x = Number.isFinite(v) && v > 0 ? v : 0;
      let lvl;
      if (cumulative) {
        lvl = Math.max(0, x - prev);
        prev = Math.max(prev, x);
        cum = prev;
      } else {
        lvl = x;
        cum += x;
      }
      out.push({ lvl, cum });
    }
    return out;
  }

  // Bar widths in % for both sides. The theme draws them on one scale: the largest running total of the
  // levels on screen (either side).
  function bars(asks, bids) {
    const max = Math.max(0, ...asks.map((l) => l.cum), ...bids.map((l) => l.cum));
    const pct = (v) => (max > 0 ? Math.min(100, (v / max) * 100) : 0);
    const map = (side) => side.map((l) => ({ lvl: pct(l.lvl), cum: pct(l.cum) }));
    return { asks: map(asks), bids: map(bids), max };
  }

  // How many 24 px rows fit per side in `height` px shared by `sides` lists (at least one).
  function rowsThatFit(height, sides, pitch = 24) {
    if (!(height > 0) || !(sides > 0)) return 1;
    return Math.max(1, Math.floor(height / sides / pitch));
  }

  // Sums from the middle to row `index` (inclusive): average price, base and quote totals. `unit` is
  // what the sizes are in: 'base' (Quantity, e.g. BTC) or 'quote' (Amount, e.g. USDT).
  function hoverSums(prices, levels, index, unit) {
    let base = 0;
    let quote = 0;
    for (let i = 0; i <= index && i < levels.length; i++) {
      const p = prices[i];
      const q = levels[i].lvl;
      if (!(p > 0)) continue;
      if (unit === 'quote') {
        quote += q;
        base += q / p;
      } else {
        base += q;
        quote += q * p;
      }
    }
    return { avg: base > 0 ? quote / base : NaN, base, quote };
  }

  const cssString = (s) => `"${String(s).replace(/["\\]/g, '\\$&').replace(/[\n\r]/g, ' ')}"`;

  // ── On the page ───────────────────────────────────────────────────────────────────────────────

  const SCOPE = 'html.tl-look';
  const LISTS = ':is(#orderbook-sell, #orderbook-buy)';
  const MAX_ROWS = 40;
  const MEDIA = '(min-width: 1024px)'; // the site's desktop layout; its phone layout is left alone

  // The order book's boxes, found from its two lists: lists box (asks, middle row, bids) inside the
  // book box (view buttons, spacer, column header, lists box) inside the panel.
  function findBook() {
    const list = document.querySelector('#orderbook-sell, #orderbook-buy');
    if (!list) return null;
    const lists = list.parentElement;
    const wrap = lists && lists.parentElement;
    const panel = wrap && wrap.parentElement;
    if (!panel) return null;
    return {
      lists,
      wrap,
      panel,
      sell: lists.querySelector(':scope > #orderbook-sell'),
      buy: lists.querySelector(':scope > #orderbook-buy'),
      mid: [...lists.children].find((c) => !c.id) || null,
      header: wrap.children[2] || null,
    };
  }

  function bookCss(B) {
    const c = (rgb, a) => (a === undefined ? `rgb(${rgb.join(', ')})` : `rgba(${rgb.join(', ')}, ${a})`);
    const W = `${SCOPE} div:has(> div > ${LISTS})`; // the book box
    const svg = (body) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'>${body}</svg>`)}")`;
    const red = '#f63649';
    const green = '#06c167';
    const lines = "<g fill='#a3a7ad'><rect x='9' y='2' width='6' height='2'/><rect x='9' y='5.5' width='6' height='2'/><rect x='9' y='9' width='6' height='2'/><rect x='9' y='12.5' width='6' height='2'/></g>";
    const icon = {
      both: svg(`<rect x='1' y='2' width='6' height='5.5' fill='${red}'/><rect x='1' y='9' width='6' height='5.5' fill='${green}'/>${lines}`),
      sell: svg(`<rect x='1' y='2' width='6' height='12.5' fill='${red}'/>${lines}`),
      buy: svg(`<rect x='1' y='2' width='6' height='12.5' fill='${green}'/>${lines}`),
      flag: svg(`<path d='M3 2h1.4v12H3z' fill='#ff9c2e'/><path d='M4.4 2.5h8l-1.8 3 1.8 3h-8z' fill='#ff9c2e'/>`),
      up: svg(`<path d='M8 2.5l4.5 4.6-1 1L8.7 5.3V14H7.3V5.3L4.5 8.1l-1-1z' fill='${green}'/>`),
      down: svg(`<path d='M8 13.5l4.5-4.6-1-1-2.8 2.8V2H7.3v8.7L4.5 7.9l-1 1z' fill='${red}'/>`),
      caret: svg("<path d='M4 6h8l-4 5z' fill='#81858c'/>"),
      side: svg(`<rect x='1' y='2' width='6' height='3' fill='${green}'/><rect x='9' y='2' width='6' height='3' fill='${red}'/><g fill='#a3a7ad'><rect x='1' y='6.5' width='2' height='7.5'/><rect x='5' y='6.5' width='2' height='7.5'/><rect x='9' y='6.5' width='2' height='7.5'/><rect x='13' y='6.5' width='2' height='7.5'/></g>`),
    };
    const row = `${SCOPE} ${LISTS} > div`;
    const S = `${SCOPE}.tl-ob-side`; // the side-by-side view
    const SW = `${S} div:has(> div > ${LISTS})`;
    const sellRow = `${SCOPE} #orderbook-sell > div`;
    const buyRow = `${SCOPE} #orderbook-buy > div`;
    return `@media ${MEDIA} {
/* panel: rows run edge to edge */
${SCOPE} div:has(> div > div > ${LISTS}) { padding: 0 !important; }
/* view buttons and Depth switch: a 32 px row */
${W} > :first-child { height: 32px !important; padding: 4px 12px !important; }
${W} > :first-child > :first-child { width: auto !important; column-gap: 3.3px !important; }
${W} > :first-child > :first-child > div { width: 24px; height: 20px; background: center / 16px 16px no-repeat; opacity: .4; }
${W} > :first-child > :first-child > div > svg { visibility: hidden; }
${W} > :first-child > :first-child > div:has(use[href*="buy-sell-orderbook"]) { background-image: ${icon.both}; }
${W} > :first-child > :first-child > div:has(use[href*="#sprite-sell-orderbook"]) { background-image: ${icon.sell}; }
${W} > :first-child > :first-child > div:has(use[href*="#sprite-buy-orderbook"]) { background-image: ${icon.buy}; }
${W} > :first-child > :first-child > div:has(use[href*="-selected-icon"]:not([href*="unselected"]), use[href$="#sprite-buy-sell-orderbook-icon"]) { opacity: 1; }
${W} > :first-child > :last-child { column-gap: 8px !important; color: ${c(B.text2)} !important; font-weight: 500; }
${W} > :first-child div:has(> svg > use[href*="futures-toggle"]) {
  width: 22px; height: 12px; border-radius: 6px; background: radial-gradient(circle, #fff 4px, transparent 4.6px) 0 0 / 12px 12px no-repeat ${c(B.line)};
  transition: background-position 200ms ease, background-color 200ms ease;
}
${W} > :first-child div:has(> svg > use[href*="futures-toggle-on"]) { background-position: 10px 0; background-color: ${c(B.accent)}; }
${W} > :first-child div:has(> svg > use[href*="futures-toggle"]) > svg { visibility: hidden; }
${W} > :nth-child(2) { margin: 0 !important; }
/* the side-by-side button (the extension's) goes second */
${W} > :first-child > :first-child > div:not(:first-child):not([data-tl-look-view]) { order: 2; }
${W} > :first-child > :first-child > [data-tl-look-view] { order: 1; cursor: pointer; background-image: ${icon.side}; }
${SW} > :first-child > :first-child > div { opacity: .4 !important; }
${SW} > :first-child > :first-child > [data-tl-look-view] { opacity: 1 !important; }

/* column header: Price | Qty | Total, 32 px */
${W} > :nth-child(3) {
  display: grid !important; grid-template-columns: 35.5fr 32.25fr 32.25fr; align-items: center;
  height: 32px !important; padding: 0 12px !important; font-size: 12px !important; font-weight: 500; color: ${c(B.text2)} !important;
}
${W} > :nth-child(3) > :first-child, ${W} > :nth-child(3) > :last-child > :first-child { font-size: 0; display: flex; align-items: center; }
${W} > :nth-child(3) > :first-child::before, ${W} > :nth-child(3) > :last-child > :first-child::before { line-height: 16px; }
${W} > :nth-child(3) > :first-child::before { content: var(--tl-ob-price-label, "Price"); font-size: 12px; }
${W} > :nth-child(3) > :last-child { justify-self: end; font-size: 0; }
${W} > :nth-child(3) > :last-child > :first-child::before { content: var(--tl-ob-qty-label, "Qty"); font-size: 12px; }
${W} > :nth-child(3) > :last-child > :last-child { padding: 0 0 0 2px !important; width: 12px; height: 12px; background: ${icon.caret} center / 12px 12px no-repeat; }
${W} > :nth-child(3) > :last-child > :last-child > svg { visibility: hidden; }
${W} > :nth-child(3)::after { content: var(--tl-ob-total-label, "Total"); justify-self: end; line-height: 16px; }

/* the lists: 22 px rows with 2 px gaps; rows that don't fit are left out (src/look-book.js) */
${SCOPE} ${LISTS} { min-height: 0 !important; padding: 0 !important; row-gap: 2px !important; overflow: hidden; }
${row} { height: 22px; }
${row} > :last-child {
  display: grid !important; grid-template-columns: 35.5fr 32.25fr 32.25fr; align-items: center; position: relative; /* text above the bars */
  height: 22px !important; padding: 0 12px !important; font-size: 12px !important; font-weight: 400 !important;
}
${row} > :last-child > * { max-width: none !important; }
${row} > :last-child > :last-child { justify-self: end; color: ${c(B.text)} !important; }
${row} > :last-child::after { content: ""; justify-self: end; color: ${c(B.text)}; font-variant-numeric: tabular-nums; position: relative; }
/* depth bars: the running total (faint, drawn here) under the level's own size (the site's bar) */
${row}::before { content: ""; position: absolute; top: 0; right: 0; height: 100%; width: 0; transition: width 150ms ease-in-out 100ms; }
${sellRow}::before { background: ${c(B.red, 0.16)}; }
${buyRow}::before { background: ${c(B.green, 0.16)}; }
${sellRow} > :first-child > div { background-color: ${c(B.red, 0.2)} !important; }
${buyRow} > :first-child > div { background-color: ${c(B.green, 0.22)} !important; }
/* hover: the rows from the middle to the pointer */
${row} > :first-child::after { content: ""; position: absolute; inset: 0; background: transparent; pointer-events: none; }
${row}:hover > :first-child::after, ${row}:has(~ div:hover) > :first-child::after { background: rgba(192, 210, 231, 0.12); }

/* middle row: arrow, last price, flag and mark price */
${SCOPE} div:has(> ${LISTS}) > div:not([id]) { height: 40px !important; padding: 0 12px !important; justify-content: flex-start !important; }
${SCOPE} div:has(> ${LISTS}) > div:not([id]) > div {
  width: auto !important; flex: none; padding: 0 !important; font-size: 16px !important; font-weight: 600 !important; line-height: 18px;
  display: flex; align-items: center;
}
${SCOPE} div:has(> ${LISTS}) > div:not([id]) > div::before { content: ""; width: 12px; height: 16px; margin-right: 1px; background: center / 12px 12px no-repeat; }
${SCOPE} div:has(> ${LISTS}) > div:not([id]) > div[class*="green"]::before { background-image: ${icon.up}; }
${SCOPE} div:has(> ${LISTS}) > div:not([id]) > div[class*="red"]::before { background-image: ${icon.down}; }
${SCOPE} div:has(> ${LISTS}) > div:not([id])::before {
  content: ""; order: 2; width: 12px; height: 12px; margin: 0 4px 0 12px; background: ${icon.flag} center / 12px 12px no-repeat;
}
${SCOPE} div:has(> ${LISTS}) > div:not([id])::after {
  content: var(--tl-ob-mark, ""); order: 3; font-size: 12px; font-weight: 500; line-height: 15px; color: ${c(B.accent)};
  border-bottom: 1px dashed ${c(B.accent)}; font-variant-numeric: tabular-nums;
}
html.tl-look:not(.tl-ob-mark) div:has(> ${LISTS}) > div:not([id])::before { content: none; }

/* side-by-side view: middle row on top, then Qty | Price  ·  Price | Qty, bids left and asks right,
   nearest prices at the top on both sides, bars growing from the right of each half */
${SW} { display: grid !important; grid-template-columns: 8px minmax(0, 1fr) 6px minmax(0, 1fr); align-content: start; }
${SW} > :first-child { grid-row: 1; grid-column: 1 / -1; }
${SW} > :nth-child(2) { display: none !important; }
${SW} > :nth-child(3) { grid-row: 3; grid-column: 1 / -1; }
${S} div:has(> ${LISTS}) { display: contents !important; }
${S} div:has(> ${LISTS}) > div:not([id]) { grid-row: 2; grid-column: 1 / -1; }
${S} #orderbook-buy { grid-row: 4; grid-column: 2; align-self: start; }
${S} #orderbook-sell { grid-row: 4; grid-column: 4; align-self: start; flex-direction: column !important; justify-content: flex-start !important; }
/* header: each half split in two; the price labels give way first, cut short as "Price(US…" */
${SW} > :nth-child(3) { grid-template-columns: 8px minmax(0, auto) minmax(0, 1fr) 6px minmax(0, 1fr) minmax(0, auto) !important; padding: 0 !important; }
${SW} > :nth-child(3)::before { content: var(--tl-ob-qty-label, "Qty"); grid-row: 1; grid-column: 2; justify-self: start; padding: 0 6px 0 4px; line-height: 16px; white-space: nowrap; }
${SW} > :nth-child(3) > :first-child { grid-row: 1; grid-column: 3; justify-self: stretch; justify-content: flex-end; min-width: 0; padding-right: 4px; overflow: hidden; }
${SW} > :nth-child(3) > :first-child::before { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${SW} > :nth-child(3)::after { content: var(--tl-ob-price-label, "Price"); grid-row: 1; grid-column: 5; justify-self: stretch; min-width: 0; padding-left: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${SW} > :nth-child(3) > :last-child { grid-row: 1; grid-column: 6; justify-self: end; padding: 0 8px 0 6px; white-space: nowrap; }
${S} ${LISTS} > div > :last-child { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) !important; }
${S} ${LISTS} > div > :last-child::after { display: none; }
${S} #orderbook-buy > div > :last-child { padding: 0 4px !important; }
${S} #orderbook-buy > div > :last-child > :first-child { grid-row: 1; grid-column: 2; justify-self: end; }
${S} #orderbook-buy > div > :last-child > :last-child { grid-row: 1; grid-column: 1; justify-self: start; }
${S} #orderbook-sell > div > :last-child { padding: 0 8px 0 2px !important; }
}
/* hover card (the extension's own element, outside the site's DOM) */
[data-tl-look-tip] {
  position: fixed; z-index: 2147483000; pointer-events: none; display: none; min-width: 168px; padding: 8px 12px;
  background: ${c(B.input)}; border-radius: 4px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
  font: 400 12px/18px 'TL Inter', Inter, -apple-system, BlinkMacSystemFont, sans-serif; color: ${c(B.text)};
}
[data-tl-look-tip] > div { display: flex; justify-content: space-between; gap: 16px; }
[data-tl-look-tip] > div > span:first-child { color: ${c(B.text2)}; }
[data-tl-look-tip]::after {
  content: ""; position: absolute; right: -5px; top: calc(50% - 5px); border: 5px solid transparent; border-right: 0; border-left-color: ${c(B.input)};
}
`;
  }

  // ── The live part: rules updated through the CSSOM ────────────────────────────────────────────

  let staticEl = null;
  let liveEl = null;
  let rules = null; // { root, hide: {sell, buy}, height: {sell, buy}, rows: {sell: [{cum, lvl, total}], buy: [...]} }
  const last = new Map(); // CSSStyleRule → "prop:value" written, to skip unchanged writes
  let book = null;
  let observer = null;
  let rebindTimer = 0;
  let frame = 0;
  let waitTimer = 0;
  let lastUpdate = 0;
  const UPDATE_MS = 100;
  let tip = null;
  let hovered = null; // the hovered row element
  let state = null; // the last computed book, for the hover card
  const natural = { key: '', height: 0 }; // the book's height in the site's own layout
  let sideBySide = false; // the side-by-side view is chosen (setting bookSideBySide)
  let switching = false;

  function setProp(rule, prop, value) {
    const key = `${prop}:${value}`;
    if (last.get(rule) === key && rule.style.getPropertyValue(prop) !== '') return;
    last.set(rule, key);
    if (value === '' || value === null) rule.style.removeProperty(prop);
    else rule.style.setProperty(prop, value, 'important');
  }

  function buildRules() {
    // all inside one @media block, like the static rules: the phone layout is left alone
    liveEl.sheet.insertRule(`@media ${MEDIA} {}`, 0);
    const media = liveEl.sheet.cssRules[0];
    const add = (sel) => {
      const i = media.cssRules.length;
      media.insertRule(`${sel} {}`, i);
      return media.cssRules[i];
    };
    const r = { root: add(`${SCOPE} div:has(> div > ${LISTS})`), panel: add(`${SCOPE} div:has(> div > div > ${LISTS})`), hide: {}, height: {}, rows: { sell: [], buy: [] } };
    for (const side of ['sell', 'buy']) {
      const list = `${SCOPE} #orderbook-${side}`;
      r.height[side] = add(list);
      r.hide[side] = add(`${list} > div:nth-child(n+${MAX_ROWS + 1})`);
      for (let i = 1; i <= MAX_ROWS; i++) {
        const row = `${list} > div:nth-child(${i})`;
        r.rows[side].push({ cum: add(`${row}::before`), lvl: add(`${row} > :first-child > div`), total: add(`${row} > :last-child::after`) });
      }
    }
    return r;
  }

  const desktop = () => matchMedia(MEDIA).matches;

  function readSide(list, n) {
    if (!list) return { prices: [], values: [], texts: [] };
    const rows = [...list.children].slice(0, n);
    const prices = [];
    const values = [];
    const texts = [];
    for (const row of rows) {
      const cells = row.lastElementChild ? row.lastElementChild.children : [];
      const pt = cells[0] ? cells[0].textContent : '';
      const qt = cells[1] ? cells[1].textContent : '';
      prices.push(parseNum(pt));
      values.push(parseNum(qt));
      texts.push({ price: pt, qty: qt });
    }
    return { prices, values, texts };
  }

  function tickerText(label) {
    const p = [...document.querySelectorAll('#main-class-div > div:first-child p')].find((e) => e.textContent.trim() === label);
    const v = p && p.parentElement && p.parentElement.nextElementSibling;
    return v ? v.textContent.trim() : '';
  }

  function update() {
    frame = 0;
    lastUpdate = performance.now();
    if (!rules) return;
    // the lists come and go with the site's view buttons: look them up afresh each time
    const found = findBook();
    if (!found) return;
    if (!book || found.wrap !== book.wrap) bind();
    book = found;
    const { wrap, panel, sell, buy, header } = book;

    const depthOn = !!wrap.querySelector(':scope > :first-child use[href*="futures-toggle-on"]');
    const qtyHeader = header && header.lastElementChild ? header.lastElementChild.textContent.trim() : '';
    const unit = /amount/i.test(qtyHeader) ? 'quote' : 'base';
    const priceHeader = header && header.firstElementChild ? header.firstElementChild.textContent : '';
    const quote = (/\(\s*([^)]+?)\s*\)/.exec(priceHeader) || [])[1] || 'USDT';
    const baseEl = document.querySelector('#main-class-div > div:first-child h1 > div:first-child');
    const base = (baseEl && baseEl.textContent.trim()) || '';
    const unitName = unit === 'quote' ? quote : base;

    // The book's height sets the height of the chart row beside it, so it keeps the site's own: measured
    // with the book styles off whenever what drives it (views, rows, window) changes, then pinned.
    const sides = (sell ? 1 : 0) + (buy ? 1 : 0);
    // the side-by-side view is drawn from the site's both-sides view: its two lists next to each other
    const sideView = sideBySide && !!sell && !!buy;
    document.documentElement.classList.toggle('tl-ob-side', sideView);
    addViewButton(wrap);
    const key = `${sides}:${sell ? sell.children.length : 0}:${buy ? buy.children.length : 0}:${innerWidth}x${innerHeight}`;
    if (key !== natural.key) {
      staticEl.disabled = liveEl.disabled = true;
      natural.height = panel.getBoundingClientRect().height;
      staticEl.disabled = liveEl.disabled = false;
      natural.key = key;
    }
    setProp(rules.panel, 'height', `${natural.height}px`);
    setProp(rules.panel, 'box-sizing', 'border-box');
    // rows that fit: that height less the 32 px button row, 32 px header and 40 px middle row
    const n = Math.min(MAX_ROWS, rowsThatFit(natural.height - 104, sideView ? 1 : sides));
    const a = readSide(sell, n);
    const b = readSide(buy, n);
    const asks = sideLevels(a.values, depthOn);
    const bids = sideLevels(b.values, depthOn);
    const w = bars(asks, bids);
    const decimals = Math.max(0, ...a.texts.map((t) => decimalsOf(t.qty)), ...b.texts.map((t) => decimalsOf(t.qty)));

    setProp(rules.root, '--tl-ob-price-label', cssString(`Price(${quote})`));
    // with the site's Depth switch on, its column already holds the running total: label it so and
    // leave the extra column empty
    const totalLabel = unitName ? `Total(${unitName})` : 'Total';
    setProp(rules.root, '--tl-ob-qty-label', cssString(depthOn ? totalLabel : unit === 'quote' ? `Value(${quote})` : base ? `Qty(${base})` : 'Qty'));
    setProp(rules.root, '--tl-ob-total-label', cssString(depthOn ? '' : totalLabel));
    const mark = tickerText('Mark Price');
    setProp(rules.root, '--tl-ob-mark', cssString(mark));
    document.documentElement.classList.toggle('tl-ob-mark', !!mark);

    for (const [side, list, levels, widths] of [['sell', sell, asks, w.asks], ['buy', buy, bids, w.bids]]) {
      setProp(rules.height[side], 'height', `${n * 24}px`);
      const hideSel = `${SCOPE} #orderbook-${side} > div:nth-child(n+${n + 1})`;
      if (last.get(rules.hide[side]) !== hideSel) {
        rules.hide[side].selectorText = hideSel;
        last.set(rules.hide[side], hideSel);
        rules.hide[side].style.setProperty('display', 'none', 'important');
      }
      rules.rows[side].forEach((r, i) => {
        const lv = list && i < levels.length ? levels[i] : null;
        setProp(r.cum, 'width', lv ? `${widths[i].cum.toFixed(2)}%` : '0%');
        setProp(r.lvl, 'width', lv ? `${widths[i].lvl.toFixed(2)}%` : '0%');
        setProp(r.total, 'content', lv && !depthOn && !sideView ? cssString(formatNum(lv.cum, decimals)) : '""');
      });
    }
    state = { a, b, asks, bids, unit, base, quote, decimals };
    if (hovered) showTip(hovered);
  }

  // At most UPDATE_MS apart (an exchange pushes its book about every 100 ms): every update rewrites rules in
  // the extension's stylesheet, which costs the page a style recalculation (measured: ~8 ms a frame on a busy
  // trading page when done every frame).
  function schedule() {
    if (frame || waitTimer) return;
    const wait = lastUpdate + UPDATE_MS - performance.now();
    if (wait > 0) {
      waitTimer = setTimeout(() => {
        waitTimer = 0;
        frame = requestAnimationFrame(update);
      }, wait);
    } else frame = requestAnimationFrame(update);
  }

  function bind() {
    if (observer) observer.disconnect();
    book = findBook();
    if (!book) return;
    observer = new MutationObserver(schedule);
    observer.observe(book.wrap, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['href'] });
  }

  // ── Side-by-side view button ──────────────────────────────────────────────────────────────────

  // The extension's own button, added after the site's view buttons (CSS shows it second).
  function addViewButton(wrap) {
    const icons = wrap.firstElementChild && wrap.firstElementChild.firstElementChild;
    if (!icons || icons.querySelector(':scope > [data-tl-look-view]')) return;
    const b = document.createElement('div');
    b.setAttribute('data-tl-look-view', '');
    b.setAttribute('role', 'button');
    b.setAttribute('title', 'Side by side');
    icons.append(b);
  }

  function setSide(v) {
    if (sideBySide === v) return;
    sideBySide = v;
    schedule();
    TL.saveSettings({ bookSideBySide: v }).catch((e) => console.warn(TL.LOG_PREFIX, 'saving the order book view failed', e));
  }

  // Our button turns the view on (switching the site to its both-sides view first if needed); any of
  // the site's own view buttons turns it off.
  function onClick(e) {
    const t = e.target && e.target.closest ? e.target : null;
    if (!t || !book) return;
    if (t.closest('[data-tl-look-view]')) {
      if (!(book.sell && book.buy)) {
        const both = [...book.wrap.firstElementChild.firstElementChild.children].find((d) => d.querySelector('use[href*="buy-sell-orderbook"]'));
        if (both) {
          switching = true; // our own click on the site's button: not the user leaving the view
          try {
            both.click();
          } finally {
            switching = false;
          }
        }
      }
      setSide(true);
    } else if (!switching && book.wrap.firstElementChild && t.closest('div') && t.closest('div').parentElement === book.wrap.firstElementChild.firstElementChild) {
      setSide(false);
    }
  }

  // ── Hover card ────────────────────────────────────────────────────────────────────────────────

  function showTip(row) {
    if (!state || !row.isConnected || !desktop() || !row.matches(':hover')) return hideTip();
    const list = row.parentElement;
    const side = list.id === 'orderbook-sell' ? 'a' : 'b';
    const index = [...list.children].indexOf(row);
    const src = state[side];
    const levels = side === 'a' ? state.asks : state.bids;
    if (index < 0 || index >= levels.length) return hideTip();
    const s = hoverSums(src.prices, levels, index, state.unit);
    const priceDecimals = decimalsOf(src.texts[index].price);
    const lines = [
      ['Avg. Price', `≈ ${formatNum(s.avg, priceDecimals)}`],
      [`Sum ${state.base || 'Qty'}`, formatNum(s.base, state.unit === 'base' ? state.decimals : 4)],
      [`Sum ${state.quote}`, formatNum(s.quote, 2)],
    ];
    if (!tip || !tip.isConnected) {
      tip = document.createElement('div');
      tip.setAttribute('data-tl-look-tip', '');
      document.body.append(tip);
    }
    tip.replaceChildren(...lines.map(([k, v]) => {
      const line = document.createElement('div');
      const key = document.createElement('span');
      const val = document.createElement('span');
      key.textContent = k;
      val.textContent = v;
      line.append(key, val);
      return line;
    }));
    tip.style.display = 'block';
    const r = row.getBoundingClientRect();
    const panel = book && book.panel.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(4, (panel ? panel.left : r.left) - t.width - 8)}px`;
    tip.style.top = `${Math.max(4, r.top + r.height / 2 - t.height / 2)}px`;
  }

  function hideTip() {
    hovered = null;
    if (tip) tip.style.display = 'none';
  }

  function onOver(e) {
    const row = e.target && e.target.closest ? e.target.closest('#orderbook-sell > div, #orderbook-buy > div') : null;
    if (!row) {
      if (hovered) hideTip();
      return;
    }
    hovered = row;
    showTip(row);
  }

  // ── Start / stop (called by src/look.js) ─────────────────────────────────────────────────────

  function start(palette) {
    if (rules) return;
    staticEl = document.createElement('style');
    staticEl.setAttribute('data-tl-look', 'book');
    staticEl.textContent = bookCss(palette.THEME);
    liveEl = document.createElement('style');
    liveEl.setAttribute('data-tl-look', 'book-live');
    (document.head || document.documentElement).append(staticEl, liveEl);
    rules = buildRules();
    bind();
    schedule();
    // the book is rebuilt when the page's market or tab changes: look for it again now and then
    rebindTimer = setInterval(() => {
      if (!book || !book.lists.isConnected) bind();
      schedule();
    }, 1000);
    document.addEventListener('mouseover', onOver, { capture: true, passive: true });
    document.addEventListener('click', onClick, true);
    window.addEventListener('blur', hideTip);
  }

  function stop() {
    if (!rules) return;
    clearInterval(rebindTimer);
    if (frame) cancelAnimationFrame(frame);
    clearTimeout(waitTimer);
    waitTimer = 0;
    frame = 0;
    if (observer) observer.disconnect();
    observer = null;
    document.removeEventListener('mouseover', onOver, { capture: true });
    document.removeEventListener('click', onClick, true);
    for (const b of document.querySelectorAll('[data-tl-look-view]')) b.remove();
    window.removeEventListener('blur', hideTip);
    hideTip();
    if (tip) tip.remove();
    tip = null;
    document.documentElement.classList.remove('tl-ob-mark', 'tl-ob-side');
    staticEl.remove();
    liveEl.remove();
    staticEl = liveEl = rules = book = state = null;
    last.clear();
    natural.key = '';
  }

  // Settings that concern the book (called by src/look.js on every settings change).
  function configure(settings) {
    sideBySide = !!(settings && settings.bookSideBySide);
    if (rules) schedule();
  }

  TL.lookBook = Object.freeze({ parseNum, decimalsOf, formatNum, sideLevels, bars, rowsThatFit, hoverSums, cssString, bookCss, start, stop, configure });
})();
