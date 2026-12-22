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
export function reviewRulesContext(text = '', stage = '', { maxRules = 2, budget = 420 } = {}) {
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