/**
 * .team JSON files for the Router. Module status is derived from tickets
 * and decision verdicts — not a second state machine.
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadTickets } from './router.mjs';
import { clipOneLine, digestTicket } from './writeback.mjs';
import { atomicWriteJson, withStoreLock } from './store-lock.mjs';

export const DEFAULT_POLICY = Object.freeze({
  version: 1,
  profile: 'admin-default',
  passLine: 4,
  mustAsk: Object.freeze(['irreversible', 'goal-conflict']),
  acceptanceThreshold: 'all-criteria',
  severity: Object.freeze({
    lease: 1,
    'out-of-scope': 2,
    'add-requirement': 3,
    irreversible: 5,
    'goal-conflict': 5,
  }),
});

const PASS_ALIASES = Object.freeze({
  admin: 4,
  sponsor: 1,
});

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, data) {
  return atomicWriteJson(file, data);
}

export function charterPath(td) {
  return path.join(td, 'charter.json');
}

export function loadCharter(td) {
  const fallback = { confirmed: false, title: '', goal: '', acceptance: [], nonGoals: [] };
  return { ...fallback, ...readJson(charterPath(td), {}) };
}

export function saveCharter(td, charter) {
  return writeJson(charterPath(td), charter);
}

export function loadModules(td) {
  return readJson(path.join(td, 'modules.json'), { version: 1, modules: [] });
}

export function saveModules(td, data) {
  data.version = 1;
  return writeJson(path.join(td, 'modules.json'), data);
}

export function loadGaps(td) {
  return readJson(path.join(td, 'gaps.json'), { version: 1, items: [] });
}

export function saveGaps(td, data) {
  data.version = 1;
  return writeJson(path.join(td, 'gaps.json'), data);
}

export function loadDecisions(td) {
  return readJson(path.join(td, 'decisions.json'), { version: 1, items: [] });
}

export function saveDecisions(td, data) {
  data.version = 1;
  return writeJson(path.join(td, 'decisions.json'), data);
}

export function readPolicy(td) {
  const raw = readJson(path.join(td, 'decision.json'), {});
  const severity = { ...DEFAULT_POLICY.severity, ...(raw.severity || {}) };
  const mustAsk = Array.isArray(raw.mustAsk) ? raw.mustAsk : [...DEFAULT_POLICY.mustAsk];
  return {
    ...DEFAULT_POLICY,
    ...raw,
    mustAsk,
    severity,
    passLine: normalizePassLine(raw.passLine ?? DEFAULT_POLICY.passLine),
    acceptanceThreshold: raw.acceptanceThreshold || DEFAULT_POLICY.acceptanceThreshold,
    profile: raw.profile || DEFAULT_POLICY.profile,
  };
}

export function ensurePolicy(td) {
  const file = path.join(td, 'decision.json');
  if (!fs.existsSync(file)) {
    writeJson(file, {
      version: 1,
      profile: DEFAULT_POLICY.profile,
      passLine: DEFAULT_POLICY.passLine,
      mustAsk: [...DEFAULT_POLICY.mustAsk],
      acceptanceThreshold: DEFAULT_POLICY.acceptanceThreshold,
      severity: { ...DEFAULT_POLICY.severity },
    });
  }
  return readPolicy(td);
}

export function normalizePassLine(value) {
  if (typeof value === 'string' && PASS_ALIASES[value]) return PASS_ALIASES[value];
  const n = Number(value);
  if (!Number.isFinite(n)) {
    const err = new Error('passLine 须为数字，或 admin（4）/ sponsor（1）');
    err.code = 'BAD_DECISION';
    throw err;
  }
  return n;
}

export function moduleIdFromTitle(title) {
  const s = String(title || 'module')
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `m-${s || 'module'}`;
}

export function severityOf(policy, kind) {
  if (policy.severity && Object.prototype.hasOwnProperty.call(policy.severity, kind)) {
    return Number(policy.severity[kind]);
  }
  return Number(policy.passLine);
}

export function mustEscalate(policy, kind) {
  if ((policy.mustAsk || []).includes(kind)) return true;
  return severityOf(policy, kind) >= Number(policy.passLine);
}

function lastAccept(decisions, moduleId) {
  const items = (decisions.items || []).filter((d) => d.type === 'accept' && d.moduleId === moduleId);
  return items.length ? items[items.length - 1] : null;
}

/** Parent finishes only when every remaining child is done. */
export function rollupParent(children) {
  if (!children.length) return 'queued';
  const statuses = children.map((c) => c.status);
  if (statuses.every((s) => s === 'canceled')) return 'canceled';
  const active = statuses.filter((s) => s !== 'canceled');
  if (active.length && active.every((s) => s === 'done')) return 'done';
  if (active.some((s) => s === 'in-progress')) return 'in-progress';
  if (active.some((s) => s === 'for-review') && active.every((s) => s === 'for-review' || s === 'done')) {
    return 'for-review';
  }
  if (active.every((s) => s === 'queued')) return 'queued';
  return 'in-progress';
}

export function deriveModules(td) {
  const stored = loadModules(td);
  const tickets = loadTickets(td).tickets || [];
  const decisions = loadDecisions(td);
  const gaps = loadGaps(td);
  return (stored.modules || []).map((mod) => {
    const ticket = tickets.find((t) => t.id === mod.ticketId) || null;
    const card = ticket ? digestTicket(ticket) : null;
    const accept = lastAccept(decisions, mod.id);
    const openGap = (gaps.items || []).find((g) => g.moduleId === mod.id && g.status === 'open');
    let status = 'queued';
    if (mod.canceled || ticket?.status === 'ended') status = 'canceled';
    else if (accept?.verdict === 'reached' && !openGap) status = 'done';
    else if (accept?.verdict === 'gap' || openGap) status = 'in-progress';
    else if (ticket && (ticket.status === 'ready' || ticket.status === 'done')) status = 'for-review';
    else if (ticket && ['assigned', 'working', 'waiting', 'blocked', 'failed'].includes(ticket.status)) {
      status = 'in-progress';
    }
    const gap = status === 'in-progress'
      ? clipOneLine(accept?.verdict === 'gap' ? (accept.gap || openGap?.note || card?.gap) : (openGap?.note || ''))
      : '';
    const conclusion = clipOneLine(accept?.conclusion || card?.conclusion || '');
    return {
      id: mod.id,
      parentId: 'goal',
      title: mod.title,
      deliverable: mod.deliverable || '',
      deps: mod.deps || [],
      status,
      ticketId: mod.ticketId || null,
      branch: mod.branch || '',
      conclusion,
      gap,
    };
  });
}

export function buildWritebacks(td) {
  const tickets = loadTickets(td).tickets || [];
  const decisions = loadDecisions(td).items || [];
  return tickets.map((ticket) => {
    const card = digestTicket(ticket);
    const accepts = decisions.filter((d) => d.type === 'accept' && d.ticketId === ticket.id);
    const last = accepts.length ? accepts[accepts.length - 1] : null;
    if (last?.verdict === 'reached') {
      card.stage = 'done';
      card.conclusion = clipOneLine(last.conclusion || card.conclusion);
      card.gap = '';
      if (last.deliverable) card.deliverable = clipOneLine(last.deliverable);
    } else if (last?.verdict === 'gap') {
      card.stage = 'in-progress';
      card.conclusion = clipOneLine(last.conclusion || card.conclusion);
      card.gap = clipOneLine(last.gap || card.gap);
    }
    return card;
  });
}

export function latestFeasibility(td) {
  const items = loadDecisions(td).items || [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (items[i].type === 'feasibility') return items[i];
  }
  return null;
}

/** Sponsor interrupt 1: the plan is ready and still unconfirmed. */
export function planNeedsConfirm(td) {
  const charter = loadCharter(td);
  if (charter.confirmed) return false;
  const modules = (loadModules(td).modules || []).filter((m) => !m.canceled);
  if (!modules.length) return false;
  const feas = latestFeasibility(td);
  return !!feas && (feas.verdict === 'do' || feas.verdict === 'narrow');
}

export function nextDecisionId(td) {
  const n = (loadDecisions(td).items || []).length + 1;
  return `D-${String(n).padStart(3, '0')}`;
}

export function appendDecision(td, item) {
  return withStoreLock(td, 'decisions', () => {
    const data = loadDecisions(td);
    if (!item.id) item.id = `D-${String((data.items || []).length + 1).padStart(3, '0')}`;
    data.items.push(item);
    saveDecisions(td, data);
    return item;
  });
}
