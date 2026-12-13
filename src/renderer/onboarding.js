'use strict';
// 首次启动短引导：基础功能 → 扩展 → 账号。可整段跳过，也能从「设置 → 常规」重开。
// 看过或跳过都写进配置（setupGuideSeen / setupWizardDone），升级老用户和重开都不会反复弹。
(function (root) {
  const usable = s => !!(s && s.ok && (Number.isFinite(s.balance) || (s.windows || []).some(w => Number.isFinite(w.usedPercent))));
  const fieldsFor = p => ({ deepseek: ['apiKey'], codex: ['codexHome'], newapi: ['baseUrl', 'accessToken', 'userId'], zhipu: ['baseUrl', 'apiKey'], 'claude-oauth': ['credentialsPath'], gemini: p.auth === 'relay' ? ['baseUrl', 'accessToken', 'userId'] : ['credentialsPath'] }[p.type] || []);
  const LABELS = { baseUrl: '中转站地址', accessToken: '系统访问令牌', userId: '用户 ID', apiKey: 'API Key', codexHome: 'Codex 配置目录', credentialsPath: '登录文件' };
  const TITLES = { deepseek: 'DeepSeek 账户余额', codex: 'Codex / ChatGPT 订阅', newapi: '中转站账户余额', zhipu: 'GLM Coding Plan', 'claude-oauth': 'Claude Code 订阅', gemini: 'Gemini CLI' };
  const STEPS = [
    { key: 'basics', label: '基础功能', title: '先认识一下 Spectretta' },
    { key: 'components', label: '扩展', title: '扩展按需打开' },
    { key: 'provider', label: '账号', title: '连上一个账号' },
  ];
  // 基础版不装扩展也能用；这里只解释三个组件，勾选结果随完成一起保存。
  const COMPONENTS = [
    { key: 'modelApi', name: '模型 API', hint: '用你自己的模型生成桌宠台词。' },
    { key: 'handoff', name: 'Spectretta Relay', hint: '把一个 AI 的会话交给另一个接着做。' },
    { key: 'pm', name: 'Schlenk', hint: '在快捷面板里看项目进度、任务树和验收。' },
  ];

  // 自动打开只认真正的首次配置：老配置由主进程把 setupWizardDone 迁移成 true。
  function shouldOpen(cfg, meta) {
    if (meta && meta.setupNeeded === false) return false;
    return !(cfg && (cfg.setupWizardDone === true || cfg.setupGuideSeen === true));
  }

  function mount({ cfg, meta, invoke, apply, done, reopen }) {
    if (!reopen && !shouldOpen(cfg, meta)) return;
    const clone = x => JSON.parse(JSON.stringify(x));
    const host = document.createElement('div');
    if (document.querySelector('.setup-wizard')) return;
    const opener = document.activeElement;
    const background = [...document.body.children].filter(el => !el.inert);
    host.className = 'setup-guide setup-wizard';
    host.setAttribute('role', 'dialog');
    host.setAttribute('aria-modal', 'true');
    host.setAttribute('aria-labelledby', 'wizard-title');
    host.tabIndex = -1;
    host.innerHTML = `<div class="wizard-inner">
      <div class="wizard-head"><p class="wizard-step" id="wizard-step"></p><h2 id="wizard-title" tabindex="-1"></h2></div>
      <section id="wizard-basics">
        <ul class="guide-points">
          <li><b>看额度</b>：桌宠旁边显示当前工具的余额、窗口用量和消耗速度；点角色弹气泡。</li>
          <li><b>用面板</b>：悬停角色右上角的「⋯」打开快捷面板；「项目进度」里是六泳道驾驶舱和验收。</li>
          <li><b>换工具</b>：双击角色打开当前工具，右键角色或托盘图标打开菜单。</li>
          <li><b>收提醒</b>：额度重置、送额度、模型上新和更新消息分开开关；安静模式只在用工具时提醒。</li>
        </ul>
        <p class="hint">这个引导随时可以跳过；之后在「设置 → 常规 → 新手引导」里重开。</p>
      </section>
      <section id="wizard-components" hidden>
        <p class="hint">勾选要启用的扩展。之后可以在设置里更改。</p>
        <div id="wizard-component-list"></div>
        <label id="guide-skills-option" hidden><input type="checkbox" id="guide-skills"> 完成后选择要部署的接手技能</label>
      </section>
      <section id="wizard-provider" hidden></section>
      <p id="wizard-msg" class="hint" role="status"></p>
      <div class="guide-actions wizard-actions">
        <div class="wizard-main-row">
          <button id="wizard-back" hidden>上一步</button>
          <button id="wizard-next" class="primary">下一步</button>
        </div>
        <div class="wizard-discard-row">
          <button id="wizard-skip">跳过引导</button>
          <span class="hint">跳过后这次填写的账号和组件选择都不会保存。</span>
        </div>
      </div>
    </div>`;
    document.body.append(host);
    background.forEach(el => { el.inert = true; });
    host.addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      const controls = [...host.querySelectorAll('input,select,button')].filter(el => !el.disabled && el.getClientRects().length);
      const first = controls[0], last = controls[controls.length - 1];
      if (!first || (e.shiftKey ? document.activeElement === first : document.activeElement === last) || document.activeElement === host || document.activeElement === $('#wizard-title')) {
        e.preventDefault();
        (e.shiftKey ? last || host : first || host).focus();
      }
    });
    document.body.classList.add('wizard-open');
    const $ = s => host.querySelector(s);
    let step = 0, busy = false, providerIndex = 0, draft = null, verified = false, requestId = 0;

    // 首次显示就算看过：关掉设置窗口也不会下次再弹；老用户由主进程迁移拦住。
    if (!reopen) {
      cfg.setupGuideSeen = true;
      cfg.setupWizardDone = true;
      try {
        const pending = invoke('config:set', { setupGuideSeen: true, setupWizardDone: true });
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      } catch { /* 去重标记写失败不影响引导本身 */ }
    }

    // ---------- 扩展 ----------
    function componentStatus(info, key) {
      if (!info || !info.installed) {
        return {
          disabled: true,
          text: key === 'pm' ? '未找到 Schlenk，请在扩展组件中检查 CLI 路径。' : '请安装匹配版本的扩展包。',
        };
      }
      const selected = cfg.components?.[key] === true;
      return { disabled: false, text: info.available ? '已启用' : selected ? '已选中，保存后启用' : '已安装，未启用' };
    }
    function renderComponents() {
      const list = $('#wizard-component-list');
      list.replaceChildren();
      for (const c of COMPONENTS) {
        const info = (meta && meta.components && meta.components[c.key]) || null;
        const status = componentStatus(info, c.key);
        const label = document.createElement('label');
        label.className = 'guide-component' + (status.disabled ? ' muted' : '');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.dataset.guideComponent = c.key;
        input.dataset.guideLocked = status.disabled ? '1' : '0';
        input.checked = !status.disabled && cfg.components?.[c.key] === true;
        input.disabled = status.disabled;
        if (c.key === 'handoff') {
          const syncSkillsOption = () => {
            $('#guide-skills-option').hidden = !input.checked;
            if (!input.checked) $('#guide-skills').checked = false;
          };
          input.onchange = syncSkillsOption;
          syncSkillsOption();
        }
        const body = document.createElement('span');
        body.className = 'guide-component-body';
        const name = document.createElement('b');
        name.textContent = c.name;
        const text = document.createElement('span');
        text.className = 'hint';
        text.textContent = c.hint + ' ' + status.text;
        body.append(name, text);
        label.append(input, body);
        list.append(label);
      }
    }

    // ---------- 账号 ----------
    function renderProvider() {
      const box = $('#wizard-provider');
      box.innerHTML = `<p class="hint">选择来源，填写信息，测试成功后启用；没有通过测试的账号不会随引导保存。只查询额度，不发送聊天或生成内容。这一步也可以跳过，之后在「账号与额度」里连。</p>
        <label>选择来源 <select id="guide-source"></select></label><div id="guide-auth"></div><div id="guide-fields" class="guide-fields"></div>
        <p id="guide-help" class="hint"></p>
        <div class="wizard-test-row"><button id="guide-test">测试连接</button><span id="guide-result" class="hint" role="status" aria-live="polite">填写后先测试一下，确认能读到余额或额度。</span></div>`;
      const options = [];
      (cfg.providers || []).forEach((p, i) => { const o = document.createElement('option'); o.value = i; o.textContent = p.name || TITLES[p.type] || p.type; $('#guide-source').append(o); options.push(i); });
      $('#guide-source').onchange = () => {
        providerIndex = Number($('#guide-source').value);
        draft = clone((cfg.providers || [])[providerIndex] || {});
        invalidate('来源已切换，请测试新账号。');
        renderFields();
      };
      $('#guide-test').onclick = testProvider;
      if (!(cfg.providers || []).length) { box.querySelector('#guide-source').closest('label').textContent = '没有可用的账号，稍后在设置里添加。'; }
      providerIndex = options[0] || 0; draft = clone((cfg.providers || [])[providerIndex] || {}); renderFields();
    }
    function invalidate(message = '信息已修改，请重新测试。') {
      requestId++;
      verified = false;
      $('#guide-result').textContent = message;
      $('#guide-test').disabled = false;
    }
    function renderFields() {
      $('#guide-fields').replaceChildren(); $('#guide-auth').replaceChildren();
      const hasFields = draft && fieldsFor(draft).length > 0;
      $('#guide-test').disabled = !hasFields;
      if (!hasFields) {
        const name = draft?.name || TITLES[draft?.type] || '所选来源';
        $('#guide-help').textContent = '请在「设置 → 账号与额度」找到「' + name + '」账号（如已停用，请展开「已停用」），启用并打开「连接与提醒设置」后按该来源的字段配置，再点「测试」。';
        $('#guide-result').textContent = '此来源在引导中不提供配置；完成引导不会更改它。';
        return;
      }
      if (draft.type === 'gemini') {
        const label = document.createElement('label'); label.textContent = '连接方式 ';
        const select = document.createElement('select');
        for (const [v, t] of [['oauth', '官方登录'], ['relay', '中转站账户']]) { const o = document.createElement('option'); o.value = v; o.textContent = t; select.append(o); }
        select.value = draft.auth; select.onchange = () => { draft.auth = select.value; invalidate(); renderFields(); }; label.append(select); $('#guide-auth').append(label);
      }
      for (const key of fieldsFor(draft)) {
        const label = document.createElement('label'); label.textContent = LABELS[key];
        const input = document.createElement('input'); input.type = /apiKey|accessToken/.test(key) ? 'password' : 'text'; input.autocomplete = 'off'; input.value = draft[key] || '';
        input.oninput = () => { draft[key] = input.value.trim(); invalidate(); }; label.append(input); $('#guide-fields').append(label);
      }
      $('#guide-help').textContent = draft.type === 'newapi' || (draft.type === 'gemini' && draft.auth === 'relay')
        ? '登录中转站的个人设置，获取「系统访问令牌」和数字用户 ID。这里不是令牌管理里的模型 API Key；不限额 API Key 无法查账户余额。'
        : ['codex', 'claude-oauth', 'gemini'].includes(draft.type) ? '先安装并登录对应工具。默认读取本机登录信息；没装该工具可以换一个来源。不要粘贴完整的登录文件。'
        : '填写该服务自己的 Key。测试只查询余额或订阅额度，Key 保存在本机。';
    }
    async function testProvider() {
      if (busy || !draft || !fieldsFor(draft).length) return;
      const id = ++requestId;
      const testedDraft = clone(draft);
      verified = false;
      $('#guide-test').disabled = true;
      $('#guide-result').textContent = '正在查询，请稍候…';
      try {
        const needsAccount = testedDraft.type === 'newapi' || (testedDraft.type === 'gemini' && testedDraft.auth === 'relay');
        if (needsAccount && (!testedDraft.accessToken || !testedDraft.userId || !testedDraft.baseUrl)) throw new Error('请填写地址、系统访问令牌和用户 ID。');
        const r = await invoke('provider:test', { ...testedDraft, enabled: true, announcements: false });
        if (id !== requestId) return;
        verified = usable(r);
        $('#guide-result').textContent = verified ? '连接成功，已读到有效额度。点「完成设置」保存。' : r?.error || '接口未返回可用余额或额度，请检查账户查询权限。';
      } catch (e) { if (id === requestId) $('#guide-result').textContent = '测试未通过：' + e.message; }
      finally { if (id === requestId && !busy) $('#guide-test').disabled = false; }
    }

    // ---------- 步骤与完成 ----------
    function showStep(next) {
      step = Math.max(0, Math.min(STEPS.length - 1, next));
      ['#wizard-basics', '#wizard-components', '#wizard-provider'].forEach((selector, index) => { $(selector).hidden = index !== step; });
      $('#wizard-back').hidden = step === 0;
      $('#wizard-next').textContent = step === STEPS.length - 1 ? '完成设置' : '下一步';
      $('#wizard-step').textContent = '第 ' + (step + 1) + ' 步 / 共 ' + STEPS.length + ' 步 · ' + STEPS[step].label;
      $('#wizard-title').textContent = STEPS[step].title;
      $('#wizard-msg').textContent = '';
      host.scrollTop = 0;
      $('#wizard-title').focus({ preventScroll: true });
    }
    function lock(v) {
      busy = v;
      host.querySelectorAll('input,select,button').forEach(e => {
        if (v) { e.disabled = true; return; }
        e.disabled = e.dataset.guideComponent ? e.dataset.guideLocked === '1' : e.id === 'guide-test' && !fieldsFor(draft || {}).length;
      });
    }
    function selectedComponents() {
      const components = { ...(cfg.components || {}) };
      let changed = false;
      for (const input of host.querySelectorAll('[data-guide-component]')) {
        const key = input.dataset.guideComponent;
        // 没装扩展的项保持原值，别因为复选框禁用就把已有选择抹掉。
        if (input.disabled) continue;
        if (components[key] !== input.checked) { components[key] = input.checked; changed = true; }
      }
      return changed ? components : null;
    }
    async function finish(skip) {
      if (busy) return;
      const patch = { setupWizardDone: true, setupGuideSeen: true };
      if (!skip) {
        if (verified && draft && (cfg.providers || [])[providerIndex]) {
          const providers = clone(cfg.providers);
          providers[providerIndex] = { ...draft, enabled: true };
          patch.providers = providers;
        }
        const components = selectedComponents();
        if (components) patch.components = components;
      }
      if (!verified && fieldsFor(draft || {}).length) invalidate('账号尚未通过测试，本次不会保存该账号。');
      requestId++;
      lock(true);
      host.focus({ preventScroll: true });
      $('#wizard-msg').textContent = '正在保存…';
      try {
        await apply(patch);
        const openSkills = !skip && $('#guide-skills').checked;
        close(); done(openSkills);
      } catch (e) { $('#wizard-msg').textContent = '保存失败：' + e.message; lock(false); $('#wizard-next').focus(); }
    }
    function close() {
      document.body.classList.remove('wizard-open');
      host.remove();
      background.forEach(el => { el.inert = false; });
      if (opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
      else document.querySelector('#nav a.active')?.focus();
    }

    $('#wizard-back').onclick = () => { if (step > 0) showStep(step - 1); };
    $('#wizard-skip').onclick = () => finish(true);
    $('#wizard-next').onclick = () => { if (step < STEPS.length - 1) showStep(step + 1); else finish(false); };
    // 三个步骤都先渲染进 DOM（后两步隐藏）：首步就能拿到账号，切步骤不用重渲染丢输入。
    renderProvider();
    renderComponents();
    showStep(0);
  }

  // The inline guide shares the import route. Opening it only reads status.
  function dotGuide($, invoke) {
    const labels = {
      missing: '增强版 Schlenk 不可用', disabled: '尚未启用', unpaired: '等待配对',
      offline: '接单端离线', ready: '已连接，可以接单', busy: '正在执行任务', error: '检测失败',
    };
    const enable = $('#dot-enable');
    const refresh = $('#dot-refresh');
    const skip = $('#dot-skip');
    const status = $('#dot-status');
    const message = $('#dot-message');
    const copy = $('#dot-copy');
    const feedback = $('#dot-copy-result');
    let command = '';
    let busy = false;

    async function update(install) {
      if (busy || (install && enable.hidden)) return;
      busy = refresh.disabled = enable.disabled = true;
      command = feedback.textContent = '';
      copy.hidden = true;
      skip.disabled = install;
      status.textContent = install ? '正在启用 Dot…' : '正在检测 Dot…';
      message.textContent = '';
      $('#dot-pair').hidden = true;
      try {
        const result = install ? await invoke('dot:enable') : await invoke('dot:status');
        if (!result || !Object.hasOwn(labels, result.state)) throw new Error();
        const { state, schlenkVersion, enhanced, enabled } = result;
        $('#dot-version').textContent = schlenkVersion ? 'Schlenk ' + schlenkVersion : '';
        status.textContent = labels[state];
        message.textContent = ['missing', 'error'].includes(state) ? result.message || '' : '';
        enable.hidden = $('#dot-consent').hidden = !(enhanced && !enabled && state === 'disabled');
        $('#dot-pair').hidden = state !== 'unpaired' && state !== 'offline';
        if (!$('#dot-pair').hidden) {
          $('#dot-pair code').textContent = state === 'offline'
            ? '$dot 帮我连接已配对的本机接单端' : '$dot 帮我配对并连接本机接单端';
        }
        skip.textContent = enabled ? '查看本机配置' : '暂时跳过';
        if (enabled && typeof result.cli === 'string' && result.cli.trim()) {
          command = result.cli;
          copy.hidden = false;
        }
      } catch {
        status.textContent = install ? '启用未完成' : '无法读取 Dot 状态';
        message.textContent = '请刷新状态后重试。也可以稍后从「快速设置」继续。';
        enable.hidden = $('#dot-consent').hidden = true;
      } finally {
        busy = refresh.disabled = enable.disabled = skip.disabled = false;
      }
    }
    copy.onclick = async () => {
      const text = command;
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        if (text === command) feedback.textContent = '已复制。请粘贴到 PowerShell 中使用。';
      } catch {
        if (text === command) feedback.textContent = '请手动复制以下命令：' + text;
      }
    };
    skip.onclick = () => {
      $('.dot-guide').hidden = true;
      $('#import-title').focus();
    };
    enable.onclick = () => update(true);
    refresh.onclick = () => update(false);
    return () => {
      $('.dot-guide').hidden = false;
      return update(false);
    };
  }

  const api = { usable, fieldsFor, shouldOpen, mount, dotGuide };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PetOnboarding = api;
})(typeof globalThis === 'object' ? globalThis : this);
