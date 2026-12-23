// v0.14.1：把本轮 GLM 19 场景多轮模拟复盘结论沉淀到通用销售库与箱包行业库。
// 幂等：按 rule 文本判重；保留原有全部条目与人工编辑，仅在尾部追加。
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
const SOURCE = 'sim-adaptive-v0.14.1-20261223';

const generalRules = [
  ['客户要求 30% 定金、70% 发货前付或担心 100% 预付风险时：先共情“首单谨慎很正常”，再明确说明我们不做定金、标准是 100% payment before shipment；用发货前实拍/视频验货、第三方验货（需团队确认）来降低顾虑，绝不承诺定金、账期或退款。', 'global', 'high'],
  ['客户一次问交期、付款、实拍等多个问题时必须逐条回答，不能只追问款式或数量；生产周期用 around a month 这类模糊表达，不写死“X 天/X 周”，运费按运输方式和地址由团队确认。', 'global', 'high'],
  ['客户拿竞品报价或问“同样是 PU 为什么你们更贵”时：可以复述并评论客户给出的数字，但不现场报自己的价格、不承诺比竞品低；转向同风格同材质对比，解释缝线、五金、里布、logo 工艺差异，请客户选 2–3 款后由团队精确报价。', 'global', 'high'],
  ['客户重复问题或直接说“你没回答我”时：先承认并直球回答核心问题，禁止再切回起订量/款式/数量追问；MOQ 只在客户本轮真的讨论低于起订量的新单时说明，客户问付款、交期、保障、实拍时不得用 MOQ 模板覆盖。', 'global', 'high'],
  ['客户已说女士包/女包/手袋等大品类后：视为品类已知，禁止再追问托特/斜挎/单肩等细分款式，也不要重复问“哪类包”；直接按大品类发分类链接/实拍并推进选款、数量、付款或交期等下一步。', 'global', 'high'],
  ['客户是供应商/同行来推销拉链、五金、吊牌、面料等：礼貌认可其产品并说明我们目前有稳定供应链/需转采购团队评估即可，不变成采购方追问底价或大量索要目录，不泄露客户与订单信息。', 'global', 'medium'],
  ['知识库只作底线约束，回复要像真人销售一样自然发挥：读取客户完整历史（包含前面报过的数量、品类、市场、logo、渠道等），不机械套模板，不重复问已知信息，不出现“Sure! What kind of bags... how many pieces”这类失忆式追问。', 'global', 'high'],
];

const industryRules = [
  ['女包客户只报大类时，直接给 Women’s Bags 分类链接/实拍并问“看中哪 2–3 款”或数量等下一步，不要先问托特包、斜挎包、单肩包等细分款。', 'industry', 'high'],
  ['箱包价格异议（如客户说别家 PU 托特 $6）：先确认同材质同规格再比较，说明缝线、五金、里布、logo 工艺和数量对成本的影响，发真实同类型款式，不贬低竞品也不空口承诺更低价。', 'industry', 'high'],
  ['箱包交期+付款组合询问：先答生产约 around a month、运费按空运/海运和地址由团队确认；付款明确 no deposit、100% before shipment，首单顾虑用发货前实拍/视频验货与第三方验货选项承接。', 'industry', 'high'],
  ['箱包混款 MOQ：整单 300 件、每款至少 30 件，可混款；客户明确犹豫或只谈 100 件新单时说明规则与混款方案，但客户本轮问付款/交期/保障/价格时不要重复用 MOQ 模板覆盖回答。', 'industry', 'medium'],
];

function apply(file, rules, version, statsPatch) {
  const p = path.join(root, file);
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
  data.review_rules = Array.isArray(data.review_rules) ? data.review_rules : [];
  const seen = new Set(data.review_rules.map((r) => String(r && r.rule || '').trim()));
  let added = 0;
  for (const [rule, type, severity] of rules) {
    if (seen.has(rule)) continue;
    seen.add(rule);
    data.review_rules.push({ rule, type, severity, customer: '全部会话', reviewer: 'MainAgent', reviewedAt: stamp, source: SOURCE });
    added++;
  }
  data.version = version;
  data.updatedAt = stamp;
  data.reviewStats = { ...(data.reviewStats || {}), ...statsPatch, lastSource: SOURCE, lastReviewedAt: stamp, reviewed: data.review_rules.length };
  fs.writeFileSync(p, JSON.stringify(data, null, 2) + '\n', 'utf8');
  console.log(`${file}: +${added} rules, total=${data.review_rules.length}, version=${version}`);
}

const playbook = JSON.parse(fs.readFileSync(path.join(root, 'data/kb/sales_playbook.json'), 'utf8'));
const bags = JSON.parse(fs.readFileSync(path.join(root, 'data/kb/industry/bags.json'), 'utf8'));
const oldGenCount = playbook.review_rules?.length || 0;
const oldIndCount = bags.review_rules?.length || 0;
// 先统计新增数再写入
const genSeen = new Set((playbook.review_rules || []).map((r) => String(r.rule || '').trim()));
const indSeen = new Set((bags.review_rules || []).map((r) => String(r.rule || '').trim()));
const genAdded = generalRules.filter(([r]) => !genSeen.has(r)).length;
const indAdded = industryRules.filter(([r]) => !indSeen.has(r)).length;
const newGen = oldGenCount + genAdded;
const newInd = oldIndCount + indAdded;

apply('data/kb/sales_playbook.json', generalRules, '2026-12-23-v22', {
  lastReviewAt: stamp, totalRules: newGen + newInd,
  generalRules: newGen, industryRules: newInd,
  lastRulesAdded: genAdded + indAdded, lastGeneralRulesAdded: genAdded, lastIndustryRulesAdded: indAdded,
  lastReviewer: 'MainAgent', lastReviewTs: now.getTime(), totalReviewRules: newInd,
});
apply('data/kb/industry/bags.json', industryRules, '2026-12-23-v12', {
  lastReviewAt: stamp, lastReviewedAt: stamp, lastReviewedChats: 19, lastRulesAdded: indAdded,
  lastReviewer: 'MainAgent', lastSource: SOURCE,
});