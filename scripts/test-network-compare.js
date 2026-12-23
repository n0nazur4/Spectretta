'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { createComparison, rank } = require('../src/main/network-compare');
const { parseCandidates, configFor, startCandidates } = require('../src/main/network-mihomo');
const { sampleHTTP } = require('../src/main/network-sample');
const { TARGETS } = require('../src/main/network-proxy');

const result = (ok = true, latencyMs = 12, stableSeconds = null) => ({ ok, latencyMs: ok ? latencyMs : null, stableSeconds, reason: ok ? 'TLS 与 HTTP 404 可达，未验证登录或生成。' : '连接或 HTTP 响应超时。' });
const node = (name, type = 'hysteria2') => ({ name, type, server: 'private.invalid', port: 443, password: 'private-secret', 'skip-cert-verify': true });

test('bounded parser selects observed, Japan/Singapore HY2 and optimized nodes without notices or unsafe settings', () => {
  const proxies = [node('当前节点'), node('剩余流量 100GB'), node('日本 HY2'), node('新加坡 HY2'), node('日本 优化', 'anytls'),
    node('新加坡 优化', 'vmess'), node('美国 优化', 'vmess'), node('其他节点'), { ...node('危险节点'), plugin: 'external' },
    { ...node('证书文件节点'), 'client-cert': '/private/cert' }];
  const candidates = parseCandidates(JSON.stringify({ proxies, 'proxy-providers': { remote: { url: 'https://invalid' } } }), { agy: { node: '当前节点' } }, ['agy']);
  assert.equal(candidates.length, 7);
  assert.equal(candidates[0].label, '当前节点');
  for (const wanted of ['日本 HY2', '新加坡 HY2', '日本 优化', '新加坡 优化', '美国 优化']) assert(candidates.some(p => p.label === wanted));
  assert(candidates.every(p => p.config['skip-cert-verify'] === true));
  const c = configFor(candidates, candidates.map((_, i) => 45678 + i));
  assert.equal(c.port, 0);
  assert.equal(c['bind-address'], '127.0.0.1');
  assert.equal(c['allow-lan'], false);
  assert.equal(c['external-controller'], '');
  assert.equal(c.tun.enable, false);
  assert.equal(c['geo-auto-update'], false);
  assert.deepEqual(c['proxy-providers'], {});
  assert.deepEqual(c['rule-providers'], {});
  assert.deepEqual(c.rules, ['MATCH,REJECT']);
  assert.equal(c.listeners.length, 7);
  assert(c.listeners.every((listener, i) => listener.listen === '127.0.0.1' && listener.proxy === c.proxies[i].name));
  assert.equal(c.proxies[0].password, 'private-secret');
  assert.throws(() => parseCandidates('x: &loop [*loop]'));
  assert.throws(() => parseCandidates('x'.repeat(1024 * 1024 + 1)));
  assert.throws(() => parseCandidates('proxies: !!js/function function(){}'));
  const hidden = parseCandidates(JSON.stringify({ proxies: [node('key=super-secret')] }));
  assert.equal(hidden[0].label, '节点 1');
});

test('single-tool quick comparison has four real attempts per route, bounded parallelism, safe snapshots and cleanup', async () => {
  let active = 0, peak = 0, stops = 0, launches = 0;
  const seen = [], snapshots = [];
  const candidates = Array.from({ length: 7 }, (_, i) => ({ label: '节点 ' + i, config: { password: 'DO-NOT-EXPOSE' } }));
  const run = createComparison({ findCandidates: async () => ({ candidates, message: '' }),
    launch: async values => { launches++; return { routes: values.map(candidate => ({ candidate })), stop: async () => { stops++; } }; },
    sample: async (host, route) => { active++; peak = Math.max(peak, active); seen.push([host, route]); await new Promise(resolve => setTimeout(resolve, 3)); active--; return result(); } });
  const data = await run({ appType: 'agy', route: { enabled: false }, onProgress: value => snapshots.push(value) });
  assert.equal(data.rows.length, 8);
  assert.equal(data.rows[0].node, '当前系统分流');
  assert(data.rows.every(row => row.results.agy.ok === 4 && row.results.agy.total === 4));
  assert(data.rows.every(row => row.results.agy.stableOk === null));
  assert.equal(seen.length, 32);
  assert(seen.every(([host]) => host === TARGETS.agy[1]));
  assert(peak <= 8 && peak > 1);
  assert.equal(stops, 1);
  assert.equal(launches, 1);
  assert.equal(active, 0);
  assert.equal(snapshots[0].rows[0].results.agy.total, 0);
  assert.doesNotMatch(JSON.stringify(snapshots), /DO-NOT-EXPOSE/);
});

test('all-tool quick comparison samples each default target twice and missing configuration keeps a safe current-route result', async () => {
  const hosts = [];
  const run = createComparison({ findCandidates: async () => ({ candidates: [], message: '本机配置缺失。' }),
    sample: async host => { hosts.push(host); return result(); } });
  const data = await run({ route: { enabled: false } });
  assert.equal(hosts.length, 6);
  assert.deepEqual(Object.keys(data.rows[0].results), ['agy', 'codex', 'claude']);
  assert(Object.values(data.rows[0].results).every(r => r.total === 2));
  assert.match(data.message, /配置缺失/);
  assert.deepEqual((await run({ appType: 'other' })).rows, []);
});

test('deep comparison reuses one core and only preferred successful candidate rows', async () => {
  const deep = [];
  let launched = 0, stopped = 0;
  const run = createComparison({ stableMs: 63_000,
    findCandidates: async () => ({ candidates: ['好节点', '慢节点', '坏节点'].map(label => ({ label })), message: '' }),
    launch: async candidates => {
      launched++;
      return { routes: candidates.map(candidate => ({ label: candidate.label })), stop: async () => { stopped++; } };
    },
    sample: async (_host, route, _signal, options) => {
      if (options?.stableMs) deep.push([route.label, options.stableMs]);
      return result(route.label !== '坏节点', route.label === '好节点' ? 10 : 30, options?.stableMs ? 63 : null);
    } });
  const data = await run({ route: { enabled: false, label: 'current' }, appType: 'agy', mode: 'deep' });
  assert.equal(deep.length, 2);
  assert(deep.some(([label]) => label === '好节点'));
  assert(!deep.some(([label]) => label === '坏节点' || label === 'current'));
  assert.equal(stopped, 1);
  assert.equal(launched, 1);
  assert.equal(data.rows.find(row => row.node === '坏节点').results.agy.total, 4);
  assert.equal(data.rows.find(row => row.node === '好节点').results.agy.stableOk, true);
  assert.equal(data.rows.find(row => row.node === '当前系统分流').results.agy.stableOk, null);
  const high = { results: { agy: { ok: 4, total: 4, stableSeconds: 63, latencyMs: 30 } } };
  const low = { results: { agy: { ok: 4, total: 4, stableSeconds: 2, latencyMs: 10 } } };
  assert(rank(high, low, 'agy') < 0);
});

test('deep failure has an explicit stableOk false even when quick samples all succeeded', async () => {
  const run = createComparison({ findCandidates: async () => ({ candidates: [{ label: '候选' }], message: '' }),
    launch: async () => ({ routes: [{}], stop: async () => {} }),
    sample: async (_host, _route, _signal, options) => options?.stableMs ? result(false, null, 12) : result() });
  const data = await run({ route: { enabled: false }, mode: 'deep', appType: 'agy' });
  const measured = data.rows.find(row => row.node === '候选').results.agy;
  assert.equal(measured.ok, 4);
  assert.equal(measured.total, 5);
  assert.equal(measured.stableSeconds, 12);
  assert.equal(measured.stableOk, false);
});

test('cancelled deep attempt remains distinguishable from an untested route', async () => {
  const controller = new AbortController();
  const run = createComparison({ findCandidates: async () => ({ candidates: [{ label: '候选' }], message: '' }),
    launch: async () => ({ routes: [{}], stop: async () => {} }),
    sample: async (_host, _route, signal, options) => {
      if (!options?.stableMs) return result();
      setImmediate(() => controller.abort());
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return result(false, null, 2);
    } });
  const data = await run({ route: { enabled: false }, mode: 'deep', appType: 'agy', signal: controller.signal });
  assert.equal(data.rows.find(row => row.node === '候选').results.agy.stableOk, false);
  assert.equal(data.rows.find(row => row.node === '候选').results.agy.stableSeconds, 2);
  assert.equal(data.rows.find(row => row.node === '当前系统分流').results.agy.stableOk, null);
});

test('cancellation and global timeout retain completed evidence and wait for child cleanup', async () => {
  for (const cancelled of [true, false]) {
    const controller = new AbortController();
    let stopped = 0;
    const run = createComparison({ quickLimitMs: cancelled ? 1000 : 20,
      findCandidates: async () => ({ candidates: [{ label: '节点' }], message: '' }),
      launch: async () => ({ routes: [{}], stop: async () => { await new Promise(resolve => setTimeout(resolve, 5)); stopped++; } }),
      sample: async (_host, _route, signal) => {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        return result(false);
      } });
    const pending = run({ appType: 'agy', route: { enabled: false }, signal: controller.signal });
    if (cancelled) setTimeout(() => controller.abort(), 10);
    const data = await pending;
    assert.equal(stopped, 1);
    assert.equal(data.rows[0].results.agy.total, 0);
    assert.match(data.message, cancelled ? /取消/ : /时限/);
  }
});

test('real CONNECT failure stays on the fixed host and carries no authorization', async t => {
  let received;
  const sockets = new Set();
  const server = http.createServer();
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  server.on('connect', (request, socket) => { received = request; socket.end('HTTP/1.1 503 Unavailable\r\n\r\n'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { for (const socket of sockets) socket.destroy(); return new Promise(resolve => server.close(resolve)); });
  const proxy = new URL('http://127.0.0.1:' + server.address().port);
  const measured = await sampleHTTP(TARGETS.agy[1], { enabled: true, proxy });
  assert.equal(measured.ok, false);
  assert.equal(received.url, TARGETS.agy[1] + ':443');
  assert.equal(received.headers.authorization, undefined);
  assert.equal(received.headers['proxy-authorization'], undefined);
  assert.throws(() => sampleHTTP('unknown.invalid', { enabled: false }));
  assert.equal((await sampleHTTP(TARGETS.agy[1], { enabled: true, proxy: 'http://u:p@localhost' })).ok, false);
});

function fakeSampler({ certificateValid = true, closeAfterFirst = false, serverFailure = false, headerBytes = 512 } = {}) {
  const calls = [], tlsOptions = [], sockets = [];
  class Agent {
    destroy() { this.socket?.destroy(); }
  }
  const fakeTLS = { connect: options => {
    tlsOptions.push(options);
    const socket = new EventEmitter();
    socket.authorized = certificateValid;
    socket.setTimeout = () => {};
    socket.destroy = () => { if (!socket.destroyed) { socket.destroyed = true; socket.emit('close'); } };
    sockets.push(socket);
    setImmediate(() => socket.emit('secureConnect'));
    return socket;
  } };
  const fakeHTTPS = { Agent, request: (options, respond) => {
    calls.push(options);
    const request = new EventEmitter();
    request.destroy = () => {};
    request.end = () => {
      const use = (error, socket) => {
        if (error) { request.emit('error', error); return; }
        options.agent.socket = socket;
        request.emit('socket', socket);
        if (headerBytes > options.maxHeaderSize) {
          request.emit('error', Object.assign(new Error('RAW-HEADERS-MUST-NOT-LEAK'), { code: 'HPE_HEADER_OVERFLOW' }));
          return;
        }
        const response = new EventEmitter();
        response.statusCode = serverFailure ? 503 : 404;
        response.resume = () => setImmediate(() => {
          response.emit('end');
          if (closeAfterFirst) socket.destroy();
        });
        respond(response);
      };
      setImmediate(() => options.agent.socket ? use(null, options.agent.socket) : options.agent.createConnection({}, use));
    };
    return request;
  } };
  const file = path.join(__dirname, '../src/main/network-sample.js');
  const localRequire = createRequire(file);
  const module = { exports: {} };
  vm.runInNewContext(fsSync.readFileSync(file, 'utf8'), { module, require: name => name === 'node:https' ? fakeHTTPS : name === 'node:tls' ? fakeTLS : localRequire(name),
    setTimeout, clearTimeout, URL, Date });
  return { sample: module.exports.sampleHTTP, calls, tlsOptions, sockets };
}

test('fixed HTTPS HEAD validates TLS, follows no redirect, reuses one connection and detects early close', async () => {
  const good = fakeSampler();
  const data = await good.sample(TARGETS.agy[1], { enabled: false }, undefined, { stableMs: 25, requestMs: 100 });
  assert.equal(data.ok, true);
  assert.equal(good.tlsOptions.length, 1);
  assert.equal(good.tlsOptions[0].rejectUnauthorized, true);
  assert.equal(good.tlsOptions[0].servername, TARGETS.agy[1]);
  assert(good.calls.length >= 2);
  assert(good.calls.every(call => call.method === 'HEAD' && call.path === '/' && !call.headers.Authorization && !call.headers.Cookie));
  assert(good.sockets.every(socket => socket.destroyed));
  const early = fakeSampler({ closeAfterFirst: true });
  assert.equal((await early.sample(TARGETS.agy[1], { enabled: false }, undefined, { stableMs: 25, requestMs: 100 })).ok, false);
  assert.equal(early.tlsOptions.length, 1);
  const invalid = fakeSampler({ certificateValid: false });
  assert.equal((await invalid.sample(TARGETS.agy[1], { enabled: false })).ok, false);
  const error = fakeSampler({ serverFailure: true });
  assert.equal((await error.sample(TARGETS.agy[1], { enabled: false })).ok, false);
});

test('target response accepts a 9236-byte header and safely rejects headers above 32 KiB', async () => {
  const normal = fakeSampler({ headerBytes: 9236 });
  assert.equal((await normal.sample(TARGETS.codex[1], { enabled: false })).ok, true);
  assert.equal(normal.calls[0].maxHeaderSize, 32 * 1024);
  const oversized = fakeSampler({ headerBytes: 32 * 1024 + 1 });
  const measured = await oversized.sample(TARGETS.codex[1], { enabled: false });
  assert.equal(measured.ok, false);
  assert.equal(measured.reason, 'HTTP 响应头超过安全大小上限。');
  assert.doesNotMatch(JSON.stringify(measured), /RAW-HEADERS/);
});

function installedCoreFixture({ platform = 'win32', location = '"C:\\Apps\\Clash Verge"', displayName = 'Clash Verge',
  icon = '"C:\\Apps\\Clash Verge\\clash-verge.exe"', missing = false, symlink = false, realRoot = null, registryError = false } = {}) {
  const queries = [];
  const file = path.join(__dirname, '../src/main/network-mihomo.js');
  const localRequire = createRequire(file), module = { exports: {} };
  const directory = 'C:\\Apps\\Clash Verge';
  const fakeFS = {
    stat: async () => ({ isDirectory: () => true }),
    lstat: async () => { if (missing) throw Error(); return { isFile: () => true, isSymbolicLink: () => symlink }; },
    realpath: async value => realRoot ? value.replace(directory, realRoot) : value,
  };
  vm.runInNewContext(fsSync.readFileSync(file, 'utf8'), { module,
    require: name => name === 'node:fs/promises' ? fakeFS : name === 'node:child_process' ? {
      spawn: () => { throw Error('must not spawn'); },
      execFile: (exe, args, options, callback) => {
        queries.push({ exe, args, options });
        callback(registryError ? Error() : null, `    DisplayName    REG_SZ    ${displayName}\n    InstallLocation    REG_SZ    ${location}\n    DisplayIcon    REG_SZ    ${icon}\n`);
      },
    } : localRequire(name), process: { platform, env: { SystemRoot: 'C:\\Windows' } }, Buffer });
  return { api: module.exports, queries };
}

test('registered quoted installation uses fixed absolute files and fixed registry queries', async () => {
  const f = installedCoreFixture();
  assert.equal(await f.api.discoverCore(), 'C:\\Apps\\Clash Verge\\verge-mihomo.exe');
  assert.equal(f.queries.length, 1);
  assert.equal(f.queries[0].exe, 'C:\\Windows\\System32\\reg.exe');
  assert.equal(f.queries[0].args[0], 'query');
  assert.equal(f.queries[0].options.windowsHide, true);
  assert.equal(f.queries[0].options.shell, undefined);
});

test('missing, non-Windows, unexpected and network installations safely degrade', async () => {
  for (const options of [{ missing: true }, { platform: 'linux' }, { platform: 'darwin' }, { registryError: true },
    { displayName: 'Other' }, { symlink: true }, { realRoot: '\\\\server\\share' }, { icon: 'C:\\Apps\\Clash Verge\\other.exe' },
    ...['.', 'Clash Verge', 'C:Clash Verge', '\\\\server\\share', '\\\\?\\C:\\Apps', 'https://example.invalid',
      '"C:\\Apps\\Clash Verge" --flag', 'C:\\Apps\\..\\Clash Verge', 'C:/Apps/Clash Verge', 'C:\\Apps\\file:stream'].map(location => ({ location }))]) {
    const f = installedCoreFixture(options);
    assert.equal(await f.api.discoverCore(), null, JSON.stringify(options));
    const found = await f.api.discover();
    assert.equal(found.candidates.length, 0);
    assert.match(found.message, /仅检测当前系统分流/);
    await assert.rejects(f.api.startCandidates([{ config: node('x') }], undefined, { executable: 'C:\\untrusted.exe' }), /独立内核/);
    if (options.platform) assert.equal(f.queries.length, 0);
  }
});

test('startup errors are redacted and cannot silently test candidates over the system route', async () => {
  let requests = 0;
  const run = createComparison({ findCandidates: async () => ({ candidates: [{ label: '候选' }], message: '' }),
    launch: async () => { throw Error('SECRET-RAW'); }, sample: async () => { requests++; return result(); } });
  const data = await run({ route: { enabled: false }, appType: 'agy' });
  assert.equal(requests, 4);
  assert.equal(data.rows.find(row => row.node === '候选').results.agy.total, 0);
  assert.doesNotMatch(JSON.stringify(data), /SECRET-RAW/);
  assert.match(data.message, /未测试/);
});

test('one hidden child receives credentials only over stdin and cancellation cleans every listener', async () => {
  const calls = [], removed = [], exits = new EventEmitter();
  let input = '', kills = 0, nextPort = 40000, failSpawn = false;
  const child = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.end = data => { input = data; };
  child.kill = () => { kills++; setImmediate(() => child.emit('close')); };
  const fakeFS = { mkdtemp: async () => 'private-temp', rm: async directory => removed.push(directory),
    stat: async () => ({ isDirectory: () => true }), lstat: async () => ({ isFile: () => true, isSymbolicLink: () => false }), realpath: async file => file };
  const fakeNet = {
    createServer: () => {
      const server = new EventEmitter();
      const port = nextPort++;
      server.listen = (_port, _host, callback) => setImmediate(callback);
      server.address = () => ({ port });
      server.close = callback => setImmediate(callback);
      return server;
    },
    connect: () => {
      const socket = new EventEmitter();
      socket.setTimeout = () => {};
      socket.destroy = () => { if (!socket.destroyed) { socket.destroyed = true; socket.emit('close'); } };
      setImmediate(() => socket.emit('connect'));
      return socket;
    },
  };
  const file = path.join(__dirname, '../src/main/network-mihomo.js');
  const localRequire = createRequire(file);
  const module = { exports: {} };
  vm.runInNewContext(fsSync.readFileSync(file, 'utf8'), { module, require: name => {
    if (name === 'node:fs/promises') return fakeFS;
    if (name === 'node:net') return fakeNet;
    if (name === 'node:child_process') return { spawn: (...args) => { if (failSpawn) throw Error('private startup error'); calls.push(args); return child; },
      execFile: (_exe, _args, _options, callback) => callback(null,
        ' DisplayName REG_SZ Clash Verge\n InstallLocation REG_SZ "C:\\Apps\\Clash Verge"\n DisplayIcon REG_SZ "C:\\Apps\\Clash Verge\\clash-verge.exe"\n') };
    return localRequire(name);
  }, process: Object.assign(exits, { platform: 'win32', env: { SystemRoot: 'C:\\Windows' } }), setTimeout, clearTimeout, URL, Buffer });
  const candidates = parseCandidates(JSON.stringify({ proxies: [node('日本 HY2'), node('新加坡 HY2')] }));
  const controller = new AbortController();
  const core = await module.exports.startCandidates(candidates, controller.signal, { executable: 'C:\\untrusted.exe' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'C:\\Apps\\Clash Verge\\verge-mihomo.exe');
  assert.equal(calls[0][2].windowsHide, true);
  assert.equal(calls[0][2].stdio.join(','), 'pipe,ignore,ignore');
  assert.equal(calls[0][1].join(' '), '-d private-temp -f -');
  assert.doesNotMatch(JSON.stringify(calls), /private-secret/);
  assert.match(input, /private-secret/);
  assert.equal(core.routes.length, 2);
  assert(core.routes.every(route => route.proxy.hostname === '127.0.0.1'));
  const config = JSON.parse(input);
  assert.equal(config.listeners[0].proxy, config.proxies[0].name);
  assert.equal(config.listeners[1].proxy, config.proxies[1].name);
  controller.abort();
  await core.stop();
  assert.equal(kills, 1);
  assert.deepEqual(removed, ['private-temp']);
  assert.equal(exits.listenerCount('exit'), 0);
  failSpawn = true;
  await assert.rejects(module.exports.startCandidates(candidates), /独立内核未能启动，已清理临时进程/);
  assert.deepEqual(removed, ['private-temp', 'private-temp']);
  assert.equal(exits.listenerCount('exit'), 0);
});
