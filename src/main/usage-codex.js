'use strict';
// Codex 会话日志读取：活跃 turn 判定与桌面端完成跟踪。
const fs = require('node:fs');
const path = require('node:path');

const CODEX_LOG_IDLE_MS = 15 * 60000;
const CODEX_LOG_TAIL_BYTES = 1024 * 1024;

function* codexRollouts(codexHome) {
  const sessionRoot = path.join(codexHome, 'sessions');
  const datedDirs = (dir, pattern, count) => {
    try { return fs.readdirSync(dir).filter((name) => pattern.test(name)).sort().slice(-count); }
    catch (_) { return []; }
  };
  for (const year of datedDirs(sessionRoot, /^\d{4}$/, 2)) {
    const yearDir = path.join(sessionRoot, year);
    for (const month of datedDirs(yearDir, /^\d{2}$/, 2)) {
      const monthDir = path.join(yearDir, month);
      for (const day of datedDirs(monthDir, /^\d{2}$/, 2)) {
        const dayDir = path.join(monthDir, day);
        for (const file of datedDirs(dayDir, /^rollout-.+\.jsonl$/, Infinity)) yield path.join(dayDir, file);
      }
    }
  }
}

const activityCache = new Map();

function codexActivity(file, stat) {
  const cached = activityCache.get(file);
  if (cached && cached.size === stat.size && cached.mtime === stat.mtimeMs) return cached;
  const extending = cached && stat.size > cached.size && stat.size - cached.offset <= CODEX_LOG_TAIL_BYTES;
  let start = extending ? cached.offset : Math.max(0, stat.size - CODEX_LOG_TAIL_BYTES);
  let bytes = readCodexBytes(file, start, stat.size - start);
  // A long-running tool can put the lifecycle event outside the last megabyte.
  // Read further only when establishing a baseline. Subsequent polls read complete appended lines.
  if (!extending && start && !/"(?:task_started|task_complete|turn_aborted)"/.test(bytes.toString())) {
    const earlier = Math.max(0, stat.size - 8 * CODEX_LOG_TAIL_BYTES);
    bytes = Buffer.concat([readCodexBytes(file, earlier, start - earlier), bytes]);
    start = earlier;
  }
  let cwd = extending ? cached.cwd : '';
  if (!extending && start) {
    const head = readCodexLog(file, 0, Math.min(stat.size, 65536)).split('\n', 1)[0];
    try { const row = JSON.parse(head); if (row.type === 'session_meta') cwd = row.payload?.cwd || ''; } catch {}
  }
  let running = extending ? cached.running : false;
  let model = extending ? cached.model : '';
  let at = extending ? cached.at : 0;
  const end = bytes.lastIndexOf(10) + 1;
  const offset = start + end;
  const lines = bytes.toString('utf8', 0, end).split('\n');
  if (!extending && start) lines.shift();
  for (const line of lines) {
    if (!/"(?:session_meta|turn_context|event_msg|response_item)"/.test(line)) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const payload = event.payload || {};
    if (event.type === 'session_meta' || event.type === 'turn_context') {
      if (typeof payload.cwd === 'string') cwd = payload.cwd;
      if (event.type === 'turn_context' && typeof payload.model === 'string') model = payload.model;
      continue;
    }
    if (event.type === 'event_msg') {
      if (payload.type === 'task_started') { running = true; at = 0; model = ''; }
      if (payload.type === 'task_complete' || payload.type === 'turn_aborted') running = false;
      if (!/^(?:task_started|agent_message|agent_reasoning|token_count|exec_command_begin|exec_command_end|patch_apply_begin|patch_apply_end)$/.test(payload.type)) continue;
    } else if (event.type !== 'response_item' || !/^(?:function_call|function_call_output|custom_tool_call|custom_tool_call_output|reasoning|message)$/.test(payload.type)) continue;
    if (running) {
      const time = Date.parse(event.timestamp);
      // Early rollout formats omitted timestamps. Touching the file cannot extend its creation time.
      const fallback = stat.birthtimeMs;
      at = Math.max(at, Number.isFinite(time) ? time : fallback);
    }
  }
  const result = { running, cwd, model, at, size: stat.size, offset, mtime: stat.mtimeMs };
  activityCache.delete(file);
  activityCache.set(file, result);
  if (activityCache.size > 128) activityCache.delete(activityCache.keys().next().value);
  return result;
}

function codexTurnActive(codexHome, now = Date.now(), projectRoot = '') {
  for (const file of codexRollouts(codexHome)) {
    try {
      const stat = fs.statSync(file);
      if (stat.mtimeMs < now - CODEX_LOG_IDLE_MS) continue;
      const turn = codexActivity(file, stat);
      if (!turn.running || turn.at < now - CODEX_LOG_IDLE_MS || turn.at > now + 5000) continue;
      if (projectRoot) {
        if (!turn.cwd || !path.isAbsolute(turn.cwd)) continue;
        const relative = path.relative(projectRoot, turn.cwd);
        if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
      }
      return true;
    } catch (_) { /* Rollout files can move while Codex is running. */ }
  }
  return false;
}

function readCodexLog(file, start, size) { return readCodexBytes(file, start, size).toString('utf8'); }

function readCodexBytes(file, start, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(size);
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, start);
    return buffer.subarray(0, bytes);
  } finally { fs.closeSync(fd); }
}

function* codexTurnEvents(file, stat) {
  const size = Math.min(stat.size, CODEX_LOG_TAIL_BYTES);
  const start = stat.size - size;
  const lines = readCodexLog(file, start, size).split('\n');
  for (let i = lines.length - 1; i >= (start ? 1 : 0); i--) {
    const line = lines[i];
    if (!/(?:"task_started"|"task_complete"|"turn_aborted")/.test(line)) continue;
    let event;
    try { event = JSON.parse(line); } catch (_) { continue; }
    if (event.type === 'event_msg' && ['task_started', 'task_complete', 'turn_aborted'].includes(event.payload?.type)) yield event;
  }
}

const CODEX_COMPLETE_MS = 6000;
const DESKTOP_SIGNALS = new Set(['composer', 'edit_user_message', 'plan_implementation']);
function readCodexDesktop(file, stat) {
  const head = readCodexLog(file, 0, Math.min(stat.size, 256 * 1024));
  const first = head.slice(0, head.indexOf('\n'));
  const row = JSON.parse(first);
  const meta = row.type === 'session_meta' && row.payload;
  return meta?.source === 'vscode' && meta.thread_source === 'user' && !meta.parent_thread_id
    && /^(?:Codex Desktop|codex_work_desktop)$/i.test(meta.originator || '');
}

function latestCodexDesktopTurn(file, stat) {
  const events = codexTurnEvents(file, stat);
  const latest = events.next().value;
  if (!latest) return null;
  const payload = latest.payload;
  const turnId = payload.turn_id;
  const at = Date.parse(latest.timestamp);
  if (!turnId || !Number.isFinite(at)) return null;
  const type = payload.type;
  const interactive = type === 'task_started' && payload.root_turn_id === turnId
    && DESKTOP_SIGNALS.has(payload.turn_attribution?.turn_trigger);
  let completed = type === 'task_complete' && payload.root_turn_id === turnId && payload.error == null;
  if (completed) {
    // If an abort and a subsequent finalization were appended in one tick, do not celebrate it.
    for (const earlier of events) {
      if (earlier.payload.turn_id !== turnId) continue;
      if (earlier.payload.type === 'turn_aborted') completed = false;
      if (earlier.payload.type !== 'task_complete') break;
    }
  }
  return { file, turnId, at, type, interactive, completed };
}

function createCodexCompletionTracker() {
  let cache = new Map();
  let previous = null;
  return function observe({ home, focus, now = Date.now() }) {
    if (!focus || !previous || previous.home !== home || previous.focus !== focus || now - previous.at > 3000) {
      cache = new Map();
      previous = focus ? { home, focus, at: now, turn: null, expiresAt: 0 } : null;
      return 0;
    }
    const files = [];
    for (const file of codexRollouts(home)) {
      try {
        const stat = fs.statSync(file);
        if (stat.mtimeMs >= now - CODEX_LOG_IDLE_MS) files.push({ file, stat });
      } catch (_) { /* Rollout files can move while Codex is running. */ }
      if (files.length > 32) { previous = { home, focus, at: now, turn: null, expiresAt: 0 }; return 0; }
    }

    const turns = [];
    const nextCache = new Map();
    for (const { file, stat } of files) {
      try {
        const prior = cache.get(file);
        const cached = prior?.ino === stat.ino && prior.birthtime === stat.birthtimeMs ? prior : null;
        const desktop = cached?.desktop ?? readCodexDesktop(file, stat);
        const unchanged = cached?.mtime === stat.mtimeMs && cached.size === stat.size;
        const latest = desktop ? (unchanged ? cached.latest : latestCodexDesktopTurn(file, stat)) : null;
        nextCache.set(file, { desktop, latest, ino: stat.ino, birthtime: stat.birthtimeMs, mtime: stat.mtimeMs, size: stat.size });
        if (latest && latest.at <= now && latest.at >= now - CODEX_LOG_IDLE_MS) turns.push(latest);
      } catch (_) { /* Incomplete or older metadata is not a verifiable desktop session. */ }
    }
    cache = nextCache;

    const working = turns.filter((turn) => turn.type === 'task_started');
    const [started] = working;
    const tracked = previous.turn;
    const latest = tracked && turns.find((turn) => turn.file === tracked.file && turn.turnId === tracked.turnId);
    const competing = tracked && turns.some((turn) => turn.file !== tracked.file && turn.at >= tracked.at);
    let turn = null;
    let expiresAt = working.length ? 0 : previous.expiresAt;
    if (latest && !competing && !working.length && latest.completed && latest.at >= previous.at && latest.at + CODEX_COMPLETE_MS > now) {
      expiresAt = latest.at + CODEX_COMPLETE_MS;
    }
    if (working.length === 1 && started.interactive && (started === latest || started.at >= previous.at)) turn = started;
    previous = { home, focus, at: now, turn, expiresAt };
    return expiresAt > now ? expiresAt : 0;
  };
}

module.exports = { codexActivity, codexTurnActive, createCodexCompletionTracker };
