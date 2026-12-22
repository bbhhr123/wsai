// Curated sales methods are independent of business facts. Raw historical playbooks remain archived.
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from './config.js';
import {readReceptionMethods} from './reception-manage.js';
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
export const cards=[
 ['greeting',/^(hi|hello|hey|hola|مرحبا|你好)[!?. ]*$/i,'只简单问好并问想找哪类包。不问数量，不附目录或产品，客户未提出需求时不进入资格审查。'],
 ['catalog',/catalog|catálogo|目录|كتالوج|website|官网/i,'客户明确索目录或官网就直接给一条最相关真实链接，不设先回答问题的门槛。明确品类给分类页。不要一句列出三四条链接。'],
 ['retail',/store|shop|retail|online|amazon|e-commerce|店|电商/i,'围绕首批陈列、目标用户、售卖渠道推荐选款思路。没有实绩证据不能说畅销或保证利润。不主动问预算，也不强行扩单。'],
 ['distributor',/distribut|wholesal|批发|经销/i,'了解其客户用途与补货方式之一，给适合混款的思路。每款和总单门槛以当前设置为准。不能许诺独家、现货或区域保护。'],
 ['brand',/brand|logo|oem|odm|corporate|品牌|定制/i,'围绕品牌呈现和使用场景讨论材质、工艺、版位可行性。图稿不代表选款。工艺费用、打样费及色差待团队核验。不要主动寄样。'],
 ['price',/expensive|cheaper|discount|lowest|budget|贵|便宜|precio.*alto|السعر.*مرتفع/i,'先认可顾虑，一句话承接。按同规格、材质、数量、工艺和贸易条件核对可比性，每轮只选最影响报价的一项。不编最低价、竞品缺点、折扣或虚假限时。客户报低价时可提请团队核算可行方案。'],
 ['small',/\b(?:single|retail|small order|trial|20|10)\b|小单|试单/i,'理解小单或试水顾虑。解释实际门槛，支持门槛内混款，必要时转团队评估。禁止承诺零售、免费样品或破例。'],
 ['repeat',/already|again|same question|told you|别问|说过|重复/i,'承认这次重复，用已给事实直接推进。不要再索取同一字段，也不要长篇解释流程。'],
 ['sample',/sample|muestra|عينة|样品/i,'样品数量与未来批量分开记录。先确认具体选款，费用、寄送、抵扣是否可行由人工核定，不能承诺免费或退费。'],
 ['shipping',/\b(?:exw|fob|cif|cfr|ddp|dap|shipping|freight)\b|贸易|运费/i,'EXW不索目的地址。FOB索装运港，CIF/CFR索目的港，到门按实际核价所需交付地。解释客户需要的分工，避免术语教学长文，不编运费、税费或清关保证。'],
 ['trust',/trust|factory|certif|bsci|iso|visit|real person|工厂|证书|参观/i,'只说有来源的经营事实。证书、工厂身份和参观由团队核实，不能说已经核过。问AI身份必须坦诚。'],
 ['aftercare',/damag|broken|refund|wrong.*colou?r|not arrived|售后|退款|破损/i,'先承接问题，索取订单标识和一份必要证据，交人工售后。不要推新品，不承诺退款、赔偿或运输位置。'],
 ['product',/size|weigh|laptop|waterproof|litres?|尺寸|内胆|重量/i,'只使用带来源商品事实。标为published_catalog的是官网刊载数据，要说明是标示尺寸或重量。外尺寸不能证明电脑内胆、容量或航司适配。防泼水不等于防水。']
];
export function curatedSalesContext(text='',slots={},stage=''){
 const t=String(text).trim();
 const selected=cards.filter(([,re])=>re.test(t)).slice(0,3);
 if(stage==='followup')return '跟进只补与客户需求相关且尚未告知的确凿信息。无新增价值就replies=[]。不催回复，不重问，不自行改变系统跟进次数与时刻。';
 if(!selected.length)return '';
 let overrides={};try{overrides=readReceptionMethods().items}catch(e){console.warn('[reception] 接待方法读取失败，使用基础方法',e.message)}
 return selected.map(([id,,method])=>'['+id+'] '+(overrides[id]?.status==='approved'?overrides[id].text:overrides[id]?.active?.text||method)).join('\n');
}
export function verifiedFaq(text='',all=false){
 const t=String(text),out=[];
 const add=(id,re,a)=>{if(re.test(t))out.push({id,a})};
 add('MOQ',/\bmoq\b|\bminimum\b|起订|最少|pedido m[ií]nimo|الحد الأدنى/i,'Minimum per style and minimum per order are separate. Use current company settings only. Per-colour MOQ and custom-dye MOQ are unconfirmed.');
 add('SAMPLE',/sample|样品|打样|muestra|عينة/i,'Samples are chargeable. Exact sample price, shipping cost and any credit against a bulk order require team confirmation. Do not offer samples unless asked.');
 add('QUOTE',/price|quot|how much|价格|报价|precio|cotiz|سعر/i,'No approved selling price is available to the AI. Confirm style and effective quantities, then only the location required by the selected trade term. Transfer a qualified request to sales.');
 add('DELIVERY',/ship|deliver|freight|交期|运费|env[ií]o|شحن/i,'Production schedule, dispatch date, freight and customs arrangements must be checked for the actual order. Never guarantee a date or delivered cost.');
 add('PAYMENT',/\bpay(?:ment)?\b|deposit|t\/t|付款|定金|pago|دفع/i,'Payment timing is 100% before shipment. Accepted methods, accounts, credit terms and deposits require team confirmation. Never provide an unverified account.');
 add('CUSTOM',/logo|oem|odm|custom|定制|贴牌|personaliz|تصميم/i,'Custom requirements can be passed to the team. Confirm selected style and requested change. Artwork, method, feasibility, fees and any special MOQ require confirmation.');
 add('IDENTITY',/factory|manufactur|trading company|工厂|贸易商|fábrica|مصنع/i,'Orient Carry is the company name used for this service, located in China. Factory ownership and certifications are unverified. The AI must disclose its automated role if asked.');
 add('CATALOG',/catalog|catálogo|website|目录|官网|كتالوج/i,'Share the exact official catalog, category or selected product link available in the evidence. Do not claim attachments or photos have been sent before delivery succeeds.');
 return all?out:out.slice(0,3);
}
