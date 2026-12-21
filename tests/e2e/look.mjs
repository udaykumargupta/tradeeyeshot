// node look.mjs — the Pro theme (src/look.js) on the live site's futures page (logged out, throwaway profile, the real
// extension): colours and font applied, the site's layout untouched, switching off restores it,
// and the site's own controls still work.
import { futuresPage } from './sites.mjs';
import { launch, newPage, sleep, extensionId, collectConsole, OUT as OUT_DIR } from './cdp.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
mkdirSync(OUT_DIR, { recursive: true });
const OUT = `${OUT_DIR}/`;
const PORT = Number(process.env.PORT || 9671);
const name = process.env.NAME || 'look';
const { proc, browser } = await launch({ port: PORT });
const logs = collectConsole(browser);
let pass = 0;
const fails = [];
function check(label, ok, detail) {
  if (ok) { pass++; console.log(`PASS  ${label}`); } else { fails.push(label); console.log(`FAIL  ${label}  — ${JSON.stringify(detail)}`); }
}
const SNAP = `(() => {
  const q = (s) => document.querySelector(s);
  const rect = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; };
  const cs = (e, p) => e ? getComputedStyle(e)[p] : null;
  const textEl = (t) => [...document.querySelectorAll('body *')].find((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() === t));
  const regions = { header: q('header'), ticker: q('#main-class-div > div:first-child'), mid: q('#main-class-div > div:nth-child(2)'), chartTile: q('#main-class-div > div:nth-child(2) > div:first-child'), book: q('#main-class-div > div:nth-child(2) > div:nth-child(2)'), bottom: q('#main-class-div > div:nth-child(3)'), orderCol: q('#main-class-div + div'), side: q('#future-side'), type: q('#futures-type'), size: q('#futures-size'), login: q('#trade-widget-container-cta-mobile [data-test-id="login-btn"]'), signup: q('#trade-widget-container-cta-mobile [data-test-id="signup-btn"]'), headerLogin: q('header [data-test-id="login-btn"]'), buy: q('#buy'), sell: q('#sell'), limit: q('#limit'), market: q('#market') };
  const rects = Object.fromEntries(Object.entries(regions).map(([k, e]) => [k, rect(e)]));
  const ob = textEl('ORDER BOOK') || textEl('Order Book');
  const lt = textEl('LAST TRADES') || textEl('Last Trades');
  return {
    look: document.documentElement.classList.contains('tl-look'),
    styles: [...document.querySelectorAll('style[data-tl-look]')].map((s) => s.getAttribute('data-tl-look') + ':' + s.textContent.length),
    rects,
    bodyFont: cs(document.body, 'fontFamily'),
    headerBg: cs(q('header > div > div'), 'backgroundColor'),
    tickerBg: cs(q('#main-class-div > div:first-child'), 'backgroundColor'),
    bookBg: cs(q('#main-class-div > div:nth-child(2) > div:nth-child(2) > div'), 'backgroundColor'),
    orderColBg: cs(q('#main-class-div + div'), 'backgroundColor'),
    loginBg: cs(regions.login, 'backgroundColor'), loginColor: cs(regions.login, 'color'), loginRadius: cs(regions.login, 'borderRadius'), loginText: cs(regions.login, 'textTransform'),
    marketColor: cs(q('#market > span'), 'color'), limitColor: cs(q('#limit > span'), 'color'),
    slider: (() => { const s = q('#future-side .tw-border-2 > span.tw-absolute'); return s ? { left: s.style.left, bg: cs(s, 'backgroundColor') } : null; })(),
    ob: ob && { cls: ob.className, color: cs(ob, 'color'), shadow: cs(ob, 'boxShadow') },
    lt: lt && { cls: lt.className, color: cs(lt, 'color'), shadow: cs(lt, 'boxShadow') },
    priceGreen: (() => { const e = q('#main-class-div > div:first-child .tw-text-pro-green-500, #main-class-div > div:first-child .tw-text-pro-red-500'); return e && cs(e, 'color'); })(),
    labelColor: cs(q('#main-class-div > div:first-child p'), 'color'),
    outline: cs(q('#main-class-div > div:first-child'), 'outline'),
  };
})()`;

// The theme's one layout change: the chart row (the chart and the order book beside it) is 668 px tall, the
// chart panel's height on the theme's own trading page; what is below the row moves down by the difference.
// Every other box keeps its exact position and size. rects: [x, y, w, h].
function layoutAs668(on, off, row, inRow, below = []) {
  const bad = [];
  const dy = on[row] && off[row] ? on[row][3] - off[row][3] : NaN;
  const same = (a, b, i) => a && b && a[i] === b[i];
  if (!on[row] || on[row][3] !== 668 || !same(on[row], off[row], 0) || !same(on[row], off[row], 1) || !same(on[row], off[row], 2)) bad.push(row);
  for (const k of inRow) if (!on[k] || !off[k] || on[k][3] !== 667 || ![0, 1, 2].every((i) => same(on[k], off[k], i))) bad.push(k);
  for (const k of below) if (!on[k] || !off[k] || on[k][1] - off[k][1] !== dy || ![0, 2, 3].every((i) => same(on[k], off[k], i))) bad.push(k);
  return bad;
}

try {
  const extId = await extensionId(browser);
  const page = await newPage(browser, futuresPage('SOLINR'));
  await sleep(14000);
  const on = await page.eval(SNAP);
  writeFileSync(`${OUT}${name}-on.png`, Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  console.log(JSON.stringify(on, null, 1));
  check('look applied by default: html.tl-look + its colour, inline and base style blocks with content', on.look && ['base', 'colours', 'inline'].every((n) => on.styles.some((s) => s.startsWith(n + ':') && !s.endsWith(':0'))), on.styles);
  check('font: Inter (bundled)', /TL Inter/.test(on.bodyFont), on.bodyFont);
  check('header #17181e', on.headerBg === 'rgb(23, 24, 30)', on.headerBg);
  check('ticker bar and order book panels #101014', on.tickerBg === 'rgb(16, 16, 20)' && on.bookBg === 'rgb(16, 16, 20)', [on.tickerBg, on.bookBg]);
  check('black gutters drawn inside the tiles', /rgb\(0, 0, 0\)/.test(on.outline) && /2px/.test(on.outline), on.outline);
  check('Login: the theme\'s orange pill, dark text, not in capitals', on.loginBg === 'rgb(255, 156, 46)' && on.loginColor === 'rgb(23, 24, 30)' && parseFloat(on.loginRadius) >= 20 && on.loginText === 'none', [on.loginBg, on.loginColor, on.loginRadius, on.loginText]);
  check('order types: active orange, others the theme\'s grey', on.marketColor === 'rgb(255, 156, 46)' && on.limitColor === 'rgb(106, 110, 115)', [on.marketColor, on.limitColor]);
  check('Buy selected: switch filled the theme\'s green', on.slider && on.slider.bg === 'rgb(6, 193, 103)', on.slider);
  check('ticker labels the theme\'s grey; price change the theme\'s green/red', on.labelColor === 'rgb(106, 110, 115)' && ['rgb(6, 193, 103)', 'rgb(246, 54, 73)'].includes(on.priceGreen), [on.labelColor, on.priceGreen]);
  check('order book tab active: white with orange bar; last trades grey', on.ob && on.ob.color === 'rgb(255, 255, 255)' && /255, 156, 46/.test(on.ob.shadow) && on.lt && on.lt.color === 'rgb(106, 110, 115)', { ob: on.ob, lt: on.lt });

  // the site's controls still work with the look on
  const click = (sel) => page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`);
  await click('#limit');
  await sleep(500);
  const afterLimit = await page.eval(SNAP);
  check('click Limit (site control): Limit becomes the active, orange tab', afterLimit.limitColor === 'rgb(255, 156, 46)' && afterLimit.marketColor === 'rgb(106, 110, 115)', [afterLimit.limitColor, afterLimit.marketColor]);
  await click('#sell');
  await sleep(600);
  const afterSell = await page.eval(SNAP);
  check('click Sell / Short (site control): the switch moves and turns the theme\'s red', afterSell.slider && afterSell.slider.left !== on.slider.left && afterSell.slider.bg === 'rgb(246, 54, 73)', afterSell.slider);
  await page.eval(`(() => { const t = [...document.querySelectorAll('body *')].find((e) => [...e.childNodes].some((n) => n.nodeType === 3 && /^last trades$/i.test(n.textContent.trim()))); t && t.click(); return !!t; })()`);
  await sleep(800);
  const afterLt = await page.eval(SNAP);
  writeFileSync(`${OUT}${name}-on-clicked.png`, Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  check('click Last trades (site control): it becomes the active tab', afterLt.lt && afterLt.lt.color === 'rgb(255, 255, 255)' && afterLt.ob && afterLt.ob.color === 'rgb(106, 110, 115)', { ob: afterLt.ob, lt: afterLt.lt });
  // the coin picker (opened from the pair name, closed by it again): the theme's panel, search field, tabs and rows
  const pairName = `(() => { const h = document.querySelector('#main-class-div > div:first-child h1'); const t = h && (h.closest('div[class*=cursor-pointer]') || h); if (!t) return false; t.click(); return true; })()`;
  await page.eval(pairName);
  await sleep(1500);
  const pk = await page.eval(`(() => { const root = document.querySelector('div:has(> #futures-coin-list-search)'); if (!root) return null; const cs = (e) => e && getComputedStyle(e);
    const tabs = root.children[1]; const active = tabs && tabs.querySelector('button span[class*="text-gold"]'); const other = tabs && [...tabs.querySelectorAll('button span')].find((x) => !/text-gold/.test(x.className));
    const rows = [...root.querySelectorAll('div[class*="tw-h-14"][class*="cursor-pointer"]')]; const cur = rows.find((r) => /bg-gold-1000/.test(r.className)); const plain = rows.find((r) => !/bg-gold-1000/.test(r.className));
    const chip = root.querySelector('[class*="tw-bg-pro-gold-1100"]');
    return { panel: cs(root).backgroundColor, search: cs(root.querySelector('#futures-coin-list-search')).backgroundColor, input: cs(root.querySelector('#futures-coin-list-search input')).backgroundColor,
      active: cs(active) && cs(active).color, other: cs(other) && cs(other).color, current: cur && cs(cur).backgroundColor, plain: plain && cs(plain).backgroundColor, line: plain && cs(plain).borderBottomColor,
      chip: chip && [cs(chip).backgroundColor, cs(chip).color] }; })()`);
  check('coin picker: dark panel, search field #222227, chosen tab white / others grey, current row in the hover tint, no row lines, soft orange leverage chip',
    !!pk && pk.panel === 'rgb(16, 16, 20)' && pk.search === 'rgb(16, 16, 20)' && pk.input === 'rgb(34, 34, 39)' && pk.active === 'rgb(255, 255, 255)' && pk.other === 'rgb(106, 110, 115)' &&
    pk.current === 'rgba(192, 210, 231, 0.12)' && pk.plain === 'rgba(0, 0, 0, 0)' && pk.line === 'rgba(0, 0, 0, 0)' && !!pk.chip && pk.chip[0] === 'rgba(255, 156, 46, 0.16)' && pk.chip[1] === 'rgb(255, 156, 46)', pk);
  await page.eval(pairName);
  await sleep(800);
  await click('#market');
  await click('#buy');
  await page.eval(`(() => { const t = [...document.querySelectorAll('body *')].find((e) => [...e.childNodes].some((n) => n.nodeType === 3 && /^order book$/i.test(n.textContent.trim()))); t && t.click(); return !!t; })()`);
  await sleep(800);

  // switch the look off from the extension's settings
  const popup = await newPage(browser, `chrome-extension://${extId}/popup.html`);
  await sleep(1000);
  await popup.eval(`TL.saveSettings({ proTheme: false }).then(() => true)`);
  await sleep(1200);
  const off = await page.eval(SNAP);
  writeFileSync(`${OUT}${name}-off.png`, Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  check('switched off: class and style blocks removed', !off.look && off.styles.length === 0, off.styles);
  check('switched off: the site\'s colours back (gold Login, black-01 ticker, system font)', off.loginBg === 'rgb(205, 169, 84)' && off.tickerBg === 'rgb(18, 19, 25)' && !/TL Inter/.test(off.bodyFont), [off.loginBg, off.tickerBg, off.bodyFont]);
  // Panels and columns must not move at all. Controls sized by their text may differ by the font's
  // metrics (Inter vs the system font), a few px at most.
  const STRUCT = ['header', 'ticker', 'orderCol', 'side', 'type', 'size'];
  const diff = STRUCT.filter((k) => JSON.stringify(on.rects[k]) !== JSON.stringify(off.rects[k])).concat(layoutAs668(on.rects, off.rects, 'mid', ['chartTile', 'book'], ['bottom']));
  check('layout with the look on and off: the chart row 668 px (positions below it move down with it), header, ticker, order column and order form identical', diff.length === 0, diff.map((k) => [k, on.rects[k], off.rects[k]]));
  const drift = Object.keys(on.rects).filter((k) => !STRUCT.includes(k) && !['mid', 'chartTile', 'book', 'bottom'].includes(k) && on.rects[k] && off.rects[k] && on.rects[k].some((v, i) => Math.abs(v - off.rects[k][i]) > 4));
  check('controls sized by their text move by at most the font\'s metrics (≤ 4 px)', drift.length === 0, drift.map((k) => [k, on.rects[k], off.rects[k]]));
  await popup.eval(`TL.saveSettings({ proTheme: true }).then(() => true)`);
  await sleep(1500);
  const again = await page.eval(SNAP);
  check('switched back on: applied again', again.look && ['base', 'colours', 'inline'].every((n) => again.styles.some((s) => s.startsWith(n + ':'))) && again.loginBg === 'rgb(255, 156, 46)', again.styles);
  await popup.eval(`TL.saveSettings({ enabled: false }).then(() => true)`);
  await sleep(1200);
  const disabled = await page.eval(SNAP);
  check('extension turned off: the look goes too', !disabled.look && disabled.styles.length === 0);
  await popup.eval(`TL.saveSettings({ enabled: true }).then(() => true)`);
  await sleep(1500);

  const ours = logs.filter((l) => /TradeEyeShot|chrome-extension:\/\//.test(l.text) && /error|warn|exception/i.test(l.type));
  check('no errors or warnings from the extension', ours.length === 0, ours.slice(0, 5));
} catch (e) {
  check('run completed', false, String(e && e.stack || e));
} finally {
  browser.close();
  proc.kill();
}
console.log(`\n${pass}/${pass + fails.length} checks passed`);
process.exitCode = fails.length ? 1 : 0;
