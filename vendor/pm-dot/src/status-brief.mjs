import { readFileSync } from 'node:fs';
import { clipOneLine, stageFromTicketStatus } from './writeback.mjs';

const { stateLabels } = JSON.parse(readFileSync(new URL('../skill/pm-rules.json', import.meta.url), 'utf8'));
const groups = {
  decisions: '待你处理',
  blocked: '阻塞',
  review: '待验收',
  returned: '外包交回',
};
const maxItems = 4;

export function buildStatusBrief(snapshot, tickets) {
  const goal = clipOneLine(snapshot.board.parent.title || snapshot.repo.name);
  const ticketById = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  const writebackById = new Map(snapshot.writebacks.map((card) => [card.ticketId, card]));
  const tasks = snapshot.modules.map((mod) => ({
    id: mod.id,
    ticketId: mod.ticketId,
    title: mod.title,
    stage: mod.status,
    note: mod.gap || mod.conclusion,
    hasGap: Boolean(mod.gap),
  }));
  const covered = new Set(tasks.map((task) => task.ticketId));
  for (const ticket of tickets) {
    if (covered.has(ticket.id)) continue;
    const card = writebackById.get(ticket.id);
    tasks.push({
      id: ticket.id,
      ticketId: ticket.id,
      title: ticket.title,
      stage: card?.stage || stageFromTicketStatus(ticket.status),
      note: card?.gap || card?.conclusion,
    });
  }

  const progress = Object.fromEntries(Object.keys(stateLabels).map((stage) => [stage, 0]));
  const pending = { decisions: [], blocked: [], review: [], returned: [] };
  for (const task of tasks) {
    progress[task.stage] += 1;
    const outcome = ticketById.get(task.ticketId)?.status;
    const item = { id: task.id, title: clipOneLine(task.title, 80), note: clipOneLine(task.note) };
    if (task.stage === 'for-review') pending.review.push(item);
    if (task.stage === 'in-progress' && (task.hasGap || outcome === 'blocked' || outcome === 'failed')) {
      pending.blocked.push(item);
    }
  }
  for (const entry of snapshot.personQueue) {
    const title = entry.title || ticketById.get(entry.ticketId)?.title || entry.from || goal;
    const item = { id: entry.id, kind: entry.kind, title: clipOneLine(title, 80), note: clipOneLine(entry.question || entry.summary) };
    if (entry.waitingOn === 'sponsor') pending.decisions.push(item);
    if (entry.waitingOn === 'sponsor-in') pending.returned.push(item);
  }

  const attention = Object.fromEntries(Object.entries(pending).map(([key, items]) => [
    key, { items: items.slice(0, maxItems), remaining: Math.max(0, items.length - maxItems) },
  ]));
  const barrier = snapshot.inbox?.barrier?.active
    ? {
      active: true,
      pinnedCount: snapshot.inbox.barrier.pinnedCount,
      bufferedCallbacks: snapshot.inbox.barrier.bufferedCount,
      note: snapshot.inbox.barrier.note,
    }
    : null;
  return {
    schemaVersion: 1,
    project: snapshot.repo.name,
    ...(tickets.some(t => t.execution?.dot) ? {
      dot: tickets.filter(t => t.execution?.dot).slice(-20).map(t => ({
        ticketId: t.id, jobId: t.execution.dot.jobId, status: t.status,
        state: t.execution.dot.state, step: t.execution.dot.step || null,
        note: t.reports?.at(-1)?.conclusion,
      })),
    } : {}),
    goal,
    progress,
    attention,
    ...(barrier ? { barrier } : {}),
  };
}

export function renderStatusBrief({ goal, progress, attention, barrier }) {
  const states = Object.entries(stateLabels).filter(([stage]) => progress[stage]);
  const lines = [goal, states.map(([stage, label]) => `${label} ${progress[stage]}`).join(' · ') || '暂无工单'];
  if (barrier?.active && barrier.bufferedCallbacks > 0) {
    lines.push(`审批屏障 · ${barrier.note}`);
  }
  for (const [key, label] of Object.entries(groups)) {
    const { items, remaining } = attention[key];
    for (const { title, note } of items) lines.push(`${label} · ${title}${note && note !== title ? ` · ${note}` : ''}`);
    if (remaining) lines.push(`${label}另有 ${remaining} 项，可用 team status 查看详情`);
  }
  return lines.join('\n');
}
