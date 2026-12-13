/**
 * team run — claim → work hint / hook → submit/integrate loop.
 * Multi-session: advances all lease-compatible ready L3 (then L2) nodes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadBoard, saveBoard, setState } from './board.mjs';
import { acquire, release, loadLeases } from './lease.mjs';
import { enqueue, runHead } from './gate.mjs';
import { writeSessionsManifest } from './sessions-from-board.mjs';
import { openSessions } from '../adapters/dsh/open-sessions.mjs';
import { DO_NOT_FORK_TRANSCRIPT, DO_NOT_READ_SKILL } from './exclusive-pack.mjs';

const WORKER_EXCLUSIVE = `${DO_NOT_READ_SKILL}\n${DO_NOT_FORK_TRANSCRIPT}`;

const DEFAULT_GATE = 'node -e "process.exit(0)"';

function spawnForNode(repo, nodeId, host) {
  try {
    return openSessions(repo, { host, dryRun: false, spawn: true, ids: [nodeId] });
  } catch (e) {
    return { ok: false, reason: e.message || String(e) };
  }
}

function runDir(teamDir) {
  return path.join(teamDir, 'run');
}

function ensureRunDir(teamDir) {
  const d = runDir(teamDir);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function charterOk(teamDir) {
  const p = path.join(teamDir, 'charter.json');
  if (!fs.existsSync(p)) return false;
  return !!JSON.parse(fs.readFileSync(p, 'utf8')).confirmed;
}

/** Prefer L3_executor then L2_workstream; skip done/cancelled/blocked */
export function pickExecutableNodes(board) {
  const open = (n) => n.state !== 'done' && n.state !== 'cancelled' && n.state !== 'blocked';
  const l3 = board.nodes.filter((n) => n.role === 'L3_executor' && open(n));
  const l2 = board.nodes.filter((n) => n.role === 'L2_workstream' && open(n));
  return [...l3, ...l2];
}

function defaultPaths(node) {
  if (node.writeSet?.length) return [...node.writeSet];
  return [`docs/${node.id}/**`];
}

function writeWorkPacket(teamDir, packet) {
  const d = ensureRunDir(teamDir);
  const file = path.join(d, `${packet.nodeId}.json`);
  fs.writeFileSync(file, JSON.stringify(packet, null, 2) + '\n');
  fs.writeFileSync(path.join(d, 'current.json'), JSON.stringify(packet, null, 2) + '\n');
  const hint = [
    `# 工作提示 · ${packet.nodeId}`,
    '',
    `会话标签：${packet.sessionLabel}`,
    `角色：${packet.role}`,
    `状态：${packet.state}`,
    `写集：${(packet.paths || []).join(', ')}`,
    '',
    '## Agent 动作',
    '1. 只在写集内改文件',
    '2. 完成后：`team submit --node ' + packet.nodeId + '`',
    '3. 进度：`team status`',
    '',
    packet.promptHint || '',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(d, `${packet.nodeId}.md`), hint);
  return { packetFile: file, hintFile: path.join(d, `${packet.nodeId}.md`) };
}

function runHook(repo, hookCmd, packet) {
  if (!hookCmd) return { skipped: true, status: 0 };
  const env = {
    ...process.env,
    TEAM_NODE: packet.nodeId,
    TEAM_PATHS: (packet.paths || []).join(','),
    TEAM_SESSION: packet.sessionLabel || '',
    TEAM_ROLE: packet.role || '',
    TEAM_PACKET: packet.packetFile || '',
    TEAM_HINT: packet.hintFile || '',
    TEAM_REPO: repo,
  };
  const r = spawnSync(hookCmd, {
    shell: true,
    cwd: repo,
    encoding: 'utf8',
    env,
    windowsHide: true,
  });
  return {
    skipped: false,
    status: r.status ?? 1,
    stdout: (r.stdout || '').slice(0, 2000),
    stderr: (r.stderr || '').slice(0, 2000),
  };
}

function claimNode(td, board, node, owner) {
  const paths = defaultPaths(node);
  const lease = acquire(td, { ownerId: owner, paths, reason: `run claim ${node.id}` });
  if (!node.writeSet?.length) node.writeSet = [...paths];
  setState(board, node.id, 'in_progress');
  saveBoard(td, board);
  writeSessionsManifest(td);
  return { lease, paths };
}

function submitNode(td, repo, nodeId, gate) {
  const board = loadBoard(td);
  setState(board, nodeId, 'pending_integrate');
  saveBoard(td, board);
  enqueue(td, nodeId, gate);
  const item = runHead(td, repo);
  if (item?.state === 'accepted') {
    const b = loadBoard(td);
    setState(b, nodeId, 'done');
    saveBoard(td, b);
    release(td, nodeId);
    writeSessionsManifest(td);
  }
  return item;
}

/**
 * @param {object} opts
 * @param {boolean} [opts.once] stop after one successful advance
 * @param {boolean} [opts.auto] run hook then submit when claim succeeds
 * @param {string} [opts.hook] shell command; env TEAM_* set
 * @param {string} [opts.gate] integrate gate
 * @param {boolean} [opts.spawn] launch DSH/Cursor windows for claimed node
 * @param {string} [opts.host] dsh|cursor|both when spawn
 * @param {number} [opts.maxSteps=32]
 */
export function runLoop(repo, teamDir, opts = {}) {
  const {
    once = false,
    auto = false,
    hook = '',
    gate = DEFAULT_GATE,
    spawn = false,
    host = 'both',
    maxSteps = 32,
  } = opts;

  if (!fs.existsSync(teamDir)) {
    return { ok: false, reason: 'no_team', steps: [] };
  }
  if (!charterOk(teamDir)) {
    return { ok: false, reason: 'charter_unconfirmed', steps: [], hint: 'team confirm' };
  }

  const steps = [];
  let advanced = 0;

  for (let i = 0; i < maxSteps; i += 1) {
    const board = loadBoard(teamDir);
    const candidates = pickExecutableNodes(board);

    // Finish pending_integrate first
    const pending = candidates.find((n) => n.state === 'pending_integrate');
    if (pending) {
      enqueue(teamDir, pending.id, gate);
      const item = runHead(teamDir, repo);
      if (item?.state === 'accepted') {
        const b = loadBoard(teamDir);
        setState(b, pending.id, 'done');
        saveBoard(teamDir, b);
        release(teamDir, pending.id);
        writeSessionsManifest(teamDir);
      }
      const step = { action: 'integrate', nodeId: pending.id, result: item };
      steps.push(step);
      advanced += 1;
      if (once) break;
      continue;
    }

    // in_progress: emit/refresh work packet; optionally hook+submit
    const inProg = candidates.find((n) => n.state === 'in_progress');
    if (inProg) {
      const paths = defaultPaths(inProg);
      const base = {
        nodeId: inProg.id,
        sessionLabel: inProg.sessionLabel || inProg.title,
        role: inProg.role,
        state: inProg.state,
        paths,
        promptHint:
          inProg.role === 'L3_executor'
            ? `你是执行会话「${inProg.title}」：只在写集内改代码。\n${WORKER_EXCLUSIVE}`
            : `你是能力线「${inProg.title}」：拆执行或在写集内推进。\n${WORKER_EXCLUSIVE}`,
        at: new Date().toISOString(),
      };
      const files = writeWorkPacket(teamDir, base);
      base.packetFile = files.packetFile;
      base.hintFile = files.hintFile;
      const step = { action: 'work', nodeId: inProg.id, files, auto: false };

      if (auto || hook) {
        const hr = runHook(repo, hook || 'node -e "process.exit(0)"', base);
        step.hook = hr;
        if (hr.status === 0) {
          const item = submitNode(teamDir, repo, inProg.id, gate);
          step.action = 'work_submit';
          step.submit = item;
          step.auto = true;
          advanced += 1;
        } else {
          step.action = 'work_hook_failed';
          steps.push(step);
          break;
        }
      }
      steps.push(step);
      if (once || !(auto || hook)) break;
      continue;
    }

    // ready: claim next lease-compatible node (try several for parallel-friendly board)
    const ready = candidates.filter((n) => n.state === 'ready' || n.state === 'draft');
    if (!ready.length) {
      steps.push({ action: 'idle', note: 'no executable nodes' });
      break;
    }

    let claimed = null;
    for (const node of ready) {
      // promote draft → ready then claim
      if (node.state === 'draft') {
        setState(board, node.id, 'ready');
        saveBoard(teamDir, board);
      }
      const owner = node.id;
      try {
        const { lease, paths } = claimNode(teamDir, loadBoard(teamDir), node, owner);
        const packet = {
          nodeId: node.id,
          sessionLabel: node.sessionLabel || node.title,
          role: node.role,
          state: 'in_progress',
          paths,
          leaseId: lease.id,
          promptHint:
            node.role === 'L3_executor'
              ? `你是执行会话「${node.title}」：只在写集内改代码，有事先问上级。\n${WORKER_EXCLUSIVE}`
              : `你是能力线「${node.title}」负责人：推进写集内工作。\n${WORKER_EXCLUSIVE}`,
          at: new Date().toISOString(),
        };
        const files = writeWorkPacket(teamDir, packet);
        packet.packetFile = files.packetFile;
        packet.hintFile = files.hintFile;
        claimed = { action: 'claim', nodeId: node.id, lease, paths, files, packet };
        if (spawn) {
          claimed.spawn = spawnForNode(repo, node.id, host);
        }
        break;
      } catch (err) {
        if (err.code === 'LEASE_CONFLICT') {
          steps.push({
            action: 'claim_skip',
            nodeId: node.id,
            reason: 'LEASE_CONFLICT',
            holder: err.holder?.ownerId,
          });
          continue;
        }
        throw err;
      }
    }

    if (!claimed) {
      steps.push({ action: 'blocked', note: 'all ready nodes lease-conflicted' });
      break;
    }

    if (auto || hook) {
      const hr = runHook(repo, hook || 'node -e "process.exit(0)"', claimed.packet);
      claimed.hook = hr;
      if (hr.status === 0) {
        const item = submitNode(teamDir, repo, claimed.nodeId, gate);
        claimed.action = 'claim_work_submit';
        claimed.submit = item;
        advanced += 1;
      } else {
        claimed.action = 'claim_hook_failed';
        steps.push(claimed);
        break;
      }
    } else {
      advanced += 1;
    }
    steps.push(claimed);
    if (once || !(auto || hook)) break;
  }

  const leases = loadLeases(teamDir).leases || [];
  const board = loadBoard(teamDir);
  return {
    ok: true,
    advanced,
    steps,
    leases: leases.length,
    remaining: pickExecutableNodes(board).filter((n) => n.state !== 'done').length,
  };
}
