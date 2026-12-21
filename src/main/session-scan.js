'use strict';
// 会话记录读取（Cursor 的 771 MB state.vscdb、WSL 目录、ZCode sqlite）是同步 IO：
// 放在主进程会把交接菜单、气泡和日志一起卡住。统一丢给 utilityProcess，并给每次
// 请求一个上限；超时就杀掉 worker、返回降级结果，调用方继续走「自动定位/报错气泡」。
const { createScanPool, makeDefaultFork } = require('./scan-pool');

const DEFAULT_TIMEOUT_MS = 8000;
const defaultFork = makeDefaultFork('session-worker.js');

// 会话扫描的降级值形状是调用方契约，逐字段保持原样。
function sessionFailures() {
  return {
    fail: { failed: true, timedOut: true },
    timeout: { timedOut: true, failed: true },
    postError: { failed: true },
    unavailable: { failed: true, unavailable: true },
  };
}

function createSessionScan({ fork = defaultFork, timeoutMs = DEFAULT_TIMEOUT_MS, onTimeout = null } = {}) {
  const pool = createScanPool({
    label: 'session-scan',
    fork,
    timeoutMs,
    onTimeout,
    failureValues: sessionFailures,
    decode(message) {
      if (!message.ok) {
        const err = new Error(message.error || '会话读取失败');
        return { failed: true, error: err.message };
      }
      return message.value || null;
    },
  });

  function request(message, opts = {}) { return pool.request(message, opts); }

  return {
    request,
    recent: ({ kind, dirs, title }, opts = {}) => request({ op: 'recent', kind, dirs, title }, opts),
    pointer: ({ kind, dirs, title, session }, opts = {}) => request({ op: 'pointer', kind, dirs, title, session }, opts),
    prepare: ({ kind, dirs, title, session }, opts = {}) => request({ op: 'prepare', kind, dirs, title, session }, opts),
    // 预热 utilityProcess：首次会话扫描的进程启动成本不落到用户点击上。
    warmup: () => request({ op: 'recent', kind: 'claude', dirs: [], title: '' }, { timeout: 15000 }).catch(() => null),
    close() { pool.close(); },
    get active() { return pool.active; },
  };
}

const scan = createSessionScan();
module.exports = {
  ...scan,
  createSessionScan,
  DEFAULT_TIMEOUT_MS,
};
