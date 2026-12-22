// 静态体检：重复函数名 / 重复对象键 / 未使用导入（粗筛）
import fs from 'node:fs'; import path from 'node:path';
const dirs=['src','public'];
const dupReport=[];const unusedReport=[];
for(const d of dirs){
  for(const f of fs.readdirSync(d)){
    if(!/\.(js|mjs)$/.test(f))continue;
    const p=path.join(d,f);const src=fs.readFileSync(p,'utf8');
    // duplicate function declarations
    const fn={};for(const m of src.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g)){fn[m[1]]=(fn[m[1]]||0)+1;}
    const dups=Object.entries(fn).filter(([,n])=>n>1).map(([k,n])=>`${k}×${n}`);
    if(dups.length)dupReport.push(`${p}: ${dups.join(', ')}`);
    // duplicate const/let in same file (top-level names)
    const cn={};for(const m of src.matchAll(/(?:^|\n)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g)){cn[m[1]]=(cn[m[1]]||0)+1;}
    const cdups=Object.entries(cn).filter(([,n])=>n>1).map(([k,n])=>`${k}×${n}`);
    if(cdups.length)dupReport.push(`${p} [const]: ${cdups.join(', ')}`);
  }
}
for(const d of ['src']){
  for(const f of fs.readdirSync(d)){
    if(!/\.js$/.test(f))continue;
    const p=path.join(d,f);const src=fs.readFileSync(p,'utf8');
    // named imports from relative modules
    for(const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+)['"]/g)){
      const names=m[1].split(',').map(x=>x.trim()).filter(Boolean).map(x=>x.includes(' as ')?x.split(' as ')[1].trim():x);
      for(const n of names){
        const re=new RegExp(`\\b${n.replace(/\$/g,'\\$')}\\b`,'g');
        const count=(src.match(re)||[]).length;
        if(count<=1)unusedReport.push(`${p}: ${n} (from ${m[2]})`);
      }
    }
  }
}
console.log('=== duplicate declarations ===');console.log(dupReport.length?dupReport.join('\n'):'(none)');
console.log('=== unused imports ===');console.log(unusedReport.length?unusedReport.slice(0,60).join('\n'):'(none)');
console.log('unused_count='+unusedReport.length);