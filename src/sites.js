// TradeEyeShot — the trading sites it works on. Everything that addresses a particular site lives here
// (plus manifest.json's site list, which Chrome needs to know where to run): which hosts belong to it,
// how to read the instrument a page shows from its address (or title), and which extras apply there.
// To support another site, add an entry here and its hosts to manifest.json.
//
// Classic script: loaded after src/defaults.js wherever pages are parsed (content scripts, popup), and
// importable by the unit tests. Everything hangs off globalThis.TL.
(function () {
  'use strict';

  const TL = (globalThis.TL = globalThis.TL || {});

  function safeDecode(s) {
    try {
      return decodeURIComponent(s);
    } catch (_) {
      return s;
    }
  }

  function pathSegments(pathname) {
    return String(pathname || '').split('/').filter(Boolean).map(safeDecode);
  }

  // site1. Futures: /pro/futures-perpetual/<BASE><QUOTE> (SOLINR, 1000PEPEINR, SHIB1000INR, BTCUSDT; the
  // lazy base group keeps multipliers on the base: SHIB1000INR → SHIB1000 + INR), with the page title as
  // the fallback on a futures page without a symbol ("SOL/USDT Futures | 94.98 — …"). Spot:
  // /pro/<base>-<quote>/…; requiring the "-quote" form skips portfolio, options, wallet, …
  const S1_FUTURES_SYMBOL = /^([A-Z0-9]+?)(INR|USDT|USDC)$/i;
  const S1_FUTURES_TITLE = /^\s*([A-Z0-9]+)\s*\/\s*(USDT|INR|USDC)\b/;
  const S1_SPOT_PATH = /^\/pro\/([a-z0-9]+)-(inr|usdt|usdc|btc|eth)(?:\/|$)/i;

  function parseSite1(pathname, title) {
    const segs = pathSegments(pathname);
    if (!segs.length || segs[0].toLowerCase() !== 'pro') return null;
    if ((segs[1] || '').toLowerCase() === 'futures-perpetual') {
      const m = S1_FUTURES_SYMBOL.exec(segs[2] || '');
      if (m) return { base: m[1], quote: m[2], market: 'perp' };
      const t = S1_FUTURES_TITLE.exec(title || '');
      return t ? { base: t[1], quote: t[2], market: 'perp', fromTitle: true } : null;
    }
    const s = S1_SPOT_PATH.exec(String(pathname || ''));
    return s ? { base: s[1], quote: s[2], market: 'spot' } : null;
  }

  // site2. Futures: /futures/B-<BASE>_<QUOTE> (B-BTC_USDT, B-1000PEPE_USDT), with the page title as the fallback
  // ("44,751.8 | B-BTC_USDT Perpetual | …"). Spot: /trade/<BASE><QUOTE> (BTCINR, ETHUSDT, SOLBTC; the lazy base
  // group keeps the longest quote off the base: BTCUSDT → BTC + USDT).
  const S2_FUTURES_SYMBOL = /^B-([A-Z0-9]+)_(USDT|INR|USDC)$/i;
  const S2_FUTURES_TITLE = /\bB-([A-Z0-9]+)_(USDT|INR|USDC)\b/;
  const S2_SPOT_SYMBOL = /^([A-Z0-9]+?)(INR|USDT|USDC|BTC|ETH)$/i;

  function parseSite2(pathname, title) {
    const segs = pathSegments(pathname);
    if (segs.length < 1) return null;
    const head = segs[0].toLowerCase();
    if (head === 'futures') {
      const m = S2_FUTURES_SYMBOL.exec(segs[1] || '');
      if (m) return { base: m[1], quote: m[2], market: 'perp' };
      const t = S2_FUTURES_TITLE.exec(title || '');
      return t ? { base: t[1], quote: t[2], market: 'perp', fromTitle: true } : null;
    }
    if (head === 'trade' && segs.length === 2) {
      const m = S2_SPOT_SYMBOL.exec(segs[1]);
      return m ? { base: m[1], quote: m[2], market: 'spot' } : null;
    }
    return null;
  }

  // Per site: hosts; parse(pathname, title) → { base, quote, market: 'perp'|'spot', fromTitle? } | null;
  // chartContainer: the id of the element the site's chart widget mounts in (our cover goes over it);
  // chartFrame: the site's chart iframe (id, name or address), for when that container is missing;
  // sharedInterval: the site's chart is a frame of the page's own origin, so its interval can be read and set
  // (src/content.js 2b); a chart served from another origin keeps its own and ours keeps the saved one;
  // themePaths: the pages the page theme (src/look.js, src/look-book.js, written for that site's markup) applies to.
  const SITES = Object.freeze([
    Object.freeze({
      id: 'site1',
      hosts: Object.freeze(['coinswitch.co']),
      parse: parseSite1,
      chartContainer: 'chart_container',
      chartFrame: /tradingview|charting_library|tv_chart/i,
      sharedInterval: true,
      themePaths: /^\/pro(\/|$)/,
    }),
    Object.freeze({
      id: 'site2',
      hosts: Object.freeze(['coindcx.com']),
      parse: parseSite2,
      chartContainer: 'tv_chart_container',
      chartFrame: /^https:\/\/charts\.coindcx\.com\//i,
      sharedInterval: false,
      themePaths: null,
    }),
  ]);

  // The site a hostname belongs to (the host itself or any subdomain of it), or null.
  function siteFor(hostname) {
    const h = String(hostname || '').toLowerCase();
    return SITES.find((s) => s.hosts.some((x) => h === x || h.endsWith('.' + x))) || null;
  }

  // The site of an https URL, or null.
  function siteForUrl(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' ? siteFor(u.hostname) : null;
    } catch (_) {
      return null;
    }
  }

  // True when `url` (e.g. a stylesheet's address) is served by one of `site`'s hosts.
  function isSiteUrl(site, url) {
    const s = siteForUrl(url);
    return !!site && s === site;
  }

  TL.SITES = SITES;
  TL.siteFor = siteFor;
  TL.siteForUrl = siteForUrl;
  TL.isSiteUrl = isSiteUrl;
})();
