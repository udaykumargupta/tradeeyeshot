// Minimal zero-dependency CDP helper: launches Chrome for Testing with the unpacked extension
// and exposes a tiny session API (send / evaluate / screenshot / waitFor).
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Throwaway profiles, screenshots and downloads: outside the extension folder (Chrome loads that
// folder as the extension). TL_WORK overrides.
const SCRATCH = process.env.TL_WORK || join(tmpdir(), 'tradeeyeshot-tests');
// The scratchpad copy (cft/) lost files to /tmp cleaning on Nov 7 2026 and crashes at start; the one in
// ~/Applications is the same version (156.0.8078.80). TL_CHROME overrides.
export const CHROME = process.env.TL_CHROME || `${process.env.HOME}/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
export const EXT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
export const OUT = `${SCRATCH}/e2e/out`;
mkdirSync(OUT, { recursive: true });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Longest a single CDP call may take before it fails (TL_CDP_TIMEOUT ms overrides; one call can pass
// { timeout }). The longest legitimate call in the suites is an eval awaiting a ~3 s in-page wait, or a
// Page.navigate / screenshot of a slow page: 2 minutes is far above them, and a dropped socket or a
// lost session ends the run in that time instead of hanging forever.
export const CALL_TIMEOUT = Number(process.env.TL_CDP_TIMEOUT || 120000);
// Local time, as pmset and the suites' own logs print it.
const stamp = () => { const d = new Date(); return `${d.toLocaleTimeString('en-GB', { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`; };
const note = (text) => process.stderr.write(`[cdp ${stamp()}] ${text}\n`);

// profileRoot: directory the throwaway --user-data-dir is created in (default: e2e/); ext: unpacked extension folder.
export async function launch({ port = 9333, headless = true, profileRoot = join(SCRATCH, 'e2e'), ext = EXT, extraArgs = [] } = {}) {
  mkdirSync(profileRoot, { recursive: true });
  const profile = mkdtempSync(join(profileRoot, 'profile-'));
  const args = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    `--load-extension=${ext}`,
    `--disable-extensions-except=${ext}`,
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
    '--lang=en-US',
  ];
  if (headless) args.push('--headless=new');
  args.push(...extraArgs, ...(process.env.TL_CHROME_ARGS ? process.env.TL_CHROME_ARGS.split(' ') : []));
  const proc = spawn(CHROME, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  let browser = null;
  proc.stderr.on('data', (d) => (stderr = (stderr + d).slice(-200000)));
  // The last lines Chrome wrote, without its per-frame display-link noise (headless on macOS).
  const tail = () => stderr.split('\n').filter((l) => l && !/cv_display_link_mac/.test(l)).slice(-8).join('\n');
  // Chrome gone: say so (the socket close that follows rejects every pending call).
  proc.on('exit', (code, signal) => {
    if (!browser || browser.closing) return;
    note(`Chrome (port ${port}) exited: code ${code}, signal ${signal}; stderr tail:\n${tail()}`);
    browser.fail(`Chrome exited (code ${code}, signal ${signal})`);
  });
  for (let i = 0; i < 60; i++) {
    try {
      const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      browser = await connect(v.webSocketDebuggerUrl, { chrome: () => `Chrome pid ${proc.pid} ${proc.exitCode === null && !proc.signalCode ? 'still running' : `exited (${proc.exitCode ?? proc.signalCode})`}; stderr tail:\n${tail()}` });
      return { proc, browser, port, stderr: () => stderr };
    } catch {
      await sleep(250);
    }
  }
  proc.kill();
  throw new Error('Chrome did not start: ' + stderr.slice(-2000));
}

// Every call settles: Chrome's answer, the per-call timeout, the socket closing (all pending calls),
// or its session detaching (that session's calls, after a short grace in which Chrome may still answer).
// Closes and detaches are written to stderr with the time and the reason.
async function connect(wsUrl, { chrome = () => '' } = {}) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  let dead = null; // why the connection is unusable, once it is
  let lastMsg = Date.now(), received = 0, biggest = 0;
  const pending = new Map(); // id → { resolve, reject, what, sessionId, timer }
  const listeners = [];
  const sessions = new Map(); // sessionId → target type and url (from Target.attachedToTarget / targetInfoChanged)
  const targetOf = new Map(); // sessionId → targetId
  const explicit = new Set(); // sessions the caller attached itself (session()): their detach is always logged
  const detachReason = new Map(); // sessionId → reason from Inspector.detached
  const label = (sid) => (sid ? `session ${sid.slice(0, 8)} (${sessions.get(sid) || 'unknown target'})` : 'browser');
  const settle = (mid, fn, value) => {
    const p = pending.get(mid);
    if (!p) return;
    pending.delete(mid);
    clearTimeout(p.timer);
    fn === 'resolve' ? p.resolve(value) : p.reject(value);
  };
  // Seen when the Mac's lid closes on battery: the socket drops (1006) as the display turns off, a few
  // seconds before the sleep, with Chrome still running; caffeinate does not prevent it. Keep the lid open
  // for a run, and re-run after such a drop.
  const failAll = (why) => {
    if (dead) return;
    dead = api.closing ? 'the harness closed the CDP socket' : why;
    const left = [...pending.values()].map((p) => p.what);
    if (!api.closing || left.length) note(`connection lost: ${why}; ${received} messages received (largest ${biggest} chars), last ${Date.now() - lastMsg} ms ago; ${left.length} pending call(s)${left.length ? ': ' + left.join(', ') : ''} (lid closed? \`pmset -g log\` around this time)\n${chrome()}`);
    for (const mid of [...pending.keys()]) settle(mid, 'reject', new Error(`${pending.get(mid).what}: ${why}`));
  };
  const sessionGone = (sid, why) => {
    const mine = [...pending.entries()].filter(([, p]) => p.sessionId === sid);
    if (mine.length || explicit.has(sid)) note(`${label(sid)} detached: ${why}${mine.length ? `; ${mine.length} pending call(s): ${mine.map(([, p]) => p.what).join(', ')}` : ''}`);
    // Chrome may still answer (e.g. "Inspected target navigated or closed"): its answer wins for 2 s.
    setTimeout(() => {
      for (const [mid, p] of mine) settle(mid, 'reject', new Error(`${p.what}: ${label(sid)} detached (${why}) before it answered`));
      sessions.delete(sid);
      targetOf.delete(sid);
      explicit.delete(sid);
    }, mine.length ? 2000 : 0);
  };
  ws.addEventListener('close', (e) => failAll(`CDP socket closed (code ${e.code}${e.reason ? ', ' + e.reason : ''}${e.wasClean ? '' : ', not clean'})`));
  ws.addEventListener('error', (e) => note(`CDP socket error: ${(e && (e.message || (e.error && e.error.message))) || 'unknown'}`));
  ws.onmessage = (ev) => {
    lastMsg = Date.now();
    received++;
    if (ev.data.length > biggest) biggest = ev.data.length;
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      msg.error ? settle(msg.id, 'reject', new Error(JSON.stringify(msg.error))) : settle(msg.id, 'resolve', msg.result);
    } else if (msg.method) {
      const p = msg.params || {};
      if (msg.method === 'Target.attachedToTarget') {
        sessions.set(p.sessionId, `${p.targetInfo.type} ${p.targetInfo.url.slice(0, 120)}`);
        targetOf.set(p.sessionId, p.targetInfo.targetId);
      } else if (msg.method === 'Target.targetInfoChanged') {
        for (const [sid, tid] of targetOf) if (tid === p.targetInfo.targetId) sessions.set(sid, `${p.targetInfo.type} ${p.targetInfo.url.slice(0, 120)}`);
      }
      if (msg.method === 'Inspector.detached' && msg.sessionId) detachReason.set(msg.sessionId, p.reason);
      else if (msg.method === 'Inspector.targetCrashed') note(`${label(msg.sessionId)}: target crashed`);
      else if (msg.method === 'Target.detachedFromTarget' && p.sessionId) {
        sessionGone(p.sessionId, detachReason.get(p.sessionId) || 'Target.detachedFromTarget');
        detachReason.delete(p.sessionId);
      }
      for (const l of listeners.slice()) l(msg);
    }
  };
  const send = (method, params = {}, sessionId, { timeout = CALL_TIMEOUT } = {}) =>
    new Promise((resolve, reject) => {
      const what = `CDP ${method}${method === 'Runtime.evaluate' && params.expression ? ` \`${params.expression.slice(0, 80)}\`` : ''} [${label(sessionId)}]`;
      if (dead) return reject(new Error(`${what}: ${dead}`));
      const mid = ++id;
      const timer = setTimeout(() => {
        note(`${what}: no answer in ${timeout / 1000} s (socket ${['connecting', 'open', 'closing', 'closed'][ws.readyState]}, last message ${Date.now() - lastMsg} ms ago)`);
        settle(mid, 'reject', new Error(`${what}: no answer in ${timeout / 1000} s`));
      }, timeout);
      pending.set(mid, { resolve, reject, what, sessionId, timer });
      ws.send(JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  const api = {
    ws,
    send,
    on: (fn) => listeners.push(fn),
    off: (fn) => listeners.splice(listeners.indexOf(fn) >>> 0, 1),
    closing: false,
    // Fail every pending and later call (Chrome exited, say).
    fail: (why) => failAll(why),
    // Mark a session as one the caller attached itself: its detach is always written to stderr.
    track: (sid) => explicit.add(sid),
    close: () => {
      api.closing = true;
      ws.close();
    },
  };
  return api;
}

// Attach to a target (flattened session) and return a session helper. The session also tracks
// execution contexts, so s.iso(expr) can evaluate in the extension's isolated world of the top frame.
export async function session(browser, targetId) {
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  browser.track(sessionId);
  const contexts = new Map();
  const onMsg = (msg) => {
    if (msg.method === 'Target.detachedFromTarget' && msg.params.sessionId === sessionId) browser.off(onMsg);
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Runtime.executionContextCreated') contexts.set(msg.params.context.id, msg.params.context);
    else if (msg.method === 'Runtime.executionContextDestroyed') contexts.delete(msg.params.executionContextId);
    else if (msg.method === 'Runtime.executionContextsCleared') contexts.clear();
  };
  browser.on(onMsg);
  const s = {
    targetId,
    sessionId,
    contexts,
    send: (m, p, opts) => browser.send(m, p, sessionId, opts),
    // Id of the isolated world named `name` (the extension's name) in the top frame, or null.
    isoContext(name = 'TradeEyeShot') {
      for (const c of contexts.values()) {
        const a = c.auxData || {};
        if (c.name === name && a.type === 'isolated' && a.frameId === targetId) return c.id;
      }
      return null;
    },
    async iso(expr, { awaitPromise = true, name, timeout } = {}) {
      const t0 = Date.now();
      let id = s.isoContext(name);
      while (!id && Date.now() - t0 < 30000) {
        await sleep(200);
        id = s.isoContext(name);
      }
      if (!id) throw new Error('isolated world not found');
      return s.eval(expr, { awaitPromise, contextId: id, timeout });
    },
    // timeout: this call's CDP timeout (ms), for an expression that legitimately awaits longer.
    async eval(expr, { awaitPromise = true, contextId, timeout } = {}) {
      const params = { expression: expr, awaitPromise, returnByValue: true };
      if (contextId) params.contextId = contextId;
      const r = await browser.send('Runtime.evaluate', params, sessionId, timeout ? { timeout } : undefined);
      if (r.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 800));
      return r.result.value;
    },
    async shot(name) {
      const { data } = await browser.send('Page.captureScreenshot', { format: 'png' }, sessionId);
      const p = `${OUT}/${name}.png`;
      writeFileSync(p, Buffer.from(data, 'base64'));
      return p;
    },
    async waitFor(expr, { timeout = 20000, every = 250 } = {}) {
      const t0 = Date.now();
      let last;
      while (Date.now() - t0 < timeout) {
        try {
          last = await s.eval(expr);
          if (last) return last;
        } catch (e) {
          last = String(e);
        }
        await sleep(every);
      }
      throw new Error(`waitFor timeout: ${expr} (last=${JSON.stringify(last)})`);
    },
  };
  return s;
}

export async function newPage(browser, url = 'about:blank') {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const s = await session(browser, targetId);
  await s.send('Page.enable');
  await s.send('Runtime.enable');
  await s.send('Log.enable');
  await s.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  if (url !== 'about:blank') await s.send('Page.navigate', { url });
  return s;
}

// Collect console errors/warnings for any attached session.
export function collectConsole(browser) {
  const logs = [];
  browser.on((msg) => {
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      logs.push({ sid: msg.sessionId, type: msg.params.type, text: text.slice(0, 400) });
    } else if (msg.method === 'Runtime.exceptionThrown') {
      logs.push({ sid: msg.sessionId, type: 'exception', text: JSON.stringify(msg.params.exceptionDetails).slice(0, 600) });
    } else if (msg.method === 'Log.entryAdded' && /error|warning/.test(msg.params.entry.level)) {
      logs.push({ sid: msg.sessionId, type: 'log-' + msg.params.entry.level, text: (msg.params.entry.text + ' ' + (msg.params.entry.url || '')).slice(0, 400) });
    }
  });
  return logs;
}

// Find the extension's chart.html OOPIF target and attach to it.
export async function chartFrame(browser, { timeout = 20000 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const { targetInfos } = await browser.send('Target.getTargets');
    const t = targetInfos.find((t) => t.url.startsWith('chrome-extension://') && t.url.includes('/chart.html'));
    if (t) {
      const s = await session(browser, t.targetId);
      await s.send('Runtime.enable');
      return { s, info: t };
    }
    await sleep(300);
  }
  throw new Error('chart.html target not found');
}

// Id of the unpacked extension (from chrome://extensions-internals).
export async function extensionId(browser, name = 'TradeEyeShot') {
  const { targetId } = await browser.send('Target.createTarget', { url: 'chrome://extensions-internals' });
  const s = await session(browser, targetId);
  await s.send('Runtime.enable');
  try {
    for (let i = 0; i < 40; i++) {
      const txt = await s.eval('document.body ? document.body.innerText : ""').catch(() => '');
      const at = txt.indexOf('[');
      if (at >= 0) {
        try {
          const ext = JSON.parse(txt.slice(at)).find((e) => e.name === name);
          if (ext) return ext.id;
        } catch {}
      }
      await sleep(250);
    }
    throw new Error('extension not found in chrome://extensions-internals');
  } finally {
    await browser.send('Target.closeTarget', { targetId });
  }
}
