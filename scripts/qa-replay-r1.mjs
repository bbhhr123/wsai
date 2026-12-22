// Historical FINAL replies are injected as faulty drafts. This is an offline guard replay, not a live-model evaluation.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const candidateFile=process.argv[2]||'logs/new120.json';
const candidates=JSON.parse(fs.readFileSync(candidateFile,'utf8')).records,suite=JSON.parse(fs.readFileSync('scripts/reception-cases.json','utf8'));
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-replay-'));
Object.assign(process.env,{DATA_DIR:tmp,KB_BACKUP_DISABLE:'1',LLM_API_KEY:'synthetic-000000000000000000000000',LLM_BASE_URL:'https://offline.invalid/v4'});
let candidate;
globalThis.fetch=async url=>{
 if(!String(url).includes('/chat/completions'))throw Error('No network');
 return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({replies:candidate.out.map(t=>({t,zh:''})),slots:candidate.slots,lang:candidate.lang,action:candidate.result?.action||'continue',summary:'历史回复故障注入',profile:{stage:'contacted',note:'',deal_value:0,tags:[]},wait_for_customer:false,next_followup_minutes:0})}}]}));
};
const db=await import('../src/db.js'),sc=await import('../src/screen.js');
let sent=[],cards=[],seq=0,records=[];
const send=async(j,t,abort)=>{if(abort?.())return{aborted:true};sent.push(t);return 'out-'+(++seq)};
sc.setSendFn(send);sc.setMediaSendFn(async(j,u,c,meta,abort)=>{if(abort?.())return{aborted:true};cards.push(c);return{ok:true}});
try{
 for(const [k,v]of Object.entries({ai_global:1,ai_followup_enabled:1,ai_max_followups:1,ai_followup_after_min:60,moq_style:30,moq_order:300,llm_model_chat:'zhipu|glm-5.3-flash'}))db.setSetting(k,String(v));
 for(const [n,c]of suite.entries()){
  candidate=candidates.find(x=>x.id===c.id);if(!candidate)throw Error('Historical candidate missing '+c.id);
  sent=[];cards=[];const jid='990099'+String(n).padStart(6,'0')+'@s.whatsapp.net';
  db.touchContact(jid,'Synthetic','');db.updateContact(jid,{status:'ai',slots:c.slots||{},lang:c.lang||'en',auto_translate:0});
  for(const h of c.history||[])db.addMessage({id:'h'+(++seq),jid,sender:h.dir==='in'?'customer':'ai',type:'text',ts:Date.now()-1000,wa_ts:Date.now()-1000,...h});
  db.addMessage({id:'i'+(++seq),jid,dir:'in',sender:'customer',type:'text',text:c.inbound,ts:Date.now(),wa_ts:Date.now()});
  let result;try{result=await sc.aiRespond(jid,send)}catch(e){result={error:e.message}}
  const after=db.getContact(jid);
  records.push({id:c.id,inbound:c.inbound,expected:c.expected,out:sent.slice(),cards:cards.slice(),slots:after.slots,status:after.status,needs_human:after.needs_human,result,tasks:db.db.prepare('SELECT title,note,status FROM trade_tasks WHERE customer_jid=?').all(jid)});
 }
 const dest='logs/replay-'+path.basename(candidateFile);
 fs.writeFileSync(dest,JSON.stringify({mode:'offline historical final replies injected as drafts',liveModelCalls:0,candidateFile,records},null,2));
 console.log(JSON.stringify({file:dest,records:records.length,errors:records.filter(r=>r.result?.error).map(r=>r.id)}));
}finally{db.db.close();if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('wsai-replay-'))fs.rmSync(tmp,{recursive:true,force:true})}
