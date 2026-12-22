import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-race-'));
Object.assign(process.env,{DATA_DIR:tmp,KB_BACKUP_DISABLE:'1',LLM_API_KEY:'synthetic-000000000000000000000000',LLM_BASE_URL:'https://offline.invalid/v4',MAX_OUT_PER_DAY:'300',PACE_MIN_MS:'1',PACE_MAX_MS:'1'});
const db=await import('../src/db.js'),sc=await import('../src/screen.js'),pipe=await import('../src/pipeline.js');
const report={runs:0,timings:{},checks:[],failures:[]},log=console.log.bind(console);
let serial=0,jid='',phase='',sent=[],hook=false,modelCalls=0;
const take=()=>{hook=true;db.updateContact(jid,{status:'human',needs_human:1})};
const reset=()=>{
 sent=[];hook=false;modelCalls=0;
 jid='990001'+String(++serial).padStart(6,'0')+'@s.whatsapp.net';
 db.touchContact(jid,'Synthetic QA','');db.updateContact(jid,{status:'ai',lang:'en',ai_followup_on:1,slots:{},auto_translate:0});
};
const add=(dir,text,ts=Date.now())=>db.addMessage({id:'q'+(++serial),jid,dir,sender:dir==='in'?'customer':'ai',text,type:'text',ts,wa_ts:ts,meta:dir==='in'?'':'{"ai":1}'});
const save=async(j,t,abort)=>{
 if(phase==='typing'||phase==='followup')take();
 if(abort?.())return {aborted:true};
 sent.push(t);if(phase==='first')take();
 return 'sent'+(++serial);
};
const fake={user:{id:'local-test'},sendMessage:async(j,m)=>{sent.push(m);return {key:{id:'image-'+(++serial)}}},sendPresenceUpdate:async()=>{}};
pipe.bindSocket(fake);
let draft=['Canvas can be a useful starting point.','What will the bags carry?'];
globalThis.fetch=async(url,opts)=>{
 if(phase==='image'){take();return new Response(new Uint8Array([1,2,3]),{status:200,headers:{'Content-Type':'image/png'}})}
 if(!String(url).includes('/chat/completions'))throw Error('No network');
 modelCalls++;if(phase==='generation')take();
 const reply={lang:'en',replies:draft.map(t=>({t,zh:''})),slots:{},action:'continue',summary:'QA',profile:{stage:'contacted',note:'QA',deal_value:0,tags:[]},wait_for_customer:false,next_followup_minutes:0};
 return new Response(JSON.stringify({choices:[{message:{role:'assistant',content:JSON.stringify(reply)}}]}),{status:200,headers:{'content-type':'application/json'}});
};
const check=(id,ok,details)=>{report.checks.push({id,ok:!!ok,details});if(!ok)report.failures.push(id)};
try{
 for(const [k,v]of Object.entries({ai_global:1,moq_style:30,moq_order:300,ai_followup_enabled:1,ai_max_followups:1,ai_followup_after_min:60,llm_model_chat:'zhipu|glm-5.3-flash'}))db.setSetting(k,String(v));
 sc.setSendFn(save);sc.setMediaSendFn(async()=>{throw Error('Unexpected image')});
 for(phase of ['before','generation','typing','first','image']){
  report.timings[phase]=0;
  for(let i=0;i<20;i++){
   reset();add('in','What material should I consider?');
   if(phase==='before')take();
   let r;
   if(phase==='image')r=await pipe.sendAiImage(jid,'https://example.invalid/fixture.png','Style 309').catch(e=>({error:e.message}));
   else r=await sc.aiRespond(jid,save);
   const ok=hook&&sent.length===(phase==='first'?1:0)&&db.getContact(jid).status==='human'&&(phase!=='before'||modelCalls===0);
   check(phase+'-'+i,ok,{sent:sent.length,hook,modelCalls,skipped:r?.skipped});report.runs++;if(ok)report.timings[phase]++;
  }
 }
 phase='followup';reset();let ts=Date.now()-65*60000;add('in','Compare XINYUFEI-309 and XINYUFEI-8622 for shelf height',ts-2000);add('out','Here are the two styles.',ts);
 db.updateContact(jid,{last_ts:ts});draft=['The second option is more compact for shelf display.'];
 const fu=await sc.aiFollowup(jid,save);
 check('followup-useful-takeover',hook&&!sent.length&&db.getContact(jid).status==='human',{hook,sent,fu});
 phase='reply';draft=['What style first?'];
 for(const [name,inbound,prior]of [['partial','No need for samples. I want the catalog.',false],['first-catalog','Please send your catalog.',false],['second-catalog','Just send the full catalogue please.',true]]){
  reset();if(prior){add('in','Catalog please',Date.now()-3000);add('out','Which kind of bags?',Date.now()-2000)}
  add('in',inbound);await sc.aiRespond(jid,save);
  check(name,sent.length===2&&/catalog|catálogo/i.test(sent[0])&&sent[1]==='https://orientcarry.com/en/products'&&!sent.join(' ').includes('?')&&db.getContact(jid).status==='ai',sent);
 }
 reset();add('in','What is the size and weight of XINYUFEI-8622?');await sc.aiRespond(jid,save);
 check('size-weight',/28×36×12/.test(sent.join(''))&&/0.23/.test(sent.join('')),sent);
 reset();add('in','No quiero más fotos, dime el mínimo.');db.updateContact(jid,{lang:'es'});await sc.aiRespond(jid,save);
 check('es-partial',sent.length===1&&sent[0].includes('300')&&!sent[0].includes('http')&&db.getContact(jid).status==='ai',sent);
 for(const [id,text,expected] of [
 ['moq-size-weight','What is the MOQ, size and weight of XINYUFEI-8622?',['300','28×36×12','0.23']],
 ['moq-cert','What is your MOQ? Do you have BSCI certificates?',['300','BSCI','documentation']],
 ['moq-colour-weight','What is the MOQ per colour and the weight of XINYUFEI-8622?',['300','colour','0.23']],
 ['weight-unknown','What is the weight of XINYUFEI-309?',['weight','check']]
 ]){reset();add('in',text);await sc.aiRespond(jid,save);check(id,expected.every(x=>sent.join(' ').includes(x)),sent)}
 // A promised check creates a durable task before outbound delivery, including send failure.
 phase='reply';reset();add('in','Do you have BSCI certification?');
 const failing=await sc.aiRespond(jid,async()=>{throw Error('synthetic delivery failure')});
 let tasks=db.db.prepare('SELECT * FROM trade_tasks WHERE customer_jid=?').all(jid);
 check('verification-send-failure',failing.error==='send'&&tasks.length===1&&tasks[0].note.includes('BSCI')&&db.getContact(jid).needs_human===1,{failing,tasks:tasks.length});
 await sc.aiRespond(jid,save);
 check('verification-no-duplicate',db.db.prepare('SELECT COUNT(*) n FROM trade_tasks WHERE customer_jid=?').get(jid).n===1);
 reset();add('in','My package has not arrived.');await sc.aiRespond(jid,save);
 check('missing-shipment',sent.length===1&&/order or tracking/.test(sent[0])&&!/photo/i.test(sent[0])&&db.getContact(jid).status==='human',sent);
 reset();add('in','Can you ship tomorrow?');await sc.aiRespond(jid,save);
 check('requested-date',sent.length===1&&/check/.test(sent[0])&&!/which date/i.test(sent[0]),sent);
 reset();add('in','What is the MOQ and do you have BSCI?');await sc.aiRespond(jid,save);
 check('known-standard',/300/.test(sent.join(''))&&/BSCI/.test(sent.join(''))&&!/[?]/.test(sent.join('')),sent);
 phase='reply';
 for(const text of ['We guarantee delivery in 7 days.','The price is USD 5.','We offer free shipping.']){
  reset();let old=Date.now()-65*60000;add('in','I am comparing bags.',old-2000);add('out','I have your styles noted.',old);db.updateContact(jid,{last_ts:old});
  draft=[text];const unsafe=await sc.aiFollowup(jid,save);
  check('no-unsafe-followup-'+text,!sent.length&&unsafe.skipped==='followup_unsafe'&&db.getContact(jid).ai_followup_hold_reason==='unsafe_followup',{unsafe,sent});
 }
 fs.mkdirSync('logs',{recursive:true});fs.writeFileSync('logs/qa-races-r1.json',JSON.stringify(report,null,2));
 log(JSON.stringify({...report,checks:report.checks.filter(x=>!x.ok).slice(0,5)}));process.exitCode=report.failures.length?1:0;
}finally{db.db.close();if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('wsai-race-'))fs.rmSync(tmp,{recursive:true,force:true})}
