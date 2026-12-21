'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isFresh } = require('./portrait-sessions');

const MAX_BYTES = 256 * 1024;
const cache = new Map();

function lastModel(file, size) {
  if (file.endsWith('.json')) {
    if (size > MAX_BYTES) return '';
    const { messages } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return messages?.findLast(message => message?.type === 'gemini' && typeof message.model === 'string')?.model || '';
  }
  const fd = fs.openSync(file, 'r');
  try {
    const start = Math.max(0, size - MAX_BYTES);
    const buffer = Buffer.alloc(size - start);
    const read = fs.readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8', 0, read).split('\n');
    if (start) lines.shift();
    for (const line of lines.reverse()) {
      let message;
      try { message = JSON.parse(line); } catch (_) { continue; }
      if (message?.type === 'gemini' && typeof message.model === 'string') return message.model;
    }
    return '';
  } finally { fs.closeSync(fd); }
}

function readModel(root, folder, now) {
  const tmp = path.join(root, 'tmp');
  const dirs = fs.readdirSync(tmp, { withFileTypes: true }).filter(entry => {
    if (!entry.isDirectory()) return false;
    try {
      const project = fs.readFileSync(path.join(tmp, entry.name, '.project_root'), 'utf8').trim();
      return path.basename(project).toLowerCase() === folder.toLowerCase();
    } catch (_) { return false; }
  });
  // Terminal titles expose a project basename, so duplicate directories are ambiguous.
  if (dirs.length !== 1) return '';
  const chats = path.join(tmp, dirs[0].name, 'chats');
  const files = fs.readdirSync(chats, { withFileTypes: true }).flatMap(entry => {
    if (!entry.isFile() || !/^session-.*\.jsonl?$/.test(entry.name)) return [];
    const file = path.join(chats, entry.name);
    try {
      const { mtimeMs, size } = fs.statSync(file);
      return isFresh(mtimeMs, now) ? [{ file, mtimeMs, size }] : [];
    } catch (_) { return []; }
  });
  // Multiple recent sessions could belong to different terminals with the same title.
  if (files.length !== 1) return '';
  return lastModel(files[0].file, files[0].size);
}

function modelForFolder(root, folder, now = Date.now()) {
  if (!root || !folder) return '';
  const key = JSON.stringify([root, folder]);
  const cached = cache.get(key);
  if (cached && now >= cached.at && now - cached.at < 4000) return cached.model;
  let model = '';
  try { model = readModel(root, folder, now); } catch (_) { /* CLI has not written a readable session */ }
  if (cache.size >= 16) cache.delete(cache.keys().next().value);
  cache.set(key, { at: now, model });
  return model;
}

module.exports = { modelForFolder };
