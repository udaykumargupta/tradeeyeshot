# Chrome Web Store submission — TradeEyeShot

Everything the developer dashboard asks for, ready to paste. The upload is built with `sh tools/package.sh`
(from the committed files) → `dist/tradeeyeshot-<version>.zip`.

## Store listing tab

**Name:** TradeEyeShot

**Summary** (from the manifest, ≤ 132 characters):
TradeEyeShot: a pro chart with drawing tools, a depth view and a pro theme for crypto trading pages.

**Category:** Tools  **Language:** English

**Description:**

> TradeEyeShot puts a full trading chart on supported crypto trading pages, and can give the page a clean dark
> "Pro" theme.
>
> PRO CHART
> • Candles, hollow candles, bars, line, area, baseline and Heikin Ashi, from 1-second to monthly bars
> • 40+ indicators (MA, EMA, Bollinger, MACD, RSI, VWAP, Supertrend, Ichimoku and more), each adjustable
> • Custom formulas, e.g. ema(close, 50) − ema(close, 200)
> • 60+ drawing tools: trend lines, Fibonacci, Gann, patterns, positions with risk/reward, shapes, text and emoji
> • Templates, bar replay, "go to date", screenshots, fullscreen
> • Mark-price line, a live countdown to the bar close, and price labels that never overlap
> • Your drawings, indicators and layout are saved per symbol
>
> VIEWS
> • Standard: a simple chart — one interval row, last or mark price, area or candles, change and range in the legend, high / low marks, volume in coin and USDT with its MA20
> • TradeView: the Pro chart
> • Depth: a live depth chart of the order book, with running totals on hover
> • Overview and Data tabs: contract details, funding rates, open interest and long/short ratio
> • Feed tab: a link to the market's own social feed
>
> PRO THEME
> • A dark trading theme for the whole page, with an order book that shows running totals, two-tone depth
>   bars, the mark price, hover sums and a side-by-side view
> • Only styling: every feature of the site keeps working; one switch turns it off
>
> FAST AND LIGHT
> • Live data straight from a public market data API, on screen within milliseconds
> • Stays at 60 fps even during bursts of thousands of updates a second
>
> PRIVATE
> • No account, no sign-in, no analytics. Nothing is collected or sent anywhere.
> • Never reads your balances, orders or account, and never places trades.
>
> TradeEyeShot is an independent, unofficial project, not affiliated with any exchange or trading site. Chart
> prices come from a public market data source and can differ slightly from the trading site's own prices.
> Not financial advice.

**Graphics** (in `store/images/`, made by `node tools/store-shots.mjs`):
- Store icon: `icons/icon128.png` (128 × 128)
- Screenshots (1280 × 800): `screenshot-1-chart.png` … `screenshot-5-data.png`
- Small promo tile (440 × 280): `promo-small-440x280.png`
- Marquee (1400 × 560, optional): `promo-marquee-1400x560.png`

## Privacy tab

**Single purpose:**
Improves the charts and readability of crypto trading web pages: it lays a full-featured trading chart (with a
depth view) over a supported trading page's own chart, and can restyle that page in a dark theme.

**Permission justifications:**

| Permission | Justification |
|---|---|
| `storage` | Saves the user's settings, their chart drawings, indicators and layout per symbol, and a cached list of tradable instruments, in the browser. |
| `activeTab` | Lets the popup see the current tab's address when it is opened, to show whether the page is supported or needs a reload. |
| Host permission: market data API | Reads public market data (candles, instruments, tickers, funding) for the chart. No user data is sent. |
| Content script on the trading site | Reads the trading pair from the page address, lays the extension's chart over the page's chart, and applies the optional theme. It never reads account data and never clicks or trades. |

**Remote code:** No. All JavaScript is bundled in the package, and every chart is drawn by the extension itself (no
third-party widget or page is loaded).

**Data usage:** collects none of the listed data types. Certify all three statements (not sold or transferred,
not used for unrelated purposes, not used for creditworthiness).

**Privacy policy URL:** a public copy of `store/PRIVACY.md` (see the checklist below).

## Distribution tab

**Visibility:** start with **Private** (trusted testers by email) or **Unlisted** (anyone with the link).
**Regions:** all, or the ones you want.

## Notes for the reviewer (private to Google)

> No account or login is needed. Open a futures page of either supported site, e.g. the BTC perpetual page, and
> the TradeEyeShot chart covers the page's chart (tabs Chart / Overview / Data / Feed; views Standard / TradeView /
> Depth on the right). The popup (toolbar icon) has the settings and a status card. On the first site the page
> theme also applies and can be turned off in the popup. The extension only reads public market data and never
> touches the user's account.

Add the exact test page addresses of both supported sites here when you submit (the sites in `src/sites.js`: a
futures page and a spot page of each); the reviewer needs them to see the extension working.

## Checklist (you do these)

1. Register a Chrome Web Store developer account with your **personal** Google account (one-time US$5 fee,
   identity verification, 2-step verification on).
2. Set the publisher name and a **personal** contact email, and verify the email.
3. Publish `store/PRIVACY.md` at a public address (e.g. a public GitHub gist, a GitHub Pages site of a small
   public repo, or Google Sites) and paste the URL in the Privacy tab.
4. `sh tools/package.sh` → upload `dist/tradeeyeshot-<version>.zip`.
5. Fill the tabs from this file, upload the images, choose Private or Unlisted, and submit for review.
6. Later updates: raise `version` in `manifest.json`, commit, package, upload.
