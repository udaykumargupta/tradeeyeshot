// node site2.mjs — the second supported site (site2 in src/sites.js), live, logged out, the real extension in a
// visible Chrome for Testing window (the site's spot pages turn a headless browser away). Its chart is a frame of
// another origin, so our chart keeps its own saved interval there and the page theme does not apply.
// Covers: futures and spot pages (INR, USDT, BTC and ETH quotes), the three chart views, the Overview / Data / Feed
// tabs, a resized window, multiplier names, a pair the market data doesn't list, in-page pair changes, Original,
// on / off, and the popup's status.
import { site2Futures, site2Spot } from './sites.mjs';
import { launch, newPage, session, sleep, extensionId, collectConsole } from './cdp.mjs';
import { SITE2 } from './sites.mjs';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
};
const STATE = `(() => { const ov = document.querySelector('[data-tl-overlay]'); const f = ov && ov.querySelector('iframe[data-tl-chart]'); const q = f ? new URLSearchParams(f.src.split('?')[1]) : null; const c = document.getElementById('tv_chart_container'); const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round); };
  const tabs = document.querySelector('[data-tl-tabs]'); const sr = tabs && tabs.shadowRoot;
  return { path: location.pathname, overlays: document.querySelectorAll('[data-tl-overlay]').length, chart: q ? q.get('symbol') + '/' + q.get('category') : null, iv: q ? q.get('iv') : null, ovRect: r(ov), siteRect: r(c), siteShown: !!c && getComputedStyle(c).visibility !== 'hidden', look: document.documentElement.classList.contains('tl-look'), tabs: !!tabs, pill: (document.querySelector('[data-tl-pill]') || {}).textContent || null,
    sel: sr ? [...sr.querySelectorAll('.tab')].filter((b) => b.getAttribute('aria-selected') === 'true').map((b) => b.textContent.trim()).join() : null,
    views: [...document.querySelectorAll('[data-tl-view]')].map((v) => v.src.split('?')[0].split('/').pop() + (v.getBoundingClientRect().width > 100 && getComputedStyle(v).visibility !== 'hidden' ? '*' : '')) }; })()`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const { proc, browser } = await launch({ port: Number(process.env.PORT || 9674), headless: false, extraArgs: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'] }); // a window behind others still draws
const logs = collectConsole(browser);
const until = async (p, test, ms = 30000) => { const t0 = Date.now(); let s = null; while (Date.now() - t0 < ms) { s = await p.eval(STATE).catch(() => null); if (s && test(s)) return { s, ms: Date.now() - t0 }; await sleep(300); } return { s, ms: null }; };
// An extension page's frame (pro.html, std.html, depth.html) once `ready` holds there.
const frame = async (file, ready, ms = 40000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const { targetInfos } = await browser.send('Target.getTargets'); for (const t of targetInfos.filter((x) => x.url.includes(`/${file}?`))) { try { const s = await session(browser, t.targetId); await s.send('Runtime.enable'); if (await s.eval(`!!(${ready})`)) return s; } catch (_) {} } await sleep(500); } return null; };
const shadowClick = (page, sel, text) => page.eval(`(() => { const b = [...document.querySelector('[data-tl-tabs]').shadowRoot.querySelectorAll(${JSON.stringify(sel)})].find((x) => ${text ? `x.textContent.trim() === ${JSON.stringify(text)}` : 'true'}); if (!b) return false; b.click(); return true; })()`);
const clickView = (page, v) => shadowClick(page, `button[data-view="${v}"]`);
const clickTab = (page, label) => shadowClick(page, 'button', label);
const panelText = (page) => page.eval(`(() => { const p = [...document.querySelectorAll('[data-tl-overlay] div')].find((d) => d.shadowRoot && d.shadowRoot.querySelector('.wrap')); return p ? p.shadowRoot.querySelector('.wrap').innerText.replace(/\\s+/g, ' ').slice(0, 300) : null; })()`);
try {
  const ext = await extensionId(browser);
  const popup = await newPage(browser, `chrome-extension://${ext}/popup.html`);
  await popup.waitFor('!!globalThis.TL', { timeout: 15000 });
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', newWindow: true });
  const page = await session(browser, targetId);
  for (const m of ['Page.enable', 'Runtime.enable']) await page.send(m);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

  // futures
  await page.send('Page.navigate', { url: site2Futures('BTC') });
  let w = await until(page, (s) => s.chart);
  check('futures B-BTC_USDT → the Pro chart of the BTCUSDT perpetual', w.s && w.s.chart === 'BTCUSDT/linear', w.s);
  check('… shown within 8 s of the navigation (no wait for an interval the site\'s chart can\'t share)', w.ms !== null && w.ms < 8000, `${w.ms} ms`);
  check('… covering the site\'s chart box exactly, one overlay, tabs row, no page theme', w.s && w.s.overlays === 1 && JSON.stringify(w.s.ovRect) === JSON.stringify(w.s.siteRect) && w.s.tabs && !w.s.look, w.s);
  const stored = await popup.eval(`TL.loadSettings().then((s) => s.tvInterval)`);
  const kf = await (async () => { for (let i = 0; i < 60; i++) { const { targetInfos } = await browser.send('Target.getTargets'); const t = targetInfos.find((x) => x.type === 'iframe' && x.url.includes('/pro.html?')); if (t) { const s = await session(browser, t.targetId); await s.send('Runtime.enable'); try { await s.waitFor('window.__tlKline && __tlKline.chart.getDataList().length > 50', { timeout: 20000 }); return s; } catch (_) {} } await sleep(300); } return null; })();
  check('… the chart opens at the saved interval, with bars', kf && (await kf.eval('__tlKline.view().interval')) === stored, stored);
  await sleep(2000);
  const prices = { ours: kf && (await kf.eval('(() => { const d = __tlKline.chart.getDataList(); return d[d.length - 1].close; })()')), site: await (async () => { for (let i = 0; i < 30; i++) { const m = /^([\d,]+\.?\d*) \|/.exec(await page.eval('document.title')); if (m) return Number(m[1].replace(/,/g, '')); await sleep(500); } return null; })() }; // the site's title leads with its price once it has one
  check('… its last price within 1 % of the price the site shows', prices.ours && prices.site && Math.abs(prices.ours - prices.site) / prices.site < 0.01, prices);
  const status = await popup.eval(`new Promise((r) => chrome.tabs.query({}, async (tabs) => { for (const t of tabs) { const x = await new Promise((q) => chrome.tabs.sendMessage(t.id, { type: 'tl:status' }, { frameId: 0 }, (y) => { void chrome.runtime.lastError; q(y); })); if (x && x.status) return r(x); } r(null); }))`);
  check('… the popup\'s status: active, this site, BTCUSDT', status && status.status === 'active' && status.site === 'site2' && status.symbol === 'BTCUSDT', status);

  // the other chart views
  await clickView(page, 'advanced');
  const sd = await frame('std.html', `window.__tlStd && __tlStd.chart.getDataList().length > 50 && /\\.MBTCUSDT [\\d,]+\\.\\d/.test(document.getElementById('legend').innerText)`);
  w = await until(page, (s) => s.views.includes('std.html*'));
  const sv = sd && (await sd.eval(`({ legend: document.getElementById('legend').innerText.replace(/\\n/g, ' '), vol: document.getElementById('vol-legend').innerText.replace(/\\n/g, ' '), iv: __tlStd.view().interval })`));
  check('Standard: the simple chart with its legend (O H L C, the mark price) and volume legend', !!sd && sv && /^O=[\d,]+\.\d+ H=/.test(sv.legend) && /\.MBTCUSDT [\d,]+\.\d/.test(sv.legend) && /^Volume\(BTC\) [\d,.]+ Volume\(USDT\)/.test(sv.vol), { views: w.s && w.s.views, sv });
  if (sd) {
    const pick = sv.iv === '15' ? '60' : '15';
    await sd.eval(`document.querySelector('#intervals .iv[data-code="${pick}"]').click()`);
    await sleep(2500);
    const after = { std: await sd.eval('__tlStd.view().interval'), pro: await kf.eval('__tlKline.view().interval'), saved: await popup.eval(`TL.loadSettings().then((s) => s.tvInterval)`) };
    check(`Standard: interval ${pick} picked there → the Pro chart follows and it is saved`, after.std === pick && after.pro === pick && after.saved === pick, after);
  }
  await clickView(page, 'depth');
  const ds = await frame('depth.html', 'globalThis.__tlDepth && __tlDepth.info().bids > 20 && __tlDepth.info().asks > 20');
  const di = ds && (await ds.eval('__tlDepth.info()'));
  check('Depth: the order book streamed and drawn around the mid price', !!di && di.lo < di.mid && di.mid < di.hi, di);
  await clickView(page, 'standard');
  w = await until(page, (s) => !s.views.some((v) => v.endsWith('*')));
  check('TradeView again: no other view shown', w.ms !== null, w.s);

  // Overview / Data / Feed
  for (const [tab, re] of [['Overview', /BTCUSDT Perpetual [\d,]+\.\d+ .*Mark price/], ['Data', /BTCUSDT Perpetual Open interest/], ['Feed', /BTCUSDT Perpetual Feed/]]) {
    await clickTab(page, tab);
    let txt = null;
    for (let i = 0; i < 40 && !(txt && re.test(txt)); i++) { await sleep(500); txt = await panelText(page); }
    const s = await page.eval(STATE);
    check(`${tab} tab: its panel for BTC, over the same box`, s.sel === tab && re.test(txt || '') && same(s.ovRect, s.siteRect), { sel: s.sel, txt: txt && txt.slice(0, 120) });
  }
  await clickTab(page, 'Chart');

  // a smaller window: the cover follows the site's chart box
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await sleep(2500);
  let s1 = await page.eval(STATE);
  check('window 1280×860 → the cover follows the site\'s chart box', same(s1.ovRect, s1.siteRect) && s1.ovRect[2] > 200 && s1.ovRect[2] < 1000, s1.ovRect);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

  // another page: the chosen view is remembered
  await clickView(page, 'advanced');
  await sleep(800);
  await page.send('Page.navigate', { url: site2Futures('ETH') });
  w = await until(page, (s) => s.chart === 'ETHUSDT/linear' && s.views.includes('std.html*'));
  check('ETH futures → ETHUSDT, the Standard view remembered', w.ms !== null, w.s);
  await clickView(page, 'standard');
  await sleep(500);

  // names and markets that differ between the site and the market data
  for (const [url, want, label] of [
    [site2Futures('1000SHIB'), 'SHIB1000USDT/linear', 'B-1000SHIB_USDT → SHIB1000USDT (the multiplier the other way round)'],
    [site2Futures('1MBABYDOGE'), '1000000BABYDOGEUSDT/linear', 'B-1MBABYDOGE_USDT → 1000000BABYDOGEUSDT (1M is a million)'],
    [site2Spot('ETHBTC'), 'ETHUSDT/spot', 'spot ETHBTC → the ETHUSDT spot market'],
    [site2Spot('XRPETH'), 'XRPUSDT/spot', 'spot XRPETH → the XRPUSDT spot market'],
  ]) {
    await page.send('Page.navigate', { url });
    w = await until(page, (s) => s.chart === want, 25000);
    check(label, w.ms !== null, w.s && { path: w.s.path, chart: w.s.chart, pill: w.s.pill });
  }
  await page.send('Page.navigate', { url: site2Futures('KOMA') });
  w = await until(page, (s) => s.pill && !s.overlays, 25000);
  check('a pair the market data doesn\'t list (B-KOMA_USDT) → the site\'s own chart, shown, with the "No market data" pill', w.s && !w.s.overlays && w.s.siteShown && w.s.pill === 'No market data', w.s && { pill: w.s.pill, overlays: w.s.overlays, shown: w.s.siteShown });
  await page.send('Page.navigate', { url: SITE2 + '/' });
  await sleep(5000);
  s1 = await page.eval(STATE);
  check('the home page → nothing of ours', !s1.overlays && !s1.pill && !s1.tabs, s1);

  // spot: INR and USDT pairs
  await page.send('Page.navigate', { url: site2Spot('BTCINR') });
  w = await until(page, (s) => s.chart === 'BTCUSDT/spot');
  check('spot BTCINR → the BTCUSDT spot market, covering the site\'s chart', w.s && w.s.chart === 'BTCUSDT/spot' && JSON.stringify(w.s.ovRect) === JSON.stringify(w.s.siteRect) && !w.s.look, w.s);
  await page.send('Page.navigate', { url: site2Spot('ETHUSDT') });
  w = await until(page, (s) => s.chart === 'ETHUSDT/spot');
  check('spot ETHUSDT → the ETHUSDT spot market', w.s && w.s.chart === 'ETHUSDT/spot', w.s);

  // in-page navigation: a pair picked in the site's own market list
  await sleep(2000);
  const picked = await page.eval(`(() => { const rows = [...document.querySelectorAll('cdcx-dot-separated-pair-name, [class*=pair-name i]')].filter((e) => e.offsetParent && e.getBoundingClientRect().left < 260); const row = rows.find((e) => /^SOL\\W+USDT$/.test(e.textContent.replace(/\\s+/g, ' ').trim())) || rows.find((e) => !/ETH/.test(e.textContent)); if (!row) return null; row.click(); return row.textContent.replace(/\\s+/g, ' ').trim(); })()`);
  w = await until(page, (s) => s.path !== '/trade/ETHUSDT' && s.chart && !s.chart.startsWith('ETHUSDT'));
  check(`pair picked in the site's list (${picked}) → ours follows without a reload, still one overlay`, !!picked && w.s && w.s.overlays === 1 && w.s.chart && w.s.chart.endsWith('/spot'), w.s);

  // Original + pill, off / on
  await page.eval(`(() => { const t = document.querySelector('[data-tl-tabs]'); [...t.shadowRoot.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Original').click(); return true; })()`);
  w = await until(page, (s) => !s.overlays && s.pill);
  check('Original → the site\'s chart with the "Show Pro chart" pill', w.s && /Show Pro chart/.test(w.s.pill || ''), w.s);
  await page.eval(`document.querySelector('[data-tl-pill]').click(); true`);
  w = await until(page, (s) => s.chart);
  check('… the pill brings the Pro chart back', !!(w.s && w.s.chart), w.s);
  await popup.eval(`TL.saveSettings({ enabled: false }).then(() => true)`);
  w = await until(page, (s) => !s.overlays && !s.pill);
  check('extension off → the site\'s chart alone', w.s && !w.s.overlays && !w.s.pill, w.s);
  await popup.eval(`TL.saveSettings({ enabled: true }).then(() => true)`);
  w = await until(page, (s) => s.chart);
  check('extension on → the Pro chart again', !!(w.s && w.s.chart), w.s);

  const ours = logs.filter((l) => /TradeEyeShot|chrome-extension:\/\//.test(l.text) && /error|exception/i.test(l.type));
  check('no errors from the extension', ours.length === 0, ours.slice(0, 5));
} catch (e) {
  check('run completed', false, String((e && e.stack) || e));
} finally {
  console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
  browser.close();
  proc.kill();
}
