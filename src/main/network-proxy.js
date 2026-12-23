'use strict';

const fs = require('node:fs/promises');
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { classify } = require('./network-logs');
const exec = promisify(execFile);

const TARGETS = Object.freeze({
  agy: ['Antigravity', 'daily-cloudcode-pa.googleapis.com'],
  codex: ['Codex', 'chatgpt.com'],
  claude: ['Claude Code', 'api.anthropic.com'],
  gemini: ['Gemini CLI', 'cloudcode-pa.googleapis.com'],
  zcode: ['ZCode', 'api.z.ai'],
});
const hosts = new Set(Object.values(TARGETS).map(([, host]) => host));

function proxyUrl(value, localOnly = false) {
  try {
    if (!value || /[\s;?#]/.test(value)) return null;
    const url = new URL(value.includes('://') ? value : 'http://' + value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/') return null;
    if (localOnly && !['127.0.0.1', '[::1]'].includes(url.hostname)) return null;
    return url;
  } catch { return null; }
}

async function smallText(file, limit) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const size = (await handle.stat()).size;
    if (size > limit) return '';
    const bytes = Buffer.alloc(size);
    const { bytesRead } = await handle.read(bytes, 0, size, 0);
    return bytes.toString('utf8', 0, bytesRead);
  } catch { return ''; }
  finally { if (handle) await handle.close().catch(() => {}); }
}

function selectedMap(dir, profile) {
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(path.join(dir, 'database.sqlite'), { readOnly: true });
    const row = db.prepare('SELECT selected_map FROM profiles WHERE id = ? AND length(selected_map) <= 32768 LIMIT 1').get(profile);
    const map = JSON.parse(row?.selected_map);
    return map && typeof map === 'object' ? map : {};
  } catch { return {}; }
  finally { db?.close(); }
}

async function inferredRoutes(appData) {
  const dir = path.join(appData, 'com.follow', 'clash');
  const yaml = await smallText(path.join(dir, 'config.yaml'), 1024 * 1024);
  if (!/^mode:[ \t]*rule\s*$/mi.test(yaml)) return {};
  const rules = /\nrules:\s*\n((?:[ \t][^\n]*\n?)+)/.exec(yaml)?.[1];
  if (!rules) return {};
  let selections = {};
  try {
    const prefs = JSON.parse(await smallText(path.join(dir, 'shared_preferences.json'), 256 * 1024));
    const profile = JSON.parse(prefs['flutter.config']).currentProfileId;
    if (['number', 'string'].includes(typeof profile)) selections = selectedMap(dir, profile);
  } catch { /* A matched rule may still be displayed without a selected node. */ }
  const groups = new Map();
  const block = /\nproxy-groups:\s*\n((?:[ \t][^\n]*\n?)+)/.exec(yaml)?.[1] || '';
  let group;
  for (const line of block.split(/\r?\n/)) {
    const name = /^  - name: (.+)$/.exec(line);
    if (name) { group = { members: [] }; groups.set(unquote(name[1]), group); continue; }
    if (!group) continue;
    const type = /^    type: (.+)$/.exec(line);
    if (type) group.type = unquote(type[1]);
    const member = /^      - (.+)$/.exec(line);
    if (member) group.members.push(unquote(member[1]));
  }
  const routes = {};
  for (const line of rules.split(/\r?\n/)) {
    const entry = /^\s*-\s*(.+)$/.exec(line);
    if (!entry) continue;
    const [type, pattern, target] = unquote(entry[1]).split(',');
    if (!['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'MATCH'].includes(type)) continue;
    for (const [app, [, host]] of Object.entries(TARGETS)) {
      if (routes[app]) continue;
      const match = type === 'MATCH' || (type === 'DOMAIN' && host === pattern) ||
        (type === 'DOMAIN-SUFFIX' && (host === pattern || host.endsWith('.' + pattern))) ||
        (type === 'DOMAIN-KEYWORD' && host.includes(pattern));
      if (!match) continue;
      const targetName = type === 'MATCH' ? pattern : target;
      if (!safeName(targetName)) continue;
      let node = targetName;
      const chain = [];
      while (groups.has(node)) {
        const g = groups.get(node);
        if (chain.length >= 6 || chain.includes(node) || g.type !== 'select' || !Object.hasOwn(selections, node) || !g.members.includes(selections[node])) { node = null; break; }
        chain.push(node);
        node = selections[node];
      }
      routes[app] = { node: safeName(node), rule: '配置推断 · ' + type + ' → ' + targetName, groups: chain.reverse(), inferred: true };
    }
  }
  return routes;
}

function unquote(text) {
  return text.trim().replace(/^(["'])(.*)\1$/, '$2');
}

async function flConfig(appData) {
  let file;
  try {
    file = await fs.open(path.join(appData, 'com.follow', 'clash', 'config.yaml'), 'r');
    const buf = Buffer.alloc(8192);
    const { bytesRead } = await file.read(buf, 0, buf.length, 0);
    const text = buf.toString('utf8', 0, bytesRead);
    const endpoint = /^external-controller:[ \t]*["']?([^"'\s#]+)["']?[ \t]*\r?$/m.exec(text)?.[1];
    const port = /^(?:mixed-port|port):[ \t]*([1-9]\d{0,4})[ \t]*\r?$/m.exec(text)?.[1];
    return { controller: proxyUrl(endpoint, true), port };
  } catch { return {}; }
  finally { if (file) await file.close().catch(() => {}); }
}

function settingsFromRegistry(text) {
  const field = name => new RegExp('^\\s*' + name + '\\s+REG_\\w+\\s+([^\\r\\n]+)', 'im').exec(text)?.[1].trim();
  if (field('AutoConfigURL')) return { enabled: null, proxy: null, note: '系统使用自动配置脚本，线路未解析。' };
  const flag = field('ProxyEnable');
  if (!flag) return { enabled: null, proxy: null, note: '无法读取系统代理。' };
  if (Number(flag) === 0) return { enabled: false, proxy: null, note: '系统手动代理已关闭，固定域名探测使用直连。' };
  const server = field('ProxyServer') || '';
  const endpoint = server.includes('=') ? /(?:^|;)https=([^;]+)/i.exec(server)?.[1] : server;
  return {
    enabled: true, proxy: proxyUrl(endpoint), bypass: field('ProxyOverride') || '',
    note: '读取系统 HTTPS 代理。',
  };
}

async function systemRoute(appData) {
  if (process.platform !== 'win32') return { enabled: null, note: '当前平台尚未读取系统代理。' };
  const options = { windowsHide: true, timeout: 1600, maxBuffer: 96 * 1024 };
  const [registry, running, config] = await Promise.all([
    exec('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], options).then(r => r.stdout).catch(() => ''),
    exec('tasklist.exe', ['/FI', 'IMAGENAME eq FlClash.exe', '/NH', '/FO', 'CSV'], options).then(r => /"FlClash\.exe"/i.test(r.stdout)).catch(() => false),
    flConfig(appData),
  ]);
  const route = settingsFromRegistry(registry);
  const local = route.proxy && ['127.0.0.1', 'localhost', '[::1]'].includes(route.proxy.hostname);
  const matched = running && local && route.proxy.port === config.port;
  route.client = matched ? 'FlClash' : null;
  if (matched) route.inferredRoutes = await inferredRoutes(appData);
  route.controller = matched ? config.controller : null;
  if (running && !matched) route.note += ' 检测到 FlClash 运行，尚未确认接管该线路。';
  if (route.enabled && !route.proxy) route.note += ' 当前代理格式不支持无凭据探测。';
  if (matched && !route.controller) route.note += ' 控制接口未开放，当前分流仅由配置推断；可手动启动逐节点检测。';
  return route;
}

function isBypassed(host, exceptions = '') {
  return exceptions.split(';').some(raw => {
    let pattern = raw.trim().toLowerCase();
    if (!pattern || pattern === '<local>') return false;
    pattern = pattern.replace(/:443$/, '');
    if (!/^[a-z0-9.*?-]+$/.test(pattern)) return false;
    return new RegExp('^' + pattern.replace(/\./g, '\\.').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i').test(host);
  });
}

function probeTLS(host, route, signal) {
  if (!hosts.has(host)) throw new Error('未经定义的目标');
  if (route.enabled == null || (route.enabled && !route.proxy)) return Promise.resolve(null);
  const proxy = route.enabled && !isBypassed(host, route.bypass) ? route.proxy : null;
  return new Promise(resolve => {
    let handshake, tunnel, request, settled;
    const start = Date.now();
    const timer = setTimeout(() => finish('timeout'), 3600);
    const abort = () => finish('aborted');
    function finish(kind) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      handshake?.destroy();
      tunnel?.destroy();
      request?.destroy();
      resolve(kind === 'aborted' ? null : { at: Date.now(), kind, latencyMs: kind === 'ok' ? Date.now() - start : null });
    }
    const failed = error => finish(classify(String(error.code) + ' ' + error.message) || 'connection');
    function connect(socket) {
      handshake = tls.connect({ host, servername: host, port: 443, socket, rejectUnauthorized: true });
      handshake.once('secureConnect', () => finish('ok')).once('error', failed).once('close', () => finish('eof'));
    }
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (!proxy) return connect();
    const client = proxy.protocol === 'https:' ? https : http;
    request = client.request(proxy, { method: 'CONNECT', path: host + ':443', headers: { Host: host + ':443' }, agent: false });
    request.once('error', failed);
    request.once('connect', (res, socket, head) => {
      tunnel = socket;
      socket.once('error', failed);
      if (settled || res.statusCode !== 200) {
        socket.destroy();
        return finish(classify(String(res.statusCode)) || 'connection');
      }
      if (head.length) socket.unshift(head);
      connect(socket);
    });
    request.end();
  });
}

function safeName(value) {
  if (typeof value !== 'string' || value.length > 64 || /[\p{C}@/\\?#%=]|(?:[a-f0-9]{16}|[A-Za-z0-9_-]{26})|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:key|secret|token)[:=-]/iu.test(value)) return null;
  return value.trim() || null;
}

// Accept only an explicitly configured numeric loopback address. Never follow
// redirects, send a controller secret or expose connection metadata to the UI.
function controllerJSON(endpoint, pathname, signal, maxBytes = 512 * 1024) {
  if (!endpoint || !proxyUrl(endpoint.href, true) || signal?.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const client = endpoint.protocol === 'https:' ? https : http;
    const req = client.get(new URL(pathname, endpoint), { agent: false, signal }, res => {
      if (res.statusCode !== 200) { res.destroy(); return done(null); }
      const data = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) { res.destroy(); done(null); }
        else data.push(chunk);
      }).once('error', () => done(null)).once('aborted', () => done(null)).once('end', () => {
        try { done(JSON.parse(Buffer.concat(data).toString('utf8'))); } catch { done(null); }
      });
    });
    const timer = setTimeout(() => { req.destroy(); done(null); }, 2200);
    function done(data) { clearTimeout(timer); resolve(data); }
    req.once('error', () => done(null));
  });
}

async function observedRoutes(route, signal) {
  const result = { ...route.inferredRoutes };
  if (!route.controller) return result;
  const payload = await controllerJSON(route.controller, '/connections', signal);
  if (!Array.isArray(payload?.connections)) {
    route.note += ' 控制器连接记录不可读取。';
    return result;
  }
  for (const [app, [, host]] of Object.entries(TARGETS)) {
    const matching = payload.connections.filter(c => c?.metadata?.host?.toLowerCase?.() === host && Array.isArray(c.chains) && c.chains.length);
    matching.sort((a, b) => (Date.parse(b.start) || 0) - (Date.parse(a.start) || 0));
    const c = matching[0];
    if (c) result[app] = { node: safeName(c.chains[0]), rule: safeName(c.rule), groups: c.chains.slice(1, 6).map(safeName).filter(Boolean) };
  }
  return result;
}

async function candidateDelays(appType, route, observed, signal) {
  const chain = observed[appType];
  if (!chain?.groups.length || chain.inferred || !route.controller) return [];
  const proxies = await controllerJSON(route.controller, '/proxies', signal);
  const group = chain.groups.map(name => proxies?.proxies?.[name]).find(g => Array.isArray(g?.all));
  if (!group) return [];
  const nodes = [...new Set(group.all)].filter(name => safeName(name) && proxies.proxies[name] && !proxies.proxies[name].all && !['REJECT', 'PASS', 'COMPATIBLE'].includes(name));
  nodes.sort((a, b) => Number(b === chain.node) - Number(a === chain.node));
  const host = TARGETS[appType][1];
  const query = new URLSearchParams({ url: 'https://' + host + '/generate_204', timeout: '1600' });
  const results = await Promise.all(nodes.slice(0, 3).map(async node => {
    const data = await controllerJSON(route.controller, '/proxies/' + encodeURIComponent(node) + '/delay?' + query, signal, 2048);
    return { node, appType, latencyMs: Number.isInteger(data?.delay) && data.delay > 0 ? data.delay : null };
  }));
  return results;
}

module.exports = { TARGETS, systemRoute, probeTLS, observedRoutes, candidateDelays, settingsFromRegistry, isBypassed };
