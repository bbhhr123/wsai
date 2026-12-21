// v0.7.33 QA：4 套销售方法论 Skill + 合规客户沟通话术精炼入知识库（56 条），按意图注入、知识库分类可见、合并保留复盘规则
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa733-'));
const pbFile = path.join(tmp, 'sales_playbook.json');
const indFile = path.join(tmp, 'bags.json');
fs.copyFileSync(path.join(ROOT, 'data/kb/sales_playbook.json'), pbFile);
fs.copyFileSync(path.join(ROOT, 'data/kb/industry/bags.json'), indFile);
process.env.WSAI_PLAYBOOK_FILE = pbFile;
process.env.WSAI_INDUSTRY = 'bags';
process.env.WSAI_INDUSTRY_FILE = indFile;

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? ' :: ' + detail : '')); };

const EXPECT_GROUPS = { discovery: 12, deal_strategy: 11, buyer_psychology: 13, target_accounts: 8, compliant_scripts: 12 };
const pb = JSON.parse(read('data/kb/sales_playbook.json'));
const allRules = Object.values(pb.skill_methodology_v9 || {}).flat();
const kb = await import(modUrl('src/kb.js'));
const km = await import(modUrl('src/kbmanage.js'));
const mergeMod = await import(modUrl('scripts/merge-skill-methodology-v9.mjs'));

// 1) 知识库结构、来源、元信息和版本
try {
  assert(pb.skill_methodology_v9 && typeof pb.skill_methodology_v9 === 'object', '缺少 skill_methodology_v9');
  for (const [k, n] of Object.entries(EXPECT_GROUPS)) {
    assert(Array.isArray(pb.skill_methodology_v9[k]) && pb.skill_methodology_v9[k].length === n, `${k} 应为 ${n} 条`);
  }
  assert(allRules.length === 56, `总规则数应为 56，实际 ${allRules.length}`);
  assert(allRules.every((x) => typeof x === 'string' && x.trim().length >= 12 && x.length <= 130), '规则文本长度异常');
  assert(new Set(allRules).size === 56, '规则存在重复');
  assert(!allRules.some((x) => /定金|Guangdong|免费寄样|免费打样/.test(x)), '规则含冲突条款');
  assert(/^2026-12-21-v(?:1[0-9]|[2-9]\d)$/.test(pb.version), `version=${pb.version}`);
  assert(/^2026-12-21 \d{2}:\d{2}$/.test(pb.updatedAt), `updatedAt=${pb.updatedAt}`);
  for (const needle of ['客户需求与商机判断', '重点商机赢单策略', '消费者心理与营销策略', '目标客户筛选与触达', '合规客户沟通话术']) {
    assert((pb.sources || []).some((x) => String(x).includes(needle)), `来源缺少 ${needle}`);
  }
  const st = kb.salesPlaybookStats();
  assert(st.loaded && st.sections >= 52 && st.sources >= 49 && st.industry?.name === '箱包', JSON.stringify(st));
  check('知识库结构：5 组 56 条规则、5 套来源署名、版本 v10、统计生效', true);
} catch (e) { check('知识库结构：5 组 56 条规则、5 套来源署名、版本 v10、统计生效', false, e.message); }

// 2) 按意图注入：价格/合规/健康/需求/目标客户/决策链/跟进/产品卡片，且全部 ≤5600
try {
  const price = kb.buildSalesPlaybookContext('too expensive, other supplier cheaper, can you discount?', {}, 'contacted');
  assert(price.length <= 5600, `price len=${price.length}`);
  assert(price.includes('技能包·重点商机：') && price.includes('技能包·买家心理：') && price.includes('技能包·合规话术：'), '价格场景缺少技能包注入');
  const priceComp = price.split('\n').filter((x) => x.includes('技能包·合规话术：')).join('\n');
  assert(/报价|同口径|事实分层|产品型号|发送前逐句自检/.test(priceComp) && !/健康|停用|就医/.test(priceComp), '价格场景合规注入不匹配: ' + priceComp);

  const health = kb.buildSalesPlaybookContext('I have a skin allergy after using the patch, what should I do?', {}, 'contacted');
  assert(health.length <= 5600 && health.includes('技能包·合规话术：'), '健康场景未注入合规规则');
  assert(/停用|就医|医生/.test(health) && /高风险|持牌|专业人士/.test(health), '健康场景缺少停用/就医/专业人士边界');
  assert(!health.includes('技能包·买家心理：'), '健康症状场景不应注入促单型买家心理');

  const tax = kb.buildSalesPlaybookContext('my tax and legal advisor will review the contract', {}, 'contacted');
  assert(/技能包·合规话术：.*(金融|法律|税务|持牌)/.test(tax) && !/停用|就医|不推套餐/.test(tax), '金融/法律/税务场景注入异常');

  const fresh = kb.buildSalesPlaybookContext('hello, I am looking for a new supplier for handbags, need catalog', { product: 'handbags' }, 'new');
  assert(fresh.length <= 5600 && fresh.includes('技能包·需求与商机：') && /诊断|确认|复述|下一步/.test(fresh), '新询盘需求诊断未注入');

  const target = kb.buildSalesPlaybookContext('I need wholesale distributor for my brand, first order', {}, 'new');
  assert(target.length <= 5600 && target.includes('技能包·目标客户：'), '品牌/首单场景未注入目标客户规则');

  const follow = kb.buildSalesPlaybookContext('No reply yet, should I follow up?', {}, 'followup');
  assert(follow.length <= 5600 && follow.includes('技能包·目标客户：') && /频率|停止|拒绝|没回复|不连续/.test(follow), '跟进场景未注入触达上限规则');

  const decision = kb.buildSalesPlaybookContext('my boss and procurement manager handle decision', {}, 'contacted');
  assert(decision.length <= 5600 && /决策链|单线|第二联系人|引荐|决策人/.test(decision), '决策链场景未注入');

  const mat = kb.buildSalesPlaybookContext('Need waterproof PU leather bag with custom logo', { product: 'handbags' }, 'contacted');
  assert(/箱包术语\/知识：/.test(mat) && /箱包对话技巧：/.test(mat) && mat.length <= 5600, '行业术语/对话技巧被新规则挤出');

  const card = kb.buildSalesPlaybookContext('Cheapest handbags 50 pcs, show me photo', { product: 'handbags', qty_num: 50 }, 'contacted');
  assert(card.length <= 5600 && card.includes('产品卡片与兑现纪律（箱包）：'), '产品卡片规则缺失或超长');

  const sample = kb.buildSalesPlaybookContext('Can I get a sample?', {}, 'contacted');
  assert(sample.length <= 5600 && sample.includes('样品硬规则：') && !/^- (?:MOQ 硬规则|MOQ 规则)：/m.test(sample), '样品场景仍被 MOQ 规则污染');
  check('按意图注入：五类技能规则与原有硬规则/行业术语/产品卡片/样品过滤共存且 ≤5600', true);
} catch (e) { check('按意图注入：五类技能规则与原有硬规则/行业术语/产品卡片/样品过滤共存且 ≤5600', false, e.message); }

// 3) 知识库管理页可读可编辑：新增两组分类与中文标签
try {
  const d = km.getKbManageData();
  const comp = d.general.sections.find((s) => s.id === 'skill_methodology_v9.compliant_scripts');
  const disc = d.general.sections.find((s) => s.id === 'skill_methodology_v9.discovery');
  const deal = d.general.sections.find((s) => s.id === 'skill_methodology_v9.deal_strategy');
  const psyc = d.general.sections.find((s) => s.id === 'skill_methodology_v9.buyer_psychology');
  const targ = d.general.sections.find((s) => s.id === 'skill_methodology_v9.target_accounts');
  assert(comp && comp.count === 12 && comp.label.includes('合规客户沟通话术') && comp.items.some((x) => /停用|就医/.test(x.text)), '合规话术分类异常');
  assert(disc?.count === 12 && deal?.count === 11 && psyc?.count === 13 && targ?.count === 8, '其余四组分类条目数异常');
  assert(disc.label.includes('销售方法论技能包') && disc.label.includes('需求与商机判断'), '分类中文标签异常: ' + disc?.label);
  check('知识库管理页：技能包 5 个子分类与中文标签/条目完整可读', true);
} catch (e) { check('知识库管理页：技能包 5 个子分类与中文标签/条目完整可读', false, e.message); }

// 4) 合并脚本幂等且保留线上通用复盘规则/其它字段
try {
  const mfile = path.join(tmp, 'merge-test.json');
  const base = JSON.parse(fs.readFileSync(pbFile, 'utf8'));
  base.review_rules = [{ rule: 'QA通用复盘规则-必须保留', scope: 'general', ts: '2026-12-21 00:01' }];
  base.reviewStats = { generalRules: 1, industryRules: 13 };
  base.custom_keep = ['保留字段'];
  fs.writeFileSync(mfile, JSON.stringify(base, null, 2));
  const r1 = mergeMod.mergeSkillMethodology(mfile, '2026-12-21 12:34');
  const d1 = JSON.parse(fs.readFileSync(mfile, 'utf8'));
  assert(r1.rules === 56 && r1.reviewRulesKept === 1, `merge 返回异常 ${JSON.stringify(r1)}`);
  assert(d1.review_rules?.length === 1 && d1.review_rules[0].rule === 'QA通用复盘规则-必须保留', '合并未保留 review_rules');
  assert(d1.reviewStats?.industryRules === 13 && d1.custom_keep?.[0] === '保留字段', '合并未保留其它字段');
  assert(d1.updatedAt === '2026-12-21 12:34' && d1.version === '2026-12-21-v11', '合并元信息异常');
  const sourceCount = d1.sources.length;
  mergeMod.mergeSkillMethodology(mfile, '2026-12-21 12:34');
  const d2 = JSON.parse(fs.readFileSync(mfile, 'utf8'));
  assert(d2.sources.length === sourceCount && Object.values(d2.skill_methodology_v9).flat().length === 56, '合并脚本不幂等');
  check('合并脚本：只更新技能包/元信息/来源，保留复盘规则与既有字段，重复执行不膨胀', true);
} catch (e) { check('合并脚本：只更新技能包/元信息/来源，保留复盘规则与既有字段，重复执行不膨胀', false, e.message); }

// 5) 规则可达性：模拟多轮不同意图查询，56 条都能在合适场景被路由到
try {
  const all = new Set(allRules);
  const seen = new Set();
  const seeds = [
    'hi', 'hello need handbags', 'looking for supplier', 'need details for backpack', 'what is your catalog',
    'price?', 'too expensive', 'other supplier cheaper', 'can you discount', 'best price please', 'how much for 100 pcs',
    'consider later', 'maybe next month', 'thinking about it', 'worried about quality', 'is it safe? certification?',
    'do you have certificate', 'factory audit', 'payment terms', 'ready to confirm order', 'want to place order', 'send PI',
    'sample?', 'can I get sample', 'no need', 'not interested', 'stop messaging', 'no reply yet', 'follow up please',
    'wholesale distributor for my brand', 'amazon seller first order', 'shopify store bulk order', 'health allergy',
    'skin rash after patch', 'doctor treatment', 'loan invest profit guarantee', 'tax invoice?', 'refund policy', 'complaint',
    'I have a skin allergy', 'medical device', 'allergic reaction', 'promise me lowest price', 'is it guaranteed?',
    'need food certification', 'what is MOQ?', 'can I get free sample?', 'I have my own brand', 'do you support dropship',
    'send me photo', 'cheapest handbags 50 pcs show me photo', 'I will visit your website and reply tomorrow',
    'I need bag but worried quality', 'my budget is 2 usd', 'can you make custom logo', 'do you have real factory',
    'reply now urgent', 'my boss and procurement manager handle decision', 'who is the decision maker in your team',
    'cold outreach buyer list',
  ];
  const queries = seeds.slice();
  for (let i = 0; i < 700; i++) {
    const base = seeds[i % seeds.length];
    queries.push(`${base} ${String.fromCharCode(97 + (i % 26)).repeat((i % 7) + 1)} ${(i * 13) % 97}`);
  }
  for (const t of queries) {
    const st = /no reply|follow up|reply now/i.test(t) ? 'followup' : (/hello|hi|need|looking|catalog|details/i.test(t) ? 'new' : 'contacted');
    const ctx = kb.buildSalesPlaybookContext(t, {}, st);
    for (const line of ctx.split('\n')) {
      if (!line.includes('技能包·')) continue;
      const rule = line.split('：').slice(1).join('：');
      if (all.has(rule)) seen.add(rule);
    }
  }
  assert(seen.size === 56, `规则可达 ${seen.size}/56`);
  check('规则可达性：模拟多意图查询覆盖全部 56 条规则（56/56）', true);
} catch (e) { check('规则可达性：模拟多意图查询覆盖全部 56 条规则（56/56）', false, e.message); }

// 6) 静态资源与标签检查
try {
  const kbSrc = read('src/kb.js');
  const kmSrc = read('src/kbmanage.js');
  const rcSrc = read('src/rulecards.js');
  assert((kbSrc.includes('scoreRuleCards') && rcSrc.includes('skill_methodology_v9') && rcSrc.includes('compliant_scripts')) || (kbSrc.includes("'skill_methodology_v9'") && kbSrc.includes("'compliant_scripts'") && kbSrc.includes('pushSmV9')), 'kb.js 未接入技能包');
  assert(kmSrc.includes('skill_methodology_v9:') && kmSrc.includes('compliant_scripts:'), 'kbmanage.js 缺少中文标签');
  check('静态检查：kb.js 注入与 kbmanage.js 中文标签已接入', true);
} catch (e) { check('静态检查：kb.js 注入与 kbmanage.js 中文标签已接入', false, e.message); }

const passed = results.filter((r) => r.ok).length;
console.log(`\nQA_v0733_RESULT checks=${results.length} passed=${passed} allPass=${passed === results.length}`);
process.exit(passed === results.length ? 0 : 1);