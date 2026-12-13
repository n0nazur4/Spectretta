/** team status --json schemaVersion 1 for ai-pet */
import { buildWorkers, buildHostsView } from './workers-view.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { loadBoard } from './board.mjs';
import { loadLeases, pruneExpired } from './lease.mjs';
import { loadQueue } from './gate.mjs';
import { buildTicketPersonQueue, loadTickets } from './router.mjs';
import { consumeReturnMarkers } from './engage-schema.mjs';
import { gitStatusLine } from './git-maint.mjs';
import {
  buildWritebacks,
  deriveModules,
  planNeedsConfirm,
  rollupParent,
} from './pm-files.mjs';
import { decisionSnapshot } from './orchestrator.mjs';
import { loadHosts, loadQuotaSnapshots, hostModelsView } from './host-router.mjs';
import { DEFAULT_HEADLESS } from './host-launch.mjs';
import { peekInbox } from './inbox.mjs';
import { reapKilledWorkers } from './live-stream.mjs';
import { listCooldowns } from './circuit-breaker.mjs';
import { summarizeTelemetry } from './telemetry.mjs';

/** Board may use draft|pending_integrate; JSON contract is ready|in_progress|blocked|done|cancelled */
function mapOrgState(state) {
  if (state === 'draft') return 'ready';
  if (state === 'pending_integrate') return 'in_progress';
  if (['ready', 'in_progress', 'blocked', 'done', 'cancelled'].includes(state)) return state;
  return 'ready';
}

export function loadEngagements(teamDir) {
  const p = path.join(teamDir, 'engagements.json');
  if (!fs.existsSync(p)) return { version: 1, items: [] };
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function buildEngagePersonQueue(engagements) {
  const items = [];
  for (const e of engagements.items || []) {
    if (!['out', 'in_progress', 'delivered'].includes(e.state)) continue;
    const returned = !!e.returnedAt;
    items.push({
      kind: returned ? 'engage-returned' : `engage-${e.state}`,
      id: e.id,
      engageId: e.id,
      title: e.title,
      summary: returned
        ? `${e.title} · 已交回，待 deliver/in`
        : e.state === 'delivered'
          ? `${e.title} · 待验收合入`
          : `${e.title} · 外包中 → ${e.host || '?'}`,
      host: e.host || '',
      source: 'engage',
      status: e.state,
      returnedAt: e.returnedAt || null,
      waitingOn: returned || e.state === 'delivered' ? 'sponsor-in' : 'vendor',
    });
  }
  return items;
}

/** T-003: ticket 阶段分组，让待办 / 执行中 / 待验收在状态输出里可区分 */
const TICKET_STAGE_LABELS = Object.freeze({
  open: '待办',
  assigned: '执行中',
  working: '执行中',
  waiting: '暂等',
  ready: '待验收',
  blocked: '阻塞',
  failed: '失败',
  done: '完成',
  ended: '结束',
});

export function buildTicketSummary(teamDir) {
  const store = loadTickets(teamDir);
  const ids = {};
  for (const key of Object.keys(TICKET_STAGE_LABELS)) ids[key] = [];
  for (const t of store.tickets || []) {
    if (!ids[t.status]) ids[t.status] = [];
    ids[t.status].push(t.id);
  }
  const counts = {};
  let total = 0;
  for (const [key, list] of Object.entries(ids)) {
    counts[key] = list.length;
    total += list.length;
  }
  return { total, counts, ids, labels: { ...TICKET_STAGE_LABELS } };
}

export function buildStatusJson(repoRoot, teamDir) {
  reapKilledWorkers(teamDir);
  const board = loadBoard(teamDir);
  const leases = pruneExpired(loadLeases(teamDir));
  const queue = loadQueue(teamDir);
  // Pet writes RETURNED.md only; status consumes → returnedAt + personQueue.
  consumeReturnMarkers(teamDir);
  const engagements = loadEngagements(teamDir);
  const charterPath = path.join(teamDir, 'CHARTER.md');
  let charter = { confirmed: false, title: '', goal: '' };
  if (fs.existsSync(path.join(teamDir, 'charter.json'))) {
    charter = JSON.parse(fs.readFileSync(path.join(teamDir, 'charter.json'), 'utf8'));
  } else if (fs.existsSync(charterPath)) {
    charter = { confirmed: false, title: path.basename(repoRoot), goal: '(see CHARTER.md)' };
  }
  const needsSponsor = board.nodes
    .filter((n) => n.state === 'blocked' && n.role === 'L1_pm')
    .map((n) => ({
      id: n.id,
      summary: n.blocker || 'blocked',
      from: n.title,
    }));

  const personQueue = [
    ...buildTicketPersonQueue(teamDir),
    ...buildEngagePersonQueue(engagements),
    ...needsSponsor.map((s) => ({
      kind: 'board-sponsor',
      id: s.id,
      summary: s.summary,
      from: s.from,
      source: 'board',
      waitingOn: 'sponsor',
    })),
  ];
  if (planNeedsConfirm(teamDir)) {
    personQueue.unshift({
      kind: 'plan-confirm',
      interrupt: 'plan-confirm',
      id: 'goal',
      summary: '确认一次计划',
      source: 'plan',
      waitingOn: 'sponsor',
    });
  }

  const modules = deriveModules(teamDir);
  const hostCfg = loadHosts(teamDir);
  const ticketStore = loadTickets(teamDir);
  const modeByTicket = new Map((ticketStore.tickets || []).map((t) => [t.id, t.execution?.mode || t.assignment?.mode || '']));
  const modelByTicket = new Map((ticketStore.tickets || []).map((t) => [t.id, t.execution?.model || t.assignment?.model || '']));
  // 每个宿主可选模型及其额度（--model <id> 的可选范围）
  const quota = loadQuotaSnapshots(hostCfg);
  const modelsByHost = Object.fromEntries(Object.entries(hostCfg.hosts || {}).map(([id, h]) => [
    id,
    hostModelsView(h, quota.snapshots, hostCfg, Date.now(), h.headless || DEFAULT_HEADLESS[id]),
  ]));
  const parent = {
    id: 'goal',
    parentId: null,
    title: charter.goal || charter.title || '',
    status: rollupParent(modules),
  };
  const longform = ['CHARTER.md', 'ARCHITECTURE.md', 'DELIVER.md', 'scan.json', 'decision.json']
    .filter((name) => fs.existsSync(path.join(teamDir, name)))
    .map((name) => `.team/${name}`);

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    repo: { root: repoRoot, name: path.basename(repoRoot) },
    charter,
    org: board.nodes.map((n) => ({
      id: n.id,
      parentId: n.parentId,
      title: n.title,
      role: n.role,
      state: mapOrgState(n.state),
      writeSet: n.writeSet || [],
      blocker: n.blocker,
      sessionLabel: n.sessionLabel || n.title,
    })),
    leases: leases.leases.map((l) => ({
      paths: l.paths,
      ownerId: l.ownerId,
      expiresAt: l.expiresAt,
      reason: l.reason,
    })),
    integrateQueue: queue.items.map((i) => ({
      nodeId: i.nodeId,
      state: i.state,
      gate: i.gate,
    })),
    engagements: (engagements.items || []).map((e) => ({
      id: e.id,
      title: e.title,
      host: e.host || '',
      writeSet: e.writeSet || [],
      state: e.state,
      handoffVia: e.handoffVia || 'ai-pet',
      briefPath: e.briefPath || null,
      handoffFile: e.handoffFile || null,
      returnedAt: e.returnedAt || null,
    })),
    needsSponsor,
    /** T-003: Ticket 阶段汇总（加法字段；桌宠只读 personQueue，语义不变） */
    ticketSummary: buildTicketSummary(teamDir),
    /** 等人 / 外包中 — 赞助人只被 plan-confirm、过线决策、验收未达预期打断 */
    personQueue,
    /** 目标为父、模块为子。状态 queued|in-progress|for-review|done|canceled */
    modules,
    board: {
      parent,
      childIds: modules.map((m) => m.id),
    },
    /** Worker→Router 短回写。没有日志、没有 diff。 */
    writebacks: buildWritebacks(teamDir),
    workers: buildWorkers(teamDir).map((w) => ({ ...w, mode: modeByTicket.get(w.ticketId) || '', model: modelByTicket.get(w.ticketId) || '' })),
    hosts: buildHostsView(teamDir).map((h) => ({ ...h, models: modelsByHost[h.host] || [] })),
    /** 派工执行模式默认值：auto / routerHost / 声明 nativeSubagent 的宿主。 */
    dispatch: {
      defaultMode: 'auto',
      routerHost: hostCfg.routerHost || '',
      nativeSubagentHosts: Object.entries(hostCfg.hosts || {})
        .filter(([, h]) => h?.nativeSubagent === true)
        .map(([id]) => id),
    },
    /** 防冲刷审批屏障与合并回调收件箱（加法字段，完全兼容 ToolPerch 既有 schema） */
    inbox: peekInbox(teamDir, { personQueue }),
    cooldowns: listCooldowns(teamDir),
    telemetry: summarizeTelemetry(teamDir),
    decision: decisionSnapshot(teamDir),
    /** 长说明在这些路径，不要把正文倒进聊天。 */
    longform,
    /** 一行：分支、脏不脏、相对 main 超前落后。没有 diff。 */
    git: gitStatusLine(repoRoot),
  };
}
