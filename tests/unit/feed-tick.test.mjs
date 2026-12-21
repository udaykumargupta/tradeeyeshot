// Unit tests for the live last price in kline mode (src/feed.js): between the kline stream's pushes (about
// one a second) the ticker's last price (about ten a second) moves the bar being built. Run: node feed-tick.test.mjs
const EXT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const results = [];
const check = (name, ok, ev) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ev !== undefined ? '  — ' + JSON.stringify(ev).slice(0, 260) : ''}`); };

// A fake WebSocket: the test opens it and hands it messages.
const sockets = [];
globalThis.WebSocket = class {
  static OPEN = 1;
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
  send(s) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; }
};
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ retCode: 0, retMsg: 'OK', result: { list: [] } }) });
const { createFeed } = await import(`${EXT}/src/feed.js`);
const { periodStart } = await import(`${EXT}/src/market.js`);

const feed = createFeed();
const socketFor = (cat) => sockets.find((s) => s.url.endsWith(`/v5/public/${cat}`));
const open = (ws) => { ws.readyState = 1; ws.onopen(); };
const send = (ws, msg) => ws.onmessage({ data: JSON.stringify(msg) });

const M30 = 30 * 60e3;
const T = periodStart(Date.now(), '30'); // the bar being built
const got = [];
const id = feed.subscribe({ category: 'linear', symbol: 'BTCUSDT', resolution: '30' }, (b) => got.push(b));
const ws = socketFor('linear');
open(ws);
const topics = ws.sent.flatMap((m) => (m.op === 'subscribe' ? m.args : []));
check('a 30m last-price subscription holds the kline and the ticker topic', topics.includes('kline.30.BTCUSDT') && topics.includes('tickers.BTCUSDT'), topics);

const kline = (o, ts, extra = {}) => ({ topic: 'kline.30.BTCUSDT', type: 'snapshot', ts, data: [Object.assign({ start: T, end: T + M30 - 1, interval: '30', open: '100', high: '102', low: '99', close: '101', volume: '5', turnover: '500', confirm: false, timestamp: ts }, o, extra)] });
const tick = (ts, data) => ({ topic: 'tickers.BTCUSDT', type: 'delta', ts, data: Object.assign({ symbol: 'BTCUSDT' }, data) });

send(ws, tick(T + 500, { lastPrice: '101.5' }));
check('a ticker before any kline push: nothing (no bar to move yet)', got.length === 0, got);

send(ws, kline({}, T + 1000));
check('kline push: the bar as sent', got.length === 1 && got[0].close === 101 && got[0].volume === 5, got[0]);

send(ws, tick(T + 1100, { lastPrice: '101.4' }));
let b = got[got.length - 1];
check('ticker last price → new close, open/high/low/volume kept', got.length === 2 && b.close === 101.4 && b.open === 100 && b.high === 102 && b.low === 99 && b.volume === 5, b);

send(ws, tick(T + 1200, { lastPrice: '102.6' }));
b = got[got.length - 1];
check('a price above the high raises the high', b.close === 102.6 && b.high === 102.6, b);

send(ws, tick(T + 1300, { lastPrice: '98.2' }));
b = got[got.length - 1];
check('a price below the low lowers the low (the high it reached stays)', b.close === 98.2 && b.low === 98.2 && b.high === 102.6, b);

let n = got.length;
send(ws, tick(T + 1250, { lastPrice: '150' }));
check('an older ticker than the last one applied is ignored', got.length === n);

send(ws, tick(T + 1400, { markPrice: '98.9' }));
check('a ticker without lastPrice (only mark) does not touch the bar', got.length === n);

send(ws, tick(T + 1500, { lastPrice: '98.2' }));
check('the same price again: no new push', got.length === n);

send(ws, kline({ close: '100.5', high: '102.6', low: '98.2', volume: '6' }, T + 1450));
b = got[got.length - 1];
check('a kline push older than the newest ticker keeps the ticker\'s price (no step back), takes its volume', b.close === 98.2 && b.volume === 6 && b.low === 98.2, b);

send(ws, kline({ close: '97.9', high: '102.6', low: '97.9', volume: '7' }, T + 1600));
b = got[got.length - 1];
check('a newer kline push wins', b.close === 97.9 && b.low === 97.9 && b.volume === 7, b);

n = got.length;
send(ws, tick(T + M30 + 50, { lastPrice: '96' }));
check('a ticker in the next period waits for the kline stream (no bar invented)', got.length === n && got[got.length - 1].time === T);

// a push that closes the bar (confirm) is final, even if older than the newest ticker
const fresh = [];
const id2 = feed.subscribe({ category: 'linear', symbol: 'ETHUSDT', resolution: '30' }, (x) => fresh.push(x));
const ek = (o, ts, extra = {}) => ({ topic: 'kline.30.ETHUSDT', type: 'snapshot', ts, data: [Object.assign({ start: T, end: T + M30 - 1, interval: '30', open: '10', high: '11', low: '9', close: '10', volume: '1', turnover: '10', confirm: false, timestamp: ts }, o, extra)] });
send(ws, ek({}, T + 1000));
send(ws, { topic: 'tickers.ETHUSDT', type: 'delta', ts: T + 2000, data: { symbol: 'ETHUSDT', lastPrice: '10.7' } });
send(ws, ek({ close: '10.2', confirm: true }, T + 1900));
check('a confirmed (closing) kline push is taken as sent', fresh[fresh.length - 1].close === 10.2, fresh[fresh.length - 1]);
check('one symbol\'s ticker does not move another symbol\'s bar', got.every((x) => x.close < 10 || x.close > 90));

// after the stream closed the bar (confirm), a late ticker of that period leaves its final close alone
let nE = fresh.length;
send(ws, { topic: 'tickers.ETHUSDT', type: 'delta', ts: T + 2100, data: { symbol: 'ETHUSDT', lastPrice: '10.9' } });
check('a late ticker after the closing kline push does not rewrite the final close', fresh.length === nE && fresh[fresh.length - 1].close === 10.2, fresh[fresh.length - 1]);

// a ticker sent before the newest kline push (it can arrive later: another topic) does not step the close back
const sol = [];
const id3 = feed.subscribe({ category: 'linear', symbol: 'SOLUSDT', resolution: '30' }, (x) => sol.push(x));
const sk = (o, ts) => ({ topic: 'kline.30.SOLUSDT', type: 'snapshot', ts, data: [Object.assign({ start: T, end: T + M30 - 1, interval: '30', open: '100', high: '102', low: '99', close: '101', volume: '5', turnover: '500', confirm: false, timestamp: ts }, o)] });
send(ws, sk({}, T + 2000));
const nS = sol.length;
send(ws, { topic: 'tickers.SOLUSDT', type: 'delta', ts: T + 1500, data: { symbol: 'SOLUSDT', lastPrice: '100.2' } });
check('a ticker older than the newest kline push is ignored', sol.length === nS && sol[sol.length - 1].close === 101, sol[sol.length - 1]);
send(ws, { topic: 'tickers.SOLUSDT', type: 'delta', ts: T + 2500, data: { symbol: 'SOLUSDT', lastPrice: '101.3' } });
check('… a newer one still moves it', sol[sol.length - 1].close === 101.3, sol[sol.length - 1]);
feed.unsubscribe(id3);

// spot: the ticker is a snapshot with lastPrice
const spot = [];
feed.subscribe({ category: 'spot', symbol: 'BTCUSDT', resolution: '30' }, (x) => spot.push(x));
const sws = socketFor('spot');
open(sws);
send(sws, { topic: 'kline.30.BTCUSDT', type: 'snapshot', ts: T + 1000, data: [{ start: T, end: T + M30 - 1, interval: '30', open: '100', high: '101', low: '99', close: '100', volume: '2', turnover: '200', confirm: false, timestamp: T + 1000 }] });
send(sws, { topic: 'tickers.BTCUSDT', type: 'snapshot', ts: T + 1100, data: { symbol: 'BTCUSDT', lastPrice: '100.3', highPrice24h: '110' } });
check('spot: the ticker snapshot moves the bar too', spot.length === 2 && spot[1].close === 100.3, spot);

// unsubscribing the last kline subscription of a symbol drops its ticker topic
feed.unsubscribe(id);
const unsub = ws.sent.flatMap((m) => (m.op === 'unsubscribe' ? m.args : []));
check('unsubscribe drops both topics', unsub.includes('kline.30.BTCUSDT') && unsub.includes('tickers.BTCUSDT'), unsub);
feed.unsubscribe(id2);
feed.dispose();

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exitCode = results.every(Boolean) ? 0 : 1;
