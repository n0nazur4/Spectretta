'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createNetworkWatch } = require('../src/main/network-watch');
const MIN = 60000;
function fixture() {
  let time = 100 * MIN, allowed = true, active = ['codex', 'agy'], snapshot = { services: [], events: [] };
  const reads = [], alerts = [], saved = [];
  const options = { read: async opts => { reads.push(opts); return snapshot; }, activeApps: () => active,
    canAlert: () => allowed, notify: value => alerts.push(value), now: () => time, persist: value => saved.push(value) };
  const watch = createNetworkWatch(options);
  return { watch, options, reads, alerts, saved, set snapshot(value) { snapshot = value; },
    set allowed(value) { allowed = value; }, set active(value) { active = value; },
    get time() { return time; }, advance(minutes) { time += minutes * MIN; },
    fail(apps = ['codex']) { snapshot = { services: apps.map(appType => ({ appType, label: appType })),
      events: apps.map(appType => ({ appType, kind: 'timeout', at: time - 1000, firstAt: time - 2000, count: 2, label: '连接超时' })) }; return snapshot; } };
}
test('连续故障才按需探测，多个工具合并，重复及重启限频', async () => {
  const f = fixture();
  const data = f.fail(); data.events[0].count = 1;
  await f.watch.tick(); assert.equal(f.alerts.length, 0); assert.deepEqual(f.reads, [{ probe: false }]);
  f.fail(['codex', 'agy']); await f.watch.tick();
  assert.equal(f.alerts.length, 1); assert.equal(f.alerts[0].failures.length, 2);
  assert.equal(f.reads.filter(x => x.compare).length, 1);
  await f.watch.tick(); assert.equal(f.alerts.length, 1);
  const restarted = createNetworkWatch({ ...f.options, history: f.saved.at(-1) });
  await restarted.tick(); assert.equal(f.alerts.length, 1);
  f.advance(11); f.fail(); await f.watch.tick(); assert.equal(f.alerts.length, 1);
});
test('非活跃工具、过期记录、单次故障和跨成功的聚合不误报', async () => {
  for (const mode of ['inactive', 'old', 'success', 'future']) {
    const f = fixture(), data = f.fail();
    if (mode === 'inactive') f.active = [];
    if (mode === 'old') data.events[0].at = f.time - 6 * MIN;
    if (mode === 'future') data.events[0].at = f.time + MIN;
    if (mode === 'success') data.services[0].lastRequestSuccessAt = f.time - 1500;
    await f.watch.tick(); assert.equal(f.alerts.length, 0, mode);
    assert.equal(f.reads.filter(x => x.compare).length, 0);
  }
});
test('静音只被动读，关闭和探测期间门控变化阻止气泡', async () => {
  const f = fixture(); f.fail(); f.allowed = false;
  await f.watch.tick(); assert.deepEqual(f.reads, [{ probe: false }]);
  f.allowed = true; f.watch.close(); await f.watch.tick(); assert.equal(f.reads.length, 1);
  for (const gate of ['close', 'quiet']) {
    const h = fixture(); h.fail(); let watch;
    watch = createNetworkWatch({ ...h.options, read: async opts => {
      const result = await h.options.read(opts);
      if (opts.compare) { if (gate === 'close') watch.close(); else h.allowed = false; }
      return result;
    } });
    await watch.tick(); assert.equal(h.alerts.length, 0);
  }
});
test('探测失败仍报告日志证据，只有真实请求成功才恢复', async () => {
  const f = fixture(); f.fail();
  const watch = createNetworkWatch({ ...f.options, read: opts => opts.compare ? Promise.reject(new Error('offline')) : f.options.read(opts) });
  await watch.tick(); assert.equal(f.alerts.length, 1);
  f.advance(6); f.snapshot = { services: [{ appType: 'codex', status: 'ok', lastProbeAt: f.time }], events: [] };
  await watch.tick(); assert.equal(f.alerts.length, 1);
  f.snapshot = { services: [{ appType: 'codex', lastRequestSuccessAt: f.time - 1000 }], events: [] };
  await watch.tick(); assert.equal(f.alerts.length, 2); assert.equal(f.alerts[1].recoveries.length, 1);
  await watch.tick(); assert.equal(f.alerts.length, 2);
});
test('主进程网络提醒尊重独立开关、勿扰、交接和桌宠状态', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('function networkAlertAllowed()');
  const end = source.indexOf('function stopNetworkWatch()', start);
  const sandbox = { config: { data: { notify: { networkHealth: true }, appearance: { bubbleOn: true } } },
    quitting: false, notifyEngine: { inQuietHours: value => !!value }, petReady: true,
    petWin: { isDestroyed: () => false, isVisible: () => true }, handoffJob: null, lastHandoffJob: null,
    transferDialog: null, charRailOverlay: { open: false }, pendingNotices: [], petBubbleState: { open: false },
    sendPet() {}, callQualityAppLabel: value => value };
  const allowed = vm.runInNewContext(source.slice(start, end) + '\nnetworkAlertAllowed', sandbox);
  assert.ok(allowed());
  for (const key of ['quitting', 'handoffJob', 'transferDialog']) {
    const previous = sandbox[key]; sandbox[key] = true; assert.ok(!allowed(), key); sandbox[key] = previous;
  }
  sandbox.config.data.notify.quietHours = '00:00-23:59'; assert.ok(!allowed());
  sandbox.config.data.notify.quietHours = ''; sandbox.config.data.notify.networkHealth = false; assert.ok(!allowed());
});


test('自动快比只响应活跃服务连续网络故障，429、地区、权限和上游状态不启动', async () => {
  for (const kind of ['rate', 'region', 'forbidden', 'upstream', 'eof', 'tls', 'refused', 'timeout', 'connection']) {
    const f = fixture(); f.fail().events[0].kind = kind;
    await f.watch.tick();
    const checks = f.reads.filter(options => options.compare);
    const expected = ['eof', 'tls', 'refused', 'timeout', 'connection'].includes(kind);
    assert.equal(checks.length, expected ? 1 : 0, kind);
    assert.equal(f.reads.filter(options => options.probe).length, 1, 'existing TLS diagnostics remain available');
    if (expected) assert.deepEqual(checks[0], { compare: 'quick', appType: 'codex' });
    assert.equal(f.alerts.length, 1);
  }
  const f = fixture(), data = f.fail();
  data.events[0].kind = 'rate';
  data.events.push({ ...data.events[0], kind: 'tls', count: 1 });
  await f.watch.tick();
  assert.equal(f.reads.filter(options => options.compare).length, 0);
});
