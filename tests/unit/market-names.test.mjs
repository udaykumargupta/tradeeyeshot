// Unit tests for src/market.js candidateBases: the market names tried for a site's coin. Run: node market-names.test.mjs
const EXT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
globalThis.TL = {};
await import(`${EXT}/src/defaults.js`);
const { candidateBases } = await import(`${EXT}/src/market.js`);
const results = [];
const check = (name, ok, got) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  — ' + JSON.stringify(got)}`); };
const has = (b, want) => { const c = candidateBases(b); return { ok: c.includes(want), c }; };
for (const [b, want, why] of [
  ['BTC', 'BTC', 'the coin itself first'],
  ['PEPE', '1000PEPE', 'a multiplier prefixed'],
  ['SHIB', 'SHIB1000', 'a multiplier suffixed'],
  ['1000PEPE', 'PEPE', 'a prefixed multiplier stripped'],
  ['1000SHIB', 'SHIB1000', 'a prefixed multiplier written the other way round'],
  ['SHIB1000', '1000SHIB', 'a suffixed multiplier written the other way round'],
  ['1000SATS', '10000SATS', 'another multiplier of the stripped coin'],
  ['1MBABYDOGE', '1000000BABYDOGE', '1M (a million) as the number'],
  ['1MBABYDOGE', 'BABYDOGE', '1M stripped'],
]) { const r = has(b, want); check(`${b} → tries ${want} (${why})`, r.ok, r.c); }
check('the coin itself is always tried first', candidateBases('1MBABYDOGE')[0] === '1MBABYDOGE' && candidateBases('ETH')[0] === 'ETH');
check('1MBABYDOGE: the million (1000000BABYDOGE) is tried before the coin on its own', candidateBases('1MBABYDOGE').indexOf('1000000BABYDOGE') < candidateBases('1MBABYDOGE').indexOf('BABYDOGE'));
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
if (results.some((r) => !r)) process.exitCode = 1;
