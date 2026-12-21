// node scenarios.mjs — the trading site with the extension, as a user moves around (live site, logged out,
// throwaway profile, the real extension):
//   - the Pro chart shares the interval of the site's own chart: it opens at it, an interval picked in the Pro
//     chart (or the popup) is set on the site's chart, a change made on the site's chart (Original view) comes
//     back, and the extension off/on, a reload, another coin, spot and the Standard (simple chart) view all show that interval;
//   - the site's chart never shows uncovered while ours loads: opening a page, a reload, spot ⇄ futures from
//     the site's menu (measured every frame from the start of each page);
//   - the spot page's order book tabs: on one line, the active tab's bar under its label.
import { futuresPage, sitePage } from './sites.mjs';
import { launch, newPage, sleep, session, collectConsole, extensionId, OUT as OUT_DIR } from './cdp.mjs';
import { mkdirSync } from 'node:fs';
mkdirSync(OUT_DIR, { recursive: true });
const PORT = Number(process.env.PORT || 9674);
const SPOT = sitePage('/pro/btc-inr/csx');
const { proc, browser } = await launch({ port: PORT });
const logs = collectConsole(browser);
let pass = 0;
const fails = [];
function check(label, ok, detail) {
  if (ok) { pass++; console.log(`PASS  ${label}`); } else { fails.push(label); console.log(`FAIL  ${label}  — ${JSON.stringify(detail)}`); }
}

// Every frame, from the start of every page: is the site's chart frame on screen with nothing of ours over it?
const EXPOSURE = `(() => {
  if (window !== window.top || window.__tlExposure) return;
  const x = (window.__tlExposure = { ms: 0, run: 0, worst: 0, last: 0, since: performance.now() });
  const step = (t) => {
    const box = document.getElementById('chart_container');
    const f = box && box.querySelector('iframe');
    let exposed = false;
    if (f) {
      const r = f.getBoundingClientRect();
      if (r.width > 300 && r.height > 200 && getComputedStyle(f).visibility !== 'hidden') {
        const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        exposed = !!e && !e.closest('[data-tl-overlay]');
      }
    }
    const dt = x.last ? t - x.last : 0;
    x.last = t;
    if (exposed) { x.ms += dt; x.run += dt; x.worst = Math.max(x.worst, x.run); } else x.run = 0;
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
})()`;
const exposure = (p) => p.eval(`(() => { const x = window.__tlExposure; if (!x) return null; const r = { ms: Math.round(x.ms), worst: Math.round(x.worst) }; x.ms = x.worst = x.run = 0; return r; })()`);

// The site's chart: its interval control (a frame of the site's own origin).
const SITE_DOC = `(() => { const box = document.getElementById('chart_container'); const f = box && box.querySelector('iframe'); try { return f && f.contentDocument; } catch (e) { return null; } })()`;
const siteIv = (p) => p.eval(`(() => { const d = ${SITE_DOC}; const h = d && d.getElementById('header-toolbar-intervals'); return h ? h.textContent.trim() : null; })()`).catch(() => null);
const setSiteIvAsUser = (p, value) => p.eval(`(async () => { const d = ${SITE_DOC}; d.querySelector('#header-toolbar-intervals button, #header-toolbar-intervals [role=button]').click(); await new Promise((r) => setTimeout(r, 600)); const it = [...d.querySelectorAll('[data-value="${value}"]')].find((e) => e.offsetParent); it.click(); return true; })()`);
const LABEL = { 1: '1m', 5: '5m', 15: '15m', 30: '30m', 60: '1h', 120: '2h', 240: '4h', 360: '6h', 720: '12h', '1D': '1D', '1W': '1W', '1M': '1M' };

async function proFrame(symbol, timeout = 40000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const { targetInfos } = await browser.send('Target.getTargets');
    const t = targetInfos.find((x) => x.type === 'iframe' && x.url.includes('/pro.html?') && (!symbol || x.url.includes(`symbol=${symbol}&`)));
    if (t) {
      try {
        const s = await session(browser, t.targetId);
        await s.send('Runtime.enable');
        await s.waitFor(`!!(window.__tlKline && __tlKline.chart.getDataList().length > 10)`, { timeout: 30000 });
        if (!symbol || (await s.eval('__tlKline.market.symbol')) === symbol) return s;
      } catch (_) { /* the frame went away (re-render): look again */ }
    }
    await sleep(300);
  }
  return null;
}
const ourIv = async (symbol) => { const kf = await proFrame(symbol); return kf ? kf.eval('__tlKline.view().interval') : null; };
// Both sides agree on `code` (within a few seconds: the content script follows the site's chart on its poll).
async function agree(p, symbol, code) {
  let o = null;
  let s = null;
  for (let i = 0; i < 20; i++) {
    [o, s] = [await ourIv(symbol), await siteIv(p)];
    if (o && s && LABEL[o] === s && (!code || o === code)) return { ok: true, ours: o, site: s };
    await sleep(500);
  }
  return { ok: false, ours: o, site: s };
}
const tabsClick = (p, label) => p.eval(`(() => { const t = document.querySelector('[data-tl-tabs]'); const b = t && [...t.shadowRoot.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`);

try {
  const ext = await extensionId(browser);
  const pop = await newPage(browser, `chrome-extension://${ext}/popup.html`);
  const setSettings = (patch) => pop.eval(`chrome.storage.sync.get('tl_settings').then((g) => chrome.storage.sync.set({ tl_settings: Object.assign({}, g.tl_settings || {}, ${JSON.stringify(patch)}) })).then(() => true)`);
  const page = await newPage(browser, 'about:blank');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: EXPOSURE });
  await page.send('Page.navigate', { url: futuresPage('BTCUSDT') });
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  await sleep(4000);

  // ── opening a page: the site's chart never uncovered
  const e0 = await exposure(page);
  check('open a futures page: the site\'s chart is never on screen uncovered', e0 && e0.ms <= 50, e0);

  // ── the shared interval
  const a1 = await agree(page, 'BTCUSDT');
  check('the Pro chart opens at the site chart\'s interval', a1.ok, a1);
  const kf = await proFrame('BTCUSDT');
  await kf.eval(`(() => { const b = [...document.querySelectorAll('button,div,span')].find((e) => e.textContent.trim() === '5m' && e.offsetParent && !e.children.length); b.click(); return true; })()`);
  const a2 = await agree(page, 'BTCUSDT', '5');
  check('5m picked in the Pro chart → the site\'s chart is set to 5m', a2.ok, a2);
  await tabsClick(page, 'Standard'); // the simple chart (std.html)
  const stdAt = async () => { for (let k = 0; k < 60; k++) { const { targetInfos } = await browser.send('Target.getTargets'); const x = targetInfos.find((y) => y.type === 'iframe' && y.url.includes('/std.html?')); if (x) { const s = await session(browser, x.targetId); await s.send('Runtime.enable'); try { return await s.waitFor(`window.__tlStd && __tlStd.chart.getDataList().length > 10 && __tlStd.view().interval`, { timeout: 20000 }); } catch (_) { /* look again */ } } await sleep(300); } return null; };
  const adv = await stdAt();
  check('the Standard view (the simple chart) opens at the same interval (5m)', adv === '5', adv);
  await tabsClick(page, 'TradeView'); // back to the Pro chart
  await sleep(800);
  await tabsClick(page, 'Original');
  await sleep(2000);
  await setSiteIvAsUser(page, '60');
  await sleep(1500);
  const backToOurs = await page.eval(`(() => { const p = document.querySelector('[data-tl-pill]'); if (!p) return false; p.click(); return true; })()`);
  await sleep(2000);
  const a3 = await agree(page, 'BTCUSDT', '60');
  check('Original view: 1h set on the site\'s chart → back to the Pro chart, it shows 1h', backToOurs && a3.ok, { backToOurs, a3 });
  await setSettings({ enabled: false });
  await sleep(3000);
  const off = await siteIv(page);
  check('extension off: the site\'s chart shows the same 1h', off === '1h', off);
  await setSettings({ enabled: true });
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 40000 });
  const a4 = await agree(page, 'BTCUSDT', '60');
  check('extension on again: the Pro chart shows 1h', a4.ok, a4);
  // two quick picks in a row, the second 15 ms after the first (while the site's menu is still being used for the
  // first): both sides end on the second and ours never steps back from it (the first pick's late echoes — the site
  // chart's header, the saved setting — must not undo the second). Twice: 1m → 15m, then 5m → 30m.
  for (const [first, second] of [['1', '15'], ['5', '30']]) {
    const kq = await proFrame('BTCUSDT');
    await kq.eval(`(() => { window.__ivLog = []; let last = null; const t0 = performance.now(); const tick = () => { const v = __tlKline.view().interval; if (v !== last) { last = v; window.__ivLog.push([Math.round(performance.now() - t0), v]); } if (performance.now() - t0 < 9000) setTimeout(tick, 20); }; tick(); return true; })()`);
    await kq.eval(`(() => { document.querySelector('#intervals .iv[data-code="${first}"]').click(); setTimeout(() => document.querySelector('#intervals .iv[data-code="${second}"]').click(), 15); return true; })()`);
    await sleep(9500);
    const ivLog = await kq.eval('window.__ivLog');
    const firstAtSecond = ivLog.findIndex((e) => e[1] === second);
    const stepBack = firstAtSecond >= 0 && ivLog.slice(firstAtSecond + 1).some((e) => e[1] !== second);
    const aq = await agree(page, 'BTCUSDT', second);
    check(`two quick picks (${LABEL[first]}, then ${LABEL[second]} 15 ms later): ours and the site's chart end on ${LABEL[second]}, ours never steps back`, aq.ok && firstAtSecond >= 0 && !stepBack, { aq, ivLog });
  }
  // keyboard focus in our chart (a click on it), then an interval from the popup: the site's menu is used to set
  // its chart, and the focus must come back to ours (else the Pro chart's shortcuts go to the site's chart)
  const fr = await page.eval(`(() => { const r = document.querySelector('[data-tl-overlay] iframe[data-tl-chart]').getBoundingClientRect(); return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.45 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: fr.x, y: fr.y, button: 'left', clickCount: 1 });
  await sleep(400);
  // a key press must reach the Pro chart itself: the page can keep naming our frame its active element while
  // the site's chart frame holds the real focus, so the check is the key arriving in pro.html
  const keyReaches = async () => {
    const pf = await proFrame('BTCUSDT');
    await pf.eval(`(() => { window.__keySeen = 0; window.addEventListener('keydown', () => window.__keySeen++, { capture: true, once: true }); return true; })()`);
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
    await sleep(200);
    return (await pf.eval('window.__keySeen')) > 0;
  };
  const before = await keyReaches();
  await setSettings({ tvInterval: '240' });
  const a5 = await agree(page, 'BTCUSDT', '240');
  check('4h picked in the popup → the Pro chart and the site\'s chart show 4h', a5.ok, a5);
  await sleep(2500);
  check('… and key presses still reach the Pro chart (the site\'s chart did not keep the keyboard focus)', before && (await keyReaches()), { before });
  await page.send('Page.reload', {});
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  const a6 = await agree(page, 'BTCUSDT');
  check('reload: the Pro chart shows the interval the site\'s chart reopened at', a6.ok, a6);
  await sleep(2000);
  const e1 = await exposure(page);
  check('reload: the site\'s chart is never on screen uncovered', e1 && e1.ms <= 50, e1);
  await page.send('Page.navigate', { url: futuresPage('ETHUSDT') });
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  const a7 = await agree(page, 'ETHUSDT');
  check('another coin: the Pro chart shows the site chart\'s interval', a7.ok, a7);

  // ── spot: interval and the order book tabs
  await page.send('Page.navigate', { url: SPOT });
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  const a8 = await agree(page, null);
  check('spot page: the Pro chart shows the site\'s spot chart interval', a8.ok, a8);
  await sleep(2000);
  const tabs = await page.eval(`(() => {
    const ts = [...document.querySelectorAll('#main-class-div > div:first-child .tw-rounded-lg')].filter((e) => e.offsetParent);
    return ts.map((t) => { const r = t.getBoundingClientRect(); const row = t.parentElement.getBoundingClientRect(); const cs = getComputedStyle(t);
      return { label: getComputedStyle(t, '::before').content, h: Math.round(r.height), sh: t.scrollHeight, ch: t.clientHeight, sw: t.scrollWidth, cw: t.clientWidth, top: Math.round(r.top - row.top), bottom: Math.round(row.bottom - r.bottom), bar: /inset/.test(cs.boxShadow) && !/0px 0px 0px|transparent/.test(cs.boxShadow.split('inset')[0]) }; });
  })()`);
  check('spot order book tabs: "Order Book" | "Recent Trades", each on one line inside its row', tabs.length === 2 && /Order Book/.test(tabs[0].label) && /Recent Trades/.test(tabs[1].label) && tabs.every((t) => t.sh <= t.ch + 1 && t.sw <= t.cw + 1 && t.top >= -1 && t.bottom >= -1), tabs);
  // the spot coin picker's search box (rounded, in the same header as the tabs) keeps its own size: the field and its
  // text inside the box, no orange tab bar under it
  const pickerToggle = `(() => { const h = document.querySelector('#main-class-div > div:first-child h1'); const t = h && (h.closest('div[class*=cursor-pointer]') || h); if (t) t.click(); return !!t; })()`;
  await page.eval(pickerToggle);
  await sleep(1200);
  const sbox = await page.eval(`(() => {
    const inp = [...document.querySelectorAll('input')].find((i) => /search/i.test(i.placeholder || '') && i.offsetParent);
    const box = inp && inp.closest('.tw-rounded-lg');
    if (!box) return null;
    const b = box.getBoundingClientRect(), r = inp.getBoundingClientRect(), cs = getComputedStyle(box);
    return { boxH: Math.round(b.height), inside: r.top >= b.top - 1 && r.bottom <= b.bottom + 1, shadow: cs.boxShadow, bg: cs.backgroundColor, padLeft: getComputedStyle(box.parentElement).paddingLeft };
  })()`);
  check('spot coin picker: the search box keeps its height, its text inside it, no orange tab bar', sbox && sbox.boxH >= 36 && sbox.inside && !/255, 156/.test(sbox.shadow) && sbox.bg === 'rgb(34, 34, 39)' && sbox.padLeft === '0px', sbox);
  await page.eval(pickerToggle);
  await sleep(800);
  await page.send('Page.captureScreenshot', { format: 'png' });
  await exposure(page);

  // ── spot → futures and back from the site's own menu (in-page navigation)
  const menu = (text) => page.eval(`(() => { const a = [...document.querySelectorAll('a')].find((e) => e.textContent.trim() === ${JSON.stringify(text)} && e.offsetParent); if (!a) return false; a.click(); return true; })()`);
  check('the site\'s menu has a Futures link', await menu('Futures'));
  await page.waitFor(`location.pathname.includes('futures') && !!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  await sleep(4000);
  const e2 = await exposure(page);
  check('spot → futures from the site\'s menu: the site\'s chart is never on screen uncovered', e2 && e2.ms <= 50, e2);
  const a9 = await agree(page, null);
  check('… and the Pro chart shows the site chart\'s interval there', a9.ok, a9);
  check('the site\'s menu has a Spot link', await menu('Spot'));
  await page.waitFor(`!location.pathname.includes('futures') && !!document.querySelector('[data-tl-overlay] iframe[data-tl-chart]')`, { timeout: 60000 });
  await sleep(4000);
  const e3 = await exposure(page);
  check('futures → spot from the site\'s menu: the site\'s chart is never on screen uncovered', e3 && e3.ms <= 50, e3);

  const ours = logs.filter((l) => /TradeEyeShot|chrome-extension:\/\//.test(l.text) && /error|exception/i.test(l.type));
  check('no errors from the extension', ours.length === 0, ours.slice(0, 5));
} catch (e) {
  check('run completed', false, String((e && e.stack) || e));
} finally {
  browser.close();
  proc.kill();
}
console.log(`\n${pass}/${pass + fails.length} checks passed`);
process.exitCode = fails.length ? 1 : 0;
