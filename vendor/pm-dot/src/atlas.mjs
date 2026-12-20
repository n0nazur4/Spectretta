/**
 * Schlenk Atlas (`.team/atlas.jsonl`): native lightweight codebase cognition layer.
 *
 * Design principles:
 * - Zero external dependencies, zero LLM cost for structural scan (`R` imports, `A` exports, `blob` hash).
 * - Lexicographically sorted single-line JSONL (`one file = one line`) for clean Git diffs across flasks.
 * - CRLF-invariant Git blob hashing so Windows checkouts never trigger false `stale` drift.
 * - Lazy semantic backfill (`F` role, `S` invariants) piggybacked on worker `ticket report --atlas` or
 *   updated by Main Admin via `slk atlas set`, with non-blocking advisory alerts on `distill`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { deliverableReadPath, regularFile, repoPath, scopeMatcher } from './aoci-context.mjs';
import { withStoreLock } from './store-lock.mjs';

const MAX_ATLAS_FILE_BYTES = 512 * 1024;
const MAX_NOTE_FILE_BYTES = 64 * 1024;
const MAX_SCOPED = 12;
const MAX_RELATED = 6;
const MAX_CONTEXT = 16 * 1024;
const MAX_REFS = 12;
const MAX_API = 24;

const SOURCE_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.py', '.go', '.rs', '.c', '.cpp', '.h', '.hpp',
]);

const IGNORED_DIRS = new Set([
  '.git', '.team', 'node_modules', 'dist', 'build', 'out',
  'coverage', '.flasks', '.v2c', '.video_agent',
]);

const JS_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const C_EXTS = new Set(['.c', '.cpp', '.h', '.hpp']);
const C_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'return', 'sizeof', 'typeof', 'else']);
const utf8 = new TextDecoder('utf-8', { fatal: true });

function safeRealpath(dir) {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return path.resolve(dir);
  }
}

function oneLine(value, maxLen) {
  const text = String(value ?? '').replace(/[\x00-\x1f\x7f\u2028\u2029]/gu, ' ').trim();
  if (!text) return '';
  return text.length > maxLen ? text.slice(0, maxLen - 1) + '…' : text;
}

function isSupportedSource(rel) {
  return Boolean(rel && !rel.startsWith('.team/') && SOURCE_EXTS.has(path.extname(rel).toLowerCase()));
}

function readTextSource(realRoot, rel) {
  const target = regularFile(realRoot, rel);
  if (!target) return null;
  try {
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.size > MAX_ATLAS_FILE_BYTES) return null;
    const raw = fs.readFileSync(target);
    if (raw.includes(0)) return null;
    return utf8.decode(raw);
  } catch {
    return null;
  }
}

/**
 * Compute Git's SHA-1 blob digest after normalizing `\r\n` -> `\n`.
 * Matches `git hash-object` on LF files and eliminates Windows `autocrlf` false positives.
 */
export function computeBlobHash(root, rel) {
  const cleanRel = repoPath(rel);
  if (!cleanRel) return null;
  const text = readTextSource(safeRealpath(root), cleanRel);
  if (text === null) return null;
  const normalized = Buffer.from(text.replace(/\r\n/gu, '\n'), 'utf8');
  return createHash('sha1')
    .update(`blob ${normalized.length}\0`)
    .update(normalized)
    .digest('hex');
}

function stripComments(src, style = 'c') {
  let out = '';
  let quote = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }
    if (style === 'py') {
      if (ch === '#') {
        while (i < src.length && src[i] !== '\n') i += 1;
        continue;
      }
      if (ch === '\'' || ch === '"') {
        quote = ch;
        out += ch;
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function resolveCandidate(fileSet, cand) {
  if (!cand) return null;
  const normalized = repoPath(cand);
  if (normalized && fileSet.has(normalized)) return normalized;
  return null;
}

function resolveJsImport(rel, spec, fileSet) {
  if (!spec || (!spec.startsWith('./') && !spec.startsWith('../'))) return null;
  const dir = path.posix.dirname(rel);
  const base = path.posix.normalize(dir === '.' ? spec : path.posix.join(dir, spec));
  if (base.startsWith('../') || base === '..') return null;

  const direct = resolveCandidate(fileSet, base);
  if (direct) return direct;

  const ext = path.posix.extname(base).toLowerCase();
  const stem = ext ? base.slice(0, -ext.length) : base;
  const suffixes = ext
    ? (ext === '.js' ? ['.ts', '.tsx'] : ext === '.mjs' ? ['.mts'] : ext === '.cjs' ? ['.cts'] : [])
    : ['.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '/index.mjs', '/index.js', '/index.cjs', '/index.ts', '/index.tsx'];

  for (const s of suffixes) {
    const hit = resolveCandidate(fileSet, (ext ? stem : base) + s);
    if (hit) return hit;
  }
  return null;
}

function extractJs(rel, src, fileSet) {
  const clean = stripComments(src, 'c');
  const refs = new Set();
  const api = new Set();

  const importPatterns = [
    /\bimport\s+(?:[\s\S]*?\sfrom\s+)?['"]([^'"]+)['"]/gu,
    /\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/gu,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/gu,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/gu,
  ];
  for (const re of importPatterns) {
    for (const m of clean.matchAll(re)) {
      const target = resolveJsImport(rel, m[1], fileSet);
      if (target && target !== rel) refs.add(target);
    }
  }

  for (const m of clean.matchAll(/\bexport\s+default\s+(?:async\s+)?(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/gu)) {
    api.add(m[1]);
  }
  for (const m of clean.matchAll(/\bexport\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gu)) {
    api.add(m[1]);
  }
  for (const m of clean.matchAll(/\bexport\s*\{([^}]+)\}/gu)) {
    for (const item of m[1].split(',')) {
      const cleaned = item.replace(/^\s*type\s+/u, '').trim();
      if (!cleaned) continue;
      const parts = cleaned.split(/\s+as\s+/u);
      const name = (parts[1] || parts[0]).trim();
      if (/^[A-Za-z_$][\w$]*$/u.test(name)) api.add(name);
    }
  }
  for (const m of clean.matchAll(/\bexports\.([A-Za-z_$][\w$]*)\s*=/gu)) {
    api.add(m[1]);
  }
  for (const m of clean.matchAll(/\bmodule\.exports\s*=\s*\{([^}]+)\}/gu)) {
    for (const item of m[1].split(',')) {
      const key = item.split(':')[0].trim();
      if (/^[A-Za-z_$][\w$]*$/u.test(key)) api.add(key);
    }
  }

  return {
    R: [...refs].sort().slice(0, MAX_REFS),
    A: [...api].slice(0, MAX_API),
  };
}

function resolvePyImport(rel, modulePath, fileSet) {
  if (!modulePath) return null;
  let baseDir = '';
  let mod = modulePath;
  if (modulePath.startsWith('.')) {
    const dots = /^(\.+)(.*)$/u.exec(modulePath);
    if (!dots) return null;
    const up = dots[1].length - 1;
    let cur = path.posix.dirname(rel);
    if (cur === '.') cur = '';
    for (let i = 0; i < up; i += 1) {
      if (!cur) return null;
      cur = path.posix.dirname(cur);
      if (cur === '.') cur = '';
    }
    baseDir = cur;
    mod = dots[2].replace(/^\./u, '');
  }
  const relMod = mod ? mod.replaceAll('.', '/') : '';
  const prefix = baseDir && relMod ? `${baseDir}/${relMod}` : (baseDir || relMod);
  if (!prefix) return null;
  for (const cand of [`${prefix}.py`, `${prefix}/__init__.py`]) {
    const hit = resolveCandidate(fileSet, cand);
    if (hit && hit !== rel) return hit;
  }
  return null;
}

function extractPy(rel, src, fileSet) {
  const clean = stripComments(src, 'py');
  const refs = new Set();
  const api = new Set();
  for (const m of clean.matchAll(/^[ \t]*from[ \t]+(\.+[\w.]*|[\w.]+)[ \t]+import\b/gmu)) {
    const hit = resolvePyImport(rel, m[1], fileSet);
    if (hit) refs.add(hit);
  }
  for (const m of clean.matchAll(/^[ \t]*import[ \t]+([\w., \t]+)/gmu)) {
    for (const part of m[1].split(',')) {
      const mod = part.trim().split(/\s+as\s+/u)[0]?.trim();
      const hit = resolvePyImport(rel, mod, fileSet);
      if (hit) refs.add(hit);
    }
  }
  for (const m of clean.matchAll(/^(?:async[ \t]+)?(?:def|class)[ \t]+([A-Za-z][\w]*)\b/gmu)) {
    if (!m[1].startsWith('_')) api.add(m[1]);
  }
  return {
    R: [...refs].sort().slice(0, MAX_REFS),
    A: [...api].slice(0, MAX_API),
  };
}

function extractC(rel, src, fileSet) {
  const clean = stripComments(src, 'c');
  const refs = new Set();
  const api = new Set();
  const dir = path.posix.dirname(rel);
  for (const m of clean.matchAll(/^[ \t]*#include[ \t]+"([^"]+)"/gmu)) {
    const inc = m[1].replaceAll('\\', '/');
    const relCand = dir === '.' ? inc : path.posix.normalize(path.posix.join(dir, inc));
    const hit = resolveCandidate(fileSet, relCand) || resolveCandidate(fileSet, inc);
    if (hit && hit !== rel) refs.add(hit);
  }
  for (const m of clean.matchAll(/^(?:inline[ \t]+|extern[ \t]+)?(?:struct|enum|union|class)[ \t]+([A-Za-z_]\w*)[ \t]*\{/gmu)) {
    api.add(m[1]);
  }
  for (const m of clean.matchAll(/^(?!static\b)(?:[A-Za-z_][\w*&:<>\s]{1,48}?)[ \t]+([A-Za-z_]\w*)[ \t]*\([^;{}]*\)[ \t]*(?:\{|;)/gmu)) {
    if (!C_KEYWORDS.has(m[1])) api.add(m[1]);
  }
  return {
    R: [...refs].sort().slice(0, MAX_REFS),
    A: [...api].slice(0, MAX_API),
  };
}

function extractGo(src) {
  const clean = stripComments(src, 'c');
  const api = new Set();
  for (const m of clean.matchAll(/^func[ \t]+(?:\([^)]*\)[ \t]*)?([A-Z]\w*)[ \t]*\(/gmu)) api.add(m[1]);
  for (const m of clean.matchAll(/^type[ \t]+([A-Z]\w*)\b/gmu)) api.add(m[1]);
  return { R: [], A: [...api].slice(0, MAX_API) };
}

function extractRust(src) {
  const clean = stripComments(src, 'c');
  const api = new Set();
  for (const m of clean.matchAll(/\bpub(?:\([^)]*\))?[ \t]+(?:async[ \t]+)?(?:fn|struct|enum|trait|type|const)[ \t]+([A-Za-z_]\w*)/gu)) {
    api.add(m[1]);
  }
  return { R: [], A: [...api].slice(0, MAX_API) };
}

function extractSkeleton(rel, src, fileSet) {
  const ext = path.posix.extname(rel).toLowerCase();
  if (JS_EXTS.has(ext)) return extractJs(rel, src, fileSet);
  if (ext === '.py') return extractPy(rel, src, fileSet);
  if (C_EXTS.has(ext)) return extractC(rel, src, fileSet);
  if (ext === '.go') return extractGo(src);
  if (ext === '.rs') return extractRust(src);
  return { R: [], A: [] };
}

function discoverAllFiles(realRoot) {
  const r = spawnSync('git', ['-C', realRoot, 'ls-files', '-z'], {
    encoding: 'buffer',
    windowsHide: true,
    timeout: 15000,
  });
  const set = new Set();
  if (r.status === 0 && r.stdout) {
    for (const part of r.stdout.toString('utf8').split('\0')) {
      if (!part) continue;
      const rel = repoPath(part);
      if (rel && !rel.startsWith('.team/') && regularFile(realRoot, rel)) {
        set.add(rel);
      }
    }
    return set;
  }

  const walk = (dir, prefix) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(path.join(dir, entry.name), prefix ? `${prefix}/${entry.name}` : entry.name);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = repoPath(prefix ? `${prefix}/${entry.name}` : entry.name);
      if (rel) set.add(rel);
    }
  };
  walk(realRoot, '');
  return set;
}

function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rel = repoPath(raw.path);
  if (!rel || rel.startsWith('.team/')) return null;
  return {
    path: rel,
    blob: typeof raw.blob === 'string' ? raw.blob : '',
    semanticBlob: typeof raw.semanticBlob === 'string' ? raw.semanticBlob : '',
    F: oneLine(raw.F || '', 240),
    R: Array.isArray(raw.R) ? [...new Set(raw.R.map((x) => repoPath(x)).filter(Boolean))].sort().slice(0, MAX_REFS) : [],
    A: Array.isArray(raw.A) ? [...new Set(raw.A.map((x) => oneLine(x, 80)).filter(Boolean))].slice(0, MAX_API) : [],
    S: oneLine(raw.S || '', 280),
  };
}

export function loadAtlasEntries(atlasFile) {
  const map = new Map();
  if (!atlasFile || !fs.existsSync(atlasFile)) return map;
  const raw = fs.readFileSync(atlasFile, 'utf8');
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = normalizeEntry(JSON.parse(trimmed));
      if (entry) map.set(entry.path, entry);
    } catch { /* skip malformed line */ }
  }
  return map;
}

function serializeEntry(entry) {
  return JSON.stringify({
    path: entry.path,
    blob: entry.blob || '',
    semanticBlob: entry.semanticBlob || '',
    F: entry.F || '',
    R: entry.R || [],
    A: entry.A || [],
    S: entry.S || '',
  });
}

function writeAtlasLocked(atlasFile, map) {
  const dir = path.dirname(atlasFile);
  fs.mkdirSync(dir, { recursive: true });
  const sorted = [...map.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const body = sorted.map(serializeEntry).join('\n') + (sorted.length ? '\n' : '');
  const tmp = `${atlasFile}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  try {
    fs.writeFileSync(tmp, body, 'utf8');
    let lastErr = null;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        fs.renameSync(tmp, atlasFile);
        return;
      } catch (err) {
        lastErr = err;
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(err?.code)) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8 * (attempt + 1));
      }
    }
    throw lastErr;
  } finally {
    try {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
    } catch { /* ignore */ }
  }
}

function summarizeAtlas(realRoot, map) {
  let freshSemantic = 0;
  let staleSemantic = 0;
  let skeletonOnly = 0;
  let missingOnDisk = 0;
  const stalePaths = [];
  const skeletonPaths = [];
  const missingPaths = [];

  for (const entry of map.values()) {
    const diskBlob = computeBlobHash(realRoot, entry.path);
    if (!diskBlob) {
      missingOnDisk += 1;
      missingPaths.push(entry.path);
      continue;
    }
    const hasSemantic = Boolean(entry.F || entry.S);
    if (!hasSemantic) {
      skeletonOnly += 1;
      skeletonPaths.push(entry.path);
    } else if (entry.semanticBlob && entry.semanticBlob === diskBlob) {
      freshSemantic += 1;
    } else {
      staleSemantic += 1;
      stalePaths.push(entry.path);
    }
  }
  return {
    total: map.size,
    freshSemantic,
    staleSemantic,
    skeletonOnly,
    missingOnDisk,
    stalePaths,
    skeletonPaths,
    missingPaths,
  };
}

/**
 * Scan repository files into `.team/atlas.jsonl` at 0 LLM cost.
 * Full scan when `paths` is empty; incremental update/prune when `paths` is non-empty.
 */
export function scanAtlas(repo, td, { paths = [] } = {}) {
  const realRoot = safeRealpath(repo);
  const atlasFile = path.join(td, 'atlas.jsonl');
  const allFiles = discoverAllFiles(realRoot);
  const targets = (paths || []).map((p) => repoPath(p)).filter(Boolean);
  const full = targets.length === 0;

  let updated = 0;
  let removed = 0;
  let finalMap;

  withStoreLock(td, 'atlas', () => {
    const existing = loadAtlasEntries(atlasFile);
    const next = full ? new Map() : new Map(existing);

    if (full) {
      for (const rel of allFiles) {
        if (!isSupportedSource(rel)) continue;
        const text = readTextSource(realRoot, rel);
        const blob = computeBlobHash(realRoot, rel);
        if (text === null || !blob) continue;
        const prev = existing.get(rel);
        const { R, A } = extractSkeleton(rel, text, allFiles);
        next.set(rel, {
          path: rel,
          blob,
          semanticBlob: prev?.semanticBlob || '',
          F: prev?.F || '',
          R,
          A,
          S: prev?.S || '',
        });
        updated += 1;
      }
      for (const oldPath of existing.keys()) {
        if (!next.has(oldPath)) removed += 1;
      }
    } else {
      for (const rel of targets) {
        if (rel.startsWith('.team/')) continue;
        const text = isSupportedSource(rel) ? readTextSource(realRoot, rel) : null;
        const blob = text !== null ? computeBlobHash(realRoot, rel) : null;
        if (!blob) {
          if (next.delete(rel)) removed += 1;
          continue;
        }
        allFiles.add(rel);
        const prev = existing.get(rel);
        const { R, A } = extractSkeleton(rel, text, allFiles);
        next.set(rel, {
          path: rel,
          blob,
          semanticBlob: prev?.semanticBlob || '',
          F: prev?.F || '',
          R,
          A,
          S: prev?.S || '',
        });
        updated += 1;
      }
    }

    writeAtlasLocked(atlasFile, next);
    finalMap = next;
  });

  return {
    ok: true,
    atlasFile,
    updated,
    removed,
    ...summarizeAtlas(realRoot, finalMap),
  };
}

function normalizeNoteItem(item) {
  if (!item || typeof item !== 'object') return null;
  const rel = repoPath(item.path);
  if (!rel || rel.startsWith('.team/')) return null;
  const F = oneLine(item.F ?? item.role ?? '', 240);
  const S = oneLine(item.S ?? item.invariants ?? '', 280);
  if (!F && !S) return null;
  return { path: rel, F, S };
}

/**
 * Parse Worker `--atlas` annotations.
 * Supports `"path::F::S"`, `"path::F"`, inline JSON object/array, or `@file.json`.
 */
export function parseAtlasNotes(raw, { baseDir = process.cwd() } = {}) {
  const out = [];
  const visit = (value) => {
    if (value == null) return;
    if (Array.isArray(value)) {
      for (const v of value) visit(v);
      return;
    }
    if (typeof value === 'object') {
      const note = normalizeNoteItem(value);
      if (note) out.push(note);
      return;
    }
    const text = String(value).trim();
    if (!text) return;
    if (text.startsWith('@')) {
      const filePath = path.resolve(baseDir, text.slice(1));
      try {
        const stat = fs.lstatSync(filePath);
        if (!stat.isSymbolicLink() && stat.isFile() && stat.size <= MAX_NOTE_FILE_BYTES) {
          visit(JSON.parse(fs.readFileSync(filePath, 'utf8')));
        }
      } catch { /* ignore invalid note file */ }
      return;
    }
    if (text.startsWith('{') || text.startsWith('[')) {
      try {
        visit(JSON.parse(text));
      } catch { /* ignore invalid inline JSON */ }
      return;
    }
    const parts = text.split('::');
    if (parts.length < 2) return;
    const note = normalizeNoteItem({
      path: parts[0].trim(),
      F: parts[1].trim(),
      S: parts.slice(2).join('::').trim(),
    });
    if (note) out.push(note);
  };
  visit(raw);
  return mergeAtlasNotes([], out);
}

export function mergeAtlasNotes(prev = [], next = []) {
  const byPath = new Map();
  for (const item of [...(prev || []), ...(next || [])]) {
    const norm = normalizeNoteItem(item);
    if (!norm) continue;
    const cur = byPath.get(norm.path) || { path: norm.path, F: '', S: '' };
    if (norm.F) cur.F = norm.F;
    if (norm.S) cur.S = norm.S;
    byPath.set(norm.path, cur);
  }
  return [...byPath.values()];
}

export function setAtlasEntry(repo, td, { path: rawPath, F, S, R, A } = {}) {
  const realRoot = safeRealpath(repo);
  const rel = repoPath(rawPath);
  if (!rel || rel.startsWith('.team/')) {
    const err = new Error(`invalid atlas path: ${rawPath || ''}`);
    err.code = 'BAD_ATLAS';
    throw err;
  }
  const diskBlob = computeBlobHash(realRoot, rel);
  if (!diskBlob) {
    const err = new Error(`source file not readable in repo: ${rel}`);
    err.code = 'BAD_ATLAS';
    throw err;
  }

  const atlasFile = path.join(td, 'atlas.jsonl');
  const allFiles = discoverAllFiles(realRoot);
  allFiles.add(rel);
  const text = readTextSource(realRoot, rel) || '';

  let savedEntry = null;
  withStoreLock(td, 'atlas', () => {
    const map = loadAtlasEntries(atlasFile);
    const prev = map.get(rel);
    const skeleton = isSupportedSource(rel) ? extractSkeleton(rel, text, allFiles) : { R: [], A: [] };
    const nextF = F !== undefined ? oneLine(F, 240) : (prev?.F || '');
    const nextS = S !== undefined ? oneLine(S, 280) : (prev?.S || '');
    const nextR = Array.isArray(R)
      ? [...new Set(R.map((x) => repoPath(x)).filter(Boolean))].sort().slice(0, MAX_REFS)
      : (prev?.R?.length ? prev.R : skeleton.R);
    const nextA = Array.isArray(A)
      ? [...new Set(A.map((x) => oneLine(x, 80)).filter(Boolean))].slice(0, MAX_API)
      : (prev?.A?.length ? prev.A : skeleton.A);

    savedEntry = {
      path: rel,
      blob: diskBlob,
      semanticBlob: (nextF || nextS) ? diskBlob : '',
      F: nextF,
      R: nextR,
      A: nextA,
      S: nextS,
    };
    map.set(rel, savedEntry);
    writeAtlasLocked(atlasFile, map);
  });

  return { ok: true, atlasFile, entry: savedEntry };
}

export function atlasStatus(repo, td) {
  const realRoot = safeRealpath(repo);
  const atlasFile = path.join(td, 'atlas.jsonl');
  const exists = fs.existsSync(atlasFile);
  const map = exists ? loadAtlasEntries(atlasFile) : new Map();
  return {
    ok: true,
    exists,
    atlasFile,
    ...summarizeAtlas(realRoot, map),
  };
}

export function checkAtlasImpact(repo, td, { changedPaths = [], branch = '', base = 'main' } = {}) {
  const realRoot = safeRealpath(repo);
  const atlasFile = path.join(td, 'atlas.jsonl');
  let rawPaths = changedPaths || [];
  if (!rawPaths.length && branch) {
    const r = spawnSync('git', ['-C', realRoot, 'diff', '--name-only', `${base}...${branch}`], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    if (r.status === 0 && r.stdout) {
      rawPaths = r.stdout.split(/\r?\n/u).filter(Boolean);
    }
  }
  const cleanChanged = [...new Set(rawPaths.map((p) => repoPath(p)).filter((p) => p && !p.startsWith('.team/')))].sort();
  const changedSet = new Set(cleanChanged);
  const map = loadAtlasEntries(atlasFile);

  const invariantAlerts = [];
  for (const entry of map.values()) {
    if (!entry.S || !entry.R?.length) continue;
    for (const dep of entry.R) {
      if (dep !== entry.path && changedSet.has(dep)) {
        invariantAlerts.push({
          dependent: entry.path,
          touched: dep,
          invariants: entry.S,
          dependentAlsoChanged: changedSet.has(entry.path),
        });
      }
    }
  }

  const semanticDrift = [];
  for (const rel of cleanChanged) {
    const entry = map.get(rel);
    if (!entry) continue;
    const diskBlob = computeBlobHash(realRoot, rel);
    if (!diskBlob) continue;
    if (!entry.semanticBlob || entry.semanticBlob !== diskBlob || (!entry.F && !entry.S)) {
      semanticDrift.push({
        path: rel,
        hasSemantic: Boolean(entry.F || entry.S),
      });
    }
  }

  let routerHint = null;
  if (invariantAlerts.length || semanticDrift.length) {
    const parts = [];
    if (invariantAlerts.length) parts.push(`触及 ${invariantAlerts.length} 处关联模块不变量`);
    if (semanticDrift.length) parts.push(`${semanticDrift.length} 个改动文件图谱待补语义`);
    routerHint = `${parts.join('、')}；请主管理员核对并用 slk atlas set 更新或派单修补（不打断赞助人）`;
  }

  return {
    ok: true,
    changedPaths: cleanChanged,
    invariantAlerts,
    semanticDrift,
    routerHint,
  };
}

/**
 * Refresh `.team/atlas.jsonl` after `distill` (`git land`) merges a branch into `main`.
 * Returns `null` when Atlas is neither initialized nor supplied via `--atlas`.
 */
export function syncAtlasOnLand(repo, td, { changedPaths = [], notes = [] } = {}) {
  const realRoot = safeRealpath(repo);
  const atlasFile = path.join(td, 'atlas.jsonl');
  const mergedNotes = mergeAtlasNotes([], notes);
  if (!fs.existsSync(atlasFile) && mergedNotes.length === 0) return null;

  const cleanChanged = [...new Set(
    (changedPaths || []).map((p) => repoPath(p)).filter((p) => p && !p.startsWith('.team/')),
  )].sort();
  const scanTargets = [...new Set([...cleanChanged, ...mergedNotes.map((n) => n.path)])];
  if (scanTargets.length) {
    scanAtlas(realRoot, td, { paths: scanTargets });
  }

  let appliedNotes = 0;
  if (mergedNotes.length) {
    withStoreLock(td, 'atlas', () => {
      const map = loadAtlasEntries(atlasFile);
      for (const note of mergedNotes) {
        const diskBlob = computeBlobHash(realRoot, note.path);
        if (!diskBlob) continue;
        const prev = map.get(note.path) || {
          path: note.path, blob: diskBlob, semanticBlob: '', F: '', R: [], A: [], S: '',
        };
        const nextF = note.F || prev.F;
        const nextS = note.S || prev.S;
        map.set(note.path, {
          ...prev,
          blob: diskBlob,
          semanticBlob: (nextF || nextS) ? diskBlob : '',
          F: nextF,
          S: nextS,
        });
        appliedNotes += 1;
      }
      writeAtlasLocked(atlasFile, map);
    });
  }

  const impact = checkAtlasImpact(realRoot, td, { changedPaths: cleanChanged });
  return {
    synced: true,
    atlasFile,
    updatedPaths: cleanChanged,
    appliedNotes,
    invariantAlerts: impact.invariantAlerts,
    semanticDrift: impact.semanticDrift,
    routerHint: impact.routerHint,
  };
}

function locateAtlasFile(realRoot, td) {
  const local = regularFile(realRoot, '.team/atlas.jsonl');
  if (local) return local;
  if (!td) return null;
  return regularFile(safeRealpath(td), 'atlas.jsonl');
}

/**
 * Extract a bounded, live-stale-checked codeContext slice for a dispatched worker brief.
 * Returns `null` when `.team/atlas.jsonl` does not exist or matches no target paths.
 */
export function readAtlasCodeContext(root, td, writeSet, readPath) {
  try {
    const realRoot = safeRealpath(root);
    const atlasFile = locateAtlasFile(realRoot, td);
    if (!atlasFile) return null;

    const matchers = (writeSet || []).map(scopeMatcher).filter(Boolean);
    const anchor = deliverableReadPath(readPath);
    if (!matchers.length && !anchor) return null;

    const map = loadAtlasEntries(atlasFile);
    if (!map.size) return null;

    const context = {
      source: '.team/atlas.jsonl',
      verification: 'advisory',
      staleCount: 0,
      note: 'Atlas 图谱仅供阅读参考；stale=true 或 skeleton=true 的条目请以当前工作树源码为准，交单时可用 --atlas "路径::职责::不变量" 同步刷新。',
      files: [],
    };

    const included = new Map();
    const diskHashes = new Map();
    const diskBlobFor = (rel) => {
      if (!diskHashes.has(rel)) diskHashes.set(rel, computeBlobHash(realRoot, rel));
      return diskHashes.get(rel);
    };

    const add = (entry, relation) => {
      if (!entry || included.has(entry.path)) return null;
      const diskBlob = diskBlobFor(entry.path);
      if (!diskBlob) return null;
      const hasSemantic = Boolean(entry.F || entry.S);
      const stale = hasSemantic ? entry.semanticBlob !== diskBlob : entry.blob !== diskBlob;
      const skeleton = !hasSemantic;
      const file = {
        path: entry.path,
        relation,
        role: entry.F || '（静态骨架：待补职责）',
        stale,
        ...(skeleton ? { skeleton: true } : {}),
        dependencies: [],
        ...(entry.A?.length ? { api: oneLine(entry.A.join(','), 200) } : {}),
        ...(entry.S ? { invariants: entry.S } : {}),
      };
      context.files.push(file);
      if (Buffer.byteLength(JSON.stringify(context)) > MAX_CONTEXT - 3072) {
        context.files.pop();
        return null;
      }
      if (stale) context.staleCount += 1;
      included.set(entry.path, file);
      return file;
    };

    const scoped = [];
    for (const entry of map.values()) {
      if (entry.path === anchor || matchers.some((matches) => matches(entry.path))) {
        const file = add(entry, 'scope');
        if (file) scoped.push({ file, entry });
        if (scoped.length === MAX_SCOPED) break;
      }
    }
    if (!scoped.length) return null;

    let related = 0;
    for (const { file, entry } of scoped) {
      for (const depPath of entry.R || []) {
        const target = map.get(depPath);
        if (!target || depPath === file.path || file.dependencies.includes(depPath)) continue;
        if (!included.has(depPath) && related < MAX_RELATED && add(target, 'dependency')) related += 1;
        if (!included.has(depPath) || file.dependencies.length >= 6) continue;
        file.dependencies.push(depPath);
        if (Buffer.byteLength(JSON.stringify(context)) > MAX_CONTEXT) {
          file.dependencies.pop();
        }
      }
    }

    const scopedSet = new Set(scoped.map((s) => s.entry.path));
    for (const entry of map.values()) {
      if (related >= MAX_RELATED) break;
      if (included.has(entry.path) || !entry.S || !entry.R?.length) continue;
      if (entry.R.some((dep) => scopedSet.has(dep))) {
        const depFile = add(entry, 'dependent');
        if (depFile) {
          depFile.dependencies = entry.R.filter((dep) => scopedSet.has(dep)).slice(0, 4);
          related += 1;
        }
      }
    }

    return context;
  } catch {
    return null;
  }
}
