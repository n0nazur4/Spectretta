'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const vm = require('node:vm');
const { watchPetDisplay } = require('../src/main/pet-display-recovery');

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 });
  const gpu = { type: 'GPU', pid: process.pid + 1, creationTime: Date.now() - 10000, cpu: { cumulativeCPUUsage: 2 } };
  const state = {
    visible: true, idle: 'active', ready: true, gpu, probes: [], resets: [], paints: 0, refreshes: 0,
    metrics: [{ type: 'Browser', pid: process.pid }, gpu],
  };
  const app = Object.assign(new EventEmitter(), { getAppMetrics: () => state.metrics });
  const power = Object.assign(new EventEmitter(), { getSystemIdleState: () => state.idle });
  const ipc = new EventEmitter();
  const contents = Object.assign(new EventEmitter(), {
    send(name, id) { assert.equal(name, 'pet:probe-frame'); state.probes.push(id); },
    invalidate() { state.paints++; }, isDestroyed: () => false, isLoadingMainFrame: () => false,
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: contents, isDestroyed: () => false, isVisible: () => state.visible, isMinimized: () => false,
  });
  const stop = watchPetDisplay({
    app, win, powerMonitor: power, ipcMain: ipc, canRun: () => state.ready,
    refresh() { state.refreshes++; },
    resetGpu(_app, sample) { state.resets.push(sample.pid); return true; },
  });
  t.after(stop);
  const reply = (kind, id = state.probes.at(-1), sender = contents) => ipc.emit('pet:frame-' + kind, { sender }, id);
  const tick = ms => t.mock.timers.tick(ms);
  function stall() {
    power.emit('resume');
    reply('pending');
    tick(4000);
    reply('pending');
  }
  return Object.assign(state, { app, win, power, ipc, reply, tick, stall, stop });
}

test('resume and show repaint immediately, only the current pet and generation may acknowledge', t => {
  const f = fixture(t);
  f.power.emit('resume');
  assert.equal(f.paints, 1);
  assert.equal(f.refreshes, 1);
  f.reply('ready');
  f.tick(5000);
  assert.equal(f.probes.length, 1);
  f.win.emit('show');
  assert.equal(f.paints, 2);
  f.reply('ready', f.probes[0]);
  f.reply('ready', f.probes[1], {});
  f.tick(4000);
  assert.equal(f.paints, 3);
  f.reply('pending');
  f.reply('ready');
  f.tick(6000);
  assert.deepEqual(f.resets, []);
});

test('sleep, lock, hide, navigation and shutdown cancel the retry without showing a hidden window', t => {
  const f = fixture(t);
  f.power.emit('suspend');
  f.win.emit('show');
  f.power.emit('lock-screen');
  f.power.emit('resume');
  f.visible = false;
  f.power.emit('unlock-screen');
  assert.equal(f.paints, 0);
  f.visible = true;
  f.ready = false;
  f.win.emit('show');
  assert.equal(f.paints, 0);
  f.ready = true;
  for (const [source, event] of [[f.power, 'suspend'], [f.win, 'hide'], [f.win.webContents, 'did-start-loading'],
    [f.power, 'lock-screen'], [f.app, 'before-quit']]) {
    f.stall();
    source.emit(event);
    f.tick(7000);
    assert.deepEqual(f.resets, [], event);
    if (event === 'lock-screen') f.power.emit('unlock-screen');
  }
  assert.equal(f.ipc.listenerCount('pet:frame-ready'), 0);
  assert.equal(f.power.listenerCount('resume'), 0);
  assert.equal(f.win.listenerCount('show'), 0);
});

test('two unanswered probes with responsive JS and a stalled GPU trigger one bounded recovery', t => {
  const f = fixture(t);
  f.stall();
  f.tick(5999);
  assert.deepEqual(f.resets, []);
  f.tick(1);
  assert.deepEqual(f.resets, [f.gpu.pid]);
  f.tick(1200);
  assert.equal(f.paints, 3);
  assert.equal(f.probes.length, 2);
  f.stall();
  f.tick(6000);
  f.tick(3600000);
  assert.equal(f.probes.length, 4);
  assert.equal(f.resets.length, 1);
});

test('a hidden or unresponsive renderer never authorizes a GPU restart', t => {
  const f = fixture(t);
  f.power.emit('resume');
  f.tick(4000);
  f.reply('pending', f.probes.at(-1), {});
  f.tick(6000);
  assert.deepEqual(f.resets, []);
  f.stall();
  f.visible = false;
  f.tick(6000);
  assert.deepEqual(f.resets, []);
});

test('a window disappearing during the final repaint does not throw or repeat the reset', t => {
  const f = fixture(t);
  f.stall();
  f.tick(6000);
  f.win.webContents.invalidate = () => { throw Error('destroyed'); };
  f.tick(1200);
  assert.equal(f.resets.length, 1);
  assert.equal(f.refreshes, 2);
});

test('Windows verifies the pinned handle and rechecks the Electron metrics before resetting', () => {
  const source = fs.readFileSync(require.resolve('../src/main/pet-display-recovery'), 'utf8');
  const actions = [], handle = {};
  let created = 1700000000000;
  const gpu = { type: 'GPU', pid: 99, creationTime: created + 0.725, cpu: { cumulativeCPUUsage: 1 } };
  const app = { getAppMetrics: () => [{ type: 'Browser', pid: 20 }, gpu] };
  const mock = {
    OpenProcess(_access, _inherit, pid) { assert.equal(pid, 99); return handle; },
    GetProcessTimes(h, buf) {
      assert.equal(h, handle);
      buf.writeBigUInt64LE(BigInt(created + 11644473600000) * 10000n);
      return true;
    },
    TerminateProcess(h) { assert.equal(h, handle); actions.push('reset'); return true; },
    CloseHandle(h) { assert.equal(h, handle); actions.push('close'); },
  };
  const ctx = { process: { platform: 'win32', pid: 20 }, Buffer, module: {},
    require: () => ({ load: () => ({ func: signature => mock[signature.match(/(\w+)\(/)[1]] }) }) };
  const attempt = vm.runInNewContext(source + '\n() => resetOwnGpu(app, sample)', Object.assign(ctx,
    { app, sample: { pid: gpu.pid, creationTime: gpu.creationTime, cpu: 1 } }));
  created++;
  assert.equal(attempt(), false);
  created--;
  gpu.cpu.cumulativeCPUUsage++;
  assert.equal(attempt(), false);
  gpu.cpu.cumulativeCPUUsage--;
  assert.equal(attempt(), true);
  assert.deepEqual(actions, ['close', 'close', 'reset', 'close']);
});

for (const [label, change] of Object.entries({
  'GPU made progress': f => f.gpu.cpu.cumulativeCPUUsage++,
  'GPU changed': f => f.gpu.pid++,
  'PID reused': f => f.gpu.creationTime++,
  'missing CPU counter': f => delete f.gpu.cpu,
  'missing GPU': f => f.metrics.pop(),
  'multiple GPUs': f => f.metrics.push({ ...f.gpu }),
  'another app': f => f.metrics[0].pid++,
  'locked': f => { f.idle = 'locked'; },
  'idle': f => { f.idle = 'idle'; },
  'unknown': f => { f.idle = 'unknown'; },
  'renderer loading': f => { f.win.webContents.isLoadingMainFrame = () => true; },
  'metrics unavailable': f => { f.app.getAppMetrics = () => { throw Error('no metrics'); }; },
})) {
  test('skip recovery when ' + label, t => {
    const f = fixture(t);
    f.stall();
    change(f);
    f.tick(6000);
    assert.deepEqual(f.resets, []);
  });
}

test('the renderer expires the stale ¥4.44/h bubble immediately and only acknowledges after two frames', () => {
  const source = fs.readFileSync(require.resolve('../src/renderer/pet.js'), 'utf8');
  const frames = new Map(), sent = [];
  let probe, next = 0;
  const ctx = {
    window: { pet: { on(name, fn) { assert.equal(name, 'pet:probe-frame'); probe = fn; },
      send(name, id) { sent.push([name, id]); } } },
    character: 'codex', providerForCharacter: () => ({ id: 'test' }), shortName: () => 'test',
    data: { config: { appearance: { bubbleOn: true } }, usageRates: { test: {
      kind: 'money', currency: 'CNY', perHour: 4.44, elapsedMs: 60000, expiresAt: Date.now() - 1,
    } } },
    document: { hidden: false }, bubbleMode: 'usage-rate',
    hideBubble() { ctx.bubbleMode = null; }, clearTimeout,
    requestAnimationFrame(fn) { frames.set(++next, fn); return next; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  const frame = () => { const [id, fn] = frames.entries().next().value; frames.delete(id); fn(); };
  const rates = source.slice(source.indexOf('  let rateTimer = null;'), source.indexOf('  function armBubbleTimer()'));
  const probeSource = source.slice(source.indexOf('  let probeFrame;'), source.indexOf("  window.pet.on('data',"));
  vm.runInNewContext(rates + probeSource, ctx);
  probe(1);
  assert.equal(ctx.bubbleMode, null);
  frame();
  assert.deepEqual(sent, [['pet:frame-pending', 1]]);
  ctx.bubbleMode = 'notice';
  probe(2);
  assert.equal(ctx.bubbleMode, 'notice');
  assert.equal(frames.size, 1);
  frame();
  assert.deepEqual(sent.at(-1), ['pet:frame-pending', 2]);
  frame();
  assert.deepEqual(sent.at(-1), ['pet:frame-ready', 2]);
  ctx.document.hidden = true;
  probe(3);
  assert.equal(frames.size, 0);
  assert.equal(sent.length, 3);
});
