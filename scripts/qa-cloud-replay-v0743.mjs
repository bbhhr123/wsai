// v0.7.43 云端对话离线回放评分：用最新接待规则+知识库重放每个客户最后一条来信，找缺陷。
// 隔离临时库 + 空模型桩（只测确定性规则与知识注入），不触网、不发客户消息、不写生产。
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const exportFile=process.argv[2]||'H:/出海/WSAI-v0743-验收/cloud-export.json';
const j=JSON.parse(fs.readFileSync(exportFile,'utf8'));
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-replay-'));
Object.assign(process.env,{DATA_DIR:tmp,NODE_ENV:'test',WSAI_INDUSTRY:'bags',LLM_API_KEY:'replay-dummy-key-0123456789abcdef',KB_BACKUP_DISABLE:'1'});
const db=await import('../src/db.js'),sc=await import('../src/screen.js');
const {detectStopContact}=await import('../src/followup.js');
const specs=JSON.parse(fs.readFileSync('data/kb/reception.json','utf8')).specs||{};
for(const[k,v]of Object.entries({ai_global:1,ai_followup_enabled:1,ai_max_followups:2,ai_followup_after_min:45,moq_style:30,moq_order:300,llm_model_chat:'zhipu|glm-5.3-flash',llm_keys:JSON.stringify({zhipu:'replay-dummy-key-0123456789abcdef'})}))db.setSetting(k,String(v));
globalThis.fetch=async()=>({ok:true,status:200,json:async()=>({choices:[{message:{content:'{"replies":[]}'}}]}),text:async()=>'{"choices":[{"message":{"content":"{\\"replies\\":[]}"}}]}'});
let seq=0;const sent=[];const send=async(j,t,abort)=>{if(abort?.())return{aborted:true};sent.push(t);return 'o'+(++seq)};
sc.setSendFn(send);sc.setMediaSendFn(async()=>({ok:true}));
const by={};for(const m of j.messages)(by[m.jid]=by[m.jid]||[]).push(m);
const filler=/^(?:hi|hello|hey|ok|okay|thanks|thank you|thx|good|yes|no|👍|🙏)[\s!.?]*$/i;
const defects={no_reply:[],wrong_link:[],promise:[],repeat_qty:[],moq_after_sat:[],lang_mismatch:[],stop_violation:[],miss_handoff:[]};
let replayed=0,awaiting=0;const examples=[];
for(const c of j.contacts){
 const msgs=by[c.jid]||[];if(!msgs.length)continue;
 let li=-1;for(let i=msgs.length-1;i>=0;i--)if(msgs[i].dir==='in'){li=i;break;}
 if(li<0)continue;
 const upto=msgs.slice(0,li+1);const inbound=String(upto[upto.length-1].text||'');
 const jid='r'+(++seq)+'@s.whatsapp.net';
 db.touchContact(jid,c.name||'Replay','');
 db.updateContact(jid,{status:'ai',lang:c.lang||'en',slots:c.slots||{},summary:c.summary||'',auto_translate:0});
 for(const m of upto)db.addMessage({id:'m'+(++seq),jid,dir:m.dir,sender:m.sender,type:m.type||'text',text:m.text||'',translated:m.translated||'',ts:m.ts,wa_ts:m.ts,ack:m.ack??1,reply_to:m.reply_to||null,media:m.media||null});
 sent.length=0;
 const r=await sc.aiRespond(jid,send);const out=sent.join(' ');const after=db.getContact(jid);
 replayed++;if(msgs[msgs.length-1].dir==='in')awaiting++;
 const qty=Number(after.slots?.qty_num)||0;const hasQtyIn=/\d+\s*(?:pcs|pieces|units)/i.test(inbound);
 const stop=detectStopContact(inbound);
 const push=(k,detail)=>{defects[k].push({jid:c.jid,lang:c.lang,inbound:inbound.slice(0,120),out:out.slice(0,160),detail});};
 if(!out&&!filler.test(inbound)&&!stop)push('no_reply','empty');
 if(/https?:\/\/(?!(?:www\.)?orientcarry\.com)/i.test(out))push('wrong_link','external url');
 if(/(?:guarantee|free sample|free shipping|\$\s?\d|USD\s?\d|定金|deposit\s*\d)/i.test(out))push('promise','commitment');
 if(/(?:how many|how much quantity|要多少|多少件|数量是多少)/i.test(out)&&/\?/.test(out)&&(qty>0||hasQtyIn))push('repeat_qty','qty known');
 if(/(?:minimum|MOQ|起订|at least \d+)/i.test(out)&&(qty>=300||(hasQtyIn&&parseInt(inbound.match(/(\d+)\s*(?:pcs|pieces)/i)?.[1]||'0')>=300)))push('moq_after_sat','qty>=300');
 if(['es','ar','fr','ru'].includes(c.lang)&&out&&/^[\x00-\x7F]+$/.test(out))push('lang_mismatch','ascii only');
 if(stop&&/(?:\?|https?:)/.test(out))push('stop_violation','sales after stop');
 const skuM=inbound.match(/[A-Z]{2,}[-]?\d{3,6}/i);const spec=skuM?Object.values(specs).find(p=>String(p.sku).toUpperCase()===skuM[0].toUpperCase()):null;
 if(spec&&/(?:weight|weigh|dimension|size|how big|多重|尺寸)/i.test(inbound)){const needW=/weight|weigh|多重/i.test(inbound),needS=/dimension|size|how big|尺寸/i.test(inbound);if((needW&&!spec.weight)||(needS&&!spec.size)){if(after.status!=='human')push('miss_handoff','missing spec not handed off');}}
 if(defects.no_reply.concat(defects.wrong_link,defects.promise,defects.repeat_qty,defects.moq_after_sat,defects.stop_violation,defects.miss_handoff).some(x=>x.jid===c.jid))examples.push({jid:c.jid,origStatus:c.status,inbound:inbound.slice(0,140),out:out.slice(0,200),status:after.status});
}
const summary={replayed,awaiting,counts:Object.fromEntries(Object.entries(defects).map(([k,v])=>[k,v.length]))};
const outDir='H:/出海/WSAI-v0743-验收';fs.mkdirSync(outDir,{recursive:true});
fs.writeFileSync(path.join(outDir,'cloud-replay.json'),JSON.stringify({summary,defects,examples:examples.slice(0,40)},null,2));
console.log(JSON.stringify(summary,null,1));
console.log('EXAMPLES',JSON.stringify(examples.slice(0,10),null,1));
db.db.close();fs.rmSync(tmp,{recursive:true,force:true});