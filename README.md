# TradeEyeShot

A Chrome extension for crypto trading sites. It lays a full-featured chart over a trading page's own chart (the same
asset, on public market data) and can restyle the page and its order book in a clean dark "Pro" theme. Turn it off and
the page is exactly as it was, with no reload.

- Works on futures and spot pages and follows symbol changes as you click around, without a reload.
- Three chart types:
  - **Pro (default)**: a full trading chart with a tabs row (Chart, Overview, Data, Feed), interval bar and toolbar,
    drawing tools, indicators, custom formulas, templates, bar replay, a Volume pane and an orange mark-price line, on
    live public market data. Its Chart tab also has **Standard / TradeView / Depth** views. Your drawings, indicators
    and scale mode are saved per symbol.
  - **Advanced**: an embedded widget chart of the same market.
  - **Native (LTP + mark price)**: a light built-in chart: last-traded-price candles, volume and an orange mark-price
    line (perpetuals), updated live.
- **Pro theme (default on)**: the trading page takes the theme's colours, font and panel style, and its order book gets
  a Total column, two-tone depth bars, the mark price, hover sums and a side-by-side view. See [Pro theme](#pro-theme).
- The site's own chart keeps running underneath. The extension only lays a panel over it, and it never clicks, trades
  or touches your account.

Supported sites are listed in `src/sites.js` (and in `manifest.json`, which tells Chrome where to run). Adding a site
means adding an entry there.

## Install (unpacked)

1. Get this folder onto your machine (the folder that contains `manifest.json`).
2. Open `chrome://extensions` and switch on **Developer mode** (top right).
3. Click **Load unpacked** and select the folder.
4. Optional: pin the extension from the puzzle-piece menu so its popup is one click away.
5. Open a futures or spot page of a supported site. **Tabs that were already open need one reload.**

To update it later, replace the files, click the reload icon on the extension's card in `chrome://extensions`, then
reload your trading tabs.

## Usage

### Popup (toolbar icon)

| Control | What it does |
|---|---|
| Master switch (top right) | Turns the whole extension on or off. Off greys out the other settings and restores every chart. |
| Status card | Shows the active tab's pair, e.g. `SOL perpetual → SOLUSDT`, any note, and what is happening. If you hid the Pro chart or no market was found, a **Show Pro chart** button brings it back or retries the lookup. |
| Pro / Advanced / Native | Picks the chart type. Switching applies at once, without a reload. |
| Interval | Sets the candle interval. In Pro mode it lists every interval (1s to 1M) and stays in step with the chart's own interval bar. In Advanced mode it is only the starting interval (changes made in the widget's own toolbar are not saved). In Native mode it is the chart's interval (1m to 1W). Pro mode and the other two remember their own interval. |
| Theme | Dark or light chart. |
| Spot pages show | The **spot market** (default) or the **perpetual** on spot pages. |
| Mark-price line (perpetuals) | Draws the orange mark-price line on perpetuals in the Pro and Native charts. In Pro mode it is the same switch as the chart's **Display settings → Mark Price**. The widget chart ignores it. |
| Pro theme for the whole page | Restyles the trading page in the theme's colours, font and panel style, and lays out the futures order book in the theme's style. Off brings the site's own look back at once, without a reload. The master switch turns it off too. |

Every change saves immediately, syncs through your Chrome profile and applies to open charts live.

### On the chart: Pro mode

- **Tabs row**: **Chart**, **Overview**, **Data** and **Feed**. The tab you pick stays selected while you move between
  pairs, until you reload the page. **Original** (right) hides the Pro chart for this pair and shows the site's chart
  until you reload the page. A small **Show Pro chart** pill then appears at the chart's top right. Click it (or the
  popup button) to switch back.
- **Standard | TradeView | Depth** (right of the tabs, on the Chart tab; the chosen one is orange and is remembered):
  - **Standard**: the embedded widget chart of the same market, with the widget's own tools. Once opened it stays
    loaded, so switching back and forth is instant.
  - **TradeView** (the default): the Pro chart described below.
  - **Depth**: the depth chart of the market's order book (200 levels a side, live from the public stream): bids left
    of the mid price, asks right, each as its running total stepped at every price, the mid price at the top, sizes on
    the right and prices along the bottom. Hovering shows the price and the running totals in the coin and in USDT
    there. It streams only while shown.
- **Chart**:
  - **Interval bar**: `1s 1m 5m 15m 30m 1h 4h 1d 1w 1M`; the **▾** menu lists every interval (also 3m, 2h, 6h, 12h)
    and its **Edit** button pins or unpins them. 1-second bars exist for perpetuals' last traded price only, for about
    the last 24 hours (the data source's limit), so 1s is greyed out on spot and on the mark price.
  - Tools: **Indicators** (a searchable dialog, see below), **Display settings** (Mark Price line on/off), **Chart
    type** (Candles, Hollow candles, Bars, Line, Area, Baseline, Heikin Ashi), **Custom formula** (fx), **Chart
    settings** (the hexagon), then **Templates** and **Bar replay**, and **Last Traded Price ▾** (perpetuals: switch
    the main series to the mark price, shown as `.MSOLUSDT`). On the right: **Screenshot** (saves a PNG of the chart
    with its legend) and **Fullscreen**.
  - **Indicators dialog**: a search box (focused; matches short and full names, also word parts and letters in
    order: `stoch`, `super trend`, `bb`), categories **All**, **Trend (main pane)**, **Oscillators**, **Volume**,
    **Volatility**, **Custom formulas** (a link to the formula dialog) and **Favourites** (the ☆ of each row; saved
    with the chart settings). ↑ / ↓ move, Enter adds, Esc closes; a ✓ marks the ones on the chart. Clicking a row adds
    it (again: several of one indicator, e.g. MA 20 and MA 200, can be on the chart; up to 20). There are the chart
    library's built-ins (MA, EMA, SMA, BOLL, SAR, BBI, AVP on the price pane; MACD, RSI, KDJ, VOL, OBV, CCI, DMI, BIAS,
    BRAR, CR, PSY, DMA, TRIX, VR, WR, MTM, EMV, ROC, PVT, AO in their own panes) and the extension's own
    (`src/indicators.js`): **VWAP** (anchored to the UTC day, with ±σ bands), **Supertrend**, **Ichimoku Cloud** (with
    its cloud; leading spans end at the last bar), **Donchian** and **Keltner Channels**, **WMA**, **HMA**, **VWMA**
    and **Pivot Points Standard** (from the previous UTC day's high / low / close, drawn as steps; they don't stretch
    the price scale) on the price pane, and **ATR**, **Stochastic**, **Stochastic RSI**, **MFI**, **Aroon** and
    **Chaikin Money Flow** in their own panes. They work on every interval and on Heikin Ashi bars (pivots need a
    complete previous day in the loaded bars, so 1-second charts show none).
  - **Indicator settings**: hover an indicator's legend row for **eye** (hide / show: the row stays, dimmed),
    **settings**, **⋯** (move a price-pane indicator to a pane of its own and back) and **×**; clicking the row's name
    or parameters opens the settings on **Inputs**: its parameters by name (MA's lengths — with *Add a line* /
    *Remove the last line* —, BOLL's length and standard deviation, MACD's fast / slow / signal…), checked as you type
    and applied at once. **Style** has each line's colour, width and visibility (bars and points: visibility) and the
    precision. **Reset to defaults** restores both. All of it is saved per symbol with the layout and in templates.
    The main series' row has an eye too (hides the candles, keeping the scale) and a gear (chart settings).
  - **Baseline** chart type: the line of closes, green and filled above the base level, red below it. The base level
    is a share of the visible price range (50 % by default, so it moves as you scroll and zoom), set in Chart settings
    → Symbol.
  - **Custom formula**: plot your own series, e.g. `close - open`, `(high + low) / 2`, `sma(close, 20)` or
    `ema(close, 50) - ema(close, 200)`. Variables `open high low close volume`; `+ - * / ^`, parentheses and unary
    minus; functions `sma ema wma rsi stdev highest lowest` (series, period), `ref(x, n)` (n bars ago), `abs log sqrt
    min max`. Pick a name, a colour and the price pane or a new pane. Mistakes are explained as you type ("Unknown name
    "clsoe""). Formulas are evaluated by the extension's own small parser (`src/formula.js`), never as code. Up to 10
    per chart; they show in the legend (with ×) and are saved per symbol and in templates.
  - **Chart settings** (also the hexagon in the price-axis corner): tabs **Symbol** (chart type, candle body / border /
    wick colours, line colour, price source, mark-price line), **Status line** (which legend items show), **Scales**
    (regular / percent / log, invert, last-price line, the labels on the scales — the same switches as the price-axis
    menu — and the timezone: UTC by default, also this computer's zone and a few common ones; it moves the time axis,
    crosshair and clock) and **Canvas** (background, grid lines and colour, crosshair style). Changes apply at once;
    **Reset to defaults** restores the theme's defaults. They are saved with your Chrome profile
    (`chrome.storage.sync`) and apply to every symbol.
  - **Templates**: **Save template…** stores the current indicators (with their parameters), formulas, chart type,
    price source, mark-price line, scale mode and chart settings under a name; your templates can be applied, renamed
    or deleted from the same menu, next to four starters (Default, Trend, Momentum, Bollinger). Up to 50, shared by
    every symbol.
  - **Bar replay**: click the replay button, then a bar on the chart (or *First visible*, *1D ago*, *1W ago*). The chart
    hides the later bars; the floating bar plays them back (play/pause, step, speed 0.5× / 1× / 3× / 10× bars per
    second), with indicators, formulas and the legend following. Live updates pause meanwhile; *Jump to real-time* or
    × leaves replay and the chart is live again. Replay uses the bars already loaded; changing the interval or price
    source ends it.
  - **Go to**: the calendar button in the bottom bar (or **Alt+G**, ⌥G) asks for a **Date** (and time), or a **Custom
    range** From–To, in the chart's timezone (Chart settings → Scales). The chart keeps its interval: a date is centred
    on the bar in effect then; a range is zoomed to fill the chart (when it is too wide even at the narrowest bars, its
    To end is kept and a note says so). A date in the future goes to now; one before the symbol's history goes to its
    first bar. Older dates load a window of bars around them, without the live price line or countdown: it fills in
    toward now as you scroll right, and live updates resume once it gets there, or at once with the floating **Scroll
    to the latest bar** button (bottom right of the chart, shown whenever the last bar is out of view). 1-second bars
    go back 24 hours only. Nothing of it is saved.
  - **Legend**: `SOLUSDT Perpetual · 30 O… H… L… C… change (%)` (spot: `BTCUSDT · 30`), the mark price
    `.MSOLUSDT ‹value›`, one row per added indicator (hover it for its buttons, see *Indicator settings*) and
    `Volume SMA 9` in the volume pane. It follows the crosshair (off the chart: the last bar, or after a Go to into the
    past the last bar in view).
  - **Price axis**: labels for the last price (with the **time left until the bar closes** as a second line: `45`,
    `04:59`, `03:59:59` or `3d 04h` — on the data source's clock, at its UTC bar boundaries, weekly bars Monday 00:00
    and monthly bars the 1st; not on 1-second bars, in replay or while the last bar is not the live one), the mark
    price (outlined), each indicator line's last value in its colour (also in the volume and indicator panes) and the
    selected drawing's prices. They never overlap: they are sorted by price and pushed apart, the last price keeping its
    place; the crosshair's label is always on top. `SOLUSDT Perpetual` sits left of the axis on the last-price line.
    **Drag** the price axis up / down to scale it (this turns **auto** off) and the time axis left / right to zoom;
    **double-click** the price axis to auto-scale again and the time axis to reset the bar spacing at the latest bar
    (reloading it when a past date is shown); **Alt+R** (⌥R) resets both. **Right-click** the price axis for reset,
    auto, regular / percent / logarithmic, invert scale and the **Labels** switches (last price, mark price, indicator
    values, symbol name tag, countdown); right-click the time axis for reset and the drawing time labels switch. A
    selected drawing's time labels on the time axis are pushed apart too, and one under the crosshair's time label is
    hidden.
  - **Drawing tools** (left, in groups): the button shows the group's last-used tool; its **▸** (or a long press) opens
    the group with names, shortcuts and a ☆ to add a tool to the floating **favourites** bar.
    - **Cursors**: cross, dot, arrow, eraser (click a drawing to delete it).
    - **Lines**: trend line, ray, info line (Δprice, %, bars, time, angle), extended line, trend angle, horizontal
      line / ray, vertical line, cross line, parallel channel, regression trend (±2σ), flat top/bottom, disjoint
      channel, pitchfork.
    - **Fibonacci & Gann**: fib retracement (0 … 2.618 with coloured bands and price labels), trend-based fib
      extension, fib channel, fib time zone, fib speed resistance fan, fib circles, Gann box, Gann fan.
    - **Patterns**: XABCD (AB/XA, BC/AB, CD/BC and AD/XA ratios) and ABCD (with ratios), triangle, head and shoulders,
      three drives, Elliott impulse (12345) and correction (ABC), cyclic lines, time cycles.
    - **Forecasting & measure**: long / short position (entry, target and stop are draggable and stay on their sides;
      shows target / stop with % and ticks of the market's tick size, R:R, and what became of it since its entry bar:
      not opened yet, open P&L at the last price, or closed P&L at the target or stop price reached first), date
      range, price range, date & price range.
    - **Shapes**: brush, highlighter, rectangle, rotated rectangle, circle, ellipse, triangle, path and polyline (click
      points, double-click / Enter to finish), arc, curve, arrow, arrow marker, arrow up / down.
    - **Annotation**: text, anchored text (stays put on screen), note, price note, callout, comment, price label,
      signpost, flag mark — text is typed on the chart (multiline: Shift+Enter; Enter or a click elsewhere ends).
    - **Emojis**: the button shows the last emoji used; its **▸** opens a picker (recently used first, then smileys,
      gestures, symbols & arrows, objects — your system's emoji, no images). Pick one and click the chart: it is placed
      at that time and price and moves with the chart. Like any drawing it can be dragged, copied, locked, hidden,
      ordered, undone and is saved; its floating toolbar swaps the emoji and sets its size (16–96 px).
    - Below: **measure** (drag, or click two points: Δprice, %, bars, time; also Shift+click or Shift+drag on an empty
      spot of the chart; Esc or the next click removes it), **zoom in** (drag a box, or click two corners), **magnet**
      (weak / strong from its ▸), **stay in drawing mode**, **lock all**, **hide all** and **remove ▾** (drawings /
      indicators / all, plus the keyboard list).
  - **Working with drawings**: a drawing is selected when you finish it or click it — a floating toolbar (drag it by its
    grip) sets line colour and opacity, fill, line width 1–4, solid / dashed / dotted, text colour and size, and has
    settings (Style / Text / Coordinates — exact price and UTC time per point / Visibility per interval group), lock,
    clone, delete and more (front / back, hide). Right-click a drawing for its menu, or the chart for paste, remove /
    lock / hide all, show hidden drawings and reset the view. Shift draws trend lines at 0°, 45° or 90° (also while
    dragging an end). Up to 300 drawings per symbol; a freehand stroke keeps at most 500 points.
  - **Keyboard**: Alt+T trend line, Alt+H horizontal line, Alt+J horizontal ray, Alt+V vertical line, Alt+C cross line,
    Alt+F fib retracement, Alt+Shift+R rectangle, Alt+R reset the chart's scales, Alt+G go to a date; Ctrl/⌘+Z undo,
    Ctrl/⌘+Shift+Z or Ctrl+Y redo (create, move, edit, style, delete — kept in memory for the page; while placing a
    drawing, undo cancels it), Ctrl/⌘+C / V copy and paste, Delete / Backspace removes the selection, Esc cancels a
    drawing (and finishes a path) or deselects.
  - **Bottom bar**: `1D 5D 1M 3M 6M 1Y` (switches to the interval for that range and zooms to it), **Go to** (a date or
    a From–To range, Alt+G), the UTC clock, and `% log auto` (percent or log price scale; **auto** is on until you drag
    the price axis, and clicking it auto-scales again).
- **Overview**: contract details and live market numbers, refreshed every 5 s. Perpetuals show the settlement coin,
  tick size, order-size limits, max leverage, funding interval, the current funding rate with a countdown to the next
  funding, mark and index price, 24h high/low/volume/turnover, open interest and launch time. Spot shows base/quote,
  tick size, order limits and 24h statistics.
- **Data** (perpetuals): the last 50 funding rates, plus open interest and the long/short account ratio over the last 4
  hours (5-minute points). Hover a bar for its value.
- **Feed**: the market's social feed has no public API, so this tab links to the market's own page instead.

The interval, chart type, price source, pinned intervals, theme and mark-price switch are saved with your settings (the
popup shows the same values), and so are the chart settings. Drawings (with their style, text and visibility), added
indicators, formulas, the price-scale mode (and invert) and the drawing toolbar's magnet / stay / lock / hide state are
saved per symbol in the extension's own storage (the 60 most recently used symbols are kept, those with nothing on them
go first); templates and favourite tools are kept there too. Changes are saved also when you switch pairs or close the
tab right after making them. Two tabs on the same pair don't overwrite each other's drawings: each saves only its own
changes, and a tab shows the other's when it is idle. If a layout can't be saved (too large), the chart says so.

### On the chart: Advanced and Native modes

A thin header sits above the chart. From left to right it shows the symbol and *Perpetual* or *Spot* (with a note when
the mapping isn't 1:1, see below), **interval buttons** (Native mode only; the widget has its own), an
**Advanced | Native** toggle and an **Original** button, which works as in Pro mode.

## Pro theme

With **Pro theme** on (popup), supported pages are drawn in a dark trading theme: black gutters between #101014
panels, a #17181e header, #222227 inputs, white and grey text, an orange accent (#ff9c2e), green (#06c167) and red
(#f63649), and the Inter font. On the futures page the order book / recent trades switch becomes plain tabs with an
orange bar (named *Order Book* and *Recent Trades*), the Buy / Sell switch fills green or red, order types are plain
tabs, and the login and sign-up buttons become pill buttons. Labels are written in title case instead of capitals.

It is CSS only. Nothing on the page is clicked and no panel moves, so every feature of the site, its layout and sizes
stay as they were (the tests check that every panel keeps its exact position and size); only inside the order book are
rows re-spaced and column labels rewritten (below). The site's own stylesheets are read in the page and each rule that
sets a colour gets an override in the theme's colour, chosen by role: golds become orange, greens and reds the theme's,
greys and near-blacks move to the theme's shade of the same lightness. New classes the site adds later are covered
automatically, and colours its scripts set inline are picked up as they appear. The site's own logo and images stay.

### Order book

On the futures page the order book is drawn in the theme's style:

- **Rows**: 22 px with a 2 px gap, 12 px text, edge to edge. As many rows per side as fit in the site's book box (a
  1000 px tall window shows 9 per side). With the asks-only or bids-only view the one list takes the room.
- **Columns**: Price(USDT) | Qty(BTC) | Total(BTC). Total is the running sum from the middle outwards, added up from the
  rows on screen. The site's Quantity / Amount switch still works (the caret beside Qty) and turns them into
  Value(USDT) | Total(USDT). With the site's **Depth** switch on, its column already holds the running total, so it is
  labelled Total and the extra column stays empty.
- **Depth bars**: two per row: the running total (faint, 16 %) and the level's own size (20 % red, 22 % green), both as
  a share of the largest running total on screen on either side.
- **Middle row**: 40 px, an up or down arrow and the last price (16 px semi-bold), then a flag and the mark price
  (taken from the page's ticker bar) in orange with a dashed underline.
- **Hover**: the rows from the middle to the pointer are highlighted, and a card left of the book shows their average
  price and sums in the base and quote coin.
- **Side by side**: a fourth view button (second in the row) shows bids on the left (Qty | Price) and asks on the right
  (Price | Qty), nearest prices at the top, the middle row above the header and bars growing from the right of each
  half. It is drawn from the site's both-sides view (10 levels a side), so the space below them stays empty. The choice
  is remembered; any of the site's own view buttons leaves it.
- **Buttons**: the view buttons are redrawn in the theme's style (unselected ones faded) and the Depth switch as a grey
  / orange switch that slides; the bars ease to new sizes. Apart from the side-by-side button, they are the site's own
  buttons.

The book box keeps the site's own height (measured with the order book styles off whenever the view or window
changes), so the chart beside it doesn't move. Nothing in the site's rows is written to: the figures go into the
extension's own stylesheet, one rule per row position, so clicking a row still reaches the site (the only element added
inside the book is the side-by-side button). There is no price-step box (the site sends only 10–20 levels at its
smallest step, too few to group into bigger steps) and no buy / sell ratio bar (it needs more of the book than the site
shows).

## How symbols are mapped

- **Futures pages** may name contracts by their quote currency, e.g. `SOLINR`, while the contracts are USDT perpetuals
  (the page title reads *SOL/USDT Futures*), so `SOLINR` maps to the `SOLUSDT` perpetual.
- **Multiplier contracts**: `1000PEPEINR` maps to `1000PEPEUSDT` and `SHIB1000INR` to `SHIB1000USDT`. If the exact name
  isn't listed, the extension tries the `1000`/`10000`/`100000`/`1000000` prefix, the `1000` suffix and the name without
  a multiplier, and shows a note such as *"Listed as 1000PEPEUSDT (price per 1000 PEPE)"*. Prices then differ from the
  site's by that factor.
- **Spot pages** (e.g. `/pro/btc-inr/…`) map to `BTCUSDT`, so prices are in **USDT**. If the preferred market (spot or
  perpetual) doesn't exist, the other one is used and the header says so, e.g. *"No perpetual market — showing spot"*.
- **No market data**: some contracts aren't listed in the market data. Then the original chart stays and a **No market
  data** pill shows for 8 s. Hover it for the reason, or click it to retry.
- The instrument list is fetched from the public market API and cached for 6 hours. If it can't be reached, the chart
  falls back to `{ASSET}USDT` with the note *"Could not verify the market"*.

## How it works

1. A **content script** (`src/content.js`) runs on the supported sites (`src/sites.js`). It reads the pair from the URL
   (or the page title) and finds the site's chart (`#chart_container`, or the largest visible chart iframe should that
   ever be renamed). Once the site has mounted its own chart (so the page's hydration can't delete the overlay again),
   it lays an overlay on top of that chart.
2. **Advanced and Native modes**: the overlay holds an iframe of the extension's own page, **`chart.html`**. A page from
   the extension is needed because a site's Content Security Policy can block outside frames and network calls; Chrome
   lets a page show the extension's web-accessible pages despite that policy. `chart.html` resolves the symbol from the
   market's instrument list, then embeds the widget chart or draws the Native chart with the bundled light chart
   library (no remote scripts), loading candles over REST and streaming updates over WebSocket.
3. **Pro mode**: the overlay holds the tabs row and, in the Chart tab, an iframe of the extension's own page
   **`pro.html`** (`src/kline.js`, `src/kline.css`). The content script first resolves the pair, so the page is loaded
   exactly once per pair, with the symbol and its price/volume precision in its address.
   - The chart is drawn with the bundled chart library (`vendor/`, unmodified, no remote scripts). The look comes from
     the extension's own styles, icons and three small chart add-ons: the volume pane with its SMA 9, the mark-price
     line and its price-axis tag. Heikin Ashi bars are computed by the extension.
   - The drawing tools are the extension's own chart overlays (`src/draw-tools.js`, geometry in `src/draw-geom.js`):
     the library does the hit-testing, handles and dragging and keeps every point as time + price, so drawings follow
     zoom, scroll and interval changes.
   - Text is set in **Inter**, bundled (`vendor/fonts`) and loaded before the chart first paints; the tabs row on the
     site's page loads the same files from the extension (if a page's font policy blocked it, that row would fall back
     to the system font).
   - Data: `src/feed.js` loads history from the public REST API and keeps the newest bar live over the public
     WebSocket: candles from the kline stream, 1-second bars built from public trades, mark-price bars from the ticker
     stream (open = previous close, no skipped periods), with request pacing, retries on rate-limit answers and a
     resync after reconnects. Every request is validated: only market data for valid symbols and intervals.
   - **Isolation**: the chart runs on the extension's origin, not the site's, so it cannot read or change the site's
     storage or its own chart. Nothing runs in the page's JavaScript context.
   - The Overview and Data tabs (`src/panels.js`) read the market's public tickers, instruments, funding, open-interest
     and long/short endpoints from the content script.
   - If `pro.html` does not report back within 20 s, the Chart tab falls back to the widget chart (`chart.html`), and
     the popup notes *"Pro chart unavailable on this page — showing the widget chart"*.
   - The Depth view (`depth.html`, `src/depth.js`) streams the order book and draws the depth chart on a canvas.
4. Settings and the Pro chart's chart settings live in `chrome.storage.sync`. Its per-symbol layouts (drawings,
   indicators, formulas, scale) and templates live in `chrome.storage.local`. The content script, charts and popup all
   react to changes live.

## Privacy

- **No data is collected, stored remotely or sent anywhere.** There are no accounts, logins, API keys or analytics.
- The extension never reads your balances, orders or account. It only looks at the page URL, the title, where the chart
  sits on the page and, for the Pro theme, the page's styles and visible order book. It never writes to the site's own
  storage.
- The only network traffic is **public market data** from the hosts in `src/market.js` (REST, WebSocket and their
  fallbacks) and, in the Standard view, the **widget chart**. The chart libraries are bundled.
- Permissions:
  - `storage`, for your settings, saved Pro-mode drawings/layouts and the instrument-list cache;
  - `activeTab`, so the popup can see the current tab's address when you open it (to tell a supported tab that needs a
    reload from any other page); it adds no install warning;
  - host access to the public market API;
  - a content script on the supported sites (it runs in the extension's isolated world, never in the page's context).

## Files

```
manifest.json          extension manifest (MV3); the supported sites' addresses
popup.html             toolbar popup
pro.html               Pro mode: the chart page shown in the Chart tab
chart.html             Advanced and Native modes' chart page (and Pro mode's fallback)
depth.html             Pro mode: the Depth view
src/defaults.js        shared settings, defaults and intervals (globalThis.TL)
src/sites.js           the supported sites: hosts, page formats, where the Pro theme applies
src/market.js          market data: REST/WebSocket client, symbol resolution, the data and widget addresses
src/look-palette.js    Pro theme: the colour map (site colour → theme colour, by role)
src/look.js            Pro theme: reads the site's stylesheets and adds the overrides, font and panel style
src/look-book.js       Pro theme: the order book (rows, Total column, depth bars, middle row, hover card, side by side)
src/content.js         pair detection, chart discovery, overlay, restore pill, Pro-mode tabs row and views
src/kline.js           Pro mode: toolbar, drawing tools, legend, bottom bar and chart
src/kline.css          Pro mode: layout and colours
src/kline-icons.js     Pro mode: the toolbar and drawing-tool icons (SVG)
src/draw-tools.js      Pro mode: the drawing tools (catalog, styles, chart overlays)
src/draw-geom.js       Pro mode: geometry and measurements of the drawing tools
src/axis.js            Pro mode: axis-label layout, bar-close countdown, server-clock offset
src/formula.js         Pro mode: the custom-formula parser and evaluator (no eval)
src/goto.js            Pro mode: Go to — date / time parsing, the target bar, what to load and where to scroll
src/indicators.js      Pro mode: the indicator catalog, our indicators' maths, the dialog's search
src/feed.js            Pro mode: history and live bars (REST + WebSocket)
src/store.js           Pro mode: per-symbol layouts, templates, chart settings (validated storage)
src/panels.js          Pro mode: Overview, Data and Feed tabs
src/depth.js, .css     Pro mode: the depth chart
src/chart.js           Advanced and Native chart rendering, chart header
src/chart.css          chart page styles
src/popup.js           popup logic
src/popup.css          popup styles
vendor/                the chart libraries and the Inter font — bundled, unmodified (see Credits)
icons/                 toolbar icons
tools/make_icons.py    regenerates icons/ (Python 3, standard library only)
tests/unit/            unit tests (node <file>.test.mjs)
tests/perf/stress.mjs  load, lag and stress tests (see docs/PERFORMANCE.md)
tests/e2e/             live tests in Chrome for Testing: e2e-pro.mjs (the Pro chart, ~1 h), e2e.mjs (Advanced and
                       Native modes), look.mjs (Pro theme), look-book.mjs (its order book), views.mjs (Standard /
                       Advanced / Depth); sites.mjs holds the addresses they use, cdp.mjs is their CDP helper
                       scenarios.mjs: the interval shared with the site's chart, the site's chart never
                       uncovered while ours loads, spot ⇄ futures, the spot order book tabs
```

There is no build step, nothing to install and no npm.

## Tests

```
for t in tests/unit/*.test.mjs; do node "$t"; done
cd tests/e2e && node look.mjs && node look-book.mjs && node views.mjs && node scenarios.mjs && node e2e.mjs && node e2e-pro.mjs
```

Load, lag and stress tests (live lag, synthetic bursts far beyond real markets, long histories, the trading
page's main thread, tabs, outages, memory) are in `tests/perf/stress.mjs`; results and the scalability notes
are in [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

The live tests need Chrome for Testing in `~/Applications` (or `TL_CHROME=/path/to/chrome`) and load the real extension
in a throwaway profile; they write screenshots and profiles under `$TMPDIR/tradeeyeshot-tests` (`TL_WORK` overrides).
Keep the laptop lid open during a run: a closed lid drops Chrome's debugging connection.

## Credits

Third-party components, bundled unmodified under their licenses (their notices must stay; the popup's **Licenses** link shows them in the extension, `licenses.html`):

- **KLineChart** v10.1.0, Copyright (c) 2019 lihu, [Apache License 2.0](vendor/chart-core.LICENSE) — the Pro chart
  (`vendor/chart-core.min.js`).
- **Lightweight Charts™** v5.2.1, Copyright (c) TradingView, Inc., [Apache License 2.0](vendor/chart-light.LICENSE) ([notice](vendor/chart-light.NOTICE)) —
  the Native chart (`vendor/chart-light.min.js`).
- **Inter**, Copyright The Inter Project Authors, [SIL Open Font License 1.1](vendor/fonts/Inter-OFL.txt) — the UI font
  (`vendor/fonts/inter-latin-{400,500,600}-normal.woff2`).
- The Standard view embeds a free public chart widget, shown with its own branding.

TradeEyeShot is an independent project, not affiliated with any exchange, trading site or library author.

## Troubleshooting

- **Nothing changes on the page.** Open the popup and read the status card. Check that the master switch is on, and
  reload the tab if it was open before you installed or updated the extension.
- **"Waiting for the page's chart to appear…"** means the pair was found but the site's chart wasn't (yet). Let the page
  finish loading.
- **"Pro chart unavailable on this page — showing the widget chart"**: the Pro chart page did not start within 20 s.
  The Chart tab shows the widget chart instead. Reload the page to try again, or pick another chart type.
- **The Pro chart says "Could not load …"**: the market API was unreachable or rate-limited the network; click
  **Retry**.
- **Advanced mode stays blank.** The widget's host may be blocked by your network or an ad blocker. Switch to **Pro**
  or **Native**.
- **Native shows an error.** Click **Retry**. If the main data hosts are blocked on your network, the chart tries the
  fallback hosts automatically.
- **Prices don't match the site.** The chart shows the USDT market. Multiplier contracts are priced per 1000 (etc.), so
  check the note in the chart header or the popup.
- **Logs:** open DevTools on the trading page (`Cmd+Opt+J` / `Ctrl+Shift+J`) and filter the console by `[TradeEyeShot]`
  (switch on **Verbose** to see the Pro chart's data feed details). Logs from the chart frames show there too. To debug
  the popup, right-click the toolbar icon and choose **Inspect popup**.
