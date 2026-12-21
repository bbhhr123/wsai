// 知识库检索：从 data/kb/kb.json（官网产品目录 + 分类/产品链接 + 产品图 + FAQ）取与当前对话相关的片段
// 纯本地检索（不调用外部服务、不把整个知识库塞给模型）；绝不包含价格/交期数据
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { scoreRuleCards } from './rulecards.js';

const KB_FILE = process.env.WSAI_KB_FILE || path.join(ROOT, 'data', 'kb', 'kb.json');
const PLAYBOOK_FILE = process.env.WSAI_PLAYBOOK_FILE || path.join(ROOT, 'data', 'kb', 'sales_playbook.json');
const INDUSTRY_DIR = path.join(ROOT, 'data', 'kb', 'industry');
let playbookCache = { mtime: 0, data: null };
let industryCache = { key: '', mtime: 0, data: null };

/** 网页端修改知识库后显式清空缓存，避免同一毫秒内连续保存导致旧缓存残留 */
export function invalidatePlaybookCache() {
  playbookCache = { mtime: 0, data: null };
  industryCache = { key: '', mtime: 0, data: null };
}

function activeIndustryKey() {
  return String(process.env.WSAI_INDUSTRY || 'bags').toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'bags';
}

/** 行业技能库（箱包/羊绒等可替换）：独立文件 data/kb/industry/<key>.json，不影响通用销售谈判库 */
export function loadIndustryPlaybook(key = '') {
  const k = key || activeIndustryKey();
  const file = (process.env.WSAI_INDUSTRY_FILE && (!key || k === activeIndustryKey()))
    ? process.env.WSAI_INDUSTRY_FILE
    : path.join(INDUSTRY_DIR, `${k}.json`);
  try {
    const st = fs.statSync(file);
    if (!industryCache.data || industryCache.key !== k || industryCache.mtime !== st.mtimeMs) {
      industryCache = { key: k, mtime: st.mtimeMs, data: JSON.parse(fs.readFileSync(file, 'utf8')) };
    }
    return industryCache.data;
  } catch {
    if (!industryCache.data || industryCache.key !== k) {
      industryCache = { key: k, mtime: 0, data: { industry: k, name: '', glossary: [], dialogue_tips: [], product_card_policy: [], review_rules: [] } };
    }
    return industryCache.data;
  }
}

export function industryProfileInfo() {
  const ind = loadIndustryPlaybook();
  return {
    key: ind.industry || activeIndustryKey(),
    name: ind.name || '',
    version: ind.version || '',
    updatedAt: ind.updatedAt || '',
    reviewRules: Array.isArray(ind.review_rules) ? ind.review_rules.length : 0,
    glossary: Array.isArray(ind.glossary) ? ind.glossary.length : 0,
    dialogueTips: Array.isArray(ind.dialogue_tips) ? ind.dialogue_tips.length : 0,
  };
}

export function loadSalesPlaybook() {
  try {
    const st = fs.statSync(PLAYBOOK_FILE);
    if (!playbookCache.data || playbookCache.mtime !== st.mtimeMs) {
      playbookCache = { mtime: st.mtimeMs, data: JSON.parse(fs.readFileSync(PLAYBOOK_FILE, 'utf8')) };
    }
    return playbookCache.data;
  } catch {
    if (!playbookCache.data) playbookCache.data = { version: '', title: '', core: [], discovery: {}, catalog_policy: [], objections: {}, followup: [], whatsapp: [] };
    return playbookCache.data;
  }
}

export function salesPlaybookStats() {
  const pb = loadSalesPlaybook();
  const sections = [
    'core', 'discovery', 'buyer_types', 'catalog_policy', 'quote_policy', 'oem_custom',
    'objections', 'negotiation', 'trade_terms', 'trust', 'followup', 'whatsapp',
    'market_notes', 'scenarios', 'compliance', 'do_not', 'soho_playbook', 'pain_points', 'discovery_spin',
    'negotiation_playbook', 'buyer_psychology', 'objection_frameworks', 'followup_angles', 'moq_policy',
    'sample_policy', 'discovery_advanced', 'negotiation_tactics_v7', 'objection_playbook_v7', 'whatsapp_sales_v7',
    'closing_playbook', 'followup_cadence', 'cross_culture_v7', 'soho_advanced_v7', 'sales_mindset_v7',
    'dialogue_principles_v8', 'why_we_ask_v8', 'negotiation_dialogues_v8', 'price_objection_v8',
    'discovery_questions_v8', 'closing_dialogues_v8', 'followup_playbook_v8', 'payment_trust_v8',
    'trade_terms_v8', 'whatsapp_dialogues_v8', 'distributor_brand_v8', 'buyer_psychology_culture_v8',
    'after_sales_growth_v8', 'ai_tone_guard_v8', 'skill_methodology_v9', 'review_rules',
  ].filter((k) => pb[k] && Object.keys(pb[k]).length).length;
  const ind = loadIndustryPlaybook();
  const indSections = ['glossary', 'dialogue_tips', 'product_card_policy', 'review_rules'].filter((k) => ind[k] && Object.keys(ind[k]).length).length;
  let bytes = 0; try { bytes = fs.statSync(PLAYBOOK_FILE).size; } catch {}
  const industry = industryProfileInfo();
  return { loaded: !!pb.version, version: pb.version || '', updatedAt: pb.updatedAt || '', title: pb.title || '', sections: sections + indSections, bytes, sources: (pb.sources || []).length + ((ind.sources || []).length ? 1 : 0), reviewRules: Array.isArray(pb.review_rules) ? pb.review_rules.length : 0, industry };
}

const OBJECTION_TRIGGERS = {
  price: /price|expensive|cheap|discount|cost|how much|precio|caro|prix|cher|سعر|цена|дорого|贵|价格|报价|比价|discount/i,
  thinking: /think|consider|later|maybe|tomorrow|考虑|再想|晚点|回头/,
  sample: /sample|打样|样品|muestra|échantillon/i,
  trust: /factory|trading company|scam|trust|real|verify|who are you|工厂|贸易商|真实|信任|靠谱/,
  competitor: /competitor|other supplier|another supplier|别的|同行|别家|other factory/i,
  moq: /\bmoq\b|minimum|起订|多少件|pedido m[ií]nimo/i,
  shipping: /ship|freight|delivery|fob|cif|ddp|dap|exw|运费|物流|发货|env[ií]o|livraison|شحن|доставк/i,
  quality: /quality|inspection|inspect|qc|test report|质量|验货|质检|检验/,
  delay: /delay|late|urgent|rush|when.*(ship|deliver|finish)|交期|催单|多久|加急/,
  payment: /payment|\bpay\b|deposit|t\/t|l\/c|付款|定金|账期/,
};
const SCENARIO_TRIGGERS = [
  ['personal_buyer', /\bpersonal\b|myself|own use|个人|自用/i],
  ['oem_design', /\boem\b|\bodm\b|logo|private label|custom|design|贴牌|定制|设计/i],
  ['sample_request', /sample|打样|样品|muestra|échantillon/i],
  ['moq_question', /\bmoq\b|minimum order|起订|多少件|pedido m[ií]nimo/i],
  ['shipping_cost', /shipping|freight|fob|cif|ddp|dap|exw|运费|物流|到岸价/i],
  ['competitor_cheaper', /cheaper|competitor|other supplier|另一家|别家|比价/i],
  ['quality_trust', /quality|inspection|scam|factory|trust|质量|验货|工厂|真实/i],
  ['thinking_later', /think about|consider|later|tomorrow|考虑|再看看|晚点/i],
  ['quote_all_ready', /i'?ll (pay|order)|confirm the order|place the order|下单|确认订单/i],
  ['price_before_style', /price|quotation|quote|how much|cost|报价|多少钱|单价|价格/i],
  ['vague_info_request', /more info|details|interested|information|了解一下|详情/i],
  ['catalog_qualified', /catalog|catalogue|目录|brochure|website|官网/i],
  ['first_inquiry_ad', /\b(hello|hi|hey)\b|good (morning|afternoon|evening)|你好|在吗/i],
  ['small_trial_order', /\bsmall order\b|\btrial order\b|\bfirst order\b|\btest order\b|\bstart(ing)? (a )?(store|shop|business)\b|\bnew (store|shop|brand)\b|试单|小单|先拿一点|先试试|第一次(进|订|拿)货/i],
];
function pickScenarioList(pb, hay, slots) {
  const sc = pb.scenarios || {};
  const keys = [];
  for (const [key, re] of SCENARIO_TRIGGERS) {
    if (!sc[key] || !re.test(hay)) continue;
    if (key === 'catalog_qualified' && !(Number(slots.qty_num) > 0 || slots.product)) continue;
    keys.push(key);
    if (keys.length >= 2) break;
  }
  if (!keys.length && slots && String(slots.role || '') === 'personal' && sc.personal_buyer) keys.push('personal_buyer');
  return keys;
}
function pushUnique(out, label, lines, max = 2) {
  if (!Array.isArray(lines) || !lines.length) return;
  for (const line of lines.slice(0, max)) out.push(`${label}${line}`);
}
// v8 谈判对话场景路由：按客户当前话里的信号只挑最相关的一条，避免把整库塞进提示词
const DIALOGUE_RULES_V8 = [
  [/price|expensive|cheap|discount|budget|cheaper|贵|价格|优惠|折扣|预算|比价/i, /嫌贵|别家|预算|折扣/],
  [/free sample|免费样品/i, /免费样品/],
  [/trust|payment|scam|\bpay\b|付款|骗|定金|账期/i, /付款安全/],
  [/shipping|freight|运费|物流/i, /运费/],
  [/think|consider|later|考虑|再想|晚点|回头/i, /考虑/],
  [/already have|other supplier|another supplier|现有|已有|供应商|同行/i, /供应商/],
  [/quality|质量|做工|验货/i, /质量/],
  [/small|trial|试单|小单|start small/i, /试单/],
  [/catalog|目录|更多款|more styles/i, /目录/],
  [/no reply|ignored|不回|没回|已读/i, /已读不回/],
  [/discount|折扣|优惠/i, /折扣/],
  [/urgent|rush|how soon|交期|催|多久/i, /交期/],
  [/why.*(?:ask|need|want)|why do you need|为什么|干嘛要|要这些|问这个/i, /反复问/],
];
function pickDialogueV8(pb, hay, seed) {
  const all = pb.negotiation_dialogues_v8 || [];
  if (!all.length) return null;
  for (const [hayRe, sceneRe] of DIALOGUE_RULES_V8) {
    if (!hayRe.test(hay)) continue;
    const hits = all.filter((d) => sceneRe.test(String(d.scene || '')));
    if (hits.length) return hits[seed % hits.length];
  }
  return null;
}

// 用词边界避免 waterproof 等误触发样品规则；同时兼容中/西/法/俄/阿常见“样品/打样”
const SAMPLE_MENTION_RE = /\bsamples?\b|\bsampling\b|打样|样品|寄样|索样|muestra|échantillon|образец|عينة/i;
const ASKS_MOQ_RE = /\bmoq\b|minimum\s*(?:order|quantity)|起订量|起订/i;

// 复盘规则按当前意图相关性选取：总上下文硬预算 5600 字，复盘规则最多占 1500 字；
// 未选中的规则仍保存在知识库，换到相关话题会重新命中，避免每轮无脑注入全部 41 条导致提示词暴涨。
const TOTAL_CTX_LIMIT = 5600;
const REVIEW_CTX_BUDGET = 1500;
const REVIEW_STOP_WORDS = new Set(['the', 'and', 'for', 'you', 'are', 'can', 'our', 'with', 'this', 'that', 'have', 'your', 'from', 'what', 'how', 'not', 'but', 'please', 'need', 'want', 'about', 'just', 'will', 'would', 'could', 'should', 'they', 'them', 'their', 'there', 'here', 'when', 'then', 'than', 'into', 'also', 'only', 'more', 'most', 'some', 'any', 'all', 'very', 'too', 'out', 'its', 'was', 'were', 'been', 'being', 'has', 'had', 'does', 'did', 'doing', 'one', 'two', 'get', 'got', 'send', 'make']);
const REVIEW_SYNONYM_BRIDGES = [
  [/sample|sampling|muestra|échantillon|образец|عينة|样品|打样|寄样|索样/i, ['样品', 'sample', '打样', '寄样']],
  [/catalog|catalogue|brochure|director|cat[aá]logo|目录|画册|网站|官网/i, ['目录', 'catalog', '画册', '链接']],
  [/\bmoq\b|minimum\s*(?:order|quantity)|起订|起订量/i, ['moq', '起订', '起订量', '最低订量']],
  [/price|pricing|cost|budget|expensive|cheap|discount|quote|quotation|rate|offer|价格|报价|多少钱|预算|便宜|贵|优惠|折扣|单价/i, ['价格', '报价', '预算', '嫌价格高', '最便宜', '便宜', '单价']],
  [/picture|photo|image|pics?\b|show\s*me|pitcher|图片|照片|产品图|款式图/i, ['图片', '产品卡片', '产品页链接', '款']],
  [/follow.?up|no\s*reply|cold|silent|still\s*waiting|later|跟进|回访|没回|未回复|沉默|明天|晚点/i, ['跟进', '未回复', '沉默', '未来再聊', '回复', '一天']],
  [/\bhi\b|\bhello\b|greeting|问候|打招呼/i, ['hello', '问候', '问候语', '首轮']],
  [/brand|oem|odm|logo|private\s*label|custom|品牌|贴牌|定制/i, ['品牌', 'oem', 'odm', 'logo', '定制']],
  [/shipping|ship|freight|delivery|cif|fob|ddp|dap|exw|20ft|40ft|container|fcl|运费|物流|货柜|整柜|贸易术语/i, ['运费', '贸易术语', '整柜', '装柜', '物流']],
  [/payment|deposit|trust|scam|t\/t|付款|定金|尾款|信任|被骗/i, ['付款', '定金', '信任', '付款方式']],
  [/replica|counterfeit|fake|仿牌|假货/i, ['仿牌', 'replica', 'counterfeit']],
  [/guest\s*post|link\s*building|seo|crypto|loan|promotion|招聘|加盟|代理|推销|非买家/i, ['非买家', '推销', 'guest posting', '招聘', '加盟']],
  [/leather|genuine|真皮|皮革|pu\b/i, ['真皮', 'leather', 'genuine', 'pu']],
  [/quality|defect|inspection|qc|质量|品质|质检|验货/i, ['质量', 'good quality', '质检', '验货']],
  [/human|takeover|manual|人工|接管/i, ['人工', '接管', '人工接管']],
];
function reviewTokens(s) {
  const out = new Set();
  const low = String(s || '').toLowerCase();
  for (const m of low.matchAll(/[a-z0-9]{2,}/g)) {
    const w = m[0];
    if (REVIEW_STOP_WORDS.has(w)) continue;
    out.add(w);
    if (w.length > 3 && w.endsWith('s')) out.add(w.slice(0, -1));
  }
  const cjk = low.replace(/[^\u4e00-\u9fff]+/g, ' ').trim();
  for (const seg of cjk.split(/\s+/)) {
    if (seg.length === 1) out.add(seg);
    for (let i = 0; i < seg.length - 1; i++) out.add(seg.slice(i, i + 2));
  }
  return out;
}
function reviewQueryTokens(text, stage) {
  const low = String(text || '').toLowerCase();
  const tokens = reviewTokens(low);
  for (const [re, words] of REVIEW_SYNONYM_BRIDGES) {
    if (!re.test(low)) continue;
    for (const w of words) {
      tokens.add(w);
      for (const t of reviewTokens(w)) tokens.add(t);
    }
  }
  if (stage === 'followup') for (const w of ['跟进', '未回复', '沉默', '回复', '上限']) tokens.add(w);
  if (stage === 'new') for (const w of ['hello', '问候', '首轮', '目录']) tokens.add(w);
  return tokens;
}
function selectReviewRules(pb, ind, queryText, stage, budget = REVIEW_CTX_BUDGET) {
  const qTokens = reviewQueryTokens(queryText, stage);
  const labels = [
    [pb.review_rules, '- 复盘硬规则（通用销售/谈判）：', 'general'],
    [ind.review_rules, `- ${ind.name || '行业'}复盘规则：`, 'industry'],
  ];
  const items = [];
  let order = 0;
  for (const [rawList, label, scope] of labels) {
    const list = Array.isArray(rawList) ? rawList : [];
    list.forEach((x, idx) => {
      const raw = typeof x === 'string' ? x : (x && x.rule);
      const rule = String(raw || '').trim();
      if (!rule) return;
      const trimmed = rule.length > 220 ? rule.slice(0, 220) : rule;
      const metaText = typeof x === 'object' && x ? `${x.excerpt || ''} ${x.type || ''} ${x.scope || ''}` : '';
      const ruleTokens = reviewTokens(trimmed);
      const metaTokens = reviewTokens(metaText);
      let score = 0;
      for (const t of qTokens) {
        if (ruleTokens.has(t)) score += t.length >= 3 ? 3 : 1;
        else if (metaTokens.has(t)) score += 1;
      }
      const ts = Number(x?.ts) || 0;
      const sev = String(x?.severity || '').toLowerCase() === 'high' ? 1 : 0;
      items.push({ text: `${label}${trimmed}`, rule: trimmed, scope, score, ts, sev, order: order++, idx });
    });
  }
  // 相关性优先；同分时高风险优先、较新的复盘规则优先
  items.sort((a, b) => (b.score - a.score) || (b.sev - a.sev) || (b.ts - a.ts) || (b.idx - a.idx));
  // 若规则总量较小（如历史 QA 的 13 条短规则）则全部保留；否则按排序预算截取
  const picked = [];
  let used = 0;
  for (const it of items) {
    if (used + it.text.length + 1 > budget) continue;
    picked.push(it.text);
    used += it.text.length + 1;
  }
  return picked;
}

/** 按对话内容/阶段挑选销售方法片段，仅把最相关的片段注入系统提示词（不整库塞给模型，也不含价格/交期数据） */
export function buildSalesPlaybookContext(text = '', slots = {}, stage = '', opts = {}) {
  const pb = loadSalesPlaybook();
  const hay = `${text || ''} ${slots?.market || ''} ${slots?.product || ''} ${slots?.role || ''}`.toLowerCase();
  // 规则卡路由只吃“客户本轮原文/译文/图片识别”，不吃历史备注，避免旧备注里的“拒绝/嫌贵/过敏”污染当前轮
  const routeText = (opts && typeof opts.routeText === 'string') ? opts.routeText : text;
  const s = String(text || '').toLowerCase();
  const out = [];
  out.push(`【销售方法知识库：${pb.title || '外贸销售精英方法论'}】`);
  for (const line of (pb.core || []).slice(0, 8)) out.push(`- ${line}`);
  for (const line of (pb.do_not || []).slice(0, 4)) out.push(`- 红线：${line}`);
  const seedV8 = (String(text || '').length + Number(slots?.qty_num || 0) + 1) || 1;
  const pickV8 = (arr, offset = 0) => (Array.isArray(arr) && arr.length ? arr[(seedV8 + offset) % arr.length] : '');
  const asksWhyV8 = /why.*(?:ask|need|want|require)|why do you need|为什么要|干嘛要|问这些|要这些|问这个|为什么问/i.test(hay);
  const repeatV8 = asksWhyV8 || /(?:already|told you|again|repeat|same question)|不是说了|说了几次|怎么又|又问|重复问/i.test(hay);
  // v8 对话纪律优先注入：防复读/换角度解释原因/语气红线是客户反复追问时最关键的约束
  if (Array.isArray(pb.dialogue_principles_v8) && pb.dialogue_principles_v8.length) {
    out.push(`- 对话原则：${pickV8(pb.dialogue_principles_v8, seedV8)}`);
    if (repeatV8) out.push(`- 对话原则（反复问/必须换说法）：${pickV8(pb.dialogue_principles_v8, seedV8 + 4)}`);
  }
  if (Array.isArray(pb.ai_tone_guard_v8) && pb.ai_tone_guard_v8.length) out.push(`- 回复红线：${pickV8(pb.ai_tone_guard_v8, 2)}`);
  // v0.7.34 规则卡引擎（56 条技能方法论）：多语言概念归一 + 多意图同时召回 + 优先级/阶段评分 + 冲突/高风险门控
  // 纯本地计算，不调用模型；规则卡命中顺序为 需求→重点商机→买家心理→目标客户→合规话术，预算不足时尾段自动让位
  const routedV10 = scoreRuleCards(pb, routeText, slots || {}, stage);
  for (const line of routedV10.lines) out.push(line);
  if (process.env.WSAI_RULE_DEBUG === '1') {
    try {
      console.log('[rulecards]', JSON.stringify({ stage, concepts: routedV10.debug.concepts, flags: routedV10.debug.flags, cards: routedV10.debug.cards.map((c) => c.id), groups: routedV10.debug.groups }));
    } catch {}
  }
  const ind = loadIndustryPlaybook();
  if (Array.isArray(pb.whatsapp_dialogues_v8) && pb.whatsapp_dialogues_v8.length) out.push(`- WhatsApp 对话：${pickV8(pb.whatsapp_dialogues_v8, 3)}`);
  const cardPolicy = Array.isArray(ind.product_card_policy) && ind.product_card_policy.length ? ind.product_card_policy : (Array.isArray(pb.product_cards_v9) ? pb.product_cards_v9 : []);
  if (cardPolicy.length
      && /cheapest|lowest|budget|affordable|best\s*value|show\s*me|these\s+(?:\w+\s+){0,2}(?:styles?|bags?|handbags?|backpacks?)|photo|picture|image|pitcher|styles?|catalog|款式|图片|照片|最便宜|最低|预算|看看|目录/i.test(hay)) {
    for (const line of cardPolicy.slice(0, 3)) out.push(`- 产品卡片与兑现纪律（${ind.name || '行业'}）：${line}`);
  }
  if (Array.isArray(pb.buyer_psychology_culture_v8) && pb.buyer_psychology_culture_v8.length) out.push(`- 买家心理/文化：${pickV8(pb.buyer_psychology_culture_v8, 5)}`);
  if (asksWhyV8 && Array.isArray(pb.why_we_ask_v8) && pb.why_we_ask_v8.length) {
    out.push(`- 为什么收集信息：${pickV8(pb.why_we_ask_v8, 1)}`);
    out.push(`- 为什么收集信息（换个说法）：${pickV8(pb.why_we_ask_v8, 4)}`);
  }
  const dlgV8 = pickDialogueV8(pb, hay, seedV8);
  if (dlgV8) out.push(`- 谈判对话(${dlgV8.scene})：客户说“${dlgV8.customer}”；思路：${dlgV8.cn}；参考句（必须按客户语言自然改写，禁止原样复读）：${dlgV8.reply}`);
  // 样品硬规则优先判断：客户提到样品/打样/索样时绝不注入/强调 MOQ（除非客户逐字问 MOQ）
  const sampleMentioned = SAMPLE_MENTION_RE.test(hay);
  const asksMoqExplicit = ASKS_MOQ_RE.test(hay);
  pushUnique(out, '- 心态：', pb.sales_mindset_v7, 1);
  if (sampleMentioned) {
    for (const line of (pb.sample_policy || []).slice(0, 5)) out.push(`- 样品硬规则：${line}`);
  }
  // MOQ 硬规则：客户数量/款式组合明显达到或超过起订量时，不再重复强调 MOQ
  const moqPol = pb.moq_policy || [];
  if (moqPol.length && (!sampleMentioned || asksMoqExplicit)) {
    out.push(`- MOQ 硬规则：${moqPol[0]}`);
    const moqHay = `${hay} ${Number(slots?.qty_num) > 0 ? 'quantity ' + slots.qty_num : ''}`;
    if (/\bmoq\b|minimum\s*(?:order|quantity|\d)|\d+\s*(?:pcs|pc|pieces|units?|bags?|designs?|styles?)|qty|quantity|起订|数量|多少件|每款|订购/i.test(moqHay)) {
      for (const line of moqPol.slice(1, 5)) out.push(`- MOQ 规则：${line}`);
    }
  }
  // 客户痛点雷达与谈判/心理学：先抓住客户真正关心的风险，再推进
  const pp = pb.pain_points || {};
  pushUnique(out, '- 痛点雷达：', pp.core, 2);
  const painKeys = [
    ['price', /price|expensive|cheap|discount|budget|how much|cost|贵|价格|优惠|折扣|预算|比价|报价/i],
    ['quality', /quality|inspection|qc|defect|broken|stitch|material|质量|验货|质检|做工|材质/i],
    ['moq', /\bmoq\b|minimum|small order|trial order|起订|试单|小单/i],
    ['trust', /trust|scam|factory|real|verify|who are you|信任|靠谱|真实|工厂|骗子/i],
    ['custom', /\blogo\b|oem|odm|custom|design|packag|label|定制|贴牌|设计|logo|包装/i],
    ['shipping', /ship|delivery|freight|tracking|交期|物流|运费|发货|多久/i],
    ['communication', /late repl|no reply|slow|delay|慢|不回|拖延|没人/i],
  ];
  for (const [k, re] of painKeys) {
    if (re.test(hay) && pp.by_type?.[k]?.length) { pushUnique(out, `- 痛点(${k})：`, pp.by_type[k], 1); break; }
  }
  const spin = pb.discovery_spin || {};
  if (spin.rules?.length) pushUnique(out, '- 提问法：', spin.rules, 1);
  if (!/product|款式|model|design|logo|oem|quantity|qty|pcs|pieces|数量/i.test(hay) && (spin.situation?.length || spin.problem?.length)) {
    const q = [...(spin.problem || []), ...(spin.situation || [])][0];
    if (q) out.push(`- 可参考提问（改成客户语言、一次只问一个）：${q}`);
  }
  if (/negotiat|discount|cheaper|competitor|other supplier|expensive|budget|too much|best price|cheap|便宜|优惠|折扣|压价|比价|太贵|预算|同行/i.test(hay)) {
    pushUnique(out, '- 谈判策略：', pb.negotiation_playbook, 3);
  }
  if (/objection|but\b|worried|concern|afraid|scam|not sure|think about|考虑|担心|怕|犹豫|但是|不过/i.test(hay)) {
    pushUnique(out, '- 异议框架：', pb.objection_frameworks, 2);
  }
  pushUnique(out, '- 买家心理：', pb.buyer_psychology, 1);
  const soho = pb.soho_playbook || {};
  const isSmallBuyer = /small|trial|first order|test order|startup|new (store|shop|brand)|shopify|amazon|tiktok|instagram|facebook|dropship|e-?commerce|试单|小单|第一次|刚开始|创业|独立站|电商|新店/i.test(hay);
  pushUnique(out, '- 小SOHO销售原则：', soho.principles, isSmallBuyer ? 3 : 2);
  if (isSmallBuyer) {
    pushUnique(out, '- 小单/试单：', soho.small_trial_orders, 2);
    pushUnique(out, '- 信任建立：', soho.trust_without_factory, 1);
    pushUnique(out, '- 小SOHO谈判：', soho.negotiation_style, 1);
    pushUnique(out, '- 小SOHO边界：', soho.boundaries, 1);
  }
  const disc = pb.discovery || {};
  if (disc.order && disc.order.length) out.push(`需求诊断顺序：${disc.order.join(' → ')}（一次只问一个最关键的）`);

  const asksCatalog = /catalog|cat[aá]logo|目录|brochure|design|dise[nñ]o|设计|website|photo|picture|image|图|款式|oem|odm|logo/i.test(hay);
  // v7 谈判/异议模块优先注入（避免被后面的报价纪律长段挤出 4200 字预算）
  if (/price|expensive|cheap|discount|budget|how much|cost|best price|quote|quotation|cheaper|competitor|other supplier|贵|价格|报价|优惠|折扣|预算|比价|压价|最低价/i.test(hay)) {
    const nt = pb.negotiation_tactics_v7 || [];
    if (nt.length) {
      const seed = (String(text || '').length + Number(slots?.qty_num || 0)) % nt.length;
      out.push(`- 谈判战术：${nt[seed]}`);
      if (nt.length > 1) out.push(`- 谈判战术：${nt[(seed + 5) % nt.length]}`);
    }
    const po = pb.price_objection_v8 || [];
    if (po.length) {
      out.push(`- 价格异议：${pickV8(po, 2)}`);
      if (po.length > 1) out.push(`- 价格异议：${pickV8(po, 7)}`);
    }
  }
  if (/objection|but\b|worried|concern|afraid|scam|not sure|think about|consider|already have|supplier|cheaper|expensive|too much|考虑|担心|怕|犹豫|但是|不过|嫌贵|太贵|已读不回|不理|不回复/i.test(hay)) {
    const op = pb.objection_playbook_v7 || [];
    if (op.length) out.push(`- 异议应对话术：${op[(String(text || '').length + 3) % op.length]}`);
  }
  if (asksCatalog || stage === 'new') pushUnique(out, '', (pb.catalog_policy || []).slice(0, 4), 4);
  if (/quote|quotation|price|pricing|cost|how much|rate|offer|fob|cif|报价|价格|单价|多少钱|出厂价|运费/i.test(s)) {
    for (const line of (pb.quote_policy || []).slice(0, 7)) out.push(`- 报价纪律：${line}`);
  }
  if (disc.rules && disc.rules.length) pushUnique(out, '- ', disc.rules, 4);
  if (stage === 'new' || /catalog|more info|interested|details|first time|new supplier|目录|了解|详情|第一次/i.test(hay)) {
    const da = pb.discovery_advanced || [];
    if (da.length) out.push(`- 诊断提问：${da[(String(text || '').length + (Number(slots?.qty_num) || 0)) % da.length]}`);
    if (Array.isArray(pb.discovery_questions_v8) && pb.discovery_questions_v8.length) out.push(`- 诊断提问 v8：${pickV8(pb.discovery_questions_v8, 6)}`);
  }

  const matchedScenarios = pickScenarioList(pb, hay, slots || {});
  for (const key of matchedScenarios) pushUnique(out, `- 场景(${key})：`, pb.scenarios?.[key], 1);

  const objTriggered = [];
  for (const [k, re] of Object.entries(OBJECTION_TRIGGERS)) {
    if (re.test(hay)) objTriggered.push(k);
  }
  // 客户只问价时价格异议也顺带注入（不要把所有异议整库塞入）
  for (const k of objTriggered.slice(0, 3)) {
    const lines = pb.objections?.[k];
    if (Array.isArray(lines) && lines.length) out.push(`- 异议处理(${k})：${lines[0]}`);
  }
  if (/discount|best price|cheaper|budget|target price|negotiat|便宜|优惠|折扣|预算/i.test(s)) {
    pushUnique(out, '- 谈判：', pb.negotiation, 3);
  }
  if (/i'?ll (pay|order)|confirm the order|place the order|ready to (order|buy|confirm)|let'?s (go ahead|start|proceed)|how to pay|send.*(pi|invoice)|下单|确认订单|怎么付款|开票/i.test(hay)) {
    pushUnique(out, '- 成交推进：', pb.closing_playbook, 2);
    if (Array.isArray(pb.closing_dialogues_v8) && pb.closing_dialogues_v8.length) out.push(`- 成交对话：${pickV8(pb.closing_dialogues_v8, 8)}`);
  }
  const role = String(slots?.role || '').toLowerCase();
  const bt = pb.buyer_types || {};
  const bkeys = [];
  if (/already have my own brand|private label|my brand|品牌/.test(hay) && bt.brand) bkeys.push('brand');
  if (/amazon|shopify|ecommerce|e-commerce|online store|独立站|电商/.test(hay) && bt.ecommerce) bkeys.push('ecommerce');
  if (role === 'retailer' && bt.retailer) bkeys.push('retailer');
  if (role === 'dropship' && bt.dropship) bkeys.push('dropship');
  if (role === 'personal' && bt.personal) bkeys.push('personal');
  if ((role === 'wholesale' || !role) && !bkeys.length && /wholesale|importer|distributor|批发|进口商/.test(hay) && bt.wholesale) bkeys.push('wholesale');
  if (isSmallBuyer && bt.small_buyer && !bkeys.length) bkeys.push('small_buyer');
  if (/trader|trading company|贸易公司/.test(hay) && bt.trader) bkeys.push('trader');
  for (const k of [...new Set(bkeys)].slice(0, 2)) pushUnique(out, `- 买家类型(${k})：`, bt[k], 1);

  if (/\boem\b|\bodm\b|logo|private label|custom|packaging|design|贴牌|定制|设计|包装/.test(hay)) {
    pushUnique(out, '- 定制：', pb.oem_custom, 3);
  }
  if (/fob|cif|ddp|dap|exw|incoterm|shipping|freight|delivery|物流|运费|贸易术语|到岸价/.test(hay)) {
    pushUnique(out, '- 贸易术语：', pb.trade_terms, 3);
    if (Array.isArray(pb.trade_terms_v8) && pb.trade_terms_v8.length) out.push(`- 贸易术语概念：${pickV8(pb.trade_terms_v8, 9)}`);
  }
  if (/payment|deposit|t\/t|balance|how to pay|\bpay\b|trust|scam|付款|怎么付|定金|尾款|账期|信任|被骗|骗/i.test(hay)) {
    const pt = pb.payment_trust_v8 || [];
    if (pt.length) {
      out.push(`- 付款与信任：${pickV8(pt, 1)}`);
      if (pt.length > 1) out.push(`- 付款与信任：${pickV8(pt, 5)}`);
    }
  }
  if (/wholesale|distributor|dealer|reseller|private label|my brand|\bbrand\b|amazon|shopify|e-?commerce|批发|经销|代理|品牌|电商/i.test(hay)) {
    if (Array.isArray(pb.distributor_brand_v8) && pb.distributor_brand_v8.length) out.push(`- 渠道商/品牌商：${pickV8(pb.distributor_brand_v8, 3)}`);
  }
  if (/repeat order|reorder|re-order|order again|place.*order again|referral|refer a|after.?sales|complaint|feedback|复购|返单|补货|转介绍|售后|投诉/i.test(hay)) {
    if (Array.isArray(pb.after_sales_growth_v8) && pb.after_sales_growth_v8.length) out.push(`- 售后与复购：${pickV8(pb.after_sales_growth_v8, 4)}`);
  }
  if (/factory|trading company|scam|trust|real|verify|audit|report|certificat|工厂|认证|验厂|真实|信任/i.test(hay)) {
    pushUnique(out, '- 信任：', pb.trust, 2);
    pushUnique(out, '- 合规：', pb.compliance, 2);
  }
  const mn = pb.market_notes || {};
  const marketTriggers = [
    ['europe', /\b(eu|europe|germany|france|uk|britain|spain|italy|netherlands|poland)\b|欧洲|德国|法国|英国|西班牙/i],
    ['north_america', /\b(usa|u\.s\.|united states|america|canada|us market)\b|美国|加拿大|北美/i],
    ['middle_east', /\b(uae|dubai|saudi|qatar|kuwait|oman|middle east|riyadh|jeddah)\b|中东|迪拜|沙特|阿联酋/i],
    ['latin_america', /\b(mexico|m[eé]xico|brazil|brasil|chile|colombia|peru|argentina|latin)\b|拉美|墨西哥|巴西|智利/i],
    ['russia_cis', /\b(russia|russian|kazakhstan|uzbekistan|cis|moscow)\b|俄罗斯|俄语|哈萨克/i],
    ['southeast_asia', /\b(indonesia|vietnam|thailand|malaysia|philippines|singapore|southeast asia)\b|东南亚|印尼|越南|泰国/i],
    ['africa', /\b(nigeria|kenya|south africa|ghana|ethiopia|tanzania|africa)\b|非洲|尼日利亚|肯尼亚/i],
    ['south_asia', /\b(pakistan|india|bangladesh|nepal|sri lanka|karachi|lahore|islamabad|delhi|mumbai|dhaka)\b|巴基斯坦|印度|孟加拉|卡拉奇/i],
  ];
  let marketAdded = 0;
  let marketKey = '';
  for (const [key, re] of marketTriggers) {
    if (marketAdded >= 1) break;
    if (re.test(hay) && Array.isArray(mn[key])) { pushUnique(out, `- 市场(${key})：`, mn[key], 1); marketAdded++; marketKey = key; }
  }
  // 跨文化谈判：按买家地区只注入 1 条最相关经验（避免刻板印象，仅作沟通参考）
  if (!marketKey) {
    for (const [key, re] of marketTriggers) { if (re.test(hay)) { marketKey = key; break; } }
  }
  const cc = pb.cross_culture_v7 || {};
  if (marketKey && Array.isArray(cc[marketKey]) && cc[marketKey].length) {
    out.push(`- 跨文化沟通(${marketKey})：${cc[marketKey][(String(text || '').length) % cc[marketKey].length]}`);
  }
  if (isSmallBuyer) {
    const sa = pb.soho_advanced_v7 || [];
    if (sa.length) out.push(`- 小SOHO进阶：${sa[(String(text || '').length + 1) % sa.length]}`);
  }
  if (Array.isArray(pb.followup) && pb.followup.length) pushUnique(out, '- 跟进：', pb.followup, 2);
  if (stage === 'followup' || /follow.?up|still waiting|no reply|later|next week|跟进|回访|没回/i.test(hay)) {
    pushUnique(out, '- 跟进角度：', pb.followup_angles, 3);
    pushUnique(out, '- 跟进节奏：', pb.followup_cadence, 2);
    const fp = pb.followup_playbook_v8 || [];
    if (fp.length) {
      out.push(`- 跟进实战：${pickV8(fp, 2)}`);
      if (fp.length > 1) out.push(`- 跟进实战：${pickV8(fp, 6)}`);
    }
  }
  const waLines = pb.whatsapp || [];
  for (const line of waLines.slice(0, 5)) out.push(`- WhatsApp：${line}`);
  // 行业技能库只在实际涉及行业词/品类时按需注入少量术语与对话技巧（放在后段，提示词超预算时自动让位给核心销售规则）
  const gRoutes = [
    [/waterproof|water.?repellent|防水/i, /waterproof/i],
    [/leather|pvc|\bpu\b|genuine|真皮|皮革/i, /PU leather/i],
    [/oxford|polyester|nylon|canvas|fabric|material|面料|材质|牛津|帆布/i, /Oxford/i],
    [/logo|oem|odm|embroidery|screen print|custom|定制|贴牌|丝印|刺绣/i, /logo 工艺/i],
    [/sample|打样|样品/i, /sample =/i],
    [/\bmoq\b|minimum\s*order|起订/i, /MOQ =/i],
    [/packing|carton|cbm|packaging|包装|装箱|箱规/i, /packing =/i],
    [/inspection|\baql\b|\bqc\b|验货|质检/i, /inspection =/i],
    [/\bfob\b|\bcif\b|\bddp\b|\bdap\b|\bexw\b|trade\s*terms?|贸易术语/i, /trade terms/i],
    [/backpack|handbag|tote|crossbody|luggage|suitcase|wallet|\bbags?\b|背包|女包|箱包/i, /backpack =/i],
  ];
  const gList = Array.isArray(ind.glossary) ? ind.glossary : [];
  if (gList.length) {
    for (const [hayRe, itemRe] of gRoutes) {
      if (!hayRe.test(hay)) continue;
      const line = gList.find((x) => itemRe.test(x));
      if (line) out.push(`- ${ind.name || '行业'}术语/知识：${line}`);
      // 网页端新增/维护的术语排在末尾，命中行业话题时优先补充最新一条，避免新增内容永远不生效
      const latest = gList[gList.length - 1];
      if (latest && latest !== line) out.push(`- ${ind.name || '行业'}术语/知识：${latest}`);
      break;
    }
  }
  const tRoutes = [
    [/photo|picture|image|pitcher|show\s*me|these\s+(?:\w+\s+){0,2}(?:styles?|bags?|handbags?|backpacks?)|产品图|图片|照片/i, /picture|cheapest\/lowest/i],
    [/cheapest|lowest|discount|too\s*high|expensive|price|价格|便宜|折扣|贵/i, /压价/i],
    [/good\s*quality|high\s*quality|premium|质量|品质/i, /good quality/i],
    [/leather|真皮|皮革/i, /leather/i],
    [/waterproof|防水/i, /waterproof/i],
    [/logo|oem|odm|定制|贴牌/i, /logo\/OEM/i],
    [/sample|打样|样品/i, /样品/i],
    [/\bmoq\b|minimum\s*order|起订/i, /MOQ/i],
    [/packing|carton|packaging|包装|装箱/i, /包装\/装箱/i],
    [/catalog|best\s*sellers?|目录|热卖/i, /catalog/i],
    [/follow.?up|no\s*reply|still\s*interested|跟进|没回/i, /跟进/i],
    [/reference\s*(?:photo|picture|image)|参考图/i, /参考图/i],
  ];
  const tList = Array.isArray(ind.dialogue_tips) ? ind.dialogue_tips : [];
  if (tList.length) {
    for (const [hayRe, itemRe] of tRoutes) {
      if (!hayRe.test(hay)) continue;
      const line = tList.find((x) => itemRe.test(x));
      if (line) out.push(`- ${ind.name || '行业'}对话技巧：${line}`);
      const latest = tList[tList.length - 1];
      if (latest && latest !== line) out.push(`- ${ind.name || '行业'}对话技巧：${latest}`);
      break;
    }
  }
  // 样品优先：客户提样品且没直接问 MOQ 时，剔除上下文里其他 MOQ/起订量表述，避免模型被带偏去说起订量
  const sampleFilter = (line) => !(sampleMentioned && !asksMoqExplicit) || !/MOQ|minimum\s*order|起订/i.test(line) || /样品|sample/i.test(line);
  // 复盘规则按本轮意图相关性选取（最多 1500 字），并共用总 5600 字预算，避免线上 41 条复盘规则叠加后每轮 10k+ 字浪费额度
  const reviewQuery = `${typeof opts?.routeText === 'string' ? opts.routeText : text} ${slots?.market || ''} ${slots?.product || ''} ${slots?.role || ''} ${stage || ''}`;
  const reviewKept = selectReviewRules(pb, ind, reviewQuery, stage).filter(sampleFilter);
  const reviewBlockLen = reviewKept.reduce((a, x) => a + x.length + 1, 0);
  // 按整行截断，避免半句话；基础销售方法与复盘规则合计不超过 TOTAL_CTX_LIMIT（5600 字）
  // 命中场景的关键行前置，避免复盘规则占预算后把跨文化/贸易术语/行业术语技巧/样品/产品卡片/MOQ 等挤出上下文
  const rawLines = out.join('\n').split('\n').filter(sampleFilter);
  const PRIORITY_LINE_RE = /^- (?:跨文化沟通|贸易术语概念|.*术语\/知识|.*对话技巧|产品卡片与兑现纪律|样品硬规则|MOQ (?:硬)?规则|谈判战术|谈判对话|价格异议|异议应对话术|异议框架|异议处理(?:\([^)]*\))?|谈判策略|跟进实战|付款与信任|为什么收集信息|对话原则|成交对话)(?:\([^)]*\)|（[^）]*）)?：/;
  const headLine = rawLines[0] || '';
  const priorityLines = rawLines.slice(1).filter((line) => PRIORITY_LINE_RE.test(line));
  const restLines = rawLines.slice(1).filter((line) => !PRIORITY_LINE_RE.test(line));
  const lines = [headLine, ...priorityLines, ...restLines];
  const kept = [];
  let len = 0;
  const baseLimit = Math.max(200, TOTAL_CTX_LIMIT - reviewBlockLen);
  for (const line of lines) {
    if (len + line.length + 1 > baseLimit) {
      if (!kept.length) kept.push(line.slice(0, baseLimit));
      break;
    }
    kept.push(line);
    len += line.length + 1;
  }
  if (!reviewKept.length) return kept.join('\n');
  // 复盘规则放在标题后，确保高相关规则不被后段通用方法挤出
  const titleLine = kept[0] || '';
  return [titleLine, ...reviewKept, ...kept.slice(1)].join('\n');
}

let cache = { mtime: 0, kb: null };

export function loadKb() {
  try {
    const st = fs.statSync(KB_FILE);
    if (!cache.kb || cache.mtime !== st.mtimeMs) {
      cache = { mtime: st.mtimeMs, kb: JSON.parse(fs.readFileSync(KB_FILE, 'utf8')) };
    }
  } catch (e) {
    if (!cache.kb) cache.kb = { total: 0, categories: [], faq: [] };
  }
  return cache.kb;
}

const SITE_LANGS = ['en', 'es', 'fr', 'ar', 'ru'];
const DEFAULT_PATHS = {
  catalog: '/{lang}/products', categories: '/{lang}/categories', custom: '/{lang}/custom', quote: '/{lang}/quote',
  howItWorks: '/{lang}/how-it-works', faq: '/{lang}/faq', shipping: '/{lang}/shipping', contact: '/{lang}/contact',
  category: '/{lang}/c/{slug}', product: '/{lang}/p/{slug}',
};
function langPath(lang) {
  const l = String(lang || 'en').toLowerCase().slice(0, 2);
  return SITE_LANGS.includes(l) ? l : 'en';
}
function siteBase(kb) {
  const si = kb.siteInfo || {};
  const raw = String(si.baseUrl || si.domain || 'orientcarry.com').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}
/** 官网链接集合（按客户语言取 /en /es /fr /ar /ru 路径；全部来自官网真实路由） */
export function siteLinks(lang) {
  const kb = loadKb();
  const base = siteBase(kb);
  const l = langPath(lang);
  const paths = { ...DEFAULT_PATHS, ...(kb.siteInfo && kb.siteInfo.paths ? kb.siteInfo.paths : {}) };
  const fill = (tpl, slug = '') => `${base}${String(tpl || '').replace('{lang}', l).replace('{slug}', slug)}`;
  return {
    base, lang: l,
    catalog: fill(paths.catalog), categories: fill(paths.categories), custom: fill(paths.custom),
    quote: fill(paths.quote), howItWorks: fill(paths.howItWorks), faq: fill(paths.faq), shipping: fill(paths.shipping), contact: fill(paths.contact),
    category: (slug) => (slug ? fill(paths.category, slug) : ''),
    product: (slug) => (slug ? fill(paths.product, slug) : ''),
  };
}

// 品类关键词 → 官网分类 slug（/en/c/<slug>）；覆盖客户常用语种（英/西/法/阿/俄/葡/德/意/土/印尼/越/中）
const CATEGORY_HINTS = [
  ['backpacks', /backpack|daypack|rucksack|mochilas?|sac[s]? à dos|حقيبة ظهر|حقائب ظهر|рюкзак|mochila|rucksack|zaino|sırt çantası|tas punggung|ba lô|双肩|背包|户外包/i],
  ['womens-bags', /women'?s?\s*bags?|handbag|lady\s*bags?|ladies\s*bags?|purse|shoulder bag|bolsos? (de|para) mujer|bolso de mano|sac à main|حقيبة يد|حقائب نسائية|женская сумка|женские сумки|bolsa feminina|damenhandtasche|borsa donna|kadın çanta|tas wanita|túi xách nữ|女包|女士包/i],
  ['crossbody', /cross[- ]?body|bandolera|sac bandoulière|حقيبة كتف|кросс-боди|сумка через плечо|transversal|umhängetasche|tracolla|çapraz çanta|tas selempang|túi đeo chéo|斜挎/i],
  ['totes', /\btotes?\b|shopper|cabas|bolso tote|حقيبة توت|тоут|sacola tote|einkaufstasche|borsa tote|tote çanta|tas tote|túi tote|托特/i],
  ['clutches', /clutch|cartera de mano|pochette|كلاتش|клатч|bolsa de mão|abendtasche|pochette|clutch çanta|tas genggam|ví cầm tay|手拿包/i],
  ['travel', /travel|duffel|duffle|weekend bag|luggage|trolley|viaje|voyage|سفر|дорожн|viagem|reisetasche|viaggio|seyahat|perjalanan|du lịch|行李|旅行包|健身包/i],
  ['chest', /chest bag|sling|waist bag|fanny|pecho|poitrine|صدر|нагрудн|peito|brusttasche|göğüs|dada|ngực|胸包|腰包/i],
  ['mens', /men'?s?\s*bags?|briefcase|messenger|bolsos? (de|para) hombre|maletín|sac à main homme|رجالي|мужская|мужские|masculina|herren|borsa uomo|erkek çanta|tas pria|túi nam|男包|公文包/i],
  ['laptop', /laptop|portátil|ordinateur|لابتوب|ноутбук|notebook|computertasche|portatile|dizüstü|tas laptop|túi laptop|电脑包/i],
  ['school', /school bag|schoolbag|bolsa escolar|mochila escolar|cartable|sac à dos école|مدرسة|школьн|escolar|schultasche|zaino scuola|okul çantası|tas sekolah|cặp đi học|学生包|书包/i],
  ['kids', /\bkids?\b|children|child|niños?|enfant|أطفال|детск|crianças|kinder|bambini|çocuk|anak|trẻ em|儿童|小孩|宝宝包/i],
  ['mummy', /mummy|mom bag|mother bag|baby bag|diaper|maternal|maman|أمومة|мама|maternidade|wickeltasche|cambio|bebek çantası|tas ibu|túi mẹ|母婴|妈咪包/i],
];

// 多语言颜色 → 英文（用于匹配产品标题/颜色，如 "mochila negra" → black）
const COLOR_MAP = [
  ['black', /negro|negra|noir|noire|أسود|ч[её]рн|черн|preto|preta|schwarz|nero|nera|siyah|hitam|đen|黑色|黑/i],
  ['white', /blanco|blanca|blanc|blanche|أبيض|бел[ыа]|branco|branca|weiß|weiss|bianco|beyaz|putih|trắng|白色|白/i],
  ['red', /rojo|roja|rouge|أحمر|красн|vermelho|rot|rosso|kırmızı|merah|đỏ|红色|红/i],
  ['blue', /azul|bleu|bleue|أزرق|син[ияе]|голуб|blau|blu|mavi|biru|xanh|蓝色|蓝/i],
  ['green', /verde|vert|أخضر|зел[её]н|grün|verde|yeşil|hijau|xanh lá|绿色|绿/i],
  ['grey', /gris|grise|رمادي|сер[ыа]|cinza|grau|grigio|gri|abu-?abu|abú|灰色|灰/i],
  ['beige', /beige|crema|creme|بيج|бежев|bege|sand|krem|kem|米色|米白/i],
  ['brown', /marr[oó]n|caf[eé]|brun|brune|بني|коричнев|castanho|marrom|braun|marrone|kahverengi|coklat|cokelat|nâu|棕色|咖啡色/i],
  ['pink', /rosa|rose|وردي|розов|cor-de-rosa|rosa|pembe|pink|hồng|粉色|粉/i],
  ['purple', /morado|morada|violet|بنفسجي|фиолетов|фиолет|roxo|violet|mor|ungu|tím|紫色|紫/i],
  ['yellow', /amarillo|jaune|أصفر|жёлт|желт|amarelo|gelb|giallo|sarı|kuning|vàng|黄色|黄/i],
  ['orange', /naranja|orange|برتقالي|оранжев|laranja|laranja|orange|arancione|turuncu|oranye|cam|橙色|橙/i],
  ['navy', /navy|marino|azul marino|marine|كحلي|т[её]мно-син|темно-син|azul-marinho|marineblau|blu navy|lacivert|biru tua|xanh navy|藏青|深蓝/i],
  ['khaki', /khaki|caqui|kaki|كاكي|хаки|khaki|haki|卡其/i],
];
function normalizeColors(hay) {
  const s = String(hay || '');
  const extra = [];
  for (const [en, re] of COLOR_MAP) if (re.test(s)) extra.push(en);
  return extra.length ? `${s} ${extra.join(' ')}` : s;
}

const FAQ_KEYWORDS = [
  ['moq', /moq|minimum|最小起订|起订量|多少件|pedido m[ií]nimo|quantit[eé] minimum|الحد الأدنى|минимальн/i],
  ['sample', /sample|打样|样品|muestra|échantillon|عينة|образец|amostra/i],
  ['price', /price|cost|quote|quotation|how much|fob|报价|价格|多少钱|precio|cotizaci[oó]n|prix|devis|سعر|цена|pre[cç]o/i],
  ['shipping', /ship|delivery|freight|dhl|fedex|ddp|dap|fob|cif|运费|物流|发货|交期|env[ií]o|livraison|شحن|доставк|frete/i],
  ['payment', /pay|payment|t\/t|tt|deposit|l\/c|付款|定金|pago|paiement|دفع|оплат|pagamento/i],
  ['custom', /logo|oem|odm|private label|custom|brand|packag|design|定制|贴牌|包装|设计|personaliz|dise[nñ]o|personnalis|تصميم|бренд|дизайн/i],
  ['factory', /factory|manufacturer|trading|who are you|工厂|贸易商|f[aá]brica|usine|مصنع|фабрик/i],
  ['catalog', /catalog|catalogue|cat[aá]logo|website|brochure|directory|目录|网站|画册|كتالوج|каталог/i],
];

// 客户在要目录 / 设计 / 产品/图片：多语言意图识别
const CATALOG_INTENT_RE = /\bcatalog(?:ue)?\b|cat[aá]logo|كتالوج|каталог|\bbrochure\b|\bdirectory\b|\bwebsite\b|\bweb\s?site\b|p[aá]gina web|site web|موقع|сайт|网站|\bdesign\b|dise[nñ]o|dessin|تصميم|дизайн|\boem\b|\bodm\b|\blogo\b|\bprivate label\b|\bcustom\b|personaliz|personnalis|画册|目录|设计|贴牌|定制|款式|\bphotos?\b|\bpictures?\b|\bimages?\b|\bpics\b|fotos?|صور|фото|gambar|产品图|图片|照片|\bstyles?\b|\bmodels?\b|estilos?|modelos?|modèles|موديلات|модел/i;
const PRODUCT_ASK_RE = /(show|send|see|need|want|looking for|look for|find|recommend|do you have|have|browse).{0,30}\b(products?|styles?|models?)\b|(mu[eé]strame|enviar|enviarme|necesito|busco|recomiend|tienen).{0,30}(productos?|modelos?|estilos?)|(montre|envoyer|besoin|cherche|avez).{0,30}(produits?|modèles?)|(أرسل|عندي|أبحث|أريد).{0,20}(منتجات|موديلات)|(нужн|ищу|покаж|пришлите).{0,25}(товар|модел|продукт)|产品|款式|型号/i;
export function wantsCatalogOrDesign(text) {
  const s = String(text || '');
  return CATALOG_INTENT_RE.test(s) || PRODUCT_ASK_RE.test(s);
}

const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'you', 'your', 'are', 'can', 'how', 'what', 'this', 'that', 'have', 'need', 'want', 'please', 'send', 'show', 'some', 'any', 'about', 'from', 'our', 'his', 'her', 'its', 'not', 'but', 'all', 'bag', 'bags', 'price', 'cost', 'quote', 'shipping', 'moq', 'sample', 'samples', 'good', 'best', 'new', 'hot', 'cheap', 'bulk', 'wholesale', 'factory', 'china', 'design', 'catalog', 'catalogue', 'product', 'products', 'image', 'images', 'photo', 'photos', 'picture', 'pictures']);

function uniqBy(arr, keyFn, limit) {
  const seen = new Set();
  const out = [];
  for (const x of arr) {
    const k = keyFn(x);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
    if (out.length >= limit) break;
  }
  return out;
}

function matchCategories(kb, hay) {
  const hits = [];
  for (const [slug, re] of CATEGORY_HINTS) {
    if (!re.test(hay)) continue;
    const c = kb.categories.find((x) => x.slug === slug) || kb.categories.find((x) => String(x.name || '').toLowerCase().replace(/[^a-z]/g, '').includes(slug.replace(/[^a-z]/g, '')));
    if (c && !hits.includes(c)) hits.push(c);
  }
  return hits;
}

function queryWords(hay) {
  return [...new Set((String(hay || '').toLowerCase().match(/[a-z]{3,}/g) || []).filter((w) => !STOP_WORDS.has(w)))].slice(0, 12);
}

/** 款号规范化：只做大小写/空白与连字符变体归一，保留连字符本身（避免 ZYX-19033 与 ZYX-1903-3 互撞） */
function canonSku(v) {
  return String(v || '').normalize('NFKC').trim().toUpperCase().replace(/[‐‑‒–—−]/g, '-').replace(/\s+/g, '');
}
/** 提取客户原文里显式写出的款号/SKU（优先命中官网真实 SKU 表；另保留带连字符的未知款号用于未知款守卫） */
export function extractExplicitSkus(text) {
  const raw = String(text || '');
  const out = [];
  const seen = new Set();
  const push = (v) => { const t = String(v || '').toUpperCase(); if (t && !seen.has(canonSku(t))) { seen.add(canonSku(t)); out.push(t); } };
  const byCanon = new Map();
  for (const p of allProductsFlat()) { const c = canonSku(p.sku); if (c && !byCanon.has(c)) byCanon.set(c, String(p.sku || '').toUpperCase()); }
  for (const m of raw.matchAll(/[A-Za-z0-9][A-Za-z0-9_-]*/g)) {
    const tok = m[0].replace(/[-_]+$/g, '');
    const hit = byCanon.get(canonSku(tok));
    if (hit) push(hit);
  }
  for (const m of raw.matchAll(/\b(?=[A-Za-z0-9-]*[A-Za-z])(?=[A-Za-z0-9-]*\d)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+\b/g)) {
    const tok = m[0].toUpperCase();
    if (!byCanon.has(canonSku(tok))) push(tok); // 未知款号：保留给上层未知款守卫
  }
  return out;
}
/** 按款号精确查官网产品（大小写不敏感；保留连字符结构完全相等，禁止前缀/子串/去连字符碰撞命中） */
export function findProductBySkuExact(sku) {
  const k = canonSku(sku);
  if (!k) return null;
  const hit = allProductsFlat().find((p) => canonSku(p.sku) === k);
  return hit || null;
}

/** 按客户消息/已采集品类匹配最相关的 2~3 款产品（带真实产品页链接 + 产品图），用于回复与自动发图 */
export function findMatchingProducts(text, slots = {}, lang = 'en', limit = 3) {
  const kb = loadKb();
  const links = siteLinks(lang);
  const rawHay = `${text || ''} ${slots.product || ''}`.trim();
  if (!rawHay) return [];
  // 完整产品页 URL：直接按 /p/<slug> 精确取对应款
  const urlSlug = rawHay.match(/\/p\/([A-Za-z0-9-]+)/);
  if (urlSlug) {
    const hit = allProductsFlat().find((p) => String(p.slug || '').toLowerCase() === urlSlug[1].toLowerCase());
    if (hit) return [productView(hit, lang)];
  }
  // 精确款号优先：只要客户写了具体款号，就只认完全匹配的那一款；查不到返回空（交给未知款守卫，绝不拿同品牌近似款顶替）
  const explicitSkus = extractExplicitSkus(rawHay);
  if (explicitSkus.length) {
    const exact = [];
    for (const sku of explicitSkus) {
      const p = findProductBySkuExact(sku);
      if (p && !exact.some((x) => x.sku === p.sku)) exact.push(p);
    }
    // 若显式 token 其实是产品 slug（如 xinyufei-309-backpack），按 slug 精确兜底，不当成未知款号
    if (!exact.length) {
      for (const m of rawHay.matchAll(/[A-Za-z0-9][A-Za-z0-9_-]*/g)) {
        const tok = m[0].toLowerCase();
        const hit = allProductsFlat().find((p) => String(p.slug || '').toLowerCase() === tok);
        if (hit && !exact.some((x) => x.sku === hit.sku)) exact.push(hit);
      }
    }
    return exact.slice(0, limit).map((p) => productView(p, lang));
  }
  const hay = normalizeColors(rawHay);
  const words = queryWords(hay);
  const hitCats = matchCategories(kb, hay);
  const hitSlugs = new Set(hitCats.map((c) => c.slug));
  const scored = [];
  for (const c of kb.categories) {
    const prodList = Array.isArray(c.products) ? c.products : [];
    for (const p of prodList) {
      const tl = String(p.t || '').toLowerCase();
      const cl = Array.isArray(p.colors) ? p.colors.join(' ').toLowerCase() : '';
      const ml = Array.isArray(p.materials) ? p.materials.join(' ').toLowerCase() : '';
      const sl = String(p.summary || '').toLowerCase();
      let score = hitSlugs.has(c.slug) ? 1 : 0;
      for (const w of words) {
        if (tl.includes(w)) score += 2;
        if (String(p.sku || '').toLowerCase().includes(w)) score += 3;
        if (cl.includes(w)) score += 1;
        if (ml.includes(w)) score += 1;
        if (sl.includes(w)) score += 1;
      }
      if (score <= (hitSlugs.has(c.slug) ? 1 : 0)) continue;
      if (!hitSlugs.has(c.slug) && score < 2) continue;
      scored.push({ p: { ...p, category: c.slug, categoryName: c.name }, c, score });
    }
  }
  scored.sort((a, b) => b.score - a.score || (b.p.img ? 1 : 0) - (a.p.img ? 1 : 0));
  let picked = uniqBy(scored, (x) => x.p.slug || x.p.sku || x.p.t, limit);
  if (!picked.length && hitCats.length) {
    // 有品类但没有具体标题/颜色命中：取该品类带图样例款（最多 limit）
    const pool = [];
    for (const c of hitCats) for (const p of c.samples || []) pool.push({ p: { ...p, category: c.slug, categoryName: c.name }, c, score: 0 });
    picked = uniqBy(pool, (x) => x.p.slug || x.p.sku || x.p.t, limit);
  }
  return picked.map(({ p, c }) => ({
    sku: p.sku || '', title: p.t || '', slug: p.slug || '', category: c.slug, categoryName: c.name,
    colors: Array.isArray(p.colors) ? p.colors : [],
    materials: Array.isArray(p.materials) ? p.materials : [],
    sizes: Array.isArray(p.sizes) ? p.sizes : [],
    moq: p.moq || '',
    summary: p.summary || '',
    url: p.slug ? links.product(p.slug) : '', img: p.img || '', gallery: Array.isArray(p.gallery) ? p.gallery : [],
  }));
}

/** 所有品类的一句话摘要（固定放在系统提示里，很短） */
export function categoryDigest() {
  const kb = loadKb();
  return kb.categories
    .map((c) => `- ${c.name} (${c.count} styles; common colors: ${(c.topColors || []).slice(0, 8).join(', ')})`)
    .join('\n');
}

/** 按当前客户消息 + 已采集品类 + 客户语言，返回最相关的产品/FAQ/官网链接片段（不含任何价格） */
export function buildKbContext(text, slots = {}, lang = 'en') {
  const kb = loadKb();
  const links = siteLinks(lang);
  const hay = normalizeColors(`${text || ''} ${slots.product || ''} ${slots.market || ''}`);
  const suppressMoqForSample = SAMPLE_MENTION_RE.test(hay) && !ASKS_MOQ_RE.test(hay);
  const parts = [];
  const hitCats = matchCategories(kb, hay);
  const matched = findMatchingProducts(text, slots, lang, 3);
  const wantsCatalog = wantsCatalogOrDesign(hay);

  if (hitCats.length) {
    parts.push('Matched categories from our catalog (real official links — share with customer):');
    for (const c of hitCats.slice(0, 3)) {
      const url = links.category(c.slug);
      parts.push(`- ${c.name} (${c.count} styles; colors: ${(c.topColors || []).slice(0, 10).join(', ')}); category page: ${url}`);
    }
  }
  if (matched.length) {
    parts.push('Matched products (real official product pages & photos — recommend these when relevant):');
    for (const p of matched) {
      const bits = [];
      if (p.colors && p.colors.length) bits.push(`colors: ${p.colors.slice(0, 6).join(', ')}`);
      if (p.materials && p.materials.length) bits.push(`material: ${p.materials.slice(0, 4).join(', ')}`);
      if (p.sizes && p.sizes.length) bits.push(`sizes: ${p.sizes.slice(0, 3).join(', ')}`);
      if (p.moq && !suppressMoqForSample) bits.push(`moq: ${p.moq}`);
      if (p.summary) bits.push(`desc: ${p.summary.slice(0, 120)}`);
      parts.push(`- ${p.title} [${p.sku}]${bits.length ? ` (${bits.join('; ')})` : ''}${p.url ? ` — page: ${p.url}` : ''}${p.img ? ` | image: ${p.img}` : ''}`);
    }
  }
  if (wantsCatalog || hitCats.length || matched.length) {
    parts.push('Official website links (use these exact full URLs when the customer asks for catalog / design / products / photos):');
    parts.push(`Catalog: ${links.catalog}`);
    parts.push(`All categories: ${links.categories}`);
    parts.push(`OEM/ODM design & custom logo page: ${links.custom}`);
    parts.push(`Online quote page: ${links.quote}`);
  }

  // FAQ 命中
  const faqHits = [];
  for (const [tag, re] of FAQ_KEYWORDS) {
    if (re.test(hay)) {
      const f = (kb.faq || []).find((x) => re.test(x.q) || re.test(x.a));
      if (f && !faqHits.some((h) => h.q === f.q)) faqHits.push({ tag, ...f });
      if (faqHits.length >= 2) break;
    }
  }
  if (faqHits.length) {
    parts.push('FAQ reference (paraphrase, do not dump verbatim):');
    for (const f of faqHits) parts.push(`Q: ${f.q}\nA: ${String(f.a).slice(0, 320)}`);
  }

  // 按整行截断，避免把链接/产品行切一半
  const lines = parts.join('\n').split('\n');
  const kept = [];
  let len = 0;
  for (const line of lines) {
    if (len + line.length + 1 > 2200) {
      if (!kept.length) kept.push(line.slice(0, 2200));
      break;
    }
    kept.push(line);
    len += line.length + 1;
  }
  return kept.join('\n');
}

// ---------- 图片识别辅助：官网产品精确查找（按 SKU / slug / 标题）----------
let flatCache = { mtime: 0, list: [] };
function allProductsFlat() {
  let mtime = 0;
  try { mtime = fs.statSync(KB_FILE).mtimeMs; } catch {}
  if (flatCache.list.length && flatCache.mtime === mtime) return flatCache.list;
  const kb = loadKb();
  const list = [];
  for (const c of kb.categories || []) {
    for (const p of c.products || []) {
      if (!p || (!p.slug && !p.sku && !p.t)) continue;
      list.push({ ...p, category: c.slug, categoryName: c.name || c.slug });
    }
  }
  flatCache = { mtime, list };
  return list;
}
function productView(p, lang = 'en') {
  if (!p) return null;
  const links = siteLinks(lang);
  return {
    sku: p.sku || '', title: p.t || '', slug: p.slug || '', category: p.category || '', categoryName: p.categoryName || '',
    colors: Array.isArray(p.colors) ? p.colors : [], materials: Array.isArray(p.materials) ? p.materials : [],
    sizes: Array.isArray(p.sizes) ? p.sizes : [], moq: p.moq || '', summary: p.summary || '',
    url: p.slug ? links.product(p.slug) : '', img: p.img || '', gallery: Array.isArray(p.gallery) ? p.gallery : [],
  };
}
/** 按 slug 或 SKU 取单个官网产品（带真实产品页链接） */
export function getProductBySlug(slugOrSku, lang = 'en') {
  const k = String(slugOrSku || '').trim().toLowerCase();
  if (!k) return null;
  const hit = allProductsFlat().find((p) => String(p.slug || '').toLowerCase() === k || String(p.sku || '').toLowerCase() === k);
  return hit ? productView(hit, lang) : null;
}
/** 按客户图片里 OCR 到的文字/标题/SKU/URL 精确或模糊匹配官网款式 */
export function searchProductsByText(text, lang = 'en', limit = 5) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const hay = normalizeColors(raw).toLowerCase();
  const words = [...new Set((raw.toLowerCase().match(/[a-z0-9]{3,}/g) || []))].filter((w) => !STOP_WORDS.has(w) && w.length >= 3).slice(0, 18);
  // 截图标题常被浏览器截断（如 "Structured Bag with Flap"）：用标题前缀唯一命中官网长标题
  const lines = String(raw).split(/[\n|/]+/).map((x) => x.replace(/[.…]+\s*$/, '').replace(/\s+/g, ' ').trim()).filter((x) => x.length >= 8 && /[a-z]{2,}/i.test(x)).slice(0, 12);
  const prefixLines = lines.map((l) => l.toLowerCase().split(/\s+/).map((w) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')).filter((w) => w.length >= 2)).filter((lw) => lw.length >= 3);
  const scored = [];
  const prefixHits = new Map();
  for (const p of allProductsFlat()) {
    const sku = String(p.sku || '').toLowerCase();
    const slug = String(p.slug || '').toLowerCase();
    const title = String(p.t || '').toLowerCase();
    let score = 0;
    let reason = '';
    if (sku.length >= 3 && hay.includes(sku)) { score += 200; reason = 'sku'; }
    if (slug.length >= 4 && hay.includes(slug)) { score += 160; reason = reason || 'slug'; }
    if (title.length >= 4 && hay.includes(title)) { score += 140; reason = reason || 'title'; }
    for (const w of words) {
      if (title.includes(w)) score += 5;
      else if (String(p.summary || '').toLowerCase().includes(w)) score += 1;
      if (sku.includes(w)) score += 4;
    }
    // 标题前缀匹配：至少 3 个词共同前缀，且允许 OCR 最后一个词听错/少词（如 "Twin Handles" vs "Twin Buckle Straps"）
    let prefixLine = '';
    if (prefixLines.length) {
      const tw = title.split(/\s+/).map((w) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ''));
      const hitLine = prefixLines.find((lw) => {
        let common = 0;
        while (common < lw.length && common < tw.length && tw[common] === lw[common]) common++;
        if (lw.length >= 5) return common >= 3 && common >= lw.length - 1;
        return common === lw.length;
      });
      if (hitLine) prefixLine = hitLine.join(' ');
    }
    if (prefixLine) {
      score += 30;
      reason = reason || 'title_prefix';
      prefixHits.set(p, prefixLine.length);
    }
    const catRe = CATEGORY_HINTS.find(([s]) => s === p.category);
    if (catRe && catRe[1].test(hay)) score += 6;
    // 只有高置信文本信号（SKU/slug/标题精确）或足够多词命中才进候选，避免无意义泛匹配
    if (score < 12) continue;
    scored.push({ p, score, reason });
  }
  // 只有唯一一个产品符合该标题前缀时才提升为高置信（+120 后 ≥150，可被文字精确采纳）；多个同前缀款只做候选
  if (prefixHits.size === 1) {
    const [onlyP] = [...prefixHits.keys()];
    const hit = scored.find((x) => x.p === onlyP);
    if (hit && hit.score < 140) { hit.score += 120; hit.reason = hit.reason || 'title_prefix'; }
  }
  scored.sort((a, b) => b.score - a.score || String(b.p.t || '').length - String(a.p.t || '').length);
  const seen = new Set();
  const out = [];
  for (const x of scored) {
    const key = x.p.slug || x.p.sku || x.p.t;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...productView(x.p, lang), matchSource: x.reason || 'text', matchScore: x.score });
    if (out.length >= limit) break;
  }
  return out;
}