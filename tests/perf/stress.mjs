// node stress.mjs [section …] — lag, load and stress tests of TradeEyeShot in Chrome for Testing with the
// real extension. Sections (default: all): live chart depth theme tabs reconnect soak.
//
//   live       real feed: how late messages arrive (vs the server's clock), how long the chart takes to
//              process each one and how soon it is on screen; page load time
//   chart      synthetic messages into the Pro chart's own socket handler, far faster than real markets:
//              candle updates, a new candle per message, 1 s bars from trade bursts; with and without
//              10 indicators. Records frame rate, timer lag, long tasks, per-message cost, memory, and
//              whether the chart ends on exactly the last price sent
//   depth      synthetic order book deltas into the depth chart
//   theme      the trading page's order book rewritten at high rates, Pro theme on vs off
//   tabs       CPU and memory with 1, 3 and 6 trading tabs open
//   reconnect  a network outage across a candle boundary: recovery time and the candles afterwards
//   soak       memory over a long live run with indicators
//
// The page's WebSocket is wrapped before the extension's scripts run (test only): real messages are
// timed on their way in, and synthetic ones go to the very same handler, so everything after the
// network (parsing, the feed, the chart, indicators, drawing) is what runs for real data.
import { launch, newPage, sleep, extensionId, OUT } from '../e2e/cdp.mjs';
import { futuresPage, REST_HOSTS, API_BLOCK_PATTERNS } from '../e2e/sites.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';

mkdirSync(OUT, { recursive: true });
const want = new Set(process.argv.slice(2).length ? process.argv.slice(2) : ['live', 'chart', 'depth', 'theme', 'tabs', 'reconnect', 'soak']);
const QUICK = !!process.env.TL_QUICK; // shorter phases
const results = { startedAt: new Date().toISOString(), sections: {} };
const save = () => writeFileSync(`${OUT}/stress-results.json`, JSON.stringify(results, null, 1));
const log = (...a) => console.log(...a);
const pct = (arr, p) => {
  const a = arr.filter(Number.isFinite).slice().sort((x, y) => x - y);
  return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : null;
};
const r1 = (v) => (v === null || v === undefined ? null : Math.round(v * 10) / 10);
const r3 = (v) => (v === null || v === undefined ? null : Math.round(v * 1000) / 1000);

const SYMBOL = 'BTCUSDT';
const CHART_Q = `symbol=${SYMBOL}&category=linear&pd=2&vd=3&ts=0.10`;
const DEPTH_Q = `symbol=${SYMBOL}&category=linear&pd=2&vd=3&base=BTC&quote=USDT`;

// ── In-page instrumentation (installed before the page's own scripts) ─────────────────────────────

const SHIM = `(() => {
  const Real = window.WebSocket;
  const S = (window.__tlStress = { socks: [], real: [], vis: [], mute: false, opened: [], block: false });
  const pending = [];
  class TWS extends Real {
    constructor(url, protocols) {
      super(S.block ? 'ws://127.0.0.1:9/' : url, protocols); // block: the network is down (connection refused)
      this.__h = null;
      S.socks.push(this);
      this.addEventListener('open', () => S.opened.push(Date.now()));
    }
    get onmessage() { return this.__h; }
    set onmessage(h) {
      this.__h = h;
      super.onmessage = h ? (ev) => {
        if (S.mute) return;
        const recv = Date.now();
        const t0 = performance.now();
        h.call(this, ev);
        const dt = performance.now() - t0;
        if (S.real.length < 300000) {
          const m = /"ts":(\\d+)/.exec(ev.data);
          const topic = (/"topic":"([^"]+)"/.exec(ev.data) || [])[1] || '';
          S.real.push([recv, m ? +m[1] : null, dt, topic]);
          pending.push(t0);
        }
      } : null;
    }
  }
  window.WebSocket = TWS;
  // Synthetic messages through the newest open socket's own handler; returns the handling time (ms).
  S.inject = (msgs) => {
    const sock = S.socks.filter((s) => s.readyState === 1 && s.__h).pop();
    if (!sock) return -1;
    const t0 = performance.now();
    for (const m of msgs) sock.__h.call(sock, { data: typeof m === 'string' ? m : JSON.stringify(m) });
    return performance.now() - t0;
  };
  S.mon = { frames: 0, loop: [], long: [] };
  const raf = () => {
    S.mon.frames++;
    const now = performance.now();
    while (pending.length) S.vis.length < 300000 ? S.vis.push(now - pending.shift()) : pending.shift();
    requestAnimationFrame(raf);
  };
  requestAnimationFrame(raf);
  let last = performance.now();
  setInterval(() => { const n = performance.now(); S.mon.loop.push(Math.max(0, n - last - 20)); last = n; }, 20);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) S.mon.long.push(e.duration); }).observe({ entryTypes: ['longtask'] }); } catch (e) {}
})();`;

// Synthetic load into the Pro chart (runs in the page). kind: 'kline' (the forming candle updated),
// 'klineFast' (a new candle every message), 'trades' (1 s chart: trade bursts, cfg.span ms of trade time
// per message; span 1000 = a new 1 s candle every message).
async function chartPhaseInPage(cfg) {
  const S = window.__tlStress;
  const K = window.__tlKline;
  const sym = K.market.symbol;
  const ivCode = K.view().interval;
  const ivMs = { '1S': 1000, 1: 60000, 5: 300000, 15: 900000 }[ivCode] || 60000;
  const list = K.chart.getDataList();
  const startLen = list.length;
  let t = list[startLen - 1].timestamp;
  let price = list[startLen - 1].close;
  let tradeT = t + 1;
  S.mute = true;
  const mon = S.mon;
  const heap0 = performance.memory ? performance.memory.usedJSHeapSize : 0;
  await new Promise((r) => setTimeout(r, 200));
  mon.frames = 0;
  mon.loop = [];
  mon.long = [];
  const perMsg = [];
  let sent = 0;
  let expectNew = 0;
  let lastSent = null;
  const make = () => {
    price = Math.max(1, price * (1 + (Math.random() - 0.5) * 0.002));
    const p = +price.toFixed(2);
    const now = Date.now();
    if (cfg.kind === 'trades') {
      const data = [];
      const before = Math.floor(tradeT / 1000);
      for (let i = 0; i < cfg.perMsg; i++) {
        tradeT += cfg.span / cfg.perMsg;
        data.push({ T: Math.floor(tradeT), s: sym, S: i % 2 ? 'Buy' : 'Sell', v: '0.010', p: p.toFixed(2), L: 'PlusTick', i: `s${sent}_${i}`, BT: false });
      }
      expectNew += Math.floor(tradeT / 1000) - before;
      lastSent = { time: Math.floor(Math.floor(tradeT) / 1000) * 1000, close: p };
      return { topic: `publicTrade.${sym}`, type: 'snapshot', ts: now, data };
    }
    if (cfg.kind === 'klineFast') {
      t += ivMs;
      expectNew++;
    }
    lastSent = { time: t, close: p };
    const f = (v) => v.toFixed(2);
    return { topic: `kline.${ivCode}.${sym}`, type: 'snapshot', ts: now, data: [{ start: t, end: t + ivMs - 1, interval: ivCode, open: f(p), close: f(p), high: f(p * 1.0004), low: f(p * 0.9996), volume: '12.500', turnover: '950000', confirm: false, timestamp: now }] };
  };
  const t0 = performance.now();
  let acc = 0;
  let lastTick = t0;
  const fpsWin = []; // frames in each 1 s window
  let winAt = t0;
  let winFrames = 0;
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      const now = performance.now();
      if (now - winAt >= 1000) {
        fpsWin.push(((mon.frames - winFrames) * 1000) / (now - winAt));
        winFrames = mon.frames;
        winAt = now;
      }
      if (now - t0 >= cfg.seconds * 1000) {
        clearInterval(timer);
        resolve();
        return;
      }
      acc += ((now - lastTick) * cfg.rate) / 1000;
      lastTick = now;
      const n = Math.floor(acc);
      acc -= n;
      if (!n) return;
      const msgs = [];
      for (let i = 0; i < n; i++) msgs.push(make());
      const dt = S.inject(msgs);
      if (dt >= 0) {
        perMsg.push(dt / n);
        sent += n;
      }
    }, 10);
  });
  const elapsed = (performance.now() - t0) / 1000;
  const frames = mon.frames;
  const loop = mon.loop.slice();
  const long = mon.long.slice();
  await new Promise((r) => setTimeout(r, 600)); // let the last frame draw
  const after = K.chart.getDataList();
  const lb = after[after.length - 1];
  const heap1 = performance.memory ? performance.memory.usedJSHeapSize : 0;
  S.mute = false;
  return {
    sent,
    achieved: sent / elapsed,
    fps: frames / elapsed,
    minFps: fpsWin.length ? Math.min(...fpsWin) : null,
    lastFps: fpsWin.length ? fpsWin[fpsWin.length - 1] : null,
    loop,
    long,
    perMsg,
    heapDeltaMB: (heap1 - heap0) / 1048576,
    barsAdded: after.length - startLen,
    expectNew,
    lastBarOk: !!lastSent && lb.timestamp === lastSent.time && Math.abs(lb.close - lastSent.close) < 1e-9,
    last: { chart: { t: lb.timestamp, c: lb.close }, sent: lastSent },
  };
}

// Synthetic order book into the depth chart (runs in the page): a 200-level snapshot around the live
// mid, then deltas changing cfg.levels levels each (10 % removals).
async function depthPhaseInPage(cfg) {
  const S = window.__tlStress;
  const D = window.__tlDepth;
  const mid = D.info().mid || 70000;
  const sym = cfg.symbol;
  const tick = 0.1;
  const bids = new Map();
  const asks = new Map();
  S.mute = true;
  const snap = { b: [], a: [] };
  for (let i = 1; i <= 200; i++) {
    const bp = +(mid - i * tick).toFixed(1);
    const ap = +(mid + i * tick).toFixed(1);
    const bq = +(Math.random() * 3).toFixed(3) || 0.001;
    const aq = +(Math.random() * 3).toFixed(3) || 0.001;
    bids.set(bp, bq);
    asks.set(ap, aq);
    snap.b.push([bp.toFixed(1), String(bq)]);
    snap.a.push([ap.toFixed(1), String(aq)]);
  }
  let u = 1;
  S.inject([{ topic: `orderbook.200.${sym}`, type: 'snapshot', ts: Date.now(), data: { s: sym, b: snap.b, a: snap.a, u: u++, seq: 1 } }]);
  await new Promise((r) => setTimeout(r, 300));
  const mon = S.mon;
  mon.frames = 0;
  mon.loop = [];
  mon.long = [];
  const drawn0 = D.info().drawn;
  const perMsg = [];
  let sent = 0;
  const make = () => {
    const b = [];
    const a = [];
    for (let i = 0; i < cfg.levels; i++) {
      const side = i % 2 ? a : b;
      const map = i % 2 ? asks : bids;
      const off = 1 + Math.floor(Math.random() * 220);
      const p = +(i % 2 ? mid + off * tick : mid - off * tick).toFixed(1);
      const q = Math.random() < 0.1 ? 0 : +(Math.random() * 3).toFixed(3);
      if (q > 0) map.set(p, q);
      else map.delete(p);
      side.push([p.toFixed(1), String(q)]);
    }
    return { topic: `orderbook.200.${sym}`, type: 'delta', ts: Date.now(), data: { s: sym, b, a, u: u++, seq: u } };
  };
  const t0 = performance.now();
  let acc = 0;
  let lastTick = t0;
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      const now = performance.now();
      if (now - t0 >= cfg.seconds * 1000) {
        clearInterval(timer);
        resolve();
        return;
      }
      acc += ((now - lastTick) * cfg.rate) / 1000;
      lastTick = now;
      const n = Math.floor(acc);
      acc -= n;
      if (!n) return;
      const msgs = [];
      for (let i = 0; i < n; i++) msgs.push(make());
      const dt = S.inject(msgs);
      if (dt >= 0) {
        perMsg.push(dt / n);
        sent += n;
      }
    }, 10);
  });
  const elapsed = (performance.now() - t0) / 1000;
  const frames = mon.frames;
  const loop = mon.loop.slice();
  const long = mon.long.slice();
  await new Promise((r) => setTimeout(r, 400));
  const info = D.info();
  S.mute = false;
  return { sent, achieved: sent / elapsed, fps: frames / elapsed, loop, long, perMsg, draws: info.drawn - drawn0, bookOk: info.bids === bids.size && info.asks === asks.size, book: { chart: [info.bids, info.asks], sent: [bids.size, asks.size] } };
}

function summarize(name, r, extra = {}) {
  return {
    name,
    target: extra.rate,
    achieved: r1(r.achieved),
    fps: r1(r.fps),
    loopP50: r1(pct(r.loop, 0.5)),
    loopP99: r1(pct(r.loop, 0.99)),
    loopMax: r1(Math.max(0, ...r.loop)),
    longTasks: r.long.length,
    longMax: r1(Math.max(0, ...r.long)),
    msgP50: r3(pct(r.perMsg, 0.5)),
    msgP99: r3(pct(r.perMsg, 0.99)),
    ...extra.more,
  };
}

// ── Page helpers ───────────────────────────────────────────────────────────────────────────────

async function extPage(browser, extId, file, query) {
  const page = await newPage(browser, 'about:blank');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: SHIM });
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.send('Page.navigate', { url: `chrome-extension://${extId}/${file}?${query}` });
  return page;
}

async function chartReady(page, interval) {
  await page.waitFor(`!!(window.__tlKline && __tlKline.series().n > 100 && __tlKline.chart.getDataList().length > 100)`, { timeout: 40000 });
  if (interval && (await page.eval(`__tlKline.view().interval`)) !== interval) {
    await page.eval(`document.querySelector('#intervals .iv[data-code="${interval}"]').click(); true`);
    await page.waitFor(`__tlKline.view().interval === ${JSON.stringify(interval)} && __tlKline.series().n > 100 && __tlKline.chart.getDataList().length > 100`, { timeout: 40000 });
  }
  await sleep(1500);
}

async function serverClockOffset() {
  let best = null;
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now();
    const j = await (await fetch(`${REST_HOSTS[0]}/v5/market/time`)).json();
    const t1 = Date.now();
    const server = Number(j.result.timeNano) / 1e6;
    const s = { rtt: t1 - t0, offset: server - (t0 + t1) / 2 };
    if (!best || s.rtt < best.rtt) best = s;
  }
  return best;
}

const CHROME_ARGS = ['--enable-precise-memory-info'];
let portSeq = 9700;
async function withBrowser(fn) {
  const { proc, browser } = await launch({ port: portSeq++, extraArgs: CHROME_ARGS });
  try {
    const extId = await extensionId(browser);
    return await fn(browser, extId);
  } finally {
    browser.close();
    proc.kill();
  }
}

const table = (rows) => {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  log(keys.join('\t'));
  for (const r of rows) log(keys.map((k) => (r[k] === undefined ? '' : r[k])).join('\t'));
};

// ── Sections ───────────────────────────────────────────────────────────────────────────────────

async function sectionLive() {
  const secs = QUICK ? 30 : 90;
  const out = [];
  await withBrowser(async (browser, extId) => {
    for (const interval of ['1', '1S']) {
      const tNav = Date.now();
      const page = await extPage(browser, extId, 'pro.html', CHART_Q);
      await page.waitFor(`!!(window.__tlKline && __tlKline.chart.getDataList().length > 100)`, { timeout: 40000 });
      const loadMs = Date.now() - tNav;
      await chartReady(page, interval);
      const clock = await serverClockOffset();
      await page.eval(`(() => { const S = __tlStress; S.real.length = 0; S.vis.length = 0; S.mon.frames = 0; S.mon.loop = []; S.mon.long = []; return true; })()`);
      await sleep(secs * 1000);
      const d = await page.eval(`(() => { const S = __tlStress; return { real: S.real, vis: S.vis, frames: S.mon.frames, loop: S.mon.loop, long: S.mon.long }; })()`);
      const lag = d.real.filter((x) => x[1]).map((x) => x[0] + clock.offset - x[1]);
      const byTopic = {};
      for (const x of d.real) {
        const k = x[3].split('.')[0];
        byTopic[k] = (byTopic[k] || 0) + 1;
      }
      const row = {
        chart: interval === '1S' ? '1s candles' : '1m candles',
        loadMs,
        msgsPerSec: r1(d.real.length / secs),
        topics: Object.entries(byTopic).map(([k, n]) => `${k}:${r1(n / secs)}/s`).join(' '),
        netLagP50: r1(pct(lag, 0.5)),
        netLagP95: r1(pct(lag, 0.95)),
        netLagP99: r1(pct(lag, 0.99)),
        netLagMax: r1(Math.max(...lag)),
        handleP50: r3(pct(d.real.map((x) => x[2]), 0.5)),
        handleP99: r3(pct(d.real.map((x) => x[2]), 0.99)),
        handleMax: r3(Math.max(...d.real.map((x) => x[2]))),
        toScreenP50: r1(pct(d.vis, 0.5)),
        toScreenP99: r1(pct(d.vis, 0.99)),
        fps: r1(d.frames / secs),
        longTasks: d.long.length,
        clockRttMs: clock.rtt,
      };
      out.push(row);
      log('live', JSON.stringify(row));
      await page.send('Page.close').catch(() => {});
    }
  });
  results.sections.live = out;
  save();
  log('\n== live');
  table(out);
}

async function sectionChart() {
  const secs = QUICK ? 6 : 12;
  const plan = [
    // [label, interval, cfg]
    ['candle updates', '1', { kind: 'kline', rate: 10 }],
    ['candle updates', '1', { kind: 'kline', rate: 100 }],
    ['candle updates', '1', { kind: 'kline', rate: 500 }],
    ['candle updates', '1', { kind: 'kline', rate: 2000 }],
    ['new candle every msg', '1', { kind: 'klineFast', rate: 10 }],
    ['new candle every msg', '1', { kind: 'klineFast', rate: 100 }],
    ['new candle every msg', '1', { kind: 'klineFast', rate: 500 }],
    ['1s bars from trades', '1S', { kind: 'trades', rate: 20, perMsg: 20, span: 100 }],
    ['1s bars from trades', '1S', { kind: 'trades', rate: 200, perMsg: 20, span: 100 }],
    ['1s bars from trades', '1S', { kind: 'trades', rate: 1000, perMsg: 10, span: 100 }],
    ['1s, new candle every msg', '1S', { kind: 'trades', rate: 200, perMsg: 20, span: 1000 }],
    ['history grows to 20k+ candles', '1', { kind: 'klineFast', rate: 500, seconds: 45, heavyOnly: true }],
  ];
  const out = [];
  await withBrowser(async (browser, extId) => {
    for (const heavy of [false, true]) {
      for (const [label, interval, cfg] of plan) {
        if (heavy && cfg.rate < 100) continue;
        if (!heavy && cfg.heavyOnly) continue;
        const page = await extPage(browser, extId, 'pro.html', CHART_Q);
        await chartReady(page, interval);
        if (heavy) {
          const added = await page.eval(`(() => { const K = __tlKline; const names = ['MA', 'EMA', 'BOLL', 'MACD', 'RSI', 'KDJ']; for (const c of K.catalog) if (c.custom && names.length < 10) names.push(c.name); return names.map((n) => K.addIndicator(n)).filter(Boolean).length; })()`);
          await sleep(800);
          if (added < 10) log(`(only ${added} indicators added)`);
        }
        const bars = await page.eval(`__tlKline.chart.getDataList().length`);
        const phaseSecs = cfg.seconds || secs;
        const r = await page.eval(`(${chartPhaseInPage})(${JSON.stringify({ ...cfg, seconds: phaseSecs })})`, { timeout: (phaseSecs + 60) * 1000 });
        const row = summarize(`${label}${heavy ? ' +10 ind' : ''}`, r, {
          rate: cfg.rate,
          more: {
            minFps: r1(r.minFps),
            lastFps: r1(r.lastFps),
            bars,
            heapMB: r1(r.heapDeltaMB),
            newBars: `${r.barsAdded}/${r.expectNew}`,
            lastPriceOk: r.lastBarOk,
          },
        });
        out.push(row);
        log('chart', JSON.stringify(row), r.lastBarOk ? '' : JSON.stringify(r.last));
        await page.send('Page.close').catch(() => {});
      }
    }
  });
  results.sections.chart = out;
  save();
  log('\n== chart');
  table(out);
}

async function sectionDepth() {
  const secs = QUICK ? 6 : 12;
  const out = [];
  await withBrowser(async (browser, extId) => {
    for (const [rate, levels] of [[10, 20], [100, 50], [500, 50], [2000, 20]]) {
      const page = await extPage(browser, extId, 'depth.html', DEPTH_Q);
      await page.waitFor(`!!(window.__tlDepth && __tlDepth.info().bids > 20)`, { timeout: 30000 });
      await sleep(1000);
      const r = await page.eval(`(${depthPhaseInPage})(${JSON.stringify({ rate, levels, seconds: secs, symbol: SYMBOL })})`, { timeout: (secs + 30) * 1000 });
      const row = summarize(`book deltas ×${levels} levels`, r, { rate, more: { draws: r.draws, bookOk: r.bookOk } });
      out.push(row);
      log('depth', JSON.stringify(row), r.bookOk ? '' : JSON.stringify(r.book));
      await page.send('Page.close').catch(() => {});
    }
  });
  results.sections.depth = out;
  save();
  log('\n== depth');
  table(out);
}

// The trading page itself (content scripts share its main thread): the site's order book rows are
// rewritten at `rate` cell changes per second, with the Pro theme on and off.
async function sectionTheme() {
  const secs = QUICK ? 8 : 15;
  const out = [];
  await withBrowser(async (browser, extId) => {
    const popup = await newPage(browser, `chrome-extension://${extId}/popup.html`);
    await sleep(800);
    const page = await newPage(browser, futuresPage(SYMBOL));
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
    await page.waitFor(`!!document.querySelector('#orderbook-sell, #orderbook-buy')`, { timeout: 60000 });
    await sleep(6000);
    await page.send('Performance.enable');
    await page.eval(`(() => { if (window.__pm) return true; const M = (window.__pm = { frames: 0, loop: [], long: [] }); const raf = () => { M.frames++; requestAnimationFrame(raf); }; requestAnimationFrame(raf); let last = performance.now(); setInterval(() => { const n = performance.now(); M.loop.push(Math.max(0, n - last - 20)); last = n; }, 20); try { new PerformanceObserver((l) => { for (const e of l.getEntries()) M.long.push(e.duration); }).observe({ entryTypes: ['longtask'] }); } catch (e) {} return true; })()`);
    const metric = async () => Object.fromEntries((await page.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    for (const theme of [true, false]) {
      await popup.eval(`TL.saveSettings({ proTheme: ${theme} }).then(() => true)`);
      await page.send('Page.bringToFront');
      await sleep(2500);
      for (const rate of [0, 200, 2000]) {
        const m0 = await metric();
        await page.eval(`(() => { const M = window.__pm; M.frames = 0; M.loop = []; M.long = []; return true; })()`);
        const r = await page.eval(`(async (rate, secs) => {
          const cells = () => [...document.querySelectorAll('#orderbook-sell > div > :last-child > :last-child, #orderbook-buy > div > :last-child > :last-child')];
          const t0 = performance.now(); let acc = 0, last = t0, changes = 0;
          await new Promise((res) => { const tm = setInterval(() => { const now = performance.now(); if (now - t0 >= secs * 1000) { clearInterval(tm); res(); return; }
            acc += (now - last) * rate / 1000; last = now; let n = Math.floor(acc); acc -= n; const cs = cells(); if (!cs.length) return;
            while (n-- > 0) { const c = cs[Math.floor(Math.random() * cs.length)]; c.textContent = (Math.random() * 5).toFixed(3); changes++; } }, 10); });
          return { changes, secs: (performance.now() - t0) / 1000 };
        })(${rate}, ${secs})`, { timeout: (secs + 30) * 1000 });
        const m1 = await metric();
        const M = await page.eval(`(() => { const M = window.__pm; return { frames: M.frames, loop: M.loop, long: M.long }; })()`);
        const row = {
          theme: theme ? 'on' : 'off',
          cellChangesPerSec: rate,
          achieved: r1(r.changes / r.secs),
          fps: r1(M.frames / r.secs),
          loopP99: r1(pct(M.loop, 0.99)),
          loopMax: r1(Math.max(0, ...M.loop)),
          longTasks: M.long.length,
          mainThreadBusyPct: r1(((m1.TaskDuration - m0.TaskDuration) / r.secs) * 100),
          scriptPct: r1(((m1.ScriptDuration - m0.ScriptDuration) / r.secs) * 100),
          stylePct: r1(((m1.RecalcStyleDuration - m0.RecalcStyleDuration) / r.secs) * 100),
          heapMB: r1(m1.JSHeapUsedSize / 1048576),
        };
        out.push(row);
        log('theme', JSON.stringify(row));
      }
    }
    await popup.eval(`TL.saveSettings({ proTheme: true }).then(() => true)`);
  });
  results.sections.theme = out;
  save();
  log('\n== theme');
  table(out);
}

async function sectionTabs() {
  const out = [];
  for (const [n, off] of [[1, true], [1, false], [3, false], [6, false]]) {
    await withBrowser(async (browser, extId) => {
      if (off) {
        const popup = await newPage(browser, `chrome-extension://${extId}/popup.html`);
        await sleep(800);
        await popup.eval(`TL.saveSettings({ enabled: false }).then(() => true)`);
        await popup.send('Page.close').catch(() => {});
      }
      const pages = [];
      for (let i = 0; i < n; i++) {
        const p = await newPage(browser, futuresPage(['BTCUSDT', 'ETHUSDT', 'SOLINR', 'XRPINR', 'DOGEINR', 'BNBINR'][i]));
        await p.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        pages.push(p);
      }
      await sleep(25000);
      const cpu = async () => {
        const { processInfo } = await browser.send('SystemInfo.getProcessInfo');
        return processInfo;
      };
      const a = await cpu();
      const t0 = Date.now();
      await sleep(20000);
      const b = await cpu();
      const secs = (Date.now() - t0) / 1000;
      const byType = {};
      let total = 0;
      for (const p of b) {
        const prev = a.find((x) => x.id === p.id);
        const d = p.cpuTime - (prev ? prev.cpuTime : 0);
        byType[p.type] = (byType[p.type] || 0) + d;
        total += d;
      }
      const { targetInfos } = await browser.send('Target.getTargets');
      const charts = targetInfos.filter((t) => /\/pro\.html/.test(t.url)).length;
      const row = { tabs: n, extension: off ? 'off' : 'on', chartFrames: charts, cpuPctTotal: r1((total / secs) * 100), cpuPctPerTab: r1((total / secs / n) * 100), ...Object.fromEntries(Object.entries(byType).map(([k, v]) => [`cpu_${k}`, r1((v / secs) * 100)])) };
      out.push(row);
      log('tabs', JSON.stringify(row));
    });
  }
  results.sections.tabs = out;
  save();
  log('\n== tabs');
  table(out);
}

// A full outage (data API blocked, sockets dropped) that spans a 1-minute candle boundary, then recovery.
async function sectionReconnect() {
  const out = {};
  await withBrowser(async (browser, extId) => {
    const page = await extPage(browser, extId, 'pro.html', CHART_Q);
    await chartReady(page, '1');
    await page.send('Network.enable');
    // start ~20 s before a minute boundary, end ~20 s after it
    const now = Date.now();
    const boundary = Math.ceil((now + 25000) / 60000) * 60000;
    await sleep(Math.max(0, boundary - 20000 - Date.now()));
    await page.send('Network.setBlockedURLs', { urls: API_BLOCK_PATTERNS });
    await page.eval(`(() => { __tlStress.block = true; for (const s of __tlStress.socks) try { s.close(); } catch (e) {} return true; })()`);
    const downAt = Date.now();
    await sleep(Math.max(0, boundary + 20000 - Date.now()));
    const opened0 = await page.eval(`__tlStress.opened.length`);
    await page.send('Network.setBlockedURLs', { urls: [] });
    await page.eval(`(__tlStress.block = false, true)`);
    const upAt = Date.now();
    await page.waitFor(`__tlStress.opened.length > ${opened0}`, { timeout: 120000 });
    const reconnectMs = (await page.eval(`__tlStress.opened[__tlStress.opened.length - 1]`)) - upAt;
    await sleep(8000);
    const chartBars = await page.eval(`__tlKline.chart.getDataList().slice(-4).map((b) => [b.timestamp, b.open, b.high, b.low, b.close, b.volume])`);
    const rest = await (await fetch(`${REST_HOSTS[0]}/v5/market/kline?category=linear&symbol=${SYMBOL}&interval=1&limit=4`)).json();
    const restBars = rest.result.list.map((x) => x.slice(0, 6).map(Number)).reverse();
    const cmp = chartBars.map((cb) => {
      const rb = restBars.find((x) => x[0] === cb[0]);
      return { t: new Date(cb[0]).toISOString().slice(11, 16), chart: cb.slice(1, 5), rest: rb ? rb.slice(1, 5) : null, match: !!rb && cb.slice(1, 5).every((v, i) => Math.abs(v - rb[i + 1]) < 1e-6) };
    });
    Object.assign(out, { outageSec: r1((upAt - downAt) / 1000), reconnectMs, boundary: new Date(boundary).toISOString(), bars: cmp, closedDuringOutageOk: cmp.filter((b) => b.t === new Date(boundary - 60000).toISOString().slice(11, 16)).every((b) => b.match) });
    log('reconnect', JSON.stringify(out));
  });
  results.sections.reconnect = out;
  save();
}

async function sectionSoak() {
  const minutes = QUICK ? 3 : 12;
  const samples = [];
  await withBrowser(async (browser, extId) => {
    const page = await extPage(browser, extId, 'pro.html', CHART_Q);
    await chartReady(page, '1S');
    await page.eval(`(() => { const K = __tlKline; const names = ['MA', 'EMA', 'BOLL', 'MACD', 'RSI', 'KDJ']; for (const c of K.catalog) if (c.custom && names.length < 10) names.push(c.name); return names.map((n) => K.addIndicator(n)).filter(Boolean).length; })()`);
    await page.send('HeapProfiler.enable');
    const t0 = Date.now();
    while (Date.now() - t0 < minutes * 60000) {
      await page.send('HeapProfiler.collectGarbage');
      const h = await page.send('Runtime.getHeapUsage');
      const info = await page.eval(`({ bars: __tlKline.chart.getDataList().length, msgs: __tlStress.real.length })`);
      samples.push({ min: r1((Date.now() - t0) / 60000), heapMB: r1(h.usedSize / 1048576), bars: info.bars, msgs: info.msgs });
      log('soak', JSON.stringify(samples[samples.length - 1]));
      await page.eval(`(__tlStress.real.length = 0, __tlStress.vis.length = 0, true)`); // the probe's own buffers, not the app's
      await sleep(30000);
    }
  });
  const first = samples[1] || samples[0];
  const lastS = samples[samples.length - 1];
  results.sections.soak = { samples, growthMBPerHour: r1(((lastS.heapMB - first.heapMB) / Math.max(0.01, lastS.min - first.min)) * 60) };
  save();
  log('\n== soak', JSON.stringify(results.sections.soak.growthMBPerHour), 'MB/h');
}

// Realistic update rates on long histories: the chart is grown to N candles, 10 indicators are added,
// then the forming candle is updated 10 times a second (a busy live market) for 15 s.
async function sectionScale() {
  const out = [];
  await withBrowser(async (browser, extId) => {
    for (const n of [2000, 10000, 30000, 86400]) {
      const page = await extPage(browser, extId, 'pro.html', CHART_Q);
      await chartReady(page, '1');
      await page.send('Performance.enable');
      // scrolled back into the history (the live-edge reload doesn't apply there): the batching is what's measured
      await page.eval(`(__tlKline.chart.scrollByDistance(1500), true)`);
      await sleep(500);
      if (!(await page.eval(`__tlKline.toLatest()`))) {
        await page.eval(`(__tlKline.chart.scrollByDistance(-3000), true)`);
        await sleep(500);
      }
      const grow = Math.max(0, n - (await page.eval(`__tlKline.chart.getDataList().length`)));
      if (grow) await page.eval(`(${chartPhaseInPage})(${JSON.stringify({ kind: 'klineFast', rate: 2000, seconds: grow / 2000 })})`, { timeout: (grow / 2000 + 120) * 1000 });
      await page.eval(`(() => { const K = __tlKline; const names = ['MA', 'EMA', 'BOLL', 'MACD', 'RSI', 'KDJ']; for (const c of K.catalog) if (c.custom && names.length < 10) names.push(c.name); return names.map((x) => K.addIndicator(x)).filter(Boolean).length; })()`);
      await sleep(3000);
      const metric = async () => Object.fromEntries((await page.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
      const m0 = await metric();
      const r = await page.eval(`(${chartPhaseInPage})(${JSON.stringify({ kind: 'kline', rate: 10, seconds: 15 })})`, { timeout: 120000 });
      const m1 = await metric();
      const bars = await page.eval(`__tlKline.chart.getDataList().length`);
      const row = {
        candles: bars,
        scrolledBack: await page.eval(`__tlKline.toLatest()`),
        updatesPerSec: 10,
        fps: r1(r.fps),
        minFps: r1(r.minFps),
        loopP99: r1(pct(r.loop, 0.99)),
        loopMax: r1(Math.max(0, ...r.loop)),
        longTasks: r.long.length,
        longMax: r1(Math.max(0, ...r.long)),
        mainBusyPct: r1(((m1.TaskDuration - m0.TaskDuration) / 15.6) * 100),
        heapMB: r1(m1.JSHeapUsedSize / 1048576),
        lastPriceOk: r.lastBarOk,
      };
      out.push(row);
      log('scale', JSON.stringify(row));
      await page.send('Page.close').catch(() => {});
    }
  });
  // at the live edge, a series past the cap goes back to its newest bars
  await withBrowser(async (browser, extId) => {
    const page = await extPage(browser, extId, 'pro.html', CHART_Q);
    await chartReady(page, '1');
    const before = await page.eval(`__tlKline.chart.getDataList().length`);
    await page.eval(`(${chartPhaseInPage})(${JSON.stringify({ kind: 'klineFast', rate: 2000, seconds: 9 })})`, { timeout: 120000 });
    await sleep(6000);
    const after = await page.eval(`({ bars: __tlKline.chart.getDataList().length, toLatest: __tlKline.toLatest() })`);
    out.push({ candles: `${before} → +18000 at the live edge → ${after.bars}`, scrolledBack: after.toLatest, updatesPerSec: 'trim', lastPriceOk: after.bars < before + 18000 - 5000 });
    log('scale trim', JSON.stringify(after));
  });
  results.sections.scale = out;
  save();
  log('\n== scale');
  table(out);
}

// The same outage on a 1 s chart (bars built from trades): the seconds it missed must not stay as flat
// filler; the chart reloads them from the server.
async function sectionReconnect1s() {
  const out = {};
  await withBrowser(async (browser, extId) => {
    const page = await extPage(browser, extId, 'pro.html', CHART_Q);
    await chartReady(page, '1S');
    await page.send('Network.enable');
    const gen0 = await page.eval(`__tlKline.gen()`);
    await page.send('Network.setBlockedURLs', { urls: API_BLOCK_PATTERNS });
    await page.eval(`(() => { __tlStress.block = true; for (const s of __tlStress.socks) try { s.close(); } catch (e) {} return true; })()`);
    const downAt = Date.now();
    await sleep(30000);
    const opened0 = await page.eval(`__tlStress.opened.length`);
    await page.send('Network.setBlockedURLs', { urls: [] });
    await page.eval(`(__tlStress.block = false, true)`);
    await page.waitFor(`__tlStress.opened.length > ${opened0}`, { timeout: 60000 });
    await sleep(8000);
    const r = await page.eval(`(() => { const l = __tlKline.chart.getDataList(); const from = ${downAt + 3000}, to = ${downAt + 27000};
      const inOutage = l.filter((b) => b.timestamp >= from && b.timestamp < to);
      const flat = inOutage.filter((b) => b.open === b.close && b.high === b.low && !b.volume).length;
      return { gen: __tlKline.gen(), barsInOutage: inOutage.length, flatFiller: flat };
    })()`);
    Object.assign(out, { reloaded: r.gen > gen0, barsInOutage: r.barsInOutage, flatFiller: r.flatFiller, ok: r.gen > gen0 && r.barsInOutage >= 20 && r.flatFiller < r.barsInOutage / 2 });
    log('reconnect1s', JSON.stringify(out));
  });
  results.sections.reconnect1s = out;
  save();
}

const SECTIONS = { scale: sectionScale, reconnect1s: sectionReconnect1s, live: sectionLive, chart: sectionChart, depth: sectionDepth, theme: sectionTheme, tabs: sectionTabs, reconnect: sectionReconnect, soak: sectionSoak };
for (const [name, fn] of Object.entries(SECTIONS)) {
  if (!want.has(name)) continue;
  log(`\n##### ${name}`);
  try {
    await fn();
  } catch (e) {
    log(`section ${name} failed:`, (e && e.stack) || e);
    results.sections[name] = { error: String((e && e.message) || e) };
    save();
  }
}
log(`\nresults: ${OUT}/stress-results.json`);
