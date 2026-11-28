// Pro view panels: the Overview, Data and Feed tabs beside the chart (ES module).
//
// Loaded by src/content.js with a dynamic import, so it runs in the content script's isolated world,
// where the market API is reachable (the page's CSP blocks it in the main world). Everything is
// drawn into a shadow root on the element content.js hands over, so the site's CSS can't restyle it,
// and data is only fetched while a panel is visible. The market data's numbers are shown as they are sent
// (strings keep their decimals); nothing here needs credentials.

import * as market from './market.js';

const TL = globalThis.TL;
const LOG = (TL && TL.LOG_PREFIX) || '[TradeEyeShot]';

const OVERVIEW_REFRESH_MS = 5000;
const DATA_REFRESH_MS = 60000;
const RETRY_MS = 10000; // after a failed refresh
const FUNDING_ROWS = 50;
const SERIES_POINTS = 48; // 5-minute points: the last 4 hours
const UI_FONT = 'Inter,-apple-system,"system-ui",Roboto,Arial,sans-serif';
const SVG_NS = 'http://www.w3.org/2000/svg';

const CSS = `
  :host { all: initial; }
  .wrap { --bg: #101014; --t1: #ffffff; --t2: #adb1b8; --t3: #6a6e72; --line: #1e1f24; --card: #16171b;
    --up: #20b26c; --down: #ef454a; --accent: #ff9c2f; --grid: #202124;
    position: absolute; inset: 0; overflow: auto; box-sizing: border-box; padding: 14px 16px 20px;
    background: var(--bg); color: var(--t1); font: 12px/1.5 ${UI_FONT}; -webkit-font-smoothing: antialiased;
    color-scheme: dark; scrollbar-width: thin; scrollbar-color: #2b2d33 transparent; }
  .wrap[data-theme='light'] { --bg: #ffffff; --t1: #121214; --t2: #5f6268; --t3: #81858c; --line: #eef0f2;
    --card: #f7f8fa; --grid: #f3f5f7; color-scheme: light; scrollbar-color: #d5d8dc transparent; }
  * { box-sizing: border-box; }
  h2 { margin: 0; font-size: 16px; font-weight: 600; line-height: 22px; }
  h3 { margin: 18px 0 6px; font-size: 14px; font-weight: 600; line-height: 20px; }
  h3:first-child { margin-top: 0; }
  p { margin: 0; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  .head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; margin-bottom: 4px; }
  .kind { color: var(--t3); font-size: 12px; }
  .price { font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .chg { font-size: 12px; font-variant-numeric: tabular-nums; }
  .up { color: var(--up); }
  .down { color: var(--down); }
  .note { margin: 2px 0 6px; color: var(--accent); font-size: 11px; }
  .msg { padding: 24px 0; color: var(--t3); text-align: center; }
  .warn { margin: 0 0 8px; color: var(--t3); font-size: 11px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); column-gap: 32px; }
  .row { display: flex; justify-content: space-between; gap: 12px; padding: 7px 0; border-bottom: 1px solid var(--line); }
  .row > span:first-child { color: var(--t2); white-space: nowrap; }
  .row > span:last-child { text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 8px 32px; align-items: start; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th { padding: 6px 0; color: var(--t3); font-weight: 400; text-align: left; border-bottom: 1px solid var(--line); }
  td { padding: 5px 0; border-bottom: 1px solid var(--line); }
  th:last-child, td:last-child { text-align: right; }
  .series { margin-bottom: 4px; }
  .series .legend { display: flex; justify-content: space-between; gap: 8px; color: var(--t3); font-size: 11px; margin-bottom: 4px; }
  .series .legend b { color: var(--t1); font-weight: 600; font-variant-numeric: tabular-nums; }
  .plot { position: relative; height: 120px; border-bottom: 1px solid var(--line); }
  .plot svg { position: absolute; inset: 0 56px 0 0; width: calc(100% - 56px); height: 100%; display: block; overflow: visible; }
  .ylab { position: absolute; right: 0; width: 52px; color: var(--t3); font-size: 10px; line-height: 12px; text-align: right;
    font-variant-numeric: tabular-nums; white-space: nowrap; }
  .xlab { display: flex; justify-content: space-between; margin-right: 56px; padding-top: 3px; color: var(--t3); font-size: 10px; }
  .feed { max-width: 520px; color: var(--t2); line-height: 1.6; }
  .feed a { display: inline-block; margin-top: 12px; padding: 6px 14px; border-radius: 4px; background: var(--accent);
    color: #101014; font-weight: 600; text-decoration: none; }
  .feed a:hover { background: #ffb15c; }
`;

// ── Formatting ───────────────────────────────────────────────────────────────────────────────

const num = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));

function decimalsOf(value) {
  const s = String(value).toLowerCase();
  const exp = s.indexOf('e-');
  if (exp >= 0) return Number(s.slice(exp + 2)) + decimalsOf(s.slice(0, exp));
  return (s.split('.')[1] || '').length;
}

// "94.580" → "94.580", "96000.0" → "96,000.0": thousands separators, the source's own decimals kept.
function fmtStr(v) {
  const n = num(v);
  if (!Number.isFinite(n)) return '—';
  const d = Math.min(decimalsOf(v), 12);
  return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });

function fmtCompact(v) {
  const n = num(v);
  return Number.isFinite(n) ? COMPACT.format(n) : '—';
}

function fmtPct(fraction, digits = 4) {
  const n = num(fraction);
  if (!Number.isFinite(n)) return '—';
  return `${n > 0 ? '+' : ''}${(n * 100).toFixed(digits)}%`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function fmtUtc(ms, withDate = true) {
  const n = num(ms);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const d = new Date(n);
  const time = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
  return withDate ? `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${time}` : time;
}

function fmtCountdown(ms) {
  if (!Number.isFinite(ms)) return '—';
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}`;
}

function fmtHours(minutes) {
  const m = num(minutes);
  if (!Number.isFinite(m) || m <= 0) return '—';
  return m % 60 ? `${m} min` : `${m / 60}h`;
}

function tone(v) {
  const n = num(v);
  return n > 0 ? 'up' : n < 0 ? 'down' : '';
}

// ── DOM helpers (text only: nothing from the network is ever parsed as HTML) ─────────────────

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

function svg(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
  for (const c of children) if (c) el.append(c);
  return el;
}

function row(label, value, cls) {
  const v = value instanceof Node ? value : h('span', { text: value === undefined || value === null ? '—' : String(value) });
  if (cls) v.classList.add(cls);
  return h('div', { class: 'row' }, h('span', { text: label }), v);
}

// ── Charts ───────────────────────────────────────────────────────────────────────────────────

// points: [{ t (ms), v }] oldest first. Bars scaled between a padded min and the max, so small
// changes stay visible; the axis labels say where that range is.
function barSeries(title, points, format, color) {
  const box = h('div', { class: 'series' });
  if (!points.length) return h('div', { class: 'msg', text: `No ${title.toLowerCase()} data` });
  const values = points.map((p) => p.v);
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || Math.abs(max) || 1;
  const lo = Math.max(0, min - span * 0.25);
  const hi = max + span * 0.05;
  const n = points.length;
  const plot = svg('svg', { viewBox: `0 0 ${n * 10} 100`, preserveAspectRatio: 'none', role: 'img', 'aria-label': title });
  for (const y of [25, 50, 75]) {
    plot.append(svg('line', { x1: 0, x2: n * 10, y1: y, y2: y, stroke: 'var(--grid)', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }));
  }
  points.forEach((p, i) => {
    const hgt = Math.max(1, ((p.v - lo) / (hi - lo)) * 100);
    const rect = svg('rect', { x: i * 10 + 1.5, y: 100 - hgt, width: 7, height: hgt, fill: color, 'fill-opacity': i === n - 1 ? 1 : 0.55 });
    rect.append(svg('title', {}, document.createTextNode(`${fmtUtc(p.t)} UTC · ${format(p.v)}`)));
    plot.append(rect);
  });
  const last = points[n - 1];
  box.append(
    h('div', { class: 'legend' }, h('span', { text: title }), h('span', {}, `${fmtUtc(last.t, false)} UTC  `, h('b', { text: format(last.v) }))),
    h('div', { class: 'plot' }, plot, h('div', { class: 'ylab', style: 'top:0', text: format(hi) }), h('div', { class: 'ylab', style: 'bottom:0', text: format(lo) })),
    h('div', { class: 'xlab' }, h('span', { text: fmtUtc(points[0].t, false) }), h('span', { text: `${fmtUtc(last.t, false)} UTC` })),
  );
  return box;
}

// points: [{ t, long (0..1), short (0..1) }] oldest first: stacked long (bottom) / short (top) bars.
function ratioSeries(title, points) {
  const box = h('div', { class: 'series' });
  if (!points.length) return h('div', { class: 'msg', text: 'No long/short data' });
  const n = points.length;
  const plot = svg('svg', { viewBox: `0 0 ${n * 10} 100`, preserveAspectRatio: 'none', role: 'img', 'aria-label': title });
  points.forEach((p, i) => {
    const longH = Math.max(0, Math.min(100, p.long * 100));
    const g = svg('g', {});
    g.append(
      svg('rect', { x: i * 10 + 1.5, y: 0, width: 7, height: 100 - longH, fill: 'var(--down)', 'fill-opacity': 0.55 }),
      svg('rect', { x: i * 10 + 1.5, y: 100 - longH, width: 7, height: longH, fill: 'var(--up)', 'fill-opacity': i === n - 1 ? 1 : 0.7 }),
      svg('title', {}, document.createTextNode(`${fmtUtc(p.t)} UTC · Long ${(p.long * 100).toFixed(2)}% / Short ${(p.short * 100).toFixed(2)}%`)),
    );
    plot.append(g);
  });
  plot.append(svg('line', { x1: 0, x2: n * 10, y1: 50, y2: 50, stroke: 'var(--t1)', 'stroke-opacity': 0.5, 'stroke-dasharray': '3 3', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }));
  const last = points[n - 1];
  box.append(
    h(
      'div',
      { class: 'legend' },
      h('span', { text: title }),
      h('span', {}, h('b', { class: 'up', text: `Long ${(last.long * 100).toFixed(2)}%` }), '  ', h('b', { class: 'down', text: `Short ${(last.short * 100).toFixed(2)}%` })),
    ),
    h('div', { class: 'plot' }, plot, h('div', { class: 'ylab', style: 'top:0', text: '100%' }), h('div', { class: 'ylab', style: 'top:44px', text: '50%' }), h('div', { class: 'ylab', style: 'bottom:0', text: '0%' })),
    h('div', { class: 'xlab' }, h('span', { text: fmtUtc(points[0].t, false) }), h('span', { text: `${fmtUtc(last.t, false)} UTC` })),
  );
  return box;
}

// ── Data access ──────────────────────────────────────────────────────────────────────────────
// src/market.js's panel helpers (getTicker, getFundingHistory, getOpenInterest, getAccountRatio,
// getInstrumentDetails); each falls back to a plain getJson call should the helper be missing.

const infoCache = new Map(); // 'linear:SOLUSDT' → instruments-info row (static enough for a page session)

const has = (name) => typeof market[name] === 'function';

async function rows(path, params, signal) {
  const json = await market.getJson(path, params, { signal });
  return (json.result && Array.isArray(json.result.list) && json.result.list) || [];
}

// The market API's instruments-info row, or null.
async function instrumentInfo(category, symbol, signal) {
  const key = `${category}:${symbol}`;
  if (infoCache.has(key)) return infoCache.get(key);
  let row = null;
  if (has('getInstrumentDetails')) row = (await market.getInstrumentDetails(category, symbol)).raw || null;
  else row = (await rows('/v5/market/instruments-info', { category, symbol }, signal))[0] || null;
  if (row) infoCache.set(key, row);
  return row;
}

// The market API's 24h ticker row (string fields), or null.
async function ticker(category, symbol, signal) {
  if (has('getTicker')) return market.getTicker(category, symbol, { signal });
  return (await rows('/v5/market/tickers', { category, symbol }, signal))[0] || null;
}

// [{ time (ms), rate }], oldest first.
async function fundingHistory(symbol, limit, signal) {
  if (has('getFundingHistory')) return market.getFundingHistory(symbol, limit, { signal });
  const list = await rows('/v5/market/funding/history', { category: 'linear', symbol, limit }, signal);
  return list.map((r) => ({ time: num(r.fundingRateTimestamp), rate: num(r.fundingRate) })).reverse();
}

// [{ time (ms), openInterest }], oldest first.
async function openInterest(symbol, intervalTime, limit, signal) {
  if (has('getOpenInterest')) return market.getOpenInterest(symbol, intervalTime, limit, { signal });
  const list = await rows('/v5/market/open-interest', { category: 'linear', symbol, intervalTime, limit }, signal);
  return list.map((r) => ({ time: num(r.timestamp), openInterest: num(r.openInterest) })).reverse();
}

// [{ time (ms), buyRatio, sellRatio }], oldest first.
async function accountRatio(symbol, period, limit, signal) {
  if (has('getAccountRatio')) return market.getAccountRatio(symbol, period, limit, { signal });
  const list = await rows('/v5/market/account-ratio', { category: 'linear', symbol, period, limit }, signal);
  return list.map((r) => ({ time: num(r.timestamp), buyRatio: num(r.buyRatio), sellRatio: num(r.sellRatio) })).reverse();
}

// ── Panels ───────────────────────────────────────────────────────────────────────────────────

/**
 * Draws the panels into a shadow root on `container`.
 * Returns { setInstrument(info), show(tab), setTheme(theme), dispose() } where info is
 * { symbol, category, baseCoin, quoteCoin, note } | { error } | null (still resolving) and tab is
 * 'overview' | 'data' | 'feed' | null (hidden: nothing is fetched).
 */
export function createPanels(container, { theme = 'dark', log } = {}) {
  const warn = (...a) => (log ? log(...a) : console.warn(LOG, ...a));
  const root = container.shadowRoot || container.attachShadow({ mode: 'open' });
  root.replaceChildren();
  const style = document.createElement('style');
  style.textContent = CSS;
  const wrap = h('div', { class: 'wrap', 'data-theme': theme === 'light' ? 'light' : 'dark' });
  root.append(style, wrap);

  let inst = null;
  let tab = null;
  let gen = 0; // bumped on every instrument/tab change; stale async results are dropped
  let abort = null;
  let refreshTimer = 0;
  let clockTimer = 0;
  let disposed = false;

  function stop() {
    gen++;
    clearTimeout(refreshTimer);
    clearInterval(clockTimer);
    refreshTimer = clockTimer = 0;
    if (abort) abort.abort();
    abort = null;
  }

  function message(text) {
    wrap.replaceChildren(h('div', { class: 'msg', text }));
  }

  // Shows the panel for the current tab/instrument and starts its refresh loop.
  function render() {
    stop();
    if (disposed || !tab) return;
    if (!inst) return message('Loading…');
    if (inst.error) return message(inst.error);
    if (tab === 'feed') return renderFeed();
    if (tab === 'data' && inst.category !== 'linear') return renderSpotData();
    const g = gen;
    abort = new AbortController();
    const signal = abort.signal;
    const load = tab === 'overview' ? loadOverview : loadData;
    const every = tab === 'overview' ? OVERVIEW_REFRESH_MS : DATA_REFRESH_MS;
    let loaded = false;
    const run = async () => {
      let failed = false;
      try {
        await load(g, signal);
        loaded = true;
      } catch (e) {
        if (g !== gen || (e && e.name === 'AbortError')) return;
        failed = true;
        warn(`${tab} panel refresh failed:`, e && e.message ? e.message : e);
        if (!loaded) message(`Couldn't load market data for ${inst.symbol}. Retrying…`);
        else showStale();
      }
      if (g === gen) refreshTimer = setTimeout(run, failed ? Math.min(every, RETRY_MS) : every);
    };
    if (!wrap.firstChild || wrap.dataset.panel !== `${tab}:${inst.symbol}`) message('Loading…');
    run();
  }

  // A refresh failed: keep the last numbers, but say they are not live.
  function showStale() {
    if (wrap.querySelector('.warn')) return;
    wrap.prepend(h('p', { class: 'warn', text: 'The market data is not answering; showing the last values.' }));
  }

  function header(t) {
    const linear = inst.category === 'linear';
    const chg = t ? t.price24hPcnt : null;
    const head = h(
      'div',
      { class: 'head' },
      h('h2', { text: inst.symbol }),
      h('span', { class: 'kind', text: linear ? 'Perpetual' : 'Spot' }),
      t ? h('span', { class: `price ${tone(chg)}`, text: fmtStr(t.lastPrice) }) : null,
      t ? h('span', { class: `chg ${tone(chg)}`, text: fmtPct(chg, 2) }) : null,
    );
    return inst.note ? [head, h('p', { class: 'note', text: inst.note })] : [head];
  }

  async function loadOverview(g, signal) {
    const { symbol, category } = inst;
    const [info, t] = await Promise.all([instrumentInfo(category, symbol, signal), ticker(category, symbol, signal)]);
    if (g !== gen) return;
    const linear = category === 'linear';
    const base = (info && info.baseCoin) || inst.baseCoin || '';
    const quote = (info && info.quoteCoin) || inst.quoteCoin || 'USDT';
    const lot = (info && info.lotSizeFilter) || {};
    const tick = info && info.priceFilter ? info.priceFilter.tickSize : null;
    const qty = (v) => (v ? `${fmtStr(v)} ${base}` : '—');
    let countdown = null;

    const contract = [];
    const market = [];
    if (linear) {
      const lev = info && info.leverageFilter ? num(info.leverageFilter.maxLeverage) : NaN;
      contract.push(
        row('Contract', `${symbol} ${info && info.contractType === 'LinearPerpetual' ? 'USDT Perpetual' : 'Perpetual'}`),
        row('Settlement coin', (info && info.settleCoin) || quote),
        row('Tick size', tick ? fmtStr(tick) : '—'),
        row('Min order qty', qty(lot.minOrderQty)),
        row('Max order qty (limit)', qty(lot.maxOrderQty)),
        row('Max order qty (market)', qty(lot.maxMktOrderQty)),
        row('Qty step', qty(lot.qtyStep)),
        row('Min order value', lot.minNotionalValue ? `${fmtStr(lot.minNotionalValue)} ${quote}` : '—'),
        row('Max leverage', Number.isFinite(lev) ? `${lev}x` : '—'),
        row('Funding interval', fmtHours(info && info.fundingInterval)),
        row('Funding rate cap', info && info.upperFundingRate ? `±${(num(info.upperFundingRate) * 100).toFixed(2)}%` : '—'),
        row('Launch time', info && info.launchTime ? `${fmtUtc(info.launchTime)} UTC` : '—'),
      );
      countdown = h('span', { text: '—' });
      const nextAt = t ? num(t.nextFundingTime) : NaN;
      market.push(
        row('Last price', t ? fmtStr(t.lastPrice) : '—'),
        row('Mark price', t ? fmtStr(t.markPrice) : '—'),
        row('Index price', t ? fmtStr(t.indexPrice) : '—'),
        row('Funding rate', h('span', { class: tone(t && t.fundingRate), text: t ? fmtPct(t.fundingRate) : '—' })),
        row('Next funding', countdown),
        row('24h high', t ? fmtStr(t.highPrice24h) : '—'),
        row('24h low', t ? fmtStr(t.lowPrice24h) : '—'),
        row(`24h volume (${base})`, t ? fmtCompact(t.volume24h) : '—'),
        row(`24h turnover (${quote})`, t ? fmtCompact(t.turnover24h) : '—'),
        row('Open interest', t ? `${fmtCompact(t.openInterest)} ${base} (${fmtCompact(t.openInterestValue)} ${quote})` : '—'),
      );
      const tickClock = () => {
        countdown.textContent = Number.isFinite(nextAt) ? fmtCountdown(nextAt - Date.now()) : '—';
      };
      tickClock();
      clockTimer = setInterval(tickClock, 1000);
    } else {
      contract.push(
        row('Base / quote', `${base} / ${quote}`),
        row('Tick size', tick ? fmtStr(tick) : '—'),
        row('Min order qty', qty(lot.minOrderQty)),
        row('Max order qty', qty(lot.maxOrderQty)),
        row('Min order value', lot.minOrderAmt ? `${fmtStr(lot.minOrderAmt)} ${quote}` : '—'),
        row('Qty precision', lot.basePrecision ? fmtStr(lot.basePrecision) : '—'),
      );
      market.push(
        row('Last price', t ? fmtStr(t.lastPrice) : '—'),
        row('24h change', h('span', { class: tone(t && t.price24hPcnt), text: t ? fmtPct(t.price24hPcnt, 2) : '—' })),
        row('24h high', t ? fmtStr(t.highPrice24h) : '—'),
        row('24h low', t ? fmtStr(t.lowPrice24h) : '—'),
        row(`24h volume (${base})`, t ? fmtCompact(t.volume24h) : '—'),
        row(`24h turnover (${quote})`, t ? fmtCompact(t.turnover24h) : '—'),
      );
    }
    const keep = wrap.scrollTop;
    wrap.replaceChildren(
      ...header(t),
      h('h3', { text: 'Market' }),
      h('div', { class: 'grid' }, market),
      h('h3', { text: linear ? 'Contract' : 'Trading rules' }),
      h('div', { class: 'grid' }, contract),
    );
    wrap.dataset.panel = `overview:${symbol}`;
    wrap.scrollTop = keep;
  }

  function renderSpotData() {
    wrap.replaceChildren(...header(null), h('div', { class: 'msg', text: 'No derivatives data for spot' }));
    wrap.dataset.panel = `data:${inst.symbol}`;
  }

  async function loadData(g, signal) {
    const { symbol, category } = inst;
    const base = inst.baseCoin || '';
    const [funding, oi, ratio] = await Promise.all([
      fundingHistory(symbol, FUNDING_ROWS, signal),
      openInterest(symbol, '5min', SERIES_POINTS, signal),
      accountRatio(symbol, '5min', SERIES_POINTS, signal),
    ]);
    if (g !== gen) return;

    const oiPoints = (oi || [])
      .map((r) => ({ t: num(r.time), v: num(r.openInterest) }))
      .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v))
      .sort((a, b) => a.t - b.t);
    const ratioPoints = (ratio || [])
      .map((r) => ({ t: num(r.time), long: num(r.buyRatio), short: num(r.sellRatio) }))
      .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.long) && Number.isFinite(p.short))
      .sort((a, b) => a.t - b.t);
    const fundingRows = (funding || [])
      .map((r) => ({ t: num(r.time), rate: num(r.rate) }))
      .filter((r) => Number.isFinite(r.t) && Number.isFinite(r.rate))
      .sort((a, b) => b.t - a.t)
      .slice(0, FUNDING_ROWS);

    const table = h(
      'table',
      {},
      h('thead', {}, h('tr', {}, h('th', { text: 'Time (UTC)' }), h('th', { text: 'Funding rate' }))),
      h('tbody', {}, fundingRows.map((r) => h('tr', {}, h('td', { text: fmtUtc(r.t) }), h('td', { class: tone(r.rate), text: fmtPct(r.rate) })))),
    );
    const keep = wrap.scrollTop;
    wrap.replaceChildren(
      ...header(null),
      h(
        'div',
        { class: 'cols' },
        h(
          'div',
          {},
          h('h3', { text: 'Open interest (5 min)' }),
          barSeries(`Open interest (${base})`, oiPoints, fmtCompact, 'var(--accent)'),
          h('h3', { text: 'Long/short ratio (5 min, accounts)' }),
          ratioSeries('Long/short accounts', ratioPoints),
        ),
        h('div', {}, h('h3', { text: `Funding rate history (last ${fundingRows.length})` }), fundingRows.length ? table : h('div', { class: 'msg', text: 'No funding history' })),
      ),
    );
    wrap.dataset.panel = `data:${symbol}`;
    wrap.scrollTop = keep;
  }

  function renderFeed() {
    const { symbol, category } = inst;
    const url = market.marketPageUrl(symbol, category, inst.baseCoin);
    wrap.replaceChildren(
      ...header(null),
      h('h3', { text: 'Feed' }),
      h(
        'div',
        { class: 'feed' },
        h('p', { text: `The market's social feed for ${symbol} has no public API, so it can't be shown here. You can read it on the market's own trading page.` }),
        h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: 'Open the market page ↗' }),
      ),
    );
    wrap.dataset.panel = `feed:${symbol}`;
  }

  return {
    setInstrument(next) {
      const same = inst && next && inst.symbol === next.symbol && inst.category === next.category && !inst.error && !next.error;
      inst = next && typeof next === 'object' ? next : null;
      if (!same) {
        wrap.dataset.panel = '';
        render();
      }
    },
    show(next) {
      const t = next === 'overview' || next === 'data' || next === 'feed' ? next : null;
      if (t === tab) return;
      tab = t;
      render();
    },
    setTheme(next) {
      wrap.setAttribute('data-theme', next === 'light' ? 'light' : 'dark');
    },
    dispose() {
      disposed = true;
      stop();
      root.replaceChildren();
    },
  };
}
