import fs from 'node:fs';import path from 'node:path';import { buildFixtureEnv, seedAssetsIntoSettings } from './v21-fixture-adapter.mjs';
const root=process.cwd(),pkg=process.env.WSAI_V21_PACKAGE||'H:/出海/WSAI-人工快捷回复-本地推荐交付-v2.1',out=process.env.WSAI_REPORT_DIR;
const tmp=fs.mkdtempSync(path.join(out,'tests','bench-'));
Object.assign(process.env,{DATA_DIR:tmp,WSAI_REPLY_SOURCE_DIR:pkg,WSAI_KB_FILE:path.join(root,'data/kb/kb.json'),LLM_API_KEY:'disabled',LLM_BASE_URL:'https://offline.invalid',WSAI_SIM_ONLY:'1',KB_BACKUP_DISABLE:'1'});
const dbMod=await import('../src/db.js');const db=dbMod.db;const store=await import('../src/replystore.js');const brain=await import('../src/replybrain.js');store.initReplyConfig(true);
const p=store.previewImport('default',{sourceDir:pkg});const t0=performance.now();store.commitImport('default',{importId:p.import_id,sourceDir:pkg});const importMs=performance.now()-t0;
for(const c of db.prepare("SELECT id FROM reply_cards WHERE workspace_id='default' AND status='seed_review'").all())db.prepare("UPDATE reply_cards SET status='active', seed_revision=revision WHERE workspace_id='default' AND id=?").run(c.id);
const fx=JSON.parse(fs.readFileSync(path.join(pkg,'04-验收与测试','180组业务输入夹具.json'),'utf8')).cases.find(x=>x.fixture_id==='T001');
const cid='BENCH-C1';dbMod.touchContact(cid,'Bench','');dbMod.updateContact(cid,{name:'Bench',workspace_id:'default',status:'human'});
const turns=fx.input.messages.map((m,i)=>({id:String(m.id||`m${i}`),jid:cid,dir:['buyer','customer'].includes(m.role)?'in':'out',sender:['buyer','customer'].includes(m.role)?'customer':'human',type:'text',text:String(m.text||''),ts:Date.parse(fx.clock||'2026-12-24T12:00:00Z')+i*1000}));
const env=buildFixtureEnv(fx.input,{sourceDir:pkg,clock:fx.clock});seedAssetsIntoSettings(store,'default',env.assetSettings,env.assetApproved);
const contact=dbMod.getContact(cid);
for(let i=0;i<20;i++)brain.recommendLocal('default',{customer_id:cid,opportunity_id:String(fx.input.opportunity_id||''),channel_account_id:'sim-only',turns,evidence:env.evidence,contact,limit:5,request_id:'warm'+i});
const lat=[];for(let i=0;i<200;i++){const s=performance.now();brain.recommendLocal('default',{customer_id:cid,opportunity_id:String(fx.input.opportunity_id||''),channel_account_id:'sim-only',turns,evidence:env.evidence,contact,limit:5,request_id:'b'+i});lat.push(performance.now()-s);}
lat.sort((a,b)=>a-b);const pct=(q)=>lat[Math.min(lat.length-1,Math.floor(lat.length*q))];
const rep={at:new Date().toISOString(),db_cards:db.prepare("SELECT COUNT(*) n FROM reply_cards WHERE workspace_id='default'").get().n,import_540_ms:Number(importMs.toFixed(1)),warmup:20,requests:200,function_level_only:true,http_not_run:true,p50_ms:Number(pct(.5).toFixed(2)),p95_ms:Number(pct(.95).toFixed(2)),max_ms:Number(lat[lat.length-1].toFixed(2)),note:'进程内 recommendLocal 性能；非 HTTP/10并发/5000卡/30分钟稳定性验收，后者未测'};
fs.writeFileSync(path.join(out,'性能-进程内.json'),JSON.stringify(rep,null,2));console.log(JSON.stringify(rep,null,2));db.close();try{fs.rmSync(tmp,{recursive:true,force:true});}catch{}process.exit(0);