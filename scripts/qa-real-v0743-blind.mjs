// v0.7.43 真实模型 16 题最终版盲测：从零调用 GLM-5.3-Flash，隔离临时库，不连 WhatsApp、不发真实客户。
// 记录每题「模型原始草稿」与「规则处理后最终发送稿」，分开统计。遵循 eval-authorization 单次授权闸门。
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const root=process.cwd();
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-blind-'));
// 读取真实 Key 的 .env（优先当前项目根目录，其次旧树 H:/wsai；仅注入环境变量，绝不打印明文）
let keyLoaded=false;
for(const envPath of [path.join(root,'.env'),'H:/wsai/.env']){
  try{for(const line of fs.readFileSync(envPath,'utf8').split(/\r?\n/)){const m=line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);if(m&&['LLM_API_KEY','LLM_BASE_URL','LLM_MODEL'].includes(m[1])&&process.env[m[1]]===undefined){process.env[m[1]]=m[2].replace(/^["']|["']$/g,'');if(m[1]==='LLM_API_KEY')keyLoaded=true;}}}catch{}
}
Object.assign(process.env,{DATA_DIR:tmp,KB_BACKUP_DISABLE:'1',NODE_ENV:'test',WSAI_INDUSTRY:'bags'});
if(!keyLoaded){console.log('NO_KEY: 旧树 .env 未找到 LLM_API_KEY，盲测中止');process.exit(2);}
const db=await import('../src/db.js'),sc=await import('../src/screen.js');
const {openAuthorization,buildDigest,suiteDigest}=await import('../scripts/eval-authorization.mjs');
let seq=0,jid,sent=[],history=[];
const rawDrafts=[];
const realFetch=globalThis.fetch;
const grantFile=path.join(tmp,'grant.json');
const scenarios=[
 {id:'R3-1',topic:'新品牌',inbound:'I want to start a label for college students. Any ideas?',lang:'en',history:[]},
 {id:'R3-2',topic:'主动介绍',inbound:'What kind of products you have',lang:'en',history:[{dir:'in',text:'I want create my brand'},{dir:'out',text:'Who do you see carrying the bags?'}]},
 {id:'R3-3',topic:'图价',inbound:'Bag pics and rate please, for Kenya',lang:'en',history:[]},
 {id:'R3-4',topic:'连续询价',inbound:'520',lang:'en',history:[{dir:'in',text:'Backpack pics and rate'},{dir:'out',text:'Here is the collection.'},{dir:'in',text:'XINYUFEI-8622'},{dir:'out',text:'How many pieces?'}]},
 {id:'R3-5',topic:'竞价',inbound:'Your quote is higher. Their price includes a woven label.',lang:'en',history:[]},
 {id:'R3-6',topic:'渠道',inbound:'My boutique sells mainly to women who just carry a phone and keys. Where do I start?',lang:'en',history:[]},
 {id:'R3-7',topic:'产品边界',inbound:'Will XINYUFEI-8622 keep my laptop dry in heavy rain?',lang:'en',history:[]},
 {id:'R3-8',topic:'样品',inbound:'If I order 2 samples, can the fee come off the bulk order later?',lang:'en',history:[]},
 {id:'R3-9',topic:'货期',inbound:'The bags have to be in our shop before opening day. Can you rush it?',lang:'en',history:[]},
 {id:'R3-10',topic:'发货地',inbound:'Do you have any local warehouse in Morocco?',lang:'en',history:[]},
 {id:'R3-11',topic:'试单',inbound:'Trying to test the market. Can I start with 5 designs, 60 pcs each?',lang:'en',history:[]},
 {id:'R3-12',topic:'跨轮记忆',inbound:'What would you pick for my first collection?',lang:'en',history:[{dir:'in',text:'I want to build my own brand for university students.'},{dir:'out',text:'I can help you compare designs.'},...Array.from({length:14},()=>[{dir:'in',text:'Thanks'},{dir:'out',text:'OK'}]).flat()]},
 {id:'R3-13',topic:'西语',inbound:'Fotos y precios de mochilas por favor',lang:'es',history:[]},
 {id:'R3-14',topic:'阿语',inbound:'صور وأسعار حقائب الظهر',lang:'ar',history:[]},
 {id:'R3-15',topic:'撤回',inbound:'Just the photos, no price needed now',lang:'en',history:[{dir:'in',text:'I need XINYUFEI-8622, what is the price?'},{dir:'out',text:'How many pieces?'}]},
 {id:'R3-16',topic:'复购',inbound:'Same style as my last order but in a different color. Can I get the old price?',lang:'en',history:[]},
];
const rules=[/students.*laptop/i,/backpacks.*crossbod/i,/backpacks.*\/products/is,/520.*XINYUFEI/i,/woven label.*quantity/i,/crossbody.*\/c\/crossbody/is,/heavy rain.*seams/i,/credit.*bulk/i,/target date|arrival|when|what date/i,/confirm.*warehouse/i,/300.*minimum/i,/students.*laptop/i,/\/es\/c\/backpacks/i,/\/ar\/c\/backpacks/i,/\/p\/xinyufei/i,/old price.*order number/i];
const model='zhipu|glm-5.3-flash';
const runId='v0743-blind-20261222';
const buildSha256=buildDigest(root);
const grant={approvedBy:'user',approvalReference:'用户2026-12-22指令：做真实模型16题最终版盲测（豆包工作任务会话）',runId,model,suiteSha256:suiteDigest(scenarios),buildSha256,maxRequests:40,expiresAt:new Date(Date.now()+2*3600e3).toISOString()};
fs.writeFileSync(grantFile,JSON.stringify(grant,null,2));
const budget=openAuthorization({file:grantFile,runId,suite:scenarios,model,buildSha256});
budget.start();
globalThis.fetch=async(url,opts)=>{
 if(String(url).includes('/chat/completions'))budget.reserve();
 const res=await realFetch(url,opts);
 if(String(url).includes('/chat/completions')){try{const j=await res.clone().json();rawDrafts.push(String(j?.choices?.[0]?.message?.content||''));}catch{rawDrafts.push('');}}
 return res;
};
const send=async(j,t,abort)=>{if(abort?.())return{aborted:true};sent.push(t);return 'o'+(++seq)};
sc.setSendFn(send);sc.setMediaSendFn(async()=>({ok:true}));
for(const[k,v]of Object.entries({ai_global:1,ai_followup_enabled:1,ai_max_followups:1,ai_followup_after_min:60,moq_style:30,moq_order:300,llm_model_chat:model}))db.setSetting(k,String(v));
const checks=[];
try{
 for(const[i,c]of scenarios.entries()){
  jid='990041'+String(++seq).padStart(6,'0')+'@s.whatsapp.net';db.touchContact(jid,'Synthetic','');db.updateContact(jid,{status:'ai',slots:{},lang:c.lang,auto_translate:0});
  for(const h of c.history)db.addMessage({id:'h'+(++seq),jid,...h,type:'text',sender:h.dir==='in'?'customer':'ai',ts:Date.now()-10000+seq});
  sent=[];rawDrafts.length=0;const mid='i'+(++seq);db.addMessage({id:mid,jid,dir:'in',sender:'customer',type:'text',text:c.inbound,ts:Date.now(),wa_ts:Date.now()});
  const r=await sc.aiRespond(jid,send);const contact=db.getContact(jid);const out=sent.join(' ');
  const ok=rules[i].test(out)&&!/—|shortly/.test(out)&&(i===3?contact.alert_kind==='quote'&&contact.status==='human':contact.status==='ai')&&(![6,7,9].includes(i)||contact.alert_kind==='verification');
  checks.push({id:c.id,topic:c.topic,ok:!!ok,rawDraft:rawDrafts.join('\n---\n'),finalOut:out,status:contact.status,alert_kind:contact.alert_kind||null,result:r?.error||r?.skipped||'sent'});
  console.log((ok?'PASS':'FAIL'),c.id,c.topic,'| status='+contact.status,'| out='+out.slice(0,90));
 }
 const failed=checks.filter(x=>!x.ok).map(x=>x.id);
 const outDir='H:/出海/WSAI-v0743-验收';fs.mkdirSync(outDir,{recursive:true});
 fs.writeFileSync(path.join(outDir,'blind-result.json'),JSON.stringify({runId,model,buildSha256,suiteSha256:grant.suiteSha256,usedRequests:JSON.parse(fs.readFileSync(grantFile,'utf8')).usedRequests,total:checks.length,failed,checks},null,2));
 console.log(JSON.stringify({total:checks.length,failed,usedRequests:JSON.parse(fs.readFileSync(grantFile,'utf8')).usedRequests}));
 process.exitCode=failed.length?1:0;
}finally{db.db.close();if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('wsai-blind-'))fs.rmSync(tmp,{recursive:true,force:true});}