import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {buildDigest} from './eval-authorization.mjs';
if(fs.existsSync('.env'))throw Error('离线验收需在无生产环境文件的独立工作区执行');
const cases=[
 ['audit-small-historical',['scripts/qa-audit-r1.mjs'],['W03','W10','W33','W34']],
 ['audit-full-historical',['scripts/qa-audit-r1.mjs','--full'],['W03','W10','W33','W34','W43']],
 ['audit-small-business',['scripts/qa-audit-r1.mjs','--business-expectations']],
 ['audit-full-business',['scripts/qa-audit-r1.mjs','--full','--business-expectations']],
 ['knowledge',['scripts/qa-knowledge-r1.mjs']],
 ['discovery-r3',['scripts/qa-discovery-r3.mjs']],
 ['advice-r3',['scripts/qa-advice-r3.mjs']],
 ['history-r3',['scripts/qa-history-r3.mjs']],
 ['board-r3',['scripts/qa-board-r3.mjs']],
 ['sales-r3',['scripts/qa-sales-r3.mjs']],
 ['multi',['scripts/qa-multiturn-r1.mjs']],
 ['races',['scripts/qa-races-r1.mjs']],
 ['destination',['scripts/qa-destination-r1.mjs']],
 ['authorization',['scripts/qa-eval-authorization.mjs']],
 ['trade',['scripts/qa-trade.mjs']],
 ['trade-edges',['scripts/qa-trade-edges.mjs']],
 ['reply-visibility-current',['scripts/qa-v0739.mjs']],
 ['replay-new',['scripts/qa-replay-r1.mjs','logs/new120.json']],
 ['replay-baseline',['scripts/qa-replay-r1.mjs','logs/baseline120.json']],
 ['handoff',['scripts/qa-handoff.mjs']]
];
fs.mkdirSync('logs',{recursive:true});
const files=[];
for(const dir of ['src','public','scripts']){
 for(const entry of fs.readdirSync(dir,{withFileTypes:true}))if(entry.isFile()&&/\.(?:mjs|js)$/.test(entry.name))files.push(path.join(dir,entry.name));
}
const syntax=[];
for(const file of files){
 const r=spawnSync(process.execPath,['--check',file],{encoding:'utf8',windowsHide:true,timeout:20000});
 syntax.push({file,ok:r.status===0,error:r.status===0?null:r.stderr||String(r.error)});
}
fs.writeFileSync('logs/final-syntax.json',JSON.stringify({checked:syntax.length,failed:syntax.filter(x=>!x.ok)},null,2)+'\n');
if(syntax.some(x=>!x.ok))throw Error('语法检查失败，见 logs/final-syntax.json');
const at=new Date().toISOString(),buildSha256=buildDigest(process.cwd()),results=[];
for(const [name,args,expected]of cases){
 const r=spawnSync(process.execPath,args,{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:12*1024*1024,env:{...process.env,LLM_API_KEY:'disabled',LLM_BASE_URL:'https://offline.invalid'}});
 const log='logs/final-'+name+'.txt';fs.writeFileSync(log,(r.stdout||'')+(r.stderr||''));
 let valid=r.status===0,status=valid?'passed':'failed',reason='';
 if(expected){
  try{
   const parsed=JSON.parse(fs.readFileSync('logs/qa-audit-'+(name.includes('full')?'full':'small')+'-historical.json','utf8'));
   const actual=parsed.results.filter(x=>!x.ok).map(x=>x.id);
   valid=r.status===1&&JSON.stringify(actual)===JSON.stringify(expected);
   status=valid?'expected_historical_failures_preserved':'failed';
   reason=JSON.stringify(actual);
  }catch(e){valid=false;reason=e.message}
 }
 if(name.startsWith('replay-')){
  try{
   const data=JSON.parse(fs.readFileSync('logs/replay-'+(name==='replay-new'?'new':'baseline')+'120.json','utf8'));
   valid=valid&&data.liveModelCalls===0&&data.records.length===120&&!data.records.some(x=>x.result?.error);
   status=valid?'completed_without_runtime_errors':'failed';
  }catch(e){valid=false;reason=e.message}
 }
 results.push({name,exit:r.status,status,valid,log,reason,error:r.error?.message||null});
 console.log(name+' '+status+(reason?' '+reason:''));
}
const unchanged=buildSha256===buildDigest(process.cwd());
const report={at,buildSha256,buildUnchanged:unchanged,syntaxFiles:syntax.length,liveModelCalls:0,realCustomerSends:0,scope:'offline technical tests only, excludes live model quality and browser verification',results};
fs.writeFileSync('logs/final-regression.json',JSON.stringify(report,null,2)+'\n');
process.exitCode=unchanged&&results.every(x=>x.valid)?0:1;
