'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Schlenk runtime from Git objects at a1ff1bc, with local path examples removed,
// plus the five local queue scripts and portable instructions. No plugin cache.
const manifestSha256 = '23f4ce0fbe58cf9b4a82a2ef7bfdfd8365572ff4dda076f27a43db5f5ed25c5c';
const digest = data => createHash('sha256').update(data).digest('hex');

function readPayload(target, source) {
  if (!fs.lstatSync(target).isDirectory()) throw new Error('Invalid Dot package directory');
  const files = new Map();
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      const name = path.relative(target, file).split(path.sep).join('/');
      if (entry.isDirectory()) visit(file);
      else if (!entry.isFile()) throw new Error('Invalid Dot package entry: ' + name);
      else if (!source || name !== '.gitattributes') files.set(name, fs.readFileSync(file));
    }
  }
  visit(target);
  const bytes = files.get('manifest.json');
  if (!bytes || digest(bytes) !== manifestSha256) throw new Error('Dot manifest SHA-256 mismatch');
  const manifest = JSON.parse(bytes);
  for (const [name, hash] of Object.entries(manifest.files)) {
    if (!files.has(name) || digest(files.get(name)) !== hash) throw new Error('Dot SHA-256 mismatch: ' + name);
  }
  if (files.size !== Object.keys(manifest.files).length + 1) throw new Error('Unexpected Dot package file');
  return { manifest, files };
}

function dotSourceFiles(root) {
  const source = path.join(root, 'vendor', 'pm-dot');
  return [...readPayload(source, true).files.keys(), '.gitattributes'].map(file => 'vendor/pm-dot/' + file);
}

function writeDotPayload(root, workspace) {
  const { files } = readPayload(path.join(root, 'vendor', 'pm-dot'), true);
  const target = path.join(workspace, 'pm-dot');
  fs.mkdirSync(target);
  for (const [name, bytes] of files) {
    const file = path.join(target, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
}

function verifyDotPayload(target) {
  return readPayload(target, false).manifest;
}

module.exports = { dotSourceFiles, writeDotPayload, verifyDotPayload };
