// v0.7.43 四批改造冒烟回归：隔离临时库，不连 WhatsApp、不调真实模型、不发客户消息。
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const root=process.cwd(),data=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-v0743-'));
process.env.DATA_DIR=data;process.env.PORT='18899';process.env.NODE_ENV='test';process.env.WSAI_INDUSTRY='bags';process.env.LLM_API_KEY='smoke-test-key-0123456789abcdef';
fs.mkdirSync(path.join(data,'kb','industry'),{recursive:true});
process.env.WSAI_PLAYBOOK_FILE=path.join(data,'kb','sales_playbook.json');
process.env.WSAI_INDUSTRY_FILE=path.join(data,'kb','industry','bags.json');
// 写入两条复盘规则：一条正常、一条含未核准承诺（应被过滤）
fs.writeFileSync(path.join(data,'kb','sales_playbook.json'),JSON.stringify({review_rules:[{rule:'客户比价时先承认差异，再确认双方数量与材质是否一致，不要直接降价。',severity:'high',ts:1},{rule:'保证交期 7 天，免费样品随便发。',severity:'high',ts:2}]}));
fs.writeFileSync(path.join(data,'kb','industry','bags.json'),JSON.stringify({review_rules:[{rule:'书包类客户先问年龄段与承重需求，再推荐对应背负系统。',severity:'normal',ts:3}]}));
const db=await import('../src/db.js');const settings={ai_global:'1',company:'Orient Carry',site_url:'https://www.orientcarry.com',moq_style:'30',moq_order:'300',sample_policy:'Samples are available at sample cost.',wechat_rule:'WeChat ID: orientcarry888',llm_model_chat:'zhipu|glm-5.3-flash',llm_keys:JSON.stringify({zhipu:'smoke-test-key-0123456789abcdef'})};
for(const[k,v]of Object.entries(settings))db.setSetting(k,v);
const {curatedSalesContext,salesCardsFor,verifiedFaq}=await import('../src/reception-knowledge.js');
const {receptionManage}=await import('../src/reception-manage.js');
const {salesAdvice}=await import('../src/bag-discovery.js');
const {aiRespond}=await import('../src/screen.js');
const {recordReceptionTask}=await import('../src/reception-tasks.js');
const results=[];const ok=(name,fn)=>{try{fn();results.push([name,'PASS'])}catch(e){results.push([name,'FAIL '+e.message])}};
// 模型桩：返回空草稿，让确定性规则链路独立可测（不触网）。
globalThis.fetch=async()=>({ok:true,status:200,json:async()=>({choices:[{message:{content:'{"replies":[]}'}}]}),text:async()=>'{"choices":[{"message":{"content":"{\\"replies\\":[]}"}}]}'});
// 批次1
ok('B1 复盘规则按相关性接入',()=>{const c=curatedSalesContext('客户比价 数量 材质 运费 是否一致 woven label','new');assert.match(c,/复盘补充规则/);assert.match(c,/先承认差异/);assert.doesNotMatch(c,/保证交期/);});
ok('B1 followup 不注入复盘规则',()=>{const c=curatedSalesContext('客户比价 quantity',{},'followup');assert.doesNotMatch(c,/复盘补充规则/);});
ok('B1 后台可见复盘条数',()=>{const m=receptionManage(salesCardsFor('bags'),verifiedFaq('MOQ sample price deliver payment logo factory catalog',true));assert.equal(m.review.general,2);assert.equal(m.review.industry,1);assert.equal(m.review.active,true);assert.ok(m.pendingTotal>=700);});
// 批次2 多语种
const sel={sku:'XINYUFEI-8622',url:'https://www.orientcarry.com/en/p/xinyufei-8622'};
const minimum={style:30,order:300};const links={category:s=>'https://www.orientcarry.com/en/c/'+s};
for(const lang of ['es','ar','fr','ru']){
 ok('B2 '+lang+' 比价不承诺',()=>{const a=salesAdvice({text:{es:'Su precio es más caro que otro proveedor',ar:'سعرهم أعلى من منافس',fr:'Leur prix est plus cher qu’un concurrent',ru:'Их цена дороже, чем у конкурента'}[lang],lang,compares:false,selected:sel,minimum,info:{},links,preferences:{}});assert.ok(a&&a.t);assert.doesNotMatch(a.t,/garant|保证|guarantee/i);});
 ok('B2 '+lang+' 大雨防水转核实',()=>{const a=salesAdvice({text:{es:'¿Es impermeable bajo lluvia intensa?',ar:'هل هو مقاوم للماء تحت مطر غزير؟',fr:'Est-il imperméable sous une pluie forte ?',ru:'Он водонепроницаем при сильном дожде?'}[lang],lang,compares:false,selected:sel,minimum,info:{},links,preferences:{}});assert.ok(a&&a.verify===true);});
 ok('B2 '+lang+' 样品抵扣转核实',()=>{const a=salesAdvice({text:{es:'¿La tarifa de muestra se puede descontar del pedido?',ar:'هل يمكن خصم رسوم العينة من الطلب؟',fr:'Les frais d’échantillon peuvent être déduits de la commande ?',ru:'Можно ли зачесть стоимость образца в заказ?'}[lang],lang,compares:false,selected:sel,minimum,info:{},links,preferences:{}});assert.ok(a&&a.verify===true);});
 ok('B2 '+lang+' 混款试单达标',()=>{const a=salesAdvice({text:{es:'Primer pedido, 5 modelos mezclados',ar:'طلب أول، 5 موديلات خلط',fr:'Première commande, 5 modèles mélangés',ru:'Первый заказ, 5 моделей микс'}[lang],lang,compares:false,selected:null,minimum,info:{styles:5,perStyle:60,qty:300},links,preferences:{}});assert.ok(a&&a.t);});
}
ok('B2 英文织唛行为不变',()=>{const a=salesAdvice({text:'Your price is higher; their woven label is included',lang:'en',compares:true,selected:sel,minimum,info:{},links,preferences:{}});assert.match(a.t,/woven label makes a difference/);});
// 批次3 队列过滤
ok('B3 候选排除人工/开放任务/末条来信',()=>{
 const now=Date.now();const old=now-3*3600e3;
 const mk=(jid,extra={})=>{db.touchContact(jid,jid,'');db.updateContact(jid,{status:'ai',last_ts:old,...extra});};
 // a: 正常可跟进（末条出站）
 mk('a@s');db.addMessage({id:'a1',jid:'a@s',dir:'out',sender:'ai',type:'text',text:'hi',ts:old,wa_ts:old,ack:1});
 // b: needs_human
 mk('b@s',{needs_human:1});db.addMessage({id:'b1',jid:'b@s',dir:'out',sender:'ai',type:'text',text:'hi',ts:old,wa_ts:old,ack:1});
 // c: 末条来信（待回复）
 mk('c@s');db.addMessage({id:'c1',jid:'c@s',dir:'in',sender:'cust',type:'text',text:'hello',ts:old,wa_ts:old});
 // d: 有开放接待任务
 mk('d@s');db.addMessage({id:'d1',jid:'d@s',dir:'out',sender:'ai',type:'text',text:'hi',ts:old,wa_ts:old,ack:1});recordReceptionTask(db,{jid:'d@s',messageId:'d1',kind:'verification',title:'t',note:'n'});
 const rows=db.listAiFollowupCandidates(now,30,3,45*60e3).map(r=>r.jid);
 assert.ok(rows.includes('a@s'));assert.ok(!rows.includes('b@s'));assert.ok(!rows.includes('c@s'));assert.ok(!rows.includes('d@s'));
});
// 批次4 缺规格转人工（fetch 桩返回空草稿，走确定性缺重量分支）
globalThis.fetch=async()=>({ok:true,status:200,json:async()=>({choices:[{message:{content:'{"replies":[]}'}}]}),text:async()=>'{"choices":[{"message":{"content":"{\\"replies\\":[]}"}}]}'});
const sent=[];const sendFn=async(jid,t)=>{sent.push(t);return 'stub-'+sent.length};
const run=async(jid,text,slots={})=>{db.touchContact(jid,'Test','');db.updateContact(jid,{status:'ai',lang:'en',slots});const id='in-'+jid;db.addMessage({id,jid,dir:'in',sender:'cust',type:'text',text,ts:Date.now(),wa_ts:Date.now()});return aiRespond(jid,sendFn,sendFn)};
const w=await run('w@s','What is the weight of XINYUFEI-1179?');
ok('B4 缺重量→转人工+任务+提醒',()=>{assert.equal(db.getContact('w@s').status,'human');const tasks=db.db.prepare("SELECT * FROM trade_tasks WHERE customer_jid='w@s' AND status='open'").all();assert.ok(tasks.length>=1);const alerts=db.db.prepare("SELECT * FROM reception_alerts WHERE customer_jid='w@s'").all();assert.ok(alerts.length>=1);assert.ok(sent.some(t=>/team check|weight/i.test(t)));});
const s=await run('s@s','What are the dimensions of XINYUFEI-1179?',{sku:'XINYUFEI-1179'});
console.log('DBG',JSON.stringify({w,s,sent}));
ok('B4 缺尺寸→转人工+任务',()=>{assert.equal(db.getContact('s@s').status,'human');const tasks=db.db.prepare("SELECT * FROM trade_tasks WHERE customer_jid='s@s' AND status='open'").all();assert.ok(tasks.length>=1);});
console.log(JSON.stringify(results,null,2));
const failed=results.filter(r=>r[1]!=='PASS');
console.log('TOTAL',results.length,'FAIL',failed.length);
process.exit(failed.length?1:0);