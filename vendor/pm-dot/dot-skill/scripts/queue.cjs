'use strict';
const {randomBytes,createHash}=require('node:crypto');
const invitationId=r=>createHash('sha256').update(r.code).digest('hex').slice(0,16);
const key=()=>randomBytes(16).toString('hex').toUpperCase();
const windowMs=8*60*60*1000;
const entryTTL=30*60*1000;
const live=['listening','busy','resuming'];
function attach({db,stmt,get,set,tx,event,worker,one,ticket,claim,token,run,lead,guard,pause,requireThat,monitor,check}){
 db.exec('CREATE TABLE IF NOT EXISTS local_offers(id TEXT PRIMARY KEY,entered INTEGER NOT NULL,issue TEXT)');
 db.exec('CREATE INDEX IF NOT EXISTS assignments_by_session ON assignments(session,claimed)');
 // Preserve old offers while upgrading an existing, paired queue.
 if(!get('localQueueV1'))tx(()=>{
   stmt('INSERT OR IGNORE INTO local_offers SELECT id,queued,NULL FROM assignments WHERE offered_until IS NOT NULL').run();
   set('localQueueV1','1');
 });
 const read=k=>JSON.parse(get(k)||'null');
 const save=(k,v)=>set(k,JSON.stringify(v));
 const current=()=>stmt('SELECT * FROM listeners WHERE slot=1').get();
 const local=k=>stmt('SELECT entered,issue FROM local_offers WHERE id=?').get(k);
 const pending=()=>{
   const r=read('queueInvite');
   return r?.until>Date.now()?r:null;
 };
 function listener(){
   const row=current(),now=Date.now(), w=read('queueWindow');
   const scope=w?.session===row?.session?w?.only:null;
   const last=row?.active===2?stmt('SELECT t.state,t.id,a.beat FROM assignments a JOIN tasks t USING(id) WHERE a.session=? ORDER BY a.claimed DESC,a.rowid DESC LIMIT 1').get(row.session):null;
   const beat=Math.max(row?.beat||0,last?.beat||0);
   const state=!row?.active?'offline':row.deadline<=now?'expired':
     row.active===2?(beat+120000<=now?'stale':last?.state==='done'?'resuming':'busy'):
     beat+10000<=now?'stale':'listening';
   return {state,worker:row?.worker||null,heartbeat:beat||null,until:row?.deadline||null,
     activeJob:state==='busy'?last?.id:undefined,scope:scope?.length?'selected':'queue'};
 }
 function summary(){
   const l=listener(),p=pending();
   const declined=!p&&!live.includes(l.state)?read('queueDeclined'):null;
   return {defaultRoute:'local',browserRequired:false,listener:l,offerHours:windowMs/3600000,
     connection:live.includes(l.state)?l.state:p?'awaiting_receiver':declined?'declined':l.state,
     invitationId:p?invitationId(p):undefined,invitationScope:p?(p.only.length?'selected':'queue'):undefined,
     declined:declined||undefined,
     invitationUntil:p?.until||null,needsStart:!live.includes(l.state)&&!p};
 }
 function decline(ref,reason){
   return tx(()=>{
     const p=pending();
     requireThat(p&&invitationId(p)===ref,'启动提示已变化、已领取或已失效，未更改接单状态');
     requireThat(['delegation','model','access','billing','other'].includes(reason),'请选择明确的拒绝原因');
     save('queueDeclined',{reason,at:Date.now(),only:p.only});
     save('queueInvite',null);
     return summary();
   });
 }
 const eligible=k=>!!stmt("SELECT 1 FROM tasks t JOIN assignments a USING(id) JOIN local_offers l USING(id) WHERE t.id=? AND t.state='queued' AND a.offered_until>? AND NOT EXISTS(SELECT 1 FROM deliveries WHERE id=t.id)").get(k,Date.now());
 function add(k,when=Date.now()){
   stmt('INSERT OR IGNORE INTO assignments(id,queued) VALUES(?,?)').run(k,when);
   stmt('INSERT OR REPLACE INTO local_offers VALUES(?,?,NULL)').run(k,when);
   stmt('UPDATE assignments SET offered_until=? WHERE id=?').run(when+windowMs,k);
 }
 function offer(k){
   requireThat(get('ack')&&ticket(k).state==='queued','请先配对，只有未领取的工单可入队');
   requireThat(!stmt('SELECT 1 FROM deliveries WHERE id=?').get(k),'已有网页或聊天投递记录，不能再入队');
   requireThat(!stmt('SELECT 1 FROM web_waiters WHERE id=? AND expires>?').get(k,Date.now()),'另一会话正在投递该工单');
   if(stmt('SELECT 1 FROM assignments WHERE id=? AND offered_until>?').get(k,Date.now()))return;
   add(k);
   event(k,'queued','已加入本机队列，等待 Dot 领取');
 }
 function pauseOffer(k){
   requireThat(ticket(k).state==='queued'&&local(k),'只有未领取的本机队列单可转回草稿');
   stmt('DELETE FROM local_offers WHERE id=?').run(k);
   stmt('UPDATE assignments SET offered_until=NULL WHERE id=?').run(k);
   event(k,'queued','已退出本机队列，保留原单草稿');
 }
 function clear(){
   save('queueInvite',null);
   save('queueDeclined',null);
   save('queueWindow',null);
   db.exec("UPDATE listeners SET active=0; UPDATE assignments SET offered_until=NULL; UPDATE local_offers SET issue='已停止接单，保留原单，请明确重新入队' WHERE id IN (SELECT id FROM tasks WHERE state='queued')");
 }
 function connect(seconds,only,fast=false){
   return tx(()=>{
     const l=listener();
     if(live.includes(l.state))return {alreadyActive:true,listener:l};
     requireThat(only.length<=50&&new Set(only).size===only.length,'限定单号不能重复且最多 50 个');
     for(const k of only){
       requireThat(eligible(k),'限定单必须已入队且可领取，请核对草稿、暂停、过期或外发记录');
       check?.(k);
     }
     if(only.length&&only.every(k=>stmt('SELECT mode FROM job_options WHERE id=?').get(k)?.mode?.startsWith('fast')))fast=true;
     let r=pending();
     if(r){
       requireThat(r.seconds===seconds&&!!r.fast===fast&&JSON.stringify(r.only)===JSON.stringify(only),'已有不同的待用启动提示，不能覆盖。可用 disconnect 撤销待用提示。');
     }else{
       r={code:key(),seconds,only,fast,until:Date.now()+entryTTL};
       save('queueInvite',r);
       save('queueDeclined',null);
     }
     const limited=only.length?'仅接这 '+only.length+' 张已指定的本机工单（'+only.join('、')+'）。完成后结束，不接别的任务。':'只接我在本机派工台明确授权入队的任务，一次一张，未授权的任务不要做。';
     const prompt=[lead+guard+(fast?'请求 Fast，仅用现有套餐，如没有独立开关保留原模型并说明。':''),
       '请让同一个子代理现在开始接单，最多待命 '+seconds+' 秒。'+limited,
       '每次取得工单都按 task、cwd 和 modeRequest 执行并逐单用 report 回报结果，核对回执后再按 next 继续。没有 next、到期或收到停止信号即停。请先在本机 PowerShell 执行一次这条命令',
       run+'accept '+r.code].join(' ');
     return {prompt,seconds,only,fastRequested:fast,invitationId:invitationId(r),validUntil:r.until,oneUse:true,connection:'awaiting_receiver'};
   });
 }
 function disconnect(){
   tx(()=>{save('queueInvite',null);save('queueDeclined',null);db.exec('UPDATE listeners SET active=0')});
 }
 function allowed(k,s){
   const w=read('queueWindow');
   return !w?.only?.length||w.session!==s||w.only.includes(k);
 }
 function stage(k,assignment,receiver){
   const entry=local(k);
   if(!entry)return;
   const now=Date.now(), until=assignment?.offered_until;
   const row=current();
   const info=(phase,label,attention=false)=>({phase,label,attention,channel:'local'});
   if(!until)return info('held',entry.issue||'已暂停领取，保留原单',true);
   if(until<=now)return info('expired','领取期限已过，原单保留，等待重新入队',true);
   const invite=pending(),denial=read('queueDeclined');
   if(live.includes(receiver)&&!allowed(k,row?.session)||invite?.only?.length&&!invite.only.includes(k)){
     return info('offline','已入队，本次限定接单不包含此单',true);
   }
   if(!live.includes(receiver)){
     if(denial&&(!denial.only.length||denial.only.includes(k)))return info('offline','Dot 已拒绝本次启动，原单保留，未自动重发',true);
     const label=receiver==='stale'?'接单心跳已中断':receiver==='expired'?'待命已到期':pending()?'等待 Dot 启动接单':'等待启动接单';
     return info('offline','已入本机队列，'+label,true);
   }
   if(receiver==='busy'||receiver==='resuming')return info('queued_busy','已入本机队列，等待接单者处理下一单');
   return info('offered','已入本机队列，接单者在线，等待领取');
 }
 function canContinue(session){
   const w=read('queueWindow');
   if(!w?.only?.length||w.session!==session)return true;
   return w.only.some(eligible);
 }
 function listen(seconds,previous,code){
   requireThat(monitor.inspect(worker).verification!=='mismatch','当前会话与 Astra Ultra 不符，无法接单');
   const session=previous||token()+token();
   const {until,only}=tx(()=>{
     const row=current();
     let only=[];
     if(previous){
       requireThat(row?.session===session&&row.worker===worker&&row.active===2,'接单窗口已关闭或已更换');
       requireThat(row.deadline>Date.now(),'接单窗口已结束');
       const recent=stmt('SELECT t.state FROM tasks t JOIN assignments a USING(id) WHERE a.session=? ORDER BY a.claimed DESC,a.rowid DESC LIMIT 1').get(session);
       requireThat(recent?.state==='done','请先完成当前工单');
       only=read('queueWindow')?.only||[];
     }else{
       requireThat(!live.includes(listener().state),'已有接单者待命或正在处理任务');
       if(code){
         const r=pending();
         requireThat(r&&r.code===code,'启动码无效、过期或已被使用');
         requireThat(!r.only.length||r.only.some(eligible),'限定工单均不可领取');
         seconds=r.seconds;
         only=r.only;
         if(!get('pin'))set('pin','DOT-'+token());
         if(!get('ack'))set('ack','DOT-READY-'+token());
       }else{
         requireThat(get('ack'),'请先配对');
         requireThat(!pending(),'请使用本次启动提示');
       }
       save('queueInvite',null);
       save('queueDeclined',null);
     }
     const until=previous?row.deadline:Date.now()+seconds*1000;
     save('queueWindow',{session,only});
     stmt('INSERT OR REPLACE INTO listeners VALUES(1,?,?,?,?,1)').run(session,worker,Date.now(),until);
     return {until,only};
   });
   const sql="SELECT t.id FROM tasks t JOIN assignments a USING(id) JOIN local_offers l USING(id) WHERE t.state='queued' AND a.offered_until>?"+
     (only.length?' AND t.id IN ('+only.map(()=>'?').join(',')+')':'')+' ORDER BY l.entered,l.rowid LIMIT 1';
   const pick=stmt(sql);
   const beat=stmt('UPDATE listeners SET beat=? WHERE session=? AND active=1');
   let lastBeat=0;
   for(;;){
     const now=Date.now();
     if(now>=until){
       stmt('UPDATE listeners SET active=0 WHERE session=? AND active=1').run(session);
       return {state:'expired',until};
     }
     if(now-lastBeat>=2000){
       if(!beat.run(now,session).changes)return {state:'stopped'};
       lastBeat=now;
     }
     const job=pick.get(now,...only);
     if(job){
       const result=tx(()=>{
         const row=current();
         if(row?.session!==session||row.active!==1||row.deadline<=Date.now())return {state:'stopped'};
         if(pick.get(Date.now(),...only)?.id!==job.id)return null;
         try{check?.(job.id)}catch{
           const msg='原分派已变化或无法核实，已暂停领取，请核对原单';
           stmt('UPDATE assignments SET offered_until=NULL WHERE id=?').run(job.id);
           stmt('UPDATE local_offers SET issue=? WHERE id=?').run(msg,job.id);
           event(job.id,'queued',msg);
           return null;
         }
         const result=claim(job.id,session);
         stmt('UPDATE listeners SET active=2,beat=? WHERE session=?').run(Date.now(),session);
         return result;
       });
       if(result)return result;
       continue;
     }
     if(only.length&&!only.some(eligible)){
       stmt('UPDATE listeners SET active=0 WHERE session=?').run(session);
       return {state:'stopped'};
     }
     pause(Math.min(300,Math.max(1,until-Date.now())));
   }
 }
 return {local,listener,add,stage,summary,offer,pauseOffer,clear,connect,disconnect,decline,listen,canContinue};
}
module.exports={attach};
