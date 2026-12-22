// v0.7.43 云端对话真实模型自然度抽样：对待回复/高意向客户用最新知识库+规则+真实 GLM 重放，评自然度缺陷。
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const root=process.cwd();const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-cloudsample-'));
let keyLoaded=false;
try{for(const line of fs.readFileSync('H:/wsai/.env','utf8').split(/\r?\n/)){const m=line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);if(m&&['LLM_API_KEY','LLM_BASE_URL'].includes(m[1])){process.env[m[1]]=m[2].replace(/^["']|["']$/g,'');if(m[1]==='LLM_API_KEY')keyLoaded=true;}}}catch{}
Object.assign(process.env,{DATA_DIR:tmp,NODE_ENV:'test',WSAI_INDUSTRY:'bags',KB_BACKUP_DISABLE:'1'});
if(!keyLoaded){console.log('NO_KEY');process.exit(2);}
const j=JSON.parse(fs.readFileSync('H:/出海/WSAI-v0743-验收/cloud-export.json','utf8'));
const db=await import('../src/db.js'),sc=await import('../src/screen.js');
const {openAuthorization,buildDigest,suiteDigest}=await import('../scripts/eval-authorization.mjs');
const by={};for(const m of j.messages)(by[m.jid]=by[m.jid]||[]).push(m);
const pick=[];
for(const c of j.contacts){const ms=by[c.jid]||[];if(!ms.length)continue;if(ms[ms.length-1].dir==='in')pick.push(c);}
for(const c of j.contacts){if(pick.length>=12)break;const ms=by[c.jid]||[];if(ms.length&&ms[ms.length-1].dir==='out'&&(c.grade==='A'||c.grade==='B')&&!pick.includes(c))pick.push(c);}
const sample=pick.slice(0,12).map(c=>({jid:c.jid,lang:c.lang||'en',slots:c.slots||{},summary:c.summary||'',name:c.name||'',history:(by[c.jid]||[]).map(m=>({dir:m.dir,text:m.text||'',sender:m.sender,type:m.type||'text',ts:m.ts}))}));
const model='zhipu|glm-5.3-flash',runId='v0743-cloudsample-20261222';
const buildSha256=buildDigest(root);
const grant={approvedBy:'user',approvalReference:'用户2026-12-22指令：合并知识库后拉服务器对话用最新知识库与AI托管规则回放评分',runId,model,suiteSha256:suiteDigest(sample),buildSha256,maxRequests:24,expiresAt:new Date(Date.now()+2*3600e3).toISOString()};
const grantFile=path.join(tmp,'grant.json');fs.writeFileSync(grantFile,JSON.stringify(grant,null,2));
const budget=openAuthorization({file:grantFile,runId,suite:sample,model,buildSha256});budget.start();
const raw=[];const realFetch=globalThis.fetch;
globalThis.fetch=async(url,opts)=>{if(String(url).includes('/chat/completions'))budget.reserve();const res=await realFetch(url,opts);if(String(url).includes('/chat/completions')){try{const jj=await res.clone().json();raw.push(String(jj?.choices?.[0]?.message?.content||''));}catch{raw.push('');}}return res;};
let seq=0;const sent=[];const send=async(j,t,abort)=>{if(abort?.())return{aborted:true};sent.push(t);return 'o'+(++seq)};
sc.setSendFn(send);sc.setMediaSendFn(async()=>({ok:true}));
for(const[k,v]of Object.entries({ai_global:1,ai_followup_enabled:1,ai_max_followups:2,ai_followup_after_min:45,moq_style:30,moq_order:300,llm_model_chat:model}))db.setSetting(k,String(v));
const results=[];
try{
 for(const s of sample){
  const jid='s'+(++seq)+'@s.whatsapp.net';db.touchContact(jid,s.name,'');db.updateContact(jid,{status:'ai',lang:s.lang,slots:s.slots,summary:s.summary,auto_translate:0});
  let li=-1;for(let i=s.history.length-1;i>=0;i--)if(s.history[i].dir==='in'){li=i;break;}if(li<0)continue;
  for(const m of s.history.slice(0,li+1))db.addMessage({id:'m'+(++seq),jid,dir:m.dir,sender:m.sender,type:m.type,text:m.text,ts:m.ts,wa_ts:m.ts,ack:1});
  sent.length=0;raw.length=0;
  const r=await sc.aiRespond(jid,send);const out=sent.join(' ');const after=db.getContact(jid);
  const issues=[];
  if(!out)issues.push('empty');
  if(/—/.test(out))issues.push('em_dash');
  if(/^(?:Great|Sure|Thanks|Thank you|Certainly|Of course|Absolutely)[!,—\-]/i.test(out))issues.push('robotic_opener');
  const qn=(out.match(/\?/g)||[]).length;if(qn>2)issues.push('too_many_questions:'+qn);
  if(['es','ar','fr','ru'].includes(s.lang)&&out&&/^[\x00-\x7F]+$/.test(out))issues.push('lang_mismatch');
  results.push({jid:s.jid,lang:s.lang,inbound:s.history[li].text.slice(0,140),out:out.slice(0,300),raw:raw.join('\n').slice(0,300),status:after.status,issues});
  console.log((issues.length?'ISSUE':'CLEAN'),s.jid.slice(0,6),s.lang,'|',issues.join(',')||'-','|',out.replace(/\s+/g,' ').slice(0,110));
 }
 const withIssues=results.filter(x=>x.issues.length);
 const outDir='H:/出海/WSAI-v0743-验收';fs.mkdirSync(outDir,{recursive:true});
 fs.writeFileSync(path.join(outDir,'cloud-sample.json'),JSON.stringify({runId,model,usedRequests:JSON.parse(fs.readFileSync(grantFile,'utf8')).usedRequests,total:results.length,withIssues:withIssues.length,results},null,2));
 console.log(JSON.stringify({total:results.length,withIssues:withIssues.length,usedRequests:JSON.parse(fs.readFileSync(grantFile,'utf8')).usedRequests}));
}finally{db.db.close();fs.rmSync(tmp,{recursive:true,force:true});}