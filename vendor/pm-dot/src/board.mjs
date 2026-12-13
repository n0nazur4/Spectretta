/** Nested board: L1 PM / L2 workstream / L3 executor */
import fs from 'node:fs';
import path from 'node:path';

const ROLES = new Set(['L1_pm', 'L2_workstream', 'L3_executor', 'vendor']);
const STATES = new Set([
  'draft',
  'ready',
  'in_progress',
  'pending_integrate',
  'done',
  'blocked',
  'cancelled',
]);

export function boardPath(teamDir) {
  return path.join(teamDir, 'board.json');
}

export function loadBoard(teamDir) {
  const p = boardPath(teamDir);
  if (!fs.existsSync(p)) {
    return { version: 2, nodes: [] };
  }
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function saveBoard(teamDir, board) {
  fs.mkdirSync(teamDir, { recursive: true });
  fs.writeFileSync(boardPath(teamDir), JSON.stringify(board, null, 2) + '\n');
}

export function addNode(board, { id, title, role, parentId = null, writeSet = [], state = 'draft' }) {
  if (!ROLES.has(role)) throw new Error(`bad role: ${role}`);
  if (!STATES.has(state)) throw new Error(`bad state: ${state}`);
  if (board.nodes.some((n) => n.id === id)) throw new Error(`dup id: ${id}`);
  if (parentId && !board.nodes.some((n) => n.id === parentId)) {
    throw new Error(`missing parent: ${parentId}`);
  }
  const node = {
    id,
    parentId,
    title,
    role,
    state,
    writeSet: [...writeSet],
    blocker: null,
    sessionLabel: title,
  };
  board.nodes.push(node);
  return node;
}

export function setState(board, id, state, blocker = null) {
  if (!STATES.has(state)) throw new Error(`bad state: ${state}`);
  const n = board.nodes.find((x) => x.id === id);
  if (!n) throw new Error(`missing node: ${id}`);
  n.state = state;
  n.blocker = blocker;
  return n;
}

export function treeLines(board) {
  const byParent = new Map();
  for (const n of board.nodes) {
    const k = n.parentId || '';
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(n);
  }
  const out = [];
  function walk(pid, depth) {
    for (const n of byParent.get(pid || '') || []) {
      out.push(`${'  '.repeat(depth)}- [${n.role}] ${n.title} (${n.state})`);
      walk(n.id, depth + 1);
    }
  }
  walk(null, 0);
  return out.join('\n');
}
