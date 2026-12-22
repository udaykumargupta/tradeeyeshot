// TradeEyeShot — content script.
//
// Classic script, injected after src/defaults.js into the same isolated world (so it shares
// globalThis.TL). It works out which instrument a trading site's page shows, finds the site's
// chart element and covers it with an overlay: a tabs row over a body whose Chart tab is an iframe of the extension's own pro.html (the Pro chart drawn with the
// bundled chart library, src/kline.js) and whose other tabs are src/panels.js. The site's
// chart is never modified, only covered, and nothing is exposed on the page's window. Turning the
// extension off removes the cover immediately.
(function () {
  'use strict';

  const TL = globalThis.TL;
  const LOG = (TL && TL.LOG_PREFIX) || '[TradeEyeShot]';
  if (!TL || typeof TL.loadSettings !== 'function' || typeof TL.siteFor !== 'function') {
    console.warn(LOG, 'src/defaults.js did not load; content script disabled');
    return;
  }
  if (TL.contentScriptStarted) return; // never run twice in the same isolated world
  TL.contentScriptStarted = true;

  // ── 1. Page parsing: URL/title → instrument (pure functions, no DOM access) ──────────────────

  // Which site a hostname belongs to (src/sites.js holds every site's addresses and page formats).
  function siteFromHostname(hostname) {
    const site = TL.siteFor(hostname);
    return site ? site.id : null;
  }

  // loc: { hostname, pathname } (window.location or a URL). Returns
  // { site, base, quote, market, fromTitle } or null when the page shows no tradable instrument.
  // fromTitle: the instrument was read from document.title, not the URL (see titleKeySettled).
  function parsePage(loc, title) {
    const site = TL.siteFor(loc && loc.hostname);
    const p = site ? site.parse(loc.pathname, title) : null;
    if (!p) return null;
    return { site: site.id, base: p.base.toUpperCase(), quote: p.quote.toUpperCase(), market: p.market, fromTitle: !!p.fromTitle };
  }

  function instrumentKey(p) {
    return `${p.site}|${p.market}|${p.base}|${p.quote}`;
  }

  // ── 2. Chart host discovery ───────────────────────────────────────────────────────────────────

  const ATTR_OVERLAY = 'data-tl-overlay';
  const ATTR_FRAME = 'data-tl-frame';
  const ATTR_PILL = 'data-tl-pill';
  const OWN_SELECTOR = `[${ATTR_OVERLAY}],[${ATTR_PILL}]`;
  const FALLBACK_MIN_W = 300;
  const FALLBACK_MIN_H = 200;

  // True for our overlay/pill and anything inside them.
  function isOwnNode(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    return !!(el && el.closest && el.closest(OWN_SELECTOR));
  }

  function isOwnRoot(node) {
    return node.nodeType === 1 && (node.hasAttribute(ATTR_OVERLAY) || node.hasAttribute(ATTR_PILL));
  }

  // Bounding rect of a rendered, visible element, else null.
  function visibleRect(el) {
    if (!el || !el.isConnected) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return null;
    return r;
  }

  // The id of the element the site's chart widget mounts in (src/sites.js).
  function chartContainerId() {
    const site = TL.siteFor(location.hostname);
    return (site && site.chartContainer) || 'chart_container';
  }

  // A chart iframe of the site's own chart widget, recognised by the site's pattern (src/sites.js).
  function isChartIframe(el) {
    const site = TL.siteFor(location.hostname);
    const re = site && site.chartFrame;
    return !!re && (re.test(el.id || '') || re.test(el.name || '') || re.test(el.getAttribute('src') || ''));
  }

  // Largest visible chart iframe on the page; the host is the iframe's parent. Only used when
  // the page has no #chart_container at all, so a change in the site's markup doesn't silently break us.
  function findFallbackHost() {
    let best = null;
    let bestArea = 0;
    for (const el of document.querySelectorAll('iframe')) {
      if (isOwnNode(el) || !isChartIframe(el)) continue;
      const host = el.parentElement;
      // Never cover the whole page, even if a chart iframe sits directly in <body>.
      if (!host || host === document.body || host === document.documentElement) continue;
      const r = visibleRect(el);
      if (!r || r.width < FALLBACK_MIN_W || r.height < FALLBACK_MIN_H) continue;
      const area = r.width * r.height;
      if (area > bestArea) {
        best = host;
        bestArea = area;
      }
    }
    return best;
  }

  // The site's chart widget mounts by replacing #chart_container's innerHTML, which would
  // wipe an overlay placed inside it (and reload our chart page). So the overlay goes on the container's
  // parent, which the widget never rewrites, while the container itself stays the visibility test.
  // A container that exists but is hidden or not mounted yet means "wait", never a fallback search.
  // early: the box counts before the site's chart is in it (only for the cover, which loads nothing).
  function findChartHost({ early = false } = {}) {
    const el = document.getElementById(chartContainerId());
    if (!el || isOwnNode(el)) return findFallbackHost();
    const r = visibleRect(el);
    return r && (early || siteChartMounted(el)) ? sameBoxParent(el, r) || el : null;
  }

  // The site server-renders #chart_container empty, and React hydration then deletes every node
  // it did not render — an overlay added before that is removed again and our chart page loads twice.
  // The site mounts its chart iframe only after hydration, so wait for it; an empty container
  // still counts after SITE_CHART_GRACE_MS so a site chart that never loads cannot block ours.
  // Sticky per element: the widget briefly empties the container whenever it re-creates its widget.
  const SITE_CHART_GRACE_MS = 4000;
  const mountedContainers = new WeakSet();
  let emptyContainer = null;
  let emptyContainerSince = 0;

  function siteChartMounted(el) {
    if (mountedContainers.has(el)) return true;
    if (emptyContainer !== el) {
      emptyContainer = el;
      emptyContainerSince = Date.now();
    }
    if (el.querySelector('iframe') || Date.now() - emptyContainerSince >= SITE_CHART_GRACE_MS) {
      mountedContainers.add(el);
      emptyContainer = null;
      return true;
    }
    return false;
  }

  // el's parent when it occupies the same box as el (so covering it covers exactly the chart), else null.
  function sameBoxParent(el, r) {
    const p = el.parentElement;
    if (!p || p === document.body || p === document.documentElement) return null;
    const pr = visibleRect(p);
    const near = (a, b) => Math.abs(a - b) <= 2;
    return pr && near(pr.left, r.left) && near(pr.top, r.top) && near(pr.width, r.width) && near(pr.height, r.height)
      ? p
      : null;
  }

  // ── 2b. The trading page's chart interval, shared with the Pro chart ─────────────────────────
  // The Pro chart shows the interval of the site's own chart, and an interval picked in the Pro chart is set
  // on the site's chart too: turning the extension off, the Original view, a reload, another coin or spot ⇄
  // futures then show the same candles the site itself would (the site keeps or resets its interval as it
  // always does). The site's chart is a charting-library frame of the site's own origin, so its interval
  // control can be read and used from here; nothing is stored by us.

  // The site's chart frame's document (same origin), or null.
  function siteChartDoc() {
    const box = document.getElementById(chartContainerId());
    const frames = box ? box.querySelectorAll('iframe') : document.querySelectorAll('iframe');
    for (const f of frames) {
      if (isOwnNode(f) || !isChartIframe(f)) continue;
      try {
        if (f.contentDocument && f.contentDocument.body) return f.contentDocument;
      } catch (_) {
        /* another origin: not readable */
      }
    }
    return null;
  }

  // The interval the site's chart shows, as a Pro chart code ('15', '60', '1D' …), or null.
  function intervalCode(text) {
    const m = /^(\d+)\s*([smhDWM])$/.exec(String(text || '').trim());
    if (!m) return null;
    const n = Number(m[1]);
    const code = m[2] === 'm' ? String(n) : m[2] === 'h' ? String(n * 60) : m[2] === 's' ? `${n}S` : `${n}${m[2]}`;
    return TL.TV_INTERVALS.some((i) => i.code === code) ? code : null;
  }

  function siteIntervalButton(doc) {
    const box = doc && doc.getElementById('header-toolbar-intervals');
    return box ? box.querySelector('button, [role="button"]') || box.firstElementChild : null;
  }

  function readSiteInterval() {
    const doc = siteChartDoc();
    const box = doc && doc.getElementById('header-toolbar-intervals');
    return box ? intervalCode(box.textContent) : null;
  }

  // Sets the site's chart to `code` through its own interval menu (codes it lacks are left alone). One change at a
  // time: a code asked for while the menu is busy with an earlier one is set right after it (the latest wins).
  const SITE_ECHO_MS = 10000; // the site chart's header can show an interval we set a second or more later
  const siteAsks = new Map(); // code → ms we last set the site's chart to it
  let siteLastAsk = null; // the latest of them
  let siteIntervalBusy = false;
  let siteWanted = null;
  const askedRecently = (code, ms = SITE_ECHO_MS) => siteAsks.has(code) && Date.now() - siteAsks.get(code) < ms;
  async function setSiteInterval(code) {
    if (siteIntervalBusy) {
      siteWanted = code;
      return;
    }
    const doc = siteChartDoc();
    const btn = siteIntervalButton(doc);
    if (!btn) return;
    // already there, unless another interval was set lately and the header has not caught up with it yet
    const shown = readSiteInterval();
    const otherInFlight = siteLastAsk !== null && siteLastAsk !== code && shown !== siteLastAsk && askedRecently(siteLastAsk);
    if (shown === code && !otherInFlight) return;
    siteIntervalBusy = true;
    // The site's menu takes the keyboard focus into its (covered) chart: give it back to where it was (our
    // chart, usually), or the Pro chart's shortcuts would go to the site's chart until the user clicks ours.
    const focused = document.activeElement;
    try {
      btn.click();
      let item = null;
      for (let i = 0; i < 20 && !item; i++) {
        await new Promise((r) => setTimeout(r, 25));
        item = [...doc.querySelectorAll(`[data-value="${CSS.escape(code)}"]`)].find((e) => e.offsetParent && !e.closest('#header-toolbar-intervals'));
      }
      if (item) {
        for (const [c, t] of siteAsks) if (Date.now() - t >= SITE_ECHO_MS) siteAsks.delete(c);
        siteAsks.set(code, Date.now());
        siteLastAsk = code;
        item.click();
      } else btn.click(); // not on the site's list: close its menu again
    } finally {
      siteIntervalBusy = false;
      // The site's chart frame can hold the real keyboard focus while this page still names our frame as its
      // active element, so ask that frame's document (same origin) whether it has the focus.
      const siteFrame = doc.defaultView && doc.defaultView.frameElement;
      const stolen = () => {
        try {
          return doc.hasFocus();
        } catch (_) {
          return document.activeElement === siteFrame;
        }
      };
      const refocus = () => {
        if (!focused || focused === siteFrame || !focused.isConnected || typeof focused.focus !== 'function') return;
        if (document.activeElement === focused && !stolen()) return;
        try {
          if (document.activeElement === focused && typeof focused.blur === 'function') focused.blur();
          focused.focus({ preventScroll: true });
        } catch (_) {
          /* not focusable any more */
        }
      };
      refocus();
      // The site's chart can take the focus again later (as its menu closes, when its new bars are in): for a
      // while, focus that lands in the site's chart goes straight back.
      const until = Date.now() + 2000;
      const guardFocus = () => {
        if (stolen()) refocus();
        if (Date.now() < until) setTimeout(guardFocus, 50);
      };
      setTimeout(guardFocus, 50);
      const next = siteWanted;
      siteWanted = null;
      if (next && next !== code) setSiteInterval(next).catch((e) => console.warn(LOG, 'setting the site chart interval failed', e));
    }
  }

  // The interval changed (picked in the Pro chart, in the Standard view, in another tab, or on the site's chart):
  // tell the sides that don't know yet. The Standard view (std.html) hears every change; it ignores its own.
  function shareInterval(bv, code, { toChart = false, toSite = false } = {}) {
    if (!bv || !code) return;
    bv.iv = code;
    // to pro.html once it has said 'ready' (before that its frame may not hold our page yet); a code that comes
    // earlier is sent with the 'ready'
    if (toChart) {
      if (bv.phase === 'ready' && bv.chart && bv.chart.contentWindow) bv.chart.contentWindow.postMessage({ source: 'tl-content', type: 'interval', code }, EXT_ORIGIN);
      else bv.ivPending = code;
    }
    if (toSite) setSiteInterval(code).catch((e) => console.warn(LOG, 'setting the site chart interval failed', e));
    if (bv.tvFrame) {
      if (bv.tvReady && bv.tvFrame.contentWindow) bv.tvFrame.contentWindow.postMessage({ source: 'tl-content', type: 'interval', code }, EXT_ORIGIN);
      else bv.tvPending = code;
    }
  }

  // Poll tick: the site's chart changed interval by itself (its Original view, its own reset on a new page).
  function followSiteInterval() {
    const bv = state.bv;
    if (!bv || (bv.phase !== 'ready' && bv.phase !== 'loading')) return;
    const code = readSiteInterval();
    if (!code) return;
    // the header has shown the latest interval we set for a while (it may never have moved, e.g. back where it
    // started): the earlier ones are done, so the site's own change to one of them is no echo of ours
    if (code === siteLastAsk && siteAsks.size > 1 && !siteIntervalBusy && !siteWanted && askedRecently(code) && !askedRecently(code, 3000)) {
      for (const c of [...siteAsks.keys()]) if (c !== code) siteAsks.delete(c);
    }
    if (code === bv.siteIv) return;
    bv.siteIv = code;
    // the site's chart reaching an interval we set on it (its header can follow a second or more later, after the
    // user has picked another one here): our own change coming back, not the site's — any we set lately, not only
    // the last (two quick picks: the first one's header can show after the second was set)
    if (askedRecently(code)) {
      // caught up with the latest one: what the header shows from now on is the site's own doing
      if (code === siteLastAsk && !siteIntervalBusy && !siteWanted) siteAsks.clear();
      return;
    }
    if (code !== bv.iv) shareInterval(bv, code, { toChart: true });
  }

  // ── 3. State ──────────────────────────────────────────────────────────────────────────────────

  const SYNC_DEBOUNCE_MS = 150;
  const SYNC_MAX_WAIT_MS = 500; // busy trading pages mutate constantly; never starve the sync
  const POLL_MS = 500; // content scripts cannot hook the page's pushState, so poll location.href
  const UNSUPPORTED_PILL_MS = 8000;
  const REATTACH_WINDOW_MS = 20000; // guard against a page that keeps deleting our overlay
  const REATTACH_MAX = 6;
  const REATTACH_COOLDOWN_MS = 5000;
  const TITLE_SETTLE_MS = 1000; // an instrument read from the title must hold this long before we act on it
  const WAITING_SYNC_MS = 30; // waiting for the site's chart: cover it within a couple of frames of it appearing
  const NAV_COVER_MS = 2500; // after an in-page navigation, how long a page still being worked out stays covered
  const THEME_BG = { dark: '#101014', light: '#ffffff' };

  // What the overlay shows: the Pro view (the only one since 1.3).
  const VIEW_PRO = 'pro';

  const state = {
    settings: TL.mergeSettings(null),
    ready: false, // settings loaded
    dead: false, // torn down (extension reloaded/removed)
    href: location.href,
    title: document.title,
    key: null, // instrument key of the current page, or null
    phase: 'idle', // 'idle' | 'waiting' (want a chart, none found) | 'attached' (overlay or pill on a host)
    host: null, // element we decorate (overlay/pill parent)
    hostBackup: null, // original inline styles of `host`
    overlay: null,
    view: null, // VIEW_PRO once the overlay has content
    contentKey: null, // instrument the overlay's content was built for
    shell: null, // pro view: { tabsEl, body, chartPane, panelPane, … } (section 5)
    bv: null, // pro view: the Pro chart of the current instrument (section 5)
    overlayAttachedKey: null, // key the overlay last sat in a host for (detects page removals)
    pill: null,
    pillKind: null, // 'hidden' | 'unsupported'
    shownChart: false, // a chart of ours was on this page (the cover may then go up before the site's chart mounts)
    navAt: 0, // ms of the last in-page navigation
  };

  const userHidden = new Set(); // keys where the user clicked "Original"
  const unsupported = new Set(); // keys with no market data, or whose Pro chart could not start
  const unsupportedSince = new Map(); // key → ms when its "No market data" pill first showed
  const resolvedByKey = new Map(); // key → { symbol, category, tvSymbol, note }
  const reasonByKey = new Map(); // key → unsupported reason
  const pillLabelByKey = new Map(); // key → the pill's label when it is not "No market data"
  const reattachTimes = [];
  let reattachBlockedUntil = 0;
  let titleKey = null; // last title-derived instrument key, and since when it has held
  let titleKeySince = 0;

  let EXT_ORIGIN = '';
  let observer = null;
  let pollTimer = 0;
  let syncTimer = 0;
  let syncFirstRequestAt = 0;

  // ── 4. Host decoration (overlay, pill, host inline styles) ──────────────────────────────────

  function themeBg() {
    return THEME_BG[state.settings.theme] || THEME_BG.dark;
  }

  // Moves `node` under `host`, keeping an iframe's document alive when the browser supports
  // Element.moveBefore (Chrome 133+); otherwise a plain append (which reloads an iframe).
  // Returns true when the move kept the node's iframes alive.
  function moveInto(host, node) {
    if (node.isConnected && host.isConnected && typeof host.moveBefore === 'function') {
      try {
        host.moveBefore(node, null);
        return true;
      } catch (_) {
        /* fall through */
      }
    }
    host.appendChild(node);
    return false;
  }

  // The overlay is absolutely positioned, so the host must be a containing block; `isolation`
  // keeps our z-index local to the host so it never covers the site's dropdowns and modals.
  function claimHost(host) {
    if (state.host !== host) {
      releaseHost();
      const st = host.style;
      state.host = host;
      state.hostBackup = {
        hadStyleAttr: host.hasAttribute('style'),
        position: st.getPropertyValue('position'),
        positionPriority: st.getPropertyPriority('position'),
        isolation: st.getPropertyValue('isolation'),
        isolationPriority: st.getPropertyPriority('isolation'),
        setPosition: false,
        setIsolation: false,
      };
    }
    // Re-checked on every sync: the page may have rewritten the host's style attribute.
    const cs = getComputedStyle(host);
    if (cs.position === 'static') {
      host.style.setProperty('position', 'relative');
      state.hostBackup.setPosition = true;
    }
    if (cs.isolation !== 'isolate') {
      host.style.setProperty('isolation', 'isolate');
      state.hostBackup.setIsolation = true;
    }
  }

  function restoreProp(el, name, value, priority) {
    if (value) el.style.setProperty(name, value, priority);
    else el.style.removeProperty(name);
  }

  // Puts back the host's original inline styles, unless the page changed them since.
  function releaseHost() {
    const host = state.host;
    const b = state.hostBackup;
    state.host = null;
    state.hostBackup = null;
    if (!host || !b) return;
    if (b.setPosition && host.style.getPropertyValue('position') === 'relative') {
      restoreProp(host, 'position', b.position, b.positionPriority);
    }
    if (b.setIsolation && host.style.getPropertyValue('isolation') === 'isolate') {
      restoreProp(host, 'isolation', b.isolation, b.isolationPriority);
    }
    if (!b.hadStyleAttr && host.getAttribute('style') === '') host.removeAttribute('style');
  }

  function createOverlay() {
    const div = document.createElement('div');
    div.setAttribute(ATTR_OVERLAY, '');
    div.style.cssText =
      'position:absolute;inset:0;z-index:5;margin:0;padding:0;border:0;' +
      // pointer-events is inherited: a host with pointer-events:none must not let clicks through.
      'box-sizing:border-box;overflow:hidden;pointer-events:auto;background:' + themeBg() + ';';
    return div;
  }

  function createFrame(src, attr = ATTR_FRAME) {
    const f = document.createElement('iframe');
    f.setAttribute(attr, '');
    f.setAttribute('allow', 'clipboard-write; fullscreen');
    f.title = 'Pro chart';
    // color-scheme matches our chart pages' (normal): Chrome paints an opaque canvas behind a frame whose
    // color scheme differs from its <iframe>'s, which would show while our page is still themeless.
    f.style.cssText =
      'width:100%;height:100%;border:0;margin:0;padding:0;display:block;background:transparent;color-scheme:normal;';
    f.src = src; // set before insertion: the first load of a new frame adds no history entry
    return f;
  }

  // Returns false while too many same-instrument reattachments happened recently (page fighting us).
  function allowReattach() {
    const now = Date.now();
    if (now < reattachBlockedUntil) return false;
    while (reattachTimes.length && now - reattachTimes[0] > REATTACH_WINDOW_MS) reattachTimes.shift();
    if (reattachTimes.length >= REATTACH_MAX) {
      reattachBlockedUntil = now + REATTACH_COOLDOWN_MS;
      reattachTimes.length = 0;
      console.warn(LOG, 'the page keeps removing the chart; retrying in', REATTACH_COOLDOWN_MS / 1000, 's');
      setTimeout(() => scheduleSync(0), REATTACH_COOLDOWN_MS + 50);
      return false;
    }
    reattachTimes.push(now);
    return true;
  }

  function attachOverlay(host, parsed, key) {
    claimHost(host);
    if (!state.overlay) state.overlay = createOverlay();
    const overlay = state.overlay;
    const bg = themeBg();
    if (overlay.style.background !== bg) overlay.style.background = bg;

    // A new instrument (or view) gets brand-new content, inserted after the overlay is in place so it
    // loads exactly once. Unrelated syncs never touch it, so the chart is never reloaded by them.
    const view = VIEW_PRO;
    const contentKey = key;
    const keyChanged = state.view !== view || state.contentKey !== contentKey;
    if (keyChanged) {
      reattachTimes.length = 0; // the re-attach budget is per instrument
      clearOverlayContent(view);
    }

    let kept = true; // the overlay's iframes survived (re)attachment
    if (overlay.parentNode !== host) {
      // Overlay deleted by the page's React/widget code (or its host replaced): put it back.
      const isReattach = !keyChanged && state.overlayAttachedKey === key && !overlay.isConnected;
      if (isReattach && !allowReattach()) return;
      kept = moveInto(host, overlay);
      state.overlayAttachedKey = key;
    }

    if (keyChanged) {
      state.view = view;
      state.contentKey = contentKey;
      if (!state.shell) state.shell = createShell(overlay);
      startBv(state.shell, parsed, key);
      renderTabs();
      renderChartView();
      console.info(LOG, `showing the chart for ${key}`);
    } else if (!kept && state.bv && state.bv.phase === 'ready') {
      // Re-inserted rather than moved: pro.html reloads by itself and says 'ready' again (or falls back, as on
      // its first load).
      const bv = state.bv;
      bv.phase = 'loading';
      clearTimeout(bv.timer);
      bv.timer = setTimeout(guard(() => {
        if (state.bv === bv && bv.phase === 'loading') fallbackBv(bv, `no answer from the reloaded chart page within ${CHART_READY_TIMEOUT_MS / 1000} s`);
      }), CHART_READY_TIMEOUT_MS);
    }
    if (state.shell) applyShellTheme(state.shell);
  }

  // The overlay over `host` without new content (see sync: an instrument still settling). A chart of
  // another instrument is taken out (the tabs row stays), so the cover never shows the wrong market.
  function coverHost(host, key) {
    const shownKey = state.bv ? state.bv.key : null;
    if (shownKey && shownKey !== key) {
      clearOverlayContent(VIEW_PRO);
      updatePanelsInstrument(); // the Overview / Data / Feed panels don't keep showing the previous pair
    }
    claimHost(host);
    if (!state.overlay) state.overlay = createOverlay();
    const bg = themeBg();
    if (state.overlay.style.background !== bg) state.overlay.style.background = bg;
    if (state.overlay.parentNode !== host) moveInto(host, state.overlay);
  }

  // Empties the overlay (keeps the pro view's tabs row when the next content is a pro view too).
  function clearOverlayContent(nextView) {
    stopBv(state.bv);
    if (state.shell && nextView !== VIEW_PRO) removeShell();
    state.view = null;
    state.contentKey = null;
  }

  function removeOverlay() {
    clearOverlayContent(null);
    if (state.overlay) state.overlay.remove();
    state.overlay = null;
    state.overlayAttachedKey = null;
  }

  const PILL_CSS =
    'all:initial;position:absolute;top:44px;right:12px;z-index:5;display:inline-block;' +
    'box-sizing:border-box;margin:0;padding:4px 10px;border-radius:999px;' +
    'border:1px solid rgba(247,166,0,0.55);background:rgba(16,16,20,0.8);color:#f7a600;' +
    'font:600 11px/1.3 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;letter-spacing:0.2px;' +
    'white-space:nowrap;cursor:pointer;user-select:none;box-shadow:0 1px 4px rgba(0,0,0,0.35);';

  // Keep the page's (and its chart widget's) handlers from seeing presses on our own controls.
  function stopPresses(el) {
    for (const type of ['pointerdown', 'mousedown', 'touchstart']) {
      el.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
    }
  }

  function createPill(kind) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.setAttribute(ATTR_PILL, kind);
    pill.style.cssText = PILL_CSS;
    pill.textContent = kind === 'hidden' ? 'Show Pro chart' : 'No market data';
    pill.dataset.kind = kind;
    stopPresses(pill);
    pill.addEventListener('click', guard((e) => {
      e.preventDefault();
      e.stopPropagation();
      const key = state.key;
      if (!key) return;
      if (kind === 'hidden') {
        userHidden.delete(key);
      } else {
        // Retry: the Pro chart resolves and loads the instrument again.
        unsupported.delete(key);
        unsupportedSince.delete(key);
        reasonByKey.delete(key);
        pillLabelByKey.delete(key);
      }
      syncNow();
    }));
    return pill;
  }

  function attachPill(host, kind, parsed, key) {
    claimHost(host);
    if (state.pill && state.pillKind !== kind) removePill();
    if (!state.pill) {
      state.pill = createPill(kind);
      state.pillKind = kind;
    }
    const tip =
      kind === 'hidden'
        ? 'Cover this chart with the Pro chart again'
        : (reasonByKey.get(key) || `No market data for ${parsed.base}`) + ' (click to retry)';
    if (state.pill.title !== tip) state.pill.title = tip;
    const label = kind === 'hidden' ? 'Show Pro chart' : pillLabelByKey.get(key) || 'No market data';
    if (state.pill.textContent !== label) state.pill.textContent = label;
    if (state.pill.parentNode !== host) moveInto(host, state.pill);
  }

  function removePill() {
    if (state.pill) state.pill.remove();
    state.pill = null;
    state.pillKind = null;
  }

  // The "No market data" pill shows for UNSUPPORTED_PILL_MS after the key was flagged, then goes away. A
  // "Pro chart unavailable" pill stays until clicked (it is the way back to our chart on this page).
  function unsupportedPillVisible(key) {
    if (pillLabelByKey.has(key)) return true;
    let since = unsupportedSince.get(key);
    if (since === undefined) {
      since = Date.now();
      unsupportedSince.set(key, since);
      setTimeout(() => scheduleSync(0), UNSUPPORTED_PILL_MS + 50);
    }
    return Date.now() - since < UNSUPPORTED_PILL_MS;
  }

  // Back to the site's chart, with the "No market data" pill (or another label, e.g. "Pro chart unavailable").
  function markUnsupported(key, reason, label = null) {
    unsupported.add(key);
    unsupportedSince.delete(key);
    reasonByKey.set(key, reason);
    if (label) pillLabelByKey.set(key, label);
    else pillLabelByKey.delete(key);
    console.info(LOG, label ? `${label}:` : 'no market data:', key, reason);
    syncNow();
  }

  // Back to the site's chart, with the "Show Pro chart" pill.
  function showOriginal(key) {
    if (!key) return;
    userHidden.add(key);
    syncNow();
  }

  // ── 5. Pro view: tabs row, Pro chart (page main world) and panels ────────────────────────────
  //
  // The overlay holds [tabs row][body]. The body's Chart tab is a div[data-tl-chart-host] holding
  // an iframe of pro.html (src/kline.js: the Pro chart's toolbar, drawing tools, legend and bottom bar on
  // the bundled chart library, fed from the public market API by src/feed.js). The pair is resolved here first, so the
  // iframe loads exactly once per instrument; it reports {source:'tl-chart', type:'ready'}. When it
  // can't start, the site's own chart comes back with a "Pro chart unavailable" pill (fallbackBv).

  const ATTR_TABS = 'data-tl-tabs';
  const ATTR_BODY = 'data-tl-body';
  const ATTR_CHART_HOST = 'data-tl-chart-host';
  const ATTR_CHART = 'data-tl-chart'; // the pro.html iframe
  const CHART_READY_TIMEOUT_MS = 20000; // no 'ready' from pro.html by then ⇒ fallback
  const UI_FONT = '"TL Inter",Inter,-apple-system,"system-ui",Roboto,Arial,sans-serif';
  const ATTR_VIEW_FRAME = 'data-tl-view'; // the Standard and Depth views' iframes
  // The Chart tab's views, in the order shown: the simple chart ("Standard"), the Pro chart ("TradeView", the
  // default) and the depth chart. The ids are the stored chartView values (unchanged, so saved choices carry over).
  const CHART_VIEWS = [
    ['advanced', 'Standard'],
    ['standard', 'TradeView'],
    ['depth', 'Depth'],
  ];
  const TABS = [
    ['chart', 'Chart'],
    ['overview', 'Overview'],
    ['data', 'Data'],
    ['feed', 'Feed'],
  ];

  // Tabs row: 37 px tall, 15 px labels 16 px apart starting 15 px in,
  // inactive #6a6e72, active #fff with a 2 px #ff9c2f underline exactly as wide as the label.
  // The labels are Inter; without Inter on the machine the system font (SF Pro on macOS) is
  // about 8 % wider, so it is tracked -0.6 px (data-font != 'inter') to keep the Inter label widths.
  // The extension's own Inter (vendor/fonts, web-accessible) is loaded as "TL Inter" when the page's
  // CSP allows it (loadTabsFont); the system-font fallback stays for pages that block it.
  const TABS_CSS = `
    :host { all: initial; display: block; height: 37px; background: #101014; color-scheme: dark;
      --tl-off: #6a6e72; --tl-on: #ffffff; --tl-accent: #ff9c2f; }
    :host([data-theme='light']) { background: #ffffff; color-scheme: light; --tl-off: #81858c; --tl-on: #121214; }
    .row { box-sizing: border-box; display: flex; align-items: stretch; height: 37px; padding: 0 12px 0 15px;
      font-family: ${UI_FONT}; -webkit-font-smoothing: antialiased; user-select: none; }
    .tabs { display: flex; gap: 16px; min-width: 0; overflow: hidden; }
    :host(:not([data-font='inter'])) .tabs { gap: 16.5px; }
    :host(:not([data-font='inter'])) .tab { letter-spacing: -0.6px; }
    .tab, .orig { all: unset; box-sizing: border-box; cursor: pointer; white-space: nowrap; color: var(--tl-off); }
    .tab { position: relative; display: flex; align-items: center; padding-top: 2px; font-size: 15px; font-weight: 600; line-height: 18px; }
    .tab:hover, .tab[aria-selected='true'] { color: var(--tl-on); }
    .tab[aria-selected='true']::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0.5px; height: 2px; background: var(--tl-accent); }
    .tab:focus-visible, .orig:focus-visible { outline: 1px solid var(--tl-accent); outline-offset: 2px; }
    .spacer { flex: 1 1 auto; }
    .orig { align-self: center; padding: 3px 2px 3px 8px; font-size: 12px; font-weight: 500; line-height: 16px; }
    /* Standard | TradeView | Depth: 12 px labels 16 px apart, the chosen one orange */
    .views { display: flex; align-items: center; gap: 16px; margin-right: 8px; }
    .views[hidden] { display: none; }
    .view { all: unset; box-sizing: border-box; cursor: pointer; white-space: nowrap; color: var(--tl-off);
      padding-top: 2px; font-size: 12px; font-weight: 400; line-height: 12px; }
    .view:hover { color: var(--tl-on); }
    .view[aria-pressed='true'] { color: var(--tl-accent); }
    .view:focus-visible { outline: 1px solid var(--tl-accent); outline-offset: 2px; }
    .orig:hover { color: var(--tl-on); }
  `;

  let activeTab = 'chart'; // survives instrument changes and SPA navigation; a reload resets it
  let hostSeq = 0;
  const modules = new Map(); // extension path → Promise<module namespace>

  function errText(e) {
    return str((e && e.message) || e, 200);
  }

  // Dynamic import of one of our web-accessible ES modules into this (isolated) world.
  function loadModule(path) {
    let p = modules.get(path);
    if (!p) {
      p = import(chrome.runtime.getURL(path));
      modules.set(path, p);
      p.catch(() => modules.delete(path)); // a later mount may retry
    }
    return p;
  }

  // ── 5a. Shell: tabs row + body ──

  // True when the Inter font is installed (the page itself never loads it): text measured in
  // "Inter, monospace" differs from plain monospace only if Inter is there.
  let interCache = null;
  function hasInter() {
    if (interCache === null) {
      interCache = false;
      try {
        const c = document.createElement('canvas').getContext('2d');
        c.font = '600 15px monospace';
        const mono = c.measureText('Chart Overview Data Feed').width;
        c.font = '600 15px Inter, monospace';
        interCache = c.measureText('Chart Overview Data Feed').width !== mono;
      } catch (_) {}
    }
    return interCache;
  }

  // Inter for the tabs row: the extension's bundled woff2 under a private family name, so the page's
  // own fonts are untouched. Resolves false when the page's CSP (font-src) blocks the load.
  let tabsFont = null;
  function loadTabsFont() {
    if (!tabsFont) {
      tabsFont = (async () => {
        try {
          const faces = ['400', '500', '600'].map((w) => new FontFace('TL Inter', `url("${chrome.runtime.getURL(`vendor/fonts/inter-latin-${w}-normal.woff2`)}") format("woff2")`, { weight: w }));
          for (const f of faces) document.fonts.add(f);
          await Promise.all(faces.map((f) => f.load()));
          return true;
        } catch (e) {
          console.info(LOG, 'Inter could not be loaded on this page (its font policy); the tabs use the system font');
          return false;
        }
      })();
    }
    return tabsFont;
  }

  function createShell(overlay) {
    overlay.style.display = 'flex';
    overlay.style.flexDirection = 'column';

    // The tabs row lives in a shadow root so the site's CSS can't restyle it.
    const tabsEl = document.createElement('div');
    tabsEl.setAttribute(ATTR_TABS, '');
    tabsEl.style.cssText = 'flex:none;position:relative;display:block;height:37px;margin:0;padding:0;border:0;';
    if (hasInter()) tabsEl.setAttribute('data-font', 'inter');
    else loadTabsFont().then((ok) => ok && tabsEl.setAttribute('data-font', 'inter'));
    const root = tabsEl.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = TABS_CSS;
    const row = document.createElement('div');
    row.className = 'row';
    const list = document.createElement('div');
    list.className = 'tabs';
    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-label', 'Chart views');
    const buttons = new Map();
    for (const [id, label] of TABS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tab';
      b.dataset.tab = id;
      b.textContent = label;
      b.setAttribute('role', 'tab');
      list.append(b);
      buttons.set(id, b);
    }
    const spacer = document.createElement('div');
    spacer.className = 'spacer';
    const orig = document.createElement('button');
    orig.type = 'button';
    orig.className = 'orig';
    orig.textContent = 'Original';
    orig.title = "Show the site's own chart";
    const viewList = document.createElement('div');
    viewList.className = 'views';
    viewList.setAttribute('role', 'group');
    viewList.setAttribute('aria-label', 'Chart view');
    const views = new Map();
    for (const [id, label] of CHART_VIEWS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'view';
      b.dataset.view = id;
      b.textContent = label;
      viewList.append(b);
      views.set(id, b);
    }
    row.append(list, spacer, viewList, orig);
    root.append(style, row);

    const body = document.createElement('div');
    body.setAttribute(ATTR_BODY, '');
    body.style.cssText = 'position:relative;flex:1 1 auto;min-height:0;margin:0;padding:0;border:0;overflow:hidden;';
    const chartPane = document.createElement('div');
    chartPane.style.cssText = 'position:absolute;inset:0;margin:0;padding:0;border:0;';
    const panelPane = document.createElement('div');
    panelPane.style.cssText = 'position:absolute;inset:0;margin:0;padding:0;border:0;display:none;';
    body.append(chartPane, panelPane);
    overlay.append(tabsEl, body);

    stopPresses(tabsEl);
    stopPresses(panelPane);
    list.addEventListener('click', guard((e) => {
      const b = e.target.closest('button[data-tab]');
      if (b) selectTab(b.dataset.tab);
    }));
    list.addEventListener('keydown', guard((e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const ids = TABS.map((t) => t[0]);
      const next = ids[(ids.indexOf(activeTab) + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length];
      e.preventDefault();
      selectTab(next);
      buttons.get(next).focus();
    }));
    viewList.addEventListener('click', guard((e) => {
      const b = e.target.closest('button[data-view]');
      if (b) selectChartView(b.dataset.view);
    }));
    orig.addEventListener('click', guard((e) => {
      e.preventDefault();
      showOriginal(state.bv ? state.bv.key : state.key);
    }));

    return { tabsEl, buttons, viewList, views, body, chartPane, panelPane, theme: null, panels: null, panelsLoad: null };
  }

  function removeShell() {
    const sh = state.shell;
    state.shell = null;
    if (!sh) return;
    if (sh.panels) {
      try {
        sh.panels.dispose();
      } catch (e) {
        console.warn(LOG, 'panels dispose failed', e);
      }
    }
    sh.panels = null;
    sh.tabsEl.remove();
    sh.body.remove();
    if (state.overlay) state.overlay.style.display = 'block';
  }

  function applyShellTheme(sh) {
    const theme = state.settings.theme;
    if (sh.theme === theme) return;
    sh.theme = theme;
    sh.tabsEl.setAttribute('data-theme', theme);
    if (state.bv) state.bv.host.style.background = themeBg();
    if (sh.panels) sh.panels.setTheme(theme);
  }

  function selectTab(id) {
    if (!TABS.some((t) => t[0] === id)) return;
    activeTab = id;
    renderTabs();
  }

  // Chart tab: the chart pane is shown. Other tabs: the chart stays mounted (hidden, so the widget
  // keeps its size and data) under the panel pane.
  function renderTabs() {
    const sh = state.shell;
    if (!sh) return;
    for (const [id, b] of sh.buttons) {
      const on = id === activeTab;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    const chart = activeTab === 'chart';
    sh.viewList.hidden = !chart; // Standard / TradeView / Depth belong to the Chart tab
    sh.chartPane.style.visibility = chart ? 'visible' : 'hidden';
    sh.panelPane.style.display = chart ? 'none' : 'block';
    if (chart) {
      if (sh.panels) sh.panels.show(null);
      return;
    }
    ensurePanels(sh).then(guard((panels) => {
      if (panels && state.shell === sh && activeTab !== 'chart') panels.show(activeTab);
    }));
  }

  // ── Chart views (stored ids): 'advanced' = Standard (std.html), 'standard' = TradeView (the Pro chart), 'depth' ──

  function selectChartView(id) {
    if (!TL.CHART_VIEWS.includes(id) || state.settings.chartView === id) return;
    state.settings = Object.assign({}, state.settings, { chartView: id });
    renderChartView();
    TL.saveSettings({ chartView: id }).catch((e) => console.warn(LOG, 'saving the chart view failed', e));
  }

  function depthSrc(r) {
    const q = new URLSearchParams({ symbol: r.symbol, category: r.category, pd: String(r.priceDecimals), vd: String(r.volumeDecimals), base: r.baseCoin, quote: r.quoteCoin });
    return chrome.runtime.getURL('depth.html') + '?' + q;
  }

  function viewFrame(src) {
    const f = createFrame(src, ATTR_VIEW_FRAME);
    f.style.position = 'absolute';
    f.style.inset = '0';
    return f;
  }

  // Shows the chosen view in the Chart tab. The Pro chart stays loaded underneath (hidden), so
  // switching back is instant; the Standard view is kept once loaded; the depth chart exists only
  // while shown, as it streams the order book.
  function renderChartView() {
    const sh = state.shell;
    if (!sh) return;
    const view = TL.CHART_VIEWS.includes(state.settings.chartView) ? state.settings.chartView : 'standard';
    for (const [id, b] of sh.views) b.setAttribute('aria-pressed', String(id === view));
    const bv = state.bv;
    if (!bv || bv.phase === 'gone') return;
    if (view === 'advanced' && !bv.tvFrame && bv.resolved) {
      bv.tvReady = false;
      bv.tvPending = null;
      bv.tvFrame = viewFrame(chartPageSrc(bv.resolved, 'std.html', bv.iv));
      sh.chartPane.append(bv.tvFrame);
    }
    if (view === 'depth' && !bv.depthFrame && bv.resolved) {
      bv.depthFrame = viewFrame(depthSrc(bv.resolved));
      sh.chartPane.append(bv.depthFrame);
    }
    if (view !== 'depth' && bv.depthFrame) {
      bv.depthFrame.remove();
      bv.depthFrame = null;
    }
    const standard = view === 'standard';
    bv.host.style.visibility = standard ? 'visible' : 'hidden';
    if (bv.label) bv.label.style.visibility = standard || (view !== 'standard' && !bv.resolved) ? 'visible' : 'hidden';
    if (bv.tvFrame) bv.tvFrame.style.visibility = view === 'advanced' ? 'visible' : 'hidden';
  }

  function ensurePanels(sh) {
    if (sh.panels) return Promise.resolve(sh.panels);
    if (!sh.panelsLoad) {
      sh.panelsLoad = loadModule('src/panels.js')
        .then((mod) => {
          if (state.shell !== sh) return null;
          sh.panels = mod.createPanels(sh.panelPane, { theme: state.settings.theme });
          sh.panels.setInstrument(panelInstrument());
          return sh.panels;
        })
        .catch((e) => {
          console.warn(LOG, 'src/panels.js failed to load', e);
          sh.panelsLoad = null;
          return null;
        });
    }
    return sh.panelsLoad;
  }

  // What the Overview/Data/Feed panels show: the resolved market, null while resolving.
  function panelInstrument() {
    const bv = state.bv;
    if (!bv) return null;
    const r = bv.resolved;
    if (r) {
      return {
        symbol: r.symbol,
        category: r.category,
        baseCoin: r.baseCoin,
        quoteCoin: r.quoteCoin,
        priceDecimals: r.priceDecimals,
        note: r.note,
      };
    }
    if (bv.phase === 'error') return { error: 'Market data is unavailable' };
    return null;
  }

  function updatePanelsInstrument() {
    const sh = state.shell;
    if (sh && sh.panels) sh.panels.setInstrument(panelInstrument());
  }

  // ── 5b. The Pro chart of one instrument ──
  //
  // bv.phase: 'resolving' (looking the pair up) → 'loading' (pro.html created, waiting for its
  // 'ready') → 'ready'; or 'error' (lookup failed, Retry offered),
  // 'gone' (replaced). Every async step re-checks state.bv === bv.

  function newChartHost() {
    const el = document.createElement('div');
    el.setAttribute(ATTR_CHART_HOST, `tl${Date.now().toString(36)}${++hostSeq}`);
    el.style.cssText =
      'position:relative;width:100%;height:100%;margin:0;padding:0;border:0;overflow:hidden;background:' + themeBg() + ';';
    return el;
  }

  // Centred status text (and optional Retry button) over the chart pane; null text removes it.
  function setChartLabel(bv, text, onRetry) {
    if (bv.label) bv.label.remove();
    bv.label = null;
    const sh = state.shell;
    if (!sh || !text) return;
    const box = document.createElement('div');
    box.style.cssText =
      'all:initial;position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;' +
      `justify-content:center;gap:10px;pointer-events:none;font:12px/1.4 ${UI_FONT};color:#6a6e72;`;
    const p = document.createElement('div');
    p.style.cssText = 'all:initial;font:inherit;color:inherit;';
    p.textContent = text;
    box.append(p);
    if (onRetry) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Retry';
      b.style.cssText =
        'all:initial;pointer-events:auto;cursor:pointer;padding:5px 14px;border-radius:4px;background:#ff9c2f;' +
        `color:#101014;font:600 12px/1.3 ${UI_FONT};`;
      b.addEventListener('click', guard(onRetry));
      box.append(b);
    }
    sh.chartPane.append(box);
    bv.label = box;
  }

  function startBv(sh, parsed, key) {
    const bv = {
      key,
      parsed,
      phase: 'resolving',
      host: newChartHost(),
      label: null,
      chart: null, // the pro.html iframe
      tvFrame: null, // the Standard view: std.html (the simple chart), kept once loaded
      depthFrame: null, // Depth view: depth.html (only while that view is shown: it streams the order book)
      iv: null, // the Pro chart's interval (shared with the site's chart)
      siteIv: null, // the site's chart's interval when last read
      tvReady: false, // std.html said 'ready' (it takes interval messages from then on)
      tvPending: null, // an interval for std.html that came before its 'ready'
      ivPending: null, // an interval for pro.html that came before its 'ready'
      chartPicks: [], // intervals picked in pro.html, until their saves come back as settings changes
      resolved: null, // { symbol, category, priceDecimals, volumeDecimals, … }
      tvSymbol: '',
      error: '',
      timer: 0,
    };
    sh.chartPane.append(bv.host);
    state.bv = bv;
    setChartLabel(bv, 'Loading Pro chart…');
    updatePanelsInstrument();
    resolveBv(bv).catch((e) => console.warn(LOG, 'chart setup failed', e));
    return bv;
  }

  function stopBv(bv) {
    if (!bv) return;
    for (const f of [bv.tvFrame, bv.depthFrame]) if (f) f.remove();
    bv.tvFrame = bv.depthFrame = null;
    clearTimeout(bv.timer);
    bv.timer = 0;
    bv.phase = 'gone';
    bv.host.remove(); // unloads pro.html, which closes its sockets
    bv.chart = null;
    if (bv.label) bv.label.remove();
    bv.label = null;
    if (state.bv === bv) state.bv = null;
  }

  // Lookup failed (network); the Chart tab offers a retry.
  function showBvError(bv, message) {
    bv.phase = 'error';
    bv.error = message;
    setChartLabel(bv, message, () => {
      state.contentKey = null; // the next sync rebuilds the chart for the same instrument
      syncNow();
    });
    updatePanelsInstrument();
  }

  // The Pro chart could not start on this page: the site's own chart comes back, with a "Pro chart unavailable"
  // pill that stays until clicked (a click tries again). When another view (Standard, Depth) is on screen it stays,
  // and the TradeView view shows the error with a Retry instead.
  function fallbackBv(bv, reason) {
    if (state.bv !== bv || bv.phase === 'gone' || bv.phase === 'error') return;
    clearTimeout(bv.timer);
    bv.timer = 0;
    if (state.settings.chartView !== 'standard' && bv.resolved) {
      console.warn(LOG, `TradeView chart unavailable (${reason}); the other views stay`);
      showBvError(bv, 'The TradeView chart could not start on this page');
      return;
    }
    console.warn(LOG, `Pro chart unavailable (${reason}); showing the site's own chart`);
    markUnsupported(bv.key, `Pro chart unavailable on this page: ${reason}`, 'Pro chart unavailable');
  }

  // Number of decimals in a step such as "0.001", "0.5", "1" or "1e-8".
  function decimalsOf(value) {
    const s = String(value).toLowerCase();
    const exp = s.indexOf('e-');
    if (exp >= 0) return Number(s.slice(exp + 2)) + decimalsOf(s.slice(0, exp));
    const frac = s.split('.')[1] || '';
    return frac.replace(/0+$/, '').length;
  }

  function intIn(v, min, max) {
    const n = Number(v);
    return Number.isInteger(n) && n >= min && n <= max ? n : null;
  }

  // Price/volume precision of a market (src/market.js getInstrumentDetails; defaults on failure).
  async function instrumentDetails(mod, r) {
    if (intIn(r.priceDecimals, 0, 16) !== null) return r;
    try {
      const d = await mod.getInstrumentDetails(r.category, r.symbol);
      if (d && typeof d === 'object') return d;
    } catch (e) {
      console.warn(LOG, 'instrument details unavailable', e);
    }
    return {};
  }

  // What pro.html is told about the market (validated; it validates again).
  function buildResolved(r, d) {
    const linear = r.category === 'linear';
    const tick = d.tickSize || r.tickSize;
    let priceDecimals = intIn(d.priceDecimals, 0, 16);
    if (priceDecimals === null) priceDecimals = tick ? Math.min(decimalsOf(tick), 16) : 2;
    const volumeDecimals = intIn(d.volumeDecimals, 0, 16);
    const coin = (v, fb) => (typeof v === 'string' && /^[A-Z0-9]{1,30}$/.test(v) ? v : fb);
    // The price step ("0.10" on BTCUSDT, which prints 2 decimals): the position tools count ticks in it.
    const tickText = tick === null || tick === undefined ? '' : String(tick);
    const tickSize = /^\d{1,12}(\.\d{1,18})?$/.test(tickText) && Number(tickText) > 0 ? tickText : null;
    return {
      symbol: str(r.symbol, 40),
      category: linear ? 'linear' : 'spot',
      baseCoin: coin(d.baseCoin, String(r.symbol).replace(/USDT$/, '')),
      quoteCoin: coin(d.quoteCoin, 'USDT'),
      priceDecimals,
      volumeDecimals: volumeDecimals === null ? 2 : volumeDecimals,
      tickSize,
      note: str(r.note),
    };
  }

  async function resolveBv(bv) {
    const alive = () => state.bv === bv && !state.dead;
    let mod;
    try {
      mod = await loadModule('src/market.js');
    } catch (e) {
      if (alive()) fallbackBv(bv, `src/market.js failed to load: ${errText(e)}`);
      return;
    }
    if (!alive()) return;

    const { base, market } = bv.parsed;
    let r;
    try {
      r = await mod.resolveSymbol({ base, market });
    } catch (e) {
      if (!alive()) return;
      console.warn(LOG, 'resolveSymbol failed', e);
      showBvError(bv, `Could not look up ${base} in the market data`);
      return;
    }
    if (!alive()) return;
    if (!r) {
      const wanted = market === 'perp' ? 'perpetual' : 'spot';
      markUnsupported(bv.key, `The market data has no USDT ${wanted} or ${wanted === 'spot' ? 'perpetual' : 'spot'} market for ${base}`);
      return;
    }

    const details = await instrumentDetails(mod, r);
    if (!alive()) return;
    bv.resolved = buildResolved(r, details);
    bv.tvSymbol = str(r.tvSymbol || mod.tvSymbolFor(bv.resolved.symbol, bv.resolved.category), 80);
    resolvedByKey.set(bv.key, {
      symbol: bv.resolved.symbol,
      category: bv.resolved.category,
      tvSymbol: bv.tvSymbol,
      note: bv.resolved.note,
    });
    reasonByKey.delete(bv.key);
    updatePanelsInstrument();
    loadChart(bv);
    renderChartView();
  }

  function chartPageSrc(resolved, page = 'pro.html', interval = null) {
    const q = new URLSearchParams({
      symbol: resolved.symbol,
      category: resolved.category,
      pd: String(resolved.priceDecimals),
      vd: String(resolved.volumeDecimals),
    });
    if (resolved.tickSize) q.set('ts', resolved.tickSize);
    q.set('mirror', '1');
    const iv = interval || readSiteInterval();
    if (iv) q.set('iv', iv);
    return chrome.runtime.getURL(page) + '?' + q;
  }

  // The chart itself: pro.html in an iframe (created once per instrument, so it loads once).
  // The Pro chart opens at the site chart's interval, so it waits (up to SITE_IV_WAIT_MS) for that chart to show
  // its interval; without it, it opens at the saved one and follows the site's chart once it is there.
  const SITE_IV_WAIT_MS = 2500;
  function loadChart(bv, waited = 0) {
    bv.phase = 'loading';
    const site = TL.siteFor(location.hostname);
    if (site && site.sharedInterval && !readSiteInterval() && waited < SITE_IV_WAIT_MS) {
      bv.timer = setTimeout(guard(() => {
        if (state.bv === bv && bv.phase === 'loading' && !bv.chart) loadChart(bv, waited + 100);
      }), 100);
      return;
    }
    const f = createFrame(chartPageSrc(bv.resolved), ATTR_CHART);
    bv.host.append(f);
    bv.chart = f;
    setChartLabel(bv, null); // pro.html shows its own loading state
    bv.timer = setTimeout(guard(() => {
      if (state.bv === bv && bv.phase === 'loading') fallbackBv(bv, `no answer from the chart page within ${CHART_READY_TIMEOUT_MS / 1000} s`);
    }), CHART_READY_TIMEOUT_MS);
  }

  // pro.html is up (its own loading/error states take over from here).
  function onChartReady(bv) {
    if (state.bv !== bv || (bv.phase !== 'loading' && bv.phase !== 'ready')) return;
    const first = bv.phase === 'loading';
    bv.phase = 'ready';
    clearTimeout(bv.timer);
    bv.timer = 0;
    setChartLabel(bv, null);
    if (first) console.info(LOG, 'chart ready for', bv.key, '→', bv.resolved.symbol);
  }

  // ── 6. Sync: make the DOM match the desired state ────────────────────────────────────────────

  // After an SPA navigation to a URL without a symbol, the site briefly shows the previously viewed
  // contract's title, so an instrument read from the title only counts once it has held for
  // TITLE_SETTLE_MS (until then the page counts as waiting, and the poll tick re-checks it).
  // URL-derived instruments always count at once.
  function titleKeySettled(parsed, key) {
    if (!parsed || !parsed.fromTitle) {
      titleKey = null;
      return true;
    }
    const now = Date.now();
    if (key !== titleKey) {
      titleKey = key;
      titleKeySince = now;
    }
    return now - titleKeySince >= TITLE_SETTLE_MS;
  }

  function sync() {
    if (state.dead || !state.ready) return;
    if (location.href !== state.href) state.navAt = Date.now();
    state.href = location.href;
    state.title = document.title;

    const site = siteFromHostname(location.hostname);
    const parsed = parsePage(location, state.title);
    const key = parsed ? instrumentKey(parsed) : null;
    if (key !== state.key) {
      // a Pro chart that could not start on one pair is tried again on the next (or when coming back to it)
      for (const k of [...pillLabelByKey.keys()]) {
        if (k === key) continue;
        unsupported.delete(k);
        unsupportedSince.delete(k);
        reasonByKey.delete(k);
        pillLabelByKey.delete(k);
      }
    }
    state.key = key;
    const settled = titleKeySettled(parsed, key);

    const s = state.settings;
    const wanted = !!(s.enabled && site && parsed);
    let host = null;
    if (wanted && settled) {
      host = findChartHost();
      // Keep a host we already decorate while it is merely hidden (the site flipped to a depth or
      // info tab), so the Pro chart is not reloaded every time the user switches tabs. A host that
      // is still visible without its chart is showing something else, which must not be covered.
      if (!host && state.host && state.host.isConnected && !visibleRect(state.host)) host = state.host;
    }

    // While an instrument read from the page title settles (an SPA move to a page without one in its address,
    // e.g. spot → futures from the site's menu), the site's own chart would show for about a second: our
    // overlay covers it meanwhile (still showing the previous chart, or empty), and the chart follows.
    // Likewise right after an in-page navigation away from a chart of ours (spot ⇄ futures from the site's menu):
    // the next page's chart box is covered as soon as it appears, before the site's chart mounts in it, and
    // while the page's instrument can't be read yet (the title still the previous page's). Not on a first page
    // load, whose server-rendered chart box must stay untouched until the site has hydrated it.
    const justNavigated = state.shownChart && Date.now() - state.navAt < NAV_COVER_MS;
    let cover = null;
    if (wanted && !settled && !userHidden.has(key) && !unsupported.has(key)) {
      cover = findChartHost({ early: true }) || (state.host && state.host.isConnected ? state.host : null);
    } else if (justNavigated && s.enabled && site && (!parsed || (wanted && !host)) && !userHidden.has(key) && !unsupported.has(key)) {
      cover = findChartHost({ early: true });
    }

    let want = 'none'; // 'chart' | 'hidden' | 'unsupported' | 'none'
    if (host) {
      if (unsupported.has(key)) want = unsupportedPillVisible(key) ? 'unsupported' : 'none';
      else if (userHidden.has(key)) want = 'hidden';
      else want = 'chart';
    }

    if (want === 'chart') {
      removePill();
      attachOverlay(host, parsed, key);
      state.shownChart = true;
    } else if (cover) {
      removePill();
      coverHost(cover, key);
    } else {
      removeOverlay();
      if (want === 'none') removePill();
      else attachPill(host, want, parsed, key);
    }
    if (!state.overlay && !state.pill) releaseHost();

    state.phase = state.host ? 'attached' : wanted && !host ? 'waiting' : 'idle';
    // Drop the mutation records our own DOM writes just produced so the observer never loops.
    if (observer) observer.takeRecords();
  }

  function safeSync() {
    try {
      sync();
    } catch (e) {
      console.warn(LOG, 'sync failed', e);
    }
  }

  // Debounced (trailing SYNC_DEBOUNCE_MS, but at most SYNC_MAX_WAIT_MS after the first request).
  function scheduleSync(delay = SYNC_DEBOUNCE_MS) {
    if (state.dead) return;
    const now = Date.now();
    if (!syncTimer) syncFirstRequestAt = now;
    const due = Math.min(now + delay, syncFirstRequestAt + SYNC_MAX_WAIT_MS);
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = 0;
      safeSync();
    }, Math.max(0, due - now));
  }

  function syncNow() {
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = 0;
    }
    safeSync();
  }

  // ── 7. Triggers: DOM mutations, URL polling, settings ───────────────────────────────────────

  // Our overlay/pill was removed or moved by the page, or the host itself left the document.
  function needsRepair() {
    const host = state.host;
    if (!host) return false;
    if (!host.isConnected) return true;
    if (state.overlay && state.overlay.parentNode !== host && Date.now() >= reattachBlockedUntil) return true;
    if (state.pill && state.pill.parentNode !== host) return true;
    return false;
  }

  function onMutations(records) {
    if (state.dead || !state.ready) return;
    // The title can carry the symbol (the site's futures fallback). It also changes on every price
    // tick, so only sync when it actually changes the parsed instrument.
    if (document.title !== state.title) {
      state.title = document.title;
      const p = parsePage(location, state.title);
      if ((p ? instrumentKey(p) : null) !== state.key) return scheduleSync();
    }
    if (state.phase === 'attached') {
      // Steady state: only our own nodes (or the host) disappearing matters; the poll tick
      // re-validates everything else twice a second.
      if (needsRepair()) scheduleSync(WAITING_SYNC_MS); // e.g. the page navigated away under it: cover the next one fast
      return;
    }
    if (state.phase !== 'waiting') return; // idle: nothing on the page can change the outcome
    // Waiting for the site's chart to appear: react to any mutation that is not ours.
    for (const r of records) {
      if (isOwnNode(r.target)) continue;
      let ours = true;
      for (const n of r.addedNodes) if (!isOwnRoot(n)) { ours = false; break; }
      if (ours) for (const n of r.removedNodes) if (!isOwnRoot(n)) { ours = false; break; }
      if (!ours) return scheduleSync(WAITING_SYNC_MS);
    }
  }

  function extensionAlive() {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  function tick() {
    if (!extensionAlive()) return teardown('extension was reloaded or removed');
    if (location.href !== state.href) return scheduleSync(0); // SPA navigation (pushState)
    followSiteInterval();
    // While a chart is wanted, re-validate host choice, host styles and visibility (charts can grow
    // from 0x0 to full size, or be swapped, without a childList mutation we would notice).
    if (state.phase !== 'idle') scheduleSync(0);
  }

  // ── 8. Messages ─────────────────────────────────────────────────────────────────────────────

  function str(v, max = 300) {
    if (v === undefined || v === null) return '';
    return String(v).slice(0, max);
  }

  // Our pro.html or std.html iframe (both the sending window and its origin must match).
  function onWindowMessage(event) {
    if (!EXT_ORIGIN || event.origin !== EXT_ORIGIN || event.source === window) return;
    const bv = state.bv;
    if (bv && bv.chart && event.source === bv.chart.contentWindow) {
      const d = event.data;
      if (!d || typeof d !== 'object' || d.source !== 'tl-chart') return;
      if (d.type === 'ready') {
        const pending = bv.ivPending;
        bv.ivPending = null;
        const at = typeof d.interval === 'string' && TL.TV_INTERVALS.some((i) => i.code === d.interval) ? d.interval : null;
        // first 'ready': the chart's interval is ours; a reloaded chart (re-inserted frame) reports the one in its
        // address, which may be old: it gets the current one instead
        const want = pending || (bv.readyOnce ? bv.iv : null);
        if (at && !bv.readyOnce) bv.iv = at;
        bv.readyOnce = true;
        onChartReady(bv);
        if (want && want !== at) shareInterval(bv, want, { toChart: true });
        followSiteInterval();
      } else if (d.type === 'interval' && TL.TV_INTERVALS.some((i) => i.code === d.code)) {
        bv.chartPicks.push({ code: d.code, at: Date.now() }); // its save comes back as a settings change: see init
        shareInterval(bv, d.code, { toSite: true });
      } else if (d.type === 'failed') fallbackBv(bv, `the chart page failed: ${str(d.reason, 200) || 'unknown reason'}`);
      return;
    }
    if (bv && bv.tvFrame && event.source === bv.tvFrame.contentWindow) {
      const d = event.data;
      if (!d || typeof d !== 'object' || d.source !== 'tl-chart') return;
      if (d.type === 'ready') {
        bv.tvReady = true;
        const pending = bv.tvPending;
        bv.tvPending = null;
        const at = TL.TV_INTERVALS.some((i) => i.code === d.interval) ? d.interval : null;
        const want = pending || bv.iv;
        if (want && want !== at) bv.tvFrame.contentWindow.postMessage({ source: 'tl-content', type: 'interval', code: want }, EXT_ORIGIN);
      } else if (d.type === 'interval' && TL.TV_INTERVALS.some((i) => i.code === d.code)) {
        // picked in the Standard view: the Pro chart and the site's chart follow, and it is saved as the choice
        // (that save comes back as a settings change: it is ours, see init)
        bv.chartPicks.push({ code: d.code, at: Date.now() });
        shareInterval(bv, d.code, { toChart: true, toSite: true });
        TL.saveSettings({ tvInterval: d.code }).catch((e) => console.warn(LOG, 'saving the interval failed', e));
      } else if (d.type === 'failed') {
        console.warn(LOG, `the Standard view failed: ${str(d.reason, 200) || 'unknown reason'}`);
      }
      return;
    }
  }

  // True when the overlay currently shows (or is loading) the chart of `key`.
  function overlayShows(key) {
    if (!state.overlay || !state.overlay.isConnected) return false;
    return !!state.bv && state.bv.key === key;
  }

  function buildStatus() {
    const site = siteFromHostname(location.hostname);
    const parsed = parsePage(location, document.title);
    const key = parsed ? instrumentKey(parsed) : null;
    const s = state.settings;
    const bv = state.bv && state.bv.key === key ? state.bv : null;
    let status;
    if (!s.enabled) status = 'disabled';
    else if (!parsed) status = 'no-symbol';
    else if (unsupported.has(key)) status = 'unsupported';
    else if (userHidden.has(key)) status = 'hidden';
    else if (overlayShows(key)) status = bv && bv.phase === 'error' ? 'error' : 'active';
    else status = 'no-chart';
    const res = key ? resolvedByKey.get(key) : undefined;
    let tvSymbol = (res && res.tvSymbol) || null;
    let note = (res && res.note) || null;
    if (bv && status === 'active') {
      // The popup reads a missing tvSymbol as "Loading Pro chart…".
      if (bv.phase !== 'ready') tvSymbol = null;
    } else if (bv && status === 'error') {
      note = bv.error || null;
    }
    return {
      site,
      base: parsed ? parsed.base : null,
      quote: parsed ? parsed.quote : null,
      market: parsed ? parsed.market : null,
      status,
      symbol: (res && res.symbol) || null,
      tvSymbol,
      note,
      reason: (key && reasonByKey.get(key)) || null,
      label: (key && pillLabelByKey.get(key)) || null,
    };
  }

  // Popup requests. Always answered synchronously (the listener never returns true).
  function onRuntimeMessage(msg, sender, sendResponse) {
    try {
      if (!msg || typeof msg !== 'object') return false;
      if (sender && sender.id && sender.id !== chrome.runtime.id) return false;
      if (msg.type === 'tl:status') {
        syncNow(); // make the answer reflect the current URL/DOM, not a pending sync
        sendResponse(buildStatus());
      } else if (msg.type === 'tl:show') {
        const parsed = parsePage(location, document.title);
        const key = parsed ? instrumentKey(parsed) : null;
        if (key) {
          userHidden.delete(key);
          unsupported.delete(key);
          unsupportedSince.delete(key);
          reasonByKey.delete(key);
        }
        if (state.bv && state.bv.phase === 'error') state.contentKey = null; // retry the Pro view's lookup
        syncNow();
        sendResponse({ ok: true });
      }
    } catch (e) {
      console.warn(LOG, 'message handling failed', e);
    }
    return false;
  }

  // ── 9. Lifecycle ────────────────────────────────────────────────────────────────────────────

  // Wraps a callback so nothing ever throws into the page.
  function guard(fn) {
    return function (...args) {
      try {
        return fn.apply(this, args);
      } catch (e) {
        console.warn(LOG, e);
        return undefined;
      }
    };
  }

  const onWindowMessageGuarded = guard(onWindowMessage);
  const onNavigation = guard(() => scheduleSync(0));

  // The extension was reloaded/removed: this orphaned script can no longer talk to it, and the
  // chart pages' URLs are dead, so restore the site's chart and stop.
  function teardown(reason) {
    if (state.dead) return;
    state.dead = true;
    clearTimeout(syncTimer);
    clearInterval(pollTimer);
    if (observer) observer.disconnect();
    window.removeEventListener('message', onWindowMessageGuarded);
    window.removeEventListener('popstate', onNavigation);
    try {
      if (window.navigation) window.navigation.removeEventListener('currententrychange', onNavigation);
    } catch (_) {
      /* ignore */
    }
    try {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch (_) {
      /* context already gone */
    }
    removeOverlay(); // also unloads pro.html
    removePill();
    releaseHost();
    console.info(LOG, 'stopped:', reason);
  }

  function init() {
    EXT_ORIGIN = new URL(chrome.runtime.getURL('')).origin;

    // Leftovers from an earlier, orphaned instance of this script.
    for (const n of document.querySelectorAll(OWN_SELECTOR)) n.remove();

    window.addEventListener('message', onWindowMessageGuarded);
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
    TL.onSettingsChanged(guard((settings) => {
      const ivPicked = settings.tvInterval !== state.settings.tvInterval;
      state.settings = settings;
      if (ivPicked && state.bv) {
        // The Pro chart saves each interval picked in it: that save, coming back here (in order, a moment later),
        // is not a new choice — the chart and the site's chart have it already (or a newer pick), and sending it
        // back to the chart after a quicker second pick would step it back. Anything else is another tab's chart:
        // share it; saves of the chart's picks still to come are then later
        // choices than it, so they are shared too.
        const bv = state.bv;
        const now = Date.now();
        bv.chartPicks = bv.chartPicks.filter((pk) => now - pk.at < 10000);
        const i = bv.chartPicks.findIndex((pk) => pk.code === settings.tvInterval);
        if (i >= 0) bv.chartPicks.splice(0, i + 1);
        else {
          bv.chartPicks = [];
          shareInterval(bv, settings.tvInterval, { toChart: true, toSite: true });
        }
      }
      renderChartView(); // Standard / TradeView / Depth chosen here or in another tab
      syncNow(); // turning the extension off restores the original chart at once
    }));

    observer = new MutationObserver(guard(onMutations));
    observer.observe(document.documentElement, { childList: true, subtree: true });

    // Polling is the reliable SPA-navigation signal; popstate and the Navigation API (when the
    // browser exposes it to content scripts) just make it react faster.
    pollTimer = setInterval(guard(tick), POLL_MS);
    window.addEventListener('popstate', onNavigation);
    try {
      if (window.navigation && typeof window.navigation.addEventListener === 'function') {
        window.navigation.addEventListener('currententrychange', onNavigation);
      }
    } catch (_) {
      /* optional */
    }

    TL.loadSettings().then(
      guard((settings) => {
        state.settings = settings;
        state.ready = true;
        syncNow();
      })
    );
  }

  try {
    init();
  } catch (e) {
    console.warn(LOG, 'init failed', e);
  }
})();
