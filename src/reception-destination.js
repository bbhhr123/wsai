// Destination values come from customer messages. Model slots alone are never evidence.
import {GEO_ROWS} from './geo.js';
const countries=new Set(['uk','usa','uae','us','u.s.a.']);
for(const locale of ['en','zh','es','ar','fr','de','pt']){
 const names=new Intl.DisplayNames([locale],{type:'region',fallback:'none'});
 for(const iso of new Set(GEO_ROWS.map(row=>row[1]))){
  if(!/^[A-Z]{2}$/.test(iso))continue;
  const name=names.of(iso);if(name)countries.add(name.toLowerCase());
 }
}
const digits=s=>String(s||'').normalize('NFKC').replace(/[\u0660-\u0669]/g,c=>String(c.charCodeAt(0)-0x660)).replace(/[\u06f0-\u06f9]/g,c=>String(c.charCodeAt(0)-0x6f0));
const norm=s=>digits(s).replace(/\s+/g,' ').trim().toLowerCase();
const postal=String.raw`(?:[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}|[A-Z]\d[A-Z]\s*\d[A-Z]\d|\d{3,6}(?:-\d{3,4})?)`;
const postalOnly=new RegExp('^'+postal+'$','i');
const postalLabel=new RegExp('(?:\\b(?:zip(?:\\s*code)?|postal(?:\\s*code)?|post\\s*code|postcode|c[oó]digo postal)\\b|邮编|邮政编码|الرمز البريدي)\\s*(?:is|es|هو|为|是|[:#：])?\\s*('+postal+')(?![\\p{L}\\d])','iu');
const street=/(?:\d[\p{L}\d ,.'-]{0,65}\b(?:street|st|road|rd|avenue|ave|boulevard|blvd|building|house|apt|suite|sector|block|calle|avenida)\b|\b(?:street|road|avenue|building|house|apt|suite|sector|block|calle|avenida)\b[^\n]{0,60}\d|(?:街道|地址|小区|大厦|收件|عنوان|شارع)[^\n]{0,60}\d)/iu;
const cityPostal=new RegExp('(?:\\b(?:DDP|DAP|deliver(?:y)?\\s+to|ship\\s+to)\\s+)?([\\p{L}][\\p{L} .\\x27-]{1,45})[, ]+('+postal+')(?![\\p{L}\\d])','iu');
const postalCity=new RegExp('(?:^|[, ])('+postal+')\\s+([\\p{L}][\\p{L} .\\x27-]{2,60})(?:$|[,])','iu');
const invalidCity=/\b(?:pcs?|pieces?|units?|bags?|totes?|handbags?|backpacks?|sacks?|luggage|cartons?|kg|cm|quantity|qty|order|EXW|FOB|CIF|CFR|DAP|DDP|quote|quotation|please|check|can|will|with|without|have|how|many|per|MOQ|minimum|total|styles|each|I|my|is|are|the|cost|we|need|want|model|sku|samples|usd|eur|cny|price|code|zip|postal)\b/i;
const postalPrompt=/(?:zip|postal|postcode|c[oó]digo postal|邮编|الرمز البريدي)/i;
const addressPrompt=/(?:address|direcci[oó]n|地址|عنوان)/i;
const changing=/(?:\b(?:actually|instead|change|new|different)\b.{0,35}(?:ship|deliver|destination|address|city|postal|zip)|(?:ship|deliver).{0,25}\binstead\b|改寄|新地址|换地址|地址改|修改邮编)/i;
export function customerDestination(history=[],saved={}){
 const valid=x=>x&&typeof x.quote==='string'&&typeof x.value==='string'&&x.value.length<=300&&norm(x.quote).includes(norm(x.value))&&norm(x.value);
 const evidence={};
 for(const k of ['country','address','zip'])if(valid(saved.destination_evidence?.[k]))evidence[k]={...saved.destination_evidence[k]};
 let previous='';
 for(const m of history){
  if(m?.dir==='out'){previous=String(m.text||'');continue}
  if(m?.dir!=='in')continue;
  const text=digits(m.text),clean=text.trim();
  if(/\b(?:new|another|separate|different)\s+(?:order|inquiry|enquiry)\b|新订单|另一个订单/i.test(text)){delete evidence.address;delete evidence.zip;delete evidence.country}
  const zipMatch=text.match(postalLabel);
  if(changing.test(text)&&!zipMatch){delete evidence.address;delete evidence.zip;delete evidence.country}
  const found={};
  const region=clean.match(/(?:\b(?:DDP|DAP|deliver(?:y)?\s+to|ship\s+to)\s+(?:to\s+)?|送到|寄到)([\p{L} .'-]{2,45}?)(?:[,.!?。]|$)/iu)?.[1]?.trim()
    || (/(?:country|国家|país|بلد)/i.test(previous)?clean.replace(/[.!。]$/,''):'');
  if(region&&countries.has(norm(region))&&(norm(region)!=='us'||region==='US')){
   found.country=region;
   if(norm(evidence.country?.value)!==norm(region)){delete evidence.address;delete evidence.zip}
  }
  if(zipMatch)found.zip=zipMatch[1];
  const cp=[...text.matchAll(new RegExp(cityPostal.source,'giu'))].find(x=>x[2].length>=4&&!invalidCity.test(x[1])&&!/^\s*(?:pcs?|pieces?|units?|bags?|styles?|kg|cm)\b/i.test(text.slice(x.index+x[0].length))),pc=text.match(postalCity);
  if(street.test(text)){
   found.address=clean.slice(0,300);
   if(cp)found.zip=found.zip||cp[2];
  }else if(cp){
   found.address=cp[0].trim();found.zip=found.zip||cp[2];
  }else if(pc&&pc[1].length>=4&&!invalidCity.test(pc[2])){
   found.address=pc[0].trim();found.zip=found.zip||pc[1];
  }else if(!found.country&&addressPrompt.test(previous)&&!postalPrompt.test(previous)&&clean.length>=8&&clean.length<=200&&/^[\p{L} .'-]+,\s*[\p{L} .'-]+$/u.test(clean)&&!invalidCity.test(clean)&&!/\b(?:no|not|why|what|how|don't|later|sorry|thanks|send|share)\b/i.test(clean)){
   found.address=clean;
  }
  if(!found.zip&&postalPrompt.test(previous)&&postalOnly.test(clean))found.zip=clean;
  if(found.zip&&found.address&&countries.has(norm(found.address.replace(/^(?:DDP|DAP)\s+/i,'').replace(found.zip,'').replace(/[, ]+/g,' ').trim()))){
   found.country=found.address.replace(/^(?:DDP|DAP)\s+/i,'').replace(found.zip,'').replace(/^,|,$/g,'').trim();
   delete found.address;delete evidence.address;
  }
  if(found.address&&evidence.address&&norm(found.address)!==norm(evidence.address.value)&&!found.zip)delete evidence.zip;
  for(const [k,value]of Object.entries(found))evidence[k]={value,quote:clean,messageId:String(m.id||'')};
  previous='';
 }
 return {address:evidence.address?.value||'',zip:evidence.zip?.value||'',destination_evidence:evidence};
}
