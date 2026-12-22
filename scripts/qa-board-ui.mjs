// Local browser acceptance. Requires QA_ALERT=1 UI_PORT=4490 and an isolated Chrome on 9224.
// Walk the draft and chat paths without saving, sending or acknowledging the quotation.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const base='http://127.0.0.1:4490',cdp='http://127.0.0.1:9224',out='logs/board-r3';
const buyer='990011112222@s.whatsapp.net';
const checks=[], errors=[], layout=[], shots=[];
fs.mkdirSync(out,{recursive:true});
assert.equal((await fetch(base+'/api/sales-board')).status,401);
assert.equal((await fetch(base+'/api/sales-board/check?jid='+encodeURIComponent(buyer))).status,401);
checks.push('login required for queue and draft check');
const page=await (await fetch(cdp+'/json/new?about:blank',{method:'PUT'})).json();
const ws=new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
let seq=0;
const pending=new Map();
ws.onmessage=e=>{
  const m=JSON.parse(e.data);
  if(m.method==='Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text);
  if(!pending.has(m.id))return;
  const p=pending.get(m.id);
  pending.delete(m.id);
  if(m.error)p.reject(Error(m.error.message));else p.resolve(m.result);
};
const send=(method,params={})=>new Promise((resolve,reject)=>{
  const id=++seq;
  pending.set(id,{resolve,reject});
  ws.send(JSON.stringify({id,method,params}));
});
async function ev(expression){
  const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
  return r.result.value;
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function wait(expression){
  for(let i=0;i<100;i++){
    if(await ev(expression))return;
    await sleep(80);
  }
  throw Error('Timeout: '+expression+' '+await ev("document.querySelector('#salesBoard')?.innerText.slice(0,180)"));
}
async function click(selector){
  const target='document.querySelector('+JSON.stringify(selector)+')';
  await wait(target+'?.offsetWidth>0 && !'+target+'.disabled');
  await ev('('+target+').scrollIntoView({block:"nearest",behavior:"instant"});('+target+').click()');
}
async function search(value){
  await ev("document.querySelector('#queueFind input').value="+JSON.stringify(value)+";document.querySelector('#queueFind').requestSubmit()");
}
async function snapshot(width,name){
  await sleep(150);
  const file=width+'-'+name+'.png';
  const img=await send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(out+'/'+file,Buffer.from(img.data,'base64'));
  shots.push(file);
  const issues=await ev(`(()=>{
    const bad=[];
    if(document.documentElement.scrollWidth>innerWidth+1)bad.push('root');
    for(const el of document.querySelectorAll('#salesBoard,.queue-count,.queue-row,.queue-actions,#queueFind,#salesBoard button,#queueFind input,#salesCue')){
      if(!el.offsetWidth) continue;
      const r=el.getBoundingClientRect();
      if(r.left < -1 || r.right>innerWidth+1 || (el.tagName!=='INPUT' && el.scrollWidth>el.clientWidth+1))
        bad.push({element:el.id||el.className,box:[r.left,r.right],width:[el.clientWidth,el.scrollWidth],text:el.innerText.slice(0,18)});
    }
    return bad;
  })()`);
  layout.push({file,issues});
}
async function alertState(){
  return ev(`(async()=>{
    const data=await (await fetch('/api/contacts?filter=quote')).json();
    const c=data.contacts.find(c=>c.jid===${JSON.stringify(buyer)});
    const docs=await (await fetch('/api/docs?type=quotation')).json();
    return {id:c?.alert_id,kind:c?.alert_kind,clicks:c?.alert_clicks,owner:c?.status,followup:c?.ai_followup_on,docs:docs.pagination?.total};
  })()`);
}
try{
  await send('Runtime.enable');
  await send('Page.enable');
  for(const [width,height] of [[1440,950],[390,844],[320,690]]){
    await send('Emulation.setDeviceMetricsOverride',{width,height,mobile:width<600,deviceScaleFactor:1});
    await send('Page.navigate',{url:base+'/'});
    await wait("!!document.querySelector('#loginView:not(.hidden), #appView:not(.hidden) #contactList .contact-item')");
    await ev("if(!document.querySelector('#loginView').classList.contains('hidden')){document.querySelector('#loginPassword').value='testpass';document.querySelector('#loginForm button[type=submit]').click()}");
    await wait("!!document.querySelector('#contactList .contact-item')");
    const before=await alertState();
    assert.ok(before.id && before.kind==='quote' && before.owner==='human' && before.followup===0 && Number.isInteger(before.docs));
    assert.equal(await ev("fetch('/api/sales-board/check?jid="+encodeURIComponent(buyer)+"').then(r=>r.json()).then(d=>d.eligible)"),true);
    await click('#tabDocs');
    await wait("document.querySelector('#salesBoard .queue-row.quote')?.offsetWidth>0 && !!document.querySelector('#docsTabs [data-dt=board].active')");
    assert.equal(await ev("document.querySelectorAll('#salesBoard [data-bucket]').length"),6);
    assert.equal(await ev("document.querySelector('#salesBoard .quote [data-draft]').dataset.draft"),buyer);
    assert.equal(await ev("document.querySelector('#salesBoard .quote [data-thread]').dataset.thread"),buyer);
    checks.push(width+' dashboard and links');
    await snapshot(width,'board');
    await click('[data-bucket=quote]');
    await wait("document.querySelector('[data-bucket=quote]').ariaPressed==='true' && document.querySelectorAll('.queue-row').length===1");
    await search('XINYUFEI-309');
    await wait("!!document.querySelector('#queueFind [data-clear]') && document.querySelector('.queue-row.quote')?.innerText.includes('XINYUFEI-309')");
    checks.push(width+' filter and SKU search');
    await snapshot(width,'quote');
    await search('NoSuchCustomer-R3');
    await wait("!document.querySelector('.queue-row') && !!document.querySelector('.queue-list p') && document.querySelectorAll('.queue-foot button:disabled').length===2");
    await click('#queueFind [data-clear]');
    await wait("!document.querySelector('#queueFind [data-clear]') && !!document.querySelector('.quote [data-draft]')");
    checks.push(width+' empty and clear');
    await click('.quote [data-draft]');
    await wait("document.querySelector('#docEditor')?.offsetWidth>0 && !!document.querySelector('#docsTabs .active[data-dt=quotation]') && document.querySelector('#docCustomer').value==="+JSON.stringify(buyer));
    assert.equal(await ev("document.querySelector('#docContact').value"),'Demo Buyer');
    checks.push(width+' draft linked to right buyer');
    await snapshot(width,'draft');
    await click('#docCancel');
    await click('#docsTabs [data-dt=board]');
    await click('.queue-row.quote [data-thread]');
    await wait("document.querySelector('#chatView')?.offsetWidth>0 && document.querySelector('#chatName').innerText.includes('Demo Buyer') && !!document.querySelector('#salesCue.urgent:not(.hidden)')");
    checks.push(width+' conversation and handoff reminder');
    await snapshot(width,'thread');
    assert.deepEqual(await alertState(),before);
    checks.push(width+' no task or doc changes');
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(layout.filter(row=>row.issues.length),[]);
  checks.push('no horizontal overflow or runtime errors');
}finally{
  const report={checks,errors,layout,shots};
  fs.writeFileSync('logs/qa-board-ui.json',JSON.stringify(report,null,2));
  console.log(JSON.stringify(report));
  ws.close();
  await fetch(cdp+'/json/close/'+page.id);
}
