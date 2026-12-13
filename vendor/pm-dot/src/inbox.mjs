/**
 * Schlenk Callback Inbox & Pending-Approval Barrier (`.team/inbox.json`).
 *
 * Solves two multi-agent UX & context problems:
 * 1. Callback Preemption ("子 Agent 回调把 Manager 审批撵过去"):
 *    When `ask-sponsor.json` has pending items (or charter awaits `confirm`),
 *    `barrier.active` becomes true. Asynchronous worker completion callbacks are
 *    buffered silently in `.team/inbox.json` and folded into a 1-line counter until
 *    the human resolves the pinned approval.
 * 2. Callback Storm Coalescing:
 *    Multiple status updates for the same ticket replace its undrained inbox slot
 *    in-place, and `drainInbox()` delivers all buffered completions in one batch.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJson, withStoreLock } from './store-lock.mjs';
import { clipOneLine } from './writeback.mjs';

const INBOX_FILE = 'inbox.json';

function nowIso() {
  return new Date().toISOString();
}

export function inboxPath(td) {
  return path.join(td, INBOX_FILE);
}

export function loadInbox(td) {
  const p = inboxPath(td);
  if (!fs.existsSync(p)) {
    return { version: 1, seq: 0, items: [], drainedCount: 0, lastDrainedAt: null, updatedAt: null };
  }
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function saveInbox(td, store) {
  store.version = 1;
  store.updatedAt = nowIso();
  return atomicWriteJson(inboxPath(td), store);
}

/**
 * Enqueue or coalesce a worker callback event into `.team/inbox.json`.
 * Multiple updates for the same `ticketId` coalesce in-place so the Router
 * only processes the latest actionable state per ticket.
 */
export function enqueueCallback(td, {
  ticketId,
  title = '',
  kind,
  stage = '',
  conclusion = '',
  gap = '',
  deliverable = '',
  host = '',
  source = 'worker',
} = {}) {
  if (!ticketId || !kind) return null;
  return withStoreLock(td, 'inbox', () => {
    const store = loadInbox(td);
    store.seq = (Number(store.seq) || 0) + 1;
    const item = {
      seq: store.seq,
      ticketId,
      title: clipOneLine(title, 80),
      kind,
      stage,
      conclusion: clipOneLine(conclusion, 200),
      gap: clipOneLine(gap, 200),
      deliverable: clipOneLine(deliverable, 120),
      host,
      source,
      coalescedCount: 1,
      at: nowIso(),
    };
    const idx = (store.items || []).findIndex((x) => x.ticketId === ticketId);
    if (idx >= 0) {
      item.coalescedCount = (Number(store.items[idx].coalescedCount) || 1) + 1;
      store.items[idx] = item;
    } else {
      store.items.push(item);
    }
    saveInbox(td, store);
    return item;
  });
}

/**
 * Compute whether an approval barrier is currently active (pinned sponsor questions
 * or unconfirmed ready plan) so worker callbacks do not preempt human approval.
 */
export function evaluateBarrier({ personQueue = [], bufferedItems = [] } = {}) {
  const pinned = personQueue
    .filter((p) => p.waitingOn === 'sponsor')
    .map((p) => ({
      id: p.id,
      ticketId: p.ticketId || null,
      interrupt: p.interrupt || p.kind || 'decision-escalation',
      title: clipOneLine(p.title || p.from || p.id || '待审批', 80),
      question: clipOneLine(p.question || p.summary || '', 200),
    }));
  const active = pinned.length > 0;
  const bufferedCount = bufferedItems.length;
  return {
    active,
    pinnedCount: pinned.length,
    pinned,
    bufferedCount,
    note: active && bufferedCount > 0
      ? `审批屏障生效中：置顶 ${pinned.length} 项待拍板，已静默缓冲 ${bufferedCount} 条子 Agent 回调`
      : active
        ? `审批屏障生效中：置顶 ${pinned.length} 项待拍板`
        : bufferedCount > 0
          ? `有 ${bufferedCount} 条合并回调待批量消费`
          : '',
  };
}

function groupCallbacks(items) {
  const groups = { ready: [], blocked: [], failed: [], other: [] };
  for (const item of items) {
    if (item.kind === 'ready' || item.kind === 'done') groups.ready.push(item);
    else if (item.kind === 'blocked') groups.blocked.push(item);
    else if (item.kind === 'failed') groups.failed.push(item);
    else groups.other.push(item);
  }
  return groups;
}

export function peekInbox(td, { personQueue = [] } = {}) {
  const store = loadInbox(td);
  const items = store.items || [];
  const barrier = evaluateBarrier({ personQueue, bufferedItems: items });
  return {
    ok: true,
    action: 'inbox.peek',
    seq: store.seq || 0,
    barrier,
    count: items.length,
    grouped: groupCallbacks(items),
    items,
    lastDrainedAt: store.lastDrainedAt,
  };
}

/**
 * Drain all buffered worker callbacks in a single coalesced batch.
 * If an approval barrier is active (`personQueue` has `waitingOn === 'sponsor'`),
 * refuses to flush worker callbacks unless `force: true`, keeping the human approval
 * pinned and un-preempted!
 */
export function drainInbox(td, { personQueue = [], force = false } = {}) {
  return withStoreLock(td, 'inbox', () => {
    const store = loadInbox(td);
    const items = [...(store.items || [])];
    const barrier = evaluateBarrier({ personQueue, bufferedItems: items });

    if (barrier.active && !force) {
      return {
        ok: true,
        action: 'inbox.drain',
        heldByBarrier: true,
        barrier,
        drained: 0,
        bufferedCount: items.length,
        items: [],
        digest: barrier.note,
      };
    }

    store.items = [];
    store.drainedCount = (Number(store.drainedCount) || 0) + items.length;
    store.lastDrainedAt = nowIso();
    saveInbox(td, store);

    const grouped = groupCallbacks(items);
    const parts = [];
    if (grouped.ready.length) parts.push(`待验收 ${grouped.ready.length} 项（${grouped.ready.map((x) => x.title || x.ticketId).join('、')}）`);
    if (grouped.blocked.length) parts.push(`阻塞 ${grouped.blocked.length} 项（${grouped.blocked.map((x) => x.title || x.ticketId).join('、')}）`);
    if (grouped.failed.length) parts.push(`失败 ${grouped.failed.length} 项（${grouped.failed.map((x) => x.title || x.ticketId).join('、')}）`);
    if (grouped.other.length) parts.push(`其它 ${grouped.other.length} 项`);

    return {
      ok: true,
      action: 'inbox.drain',
      heldByBarrier: false,
      barrier: evaluateBarrier({ personQueue, bufferedItems: [] }),
      drained: items.length,
      grouped,
      items,
      digest: items.length ? `合并回调 ${items.length} 条：${parts.join('；')}` : '无新回调',
    };
  });
}
