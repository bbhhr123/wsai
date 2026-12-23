// 批次1（v0.7.43）：把旧通用销售库 / 行业库的复盘规则接入新接待链路。
// 设计原则：单一生效链路、低优先级、相关性筛选、预算上限、过滤未核准承诺。
// 复盘规则只借鉴沟通方法，优先级低于核准经营事实、核准政策与带来源商品证据；
// 样例中的数字和承诺不能当政策。followup 阶段不注入（跟进纪律由固定规则卡负责）。
import { loadSalesPlaybook, loadIndustryPlaybook, selectReviewRules } from './kb.js';
import { UNVERIFIED_INSTRUCTION_RE } from './reception-policy.js';

// 与 reception-manage 启用校验同口径的经营承诺拦截，防止复盘规则把未核准承诺带进接待。
const PROMISE_RE = /(?:免费样品|免费运费|不能承认.*AI|别说.*AI|假装真人|冒充真人|100%保证|保准|保证交期|我们是工厂|每色.{0,8}\d|定染.{0,8}\d|(?:USD|CNY|EUR|RMB|\$|¥)\s*\d|定金\s*\d|\d+\s*%\s*(?:off|折扣|定金)|\bnet\s*\d+)/i;

/** 复盘/方法论补充规则安全过滤：含未核准承诺或诱导冒充的规则一律不注入接待上下文 */
export function isSafeRuleLine(rule = '') {
  const t = String(rule || '');
  return !!t && !UNVERIFIED_INSTRUCTION_RE.test(t) && !PROMISE_RE.test(t);
}

/**
 * 返回与当前问题相关、且不含未核准承诺的复盘规则片段（最多 maxRules 条，总长 ≤ budget）。
 * 复用 kb.js 已验证的相关性打分（selectReviewRules），不改变既有方法卡召回。
 */
export function reviewRulesContext(text = '', stage = '', { maxRules = 3, budget = 520 } = {}) {
  if (stage === 'followup') return '';
  const t = String(text || '').trim();
  if (!t) return '';
  let lines = [];
  try {
    lines = selectReviewRules(loadSalesPlaybook(), loadIndustryPlaybook(), t, stage, budget);
  } catch { return ''; }
  const out = [];
  const seen = new Set();
  for (const ln of lines) {
    const rule = String(ln).replace(/^-\s*[^：:]*[：:]\s*/, '').trim();
    if (!rule || seen.has(rule.toLowerCase())) continue;
    if (!isSafeRuleLine(ln)) continue;
    seen.add(rule.toLowerCase());
    out.push(ln);
    if (out.length >= maxRules) break;
  }
  return out.join('\n');
}

/** 后台展示用：当前两库复盘规则条数（已接入接待，低优先级）。 */
export function reviewRuleStats() {
  let pb = {}, ind = {};
  try { pb = loadSalesPlaybook(); ind = loadIndustryPlaybook(); } catch {}
  return {
    general: Array.isArray(pb.review_rules) ? pb.review_rules.length : 0,
    industry: Array.isArray(ind.review_rules) ? ind.review_rules.length : 0,
    active: true,
  };
}

// ---------- 知识库融合：当前接待链路统一召回「通用历史库 + 行业库」全部章节 ----------
// 原则：纯本地关键词打分（零模型调用、不增加服务器负担）、低优先级参考、安全过滤、严格预算。
const FUSION_SKIP_KEYS = new Set([
  'version', 'updatedAt', 'title', 'intro', 'scope', 'sources', 'reviewStats', 'industry_library',
  'review_rules', 'skill_methodology_v9', 'sources', 'meta',
]);
const FUSION_ALIASES = [
  [/price|pricing|cost|quote|quotation|how much|expensive|cheap|discount|budget|价格|报价|多少钱|贵|便宜|预算|优惠|折扣/i, ['价格', '报价', '预算', '嫌贵', '便宜', '单价', '谈判', '价值']],
  [/catalog|catalogue|brochure|photo|picture|image|pics?|styles?|designs?|website|目录|画册|图片|照片|款式|官网|链接/i, ['目录', '画册', '图片', '款式', '链接', '选款', '推荐']],
  [/shipping|delivery|freight|ship|lead time|how long|运费|物流|发货|交期|多久|到货/i, ['运费', '交期', '物流', '发货', '运输', '装柜', '货期']],
  [/payment|pay|deposit|balance|t\/t|payment terms|付款|付款方式|定金|尾款|全款/i, ['付款', '付款方式', '收款', '信任', '全款']],
  [/sample|sampling|sample fee|样品|打样|寄样|索样/i, ['样品', '打样', '寄样', '样品费']],
  [/\bmoq\b|minimum|起订|起订量|小单|试单|小批量/i, ['moq', '起订', '起订量', '试单', '小单', '混装']],
  [/quality|inspection|qc|defect|factory|trust|scam|质量|品质|验货|质检|工厂|信任|靠谱|骗子/i, ['质量', '品质', '验货', '质检', '工厂', '信任', '样品', '确认样']],
  [/\boem\b|\bodm\b|logo|custom|private label|packaging|design|定制|贴牌|包装|设计|logo/i, ['定制', '贴牌', 'logo', '包装', '设计', 'oem', 'odm', '工艺']],
  [/objection|competitor|cheaper|another supplier|比价|别家|同行|对比/i, ['异议', '比价', '拒绝', '价格', '同行', '对比', '认可', '顾虑']],
  [/follow.?up|no reply|silent|考虑|再想想|晚点|跟进|回访|不回|没回/i, ['跟进', '未回复', '沉默', '回访', '跟进节奏', '未回复']],
  [/\bhi\b|\bhello\b|greeting|问候|打招呼|在吗/i, ['问候', '首轮', '首次', '开场', '你好']],
  [/amazon|shopify|ecommerce|wholesale|retail|distributor|brand|批发|零售|电商|经销|品牌|网店/i, ['批发', '零售', '电商', '渠道', '品牌', '经销', '试单', '选款']],
  [/urgent|rush|deadline|delay|急单|催单|加急|赶/i, ['急单', '交期', '到货', '进度', '催单']],
  [/wholesale|import|source|采购|进口|进货/i, ['采购', '批发', '渠道', '选款', '复购']],
  [/reorder|repeat order|复购|补货|返单/i, ['复购', '返单', '补货', '售后']],
  [/complaint|damaged|refund|after.?sales|投诉|返修|退款|质量差|售后/i, ['售后', '投诉', '返修', '退款', '质量', '确认样']],
  [/vague|more info|details|interested|了解一下|详情|介绍/i, ['首次', '开场', '承接', '需求', '诊断', '口语化']],
];
const FUSION_CONFLICT_RE = /(?:可先给|可以先给|先给|给出|报出|直接报).{0,12}(?:参考单价|参考价|单价|价格)|大概.{0,8}(?:出厂)?参考单价|offer\s+a?\s*discount|give\s+(?:a\s+)?discount|waive\s+(?:the\s+)?sample\s+fee|free\s+shipping/i;
const FUSION_STOP = new Set(['the', 'and', 'for', 'you', 'your', 'are', 'can', 'our', 'with', 'this', 'that', 'have', 'was', 'were', 'not', 'but', 'from', 'they', 'them', 'its', 'please', 'need', 'want', 'about', 'just', 'will', 'would', 'could', 'should', 'there', 'here', 'when', 'then', 'than', 'into', 'also', 'only', 'more', 'most', 'some', 'any', 'all', 'very', 'too', 'out', 'has', 'had', 'does', 'did', 'doing', 'one', 'two', 'get', 'got', 'send', 'make','how','what','why','who']);
function fusionTokens(value) {
  const low = String(value || '').toLowerCase();
  const set = new Set();
  for (const w of low.match(/[a-z0-9]{3,}/g) || []) if (!FUSION_STOP.has(w)) set.add(w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);
  for (const seg of low.match(/[\u4e00-\u9fff]+/g) || []) for (let i = 0; i < seg.length - 1; i++) set.add(seg.slice(i, i + 2));
  return set;
}
function flattenFusionEntries(value, out, path, source, depth = 0) {
  if (out.length > 3000 || depth > 8) return;
  if (typeof value === 'string') {
    const s = value.replace(/\s+/g, ' ').trim();
    if (s.length >= 8) out.push({ raw: s, path, source });
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) flattenFusionEntries(v, out, path, source, depth + 1);
    return;
  }
  if (!value || typeof value !== 'object') return;
  // 对话/问答对象：拼接成一条可检索话术
  const objKeys = Object.keys(value);
  const scriptKeys = ['scene', 'customer', 'reply', 'question', 'answer', 'objection', 'response', 'situation'];
  if (objKeys.length && objKeys.every((k) => scriptKeys.includes(k) || typeof value[k] !== 'object')) {
    const textKeys = ['text', 'tip', 'rule', 'principle', 'question', 'answer', 'reply', 'customer', 'scene', 'objection', 'response', 'situation', 'example', 'script', 'note', 'desc', 'content'];
    const parts = textKeys.map((k) => value[k]).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.replace(/\s+/g, ' ').trim());
    if (parts.length) out.push({ raw: parts.join(' | '), path, source });
    // 仍递归处理对象里其它数组/对象字段
  }
  for (const [k, v] of Object.entries(value)) {
    if (FUSION_SKIP_KEYS.has(k) || k.startsWith('_')) continue;
    if (typeof v === 'string' || !v || typeof v !== 'object') {
      if (typeof v === 'string' && !scriptKeys.includes(k)) {
        const s = v.replace(/\s+/g, ' ').trim();
        if (s.length >= 8) out.push({ raw: s, path: path ? `${path}.${k}` : k, source });
      }
      continue;
    }
    flattenFusionEntries(v, out, path ? `${path}.${k}` : k, source, depth + 1);
  }
}
let fusionCache = { pb: null, ind: null, entries: [] };
function getFusionEntries() {
  let pb = {}, ind = {};
  try { pb = loadSalesPlaybook(); ind = loadIndustryPlaybook(); } catch { return []; }
  if (fusionCache.pb === pb && fusionCache.ind === ind && fusionCache.entries.length) return fusionCache.entries;
  const raw = [];
  flattenFusionEntries(pb, raw, '', '通用');
  flattenFusionEntries(ind, raw, '', (ind.name || '行业'));
  const seen = new Set();
  const entries = [];
  for (const e of raw) {
    let text = e.raw.replace(/\s+/g, ' ').trim();
    if (!text || text.length < 8) continue;
    if (FUSION_CONFLICT_RE.test(text) || !isSafeRuleLine(text)) continue;
    if (text.length > 260) text = text.slice(0, 258) + '…';
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const tokens = fusionTokens(text);
    if (!tokens.size) continue;
    const pathTokens = fusionTokens(e.path);
    entries.push({ text, path: e.path || '通用', source: e.source, tokens, pathTokens, order: entries.length });
  }
  fusionCache = { pb, ind, entries };
  return entries;
}
/** 融合检索：从通用历史库 + 行业库全部章节召回最相关且合规的沟通方法（低优先级，最多 2~3 条） */
export function fusedHistoryContext(text = '', stage = '', { maxLines = 2, budget = 440, minScore = 3 } = {}) {
  if (stage === 'followup') return '';
  const t = String(text || '').trim();
  if (!t) return '';
  const q = fusionTokens(t);
  if (!q.size) return '';
  for (const [re, words] of FUSION_ALIASES) {
    if (!re.test(t)) continue;
    for (const w of words) for (const tok of fusionTokens(w)) q.add(tok);
  }
  const entries = getFusionEntries();
  const scored = [];
  for (const e of entries) {
    let score = 0;
    for (const tok of q) {
      if (e.tokens.has(tok)) score += tok.length >= 4 ? 2 : 1;
      else if (e.pathTokens.has(tok)) score += 1;
    }
    if (score >= minScore) scored.push({ e, score });
  }
  scored.sort((a, b) => b.score - a.score || a.e.order - b.e.order);
  const out = [];
  const usedSections = new Map();
  let used = 0;
  for (const { e, score } of scored) {
    if (out.length >= maxLines) break;
    if ((usedSections.get(e.path) || 0) >= 1) continue; // 不同章节优先，避免重复注入同主题
    const line = `- [${e.source}·${e.path}] ${e.text}`;
    if (used + line.length + 1 > budget && out.length) continue;
    out.push(line);
    used += line.length + 1;
    usedSections.set(e.path, (usedSections.get(e.path) || 0) + 1);
  }
  return out.join('\n');
}
/** 融合知识库诊断统计：供 /api/kb/stats 与 QA 脚本使用 */
export function fusedKnowledgeStats() {
  const entries = getFusionEntries();
  return { entries: entries.length, safeOnly: true };
}