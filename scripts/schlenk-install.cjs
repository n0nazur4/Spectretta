'use strict';

// Runs as a standalone resource using ELECTRON_RUN_AS_NODE during NSIS install.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');

const RELEASES = 'https://github.com/n0nazur4/Schlenk/releases';
const API = 'https://api.github.com/repos/n0nazur4/Schlenk/releases';
const STABLE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const REQUIRED = [
  'bin/team.mjs', 'bin/schlenk.mjs', 'skill/scripts/team.mjs', 'skill/SKILL.md',
  'src/orchestrator.mjs', 'adapters/_install.mjs', 'services/manager-daemon.mjs',
];

function check(ok, message) {
  if (!ok) throw new Error(message);
}

async function download(url, limit, signal, request, allowRedirect = false) {
  const response = await request(url, {
    redirect: 'manual', signal, headers: {
      'User-Agent': 'Spectretta-Installer',
      Accept: allowRedirect ? 'application/octet-stream' : '*/*',
    },
  });
  if (allowRedirect && [301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel();
    const dest = new URL(response.headers.get('location'));
    check(dest.origin === 'https://release-assets.githubusercontent.com' &&
      !dest.username && !dest.password, 'unexpected asset redirect');
    return download(dest.href, limit, signal, request);
  }
  check(response.status === 200 && Number(response.headers.get('content-length')) <= limit,
    'release unavailable or too large');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    check(size <= limit, 'download too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Schlenk publishes an npm-style gzip containing only regular files under package/.
// Reject other tar extensions, links, duplicate paths and Windows device/stream names.
function extractSchlenk(archive, dir, version) {
  const tar = gunzipSync(archive, { maxOutputLength: 32 * 1024 * 1024 });
  const files = new Set();
  let offset = 0;
  while (tar[offset]) {
    const header = tar.subarray(offset, offset + 512);
    check(header.length === 512 && header[156] === 48 && header[345] === 0 &&
      header.toString('latin1', 257, 262) === 'ustar', 'unsupported tar entry');
    const field = (start, end) => header.toString('latin1', start, end).split('\0')[0];
    const octal = (start, end) => {
      const value = field(start, end).trim();
      check(/^[0-7]+$/.test(value), 'invalid tar number');
      return parseInt(value, 8);
    };
    const sum = header.reduce((n, x, i) => n + (i >= 148 && i < 156 ? 32 : x), 0);
    check(sum === octal(148, 156), 'invalid tar checksum');
    const [root, ...parts] = field(0, 100).split('/');
    check(root === 'package' && parts.length && parts.every(part =>
      /^[a-z0-9_.@+-]+$/i.test(part) && !part.endsWith('.') &&
      !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)), 'unsafe tar path');
    const name = parts.join('/');
    check(files.size < 2048 && !files.has(name.toLowerCase()), 'duplicate or excess entries');
    files.add(name.toLowerCase());
    const size = octal(124, 136);
    offset += 512;
    check(offset + size <= tar.length, 'truncated tar entry');
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, tar.subarray(offset, offset + size), { flag: 'wx' });
    offset += Math.ceil(size / 512) * 512;
  }
  check(tar.length >= offset + 1024 && tar.subarray(offset).every(x => x === 0), 'invalid tar end');
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  check(pkg.name === 'schlenk' && pkg.version === version && pkg.type === 'module' &&
    pkg.bin?.schlenk === './bin/schlenk.mjs' && pkg.bin?.team === './bin/team.mjs',
    'unexpected Schlenk package');
  for (const file of REQUIRED) {
    check(files.has(file.toLowerCase()) && fs.statSync(path.join(dir, file)).size > 0,
      'incomplete Schlenk package');
  }
}

async function updateSchlenk(resources, request = fetch, signal) {
  const target = path.join(resources, 'pm-cli');
  const meta = JSON.parse(fs.readFileSync(path.join(target, 'pm-cli.json'), 'utf8'));
  check(meta.schema === 1 && meta.source === 'schlenk' && meta.full === true &&
    STABLE.test(meta.version), 'unexpected bundled Schlenk metadata');
  const release = JSON.parse(await download(API + '/latest', 512 * 1024,
    signal ?? AbortSignal.timeout(10000), request));
  const tag = release.tag_name;
  const version = tag.slice(1);
  check(tag[0] === 'v' && STABLE.test(version) && release.draft === false &&
    release.prerelease === false && release.html_url === RELEASES + '/tag/' + tag,
    'unexpected Schlenk release');
  const current = meta.version.split('.').map(Number);
  const diff = version.split('.').map((n, i) => Number(n) - current[i]).find(n => n !== 0);
  if (!(diff > 0)) return meta.version;

  const filename = 'schlenk-' + version + '.tgz';
  const url = RELEASES + '/download/' + tag + '/' + filename;
  const asset = release.assets.find(a => a.name === filename);
  check(asset?.browser_download_url === url && Number.isSafeInteger(asset.id) &&
    asset.url === API + '/assets/' + asset.id && /^sha256:[0-9a-f]{64}$/.test(asset.digest),
    'unexpected Schlenk asset');
  const downloadSignal = signal ?? AbortSignal.timeout(20000);
  const archive = await download(asset.url, 8 * 1024 * 1024, downloadSignal, request, true);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  check('sha256:' + sha256 === asset.digest, 'Schlenk SHA256 mismatch');

  // Stage on the same volume. Never remove the backup if restoring it also fails.
  const staging = fs.mkdtempSync(path.join(resources, '.schlenk-'));
  const next = path.join(staging, 'next');
  const previous = path.join(staging, 'previous');
  let installed = false;
  try {
    extractSchlenk(archive, next, version);
    fs.writeFileSync(path.join(next, 'pm-cli.json'), JSON.stringify({
      schema: 1, appVersion: meta.appVersion, source: 'schlenk', version, full: true, sha256,
    }, null, 2) + '\n', { flag: 'wx' });
    downloadSignal.throwIfAborted();
    fs.renameSync(target, previous);
    try {
      fs.renameSync(next, target);
      installed = true;
    } catch (error) {
      fs.renameSync(previous, target);
      throw error;
    }
    return version;
  } finally {
    if (installed || !fs.existsSync(previous)) {
      try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* locked backup */ }
    }
  }
}

module.exports = { updateSchlenk };
if (require.main === module) {
  updateSchlenk(__dirname).then(version => console.log('Schlenk v' + version))
    .catch(() => { process.exitCode = 1; });
}
