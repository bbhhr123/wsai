// v0.7.44 回归：客户聊款式时不再被反复自动补目录链接（+923181061979 真实对话复现）
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const data=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-v0744-'));
Object.assign(process.env,{DATA_DIR:data,NODE_ENV:'test',WSAI_INDUSTRY:'bags',KB_BACKUP_DISABLE:'1',LLM_API_KEY:'offline',KB_BACKUP_DISABLE_OVERRIDE:'1'});
const sc=await import('../src/screen.js');
const results=[];const ok=(name,fn)=>{try{fn();results.push([name,'PASS'])}catch(e){results.push([name,'FAIL '+e.message])}};
const links={base:'orientcarry.com',catalog:'https://orientcarry.com/en/products',categories:'https://orientcarry.com/en/collections',custom:'https://orientcarry.com/en/custom',quote:'',category:(s)=>`https://orientcarry.com/en/c/${s}`};
const slots={product:'womens-bags',market:'e-commerce'};
// 1. 真实序列：先索要目录 -> 新策略先问种类，不直接补链
ok('S1 首次索要手袋目录先问种类不直接补链',()=>{
  const h=[{dir:'in',text:'Can you please share your catalog for handbags',translated:'请问能发一下你们手袋的产品目录吗？'}];
  const intent=sc.latestIntentText(h);const p=sc.buildSalesPolicy(h,slots,[],intent);
  assert.equal(p.asked,true);assert.equal(p.consult,true);assert.equal(p.needsKindFirst,true);assert.equal(p.autoLink,false);
  const out=sc.enforceLinkAndPromise([{t:'Sure! Which styles of handbags are you most interested in — totes, crossbodies, or shoulder bags?'}],{policy:p,quote:{},links,matched:[],lang:'en'});
  assert.ok(!out.some(r=>/orientcarry\.com/.test(r.t)),'不应直接带官网链接');
});
// 2. 客户没选好款 -> 不再补链接
ok('S2 上一轮已发链接后“还没选好款”不再补链',()=>{
  const h=[
    {dir:'in',text:'Can you please share your catalog for handbags',translated:'请问能发一下你们手袋的产品目录吗？'},
    {dir:'out',text:'Here’s the collection https://orientcarry.com/en/c/womens-bags'},
    {dir:'in',text:'As of now I don’t have an which style to choose',translated:'到目前为止我还没想好选哪个款式。'},
  ];
  const intent=sc.latestIntentText(h);const p=sc.buildSalesPolicy(h,slots,[],intent);
  assert.equal(p.asked,false,'“还没选好款”不算索要资料');assert.equal(p.autoLink,false);
  const out=sc.enforceLinkAndPromise([{t:'No worries, most buyers start by browsing and shortlisting a few styles. Which catches your eye: totes, crossbodies, or shoulder bags?'}],{policy:p,quote:{},links,matched:[],lang:'en'});
  assert.equal(out.length,1);assert.doesNotMatch(out[0].t,/orientcarry\.com/);
});
// 3. 客户发图说“这种款式” -> 不再补链接
ok('S3 客户发图“This type/这种款式”不再补链',()=>{
  const h=[
    {dir:'in',text:'Can you please share your catalog for handbags',translated:'请问能发一下你们手袋的产品目录吗？'},
    {dir:'out',text:'Here’s the collection https://orientcarry.com/en/c/womens-bags'},
    {dir:'in',text:'This type',translated:'这种款式',type:'image'},
  ];
  const intent=sc.latestIntentText(h);const p=sc.buildSalesPolicy(h,slots,[],intent);
  assert.equal(p.asked,false);assert.equal(p.autoLink,false);
  const out=sc.enforceLinkAndPromise([{t:'That tailored shoulder bag with the detachable strap. Roughly how many pcs per style for the first order?'}],{policy:p,quote:{},links,matched:[],lang:'en',willSendCards:false});
  assert.equal(out.length,1);assert.doesNotMatch(out[0].t,/orientcarry\.com/);
});
// 4. 已发过链接后客户只是催发短句（非明确索要）-> 不重复补链
ok('S4 已发过链接后模糊短句不重复补链',()=>{
  const h=[
    {dir:'out',text:'Here’s the collection https://orientcarry.com/en/c/womens-bags'},
    {dir:'in',text:'ok please',translated:''},
  ];
  const p=sc.buildSalesPolicy(h,slots,[],sc.latestIntentText(h));
  assert.equal(p.autoLink,false);
});
// 5. 客户再次明确索要 -> 新策略仍先问种类/款式，不直接自动补链
ok('S5 客户再次明确索要目录仍先问种类不直接发链',()=>{
  const h=[
    {dir:'out',text:'Here’s the collection https://orientcarry.com/en/c/womens-bags'},
    {dir:'in',text:'Send me the catalog again please',translated:''},
  ];
  const p=sc.buildSalesPolicy(h,slots,[],sc.latestIntentText(h));
  assert.equal(p.asked,true);assert.equal(p.consult,true);assert.equal(p.autoLink,false);
});
// 6. 原有明确索要场景不受影响
ok('S6 英文/罗马乌尔都/中文明确索要仍识别',()=>{
  for(const t of ['Please send me your catalog','Pars ke pic','Send catalog again','Please send ladies bags catalog','能发一下目录吗','我要看图片']){
    const p=sc.buildSalesPolicy([{dir:'in',text:t}],{product:'ladies bags'},[],[t]);
    assert.equal(p.asked,true,`应识别索要: ${t}`);
  }
});
// 7. 状态卡提示已发链接，避免模型重复贴
ok('S7 状态卡包含已发链接提示',()=>{
  const card=sc.buildConversationStateCard({history:[{dir:'out',text:'Our Women\'s Bags: https://orientcarry.com/en/c/womens-bags'},{dir:'in',text:'This type'}],slots:{}});
  assert.match(card,/此前已发给客户的官网链接/);assert.match(card,/不要重复粘贴/);
});
// 8. “款式/设计/OEM”本身不再被当成索要资料
ok('S8 弱词不误判为索要资料',()=>{
  for(const t of ['I don\'t have any style to choose','这种款式','我喜欢这个设计','They do OEM too']){
    const p=sc.buildSalesPolicy([{dir:'in',text:t}],{product:'womens-bags'},[],[t]);
    assert.equal(p.asked,false,`不应判为索要: ${t}`);
  }
});
let failed=0;for(const [n,r]of results){console.log(r,n);if(r!=='PASS')failed++;}
console.log(`v0.7.44 回归 ${results.length-failed}/${results.length} PASS`);
try{const dbm=await import('../src/db.js');if(dbm.db&&typeof dbm.db.close==='function')dbm.db.close();}catch{}
try{fs.rmSync(data,{recursive:true,force:true});}catch{}
if(failed)process.exit(1);