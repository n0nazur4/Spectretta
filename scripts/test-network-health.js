'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createNetworkHealth } = require('../src/main/network-health');
const { classify, createLogReader, groupEvents } = require('../src/main/network-logs');
const { TARGETS, candidateDelays, observedRoutes, probeTLS, settingsFromRegistry, isBypassed } = require('../src/main/network-proxy');

async function workspace(t) {
  const base = path.join(os.tmpdir(), 'Spectretta-network-health-tests');
  await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function listen(t, server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return new URL('http://127.0.0.1:' + server.address().port);
}

test('native local timestamps, paired EOF, JSON scope, rotation and redacted history', async t => {
  const root = await workspace(t);
  const dir = path.join(root, 'Antigravity', 'logs');
  const log = path.join(dir, 'language_server.log');
  await fs.mkdir(dir, { recursive: true });
  let time = +new Date(2026, 11, 23, 14, 48);
  const prefix = 'ERROR: logging before google.Init: ';
  const loop = '2026/12/23 14:47:18 Read loop (req 51): err=unexpected EOF';
  const attempt = prefix + 'I1223 14:47:18.479950   21546 machine_generate.go:599] Run: attempt 1 failed (stream reading error: unexpected EOF), retrying in 4s';
  const report = prefix + 'I1223 14:47:20.460696   17234 aicode.go:561] Failed to make AI Code FetchLicenses request (https://aicode.googleapis.com): {';
  const json = ['  "error": {', '    "code":403,', '    "details":[{"reason":"LOCATION_NOT_ELIGIBLE"}]', '  }', '}'];
  await fs.writeFile(log, [loop, attempt, '{"prompt":"403 LOCATION_NOT_ELIGIBLE"}', 'E1223 14:47:19.123456 22 prompt.go:3] user input 429 and TLS', report, ...json.slice(0, 2), ''].join('\n'));
  await fs.utimes(log, time / 1000, time / 1000);
  let calls = 0;
  const options = { home: root, appData: root, userData: path.join(root, 'state'), now: () => time,
    readRoute: async () => ({ enabled: false, note: 'fixture' }), testTLS: () => { calls++; throw Error('unexpected'); } };
  let api = createNetworkHealth(options);
  let response = await api.read();
  assert.equal(calls, 0);
  const count = (r, kind) => r.events.filter(e => e.kind === kind).reduce((n, e) => n + e.count, 0);
  assert.equal(count(response, 'eof'), 1);
  assert.equal(response.events[0].at, +new Date(2026, 11, 23, 14, 47, 18, 479));
  assert.equal(response.events.length, 1);
  time += 3000;
  await fs.appendFile(log, json.slice(2).join('\n') + '\n');
  await fs.utimes(log, time / 1000, time / 1000);
  response = await api.read();
  assert.equal(count(response, 'region'), 1);
  await fs.rename(log, log + '.1');
  await fs.writeFile(log, [attempt, prefix + 'W1223 14:47:28.100000   123 aicode_fallback.go:117] AICode request for fetch_config failed (code 403 PERMISSION_DENIED)', ''].join('\n'));
  await fs.utimes(log, time / 1000, time / 1000);
  time += 3000;
  response = await api.read();
  assert.equal(count(response, 'forbidden'), 1);
  assert.equal(count(response, 'eof'), 1);
  await api.close();
  api = createNetworkHealth(options);
  response = await api.read();
  assert.equal(count(response, 'eof'), 1);
  assert.equal(count(response, 'region'), 1);
  const saved = await fs.readFile(path.join(options.userData, 'network-health.json'), 'utf8');
  assert.doesNotMatch(saved, /req 51|FetchLicenses|PERMISSION|prompt|file:|https:|21546/);
  await api.close();
});

test('bounded tail and truncated-regrown log', async t => {
  const dir = await workspace(t);
  const log = path.join(dir, 'language_server.log');
  const now = +new Date(2026, 11, 23, 14, 48);
  const error = '2026/12/23 14:47:18 Read loop (req 51): err=unexpected EOF\n';
  await fs.writeFile(log, error + 'x'.repeat(250_000) + '\n' + error);
  await fs.utimes(log, now / 1000, now / 1000);
  const read = createLogReader(dir);
  assert.equal((await read(now)).length, 1);
  assert.deepEqual(await read(now), []);
  await fs.writeFile(log, 'x'.repeat(260_000) + '\n' + error.replace('EOF', 'TLS timeout'));
  await fs.utimes(log, now / 1000, now / 1000);
  assert.equal((await read(now))[0].kind, 'tls');
  assert.deepEqual(groupEvents([{ at: now, appType: 'agy', kind: 'tls', layer: 'loop' }, { at: now + 3, appType: 'agy', kind: 'tls', layer: 'attempt' }]).map(e => [e.firstAt, e.at, e.count]), [[now, now + 3, 1]]);
});

test('only explicit fixed-target probes; coalesce; rate measures TLS while request recovery needs output', async t => {
  const root = await workspace(t);
  await fs.mkdir(path.join(root, '.cc-switch'));
  const db = new DatabaseSync(path.join(root, '.cc-switch', 'cc-switch.db'));
  const time = Math.floor(Date.now() / 1000);
  db.exec('CREATE TABLE proxy_request_logs(app_type TEXT, created_at INTEGER, status_code INTEGER, output_tokens INTEGER)');
  const insert = db.prepare('INSERT INTO proxy_request_logs VALUES (?,?,?,?)');
  insert.run('codex', time - 40, 429, 0);
  insert.run('claude', time - 30, 200, 0);
  insert.run('codex', time - 20, 200, 1);
  db.close();

  let clock = time * 1000;
  const hosts = [];
  const options = { home: root, appData: root, userData: path.join(root, 'history'), now: () => clock,
    readRoute: async () => ({ enabled: false, note: 'fixture' }),
    testTLS: async host => {
      hosts.push(host);
      await new Promise(resolve => setImmediate(resolve));
      return { at: clock, kind: hosts.length === 1 ? 'ok' : 'timeout', latencyMs: 14 };
    } };
  let api = createNetworkHealth(options);
  let r = await api.read({ probe: true, appType: 'invalid' });
  const service = (app, response = r) => response.services.find(s => s.appType === app);
  assert.equal(hosts.length, 0);
  assert.equal(service('codex').lastRequestSuccessAt, (time - 20) * 1000);
  assert.equal(service('claude').lastRequestSuccessAt, null);
  assert.equal(service('codex').successRate, null);
  [r] = await Promise.all([api.read({ probe: true, appType: 'codex' }), api.read({ probe: true, appType: 'codex' })]);
  assert.deepEqual(hosts, [TARGETS.codex[1]]);
  assert.equal(service('codex').successRate, 1);
  clock += 9000;
  r = await api.read({ probe: true, appType: 'codex' });
  assert.equal(service('codex').successRate, 0.5);
  assert.equal(service('codex').samples, 2);
  await api.close();
  api = createNetworkHealth(options);
  r = await api.read();
  assert.equal(service('codex').successRate, 0.5);
  await api.close();
});

test('system proxy policy and local CONNECT use no credentials', async t => {
  const reg = ' ProxyEnable    REG_DWORD    0x1\n ProxyServer    REG_SZ    http=other:7890;https=127.0.0.1:9090\n ProxyOverride    REG_SZ    *.internal;chatgpt.com:443';
  assert.equal(settingsFromRegistry(reg).proxy.host, '127.0.0.1:9090');
  assert.equal(settingsFromRegistry(reg + '\n AutoConfigURL REG_SZ https://example.invalid/pac').enabled, null);
  assert.equal(settingsFromRegistry(reg.replace('127.0.0.1', 'user:pass@localhost')).proxy, null);
  assert.equal(isBypassed('chatgpt.com', settingsFromRegistry(reg).bypass), true);
  const server = http.createServer();
  let received;
  server.on('connect', (req, socket) => { received = req; socket.end('HTTP/1.1 503 Unavailable\r\n\r\n'); });
  const proxy = await listen(t, server);
  const result = await probeTLS(TARGETS.agy[1], { enabled: true, proxy });
  assert.equal(result.kind, 'upstream');
  assert.equal(received.url, TARGETS.agy[1] + ':443');
  assert.equal(received.headers.authorization, undefined);
  assert.equal(received.headers['proxy-authorization'], undefined);
  assert.equal(await probeTLS(TARGETS.agy[1], { enabled: null }), null);
  assert.throws(() => probeTLS('arbitrary.invalid', { enabled: false }));
  for (const [input, expected] of [['403 LOCATION_NOT_ELIGIBLE', 'region'], ['403 PERMISSION_DENIED', 'forbidden'], ['ECONNREFUSED', 'refused'], ['tls handshake', 'tls'], ['deadline exceeded', 'timeout'], ['unexpected EOF', 'eof'], ['429', 'rate'], ['504', 'upstream']]) assert.equal(classify(input), expected);
});

test('read-only controller evidence and candidate checks are scoped to the observed group and target', async t => {
  const calls = [];
  const server = http.createServer((req, res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.headers.authorization, undefined);
    const url = new URL(req.url, 'http://localhost');
    calls.push(url);
    const body = url.pathname === '/connections'
      ? { connections: [{ metadata: { host: 'example.invalid' }, chains: ['Wrong'] }, { metadata: { host: TARGETS.agy[1] }, rule: 'DomainSuffix', chains: ['Alpha', 'Google'] }] }
      : url.pathname === '/proxies'
        ? { proxies: { Google: { all: ['Alpha', 'Beta'] }, Alpha: {}, Beta: {} } }
        : { delay: 18 };
    res.end(JSON.stringify(body));
  });
  const route = { controller: await listen(t, server) };
  const observed = await observedRoutes(route);
  assert.deepEqual(Object.keys(observed), ['agy']);
  assert.equal(observed.agy.node, 'Alpha');
  assert.deepEqual(calls.map(u => u.pathname), ['/connections']);
  const samples = await candidateDelays('agy', route, observed);
  assert.equal(samples.length, 2);
  assert.equal(samples[1].latencyMs, 18);
  assert.equal(calls.at(-1).searchParams.get('url'), 'https://' + TARGETS.agy[1] + '/generate_204');
  assert.deepEqual(await candidateDelays('claude', route, observed), []);
});


function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function comparisonFixture(t, extra = {}) {
  const root = await workspace(t), calls = [], jobs = [];
  let clock = Date.now();
  const api = createNetworkHealth({ home: root, appData: root, userData: path.join(root, 'state'), now: () => clock,
    readRoute: async () => ({ enabled: false, note: 'fixture' }), readRoutes: async () => ({}),
    testTLS: async () => ({ at: clock, kind: 'ok', latencyMs: 1 }), compare: async () => [],
    switchLogs: () => ({ errors: [], successes: [] }),
    runComparison: options => { calls.push(options); const job = deferred(); jobs.push(job); return job.promise; }, ...extra });
  t.after(async () => { jobs.forEach(job => job.resolve({ rows: [] })); await api.close(); });
  await api.read();
  return { api, calls, jobs, root, advance: ms => { clock += ms; } };
}
const flushComparison = () => new Promise(resolve => setImmediate(resolve));
const comparisonRow = (node = 'Alpha') => ({ node, results: { codex: { ok: 3, total: 4, latencyMs: 12, stableSeconds: 2, reason: '连接成功' } } });

test('comparison starts immediately, single flight, progress copies and transient retention', async t => {
  const f = await comparisonFixture(t);
  assert.equal((await f.api.read()).comparison, null);
  await f.api.read({ probe: true, appType: 'codex' });
  assert.equal(f.calls.length, 0);
  const first = await f.api.read({ compare: 'quick', appType: 'codex' });
  assert.equal(first.comparison.status, 'running');
  await f.api.read({ compare: 'deep', appType: 'agy' });
  await flushComparison();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].mode, 'quick');
  f.calls[0].onProgress({ rows: [comparisonRow()], message: '进行中' });
  const progress = await f.api.read();
  assert.equal(progress.comparison.rows[0].results.codex.ok, 3);
  progress.comparison.rows[0].node = 'mutated';
  assert.equal((await f.api.read()).comparison.rows[0].node, 'Alpha');
  f.jobs[0].resolve({ rows: [comparisonRow()], message: '完成' });
  await flushComparison();
  assert.equal((await f.api.read()).comparison.status, 'done');
  // Request-history persistence never contains comparison state or node names.
  await f.api.read({ probe: true, appType: 'agy' });
  const saved = await fs.readFile(path.join(f.root, 'state', 'network-health.json'), 'utf8');
  assert.doesNotMatch(saved, /comparison|Alpha/);
  f.advance(15 * 60000);
  assert.equal((await f.api.read()).comparison, null);
});

test('cancel ignores late completion and progress and retains single-flight until cleanup', async t => {
  const f = await comparisonFixture(t);
  await f.api.read({ compare: 'quick' }); await flushComparison();
  const cancelled = await f.api.read({ compare: 'cancel' });
  assert.equal(cancelled.comparison.status, 'cancelled');
  assert.ok(f.calls[0].signal.aborted);
  f.calls[0].onProgress({ rows: [comparisonRow()], message: 'late' });
  await f.api.read({ compare: 'quick' });
  assert.equal(f.calls.length, 1);
  f.jobs[0].resolve({ rows: [comparisonRow()], message: 'late' }); await flushComparison();
  assert.deepEqual((await f.api.read()).comparison.rows, []);
  await f.api.read({ compare: 'deep', appType: 'claude' }); await flushComparison();
  assert.equal(f.calls.length, 2);
  f.calls[0].onProgress({ rows: [], message: 'old callback' });
  assert.equal((await f.api.read()).comparison.status, 'running');
  assert.equal((await f.api.read()).comparison.appType, 'claude');
});

test('timeout aborts, rejects safely, and close waits for comparison release', async t => {
  const f = await comparisonFixture(t, { comparisonTimeoutMs: 10 });
  await f.api.read({ compare: 'quick' }); await flushComparison();
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(f.calls[0].signal.aborted);
  assert.equal((await f.api.read()).comparison.status, 'error');
  f.jobs[0].reject(new Error('password=private')); await flushComparison();
  await f.api.read({ compare: 'quick' }); await flushComparison();
  let released = false;
  const closing = f.api.close().then(() => { released = true; });
  await flushComparison();
  assert.ok(f.calls[1].signal.aborted);
  assert.equal(released, false);
  f.jobs[1].resolve({ rows: [comparisonRow()], message: 'late' });
  await closing;
  assert.equal((await f.api.read()).comparison.status, 'cancelled');
  await f.api.read({ compare: 'quick' });
  assert.equal(f.calls.length, 2);
});

test('comparison rejects unsafe output, invalid arguments and raw exception details', async t => {
  const f = await comparisonFixture(t);
  for (const options of [{ compare: 'other' }, { compare: 'deep' }, { compare: 'quick', appType: 'other' }, { compare: 'quick', probe: true }]) {
    await assert.rejects(f.api.read(options));
  }
  await f.api.read({ compare: 'quick' }); await flushComparison();
  f.jobs[0].resolve({ message: 'https://private.invalid?token=abc', rows: [comparisonRow('http://secret.invalid'),
    { node: 'Alpha', private: 'hidden', results: { codex: { ok: 1, total: 1, reason: 'token=secret', latencyMs: Infinity, stableSeconds: -1 }, gemini: { ok: 1, total: 1 } } }] });
  await flushComparison();
  const result = (await f.api.read()).comparison;
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].results.codex.latencyMs, null);
  assert.equal(result.rows[0].results.codex.stableSeconds, null);
  assert.equal(result.rows[0].results.gemini, undefined);
  assert.doesNotMatch(JSON.stringify(result), /secret|private|token|hidden/);
  await f.api.read({ compare: 'quick' }); await flushComparison();
  f.jobs[1].reject(Error('secret=private')); await flushComparison();
  assert.equal((await f.api.read()).comparison.status, 'error');
  assert.doesNotMatch(JSON.stringify((await f.api.read()).comparison), /secret|private/);
});


test('cancel before route discovery never starts a comparison process', async t => {
  const root = await workspace(t), route = deferred();
  let calls = 0;
  const api = createNetworkHealth({ home: root, appData: root,
    readRoute: () => route.promise, readRoutes: async () => ({}), switchLogs: () => ({ errors: [], successes: [] }),
    runComparison: async () => { calls++; return { rows: [] }; } });
  const result = await api.read({ compare: 'quick' });
  assert.equal(result.comparison.status, 'running');
  assert.equal((await api.read({ compare: 'cancel' })).comparison.status, 'cancelled');
  const closing = api.close();
  route.resolve({ enabled: false });
  await closing;
  assert.equal(calls, 0);
});

test('Electron quit waits once for comparison cleanup and retries after release', async () => {
  const source = await fs.readFile(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const begin = source.indexOf("app.on('before-quit',");
  const end = source.indexOf("app.on('will-quit',", begin);
  const release = deferred();
  let handler, timeoutCallback, timeoutCleared = false, closed = 0, prevented = 0, quit = 0;
  const sandbox = { setTimeout: (fn, ms) => { assert.equal(ms, 8000); timeoutCallback = fn; return 1; },
    clearTimeout: () => { timeoutCleared = true; }, app: { on: (_event, fn) => { handler = fn; }, quit: () => { quit++; } },
    persistOnce: () => true, quitting: false, stopUpdateChecks() {}, stopNetworkWatch() {},
    networkHealth: { close: () => { closed++; return release.promise; } }, networkShutdown: null, networkShutdownDone: false,
    monitorWindow: { close() {} }, closePanel() {}, windowScan: { close() {} }, sessionScan: { close() {} }, callQualityWatch: null };
  require('node:vm').runInNewContext(source.slice(begin, end), sandbox);
  const event = { preventDefault: () => { prevented++; } };
  handler(event); handler(event);
  await flushComparison();
  assert.equal(prevented, 2); assert.equal(closed, 1); assert.equal(quit, 0);
  release.resolve(); await flushComparison();
  assert.equal(quit, 1); assert.ok(timeoutCleared);
  handler(event);
  assert.equal(prevented, 2); assert.equal(closed, 1);
  // A stuck cleanup has a hard exit bound and does not require a second close call.
  sandbox.networkShutdown = null; sandbox.networkShutdownDone = false;
  sandbox.networkHealth.close = () => new Promise(() => {});
  handler(event); await flushComparison();
  timeoutCallback(); await flushComparison();
  assert.equal(quit, 2);
});


test('comparison preserves measured stability outcomes and normalizes unmeasured values', async t => {
  const f = await comparisonFixture(t);
  await f.api.read({ compare: 'deep', appType: 'codex' }); await flushComparison();
  const values = [true, false, null, undefined, 'true', 'false', 1, 0, {}, []];
  const rows = values.map((stableOk, index) => {
    const row = comparisonRow('Node ' + index);
    row.results.codex.stableOk = stableOk;
    return row;
  });
  const expected = values.map(value => typeof value === 'boolean' ? value : null);
  f.calls[0].onProgress({ rows, message: '稳定性测试中' });
  assert.deepEqual((await f.api.read()).comparison.rows.map(row => row.results.codex.stableOk), expected);
  f.jobs[0].resolve({ rows, message: '完成' }); await flushComparison();
  const result = (await f.api.read()).comparison;
  assert.equal(result.status, 'done');
  assert.deepEqual(result.rows.map(row => row.results.codex.stableOk), expected);
  assert.equal(result.rows[1].results.codex.ok, 3);
  assert.equal(result.rows[1].results.codex.stableOk, false);
});
