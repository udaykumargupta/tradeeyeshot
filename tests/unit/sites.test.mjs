// Unit tests for src/sites.js: which pages of each supported site show which instrument. Run: node sites.test.mjs
const EXT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
globalThis.TL = {};
await import(`${EXT}/src/sites.js`);
const TL = globalThis.TL;
const results = [];
const check = (name, ok, got) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  — ' + JSON.stringify(got)}`); };
const H1 = TL.SITES[0].hosts[0];
const H2 = TL.SITES[1].hosts[0];
const parse = (host, path, title = '') => { const s = TL.siteFor(host); const p = s ? s.parse(path, title) : null; return p ? `${s.id}|${p.market}|${p.base.toUpperCase()}|${p.quote.toUpperCase()}${p.fromTitle ? '|title' : ''}` : null; };
const cases = [
  // site1
  [H1, '/pro/futures-perpetual/SOLINR', '', 'site1|perp|SOL|INR'],
  [H1, '/pro/futures-perpetual/1000PEPEINR', '', 'site1|perp|1000PEPE|INR'],
  [H1, '/pro/futures-perpetual/', 'SOL/USDT Futures | 94.98', 'site1|perp|SOL|USDT|title'],
  [H1, '/pro/btc-inr/csx', '', 'site1|spot|BTC|INR'],
  [H1, '/pro/portfolio', '', null],
  ['www.' + H1, '/pro/eth-usdt', '', 'site1|spot|ETH|USDT'],
  // site2
  [H2, '/futures/B-BTC_USDT', '', 'site2|perp|BTC|USDT'],
  [H2, '/futures/B-1000PEPE_USDT', '', 'site2|perp|1000PEPE|USDT'],
  [H2, '/futures/b-eth_usdt', '', 'site2|perp|ETH|USDT'],
  [H2, '/futures', '44,751.8 | B-BTC_USDT Perpetual | Futures Trading', 'site2|perp|BTC|USDT|title'],
  [H2, '/futures', 'Futures Trading', null],
  [H2, '/trade/BTCINR', '', 'site2|spot|BTC|INR'],
  [H2, '/trade/ETHUSDT', '', 'site2|spot|ETH|USDT'],
  [H2, '/trade/SOLBTC', '', 'site2|spot|SOL|BTC'],
  [H2, '/trade/USDTINR', '', 'site2|spot|USDT|INR'],
  [H2, '/trade/WBTCINR', '', 'site2|spot|WBTC|INR'],
  [H2, '/trade', '', null],
  [H2, '/trade/BTCINR/extra', '', null],
  [H2, '/', '', null],
  [H2, '/options/BTC', '', null],
  ['example.com', '/futures/B-BTC_USDT', '', null],
  ['not' + H2, '/futures/B-BTC_USDT', '', null],
];
for (const [h, p, t, want] of cases) check(`${h}${p}${t ? ' (title)' : ''} → ${want}`, parse(h, p, t) === want, parse(h, p, t));
const s1 = TL.siteFor(H1), s2 = TL.siteFor(H2);
check('site1: its chart container, its chart shares the interval, themed', s1.chartContainer === 'chart_container' && s1.sharedInterval === true && s1.themePaths.test('/pro/futures-perpetual/SOLINR'));
check('site2: its chart container, its own chart frame, no shared interval, no theme', s2.chartContainer === 'tv_chart_container' && s2.chartFrame.test(`https://charts.${H2}/?tv=v32`) && s2.sharedInterval === false && !s2.themePaths);
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exitCode = results.every(Boolean) ? 0 : 1;
