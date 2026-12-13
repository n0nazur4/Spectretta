/**
 * Spawn real DSH / Cursor host windows for named team sessions.
 * Used by adapters/dsh/open-sessions.mjs and team run --spawn.
 *
 * DSH exe discovery (no sole hardcode):
 *   1. TEAM_DSH_EXE / DSH_EXE / DSH_NEXT_EXE env
 *   2. well-known install candidates (if present)
 *   3. null + diagnostic when missing
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { exclusiveSuffix, isRouterPack } from './exclusive-pack.mjs';

/** Optional known installs — last-resort candidates, not required. */
const KNOWN_DSH_CANDIDATES = [
  path.join('E:', '06_Software', 'DSH_NEXT', 'DSH NEXT', 'DSH NEXT.exe'),
  path.join('E:', '06_Software', 'dsh', 'DSH Desktop', 'DSH Desktop.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'DSH NEXT', 'DSH NEXT.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'DSH Desktop', 'DSH Desktop.exe'),
];

/** Match ~/.dsh/sessions workspace folder naming. */
export function dshWorkspaceKey(repoAbs) {
  const abs = path.resolve(repoAbs);
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(abs);
  if (!drive) {
    return `--${abs.replace(/[\\/]+/g, '-').replace(/^-|-$/g, '')}--`;
  }
  const rest = drive[2].replace(/[\\/]+/g, '-');
  return `--${drive[1]}-${rest}--`;
}

export function dshSessionsRoot(repoAbs) {
  return path.join(os.homedir(), '.dsh', 'sessions', dshWorkspaceKey(repoAbs));
}

export function findCursorBin() {
  const r = spawnSync('where.exe', ['cursor'], { encoding: 'utf8', windowsHide: true });
  const line = (r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  return line || 'cursor';
}

export function resolveDshCandidates() {
  const fromEnv = [
    process.env.TEAM_DSH_EXE,
    process.env.DSH_EXE,
    process.env.DSH_NEXT_EXE,
  ].filter(Boolean);
  const list = [...fromEnv, ...KNOWN_DSH_CANDIDATES.filter(Boolean)];
  // de-dupe preserving order
  const seen = new Set();
  const out = [];
  for (const p of list) {
    const n = path.normalize(p);
    if (seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    out.push(n);
  }
  return out;
}

export function findDshApp() {
  for (const exe of resolveDshCandidates()) {
    if (!exe || !fs.existsSync(exe)) continue;
    const fromEnv =
      exe === process.env.TEAM_DSH_EXE ||
      exe === process.env.DSH_EXE ||
      exe === process.env.DSH_NEXT_EXE;
    const kind = fromEnv
      ? 'env'
      : /DSH NEXT/i.test(exe)
        ? 'dsh-next'
        : /DSH Desktop/i.test(exe)
          ? 'dsh-desktop'
          : 'dsh';
    return { exe, kind };
  }
  return null;
}

export function dshAppDiagnostic() {
  const candidates = resolveDshCandidates().map((exe) => ({
    exe,
    exists: fs.existsSync(exe),
  }));
  return {
    found: findDshApp(),
    candidates,
    hint: 'Set TEAM_DSH_EXE to the DSH NEXT/Desktop .exe path if discovery fails.',
  };
}

function writeUtf8(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

/**
 * Materialize named session packs under repo + ~/.dsh/sessions/<ws>/project-team/
 * Honest name: 工作包 / 物化 — not "created a native DSH child session".
 */
export function materializeSessionPacks(repo, sessions, { promptExtra = '', host = '', registry: recordRegistry = true } = {}) {
  const teamOpen = path.join(repo, '.team', 'dsh-open');
  const wsRoot = dshSessionsRoot(repo);
  const slotRoot = path.join(wsRoot, 'project-team');
  fs.mkdirSync(teamOpen, { recursive: true });
  fs.mkdirSync(slotRoot, { recursive: true });

  const opened = [];
  for (const s of sessions) {
    const title = s.label || s.id;
    const head = [
      `# ${title}`,
      '',
      `> project-team 工作包 · id=${s.id} · role=${s.role || ''}`,
      '',
      s.promptHint || '',
      promptExtra ? `\n${promptExtra}\n` : '',
    ].join('\n');
    const closing = isRouterPack(s.role)
      ? '读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。'
      : exclusiveSuffix(head, { role: s.role, host });
    const prompt = `${head.trimEnd()}\n\n${closing}\n`;

    const localMd = path.join(teamOpen, `${s.id}.md`);
    writeUtf8(localMd, prompt);

    const slot = path.join(slotRoot, s.id);
    fs.mkdirSync(slot, { recursive: true });
    writeUtf8(path.join(slot, 'title.txt'), `${title}\n`);
    writeUtf8(path.join(slot, 'PROMPT.md'), prompt);
    writeUtf8(
      path.join(slot, 'meta.json'),
      JSON.stringify(
        {
          id: s.id,
          title,
          role: s.role,
          repo,
          createdAt: new Date().toISOString(),
          source: 'project-team-pm open-sessions',
          kind: 'work-pack',
          sessionTitlesPlugin: 'dsh-experimental-session-titles-bundle',
        },
        null,
        2,
      ) + '\n',
    );

    const wsFile = path.join(repo, '.team', 'cursor-sessions', `${s.id}.code-workspace`);
    writeUtf8(
      wsFile,
      JSON.stringify(
        {
          folders: [{ name: `【${title}】`, path: repo }],
          settings: {
            'window.title': `【${title}】 · ${path.basename(repo)}`,
            'window.titleSeparator': ' · ',
          },
        },
        null,
        2,
      ) + '\n',
    );

    opened.push({
      id: s.id,
      title,
      role: s.role,
      promptFile: localMd,
      dshSlot: slot,
      cursorWorkspace: wsFile,
    });
  }

  const registry = {
    version: 1,
    repo,
    workspaceKey: dshWorkspaceKey(repo),
    sessionsRoot: wsRoot,
    generatedAt: new Date().toISOString(),
    kind: 'work-pack',
    sessions: opened,
  };
  if (recordRegistry) {
    writeUtf8(path.join(slotRoot, 'open-registry.json'), JSON.stringify(registry, null, 2) + '\n');
    writeUtf8(path.join(repo, '.team', 'opened-sessions.json'), JSON.stringify(registry, null, 2) + '\n');
  }
  return registry;
}

function spawnDetached(command, args, { cwd, env, shell = false } = {}) {
  const useShell =
    shell ||
    (process.platform === 'win32' && /\.(cmd|bat)$/i.test(String(command)));
  const child = spawn(command, args, {
    cwd,
    env: env || process.env,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    shell: useShell,
  });
  child.unref();
  return { pid: child.pid, command, args, shell: useShell };
}

/**
 * Launch Windows Terminal tabs titled with session labels (DSH fan-out surface).
 */
export function spawnWtTabs(repo, packs) {
  const wt = spawnSync('where.exe', ['wt'], { encoding: 'utf8', windowsHide: true });
  const wtPath = (wt.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  if (!wtPath) return { ok: false, reason: 'wt_not_found', launches: [] };

  const launches = [];
  const overview = path.join(repo, '.team', 'SESSIONS.md');
  const args = ['-w', '0', 'nt', '--title', 'project-team · sessions', '-d', repo];
  for (const p of packs) {
    args.push(
      ';',
      'nt',
      '--title',
      p.title,
      '-d',
      repo,
      'pwsh',
      '-NoProfile',
      '-Command',
      `Write-Host 'SESSION: ${p.title}'; Write-Host 'Prompt: ${p.promptFile}'; if (Test-Path '${p.promptFile}') { Get-Content -LiteralPath '${p.promptFile}' -TotalCount 20 }; Write-Host ''; Write-Host 'DSH slot: ${p.dshSlot}'; Write-Host 'Open DSH NEXT / paste or @ this prompt. Title plugin: session-titles.';`,
    );
  }
  try {
    const launched = spawnDetached(wtPath, args, { cwd: repo });
    launches.push({ host: 'windows-terminal', ...launched, tabs: packs.map((p) => p.title) });
    return { ok: true, launches, overview };
  } catch (e) {
    return { ok: false, reason: e.message, launches };
  }
}

export function spawnDshApp(repo) {
  const app = findDshApp();
  if (!app) {
    return { ok: false, reason: 'dsh_app_not_found', diagnostic: dshAppDiagnostic() };
  }
  try {
    const launched = spawnDetached(app.exe, [], { cwd: repo });
    return { ok: true, ...launched, kind: app.kind };
  } catch (e) {
    return { ok: false, reason: e.message, diagnostic: dshAppDiagnostic() };
  }
}

export function spawnCursorWorkspaces(packs, { limit = 4 } = {}) {
  const bin = findCursorBin();
  const launches = [];
  for (const p of packs.slice(0, limit)) {
    if (!fs.existsSync(p.cursorWorkspace)) continue;
    try {
      const launched = spawnDetached(bin, ['-n', p.cursorWorkspace], {
        cwd: path.dirname(p.cursorWorkspace),
      });
      launches.push({ host: 'cursor', title: p.title, workspace: p.cursorWorkspace, ...launched });
    } catch (e) {
      launches.push({ host: 'cursor', title: p.title, ok: false, reason: e.message });
    }
  }
  return { ok: launches.some((l) => l.pid), launches };
}

/**
 * Best-effort UIAutomation: rename console/host windows whose title we control via wt --title.
 */
export function uiaTitleProof(packs) {
  if (process.platform !== 'win32') return { attempted: false, reason: 'not_win32' };
  const titles = packs.map((p) => p.title);
  const ps = `
$titles = @(${titles.map((t) => `'${String(t).replace(/'/g, "''")}'`).join(',')})
Add-Type -AssemblyName UIAutomationClient -ErrorAction SilentlyContinue | Out-Null
$found = @()
foreach ($t in $titles) {
  $p = Get-Process | Where-Object { $_.MainWindowTitle -and ($_.MainWindowTitle -like "*$t*") } | Select-Object -First 1
  if ($p) { $found += [pscustomobject]@{ title=$t; process=$p.ProcessName; hwnd=[int]$p.MainWindowHandle } }
}
$found | ConvertTo-Json -Compress
`;
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
  let windows = [];
  try {
    const raw = (r.stdout || '').trim();
    if (raw) windows = JSON.parse(raw);
    if (windows && !Array.isArray(windows)) windows = [windows];
  } catch {
    windows = [];
  }
  return {
    attempted: true,
    exit: r.status,
    matched: windows.length,
    windows,
    note: 'wt --title sets names; UIAutomation enumerates matching MainWindowTitle',
  };
}

/**
 * Open hosts for session packs.
 * @param {'dsh'|'cursor'|'both'} host
 * @param {boolean} spawn whether to actually launch processes
 */
export function openHosts(repo, registry, { host = 'both', spawn: doSpawn = true } = {}) {
  const packs = registry.sessions || [];
  const result = {
    repo,
    host,
    spawn: doSpawn,
    materialize: true,
    kind: 'work-pack',
    registryPath: path.join(repo, '.team', 'opened-sessions.json'),
    launches: {},
  };
  if (!doSpawn) {
    result.launches = { skipped: true, reason: 'dry-run / no-spawn' };
    return result;
  }

  if (host === 'dsh' || host === 'both') {
    result.launches.dshApp = spawnDshApp(repo);
    result.launches.wt = spawnWtTabs(repo, packs);
    result.launches.uia = uiaTitleProof(packs);
  }
  if (host === 'cursor' || host === 'both') {
    result.launches.cursor = spawnCursorWorkspaces(packs);
  }
  return result;
}
