'use strict';
// Run with the project's Electron binary: node_modules/.bin/electron scripts/test-skill-ui.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, ipcMain } = require('electron');

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-skill-ui-'));
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-skill-profile-')));
const { defaultConfig, defaultState, AGENT_PRESETS } = require('../src/main/config');
const { version } = require('../package.json');

async function main() {
  const config = defaultConfig();
  config.setupWizardDone = true;
  config.components = { pm: true, handoff: true, modelApi: false };
  const meta = {
    version, types: {}, characters: [],
    components: {
      pm: { available: true, installed: true, cliVersion: '1.0.0', cliSource: 'global' },
      handoff: { available: true, installed: true },
      modelApi: { available: false, installed: false },
    },
  };
  let enabled = true;
  let failSet = false;
  let failList = false;
  let legacy = false;
  let listCount = 0;
  const changes = [];
  const urlClicks = [];
  let mapClicks = 0;
  const pmPath = String.raw`X:\Fixture\Developer Tools\.codex\skills\pm`;
  const externalPath = String.raw`X:\Fixture\Shared\very-long-directory-name-for-skill-layout-coverage\.agents\skills\pm`;
  const transferSkills = (tool, handoffMissing = false) => ['handoff', 'takeover'].map(name => {
    const present = !(handoffMissing && name === 'handoff');
    return { name, status: present ? 'current' : 'missing', deployed: present, enabled: present,
      canToggle: true, path: `X:/Fixture/.${tool}/skills/${name}` };
  });
  const pmSkill = { name: 'pm', status: 'current', deployed: true, enabled: true, canToggle: true, origin: 'schlenk' };
  const localTools = () => [{
    id: 'codex', name: 'Codex', present: true, skills: [
      { name: 'future-skill', status: 'unavailable', deployed: false, enabled: false, canToggle: false },
      ...transferSkills('codex', true).reverse(),
      { name: 'dot', status: 'current', deployed: true, enabled: true, canToggle: true },
      { name: 'pm', status: enabled ? 'current' : 'missing', deployed: enabled, enabled, canToggle: true, origin: 'schlenk', path: pmPath },
    ],
  }, {
    id: 'claude', name: 'Claude Code', present: true, skills: [
      pmSkill, ...transferSkills('claude'),
    ],
  }, {
    id: 'antigravity', name: 'Antigravity', present: true, skills: [
      { name: 'pm', status: 'managed', deployed: true, enabled: true, canToggle: false, path: externalPath,
        error: '技能目录由多个工具共享，请在来源工具中管理。' },
    ],
  }, ...[['cursor', 'Cursor'], ['dsh', 'DeepSeek Harness'], ['zcode', 'ZCode']].map(([id, name]) => ({
    id, name, present: true, skills: [pmSkill, ...transferSkills(id)],
  })), { id: 'gemini', name: 'Gemini CLI', present: false, skills: [] }];
  const oldTools = () => [{
    id: 'codex', name: 'Codex', present: true, skills: [
      { name: 'handoff', status: 'current', deployed: true },
      { name: 'takeover', status: 'outdated', deployed: true },
    ],
  }];
  const responses = {
    meta, 'config:get': config, 'state:get': defaultState(), 'agents:presets': AGENT_PRESETS,
    'news:presets': [], 'wsl:distros': [], 'launch:defaults': {},
    'update:state': { phase: 'dev' }, 'environment:scan': { tools: [] },
    'import:summary': { accounts: [], tools: [] },
    'dot:status': { state: 'unpaired', schlenkVersion: '1.0.0', enhanced: true, enabled: true,
      cli: 'schlenk dot status' },
  };
  for (const [channel, payload] of Object.entries(responses)) ipcMain.handle(channel, () => payload);
  ipcMain.handle('skills:list', () => {
    listCount++;
    if (failList) throw new Error('隔离测试的读取失败');
    return { tools: legacy ? oldTools() : localTools() };
  });
  ipcMain.handle('skills:set', async (_event, patch) => {
    changes.push(patch);
    await delay(120);
    if (failSet) return { ok: false, error: '隔离测试的恢复失败', tools: localTools() };
    enabled = patch.enabled;
    return { ok: true, tools: localTools() };
  });
  ipcMain.on('open-agent-map', () => { mapClicks++; });
  ipcMain.on('open-external', (_event, url) => urlClicks.push(url));

  const win = new BrowserWindow({
    show: false, width: 1060, height: 920, useContentSize: true,
    webPreferences: { preload: path.join(__dirname, '../src/main/preload.js'), sandbox: false },
  });
  win.webContents.on('console-message', (_event, message) => console.error(message.message));
  const js = (code) => win.webContents.executeJavaScript(code);
  async function until(code) {
    for (let index = 0; index < 60; index++) {
      const result = await js(code);
      if (result) return result;
      await delay(30);
    }
    throw new Error('页面等待超时 ' + code + ' ' + await js('document.querySelector("#environment-status").textContent'));
  }
  async function capture(name) {
    // A hidden window can take a few frames to update at a new size or zoom.
    for (let attempt = 0; attempt < 5; attempt++) {
      await delay(150);
      const img = await win.capturePage().catch(() => null);
      if (attempt === 0 || !img || img.isEmpty()) continue;
      fs.writeFileSync(path.join(out, name + '.png'), img.toPNG());
      return;
    }
    throw new Error('截图失败 ' + name);
  }
  async function measureActions() {
    return js(`(() => {
      const host = document.querySelector('.component-actions');
      const actions = [...host.children].map(el => el.getBoundingClientRect());
      const bounds = host.getBoundingClientRect();
      const inside = actions.every(r => r.left >= bounds.left - 1 && r.right <= bounds.right + 1);
      const rows = [...new Set(actions.map(r => r.top))];
      const clear = actions.every(a => actions.every(b => a.top === b.top || a.bottom + 7 <= b.top || b.bottom + 7 <= a.top));
      return { inside, clear, rows: rows.length, count: actions.length };
    })()`);
  }
  await win.loadFile(path.join(__dirname, '../src/renderer/settings.html'), { hash: 'components' });
  await until("!document.querySelector('#open-agent-map').classList.contains('hidden') && !document.querySelector('#tab-components').classList.contains('hidden')");
  assert.deepEqual(await measureActions(), { inside: true, clear: true, rows: 1, count: 4 });
  await capture('extensions-desktop');

  win.setContentSize(760, 1040);
  win.webContents.setZoomFactor(1.65);
  await until('innerWidth < 500');
  assert.ok((await measureActions()).rows > 1);
  assert.deepEqual(await measureActions().then(({ inside, clear, count }) => ({ inside, clear, count })),
    { inside: true, clear: true, count: 4 });
  await js("document.querySelector('.component-actions').scrollIntoView({ block: 'center' })");
  await capture('extensions-narrow-zoom-165');
  await js(`for (const selector of ['#open-agent-map','#component-packs','#component-pm','.component-actions a']) {
    document.querySelector(selector).click();
  }`);
  await until("document.querySelector('#dot-status').textContent === '等待配对'");
  assert.equal(mapClicks, 1);
  assert.equal(urlClicks.length, 2);
  assert.match(urlClicks[0], /Spectretta\/releases/);
  assert.match(urlClicks[1], /Schlenk\/releases/);
  assert.equal(await js('document.activeElement.id'), 'dot-title');
  await capture('dot-narrow-zoom-165');

  const codexSwitch = "document.querySelector('[data-skill-tool=codex][data-skill-name=pm] input')";
  await js("location.hash = 'skills'");
  await until(codexSwitch + '?.checked');
  assert.deepEqual(await js("[...document.querySelectorAll('.skill-group h2')].map(heading => heading.textContent)"),
    ['项目协作', 'Dot 接单', '会话转接', '会话接手', 'future-skill']);
  assert.equal(await js("document.querySelectorAll('.skill-group ul li').length"), 18);
  assert.equal(await js("document.querySelector('[data-skill-tool=antigravity] input').disabled"), true);
  assert.match(await js("document.querySelector('[data-skill-tool=antigravity]').textContent"), /共享/);
  assert.equal(await js("document.querySelector('.skill-path').getClientRects().length"), 0);
  await js("document.querySelector('#skills-paths').click()");
  assert.ok(await js("document.querySelector('.skill-path').getClientRects().length"));
  await js(codexSwitch + '.click(); ' + codexSwitch + '.click()');
  await until(codexSwitch + '?.checked === false');
  assert.deepEqual(changes, [{ tool: 'codex', skill: 'pm', enabled: false }]);
  assert.equal(await js("document.querySelector('[data-skill-tool=claude] input').checked"), true);
  assert.match(await js(codexSwitch + '.closest("li").textContent'), /Schlenk 入口已暂停/);
  assert.equal(await js(`[...document.querySelectorAll('.skill-row,.skill-row code,.skill-switch')].every(el => {
    const r = el.getBoundingClientRect();
    const bounds = document.querySelector('main').getBoundingClientRect();
    return r.left >= bounds.left - 1 && r.right <= bounds.right + 1 && el.scrollWidth <= el.clientWidth + 1;
  })`), true);
  await capture('skills-paths-narrow-zoom-165');
  await js("document.querySelector('#skills-paths').click()");
  await capture('skills-narrow-zoom-165');

  failSet = true;
  await js(codexSwitch + '.click()');
  await until("document.querySelector('#skill-msg').textContent.includes('恢复失败')");
  assert.equal(await js(codexSwitch + '.checked'), false);
  assert.deepEqual(changes.at(-1), { tool: 'codex', skill: 'pm', enabled: true });
  failList = true;
  await js("document.querySelector('#skills-refresh').click()");
  await until("document.querySelector('#skill-msg').textContent.includes('读取失败')");
  assert.equal(await js(codexSwitch + '.disabled'), true);
  failSet = failList = false;
  await js("document.querySelector('#skills-refresh').click()");
  await until(codexSwitch + '.disabled === false');
  assert.equal(listCount, 3);
  await js(codexSwitch + '.click()');
  await until(codexSwitch + '.checked');

  win.setContentSize(1060, 920);
  win.webContents.setZoomFactor(1);
  await until('innerWidth >= 1000');
  await capture('skills-desktop');
  await js("document.querySelectorAll('.skill-group')[2].scrollIntoView({ block: 'start' })");
  await capture('skills-desktop-transfer');
  legacy = true;
  await js("document.querySelector('#skills-refresh').click()");
  await until("document.querySelector('[data-skill-name=takeover] button[data-skill-action=install]')");
  assert.equal(await js("document.querySelectorAll('[role=switch]').length"), 0);
  console.log('Electron renderer checks passed. Screenshots: ' + out);
}

app.whenReady().then(main).then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
