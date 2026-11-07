// Unit tests for the depth chart arithmetic (src/depth.js) and the chartView setting. Run: node depth.test.mjs
const EXT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
await import(`${EXT}/src/defaults.js`);
const D = await import(`${EXT}/src/depth.js`);
const TL = globalThis.TL;
const results = [];
const check = (name, ok, ev) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ev !== undefined ? '  — ' + JSON.stringify(ev).slice(0, 220) : ''}`); };
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

const book = D.emptyBook();
D.applyBook(book, { type: 'snapshot', data: { b: [['100.0', '1'], ['99.5', '2'], ['99.0', '3']], a: [['100.5', '1.5'], ['101.0', '0.5'], ['102.0', '4']], u: 7 } });
check('snapshot: both sides loaded, update id kept', book.bids.size === 3 && book.asks.size === 3 && book.u === 7);
D.applyBook(book, { type: 'delta', data: { b: [['99.5', '0'], ['99.8', '0.25']], a: [['101.0', '2']], u: 8 } });
check('delta: size 0 removes a level, new levels added, sizes replaced', !book.bids.has(99.5) && book.bids.get(99.8) === 0.25 && book.asks.get(101) === 2 && book.u === 8);
D.applyBook(book, { type: 'snapshot', data: { b: [['50', '1']], a: [['51', '1']] } });
check('a new snapshot (e.g. after a reconnect) replaces the whole book', book.bids.size === 1 && book.asks.size === 1);
check('bad rows and messages are ignored', (() => { const b = D.emptyBook(); D.applyBook(b, { type: 'delta', data: { b: [['x', '1'], ['-1', '1'], null], a: 'no' } }); D.applyBook(b, null); return b.bids.size === 0 && b.asks.size === 0; })());

const b2 = D.emptyBook();
D.applyBook(b2, { type: 'snapshot', data: { b: [['100', '1'], ['99', '2'], ['97', '3']], a: [['101', '1'], ['102', '1'], ['110', '5']] } });
const bids = D.cumulate(b2.bids, 'bids');
const asks = D.cumulate(b2.asks, 'asks');
check('cumulate: bids by falling price, asks by rising, running size and value', bids.map((l) => l.p).join() === '100,99,97' && bids.map((l) => l.cum).join() === '1,3,6' && near(bids[1].value, 100 + 198) && asks.map((l) => l.cum).join() === '1,2,7');
const r = D.depthRange(bids, asks);
check('depthRange: centred on the mid, as wide as the shorter side reaches', r.mid === 100.5 && near(r.lo, 97) && near(r.hi, 104), r);
check('depthRange: no book → null', D.depthRange([], asks) === null);
check('totalWithin: running total at the range edge', D.totalWithin(bids, 'bids', r.lo, r.hi) === 6 && D.totalWithin(asks, 'asks', r.lo, r.hi) === 2);
const s1 = D.sumAt(bids, asks, r.mid, 99.5);
const s2 = D.sumAt(bids, asks, r.mid, 102.5);
const s3 = D.sumAt(bids, asks, r.mid, 100.2);
check('sumAt: bids at or above the price left of the mid, asks at or below it right of the mid', s1.side === 'bids' && s1.cum === 1 && s2.side === 'asks' && s2.cum === 2 && near(s2.value, 101 + 102) && s3.side === 'bids' && s3.cum === 0, [s1, s2, s3]);
check('ticks: round steps of 1/2/5 × 10^n inside the range', D.ticks(97, 104, 4).join() === '98,100,102,104' && D.ticks(0, 1, 5).join() === '0,0.2,0.4,0.6,0.8,1' && D.ticks(5, 5, 3).length === 0);
check('compact and formatNum', D.compact(1234) === '1234' && D.compact(12345) === '12.3K' && D.compact(4560000) === '4.56M' && D.compact(1.234) === '1.23' && D.formatNum(76036.95, 2) === '76,036.95');
check('chartView setting: standard by default; standard | advanced | depth kept, anything else reset', TL.DEFAULTS.chartView === 'standard' && TL.mergeSettings({ chartView: 'depth' }).chartView === 'depth' && TL.mergeSettings({ chartView: 'advanced' }).chartView === 'advanced' && TL.mergeSettings({ chartView: 'x' }).chartView === 'standard' && !('chartView' in TL.sanitizePatch({ chartView: 'x' })));

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exitCode = results.every(Boolean) ? 0 : 1;
