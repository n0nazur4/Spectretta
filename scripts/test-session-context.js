'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { takeoverPrompt } = require('../src/main/handoff');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch context '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'repo');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  const reader = path.join(dir, 'session-reader.js');
  fs.copyFileSync(require.resolve('../src/main/session-reader'), reader);
  const from = path.join(dir, 'source log.jsonl');
  fs.writeFileSync(from, [
    { type: 'session_meta', payload: { cwd: root } },
    { type: 'user', message: { role: 'user', content: '继续 Widget 功能' } }
  ].map(row => JSON.stringify(row)).join('\n'));
  const run = (...args) => spawnSync(process.execPath, [reader, '--from', from, ...args], { encoding: 'utf8' });
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r;
  };
  return { dir, root, from, run, git };
}

test('独立分发的读取器按指定会话和 scoped 当前源码接手', t => {
  const { dir, root, run, git } = fixture(t);
  git(root, 'init', '-q');
  const doc = path.join(root, 'HANDOFF.md');
  fs.writeFileSync(doc, '保留旧文档');
  fs.writeFileSync(path.join(root, '.gitignore'), 'src/private.js\n');
  fs.writeFileSync(path.join(root, 'src', 'feature [draft].js'), 'const Widget = 1;\n');
  fs.writeFileSync(path.join(root, 'src', 'private.js'), 'const Widget = 2;\n');
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'other.js'), 'const Widget = 3;\n');
  fs.symlinkSync(other, path.join(root, 'src', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');

  const read = run();
  assert.equal(read.status, 0, read.stderr);
  assert.match(JSON.stringify(JSON.parse(read.stdout).messages), /继续 Widget 功能/);
  const searched = run('--workspace', root, '--scope', 'src', '--find', 'Widget');
  assert.equal(searched.status, 0, searched.stderr);
  const found = JSON.parse(searched.stdout);
  assert.deepEqual(found.results, [{ path: 'src/feature [draft].js', line: 1, text: 'const Widget = 1;' }]);
  assert.equal('messages' in found, false);
  assert.equal(run('--scope', 'src/linked/other.js').status, 1);
  assert.equal(run('--scope', 'src/../HANDOFF.md').status, 1);
  assert.equal(run('--scope', '.').status, 1);
  assert.equal(fs.readFileSync(doc, 'utf8'), '保留旧文档');
});

test('相同 Git 项目的另一棵工作树也不能成为此次导航的目标', t => {
  const { dir, root, run, git } = fixture(t);
  git(root, 'init', '-q');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'fixture');
  const linked = path.join(dir, 'linked tree');
  git(root, 'worktree', 'add', '--detach', linked);
  fs.mkdirSync(path.join(linked, 'src'), { recursive: true });
  const result = run('--workspace', linked, '--scope', 'src');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /不同工作树/);
});

test('非 Git 目录允许明确文件并报告输出截断', t => {
  const { root, run } = fixture(t);
  const name = 'src/plain.txt';
  fs.writeFileSync(path.join(root, name), 'abc\n'.repeat(9000));
  const result = run('--scope', name, '--find', 'abc');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.git, false);
  assert.equal(report.limited, true);
  assert.equal(report.results.length, 30);
  assert.equal(run('--scope', 'src').status, 1);
});

test('无技能的接手指令包含导航和原始引用，不把 Unix 特殊字符转成路径分隔符', () => {
  const from = '/mnt/d/local session/with"quote\\.jsonl';
  const text = takeoverPrompt(null, { from, reader: '/opt/ToolPerch/session-reader.js',
    workspace: '/mnt/d/repo with spaces', tool: 'custom' });
  assert.ok(text.includes(JSON.stringify(from)));
  assert.match(text, /--workspace "\/mnt\/d\/repo with spaces"/);
  assert.match(text, /--scope.*--find/);
});

test('安装 skill 时也提供导航，显式旧文档依然可独立接手', t => {
  const { dir, from } = fixture(t);
  const skill = path.join(dir, '.codex', 'skills', 'takeover');
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '# takeover');
  assert.match(takeoverPrompt(null, { home: dir, tool: 'codex', from, reader: '/local/reader.js' }),
    /^\$takeover --from .*--reader .*--scope.*--find/);
  assert.equal(takeoverPrompt(path.join(dir, 'HANDOFF-示例.md'), { home: dir, tool: 'codex' }), '$takeover 示例');
});
