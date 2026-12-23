// 把 2026-12-23 512 客户 GLM 模拟复盘 + 全网销售话术学习沉淀进融合知识库（幂等）
import fs from 'node:fs';
import { sanitizeRuleForKb } from '../src/review.js';

const now = '2026-12-23 18:58';
const src = 'sim-512-20261223';
const generalRules = [
  '客户已给出数量或目标预算时，先用一句自然话接住（如“明白，你有目标预算”），绝不重复追问数量；改问款式、参考图或用途，再核实价格，不擅自答应或否定目标价。',
  '客户压价时先问对比口径（是否同材质、尺寸、数量、工艺和贸易条款），不急着降价；要谈优惠须绑定数量、简化包装或调整规格，不贬低同行。',
  '客户说“我再考虑一下/thinking about it”第一次先轻问主要顾虑是规格、预算还是时间；客户明确需要时间就尊重并约定下次联系，不连续逼问。',
  '报价或资料后跟进每次带一个新信息（款式、包装、市场案例、排产窗口），只推一个小问题或二选一；客户说暂不联系就停止追单。',
  '客户索要资料/目录时如果同时已说品类，先热情确认品类并用一个轻问题问具体款式或目标市场，下一轮再发对应分类链接+实拍；不问“看中目录哪款”。',
  '客户只回 thanks/ok/表情时自然收尾即可（如“随时找我”），不要继续推销或追问；客户说 later 就尊重不纠缠。',
  '推进成交每次只给一个低门槛下一步（挑2-3款、确认数量、看实拍、核运费），不一次抛一堆问题；一条消息最多两个问号，能用二选一就不开放式盘问。',
  '客户沉默或只发表情时，用轻松口语接住（如“Just checking in — no rush”），不施压不催单，可给一个容易回答的小问题或一条新信息。',
  '客户说 more info on this/it 视为索要资料：先问品类，客户答品类后直接发对应分类链接+实拍+轻问题，不绕回“看中哪款”。',
  '客户预算明显低于常规时不直接说不行也不擅自答应；先说明价格与材质、尺寸、工艺相关，给基础款、简化包装或调整规格的替代方向，问数量和用途后再核实。',
  '客户用西/法/阿/俄/葡/德等语言沟通时，保持同语言、相同销售温度和句子长度，不能只回英文或干巴模板；翻译后仍要有正面回应+自然反问。',
  '首轮无论客户是投诉、售后、索资料、问付款还是推销，都先用一句自然自介（Gao / Orient Carry）再接客户话题，后续轮次不重复自报家门。',
];
const industryRules = [
  '箱包客户报目标预算（如 12-15 RMB）和数量时，接住预算和数量，说明材质、尺寸、logo 决定成本，推荐基础牛津布/帆布或简化包装方向，问款式、参考图或用途后让团队核实，不重复问数量。',
  '箱包客户首次索要目录/图片/设计但未说品类：先问清双肩包、女包、旅行包、手提包等；客户答品类后下一轮发对应分类链接+1-2张实拍+一个轻问题（款式或用途），不主动发总目录。',
  '箱包客户同时说品类+索要目录：先用热情话术确认品类并问具体款式/目标市场，下一轮再发对应分类链接+实拍，不直接甩链接、不问“看中目录哪款”。',
  '箱包客户给数量但低于起订量（如120件）：先肯定需求与数量，再自然说明 MOQ 30/款、300/单，建议混款凑单或调整数量，问用途或款式；不冷冰冰只回 MOQ 条款。',
  '箱包客户发来参考图或款式图：先确认收到并正面评价款式特点，不再要求重复发图；问数量、定制或目标市场并给相似款方向，不承诺1:1复刻。',
  '箱包客户问“你能做这个价吗/这个预算有什么款”：用基础款、材质、工艺解释价格构成，给2-3个方向让客户选，避免空泛说“要看数量”或编造具体价格。',
];

function addRules(file, rules, kind) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(j.review_rules)) j.review_rules = [];
  const existing = new Set(j.review_rules.map((r) => String(r.rule || '').replace(/\s+/g, '')));
  let added = 0, skipped = 0;
  for (const raw of rules) {
    const rule = sanitizeRuleForKb(raw);
    if (!rule) { console.log('[skip sanitize]', raw.slice(0, 30)); skipped++; continue; }
    if (existing.has(rule.replace(/\s+/g, ''))) { skipped++; continue; }
    j.review_rules.push({ rule, type: kind, severity: 'medium', customer: '全部会话', reviewer: 'MainAgent', reviewedAt: now, source: src });
    existing.add(rule.replace(/\s+/g, ''));
    added++;
  }
  const stamp = `2026-12-23-v${kind === 'global' ? 18 : 8}`;
  if (j.version !== stamp) j.version = stamp;
  j.updatedAt = '2026-12-23 18:58';
  if (!j.reviewStats) j.reviewStats = {};
  j.reviewStats.reviewed = j.review_rules.length;
  j.reviewStats.lastReviewedAt = now;
  j.reviewStats.lastSource = src;
  fs.writeFileSync(file, JSON.stringify(j, null, 2) + '\n');
  console.log(file, 'added', added, 'skipped', skipped, 'total', j.review_rules.length, 'version', j.version);
}
addRules('data/kb/sales_playbook.json', generalRules, 'global');
addRules('data/kb/industry/bags.json', industryRules, 'industry');
