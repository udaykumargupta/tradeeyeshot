// Unit tests for the order book arithmetic of src/look-book.js. Run: node look-book.test.mjs
const EXT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
await import(`${EXT}/src/look-palette.js`);
await import(`${EXT}/src/look-book.js`);
const L = globalThis.TL.lookBook;
const results = [];
const check = (name, ok, ev) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ev !== undefined ? '  — ' + JSON.stringify(ev).slice(0, 220) : ''}`); };
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

check('parseNum: thousands separators, decimals, K/M/B, currency signs; junk → NaN', L.parseNum('76,043.0') === 76043 && L.parseNum('1,244,472.49') === 1244472.49 && L.parseNum('1.2K') === 1200 && L.parseNum('3M') === 3e6 && L.parseNum('₹ 5') === 5 && Number.isNaN(L.parseNum('--')) && Number.isNaN(L.parseNum('')));
check('decimalsOf', L.decimalsOf('0.002') === 3 && L.decimalsOf('1,244,472.49') === 2 && L.decimalsOf('76,043') === 0);
check('formatNum: thousands separators and fixed decimals; NaN → empty', L.formatNum(11.8872, 3) === '11.887' && L.formatNum(93858.1, 2) === '93,858.10' && L.formatNum(NaN, 2) === '');

// the reference example (the screenshot): asks nearest first 9.654, 0.392, 1.150 … → totals 9.654, 10.046, 11.196
const asks = L.sideLevels([9.654, 0.392, 1.15, 0.392, 0.011, 0.078, 0.208, 0.002], false);
check('sideLevels: running totals from the middle outwards', asks.map((l) => l.cum.toFixed(3)).join() === '9.654,10.046,11.196,11.588,11.599,11.677,11.885,11.887', asks.map((l) => l.cum));
check('sideLevels: blank or negative sizes count as 0', L.sideLevels([1, NaN, -2, 3], false).map((l) => l.cum).join() === '1,1,1,4');
const fromDepth = L.sideLevels([16.389, 16.393, 16.394], true);
check('sideLevels with the site\'s Depth switch on: levels are the steps between running totals', near(fromDepth[0].lvl, 16.389) && near(fromDepth[1].lvl, 0.004, 1e-9) && near(fromDepth[2].lvl, 0.001, 1e-9) && near(fromDepth[2].cum, 16.394), fromDepth);
const bids = L.sideLevels([0.99, 0.001, 0.001], false);
const w = L.bars(asks, bids);
check('bars: one scale for both sides (the largest running total on screen)', near(w.max, 11.887) && near(w.asks[7].cum, 100) && near(w.asks[2].cum, (11.196 / 11.887) * 100) && near(w.bids[0].cum, (0.99 / 11.887) * 100), w.asks.slice(0, 3));
check('bars: the level bar is the level\'s own size on the same scale', near(w.asks[0].lvl, (9.654 / 11.887) * 100) && near(w.bids[1].lvl, (0.001 / 11.887) * 100));
check('bars: an empty book → 0 widths, no NaN', (() => { const e = L.bars([{ lvl: 0, cum: 0 }], []); return e.asks[0].cum === 0 && e.asks[0].lvl === 0; })());
check('rowsThatFit: 24 px rows; two sides share the height, one side gets it all', L.rowsThatFit(450, 2) === 9 && L.rowsThatFit(450, 1) === 18 && L.rowsThatFit(10, 2) === 1 && L.rowsThatFit(NaN, 2) === 1);
const prices = [100, 101, 102];
const lv = L.sideLevels([1, 2, 3], false);
const s1 = L.hoverSums(prices, lv, 1, 'base');
check('hoverSums in base units: sums of size and value, size-weighted average price', near(s1.base, 3) && near(s1.quote, 100 + 202) && near(s1.avg, 302 / 3), s1);
const lvq = L.sideLevels([100, 202], false);
const s2 = L.hoverSums([100, 101], lvq, 1, 'quote');
check('hoverSums in quote units (the site\'s Amount): base = value / price', near(s2.base, 3) && near(s2.quote, 302) && near(s2.avg, 302 / 3), s2);
check('hoverSums: the hovered row is included, rows past it are not', near(L.hoverSums(prices, lv, 0, 'base').base, 1) && near(L.hoverSums(prices, lv, 9, 'base').base, 6));
check('cssString quotes and escapes for CSS content', L.cssString('a"b\\c') === '"a\\"b\\\\c"' && L.cssString('Qty(BTC)') === '"Qty(BTC)"');
const css = L.bookCss(globalThis.TL.lookPalette.THEME);
check('bookCss: everything on the site is scoped to html.tl-look and the desktop layout', /@media \(min-width: 1024px\)/.test(css) && css.split('\n').filter((l) => /\{\s*$/.test(l) && /#orderbook/.test(l)).every((l) => /html\.tl-look/.test(l)));
check('bookCss: the theme\'s bar colours — running total 16 %, level 20 % red / 22 % green, hover rgba(192,210,231,.12)', /rgba\(246, 54, 73, 0\.16\)/.test(css) && /rgba\(246, 54, 73, 0\.2\)/.test(css) && /rgba\(6, 193, 103, 0\.22\)/.test(css) && /rgba\(192, 210, 231, 0\.12\)/.test(css));

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exitCode = results.every(Boolean) ? 0 : 1;
