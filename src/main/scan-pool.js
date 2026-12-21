'use strict';
// 公共 utilityProcess 请求池：会话读取（session-scan）与窗口枚举（window-scan）共用的
// fork、请求编号、超时降级与 worker 回收逻辑。同步 IO 卡住子进程时主进程只等有上限的
// 结果，调用方按各自契约拿到降级值，不会被拖死。
const path = require('path');

let utilityProcess = null;
try { ({ utilityProcess } = require('electron')); } catch (_) { /* 纯 Node 测试/脚本 */ }

function makeDefaultFork(workerFile) {
  const file = path.join(__dirname, workerFile);
  return function defaultFork() {
    if (!utilityProcess || typeof utilityProcess.fork !== 'function') return null;
    return utilityProcess.fork(file);
  };
}

// utilityProcess.kill() 会同步等子进程退出，实测可阻塞主线程 3 秒；超时降级时改发信号，
// 让 OS 异步回收，主进程立即拿回事件循环。
function killProcess(w) {
  if (!w) return;
  if (w.pid) { try { process.kill(w.pid); return; } catch (_) { /* 回退到 kill */ } }
  try { w.kill(); } catch (_) { /* 已退出 */ }
}

// failureValues(fallback) 返回四个降级值：
//   fail         worker 退出 / 超时丢弃 / close 时结算挂起请求
//   timeout      单个请求超时
//   postError    postMessage 抛错
//   unavailable  没有可得 worker
// 默认都等于调用方的 fallback；会话扫描用自定义形状覆盖。
function createScanPool({
  label = 'scan-pool',
  fork = null,
  timeoutMs = 8000,
  onTimeout = null,
  decode = (message) => (message.ok ? message.value : null),
  failureValues = (fallback) => ({ fail: fallback, timeout: fallback, postError: fallback, unavailable: fallback }),
} = {}) {
  let worker = null;
  let seq = 0;
  const pending = new Map();
  const debug = (...args) => { if (process.env.AIPET_DEBUG) console.warn(`[${label}]`, ...args); };

  function settle(id, value) {
    const item = pending.get(id);
    if (!item) return false;
    pending.delete(id);
    clearTimeout(item.timer);
    item.resolve(value);
    return true;
  }

  function failAll() {
    for (const id of [...pending.keys()]) {
      const item = pending.get(id);
      settle(id, item.failValue);
    }
    worker = null;
  }

  function ensure() {
    if (worker) return worker;
    if (typeof fork !== 'function') return null;
    try {
      const started = Date.now();
      const w = fork();
      worker = w;
      debug('fork returned in', Date.now() - started, 'ms');
      w.on('message', (message) => {
        if (!message || message.id === undefined) return;
        debug('response', message.id, message.ok);
        settle(message.id, decode(message));
      });
      // 旧 worker 退出不能清掉后来新建的 worker 或它的 pending 请求。
      w.on('exit', (code) => { debug('worker exit', code); if (worker === w) { worker = null; failAll(); } });
      return w;
    } catch (_) {
      worker = null;
      return null;
    }
  }

  function drop(reason) {
    debug('drop', reason);
    const w = worker;
    worker = null;
    killProcess(w);
    failAll();
    if (typeof onTimeout === 'function') { try { onTimeout(reason); } catch (_) { /* 日志失败不影响降级 */ } }
  }

  function request(message, { timeout = timeoutMs, fallback = null } = {}) {
    const failures = failureValues(fallback);
    const w = ensure();
    if (!w) return Promise.resolve(failures.unavailable);
    return new Promise((resolve) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        resolve(failures.timeout);
        drop(`${message.op || 'recent'} 超过 ${timeout} ms`);
      }, Math.max(1, Number(timeout) || timeoutMs));
      pending.set(id, { resolve, timer, failValue: failures.fail });
      try { w.postMessage({ id, ...message }); } catch (_) {
        clearTimeout(timer);
        pending.delete(id);
        resolve(failures.postError);
      }
    });
  }

  return {
    request,
    close() {
      const w = worker;
      worker = null;
      killProcess(w);
      failAll();
    },
    get active() { return !!worker; },
  };
}

module.exports = { createScanPool, makeDefaultFork, killProcess };
