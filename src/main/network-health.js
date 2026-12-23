'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { APP_TYPES, DAY, KINDS, createLogReader, groupEvents, readSwitchErrors } = require('./network-logs');
const { TARGETS, systemRoute, observedRoutes, probeTLS, candidateDelays } = require('./network-proxy');

const EVENT_LIMIT = 512;
const PROBE_LIMIT = 48;
const CURRENT_WINDOW = 15 * 60_000;

function createNetworkHealth({ userData, home = os.homedir(), appData = process.env.APPDATA || home, now = Date.now,
  readRoute = systemRoute, readRoutes = observedRoutes, testTLS = probeTLS, compare = candidateDelays, switchLogs = readSwitchErrors,
  runComparison = options => require('./network-compare').runComparison(options), comparisonTimeoutMs = null } = {}) {
  const readLog = createLogReader(path.join(appData, 'Antigravity', 'logs'));
  const store = userData ? path.join(userData, 'network-health.json') : null;
  const records = new Map();
  const probes = new Map(APP_TYPES.map(app => [app, []]));
  const successes = {};
  const candidates = new Map();
  const pending = new Map();
  const controller = new AbortController();
  let route = { enabled: null, note: '尚未读取系统代理。' };
  let routes = {};
  let lastRoute = -Infinity;
  let lastLogs = -Infinity;
  let passive, ready, closed = false;
  let comparison = null, comparisonJob = null;
  let saving = Promise.resolve();
  let revision = 0, savedRevision = 0;

  function addRecord(record) {
    const { at, kind, layer, appType, id } = record || {};
    if (!APP_TYPES.includes(appType) || !Object.hasOwn(KINDS, kind) || !['attempt', 'loop', 'request'].includes(layer) ||
        !Number.isFinite(at) || at < now() - DAY || at > now() + 60_000 || !/^[0-9a-f]{24}$/.test(id) || records.has(id)) return;
    records.set(id, { at, kind, layer, appType, id });
    revision++;
  }

  function addProbe(app, record) {
    const { at, kind, latencyMs } = record || {};
    if (!Number.isFinite(at) || at < now() - 7 * DAY || at > now() + 60_000 || !(kind === 'ok' || Object.hasOwn(KINDS, kind))) return;
    probes.get(app).push({ at, kind, latencyMs: kind === 'ok' && Number.isFinite(latencyMs) ? Math.max(0, Math.round(latencyMs)) : null });
    if (probes.get(app).length > PROBE_LIMIT) probes.get(app).shift();
    revision++;
  }

  async function load() {
    if (!store) return;
    let file;
    try {
      file = await fs.open(store, 'r');
      const size = (await file.stat()).size;
      if (size > 192 * 1024) return;
      const bytes = Buffer.alloc(size);
      const { bytesRead } = await file.read(bytes, 0, size, 0);
      const data = JSON.parse(bytes.toString('utf8', 0, bytesRead));
      if (data.version !== 1) return;
      if (Array.isArray(data.events)) data.events.slice(-EVENT_LIMIT).forEach(addRecord);
      for (const app of APP_TYPES) {
        const history = data.probes?.[app];
        if (Array.isArray(history)) history.slice(-PROBE_LIMIT).forEach(p => addProbe(app, p));
      }
      savedRevision = revision;
    } catch { /* No usable history. */ }
    finally { if (file) await file.close().catch(() => {}); }
  }

  function save() {
    if (!store || savedRevision === revision || closed) return saving;
    const version = revision;
    const data = JSON.stringify({ version: 1, events: [...records.values()], probes: Object.fromEntries(probes) });
    savedRevision = version;
    saving = saving.then(async () => {
      const temp = store + '.' + randomUUID() + '.tmp';
      try {
        await fs.mkdir(userData, { recursive: true });
        await fs.writeFile(temp, data, { mode: 0o600, flag: 'wx' });
        await fs.rename(temp, store);
      } catch {
        if (savedRevision === version) savedRevision = -1;
        await fs.unlink(temp).catch(() => {});
      }
    });
    return saving;
  }

  function refresh() {
    if (passive) return passive;
    passive = (async () => {
      if (!ready) ready = load();
      await ready;
      if (closed) return;
      const time = now();
      const work = [];
      if (time - lastLogs >= 2000) {
        work.push((async () => {
          const log = await readLog(time);
          const db = switchLogs(home, time);
          for (const event of [...log, ...db.errors]) addRecord(event);
          Object.keys(successes).forEach(app => delete successes[app]);
          for (const row of db.successes) successes[row.appType] = Math.max(successes[row.appType] || 0, row.at);
          const ordered = [...records.values()].sort((a, b) => b.at - a.at);
          for (const [i, event] of ordered.entries()) {
            if (i >= EVENT_LIMIT || event.at < time - DAY) { records.delete(event.id); revision++; }
          }
          for (const app of APP_TYPES) {
            const history = probes.get(app);
            while (history.length && history[0].at < time - 7 * DAY) { history.shift(); revision++; }
          }
          lastLogs = time;
        })());
      }
      if (time - lastRoute >= 10_000) {
        work.push((async () => {
          route = await readRoute(appData);
          routes = await readRoutes(route, controller.signal);
          lastRoute = time;
        })());
      }
      await Promise.all(work);
      await save();
    })().finally(() => { passive = null; });
    return passive;
  }

  function measured(app) {
    if (pending.has(app)) return pending.get(app);
    const last = probes.get(app).at(-1);
    if (last && now() - last.at < 8000) return Promise.resolve();
    const promise = (async () => {
      const result = await testTLS(TARGETS[app][1], route, controller.signal);
      if (!closed && result) addProbe(app, result);
    })().finally(() => pending.delete(app));
    pending.set(app, promise);
    return promise;
  }

  async function compareSingle(app) {
    const key = app + '-candidates';
    if (pending.has(key)) return pending.get(key);
    if (now() - (candidates.get(app)?.at ?? -Infinity) < 15_000) return;
    const promise = (async () => {
      const values = await compare(app, route, routes, controller.signal);
      if (!closed) candidates.set(app, { values, at: now() });
    })().finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  }

  // Comparison data is transient and never enters the persisted request history.
  function safeText(value, fallback = '') {
    if (typeof value !== 'string') return fallback;
    if (/https?:|[a-z]:[\\/]|Bearer\s|(?:password|secret|token|authorization)\s*[:=]|[\w.+-]+@[\w.-]+/i.test(value)) return fallback;
    return value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 160);
  }

  function comparisonRows(rows, appType) {
    const apps = appType ? [appType] : ['agy', 'codex', 'claude'];
    return (Array.isArray(rows) ? rows : []).slice(0, 48).flatMap(row => {
      const node = safeText(row?.node);
      if (!node) return [];
      const results = {};
      for (const app of apps) {
        const result = row?.results?.[app];
        if (!result || !Number.isInteger(result.total) || result.total < 0 || result.total > 1000 ||
            !Number.isInteger(result.ok) || result.ok < 0 || result.ok > result.total) continue;
        const metric = value => Number.isFinite(value) && value >= 0 ? value : null;
        results[app] = { ok: result.ok, total: result.total, latencyMs: metric(result.latencyMs),
          stableSeconds: metric(result.stableSeconds), stableOk: typeof result.stableOk === 'boolean' ? result.stableOk : null, reason: safeText(result.reason, '检测结果已隐藏敏感详情。') };
      }
      return [{ node, results }];
    });
  }

  function cancelComparison(message = '检测已取消。') {
    const job = comparisonJob;
    if (!job) return;
    clearTimeout(job.timer);
    if (comparison?.status === 'running') comparison = { ...comparison, status: 'cancelled', finishedAt: now(), message };
    job.controller.abort();
  }

  function startComparison(mode, appType) {
    if (closed || comparisonJob) return;
    const job = { controller: new AbortController(), timer: null, promise: null };
    comparisonJob = job;
    comparison = { status: 'running', mode, appType, startedAt: now(), finishedAt: null, rows: [], message: '正在检测候选节点。' };
    const current = () => !closed && comparisonJob === job && !job.controller.signal.aborted;
    job.timer = setTimeout(() => {
      if (current()) {
        comparison = { ...comparison, status: 'error', finishedAt: now(), message: '检测超时，正在释放资源。' };
        job.controller.abort();
      }
    }, Math.max(1, Math.min(480_000, comparisonTimeoutMs ?? (mode === 'deep' ? 135_000 : 55_000))));
    job.timer.unref?.();
    job.promise = (async () => {
      try {
        await refresh();
        if (!current()) return;
        const result = await runComparison({ appData, route, routes, mode, appType, signal: job.controller.signal,
          onProgress(value) {
            if (current()) comparison = { ...comparison, rows: comparisonRows(value?.rows, appType),
              message: safeText(value?.message, '检测进行中。') };
          } });
        if (current()) comparison = { ...comparison, status: 'done', finishedAt: now(),
          rows: comparisonRows(result?.rows, appType), message: safeText(result?.message, '检测完成。') };
      } catch {
        if (current()) comparison = { ...comparison, status: 'error', finishedAt: now(), message: '检测未完成，请稍后重试。' };
      } finally {
        clearTimeout(job.timer);
        if (comparisonJob === job) comparisonJob = null;
      }
    })();
  }

  function snapshot() {
    const time = now();
    if (comparison?.finishedAt !== null && comparison?.finishedAt !== undefined && time - comparison.finishedAt >= CURRENT_WINDOW) comparison = null;
    const events = groupEvents([...records.values()]);
    const services = APP_TYPES.map(appType => {
      const [label, host] = TARGETS[appType];
      const history = probes.get(appType);
      const probe = history.at(-1);
      const latest = events.find(e => e.appType === appType);
      const lastSuccess = successes[appType] || null;
      const recent = latest && latest.at >= time - CURRENT_WINDOW && latest.at >= (lastSuccess || 0);
      const fresh = probe && probe.at >= time - CURRENT_WINDOW;
      const successRate = history.length ? history.filter(p => p.kind === 'ok').length / history.length : null;
      let status = 'unknown';
      let summary = probe ? '连接样本已过期。' : '暂无连接样本。';
      if (fresh) {
        status = probe.kind === 'ok' ? 'ok' : 'error';
        summary = probe.kind === 'ok' ? 'TLS 连接成功，生成能力未验证。' : '连接探测：' + KINDS[probe.kind][0] + '。';
      }
      if (recent) {
        status = fresh && probe.kind !== 'ok' ? 'error' : 'warning';
        summary = '近期日志：' + latest.label + '。' + summary;
      } else if (lastSuccess && lastSuccess >= time - CURRENT_WINDOW) {
        summary = '近期请求已返回生成输出。' + summary;
        if (status === 'unknown') status = 'ok';
      }
      return { appType, label, host, status, summary, rule: routes[appType]?.rule || null, node: routes[appType]?.node || null,
        routeSource: routes[appType] ? (routes[appType].inferred ? 'config' : 'connection') : null,
        latencyMs: probe?.latencyMs ?? null, checkedAt: Math.max(probe?.at || 0, latest?.at || 0, lastSuccess || 0) || null,
        lastProbeAt: probe?.at || null, lastRequestSuccessAt: lastSuccess, successRate, samples: history.length };
    });
    return { updatedAt: time, proxy: { enabled: route.enabled ?? null, address: route.proxy?.host || null, client: route.client || null, note: route.note },
      comparison: comparison ? structuredClone(comparison) : null, services, events, candidates: [...candidates.values()].filter(v => time - v.at < CURRENT_WINDOW).flatMap(v => v.values) };
  }

  async function read({ probe = false, appType = null, compare: mode } = {}) {
    if (closed) return snapshot();
    if (mode !== undefined) {
      if (!['quick', 'deep', 'cancel'].includes(mode) || (appType !== null && !APP_TYPES.includes(appType)) ||
          (mode === 'deep' && appType === null) || (mode === 'cancel' && appType !== null) || probe !== false) throw new Error('网络诊断参数无效');
      if (mode === 'cancel') cancelComparison();
      else startComparison(mode, appType);
      return snapshot();
    }
    await refresh();
    if (probe === true && !closed) {
      if (APP_TYPES.includes(appType)) {
        await Promise.all([measured(appType), compareSingle(appType)]);
      } else if (appType === null) {
        // Limit one full sweep to two simultaneous handshakes.
        for (let i = 0; i < APP_TYPES.length && !closed; i += 2) await Promise.all(APP_TYPES.slice(i, i + 2).map(measured));
      }
      await save();
    }
    return snapshot();
  }

  function close() {
    closed = true;
    cancelComparison();
    controller.abort();
    return Promise.all([saving, comparisonJob?.promise]);
  }

  return { read, close };
}

module.exports = { createNetworkHealth };
