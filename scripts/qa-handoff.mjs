import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {safeCsvCell,toAuditCsv} from './audit-csv.mjs';
const root=path.resolve(process.argv[2]||'../WSAI-GPT验收-R1'),read=name=>fs.readFileSync(path.join(root,name),'utf8');
let checks=0;const check=(ok,label)=>{assert.ok(ok,label);checks++};
function parseCsv(text){
 const rows=[];let row=[],cell='',quoted=false;
 for(let i=0;i<text.length;i++){
  const c=text[i];if(i===0&&c==='\uFEFF')continue;
  if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++}else quoted=!quoted}
  else if(!quoted&&(c===','||c==='\n')){row.push(cell.replace(/\r$/,''));cell='';if(c==='\n'){rows.push(row);row=[]}}
  else cell+=c;
 }
 assert.equal(quoted,false);if(cell||row.length){row.push(cell);rows.push(row)}return rows;
}
for(const v of ['=1+1','+cmd','-2+3','@SUM(A1)',' =SUM(A1)','\tstart','\rstart','\nstart','＝1+1','＋1+1','－1+1','＠SUM(A1)'])check(safeCsvCell(v).startsWith("'"),'unsafe cell');
const ui=fs.readFileSync('public/trade.js','utf8'),quoteLine=ui.match(/const quote=v=>([^;\n]+);/)[1];
const uiQuote=new Function('v','return '+quoteLine);
for(const v of ['=1+1',' +cmd','-2+3','@SUM(A1)','\tstart','\nstart','＝1+1'])check(uiQuote(v).startsWith("\"'"),'order export unsafe cell');
for(const v of ['plain','123','a-b','hello@world','SKU-123',''])check(safeCsvCell(v)===v,'ordinary cell');
const round=[['a,b','quote " here','line\nbreak','中文']];check(JSON.stringify(parseCsv(toAuditCsv(round)))===JSON.stringify(round),'csv quoting round trip');
const table=parseCsv(read('历史盲评表-双列.csv')),key=JSON.parse(read('证据/历史双列盲评映射.json')),history=JSON.parse(read('证据/历史120题对照.json')).records;
check(table.length===121&&key.records.length===120,'120 historic records');
check(table.every(r=>r.length===17),'consistent 17 columns');
for(const side of ['左','右'])for(const field of ['事实与证据30','主诉25','商业下一步20','语言自然度15','交接克制10'])check(table[0].includes(side+field),'separate side scoring');
const view=r=>(r.out||[]).join('\n')+((r.cards||[]).length?'\n图卡 '+r.cards.join('\n'):'');
for(const row of table.slice(1)){
 const k=key.records.find(x=>x.id===row[0]),h=history.find(x=>x.id===row[0]);check(!!k&&!!h,'same cases');
 for(const [side,col]of [['left',3],['right',4]])check(row[col]===safeCsvCell(view(h[k[side]==='baseline'?'baseline':'intermediate'])),'mapped historical answer');
}
check(key.historicalOnly===true&&key.sourceSha256?.length===64,'historical evidence metadata');
const knowledge=parseCsv(read('知识处理登记.csv'));check(knowledge.length===32919,'all knowledge rows');
fs.mkdirSync('logs',{recursive:true});fs.writeFileSync('logs/qa-handoff.json',JSON.stringify({checks,passed:checks,historicalOnly:true,blindScoresProvided:false},null,2)+'\n');
console.log('HANDOFF PASS '+checks);
