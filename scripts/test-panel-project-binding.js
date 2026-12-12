'use strict';

// Run with node scripts/test-panel-project-binding.js. All IPC and project roots
// belong to the isolated fixture. The real Electron renderer handles the UI.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), [__filename], {
    env, stdio: 'inherit', timeout: 60000, windowsHide: true,
  });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

const { app, BrowserWindow } = require('electron');
const { buildCockpit } = require('../src/main/cockpit');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-panel-binding-'));
const evidence = process.env.SPECTRETTA_PANEL_EVIDENCE;
app.setPath('userData', profile);
app.disableHardwareAcceleration();

const rootA = 'C:/fixture/Alpha';
const rootB = 'C:/fixture/Beta';
const rootEmpty = 'C:/fixture/Empty';
function model(name, lane = 'confirm', decision = '') {
  const item = {
    source: 'legacy', id: 'T-101', title: name + ' 验收', summary: name + ' 结果',
    gap: '待检查', needsHuman: true, head: 'aaaa1111',
    deliverable: 'dist/example.png', worktree: 'C:/fixture/' + name,
    ...(decision ? { ack: { decision, note: '测试反馈', at: '2026-12-11' } } : {}),
  };
  const result = buildCockpit({ project: { name }, lanes: [{ key: lane, items: [item] }] });
  result.lanes.find(candidate => candidate.key === lane).items[0].deliverablePath = 'dist/example.png';
  return result;
}
const fixture = {
  rootA, rootB, rootEmpty, A: model('Alpha'), B: model('Beta'),
  landedA: model('Alpha', 'landed', 'ok'), landedB: model('Beta', 'landed', 'ok'),
  blockedB: model('Beta', 'blocked', 'issue'),
  empty: buildCockpit({ project: { name: 'Empty' }, lanes: [] }),
  data: {
    character: 'deepseek', why: 'Fixture', colors: ['#203170', '#536ba9', '#9fb0d9'],
    characters: [], launchLabel: 'Cursor', snapshots: {},
    config: { appearance: { character: 'auto', scale: 1, volume: .5, peakMode: 'default' }, providers: [] },
    capabilities: { handoff: true, pm: true },
  },
};
const preload = path.join(profile, 'fixture.js');
fs.writeFileSync(preload, `
  const fixture = ${JSON.stringify(fixture)};
  const listeners = {};
  window.calls = [];
  window.pending = {};
  window.models = {[fixture.rootA]: fixture.A, [fixture.rootB]: fixture.B, [fixture.rootEmpty]: fixture.empty};
  window.deferRead = new Set();
  window.failRead = new Set();
  window.failAck = false;
  window.deferAck = false;
  window.failDeliverable = false;
  window.fixture = fixture;
  window.pet = {
    send() {},
    on: (channel, fn) => listeners[channel] = fn,
    invoke: async channel => channel === 'project:workspace' ? { project: fixture.rootA } : null,
  };
  window.projectPanel = { candidates: async () => [], copyReference: () => true };
  window.cockpit = {
    read: async root => {
      calls.push({ channel: 'read', root });
      if (deferRead.has(root)) return new Promise((resolve, reject) => pending[root] = { resolve, reject });
      if (failRead.has(root)) throw Error('读取失败（隔离夹具）');
      return models[root];
    },
    ack: async payload => {
      calls.push({ channel: 'ack', payload });
      if (failAck) throw Error('写入失败（隔离夹具）');
      if (deferAck) return new Promise(resolve => pending.ack = { resolve });
      const result = payload.decision === 'issue' ? fixture.blockedB :
        payload.root === fixture.rootA ? fixture.landedA : fixture.landedB;
      models[payload.root] = result;
      return { model: result };
    },
    open: async () => false,
    openAcceptanceDeliverable: async payload => {
      calls.push({ channel: 'deliverable', payload });
      return !failDeliverable;
    },
  };
  window.emit = (channel, payload) => listeners[channel]?.(payload);
  window.openProject = root => emit('project:open', { root, id: 'T-101', source: 'legacy', kind: 'acceptance' });
`);

const results = [];
async function testRenderer(win) {
  const run = js => win.webContents.executeJavaScript(js);
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (js) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await run('!!(' + js + ')')) return;
      await sleep(25);
    }
    throw new Error('Timed out: ' + js);
  };
  const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const shot = async name => {
    if (!evidence) return;
    // Hidden BrowserWindow compositing may pause the entrance animation.
    await run('document.getAnimations().forEach(animation => animation.finish())');
    await sleep(100);
    fs.writeFileSync(path.join(evidence, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  const snapshot = async (name, js, expected) => {
    const result = await run(js);
    assert.deepEqual(result, expected, name);
    results.push({ name, result });
  };
  const state = '( { root: document.querySelector("#project-root").value, title: document.querySelector(".cp-title")?.textContent ?? null, inert: document.querySelector("#project-results").inert } )';
  const actions = 'calls.filter(call => call.channel !== "read")';
  await run('emit("data",fixture.data); openProject(fixture.rootA)');
  await until('document.querySelector(".cp-card.selected")');
  await snapshot('acceptance-entry', state, { root: rootA, title: 'Alpha 验收', inert: false });
  await snapshot('entry-focus', 'document.activeElement === document.querySelector(".cp-card.selected summary")', true);
  await shot('project-alpha');

  await run('window.oldAck = document.querySelector(".cp-ack-ok"); window.oldDelivery = document.querySelector(".cp-deliverable-open"); deferRead.add(fixture.rootA); document.querySelector("#project-refresh").click()');
  await until('pending[fixture.rootA]');
  await snapshot('same-root-refresh', state, { root: rootA, title: 'Alpha 验收', inert: true });
  await run('oldAck.click(); oldDelivery.click()');
  await snapshot('pending-card-operations', actions, []);
  await run('deferRead.delete(fixture.rootA); pending[fixture.rootA].resolve(fixture.A)');
  await until('!document.querySelector("#project-results").inert');

  await run('deferRead.add(fixture.rootB); openProject(fixture.rootB)');
  await until('pending[fixture.rootB]');
  await snapshot('cross-root-reading', state, { root: rootB, title: null, inert: true });
  await run('oldAck.click(); oldDelivery.click(); deferRead.delete(fixture.rootB); pending[fixture.rootB].reject(Error("Beta 读取失败（隔离夹具）"))');
  await until('document.querySelector("#project-message").textContent.includes("Beta 读取失败")');
  await snapshot('cross-root-failure', state, { root: rootB, title: null, inert: false });
  await snapshot('cross-root-operations', actions, []);
  await shot('project-beta-read-failed');

  // Same acceptance entry retries after failure, even with identical id and head.
  await run('openProject(fixture.rootB)');
  await until('document.querySelector(".cp-title")?.textContent === "Beta 验收"');
  await snapshot('entry-retry', state, { root: rootB, title: 'Beta 验收', inert: false });
  await run('failDeliverable = true');
  await click('.cp-deliverable-open');
  await until('document.querySelector(".cp-deliverable-open").nextElementSibling.textContent.includes("重试")');
  await run('failDeliverable = false');
  await click('.cp-deliverable-open');
  await until('!document.querySelector(".cp-deliverable-open").disabled');
  const deliverable = { root: rootB, id: 'T-101', source: 'legacy', head: 'aaaa1111' };
  await snapshot('deliverable-retry', actions, [{ channel: 'deliverable', payload: deliverable }, { channel: 'deliverable', payload: deliverable }]);

  await click('.cp-ack-issue');
  await snapshot('empty-feedback-disabled', 'document.querySelector(".cp-reason-send").disabled', true);
  await run('const input = document.querySelector(".cp-reason-input"); input.value = "测试反馈"; input.dispatchEvent(new Event("input")); failAck = true');
  await click('.cp-reason-send');
  await until('document.querySelector(".cp-ack-error")?.textContent.includes("写入失败")');
  await snapshot('feedback-retry-enabled', 'document.querySelector(".cp-reason-send").disabled', false);
  await run('failAck = false');
  await click('.cp-reason-send');
  await until('document.querySelector(".cp-card.cp-blocked")');
  const feedback = { ...deliverable, decision: 'issue', note: '测试反馈' };
  await snapshot('feedback-project-binding', 'calls.filter(c => c.channel === "ack")',
    [{ channel: 'ack', payload: feedback }, { channel: 'ack', payload: feedback }]);
  await shot('project-beta-feedback');

  // A response that finishes last must never replace a newer project read.
  await run('models[fixture.rootB] = fixture.B; deferRead.add(fixture.rootA); openProject(fixture.rootA)');
  await until('pending[fixture.rootA]');
  // Ignore already resolved promise from earlier refresh; wait for actual third read.
  await until('calls.filter(c => c.channel === "read" && c.root === fixture.rootA).length >= 3');
  await run('openProject(fixture.rootB)');
  await until('document.querySelector(".cp-title")?.textContent === "Beta 验收"');
  await run('deferRead.delete(fixture.rootA); pending[fixture.rootA].resolve(fixture.A)');
  await sleep(100);
  await snapshot('out-of-order-read', state, { root: rootB, title: 'Beta 验收', inert: false });

  // An already sent acknowledgement stays bound to Alpha. Its late result cannot
  // alter Beta. Beta can then be accepted independently.
  await run('openProject(fixture.rootA)');
  await until('document.querySelector(".cp-title")?.textContent === "Alpha 验收"');
  await run('deferAck = true');
  await click('.cp-ack-ok');
  await until('pending.ack');
  await run('openProject(fixture.rootB)');
  await until('document.querySelector(".cp-title")?.textContent === "Beta 验收"');
  await run('deferAck = false; pending.ack.resolve({model: fixture.landedA})');
  await sleep(100);
  await snapshot('late-ack-result', state, { root: rootB, title: 'Beta 验收', inert: false });
  await click('.cp-ack-ok');
  await until('document.querySelector(".cp-card.cp-landed")');
  await snapshot('approval-project-binding', 'calls.filter(c => c.channel === "ack").slice(-2)', [
    { channel: 'ack', payload: { ...deliverable, root: rootA, decision: 'ok', note: '' } },
    { channel: 'ack', payload: { ...deliverable, decision: 'ok', note: '' } },
  ]);
  await shot('project-beta-approved');

  // A -> B -> A also invalidates the first A response.
  await run('models[fixture.rootA] = fixture.A; delete pending[fixture.rootA]; deferRead.add(fixture.rootA); openProject(fixture.rootA)');
  await until('pending[fixture.rootA]');
  await run('window.oldRead = pending[fixture.rootA]; deferRead.delete(fixture.rootA); openProject(fixture.rootB); openProject(fixture.rootA)');
  await until('document.querySelector(".cp-title")?.textContent === "Alpha 验收"');
  await run('oldRead.resolve(fixture.landedA)');
  await sleep(100);
  await snapshot('same-root-out-of-order', '({ title: document.querySelector(".cp-title")?.textContent, lane: document.querySelector(".cp-card")?.closest(".cp-lane").dataset.lane })', { title: 'Alpha 验收', lane: 'confirm' });

  await run('failRead.add(fixture.rootA); document.querySelector("#project-refresh").click()');
  await until('document.querySelector("#project-message").textContent.includes("读取失败")');
  await snapshot('same-root-failure', state, { root: rootA, title: null, inert: false });
  await run('failRead.delete(fixture.rootA); document.querySelector("#project-refresh").click()');
  await until('document.querySelector(".cp-title")?.textContent === "Alpha 验收"');
  await snapshot('manual-refresh-retry', state, { root: rootA, title: 'Alpha 验收', inert: false });

  await run('const field = document.querySelector("#project-root"); field.value = fixture.rootB; field.dispatchEvent(new Event("input"));');
  await snapshot('manual-directory-edit-clears-card', state, { root: rootB, title: null, inert: false });
  await click('#project-refresh');
  await until('document.querySelector(".cp-title")?.textContent === "Beta 验收"');
  await snapshot('manual-directory-refresh', state, { root: rootB, title: 'Beta 验收', inert: false });

  await run('emit("project:open",{root: fixture.rootEmpty, kind:"acceptance"})');
  await until('document.querySelector(".cp-empty")');
  await snapshot('compact-empty-groups', '({counts: document.querySelectorAll(".cp-count").length, closed: document.querySelector(".cp-count-closed")?.textContent, visibleLanes: [...document.querySelectorAll(".cp-lane")].filter(n=>getComputedStyle(n).display!=="none").length})', { counts: 7, closed: '已结束 0', visibleLanes: 0 });
  await shot('project-empty');
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 560, height: 820, show: false, webPreferences: { preload, contextIsolation: false, backgroundThrottling: false } });
  try {
    await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'panel.html'));
    await testRenderer(win);
    console.log('T-285 real Electron project binding: ' + results.length + ' checks passed');
    if (evidence) fs.writeFileSync(path.join(evidence, 'results.json'), JSON.stringify(results, null, 2));
  } catch (error) {
    console.error(error);
    if (evidence) fs.writeFileSync(path.join(evidence, 'results.json'), JSON.stringify([...results, { error: String(error) }], null, 2));
    app.exit(1);
    return;
  }
  win.destroy();
  app.quit();
});
