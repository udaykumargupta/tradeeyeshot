// Unit tests for src/indicators.js (our indicators' maths, the catalog, the dialog's search) against
// values worked out by hand below. Run: node indicators.test.mjs
const EXT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const I = await import(`${EXT}/src/indicators.js`);
const results = [];
const check = (name, ok, ev) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ev !== undefined && !ok ? '  — ' + JSON.stringify(ev).slice(0, 400) : ''}`); };
const close = (a, b, eps = 1e-9) => (a === undefined && b === undefined) || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)));
const col = (out, key) => out.map((r) => r[key]);
const eqs = (a, b) => a.length === b.length && a.every((x, i) => close(x, b[i]));
const U = undefined;

const H = 3600e3;
const DAY = 86400e3;
const D0 = Date.UTC(2026, 10, 2); // a UTC midnight
// Six bars; C = 11 12 11 13 14 13 (the first three on day 0, the rest on day 1 for VWAP).
const raw = [
  [10, 12, 9, 11, 100],
  [11, 13, 10, 12, 200],
  [12, 12.5, 10.5, 11, 150],
  [11, 14, 11, 13, 300],
  [13, 15, 12, 14, 250],
  [14, 14.5, 12.5, 13, 120],
];
const A = raw.map(([open, high, low, close, volume], i) => ({ timestamp: i < 3 ? D0 + i * H : D0 + DAY + (i - 3) * H, open, high, low, close, volume }));

// ── helpers ──
check('smaSeries: undefined until the window is full', eqs(I.smaSeries([1, 2, 3, 4], 2), [U, 1.5, 2.5, 3.5]));
check('smaSeries: a gap restarts the window', eqs(I.smaSeries([1, 2, U, 4, 6], 2), [U, 1.5, U, U, 5]));
check('emaSeries(3): SMA seed, then alpha 2/4', eqs(I.emaSeries([11, 12, 11, 13, 14, 13], 3), [U, U, 34 / 3, 73 / 6, 157 / 12, 313 / 24]));
check('true range: high − low first, then with the previous close', eqs(I.trueRange(A), [3, 3, 2, 3, 3, 2]));
check('ATR(3) = Wilder RMA of TR: 8/3, 25/9, 77/27, 208/81', eqs(I.atrSeries(A, 3), [U, U, 8 / 3, 25 / 9, 77 / 27, 208 / 81]));
check('RSI(3): 75, 81.818…, 58.064…', eqs(I.rsiSeries(A.map((k) => k.close), 3), [U, U, U, 75, 100 - 100 / 5.5, 100 - 1300 / 31]));
check('RSI: no losses → 100', I.rsiSeries([1, 2, 3, 4], 2)[3] === 100);

// ── moving averages ──
check('WMA(3): 68/6, 73/6, 79/6, 80/6', eqs(col(I.wma(A, [3]), 'wma'), [U, U, 68 / 6, 73 / 6, 79 / 6, 80 / 6]));
check('HMA(4) = WMA2(2·WMA2 − WMA4): 1246/90, 1247/90', eqs(col(I.hma(A, [4]), 'hma'), [U, U, U, U, 1246 / 90, 1247 / 90]));
check('VWMA(2): Σ close·vol / Σ vol', eqs(col(I.vwma(A, [2]), 'vwma'), [U, 3500 / 300, (2400 + 1650) / 350, (1650 + 3900) / 450, (3900 + 3500) / 550, 5060 / 370]));
check('VWMA: zero volume → no value', I.vwma([{ close: 1, volume: 0 }, { close: 2, volume: 0 }], [2])[1].vwma === undefined);

// ── VWAP (UTC day sessions) ──
{
  const v = I.vwap(A, [1]);
  const tp = A.map((k) => (k.high + k.low + k.close) / 3);
  check('VWAP day 0: typical price, then Σ tp·v / Σ v (34/3, 34/3)', eqs(col(v, 'vwap').slice(0, 3), [32 / 3, 34 / 3, 34 / 3]));
  check('VWAP resets on the next UTC day (first bar = its typical price)', close(v[3].vwap, tp[3]) && close(v[4].vwap, (tp[3] * 300 + tp[4] * 250) / 550));
  check('VWAP bands: ± 1 volume-weighted std dev (√(2/9) on bar 1)', close(v[1].upper, 34 / 3 + Math.sqrt(2 / 9)) && close(v[1].lower, 34 / 3 - Math.sqrt(2 / 9)) && close(v[0].upper, v[0].vwap));
  check('VWAP bands multiplier 0: no bands', I.vwap(A, [0]).every((r) => r.upper === undefined && r.lower === undefined && Number.isFinite(r.vwap)));
  const daily = [0, 1, 2].map((i) => ({ timestamp: D0 + i * DAY, open: 1, high: 3 + i, low: 1, close: 2, volume: 10 }));
  check('VWAP on 1D bars: each bar its own session', I.vwap(daily, [1]).every((r, i) => close(r.vwap, (3 + i + 1 + 2) / 3)));
}

// ── Supertrend (ATR 1, factor 1: ATR = TR) ──
{
  const s = I.supertrend(A, [1, 1]);
  check('Supertrend: starts in a down-trend at the upper band 13.5, which holds while it does not rise', eqs(col(s, 'down'), [13.5, 13.5, 13.5, 13.5, U, U]));
  check('Supertrend: close 14 > 13.5 → up-trend at the lower band 10.5, then 11.5 (only rises)', eqs(col(s, 'up'), [U, U, U, U, 10.5, 11.5]) && s[4].dir === 1 && s[0].dir === -1);
  const s2 = I.supertrend(A, [3, 3]);
  check('Supertrend(3, 3): nothing before the ATR exists', s2[0].up === undefined && s2[0].down === undefined && s2[1].down === undefined && (s2[2].down !== undefined));
}

// ── Ichimoku (2, 3, 4, 2: shifts of 1 bar) ──
{
  const k = I.ichimoku(A, [2, 3, 4, 2]);
  check('Ichimoku conversion (2): 11, 11.5, 12.25, 13, 13.5', eqs(col(k, 'conv'), [U, 11, 11.5, 12.25, 13, 13.5]));
  check('Ichimoku base (3): 11, 12, 12.75, 13', eqs(col(k, 'base'), [U, U, 11, 12, 12.75, 13]));
  check('Ichimoku span A one bar forward: 11.25, 12.125, 12.875', eqs(col(k, 'spanA'), [U, U, U, 11.25, 12.125, 12.875]));
  check('Ichimoku span B (4) one bar forward: 11.5, 12.5', eqs(col(k, 'spanB'), [U, U, U, U, 11.5, 12.5]));
  check('Ichimoku lagging span one bar back: close[i+1]', eqs(col(k, 'lag'), [12, 11, 13, 14, 13, U]));
  const k2 = I.ichimoku(A);
  check('Ichimoku defaults on 6 bars: nothing but the lagging span is defined', k2.every((r) => r.conv === undefined && r.spanA === undefined) && k2.every((r) => r.lag === undefined));
}

// ── channels ──
{
  const d = I.donchian(A, [3]);
  check('Donchian(3): 13 / 11 / 9, then 15 / 13 / 11', d[1].upper === undefined && d[2].upper === 13 && d[2].lower === 9 && d[2].basis === 11 && d[5].upper === 15 && d[5].lower === 11 && d[5].basis === 13);
  const kc = I.keltner(A, [3, 2, 3]);
  check('Keltner(3, 2, 3): EMA 313/24 ± 2·ATR 208/81', close(kc[5].basis, 313 / 24) && close(kc[5].upper, 313 / 24 + 416 / 81) && close(kc[5].lower, 313 / 24 - 416 / 81) && kc[1].basis === undefined);
  check('ATR(3) indicator', eqs(col(I.atr(A, [3]), 'atr'), [U, U, 8 / 3, 25 / 9, 77 / 27, 208 / 81]));
}

// ── oscillators ──
{
  const s = I.stoch(A, [3, 1, 2]);
  check('Stochastic(3, 1, 2) %K: 50, 75, 77.78, 50', eqs(col(s, 'k'), [U, U, 50, 75, 350 / 4.5, 50]));
  check('Stochastic %D = SMA(%K, 2): 62.5, 76.39, 63.89', eqs(col(s, 'd'), [U, U, U, 62.5, (75 + 350 / 4.5) / 2, (350 / 4.5 + 50) / 2]));
  const s3 = I.stoch(A, [3, 2, 1]);
  check('Stochastic %K smoothing 2', eqs(col(s3, 'k'), [U, U, U, 62.5, (75 + 350 / 4.5) / 2, (350 / 4.5 + 50) / 2]));
  check('Stochastic: a flat range has no value', I.stoch([{ high: 1, low: 1, close: 1 }, { high: 1, low: 1, close: 1 }], [2, 1, 1])[1].k === undefined);
  const r = I.stochRsi(A, [1, 1, 3, 2]);
  check('Stoch RSI(1, 1, 3, 2): RSI 75 → 81.8 → 58.1 gives 100 then 0', eqs(col(r, 'k'), [U, U, U, U, 100, 0]) && eqs(col(r, 'd'), [U, U, U, U, 100, 0]));
  const a = I.aroon(A, [3]);
  check('Aroon(3): up 100 / down 0 on bar 3; up 66.67 / down 0 on bar 5', a[2].up === undefined && close(a[3].up, 100) && close(a[3].down, 0) && close(a[5].up, 200 / 3) && close(a[5].down, 0) && close(a[4].up, 100) && close(a[4].down, 0));
  const tie = I.aroon([{ high: 5, low: 1 }, { high: 5, low: 2 }, { high: 4, low: 3 }], [2]);
  check('Aroon: the most recent bar wins a tie', close(tie[2].up, 50) && close(tie[2].down, 0));
}

// ── volume ──
{
  const m = I.mfi(A, [2]);
  check('MFI(2): 100·pos/(pos+neg) = 57.85, 69.09, 100, 68.11', eqs(col(m, 'mfi'), [U, U, 7000 / 121, 3800 / 55, 100, 1025000 / 15050]));
  check('MFI: no money flow at all → no value', I.mfi([{ high: 1, low: 1, close: 1, volume: 0 }, { high: 1, low: 1, close: 1, volume: 0 }, { high: 1, low: 1, close: 1, volume: 0 }], [2])[2].mfi === undefined);
  const c = I.cmf(A, [2]);
  check('CMF(2): 1/3, −1/42, …, 7/111', eqs(col(c, 'cmf'), [U, 1 / 3, (200 / 3 - 75) / 350, (-75 + 100) / 450, (100 + 250 / 3) / 550, (250 / 3 - 60) / 370]));
  check('CMF: high = low → multiplier 0', close(I.cmf([{ high: 2, low: 2, close: 2, volume: 5 }], [1])[0].cmf, 0));
}

// ── pivot points (previous UTC day) ──
{
  const bars = [[D0, 12, 9, 11], [D0 + 12 * H, 13, 10, 12], [D0 + DAY, 14, 11, 13], [D0 + DAY + 12 * H, 15, 12, 14], [D0 + 2 * DAY, 15, 13, 14]]
    .map(([timestamp, high, low, close]) => ({ timestamp, open: close, high, low, close, volume: 1 }));
  const p = I.pivots(bars);
  const want = { p: 34 / 3, r1: 41 / 3, s1: 29 / 3, r2: 46 / 3, s2: 22 / 3, r3: 53 / 3, s3: 17 / 3 };
  check('Pivots: none on the first day', Object.keys(p[0]).length === 0 && Object.keys(p[1]).length === 0);
  check('Pivots on day 1 from day 0 (H 13, L 9, C 12): P 34/3, R1 41/3, S1 29/3, R2 46/3, S2 22/3, R3 53/3, S3 17/3',
    [2, 3].every((i) => Object.entries(want).every(([k, v]) => close(p[i][k], v))), p[2]);
  const d1 = { h: 15, l: 11, c: 14 };
  const P1 = (d1.h + d1.l + d1.c) / 3;
  check('Pivots on day 2 from day 1 (H 15, L 11, C 14)', close(p[4].p, P1) && close(p[4].r1, 2 * P1 - 11) && close(p[4].s3, 11 - 2 * (15 - P1)));
  const partial = I.pivots(bars.slice(1)); // starts at 12:00: day 0 is partial
  check('Pivots: a partial first day is not used (day 1 has none, day 2 has day 1\'s)', Object.keys(partial[1]).length === 0 && close(partial[3].p, P1));
  const daily = [0, 1, 2].map((i) => ({ timestamp: D0 + i * DAY, open: 1, high: 4 + i, low: 1, close: 2, volume: 1 }));
  const pd = I.pivots(daily);
  check('Pivots on 1D bars: the previous bar', Object.keys(pd[0]).length === 0 && close(pd[1].p, 7 / 3) && close(pd[2].p, 8 / 3));
  const secs = Array.from({ length: 50 }, (_, i) => ({ timestamp: D0 + 5 * H + i * 1000, open: 1, high: 2, low: 1, close: 1.5, volume: 1 }));
  check('Pivots on 1 s bars within one (partial) day: no values, no errors', I.pivots(secs).every((r) => Object.keys(r).length === 0));
}

// ── every indicator on a long series (also Heikin Ashi bars and 1 s bars) ──
{
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const mk = (n, step, t0) => {
    const out = [];
    let c = 100;
    for (let i = 0; i < n; i++) {
      const o = c;
      c = Math.max(1, c + (rnd() - 0.5) * 2);
      const h = Math.max(o, c) + rnd();
      const l = Math.min(o, c) - rnd();
      out.push({ timestamp: t0 + i * step, open: o, high: h, low: l, close: c, volume: Math.round(rnd() * 1000) });
    }
    return out;
  };
  const ha = (bars) => {
    const out = [];
    for (const b of bars) {
      const p = out[out.length - 1];
      const cl = (b.open + b.high + b.low + b.close) / 4;
      const op = p ? (p.open + p.close) / 2 : (b.open + b.close) / 2;
      out.push({ timestamp: b.timestamp, open: op, high: Math.max(b.high, op, cl), low: Math.min(b.low, op, cl), close: cl, volume: b.volume });
    }
    return out;
  };
  const sets = { '30m': mk(1500, 30 * 60e3, D0 - 20 * DAY), '1s': mk(800, 1000, D0 + 3 * H + 17e3), '1D HA': ha(mk(400, DAY, D0 - 400 * DAY)), '1M': mk(60, 30 * DAY, D0 - 1800 * DAY) };
  for (const d of I.INDICATORS.filter((x) => x.custom)) {
    for (const [label, bars] of Object.entries(sets)) {
      const out = d.calc(bars, d.def);
      const keys = d.figures.map((f) => f.key);
      const bad = out.findIndex((r) => !r || Object.entries(r).some(([k, v]) => k !== 'dir' && (!keys.includes(k) || typeof v !== 'number' || !Number.isFinite(v))));
      const some = out.some((r) => keys.some((k) => Number.isFinite(r[k])));
      const wantSome = !(d.name === 'TL_PIVOTS' && label === '1s') && !(d.name === 'TL_ICHIMOKU' && label === '1M');
      check(`${d.short} on ${label} bars: one finite result per bar${wantSome ? ', values present' : ''}`, out.length === bars.length && bad < 0 && (some || !wantSome), { bad, row: out[bad] });
    }
  }
  const big = sets['30m'];
  const t0 = Date.now();
  for (const d of I.INDICATORS.filter((x) => x.custom)) d.calc(big, d.def);
  const ms = Date.now() - t0;
  check('all of ours on 1500 bars together in < 150 ms', ms < 150, { ms });
}

// ── catalog ──
{
  const names = I.INDICATORS.map((d) => d.name);
  check('catalog: unique names, 27 built-ins + 15 of ours', new Set(names).size === names.length && I.INDICATORS.filter((d) => !d.custom).length === 27 && I.INDICATORS.filter((d) => d.custom).length === 15, names.length);
  const cats = new Set(I.CATEGORIES.map((c) => c[0]));
  check('catalog: every entry in a real category, with short and full names', I.INDICATORS.every((d) => cats.has(d.cat) && d.cat !== 'all' && d.cat !== 'fav' && d.cat !== 'fx' && d.short && d.full));
  check('catalog: every default parameter list is valid', I.INDICATORS.every((d) => I.validIndicatorParams(d.name, d.def)), I.INDICATORS.filter((d) => !I.validIndicatorParams(d.name, d.def)).map((d) => d.name));
  check('catalog: our indicators have figures, colours and a calc', I.INDICATORS.filter((d) => d.custom).every((d) => d.figures.length && d.figures.every((f) => /^#[0-9a-f]{6}$/.test(f.color)) && typeof d.calc === 'function'));
  check('catalog: the chart library\'s defaults (MA 5 10 30 60, BOLL 20 2, MACD 12 26 9, KDJ 9 3 3, SAR 2 2 20)', ['MA:5,10,30,60', 'BOLL:20,2', 'MACD:12,26,9', 'KDJ:9,3,3', 'SAR:2,2,20', 'RSI:6,12,24'].every((x) => { const [n, p] = x.split(':'); return I.defaultParams(n).join() === p; }));
  check('defaultParams returns a copy', (() => { const a = I.defaultParams('MA'); a[0] = 99; return I.defaultParams('MA')[0] === 5; })());
}

// ── parameter validation ──
{
  const boll = I.INDICATOR_BY_NAME.get('BOLL');
  check('paramError: number, whole number, range', I.paramError(boll, 0, NaN) === 'Enter a number' && I.paramError(boll, 0, 2.5) === 'Enter a whole number' && /Between 2 and 500/.test(I.paramError(boll, 0, 1)) && I.paramError(boll, 1, 2.5) === null && /Between/.test(I.paramError(boll, 1, 0)));
  check('validIndicatorParams: BOLL [20, 2.5] ok; [20] / [20, 2, 3] / [20, Infinity] refused', !!I.validIndicatorParams('BOLL', [20, 2.5]) && !I.validIndicatorParams('BOLL', [20]) && !I.validIndicatorParams('BOLL', [20, 2, 3]) && !I.validIndicatorParams('BOLL', [20, Infinity]));
  check('validIndicatorParams: MA takes 1–8 lengths', !!I.validIndicatorParams('MA', [20]) && !!I.validIndicatorParams('MA', [20, 200]) && !I.validIndicatorParams('MA', []) && !I.validIndicatorParams('MA', [1, 2, 3, 4, 5, 6, 7, 8, 9]));
  check('validIndicatorParams: SMA weight must be below the length', !!I.validIndicatorParams('SMA', [12, 2]) && !I.validIndicatorParams('SMA', [5, 5]));
  check('validIndicatorParams: unknown name / not an array → null', I.validIndicatorParams('NOPE', [1]) === null && I.validIndicatorParams('MA', 'x') === null);
  check('paramDef numbers repeated inputs (Length 1, Length 2)', I.paramDef(I.INDICATOR_BY_NAME.get('MA'), 1).label === 'Length 2' && I.paramDef(boll, 1).label === 'StdDev');
}

// ── Ichimoku after the last bar ──
{
  // [2, 3, 4, 2]: one bar ahead, from bar 5. Conversion = mid(15, 12) = 13.5, base = mid(15, 11) = 13
  // → span A 13.25; span B = mid of bars 2..5 = (15 + 10.5) / 2 = 12.75.
  const a = I.ichimokuAhead(A, [2, 3, 4, 2]);
  check('ichimokuAhead [2,3,4,2]: one bar ahead, span A 13.25, span B 12.75', a.length === 1 && close(a[0].spanA, 13.25) && close(a[0].spanB, 12.75), a);
  // Three bars: conversion mid(13, 10) = 11.5, base mid(13, 9) = 11 → span A 11.25; span B needs 4 bars.
  const b = I.ichimokuAhead(A.slice(0, 3), [2, 3, 4, 2]);
  check('ichimokuAhead: a span without enough history is left out', b.length === 1 && close(b[0].spanA, 11.25) && b[0].spanB === undefined, b);
  check('ichimokuAhead: displacement 1 → nothing ahead; defaults → 25 bars', I.ichimokuAhead(A, [9, 26, 52, 1]).length === 0 && I.ichimokuAhead(A).length === 25);
  const L = Array.from({ length: 90 }, (_, i) => ({ high: 100 + 5 * Math.sin(i / 3) + (i % 7), low: 94 + 5 * Math.sin(i / 3) - (i % 5), close: 97 + 5 * Math.sin(i / 3) }));
  const more = L.concat(Array.from({ length: 25 }, () => ({ high: 1e6, low: -1e6, close: 0 })));
  const full = I.ichimoku(more);
  const ah = I.ichimokuAhead(L);
  check('ichimokuAhead = the spans ichimoku gives those bars once they exist (whatever their prices)', ah.length === 25 && ah.every((r, k) => close(r.spanA, full[90 + k].spanA) && close(r.spanB, full[90 + k].spanB)), ah.slice(0, 3));
  check('ichimokuAhead continues ichimoku: its first value follows the last bar\'s spans', Number.isFinite(ah[0].spanA) && Number.isFinite(I.ichimoku(L)[89].spanA));
}

// ── search ──
{
  const s = (q) => I.searchIndicators(q).map((d) => d.short);
  check('search "rsi": RSI first, Stoch RSI too', s('rsi')[0] === 'RSI' && s('rsi').includes('Stoch RSI'), s('rsi'));
  check('search "stoch": Stoch, Stoch RSI, KDJ (stochastic in its full name)', s('stoch').slice(0, 2).join() === 'Stoch,Stoch RSI' && s('stoch').includes('KDJ'), s('stoch'));
  check('search "bollinger" and "bb" find BOLL', s('bollinger')[0] === 'BOLL' && s('bb').includes('BOLL'), s('bb'));
  check('search by full name words: "moving average" → MA, EMA, SMA, WMA, HMA, VWMA…', ['MA', 'EMA', 'SMA', 'WMA', 'HMA', 'VWMA'].every((x) => s('moving average').includes(x)), s('moving average'));
  check('search is case- and punctuation-insensitive: "Super-Trend", "ICHI"', s('Super-Trend')[0] === 'Supertrend' && s('ICHI')[0] === 'Ichimoku', [s('Super-Trend'), s('ICHI')]);
  check('search fuzzy letters: "stchrsi" → Stoch RSI; "vwp" → VWAP', s('stchrsi').includes('Stoch RSI') && s('vwp').includes('VWAP'), [s('stchrsi'), s('vwp')]);
  check('search: no match → empty; empty query → everything in catalog order', s('zzzqq').length === 0 && s('').length === I.INDICATORS.length && s('')[0] === 'MA');
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
