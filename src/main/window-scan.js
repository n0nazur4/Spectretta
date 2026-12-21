'use strict';
// 窗口枚举（koffi/EnumWindows）是同步原生调用：一旦某个窗口或系统调用卡住，
// 主进程的 Node 线程会一直停在里边，日志、IPC、气泡全部停摆，而 Chromium 的
// 原生 UI 线程仍在跑，任务管理器里看起来还是「Responding」。
//
// 所以交接/启动相关的枚举都放到 utilityProcess：主进程只等一个有上限的结果，
// 超时就杀掉 worker 并返回调用方指定的降级值（空列表 / null），绝不把 UI 拖死。
const { createScanPool, makeDefaultFork } = require('./scan-pool');

const DEFAULT_TIMEOUT_MS = 6000;
const defaultFork = makeDefaultFork('window-scan-worker.js');

function createWindowScan({ fork = defaultFork, timeoutMs = DEFAULT_TIMEOUT_MS, onTimeout = null } = {}) {
  const pool = createScanPool({
    label: 'window-scan',
    fork,
    timeoutMs,
    onTimeout,
  });
  const request = (op, args = [], { timeout = timeoutMs, fallback = null } = {}) => pool.request({ op, args }, { timeout, fallback });

  return {
    request,
    titledWindows: (opts = {}) => request('titledWindows', [], { fallback: [], ...opts }),
    listWindows: (exclude = [], opts = {}) => request('listWindows', [exclude], { fallback: [], ...opts }),
    findWindow: (pattern, processName = null, opts = {}) => request('findWindow', [pattern, processName], { fallback: null, ...opts }),
    foregroundWindow: (opts = {}) => request('foregroundWindow', [], { fallback: null, ...opts }),
    // 启动后预热：utilityProcess 冷启动在部分机器上要 4 秒，别让第一次交接撞上。
    warmup: () => request('titledWindows', [], { timeout: 15000, fallback: [] }).catch(() => []),
    close() { pool.close(); },
    get active() { return pool.active; },
  };
}

const scan = createWindowScan();
module.exports = {
  ...scan,
  createWindowScan,
  DEFAULT_TIMEOUT_MS,
};
