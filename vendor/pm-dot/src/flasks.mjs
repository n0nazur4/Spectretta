/**
 * Schlenk Flasks — centralized git worktree ("reaction flask") management & vacuum GC.
 *
 * Solves four structural problems with legacy `<repo>.wt` / `<repo>.team-worktrees`:
 * 1. Anti-nesting: always resolves back to the primary repository via `--git-common-dir`,
 *    so dispatching from inside a flask never creates `<flask>.wt/<nested>`.
 * 2. Clean workspace layout: places all flasks into a centralized `.flasks/<repo>/<flaskId>`
 *    rack (`SCHLENK_FLASKS_DIR` > `hosts.json.flasksDir` > `<projects>\.flasks\<repo>`
 *    when parent is `Active`, otherwise `<repoParent>/.flasks/<repo>`).
 * 3. Pure-ASCII paths & branches: converts Chinese/punctuation worker IDs into deterministic
 *    ASCII slugs (`w-m-<ascii>-<hash6>`) so git and Windows tools never hit octal escaping.
 * 4. Vacuum GC: safe cleanup after `git land` (`distill`) and `schlenk flasks prune`
 *    that removes only clean, already-merged flasks while protecting dirty/unmerged work.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  });
  return {
    ok: r.status === 0,
    status: r.status ?? 1,
    out: String(r.stdout || '').trim(),
    err: String(r.stderr || '').trim(),
  };
}

/**
 * Resolve the primary git repository root even when `codeRepo` points inside an existing worktree.
 * Returns `{ ok, mainRepo, commonGitDir }` or `{ ok: false, reason }`.
 */
export function resolveMainRepo(codeRepo) {
  if (!codeRepo) return { ok: false, reason: 'no repo path' };
  const resolved = path.resolve(codeRepo);
  const top = git(resolved, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return { ok: false, reason: 'not a git repo', mainRepo: resolved };
  const common = git(resolved, ['rev-parse', '--git-common-dir']);
  if (!common.ok) return { ok: true, mainRepo: path.resolve(top.out), commonGitDir: path.join(top.out, '.git') };

  const commonAbs = path.resolve(resolved, common.out);
  // Standard non-bare repo: commonAbs ends with `.git`
  const mainRepo = path.basename(commonAbs).toLowerCase() === '.git'
    ? path.dirname(commonAbs)
    : path.resolve(top.out);
  return { ok: true, mainRepo, commonGitDir: commonAbs };
}

/**
 * Convert any raw worker/module/node identifier (possibly containing Chinese or colons)
 * into a safe, deterministic pure-ASCII flask identifier.
 * Pure-ASCII safe identifiers (`w-scores`, `w-fix-panel`) are preserved unchanged.
 */
export function toAsciiFlaskId(rawId) {
  const raw = String(rawId || 'flask').trim();
  if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/.test(raw)) {
    return raw;
  }
  const hasNonAscii = /[^\x20-\x7E]/.test(raw);
  const asciiTokens = raw
    .replace(/[^\x20-\x7E]+/g, '-')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 42);

  if (!hasNonAscii && asciiTokens) {
    return asciiTokens;
  }
  const hash = createHash('sha1').update(raw).digest('hex').slice(0, 6);
  const prefix = asciiTokens || 'f';
  return `${prefix}-${hash}`;
}

export function flaskBranchName(rawId) {
  return `team/${toAsciiFlaskId(rawId)}`;
}

/**
 * Compute the centralized `.flasks/<repoName>` rack root for a primary repository.
 * - `SCHLENK_FLASKS_DIR` env var or `opts.flasksDir` overrides base rack directory.
 * - If the repo sits inside an `Active` folder (e.g. `<schlenk>`),
 *   defaults one level up to `<projects>\.flasks\schlenk` so `Active\` stays 100% clean.
 * - Otherwise defaults to `<repoParent>/.flasks/<repoName>` (hermetic in temp test dirs).
 */
export function resolveFlasksRoot(codeRepo, opts = {}) {
  const info = resolveMainRepo(codeRepo);
  const baseRepo = info.ok ? info.mainRepo : path.resolve(codeRepo);
  const repoName = path.basename(baseRepo);
  const explicit = opts.flasksDir || process.env.SCHLENK_FLASKS_DIR || '';
  if (explicit) {
    return path.join(path.resolve(explicit), repoName);
  }
  const parent = path.dirname(baseRepo);
  if (path.basename(parent).toLowerCase() === 'active') {
    return path.join(path.dirname(parent), '.flasks', repoName);
  }
  return path.join(parent, '.flasks', repoName);
}

export function resolveFlaskPath(codeRepo, workerId, opts = {}) {
  const flaskId = toAsciiFlaskId(workerId);
  const rack = resolveFlasksRoot(codeRepo, opts);
  return {
    flaskId,
    rack,
    cwd: path.join(rack, flaskId),
    branch: `team/${flaskId}`,
  };
}

/** Parse `git worktree list --porcelain` into structured records. */
export function listFlasks(codeRepo) {
  const info = resolveMainRepo(codeRepo);
  if (!info.ok) return { ok: false, reason: info.reason, mainRepo: info.mainRepo, flasks: [] };
  const { mainRepo } = info;
  git(mainRepo, ['worktree', 'prune']);
  const res = git(mainRepo, ['worktree', 'list', '--porcelain']);
  if (!res.ok) return { ok: false, reason: res.err || 'git worktree list failed', mainRepo, flasks: [] };

  const blocks = res.out.split(/\r?\n\r?\n/).map((b) => b.trim()).filter(Boolean);
  const mainReal = safeRealpath(mainRepo);
  const flasks = [];

  for (const block of blocks) {
    const entry = { path: '', head: '', branch: '', bare: false, prunable: false };
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) entry.path = line.slice(9).trim();
      else if (line.startsWith('HEAD ')) entry.head = line.slice(5).trim();
      else if (line.startsWith('branch ')) entry.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
      else if (line === 'bare') entry.bare = true;
      else if (line.startsWith('prunable ')) entry.prunable = true;
    }
    if (!entry.path || entry.bare) continue;
    const entryReal = safeRealpath(entry.path);
    if (entryReal === mainReal) continue; // skip primary repo checkout

    const exists = fs.existsSync(entry.path);
    const dirtyFiles = exists ? dirtyWorktreeFiles(entry.path) : [];
    const kind = classifyWorktreeLocation(mainRepo, entry.path);
    flasks.push({
      path: path.resolve(entry.path),
      head: entry.head,
      branch: entry.branch || '(detached)',
      exists,
      dirty: dirtyFiles.length > 0,
      dirtyCount: dirtyFiles.length,
      dirtySample: dirtyFiles.slice(0, 5),
      kind, // 'flask' | 'legacy-wt' | 'legacy-team-wt' | 'external'
    });
  }

  return { ok: true, mainRepo, flasksRoot: resolveFlasksRoot(mainRepo), flasks };
}

function safeRealpath(p) {
  try {
    return fs.realpathSync.native(p).toLowerCase();
  } catch {
    return path.resolve(p).toLowerCase();
  }
}

function classifyWorktreeLocation(mainRepo, wtPath) {
  const norm = path.resolve(wtPath).replace(/\\/g, '/').toLowerCase();
  const base = path.basename(mainRepo).toLowerCase();
  if (norm.includes('/.flasks/')) return 'flask';
  if (norm.includes(`/${base}.wt/`)) return 'legacy-wt';
  if (norm.includes(`/${base}.team-worktrees/`)) return 'legacy-team-wt';
  return 'external';
}

function dirtyWorktreeFiles(wtPath) {
  const r = spawnSync('git', ['-C', wtPath, 'status', '--porcelain', '-uall'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  });
  if (r.status !== 0) return ['(unreadable-git-status)'];
  const out = [];
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    if (line.length < 4) continue;
    const file = line.slice(3).trim().replace(/^"|"$/g, '').replace(/\\/g, '/');
    if (
      !file
      || file === '.team'
      || file.startsWith('.team/')
      || file === 'PARALLEL.md'
      || file.startsWith('.v2c/')
      || file.startsWith('.video_agent/')
    ) continue;
    out.push(file);
  }
  return out;
}

function isMergedInto(mainRepo, ref, targetBranch) {
  if (!ref || ref === '(detached)') return false;
  const hasTarget = git(mainRepo, ['rev-parse', '--verify', '--quiet', targetBranch]).ok;
  if (!hasTarget) return false;
  const hasRef = git(mainRepo, ['rev-parse', '--verify', '--quiet', ref]).ok;
  if (!hasRef) return false;
  return git(mainRepo, ['merge-base', '--is-ancestor', ref, targetBranch]).ok;
}

function removeEmptyParentDir(dir) {
  try {
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir);
    }
  } catch { /* ignore */ }
}

/**
 * Safely remove a single clean flask checked out on `branch` (used automatically after `git land`).
 */
export function vacuumLandedBranch(codeRepo, branch, { deleteBranch = true } = {}) {
  const listing = listFlasks(codeRepo);
  if (!listing.ok) return { removed: false, reason: listing.reason };
  const hit = listing.flasks.find((f) => f.branch === branch);
  let removedPath = null;
  if (hit) {
    if (hit.dirty) {
      return { removed: false, path: hit.path, reason: 'dirty-worktree' };
    }
    const rm = git(listing.mainRepo, ['worktree', 'remove', '--force', hit.path]);
    if (!rm.ok) {
      return { removed: false, path: hit.path, reason: rm.err || 'worktree remove failed' };
    }
    removedPath = hit.path;
    removeEmptyParentDir(path.dirname(hit.path));
  }
  let branchDeleted = false;
  if (deleteBranch && branch && branch.startsWith('team/')) {
    branchDeleted = git(listing.mainRepo, ['branch', '-d', branch]).ok;
  }
  return { removed: Boolean(removedPath), path: removedPath, branchDeleted };
}

/**
 * Prune clean, already-merged flasks (including legacy `.wt` and `.team-worktrees`) for a repo.
 * Never removes dirty or unmerged worktrees unless `force` is explicitly requested by CLI flag.
 */
export function pruneFlasks(codeRepo, { into = 'main', dryRun = false, includeExternal = false } = {}) {
  const listing = listFlasks(codeRepo);
  if (!listing.ok) return { ok: false, reason: listing.reason, removed: [], kept: [] };
  const { mainRepo } = listing;
  const target = git(mainRepo, ['rev-parse', '--verify', '--quiet', into]).ok
    ? into
    : (git(mainRepo, ['rev-parse', '--verify', '--quiet', 'origin/main']).ok ? 'origin/main' : 'HEAD');

  const removed = [];
  const kept = [];

  for (const f of listing.flasks) {
    if (f.kind === 'external' && !includeExternal) {
      kept.push({ ...f, reason: 'external-worktree' });
      continue;
    }
    if (!f.exists) {
      if (!dryRun) git(mainRepo, ['worktree', 'prune']);
      removed.push({ path: f.path, branch: f.branch, kind: f.kind, reason: 'missing-dir-pruned' });
      continue;
    }
    if (f.dirty) {
      kept.push({ ...f, reason: `dirty (${f.dirtyCount} files)` });
      continue;
    }
    const merged = isMergedInto(mainRepo, f.branch !== '(detached)' ? f.branch : f.head, target);
    if (!merged) {
      kept.push({ ...f, reason: `unmerged-into-${target}` });
      continue;
    }
    if (!dryRun) {
      const rm = f.dirty
        ? git(mainRepo, ['worktree', 'remove', '--force', f.path])
        : git(mainRepo, ['worktree', 'remove', f.path]);
      // Note: `f.dirty` here is false for real product files; `--force` is only needed when
      // ignored harness scratch folders (e.g. `.v2c/`) exist inside an otherwise clean worktree.
      const rmRes = rm.ok ? rm : git(mainRepo, ['worktree', 'remove', '--force', f.path]);
      if (!rmRes.ok) {
        kept.push({ ...f, reason: `remove-failed: ${rmRes.err}` });
        continue;
      }
      if (f.branch && f.branch.startsWith('team/')) {
        git(mainRepo, ['branch', '-d', f.branch]);
      }
      removeEmptyParentDir(path.dirname(f.path));
    }
    removed.push({ path: f.path, branch: f.branch, kind: f.kind, reason: `merged-into-${target}` });
  }

  return {
    ok: true,
    dryRun,
    mainRepo,
    target,
    removed,
    kept,
  };
}
