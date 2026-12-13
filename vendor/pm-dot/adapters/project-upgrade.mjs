#!/usr/bin/env node
/**
 * Non-destructive dual-CLI project upgrade.
 *
 *   node adapters/project-upgrade.mjs --repo <product> [--pm-cli <path>] [--dry-run] [--json]
 *   node adapters/project-upgrade.mjs --repo <product> --rollback [--dry-run]
 *
 * Preserves legacy `.team/tools/team.mjs` (incl. D-024/D-025) as `team.legacy.mjs`,
 * installs a command-family bridge as the project entry, and never touches board JSON.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const pmRoot = path.resolve(here, '..');
const bridgeTemplate = path.join(here, 'templates', 'team-bridge.mjs');
const BRIDGE_MARK = 'schlenk-dual-cli-bridge';
const PKG = JSON.parse(fs.readFileSync(path.join(pmRoot, 'package.json'), 'utf8'));

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const n = argv[i + 1];
      if (!n || n.startsWith('--')) out[k] = true;
      else { out[k] = n; i++; }
    } else out._.push(a);
  }
  return out;
}

function usage() {
  console.error(`Usage:
  node adapters/project-upgrade.mjs --repo <product> [--pm-cli <cli>] [--dry-run] [--json]
  node adapters/project-upgrade.mjs --repo <product> --rollback [--dry-run] [--json]`);
}

function sha256File(file) {
  if (!fs.existsSync(file)) return null;
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function findRepo(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.team'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function boardFingerprints(teamDir) {
  const files = [
    'board.json',
    'tickets.json',
    'modules.json',
    path.join('local', 'board.json'),
  ];
  const out = {};
  for (const rel of files) {
    const abs = path.join(teamDir, rel);
    out[rel] = {
      exists: fs.existsSync(abs),
      size: fs.existsSync(abs) ? fs.statSync(abs).size : 0,
      sha256: sha256File(abs),
    };
  }
  return out;
}

function isBridge(file) {
  if (!fs.existsSync(file)) return false;
  const head = fs.readFileSync(file, 'utf8').slice(0, 400);
  return head.includes(BRIDGE_MARK);
}

function isLegacyCli(file) {
  if (!fs.existsSync(file)) return false;
  if (isBridge(file)) return false;
  const text = fs.readFileSync(file, 'utf8');
  return /case\s+['"]task['"]/.test(text) || /UNKNOWN_CMD/.test(text);
}

function resolvePmCli(repo, explicit) {
  if (explicit) {
    const p = path.resolve(explicit);
    if (!fs.existsSync(p)) throw new Error(`pm-cli not found: ${p}`);
    return p;
  }
  if (process.env.TEAM_PM_CLI && fs.existsSync(process.env.TEAM_PM_CLI)) {
    return path.resolve(process.env.TEAM_PM_CLI);
  }
  const cfg = readJson(path.join(repo, '.team', 'config.json'));
  if (cfg?.controlPlane?.cli && fs.existsSync(cfg.controlPlane.cli)) {
    return path.resolve(cfg.controlPlane.cli);
  }
  const bundled = path.join(pmRoot, 'bin', 'team.mjs');
  if (fs.existsSync(bundled)) return bundled;
  throw new Error('Cannot resolve PM CLI; pass --pm-cli');
}

function writeBridgeFiles({ toolsDir, pmCli, dryRun }) {
  const bridgePath = path.join(toolsDir, 'team.mjs');
  const metaPath = path.join(toolsDir, 'bridge.json');
  const template = fs.readFileSync(bridgeTemplate, 'utf8');
  const meta = {
    schemaVersion: 1,
    kind: 'dual-cli-bridge',
    mark: BRIDGE_MARK,
    version: PKG.version,
    pmCli: pmCli.split(path.sep).join('/'),
    legacyCli: '.team/tools/team.legacy.mjs',
    upgradedAt: new Date().toISOString(),
    boardsUntouched: true,
  };
  if (!dryRun) {
    fs.writeFileSync(bridgePath, template, 'utf8');
    fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  }
  return { bridgePath, metaPath, meta };
}

function upgradeRepo(repo, { pmCli, dryRun }) {
  const teamDir = path.join(repo, '.team');
  const toolsDir = path.join(teamDir, 'tools');
  const entry = path.join(toolsDir, 'team.mjs');
  const legacy = path.join(toolsDir, 'team.legacy.mjs');
  const beforeBoards = boardFingerprints(teamDir);

  if (!fs.existsSync(toolsDir)) {
    return {
      ok: false,
      code: 'NO_TOOLS',
      message: 'No .team/tools; nothing to bridge. Use schlenk init for new PM projects.',
      beforeBoards,
    };
  }

  if (isBridge(entry) && fs.existsSync(legacy)) {
    const written = writeBridgeFiles({ toolsDir, pmCli, dryRun });
    const afterBoards = boardFingerprints(teamDir);
    return {
      ok: true,
      action: dryRun ? 'refresh-dry-run' : 'refresh',
      idempotent: true,
      pmCli,
      legacyCli: legacy,
      ...written,
      beforeBoards,
      afterBoards,
      boardsUnchanged: JSON.stringify(beforeBoards) === JSON.stringify(afterBoards),
    };
  }

  if (!fs.existsSync(entry)) {
    return {
      ok: false,
      code: 'NO_ENTRY',
      message: 'Missing .team/tools/team.mjs',
      beforeBoards,
    };
  }

  if (!isLegacyCli(entry)) {
    return {
      ok: false,
      code: 'NOT_LEGACY',
      message: 'Current .team/tools/team.mjs does not look like a legacy board CLI; refusing to replace.',
      beforeBoards,
    };
  }

  if (fs.existsSync(legacy) && sha256File(legacy) !== sha256File(entry)) {
    // Keep existing legacy snapshot; only replace entry if it is still the legacy file.
    // If legacy already preserved and entry is still legacy content equal... handled above.
  }

  if (!dryRun) {
    if (!fs.existsSync(legacy)) {
      fs.copyFileSync(entry, legacy);
    } else if (sha256File(legacy) !== sha256File(entry) && isLegacyCli(entry)) {
      // Entry still legacy and differs from saved snapshot — keep older snapshot, backup entry.
      const bak = path.join(toolsDir, `team.legacy.bak-${Date.now()}.mjs`);
      fs.copyFileSync(entry, bak);
    }
  }

  const written = writeBridgeFiles({ toolsDir, pmCli, dryRun });
  const afterBoards = boardFingerprints(teamDir);
  return {
    ok: true,
    action: dryRun ? 'upgrade-dry-run' : 'upgrade',
    idempotent: false,
    pmCli,
    legacyCli: legacy,
    preservedLegacy: true,
    ...written,
    beforeBoards,
    afterBoards,
    boardsUnchanged: JSON.stringify(beforeBoards) === JSON.stringify(afterBoards),
  };
}

function rollbackRepo(repo, { dryRun }) {
  const teamDir = path.join(repo, '.team');
  const toolsDir = path.join(teamDir, 'tools');
  const entry = path.join(toolsDir, 'team.mjs');
  const legacy = path.join(toolsDir, 'team.legacy.mjs');
  const metaPath = path.join(toolsDir, 'bridge.json');
  const beforeBoards = boardFingerprints(teamDir);

  if (!isBridge(entry)) {
    return {
      ok: false,
      code: 'NOT_BRIDGED',
      message: 'Entry is not a dual-CLI bridge; nothing to roll back.',
      beforeBoards,
    };
  }
  if (!fs.existsSync(legacy)) {
    return {
      ok: false,
      code: 'NO_LEGACY',
      message: 'team.legacy.mjs missing; cannot roll back safely.',
      beforeBoards,
    };
  }

  if (!dryRun) {
    fs.copyFileSync(legacy, entry);
    if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath);
    // Remove preserved snapshot only when it matches the restored entry (safe cleanup).
    if (sha256File(legacy) === sha256File(entry)) fs.unlinkSync(legacy);
  }
  const afterBoards = boardFingerprints(teamDir);
  return {
    ok: true,
    action: dryRun ? 'rollback-dry-run' : 'rollback',
    removedLegacySnapshot: !dryRun,
    beforeBoards,
    afterBoards,
    boardsUnchanged: JSON.stringify(beforeBoards) === JSON.stringify(afterBoards),
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const repoArg = opts.repo || opts._[0];
  if (!repoArg || opts.help) {
    usage();
    process.exit(opts.help ? 0 : 2);
  }
  const repo = findRepo(repoArg) || path.resolve(repoArg);
  if (!fs.existsSync(path.join(repo, '.team'))) {
    console.error(`No .team under ${repo}`);
    process.exit(2);
  }

  const dryRun = Boolean(opts['dry-run']);
  let result;
  try {
    if (opts.rollback) {
      result = rollbackRepo(repo, { dryRun });
    } else {
      const pmCli = resolvePmCli(repo, opts['pm-cli']);
      result = upgradeRepo(repo, { pmCli, dryRun });
    }
  } catch (e) {
    result = { ok: false, code: 'ERROR', message: e.message || String(e) };
  }

  result.repo = repo;
  result.version = PKG.version;

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(`[project-upgrade] ${result.action} ok · repo=${repo}`);
    if (result.pmCli) console.log(`[project-upgrade] pmCli=${result.pmCli}`);
    if (result.legacyCli) console.log(`[project-upgrade] legacy=${result.legacyCli}`);
    console.log(`[project-upgrade] boardsUnchanged=${result.boardsUnchanged}`);
  } else {
    console.error(`[project-upgrade] ${result.code || 'FAIL'}: ${result.message}`);
  }

  process.exit(result.ok ? 0 : 1);
}

main();

export {
  upgradeRepo,
  rollbackRepo,
  boardFingerprints,
  isBridge,
  isLegacyCli,
  resolvePmCli,
  findRepo,
  BRIDGE_MARK,
};
