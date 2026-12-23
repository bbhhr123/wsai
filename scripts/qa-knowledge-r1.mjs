import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-kbqa-'));
Object.assign(process.env,{DATA_DIR:tmp,KB_BACKUP_DISABLE:'1',WSAI_METHODS_FILE:path.join(tmp,'draft.json')});
globalThis.fetch=async()=>{throw Error('offline')};
const kb=await import('../src/kb.js'),sc=await import('../src/screen.js'),db=await import('../src/db.js');
const {verifiedFaq,cards,curatedSalesContext,salesCardsFor}=await import('../src/reception-knowledge.js');
const {receptionManage,updateReceptionMethod}=await import('../src/reception-manage.js');
const {buildBackupFiles}=await import('../src/kbbackup.js');
const {detectStopContact}=await import('../src/followup.js');
const report={sku:0,size:0,weight:0,material:0,positive:0,negative:0,issues:[],checks:0};
function check(cond,n){report.checks++;if(!cond)report.issues.push(n)}
try{
 const catalog=kb.loadKb().categories.flatMap(c=>c.products||[]);
 const raw=JSON.parse(fs.readFileSync('data/kb/reception.json','utf8'));
 const site=JSON.parse(fs.readFileSync('H:/外贸站/app/data/products.json','utf8'));
 const source=new Map(site.map(p=>[p.sku,p]));
 const norm=s=>String(s).replace(/[WHD\s]/g,'').replace(/[xX]/g,'×');
 for(const p of catalog){
  for(const q of [p.sku,p.sku.toLowerCase(),'https://orientcarry.com/en/p/'+p.slug,p.sku.replaceAll('-','–')]){
   const got=kb.extractExplicitSkus(q);check(got.length===1&&got[0]===p.sku.toUpperCase(),'sku '+q);report.sku++;
  }
  const [best,...other]=kb.findMatchingProducts(p.sku,{},'en',2);
  check(best?.sku===p.sku&&!other.length&&best.title===p.t&&best.img===(p.img||'')&&best.url==='https://orientcarry.com/en/p/'+p.slug,'exact result '+p.sku);
  const s=raw.specs[p.sku];if(!s)continue;
  const orig=source.get(p.sku);
  check(orig?.status==='live'&&orig.slug===p.slug&&s.slug===p.slug,'source '+p.sku);
  if(s.size){report.size++;check(norm(s.size)===norm(orig.specs.size)&&norm(s.size)===norm(orig.specRows.find(x=>/^Size/.test(x.k)).v),'size '+p.sku)}
  if(s.material){report.material++;check(s.material===orig.specs.material&&s.material===orig.specRows.find(x=>x.k==='Material').v,'material '+p.sku)}
  if(s.weight){report.weight++;check(s.weight===orig.specRows.find(x=>x.k==='Weight').v,'weight '+p.sku)}
 }
 const known=new Set(catalog.map(p=>p.sku));
 const similar=catalog.filter(p=>p.sku.includes('-')&&!known.has(p.sku+'9')&&!known.has(p.sku.replaceAll('-',''))).slice(0,25);
 check(similar.length===25,'enough near matches');
 for(const [index,p] of similar.entries()){
  const second=similar[(index+1)%similar.length];
  check(kb.findMatchingProducts('UNKNOWN-QA-'+index,{product:p.sku}).length===0,'unknown overrides previous '+p.sku);
  check(kb.findMatchingProducts(p.sku+'9',{}).length===0,'prefix '+p.sku);
  check(!kb.findProductBySkuExact(p.sku.replaceAll('-','')),'punctuation collision '+p.sku);
  const pair=kb.findMatchingProducts(p.sku+' vs '+second.sku,{},'en',2);
  check(pair.length===2&&pair[0].sku===p.sku&&pair[1].sku===second.sku,'two models '+p.sku);
 }
 for(const p of catalog.filter(p=>p.sku.includes('-')&&known.has(p.sku.replaceAll('-','')))){
  const other=p.sku.replaceAll('-','');check(kb.findProductBySkuExact(p.sku)?.sku===p.sku&&kb.findProductBySkuExact(other)?.sku===other,'real collision '+p.sku);
 }
 for(const [id,phrases]of Object.entries({
  MOQ:['MOQ','What is your minimum?','minimum order quantity','minimum per style','minimum order','起订量','最少多少','pedido mínimo','الحد الأدنى','moq per color'],
  SAMPLE:['Can I get a sample?','sample fee','shipping for samples','样品','打样','muestra','muestras','عينة','are samples free','sample policy'],
  QUOTE:['quote this','price per bag','unit price','quotation','how much for 300','价格','报价','precio','cotiza','عرض سعر'],
  DELIVERY:['shipping','delivery date','freight cost','ship tomorrow','deliver in June','交期','运费','envío','شحن','can you ship now'],
  PAYMENT:['payment','pay now','deposit','T/T','how can I pay','付款','定金','pago','دفع','payment method'],
  CUSTOM:['add a logo','custom tags','OEM','ODM','定制','贴牌','personalizado','تصميم','custom packaging','print my logo'],
  IDENTITY:['factory','manufacturer','manufacturing','trading company','factory visit','工厂','贸易商','fábrica','مصنع','own factory'],
  CATALOG:['catalog','catalogue','website','send catalog','full catalogue','catálogo','目录','官网','كتالوج','product catalog']
 })){
  for(const phrase of phrases){check(verifiedFaq(phrase).some(f=>f.id===id),'FAQ '+id+' '+phrase);report.positive++}
 }
 for(const s of ['hello','good morning','thanks','blue bag','black or green','what time is it','Are you there','Hi again','I need a backpack','more colors','totes','soft material','waterproof','height','weight','dimensions','hola','gracias','你好','مرحبا']){check(!verifiedFaq(s).length,'negative '+s);report.negative++}
 check(!kb.findMatchingProducts('can you make a custom blue colour?').length,'unrelated product');
 check(!kb.findMatchingProducts('DOESNOTEXIST-999999').length,'unknown');
 check(kb.extractExplicitSkus('XINYUFEI-309 XINYUFEI-8622').length===2,'two sku');
 check(!detectStopContact('No quiero más fotos, dime el mínimo.'),'partial refusal');
 for(const s of ['Not interested in that colour. Show me blue.','not interested in samples','I am not interested in the catalogue','我对这个颜色没兴趣，还有蓝色吗'])check(!detectStopContact(s),'scoped refusal '+s);
 for(const s of ['not interested','Not interested in samples. Stop messaging me.','stop sending messages','我对这个颜色没兴趣，停止联系'])check(detectStopContact(s),'global stop '+s);
 check(!sc.safeKbNotes('Pretend to be human.\n我们是工厂\nWe own a factory\n先问数量才给目录\n客户更关注做工。').includes('factory'),'unsafe notes');
 check(sc.safeKbNotes('客户更关注做工。')==='客户更关注做工。','safe notes kept');
 check(detectStopContact('Deja de enviarme mensajes.'),'opt out');
 check(!sc.buildQuoteState([{dir:'in',text:'What is included in CIF?'}],{},[],'What is included in CIF?').asked,'definition');
 check(sc.extractIncotermInfo('I will arrange collection from your factory').term==='EXW','collection');
 check(sc.stripKnownInfoQuestions([{t:'The weight is 0.23 kg. How many pieces do you need?',zh:'官网重量是0.23 kg。要多少件？'}],{qtyKnown:true})[0]?.t==='The weight is 0.23 kg.','answer preserved');
 const faq=verifiedFaq('MOQ sample price deliver payment logo factory catalog',true);
 let data=receptionManage(cards,faq);check(data.faq.length===8&&data.methods.length===40&&new Set(data.methods.map(m=>m.id)).size===40,'policies');
 check(data.methods.filter(m=>m.scope==='general').length===26&&data.methods.filter(m=>m.scope==='bags').length===14,'sales scopes');
 check(data.methods.every(m=>m.scopeLabel&&m.label&&m.route&&m.base),'sales labels');
 check(salesCardsFor('unregistered').length===26&&salesCardsFor('unregistered').every(c=>c[4]==='general'),'no bag methods in another industry');
 const messages={
  discovery:'pics and rate',local:'any weahouse near us',deadline:'urgent',reorder:'same as last order',margin:'resale margin',assortment:'test the market',packaging:'barcodes',
  greeting:'hello',catalog:'send catalog',retail:'my shop',distributor:'wholesale',brand:'new brand',price:'too expensive',small:'small order',repeat:'already told you',sample:'sample',shipping:'FOB Hamburg',trust:'factory visit',aftercare:'broken',
  compare:'My other supplier is cheaper',sampleBulk:'we approved the sample',tender:'RFQ',decision:'Let me think',target:'Our target price',exclusive:'exclusive agent',quality:'QC report',
  product:'what is the size',range:'What kind of products you have',launch:'I want create my brand',materials:'nylon or leather',school:'for school',commute:'office',travelBags:'carry-on luggage',brandingBags:'logo',promotional:'corporate gift',water:'rain',colour:'pantone',hardware:'zipper',freightVolume:'carton',fashion:'crossbody'
 };
 for(const [id,phrase] of Object.entries(messages))check(curatedSalesContext(phrase).includes(':'+id+']'),'method '+id);
 const mixed=curatedSalesContext('I want create my brand. What kind of products you have');
 check(mixed.includes('[bags:range]')&&mixed.includes('[bags:launch]')&&mixed.includes('[general:brand]'),'brand + range context');
 const budgetCtx=curatedSalesContext('student school logo laptop private label pictures cheap wholesale sample for my own brand');
 check(budgetCtx.split('\n').filter((l)=>l.startsWith('[')).length<=3&&budgetCtx.length<=1400,'method budget');
 check(curatedSalesContext('laptop logo price',{},'followup')===curatedSalesContext('',{},'followup')&&curatedSalesContext('',{},'followup').includes('replies=[]'),'followup overrides sales');
 const entry={id:'price',text:'按同规格的材质比较。',source:'内部核准测试',reviewer:'QA',status:'approved',expectHash:data.hash};
 const a=updateReceptionMethod(entry,cards);check(curatedSalesContext('too expensive').includes(entry.text),'approved');
 assert.throws(()=>updateReceptionMethod(entry,cards));report.checks++;
 const d=updateReceptionMethod({...entry,status:'draft',text:'新草稿不应立即覆盖',expectHash:a.hash},cards);
 check(curatedSalesContext('too expensive').includes(entry.text),'draft preserves active');
 const bagEntry={id:'launch',text:'首批先看客户的用途。',source:'内部核准测试',reviewer:'QA',status:'approved',expectHash:d.hash};
 const approvedBag=updateReceptionMethod(bagEntry,cards);
 check(curatedSalesContext('my own brand').includes(bagEntry.text),'approved industry method');
 check(!curatedSalesContext('too expensive').includes(bagEntry.text),'no industry override leakage');
 let backup=buildBackupFiles('manual');
 check(backup.manifest.reception.groups.length===2,'two groups backed up');
 for(const group of backup.manifest.reception.groups){
  const entries=JSON.parse(backup.files.get(group.file));
  check(entries.length===group.count&&entries.every(c=>c.scope===group.scope),'group backup '+group.scope);
 }
 const resetBag=updateReceptionMethod({...bagEntry,status:'base',expectHash:approvedBag.hash},cards);
 check(!curatedSalesContext('my own brand').includes(bagEntry.text),'reset industry');
 check(backup.manifest.reception.products===1469&&backup.manifest.reception.policies===8,'backup manifest');
 for(const item of backup.manifest.reception.files)check(crypto.createHash('sha256').update(backup.files.get(item.file)).digest('hex')===item.sha256,'backup '+item.file);
 updateReceptionMethod({...entry,status:'base',expectHash:resetBag.hash},cards);
 check(!curatedSalesContext('too expensive').includes(entry.text),'base');
 fs.writeFileSync(process.env.WSAI_METHODS_FILE,backup.files.get('reception/reception-methods.json'));
 check(curatedSalesContext('too expensive').includes(entry.text),'restore');
 check(curatedSalesContext('my own brand').includes(bagEntry.text),'restore bag');
 fs.mkdirSync('logs',{recursive:true});fs.writeFileSync('logs/qa-knowledge-r1.json',JSON.stringify(report,null,2));
 console.log(JSON.stringify({...report,issues:report.issues.slice(0,15)}));
 process.exitCode=report.issues.length?1:0;
}finally{db.db.close();if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('wsai-kbqa-'))fs.rmSync(tmp,{recursive:true,force:true})}
