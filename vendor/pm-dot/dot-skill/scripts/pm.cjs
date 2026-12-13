'use strict';
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const json = f => JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const home = process.env.CODEX_HOME || path.join(os.homedir(),'.codex');
const valid = (value,message) => { if (!value) throw Error(message); };
const stages = {claimed:'progress',running:'progress',waiting:'waiting',failed:'failed',done:'ready',cancelled:'dropped',stopping:'note',queued:'note'};
const clip = (s,n=170) => Array.from(s.replace(/\s+/g,' ').replace(/\x60{3}/g,'').replace(/diff --git/g,'diff').trim()).slice(0,n).join('');
const same = (a,b) => path.relative(fs.realpathSync(a),fs.realpathSync(b))==='';
function trusted(cli) {
 const roots=json(path.join(home,'dot-pm-roots.json'));
 const actual=fs.realpathSync(cli);
 valid(roots.some(r=>path.relative(path.join(r,'bin','team.mjs'),actual)===''),'此 PM 入口未在融合版登记');
 return actual;
}
function attach({db,stmt,tx,worker,event,snapshot,get}){
 db.exec('CREATE TABLE IF NOT EXISTS pm_links(id TEXT PRIMARY KEY,repo TEXT NOT NULL,ticket TEXT NOT NULL,worker TEXT NOT NULL,assigned TEXT NOT NULL,cli TEXT NOT NULL,cwd TEXT NOT NULL,seq INTEGER NOT NULL DEFAULT 0,issue TEXT,UNIQUE(repo,ticket,assigned))');
 const link=id=>stmt('SELECT * FROM pm_links WHERE id=?').get(id);
 const readTicket=(repo,k)=>json(path.join(repo,'.team','tickets.json')).tickets.find(t=>t.id===k);
 function current(row){
   const t=readTicket(row.repo,row.ticket);
   const x=t?.execution;
   valid(t?.assignment?.workerId===row.worker && t.assignment.assignedAt===row.assigned &&
     x?.mode==='dot' && x.host==='dot' && x.dot?.jobId===row.id && same(x.cwd,row.cwd),
     'PM 工单已撤回或变更分派，停止向旧单回写');
   return t;
 }
 function register(ticket,cli,queue) {
   const repo=fs.realpathSync(process.cwd());
   const t=readTicket(repo,ticket);
   const x=t?.execution,d=x?.dot;
   valid(d && x.mode==='dot' && x.host==='dot' && t.assignment?.workerId && t.assignment.assignedAt,'该 PM 工单没有 Dot 分派凭据');
   valid(/^DT-[0-9A-F]{12}$/.test(d.jobId) && ['standard','fast','persistent','fast-persistent'].includes(d.mode),'分派凭据无效');
   const k=d.jobId;
   const tool=trusted(cli);
   const cwd=fs.realpathSync(x.cwd);
   const brief=fs.realpathSync(x.briefFile);
   const base=fs.realpathSync(path.join(repo,'.team','dsh-open'));
   valid(path.dirname(brief)===base&&brief.endsWith('.json'),'工作包不在项目派工目录');
   const node=json(path.join(repo,'.team','board.json')).nodes.find(n=>n.id===t.assignment.workerId);
   valid(node && Array.isArray(node.writeSet),'找不到本票写入范围');
   const task=[
     '执行 PM 工单 '+ticket+'「'+t.title+'」，仅本单。目标：'+(t.goal||t.title),
     '在本机读取结构化工作包 '+brief+'，管理项目 '+repo+'。唯一执行目录 '+cwd+'。',
     '允许写入的项目范围：'+(node.writeSet.join('、')||'只读核查，未授权写入项目')+'。',
     '沿用本单租约、验收和依赖，按需核对工作包内的局部代码上下文。若范围或分支冲突，请报告 waiting 并停下。',
     '使用本次领取回执的 report 统一回报，插件自动同步 PM。不要另跑 PM 派工、回报或启动命令。不要重复派工、改配置、合入、推送或发布。交付时列明结果、验证证据和相对路径。'
   ].join('\n');
   return tx(()=>{
     const prev=link(k);
     if(prev){valid(prev.ticket===ticket&&same(prev.repo,repo)&&prev.cli===tool,'PM 凭据冲突'); current(prev);return snapshot(k)}
     valid(t.status==='assigned'&&task.length<=100000,'请核实 PM 当前分派和正文长度');
     valid(['auto','draft'].includes(d.route||'draft'),'不支持的分派方式');
     const ts=Date.now();
     stmt("INSERT INTO tasks VALUES(?,?,?,'queued',?,NULL)").run(k,task,repo,ts);
     stmt('INSERT INTO job_options VALUES(?,?)').run(k,d.mode);
     const automatic=d.route==='auto'&&!!get('ack');
     if(automatic)queue.add(k,ts);
     else stmt('INSERT INTO assignments(id,queued) VALUES(?,?)').run(k,ts);
     stmt('INSERT INTO job_origins VALUES(?,?)').run(k,worker);
     event(k,'queued',automatic?'PM 已入本机队列，等待 Dot 领取':'PM 已建单，尚未入队');
     const seq=stmt('SELECT MAX(n) AS n FROM events WHERE id=?').get(k).n;
     stmt('INSERT INTO pm_links(id,repo,ticket,worker,assigned,cli,cwd,seq) VALUES(?,?,?,?,?,?,?,?)')
        .run(k,repo,ticket,t.assignment.workerId,t.assignment.assignedAt,tool,cwd,automatic?seq-1:seq);
     return snapshot(k);
   });
 }
 function check(k){
   const row=link(k);
   if(!row)return;
   const t=current(row);
   valid(['assigned','working','waiting'].includes(t.status),'PM 原单已经移交、结束或撤回，请停止执行');
 }
 function view(k){
   const r=link(k);
   if(!r)return;
   const pending=stmt('SELECT count(*) n FROM events WHERE id=? AND n>?').get(k,r.seq).n;
   return {ticket:r.ticket,worker:r.worker,syncedThrough:r.seq,pending,issue:r.issue};
 }
 // Queue events are immutable. Only advance after the PM CLI confirms the write.
 function sync(k){
   const r=link(k);
   if(!r)return;
   const rows=stmt('SELECT n,state,step,detail FROM events WHERE id=? AND n>? ORDER BY n').all(k,r.seq);
   for(const e of rows){
     try{
       const kind=stages[e.state];
       valid(kind,'未知任务状态');
       const t=current(r);
       const already=(t.execution.dot.lastSeq||0)>=e.n;
       const closed=['ended','done','ready','failed'].includes(t.status);
       if(!already && !(t.status==='ended'&&['cancelled','stopping'].includes(e.state))){
         valid(!closed,'PM 已结束，旧回报不会覆盖验收结果');
         const text=clip('['+k+'] '+(e.step?e.step+' ':'')+e.detail);
         const params=[trusted(r.cli),'ticket','report','--id',r.ticket,'--kind',kind,
           '--conclusion',text,'--no-reroute','--dot-job',k,'--dot-seq',String(e.n),
           '--dot-worker',r.worker,'--dot-assigned',r.assigned,'--dot-state',e.state];
         if(e.step)params.push('--dot-step',e.step);
         if(['failed','waiting'].includes(e.state))params.push('--gap',clip(e.detail));
         if(e.state==='done')params.push('--deliverable',clip(r.cwd));
         const answer=execFileSync(process.execPath,params,{cwd:r.repo,windowsHide:true,timeout:12000,encoding:'utf8',stdio:'pipe'});
         valid(JSON.parse(answer).ok===true && current(r).execution.dot.lastSeq>=e.n,'PM 未确认回写');
       }
       stmt('UPDATE pm_links SET seq=?,issue=NULL WHERE id=? AND seq<?').run(e.n,k,e.n);
     }catch(err){
       const msg=err.stderr?'PM CLI 回写失败，请检查原单或运行 pm-sync':clip(err.message,130);
       stmt('UPDATE pm_links SET issue=? WHERE id=? AND seq<?').run(msg,k,e.n);
       break;
     }
   }
   return view(k);
 }
 return {register,check,view,sync,link};
}
module.exports={attach};
