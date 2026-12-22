import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {buildDigest} from './eval-authorization.mjs';
const out=path.resolve(process.argv[2]||'../WSAI-GPT验收-R1');
if(!path.basename(out).startsWith('WSAI-GPT验收-'))throw Error('只能写入验收交付目录');
const selected=[
 'final-regression.json','final-syntax.json','final-secret-scan.json','final-independent45.json',
 'qa-multiturn-r1.json','qa-races-r1.json','qa-knowledge-r1.json','qa-trade-edges.json',
 'qa-destination-r1.json','qa-eval-authorization.json','qa-handoff.json','qa-docs-ui.json','qa-reception-ui.json',
 'qa-audit-small-historical.json','qa-audit-full-historical.json','qa-audit-small-business-expectations.json','qa-audit-full-business-expectations.json',
 'ui/results.json','ui-r1/report.json','ui-r1/errors.json','final-trade.txt','final-reply-visibility-current.txt'
];
const target=path.join(out,'证据/最终离线与页面');
fs.mkdirSync(target,{recursive:true});
const files=[];
for(const file of selected){
 const source=path.join('logs',file);if(!fs.existsSync(source))throw Error('缺验收证据 '+file);
 const content=fs.readFileSync(source),dest=path.join(target,file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,content);
 files.push({file:path.relative(out,dest).replaceAll('\\','/'),bytes:content.length,sha256:crypto.createHash('sha256').update(content).digest('hex')});
}
const git=(...args)=>execFileSync('git',['-c','safe.directory='+process.cwd().replaceAll('\\','/'),...args],{encoding:'utf8',windowsHide:true}).trim();
const regression=JSON.parse(fs.readFileSync('logs/final-regression.json','utf8')),current=buildDigest(process.cwd());
if(current!==regression.buildSha256||!regression.buildUnchanged||!regression.results.every(x=>x.valid))throw Error('离线回归与当前程序不一致');
const manifest={at:new Date().toISOString(),version:JSON.parse(fs.readFileSync('package.json')).version,branch:git('branch','--show-current'),commit:git('rev-parse','HEAD'),worktreeClean:!git('status','--porcelain'),buildSha256:current,realModelFinalVerified:false,productionDeployed:false,scope:'local synthetic offline and browser evidence only',files};
fs.writeFileSync(path.join(out,'证据/最终候选证据清单.json'),JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({out,commit:manifest.commit,worktreeClean:manifest.worktreeClean,evidenceFiles:files.length,buildMatches:true}));
