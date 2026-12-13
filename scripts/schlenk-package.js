'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Parser } = require('tar');

// Pin the exact n0nazur4/Schlenk GitHub release independently of the vendored checksum file.
const version = '0.5.1';
const archive = 'schlenk-' + version + '.tgz';
const sha256 = 'cf49532070fd1f1194cc383bf374c6ebc5ca84a34fb0ff581df491771a7589d6';

function releaseFiles(root, appVersion) {
  const vendor = path.join(root, 'vendor', 'schlenk');
  const data = fs.readFileSync(path.join(vendor, archive));
  const sums = fs.readFileSync(path.join(vendor, 'SHA256SUMS.txt'), 'utf8');
  if (createHash('sha256').update(data).digest('hex') !== sha256 ||
      !sums.split(/\r?\n/).includes(sha256 + '  ' + archive)) {
    throw new Error('Schlenk SHA-256 mismatch for ' + archive);
  }

  // The npm archive contains only regular files. Parse the same verified bytes that we stage.
  const files = new Map();
  const parser = new Parser({
    strict: true,
    onReadEntry(entry) {
      const name = entry.path.slice('package/'.length);
      if (entry.type !== 'File' || !entry.path.startsWith('package/') ||
          !name.split('/').every(part => /^[\w-][\w.-]*$/.test(part)) ||
          files.has(name) || name === 'pm-cli.json') {
        throw new Error('Invalid Schlenk release entry: ' + entry.path);
      }
      const chunks = [];
      entry.on('data', chunk => chunks.push(chunk));
      entry.on('end', () => files.set(name, Buffer.concat(chunks)));
    }
  });
  parser.end(data);
  const pkg = JSON.parse(files.get('package.json'));
  if (pkg.name !== 'schlenk' || pkg.version !== version || files.size !== 150) {
    throw new Error('Unexpected Schlenk release contents for ' + archive);
  }
  const meta = { schema: 1, appVersion, source: 'schlenk', version, full: true, sha256 };
  files.set('pm-cli.json', Buffer.from(JSON.stringify(meta, null, 2) + '\n'));
  return files;
}

function writePmCliPayload(root, workspace, appVersion) {
  const files = releaseFiles(root, appVersion);
  const target = path.join(workspace, 'pm-cli');
  fs.rmSync(target, { recursive: true, force: true });
  for (const [name, bytes] of files) {
    const file = path.join(target, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  return version;
}

function verifyPmCliPayload(root, target, appVersion) {
  const expected = releaseFiles(root, appVersion);
  for (const entry of fs.readdirSync(target, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const name = path.relative(target, file).split(path.sep).join('/');
    if (!entry.isFile() || !expected.get(name)?.equals(fs.readFileSync(file))) {
      throw new Error('Unexpected or modified Schlenk file: ' + name);
    }
    expected.delete(name);
  }
  if (expected.size) throw new Error('Missing Schlenk file: ' + expected.keys().next().value);
  return version;
}

module.exports = { writePmCliPayload, verifyPmCliPayload };
