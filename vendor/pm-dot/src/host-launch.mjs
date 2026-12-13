/**
 * 无界面拉起 Worker：每张工单一个独立 git 工作树，用各宿主的 headless CLI 后台执行。
 *
 * 宿主命令模板在 .team/hosts.json 的 hosts.<id>.headless（数组，支持占位符）：
 *   {cwd}     工单工作树目录      {team}    .team 目录
 *   {gitdir}  主仓 .git 目录      {prompt}  提示词文本
 *   {promptFile} 提示词文件路径
 *   {sessionTitle} 工单会话标题，可传给宿主支持的原生标题参数
 *   {model}   选中的模型 id（--model 或难度分档）；{modelLabel} 显示名
 *   {effort} / {tier} 模型档位
 * 模板里用 "-" 表示从 stdin 读提示词（codex / dsh），否则把 {prompt} 当参数传。
 *
 * 模型级覆盖（hosts.<id>.models[] 上）：
 *   args      追加到模板的参数（插在提示词尾部之前：{prompt} / "-" / 旧式 "<" + "{promptFile}"），如 ["--model", "{model}"]
 *             args 里没有 {model} 时不传模型；模板也没有 {model} 时返回值带 modelNotPassed 说明
 *   headless  整条命令覆盖，用于没有模型参数、靠配置文件或 profile 决定模型的宿主
 *
 * 只负责「拉起 + 留痕」：Worker 完成后自行 team ticket report；额度失败由 report 自动改派。
 */
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { clipOneLine } from './writeback.mjs';
import { readAociCodeContext } from './aoci-context.mjs';
import { readAtlasCodeContext } from './atlas.mjs';
import { resolveFlaskPath, resolveMainRepo } from './flasks.mjs';
import { buildHandoffContext, buildResumeCommand } from './handoff-ledger.mjs';

const windowsBackground = fileURLToPath(new URL('./windows-background.mjs', import.meta.url));

/**
 * 默认 headless 模板（与 DEFAULT_HOSTS 的宿主 id 对应；可在 hosts.json 覆盖）
 *  支持 {model}/{effort}/{tier} 占位：按工单难度选档后填入；没有占位符的宿主忽略。
 *  codex 用 stdin（末尾 `-`）喂提示词，避免 Windows cmd 截断多行；禁用用户 config/MCP 缩短启动。
 *  模型参数以本机 `--help` 为准（2026-12 核对）：
 *   - codex exec / cursor-agent / claude / gemini：`-m|--model <model>` 已确认，模板带 {model}
 *   - zcode：没有命令行模型参数（只有会话内 /model），模板不传模型
 *   - dsh --profile headless：没有模型参数，模型由 profile 决定，模板不传模型
 */
export const DEFAULT_HEADLESS = {
  codex: ['codex', 'exec', '--json', '-C', '{cwd}', '--add-dir', '{team}', '--add-dir', '{gitdir}',
    '-m', '{model}', '-c', 'model_reasoning_effort="{effort}"',
    '-s', 'danger-full-access', '-c', 'approval_policy="never"', '-'],
  cursor: ['cursor-agent', '-p', '--force', '--trust', '--output-format', 'stream-json', '--model', '{model}',
    '--workspace', '{cwd}', '--add-dir', '{team}', '{prompt}'],
  zcode: ['zcode', '--cwd', '{cwd}', '--mode', 'yolo', '-p', '{prompt}'],
  dsh: ['dsh', '--profile', 'headless', '--json', '--approval-policy', 'never', '--permission-mode', 'danger-full-access',
    '--add-dir', '{team}', '--add-dir', '{gitdir}', '-'],
  claude: ['claude', '-p', '--model', '{model}', '--add-dir', '{team}', '--', '{prompt}'],
  gemini: ['gemini', '-m', '{model}', '--yolo', '{prompt}'],
  antigravity: ['agy', 'chat', '--model', '{model}', '--cwd', '{cwd}', '{prompt}'],
};

export function workerSessionTitle(sessionLabel, fallback) {
  const normalize = (value) => String(value || '').replace(/[\0\r\n\u2028\u2029]+/gu, ' ').trim();
  return normalize(sessionLabel) || normalize(fallback);
}

const hasModelPlaceholder = (template) => Array.isArray(template)
  && template.some((a) => typeof a === 'string' && /\{model\}/.test(a));

/**
 * 模型怎么到达宿主 CLI：模型级 headless 覆盖 > models[].args 里的 {model} > 模板里的 {model} 占位 > 传不进去（none）。
 * args 不含 {model} 时不算传模型；此时若模板也没有 {model}，返回 none（launchWorker 会给出 modelNotPassed 说明）。
 */
export function modelLaunchVia(template, model = null) {
  if (model?.headless?.length) return 'headless';
  if (hasModelPlaceholder(model?.args)) return 'args';
  if (hasModelPlaceholder(template)) return 'model-placeholder';
  return 'none';
}

/** 模板未把模型传给命令行的原因码（派工返回值 modelNotPassed.reason） */
export const MODEL_NOT_PASSED_REASON = 'template-missing-model-placeholder';

/**
 * 选中的模型没有到达命令行时的说明；模型已通过 {model} / models[].args / models[].headless 传递，或本次没有选中模型时返回 null。
 * @param {object} p
 * @param {string} [p.model] 选中的模型 id
 * @param {string} p.host 宿主 id
 * @param {'headless'|'host'|'default'} p.templateVia 实际生效的模板来源
 */
export function modelNotPassedNote({ model, host, templateVia }) {
  if (!model) return null;
  const source = { headless: 'models[].headless', host: 'hosts.' + host + '.headless', default: '内置默认模板' }[templateVia] || templateVia;
  return {
    model,
    reason: MODEL_NOT_PASSED_REASON,
    templateVia,
    note: `模型 ${model} 未传给命令行：宿主 ${host} 实际生效的 headless 模板（${source}）没有 {model} 占位符，`
      + '该模型也没有配含 {model} 的 models[].args 或 models[].headless；CLI 实际使用的模型由宿主自己的配置决定。'
      + '要让模型生效，请在模板或 models[].args 里加 {model}，或为该模型配 models[].headless。',
  };
}

/** 解析实际使用的 headless 模板：models[].headless > hosts.<id>.headless > 内置默认。 */
export function headlessTemplate(hostId, hostCfg = {}, model = null) {
  if (model?.headless?.length) return { template: model.headless, via: 'headless' };
  const own = hostCfg?.headless;
  if (Array.isArray(own) && own.length) return { template: own, via: 'host' };
  const fallback = DEFAULT_HEADLESS[hostId];
  return { template: Array.isArray(fallback) ? fallback : null, via: 'default' };
}

/** 宿主是否能后台跑：自定义/模型级 headless 模板或内置默认命令。 */
export function hasHeadlessCommand(hostId, hostCfg = {}, model = null) {
  return Boolean(headlessTemplate(hostId, hostCfg, model).template?.length);
}

/** 预演/计划路径：不建工作树，只给出将要使用的集中反应瓶目录与纯 ASCII 分支。 */
export function plannedWorktree(codeRepo, workerId, opts = {}) {
  if (!codeRepo) return null;
  const plan = resolveFlaskPath(codeRepo, workerId, opts);
  return {
    ok: true,
    planned: true,
    flaskId: plan.flaskId,
    cwd: plan.cwd,
    branch: plan.branch,
    gitdir: '',
  };
}

/** 命令是否可执行：先看工作目录下的相对文件，再看绝对/带分隔符路径，最后 where/which。 */
function commandExists(command, cwd) {
  if (!command) return false;
  if (cwd && !path.isAbsolute(command)) {
    const local = path.resolve(cwd, command);
    try {
      if (fs.existsSync(local)) return true;
    } catch { /* ignore */ }
  }
  if (path.isAbsolute(command) || /[\\/]/.test(command)) {
    try {
      return fs.existsSync(command);
    } catch {
      return false;
    }
  }
  const probe = process.platform === 'win32' ? 'where.exe' : 'which';
  const r = spawnSync(probe, [command], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
}

function isDirectClaude(host, template) {
  return host === 'claude' && /^claude(?:\.(?:exe|cmd|bat))?$/iu.test(path.win32.basename(template[0]));
}

function sessionTitleTemplate(host, template) {
  if (template.some((arg) => arg.includes('{sessionTitle}'))) {
    return { template, via: 'configured-argument' };
  }
  // A wrapper can opt in with the placeholder. Only direct Claude commands
  // get the native flag automatically, including existing custom templates.
  const hasName = template.some((arg) => /^(?:-n|--name)(?:=|$)/u.test(arg));
  if (isDirectClaude(host, template) && !hasName) {
    return { template: [template[0], '--name={sessionTitle}', ...template.slice(1)], via: 'claude-name' };
  }
  return { template, via: 'pm' };
}

function git(repo, args) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

/** 为工单建工作树（已存在则复用）：<repo>.wt/<workerId>，分支 team/<workerId> */
/**
 * 把主仓里 git 不跟踪的大资源（如下载的模型目录）以目录链接共享给工作树。
 * links：相对仓库根的目录列表；对其每个子项，工作树缺失时建链接（Windows junction / 其它 symlink）。
 */
export function linkUntracked(root, dir, links = []) {
  const made = [];
  for (const rel of links) {
    const src = path.join(root, rel);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(dir, rel);
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src)) {
      const target = path.join(dst, name);
      if (fs.existsSync(target)) continue;
      try {
        fs.symlinkSync(path.join(src, name), target, process.platform === 'win32' ? 'junction' : 'dir');
        made.push(path.join(rel, name));
      } catch { /* 无权限建链接时跳过，由 Worker 报告 */ }
    }
  }
  return made;
}

export function ensureWorktree(codeRepo, workerId, base = 'HEAD', links = [], opts = {}) {
  const info = resolveMainRepo(codeRepo);
  if (!info.ok) return { ok: false, reason: 'not a git repo', cwd: codeRepo };
  const root = info.mainRepo;
  const { flaskId, cwd: dir, branch } = resolveFlaskPath(root, workerId, opts);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const exists = git(root, ['rev-parse', '--verify', '--quiet', branch]).ok;
    const add = exists
      ? git(root, ['worktree', 'add', dir, branch])
      : git(root, ['worktree', 'add', '-b', branch, dir, base]);
    if (!add.ok) return { ok: false, reason: add.err, cwd: root };
  }
  const linked = linkUntracked(root, dir, links);
  return { ok: true, flaskId, cwd: dir, branch, gitdir: info.commonGitDir, linked };
}

function checkoutCodeContext(cwd, writeSet, readPath, td) {
  try {
    const top = git(cwd, ['rev-parse', '--show-toplevel']);
    if (!top.ok) return null;
    const root = fs.realpathSync.native(cwd);
    if (fs.realpathSync.native(top.out) !== root) return null;
    return readAtlasCodeContext(root, td, writeSet, readPath) ?? readAociCodeContext(root, writeSet, readPath);
  } catch {
    return null;
  }
}

export function workerBriefPath(td, ticket) {
  const key = createHash('sha256')
    .update(JSON.stringify([ticket.id, ticket.assignment.workerId])).digest('hex').slice(0, 20);
  return path.join(td, 'dsh-open', 'worker-' + key + '.json');
}

export function writeWorkerBrief({ td, ticket, host, writeSet, cwd, branch, promptFile, teamCli, model = '' }) {
  const { id, title, goal, assignment } = ticket;
  const briefFile = workerBriefPath(td, ticket);
  const goalSummary = clipOneLine(goal);
  const currentBranch = git(cwd, ['branch', '--show-current']).out || null;
  const codeContext = (writeSet?.length || ticket.readPath) && (!branch || branch === currentBranch)
    ? checkoutCodeContext(cwd, writeSet, ticket.readPath, td) : null;
  const handoffLedger = buildHandoffContext(td, id, { seedTicketId: ticket.seedTicketId || '' });
  const workBranch = branch ?? currentBranch;
  const commitInstruction = `在本工作树分支提交，提交信息以 "${id}:" 开头。不要 push，不要合并到 main。`;
  const resolvedModel = String(
    (typeof model === 'object' && model ? model.id : model)
    || assignment.model
    || ticket.execution?.model
    || '',
  ).trim();
  const brief = {
    schemaVersion: 1,
    ticket: {
      id,
      title,
      goal: goalSummary,
      goalHasDetails: Boolean(goal && goal.trim() !== goalSummary),
      ...(ticket.readPath ? { readPath: ticket.readPath } : {}),
    },
    assignment: {
      workerId: assignment.workerId,
      sessionLabel: assignment.sessionLabel,
      host,
      ...(resolvedModel ? { model: resolvedModel } : {}),
    },
    workspace: { cwd, branch: workBranch, writeSet },
    commit: { branch: workBranch, messagePrefix: `${id}:`, instruction: commitInstruction },
    ...(codeContext ? { codeContext } : {}),
    ...(handoffLedger ? { handoffLedger } : {}),
    report: {
      cwd: path.dirname(td),
      command: ['node', teamCli, 'ticket', 'report', '--id', id],
      kinds: ['ready', 'blocked'],
      flags: ['--conclusion', '--gap', '--deliverable', '--atlas', '--verified', '--dead-end', '--next-step', '--artifact'],
    },
    markdown: promptFile,
  };
  fs.mkdirSync(path.dirname(briefFile), { recursive: true });
  const temp = briefFile + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(brief) + '\n', 'utf8');
    fs.renameSync(temp, briefFile);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return briefFile;
}

function briefPrompt({ ticketId, title, briefFile, promptFile }) {
  return [
    `Worker 工单 ${ticketId}「${title}」。先读取结构化工单 JSON：`,
    briefFile,
    `按 JSON 的任务目标和写集执行。goalHasDetails 为 true 或 JSON 无法读取时，查阅 Markdown：${promptFile}`,
    `在 JSON 指定的工作树中检查已有改动并继续；有写集时只改列出的路径。提交到当前分支，提交信息以 "${ticketId}:" 开头。不要 push、merge、切换分支或打开可见窗口。`,
    '用 report 中的命令回写一行（结论最多 200 字）。改了源码时可附 --atlas "路径::职责::不变量" 同步图谱；遇额度耗尽或 403 用 --kind blocked 触发改派。',
  ].join('\n');
}

function fill(template, vars) {
  return template.map((a) => a.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? `{${k}}`)));
}

/** 去掉模板里因缺值而留下的空 -m / --model / model_reasoning_effort；其它空参数保持原样。 */
function cleanArgv(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if ((a === '-m' || a === '--model') && (!argv[i + 1] || argv[i + 1] === '')) { i += 1; continue; }
    if (/^--model=$/.test(a)) continue;
    if (a === '-c' && /^model_reasoning_effort=""$/.test(argv[i + 1] || '')) { i += 1; continue; }
    out.push(a);
  }
  return out;
}

/**
 * 模型级 args 插到提示词尾部之前："-"/"{prompt}"/"{promptFile}"，连同其前面的 "--" 和旧式 stdin 重定向 "<"；
 * 没有提示词参数就追加到末尾。这样 "-" 始终是最后一个参数，旧式 "<" + "{promptFile}" 仍能被识别并去掉。
 */
function insertModelArgs(template, extra) {
  if (!extra.length) return template;
  let at = -1;
  for (let i = template.length - 1; i >= 0; i -= 1) {
    const a = template[i];
    if (a === '-' || /\{prompt\}|\{promptFile\}/.test(a)) { at = i; break; }
  }
  if (at < 0) return [...template, ...extra];
  while (at > 0 && (template[at - 1] === '--' || template[at - 1] === '<')) at -= 1;
  return [...template.slice(0, at), ...extra, ...template.slice(at)];
}

/** Worker 启动提示：指向工作包 + 工作树 / 回写约定 */
export function workerPrompt({ ticketId, sessionTitle, promptFile, cwd, branch, teamRoot, teamCli }) {
  return [
    `你是 Worker（不是 Router），负责工单 ${ticketId}${sessionTitle ? `「${sessionTitle}」` : ''}。先完整读工作包并严格按目标与验收执行：`,
    `  ${promptFile}`,
    '',
    `1. 代码目录是独立 git 工作树：${cwd}（分支 ${branch}）。只在这里改；不要 push / merge / 切分支；完成后在本分支 commit（信息以 "${ticketId}:" 开头），提交失败就把改动留在工作树。`,
    '2. 不要在用户桌面弹出窗口：GUI 代码与测试用离屏模式（如 QT_QPA_PLATFORM=offscreen）。',
    `3. 完成或卡住时在 ${teamRoot} 执行一行回写：`,
    `   node ${teamCli} ticket report --id ${ticketId} --kind ready|blocked --conclusion "一行(<200字)" --gap "未完成项或空" --deliverable "主要文件"`,
    '   遇到额度/403 也照此回写（--kind blocked），系统会自动改派。',
    '4. 只做本工单范围。',
    '5. 如果工作树里已有未提交改动，那是你上一次的进度：先 git status / git diff 看清楚，在此基础上继续，不要推倒重来。',
  ].join('\n');
}

/**
 * 后台拉起一个 Worker。
 * @param {object} [p.model] 选中的模型 {id, label, effort, tier, args, headless}；
 *   用于填 headless 模板的 {model}/{effort}/{tier}，args 追加参数，headless 覆盖整条命令
 * @param {boolean} [p.dryRun] 计划模式：不启动进程、不建工作树，但仍写 brief / prompt（TEAM_OPEN_DRY 用）
 * @param {boolean} [p.preview] --dry-run 预演：不落盘、不建工作树、不启动进程
 * @returns {{ok:boolean, pid?:number, log?:string, command?:string[], reason?:string, cwd?:string, model?:string, modelLabel?:string, modelVia?:string,
 *   modelNotPassed?:null|{model:string, reason:string, templateVia:string, note:string}}}
 */
export function launchWorker({ host, hostCfg = {}, ticketId, workerId, sessionLabel, promptFile, brief, td, codeRepo, teamCli, dryRun = false, preview = false, links = [], model = null, resumeSessionId = '', resumeNote = '' }) {
  const { template: command, via: templateVia } = headlessTemplate(host, hostCfg, model);
  const title = workerSessionTitle(sessionLabel, ticketId);
  const notLaunched = { title, status: 'not-launched' };
  if (!command?.length) {
    return { ok: false, reason: `宿主 ${host} 未配置 headless 命令`, sessionTitle: notLaunched };
  }
  const planned = dryRun || preview;
  // --dry-run 预演不建工作树；TEAM_OPEN_DRY 的计划模式在项目根预演，也不建工作树。
  let wt;
  if (preview) {
    wt = plannedWorktree(codeRepo, workerId) || { ok: true, cwd: path.dirname(td), branch: '', gitdir: '' };
  } else if (dryRun) {
    wt = { ok: true, cwd: path.dirname(td), branch: '', gitdir: '' };
  } else {
    wt = codeRepo ? ensureWorktree(codeRepo, workerId, 'HEAD', links) : { ok: true, cwd: path.dirname(td), branch: '', gitdir: '' };
  }
  if (!wt.ok && codeRepo && /not a git repo/i.test(String(wt.reason || ''))) {
    // 项目根不是 git 仓库时不建工作树，直接在 .team 的上级目录跑；否则非 git 项目的无界面派工完全不可用。
    wt = { ok: true, cwd: path.dirname(td), branch: '', gitdir: path.dirname(td), fallback: 'no-git-repo' };
  }
  if (!wt.ok) return { ok: false, reason: `工作树创建失败：${wt.reason}`, sessionTitle: notLaunched };
  const runs = path.join(td, 'runs');
  if (!preview) fs.mkdirSync(runs, { recursive: true });
  // 预演也物化结构化工单：派工凭证要返回可核对的 brief，且它不属于 .team 状态。
  const briefFile = brief
    ? writeWorkerBrief({ ...brief, td, host, cwd: wt.cwd, branch: wt.branch, promptFile, teamCli, model })
    : null;
  const basePrompt = briefFile
    ? briefPrompt({ ticketId, title, briefFile, promptFile })
    : workerPrompt({
      ticketId, sessionTitle: title, promptFile, cwd: wt.cwd, branch: wt.branch,
      teamRoot: path.dirname(td), teamCli,
    });
  const prompt = resumeNote ? `${basePrompt}\n\n## 唤醒追记\n${clipOneLine(resumeNote, 200)}` : basePrompt;
  const pFile = path.join(runs, `${workerId}.prompt.md`);
  if (!preview) fs.writeFileSync(pFile, prompt, 'utf8');
  // 命令行参数只传一行指针：多行文本经 Windows cmd 传递会在换行处截断
  const pointer = briefFile
    ? `工单「${title}」。先读结构化工单 JSON：${briefFile}。执行及回写说明：${pFile}`
    : `工单「${title}」。读取并严格执行这个文件里的全部指示（Worker 工作包）：${pFile}`;
  const modelId = model?.id || hostCfg.model?.id || '';
  const vars = {
    cwd: wt.cwd, team: td, gitdir: wt.gitdir, prompt: pointer, promptFile: pFile,
    model: modelId,
    modelLabel: model?.label || '',
    effort: model?.effort || '',
    tier: model?.tier || '',
    sessionTitle: title,
  };
  const wantedResume = Boolean(resumeSessionId);
  const resumeCmd = wantedResume
    ? buildResumeCommand(host, {
      sessionId: resumeSessionId, cwd: wt.cwd, prompt: pointer, model: modelId, effort: model?.effort || '',
    })
    : null;
  const resumeDegraded = wantedResume && !resumeCmd;
  const modelVia = modelLaunchVia(command, model);
  const modelNotPassed = modelVia === 'none'
    ? modelNotPassedNote({ model: modelId, host, templateVia })
    : null;
  const { template, via } = sessionTitleTemplate(host, insertModelArgs(command, model?.args || []));
  // Older templates (often Claude wrappers) express file input with a shell
  // redirect. The launcher already owns stdin, so remove the literal redirect
  // arguments regardless of which host id owns the template.
  const legacyStdin = template.at(-2) === '<' && template.at(-1) === '{promptFile}';
  const argv = resumeCmd
    ? resumeCmd
    : cleanArgv(fill(legacyStdin ? template.slice(0, -2) : template, vars));
  const log = path.join(runs, `${workerId}.${host}.log`);
  const viaStdin = resumeCmd ? (argv.at(-1) === '-') : (legacyStdin || argv.at(-1) === '-');
  const record = { ok: true, host, ticketId, workerId, cwd: wt.cwd, branch: wt.branch, log,
    ...(wt.fallback ? { worktreeFallback: wt.fallback } : {}),
    ...(briefFile ? { briefFile } : {}),
    ...(resumeCmd ? { resumedSessionId: resumeSessionId } : {}),
    ...(resumeDegraded ? { degraded: true, resumeDegraded: true, resumeFallback: 'unsupported-host' } : {}),
    model: modelId, modelLabel: model?.label || '', modelVia, modelProvider: model?.provider || '',
    /** 选中模型没能传给命令行时的说明（模板没有 {model}）；null 表示模型已传或本次没有选中模型 */
    modelNotPassed,
    tier: model?.tier || '', effort: model?.effort || '',
    sessionTitle: { title, via, status: via === 'pm' ? 'pm-only' : planned ? 'planned' : 'requested' },
    command: argv.map((a) => (a === pointer ? '<prompt>' : a)) };
  if (preview) return { ...record, preview: true, prompt, dryRun: true };
  if (dryRun) return { ...record, dryRun: true };
  if (!commandExists(argv[0], wt.cwd)) {
    return { ...record, ok: false, reason: `命令不存在：${argv[0]}`, sessionTitle: notLaunched };
  }

  // Use the cross-platform supervisor (`windows-background.mjs`) so every headless
  // worker gets hidden-console protection, real-time `live-workers.json` stream tapping,
  // and automatic zombie-ticket watchdog fallback on unexpected exit.
  const child = spawn(process.execPath, [
    windowsBackground,
    JSON.stringify({
      argv,
      promptFile: viaStdin ? pFile : null,
      log,
      td,
      ticketId,
      workerId,
      host,
    }),
  ], { cwd: wt.cwd, detached: true, windowsHide: true, stdio: 'ignore' });
  child.once('error', (error) => fs.appendFileSync(log, `[pm] ${error.message}\n`));
  child.unref();
  return child.pid === undefined
    ? { ...record, ok: false, reason: '后台启动器未能启动', sessionTitle: notLaunched }
    : { ...record, pid: child.pid };
}

/** 原生子智能体提示词：指向 brief JSON、工作树、回写命令；不要求开窗或人工粘贴。 */
export function subagentPrompt({ ticketId, sessionTitle, promptFile, briefFile, cwd, branch, teamRoot, teamCli }) {
  return [
    `你是命名 Worker 子智能体（不是 Router），负责工单 ${ticketId}${sessionTitle ? `「${sessionTitle}」` : ''}。`,
    `先读结构化工单 JSON：${briefFile}`,
    `Markdown 工作包：${promptFile}`,
    `代码目录（独立 git 工作树）：${cwd}${branch ? `（分支 ${branch}）` : ''}。只在这里改。`,
    `完成后在本分支 commit（信息以 "${ticketId}:" 开头）；不要 push / merge / 切分支 / 开可见窗口。`,
    '只做本工单范围；如果工作树已有未提交改动，那是上一次的进度，先 git status / git diff 看清楚再继续。',
    `完成或卡住时回写一行：node ${teamCli} ticket report --id ${ticketId} --kind ready|blocked --conclusion "一行(<200字)" --gap "未完成项或空" --deliverable "主要文件"`,
    '遇到额度/403 也用 --kind blocked 回写（系统自动改派）。',
    `工程根：${teamRoot}`,
  ].join('\n');
}

/**
 * 原生子智能体模式：只建工作树 + 写 brief JSON + 写提示词文件，不启动任何外部进程。
 * Router 拿到返回值后在自己的宿主里用 subagent 工具启动。
 *
 * @param {boolean} [p.dryRun] 计划模式：不建工作树，但仍写 brief / prompt（TEAM_OPEN_DRY 用）
 * @param {boolean} [p.preview] --dry-run 预演：不落盘、不建工作树、不启动进程
 * @param {object} [p.model] 选中的模型 {id, label, provider}；原生子智能体返回值带上它。
 *   Router 所在宿主能否给子智能体单独绑定模型取决于该宿主（见 skill/references/routing.md），这里不猜配置格式。
 */
export function launchSubagent({ host, hostCfg = {}, ticketId, workerId, sessionLabel, promptFile, brief, td, codeRepo, teamCli, dryRun = false, preview = false, links = [], model = null }) {
  const title = workerSessionTitle(sessionLabel, ticketId);
  const planned = dryRun || preview;
  let wt;
  if (preview) {
    wt = plannedWorktree(codeRepo, workerId) || { ok: true, cwd: path.dirname(td), branch: '', gitdir: '' };
  } else if (dryRun) {
    wt = { ok: true, cwd: path.dirname(td), branch: '', gitdir: '' };
  } else {
    wt = codeRepo ? ensureWorktree(codeRepo, workerId, 'HEAD', links) : { ok: true, cwd: path.dirname(td), branch: '', gitdir: '' };
  }
  if (!wt.ok && codeRepo && /not a git repo/i.test(String(wt.reason || ''))) {
    wt = { ok: true, cwd: path.dirname(td), branch: '', gitdir: path.dirname(td), fallback: 'no-git-repo' };
  }
  if (!wt.ok) return { ok: false, mode: 'subagent', host, reason: `工作树创建失败：${wt.reason}` };
  const briefFile = brief
    ? (preview
      ? workerBriefPath(td, brief.ticket)
      : writeWorkerBrief({ ...brief, td, host, cwd: wt.cwd, branch: wt.branch, promptFile, teamCli, model }))
    : null;
  const subagentFile = path.join(td, 'runs', `${workerId}.subagent.md`);
  const prompt = subagentPrompt({
    ticketId,
    sessionTitle: title,
    promptFile,
    briefFile,
    cwd: wt.cwd,
    branch: wt.branch,
    teamRoot: path.dirname(td),
    teamCli,
  });
  if (!preview) {
    fs.mkdirSync(path.dirname(subagentFile), { recursive: true });
    fs.writeFileSync(subagentFile, prompt, 'utf8');
  }
  return {
    ok: true,
    mode: 'subagent',
    host,
    ticketId,
    workerId,
    cwd: wt.cwd,
    branch: wt.branch,
    briefFile,
    promptFile: subagentFile,
    prompt,
    sessionTitle: workerSessionTitle(sessionLabel, ticketId),
    model: model?.id || hostCfg.model?.id || '',
    ...(model ? { modelLabel: model.label || '', modelProvider: model.provider || '' } : {}),
    ...(wt.fallback ? { worktreeFallback: wt.fallback } : {}),
    ...(planned ? { planned: true } : {}),
    ...(preview ? { preview: true } : {}),
    next: `用宿主原生 subagent 工具启动：cwd=${wt.cwd}，prompt 读取 ${subagentFile}。不要开窗，也不要让赞助人粘贴。`
      + (model?.id ? `模型 ${model.id}${model.label && model.label !== model.id ? `（${model.label}）` : ''}：宿主支持给子智能体单独绑定模型时按其官方方式设置，否则沿用 Router 当前会话模型。` : ''),
  };
}
