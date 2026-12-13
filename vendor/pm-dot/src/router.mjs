import { applyDotReport } from './dot-dispatch.mjs';
/**
 * Universal Router — minimal Ticket model (host-agnostic).
 *
 * Inspired by dsh-superagent philosophy (Router shields chat; Workers report
 * into Tickets; humans only see aggregated ask-sponsor), but NOT a DSH fork:
 * persistence is plain JSON under .team/, no Harness session binding.
 *
 * Commands (via team CLI): create / list / assign / report / ask-sponsor
 */
import fs from 'node:fs';
import path from 'node:path';
import { assertOneLine, stageForKind } from './writeback.mjs';
import { atomicWriteJson, withStoreLock } from './store-lock.mjs';
import { enqueueCallback } from './inbox.mjs';
import { mergeAtlasNotes, parseAtlasNotes } from './atlas.mjs';
import { parseLedgerFlags, updateLedger } from './handoff-ledger.mjs';
import { recordHostFailure, recordHostSuccess, releaseHalfOpenProbe } from './circuit-breaker.mjs';
import { isQuotaError } from './host-router.mjs';
import { recordTelemetry } from './telemetry.mjs';

export const REPORT_KINDS = Object.freeze([
  'progress',
  'waiting',
  'ready',
  'blocked',
  'failed',
  'dropped',
  'note',
  'done',
]);

/** 文档与看板用的阶段名 → 回写 kind，避免 `--kind canceled` 这类误用直接报错。 */
export const REPORT_KIND_ALIASES = Object.freeze({
  canceled: 'dropped',
  cancelled: 'dropped',
  'for-review': 'ready',
  queued: 'waiting',
  'in-progress': 'progress',
});

const TICKETS_FILE = 'tickets.json';
const ASK_FILE = 'ask-sponsor.json';

function nowIso() {
  return new Date().toISOString();
}

function ticketsPath(td) {
  return path.join(td, TICKETS_FILE);
}

function askPath(td) {
  return path.join(td, ASK_FILE);
}

export function loadTickets(td) {
  const p = ticketsPath(td);
  if (!fs.existsSync(p)) {
    return { version: 1, tickets: [], updatedAt: null };
  }
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function saveTickets(td, store) {
  store.updatedAt = nowIso();
  return atomicWriteJson(ticketsPath(td), store);
}

/** Atomically read-modify-write a single ticket under the `tickets` cross-process lock. */
export function mutateTicket(td, ticketId, mutator) {
  return withStoreLock(td, 'tickets', () => {
    const store = loadTickets(td);
    const t = store.tickets.find((item) => item.id === ticketId);
    if (!t) return null;
    mutator(t, store);
    saveTickets(td, store);
    return t;
  });
}

function loadAskQueue(td) {
  const p = askPath(td);
  if (!fs.existsSync(p)) {
    return { version: 1, pending: [], flushed: [], updatedAt: null };
  }
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function saveAskQueue(td, q) {
  q.updatedAt = nowIso();
  return atomicWriteJson(askPath(td), q);
}

function ticketNum(id) {
  const m = /^T-(\d+)$/.exec(id || '');
  return m ? Number(m[1]) : 0;
}

/** Max T-<n> from legacy desktop-pet board, if present. Missing/invalid → 0. */
function maxLocalBoardTicketNum(td) {
  try {
    const p = path.join(td, 'local', 'board.json');
    if (!fs.existsSync(p)) return 0;
    const board = JSON.parse(fs.readFileSync(p, 'utf8'));
    let max = 0;
    for (const key of Object.keys(board.tasks || {})) {
      max = Math.max(max, ticketNum(key));
    }
    return max;
  } catch {
    return 0;
  }
}

/** Next id = max(tickets, local/board.json tasks) + 1 — avoids colliding with legacy board. */
function nextId(td, store) {
  let max = 0;
  for (const t of store.tickets || []) {
    max = Math.max(max, ticketNum(t.id));
  }
  max = Math.max(max, maxLocalBoardTicketNum(td));
  return `T-${String(max + 1).padStart(3, '0')}`;
}

/**
 * Create a Ticket (authorized work unit).
 * @param {string} td .team dir
 * @param {{ title: string, goal?: string, nodeId?: string, mandate?: string, id?: string }} opts
 */
export function createTicket(td, opts = {}) {
  const title = (opts.title || '').trim();
  if (!title) {
    const err = new Error('ticket create requires --title');
    err.code = 'BAD_TICKET';
    throw err;
  }
  return withStoreLock(td, 'tickets', () => {
    const store = loadTickets(td);
    const id = opts.id || nextId(td, store);
    if (store.tickets.some((t) => t.id === id)) {
      const err = new Error(`ticket already exists: ${id}`);
      err.code = 'TICKET_EXISTS';
      throw err;
    }
    const ticket = {
      id,
      title,
      goal: opts.goal || '',
      ...(opts.readPath ? { readPath: opts.readPath } : {}),
      mandate: opts.mandate || 'sponsor-goal',
      nodeId: opts.nodeId || null,
      status: 'open',
      assignment: null,
      reports: [],
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    store.tickets.push(ticket);
    saveTickets(td, store);
    return ticket;
  });
}

/**
 * List tickets, optional status filter.
 */
export function listTickets(td, { status } = {}) {
  const store = loadTickets(td);
  let tickets = store.tickets;
  if (status) tickets = tickets.filter((t) => t.status === status);
  return { version: store.version, count: tickets.length, tickets };
}

function findTicket(store, ticketId) {
  const t = store.tickets.find((x) => x.id === ticketId);
  if (!t) {
    const err = new Error(`ticket not found: ${ticketId}`);
    err.code = 'TICKET_NOT_FOUND';
    throw err;
  }
  return t;
}

/**
 * Bind Ticket → Worker (Assignment).
 */
export function assignTicket(td, { ticketId, workerId, sessionLabel } = {}) {
  if (!ticketId || !workerId) {
    const err = new Error('assign requires --id and --worker');
    err.code = 'BAD_TICKET';
    throw err;
  }
  return withStoreLock(td, 'tickets', () => {
    const store = loadTickets(td);
    const t = findTicket(store, ticketId);
    t.assignment = {
      workerId,
      sessionLabel: sessionLabel || workerId,
      status: 'running',
      assignedAt: nowIso(),
    };
    t.status = 'assigned';
    t.updatedAt = nowIso();
    saveTickets(td, store);
    return t;
  });
}

const MAX_REPORTS = 8;

/**
 * Worker reports a short card into the Ticket.
 * Logs, diffs, and --attention do not enter the sponsor queue.
 * Sponsor interrupts are only plan-confirm, over-line decisions, and accept gaps.
 */
export function reportTicket(td, {
  dotEvent,
  ticketId,
  kind: rawKind,
  summary,
  attention,
  conclusion,
  gap,
  deliverable,
  stage,
  atlas,
  verified,
  deadEnds,
  nextSteps,
  artifacts,
  sessionId,
  parentSessionId,
} = {}) {
  const parsedAtlas = parseAtlasNotes(atlas);
  const parsedLedger = parseLedgerFlags({ verified, deadEnds, nextSteps, artifacts });
  const kind = REPORT_KIND_ALIASES[rawKind] || rawKind;
  if (!ticketId || !kind) {
    const err = new Error('report requires --id and --kind');
    err.code = 'BAD_TICKET';
    throw err;
  }
  if (!REPORT_KINDS.includes(kind)) {
    const err = new Error(`invalid report kind: ${rawKind}; expect ${REPORT_KINDS.join('|')}（或别名 ${Object.keys(REPORT_KIND_ALIASES).join('|')}）`);
    err.code = 'BAD_TICKET';
    throw err;
  }
  const oneConclusion = assertOneLine(conclusion || summary || '', 'conclusion');
  const oneGap = assertOneLine(gap || attention || '', 'gap');
  const onePath = assertOneLine(deliverable || '', 'deliverable');
  if (attention) assertOneLine(attention, 'attention');
  const oneStage = stageForKind(kind, stage || '');

  const result = withStoreLock(td, 'tickets', () => {
    const store = loadTickets(td);
    const t = findTicket(store, ticketId);
    if (applyDotReport(t, dotEvent, kind)) return { ticket: t, duplicate: true, sponsorInterrupt: false };
    const entry = {
      kind,
      stage: oneStage,
      conclusion: oneConclusion,
      gap: oneGap,
      deliverable: onePath,
      summary: oneConclusion,
      attention: null,
      ...(parsedAtlas.length ? { atlas: parsedAtlas } : {}),
      at: nowIso(),
    };
    t.reports.push(entry);
    if (t.reports.length > MAX_REPORTS) t.reports.splice(0, t.reports.length - MAX_REPORTS);
    if (parsedAtlas.length) t.atlasNotes = mergeAtlasNotes(t.atlasNotes || [], parsedAtlas);
    t.updatedAt = nowIso();

    if (kind === 'ready') t.status = 'ready';
    else if (kind === 'blocked') t.status = 'blocked';
    else if (kind === 'failed') t.status = 'failed';
    else if (kind === 'dropped') t.status = 'ended';
    else if (kind === 'waiting') t.status = 'waiting';
    else if (kind === 'done') t.status = 'done';
    else if (kind === 'progress') t.status = t.assignment ? 'working' : 'open';
    // 'note': append-only addendum — never clobbers the ticket stage.

    saveTickets(td, store);
    return { ticket: t, report: entry, sponsorInterrupt: false };
  });

  if (result.duplicate) return result;
  if (['ready', 'blocked', 'failed', 'done', 'dropped'].includes(kind)) {
    enqueueCallback(td, {
      ticketId: result.ticket.id,
      title: result.ticket.title,
      kind,
      stage: oneStage,
      conclusion: oneConclusion,
      gap: oneGap,
      deliverable: onePath,
      host: result.ticket.assignment?.host || '',
      source: 'worker',
    });
  }

  const assignedHost = result.ticket.assignment?.host || result.ticket.execution?.host || '';
  const hasLedgerPayload = Boolean(
    parsedLedger.verified.length || parsedLedger.deadEnds.length
    || parsedLedger.nextSteps.length || parsedLedger.artifacts.length
    || sessionId || parentSessionId,
  );
  if (hasLedgerPayload || kind === 'blocked' || kind === 'failed') {
    try {
      updateLedger(td, result.ticket.id, {
        ...parsedLedger,
        ...(assignedHost ? { lastHost: assignedHost } : {}),
        ...(result.ticket.execution?.model ? { lastModel: result.ticket.execution.model } : {}),
        ...(sessionId ? { lastSessionId: String(sessionId) } : {}),
        ...(parentSessionId ? { lastParentSessionId: String(parentSessionId) } : {}),
        ...((kind === 'blocked' || kind === 'failed') && (oneGap || oneConclusion)
          ? { failureReason: oneGap || oneConclusion }
          : {}),
      });
    } catch { /* non-fatal */ }
  }
  if (assignedHost) {
    const quotaBlocked = kind === 'blocked' && isQuotaError(`${oneGap} ${oneConclusion}`);
    if (kind === 'ready' || kind === 'done') {
      try { recordHostSuccess(td, assignedHost); } catch { /* non-fatal */ }
    } else if (quotaBlocked) {
      try {
        recordHostFailure(td, assignedHost, { reason: oneGap || oneConclusion || '429/quota' });
        recordTelemetry(td, { event: 'cooldown_open', host: assignedHost, ticketId: result.ticket.id, reason: 'report-quota' });
      } catch { /* non-fatal */ }
    } else if (['failed', 'blocked', 'dropped'].includes(kind)) {
      try { releaseHalfOpenProbe(td, assignedHost, result.ticket.id); } catch { /* non-fatal */ }
    }
  }
  if (kind !== 'note') {
    recordTelemetry(td, { event: 'report', kind, host: assignedHost, ticketId: result.ticket.id });
  }
  return result;
}

/** Send a module back to its Worker without opening a second workflow. */
export function reopenTicket(td, { ticketId, conclusion, gap } = {}) {
  const oneConclusion = assertOneLine(conclusion || '', 'conclusion');
  const oneGap = assertOneLine(gap || '', 'gap');
  return withStoreLock(td, 'tickets', () => {
    const store = loadTickets(td);
    const t = findTicket(store, ticketId);
    t.status = t.assignment ? 'assigned' : 'open';
    t.reports.push({
      kind: 'note',
      stage: 'in-progress',
      conclusion: oneConclusion,
      gap: oneGap,
      deliverable: '',
      summary: oneConclusion || oneGap,
      attention: null,
      at: nowIso(),
    });
    if (t.reports.length > MAX_REPORTS) t.reports.splice(0, t.reports.length - MAX_REPORTS);
    t.updatedAt = nowIso();
    saveTickets(td, store);
    return t;
  });
}

/** Explicit sponsor interrupt. Workers cannot call this via ticket report. */
export function enqueueSponsorAsk(td, {
  ticketId,
  question,
  summary,
  decisionId,
  moduleId,
  interrupt,
} = {}) {
  const one = assertOneLine(question || summary || '', 'question');
  if (!one) return loadAskQueue(td);
  const oneSummary = assertOneLine(summary || one, 'summary');
  return withStoreLock(td, 'ask-sponsor', () => {
    const q = loadAskQueue(td);
    if (decisionId && (q.pending || []).some((p) => p.decisionId === decisionId)) return q;
    q.pending.push({
      ticketId: ticketId || decisionId || 'goal',
      kind: interrupt || 'decision-escalation',
      interrupt: interrupt || 'decision-escalation',
      question: one,
      summary: oneSummary,
      decisionId: decisionId || null,
      moduleId: moduleId || null,
      at: nowIso(),
    });
    saveAskQueue(td, q);
    return q;
  });
}

export function dismissSponsorAsk(td, { decisionId, moduleId } = {}) {
  return withStoreLock(td, 'ask-sponsor', () => {
    const q = loadAskQueue(td);
    q.pending = (q.pending || []).filter((p) => {
      if (decisionId && p.decisionId === decisionId) return false;
      if (moduleId && p.moduleId === moduleId && p.interrupt === 'accept-gap') return false;
      return true;
    });
    saveAskQueue(td, q);
    return q;
  });
}

/**
 * Aggregate pending attentions and (by default) flush them for the sponsor.
 * Router shields chat: Workers never call this; only L1 / Router does.
 *
 * @param {string} td
 * @param {{ flush?: boolean, peek?: boolean }} opts
 *   flush (default true): move pending → flushed and return the batch for human
 *   peek: return pending without flushing
 */
export function askSponsor(td, { flush = true, peek = false } = {}) {
  return withStoreLock(td, 'ask-sponsor', () => {
    const q = loadAskQueue(td);
    const pending = [...q.pending];
    if (peek || !flush) {
      return {
        action: 'peek',
        count: pending.length,
        pending,
        message:
          pending.length === 0
            ? '无待问赞助人事项'
            : `有 ${pending.length} 项待汇总（未 flush）`,
      };
    }

    if (pending.length === 0) {
      return {
        action: 'flush',
        count: 0,
        items: [],
        message: '无待问赞助人事项',
      };
    }

    const batch = {
      flushedAt: nowIso(),
      count: pending.length,
      items: pending,
    };
    q.flushed.push(batch);
    q.pending = [];
    saveAskQueue(td, q);

    const lines = pending.map(
      (p, i) => `${i + 1}. [${p.ticketId}] ${p.question}${p.summary ? ` — ${p.summary}` : ''}`,
    );
    return {
      action: 'flush',
      count: pending.length,
      items: pending,
      batch,
      message: ['【汇总请赞助人批】', ...lines].join('\n'),
    };
  });
}

/**
 * Person-attention queue for status --json / thin pet panel.
 * Ticket attentions + person-facing ticket stages (ready/blocked/waiting).
 */
/**
 * Sponsor queue is only explicit interrupts already stored in ask-sponsor.
 * Ready / blocked / progress tickets stay on the board and do not ping the sponsor.
 */
/**
 * Router 决策公告：追加到 .team/NOTES.md。
 * 不写 BULLETIN.md —— 老版 CLI 整文件重写它，追加会被吞。
 */
export function appendNote(td, { text, by = 'manager' } = {}) {
  const body = String(text || '').trim();
  if (!body) {
    const err = new Error('缺少公告内容：--text "..."');
    err.code = 'NO_TEXT';
    throw err;
  }
  const author = String(by || 'manager').trim() || 'manager';
  const file = path.join(td, 'NOTES.md');
  fs.mkdirSync(td, { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, '# NOTES\n\n', 'utf8');
  const at = nowIso();
  fs.appendFileSync(file, `- ${at} · ${author}：${body}\n`, 'utf8');
  return { ok: true, file, at, by: author, text: body };
}

export function buildTicketPersonQueue(td) {
  const ask = loadAskQueue(td);
  const items = [];
  for (const p of ask.pending || []) {
    items.push({
      kind: p.interrupt || 'ask-sponsor',
      interrupt: p.interrupt || 'decision-escalation',
      id: p.decisionId || p.ticketId,
      ticketId: p.ticketId,
      summary: p.question || p.summary || '',
      question: p.question || '',
      source: 'ticket',
      waitingOn: 'sponsor',
    });
  }
  return items;
}
