// node tools/store-shots.mjs — the Chrome Web Store images, from the extension's own pages (standalone, so no
// trading site appears in them): five 1280×800 screenshots and the two promo images, into store/images/.
// Needs Chrome for Testing (see tests/e2e/cdp.mjs) and network access for live market data.
// Pass image numbers to make only those, e.g. `node tools/store-shots.mjs 5` (1-5 screenshots, 6 = promo).
import { launch, newPage, sleep, extensionId } from '../tests/e2e/cdp.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = `${ROOT}store/images`;
mkdirSync(OUT, { recursive: true });
const Q = 'symbol=BTCUSDT&category=linear&pd=2&vd=3&ts=0.10';
const ONLY = process.argv.slice(2).map(Number).filter(Boolean);
const want = (n) => !ONLY.length || ONLY.includes(n);

const { proc, browser } = await launch({ port: 9790 });
const shot = async (page, name, clip) => {
  const { data } = await page.send('Page.captureScreenshot', clip ? { format: 'png', clip: { ...clip, scale: 1 } } : { format: 'png' });
  writeFileSync(`${OUT}/${name}`, Buffer.from(data, 'base64'));
  console.log('wrote', name);
};
const size = (page, width, height) => page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

try {
  const ext = await extensionId(browser);

  // 1. the Pro chart with indicators
  if (want(1) || want(2)) {
  const chart = await newPage(browser, 'about:blank');
  await size(chart, 1280, 800);
  await chart.send('Page.navigate', { url: `chrome-extension://${ext}/pro.html?${Q}` });
  await chart.waitFor(`!!(window.__tlKline && __tlKline.chart.getDataList().length > 100)`, { timeout: 40000 });
  await chart.eval(`(() => { const K = __tlKline; ['BOLL', 'MACD'].forEach((n) => K.addIndicator(n)); return true; })()`);
  await sleep(3000);
  await chart.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 760, y: 330 });
  await sleep(800);
  if (want(1)) await shot(chart, 'screenshot-1-chart.png');

  // 2. the drawing tools: a group open, with names and shortcuts
  await chart.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 795 });
  const opened = await chart.eval(`(() => { const a = document.querySelectorAll('#side .tool .arrow')[2]; if (!a) return false; a.click(); return true; })()`);
  await sleep(800);
  if (!opened) console.log('(no tool group opened)');
  if (want(2)) await shot(chart, 'screenshot-2-drawing-tools.png');
  }

  // 3. the depth chart, hovered
  if (want(3)) {
  const depth = await newPage(browser, 'about:blank');
  await size(depth, 1280, 800);
  await depth.send('Page.navigate', { url: `chrome-extension://${ext}/depth.html?symbol=BTCUSDT&category=linear&pd=2&vd=3&base=BTC&quote=USDT` });
  await depth.waitFor(`!!(window.__tlDepth && __tlDepth.info().bids > 50)`, { timeout: 30000 });
  await sleep(1500);
  await depth.eval(`(__tlDepth.hover(Math.round(document.getElementById('depth').clientWidth * 0.3)), true)`);
  await shot(depth, 'screenshot-3-depth.png');
  }

  // 4. the popup, centred on a backdrop with a caption (screenshot styling only, nothing is saved)
  if (want(4)) {
  const popup = await newPage(browser, 'about:blank');
  await size(popup, 1280, 800);
  await popup.send('Page.navigate', { url: `chrome-extension://${ext}/popup.html` });
  await sleep(1500);
  await popup.eval(`(() => {
    const st = document.createElement('style');
    st.textContent = 'html { background: radial-gradient(90% 120% at 80% 100%, rgba(255,156,46,.16), transparent 60%), linear-gradient(135deg, #101014, #17181e) !important; min-height: 100%; } body { margin: 150px auto 0 !important; transform: scale(1.35); transform-origin: top center; box-shadow: 0 18px 60px rgba(0,0,0,.6); border-radius: 10px; } .cap { position: fixed; top: 44px; left: 0; right: 0; text-align: center; color: #fff; font: 600 34px -apple-system, sans-serif; } .cap span { color: #ff9c2e; }';
    document.head.append(st);
    const c = document.createElement('div');
    c.className = 'cap';
    c.innerHTML = 'Every setting in one place <span>·</span> one switch turns it all off';
    document.documentElement.append(c);
    return true;
  })()`);
  await sleep(500);
  await shot(popup, 'screenshot-4-popup.png');
  }

  // 5. the Data panel: open interest, long/short ratio and funding history (the panel module drawn full-page
  // on an extension page; the scrollbar is hidden for the picture only)
  if (want(5)) {
    const data = await newPage(browser, 'about:blank');
    await size(data, 1280, 800);
    await data.send('Page.navigate', { url: `chrome-extension://${ext}/licenses.html` });
    await sleep(1000);
    await data.eval(`(async () => {
      document.body.replaceChildren();
      document.body.style.margin = '0';
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;inset:0;';
      document.body.append(box);
      const { createPanels } = await import('/src/panels.js');
      const p = createPanels(box, { theme: 'dark' });
      const st = document.createElement('style');
      st.textContent = '.wrap { scrollbar-width: none; }';
      box.shadowRoot.append(st);
      p.setInstrument({ symbol: 'BTCUSDT', category: 'linear', baseCoin: 'BTC', quoteCoin: 'USDT', priceDecimals: 2 });
      p.show('data');
      return true;
    })()`);
    await sleep(6000);
    await shot(data, 'screenshot-5-data.png');
  }

  // promo images
  if (want(6)) {
  const promo = await newPage(browser, 'about:blank');
  for (const [w, h, name] of [[440, 280, 'promo-small-440x280.png'], [1400, 560, 'promo-marquee-1400x560.png']]) {
    await size(promo, w, h);
    await promo.send('Page.navigate', { url: `file://${ROOT}store/promo.html` });
    await sleep(1200);
    await shot(promo, name);
  }
  }
} finally {
  browser.close();
  proc.kill();
}
