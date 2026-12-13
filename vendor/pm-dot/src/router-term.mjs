/**
 * Router term (任期) is context bulk, not calendar time.
 *
 * This repo has no host token-counter API. The Router counts reports
 * still stored in `.team/tickets.json`, or runs `team router handoff`
 * when it would otherwise paste `team status --json`.
 *
 * The command does not call a summarizer. It writes two files from
 * the charter, one-line cards for tickets that are not done, and the
 * sponsor-handoff seq:
 *   - `.team/router-remainder.md` — kept after an in-session history drop
 *   - `.team/dsh-open/router-next.md` — first message of the next Router
 *
 * Codex spawn_agent defaults to copying the parent. Zcode fork copies
 * the parent. Those hosts hand the successor pack to a new Router and
 * the old Router stops. Cursor, DSH, and Claude can drop history in
 * the same session and keep the remainder.
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadTickets } from './router.mjs';
import { buildWritebacks } from './pm-files.mjs';
import { materializeSessionPacks } from './spawn-hosts.mjs';
import { loadCodex } from './codex-models.mjs';
import { loadZcode, successorRouterLine } from './zcode-models.mjs';
import {
  CODEX_DELIVERY_NOTE,
  DO_NOT_FORK_TRANSCRIPT,
  DO_NOT_READ_SKILL,
  ZCODE_DELIVERY_NOTE,
} from './exclusive-pack.mjs';

/** Kept reports across tickets. Each ticket already trims to 8; 24 is three full tickets. */
export const ROUTER_TERM_MAX_REPORTS = 24;

/** Hosts that can drop history in the same session. */
export const HISTORY_DROP_HOSTS = Object.freeze(['cursor', 'dsh', 'claude']);

export const REMAINDER_REL = '.team/router-remainder.md';
export const SUCCESSOR_REL = '.team/dsh-open/router-next.md';
export const SUCCESSOR_ID = 'router-next';

export const STOP_QUOTING =
  '不要再引用 status JSON、比这些卡更早的 report、以及 Worker 聊天。';

export const NO_SUMMARIZER = '不调用摘要模型。';

export function hostCanDropHistory(host) {
  return HISTORY_DROP_HOSTS.includes(String(host || '').toLowerCase());
}

export function countKeptReports(td) {
  const tickets = loadTickets(td).tickets || [];
  let n = 0;
  for (const ticket of tickets) {
    if (Array.isArray(ticket.reports)) n += ticket.reports.length;
  }
  return n;
}

/** One-line cards whose writeback stage is still open. Done and canceled stay out. */
export function openTicketCards(td) {
  return buildWritebacks(td)
    .filter((card) => card.stage !== 'done' && card.stage !== 'canceled')
    .sort((a, b) => String(a.ticketId).localeCompare(String(b.ticketId)));
}

function readCharterText(td) {
  const file = path.join(td, 'CHARTER.md');
  if (!fs.existsSync(file)) return '（无 .team/CHARTER.md）';
  return fs.readFileSync(file, 'utf8').replace(/\s+$/, '');
}

function sponsorPointer(td) {
  const cursorPath = '.team/sponsor-handoff.json';
  const file = path.join(td, 'sponsor-handoff.json');
  let seq = 0;
  if (fs.existsSync(file)) {
    const cursor = JSON.parse(fs.readFileSync(file, 'utf8'));
    seq = Number(cursor.seq) || 0;
  }
  const handoffDir = path.join(td, 'handoff');
  let sponsorFile = '';
  if (fs.existsSync(handoffDir)) {
    const names = fs.readdirSync(handoffDir).filter((name) => /^SPONSOR-.*\.md$/.test(name));
    let best = '';
    let bestSeq = -1;
    for (const name of names) {
      const match = /-(\d+)\.md$/.exec(name);
      const n = match ? Number(match[1]) : -1;
      if (n >= bestSeq) {
        bestSeq = n;
        best = name;
      }
    }
    if (best) sponsorFile = `.team/handoff/${best}`;
  }
  return { seq, cursorPath, sponsorFile };
}

function formatCard(card) {
  const parts = [card.ticketId, card.stage];
  if (card.conclusion) parts.push(card.conclusion);
  if (card.gap) parts.push(`缺口:${card.gap}`);
  if (card.deliverable) parts.push(card.deliverable);
  return parts.join(' ');
}

export function formatRouterTermBody({ charter, cards, sponsor }) {
  const cardLines = cards.length
    ? cards.map((card) => `- ${formatCard(card)}`)
    : ['- （没有未完成的 Ticket）'];
  const sponsorLine = sponsor.sponsorFile
    ? `赞助人文件：${sponsor.sponsorFile}`
    : '赞助人文件：（尚无）';
  return [
    '## 章程',
    '',
    charter,
    '',
    '## 未完成 Ticket',
    '',
    ...cardLines,
    '',
    '## 赞助人交接',
    '',
    `seq: ${sponsor.seq}`,
    `游标：${sponsor.cursorPath}`,
    sponsorLine,
  ].join('\n');
}

function remainderText(shared) {
  return [
    '# Router 自清洁',
    '',
    `> 同会话丢掉历史后只保留本文件。${STOP_QUOTING}${NO_SUMMARIZER}`,
    '',
    shared,
    '',
    '能丢掉历史的宿主（Cursor、DSH、Claude）留下本文件，继续当 Router。',
    '',
  ].join('\n');
}

function deliveryFor(host) {
  if (host === 'codex') return CODEX_DELIVERY_NOTE;
  if (host === 'zcode') return ZCODE_DELIVERY_NOTE;
  if (host === 'chatgpt') {
    return 'ChatGPT：新开 Router 会话，把继任包当作首条消息粘贴。不要复制父对话。旧 Router 停止。';
  }
  if (hostCanDropHistory(host)) {
    return '同会话丢掉历史后只保留 remainder。若另开新会话，继任包是首条消息，旧 Router 停止。不另造 spawn API。';
  }
  return '新开 Router 会话，继任包是首条消息。旧 Router 停止，不再派工。';
}

function successorHint(shared, host, routerLine) {
  const lines = [
    '你是下一任 Router。旧 Router 停止，不再派工。',
    '本文件是新会话的首条消息。',
    DO_NOT_READ_SKILL,
    DO_NOT_FORK_TRANSCRIPT,
    '不要粘贴 team status --json，不要带上 Worker 聊天。',
    '',
    shared,
    '',
    deliveryFor(host),
  ];
  if (routerLine) lines.push(routerLine);
  return lines.join('\n');
}

function routerSelection(name, td) {
  if (name === 'zcode') return { slot: loadZcode(td)?.router || null, thoughtKey: 'thoughtLevel' };
  if (name === 'codex') return { slot: loadCodex(td)?.router || null, thoughtKey: 'reasoning_effort' };
  return { slot: null, thoughtKey: 'thoughtLevel' };
}

/**
 * Write the in-session remainder and the successor pack.
 * @param {string} repo
 * @param {string} td
 * @param {{ host?: string }} [opts]
 */
export function handoffRouter(repo, td, { host = '' } = {}) {
  const name = String(host || '').toLowerCase();
  const canDrop = hostCanDropHistory(name);
  const selected = routerSelection(name, td);
  const routerSlot = selected.slot;
  const routerLine = successorRouterLine(routerSlot, selected.thoughtKey);
  const keptReports = countKeptReports(td);
  const cards = openTicketCards(td);
  const sponsor = sponsorPointer(td);
  const shared = formatRouterTermBody({
    charter: readCharterText(td),
    cards,
    sponsor,
  });

  const remainderPath = path.join(td, 'router-remainder.md');
  fs.mkdirSync(td, { recursive: true });
  fs.writeFileSync(remainderPath, remainderText(shared), 'utf8');

  const written = materializeSessionPacks(
    repo,
    [{
      id: SUCCESSOR_ID,
      label: '下一任 Router',
      role: 'L1_successor',
      promptHint: successorHint(shared, name, routerLine),
    }],
    { host: name, registry: false },
  );
  const pack = written.sessions[0];

  return {
    ok: true,
    action: 'router.handoff',
    role: 'router',
    routerMustNotImplement: true,
    host: name,
    canDropHistory: canDrop,
    apply: canDrop ? 'self-clean' : 'successor',
    oldRouterStops: !canDrop,
    successorStillWritten: true,
    term: {
      keptReports,
      maxReports: ROUTER_TERM_MAX_REPORTS,
      due: keptReports >= ROUTER_TERM_MAX_REPORTS,
      trigger: 'explicit',
      countsReportsIn: '.team/tickets.json',
      tokenCounter: false,
    },
    remainder: {
      rel: REMAINDER_REL,
      path: remainderPath,
      keep: ['charter', 'openCards', 'sponsorSeq'],
    },
    successor: {
      id: SUCCESSOR_ID,
      rel: SUCCESSOR_REL,
      promptFile: pack.promptFile,
      dshSlot: pack.dshSlot,
      cursorWorkspace: pack.cursorWorkspace,
      delivery: deliveryFor(name),
      ...(routerSlot
        ? {
            routerModel: {
              model: routerSlot.model,
              ...(routerSlot[selected.thoughtKey]
                ? { [selected.thoughtKey]: routerSlot[selected.thoughtKey] }
                : {}),
              hotSwitch: false,
            },
          }
        : {}),
    },
    openCards: cards.map((card) => formatCard(card)),
    sponsorSeq: sponsor.seq,
    sponsorCursor: sponsor.cursorPath,
    sponsorFile: sponsor.sponsorFile || null,
    next: canDrop
      ? `留下 ${REMAINDER_REL}，继续当 Router。${STOP_QUOTING}`
      : `把 ${SUCCESSOR_REL} 交给新 Router。旧 Router 停止，不再派工。`,
  };
}
