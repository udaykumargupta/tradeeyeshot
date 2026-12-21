// Acceptance of the "pro" mode (version 1.2: the chart library in the extension's own pro.html, with
// templates, bar replay, custom formulas, the chart settings dialog and the parity batch B3: legend
// buttons and indicator settings, the indicators dialog and our indicators, Baseline, emojis; Go to date) against
// the live site, with the REAL extension folder loaded in Chrome for Testing. Prints PASS/FAIL per
// check and saves screenshots to e2e/out/kline-*.png. The chart.html modes are e2e.mjs.
//
//   node e2e-pro.mjs            (TL_PORT=9474..9479 picks the CDP port, TL_HEADFUL=1 for a window)
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { futuresPage, REST_URL_RE, API_URL_RE, API_BLOCK_PATTERNS, CHART_EXCHANGE, WEB_HOST, WIDGET_URL, ORG_WORDS } from './sites.mjs';
import { launch, newPage, session, sleep, extensionId, OUT, EXT } from './cdp.mjs';
const MANIFEST_VERSION = JSON.parse(readFileSync(`${EXT}/manifest.json`, 'utf8')).version;

// Profiles, screenshots and downloads (git-ignored). TL_WORK overrides.
const SCRATCH = process.env.TL_WORK || join(tmpdir(), 'tradeeyeshot-tests');
const PORT = Number(process.env.TL_PORT || 9474);
const PROFILES = process.env.TL_PROFILES || `${SCRATCH}/build/kline/profiles`;
const DOWNLOADS = `${SCRATCH}/build/kline/out/downloads`;
const SOL = futuresPage('SOLINR');

// ── reporting ──────────────────────────────────────────────────────────────────────────────────
const results = [];
let section = '';
const check = (name, ok, detail = '') => {
  results.push({ section, name, ok: !!ok, detail });
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${section}] ${name}${d ? '  — ' + d.slice(0, 700) : ''}`);
  return !!ok;
};
const step = (name) => {
  section = name;
  console.log(`\n── ${name} ──`);
};

// ── PNG decoding (8-bit RGB/RGBA, non-interlaced: what CDP screenshots produce) ────────────────
function decodePng(buf) {
  let pos = 8;
  let w = 0, h = 0, depth = 0, ctype = 0, interlace = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      depth = data[8];
      ctype = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const bpp = ctype === 6 ? 4 : ctype === 2 ? 3 : 0;
  if (depth !== 8 || !bpp || interlace) throw new Error(`unsupported PNG (depth ${depth}, type ${ctype}, interlace ${interlace})`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0;
      const b = y > 0 ? px[dst - stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[dst - stride + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[dst + x] = v & 255;
    }
  }
  return { w, h, bpp, px, stride };
}

// Pixels within ±tol per channel of `hex` inside box [x0, y0, x1, y1] (CSS px = image px at DPR 1).
function countColor(img, hex, box, tol = 3) {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  const [x0, y0, x1, y1] = box.map((v) => Math.round(v));
  let n = 0;
  for (let y = Math.max(0, y0); y < Math.min(img.h, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(img.w, x1); x++) {
      const i = y * img.stride + x * img.bpp;
      if (Math.abs(img.px[i] - r) <= tol && Math.abs(img.px[i + 1] - g) <= tol && Math.abs(img.px[i + 2] - b) <= tol) n++;
    }
  }
  return n;
}

// ── static package checks (the licensed path is gone) ──────────────────────────────────────────
// The extension's own files: the tests and dot-folders (.git) are not part of what it ships.
function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    if (n.startsWith('.') || (dir === EXT && n === 'tests')) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// ── page snippets: top document ────────────────────────────────────────────────────────────────
const LS_SNAPSHOT = `(() => { const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return o; })()`;
const HIDE_PROMOS = `(() => { let n = 0; for (const el of document.querySelectorAll('body *')) { if (el.closest('[data-tl-overlay]')) continue; const t = el.innerText || ''; const r = el.getBoundingClientRect(); if (/Zing|Unlock the premium|Get |Smart|ETW/i.test(t) && r.width < 560 && r.width > 80 && /fixed|absolute|sticky/.test(getComputedStyle(el).position)) { el.style.setProperty('display', 'none', 'important'); n++; } } return n; })()`;
const SHELL = `(() => {
  const ov = document.querySelectorAll('[data-tl-overlay]');
  const o = ov[0];
  const tabs = o && o.querySelector('[data-tl-tabs]');
  const sr = tabs && tabs.shadowRoot;
  const charts = [...document.querySelectorAll('iframe[data-tl-chart]')];
  const cc = document.getElementById('chart_container');
  const rect = (e) => e ? [Math.round(e.getBoundingClientRect().width), Math.round(e.getBoundingClientRect().height)] : null;
  const fr = o && o.querySelector('iframe[data-tl-frame]');
  return {
    overlays: ov.length,
    tabs: sr ? [...sr.querySelectorAll('[role=tab]')].map((b) => b.textContent + (b.getAttribute('aria-selected') === 'true' ? '*' : '')) : null,
    hosts: document.querySelectorAll('[data-tl-chart-host]').length,
    charts: charts.map((f) => f.src.split('?')[1]),
    frame: fr ? fr.src.split('?')[1] : null,
    directFrame: !!(o && o.firstElementChild && o.firstElementChild.tagName === 'IFRAME'),
    overlayRect: rect(o),
    hostRect: o ? rect(o.parentElement) : null,
    coversChart: !!(o && cc && o.parentElement.contains(cc)),
    hostStyle: cc ? [cc.getAttribute('style'), cc.parentElement.getAttribute('style')] : null,
    pill: (document.querySelector('[data-tl-pill]') || {}).textContent || null,
    path: location.pathname,
  };
})()`;
const STATUS = `new Promise((resolve) => chrome.tabs.query({}, (tabs) => {
  let left = tabs.length; let done = false;
  const fin = (v) => { if (!done && (v || --left <= 0)) { done = true; resolve(v || null); } };
  for (const t of tabs) {
    try { chrome.tabs.sendMessage(t.id, { type: 'tl:status' }, { frameId: 0 }, (x) => { void chrome.runtime.lastError; fin(x && typeof x.status === 'string' ? x : null); }); }
    catch (e) { fin(null); }
  }
  setTimeout(() => fin(null), 3000);
}))`;
const PANEL = `(() => { const b = document.querySelector('[data-tl-body]'); const pane = b && b.children[1]; const sr = pane && pane.shadowRoot; const wrap = sr && sr.querySelector('.wrap'); if (!wrap) return null;
  const parts = []; const tw = document.createTreeWalker(wrap, NodeFilter.SHOW_TEXT); while (tw.nextNode()) { const t = tw.currentNode.textContent.trim(); if (t) parts.push(t); }
  return { shown: getComputedStyle(pane).display !== 'none', text: parts.join(' ').replace(/\\s+/g, ' ').slice(0, 3000), heads: [...wrap.querySelectorAll('h2, h3')].map((h) => h.textContent.trim()), rows: wrap.querySelectorAll('tbody tr').length, svgs: wrap.querySelectorAll('svg').length, links: [...wrap.querySelectorAll('a')].map((a) => a.href), chartHidden: getComputedStyle(b.children[0]).visibility === 'hidden' }; })()`;
// The interval the site's own chart shows, as a Pro chart code ('15', '60', '1D' …): the Pro chart shares it.
async function siteIvCode(p = page) {
  const label = await p.eval(`(() => { const box = document.getElementById('chart_container'); const f = box && box.querySelector('iframe'); try { return f.contentDocument.getElementById('header-toolbar-intervals').textContent.trim(); } catch (e) { return null; } })()`).catch(() => null);
  const m = /^(\d+)([mhDWM])$/.exec(label || '');
  if (!m) return null;
  return m[2] === 'm' ? m[1] : m[2] === 'h' ? String(m[1] * 60) : `${m[1]}${m[2]}`;
}
// Main-world log of the chart page's {source:'tl-chart', type:'ready'} messages: one per pro.html load.
const READY_LOG = `(() => { if (window.top !== window) return; window.__readyLog = []; addEventListener('message', (e) => { const d = e.data; if (d && d.source === 'tl-chart' && d.type === 'ready' && String(e.origin).startsWith('chrome-extension://')) window.__readyLog.push({ symbol: d.symbol, category: d.category, path: location.pathname, t: Date.now() }); }); })();`;

// ── frame snippets: pro.html ─────────────────────────────────────────────────────────────────
const KS = `(() => { const k = window.__tlKline; if (!k || !k.chart) return null; const c = k.chart; const list = c.getDataList(); const n = list.length; const p = c.getPeriod();
  const panes = c.getPaneOptions().filter((o) => o.id !== 'x_axis_pane').map((o) => ({ id: o.id, h: Math.round(c.getSize(o.id, 'main').height) }));
  const ax = c.getYAxes({ paneId: 'candle_pane' })[0];
  return { ticker: c.getSymbol().ticker, period: p.type + p.span, n, last: n ? list[n - 1] : null, prev: n > 1 ? list[n - 2] : null, step: n > 1 ? list[n - 1].timestamp - list[n - 2].timestamp : null,
    type: c.getStyles().candle.type, inds: c.getIndicators().map((i) => i.name + '@' + i.paneId), panes, axis: ax && ax.name, auto: ax && typeof ax.getAutoCalcTickFlag === 'function' ? ax.getAutoCalcTickFlag() : null,
    view: k.view(), magnet: k.draw.magnet, locked: k.draw.locked, hidden: k.draw.hidden, tool: k.draw.tool, scale: k.scale.mode,
    overlays: c.getOverlays({ groupId: 'tl-draw' }).map((o) => ({ name: o.name, lock: o.lock, visible: o.visible, mode: o.mode, points: o.points.length, step: o.currentStep })),
    tags: c.getOverlays({ groupId: 'tl-sys' }).map((o) => o.name), theme: document.documentElement.getAttribute('data-theme') }; })()`;
const LEGEND = `[...document.querySelectorAll('#legend .lg-row')].map((r) => ({ row: r.dataset.row, pane: r.closest('.lg-pane').dataset.pane,
  text: [...r.querySelectorAll('.lg-title, .lg-dot')].map((s) => s.textContent).join(' '), keys: [...r.querySelectorAll('.lg-k')].map((s) => s.textContent).join(''),
  values: [...r.querySelectorAll('.lg-v')].map((v) => ({ v: v.textContent, c: getComputedStyle(v).color })) }))`;
const TOOLBAR = `(() => { const vis = (e) => !!e && !e.hidden && e.offsetParent !== null && e.getBoundingClientRect().width > 0;
  return { ivs: [...document.querySelectorAll('#intervals .iv')].map((b) => b.textContent + (b.classList.contains('is-active') ? '*' : '') + (b.disabled ? '(off)' : '')).join(' '),
    icons: [...document.querySelectorAll('.bar .btn.icon')].filter(vis).map((b) => b.getAttribute('aria-label')),
    price: vis(document.querySelector('.bar .price')) ? document.querySelector('.bar .price').textContent.trim() : null,
    more: vis(document.querySelector('.bar .more')), barH: Math.round(document.querySelector('.bar').getBoundingClientRect().height),
    side: [...document.querySelectorAll('#side .tool')].map((t) => t.dataset.tool + (t.classList.contains('is-active') ? '*' : '') + (t.classList.contains('is-on') ? '+' : '')),
    sideSeps: document.querySelectorAll('#side .side-sep').length, sideW: Math.round(document.getElementById('side').getBoundingClientRect().width),
    bottom: [...document.querySelectorAll('#bottom .rb, #bottom .clock')].map((b) => (b.textContent || b.getAttribute('aria-label') || '').trim() + (b.classList.contains('is-active') ? '*' : '')),
    bottomH: Math.round(document.getElementById('bottom').getBoundingClientRect().height) }; })()`;
const POP = `(() => { const p = document.querySelector('.pop'); return p ? { id: p.dataset.pop, items: [...p.querySelectorAll('.item, .chip')].map((b) => b.textContent.trim() + (b.classList.contains('is-active') ? '*' : '') + (b.classList.contains('is-on') ? '+' : '')) } : null; })()`;
const popItem = (label) => `[...document.querySelectorAll('.pop .item')].find((b) => b.querySelector('.grow') && b.querySelector('.grow').textContent.trim() === ${JSON.stringify(label)})`;
const ivBtn = (code) => `document.querySelector('#intervals .iv[data-code="${code}"]')`;
const barBtn = (label) => `[...document.querySelectorAll('.bar .btn')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(label)})`;
const sideBtn = (id) => `document.querySelector('#side .tool[data-tool="${id}"]')`;
const bottomBtn = (sel) => `document.querySelector('#bottom ${sel}')`;

// ── browser + console/network bookkeeping ──────────────────────────────────────────────────────
mkdirSync(PROFILES, { recursive: true });
mkdirSync(DOWNLOADS, { recursive: true });
const { proc, browser } = await launch({ port: PORT, headless: !process.env.TL_HEADFUL, profileRoot: PROFILES });
const logs = []; // { section, type, text, ours, why }
const rateLimited = [];
const trace = [];
const T0 = Date.now();
const rest = []; // { t, section, url, sid }: market API REST requests from every session (page + our frames)
const tvReqs = []; // charting_library requests: { sid, ours, url, initiator }
const sessionInfo = new Map(); // sessionId → { url, ext } (page sessions and auto-attached frames)
const apiTargets = new Map(); // targetId → url of pro.html frames seen
const downloads = [];
let holdPro = false; // A7: keep new pro.html frames paused (waitForDebuggerOnStart), so they never answer
const held = [];
browser.on((msg) => {
  if (msg.method === 'Target.attachedToTarget') {
    const { sessionId, targetInfo, waitingForDebugger } = msg.params;
    if (waitingForDebugger) {
      // A new frame's URL is still empty when it is attached; only our chart frame starts on that page then.
      if (holdPro && targetInfo.type === 'iframe' && (!targetInfo.url || /\/pro\.html/.test(targetInfo.url))) held.push(targetInfo.url || '(new frame)');
      else browser.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
    }
    sessionInfo.set(sessionId, { url: targetInfo.url, ext: targetInfo.url.startsWith('chrome-extension://'), type: targetInfo.type });
    if (/\/pro\.html/.test(targetInfo.url)) apiTargets.set(targetInfo.targetId, targetInfo.url);
    for (const m of ['Network.enable', 'Runtime.enable', 'Log.enable']) browser.send(m, {}, sessionId).catch(() => {});
    browser.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
    return;
  }
  if (msg.method === 'Target.targetInfoChanged' || msg.method === 'Target.targetCreated') {
    const t = msg.params.targetInfo;
    if (/\/pro\.html/.test(t.url)) apiTargets.set(t.targetId, t.url);
  }
  if (msg.method === 'Browser.downloadWillBegin') downloads.push(msg.params.suggestedFilename);
  if (msg.method === 'Page.frameNavigated' && !msg.params.frame.parentId) trace.push([Date.now() - T0, section, `navigated ${msg.params.frame.url}`]);
  if (msg.method === 'Network.requestWillBeSent') {
    const url = msg.params.request.url;
    const si = sessionInfo.get(msg.sessionId) || {};
    if (REST_URL_RE.test(url)) rest.push({ t: Date.now(), section, url: url.replace(/^https:\/\/[^/]+/, ''), ext: !!si.ext });
    if (/charting_library/.test(url)) {
      const frames = ((msg.params.initiator && msg.params.initiator.stack && msg.params.initiator.stack.callFrames) || []).map((f) => f.url);
      const ours = !!si.ext || frames.some((u) => u.startsWith('chrome-extension://')) || /^chrome-extension:/.test(msg.params.initiator && msg.params.initiator.url || '');
      tvReqs.push({ section, ours, url: url.slice(0, 160) });
    }
  }
  const si = sessionInfo.get(msg.sessionId) || {};
  let type, text, url = '';
  if (msg.method === 'Runtime.consoleAPICalled') {
    type = msg.params.type;
    text = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
    url = ((msg.params.stackTrace && msg.params.stackTrace.callFrames) || []).map((f) => f.url).join(' ');
  } else if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    type = 'exception';
    text = (d.exception && (d.exception.description || JSON.stringify(d.exception.value))) || d.text || '';
    url = [d.url || '', ...((d.stackTrace && d.stackTrace.callFrames) || []).map((f) => f.url)].join(' ');
  } else if (msg.method === 'Log.entryAdded') {
    if (!/error|warning/.test(msg.params.entry.level)) return;
    type = 'log-' + msg.params.entry.level;
    text = msg.params.entry.text;
    url = msg.params.entry.url || '';
  } else return;
  if (/rate limit \(retCode/.test(String(text))) rateLimited.push({ t: Date.now(), section, text: String(text).slice(0, 160) });
  if (/\[TradeEyeShot\]/.test(String(text)) && type !== 'debug') trace.push([Date.now() - T0, section, `${type} ${String(text).slice(0, 200)}`]);
  if (!/error|warn|exception|assert/.test(type)) return;
  const entry = { section, type, text: String(text).slice(0, 500), url: url.slice(0, 300), ours: false, why: '' };
  logs.push(entry);
  if (/\[TradeEyeShot\]/.test(entry.text)) [entry.ours, entry.why] = [true, 'log prefix'];
  else if (si.ext) [entry.ours, entry.why] = [true, 'extension frame/page'];
  else if (/chrome-extension:\/\//.test(url) || /chrome-extension:\/\//.test(entry.text)) [entry.ours, entry.why] = [true, 'extension url'];
  else if (API_URL_RE.test(url + entry.text)) [entry.ours, entry.why] = [true, 'market data url'];
});

async function openPage(url, { init = [] } = {}) {
  const p = await newPage(browser);
  sessionInfo.set(p.sessionId, { url: 'page', ext: false });
  await p.send('DOM.enable');
  await p.send('Network.enable');
  await p.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  for (const source of init) await p.send('Page.addScriptToEvaluateOnNewDocument', { source });
  if (url) await p.send('Page.navigate', { url });
  return p;
}

async function closePage(p) {
  try {
    await browser.send('Target.closeTarget', { targetId: p.targetId });
  } catch {}
}

// Session on the pro.html frame the page shows now (optionally of `symbol`): the target is the
// iframe element's own frame id, so a stale frame of an earlier document is never picked.
async function kframe(symbol, { p = page, timeout = 30000 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const { result } = await p.send('Runtime.evaluate', { expression: `document.querySelector('iframe[data-tl-chart]')` });
      if (result && result.objectId) {
        const { node } = await p.send('DOM.describeNode', { objectId: result.objectId });
        const src = (node.attributes || []).find((x, i, a) => a[i - 1] === 'src') || '';
        if (node.frameId && (!symbol || src.includes(`symbol=${symbol}&`))) {
          const s = await session(browser, node.frameId);
          await s.send('Runtime.enable');
          const ok = await until(s, `!!(window.__tlKline && window.__tlKline.chart)`, 15000, 200);
          if (ok) return frameHandle(s, symbol, p);
        }
      }
    } catch {}
    await sleep(300);
  }
  throw new Error('pro.html frame not found' + (symbol ? ' for ' + symbol : ''));
}

// A frame session that re-attaches once if the site re-rendered the chart area and our iframe was
// re-inserted (reloaded) meanwhile; it says so in the output.
const reattached = [];
function frameHandle(s0, symbol, p) {
  let s = s0;
  const lost = (e) => /Session with given id not found|No target with given id|Cannot find context|context was destroyed/i.test(String(e && e.message || e));
  const retry = async (fn) => {
    try {
      return await fn(s);
    } catch (e) {
      if (!lost(e)) throw e;
      reattached.push({ section, symbol });
      console.log(`note: the chart frame was reloaded by the page (${section}); re-attaching`);
      const h = await kframe(symbol, { p });
      s = h.raw;
      await until(s, `window.__tlKline.chart.getDataList().length > 50`, 30000);
      return fn(s);
    }
  };
  return {
    get raw() { return s; },
    eval: (expr, opts) => retry((x) => x.eval(expr, opts)),
    send: (m, params) => retry((x) => x.send(m, params)),
  };
}

async function chartFrameTarget({ timeout = 20000 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const { targetInfos } = await browser.send('Target.getTargets');
    const t = targetInfos.find((t) => t.url.startsWith('chrome-extension://') && t.url.includes('/chart.html'));
    if (t) {
      const s = await session(browser, t.targetId);
      await s.send('Runtime.enable');
      return s;
    }
    await sleep(300);
  }
  return null;
}

// Real mouse input on the page, at the centre of the element `expr` returns in the pro.html frame
// (or the top document when f is null), optionally offset by dx/dy from that centre.
// The site may scroll its containers (focus moving into our frame), so wait until the frame stands still.
async function frameOffset(p) {
  const at = () => p.eval(`(() => { const f = document.querySelector('iframe[data-tl-chart]'); if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  let a = await at();
  for (let i = 0; i < 10 && a; i++) {
    await sleep(60);
    const b = await at();
    if (b && b.x === a.x && b.y === a.y) return b;
    a = b;
  }
  return a;
}
async function pointOf(p, f, expr) {
  const r = await (f || p).eval(`(() => { const e = ${expr}; if (!e) return null; if (e.closest && e.closest('#side')) e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  if (!r) throw new Error('nothing to click: ' + expr.slice(0, 120));
  if (!f) return r;
  const o = await frameOffset(p);
  return { x: o.x + r.x, y: o.y + r.y };
}
async function mouse(p, x, y, { move = true } = {}) {
  if (move) await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
// The site floats promo cards over the page now and then; a click on our chart that would land on one is
// unblocked first (test only: the floating site element under the point is hidden, and logged).
const UNCOVER = (x, y) => `(() => { const e = document.elementFromPoint(${x}, ${y}); if (!e || e.closest('[data-tl-overlay]')) return null; let c = e; while (c && c !== document.body && !/fixed|sticky|absolute/.test(getComputedStyle(c).position)) c = c.parentElement; if (!c || c === document.body) return null; c.style.setProperty('display', 'none', 'important'); return (c.className || c.tagName).toString().slice(0, 60); })()`;
async function click(p, f, expr) {
  const { x, y } = await pointOf(p, f, expr);
  if (f) {
    const hidden = await p.eval(UNCOVER(x, y)).catch(() => null);
    if (hidden) console.log(`(unblocked a click: hid the site's floating "${hidden}")`);
  }
  await mouse(p, x, y);
  await sleep(250);
}
async function moveAway(p) {
  await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 3, y: 895 });
}
async function key(p, k, code = k, vk = 27, modifiers = 0) {
  await p.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(150);
}
async function shotClip(p, name, selector) {
  await p.eval(HIDE_PROMOS).catch(() => 0);
  const box = await p.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; })()`);
  const params = { format: 'png' };
  if (box) params.clip = { ...box, scale: 1 };
  const { data } = await p.send('Page.captureScreenshot', params);
  const path = `${OUT}/${name}.png`;
  writeFileSync(path, Buffer.from(data, 'base64'));
  console.log('shot', path);
  return path;
}
async function shot(p, name) {
  const path = await p.shot(name);
  console.log('shot', path);
  return path;
}
async function until(s, expr, timeout = 20000, every = 300) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try {
      last = await s.eval(expr);
      if (last) return last;
    } catch (e) {
      last = null;
    }
    await sleep(every);
  }
  return last;
}
const ms = (t0) => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
const readyCount = (p) => p.eval(`(window.__readyLog || []).length`);

let page, popup, extId, kf;
let xDiag = null;
try {
  // ── setup ──
  step('setup');
  extId = await extensionId(browser);
  {
    const ei = await openPage('chrome://extensions-internals');
    const txt = await until(ei, `document.body && document.body.innerText.includes('TradeEyeShot') ? document.body.innerText : null`, 10000);
    let ext = null;
    try { ext = JSON.parse(txt.slice(txt.indexOf('['))).find((e) => e.name === 'TradeEyeShot'); } catch {}
    check(`real extension folder loads with no manifest errors or install warnings, version ${MANIFEST_VERSION}`, ext && ext.id === extId && ext.version === MANIFEST_VERSION && !(ext.manifest_errors || []).length && !(ext.install_warnings || []).length, ext && { id: ext.id, version: ext.version, path: ext.path, manifest_errors: ext.manifest_errors, install_warnings: ext.install_warnings });
    await closePage(ei);
  }
  {
    const files = walk(EXT).map((f) => f.slice(EXT.length + 1));
    const src = files.filter((f) => /\.(js|html|css|json)$/.test(f)).map((f) => [f, readFileSync(join(EXT, f), 'utf8')]);
    const manifest = JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8'));
    const hits = src.filter(([f, t]) => /\/pro\/charting_library|tv-main|tv-frame|feedhub|createFeedHub/.test(t)).map(([f]) => f);
    const vend = readFileSync(join(EXT, 'vendor/chart-core.min.js'), 'utf8');
    check('licensed path removed: no src/page, tv/, feedhub; no MAIN-world scripts; no reference to /pro/charting_library or the widget API', !files.some((f) => /^src\/page\/|^tv\/|feedhub/.test(f)) && !manifest.content_scripts.some((c) => c.world === 'MAIN') && !hits.length && !JSON.stringify(manifest.web_accessible_resources).includes('tv/'), { hits, war: manifest.web_accessible_resources[0].resources, scripts: manifest.content_scripts.map((c) => c.js) });
    check('the chart library 10.1.0 vendored with its Apache-2.0 license', createHash('sha256').update(readFileSync(join(EXT, 'vendor/chart-core.min.js'))).digest('hex') === '428b7c3bff6a74e121b4da8093bd0187d1c81b9fae8826f1143097280667a8a1' && /Apache License/.test(readFileSync(join(EXT, 'vendor/chart-core.LICENSE'), 'utf8')) && /pro\.html/.test(JSON.stringify(manifest.web_accessible_resources)));
  }
  popup = await openPage(`chrome-extension://${extId}/popup.html`);
  sessionInfo.set(popup.sessionId, { url: 'popup', ext: true });
  await popup.waitFor(`!!globalThis.TL && document.readyState === 'complete'`, { timeout: 15000 });
  const settings0 = await popup.eval(`TL.loadSettings()`);
  check('fresh profile: default mode is pro', settings0.mode === 'pro', settings0);
  const pset = (patch) => popup.eval(`TL.saveSettings(${JSON.stringify(patch)}).then((s) => s)`);
  const stored = () => popup.eval(`TL.loadSettings()`);
  const status = () => popup.eval(STATUS);
  const layoutOf = (k) => popup.eval(`chrome.storage.local.get('tl_kline_layouts_v1').then((g) => (g.tl_kline_layouts_v1 || {})[${JSON.stringify(k)}] || null)`);
  await popup.eval(`chrome.storage.sync.set({ tl_settings: { enabled: true, mode: 'pro', interval: '15', theme: 'dark', spotTarget: 'spot', showMark: true, tvInterval: '30', tvChartType: 10, priceSource: 'last' } }).then(() => true)`);
  const baseline = (await stored()).tvChartType;
  await popup.eval(`chrome.storage.sync.remove('tl_settings').then(() => true)`);
  // 1.1 left the old chart library's layouts in chrome.storage.local; pro.html removes them.
  await popup.eval(`chrome.storage.local.set({ tl_tv_layouts_v1: { 'linear:SOLUSDT': { ts: 1, data: { charts: [] } } }, tl_tv_settings_v1: { a: 'b' } }).then(() => true)`);
  check('settings with the Baseline chart type (10, 1.1\'s code) keep it: Baseline is a chart type again', baseline === 10, { baseline });

  // ═════ A1. SOLINR: overlay, tabs, pro.html, toolbar, legend, live candles ═════
  step('A1 SOLINR layout');
  page = await openPage(SOL, { init: [READY_LOG] });
  let t0 = Date.now();
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  kf = await kframe('SOLUSDT');
  await until(kf, `(() => { const s = ${KS}; return s && s.n > 100; })()`, 30000);
  const loadedIn = ms(t0);
  await until(kf, `(() => { const l = ${LEGEND}; const m = l.find((r) => r.row === 'mark'); return m && /\\d/.test(m.values[0].v); })()`, 30000);
  await sleep(1500);
  await page.eval(HIDE_PROMOS);
  await moveAway(page);
  let sh = await page.eval(SHELL);
  check('overlay with tabs row (Chart active) covering the site chart', sh.overlays === 1 && sh.coversChart && JSON.stringify(sh.tabs) === '["Chart*","Overview","Data","Feed"]' && sh.overlayRect && sh.hostRect && sh.overlayRect.join() === sh.hostRect.join(), sh);
  check('one pro.html iframe for SOLUSDT linear (SOLINR → SOLUSDT perpetual)', sh.hosts === 1 && sh.charts.length === 1 && /symbol=SOLUSDT&category=linear&pd=\d+&vd=\d+/.test(sh.charts[0]) && !sh.frame, `loaded in ${loadedIn}; ${JSON.stringify(sh.charts)}`);
  check('… it said "ready" exactly once', (await readyCount(page)) === 1, await page.eval(`window.__readyLog`));
  // The Pro chart opens at the interval of the site's own chart (shared with it), not the saved 30m.
  const siteLabel = await page.eval(`(() => { const box = document.getElementById('chart_container'); const f = box && box.querySelector('iframe'); try { return f.contentDocument.getElementById('header-toolbar-intervals').textContent.trim(); } catch (e) { return null; } })()`);
  const SITE_IV = { '1m': ['1', '1m', 'minute1', 60e3], '5m': ['5', '5m', 'minute5', 300e3], '15m': ['15', '15m', 'minute15', 900e3], '30m': ['30', '30m', 'minute30', 1800e3], '1h': ['60', '1h', 'hour1', 3600e3], '4h': ['240', '4h', 'hour4', 14400e3], '1D': ['1D', '1d', 'day1', 86400e3] }[siteLabel] || [null, null, null, null];
  const [ivCode, ivLabel, ivPeriod, ivStep] = SITE_IV;
  const ivRow = '1s 1m 5m 15m 30m 1h 4h 1d 1w 1M'.split(' ').map((l) => (l === ivLabel ? l + '*' : l)).join(' ');
  check(`the Pro chart opens at the site chart's interval (${siteLabel})`, !!ivCode, siteLabel);
  let tb = await kf.eval(TOOLBAR);
  check('toolbar row 40 px: "1s 1m 5m 15m 30m 1h 4h 1d 1w 1M" (the site\'s interval active) ▾, Indicators, Chart type, Display settings, Last Traded Price ▾, Screenshot, Fullscreen', tb.barH === 40 && tb.ivs === ivRow && tb.more && ['Indicators', 'Chart type', 'Display settings', 'Screenshot', 'Fullscreen'].every((n) => tb.icons.includes(n)) && tb.price === 'Last Traded Price', tb);
  check('drawing toolbar 55 px: cursors*, lines, fib & Gann, patterns, forecasting, shapes, annotation, emojis | measure, zoom | magnet, stay, lock, hide, remove', tb.sideW === 55 && tb.side.join() === 'cursor*,lines,fib,patterns,forecast,shapes,text,emoji,measure,zoom,magnet,stay,lock,hide,remove' && tb.sideSeps === 2, tb.side);
  check('bottom bar: 1D 5D 1M 3M 6M 1Y, Go to date, UTC clock, % log auto*', tb.bottom.slice(0, 6).join(' ') === '1D 5D 1M 3M 6M 1Y' && tb.bottom[6] === 'Go to date' && tb.bottom.some((b) => /^\d\d:\d\d:\d\d UTC$/.test(b)) && tb.bottom.slice(-3).join(' ') === '% log auto*' && tb.bottomH === 37, tb.bottom);
  let lg = await kf.eval(LEGEND);
  const mainRow = lg.find((r) => r.row === 'main');
  check('legend "SOLUSDT Perpetual · ‹the site\'s interval› O H L C chg (pct)"', mainRow && mainRow.text === `SOLUSDT Perpetual · ${ivCode}` && mainRow.keys === 'OHLC' && mainRow.values.length === 5 && /^[+\u2212]?\d+\.\d+ \([+\u2212]?\d+\.\d\d%\)$/.test(mainRow.values[4].v) && mainRow.values.every((v) => /rgb\((32, 178, 108|239, 69, 74)\)/.test(v.c)), mainRow);
  const markRow = lg.find((r) => r.row === 'mark');
  check('legend ".MSOLUSDT ‹value›" in #ffb11a', markRow && markRow.text === '.MSOLUSDT' && markRow.pane === 'candle_pane' && /^\d+\.\d+$/.test(markRow.values[0].v) && markRow.values[0].c === 'rgb(255, 177, 26)', markRow);
  const volRow = lg.find((r) => r.row === 'volume');
  check('volume pane legend "Volume SMA 9 ‹vol› ‹sma›" (vol up/down colour, sma #2196f3)', volRow && volRow.text === 'Volume SMA 9' && volRow.pane === 'tl_volume' && volRow.values.length === 2 && /rgb\((32, 178, 108|239, 69, 74)\)/.test(volRow.values[0].c) && volRow.values[1].c === 'rgb(33, 150, 243)' && volRow.values.every((v) => /^\d/.test(v.v)), volRow);
  let ks = await kf.eval(KS);
  check('chart: SOLUSDT candles at the site\'s interval, own volume pane (~99 px), mark line + its price-axis tag, symbol tag', ks.ticker === 'SOLUSDT' && ks.period === ivPeriod && ks.step === ivStep && ks.type === 'candle_solid' && ks.inds.includes('TL_VOL@tl_volume') && ks.inds.includes('TL_MARK@candle_pane') && ks.inds.includes('TL_TAG@candle_pane') && ks.panes.length === 2 && Math.abs(ks.panes[1].h - 99) <= 1 && ks.tags.join() === 'tlAxisTag', { ticker: ks.ticker, period: ks.period, n: ks.n, inds: ks.inds, panes: ks.panes, tags: ks.tags });
  const b0 = await kf.eval(KS);
  t0 = Date.now();
  let b1 = b0;
  while (Date.now() - t0 < 20000) {
    await sleep(1000);
    b1 = await kf.eval(KS);
    if (JSON.stringify(b1.last) !== JSON.stringify(b0.last)) break;
  }
  check('candles live-update within 20 s', b0.n >= 100 && JSON.stringify(b1.last) !== JSON.stringify(b0.last), `after ${ms(t0)}: ${b0.n} bars; ${JSON.stringify(b0.last)} → ${JSON.stringify(b1.last)}`);
  let st = await status();
  check('popup status: active, the SOLUSDT perpetual, mode pro', st && st.status === 'active' && st.tvSymbol === `${CHART_EXCHANGE}:SOLUSDT.P` && st.mode === 'pro', st);
  const obsolete = await popup.eval(`chrome.storage.local.get(['tl_tv_layouts_v1', 'tl_tv_settings_v1'])`);
  check("1.1's obsolete chart layouts were removed from storage", !Object.keys(obsolete).length, obsolete);
  await page.send('Page.bringToFront');
  await moveAway(page);
  await sleep(800);
  await shot(page, 'kline-01-sol-page');
  await shotClip(page, 'kline-01-sol-chart', '[data-tl-overlay]');

  // ═════ A2. Pixel colours (screenshot sampled at DPR 1, ±3 per channel) ═════
  step('A2 pixels');
  await page.eval(HIDE_PROMOS);
  await moveAway(page);
  await sleep(800);
  const fo = await frameOffset(page);
  const geo = await kf.eval(`(() => { const c = window.__tlKline.chart; const root = document.getElementById('chart').getBoundingClientRect(); const o = { x: ${fo.x}, y: ${fo.y} };
    const box = (b) => [o.x + root.left + b.left, o.y + root.top + b.top, o.x + root.left + b.left + b.width, o.y + root.top + b.top + b.height];
    const r = (e) => { const b = e.getBoundingClientRect(); return [o.x + b.left, o.y + b.top, o.x + b.right, o.y + b.bottom]; };
    return { pane: box(c.getSize('candle_pane', 'main')), vol: box(c.getSize('tl_volume', 'main')), axis: box(c.getSize('candle_pane', 'yAxis')), bar: r(document.querySelector('.bar')), left: r(document.getElementById('side')), active: r(document.querySelector('#intervals .iv.is-active')), dpr: devicePixelRatio }; })()`);
  const { data: png } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}/kline-02-pixels.png`, Buffer.from(png, 'base64'));
  console.log('shot', `${OUT}/kline-02-pixels.png`);
  const img = decodePng(Buffer.from(png, 'base64'));
  const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);
  check('screenshot is DPR 1', geo.dpr === 1 && img.w === 1440, `${img.w}x${img.h} dpr ${geo.dpr}`);
  const pxChecks = [
    ['background #101014', '#101014', geo.pane, Math.round(area(geo.pane) * 0.3)],
    ['grid #202124', '#202124', geo.pane, 150],
    ['candles up #20b26c', '#20b26c', geo.pane, 150],
    ['candles down #ef454a', '#ef454a', geo.pane, 150],
    ['mark line #ffb11a', '#ffb11a', geo.pane, 30],
    ['active interval #ff9c2f', '#ff9c2f', geo.bar, 3],
    ['toolbar text #6a6e72', '#6a6e72', geo.bar, 20],
    ['left icons #adb1b8', '#adb1b8', geo.left, 20],
    ['pane separator #303030', '#303030', [geo.pane[0], geo.pane[3] - 2, geo.pane[2] + 40, geo.pane[3] + 3], 300],
    ['price-axis line #25282c', '#25282c', [geo.axis[0] - 1, geo.axis[1], geo.axis[0] + 2, geo.axis[3]], 150],
    ['volume bars rgba(…, 0.40) on #101014 (#165137 / #69252a)', '#165137', geo.vol, 20],
  ];
  for (const [name, hex, box, min] of pxChecks) {
    const n = countColor(img, hex, box);
    check(`pixel ${name}`, n >= min, `${n} px (min ${min}) in [${box.map(Math.round)}]`);
  }
  // 10 px axis text at DPR 1 is all anti-aliased: check the brightest grey glyph pixels, and the style.
  let brightest = null;
  {
    const [x0, y0, x1, y1] = geo.axis.map(Math.round);
    for (let y = y0; y < y1; y++) for (let x = x0 + 2; x < x1; x++) {
      const i = y * img.stride + x * img.bpp;
      const [R, G, B] = [img.px[i], img.px[i + 1], img.px[i + 2]];
      if (Math.abs(R - G) <= 2 && B - R >= 0 && B - R <= 5 && R < 160 && (!brightest || R > brightest[0])) brightest = [R, G, B];
    }
  }
  const axisStyle = await kf.eval(`(() => { const s = window.__tlKline.chart.getStyles(); return { y: s.yAxis.tickText.color, size: s.yAxis.tickText.size, x: s.xAxis.tickText.color, line: s.yAxis.axisLine.color, cross: s.crosshair.horizontal.line.color, sep: s.separator.color, up: s.candle.bar.upWickColor, down: s.candle.bar.downWickColor }; })()`);
  check('axis text #8b8b8e 10 px, crosshair #989898, wicks = body colours (style + brightest glyph pixel ±10)', brightest && Math.abs(brightest[0] - 0x8b) <= 10 && axisStyle.y === '#8b8b8e' && axisStyle.size === 10 && axisStyle.cross === '#989898' && axisStyle.up === '#20b26c' && axisStyle.down === '#ef454a', { brightest, axisStyle });
  const css = await kf.eval(`(() => { const c = (e, p = 'color') => e ? getComputedStyle(e)[p] : null;
    return { bg: c(document.querySelector('.bar'), 'backgroundColor') === 'rgba(0, 0, 0, 0)' ? c(document.querySelector('.app'), 'backgroundColor') : c(document.querySelector('.bar'), 'backgroundColor'), text: c(document.querySelector('#intervals .iv:not(.is-active)')), active: c(document.querySelector('#intervals .iv.is-active')), sep: c(document.querySelector('.bar .sep'), 'backgroundColor'),
      side: c(document.querySelector('#side .tool:not(.is-active)')), sideSep: getComputedStyle(document.querySelector('#side .side-sep')).backgroundImage, bottom: c(document.querySelector('#bottom .rb')), auto: c(document.querySelector('#bottom .rb[data-scale=auto]')), bsep: c(document.querySelector('#bottom .bsep'), 'backgroundColor') }; })()`);
  const tabsCss = await page.eval(`(() => { const sr = document.querySelector('[data-tl-tabs]').shadowRoot; const c = (e) => getComputedStyle(e).color; return { off: c(sr.querySelector('.tab[aria-selected=false]')), on: c(sr.querySelector('.tab[aria-selected=true]')) }; })()`);
  check('CSS colours: bg #101014, intervals #6a6e72 / active #ff9c2f, separators #222227 / #4a4a4a, icons & bottom bar #adb1b8, auto #ff9c2f, tabs #6a6e72 / #fff', css.bg === 'rgb(16, 16, 20)' && css.text === 'rgb(106, 110, 114)' && css.active === 'rgb(255, 156, 47)' && css.sep === 'rgb(34, 34, 39)' && css.side === 'rgb(173, 177, 184)' && /rgb\(74, 74, 74\)/.test(css.sideSep) && css.bottom === 'rgb(173, 177, 184)' && css.auto === 'rgb(255, 156, 47)' && css.bsep === 'rgb(74, 74, 74)' && tabsCss.off === 'rgb(106, 110, 114)' && tabsCss.on === 'rgb(255, 255, 255)', { css, tabsCss });

  // ═════ A8 (perp). Overview / Data / Feed with real SOLUSDT data ═════
  step('A8 panels SOLUSDT');
  const tabBtn = (id) => `document.querySelector('[data-tl-tabs]').shadowRoot.querySelector('[data-tab=${id}]')`;
  await click(page, null, tabBtn('overview'));
  let pn = await until(page, `(() => { const p = ${PANEL}; return p && /Mark price \\d/.test(p.text) && /Funding rate [-+]?\\d/.test(p.text) && /Launch time \\d/.test(p.text) ? p : null; })()`, 20000);
  if (!pn) pn = await page.eval(PANEL);
  check('Overview: SOLUSDT contract, funding, mark/index, 24h stats, open interest', pn && /Contract SOLUSDT/.test(pn.text) && /Tick size 0\.\d+ /.test(pn.text) && /Max leverage \d+x/.test(pn.text) && /Next funding \d/.test(pn.text) && /Index price \d/.test(pn.text) && /24h high \d/.test(pn.text) && /Open interest \d/.test(pn.text) && pn.chartHidden, pn && pn.text.slice(0, 600));
  await moveAway(page);
  await shotClip(page, 'kline-08-overview', '[data-tl-overlay]');
  await click(page, null, tabBtn('data'));
  pn = await until(page, `(() => { const p = ${PANEL}; return p && p.rows >= 50 && p.svgs >= 2 ? p : null; })()`, 25000);
  if (!pn) pn = await page.eval(PANEL);
  check('Data: 50 funding rows + open-interest and long/short charts', pn && pn.rows >= 50 && pn.svgs >= 2 && pn.heads.includes('Funding rate history (last 50)') && pn.heads.includes('Open interest (5 min)'), pn ? { rows: pn.rows, svgs: pn.svgs, heads: pn.heads } : null);
  await click(page, null, tabBtn('feed'));
  pn = await until(page, `(() => { const p = ${PANEL}; return p && p.links.length ? p : null; })()`, 10000);
  check('Feed: note + "Open the market page" → the SOLUSDT perpetual page', pn && pn.links.includes(`${WEB_HOST}/trade/usdt/SOLUSDT`) && /Open the market page/.test(pn.text), pn && pn.links);
  await click(page, null, tabBtn('chart'));
  sh = await page.eval(SHELL);
  check('back to Chart: the same pro.html still loaded (no reload)', JSON.stringify(sh.tabs) === '["Chart*","Overview","Data","Feed"]' && sh.charts.length === 1 && (await readyCount(page)) === 1, sh.charts);

  // ═════ A3. Toolbar ═════
  step('A3 toolbar');
  await click(page, kf, ivBtn('1'));
  let r = await until(kf, `(() => { const s = ${KS}; return s.period === 'minute1' && s.n >= 100 && s.step === 60000 ? s : null; })()`, 20000);
  check('click 1m → 1-minute bars load', r, r && { n: r.n, step: r.step });
  check('… tvInterval "1" saved', (await stored()).tvInterval === '1');
  await click(page, kf, ivBtn('1S'));
  r = await until(kf, `(() => { const s = ${KS}; return s.period === 'second1' && s.n >= 100 && s.step === 1000 ? s : null; })()`, 25000);
  check('click 1s → 1-second bars load (perpetual)', r, r && { n: r.n, step: r.step, last: r.last && r.last.timestamp });
  if (r) {
    const live = await until(kf, `(() => { const s = ${KS}; return s.last && s.last.timestamp > ${r.last.timestamp} ? s.last : null; })()`, 10000, 500);
    check('… 1s bars advance live', live, live);
  }
  await click(page, kf, barBtn('Chart type'));
  let pop = await kf.eval(POP);
  check('chart-type menu: Candles, Hollow candles, Bars, Line, Area, Baseline, Heikin Ashi', pop && pop.id === 'chartType' && pop.items.map((x) => x.replace(/\*$/, '')).join() === 'Candles,Hollow candles,Bars,Line,Area,Baseline,Heikin Ashi' && pop.items[0].endsWith('*'), pop);
  await click(page, kf, popItem('Heikin Ashi'));
  // The chart type flips at once; the Heikin Ashi bars come with the reload that follows (slow on 1s).
  r = await until(kf, `(() => { const s = ${KS}; if (!(s.view.chartType === 8 && s.prev && s.last && s.n > 100)) return null; const l = window.__tlKline.chart.getDataList(); const a = l[l.length - 3], b = l[l.length - 2]; return Math.abs(b.open - (a.open + a.close) / 2) < 1e-9 ? s : null; })()`, 15000);
  const haOk = !!r;
  check('chart type → Heikin Ashi: HA bars (open = (prev open + prev close) / 2), saved', haOk && (await stored()).tvChartType === 8, r && r.view);
  await click(page, kf, `document.querySelector('.bar .price')`);
  pop = await kf.eval(POP);
  check('"Last Traded Price ▾" lists Last Traded Price / Mark Price', pop && pop.items.join() === 'Last Traded Price*,Mark Price', pop);
  await click(page, kf, popItem('Mark Price'));
  r = await until(kf, `(() => { const s = ${KS}; return s.ticker === '.MSOLUSDT' && s.n > 50 && !s.inds.includes('TL_MARK@candle_pane') ? s : null; })()`, 15000);
  lg = await kf.eval(LEGEND);
  tb = await kf.eval(TOOLBAR);
  check('Last Traded Price → Mark Price: main series = mark klines, legend ".MSOLUSDT · …", mark overlay off, saved', r && tb.price === 'Mark Price' && lg[0].text.startsWith('.MSOLUSDT · ') && !lg.some((x) => x.row === 'mark') && (await stored()).priceSource === 'mark' && r.tags.length === 0, { ticker: r && r.ticker, legend: lg[0] && lg[0].text, price: tb.price });
  check('… 1s disabled on the mark price (chart shows 1m)', r && r.period === 'minute1' && /1s\*?\(off\)/.test(tb.ivs), tb.ivs);
  await click(page, kf, `document.querySelector('.bar .price')`);
  await click(page, kf, popItem('Last Traded Price'));
  r = await until(kf, `(() => { const s = ${KS}; return s.ticker === 'SOLUSDT' && s.inds.includes('TL_MARK@candle_pane') && s.period === 'second1' && s.n > 50 ? s : null; })()`, 15000);
  check('back to Last Traded Price: SOLUSDT + mark overlay back, 1s again', r && (await stored()).priceSource === 'last', r && { ticker: r.ticker, period: r.period, inds: r.inds });
  await click(page, kf, ivBtn('30'));
  await until(kf, `${KS}.period === 'minute30'`, 15000);
  await click(page, kf, barBtn('Display settings'));
  await click(page, kf, popItem('Mark Price'));
  r = await until(kf, `(() => { const s = ${KS}; return !s.inds.includes('TL_MARK@candle_pane') && !s.tags.length ? s : null; })()`, 8000);
  lg = await kf.eval(LEGEND);
  check('Display settings → Mark Price off: line, axis tag and legend row gone; showMark false saved', r && !lg.some((x) => x.row === 'mark') && (await stored()).showMark === false);
  await click(page, kf, popItem('Mark Price'));
  r = await until(kf, `(() => { const s = ${KS}; return s.inds.includes('TL_MARK@candle_pane') && s.tags.length === 1 ? s : null; })()`, 8000);
  lg = await until(kf, `(() => { const l = ${LEGEND}; const m = l.find((x) => x.row === 'mark'); return m && /\\d/.test(m.values[0].v) ? l : null; })()`, 10000);
  check('Display settings → Mark Price on: line + tag + legend value back, showMark true', r && lg && (await stored()).showMark === true);
  await key(page, 'Escape');
  check('popover closes on Escape', !(await kf.eval(`!!document.querySelector('.pop')`)));
  // Indicators: one on the price pane, one in its own pane; legend rows; remove from the legend.
  await click(page, kf, barBtn('Indicators'));
  const indDlg = await kf.eval(`(() => { const d = document.querySelector('.dlg[data-dlg=indicators]'); return d ? [...d.querySelectorAll('.ind-row')].map((r) => r.dataset.name) : null; })()`);
  check('indicators dialog lists the chart library\'s built-ins (price pane + own pane) and ours', indDlg && ['MA', 'EMA', 'BOLL', 'SAR', 'MACD', 'RSI', 'KDJ', 'OBV', 'TL_VWAP', 'TL_ICHIMOKU'].every((n) => indDlg.includes(n)), indDlg && indDlg.length);
  await click(page, kf, `document.querySelector('.dlg[data-dlg=indicators] .ind-row[data-name="MA"]')`);
  await click(page, kf, `document.querySelector('.dlg[data-dlg=indicators] .ind-row[data-name="MACD"]')`);
  await key(page, 'Escape');
  r = await until(kf, `(() => { const s = ${KS}; const l = ${LEGEND}; return s.inds.includes('MA@candle_pane') && s.inds.some((x) => x.startsWith('MACD@')) && s.panes.length === 3 && l.filter((x) => x.row === 'indicator').length === 2 ? { s, l: l.filter((x) => x.row === 'indicator') } : null; })()`, 8000);
  check('MA on the price pane + MACD in a new pane, with legend rows', r, r && { inds: r.s.inds, panes: r.s.panes, rows: r.l.map((x) => x.text + ' ' + x.values.map((v) => v.v).join(' ')) });
  await page.eval(HIDE_PROMOS);
  await shotClip(page, 'kline-03-indicators', '[data-tl-overlay]');
  // Remove MACD with its legend row's ×.
  {
    const x = `document.querySelector('#legend .lg-row[data-name="MACD"] .lg-x')`;
    const pt = await pointOf(page, kf, `document.querySelector('#legend .lg-row[data-name="MACD"]')`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    const shown = await until(kf, `getComputedStyle(${x}).display !== 'none'`, 3000, 100); // shown on hover
    xDiag = { pt, shown, x: await kf.eval(`(() => { const e = ${x}; const b = e.getBoundingClientRect(); const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { b: [b.left, b.top, b.width, b.height], hit: t && ((t.closest('[class]') || t).className + ''), hover: e.parentElement.matches(':hover') }; })()`) };
    await kf.eval(`window.__ev = []; for (const t of ['pointerdown', 'click']) document.addEventListener(t, (e) => window.__ev.push(t + ':' + ((e.target.closest && e.target.closest('[class]')) || e.target).className), true); true`);
    await click(page, kf, x);
    xDiag.ev = await kf.eval(`window.__ev`);
  }
  r = await until(kf, `(() => { const s = ${KS}; return !s.inds.some((x) => x.startsWith('MACD@')) && s.panes.length === 2 ? s : null; })()`, 5000);
  check('legend × removes MACD (its pane goes too)', r, r ? r.inds : Object.assign(xDiag, { now: (await kf.eval(KS)).inds, panes: (await kf.eval(KS)).panes }));
  // Two quick toolbar clicks: the echo of the first save must not undo the second.
  await kf.eval(`(() => { document.querySelector('#intervals .iv[data-code="1"]').click(); setTimeout(() => document.querySelector('#intervals .iv[data-code="15"]').click(), 60); return true; })()`);
  await sleep(3000);
  r = await kf.eval(`(() => ({ period: window.__tlKline.chart.getPeriod(), tb: [...document.querySelectorAll('#intervals .iv.is-active')].map((b) => b.textContent).join() }))()`);
  check('quick 1m → 15m clicks end on 15m (chart, toolbar and storage)', r.period.type === 'minute' && r.period.span === 15 && r.tb === '15m' && (await stored()).tvInterval === '15', r);
  await click(page, kf, ivBtn('5'));
  await sleep(1000);
  await pset({ tvInterval: '30' });
  await page.send('Page.bringToFront');
  await sleep(3500);
  r = await kf.eval(`(() => ({ period: window.__tlKline.chart.getPeriod(), tb: [...document.querySelectorAll('#intervals .iv.is-active')].map((b) => b.textContent).join() }))()`);
  check('toolbar 5m then popup 30m 1 s later → chart ends on 30m', r.period.span === 30 && r.tb === '30m' && (await stored()).tvInterval === '30', r);
  // ▾ more intervals: pick 2h; pin/unpin via Edit.
  await click(page, kf, `document.querySelector('.bar .more')`);
  pop = await kf.eval(POP);
  check('▾ lists all 14 intervals', pop && pop.id === 'intervals' && pop.items.length === 14, pop && pop.items);
  await click(page, kf, `document.querySelector('.pop .chip[data-code="120"]')`);
  r = await until(kf, `(() => { const s = ${KS}; return s.period === 'hour2' && s.step === 7200e3 ? s : null; })()`, 15000);
  tb = await kf.eval(TOOLBAR);
  check('… 2h from the menu: 2-hour bars, shown active in the row', r && /2h\*/.test(tb.ivs) && (await stored()).tvInterval === '120', tb.ivs);

  // Drawing a trend line with the mouse (crosshair → trend line → two clicks on the chart).
  await click(page, kf, ivBtn('15'));
  await until(kf, `${KS}.period === 'minute15'`, 15000);
  await sleep(1500);
  const paneBox = await kf.eval(`(() => { const c = window.__tlKline.chart; const root = document.getElementById('chart').getBoundingClientRect(); const b = c.getSize('candle_pane', 'main'); return { x: root.left + b.left, y: root.top + b.top, w: b.width, h: b.height }; })()`);
  const fo2 = await frameOffset(page);
  const P = (fx, fy) => ({ x: fo2.x + paneBox.x + paneBox.w * fx, y: fo2.y + paneBox.y + paneBox.h * fy });
  await click(page, kf, sideBtn('lines'));
  tb = await kf.eval(TOOLBAR);
  const drawingActive = tb.side.includes('lines*');
  const a1 = P(0.3, 0.35), a2 = P(0.6, 0.6);
  await mouse(page, a1.x, a1.y);
  await sleep(150);
  for (let i = 1; i <= 5; i++) await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a1.x + ((a2.x - a1.x) * i) / 5, y: a1.y + ((a2.y - a1.y) * i) / 5 });
  await mouse(page, a2.x, a2.y);
  await sleep(300);
  r = await until(kf, `(() => { const s = ${KS}; return s.overlays.length === 1 && s.overlays[0].step === -1 ? s : null; })()`, 5000);
  check('trend line tool: active while drawing, two clicks draw a segment, tool returns to crosshair', drawingActive && r && r.overlays[0].name === 'segment' && r.overlays[0].points === 2 && r.tool === 'cursor', { drawingActive, overlays: r && r.overlays, tool: r && r.tool });
  let lay = await until(popup, `chrome.storage.local.get('tl_kline_layouts_v1').then((g) => { const e = (g.tl_kline_layouts_v1 || {})['linear:SOLUSDT']; return e && e.data.drawings.length === 1 ? e : null; })`, 5000);
  check('drawing saved to chrome.storage.local (tl_kline_layouts_v1 linear:SOLUSDT) with the MA indicator', lay && lay.data.drawings[0].name === 'segment' && lay.data.drawings[0].points.length === 2 && lay.data.indicators.some((i) => i.name === 'MA'), lay && lay.data);
  // Magnet: weak (white square), strong from its ▸ menu, then off.
  await click(page, kf, sideBtn('magnet'));
  r = await kf.eval(KS);
  tb = await kf.eval(TOOLBAR);
  await moveAway(page);
  await sleep(300);
  const mBox = await kf.eval(`(() => { const g = document.querySelector('#side .tool[data-tool="magnet"] .glyph').getBoundingClientRect(); return [g.left, g.top, g.right, g.bottom]; })()`);
  const { data: png2 } = await page.send('Page.captureScreenshot', { format: 'png' });
  const img2 = decodePng(Buffer.from(png2, 'base64'));
  const whites = countColor(img2, '#ffffff', [fo2.x + mBox[0], fo2.y + mBox[1], fo2.x + mBox[2], fo2.y + mBox[3]], 3);
  const glyphStyle = await kf.eval(`(() => { const g = document.querySelector('#side .tool[data-tool="magnet"] .glyph'); const cs = getComputedStyle(g); return { w: g.offsetWidth, h: g.offsetHeight, r: cs.borderRadius, bg: cs.backgroundColor, fg: cs.color }; })()`);
  check('magnet on: weak magnet on new and existing drawings; selected = white 30×30 r4 square, #101014 icon', r.magnet === 'weak_magnet' && r.overlays.every((o) => o.mode === 'weak_magnet') && tb.side.includes('magnet+') && glyphStyle.w === 30 && glyphStyle.h === 30 && glyphStyle.r === '4px' && glyphStyle.bg === 'rgb(255, 255, 255)' && glyphStyle.fg === 'rgb(16, 16, 20)' && whites > 500, { magnet: r.magnet, glyphStyle, whites });
  {
    const pt = await pointOf(page, kf, `document.querySelector('#side .tool[data-tool="magnet"]')`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    await sleep(200);
    await click(page, kf, `document.querySelector('#side .tool[data-tool="magnet"] .arrow')`);
    await click(page, kf, popItem('Strong magnet'));
  }
  r = await kf.eval(KS);
  const strong = r.magnet === 'strong_magnet';
  await click(page, kf, sideBtn('magnet'));
  r = await kf.eval(KS);
  check('magnet ▸ menu → strong magnet; click again → off', strong && r.magnet === 'normal' && r.overlays.every((o) => o.mode === 'normal'), { strong, now: r.magnet });
  await click(page, kf, sideBtn('lock'));
  const locked = (await kf.eval(KS)).overlays.every((o) => o.lock);
  await click(page, kf, sideBtn('hide'));
  const hidden = (await kf.eval(KS)).overlays.every((o) => !o.visible);
  await click(page, kf, sideBtn('hide'));
  await click(page, kf, sideBtn('lock'));
  r = await kf.eval(KS);
  check('lock all / hide all toggle every drawing (and back)', locked && hidden && r.overlays.every((o) => o.visible && !o.lock), { locked, hidden });
  // % / log / auto
  await click(page, kf, bottomBtn('[data-scale=percentage]'));
  r = await until(kf, `(() => { const s = ${KS}; return s.axis === 'percentage' ? s : null; })()`, 5000);
  const pctTicks = await kf.eval(`window.__tlKline.chart.getYAxes({ paneId: 'candle_pane' })[0].getTicks().map((t) => t.text)`);
  tb = await kf.eval(TOOLBAR);
  check('% → percentage price scale (ticks in %), % active', r && pctTicks.length > 2 && pctTicks.every((t) => /%$/.test(t)) && tb.bottom.includes('%*'), pctTicks);
  await click(page, kf, bottomBtn('[data-scale=logarithm]'));
  r = await until(kf, `(() => { const s = ${KS}; return s.axis === 'logarithm' ? s : null; })()`, 5000);
  tb = await kf.eval(TOOLBAR);
  check('log → logarithmic scale, % off, log active', r && tb.bottom.includes('log*') && tb.bottom.includes('%'), tb.bottom);
  await click(page, kf, bottomBtn('[data-scale=logarithm]'));
  r = await until(kf, `(() => { const s = ${KS}; return s.axis === 'normal' ? s : null; })()`, 5000);
  check('log again → normal scale; auto still on', r && r.auto === true, r && { axis: r.axis, auto: r.auto });
  // Drag the price axis (manual scale) → "auto" turns off; clicking it restores auto-scale.
  {
    const ax = await kf.eval(`(() => { const c = window.__tlKline.chart; const root = document.getElementById('chart').getBoundingClientRect(); const b = c.getSize('candle_pane', 'yAxis'); return { x: root.left + b.left + b.width / 2, y: root.top + b.top + b.height / 2 }; })()`);
    const x = fo2.x + ax.x, y = fo2.y + ax.y;
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 6; i++) await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: y + i * 10, button: 'left', buttons: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y: y + 60, button: 'left', clickCount: 1 });
    await sleep(400);
  }
  const manual = await kf.eval(KS);
  tb = await kf.eval(TOOLBAR);
  const autoOff = manual.auto === false && tb.bottom.includes('auto');
  await click(page, kf, bottomBtn('[data-scale=auto]'));
  r = await kf.eval(KS);
  tb = await kf.eval(TOOLBAR);
  check('dragging the price axis turns "auto" off; clicking auto restores auto-scale', autoOff && r.auto === true && tb.bottom.includes('auto*'), { dragged: manual.auto, after: r.auto });
  // Range button 1D → 1m bars, about a day visible.
  await click(page, kf, `document.querySelector('#bottom .rb[data-range="1D"]')`);
  r = await until(kf, `(() => { const s = ${KS}; if (s.period !== 'minute1') return null; const v = window.__tlKline.chart.getVisibleRange(); return v.to - v.from > 600 ? { s, v } : null; })()`, 20000);
  check('1D range button → 1-minute bars, zoomed out to show ~a day (>600 bars visible)', r, r && { period: r.s.period, n: r.s.n, visible: r.v.to - r.v.from });
  await click(page, kf, ivBtn('15'));
  await until(kf, `${KS}.period === 'minute15'`, 15000);

  // Persistence across reload: 15m, Heikin Ashi, mark overlay off, drawing, MA, log scale.
  await click(page, kf, barBtn('Display settings'));
  await click(page, kf, popItem('Mark Price'));
  await key(page, 'Escape');
  await click(page, kf, bottomBtn('[data-scale=logarithm]'));
  await until(kf, `(() => { const s = ${KS}; return !s.inds.includes('TL_MARK@candle_pane') && s.axis === 'logarithm'; })()`, 8000);
  await sleep(1200); // layout save (400 ms debounce)
  const readyBefore = await readyCount(page);
  await page.send('Page.reload', {});
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  kf = await kframe('SOLUSDT');
  r = await until(kf, `(() => { const s = ${KS}; return s && s.n > 50 && s.overlays.length === 1 && s.inds.includes('MA@candle_pane') ? s : null; })()`, 30000);
  if (!r) r = await kf.eval(KS);
  tb = await kf.eval(TOOLBAR);
  check('after reload: 15m, Heikin Ashi, no mark overlay (settings persisted)', r && r.period === 'minute15' && r.view.chartType === 8 && !r.inds.includes('TL_MARK@candle_pane') && /15m\*/.test(tb.ivs), { period: r && r.period, view: r && r.view });
  check('after reload: the trend line, the MA indicator and the log scale are restored (per symbol)', r && r.overlays.length === 1 && r.overlays[0].name === 'segment' && r.overlays[0].points === 2 && r.inds.includes('MA@candle_pane') && r.axis === 'logarithm', r && { overlays: r.overlays, inds: r.inds, axis: r.axis });
  await until(page, `(window.__readyLog || []).length >= 1`, 10000);
  await sleep(1500);
  const readyAfter = await page.eval(`window.__readyLog`);
  check('… one fresh pro.html load after the reload', readyBefore === 1 && readyAfter.length === 1, { readyBefore, readyAfter });
  // Clean up: remove all drawings (saved), MA, log; settings back.
  await click(page, kf, sideBtn('remove'));
  await click(page, kf, `[...document.querySelectorAll('.pop .item')].find((b) => /^Remove \\d+ drawing/.test(b.textContent))`);
  r = await kf.eval(KS);
  await sleep(1000);
  lay = await layoutOf('linear:SOLUSDT');
  check('remove all drawings → none left, saved', r.overlays.length === 0 && lay && lay.data.drawings.length === 0, lay && lay.data);
  await kf.eval(`(() => { window.__tlKline.chart.removeIndicator({ name: 'MA' }); return true; })()`);
  await page.eval(HIDE_PROMOS);
  for (let i = 0; i < 3 && (await kf.eval(KS)).axis !== 'normal'; i++) {
    const pt = await pointOf(page, kf, bottomBtn('[data-scale=logarithm]'));
    const under = await page.eval(`(() => { const e = document.elementFromPoint(${pt.x}, ${pt.y}); return e ? e.tagName + '.' + String(e.className).slice(0, 60) + (e.matches('iframe[data-tl-chart]') ? ' (our frame)' : '') : null; })()`);
    await click(page, kf, bottomBtn('[data-scale=logarithm]'));
    await sleep(300);
    if ((await kf.eval(KS)).axis !== 'normal') console.log('note: log click did not take; under the pointer:', under);
  }
  await pset({ tvInterval: '30', tvChartType: 1, showMark: true, priceSource: 'last' });
  await page.send('Page.bringToFront');
  r = await until(kf, `(() => { const s = ${KS}; return s.period === 'minute30' && s.view.chartType === 1 && s.inds.includes('TL_MARK@candle_pane') ? s : null; })()`, 15000);
  check('popup settings apply live (30m, candles, mark overlay on)', r, r && { period: r.period, view: r.view });
  // Screenshot (PNG download) and fullscreen.
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS, eventsEnabled: true });
  downloads.length = 0;
  await click(page, kf, barBtn('Screenshot'));
  r = await (async () => { const t1 = Date.now(); while (Date.now() - t1 < 10000 && !downloads.length) await sleep(250); return downloads[0]; })();
  let pngOk = false;
  if (r) {
    await sleep(1500);
    try {
      const f = readFileSync(join(DOWNLOADS, r));
      const im = decodePng(f);
      pngOk = im.w > 400 && im.h > 300 && countColor(im, '#101014', [0, 0, im.w, im.h]) > im.w * im.h * 0.2;
    } catch (e) { pngOk = String(e); }
  }
  check('Screenshot → downloads SOLUSDT-<UTC>.png (a real chart image)', /^SOLUSDT-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\.png$/.test(r || '') && pngOk === true, { file: r, pngOk });
  await click(page, kf, barBtn('Fullscreen'));
  r = await until(page, `!!document.fullscreenElement && document.fullscreenElement.matches('iframe[data-tl-chart]')`, 5000);
  await sleep(500);
  const fsLabel = await kf.eval(`document.querySelector('.bar .btn[aria-label="Fullscreen"]').title`);
  // Headless Chrome does not hit-test synthetic clicks into a fullscreen frame: press the button from inside.
  await kf.eval(`document.querySelector('.bar .btn[aria-label="Fullscreen"]').click(); true`);
  const fsOff = await until(page, `!document.fullscreenElement`, 5000);
  check('Fullscreen → the chart goes fullscreen and back', r && fsOff && fsLabel === 'Exit fullscreen', { r, fsOff, fsLabel });
  await moveAway(page);
  await sleep(1500);
  await shotClip(page, 'kline-03-toolbar-reset', '[data-tl-overlay]');

  // ═════ A9. Templates, bar replay, custom formulas, chart settings ═════
  step('A9 templates');
  // Headless Chrome maps synthetic input ~100 px off after a frame left fullscreen: start from a fresh load.
  await page.send('Page.reload', {});
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  kf = await kframe('SOLUSDT');
  await until(kf, `${KS}.n > 100`, 30000);
  await sleep(1500);
  await page.eval(HIDE_PROMOS);
  // Opens a toolbar popover and waits for it (one retry: a click can be lost right after a reload).
  const openPopOf = async (label, id) => {
    for (let i = 0; i < 2; i++) {
      if (!(await kf.eval(`(document.querySelector('.pop') || {}).dataset?.pop === ${JSON.stringify(id)}`))) await click(page, kf, barBtn(label));
      if (await until(kf, `(document.querySelector('.pop') || {}).dataset?.pop === ${JSON.stringify(id)}`, 2000, 100)) return true;
      console.log(`note: the ${label} popover did not open; clicking again`);
    }
    return false;
  };
  const dlgBtn = (text) => `[...document.querySelectorAll('.dlg .dbtn')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
  const setVal = (sel, v, ev = 'input') => kf.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event(${JSON.stringify(ev)}, { bubbles: true })); return e.value; })()`);
  const tplList = () => popup.eval(`chrome.storage.local.get('tl_kline_templates_v1').then((g) => Object.values(g.tl_kline_templates_v1 || {}).map((t) => ({ name: t.name, data: t.data })))`);
  await openPopOf('Templates', 'templates');
  pop = await kf.eval(POP);
  await page.eval(HIDE_PROMOS);
  await shotClip(page, 'kline-feat-templates', '[data-tl-overlay]');
  check('Templates popover: "Save template…", my templates, 4 starters', pop && pop.id === 'templates' && pop.items[0] === 'Save template…' && ['Default', 'Trend: EMA 20/50/200 + MACD', 'Momentum: RSI 14 + KDJ', 'Bollinger Bands 20 2'].every((n) => pop.items.includes(n)), pop);
  await key(page, 'Escape');
  // State to save: EMA, hollow candles, percent scale, a formula on the price pane.
  await click(page, kf, barBtn('Indicators'));
  await click(page, kf, `document.querySelector('.dlg[data-dlg=indicators] .ind-row[data-name="EMA"]')`);
  await key(page, 'Escape');
  await openPopOf('Chart type', 'chartType');
  await click(page, kf, popItem('Hollow candles'));
  await click(page, kf, bottomBtn('[data-scale=percentage]'));
  await openPopOf('Templates', 'templates');
  await click(page, kf, popItem('Save template…'));
  check('"Save template…" opens our own name dialog (no window.prompt)', await kf.eval(`!!document.querySelector('.dlg[data-dlg=name] input')`));
  await setVal('.dlg input', 'E2E setup');
  await click(page, kf, dlgBtn('Save'));
  let tl = await until(popup, `chrome.storage.local.get('tl_kline_templates_v1').then((g) => { const l = Object.values(g.tl_kline_templates_v1 || {}); return l.length === 1 ? l : null; })`, 5000);
  const td = tl && tl[0].data;
  check('template saved to chrome.storage.local: EMA (with params), hollow candles, percent scale, chart settings', td && tl[0].name === 'E2E setup' && td.indicators.some((i) => i.name === 'EMA' && i.calcParams.length) && td.chartType === 9 && td.scale === 'percentage' && td.chart && td.chart.timezone === 'UTC', td);
  // Change everything, then apply the template.
  await kf.eval(`(() => { window.__tlKline.chart.removeIndicator({ name: 'EMA' }); return true; })()`);
  await openPopOf('Chart type', 'chartType');
  await click(page, kf, popItem('Candles'));
  await click(page, kf, bottomBtn('[data-scale=percentage]'));
  r = await until(kf, `(() => { const s = ${KS}; return s.view.chartType === 1 && s.axis === 'normal' && !s.inds.some((x) => x.startsWith('EMA@')) ? s : null; })()`, 5000);
  const changed = !!r;
  await openPopOf('Templates', 'templates');
  await click(page, kf, `[...document.querySelectorAll('.pop .trow .item')].find((b) => b.textContent === 'E2E setup')`);
  r = await until(kf, `(() => { const s = ${KS}; return s.view.chartType === 9 && s.axis === 'percentage' && s.inds.includes('EMA@candle_pane') ? s : null; })()`, 8000);
  check('change chart, then apply "E2E setup" → EMA, hollow candles and percent scale restored', changed && r && (await stored()).tvChartType === 9, r && { type: r.view.chartType, axis: r.axis, inds: r.inds });
  // Rename and delete.
  await openPopOf('Templates', 'templates');
  await click(page, kf, `document.querySelector('.pop .trow[data-template="E2E setup"] .ticon[title=Rename]')`);
  await setVal('.dlg input', 'E2E renamed');
  await click(page, kf, dlgBtn('Save'));
  tl = await until(popup, `chrome.storage.local.get('tl_kline_templates_v1').then((g) => { const l = Object.values(g.tl_kline_templates_v1 || {}); return l.length === 1 && l[0].name === 'E2E renamed' ? l : null; })`, 5000);
  await openPopOf('Templates', 'templates');
  await click(page, kf, `document.querySelector('.pop .trow[data-template="E2E renamed"] .ticon[title=Delete]')`);
  const tl2 = await until(popup, `chrome.storage.local.get('tl_kline_templates_v1').then((g) => Object.keys(g.tl_kline_templates_v1 || {}).length === 0)`, 5000);
  check('rename (own dialog) and delete a template', tl && tl2);
  await key(page, 'Escape');
  await openPopOf('Templates', 'templates');
  await click(page, kf, popItem('Trend: EMA 20/50/200 + MACD'));
  r = await until(kf, `(() => { const s = ${KS}; const e = window.__tlKline.chart.getIndicators({ name: 'EMA' })[0]; return s.inds.some((x) => x.startsWith('MACD@')) && e && e.calcParams.join() === '20,50,200' ? s : null; })()`, 8000);
  check('starter "Trend" → EMA 20/50/200 + MACD', r, r && r.inds);
  await openPopOf('Templates', 'templates');
  await click(page, kf, popItem('Default'));
  r = await until(kf, `(() => { const s = ${KS}; return s.view.chartType === 1 && s.axis === 'normal' && s.inds.join() === 'TL_TAG@candle_pane,TL_MARK@candle_pane,TL_VOL@tl_volume' ? s : null; })()`, 8000);
  check('the default starter → plain candles, no indicators, mark line, regular scale', r, r ? r.inds : (await kf.eval(KS)).inds);

  step('A9 replay');
  await until(kf, `${KS}.n >= 400`, 15000);
  const live0 = await kf.eval(KS);
  await click(page, kf, barBtn('Bar replay'));
  const pickBar = await kf.eval(`(() => { const r = document.getElementById('replay'); return r ? r.textContent : null; })()`);
  // Click a bar about 60 % across the price pane.
  {
    const pb = await kf.eval(`(() => { const c = window.__tlKline.chart; const root = document.getElementById('chart').getBoundingClientRect(); const b = c.getSize('candle_pane', 'main'); return { x: root.left + b.left + b.width * 0.6, y: root.top + b.top + b.height * 0.5 }; })()`);
    const fo4 = await frameOffset(page);
    await mouse(page, fo4.x + pb.x, fo4.y + pb.y);
    await sleep(800);
  }
  let rp = await until(kf, `(() => { const s = ${KS}; return window.__tlKline.replay.phase === 'on' && s.n > 10 ? s : null; })()`, 8000);
  check('replay: pick mode bar, then a click on a bar starts it — later bars hidden', /Click a bar/.test(pickBar || '') && rp && rp.n < live0.n && rp.last.timestamp < live0.last.timestamp && (await kf.eval(TOOLBAR)).icons.includes('Bar replay'), { pickBar, n: rp && rp.n, live: live0.n });
  await page.eval(HIDE_PROMOS);
  await moveAway(page);
  await shotClip(page, 'kline-feat-replay', '[data-tl-overlay]');
  await click(page, kf, `document.querySelector('#replay .rp-step')`);
  let rp2 = await kf.eval(KS);
  const full = await kf.eval(`window.__tlKline.replay.full.map((b) => b.time)`);
  check('step forward → exactly one more bar (the next one)', rp2.n === rp.n + 1 && rp2.last.timestamp === full[full.indexOf(rp.last.timestamp) + 1], { before: rp.n, after: rp2.n });
  lg = await kf.eval(LEGEND);
  check('legend and indicators follow the replayed bar ("Replay" row, OHLC of the replayed bar, volume pane)', lg.some((x) => x.row === 'replay') && lg.find((x) => x.row === 'main').values[3].v === rp2.last.close.toFixed(3) && (await kf.eval(`(() => { const v = window.__tlKline.chart.getIndicators({ name: 'TL_VOL' })[0]; return v.result.length === window.__tlKline.chart.getDataList().length; })()`)), lg.map((x) => x.text));
  for (let i = 0; i < 4 && (await kf.eval(`window.__tlKline.replay.speed`)) !== 10; i++) await click(page, kf, `document.querySelector('#replay .rp-speed')`);
  const speed = await kf.eval(`window.__tlKline.replay.speed`);
  await click(page, kf, `document.querySelector('#replay .rp-play')`);
  await sleep(1600);
  await click(page, kf, `document.querySelector('#replay .rp-play')`);
  const rp3 = await kf.eval(KS);
  check('speed → 10×, play ~1.5 s → ≥ 8 bars, pause', speed === 10 && rp3.n - rp2.n >= 8 && !(await kf.eval(`window.__tlKline.replay.timer`)), { speed, played: rp3.n - rp2.n });
  await sleep(4000);
  const rp4 = await kf.eval(KS);
  check('live bars suspended during replay (paused chart does not change)', JSON.stringify(rp4.last) === JSON.stringify(rp3.last) && rp4.n === rp3.n);
  await click(page, kf, `document.querySelector('#replay .rp-exit')`);
  r = await until(kf, `(() => { const s = ${KS}; return window.__tlKline.replay.phase === 'off' && s.n >= 400 && s.last.timestamp >= ${live0.last.timestamp} && !document.getElementById('replay') ? s : null; })()`, 15000);
  const exitN = r;
  let liveAgain = null;
  if (r) {
    const t1 = Date.now();
    while (Date.now() - t1 < 25000) {
      await sleep(1000);
      const s = await kf.eval(KS);
      if (JSON.stringify(s.last) !== JSON.stringify(r.last)) { liveAgain = s.last; break; }
    }
  }
  check('exit replay → all bars back and live updates resume', exitN && exitN.last.timestamp >= live0.last.timestamp && liveAgain, { n: exitN && exitN.n, liveAgain });

  // ═════ Go to date: the dialog, near / far jumps, paging toward now, back to live ═════
  step('Go to date (G1–G20)');
  {
    const KL = 'window.__tlKline';
    const H = 3600e3;
    const GD = `document.querySelector('.dlg[data-dlg="goto"]')`;
    const gotoBtn = `document.querySelector('#bottom [aria-label="Go to date"]')`;
    const latestBtn = `document.querySelector('[aria-label="Scroll to the latest bar"]')`;
    const J = () => kf.eval(`${KL}.jump()`);
    const SER = () => kf.eval(`${KL}.series()`);
    const frameNow = () => kf.eval(`Date.now()`);
    // Date / time inputs' values for ms in the chart's timezone.
    const fieldsOf = (ms, sec = false) => kf.eval(`(() => { const z = ${KL}.cs().timezone; const tz = z === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : z; const p = {};
      for (const x of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(${ms})) p[x.type] = x.value;
      return { date: p.year + '-' + p.month + '-' + p.day, time: p.hour + ':' + p.minute + (${sec} ? ':' + p.second : '') }; })()`);
    const setGoto = (fields) => kf.eval(`(() => { const d = ${GD}; if (!d) return null; for (const [n, v] of Object.entries(${JSON.stringify(fields)})) { const e = d.querySelector('input[name="' + n + '"]'); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
    const pos = (t) => kf.eval(`(() => { const c = ${KL}.chart; const l = c.getDataList(); let idx = -1; for (let i = 0; i < l.length; i++) if (l[i].timestamp === ${t}) { idx = i; break; }
      const w = c.getSize('candle_pane', 'main').width; const space = c.getBarSpace().bar; const vr = c.getVisibleRange();
      return { idx, x: idx >= 0 ? c.convertToPixel({ dataIndex: idx }, { paneId: 'candle_pane' }).x : null, w, space, n: l.length, from: vr.from, to: vr.to, realTo: vr.realTo }; })()`);
    const centred = (p, k = 2) => !!p && p.idx >= 0 && Math.abs(p.x - p.w / 2) <= k * p.space + 2;
    const settled = (extra = 'true') => until(kf, `(() => { const j = ${KL}.jump(); return !j.loading && !j.next && ${KL}.series().n > 50 && (${extra}) ? j : null; })()`, 30000);
    // After an interval switch: the new interval's bars are in. the chart library's period changes at once and its
    // data list keeps the old interval's bars until the load answers; our series is emptied when it starts.
    // A timeout is reported as such (null is returned), so the steps after it do not fail as Go-to bugs.
    const onPeriod = async (period, extra = 'true') => {
      const r = await until(kf, `(() => { const s = ${KS}; return s.period === '${period}' && ${KL}.series().n > 100 && !${KL}.jump().loading && (${extra}); })()`, 25000);
      if (!r) check(`${period} bars loaded after the interval switch (25 s)`, false, { ser: await SER(), j: await J(), state: await kf.eval(`(() => { const s = document.getElementById('state'); return s && !s.hidden ? s.textContent : null; })()`) });
      return r;
    };
    const VIEW = `(() => { const c = ${KL}.chart; const v = c.getVisibleRange(); return { n: c.getDataList().length, realTo: v.realTo, from: v.from, to: v.to, bar: c.getBarSpace().bar }; })()`;
    const openDlg = async (how = 'click') => {
      if (how === 'click') await click(page, kf, gotoBtn);
      else await key(page, 'g', 'KeyG', 71, 1);
      return until(kf, `(() => { const d = ${GD}; return d && document.activeElement && document.activeElement.closest('.dlg') ? true : null; })()`, 5000);
    };
    // The dialog remembers its last tab: pick the one the fields belong to.
    const go = async (fields, tab = 'fromDate' in fields ? 'range' : 'date') => {
      await openDlg();
      await click(page, kf, `${GD}.querySelector('.dtab[data-tab=${tab}]')`);
      await setGoto(fields);
      await key(page, 'Enter', 'Enter', 13);
    };
    const noteText = () => kf.eval(`(() => { const n = document.getElementById('note'); return n && !n.hidden ? n.textContent : null; })()`);
    const hideNote = () => kf.eval(`(() => { const n = document.getElementById('note'); if (n) n.hidden = true; return true; })()`);
    const stateText = () => kf.eval(`(() => { const s = document.getElementById('state'); return s && !s.hidden ? s.textContent : null; })()`);
    // feed.bars slowed down or failing (restoreBars puts it back; calls already delayed still complete); the
    // failures' warnings are expected.
    const delayBars = (ms) => kf.eval(`(() => { const f = ${KL}.feed; if (!window.__gotoBars) window.__gotoBars = f.bars; const o = window.__gotoBars; f.bars = (a) => new Promise((r) => setTimeout(r, ${ms})).then(() => o(a)); return true; })()`);
    const failBars = () => kf.eval(`(() => { const f = ${KL}.feed; if (!window.__gotoBars) window.__gotoBars = f.bars; f.bars = () => new Promise((_, rej) => setTimeout(() => rej(new Error('test: market unreachable')), 300)); return true; })()`);
    const restoreBars = () => kf.eval(`(() => { const f = ${KL}.feed; if (window.__gotoBars) f.bars = window.__gotoBars; delete window.__gotoBars; return true; })()`);
    const errsSince = (i) => {
      for (const l of logs.slice(i)) if (l.ours && /test: market unreachable/.test(l.text)) l.expected = true;
      return logs.slice(i).filter((l) => l.ours && !l.expected).map((l) => l.text.slice(0, 240));
    };
    await until(kf, `${KS}.n >= 400`, 15000);
    await key(page, 'Escape');
    await moveAway(page);

    // G1. The bottom bar's calendar button opens "Go to" on the Date tab, focused, with the last bar's time.
    await openDlg('click');
    const d1 = await kf.eval(`(() => { const d = ${GD}; if (!d) return null; const tab = d.querySelector('.dtab[aria-selected="true"]'); const a = document.activeElement;
      return { title: d.querySelector('.dlg-title').textContent, tabs: [...d.querySelectorAll('.dtab')].map((t) => t.textContent), tab: tab && tab.dataset.tab, focus: a && a.name, date: d.querySelector('input[name=date]').value,
        time: d.querySelector('input[name=time]').value, hints: [...d.querySelectorAll('.dlg-body > .fld-h')].map((e) => e.textContent), btns: [...d.querySelectorAll('.dbtn')].map((b) => b.textContent),
        rangeHidden: d.querySelector('.dpane[data-tab=range]').hidden, btnTitle: document.querySelector('#bottom [aria-label="Go to date"]').title }; })()`);
    const ser1 = await SER();
    const last1 = await fieldsOf(ser1.last);
    await page.eval(HIDE_PROMOS);
    await shotClip(page, 'kline-goto-dialog', '[data-tl-overlay]');
    check('G1 calendar button → "Go to" dialog: Date* / Custom range tabs, focus in the date, the last bar\'s date and HH:MM (chart tz), Cancel / Go to', d1 && d1.title === 'Go to' && d1.tabs.join() === 'Date,Custom range' && d1.tab === 'date' && d1.focus === 'date' && d1.date === last1.date && d1.time === last1.time && d1.hints.join('|') === 'Times are in UTC' && d1.btns.join() === 'Cancel,Go to' && d1.rangeHidden && /^Go to date \((⌥|Alt\+)G\)$/.test(d1.btnTitle), { d1, last1 });
    await key(page, 'Escape');
    check('G1 Esc closes it', !(await kf.eval(`!!${GD}`)));

    // G2. Alt+G (by key code), once; the Keyboard help lists it.
    await openDlg('key');
    const n2 = await kf.eval(`document.querySelectorAll('.dlg').length`);
    const v2 = await kf.eval(`${GD} && ${GD}.querySelector('input[name=date]').value`);
    await key(page, 'g', 'KeyG', 71, 1);
    const n2b = await kf.eval(`({ dlgs: document.querySelectorAll('.dlg').length, date: ${GD} && ${GD}.querySelector('input[name=date]').value, focus: document.activeElement && document.activeElement.name })`);
    check('G2 Alt+G opens it; Alt+G again (focus in its input) opens no second dialog and changes nothing', n2 === 1 && n2b.dlgs === 1 && n2b.date === v2 && n2b.focus === 'date', { n2, n2b });
    await key(page, 'Escape');
    await click(page, kf, sideBtn('remove'));
    const help = await kf.eval(`[...document.querySelectorAll('.pop .help-row')].map((r) => [...r.children].map((c) => c.textContent))`);
    await key(page, 'Escape');
    const ri = help.findIndex((r) => /^(⌥|Alt\+)R$/.test(r[0]));
    check('G2 Keyboard help: "⌥G / Alt+G — go to a date" right after Alt+R', ri >= 0 && help[ri + 1] && /^(⌥|Alt\+)G$/.test(help[ri + 1][0]) && help[ri + 1][1] === 'go to a date', help);

    // G3. 1h, 3000 h back: within MAX_BARS of now → more of the live series, target centred.
    await pset({ tvInterval: '60' });
    await onPeriod('hour1');
    await sleep(800);
    // A horizontal line, to see that Go to never touches drawings.
    const fo = await frameOffset(page);
    const pb = await kf.eval(`(() => { const c = ${KL}.chart; const root = document.getElementById('chart').getBoundingClientRect(); const b = c.getSize('candle_pane', 'main'); return { x: root.left + b.left + b.width * 0.3, y: root.top + b.top + b.height * 0.35 }; })()`);
    await key(page, 'h', 'KeyH', 72, 1);
    await mouse(page, fo.x + pb.x, fo.y + pb.y);
    await sleep(300);
    await key(page, 'Escape');
    await key(page, 'Escape');
    const drawBefore = await kf.eval(`${KL}.drawings()`);
    const hline = drawBefore.find((d) => d.name === 'horizontalStraightLine');
    await sleep(1500); // the layout save settles
    const layoutBefore = await popup.eval(`chrome.storage.local.get('tl_kline_layouts_v1').then((g) => g.tl_kline_layouts_v1 || null)`);
    const storedBefore = await stored();
    const space3 = (await kf.eval(VIEW)).bar;
    const s3 = await SER();
    const T3 = s3.last - 3000 * H;
    await go(await fieldsOf(T3));
    const j3 = await settled(`${KL}.series().n >= 3001`);
    await sleep(500);
    const p3 = await pos(T3);
    const lbl3 = await kf.eval(`${KL}.axisLabels().map((l) => l.id)`);
    const g3 = { j: await J(), ser: await SER(), p3, lbl3, space: (await kf.eval(VIEW)).bar, toLatest: await kf.eval(`${KL}.toLatest()`), clock: await kf.eval(`${KL}.clock()`) };
    await moveAway(page);
    await shotClip(page, 'kline-goto-1h-near', '[data-tl-overlay]');
    check('G3 1h, last bar − 3000 h: live series extended (≥ 3001 bars, not a past window), the target bar centred, bar spacing kept', !!hline && j3 && g3.j.past === false && g3.ser.n >= 3001 && centred(p3) && Math.abs(g3.space - space3) < 1e-9, Object.assign({ T3, space3 }, g3));
    check('G3 … last-price label and countdown still there, the floating "Scroll to the latest bar" shown', lbl3.includes('last') && g3.clock.shown && g3.toLatest, { lbl3, clock: g3.clock, toLatest: g3.toLatest });

    // G4. 12000 h back: a window of ±1000 bars in the past.
    const T4 = s3.last - 12000 * H;
    await go(await fieldsOf(T4));
    const j4 = await settled(`${KL}.jump().past`);
    await sleep(800);
    const p4 = await pos(T4);
    const g4 = { j: await J(), ser: await SER(), lbl: await kf.eval(`${KL}.axisLabels().map((l) => l.id)`), clock: await kf.eval(`${KL}.clock()`), toLatest: await kf.eval(`${KL}.toLatest()`),
      lastLine: await kf.eval(`${KL}.chart.getStyles().candle.priceMark.last.line.show`), busy: await kf.eval(`document.querySelector('#bottom [aria-label="Go to date"]').classList.contains('is-busy')`) };
    await moveAway(page);
    await shotClip(page, 'kline-goto-1h-far', '[data-tl-overlay]');
    check('G4 last bar − 12000 h: a past window (1500…2100 bars), the target centred', j4 && g4.j.past === true && g4.ser.n >= 1500 && g4.ser.n <= 2100 && centred(p4) && g4.ser.first < T4 && g4.ser.last > T4, Object.assign({ T4, p4 }, g4));
    check('G4 … no last-price label / line, no countdown, mark tag not moved there; floating button shown, Go-to button not busy', !g4.lbl.includes('last') && !g4.lbl.includes('mark') && !g4.clock.shown && g4.lastLine === false && g4.toLatest && !g4.busy, g4);
    await sleep(300);
    const lg4 = await kf.eval(`(() => { const c = ${KL}.chart; const l = c.getDataList(); const vr = c.getVisibleRange(); const d = ${KL}.market.priceDecimals;
      const v = [...document.querySelectorAll('#legend .lg-row[data-row=main] .lg-v')].map((e) => e.textContent);
      return { c: v[3], want: l[Math.min(l.length, vr.to) - 1].close.toFixed(d), windowLast: l[l.length - 1].close.toFixed(d), to: vr.to, n: l.length }; })()`);
    check('G4 … the legend (pointer off the chart) shows the last bar in view, not the window\'s last bar (out of view, not the price)', lg4.c === lg4.want && lg4.to < lg4.n, lg4);
    // Only Date-tab Go tos so far: the Custom range tab offers the bars in view, not a range from an earlier view.
    await openDlg();
    await click(page, kf, `${GD}.querySelector('.dtab[data-tab=range]')`);
    const rd4 = await kf.eval(`(() => { const d = ${GD}; const c = ${KL}.chart; const l = c.getDataList(); const vr = c.getVisibleRange(); const v = (n) => d.querySelector('input[name=' + n + ']').value;
      return { from: v('fromDate') + ' ' + v('fromTime'), to: v('toDate') + ' ' + v('toTime'), a: l[Math.max(0, vr.from)].timestamp, b: l[Math.min(l.length, vr.to) - 1].timestamp }; })()`);
    const rfa = await fieldsOf(rd4.a);
    const rfb = await fieldsOf(rd4.b);
    check('G4 … after Date-tab Go tos, the Custom range tab offers the first and last bars in view (the past window, not the live view of G3)', rd4.from === `${rfa.date} ${rfa.time}` && rd4.to === `${rfb.date} ${rfb.time}`, { rd4, rfa, rfb });
    await key(page, 'Escape');

    // G5. Scrolled to the window's end: newer pages load (contiguous), still a past window.
    await kf.eval(`(() => { const c = ${KL}.chart; c.scrollToDataIndex(c.getDataList().length - 1); return true; })()`);
    const g5 = await until(kf, `(() => { const s = ${KL}.series(); return s.last >= ${g4.ser.last + 900 * H} ? s : null; })()`, 20000);
    const j5 = await J();
    const gaps5 = g5 ? (g5.last - g5.first) / H - (g5.n - 1) : null;
    const contig = await kf.eval(`(() => { const l = ${KL}.chart.getDataList(); let bad = 0; for (let i = 1; i < l.length; i++) if (l[i].timestamp <= l[i - 1].timestamp) bad++; return bad; })()`);
    check('G5 scrolling to the window\'s end loads ≥ 900 newer bars, contiguous (gaps ≤ 2), still past', g5 && j5.past === true && gaps5 >= 0 && gaps5 <= 2 && contig === 0, { g5, j5, gaps5, contig });

    // G6. The floating button: back to live, spacing kept, nothing saved.
    await moveAway(page);
    await shotClip(page, 'kline-goto-to-latest', '[data-tl-overlay]');
    const btn6 = await kf.eval(`(() => { const b = ${latestBtn}; const c = ${KL}.chart; const s = c.getSize('candle_pane', 'main'); const r = b.getBoundingClientRect(); const ch = document.getElementById('chart').getBoundingClientRect();
      return { id: b.id, w: r.width, h: r.height, right: s.left + s.width - (r.right - ch.left), bottom: s.top + s.height - (r.bottom - ch.top) }; })()`);
    const space6 = (await kf.eval(VIEW)).bar;
    await click(page, kf, latestBtn);
    const now6 = await frameNow();
    const j6 = await settled(`!${KL}.jump().past && ${KL}.series().last >= ${now6 - H}`);
    await sleep(800);
    const v6 = await kf.eval(VIEW);
    const clock6 = await until(kf, `${KL}.clock().shown`, 5000);
    const g6 = { j: await J(), ser: await SER(), v6, toLatest: await kf.eval(`${KL}.toLatest()`), clock6 };
    const layoutAfter = await popup.eval(`chrome.storage.local.get('tl_kline_layouts_v1').then((g) => g.tl_kline_layouts_v1 || null)`);
    const storedAfter = await stored();
    check('G6 floating button (28×28, 8 px inside the candle pane\'s bottom right) → live again: latest bar in view, spacing kept, button hidden, countdown back', btn6.id === 'to-latest' && btn6.w === 28 && btn6.h === 28 && Math.abs(btn6.right - 8) <= 1 && Math.abs(btn6.bottom - 8) <= 1 && j6 && g6.j.past === false && v6.realTo >= v6.n - 1 && Math.abs(v6.bar - space6) < 1e-9 && !g6.toLatest && clock6, Object.assign({ btn6, space6 }, g6));
    check('G6 nothing saved by Go to: settings and the layouts key unchanged since G3', JSON.stringify(storedAfter) === JSON.stringify(storedBefore) && JSON.stringify(layoutAfter) === JSON.stringify(layoutBefore), { settings: JSON.stringify(storedAfter) === JSON.stringify(storedBefore), layouts: JSON.stringify(layoutAfter) === JSON.stringify(layoutBefore) });

    // G6b. A past window scrolled right page by page until it reaches now: live again, with no seam.
    await kf.eval(`${KL}.goTo(${(await frameNow()) - 6000 * H})`);
    const j6b = await settled(`${KL}.jump().past`);
    let pages6b = 0;
    for (; pages6b < 12 && (await J()).past; pages6b++) {
      const before = (await SER()).last;
      await kf.eval(`(() => { const c = ${KL}.chart; c.scrollToDataIndex(c.getDataList().length - 1); return true; })()`);
      await until(kf, `(() => { const s = ${KL}.series(); return s.last > ${before} || !${KL}.jump().past ? true : null; })()`, 15000);
      await sleep(800); // a page is two requests (bars, mark price): spread them out
    }
    await sleep(800);
    const g6b = { j: await J(), ser: await SER(), now: await frameNow(), lbl: await kf.eval(`${KL}.axisLabels().map((l) => l.id)`), clock: await until(kf, `${KL}.clock().shown`, 5000),
      lastLine: await kf.eval(`${KL}.chart.getStyles().candle.priceMark.last.line.show`),
      seam: await kf.eval(`(() => { const l = ${KL}.chart.getDataList(); let bad = 0; let gap = 0; for (let i = 1; i < l.length; i++) { const d = l[i].timestamp - l[i - 1].timestamp; if (d <= 0) bad++; else gap = Math.max(gap, d / ${H}); } return { bad, gap }; })()`) };
    const k6b = await kf.eval(`(() => { const l = ${KL}.chart.getDataList(); const k = l[l.length - 1]; return { t: k.timestamp, v: k.volume, c: k.close }; })()`);
    const tick6b = await until(kf, `(() => { const l = ${KL}.chart.getDataList(); const k = l[l.length - 1]; return k.timestamp !== ${k6b.t} || k.volume !== ${k6b.v} || k.close !== ${k6b.c} ? true : null; })()`, 15000, 250);
    check('G6b now − 6000 h (a past window) scrolled right page by page → live within 12 pages: bars contiguous (none repeated, gaps ≤ 2 h), last bar ≥ now − 1 h, last-price label / line and countdown back, live ticks arrive', j6b && !g6b.j.past && g6b.seam.bad === 0 && g6b.seam.gap <= 2 && g6b.ser.last >= g6b.now - H && g6b.lbl.includes('last') && g6b.clock && g6b.lastLine === true && tick6b, Object.assign({ pages6b, tick6b }, g6b));

    // G7. Custom range 72 h, 12000 h back: spaced to fill the pane; then To before From.
    const T7 = T4;
    const f7 = await fieldsOf(T7 - 72 * H);
    const t7 = await fieldsOf(T7);
    await openDlg();
    await click(page, kf, `${GD}.querySelector('.dtab[data-tab=range]')`);
    await setGoto({ fromDate: f7.date, fromTime: f7.time, toDate: t7.date, toTime: t7.time });
    const rangeFocus = await kf.eval(`({ focus: document.activeElement && document.activeElement.name, tab: ${GD}.querySelector('.dtab[aria-selected=true]').dataset.tab, dateHidden: ${GD}.querySelector('.dpane[data-tab=date]').hidden })`);
    await page.eval(HIDE_PROMOS);
    await shotClip(page, 'kline-goto-dialog-range', '[data-tl-overlay]');
    await key(page, 'Enter', 'Enter', 13);
    const j7 = await settled(`${KL}.jump().past`);
    await sleep(600);
    const pf = await pos(T7 - 72 * H);
    const pt = await pos(T7);
    const want7 = (pf.w - 8) / 73;
    await moveAway(page);
    await shotClip(page, 'kline-goto-range', '[data-tl-overlay]');
    check('G7 Custom range tab (focus in From), From = T − 72 h … To = T: bar space (w − 8) / 73, both ends in view, past window', rangeFocus.focus === 'fromDate' && rangeFocus.tab === 'range' && rangeFocus.dateHidden && j7 && j7.past && Math.abs(pf.space - want7) <= 0.01 && pf.idx >= pf.from && pf.idx < pf.to && pt.idx >= pt.from && pt.idx < pt.to && pt.idx - pf.idx === 72, { rangeFocus, pf, pt, want7 });
    const bad7 = await fieldsOf(T7 - 96 * H);
    await openDlg();
    await setGoto({ toDate: bad7.date, toTime: bad7.time });
    await key(page, 'Enter', 'Enter', 13);
    const e7 = await kf.eval(`(() => { const d = ${GD}; return d ? { err: d.querySelector('.dlg-err').textContent, bad: [...d.querySelectorAll('input.bad')].map((i) => i.name), tab: d.querySelector('.dtab[aria-selected=true]').dataset.tab } : null; })()`);
    await shotClip(page, 'kline-goto-error', '[data-tl-overlay]');
    check('G7 To before From → "\\"To\\" is before \\"From\\"", the dialog stays (reopened on Custom range), the To fields marked', e7 && /"To" is before "From"/.test(e7.err) && e7.bad.join() === 'toDate,toTime' && e7.tab === 'range', e7);
    await setGoto({ toTime: bad7.time });
    const cleared = await kf.eval(`(() => { const d = ${GD}; return { err: d.querySelector('.dlg-err').textContent, bad: [...d.querySelectorAll('input.bad')].map((i) => i.name) }; })()`);
    check('G7 editing a field clears its mark and the error', cleared.err === '' && cleared.bad.join() === 'toDate', cleared);
    await key(page, 'Escape');

    // G7b. Keyboard: Enter on a focused tab presses it (as Space does); Tab / Shift+Tab stay in the dialog; a half-typed date.
    const inDlg = `(() => { const a = document.activeElement; return a && a.closest('.dlg') ? (a.name || a.dataset.tab || a.getAttribute('aria-label') || a.textContent.trim()) : 'OUT:' + (a ? a.tagName : null); })()`;
    await openDlg();
    await click(page, kf, `${GD}.querySelector('.dtab[data-tab=date]')`);
    const seq7 = (await J()).seq;
    await kf.eval(`(() => { ${GD}.querySelector('.dtab[data-tab=range]').focus(); return true; })()`);
    // A real Enter (with its character, which is what presses a focused button).
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sleep(300);
    const en7 = await kf.eval(`(() => { const d = ${GD}; return d ? { tab: d.querySelector('.dtab[aria-selected=true]').dataset.tab, focus: document.activeElement && document.activeElement.name } : null; })()`);
    const seq7b = (await J()).seq;
    check('G7 Enter on the focused "Custom range" tab → that tab (focus in From); the dialog stays, no Go to', en7 && en7.tab === 'range' && en7.focus === 'fromDate' && seq7b === seq7, { en7, seq: [seq7, seq7b] });
    const tabSeq = [];
    for (const mod of [0, 8]) {
      for (let n = 0; n < 12; n++) {
        if (!(await kf.eval(`!!${GD}`))) break;
        await key(page, 'Tab', 'Tab', 9, mod);
        tabSeq.push((mod ? '⇧' : '') + (await kf.eval(inDlg)));
      }
    }
    const topFocus = await page.eval(`document.activeElement && document.activeElement.tagName`);
    await key(page, 'Escape');
    const closed7 = !(await kf.eval(`!!${GD}`));
    check('G7 Tab ×12 then Shift+Tab ×12 cycle inside the dialog (focus never leaves for the trading page); Esc then closes it', tabSeq.length === 24 && tabSeq.every((x) => !/OUT:/.test(x)) && topFocus === 'IFRAME' && closed7 && tabSeq.includes('Close') && tabSeq.includes('Go to'), { tabSeq, topFocus, closed7 });
    await openDlg();
    await click(page, kf, `${GD}.querySelector('.dtab[data-tab=date]')`);
    await setGoto({ date: '' });
    await key(page, 'Enter', 'Enter', 13);
    const fd7 = await kf.eval(`(() => { const d = ${GD}; return d ? { err: d.querySelector('.dlg-err').textContent, bad: [...d.querySelectorAll('input.bad')].map((i) => i.name) } : null; })()`);
    check('G7 an empty or half-typed date (a date input gives "") → "Enter a full date" on the date field, the dialog stays', fd7 && fd7.err === 'Enter a full date' && fd7.bad.join() === 'date', fd7);
    await key(page, 'Escape');

    // G8. Before the data source's history: its first bar at the left edge, with a note.
    await go({ date: '2019-01-01', time: '00:00' }, 'date');
    const j8 = await settled(`${KL}.series().first === 1634256000000`);
    await sleep(600);
    const v8 = await kf.eval(VIEW);
    const note8 = await kf.eval(`(() => { const n = document.getElementById('note'); return n && !n.hidden ? n.textContent : null; })()`);
    await moveAway(page);
    await shotClip(page, 'kline-goto-before-first', '[data-tl-overlay]');
    check('G8 2019-01-01 → SOLUSDT\'s first 1h bar (2021-10-15 00:00 UTC) at the left edge, note "… history … starts …"', j8 && v8.from === 0 && /^The 1h history of SOLUSDT starts .*15 Oct '21/.test(note8 || ''), { j8, v8, note8, ser: await SER() });
    // A Custom range wholly before the history: as the Date tab (spacing kept), not one bar zoomed to 50 px.
    await hideNote();
    const sp8 = (await kf.eval(VIEW)).bar;
    await go({ fromDate: '2019-01-01', fromTime: '00:00', toDate: '2019-06-01', toTime: '00:00' });
    await settled(`${KL}.series().first === 1634256000000`);
    await sleep(700);
    const v8b = await kf.eval(VIEW);
    const note8b = await noteText();
    check('G8 Custom range 2019-01-01 … 2019-06-01 (before the history) → bar spacing kept, the first bar at the left edge, the history note', Math.abs(v8b.bar - sp8) < 1e-9 && v8b.from === 0 && /history of SOLUSDT starts/.test(note8b || ''), { sp8, v8b, note8b });
    // A range too long for the interval: its To end at the right edge, and a note says why the rest is missing.
    await hideNote();
    const T8c = Date.UTC(2023, 11, 31);
    await go({ fromDate: '2023-01-01', fromTime: '00:00', toDate: '2023-12-31', toTime: '00:00' });
    await settled(`${KL}.jump().past && ${KL}.series().last > ${T8c}`);
    await sleep(700);
    const pt8c = await pos(T8c);
    const note8c = await noteText();
    await moveAway(page);
    await shotClip(page, 'kline-goto-range-cut', '[data-tl-overlay]');
    await sleep(1500); // 5000 bars and their mark price just loaded: spread the requests out
    check('G8 Custom range 2023-01-01 … 2023-12-31 on 1h (8737 bars) → 1 px bars, To at the right edge, a note "… too many 1h bars … longer interval …"', pt8c.space === 1 && pt8c.idx >= 0 && Math.abs(pt8c.x - pt8c.w) <= 3 && /too many 1h bars/.test(note8c || '') && /longer interval/.test(note8c || ''), { pt8c, note8c });

    // G9. A future date: now (a reload from the past window; none when live).
    const tomorrow = await fieldsOf((await frameNow()) + 24 * H);
    await go({ date: tomorrow.date, time: '12:00' });
    const j9 = await settled(`!${KL}.jump().past`);
    await sleep(800);
    const v9 = await kf.eval(VIEW);
    const gen9 = await kf.eval(`${KL}.gen()`);
    await go({ date: tomorrow.date, time: '12:00' });
    await sleep(1200);
    const v9b = await kf.eval(VIEW);
    const gen9b = await kf.eval(`${KL}.gen()`);
    check('G9 tomorrow → live, latest bar in view; again while live → just a scroll (no reload)', j9 && v9.realTo >= v9.n - 1 && v9b.realTo >= v9b.n - 1 && gen9b === gen9 && !(await J()).past, { v9, v9b, gen9, gen9b });

    // G10. 1 s bars: 24 h only (the dialog says so); 3 h back is a window. A remembered 2019 date is not offered there.
    await go({ date: '2019-01-01', time: '00:00' });
    await settled(`${KL}.series().first === 1634256000000`);
    await pset({ tvInterval: '1S' });
    await onPeriod('second1');
    await sleep(800);
    const now10 = await frameNow();
    const old10 = await fieldsOf(now10 - 48 * H, true);
    await openDlg();
    const attrs10 = await kf.eval(`(() => { const i = ${GD}.querySelector('input[name=time]'); return { max: i.maxLength, ph: i.placeholder, val: i.value, date: ${GD}.querySelector('input[name=date]').value, last: ${KL}.series().last }; })()`);
    const at10 = Date.parse(`${attrs10.date}T${attrs10.val}Z`); // the chart's timezone is UTC here (G1)
    check('G10 1s: the remembered 2019-01-01 (older than 24 h) is not offered; the dialog opens on the latest bar', Math.abs(at10 - attrs10.last) <= 5000, attrs10);
    await setGoto(old10);
    await key(page, 'Enter', 'Enter', 13);
    const e10 = await kf.eval(`(() => { const d = ${GD}; return d ? d.querySelector('.dlg-err').textContent : null; })()`);
    await shotClip(page, 'kline-goto-1s-limit', '[data-tl-overlay]');
    check('G10 1s: HH:MM:SS field; 2 days back → "1-second bars only go back 24 hours …", the dialog stays', attrs10.max === 8 && attrs10.ph === 'HH:MM:SS' && /24 hours/.test(e10 || '') && /switch to 1m/.test(e10 || ''), { attrs10, e10 });
    const T10 = Math.floor((now10 - 3 * H) / 1000) * 1000;
    await setGoto(await fieldsOf(T10, true));
    await key(page, 'Enter', 'Enter', 13);
    const j10 = await settled(`${KL}.jump().past`);
    await sleep(600);
    const p10 = await pos(T10);
    check('G10 1s, now − 3 h → a past window, that second centred (±2 bars)', j10 && j10.past && centred(p10, 2), { j10, p10 });
    await pset({ tvInterval: '60' });
    await onPeriod('hour1', `!${KL}.jump().past`);
    await sleep(600);

    // G11. Interval switched while a window loads: the new interval loads live, the window never lands.
    await kf.eval(`(() => { const f = ${KL}.feed; window.__gotoBars = f.bars; f.bars = (a) => new Promise((r) => setTimeout(r, 1500)).then(() => window.__gotoBars(a)); return true; })()`);
    const now11 = await frameNow();
    await kf.eval(`${KL}.goTo(${now11 - 12000 * H})`);
    const l11 = await until(kf, `${KL}.jump().loading`, 8000);
    const busy11 = await kf.eval(`(() => { const b = ${gotoBtn}; return { busy: b.classList.contains('is-busy'), aria: b.getAttribute('aria-busy') }; })()`);
    await pset({ tvInterval: '15' });
    const j11 = await settled(`${KS}.period === 'minute15'`);
    await sleep(3000);
    const g11 = { j: await J(), ser: await SER(), v: await kf.eval(VIEW), now: await frameNow() };
    check('G11 interval → 15m while a Go-to window loads: live 15m bars (latest in view), no window, no pending jump', l11 && j11 && !g11.j.past && !g11.j.next && !g11.j.loading && g11.ser.last >= g11.now - 15 * 60e3 && g11.v.realTo >= g11.v.n - 1, g11);
    const busy11b = await kf.eval(`(() => { const b = ${gotoBtn}; return { busy: b.classList.contains('is-busy'), aria: b.getAttribute('aria-busy') }; })()`);
    check('G11 the Go-to button is busy while the window loads (is-busy, aria-busy="true"), and not after', busy11.busy === true && busy11.aria === 'true' && busy11b.busy === false && busy11b.aria === null, { busy11, busy11b });

    // G12. Go to again while one loads: the later one wins.
    const now12 = await frameNow();
    const A12 = now12 - 12000 * H;
    const B12 = now12 - 15000 * H;
    const A12b = Math.floor(A12 / 900e3) * 900e3;
    // Every 50 ms until B lands: was A's bar ever on the chart (A landing first, then replaced)?
    await kf.eval(`(() => { window.__sawA = 0; window.__sampA = setInterval(() => { if (${KL}.chart.getDataList().some((k) => k.timestamp === ${A12b})) window.__sawA++; }, 50); return true; })()`);
    await kf.eval(`${KL}.goTo(${A12})`);
    const l12 = await until(kf, `${KL}.jump().loading`, 8000);
    await kf.eval(`${KL}.goTo(${B12})`);
    const j12 = await settled(`${KL}.jump().past`);
    await sleep(2500);
    const p12 = await pos(Math.floor(B12 / 900e3) * 900e3);
    const pa12 = await pos(A12b);
    const sawA = await kf.eval(`(() => { clearInterval(window.__sampA); return window.__sawA; })()`);
    check('G12 a second Go to during a window load → the second target (15000 h back) centred; the first never lands (its bar never on the chart, sampled every 50 ms)', l12 && j12 && centred(p12) && pa12.idx < 0 && sawA === 0, { p12, a: pa12.idx, sawA });
    await kf.eval(`(() => { ${KL}.feed.bars = window.__gotoBars; delete window.__gotoBars; return true; })()`);
    await pset({ tvInterval: '60' });
    await onPeriod('hour1');

    // G13. Alt+R and a time-axis double-click from a past window: live, 4.2 px bars.
    const tmp = async () => {
      await kf.eval(`${KL}.goTo(${(await frameNow()) - 12000 * H})`);
      return settled(`${KL}.jump().past`);
    };
    const pastA = await tmp();
    await kf.eval(`(() => { ${KL}.chart.setBarSpace(7); return true; })()`);
    const cp = await kf.eval(`(() => { const c = ${KL}.chart; const root = document.getElementById('chart').getBoundingClientRect(); const b = c.getSize('candle_pane', 'main'); const x = c.getSize('x_axis_pane', 'main');
      return { mx: root.left + b.left + b.width * 0.5, my: root.top + b.top + b.height * 0.5, ax: root.left + x.left + x.width * 0.4, ay: root.top + x.top + x.height * 0.5 }; })()`);
    const fo13 = await frameOffset(page);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fo13.x + cp.mx, y: fo13.y + cp.my });
    await key(page, 'r', 'KeyR', 82, 1);
    const j13 = await settled(`!${KL}.jump().past`);
    await sleep(800);
    const v13 = await kf.eval(VIEW);
    check('G13 Alt+R in a past window → live, latest bar in view, 4.2 px bars', pastA && j13 && Math.abs(v13.bar - 4.2) < 0.01 && v13.realTo >= v13.n - 1, { v13 });
    const pastB = await tmp();
    await kf.eval(`(() => { ${KL}.chart.setBarSpace(7); return true; })()`);
    const sp13b = (await kf.eval(VIEW)).bar;
    const ax = { x: fo13.x + cp.ax, y: fo13.y + cp.ay };
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ax.x, y: ax.y });
    for (const n of [1, 2]) {
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ax.x, y: ax.y, button: 'left', clickCount: n });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ax.x, y: ax.y, button: 'left', clickCount: n });
    }
    const j13b = await settled(`!${KL}.jump().past`);
    await sleep(800);
    const v13b = await kf.eval(VIEW);
    check('G13 double-click on the time axis in a past window (7 px bars) → live, latest bar in view, 4.2 px bars', pastB && sp13b === 7 && j13b && v13b.realTo >= v13b.n - 1 && Math.abs(v13b.bar - 4.2) < 0.01, { sp13b, v13b });

    // G15. From a past window: a range button of the same interval and the price source go live; 1D greys the time out.
    const overChart = async () => page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fo13.x + cp.mx, y: fo13.y + cp.my });
    await tmp();
    await click(page, kf, `document.querySelector('#bottom .rb[data-range="1M"]')`);
    const j15 = await settled(`!${KL}.jump().past`);
    await sleep(800);
    const v15 = await kf.eval(`(() => { const c = ${KL}.chart; const v = c.getVisibleRange(); return { n: c.getDataList().length, realTo: v.realTo, bar: c.getBarSpace().bar, w: c.getSize('candle_pane', 'main').width, period: ${KS}.period }; })()`);
    check('G15 the 1M range button in a 1h past window → live 1h bars, 720 of them fill the pane ((w − 8) / 720 px), latest in view', j15 && v15.period === 'hour1' && Math.abs(v15.bar - (v15.w - 8) / 720) < 0.01 && v15.realTo >= v15.n - 1, v15);
    await tmp();
    await pset({ priceSource: 'mark' });
    const j15b = await settled(`${KL}.view().source === 'mark' && !${KL}.jump().past`);
    await sleep(500);
    const g15b = { ser: await SER(), now: await frameNow(), j: await J() };
    check('G15 price source → mark price in a past window: the mark series loads live (last bar ≥ now − 1 h), the window is left', j15b && g15b.ser.last >= g15b.now - H && !g15b.j.next && !g15b.j.past, g15b);
    await pset({ priceSource: 'last', tvInterval: '1D' });
    await until(kf, `${KL}.view().source === 'last' && ${KL}.view().interval === '1D' && ${KL}.series().n > 100 && !${KL}.jump().loading && !document.querySelector('#state:not([hidden])')`, 25000);
    await sleep(800);
    const o15 = await openDlg();
    const t15 = await kf.eval(`(() => { const d = ${GD}; if (!d) return { open: false, n: ${KL}.series().n, iv: ${KL}.view().interval }; return { time: d.querySelector('input[name=time]').disabled, fromTime: d.querySelector('input[name=fromTime]').disabled, hints: [...d.querySelectorAll('.dlg-body > .fld-h')].map((e) => e.textContent) }; })()`);
    await key(page, 'Escape');
    check('G15 on 1D the time fields are disabled, with the "no time of day" hint', o15 && t15.time && t15.fromTime && t15.hints.some((h) => /no time of day/.test(h)), t15);
    // G20. Before the data source's history while the interval's load is in flight (nothing loaded yet): as G8, its
    // first bar at the left edge with the note, not "no bars for that date" and the live chart.
    await delayBars(2500);
    await pset({ tvInterval: '60' });
    await until(kf, `${KS}.period === 'hour1'`, 10000);
    const ser20 = await SER();
    await kf.eval(`${KL}.goTo(${Date.UTC(2019, 0, 1)})`);
    await sleep(300);
    await restoreBars();
    const j20 = await settled(`${KL}.series().first === 1634256000000`);
    await sleep(600);
    const v20 = await kf.eval(VIEW);
    const note20 = await noteText();
    check('G20 2019-01-01 while the 1h load is in flight (no bars yet) → SOLUSDT\'s first 1h bar at the left edge, the history note', ser20.n === 0 && j20 && j20.past && v20.from === 0 && /^The 1h history of SOLUSDT starts .*15 Oct '21/.test(note20 || ''), { ser20, j20, v20, note20, ser: await SER(), j: await J() });
    await hideNote();
    await kf.eval(`${KL}.goTo(Date.now() + 86400e3)`);
    const w16 = await onPeriod('hour1', `!${KL}.jump().past`);
    await sleep(5000); // the window and the live bars just loaded: keep them out of G16's 4000-bar 5 s peak

    // G16. Heikin Ashi after a near Go to (more of the live bars, scrolled back): the target stays centred.
    const T16 = (await SER()).last - 3000 * H;
    await kf.eval(`${KL}.goTo(${T16})`);
    await settled(`${KL}.series().n >= 3001`);
    await sleep(600);
    const p16a = await pos(T16);
    await sleep(1500); // 4000 bars and their mark price just loaded: spread the requests out
    await pset({ tvChartType: 8 });
    const j16 = await settled(`${KS}.view.chartType === 8 && ${KL}.series().n >= 3001`);
    await sleep(800);
    const p16 = await pos(T16);
    check('G16 Heikin Ashi after a near Go to (last bar − 3000 h, live bars): reloaded with the target still centred (±3 bars), still live', !!w16 && T16 > 0 && centred(p16a) && j16 && !j16.past && centred(p16, 3), { w16: !!w16, T16, p16a, p16, j16 });
    await pset({ tvChartType: 1 });
    await settled(`${KS}.view.chartType === 1`);

    // G17. Heikin Ashi while a Go-to window loads (nothing loaded yet), and in the error state after a failed one.
    const e17 = logs.length;
    await kf.eval(`${KL}.goTo(${(await frameNow()) - 12000 * H})`);
    await settled(`${KL}.jump().past`);
    await delayBars(1500);
    const T17 = (await frameNow()) - 15000 * H;
    await kf.eval(`${KL}.goTo(${T17})`);
    const l17 = await until(kf, `${KL}.jump().loading && ${KL}.series().n === 0 ? true : null`, 8000, 50);
    await pset({ tvChartType: 8 });
    const j17 = await settled(`${KS}.view.chartType === 8 && ${KL}.jump().past`);
    await sleep(800);
    const p17 = await pos(Math.floor(T17 / H) * H);
    const ha17 = await kf.eval(`(() => { const l = ${KL}.chart.getDataList(); const i = Math.floor(l.length / 2); return Math.abs(l[i].open - (l[i - 1].open + l[i - 1].close) / 2) < 1e-9; })()`);
    const err17 = errsSince(e17);
    check('G17 chart type → Heikin Ashi while a far Go-to window loads: no exception, the window lands in Heikin Ashi bars with the target centred (±3)', l17 && j17 && centred(p17, 3) && ha17 && !err17.length, { l17, p17, ha17, err17 });
    await failBars();
    await kf.eval(`${KL}.goTo(${(await frameNow()) - 18000 * H})`);
    const st17 = await until(kf, `(() => { const s = document.getElementById('state'); return s && !s.hidden && /Could not load/.test(s.textContent) && !${KL}.jump().loading ? s.textContent : null; })()`, 15000);
    const e17b = logs.length;
    await pset({ tvChartType: 1 });
    await until(kf, `${KS}.view.chartType === 1`, 5000);
    await sleep(1500);
    const g17b = { err: errsSince(e17b), state: await stateText(), j: await J(), type: await kf.eval(`${KL}.view().chartType`) };
    check('G17 chart type back to candles in the error state of a failed window load: no exception, the load is repeated (still "Could not load", Retry), the jump kept', st17 && !g17b.err.length && /Could not load/.test(g17b.state || '') && g17b.j.next && g17b.type === 1, g17b);
    await restoreBars();
    await overChart();
    await key(page, 'r', 'KeyR', 82, 1);
    await settled(`!${KL}.jump().past && !${KL}.jump().next && !document.querySelector('#state:not([hidden])')`);
    await sleep(600);

    // G18. A far Go to from the live chart that fails: the floating button shows, and Alt+R reloads live.
    await failBars();
    const e18 = logs.length;
    await kf.eval(`${KL}.goTo(${(await frameNow()) - 12000 * H})`);
    const st18 = await until(kf, `(() => { const s = document.getElementById('state'); return s && !s.hidden && /Could not load/.test(s.textContent) && !${KL}.jump().loading ? s.textContent : null; })()`, 15000);
    await sleep(400);
    const f18 = { j: await J(), toLatest: await kf.eval(`${KL}.toLatest()`), ser: await SER() };
    await moveAway(page);
    await shotClip(page, 'kline-goto-failed', '[data-tl-overlay]');
    check('G18 a far Go to from live that fails → "Could not load … Retry", nothing loaded, not a past window, and the floating button is shown (a way back to live)', st18 && /Retry/.test(st18) && !f18.j.past && f18.j.next && f18.ser.n === 0 && f18.toLatest, f18);
    await restoreBars();
    const gen18 = await kf.eval(`${KL}.gen()`);
    await overChart();
    await key(page, 'r', 'KeyR', 82, 1);
    const j18 = await settled(`!${KL}.jump().past && !document.querySelector('#state:not([hidden])')`);
    await sleep(800);
    const g18 = { j: await J(), ser: await SER(), now: await frameNow(), v: await kf.eval(VIEW), state: await stateText(), gen: await kf.eval(`${KL}.gen()`), err: errsSince(e18) };
    check('G18 … then Alt+R reloads live (not a repeat of the jump): latest bar in view, no pending jump, no error', j18 && g18.gen > gen18 && !g18.j.next && g18.ser.last >= g18.now - H && g18.v.realTo >= g18.v.n - 1 && !g18.state && !g18.err.length, Object.assign({ gen18 }, g18));

    // G19. A Custom range to the live bar with Ichimoku on (its cloud projects 25 bars ahead): both ends in view.
    await click(page, kf, barBtn('Indicators'));
    await kf.eval(`(() => { const r = document.querySelector('.dlg[data-dlg=indicators] .ind-row[data-name="TL_ICHIMOKU"]'); if (r) r.click(); return !!r; })()`);
    await key(page, 'Escape');
    const ich19 = await until(kf, `${KL}.rightMargin().ahead === 25 ? true : null`, 5000);
    const last19 = (await SER()).last;
    const res19 = [];
    for (const n of [20, 100]) {
      const f = await fieldsOf(last19 - (n - 1) * H);
      const t = await fieldsOf(last19);
      await go({ fromDate: f.date, fromTime: f.time, toDate: t.date, toTime: t.time });
      await settled();
      await sleep(800);
      res19.push({ n, pf: await pos(last19 - (n - 1) * H), pt: await pos(last19), rm: await kf.eval(`${KL}.rightMargin()`) });
      if (n === 20) {
        await moveAway(page);
        await shotClip(page, 'kline-goto-range-ichimoku', '[data-tl-overlay]');
      }
    }
    check('G19 Ichimoku on, Custom range of the last 20 / 100 1h bars → the From bar at the left edge (within 2 bars) and the To bar left of the cloud\'s margin', ich19 && res19.every((r) => r.pf.idx >= 0 && r.pf.x - r.pf.space / 2 >= -1 && r.pf.x <= 2 * r.pf.space + 12 && r.pt.x <= r.pt.w - r.rm.px + 1), res19);
    await kf.eval(`(() => { const r = [...document.querySelectorAll('#legend .lg-row')].find((x) => x.dataset.name === 'TL_ICHIMOKU'); const b = r && r.querySelector('.lg-x'); if (b) b.click(); return !!b; })()`);
    check('G19 clean-up: Ichimoku removed', await until(kf, `!${KL}.chart.getIndicators().some((i) => i.name === 'TL_ICHIMOKU') && ${KL}.rightMargin().ahead === 0 ? true : null`, 5000));
    errsSince(e17); // G17 / G18's injected load failures warn, as expected (console events can arrive late)

    // G14. Heikin Ashi and replay inside a past window; drawings untouched throughout.
    const T14 = (await frameNow()) - 12000 * H;
    const T14b = Math.floor(T14 / H) * H;
    await kf.eval(`${KL}.goTo(${T14})`);
    await settled(`${KL}.jump().past`);
    await sleep(500);
    const n14 = (await SER()).n;
    await pset({ tvChartType: 8 });
    const j14 = await settled(`${KS}.view.chartType === 8`);
    await sleep(800);
    const p14 = await pos(T14b);
    const ha14 = await kf.eval(`(() => { const c = ${KL}.chart; const l = c.getDataList(); const k = l[Math.floor(l.length / 2)]; return k ? Math.abs(k.open - (l[Math.floor(l.length / 2) - 1].open + l[Math.floor(l.length / 2) - 1].close) / 2) < 1e-9 : false; })()`);
    const ser14 = await SER();
    check('G14 Heikin Ashi in a past window: still past, same place (target ±3 bars of the centre), bar count ±1000, HA bars', j14 && j14.past && centred(p14, 3) && Math.abs(ser14.n - n14) <= 1000 && ha14, { p14, n14, ser14, ha14 });
    await pset({ tvChartType: 1 });
    await settled(`${KS}.view.chartType === 1`);
    await sleep(500);
    await click(page, kf, barBtn('Bar replay'));
    await click(page, kf, `document.querySelector('#replay [data-pick=visible]')`);
    const rp14 = await until(kf, `${KL}.replay.phase === 'on' && !${KL}.toLatest() ? true : null`, 8000);
    await click(page, kf, `document.querySelector('#replay .rp-live')`);
    const now14 = await frameNow();
    const live14 = await settled(`${KL}.replay.phase === 'off' && !${KL}.jump().past && ${KL}.series().last >= ${now14 - H}`);
    const drawAfter = await kf.eval(`${KL}.drawings()`);
    const hAfter = hline && drawAfter.find((d) => d.id === hline.id);
    check('G14 replay from the past window (First visible, floating button hidden) → Jump to real-time → live', rp14 && live14, { rp14, live14 });
    check('G14 the horizontal line drawn before G3 kept its point; the drawing count unchanged', hline && hAfter && JSON.stringify(hAfter.points) === JSON.stringify(hline.points) && drawAfter.length === drawBefore.length, { before: hline && hline.points, after: hAfter && hAfter.points, n: [drawBefore.length, drawAfter.length] });

    // The dialog in the light theme (Custom range tab).
    await pset({ theme: 'light' });
    await until(kf, `document.documentElement.getAttribute('data-theme') === 'light'`, 5000);
    await openDlg();
    await click(page, kf, `${GD}.querySelector('.dtab[data-tab=range]')`);
    await page.eval(HIDE_PROMOS);
    await moveAway(page);
    await shotClip(page, 'kline-goto-dialog-light', '[data-tl-overlay]');
    const light = await kf.eval(`(() => { const d = ${GD}; return { bg: getComputedStyle(d).backgroundColor, scheme: getComputedStyle(d.querySelector('input[type=date]')).colorScheme }; })()`);
    check('Go to dialog follows the light theme (its date inputs too)', light.bg === 'rgb(255, 255, 255)' && light.scheme === 'light', light);
    await key(page, 'Escape');
    await pset({ theme: 'dark', tvInterval: '30', tvChartType: 1 });
    await onPeriod('minute30', `${KS}.theme === 'dark'`);
    // Leave no drawing behind for the later steps.
    await click(page, kf, sideBtn('remove'));
    await click(page, kf, popItem('Remove 1 drawing'));
    check('Go to: clean-up (dark, 30m, the test drawing removed)', (await kf.eval(`${KL}.drawings().length`)) === 0);
  }

  step('A9 formula');
  await click(page, kf, barBtn('Custom formula'));
  await setVal('.dlg input[aria-label=Formula]', 'sma(close, 20');
  const err1 = await kf.eval(`document.querySelector('.dlg .dlg-err').textContent`);
  await click(page, kf, dlgBtn('Add to chart'));
  const stillOpen = await kf.eval(`!!document.querySelector('.dlg[data-dlg=formula]') && !window.__tlKline.chart.getIndicators().some((i) => /^TL_FX/.test(i.name))`);
  await setVal('.dlg input[aria-label=Formula]', 'clsoe - open');
  const err2 = await kf.eval(`document.querySelector('.dlg .dlg-err').textContent`);
  check('invalid formulas: clear error, nothing added', /Expected "\)"/.test(err1) && /Unknown name "clsoe"/.test(err2) && stillOpen, { err1, err2 });
  await setVal('.dlg input[aria-label=Formula]', 'ema(close, 20) - ema(close, 50)');
  await setVal('.dlg input[aria-label=Name]', 'trend');
  await setVal('.dlg select[aria-label="Plot on"]', 'sub', 'change');
  await page.eval(HIDE_PROMOS);
  await shotClip(page, 'kline-feat-formula', '[data-tl-overlay]');
  await click(page, kf, dlgBtn('Add to chart'));
  await click(page, kf, barBtn('Custom formula'));
  await setVal('.dlg input[aria-label=Formula]', '(high + low) / 2');
  await setVal('.dlg input[aria-label=Name]', 'mid');
  await click(page, kf, dlgBtn('Add to chart'));
  r = await until(kf, `(() => { const s = ${KS}; const l = ${LEGEND}; const t = l.find((x) => x.text === 'trend'); const m = l.find((x) => x.text === 'mid'); return s.panes.length === 3 && t && m && /^-?\\d/.test(t.values[0].v) ? { s, t, m } : null; })()`, 8000);
  const midOk = r && (await kf.eval(`(() => { const c = window.__tlKline.chart; const l = c.getDataList(); const k = l[l.length - 1]; const ind = c.getIndicators().find((i) => i.shortName === 'mid'); return Math.abs(ind.result[l.length - 1].v - (k.high + k.low) / 2) < 1e-9 && ind.paneId === 'candle_pane'; })()`));
  check('valid formulas: "trend" (EMA 20 − EMA 50) in a new pane, "mid" ((high+low)/2, exact) on the price pane, legend rows', r && midOk, r && { panes: r.s.panes, trend: r.t, mid: r.m });
  await sleep(1200);
  await page.send('Page.reload', {});
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  kf = await kframe('SOLUSDT');
  r = await until(kf, `(() => { const s = ${KS}; const l = ${LEGEND}; return s.n > 50 && l.some((x) => x.text === 'trend') && l.some((x) => x.text === 'mid') ? l.filter((x) => x.row === 'indicator') : null; })()`, 30000);
  check('formulas persist across reload (per symbol)', r && r.length === 2, r);
  for (const name of ['trend', 'mid']) {
    const x = `[...document.querySelectorAll('#legend .lg-row')].find((r) => r.textContent.startsWith(${JSON.stringify(name)})).querySelector('.lg-x')`;
    await click(page, kf, x);
  }
  r = await until(kf, `(() => { const s = ${KS}; return !s.inds.some((x) => x.startsWith('TL_FX')) && s.panes.length === 2 ? s : null; })()`, 5000);
  check('legend × removes both formulas', r, r && r.inds);

  step('A9 settings');
  await click(page, kf, barBtn('Chart settings'));
  const tabsS = await kf.eval(`[...document.querySelectorAll('.dlg .dtab')].map((t) => t.textContent)`);
  await page.eval(HIDE_PROMOS);
  await shotClip(page, 'kline-feat-settings', '[data-tl-overlay]');
  check('gear → "Chart settings" with tabs Symbol / Status line / Scales / Canvas', tabsS.join() === 'Symbol,Status line,Scales,Canvas', tabsS);
  await setVal('.dlg input[data-key=upColor]', '#00e5ff');
  await click(page, kf, `document.querySelector('.dlg .dtab[data-tab=scales]')`);
  await setVal('.dlg select[data-key=timezone]', 'Asia/Kolkata', 'change');
  await click(page, kf, `document.querySelector('.dlg .dtab[data-tab=status]')`);
  await click(page, kf, `document.querySelector('.dlg .tgl[data-key=legendOhlc]')`);
  await click(page, kf, dlgBtn('OK'));
  await moveAway(page);
  await sleep(1200);
  const cyan = async () => {
    const fo5 = await frameOffset(page);
    const pb = await kf.eval(`(() => { const c = window.__tlKline.chart; const root = document.getElementById('chart').getBoundingClientRect(); const b = c.getSize('candle_pane', 'main'); return [root.left + b.left, root.top + b.top, root.left + b.left + b.width, root.top + b.top + b.height]; })()`);
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    return countColor(decodePng(Buffer.from(data, 'base64')), '#00e5ff', [fo5.x + pb[0], fo5.y + pb[1], fo5.x + pb[2], fo5.y + pb[3]]);
  };
  const cyanN = await cyan();
  const csNow = await popup.eval(`chrome.storage.sync.get('tl_chart_settings_v1').then((g) => g.tl_chart_settings_v1 || null)`);
  const clock = await kf.eval(`document.querySelector('#bottom .clock').textContent`);
  const tz = await kf.eval(`window.__tlKline.chart.getTimezone()`);
  lg = await kf.eval(LEGEND);
  check('up-candle colour #00e5ff applied live (pixel check) and saved to chrome.storage.sync (tl_chart_settings_v1)', cyanN >= 100 && csNow && csNow.upColor === '#00e5ff', { cyanN, upColor: csNow && csNow.upColor });
  check('timezone Asia/Kolkata → clock "HH:MM:SS UTC+5:30", chart timezone set', /^\d\d:\d\d:\d\d UTC\+5:30$/.test(clock) && /Kolkata|Calcutta/.test(tz) && csNow.timezone === 'Asia/Kolkata', { clock, tz });
  check('status line: OHLC off → legend row without O/H/L/C', lg.find((x) => x.row === 'main').keys === '' && csNow.legendOhlc === false, lg[0]);
  await page.send('Page.reload', {});
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  kf = await kframe('SOLUSDT');
  await until(kf, `${KS}.n > 50`, 30000);
  await sleep(1500);
  await page.eval(HIDE_PROMOS);
  await moveAway(page);
  const cyanAfter = await cyan();
  const clockAfter = await kf.eval(`document.querySelector('#bottom .clock').textContent`);
  check('chart settings persist across reload (colour, timezone, status line)', cyanAfter >= 100 && /UTC\+5:30$/.test(clockAfter) && (await kf.eval(LEGEND))[0].keys === '', { cyanAfter, clockAfter });
  await click(page, kf, `document.querySelector('.corner')`);
  const cornerTab = await kf.eval(`(() => { const d = document.querySelector('.dlg[data-dlg=settings]'); const t = d && d.querySelector('.dtab[aria-selected=true]'); return t && t.dataset.tab; })()`);
  check('price-axis corner gear opens the settings on the Scales tab', cornerTab === 'scales', cornerTab);
  await click(page, kf, dlgBtn('Reset to defaults'));
  await click(page, kf, dlgBtn('OK'));
  await sleep(1200);
  const cyanReset = await cyan();
  const csReset = await popup.eval(`chrome.storage.sync.get('tl_chart_settings_v1').then((g) => g.tl_chart_settings_v1 || null)`);
  check('Reset to defaults → theme colours, UTC, full status line (live and stored)', cyanReset < 5 && /UTC$/.test(await kf.eval(`document.querySelector('#bottom .clock').textContent`)) && csReset && csReset.upColor === null && csReset.timezone === 'UTC' && csReset.legendOhlc === true && (await kf.eval(LEGEND))[0].keys === 'OHLC', { cyanReset, csReset });

  // ═════ A10. Drawing tools, drawing interactions, Inter ═════
  step('A10 drawings');
  await page.send('Page.reload', {});
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  kf = await kframe('SOLUSDT');
  await until(kf, `${KS}.n > 100`, 30000);
  await sleep(1200);
  await page.eval(HIDE_PROMOS);
  // Inter: the page, the canvases (chart text styles) and the tabs row in the site's page.
  const fontInfo = await kf.eval(`(() => ({ iv: getComputedStyle(document.querySelector('#intervals .iv')).fontFamily, legend: getComputedStyle(document.querySelector('#legend .lg-row')).fontFamily,
    loaded: ['400', '500', '600'].map((w) => document.fonts.check(w + ' 12px Inter')), canvas: window.__tlKline.chart.getStyles().yAxis.tickText.family, xaxis: window.__tlKline.chart.getStyles().xAxis.tickText.family,
    faces: [...document.fonts].filter((f) => f.family.replace(/"/g, '') === 'Inter' && f.status === 'loaded').length }))()`);
  const tabsFont = await page.eval(`(() => { const t = document.querySelector('[data-tl-tabs]'); const tab = t.shadowRoot.querySelector('.tab'); return { attr: t.getAttribute('data-font'), family: getComputedStyle(tab).fontFamily, loaded: document.fonts.check('600 15px "TL Inter"') }; })()`);
  check('Inter (bundled, OFL) is the computed font of the toolbar and legend, and of the canvas text (axes), all three weights loaded', /^Inter\b/.test(fontInfo.iv) && /^Inter\b/.test(fontInfo.legend) && fontInfo.loaded.every(Boolean) && /^Inter\b/.test(fontInfo.canvas) && /^Inter\b/.test(fontInfo.xaxis) && fontInfo.faces >= 3, fontInfo);
  check('tabs row in the site\'s page: the extension\'s Inter loads (font-src allows it) as "TL Inter"', tabsFont.attr === 'inter' && /TL Inter/.test(tabsFont.family) && tabsFont.loaded, tabsFont);
  // Flyouts of every group.
  const FLY = await kf.eval(`(() => { const out = {}; for (const t of document.querySelectorAll('#side .tool')) out[t.dataset.tool] = !!t.querySelector('.arrow'); return out; })()`);
  const expectTools = { cursor: 4, lines: 14, fib: 8, patterns: 9, forecast: 5, shapes: 15, text: 9 };
  const flyCounts = {};
  for (const g of Object.keys(expectTools)) {
    const pt = await pointOf(page, kf, `document.querySelector('#side .tool[data-tool=${g}]')`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    await sleep(150);
    await click(page, kf, `document.querySelector('#side .tool[data-tool=${g}] .arrow')`);
    flyCounts[g] = await kf.eval(`(() => { const p = document.querySelector('.pop.flyout'); return p ? { n: p.querySelectorAll('.frow').length || p.querySelectorAll('.item').length, names: [...p.querySelectorAll('.item .grow')].map((x) => x.textContent), hints: [...p.querySelectorAll('.hint')].map((x) => x.textContent), stars: p.querySelectorAll('.star').length } : null; })()`);
    await shotClip(page, `kline-draw-flyout-${g}`, '[data-tl-overlay]');
    await key(page, 'Escape');
  }
  check('each tool group\'s flyout lists its tools (cursor 4, lines 14, fib & Gann 8, patterns 9, forecasting 5, shapes 15, annotation 9) with stars and shortcut hints',
    Object.entries(expectTools).every(([g, n]) => flyCounts[g] && flyCounts[g].n === n) && flyCounts.lines.hints.includes('Alt+T') && flyCounts.fib.hints.includes('Alt+F') && flyCounts.shapes.hints.includes('Alt+Shift+R') && flyCounts.lines.stars === 14,
    Object.fromEntries(Object.entries(flyCounts).map(([g, v]) => [g, v && v.n])));
  // Drawing with the mouse: a helper that picks a tool from its group's flyout, then clicks points (pane fractions).
  const paneAt = async () => {
    const fo6 = await frameOffset(page);
    const b = await kf.eval(`(() => { const c = window.__tlKline.chart; const r = document.getElementById('chart').getBoundingClientRect(); const b = c.getSize('candle_pane', 'main'); return { x: r.left + b.left, y: r.top + b.top, w: b.width, h: b.height }; })()`);
    return (fx, fy) => ({ x: fo6.x + b.x + b.w * fx, y: fo6.y + b.y + b.h * fy });
  };
  let at = await paneAt();
  const clickPt = async (pt, modifiers = 0, button = 'left') => {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x - 4, y: pt.y, modifiers });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, modifiers });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button, clickCount: 1, modifiers });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button, clickCount: 1, modifiers });
    await sleep(220);
  };
  const pickTool = async (group, name) => {
    const pt = await pointOf(page, kf, `document.querySelector('#side .tool[data-tool=${group}]')`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    await sleep(120);
    await click(page, kf, `document.querySelector('#side .tool[data-tool=${group}] .arrow')`);
    await click(page, kf, `document.querySelector('.pop.flyout .frow[data-tool=${name}] .item')`);
    return kf.eval(`window.__tlKline.draw.tool`);
  };
  const DR = `window.__tlKline.drawings()`;
  const lastOf = (name) => kf.eval(`(() => { const o = window.__tlKline.chart.getOverlays({ groupId: 'tl-draw', name: ${JSON.stringify(name)} }).pop(); return o ? { id: o.id, step: o.currentStep, points: o.points.length, texts: window.__tlKline.figureTexts(o.id) } : null; })()`);
  await click(page, kf, `document.querySelector('#side .tool[data-tool=lines]')`); // its current tool: the trend line
  await clickPt(at(0.08, 0.25));
  await clickPt(at(0.25, 0.4));
  let o1 = await lastOf('segment');
  check('lines group → trend line drawn with two clicks', o1 && o1.step === -1 && o1.points === 2, o1);
  const tFib = await pickTool('fib', 'tlFibRetracement');
  await clickPt(at(0.3, 0.12));
  await clickPt(at(0.45, 0.62));
  o1 = await lastOf('tlFibRetracement');
  check('fib retracement from the flyout, with level labels 0 … 2.618 and their prices', tFib === 'tlFibRetracement' && o1 && o1.step === -1 && ['0 (', '0.236 (', '0.382 (', '0.5 (', '0.618 (', '0.786 (', '1 (', '1.618 (', '2.618 ('].every((l) => o1.texts.some((t) => t.startsWith(l))), o1 && o1.texts);
  await pickTool('forecast', 'tlLongPosition');
  await clickPt(at(0.55, 0.5));
  await clickPt(at(0.7, 0.35));
  o1 = await lastOf('tlLongPosition');
  check('long position: entry, target, stop (3 draggable points), Target/Stop with % and ticks, P&L and R:R text', o1 && o1.points === 3 && o1.texts.some((t) => /^Target: [\d.]+ \([+-]\d+\.\d\d%\) \d+ ticks$/.test(t)) && o1.texts.some((t) => /^Stop: /.test(t)) && o1.texts.some((t) => /· (Open P&L [+-]?\d+\.\d\d%|Closed P&L [+-]?\d+\.\d\d% \((target|stop)\)|Not opened) · R:R 1\.00$/.test(t)), o1 && o1.texts);
  await pickTool('shapes', 'tlRectangle');
  await clickPt(at(0.75, 0.6));
  await clickPt(at(0.88, 0.8));
  o1 = await lastOf('tlRectangle');
  check('rectangle', o1 && o1.step === -1 && o1.points === 2, o1);
  await pickTool('shapes', 'brush');
  {
    const a = at(0.1, 0.85);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 14; i++) { const q = at(0.1 + i * 0.012, 0.85 - (i % 4) * 0.02); await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, button: 'left', buttons: 1 }); }
    const z = at(0.27, 0.83);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: z.x, y: z.y, button: 'left', clickCount: 1 });
    await sleep(300);
  }
  o1 = await lastOf('brush');
  check('brush (freehand drag)', o1 && o1.step === -1 && o1.points >= 8, o1);
  await pickTool('text', 'tlText');
  await clickPt(at(0.6, 0.12));
  const editor = await until(kf, `!!document.querySelector('.txt-edit') && document.activeElement === document.querySelector('.txt-edit')`, 3000, 100);
  await page.send('Input.insertText', { text: 'Breakout' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r', modifiers: 8 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 });
  await page.send('Input.insertText', { text: 'zone' });
  await key(page, 'Enter', 'Enter', 13);
  await sleep(300);
  o1 = await lastOf('tlText');
  check('text: inline editor on the chart (no prompt), multiline with Shift+Enter, Enter commits', editor && o1 && o1.texts.join('|') === 'Breakout|zone' && !(await kf.eval(`!!document.querySelector('.txt-edit')`)), o1 && o1.texts);
  await pickTool('patterns', 'tlXABCD');
  for (const [x, y] of [[0.2, 0.75], [0.26, 0.55], [0.32, 0.68], [0.38, 0.5], [0.44, 0.78]]) await clickPt(at(x, y));
  o1 = await lastOf('tlXABCD');
  check('XABCD pattern (5 clicks) with X A B C D labels and ratios', o1 && o1.step === -1 && o1.points === 5 && ['X', 'A', 'B', 'C', 'D'].every((l) => o1.texts.includes(l)) && o1.texts.some((t) => /^\d+\.\d{3}$/.test(t)), o1 && o1.texts);
  const tDR = await pickTool('forecast', 'tlDatePriceRange');
  await clickPt(at(0.5, 0.82));
  await clickPt(at(0.62, 0.92));
  o1 = await lastOf('tlDatePriceRange');
  check('date and price range with Δprice / % / bars / time', o1 && o1.step === -1 && o1.texts.some((t) => /^[+-]?[\d.]+ \([+-]?\d+\.\d\d%\)\n?/.test(t)) && o1.texts.some((t) => /^\d+ bars, /.test(t)), o1 ? o1.texts : { tool: tDR, all: await kf.eval(`window.__tlKline.chart.getOverlays().map((o) => o.name + ':' + o.currentStep)`), sel: await kf.eval(`window.__tlKline.draw.selected`) });
  // Ruler: Shift+click on an empty spot (on a drawing Shift drags that drawing), move, click.
  await clickPt(at(0.8, 0.3), 8);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at(0.9, 0.18).x, y: at(0.9, 0.18).y });
  await clickPt(at(0.9, 0.18));
  const ms1 = await kf.eval(`(() => { const o = window.__tlKline.chart.getOverlays({ groupId: 'tl-measure' })[0]; return o ? { name: o.name, step: o.currentStep, texts: window.__tlKline.figureTexts ? null : null } : null; })()`);
  const measureTexts = await kf.eval(`(() => { const o = window.__tlKline.chart.getOverlays({ groupId: 'tl-measure' })[0]; if (!o) return null; const c = window.__tlKline.chart; const cs = c.convertToPixel(o.points, { paneId: 'candle_pane' }); return o.createPointFigures({ chart: c, overlay: o, coordinates: cs, bounding: c.getSize('candle_pane', 'main'), yAxis: c.getYAxes({ paneId: 'candle_pane' })[0] }).filter((f) => f.type === 'text').flatMap((f) => [].concat(f.attrs).map((a) => a.text)); })()`);
  await page.eval(HIDE_PROMOS);
  await moveAway(page);
  await shotClip(page, 'kline-draw-many', '[data-tl-overlay]');
  check('ruler: Shift+click → measure with Δprice, %, bars and time; not saved', ms1 && ms1.name === 'tlMeasure' && ms1.step === -1 && measureTexts && /[+-]?[\d.]+ \([+-]?\d+\.\d\d%\)\n\d+ bars, /.test(measureTexts.join('\n')) && !(await kf.eval(`${DR}.some((d) => d.name === 'tlMeasure')`)), { ms1, measureTexts });
  await key(page, 'Escape');
  check('Esc removes the ruler', !(await kf.eval(`window.__tlKline.chart.getOverlays({ groupId: 'tl-measure' }).length`)));
  // Shortcuts + Shift-constrain.
  await clickPt(at(0.95, 0.95)); // focus the chart frame (empty area)
  await key(page, 't', 'KeyT', 84, 1);
  const sT = await kf.eval(`window.__tlKline.draw.tool`);
  const p0 = at(0.1, 0.45);
  const p1 = at(0.22, 0.49);
  await clickPt(p0);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p1.x, y: p1.y, modifiers: 8 });
  await clickPt(p1, 8);
  const seg = await kf.eval(`${DR}.filter((d) => d.name === 'segment').pop()`);
  check('Alt+T → trend line; Shift while drawing snaps it horizontal (both points same price)', sT === 'segment' && seg && Math.abs(seg.points[0].value - seg.points[1].value) < 1e-9 && seg.points[0].timestamp !== seg.points[1].timestamp, seg && seg.points);
  await key(page, 'h', 'KeyH', 72, 1);
  const sH = await kf.eval(`window.__tlKline.draw.tool`);
  await clickPt(at(0.5, 0.95));
  await key(page, 'f', 'KeyF', 70, 1);
  const sF = await kf.eval(`window.__tlKline.draw.tool`);
  await key(page, 'Escape');
  check('Alt+H → horizontal line (drawn), Alt+F → fib retracement', sH === 'horizontalStraightLine' && sF === 'tlFibRetracement' && (await kf.eval(`${DR}.some((d) => d.name === 'horizontalStraightLine')`)), { sH, sF });
  // Undo / redo.
  const n0 = await kf.eval(`${DR}.length`);
  await key(page, 'z', 'KeyZ', 90, 2);
  const n1 = await kf.eval(`${DR}.length`);
  await key(page, 'z', 'KeyZ', 90, 2);
  const n2 = await kf.eval(`${DR}.length`);
  await key(page, 'z', 'KeyZ', 90, 10);
  const n3 = await kf.eval(`${DR}.length`);
  await key(page, 'y', 'KeyY', 89, 2);
  const n4 = await kf.eval(`${DR}.length`);
  check('undo / undo / redo (Ctrl+Shift+Z) / redo (Ctrl+Y)', n1 === n0 - 1 && n2 === n0 - 2 && n3 === n0 - 1 && n4 === n0, [n0, n1, n2, n3, n4]);
  // Select the Shift-drawn trend line → floating toolbar; colour, width, style.
  const segMid = at(0.16, 0.45);
  await clickPt(segMid);
  const selId = await kf.eval(`window.__tlKline.draw.selected`);
  const ftb = await kf.eval(`(() => { const f = document.getElementById('ftb'); return f && !f.hidden ? [...f.querySelectorAll('[data-fb]')].map((b) => b.dataset.fb) : null; })()`);
  check('select a drawing → floating toolbar: colour, width, style, settings, lock, clone, delete, more', selId && ftb && ['color', 'width', 'dash', 'settings', 'lock', 'clone', 'delete', 'more'].every((k) => ftb.includes(k)), ftb);
  const orange0 = await (async () => { const { data } = await page.send('Page.captureScreenshot', { format: 'png' }); return countColor(decodePng(Buffer.from(data, 'base64')), '#ff9800', [at(0, 0).x, at(0, 0).y, at(1, 1).x, at(1, 1).y], 2); })();
  await click(page, kf, `document.querySelector('#ftb [data-fb=color]')`);
  await click(page, kf, `document.querySelector('.pop .pal[data-color="#ff9800"]')`);
  await click(page, kf, `document.querySelector('#ftb [data-fb=width]')`);
  await click(page, kf, `[...document.querySelectorAll('.pop .item')].find((b) => b.textContent.includes('4px'))`);
  await page.eval(HIDE_PROMOS);
  await shotClip(page, 'kline-draw-toolbar', '[data-tl-overlay]');
  await key(page, 'Escape'); // deselect: the floating toolbar's shadow dims what is under it
  await moveAway(page);
  await sleep(300);
  const orange1 = await (async () => { const { data } = await page.send('Page.captureScreenshot', { format: 'png' }); return countColor(decodePng(Buffer.from(data, 'base64')), '#ff9800', [at(0, 0).x, at(0, 0).y, at(1, 1).x, at(1, 1).y], 2); })();
  await clickPt(segMid);
  await click(page, kf, `document.querySelector('#ftb [data-fb=dash]')`);
  await click(page, kf, `[...document.querySelectorAll('.pop .item')].find((b) => b.textContent.includes('Dashed'))`);
  const segSt = await kf.eval(`${DR}.find((d) => d.points.length === 2 && d.name === 'segment' && d.style.color === '#ff9800')`);
  check('floating toolbar: colour #ff9800 (pixel check: ≥ 200 more orange px), width 4, dashed', segSt && segSt.style.width === 4 && segSt.style.dash === 'dashed' && orange1 - orange0 >= 200, { orange0, orange1, style: segSt && segSt.style });
  // Settings dialog: coordinates.
  await clickPt(segMid);
  await click(page, kf, `document.querySelector('#ftb [data-fb=settings]')`);
  const dtabs = await kf.eval(`[...document.querySelectorAll('.dlg[data-dlg=drawing] .dtab')].map((t) => t.textContent)`);
  await click(page, kf, `document.querySelector('.dlg .dtab[data-tab=coords]')`);
  const newPrice = await kf.eval(`(() => { const i = document.querySelector('.dlg input[data-point="1"][data-coord=price]'); const v = (Number(i.value) * 1.01).toFixed(3); i.value = v; i.dispatchEvent(new Event('change')); return Number(v); })()`);
  await page.eval(HIDE_PROMOS);
  await shotClip(page, 'kline-draw-settings', '[data-tl-overlay]');
  await click(page, kf, `document.querySelector('.dlg .dtab[data-tab=vis]')`);
  const visKeys = await kf.eval(`[...document.querySelectorAll('.dlg .tgl')].map((b) => b.dataset.key)`);
  await click(page, kf, dlgBtn('OK'));
  const segAfter = await kf.eval(`${DR}.find((d) => d.name === 'segment' && d.style.color === '#ff9800')`);
  check('drawing settings dialog: Style / Text? / Coordinates / Visibility tabs; editing point 2\'s price moves it', dtabs.join() === 'Style,Coordinates,Visibility' && segAfter && Math.abs(segAfter.points[1].value - newPrice) < 1e-9 && visKeys.length === 6, { dtabs, newPrice, got: segAfter && segAfter.points[1].value, visKeys });
  // Context menus.
  await clickPt(at(0.5, 0.95), 0, 'right'); // on the horizontal line
  const dm = await kf.eval(`(() => { const p = document.querySelector('.pop.ctx'); return p ? [...p.querySelectorAll('.item .grow')].map((x) => x.textContent) : null; })()`);
  await page.eval(HIDE_PROMOS);
  await shotClip(page, 'kline-draw-menu', '[data-tl-overlay]');
  await key(page, 'Escape');
  await clickPt(at(0.97, 0.05), 0, 'right'); // empty corner
  const cm = await kf.eval(`(() => { const p = document.querySelector('.pop.ctx'); return p ? [...p.querySelectorAll('.item .grow')].map((x) => x.textContent) : null; })()`);
  await key(page, 'Escape');
  check('right-click a drawing → its menu; right-click the chart → paste / remove / lock / hide / reset view', dm && ['Settings…', 'Clone', 'Copy', 'Lock', 'Hide', 'Bring to front', 'Send to back', 'Remove'].every((x) => dm.includes(x)) && cm && ['Paste', 'Remove all drawings', 'Lock all drawings', 'Hide all drawings', 'Reset chart view'].every((x) => cm.includes(x)), { dm, cm });
  // Copy / paste / Delete.
  await clickPt(segMid);
  const nA = await kf.eval(`${DR}.length`);
  await key(page, 'c', 'KeyC', 67, 2);
  await key(page, 'v', 'KeyV', 86, 2);
  const nB = await kf.eval(`${DR}.length`);
  const pastedSel = await kf.eval(`window.__tlKline.draw.selected`);
  await key(page, 'Delete', 'Delete', 46);
  const nC = await kf.eval(`${DR}.length`);
  await key(page, 'z', 'KeyZ', 90, 2);
  const nD = await kf.eval(`${DR}.length`);
  check('copy / paste (Ctrl+C / Ctrl+V) adds a copy and selects it; Delete removes it; undo restores', nB === nA + 1 && pastedSel && nC === nA && nD === nA + 1, [nA, nB, nC, nD]);
  await key(page, 'y', 'KeyY', 89, 2);
  // Persistence.
  await sleep(1200);
  const before = await kf.eval(`JSON.stringify(${DR}.map((d) => [d.name, d.points.length, d.style.color, d.style.width, d.style.dash, d.text || '']))`);
  await page.send('Page.reload', {});
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  kf = await kframe('SOLUSDT');
  await until(kf, `${KS}.n > 100 && window.__tlKline.drawings().length > 5`, 30000);
  const after = await kf.eval(`JSON.stringify(${DR}.map((d) => [d.name, d.points.length, d.style.color, d.style.width, d.style.dash, d.text || '']))`);
  check('every drawing persists across reload with its style and text', before === after && JSON.parse(after).length >= 9, { n: JSON.parse(after).length, same: before === after });
  // 1.2.0-format drawings migrate.
  const ts = await kf.eval(`(() => { const l = window.__tlKline.chart.getDataList(); return [l[l.length - 120].timestamp, l[l.length - 60].timestamp]; })()`);
  await popup.eval(`chrome.storage.local.get('tl_kline_layouts_v1').then((g) => { const m = g.tl_kline_layouts_v1 || {}; m['linear:SOLUSDT'] = { ts: Date.now(), data: { v: 1, drawings: [{ name: 'segment', points: [{ timestamp: ${ts[0]}, value: 90 }, { timestamp: ${ts[1]}, value: 100 }], pane: 'main' }, { name: 'fibonacciLine', points: [{ timestamp: ${ts[0]}, value: 90 }, { timestamp: ${ts[1]}, value: 100 }], pane: 'main' }, { name: 'simpleAnnotation', points: [{ timestamp: ${ts[1]}, value: 95 }], pane: 'main', text: 'old 1.2.0 note' }], indicators: [], scale: 'normal', magnet: 'normal', locked: false, hidden: false } }; return chrome.storage.local.set({ tl_kline_layouts_v1: m }).then(() => true); })`);
  await page.send('Page.reload', {});
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  kf = await kframe('SOLUSDT');
  r = await until(kf, `(() => { const d = window.__tlKline.drawings(); return d.length === 3 ? d : null; })()`, 30000);
  check('1.2.0-format drawings (trend line, built-in fib, annotation with text) load and get the default style', r && r.map((d) => d.name).join() === 'segment,fibonacciLine,simpleAnnotation' && r[2].text === 'old 1.2.0 note' && r[0].style.color === '#2962ff', r);
  // the menu opens on the next frame: wait for it rather than racing it. After the reload above a click on the
  // button was sometimes lost in this run (the same click on the live site opens the menu every time): up to
  // 3 tries, each miss logged with what the frame showed.
  for (let i = 1, open = false; i <= 3 && !open; i++) {
    await click(page, kf, `document.querySelector('#side .tool[data-tool=remove]')`);
    open = !!(await until(kf, `!![...document.querySelectorAll('.pop .item')].find((b) => /^Remove \\d+ drawing/.test(b.textContent.trim()))`, 3000));
    if (!open) console.log(`(remove menu not open after click ${i}: ${JSON.stringify(await kf.eval(`({ pops: [...document.querySelectorAll('.pop')].map((p) => p.className + ': ' + p.textContent.trim().slice(0, 80)), active: document.activeElement && document.activeElement.className, tool: !!document.querySelector('#side .tool[data-tool=remove]'), hidden: document.hidden })`).catch((e) => String(e)))})`);
  }
  await click(page, kf, `[...document.querySelectorAll('.pop .item')].find((b) => /^Remove \\d+ drawing/.test(b.textContent.trim()))`);
  await sleep(800);
  check('remove menu → remove drawings', (await kf.eval(`${DR}.length`)) === 0);
  // Light theme: a drawing and its toolbar.
  await clickPt(at(0.95, 0.95));
  await key(page, 'h', 'KeyH', 72, 1);
  await clickPt(at(0.5, 0.5));
  await pset({ theme: 'light' });
  await page.send('Page.bringToFront');
  await until(kf, `${KS}.theme === 'light'`, 10000);
  await clickPt(at(0.3, 0.5));
  await sleep(400);
  const lightFtb = await kf.eval(`(() => { const f = document.getElementById('ftb'); return f && !f.hidden ? getComputedStyle(f).backgroundColor : null; })()`);
  await page.eval(HIDE_PROMOS);
  await shotClip(page, 'kline-draw-light', '[data-tl-overlay]');
  check('light theme: drawings and the floating toolbar follow it', lightFtb === 'rgb(255, 255, 255)', lightFtb);
  await key(page, 'Escape');
  await pset({ theme: 'dark' });
  await page.send('Page.bringToFront');
  await until(kf, `${KS}.theme === 'dark'`, 10000);
  await kf.eval(`(() => { window.__tlKline.chart.removeOverlay({ groupId: 'tl-draw' }); return true; })()`);
  await sleep(800);

  // ═════ A10b. Drawing fixes (regressions of the review findings) ═════
  step('A10b drawing fixes');
  {
    const KL = 'window.__tlKline';
    const layoutOf = (k) => popup.eval(`chrome.storage.local.get('tl_kline_layouts_v1').then((g) => { const e = (g.tl_kline_layouts_v1 || {})[${JSON.stringify(k)}]; return e ? e.data : null; })`);
    const drag = async (p, a, b, modifiers = 0, steps = 8) => {
      await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x - 3, y: a.y, modifiers });
      await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y, modifiers });
      await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1, modifiers });
      for (let i = 1; i <= steps; i++) await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps, button: 'left', buttons: 1, modifiers });
      await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1, modifiers });
      await sleep(250);
    };
    at = await paneAt();
    const count = (name) => kf.eval(`${DR}.filter((d) => d.name === ${JSON.stringify(name)}).length`);
    // D1-01: ticks of the instrument's tick size (content.js passes ts=0.010 for SOLUSDT, which prints 3 decimals).
    await pickTool('forecast', 'tlLongPosition');
    await clickPt(at(0.55, 0.5));
    await clickPt(at(0.7, 0.35));
    const lp = await kf.eval(`(() => { const o = ${KL}.chart.getOverlays({ groupId: 'tl-draw', name: 'tlLongPosition' }).pop(); return o ? { pts: o.points.map((p) => p.value), texts: ${KL}.figureTexts(o.id), tick: ${KL}.market.tickSize } : null; })()`);
    const tgtTicks = lp ? Number(((lp.texts.find((t) => /^Target:/.test(t)) || '').match(/(\d+) ticks$/) || [])[1]) : NaN;
    check('long position: ticks counted in the market\'s tick size (SOLUSDT 0.010 from the frame address, not 10^-3)', lp && lp.tick === 0.01 && tgtTicks === Math.round(Math.abs(lp.pts[1] - lp.pts[0]) / 0.01), lp && { tick: lp.tick, tgtTicks, pts: lp.pts });
    await key(page, 'Escape');
    // SM-01: Ctrl+Z while placing a trend line cancels it; nothing stays armed and drawings can be selected.
    await clickPt(at(0.95, 0.95));
    const n0 = await kf.eval(`${DR}.length`);
    await key(page, 't', 'KeyT', 84, 1);
    await clickPt(at(0.1, 0.2));
    await key(page, 'z', 'KeyZ', 90, 2);
    const u1 = await kf.eval(`({ tool: ${KL}.draw.tool, id: ${KL}.draw.drawingId, n: ${DR}.length, open: ${KL}.chart.getOverlays({ groupId: 'tl-draw' }).filter((o) => o.currentStep !== -1).length })`);
    await clickPt(at(0.6, 0.5)); // the long position's entry line
    const selLong = await kf.eval(`(() => { const o = ${KL}.chart.getOverlays({ id: ${KL}.draw.selected || '' })[0]; return o ? o.name : null; })()`);
    check('Ctrl+Z while placing a drawing cancels it: tool back to the cursor, no stale drawing, a click selects a drawing again', u1.tool === 'cursor' && !u1.id && u1.n === n0 && u1.open === 0 && selLong === 'tlLongPosition', { u1, n0, selLong });
    // SM-12: Esc deselects in the chart library too; Delete then removes nothing.
    await key(page, 'Escape');
    const esc = await kf.eval(`(() => { const i = ${KL}.chart.getChartStore().getClickOverlayInfo(); return { sel: ${KL}.draw.selected, kc: i && i.overlay ? i.overlay.id : null, ftb: !document.getElementById('ftb').hidden }; })()`);
    await key(page, 'Delete', 'Delete', 46);
    check('Esc deselects (no handles left in the chart library), Delete afterwards removes nothing', !esc.sel && !esc.kc && !esc.ftb && (await kf.eval(`${DR}.length`)) === n0, esc);
    // SM-02: a path finished with Enter right after its last click keeps every clicked point.
    await pickTool('shapes', 'tlPath');
    for (const [x, y] of [[0.1, 0.6], [0.15, 0.7], [0.2, 0.6], [0.25, 0.7]]) await clickPt(at(x, y));
    await key(page, 'Enter', 'Enter', 13);
    const path = await kf.eval(`${DR}.filter((d) => d.name === 'tlPath').pop()`);
    check('path: 4 clicks then Enter (no mouse move) → 4 points', path && path.points.length === 4, path && path.points.length);
    await key(page, 'Escape');
    // SM-14: a new text is one undo step; Esc on a new text leaves nothing.
    const h0 = await kf.eval(`${KL}.history.pos`);
    await pickTool('text', 'tlText');
    await clickPt(at(0.4, 0.15));
    await until(kf, `document.activeElement === document.querySelector('.txt-edit')`, 3000, 100);
    await page.send('Input.insertText', { text: 'one step' });
    await key(page, 'Enter', 'Enter', 13);
    const h1 = await kf.eval(`${KL}.history.pos`);
    const t1 = await count('tlText');
    await key(page, 'z', 'KeyZ', 90, 2);
    const t2 = await count('tlText');
    await pickTool('text', 'tlText');
    await clickPt(at(0.45, 0.2));
    await until(kf, `document.activeElement === document.querySelector('.txt-edit')`, 3000, 100);
    await key(page, 'Escape');
    const t3 = await count('tlText');
    check('text: created with one undo step (undo removes it whole); Esc on a new text leaves no "Text" placeholder', h1 === h0 + 1 && t1 === 1 && t2 === 0 && t3 === 0, { h0, h1, t1, t2, t3 });
    // SM-10: Shift+drag on a drawing drags it (no ruler).
    await drag(page, at(0.125, 0.65), at(0.14, 0.62), 8);
    const sm10 = await kf.eval(`({ tool: ${KL}.draw.tool, ruler: ${KL}.chart.getOverlays({ groupId: 'tl-measure' }).length })`);
    check('Shift+drag on a drawing does not start the ruler', sm10.tool === 'cursor' && sm10.ruler === 0, sm10);
    await key(page, 'Escape');
    // SM-09: "lock all" also locks a drawing made while it is on.
    await click(page, kf, `document.querySelector('#side .tool[data-tool=lock]')`);
    await clickPt(at(0.95, 0.95));
    await key(page, 'h', 'KeyH', 72, 1);
    await clickPt(at(0.3, 0.92));
    const lockNew = await kf.eval(`(() => { const o = ${KL}.chart.getOverlays({ groupId: 'tl-draw', name: 'horizontalStraightLine' }).pop(); return o ? o.lock : null; })()`);
    await click(page, kf, `document.querySelector('#side .tool[data-tool=lock]')`);
    check('lock all: a line drawn while it is on is locked', lockNew === true, lockNew);
    // SM-13: hiding the selected drawing deselects it.
    await clickPt(at(0.3, 0.92), 0, 'right');
    await click(page, kf, `[...document.querySelectorAll('.pop.ctx .item')].find((b) => b.textContent.startsWith('Hide'))`);
    const hid = await kf.eval(`({ sel: ${KL}.draw.selected, ftb: !document.getElementById('ftb').hidden, hidden: ${DR}.filter((d) => d.hide).length })`);
    check('Hide on the selected drawing: deselected, no toolbar left for an invisible drawing', !hid.sel && !hid.ftb && hid.hidden === 1, hid);
    // PS-10 / SM-06: dragging a drawing (pointer left on it) does not save the chart library's hover z-level.
    await drag(page, at(0.6, 0.5), at(0.62, 0.48));
    await sleep(900);
    const zs = ((await layoutOf('linear:SOLUSDT')) || { drawings: [] }).drawings.map((d) => d.z).filter((z) => z !== undefined);
    const hz = await kf.eval(`JSON.parse(${KL}.history.list[${KL}.history.pos]).map((d) => d.z).filter((z) => z !== undefined)`);
    check('saved and undo z-levels are the drawings\' own (not the hover level 2^53−1)', zs.every((z) => Math.abs(z) < 1e9) && hz.every((z) => Math.abs(z) < 1e9), { zs, hz });
    await moveAway(page);
    // SM-08: the zoom tool's documented gesture, a dragged box, zooms (the chart does not pan).
    const bs = () => kf.eval(`(() => { const b = ${KL}.chart.getBarSpace(); return typeof b === 'number' ? b : b.bar; })()`);
    const bs0 = await bs();
    await click(page, kf, `document.querySelector('#side .tool[data-tool=zoom]')`);
    await drag(page, at(0.3, 0.3), at(0.45, 0.6));
    const zm = await kf.eval(`({ tool: ${KL}.draw.tool, scroll: ${KL}.chart.isScrollEnabled(), boxes: ${KL}.chart.getOverlays({ groupId: 'tl-measure' }).length })`);
    const bs1 = await bs();
    check('zoom in: dragging a box zooms into it (bar space up), tool done, scrolling back on', bs1 > bs0 * 1.5 && zm.tool === 'cursor' && zm.scroll && zm.boxes === 0, { bs0, bs1, zm });
    await click(page, kf, `document.querySelector('#side .tool[data-tool=measure]')`);
    await drag(page, at(0.2, 0.3), at(0.3, 0.2));
    const ru = await kf.eval(`(() => { const o = ${KL}.chart.getOverlays({ groupId: 'tl-measure' })[0]; return { o: o ? o.name + ':' + o.currentStep : null, tool: ${KL}.draw.tool, scroll: ${KL}.chart.isScrollEnabled() }; })()`);
    check('ruler: a drag measures (as the toolbar and README say)', ru.o === 'tlMeasure:-1' && ru.tool === 'cursor' && ru.scroll, ru);
    await key(page, 'Escape');
    await kf.eval(`(() => { ${KL}.chart.setBarSpace(4.2); ${KL}.chart.scrollToRealTime(); return true; })()`);
    await sleep(400);
    // PS-02 / SEC-01: a long brush stroke (700 moves) is simplified to ≤ 500 points and kept.
    await pickTool('shapes', 'brush');
    {
      const a = at(0.05, 0.78);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
      for (let i = 1; i <= 700; i++) { const q = at(0.05 + i * 0.0006, 0.78 + 0.03 * Math.sin(i / 3)); await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, button: 'left', buttons: 1 }); }
      const z = at(0.47, 0.78);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: z.x, y: z.y, button: 'left', clickCount: 1 });
      await sleep(900);
    }
    const brushPts = ((await layoutOf('linear:SOLUSDT')) || { drawings: [] }).drawings.filter((d) => d.name === 'brush').map((d) => d.points.length);
    check('brush stroke of 700 moves: saved with ≤ 500 points', brushPts.length === 1 && brushPts[0] > 50 && brushPts[0] <= 500, brushPts);
    // PS-05 / SM-07 / SEC-03: a line drawn 60 ms before a reload is still saved (pagehide writes at once).
    await clickPt(at(0.95, 0.95));
    await key(page, 'h', 'KeyH', 72, 1);
    {
      const q = at(0.7, 0.88);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: q.x, y: q.y, button: 'left', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: q.x, y: q.y, button: 'left', clickCount: 1 });
    }
    await sleep(60);
    const hl0 = await count('horizontalStraightLine');
    await page.send('Page.reload', {});
    await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
    kf = await kframe('SOLUSDT');
    await until(kf, `${KS}.n > 100 && window.__tlKline.layoutRestored()`, 30000);
    const rl = await kf.eval(`${DR}.map((d) => d.name + ':' + d.points.length)`);
    check('a line drawn 60 ms before a reload survives it (with the path, brush and the rest)', hl0 === 2 && rl.filter((x) => x.startsWith('horizontalStraightLine:')).length === 2 && rl.includes('tlPath:4') && rl.some((x) => x.startsWith('brush:')) && rl.some((x) => x.startsWith('tlLongPosition:3')), { hl0, rl });
    // PS-06 / SEC-05: dragging a colour picker (150 input events) stores the final colour without hitting the sync quota.
    const quotaBefore = logs.filter((l) => /MAX_WRITE_OPERATIONS/.test(l.text)).length;
    await page.eval(HIDE_PROMOS);
    await click(page, kf, `document.querySelector('#tools [aria-label="Chart settings"]')`);
    await click(page, kf, `document.querySelector('.dlg .dtab[data-tab=canvas]')`);
    await kf.eval(`(async () => { const i = document.querySelector('.dlg input[data-key=background]'); for (let n = 0; n < 150; n++) { i.value = '#1' + (n % 10) + '3456'; i.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 8)); } i.value = '#123456'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await sleep(1500);
    const bgStored = await popup.eval(`chrome.storage.sync.get('tl_chart_settings_v1').then((g) => (g.tl_chart_settings_v1 || {}).background)`);
    const quota = logs.filter((l) => /MAX_WRITE_OPERATIONS/.test(l.text)).length - quotaBefore;
    await click(page, kf, dlgBtn('Reset to defaults'));
    await click(page, kf, dlgBtn('OK'));
    await sleep(1200);
    const bgReset = await popup.eval(`chrome.storage.sync.get('tl_chart_settings_v1').then((g) => (g.tl_chart_settings_v1 || {}).background)`);
    check('colour picker dragged (150 input events): final colour stored, no sync write-quota errors', bgStored === '#123456' && quota === 0 && bgReset === null, { bgStored, quota, bgReset });
    await kf.eval(`(() => { window.__tlKline.chart.removeOverlay({ groupId: 'tl-draw' }); return true; })()`);
    await sleep(800);
  }
  // SEC-02 / PS-03 / PS-01: two pages of one symbol, and a page that cannot reach the market API.
  {
    const KL = 'window.__tlKline';
    const DOGE = `chrome-extension://${extId}/pro.html?symbol=DOGEUSDT&category=linear&pd=5&vd=0`;
    const layoutOf = (k) => popup.eval(`chrome.storage.local.get('tl_kline_layouts_v1').then((g) => { const e = (g.tl_kline_layouts_v1 || {})[${JSON.stringify(k)}]; return e ? e.data : null; })`);
    const ready = (p) => until(p, `!!(${KL} && ${KL}.chart && ${KL}.chart.getDataList().length > 50 && ${KL}.layoutRestored())`, 40000);
    const paneIn = async (p) => {
      const b = await p.eval(`(() => { const r = document.getElementById('chart').getBoundingClientRect(); const b = ${KL}.chart.getSize('candle_pane', 'main'); return { x: r.left + b.left, y: r.top + b.top, w: b.width, h: b.height }; })()`);
      return (fx, fy) => ({ x: b.x + b.w * fx, y: b.y + b.h * fy });
    };
    const tap = async (p, pt) => { await mouse(p, pt.x, pt.y); await sleep(250); };
    await popup.eval(`chrome.storage.local.get('tl_kline_layouts_v1').then((g) => { const m = g.tl_kline_layouts_v1 || {}; delete m['linear:DOGEUSDT']; return chrome.storage.local.set({ tl_kline_layouts_v1: m }).then(() => true); })`);
    const pa = await openPage(DOGE);
    const pb = await openPage(DOGE);
    const okA = await ready(pa);
    const okB = await ready(pb);
    await pa.send('Page.bringToFront');
    const atA = await paneIn(pa);
    await tap(pa, atA(0.9, 0.9));
    await key(pa, 'h', 'KeyH', 72, 1);
    await tap(pa, atA(0.5, 0.4));
    await sleep(1200);
    const bShows = await until(pb, `${KL}.drawings().some((d) => d.name === 'horizontalStraightLine')`, 5000, 200);
    await pb.send('Page.bringToFront');
    await click(pb, null, `document.querySelector('#side .tool[data-tool=magnet]')`);
    await sleep(1200);
    const lay = await layoutOf('linear:DOGEUSDT');
    check('two pages of one symbol: B (open before A drew) toggling the magnet keeps A\'s line; B shows it live', okA && okB && lay && lay.drawings.some((d) => d.name === 'horizontalStraightLine') && lay.magnet !== 'normal' && bShows, lay && { drawings: lay.drawings.map((d) => d.name), magnet: lay.magnet, bShows });
    await closePage(pb);
    // A page that cannot load bars from the market API must not overwrite the saved layout.
    const blockStart = logs.length;
    const pc = await openPage(null);
    await pc.send('Network.setBlockedURLs', { urls: API_BLOCK_PATTERNS });
    await pc.send('Page.navigate', { url: DOGE });
    const failed = await until(pc, `/Could not load DOGEUSDT/.test((document.getElementById('state') || {}).textContent || '')`, 40000, 300);
    await click(pc, null, `document.querySelector('#bottom [data-scale=logarithm]')`);
    await sleep(1200);
    const lay2 = await layoutOf('linear:DOGEUSDT');
    check('market API unreachable: toggling log scale before the chart ever loaded does not wipe the saved drawings', failed && lay2 && lay2.drawings.some((d) => d.name === 'horizontalStraightLine') && lay2.scale !== 'logarithm', lay2 && { drawings: lay2.drawings.map((d) => d.name), scale: lay2.scale, failed });
    await closePage(pc);
    await closePage(pa);
    for (const l of logs.slice(blockStart)) if (l.ours && /could not load|failed on|unavailable|ERR_BLOCKED|Failed to fetch|blocked/i.test(l.text)) l.expected = true;
    await page.send('Page.bringToFront');
  }

  // ═════ A11. Price axis: stacked labels, bar-close countdown, drag / double-click / Alt+R, axis menus ═════
  step('A11 price axis');
  {
    const KL = 'window.__tlKline';
    const AX = await import(`${EXT}/src/axis.js`);
    await key(page, 'Escape');
    await key(page, 'Escape');
    await moveAway(page);
    await pset({ tvInterval: '30', tvChartType: 1, showMark: true, priceSource: 'last', theme: 'dark' });
    await until(kf, `(() => { const s = ${KS}; return s.period === 'minute30' && ${KL}.series().n > 100 && !${KL}.jump().loading && s.inds.includes('TL_MARK@candle_pane'); })()`, 20000);
    await kf.eval(`chrome.storage.sync.remove('tl_chart_settings_v1').then(() => true)`);
    await sleep(800);
    const dom = (pane, pos) => kf.eval(`(() => { const d = ${KL}.chart.getDom(${JSON.stringify(pane)}, ${JSON.stringify(pos)}); if (!d) return null; const r = d.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    const ptIn = async (pane, pos, fx, fy) => { const fo = await frameOffset(page); const b = await dom(pane, pos); return { x: fo.x + b.x + b.w * fx, y: fo.y + b.y + b.h * fy }; };
    const mv = (p, extra = {}) => page.send('Input.dispatchMouseEvent', Object.assign({ type: 'mouseMoved', x: p.x, y: p.y }, extra));
    const dragA = async (a, b, steps = 6) => {
      await mv(a);
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
      for (let i = 1; i <= steps; i++) await mv({ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }, { button: 'left', buttons: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
      await sleep(350);
    };
    const dbl = async (p) => {
      await mv(p);
      for (const n of [1, 2]) {
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: n });
        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: n });
      }
      await sleep(400);
    };
    const rclick = async (p) => {
      await mv(p);
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'right', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'right', clickCount: 1 });
      await sleep(400);
    };
    const LBL = (pane = 'candle_pane') => kf.eval(`${KL}.axisLabels(${JSON.stringify(pane)})`);
    const overlapping = (list, gap = 0) => {
      const v = list.filter((l) => !l.hidden).sort((a, b) => a.start - b.start);
      for (let i = 1; i < v.length; i++) if (v[i].start < v[i - 1].start + v[i - 1].size + gap - 0.01) return [v[i - 1].id, v[i].id];
      return null;
    };
    const AXST = `(() => { const k = ${KL}; const ax = k.chart.getYAxes({ paneId: 'candle_pane' })[0]; const r = ax.getRange(); const l = k.chart.getDataList(); const v = k.chart.getVisibleRange();
      return { auto: ax.getAutoCalcTickFlag(), from: r.from, to: r.to, name: ax.name, reverse: ax.reverse, bar: k.chart.getBarSpace().bar, mode: k.scale.mode, invert: k.scale.invert, scaleAuto: k.scale.auto,
        autoBtn: document.querySelector('#bottom [data-scale=auto]').classList.contains('is-active'), tool: k.draw.tool, n: l.length, realTo: v.realTo, to2: v.to }; })()`;
    const POPS = `(() => { const p = document.querySelector('.pop'); if (!p) return null; const r = p.getBoundingClientRect(); return { id: p.dataset.pop, fits: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      items: [...p.querySelectorAll('.item, .pop-title')].map((b) => (b.dataset.key ? b.dataset.key + '=' : '') + b.textContent.trim() + (b.classList.contains('is-active') ? '*' : '') + (b.classList.contains('is-on') ? '+' : '') + (b.disabled ? '(off)' : '')) }; })()`;
    const popKey = (k) => `document.querySelector('.pop .item[data-key=${k}]')`;
    const altHint = (await kf.eval(`/Mac/.test(navigator.platform)`)) ? '⌥R' : 'Alt+R';
    const addedInds = [];
    // Adds one with the indicators dialog, or removes it with its legend row's × (saved either way).
    const toggleInd = async (label) => {
      const name = label.split(' ')[0];
      const removed = await kf.eval(`(() => { const i = ${KL}.chart.getIndicators({ name: ${JSON.stringify(name)} })[0]; if (!i) return false; const x = document.querySelector('#legend .lg-row[data-id="' + i.id + '"] .lg-x'); if (x) x.click(); else ${KL}.chart.removeIndicator({ id: i.id }); return true; })()`);
      if (removed) return;
      await click(page, kf, barBtn('Indicators'));
      await kf.eval(`(() => { const b = document.querySelector('.dlg[data-dlg=indicators] .ind-row[data-name=' + ${JSON.stringify(JSON.stringify(name))} + ']'); if (b) b.click(); return !!b; })()`);
      await key(page, 'Escape');
    };
    const addInd = async (label) => {
      const has = await kf.eval(`${KL}.chart.getIndicators().some((i) => i.name === ${JSON.stringify(label.split(' ')[0])})`);
      if (has) return;
      await toggleInd(label);
      addedInds.push(label);
    };
    const setMode = (mode) => kf.eval(`(() => { const k = ${KL}; if (k.scale.mode === ${JSON.stringify(mode)}) return true; document.querySelector('#bottom [data-scale=' + (${JSON.stringify(mode)} === 'normal' ? k.scale.mode : ${JSON.stringify(mode)}) + ']').click(); return k.scale.mode; })()`);

    // 1. Stacked labels: last price (+ countdown), mark price, MA lines — none overlap, the last price stays on its line.
    await addInd('MA Moving Average');
    await sleep(1200);
    const styles = await kf.eval(`(() => { const s = ${KL}.chart.getStyles(); return { lastText: s.candle.priceMark.last.text.show, lastLine: s.candle.priceMark.last.line.show, ivm: s.indicator.lastValueMark.show, ext: s.candle.priceMark.last.extendTexts.length }; })()`);
    let L = await until(kf, `(() => { const l = ${KL}.axisLabels(); const last = l.find((x) => x.id === 'last'); return last && last.sub && l.some((x) => x.id === 'mark') && l.filter((x) => x.kind === 'indicator').length >= 3 ? l : null; })()`, 15000);
    const lastL = L && L.find((x) => x.id === 'last');
    check('the chart library\'s own last-price text and indicator value marks are off (drawn by the stacked layout); the last-price line stays', styles.lastText === false && styles.ivm === false && styles.lastLine === true && styles.ext === 0, styles);
    check('price axis shows last price (with countdown line), mark price and the MA lines\' last values (each in its colour)', L && lastL && L.some((x) => x.id === 'mark' && x.bg) && L.filter((x) => x.kind === 'indicator').every((x) => /^rgb\(/.test(x.bg)) && new Set(L.filter((x) => x.kind === 'indicator').map((x) => x.bg)).size >= 3, L && L.map((x) => [x.id, x.text, x.sub, Math.round(x.start), x.hidden]));
    // Crowd them: zoom the price axis out so MA, mark and last price sit within a few px.
    const yMid = await ptIn('candle_pane', 'yAxis', 0.5, 0.5);
    await dragA(yMid, { x: yMid.x, y: yMid.y + 160 });
    await sleep(500);
    L = await LBL();
    const crowded = L.filter((x) => !x.hidden);
    const wants = crowded.map((x) => x.want).sort((a, b) => a - b);
    const lastNow = L.find((x) => x.id === 'last');
    check('crowded (axis zoomed out): no two labels overlap, sorted by y and pushed apart; the last price is not moved', !overlapping(L, 1) && lastNow && !lastNow.moved && Math.abs(lastNow.pos - lastNow.want) < 0.5 && wants[wants.length - 1] - wants[0] < 60 && crowded.some((x) => x.moved), { overlap: overlapping(L, 1), labels: L.map((x) => [x.id, Math.round(x.want), Math.round(x.start), x.hidden]) });
    await shotClip(page, 'kline-axis-stacked', '[data-tl-overlay]');
    {
      const fo = await frameOffset(page);
      const b = await dom('candle_pane', 'yAxis');
      const lo = Math.max(...L.filter((x) => !x.hidden).map((x) => x.start + x.size));
      const hi = Math.min(...L.filter((x) => !x.hidden).map((x) => x.start));
      const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: fo.x + b.x - 140, y: fo.y + b.y + Math.max(0, hi - 40), width: b.w + 140, height: Math.min(b.h, lo - hi + 80), scale: 2 } });
      writeFileSync(`${OUT}/kline-axis-stacked-zoom.png`, Buffer.from(data, 'base64'));
      console.log('shot', `${OUT}/kline-axis-stacked-zoom.png`);
    }
    // 2. Countdown: the market API's clock, the bar's close, once a second.
    const clockReq = await kf.eval(`performance.getEntriesByType('resource').filter((e) => /\\/v5\\/market\\/time/.test(e.name)).length`);
    const c1 = await kf.eval(`(() => { const k = ${KL}; const l = k.chart.getDataList(); return { lastTs: l[l.length - 1].timestamp, now: Date.now() + k.clock().offset, clock: k.clock(), iv: k.view().interval }; })()`);
    const secs = (t) => (t || '').split(':').reduce((a, x) => a * 60 + Number(x), 0);
    const expC = AX.countdownText(c1.iv, c1.lastTs, c1.now);
    check('countdown "mm:ss" on 30m bars = the time left to the bar close on the market API\'s clock (GET /v5/market/time, ±2 s)', /^\d\d:\d\d$/.test(c1.clock.shown || '') && expC && Math.abs(secs(c1.clock.shown) - secs(expC)) <= 2 && Math.abs(c1.clock.offset) < 60000 && clockReq === 1 && c1.clock.timer, { shown: c1.clock.shown, expected: expC, offset: c1.clock.offset, timeReqs: clockReq });
    await sleep(1300);
    const c2 = await kf.eval(`${KL}.clock()`);
    check('… it ticks once a second (overlay-only redraw via the label overlay; no chart-library extendTexts timer)', c2.shown && c2.shown !== c1.clock.shown && secs(c1.clock.shown) - secs(c2.shown) >= 1 && secs(c1.clock.shown) - secs(c2.shown) <= 3, { before: c1.clock.shown, after: c2.shown });
    await kf.eval(`(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
    const hiddenTimer = (await kf.eval(`${KL}.clock()`)).timer;
    await kf.eval(`(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
    const backTimer = (await kf.eval(`${KL}.clock()`)).timer;
    check('… its timer stops while the page is hidden and resumes when it shows again', hiddenTimer === false && backTimer === true, { hiddenTimer, backTimer });
    const PERIOD = { '1W': 'week1', '1M': 'month1', '240': 'hour4', '1S': 'second1', '30': 'minute30' };
    const onPeriod = (iv) => until(kf, `(() => { const s = ${KS}; return s.period === ${JSON.stringify(PERIOD[iv])} && s.n > 3 && !document.querySelector('#state:not([hidden])'); })()`, 25000).then(() => sleep(1500));
    for (const [iv, re] of [['1W', /^(\d+d \d\dh|\d\d:\d\d:\d\d)$/], ['1M', /^(\d+d \d\dh|\d\d:\d\d:\d\d)$/], ['240', /^\d\d:\d\d:\d\d$/]]) {
      await pset({ tvInterval: iv });
      await onPeriod(iv);
      const got = await until(kf, `(() => { const k = ${KL}; if (k.view().interval !== ${JSON.stringify(iv)}) return null; const l = k.chart.getDataList(); const last = l[l.length - 1]; const lb = k.axisLabels().find((x) => x.id === 'last');
        return l.length > 3 && lb && lb.sub ? { lastTs: last.timestamp, now: Date.now() + k.clock().offset, sub: lb.sub } : null; })()`, 25000);
      const exp = got && AX.countdownText(iv, got.lastTs, got.now);
      const expStart = got && AX.barStart(iv, got.now);
      check(`countdown on ${iv} bars: "${got && got.sub}" — the live bar opens at the market's ${iv === '1W' ? 'Monday 00:00 UTC' : iv === '1M' ? '1st of the month 00:00 UTC' : '4h UTC'} boundary and closes at the next`, got && re.test(got.sub) && got.lastTs === expStart && (got.sub === exp || Math.abs(secs(got.sub) - secs(exp)) <= 2), got && { sub: got.sub, expected: exp, lastBar: new Date(got.lastTs).toISOString() });
    }
    await pset({ tvInterval: '1S' });
    await onPeriod('1S');
    const s1 = await until(kf, `(() => { const k = ${KL}; const lb = k.axisLabels().find((x) => x.id === 'last'); return k.view().interval === '1S' && k.chart.getDataList().length > 3 && lb ? { sub: lb.sub, timer: k.clock().timer } : null; })()`, 20000);
    check('no countdown on 1-second bars (and no timer)', s1 && s1.sub === null && s1.timer === false, s1);
    await pset({ tvInterval: '30' });
    await onPeriod('30');
    await until(kf, `(() => { const k = ${KL}; const lb = k.axisLabels().find((x) => x.id === 'last'); return k.view().interval === '30' && k.chart.getDataList().length > 100 && lb && lb.sub; })()`, 20000);
    await moveAway(page);
    await click(page, kf, barBtn('Bar replay'));
    if (!(await until(kf, `!!document.querySelector('.replay [data-pick=day]')`, 3000))) await click(page, kf, barBtn('Bar replay'));
    await until(kf, `!!document.querySelector('.replay [data-pick=day]')`, 3000);
    await click(page, kf, `document.querySelector('.replay [data-pick=day]')`);
    const rp = await until(kf, `(() => { const k = ${KL}; const lb = k.axisLabels().find((x) => x.id === 'last'); return k.replay.phase === 'on' && lb ? { sub: lb.sub, timer: k.clock().timer } : null; })()`, 10000);
    await click(page, kf, `document.querySelector('.replay .rp-exit')`);
    const back = await until(kf, `(() => { const k = ${KL}; const lb = k.axisLabels().find((x) => x.id === 'last'); return k.replay.phase === 'off' && k.chart.getDataList().length > 100 && lb && lb.sub ? { sub: lb.sub, timer: k.clock().timer } : null; })()`, 20000);
    check('bar replay: no countdown (the last bar is not the live one); back live it returns', rp && rp.sub === null && rp.timer === false && back && back.timer === true, { rp, back });

    // 3. Drag to scale: cursors, auto off, in every scale mode, with a drawing tool armed; the time axis zooms.
    await kf.eval(`(() => { ${KL}.chart.setBarSpace(4.2); return true; })()`);
    const curs = async () => {
      const fo = await frameOffset(page);
      const y = await dom('candle_pane', 'yAxis');
      const x = await dom('x_axis_pane', 'main');
      const yp = { x: y.x + y.w / 2, y: y.y + y.h / 2 };
      const xp = { x: x.x + x.w / 2, y: x.y + x.h / 2 };
      await mv({ x: fo.x + yp.x, y: fo.y + yp.y });
      await sleep(80);
      return kf.eval(`(() => { const c = (x, y) => getComputedStyle(document.elementFromPoint(x, y)).cursor; return { y: c(${yp.x}, ${yp.y}), x: c(${xp.x}, ${xp.y}), mode: document.getElementById('chart').dataset.cursor }; })()`);
    };
    const cur1 = await curs();
    await click(page, kf, `document.querySelector('#side .tool[data-tool=cursor] .arrow')`);
    await click(page, kf, `[...document.querySelectorAll('.pop.flyout .item')].find((b) => b.textContent.trim() === 'Dot')`);
    const cur2 = await curs();
    await click(page, kf, `document.querySelector('#side .tool[data-tool=cursor] .arrow')`);
    await click(page, kf, `[...document.querySelectorAll('.pop.flyout .item')].find((b) => b.textContent.trim() === 'Cross')`);
    await pickTool('lines', 'segment');
    const cur3 = await curs();
    check('cursors: ns-resize over the price axis, ew-resize over the time axis — also with the dot cursor and with a tool armed', [cur1, cur2, cur3].every((c) => c.y === 'ns-resize' && c.x === 'ew-resize') && cur2.mode === 'dot' && cur3.mode === 'draw', { cur1, cur2, cur3 });
    const dragRes = [];
    for (const mode of ['normal', 'percentage', 'logarithm']) {
      await setMode(mode);
      await kf.eval(`(() => { document.querySelector('#bottom [data-scale=auto]').click(); return true; })()`);
      if ((await kf.eval(`${KL}.draw.tool`)) !== 'segment') await pickTool('lines', 'segment');
      await sleep(300);
      const before = await kf.eval(AXST);
      const a = await ptIn('candle_pane', 'yAxis', 0.5, 0.4);
      await dragA(a, { x: a.x, y: a.y + 70 });
      const after = await kf.eval(AXST);
      const ov = await kf.eval(`${KL}.chart.getOverlays({ groupId: 'tl-draw' }).filter((o) => o.currentStep !== -1).map((o) => o.points.length)`);
      dragRes.push({ mode, ok: before.auto && after.mode === mode && !after.auto && !after.scaleAuto && !after.autoBtn && after.to - after.from > (before.to - before.from) * 1.05 && after.tool === 'segment', span: [+(before.to - before.from).toFixed(3), +(after.to - after.from).toFixed(3)], tool: after.tool, pending: ov });
    }
    check('dragging the price axis scales it and turns "auto" off — regular, percent and log, with the trend-line tool armed (the tool stays armed, no point placed)', dragRes.every((r) => r.ok), dragRes);
    await key(page, 'Escape');
    await setMode('normal');
    const bx0 = (await kf.eval(AXST)).bar;
    const xa = await ptIn('x_axis_pane', 'main', 0.5, 0.5);
    await dragA(xa, { x: xa.x - 160, y: xa.y });
    const bx1 = (await kf.eval(AXST)).bar;
    await dragA(xa, { x: xa.x + 220, y: xa.y });
    const bx2 = (await kf.eval(AXST)).bar;
    check('dragging the time axis changes the bar spacing (zoom): left → wider, right → narrower', bx1 !== bx0 && bx2 < bx1 && Math.abs(bx1 - bx0) > 0.3, { bx0, bx1, bx2 });

    // 4. Double-click reset, Alt+R.
    const yp = await ptIn('candle_pane', 'yAxis', 0.5, 0.5);
    await dragA(yp, { x: yp.x, y: yp.y + 60 });
    const manual = await kf.eval(AXST);
    await dbl(yp);
    const dAuto = await kf.eval(AXST);
    check('double-click on the price axis → auto-scale (as the "auto" button)', manual.auto === false && dAuto.auto === true && dAuto.scaleAuto && dAuto.autoBtn, { manual: manual.auto, after: dAuto.auto, btn: dAuto.autoBtn });
    await kf.eval(`(() => { ${KL}.chart.scrollByDistance(600); return true; })()`);
    await sleep(300);
    const scrolled = await kf.eval(AXST);
    await dbl(await ptIn('x_axis_pane', 'main', 0.4, 0.5));
    const dTime = await kf.eval(AXST);
    check('double-click on the time axis → default bar spacing (4.2 px) at the live bar', Math.abs(scrolled.bar - 4.2) > 0.2 && scrolled.realTo < scrolled.n - 20 && Math.abs(dTime.bar - 4.2) < 0.01 && dTime.realTo >= dTime.n - 1 && dTime.realTo <= dTime.n + 15, { before: [scrolled.bar, scrolled.realTo, scrolled.n], after: [dTime.bar, dTime.realTo] });
    await dragA(yp, { x: yp.x, y: yp.y - 50 });
    await kf.eval(`(() => { ${KL}.chart.setBarSpace(11); ${KL}.chart.scrollByDistance(500); return true; })()`);
    await sleep(300);
    await mv(await ptIn('candle_pane', 'main', 0.5, 0.5));
    await key(page, 'r', 'KeyR', 82, 1);
    const altR = await kf.eval(AXST);
    await key(page, 'R', 'KeyR', 82, 1 | 8);
    const altShiftR = await kf.eval(`${KL}.draw.tool`);
    await key(page, 'Escape');
    check('Alt+R resets the chart: auto-scale on, 4.2 px bars at the live bar; Alt+Shift+R still picks the rectangle', altR.auto && altR.autoBtn && Math.abs(altR.bar - 4.2) < 0.01 && altR.realTo >= altR.n - 1 && altShiftR === 'tlRectangle', { altR: [altR.auto, altR.bar, altR.realTo, altR.n], altShiftR });

    // 5. Axis menus.
    await rclick(await ptIn('candle_pane', 'yAxis', 0.5, 0.3));
    let pm = await kf.eval(POPS);
    check(`price-axis right-click menu: Reset price scale (${altHint}), Auto, Regular* / Percent / Logarithmic, Invert scale, Labels: last price, mark price, indicator values, symbol name tag, countdown (all on)`,
      pm && pm.id === 'axis-y' && pm.fits && pm.items.join('|') === `reset=Reset price scale${altHint}|auto=Auto (fits data to screen)+|normal=Regular*|percentage=Percent|logarithm=Logarithmic|invert=Invert scale|Labels|lastPriceLabel=Last price label+|markPriceLabel=Mark price label+|indicatorLabels=Indicator value labels+|seriesNameTag=Symbol name tag+|countdown=Countdown to bar close+`, pm);
    await shotClip(page, 'kline-axis-menu-price', '[data-tl-overlay]');
    await click(page, kf, popKey('lastPriceLabel'));
    pm = await kf.eval(POPS);
    const noLast = await LBL();
    check('… "Last price label" off: the menu stays open showing it off, the label is gone (countdown with it), chart settings updated', pm && pm.id === 'axis-y' && pm.items.includes('lastPriceLabel=Last price label') && !noLast.some((x) => x.id === 'last') && (await kf.eval(`${KL}.cs().lastPriceLabel`)) === false && pm.items.includes('countdown=Countdown to bar close+(off)'), { items: pm && pm.items, labels: noLast.map((x) => x.id) });
    await click(page, kf, popKey('markPriceLabel'));
    await click(page, kf, popKey('indicatorLabels'));
    const fewer = await LBL();
    check('… mark price and indicator value labels off too: nothing left on the price axis', fewer.length === 0, fewer.map((x) => x.id));
    await key(page, 'Escape');
    await sleep(900);
    const storedCs = await popup.eval(`chrome.storage.sync.get('tl_chart_settings_v1').then((g) => g.tl_chart_settings_v1 || null)`);
    await click(page, kf, `document.querySelector('.corner')`);
    const dlgT = await kf.eval(`Object.fromEntries([...document.querySelectorAll('.dlg .tgl')].map((t) => [t.dataset.key, t.getAttribute('aria-checked')]))`);
    check('the toggles are stored in tl_chart_settings_v1 (sync) and the settings dialog\'s Scales tab mirrors them', storedCs && storedCs.lastPriceLabel === false && storedCs.markPriceLabel === false && storedCs.indicatorLabels === false && dlgT.lastPriceLabel === 'false' && dlgT.markPriceLabel === 'false' && dlgT.indicatorLabels === 'false' && dlgT.countdown === 'true' && dlgT.seriesNameTag === 'true' && dlgT.drawingTimeLabels === 'true' && dlgT.invert === 'false', { storedCs: storedCs && { l: storedCs.lastPriceLabel, m: storedCs.markPriceLabel, i: storedCs.indicatorLabels }, dlgT });
    for (const k of ['lastPriceLabel', 'markPriceLabel', 'indicatorLabels']) await click(page, kf, `document.querySelector('.dlg .tgl[data-key=${k}]')`);
    await click(page, kf, dlgBtn('OK'));
    await rclick(await ptIn('candle_pane', 'yAxis', 0.5, 0.3));
    pm = await kf.eval(POPS);
    const relabeled = await LBL();
    check('… switched back on in the dialog: the menu shows them on and the labels are back', pm && ['lastPriceLabel=Last price label+', 'markPriceLabel=Mark price label+', 'indicatorLabels=Indicator value labels+'].every((x) => pm.items.includes(x)) && relabeled.some((x) => x.id === 'last') && relabeled.some((x) => x.id === 'mark'), pm && pm.items);
    // Series-name tag: its up/down pill left of the axis on the last-price line.
    const tagPx = async () => {
      await key(page, 'Escape');
      await moveAway(page);
      await sleep(400);
      const fo = await frameOffset(page);
      const b = await dom('candle_pane', 'yAxis');
      const lb = (await LBL()).find((x) => x.id === 'last');
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      const img = decodePng(Buffer.from(data, 'base64'));
      // The pill's white text (candles and the price line near it are green / red, never white).
      return countColor(img, '#ffffff', [fo.x + b.x - 96, fo.y + b.y + lb.want - 5, fo.x + b.x - 2, fo.y + b.y + lb.want + 5], 70);
    };
    const tagOn = await tagPx();
    await rclick(await ptIn('candle_pane', 'yAxis', 0.5, 0.3));
    await click(page, kf, popKey('seriesNameTag'));
    const tagOff = await tagPx();
    await rclick(await ptIn('candle_pane', 'yAxis', 0.5, 0.3));
    await click(page, kf, popKey('seriesNameTag'));
    check('"Symbol name tag" toggles the "SOLUSDT Perpetual" pill left of the axis on the last-price line (its white text, pixels)', tagOn > 25 && tagOff < 5, { tagOn, tagOff });
    // Scale mode and invert from the menu, saved with the symbol's layout.
    await rclick(await ptIn('candle_pane', 'yAxis', 0.5, 0.3));
    await click(page, kf, popKey('logarithm'));
    await rclick(await ptIn('candle_pane', 'yAxis', 0.5, 0.3));
    await click(page, kf, popKey('invert'));
    pm = await kf.eval(POPS);
    await key(page, 'Escape');
    await sleep(1200);
    let st = await kf.eval(AXST);
    let lay = await layoutOf('linear:SOLUSDT');
    const invL = await LBL();
    const invLast = invL.find((x) => x.id === 'last');
    const invY = await kf.eval(`(() => { const k = ${KL}; const ax = k.chart.getYAxes({ paneId: 'candle_pane' })[0]; return [ax.convertToPixel(ax.getRange().to), ax.convertToPixel(ax.getRange().from)]; })()`);
    check('menu → Logarithmic and Invert scale: log axis with highs at the bottom, saved with the symbol\'s layout (scale, invert)', st.mode === 'logarithm' && st.name === 'logarithm' && st.reverse === true && st.invert && pm.items.includes('invert=Invert scale+') && pm.items.includes('logarithm=Logarithmic*') && lay && lay.data.scale === 'logarithm' && lay.data.invert === true && invY[0] > invY[1] && invLast && !overlapping(invL, 1), { st: [st.mode, st.reverse], saved: lay && [lay.data.scale, lay.data.invert], invY });
    await shotClip(page, 'kline-axis-inverted', '[data-tl-overlay]');
    await page.send('Page.reload', {});
    await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
    kf = await kframe('SOLUSDT');
    await until(kf, `${KS}.n > 100 && window.__tlKline.layoutRestored()`, 30000);
    await sleep(1500);
    await page.eval(HIDE_PROMOS);
    st = await kf.eval(AXST);
    check('after reload: log scale and invert restored for the symbol', st.mode === 'logarithm' && st.reverse === true && st.invert === true, { mode: st.mode, reverse: st.reverse });
    await rclick(await ptIn('candle_pane', 'yAxis', 0.5, 0.3));
    await click(page, kf, popKey('invert'));
    await rclick(await ptIn('candle_pane', 'yAxis', 0.5, 0.3));
    await click(page, kf, popKey('normal'));
    await rclick(await ptIn('candle_pane', 'yAxis', 0.5, 0.3));
    await click(page, kf, popKey('auto'));
    const autoOffMenu = await kf.eval(AXST);
    await click(page, kf, popKey('auto'));
    const autoOnMenu = await kf.eval(AXST);
    await key(page, 'Escape');
    await sleep(900);
    lay = await layoutOf('linear:SOLUSDT');
    check('menu → Invert off, Regular; the Auto switch turns auto-scale off and on (with the bottom bar\'s "auto")', autoOffMenu.mode === 'normal' && autoOffMenu.reverse === false && !autoOffMenu.auto && !autoOffMenu.autoBtn && autoOnMenu.auto && autoOnMenu.autoBtn && lay && lay.data.invert === false && lay.data.scale === 'normal', { off: [autoOffMenu.auto, autoOffMenu.autoBtn], on: [autoOnMenu.auto, autoOnMenu.autoBtn], saved: lay && [lay.data.scale, lay.data.invert] });
    // Sub-pane labels: volume and MACD.
    await addInd('MACD MACD');
    const macd = await until(kf, `(() => { const l = ${KL}.axisLabels('tl_ind_MACD'); return l.length >= 3 ? l : null; })()`, 10000);
    const vol = await LBL('tl_volume');
    check('indicator panes: last-value labels on their own axes (volume + SMA, MACD lines and bar), colours as the lines, no overlaps', macd && macd.every((x) => x.kind === 'indicator') && !overlapping(macd, 1) && vol.some((x) => x.id === 'TL_VOL:volume') && vol.some((x) => x.id === 'TL_VOL:sma' && x.bg === 'rgb(33, 150, 243)') && !overlapping(vol, 1), { macd: macd && macd.map((x) => [x.id, x.text, x.bg]), vol: vol.map((x) => [x.id, x.text]) });
    await rclick(await ptIn('tl_ind_MACD', 'yAxis', 0.5, 0.5));
    pm = await kf.eval(POPS);
    check('an indicator pane\'s axis menu: Reset scale and the indicator value labels switch', pm && pm.id === 'axis-y-sub' && pm.items.join('|') === 'reset=Reset scale|Labels|indicatorLabels=Indicator value labels+', pm);
    await key(page, 'Escape');
    // Time axis: menu, and a selected drawing's labels kept apart (the crosshair's label wins).
    await rclick(await ptIn('x_axis_pane', 'main', 0.4, 0.5));
    pm = await kf.eval(POPS);
    check(`time-axis right-click menu: Reset time scale (${altHint}) and the drawing time labels switch`, pm && pm.id === 'axis-x' && pm.fits && pm.items.join('|') === `reset=Reset time scale${altHint}|Labels|drawingTimeLabels=Drawing time labels+`, pm);
    await shotClip(page, 'kline-axis-menu-time', '[data-tl-overlay]');
    await key(page, 'Escape');
    at = await paneAt();
    const bs = await kf.eval(`${KL}.chart.getBarSpace().bar`);
    await pickTool('lines', 'segment');
    const p1 = at(0.5, 0.35);
    await clickPt(p1);
    await clickPt({ x: p1.x + bs * 4, y: at(0.5, 0.6).y });
    await mv(await pointOf(page, kf, `document.querySelector('#bottom .clock')`)); // off the chart, inside the frame: no crosshair
    await sleep(400);
    let tl = await kf.eval(`${KL}.timeLabels()`);
    const allL = await LBL();
    let dl = allL.filter((x) => x.kind === 'drawing');
    const tOverlap = (list) => { const v = list.filter((l) => !l.hidden).sort((a, b) => a.start - b.start); return v.some((l, i) => i > 0 && l.start < v[i - 1].start + v[i - 1].size); };
    check('a selected trend line 4 bars long: its two time labels on the time axis are pushed apart (no overlap) and its prices are on the price axis', tl.length === 2 && tl.every((x) => !x.hidden) && !tOverlap(tl) && tl.some((x) => Math.abs(x.start + x.size / 2 - x.want) > 1) && dl.length === 2 && !overlapping(allL, 1), { tl: tl.map((x) => [x.text, Math.round(x.want), Math.round(x.start), x.size, x.hidden, x.cross]), dl: dl.map((x) => x.text), overlap: overlapping(allL, 1), all: allL.map((x) => [x.id, Math.round(x.start), x.size, x.hidden]) });
    await mv({ x: p1.x + bs * 4, y: at(0.5, 0.9).y });
    await sleep(400);
    tl = await kf.eval(`${KL}.timeLabels()`);
    const hidUnder = tl.filter((x) => x.hidden);
    check('… with the crosshair on the second point\'s bar: the crosshair\'s time label wins, the drawing label under it is hidden', hidUnder.length >= 1 && tl.every((x) => x.hidden || !x.cross || x.start + x.size <= x.cross[0] || x.start >= x.cross[1]), tl.map((x) => [x.text, Math.round(x.start), x.hidden, x.cross && x.cross.map(Math.round)]));
    await shotClip(page, 'kline-axis-time-labels', '[data-tl-overlay]');
    await rclick(await ptIn('x_axis_pane', 'main', 0.4, 0.5));
    await click(page, kf, popKey('drawingTimeLabels'));
    await key(page, 'Escape');
    await moveAway(page);
    await sleep(300);
    const tlOff = await kf.eval(`${KL}.timeLabels()`);
    await rclick(await ptIn('x_axis_pane', 'main', 0.4, 0.5));
    await click(page, kf, popKey('drawingTimeLabels'));
    await key(page, 'Escape');
    check('… "Drawing time labels" off hides them (on again restores)', tlOff.length === 0 && (await kf.eval(`${KL}.cs().drawingTimeLabels`)) === true, tlOff);
    await key(page, 'Escape');
    await moveAway(page);

    // 6. Themes, custom background, a narrow frame.
    await sleep(500);
    await shotClip(page, 'kline-axis-dark', '[data-tl-overlay]');
    await pset({ theme: 'light' });
    await until(kf, `${KS}.theme === 'light'`, 5000);
    await sleep(800);
    const lightL = await LBL();
    await shotClip(page, 'kline-axis-light', '[data-tl-overlay]');
    await popup.eval(`chrome.storage.sync.set({ tl_chart_settings_v1: Object.assign({}, ${JSON.stringify(await kf.eval(`${KL}.cs()`))}, { background: '#fff4d6' }) }).then(() => true)`);
    const bgMark = await until(kf, `(() => { const m = ${KL}.axisLabels().find((x) => x.id === 'mark'); return m && m.bg === '#fff4d6' ? m : null; })()`, 5000);
    await shotClip(page, 'kline-axis-light-custom-bg', '[data-tl-overlay]');
    check('light theme and a custom background: labels drawn (mark label on the chart background), still no overlaps', lightL.some((x) => x.id === 'last') && !overlapping(lightL, 1) && bgMark, { light: lightL.map((x) => x.id), bgMark: bgMark && bgMark.bg });
    await popup.eval(`chrome.storage.sync.remove('tl_chart_settings_v1').then(() => true)`);
    await pset({ theme: 'dark' });
    await page.eval(`(() => { const f = document.querySelector('iframe[data-tl-chart]'); f.dataset.w = f.style.width; f.style.width = '380px'; return true; })()`);
    await sleep(1500);
    const narrowL = await LBL();
    await rclick(await ptIn('candle_pane', 'yAxis', 0.5, 0.2));
    pm = await kf.eval(POPS);
    await shotClip(page, 'kline-axis-narrow', '[data-tl-overlay]');
    await key(page, 'Escape');
    await page.eval(`(() => { const f = document.querySelector('iframe[data-tl-chart]'); f.style.width = f.dataset.w || ''; return true; })()`);
    check('a narrow (380 px) chart frame: labels still apart, the price-axis menu fits inside the frame', narrowL.some((x) => x.id === 'last') && !overlapping(narrowL, 1) && pm && pm.id === 'axis-y' && pm.fits, { labels: narrowL.map((x) => [x.id, Math.round(x.start)]), fits: pm && pm.fits });
    // Leave the chart as the next sections expect it: the indicators and the drawing added here removed (saved).
    for (const label of addedInds) await toggleInd(label);
    await kf.eval(`(() => { const k = ${KL}; const ids = k.chart.getOverlays({ groupId: 'tl-draw', name: 'segment' }).map((o) => o.id); const last = ids.pop(); if (last) k.chart.removeOverlay({ id: last }); return true; })()`);
    await sleep(1200);
    const leftInds = await kf.eval(`${KL}.chart.getIndicators().map((i) => i.name)`);
    check('A11 leaves no indicator of its own behind', !leftInds.includes('MACD') && (addedInds.some((x) => x.startsWith('MA ')) ? !leftInds.includes('MA') : true), leftInds);
  }

  // ═════ B3. Parity batch: legend buttons + indicator settings, indicators dialog + our indicators, Baseline, emojis ═════
  {
    const KL = 'window.__tlKline';
    const IND = `${KL}.indicators()`;
    await key(page, 'Escape');
    await key(page, 'Escape');
    await moveAway(page);
    await pset({ tvInterval: '30', tvChartType: 1, showMark: true, priceSource: 'last', theme: 'dark' });
    await until(kf, `(() => { const s = ${KS}; return s.period === 'minute30' && ${KL}.series().n > 100 && !${KL}.jump().loading && s.inds.includes('TL_MARK@candle_pane'); })()`, 20000);
    const fo = () => frameOffset(page);
    // chrome.storage hands objects back with their keys sorted: compare stored data key-order-blind.
    const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((q) => [q, x[q]])) : x));
    const mv = (p) => page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    const clickAt = async (p, modifiers = 0) => {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x - 3, y: p.y, modifiers });
      await mv(p);
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers });
      await sleep(250);
    };
    const dragAt = async (a, b, steps = 8) => {
      await mv({ x: a.x - 3, y: a.y });
      await mv(a);
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
      for (let i = 1; i <= steps; i++) await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps, button: 'left', buttons: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
      await sleep(350);
    };
    const paneAt3 = async () => {
      const o = await fo();
      const b = await kf.eval(`(() => { const r = document.getElementById('chart').getBoundingClientRect(); const b = ${KL}.chart.getSize('candle_pane', 'main'); return { x: r.left + b.left, y: r.top + b.top, w: b.width, h: b.height }; })()`);
      return (fx, fy) => ({ x: o.x + b.x + b.w * fx, y: o.y + b.y + b.h * fy });
    };
    const rowOf = (id) => `document.querySelector('#legend .lg-row[data-id="${id}"]')`;
    const idsOf = (name) => kf.eval(`${KL}.chart.getIndicators({ name: ${JSON.stringify(name)} }).map((i) => i.id)`);
    const openInds = async () => {
      await click(page, kf, barBtn('Indicators'));
      return until(kf, `!!document.querySelector('.dlg[data-dlg=indicators]')`, 3000, 100);
    };
    const addVia = async (name) => {
      await openInds();
      await click(page, kf, `document.querySelector('.dlg[data-dlg=indicators] .ind-row[data-name="${name}"]')`);
      await key(page, 'Escape');
    };
    // Removes every user indicator with the toolbar's remove menu (the layout is saved).
    const clearInds = async () => {
      const n = await kf.eval(`${KL}.indicators().length + ${KL}.chart.getIndicators().filter((i) => /^TL_FX_/.test(i.name)).length`);
      if (!n) return;
      await click(page, kf, sideBtn('remove'));
      await click(page, kf, `[...document.querySelectorAll('.pop .item')].find((b) => /^Remove \\d+ indicator/.test(b.textContent))`);
      await sleep(300);
    };
    const layoutNow = () => popup.eval(`chrome.storage.local.get('tl_kline_layouts_v1').then((g) => { const e = (g.tl_kline_layouts_v1 || {})['linear:SOLUSDT']; return e ? e.data : null; })`);
    const reloadChart = async () => {
      await page.send('Page.reload', {});
      await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
      kf = await kframe('SOLUSDT');
      await until(kf, `${KS}.n > 100 && ${KL}.layoutRestored()`, 30000);
      await sleep(800);
      await page.eval(HIDE_PROMOS);
    };

    step('B3 legend');
    await clearInds();
    await addVia('MA');
    await addVia('BOLL');
    await addVia('RSI');
    let ma = (await idsOf('MA'))[0];
    const boll = (await idsOf('BOLL'))[0];
    const rsi = (await idsOf('RSI'))[0];
    check('three indicators added from the dialog: MA, BOLL on the price pane, RSI in its own pane', ma && boll && rsi && (await kf.eval(`${KL}.chart.getIndicators({ id: '${rsi}' })[0].paneId`)) === 'tl_ind_RSI', await kf.eval(IND));
    // Hover: the row's buttons show (eye, settings, more, ×), the other rows' stay hidden.
    const rowPt = await pointOf(page, kf, rowOf(ma));
    await mv({ x: rowPt.x - 30, y: rowPt.y });
    await sleep(250);
    const hov = await kf.eval(`(() => { const op = (r) => [...r.querySelectorAll('.lg-b, .lg-x')].map((b) => (b.dataset.act || 'x') + '=' + getComputedStyle(b).opacity); return { ma: op(${rowOf(ma)}), boll: op(${rowOf(boll)}), main: op(document.querySelector('#legend .lg-row[data-row=main]')) }; })()`);
    await shotClip(page, 'kline-b3-legend-hover', '[data-tl-overlay]');
    check('legend row on hover: eye, settings, more and × shown; other rows\' buttons hidden', hov.ma.join() === 'eye=1,settings=1,more=1,x=1' && hov.boll.every((x) => x.endsWith('=0')), hov);
    check('the main series row has eye and settings buttons', hov.main.map((x) => x.split('=')[0]).join() === 'eye,settings', hov.main);
    // Eye: hide / show.
    await click(page, kf, `${rowOf(ma)}.querySelector('.lg-b[data-act=eye]')`);
    let r = await kf.eval(`(() => { const i = ${KL}.chart.getIndicators({ id: '${ma}' })[0]; const row = ${rowOf(ma)}; return { vis: i.visible, cls: row && row.className, labels: ${KL}.axisLabels().filter((x) => /^MA/.test(x.id)).length, op: row && getComputedStyle(row.querySelector('.lg-title')).opacity }; })()`);
    check('eye hides MA: the row stays in the legend, dimmed; its axis labels go', r.vis === false && /is-hidden/.test(r.cls) && r.labels === 0 && Number(r.op) < 0.6, r);
    await click(page, kf, `${rowOf(ma)}.querySelector('.lg-b[data-act=eye]')`);
    await sleep(300);
    r = await kf.eval(`(() => ({ vis: ${KL}.chart.getIndicators({ id: '${ma}' })[0].visible, labels: ${KL}.axisLabels().filter((x) => /^MA/.test(x.id)).length }))()`);
    check('… and shows it again', r.vis === true && r.labels >= 1, r);
    // Main series eye.
    await click(page, kf, `document.querySelector('#legend .lg-row[data-row=main] .lg-b[data-act=eye]')`);
    r = await kf.eval(`(() => { const s = ${KL}.chart.getStyles().candle; return { hidden: ${KL}.seriesHidden(), up: s.bar.upColor, last: ${KL}.axisLabels().some((x) => x.id === 'last'), line: s.priceMark.last.line.show }; })()`);
    check('main series eye hides the candles (transparent), the last-price label and line; the scale stays', r.hidden && r.up === 'rgba(0, 0, 0, 0)' && !r.last && r.line === false, r);
    await click(page, kf, `document.querySelector('#legend .lg-row[data-row=main] .lg-b[data-act=eye]')`);
    r = await kf.eval(`(() => ({ hidden: ${KL}.seriesHidden(), last: ${KL}.axisLabels().some((x) => x.id === 'last') }))()`);
    check('… shown again', !r.hidden && r.last, r);
    await click(page, kf, `document.querySelector('#legend .lg-row[data-row=main] .lg-b[data-act=settings]')`);
    r = await kf.eval(`(() => { const d = document.querySelector('.dlg[data-dlg=settings]'); return d ? d.querySelector('.dtab[aria-selected=true]').dataset.tab : null; })()`);
    check('main series gear opens the chart settings', r === 'symbol', r);
    await key(page, 'Escape');
    // Inline parameter editing: the title opens the settings on Inputs.
    await click(page, kf, `${rowOf(ma)}.querySelector('.lg-edit')`);
    r = await kf.eval(`(() => { const d = document.querySelector('.dlg[data-dlg=indicator]'); if (!d) return null; return { title: d.querySelector('.dlg-title').textContent, tab: d.querySelector('.dtab[aria-selected=true]').dataset.tab, labels: [...d.querySelectorAll('.fld-l')].map((x) => x.textContent), values: [...d.querySelectorAll('input[data-param]')].map((x) => x.value) }; })()`);
    check('clicking "MA 5 10 30 60" in the legend opens "MA settings" on Inputs: Length 1…4 = 5 10 30 60', r && r.title === 'MA settings' && r.tab === 'inputs' && r.labels.slice(0, 4).join() === 'Length 1,Length 2,Length 3,Length 4' && r.values.join() === '5,10,30,60', r);
    await setVal('.dlg input[data-param="0"]', '20');
    await sleep(200);
    r = await kf.eval(`(() => ({ p: ${KL}.chart.getIndicators({ id: '${ma}' })[0].calcParams, t: ${rowOf(ma)}.querySelector('.lg-title').textContent }))()`);
    check('Length 1 → 20 applies live (calcParams, legend title)', r.p.join() === '20,10,30,60' && r.t === 'MA 20 10 30 60', r);
    await setVal('.dlg input[data-param="1"]', '0');
    r = await kf.eval(`(() => ({ p: ${KL}.chart.getIndicators({ id: '${ma}' })[0].calcParams, err: document.querySelector('.dlg .dlg-err').textContent, bad: document.querySelector('.dlg input[data-param="1"]').classList.contains('bad') }))()`);
    check('an invalid input (0) is refused with a message; nothing applied', r.p.join() === '20,10,30,60' && /Between 1 and 500/.test(r.err) && r.bad, r);
    await setVal('.dlg input[data-param="1"]', '2.5');
    r = await kf.eval(`(() => ({ p: ${KL}.chart.getIndicators({ id: '${ma}' })[0].calcParams, err: document.querySelector('.dlg .dlg-err').textContent }))()`);
    check('… a fraction for a length is refused too', r.p.join() === '20,10,30,60' && /whole number/.test(r.err), r);
    for (let i = 0; i < 3; i++) await click(page, kf, `document.querySelector('.dlg .dbtn[data-act=remove-line]')`);
    r = await kf.eval(`(() => ({ p: ${KL}.chart.getIndicators({ id: '${ma}' })[0].calcParams, figs: ${KL}.chart.getIndicators({ id: '${ma}' })[0].figures.length, inputs: document.querySelectorAll('.dlg input[data-param]').length }))()`);
    check('"Remove the last line" ×3 → MA 20 (one line)', r.p.join() === '20' && r.figs === 1 && r.inputs === 1, r);
    await page.eval(HIDE_PROMOS);
    await shotClip(page, 'kline-b3-ind-inputs', '[data-tl-overlay]');
    await click(page, kf, `document.querySelector('.dlg .dtab[data-tab=style]')`);
    await setVal('.dlg input[data-fig-color=ma1]', '#ff0000');
    await setVal('.dlg select[data-fig-width=ma1]', '3', 'change');
    await setVal('.dlg select[data-key=precision]', '1', 'change');
    await sleep(300);
    r = await kf.eval(`(() => { const i = ${KL}.chart.getIndicators({ id: '${ma}' })[0]; const lab = ${KL}.axisLabels().find((x) => x.id === 'MA:ma1'); return { line: i.styles.lines[0], prec: i.precision, legend: getComputedStyle(${rowOf(ma)}.querySelector('.lg-v')).color, val: ${rowOf(ma)}.querySelector('.lg-v').textContent, lab: lab && lab.bg }; })()`);
    await page.eval(HIDE_PROMOS);
    await shotClip(page, 'kline-b3-ind-style', '[data-tl-overlay]');
    check('Style tab: MA colour #ff0000, width 3, precision 1 → line style, legend value colour + decimals, axis label colour', r.line.color === '#ff0000' && r.line.size === 3 && r.prec === 1 && r.legend === 'rgb(255, 0, 0)' && /^\d+\.\d$/.test(r.val) && r.lab === 'rgb(255, 0, 0)', r);
    await key(page, 'Escape');
    // BOLL: StdDev 2.5, lower band hidden.
    await click(page, kf, `${rowOf(boll)}.querySelector('.lg-b[data-act=settings]')`);
    r = await kf.eval(`[...document.querySelectorAll('.dlg .fld-l')].map((x) => x.textContent).slice(0, 2).join()`);
    check('BOLL inputs: Length, StdDev', r === 'Length,StdDev', r);
    await setVal('.dlg input[data-param="1"]', '2.5');
    await click(page, kf, `document.querySelector('.dlg .dtab[data-tab=style]')`);
    const bollFigs = await kf.eval(`[...document.querySelectorAll('.dlg .ind-fig')].map((b) => b.dataset.fig).join()`);
    await click(page, kf, `document.querySelector('.dlg .ind-fig[data-fig=dn]')`);
    r = await kf.eval(`(() => { const i = ${KL}.chart.getIndicators({ id: '${boll}' })[0]; return { p: i.calcParams, figs: i.figures.map((f) => f.key), labels: ${KL}.axisLabels().filter((x) => /^BOLL/.test(x.id)).map((x) => x.id), vals: ${rowOf(boll)}.querySelectorAll('.lg-v').length }; })()`);
    check('BOLL StdDev 2.5 and its lower band hidden (no plot, legend value or axis label)', r.p.join() === '20,2.5' && bollFigs === 'up,mid,dn' && r.figs.join() === 'up,mid' && !r.labels.some((x) => /:dn$/.test(x)) && r.vals === 2, r);
    await key(page, 'Escape');
    // ⋯ menu: move to a new pane and back (settings kept).
    await click(page, kf, `${rowOf(ma)}.querySelector('.lg-b[data-act=more]')`);
    const moreItems = await kf.eval(`[...document.querySelectorAll('.pop .item .grow')].map((x) => x.textContent)`);
    await click(page, kf, popItem('Move to new pane'));
    ma = (await idsOf('MA'))[0];
    r = await kf.eval(`(() => { const i = ${KL}.chart.getIndicators({ id: '${ma}' })[0]; return { pane: i.paneId, p: i.calcParams, c: i.styles.lines[0].color }; })()`);
    check('⋯ → Move to new pane: MA 20 in a pane of its own, colour kept', moreItems.join() === 'Settings…,Hide,Move to new pane,Remove' && r.pane === 'tl_ind_MA' && r.p.join() === '20' && r.c === '#ff0000', { moreItems, r });
    await click(page, kf, `${rowOf(ma)}.querySelector('.lg-b[data-act=more]')`);
    await click(page, kf, popItem('Move to price pane'));
    ma = (await idsOf('MA'))[0];
    r = await kf.eval(`${KL}.chart.getIndicators({ id: '${ma}' })[0].paneId`);
    check('… Move to price pane brings it back', r === 'candle_pane', r);
    // A second MA (MA 200).
    await addVia('MA');
    const mas = await idsOf('MA');
    const ma2 = mas.find((x) => x !== ma);
    await click(page, kf, `${rowOf(ma2)}.querySelector('.lg-edit')`);
    for (let i = 0; i < 3; i++) await click(page, kf, `document.querySelector('.dlg .dbtn[data-act=remove-line]')`);
    await setVal('.dlg input[data-param="0"]', '200');
    await key(page, 'Escape');
    await sleep(300);
    r = await kf.eval(`(() => ({ mas: ${KL}.chart.getIndicators({ name: 'MA' }).map((i) => i.calcParams.join(' ')), rows: [...document.querySelectorAll('#legend .lg-row[data-name=MA] .lg-title')].map((x) => x.textContent), labels: ${KL}.axisLabels().filter((x) => /^MA/.test(x.id)).map((x) => x.id) }))()`);
    check('two MAs at once (MA 20 and MA 200): two legend rows, axis labels with ids of their own', mas.length === 2 && r.mas.join() === '20,200' && r.rows.join() === 'MA 20,MA 200' && r.labels.length === 2 && new Set(r.labels).size === 2, r);
    await click(page, kf, `${rowOf(rsi)}.querySelector('.lg-b[data-act=eye]')`);
    await sleep(1200);
    const before = await kf.eval(IND);
    const lay = await layoutNow();
    const red = before.find((i) => i.name === 'MA' && i.styles);
    check('saved in the symbol\'s layout: two MAs (one red, width 3, precision 1), BOLL 20 2.5 without its lower band, RSI hidden',
      lay && canon(lay.indicators) === canon(before) && before.length === 4 && before.filter((i) => i.name === 'MA').length === 2 && red && red.styles.ma1.color === '#ff0000' && red.styles.ma1.width === 3 && red.precision === 1 && before.some((i) => i.name === 'BOLL' && i.calcParams.join() === '20,2.5' && i.styles.dn.hidden === true) && before.some((i) => i.name === 'RSI' && i.visible === false), { before, stored: lay && lay.indicators });
    await reloadChart();
    r = await until(kf, `(() => { const l = ${IND}; return l.length === 4 ? l : null; })()`, 15000);
    const lgAfter = await kf.eval(`[...document.querySelectorAll('#legend .lg-row[data-row=indicator]')].map((x) => x.querySelector('.lg-title').textContent + (x.classList.contains('is-hidden') ? ' (hidden)' : ''))`);
    check('after reload: the same indicators with their parameters, styles, precision and visibility', JSON.stringify(r) === JSON.stringify(before), { before, after: r });
    check('… legend: MA 20, BOLL 20 2.5, MA 200, RSI 6 12 24 (hidden)', ['MA 20', 'BOLL 20 2.5', 'MA 200', 'RSI 6 12 24 (hidden)'].every((x) => lgAfter.includes(x)), lgAfter);
    // Templates carry them; a template saved before (without the new fields) applies as before.
    await openPopOf('Templates', 'templates');
    await click(page, kf, popItem('Save template…'));
    await setVal('.dlg input', 'B3 setup');
    await click(page, kf, dlgBtn('Save'));
    const tpl = await until(popup, `chrome.storage.local.get('tl_kline_templates_v1').then((g) => Object.values(g.tl_kline_templates_v1 || {}).find((t) => t.name === 'B3 setup') || null)`, 5000);
    check('template saved with the indicators\' new fields (and without the favourites)', tpl && canon(tpl.data.indicators) === canon(before) && !('favIndicators' in tpl.data.chart) && tpl.data.chart.baselinePct === 50, tpl && tpl.data);
    await popup.eval(`chrome.storage.local.get('tl_kline_templates_v1').then((g) => { const m = g.tl_kline_templates_v1 || {}; m.toldb3tpl = { name: 'Old 1.2 template', ts: 1, data: { v: 1, indicators: [{ name: 'EMA', main: true, calcParams: [20, 50, 200] }, { name: 'MACD', main: false, calcParams: [12, 26, 9] }], formulas: [], chartType: 1, priceSource: 'last', showMark: true, scale: 'normal', chart: { upColor: null, timezone: 'UTC' } } }; return chrome.storage.local.set({ tl_kline_templates_v1: m }).then(() => true); })`);
    await openPopOf('Templates', 'templates');
    await click(page, kf, `[...document.querySelectorAll('.pop .trow .item')].find((b) => b.textContent === 'Old 1.2 template')`);
    r = await until(kf, `(() => { const l = ${IND}; return l.length === 2 && l[0].name === 'EMA' ? l : null; })()`, 8000);
    check('an old template (no visibility / styles) applies as before: EMA 20 50 200 + MACD, both shown, default looks', r && JSON.stringify(r) === JSON.stringify([{ name: 'EMA', main: true, calcParams: [20, 50, 200] }, { name: 'MACD', main: false, calcParams: [12, 26, 9] }]), r);
    await openPopOf('Templates', 'templates');
    await click(page, kf, `[...document.querySelectorAll('.pop .trow .item')].find((b) => b.textContent === 'B3 setup')`);
    r = await until(kf, `(() => { const l = ${IND}; return l.length === 4 ? l : null; })()`, 8000);
    check('applying "B3 setup" restores the four indicators exactly', JSON.stringify(r) === JSON.stringify(before), r);
    // An old layout (1.2.0 shape) loads unchanged (after the page's own pending save of the template).
    await sleep(1500);
    await popup.eval(`chrome.storage.local.get('tl_kline_layouts_v1').then((g) => { const m = g.tl_kline_layouts_v1 || {}; m['linear:SOLUSDT'] = { ts: Date.now(), data: { v: 1, drawings: [], indicators: [{ name: 'MA', main: true, calcParams: [5, 10, 30, 60] }, { name: 'RSI', main: false, calcParams: [14] }], formulas: [], scale: 'normal', magnet: 'normal', locked: false, hidden: false, stay: false } }; return chrome.storage.local.set({ tl_kline_layouts_v1: m }).then(() => true); })`);
    await reloadChart();
    r = await until(kf, `(() => { const l = ${IND}; return l.length === 2 ? l : null; })()`, 15000);
    check('a layout saved before this version (indicators without the new fields) loads unchanged', JSON.stringify(r) === JSON.stringify([{ name: 'MA', main: true, calcParams: [5, 10, 30, 60] }, { name: 'RSI', main: false, calcParams: [14] }]) && !(await kf.eval(`${KL}.seriesHidden()`)), r);
    for (const t of ['B3 setup', 'Old 1.2 template']) await popup.eval(`chrome.storage.local.get('tl_kline_templates_v1').then((g) => { const m = g.tl_kline_templates_v1 || {}; for (const k of Object.keys(m)) if (m[k].name === ${JSON.stringify(t)}) delete m[k]; return chrome.storage.local.set({ tl_kline_templates_v1: m }).then(() => true); })`);

    step('B3 indicators dialog');
    await openInds();
    r = await kf.eval(`(() => { const d = document.querySelector('.dlg[data-dlg=indicators]'); return { focus: document.activeElement && document.activeElement.classList.contains('ind-search'), cats: [...d.querySelectorAll('.ind-cat')].map((c) => c.textContent), on: [...d.querySelectorAll('.ind-row.is-on')].map((x) => x.dataset.name), n: d.querySelectorAll('.ind-row').length }; })()`);
    check('dialog: search box focused, categories All / Trend (main pane) / Oscillators / Volume / Volatility / Custom formulas / Favourites, check marks on MA and RSI, 42 indicators', r.focus && r.cats.join() === 'All,Trend (main pane),Oscillators,Volume,Volatility,Custom formulas,Favourites' && r.on.join() === 'MA,RSI' && r.n === 42, r);
    await page.send('Input.insertText', { text: 'stoch' });
    await sleep(300);
    r = await kf.eval(`[...document.querySelectorAll('.dlg .ind-row')].map((x) => x.dataset.name + (x.classList.contains('is-active') ? '*' : ''))`);
    await page.eval(HIDE_PROMOS);
    await shotClip(page, 'kline-b3-ind-dialog-search', '[data-tl-overlay]');
    check('typing "stoch" filters by short and full name: Stoch*, Stoch RSI, KDJ', r.join() === 'TL_STOCH*,TL_STOCHRSI,KDJ', r);
    await key(page, 'ArrowDown', 'ArrowDown', 40);
    r = await kf.eval(`[...document.querySelectorAll('.dlg .ind-row')].findIndex((x) => x.classList.contains('is-active'))`);
    await key(page, 'Enter', 'Enter', 13);
    await sleep(300);
    const on = await kf.eval(`[...document.querySelectorAll('.dlg .ind-row.is-on')].map((x) => x.dataset.name)`);
    check('↓ then Enter adds Stoch RSI (check mark), the dialog stays open', r === 1 && (await idsOf('TL_STOCHRSI')).length === 1 && on.includes('TL_STOCHRSI') && (await kf.eval(`!!document.querySelector('.dlg[data-dlg=indicators]')`)), { r, on });
    await key(page, 'ArrowUp', 'ArrowUp', 38);
    r = await kf.eval(`[...document.querySelectorAll('.dlg .ind-row')].findIndex((x) => x.classList.contains('is-active'))`);
    check('↑ moves back up', r === 0, r);
    await setVal('.dlg .ind-search', 'super trend');
    r = await kf.eval(`[...document.querySelectorAll('.dlg .ind-row')].map((x) => x.dataset.name)`);
    check('"super trend" (words of the name) finds Supertrend', r[0] === 'TL_SUPERTREND', r);
    await click(page, kf, `document.querySelector('.dlg .ind-row[data-name=TL_SUPERTREND] .star')`);
    await setVal('.dlg .ind-search', '');
    await click(page, kf, `document.querySelector('.dlg .ind-cat[data-cat=fav]')`);
    r = await kf.eval(`[...document.querySelectorAll('.dlg .ind-row')].map((x) => x.dataset.name)`);
    await sleep(1000);
    const csFav = await popup.eval(`chrome.storage.sync.get('tl_chart_settings_v1').then((g) => (g.tl_chart_settings_v1 || {}).favIndicators || null)`);
    check('☆ favourite: Supertrend under Favourites, stored in tl_chart_settings_v1 (sync)', r.join() === 'TL_SUPERTREND' && csFav && csFav.join() === 'TL_SUPERTREND', { r, csFav });
    await click(page, kf, `document.querySelector('.dlg .ind-cat[data-cat=volume]')`);
    r = await kf.eval(`[...document.querySelectorAll('.dlg .ind-row')].map((x) => x.dataset.name)`);
    check('Volume category: VOL, OBV, VR, EMV, PVT, MFI, CMF', r.join() === 'VOL,OBV,VR,EMV,PVT,TL_MFI,TL_CMF', r);
    await click(page, kf, `document.querySelector('.dlg .ind-cat[data-cat=trend]')`);
    r = await kf.eval(`[...document.querySelectorAll('.dlg .ind-row')].map((x) => x.dataset.name)`);
    check('Trend category: the price-pane trend indicators incl. VWAP, Supertrend, Ichimoku, WMA, HMA, VWMA, Pivots', ['MA', 'EMA', 'SAR', 'TL_VWAP', 'TL_SUPERTREND', 'TL_ICHIMOKU', 'TL_WMA', 'TL_HMA', 'TL_VWMA', 'TL_PIVOTS'].every((n) => r.includes(n)) && !r.includes('RSI'), r);
    await click(page, kf, `document.querySelector('.dlg .ind-cat[data-cat=fx]')`);
    await click(page, kf, `document.querySelector('.dlg .ind-row[data-fx=new]')`);
    r = await kf.eval(`!!document.querySelector('.dlg[data-dlg=formula]')`);
    check('Custom formulas → "New custom formula…" opens the formula dialog', r, r);
    await key(page, 'Escape');
    await openInds();
    await key(page, 'Escape');
    check('Esc closes the indicators dialog', !(await kf.eval(`!!document.querySelector('.dlg')`)));
    // Every one of ours, on the chart, finite. Legend rows and axis labels first in two groups (the
    // chart frame in the site's page is too small for the price pane plus six indicator panes).
    const FIN = (skip = []) => `(() => { const c = ${KL}.chart; const n = c.getDataList().length; const out = {};
      for (const i of c.getIndicators()) { if (!/^TL_/.test(i.name) || /^TL_(TAG|MARK|VOL|FX_\\d+)$/.test(i.name)) continue;
        const last = i.result[n - 1] || {}; const vals = i.figures.map((f) => last[f.key]).filter((v) => v !== undefined);
        const bad = i.result.some((r) => r && Object.values(r).some((v) => typeof v === 'number' && !Number.isFinite(v)));
        out[i.name] = { len: i.result.length === n, finite: vals.length > 0 && vals.every(Number.isFinite), bad, row: !!document.querySelector('#legend .lg-row[data-id="' + i.id + '"]') }; }
      return out; })()`;
    const CAT = await kf.eval(`${KL}.catalog.filter((d) => d.custom).map((d) => [d.name, d.main])`);
    const OURS = CAT.map((x) => x[0]);
    const addMany = async (names) => {
      await openInds();
      for (const nm of names) await kf.eval(`document.querySelector('.dlg .ind-row[data-name="${nm}"]').click()`);
      await key(page, 'Escape');
      await sleep(800);
    };
    const LBLS = `(() => { const out = {}; for (const p of ${KL}.chart.getPaneOptions()) if (p.id !== 'x_axis_pane') out[p.id] = ${KL}.axisLabels(p.id).filter((x) => x.kind === 'indicator' && !x.hidden).length; return out; })()`;
    const subs = CAT.filter((x) => !x[1]).map((x) => x[0]);
    let lbl = null;
    for (const group of [subs.slice(0, 3), subs.slice(3)]) {
      await clearInds();
      await addMany(group);
      r = await until(kf, `(() => { const o = ${FIN()}; return Object.keys(o).length === ${group.length} && Object.values(o).every((x) => x.len && x.finite && !x.bad && x.row) ? o : null; })()`, 10000);
      lbl = await kf.eval(LBLS);
      check(`own-pane indicators ${group.join(', ')}: finite last values, legend rows, last values on their axes`, r && group.every((nm) => lbl[`tl_ind_${nm}`] >= 1), { r: r || (await kf.eval(FIN())), lbl });
    }
    await clearInds();
    const mains = CAT.filter((x) => x[1]).map((x) => x[0]);
    await addMany(mains);
    r = await until(kf, `(() => { const o = ${FIN()}; return Object.keys(o).length === ${mains.length} && Object.values(o).every((x) => x.len && x.finite && !x.bad && x.row) ? o : null; })()`, 10000);
    lbl = await kf.eval(LBLS);
    check(`our ${mains.length} price-pane indicators (VWAP, Supertrend, Ichimoku, Donchian, Keltner, WMA, HMA, VWMA, Pivots): finite last values, legend rows, stacked axis labels`, r && lbl.candle_pane >= 4, { r: r || (await kf.eval(FIN())), lbl });
    await addMany(subs);
    r = await until(kf, `(() => { const o = ${FIN()}; return Object.keys(o).length === ${OURS.length} && Object.values(o).every((x) => x.len && x.finite && !x.bad) ? o : null; })()`, 10000);
    check(`all ${OURS.length} of ours at once (30m): finite`, r, r || (await kf.eval(FIN())));
    await sleep(3000); // live ticks meanwhile
    r = await kf.eval(`(() => { const s = ${KS}; const o = ${FIN()}; return { ok: Object.values(o).every((x) => x.len && x.finite && !x.bad), last: s.last.close, n: s.n }; })()`);
    check('… still finite on live updates (result length = bars)', r.ok, r);
    await pset({ tvChartType: 8 });
    await until(kf, `(() => { const s = ${KS}; return s.view.chartType === 8 && s.n > 100; })()`, 15000);
    await sleep(800);
    r = await until(kf, `(() => { const o = ${FIN()}; return Object.values(o).every((x) => x.len && x.finite && !x.bad) ? o : null; })()`, 10000);
    check('… on Heikin Ashi bars too', r, r || (await kf.eval(FIN())));
    await pset({ tvChartType: 1, tvInterval: '1S' });
    await until(kf, `(() => { const s = ${KS}; return s.period === 'second1' && ${KL}.series().n > 100 && !${KL}.jump().loading; })()`, 25000);
    await sleep(800);
    r = await until(kf, `(() => { const o = ${FIN()}; const v = Object.entries(o).filter(([k]) => k !== 'TL_PIVOTS'); return v.every(([, x]) => x.len && x.finite && !x.bad) && o.TL_PIVOTS && o.TL_PIVOTS.len && !o.TL_PIVOTS.bad ? o : null; })()`, 10000);
    check('… on 1 s bars (Pivots: no previous full day in 1 s history, so no levels — and no errors)', r, r || (await kf.eval(FIN())));
    await pset({ tvInterval: '30' });
    await until(kf, `(() => { const s = ${KS}; return s.period === 'minute30' && ${KL}.series().n > 100 && !${KL}.jump().loading; })()`, 20000);
    await kf.eval(`(() => { const c = ${KL}.chart; for (const i of c.getIndicators()) if (/^TL_/.test(i.name) && !/^TL_(TAG|MARK|VOL|ICHIMOKU|SUPERTREND)$/.test(i.name)) c.removeIndicator({ id: i.id }); return true; })()`);
    await sleep(1000);
    await moveAway(page);
    await page.eval(HIDE_PROMOS);
    await shotClip(page, 'kline-b3-ichimoku-supertrend', '[data-tl-overlay]');
    r = await kf.eval(`(() => { const c = ${KL}.chart; const i = c.getIndicators({ name: 'TL_ICHIMOKU' })[0]; const s = c.getIndicators({ name: 'TL_SUPERTREND' })[0]; const n = c.getDataList().length; const last = s.result[n - 1]; return { cloud: i.result.filter((x) => Number.isFinite(x.spanA) && Number.isFinite(x.spanB)).length, st: last && (Number.isFinite(last.up) || Number.isFinite(last.down)), dir: last && last.dir }; })()`);
    check('Ichimoku (with its cloud spans) + Supertrend on the chart', r.cloud > 100 && r.st && (r.dir === 1 || r.dir === -1), r);
    // The cloud runs d − 1 = 25 bars past the last bar: "now" leaves that room, and the cloud is drawn there.
    // The floating "Scroll to the latest bar" shows once the last bar is out of view.
    await kf.eval(`(() => { ${KL}.chart.scrollByDistance(800); return true; })()`);
    await until(kf, `${KL}.toLatest()`, 5000);
    await click(page, kf, `document.querySelector('[aria-label="Scroll to the latest bar"]')`);
    await sleep(600);
    r = await kf.eval(`(() => { const k = ${KL}; const c = k.chart; const n = c.getDataList().length; const vr = c.getVisibleRange(); const i = c.getIndicators({ name: 'TL_ICHIMOKU' })[0];
      const ah = k.ichimokuAhead(i.id); const bs = c.getBarSpace().bar; const w = c.getSize('candle_pane', 'main').width;
      // The bar ahead with the widest cloud, a point midway between the spans, and what the canvases hold there
      // (not under the "SOLUSDT Perpetual" tag at the right end of the last-price line, which is drawn over the cloud).
      // Not the last bar ahead either: the cloud ends at that bar, so a point there sits on its edge.
      const tagY = c.convertToPixel({ value: c.getDataList()[n - 1].close }, { paneId: 'candle_pane' }).y;
      const underTag = (j, x) => c.convertToPixel({ dataIndex: n + j }, { paneId: 'candle_pane' }).x >= w - 100 && Math.abs(c.convertToPixel({ value: (x.spanA + x.spanB) / 2 }, { paneId: 'candle_pane' }).y - tagY) <= 9;
      let best = -1, gap = 0; ah.forEach((x, j) => { if (j < 3 || j >= ah.length - 1 || !Number.isFinite(x.spanA) || !Number.isFinite(x.spanB) || underTag(j, x)) return; const g = Math.abs(c.convertToPixel({ value: x.spanA }, { paneId: 'candle_pane' }).y - c.convertToPixel({ value: x.spanB }, { paneId: 'candle_pane' }).y); if (g > gap) { gap = g; best = j; } });
      const looks = k.figureLooks(i.id); const col = (key) => looks.find((f) => f.key === key).color;
      const hex = (h) => [1, 3, 5].map((o) => parseInt(h.slice(o, o + 2), 16));
      let px = null, hit = false;
      if (best >= 0) {
        const x = ah[best]; const p = c.convertToPixel({ dataIndex: n + best, value: (x.spanA + x.spanB) / 2 }, { paneId: 'candle_pane' });
        const b = c.getSize('candle_pane', 'main'); const root = c.getDom().getBoundingClientRect(); const cx = root.left + b.left + p.x, cy = root.top + b.top + p.y;
        const want = hex(x.spanA >= x.spanB ? col('spanA') : col('spanB'));
        for (const cv of c.getDom().querySelectorAll('canvas')) { const rc = cv.getBoundingClientRect(); if (cx < rc.left || cx >= rc.right || cy < rc.top || cy >= rc.bottom) continue;
          const d = cv.getContext('2d').getImageData(Math.floor((cx - rc.left) * cv.width / rc.width), Math.floor((cy - rc.top) * cv.height / rc.height), 1, 1).data;
          if (d[3] > 0) { px = Array.from(d); if (d.every((v, q) => q === 3 || Math.abs(v - want[q]) < 40)) hit = true; } }
      }
      return { n, realTo: vr.realTo, ahead: ah.length, finite: ah.filter((x) => Number.isFinite(x.spanA) && Number.isFinite(x.spanB)).length, margin: k.rightMargin(), bs, w, best, gap, px, hit }; })()`);
    const room = r.realTo - r.n;
    check('Ichimoku: "now" leaves room for the 25 bars ahead, and the cloud is drawn there in its colours', r.ahead === 25 && r.finite === 25 && r.margin.ahead === 25 && (room >= 25 || room * r.bs >= r.w / 2 - r.bs) && r.hit, Object.assign({ room }, r));
    await moveAway(page);
    await shotClip(page, 'kline-b3-ichimoku-ahead', '[data-tl-overlay]');
    await clearInds();
    await openInds();
    await click(page, kf, `document.querySelector('.dlg .ind-cat[data-cat=fav]')`);
    await click(page, kf, `document.querySelector('.dlg .ind-row[data-name=TL_SUPERTREND] .star')`);
    await key(page, 'Escape');

    step('B3 baseline');
    await pset({ showMark: false });
    await until(kf, `!${KS}.inds.includes('TL_MARK@candle_pane')`, 8000);
    await click(page, kf, barBtn('Chart type'));
    const icon = await kf.eval(`(() => { const b = [...document.querySelectorAll('.pop .item')].find((x) => x.textContent.trim() === 'Baseline'); return b ? !!b.querySelector('svg') : null; })()`);
    await click(page, kf, popItem('Baseline'));
    r = await until(kf, `(() => { const s = ${KS}; const b = ${KL}.baseline(); const h = ${KL}.chart.getSize('candle_pane', 'main').height; return s.view.chartType === 10 && s.type === 'area' && Number.isFinite(b.value) ? { b, h, view: s.view.chartType } : null; })()`, 8000);
    check('chart type → Baseline (with its icon): an area series made invisible, the baseline drawn over it; tvChartType 10 saved', icon && r && (await stored()).tvChartType === 10, r);
    check('… base level at 50 % of the visible price range (the pane\'s middle)', r && Math.abs(r.b.y - r.h / 2) < 1 && r.b.pct === 50, r && r.b);
    await moveAway(page);
    await sleep(600);
    const pix = async () => {
      const o = await fo();
      const pb = await kf.eval(`(() => { const c = ${KL}.chart; const root = document.getElementById('chart').getBoundingClientRect(); const b = c.getSize('candle_pane', 'main'); const l = c.getDataList(); const k = l[l.length - 1];
        return [root.left + b.left, root.top + b.top, b.width, b.height, ${KL}.baseline().y, c.convertToPixel({ timestamp: k.timestamp, value: k.close }, { paneId: 'candle_pane' }).y]; })()`);
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      const img = decodePng(Buffer.from(data, 'base64'));
      const x0 = o.x + pb[0];
      const y0 = o.y + pb[1];
      const yb = y0 + pb[4];
      const yl = y0 + pb[5]; // the dotted last-price line (in the last bar's colour) is left out
      const W = pb[2] - 150; // … and the symbol tag at the right end
      const cnt = (hex, top, bot) => countColor(img, hex, [x0, top, x0 + W, Math.min(bot, yl - 3)], 12) + countColor(img, hex, [x0, Math.max(top, yl + 4), x0 + W, bot], 12);
      return { upAbove: cnt('#20b26c', y0 + 30, yb - 1), upBelow: cnt('#20b26c', yb + 2, y0 + pb[3]), downBelow: cnt('#ef454a', yb + 2, y0 + pb[3]), downAbove: cnt('#ef454a', y0 + 30, yb - 1) };
    };
    const px = await pix();
    check('pixels: the line is green (#20b26c) above the base level and red (#ef454a) below it', px.upAbove > 30 && px.downBelow > 30 && px.upBelow < px.upAbove / 4 && px.downAbove < px.downBelow / 4, px);
    await page.eval(HIDE_PROMOS);
    await shotClip(page, 'kline-b3-baseline-dark', '[data-tl-overlay]');
    const v0 = (await kf.eval(`${KL}.baseline()`)).value;
    await kf.eval(`(() => { ${KL}.chart.setBarSpace(12); return true; })()`);
    await sleep(500);
    const v1 = (await kf.eval(`${KL}.baseline()`)).value;
    await kf.eval(`(() => { ${KL}.chart.scrollByDistance(-400); return true; })()`);
    await sleep(500);
    const v2 = (await kf.eval(`${KL}.baseline()`)).value;
    check('the base level is recomputed as the chart zooms and scrolls (visible range changes)', Number.isFinite(v0) && Number.isFinite(v1) && Number.isFinite(v2) && (v1 !== v0 || v2 !== v1), { v0, v1, v2 });
    await kf.eval(`(() => { ${KL}.resetView(); return true; })()`);
    await click(page, kf, barBtn('Chart settings'));
    const blIn = await kf.eval(`!!document.querySelector('.dlg input[data-key=baselinePct]')`);
    await setVal('.dlg input[data-key=baselinePct]', '25');
    await sleep(300);
    r = await kf.eval(`(() => { const b = ${KL}.baseline(); const h = ${KL}.chart.getSize('candle_pane', 'main').height; return { b, h, cs: ${KL}.cs().baselinePct }; })()`);
    check('chart settings → Baseline base level 25 %: the level moves to a quarter of the range from the bottom', blIn && r.cs === 25 && Math.abs(r.b.y - r.h * 0.75) < 1, r);
    await click(page, kf, dlgBtn('OK'));
    await sleep(1200);
    check('… stored in tl_chart_settings_v1 (sync)', (await popup.eval(`chrome.storage.sync.get('tl_chart_settings_v1').then((g) => (g.tl_chart_settings_v1 || {}).baselinePct)`)) === 25);
    await pset({ showMark: true });
    await reloadChart();
    r = await until(kf, `(() => { const s = ${KS}; const b = ${KL}.baseline(); const h = ${KL}.chart.getSize('candle_pane', 'main').height; return s.view.chartType === 10 && Number.isFinite(b.value) && s.inds.includes('TL_MARK@candle_pane') ? { b, h } : null; })()`, 15000);
    check('after reload: Baseline at 25 %', r && Math.abs(r.b.y - r.h * 0.75) < 1, r);
    r = await until(kf, `(() => { const l = ${KL}.axisLabels(); const last = l.find((x) => x.id === 'last'); return last && last.sub && l.some((x) => x.id === 'mark') ? l.map((x) => [x.id, x.text, x.sub]) : null; })()`, 8000);
    check('Baseline keeps the last-price label with its countdown and the mark price label', r, r || (await kf.eval(`${KL}.axisLabels()`)));
    await click(page, kf, barBtn('Bar replay'));
    await click(page, kf, `document.querySelector('#replay [data-pick=visible]')`);
    r = await until(kf, `(() => { const rp = ${KL}.replay; return rp.phase === 'on' && ${KS}.n > 10 && Number.isFinite(${KL}.baseline().value) ? { phase: rp.phase, n: ${KS}.n } : null; })()`, 10000);
    check('bar replay runs in Baseline (the baseline follows the replayed bars)', r, r);
    await click(page, kf, `document.querySelector('#replay .rp-exit')`);
    await until(kf, `${KL}.replay.phase === 'off' && ${KS}.n > 100`, 15000);
    await pset({ theme: 'light' });
    await until(kf, `${KS}.theme === 'light'`, 8000);
    await sleep(800);
    await moveAway(page);
    await page.eval(HIDE_PROMOS);
    await shotClip(page, 'kline-b3-baseline-light', '[data-tl-overlay]');
    await pset({ theme: 'dark', tvChartType: 1 });
    await until(kf, `${KS}.theme === 'dark' && ${KS}.view.chartType === 1`, 8000);
    await click(page, kf, barBtn('Chart settings'));
    await setVal('.dlg input[data-key=baselinePct]', '50');
    await click(page, kf, dlgBtn('OK'));

    step('B3 emoji');
    await sleep(500);
    let at3 = await paneAt3();
    const glyph0 = await kf.eval(`(() => { const t = document.querySelector('#side .tool[data-tool=emoji]'); return t ? { glyph: t.querySelector('.emo-glyph').textContent, arrow: !!t.querySelector('.arrow') } : null; })()`);
    check('drawing toolbar: an emoji group showing the last used emoji (🚀 at first), with its ▸ flyout', glyph0 && glyph0.glyph === '🚀' && glyph0.arrow, glyph0);
    const sidePt = await pointOf(page, kf, sideBtn('emoji'));
    await mv(sidePt);
    await sleep(150);
    await click(page, kf, `document.querySelector('#side .tool[data-tool=emoji] .arrow')`);
    r = await kf.eval(`(() => { const p = document.querySelector('.pop[data-pop=tools-emoji]'); return p ? { tabs: [...p.querySelectorAll('.emo-tab')].map((t) => t.getAttribute('aria-label')), n: p.querySelectorAll('.emo-grid .emo-btn').length, recent: !!p.querySelector('[data-group=recent]') } : null; })()`);
    check('its flyout: the emoji picker with Smileys / Gestures / Symbols & arrows / Objects', r && r.tabs.join() === 'Smileys,Gestures,Symbols & arrows,Objects' && r.n >= 25, r);
    await click(page, kf, `document.querySelector('.emo-tab[data-tab=objects]')`);
    await page.eval(HIDE_PROMOS);
    await shotClip(page, 'kline-b3-emoji-picker', '[data-tl-overlay]');
    await click(page, kf, `document.querySelector('.emo-btn[data-emoji="🚀"]')`);
    check('picking 🚀 arms the emoji tool', (await kf.eval(`${KL}.draw.tool`)) === 'tlEmoji');
    await clickAt(at3(0.5, 0.35));
    r = await kf.eval(`(() => { const d = ${KL}.drawings().filter((x) => x.name === 'tlEmoji'); return { d, sel: ${KL}.draw.selected, tool: ${KL}.draw.tool, ftb: [...document.querySelectorAll('#ftb .fb')].map((b) => b.dataset.fb).join() }; })()`);
    const e1 = r.d[0];
    check('a click places 🚀 at that time and price (one point), selected, with its toolbar (emoji, size, settings, lock, clone, remove, more)', r.d.length === 1 && e1.text === '🚀' && e1.points.length === 1 && e1.style.size === 32 && r.sel && r.tool === 'cursor' && r.ftb === 'emoji,size,settings,lock,clone,delete,more', r);
    const ePt = at3(0.5, 0.35);
    await dragAt(ePt, { x: ePt.x + 80, y: ePt.y + 50 });
    r = await kf.eval(`${KL}.drawings().find((x) => x.name === 'tlEmoji')`);
    check('drag moves it (its time and price change, same id)', r && r.id === e1.id && r.points[0].timestamp > e1.points[0].timestamp && r.points[0].value < e1.points[0].value, { before: e1.points, after: r && r.points });
    await click(page, kf, `document.querySelector('#ftb [data-fb=size]')`);
    await click(page, kf, `[...document.querySelectorAll('.pop .item')].find((b) => b.textContent.trim() === '64px')`);
    r = await kf.eval(`${KL}.drawings().find((x) => x.name === 'tlEmoji').style.size`);
    check('size 64 px from the floating toolbar', r === 64, r);
    await click(page, kf, `document.querySelector('#ftb [data-fb=settings]')`);
    const tabsE = await kf.eval(`[...document.querySelectorAll('.dlg .dtab')].map((t) => t.dataset.tab).join()`);
    await setVal('.dlg input[data-key=emoji]', '💰 money');
    await setVal('.dlg select[data-key=size]', '48', 'change');
    await click(page, kf, dlgBtn('OK'));
    r = await kf.eval(`${KL}.drawings().find((x) => x.name === 'tlEmoji')`);
    check('settings dialog (Style, Coordinates, Visibility): emoji typed "💰 money" → 💰 (its first character), size 48', tabsE === 'style,coords,vis' && r.text === '💰' && r.style.size === 48, { tabsE, text: r.text, size: r.style.size });
    await click(page, kf, `document.querySelector('#ftb [data-fb=emoji]')`);
    await click(page, kf, `document.querySelector('.pop[data-pop=ftb-emoji] .emo-tab[data-tab=objects]')`);
    await click(page, kf, `document.querySelector('.pop[data-pop=ftb-emoji] .emo-btn[data-emoji="📈"]')`);
    r = await kf.eval(`${KL}.drawings().find((x) => x.name === 'tlEmoji')`);
    check('the floating toolbar\'s emoji button swaps it for 📈 (same drawing)', r.text === '📈' && r.id === e1.id && r.style.size === 48, { text: r.text, id: r.id });
    await key(page, 'c', 'KeyC', 67, 2);
    await key(page, 'v', 'KeyV', 86, 2);
    r = await kf.eval(`${KL}.drawings().filter((x) => x.name === 'tlEmoji')`);
    const orig = r.find((x) => x.id === e1.id);
    const copy = r.find((x) => x.id !== e1.id);
    check('copy / paste: a second 📈 (new id, same size, 5 bars later)', r.length === 2 && orig && copy && copy.text === '📈' && copy.style.size === 48 && copy.points[0].timestamp > orig.points[0].timestamp, r.map((x) => [x.id, x.text, x.style.size, x.points[0].timestamp]));
    await key(page, 'z', 'KeyZ', 90, 2);
    let n = await kf.eval(`${KL}.drawings().filter((x) => x.name === 'tlEmoji').length`);
    await key(page, 'z', 'KeyZ', 90, 10);
    const n2 = await kf.eval(`${KL}.drawings().filter((x) => x.name === 'tlEmoji').length`);
    check('undo / redo of the paste (Ctrl+Z, Ctrl+Shift+Z)', n === 1 && n2 === 2, { n, n2 });
    const emojiPt = async (i) => {
      const q = await kf.eval(`(() => { const k = ${KL}; const o = k.chart.getOverlays({ groupId: 'tl-draw', name: 'tlEmoji' })[${i}]; const c = k.chart.convertToPixel(o.points[0], { paneId: 'candle_pane' }); const r = document.getElementById('chart').getBoundingClientRect(); const b = k.chart.getSize('candle_pane', 'main'); return { x: r.left + b.left + c.x, y: r.top + b.top + c.y }; })()`);
      const o = await fo();
      return { x: o.x + q.x, y: o.y + q.y };
    };
    const idx = await kf.eval(`${KL}.chart.getOverlays({ groupId: 'tl-draw', name: 'tlEmoji' }).findIndex((o) => o.extendData.uid !== ${JSON.stringify(e1.id)})`);
    await clickAt(await emojiPt(idx));
    await key(page, 'Delete', 'Delete', 46);
    n = await kf.eval(`${KL}.drawings().filter((x) => x.name === 'tlEmoji').length`);
    check('Delete removes the selected emoji', n === 1, n);
    // Lock on the remaining one.
    await key(page, 'Escape');
    await clickAt(await emojiPt(0));
    await sleep(150);
    r = await kf.eval(`(() => { const k = ${KL}; const o = k.chart.getOverlays({ groupId: 'tl-draw', name: 'tlEmoji' })[0]; return { sel: k.draw.selected === o.id }; })()`);
    check('a click on the emoji selects it (its glyph is the hit area)', r.sel, r);
    await click(page, kf, `document.querySelector('#ftb [data-fb=lock]')`);
    r = await kf.eval(`${KL}.drawings().find((x) => x.name === 'tlEmoji')`);
    check('lock from the floating toolbar', r.lock === true, r.lock);
    await click(page, kf, `document.querySelector('#ftb [data-fb=lock]')`);
    // More emojis for the picture; recently used first in the picker.
    await mv(sidePt);
    await sleep(120);
    await click(page, kf, `document.querySelector('#side .tool[data-tool=emoji] .arrow')`);
    r = await kf.eval(`[...document.querySelectorAll('.pop [data-group=recent] .emo-btn')].map((b) => b.dataset.emoji)`);
    check('recently used emojis lead the picker (📈, 🚀)', r.join() === '📈,🚀', r);
    await click(page, kf, `document.querySelector('.emo-tab[data-tab=symbols]')`);
    await click(page, kf, `document.querySelector('.emo-btn[data-emoji="🔥"]')`);
    await clickAt(at3(0.3, 0.6));
    await key(page, 'Escape');
    await click(page, kf, sideBtn('emoji'));
    await clickAt(at3(0.7, 0.2));
    await key(page, 'Escape');
    await moveAway(page);
    await sleep(1200);
    const eBefore = await kf.eval(`JSON.stringify(${KL}.drawings().filter((x) => x.name === 'tlEmoji'))`);
    const eStored = await layoutNow();
    check('emojis saved like other drawings (ids, text, size in the layout)', eStored && canon(eStored.drawings.filter((x) => x.name === 'tlEmoji')) === canon(JSON.parse(eBefore)) && JSON.parse(eBefore).length === 3 && JSON.parse(eBefore).every((x) => x.id), JSON.parse(eBefore).map((x) => [x.text, x.style.size]));
    await page.eval(HIDE_PROMOS);
    await shotClip(page, 'kline-b3-emojis', '[data-tl-overlay]');
    await reloadChart();
    r = await until(kf, `(() => { const d = ${KL}.drawings().filter((x) => x.name === 'tlEmoji'); return d.length === 3 ? JSON.stringify(d) : null; })()`, 15000);
    const gl = await kf.eval(`document.querySelector('#side .tool[data-tool=emoji] .emo-glyph').textContent`);
    const emoState = await kf.eval(`${KL}.emoji()`);
    check('after reload: the three emojis exactly as saved; the toolbar shows the last used (🔥), the recent list kept', r === eBefore && gl === '🔥' && emoState.recent.slice(0, 3).join() === '🔥,📈,🚀', { same: r === eBefore, gl, emoState });
    check('… their texts are drawn (🔥 / 📈)', (await kf.eval(`${KL}.chart.getOverlays({ groupId: 'tl-draw', name: 'tlEmoji' }).map((o) => ${KL}.figureTexts(o.id).join('')).sort().join()`)) === '📈,🔥,🔥', await kf.eval(`${KL}.chart.getOverlays({ groupId: 'tl-draw', name: 'tlEmoji' }).map((o) => ${KL}.figureTexts(o.id).join(''))`));
    await kf.eval(`(() => { const k = ${KL}; for (const o of k.chart.getOverlays({ groupId: 'tl-draw', name: 'tlEmoji' })) k.chart.removeOverlay({ id: o.id }); return true; })()`);
    await clearInds();
    await sleep(1200);
    check('B3 leaves no emoji or indicator of its own behind (saved)', (await layoutNow()).drawings.every((d) => d.name !== 'tlEmoji') && !(await layoutNow()).indicators.length, await layoutNow());
  }

  // ═════ A6. Popup: mode switch, theme, disable/enable, Original + pill ═════
  step('A6 popup');
  const radio = async (v) => {
    const mode = (await stored()).mode;
    await popup.waitFor(`(document.querySelector('input[name="mode"]:checked') || {}).value === ${JSON.stringify(mode)}`, { timeout: 10000 });
    return popup.eval(`(() => { const r = document.querySelector('input[name="mode"][value="${v}"]'); r.click(); return r.checked; })()`);
  };
  await popup.send('Page.reload', {});
  await popup.waitFor(`!!globalThis.TL && document.querySelector('input[name="mode"]:checked') && document.querySelector('input[name="mode"]:checked').value === 'pro'`, { timeout: 10000 });
  const popupText = await popup.eval(`document.body.innerText`);
  check('popup names no exchange, site or library, and points to the credits', !ORG_WORDS.test(popupText + (await popup.eval(`[...document.querySelectorAll('[title]')].map((e) => e.title).join(' ')`))) && /Licenses/.test(popupText), popupText.slice(-200));
  await radio('widget');
  await page.send('Page.bringToFront');
  sh = await until(page, `(() => { const s = ${SHELL}; return s.directFrame && s.hosts === 0 && s.charts.length === 0 ? s : null; })()`, 15000);
  if (!sh) sh = await page.eval(SHELL);
  check('popup → widget mode: chart.html frame replaces the Pro view', sh && /base=SOL/.test(sh.frame || '') && !sh.tabs && sh.charts.length === 0, sh);
  let cf = await chartFrameTarget();
  r = cf && (await until(cf, `(() => { const f = document.querySelector('iframe'); return f && f.src.startsWith(${JSON.stringify(WIDGET_URL)}) ? (decodeURIComponent(f.src).match(/[A-Z]+:[A-Z0-9.]+/) || [null])[0] : null; })()`, 20000));
  check('… the widget chart shows the SOLUSDT perpetual', r === `${CHART_EXCHANGE}:SOLUSDT.P`, r);
  await radio('native');
  await page.send('Page.bringToFront');
  cf = await chartFrameTarget();
  r = cf && (await until(cf, `document.querySelectorAll('canvas').length > 0 && !document.querySelector('iframe[src*="widget"]') ? document.body.innerText.slice(0, 120) : null`, 20000));
  check('popup → Native: native canvas chart in the frame', !!r, r);
  await radio('pro');
  await page.send('Page.bringToFront');
  r = await until(page, `(() => { const s = ${SHELL}; return s.charts.length === 1 && s.hosts === 1 && !s.frame ? s : null; })()`, 30000);
  kf = await kframe('SOLUSDT');
  sh = await page.eval(SHELL);
  check('popup → Pro mode: tabs row + pro.html back without a page reload', r && JSON.stringify(sh.tabs) === '["Chart*","Overview","Data","Feed"]', sh);
  await popup.eval(`(() => { const t = document.getElementById('theme'); t.value = 'light'; t.dispatchEvent(new Event('change', { bubbles: true })); return t.value; })()`);
  await page.send('Page.bringToFront');
  r = await until(kf, `(() => { const s = ${KS}; return s.theme === 'light' && getComputedStyle(document.querySelector('.app')).backgroundColor === 'rgb(255, 255, 255)' && window.__tlKline.chart.getStyles().grid.horizontal.color === '#f3f5f7'; })()`, 15000);
  const tabsLight = await page.eval(`document.querySelector('[data-tl-tabs]').getAttribute('data-theme') === 'light'`);
  await sleep(1500);
  await moveAway(page);
  await page.eval(HIDE_PROMOS);
  await shotClip(page, 'kline-06-light', '[data-tl-overlay]');
  {
    const fo3 = await frameOffset(page);
    const pb = await kf.eval(`(() => { const c = window.__tlKline.chart; const root = document.getElementById('chart').getBoundingClientRect(); const b = c.getSize('candle_pane', 'main'); return [root.left + b.left, root.top + b.top, root.left + b.left + b.width, root.top + b.top + b.height]; })()`);
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    const im = decodePng(Buffer.from(data, 'base64'));
    const box = [fo3.x + pb[0], fo3.y + pb[1], fo3.x + pb[2], fo3.y + pb[3]];
    const white = countColor(im, '#ffffff', box), grid = countColor(im, '#f3f5f7', box, 2);
    check('popup theme → light: chart, toolbars and tabs row turn light live (white bg, #f3f5f7 grid pixels)', r && tabsLight && white > area(box) * 0.3 && grid > 150, { white, grid, tabsLight });
  }
  await popup.eval(`(() => { const t = document.getElementById('theme'); t.value = 'dark'; t.dispatchEvent(new Event('change', { bubbles: true })); return t.value; })()`);
  await page.send('Page.bringToFront');
  r = await until(kf, `${KS}.theme === 'dark' && getComputedStyle(document.querySelector('.app')).backgroundColor === 'rgb(16, 16, 20)'`, 15000);
  check('… and back to dark', r);
  await popup.eval(`(() => { const c = document.getElementById('enabled'); c.click(); return c.checked; })()`);
  await page.send('Page.bringToFront');
  sh = await until(page, `(() => { const s = ${SHELL}; return s.overlays === 0 && s.charts.length === 0 ? s : null; })()`, 10000);
  if (!sh) sh = await page.eval(SHELL);
  check('disable → the site\'s chart restored (no overlay, host styles restored, our frame gone)', sh && !sh.pill && sh.hostStyle.every((v) => v === null || v === '') && sh.charts.length === 0 && (await page.eval(`!!document.querySelector('#chart_container iframe')`)), sh);
  await shot(page, 'kline-06-disabled');
  await popup.eval(`(() => { const c = document.getElementById('enabled'); c.click(); return c.checked; })()`);
  await page.send('Page.bringToFront');
  r = await until(page, `(() => { const s = ${SHELL}; return s.charts.length === 1 ? s : null; })()`, 30000);
  check('enable → Pro chart back', r, r);
  await click(page, null, `document.querySelector('[data-tl-tabs]').shadowRoot.querySelector('.orig')`);
  sh = await until(page, `(() => { const s = ${SHELL}; return s.overlays === 0 && s.pill && s.charts.length === 0 ? s : null; })()`, 10000);
  if (!sh) sh = await page.eval(SHELL);
  check('Original → the site\'s chart + "Show Pro chart" pill', sh && /Show Pro chart/.test(sh.pill) && sh.charts.length === 0, sh);
  await shot(page, 'kline-06-original-pill');
  await click(page, null, `document.querySelector('[data-tl-pill]')`);
  r = await until(page, `(() => { const s = ${SHELL}; return s.overlays === 1 && !s.pill && s.charts.length === 1 ? s : null; })()`, 30000);
  check('pill → Pro chart restored', r, r || (await page.eval(SHELL)));

  // ═════ A4. The site's localStorage untouched ═════
  step('A4 site storage');
  await pset({ mode: 'widget' });
  await page.send('Page.navigate', { url: SOL });
  await page.waitFor(`(() => { try { const d = document.querySelector('#chart_container iframe').contentDocument; return d.readyState === 'complete' && d.querySelectorAll('canvas').length > 2; } catch (e) { return false; } })()`, { timeout: 60000 });
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-frame]')`, { timeout: 30000 });
  await sleep(8000);
  const ls0 = await page.eval(LS_SNAPSHOT);
  await sleep(6000);
  const ls0b = await page.eval(LS_SNAPSHOT);
  const TRACKER = /^(WZRK_|l9rum_)/;
  const diffLS = (a, b, ignore = new Set()) => {
    const out = { added: [], removed: [], changed: [] };
    const skip = (k) => ignore.has(k) || TRACKER.test(k);
    for (const k of Object.keys(b)) if (!skip(k)) { if (!(k in a)) out.added.push(k); else if (a[k] !== b[k]) out.changed.push(k); }
    for (const k of Object.keys(a)) if (!skip(k) && !(k in b)) out.removed.push(k);
    return out;
  };
  const empty = (d) => !d.added.length && !d.removed.length && !d.changed.length;
  const churn = diffLS(ls0, ls0b);
  const volatile = new Set([...churn.added, ...churn.removed, ...churn.changed]);
  await radio('pro');
  await page.send('Page.bringToFront');
  kf = await kframe('SOLUSDT');
  await until(kf, `${KS}.n > 50`, 30000);
  await click(page, kf, ivBtn('5'));
  await click(page, kf, barBtn('Chart type'));
  await click(page, kf, popItem('Hollow candles'));
  await click(page, kf, `document.querySelector('.bar .price')`);
  await click(page, kf, popItem('Mark Price'));
  await sleep(1500);
  await click(page, kf, `document.querySelector('.bar .price')`);
  await click(page, kf, popItem('Last Traded Price'));
  await click(page, kf, sideBtn('magnet'));
  await click(page, kf, sideBtn('magnet'));
  await click(page, kf, ivBtn('60'));
  await sleep(4000);
  const ls1 = await page.eval(LS_SNAPSHOT);
  const d1 = diffLS(ls0, ls1, volatile);
  // The Pro chart shares its interval with the site's chart, setting it through the site's own menu (5m, 1h
  // above): the site then saves its chart's settings, and logs that, as when a user changes it. Nothing else.
  const siteOwn = (k) => /^tv-/.test(k) || /^amplitude_unsent/.test(k);
  const others = { added: d1.added.filter((k) => !siteOwn(k)), removed: d1.removed.filter((k) => !siteOwn(k)), changed: d1.changed.filter((k) => !siteOwn(k)) };
  check("the site's localStorage: only its own chart settings change (its chart was set to our interval), nothing else", empty(others) && Object.keys(ls0).every((k) => ls1[k] === ls0[k] || volatile.has(k) || siteOwn(k) || TRACKER.test(k)), { diff: d1, others, excluded: [...volatile] });
  check("… and the site's chart was set to the Pro chart's interval (1h)", (await siteIvCode()) === '60', await siteIvCode());
  check('our chart frame is the extension origin (it cannot reach the site storage)', /^chrome-extension:\/\//.test(await page.eval(`document.querySelector('iframe[data-tl-chart]').src`)));
  await pset({ mode: 'pro', tvInterval: '30', tvChartType: 1, showMark: true, priceSource: 'last' });

  // ═════ A5. SPA navigation (Remix router) ═════
  step('A5 SPA');
  await page.send('Page.navigate', { url: SOL });
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  kf = await kframe('SOLUSDT');
  await until(kf, `${KS}.n > 50`, 30000);
  await sleep(1500);
  const spaLogStart = logs.length;
  const frameLoads = [];
  browser.on((m) => {
    if (m.method === 'Page.frameRequestedNavigation' && /chart\.html/.test(m.params.url)) frameLoads.push(m.params.url);
  });
  check('Remix router available', await page.eval(`typeof window.__remixRouter === 'object' && typeof window.__remixRouter.navigate === 'function'`));
  const route = [
    ['/pro/futures-perpetual/BTCINR', 'BTCUSDT', 'linear'],
    ['/pro/futures-perpetual/ETHINR', 'ETHUSDT', 'linear'],
    ['/pro/btc-inr/csx', 'BTCUSDT', 'spot'],
    ['/pro/portfolio', null, null],
    ['/pro/futures-perpetual/XRPINR', 'XRPUSDT', 'linear'],
  ];
  let readyN = await readyCount(page);
  for (const [path, symbol, category] of route) {
    await page.eval(`window.__remixRouter.navigate(${JSON.stringify(path)}); true`);
    t0 = Date.now();
    if (symbol) {
      await until(page, `(() => { const s = ${SHELL}; return location.pathname === ${JSON.stringify(path)} && s.charts.length === 1 && s.charts[0].startsWith('symbol=${symbol}&category=${category}&'); })()`, 40000);
      kf = await kframe(symbol);
      await until(kf, `(() => { const s = ${KS}; return s && s.n > 50 && ${LEGEND}.length >= 2; })()`, 20000);
      await sleep(2500);
      const s = await page.eval(SHELL);
      const k = await kf.eval(KS);
      const l = await kf.eval(LEGEND);
      const t = await kf.eval(TOOLBAR);
      const rl = await page.eval(`window.__readyLog.slice(${readyN})`);
      readyN += rl.length;
      const one = s.overlays === 1 && s.hosts === 1 && s.charts.length === 1 && rl.length === 1 && rl[0].symbol === symbol && rl[0].category === category;
      const siv = await siteIvCode(); // the Pro chart shows the site chart's interval
      if (category === 'linear') {
        check(`→ ${path}: one pro.html load, ${symbol} perpetual with mark line, LTP dropdown, 1s`, one && k.inds.includes('TL_MARK@candle_pane') && t.price === 'Last Traded Price' && /^1s /.test(t.ivs) && !/1s\(off\)/.test(t.ivs) && !!siv && l[0].text === `${symbol} Perpetual · ${siv}`, `${ms(t0)} ${JSON.stringify({ ready: rl, inds: k.inds, legend: l[0].text, price: t.price, ivs: t.ivs })}`);
      } else {
        check(`→ ${path}: one pro.html load, ${symbol} spot: no mark line / LTP dropdown, 1s disabled, legend "${symbol} · ‹the site chart's interval›"`, one && !k.inds.includes('TL_MARK@candle_pane') && k.inds.includes('TL_VOL@tl_volume') && t.price === null && /1s\(off\)/.test(t.ivs) && !!siv && l[0].text === `${symbol} · ${siv}` && !l.some((x) => x.row === 'mark'), `${ms(t0)} ${JSON.stringify({ ready: rl, inds: k.inds, legend: l[0].text, price: t.price, ivs: t.ivs })}`);
        await page.eval(HIDE_PROMOS);
        await shotClip(page, 'kline-05-spot-btc', '[data-tl-overlay]');
        await click(page, kf, barBtn('Display settings'));
        let dp = await kf.eval(POP);
        if (!dp) {
          console.log('note: the Display settings popover was not open after the first click; clicking again');
          await sleep(1000);
          await click(page, kf, barBtn('Display settings'));
          dp = await kf.eval(POP);
        }
        check('spot: Display settings → Mark Price is disabled (perpetuals only)', dp && dp.items.length === 1 && /perpetuals only/.test(dp.items[0]) && (await kf.eval(`document.querySelector('.pop .item').disabled`)), dp);
        await key(page, 'Escape');
        const sec = section;
        section = 'A8 panels spot';
        await click(page, null, tabBtn('overview'));
        pn = await until(page, `(() => { const p = ${PANEL}; return p && /Base \\/ quote BTC \\/ USDT/.test(p.text) && /Last price \\d/.test(p.text) ? p : null; })()`, 15000);
        if (!pn) pn = await page.eval(PANEL);
        check('spot Overview: base/quote, tick size, order limits, 24h stats', pn && /Tick size/.test(pn.text) && /Min order qty \d/.test(pn.text) && /24h high \d/.test(pn.text), pn && pn.text.slice(0, 400));
        await click(page, null, tabBtn('data'));
        pn = await until(page, `(() => { const p = ${PANEL}; return p && /No derivatives data for spot/.test(p.text) ? p : null; })()`, 10000);
        check('spot Data: "No derivatives data for spot"', !!pn, pn ? '' : (await page.eval(PANEL) || {}).text);
        await click(page, null, tabBtn('feed'));
        pn = await until(page, `(() => { const p = ${PANEL}; return p && p.links.length ? p : null; })()`, 10000);
        check('spot Feed → the BTC/USDT spot page', pn && pn.links.includes(`${WEB_HOST}/trade/spot/BTC/USDT`), pn && pn.links);
        await click(page, null, tabBtn('chart'));
        section = sec;
      }
    } else {
      const s = await until(page, `(() => { const s = ${SHELL}; return location.pathname === ${JSON.stringify(path)} && s.overlays === 0 && s.charts.length === 0 ? s : null; })()`, 20000);
      await sleep(2500);
      const s2 = await page.eval(SHELL);
      const rl = await page.eval(`window.__readyLog.slice(${readyN})`);
      readyN += rl.length;
      check(`→ ${path}: no overlay, no pro.html load`, s && s2.overlays === 0 && s2.charts.length === 0 && rl.length === 0, { s2, ready: rl });
    }
  }
  await page.eval(HIDE_PROMOS);
  await shotClip(page, 'kline-05-spa-xrp', '[data-tl-overlay]');
  check('no chart.html (fallback) loads during SPA navigation', frameLoads.length === 0, frameLoads);
  const btTargets = [...apiTargets.values()];
  check('pro.html frames over the whole run carry only market parameters', btTargets.length > 0 && btTargets.every((u) => /\/pro\.html\?symbol=[A-Z0-9]+&category=(linear|spot)&pd=\d+&vd=\d+(&ts=\d+(\.\d+)?)?&mirror=1(&iv=[0-9]+[SDWM]?)?$/.test(u)), btTargets.slice(-6));
  await sleep(1000);
  const spaErrs = logs.slice(spaLogStart).filter((l) => l.ours);
  check('no console errors/warnings from our code during SPA navigation', spaErrs.length === 0, spaErrs);

  // ═════ A7. Fallback: the chart page cannot load ═════
  step('A7 fallback');
  await closePage(page);
  page = null;
  const fbStart = logs.length;
  const p7 = await openPage(null);
  holdPro = true;
  await p7.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  await p7.send('Page.navigate', { url: SOL });
  await p7.waitFor(`!!document.querySelector('[data-tl-chart-host]')`, { timeout: 60000 });
  t0 = Date.now();
  r = await until(p7, `!!document.querySelector('[data-tl-body] iframe[data-tl-frame]')`, 45000, 500);
  sh = await p7.eval(SHELL);
  check('chart page not answering (held paused) → chart.html (widget chart) fallback in the Chart tab', held.length >= 1 && r && sh.charts.length === 0 && /base=SOL/.test(sh.frame || '') && JSON.stringify(sh.tabs) === '["Chart*","Overview","Data","Feed"]', `${ms(t0)} ${JSON.stringify(sh)}`);
  st = await status();
  check('… status note "Pro chart unavailable on this page — showing the widget chart"', st && /Pro chart unavailable on this page — showing the widget chart/.test(st.note || ''), st);
  await sleep(1500);
  const fbWarn = logs.slice(fbStart).filter((l) => /\[TradeEyeShot\]/.test(l.text) && /warn/.test(l.type));
  check('… exactly one [TradeEyeShot] warning', fbWarn.length === 1, fbWarn.map((l) => l.text));
  for (const l of logs.slice(fbStart)) if (l.ours && fbWarn.includes(l)) l.expected = true;
  holdPro = false;
  await closePage(p7);
} catch (e) {
  check('acceptance run completed', false, String((e && e.stack) || e));
  try {
    if (page) await shot(page, 'kline-zz-failure');
  } catch {}
} finally {
  await sleep(500);
  step('network');
  const oursTv = tvReqs.filter((x) => x.ours);
  check('no request from our code (content script, pro.html, chart.html, popup) to /pro/charting_library', oursTv.length === 0, { ours: oursTv.slice(0, 5), siteOwn: tvReqs.length });
  const peak = (win) => { let best = 0; for (let i = 0, j = 0; i < rest.length; i++) { while (rest[i].t - rest[j].t >= win) j++; best = Math.max(best, i - j + 1); } return best; };
  const perSection = {};
  for (const x of rest) perSection[x.section] = (perSection[x.section] || 0) + 1;
  // ≤ 100 in any 5 s: a sixth of the market API's limit. The Go-to section's history loads (a test that jumps
  // through 20 targets back to back) peak at 56–72; a request loop would go far past 100.
  check('market API REST well under its limit (600 / 5 s per IP): peak ≤ 100 / 5 s', peak(5000) <= 100 && rest.length > 0, { total: rest.length, peak1s: peak(1000), peak5s: peak(5000), perSection, retries: rateLimited.length });
  step('console');
  const ours = logs.filter((l) => l.ours && !l.expected);
  check('no console errors/warnings/exceptions from our code (whole run, fallback warning excepted)', ours.length === 0, ours.slice(0, 10));
  for (const o of ours.slice(0, 3)) {
    const i = trace.findIndex((x) => x[2].includes(o.text.slice(0, 60)));
    if (i >= 0) console.log(`trace before "${o.text.slice(0, 80)}":\n  ` + trace.slice(Math.max(0, i - 12), i + 1).map((x) => `${x[0]} [${x[1]}] ${x[2]}`).join('\n  '));
  }
  console.log('\n--- console errors/warnings (all sources; ours marked *) ---');
  const seen = new Set();
  for (const l of logs) {
    const k = l.type + l.text.slice(0, 80);
    if (seen.has(k)) continue;
    seen.add(k);
    console.log(`${l.ours ? '*' : ' '} [${l.section}] ${l.type} ${l.text.slice(0, 200)}${l.why ? '  (' + l.why + ')' : ''}${l.expected ? ' (expected)' : ''}`);
  }
  console.log(`\nApi rate-limit retries (retCode 10006/10018, handled by the feed): ${rateLimited.length} ${JSON.stringify(rateLimited.slice(0, 5))}`);
  console.log(`market API REST requests: ${rest.length} total (${rest.filter((x) => x.ext).length} from pro.html); peak ${peak(1000)} / 1 s, ${peak(5000)} / 5 s; per section ${JSON.stringify(perSection)}`);
  console.log(`chart frame re-attachments after a site re-render: ${reattached.length} ${JSON.stringify(reattached)}`);
  console.log(`charting_library requests seen: ${tvReqs.length} (all the site's own chart library; ours: ${tvReqs.filter((x) => x.ours).length})`);
  const passed = results.filter((x) => x.ok).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  writeFileSync(`${OUT}/kline-results.json`, JSON.stringify({ when: new Date().toISOString(), results, logs, trace, rest: rest.length }, null, 1));
  browser.close();
  proc.kill();
  process.exitCode = passed === results.length ? 0 : 1;
}
