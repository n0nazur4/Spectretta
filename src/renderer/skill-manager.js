'use strict';
(function () {
  const statusLabels = {
    missing: '未部署', current: '已部署', outdated: '版本不同或内容已修改',
    incomplete: '缺少技能文件', external: '外部版本', managed: '外部管理',
    'broken-link': '外部链接失效', 'managed-incomplete': '外部技能缺少文件',
    blocked: '无法管理', unavailable: '随附文件不可用', disabled: '已停用',
  };
  const names = { pm: '项目协作', dot: 'Dot 接单', handoff: '会话转接', takeover: '会话接手' };
  const legacyInstallable = new Set(['missing', 'incomplete', 'outdated']);

  function mount($, { list, set }, esc) {
    const host = $('#skill-tools');
    const msg = $('#skill-msg');
    const refresh = $('#skills-refresh');
    const bulk = $('#skills-all');
    const paths = $('#skills-paths');
    let groups = new Map();
    let busy = false;
    let stale = false;

    function setTools(response) {
      if (!Array.isArray(response?.tools)) throw new Error('未收到本机技能状态');
      const next = new Map(Object.keys(names).map(name => [name, []]));
      for (const tool of response.tools) {
        if (!tool.present) continue;
        for (const skill of tool.skills) {
          if (!next.has(skill.name)) next.set(skill.name, []);
          next.get(skill.name).push({ tool, skill });
        }
      }
      groups = new Map([...next].filter(([, entries]) => entries.length));
    }

    function getBulkActions() {
      return ['handoff', 'takeover'].flatMap(name => groups.get(name) || []).flatMap(({ tool, skill }) => {
        if (typeof skill.canToggle === 'boolean') {
          return skill.canToggle && !skill.enabled
            ? [{ tool: tool.id, skill: skill.name, enabled: true }] : [];
        }
        return legacyInstallable.has(skill.status)
          ? [{ action: 'install', tools: [tool.id], skills: [skill.name] }] : [];
      });
    }

    function toolRow(tool, skill) {
      const status = statusLabels[skill.status] || '状态未知';
      const state = skill.status === 'outdated' && typeof skill.canToggle !== 'boolean' ? '可更新' : status;
      const title = names[skill.name] || skill.name;
      const switchName = esc(tool.name + ' · ' + title);
      const path = skill.path || tool.path || '';
      let actions = '';
      if (typeof skill.canToggle === 'boolean') {
        actions = `<label class="skill-switch"><input type="checkbox" role="switch" aria-label="${switchName}" data-skill-action="toggle"${skill.enabled ? ' checked' : ''}${skill.canToggle && !stale ? '' : ' disabled'}><span>${skill.enabled ? '开启' : '关闭'}</span></label>`;
      } else {
        const install = { missing: '部署', incomplete: '修复', outdated: '更新' }[skill.status];
        if (install) actions += `<button type="button" data-skill-action="install"${stale ? ' disabled' : ''}>${install}</button>`;
        if (skill.status === 'broken-link') actions += `<button type="button" data-skill-action="repair"${stale ? ' disabled' : ''}>修复链接</button>`;
        if (['current', 'outdated', 'incomplete'].includes(skill.status)) actions += `<button type="button" data-skill-action="remove"${stale ? ' disabled' : ''}>移除</button>`;
      }
      let displayState = state;
      if (skill.origin === 'schlenk') {
        if (skill.status === 'current') displayState = 'Schlenk 全局入口';
        else if (skill.status === 'missing' && !skill.enabled) displayState = 'Schlenk 入口已暂停';
      }
      const diskState = ['outdated', 'external', 'managed', 'blocked', 'unavailable'].includes(skill.status)
        ? ' · ' + (skill.deployed ? '磁盘上可用' : '磁盘上不可用') : '';
      return `<li class="skill-row" data-skill-tool="${esc(tool.id)}" data-skill-name="${esc(skill.name)}">
        <div class="skill-tool-info">
          <strong>${esc(tool.name)}</strong>
          <span class="skill-status">${esc(displayState + diskState)}</span>
          ${skill.error ? `<p class="skill-error">${esc(skill.error)}</p>` : ''}
          ${path ? `<code class="skill-path" title="${esc(path)}">${esc(path)}</code>` : ''}
        </div>
        ${actions ? `<div class="settings-actions skill-actions">${actions}</div>` : ''}
      </li>`;
    }

    function render() {
      bulk.hidden = !getBulkActions().length;
      bulk.disabled = stale || bulk.hidden;
      host.innerHTML = [...groups].map(([name, entries]) => `<section class="card skill-group">
        <div class="skill-group-heading"><h2>${esc(names[name] || name)}</h2>${names[name] ? `<code>${esc(name)}</code>` : ''}</div>
        ${entries.some(({ skill }) => skill.origin === 'schlenk') ? '<p class="hint skill-group-note">暂停或恢复只影响对应工具的 PM 技能入口，Schlenk 本体保留。</p>' : ''}
        <ul>${entries.map(({ tool, skill }) => toolRow(tool, skill)).join('')}</ul>
      </section>`).join('') || '<p class="hint">未检测到支持随附技能的本机工具。</p>';
    }

    async function run(operation, pending, action = null) {
      if (busy) return;
      busy = true;
      host.setAttribute('aria-busy', 'true');
      refresh.disabled = true;
      bulk.disabled = true;
      msg.textContent = pending;
      try {
        msg.textContent = await operation();
      } catch (err) {
        stale = true;
        msg.textContent = '无法确认当前状态，请刷新。' + (err?.message ? ' ' + err.message : '');
      } finally {
        busy = false;
        host.setAttribute('aria-busy', 'false');
        refresh.disabled = false;
        const focused = action && action.ownerDocument.activeElement === action;
        const row = focused && action.closest('[data-skill-tool]');
        render();
        if (row) {
          const replacement = [...host.querySelectorAll('[data-skill-tool]')].find(item =>
            item.dataset.skillTool === row.dataset.skillTool && item.dataset.skillName === row.dataset.skillName);
          const control = replacement?.querySelector('[data-skill-action="' + action.dataset.skillAction + '"]');
          (control && !control.disabled ? control : refresh).focus({ preventScroll: true });
        }
      }
    }

    async function load() {
      await run(async () => {
        setTools(await list());
        stale = false;
        return '';
      }, '正在读取本机技能…');
    }

    function apply(patches, target) {
      return run(async () => {
        const notices = [];
        for (const patch of patches) {
          const response = await set(patch);
          setTools(response);
          stale = false;
          if (response.ok === false && !response.results?.length) notices.push(response.error || '部署状态未更改');
          for (const result of response.results || []) {
            if (!result.ok) notices.push(result.name + '：' + result.error);
            for (const backup of result.backups || []) notices.push('原技能备份：' + backup.path);
          }
        }
        return notices.join(' · ') || '已更新本机技能状态。';
      }, '正在更新本机技能…', target);
    }

    host.addEventListener('click', (event) => {
      const target = event.target.closest('[data-skill-action]');
      const row = target?.closest('[data-skill-tool]');
      if (!row) return;
      const { skillTool, skillName } = row.dataset;
      const entry = groups.get(skillName)?.find(({ tool }) => tool.id === skillTool);
      if (!entry) return;
      event.preventDefault();
      if (busy || stale) return;
      const { skillAction } = target.dataset;
      if (skillAction === 'toggle') {
        if (entry.skill.canToggle) apply([{ tool: skillTool, skill: skillName, enabled: !entry.skill.enabled }], target);
        return;
      }
      const toolName = entry.tool.name;
      if (skillAction === 'remove' && !confirm('从 ' + toolName + ' 移除 ' + skillName + '？移除操作无法撤销，可重新部署。')) return;
      if (skillAction === 'repair' && !confirm('将 ' + toolName + ' 的 ' + skillName + ' 失效链接备份并替换为随包技能？')) return;
      apply([{ action: skillAction, tools: [skillTool], skills: [skillName] }], target);
    });
    bulk.addEventListener('click', () => apply(getBulkActions(), bulk));
    refresh.addEventListener('click', load);
    paths.addEventListener('click', () => {
      const visible = host.classList.toggle('show-skill-paths');
      paths.setAttribute('aria-pressed', String(visible));
    });
    return load;
  }

  window.PetSkillManager = { mount };
})();
