/**
 * 协作看板数据：给 ai-pet 等可视端的「谁在干、干到哪、花多少、卡没卡」。
 *
 * workers[]：每张已派工单的当前宿主、角色、改派经过、派工理由、后台进程心跳。
 * hosts[]：各宿主额度状态与预估成本（与 --host auto 同一套判断）。
 * 只读：不改 tickets，不联网；读日志尾部（≤64KB）解析最后一行与 token 用量。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadTickets } from './router.mjs';
import { routeHost, loadHosts } from './host-router.mjs';
import { isLiveWorkerRunning, loadLiveWorkers } from './live-stream.mjs';
import { loadLedger } from './handoff-ledger.mjs';

/** 宿主 → ai-pet 角色 id（ai-pet providers 的 defaultCharacter） */
export const HOST_CHARACTER = {
  codex: 'codex',
  cursor: 'grok',
  zcode: 'zcode',
  dsh: 'deepseek',
  deepseek: 'deepseek',
  claude: 'claude',
  gemini: 'gemini',
  antigravity: 'gemini',
  kimi: 'kimi',
};

const STALE_SEC = 300;              // 日志超过 5 分钟没动 → 可能卡住

function tail(file, bytes = 65536) {
  try {
    const st = fs.statSync(file);
    const fd = fs.openSync(file, 'r');
    const len = Math.min(bytes, st.size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    return { text: buf.toString('utf8'), mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

function lastLine(text) {
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim())
    .filter((s) => s && !/^(ZCode Built-in|Retry attempt|\[1;33m)/.test(s));
  const line = lines.at(-1) || '';
  return line.length > 120 ? line.slice(0, 119) + '…' : line;
}

function tokensUsed(text) {
  // codex: "tokens used\n140,113"；其它宿主若打印 tokens / usage 也尽量识别
  const m = [...String(text || '').matchAll(/tokens?\s*used[\s:]*([\d,]+)/gi)].at(-1);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

/** 工单对应的 Worker 日志路径（launch 记录优先，否则 .team/runs/<worker>.<host>.log） */
export function ticketLogPath(td, ticket) {
  if (ticket?.launch?.log) return ticket.launch.log;
  const workerId = ticket?.assignment?.workerId || '';
  if (!workerId) return '';
  const host = ticket.assignment?.host || (ticket.hostHistory || []).at(-1) || '';
  return path.join(td, 'runs', `${workerId}.${host}.log`);
}

/** 从日志尾部解析 token 用量（供验收评分记录）。 */
export function readTicketTokens(td, ticket) {
  const log = ticketLogPath(td, ticket);
  if (!log || !fs.existsSync(log)) return null;
  const tl = tail(log);
  return tl ? tokensUsed(tl.text) : null;
}

/** 日志对应的 Worker 进程是否还活着（按命令行里含 worker id 判断，Windows 用 CIM） */
function aliveWorkers(ids) {
  if (!ids.length) return new Set();
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('powershell', ['-NoProfile', '-Command',
        'Get-CimInstance Win32_Process | Select-Object -ExpandProperty CommandLine'],
      { encoding: 'utf8', windowsHide: true, timeout: 6000 });
      const all = r.stdout || '';
      return new Set(ids.filter((id) => all.includes(id)));
    }
    const r = spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8', timeout: 4000 });
    return new Set(ids.filter((id) => (r.stdout || '').includes(id)));
  } catch {
    return new Set();
  }
}

/** 工作树心跳：已改动文件数与最近一次改动距今秒数（git status，排除 out/ 等产物） */
function worktreeActivity(cwd, now) {
  if (!cwd || !fs.existsSync(cwd)) return null;
  const r = spawnSync('git', ['-C', cwd, 'status', '--porcelain', '--untracked-files=all'],
    { encoding: 'utf8', windowsHide: true, timeout: 8000 });
  if (r.status !== 0) return null;
  const files = (r.stdout || '').split(/\r?\n/).map((l) => l.slice(3).trim())
    .filter((f) => f && !/^(out|exports|build|dist|node_modules)\//.test(f.split('\\').join('/')));
  let newest = 0;
  for (const f of files) {
    try { newest = Math.max(newest, fs.statSync(path.join(cwd, f)).mtimeMs); } catch { /* 已删除 */ }
  }
  return { changedFiles: files.length, lastEditSec: newest ? Math.round((now - newest) / 1000) : null };
}

const STAGE = { open: 'queued', assigned: 'in-progress', ready: 'for-review', done: 'done', ended: 'canceled', canceled: 'canceled' };

export function buildWorkers(td, now = Date.now()) {
  const store = loadTickets(td);
  const active = store.tickets.filter((t) => t.assignment);
  const liveStore = loadLiveWorkers(td).workers || {};

  // Fast path: check `live-workers.json` PIDs in <0.1ms via `process.kill(pid, 0)`.
  // Only fall back to expensive PowerShell CIM scan for legacy in-progress tickets missing live metadata.
  const legacyProbeIds = active
    .filter((t) => ['open', 'assigned', 'working'].includes(t.status) && !liveStore[t.assignment.workerId])
    .map((t) => t.assignment.workerId);
  const legacyAlive = legacyProbeIds.length ? aliveWorkers(legacyProbeIds) : new Set();

  return active.map((t) => {
    const workerId = t.assignment.workerId;
    const live = liveStore[workerId] || null;
    const host = t.assignment.host || (t.hostHistory || []).at(-1) || '';
    const last = (t.reports || []).at(-1) || {};
    const note = (t.reports || []).map((r) => r.summary || '').reverse().find((s) => s.includes('选 ')) || '';
    const log = ticketLogPath(td, t);
    const tl = fs.existsSync(log) ? tail(log) : null;
    const logIdle = tl ? Math.round((now - tl.mtimeMs) / 1000) : null;
    const liveIdle = live?.heartbeatAt ? Math.max(0, Math.round((now - live.heartbeatAt) / 1000)) : null;
    const running = live ? isLiveWorkerRunning(live) : legacyAlive.has(workerId);
    const act = running ? worktreeActivity(t.launch?.cwd, now) : null;
    // 心跳取「实时流心跳 / 日志更新 / 工作树改动」中最近的一个
    const idleSec = [liveIdle, logIdle, act?.lastEditSec].filter((x) => x !== null && x !== undefined)
      .reduce((a, b) => Math.min(a, b), Infinity);
    let ledger = null;
    try { ledger = loadLedger(td, t.id); } catch { /* ignore bad ledger ids */ }
    const sessionLabel = t.assignment.sessionLabel || t.title || '';
    const sessionId = live?.sessionId || ledger?.lastSessionId || '';
    const parentSessionId = live?.parentSessionId || ledger?.lastParentSessionId || '';
    return {
      ticketId: t.id,
      workerId,
      title: t.title,
      stage: last.stage || STAGE[t.status] || t.status,
      host,
      character: HOST_CHARACTER[host] || 'claude',
      sessionLabel,
      sessionId,
      parentSessionId,
      /** Alias for ToolPerch / Spectretta charrail readers. */
      parentSession: parentSessionId,
      hostHistory: t.hostHistory || (host ? [host] : []),
      rerouted: (t.hostHistory || []).length > 1,
      reason: note.includes('选 ') ? note.slice(note.indexOf('选 '), note.indexOf('选 ') + 140) : '',
      conclusion: last.conclusion || '',
      gap: last.gap || '',
      run: (tl || live) ? {
        log,
        running,
        phase: live?.phase || (running ? 'running' : 'exited'),
        lastAction: live?.lastAction || (tl ? lastLine(tl.text) : ''),
        exitCode: live?.exitCode ?? null,
        idleSec: Number.isFinite(idleSec) ? idleSec : null,
        changedFiles: act?.changedFiles ?? null,
        stale: running && Number.isFinite(idleSec) && idleSec > STALE_SEC,
        lastLine: tl ? lastLine(tl.text) : (live?.lastAction || ''),
        tokensUsed: live?.tokensUsed ?? (tl ? tokensUsed(tl.text) : null),
        cwd: t.launch?.cwd || '',
        ...(sessionId ? { sessionId } : {}),
        ...(parentSessionId ? { parentSessionId } : {}),
      } : null,
    };
  });
}

export function buildHostsView(td) {
  try {
    const cfg = loadHosts(td);
    const r = routeHost({ td, text: '' });
    return r.ranking.map((x) => ({
      host: x.host,
      label: x.label,
      character: HOST_CHARACTER[x.host] || 'claude',
      state: x.quota.state,
      headroom: Math.round(x.quota.headroom * 100) / 100,
      note: x.quota.note,
      free: !!x.quota.free,
      model: cfg.hosts[x.host]?.model?.id || '',
    }));
  } catch (e) {
    return [{ host: 'none', state: 'unknown', note: e.message }];
  }
}
