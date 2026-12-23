'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.monitor;
  const chart = monitorCharts;
  const theme = monitorTheme.create(api, $('color-mode'));
  const names = { agy: 'Antigravity', codex: 'Codex', claude: 'Claude', gemini: 'Gemini', zcode: 'ZCode',
    dsh: 'DSH', mcode: 'MiniMax Code', antigravity: 'Antigravity' };
  const statusText = { ok: '通畅', warning: '需留意', error: '异常', unknown: '待确认' };
  const states = Object.fromEntries(['network', 'quality'].map((v) => [v, { data: null, busy: false, error: '' }]));
  let view = '';
  let closed = false;
  let service = '';
  let tool = '';
  let unsubscribe;
  let pollTimer;
  let requestId = 0;

  const array = (value) => Array.isArray(value) ? value.filter(Boolean) : [];
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const finite = Number.isFinite;
  const label = (type) => Object.hasOwn(names, type) ? names[type] : type || '未知工具';
  const at = (ms) => finite(ms) && Math.abs(ms) <= 8.64e15 ? chart.date.format(ms) : '时间未知';
  const latency = (n) => finite(n) ? Math.round(n) + ' ms' : '—';
  const status = (s) => Object.hasOwn(statusText, s) ? s : 'unknown';
  const empty = (title, hint) => `<div class="empty"><b>${title}</b><p>${hint}</p></div>`;
  const heading = (name, extra = '') => `<div class="section-head"><h2>${name}</h2>${extra}</div>`;

  function network(data) {
    const proxy = data.proxy || {};
    const services = array(data.services);
    const events = array(data.events).sort((a, b) => (b.at || 0) - (a.at || 0));
    const isIssue = (s) => s.status === 'error' || s.status === 'warning';
    const selected = services.find((s) => s.appType === service) ||
      services.find((s) => s.appType === 'agy' && isIssue(s)) ||
      services.find((s) => s.status === 'error') || services.find(isIssue) || services[0];
    service = selected?.appType || '';
    const enabled = proxy.enabled === true ? '已启用' : proxy.enabled === false ? '已关闭' : '状态未知';
    const proxyInfo = [proxy.client, proxy.address].filter(Boolean).map(esc).join(' · ') || '暂未识别代理客户端或地址';
    const proxyCard = `<section class="proxy"><strong>系统代理 · ${enabled}</strong> <span>${proxyInfo}</span>
      ${proxy.note ? `<small>${esc(proxy.note)}</small>` : ''}</section>`;
    const rows = services.map((s, index) => {
      const tone = status(s.status);
      return `<button class="service" data-service="${index}" aria-pressed="${s === selected}">
        <span class="dot ${tone}"></span><strong>${esc(s.label || label(s.appType))}</strong>
        <span class="route">${esc(s.node || s.host || '路由未知')}</span><span class="tone ${tone}">${statusText[tone]}</span>
        <span class="latency">${latency(s.latencyMs)}</span></button>`;
    }).join('');
    let summary = '';
    let detail = '';
    if (selected) {
      const s = selected;
      const history = finite(s.successRate) ? chart.percent(s.successRate) : '—';
      const count = finite(s.samples) ? `${s.samples} 次样本` : '样本数未知';
      const latest = events.find((e) => e.appType === s.appType);
      summary = `<section class="hero"><div class="hero-row"><div><div class="eyebrow">服务诊断</div>
        <h1>${esc(s.label || label(s.appType))} <span class="hero-status ${status(s.status)}">${statusText[status(s.status)]}</span></h1></div>
        <button class="hero-action" id="probe"${states.network.busy ? ' disabled' : ''}>立即检测</button></div>
        <p>${esc(s.summary || '尚无检测结论，可按需检测。')}</p>
        ${latest ? `<small>最近事件 · ${esc(at(latest.at))} · ${esc(latest.label || latest.kind || '未分类')}</small>` : ''}
        ${latest?.advice ? `<small>建议 · ${esc(latest.advice)}</small>` : ''}</section>`;
      detail = `<div class="detail"><div class="section-head"><strong>${esc(s.label || label(s.appType))}</strong></div><dl>
        <dt>服务地址</dt><dd>${esc(s.host || '未知')}</dd><dt>分流规则</dt><dd>${esc(s.rule || '未知')}</dd>
        <dt>当前节点</dt><dd>${esc(s.node || '未知')}</dd><dt>服务 TLS 成功率</dt><dd>${history} · ${count}</dd>
        <dt>上次主动检测</dt><dd>${finite(s.lastProbeAt) ? esc(at(s.lastProbeAt)) : '暂无记录'}</dd></dl></div>`;
    }
    const eventList = events.map((e) => `<li><div class="section-head"><strong>${esc(e.label || e.kind || '网络事件')}</strong>
      <small>${esc(at(e.at))}</small></div><p>${esc(label(e.appType))} · ${esc(e.kind || '未分类')}${finite(e.count) ? ' · ' + e.count + ' 次' : ''}</p>
      ${e.advice ? `<p class="advice">${esc(e.advice)}</p>` : ''}</li>`).join('');
    const candidates = array(data.candidates).filter((c) => !c.appType || c.appType === service);
    const choices = candidates.map((c) => `<li class="candidate"><strong>${esc(c.node || '未知节点')}</strong><span>${latency(c.latencyMs)}</span></li>`).join('');
    const all = `<button class="action" id="probe-all"${states.network.busy ? ' disabled' : ''}>检测全部</button>`;
    return summary + monitorCompare.render(data, service, states.network.busy) + proxyCard + heading('服务路由', all) +
      (rows ? `<div class="list">${rows}</div>${detail}` : empty('尚无服务快照', '刷新后可查看本机服务路由。')) +
      heading('近期事件', `<small>${events.length} 条</small>`) +
      (eventList ? `<ul>${eventList}</ul>` : '<p class="hint">尚无近期网络事件。</p>') +
      heading('候选节点', selected ? '<small>' + esc(selected.label || label(service)) + '</small>' : '') +
      (choices ? `<ul>${choices}</ul>` : '<p class="hint">暂无可比较的节点延迟。</p>');
  }

  function quality(data) {
    const latestSample = (t) => Math.max(...array(t.buckets).filter((b) => b.requests > 0).map((b) => b.endMs));
    const series = array(data.series).filter((t) => array(t.buckets).some((b) => b.requests > 0))
      .sort((a, b) => latestSample(b) - latestSample(a));
    const selected = data.detected ? series.find((t) => t.appType === tool) || series[0] : null;
    tool = selected?.appType || '';
    if (!data.detected) return empty('未检测到 CC Switch 记录', '使用 CC Switch 完成一次工具调用后，刷新此页。');
    if (!selected) return empty('最近 24 小时暂无调用', '通过 CC Switch 发起一次调用，完成后刷新查看。');
    const buckets = array(selected.buckets).filter((b) => finite(b.startMs) && finite(b.endMs)).sort((a,b) => a.startMs - b.startMs);
    const samples = buckets.filter((b) => b.requests > 0);
    const count = samples.reduce((sum, b) => sum + b.requests, 0);
    const options = series.map((t) => `<option value="${esc(t.appType)}"${t === selected ? ' selected' : ''}>${esc(label(t.appType))}</option>`).join('');
    const summary = `<section class="hero"><div class="hero-row"><div><div class="eyebrow">过去 24 小时</div>
      <h1>${count.toLocaleString('zh-CN')} <span>次请求</span></h1></div>
      <select id="tools" aria-label="选择调用工具">${options}</select></div>
      <p>${esc(at(data.startMs))} — ${esc(at(data.endMs))}</p></section>`;
    const tiles = chart.metrics.map((metric) => chart.tile(buckets, data.startMs, data.endMs, metric)).join('');
    const recent = samples.slice(-3).reverse().map((b) => `<li><span>${chart.period(b)}</span><strong>${b.requests} 次请求</strong></li>`).join('');
    return summary + heading('分时趋势', '<small>最近样本值 · 每小时一组</small>') +
      `<div class="charts">${tiles}</div>` + heading('最近有调用的时段') + `<ul class="recent">${recent}</ul>`;
  }

  function render() {
    if (closed || document.hidden) return;
    const state = states[view];
    const page = $('page');
    const focus = document.activeElement;
    const focusSelector = ['tools', 'probe', 'probe-all', 'compare-quick', 'compare-matrix', 'compare-deep', 'compare-cancel', 'compare-service'].includes(focus.id) ? '#' + focus.id :
      focus.dataset.service !== undefined ? '[data-service="' + Number(focus.dataset.service) + '"]' : '';
    $('refresh').disabled = state.busy;
    $('notice').textContent = state.error || (state.busy ? state.message : '');
    $('content').innerHTML = state.data ? (view === 'network' ? network(state.data) : quality(state.data)) :
      (state.error ? '<button class="retry action" id="retry">重试</button>' : '');
    theme.apply(view === 'network' ? service : tool);
    $('source').textContent = view === 'network' ? '本机网络快照' : 'CC Switch 调用记录';
    const stamp = view === 'network' ? state.data?.updatedAt : state.data?.endMs;
    $('stamp').textContent = finite(stamp) ? '更新于 ' + at(stamp) : '尚无更新时间';
    if (focusSelector) page.querySelector(focusSelector)?.focus({ preventScroll: true });
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    if (!closed && !document.hidden && view === 'network' && states.network.data?.comparison?.status === 'running') {
      pollTimer = setTimeout(() => read('network', false, null, null, true), 1000);
    }
  }

  async function read(target, probe = false, appType = null, compare = null, quiet = false) {
    const state = states[target];
    if (state.busy || closed || (quiet && state.polling)) return;
    const id = ++requestId;
    state.requestId = id;
    if (quiet) state.polling = true;
    else state.busy = true;
    if (!quiet) state.error = '';
    state.message = compare ? (compare === 'cancel' ? '正在取消对比…' : '正在开始节点对比…') : probe ? (appType ? '正在检测所选服务…' : '正在检测全部服务…') : '正在读取本机记录…';
    if (!quiet && target === view) render();
    try {
      const data = target === 'network' ? await api.network(compare ? { compare, appType } : { probe, appType }) : await api.quality();
      if (!data || typeof data !== 'object') throw new Error('Unavailable');
      if (!closed && state.requestId === id) state.data = data;
    } catch {
      if (!closed && state.requestId === id) state.error = compare ? '节点对比请求失败，请刷新查看状态后重试。' : probe ? '检测失败，可再次检测或刷新本机记录。' : '读取失败，请刷新重试。';
    } finally {
      if (quiet) state.polling = false;
      else state.busy = false;
      if (state.requestId === id && target === view) render();
      schedulePoll();
    }
  }

  function switchView(next) {
    if (closed || !Object.hasOwn(states, next) || view === next) return;
    view = next;
    schedulePoll();
    for (const tab of document.querySelectorAll('[role=tab]')) {
      const active = tab.dataset.view === view;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    $('page').setAttribute('aria-labelledby', 'tab-' + view);
    $('page').scrollTop = 0;
    render();
    if (!states[next].data && !states[next].error) read(next);
  }

  function dispose() {
    closed = true;
    theme.dispose();
    clearTimeout(pollTimer);
    if (typeof unsubscribe === 'function') unsubscribe();
    unsubscribe = null;
  }
  function close() {
    if (closed) return;
    dispose();
    api?.close();
  }
  $('close').onclick = close;
  $('refresh').onclick = () => read(view);
  document.querySelector('[role=tablist]').addEventListener('click', (e) => {
    if (e.target.dataset.view) switchView(e.target.dataset.view);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.target.getAttribute('role') !== 'tab') return;
    const next = { Home: 'network', End: 'quality', ArrowLeft: view === 'network' ? 'quality' : 'network',
      ArrowRight: view === 'network' ? 'quality' : 'network' }[e.key];
    if (next) { e.preventDefault(); switchView(next); $('tab-' + next).focus(); }
  });
  $('content').addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    if (button.id.startsWith('compare-')) {
      const action = button.id.slice(8);
      if (!states.network.busy && (action === 'cancel' || states.network.data?.comparison?.status !== 'running')) {
        read('network', false, action === 'matrix' || action === 'cancel' ? null : service || null, action === 'matrix' ? 'quick' : action);
      }
    }
    if (button.id === 'retry') read(view);
    if (button.id === 'probe') read('network', true, service);
    if (button.id === 'probe-all') read('network', true);
    if (button.dataset.service !== undefined) {
      service = array(states.network.data?.services)[Number(button.dataset.service)]?.appType || '';
      render();
    }
  });
  $('content').addEventListener('change', (e) => {
    if (e.target.id === 'compare-service') { service = e.target.value; render(); }
    if (e.target.id === 'tools') { tool = e.target.value; render(); }
  });
  document.addEventListener('visibilitychange', () => {
    schedulePoll();
    if (!document.hidden) { render(); if (view === 'network') read('network'); }
  });
  window.addEventListener('pagehide', dispose, { once: true });
  unsubscribe = api?.onView(switchView);
  switchView(new URLSearchParams(location.search).get('view') === 'quality' ? 'quality' : 'network');
})();
