// Unit tests for src/draw-geom.js (geometry / hit-testing / measurements) and the style model of
// src/draw-tools.js. Run: node draw.test.mjs
const EXT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const G = await import(`${EXT}/src/draw-geom.js`);
const T = await import(`${EXT}/src/draw-tools.js`);
const results = [];
const check = (name, ok, ev) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ev !== undefined ? '  — ' + JSON.stringify(ev).slice(0, 220) : ''}`); };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
const P = (x, y) => ({ x, y });

check('distToSegment: perpendicular, beyond ends, degenerate', near(G.distToSegment(P(5, 3), P(0, 0), P(10, 0)), 3) && near(G.distToSegment(P(13, 4), P(0, 0), P(10, 0)), 5) && near(G.distToSegment(P(3, 4), P(0, 0), P(0, 0)), 5));
const sq = [P(0, 0), P(10, 0), P(10, 10), P(0, 10)];
check('pointInPolygon: inside / outside / concave', G.pointInPolygon(P(5, 5), sq) && !G.pointInPolygon(P(15, 5), sq) && !G.pointInPolygon(P(5, 5), [P(0, 0), P(10, 0), P(10, 10), P(5, 2), P(0, 10)]));
const box = { width: 100, height: 50 };
const ray = G.extendLine(P(10, 10), P(20, 20), box, 'ray');
check('extendLine ray: starts at a, ends on the box edge through b', near(ray[0].x, 10) && near(ray[1].x, 50) && near(ray[1].y, 50), ray);
const ext = G.extendLine(P(10, 10), P(20, 20), box, 'extended');
check('extendLine extended: both directions to the edges', near(ext[0].x, 0) && near(ext[0].y, 0) && near(ext[1].y, 50), ext);
const hz = G.extendLine(P(10, 25), P(20, 25), box, 'extended');
check('extendLine horizontal spans the width', near(hz[0].x, 0) && near(hz[1].x, 100) && near(hz[0].y, 25));
check('angleDeg: right 0°, up 45°, down −45° (screen y down)', near(G.angleDeg(P(0, 0), P(10, 0)), 0) && near(G.angleDeg(P(0, 0), P(10, -10)), 45) && near(G.angleDeg(P(0, 0), P(10, 10)), -45));
const c1 = G.constrain45(P(0, 0), P(100, 8));
const c2 = G.constrain45(P(0, 0), P(50, 46));
const c3 = G.constrain45(P(0, 0), P(4, -90));
check('constrain45 → horizontal / 45° / vertical', near(c1.y, 0) && near(c1.x, 100) && near(c2.x, c2.y) && near(c3.x, 0, 1e-9) && c3.y < 0, [c1, c2, c3]);
check('fib retracement: 0 at the end point, 1 at the start, 0.5 midway, 1.618 beyond', G.fibRetracementValue(100, 200, 0) === 200 && G.fibRetracementValue(100, 200, 1) === 100 && G.fibRetracementValue(100, 200, 0.5) === 150 && near(G.fibRetracementValue(100, 200, 1.618), 38.2));
check('fib extension: c + (b − a) × level', G.fibExtensionValue(100, 150, 120, 1) === 170 && G.fibExtensionValue(100, 150, 120, 1.618) === 120 + 50 * 1.618);
check('fib levels include 0, .236, .382, .5, .618, .786, 1, 1.618, 2.618', [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618].every((l) => G.FIB_RETRACEMENT_LEVELS.includes(l)));
const r = G.regression([1, 3, 5, 7, 9]);
check('regression of a straight line: slope 2, intercept 1, std 0', near(r.slope, 2) && near(r.intercept, 1) && near(r.std, 0));
const r2 = G.regression([0, 2, 0, 2]);
check('regression std of residuals > 0 for noisy data', near(r2.std, Math.sqrt(0.8)), r2);
check('durationText', G.durationText(90 * 60e3) === '1h 30m' && G.durationText(3 * 86400e3 + 4 * 3600e3) === '3d 4h' && G.durationText(45 * 60e3) === '45m' && G.durationText(30e3) === '30s');
const m = G.measure({ timestamp: 0, value: 100, dataIndex: 10 }, { timestamp: 7200e3, value: 103, dataIndex: 14 });
check('measure: Δprice, %, bars, ms', m.dPrice === 3 && near(m.pct, 3) && m.bars === 4 && m.ms === 7200e3, m);
{
  const bars = [0, 1, 2, 3, 4].map((i) => ({ timestamp: 1000 + i * 60 }));
  const bi = (t) => G.barIndexOf(bars, t);
  check('barIndexOf: exact bars, between bars (the earlier one), past the last / before the first (extrapolated), empty', bi(1000) === 0 && bi(1240) === 4 && bi(1120) === 2 && bi(1150) === 2 && bi(1360) === 6 && bi(880) === -2 && Number.isNaN(G.barIndexOf([], 1000)) && Number.isNaN(bi(undefined)), [bi(1000), bi(1240), bi(1150), bi(1360), bi(880)]);
  const m2 = G.measure({ timestamp: 1060, value: 10 }, { timestamp: 1300, value: 11 }, (p) => G.barIndexOf(bars, p.timestamp));
  check('measure with a time → index resolver: saved points (no dataIndex) still count bars', m2.bars === 4 && m2.ms === 240 && near(m2.pct, 10), m2);
  check('measure without indices: 0 bars (not NaN)', G.measure({ timestamp: 0, value: 1 }, { timestamp: 60, value: 2 }).bars === 0);
}
const L = G.positionStats(100, 110, 95, 'long', 0.01);
check('long position: +10% target, −5% stop, R:R 2, ticks', near(L.targetPct, 10) && near(L.stopPct, -5) && near(L.rr, 2) && L.targetTicks === 1000 && L.stopTicks === 500, L);
const S = G.positionStats(100, 90, 105, 'short', 0.01);
check('short position: R:R 2 with target below / stop above', near(S.rr, 2) && near(S.targetPct, -10), S);
check('position P&L %', near(G.positionPnlPct(100, 104, 'long'), 4) && near(G.positionPnlPct(100, 104, 'short'), -4));
const cc = G.circumcircle(P(0, 0), P(10, 0), P(5, 5));
check('circumcircle of (0,0) (10,0) (5,5) = centre (5,0) r 5; collinear → null', near(cc.x, 5) && near(cc.y, 0) && near(cc.r, 5) && G.circumcircle(P(0, 0), P(1, 1), P(2, 2)) === null);
const arc = G.arcPoints(P(0, 0), P(5, 5), P(10, 0), 32);
check('arcPoints: from a to c through b, all on the circle', near(arc[0].x, 0, 1e-9) && near(arc[32].x, 10, 1e-9) && arc.some((p) => near(p.y, 5, 0.2)) && arc.every((p) => near(Math.hypot(p.x - 5, p.y), 5, 1e-6)));
const bz = G.bezierPoints(P(0, 0), P(5, 10), P(10, 0), 10);
check('bezierPoints: ends at a and c, apex at 5 for control 10', bz.length === 11 && near(bz[0].x, 0) && near(bz[10].x, 10) && near(bz[5].y, 5));
const el = G.ellipsePoints(P(0, 0), P(20, 10), 4);
check('ellipsePoints inscribed in the box', near(el[0].x, 20) && near(el[0].y, 5) && near(el[1].y, 10) && near(el[2].x, 0));
const ah = G.arrowHead(P(0, 0), P(10, 0), 10);
check('arrowHead: tip at `to`, base 10 px back, symmetric', near(ah[0].x, 10) && near(ah[1].x, 0) && near(ah[2].x, 0) && near(ah[1].y, -ah[2].y));
const rr = G.rotatedRect(P(0, 0), P(10, 0), P(3, 4));
check('rotatedRect: opposite side through c', near(rr[2].x, 10) && near(rr[2].y, 4) && near(rr[3].y, 4));
const pf = G.pitchfork(P(0, 0), P(10, -5), P(10, 5));
check('pitchfork: median through the midpoint, tines parallel', near(pf.median[1].x, 20) && near(pf.median[1].y, 0) && near(pf.upper[1].y - pf.upper[0].y, pf.median[1].y - pf.median[0].y));
const gf = G.gannFan(P(0, 0), P(10, -10));
check('gannFan: 9 lines, 1x1 through b, 2x1 twice as steep', gf.length === 9 && near(gf[4].to.y, -10) && gf[4].ratio === '1x1' && near(gf[5].to.y, -20));
check('dedupe drops consecutive duplicates', G.dedupe([P(0, 0), P(0, 0.2), P(5, 5), P(5, 5)]).length === 2);
// style model
const ds = T.defaultStyle('segment');
check('defaultStyle: blue 2 px line', ds.color === '#2962ff' && ds.width === 2 && ds.dash === 'solid');
const vs = T.validStyle('tlRectangle', { color: '#FF9800', width: 99, dash: 'wavy', fillOpacity: 0.5, textColor: 'red', evil: 1 });
check('validStyle: colour lower-cased, width clamped, bad dash/colour dropped, unknown keys ignored', vs.color === '#ff9800' && vs.width === 24 && vs.dash === 'solid' && vs.fillOpacity === 0.5 && vs.textColor === '#ffffff' && !('evil' in vs), vs);
const os = T.overlayStyles(T.validStyle('segment', { dash: 'dotted', opacity: 0.5 }));
check('overlayStyles: dotted → dashed [1,3], opacity in rgba', os.line.style === 'dashed' && os.line.dashedValue.join() === '1,3' && /0\.5\)$/.test(os.line.color));
const all = Object.values(T.TOOLS);
check('catalog: ≥ 55 tools in 7 groups (with the emoji group), unique names, shortcuts Alt+T/H/J/V/C/F, Alt+Shift+R', all.length >= 55 && T.TOOL_GROUPS.length === 7 && new Set(all.map((t) => t.name)).size === all.length &&
  ['KeyT', 'KeyH', 'KeyJ', 'KeyV', 'KeyC', 'KeyF'].every((c) => all.some((t) => t.shortcut && t.shortcut.code === c && !t.shortcut.shift)) && all.some((t) => t.shortcut && t.shortcut.code === 'KeyR' && t.shortcut.shift), all.length);
check('legacy 1.2.0 tools stay loadable', ['segment', 'rayLine', 'fibonacciLine', 'simpleAnnotation', 'simpleTag', 'priceChannelLine', 'brush'].every((n) => T.SAVABLE_TOOLS.has(n)));
check('shortcutText', T.shortcutText({ code: 'KeyR', alt: true, shift: true }) === 'Alt+Shift+R');
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exitCode = results.every(Boolean) ? 0 : 1;
