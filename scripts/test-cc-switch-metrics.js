'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  readRequestLogs,
  summarize,
  sessionMetrics,
  rollingWindow,
  percentile,
} = require('../src/main/cc-switch-metrics');

const FULL_COLUMNS = [
  'request_id', 'provider_id', 'app_type', 'model', 'request_model', 'pricing_model',
  'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_creation_tokens',
  'input_token_semantics', 'input_cost_usd', 'output_cost_usd', 'cache_read_cost_usd',
  'cache_creation_cost_usd', 'total_cost_usd', 'latency_ms', 'first_token_ms',
  'duration_ms', 'status_code', 'error_message', 'session_id', 'provider_type',
  'is_streaming', 'cost_multiplier', 'created_at', 'data_source',
];

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-metrics-'));
  fs.mkdirSync(path.join(home, '.cc-switch'), { recursive: true });
  return home;
}

function openDb(home) {
  const { DatabaseSync } = require('node:sqlite');
  const dbPath = path.join(home, '.cc-switch', 'cc-switch.db');
  return { db: new DatabaseSync(dbPath), dbPath };
}

function createFullTable(db) {
  db.exec(`CREATE TABLE proxy_request_logs (
    request_id TEXT,
    provider_id TEXT,
    app_type TEXT,
    model TEXT,
    request_model TEXT,
    pricing_model TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_creation_tokens INTEGER,
    input_token_semantics INTEGER,
    input_cost_usd REAL,
    output_cost_usd REAL,
    cache_read_cost_usd REAL,
    cache_creation_cost_usd REAL,
    total_cost_usd REAL,
    latency_ms INTEGER,
    first_token_ms INTEGER,
    duration_ms INTEGER,
    status_code INTEGER,
    error_message TEXT,
    session_id TEXT,
    provider_type TEXT,
    is_streaming INTEGER,
    cost_multiplier REAL,
    created_at INTEGER,
    data_source TEXT
  )`);
}

function insertRow(db, row) {
  const keys = Object.keys(row);
  const stmt = db.prepare(
    `INSERT INTO proxy_request_logs (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
  );
  stmt.run(...keys.map((key) => row[key]));
}

function cleanup(home) {
  try {
    fs.rmSync(home, { recursive: true, force: true });
  } catch (_) {
    // best-effort temp cleanup
  }
}

test('readRequestLogs: missing database, missing table, and locked failures return []', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-metrics-empty-'));
  try {
    // No .cc-switch directory at all.
    assert.deepEqual(readRequestLogs({ home }), []);
    // Directory exists but database file is missing.
    fs.mkdirSync(path.join(home, '.cc-switch'), { recursive: true });
    assert.deepEqual(readRequestLogs({ home }), []);
  } finally {
    cleanup(home);
  }

  const tableHome = makeHome();
  try {
    const { db } = openDb(tableHome);
    db.exec('CREATE TABLE unrelated (id INTEGER)');
    db.close();
    // Database exists without proxy_request_logs.
    assert.deepEqual(readRequestLogs({ home: tableHome }), []);
  } finally {
    cleanup(tableHome);
  }

  const lockHome = makeHome();
  try {
    const { db } = openDb(lockHome);
    createFullTable(db);
    insertRow(db, { request_id: 'locked-row', app_type: 'codex', created_at: 10, status_code: 200 });
    db.exec('BEGIN EXCLUSIVE');
    try {
      // A locked database must degrade to [] rather than throw.
      assert.deepEqual(readRequestLogs({ home: lockHome }), []);
    } finally {
      db.exec('ROLLBACK');
      db.close();
    }
    assert.equal(readRequestLogs({ home: lockHome }).length, 1);
  } finally {
    cleanup(lockHome);
  }
});

test('readRequestLogs: filters by sinceSec and appTypes, closes handle, survives big integers', () => {
  const home = makeHome();
  try {
    const { db, dbPath } = openDb(home);
    createFullTable(db);
    // Another table with nanosecond-scale integers beyond Number.MAX_SAFE_INTEGER.
    db.exec('CREATE TABLE audit_events (id INTEGER, happened_at_ns INTEGER)');
    db.exec("INSERT INTO audit_events (id, happened_at_ns) VALUES (1, 1765000000000000000)");

    insertRow(db, { request_id: 'r1', app_type: 'codex', created_at: 100, status_code: 200, input_tokens: 100 });
    insertRow(db, { request_id: 'r2', app_type: 'zcode', created_at: 200, status_code: 200, input_tokens: 100 });
    insertRow(db, { request_id: 'r3', app_type: 'codex', created_at: 300, status_code: 200, input_tokens: 100 });
    insertRow(db, { request_id: 'r4', app_type: 'claude', created_at: 400, status_code: 500, input_tokens: 100 });
    db.close();

    const all = readRequestLogs({ home });
    assert.equal(all.length, 4);
    assert.deepEqual(all.map((row) => row.request_id), ['r1', 'r2', 'r3', 'r4']);

    const since = readRequestLogs({ home, sinceSec: 200 });
    assert.deepEqual(since.map((row) => row.request_id), ['r2', 'r3', 'r4']);

    const codex = readRequestLogs({ home, sinceSec: 150, appTypes: ['codex', 'claude'] });
    assert.deepEqual(codex.map((row) => row.request_id), ['r3', 'r4']);

    const none = readRequestLogs({ home, appTypes: ['missing-app'] });
    assert.deepEqual(none, []);

    // Connection must be closed: Windows refuses to unlink an open database file.
    assert.doesNotThrow(() => fs.unlinkSync(dbPath));
  } finally {
    cleanup(home);
  }
});

test('readRequestLogs: optional columns selects only the requested baseline columns', () => {
  const home = makeHome();
  try {
    const { db } = openDb(home);
    createFullTable(db);
    insertRow(db, {
      request_id: 'r1', app_type: 'codex', model: 'gpt-5', input_tokens: 1000, cache_read_tokens: 950,
      input_token_semantics: 1, first_token_ms: 1200, created_at: 200, status_code: 200,
    });
    db.close();

    const baselineColumns = ['app_type', 'model', 'input_tokens', 'cache_read_tokens', 'input_token_semantics', 'first_token_ms'];
    const rows = readRequestLogs({ home, sinceSec: 100, columns: baselineColumns });
    assert.equal(rows.length, 1);
    assert.deepEqual(Object.keys(rows[0]).sort(), [...baselineColumns].sort(), '只返回请求的列');
    assert.equal(rows[0].app_type, 'codex');
    assert.equal(rows[0].first_token_ms, 1200);

    const filtered = readRequestLogs({ home, sinceSec: 100, columns: ['app_type', 'bad-col; DROP TABLE x', 123] });
    assert.deepEqual(Object.keys(filtered[0]), ['app_type'], '非法列名被忽略');

    const all = readRequestLogs({ home, sinceSec: 100, columns: [] });
    assert.ok(Object.keys(all[0]).length > baselineColumns.length, '空列表退回全列');
  } finally {
    cleanup(home);
  }
});

test('summarize: cache hit rate follows input_token_semantics and flags inferred', () => {
  const rows = [
    // codex semantics=1: input already includes cache. 400/1000 and 600/1000 => 1000/2000 = 0.5.
    { app_type: 'codex', input_token_semantics: 1, input_tokens: 1000, cache_read_tokens: 400, status_code: 200, created_at: 10 },
    { app_type: 'codex', input_token_semantics: 1, input_tokens: 1000, cache_read_tokens: 600, status_code: 200, created_at: 20 },
    // zcode semantics=2: input excludes cache. 600/(400+600) = 0.6.
    { app_type: 'zcode', input_token_semantics: 2, input_tokens: 400, cache_read_tokens: 600, status_code: 200, created_at: 30 },
    // claude semantics=0: unknown, same formula as 2, flagged inferred. 750/(250+750) = 0.75.
    { app_type: 'claude', input_token_semantics: 0, input_tokens: 250, cache_read_tokens: 750, status_code: 200, created_at: 40 },
  ];

  const groups = summarize(rows, { now: 100 });
  assert.deepEqual(groups.map((group) => group.appType), ['claude', 'codex', 'zcode']);

  const byType = Object.fromEntries(groups.map((group) => [group.appType, group]));

  assert.equal(byType.codex.cacheSemantics, 1);
  assert.equal(byType.codex.inferredCache, false);
  assert.equal(byType.codex.cacheHitRate, 0.5);

  assert.equal(byType.zcode.cacheSemantics, 2);
  assert.equal(byType.zcode.inferredCache, false);
  assert.equal(byType.zcode.cacheHitRate, 0.6);

  assert.equal(byType.claude.cacheSemantics, 0);
  assert.equal(byType.claude.inferredCache, true);
  assert.equal(byType.claude.cacheHitRate, 0.75);

  // No token samples => hit rate null rather than a fake zero.
  const empty = summarize([{ app_type: 'codex', input_token_semantics: 1, input_tokens: 0, cache_read_tokens: 0 }]);
  assert.equal(empty[0].cacheHitRate, null);
});

test('summarize: excludes missing first-token samples, nearest-rank percentiles, totals', () => {
  const rows = [];
  for (let i = 1; i <= 10; i += 1) {
    rows.push({
      app_type: 'codex',
      input_token_semantics: 1,
      input_tokens: 100,
      output_tokens: 50,
      cache_read_tokens: 10,
      cache_creation_tokens: 5,
      total_cost_usd: 0.01,
      first_token_ms: i * 10,
      duration_ms: 1000 + i * 100,
      status_code: 200,
      created_at: i,
    });
  }
  // No first-token sampling (null / 0) must be excluded and counted, not treated as 0 ms.
  rows.push({ app_type: 'codex', input_token_semantics: 1, first_token_ms: null, duration_ms: 500, status_code: 200 });
  rows.push({ app_type: 'codex', input_token_semantics: 1, first_token_ms: 0, duration_ms: 600, status_code: 200 });

  const [group] = summarize(rows, { now: 100 });
  assert.equal(group.requests, 12);
  assert.equal(group.firstTokenMs.samples, 10);
  assert.equal(group.firstTokenMs.missing, 2);
  assert.equal(group.firstTokenMs.p50, 50);
  assert.equal(group.firstTokenMs.p90, 90);
  assert.equal(group.firstTokenMs.p99, 100);
  // durations: 1100..2000 plus 500,600 => rank 6 of 12 => 1400.
  assert.equal(group.durationMs.median, 1400);
  assert.equal(group.outputTokens, 500);
  assert.equal(group.cacheCreationTokens, 50);
  assert.ok(Math.abs(group.totalCostUsd - 0.1) < 1e-9);
});

test('summarize: error rate counts status_code >= 400 and degrades on missing columns', () => {
  const rows = [
    { app_type: 'zcode', status_code: 200, created_at: 1 },
    { app_type: 'zcode', status_code: 400, created_at: 2 },
    { app_type: 'zcode', status_code: 429, created_at: 3 },
    { app_type: 'zcode', status_code: 500, created_at: 4 },
    { app_type: 'zcode', status_code: 302, created_at: 5 },
  ];
  const [group] = summarize(rows, { now: 10 });
  assert.equal(group.errors, 3);
  assert.equal(group.errorRate, 0.6);

  // Completely empty input yields no groups.
  assert.deepEqual(summarize([]), []);
});

test('missing columns degrade without throwing (no first_token_ms, semantics, duration, cost)', () => {
  const home = makeHome();
  try {
    const { db } = openDb(home);
    db.exec(`CREATE TABLE proxy_request_logs (
      app_type TEXT, input_tokens INTEGER, cache_read_tokens INTEGER, status_code INTEGER, created_at INTEGER
    )`);
    db.exec("INSERT INTO proxy_request_logs VALUES ('opencode', 250, 750, 200, 10)");
    db.exec("INSERT INTO proxy_request_logs VALUES ('opencode', 250, 750, 500, 20)");
    db.close();

    const rows = readRequestLogs({ home, sinceSec: 0 });
    assert.equal(rows.length, 2);
    const [group] = summarize(rows, { now: 100 });
    assert.equal(group.firstTokenMs.p50, null);
    assert.equal(group.firstTokenMs.p90, null);
    assert.equal(group.firstTokenMs.p99, null);
    assert.equal(group.firstTokenMs.missing, 2);
    assert.equal(group.durationMs.median, null);
    assert.equal(group.cacheSemantics, null);
    assert.equal(group.inferredCache, true);
    assert.equal(group.cacheHitRate, 0.75);
    assert.equal(group.totalCostUsd, 0);
    assert.equal(group.errorRate, 0.5);
  } finally {
    cleanup(home);
  }
});

test('rollingWindow: keeps rows in [now - windowSec, now]', () => {
  const rows = [
    { id: 'too-old', created_at: 899 },
    { id: 'edge-start', created_at: 900 },
    { id: 'inside', created_at: 950 },
    { id: 'edge-end', created_at: 1000 },
    { id: 'future', created_at: 1001 },
    { id: 'missing', created_at: null },
  ];
  const kept = rollingWindow(rows, { now: 1000, windowSec: 100 });
  assert.deepEqual(kept.map((row) => row.id), ['edge-start', 'inside', 'edge-end']);
  assert.deepEqual(rollingWindow(rows, { now: 1000, windowSec: 0 }), []);
});

test('sessionMetrics: single-session metrics with span and requests per minute', () => {
  const rows = [];
  // 5 requests over 120 seconds => 2.5 requests/minute.
  for (let i = 0; i < 5; i += 1) {
    rows.push({
      app_type: 'dsh',
      session_id: 's1',
      input_token_semantics: 2,
      input_tokens: 100,
      cache_read_tokens: 100,
      output_tokens: 20,
      first_token_ms: 100 + i * 10,
      duration_ms: 500 + i * 100,
      total_cost_usd: 0.01,
      status_code: i === 4 ? 500 : 200,
      created_at: 1000 + i * 30,
    });
  }
  rows.push({ app_type: 'dsh', session_id: 's2', input_token_semantics: 2, input_tokens: 999, cache_read_tokens: 1, status_code: 200, created_at: 1000 });

  const metrics = sessionMetrics(rows, 's1', { now: 2000 });
  assert.equal(metrics.sessionId, 's1');
  assert.equal(metrics.requests, 5);
  assert.equal(metrics.errors, 1);
  assert.equal(metrics.errorRate, 0.2);
  assert.equal(metrics.inputTokens, 500);
  assert.equal(metrics.outputTokens, 100);
  assert.equal(metrics.cacheReadTokens, 500);
  assert.equal(metrics.cacheHitRate, 0.5);
  assert.equal(metrics.inferredCache, false);
  assert.equal(metrics.spanStart, 1000);
  assert.equal(metrics.spanEnd, 1120);
  assert.equal(metrics.spanSec, 120);
  assert.equal(metrics.requestsPerMinute, 2.5);

  const empty = sessionMetrics(rows, 'does-not-exist', { now: 2000 });
  assert.equal(empty.requests, 0);
  assert.equal(empty.errorRate, null);
  assert.equal(empty.cacheHitRate, null);
  assert.equal(empty.spanSec, 0);
  assert.equal(empty.requestsPerMinute, 0);
});

test('percentile uses nearest-rank and handles empty input', () => {
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([1, 2, 3, 4], 50), 2);
  assert.equal(percentile([1, 2, 3, 4], 90), 4);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 99), 10);
});
