import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {openAuthorization,suiteDigest,remainingRequests} from './eval-authorization.mjs';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-authqa-')),file=path.join(tmp,'grant.json');
const suite=[{id:'SYNTHETIC-1',inbound:'hello'}],args={file,runId:'synthetic.json',suite,model:'glm-5.3-flash',buildSha256:'synthetic-build'};
const grant={buildSha256:args.buildSha256,approvedBy:'user',approvalReference:'synthetic offline test',runId:args.runId,model:args.model,suiteSha256:suiteDigest(suite),maxRequests:1,expiresAt:new Date(Date.now()+60000).toISOString()};
let checks=0;
const reject=fn=>{assert.throws(fn);checks++};
const reset=()=>{fs.rmSync(file+'.started',{force:true});fs.writeFileSync(file,JSON.stringify(grant))};
try{
 reject(()=>openAuthorization({...args,file:''}));
 reject(()=>remainingRequests({calls:[],limit:50,spentUpper:2}));
 if(fs.existsSync('logs/live-budget.json')){
  const fixture=JSON.parse(fs.readFileSync('logs/live-budget.json','utf8'));fixture.calls=fixture.calls.slice(0,272);
  assert.equal(remainingRequests(fixture),180);checks++;
  fixture.calls.push(...Array(179).fill({}));assert.equal(remainingRequests(fixture),1);checks++;
  fixture.calls.push({});assert.equal(remainingRequests(fixture),0);checks++;
  fixture.calls[0]={};reject(()=>remainingRequests(fixture));
 }
 for(const mod of [{approvedBy:'model'},{approvalReference:''},{runId:'different.json'},{model:'other'},{buildSha256:'different-build'},{suiteSha256:'bad'},{maxRequests:0},{maxRequests:1.5},{maxRequests:181},{maxRequests:241},{expiresAt:'bad'},{expiresAt:'2020-01-01'},{startedAt:'used'},{usedRequests:1}]){
  fs.writeFileSync(file,JSON.stringify({...grant,...mod}));reject(()=>openAuthorization(args));
 }
 reset();
 const a=openAuthorization(args),concurrent=openAuthorization(args);reject(()=>a.reserve());a.start();checks++;
 reject(()=>a.start());reject(()=>concurrent.start());reject(()=>openAuthorization(args));a.reserve();checks++;reject(()=>a.reserve());
 assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).usedRequests,1);checks++;
 fs.writeFileSync(file,JSON.stringify(grant));reject(()=>openAuthorization(args).start());
 reset();const changed=openAuthorization(args);fs.writeFileSync(file,JSON.stringify({...grant,maxRequests:2}));reject(()=>changed.start());
 reset();
 const lateStart=openAuthorization(args),midRun=openAuthorization(args);
 midRun.start();
 const realNow=Date.now;
 try{
  Date.now=()=>Date.parse(grant.expiresAt)+1;
  reject(()=>lateStart.start());reject(()=>midRun.reserve());
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).usedRequests,0);checks++;
 }finally{Date.now=realNow}
 fs.writeFileSync('logs/qa-eval-authorization.json',JSON.stringify({checks,passed:checks},null,2));console.log('EVAL AUTHORIZATION PASS '+checks);
}finally{if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('wsai-authqa-'))fs.rmSync(tmp,{recursive:true,force:true})}
