/**
 * Emit .team/sessions.json from board — DSH can open named sessions from this list
 * when native subagent API is unavailable (degraded path).
 */
import fs from 'node:fs';
import path from 'node:path';
import { DO_NOT_FORK_TRANSCRIPT, DO_NOT_READ_SKILL } from './exclusive-pack.mjs';

const WORKER_EXCLUSIVE = `${DO_NOT_READ_SKILL}\n${DO_NOT_FORK_TRANSCRIPT}`;

export function writeSessionsManifest(teamDir) {
  const board = JSON.parse(fs.readFileSync(path.join(teamDir, 'board.json'), 'utf8'));
  const sessions = (board.nodes || []).map((n) => ({
    id: n.id,
    label: n.sessionLabel || n.title,
    role: n.role,
    parentId: n.parentId,
    state: n.state,
    promptHint:
      n.role === 'L1_pm'
        ? '你是项目经理/决策者：汇总下级问题再问赞助人；批租约与合入。'
        : n.role === 'L2_workstream'
          ? `你是能力线「${n.title}」负责人：拆执行任务，向上汇报。\n${WORKER_EXCLUSIVE}`
          : `你是执行会话「${n.title}」：只在写集内改代码，有事先问上级。\n${WORKER_EXCLUSIVE}`,
  }));
  const out = { version: 1, sessions };
  fs.writeFileSync(path.join(teamDir, 'sessions.json'), JSON.stringify(out, null, 2) + '\n');
  return out;
}
