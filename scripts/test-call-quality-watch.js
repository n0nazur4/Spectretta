'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCallQualityWatch } = require('../src/main/call-quality-watch');
const worker = require('../src/main/call-quality-worker');
const { evaluate } = require('../src/main/call-quality');
const { summarize } = require('../src/main/cc-switch-metrics');

const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const NOW_SEC = Math.floor(NOW / 1000);
const BEFORE = NOW - 60 * 1000;
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const BASE = {
  global: {
    cacheHitRate: 0.95, firstTokenP50Ms: 1000,
    cacheSamples: 40, firstTokenSamples: 40, cacheSource: 'global', firstTokenSource: 'global',
  },
  byApp: {},
  byModel: {},
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

function baseRow(appType, secondsAgo, over = {}) {
  return {
    app_type: appType,
    model: 'gpt-5',
    input_tokens: 100000,
    output_tokens: 1000,
    cache_read_tokens: 95000,
    cache_creation_tokens: 0,
    input_token_semantics: 1,
    first_token_ms: 1000,
    status_code: 200,
    total_cost_usd: 0,
    created_at: NOW_SEC - secondsAgo,
    ...over,
  };
}

function roundAt(nowMs, appType = 'codex', overrides = {}) {
  const nowSec = Math.floor(nowMs / 1000);
  const offsets = [180, 160, 140, 120, 100];
  return offsets.map((secondsAgo) => ({
    app_type: appType,
    model: 'gpt-5',
    input_tokens: 100000,
    output_tokens: 1000,
    cache_read_tokens: 95000,
    cache_creation_tokens: 0,
    input_token_semantics: 1,
    first_token_ms: 1000,
    status_code: 200,
    total_cost_usd: 0,
    created_at: nowSec - secondsAgo,
    ...overrides,
  }));
}

const alertRound = (nowMs, appType = 'codex', model = 'gpt-5') =>
  roundAt(nowMs, appType, { cache_read_tokens: 60000, model });

const quietRound = (nowMs, appType = 'codex') => roundAt(nowMs, appType);

function fragmentRound(nowMs, appType = 'codex') {
  return roundAt(nowMs, appType, { cache_read_tokens: 60000 }).slice(0, 4);
}

function makeReader(recent = () => []) {
  const reads = [];
  const readLogs = (options = {}) => {
    reads.push({ ...options });
    return typeof recent === 'function' ? recent() : recent;
  };
  return { readLogs, reads };
}

function makeWatch(overrides = {}) {
  const reports = [];
  const baselineRequests = [];
  const requestBaseline = overrides.requestBaseline || ((message) => {
    baselineRequests.push(message);
    return Promise.resolve(BASE);
  });
  const watch = createCallQualityWatch({
    readLogs: overrides.readLogs || makeReader().readLogs,
    accounts: overrides.accounts || { activeProviders: () => [] },
    onReport: overrides.onReport || ((payload) => reports.push(payload)),
    detect: overrides.detect || (() => false),
    requestBaseline,
    ...overrides,
  });
  return { watch, reports, baselineRequests };
}

// 先在 BEFORE 启动基线加载并等它完成（不触发评估），随后测试在 NOW 调用 observe。
async function readyWatch(overrides = {}, activeApps = ['codex']) {
  const made = makeWatch(overrides);
  made.watch.observe({ now: BEFORE, activeApps });
  await flush();
  return made;
}

test('90 秒静默判定：最后一次请求不足 90 秒不评估，满了才取最后一轮', async () => {
  const olderRound = [baseRow('codex', 1000), baseRow('codex', 960)];
  const current = [
    baseRow('codex', 300), baseRow('codex', 240), baseRow('codex', 180),
    baseRow('codex', 140), baseRow('codex', 100),
  ];
  const captured = [];
  const evaluated = [];
  const made = await readyWatch({
    readLogs: makeReader([...olderRound, ...current]).readLogs,
    summarize: (rows, options) => { captured.push(rows.map((row) => row.created_at)); return summarize(rows, options); },
    evaluate: (session) => { evaluated.push(session); return { alerts: [], metrics: { appType: session.appType, requests: session.requests } }; },
  });
  made.watch.observe({ now: NOW, activeApps: ['codex'] });
  assert.equal(captured.length, 1, '满 90 秒才评估');
  assert.deepEqual(captured[0], current.map((row) => row.created_at), '只取上一次 90 秒分界之后的行');
  assert.ok(captured[0].every((at) => at > NOW_SEC - 320), '上一轮不能混进来');
  assert.equal(evaluated.length, 1);

  const notSettled = [
    baseRow('codex', 300), baseRow('codex', 240), baseRow('codex', 180),
    baseRow('codex', 120), baseRow('codex', 60),
  ];
  const made2 = await readyWatch({
    readLogs: makeReader(notSettled).readLogs,
    summarize: (...args) => { captured.push(args); return summarize(...args); },
    evaluate: (session) => { evaluated.push(session); return { alerts: [], metrics: { appType: session.appType } }; },
  });
  captured.length = 0;
  evaluated.length = 0;
  made2.watch.observe({ now: NOW, activeApps: ['codex'] });
  assert.equal(captured.length, 0, '最后一次请求距今不足 90 秒，一轮还没结束');
  assert.equal(evaluated.length, 0);
});

test('60 秒节流：60 秒内重复 observe 不做任何读取与工作', async () => {
  const recent = alertRound(NOW);
  const { readLogs, reads } = makeReader(recent);
  const made = await readyWatch({ readLogs });
  made.watch.observe({ now: NOW, activeApps: ['codex'] });
  const afterFirst = reads.length;
  assert.equal(afterFirst, 1, '本次工作只读最近 35 分钟');
  const skipped = made.watch.observe({ now: NOW + 59 * 1000, activeApps: ['codex'] });
  assert.equal(skipped.skipped, true);
  assert.equal(reads.length, afterFirst, '节流期内不能读日志');
  const worked = made.watch.observe({ now: NOW + 60 * 1000, activeApps: ['codex'] });
  assert.equal(worked.skipped, false);
  assert.equal(reads.length, afterFirst + 1, '满 60 秒只读最近 35 分钟');
});

test('字段映射：cacheSemantics / firstTokenMs / model 正确映射给 evaluate，detail 产出展示字段', async () => {
  const nowSec = Math.floor(NOW / 1000);
  const rows = [
    { app_type: 'codex', model: 'm-a', input_tokens: 10000, cache_read_tokens: 10000, cache_creation_tokens: 5, input_token_semantics: 2, first_token_ms: 4000, status_code: 200, total_cost_usd: 0.01, created_at: nowSec - 220 },
    { app_type: 'codex', model: 'm-a', input_tokens: 10000, cache_read_tokens: 10000, cache_creation_tokens: 0, input_token_semantics: 2, first_token_ms: 5000, status_code: 500, total_cost_usd: 0, created_at: nowSec - 190 },
    { app_type: 'codex', model: 'm-b', input_tokens: 10000, cache_read_tokens: 10000, cache_creation_tokens: 0, input_token_semantics: 2, first_token_ms: 6000, status_code: 200, total_cost_usd: 0, created_at: nowSec - 160 },
    { app_type: 'codex', model: 'm-a', input_tokens: 10000, cache_read_tokens: 10000, cache_creation_tokens: 0, input_token_semantics: 2, first_token_ms: 7000, status_code: 200, total_cost_usd: 0, created_at: nowSec - 130 },
    { app_type: 'codex', model: 'm-c', input_tokens: 10000, cache_read_tokens: 10000, cache_creation_tokens: 0, input_token_semantics: 2, first_token_ms: 8000, status_code: 200, total_cost_usd: 0, created_at: nowSec - 100 },
  ];
  const seen = [];
  const made = await readyWatch({
    readLogs: makeReader(rows).readLogs,
    evaluate: (session, baseline, opts) => {
      seen.push({ session, baseline, opts });
      return {
        alerts: [],
        metrics: {
          appType: 'codex', model: session.model, cacheHitRate: 0.5, firstTokenP50Ms: 6000, baselineFirstTokenP50Ms: 1000,
          requests: 5, errors: 1, errorRate: 1 / 5, inferred: false,
        },
      };
    },
  });
  made.watch.observe({ now: NOW, activeApps: ['codex'] });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].session, {
    appType: 'codex',
    model: 'm-a',
    requests: 5,
    errors: 1,
    inputTokens: 50000,
    cacheReadTokens: 50000,
    cacheCreationTokens: 5,
    inputTokenSemantics: 2,
    cacheHitRate: 0.5,
    cacheSamples: 5,
    cacheTokenTotal: 100000,
    inferred: false,
    errorRate: 1 / 5,
    errorSamples: 5,
    firstTokenP50Ms: 6000,
    firstTokenSamples: 5,
  });
  assert.equal(seen[0].opts.appType, 'codex');
  assert.equal(seen[0].opts.model, 'm-a');
  assert.equal(seen[0].baseline, BASE, 'evaluate 收到异步算好的 baseline');
  const detail = made.watch.detail();
  const { lines, ...rest } = detail.callQuality.codex;
  assert.deepEqual(rest, {
    cacheHitRate: 0.5,
    firstTokenP50Ms: 6000,
    requests: 5,
    errorRate: 1 / 5,
    costUsd: 0.01,
    totalTokens: 100005,
    inferred: false,
    relay: false,
    flagged: false,
    at: NOW,
  });
  assert.equal(lines.length, 3);
  assert.equal(lines[0].t, 'Codex 缓存命中 50%');
  assert.equal(lines[1].t, '首字 6秒');
  assert.equal(lines[2].t, '错误率 20% · 这轮 5 次');
});

test('每轮结束后直接显示：请求数 >= 5 每轮显示一次，碎片 < 5 不显示也不更新 detail，同一轮不重复', async () => {
  let recent = alertRound(NOW);
  const evaluated = [];
  const made = await readyWatch({
    readLogs: makeReader(() => recent).readLogs,
    evaluate: (session, baseline, opts) => {
      evaluated.push(session.appType);
      return evaluate(session, baseline, opts);
    },
  });
  const { watch } = made;
  watch.observe({ now: NOW, activeApps: ['codex'] });
  assert.equal(evaluated.length, 1);
  assert.equal(made.reports.length, 1, '有标记的轮次也显示数据');
  assert.equal(made.reports[0].flagged, true);
  assert.equal(made.reports[0].alerts[0].kind, 'cache-hit-low');
  assert.equal(made.reports[0].lines[0].t, 'Codex 缓存命中 60% · 偏低');
  assert.equal(made.reports[0].lines[0].c, '#e0433f');
  const firstDetail = made.watch.detail().callQuality.codex;
  assert.equal(firstDetail.flagged, true);

  // 同一轮（标识不变）：冷却期满也不再评估/显示；不写任何历史。
  for (const offset of [MIN, 5 * MIN, 31 * MIN]) {
    watch.observe({ now: NOW + offset, activeApps: ['codex'] });
  }
  assert.equal(evaluated.length, 1, '同一标识只评估一次');
  assert.equal(made.reports.length, 1, '同一轮不重复显示');
  assert.equal(made.watch.detail().callQuality.codex.at, NOW, 'detail 保留上一轮数据');

  // 正常轮次（>=5）也显示，但 flagged 为 false。
  recent = quietRound(NOW + 33 * MIN);
  watch.observe({ now: NOW + 34 * MIN, activeApps: ['codex'] });
  assert.equal(evaluated.length, 2);
  assert.equal(made.reports.length, 2);
  assert.equal(made.reports[1].flagged, false);
  assert.deepEqual(made.reports[1].alerts, []);
  assert.equal(made.reports[1].lines[0].t, 'Codex 缓存命中 95%');
  assert.equal(made.reports[1].lines[0].c, undefined, '正常轮次不加评价词也不标红');
  const normalAt = NOW + 34 * MIN;
  assert.equal(made.watch.detail().callQuality.codex.flagged, false);
  assert.equal(made.watch.detail().callQuality.codex.at, normalAt);

  // 碎片轮次（4 次请求）：结束也不显示、不评估、不更新 detail。
  recent = fragmentRound(NOW + 40 * MIN);
  watch.observe({ now: NOW + 41 * MIN, activeApps: ['codex'] });
  assert.equal(evaluated.length, 2, '少于 5 次请求的碎片轮次不评估');
  assert.equal(made.reports.length, 2, '碎片轮次不显示');
  assert.equal(made.watch.detail().callQuality.codex.at, normalAt, '碎片轮次不更新 detail');
});

test('只对 activeApps 里的工具显示；detail 只放 activeApps 里的工具', async () => {
  const rows = [...alertRound(NOW, 'codex'), ...alertRound(NOW, 'zcode')];
  const reports = [];
  const providers = [
    { appType: 'codex', isOfficial: false, host: 'codex.relay.example' },
    { appType: 'zcode', isOfficial: false, host: 'zcode.relay.example' },
  ];
  const made = await readyWatch({
    readLogs: makeReader(rows).readLogs,
    accounts: { activeProviders: () => providers },
    onReport: (payload) => reports.push(payload),
  }, ['codex']);
  const result = made.watch.observe({ now: NOW, activeApps: ['codex'] });
  assert.deepEqual(result.evaluated.sort(), ['codex', 'zcode'], '两个工具都完成评估');
  assert.equal(reports.length, 1, '非活跃工具静默，不显示');
  assert.equal(reports[0].appType, 'codex');
  const detail = made.watch.detail();
  assert.deepEqual(Object.keys(detail.callQuality), ['codex'], 'detail.callQuality 只放 activeApps 里的工具');
  assert.ok(detail.activeRelays.codex && detail.activeRelays.zcode, 'activeRelays 保留全部当前供应商的主机名');
  assert.equal(detail.detected, true, '有 activeProviders 即视为已检测到 CC Switch');
});

test('基线异步：首次请求近 14 天、未就绪时跳过评估、6 小时才重读，最近窗口只读 35 分钟', async () => {
  const resolvers = [];
  const baselineRequests = [];
  const reads = [];
  const evaluated = [];
  const recent = alertRound(NOW + MIN);
  const made = makeWatch({
    readLogs: (options) => { reads.push({ ...options }); return recent; },
    requestBaseline: (message) => {
      baselineRequests.push(message);
      return new Promise((resolve) => resolvers.push(resolve));
    },
    evaluate: (session) => { evaluated.push(session); return { alerts: [], metrics: { appType: session.appType, requests: session.requests } }; },
  });
  const { watch } = made;

  const first = watch.observe({ now: NOW, activeApps: ['codex'] });
  assert.equal(first.skipped, true, '基线还在算：observe 直接跳过评估');
  assert.deepEqual(baselineRequests, [{ op: 'baseline', sinceSec: Math.floor((NOW - 14 * DAY) / 1000) }]);
  assert.equal(reads.length, 0, '未就绪时不读最近窗口');
  assert.equal(evaluated.length, 0, '未就绪时不评估');
  assert.deepEqual(watch.detail().callQuality, {});

  resolvers[0](BASE);
  await flush();
  watch.observe({ now: NOW + MIN, activeApps: ['codex'] });
  assert.equal(evaluated.length, 1, '基线就绪后下一次工作正常评估');
  assert.equal(reads.length, 1);
  assert.equal(reads[0].sinceSec, Math.floor((NOW + MIN - 35 * MIN) / 1000));
  assert.equal(reads[0].untilSec, Math.floor((NOW + MIN) / 1000));
  assert.ok(!reads[0].columns.some((column) => ['error_message', 'session_id', 'provider_id'].includes(column)));
  assert.equal(baselineRequests.length, 1, '缓存期内不重读基线');

  watch.observe({ now: NOW + 2 * MIN, activeApps: ['codex'] });
  assert.equal(baselineRequests.length, 1, '6 小时缓存');

  watch.observe({ now: NOW + 6 * HOUR, activeApps: ['codex'] });
  assert.equal(baselineRequests.length, 2, '满 6 小时才重读基线');
  assert.deepEqual(baselineRequests[1], { op: 'baseline', sinceSec: Math.floor((NOW + 6 * HOUR - 14 * DAY) / 1000) });
  resolvers[1](BASE);
  await flush();
});

test('回归：一轮持续超过 35 分钟，结束后第 2、3、4、5 分钟窗口滑动也只显示一次', async () => {
  const nowSec = Math.floor(NOW / 1000);
  const rows = [];
  for (let offset = 100; offset <= 3100; offset += 70) {
    rows.push({
      app_type: 'codex', model: 'gpt-5', input_tokens: 100000, output_tokens: 1000,
      cache_read_tokens: 95000, cache_creation_tokens: 0, input_token_semantics: 1,
      first_token_ms: 1000, status_code: 200, total_cost_usd: 0,
      created_at: nowSec - offset,
    });
  }
  const calls = [];
  const made = await readyWatch({
    readLogs: makeReader(rows).readLogs,
    evaluate: (session, baseline, opts) => { calls.push(session.requests); return evaluate(session, baseline, opts); },
  });
  const { watch } = made;
  watch.observe({ now: NOW, activeApps: ['codex'] });
  assert.equal(made.reports.length, 1);
  assert.equal(calls.length, 1);
  for (const offset of [2 * MIN, 3 * MIN, 4 * MIN, 5 * MIN]) {
    watch.observe({ now: NOW + offset, activeApps: ['codex'] });
  }
  assert.equal(made.reports.length, 1, '窗口滑动、请求数减少后同一轮不重复弹出');
  assert.equal(calls.length, 1, '同一轮只评估一次');
});

test('基线 utilityProcess 算完即关闭，6 小时后重读再拉起', async () => {
  let forks = 0;
  let kills = 0;
  const fork = () => {
    forks += 1;
    const handlers = {};
    const worker = {
      on(event, fn) { handlers[event] = fn; return worker; },
      postMessage(message) {
        setImmediate(() => { if (handlers.message) handlers.message({ id: message.id, ok: true, value: { baseline: BASE } }); });
      },
      kill() { kills += 1; },
    };
    return worker;
  };
  const watch = createCallQualityWatch({
    readLogs: () => [],
    accounts: { activeProviders: () => [] },
    fork,
    detect: () => false,
  });
  watch.observe({ now: BEFORE, activeApps: [] });
  await flush();
  await flush();
  assert.equal(forks, 1);
  assert.equal(kills, 1, '基线算完就关掉 utilityProcess，不留空闲进程');
  watch.observe({ now: BEFORE + 6 * HOUR + MIN, activeApps: [] });
  assert.equal(forks, 2, '6 小时后重读会重新拉起 worker');
  await flush();
  await flush();
  assert.equal(kills, 2);
});

test('基线超时或失败：退回「不判」，10 分钟后重试而不是停 6 小时', async () => {
  const rows = alertRound(NOW).map((row, index) => ({
    ...row,
    status_code: index < 3 ? 500 : 200,
  }));
  const reports = [];
  let baselineCalls = 0;
  const made = makeWatch({
    readLogs: makeReader(rows).readLogs,
    requestBaseline: () => { baselineCalls += 1; return Promise.reject(new Error('worker timeout')); },
    onReport: (payload) => reports.push(payload),
  });
  made.watch.observe({ now: BEFORE, activeApps: ['codex'] });
  await flush();
  const result = made.watch.observe({ now: NOW, activeApps: ['codex'] });
  assert.deepEqual(result.evaluated, ['codex']);
  assert.equal(reports.length, 1, '有错误率高告警');
  assert.deepEqual(reports[0].alerts.map((alert) => alert.kind), ['error-rate-high'], '无基线时缓存告警不判');
  assert.deepEqual(reports[0].lines.map((line) => line.t), [
    'Codex 缓存命中 60%',
    '首字 1秒',
    '错误率 60% · 偏高 · 这轮 5 次',
  ]);
  assert.equal(baselineCalls, 1);

  made.watch.observe({ now: BEFORE + 9 * MIN, activeApps: ['codex'] });
  assert.equal(baselineCalls, 1, '失败后 10 分钟内不重试，按无基线不判');
  const retrying = made.watch.observe({ now: BEFORE + 10 * MIN, activeApps: ['codex'] });
  assert.equal(baselineCalls, 2, '失败满 10 分钟重试基线');
  assert.equal(retrying.skipped, true, '重试期间跳过评估，不阻塞');
  await flush();
});

test('默认 accounts 模块：传入 home，activeRelays 非空且 relay 为真', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-cq-relay-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '.cc-switch'), { recursive: true });
  fs.writeFileSync(path.join(home, '.cc-switch', 'settings.json'), JSON.stringify({ currentProviderCodex: 'p-codex' }));
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(home, '.cc-switch', 'cc-switch.db'));
  try {
    db.exec(`CREATE TABLE providers (
      id TEXT PRIMARY KEY, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT,
      category TEXT, meta TEXT, is_current INTEGER, in_failover_queue INTEGER,
      limit_daily_usd REAL, limit_monthly_usd REAL
    )`);
    db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(
      'p-codex', 'codex', 'Relay Codex',
      JSON.stringify({ config: 'model_provider = "relay"\n[model_providers.relay]\nbase_url = "https://codex.relay.example/v1"\n' }),
      null, 'custom', '{}', 1, 0, null, null,
    );
  } finally {
    db.close();
  }
  const made = await readyWatch({
    home,
    accounts: undefined, // 走默认 cc-switch-accounts 模块，验证 home 透传
    readLogs: makeReader(alertRound(NOW)).readLogs,
  });
  made.watch.observe({ now: NOW, activeApps: ['codex'] });
  const detail = made.watch.detail();
  assert.deepEqual(detail.activeRelays.codex, { host: 'codex.relay.example', isOfficial: false });
  assert.equal(detail.callQuality.codex.relay, true, 'detail 每个工具条目带 relay');
  assert.equal(made.reports.length, 1);
  assert.equal(made.reports[0].lines[0].c, '#e0433f');
});

test('当前供应商缓存最多 5 分钟读一次 activeProviders(home)', async () => {
  let providerReads = 0;
  let seenHome = null;
  const made = await readyWatch({
    home: 'C:/fixture-home',
    readLogs: () => [],
    accounts: { activeProviders: (home) => { providerReads += 1; seenHome = home; return [{ appType: 'codex', isOfficial: false, host: 'relay.example' }]; } },
  });
  assert.equal(providerReads, 1);
  assert.equal(seenHome, 'C:/fixture-home');
  made.watch.observe({ now: BEFORE + MIN, activeApps: ['codex'] });
  made.watch.observe({ now: BEFORE + 4 * MIN, activeApps: ['codex'] });
  assert.equal(providerReads, 1, '5 分钟内复用缓存，不重读 providers 表');
  made.watch.observe({ now: BEFORE + 5 * MIN, activeApps: ['codex'] });
  assert.equal(providerReads, 2, '满 5 分钟才重读');
});

test('call-quality-worker 只取基线六列并在 worker 入口返回 baseline', (t) => {
  assert.deepEqual(Array.from(worker.BASELINE_COLUMNS), [
    'app_type', 'model', 'input_tokens', 'cache_read_tokens', 'input_token_semantics', 'first_token_ms',
  ]);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-cq-worker-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '.cc-switch'), { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(home, '.cc-switch', 'cc-switch.db'));
  try {
    db.exec(`CREATE TABLE proxy_request_logs (
      app_type TEXT, model TEXT, input_tokens INTEGER, cache_read_tokens INTEGER,
      input_token_semantics INTEGER, first_token_ms INTEGER, created_at INTEGER, error_message TEXT
    )`);
    const insert = db.prepare('INSERT INTO proxy_request_logs VALUES (?,?,?,?,?,?,?,?)');
    for (let i = 0; i < 32; i += 1) {
      insert.run('codex', 'gpt-5', 100000, 95000, 1, 1000, NOW_SEC - 3600 - i, 'secret error text');
    }
  } finally {
    db.close();
  }
  const value = worker.handle({ op: 'baseline', sinceSec: NOW_SEC - 2 * 86400, home });
  assert.ok(value.baseline && value.baseline.byApp.codex, 'worker 返回 baseline');
  assert.equal(value.baseline.byApp.codex.cacheHitRate, 0.95);
  assert.equal(value.baseline.byApp.codex.firstTokenP50Ms, 1000);
  assert.equal(value.baseline.byApp.codex.cacheSamples, 32);
  assert.equal(JSON.stringify(value).includes('secret error text'), false, '未选中的列不进入结果');
});

test('detail 的 detected 与真实读取失败兜底：读日志抛错不崩溃', async () => {
  const watch = createCallQualityWatch({
    readLogs: () => { throw new Error('sqlite locked'); },
    accounts: { activeProviders: () => { throw new Error('locked'); } },
    requestBaseline: () => Promise.resolve(BASE),
    detect: () => true,
  });
  assert.doesNotThrow(() => watch.observe({ now: BEFORE, activeApps: ['codex'] }));
  await flush();
  assert.doesNotThrow(() => watch.observe({ now: NOW, activeApps: ['codex'] }));
  const detail = watch.detail();
  assert.deepEqual(detail.callQuality, {});
  assert.deepEqual(detail.activeRelays, {});
  assert.equal(detail.detected, true);
});

function mainQualityFixture() {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const binding = source.split('\n').find(line => line.includes("require('./call-quality-watch')"));
  const begin = source.indexOf('let callQualityWatch =');
  const end = source.indexOf('function pushData()', begin);
  assert.ok(binding && begin >= 0 && end > begin);
  const notify = { callQuality: false, quietHours: '' };
  const messages = [];
  const bubbles = [];
  const timers = [];
  let now = BEFORE;
  let creations = 0;
  const reader = makeReader(() => alertRound(now));
  const sandbox = {
    ...require('../src/main/call-quality'),
    QUALITY_APPS: require('../src/main/cc-switch-metrics').QUALITY_APPS,
    require(id) {
      assert.equal(id, './call-quality-watch');
      const quality = require('../src/main/call-quality-watch');
      return { ...quality, createCallQualityWatch(options) {
        creations++;
        return quality.createCallQualityWatch({
          ...options, readLogs: reader.readLogs, requestBaseline: async () => BASE,
          accounts: { activeProviders: () => [] }, detect: () => false,
        });
      } };
    },
    config: { data: { notify } }, Date: { now: () => now },
    foreground: { tool: 'codex' }, lastActivity: {}, recent: null,
    handoffJob: null, lastHandoffJob: null,
    notifyEngine: { inQuietHours: hours => Boolean(hours) },
    pushNotification(message) { messages.push(message); return message; },
    sendPet(channel, command) { bubbles.push(command); },
    setTimeout(callback) { timers.push(callback); },
    state: { data: {}, saveSoon() {} }, sendSettings() {}, updateTrayMenu() {}, pushData() {},
  };
  const api = require('node:vm').runInNewContext(
    binding + '\n' + source.slice(begin, end) +
    '\n({ tick: callQualityTick, report: callQualityReport, detail: () => callQualityWatch.detail() })', sandbox);
  return { api, notify, messages, bubbles, timers, sandbox, reader,
    creations: () => creations, advance: () => { now += MIN; } };
}

test('主进程接线从关闭到开启，读取模拟指标并投递异常', async () => {
  const f = mainQualityFixture();
  f.api.tick();
  assert.equal(f.creations(), 0);
  assert.equal(f.reader.reads.length, 0);
  f.notify.callQuality = true;
  f.api.tick();
  await flush();
  f.advance();
  f.api.tick();
  assert.equal(f.creations(), 1);
  assert.equal(f.reader.reads.length, 1);
  assert.equal(f.api.detail().callQuality.codex.cacheHitRate, 0.6);
  assert.equal(f.messages[0].kind, 'quality');
  assert.equal(f.bubbles[0].name, 'say');
  assert.equal(f.bubbles[0].action, 'call-quality-trend');
  assert.deepEqual(f.bubbles[0].lines.map((line) => line.t), ['Codex 缓存命中 60% · 偏低']);
  f.notify.callQuality = false;
  f.advance();
  f.api.tick();
  assert.equal(f.reader.reads.length, 1);
});

for (const gate of ['quietHours', 'handoff', 'disabled']) {
  test('排队的调用质量气泡在显示时复核 ' + gate, () => {
    const f = mainQualityFixture();
    f.notify.callQuality = true;
    const report = { appType: 'codex', alerts: [{ kind: 'cache-hit-low', sessionRate: 0.25 }] };
    f.api.report(report);
    f.api.report({ ...report, appType: 'zcode' });
    assert.equal(f.messages.length, 2);
    assert.equal(f.bubbles.length, 1);
    assert.equal(f.timers.length, 1);
    if (gate === 'quietHours') f.notify.quietHours = '00:00-23:59';
    if (gate === 'handoff') f.sandbox.handoffJob = {};
    if (gate === 'disabled') f.notify.callQuality = false;
    f.timers[0]();
    assert.equal(f.bubbles.length, 1);
    assert.ok(!f.messages[1].read);
  });
}


test('连续异常更新数值，同轮不重复，缺样本待复测，恢复按工具和指标隔离', async () => {
  const many = (now, appType, patch) => [
    ...roundAt(now, appType, patch),
    ...[200, 220, 240].map((secondsAgo) => baseRow(appType, secondsAgo, {
      created_at: (now / 1000) - secondsAgo, ...patch,
    })),
  ];
  const abnormal = { cache_read_tokens: 60_000, first_token_ms: 20_000, status_code: 500 };
  let rows = [...many(NOW, 'codex', abnormal), ...alertRound(NOW, 'zcode')];
  const { watch, reports } = await readyWatch({ readLogs: () => rows }, ['codex', 'zcode']);
  const observe = (now) => watch.observe({ now, activeApps: ['codex', 'zcode'] });
  const alerts = (app) => watch.detail().callQualityAlerts.filter((item) => item.appType === app);

  observe(NOW);
  assert.deepEqual(alerts('codex').map(({ kind, value, stale }) => ({ kind, value, stale })), [
    { kind: 'cache', value: 0.6, stale: false },
    { kind: 'first-token', value: 20_000, stale: false },
    { kind: 'error', value: 1, stale: false },
  ]);
  assert.equal(reports.length, 2);
  assert.deepEqual(observe(NOW + MIN).evaluated, []);
  assert.equal(reports.length, 2);
  assert.ok(alerts('codex').every((item) => item.stale));

  rows = many(NOW + 6 * MIN, 'codex', { ...abnormal, cache_read_tokens: 50_000 });
  observe(NOW + 6 * MIN);
  assert.equal(alerts('codex')[0].value, 0.5);
  assert.equal(alerts('codex')[0].stale, false);

  rows = [];
  observe(NOW + 7 * MIN);
  assert.ok(alerts('codex').every((item) => item.stale));

  rows = many(NOW + 12 * MIN, 'codex', { first_token_ms: null, status_code: null });
  observe(NOW + 12 * MIN);
  assert.deepEqual(alerts('codex').map((alert) => alert.kind), ['first-token', 'error']);
  assert.ok(alerts('codex').every((item) => item.stale));
  assert.equal(alerts('zcode').length, 1);

  rows = roundAt(NOW + 18 * MIN, 'codex');
  observe(NOW + 18 * MIN);
  assert.deepEqual(alerts('codex').map((alert) => alert.kind), ['first-token']);

  rows = many(NOW + 24 * MIN, 'codex', {});
  observe(NOW + 24 * MIN);
  assert.equal(alerts('codex').length, 0);
  assert.equal(alerts('zcode').length, 1);
});

test('恢复观察后旧异常待复测，重放旧轮不能覆盖数值或清除异常', async () => {
  let rows = roundAt(NOW, 'codex');
  const observedAt = NOW - 100_000;
  const { watch } = await readyWatch({
    readLogs: () => rows,
    previousAlerts: [{ appType: 'codex', kind: 'cache', value: 0.5, observedAt, private: 'secret' }],
  });
  watch.observe({ now: NOW, activeApps: ['codex'] });
  assert.deepEqual(watch.detail().callQualityAlerts, [
    { appType: 'codex', kind: 'cache', value: 0.5, observedAt, stale: true },
  ]);
  rows = roundAt(NOW + 6 * MIN, 'codex');
  watch.observe({ now: NOW + 6 * MIN, activeApps: ['codex'] });
  assert.deepEqual(watch.detail().callQualityAlerts, []);
});
