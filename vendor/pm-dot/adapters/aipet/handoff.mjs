#!/usr/bin/env node
/**
 * ai-pet handoff bridge.
 * Does NOT import ai-pet product modules (bridge-only).
 *
 * Live IPC = same contract ai-pet/src/main/handoff.js already consumes:
 *   1. Write HANDOFF-*.md (optionally under ~/.handoff/cache)
 *   2. Append absolute path to ~/.handoff/latest.txt
 * Pet UI reads handoff.latest() → transfer picker / takeover prompt.
 *
 * Meta (weekend checklist): HANDOFF embeds <!-- ai-pet-handoff:{host,engageId,briefPath,takeover} -->
 * so the pet can pick takeover by host (no hard-coded cursor).
 *
 * Usage:
 *   node adapters/aipet/handoff.mjs out --brief <path> --host <tool> --id E-001 [--dry-run|--live]
 *   node adapters/aipet/handoff.mjs in  --id E-001 [--repo <root>] [--dry-run|--live]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const LATEST = path.join(os.homedir(), '.handoff', 'latest.txt');
const CACHE = path.join(os.homedir(), '.handoff', 'cache');

function argVal(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : '';
}

function isLive(args) {
  if (args.includes('--dry-run')) return false;
  return args.includes('--live');
}

function petProcessHint() {
  if (process.platform !== 'win32') return { checked: false, running: null };
  const r = spawnSync(
    'powershell',
    ['-NoProfile', '-Command', "Get-Process -Name 'ai-pet','AI Pet','electron' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty ProcessName"],
    { encoding: 'utf8', windowsHide: true },
  );
  const name = (r.stdout || '').trim();
  return { checked: true, running: !!name, processName: name || null };
}

function ensureHandoffDirs() {
  fs.mkdirSync(path.dirname(LATEST), { recursive: true });
  fs.mkdirSync(CACHE, { recursive: true });
}

function sanitize(name) {
  return String(name || 'engage')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .slice(0, 60);
}

/** One-line takeover hint matching ai-pet handoff.js skillCall conventions. */
export function takeoverLine(host, label) {
  const h = String(host || 'generic').toLowerCase();
  const tag = sanitize(label || 'task');
  if (h === 'cursor' || h === 'gemini') return `用 takeover 技能 ${tag}`;
  if (h === 'codex' || h === 'zcode' || h === 'chatgpt') return `$takeover ${tag}`;
  if (h === 'claude' || h === 'deepseek' || h === 'dsh' || h === 'workbuddy') return `/takeover ${tag}`;
  return `接手交接 ${tag}（host=${h}）`;
}

function guessRepoFromBrief(briefPath) {
  const abs = path.resolve(briefPath);
  const parts = abs.split(path.sep);
  const idx = parts.lastIndexOf('.team');
  if (idx > 0) return parts.slice(0, idx).join(path.sep);
  return null;
}

/** Build HANDOFF md compatible with ai-pet goalOf / workspaceOf + host meta */
function writeLiveHandoff({ briefPath, id, host, repoRoot }) {
  ensureHandoffDirs();
  const brief = fs.readFileSync(briefPath, 'utf8');
  const title = sanitize(id || path.basename(path.dirname(briefPath)));
  const root = repoRoot && path.isAbsolute(repoRoot) ? repoRoot : null;
  const briefAbs = path.resolve(briefPath);
  const takeover = takeoverLine(host, id || title);
  const meta = {
    host: host || 'generic',
    engageId: id || '',
    briefPath: briefAbs.replace(/\\/g, '/'),
    takeover,
  };
  const projectMarker = root ? `<!-- ai-pet-project:${JSON.stringify({ root })} -->\n` : '';
  const handoffMarker = `<!-- ai-pet-handoff:${JSON.stringify(meta)} -->\n`;
  const body = [
    `# HANDOFF — ${title}`,
    projectMarker.trimEnd(),
    handoffMarker.trimEnd(),
    '',
    `> project-team-pm engage handoff · host=${meta.host} · id=${meta.engageId}`,
    '',
    '## Takeover',
    '',
    '```',
    takeover,
    '```',
    '',
    `BRIEF: \`${meta.briefPath}\``,
    '',
    brief,
    '',
    '## 回传',
    '完成后通知发包方执行：`team engage deliver` → `team engage in`',
    '或跑：`node adapters/aipet/handoff.mjs in --id ' + (id || 'E-xxx') + ' --live --repo <发包仓>`',
    '',
  ]
    .filter((line, i, arr) => !(line === '' && arr[i - 1] === ''))
    .join('\n');

  const target = path.join(CACHE, `HANDOFF-${title}.md`);
  fs.writeFileSync(target, body.replace(/\n{3,}/g, '\n\n'), 'utf8');
  fs.appendFileSync(LATEST, `${target}\n`, 'utf8');
  return { handoffFile: target, latestPath: LATEST, meta, takeover };
}

/**
 * Return IPC + optional repo-side RETURNED.md so engage deliver/in has a clear marker.
 */
function writeLiveReturn({ id, repoRoot }) {
  ensureHandoffDirs();
  const sid = sanitize(id);
  const target = path.join(CACHE, `HANDOFF-RETURN-${sid}.md`);
  const next = [
    `team engage deliver --id ${id}`,
    `team engage in --id ${id}`,
  ];
  const body = [
    `# HANDOFF — return ${id}`,
    '',
    `<!-- ai-pet-handoff:${JSON.stringify({ host: '', engageId: id, kind: 'return', returned: true })} -->`,
    '',
    `> project-team-pm engage return · id=${id} · **已交回**`,
    '',
    '外包切片已交回。发包方请执行（同一控制面仓）：',
    '',
    '```',
    ...next,
    '```',
    '',
  ].join('\n');
  fs.writeFileSync(target, body, 'utf8');
  fs.appendFileSync(LATEST, `${target}\n`, 'utf8');

  let returnedMarker = null;
  if (repoRoot && id) {
    const dir = path.join(repoRoot, '.team', 'engagements', sid);
    fs.mkdirSync(dir, { recursive: true });
    returnedMarker = path.join(dir, 'RETURNED.md');
    fs.writeFileSync(
      returnedMarker,
      [
        `# 已交回 · ${id}`,
        '',
        `at: ${new Date().toISOString()}`,
        '',
        '下一步：',
        '',
        '```',
        ...next,
        '```',
        '',
      ].join('\n'),
      'utf8',
    );
  }
  return {
    handoffFile: target,
    latestPath: LATEST,
    returnedMarker,
    nextSteps: next,
    note: '已交回标记已写入；请发包方 team engage deliver / in',
  };
}

function stampEngageReturned(repoRoot, id) {
  if (!repoRoot || !id) return null;
  const p = path.join(repoRoot, '.team', 'engagements.json');
  if (!fs.existsSync(p)) return null;
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
  const e = (data.items || []).find((x) => x.id === id);
  if (!e) return null;
  e.returnedAt = new Date().toISOString();
  e.history = e.history || [];
  e.history.push({ at: e.returnedAt, state: e.state, note: 'handoff return marker (已交回)' });
  fs.writeFileSync(p, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return e;
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const live = isLive(args);
  const dry = !live;

  if (cmd === 'out') {
    const brief = argVal(args, '--brief');
    const host = argVal(args, '--host') || 'generic';
    const id = argVal(args, '--id') || '';
    if (!brief || !fs.existsSync(brief)) {
      console.error('missing --brief path');
      process.exit(2);
    }
    const repoRoot = argVal(args, '--repo') || guessRepoFromBrief(brief);
    const pet = petProcessHint();
    let liveResult = null;
    if (live) {
      liveResult = writeLiveHandoff({ briefPath: brief, id, host, repoRoot });
    }
    const payload = {
      action: 'handoff.out',
      dryRun: dry,
      live: live,
      engageId: id,
      host,
      briefPath: path.resolve(brief),
      takeover: liveResult?.takeover || takeoverLine(host, id),
      handoffVia: 'ai-pet',
      ipc: live
        ? {
            kind: 'handoff.latest.txt',
            handoffFile: liveResult.handoffFile,
            latestPath: liveResult.latestPath,
            meta: liveResult.meta,
            note: 'Wrote HANDOFF + appended ~/.handoff/latest.txt (ai-pet handoff.latest contract)',
          }
        : null,
      pet,
      note: dry
        ? 'DRY-RUN: would pass brief to ai-pet via ~/.handoff/latest.txt'
        : 'LIVE: file IPC committed; open transfer in pet if running',
    };
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (cmd === 'in') {
    const id = argVal(args, '--id');
    const repoRoot = argVal(args, '--repo') || '';
    const pet = petProcessHint();
    let liveResult = null;
    let engage = null;
    if (live) {
      liveResult = writeLiveReturn({ id, repoRoot: repoRoot || null });
      engage = stampEngageReturned(repoRoot || null, id);
    }
    const payload = {
      action: 'handoff.in',
      dryRun: dry,
      live: live,
      engageId: id,
      handoffVia: 'ai-pet',
      returned: true,
      engage: engage
        ? { id: engage.id, state: engage.state, returnedAt: engage.returnedAt }
        : null,
      nextSteps: liveResult?.nextSteps || [`team engage deliver --id ${id}`, `team engage in --id ${id}`],
      ipc: live
        ? {
            kind: 'handoff.latest.txt',
            handoffFile: liveResult.handoffFile,
            latestPath: liveResult.latestPath,
            returnedMarker: liveResult.returnedMarker,
            note: liveResult.note,
          }
        : null,
      pet,
      note: dry
        ? 'DRY-RUN: would notify via latest.txt for team engage deliver/in'
        : 'LIVE: 已交回标记已写；发包方跑 team engage deliver → team engage in',
    };
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log(`ai-pet handoff
  out --brief <BRIEF.md> --host <tool> --id E-xxx [--dry-run|--live]
  in  --id E-xxx [--repo <root>] [--dry-run|--live]
Progress shell must only read: team status --json
Live IPC: ~/.handoff/latest.txt (same as ai-pet/src/main/handoff.js)
Out meta: host + engageId + briefPath + takeover one-liner
In: 已交回 marker → team engage deliver / in
`);
  process.exitCode = cmd ? 1 : 0;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirect) main();
