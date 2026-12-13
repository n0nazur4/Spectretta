/** Integrate queue + gate hook */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** Historical no-op. Exit 0 here is a placeholder, not a verified check. */
export const DEFAULT_GATE = 'node -e "process.exit(0)"';

const PLACEHOLDER_GATES = new Set([
  DEFAULT_GATE,
  "node -e 'process.exit(0)'",
  'node -e "process.exit(0);"',
  'true',
  ':',
]);

export function queuePath(teamDir) {
  return path.join(teamDir, 'integrate-queue.json');
}

export function loadQueue(teamDir) {
  const p = queuePath(teamDir);
  if (!fs.existsSync(p)) return { version: 1, items: [] };
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function saveQueue(teamDir, q) {
  fs.mkdirSync(teamDir, { recursive: true });
  fs.writeFileSync(queuePath(teamDir), JSON.stringify(q, null, 2) + '\n');
}

/** unconfigured | placeholder | configured. History DEFAULT_GATE is placeholder. */
export function classifyGate(cmd) {
  const normalized = String(cmd ?? '').trim().replace(/\s+/g, ' ');
  if (!normalized) return 'unconfigured';
  if (PLACEHOLDER_GATES.has(normalized)) return 'placeholder';
  return 'configured';
}

export function isVerifiedGate(cmd) {
  return classifyGate(cmd) === 'configured';
}

export function enqueue(teamDir, nodeId, gateCmd = DEFAULT_GATE) {
  const q = loadQueue(teamDir);
  if (q.items.some((i) => i.state === 'running')) {
    const err = new Error('integrate queue busy');
    err.code = 'QUEUE_BUSY';
    throw err;
  }
  const item = {
    nodeId,
    state: 'pending',
    gate: gateCmd,
    enqueuedAt: new Date().toISOString(),
  };
  q.items.push(item);
  saveQueue(teamDir, q);
  return item;
}

function finishItem(teamDir, q, item, patch) {
  Object.assign(item, patch, { finishedAt: new Date().toISOString() });
  saveQueue(teamDir, q);
  return item;
}

/** Run head of queue: gateCmd in repoRoot; on success mark accepted */
export function runHead(teamDir, repoRoot) {
  const q = loadQueue(teamDir);
  const item = q.items.find((i) => i.state === 'pending');
  if (!item) return null;
  item.state = 'running';
  saveQueue(teamDir, q);

  const kind = classifyGate(item.gate);
  if (kind === 'unconfigured') {
    return finishItem(teamDir, q, item, {
      state: 'unconfigured',
      check: 'skipped',
      verified: false,
      exception: false,
      error: '门禁未配置',
    });
  }

  const startedAt = Date.now();
  let spawned;
  try {
    spawned = spawnSync(item.gate, {
      shell: true,
      cwd: repoRoot,
      encoding: 'utf8',
      windowsHide: true,
    });
  } catch (error) {
    return finishItem(teamDir, q, item, {
      state: 'failed',
      check: 'exception',
      verified: false,
      exception: true,
      durationMs: Math.max(0, Date.now() - startedAt),
      exitCode: null,
      error: String(error?.message || error || '门禁检查异常').slice(0, 500),
    });
  }

  const durationMs = Math.max(0, Date.now() - startedAt);
  const exitCode = Number.isInteger(spawned.status) ? spawned.status : null;
  const exception = Boolean(spawned.error) || exitCode === null;
  const failed = exception || spawned.status !== 0;
  const check = kind === 'placeholder' ? 'placeholder' : (exception ? 'exception' : 'executed');
  if (failed) {
    return finishItem(teamDir, q, item, {
      state: 'failed',
      check,
      verified: false,
      exception,
      durationMs,
      exitCode,
      error: (spawned.error?.message || spawned.stderr || spawned.stdout || '门禁进程未正常退出').slice(0, 500),
    });
  }
  return finishItem(teamDir, q, item, {
    state: 'accepted',
    check,
    verified: kind === 'configured',
    exception: false,
    durationMs,
    exitCode,
  });
}

/** Run one gate now. Refuses while an older pending or running item is in the queue. */
export function runGate(teamDir, repoRoot, nodeId, gateCmd = DEFAULT_GATE) {
  const q = loadQueue(teamDir);
  if (q.items.some((i) => i.state === 'running' || i.state === 'pending')) {
    const err = new Error('integrate queue busy');
    err.code = 'QUEUE_BUSY';
    throw err;
  }
  enqueue(teamDir, nodeId, gateCmd);
  return runHead(teamDir, repoRoot);
}
