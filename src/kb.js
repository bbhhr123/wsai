// 知识库检索：从 data/kb/kb.json（官网产品目录 + 分类/产品链接 + 产品图 + FAQ）取与当前对话相关的片段
// 纯本地检索（不调用外部服务、不把整个知识库塞给模型）；绝不包含价格/交期数据
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { curatedSalesContext, productEvidence, verifiedFaq } from './reception-knowledge.js';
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
// 产品/渠道类高频泛词：命中只给低权重，避免 "bags" 这类词把真正的意图词（MOQ/replica/catalog）挤掉
const REVIEW_GENERIC_TOKENS = new Set(['bag', 'bags', 'handbag', 'handbags', 'backpack', 'backpacks', 'purse', 'purses', 'product', 'products', 'item', 'items', 'style', 'styles', 'women', 'woman', 'lady', 'ladies', 'tote', 'totes', 'travel', 'wholesale', 'retail', 'supplier', 'suppliers']);
function reviewTokenWeight(t) {
  const s = String(t || '');
  if (REVIEW_GENERIC_TOKENS.has(s)) return 1;
  if (/[\u4e00-\u9fff]/.test(s)) return s.length >= 2 ? 2 : 1;
  return s.length >= 6 ? 5 : (s.length >= 4 ? 4 : 3);
}
const REVIEW_SYNONYM_BRIDGES = [
  [/sample|sampling|muestra|échantillon|образец|عينة|样品|打样|寄样|索样/i, ['样品', 'sample', '打样', '寄样']],
  [/catalog|catalogue|brochure|director|cat[aá]logo|目录|画册|网站|官网/i, ['目录', 'catalog', 'catalogue', '画册', '链接', '款式']],
  [/\bmoq\b|minimum\s*(?:order|quantity)|起订|起订量/i, ['moq', '起订', '起订量', '最低订量', '每款', '整单']],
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
  if (stage === 'new') for (const w of ['hello', '问候', '首轮', '开场', '自介', '自我介绍']) tokens.add(w);
  return tokens;
}
export function selectReviewRules(pb, ind, queryText, stage, budget = REVIEW_CTX_BUDGET) {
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
      let score = 0, hits = 0;
      for (const t of qTokens) {
        if (ruleTokens.has(t)) { score += reviewTokenWeight(t); hits += 1; }
        else if (metaTokens.has(t)) score += 1;
      }
      // 多词覆盖加分：命中两个以上独立相关词（如 moq+起订、replica+仿牌）的规则优先
      if (hits >= 2) score += Math.min(4, hits - 1);
      const ts = Number(x?.ts) || 0;
      const sev = String(x?.severity || '').toLowerCase() === 'high' ? 1 : 0;
      items.push({ text: `${label}${trimmed}`, rule: trimmed, scope, score, hits, ts, sev, order: order++, idx });
    });
  }
  // 相关性优先；同分时覆盖词多者优先、高风险优先、较新的规则优先（新增规则在末尾，同分时不被旧规则压住）
  items.sort((a, b) => (b.score - a.score) || (b.hits - a.hits) || (b.sev - a.sev) || (b.ts - a.ts) || (b.idx - a.idx));
  const picked = [];
  let used = 0;
  for (const it of items) {
    if (it.score < 2 || picked.length >= 3) continue;
    if (used + it.text.length + 1 > budget) continue;
    picked.push(it.text);
    used += it.text.length + 1;
  }
  return picked;
}

/** 按对话内容/阶段挑选销售方法片段，仅把最相关的片段注入系统提示词（不整库塞给模型，也不含价格/交期数据） */
export function buildSalesPlaybookContext(text = '', slots = {}, stage = '', opts = {}) {
  return curatedSalesContext(opts.routeText ?? text, slots, stage);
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
  const raw = String(text || '').normalize('NFKC').replace(/[‐‑‒–—−]/g, '-')
    .replace(/https?:\/\/[^\s]+/gi, value => {
      try {
        const url = new URL(value);
        if (!/^(?:www\.)?orientcarry\.com$/i.test(url.hostname)) return ' ';
        const slug = url.pathname.match(/\/p\/([a-z0-9-]+)\/?$/i)?.[1];
        if (!slug) return ' ';
        const product = catalogIndex().slugs.get(slug.toLowerCase());
        return ' ' + (product?.sku || slug) + ' ';
      } catch { return ' '; }
    });
  const out = [];
  const seen = new Set();
  const push = (v) => { const t = String(v || '').toUpperCase(); if (t && !seen.has(canonSku(t))) { seen.add(canonSku(t)); out.push(t); } };
  const byCanon = catalogIndex().codes;
  for (const m of raw.matchAll(/[A-Za-z0-9][A-Za-z0-9_-]*/g)) {
    const tok = m[0].replace(/[-_]+$/g, '');
    const hit = byCanon.get(canonSku(tok));
    if (hit) push(hit);
  }
  for (const m of raw.matchAll(/\b(?=[A-Za-z0-9-]*[A-Za-z])(?=[A-Za-z0-9-]*\d)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+\b/g)) {
    const tok = m[0].toUpperCase();
    if (/^\d+-(?:INCH(?:ES)?|YEAR[S]?|MONTHS?|DAYS?|CM|MM|KG|PIECE[S]?|PCS|PACK|LITER[S]?)$/.test(tok)) continue;
    if (!byCanon.has(canonSku(tok))) push(tok);
  }
  return out;
}
/** 按款号精确查官网产品（大小写不敏感；保留连字符结构完全相等，禁止前缀/子串/去连字符碰撞命中） */
export function findProductBySkuExact(sku) {
  const k = canonSku(sku);
  if (!k) return null;
  const hit = catalogIndex().products.get(k);
  return hit || null;
}

/** 按客户消息/已采集品类匹配最相关的 2~3 款产品（带真实产品页链接 + 产品图），用于回复与自动发图 */
export function findMatchingProducts(text, slots = {}, lang = 'en', limit = 3) {
  const kb = loadKb();
  const links = siteLinks(lang);
  const rawHay = `${text || ''} ${slots.product || ''}`.trim();
  if (!rawHay) return [];
  const current = extractExplicitSkus(text);
  const explicitSkus = current.length ? current : extractExplicitSkus(slots.product);
  if (explicitSkus.length) {
    const exact = [];
    for (const sku of explicitSkus) {
      const p = findProductBySkuExact(sku);
      if (p && !exact.some((x) => x.sku === p.sku)) exact.push(p);
    }
    return exact.slice(0, limit).map((p) => productView(p, lang));
  }
  const hay = normalizeColors(rawHay);
  const words = queryWords(hay);
  const hitCats = matchCategories(kb, hay);
  const hitSlugs = new Set(hitCats.map((c) => c.slug));
  if (!hitSlugs.size) return [];
  const attributes = words.filter(w => !/^(?:backpacks?|handbags?|bags?|travel|totes?|laptop|school|kids?|women|womens|men|mens|styles?|models?|collection|catalogue?|photos?|pictures?|show|only|want|need|have|send|please|wholesale)$/.test(w));
  if (!attributes.length) return [];
  const scored = [];
  for (const c of kb.categories) {
    const prodList = Array.isArray(c.products) ? c.products : [];
    for (const p of prodList) {
      if (!hitSlugs.has(c.slug)) continue;
      const tl = String(p.t || '').toLowerCase();
      const cl = Array.isArray(p.colors) ? p.colors.join(' ').toLowerCase() : '';
      const ml = Array.isArray(p.materials) ? p.materials.join(' ').toLowerCase() : '';
      const sl = String(p.summary || '').toLowerCase();
      let score = hitSlugs.has(c.slug) ? 1 : 0;
      for (const w of attributes) {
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
    picked = uniqBy(pool, (x) => x.p.slug || x.p.sku || x.p.t, limit);
  }
  return picked.map(({ p, c }) => productView({ ...p, category: c.slug, categoryName: c.name }, lang));
}

/** 所有品类的一句话摘要（固定放在系统提示里，很短） */
export function categoryDigest() {
  const kb = loadKb();
  return kb.categories
    .map((c) => `- ${c.name} (${c.count} styles; common colors: ${(c.topColors || []).slice(0, 8).join(', ')})`)
    .join('\n');
}

/** 按当前客户消息 + 已采集品类 + 客户语言，返回最相关的产品/FAQ/官网链接片段（不含任何价格） */
export function buildKbContext(text, slots = {}, lang = 'en', opts = {}) {
  const kb = loadKb();
  const links = siteLinks(lang);
  const allowLinks = opts.allowLinks === true;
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
      parts.push(`- ${c.name} (${c.count} styles; colors: ${(c.topColors || []).slice(0, 10).join(', ')});${allowLinks ? ` category page: ${url}` : ' category page available after customer names a kind'}`);
    }
  }
  if (matched.length) {
    parts.push('Candidate catalog evidence. These are search results, not customer selections. Do not state that the customer selected them. Recommend only if their recorded attributes match the actual need.');
    for (const p of matched) {
      const bits = [];
      if (p.colors && p.colors.length) bits.push(`colors: ${p.colors.slice(0, 6).join(', ')}`);
      if (p.materials && p.materials.length) bits.push(`material: ${p.materials.slice(0, 4).join(', ')}`);
      if (p.sizes?.length) bits.push('published outer size: '+p.sizes.join(', '));
      if (p.weight) bits.push('published weight: '+p.weight);
      if (p.evidence) bits.push('source: '+p.evidence.source+' (catalog listing, not a measured sample or inner sleeve)');
      parts.push(`- ${p.title} [${p.sku}]${bits.length ? ` (${bits.join('; ')})` : ''}${allowLinks && p.url ? ` — page: ${p.url}` : ''}${allowLinks && p.img ? ` | image: ${p.img}` : ''}`);
    }
  }
  // v0.13.2：只有当前轮政策允许分享链接（客户已说品类/款式且本轮明确要资料，或刚回答了我们的品类提问）才把官网 URL 交给模型；否则模型拿不到链接，就不会在首轮索要目录时乱甩 /products。
  // 命中具体分类/产品时只给最相关的那一条链接，不再同时塞 Catalog/All categories/custom/quote 四个 URL，避免模型一条消息堆多个链接。
  if (allowLinks && (wantsCatalog || hitCats.length || matched.length) && !hitCats.length && !matched.length) {
    parts.push('Official website links (use these exact full URLs only when the customer asks for that page):');
    parts.push(`Catalog: ${links.catalog}`);
    parts.push(`All categories: ${links.categories}`);
    parts.push(`OEM/ODM design & custom logo page: ${links.custom}`);
  } else if (opts.needsKindFirst || (wantsCatalog && !allowLinks)) {
    parts.push('Customer asked for catalog/photos/design but has not named a bag kind yet: do NOT include any link or URL. Reply warmly and ask one light question about bag type or use first.');
  }

  // Only approved policy answers are eligible for automatic reception.
  for (const f of verifiedFaq(text)) parts.unshift('[policy:'+f.id+'] '+f.a);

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
let lookupCache;
function catalogIndex(){
  const list=allProductsFlat();
  if(lookupCache?.list===list)return lookupCache;
  const codes=new Map(),products=new Map(),slugs=new Map();
  for(const product of list){
    const code=canonSku(product.sku);
    if(code&&!codes.has(code)){
      codes.set(code,String(product.sku).toUpperCase());products.set(code,product);
    }
    if(product.slug)slugs.set(product.slug.toLowerCase(),product);
  }
  lookupCache={list,codes,products,slugs};return lookupCache;
}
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
  const evidence=productEvidence(p.sku,p.slug);
  return {
    sku: p.sku || '', title: p.t || '', slug: p.slug || '', category: p.category || '', categoryName: p.categoryName || '',
    colors: Array.isArray(p.colors) ? p.colors : [], materials: evidence?.material ? [evidence.material] : [],
    sizes: evidence?.size ? [evidence.size.replace(/\s*×\s*/g,'×')] : [],
    weight: evidence?.weight || '',
    evidence: evidence,
    moq: '', summary: '',
    url: p.slug ? links.product(p.slug) : '', img: p.img || '', gallery: Array.isArray(p.gallery) ? p.gallery : [],
  };
}
/** 按 slug 或 SKU 取单个官网产品（带真实产品页链接） */
export function getProductBySlug(slugOrSku, lang = 'en') {
  const k = String(slugOrSku || '').trim().toLowerCase();
  if (!k) return null;
  const idx=catalogIndex();
  const hit=idx.slugs.get(k)||idx.products.get(canonSku(k));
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
