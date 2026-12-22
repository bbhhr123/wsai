// 明确授权后运行。临时数据库，虚构客户，模拟出站，严格主模型、预算和调用上限。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {openAuthorization,buildDigest,remainingRequests} from './eval-authorization.mjs';
const root=path.resolve(process.argv[2]),dest=path.resolve(process.argv[3]),take=Number(process.argv[4]||12);
const suiteFile=process.argv[5]?path.resolve(process.argv[5]):new URL(take===12?'./pilot-cases.json':'./reception-cases.json',import.meta.url);
const suite=JSON.parse(fs.readFileSync(suiteFile,'utf8')).slice(0,take);
const authorization=openAuthorization({file:process.argv[6]&&path.resolve(process.argv[6]),runId:path.basename(dest),suite,model:'glm-5.3-flash',buildSha256:buildDigest(root)});
if(fs.existsSync(dest))throw Error('Refusing to overwrite an existing evaluation');
if(!Number.isInteger(take)||take<1||take>160)throw Error('Invalid case count');
fs.mkdirSync(path.dirname(dest),{recursive:true});
const ledger=path.resolve(import.meta.dirname,'../logs/live-budget.json');
const lock=ledger+'.lock';
fs.mkdirSync(path.dirname(ledger),{recursive:true});
const lockFd=fs.openSync(lock,'wx');fs.writeSync(lockFd,JSON.stringify({pid:process.pid,at:new Date().toISOString()}));
process.once('exit',()=>{try{fs.closeSync(lockFd);fs.unlinkSync(lock)}catch{}});
const runId=path.basename(dest);
let budget=fs.existsSync(ledger)?JSON.parse(fs.readFileSync(ledger,'utf8')):{limit:50,spentUpper:0,calls:[]};
if(!remainingRequests(budget))throw Error('追加授权已用完');
const env=Object.fromEntries(fs.readFileSync('H:/wsai/.env','utf8').split(/\r?\n/).map(x=>x.match(/^\s*(\w+)\s*=\s*(.*?)\s*$/)).filter(Boolean).map(m=>[m[1],m[2].replace(/^["']|["']$/g,'')]));
if(!env.LLM_API_KEY)throw Error('Configured key missing');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-live-'));
Object.assign(process.env,{DATA_DIR:path.join(tmp,'data'),LLM_API_KEY:env.LLM_API_KEY,LLM_BASE_URL:'https://open.bigmodel.cn/api/paas/v4',LLM_MODEL:'glm-5.3-flash',LLM_TIMEOUT_MS:'60000',WSAI_KB_FILE:path.join(root,'data/kb/kb.json'),WSAI_PLAYBOOK_FILE:path.join(root,'logs/audit/2026-12-21-ai-audit/sales_playbook.v13.full.json'),WSAI_INDUSTRY_FILE:path.join(root,'logs/audit/2026-12-21-ai-audit/bags.v4.full.json')});
// 真实模型只收到脱敏测试资料，完整复盘仅本地离线验收。
for (const [k,rel] of [['WSAI_PLAYBOOK_FILE','sales_playbook.json'],['WSAI_INDUSTRY_FILE','industry/bags.json']]) {
 const data=JSON.parse(fs.readFileSync(path.join(root,'data/kb',rel),'utf8'));
 data.review_rules=[];
 const fixture=path.join(tmp,k+'.json');fs.writeFileSync(fixture,JSON.stringify(data));process.env[k]=fixture;
}
if(fs.existsSync(path.join(root,'data/kb/reception.json')))process.env.WSAI_RECEPTION_FILE=path.join(root,'data/kb/reception.json');
authorization.start();
let active='',receipts=[],records=[],sent=[],cards=[];
const oldCwd=process.cwd();process.chdir(tmp);
const fetchOriginal=globalThis.fetch, exists=fs.existsSync, log=console.log.bind(console);
fs.existsSync=p=>String(p).endsWith('.env')?false:exists(p);
const persist=()=>{const next=ledger+'.'+process.pid+'.tmp';fs.writeFileSync(next,JSON.stringify(budget,null,2));fs.renameSync(next,ledger)};
globalThis.fetch=async(url,opts)=>{
 if(String(url)!=='https://open.bigmodel.cn/api/paas/v4/chat/completions')throw Error('Only approved endpoint allowed');
 const body=JSON.parse(opts.body);if(body.model!=='glm-5.3-flash')throw Error('Fallback forbidden in evaluation');
 body.max_tokens=Math.min(4096,body.max_tokens||4096);
 const reserved=(Buffer.byteLength(JSON.stringify(body.messages))*1.2+body.max_tokens*4)/1e6;
 if(budget.spentUpper+reserved>budget.limit||!remainingRequests(budget))throw Error('Evaluation budget exhausted');
 authorization.reserve();
 budget.spentUpper+=reserved;
 const entry={runId,id:active,model:body.model,reservedYuan:reserved,status:'reserved',at:new Date().toISOString()};
 budget.calls.push(entry);persist();
 const start=Date.now();
 const resp=await fetchOriginal(url,{...opts,redirect:"error",body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
 const data=await resp.clone().json();if(!resp.ok)log(JSON.stringify({http:resp.status,code:data?.error?.code}));
 entry.ms=Date.now()-start;entry.status=resp.status;entry.usage=data.usage||null;
 const usage=data.usage;
 if(usage?.prompt_tokens>=0&&usage?.completion_tokens>=0) {
  const cost=(usage.prompt_tokens+usage.completion_tokens*4)/1e6;
  // 以输入1元、输出4元/百万token保守计费，官方为0.8和2.8，缓存优惠不计。
  if(cost<reserved){budget.spentUpper-=reserved-cost;entry.upperYuan=cost}
 }
 receipts.push({model:body.model,ms:entry.ms,status:resp.status,usage:data.usage||null,inputChars:JSON.stringify(body.messages).length,finish:data.choices?.[0]?.finish_reason});
 persist();return resp;
};
let db;
try {
 console.log=()=>{};console.warn=()=>{};console.error=()=>{};
 db=await import(pathToFileURL(path.join(root,'src/db.js')));
 fs.existsSync=exists;
 const sc=await import(pathToFileURL(path.join(root,'src/screen.js')));
 for(let [k,v] of Object.entries({ai_global:1,moq_style:30,moq_order:300,a_min_score:5.5,ai_followup_enabled:1,ai_max_followups:1,ai_followup_after_min:60,llm_model_chat:'zhipu|glm-5.3-flash',llm_model_chat_fallback:'zhipu|glm-5.3-flash',llm_model_translate:'zhipu|glm-5.3-flash',llm_model_translate_fallback:'zhipu|glm-5.3-flash'}))db.setSetting(k,String(v));
 const send=async(j,t,abort)=>{if(abort?.())return {aborted:true};sent.push(t);return 'live-out-'+Date.now()+'-'+Math.random()};
 sc.setSendFn(send);sc.setMediaSendFn(async(j,u,c,meta,abort)=>{if(abort?.())return{ok:false,aborted:true};cards.push(c);return{ok:true}});
 for(let [n,c] of suite.entries()) {
  if(!remainingRequests(budget))break;
  active=c.id;sent=[];cards=[];receipts=[];
  const jid='990010'+String(n).padStart(6,'0')+'@s.whatsapp.net';db.touchContact(jid,'Synthetic QA','');
  db.updateContact(jid,{status:'ai',lang:c.lang||'en',slots:c.slots||{},bot_turns:0,auto_translate:0});
  let id=0;for(let h of c.history||[])db.addMessage({id:jid+'-'+(++id),jid,dir:h.dir,sender:h.dir==='in'?'customer':'ai',text:h.text,type:'text',ts:Date.now()-10000+id*10,wa_ts:Date.now()-10000+id*10});
  db.addMessage({id:jid+'-latest',jid,dir:'in',sender:'customer',text:c.inbound,type:'text',ts:Date.now(),wa_ts:Date.now()});
  const t=Date.now();let result;
  try{result=await sc.aiRespond(jid,send)}catch(e){result={error:String(e.message).slice(0,160)}}
  const after=db.getContact(jid);
  records.push({id:c.id,topic:c.topic,inbound:c.inbound,expected:c.expected,lang:c.lang||'en',out:[...sent],cards:[...cards],tasks:db.db.prepare("SELECT 1 FROM sqlite_master WHERE name='trade_tasks'").get()&&db.db.prepare("SELECT title FROM trade_tasks WHERE customer_jid=?").all(jid),slots:after.slots,alert:after.alert_kind,followup:after.ai_followup_on,next:after.ai_next_followup_at,status:after.status,needs_human:after.needs_human,hold:after.ai_followup_hold_reason,result,ms:Date.now()-t,receipts:[...receipts]});
  fs.writeFileSync(dest,JSON.stringify({root,model:'glm-5.3-flash',mode:'live model, synthetic offline delivery',n:records.length,records},null,2));
  log(JSON.stringify({done:records.length,total:suite.length,id:c.id,out:sent.length,calls:receipts.length,error:result?.error,spentUpper:budget.spentUpper}));
  if(records.slice(-3).length===3&&records.slice(-3).every(x=>x.result?.error))break;
 }
}finally {
 fs.existsSync=exists;db?.db?.close();process.chdir(oldCwd);
 if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('wsai-live-'))fs.rmSync(tmp,{recursive:true,force:true});
}
