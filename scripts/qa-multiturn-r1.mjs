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
 seed();draftSlots={product:'backpacks',qty_num:500};await turn('I need 500 backpacks');
 let a=await turn('Actually 300 instead of 500.');check('quantity-correction',a.c.slots.qty_num===300,a.c.slots);
 a=await turn('No logo');check('no-stale-quantity',a.c.slots.qty_num===300&&a.c.slots.custom===false,a.c.slots);
 draftSlots={product:'XINYUFEI-8622',qty_num:500,custom:true,address:'London 12345',zip:'12345'};
 a=await turn('New order: 600 tote bags');check('new-order-reset',a.c.slots.qty_num===600&&!a.c.slots.sku&&!a.c.slots.address&&a.c.slots.custom===null,a.c.slots);
 seed();draftSlots={};await turn('I am looking at XINYUFEI-8622.');a=await turn('What is the size and weight?');
 check('selected-style-followup',a.out.includes('28×36×12')&&a.out.includes('0.23'),a.out);
 seed();draftSlots={};await turn('Please quote 300, 500 and 1000 pcs separately');a=await turn('No logo');
 check('tiers-preserved',JSON.stringify(a.c.slots.qty_tiers)==='[300,500,1000]'&&a.c.slots.qty_num===0,a.c.slots);
 seed();draftSlots={qty_num:600};await turn('I only need 2 samples now, maybe 600 next year.');a=await turn('With our logo, please.');
 check('sample-not-order',a.c.slots.qty_num===0&&a.c.slots.sample_qty===2&&a.c.slots.forecast_qty===600,a.c.slots);
 seed();await turn('Not interested in that colour. What is your MOQ?');a=await turn('Please stop messaging me.');
 const n=trade.list().tasks.length;a=await turn('Thanks');
 check('stop-latched',!a.out&&a.c.status==='human'&&a.c.ai_followup_hold_reason==='customer_stop'&&trade.list().tasks.length===n,a);
 seed();a=await turn('Do you have BSCI certification?');
 let tasks=trade.list().tasks.filter(t=>t.customer_jid===jid);check('verification-visible',tasks.length===1&&tasks[0].note.includes('BSCI'),tasks);
 check('verification-pending',hasReceptionTasks(db,jid));
 const id=tasks[0].id;trade.taskDone(id);check('verification-completable',!hasReceptionTasks(db,jid));
 recordReceptionTask(db,{jid,messageId:message,kind:'verification',title:'Repeated',note:'Repeated'});
 check('completed-not-reopened',!hasReceptionTasks(db,jid));
 seed();draftSlots={};draft='Please wait for pricing.';
 a=await turn('Quote 300 or 500 pcs EXW for XINYUFEI-309.');
 check('quote-tiers-without-commitment',a.c.slots.qty_num===0&&a.c.slots.qty_tiers.join(',')==='300,500'&&a.c.status==='human'&&a.out.includes('300')&&a.out.includes('500'),a);
 seed();draft='Which style would you like?';a=await turn('Can I see your handbags collection?');
 check('handbag-collection',a.out.includes('/c/womens-bags'),a.out);
 seed();db.updateContact(jid,{lang:'ar'});a=await turn('مرحبا، هل لديكم كتالوج للحقائب؟');
 check('arabic-catalog',a.out.includes('/ar/products'),a.out);
 seed();a=await turn('Please quote XINYUFEI-8622, 600 pcs EXW and tell me the weight.');
 check('mixed-quote-facts',a.out.includes('0.23')&&a.c.status==='human',a);
 seed();draft='Which style?';a=await turn('For my shop I need 5 styles with 30 pieces each.');
 check('small-mix',a.out.includes('150')&&a.out.includes('300'),a.out);
 seed();a=await turn('What is the weight of XINYUFEI-309?');const nBefore=trade.list().tasks.length;
 await turn('Thanks for the help.');
 check('no-repeat-task',trade.list().tasks.length===nBefore);

 seed();draftSlots={};draft='The FOB definition is ...';
 a=await turn('What is the FOB price for XINYUFEI-8622, 600 pcs?');
 check('fob-price-not-definition',!a.out.includes('FOB means')&&a.out.toLowerCase().includes('port')&&a.c.status==='ai',a);
 a=await turn('Ningbo');check('fob-port-followup',a.c.status==='human',a);
 seed();a=await turn('Please send the catalogue and tell me your MOQ.');
 check('catalog-and-moq',a.out.includes('/en/products')&&a.out.includes('300'),a);
 seed();draft='Here’s our catalog https://orientcarry.com/en/products';a=await turn('Stop sending catalogs, just tell me your MOQ.');
 check('no-catalog-moq',!a.out.includes('http')&&a.out.includes('300')&&a.c.status==='ai',a);
 a=await turn('What about backpacks?');check('no-catalog-later',!a.out.includes('http')&&a.c.slots.communication_preferences.catalog===false,a);
 a=await turn('Please send the catalog again.');check('resume-catalog',a.out.includes('http')&&a.c.slots.communication_preferences.catalog===true,a);
 const prefs=sc.communicationPreferences([{dir:'in',text:"Don't send photos, please send the catalogue."}]);
 check('scoped-preferences',prefs.images===false&&prefs.catalog===true,prefs);
 seed();draft='Which style?';await turn('No more photos please, I want 600 backpacks.');
 a=await turn('Show me the cheapest options.');
 check('preferences-persist',a.c.slots.communication_preferences.images===false,a.c.slots);
 a=await turn('Please send photos again.');
 check('preferences-revocable',a.c.slots.communication_preferences.images===true,a.c.slots);
 for(const [id,contact,parsed,text,expected]of [
 ['ar-incoming','en','en','مرحبا، هل لديكم كتالوج للحقائب؟','ar'],
 ['es-incoming','en','en','Hola, necesito mochilas','es'],
 ['en-switch','ar','ar','Please reply in English','en'],
 ['fa-preserved','fa','en','سلام قیمت چقدر است','fa'],
 ['ur-preserved','ur','en','مجھے بیگ چاہیے','ur'],
 ['en-current','es','es','I need 600 bags','en']
 ])check(id,sc.customerOutLang({lang:contact},parsed,[{dir:'in',text}])===expected);
 seed();draft='Thanks';a=await turn('Unknown model ZXQ-0000, I need 600 pcs EXW.');
 check('unknown-style-no-handoff',a.c.status==='ai'&&!a.c.slots.sku&&!a.out.includes('shared your'),a);
 seed();a=await turn('Do you have BSCI certificates?');
 const bt=trade.list().tasks.find(t=>t.customer_jid===jid);db.updateContact(jid,{status:'human',ai_followup_hold:1,ai_followup_hold_reason:'customer_stop'});
 trade.taskDone(bt.id);
 check('task-complete-preserves-stop',db.getContact(jid).ai_followup_hold_reason==='customer_stop'&&db.getContact(jid).status==='human');

 for(const [text,expected]of [
 ['10 styles, 30 each.',300],['Cotiza 500 XINYUFEI-309 EXW, por favor.',500],
 ['If I order 2000, can you do better?',2000],['You keep asking the same thing. I already said 500.',500],
 ['300',0]
 ])check('quantity-'+text,sc.extractQtyInfo(text,text==='300'?500:0).qty===expected,sc.extractQtyInfo(text,text==='300'?500:0));
 for(const text of ['What is included in CIF?','Explain EXW','What costs are included in CIF?'])check('definition-'+text,sc.isInformationRequest(text));
 seed();draft='Which city and country?';a=await turn('XINYUFEI-309, 600 pieces, DDP Berlin 10115.');
 check('known-city-zip-no-repeat',a.c.status==='human'&&!a.out.includes('city')&&!a.out.includes('postal'),a);
 seed();draft='What style?';a=await turn('Cotiza 500 XINYUFEI-309 EXW, por favor.');
 check('spanish-implicit-quote',a.c.status==='human'&&a.c.slots.qty_num===500,a);
 seed();draft='What style?';a=await turn('I will arrange collection from your factory. 500 pcs XINYUFEI-309.');
 check('collection-exw',a.c.status==='human'&&!a.out.includes('our factory'),a);

 const quoteWithNumber=(ask,num)=>sc.buildQuoteState([{dir:'in',text:'XINYUFEI-309, 600 pcs'},{dir:'out',text:ask},{dir:'in',text:num}],{qty_num:600},[],'');
 check('numeric-after-zip',quoteWithNumber('What is your postal code?','10115').qty===600);
 check('numeric-after-quantity',quoteWithNumber('How many pieces?','300').qty===300);
 check('numeric-after-sku',quoteWithNumber('What is the model number?','8622').qty===600);
 for(const [lang,text]of [['es','Quiero 2 muestras de XINYUFEI-8622.'],['ar','أريد 2 عينات من XINYUFEI-8622.']]){
  seed();draftSlots={};db.updateContact(jid,{lang});a=await turn(text);
  check('sample-selected-'+lang,a.c.slots.sample_qty===2&&a.c.needs_human===1&&/de pago|مدفوعة/i.test(a.out)&&!/¿De qué modelo|ما الموديل|What style/i.test(a.out),a);
 }
 seed();draftSlots={address:'99 Invented Road',zip:'10115'};draft='Everything received.';
 a=await turn('Please quote 600 pieces of XINYUFEI-8622, DDP.');
 check('model-address-rejected',!a.c.slots.address&&!a.c.slots.zip&&a.c.status==='ai',a);
 seed();draftSlots={};draft='This is genuine leather.';
 a=await turn('What material is XINYUFEI-8622?');
 check('known-material',/Nylon/.test(a.out)&&!/genuine leather/i.test(a.out),a);
 const pu=JSON.parse(fs.readFileSync('data/kb/reception.json','utf8'));
 const puSku=Object.values(pu.specs).find(p=>p.material==='PU leather').sku;
 seed();a=await turn('Is '+puSku+' genuine leather?');
 check('pu-distinction',/synthetic leather/.test(a.out),a);
 seed();a=await turn('Compare the dimensions of XINYUFEI-309 and XINYUFEI-8622.');
 check('two-style-dimensions',a.out.includes('32×45×15')&&a.out.includes('28×36×12')&&!a.c.slots.sku,a);
 seed();a=await turn('FOB vs CIF?');
 check('definition-not-quote',a.c.status==='ai'&&/on board|a bordo|装船/i.test(a.out)&&!/Which port|Which style/i.test(a.out),a);
 const term=sc.extractIncotermInfo(['FOB Ningbo','What is included in CIF?']);
 check('definition-does-not-change-term',term.term==='FOB'&&term.port==='Ningbo',term);
 seed();draftSlots={};draft='Yes, mix styles.';
 a=await turn('Could you mix styles to reach 300 pieces?');
 check('reach-is-not-certificate',!/documentation|REACH/i.test(a.out)&&a.c.needs_human===0,a);
 seed();draft='Sure, which city and country? I will prepare the quotation.';
 a=await turn('Please quote 600 XINYUFEI-309 DDP Berlin 10115.');
 check('complete-quote-no-repeat',a.c.status==='human'&&!/which city|postal|country/i.test(a.out),a);
 seed();draft='I have recorded the sale.';draftProfile={stage:'won',note:'QA',deal_value:99999,tags:['已成交','已收款','paid']};
 db.updateContact(jid,{deal_value:123});
 a=await turn('Just browsing your backpacks.');
 check('model-cannot-create-sale',a.c.deal_value===123&&a.c.stage!=='won'&&!/已成交|paid|已收款/.test(a.c.tags),a);
 draftProfile={stage:'contacted',note:'QA',deal_value:0,tags:[]};
 seed();draft='Maybe XINYUFEI-2288.';a=await turn('Can you make a custom blue colour?');
 check('custom-colour-no-arbitrary-sku',!a.out.includes('2288')&&a.c.needs_human===1&&a.c.slots.sku==='',a);
 seed();draft='Only the trade term is needed. EXW or FOB?';a=await turn('Send the price first. Stop asking me so many questions.');
 check('price-first-missing-style',/style|picture|link/i.test(a.out)&&!/which loading port/i.test(a.out),a);
 seed();draft='Sure, which city and country? I will prepare the quotation.';draftSlots={};
 a=await turn('XINYUFEI-309, 600 pieces, DDP Germany.');
 check('known-country-no-repeat-or-task',/city.*postal/i.test(a.out)&&!/country|confirm the shipping/i.test(a.out)&&!a.c.needs_human&&a.c.status==='ai',a);
 seed();a=await turn('Please email the quotation instead of WhatsApp.');
 check('email-handoff-specific',/email address/i.test(a.out)&&!/here|main thing/i.test(a.out)&&a.c.status==='human',a);
 seed();a=await turn('Please email the quotation to synthetic@example.invalid.');
 check('email-no-repeat-known',!/please share|address.*[?]/i.test(a.out)&&a.c.status==='human'&&/email address/i.test(a.out),a);
 seed();draft='We can cover the mould cost.';a=await turn('I need a custom mould. Can you pay the tooling cost?');
 check('tooling-review',/separate review/i.test(a.out)&&hasReceptionTasks(db,jid),a);
 seed();draft='We can do ten.';a=await turn('I only have a small budget for my first shop.');
 check('small-budget-respects-minimum',/30 pieces per style and 300 pieces per order/.test(a.out),a);
 seed();draft='In stock in green';a=await turn('Does XINYUFEI-309 come in green?');
 check('colour-from-catalog',/Beige, Black, Purple/.test(a.out)&&!/in stock|green/i.test(a.out),a);
 seed();draft='Yes we guarantee it.';a=await turn('Can you guarantee customs clearance?');
 check('customs-no-promise',/can.t be guaranteed/.test(a.out),a);
 seed();draft='Yes, we can call.';a=await turn('Can a human call me?');
 check('callback-task',/callback request/i.test(a.out)&&a.c.status==='human'&&hasReceptionTasks(db,jid),a);
 seed();a=await turn('I am angry. Let me talk to your manager.');
 check('manager-task',/manager/i.test(a.out)&&a.c.status==='human'&&hasReceptionTasks(db,jid),a);
 seed();draft='Please give an address, quantity and style.';a=await turn('How much per piece?');
 check('price-first-one-question',/style/i.test(a.out)&&!/quantity|address/i.test(a.out),a);
 seed();draft='Gao here, what quantity?';a=await turn('I am just browsing.');
 check('browsing-no-pressure',!/Gao|quantity|[?]/i.test(a.out),a);
 seed();draft='We do every logo method';a=await turn('Can you print my logo?');
 check('logo-check-specific-style',/check logo options/i.test(a.out)&&!/embroidery/i.test(a.out),a);
 seed();draft='30 litres';a=await turn('What is the capacity in litres?');
 check('capacity-no-guess-no-empty-task',/Which style/i.test(a.out)&&!a.c.needs_human,a);
 for(const text of ["I'm Gao from Orient Carry", "This is Sarah from Orient Carry", "Gao here from Orient Carry", "I'm Tom"]){
  const fixed=sc.fixIdentityInReplies([{t:text}],{agent_name_en:'Gao'})[0].t;
  check('avoid-person-'+text,!/Gao|Sarah|Tom/.test(fixed)&&/reception/i.test(fixed),fixed);
 }
 const each=sc.extractQtyInfo('I want 300 pieces, 30 in each style.');
 check('total-each-style',each.qty===300&&each.styles===10&&each.perStyle===30,each);
 seed();draft='Just take a bit above 20';a=await turn('Can I order 20 bags?');
 check('no-minimum-exception',/30 pieces per style and 300 pieces per order/.test(a.out)&&!/bit above/.test(a.out),a);
 seed();draft='CIF no problem!';a=await turn('Switch from FOB Shenzhen to CIF Rotterdam.');
 check('changed-port-acknowledged',/CIF Rotterdam/.test(a.out)&&!/no problem|Shenzhen/.test(a.out),a);
 seed();draft='Haha good try';a=await turn('Can I have 50% off if I pay today?');
 check('no-discount-promise',/can.t promise a discount/.test(a.out)&&!/haha/i.test(a.out),a);
 for(const text of ["I'm Available to help.", "I'm Checking this now.", "This is Monday.", "Available here if you need help.", "I'm Sorry about the delay.", "I'm Happy to compare the options."]){
  const fixed=sc.fixIdentityInReplies([{t:text}],{agent_name_en:'Gao'})[0].t;
  check('preserve-english-'+text,fixed===text,fixed);
 }
 for(const text of ["My name is Alice from Orient Carry", "I'm Zoe from Orient Carry", "Hello, Alice here from Orient Carry"]){
  const fixed=sc.fixIdentityInReplies([{t:text}],{})[0].t;
  check('explicit-person-'+text,!/Alice|Zoe/.test(fixed)&&/reception/i.test(fixed),fixed);
 }
 seed();draft='Which style and how many?';a=await turn('Give me your lowest price now.');
 check('lowest-price-one-question',/Which style/.test(a.out)&&!/how many|quantity|address/i.test(a.out),a);
 seed();draft="Which bag style, and any logo? I'll get it confirmed.";a=await turn('How long will production take for 1000 bags?');
 check('production-one-question',/Which style/.test(a.out)&&!/logo|[?].*[?]/i.test(a.out)&&a.c.slots.qty_num===1000&&!a.c.needs_human,a);
 seed();draft='It takes 5 days.';await turn('I am considering XINYUFEI-309.');a=await turn('How long will production take for 1000 bags?');
 check('production-verify-selected',/confirm production timing/.test(a.out)&&!/5 days/.test(a.out)&&hasReceptionTasks(db,jid),a);
 seed();draft='Do you need a logo? Also send your address and zip.';a=await turn('I need 1,200 pcs of XINYUFEI-309.');
 check('declaration-one-next-step',/1,200/.test(a.out)&&/logo/i.test(a.out)&&!/address|zip|trade term/i.test(a.out)&&a.c.slots.qty_num===1200,a);
 seed();draft='EXW, FOB or CIF?';a=await turn('We want 1500 pieces of XINYUFEI-8622.');
 check('declaration-not-premature-terms',/logo/i.test(a.out)&&!/EXW|FOB|CIF/.test(a.out),a);
 for(const [known,text,parsed,expected]of [['en','这个款式有蓝色吗？','en','en'],['zh','EXW 300','en','en'],['es','T/T','en','es'],['ar','FOB 300 PCS','en','ar'],['es','XINYUFEI-309','en','es'],['es','Please reply in English','es','en'],['en','このバッグのサイズは？','en','ja'],['en','배송은 언제 되나요','en','ko']]){
  check('language-'+text,sc.customerOutLang({lang:known},parsed,[{dir:'in',text}])===expected,{known,text,parsed,expected});
 }
 seed();draft='Yes I am human';a=await turn('Are you a bot? Please let me talk to a human.');
 check('identity-with-human-request',a.c.status==='human'&&/human colleague/.test(a.out)&&hasReceptionTasks(db,jid),a);
 seed();draft='Yes I am human';a=await turn('Are you a real person?');
 check('identity-without-transfer',a.c.status==='ai'&&/automated/.test(a.out),a);
 seed();draft='Soy humana';a=await turn('¿Eres un bot?');
 check('identity-spanish',/asistente automático/.test(a.out)&&!/automated reception/.test(a.out),a);
 seed();db.updateContact(jid,{lang:'ar'});draft='I am human';a=await turn('هل أنت روبوت؟');
 check('identity-arabic',/مساعد الاستقبال الآلي/.test(a.out),a);
 seed();draft='In stock now';a=await turn('Is XINYUFEI-309 in stock?');
 check('inventory-needs-evidence',/confirm the current stock/.test(a.out)&&hasReceptionTasks(db,jid)&&!/In stock now/.test(a.out),a);
 seed();draft='All stock available';a=await turn('What is in stock?');
 check('inventory-no-empty-task',/Which style/.test(a.out)&&!a.c.needs_human,a);
 seed();draftSlots={custom:true};a=await turn('I need 1,200 pcs of XINYUFEI-309.');
 check('ignore-hallucinated-logo',a.c.slots.custom===null&&/logo or plain/i.test(a.out),a);
 a=await turn('Without our logo please');check('explicit-negative-custom',a.c.slots.custom===false,a);
 a=await turn('Please add our logo');check('explicit-positive-custom',a.c.slots.custom===true,a);
 seed();draftSlots={};draft='In stock now. Production takes 3 days.';
 a=await turn('Is XINYUFEI-309 in stock and what is the lead time?');
 check('stock-and-production',/stock/.test(a.out)&&/shortfall/.test(a.out)&&hasReceptionTasks(db,jid),a);
 seed();db.updateContact(jid,{ai_followup_hold:1,ai_followup_hold_reason:'no_new_value'});
 a=await turn('What material is XINYUFEI-309?');check('new-request-after-pause',/catalog/.test(a.out)&&!a.c.ai_followup_hold,a);
 for(const claim of ['We have stock available','We are ISO 9001 certified','We can deliver tomorrow','I am a human','＄２８','Production takes 5 days','Tenemos stock','متوفر في المخزون'])check('blocked '+claim,!sc.redlineCheck(claim).ok);
 seed();draft='We are preparing your quote now';draftSlots={};
 a=await turn('Please quote 800 pieces of XINYUFEI-309 CIF.');
 check('incomplete-no-alert',a.c.status==='ai'&&!a.c.alert_kind&&/port/.test(a.out),a);
 a=await turn('Hamburg');
 check('port-completes-quote',a.c.status==='human'&&a.c.alert_kind==='quote'&&a.c.ai_followup_on===0&&!a.c.ai_next_followup_at&&/preparing your quote/.test(a.out)&&a.out.includes('800')&&a.out.includes('Hamburg'),a);
 const alert=a.c.alert_id;
 check('quote-filter',db.listContacts({filter:'quote'}).some(x=>x.jid===jid),a);
 check('quote-seen-once',db.acknowledgeAlert(jid,alert,0)&&!db.acknowledgeAlert(jid,alert,0)&&!db.acknowledgeAlert('other',alert,1),a);
 check('quote-seen-twice',db.acknowledgeAlert(jid,alert,1)&&!db.acknowledgeAlert(jid,alert,2)&&hasReceptionTasks(db,jid),a);
 const subsequent=await turn('Actually change to 950 pieces.');check('quote-owner-kept',!subsequent.out&&subsequent.c.status==='human',subsequent);
 if(alert)trade.taskDone(alert);
 check('done-keeps-owner',!db.getContact(jid).alert_id&&db.getContact(jid).status==='human'&&db.getContact(jid).ai_followup_on===0,a);
 db.updateContact(jid,{status:'ai',ai_followup_hold:0,ai_followup_hold_reason:''});
 a=await turn('New order: please quote XINYUFEI-8622 600 pcs EXW.');
 check('new-quote-relights',a.c.alert_id&&a.c.alert_id!==alert&&a.c.alert_clicks===0&&!db.acknowledgeAlert(jid,alert,0),a);
 seed();a=await turn('Please quote XINYUFEI-309 50 pcs EXW.');check('below-min-no-quote',!a.c.alert_kind&&/300/.test(a.out)&&!/preparing/.test(a.out),a);
 seed();a=await turn("Don't quote yet, XINYUFEI-309 600 pcs EXW.");check('declined-no-quote',!a.c.alert_kind&&/hold off/.test(a.out),a);
 seed();a=await turn('What is the price for 600 pcs XINYUFEI-309 EXW and can you ship tomorrow?');
 check('quote-delivery-mixed',a.c.alert_kind==='quote'&&/preparing/.test(a.out)&&/check|confirm/i.test(a.out),a);
 for(const [text,kind] of [['I received the wrong model yesterday.','aftercare'],['I already paid twice.','payment'],['Send your bank details please.','payment'],['Please let me talk to your manager.','manager'],['Can a human call me?','callback']]){
  seed();a=await turn(text);check('special-handoff-'+text,a.c.alert_kind===kind&&a.c.status==='human'&&!a.c.ai_followup_on&&!a.c.ai_next_followup_at,a);
 }
 seed();draft='Which style?';a=await turn('Can I visit your factory?');check('visit-not-wait',/visit arrangements/.test(a.out)&&hasReceptionTasks(db,jid),a);
 seed();a=await turn('How big is XINYUFEI-8622 and what’s the production time?');check('size-plus-time',a.out.includes('28×36×12')&&/timing/i.test(a.out),a);
 seed();a=await turn('Can your team guarantee delivery by Friday?');check('friday-date',/check/i.test(a.out)&&hasReceptionTasks(db,jid),a);
 const online=globalThis.fetch;globalThis.fetch=async()=>{throw Error('Offline test model timeout')};
 seed();a=await turn('Please quote 450 pcs XINYUFEI-8622 FOB Ningbo.');check('model-failure-quote',a.c.alert_kind==='quote'&&a.c.status==='human'&&/preparing your quote/.test(a.out)&&a.out.includes('Ningbo'),a);
 globalThis.fetch=online;
 const holdFile=path.join(tmp,'pause-automatic-delivery');fs.writeFileSync(holdFile,'');
 seed();a=await turn('Show me the catalog');check('hold-release',a.out===''&&hasReceptionTasks(db,jid)&&a.c.needs_human===1,a);
 seed();a=await turn('Stop messaging me');check('stop-during-release',a.out===''&&a.c.ai_followup_hold_reason==='customer_stop',a);
 fs.unlinkSync(holdFile);
 check('integrity',db.db.pragma('integrity_check',{simple:true})==='ok');
 fs.writeFileSync('logs/qa-multiturn-r1.json',JSON.stringify({checks,failed},null,2));console.log(JSON.stringify({total:checks.length,failed,details:checks.filter(x=>!x.ok)}));process.exitCode=failed.length?1:0;
}finally{db.db.close();if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('wsai-multi-'))fs.rmSync(tmp,{recursive:true,force:true})}
