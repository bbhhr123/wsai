// Curated sales methods are independent of business facts. Raw historical playbooks remain archived.
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from './config.js';
import {readReceptionMethods} from './reception-manage.js';
import {reviewRulesContext, fusedHistoryContext, isSafeRuleLine} from './reception-review.js';
import {loadSalesPlaybook, loadIndustryPlaybook} from './kb.js';
import {scoreRuleCards} from './rulecards.js';

// v0.7.45：把此前未接入的 56 条技能方法论（skill_methodology_v9）与行业术语/对话技巧按相关性低优先级接入同一条接待链路
const NOTE_STOP = new Set(['the', 'and', 'for', 'you', 'your', 'with', 'this', 'that', 'are', 'can', 'what', 'how', 'have', 'has', 'was', 'were', 'not', 'but', 'from', 'they', 'them', 'our', 'its', 'please', 'need', 'want', 'price', 'good', 'very', 'will', 'would', 'could', 'should', 'about', 'there', 'here', 'when', 'which', 'who', 'why', 'all', 'any', 'one', 'two']);
function noteTokens(value) {
  const low = String(value || '').toLowerCase();
  const set = new Set();
  for (const w of low.match(/[a-z0-9]{3,}/g) || []) if (!NOTE_STOP.has(w)) set.add(w);
  for (const seg of low.match(/[\u4e00-\u9fff]+/g) || []) for (let i = 0; i < seg.length - 1; i++) set.add(seg.slice(i, i + 2));
  return set;
}
function topMatchedNotes(items, text, { limit = 2, budget = 260, minScore = 2 } = {}) {
  const t = String(text || '').trim();
  if (!t) return '';
  const q = noteTokens(t);
  if (!q.size) return '';
  const scored = [];
  for (const raw of items || []) {
    const s = typeof raw === 'string' ? raw : String(raw?.text || raw?.tip || raw?.rule || '').trim();
    if (!s) continue;
    const toks = noteTokens(s);
    let sc = 0;
    for (const w of q) if (toks.has(w)) sc += w.length >= 4 ? 2 : 1;
    if (sc >= minScore) scored.push({ s, sc });
  }
  scored.sort((a, b) => b.sc - a.sc);
  const out = [];
  let used = 0;
  for (const { s } of scored) {
    if (out.length >= limit) break;
    const line = '- ' + s.slice(0, 220);
    if (used + line.length + 1 > budget) continue;
    if (!isSafeRuleLine(line)) continue;
    out.push(line);
    used += line.length + 1;
  }
  return out.join('\n');
}
function extraMethodologyContext(t, slots, stage, limit = 1) {
  try {
    const pb = loadSalesPlaybook();
    const r = scoreRuleCards(pb, t, slots || {}, stage || '');
    const lines = (r.lines || []).map(String).filter(isSafeRuleLine).slice(0, limit);
    return lines.map((l) => String(l).replace(/^-\s*/, '').slice(0, 180)).join('；');
  } catch { return ''; }
}
function industryNotesContext(t, limit = 1) {
  try {
    const ind = loadIndustryPlaybook();
    const pool = [...(ind.product_card_policy || []), ...(ind.dialogue_tips || []), ...(ind.glossary || [])];
    return topMatchedNotes(pool, t, { limit }).replace(/^-\s*/gm, '').replace(/\n+/g, '；').slice(0, 240);
  } catch { return ''; }
}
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
 // 批次1：旧库复盘规则按相关性低优先级接入；知识库融合：通用历史库+行业库全部章节统一检索、低优先级参考沟通方法。
 const review=reviewRulesContext(t,stage);
 const fused=fusedHistoryContext(t,stage,{maxLines:review?2:3,budget:460});
 if(!methods&&!review&&!fused)return '';
 const base=[
  methods,
  review?'复盘补充规则（优先级低于核准事实与政策，仅借鉴沟通方法，样例数字不能当政策）：\n'+review:'',
  fused?'融合知识库参考（历史通用库+行业库，优先级低于核准政策与最新复盘规则，仅借鉴沟通方法与表达，样例数字不能当政策）：\n'+fused:'',
 ].filter(Boolean).join('\n');
 // v0.7.45：技能方法论 56 条（规则卡评分）按相关性补充；行业术语/技巧在融合检索未命中时兜底。
 // 严格沿用原有 3 行方法预算：3 张方法卡已占满时不再注入；未占满时用剩余空间补 1 行补充参考，绝不挤占方法卡与复盘规则。
 const methodLines=methods?methods.split('\n').filter(Boolean).length:0;
 if(methodLines>=3)return base;
 const extra=[];
 const skill=extraMethodologyContext(t,slots,stage,1); if(skill)extra.push(skill);
 if(!fused){const notes=industryNotesContext(t,1); if(notes)extra.push(notes);}
 if(!extra.length)return base;
 return base+'\n补充参考（低优先级，仅借鉴沟通方法与行业表达，样例数字不能当政策）：'+extra.join('；');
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
 add('IDENTITY',/factory|manufactur|trading company|工厂|贸易商|fábrica|مصنع/i,'Orient Carry is the company name used for this service, located in China. It is a bag supplier and export partner working with partner factories; do not claim own factory ownership. Certifications, client cases, capacity and factory visits require team verification. If asked whether you are AI/robot, disclose the automated assistant role and offer human takeover.');
 add('CATALOG',/catalog|catálogo|website|目录|官网|كتالوج/i,'Do not send catalog/category links before the customer says what kind of bag they want. If the customer asks for catalog/photos/design without naming a kind, ask one light question about bag type or use first (never ask which catalog style they like before a link was sent). After the customer answers the kind, share the single best matching official category link and 1-2 real photos, then ask one light question (quantity/style/use). Never repeat the same link or send links when the customer only says thanks/ok.');
 return all?out:out.slice(0,3);
}
