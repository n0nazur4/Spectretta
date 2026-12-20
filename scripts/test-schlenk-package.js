'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createHash } = require('node:crypto');
const { extract } = require('tar');
const { writePmCliPayload, verifyPmCliPayload } = require('./schlenk-package');
const { installerConfig } = require('./build-components');
const root = path.join(__dirname, '..');
const archive = 'vendor/schlenk/schlenk-0.5.1.tgz';

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Schlenk full payload matches every original release file, including docs and adapters', t => {
  const dir = temporary(t);
  const target = path.join(dir, 'pm-cli');
  const previous = process.env.TEAM_PM_SRC;
  t.after(() => {
    if (previous == null) delete process.env.TEAM_PM_SRC;
    else process.env.TEAM_PM_SRC = previous;
  });
  process.env.TEAM_PM_SRC = path.join(dir, 'missing-source');
  writePmCliPayload(root, dir, '1.2.3');
  assert.equal(verifyPmCliPayload(root, target, '1.2.3'), '0.5.1');
  extract({ file: path.join(root, archive), cwd: dir, sync: true, strict: true });
  const source = path.join(dir, 'package');
  const names = fs.readdirSync(source, { recursive: true }).filter(name => fs.statSync(path.join(source, name)).isFile());
  assert.equal(names.length, 150);
  for (const name of names) {
    assert.deepEqual(fs.readFileSync(path.join(target, name)), fs.readFileSync(path.join(source, name)), name);
  }
  assert.throws(() => verifyPmCliPayload(root, target, '1.2.4'), /pm-cli.json/);
  fs.unlinkSync(path.join(target, 'skill/SKILL.md'));
  assert.throws(() => verifyPmCliPayload(root, target, '1.2.3'), /Missing Schlenk file: skill\/SKILL.md/);
  fs.writeFileSync(path.join(target, 'skill/SKILL.md'), 'changed');
  assert.throws(() => verifyPmCliPayload(root, target, '1.2.3'), /modified Schlenk file/);
});

test('A changed archive fails before staging even when its local checksum was replaced', t => {
  const dir = temporary(t);
  const file = path.join(dir, archive);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const bytes = fs.readFileSync(path.join(root, archive));
  bytes[0] ^= 1;
  fs.writeFileSync(file, bytes);
  const hash = createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(path.join(dir, 'vendor/schlenk/SHA256SUMS.txt'), hash + '  ' + path.basename(file));
  assert.throws(() => writePmCliPayload(dir, dir, '1.2.3'), /SHA-256 mismatch/);
  assert.equal(fs.existsSync(path.join(dir, 'pm-cli')), false);
});

test('The base installer ships both the CLI tree and its independent installation script', () => {
  const catalog = { components: { 'model-api': { files: {} }, handoff: { files: {} } } };
  const { extraResources } = installerConfig(require('../package.json'), catalog, 'catalog.json', 'workspace');
  assert.deepEqual(extraResources.find(item => item.to === 'pm-cli'),
    { from: path.join('workspace', 'pm-cli'), to: 'pm-cli' });
  assert.deepEqual(extraResources.find(item => item.to === 'schlenk-install.cjs'),
    { from: 'scripts/schlenk-install.cjs', to: 'schlenk-install.cjs' });
});
