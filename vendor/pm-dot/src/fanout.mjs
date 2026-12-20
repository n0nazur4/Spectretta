import path from 'node:path';
import { loadTickets, reportTicket } from './router.mjs';
import { atomicWriteJson, readJsonSafe, withStoreLock } from './store-lock.mjs';

export function fanoutsPath(td) {
  return path.join(td, 'fanouts.json');
}

export function loadFanouts(td) {
  return readJsonSafe(fanoutsPath(td), () => ({ version: 1, nextSeq: 1, groups: [] }));
}

export function createFanoutGroup(td, { mode = 'shard', title = '', goal = '', entries = [] } = {}) {
  return withStoreLock(td, 'fanouts', () => {
    const store = loadFanouts(td);
    const id = `FO-${String(store.nextSeq++).padStart(3, '0')}`;
    const now = new Date().toISOString();
    const group = { id, mode, title, goal, status: 'open', winnerTicketId: null, entries, createdAt: now, updatedAt: now };
    store.groups.push(group);
    atomicWriteJson(fanoutsPath(td), store);
    return group;
  });
}

export function listFanoutGroups(td) {
  const { version, groups } = loadFanouts(td);
  return { version, groups };
}

export function getFanoutGroup(td, groupId) {
  return loadFanouts(td).groups.find(group => group.id === groupId) ?? null;
}

function badFanout(message) {
  const error = new Error(message);
  error.code = 'BAD_FANOUT';
  return error;
}

export function pickFanoutWinner(repo, td, { groupId, winnerTicketId } = {}) {
  const entries = withStoreLock(td, 'fanouts', () => {
    const store = loadFanouts(td);
    const group = store.groups.find(item => item.id === groupId);
    if (!group) throw badFanout(`找不到竞争组 ${groupId}`);
    if (group.mode !== 'race') throw badFanout(`分片组 ${groupId} 不允许选择竞速胜者`);
    if (!winnerTicketId || !group.entries.some(entry => entry.ticketId === winnerTicketId)) {
      throw badFanout(`工单 ${winnerTicketId} 不属于竞争组 ${groupId}`);
    }
    if (group.winnerTicketId && group.winnerTicketId !== winnerTicketId) {
      throw badFanout(`竞争组 ${groupId} 已选定优胜工单 ${group.winnerTicketId}`);
    }
    const winner = loadTickets(td).tickets.find((ticket) => ticket.id === winnerTicketId);
    const latestReport = winner?.reports?.at(-1);
    if (!winner || !['ready', 'done'].includes(latestReport?.kind) || !['ready', 'done'].includes(winner.status)) {
      throw badFanout(`竞速胜者 ${winnerTicketId} 必须先提交最新 ready 或 done 回报`);
    }
    group.winnerTicketId = winnerTicketId;
    group.status = 'resolved';
    group.updatedAt = new Date().toISOString();
    atomicWriteJson(fanoutsPath(td), store);
    return group.entries;
  });

  const droppedTickets = [];
  for (const entry of entries) {
    if (entry.ticketId === winnerTicketId) continue;
    withStoreLock(td, 'tickets', () => {
      const ticket = loadTickets(td).tickets.find(item => item.id === entry.ticketId);
      if (ticket?.status === 'ended') return;
      reportTicket(td, { ticketId: entry.ticketId, kind: 'dropped', conclusion: `Best-of-N/分片竞争已选定优胜工单 ${winnerTicketId}` });
      droppedTickets.push(entry.ticketId);
    });
  }
  return {
    ok: true,
    groupId,
    winnerTicketId,
    droppedTickets,
    preservedBranches: entries.filter((entry) => entry.ticketId !== winnerTicketId && entry.branch).map(({ ticketId, branch }) => ({ ticketId, branch })),
  };
}
