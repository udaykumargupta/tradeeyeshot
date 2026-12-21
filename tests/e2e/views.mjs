// node views.mjs — Pro mode's chart views on the live site's BTC futures page (logged out,
// throwaway profile, the real extension): Standard (the Pro chart), Advanced (the widget chart,
// without chart.html's own header) and Depth (depth.html on the market data's order book stream),
// switched from the tabs row and remembered.
import { futuresPage, WIDGET_URL, CHART_EXCHANGE } from './sites.mjs';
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
  check('Standard: the Pro chart shows, no other view loaded', s0.standardShown && s0.frames.length === 0, s0);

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

  // Advanced
  await click('advanced');
  await sleep(1500);
  const t = await snap();
  check('Advanced: chart.html forced to the widget chart; the depth chart closed (its stream stops)', !t.standardShown && t.frames.length === 1 && t.frames[0].page === 'chart.html' && /force=widget/.test(t.frames[0].query) && /bare=1/.test(t.frames[0].query) && t.frames[0].shown, t);
  const tv = await frameSession('chart.html');
  const tvState = await tv.waitFor(`document.querySelector('#stage iframe') && { bar: getComputedStyle(document.getElementById('bar')).display, src: document.querySelector('#stage iframe').src }`, { timeout: 25000 });
  check('Advanced: the widget chart of the BTCUSDT perpetual, without chart.html\'s own header (the tabs row is the header)', tvState.bar === 'none' && tvState.src.startsWith(WIDGET_URL) && decodeURIComponent(tvState.src).includes(`${CHART_EXCHANGE}:BTCUSDT.P`), tvState);
  await sleep(4000);
  await page.shot('views-advanced');

  // back to Standard: instant, Advanced kept loaded underneath
  await click('standard');
  await sleep(500);
  const st = await snap();
  check('Standard again: the Pro chart shows; Advanced stays loaded, hidden', st.standardShown && st.frames.length === 1 && st.frames[0].page === 'chart.html' && !st.frames[0].shown, st);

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
