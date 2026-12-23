'use strict';
const { clipboard, contextBridge, ipcRenderer } = require('electron');
const path = require('path');
const { pathToFileURL } = require('node:url');
// 通道白名单：只放行 src/renderer 下实际使用到的通道（scripts/test-renderer-boundary.js 会逐条核对）。
const PET_SEND_CHANNELS = new Set([
  'appearance:set', 'charrail:leave', 'charrail:summon', 'context-menu',
  'drag:end', 'drag:move', 'drag:start', 'gift:claim', 'handoff:action', 'launch',
  'menu:prepare', 'monitor:open-network', 'mouse:ignore', 'notification:read', 'notifications:clear', 'notifications:read',
  'open-agent-map', 'open-external', 'open-settings', 'panel:close', 'panel:project', 'panel:ready',
  'panel:size', 'panel:toggle', 'pet:box', 'pet:bubble', 'pet:frame-pending', 'pet:frame-ready',
  'pet:ready', 'pet:recover', 'quit', 'refresh', 'settings:close-confirm', 'transfer:close',
  'transfer:open', 'transfer:size',
]);
const PET_INVOKE_CHANNELS = new Set([
  'activity:now', 'agents:presets', 'call-quality:trend', 'config:get', 'config:set', 'dot:enable', 'dot:status',
  'environment:scan', 'import:run',
  'import:summary', 'launch:defaults', 'launch:find', 'launch:test', 'meta', 'module-tree:open',
  'module-tree:read', 'news:check', 'news:presets', 'notifications:list', 'pick-directory', 'pick-file',
  'pm:open-acceptance', 'power:state', 'project:lock', 'project:workspace', 'provider:test',
  'providers:auto-restore', 'providers:toggle', 'quips:generate', 'quips:state', 'skills:list',
  'skills:set', 'state:get', 'takeover:inspect', 'transfer:data', 'transfer:source', 'transfer:start',
  'transfer:workspace', 'wsl:distros',
]);
const PET_EVENTS = new Set([
  'char-preview', 'charrail-overlay', 'cmd', 'config:changed', 'data', 'goto', 'handoff',
  'mouse:sample', 'notification', 'notify', 'pet:probe-frame', 'project:open', 'quips:progress',
  'settings:close-request', 'snap',
]);
function assertPetChannel(allowed, kind, channel) {
  if (typeof channel !== 'string' || !allowed.has(channel)) throw new Error(`pet.${kind} 未放行的通道: ${String(channel)}`);
}
const isAppPage = (file) => process.isMainFrame
  && window.location.href.split(/[?#]/, 1)[0] === pathToFileURL(path.resolve(__dirname, '..', 'renderer', file)).href;
const monitorPage = isAppPage('monitor.html');
if (!monitorPage) contextBridge.exposeInMainWorld('pet', {
  assetsDir: path.resolve(__dirname, '..', '..', 'assets').replace(/\\/g, '/'),
  send: (ch, payload) => { assertPetChannel(PET_SEND_CHANNELS, 'send', ch); ipcRenderer.send(ch, payload); },
  invoke: (ch, payload) => {
    assertPetChannel(PET_INVOKE_CHANNELS, 'invoke', ch);
    if (ch === 'call-quality:trend') {
      if (!isAppPage('settings.html')) throw new Error('仅设置窗口可读取调用质量趋势');
      return ipcRenderer.invoke(ch);
    }
    return ipcRenderer.invoke(ch, payload);
  },
  dotStatus: () => { assertPetChannel(PET_INVOKE_CHANNELS, 'invoke', 'dot:status'); return ipcRenderer.invoke('dot:status'); },
  dotEnable: () => { assertPetChannel(PET_INVOKE_CHANNELS, 'invoke', 'dot:enable'); return ipcRenderer.invoke('dot:enable'); },
  on: (ch, fn) => {
    assertPetChannel(PET_EVENTS, 'on', ch);
    const h = (e, p) => fn(p);
    ipcRenderer.on(ch, h);
    return () => ipcRenderer.removeListener(ch, h);
  },
});

// 面板与 Agent 架构窗口共用同一套只读项目状态读取器；其他窗口不暴露。

if (isAppPage('panel.html') || isAppPage('agentmap.html')) {
  contextBridge.exposeInMainWorld('projectPanel', {
    read: (directory, options) => ipcRenderer.invoke('project:read', directory, options),
    candidates: () => ipcRenderer.invoke('project:candidates'),
    copyReference(id) {
      if (typeof id !== 'string' || !/^[TE]-[a-z0-9-]{1,48}$/i.test(id)) return false;
      clipboard.writeText(id);
      return true;
    },
  });
}

if (monitorPage) {
  contextBridge.exposeInMainWorld('monitor', {
    network: (options) => ipcRenderer.invoke('monitor:network', options),
    quality: () => ipcRenderer.invoke('monitor:quality'),
    palette: () => ipcRenderer.invoke('monitor:palette'),
    close: () => ipcRenderer.send('monitor:close'),
    onView(fn) {
      if (typeof fn !== 'function') throw new TypeError('请选择视图回调');
      const listener = (_event, view) => { if (view === 'network' || view === 'quality') fn(view); };
      ipcRenderer.on('monitor:view', listener);
      return () => ipcRenderer.removeListener('monitor:view', listener);
    },
  });
}

// 团队驾驶舱：面板首屏读雷达、写本地验收台账、打开日志/工作树。
// 台账写入必须走主进程 IPC；渲染端不碰文件系统。
if (isAppPage('panel.html')) {
  contextBridge.exposeInMainWorld('cockpit', {
    read: (directory) => ipcRenderer.invoke('cockpit:read', directory),
    ack: (payload) => ipcRenderer.invoke('cockpit:ack', payload && typeof payload === 'object' ? payload : {}),
    open: (payload) => ipcRenderer.invoke('cockpit:open', payload && typeof payload === 'object' ? payload : {}),
    openAcceptanceDeliverable: (payload) => ipcRenderer.invoke('cockpit:deliverable', payload && typeof payload === 'object' ? payload : {}),
  });
}

// 桌宠右键自绘菜单专用桥：只有 petmenu.html 页面暴露，其他页面不暴露（沿用 isAppPage 前缀判断）。
if (isAppPage('petmenu.html')) {
  contextBridge.exposeInMainWorld('petMenu', {
    onModel: (fn) => {
      const handler = (_event, payload) => { if (typeof fn === 'function') fn(payload); };
      ipcRenderer.on('petmenu:model', handler);
      return () => ipcRenderer.removeListener('petmenu:model', handler);
    },
    run: (id) => { if (typeof id === 'string' && id) ipcRenderer.send('petmenu:run', id); },
    close: () => ipcRenderer.send('petmenu:close'),
    resize: (size) => ipcRenderer.send('petmenu:resize', {
      width: Math.max(1, Math.round(Number(size && size.width) || 0)),
      height: Math.max(1, Math.round(Number(size && size.height) || 0)),
    }),
  });
}

// 在线更新：只有设置页「关于」需要；主进程还会校验发送方，这里只缩窄暴露面。
if (isAppPage('settings.html')) {
  contextBridge.exposeInMainWorld('updates', {
    state: () => ipcRenderer.invoke('update:state'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    reportDirty: (dirty) => {
      if (typeof dirty !== 'boolean') throw new Error('脏态必须是布尔值');
      ipcRenderer.send('update:dirty', dirty);
    },
    onState: (fn) => {
      const handler = (_event, payload) => { if (typeof fn === 'function') fn(payload); };
      ipcRenderer.on('update:state', handler);
      return () => ipcRenderer.removeListener('update:state', handler);
    },
  });
}

// 角色值守条专用桥：charrail.html 只由值守条窗口加载，所以无条件暴露。
// 通道名在这里翻译成真实的 IPC 频道——渲染端只写 'data'，避免它去猜主进程前缀。
const charRailOn = (ch, fn) => {
  const handler = (_event, payload) => { if (typeof fn === 'function') fn(payload); };
  ipcRenderer.on(ch, handler);
  return () => ipcRenderer.removeListener(ch, handler);
};
if (!monitorPage) contextBridge.exposeInMainWorld('charRail', {
  ready: () => ipcRenderer.send('charrail:ready'),
  resize: (size) => ipcRenderer.send('charrail:resize', {
    width: Math.max(1, Math.round(Number(size && size.width) || 0)),
    height: Math.max(1, Math.round(Number(size && size.height) || 0)),
  }),
  ignoreMouse: (ignore) => ipcRenderer.send('charrail:ignore', !!ignore),
  overlay: (state) => ipcRenderer.send('charrail:overlay', {
    tip: !!(state && state.tip), list: !!(state && state.list), event: !!(state && state.event),
  }),
  summon: () => ipcRenderer.send('charrail:summon'),
  leave: () => ipcRenderer.send('charrail:leave'),
  pin: () => ipcRenderer.send('charrail:pin'),
  unpin: () => ipcRenderer.send('charrail:unpin'),
  focus: (target) => ipcRenderer.send('charrail:focus', target && typeof target === 'object' ? target : null),
  preview: (target) => ipcRenderer.send('charrail:preview', target && typeof target === 'object' ? target : null),
  open: (target) => ipcRenderer.send('charrail:open', target && typeof target === 'object' ? target : null),
  on: (ch, fn) => (['data', 'shown', 'closing', 'active'].includes(ch) ? charRailOn('charrail:' + ch, fn) : () => {}),
});
