// End-to-end check of the unpacked extension against the live site: the chart.html
// modes ('widget' and 'native'). The default 'pro' mode is covered by e2e-pro.mjs, so the
// setup switches the fresh profile to 'widget' first.
//   node e2e.mjs        (TL_PORT picks the CDP port, TL_PROFILES the directory for the throwaway profile)
import { futuresPage, sitePage, WIDGET_URL, CHART_EXCHANGE } from './sites.mjs';
import { launch, newPage, chartFrame, collectConsole, sleep, extensionId } from './cdp.mjs';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const overlayState = `(() => {
  const cc = document.getElementById('chart_container');
  const ovs = document.querySelectorAll('[data-tl-overlay]');
  const ov = ovs[0];
  // Overlay is placed on #chart_container or (on the site) its same-box parent.
  const host = ov ? ov.parentElement : (cc && cc.parentElement);
  const ifr = ov && ov.querySelector('iframe');
  const pill = document.querySelector('[data-tl-pill]');
  return {
    count: ovs.length,
    inHost: !!(ov && cc && (host === cc || host.contains(cc))),
    src: ifr ? ifr.src : null,
    rect: ov ? [Math.round(ov.getBoundingClientRect().width), Math.round(ov.getBoundingClientRect().height)] : null,
    hostRect: host ? [Math.round(host.getBoundingClientRect().width), Math.round(host.getBoundingClientRect().height)] : null,
    hostStyle: cc ? [cc.getAttribute('style'), cc.parentElement.getAttribute('style')] : null,
    pill: pill ? pill.textContent : null,
    url: location.pathname,
  };
})()`;

const launchOpts = { port: Number(process.env.TL_PORT || 9446) };
if (process.env.TL_PROFILES) launchOpts.profileRoot = process.env.TL_PROFILES;
const { proc, browser } = await launch(launchOpts);
const logs = collectConsole(browser);
let page;
try {
  // 0. Setup (not a check): start in 'widget' mode, as the popup would set it, with the Pro
  //    mode's Baseline chart type (tvChartType 10) stored: chart.html and the popup must not mind it.
  const extId = await extensionId(browser);
  const setup = await newPage(browser, `chrome-extension://${extId}/popup.html`);
  await setup.waitFor(`!!globalThis.TL`, { timeout: 15000 });
  const mode0 = await setup.eval(`TL.saveSettings({ mode: 'widget', tvChartType: 10 }).then((s) => s.mode)`);
  if (mode0 !== 'widget') throw new Error('setup: could not switch to widget mode: ' + mode0);
  console.log('setup: mode set to widget (the default is pro)');
  await browser.send('Target.closeTarget', { targetId: setup.targetId });

  // 1. Futures page: overlay appears over #chart_container with chart.html for SOL perp.
  page = await newPage(browser, futuresPage('SOLINR?nav=futures-home'));
  await page.waitFor(`!!document.querySelector('[data-tl-overlay] iframe')`, { timeout: 40000 });
  let st = await page.eval(overlayState);
  check('futures: one overlay over #chart_container', st.count === 1 && st.inHost, JSON.stringify(st));
  check('futures: overlay covers host', st.rect && st.hostRect && st.rect[0] === st.hostRect[0] && st.rect[1] === st.hostRect[1], `${st.rect} vs ${st.hostRect}`);
  const src = new URL(st.src);
  check('futures: chart.html params', src.pathname.endsWith('/chart.html') && src.searchParams.get('base') === 'SOL' && src.searchParams.get('market') === 'perp' && src.searchParams.get('site') === 'site1', st.src);
  const extOrigin = `${src.protocol}//${src.host}`; // Node's URL gives origin 'null' for chrome-extension:

  let { s: chart } = await chartFrame(browser);
  await chart.waitFor(`!!document.querySelector('iframe[src^="${WIDGET_URL}"]')`, { timeout: 30000 }).catch(() => {});
  const tvSrc = await chart.eval(`(() => { const f = document.querySelector('iframe'); return f ? f.src : null; })()`);
  check('widget mode: widget iframe for the SOLUSDT perpetual', tvSrc && decodeURIComponent(tvSrc).includes(`${CHART_EXCHANGE}:SOLUSDT.P`), tvSrc && tvSrc.slice(0, 160));
  const header1 = await chart.eval(`document.body.innerText.slice(0, 200)`);
  check('chart header names the market symbol', /SOLUSDT/.test(header1), JSON.stringify(header1));
  await sleep(6000);
  console.log('shot', await page.shot('01-futures-widget'));

  // 2. SPA symbol switch (pushState + popstate, like the site's router).
  await page.eval(`history.pushState({}, '', '/pro/futures-perpetual/BTCINR'); dispatchEvent(new PopStateEvent('popstate', { state: {} })); true`);
  await page.waitFor(`(() => { const f = document.querySelector('[data-tl-overlay] iframe'); return f && f.src.includes('base=BTC'); })()`, { timeout: 20000 });
  st = await page.eval(overlayState);
  check('SPA switch → BTC, still exactly one overlay', st.count === 1 && st.src.includes('base=BTC'), JSON.stringify(st));
  await sleep(8000);
  st = await page.eval(overlayState);
  check('SPA switch: overlay still attached after site re-render', st.count === 1 && st.inHost, JSON.stringify(st));

  // 3. Native mode via settings (as the popup would do).
  const popup = await newPage(browser, `${extOrigin}/popup.html`);
  await popup.waitFor(`!!globalThis.TL`, { timeout: 10000 });
  await popup.eval(`TL.saveSettings({ mode: 'native' }).then(() => true)`);
  ({ s: chart } = await chartFrame(browser));
  await chart.waitFor(`document.querySelectorAll('canvas').length > 0`, { timeout: 20000 });
  await sleep(5000);
  const native = await chart.eval(`({ canvases: document.querySelectorAll('canvas').length, text: document.body.innerText.slice(0, 400), tvIframe: !!document.querySelector('iframe[src^="${WIDGET_URL}"]') })`);
  check('native mode: canvas chart rendered, widget iframe gone', native.canvases > 0 && !native.tvIframe, JSON.stringify(native));
  check('native mode: legend shows mark price line', /\.MBTCUSDT/.test(native.text), JSON.stringify(native.text));
  console.log('shot', await page.shot('02-futures-native'));

  // 4. Disable → original chart fully restored; enable → back.
  await popup.eval(`TL.saveSettings({ enabled: false }).then(() => true)`);
  await page.waitFor(`document.querySelectorAll('[data-tl-overlay]').length === 0`, { timeout: 10000 });
  st = await page.eval(overlayState);
  check('disable: overlay removed, host style restored', st.count === 0 && !st.pill && st.hostStyle && st.hostStyle.every((v) => v === null || v === ''), JSON.stringify(st));
  console.log('shot', await page.shot('03-disabled-original'));
  await popup.eval(`TL.saveSettings({ enabled: true, mode: 'widget' }).then(() => true)`);
  await page.waitFor(`document.querySelectorAll('[data-tl-overlay]').length === 1`, { timeout: 10000 });
  check('re-enable: overlay back', true);

  // 5. "Original" button inside the chart → overlay hidden + restore pill → pill restores.
  ({ s: chart } = await chartFrame(browser));
  await sleep(1500);
  const clicked = await chart.eval(`(() => { const b = [...document.querySelectorAll('button')].find(b => /original/i.test(b.textContent)); if (b) b.click(); return !!b; })()`);
  check('Original button exists', clicked);
  await page.waitFor(`document.querySelectorAll('[data-tl-overlay]').length === 0 && !!document.querySelector('[data-tl-pill]')`, { timeout: 10000 });
  st = await page.eval(overlayState);
  check('Original → overlay hidden, restore pill shown', st.count === 0 && /Show Pro chart/.test(st.pill || ''), JSON.stringify(st));
  console.log('shot', await page.shot('04-original-with-pill'));
  await page.eval(`document.querySelector('[data-tl-pill]').click(); true`);
  await page.waitFor(`document.querySelectorAll('[data-tl-overlay]').length === 1`, { timeout: 10000 });
  check('pill click → overlay restored', true);

  // 6. Spot page.
  await page.send('Page.navigate', { url: sitePage('/pro/btc-inr/csx') });
  await page.waitFor(`(() => { const f = document.querySelector('[data-tl-overlay] iframe'); return f && f.src.includes('market=spot'); })()`, { timeout: 40000 });
  ({ s: chart } = await chartFrame(browser));
  await sleep(6000);
  const spotSrc = await chart.eval(`(() => { const f = document.querySelector('iframe'); return f ? decodeURIComponent(f.src) : document.body.innerText.slice(0,200); })()`);
  check('spot page → BTCUSDT spot (no .P)', new RegExp(`${CHART_EXCHANGE}:BTCUSDT(&|$)`).test(spotSrc), spotSrc.slice(0, 200));
  console.log('shot', await page.shot('05-spot'));

  // 7. Multiplier contract.
  await page.send('Page.navigate', { url: futuresPage('1000PEPEINR') });
  await page.waitFor(`(() => { const f = document.querySelector('[data-tl-overlay] iframe'); return f && f.src.includes('base=1000PEPE'); })()`, { timeout: 40000 });
  ({ s: chart } = await chartFrame(browser));
  await sleep(5000);
  const pepe = await chart.eval(`(() => { const f = document.querySelector('iframe'); return f ? decodeURIComponent(f.src) : document.body.innerText.slice(0,200); })()`);
  check('1000PEPE perp → 1000PEPEUSDT perpetual', pepe.includes(`${CHART_EXCHANGE}:1000PEPEUSDT.P`), pepe.slice(0, 200));

  // 8. Popup renders.
  await popup.send('Page.reload', {});
  await sleep(2000);
  console.log('shot', await popup.shot('06-popup'));
  const popupText = await popup.eval(`document.body.innerText.slice(0, 600)`);
  check('popup renders controls', /Pro/.test(popupText) && /Advanced/.test(popupText) && /Native/.test(popupText), JSON.stringify(popupText.slice(0, 200)));
  const kept = await popup.eval(`TL.loadSettings().then((s) => s.tvChartType)`);
  const extErr = logs.filter((l) => l.type === 'exception' && /chrome-extension:/.test(l.text));
  check('tvChartType 10 (Baseline) stored throughout: kept by the popup and the mode switches, no exception in the extension pages', kept === 10 && !extErr.length, JSON.stringify({ kept, extErr: extErr.slice(0, 3) }));
} catch (e) {
  check('e2e run completed', false, String(e && e.stack || e));
  try { console.log('shot', await page.shot('zz-failure')); } catch {}
} finally {
  const ours = logs.filter((l) => /TradeEyeShot|chrome-extension|exception/i.test(l.text) || l.type === 'exception');
  console.log('\n--- extension-related console output ---');
  for (const l of ours.slice(0, 40)) console.log(l.type, l.text);
  console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed`);
  browser.close();
  proc.kill();
}
