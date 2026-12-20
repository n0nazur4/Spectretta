#!/usr/bin/env node
/**
 * schlenk-dual-cli-bridge
 *
 * Non-destructive dual-CLI entry for existing product repos.
 * - PM command family → Schlenk / control-plane CLI
 * - Legacy command family → .team/tools/team.legacy.mjs (keeps D-024/D-025)
 * - Never migrates or overwrites board JSON files
 *
 * status is ambiguous across boards: require --pm or --local (aliases: --board pm|local).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BRIDGE_MARK = 'schlenk-dual-cli-bridge';
const here = path.dirname(fileURLToPath(import.meta.url));
const toolsDir = here;
const teamDir = path.resolve(here, '..');
const repoRoot = path.resolve(teamDir, '..');

const PM_FAMILY = new Set([
  'rules', 'hosts', 'ticket', 'modules', 'intake', 'scan', 'decide', 'confirm',
  'plan', 'takeover', 'git', 'distill', 'siphon', 'router', 'flasks', 'wt',
  'inbox', 'atlas', 'fanout', 'cooldowns', 'telemetry', 'wait', 'deliver',
  'sessions', 'run', 'parallel', 'add', 'lease-acquire', 'lease-release',
  'integrate-enqueue', 'integrate-run',
]);

const LEGACY_FAMILY = new Set([
  'task', 'bulletin', 'doctor', 'manager', 'link', 'renew', 'release',
  'report', 'integrate', 'reject', 'close', 'reopen', 'clean', 'arbitrate',
  'cr', 'dispatch',
]);

const AMBIGUOUS = new Set([
  'status', 'note', 'claim', 'submit', 'engage', 'init', 'accept', 'handoff',
]);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function resolvePmCli() {
  const env = process.env.TEAM_PM_CLI || process.env.SCHLENK_CLI;
  if (env && fs.existsSync(env)) return path.resolve(env);

  const bridge = readJson(path.join(toolsDir, 'bridge.json'));
  if (bridge?.pmCli && fs.existsSync(bridge.pmCli)) return path.resolve(bridge.pmCli);

  const cfg = readJson(path.join(teamDir, 'config.json'));
  const fromCfg = cfg?.controlPlane?.cli;
  if (fromCfg && fs.existsSync(fromCfg)) return path.resolve(fromCfg);

  console.error(`[${BRIDGE_MARK}] PM CLI not found. Set TEAM_PM_CLI or controlPlane.cli / bridge.json pmCli.`);
  process.exit(2);
}

function resolveLegacyCli() {
  const bridge = readJson(path.join(toolsDir, 'bridge.json'));
  const candidate = bridge?.legacyCli
    ? path.resolve(repoRoot, bridge.legacyCli)
    : path.join(toolsDir, 'team.legacy.mjs');
  if (!fs.existsSync(candidate)) {
    console.error(`[${BRIDGE_MARK}] legacy CLI missing: ${candidate}`);
    process.exit(2);
  }
  return candidate;
}

function stripBoardFlags(argv) {
  const out = [];
  let board = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pm') { board = 'pm'; continue; }
    if (a === '--local' || a === '--legacy') { board = 'local'; continue; }
    if (a === '--board') {
      const v = argv[i + 1];
      if (v && !v.startsWith('--')) {
        board = v === 'legacy' ? 'local' : v;
        i++;
        continue;
      }
    }
    if (a.startsWith('--board=')) {
      const v = a.slice('--board='.length);
      board = v === 'legacy' ? 'local' : v;
      continue;
    }
    out.push(a);
  }
  return { argv: out, board };
}

function inferBoard(cmd, argv) {
  if (cmd === 'init' && argv.includes('--tools-only')) return 'local';
  if (argv.includes('--node')) return 'pm';
  if (argv.includes('--token')) return 'local';
  if (cmd === 'claim' || cmd === 'submit' || cmd === 'accept' || cmd === 'handoff') {
    // Legacy tickets are T-NNN; PM claim/submit use --node.
    const idIdx = argv.indexOf('--id');
    if (idIdx >= 0 && argv[idIdx + 1] && /^T-\d+/i.test(argv[idIdx + 1])) return 'local';
  }
  return null;
}

function run(cli, argv) {
  const r = spawnSync(process.execPath, [cli, ...argv], {
    stdio: 'inherit',
    cwd: process.cwd(),
    env: process.env,
  });
  process.exit(r.status ?? 1);
}

function usageAmbiguous(cmd) {
  console.error(`[${BRIDGE_MARK}] STATUS_AMBIGUOUS: "${cmd}" exists on both PM and legacy boards.`);
  console.error(`  Use: node .team/tools/team.mjs ${cmd} --pm …`);
  console.error(`    or: node .team/tools/team.mjs ${cmd} --local …`);
  console.error(`  PM board: .team/board.json + tickets.json · Legacy board: .team/local/board.json`);
  console.error(`  Never copy Schlenk skill/scripts over team.legacy.mjs (keeps D-024/D-025).`);
  process.exit(2);
}

function main() {
  const raw = process.argv.slice(2);
  const cmd = raw[0];
  if (!cmd || cmd === '-h' || cmd === '--help') {
    console.log(`team (dual-CLI bridge)
  PM family:     rules|ticket|modules|hosts|intake|scan|decide|… → Schlenk CLI
  Legacy family: task|bulletin|doctor|link|claim(--token)|… → team.legacy.mjs
  Ambiguous:     status|note|claim|submit|engage|init|accept|handoff
                 require --pm / --local (or --board pm|local), except:
                 init --tools-only → legacy; --node → pm; --token / --id T-N → legacy
`);
    process.exit(0);
  }

  const { argv: rest, board: flagBoard } = stripBoardFlags(raw.slice(1));
  const forwarded = [cmd, ...rest];

  if (PM_FAMILY.has(cmd)) return run(resolvePmCli(), forwarded);
  if (LEGACY_FAMILY.has(cmd)) return run(resolveLegacyCli(), forwarded);

  if (AMBIGUOUS.has(cmd)) {
    const board = flagBoard || inferBoard(cmd, rest);
    if (board === 'pm') return run(resolvePmCli(), forwarded);
    if (board === 'local') return run(resolveLegacyCli(), forwarded);
    // status always requires an explicit board when both CLIs exist
    if (cmd === 'status' || cmd === 'note' || cmd === 'engage') return usageAmbiguous(cmd);
    // claim/submit/accept/handoff/init without cues → ambiguous
    return usageAmbiguous(cmd);
  }

  // Forward-compat: unknown verbs go to PM; legacy-only verbs should be listed above.
  return run(resolvePmCli(), forwarded);
}

main();
