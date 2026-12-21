'use strict';
/**
 * Detect handoff files written outside the pet's own runHandoff job
 * (e.g. schlenk adapters/aipet/handoff.mjs --live → ~/.handoff/latest.txt).
 *
 * Boundary: announce + copy takeover + write return receipt (HANDOFF-RETURN / RETURNED.md).
 * Do NOT write engagements.json / board / ticket state — pm consumes the receipt.
 * Progress truth stays in Schlenk (`team status --json`).
 *
 * Announce only sponsor moments, from the ai-pet-handoff marker kind:
 *   sponsor-gate — confirm a plan, or answer ask-sponsor
 *   deliverable-ready — only an outstanding, explicit personal request
 *   returned — record a receipt silently (legacy kind "return" counts)
 * Heartbeats with no kind, and any other kind, stay quiet.
 * The same engage + kind is announced once.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('node:crypto');
const pmPrompts = require('./pm-prompts');

const LATEST = path.join(os.homedir(), '.handoff', 'latest.txt');
const CACHE = path.join(os.homedir(), '.handoff', 'cache');
const GAP_REVIEW_MS = 120000;

/**
 * @param {{ file?: string, at?: number } | null} latest
 * @param {{ lastAt: number, busy: boolean, selfWriteUntil?: number, now?: number }} state
 */
function shouldAnnounce(latest, state) {
  if (!latest || !latest.file || !latest.at) return false;
  if (state.busy) return false;
  if (latest.at <= (state.lastAt || 0)) return false;
  const now = state.now != null ? state.now : Date.now();
  if (state.selfWriteUntil && now < state.selfWriteUntil) return false;
  return true;
}

function sanitize(name) {
  return String(name || 'engage')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .slice(0, 60);
}

// Accept only the explicitly bound manager host and identity, never the worker's host.
function managerTargetOf(value) {
  if (value?.host !== 'codex' || typeof value.sessionId !== 'string'
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.sessionId)) return null;
  return { host: 'codex', sessionId: value.sessionId.toLowerCase() };
}

/** Guess sponsor repo from briefPath (`…/.team/engagements/E-xxx/BRIEF.md`). */
function repoRootFromBrief(briefPath) {
  if (!briefPath) return '';
  const abs = path.resolve(String(briefPath).replace(/\//g, path.sep));
  const parts = abs.split(path.sep);
  const idx = parts.lastIndexOf('.team');
  if (idx > 0) return parts.slice(0, idx).join(path.sep);
  return '';
}

/**
 * Read host / engageId / takeover from HANDOFF meta written by Schlenk.
 * Falls back to blockquote `host=` then 'cursor' for legacy files.
 */
function metaFromHandoff(file) {
  const empty = { host: '', engageId: '', briefPath: '', takeover: '', kind: '', returned: false, module: '', gate: '', ask: '', gap: '', ticketId: '', repo: '' };
  if (!file) return empty;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(24576);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const head = buf.toString('utf8', 0, n);
      const m = /<!--\s*ai-pet-handoff:(.+?)\s*-->/.exec(head);
      if (m) {
        const j = JSON.parse(m[1]);
        return {
          host: String(j.host || '').trim(),
          engageId: String(j.engageId || '').trim(),
          briefPath: String(j.briefPath || '').trim(),
          takeover: String(j.takeover || '').trim(),
          kind: String(j.kind || '').trim(),
          returned: !!j.returned,
          module: String(j.module || j.moduleName || '').trim(),
          gate: String(j.gate || '').trim(),
          ask: String(j.ask || j.action || '').trim(),
          gap: String(j.gap || '').trim(),
          ticketId: String(j.ticketId || '').trim(),
          repo: String(j.repo || j.repoRoot || '').trim(),
          managerTarget: managerTargetOf(j.managerTarget),
          needsHuman: j.needsHuman === true,
          interrupt: String(j.interrupt || '').trim(),
          decisionId: String(j.decisionId || '').trim(),
          revision: String(j.decisionId || j.head || j.revision || '').trim(),
          waitingOn: String(j.waitingOn || '').trim(),
          status: String(j.status || '').trim(),
          acceptedAt: j.acceptedAt,
          resolvedAt: j.resolvedAt,
        };
      }
      const hq = />.*\bhost=([^\s·]+)/i.exec(head);
      if (hq) return { ...empty, host: hq[1].trim() };
    } finally {
      fs.closeSync(fd);
    }
  } catch (_) {
    /* legacy / unreadable */
  }
  return empty;
}

/**
 * Write return receipt only (IPC + optional repo RETURNED.md).
 * Never mutates engagements.json — Schlenk consumes the marker.
 *
 * @param {{ engageId: string, repoRoot?: string, host?: string }} opts
 * @returns {{ handoffFile: string, latestPath: string, returnedMarker: string|null, engageId: string, nextSteps: string[] }}
 */
function writeReturnReceipt({ engageId, repoRoot = '', host = '', home = '' } = {}) {
  const id = String(engageId || '').trim();
  if (!id) throw new Error('writeReturnReceipt: engageId required');
  const base = home ? path.resolve(home) : os.homedir();
  const cache = path.join(base, '.handoff', 'cache');
  const latest = path.join(base, '.handoff', 'latest.txt');
  fs.mkdirSync(cache, { recursive: true });
  fs.mkdirSync(path.dirname(latest), { recursive: true });
  const sid = sanitize(id);
  const target = path.join(cache, `HANDOFF-RETURN-${sid}.md`);
  const next = [`team engage deliver --id ${id}`, `team engage in --id ${id}`];
  const root = repoRoot && path.isAbsolute(repoRoot) ? repoRoot : '';
  const meta = {
    host: host || '',
    engageId: id,
    kind: 'return',
    returned: true,
    source: 'ai-pet',
  };
  const body = [
    `# HANDOFF — return ${id}`,
    '',
    `<!-- ai-pet-handoff:${JSON.stringify(meta)} -->`,
    root ? `<!-- ai-pet-project:${JSON.stringify({ root })} -->` : '',
    '',
    `> ai-pet engage return · id=${id} · **已交回**`,
    '',
    '外包切片已交回（桌宠写回执）。发包方控制面将消费 `.team/engagements/<id>/RETURNED.md`，或执行：',
    '',
    '```',
    ...next,
    '```',
    '',
  ]
    .filter((line, i, arr) => !(line === '' && arr[i - 1] === ''))
    .join('\n');
  fs.writeFileSync(target, body, 'utf8');
  fs.appendFileSync(latest, `${target}${os.EOL}`, 'utf8');

  let returnedMarker = null;
  if (root) {
    const dir = path.join(root, '.team', 'engagements', sid);
    fs.mkdirSync(dir, { recursive: true });
    returnedMarker = path.join(dir, 'RETURNED.md');
    fs.writeFileSync(
      returnedMarker,
      [
        `# 已交回 · ${id}`,
        '',
        `at: ${new Date().toISOString()}`,
        'source: ai-pet',
        '',
        '下一步：',
        '',
        '```',
        ...next,
        '```',
        '',
      ].join('\n'),
      'utf8',
    );
  }
  return {
    handoffFile: target,
    latestPath: latest,
    returnedMarker,
    engageId: id,
    nextSteps: next,
  };
}

function shownHandoffText(goal, meta, isReturn) {
  const text = String(goal || '').replace(/\s*→\s*[A-Za-z][\w.-]*\s*$/u, '').replace(/^return\s+/i, '').trim();
  if (!isReturn) return text;
  const id = meta && String(meta.engageId || '').trim();
  return id ? `${id} 已交回` : (text ? `${text} 已交回` : '已交回');
}

/** sponsor-gate | deliverable-ready | returned, or '' when this file is not a sponsor moment. */
function sponsorKind(meta, file) {
  const kind = String(meta && meta.kind || '').trim();
  if (kind === 'returned' || kind === 'return' || (meta && meta.returned)) return 'returned';
  if (kind === 'sponsor-gate' || kind === 'deliverable-ready') return kind;
  if (!kind && /RETURN/i.test(path.basename(file || ''))) return 'returned';
  return '';
}

/**
 * Bubble / toast copy: one Chinese title, the concrete item, and where to act.
 * The actual parsing of PM bullets lives in pm-prompts.js so the same wording
 * serves the pet bubble, the toast, and the inbox row.
 */
function sponsorPresentation(meta, goal, kind, file = '', repoRoot = '', lines) {
  const prompt = pmPrompts.sponsorPrompt({ file, meta, kind, repoRoot, lines });
  return {
    module: prompt.module,
    title: prompt.title,
    heading: prompt.heading,
    detail: prompt.detail,
    target: kind === 'returned' ? '已交回' : prompt.target,
    action: prompt.action,
    where: prompt.where,
    reply: prompt.reply,
    canOpenPanel: prompt.canOpenPanel,
    items: prompt.items,
    gap: prompt.gap,
    managerTarget: prompt.canOpenPanel ? meta.managerTarget : null,
  };
}

function viewFromLatest(latest, goalOf, opts = {}) {
  const goal = (typeof goalOf === 'function' ? goalOf(latest.file) : '') || path.basename(latest.file, '.md');
  const meta = metaFromHandoff(latest.file);
  const kind = sponsorKind(meta, latest.file);
  const isReturn = kind === 'returned';
  const repoRoot = (kind && meta.repo) || opts.repoRoot
    || repoRootFromBrief(meta.briefPath) || meta.repo || '';
  const presented = kind ? sponsorPresentation(meta, goal, kind, latest.file, repoRoot, opts.lines) : null;
  const sourceTicket = meta.ticketId || (presented?.items.length === 1 ? presented.items[0].ticketId : '');
  const acceptance = kind === 'deliverable-ready' || presented?.canOpenPanel ? {
    root: repoRoot,
    managerTarget: meta.managerTarget || null,
    ticketId: /^T-\d+$/i.test(sourceTicket || '') ? sourceTicket.toUpperCase() : '',
  } : null;
  return {
    id: `ext-${latest.at}`,
    target: presented ? presented.target : '外部交接',
    heading: presented ? presented.heading : '收到交接文件',
    detail: presented ? presented.detail : shownHandoffText(goal, meta, false),
    project: '',
    step: 4,
    steps: ['ok', 'ok', 'ok', 'ok'],
    done: true,
    cancelled: false,
    failed: false,
    manualSource: false,
    // sponsor 时刻只是通知，复制接手提示词对它没有意义；普通外部交接仍可复制
    canCopy: !kind,
    progress: undefined,
    autoCloseMs: 20000,
    external: true,
    file: latest.file,
    host: meta.host,
    engageId: meta.engageId || '',
    returned: isReturn,
    canMarkReturned: !isReturn && !!meta.engageId,
    repoRoot,
    sponsorKind: kind,
    acceptance,
    module: presented ? presented.module : '',
    action: presented ? presented.action : '',
    where: presented ? presented.where : '',
    reply: presented ? presented.reply : '',
    canOpenPanel: !!(presented && presented.canOpenPanel && repoRoot),
    items: presented ? presented.items : [],
    gap: presented ? presented.gap : '',
  };
}

/**
 * 交回回执视图：纯回执，不再提供复制接手提示词（canCopy=false），
 * 侧边因无可点动作而不露，点气泡即收起。
 *
 * @param {{ job?: object, receipt?: object, repoRoot?: string }} opts
 */
function returnedView({ job = {}, receipt = {}, repoRoot = '' } = {}) {
  return {
    id: job.id,
    target: '已交回',
    heading: '已写交回回执',
    detail: receipt.returnedMarker
      ? `${job.engageId} 已交回，PM 会收到交回回执。`
      : `${job.engageId} 已交回；没找到项目目录，请在 PM 会话补一条交回说明。`,
    project: job.project || '',
    step: 4,
    steps: ['ok', 'ok', 'ok', 'ok'],
    done: true,
    cancelled: false,
    failed: false,
    manualSource: false,
    canCopy: false,
    autoCloseMs: 12000,
    external: true,
    file: receipt.handoffFile,
    host: job.host || '',
    engageId: job.engageId,
    returned: true,
    canMarkReturned: false,
    repoRoot,
  };
}

function notificationFromLatest(latest, goalOf, opts = {}) {
  const goal = (typeof goalOf === 'function' ? goalOf(latest.file) : '') || path.basename(latest.file, '.md');
  const meta = metaFromHandoff(latest.file);
  const kind = sponsorKind(meta, latest.file);
  if (!kind) {
    return {
      title: '收到 AI 交接',
      body: shownHandoffText(goal, meta, false),
      file: latest.file,
      host: meta.host,
    };
  }
  const repoRoot = meta.repo || repoRootFromBrief(meta.briefPath) || '';
  const presented = sponsorPresentation(meta, goal, kind, latest.file, repoRoot, opts.lines);
  const copy = pmPrompts.notificationCopy({
    ...presented,
    kind,
  });
  return {
    title: copy.title,
    body: copy.body,
    file: latest.file,
    host: meta.host,
    module: presented.module,
    sponsorKind: kind,
  };
}

/** Sponsor moment for this file, or '' when it should stay quiet. */
function phaseOf(meta, file) {
  return sponsorKind(meta, file);
}

/** 内容指纹：PM 每次写新文件名，但同一事项重复写时不该再弹。 */
function contentFingerprint(file) {
  try {
    const body = fs.readFileSync(file, 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return crypto.createHash('sha1').update(body).digest('hex').slice(0, 16);
  } catch {
    return '';
  }
}

/**
 * Stable key: same engage + kind. Sponsor moments without an engage id
 * (PM sponsor-gate / deliverable-ready) key by kind + body content, so a new
 * file with the same item is silent, while a genuinely new item still announces.
 */
function dedupeKey(meta, file, kind, lines) {
  const id = meta && String(meta.engageId || '').trim();
  const k = kind != null && String(kind) !== '' ? String(kind) : sponsorKind(meta, file);
  const root = meta?.repo || repoRootFromBrief(meta?.briefPath);
  const project = root ? path.normalize(root) : '';
  const scoped = process.platform === 'win32' ? project.toLowerCase() : project;
  if (k === 'deliverable-ready' && file) {
    const fp = lines?.[0] ? crypto.createHash('sha1').update(lines.join('\n')).digest('hex').slice(0, 16)
      : contentFingerprint(file);
    if (fp) {
      if (id && !root && !meta?.managerTarget) return `engage:${id}:${k}`;
      return JSON.stringify(['acceptance', scoped, id, meta?.managerTarget?.sessionId || '', meta?.ticketId || '', meta?.revision || '', fp]);
    }
  }
  if (id && !scoped) return k ? `engage:${id}:${k}` : `engage:${id}`;
  if (k === 'sponsor-gate' && file) {
    const fp = contentFingerprint(file);
    if (fp) return JSON.stringify([k, scoped, id, meta?.managerTarget?.sessionId || '', meta?.ticketId || '', meta?.revision || '', meta?.gate || '', meta?.ask || '', fp]);
  }
  let base = '';
  if (file) {
    try {
      base = `file:${path.resolve(String(file)).toLowerCase()}`;
    } catch (_) {
      base = `file:${String(file).toLowerCase()}`;
    }
  }
  if (!base) return '';
  return k ? `${base}:${k}` : base;
}

/**
 * Decide how loud to announce a latest.txt bump.
 * inbox = toast + 收件箱 + 气泡，仅待本人处理的事项
 * silent = 已提醒过，或只需保留交回回执
 * skip = 无 kind 的进度心跳，以及其它 kind
 *
 * @param {{ file?: string, at?: number } | null} latest
 * @param {Record<string, { phase: string, file: string, at?: number }>} memory
 */
function decideAnnounce(latest, memory = {}, now = Date.now()) {
  if (!latest || !latest.file) return { channel: 'skip', phase: '', key: '', reason: 'no-file' };
  const meta = metaFromHandoff(latest.file);
  const phase = sponsorKind(meta, latest.file);
  const lines = phase === 'deliverable-ready'
    ? pmPrompts.personalDelivery(latest.file, meta, meta.repo || repoRootFromBrief(meta.briefPath)) : undefined;
  let key = dedupeKey(meta, latest.file, phase, lines);
  if (!phase) return { channel: 'skip', phase: '', key, reason: 'no-kind' };
  if (phase === 'returned') return { channel: 'silent', phase, key, reason: 'receipt' };
  if (lines?.length === 0 || meta.resolvedAt || meta.acceptedAt
    || ['done', 'ended', 'closed', 'resolved', 'accepted', 'cancelled', 'canceled'].includes(meta.status)
    || (meta.waitingOn && meta.waitingOn !== 'sponsor')) {
    return { channel: 'skip', phase, key, reason: 'history' };
  }
  if (phase === 'sponsor-gate') {
    const gap = automaticGap(latest, meta);
    if (gap) {
      key = dedupeKey({ ...meta, revision: gap.id }, latest.file, phase);
      if (memory[key]) return { channel: 'silent', phase, key, reason: 'deduped' };
      if (gapResolved(gap)) return { channel: 'skip', phase, key, reason: 'resolved-gap' };
      const dueAt = Math.min(gap.at, now) + GAP_REVIEW_MS;
      return { channel: now < dueAt ? 'defer' : 'inbox', phase, key, reason: 'accept-gap', gap, dueAt };
    }
  }
  const prev = key ? memory[key] : null;
  if (prev) return { channel: 'silent', phase, key, reason: 'deduped' };
  return { channel: 'inbox', phase, key, reason: phase, lines };
}

// Cache only the fields used by the review. Recheck file identity, including
// atomic replacements, before consulting a previous snapshot.
const gapFiles = new Map();
function gapRows(root, name) {
  const file = path.join(root, '.team', name + '.json');
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 16 * 1024 * 1024) return [];
    const stamp = [st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
    const cached = gapFiles.get(file);
    if (cached?.stamp === stamp) return cached.rows;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rows = name === 'tickets'
      ? data.tickets.map(({ id, status, needsHuman, waitingOn }) => ({ id, status, needsHuman, waitingOn }))
      : data.items.filter(d => d?.type === 'accept').map(({ id, at, ticketId, verdict, gap, moduleId, needsHuman, waitingOn }) =>
        ({ id, at: Date.parse(at), ticketId, verdict, gap, moduleId, needsHuman, waitingOn }));
    if (gapFiles.size >= 24) gapFiles.delete(gapFiles.keys().next().value);
    gapFiles.set(file, { stamp, rows });
    return rows;
  } catch { return []; }
}

// Schlenk's auto-generated accept-gap is the only gate to which the grace
// period applies. A mixed message, missing evidence or explicit ask stays loud.
function automaticGap(latest, meta = metaFromHandoff(latest.file)) {
  if (meta.kind !== 'sponsor-gate' || meta.needsHuman || meta.waitingOn || meta.ask
    || (meta.gate && meta.gate !== 'accept-gap') || (meta.interrupt && meta.interrupt !== 'accept-gap')
    || !path.isAbsolute(meta.repo) || !/^T-\d+$/.test(meta.ticketId)) return null;
  let question, written;
  try {
    const stat = fs.statSync(latest.file);
    if (stat.size > 24576) return null;
    written = Math.min(stat.mtimeMs, latest.at || Infinity);
    const body = fs.readFileSync(latest.file, 'utf8').replace(/<!--\s*ai-pet-handoff:.*?-->/, '')
      .replace(/^# HANDOFF — sponsor-gate\s*$/m, '').trim();
    question = /^[-*]\s+(accept-gap:\s*验收未达预期：[^\r\n]+)$/.exec(body)?.[1];
    if (!question || /请(?:你|您|确认|人工|本人)|需要(?:你|您|人工|本人)|赞助人|手动确认|紧急/.test(question)) return null;
  } catch { return null; }
  const root = path.normalize(meta.repo);
  const ticketId = meta.ticketId;
  const row = gapRows(root, 'decisions').findLast(d => d.ticketId === ticketId && d.verdict === 'gap'
    && (meta.decisionId ? d.id === meta.decisionId : d.at <= written)
    && d.gap && 'accept-gap: ' + ('验收未达预期：' + d.gap).slice(0, 200) === question);
  if (!row?.id || !Number.isFinite(row.at) || row.needsHuman || row.waitingOn) return null;
  const ticket = gapRows(root, 'tickets').find(t => t.id === ticketId);
  if (ticket?.needsHuman || ticket?.waitingOn === 'sponsor') return null;
  return { root, ticketId, id: row.id, at: row.at, moduleId: row.moduleId };
}

function gapResolved(gap) {
  if (!gap?.root || !gap.ticketId || !gap.id) return false;
  const all = gapRows(gap.root, 'decisions');
  const index = all.findIndex(d => d.id === gap.id && d.ticketId === gap.ticketId && d.verdict === 'gap');
  if (index >= 0 && all.slice(index + 1).some(d => d.ticketId === gap.ticketId && d.verdict === 'reached'
    && d.at >= gap.at && (!gap.moduleId || !d.moduleId || gap.moduleId === d.moduleId))) return true;
  const ticket = gapRows(gap.root, 'tickets').find(t => t.id === gap.ticketId);
  return ticket?.status === 'done';
}

// latest.txt is append-only under Schlenk. Read new paths together so two
// projects completing in one poll cannot replace each other's gates.
function sponsorChanges(cursor, marker = LATEST) {
  let fd;
  try {
    const stat = fs.statSync(marker);
    const next = { size: stat.size, at: stat.mtimeMs, ino: stat.ino };
    if (!cursor) return { cursor: next, events: [] };
    if (cursor.at === next.at && cursor.size === next.size && cursor.ino === next.ino) return { cursor, events: [] };
    const offset = cursor.ino === next.ino && cursor.size < next.size ? cursor.size : 0;
    fd = fs.openSync(marker, 'r');
    const buf = Buffer.alloc(next.size - offset);
    const bytes = fs.readSync(fd, buf, 0, buf.length, offset);
    if (bytes !== buf.length) return { cursor, events: [] };
    const files = new Set(buf.toString('utf8').split(/\r?\n/).map(s => s.trim().replace(/^"|"$/g, '')));
    const events = [];
    for (const file of files) {
      if (!path.isAbsolute(file) || !/^HANDOFF-SPONSOR-.*-sponsor-gate-\d+\.md$/i.test(path.basename(file))) continue;
      try {
        if (fs.statSync(file).isFile()) events.push({ file, at: next.at });
      } catch { /* moved or removed */ }
    }
    return { cursor: next, events };
  } catch { return { cursor, events: [] }; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function dismissResolvedGaps(notifications) {
  let changed = false;
  for (const n of notifications || []) {
    if (n?.read || n?.kind !== 'handoff-external' || n.phase !== 'sponsor-gate' || !n.file) continue;
    const gap = n.acceptanceGap || automaticGap({ file: n.file, at: n.ts });
    if (gap && gapResolved(gap)) {
      n.read = true;
      changed = true;
    }
  }
  return changed;
}

// Preserve old rows and explicit approvals. Only dismiss auto-receipts or
// verifiable internal deliveries. Seed dedupe across restarts from the inbox.
function restoreInbox(notifications, memory) {
  let changed = dismissResolvedGaps(notifications);
  for (const n of notifications || []) {
    if (n?.kind !== 'handoff-external') continue;
    const seen = { phase: n.phase, file: n.file, at: n.ts };
    if (n.engageKey) memory[n.engageKey] = seen;
    // v2.0.48 used unscoped gate keys. Reconstruct their project and target
    // from available markers, never from a title or a guessed project.
    const oldKey = String(n.engageKey || '').startsWith('sponsor:') || !n.engageKey
      || (n.phase === 'deliverable-ready' && !n.personalNotice);
    const decision = n.file && (oldKey || (n.phase === 'sponsor-gate' && !n.acceptanceGap)
      || (!n.read && n.phase === 'deliverable-ready'))
      ? decideAnnounce({ file: n.file, at: n.ts }) : null;
    if ((oldKey && decision?.channel === 'inbox') || decision?.gap) memory[decision.key] = seen;
    if (n.read) continue;
    if (n.phase === 'returned' || decision?.phase === 'returned' || decision?.reason === 'history') {
      n.read = true;
      changed = true;
    }
  }
  return changed;
}

function rememberAnnounce(memory, decision, latest) {
  const next = memory && typeof memory === 'object' ? { ...memory } : {};
  if (!decision || !decision.key || ['skip', 'defer'].includes(decision.channel) || !latest || !latest.file) return next;
  next[decision.key] = { phase: decision.phase, file: latest.file, at: latest.at };
  return next;
}

/**
 * One inbox row per engageKey: merge in place (newest on top).
 * @returns {{ list: object[], notification: object, merged: boolean }}
 */
function upsertHandoffNotification(notifications, draft) {
  const list = Array.isArray(notifications) ? notifications.slice() : [];
  const key = draft && draft.engageKey ? String(draft.engageKey) : '';
  const idx = key
    ? list.findIndex((n) => n && n.kind === 'handoff-external' && n.engageKey === key)
    : -1;
  if (idx >= 0) {
    const prev = list[idx];
    const notification = {
      ...prev,
      ...draft,
      id: prev.id,
      kind: 'handoff-external',
      engageKey: key,
      ts: Date.now(),
      read: false,
    };
    list.splice(idx, 1);
    list.unshift(notification);
    return { list: list.slice(0, 300), notification, merged: true };
  }
  const notification = {
    ...draft,
    id: (draft && draft.id) || `ext-h-${Date.now()}`,
    kind: 'handoff-external',
    ts: Date.now(),
    read: false,
  };
  list.unshift(notification);
  return { list: list.slice(0, 300), notification, merged: false };
}

function inboxKeyOf(n) {
  if (!n || n.kind !== 'handoff-external') return '';
  if (n.engageKey) return String(n.engageKey);
  if (n.engageId) return `engage:${n.engageId}`;
  if (n.file) {
    try {
      return `file:${path.resolve(String(n.file)).toLowerCase()}`;
    } catch (_) {
      return `file:${String(n.file).toLowerCase()}`;
    }
  }
  return `legacy:${n.title || ''}|${n.body || ''}`;
}

/**
 * Collapse historical outsource spam; never touch non-handoff-external rows.
 * Keeps newest row per engage/file key (list is newest-first).
 * @returns {{ list: object[], removed: number, kept: number }}
 */
function pruneHandoffInbox(notifications) {
  const list = Array.isArray(notifications) ? notifications : [];
  const keep = [];
  const seen = new Set();
  let removed = 0;
  let kept = 0;
  for (const n of list) {
    if (!n || n.kind !== 'handoff-external') {
      keep.push(n);
      continue;
    }
    const key = inboxKeyOf(n);
    if (seen.has(key)) {
      removed += 1;
      continue;
    }
    seen.add(key);
    kept += 1;
    keep.push(n.engageKey ? n : { ...n, engageKey: key });
  }
  return { list: keep, removed, kept };
}

function markedProjectRoot(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(16384);
    const n = fs.readSync(fd, b, 0, b.length, 0);
    const match = /<!-- ai-pet-project:(.+?) -->/.exec(b.toString('utf8', 0, n));
    const root = match && JSON.parse(match[1]).root;
    return typeof root === 'string' ? root : '';
  } catch (_) { return ''; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function underTmp(p) {
  if (!p) return false;
  const tmp = path.resolve(os.tmpdir()).toLowerCase();
  const abs = path.resolve(String(p)).toLowerCase();
  return abs === tmp || abs.startsWith(tmp + path.sep);
}
/** 测试写进系统临时目录的交接文件，不当成用户真的收到了某个工具。文件自己在临时目录里也算，不要求认得出工作区。 */
function isScratchHandoff(file, workspaceOf) {
  if (!file) return false;
  if (underTmp(file) || underTmp(markedProjectRoot(file))) return true;
  if (typeof workspaceOf !== 'function') return false;
  let root = '';
  try { root = workspaceOf(file) || ''; } catch (_) { return false; }
  return underTmp(root);
}

/** Tool id for takeoverPrompt — prefer HANDOFF meta host over hard-coded cursor. */
function toolForExternalHandoff(file, fallback = 'cursor') {
  const meta = metaFromHandoff(file);
  return meta.host || fallback;
}

module.exports = {
  shouldAnnounce,
  viewFromLatest,
  returnedView,
  notificationFromLatest,
  metaFromHandoff,
  toolForExternalHandoff,
  isScratchHandoff,
  writeReturnReceipt,
  repoRootFromBrief,
  phaseOf,
  sponsorKind,
  sponsorPresentation,
  contentFingerprint,
  dedupeKey,
  decideAnnounce,
  gapResolved,
  dismissResolvedGaps,
  sponsorChanges,
  rememberAnnounce,
  restoreInbox,
  upsertHandoffNotification,
  pruneHandoffInbox,
  inboxKeyOf,
  LATEST,
  CACHE,
};
