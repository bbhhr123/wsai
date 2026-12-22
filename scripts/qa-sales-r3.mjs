import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-multi-'));
Object.assign(process.env,{DATA_DIR:tmp,KB_BACKUP_DISABLE:'1',LLM_API_KEY:'synthetic-000000000000000000000000',LLM_BASE_URL:'https://offline.invalid/v4'});
const db=await import('../src/db.js'),sc=await import('../src/screen.js');
const {recordReceptionTask,hasReceptionTasks}=await import('../src/reception-tasks.js');
const {createTrade}=await import('../src/trade.js'),trade=createTrade(db.db,db);
let seq=0,jid,sent=[],draftSlots={},draft='Which style would you like?',draftProfile={stage:'contacted',note:'QA',deal_value:0,tags:[]},history=[],message='';
globalThis.fetch=async url=>{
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
 seed();let a=await turn('Hello! Can I get more info on this?');
 check('ad-generic',/backpack/i.test(a.out)&&!/qty|how many|zip/i.test(a.out),a.out);
 a=await turn('Any weahouse in Kenya?');check('typo-warehouse',/confirm|verified/i.test(a.out)&&!/we (have|don.t have)|ship from/i.test(a.out)&&a.c.alert_kind==='verification',a.out);
 a=await turn('Bag pics and rate\nShare with me in Kenya');
 check('pics-rate-category',/backpack/i.test(a.out)&&!/shortly|wait|pieces|postal/i.test(a.out)&&a.c.status==='ai',a.out);
 a=await turn('Backpacks');check('real-photo-page',a.out.includes('/en/c/backpacks')&&!a.c.slots.sku&&a.c.status==='ai',a.out);
 a=await turn('XINYUFEI-8622');check('style-then-qty',/how many/i.test(a.out)&&!/postal|address/i.test(a.out),a.out);
 a=await turn('500');check('price-only',a.c.alert_kind==='quote'&&a.c.status==='human'&&!a.c.ai_followup_on&&!a.c.ai_next_followup_at&&/500/.test(a.out)&&!/door|DDP/i.test(a.out),a.out);
 seed();a=await turn('Hand bags pics with rates please');check('handbags',a.out.includes('/c/womens-bags')&&/how many/i.test(a.out)&&!a.c.alert_kind,a.out);
 seed();a=await turn('Backpack photos with price, 600 pcs');check('known-qty',a.out.includes('/c/backpacks')&&!/how many|quantity/i.test(a.out)&&!a.c.alert_kind,a.out);
 a=await turn('https://orientcarry.com/en/p/xinyufei-8622-backpack');check('chosen-link',a.c.alert_kind==='quote'&&/600/.test(a.out),a.out);
 seed();a=await turn('XINYUFEI-8622 pics and rate 400 pcs');check('link-before-ack',a.out.includes('/p/xinyufei-8622-backpack')&&a.out.indexOf('/p/')<a.out.indexOf('preparing')&&a.c.alert_kind==='quote',a.out);
 seed();a=await turn('Please quote XINYUFEI-8622');a=await turn("No quote yet, just pictures");check('withdraw-show',a.out.includes('/p/')&&!a.c.alert_kind,a.out);
 a=await turn('500 pcs');check('withdraw-sticky',!a.c.alert_kind&&a.c.status==='ai'&&!/preparing|postal/i.test(a.out),a.out);
 a=await turn('Price please');check('reopen',a.c.alert_kind==='quote',a.out);
 seed();a=await turn('Pics and rate for XINYUFEI-8622');check('specific-link',a.out.includes('/p/')&&/how many/i.test(a.out),a.out);
 a=await turn('Travel bags instead');check('reset-selection',!a.c.slots.sku&&a.out.includes('/c/travel'),a.out);
 seed();a=await turn('Please quote 600 pcs XINYUFEI-8622 including shipping');check('freight-separate',!a.c.alert_kind&&/city|address|country/i.test(a.out),a.out);
 seed();a=await turn('What is the exchange rate today?');check('fx-not-price',!a.c.slots.sales?.price&&!/which style/i.test(a.out),a.out);
 seed();a=await turn('500 pcs XINYUFEI-8622, quote CIF');check('need-port',/port/i.test(a.out)&&!a.c.alert_kind,a.out);
 seed();a=await turn('Do not send catalogs. Bag pics and rate');check('no-link',!/http/i.test(a.out)&&/backpack/i.test(a.out),a.out);
 seed();a=await turn('Pics and rate for XYQA-76154');check('unknown-no-substitution',!a.out.includes('/p/')&&!a.c.slots.sku&&!a.c.alert_kind,a.out);
 seed();a=await turn('Bag pics and price');a=await turn('Stop messaging me');check('stop',!a.out&&a.c.ai_followup_hold_reason==='customer_stop',a.out);
 seed();db.updateContact(jid,{lang:'es'});a=await turn('Fotos y precios de mochilas');check('es-photos',a.out.includes('/es/c/backpacks')&&/unidades/i.test(a.out),a.out);
 seed();db.updateContact(jid,{lang:'ar'});a=await turn('صور وأسعار حقائب الظهر');check('ar-photos',a.out.includes('/ar/c/backpacks')&&/قطعة/.test(a.out),a.out);
 seed();a=await turn('Bags pics pls');check('generic-pictures',/backpack/i.test(a.out)&&!/how many|pieces|shortly/i.test(a.out),a.out);
 a=await turn('School bags');check('category-after-pictures',a.out.includes('/c/school')&&!/how many|quote/i.test(a.out),a.out);
 seed();a=await turn('Backpack pics and rate');a=await turn('500');check('number-after-category',a.c.slots.qty_num===500&&/style/i.test(a.out)&&!a.c.alert_kind,a.out);
 a=await turn('Thanks');check('no-ask-loop',!/which style|how many/.test(a.out.toLowerCase()),a.out);
 seed();a=await turn('XINYUFEI-8622 600 pcs pictures with price CIF');check('photos-missing-port',a.out.includes('/p/')&&/port/i.test(a.out)&&a.c.status==='ai'&&!a.c.alert_kind,a.out);
 seed();a=await turn('XINYUFEI-8622 600 pcs pics and price DDP Germany');check('photos-door',a.out.includes('/p/')&&/city/i.test(a.out)&&a.c.status==='ai'&&!a.c.alert_kind,a.out);
 seed();a=await turn('XINYUFEI-8622 pics and rate, only 10 pcs');check('photos-too-small',a.out.includes('/p/')&&/300/.test(a.out)&&!a.c.alert_kind,a.out);
 seed();a=await turn('XINYUFEI-8622 photos and price');a=await turn('Please hold off on the quote');a=await turn('600 pcs');check('hold-off-quote',!a.c.alert_kind&&a.c.status==='ai'&&!/preparing|shipping address/i.test(a.out),a.out);
 seed();a=await turn('Need 500 pcs. Send price and pics of backpacks');a=await turn('Travel bags');check('category-changed',a.out.includes('/c/travel')&&!/how many/i.test(a.out)&&!a.c.alert_kind,a.out);
 seed();a=await turn('XINYUFEI-8622 photos and price');a=await turn('Travel bags, 500 pcs');check('category-replaces-selection',!a.c.slots.sku&&a.out.includes('/c/travel')&&!a.c.alert_kind,a.out);
 seed();a=await turn('XINYUFEI-8622 photos and price');a=await turn('What if I need 500 pcs in the future?');check('future-not-order',!a.c.alert_kind||a.c.alert_kind==='verification',a.out);
 seed();a=await turn('I need XINYUFEI-8622. Send price');a=await turn('Could I have photos and price for 500 pcs shipped to Kenya?');check('photos-ship',a.out.includes('/p/')&&a.c.status==='ai'&&!a.c.alert_kind&&/city|address/i.test(a.out),a.out);
 seed();a=await turn('Quote 500 pcs XINYUFEI-8622 CIF');a=await turn('Blue');check('not-a-port',!a.c.alert_kind&&a.c.status==='ai'&&/port/i.test(a.out),a.out);
 seed();a=await turn('XINYUFEI-8622 pics and price');a=await turn('I only need 1 sample, maybe 500 pcs next year.');check('sample-not-bulk',a.c.alert_kind!=='quote'&&!a.c.slots.sales?.price,a.out);
 seed();a=await turn('Price for 600 pcs XINYUFEI-8622 EXW and any local warehouse?');check('warehouse-and-price',a.c.alert_kind==='quote'&&/warehouse/i.test(a.out)&&/preparing/i.test(a.out),a.out);
 for(const line of ["We don't have a warehouse there.","We have a warehouse in Nairobi.","We ship from China.","There is no local warehouse."])check('warehouse-fact-'+line,!sc.redlineCheck(line).ok,line);
 for(const [i,[change,n]] of ['Now only 100','Actually 350 instead','Make that 410','Change it to 250','Actually, 1,200 instead please','Now only 10 pcs','改成 320','Ahora solo 450','الآن فقط ٣٥٠','350 instead','Now only 5','10 pcs'].map((s,k)=>[s,[100,350,410,250,1200,10,320,450,350,350,5,10][k]]).entries()){
  seed();await turn('Backpack pics and rate');await turn('500');
  const revised=await turn(change);
  a=await turn('XINYUFEI-8622');
  const reached=n>=300?a.c.alert_kind==='quote'&&!a.c.ai_followup_on&&a.out.includes(String(n)):!a.c.alert_kind&&a.c.status==='ai'&&/300/.test(a.out);
  check('revised-'+i,revised.c.slots.qty_num===n&&a.c.slots.qty_num===n&&reached&&!/500/.test(a.out),{change,qty:a.c.slots.qty_num,first:revised.out,final:a.out});
 }
 for(const line of ['Actually 350 USD','Now only $100','Actually 90210 postal code','SKU: actually 8622','Actually 350 mm','Now only 12/25','Actually 350.50','Make it 350 kg','Actually 350 samples','Actually 350 next year','Now only 100 days','ZIP code is actually 94105','Budget is actually 350','Actually 350 instead?']){
  check('not-qty-'+line,!sc.extractQtyInfo(line,500).qty,line);
 }
 seed();await turn('Pics and price 500 backpacks');a=await turn('Now only 100');check('reduced-before-style',a.c.slots.qty_num===100&&/300/.test(a.out)&&!a.c.alert_kind,a.out);
 a=await turn('XINYUFEI-8622');check('reduced-after-style',/100 of XINYUFEI-8622 and 200/.test(a.out)&&/300/.test(a.out)&&!/500/.test(a.out)&&!a.c.alert_kind,a.out);
 seed();await turn('Pics and price 500 backpacks');a=await turn('Actually 350 instead\nXINYUFEI-8622');check('revised-with-sku',/350 pcs/.test(a.out)&&a.c.alert_kind==='quote',a.out);
 for(const [line,market] of [['Share with me in pakistan','Pakistan'],['Please send them to me in Kenya','Kenya'],["I'm from Ghana",'Ghana'],['for the UAE','UAE'],['In south africa pls','South Africa']]){
  seed();await turn('Bag pics and rate');a=await turn(line);
  check('market-'+market,a.out.includes(market)&&/backpack/i.test(a.out)&&!/shortly|http|warehouse|zip|ship|—/i.test(a.out)&&a.c.status==='ai'&&!a.c.alert_kind,a.out);
  a=await turn('Backpacks');check('market-continue-'+market,a.out.includes('/c/backpacks')&&/how many/i.test(a.out)&&!a.c.alert_kind,a.out);
  await turn('XINYUFEI-8622');a=await turn('500');check('market-complete-'+market,a.c.alert_kind==='quote'&&!a.c.ai_followup_on&&/500 pcs/.test(a.out)&&/excluding freight/.test(a.out),a.out);
 }
 seed();await turn('Pics and rate for XINYUFEI-8622');a=await turn('For Kenya');check('market-specific',/XINYUFEI-8622/.test(a.out)&&/how many/i.test(a.out)&&!a.c.alert_kind,a.out);
 seed();await turn('Bag pics and rate');a=await turn('Share with me in Pakistan, any local warehouse?');check('market-warehouse',a.c.alert_kind==='verification'&&!/Got it, for|we have/i.test(a.out),a.out);
 fs.writeFileSync('logs/sales-r3.json',JSON.stringify({checks,failed},null,2));console.log(JSON.stringify({total:checks.length,failed,details:checks.filter(x=>!x.ok)}));process.exitCode=failed.length?1:0;
}finally{db.db.close();if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('wsai-multi-'))fs.rmSync(tmp,{recursive:true,force:true})}
