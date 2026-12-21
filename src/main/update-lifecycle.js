'use strict';

// 打包桌宠的正常退出 / 重启协议：只处理同安装路径、同 userData 的实例。
// 第二实例通过 requestSingleInstanceLock(additionalData) 声明身份；等待主实例释放锁，
// 不再枚举全系统进程命令行。
const path = require('path');
const { randomUUID } = require('node:crypto');

const QUIT_FLAG = '--quit-for-update';
const RESTART_FLAG = '--restart';
const DATA_DIR_PREFIX = '--data-dir=';
const QUIT_API_MARKER = 'src/main/update-lifecycle.js';
const DEFAULT_WAIT_MS = 20_000;
const POLL_MS = 200;
const LOCK_VERSION = 1;

function argvList(argv) {
  return Array.isArray(argv) ? argv.map((item) => String(item)) : [];
}

function normalizePath(value) {
  if (!value) return '';
  try { return path.resolve(String(value)).replace(/[\\/]+$/, '').toLowerCase(); }
  catch (_) { return String(value).replace(/[\\/]+$/, '').toLowerCase(); }
}

function samePath(left, right) {
  const a = normalizePath(left);
  const b = normalizePath(right);
  return !!a && !!b && a === b;
}

function looksLikeExecPath(value) {
  const text = String(value || '');
  if (!text || text.startsWith('-')) return false;
  return /[\\/]/.test(text) || /\.exe$/i.test(text);
}

function firstExecPath(argv) {
  const first = argvList(argv)[0] || '';
  return looksLikeExecPath(first) ? first : '';
}

function dataDirTokens(argv) {
  return argvList(argv).filter((arg) => arg === '--data-dir' || arg.startsWith('--data-dir'));
}

function parseDataDir(argv) {
  const tokens = dataDirTokens(argv);
  if (!tokens.length) return { ok: true, dataDir: '' };
  if (tokens.length !== 1 || tokens[0] === '--data-dir' || !tokens[0].startsWith(DATA_DIR_PREFIX)) {
    return { ok: false, reason: 'invalid-data-dir', dataDir: '' };
  }
  const value = tokens[0].slice(DATA_DIR_PREFIX.length).trim();
  if (!value || value.includes('\0')) return { ok: false, reason: 'invalid-data-dir', dataDir: '' };
  return { ok: true, dataDir: path.resolve(value) };
}

function parseLaunchIntent(argv) {
  const args = argvList(argv);
  const data = parseDataDir(args);
  return {
    quitForUpdate: args.includes(QUIT_FLAG),
    restart: args.includes(RESTART_FLAG),
    dataDir: data.ok ? data.dataDir : '',
    dataDirOk: data.ok,
    execPath: firstExecPath(args),
  };
}

function validateControlArgv(argv, { requireExecPath = false } = {}) {
  const args = argvList(argv);
  const intent = parseLaunchIntent(args);
  if (intent.quitForUpdate && intent.restart) return { ok: false, reason: 'dual-control', intent };
  if (!intent.dataDirOk) return { ok: false, reason: 'invalid-data-dir', intent };
  if (requireExecPath && !intent.execPath) return { ok: false, reason: 'ambiguous-exec', intent };
  return { ok: true, intent };
}

function tokenizeCommandLine(commandLine) {
  const text = String(commandLine || '');
  const tokens = [];
  const pattern = /"([^"]*)"|(\S+)/g;
  let match;
  while ((match = pattern.exec(text))) tokens.push(match[1] != null ? match[1] : match[2]);
  return tokens;
}

function argvFromCommandLine(commandLine) {
  return Array.isArray(commandLine) ? argvList(commandLine) : tokenizeCommandLine(commandLine);
}

function sameInstanceConfig(leftDir, rightDir) {
  const a = leftDir ? normalizePath(leftDir) : '';
  const b = rightDir ? normalizePath(rightDir) : '';
  return a === b;
}

function resolvedUserData({ dataDir, userData, appData, editionOldName }) {
  if (dataDir) return path.resolve(dataDir);
  if (userData) return path.resolve(userData);
  if (appData && editionOldName) return path.resolve(path.join(appData, editionOldName));
  return '';
}

function buildLockData({ action = 'start', execPath, userData, nonce = randomUUID(), pid = process.pid } = {}) {
  return {
    v: LOCK_VERSION,
    action: String(action || 'start'),
    execPath: execPath ? path.resolve(String(execPath)) : '',
    userData: userData ? path.resolve(String(userData)) : '',
    nonce: String(nonce || ''),
    pid: Number(pid) || 0,
  };
}

function validateLockData(additionalData, { execPath, userData, action } = {}) {
  if (!additionalData || typeof additionalData !== 'object' || Array.isArray(additionalData)) {
    return { ok: false, reason: 'missing-lock-data' };
  }
  if (additionalData.v !== LOCK_VERSION) return { ok: false, reason: 'missing-lock-data' };
  if (!looksLikeExecPath(additionalData.execPath) || !additionalData.userData || !additionalData.nonce) {
    return { ok: false, reason: 'ambiguous-exec' };
  }
  if (execPath && !samePath(additionalData.execPath, execPath)) return { ok: false, reason: 'mismatch' };
  if (userData && !samePath(additionalData.userData, userData)) return { ok: false, reason: 'mismatch' };
  if (action && additionalData.action !== action) return { ok: false, reason: 'mismatch' };
  return { ok: true };
}

function requestMatchesInstance({ commandLine, additionalData, execPath, userData, dataDir }) {
  const argv = argvFromCommandLine(commandLine);
  const checked = validateControlArgv(argv, { requireExecPath: false });
  if (!checked.ok) return false;
  const intent = checked.intent;
  if (intent.execPath && execPath && !samePath(intent.execPath, execPath)) return false;
  const expectedUserData = userData || resolvedUserData({ dataDir: intent.dataDir || dataDir });
  if (intent.dataDir || dataDir) {
    if (!sameInstanceConfig(intent.dataDir, dataDir || '')) return false;
  }
  if (additionalData) {
    const lock = validateLockData(additionalData, {
      execPath,
      userData: expectedUserData,
      action: intent.quitForUpdate ? 'quit-for-update' : intent.restart ? 'restart' : undefined,
    });
    if (!lock.ok) return false;
  } else if (intent.quitForUpdate || intent.restart) {
    return false;
  }
  return true;
}

function relaunchArgs(argv) {
  return argvList(argv).slice(1).filter((arg) => arg !== QUIT_FLAG && arg !== RESTART_FLAG);
}

function persistStores(config, state) {
  try {
    const configOk = config && typeof config.save === 'function' ? config.save() !== false : true;
    const stateOk = state && typeof state.save === 'function' ? state.save() !== false : true;
    return configOk && stateOk;
  } catch (_) {
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPrimaryLockRelease({
  tryAcquire,
  timeoutMs = DEFAULT_WAIT_MS,
  pollMs = POLL_MS,
  now = () => Date.now(),
  sleepFn = sleep,
} = {}) {
  if (typeof tryAcquire !== 'function') return { ok: false, reason: 'unknown' };
  const deadline = now() + timeoutMs;
  while (now() <= deadline) {
    try {
      if (tryAcquire()) return { ok: true, reason: 'exited' };
    } catch (_) {
      return { ok: false, reason: 'unknown' };
    }
    await sleepFn(pollMs);
  }
  return { ok: false, reason: 'timeout' };
}

function applyUserDataPath(app, argv, editionOldName) {
  const parsed = parseDataDir(argv);
  if (!parsed.ok) return parsed;
  if (parsed.dataDir) app.setPath('userData', parsed.dataDir);
  else app.setPath('userData', path.join(app.getPath('appData'), editionOldName));
  return { ok: true, dataDir: parsed.dataDir, userData: path.resolve(app.getPath('userData')) };
}

async function runQuitForUpdateProcess({
  argv = process.argv,
  execPath = process.execPath,
  timeoutMs = Number(process.env.SPECTRETTA_QUIT_TIMEOUT_MS) || DEFAULT_WAIT_MS,
  log = (...args) => console.log(...args),
} = {}) {
  const checked = validateControlArgv(argv, { requireExecPath: true });
  if (!checked.ok || !checked.intent.quitForUpdate) {
    log('quit-for-update', 'failed', checked.reason || 'invalid-args');
    return 1;
  }
  const { app } = require('electron');
  const edition = require('./edition');
  const applied = applyUserDataPath(app, argv, edition.oldName);
  if (!applied.ok) {
    log('quit-for-update', 'failed', applied.reason);
    return 1;
  }
  const lockData = buildLockData({
    action: 'quit-for-update',
    execPath,
    userData: applied.userData,
  });
  const tryAcquire = () => app.requestSingleInstanceLock(lockData);
  if (tryAcquire()) {
    log('quit-for-update', 'idle');
    return 0;
  }
  log('quit-for-update', 'waiting');
  const result = await waitForPrimaryLockRelease({ tryAcquire, timeoutMs });
  if (result.ok) {
    log('quit-for-update', 'ok');
    return 0;
  }
  log('quit-for-update', 'failed', result.reason);
  return 1;
}

function createControlNonceGate({ ttlMs = DEFAULT_WAIT_MS + 5_000, now = () => Date.now() } = {}) {
  const seen = new Map();
  return {
    duplicate(nonce) {
      const key = nonce == null ? '' : String(nonce);
      if (!key) return false;
      const at = now();
      for (const [item, stamped] of seen) {
        if (at - stamped > ttlMs) seen.delete(item);
      }
      if (seen.has(key)) return true;
      seen.set(key, at);
      return false;
    },
  };
}

function decidePrimaryRequest({
  commandLine,
  additionalData,
  execPath,
  userData = '',
  dataDir = '',
  quitting = false,
  restarting = false,
  busy = false,
} = {}) {
  const argv = argvFromCommandLine(commandLine);
  const checked = validateControlArgv(argv);
  const intent = checked.intent || parseLaunchIntent(argv);
  if (!intent.quitForUpdate && !intent.restart) return { action: 'focus', intent };
  if (!checked.ok) return { action: 'refuse', reason: checked.reason, intent };
  if (!requestMatchesInstance({ commandLine: argv, additionalData, execPath, userData, dataDir })) {
    return { action: 'ignore', reason: 'mismatch', intent };
  }
  if (intent.quitForUpdate) {
    if (quitting) return { action: 'noop', reason: 'already-quitting', intent };
    if (busy) return { action: 'refuse', reason: 'busy', intent };
    return { action: 'quit', intent };
  }
  if (restarting || quitting) return { action: 'noop', reason: 'already-restarting', intent };
  if (busy) return { action: 'refuse', reason: 'busy', intent };
  return { action: 'restart', intent };
}

module.exports = {
  QUIT_FLAG,
  RESTART_FLAG,
  QUIT_API_MARKER,
  DEFAULT_WAIT_MS,
  LOCK_VERSION,
  parseDataDir,
  parseLaunchIntent,
  validateControlArgv,
  tokenizeCommandLine,
  samePath,
  sameInstanceConfig,
  resolvedUserData,
  buildLockData,
  validateLockData,
  requestMatchesInstance,
  relaunchArgs,
  persistStores,
  waitForPrimaryLockRelease,
  applyUserDataPath,
  runQuitForUpdateProcess,
  createControlNonceGate,
  decidePrimaryRequest,
};
