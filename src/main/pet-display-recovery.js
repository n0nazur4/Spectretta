'use strict';

// 只认本 Electron 实例登记的唯一 GPU 子进程。CPU 百分比首采恒为 0，不能用来判断卡死。
function gpuSample(app) {
  const metrics = app.getAppMetrics();
  const gpus = metrics.filter(m => m.type === 'GPU');
  if (gpus.length !== 1 || !metrics.some(m => m.type === 'Browser' && m.pid === process.pid)) return null;
  const { pid, creationTime, cpu } = gpus[0];
  if (!Number.isInteger(pid) || pid <= 4 || pid > 0xffffffff || pid === process.pid
    || !Number.isFinite(creationTime) || creationTime <= 0
    || !Number.isFinite(cpu?.cumulativeCPUUsage) || cpu.cumulativeCPUUsage < 0) return null;
  return { pid, creationTime, cpu: cpu.cumulativeCPUUsage };
}

function stalled(before, after) {
  return before && after && before.pid === after.pid && before.creationTime === after.creationTime
    && before.cpu === after.cpu;
}

// Windows 只对同一个句柄复核创建时间和执行操作。即使校验途中进程消失、PID 被复用，
// 也不会按 PID 再次查找或影响别的应用。缺少权限、原生库或任一项证据时放弃。
function resetOwnGpu(app, gpu) {
  if (process.platform !== 'win32') return false;
  const kernel = require('koffi').load('kernel32.dll');
  const open = kernel.func('void * __stdcall OpenProcess(uint32, int, uint32)');
  const close = kernel.func('int __stdcall CloseHandle(void *)');
  const times = kernel.func('int __stdcall GetProcessTimes(void *, void *, void *, void *, void *)');
  const terminate = kernel.func('int __stdcall TerminateProcess(void *, uint32)');
  const handle = open(0x1000 | 0x0001, 0, gpu.pid); // QUERY_LIMITED_INFORMATION | TERMINATE
  if (!handle) return false;
  try {
    const created = Buffer.alloc(8);
    if (!times(handle, created, Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8))) return false;
    const createdMs = Number(created.readBigUInt64LE() / 10000n) - 11644473600000;
    if (createdMs !== Math.floor(gpu.creationTime) || !stalled(gpu, gpuSample(app))) return false;
    return !!terminate(handle, 1); // Chromium 自行重建 GPU，保留渲染进程和交互状态。
  } finally { close(handle); }
}

function watchPetDisplay({ app, powerMonitor, ipcMain, win, refresh, canRun = () => true,
  resetGpu = resetOwnGpu, log = () => {} }) {
  const contents = win.webContents;
  let suspended = false, locked = false, stopped = false;
  let generation = 0, timer, pending = false, nextReset = 0;

  function cancel() {
    generation++;
    clearTimeout(timer);
    pending = false;
  }
  function visible() {
    return !stopped && !suspended && !locked && !win.isDestroyed() && win.isVisible()
      && !win.isMinimized() && !contents.isDestroyed() && !contents.isLoadingMainFrame() && canRun();
  }
  function repaint() {
    contents.invalidate();
    refresh();
  }
  function run(id, fn) {
    try { if (id === generation && visible()) fn(); }
    catch (error) { log('pet display recovery skipped', error.message); }
  }
  function probe(id) {
    repaint();
    pending = false;
    contents.send('pet:probe-frame', id);
  }
  function recover(id, gpu) {
    if (!pending || Date.now() < nextReset || powerMonitor.getSystemIdleState(60) !== 'active'
      || !stalled(gpu, gpuSample(app))) return;
    nextReset = Date.now() + 10 * 60000;
    const reset = resetGpu(app, gpu);
    log('pet display', reset ? 'restarting stalled GPU' : 'GPU reset skipped', gpu.pid);
    if (reset) timer = setTimeout(() => run(id, repaint), 1200);
  }
  function retry(id) {
    // 先给显卡恢复留时间。第一次超时后再取 CPU 基线，重试仍无帧才考虑重置。
    const gpu = gpuSample(app);
    probe(id);
    timer = setTimeout(() => run(id, () => recover(id, gpu)), 6000);
  }
  function wake() {
    cancel();
    const id = generation;
    run(id, () => {
      probe(id);
      timer = setTimeout(() => run(id, () => retry(id)), 4000);
    });
  }
  function received(event, id) {
    if (event.sender === contents && id === generation) pending = true;
  }
  function painted(event, id) {
    if (event.sender === contents && id === generation) cancel();
  }
  function stop() {
    stopped = true;
    cancel();
    for (const [source, name, fn] of listeners) source.removeListener(name, fn);
  }
  const listeners = [
    [win, 'show', wake], [win, 'hide', cancel], [win, 'closed', stop],
    [app, 'before-quit', stop], [contents, 'did-start-loading', cancel],
    [powerMonitor, 'suspend', () => { suspended = true; cancel(); }],
    [powerMonitor, 'resume', () => { suspended = false; wake(); }],
    [powerMonitor, 'lock-screen', () => { locked = true; cancel(); }],
    [powerMonitor, 'unlock-screen', () => { locked = false; wake(); }],
    [ipcMain, 'pet:frame-pending', received], [ipcMain, 'pet:frame-ready', painted],
  ];
  for (const [source, name, fn] of listeners) source.on(name, fn);
  return stop;
}

module.exports = { watchPetDisplay };
