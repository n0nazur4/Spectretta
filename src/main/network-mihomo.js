'use strict';

const fs = require('node:fs/promises');
const { rmSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn, execFile } = require('node:child_process');

const CONFIG_LIMIT = 1024 * 1024;
const UNINSTALL = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Clash Verge';

function localDirectory(value) {
  if (typeof value !== 'string') return null;
  let directory = value.trim();
  if (directory.startsWith('"') && directory.endsWith('"')) directory = directory.slice(1, -1);
  if (!/^[A-Za-z]:\\/.test(directory) || /["<>|?*\x00-\x1f]/.test(directory) ||
      directory.slice(2).includes(':') || directory.split('\\').some(part => part === '.' || part === '..')) return null;
  return path.win32.normalize(directory);
}

function queryInstall(registry, key) {
  return new Promise(resolve => {
    execFile(registry, ['query', key], { windowsHide: true, timeout: 2500, maxBuffer: 32 * 1024, encoding: 'utf8' },
      (error, stdout) => resolve(error ? '' : stdout));
  });
}

async function discoverCore() {
  if (process.platform !== 'win32') return null;
  const windows = localDirectory(process.env.SystemRoot);
  if (!windows) return null;
  const registry = path.win32.join(windows, 'System32', 'reg.exe');
  for (const key of ['HKCU\\' + UNINSTALL, 'HKLM\\' + UNINSTALL,
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Clash Verge']) {
    try {
      const output = await queryInstall(registry, key);
      const value = name => output.match(new RegExp('^\\s*' + name + '\\s+REG_SZ\\s+(.+?)\\s*$', 'mi'))?.[1];
      if (value('DisplayName') !== 'Clash Verge') continue;
      const directory = localDirectory(value('InstallLocation'));
      if (!directory) continue;
      const executable = path.win32.join(directory, 'verge-mihomo.exe');
      const launcher = path.win32.join(directory, 'clash-verge.exe');
      if (localDirectory(value('DisplayIcon'))?.toLowerCase() !== launcher.toLowerCase()) continue;
      const realDirectory = localDirectory(await fs.realpath(directory));
      if (!realDirectory || !(await fs.stat(directory)).isDirectory()) continue;
      let valid = true;
      for (const file of [launcher, executable]) {
        const stat = await fs.lstat(file);
        const realFile = localDirectory(await fs.realpath(file));
        if (!stat.isFile() || stat.isSymbolicLink() || !realFile ||
            realFile.toLowerCase() !== path.win32.join(realDirectory, path.win32.basename(file)).toLowerCase()) valid = false;
      }
      if (valid) return executable;
    } catch { /* Missing or unexpected installations fall back to the current route. */ }
  }
  return null;
}
const TYPES = new Set(['hysteria2', 'anytls', 'vmess', 'vless', 'trojan', 'ss', 'socks5', 'http', 'tuic']);
const FIELDS = new Set(['type', 'server', 'port', 'sni', 'servername', 'password', 'username', 'uuid', 'alterId', 'cipher', 'network',
  'tls', 'flow', 'udp', 'alpn', 'client-fingerprint', 'fingerprint', 'packet-encoding', 'up', 'down', 'obfs', 'obfs-password',
  'congestion-controller', 'udp-relay-mode', 'reduce-rtt', 'disable-sni', 'heartbeat-interval', 'ws-opts', 'grpc-opts', 'h2-opts', 'http-opts', 'reality-opts',
  'ws-path', 'ws-headers']);
const NESTED = new Set(['path', 'headers', 'Host', 'host', 'max-early-data', 'early-data-header-name', 'grpc-service-name', 'public-key', 'short-id', 'method']);

function safeLabel(name, fallback) {
  return typeof name === 'string' && name.trim() && name.length <= 64 &&
    !/[\p{C}@/\\?#%=]|(?:[a-f0-9]{16}|[A-Za-z0-9_-]{26})|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:key|secret|token|password|passwd|authorization|bearer|uuid)\b/iu.test(name) ? name.trim() : fallback;
}

function copyValue(value, depth = 0, seen = new Set(), budget = { remaining: 256 }) {
  if (depth > 5 || --budget.remaining < 0) throw Error();
  if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
  if (typeof value === 'string' && value.length <= 4096) return value;
  if (!value || typeof value !== 'object' || seen.has(value)) throw Error();
  seen.add(value);
  let result;
  if (Array.isArray(value)) {
    if (value.length > 32) throw Error();
    result = value.map(v => copyValue(v, depth + 1, seen, budget));
  } else {
    if (Object.keys(value).length > 32) throw Error();
    result = {};
    for (const [key, v] of Object.entries(value)) {
      if (NESTED.has(key)) result[key] = copyValue(v, depth + 1, seen, budget);
    }
  }
  seen.delete(value);
  return result;
}

function cleanProxy(proxy, index) {
  if (!proxy || !TYPES.has(proxy.type) || typeof proxy.server !== 'string' || !proxy.server || proxy.server.length > 253 ||
      !Number.isInteger(proxy.port) || proxy.port < 1 || proxy.port > 65535 || proxy['dialer-proxy'] || proxy.plugin ||
      proxy['client-cert'] || proxy['client-key'] || proxy['private-key']) return null;
  try {
    const config = { name: 'probe-node' };
    const budget = { remaining: 256 };
    for (const [key, value] of Object.entries(proxy)) if (FIELDS.has(key)) config[key] = copyValue(value, 0, new Set(), budget);
    // Reproduce the existing proxy transport. The separate target TLS socket
    // always validates the service certificate, regardless of this node option.
    config['skip-cert-verify'] = proxy['skip-cert-verify'] === true;
    return { name: proxy.name, label: safeLabel(proxy.name, '节点 ' + (index + 1)), config };
  } catch { return null; }
}

function parseCandidates(text, routes = {}, apps = []) {
  if (Buffer.byteLength(text) > CONFIG_LIMIT || /(?:^|[\s,[{])(?:[&*][A-Za-z0-9_-]+|<<:)/m.test(text)) throw Error();
  const yaml = require('js-yaml');
  const config = yaml.load(text, { schema: yaml.JSON_SCHEMA, json: false });
  if (!Array.isArray(config?.proxies) || config.proxies.length > 512) return [];
  const candidates = config.proxies.map(cleanProxy).filter(Boolean).filter(p =>
    !/剩余|流量|到期|过期|套餐|官网|更新|订阅|traffic|expire|reset|GB\b|TB\b/i.test(p.name || ''));
  const selected = [];
  const add = p => { if (p && !selected.some(item => item.name === p.name) && selected.length < 7) selected.push(p); };
  for (const app of apps) add(candidates.find(p => p.name === routes[app]?.node));
  for (const region of [/日本|东京|大阪|Japan|\bJP\b|🇯🇵/i, /新加坡|Singapore|\bSG\b|🇸🇬/i]) {
    add(candidates.find(p => region.test(p.name) && p.config.type === 'hysteria2'));
  }
  for (const region of [/日本|东京|大阪|Japan|\bJP\b|🇯🇵/i, /新加坡|Singapore|\bSG\b|🇸🇬/i, /美国|美國|United States|\bUS\b|🇺🇸/i]) {
    add(candidates.find(p => region.test(p.name) && /优化|優化|专线|專線|IEPL|IPLC|Premium|优化|AI|GPT/i.test(p.name)));
  }
  for (const p of candidates.filter(p => /优化|優化|专线|專線|IEPL|IPLC|Premium/i.test(p.name))) add(p);
  for (const type of ['hysteria2', 'anytls', 'vmess']) add(candidates.find(p => p.config.type === type && !selected.includes(p)));
  for (const p of candidates) add(p);
  return selected;
}

async function discover(appData, routes, apps) {
  if (!await discoverCore()) return { candidates: [], message: '未找到已注册且可安全复用的 Clash Verge 内核，仅检测当前系统分流。' };
  let file;
  try {
    file = await fs.open(path.join(appData || process.env.APPDATA || os.homedir(), 'com.follow', 'clash', 'config.yaml'), 'r');
    if ((await file.stat()).size > CONFIG_LIMIT) throw Error();
    const bytes = Buffer.alloc(CONFIG_LIMIT + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > CONFIG_LIMIT) throw Error();
    const candidates = parseCandidates(bytes.toString('utf8', 0, bytesRead), routes, apps);
    return { candidates, message: candidates.length ? '' : '本机配置没有可安全复用的节点，仅检测当前系统分流。' };
  } catch { return { candidates: [], message: '本机节点配置缺失或无法安全解析，仅检测当前系统分流。' }; }
  finally { await file?.close().catch(() => {}); }
}

function configFor(candidates, ports) {
  return { port: 0, 'socks-port': 0, 'mixed-port': 0, 'redir-port': 0, 'tproxy-port': 0,
    'allow-lan': false, 'bind-address': '127.0.0.1', mode: 'rule', 'log-level': 'silent', ipv6: false,
    'external-controller': '', 'external-controller-tls': '', 'external-controller-unix': '', 'external-controller-pipe': '',
    'external-ui': '', 'external-ui-url': '', 'geo-auto-update': false, 'find-process-mode': 'off',
    profile: { 'store-selected': false, 'store-fake-ip': false }, dns: { enable: false }, tun: { enable: false },
    sniffer: { enable: false }, ntp: { enable: false },
    proxies: candidates.map((candidate, index) => ({ ...candidate.config, name: 'probe-' + index })), 'proxy-groups': [],
    listeners: ports.map((port, index) => ({ name: 'local-' + index, type: 'http', listen: '127.0.0.1', port, proxy: 'probe-' + index })),
    'proxy-providers': {}, 'rule-providers': {}, rules: ['MATCH,REJECT'] };
}

async function freePorts(count) {
  const servers = [];
  try {
    for (let i = 0; i < count; i++) {
      const server = net.createServer();
      servers.push(server);
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    }
    return servers.map(server => server.address().port);
  } finally { await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve)))); }
}

async function startCandidates(candidates, signal, { tempRoot = os.tmpdir() } = {}) {
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > 7) throw Error('节点数量超出测试范围。');
  if (signal?.aborted) throw Error('测试已取消。');
  const executable = await discoverCore();
  if (!executable) throw Error('独立内核未能安全发现。');
  const directory = await fs.mkdtemp(path.join(tempRoot, 'Spectretta-compare-'));
  let child, closed = false, stopPromise, timer, onAbort;
  const onExit = () => {
    try { child?.kill(); } catch { /* exit cleanup */ }
    try { rmSync(directory, { recursive: true, force: true }); } catch { /* no configuration is written to disk */ }
  };
  async function stop() {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      process.removeListener('exit', onExit);
      if (child && !closed) {
        await new Promise(resolve => {
          const timeout = setTimeout(resolve, 1500);
          child.once('close', () => { clearTimeout(timeout); resolve(); });
          child.kill();
        });
        if (!closed) child.kill('SIGKILL');
      }
      await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    })();
    return stopPromise;
  }
  try {
    const ports = await freePorts(candidates.length);
    if (signal?.aborted) throw Error();
    child = spawn(executable, ['-d', directory, '-f', '-'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    child.once('close', () => { closed = true; });
    child.on('error', () => { closed = true; });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(configFor(candidates, ports)));
    process.once('exit', onExit);
    await new Promise((resolve, reject) => {
      let settled = false;
      const ready = new Set(), sockets = new Set();
      const finish = ok => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        for (const socket of sockets) socket.destroy();
        ok ? resolve() : reject(Error('独立内核未能启动。'));
      };
      const poll = port => {
        if (settled) return;
        if (closed || signal?.aborted) { finish(false); return; }
        const socket = net.connect({ host: '127.0.0.1', port });
        sockets.add(socket);
        socket.setTimeout(200);
        socket.once('connect', () => { ready.add(port); socket.destroy(); if (ready.size === ports.length) finish(true); });
        socket.once('timeout', () => socket.destroy());
        socket.once('error', () => {});
        socket.once('close', () => { sockets.delete(socket); if (!settled && !ready.has(port)) setTimeout(() => poll(port), 80); });
      };
      onAbort = () => finish(false);
      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => finish(false), 4000);
      ports.forEach(poll);
    });
    onAbort = () => { void stop(); };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) { await stop(); throw Error(); }
    return { routes: ports.map(port => ({ enabled: true, proxy: new URL('http://127.0.0.1:' + port) })), stop };
  } catch { await stop(); throw Error('独立内核未能启动，已清理临时进程。'); }
}

module.exports = { discoverCore, discover, parseCandidates, configFor, startCandidates, safeLabel };
