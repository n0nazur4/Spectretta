'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

const NETWORK_APPS = new Set(['agy', 'codex', 'claude', 'gemini', 'zcode']);

function networkOptions(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => key !== 'probe' && key !== 'appType' && key !== 'compare')) throw new Error('网络诊断参数无效');
  const { probe = false, appType = null } = input;
  if (typeof probe !== 'boolean' || (appType !== null && !NETWORK_APPS.has(appType))) throw new Error('网络诊断参数无效');
  if (Object.hasOwn(input, 'compare')) {
    if (!['quick', 'deep', 'cancel'].includes(input.compare) || probe ||
        (input.compare === 'deep' && appType === null) || (input.compare === 'cancel' && appType !== null)) throw new Error('网络诊断参数无效');
    return { probe, appType, compare: input.compare };
  }
  return { probe, appType };
}

function createMonitorWindow({ BrowserWindow, ipcMain, getBounds, readNetwork, readQuality, readPalette = () => ({}) }) {
  const file = path.resolve(__dirname, '..', 'renderer', 'monitor.html');
  const url = pathToFileURL(file).href;
  let current = null;
  let latestView;
  let loaded = false;

  function owned(event) {
    const frame = event.senderFrame;
    return current && !current.isDestroyed() && event.sender === current.webContents &&
      frame && frame === event.sender.mainFrame && frame.url.split(/[?#]/, 1)[0] === url;
  }
  function close() {
    if (current && !current.isDestroyed()) current.close();
  }
  ipcMain.handle('monitor:network', (event, ...args) => {
    if (!owned(event) || args.length > 1) throw new Error('仅监测窗口可读取网络诊断');
    return readNetwork(networkOptions(args[0]));
  });
  ipcMain.handle('monitor:quality', (event, ...args) => {
    if (!owned(event) || args.length) throw new Error('仅监测窗口可读取调用质量');
    return readQuality();
  });
  ipcMain.handle('monitor:palette', (event, ...args) => {
    if (!owned(event) || args.length) throw new Error('仅监测窗口可读取角色配色');
    return readPalette();
  });
  ipcMain.on('monitor:close', (event, ...args) => { if (owned(event) && !args.length) close(); });

  function open(view) {
    if (view !== 'network' && view !== 'quality') return;
    latestView = view;
    const bounds = getBounds();
    if (current && !current.isDestroyed()) {
      current.setBounds(bounds);
      if (loaded) {
        current.webContents.send('monitor:view', view);
        current.show();
        current.focus();
      }
      return;
    }
    loaded = false;
    const win = new BrowserWindow({
      ...bounds, title: 'Spectretta · 监测', frame: false, transparent: true, resizable: false,
      skipTaskbar: true, hasShadow: false, alwaysOnTop: true, show: false, backgroundColor: '#00000000',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false },
    });
    current = win;
    win.setMenu(null);
    win.setAlwaysOnTop(true, 'screen-saver', 1);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') { event.preventDefault(); win.close(); }
    });
    win.on('blur', () => win.close());
    win.on('closed', () => { if (current === win) current = null; });
    win.webContents.once('did-finish-load', () => {
      if (current !== win || win.isDestroyed()) return;
      loaded = true;
      if (latestView !== view) win.webContents.send('monitor:view', latestView);
      win.show();
      win.focus();
    });
    win.loadFile(file, { query: { view } }).catch(() => { if (!win.isDestroyed()) win.close(); });
  }
  return { open, close };
}

function monitorBounds(area, place) {
  const width = Math.max(1, Math.min(560, area.width));
  const height = Math.max(1, Math.min(600, area.height));
  return { ...place(width, height), width, height };
}

module.exports = { createMonitorWindow, monitorBounds, NETWORK_APPS };
