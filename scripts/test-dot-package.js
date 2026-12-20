'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { writeDotPayload, verifyDotPayload, dotSourceFiles } = require('./dot-package');
const { scanRelease, filesForRelease } = require('./release-files');
const { installerConfig } = require('./build-components');
const root = path.resolve(__dirname, '..');

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "spectretta dot 'test-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  writeDotPayload(root, cwd);
  const target = path.join(cwd, 'pm-dot');
  const env = { ...process.env, CODEX_HOME: path.join(cwd, 'codex'), DOT_QUEUE_DIR: path.join(cwd, 'queue') };
  delete env.CODEX_THREAD_ID;
  const run = (exe, args, vars = {}) => execFileSync(exe, args, {
    cwd, env: { ...env, ...vars }, encoding: 'utf8', windowsHide: true, timeout: 15000
  });
  return { target, run, script: path.join(target, 'dot-skill/scripts/dot.cjs') };
}

test('Dot ships separately and only audited source files enter the offline package', () => {
  const catalog = { components: { 'model-api': { files: {} }, handoff: { files: {} } } };
  const config = installerConfig(require('../package.json'), catalog, 'catalog.json', 'workspace');
  for (const to of ['pm-cli', 'pm-dot']) {
    assert.deepEqual(config.extraResources.find(entry => entry.to === to), { from: path.join('workspace', to), to });
  }
  const files = filesForRelease(root);
  const source = dotSourceFiles(root);
  assert.ok(source.every(file => files.includes(file)));
  assert.equal(scanRelease(root, source).privatePathsFound, false);
  assert.ok(source.every(file => !/\.sqlite|plugins|\.team\/|\.test\.mjs/.test(file)));
});

test('Dot CLI and queue start independently in a clean offline workspace', t => {
  const { target, script, run } = fixture(t);
  const manifest = verifyDotPayload(target);
  assert.equal(manifest.commit, 'a1ff1bc1acea132e2af94437b8944032d23a30e5');
  assert.ok(manifest.files['src/dot-dispatch.mjs']);
  assert.ok(manifest.files['dot-skill/SKILL.md']);
  for (const bin of ['team', 'schlenk']) {
    const cli = path.join(target, 'bin', bin + '.mjs');
    assert.ok(JSON.parse(run(process.execPath, [cli, 'rules', '--json'])));
  }
  assert.ok(JSON.parse(run(process.execPath, ['--no-warnings', script, 'health'])).pm);
});

test('Dot rejects altered scripts, a substituted manifest and private additions', t => {
  const { target, script } = fixture(t);
  const extra = path.join(target, 'tasks.sqlite');
  fs.writeFileSync(extra, '');
  assert.throws(() => verifyDotPayload(target), /Unexpected/);
  fs.unlinkSync(extra);
  fs.appendFileSync(script, '// modified');
  assert.throws(() => verifyDotPayload(target), /SHA-256 mismatch: dot-skill/);
  fs.appendFileSync(path.join(target, 'manifest.json'), ' ');
  assert.throws(() => verifyDotPayload(target), /manifest SHA-256 mismatch/);
});

test('PowerShell pairing runs via Electron with no system Node on PATH', { skip: process.platform !== 'win32' }, t => {
  const { run, script } = fixture(t);
  const electron = require('electron');
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const vars = { Path: '', PATH: '', ELECTRON_RUN_AS_NODE: '1' };
  const dot = action => JSON.parse(run(electron, ['--no-warnings', script, action], vars));
  const pair = dot('pair');
  const command = pair.prompt.slice(pair.prompt.indexOf('& {'));
  assert.match(command, /^& \{ .* hello DOT-/);
  const source = command + '\nif ($env:ELECTRON_RUN_AS_NODE) { exit 9 }';
  const receipt = run(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(source, 'utf16le').toString('base64')], { ...vars, ELECTRON_RUN_AS_NODE: '' });
  assert.match(receipt.trim(), /^DOT-READY-[A-F0-9]+$/);
  assert.equal(dot('health').paired, true);
});
