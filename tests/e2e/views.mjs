// node views.mjs — Pro mode's chart views on the live site's BTC futures page (logged out,
// throwaway profile, the real extension): Standard (std.html, the simple chart), TradeView (the Pro chart) and
// Depth (depth.html on the market data's order book stream), switched from the tabs row and remembered.
import { futuresPage } from './sites.mjs';
import { launch, newPage, sleep, session, collectConsole, OUT as OUT_DIR } from './cdp.mjs';
import { mkdirSync } from 'node:fs';
mkdirSync(OUT_DIR, { recursive: true });
const PORT = Number(process.env.PORT || 9673);
const { proc, browser } = await launch({ port: PORT });
const logs = collectConsole(browser);
let pass = 0;
const fails = [];
function check(label, ok, detail) {
  if (ok) { pass++; console.log(`PASS  ${label}`); } else { fails.push(label); console.log(`FAIL  ${label}  — ${JSON.stringify(detail)}`); }
}

const SNAP = `(() => {
  const tabs = document.querySelector('[data-tl-tabs]');
  if (!tabs) return null;
  const r = tabs.shadowRoot;
  const vis = (e) => !!e && e.isConnected && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().width > 100;
  const chart = document.querySelector('[data-tl-chart]');
  const frames = [...document.querySelectorAll('[data-tl-view]')].map((f) => ({ page: f.src.split('?')[0].split('/').pop(), query: f.src.split('?')[1] || '', shown: vis(f), rect: (() => { const b = f.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; })() }));
  const pane = chart && chart.closest('[data-tl-chart-host]');
  return {
    views: [...r.querySelectorAll('.view')].map((b) => ({ label: b.textContent, on: b.getAttribute('aria-pressed') === 'true', color: getComputedStyle(b).color, size: getComputedStyle(b).fontSize })),
    viewsShown: !r.querySelector('.views').hidden,
    standardShown: vis(pane),
    frames,
  };
})()`;

async function frameSession(file, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const { targetInfos } = await browser.send('Target.getTargets');
    const t = targetInfos.find((x) => x.url.startsWith('chrome-extension://') && x.url.includes(`/${file}`));
    if (t) {
      const s = await session(browser, t.targetId);
      await s.send('Runtime.enable');
      return s;
    }
    await sleep(300);
  }
  throw new Error(`${file} target not found`);
}

try {
  const page = await newPage(browser, futuresPage('BTCUSDT'));
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await page.waitFor(`!!document.querySelector('[data-tl-chart]')`, { timeout: 40000 });
  await sleep(4000);
  const click = (v) => page.eval(`(() => { const b = document.querySelector('[data-tl-tabs]').shadowRoot.querySelector('button[data-view="${v}"]'); b.click(); return true; })()`);
  const snap = () => page.eval(SNAP);

  const s0 = await snap();
  check('tabs row: Standard | TradeView | Depth, 12 px, TradeView (the Pro chart) chosen (orange), the others grey', s0.views.map((v) => v.label).join('|') === 'Standard|TradeView|Depth' && s0.views.every((v) => v.size === '12px') && s0.views[1].on && s0.views[1].color === 'rgb(255, 156, 47)' && [s0.views[0], s0.views[2]].every((v) => !v.on && v.color === 'rgb(106, 110, 114)'), s0.views);
  check('TradeView: the Pro chart shows, no other view loaded', s0.standardShown && s0.frames.length === 0, s0);

  // Depth
  await click('depth');
  await sleep(1000);
  const d = await snap();
  check('Depth: depth.html for the resolved market shown over the Pro chart (kept underneath)', !d.standardShown && d.frames.length === 1 && d.frames[0].page === 'depth.html' && d.frames[0].shown && /symbol=BTCUSDT/.test(d.frames[0].query) && /category=linear/.test(d.frames[0].query) && !!(await page.eval(`!!document.querySelector('[data-tl-chart]')`)), d);
  const ds = await frameSession('depth.html');
  const info = await ds.waitFor(`globalThis.__tlDepth && __tlDepth.info().bids > 20 && __tlDepth.info().asks > 20 && __tlDepth.info()`, { timeout: 25000 });
  check('Depth: the market data\'s order book streamed (up to 200 levels a side) and drawn around the mid price', info.bids <= 200 && info.asks <= 200 && info.lo < info.mid && info.mid < info.hi && info.drawn > 0, info);
  const w = await ds.eval(`document.getElementById('depth').clientWidth`);
  const tipText = await ds.eval(`__tlDepth.hover(${Math.round(w * 0.25)})`);
  check('Depth: hovering shows the price and the running totals in BTC and USDT', /Price/.test(tipText || '') && /Sum \(BTC\)/.test(tipText || '') && /Sum \(USDT\)/.test(tipText || ''), tipText);
  const sum = await ds.eval(`(() => { const i = __tlDepth.info(); const left = __tlDepth.sumAt(i.lo + (i.mid - i.lo) * 0.5); const right = __tlDepth.sumAt(i.mid + (i.hi - i.mid) * 0.5); return { left, right }; })()`);
  check('Depth: left of the mid sums bids, right of it asks; totals grow away from the mid', sum.left.side === 'bids' && sum.right.side === 'asks' && sum.left.cum > 0 && sum.right.cum > 0 && sum.left.value > 0, sum);
  await page.shot('views-depth');
  check('Depth is remembered (setting chartView)', await page.iso(`TL.loadSettings().then((s) => s.chartView)`) === 'depth');

  // Standard: the simple chart (std.html)
  await click('advanced');
  await sleep(1500);
  const t = await snap();
  check('Standard: std.html for the resolved market, at the shared interval; the depth chart closed (its stream stops)', !t.standardShown && t.frames.length === 1 && t.frames[0].page === 'std.html' && t.frames[0].shown && /symbol=BTCUSDT/.test(t.frames[0].query) && /category=linear/.test(t.frames[0].query) && /mirror=1/.test(t.frames[0].query), t);
  const sd = await frameSession('std.html');
  await sd.waitFor(`!!(window.__tlStd && __tlStd.chart.getDataList().length > 100)`, { timeout: 30000 });
  await sleep(1500);
  const CLOSE_LINE = `const closeLine = () => { const r = __tlStd.chart.getIndicators({ name: 'STD_CLOSE' }); const i = Array.isArray(r) ? r[0] : null; return i ? { visible: i.visible, z: i.zLevel } : null; };`;
  const sv = await sd.eval(`(() => { ${CLOSE_LINE} const c = __tlStd.chart; const st = c.getStyles(); return {
    ivs: [...document.querySelectorAll('#intervals .iv')].map((b) => b.textContent).join(' '), more: !!document.querySelector('#intervals .more'),
    price: (document.querySelector('.price') || {}).textContent, types: [...document.querySelectorAll('.type')].map((b) => b.dataset.type + (b.classList.contains('is-active') ? '*' : '')).join(' '),
    legend: document.getElementById('legend').innerText.replace(/\\n/g, ' '), vol: document.getElementById('vol-legend').innerText.replace(/\\n/g, ' '),
    high: st.candle.priceMark.high.show, low: st.candle.priceMark.low.show, last: st.candle.priceMark.last.show, sep: c.getThousandsSeparator ? c.getThousandsSeparator().sign : null,
    type: st.candle.type, iv: __tlStd.view().interval, close: closeLine() }; })()`);
  check('Standard: one interval row 1s 1m 5m 15m 30m 1h 4h D with ▾ for the rest, "Last Traded Price ▾", area / candles (candles chosen)', sv.ivs === '1s 1m 5m 15m 30m 1h 4h D' && sv.more && sv.price === 'Last Traded Price' && sv.types === 'area candle*', sv);
  check('Standard: legend O H L C, Change and Range with %, the mark price (.MBTCUSDT), prices with thousands separators', /^O=[\d,]+\.\d+ H=[\d,]+\.\d+ L=[\d,]+\.\d+ C=[\d,]+\.\d+ Change=[+−]?[\d,]+\.\d+ \([+−]?\d+\.\d\d%\) Range=[\d,]+\.\d+ \(\d+\.\d\d%\)/.test(sv.legend) && /\.MBTCUSDT [\d,]+\.\d+/.test(sv.legend) && /\d,\d{3}\./.test(sv.legend) && sv.sep === ',', sv.legend);
  check('Standard: volume legend Volume(BTC), Volume(USDT), MA20', /^Volume\(BTC\) [\d,.]+ Volume\(USDT\) [\d,.]+ MA20 [\d,.]+/.test(sv.vol), sv.vol);
  check('Standard: high / low marks of the visible bars, the last-price line, a line through the closes under the candles', sv.high && sv.low && sv.last && sv.type === 'candle_solid' && sv.close && sv.close.visible && sv.close.z < 0, sv);
  const proIv = await page.eval(`(() => { const f = document.querySelector('[data-tl-chart]'); return f ? new URL(f.src).searchParams.get('iv') : null; })()`);
  const proNowIv = await (await frameSession('pro.html')).eval('__tlKline.view().interval');
  check('Standard: opens at the Pro chart\'s interval', sv.iv === proNowIv, { std: sv.iv, pro: proNowIv, proAddress: proIv });
  // an interval picked here: the site's chart and the Pro chart follow, and it is saved
  const pick = sv.iv === '60' ? '240' : '60';
  await sd.eval(`document.querySelector('#intervals .iv[data-code="${pick}"]').click()`);
  await sleep(4000);
  const siteHdr = await page.eval(`(() => { const f = document.querySelector('#chart_container iframe'); const h = f && f.contentDocument && f.contentDocument.getElementById('header-toolbar-intervals'); return h ? h.textContent.trim() : null; })()`);
  const kf = await frameSession('pro.html');
  const proNow = await kf.eval('__tlKline.view().interval');
  const stored = await page.iso(`TL.loadSettings().then((s) => s.tvInterval)`);
  check(`Standard: ${pick === '60' ? '1h' : '4h'} picked there → shown there, on the site's chart and the Pro chart, and saved`, (await sd.eval('__tlStd.view().interval')) === pick && siteHdr === (pick === '60' ? '1h' : '4h') && proNow === pick && stored === pick, { siteHdr, proNow, stored });
  // area and the mark price, saved; back again
  await sd.eval(`document.querySelector('.type[data-type="area"]').click()`);
  await sleep(800);
  const area = await sd.eval(`(() => { ${CLOSE_LINE} return { type: __tlStd.chart.getStyles().candle.type, high: __tlStd.chart.getStyles().candle.priceMark.high.show, close: closeLine() }; })()`);
  check('Standard: area chosen → an area chart (no high / low marks, no close line), saved', area.type === 'area' && !area.high && area.close && !area.close.visible && (await page.iso(`TL.loadSettings().then((s) => s.stdChartType)`)) === 'area', area);
  await sd.eval(`document.querySelector('.price').click()`);
  await sleep(300);
  await sd.eval(`[...document.querySelectorAll('.pop button')].find((b) => b.textContent === 'Mark Price').click()`);
  await sd.waitFor(`__tlStd.chart.getSymbol().ticker === '.MBTCUSDT' && __tlStd.chart.getDataList().length > 50 && !/\\.MBTCUSDT/.test(document.getElementById('legend').innerText)`, { timeout: 20000 }).catch(() => null);
  const mk = await sd.eval(`({ price: document.querySelector('.price').textContent, legend: document.getElementById('legend').innerText })`);
  check('Standard: Mark Price chosen → the mark-price series, saved', mk.price === 'Mark Price' && !/\.MBTCUSDT/.test(mk.legend) && (await page.iso(`TL.loadSettings().then((s) => s.stdPriceSource)`)) === 'mark', mk);
  await page.shot('views-standard');
  await sd.eval(`document.querySelector('.price').click()`);
  await sleep(300);
  await sd.eval(`[...document.querySelectorAll('.pop button')].find((b) => b.textContent === 'Last Traded Price').click()`);
  await sd.eval(`document.querySelector('.type[data-type="candle"]').click()`);
  await sleep(800);

  // back to TradeView: instant, Standard kept loaded underneath
  await click('standard');
  await sleep(500);
  const st = await snap();
  check('TradeView again: the Pro chart shows; Standard stays loaded, hidden', st.standardShown && st.frames.length === 1 && st.frames[0].page === 'std.html' && !st.frames[0].shown, st);

  // the views belong to the Chart tab
  await page.eval(`document.querySelector('[data-tl-tabs]').shadowRoot.querySelector('button[data-tab="overview"]').click()`);
  await sleep(500);
  const ov = await snap();
  await page.eval(`document.querySelector('[data-tl-tabs]').shadowRoot.querySelector('button[data-tab="chart"]').click()`);
  await sleep(500);
  const back = await snap();
  check('the view switches show only on the Chart tab', !ov.viewsShown && back.viewsShown, [ov.viewsShown, back.viewsShown]);

  // remembered across a reload
  await click('depth');
  await sleep(800);
  await page.send('Page.reload', {});
  await page.waitFor(`!!document.querySelector('[data-tl-view]')`, { timeout: 40000 });
  await sleep(2000);
  const rl = await snap();
  check('after a reload the chosen view (Depth) opens', rl.views[2].on && rl.frames.some((f) => f.page === 'depth.html' && f.shown), rl);
  await click('standard');
  await sleep(800);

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
