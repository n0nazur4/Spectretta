#!/usr/bin/env node
/**
 * Consume / export .team/sessions.json for DSH (degraded path).
 *
 * DSH has no reliable "create named sub-session by title" CLI/API on this host.
 * This script makes sessions.json automatically consumable:
 *   - export: rewrite manifest from board (+ optional markdown checklist)
 *   - sync:   copy/link manifest into ~/.dsh/... consumer dir + emit open-hints
 *   - status: print what would be opened
 *
 * Usage:
 *   node adapters/dsh/sync-sessions.mjs export [--repo <path>]
 *   node adapters/dsh/sync-sessions.mjs sync   [--repo <path>] [--out <dir>]
 *   node adapters/dsh/sync-sessions.mjs status [--repo <path>]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { writeSessionsManifest } from '../../src/sessions-from-board.mjs';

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

function loadOrRefresh(teamDir) {
  const board = path.join(teamDir, 'board.json');
  if (!fs.existsSync(board)) throw new Error(`no board at ${board}`);
  return writeSessionsManifest(teamDir);
}

function writeChecklist(teamDir, manifest) {
  const lines = [
    '# DSH 会话清单（sessions.json 自动导出）',
    '',
    '> 宿主无「按标题创建子会话」API 时：决策者会话读本清单扇出；勿让用户粘贴。',
    '',
    '| id | label | role | state |',
    '|---|---|---|---|',
    ...manifest.sessions.map(
      (s) => `| ${s.id} | ${s.label} | ${s.role} | ${s.state} |`,
    ),
    '',
    '## promptHint',
    ...manifest.sessions.map((s) => `### ${s.label}\n\n${s.promptHint}\n`),
  ];
  const out = path.join(teamDir, 'SESSIONS.md');
  fs.writeFileSync(out, lines.join('\n') + '\n', 'utf8');
  return out;
}

function consumerDir(repoName) {
  return path.join(os.homedir(), '.dsh', 'project-team-sessions', repoName);
}

function cmdExport(repo) {
  const td = path.join(repo, '.team');
  const manifest = loadOrRefresh(td);
  const md = writeChecklist(td, manifest);
  console.log(
    JSON.stringify(
      { action: 'export', repo, sessions: manifest.sessions.length, sessionsJson: path.join(td, 'sessions.json'), checklist: md },
      null,
      2,
    ),
  );
}

function cmdSync(repo, outDir) {
  const td = path.join(repo, '.team');
  const manifest = loadOrRefresh(td);
  const md = writeChecklist(td, manifest);
  const dest = outDir || consumerDir(path.basename(repo));
  fs.mkdirSync(dest, { recursive: true });
  const destJson = path.join(dest, 'sessions.json');
  const destMd = path.join(dest, 'SESSIONS.md');
  fs.copyFileSync(path.join(td, 'sessions.json'), destJson);
  fs.copyFileSync(md, destMd);
  const hints = {
    version: 1,
    repo,
    generatedAt: new Date().toISOString(),
    nativeApi: false,
    note: 'DSH: no create-by-title API; open/align sessions using labels below',
    openHints: manifest.sessions.map((s) => ({
      id: s.id,
      title: s.label,
      role: s.role,
      firstMessage: s.promptHint,
    })),
  };
  const hintsPath = path.join(dest, 'open-hints.json');
  fs.writeFileSync(hintsPath, JSON.stringify(hints, null, 2) + '\n');
  console.log(
    JSON.stringify(
      { action: 'sync', repo, dest, sessions: manifest.sessions.length, hintsPath, nativeApi: false },
      null,
      2,
    ),
  );
}

function cmdStatus(repo) {
  const td = path.join(repo, '.team');
  const p = path.join(td, 'sessions.json');
  if (!fs.existsSync(p)) {
    console.log(JSON.stringify({ ok: false, reason: 'no_sessions_json', hint: 'team init / sessions' }, null, 2));
    process.exitCode = 2;
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(p, 'utf8'));
  console.log(
    JSON.stringify(
      {
        ok: true,
        nativeApi: false,
        sessions: manifest.sessions?.length || 0,
        labels: (manifest.sessions || []).map((s) => s.label),
        path: p,
        syncCmd: `node ${path.join(__dirname, 'sync-sessions.mjs')} sync --repo ${repo}`,
      },
      null,
      2,
    ),
  );
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] || 'status';
  const repo = findRepo(argVal(args, '--repo') || process.cwd());
  const out = argVal(args, '--out');
  if (cmd === 'export') return cmdExport(repo);
  if (cmd === 'sync') return cmdSync(repo, out || undefined);
  if (cmd === 'status') return cmdStatus(repo);
  console.error(`usage: sync-sessions.mjs export|sync|status [--repo path] [--out dir]`);
  process.exitCode = 1;
}

main();
