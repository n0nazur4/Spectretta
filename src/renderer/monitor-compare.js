'use strict';

const monitorCompare = (() => {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const names = { agy: 'Antigravity', codex: 'Codex', claude: 'Claude' };
  const finite = Number.isFinite;
  const number = n => finite(n) && n >= 0 ? n : null;
  const metrics = r => ({ ok: number(r?.ok) ?? 0, total: number(r?.total) ?? 0,
    latency: number(r?.latencyMs), stable: number(r?.stableSeconds) });
  function render(data, selected, busy) {
    const c = data.comparison;
    const running = c?.status === 'running';
    const disabled = busy || running ? ' disabled' : '';
    const services = Array.isArray(data.services) ? data.services.filter(s => s?.appType) : [];
    const selector = `<select id="compare-service" aria-label="选择对比服务">${services.length ? services.map(s => `<option value="${esc(s.appType)}"${s.appType === selected ? ' selected' : ''}>${esc(s.label || names[s.appType] || s.appType)}</option>`).join('') : '<option value="">暂无服务</option>'}</select>`;
    const actions = `<div class="compare-actions">${selector}<button id="compare-quick" class="action"${disabled}${selected ? '' : ' disabled'}>快速对比</button><button id="compare-matrix" class="action"${disabled}>三服务矩阵</button><button id="compare-deep" class="action"${disabled}${selected ? '' : ' disabled'}>长连接 · 约 1 分钟</button>${running ? `<button id="compare-cancel" class="action"${busy ? ' disabled' : ''}>取消对比</button>` : ''}</div>`;
    let body = '<p class="hint">手动比较可用节点。无需控制器，按需启动临时代理内核，测后退出。无法启动时会显示原因。</p>';
    if (c) {
      const apps = c.appType ? [c.appType] : ['agy','codex','claude'];
      const rows = Array.isArray(c.rows) ? c.rows.filter(Boolean) : [];
      const state = ({ running: '进行中', done: '已完成', error: '未完成', cancelled: '已取消' })[c.status] || '状态未知';
      const start = finite(c.startedAt) ? new Date(c.startedAt) : null;
      const stop = finite(c.finishedAt) ? c.finishedAt : Date.now();
      const seconds = start && !Number.isNaN(start.valueOf()) ? Math.max(0, Math.floor((stop - start.valueOf()) / 1000)) : null;
      const count = rows.reduce((n, row) => n + apps.filter(app => metrics(row.results?.[app]).total > 0).length, 0);
      const recs = apps.map(app => {
        const valid = rows.filter(row => { const r = row.results?.[app]; const m = metrics(r); return row.node !== '当前系统分流' && m.ok > 0 && m.total >= m.ok && (c.mode !== 'deep' || r.stableOk === true); });
        valid.sort((a,b) => { const x=metrics(a.results[app]), y=metrics(b.results[app]);
          return y.ok/y.total-x.ok/x.total || (y.stable ?? -1)-(x.stable ?? -1) || (x.latency ?? Infinity)-(y.latency ?? Infinity); });
        const best = valid[0];
        const partial = best && metrics(best.results[app]).ok < metrics(best.results[app]).total;
        return `<span><b>${esc(names[app] || app)}</b> · ${c.status !== 'done' ? '暂无推荐' : best ? esc(best.node) + (partial ? '（部分成功）' : '') : c.mode === 'deep' ? '暂无长测通过节点' : '暂无成功节点'}</span>`;
      }).join('');
      const cells = rows.map(row => `<tr><th scope="row">${esc(row.node || '未知节点')}</th>${apps.map(app => {
        const r = row.results?.[app]; const m = metrics(r);
        const partial = m.ok > 0 && m.ok < m.total;
        const longState = c.mode === 'deep' ? r?.stableOk === true ? '长测通过' : r?.stableOk === false ? '长测中断' : '未长测' : '';
        const tone = r?.stableOk === false && c.mode === 'deep' ? 'error' : partial ? 'warning' : m.ok > 0 ? c.mode === 'deep' && r?.stableOk !== true ? 'unknown' : 'ok' : m.total > 0 ? 'error' : 'unknown';
        const info = [m.latency !== null ? Math.round(m.latency)+' ms' : '', longState ? longState + (m.stable > 0 && r?.stableOk != null ? ' '+Math.round(m.stable)+' s' : '') : '', partial ? '部分成功' : '', (m.total > 0 && m.ok < m.total || r?.stableOk === false) ? String(r?.reason || '检测失败').slice(0, 28) : ''].filter(Boolean).join(' · ');
        return `<td title="${esc(r?.reason || '')}" class="${tone}"><b>${m.total ? `${m.ok}/${m.total}` : running ? '待检测' : '—'}</b>${info ? `<small>${esc(info)}</small>` : ''}</td>`;
      }).join('')}</tr>`).join('');
      body = `<div class="compare-status" role="status"><strong>${state} · ${c.mode === 'deep' ? '长连接' : '快速对比'}</strong><span>${esc(apps.map(a => names[a] || a).join(' / '))} · 已有 ${count}/${rows.length * apps.length} 项结果${seconds !== null ? ' · '+seconds+' s' : ''}</span><small>${start && !Number.isNaN(start.valueOf()) ? '开始于 '+esc(start.toLocaleTimeString('zh-CN')) : '开始时间未知'}${running ? ' · 关闭后继续，重开可查看结果' : ' · 保留最近一次结果'}</small>${c.message ? `<p>${esc(c.message)}</p>` : ''}</div>
        <div class="recommendations" aria-label="按服务推荐"><small>${c.status !== 'done' ? '完成检测后才提供推荐' : c.mode === 'deep' ? '仅推荐完整通过长测的节点' : '按成功率、稳定性、低延迟推荐'}</small>${recs}</div>
        ${cells ? `<div class="compare-table"><table><thead><tr><th>节点</th>${apps.map(a => `<th>${esc(names[a] || a)}</th>`).join('')}</tr></thead><tbody>${cells}</tbody></table></div>` : '<p class="hint">暂无节点结果。请查看检测状态及代理提示。</p>'}`;
    }
    return `<section class="comparison" aria-label="节点对比"><div class="section-head"><h2>节点对比</h2><small>连通不等于生成成功</small></div>${actions}${body}</section>`;
  }
  return { render };
})();
