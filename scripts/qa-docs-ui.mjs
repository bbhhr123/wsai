import fs from 'node:fs';
import assert from 'node:assert/strict';
const base='http://127.0.0.1:4489',cdp='http://127.0.0.1:9224',checks=[],errors=[];
assert.equal((await fetch(base+'/api/docs')).status,401);checks.push('archive unauthorized');
const page=await(await fetch(cdp+'/json/new?about:blank',{method:'PUT'})).json();
const ws=new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text)};
const send=(method,params={})=>new Promise((resolve,reject)=>{pending.set(++id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))});
const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
const wait=async expr=>{for(let n=0;n<100;n++){if(await ev(expr))return;await new Promise(r=>setTimeout(r,100))}throw Error('Timeout '+expr+' '+JSON.stringify(await ev("({info:document.querySelector('#docPageInfo')?.textContent,search:document.querySelector('#docSearch')?.value,tab:document.querySelector('#docsTabs .active')?.dataset.dt,toast:document.querySelector('.toast')?.textContent})")))};
const search=async text=>{
 await ev("document.querySelector('#docSearch').value="+JSON.stringify(text)+";document.querySelector('#docFilters').requestSubmit()");
 await new Promise(r=>setTimeout(r,250));
};
try{
 await send('Runtime.enable');await send('Page.enable');await send('Page.navigate',{url:base+'/'});
 await wait("!!document.querySelector('#loginView:not(.hidden), #appView:not(.hidden) #contactList .contact-item')");
 await ev("if(!document.querySelector('#loginView').classList.contains('hidden')){document.querySelector('#loginPassword').value='testpass';document.querySelector('#loginForm button[type=submit]').click()}");
 await wait("!!document.querySelector('#contactList .contact-item')");
 await ev("document.querySelector('#tabDocs').click()");
 await ev("document.querySelector('#docsTabs [data-dt=quotation]').click()");
 await wait("!!document.querySelector('#docsTabs [data-dt=quotation].active') && !!document.querySelector('#docsListPane:not(.hidden)')");
 await wait("document.querySelectorAll('#docsBody tr[data-id]').length>0");
 for(const [name,width,height]of [['desktop',1440,1000],['mobile',390,844]]){
  await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
  await ev("document.querySelector('#docStatusFilter').value='';document.querySelector('#docStatusFilter').dispatchEvent(new Event('change'))");
  await search('Archive Candidate');
  await wait("document.querySelector('#docPageInfo').textContent.includes('1005')");
  assert.equal(await ev("document.querySelectorAll('#docsBody tr[data-id]').length"),50);checks.push(name+' first page');
  await ev("document.querySelector('#docPageNext').click()");
  await wait("document.querySelector('#docPageInfo').textContent.includes('第 2 /')");
  assert.equal(await ev("document.querySelectorAll('#docsBody tr[data-id]').length"),50);checks.push(name+' next page');
  await search('Archive Candidate 0');
  await wait("document.querySelector('#docPageInfo').textContent.includes('共 1 张')");
  assert.ok(await ev("document.querySelector('#docsBody').textContent.includes('Archive_0')"));checks.push(name+' old record beyond 1000');
  const no=await ev("document.querySelector('#docsBody tr[data-id] td b').textContent");
  await search(no);await wait("document.querySelector('#docPageInfo').textContent.includes('共 1 张')");checks.push(name+' document number');
  await ev("document.querySelector('#docsBody [data-dact=edit]').click()");
  await wait("!document.querySelector('#docEditor').classList.contains('hidden')");
  assert.ok(await ev("document.querySelector('#docNoLabel').textContent.includes("+JSON.stringify(no)+")"));checks.push(name+' edit old record');
  await ev("document.querySelector('#docCancel').click()");
  await search('Archive Candidate');
  await ev("document.querySelector('#docStatusFilter').value='sent';document.querySelector('#docStatusFilter').dispatchEvent(new Event('change'))");
  await wait("document.querySelector('#docPageInfo').textContent.includes('502')");
  assert.ok(await ev("[...document.querySelectorAll('.doc-status-sel')].every(s=>s.value==='sent')"));checks.push(name+' status filter');
  await ev("document.querySelector('#docStatusFilter').value='';document.querySelector('#docStatusFilter').dispatchEvent(new Event('change'))");
  await search('unmatched synthetic input');await wait("document.querySelector('#docPageInfo').textContent.includes('共 0 张')");
  assert.ok(await ev("document.querySelector('#docPagePrev').disabled&&document.querySelector('#docPageNext').disabled"));checks.push(name+' empty result');
  await search('Archive Candidate 0');await wait("document.querySelector('#docPageInfo').textContent.includes('共 1 张')");
  assert.equal(await ev('document.documentElement.scrollWidth>innerWidth'),false);checks.push(name+' viewport');
  const image=await send('Page.captureScreenshot',{format:'png'});fs.mkdirSync('logs/ui-r1/docs',{recursive:true});fs.writeFileSync('logs/ui-r1/docs/'+name+'.png',Buffer.from(image.data,'base64'));
 }
 const status=await ev("Promise.all(['/api/docs?page=x','/api/docs?type=invalid','/api/docs?pageSize=101','/api/docs?status=invalid'].map(async p=>(await fetch(p)).status))");
 assert.deepEqual(status,[400,400,400,400]);checks.push('invalid query rejected');
 assert.deepEqual(errors,[]);
 fs.writeFileSync('logs/qa-docs-ui.json',JSON.stringify({checks,errors},null,2));console.log(JSON.stringify({checks,errors}));
}finally{ws.close();await fetch(cdp+'/json/close/'+page.id)}
