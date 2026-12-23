'use strict';

const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const { TARGETS, isBypassed } = require('./network-proxy');

const HOSTS = new Set(Object.values(TARGETS).map(([, host]) => host));
const REQUEST_MS = 4500;
const STABLE_MS = 63_000;
const TARGET_HEADER_LIMIT = 32 * 1024;

function failure(error) {
  const code = String(error?.code || '');
  if (code === 'HPE_HEADER_OVERFLOW') return 'HTTP 响应头超过安全大小上限。';
  if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) return 'TLS 证书或握手失败。';
  if (code === 'ETIMEDOUT') return '连接或 HTTP 响应超时。';
  if (code === 'ECONNREFUSED') return '代理或服务拒绝连接。';
  return '连接提前关闭或 HTTP 请求失败。';
}

// HEAD / deliberately carries no cookies, authorization, body or redirects.
// A deep sample keeps a single verified TLS connection and refuses replacement.
function sampleHTTP(host, route, signal, { stableMs = 0, requestMs = REQUEST_MS } = {}) {
  if (!HOSTS.has(host)) throw new Error('未经定义的目标');
  if (route?.enabled == null || (route.enabled && !route.proxy)) {
    return Promise.resolve({ ok: false, latencyMs: null, stableSeconds: null, reason: '当前代理线路无法解析。' });
  }
  let proxy;
  try {
    proxy = route.enabled && !isBypassed(host, route.bypass) ? new URL(route.proxy) : null;
    if (proxy && (!['http:', 'https:'].includes(proxy.protocol) || proxy.username || proxy.password || proxy.pathname !== '/')) throw Error();
  } catch {
    return Promise.resolve({ ok: false, latencyMs: null, stableSeconds: null, reason: '当前代理格式不支持无凭据检测。' });
  }
  return new Promise(resolve => {
    const started = Date.now();
    const sockets = new Set();
    const requests = new Set();
    const agent = new https.Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1, timeout: 0 });
    // Keep-Alive response hints must not let the client expire the socket
    // before the next heartbeat. A real peer close is recorded separately.
    agent.keepSocketAlive = socket => {
      socket.setKeepAlive(true, 1000);
      socket.unref();
      socket.setTimeout(0);
      return true;
    };
    let finished = false, firstSocket, connecting = false, latencyMs = null, statusCode = null;
    let pulse, deadline, requestTimer, verifiedAt;
    const abort = () => finish(false, '测试已取消。');
    const broken = error => finish(false, failure(error));
    const remember = socket => {
      sockets.add(socket);
      socket.on('error', broken);
      socket.once('close', () => { if (!finished) finish(false, '同一连接提前关闭。'); });
      return socket;
    };
    function finish(ok, reason) {
      if (finished) return;
      finished = true;
      clearTimeout(pulse);
      clearTimeout(deadline);
      clearTimeout(requestTimer);
      signal?.removeEventListener('abort', abort);
      for (const request of requests) request.destroy();
      agent.destroy();
      for (const socket of sockets) socket.destroy();
      resolve({ ok, latencyMs, stableSeconds: stableMs ? Math.max(0, Math.floor((Date.now() - (verifiedAt || Date.now())) / 1000)) : null, reason });
    }
    agent.createConnection = (_options, callback) => {
      if (connecting || finished) { callback(Object.assign(new Error(), { code: 'ECONNRESET' })); return; }
      connecting = true;
      function secure(socket) {
        if (finished) { socket?.destroy(); return; }
        const connection = remember(tls.connect({ host, port: 443, servername: host, socket, rejectUnauthorized: true, ALPNProtocols: ['http/1.1'] }));
        connection.once('secureConnect', () => {
          if (finished) return;
          if (!connection.authorized) { finish(false, 'TLS 证书校验失败。'); return; }
          connection.setTimeout(0);
          firstSocket = connection;
          callback(null, connection);
        });
      }
      if (!proxy) { secure(); return; }
      const client = proxy.protocol === 'https:' ? https : http;
      const connect = client.request(proxy, { method: 'CONNECT', path: host + ':443', headers: { Host: host + ':443' }, agent: false, maxHeaderSize: 8192 });
      requests.add(connect);
      connect.once('error', broken);
      connect.once('connect', (response, socket, head) => {
        remember(socket);
        if (finished || response.statusCode !== 200) { finish(false, '代理隧道建立失败。'); socket.destroy(); return; }
        if (head.length) socket.unshift(head);
        secure(socket);
      });
      connect.end();
    };
    function requestRoot() {
      if (finished) return;
      requestTimer = setTimeout(() => finish(false, '连接或 HTTP 响应超时。'), requestMs);
      const request = https.request({ hostname: host, port: 443, method: 'HEAD', path: '/', agent, maxHeaderSize: TARGET_HEADER_LIMIT,
        headers: { Host: host, Connection: 'keep-alive', Accept: '*/*' } }, response => {
        statusCode = response.statusCode;
        response.once('error', broken);
        response.once('aborted', broken);
        response.resume();
        response.once('end', () => {
          clearTimeout(requestTimer);
          requests.delete(request);
          if (finished) return;
          if (statusCode < 200 || statusCode >= 500) { finish(false, '服务根路径返回异常 HTTP 状态。'); return; }
          if (latencyMs === null) { latencyMs = Date.now() - started; verifiedAt = Date.now(); }
          if (!stableMs || Date.now() - verifiedAt >= stableMs) {
            finish(true, 'TLS 与 HTTP ' + statusCode + ' 可达，未验证登录或生成。');
          } else {
            pulse = setTimeout(requestRoot, Math.min(9_000, stableMs - (Date.now() - verifiedAt)));
          }
        });
      });
      requests.add(request);
      request.once('socket', socket => {
        if (firstSocket && socket !== firstSocket) finish(false, '同一连接未能保持。');
      });
      request.once('error', broken);
      request.end();
    }
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    deadline = setTimeout(() => finish(false, '连接测试达到时限。'), requestMs + stableMs + requestMs);
    requestRoot();
  });
}

module.exports = { sampleHTTP, STABLE_MS, REQUEST_MS };
