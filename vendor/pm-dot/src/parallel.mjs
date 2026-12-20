/**
 * Phase E parallel folder / worktree orchestration + lease proof.
 * Disjoint write-sets → parallel work dirs; overlapping → refuse.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadBoard, saveBoard, setState } from './board.mjs';
import { acquire, release, loadLeases } from './lease.mjs';
import { writeSessionsManifest } from './sessions-from-board.mjs';
import { resolveFlasksRoot, toAsciiFlaskId } from './flasks.mjs';

function git(repo, args) {
  return spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
}

function safeSlug(id) {
  return toAsciiFlaskId(id);
}

/**
 * Plan parallel slots for ready L2/L3 nodes with writeSet.
 * Returns { ok, slots[], conflicts[] }
 */
export function planParallel(teamDir) {
  const board = loadBoard(teamDir);
  const nodes = board.nodes.filter(
    (n) =>
      (n.role === 'L3_executor' || n.role === 'L2_workstream') &&
      (n.state === 'ready' || n.state === 'draft') &&
      (n.writeSet?.length || 0) > 0,
  );
  const slots = [];
  const conflicts = [];
  const claimed = []; // temp in-memory overlap check using acquire against real leases

  for (const n of nodes) {
    try {
      // dry probe: try acquire then immediately release if only planning?
      // Better: use acquire for real "proof" in arrange.
      slots.push({
        nodeId: n.id,
        title: n.title,
        role: n.role,
        paths: [...n.writeSet],
        sessionLabel: n.sessionLabel || n.title,
      });
      claimed.push(n.id);
    } catch {
      conflicts.push(n.id);
    }
  }
  return { version: 1, slots, conflicts, note: 'call arrange to claim leases + create dirs' };
}

/**
 * Arrange parallel work folders (git worktree when possible, else sibling dirs).
 * Acquires leases first — proof of exclusivity.
 *
 * @param {string} repo
 * @param {string} teamDir
 * @param {{ baseDir?: string, useWorktree?: boolean, nodeIds?: string[] }} opts
 */
export function arrangeParallel(repo, teamDir, opts = {}) {
  const board = loadBoard(teamDir);
  const useWorktree = opts.useWorktree !== false;
  const baseDir = opts.baseDir || resolveFlasksRoot(repo);
  fs.mkdirSync(baseDir, { recursive: true });

  let nodes = board.nodes.filter(
    (n) =>
      (n.role === 'L3_executor' || n.role === 'L2_workstream') &&
      (n.state === 'ready' || n.state === 'draft' || n.state === 'in_progress') &&
      (n.writeSet?.length || 0) > 0,
  );
  if (opts.nodeIds?.length) {
    const allow = new Set(opts.nodeIds);
    nodes = nodes.filter((n) => allow.has(n.id));
  }

  const arranged = [];
  const skipped = [];

  for (const n of nodes) {
    const owner = n.id;
    const paths = [...n.writeSet];
    let lease;
    try {
      lease = acquire(teamDir, { ownerId: owner, paths, reason: `parallel arrange ${n.id}` });
    } catch (err) {
      if (err.code === 'LEASE_CONFLICT') {
        skipped.push({ nodeId: n.id, reason: 'LEASE_CONFLICT', holder: err.holder?.ownerId });
        continue;
      }
      throw err;
    }

    const slotName = safeSlug(n.id);
    const workDir = path.join(baseDir, slotName);
    let mode = 'mkdir';
    if (useWorktree && fs.existsSync(path.join(repo, '.git'))) {
      if (!fs.existsSync(workDir)) {
        const branch = `team/${slotName}`;
        // create branch from HEAD if missing
        const hasBranch = git(repo, ['rev-parse', '--verify', branch]);
        if (hasBranch.status !== 0) {
          git(repo, ['branch', branch]);
        }
        const wt = git(repo, ['worktree', 'add', workDir, branch]);
        if (wt.status === 0) mode = 'worktree';
        else {
          fs.mkdirSync(workDir, { recursive: true });
          mode = 'mkdir_fallback';
          arranged.push({
            nodeId: n.id,
            workDir,
            mode,
            lease,
            paths,
            worktreeError: (wt.stderr || wt.stdout || '').slice(0, 300),
          });
          if (n.state === 'draft' || n.state === 'ready') {
            setState(board, n.id, 'in_progress');
          }
          continue;
        }
      } else {
        mode = fs.existsSync(path.join(workDir, '.git')) ? 'worktree_existing' : 'dir_existing';
      }
    } else {
      fs.mkdirSync(workDir, { recursive: true });
    }

    // per-slot brief
    const brief = [
      `# Parallel slot · ${n.id}`,
      '',
      `title: ${n.title}`,
      `paths: ${paths.join(', ')}`,
      `lease: ${lease.id}`,
      `workDir: ${workDir}`,
      '',
      'claim already held by arrange; work only in write-set; then `team submit --node ' + n.id + '`',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(workDir, 'PARALLEL.md'), brief, 'utf8');
    fs.mkdirSync(path.join(teamDir, 'parallel'), { recursive: true });
    fs.writeFileSync(
      path.join(teamDir, 'parallel', `${n.id}.json`),
      JSON.stringify({ nodeId: n.id, workDir, mode, lease, paths, at: new Date().toISOString() }, null, 2) + '\n',
    );

    if (n.state === 'draft' || n.state === 'ready') {
      setState(board, n.id, 'in_progress');
    }
    arranged.push({ nodeId: n.id, workDir, mode, lease, paths });
  }

  saveBoard(teamDir, board);
  writeSessionsManifest(teamDir);

  const proof = {
    version: 1,
    baseDir,
    arranged,
    skipped,
    activeLeases: loadLeases(teamDir).leases,
    at: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(teamDir, 'parallel', 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
  return proof;
}

export function releaseParallel(teamDir, nodeId) {
  release(teamDir, nodeId);
  const p = path.join(teamDir, 'parallel', `${nodeId}.json`);
  if (fs.existsSync(p)) fs.unlinkSync(p);
}
