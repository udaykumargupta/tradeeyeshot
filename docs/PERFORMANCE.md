# Performance, load and scalability

Measured with `tests/perf/stress.mjs` (Chrome for Testing, headless, the real extension, MacBook, India,
28 Nov 2026). The test wraps the page's WebSocket before the extension's scripts run: real messages are
timed on their way in, and synthetic ones are fed to the very same handler, so everything after the network
(parsing, the feed, the chart, indicators, drawing) is what runs for real data. Numbers are after the fixes
listed at the end.

```
cd tests/perf && node stress.mjs                    # all sections (~35 min)
cd tests/perf && node stress.mjs live chart scale   # some of them; TL_QUICK=1 for shorter phases
```

Results are written to `$TMPDIR/tradeeyeshot-tests/e2e/out/stress-results.json`.

## Live lag (real market data, BTCUSDT perpetual)

| Chart | Page load | Messages/s | Arrival lag p50 / p95 / p99 | Processing p50 / p99 | On screen p50 / p99 | Frame rate |
|---|---|---|---|---|---|---|
| 1-minute candles | 0.34 s | 9.6 | 64 / 67 / 73 ms | 0.1 / 0.4 ms | 1 / 17 ms | 60 |
| 1-second candles | 0.31 s | 11.3 | 64 / 122 / 291 ms | 0.1 / 0.3 ms | 4 / 17 ms | 60 |

*Arrival lag* is when the message reached the browser, against the server's timestamp (clock offset measured).
It is the network and the server's push delay; the extension's own part (processing + next frame) is under
20 ms at p99.

## Stress: synthetic data far faster than real markets

Each phase 12 s; *ok* = the chart ended on exactly the last price sent and every new candle was added.

| Load | Messages/s | Frame rate | Worst 1 s | Cost per message | ok |
|---|---|---|---|---|---|
| forming candle updated | 10 → 2,000 | 60 | 59 | 0.02–0.2 ms | yes |
| a new candle every message | 10 → 500 | 60 | 59 | 0.02–0.2 ms | yes |
| 1 s candles from trade bursts | 20 → 1,000 (10–20 trades each) | 60 | 59 | 0.02–0.2 ms | yes |
| same, with 10 indicators | 100 → 2,000 | 60 | 59 | 0.01–0.1 ms | yes |
| a new candle every message, 10 indicators | 500 | 60 | 59 | 0.02 ms | yes |
| depth chart: order book deltas (20–50 levels each) | 10 → 2,000 | 60 | — | 0.01–0.1 ms | book exact |

The chart library already paints once per frame however many updates arrive, so bursts cost almost nothing.

## Long histories (realistic rate: 10 updates/s, 10 indicators)

Every update makes the chart library recompute each indicator over the whole series, so cost grows with the
series.

| Candles | Before the fix | After |
|---|---|---|
| 2,000 | 60 fps, main thread 15 % busy | same |
| 10,000 | 60 fps, 25 % | same |
| 30,000 | 50 fps, 50 % | 57 fps, 14 % |
| 86,000 (a 1 s chart left open for a day) | 8 fps, 96 %, 440 MB | 53 fps, 16 % (and never reached at the live edge) |

Fixes: updates to big series are batched (≤ 10k candles: every update; 20k: every 200 ms; 40k: 500 ms; more:
1 s — no candle is dropped, only intermediate updates of the same candle are merged), and a series past 15,000
candles reloads to its newest candles while the user is at the live edge (a 1 s chart gets there after ~4 h).

## The trading page (content scripts share its main thread)

| | Main thread busy | Style recalculation |
|---|---|---|
| site's real order-book activity, Pro theme off / on | 21.5 % / 23.6 % | 0.2 % / 0.9 % |
| order book rewritten 200–2,000 times a second (synthetic), theme off / on | 29–31 % / 63 % | 2 % / 40 % |

Under real activity the Pro theme costs ~2 % of the page's main thread. Only at synthetic churn far above what
the site produces does the page's style recalculation for the theme's selectors become significant; the
theme's own updates are capped at 10 a second.

## Tabs and CPU (whole browser)

| Tabs | Extension | CPU |
|---|---|---|
| 1 | off | 30.6 % |
| 1 | on | 35.6 % |
| 3 | on | 34.3 % |
| 6 | on | 39.6 % |

Most of it is the trading site itself. Background tabs barely add anything.

## Outages

- 40 s outage across a 1-minute candle boundary: back 5.6 s after the network returned (on a real Wi-Fi /
  sleep reconnect the browser's *online* event reconnects at once); all four candles around it equal the
  server's, including the one that closed during the outage.
- Same outage on a 1 s chart: the chart reloads the missed seconds from the server instead of keeping flat
  filler.

## Memory

12 minutes live on a 1 s chart with 10 indicators: 3.6 → 5.7 MB, from the candles accumulating (3,600 an
hour on a 1 s chart). The live-edge reload at 15,000 candles bounds it.

## Does it need a backend?

No. Every user's browser reads the public market API directly, so the load spreads over the users' own IP
addresses and grows with them; there is no shared server to scale. Per open chart: one WebSocket (plus one while
the Depth view is shown), a few REST requests when it loads, and almost none afterwards (the Overview panel
polls every 5 s only while it is shown). The API's limits are per IP: 600 REST requests per 5 s, 500 new
WebSocket connections per 5 minutes, 1,000 public connections. So the only ceiling is users sharing one public
IP (an office, carrier-grade NAT): roughly 1,000 open charts on one IP.

A backend relaying the data would put every user behind the server's few IPs (hitting those same limits much
sooner), cost bandwidth (≈ 5–20 KB/s per open chart), add a hop of latency and a single point of failure, and
make the project a redistributor of the market data. Client-only is the scalable design here.

## Fixes made from these measurements

- Live updates to big series batched; series past 15,000 candles reload at the live edge (`src/kline.js`).
- After a reconnect across a candle boundary, the candles since the last one shown are read from the server and
  applied in order, with the stream's own candles held until then (`src/feed.js`); a longer gap, or a 1 s / mark
  chart that missed more than two bars, reloads the series.
- The stream reconnects as soon as the browser is back online; backoff capped at 10 s (`src/market.js`).
- Pro theme order-book updates capped at 10 a second (`src/look-book.js`).
