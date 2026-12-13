import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const cli = () => path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'skills', 'dot', 'scripts', 'dot.cjs');
function callDot(cwd, ...args) {
  return JSON.parse(execFileSync(process.execPath, ['--no-warnings', cli(), ...args], {
    cwd, encoding: 'utf8', timeout: 15000, stdio: 'pipe', windowsHide: true,
  }));
}
function reject(message) {
  throw Object.assign(new Error(message), { code: 'DOT_DISPATCH' });
}
export function dotChoice(repo, opts, noProcess) {
  if (!['', 'auto', 'dot'].includes(String(opts.mode || '').toLowerCase()) || opts.spawn || opts.launch ||
      (opts.model && opts.model !== 'gpt-6.3-astra') || opts.reuseTicket) {
    reject('Dot 只能显式使用原生 Astra Ultra，不支持改派、另开窗口或其它模型');
  }
  const mode = opts.dotMode || 'standard';
  if (!['standard','fast','persistent','fast-persistent'].includes(mode)) reject('无效的 --dot-mode');
  if (!noProcess) {
    if (!fs.existsSync(cli()) || !callDot(repo,'health').pm) reject('需要 Dot 派工台融合版');
    const configured = path.join(path.dirname(path.dirname(path.dirname(path.dirname(cli())))), 'dot-pm-roots.json');
    const roots = JSON.parse(fs.readFileSync(configured,'utf8'));
    if (!roots.some(root=>path.relative(fs.realpathSync(root),fs.realpathSync(path.join(import.meta.dirname,'..')))==='')) reject('该 PM 入口未登记，请先安装适配器');
  }
  return { mode: 'dot', host: 'dot', reason: '个人 Dot，按原单领取，派出后返回', skipped: [],
    model: {id:'gpt-6.3-astra', label:'GPT-6.3 Astra Ultra', tier:'deep', effort:'ultra', provider:'openai'},
    dotMode: mode };
}
export function dotPlan(prepared, mode, noProcess) {
  if (!prepared.ok) reject(prepared.reason || '准备 Dot 工作树失败');
  return { jobId: noProcess ? null : 'DT-'+randomBytes(6).toString('hex').toUpperCase(),
    mode, route: 'auto', branch: prepared.branch || '', worker: prepared.workerId, state: noProcess ? 'preview':'pending', lastSeq:0 };
}
export function registerDot(repo, ticketId, teamCli, dot) {
  if (!dot.jobId) return '仅预演 Dot 工作包，不会产生 Dot 工单或启动执行者。';
  try {
    const row=callDot(repo,'pm-new',ticketId,teamCli);
    if(row.id!==dot.jobId || row.pm?.ticket!==ticketId) reject('单号核验失败');
    dot.state=row.state==='queued'&&row.automatic?'queued':row.phase;
    dot.phase=row.phase;
    dot.nextAction='return';
    if(row.automatic)return 'Dot '+row.id+'，'+row.label+'。报告单号后返回，不操作网页，不重复建单。';
    return 'Dot '+row.id+'，'+row.label+'。请核查本机接单状态，配对后用 $dot 让原单入队，不要重建或打开网页。';
  } catch {
    return 'PM 已登记，Dot 建单未确认。核对 '+dot.jobId+' 后在本项目用 $dot 的 pm-new 和本票号恢复原单，不要重建或改派。';
  }
}
export function denyOtherLaunch(ticket) {
  if(ticket?.execution?.dot) reject('Dot 已绑定原单 '+ticket.execution.dot.jobId+'，不可重启或自动改派。请核对原单的送达、领取及取消状态。');
}
export function applyDotReport(t, event, kind) {
  if (!event) return false;
  const d=t.execution?.dot;
  if(!d || t.execution.host!=='dot' || t.assignment?.workerId!==event.worker ||
    t.assignment.assignedAt!==event.assigned || d.jobId!==event.id ||
    !Number.isSafeInteger(event.seq) || event.seq<=0) reject('Dot 回报与当前分派不一致');
  if (d.lastSeq>=event.seq) return true;
  const kinds={queued:'note',claimed:'progress',running:'progress',failed:'failed',waiting:'waiting',stopping:'note',cancelled:'dropped',done:'ready'};
  if(!Object.hasOwn(kinds,event.state)||kinds[event.state]!==kind||['ready','ended','done','failed'].includes(t.status)) reject('不允许覆盖 PM 当前状态');
  d.lastSeq=event.seq;
  d.state=event.state;
  d.step=event.step||null;
  d.reportedAt=new Date().toISOString();
  return false;
}
