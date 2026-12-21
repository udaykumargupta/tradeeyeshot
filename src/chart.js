// chart.html controller: resolves the site's asset to a market and renders either the
// widget chart or a native light-chart-library view fed by the market API (REST + WS).
// Every render returns a disposable so mode/interval/theme/symbol switches never leak sockets,
// timers or chart instances.

import { resolveSymbol, fetchKlines, fetchMarkKlines, MarketStream, WIDGET_URL } from './market.js';

const TL = globalThis.TL;
const LOG = TL.LOG_PREFIX;

const THEMES = {
  dark: { bg: '#101014', text: '#c6c8cd', grid: '#1e2028', crosshair: '#5d606b' },
  light: { bg: '#ffffff', text: '#1e2329', grid: '#eef0f3', crosshair: '#9aa0a9' },
};
const UP = '#20b26c';
const DOWN = '#ef454a';
const UP_VOL = 'rgba(32, 178, 108, 0.5)';
const DOWN_VOL = 'rgba(239, 69, 74, 0.5)';
const MARK = '#f7a600';

const INITIAL_VISIBLE_BARS = 150;
const RIGHT_OFFSET = 6; // empty bars to the right of the latest candle
const HISTORY_TRIGGER = 30; // load older bars when the visible range starts this close to the first bar
const HISTORY_RETRY_MS = 5000;
const BACKFILL_BARS = 200;

// ---- Page parameters (set by the content script) ----

const query = new URLSearchParams(location.search);
// Set by the content script for Pro mode's Advanced view: always this mode, without our header.
const FORCED_MODE = query.get('force') === 'widget' ? 'widget' : null;
if (query.get('bare') === '1') document.documentElement.setAttribute('data-bare', '');

// Pro mode's Advanced view opens at the interval the Pro chart and the trading page's chart share (iv=).
const PAGE_INTERVAL = FORCED_MODE && TL.INTERVALS.some((i) => i.code === query.get('iv')) ? query.get('iv') : null;

// Settings as this page uses them (the forced mode and the page's interval win over the stored ones).
function effective(s) {
  if (!FORCED_MODE) return s;
  return PAGE_INTERVAL ? { ...s, mode: FORCED_MODE, interval: PAGE_INTERVAL } : { ...s, mode: FORCED_MODE };
}

const page = {
  site: query.get('site') || '',
  base: (query.get('base') || '').toUpperCase().replace(/[^A-Z0-9]/g, ''),
  quote: (query.get('quote') || '').toUpperCase(),
  market: query.get('market') === 'spot' ? 'spot' : 'perp',
};

const el = {
  root: document.documentElement,
  sym: document.getElementById('sym'),
  kind: document.getElementById('kind'),
  note: document.getElementById('note'),
  intervals: document.getElementById('intervals'),
  modes: document.getElementById('modes'),
  original: document.getElementById('original'),
  stage: document.getElementById('stage'),
  legend: document.getElementById('legend'),
  state: document.getElementById('state'),
};

let settings = TL.mergeSettings(null);
let resolved = null; // result of resolveSymbol for the current page/settings
let resolveSeq = 0; // guards against out-of-order async resolutions
let current = null; // the active render: { dispose() }

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function postToParent(msg) {
  if (window.parent !== window) window.parent.postMessage(Object.assign({ source: 'tl-chart' }, msg), '*');
}

function intervalLabel(code) {
  const it = TL.INTERVALS.find((i) => i.code === code);
  return it ? it.label : code;
}

function viewerTimeZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!tz) return 'Etc/UTC';
    return tz === 'Asia/Calcutta' ? 'Asia/Kolkata' : tz;
  } catch {
    return 'Etc/UTC';
  }
}

function widgetUrl(tvSymbol, interval, theme) {
  const q = new URLSearchParams({
    frameElementId: 'tl_tv',
    symbol: tvSymbol,
    interval,
    hidesidetoolbar: '0',
    symboledit: '1',
    saveimage: '1',
    toolbarbg: THEMES[theme].bg.slice(1),
    studies: '[]',
    theme,
    style: '1',
    timezone: viewerTimeZone(),
    withdateranges: '1',
    showpopupbutton: '0',
    studies_overrides: '{}',
    overrides: '{}',
    enabled_features: '[]',
    disabled_features: '[]',
    locale: 'en',
  });
  return WIDGET_URL + '?' + q.toString();
}

// Number of decimals in a tick size string such as "0.001", "0.5", "1" or "1e-8".
function decimalsOf(value) {
  const s = String(value).toLowerCase();
  const exp = s.indexOf('e-');
  if (exp >= 0) return Number(s.slice(exp + 2)) + decimalsOf(s.slice(0, exp));
  const frac = s.split('.')[1] || '';
  return frac.replace(/0+$/, '').length;
}

function priceFormatFromTick(tickSize) {
  const tick = Number(tickSize);
  if (!tickSize || !(tick > 0)) return null;
  return { type: 'price', precision: Math.min(decimalsOf(tickSize), 12), minMove: tick };
}

// Fallback when the tick size is unknown (instrument list unavailable): infer from prices.
function priceFormatFromBars(bars) {
  let precision = 2;
  for (const b of bars.slice(-200)) {
    for (const v of [b.open, b.high, b.low, b.close]) precision = Math.max(precision, decimalsOf(v));
  }
  precision = Math.min(precision, 10);
  return { type: 'price', precision, minMove: Number((10 ** -precision).toFixed(precision)) };
}

// Merges two ascending arrays of {time,...}; entries of `b` win on equal times.
function mergeByTime(a, b) {
  const byTime = new Map();
  for (const x of a) byTime.set(x.time, x);
  for (const x of b) byTime.set(x.time, x);
  return [...byTime.values()].sort((x, y) => x.time - y.time);
}

function indexOfTime(arr, time) {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].time === time) return mid;
    if (arr[mid].time < time) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

function make(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

// ---------------------------------------------------------------------------
// Chart-area states (loading / error / message)
// ---------------------------------------------------------------------------

function showState(kind, text, onRetry) {
  el.state.replaceChildren();
  el.state.className = `state state-${kind}`;
  if (kind === 'loading') el.state.append(make('div', 'spinner'));
  el.state.append(make('div', 'state-msg', text));
  if (onRetry) {
    const btn = make('button', '', 'Retry');
    btn.type = 'button';
    btn.addEventListener('click', onRetry, { once: true });
    el.state.append(btn);
  }
  el.state.hidden = false;
}

function hideState() {
  el.state.hidden = true;
  el.state.replaceChildren();
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

function buildHeader() {
  for (const it of TL.INTERVALS) {
    const b = make('button', '', it.label);
    b.type = 'button';
    b.dataset.interval = it.code;
    b.title = `${it.label} candles`;
    el.intervals.append(b);
  }
  el.intervals.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-interval]');
    if (b && b.dataset.interval !== settings.interval) save({ interval: b.dataset.interval });
  });
  el.modes.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (b && b.dataset.mode !== settings.mode) save({ mode: b.dataset.mode });
  });
  el.original.addEventListener('click', () => postToParent({ type: 'show-original' }));
}

function save(patch) {
  TL.saveSettings(patch).catch((e) => console.warn(LOG, 'saving settings failed', e));
}

function applyTheme() {
  el.root.dataset.theme = settings.theme;
}

function updateHeaderControls() {
  for (const b of el.modes.querySelectorAll('button[data-mode]')) {
    b.setAttribute('aria-pressed', String(b.dataset.mode === settings.mode));
  }
  for (const b of el.intervals.querySelectorAll('button[data-interval]')) {
    const on = b.dataset.interval === settings.interval;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  }
  // The widget chart has its own interval picker; ours only drives the native chart.
  el.intervals.hidden = settings.mode !== 'native' || !resolved;
}

// phase: 'resolving' | 'resolved' | 'unsupported'
function updateHeaderSymbol(phase) {
  let note = '';
  if (phase === 'resolved' && resolved) {
    el.sym.textContent = resolved.symbol;
    el.kind.textContent = resolved.category === 'linear' ? 'Perpetual' : 'Spot';
    note = resolved.note || '';
  } else {
    el.sym.textContent = page.base || '—';
    el.kind.textContent = phase === 'unsupported' ? 'No market data' : '';
  }
  el.note.textContent = note;
  el.note.title = note;
  el.note.hidden = !note;
  document.title = phase === 'resolved' && resolved ? `${resolved.symbol} · TradeEyeShot` : 'TradeEyeShot chart';
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function disposeCurrent() {
  const r = current;
  current = null;
  if (!r) return;
  try {
    r.dispose();
  } catch (e) {
    console.warn(LOG, 'dispose failed', e);
  }
}

function render() {
  if (!resolved) return; // resolution pending or unsupported: resolveAndRender() owns the view
  disposeCurrent();
  hideState();
  updateHeaderControls();
  try {
    current =
      settings.mode === 'native'
        ? renderNative(resolved, { ...settings })
        : renderWidget(resolved, { ...settings });
  } catch (e) {
    console.error(LOG, 'render failed', e);
    disposeCurrent();
    showState('error', `Could not draw the chart: ${e.message || e}`, render);
  }
}

async function resolveAndRender() {
  const seq = ++resolveSeq;
  disposeCurrent();
  resolved = null;
  updateHeaderSymbol('resolving');
  updateHeaderControls();

  if (!page.base) {
    updateHeaderSymbol('unsupported');
    showState('message', 'No asset to chart');
    postToParent({ type: 'unsupported', base: '', reason: 'No asset in the chart URL' });
    return;
  }

  showState('loading', `Finding ${page.base}…`);
  let r;
  try {
    r = await resolveSymbol({ base: page.base, market: page.market, spotTarget: settings.spotTarget });
  } catch (e) {
    if (seq !== resolveSeq) return;
    console.error(LOG, 'resolveSymbol failed', e);
    showState('error', `Could not look up ${page.base} in the market data`, resolveAndRender);
    return;
  }
  if (seq !== resolveSeq) return;

  if (!r) {
    const wanted = page.market === 'perp' ? 'perpetual' : 'spot';
    const reason = `The market data has no USDT ${wanted} or ${wanted === 'spot' ? 'perpetual' : 'spot'} market for ${page.base}`;
    updateHeaderSymbol('unsupported');
    showState('message', `No market data for ${page.base}`);
    postToParent({ type: 'unsupported', base: page.base, reason });
    return;
  }

  resolved = r;
  updateHeaderSymbol('resolved');
  postToParent({ type: 'resolved', symbol: r.symbol, category: r.category, tvSymbol: r.tvSymbol, note: r.note || '' });
  render();
}

// ---- Widget chart ----

function renderWidget(r, s) {
  let disposed = false;
  const iframe = document.createElement('iframe');
  iframe.id = 'tl_tv';
  iframe.title = `${r.symbol} chart`;
  iframe.setAttribute('allow', 'clipboard-write; fullscreen');
  iframe.addEventListener('load', () => {
    if (!disposed) hideState();
  });
  showState('loading', `Loading ${r.tvSymbol}…`);
  iframe.src = widgetUrl(r.tvSymbol, s.interval, s.theme);
  el.stage.append(iframe);

  return {
    dispose() {
      disposed = true;
      iframe.remove();
      hideState();
    },
  };
}

// ---- Native light-chart-library view ----

function renderNative(r, s) {
  const LC = globalThis.LightweightCharts;
  if (!LC) throw new Error('chart library failed to load');

  const theme = THEMES[s.theme];
  const { symbol, category } = r;
  const interval = s.interval;
  const withMark = category === 'linear' && s.showMark;
  const daily = interval === 'D' || interval === 'W';
  // The light chart library formats times as UTC; shift by the viewer's current UTC offset so intraday
  // bars read in local time. Daily/weekly bars are UTC days, so they stay unshifted.
  const shift = daily ? 0 : -new Date().getTimezoneOffset() * 60;
  const kindWord = category === 'linear' ? 'Perpetual' : 'Spot';

  const abort = new AbortController();
  let disposed = false;
  let stream = null;
  let bars = []; // candles in chart time, ascending
  let marks = []; // mark-price points in chart time, ascending
  let lastMark = null; // latest mark price from the ticker stream
  let hovering = false;
  let loadingMore = false;
  let historyDone = false;
  let historyRetryAt = 0;
  let missedSince = null; // time of the last bar we had when the socket dropped; null while connected
  let wired = false;
  let fmt = priceFormatFromTick(r.tickSize);

  const host = make('div', 'lw');
  el.stage.append(host);
  let chart = null;
  let candles;
  let volume;
  let mark = null;
  try {
    chart = LC.createChart(host, {
      autoSize: true,
      layout: {
        background: { type: LC.ColorType.Solid, color: theme.bg },
        textColor: theme.text,
        fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
        fontSize: 11,
        attributionLogo: true, // required attribution for the Apache-2.0 library
      },
      grid: { vertLines: { color: theme.grid }, horzLines: { color: theme.grid } },
      crosshair: {
        mode: LC.CrosshairMode.Normal,
        vertLine: { color: theme.crosshair, labelBackgroundColor: theme.crosshair },
        horzLine: { color: theme.crosshair, labelBackgroundColor: theme.crosshair },
      },
      rightPriceScale: { borderColor: theme.grid, scaleMargins: { top: 0.08, bottom: 0.22 } },
      timeScale: { borderColor: theme.grid, timeVisible: !daily, secondsVisible: false, rightOffset: RIGHT_OFFSET },
    });
    candles = chart.addSeries(LC.CandlestickSeries, {
      upColor: UP,
      downColor: DOWN,
      borderVisible: false,
      wickUpColor: UP,
      wickDownColor: DOWN,
      ...(fmt ? { priceFormat: fmt } : {}),
    });
    // Volume sits on its own overlay scale in the bottom 20% of the pane.
    volume = chart.addSeries(LC.HistogramSeries, {
      priceScaleId: '',
      priceFormat: { type: 'volume' },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    if (withMark) {
      mark = chart.addSeries(LC.LineSeries, {
        color: MARK,
        lineWidth: 1,
        title: 'Mark',
        priceLineVisible: false,
        crosshairMarkerRadius: 3,
        ...(fmt ? { priceFormat: fmt } : {}),
      });
    }
  } catch (e) {
    if (chart) chart.remove();
    host.remove();
    throw e;
  }

  const toBar = (k) => ({
    time: k.time + shift,
    open: k.open,
    high: k.high,
    low: k.low,
    close: k.close,
    volume: k.volume,
  });
  const toPoint = (p) => ({ time: p.time + shift, value: p.value });
  const volPoint = (b) => ({ time: b.time, value: b.volume, color: b.close >= b.open ? UP_VOL : DOWN_VOL });

  // ---- Legend ----

  const legend = buildLegend();

  function buildLegend() {
    el.legend.replaceChildren();
    const row1 = make('div', 'row');
    row1.append(make('span', 'title', `${symbol} ${kindWord} · ${intervalLabel(interval)}`));
    const live = make('span', 'live');
    row1.append(live);
    const vals = {};
    for (const k of ['O', 'H', 'L', 'C']) {
      row1.append(make('span', 'lbl', k));
      vals[k] = make('span', 'val');
      row1.append(vals[k]);
    }
    const chg = make('span', 'val');
    row1.append(chg);
    el.legend.append(row1);

    let markVal = null;
    if (withMark) {
      const row2 = make('div', 'row mark');
      row2.append(make('span', 'title mark', `.M${symbol}`));
      markVal = make('span', 'val mark');
      row2.append(markVal);
      el.legend.append(row2);
    }

    const price = (v) => (Number.isFinite(v) ? v.toFixed(fmt ? fmt.precision : 2) : '—');
    return {
      setBar(bar, prevClose) {
        const dir = bar.close >= bar.open ? 'val up' : 'val down';
        vals.O.textContent = price(bar.open);
        vals.H.textContent = price(bar.high);
        vals.L.textContent = price(bar.low);
        vals.C.textContent = price(bar.close);
        for (const k of ['O', 'H', 'L', 'C']) vals[k].className = dir;
        const base = Number.isFinite(prevClose) && prevClose !== 0 ? prevClose : bar.open;
        const diff = bar.close - base;
        const pct = base ? (diff / base) * 100 : 0;
        const sign = diff > 0 ? '+' : diff < 0 ? '-' : '';
        chg.textContent = `${sign}${price(Math.abs(diff))} (${sign}${Math.abs(pct).toFixed(2)}%)`;
        chg.className = diff >= 0 ? 'val up' : 'val down';
      },
      setMark(v) {
        if (markVal) markVal.textContent = price(v);
      },
      setLive(status) {
        live.textContent = status === 'reconnecting' ? 'reconnecting…' : '';
      },
    };
  }

  // Shows the latest bar (and latest mark) in the legend.
  function showLatest() {
    if (!bars.length) return;
    const i = bars.length - 1;
    legend.setBar(bars[i], i > 0 ? bars[i - 1].close : NaN);
    if (withMark) {
      const lm = marks[marks.length - 1];
      legend.setMark(lastMark !== null ? lastMark : lm ? lm.value : NaN);
    }
  }

  function onCrosshair(param) {
    if (disposed) return;
    const data = param && param.point && param.time !== undefined ? param.seriesData.get(candles) : null;
    if (!data) {
      hovering = false;
      showLatest();
      return;
    }
    hovering = true;
    const i = indexOfTime(bars, data.time);
    legend.setBar(data, i > 0 ? bars[i - 1].close : NaN);
    if (withMark) {
      const m = param.seriesData.get(mark);
      legend.setMark(m ? m.value : NaN);
    }
  }

  // ---- Data loading ----

  function applyFormat(bs) {
    if (fmt) return;
    fmt = priceFormatFromBars(bs);
    candles.applyOptions({ priceFormat: fmt });
    if (mark) mark.applyOptions({ priceFormat: fmt });
  }

  async function loadInitial() {
    showState('loading', `Loading ${symbol}…`);
    const [k, m] = await Promise.all([
      fetchKlines({ category, symbol, interval, limit: 1000, signal: abort.signal }),
      withMark ? fetchMarkKlines({ symbol, interval, limit: 1000, signal: abort.signal }).catch(markFailed) : [],
    ]);
    if (disposed) return;
    if (!k.length) {
      showState('error', `No ${intervalLabel(interval)} candles for ${symbol}`, render);
      return;
    }
    applyFormat(k);
    bars = k.map(toBar);
    marks = m.map(toPoint);
    candles.setData(bars);
    volume.setData(bars.map(volPoint));
    if (mark) mark.setData(marks);

    const n = bars.length;
    chart.timeScale().setVisibleLogicalRange({ from: n - INITIAL_VISIBLE_BARS, to: n - 1 + RIGHT_OFFSET });
    hideState();
    el.legend.hidden = false;
    showLatest();

    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    chart.subscribeCrosshairMove(onCrosshair);
    wired = true;
    startStream();
  }

  function markFailed(e) {
    if (e && e.name !== 'AbortError') console.warn(LOG, 'mark-price history failed', e);
    return [];
  }

  function onRange(range) {
    if (disposed || !range || loadingMore || historyDone || !bars.length) return;
    if (range.from < HISTORY_TRIGGER && Date.now() >= historyRetryAt) loadOlder();
  }

  // Lazy history: prepend the previous page of bars while keeping the view where it is.
  async function loadOlder() {
    loadingMore = true;
    let chained = false;
    try {
      const end = (bars[0].time - shift) * 1000 - 1;
      const [older, olderMarks] = await Promise.all([
        fetchKlines({ category, symbol, interval, end, limit: 1000, signal: abort.signal }),
        withMark ? fetchMarkKlines({ symbol, interval, end, limit: 1000, signal: abort.signal }).catch(markFailed) : [],
      ]);
      if (disposed) return;
      const range = chart.timeScale().getVisibleLogicalRange();
      const before = bars.length;
      if (older.length) bars = mergeByTime(older.map(toBar), bars);
      const added = bars.length - before;
      if (added <= 0) {
        historyDone = true; // reached the listing date
        return;
      }
      candles.setData(bars);
      volume.setData(bars.map(volPoint));
      if (mark && olderMarks.length) {
        marks = mergeByTime(olderMarks.map(toPoint), marks);
        mark.setData(marks);
      }
      if (range) chart.timeScale().setVisibleLogicalRange({ from: range.from + added, to: range.to + added });
      chained = true;
    } catch (e) {
      if (disposed || (e && e.name === 'AbortError')) return;
      console.warn(LOG, 'loading older candles failed', e);
      historyRetryAt = Date.now() + HISTORY_RETRY_MS;
    } finally {
      loadingMore = false;
    }
    // Still near the left edge (e.g. zoomed far out)? Keep paging.
    if (chained && !disposed) onRange(chart.timeScale().getVisibleLogicalRange());
  }

  // After a reconnect, refetch the latest bars to fill whatever the socket missed. `since` is the
  // last bar we had before the drop: if even the oldest refetched bar is newer, the drop outlasted
  // one page and the bars in between would be missing, so reload the whole chart instead.
  async function backfill(since) {
    try {
      const [k, m] = await Promise.all([
        fetchKlines({ category, symbol, interval, limit: BACKFILL_BARS, signal: abort.signal }),
        withMark
          ? fetchMarkKlines({ symbol, interval, limit: BACKFILL_BARS, signal: abort.signal }).catch(markFailed)
          : [],
      ]);
      if (disposed || !k.length) return;
      if (toBar(k[0]).time > since) {
        console.info(LOG, `stream was down for more than ${BACKFILL_BARS} bars; reloading ${symbol}`);
        render();
        return;
      }
      const range = chart.timeScale().getVisibleLogicalRange();
      const before = bars.length;
      const followEdge = range && range.to >= before - 1;
      bars = mergeByTime(bars, k.map(toBar));
      candles.setData(bars);
      volume.setData(bars.map(volPoint));
      if (mark && m.length) {
        marks = mergeByTime(marks, m.map(toPoint));
        mark.setData(marks);
      }
      const grew = bars.length - before;
      if (range) {
        // New bars are appended, so existing indices are unchanged; follow them only if the user was at the edge.
        chart.timeScale().setVisibleLogicalRange(
          followEdge ? { from: range.from + grew, to: range.to + grew } : range,
        );
      }
      if (!hovering) showLatest();
    } catch (e) {
      if (!disposed && !(e && e.name === 'AbortError')) console.warn(LOG, 'backfill failed', e);
    }
  }

  // ---- Live stream ----

  function startStream() {
    const topics = [`kline.${interval}.${symbol}`];
    if (withMark) topics.push(`tickers.${symbol}`); // only needed for the mark price
    stream = new MarketStream({
      category,
      topics,
      onMessage: onStreamMessage,
      onStatus(status) {
        if (disposed) return;
        legend.setLive(status);
        // Any 'open' that follows a drop (or a failed first attempt) may have missed bars.
        if (status === 'reconnecting' && missedSince === null) missedSince = bars[bars.length - 1].time;
        if (status === 'open' && missedSince !== null) {
          const since = missedSince;
          missedSince = null;
          backfill(since);
        }
      },
    });
    stream.start();
  }

  function onStreamMessage(msg) {
    if (disposed || !bars.length) return;
    if (msg.topic.startsWith('kline.')) {
      for (const d of msg.data || []) applyKline(d);
    } else if (msg.topic.startsWith('tickers.')) {
      const mp = msg.data && msg.data.markPrice; // deltas may omit it: keep the last known value
      if (mp !== undefined && mp !== null && mp !== '') {
        lastMark = Number(mp);
        applyMark();
        if (!hovering) showLatest();
      }
    }
  }

  function applyKline(d) {
    const time = Number(d.start) / 1000 + shift;
    const last = bars[bars.length - 1];
    if (!Number.isFinite(time) || time < last.time) return; // stale bar
    const bar = { time, open: +d.open, high: +d.high, low: +d.low, close: +d.close, volume: +d.volume };
    if (![bar.open, bar.high, bar.low, bar.close].every(Number.isFinite)) return;
    if (time === last.time) bars[bars.length - 1] = bar;
    else bars.push(bar);
    candles.update(bar);
    volume.update(volPoint(bar));
    applyMark(); // carry the mark line onto a new bar
    if (!hovering) showLatest();
  }

  // Plots the latest ticker mark price on the latest bar's time.
  function applyMark() {
    if (!mark || !bars.length || lastMark === null || !Number.isFinite(lastMark)) return;
    const time = bars[bars.length - 1].time;
    const lm = marks[marks.length - 1];
    if (lm && time < lm.time) return;
    const point = { time, value: lastMark };
    if (lm && lm.time === time) marks[marks.length - 1] = point;
    else marks.push(point);
    mark.update(point);
  }

  loadInitial().catch((e) => {
    if (disposed || (e && e.name === 'AbortError')) return;
    console.error(LOG, 'loading candles failed', e);
    showState('error', `Could not load ${symbol} candles: ${e.message || e}`, render);
  });

  return {
    dispose() {
      disposed = true;
      abort.abort();
      if (stream) stream.stop();
      if (wired) {
        chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
        chart.unsubscribeCrosshairMove(onCrosshair);
      }
      chart.remove();
      host.remove();
      el.legend.hidden = true;
      el.legend.replaceChildren();
      hideState();
    },
  };
}

// ---------------------------------------------------------------------------
// Settings + boot
// ---------------------------------------------------------------------------

function onSettingsChanged(stored) {
  const prev = settings;
  const next = effective(stored);
  settings = next;
  applyTheme();
  updateHeaderControls();

  if (page.market === 'spot' && prev.spotTarget !== next.spotTarget) {
    resolveAndRender(); // spot pages may now map to a different market
    return;
  }
  const markMatters = next.mode === 'native' && resolved && resolved.category === 'linear';
  if (
    prev.mode !== next.mode ||
    prev.interval !== next.interval ||
    prev.theme !== next.theme ||
    (prev.showMark !== next.showMark && markMatters)
  ) {
    render();
  }
}

async function init() {
  buildHeader();
  settings = effective(await TL.loadSettings());
  applyTheme();
  updateHeaderControls();
  TL.onSettingsChanged(onSettingsChanged);
  await resolveAndRender();
}

init().catch((e) => {
  console.error(LOG, 'chart init failed', e);
  applyTheme(); // the page stays hidden until a theme is set (chart.css)
  showState('error', 'Something went wrong loading the chart', () => location.reload());
});
