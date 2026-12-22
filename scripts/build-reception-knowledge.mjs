import fs from 'node:fs';
import crypto from 'node:crypto';
const src='H:/外贸站/app/data/products.json';
const products=JSON.parse(fs.readFileSync(src,'utf8'));
const kb=JSON.parse(fs.readFileSync('data/kb/kb.json','utf8'));
const catalog=new Map(kb.categories.flatMap(c=>c.products||[]).map(p=>[p.sku,p]));
const specs={},issues=[];
const dim=s=>String(s||'').replace(/[WHD]/g,'').replace(/\s/g,'').replace(/[xX]/g,'×').toLowerCase();
for(const p of products){
 const target=catalog.get(p.sku);
 if(!target||p.status!=='live'||p.slug!==target.slug){issues.push({sku:p.sku,reason:'not_matched_live_catalog'});continue}
 const row=p.specRows||[];
 const size=p.specs?.size||'', second=row.find(r=>/^Size/.test(r.k))?.v||'';
 const weight=row.find(r=>r.k==='Weight')?.v||'';
 const material=String(p.specs?.material||'').trim(),materialRow=row.find(r=>r.k==='Material')?.v||'';
 const item={sku:p.sku,slug:p.slug,source:'https://orientcarry.com/en/p/'+p.slug,status:'published_catalog',checkedAt:'2026-12-21',scope:'Published material, outer dimensions and listed net weight. Not a measured sample report, packing size, sleeve size or shipping weight.'};
 if(/^W\s*\d+(\.\d+)?\s*×\s*H\s*\d+(\.\d+)?\s*×\s*D\s*\d+(\.\d+)?\s*cm$/i.test(size)&&dim(size)===dim(second)){
  item.size=size.replace(/[WHD]\s*/g,'').replace(/\s+/g,' ').trim();
 }else issues.push({sku:p.sku,field:'size',reason:size&&second&&dim(size)!==dim(second)?'conflict':'missing_or_placeholder'});
 if(/^\d+(\.\d+)?\s*kg$/.test(weight)&&Number.parseFloat(weight)>0&&Number.parseFloat(weight)<50)item.weight=weight;
 else issues.push({sku:p.sku,field:'weight',reason:'missing_or_placeholder'});
 if(material&&material===materialRow)item.material=material;
 else issues.push({sku:p.sku,field:'material',reason:material&&materialRow?'conflict':'not_cross_checked'});
 if(item.size||item.weight||item.material)specs[p.sku]=item;
}
const data={version:'reception-2',sourceHash:crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex'),specs};
fs.writeFileSync('data/kb/reception.json',JSON.stringify(data,null,2));
fs.mkdirSync('logs',{recursive:true});
fs.writeFileSync('logs/spec-import-audit.json',JSON.stringify({catalog:catalog.size,source:products.length,importedSize:Object.values(specs).filter(x=>x.size).length,importedWeight:Object.values(specs).filter(x=>x.weight).length,importedMaterial:Object.values(specs).filter(x=>x.material).length,issues},null,2));
console.log('Imported',Object.keys(specs).length,'products',Object.values(specs).filter(x=>x.size).length,'sizes',Object.values(specs).filter(x=>x.weight).length,'weights');
