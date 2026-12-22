// The live pages and services the e2e tests use. Addresses live here and in the extension's own config
// (src/sites.js for the sites, src/market.js for the market data), nowhere else in the tests.
export { REST_HOSTS, WS_HOSTS, WEB_HOST, CHART_EXCHANGE } from '../../src/market.js';
import { REST_HOSTS, WS_HOSTS } from '../../src/market.js';

// The embedded chart widget versions before 1.3 loaded (no longer used: e2e-pro checks nothing requests it).
export const WIDGET_URL = 'https://s.tradingview.com/widgetembed/';

export const SITE = 'https://coinswitch.co'; // site1 in src/sites.js
export const sitePage = (path) => SITE + path;
export const futuresPage = (symbol) => `${SITE}/pro/futures-perpetual/${symbol}`;

export const SITE2 = 'https://coindcx.com'; // site2 in src/sites.js
export const site2Futures = (base) => `${SITE2}/futures/B-${base}_USDT`;
export const site2Spot = (pair) => `${SITE2}/trade/${pair}`;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Matches a request to the market data API (REST) or stream.
export const REST_URL_RE = new RegExp(`^(${REST_HOSTS.map(esc).join('|')})/`);
export const API_URL_RE = new RegExp(`(${[...REST_HOSTS, ...WS_HOSTS].map((h) => esc(h.replace(/^\w+:\/\//, ''))).join('|')})`);
// Chrome's Network.setBlockedURLs patterns for every market data host.
export const API_BLOCK_PATTERNS = [...REST_HOSTS, ...WS_HOSTS].map((h) => `*${h.replace(/^\w+:\/\//, '')}*`);
// The names in those addresses (site, market data, widget): no text the extension shows should contain them.
export const ORG_WORDS = new RegExp([SITE, ...REST_HOSTS, ...WS_HOSTS, WIDGET_URL].map((u) => new URL(u.replace(/^wss:/, 'https:')).hostname.split('.').slice(-2)[0]).filter((w, i, a) => a.indexOf(w) === i).join('|'), 'i');
