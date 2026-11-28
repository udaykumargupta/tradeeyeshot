// Unit tests of src/goto.js (Go to: date / time parsing, zoned times, the target bar, the load plan and
// where the chart scrolls) and of feed.barsAfter / fetchBars' `start` (stubbed fetch). Run: node goto.test.mjs
const EXT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
globalThis.TL = { LOG_PREFIX: '[TradeEyeShot]', INSTRUMENTS_KEY: 'tl_instruments_v1', INSTRUMENTS_TTL_MS: 6 * 3600e3 };
const G = await import(`${EXT}/src/goto.js`);
const results = [];
const check = (name, ok, ev) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ev !== undefined ? '  — ' + JSON.stringify(ev).slice(0, 300) : ''}`); };
const UTC = (...a) => Date.UTC(...a);
const H = 3600e3;

// partsAt of a timezone, as kline.js's timeParts.
function partsIn(tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  return (ts) => {
    const p = {};
    for (const x of f.formatToParts(ts)) p[x.type] = x.value;
    return { Y: +p.year, M: +p.month - 1, D: +p.day, h: +p.hour % 24, m: +p.minute, s: +p.second };
  };
}
const UTCz = partsIn('UTC');
const IST = partsIn('Asia/Kolkata');
const NY = partsIn('America/New_York');
const SYD = partsIn('Australia/Sydney');

// ── parseDate ──
{
  const d = G.parseDate('2026-01-15');
  check('parseDate: 2026-01-15 → { Y 2026, M 0, D 15 }', d && d.Y === 2026 && d.M === 0 && d.D === 15, d);
  check('parseDate: 2024-02-29 (leap year) parses', !!G.parseDate('2024-02-29'));
  const bad = ['2026-02-29', '2026-13-01', '1999-12-31', '26-1-1', '', '2026-1-5', '2026-00-10', null];
  check('parseDate: 2026-02-29, 2026-13-01, 1999-12-31, 26-1-1, "", 2026-1-5, month 00, null → null', bad.every((s) => G.parseDate(s) === null), bad.map((s) => G.parseDate(s)));
  const t = G.parseDate('  2026-03-04 ');
  check('parseDate: surrounding spaces are trimmed', t && t.Y === 2026 && t.M === 2 && t.D === 4, t);
}

// ── parseTime ──
{
  const a = G.parseTime('9:05');
  check('parseTime: 9:05 → 9:05:00', a && a.h === 9 && a.m === 5 && a.s === 0, a);
  check('parseTime: 23:59 is ok', !!G.parseTime('23:59'));
  check('parseTime: 24:00, 12:60, 7:5, 12:00:07 (without seconds), 1230, ab → null', ['24:00', '12:60', '7:5', '12:00:07', '1230', 'ab'].every((s) => G.parseTime(s) === null));
  const s = G.parseTime('12:00:07', { seconds: true });
  check('parseTime: 12:00:07 with { seconds } → 12:00:07; 12:00 too; 12:00:60 → null', s && s.h === 12 && s.m === 0 && s.s === 7 && !!G.parseTime('12:00', { seconds: true }) && G.parseTime('12:00:60', { seconds: true }) === null, s);
  const e = G.parseTime('');
  check('parseTime: "" → 00:00:00 (an empty time is midnight)', e && e.h === 0 && e.m === 0 && e.s === 0, e);
}

// ── zonedToUtc ──
{
  check('zonedToUtc: UTC is the identity', G.zonedToUtc({ Y: 2026, M: 0, D: 15, h: 10, m: 7, s: 9 }, UTCz) === UTC(2026, 0, 15, 10, 7, 9));
  check('zonedToUtc: Asia/Kolkata 2026-01-15 10:00 → 04:30Z', G.zonedToUtc({ Y: 2026, M: 0, D: 15, h: 10, m: 0 }, IST) === UTC(2026, 0, 15, 4, 30));
  check('zonedToUtc: New York 2026-07-01 12:00 (EDT) → 16:00Z', G.zonedToUtc({ Y: 2026, M: 6, D: 1, h: 12, m: 0 }, NY) === UTC(2026, 6, 1, 16, 0));
  const gap = G.zonedToUtc({ Y: 2026, M: 2, D: 8, h: 2, m: 30 }, NY);
  check('zonedToUtc: New York DST gap 2026-03-08 02:30 → 07:30Z (03:30 EDT, moved forward)', gap === UTC(2026, 2, 8, 7, 30), new Date(gap).toISOString());
  const ov = G.zonedToUtc({ Y: 2026, M: 10, D: 1, h: 1, m: 30 }, NY);
  check('zonedToUtc: New York overlap 2026-11-01 01:30 → 05:30Z (the earlier, EDT)', ov === UTC(2026, 10, 1, 5, 30), new Date(ov).toISOString());
  check('zonedToUtc: Sydney 2026-01-01 00:00 (AEDT) → 2025-12-31 13:00Z', G.zonedToUtc({ Y: 2026, M: 0, D: 1, h: 0, m: 0 }, SYD) === UTC(2025, 11, 31, 13, 0));
  const sov = G.zonedToUtc({ Y: 2026, M: 3, D: 5, h: 2, m: 30 }, SYD);
  check('zonedToUtc: Sydney overlap 2026-04-05 02:30 → 2026-04-04 15:30Z (the earlier, AEDT)', sov === UTC(2026, 3, 4, 15, 30), new Date(sov).toISOString());
}

// ── targetTime ──
{
  check('targetTime: "1" at 10:00:30 UTC → the 10:00 bar', G.targetTime({ Y: 2026, M: 0, D: 15, h: 10, m: 0, s: 30 }, '1', UTCz) === UTC(2026, 0, 15, 10, 0));
  check('targetTime: "240", IST 10:00 (04:30Z) → the 04:00Z bar', G.targetTime({ Y: 2026, M: 0, D: 15, h: 10, m: 0, s: 0 }, '240', IST) === UTC(2026, 0, 15, 4, 0));
  check('targetTime: "1s" 10:00:07 → exact', G.targetTime({ Y: 2026, M: 0, D: 15, h: 10, m: 0, s: 7 }, '1s', UTCz) === UTC(2026, 0, 15, 10, 0, 7));
  const d15 = { Y: 2026, M: 0, D: 15, h: 13, m: 0, s: 0 };
  check('targetTime: "D" 2026-01-15 in UTC and in IST → the 15th 00:00Z bar (time ignored)', G.targetTime(d15, 'D', UTCz) === UTC(2026, 0, 15) && G.targetTime(d15, 'D', IST) === UTC(2026, 0, 15));
  check('targetTime: "D" in New York, 2026-01-14 → the 15th 00:00Z bar (labelled "14" there)', G.targetTime({ Y: 2026, M: 0, D: 14, h: 0, m: 0, s: 0 }, 'D', NY) === UTC(2026, 0, 15));
  check('targetTime: "W" Wed 2026-01-14 → Mon 2026-01-12', G.targetTime({ Y: 2026, M: 0, D: 14, h: 0, m: 0, s: 0 }, 'W', UTCz) === UTC(2026, 0, 12));
  check('targetTime: "M" 2026-01-14 → 2026-01-01', G.targetTime({ Y: 2026, M: 0, D: 14, h: 0, m: 0, s: 0 }, 'M', IST) === UTC(2026, 0, 1));
  // West of UTC a W / M bar (00:00Z) is labelled the day before: the dialog's own default (the last bar's
  // date in chart tz) must land on that bar, not one bar early.
  const LA = partsIn('America/Los_Angeles');
  const trip = [];
  for (const [tzName, tz] of [['UTC', UTCz], ['Asia/Kolkata', IST], ['America/New_York', NY], ['America/Los_Angeles', LA], ['Australia/Sydney', SYD]]) {
    for (const [iv, bar] of [['W', UTC(2026, 10, 2)], ['M', UTC(2026, 10, 1)], ['W', UTC(2026, 2, 9)], ['M', UTC(2026, 2, 1)], ['D', UTC(2026, 10, 1)]]) {
      const v = G.inputValues(bar, tz);
      const got = G.targetTime(Object.assign(G.parseDate(v.date), { h: 0, m: 0, s: 0 }), iv, tz);
      if (got !== bar) trip.push(`${tzName} ${iv} ${new Date(bar).toISOString()} → ${v.date} → ${new Date(got).toISOString()}`);
    }
  }
  check('targetTime: D / W / M bar → its date in chart tz (inputValues) → the same bar, in UTC, IST, New York, Los Angeles, Sydney', trip.length === 0, trip);
  check('targetTime: "W" in New York, Wed 2026-11-04 → Mon 2026-11-02; Sun 2026-11-08 → Mon 2026-11-09 (labelled Sun 8 there)', G.targetTime({ Y: 2026, M: 10, D: 4 }, 'W', NY) === UTC(2026, 10, 2) && G.targetTime({ Y: 2026, M: 10, D: 8 }, 'W', NY) === UTC(2026, 10, 9));
  check('targetTime: "M" in New York, 2026-10-15 → October; 2026-10-31 → November (labelled Oct 31 there)', G.targetTime({ Y: 2026, M: 9, D: 15 }, 'M', NY) === UTC(2026, 9, 1) && G.targetTime({ Y: 2026, M: 9, D: 31 }, 'M', NY) === UTC(2026, 10, 1));
}

// ── inputValues ──
{
  const v = G.inputValues(UTC(2026, 0, 15, 4, 30, 7), IST);
  const s = G.inputValues(UTC(2026, 0, 15, 4, 30, 7), IST, { seconds: true });
  check('inputValues: 04:30:07Z in IST → 2026-01-15 / 10:00 (and 10:00:07 with seconds)', v.date === '2026-01-15' && v.time === '10:00' && s.time === '10:00:07', [v, s]);
  const f = G.targetTime(Object.assign(G.parseDate(v.date), G.parseTime(v.time)), '60', IST);
  check('inputValues → checkGoto round trip lands on the same 1h bar', f === UTC(2026, 0, 15, 4, 0));
}

// ── checkGoto ──
{
  const now = UTC(2026, 10, 3, 9, 0, 0);
  const base = { tab: 'date', interval: '60', partsAt: UTCz, now };
  const e1 = G.checkGoto(Object.assign({}, base, { date: '', time: '10:00' }));
  const e2 = G.checkGoto(Object.assign({}, base, { date: '1999-05-01', time: '10:00' }));
  check('checkGoto: empty (or half typed: a date input gives "") → "Enter a full date"; pre-2000 → "Enter a date from 2000 on"; on the date field', e1.error === 'Enter a full date' && e1.fields.join() === 'date' && e2.error === 'Enter a date from 2000 on' && e2.fields.join() === 'date', [e1, e2]);
  const e1r = G.checkGoto(Object.assign({}, base, { tab: 'range', from: { date: '', time: '' }, to: { date: '2026-01-15', time: '' } }));
  check('checkGoto: an empty From date → "Enter a full date" on fromDate', e1r.error === 'Enter a full date' && e1r.fields.join() === 'fromDate', e1r);
  const e3 = G.checkGoto(Object.assign({}, base, { date: '2026-01-15', time: '24:00' }));
  check('checkGoto: 24:00 → "Enter a time as HH:MM, 24-hour" on the time field', e3.error === 'Enter a time as HH:MM, 24-hour' && e3.fields.join() === 'time', e3);
  const e4 = G.checkGoto(Object.assign({}, base, { interval: '1s', date: '2026-11-03', time: '7:5' }));
  check('checkGoto: 1s bad time → "… HH:MM or HH:MM:SS …"', /HH:MM or HH:MM:SS/.test(e4.error) && e4.fields.join() === 'time', e4);
  const ok = G.checkGoto(Object.assign({}, base, { date: '2026-01-15', time: '10:20' }));
  check('checkGoto: date tab → { t: the 10:00 bar, t2 = t, fit false }', ok.t === UTC(2026, 0, 15, 10) && ok.t2 === ok.t && ok.fit === false, ok);
  const empty = G.checkGoto(Object.assign({}, base, { date: '2026-01-15', time: '' }));
  check('checkGoto: an empty time is 00:00', empty.t === UTC(2026, 0, 15));
  const day = G.checkGoto(Object.assign({}, base, { interval: 'D', date: '2026-01-15', time: 'garbage' }));
  const wk = G.checkGoto(Object.assign({}, base, { interval: 'W', date: '2026-01-15', time: '99:99' }));
  check('checkGoto: D / W ignore the time, even garbage', day.t === UTC(2026, 0, 15) && wk.t === UTC(2026, 0, 12), [day, wk]);
  const r = (from, to, extra = {}) => G.checkGoto(Object.assign({}, base, { tab: 'range', from, to }, extra));
  const rb = r({ date: '2026-01-15', time: '10:00' }, { date: '2026-01-14', time: '10:00' });
  check('checkGoto: To before From → "\\"To\\" is before \\"From\\"" on the To fields', rb.error === '"To" is before "From"' && rb.fields.join() === 'toDate,toTime', rb);
  const req = r({ date: '2026-01-15', time: '10:00' }, { date: '2026-01-15', time: '10:30' });
  check('checkGoto: To == From (same bar) → ok, t === t2, no fit', req.t === req.t2 && req.t === UTC(2026, 0, 15, 10) && req.fit === false, req);
  const rr = r({ date: '2026-01-12', time: '00:00' }, { date: '2026-01-15', time: '00:00' });
  check('checkGoto: a range → { t, t2, fit: true }', rr.t === UTC(2026, 0, 12) && rr.t2 === UTC(2026, 0, 15) && rr.fit === true, rr);
  const rf = r({ date: 'x', time: '' }, { date: '2026-01-15', time: '' });
  const rt = r({ date: '2026-01-14', time: '' }, { date: '2026-01-15', time: '1:2' });
  check('checkGoto: range field errors name fromDate / toTime', rf.fields.join() === 'fromDate' && rt.fields.join() === 'toTime', [rf, rt]);
  const s1 = { interval: '1s', partsAt: UTCz, now, tab: 'date' };
  const p25 = G.inputValues(now - 25 * H, UTCz, { seconds: true });
  const old = G.checkGoto(Object.assign({}, s1, p25));
  const floor = G.inputValues(now - G.SECONDS_BACK_MS, UTCz, { seconds: true });
  check('checkGoto: 1s, now − 25 h → the 24-hour error with the floor date and time', /^1-second bars only go back 24 hours\. Pick a time after .*, or switch to 1m\.$/.test(old.error) && old.error.includes(`${floor.date} ${floor.time}`) && old.fields.join() === 'date,time', old);
  const fmt = G.checkGoto(Object.assign({}, s1, p25, { fmt: () => 'FLOOR' }));
  check('checkGoto: 1s error uses fmt() for the floor when given', /after FLOOR,/.test(fmt.error), fmt.error);
  const p3 = G.inputValues(now - 3 * H, UTCz, { seconds: true });
  const ok3 = G.checkGoto(Object.assign({}, s1, p3));
  check('checkGoto: 1s, now − 3 h → ok, exact second', ok3.t === now - 3 * H, ok3);
  check('SECONDS_BACK_MS: 24 h less 5 min of slack', G.SECONDS_BACK_MS === 24 * H - 5 * 60e3, G.SECONDS_BACK_MS);
  const rs = (fromMs, toMs) => G.checkGoto(Object.assign({}, s1, { tab: 'range', from: G.inputValues(fromMs, UTCz, { seconds: true }), to: G.inputValues(toMs, UTCz, { seconds: true }) }));
  const rs1 = rs(now - 25 * H, now - H);
  check('checkGoto: 1s range, From now − 25 h, To now − 1 h → the 24-hour error on fromDate / fromTime', /^1-second bars only go back 24 hours/.test(rs1.error || '') && rs1.fields.join() === 'fromDate,fromTime', rs1);
  const rs2 = rs(now - 23 * H - 54 * 60e3, now - H);
  const rs2b = rs(now - 23 * H - 56 * 60e3, now - H);
  check('checkGoto: 1s range, From now − 23 h 54 min → ok, a range; now − 23 h 56 min (in the 5 min slack) → the error', !rs2.error && rs2.t === now - 23 * H - 54 * 60e3 && rs2.t2 === now - H && rs2.fit === true && /24 hours/.test(rs2b.error || ''), [rs2, rs2b]);
  const rs3 = rs(now - 2 * H, now + 30 * H);
  check('checkGoto: 1s range ending in the future but starting 2 h ago → ok (only From is held to 24 h)', !rs3.error, rs3);
  const fut = G.checkGoto(Object.assign({}, base, { date: '2026-11-04', time: '12:00' }));
  check('checkGoto: a future date is valid (t > now)', fut.t > now && !fut.error, fut);
}

// ── indexAtOrBefore / indexAtOrAfter ──
{
  const M = 60e3;
  const bars = [0, 60, 600].map((m) => ({ time: m * M }));
  check('index: exact hit', G.indexAtOrBefore(bars, 60 * M) === 1 && G.indexAtOrAfter(bars, 60 * M) === 1);
  check('index: inside a gap (0, 60, 600 min; t 300) → before 1, after 2', G.indexAtOrBefore(bars, 300 * M) === 1 && G.indexAtOrAfter(bars, 300 * M) === 2);
  check('index: before the first → -1 / 0', G.indexAtOrBefore(bars, -5) === -1 && G.indexAtOrAfter(bars, -5) === 0);
  check('index: after the last → len-1 / len', G.indexAtOrBefore(bars, 9e9) === 2 && G.indexAtOrAfter(bars, 9e9) === 3);
  check('index: empty → -1 / 0', G.indexAtOrBefore([], 5) === -1 && G.indexAtOrAfter([], 5) === 0);
  const big = Array.from({ length: 5000 }, (_, i) => ({ time: i * 2 }));
  check('index: 5000 bars, odd t → the bar before / after', G.indexAtOrBefore(big, 4321) === 2160 && G.indexAtOrAfter(big, 4321) === 2161);
}

// ── jumpPlan ──
{
  const now = UTC(2026, 10, 3, 9);
  const P = (t, t2, span = H) => G.jumpPlan({ t, t2, now, span, pad: 1000, max: 5000, init: 500 });
  const a = P(now - 10 * H);
  check('jumpPlan: 10 h ago → live, countBack 1011', a.past === false && a.countBack === 1011, a);
  const b = P(now - 3000 * H);
  check('jumpPlan: 3000 h ago → live, countBack 4001', b.past === false && b.countBack === 4001, b);
  const c = P(now - 20000 * H);
  check('jumpPlan: 20000 h ago → past, to = t + 1001 h, countBack 2001', c.past === true && c.to === now - 20000 * H + 1001 * H && c.countBack === 2001, c);
  const d = P(now - 20000 * H, now - 20000 * H + 72 * H);
  check('jumpPlan: 72 h range 20000 h ago → past, countBack 2073', d.past === true && d.countBack === 2073 && d.to === now - 20000 * H + 72 * H + 1001 * H, d);
  const e = P(now - 19000 * H, now - 10000 * H);
  check('jumpPlan: 9000 h range ending 10000 h ago → past, countBack capped at 5000 (From cut)', e.past === true && e.countBack === 5000, e);
  const f = P(now - 20000 * H, now - 2 * H);
  check('jumpPlan: 20000 h ago → now − 2 h → live, countBack 5000 (From cut)', f.past === false && f.countBack === 5000, f);
  const g = P(now - 3 * H, undefined, 1000);
  check('jumpPlan: 1 s bars, 3 h ago → past', g.past === true && g.countBack === 2001, g);
  const bd = P(now - 3999 * H);
  const bd2 = P(now - 4000 * H);
  check('jumpPlan: back + pad + 1 === max (3999 h) → live, countBack 5000; one more hour → past', bd.past === false && bd.countBack === 5000 && bd2.past === true, [bd, bd2]);
  const h = P(now - 2 * H);
  check('jumpPlan: a near date never loads fewer than INIT_BARS', h.past === false && h.countBack === 1003 && P(now - 0.5 * H, undefined, 60e3).countBack === 1031, h);
}

// ── jumpView ──
{
  const a = G.jumpView({ len: 2000, i: 1000, width: 1000, space: 4, live: false, marginPx: 20 });
  check('jumpView: past, i 1000 → rightIndex 1124.5 (bar centred), space 4', a.rightIndex === 1124.5 && a.space === 4 && !a.now, a);
  const b = G.jumpView({ len: 2000, i: 1950, width: 1000, space: 4, live: true, marginPx: 20 });
  check('jumpView: live, i 1950 → now (no empty space past the live bar)', b.now === true && b.space === 4, b);
  const b2 = G.jumpView({ len: 2000, i: 1870, width: 1000, space: 4, live: true, marginPx: 20 });
  check('jumpView: live, i 1870 → centred (r 1994.5 ≤ len − 1 + margin)', b2.rightIndex === 1994.5, b2);
  const c = G.jumpView({ len: 2000, i: 1990, width: 1000, space: 4, live: false, marginPx: 20 });
  check('jumpView: past, i 1990 → not now (newer bars load there)', !c.now && c.rightIndex === 2114.5, c);
  const d = G.jumpView({ len: 2000, i: 0, width: 1000, space: 4, live: false, marginPx: 20, atStart: true });
  check('jumpView: atStart → rightIndex 249 (bar 0 at the left edge)', d.rightIndex === 249, d);
  const d2 = G.jumpView({ len: 100, i: 0, width: 1000, space: 4, live: true, marginPx: 20, atStart: true });
  check('jumpView: atStart with fewer bars than the pane → rightIndex len − 1', d2.rightIndex === 99, d2);
  const e = G.jumpView({ len: 2000, i: 100, i2: 199, width: 1000, space: 4, live: false, marginPx: 20, fit: true });
  check('jumpView: range 100..199 → space 9.92, rightIndex ≈ 198.9 (centred)', Math.abs(e.space - 9.92) < 1e-9 && Math.abs(e.rightIndex - 198.903) < 0.001, e);
  const f = G.jumpView({ len: 6000, i: 0, i2: 4999, width: 1000, space: 4, live: false, marginPx: 20, fit: true });
  check('jumpView: 5000-bar range → space 1, To pinned (rightIndex = i2)', f.space === 1 && f.rightIndex === 4999, f);
  const g = G.jumpView({ len: 2000, i: 500, i2: 502, width: 1000, space: 4, live: false, marginPx: 20, fit: true });
  check('jumpView: 3-bar range → space 50 (clamped), centred', g.space === 50 && g.rightIndex === 502 + (20 - 3) / 2 - 0.5, g);
  const h = G.jumpView({ len: 2000, i: 1900, i2: 1999, width: 1000, space: 4, live: true, marginPx: 20, fit: true });
  check('jumpView: range ending at the live bar → now, spaced to fit beside the margin', h.now === true && Math.abs(h.space - (980 - 8) / 100) < 1e-9, h);
  const k = G.jumpView({ len: 2000, i: 1900, i2: 1999, width: 1000, space: 4, live: false, marginPx: 20, fit: true });
  check('jumpView: the same range in a past window → not now', !k.now, k);
  // The live margin: r up to len − 1 + margin / space is centred, beyond it is now.
  const m1 = G.jumpView({ len: 2000, i: 1876, width: 1000, space: 4, live: true, marginPx: 20 });
  const m2 = G.jumpView({ len: 2000, i: 1880, width: 1000, space: 4, live: true, marginPx: 20 });
  check('jumpView: live, i 1876 → centred (r 2000.5 inside the 20 px margin); i 1880 (r 2004.5) → now', m1.rightIndex === 2000.5 && !m1.now && m2.now === true, [m1, m2]);
  const m3 = G.jumpView({ len: 2000, i: 1900, width: 1000, space: 4, live: true, marginPx: 20, ahead: 25 });
  check('jumpView: live with 25 bars ahead (Ichimoku, 120 px margin at 4 px), i 1900 (r 2024.5 ≤ 2029) → centred', m3.rightIndex === 2024.5 && !m3.now, m3);
  // A range ending at the live bar with the Ichimoku margin (25 bars ahead, up to half the pane): n bars,
  // 20 px and the projection at the NEW spacing fit the pane exactly.
  const fits = (v, n, ahead, w) => n * v.space + 20 + Math.min(ahead * v.space, w / 2);
  const ic = G.jumpView({ len: 500, i: 480, i2: 499, width: 736, space: 4.2, live: true, marginPx: 20, ahead: 25, fit: true });
  check('jumpView: 20-bar range to the live bar, 25 bars ahead, 736 px → now, space 17 (the projection capped at half the pane): 20·s + 20 + 368 = 728', ic.now === true && Math.abs(ic.space - 17) < 1e-9 && Math.abs(fits(ic, 20, 25, 736) - 728) < 1e-6 && !ic.cut, ic);
  const ic2 = G.jumpView({ len: 500, i: 400, i2: 499, width: 736, space: 4.2, live: true, marginPx: 20, ahead: 25, fit: true });
  check('jumpView: 100-bar range to the live bar, 25 bars ahead → space (736 − 28) / 125: 100·s + 20 + 25·s = 728', ic2.now === true && Math.abs(ic2.space - 708 / 125) < 1e-9 && Math.abs(fits(ic2, 100, 25, 736) - 728) < 1e-6, ic2);
  const ic3 = G.jumpView({ len: 2000, i: 1900, i2: 1999, width: 1000, space: 4, live: true, marginPx: 20, ahead: 0, fit: true });
  check('jumpView: ahead 0 is the plain 20 px margin', Math.abs(ic3.space - 9.72) < 1e-9, ic3);
  check('jumpView: a pinned (too wide) range says cut; one that fits does not', f.cut === true && !e.cut && !g.cut && !h.cut, { f: f.cut, e: e.cut });
  const wn = G.jumpView({ len: 6000, i: 1000, i2: 5999, width: 1000, space: 4, live: true, marginPx: 20, fit: true });
  check('jumpView: a range to the live bar too wide even at 1 px → now, space 1, cut', wn.now === true && wn.space === 1 && wn.cut === true, wn);
}

// ── fitSpace ──
check('fitSpace: bounds 1 and 50; (width − 8) / n between', G.fitSpace(100000, 1000) === 1 && G.fitSpace(1, 1000) === 50 && G.fitSpace(100, 1008) === 10);

// ── feed.barsAfter, fetchBars start (stubbed fetch, as unit.mjs) ──
{
  globalThis.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() {} };
  const B = await import(`${EXT}/src/market.js`);
  const { createFeed } = await import(`${EXT}/src/feed.js`);
  const log = [];
  const LAUNCH = UTC(2021, 9, 15);
  const now0 = Date.now();
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    const p = Object.fromEntries(u.searchParams);
    log.push(p);
    const ok = (list) => ({ ok: true, status: 200, json: async () => ({ retCode: 0, retMsg: 'OK', result: { list } }) });
    const iv = p.interval;
    const limit = Math.min(1000, Number(p.limit) || 200);
    const now = Date.now();
    const first = iv === '1s' ? B.periodStart(now - 86400e3, '1s') + 1000 : B.periodStart(LAUNCH, iv);
    const row = (t) => [String(t), '1', '2', '0.5', '1.5', '10', '15'];
    const list = [];
    if (p.start !== undefined && p.end === undefined) {
      const st = Number(p.start);
      if (iv === '1s' && st < first) return ok([]); // 1 s: no snapping before the window
      let t = B.periodStart(Math.max(st, first) - 1, iv);
      if (t < Math.max(st, first)) t = B.periodStart(t + B.minIntervalMs(iv) + (iv === 'M' ? 4 * 86400e3 : 0), iv);
      while (list.length < limit && t <= now) {
        list.push(row(t));
        t = B.periodStart(t + B.minIntervalMs(iv) + (iv === 'M' ? 4 * 86400e3 : 0), iv);
      }
      return ok(list.reverse()); // the market API lists newest first
    }
    let t = B.periodStart(Math.min(p.end !== undefined ? Number(p.end) : now, now), iv);
    while (list.length < limit && t >= first) {
      list.push(row(t));
      t = B.periodStart(t - 1, iv);
    }
    return ok(list);
  };
  const feed = createFeed();
  const A = { category: 'linear', symbol: 'SOLUSDT', resolution: '60' };
  const from = UTC(2024, 0, 1) / 1000;
  log.length = 0;
  const r = await feed.barsAfter(Object.assign({}, A, { from, countForward: 1000 }));
  check('barsAfter: the request has start= (from, ms), limit=1000 and no end=', log.length === 1 && log[0].start === String(from * 1000) && log[0].limit === '1000' && !('end' in log[0]), log[0]);
  check('barsAfter: oldest first, from the first bar at or after `from`', r.bars.length === 1000 && r.bars[0].time === from * 1000 && r.bars.every((b, i) => i === 0 || b.time - r.bars[i - 1].time === H), r.bars.slice(0, 2));
  check('barsAfter: a full page → more: true', r.more === true && r.noData === false);
  const near = await feed.barsAfter(Object.assign({}, A, { from: (B.periodStart(now0, '60') - 5 * H) / 1000, countForward: 1000 }));
  check('barsAfter: a short page (reaches now) → more: false', near.bars.length >= 5 && near.bars.length <= 7 && near.more === false, { n: near.bars.length, more: near.more });
  const mid = await feed.barsAfter(Object.assign({}, A, { from: from + 1800, countForward: 3 }));
  check('barsAfter: `from` inside a bar → the next bar (opens at or after it)', mid.bars.length === 3 && mid.bars[0].time === from * 1000 + H, mid.bars.map((b) => b.time));
  const fb = await feed.barsAfter(Object.assign({}, A, { from: 0, countForward: 1 }));
  check('barsAfter: from 0 → start sent as 2000-01-01 (the market API ignores a start near 0) → the first bar', log[log.length - 1].start === String(UTC(2000, 0, 1)) && fb.bars.length === 1 && fb.bars[0].time === LAUNCH, { start: log[log.length - 1].start, bars: fb.bars });
  const bad = [];
  for (const n of [0, 1001, 1.5, undefined, '5']) {
    try {
      await feed.barsAfter(Object.assign({}, A, { from, countForward: n }));
      bad.push(n);
    } catch (e) {
      if (e.name !== 'FeedError') bad.push(n);
    }
  }
  let badSym = false;
  try { await feed.barsAfter({ category: 'linear', symbol: 'sol&x', resolution: '60', from, countForward: 5 }); } catch (e) { badSym = e.name === 'FeedError'; }
  check('barsAfter: countForward 0, 1001, 1.5, missing, "5" and a bad symbol throw FeedError', bad.length === 0 && badSym, bad);
  log.length = 0;
  const s1 = await feed.barsAfter({ category: 'linear', symbol: 'SOLUSDT', resolution: '1S', from: (Date.now() - 2 * 86400e3) / 1000, countForward: 10 });
  check('barsAfter: 1s from 2 days ago → start clamped to ≥ now − 24 h', log.length === 1 && Number(log[0].start) >= Date.now() - 86400e3 - 2000 && log[0].interval === '1s', log[0]);
  check('barsAfter: … and an empty answer (the window edge) gives noData', s1.noData === true && s1.bars.length === 0 && s1.more === false, s1);
  const s3 = await feed.barsAfter({ category: 'linear', symbol: 'SOLUSDT', resolution: '1S', from: (Date.now() - 3 * H) / 1000, countForward: 10 });
  check('barsAfter: 1s 3 h ago → 10 bars, 1 s apart', s3.bars.length === 10 && s3.bars[1].time - s3.bars[0].time === 1000, s3.bars.slice(0, 2));
  log.length = 0;
  const sp = await feed.barsAfter({ category: 'spot', symbol: 'SOLUSDT', resolution: '1S', from: (Date.now() - H) / 1000, countForward: 10 });
  const mk = await feed.barsAfter({ category: 'linear', symbol: 'SOLUSDT', kind: 'mark', resolution: '1S', from: (Date.now() - H) / 1000, countForward: 10 });
  check('barsAfter: spot 1s and mark 1s → noData, no request', sp.noData && mk.noData && log.length === 0, log);
  log.length = 0;
  await B.fetchBars({ category: 'linear', symbol: 'SOLUSDT', interval: '60', start: from * 1000, limit: 5 });
  await B.fetchBars({ category: 'linear', symbol: 'SOLUSDT', interval: '60', start: from * 1000, end: from * 1000 + 10 * H, limit: 5 });
  await B.fetchBars({ category: 'linear', symbol: 'SOLUSDT', interval: '60', end: from * 1000 + 10 * H, limit: 5 });
  check('fetchBars: start passed through; with both start and end only end is sent', log[0].start === String(from * 1000) && !('end' in log[0]) && !('start' in log[1]) && log[1].end === String(from * 1000 + 10 * H) && !('start' in log[2]), log);
  log.length = 0;
  const back = await feed.bars({ category: 'linear', symbol: 'SOLUSDT', resolution: '60', from: from + 100 * 3600, to: from + 100 * 3600, countBack: 5 });
  check('bars (getBars semantics) still sends end only', log.every((p) => !('start' in p) && 'end' in p) && back.bars.length === 5, log);
  feed.dispose();
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exitCode = passed === results.length ? 0 : 1;
