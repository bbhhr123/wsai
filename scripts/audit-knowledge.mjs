import fs from 'node:fs';
import crypto from 'node:crypto';
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const entries=[],seen=new Map();
const roots=[['sales','logs/audit/2026-12-21-ai-audit/sales_playbook.v13.full.json'],['bags','logs/audit/2026-12-21-ai-audit/bags.v4.full.json'],['catalog','data/kb/kb.json'],['images','data/kb/image_index.json']];
function visit(v,p,lib){
 if(Array.isArray(v)){v.forEach((x,i)=>visit(x,p+'['+i+']',lib));return}
 if(v&&typeof v==='object'){for(const[k,x]of Object.entries(v))visit(x,p+'.'+k,lib);return}
 if(typeof v!=='string')return;
 const key=v.toLowerCase().replace(/[\s，。,.!?！？]/g,''),same=seen.get(key),reasons=[];
 if(same)reasons.push('duplicate_of:'+same);
 if(/review_rules/.test(p))reasons.push('historical_customer_review_not_approved_for_retrieval');
 if(/sources|source|version|updatedAt|builtAt|title$|\.name$/.test(p))reasons.push('metadata_or_source');
 if(/绝不能自称|不能承认.*AI|别说.*AI|不是.*AI|本人/.test(v))reasons.push('identity_conflict');
 if(/(?:先|必须).{0,18}(?:数量|地址|品类).{0,18}(?:才|再)(?:发|给).{0,8}(?:目录|图)|非.*EXW|先给大概.*(?:价|CNY)/i.test(v))reasons.push('workflow_conflict');
 if(/定染.{0,15}90|每色.{0,8}30|每个颜色|per colou?r|net\s*30|deposit|定金/i.test(v))reasons.push('unconfirmed_business_policy');
 if(/cadence|followup_cadence/.test(p)||/(?:跟进|follow.up).{0,15}(?:\d+|每日|每天)/i.test(v))reasons.push('scheduler_settings_take_precedence');
 if(lib==='catalog'&&/\.faq\[\d+\]\.a$/.test(p)&&[159,160].includes(v.length))reasons.push('suspected_truncated_answer');
 if(lib==='catalog'&&/\.sizes\[\d+\]/.test(p)&&/one size|standard|n\/a/i.test(v))reasons.push('placeholder_not_dimension');
 let disposition=['catalog','images'].includes(lib)?'retain_source':/metadata/.test(reasons.join())?'retain_metadata':'candidate_method_reference';
 if(reasons.some(r=>/conflict|unconfirmed|truncated|historical|placeholder/.test(r)))disposition='quarantine_from_automatic_retrieval';
 if(same)disposition='deduplicate';
 const id=lib+':'+p;if(!same)seen.set(key,id);
 entries.push({id,hash:hash(v),chars:v.length,disposition,reasons:reasons.length?reasons:[disposition==='candidate_method_reference'?'historical_method_candidate_requires_review':'source_reference'],sourcePath:p});
}
for(const[lib,file]of roots){visit(JSON.parse(fs.readFileSync(file,'utf8')),'$',lib)}
const summary={strings:entries.length,byLibrary:{},byDisposition:{},byReason:{}};
for(const e of entries){
 const lib=e.id.split(':')[0];summary.byLibrary[lib]=(summary.byLibrary[lib]||0)+1;summary.byDisposition[e.disposition]=(summary.byDisposition[e.disposition]||0)+1;
 for(const r of e.reasons){const k=r.split(':')[0];summary.byReason[k]=(summary.byReason[k]||0)+1}
}
fs.writeFileSync('logs/knowledge-audit.json',JSON.stringify({summary,entries},null,2));
console.log(JSON.stringify(summary));
