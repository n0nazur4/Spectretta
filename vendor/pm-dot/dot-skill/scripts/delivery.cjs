'use strict';
const {randomBytes}=require('node:crypto');
const LOCK_MS=6*60*1000;
const QUIET_MS=120000;
const isQueued=j=>j.state==='queued';
const notes={
  unconfirmed:'网页显示尚未确认送达，需复核原消息，禁止自动重发',
  timeout:'浏览器超时，需核对原消息和草稿',
  unavailable:'浏览器不可用，需恢复连接并核对原消息',
  interrupted:'投递会话已中断，尚未确认送达',
  draft:'输入框存在其他草稿，已保留，未继续发送',
  failed:'网页明确提示发送失败，需复核原消息',
  review:'发送结果不明，请先复核原消息'
};
function init(db){
 db.exec("CREATE TABLE IF NOT EXISTS web_attempts(id TEXT PRIMARY KEY,owner TEXT,nonce TEXT,phase TEXT,ts INTEGER,expires INTEGER,retry INTEGER NOT NULL DEFAULT 0,reason TEXT); CREATE TABLE IF NOT EXISTS web_waiters(id TEXT PRIMARY KEY,owner TEXT,entered INTEGER,expires INTEGER); CREATE TABLE IF NOT EXISTS job_origins(id TEXT PRIMARY KEY,origin TEXT);");
}
function describe({j,delivery,a,attempt,waiter,now,listener}){
 const began=a?.queued||j.ts;
 const requested=attempt?.ts||delivery?.ts||began;
 const ended=['done','failed','cancelled'].includes(j.state);
 const beforeClick=['editing','paused_before_click'].includes(attempt?.phase);
 const result={startedAt:began,elapsedSec:Math.max(0,Math.floor(((ended?j.ts:now)-began)/1000)),
   retryCount:beforeClick?0:attempt?.retry||0,retryReserved:!!(beforeClick&&attempt.retry&&!ended&&isQueued(j)&&delivery?.state==='pending')};
 function show(phase,label,attention=false){return {...result,phase,label,attention}}
 if(!isQueued(j))return show(j.state,({claimed:'已接单',running:'已接单 · 执行中',waiting:'等待回复',done:'已完成',failed:'失败',stopping:'已请求停止',cancelled:'已取消'})[j.state]||j.state,j.state==='waiting'||j.state==='failed');
 if(delivery?.state==='sent')return now-delivery.ts>QUIET_MS?show('no_claim','已投递，超过两分钟未领取',true):show('sent','已投递，等待领取');
 if(['paused','paused_before_click'].includes(attempt?.phase))return show(attempt.reason,notes[attempt.reason]||notes.review,true);
 if(attempt?.phase==='clicking')return now-requested>QUIET_MS?show('review',notes.review,true):show('verifying','已登记发送操作，等待送达确认');
 if(attempt?.phase==='editing')return attempt.expires>now?show('preparing','正在核对或填写网页'):show('review','投递占用已过期，需核对网页和草稿',true);
 if(waiter?.expires>now)return show('waiting_slot','等待其他工单释放输入框');
 if(delivery?.state==='pending')return show('review','旧版投递未确认，需核对原消息',true);
 if(a?.offered_until>now)return listener==='listening'?show('offered','接单者在线，等待领取'):show('offline','已开放领取，接单者当前未待命',true);
 if(a?.offered_until)return show('expired','自动领取机会已过期',true);
 return show('draft','已建单，尚未投递',now-began>QUIET_MS);
}
function create({stmt,tx,event,get,worker,ticket,requireThat,prompt,pause}){
 const attempt=k=>stmt('SELECT * FROM web_attempts WHERE id=?').get(k);
 const waiter=k=>stmt('SELECT * FROM web_waiters WHERE id=?').get(k);
 const owner=worker||'local';
 const lock=()=>stmt("SELECT id,expires FROM web_attempts WHERE phase IN ('editing','clicking') AND expires>? ORDER BY ts LIMIT 1").get(Date.now());
 function release(k){
   stmt("UPDATE web_attempts SET expires=0 WHERE id=?").run(k);
   stmt("DELETE FROM web_waiters WHERE id=?").run(k);
 }
 function verify(k,nonce){
   const r=attempt(k);
   requireThat(r&&r.owner===owner&&r.nonce===nonce&&r.expires>Date.now()&&r.phase==='editing','网页占用已失效或已登记点击，请只读检查');
   requireThat(isQueued(ticket(k)),'任务已被领取或结束，勿发送');
   return r;
 }
 function start(k,kind,seconds){
   const deadline=Date.now()+seconds*1000;
   const nonce=randomBytes(12).toString('hex');
   for(;;){
    const result=tx(()=>{
      requireThat(get('web')&&get('ack'),'请先绑定个人 Dot');
      requireThat(isQueued(ticket(k)),'任务已被领取或结束，勿发送');
      const prev=attempt(k), row=stmt('SELECT channel,state FROM deliveries WHERE id=?').get(k);
      requireThat(!stmt('SELECT 1 FROM local_offers WHERE id=?').get(k),'本机排队中的工单不能同时投递网页');
      const held=lock();
      if(kind==='prepare')requireThat(!row,'已有投递记录，请核对原回执，不要重发');
      else {
        requireThat(row?.channel==='web'&&row.state==='pending','仅可恢复尚未确认的网页投递');
        requireThat(held?.id!==k,'该原单正在投递');
        if(kind==='retry')requireThat(!prev?.retry,'此单已使用补发机会，禁止再次补发');
        else requireThat(['editing','paused_before_click'].includes(prev?.phase)&&prev.owner===owner,'仅可恢复本会话尚未登记点击的填写操作');
      }
      const now=Date.now();
      stmt('DELETE FROM web_waiters WHERE expires<=?').run(now);
      stmt("INSERT OR IGNORE INTO web_waiters VALUES(?,?,?,?)").run(k,owner,now,now+8000);
      requireThat(waiter(k)?.owner===owner,'另一会话正在等待投递此单');
      const first=stmt('SELECT id FROM web_waiters ORDER BY entered,rowid LIMIT 1').get();
      if(held||first.id!==k){
        if(now>=deadline)stmt('DELETE FROM web_waiters WHERE id=? AND owner=?').run(k,owner);
        else stmt('UPDATE web_waiters SET expires=? WHERE id=?').run(now+8000,k);
        return {id:k,ready:false,blockedBy:held?.id||first.id,phase:'waiting_slot',action:'等待后重新申请，勿操作网页'};
      }
      stmt('DELETE FROM web_waiters WHERE id=?').run(k);
      if(!row)stmt("INSERT INTO deliveries VALUES(?,'web','pending',?)").run(k,now);
      stmt("INSERT OR REPLACE INTO web_attempts VALUES(?,?,?,'editing',?,?,?,NULL)").run(k,owner,nonce,now,now+LOCK_MS,kind==='retry'?1:prev?.retry||0);
      stmt('UPDATE assignments SET offered_until=NULL WHERE id=?').run(k);
      event(k,'queued',kind==='retry'?'已保留本次补发机会，尚未确认发送':'已取得输入框，尚未确认发送');
      return {id:k,ready:true,channel:'web',destination:get('web'),nonce,until:now+LOCK_MS,prompt:prompt(k)};
    });
    if(result.ready||Date.now()>=deadline)return result;
    pause(Math.min(650,Math.max(1,deadline-Date.now())));
   }
 }
 function control(k,nonce,action){
   return tx(()=>{
     verify(k,nonce);
     const now=Date.now(), phase=action==='arm'?'clicking':'editing';
     stmt("UPDATE web_attempts SET phase=?,ts=?,expires=? WHERE id=?").run(phase,now,now+LOCK_MS,k);
     if(action==='arm')event(k,'queued','发送前检查已完成，等待网页确认');
     return {id:k,phase,until:now+LOCK_MS,mayClick:phase==='clicking'};
   });
 }
 function uncertain(k,reason,nonce){
   requireThat(Object.hasOwn(notes,reason),'未知状态');
   requireThat(isQueued(ticket(k))&&stmt("SELECT 1 FROM deliveries WHERE id=? AND state='pending' AND channel='web'").get(k),'只能标记未确认的网页投递');
   const r=attempt(k);
   if(r?.expires>Date.now())requireThat(r.owner===owner&&r.nonce===nonce,'另一会话在投递，勿改状态');
   const beforeClick=['editing','paused_before_click'].includes(r?.phase);
   if(beforeClick)requireThat(r.owner===owner,'只能由原投递会话暂停未点击的填写操作');
   const phase=beforeClick?'paused_before_click':'paused';
   if(r?.phase===phase&&r.reason===reason)return;
   stmt("INSERT OR REPLACE INTO web_attempts VALUES(?,?,NULL,?,?,0,?,?)").run(k,owner,phase,Date.now(),r?.retry||0,reason);
   event(k,'queued',notes[reason]);
 }
 function checkSender(k){
   const r=attempt(k);
   if(r?.expires>Date.now())requireThat(r.owner===owner,'另一会话在投递，勿更新回执');
 }
 return {start,control,uncertain,release,attempt,waiter,lock,checkSender};
}
module.exports={init,create,describe};
