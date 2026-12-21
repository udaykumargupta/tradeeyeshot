// node look-book.mjs — the Pro theme's order book (src/look-book.js) on the live site's BTC
// futures page (logged out, throwaway profile, the real extension): the theme's rows, Total column,
// two-tone bars, middle row, header and hover card, all computed from the rows the site renders;
// the page's layout unchanged in every view (but for the chart row's 668 px height); the site's own switches still working.
import { futuresPage } from './sites.mjs';
import { launch, newPage, sleep, extensionId, collectConsole, OUT as OUT_DIR } from './cdp.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
mkdirSync(OUT_DIR, { recursive: true });
const PORT = Number(process.env.PORT || 9672);
const { proc, browser } = await launch({ port: PORT });
const logs = collectConsole(browser);
let pass = 0;
const fails = [];
function check(label, ok, detail) {
  if (ok) { pass++; console.log(`PASS  ${label}`); } else { fails.push(label); console.log(`FAIL  ${label}  — ${JSON.stringify(detail)}`); }
}

// Everything read in one go, so the live book can't change between the figures compared.
const SNAP = `(() => {
  const q = (s) => document.querySelector(s);
  const rect = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; };
  const pseudo = (e, p, k) => e ? getComputedStyle(e, p)[k] : null;
  const num = (t) => Number(String(t).replace(/[^0-9.]/g, ''));
  const sell = q('#orderbook-sell'), buy = q('#orderbook-buy');
  const lists = (sell || buy).parentElement, wrap = lists.parentElement, header = wrap.children[2];
  const mid = [...lists.children].find((c) => !c.id);
  const side = (list) => {
    if (!list) return null;
    const rows = [...list.children];
    const shown = rows.filter((r) => getComputedStyle(r).display !== 'none');
    return {
      rendered: rows.length,
      rows: shown.map((r) => {
        const cells = r.lastElementChild.children;
        const rr = r.getBoundingClientRect();
        return { y: rr.y, h: rr.height, w: rr.width, x: rr.x, px: cells[0].getBoundingClientRect().x, qx: cells[1].getBoundingClientRect().x, price: cells[0].textContent, qty: cells[1].textContent,
          total: pseudo(r.lastElementChild, '::after', 'content'), cumW: parseFloat(pseudo(r, '::before', 'width')), cumBg: pseudo(r, '::before', 'backgroundColor'),
          lvlW: r.firstElementChild.firstElementChild.getBoundingClientRect().width, lvlBg: getComputedStyle(r.firstElementChild.firstElementChild).backgroundColor,
          hover: pseudo(r.firstElementChild, '::after', 'backgroundColor') };
      }),
    };
  };
  const markP = [...document.querySelectorAll('#main-class-div > div:first-child p')].find((e) => e.textContent.trim() === 'Mark Price');
  const tip = q('[data-tl-look-tip]');
  return {
    look: document.documentElement.classList.contains('tl-look'),
    bookStyles: [...document.querySelectorAll('style[data-tl-look^="book"]')].length,
    rects: { book: rect(q('#main-class-div > div:nth-child(2) > div:nth-child(2)')), chart: rect(q('#main-class-div > div:nth-child(2) > div:first-child')), row: rect(q('#main-class-div > div:nth-child(2)')), panel: rect(wrap.parentElement) },
    panelH: wrap.parentElement.getBoundingClientRect().height,
    labels: [pseudo(header.firstElementChild, '::before', 'content'), pseudo(header.lastElementChild.firstElementChild, '::before', 'content'), pseudo(header, '::after', 'content')],
    labelL: pseudo(header, '::before', 'content'),
    side: document.documentElement.classList.contains('tl-ob-side'),
    lists: { buy: rect(buy), sell: rect(sell) },
    viewButton: (() => { const b = q('[data-tl-look-view]'); return b && { opacity: getComputedStyle(b).opacity, bg: getComputedStyle(b).backgroundImage.slice(0, 30) }; })(),
    tabs: [...document.querySelectorAll('#main-class-div > div:first-child .tw-rounded-lg')].map((e) => pseudo(e, '::before', 'content')),
    switchTransition: getComputedStyle(wrap.firstElementChild.querySelector('div:has(> svg > use[href*="futures-toggle"])')).transitionProperty,
    barTransition: sell ? pseudo(sell.firstElementChild, '::before', 'transitionProperty') : null,
    headerH: header.getBoundingClientRect().height, buttonsH: wrap.firstElementChild.getBoundingClientRect().height,
    depthBg: getComputedStyle(wrap.firstElementChild.querySelector('div:has(> svg > use[href*="futures-toggle"])')).backgroundColor,
    sell: side(sell), buy: side(buy),
    mid: mid && { h: mid.getBoundingClientRect().height, price: mid.firstElementChild.textContent, priceFont: getComputedStyle(mid.firstElementChild).fontSize + ' ' + getComputedStyle(mid.firstElementChild).fontWeight,
      cls: mid.firstElementChild.className, arrow: pseudo(mid.firstElementChild, '::before', 'backgroundImage'), mark: pseudo(mid, '::after', 'content'), markBorder: pseudo(mid, '::after', 'borderBottom'), flag: pseudo(mid, '::before', 'backgroundImage') },
    tickerMark: markP ? markP.parentElement.nextElementSibling.textContent.trim() : null,
    tip: tip && { shown: getComputedStyle(tip).display !== 'none', text: tip.innerText, rect: rect(tip) },
  };
})()`;

const near = (a, b, e) => Math.abs(a - b) <= e;
const n3 = (t) => Number(String(t).replace(/[^0-9.]/g, ''));
const strip = (c) => String(c).replace(/^"|"$/g, '');
const fits = (s) => Math.floor((s.panelH - 104) / ((s.sell ? 1 : 0) + (s.buy ? 1 : 0)) / 24);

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
  const page = await newPage(browser, futuresPage('BTCUSDT'));
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(15000);
  const popup = await newPage(browser, `chrome-extension://${extId}/popup.html`);
  await sleep(800);
  // the book updates on animation frames, which Chrome pauses in background tabs: keep the page in front
  const front = () => page.send('Page.bringToFront');
  const look = async (on) => { await popup.eval(`TL.saveSettings({ proTheme: ${on} }).then(() => true)`); await front(); await sleep(1500); };
  await front();
  await sleep(1000);
  const snap = () => page.eval(SNAP);
  const shot = async (name) => writeFileSync(`${OUT_DIR}/${name}.png`, Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

  const off = await (async () => { await look(false); const s = await snap(); await look(true); return s; })();
  const on = await snap();
  await shot('look-book');
  check('book styles in place with the look on, gone with it off', on.bookStyles === 2 && off.bookStyles === 0, [on.bookStyles, off.bookStyles]);
  check('layout: the order book, the chart beside it and their row keep their boxes, the row 668 px tall', layoutAs668(on.rects, off.rects, 'row', ['book', 'chart']).length === 0, { on: on.rects, off: off.rects });
  check('header row and button row 32 px; labels Price(USDT) | Qty(BTC) | Total(BTC)', on.headerH === 32 && on.buttonsH === 32 && on.labels.join('|') === '"Price(USDT)"|"Qty(BTC)"|"Total(BTC)"', [on.headerH, on.buttonsH, on.labels]);
  const all = [...on.sell.rows, ...on.buy.rows];
  check('rows 22 px with a 2 px gap (24 px pitch)', all.every((r) => r.h === 22) && on.buy.rows.slice(1).every((r, i) => near(r.y - on.buy.rows[i].y, 24, 0.5)), all.map((r) => r.h));
  check('as many rows per side as fit (the site renders 10)', on.sell.rows.length === Math.min(10, fits(on)) && on.buy.rows.length === Math.min(10, fits(on)), [on.sell.rows.length, on.buy.rows.length, fits(on)]);
  const totalsOk = (rows) => { let c = 0; return rows.every((r) => { c += n3(r.qty); return near(n3(strip(r.total)), c, 0.0015); }); };
  // Our totals and bars are redrawn at most every 100 ms (by design); the site's sizes change in between on a
  // busy book. A check about them takes the first of up to 12 readings (120 ms apart) where they agree.
  const settledSnap = async (ok, first) => {
    let sn = first || (await snap());
    for (let i = 0; i < 11 && !ok(sn); i++) {
      await sleep(120);
      sn = await snap();
    }
    return sn;
  };
  const tot = await settledSnap((sn) => totalsOk(sn.sell.rows) && totalsOk(sn.buy.rows), on);
  check('Total column = running total of the sizes from the middle outwards', totalsOk(tot.sell.rows) && totalsOk(tot.buy.rows), tot.buy.rows.slice(0, 3).map((r) => [r.qty, r.total]));
  const barsOk = (sn) => {
    const rows = [...sn.sell.rows, ...sn.buy.rows];
    const maxCum = Math.max(...rows.map((r) => n3(strip(r.total))));
    return rows.every((r) => near(r.cumW, (n3(strip(r.total)) / maxCum) * r.w, 1.5)) && rows.every((r) => near(r.lvlW, (n3(r.qty) / maxCum) * r.w, 1.5));
  };
  const bs = await settledSnap(barsOk, on);
  check('depth bars on one scale: running total and level size, as a share of the largest total on screen', barsOk(bs),
    [...bs.sell.rows, ...bs.buy.rows].slice(0, 3).map((r) => [r.cumW, r.lvlW, r.w, r.qty, r.total]));
  check('bar colours: the theme\'s red / green, running total 16 %, level 20 % / 22 %',
    on.sell.rows.every((r) => r.cumBg === 'rgba(246, 54, 73, 0.16)' && r.lvlBg === 'rgba(246, 54, 73, 0.2)') && on.buy.rows.every((r) => r.cumBg === 'rgba(6, 193, 103, 0.16)' && r.lvlBg === 'rgba(6, 193, 103, 0.22)'),
    [on.sell.rows[0].cumBg, on.sell.rows[0].lvlBg, on.buy.rows[0].cumBg, on.buy.rows[0].lvlBg]);
  check('tabs named Order Book | Recent Trades', on.tabs.join('|') === '"Order Book"|"Recent Trades"', on.tabs);
  check('Depth switch slides (background-position transition) and bars ease to new sizes like the site\'s', /background-position/.test(on.switchTransition) && /width/.test(on.barTransition), [on.switchTransition, on.barTransition]);
  check('a fourth view button (side by side), faded while not chosen', on.viewButton && on.viewButton.opacity === '0.4' && /svg/.test(on.viewButton.bg), on.viewButton);
  check('middle row: 40 px, last price 16px/600 with an up or down arrow', on.mid.h === 40 && on.mid.priceFont === '16px 600' && /svg/.test(on.mid.arrow), on.mid);
  // the mark price follows the site's ticker with our ≤100 ms redraw: the first agreeing reading within 1.3 s
  const mk = await settledSnap((sn) => strip(sn.mid.mark) === sn.tickerMark, on);
  check('middle row: flag and the mark price from the site\'s ticker, orange with a dashed underline', strip(mk.mid.mark) === mk.tickerMark && /svg/.test(mk.mid.flag) && /dashed/.test(mk.mid.markBorder) && /255, 156, 46/.test(mk.mid.markBorder), [mk.mid.mark, mk.tickerMark, mk.mid.markBorder]);

  // hover the third bid row: rows 1-3 highlighted, the card shows their sums
  // The site shows promo cards fixed over the right of the page: hide them (test only) so the pointer reaches the book
  console.log('covering the book:', await page.eval(`(() => { const out = []; for (const el of document.querySelectorAll('body *')) { if (getComputedStyle(el).position === 'fixed' && el.getBoundingClientRect().width > 150 && !el.closest('header') && !el.hasAttribute('data-tl-look-tip')) { el.style.visibility = 'hidden'; out.push(el.className.slice(0, 40)); } } return out.join(' | ') || 'nothing'; })()`));
  const target = on.buy.rows[2];
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x + 40, y: target.y + 11 });
  await sleep(400);
  const hv = await snap();
  await shot('look-book-hover');
  const hl = hv.buy.rows.map((r) => r.hover);
  check('hover: rows from the middle to the pointer highlighted (rgba(192,210,231,.12)), the rest not', hl.slice(0, 3).every((c) => c === 'rgba(192, 210, 231, 0.12)') && hl.slice(3).every((c) => c === 'rgba(0, 0, 0, 0)') && hv.sell.rows.every((r) => r.hover === 'rgba(0, 0, 0, 0)'), hl);
  // The card is redrawn with the book, at most every 100 ms by design, so it can trail the rows by one
  // update on a busy book: the check takes the first of up to 12 readings (120 ms apart) where both agree.
  const tipAgrees = (sn) => {
    const three = sn.buy.rows.slice(0, 3);
    const sumB = three.reduce((a, r) => a + n3(r.qty), 0);
    const sumQ = three.reduce((a, r) => a + n3(r.qty) * n3(r.price), 0);
    const nums = sn.tip && sn.tip.text ? (sn.tip.text.match(/[\d,]+\.\d+/g) || []).map(n3) : [];
    const ok = !!(sn.tip && sn.tip.shown && /Avg\. Price/.test(sn.tip.text) && /Sum BTC/.test(sn.tip.text) && /Sum USDT/.test(sn.tip.text) &&
      nums.some((v) => near(v, sumB, 0.0015)) && nums.some((v) => near(v, sumQ, 0.02 + sumQ * 1e-6)) && sn.tip.rect[0] + sn.tip.rect[2] <= sn.rects.book[0]);
    return { ok, tip: sn.tip, sumB, sumQ };
  };
  let tipCheck = tipAgrees(hv);
  for (let i = 0; i < 11 && !tipCheck.ok; i++) {
    await sleep(120);
    tipCheck = tipAgrees(await snap());
  }
  check('hover card: Avg. Price, Sum BTC and Sum USDT of those rows, left of the book', tipCheck.ok, tipCheck);
  const hit = await page.eval(`(() => { const e = document.elementFromPoint(${target.x + 40}, ${target.y + 11}); return !!(e && e.closest('#orderbook-buy > div')); })()`);
  check('the pointer still lands on the site\'s own row (clicks reach the site)', hit);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 500 });
  await sleep(300);
  check('hover card hides when the pointer leaves', !((await snap()).tip || {}).shown);

  // the site's Quantity / Amount switch
  const clickHeaderSwitch = () => page.eval(`(() => { const w = document.querySelector('#orderbook-sell, #orderbook-buy').parentElement.parentElement; w.children[2].lastElementChild.click(); return true; })()`);
  await clickHeaderSwitch();
  await sleep(1500);
  const amtOk = (sn) => sn.labels.join('|') === '"Price(USDT)"|"Value(USDT)"|"Total(USDT)"' && sn.buy.rows.every((r) => /\.\d{2}"$/.test(r.total)) && totalsOk(sn.buy.rows);
  const amt = await settledSnap(amtOk);
  check('Amount (site switch): labels Value(USDT) | Total(USDT), totals in USDT with 2 decimals', amtOk(amt), [amt.labels, amt.buy.rows.slice(0, 2).map((r) => [r.qty, r.total])]);
  await clickHeaderSwitch();
  await sleep(800);

  // the site's Depth switch: its column already holds the running total
  const clickDepth = () => page.eval(`(() => { const w = document.querySelector('#orderbook-sell, #orderbook-buy').parentElement.parentElement; w.firstElementChild.lastElementChild.lastElementChild.click(); return true; })()`);
  await clickDepth();
  await sleep(1500);
  const dep = await snap();
  await shot('look-book-depth');
  check('Depth on (site switch): its column labelled Total(BTC), the extra column empty, switch orange', dep.labels[1] === '"Total(BTC)"' && dep.labels[2] === '""' && [...dep.sell.rows, ...dep.buy.rows].every((r) => r.total === '""') && /255, 156, 46/.test(dep.depthBg), [dep.labels, dep.depthBg]);
  // Bars are redrawn at most every 100 ms (by design), the site's numbers change in between on a busy book: the
  // first of up to 12 readings (120 ms apart) where every bar matches its row counts.
  const barsAgree = (sn) => {
    const rows = [...sn.sell.rows, ...sn.buy.rows];
    const max = Math.max(...rows.map((r) => n3(r.qty)));
    return { ok: rows.every((r) => near(r.cumW, (n3(r.qty) / max) * r.w, 1.5)), rows: sn.buy.rows.slice(0, 2).map((r) => [r.cumW, r.qty, r.w]) };
  };
  let barCheck = barsAgree(dep);
  for (let i = 0; i < 11 && !barCheck.ok; i++) {
    await sleep(120);
    barCheck = barsAgree(await snap());
  }
  check('Depth on: bars still running total + level, from the site\'s running totals', barCheck.ok, barCheck.rows);
  await clickDepth();
  await sleep(800);

  // the asks-only view: one list gets the room, and the layout still matches the site's own
  const clickView = (i) => page.eval(`(() => { const w = document.querySelector('#orderbook-sell, #orderbook-buy').parentElement.parentElement; w.firstElementChild.firstElementChild.children[${i}].click(); return true; })()`);
  await clickView(1);
  await sleep(1500);
  const one = await snap();
  await shot('look-book-asks');
  await look(false);
  const oneOff = await snap();
  await look(true);
  check('asks-only view (site button): one list, rows to fill the panel (the site renders 20)', !one.buy && one.sell.rows.length === Math.min(20, fits(one)) && one.sell.rows.length > 10, [one.sell.rows.length, fits(one), one.sell.rendered]);
  check('asks-only view: layout as the site\'s own, the row 668 px tall', layoutAs668(one.rects, oneOff.rects, 'row', ['book', 'chart']).length === 0, { on: one.rects, off: oneOff.rects });
  await clickView(0);
  await sleep(1500);
  const back = await snap();
  check('both sides again after the site\'s "both" button', back.sell && back.buy && back.sell.rows.length === Math.min(10, fits(back)));

  // the side-by-side view, from the extension's button
  const clickOurs = () => page.eval(`(() => { const b = document.querySelector('[data-tl-look-view]'); b && b.click(); return !!b; })()`);
  await clickOurs();
  await sleep(1500);
  const sb = await snap();
  await shot('look-book-side');
  check('side by side: bids left, asks right, top-aligned, under the middle row and header', sb.side && sb.lists.buy[0] < sb.lists.sell[0] && sb.lists.buy[1] === sb.lists.sell[1] && sb.mid && sb.lists.buy[1] > sb.rects.panel[1] + 32 + 40 + 32 - 2, sb.lists);
  check('side by side: header Qty(BTC) Price(USDT) · Price(USDT) Qty(BTC); our button bright', sb.labelL === '"Qty(BTC)"' && sb.labels[0] === '"Price(USDT)"' && sb.labels[2] === '"Price(USDT)"' && sb.labels[1] === '"Qty(BTC)"' && sb.viewButton.opacity === '1', [sb.labelL, sb.labels, sb.viewButton]);
  check('side by side: bids read Qty | Price, asks Price | Qty, no Total column', sb.buy.rows.every((r) => r.qx < r.px) && sb.sell.rows.every((r) => r.px < r.qx) && [...sb.buy.rows, ...sb.sell.rows].every((r) => r.total === '""'), [sb.buy.rows[0], sb.sell.rows[0]]);
  check('side by side: asks nearest first at the top (prices rising downwards), bids falling', sb.sell.rows.every((r, i, a) => !i || (n3(r.price) > n3(a[i - 1].price) && r.y > a[i - 1].y)) && sb.buy.rows.every((r, i, a) => !i || (n3(r.price) < n3(a[i - 1].price) && r.y > a[i - 1].y)), sb.sell.rows.map((r) => [r.price, r.y]).slice(0, 3));
  check('side by side: every row the site sends (10 a side), bars from the right of each half', sb.buy.rows.length === Math.min(10, sb.buy.rendered) && sb.sell.rows.length === Math.min(10, sb.sell.rendered) && [...sb.buy.rows, ...sb.sell.rows].every((r) => r.w > 100 && r.w < 140), [sb.buy.rows.length, sb.sell.rows.length, sb.buy.rows[0].w]);
  const sbOff = await (async () => { await look(false); const s = await snap(); await look(true); return s; })();
  check('side by side: layout as the site\'s own, the row 668 px tall', layoutAs668(sb.rects, sbOff.rects, 'row', ['book', 'chart']).length === 0, { on: sb.rects, off: sbOff.rects });
  check('side by side is remembered (setting bookSideBySide)', await popup.eval(`TL.loadSettings().then((s) => s.bookSideBySide)`) === true && (await snap()).side);
  await page.send('Page.reload', {});
  await sleep(15000);
  check('side by side still on after a reload', (await snap()).side);
  await clickView(1);
  await sleep(1500);
  const leave = await snap();
  check('the site\'s asks-only button leaves side by side (setting off)', !leave.side && !leave.buy && await popup.eval(`TL.loadSettings().then((s) => s.bookSideBySide)`) === false, [leave.side, !!leave.buy]);
  await clickOurs();
  await sleep(2000);
  const again = await snap();
  check('our button from the asks-only view: the site\'s both sides come back, side by side on', again.side && again.sell && again.buy, [again.side, !!again.sell, !!again.buy]);
  await clickView(0);
  await sleep(1500);
  check('the site\'s "both" button returns to the stacked book', !(await snap()).side);

  await look(false);
  const gone = await snap();
  check('look off: the site\'s own book again (20 px rows, 2 columns, no card, no extra button)', gone.bookStyles === 0 && gone.buy.rows.every((r) => r.h === 20) && gone.labels[2] === 'none' && !gone.tip && !gone.viewButton && !gone.side, [gone.buy.rows[0].h, gone.labels, gone.viewButton]);
  await look(true);

  const ours = logs.filter((l) => /TradeEyeShot|chrome-extension:\/\//.test(l.text) && /error|warn|exception/i.test(l.type));
  check('no errors or warnings from the extension', ours.length === 0, ours.slice(0, 5));
} catch (e) {
  check('run completed', false, String((e && e.stack) || e));
} finally {
  browser.close();
  proc.kill();
}
console.log(`\n${pass}/${pass + fails.length} checks passed`);
process.exitCode = fails.length ? 1 : 0;
