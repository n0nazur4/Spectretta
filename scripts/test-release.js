'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { defaultConfig } = require('../src/main/config');
const { filesForRelease, scanRelease } = require('./release-files');
if (process.argv[2] === '--packed-smoke') {
  const [, , , exe, profile, mode] = process.argv;
  if (!exe || !profile || !['fresh', 'upgrade'].includes(mode)) {
    throw new Error('Usage: node scripts/test-release.js --packed-smoke <exe> <new-profile> fresh|upgrade');
  }
  runPackedSmoke(path.resolve(exe), path.resolve(profile), mode);
  return;
}

function runPackedSmoke(exe, profile, mode) {
  const { spawnSync } = require('node:child_process');
  // Require a new directory so the smoke run cannot consume or overwrite a real profile.
  fs.mkdirSync(profile);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-smoke-home-'));
  const roaming = path.join(home, 'AppData', 'Roaming');
  const local = path.join(home, 'AppData', 'Local');
  const temp = path.join(home, 'Temp');

  try {
    for (const dir of [roaming, local, temp]) fs.mkdirSync(dir, { recursive: true });
    // Carry only Windows runtime settings into Electron, excluding host CLI paths and credentials.
    const env = {
      SystemRoot: process.env.SystemRoot, SystemDrive: process.env.SystemDrive,
      ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
      // A clean PATH also keeps the Claude importer from enumerating real WSL users via reg.exe.
      PATH: home, ProgramFiles: path.join(home, 'Programs'),
      USERPROFILE: home, HOME: home, APPDATA: roaming, LOCALAPPDATA: local,
      TEMP: temp, TMP: temp,
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
    };
    const disabled = { modelApi: false, handoff: false, pm: false };
    const configFile = path.join(profile, 'config.json');
    if (mode === 'upgrade') {
      fs.writeFileSync(configFile, JSON.stringify({ firstRunDone: true, components: disabled }));
    }

    const args = ['--data-dir=' + profile, '--smoke-test', '--proxy-server=http://127.0.0.1:1'];
    if (mode === 'upgrade') args.push('--smoke-upgrade');
    const result = spawnSync(exe, args, { env, cwd: home, stdio: 'inherit', timeout: 60000 });
    const reportFile = path.join(profile, 'smoke-report.json');
    assert.ifError(result.error);
    assert.ok(fs.existsSync(reportFile), 'Electron did not write a smoke report, exit status ' + result.status);
    const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    console.log(JSON.stringify(report, null, 2));
    assert.equal(result.status, 0, report.error);
    assert.equal(report.ok, true);
    assert.equal(report.mode, mode);
    if (mode === 'upgrade') {
      const saved = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      assert.deepEqual(saved.components, disabled);
      assert.ok(!saved.autoImport);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('fresh installs require explicit provider and paid quip opt-in', () => {
  const config = defaultConfig();
  // Qoder 是本地只读日志源：不需要 Key/令牌、不联网，默认启用不涉及代用户开通付费服务。
  assert.ok(config.providers.every(p => !p.apiKey && !p.accessToken && (!p.enabled || p.type === 'qoder')));
  assert.equal(config.quips.enabled, false);
  assert.equal(config.quips.apiKey, '');
});
test('release allowlist has assets and launcher but excludes history and private state', () => {
  const root = path.resolve(__dirname, '..');
  const files = filesForRelease(root);
  assert.ok(files.includes('assets/characters/zcode.png'));
  assert.ok(files.includes('scripts/start.ps1'));
  for (const file of ['scripts/schlenk-package.js', 'scripts/schlenk-install.cjs',
    'vendor/schlenk/schlenk-0.5.1.tgz', 'vendor/schlenk/SHA256SUMS.txt']) {
    assert.ok(files.includes(file), 'source package must support offline builds with ' + file);
  }
  assert.ok(files.includes('src/main/smoke-test.js'));
  for (const script of require('../package.json').scripts.test.split(/\s+/).filter(arg => arg.startsWith('scripts/'))) {
    assert.ok(files.includes(script), 'source package must contain the npm test entry ' + script);
  }
  // 交接用的两个技能要跟着源码包一起发，否则新机器上「用 takeover 技能接手」会落空
  assert.ok(files.includes('skills/handoff/SKILL.md'));
  assert.ok(files.includes('skills/takeover/SKILL.md'));
  assert.equal(scanRelease(root, files).credentialsFound, false);
});
test('installer keeps no feature questionnaire; the app owns setup and skill deployment', () => {
  const root = path.resolve(__dirname, '..');
  const nsh = fs.readFileSync(path.join(root, 'build/installer.nsh'), 'utf8');
  assert.doesNotMatch(nsh, /nsDialogs|customPageAfterChangeDir/i);
  assert.doesNotMatch(nsh, /skills/i);
  assert.match(nsh, /\/NOHANDOFF/);
  assert.doesNotMatch(nsh, /\/KEY=|install-key\.txt/i);
  assert.equal(fs.existsSync(path.join(root, 'build/quota-installer.nsh')), false);
  assert.equal(fs.existsSync(path.join(root, 'build/keytest.ps1')), false);
  const files = filesForRelease(root);
  assert.equal(files.some((f) => /quota-installer|keytest/.test(f)), false);
});
test('installer logs bounded shortcut-helper errors and keeps failing the install', () => {
  const root = path.resolve(__dirname, '..');
  const nsh = fs.readFileSync(path.join(root, 'build/installer.nsh'), 'utf8');
  assert.match(nsh, /nsExec::ExecToStack/);
  assert.match(nsh, /Pop \$R0\r?\n\s*Pop \$R1/);
  assert.match(nsh, /StrCpy \$R2 \$R1 768/);
  assert.match(nsh, /FileOpen \$R5 "\$TEMP\\Spectretta-install-error\.log" w/);
  assert.match(nsh, /SetErrorLevel 2\s+Abort/);
});
test('release scan blocks real-looking tokens and local paths without echoing their values', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const token = 'sk-' + 'a'.repeat(40);
  for (const value of [token, 'C:' + '\\Users\\' + 'fixture-user\\auth.json']) {
    fs.writeFileSync(path.join(dir, 'example.txt'), value);
    assert.throws(() => scanRelease(dir, ['example.txt']), e => !e.message.includes(value));
  }
});


test('base build preserves the Windows identity and excludes component files', () => {
  const pkg = require('../package.json');
  const { installerConfig, installationName, KOFFI_NATIVE } = require('./build-components');
  const model = { 'src/main/quips.js': 'hash' };
  const handoff = { 'src/main/handoff.js': 'hash', 'src/renderer/tokens.css': 'hash', 'skills/handoff/SKILL.md': 'hash' };
  const catalog = { components: { 'model-api': { files: model }, handoff: { files: handoff } } };
  const config = installerConfig(pkg, catalog, 'catalog.json');

  assert.equal(config.appId, 'com.akane503.aipet');
  assert.equal(config.executableName, 'Spectretta');
  assert.equal(config.nsis.guid, '4e8f21a6-32eb-5d8a-a88a-d78b212439d6');
  assert.equal(config.nsis.deleteAppDataOnUninstall, false);
  assert.equal(installationName(pkg), 'Spectretta-Base-' + pkg.version + '.exe');
  assert.deepEqual(config.extraResources, [
    { from: 'catalog.json', to: 'component-catalog.json' },
    { from: KOFFI_NATIVE.from, to: KOFFI_NATIVE.to },
  ]);
  // 少了 koffi 原生模块，winsnap 会整体失效：Cursor 等前台窗口识别不到，一键交接也取不到来源。
  assert.ok(fs.existsSync(path.join(__dirname, '..', KOFFI_NATIVE.from, 'koffi.node')), 'koffi platform package must be installed');
  assert.ok(config.files.includes('!src/main/quips.js'));
  assert.ok(config.files.includes('!src/main/handoff.js'));
  assert.ok(config.files.includes('!skills/handoff/SKILL.md'));
  assert.ok(!config.files.includes('!src/renderer/tokens.css'));
});

test('base main process never requires a file excluded from the base package', () => {
  const { COMPONENT_FILES } = require('../src/main/components');
  const excluded = new Set(Object.values(COMPONENT_FILES).flat());
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const leaked = [];
  for (const match of source.matchAll(/require\(['"](\.\.?\/[^'"]+)['"]\)/g)) {
    let required = path.posix.normalize(path.posix.join('src/main', match[1]));
    if (!required.endsWith('.js')) required += '.js';
    if (excluded.has(required)) leaked.push(required);
  }
  // 交接组件按需安装，基础包主进程不能静态 require 它的文件。
  assert.deepEqual(leaked, [], 'main.js must load component files from componentRoots: ' + leaked.join(', '));
});

test('base can read a takeover prompt emitted by a separately installed Relay', t => {
  const { COMPONENT_FILES } = require('../src/main/components');
  const { componentCatalog, extensionOnlyFiles } = require('./build-components');
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-base-relay-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const excluded = new Set(extensionOnlyFiles(componentCatalog(root, require('../package.json').version, COMPONENT_FILES)));
  const base = path.join(dir, 'base');
  fs.cpSync(path.join(root, 'src'), path.join(base, 'src'), {
    recursive: true, filter: src => !excluded.has(path.relative(root, src).split(path.sep).join('/'))
  });
  const relay = path.join(dir, 'relay');
  for (const file of COMPONENT_FILES.handoff) {
    const target = path.join(relay, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, file), target);
  }
  assert.ok(!fs.existsSync(path.join(base, 'src/main/handoff.js')));
  const { sessionName } = require(path.join(base, 'src/main/handoff-api.js'));
  const { takeoverPrompt } = require(path.join(relay, 'src/main/handoff.js'));
  const prompt = takeoverPrompt(null, { from: 'fixture.jsonl', reader: 'session-reader.js' });
  assert.equal(sessionName(prompt), '');
  assert.equal(sessionName('修复设置页'), '修复设置页');
});

test('handoff component ships every local module its files require', () => {
  const { COMPONENT_FILES } = require('../src/main/components');
  const shipped = new Set(COMPONENT_FILES.handoff);
  for (const name of COMPONENT_FILES.handoff.filter((file) => file.startsWith('src/main/') && file.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
    for (const match of source.matchAll(/require\(['"]\.\/([^'"]+)['"]\)/g)) {
      const required = 'src/main/' + match[1] + '.js';
      assert.ok(shipped.has(required), name + ' requires ' + required + ', but the handoff component does not ship it');
    }
  }
});

test('base verification rejects a package that dropped the koffi native module', t => {
  const { KOFFI_NATIVE, verifyKoffiNative } = require('./build-components');
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-native-'));
  t.after(() => fs.rmSync(resources, { recursive: true, force: true }));
  assert.throws(() => verifyKoffiNative(resources), /koffi native module/);
  const native = path.join(resources, KOFFI_NATIVE.to, 'koffi.node');
  fs.mkdirSync(path.dirname(native), { recursive: true });
  fs.writeFileSync(native, Buffer.alloc(110 * 1024));
  assert.doesNotThrow(() => verifyKoffiNative(resources));
});

test('edition promotion keeps the prior batch on failure and replaces it on success', t => {
  const { promoteEditions } = require('./build-components');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-editions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const editions = path.join(root, 'editions');
  const staged = path.join(root, 'staged');
  const previous = path.join(root, 'previous');
  fs.mkdirSync(editions);
  fs.writeFileSync(path.join(editions, 'old.exe'), 'old release');

  assert.throws(() => promoteEditions(staged, editions, previous), { code: 'ENOENT' });
  assert.deepEqual(fs.readdirSync(editions), ['old.exe']);
  assert.equal(fs.existsSync(previous), false);

  fs.mkdirSync(staged);
  fs.writeFileSync(path.join(staged, 'new.exe'), 'new release');
  promoteEditions(staged, editions, previous);
  assert.deepEqual(fs.readdirSync(editions), ['new.exe']);
  assert.deepEqual(fs.readdirSync(previous), ['old.exe']);
});

test('catalog hashes the exact approved bytes and rejects traversing paths', t => {
  const { componentCatalog, sha256 } = require('./build-components');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-catalog-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = { 'model-api': ['src/model.js'], handoff: ['src/handoff.js'] };
  fs.mkdirSync(path.join(root, 'src'));
  for (const file of Object.values(files).flat()) {
    fs.writeFileSync(path.join(root, file), file);
  }

  const catalog = componentCatalog(root, '1.4.0', files);
  assert.equal(catalog.appVersion, '1.4.0');
  assert.equal(catalog.components.handoff.files['src/handoff.js'], sha256(path.join(root, 'src/handoff.js')));
  assert.throws(() => componentCatalog(root, '1.4.0', { ...files, handoff: ['src/../outside.js'] }), /file/);
  assert.throws(() => componentCatalog(root, '1.4.0', { ...files, handoff: ['src/handoff.js', 'src/handoff.js'] }), /duplicate/);
});

test('Windows components install independently, reject wrong payloads, and retain profile data', { skip: process.platform !== 'win32' }, t => {
  const { spawnSync } = require('node:child_process');
  const { sha256 } = require('./build-components');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'Installed Base');
  const resources = path.join(app, 'resources');
  const roaming = path.join(root, 'roaming');
  const profile = path.join(roaming, 'AI 桌宠');
  const components = path.join(profile, 'components');
  const catalog = { schema: 1, appVersion: '1.4.0', components: {} };
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(resources, 'app.asar'), 'base fixture');
  fs.mkdirSync(profile, { recursive: true });
  const profileData = path.join(profile, 'config.json');
  fs.writeFileSync(profileData, '{"fixture":true}');

  function stage(id, filename) {
    const bundle = path.join(root, id);
    const name = 'src/main/' + filename;
    const payloadFile = path.join(bundle, 'payload', name);
    fs.mkdirSync(path.dirname(payloadFile), { recursive: true });
    fs.writeFileSync(payloadFile, 'approved ' + id);
    fs.copyFileSync(path.join(__dirname, '../build/component-setup.ps1'), path.join(bundle, 'component-setup.ps1'));
    const manifest = path.join(bundle, 'component.json');
    const writeVersion = appVersion => fs.writeFileSync(manifest, JSON.stringify({ schema: 1, id, appVersion }));
    writeVersion('1.4.0');
    catalog.components[id] = { files: { [name]: sha256(payloadFile) } };
    const installed = path.join(components, id, name);
    const run = mode => spawnSync('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(bundle, 'component-setup.ps1'), '-Mode', mode, '-InstallRoot', app
    ], { encoding: 'utf8', windowsHide: true, env: { ...process.env, APPDATA: roaming }, timeout: 30000 });
    return { payloadFile, installed, writeVersion, run };
  }

  const model = stage('model-api', 'model.js');
  const handoff = stage('handoff', 'handoff.js');
  fs.writeFileSync(path.join(resources, 'component-catalog.json'), JSON.stringify(catalog));

  function execute(component, mode, expected = 0) {
    const result = component.run(mode);
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stderr || result.stdout);
  }

  execute(model, 'Install');
  assert.ok(fs.existsSync(model.installed));
  assert.ok(!fs.existsSync(handoff.installed));
  execute(handoff, 'Install');
  assert.ok(fs.existsSync(handoff.installed));
  handoff.writeVersion('1.3.8');
  execute(handoff, 'Install', 1);
  handoff.writeVersion('1.4.0');
  fs.writeFileSync(handoff.payloadFile, 'changed');
  execute(handoff, 'Install', 1);
  assert.equal(fs.readFileSync(handoff.installed, 'utf8'), 'approved handoff');
  fs.writeFileSync(handoff.payloadFile, 'approved handoff');
  const extra = path.join(path.dirname(handoff.payloadFile), 'unexpected.js');
  fs.writeFileSync(extra, 'unexpected');
  execute(handoff, 'Install', 1);
  fs.unlinkSync(extra);
  const link = path.join(path.dirname(handoff.payloadFile), 'unexpected');
  fs.symlinkSync(resources, link, 'junction');
  try {
    execute(handoff, 'Install', 1);
  } finally {
    fs.rmdirSync(link);
  }
  execute(handoff, 'Install');
  execute(model, 'Uninstall');
  assert.ok(!fs.existsSync(model.installed));
  assert.ok(fs.existsSync(handoff.installed));
  execute(handoff, 'Uninstall');
  assert.ok(!fs.existsSync(handoff.installed));
  assert.equal(fs.readFileSync(profileData, 'utf8'), '{"fixture":true}');
});

test('junction builds stage locked production packages including nested versions', t => {
  const { stageLinkedApp } = require('./build-components');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const physical = path.join(root, 'shared');
  const workspace = path.join(root, 'stage');
  for (const name of ['src', 'assets', 'shared', 'stage']) fs.mkdirSync(path.join(root, name));
  fs.symlinkSync(physical, path.join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const packages = { '': {} };
  for (const [name, version, dev] of [['lib', '1.0.0', false], ['lib/node_modules/sub', '2.0.0', false],
    ['lib/node_modules/dev-only', '1.0.0', true]]) {
    const dir = path.join(physical, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }));
    packages['node_modules/' + name] = { version, dev };
  }
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { lib: '1.0.0' } }));
  fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ packages }));
  const config = { directories: { output: 'dist' } };
  stageLinkedApp(root, workspace, config);
  const staged = path.join(config.directories.app, 'node_modules/lib/node_modules');
  assert.equal(JSON.parse(fs.readFileSync(path.join(staged, 'sub/package.json'))).version, '2.0.0');
  assert.equal(fs.existsSync(path.join(staged, 'dev-only')), false);
  assert.equal(config.directories.output, 'dist');
});
function runWindowsPowerShell(script, env = {}, cwd) {
  const { execFileSync } = require('node:child_process');
  const native = path.join(process.env.SystemRoot, 'Sysnative', 'WindowsPowerShell/v1.0/powershell.exe');
  const powershell = fs.existsSync(native) ? native : 'powershell.exe';
  const setup = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  ].join('\n');
  return execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
    Buffer.from(setup + '\n' + script, 'utf16le').toString('base64')], {
    windowsHide: true, timeout: 25000, encoding: 'utf8', stdio: 'pipe', cwd, env: { ...process.env, ...env },
  }).trim();
}

test('shortcut helper Add-Type ignores System.dll in its invocation directory', { skip: process.platform !== 'win32' }, t => {
  const fixture = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'spectretta-plugin-cwd-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const pluginDirectory = path.join(fixture, 'plugins');
  fs.mkdirSync(pluginDirectory);
  fs.writeFileSync(path.join(pluginDirectory, 'System.dll'), 'not a managed assembly');
  const env = {
    SPECTRETTA_LINK_HELPER: path.resolve(__dirname, 'install-shortcuts.ps1'),
    SPECTRETTA_PLUGIN_DIRECTORY: pluginDirectory,
    SPECTRETTA_INSTALL_ROOT: path.join(fixture, 'missing install'),
    SPECTRETTA_DESKTOP: path.join(fixture, 'Desktop'),
    SPECTRETTA_PROGRAMS: path.join(fixture, 'Programs'),
    SPECTRETTA_STARTUP: path.join(fixture, 'Startup'),
  };
  for (const mode of ['Stop', 'Migrate', 'Uninstall']) {
    const script = [
      '$ErrorActionPreference = \'Stop\'',
      '[Environment]::CurrentDirectory = $env:SPECTRETTA_PLUGIN_DIRECTORY',
      'Set-Location -LiteralPath $env:SPECTRETTA_PLUGIN_DIRECTORY',
      `& $env:SPECTRETTA_LINK_HELPER -Mode ${mode} -InstallRoot $env:SPECTRETTA_INSTALL_ROOT -Desktop $env:SPECTRETTA_DESKTOP -Programs $env:SPECTRETTA_PROGRAMS -Startup $env:SPECTRETTA_STARTUP`,
    ].join('\n');
    runWindowsPowerShell(script, env, pluginDirectory);
  }
  assert.equal(fs.existsSync(env.SPECTRETTA_INSTALL_ROOT), false);
  assert.equal(fs.existsSync(env.SPECTRETTA_DESKTOP), false);
  assert.equal(fs.existsSync(env.SPECTRETTA_PROGRAMS), false);
  assert.equal(fs.existsSync(env.SPECTRETTA_STARTUP), false);
});

test('Windows upgrade migrates only owned shortcuts and preserves the startup choice', { skip: process.platform !== 'win32' }, t => {
  const fixture = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'spectretta-links-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const helper = path.resolve(__dirname, 'install-shortcuts.ps1');
  const script = [
    "$root = $env:SPECTRETTA_LINK_FIXTURE",
    // U+20BB7 also exercises characters outside the Chinese Windows ANSI code page.
    "$app = Join-Path $root '已安装 app 𠮷'",
    "$other = Join-Path $root '另一套 app'",
    "$desktop = Join-Path $root '桌面 Desktop'",
    "$programs = Join-Path $root 'Programs'",
    "$startup = Join-Path $root 'Startup'",
    "foreach ($dir in @($app, $other, $desktop, $programs, $startup)) { [void][IO.Directory]::CreateDirectory($dir) }",
    "$old = Join-Path $app 'ToolPerch.exe'",
    "$new = Join-Path $app 'Spectretta.exe'",
    "$foreign = Join-Path $other 'ToolPerch.exe'",
    "foreach ($exe in @($old, $new, $foreign)) { [IO.File]::Copy((Join-Path $env:SystemRoot 'System32/ping.exe'), $exe) }",
    "$shell = New-Object -ComObject Shell.Application",
    "$fs = New-Object -ComObject Scripting.FileSystemObject",
    "$shortApp = $fs.GetFolder($app).ShortPath",
    "if ($env:SPECTRETTA_REQUIRE_SHORT_PATH -and $shortApp -eq $app) { throw 'TEMP did not provide a short alias' }",
    "if ($shortApp -ne $app) { Write-Output 'Verified short alias for shortcut fixture' }",
    "$params = @{ InstallRoot=$shortApp; Desktop=$desktop; Programs=$programs; Startup=$startup }",
    // Initialize the Unicode writer on empty fixture folders. Read back via Explorer's separate API.
    "& $env:SPECTRETTA_LINK_HELPER -Mode Migrate @params",
    "function Make-Link($dir,$name,$target,$argsText='') {",
    "  $lnk=[Spectretta.Shortcut]::new((Join-Path $dir ($name+'.lnk')))",
    "  $lnk.TargetPath=$target",
    "  $lnk.Arguments=$argsText",
    "  $lnk.Save((Split-Path -Parent $target),$target,$name)",
    "}",
    "function Read-Link($dir,$name) { $shell.NameSpace($dir).ParseName($name+'.lnk').GetLink }",
    "Make-Link $desktop 'ToolPerch' $old",
    "Make-Link $desktop 'AI 桌宠' $foreign",
    "Make-Link $desktop 'Spectretta' $new",
    "Make-Link $programs 'ToolPerch' $old",
    "Make-Link $programs 'AI 桌宠' $old",
    "Make-Link $programs 'Spectretta' $new",
    "Make-Link $startup 'AI 桌宠' (Join-Path $shortApp 'ToolPerch.exe') '--startup --profile=𠮷'",
    "& $env:SPECTRETTA_LINK_HELPER -Mode Migrate @params",
    "$params.InstallRoot = $app",
    "& $env:SPECTRETTA_LINK_HELPER -Mode Migrate @params",
    "foreach ($dir in @($desktop,$programs,$startup)) { if((Read-Link $dir 'Spectretta').Path -ine $new){throw 'Missing new shortcut'} }",
    "if ((Read-Link $startup 'Spectretta').Arguments -ne '--startup --profile=𠮷') { throw 'Lost startup arguments' }",
    "if ((Get-ChildItem $programs).Count -ne 1 -or (Get-ChildItem $startup).Count -ne 1) { throw 'Duplicate legacy links' }",
    "if ((Read-Link $desktop 'AI 桌宠').Path -ine $foreign) { throw 'Foreign shortcut was modified' }",
    "& $env:SPECTRETTA_LINK_HELPER -Mode Uninstall @params",
    "& $env:SPECTRETTA_LINK_HELPER -Mode Migrate @params",
    "if ((Get-ChildItem $startup | Measure-Object).Count) { throw 'Startup should remain off' }",
  ].join('\n');
  const result = runWindowsPowerShell(script, { SPECTRETTA_LINK_FIXTURE: fixture, SPECTRETTA_LINK_HELPER: helper });
  if (result) t.diagnostic(result);
});

test('transfer component contains the shared scripts and styles referenced by its HTML', () => {
  const { COMPONENT_FILES } = require('../src/main/components');
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/transfer.html'), 'utf8');
  for (const [, relative] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const asset = path.posix.normalize(path.posix.join('src/renderer', relative));
    assert.ok(COMPONENT_FILES.handoff.includes(asset), asset);
  }
});


describe('installer quit lifecycle', { concurrency: 1, skip: process.platform !== 'win32' }, () => {
test('installer never force-stops processes and refuses unknown old executables', { skip: process.platform !== 'win32' }, async t => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const fixture = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'spectretta-process-'));
  const children = [];
  t.after(async () => {
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode) return;
      const finished = once(child, 'exit');
      child.kill();
      await finished;
    }));
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  const helper = fs.readFileSync(path.join(__dirname, 'install-shortcuts.ps1'), 'utf8');
  assert.doesNotMatch(helper, /\.Kill\(/, '安装退出路径禁止强杀');
  assert.doesNotMatch(helper, /CloseMainWindow/, '不能靠关主窗口假装正常退出');
  assert.match(helper, /--quit-for-update/);
  const nsh = fs.readFileSync(path.join(__dirname, '../build/installer.nsh'), 'utf8');
  assert.match(nsh, /不会强制结束进程/);

  const owned = path.join(fixture, '要升级的 app');
  const foreign = path.join(fixture, '另一个 app');
  const exeName = 'AI桌宠.exe';
  for (const dir of [owned, foreign]) {
    fs.mkdirSync(dir);
    fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'ping.exe'), path.join(dir, exeName));
  }
  const short = runWindowsPowerShell([
    "$fs = New-Object -ComObject Scripting.FileSystemObject",
    "$fs.GetFile($env:SPECTRETTA_PROCESS_EXE).ShortPath",
  ].join('\n'), { SPECTRETTA_PROCESS_EXE: path.join(owned, exeName) });
  if (process.env.SPECTRETTA_REQUIRE_SHORT_PATH) assert.notEqual(short.toLowerCase(), path.join(owned, exeName).toLowerCase());
  if (short.toLowerCase() !== path.join(owned, exeName).toLowerCase()) t.diagnostic('Verified short alias for process fixture');

  async function startFixture(executable, args = ['-t', '127.0.0.1']) {
    const child = spawn(executable, args, { windowsHide: true, stdio: 'ignore' });
    children.push(child);
    await once(child, 'spawn');
    return child;
  }

  const unrelated = await startFixture(path.join(foreign, exeName));
  for (const [executable, installRoot] of [[short, owned], [path.join(owned, exeName), path.dirname(short)]]) {
    const matching = await startFixture(executable);
    assert.throws(() => runWindowsPowerShell('& $env:SPECTRETTA_LINK_HELPER -Mode Stop -InstallRoot $env:SPECTRETTA_INSTALL_ROOT', {
      SPECTRETTA_LINK_HELPER: path.resolve(__dirname, 'install-shortcuts.ps1'),
      SPECTRETTA_INSTALL_ROOT: installRoot,
    }), /cannot quit safely|exit|Stop|Command failed/i);
    assert.doesNotThrow(() => process.kill(matching.pid, 0), '旧版或不支持接口的进程必须继续运行');
    assert.doesNotThrow(() => process.kill(unrelated.pid, 0), '其他安装目录的进程不能被处理');
    matching.kill();
    await once(matching, 'exit');
  }
});

test('installer Stop succeeds when idle and refuses overwrite while isolated --data-dir instances run', { skip: process.platform !== 'win32' }, async t => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const fixture = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'spectretta-stop-iso-'));
  const children = [];
  t.after(async () => {
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode) return;
      const finished = once(child, 'exit');
      child.kill();
      await finished;
    }));
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  const owned = path.join(fixture, 'Spectretta app');
  const resources = path.join(owned, 'resources', 'app', 'src', 'main');
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(resources, 'update-lifecycle.js'), 'module.exports = { marker: "src/main/update-lifecycle.js" };\n');
  const exe = path.join(owned, 'Spectretta.exe');
  runWindowsPowerShell([
    '$src = @"',
    'using System.Threading;',
    'public static class SpectrettaIsoWaiter {',
    '  public static void Main(string[] args) { Thread.Sleep(60000); }',
    '}',
    '"@',
    'Add-Type -TypeDefinition $src -OutputAssembly $env:SPECTRETTA_WAITER_EXE',
  ].join('\n'), { SPECTRETTA_WAITER_EXE: exe });
  runWindowsPowerShell('& $env:SPECTRETTA_LINK_HELPER -Mode Stop -InstallRoot $env:SPECTRETTA_INSTALL_ROOT', {
    SPECTRETTA_LINK_HELPER: path.resolve(__dirname, 'install-shortcuts.ps1'),
    SPECTRETTA_INSTALL_ROOT: owned,
  });

  const isolated = spawn(exe, ['--data-dir=' + path.join(fixture, 'iso')], { windowsHide: true, stdio: 'ignore' });
  children.push(isolated);
  await once(isolated, 'spawn');
  assert.throws(() => runWindowsPowerShell('& $env:SPECTRETTA_LINK_HELPER -Mode Stop -InstallRoot $env:SPECTRETTA_INSTALL_ROOT', {
    SPECTRETTA_LINK_HELPER: path.resolve(__dirname, 'install-shortcuts.ps1'),
    SPECTRETTA_INSTALL_ROOT: owned,
  }), /isolated|unidentified|Stop|Command failed/i);
  assert.doesNotThrow(() => process.kill(isolated.pid, 0), '覆盖安装不得关闭 --data-dir 隔离实例');
});

test('installer detects quit API from asar header member without scanning the archive body', { skip: process.platform !== 'win32' }, async t => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const asar = require('@electron/asar');
  const fixture = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'spectretta-asar-api-'));
  const children = [];
  t.after(async () => {
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode) return;
      const finished = once(child, 'exit');
      child.kill();
      await finished;
    }));
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  const helper = fs.readFileSync(path.join(__dirname, 'install-shortcuts.ps1'), 'utf8');
  assert.match(helper, /Test-AsarHasLifecycleMember/);
  assert.doesNotMatch(helper, /ReadAllBytes\(\$asar\)/);

  async function pack(name, withMember) {
    const src = path.join(fixture, name + '-src');
    fs.mkdirSync(path.join(src, 'src', 'main'), { recursive: true });
    fs.writeFileSync(path.join(src, 'src', 'main', withMember ? 'update-lifecycle.js' : 'main.js'), 'module.exports = 1;\n');
    const destRoot = path.join(fixture, name);
    fs.mkdirSync(path.join(destRoot, 'resources'), { recursive: true });
    await asar.createPackage(src, path.join(destRoot, 'resources', 'app.asar'));
    const exe = path.join(destRoot, 'Spectretta.exe');
    runWindowsPowerShell([
      '$src = @"',
      'using System.Threading;',
      'public static class SpectrettaAsarWaiter {',
      '  public static void Main(string[] args) {',
      '    foreach (var arg in args) if (arg == "--quit-for-update") return;',
      '    Thread.Sleep(60000);',
      '  }',
      '}',
      '"@',
      'Add-Type -TypeDefinition $src -OutputAssembly $env:SPECTRETTA_WAITER_EXE',
    ].join('\n'), { SPECTRETTA_WAITER_EXE: exe });
    return { destRoot, exe };
  }

  const missing = await pack('pack-no', false);
  const present = await pack('pack-yes', true);
  for (const item of [missing, present]) {
    const child = spawn(item.exe, [], { windowsHide: true, stdio: 'ignore' });
    children.push(child);
    await once(child, 'spawn');
    item.child = child;
  }

  assert.throws(() => runWindowsPowerShell('& $env:SPECTRETTA_LINK_HELPER -Mode Stop -InstallRoot $env:SPECTRETTA_INSTALL_ROOT', {
    SPECTRETTA_LINK_HELPER: path.resolve(__dirname, 'install-shortcuts.ps1'),
    SPECTRETTA_INSTALL_ROOT: missing.destRoot,
  }), /cannot quit safely/i);
  assert.throws(() => runWindowsPowerShell('& $env:SPECTRETTA_LINK_HELPER -Mode Stop -InstallRoot $env:SPECTRETTA_INSTALL_ROOT', {
    SPECTRETTA_LINK_HELPER: path.resolve(__dirname, 'install-shortcuts.ps1'),
    SPECTRETTA_INSTALL_ROOT: present.destRoot,
    SPECTRETTA_STOP_TIMEOUT_MS: '1500',
  }), /still running|refused|Timed out|Stop|Command failed/i);
  assert.doesNotThrow(() => process.kill(missing.child.pid, 0));
  assert.doesNotThrow(() => process.kill(present.child.pid, 0));
});

test('supported quit API still refuses to overwrite when the process stays alive', { skip: process.platform !== 'win32' }, async t => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const fixture = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'spectretta-stop-busy-'));
  const children = [];
  t.after(async () => {
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode) return;
      const finished = once(child, 'exit');
      child.kill();
      await finished;
    }));
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  const owned = path.join(fixture, 'live app');
  const resources = path.join(owned, 'resources', 'app', 'src', 'main');
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(resources, 'update-lifecycle.js'), 'module.exports = { flag: "--quit-for-update" };\n');
  const exe = path.join(owned, 'Spectretta.exe');
  runWindowsPowerShell([
    '$src = @"',
    'using System.Threading;',
    'public static class SpectrettaWaiter {',
    '  public static void Main(string[] args) {',
    '    foreach (var arg in args) if (arg == "--quit-for-update") return;',
    '    Thread.Sleep(60000);',
    '  }',
    '}',
    '"@',
    'Add-Type -TypeDefinition $src -OutputAssembly $env:SPECTRETTA_WAITER_EXE',
  ].join('\n'), { SPECTRETTA_WAITER_EXE: exe });
  const child = spawn(exe, [], { windowsHide: true, stdio: 'ignore' });
  children.push(child);
  await once(child, 'spawn');
  assert.throws(() => runWindowsPowerShell('& $env:SPECTRETTA_LINK_HELPER -Mode Stop -InstallRoot $env:SPECTRETTA_INSTALL_ROOT', {
    SPECTRETTA_LINK_HELPER: path.resolve(__dirname, 'install-shortcuts.ps1'),
    SPECTRETTA_INSTALL_ROOT: owned,
    SPECTRETTA_STOP_TIMEOUT_MS: '1500',
  }));
  assert.doesNotThrow(() => process.kill(child.pid, 0), '超时后必须保留仍在运行的安装进程');
});
});
