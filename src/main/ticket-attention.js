'use strict';

// Schlenk emits for-review/done for every module. Neither stage nor a manager
// route says who should act. Use only structured, outstanding requests.
const ENDED = new Set(['done', 'ended', 'closed', 'accepted', 'resolved', 'cancelled', 'canceled',
  '已完成', '已关闭', '关闭', '已取消']);
const REVIEW = new Set(['待验收', '已集成', 'ready', 'for-review']);
const APPROVALS = new Set(['plan-confirm', 'decision-escalation', 'ask-sponsor', 'accept-gap', 'board-sponsor']);

function finished(item) {
  return !!(item?.acceptedAt || item?.resolvedAt || ENDED.has(item?.status));
}

function needsPerson(item) {
  if (!item || finished(item)) return false;
  if (item.waitingOn) return item.waitingOn === 'sponsor';
  const reports = Array.isArray(item.reports) ? item.reports : item.evidence;
  const last = Array.isArray(reports) ? reports.at(-1) : null;
  return item.needsHuman === true || last?.needsHuman === true;
}

function personalQueueItem(item) {
  if (!item || finished(item)) return false;
  return item.waitingOn ? item.waitingOn === 'sponsor'
    : APPROVALS.has(item.interrupt || item.kind) || needsPerson(item);
}

function legacyAttention(task) {
  return needsPerson(task) && (task.waitingOn === 'sponsor'
    || (REVIEW.has(task.status) && !task.blockedReason));
}

module.exports = { REVIEW, ENDED, needsPerson, personalQueueItem, legacyAttention };
