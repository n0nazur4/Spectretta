'use strict';
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {randomBytes}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const monitor=require('./activity.cjs');
const deliveryTools=require('./delivery.cjs');
const [cmd='status',id,...args]=process.argv.slice(2);
const home=process.env.DOT_QUEUE_DIR || path.join(process.env.LOCALAPPDATA||os.homedir(),'CodexDotQueue');
const worker=process.env.CODEX_THREAD_ID||null;
const token=()=>randomBytes(6).toString('hex').toUpperCase();
// Keep generated PowerShell commands usable without Node on PATH.
const quote=value=>"'"+value.replaceAll("'","''")+"'";
const command="& "+quote(process.execPath)+" --no-warnings "+quote(__filename);
const run=process.versions.electron
  ? "& { $old=$env:ELECTRON_RUN_AS_NODE; try { $env:ELECTRON_RUN_AS_NODE='1'; "+command+" @args } finally { $env:ELECTRON_RUN_AS_NODE=$old } } "
  : command+" ";
const requireThat=(x,msg)=>{if(!x)throw Error(msg)};
let pm;
function print(x){
 if(x?.id&&['claim','report','pulse','cancel','uncertain','sent','declined','pm-sync','pm-new','listen','next','accept','offer','hold'].includes(cmd)){
   const result=pm.sync(x.id);
   if(result){x.pm=result;if(result.issue)x.attention=true}
 }
 console.log(JSON.stringify(x));
}
const terminal=['done','failed','cancelled'];
const handoff={follow:false,nextAction:'return',controllerHint:'向用户返回单号和当前状态，结束等待。Dot 独立执行并回报。仅用户明确要求本对话盯进度时才用 --follow，持续模式只作用于 Dot。'};
const waitBuffer=new Int32Array(new SharedArrayBuffer(4));
const pause=ms=>Atomics.wait(waitBuffer,0,0,ms);
fs.mkdirSync(home,{recursive:true});
const db=new DatabaseSync(path.join(home,'tasks.sqlite'));
db.exec('PRAGMA busy_timeout=4000');
const stmt=s=>db.prepare(s);
const get=k=>stmt('SELECT v FROM settings WHERE k=?').get(k)?.v;
const set=(k,v)=>stmt('INSERT OR REPLACE INTO settings VALUES(?,?)').run(k,v);
const one=k=>stmt('SELECT * FROM tasks WHERE id=?').get(k);
const assignment=k=>stmt('SELECT * FROM assignments WHERE id=?').get(k);
const lead='连接我的本地电脑，给我开子代理，用 GPT-6.3 Astra Ultra（gpt-6.3-astra，推理强度 ultra）。';
const modes={
  standard:'',
  fast:'本单请求快速模式（Fast），请确认是否实际开启，未确认就说明未核实。',
  persistent:'本单请求持续模式（Persistent），持续推进并验证直到完成、确有阻碍或用户取消。请说明原生持续模式是否启用。',
  'fast-persistent':'本单请求快速模式（Fast）和持续模式（Persistent），请分别说明是否启用，持续跟进直至完成、受阻或取消。'
};
const guard='仅通过 Dot 原生委派，如需额外计费、无法选用指定模型或需 API 或中转，请停下告知我。';
const leaseMs=120000;
let queue;
const web=deliveryTools.create({stmt,tx,event,get,worker,ticket,requireThat,prompt,pause});
function init(){
 deliveryTools.init(db);
 db.exec("CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY,channel TEXT,state TEXT,ts INTEGER)");
 db.exec("CREATE TABLE IF NOT EXISTS job_options(id TEXT PRIMARY KEY,mode TEXT NOT NULL)");
 db.exec("CREATE TABLE IF NOT EXISTS speed_requests(id TEXT PRIMARY KEY,requested INTEGER NOT NULL,delivered INTEGER,answer TEXT,answered INTEGER)");
 db.exec('CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT); CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,task TEXT,cwd TEXT,state TEXT,ts INTEGER,worker TEXT); CREATE TABLE IF NOT EXISTS events(n INTEGER PRIMARY KEY,id TEXT,state TEXT,ts INTEGER,detail TEXT,step TEXT); CREATE INDEX IF NOT EXISTS history_by_id ON events(id,n); CREATE TABLE IF NOT EXISTS assignments(id TEXT PRIMARY KEY,queued INTEGER,offered_until INTEGER,claimed INTEGER,beat INTEGER,owner TEXT,turn_id TEXT,meta TEXT,completed_meta TEXT,session TEXT); CREATE TABLE IF NOT EXISTS listeners(slot INTEGER PRIMARY KEY,session TEXT,worker TEXT,beat INTEGER,deadline INTEGER,active INTEGER);');
}
function tx(f){
 db.exec('BEGIN IMMEDIATE');
 try{const out=f();db.exec('COMMIT');return out}
 catch(e){db.exec('ROLLBACK');throw e}
}
function event(k,state,detail,step=null){
 const ts=Date.now();
 stmt('UPDATE tasks SET state=?,ts=? WHERE id=?').run(state,ts,k);
 stmt('INSERT INTO events(id,state,ts,detail,step) VALUES(?,?,?,?,?)').run(k,state,ts,detail,step);
}
function ticket(k){
 const j=one(k);
 requireThat(j,'找不到任务');
 return j;
}
function listener(){return queue.listener()}
function health(){
 return {version:'0.6.0',pm:true,defaultFollow:false,paired:!!get('ack'),bound:!!(get('chat')||get('web')),webBound:!!get('web'),...queue.summary(),webBusy:web.lock()||null,
   jobs:stmt("SELECT state,count(*) AS count FROM tasks WHERE state NOT IN ('done','failed','cancelled') GROUP BY state").all(),
   offers:stmt("SELECT count(*) AS n FROM tasks t JOIN assignments a USING(id) WHERE t.state='queued' AND a.offered_until>?").get(Date.now()).n};
}
function snapshot(k){
 const j=ticket(k);
 const last=stmt('SELECT * FROM events WHERE id=? ORDER BY n DESC LIMIT 1').get(k);
 const a=assignment(k);
 const speed=stmt('SELECT requested,delivered,answer,answered FROM speed_requests WHERE id=?').get(k);
 const delivery=stmt('SELECT channel,state,ts FROM deliveries WHERE id=?').get(k);
 const mode=stmt('SELECT mode FROM job_options WHERE id=?').get(k)?.mode||'standard';
 const receiver=listener().state;
 const stage=deliveryTools.describe({j,delivery,a,attempt:web.attempt(k),waiter:web.waiter(k),now:Date.now(),listener:receiver});
 if(j.state==='queued'&&!delivery)Object.assign(stage,queue.stage(k,a,receiver));
 if(!stage.channel&&queue.local(k))stage.channel='local';
 const link=pm.view(k);
 if(link?.issue)stage.attention=true;
 const base={id:k,project:path.basename(j.cwd),state:j.state,worker:j.worker,ts:j.ts,detail:last.detail,step:last.step,seq:last.n,delivery,mode,...stage,
   pm:link,speed:speed?{requestedMode:'fastest',...speed}:undefined};
 if(j.state==='queued')return {...base,detail:stage.label,offeredUntil:a?.offered_until||null,
   automatic:!!(a?.offered_until>Date.now()),listener:receiver};
 if(!a?.claimed)return base;
 const ended=terminal.includes(j.state);
 const observed=ended?JSON.parse(a.completed_meta||a.meta):monitor.activity(j.worker,a.claimed,a.turn_id);
 const lastSeen=Math.max(a.beat,observed.lastActivityMs||0);
 const connection=ended?'closed':j.state==='waiting'?'waiting':
   ['completed','interrupted','failed'].includes(observed.turnStatus)?'turn_ended':
   Date.now()>lastSeen+leaseMs?'quiet':'recent';
 const issue=observed.verification==='mismatch'?'执行模型记录不符':
   connection==='turn_ended'?'执行轮次已结束，未收到最终回报':
   connection==='quiet'?'超过两分钟没有心跳或公开活动':null;
 return {...base,label:issue?base.label+' · '+issue:base.label,attention:base.attention||!!issue,claimedAt:a.claimed,lastHeartbeat:a.beat,connection,observed,
   atClaim:JSON.parse(a.meta),lastSeen};
}
function prompt(k){
 const j=ticket(k);
 const mode=stmt('SELECT mode FROM job_options WHERE id=?').get(k)?.mode||'standard';
 return [lead+guard,modes[mode],
   '请将下面这项具体工作原样交给该子代理，由它直接完成，完成后把结果和实际使用的模式告诉我。',
   '【任务开始】',j.task,'【任务结束】',
   '为使 Codex Desktop 能看到实时进度，请让执行这项工作的子代理在开始前在本机运行末尾的命令，按返回的 report 模板回报进度和结果。',
   '只执行一次。若已领取、已取消、模型不可用或不允许委派，请停止并说明原因。PowerShell 命令为',run+'claim '+k
 ].filter(Boolean).join(' ').replace(/\r\n?|[\n\u2028\u2029]/g,' ↵ ');
}
function listenPrompt(seconds) {
 return lead+guard+'让该子代理在 PowerShell 执行以下命令并按回执工作，限时接收我用 $dot 明确派出的任务，空闲时等到期，收到停止指令即停。 '+run+'listen '+seconds;
}
function duration(value,def,max){
 const n=Number(value??def);
 requireThat(Number.isInteger(n)&&n>=1&&n<=max,'秒数应为 1 到 '+max);
 return n;
}
function create(automatic){
 const input=[id,...args];
 const mode=input[0]==='--mode'?input.splice(0,2)[1]:get('mode')||'standard';
 requireThat(Object.hasOwn(modes,mode),'不支持的模式');
 const task=(input[0]==='--file'?fs.readFileSync(input[1],'utf8'):input.join(' ')).trim();
 requireThat(task&&task.length<=100000,'任务需有明确内容，最多十万字');
 const k='DT-'+token();
 tx(()=>{
   if(automatic)requireThat(get('ack'),'尚未收到配对回执');
   const now=Date.now();
   stmt('INSERT INTO tasks VALUES(?,?,?,?,?,NULL)').run(k,task,process.cwd(),'queued',now);
   stmt('INSERT INTO job_options VALUES(?,?)').run(k,mode);
   if(automatic)queue.add(k,now);
   else stmt('INSERT INTO assignments(id,queued) VALUES(?,?)').run(k,now);
   stmt('INSERT INTO job_origins VALUES(?,?)').run(k,worker);
   event(k,'queued',automatic?'已入本机队列，等待 Dot 领取':'已建单，尚未投递');
 });
 return automatic?{...snapshot(k),...handoff}:{...snapshot(k),chat:get('chat')||null,prompt:prompt(k)};
}
function claim(k,session=null){
 const j=ticket(k);
 pm.check(k);
 requireThat(j.state==='queued','任务已被领取或结束，不得重复执行');
 const now=Date.now(), owner=worker?null:token()+token();
 const obs=monitor.activity(worker,now);
 requireThat(obs.verification!=='mismatch','执行会话的模型、强度或提供方与 Astra Ultra 不符，已停止领取');
 requireThat(session||!queue.local(k),'本机队列工单只允许待命接单者领取');
 stmt('INSERT OR IGNORE INTO assignments(id,queued) VALUES(?,?)').run(k,j.ts);
 stmt('UPDATE assignments SET claimed=?,beat=?,owner=?,turn_id=?,meta=?,session=?,offered_until=NULL WHERE id=?')
   .run(now,now,owner,obs.turnId||null,JSON.stringify(obs),session,k);
 stmt('UPDATE tasks SET worker=? WHERE id=?').run(worker,k);
 stmt("UPDATE deliveries SET state='sent',ts=? WHERE id=? AND state='pending'").run(now,k);
 web.release(k);
 event(k,'claimed',obs.verification==='metadata_match'?'已领取，桌面记录为 Astra Ultra':'已领取，执行会话的模型待核实');
 const auth=owner?' --owner '+owner:'';
 const mode=stmt('SELECT mode FROM job_options WHERE id=?').get(k)?.mode||'standard';
 const modeRequest=modes[mode]+(mode.startsWith('fast')?' 请在最终回报说明中同时写明 Fast 已开启、不可用或未核实。不得改全局配置或更换模型。':'');
 return {id:k,cwd:j.cwd,task:j.task,observed:obs,mode,modeRequest,
   instructions:'只做本单，先确认 Dot 已指定 Astra Ultra。无法确认或需额外计费时报告 waiting 并停下。开始、关键节点、受阻及交付时用 report，状态为 running、waiting、done 或 failed。把 1/3 换成真实的已完成数/总数，未知用 - 。完成时附结果路径或结论及验证证据。每次关键操作前用 pulse 查取消，长任务尽量每分钟一次。收到 stopping 后安全停下并报告 cancelled。保留命令中的 --owner 参数（若有），不要在对话里公开。结束后如有 next 按其继续等待。',
   report:run+'report '+k+auth+" running 1/3 '简述进度'",
   finish:run+'report '+k+auth+" done 1/1 '替换为本单真实结果和验证证据，按实际总步数调整'",
   pulse:run+'pulse '+k+auth,status:run+'status '+k};
}

function checkOwner(k){
 const j=ticket(k),a=assignment(k);
 requireThat(j.state!=='queued'&&!terminal.includes(j.state),'请先领取，终态不可覆盖');
 if(j.worker)requireThat(worker===j.worker,'仅领取任务的原会话可回报');
 else if(a?.owner)requireThat(args[0]==='--owner'&&args[1]===a.owner,'请保留原领取回执中的 --owner 参数');
 else throw Error('旧任务缺少领取者信息，需人工核实');
 return {j,a,params:args[0]==='--owner'?args.slice(2):args};
}
function requestSpeed(k){
 return tx(()=>{
   const j=ticket(k);
   requireThat(['claimed','running'].includes(j.state),'只能加速已接单且仍在执行的任务');
   stmt('INSERT OR IGNORE INTO speed_requests(id,requested) VALUES(?,?)').run(k,Date.now());
   return snapshot(k);
 });
}
function answerSpeed(k){
 return tx(()=>{
   const {j,params}=checkOwner(k);
   requireThat(['claimed','running'].includes(j.state),'该任务已暂停或停止');
   requireThat(['enabled','unavailable','unknown'].includes(params[0]),'请使用 enabled、unavailable 或 unknown');
   requireThat(stmt('UPDATE speed_requests SET answer=?,answered=? WHERE id=? AND delivered IS NOT NULL AND answer IS NULL').run(params[0],Date.now(),k).changes,'没有待确认的提速请求');
   return snapshot(k);
 });
}
function workerSnapshot(k,a){
 const j=ticket(k);
 if(!['claimed','running'].includes(j.state))return snapshot(k);
 const pending=stmt('SELECT requested FROM speed_requests WHERE id=? AND answer IS NULL').get(k);
 if(!pending)return snapshot(k);
 stmt('UPDATE speed_requests SET delivered=COALESCE(delivered,?) WHERE id=?').run(Date.now(),k);
 const auth=a.owner?' --owner '+a.owner:'';
 return {userRequest:'用户要求本单按现有套餐内可用的最高速度处理，优先使用原生最高速档。保留原执行者、Astra Ultra、写入范围和完整验收。不得额外付费、换模型、改全局设置或重复派工。若不支持切换就继续尽快完成。请回报实际档位，确认已切换才用 enabled，无法切换用 unavailable，无法核实用 unknown。',
   speedAck:run+'speed-ack '+k+auth+' unknown',...snapshot(k)};
}
function update(k,beatOnly) {
 return tx(()=>{
   const {j,a,params}=checkOwner(k);
   if(j.state!=='stopping'){
     try{pm.check(k)}catch{
       event(k,'stopping','PM 原单不可用、已结束或分派发生变化，请停止执行，核对原单');
       return snapshot(k);
     }
   }
   const meta=monitor.activity(j.worker,a.claimed,a.turn_id);
   if(a)stmt('UPDATE assignments SET beat=?,turn_id=COALESCE(turn_id,?) WHERE id=?').run(Date.now(),meta.turnId||null,k);
   if(beatOnly)return workerSnapshot(k,a);
   const [state,step,...words]=params;
   const detail=words.join(' ').trim(),nums=(step||'').split('/').map(Number);
   requireThat(['running','waiting','failed','done','cancelled'].includes(state)&&detail&&detail.length<=16000,'无效状态或说明，说明应为 1 到 16000 字');
   requireThat(step==='-'||(/^\d{1,6}\/\d{1,6}$/.test(step)&&nums[1]>0&&nums[0]<=nums[1]),'无效步骤');
   requireThat(state!=='done'||step==='-'||nums[0]===nums[1],'请核对完成数或用 - 表示未知');
   requireThat(j.state!=='stopping'||state==='cancelled'||state==='failed','已请求取消，请停止并报告 cancelled');
   requireThat(meta.verification!=='mismatch'||['waiting','failed','cancelled'].includes(state),'模型记录不匹配，请停止并报告 waiting');
   event(k,state,detail,step==='-'?null:step);
   if(terminal.includes(state))stmt('UPDATE assignments SET completed_meta=? WHERE id=?').run(JSON.stringify(meta),k);
   const out=workerSnapshot(k,a);
   if(terminal.includes(state)&&a?.session){
     const channel=stmt('SELECT * FROM listeners WHERE slot=1').get();
     if(channel?.session===a.session&&channel.active===2&&channel.deadline>Date.now()&&state==='done'&&queue.canContinue(a.session)){
       out.next=run+'next '+a.session;
       out.until=channel.deadline;
     }else stmt('UPDATE listeners SET active=0 WHERE session=?').run(a.session);
   }
   return out;
 });
}
function watch(k){
 if(!args.includes('--follow'))return print({...snapshot(k),...handoff});
 const params=args.filter(x=>x!=='--follow');
 const end=Date.now()+duration(params[0],60,300)*1000;
 const cursor=params[1]===undefined?null:Number(params[1]);
 requireThat(cursor===null||Number.isSafeInteger(cursor)&&cursor>=0,'无效游标');
 let previous;
 for(;;){
   const j=snapshot(k);
   const key=JSON.stringify([j.seq,j.phase,j.connection,j.observed,j.listener,j.automatic,j.speed]);
   if((previous===undefined?(cursor===null||j.seq>cursor):previous!==key)){
     const changes=cursor===null?[]:stmt('SELECT n,state,step,detail,ts FROM events WHERE id=? AND n>? AND n<=? ORDER BY n').all(k,cursor,j.seq);
     print(changes.length>1?{...j,changes}:j);
     if(cursor!==null)break;
   }
   previous=key;
   if(terminal.includes(j.state)||j.state==='waiting'||Date.now()>=end)break;
   pause(Math.min(500,Math.max(1,end-Date.now())));
 }
}
function board(ids){
 db.exec('BEGIN');
 try{const out=readBoard(ids);db.exec('COMMIT');return out}
 catch(e){db.exec('ROLLBACK');throw e}
}
function readBoard(ids){
 const keys=ids.length?ids:stmt("SELECT id FROM tasks ORDER BY CASE WHEN state IN ('failed','done','cancelled') THEN 1 ELSE 0 END,ts DESC,rowid DESC LIMIT 20").all().map(r=>r.id);
 return keys.map(k=>{
   const j=snapshot(k);
   return {id:k,project:j.project,channel:j.channel||j.delivery?.channel,offeredUntil:j.offeredUntil,state:j.state,phase:j.phase,label:j.label,mode:j.mode,step:j.step,detail:j.detail.slice(0,240),
     attention:j.attention,elapsedSec:j.elapsedSec,lastUpdate:j.ts,seq:j.seq,worker:j.worker,connection:j.connection,
     pm:j.pm,claimedAt:j.claimedAt,lastSeen:j.lastSeen,lastHeartbeat:j.lastHeartbeat,speed:j.speed,verification:j.observed?.verification,retryCount:j.retryCount,retryReserved:j.retryReserved};
 });
}
function track(seconds,ids){
 const follow=ids.includes('--follow');
 ids=ids.filter(x=>x!=='--follow');
 const end=Date.now()+duration(seconds,30,300)*1000;
 const hasCursor=ids[0]==='--after';
 const cursor=hasCursor?Number(ids.splice(0,2)[1]):null;
 requireThat(!hasCursor||(Number.isSafeInteger(cursor)&&cursor>=0),'无效游标');
 const previous=new Map();
 let last;
 for(;;){
   const rows=board(ids);
   const key=JSON.stringify(rows.map(j=>[j.id,j.phase,j.seq,j.connection,j.verification,j.attention,j.speed]));
   if(last!==key){
     for(const row of rows){
       const from=previous.get(row.id)??cursor;
       if(from!==null&&row.seq>from){
         row.changes=stmt('SELECT n,state,step,detail,ts FROM events WHERE id=? AND n>? AND n<=? ORDER BY n').all(row.id,from,row.seq);
       }
       previous.set(row.id,row.seq);
     }
     print(follow?rows:rows.map(j=>({...j,...handoff})));
   }
   last=key;
   if(!follow||rows.every(j=>terminal.includes(j.state)||j.state==='waiting')||Date.now()>=end)break;
   pause(Math.min(500,Math.max(1,end-Date.now())));
 }
}
function main(){
 init();
 pm=require('./pm.cjs').attach({db,stmt,tx,worker,event,snapshot,get});
 if(['arm','prepare','retry','offer','resume','renew','prompt'].includes(cmd)&&id)pm.check(id);
 queue=require('./queue.cjs').attach({db,stmt,get,set,tx,event,worker,one,ticket,claim,token,run,lead,guard,pause,requireThat,monitor,check:pm.check});
 switch(cmd){
 case 'pm-new':print({...pm.register(id,args[0],queue),...handoff});break;
 case 'pm-sync':requireThat(pm.link(id),'这张单不属于 PM');print(snapshot(id));break;
 case 'pair': {
   const pin=tx(()=>{if(!get('pin')||id==='renew'){
     queue.clear();set('pin','DOT-'+token());set('ack','');set('chat','');set('web','');
     db.exec('UPDATE listeners SET active=0; UPDATE assignments SET offered_until=NULL; UPDATE web_attempts SET expires=0; DELETE FROM web_waiters');
   }return get('pin')});
   print({pin,ready:!!get('ack'),chat:get('chat')||null,prompt:'连接我的本地电脑，只配对 Dot 派工台，暂不开子代理。如需付费请停下。请在这台电脑的 PowerShell 运行下面的命令，把输出的 DOT-READY 标记原样回复给我。 '+run+'hello '+pin});break;
 }
 case 'hello': {
   const ack=tx(()=>{requireThat(id&&id===get('pin'),'配对码无效');if(!get('ack'))set('ack','DOT-READY-'+token());return get('ack')});
   console.log(ack);break;
 }
 case 'route': print({pin:get('pin'),ack:get('ack'),chat:get('chat')||null,web:get('web')||null});break;
 case 'bind-web': {
   tx(()=>{
     requireThat(id&&id===get('ack')&&args[0]===get('pin'),'配对回执或配对码不匹配');
     requireThat(/^https:\/\/chatgpt\.com\/dots\/[0-9a-f]{64}~[0-9a-f]{32}$/.test(args[1]||''),'需要个人 Dot 页面完整地址');
     requireThat(!get('web')||get('web')===args[1],'已绑定其他 Dot，请核实配对');
     set('web',args[1]);
   });
   print(health());break;
 }
 case 'bind': {
   tx(()=>{
     requireThat(id&&id===get('ack')&&/^[a-zA-Z0-9_-]{12,120}$/.test(args[0]||''),'配对回执或聊天 ID 无效');
     requireThat(!get('chat')||get('chat')===args[0],'目标不同，请先重新配对');
     set('chat',args[0]);
   });print({chat:get('chat')});break;
 }
 case 'health':print(health());break;
 case 'diagnose':{
   const h=health();
   const result=stmt('PRAGMA quick_check(1)').get().quick_check;
   const testPrompt=lead+guard+' '+run+'accept';
   print({version:h.version,node:process.versions.node,database:result,route:h.defaultRoute,
     singleLine:!/[\r\n\u2028\u2029]/.test(testPrompt),paired:h.paired,connection:h.connection,
     offeredCount:h.offers,declineReason:h.declined?.reason,scope:h.invitationScope||h.listener.scope,
     externalChecks:false,detail:'仅检查本机安装和队列。设备权限、委派资格、模型和额度需以实际回执为准。'});
   break;
 }
 case 'decline-start':print(queue.decline(id,args[0]));break;
 case 'speed':requireThat(args[0]==='fastest','本单加速用 speed 任务号 fastest');print({...requestSpeed(id),...handoff});break;
 case 'speed-ack':print(answerSpeed(id));break;
 case 'board':print(board(id?[id,...args]:[]));break;
 case 'receipt':print({...snapshot(id),...handoff});break;
 case 'track':track(id,args);break;
 case 'mode':{
   if(id){requireThat(Object.hasOwn(modes,id),'使用 standard、fast、persistent 或 fast-persistent');set('mode',id)}
   print({mode:get('mode')||'standard',choices:Object.keys(modes)});break;
 }
 case 'declined':print(tx(()=>{
   requireThat(ticket(id).state==='queued'&&stmt("SELECT 1 FROM deliveries WHERE id=? AND state='sent'").get(id),'只能记录已投递但尚未领取的拒绝回执');
   const reason=args.join(' ').trim();
   requireThat(reason&&reason.length<=1000,'请提供 Dot 明确的拒绝原因');
   event(id,'failed',reason);
   return snapshot(id);
 }));break;
 case 'retry':case 'resume':case 'prepare':{
   if(cmd!=='prepare')requireThat(args[0]===(cmd==='retry'?'--confirmed-unsent':'--not-clicked'),'必须先确认原单未送达或尚未点击');
   if(cmd!=='prepare'||!args[0]||args[0]==='web'){
     print(web.start(id,cmd,args[1]===undefined?0:duration(args[1],30,300)));break;
   }
   print(tx(()=>{
   requireThat(!queue.local(id),'本机排队中的工单不能同时投递网页或聊天');
   const channel=args[0]||'web';
   requireThat(channel==='chat'&&get(channel),'尚未绑定该投递入口');
   requireThat(ticket(id).state==='queued','任务已被领取或结束');
   requireThat(!stmt('SELECT 1 FROM deliveries WHERE id=?').get(id),'已有投递记录，请核对原回执，不要重发');
   stmt("INSERT INTO deliveries VALUES(?,?,'pending',?)").run(id,channel,Date.now());
   stmt('UPDATE assignments SET offered_until=NULL WHERE id=?').run(id);
   event(id,'queued','准备投递，尚未确认发送');
   return {id,channel,destination:get(channel),prompt:prompt(id)};
   }));break;
 }
 case 'renew':case 'arm':print(web.control(id,args[0],cmd));break;
 case 'uncertain':print({...tx(()=>{web.uncertain(id,args[0],args[1]);return snapshot(id)}),...handoff});break;
 case 'sent':print({...tx(()=>{
   const current=stmt("SELECT state FROM deliveries WHERE id=?").get(id);
   if(current?.state==='sent')return snapshot(id);
   web.checkSender(id);
   requireThat(ticket(id).state==='queued','任务已结束，不能再更新投递状态');
   requireThat(stmt("UPDATE deliveries SET state='sent',ts=? WHERE id=? AND state='pending'").run(Date.now(),id).changes,'无待确认投递');
   web.release(id);
   if(ticket(id).state==='queued')event(id,'queued','已投递，等待 Dot 领取');
   return snapshot(id);
 }),...handoff});break;
 case 'online':print({prompt:listenPrompt(duration(id,900,3600))});break;
 case 'connect':{
   const options=[id,...args].filter(Boolean);
   const seconds=options.length&&!options[0].startsWith('--')?options.shift():undefined;
   const fast=options[0]==='--fast';
   if(fast)options.shift();
   requireThat(!options.length||(options[0]==='--only'&&options.length>1),'使用 connect [秒数] [--fast] [--only 单号...]');
   print(queue.connect(duration(seconds,3600,28800),options.slice(1),fast));break;
 }
 case 'accept':requireThat(/^[A-F0-9]{32}$/.test(id||''),'需要一次性启动码');print(queue.listen(null,null,id));break;
 case 'disconnect':queue.disconnect();print(health());break;
 case 'listen':print(queue.listen(duration(id,900,3600)));break;
 case 'next':requireThat(/^[A-F0-9]{24}$/.test(id||''),'接单窗口无效');print(queue.listen(null,id));break;
 case 'offline':tx(queue.clear);print(health());break;
 case 'new':case 'dispatch':print(create(cmd==='dispatch'));break;
 case 'offer':tx(()=>queue.offer(id));print({...snapshot(id),...handoff});break;
 case 'hold':tx(()=>queue.pauseOffer(id));print({...snapshot(id),...handoff});break;
 case 'prompt':requireThat(ticket(id).state==='queued','任务已被领取或结束');print({id,prompt:prompt(id)});break;
 case 'claim':print(tx(()=>claim(id)));break;
 case 'report':case 'pulse':print(update(id,cmd==='pulse'));break;
 case 'cancel':tx(()=>{
   const prev=ticket(id).state;
   requireThat(!terminal.includes(prev),'任务已结束');
   if(prev==='stopping')return;
   web.release(id);
   event(id,prev==='queued'?'cancelled':'stopping',prev==='queued'?'已撤回，尚未执行':'已请求取消');
 });print(snapshot(id));break;
 case 'status':print(id?snapshot(id):stmt('SELECT id FROM tasks ORDER BY ts DESC,rowid DESC LIMIT 20').all().map(j=>snapshot(j.id)));break;
 case 'history':ticket(id);print(stmt('SELECT * FROM events WHERE id=? ORDER BY n').all(id));break;
 case 'watch':watch(id);break;
 default:throw Error('未知命令');
 }
}
try{main()}catch(e){console.error(e.message);process.exitCode=1}finally{monitor.close();db.close()}
