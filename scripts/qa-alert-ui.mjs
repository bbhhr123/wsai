import fs from 'node:fs';
import assert from 'node:assert/strict';
const base='http://127.0.0.1:4490',cdp='http://127.0.0.1:9224';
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
 await send('Emulation.setDeviceMetricsOverride',{width:1440,height:950,deviceScaleFactor:1,mobile:false});
 await send('Page.navigate',{url:base+'/'});
 await wait("!!document.querySelector('#loginView:not(.hidden), #appView:not(.hidden) #contactList .contact-item')");
 await ev("if(!document.querySelector('#loginView').classList.contains('hidden')){document.querySelector('#loginPassword').value='testpass';document.querySelector('#loginForm button[type=submit]').click()}");
 await wait("!!document.querySelector('#contactList .contact-item')");

 const card="document.querySelector('#contactList .quote-waiting')";
 await wait(card);
 const before=await ev("("+card+").dataset.jid");
 const apiCall=async(path,data)=>ev("(async()=>{const r=await fetch("+JSON.stringify(path)+",{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify("+JSON.stringify(data)+")});return r.status})()");
 const path='/api/contacts/'+encodeURIComponent(before);
 assert.equal(await apiCall(path+'/status',{status:'ai'}),409);
 assert.equal(await apiCall(path+'/followup',{enabled:true}),409);
 checks.push('no early AI resume');
 await ev("document.querySelector('[data-filter=quote]').click()");
 await wait("document.querySelectorAll('#contactList .contact-item').length===1");
 assert.equal(await ev("getComputedStyle("+card+").animationName"),'wsaiQuote');
 const shot=async name=>{const img=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync('logs/'+name+'.png',Buffer.from(img.data,'base64'))};
 await shot('alert-desktop');
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
 assert.equal(await ev("getComputedStyle("+card+").animationName"),'none');
 checks.push('filter, animation, reduced motion');
 await ev(card+".click()");await wait("document.querySelector('.quote-waiting[data-seen=\"1\"]')");
 await send('Page.reload',{ignoreCache:true});await new Promise(r=>setTimeout(r,750));
 await wait("document.querySelector('.quote-waiting[data-seen=\"1\"]')");checks.push('click one persisted');
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await shot('alert-mobile');
 await ev(card+".click()");
 await wait("!document.querySelector('.quote-waiting')&&document.querySelector('.price-task')");
 checks.push('click two removes animation only');
 const task=await ev("fetch('/api/trade').then(r=>r.json()).then(d=>d.tasks.find(t=>t.title.includes('XINYUFEI-309')))");
 assert.ok(task);assert.equal(await apiCall('/api/trade/tasks/'+task.id+'/done',{}),200);
 await send('Page.reload',{ignoreCache:true});await new Promise(r=>setTimeout(r,800));
 await wait("document.querySelector('#contactList .contact-item')&&!document.querySelector('.price-task')");
 checks.push('completed, tag removed');
 assert.deepEqual(errors,[]);
 fs.writeFileSync('logs/qa-alert-ui.json',JSON.stringify({checks,errors},null,2));console.log({checks,errors});
}finally{ws.close();await fetch(cdp+'/json/close/'+page.id)}
