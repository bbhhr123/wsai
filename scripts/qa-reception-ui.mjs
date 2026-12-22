import fs from 'node:fs';
import assert from 'node:assert/strict';
const base='http://127.0.0.1:4489',cdp='http://127.0.0.1:9224';
const checks=[];
for(const [method,path]of [['GET','/api/kb/reception'],['POST','/api/kb/reception'],['GET','/api/trade']]){
 const r=await fetch(base+path,{method});assert.equal(r.status,401);checks.push(method+' '+path+' 401');
}
const page=await(await fetch(cdp+'/json/new?about:blank',{method:'PUT'})).json();
const ws=new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
let id=0;const pending=new Map(),errors=[];
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text)};
const send=(method,params={})=>new Promise((resolve,reject)=>{pending.set(++id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))});
const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
const wait=async expr=>{for(let n=0;n<80;n++){if(await ev(expr))return;await new Promise(r=>setTimeout(r,100))}throw Error('Timeout '+expr)};
try{
 await send('Runtime.enable');await send('Page.enable');
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await send('Page.navigate',{url:base+'/'});
 await wait("!!document.querySelector('#loginView:not(.hidden), #appView:not(.hidden) #contactList .contact-item')");
 await ev("if(!document.querySelector('#loginView').classList.contains('hidden')){document.querySelector('#loginPassword').value='testpass';document.querySelector('#loginForm button[type=submit]').click()}");
 await wait("!!document.querySelector('#contactList .contact-item')");
 await ev("document.querySelector('#tabKb').click();document.querySelector('[data-kblib=reception]').click()");
 await wait("!!document.querySelector('[data-method=price]')");
 const groups=await ev("[...document.querySelectorAll('#kbReceptionPane [data-scope]')].map(g=>[g.dataset.scope,g.querySelectorAll('[data-method]').length])");
 assert.deepEqual(groups,[['general',26],['bags',14]]);checks.push('26 general methods and 14 bag-specific methods');
 const bagText="document.querySelector('[data-scope=bags] [data-method=launch] .kb-item-text').textContent";
 const launch=await ev(bagText);
 assert.ok(launch.includes('品牌')&&launch.includes('托特包'));checks.push('bag launch guidance present');
 await ev("window.card=()=>document.querySelector('[data-method=price]');window.active=()=>card().querySelector('.kb-item-text').textContent;window.stateLabel=()=>card().querySelector('summary').textContent");
 const original=await ev('active()');
 const act=async(status,text,reviewer,condition)=>{
  await ev("(()=>{let c=card();c.open=true;const values="+JSON.stringify({text,reviewer,source:'Synthetic UI'})+";for(let i of c.querySelectorAll('[data-field]'))i.value=values[i.dataset.field];c.querySelector('[data-action="+status+"]').click()})()");
  await wait(condition);checks.push(status+' '+text);
 };
 await act('approved','比对材质','','card().querySelector("[data-error]").textContent.includes("核准人")');
 await act('approved','比对做工','QA','active()==="比对做工"');
 assert.equal(await ev(bagText),launch);checks.push('general edit leaves bag guidance intact');
 await act('draft','比对颜色','QA','stateLabel().includes("草稿")');
 assert.equal(await ev('active()'),'比对做工');checks.push('draft preserves approved');
 await act('base','','QA','stateLabel().includes("基础方法")');
 assert.equal(await ev('active()'),original);checks.push('restored');
 await ev("window.card=()=>document.querySelector('[data-scope=bags] [data-method=launch]')");
 await act('approved','先核对品牌受众','QA','active()==="先核对品牌受众"');
 await act('draft','先比对箱包用料','QA','stateLabel().includes("草稿")');
 assert.equal(await ev('active()'),'先核对品牌受众');checks.push('bag draft preserves approved');
 assert.equal(await ev("document.querySelector('[data-scope=general] [data-method=price] .kb-item-text').textContent"),original);checks.push('bag edit leaves general guidance intact');
 await act('base','','QA','stateLabel().includes("基础方法")');
 assert.equal(await ev('active()'),launch);checks.push('bag launch restored');
 assert.deepEqual(errors,[]);
 fs.writeFileSync('logs/qa-reception-ui.json',JSON.stringify({checks,errors},null,2));console.log({checks,errors});
}finally{ws.close();await fetch(cdp+'/json/close/'+page.id)}
