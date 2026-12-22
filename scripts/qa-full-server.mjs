import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const root=process.cwd();
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-ui-'));
Object.assign(process.env,{WSAI_UI_FIXTURE:'1',DATA_DIR:tmp,HOST:'127.0.0.1',PORT:process.env.UI_PORT||'4488',ADMIN_PASSWORD:'testpass',KB_BACKUP_DISABLE:'1',LLM_API_KEY:'disabled',LLM_BASE_URL:'https://offline.invalid',WSAI_KB_FILE:path.join(root,'data/kb/kb.json')});
for(const [k,file]of Object.entries({WSAI_PLAYBOOK_FILE:'sales_playbook.json',WSAI_INDUSTRY_FILE:'industry/bags.json'})){
 const dest=path.join(tmp,path.basename(file));fs.copyFileSync(path.join(root,'data/kb',file),dest);process.env[k]=dest;
}
globalThis.fetch=async()=>{throw Error('UI offline')};
if(fs.existsSync(path.join(root,'.env')))throw Error('Run in isolated QA checkout without .env');
await import('./seed-ui-fixture.mjs');
const db=await import('../src/db.js');
db.setSetting('ai_global','0');
if(process.env.QA_ALERT==='1'){
 const {recordReceptionTask}=await import('../src/reception-tasks.js');
 const jid='9900'+'11112222'+'@s.whatsapp.net';
 db.touchContact(jid,'Demo Buyer','');db.updateContact(jid,{status:'human',last_ts:Date.now()+300000,ai_followup_on:0,ai_followup_hold:1,ai_followup_hold_reason:'human_takeover',summary:'XINYUFEI-309 · 600 pcs · EXW'});
 recordReceptionTask(db,{jid,messageId:'qa-test',kind:'quote',title:'制作报价 · XINYUFEI-309 · 600 件 · EXW',note:'Synthetic only'});
}
if(process.env.QA_DOC_ARCHIVE==='1'){
 db.db.transaction(()=>{for(let n=0;n<1005;n++)db.saveDoc({type:'quotation',status:n%2?'sent':'draft',customer_name:'Archive Candidate '+n,customer_company:'Archive_'+n,customer_country:'Canada',customer_email:'qa'+n+'@example.invalid',items:[{desc:'Synthetic bag',qty:300,price:3}]})})();
}

await import('../src/server.js');
process.once('exit',()=>{
 try{db.db.close()}catch{}
 if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('wsai-ui-'))fs.rmSync(tmp,{recursive:true,force:true});
});
setTimeout(()=>process.exit(0),12*60000).unref();
