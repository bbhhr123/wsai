// Replay the historical test unchanged, or with explicitly listed business-expectation differences.
// Raw historical files remain untouched. No network, WhatsApp delivery or live model is used.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const ROOT=process.cwd(),full=process.argv.includes('--full'),adjust=process.argv.includes('--business-expectations');
const original=fs.readFileSync('scripts/qa-v0740-acceptance.mjs','utf8').replace(/\r/g,'');
const sha=crypto.createHash('sha256').update(original).digest('hex'),changes=[];
const cut=original.indexOf('// ---------------- 汇总');
if(cut<0)throw Error('Historical test format changed');
let src=original.slice(0,cut).replace(/const ROOT = .*?;/,'const ROOT = process.cwd();')
 .replace("const ORIGINAL_FETCH = globalThis.fetch.bind(globalThis);","const ORIGINAL_FETCH = () => {throw Error('Offline audit prohibits external requests')};")
 ;
if(full)src=src.replaceAll("db.setSetting('ai_max_followups', '3');","db.setSetting('ai_max_followups', '1');");
if(full){
 src=src.replace("fs.copyFileSync(path.join(ROOT, 'data/kb/sales_playbook.json'), pbFile);","fs.copyFileSync(path.join(ROOT,'logs/audit/2026-12-21-ai-audit/sales_playbook.v13.full.json'), pbFile);")
 .replace("fs.copyFileSync(path.join(ROOT, 'data/kb/industry/bags.json'), indFile);","fs.copyFileSync(path.join(ROOT,'logs/audit/2026-12-21-ai-audit/bags.v4.full.json'), indFile);")
 .replace(/for \(const c of kbObj.categories[\s\S]*?(?=fs.writeFileSync\(kbTmp)/,'');
}
function replace(old,next,id,reason){if(!src.includes(old))throw Error('Historical assertion changed '+id);src=src.replace(old,next);changes.push({id,reason})}
if(adjust){
 replace("assert(!/https?:\\/\\//.test(txt), 'link sent: ' + txt);","assert(/https:\\/\\/orientcarry.com\\/en\\/products/.test(txt), 'missing requested catalog: '+txt);",'W03','Customer expressly requests catalog after refusing samples');
 replace("assert(/kind of bags|what type|哪类包/i.test(txt) && !/sample|样品|寄样/i.test(txt), 'reply wrong: ' + txt);","assert(!/sample|样品|寄样/i.test(txt), 'unrequested samples: '+txt);",'W03','No sample upsell');
 replace('Number(r.c.slots.qty_num) === 500 && Array.isArray(r.c.slots.qty_tiers)','Number(r.c.slots.qty_num) === 0 && Array.isArray(r.c.slots.qty_tiers)','W10','Alternative quantities are not confirmed order quantity');
 const p=src.indexOf("await check('W33'"),q=src.indexOf("await check('W34'");
 if(p<0||q<0)throw Error('Missing catalog cases');
 let w33=src.slice(p,q);
 const before=w33;
 w33=w33.replace("assert(!/https?:\\/\\//.test(txt), 'sent link on first ask: ' + txt);","assert(/https:\\/\\/orientcarry.com\\/en\\/products/.test(txt), 'missing requested catalog: '+txt);")
 .replace(/assert\(\/kind of bags[^;\n]+;/,"assert(!/how many|roughly|quantity/i.test(txt), 'unnecessary qualification: '+txt);");
 if(w33===before||w33.includes('sent link on first ask'))throw Error('W33 assertion not updated');
 src=src.slice(0,p)+w33+src.slice(q);changes.push({id:'W33',reason:'Direct catalog request gets official link without a qualification gate'});
 replace("/https:\\/\\/orientcarry\\.com\\/en\\/c\\/all/.test(txt) || /https:\\/\\/orientcarry\\.com\\/en\\/c\\//.test(txt)","/https:\\/\\/orientcarry\\.com\\/en\\/products/.test(txt)",'W34','Actual official total catalog URL');
 if(full)replace("Number(c.ai_followup_done) === 0, 'count wrong: '","Number(c.ai_followup_done) === 1, 'count wrong: '",'W43','Production follow-up limit is one, so first successful follow-up exhausts it');
}
const output='logs/qa-audit-'+(full?'full':'small')+(adjust?'-business-expectations':'-historical')+'.json';
src+="\nconst passed=results.filter(x=>x.ok).length;db.db.close();if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('wsai-qa740-'))fs.rmSync(tmp,{recursive:true,force:true});";
src+='\nconst report='+JSON.stringify({sourceSha256:sha,full,adjustedExpectations:adjust,changes,followupLimit:full?1:3})+";Object.assign(report,{at:new Date().toISOString(),total:results.length,passed,results});fs.writeFileSync("+JSON.stringify(output)+",JSON.stringify(report,null,2));console.log(JSON.stringify({file:"+JSON.stringify(output)+",total:results.length,passed,failed:results.filter(x=>!x.ok).map(x=>x.id)}));process.exitCode=results.length===passed?0:1;";
globalThis.fetch=()=>{throw Error('No network')};
if(fs.existsSync(path.join(ROOT,'.env')))throw Error('Run in an isolated checkout without .env');
await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'));
