'use strict';

/*
 * 调用质量观察器：把 CC Switch 的请求日志按「一轮对话」汇总，并在每轮结束后更新
 * 每个工具、每个指标的异常状态。恢复要求同一指标有足量的正常新样本。
 *
 * 全部逻辑放在这个文件里，main.js 只做接线与气泡/消息中心投递。默认全部关闭，
 * 由 main.js 在 notify.callQuality 打开时才创建并使用本模块。
 *
 * createCallQualityWatch({ readLogs, accounts, evaluate, dataLines, now, onReport, ... })
 *   → { observe({ now, activeApps }), detail(), close() }
 *
 * 规则：
 *   - 每 60 秒最多做一次实际工作（节流，不读库）。
 *   - 基线：首次工作时把近 14 天日志的读取与 call-quality.baseline 计算丢给
 *     utilityProcess（call-quality-worker.js，经 scan-pool），缓存在内存里，每 6 小时
 *     才重读一次；基线没算好之前直接跳过评估，不阻塞、不报错。超时或失败按无基线
 *     「不判」（call-quality.evaluate 自然跳过缓存与首字规则），10 分钟后重试。
 *   - 每次工作只读最近 35 分钟的行。每个工具按「相邻请求间隔 > 90 秒」切轮；
 *     该工具最后一次请求距现在满 90 秒（一轮结束）且请求数 >= 5 才评估：
 *     请求数 < 5 的碎片轮次不显示、不更新 detail。同一轮只评估一次（标识只用
 *     该轮最后一条请求的时间：窗口滑动时它不变，新一轮的最后一条时间一定更晚），
 *     detail 里的数据保留。
 *   - 字段映射：cacheSemantics → inputTokenSemantics，firstTokenMs.p50/samples →
 *     firstTokenP50Ms/firstTokenSamples；model 取该轮里出现次数最多的。
 *   - relay：用 cc-switch-accounts.activeProviders(home) 找该工具当前生效的供应商，
 *     存在且 isOfficial === false 且 host 非空视为第三方中转；providers 表最多每 5 分钟读一次。
 *   - 只对 activeApps 里的工具调用 onReport（不论是否被标记）；其它工具静默统计。
 *     持续异常状态不受主进程主动提醒限频影响。
 *
 * 可选注入（测试与 main.js 用）：
 *   summarize、dataLines、detect、requestBaseline、fork、baselineTimeoutMs、home
 *   readLogs(options) 约定：options.sinceSec 为 epoch 秒；返回 proxy_request_logs 行。
 *   requestBaseline({ op:'baseline', sinceSec }) 应返回 Promise<baseline|null>；
 *   默认经 scan-pool 调 utilityProcess 的 call-quality-worker.js。
 *   accounts 可为 { activeProviders(home) } 对象或直接返回数组的函数。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const metrics = require('./cc-switch-metrics');
const callQuality = require('./call-quality');
const defaultAccounts = require('./cc-switch-accounts');
const { createScanPool, makeDefaultFork } = require('./scan-pool');

const THROTTLE_MS = 60 * 1000;
const WINDOW_MS = 35 * 60 * 1000;
const ROUND_GAP_MS = 90 * 1000;
const MIN_ROUND_REQUESTS = 5;
const BASELINE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const BASELINE_TTL_MS = 6 * 60 * 60 * 1000;
const BASELINE_RETRY_MS = 10 * 60 * 1000;
const BASELINE_TIMEOUT_MS = 15000;
const RELAY_TTL_MS = 5 * 60 * 1000;
const defaultBaselineFork = makeDefaultFork('call-quality-worker.js');

function toMs(value, fallback) {
  if (value instanceof Date) {
    const n = value.getTime();
    return Number.isFinite(n) ? n : fallback;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return fallback;
}

function toEpochSec(value) {
  if (value instanceof Date) {
    const n = value.getTime();
    return Number.isFinite(n) ? Math.floor(n / 1000) : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e11 ? Math.floor(value / 1000) : value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n > 1e11 ? Math.floor(n / 1000) : n;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  }
  return null;
}

function normalizeActiveApps(value) {
  if (value && typeof value[Symbol.iterator] === 'function' && typeof value !== 'string') {
    return [...value].map((item) => String(item == null ? '' : item).trim()).filter(Boolean);
  }
  return [];
}

function defaultDetect(home) {
  try {
    const dir = path.join(home || os.homedir(), '.cc-switch');
    return fs.existsSync(path.join(dir, 'cc-switch.db')) || fs.existsSync(path.join(dir, 'agy_accounts.json'));
  } catch (_) {
    return false;
  }
}

function appTypeOf(row) {
  const raw = row && Object.prototype.hasOwnProperty.call(row, 'app_type') ? row.app_type : row?.appType;
  const text = raw === null || raw === undefined ? '' : String(raw).trim();
  return text || 'unknown';
}

function mostFrequentModel(rows) {
  const counts = new Map();
  let best = '';
  let bestCount = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const raw = row.model ?? row.model_name ?? row.modelName;
    const model = raw === null || raw === undefined ? '' : String(raw).trim();
    if (!model) continue;
    const count = (counts.get(model) || 0) + 1;
    counts.set(model, count);
    if (count > bestCount) {
      best = model;
      bestCount = count;
    }
  }
  return best;
}

// 一轮的标识：只用该轮最后一条请求的时间；窗口滑动时它不变，新一轮的最后一条时间一定更晚。
function roundFingerprint(rows) {
  let last = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const at = toEpochSec(row.created_at);
    if (at === null) continue;
    if (last === null || at > last) last = at;
  }
  return last === null ? '' : String(last);
}

// 从后往前找最后一轮：相邻请求间隔超过 90 秒即为分界。
function currentRound(rows, nowSec) {
  const list = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const at = toEpochSec(row.created_at);
    if (at === null) continue;
    list.push({ row, at });
  }
  if (!list.length) return null;
  list.sort((a, b) => a.at - b.at);
  const last = list[list.length - 1];
  if ((nowSec * 1000) - (last.at * 1000) < ROUND_GAP_MS) return null;
  let start = list.length - 1;
  while (start > 0 && (list[start].at - list[start - 1].at) * 1000 <= ROUND_GAP_MS) start--;
  return list.slice(start).map((item) => item.row);
}

function sessionFromMetrics(appType, metricsEntry, roundRows) {
  const firstToken = metricsEntry && metricsEntry.firstTokenMs && typeof metricsEntry.firstTokenMs === 'object'
    ? metricsEntry.firstTokenMs : {};
  const semantics = metricsEntry && metricsEntry.cacheSemantics;
  return {
    appType,
    model: mostFrequentModel(roundRows),
    requests: metricsEntry.requests,
    errors: metricsEntry.errors,
    inputTokens: metricsEntry.inputTokens,
    cacheReadTokens: metricsEntry.cacheReadTokens,
    cacheCreationTokens: metricsEntry.cacheCreationTokens,
    inputTokenSemantics: semantics === null || semantics === undefined ? 0 : semantics,
    cacheHitRate: metricsEntry.cacheHitRate,
    cacheSamples: metricsEntry.cacheSamples,
    cacheTokenTotal: metricsEntry.cacheTokenTotal,
    inferred: metricsEntry.inferredCache === true,
    errorRate: metricsEntry.errorSamples > 0 ? metricsEntry.errors / metricsEntry.errorSamples : null,
    errorSamples: metricsEntry.errorSamples,
    firstTokenP50Ms: Number.isFinite(firstToken.p50) ? firstToken.p50 : null,
    firstTokenSamples: Number.isFinite(firstToken.samples) ? firstToken.samples : 0,
  };
}

function createCallQualityWatch(options = {}) {
  const {
    readLogs = metrics.readRequestLogs,
    accounts = defaultAccounts,
    summarize = metrics.summarize,
    evaluate = callQuality.evaluate,
    dataLines = callQuality.dataLines,
    now: nowOption = Date.now,
    onReport = () => {},
    previousAlerts = [],
    detect,
    requestBaseline = null,
    fork = defaultBaselineFork,
    baselineTimeoutMs = BASELINE_TIMEOUT_MS,
    home = os.homedir(),
  } = options || {};

  let lastWorkAt = null;
  let baselineCache = null;
  let baselineAt = 0;
  let baselineFailedAt = 0;
  let baselineStatus = 'idle';
  let baselinePending = null;
  let baselinePool = null;
  let relaysByApp = {};
  let relaySeen = false;
  let relaysLoadedAt = null;
  const qualityByApp = new Map();
  const alertsByApp = new Map();
  const lastRoundByApp = new Map();
  let lastActiveApps = null;
  for (const saved of Array.isArray(previousAlerts) ? previousAlerts : []) {
    if (!saved || !metrics.QUALITY_APPS.has(saved.appType) ||
        !Number.isFinite(saved.value) || !Number.isFinite(saved.observedAt)) continue;
    const match = Object.entries(callQuality.ALERT_METRICS).find(([, metric]) => metric.kind === saved.kind);
    if (!match) continue;
    if (!alertsByApp.has(saved.appType)) alertsByApp.set(saved.appType, new Map());
    const { appType, kind, value, observedAt } = saved;
    alertsByApp.get(appType).set(match[0], { appType, kind, value, observedAt });
  }

  function resolveNow(arg) {
    const fromArg = toMs(arg, null);
    if (fromArg !== null) return fromArg;
    let fromClock = null;
    try {
      const value = typeof nowOption === 'function' ? nowOption() : nowOption;
      fromClock = toMs(value, null);
    } catch (_) {
      fromClock = null;
    }
    return fromClock !== null ? fromClock : Date.now();
  }

  function safeRead(readOptions) {
    try {
      const rows = readLogs(readOptions);
      return Array.isArray(rows) ? rows : [];
    } catch (_) {
      return [];
    }
  }

  function requestBaselineMessage(message) {
    if (typeof requestBaseline === 'function') return Promise.resolve(requestBaseline(message));
    if (!baselinePool) {
      baselinePool = createScanPool({
        label: 'call-quality-baseline',
        fork,
        timeoutMs: baselineTimeoutMs,
        decode: (msg) => (msg && msg.ok && msg.value && msg.value.baseline ? msg.value.baseline : null),
        failureValues: () => ({ fail: null, timeout: null, postError: null, unavailable: null }),
      });
    }
    return baselinePool.request(message, { fallback: null });
  }

  function startBaselineLoad(nowMs) {
    const requestedAt = nowMs;
    const sinceSec = Math.floor((nowMs - BASELINE_WINDOW_MS) / 1000);
    baselineStatus = 'pending';
    let pending;
    try {
      pending = Promise.resolve(requestBaselineMessage({ op: 'baseline', sinceSec }));
    } catch (_) {
      pending = Promise.resolve(null);
    }
    baselinePending = pending;
    const settle = (value) => {
      if (baselinePending !== pending) return;
      baselinePending = null;
      if (value && typeof value === 'object' && (value.global || value.byApp || value.byModel)) {
        baselineCache = value;
        baselineAt = requestedAt;
        baselineStatus = 'ready';
      } else {
        baselineCache = null;
        baselineFailedAt = requestedAt;
        baselineStatus = 'failed';
      }
      // 算完就关掉 utilityProcess，不让空闲进程挂 6 小时；下次 request 会自动重新拉起。
      if (baselinePool) {
        try { baselinePool.close(); } catch (_) { /* already gone */ }
        baselinePool = null;
      }
    };
    pending.then(settle, () => settle(null));
  }

  // 返回 { ready, baseline }：ready=false 表示基线还没算好（首次加载中）→ 跳过评估；
  // 失败/超时后 ready=true、baseline=null（evaluate 自动跳过缓存与首字 ⇒ 不判），10 分钟后重试。
  function baselineForWork(nowMs) {
    if (baselineStatus === 'ready' && baselineCache && nowMs - baselineAt < BASELINE_TTL_MS) {
      return { ready: true, baseline: baselineCache };
    }
    if (baselineStatus === 'failed' && nowMs - baselineFailedAt < BASELINE_RETRY_MS) {
      return { ready: true, baseline: null };
    }
    if (baselineStatus !== 'pending') startBaselineLoad(nowMs);
    if (baselineCache && baselineStatus === 'pending') return { ready: true, baseline: baselineCache };
    return { ready: false, baseline: null };
  }

  function activeProviderList() {
    try {
      if (typeof accounts === 'function') return accounts(home);
      if (accounts && typeof accounts.activeProviders === 'function') return accounts.activeProviders(home);
      if (Array.isArray(accounts)) return accounts;
    } catch (_) { /* missing / locked CC Switch data */ }
    return [];
  }

  function refreshRelays(nowMs) {
    if (relaysLoadedAt !== null && nowMs - relaysLoadedAt >= 0 && nowMs - relaysLoadedAt < RELAY_TTL_MS) return;
    const list = activeProviderList();
    const map = {};
    for (const entry of Array.isArray(list) ? list : []) {
      if (!entry || typeof entry !== 'object') continue;
      const appType = String(entry.appType ?? entry.app_type ?? '').trim();
      if (!appType) continue;
      const host = typeof entry.host === 'string' && entry.host.trim() ? entry.host.trim() : null;
      map[appType] = { host, isOfficial: entry.isOfficial === true };
    }
    relaysByApp = map;
    relaySeen = Object.keys(map).length > 0;
    relaysLoadedAt = nowMs;
  }

  function relayFor(appType) {
    const entry = relaysByApp[appType];
    return !!(entry && entry.isOfficial === false && typeof entry.host === 'string' && entry.host.trim());
  }

  function observe(args = {}) {
    const nowMs = resolveNow(args && args.now);
    const activeApps = normalizeActiveApps(args && args.activeApps);
    lastActiveApps = activeApps;

    if (lastWorkAt !== null && nowMs - lastWorkAt < THROTTLE_MS) {
      return { skipped: true, evaluated: [], reported: [] };
    }
    lastWorkAt = nowMs;

    const nowSec = Math.floor(nowMs / 1000);
    refreshRelays(nowMs);
    const baseState = baselineForWork(nowMs);
    // 基线没算好之前直接跳过评估：不阻塞、不读最近窗口、不写 detail。
    if (!baseState.ready) return { skipped: true, evaluated: [], reported: [] };
    const base = baseState.baseline;

    const windowStartSec = Math.floor((nowMs - WINDOW_MS) / 1000);
    const recentRows = safeRead({
      home, sinceSec: windowStartSec, untilSec: nowSec,
      columns: metrics.ROUND_COLUMNS, allowMissingColumns: true,
    }).filter((row) => {
      if (!row || typeof row !== 'object') return false;
      const at = toEpochSec(row.created_at);
      return at !== null && at >= windowStartSec && at <= nowSec;
    });

    const grouped = new Map();
    for (const row of recentRows) {
      const appType = appTypeOf(row);
      if (!grouped.has(appType)) grouped.set(appType, []);
      grouped.get(appType).push(row);
    }

    const activeSet = new Set(activeApps);
    const evaluated = [];
    const reported = [];

    for (const [appType, rows] of grouped.entries()) {
      const roundRows = currentRound(rows, nowSec);
      if (!roundRows || !roundRows.length) continue;
      const fingerprint = roundFingerprint(roundRows);
      if (lastRoundByApp.has(appType) && Number(fingerprint) <= Number(lastRoundByApp.get(appType))) continue;
      // 请求数不足 5 的碎片轮次不显示、也不更新 detail。
      if (roundRows.length < MIN_ROUND_REQUESTS) {
        lastRoundByApp.set(appType, fingerprint);
        continue;
      }

      let summaryList = [];
      try {
        summaryList = summarize(roundRows, { now: nowSec });
      } catch (_) {
        summaryList = [];
      }
      const metricsEntry = (Array.isArray(summaryList) ? summaryList : []).find((item) => item && item.appType === appType);
      if (!metricsEntry) continue;

      const session = sessionFromMetrics(appType, metricsEntry, roundRows);
      let evaluation = null;
      try {
        evaluation = evaluate(session, base, { appType, model: session.model });
      } catch (_) {
        evaluation = null;
      }
      if (!evaluation || typeof evaluation !== 'object') continue;
      lastRoundByApp.set(appType, fingerprint);
      evaluated.push(appType);

      const alerts = Array.isArray(evaluation.alerts) ? evaluation.alerts : [];
      const em = evaluation.metrics && typeof evaluation.metrics === 'object' ? evaluation.metrics : {};
      const relay = relayFor(appType);
      const costUsd = Number.isFinite(metricsEntry.totalCostUsd) ? metricsEntry.totalCostUsd : 0;
      let lineRows = null;
      try {
        lineRows = dataLines({ ...evaluation, metrics: { ...em, costUsd } }, { appType, relay });
      } catch (_) {
        lineRows = null;
      }
      if (!Array.isArray(lineRows)) lineRows = [];

      updateAlerts(appType, alerts, evaluation.eligible, Number(fingerprint) * 1000);
      qualityByApp.set(appType, {
        cacheHitRate: Number.isFinite(em.cacheHitRate) ? em.cacheHitRate : (Number.isFinite(metricsEntry.cacheHitRate) ? metricsEntry.cacheHitRate : null),
        firstTokenP50Ms: Number.isFinite(em.firstTokenP50Ms) ? em.firstTokenP50Ms : (Number.isFinite(metricsEntry.firstTokenMs?.p50) ? metricsEntry.firstTokenMs.p50 : null),
        requests: Number.isFinite(em.requests) ? em.requests : metricsEntry.requests,
        errorRate: Number.isFinite(em.errorRate) ? em.errorRate : metricsEntry.errorRate,
        costUsd,
        totalTokens: metricsEntry.usageTokens ?? null,
        inferred: em.inferred === true || metricsEntry.inferredCache === true,
        relay,
        flagged: alerts.length > 0,
        lines: lineRows,
        at: nowMs,
      });

      if (!activeSet.has(appType)) continue;
      reported.push(appType);
      try {
        onReport({ appType, alerts, lines: lineRows, flagged: alerts.length > 0, observedAt: Number(fingerprint) * 1000 });
      } catch (_) { /* UI/report failures must not break the watcher */ }
    }

    return { skipped: false, evaluated, reported };
  }

  function updateAlerts(appType, alerts, eligible, observedAt) {
    if (!metrics.QUALITY_APPS.has(appType)) return;
    const outstanding = alertsByApp.get(appType) || new Map();
    const byKind = new Map(alerts.map((alert) => [alert.kind, alert]));
    for (const [alertKind, metric] of Object.entries(callQuality.ALERT_METRICS)) {
      const previous = outstanding.get(alertKind);
      if (previous && observedAt <= previous.observedAt) continue;
      const value = byKind.get(alertKind)?.[metric.valueKey];
      if (Number.isFinite(value)) {
        outstanding.set(alertKind, { appType, kind: metric.kind, value, observedAt, checkedAt: lastWorkAt });
      } else if (eligible?.[alertKind]) {
        outstanding.delete(alertKind);
      }
    }
    if (outstanding.size) alertsByApp.set(appType, outstanding);
    else alertsByApp.delete(appType);
  }

  function detail() {
    const callQuality = {};
    const activeSet = Array.isArray(lastActiveApps) ? new Set(lastActiveApps) : null;
    for (const [appType, entry] of qualityByApp) {
      if (activeSet && !activeSet.has(appType)) continue;
      callQuality[appType] = { ...entry, relay: relayFor(appType) };
    }
    const activeRelays = {};
    for (const [appType, entry] of Object.entries(relaysByApp)) activeRelays[appType] = { ...entry };
    let detected = relaySeen;
    if (!detected) {
      try {
        detected = typeof detect === 'function' ? detect() === true : defaultDetect(home);
      } catch (_) {
        detected = false;
      }
    }
    const callQualityAlerts = [...alertsByApp.values()].flatMap((app) => [...app.values()].map(
      ({ checkedAt, ...alert }) => ({ ...alert, stale: checkedAt !== lastWorkAt }),
    ));
    return { callQuality, callQualityAlerts, activeRelays, detected: !!detected };
  }

  function close() {
    baselinePending = null;
    if (baselinePool) {
      try { baselinePool.close(); } catch (_) { /* already gone */ }
      baselinePool = null;
    }
  }

  return { observe, detail, close };
}

module.exports = { createCallQualityWatch };
