import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
export const suiteDigest=suite=>crypto.createHash('sha256').update(JSON.stringify(suite)).digest('hex');
export function buildDigest(root){
 const files=[];
 const walk=rel=>{for(const entry of fs.readdirSync(path.join(root,rel),{withFileTypes:true})){
  const name=path.posix.join(rel,entry.name);
  if(entry.isDirectory())walk(name);
  else if(entry.isFile()&&/\.(?:js|html|css|json|mjs)$/.test(name))files.push(name);
 }};
 for(const dir of ['src','public','data/kb'])walk(dir);
 files.push('package.json','package-lock.json');
 const hash=crypto.createHash('sha256');
 for(const file of files.sort()){hash.update(JSON.stringify(file));hash.update('\0');hash.update(fs.readFileSync(path.join(root,file),'utf8').replaceAll('\r\n','\n'));hash.update('\0')}
 return hash.digest('hex');
}
export function openAuthorization({file,runId,suite,model,buildSha256}){
 if(!file)throw Error('真实模型评测已锁定，缺少本批次用户授权记录');
 const grant=JSON.parse(fs.readFileSync(file,'utf8'));
 if(grant.approvedBy!=='user'||!String(grant.approvalReference||'').trim())throw Error('缺少用户授权依据');
 if(grant.runId!==runId||grant.model!==model||grant.suiteSha256!==suiteDigest(suite))throw Error('授权与本批次、模型或题集不一致');
 if(!buildSha256||grant.buildSha256!==buildSha256)throw Error('授权与当前代码及知识版本不一致');
 if(!Number.isSafeInteger(grant.maxRequests)||grant.maxRequests<1||grant.maxRequests>180)throw Error('授权调用次数不正确');
 const expiry=Date.parse(grant.expiresAt);
 if(!Number.isFinite(expiry)||expiry<=Date.now())throw Error('本批次授权已过期');
 if(grant.startedAt||grant.usedRequests)throw Error('本批次已使用，禁止重复运行');
 let started=false;
 const persist=()=>{
  const tmp=file+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(grant,null,2)+'\n');fs.renameSync(tmp,file);
 };
 return {
  start(){
   if(started)throw Error('本批次已启动');
   if(expiry<=Date.now())throw Error('本批次授权已过期');
   // A persistent exclusive marker makes the grant single-use across processes.
   const marker=file+'.started';
   const fresh=JSON.parse(fs.readFileSync(file,'utf8'));
   if(JSON.stringify(fresh)!==JSON.stringify(grant))throw Error('授权记录已变更，请重新核对');
   const fd=fs.openSync(marker,'wx',0o600);
   try{fs.writeFileSync(fd,JSON.stringify({pid:process.pid,runId,at:new Date().toISOString()}))}
   finally{fs.closeSync(fd)}
   grant.startedAt=new Date().toISOString();grant.usedRequests=0;persist();started=true;
  },
  reserve(){
   if(!started)throw Error('授权尚未绑定本次执行');
   if(expiry<=Date.now())throw Error('本批次授权已过期');
   if(grant.usedRequests>=grant.maxRequests)throw Error('已达本批次授权调用上限');
   grant.usedRequests++;persist();
  }
 };
}

export function remainingRequests(budget) {
 if(!Array.isArray(budget?.calls)||budget.calls.length<272||
    suiteDigest(budget.calls.slice(0,272))!=='e5db5f0cd7226efa40aa577c29ec042a124969f68b2c0ee3fbd4653c10b74a79'||
    budget.limit!==50||!Number.isFinite(budget.spentUpper)||budget.spentUpper<1.6163449)
  throw Error('历史评测账本与本次授权不匹配');
 return Math.max(0,272+180-budget.calls.length);
}
