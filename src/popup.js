// TradeEyeShot popup: master switch, live status of the active tab, and chart settings.
//
// Settings are read/written only through the shared TL API (src/defaults.js, loaded first as a
// classic script). The tab status comes from the content script via chrome.tabs.sendMessage
// ({type:'tl:status'} / {type:'tl:show'}), polled while the popup is open.

const TL = globalThis.TL;


const POLL_MS = 1000;
const MESSAGE_TIMEOUT_MS = 1500;
// The content script debounces its sync (~150 ms) after a settings change; look again shortly after.
const REFRESH_AFTER_CHANGE_MS = 350;
const ERROR_VISIBLE_MS = 4000;

const NO_PAGE_TEXT = 'Open a trading page of a supported site';

const $ = (id) => document.getElementById(id);
const els = {
  enabled: $('enabled'),
  controls: $('controls'),
  pair: $('pair'),
  pairText: $('pair-text'),
  pairTargetWrap: $('pair-target-wrap'),
  pairTarget: $('pair-target'),
  statusDot: $('status-dot'),
  statusText: $('status-text'),
  statusDetail: $('status-detail'),
  showBtn: $('show-btn'),
  modeRadios: Array.from(document.querySelectorAll('input[name="mode"]')),
  interval: $('interval'),
  intervalField: $('interval-field'),
  theme: $('theme'),
  spotTarget: $('spotTarget'),
  showMark: $('showMark'),
  proTheme: $('proTheme'),
  markRow: $('mark-row'),
  error: $('error'),
};

let settings = TL.mergeSettings(null); // what the controls currently show
let pendingSaves = 0; // while > 0, ignore storage events (they may be stale relative to the UI)
let saveChain = Promise.resolve(); // serialises saves: saveSettings is load-then-set, so overlaps would lose edits
let statusBusy = false;
let statusTabId = null; // tab the last status reply came from (target of "Show Pro chart")
let refreshTimer = 0;
let errorTimer = 0;

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

// Pro mode has its own interval list (the Pro chart's interval bar, incl. 1s), stored as tvInterval.
function intervalBinding(s) {
  return s.mode === 'pro'
    ? { list: 'tv', items: TL.TV_INTERVALS, key: 'tvInterval' }
    : { list: 'std', items: TL.INTERVALS, key: 'interval' };
}

function renderIntervalOptions(binding) {
  if (els.interval.dataset.list === binding.list) return;
  els.interval.replaceChildren(...binding.items.map(({ code, label }) => new Option(label, code)));
  els.interval.dataset.list = binding.list;
}

function renderSettings() {
  const s = settings;
  els.enabled.checked = s.enabled;
  els.controls.disabled = !s.enabled; // greys out every chart control at once
  for (const radio of els.modeRadios) radio.checked = radio.value === s.mode;
  const binding = intervalBinding(s);
  renderIntervalOptions(binding);
  els.interval.value = s[binding.key];
  els.intervalField.title =
    s.mode === 'pro'
      ? 'Interval of the Pro chart (also changed by its own interval bar)'
      : s.mode === 'widget'
        ? 'Starting interval of the widget chart'
        : 'Candle interval of the Native chart';
  els.theme.value = s.theme;
  els.spotTarget.value = s.spotTarget;
  els.showMark.checked = Boolean(s.showMark);
  els.proTheme.checked = Boolean(s.proTheme);
  els.markRow.classList.toggle('is-inactive', s.mode === 'widget');
  els.markRow.title =
    s.mode === 'widget'
      ? 'Used by the Pro and Native charts (perpetuals), not by the widget chart'
      : 'Orange mark-price line on perpetuals';
}

// Same merge rules as TL.saveSettings, applied locally so the UI updates immediately.
function applyPatch(base, patch) {
  return TL.mergeSettings(Object.assign({}, base, patch));
}

function save(patch) {
  settings = applyPatch(settings, patch);
  renderSettings();
  pendingSaves++;
  saveChain = saveChain
    .then(() => TL.saveSettings(patch))
    .catch((err) => {
      console.warn(TL.LOG_PREFIX, 'saving settings failed', err);
      showError(`Couldn't save: ${errorMessage(err)}`);
    })
    .finally(() => {
      pendingSaves--;
      if (pendingSaves === 0) reloadSettings(); // pick up the stored truth, incl. changes made elsewhere meanwhile
      scheduleStatusRefresh(REFRESH_AFTER_CHANGE_MS);
    });
}

async function reloadSettings() {
  const fresh = await TL.loadSettings(); // never throws (falls back to defaults)
  if (pendingSaves > 0) return; // a newer edit started while loading; its own completion reloads
  settings = fresh;
  renderSettings();
}

// Changes made outside the popup (e.g. chart.html's header buttons or the Pro chart's toolbar).
function onStoredSettingsChanged(next) {
  if (pendingSaves > 0) return;
  settings = next;
  renderSettings();
  scheduleStatusRefresh(REFRESH_AFTER_CHANGE_MS);
}

function bindControls() {
  els.enabled.addEventListener('change', () => save({ enabled: els.enabled.checked }));
  for (const radio of els.modeRadios) {
    radio.addEventListener('change', () => {
      if (radio.checked) save({ mode: radio.value });
    });
  }
  els.interval.addEventListener('change', () => save({ [intervalBinding(settings).key]: els.interval.value }));
  els.theme.addEventListener('change', () => save({ theme: els.theme.value }));
  els.spotTarget.addEventListener('change', () => save({ spotTarget: els.spotTarget.value }));
  els.showMark.addEventListener('change', () => save({ showMark: els.showMark.checked }));
  els.proTheme.addEventListener('change', () => save({ proTheme: els.proTheme.checked }));
  els.showBtn.addEventListener('click', onShowClick);
}

// ---------------------------------------------------------------------------------------------
// Active-tab status
// ---------------------------------------------------------------------------------------------

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab && typeof tab.id === 'number' && tab.id !== chrome.tabs.TAB_ID_NONE ? tab : null;
}

// Messages the content script in the tab's top frame. Rejects when there is no receiver
// (chrome.runtime.lastError: "Receiving end does not exist"), on an empty reply, or on timeout.
function sendToTab(tabId, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No reply from the page')), MESSAGE_TIMEOUT_MS);
    try {
      chrome.tabs.sendMessage(tabId, message, { frameId: 0 }, (response) => {
        clearTimeout(timer);
        const lastError = chrome.runtime.lastError; // reading it also silences "Unchecked lastError"
        if (lastError) reject(new Error(lastError.message || 'sendMessage failed'));
        else resolve(response);
      });
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

async function refreshStatus() {
  if (statusBusy) return;
  statusBusy = true;
  try {
    const tab = await getActiveTab();
    if (!tab) {
      statusTabId = null;
      renderNoPage(null);
      return;
    }
    let reply;
    try {
      reply = await sendToTab(tab.id, { type: 'tl:status' });
    } catch {
      reply = null; // content script not injected here (not a supported page, or tab predates install)
    }
    if (reply && typeof reply === 'object' && typeof reply.status === 'string') {
      statusTabId = tab.id;
      renderStatus(reply);
    } else {
      statusTabId = null;
      renderNoPage(tab);
    }
  } catch (err) {
    console.warn(TL.LOG_PREFIX, 'status check failed', err);
    statusTabId = null;
    renderNoPage(null);
  } finally {
    statusBusy = false;
  }
}

function scheduleStatusRefresh(delayMs) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refreshStatus, delayMs);
}

// "SOL perpetual" / "BTC/INR spot".
function describeAsset({ base, quote, market }) {
  if (!base) return '';
  if (market === 'perp') return `${base} perpetual`;
  if (market === 'spot') return quote ? `${base}/${quote} spot` : `${base} spot`;
  return quote ? `${base}/${quote}` : String(base);
}

// Status words + dot tone for each content-script status.
function describeStatus(reply) {
  switch (reply.status) {
    case 'active':
      // The content script only knows the Pro chart covers the site's chart; load errors show
      // inside the chart itself, so don't claim it rendered.
      return reply.tvSymbol
        ? { text: 'Pro chart is on', tone: 'ok' }
        : { text: 'Loading Pro chart…', tone: 'pending' };
    case 'disabled':
      return { text: 'Extension is off', tone: 'off' };
    case 'no-symbol':
      return { text: 'No trading pair detected on this page', tone: 'off' };
    case 'no-chart':
      return { text: 'Waiting for the page’s chart to appear…', tone: 'pending' };
    case 'hidden':
      return { text: 'Showing the original chart', tone: 'warn' };
    case 'unsupported':
      return { text: 'No market data', tone: 'warn' };
    case 'error':
      return { text: 'Pro chart could not load', tone: 'warn' };
    default:
      return { text: String(reply.status), tone: 'off' };
  }
}

function renderStatus(reply) {
  const head = describeAsset(reply) || '';
  const { text, tone } = describeStatus(reply);
  const detail = reply.status === 'unsupported' ? reply.reason : reply.note;
  // 'error': the Pro view's lookup failed; its note says why.
  renderCard({
    head,
    target: (reply.tvSymbol && reply.symbol) || '', // the market's symbol, once the chart has it
    targetDim: reply.status !== 'active',
    text,
    tone,
    detail: detail || '',
    showButton: reply.status === 'hidden' || reply.status === 'unsupported' || reply.status === 'error',
    buttonTitle:
      reply.status === 'unsupported' || reply.status === 'error'
        ? 'Look the pair up again'
        : 'Cover the site chart with the Pro chart again',
  });
}

// No content script answered. If we can see the URL (host access via the content-script matches),
// be specific; otherwise give the generic hint.
function renderNoPage(tab) {
  const url = (tab && (tab.url || tab.pendingUrl)) || '';
  if (TL.siteForUrl(url)) {
    const loading = tab.status === 'loading';
    renderCard({
      text: loading ? 'Page is loading…' : 'Reload this tab to activate TradeEyeShot',
      tone: loading ? 'pending' : 'off',
      detail: loading ? '' : 'Tabs opened before the extension was installed or updated need a reload.',
    });
    return;
  }
  renderCard({
    text: NO_PAGE_TEXT,
    tone: 'off',
    detail: url ? '' : 'Already on one? Reload the tab once after installing or updating the extension.',
  });
}

function renderCard({ head = '', target = '', targetDim = false, text, tone, detail = '', showButton = false, buttonTitle = '' }) {
  els.pair.hidden = !head;
  setText(els.pairText, head);
  els.pairTargetWrap.hidden = !head || !target;
  els.pairTargetWrap.classList.toggle('is-dim', targetDim);
  setText(els.pairTarget, target);

  if (els.statusDot.dataset.tone !== tone) els.statusDot.dataset.tone = tone;
  setText(els.statusText, text);

  els.statusDetail.hidden = !detail;
  setText(els.statusDetail, detail);

  els.showBtn.hidden = !showButton;
  els.showBtn.title = buttonTitle;
}

async function onShowClick() {
  if (statusTabId == null) return;
  els.showBtn.disabled = true;
  try {
    await sendToTab(statusTabId, { type: 'tl:show' });
  } catch (err) {
    console.warn(TL.LOG_PREFIX, 'tl:show failed', err);
    showError(`Couldn't reach the page: ${errorMessage(err)}`);
  } finally {
    els.showBtn.disabled = false;
    scheduleStatusRefresh(REFRESH_AFTER_CHANGE_MS);
  }
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

// Avoids needless DOM writes (and screen-reader re-announcements) on every poll.
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function errorMessage(err) {
  return (err && err.message) || String(err);
}

function showError(text) {
  els.error.textContent = text;
  els.error.hidden = false;
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => {
    els.error.hidden = true;
  }, ERROR_VISIBLE_MS);
}

// ---------------------------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------------------------

async function init() {
  bindControls();
  renderSettings(); // defaults until storage answers
  TL.onSettingsChanged(onStoredSettingsChanged);
  await reloadSettings();
  // Enable switch animations only after the stored state is shown (no slide on open).
  requestAnimationFrame(() => document.body.classList.add('is-ready'));
  refreshStatus();
  setInterval(refreshStatus, POLL_MS); // catches SPA symbol changes and late chart resolution
}

init().catch((err) => {
  console.error(TL.LOG_PREFIX, 'popup init failed', err);
  showError(`Popup failed to start: ${errorMessage(err)}`);
});
