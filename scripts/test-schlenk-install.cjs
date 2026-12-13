'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { gzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { updateSchlenk } = require('./schlenk-install.cjs');

const api = 'https://api.github.com/repos/n0nazur4/Schlenk/releases';
const repo = 'https://github.com/n0nazur4/Schlenk/releases';
const cdn = 'https://release-assets.githubusercontent.com/asset';
const files = ['bin/team.mjs', 'bin/schlenk.mjs', 'skill/scripts/team.mjs', 'skill/SKILL.md',
  'src/orchestrator.mjs', 'adapters/_install.mjs', 'services/manager-daemon.mjs'];

function entry(name, body = 'full', type = '0') {
  const header = Buffer.alloc(512);
  header.write('package/' + name);
  header.write(body.length.toString(8).padStart(11, '0'), 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write('ustar', 257);
  const sum = header.reduce((n, x) => n + x, 0);
  header.write(sum.toString(8).padStart(6, '0') + '\0', 148);
  return Buffer.concat([header, Buffer.from(body), Buffer.alloc((512 - body.length % 512) % 512)]);
}

function release({ extra = [], omit, pkg = {} } = {}) {
  const manifest = { name: 'schlenk', version: '0.10.0', type: 'module',
    bin: { team: './bin/team.mjs', schlenk: './bin/schlenk.mjs' }, ...pkg };
  const archive = gzipSync(Buffer.concat([
    entry('package.json', JSON.stringify(manifest)),
    ...files.filter(file => file !== omit).map(file => entry(file)), ...extra, Buffer.alloc(1024),
  ]));
  const digest = 'sha256:' + createHash('sha256').update(archive).digest('hex');
  const asset = { id: 42, url: api + '/assets/42', name: 'schlenk-0.10.0.tgz', digest,
    browser_download_url: repo + '/download/v0.10.0/schlenk-0.10.0.tgz' };
  const data = { tag_name: 'v0.10.0', html_url: repo + '/tag/v0.10.0',
    draft: false, prerelease: false, assets: [asset] };
  const calls = [];
  const request = async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    if (url === api + '/latest') return Response.json(data);
    if (url === api + '/assets/42') {
      assert.equal(options.headers.Accept, 'application/octet-stream');
      return Response.redirect(cdn);
    }
    assert.equal(url, cdn);
    return new Response(archive);
  };
  return { data, asset, calls, request };
}

function fixture(t, version = '0.9.9') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlenk-install-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, 'pm-cli');
  fs.mkdirSync(target);
  const meta = { schema: 1, source: 'schlenk', version, full: true, appVersion: '1.2.3' };
  const file = path.join(target, 'pm-cli.json');
  fs.writeFileSync(file, JSON.stringify(meta));
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  function unchanged() {
    assert.deepEqual(fs.readdirSync(root), ['pm-cli']);
    assert.deepEqual(fs.readdirSync(target), ['pm-cli.json']);
    assert.deepEqual(read(), meta);
  }
  return { root, target, meta, read, unchanged };
}

test('new stable release replaces the entire CLI and preserves the app version', async t => {
  const { root, target, meta, read } = fixture(t);
  const { request, asset, calls } = release();
  fs.writeFileSync(path.join(target, 'obsolete'), 'old');
  assert.equal(await updateSchlenk(root, request), '0.10.0');
  assert.deepEqual(calls, [api + '/latest', asset.url, cdn]);
  assert.deepEqual(read(), { ...meta, version: '0.10.0', sha256: asset.digest.slice(7) });
  assert.deepEqual(fs.readdirSync(root), ['pm-cli']);
  assert.equal(fs.existsSync(path.join(target, 'obsolete')), false);
  for (const file of files) assert.equal(fs.readFileSync(path.join(target, file), 'utf8'), 'full');
});

test('already current and newer bundled versions skip downloads', async t => {
  for (const version of ['0.10.0', '1.0.0']) {
    const { root, unchanged } = fixture(t, version);
    const { request, calls } = release();
    assert.equal(await updateSchlenk(root, request), version);
    assert.deepEqual(calls, [api + '/latest']);
    unchanged();
  }
});

test('network, timeout and redirect failures preserve the bundled CLI', async t => {
  const { root, unchanged } = fixture(t);
  const { request } = release();
  await assert.rejects(updateSchlenk(root, async () => { throw Error('offline'); }), /offline/);
  await assert.rejects(updateSchlenk(root, request, AbortSignal.abort()), /aborted/i);
  await assert.rejects(updateSchlenk(root, (url, options) => url.endsWith('/latest')
    ? request(url, options) : Response.redirect('https://example.org/')), /redirect/);
  unchanged();
});

test('reject non-stable tags, foreign sources and incorrect hashes', async t => {
  const { root, unchanged } = fixture(t);
  for (const patch of [{ draft: true }, { prerelease: true }, { tag_name: 'v0.10.0-rc.1' },
    { html_url: 'https://example.org/' }]) {
    const { data, request } = release();
    Object.assign(data, patch);
    await assert.rejects(updateSchlenk(root, request), /release/);
  }
  for (const patch of [{ url: 'https://example.org/' }, { digest: null },
    { digest: 'sha256:' + '0'.repeat(64) }]) {
    const { asset, request } = release();
    Object.assign(asset, patch);
    await assert.rejects(updateSchlenk(root, request), /asset|SHA256/);
  }
  unchanged();
});

test('reject traversal, Windows stream/device paths, links, duplicates and partial packages', async t => {
  const { root, unchanged } = fixture(t);
  for (const extra of [entry('../outside'), entry('C:\\escape'), entry('bin/nul.txt'),
    entry('bin/file:stream'), entry('bin/link', 'a', '2'), entry('Bin/Team.mjs')]) {
    await assert.rejects(updateSchlenk(root, release({ extra: [extra] }).request), /tar|duplicate/);
  }
  for (const change of [{ pkg: { name: 'other' } }, { pkg: { version: '0.9.9' } },
    { omit: 'services/manager-daemon.mjs' }]) {
    await assert.rejects(updateSchlenk(root, release(change).request), /package/);
  }
  unchanged();
});

test('failed directory replacement restores the bundled directory', async t => {
  const { root, unchanged } = fixture(t);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (src, dest) => {
    if (path.basename(src) === 'next') throw Error('locked');
    rename(src, dest);
  });
  await assert.rejects(updateSchlenk(root, release().request), /locked/);
  unchanged();
});
