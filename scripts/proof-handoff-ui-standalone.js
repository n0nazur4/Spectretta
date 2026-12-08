'use strict';
// Capture the production pet renderer with isolated IPC and profile data.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { windowSize } = require('../src/shared/geometry');

const root = path.resolve(__dirname, '..');
const out = process.env.AIPET_MEASURE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-handoff-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-proof-profile-'));
const preload = path.join(profile, 'preload.cjs');
const assets = path.join(root, 'assets').replace(/\\/g, '/');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(preload, `
  const events = new Map();
  window.proof = {
    sent: [],
    emit: (key, value) => (events.get(key) || []).forEach(fn => fn(value)),
  };
  window.pet = {
    assetsDir: ${JSON.stringify(assets)},
    on: (key, fn) => events.set(key, [...events.get(key) || [], fn]),
    invoke: async () => null,
    send: (key, value) => window.proof.sent.push({ key, value }),
  };
`);

// Runs inside the renderer so SVG transforms include the app's scale and mirrored orientation.
function measurements() {
  const shape = document.querySelector('#bubble-handoff');
  const image = document.querySelector('#char-img');
  const rect = image.getBoundingClientRect();
  const box = shape.getBoundingClientRect();
  const point = new DOMPoint(355, 490).matrixTransform(shape.getScreenCTM());
  const canvas = document.createElement('canvas');
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const ctx = canvas.getContext('2d');
  const ratio = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
  const w = image.naturalWidth * ratio, h = image.naturalHeight * ratio;
  const mirrored = document.querySelector('#root').classList.contains('left');
  ctx.translate(mirrored ? rect.right : rect.left, rect.bottom - h);
  ctx.scale(mirrored ? -1 : 1, 1);
  ctx.drawImage(image, (rect.width - w) / 2, 0, w, h);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const stroke = parseFloat(getComputedStyle(shape).strokeWidth) * Math.abs(shape.getScreenCTM().a) / 2;
  // Signed horizontal/vertical ellipse clearance is bounded below by (normalized radius - 1) * the smaller radius for points outside the ellipse.
  let clearance = Infinity;
  for (let y = Math.floor(rect.top); y < rect.bottom; y++) {
    for (let x = Math.floor(rect.left); x < rect.right; x++) {
      if (pixels[(y * canvas.width + x) * 4 + 3] < 32) continue;
      const radius = Math.hypot((x + 0.5 - cx) / (box.width / 2), (y + 0.5 - cy) / (box.height / 2));
      clearance = Math.min(clearance, (radius - 1) * box.height / 2 - stroke);
    }
  }
  return {
    clearance: +clearance.toFixed(2), probe: { x: point.x, y: point.y },
    hover: document.querySelector('#bubble').matches(':hover'),
    haloOpacity: getComputedStyle(document.querySelector('.halo')).opacity,
    portrait: image.currentSrc.split('/').pop(), viewport: [innerWidth, innerHeight],
    controls: [...document.querySelectorAll('.handoff-actions button:not([hidden])')].map(btn => {
      const r = btn.getBoundingClientRect();
      return { id: btn.id, x: r.x + r.width / 2, y: r.y + r.height / 2,
        inside: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
        hit: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === btn };
    }),
  };
}

async function scenario(scale, side) {
  const { width, height } = windowSize(scale);
  const win = new BrowserWindow({ width, height, useContentSize: true, frame: false,
    show: false, skipTaskbar: true, backgroundColor: '#282632',
    webPreferences: { preload, contextIsolation: false, sandbox: false, backgroundThrottling: false } });
  const wc = win.webContents;
  const run = code => wc.executeJavaScript(code);
  const emit = (key, value) => run(`window.proof.emit(${JSON.stringify(key)}, ${JSON.stringify(value)}); true`);
  const input = (type, x, y) => wc.debugger.sendCommand('Input.dispatchMouseEvent', {
    type, x, y, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }),
  });
  const name = `${Math.round(scale * 100)}-${side}`;
  try {
    win.setOpacity(0);
    win.showInactive();
    await win.loadFile(path.join(root, 'src/renderer/pet.html'), { hash: side === 'left' ? 'left' : '' });
    await run('document.fonts.ready.then(() => true)');
    wc.debugger.attach('1.3');
    await emit('data', { character: 'codex', characterImages: { codex: assets + '/characters/codex.png' },
      colors: ['#625689', '#83789e', '#a69cba'], characters: [{ id: 'codex', name: 'Codex', keys: ['codex'] }],
      snapshots: {}, ledgers: {}, activity: {}, notifications: [], quips: {}, providers: [],
      config: { providers: [], appearance: { scale, bubbleOn: true, sound: 'off', quipsOn: false, idleQuipMin: 0 } } });
    await emit('snap', { flip: side === 'left' });
    await run("document.querySelector('#char-img').decode().then(() => true)");
    await emit('handoff', { id: 'proof', target: side === 'left' ? 'ZCode · 自定义工作区内的长工具名' : 'ZCode',
      done: true, canCopy: true, heading: '到新对话粘贴', steps: ['ok', 'ok', 'ok', 'ok'], step: 4,
      detail: '工作区：微机\nZCode 已开着：先在它里面新建会话，再 Ctrl+V（否则会接着旧对话）' });
    await wait(750);
    await input('mouseMoved', width / 2, height / 4);
    await wait(300);
    const m = await run(`(${measurements})()`);
    const capture = await wc.capturePage();
    const png = path.join(out, name + '.png');
    fs.writeFileSync(png, capture.toPNG());
    if (process.env.AIPET_PROOF_OUT && name === '100-right') {
      fs.mkdirSync(path.dirname(process.env.AIPET_PROOF_OUT), { recursive: true });
      fs.copyFileSync(png, process.env.AIPET_PROOF_OUT);
    }
    const bitmap = capture.resize({ width, height }).toBitmap({ scaleFactor: 1 });
    const offset = (Math.round(m.probe.y) * width + Math.round(m.probe.x)) * 4;
    m.arcPixelRGB = [bitmap[offset + 2], bitmap[offset + 1], bitmap[offset]];
    assert.ok(m.arcPixelRGB.every(value => value < 80), name + ': hover exposed a filled arc');
    assert.ok(m.clearance >= 5, name + ': pet touches the bubble');
    assert.ok(m.hover && m.haloOpacity === '1' && m.portrait, name + ': hover and portrait');
    for (const btn of m.controls) {
      assert.ok(btn.hit && btn.inside, name + ': ' + btn.id);
      await input('mousePressed', btn.x, btn.y);
      await input('mouseReleased', btn.x, btn.y);
      if (btn.id === 'handoff-copy') {
        assert.equal(await run("document.querySelector('#handoff-copy').textContent"), '已复制');
      }
    }
    assert.deepEqual(await run("window.proof.sent.filter(x => x.key === 'handoff:action').map(x => x.value.action)"), ['copy', 'close']);
    assert.equal(await run("document.querySelector('#bubble').classList.contains('open')"), false);
    return { name, ...m };
  } finally { win.destroy(); }
}

app.whenReady().then(async () => {
  const results = [];
  for (const scale of [1, 1.2, 1.5]) {
    for (const side of ['right', 'left']) results.push(await scenario(scale, side));
  }
  fs.writeFileSync(path.join(out, 'measurements.json'), JSON.stringify(results, null, 2));
  console.log(out);
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
