/**
 * Router writeback contract.
 * Workers may return only a one-line card. Logs, diffs, and process
 * narration are rejected so a long-lived Router session stays small.
 */
export const BOARD_STAGES = Object.freeze([
  'queued',
  'in-progress',
  'for-review',
  'done',
  'canceled',
]);

const KIND_STAGE = Object.freeze({
  progress: 'in-progress',
  waiting: 'in-progress',
  ready: 'for-review',
  blocked: 'in-progress',
  failed: 'in-progress',
  dropped: 'canceled',
  // Worker "done" waits for team decide accept. The board stage stays for-review.
  done: 'for-review',
  note: null,
});

const DIFF_MARK = /diff --git|```|^@@ |^\+\+\+ |^--- /m;

export function assertOneLine(text, field, max = 200) {
  if (text == null) return '';
  const raw = String(text);
  if (raw === '') return '';
  if (/[\r\n]/.test(raw) || DIFF_MARK.test(raw)) {
    const err = new Error(`${field} 禁止回灌：只能是一行，不能是日志或 diff`);
    err.code = 'DIRTY_WRITEBACK';
    throw err;
  }
  const trimmed = raw.trim();
  if (trimmed.length > max) {
    const err = new Error(`${field} 超过 ${max} 字；长说明写入 .team 文档，不要回灌 Router`);
    err.code = 'DIRTY_WRITEBACK';
    throw err;
  }
  return trimmed;
}

export function clipOneLine(text, max = 200) {
  return String(text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
}

export function stageForKind(kind, requested) {
  if (requested && !BOARD_STAGES.includes(requested)) {
    const err = new Error(`stage 只能是 ${BOARD_STAGES.join('|')}`);
    err.code = 'BAD_TICKET';
    throw err;
  }
  const mapped = KIND_STAGE[kind] ?? null;
  if (requested && mapped && requested !== mapped) {
    const err = new Error(`stage ${requested} 与 kind ${kind} 不一致`);
    err.code = 'BAD_TICKET';
    throw err;
  }
  return requested || mapped;
}

export function stageFromTicketStatus(status) {
  switch (status) {
    case 'open':
      return 'queued';
    case 'assigned':
    case 'working':
    case 'waiting':
    case 'blocked':
    case 'failed':
      return 'in-progress';
    case 'ready':
    case 'done':
      return 'for-review';
    case 'ended':
      return 'canceled';
    default:
      return 'queued';
  }
}

/** Latest short card. Never returns report history. */
export function digestTicket(ticket) {
  const card = {
    ticketId: ticket?.id || '',
    stage: stageFromTicketStatus(ticket?.status),
    conclusion: '',
    gap: '',
    deliverable: '',
  };
  for (const r of ticket?.reports || []) {
    if (r.stage) card.stage = r.stage;
    if (r.conclusion) card.conclusion = clipOneLine(r.conclusion);
    else if (r.summary) card.conclusion = clipOneLine(r.summary);
    if (r.gap) card.gap = clipOneLine(r.gap);
    else if (r.attention) card.gap = clipOneLine(r.attention);
    if (r.deliverable) card.deliverable = clipOneLine(r.deliverable);
  }
  return card;
}

export const WRITEBACK_KEYS = Object.freeze(['ticketId', 'stage', 'conclusion', 'gap', 'deliverable']);
