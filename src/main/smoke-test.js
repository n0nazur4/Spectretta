'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function waitFor(read, matches, message) {
  const deadline = Date.now() + 8000;
  let value;
  do {
    value = await read();
    if (matches(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 150));
  } while (Date.now() < deadline);
  assert.fail(message + ': ' + JSON.stringify(value));
}

async function inspectWindow(getWindow, script) {
  const win = getWindow();
  if (!win || win.isDestroyed() || win.webContents.isLoadingMainFrame()) return null;
  return win.webContents.executeJavaScript(script);
}

module.exports = async function smoke(ctx) {
  const mode = process.argv.includes('--smoke-upgrade') ? 'upgrade' : 'fresh';
  const checks = [];
  const report = { ok: false, mode, version: ctx.app.getVersion(), checks };
  const finish = error => {
    if (error) report.error = error;
    else report.ok = true;
    fs.writeFileSync(path.join(ctx.userData, 'smoke-report.json'), JSON.stringify(report, null, 2) + '\n');
    ctx.app.exit(report.ok ? 0 : 1);
  };
  const timeout = setTimeout(() => finish('Smoke test timed out'), 45000);

  try {
    assert.ok(ctx.app.isPackaged, 'Expected a packaged Windows executable');
    const enabled = mode === 'fresh';
    const expected = { modelApi: enabled, handoff: enabled, pm: enabled };
    assert.deepEqual(ctx.config.data.components, expected);
    assert.deepEqual(ctx.liveCapabilities(), expected);
    for (const key of Object.keys(expected)) {
      assert.equal(ctx.componentStatus[key].installed, true, key + ' was not deployed');
    }
    assert.equal(ctx.componentStatus.pm.cliSource, 'bundled');
    checks.push(enabled ? 'Bundled components deployed and enabled' : 'Bundled components deployed and user opt-outs preserved');

    if (enabled) {
      await waitFor(() => inspectWindow(ctx.settingsWin, `(() => {
        const page = document.querySelector('#tab-import');
        const status = document.querySelector('#import-status');
        return {
          visible: !!page && getComputedStyle(page).display !== 'none',
          wizard: !!document.querySelector('.setup-guide'),
          summary: status?.textContent,
          canRescan: !!page?.querySelector('#import-rescan'),
        };
      })()`), result => result?.visible && !result.wizard && result.canRescan
        && result.summary === '首次启动已自动导入 0 个账号。', 'Import page did not show the completed first-run scan');
      assert.ok(ctx.config.data.setupWizardDone);
      assert.ok(ctx.config.data.autoImport?.at > 0);
      checks.push('First-run settings show completed automatic import and the rescan action');
    } else {
      assert.equal(ctx.config.data.autoImport, undefined);
      assert.ok(!ctx.settingsWin() || ctx.settingsWin().isDestroyed(), 'Upgrade reopened first-run settings');
      checks.push('Legacy first-run preference prevents automatic import on upgrade');
    }

    assert.ok(ctx.config.data.providers.every(p => !p.apiKey && !p.accessToken && (!p.enabled || p.type === 'qoder')),
      'Isolated smoke profile contains an unexpected provider');
    assert.equal(ctx.config.data.quips.enabled, false);
    assert.deepEqual(ctx.state.data.snapshots, {});
    checks.push('Isolated profile has no imported credentials, quota history or paid quips');

    assert.ok(ctx.winsnap.available(), 'Native Windows window integration failed to load');
    const win = enabled ? ctx.settingsWin() : ctx.petWin();
    const handle = win.getNativeWindowHandle();
    const hwnd = String(handle.length >= 8 ? handle.readBigUInt64LE(0) : handle.readUInt32LE(0));
    await waitFor(() => ctx.winsnap.windowRect(hwnd), Boolean, 'Native window rectangle unavailable');
    checks.push('Native Windows integration read an app window rectangle');

    const readPortrait = () => inspectWindow(ctx.petWin, `(() => {
      const img = document.querySelector('#char-img');
      const style = getComputedStyle(document.documentElement);
      return {
        loaded: !!img?.complete && img.naturalWidth > 0,
        image: img && decodeURIComponent(img.src).split('/').pop(),
        preview: document.querySelector('#root')?.dataset.preview || '',
        colors: ['--line', '--text', '--hint'].map(key => style.getPropertyValue(key).trim()),
      };
    })()`);
    const normalPortraitLoaded = result => result?.loaded && !result.preview;
    assert.equal(ctx.config.data.appearance.character, 'auto');
    await waitFor(readPortrait, normalPortraitLoaded, 'Pet renderer did not load its first portrait in automatic mode');
    checks.push('Pet renderer loaded its initial portrait in automatic mode');

    for (const character of ctx.CHARACTERS) {
      // Use the pet's existing preview event so tools absent from the fixture can still render.
      ctx.petWin().webContents.send('char-preview', { character: character.id });
      const stem = character.id === 'deepseek' ? 'deepseek-classic' : character.id;
      const files = [stem + '.png', ...[128, 256, 512].map(size => stem + '@' + size + '.webp')];
      await waitFor(readPortrait, result => result?.loaded && result.preview === character.id
        && files.includes(result.image)
        && JSON.stringify(result.colors) === JSON.stringify(character.colors), character.id + ' image or palette did not load');
      checks.push(character.id + ': image and three character palette colors loaded');
    }
    ctx.petWin().webContents.send('char-preview', null);
    await waitFor(readPortrait, normalPortraitLoaded, 'Pet renderer did not restore its automatic portrait');
    assert.equal(ctx.config.data.appearance.character, 'auto');
    checks.push('Pet renderer restored automatic portrait after previews');
    ctx.config.save();
    ctx.state.save();
    finish();
  } catch (error) {
    finish(error.message);
  } finally {
    clearTimeout(timeout);
  }
};
