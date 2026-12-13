#!/usr/bin/env node
/**
 * Truly open / name sessions from .team/sessions.json.
 *
 * Strategy (Phase F):
 * 1. Refresh sessions.json + sync open-hints
 * 2. Materialize named packs under .team/dsh-open/ and
 *    ~/.dsh/sessions/<workspaceKey>/project-team/<id>/ (title.txt + PROMPT.md)
 * 3. Spawn host windows:
 *    - DSH NEXT/Desktop app (cwd=repo)
 *    - Windows Terminal tabs titled with session labels
 *    - Cursor workspaces with window.title = label
 * 4. UIAutomation probe for matching MainWindowTitle (evidence)
 *
 * Session titles plugin note: dsh-experimental-session-titles-bundle only
 * auto-renames *live* sessions after human prompts; we pin intended titles
 * via title.txt + wt/cursor window titles + open-registry.json.
 *
 * Usage:
 *   node adapters/dsh/open-sessions.mjs [--repo path] [--host dsh|cursor|both]
 *       [--dry-run] [--spawn] [--ids a,b]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { writeSessionsManifest } from '../../src/sessions-from-board.mjs';
import {
  materializeSessionPacks,
  openHosts,
  dshWorkspaceKey,
  dshSessionsRoot,
} from '../../src/spawn-hosts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function argVal(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : '';
}

function findRepo(start) {
  let d = path.resolve(start || process.cwd());
  for (;;) {
    if (fs.existsSync(path.join(d, '.team')) || fs.existsSync(path.join(d, '.git'))) return d;
    const p = path.dirname(d);
    if (p === d) return path.resolve(start || process.cwd());
    d = p;
  }
}

function syncConsumer(repo) {
  const sync = path.join(__dirname, 'sync-sessions.mjs');
  const r = spawnSync(process.execPath, [sync, 'sync', '--repo', repo], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return {
    ok: r.status === 0,
    status: r.status,
    stdout: (r.stdout || '').trim(),
    stderr: (r.stderr || '').trim(),
  };
}

export function openSessions(repo, opts = {}) {
  const envDry = process.env.TEAM_OPEN_DRY === '1';
  const {
    host = 'both',
    dryRun = false,
    spawn = !dryRun,
    ids = null,
  } = opts;
  const effectiveDry = dryRun || envDry;
  const doSpawn = effectiveDry ? false : spawn;

  const td = path.join(repo, '.team');
  if (!fs.existsSync(path.join(td, 'board.json'))) {
    return { ok: false, reason: 'no_board', hint: 'team init / plan' };
  }

  const manifest = writeSessionsManifest(td);
  let sessions = manifest.sessions || [];
  if (ids?.length) {
    const want = new Set(ids);
    sessions = sessions.filter((s) => want.has(s.id));
  }
  if (!sessions.length) {
    return { ok: false, reason: 'no_sessions' };
  }

  const sync = syncConsumer(repo);
  const registry = materializeSessionPacks(repo, sessions, { host });
  const launch = openHosts(repo, registry, { host, spawn: doSpawn });

  const proof = {
    ok: true,
    action: 'sessions.open',
    dryRun: effectiveDry,
    spawn: doSpawn,
    host,
    repo,
    workspaceKey: dshWorkspaceKey(repo),
    sessionsRoot: dshSessionsRoot(repo),
    count: sessions.length,
    titles: sessions.map((s) => s.label),
    registryPath: path.join(td, 'opened-sessions.json'),
    slotRoot: path.join(dshSessionsRoot(repo), 'project-team'),
    sync,
    launch,
    sessionTitles: {
      plugin: '@deepseek-ai/dsh-experimental-session-titles-bundle',
      note: 'Live rename needs a running DSH session; we pin titles via title.txt + host window titles',
    },
  };

  fs.writeFileSync(
    path.join(td, 'open-sessions-proof.json'),
    JSON.stringify(proof, null, 2) + '\n',
  );
  return proof;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    console.log(`open-sessions.mjs [--repo path] [--host dsh|cursor|both] [--dry-run] [--spawn] [--ids a,b]`);
    return;
  }
  const repo = findRepo(argVal(args, '--repo') || process.cwd());
  const host = argVal(args, '--host') || 'both';
  const dryRun = args.includes('--dry-run');
  const spawn = args.includes('--spawn') || !dryRun;
  const ids = (argVal(args, '--ids') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const proof = openSessions(repo, {
    host,
    dryRun,
    spawn: dryRun ? false : spawn,
    ids: ids.length ? ids : null,
  });
  console.log(JSON.stringify(proof, null, 2));
  if (!proof.ok) process.exitCode = 2;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) main();
