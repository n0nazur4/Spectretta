#!/usr/bin/env node
/**
 * Install host adapter block and/or skill package.
 *
 *   node adapters/_install.mjs --host <host> --repo <product-repo>
 *   node adapters/_install.mjs --host <host> --skill [pm|project-team|schlenk|slk]
 *   node adapters/_install.mjs --skill pm                 # link pm into all known host skills dirs
 *   node adapters/_install.mjs --host <host> --repo <r> --skill pm
 *   node adapters/_install.mjs --upgrade --repo <product> [--pm-cli <cli>] [--rollback] [--dry-run]
 *
 * --skill aliases (pm|project-team|schlenk|slk) always deploy as a single folder name `pm`.
 * Stale alias junctions that point at this package's skill/ are pruned; custom skill dirs are kept.
 *
 * Hosts: generic | cursor | codex | claude-code | zcode | dsh | antigravity
 *
 * --upgrade installs a dual-CLI bridge for existing product repos (keeps legacy tools + D-024/D-025).
 * It does not overwrite board JSON. Prefer this over copying skill/scripts into .team/tools.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pmRoot = path.resolve(here, '..');
const skillSrc = path.join(pmRoot, 'skill');
const DEFAULT_SKILL = 'pm';
const SKILL_ALIASES = new Set(['pm', 'project-team', 'schlenk', 'slk']);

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

const HOSTS = {
  generic: {
    file: 'AGENTS.md',
    snippet: 'generic/AGENTS.snippet.md',
    skillsDir: null,
  },
  cursor: {
    file: 'AGENTS.md',
    snippet: 'cursor/AGENTS.snippet.md',
    skillsDir: () => path.join(os.homedir(), '.cursor', 'skills'),
  },
  codex: {
    file: 'AGENTS.md',
    snippet: 'codex/AGENTS.snippet.md',
    skillsDir: () => path.join(os.homedir(), '.codex', 'skills'),
  },
  'claude-code': {
    file: 'CLAUDE.md',
    snippet: 'claude-code/CLAUDE.snippet.md',
    skillsDir: () => path.join(os.homedir(), '.claude', 'skills'),
  },
  zcode: {
    file: 'AGENTS.md',
    snippet: 'zcode/AGENTS.snippet.md',
    skillsDir: () => path.join(os.homedir(), '.zcode', 'skills'),
  },
  dsh: {
    file: 'AGENTS.md',
    snippet: 'dsh/AGENTS.snippet.md',
    skillsDir: () => path.join(os.homedir(), '.dsh', 'skills'),
  },
  antigravity: {
    file: 'AGENTS.md',
    snippet: 'antigravity/AGENTS.snippet.md',
    skillsDir: () => path.join(os.homedir(), '.agents', 'skills'),
  },
};

function usage() {
  console.error(`Usage:
  node adapters/_install.mjs --skill pm
  node adapters/_install.mjs --host <${Object.keys(HOSTS).join('|')}> [--repo <path>] [--skill [pm|project-team|schlenk|slk]]
  node adapters/_install.mjs --upgrade --repo <path> [--pm-cli <cli>] [--rollback] [--dry-run] [--json]`);
}

function resolveSkillName(raw) {
  if (raw === true || raw === undefined) return DEFAULT_SKILL;
  if (typeof raw === 'string' && SKILL_ALIASES.has(raw)) return DEFAULT_SKILL;
  console.error(`Unknown skill name: ${raw} (expected pm|project-team|schlenk|slk → installs as ${DEFAULT_SKILL})`);
  process.exit(2);
}

function sameSkillTarget(candidate) {
  try {
    return fs.realpathSync(candidate) === fs.realpathSync(skillSrc);
  } catch {
    return false;
  }
}

/** Drop alias junctions that point at this package; keep custom dirs and unrelated links. */
function pruneAliasLinks(skillsRoot, keepName = DEFAULT_SKILL) {
  const removed = [];
  for (const alias of SKILL_ALIASES) {
    if (alias === keepName) continue;
    const dest = path.join(skillsRoot, alias);
    const st = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (!st) continue;
    if (!st.isSymbolicLink()) {
      console.log(`[adapters] keep custom skill dir ${dest}`);
      continue;
    }
    if (!sameSkillTarget(dest)) {
      console.log(`[adapters] keep unrelated link ${dest}`);
      continue;
    }
    fs.unlinkSync(dest);
    removed.push(dest);
    console.log(`[adapters] pruned alias junction ${dest}`);
  }
  return removed;
}

function writeSnippet(host, repo) {
  const conf = HOSTS[host];
  const snippetPath = path.join(here, conf.snippet);
  const target = path.join(repo, conf.file);
  const marker = `<!-- project-team-pm:${host}:begin -->`;
  const endMarker = `<!-- project-team-pm:${host}:end -->`;
  const installedRoot = pmRoot.split(path.sep).join('/');
  let snippet = fs.readFileSync(snippetPath, 'utf8')
    .replace(/[a-z]:\/(?:[^/`\r\n]+\/)*(?:project-team-pm|schlenk)(?=[/`])/gi, () => installedRoot);
  snippet = `${marker}\n${snippet.trim()}\n${endMarker}\n`;
  let existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
  if (existing.includes(marker)) {
    existing = existing.replace(new RegExp(`${marker}[\\s\\S]*?${endMarker}\\n?`), snippet);
  } else {
    existing = existing.trimEnd() + (existing ? '\n\n' : '') + snippet;
  }
  fs.writeFileSync(target, existing, 'utf8');
  console.log(`[adapters] wrote ${host} block → ${target}`);
}

function linkSkillDir(dest) {
  const existing = fs.lstatSync(dest, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isSymbolicLink()) {
      throw new Error(`Existing skill at ${dest} is a regular file or directory. Move it to a backup before linking this package.`);
    }
    fs.unlinkSync(dest);
  }
  fs.symlinkSync(skillSrc, dest, process.platform === 'win32' ? 'junction' : 'dir');
  console.log(`[adapters] skill junction ${dest} → ${skillSrc}`);
  return dest;
}

function deploySkill(host, skillName = DEFAULT_SKILL) {
  const conf = HOSTS[host];
  if (!conf.skillsDir) {
    console.log(`[adapters] ${host}: no global skills dir (CLI-only); skip --skill`);
    return null;
  }
  const root = conf.skillsDir();
  fs.mkdirSync(root, { recursive: true });
  const dest = path.join(root, skillName);
  const linked = linkSkillDir(dest);
  pruneAliasLinks(root, skillName);
  return linked;
}

function deploySkillAllHosts(skillName) {
  const linked = [];
  for (const host of Object.keys(HOSTS)) {
    const dest = deploySkill(host, skillName);
    if (dest) linked.push(dest);
  }
  return linked;
}

const opts = parseArgs(process.argv.slice(2));
const host = opts.host || (opts._[0] && HOSTS[opts._[0]] ? opts._[0] : undefined);
const wantSkill = opts.skill !== undefined;
const skillName = wantSkill ? resolveSkillName(opts.skill) : DEFAULT_SKILL;
const wantRepo = opts.repo || opts._[1];
const wantUpgrade = Boolean(opts.upgrade || opts.rollback);

if (wantUpgrade) {
  if (!wantRepo) {
    usage();
    console.error('--upgrade/--rollback requires --repo <product>');
    process.exit(2);
  }
  const upgradeCli = path.join(here, 'project-upgrade.mjs');
  const args = [upgradeCli, '--repo', path.resolve(wantRepo)];
  if (opts.rollback) args.push('--rollback');
  if (opts['dry-run']) args.push('--dry-run');
  if (opts.json) args.push('--json');
  if (opts['pm-cli']) args.push('--pm-cli', opts['pm-cli']);
  const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

if (!wantSkill && !wantRepo) {
  usage();
  console.error('Provide --repo <product> and/or --skill [pm] (or --upgrade --repo)');
  process.exit(2);
}

if (wantRepo && !host) {
  usage();
  console.error('--repo requires --host (unless using --upgrade)');
  process.exit(2);
}

if (wantRepo) writeSnippet(host, path.resolve(wantRepo));

if (wantSkill) {
  if (host) {
    deploySkill(host, skillName);
  } else {
    deploySkillAllHosts(skillName);
  }
}
