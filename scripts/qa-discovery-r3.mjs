import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-multi-'));
Object.assign(process.env,{MAX_OUT_PER_DAY:'1800',DATA_DIR:tmp,KB_BACKUP_DISABLE:'1',LLM_API_KEY:'synthetic-000000000000000000000000',LLM_BASE_URL:'https://offline.invalid/v4'});
const db=await import('../src/db.js'),sc=await import('../src/screen.js');
const {recordReceptionTask,hasReceptionTasks}=await import('../src/reception-tasks.js');
const {createTrade}=await import('../src/trade.js'),trade=createTrade(db.db,db);
let seq=0,jid,sent=[],draftSlots={},draft='Which style would you like?',draftProfile={stage:'contacted',note:'QA',deal_value:0,tags:[]},history=[],message='';
let prompt;globalThis.fetch=async (url,opts)=>{prompt=JSON.parse(opts.body).messages;
 if(!String(url).includes('/chat/completions'))throw Error('No network');
 return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({replies:[{t:draft,zh:''}],lang:'en',slots:draftSlots,action:'continue',summary:'QA',profile:draftProfile,wait_for_customer:false,next_followup_minutes:0})}}]}));
};
const checks=[],failed=[];
const check=(id,ok,details)=>{checks.push({id,ok:!!ok,details});if(!ok)failed.push(id)};
const send=async(j,t,abort)=>{if(abort?.())return{aborted:true};sent.push(t);return 'o'+(++seq)};
sc.setSendFn(send);sc.setMediaSendFn(async()=>({ok:true}));
const seed=()=>{history=[];jid='990041'+String(++seq).padStart(6,'0')+'@s.whatsapp.net';db.touchContact(jid,'Synthetic','');db.updateContact(jid,{status:'ai',slots:{},lang:'en',auto_translate:0})};
const turn=async text=>{
 sent=[];message='i'+(++seq);db.addMessage({id:message,jid,dir:'in',sender:'customer',type:'text',text,ts:Date.now(),wa_ts:Date.now()});
 const r=await sc.aiRespond(jid,send);history.push({inbound:text,out:sent.slice()});return {c:db.getContact(jid),r,out:sent.join(' ')};
};
try{
 for(const [k,v]of Object.entries({ai_global:1,ai_followup_enabled:1,ai_max_followups:1,ai_followup_after_min:60,moq_style:30,moq_order:300,llm_model_chat:'zhipu|glm-5.3-flash'}))db.setSetting(k,String(v));

 draft="Thanks — let me check this for you and I'll get back to you shortly.";
 const clean=a=>!a.c.alert_kind&&a.c.status==='ai'&&a.out&&!/shortly|let me check|—|get back|wait|zip(?: code)?(?!-pocket)|quantity|cases\b/i.test(a.out);
 for(const brand of ['I want create my brand','I want to start my own brand','I want a private label','Can I build my brand with you?']){
 for(const range of ['What kind of products you have','What products do you sell?','What do you make?','which products','what bags do u have?','show me your range','What is your product range?','What types of products do you have?']){
  seed();let a=await turn('Hello! Can I get more info on this?');check('open-'+seq,clean(a)&&/backpack/i.test(a.out),a.out);
  a=await turn(brand);check('brand-'+seq,clean(a)&&/signature|first collection/i.test(a.out),a.out);
  a=await turn(range);check('range-'+seq,clean(a)&&/backpack/i.test(a.out)&&/crossbody/i.test(a.out)&&/\/products/i.test(a.out)&&/your brand/i.test(a.out),a.out);
  a=await turn('Backpacks');check('advice-'+seq,clean(a)&&/\/c\/backpacks/.test(a.out)&&/front panel/i.test(a.out),a.out);
  a=await turn('Send me pics and rate');check('price-'+seq,/how many/i.test(a.out)&&a.out.includes('/c/backpacks')&&!a.c.alert_kind,a.out);
  a=await turn('XINYUFEI-8622 500 pieces');check('deal-'+seq,a.c.alert_kind==='quote'&&!a.c.ai_followup_on&&/preparing your quote/.test(a.out)&&!/—/.test(a.out),a.out);
 }}
 for(const [customer,slug] of [['college students','backpacks'],['office workers','laptop'],['girls','crossbody'],['the gym','travel'],['kids','kids']]){
 seed();await turn('I want to start my own brand');let a=await turn('For '+customer);check('channel-'+slug,clean(a)&&a.out.includes('/c/'+slug),a.out);
 }
 seed();await turn('I want create my brand');
 for(let i=0;i<140;i++)db.addMessage({id:'mock'+(++seq),jid,dir:i%2?'out':'in',sender:i%2?'ai':'customer',type:'text',text:i%2?'OK':'Thank you',ts:Date.now()});
 let a=await turn('What kind of products you have');check('early-brand',clean(a)&&a.out.includes('your brand')&&prompt.at(-1).content.includes('create my brand')&&prompt.at(-1).content.length<6100,a.out);
 check('knowledge-in-prompt',prompt[0].content.includes('[bags:range]')&&prompt[0].content.includes('[bags:launch]'),a.out);
 a=await turn('New order: what do you sell?');check('clear',!a.out.includes('your brand')&&!prompt.at(-1).content.includes('my brand'),a.out);
 seed();await turn('Do not send any more catalogs');a=await turn('What do you make?');check('refusal',!a.out.includes('http'),a.out);
 seed();draft='Sure — A light tote could work.';a=await turn('I am planning something light');check('no-dash',!a.out.includes('—'),a.out);
 fs.writeFileSync('logs/qa-discovery-r3.json',JSON.stringify({checks,failed},null,2));console.log(JSON.stringify({total:checks.length,failed,details:checks.filter(x=>!x.ok).slice(0,5)}));process.exitCode=failed.length?1:0;
}finally{db.db.close();if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('wsai-multi-'))fs.rmSync(tmp,{recursive:true,force:true})}
