// Curated sales methods are independent of business facts. Raw historical playbooks remain archived.
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from './config.js';
import {readReceptionMethods} from './reception-manage.js';
import {reviewRulesContext} from './reception-review.js';
let cache={stamp:0,data:{}};
export function productEvidence(sku,slug){
 const file=process.env.WSAI_RECEPTION_FILE||path.join(ROOT,'data/kb/reception.json');
 try{
  const stamp=fs.statSync(file).mtimeMs;
  if(stamp!==cache.stamp||cache.file!==file)cache={stamp,file,data:JSON.parse(fs.readFileSync(file,'utf8'))};
  const v=cache.data.specs?.[sku];
  return v?.status==='published_catalog'&&v.slug===slug?v:null;
 }catch{return null}
}
// Register another industry by adding one module with distinct method IDs.
// Client-managed overrides are keyed by stable ID, independent of display names.
import {generalMethods} from './reception-general.js';
import {bagsMethods} from './reception-bags.js';
const industries=new Map([['bags',{label:'箱包行业',methods:bagsMethods}]]);
export const activeIndustry=String(process.env.WSAI_INDUSTRY||'bags').toLowerCase().replace(/[^a-z0-9_-]/g,'')||'bags';
export function salesCardsFor(industry){
 const pack=industries.get(industry);
 const general=generalMethods.map(row=>[...row,'general','通用销售']);
 const specific=(pack?.methods||[]).map(row=>[...row,industry,pack.label]);
 const result=[...general,...specific];
 if(new Set(result.map(([id])=>id)).size!==result.length)throw Error('接待知识存在重复的方法编号');
 return result;
}
export const cards=salesCardsFor(activeIndustry);
export function curatedSalesContext(text='',slots={},stage=''){
 const t=String(text).trim();
 const hits=cards.filter(([,re])=>re.test(t));
 const industry=hits.filter(row=>row[4]!=='general');
 const common=hits.filter(row=>row[4]==='general');
 // Reserve one spot for both a relevant selling method and the buyer’s actual use case.
 const selected=[industry[0],common[0],industry[1]||common[1],...hits].filter((r,i,list)=>r&&list.indexOf(r)===i).slice(0,3);
 if(stage==='followup')return '跟进只补与客户需求相关且尚未告知的确凿信息。无新增价值就replies=[]。不催回复，不重问，不自行改变系统跟进次数与时刻。';
 let overrides={};try{overrides=readReceptionMethods().items}catch(e){console.warn('[reception] 接待方法读取失败，使用基础方法',e.message)}
 const methods=selected.map(([id,,method,,scope])=>'['+scope+':'+id+'] '+(overrides[id]?.status==='approved'?overrides[id].text:overrides[id]?.active?.text||method)).join('\n');
 // 批次1：旧库复盘规则按相关性低优先级接入，与方法卡共用同一条生效链路。
 const review=reviewRulesContext(t,stage);
 if(!methods&&!review)return '';
 return [methods,review?'复盘补充规则（优先级低于核准事实与政策，仅借鉴沟通方法，样例数字不能当政策）：\n'+review:''].filter(Boolean).join('\n');
}
export function verifiedFaq(text='',all=false){
 const t=String(text),out=[];
 const add=(id,re,a)=>{if(re.test(t))out.push({id,a})};
 add('MOQ',/\bmoq\b|\bminimum\b|起订|最少|pedido m[ií]nimo|الحد الأدنى/i,'Minimum per style and minimum per order are separate. Use current company settings only. Per-colour MOQ and custom-dye MOQ are unconfirmed.');
 add('SAMPLE',/sample|样品|打样|muestra|عينة/i,'Samples are chargeable. Exact sample price, shipping cost and any credit against a bulk order require team confirmation. Do not offer samples unless asked.');
 add('QUOTE',/\brates?\b|price|quot|how much|价格|报价|precio|cotiz|سعر/i,'No approved selling price is available to the AI. Confirm style and effective quantities, then only the location required by the selected trade term. Transfer a qualified request to sales.');
 add('DELIVERY',/ship|deliver|freight|交期|运费|env[ií]o|شحن/i,'Production schedule, dispatch date, freight and customs arrangements must be checked for the actual order. Never guarantee a date or delivered cost.');
 add('PAYMENT',/\bpay(?:ment)?\b|deposit|t\/t|付款|定金|pago|دفع/i,'Payment timing is 100% before shipment. Accepted methods, accounts, credit terms and deposits require team confirmation. Never provide an unverified account.');
 add('CUSTOM',/logo|oem|odm|custom|定制|贴牌|personaliz|تصميم/i,'Custom requirements can be passed to the team. Confirm selected style and requested change. Artwork, method, feasibility, fees and any special MOQ require confirmation.');
 add('IDENTITY',/factory|manufactur|trading company|工厂|贸易商|fábrica|مصنع/i,'Orient Carry is the company name used for this service, located in China. Factory ownership and certifications are unverified. The AI must disclose its automated role if asked.');
 add('CATALOG',/catalog|catálogo|website|目录|官网|كتالوج/i,'Share the exact official catalog, category or selected product link available in the evidence. Do not claim attachments or photos have been sent before delivery succeeds.');
 return all?out:out.slice(0,3);
}
