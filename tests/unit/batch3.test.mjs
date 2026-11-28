// Unit tests for the parity batch's storage changes: chart settings (baseline level, indicator
// favourites), the layout merge with the indicators' new fields (visibility, styles, precision) and the
// hidden main series, and the emoji drawing's style / text validation. Run: node batch3.test.mjs
const EXT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
globalThis.TL = { LOG_PREFIX: '[TradeEyeShot]', LAYOUTS_KEY: 'tl_kline_layouts_v1' };
const data = { local: {}, sync: {} };
const area = (n) => ({
  async get(k) { await null; return k in data[n] ? { [k]: JSON.parse(JSON.stringify(data[n][k])) } : {}; },
  async set(o) { await null; for (const [k, v] of Object.entries(o)) data[n][k] = JSON.parse(JSON.stringify(v)); },
});
globalThis.chrome = { storage: { local: area('local'), sync: area('sync'), onChanged: { addListener() {} } } };
const S = await import(`${EXT}/src/store.js`);
const T = await import(`${EXT}/src/draw-tools.js`);
const results = [];
const check = (name, ok, ev) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ev !== undefined && !ok ? '  — ' + JSON.stringify(ev).slice(0, 300) : ''}`); };

// ── chart settings ──
{
  const d = S.validChartSettings(null);
  check('defaults: baseline level 50 %, no favourite indicators (a fresh array each time)', d.baselinePct === 50 && Array.isArray(d.favIndicators) && d.favIndicators.length === 0 && d.favIndicators !== S.validChartSettings(null).favIndicators && !Object.isFrozen(d.favIndicators));
  const old = S.validChartSettings({ upColor: '#112233', timezone: 'Asia/Kolkata', gridHorz: false });
  check('settings stored before this batch (no baselinePct / favIndicators) load unchanged, with the new defaults', old.upColor === '#112233' && old.timezone === 'Asia/Kolkata' && old.gridHorz === false && old.baselinePct === 50 && old.favIndicators.length === 0);
  const v = S.validChartSettings({ baselinePct: 33.6, favIndicators: ['RSI', 'TL_VWAP', 'RSI', 'bad name', 7, 'x'.repeat(30), 'MACD'] });
  check('baselinePct rounded; favourites: names only, unique, in order', v.baselinePct === 34 && v.favIndicators.join() === 'RSI,TL_VWAP,MACD', v);
  check('baselinePct clamped to 0–100, junk → 50', S.validChartSettings({ baselinePct: 250 }).baselinePct === 100 && S.validChartSettings({ baselinePct: -5 }).baselinePct === 0 && S.validChartSettings({ baselinePct: 'x' }).baselinePct === 50 && S.validChartSettings({ baselinePct: NaN }).baselinePct === 50);
  const many = S.validChartSettings({ favIndicators: Array.from({ length: 80 }, (_, i) => `I${i}`) });
  check(`favourites capped at ${S.FAV_INDICATORS_MAX}`, many.favIndicators.length === S.FAV_INDICATORS_MAX);
  check('favIndicators not an array → []', S.validChartSettings({ favIndicators: 'RSI' }).favIndicators.length === 0);
  await S.saveChartSettings({ favIndicators: ['RSI'] });
  await S.saveChartSettings({ baselinePct: 70 });
  const l = await S.loadChartSettings();
  check('the batched writer merges the new keys like the others (sync)', l.favIndicators.join() === 'RSI' && l.baselinePct === 70 && data.sync.tl_chart_settings_v1.baselinePct === 70);
  check('every default key has a validated value', Object.keys(S.validChartSettings({})).length === Object.keys(S.CHART_SETTINGS_DEFAULTS).length);
}

// ── layout merge with the new indicator fields ──
{
  const ma = { name: 'MA', main: true, calcParams: [5, 10, 30, 60] };
  const base = { v: 1, drawings: [], indicators: [ma], formulas: [], scale: 'normal' };
  // An old layout (1.2.0 shape) round-trips unchanged when this page changed nothing.
  check('old layout without the new fields: nothing changed here → the stored one is kept', S.canonicalJson(S.mergeLayout(base, base, base)) === S.canonicalJson(base));
  const mine = Object.assign({}, base, { indicators: [Object.assign({}, ma, { visible: false, styles: { ma1: { color: '#ff0000', width: 2 } }, precision: 3 })] });
  const theirs = Object.assign({}, base, { scale: 'logarithm' });
  const m = S.mergeLayout(base, mine, theirs);
  check('indicators changed here (hidden, a line style, precision) win as a whole field; the other page\'s scale is kept', m.indicators[0].visible === false && m.indicators[0].styles.ma1.color === '#ff0000' && m.indicators[0].precision === 3 && m.scale === 'logarithm', m);
  const theirs2 = Object.assign({}, base, { indicators: [Object.assign({}, ma, { calcParams: [20, 200] })] });
  const m2 = S.mergeLayout(base, base, theirs2);
  check('indicators changed only on another page → theirs (params)', m2.indicators[0].calcParams.join() === '20,200');
  const twoMa = Object.assign({}, base, { indicators: [Object.assign({}, ma, { calcParams: [20] }), Object.assign({}, ma, { calcParams: [200] })] });
  const m3 = S.mergeLayout(base, twoMa, theirs2);
  check('two instances of one indicator (MA 20, MA 200) merge as the list this page has', m3.indicators.length === 2 && m3.indicators.map((i) => i.calcParams[0]).join() === '20,200');
  const hid = Object.assign({}, base, { hideSeries: true });
  check('hideSeries set here is kept; set on another page (unchanged here) is adopted; cleared there → cleared', S.mergeLayout(base, hid, base).hideSeries === true && S.mergeLayout(base, base, hid).hideSeries === true && !('hideSeries' in S.mergeLayout(hid, hid, base)));
  const st = S.createLayoutStore();
  await st.save('linear:SOLUSDT', base);
  await st.save('linear:SOLUSDT', mine, base);
  const back = await st.load('linear:SOLUSDT');
  check('the store saves and loads the new fields', back.indicators[0].visible === false && back.indicators[0].styles.ma1.width === 2 && back.indicators[0].precision === 3);
  // Another page (its base: the old layout) adds a drawing: the hidden MA saved by this page stays.
  await st.save('linear:SOLUSDT', Object.assign({}, base, { drawings: [{ id: 'd1', name: 'tlEmoji', points: [{ timestamp: 1, value: 2 }], text: '🚀', style: { size: 48 } }] }), base);
  const back2 = await st.load('linear:SOLUSDT');
  check('another page adding a drawing keeps the indicator settings saved here (merge by field)', back2.drawings.length === 1 && back2.indicators[0].visible === false && back2.indicators[0].precision === 3, back2);
}

// ── emoji drawing ──
{
  check('the emoji tool: own group, 1 click, not a text tool', T.TOOL_GROUPS.some((g) => g.id === 'emoji' && g.tools.length === 1 && g.tools[0].name === 'tlEmoji') && T.TOOLS.tlEmoji.clicks === 1 && !T.TOOLS.tlEmoji.text && T.SAVABLE_TOOLS.has('tlEmoji'));
  const s = T.validStyle('tlEmoji', null);
  check('emoji default size 32; other tools have no size field', s.size === 32 && !('size' in T.validStyle('segment', null)) && !('size' in T.validStyle('segment', { size: 50 })));
  check('emoji size clamped 10–120 and rounded', T.validStyle('tlEmoji', { size: 500 }).size === 120 && T.validStyle('tlEmoji', { size: 1 }).size === 10 && T.validStyle('tlEmoji', { size: 47.6 }).size === 48 && T.validStyle('tlEmoji', { size: 'x' }).size === 32);
  check('validEmoji: first grapheme (flags, ZWJ, variation selectors kept whole)', T.validEmoji('🚀🔥') === '🚀' && T.validEmoji('👍🏽 ok') === '👍🏽' && T.validEmoji('✌️') === '✌️' && T.validEmoji('👨‍👩‍👧') === '👨‍👩‍👧' && T.validEmoji('🇮🇳') === '🇮🇳');
  check('validEmoji: empty / whitespace / not a string → null', T.validEmoji('') === null && T.validEmoji('  \n') === null && T.validEmoji(5) === null && T.validEmoji(null) === null);
  check('emoji picker: 4 categories, ≥ 25 each, unique within each, the asked ones present', T.EMOJI_GROUPS.length === 4 && T.EMOJI_GROUPS.every((g) => g.list.length >= 25 && new Set(g.list).size === g.list.length) &&
    ['🚀', '💰', '📈', '📉', '🔥', '⚠️', '✅', '❌', '⭐'].every((e) => T.EMOJI_GROUPS.some((g) => g.list.includes(e))));
  check('every picker emoji is valid as stored', T.EMOJI_GROUPS.every((g) => g.list.every((e) => T.validEmoji(e) === e)), T.EMOJI_GROUPS.flatMap((g) => g.list.filter((e) => T.validEmoji(e) !== e)));
  check('emoji sizes offered are within the valid range', T.EMOJI_SIZES.every((n) => T.validStyle('tlEmoji', { size: n }).size === n));
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
