'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const { createMonitorWindow, monitorBounds } = require('../src/main/monitor-window');

function setup() {
  const windows = [], handlers = new Map(), requests = [];
  class Window extends EventEmitter {
    constructor(bounds) {
      super();
      this.bounds = bounds;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.send = (...args) => this.events.push(args);
      this.events = [];
      windows.push(this);
    }
    setMenu() {}
    setAlwaysOnTop() {}
    setBounds(bounds) { this.bounds = bounds; }
    isDestroyed() { return !!this.closed; }
    close() { this.closed = true; this.emit('closed'); }
    focus() { this.focused = true; }
    show() { this.visible = true; }
    async loadFile(file, { query: { view } }) {
      this.webContents.mainFrame = { url: pathToFileURL(file).href + '?view=' + view };
    }
  }
  const api = createMonitorWindow({
    BrowserWindow: Window, ipcMain: { handle: (k, f) => handlers.set(k, f), on: (k, f) => handlers.set(k, f) },
    getBounds: () => ({ x: -560, y: 40, width: 560, height: 600 }),
    readNetwork: opts => { requests.push(opts); return 'network'; },
    readQuality: () => { requests.push('trend'); return 'quality'; },
    readPalette: () => ({ codex: ['#66547d', '#89739f', '#a294b4'] }),
  });
  api.open('network');
  const win = windows[0], sender = win.webContents, event = { sender, senderFrame: sender.mainFrame };
  return { ...api, windows, win, sender, event, requests, call: (channel, ...args) => handlers.get('monitor:' + channel)(...args) };
}

test('独立窗口在加载期间和加载后均切到最后请求的视图，失焦和 Esc 可关闭', () => {
  const h = setup();
  assert.ok(h.sender.mainFrame.url.endsWith('monitor.html?view=network'));
  h.open('quality');
  assert.equal(h.windows.length, 1);
  assert.equal(h.win.visible, undefined);
  h.sender.emit('did-finish-load');
  assert.ok(h.win.focused);
  assert.deepEqual(h.win.events, [['monitor:view', 'quality']]);
  h.open('network');
  assert.deepEqual(h.win.events.at(-1), ['monitor:view', 'network']);
  h.win.emit('blur');
  assert.ok(h.win.closed);
  h.open('quality');
  assert.equal(h.windows.length, 2);
  const next = h.windows[1];
  next.webContents.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'Escape' });
  assert.ok(next.closed);
  const area = { x: -390, y: 120, width: 390, height: 470 };
  const bounds = monitorBounds(area, (w, h) => ({ x: area.x + area.width - w, y: area.y + area.height - h }));
  assert.deepEqual(bounds, area);
});

test('监测 IPC 逐项检查窗口、本地页面、主帧、参数，再调用读取器', () => {
  const h = setup();
  for (const event of [{ sender: {}, senderFrame: h.event.senderFrame }, { sender: h.sender },
    { sender: h.sender, senderFrame: { url: h.event.senderFrame.url } }]) {
    assert.throws(() => h.call('network', event));
    assert.throws(() => h.call('quality', event));
    assert.throws(() => h.call('palette', event));
    h.call('close', event);
    assert.ok(!h.win.closed);
  }
  const url = h.event.senderFrame.url;
  h.event.senderFrame.url = url.replace('monitor.html', 'monitor.html.copy');
  assert.throws(() => h.call('quality', h.event));
  assert.throws(() => h.call('palette', h.event));
  h.event.senderFrame.url = url;
  for (const opts of [null, [], { probe: 'yes' }, { appType: 'https://example.invalid' }, { host: 'arbitrary' }]) {
    assert.throws(() => h.call('network', h.event, opts));
  }
  assert.throws(() => h.call('network', h.event, {}, 'extra'));
  assert.throws(() => h.call('quality', h.event, {}));
  assert.throws(() => h.call('palette', h.event, {}));
  assert.deepEqual(h.call('palette', h.event), { codex: ['#66547d', '#89739f', '#a294b4'] });
  assert.deepEqual(h.requests, []);
  assert.equal(h.call('network', h.event), 'network');
  assert.equal(h.call('network', h.event, { probe: true, appType: 'agy' }), 'network');
  assert.equal(h.call('quality', h.event), 'quality');
  assert.deepEqual(h.requests, [{ probe: false, appType: null }, { probe: true, appType: 'agy' }, 'trend']);
  h.call('close', h.event);
  assert.ok(h.win.closed);
  assert.throws(() => h.call('network', h.event));
  assert.throws(() => h.call('palette', h.event));
});


test('comparison IPC accepts fixed modes, requires one deep target, and rejects mixed commands', () => {
  const h = setup();
  for (const opts of [{ compare: undefined }, { compare: null }, { compare: 'full' }, { compare: 'deep' },
    { compare: 'quick', probe: true }, { compare: 'cancel', appType: 'agy' }, { compare: 'quick', appType: [] },
    { compare: 'quick', signal: {} }, { compare: 'quick', appType: 'AGY' }]) assert.throws(() => h.call('network', h.event, opts));
  for (const opts of [{ compare: 'quick' }, { compare: 'deep', appType: 'agy' }, { compare: 'cancel' }]) {
    assert.equal(h.call('network', h.event, opts), 'network');
  }
  assert.deepEqual(h.requests, [{ probe: false, appType: null, compare: 'quick' },
    { probe: false, appType: 'agy', compare: 'deep' }, { probe: false, appType: null, compare: 'cancel' }]);
  h.close(); h.open('network');
  const sender = h.windows[1].webContents;
  assert.equal(h.call('network', { sender, senderFrame: sender.mainFrame }), 'network');
  assert.deepEqual(h.requests.at(-1), { probe: false, appType: null });
});
