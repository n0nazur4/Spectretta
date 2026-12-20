/**
 * Cross-process file lock & atomic JSON persistence for `.team/` control-plane files.
 *
 * Why this exists:
 * - Multiple headless workers run concurrently and call `ticket report` / `lease` / `decide`
 *   at the same time. Plain `readFileSync -> mutate -> writeFileSync` suffers from Lost Update
 *   races and partial-write `JSON.parse` crashes.
 * - Uses exclusive lockfiles (`wx`), dead-PID stale lock breaking (`process.kill(pid, 0)`),
 *   in-process re-entrancy (so nested transactions never self-deadlock), and temp-file +
 *   atomic `renameSync` with Windows retry backoff.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const HELD_IN_PROCESS = new Set();
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

export function sleepSync(ms) {
  const wait = Math.max(1, Math.min(250, Math.floor(Number(ms) || 1)));
  try {
    Atomics.wait(SLEEP_BUF, 0, 0, wait);
  } catch {
    const end = Date.now() + wait;
    while (Date.now() < end) { /* fallback spin if worker thread disallows Atomics.wait */ }
  }
}

/** Create `<td>/.locks`, retrying Windows races where recursive mkdir reports EPERM/EEXIST. */
function ensureLocksDir(locksDir) {
  let lastErr = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      fs.mkdirSync(locksDir, { recursive: true });
      return;
    } catch (err) {
      lastErr = err;
      if (!['EPERM', 'EEXIST', 'EACCES', 'EBUSY'].includes(err?.code)) throw err;
      try {
        if (fs.existsSync(locksDir) && fs.statSync(locksDir).isDirectory()) return;
      } catch {
        // Directory vanished between existsSync and statSync; retry.
      }
      sleepSync(4 * (attempt + 1));
    }
  }
  if (lastErr) throw lastErr;
}

export function isProcessAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  if (n === process.pid) return true;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function readJsonSafe(file, fallback) {
  if (!fs.existsSync(file)) return typeof fallback === 'function' ? fallback() : fallback;
  const raw = fs.readFileSync(file, 'utf8');
  return JSON.parse(raw);
}

/**
 * Atomic JSON write: writes to a sibling `.tmp` file first, then renames over `file`.
 * Retries transient Windows EPERM / EACCES / EBUSY collisions briefly.
 */
export function atomicWriteJson(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  const payload = JSON.stringify(data, null, 2) + '\n';
  try {
    fs.writeFileSync(tmp, payload, 'utf8');
    let lastErr = null;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        fs.renameSync(tmp, file);
        return data;
      } catch (err) {
        lastErr = err;
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(err?.code)) throw err;
        sleepSync(8 * (attempt + 1));
      }
    }
    throw lastErr;
  } finally {
    try {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
    } catch { /* ignore */ }
  }
}

/**
 * Execute `fn()` under an exclusive cross-process lock `<td>/.locks/<name>.lock`.
 * Re-entrant within the current Node process.
 */
export function withStoreLock(td, name, fn, { timeoutMs = 8000, staleMs = 30000 } = {}) {
  const locksDir = path.join(td, '.locks');
  const lockFile = path.resolve(locksDir, `${name}.lock`);
  if (HELD_IN_PROCESS.has(lockFile)) {
    return fn();
  }

  const deadline = Date.now() + timeoutMs;
  let acquired = false;
  let attempt = 0;

  while (!acquired) {
    ensureLocksDir(locksDir);
    try {
      const fd = fs.openSync(lockFile, 'wx');
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), name }) + '\n', 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
    } catch (err) {
      if (err?.code === 'ENOENT') {
        if (Date.now() >= deadline) throw err;
        continue;
      }
      // Windows exclusive create can report EPERM/EACCES/EBUSY while another
      // process holds or is creating the same lockfile.
      const contended = ['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(err?.code);
      if (!contended) throw err;
      if (err?.code !== 'EEXIST' && !fs.existsSync(lockFile)) {
        if (Date.now() >= deadline) throw err;
        attempt += 1;
        sleepSync(Math.min(60, 8 + attempt * 4));
        continue;
      }
      let stale = false;
      try {
        const stat = fs.statSync(lockFile);
        const raw = fs.readFileSync(lockFile, 'utf8');
        const holder = JSON.parse(raw);
        const age = Date.now() - (Number(holder?.at) || stat.mtimeMs);
        if (!isProcessAlive(holder?.pid) || age > staleMs) stale = true;
      } catch {
        // Unreadable or half-created lock older than 500ms -> check mtime
        try {
          const stat = fs.statSync(lockFile);
          if (Date.now() - stat.mtimeMs > 1500) stale = true;
        } catch {
          stale = false; // vanished between openSync and statSync; retry immediately
        }
      }

      if (stale) {
        try { fs.unlinkSync(lockFile); } catch { /* ignore race */ }
        continue;
      }

      if (Date.now() >= deadline) {
        const timeoutErr = new Error(`等待状态锁超时 (${name}.lock, ${timeoutMs}ms)`);
        timeoutErr.code = 'STORE_LOCK_TIMEOUT';
        throw timeoutErr;
      }
      attempt += 1;
      sleepSync(Math.min(60, 8 + attempt * 4 + Math.floor(Math.random() * 8)));
    }
  }

  HELD_IN_PROCESS.add(lockFile);
  try {
    return fn();
  } finally {
    HELD_IN_PROCESS.delete(lockFile);
    try { fs.unlinkSync(lockFile); } catch { /* ignore */ }
    try {
      if (fs.existsSync(locksDir) && fs.readdirSync(locksDir).length === 0) {
        fs.rmdirSync(locksDir);
      }
    } catch { /* ignore concurrent lock creation */ }
  }
}
