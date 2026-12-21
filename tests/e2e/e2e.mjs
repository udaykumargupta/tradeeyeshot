// End-to-end basics of the unpacked extension against the live site: the overlay and its Pro chart on futures and
// spot pages, in-page navigation, on / off, the Original view and its pill, a multiplier contract, the popup.
// The Pro chart itself is covered by e2e-pro.mjs, its views by views.mjs.
// Settings an older version left behind (the removed Advanced / Native chart types, their interval, spot pages shown
// as the perpetual) are stored first: this version must ignore them.
//   node e2e.mjs        (TL_PORT picks the CDP port, TL_PROFILES the directory for the throwaway profile)
import { futuresPage, sitePage } from './sites.mjs';
import { launch, newPage, collectConsole, sleep, extensionId } from './cdp.mjs';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const overlayState = `(() => {
  const cc = document.getElementById('chart_container');
  const ovs = document.querySelectorAll('[data-tl-overlay]');
  const ov = ovs[0];
  // The overlay is placed on #chart_container or (on the site) its same-box parent.
  const host = ov ? ov.parentElement : (cc && cc.parentElement);
  const ifr = ov && ov.querySelector('iframe[data-tl-chart]');
  const pill = document.querySelector('[data-tl-pill]');
  return {
    count: ovs.length,
    inHost: !!(ov && cc && (host === cc || host.contains(cc))),
    src: ifr ? ifr.src : null,
    frames: ov ? [...ov.querySelectorAll('iframe')].map((f) => new URL(f.src).pathname.split('/').pop()) : [],
    rect: ov ? [Math.round(ov.getBoundingClientRect().width), Math.round(ov.getBoundingClientRect().height)] : null,
    hostRect: host ? [Math.round(host.getBoundingClientRect().width), Math.round(host.getBoundingClientRect().height)] : null,
    hostStyle: cc ? [cc.getAttribute('style'), cc.parentElement.getAttribute('style')] : null,
    pill: pill ? pill.textContent : null,
  };
})()`;
const proSrc = (st) => (st.src ? new URL(st.src) : null);
const waitChart = (page, test) => page.waitFor(`(() => { const f = document.querySelector('[data-tl-overlay] iframe[data-tl-chart]'); return !!f && (${test})(new URL(f.src)); })()`, { timeout: 40000 });

const launchOpts = { port: Number(process.env.TL_PORT || 9446) };
if (process.env.TL_PROFILES) launchOpts.profileRoot = process.env.TL_PROFILES;
const { proc, browser } = await launch(launchOpts);
const logs = collectConsole(browser);
let page;
try {
  // 0. Setup (not a check): an older version's settings.
  const extId = await extensionId(browser);
  const popup = await newPage(browser, `chrome-extension://${extId}/popup.html`);
  await popup.waitFor(`!!globalThis.TL`, { timeout: 15000 });
  await popup.eval(`chrome.storage.sync.set({ tl_settings: { enabled: true, mode: 'widget', interval: '15', spotTarget: 'linear', tvChartType: 10, theme: 'dark' } }).then(() => true)`);

  // 1. Futures page: the Pro chart of the SOL perpetual over #chart_container (the old chart type is ignored).
  page = await newPage(browser, futuresPage('SOLINR?nav=futures-home'));
  await waitChart(page, `(u) => true`);
  let st = await page.eval(overlayState);
  check('futures: one overlay over #chart_container', st.count === 1 && st.inHost, JSON.stringify(st));
  check('futures: the overlay covers its host', st.rect && st.hostRect && st.rect[0] === st.hostRect[0] && st.rect[1] === st.hostRect[1], `${st.rect} vs ${st.hostRect}`);
  let u = proSrc(st);
  check('futures: the Pro chart (pro.html) of the SOLUSDT perpetual, though an old "Advanced" chart type is stored', u && u.pathname.endsWith('/pro.html') && u.searchParams.get('symbol') === 'SOLUSDT' && u.searchParams.get('category') === 'linear', st.src);
  await sleep(6000);
  console.log('shot', await page.shot('01-futures'));

  // 2. In-page symbol switch (pushState + popstate, like the site's router).
  await page.eval(`history.pushState({}, '', '/pro/futures-perpetual/BTCINR'); dispatchEvent(new PopStateEvent('popstate', { state: {} })); true`);
  await waitChart(page, `(u) => u.searchParams.get('symbol') === 'BTCUSDT'`);
  st = await page.eval(overlayState);
  check('in-page switch → BTC: the BTCUSDT Pro chart, still exactly one overlay', st.count === 1 && proSrc(st).searchParams.get('symbol') === 'BTCUSDT', JSON.stringify(st));
  await sleep(8000);
  st = await page.eval(overlayState);
  check('in-page switch: the overlay still attached after the site re-renders', st.count === 1 && st.inHost, JSON.stringify(st));

  // 3. Off → the site's chart fully restored; on → back.
  await popup.eval(`TL.saveSettings({ enabled: false }).then(() => true)`);
  await page.waitFor(`document.querySelectorAll('[data-tl-overlay]').length === 0`, { timeout: 10000 });
  st = await page.eval(overlayState);
  check('off: overlay removed, host style restored', st.count === 0 && !st.pill && st.hostStyle && st.hostStyle.every((v) => v === null || v === ''), JSON.stringify(st));
  await popup.eval(`TL.saveSettings({ enabled: true }).then(() => true)`);
  await page.waitFor(`document.querySelectorAll('[data-tl-overlay] iframe[data-tl-chart]').length === 1`, { timeout: 20000 });
  check('on again: the Pro chart is back', true);

  // 4. "Original" in the tabs row → the site's chart with the restore pill → the pill brings ours back.
  await sleep(1500);
  const clicked = await page.eval(`(() => { const t = document.querySelector('[data-tl-tabs]'); const b = t && [...t.shadowRoot.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Original'); if (b) b.click(); return !!b; })()`);
  check('Original button in the tabs row', clicked);
  await page.waitFor(`document.querySelectorAll('[data-tl-overlay]').length === 0 && !!document.querySelector('[data-tl-pill]')`, { timeout: 10000 });
  st = await page.eval(overlayState);
  check('Original → the site\'s chart, with the "Show Pro chart" pill', st.count === 0 && /Show Pro chart/.test(st.pill || ''), JSON.stringify(st));
  await page.eval(`document.querySelector('[data-tl-pill]').click(); true`);
  await page.waitFor(`document.querySelectorAll('[data-tl-overlay]').length === 1`, { timeout: 10000 });
  check('pill click → the Pro chart is back', true);

  // 5. Spot page: the spot market (an old "spot pages show the perpetual" setting is ignored).
  await page.send('Page.navigate', { url: sitePage('/pro/btc-inr/csx') });
  await waitChart(page, `(u) => u.searchParams.get('category') === 'spot'`);
  st = await page.eval(overlayState);
  u = proSrc(st);
  check('spot page → the BTCUSDT spot market, though an old "perpetual" choice is stored', u && u.searchParams.get('symbol') === 'BTCUSDT' && u.searchParams.get('category') === 'spot', st.src);
  await sleep(5000);
  console.log('shot', await page.shot('02-spot'));

  // 6. Multiplier contract.
  await page.send('Page.navigate', { url: futuresPage('1000PEPEINR') });
  await waitChart(page, `(u) => /PEPE/.test(u.searchParams.get('symbol'))`);
  st = await page.eval(overlayState);
  check('1000PEPE perpetual → the 1000PEPEUSDT perpetual', proSrc(st).searchParams.get('symbol') === '1000PEPEUSDT' && proSrc(st).searchParams.get('category') === 'linear', st.src);

  // 7. The popup: only what the charts can't set themselves.
  await popup.send('Page.reload', {});
  await popup.waitFor(`!!globalThis.TL && !!document.getElementById('theme')`, { timeout: 10000 });
  await sleep(1000);
  console.log('shot', await popup.shot('03-popup'));
  const pop = await popup.eval(`({ text: document.body.innerText, radios: document.querySelectorAll('input[name="mode"]').length, selects: [...document.querySelectorAll('select')].map((s) => s.id), checks: [...document.querySelectorAll('input[type=checkbox]')].map((c) => c.id) })`);
  check('popup: on/off, Theme and the Pro theme only; no chart type, interval, mark-price or spot-pages controls', pop.radios === 0 && pop.selects.join() === 'theme' && pop.checks.join() === 'enabled,proTheme' && !/Advanced|Native|Interval|Spot pages|Mark-price/.test(pop.text), pop);
  const kept = await popup.eval(`TL.loadSettings().then((s) => ({ tvChartType: s.tvChartType, keys: Object.keys(s) }))`);
  const extErr = logs.filter((l) => l.type === 'exception' && /chrome-extension:/.test(l.text));
  check('stored settings: the Pro chart type (Baseline, 10) kept, the old keys dropped, no exception in the extension pages', kept.tvChartType === 10 && !['mode', 'interval', 'spotTarget'].some((k) => kept.keys.includes(k)) && !extErr.length, JSON.stringify({ kept, extErr: extErr.slice(0, 3) }));
} catch (e) {
  check('e2e run completed', false, String((e && e.stack) || e));
  try {
    console.log('shot', await page.shot('zz-failure'));
  } catch {
    /* no page */
  }
} finally {
  const ours = logs.filter((l) => /TradeEyeShot|chrome-extension|exception/i.test(l.text) || l.type === 'exception');
  console.log('\n--- extension-related console output ---');
  for (const l of ours.slice(0, 40)) console.log(l.type, l.text);
  console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed`);
  browser.close();
  proc.kill();
}
