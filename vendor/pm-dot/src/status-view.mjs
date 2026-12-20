/** Human-readable status from the same snapshot as status --json */
import { treeLines } from './board.mjs';
import { loadBoard } from './board.mjs';

export function renderHumanStatus(snapshot, { board, teamDir } = {}) {
  const lines = [];
  lines.push(`仓库: ${snapshot.repo.root}`);
  if (snapshot.git) lines.push(`Git: ${snapshot.git}`);
  lines.push(`章程: ${snapshot.charter.confirmed ? '已确认' : '未确认'} · ${snapshot.charter.goal || '(无目标)'}`);
  lines.push('');

  // 1. 架构树
  lines.push('## 1. 架构树（组织）');
  if (board) lines.push(treeLines(board) || '(空)');
  else {
    for (const n of snapshot.org) {
      const depth = n.parentId ? 1 : 0;
      lines.push(`${'  '.repeat(depth)}- [${n.role}] ${n.title} (${n.state})`);
    }
  }
  lines.push('');

  // 2. 进度
  lines.push('## 2. 进度与阻塞');
  const by = {};
  for (const n of snapshot.org) by[n.state] = (by[n.state] || 0) + 1;
  lines.push(`状态计数: ${Object.entries(by).map(([k, v]) => `${k}=${v}`).join(' · ') || '(无)'}`);
  const ts = snapshot.ticketSummary;
  if (ts) {
    const shown = Object.entries(ts.counts).filter(([, v]) => v > 0);
    lines.push(
      `Tickets: ${shown.map(([k, v]) => `${ts.labels[k] || k} ${v}`).join(' · ') || '(无)'} (共 ${ts.total})`,
    );
    if (ts.ids.ready?.length) lines.push(`  待验收: ${ts.ids.ready.join(', ')}`);
  }
  lines.push(`合入队列: ${snapshot.integrateQueue.length}`);
  for (const q of snapshot.integrateQueue) {
    lines.push(`  - ${q.nodeId} [${q.state}] gate=${q.gate || '—'}`);
  }
  if (snapshot.needsSponsor?.length) {
    lines.push('待赞助人:');
    for (const s of snapshot.needsSponsor) lines.push(`  - ${s.id}: ${s.summary} (from ${s.from})`);
  } else {
    lines.push('待赞助人: （无）');
  }
  if (snapshot.personQueue?.length) {
    lines.push('赞助人打断 (personQueue):');
    for (const p of snapshot.personQueue) {
      lines.push(`  - [${p.interrupt || p.kind}] ${p.id}: ${p.summary || p.title || ''}`);
    }
  } else {
    lines.push('赞助人打断: （无）');
  }
  if (snapshot.board?.parent) {
    lines.push(`目标 [${snapshot.board.parent.status}] ${snapshot.board.parent.title || ''}`);
  }
  if (snapshot.modules?.length) {
    lines.push('模块:');
    for (const m of snapshot.modules) {
      const gap = m.gap ? ` 缺口:${m.gap}` : '';
      lines.push(`  - ${m.id} [${m.status}] ${m.title} → ${m.deliverable || '—'}${gap}`);
    }
  }
  if (snapshot.writebacks?.length) {
    lines.push('回写:');
    for (const w of snapshot.writebacks) {
      lines.push(`  - ${w.ticketId} [${w.stage}] ${w.conclusion || '—'}${w.gap ? ` 缺口:${w.gap}` : ''}${w.deliverable ? ` ${w.deliverable}` : ''}`);
    }
  }
  if (snapshot.longform?.length) lines.push(`长说明（不要贴进聊天）: ${snapshot.longform.join(' ')}`);
  lines.push('');

  // 3. 领域 / 会话写集
  lines.push('## 3. 领域与写集');
  lines.push(`活跃租约: ${snapshot.leases.length}`);
  for (const n of snapshot.org.filter((x) => x.role === 'L2_workstream' || x.role === 'L3_executor')) {
    const ws = (n.writeSet || []).join('; ') || '—';
    lines.push(`  - ${n.sessionLabel || n.title} [${n.state}] 写集: ${ws}`);
  }
  for (const l of snapshot.leases) {
    lines.push(`  · 租约 ${l.ownerId}: ${(l.paths || []).join('; ')} → ${l.expiresAt}`);
  }
  lines.push('');

  // 4. 外包
  lines.push('## 4. 外包（engage）');
  if (!snapshot.engagements.length) lines.push('（无）');
  else {
    for (const e of snapshot.engagements) {
      const ret = e.returnedAt ? ' · 已交回' : '';
      lines.push(`  - ${e.id} 「${e.title}」→ ${e.host} [${e.state}] via ${e.handoffVia}${ret}`);
      if (e.writeSet?.length) lines.push(`      写集: ${e.writeSet.join('; ')}`);
    }
  }
  lines.push('');
  lines.push(`(snapshot ${snapshot.generatedAt} · schemaVersion ${snapshot.schemaVersion})`);
  return lines.join('\n');
}
