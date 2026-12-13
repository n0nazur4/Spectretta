/**
 * Structured Worker Stream Tap & Live Heartbeat Store (`.team/runs/live-workers.json`).
 *
 * Parses JSONL / stream-json (Codex, Claude Code, Cursor, Gemini) as well as plain text
 * lines emitted by headless workers, maintaining a throttled real-time snapshot per worker
 * for `schlenk status` and `ToolPerch` without polling OS process tables.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJson, isProcessAlive, sleepSync, withStoreLock } from './store-lock.mjs';
import { clipOneLine } from './writeback.mjs';
import { loadTickets, reportTicket } from './router.mjs';

export function liveWorkersPath(td) {
  return path.join(td, 'runs', 'live-workers.json');
}

export function loadLiveWorkers(td) {
  const p = liveWorkersPath(td);
  if (!fs.existsSync(p)) return { version: 1, workers: {}, updatedAt: null };
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return { version: 1, workers: {}, updatedAt: null };
  }
}

export function updateLiveWorker(td, workerId, patch) {
  if (!td || !workerId) return null;
  return withStoreLock(td, 'live-workers', () => {
    const store = loadLiveWorkers(td);
    const prev = store.workers[workerId] || {};
    const next = {
      ...prev,
      ...patch,
      workerId,
      heartbeatAt: patch.heartbeatAt || Date.now(),
    };
    store.workers[workerId] = next;
    store.updatedAt = new Date().toISOString();
    atomicWriteJson(liveWorkersPath(td), store);
    return next;
  });
}

/**
 * Inspect a single stdout/stderr line from a worker CLI and extract semantic
 * `{ phase, action, tokensUsed, errorHint }` if recognizable.
 */
/** Pull child/parent thread ids from Codex Desktop rollouts and exec --json events. */
function sessionIdsFromEvent(evt) {
  const payload = evt?.payload && typeof evt.payload === 'object' ? evt.payload : null;
  // Codex Desktop session_meta: payload.id = child thread; payload.session_id often repeats the parent.
  const spawnParent = payload?.source?.subagent?.thread_spawn?.parent_thread_id
    || payload?.parent_thread_id
    || evt?.parent_thread_id
    || null;
  if (evt?.type === 'session_meta' && payload) {
    const child = payload.id || payload.thread_id || null;
    return {
      sessionId: child || null,
      parentSessionId: spawnParent || (child && payload.session_id && payload.session_id !== child ? payload.session_id : null) || null,
    };
  }
  const sessionId = evt?.thread_id || payload?.thread_id || evt?.session_id || evt?.sessionId || payload?.id || null;
  return { sessionId, parentSessionId: spawnParent };
}

function withSession(base, sessionId, parentSessionId) {
  return {
    ...base,
    ...(sessionId ? { sessionId } : {}),
    ...(parentSessionId ? { parentSessionId } : {}),
  };
}

export function parseWorkerStreamLine(rawLine) {
  const line = String(rawLine || '').trim();
  if (!line) return null;

  // 1. Structured JSONL / stream-json (Codex `exec --json`, Claude `--output-format stream-json`, ACP)
  if (line.startsWith('{') && line.endsWith('}')) {
    try {
      const evt = JSON.parse(line);
      const { sessionId, parentSessionId } = sessionIdsFromEvent(evt);
      // Token usage extraction across schemas
      let tokensUsed = null;
      const u = evt.usage || evt.message?.usage || evt.result?.usage;
      if (u) {
        const total = Number(u.total_tokens) || ((Number(u.input_tokens) || 0) + (Number(u.output_tokens) || 0));
        if (total > 0) tokensUsed = total;
      }

      // Codex Desktop rollout / exec thread bootstrap — keep ids even without a phase.
      if (evt.type === 'session_meta' || evt.type === 'thread.started') {
        if (sessionId || parentSessionId) {
          return withSession({ phase: null, action: null, tokensUsed }, sessionId, parentSessionId);
        }
      }

      // Codex JSONL events
      if (evt.type === 'item.started' || evt.type === 'item.completed') {
        const item = evt.item || {};
        if (item.type === 'command_execution' && item.command) {
          return withSession({ phase: 'running_cmd', action: clipOneLine(`运行 ${item.command}`, 100), tokensUsed }, sessionId, parentSessionId);
        }
        if (item.type === 'file_change' || item.changes) {
          const first = Array.isArray(item.changes) ? item.changes[0]?.path : item.path;
          return withSession({ phase: 'editing', action: clipOneLine(`修改 ${first || '文件'}`, 100), tokensUsed }, sessionId, parentSessionId);
        }
        if (item.type === 'reasoning' || item.type === 'agent_message') {
          const text = item.text || '';
          return withSession({ phase: 'thinking', action: text ? clipOneLine(text, 100) : '推理中', tokensUsed }, sessionId, parentSessionId);
        }
      }

      // Claude stream-json tool_use blocks
      const content = evt.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === 'tool_use' && block.name) {
            const target = block.input?.file_path || block.input?.path || block.input?.command || '';
            const phase = /bash|cmd|shell|exec/i.test(block.name) ? 'running_cmd' : (/edit|write|patch/i.test(block.name) ? 'editing' : 'thinking');
            return withSession({ phase, action: clipOneLine(`${block.name} ${target}`.trim(), 100), tokensUsed }, sessionId, parentSessionId);
          }
        }
      }

      if (evt.error || evt.type === 'error') {
        const msg = typeof evt.error === 'string' ? evt.error : (evt.error?.message || evt.message || '');
        return withSession({ phase: 'error', action: clipOneLine(msg, 120), tokensUsed, errorHint: msg }, sessionId, parentSessionId);
      }

      if (tokensUsed || sessionId || parentSessionId) {
        return withSession({ phase: null, action: null, tokensUsed }, sessionId, parentSessionId);
      }
    } catch {
      /* fall through to plain text heuristics */
    }
  }

  // 2. Plain text heuristics
  const tokMatch = /tokens?\s*used[\s:]*([\d,]+)/i.exec(line);
  if (tokMatch) {
    return { phase: null, action: null, tokensUsed: Number(tokMatch[1].replace(/,/g, '')) };
  }
  if (/^(ZCode Built-in|Retry attempt|\[1;33m)/.test(line)) return null;

  let phase = null;
  if (/\b(apply_patch|editing|wrote|modified|create file)\b/i.test(line)) phase = 'editing';
  else if (/\b(running|npm test|node --test|git commit|pytest|cargo)\b/i.test(line)) phase = 'running_cmd';
  else if (/\b(error|exception|fatal|403|rate.?limit|quota|余额不足)\b/i.test(line)) phase = 'error';

  return {
    phase,
    action: clipOneLine(line, 110),
    tokensUsed: null,
    errorHint: phase === 'error' ? clipOneLine(line, 160) : null,
  };
}

/** Check whether a recorded live worker entry still has an active OS process. */
export function isLiveWorkerRunning(entry) {
  if (!entry || entry.state === 'exited') return false;
  if (entry.childPid && isProcessAlive(entry.childPid)) return true;
  if (entry.supervisorPid && isProcessAlive(entry.supervisorPid)) return true;
  return false;
}

/**
 * Reap workers whose supervisor was hard-killed externally (e.g., Windows `KILL_ON_JOB_CLOSE`
 * when an AI Harness closes a short-lived shell tool call before detached workers finish).
 */
export function reapKilledWorkers(td, { graceMs = 1500 } = {}) {
  if (!td || !fs.existsSync(liveWorkersPath(td))) return [];
  const reaped = [];
  const now = Date.now();
  withStoreLock(td, 'live-workers', () => {
    const store = loadLiveWorkers(td);
    let dirty = false;
    for (const [workerId, entry] of Object.entries(store.workers || {})) {
      if (!entry || entry.state !== 'running') continue;
      if (now - (Number(entry.startedAt) || 0) < graceMs) continue;
      if (isLiveWorkerRunning(entry)) continue;
      entry.state = 'exited';
      entry.phase = 'killed';
      entry.exitCode = -9;
      entry.exitedAt = now;
      entry.heartbeatAt = now;
      entry.lastAction = '后台进程被外部强杀（如宿主工具会话 Job Object 关闭）';
      dirty = true;
      reaped.push({ ...entry, workerId });
    }
    if (dirty) {
      store.updatedAt = new Date().toISOString();
      atomicWriteJson(liveWorkersPath(td), store);
    }
  });

  if (reaped.length && fs.existsSync(path.join(td, 'tickets.json'))) {
    const tickets = loadTickets(td).tickets || [];
    for (const item of reaped) {
      if (!item.ticketId) continue;
      const t = tickets.find((x) => x.id === item.ticketId);
      if (t && ['open', 'assigned', 'working'].includes(t.status)) {
        try {
          reportTicket(td, {
            ticketId: t.id,
            kind: 'failed',
            conclusion: '看门狗收割：后台进程被宿主工具 Job Object 强杀退出',
            gap: '在 AI 宿主工具内派工请加 --wait 保持进程树存活直至完工',
          });
        } catch { /* ignore */ }
      }
    }
  }
  return reaped;
}

/**
 * Keep the parent CLI process alive until targeted headless workers finish (preventing
 * AI Harness Windows Job Objects from prematurely killing detached background workers).
 */
export function waitForLiveWorkers(td, { workerIds = null, timeoutMs = 600_000, pollMs = 500 } = {}) {
  const started = Date.now();
  const deadline = started + Math.max(1000, Number(timeoutMs) || 600_000);
  const filterSet = Array.isArray(workerIds) && workerIds.length ? new Set(workerIds) : null;

  // Brief initial grace so newly spawned detached supervisors write their initial live entry
  sleepSync(Math.min(350, pollMs));

  for (;;) {
    reapKilledWorkers(td, { graceMs: 2000 });
    const store = loadLiveWorkers(td).workers || {};
    const tickets = fs.existsSync(path.join(td, 'tickets.json')) ? (loadTickets(td).tickets || []) : [];
    const ticketById = new Map(tickets.map((t) => [t.id, t]));

    const entries = Object.values(store).filter((e) => !filterSet || filterSet.has(e.workerId));
    const stillRunning = entries.filter((e) => isLiveWorkerRunning(e));

    if (stillRunning.length === 0) {
      // Give supervisor exit handler 250ms to flush final watchdog report if needed
      sleepSync(250);
      reapKilledWorkers(td, { graceMs: 500 });
      const finalStore = loadLiveWorkers(td).workers || {};
      const finalTickets = fs.existsSync(path.join(td, 'tickets.json')) ? (loadTickets(td).tickets || []) : [];
      const finalMap = new Map(finalTickets.map((t) => [t.id, t]));
      const summary = Object.values(finalStore)
        .filter((e) => !filterSet || filterSet.has(e.workerId))
        .map((e) => {
          const t = e.ticketId ? finalMap.get(e.ticketId) : null;
          return {
            workerId: e.workerId,
            ticketId: e.ticketId || null,
            host: e.host || '',
            ticketStatus: t?.status || null,
            phase: e.phase,
            exitCode: e.exitCode ?? null,
            tokensUsed: e.tokensUsed ?? null,
            conclusion: t?.reports?.at(-1)?.conclusion || e.lastAction || '',
          };
        });
      return {
        ok: true,
        timedOut: false,
        elapsedMs: Date.now() - started,
        workers: summary,
      };
    }

    if (Date.now() >= deadline) {
      return {
        ok: false,
        timedOut: true,
        elapsedMs: Date.now() - started,
        stillRunning: stillRunning.map((e) => ({ workerId: e.workerId, ticketId: e.ticketId, host: e.host, phase: e.phase, lastAction: e.lastAction })),
      };
    }
    sleepSync(pollMs);
  }
}
