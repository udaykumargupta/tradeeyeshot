// node site2.mjs — the second supported site (site2 in src/sites.js), live, logged out, the real extension in a
// visible Chrome for Testing window (the site's spot pages turn a headless browser away). Its chart is a frame of
// another origin, so our chart keeps its own saved interval there and the page theme does not apply.
import { site2Futures, site2Spot } from './sites.mjs';
import { launch, newPage, session, sleep, extensionId, collectConsole } from './cdp.mjs';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
};
const STATE = `(() => { const ov = document.querySelector('[data-tl-overlay]'); const f = ov && ov.querySelector('iframe[data-tl-chart]'); const q = f ? new URLSearchParams(f.src.split('?')[1]) : null; const c = document.getElementById('tv_chart_container'); const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round); };
  return { path: location.pathname, overlays: document.querySelectorAll('[data-tl-overlay]').length, chart: q ? q.get('symbol') + '/' + q.get('category') : null, iv: q ? q.get('iv') : null, ovRect: r(ov), siteRect: r(c), look: document.documentElement.classList.contains('tl-look'), tabs: !!document.querySelector('[data-tl-tabs]'), pill: (document.querySelector('[data-tl-pill]') || {}).textContent || null }; })()`;

const { proc, browser } = await launch({ port: Number(process.env.PORT || 9674), headless: false });
const logs = collectConsole(browser);
const until = async (p, test, ms = 30000) => { const t0 = Date.now(); let s = null; while (Date.now() - t0 < ms) { s = await p.eval(STATE).catch(() => null); if (s && test(s)) return { s, ms: Date.now() - t0 }; await sleep(300); } return { s, ms: null }; };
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
