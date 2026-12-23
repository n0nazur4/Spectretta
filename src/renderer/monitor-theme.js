'use strict';

// Theme preference belongs only to this window. No configuration or write IPC.
const monitorTheme = (() => {
  const key = 'spectretta.monitor.colorMode';
  const aliases = { agy: 'gemini', antigravity: 'gemini', mcode: 'minimax' };
  const properties = ['--monitor-role-line', '--monitor-role-text', '--monitor-role-hint'];
  function create(api, control) {
    const root = document.documentElement;
    let palette = {};
    let selected = '';
    let disposed = false;
    let mode = 'model';
    try { if (localStorage.getItem(key) === 'unified') mode = 'unified'; } catch { /* Storage may be unavailable. */ }
    control.value = mode;
    function apply(appType = selected) {
      if (disposed) return;
      selected = typeof appType === 'string' ? appType.toLowerCase() : '';
      const id = Object.hasOwn(aliases, selected) ? aliases[selected] : selected;
      const colors = mode === 'model' && Object.hasOwn(palette, id) ? palette[id] : null;
      const valid = Array.isArray(colors) && colors.length === 3 && colors.every(c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c));
      root.dataset.colorMode = mode;
      root.dataset.character = valid ? id : 'unified';
      properties.forEach((property, index) => {
        if (valid) root.style.setProperty(property, colors[index]);
        else root.style.removeProperty(property);
      });
    }
    function change() {
      mode = control.value === 'unified' ? 'unified' : 'model';
      try { localStorage.setItem(key, mode); control.title = ''; }
      catch { control.title = '当前窗口已应用，配色偏好暂时无法保存'; }
      apply();
    }
    control.addEventListener('change', change);
    apply();
    Promise.resolve().then(() => api?.palette()).then(value => {
      if (value && typeof value === 'object' && !Array.isArray(value)) palette = value;
      apply();
    }).catch(() => { /* Keep the unified fallback when palette IPC is unavailable. */ });
    return { apply, dispose() { disposed = true; control.removeEventListener('change', change); } };
  }
  return { create };
})();
