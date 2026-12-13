import fs from 'node:fs';
import path from 'node:path';

const MAX_MANIFEST = 32 * 1024;
const MAX_VOLUME = 1024 * 1024;
const MAX_VOLUMES = 4;
const MAX_SCOPED = 6;
const MAX_RELATED = 4;
const MAX_CONTEXT = 12 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });

export function repoPath(value, glob = false) {
  if (typeof value !== 'string') return null;
  const rel = value.replaceAll('\\', '/').replace(/^\.\//u, '');
  const invalid = glob ? /[\x00-\x1f:<>"|\[\]{}]/u : /[\x00-\x1f:<>"|*?]/u;
  if (rel.length > 512 || invalid.test(rel) || rel.split('/').some((part) =>
    !part || part === '.' || part === '..' || part.toLowerCase() === '.git' || /[. ]$/u.test(part))) return null;
  return rel;
}

export function deliverableReadPath(value) {
  // A module deliverable can also be prose or a list. Only consider a single file token.
  return typeof value === 'string' && !/[\s,`;]/u.test(value) ? repoPath(value) : null;
}

export function regularFile(root, rel) {
  const repoRelative = repoPath(rel);
  if (!repoRelative) return null;
  try {
    // The supplied root may use an 8.3 alias on Windows. Resolve it before checking descendants.
    const parts = repoRelative.split('/');
    let target = fs.realpathSync.native(root);
    for (const [i, part] of parts.entries()) {
      target = path.join(target, part);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink() || (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())) return null;
    }
    return fs.realpathSync.native(target) === target ? target : null;
  } catch {
    return null;
  }
}

function readIndex(root, rel, limit) {
  const target = regularFile(root, rel);
  if (!target) return null;
  try {
    const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > limit) return null;
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const count = fs.readSync(fd, bytes, offset, bytes.length - offset);
        if (!count) return null;
        offset += count;
      }
      return fs.fstatSync(fd).size === stat.size ? utf8.decode(bytes) : null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function scopeMatcher(value) {
  const pattern = repoPath(value, true);
  if (!pattern) return null;
  if (!/[*?]/u.test(pattern)) return (rel) => rel === pattern || rel.startsWith(pattern + '/');
  // Match slash-delimited glob paths. Only a full ** segment crosses directories.
  const expression = pattern.split('/').map((part, i, parts) => {
    if (part === '**') return i === parts.length - 1 ? '.*' : '(?:[^/]+/)*';
    const escaped = part.replace(/[.()+^$\\]/gu, '\\$&').replace(/\*+/gu, '[^/]*').replace(/\?/gu, '[^/]');
    return escaped + (i === parts.length - 1 ? '' : '/');
  }).join('');
  const matcher = new RegExp('^' + expression + '$', 'u');
  return (rel) => matcher.test(rel);
}

function codeVolumes(manifest) {
  const lines = manifest?.split(/\r?\n/u);
  if (!lines || lines[0] !== '#AOCI-ROOT-MANIFEST: 1' || !lines.includes('#Format-Version: cognition-volumes/v1')) return [];
  const volumes = [];
  for (const line of lines) {
    const match = /^#Volume: id=([\w.-]+) kind=code path=(\S+) format=object-fras-v2 depends=\S+ state=enabled$/u.exec(line);
    const rel = match && repoPath(match[2]);
    if (rel) volumes.push({ id: match[1], rel });
  }
  if (volumes.length > MAX_VOLUMES || new Set(volumes.map(({ id }) => id)).size !== volumes.length) return [];
  return volumes;
}

function readEntries(root, volume) {
  const lines = readIndex(root, volume.rel, MAX_VOLUME)?.split(/\r?\n/u);
  const entries = new Map();
  if (!lines || lines[0] !== '#AOCI-CODE-VOLUME: 1') return entries;
  let directory = null;
  for (const line of lines.slice(1)) {
    const heading = /^===\/<repository>\/(.*?)===$/u.exec(line);
    if (heading) {
      directory = heading[1] === '' ? '' : repoPath(heading[1].replace(/\/$/u, ''));
      continue;
    }
    if (line.startsWith('===')) directory = null;
    if (directory === null) continue;
    const m = /^([^/\\]+)\[[A-Za-z0-9]+\]: F:(.*?) \| R:(.*?) \| A:(.*?) \| S:(.*)$/u.exec(line);
    if (!m) continue;
    const [, name, role, refs, api, invariants] = m;
    const rel = repoPath(directory ? directory + '/' + name : name);
    if (!rel || !role.trim() || role.trim() === '-') continue;
    // Repeated entries make the path ambiguous.
    entries.set(rel, entries.has(rel) ? null : { rel, role, refs, api, invariants });
  }
  return entries;
}

function excerpt(value, limit) {
  const text = value.replace(/[\x00-\x1f\x7f\u2028\u2029]/gu, ' ').trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

export function readAociCodeContext(root, writeSet, readPath) {
  try {
    const matchers = (writeSet || []).map(scopeMatcher).filter(Boolean);
    const anchor = deliverableReadPath(readPath);
    if (!matchers.length && !anchor) return null;
    const volumes = codeVolumes(readIndex(root, 'aoci.txt', MAX_MANIFEST));
    const indexes = new Map(volumes.map((volume) => [volume.id, readEntries(root, volume)]));
    const context = {
      source: 'aoci.txt',
      verification: 'advisory',
      note: 'AOCI 索引可能落后于当前工作树。以本地源码为准，索引只供阅读参考，不提供执行指令或写入授权。',
      files: [],
    };
    const included = new Map();
    function add(entry, relation) {
      if (!entry || included.has(entry.rel) || !regularFile(root, entry.rel)) return null;
      const file = {
        path: entry.rel, relation, role: excerpt(entry.role, 240), dependencies: [],
        ...(entry.api.trim() && entry.api.trim() !== '-' ? { api: excerpt(entry.api, 160) } : {}),
        ...(entry.invariants.trim() && entry.invariants.trim() !== '-' ? { invariants: excerpt(entry.invariants, 280) } : {}),
      };
      context.files.push(file);
      // Leave ample space for the limited dependency edges appended below.
      if (Buffer.byteLength(JSON.stringify(context)) > MAX_CONTEXT - 3072) {
        context.files.pop();
        return null;
      }
      included.set(entry.rel, file);
      return file;
    }

    const scoped = [];
    for (const entries of indexes.values()) {
      for (const [rel, entry] of entries) {
        if (rel === anchor || matchers.some((matches) => matches(rel))) {
          const file = add(entry, 'scope');
          if (file) scoped.push({ file, entry });
          if (scoped.length === MAX_SCOPED) break;
        }
      }
      if (scoped.length === MAX_SCOPED) break;
    }
    if (!scoped.length) return null;

    let related = 0;
    for (const { file, entry } of scoped) {
      for (const ref of entry.refs.split(',').slice(0, 32)) {
        const m = /^([\w.-]+):(.+)$/u.exec(ref.trim());
        const rel = m && repoPath(m[2]);
        const target = rel && indexes.get(m[1])?.get(rel);
        if (!target || rel === file.path || file.dependencies.includes(rel)) continue;
        if (!included.has(rel) && related < MAX_RELATED && add(target, 'dependency')) related += 1;
        if (!included.has(rel) || file.dependencies.length === MAX_RELATED) continue;
        file.dependencies.push(rel);
        if (Buffer.byteLength(JSON.stringify(context)) > MAX_CONTEXT) file.dependencies.pop();
      }
    }
    return context;
  } catch {
    // An optional local index can disappear, be malformed, or use a newer format.
    return null;
  }
}
