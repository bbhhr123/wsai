// v0.7.28 专项回归：MainAgent 亲自复盘（去站内 LLM/去设置页按钮）+ 通用销售库/箱包行业库分离 + 产品卡片/承诺修复回归
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const qaData = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa728-'));
process.env.DATA_DIR = qaData;
const tmpPb = path.join(qaData, 'sales_playbook.json');
const tmpInd = path.join(qaData, 'bags.json');
fs.copyFileSync(path.join(ROOT, 'data', 'kb', 'sales_playbook.json'), tmpPb);
fs.copyFileSync(path.join(ROOT, 'data', 'kb', 'industry', 'bags.json'), tmpInd);
for (const f of [tmpPb, tmpInd]) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  j.review_rules = [];
  if (j.reviewStats) { j.reviewStats.generalRules = 0; j.reviewStats.industryRules = 0; j.reviewStats.totalRules = 0; }
  fs.writeFileSync(f, JSON.stringify(j, null, 2));
}
process.env.WSAI_PLAYBOOK_FILE = tmpPb;
process.env.WSAI_INDUSTRY_FILE = tmpInd;
process.env.WSAI_INDUSTRY = 'bags';

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const bjMinuteRe = /^2026-\d{2}-\d{2} \d{2}:\d{2}$/;
const minuteNow = () => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const g = (t) => parts.find((p) => p.type === t)?.value || '';
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}`;
};

const [screen, db, kb, review] = await Promise.all([
  import(modUrl('src/screen.js')), import(modUrl('src/db.js')),
  import(modUrl('src/kb.js')), import(modUrl('src/review.js')),
]);

const LINKS = {
  catalog: 'https://orientcarry.com/en/products',
  categories: 'https://orientcarry.com/en/categories',
  custom: 'https://orientcarry.com/en/custom',
  quote: 'https://orientcarry.com/en/contact',
  category: (cat) => `https://orientcarry.com/en/c/${cat || 'products'}`,
};
const PRODUCTS = [
  { sku: 'WG-SS1744', title: "Women's Handbag with Reinforced Top Handle", url: 'https://orientcarry.com/en/p/wg-ss1744-handbag', img: 'https://orientcarry.com/wp/wp-content/uploads/2026/12/WG-SS1744-featured-01.jpg', category: 'womens-bags', categoryName: "Women's Bags" },
  { sku: 'WG-SS1745', title: 'Practical Handbag in PU Leather for Daily Carry', url: 'https://orientcarry.com/en/p/wg-ss1745-handbag', img: 'https://orientcarry.com/wp/wp-content/uploads/2026/12/WG-SS1745-featured-01.jpg', category: 'womens-bags', categoryName: "Women's Bags" },
];

const checks = [];
const add = (name, fn) => checks.push({ name, fn });

add('语法与静态资源：全部 JS --check；静态资源 v35；去除站内复盘按钮/路由/LLM 依赖', () => {
  const files = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => path.join('src', f));
  files.push(path.join('public', 'app.js'));
  for (const f of fs.readdirSync(path.join(ROOT, 'scripts')).filter((x) => x.endsWith('.mjs'))) files.push(path.join('scripts', f));
  for (const f of files) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    assert(r.status === 0, `${f}: ${r.stderr || r.stdout}`);
  }
  const html = read('public/index.html');
  const jsV = (html.match(/\/app\.js\?v=(\d+)/) || [])[1];
  const cssV = (html.match(/\/style\.css\?v=(\d+)/) || [])[1];
  assert(jsV && cssV && jsV === cssV && Number(jsV) >= 35, `静态资源版本异常 js=${jsV} css=${cssV}`);
  for (const id of ['reviewStatus', 'btnReviewChats', 'reviewResult']) assert(!html.includes(`id="${id}"`), `设置页不应再有 ${id}`);
  assert(!html.includes('一键收集未保存聊天'), '设置页不应再有一键复盘按钮');
  const app = read('public/app.js');
  assert(!app.includes('/api/review/') && !app.includes('refreshReviewStatus') && !app.includes('btnReviewChats'), '前端仍残留复盘接口/按钮逻辑');
  assert(app.includes('通用复盘规则') && app.includes('行业技能库') && app.includes('行业复盘规则'), '设置页未展示通用库/行业库统计');
  const css = read('public/style.css');
  assert(!css.includes('.review-train') && !css.includes('.review-result'), '样式仍残留复盘按钮样式');
  const serverSrc = read('src/server.js');
  assert(!serverSrc.includes('/api/review/') && !serverSrc.includes('runReviewCycle') && !serverSrc.includes('getReviewStatus'), '服务端仍残留复盘接口或旧 import');
  const reviewSrc = read('src/review.js');
  assert(!reviewSrc.includes("from './llm.js'") && !reviewSrc.includes('runReviewCycle') && !reviewSrc.includes('callReviewModel'), 'review.js 仍依赖站内 LLM/旧复盘函数');
  assert(reviewSrc.includes('scope') && reviewSrc.includes('industry_rules') && reviewSrc.includes('WSAI_INDUSTRY'), 'review.js 未实现通用/行业规则分库');
  const cli = read('scripts/review-chats.mjs');
  for (const flag of ['--status', '--collect-only', '--list-pending', '--apply-review', '--clean-rules', '--purge-rules', '--limit']) assert(cli.includes(flag), `CLI 缺少 ${flag}`);
  assert(!cli.includes('runReviewCycle'), 'CLI 仍调用旧站内模型复盘');
});

add('产品策略：Malick “Pitcher and price” 已知女包+50 触发发图；泛泛 catalog 不触发', () => {
  const hist = [
    { dir: 'in', text: 'Handbags 50 bags price' }, { dir: 'in', text: 'The lowest one' },
    { dir: 'out', text: 'Here you go 👍' }, { dir: 'in', text: 'Pitcher and price ?' },
  ];
  const slots = { product: 'handbags', qty_num: 50, market: 'Pakistan' };
  const p = screen.buildSalesPolicy(hist, slots, PRODUCTS, 'Pitcher and price ?');
  assert(p.asksPhoto && p.photoReady && p.concreteDemand && p.canImages, JSON.stringify(p));
  assert(p.wantsBudget, '最近来信 cheapest/lowest 应保留预算意图');
  const p1 = screen.buildSalesPolicy([{ dir: 'in', text: 'Can you send me your catalog with best selling designs and clear photos?' }], { product: 'backpacks', qty_num: 300 }, [PRODUCTS[0]], 'Can you send me your catalog with best selling designs and clear photos?');
  assert(!p1.photoReady && !p1.canImages, `泛泛 catalog+photos 不应触发产品卡片: ${JSON.stringify(p1)}`);
});

add('空口承诺修复："Here\'s the style with photo" 无图无链接必须补真实链接或改问需求；发卡片时不强塞', () => {
  const p = { canShare: true, autoLink: false, repeated: false, qualified: true, signals: 4, specificStyleKnown: false, wantsBudget: true, acceptsOffer: false, concreteDemand: true, budgetReady: true, photoReady: true };
  const out = screen.enforceLinkAndPromise([{ t: "Here's the style with photo 👇", zh: '这是款式和图片' }], { policy: p, quote: { asked: true }, links: LINKS, matched: PRODUCTS, lang: 'en' });
  assert(out.length === 1 && /orientcarry\.com\/en\//.test(out[0].t), `无链接时未补真实链接: ${JSON.stringify(out)}`);
  assert(/orientcarry\.com/.test(out[0].zh), '中文译文未同步补链接');
  const noShare = screen.enforceLinkAndPromise([{ t: "Here's the style with photo 👇", zh: '' }], { policy: { ...p, canShare: false }, quote: { asked: true }, links: LINKS, matched: [], lang: 'en' });
  assert(!/photo/i.test(noShare[0].t) || /orientcarry|quantity|style|market/i.test(noShare[0].t), `无分享权限仍空口承诺: ${JSON.stringify(noShare)}`);
  const withCards = screen.enforceLinkAndPromise([{ t: "Here's the style with photo 👇", zh: '' }], { policy: p, quote: { asked: true }, links: LINKS, matched: PRODUCTS, lang: 'en', willSendCards: true });
  assert(withCards[0].t === "Here's the style with photo 👇", '发卡片时不应硬塞目录链接');
});

add('链接错位回归：剥离 /p/ 产品链接后产品名不能配无关中文分类链接', () => {
  const p = { canShare: true, autoLink: false, repeated: false, qualified: false, signals: 1, specificStyleKnown: false, wantsBudget: false, acceptsOffer: false, concreteDemand: false, budgetReady: false, photoReady: false };
  const out = screen.enforceLinkAndPromise([{ t: "Women's Handbag with Reinforced Top Handle (PU leather): https://orientcarry.com/en/p/wg-ss1744-handbag", zh: "女士包：https://orientcarry.com/en/p/wg-ss1744-handbag" }], { policy: p, quote: {}, links: LINKS, matched: PRODUCTS, lang: 'en' });
  assert(out.length === 1 && !/\/p\//.test(out[0].t) && !/orientcarry|分类|产品总目录/.test(out[0].zh || ''), `剥离产品链接后中文译文仍错位: ${JSON.stringify(out)}`);
});

add('知识库分库：通用销售库 sales_playbook.json 与箱包行业库 industry/bags.json 独立；术语/对话技巧/产品卡片按需注入', () => {
  const pb = JSON.parse(fs.readFileSync(tmpPb, 'utf8'));
  const bags = JSON.parse(fs.readFileSync(tmpInd, 'utf8'));
  assert(/^2026-12-21-v(?:[7-9]|1[0-9])$/.test(pb.version), `version=${pb.version}`);
  assert(bjMinuteRe.test(pb.updatedAt), `updatedAt=${pb.updatedAt}`);
  assert(pb.scope === 'general-sales-negotiation', '通用库缺少 scope 标识');
  assert(!Array.isArray(pb.product_cards_v9), '通用库不应再混放箱包专属产品卡片规则');
  assert(bags.industry === 'bags' && bags.name === '箱包' && bjMinuteRe.test(bags.updatedAt), '箱包行业库元信息异常');
  assert(Array.isArray(bags.glossary) && bags.glossary.length >= 12, '箱包术语不足');
  assert(Array.isArray(bags.dialogue_tips) && bags.dialogue_tips.length >= 10, '箱包对话技巧不足');
  assert(Array.isArray(bags.product_card_policy) && bags.product_card_policy.length >= 4, '行业产品卡片纪律缺失');
  const st = kb.salesPlaybookStats();
  assert(st.reviewRules === (pb.review_rules || []).length && st.sections >= 49 && st.industry && st.industry.name === '箱包' && st.industry.reviewRules === (bags.review_rules || []).length, JSON.stringify(st));
  const cardCtx = kb.buildSalesPlaybookContext('Cheapest handbags 50 pcs, show me photo', { product: 'handbags', qty_num: 50 }, 'contacted');
  assert(cardCtx.includes('产品卡片与兑现纪律（箱包）：') && cardCtx.length <= 5600, '箱包产品卡片规则未注入或超长');
  const normalCtx = kb.buildSalesPlaybookContext('hello, how are you', {}, 'new');
  assert(!normalCtx.includes('产品卡片与兑现纪律：'), '普通寒暄不应注入产品卡片规则');
  const matCtx = kb.buildSalesPlaybookContext('Need waterproof PU leather bag with custom logo', { product: 'handbags' }, 'contacted');
  assert(/箱包术语\/知识：/.test(matCtx) && /箱包对话技巧：/.test(matCtx), '涉及行业词时未注入箱包术语/对话技巧');
  assert(matCtx.length <= 5600, `上下文超长 ${matCtx.length}`);
});

add('归档收集 + MainAgent 规则导入：通用/行业分开落盘、清洗越权规则、去重、幂等、上下文注入', async () => {
  const jid = '923006905961@s.whatsapp.net';
  db.touchContact(jid, 'Malick Nasir');
  db.addMessage({ id: 'm1', jid, dir: 'in', sender: 'customer', type: 'text', text: 'Handbags 50 bags price, cheapest one', translated: '女包50个价格，最便宜的', ts: Date.now() - 60000 });
  db.addMessage({ id: 'm2', jid, dir: 'out', sender: 'ai', type: 'text', text: 'Here you go 👍', translated: '给你 👍', ts: Date.now() - 50000, ack: 3 });
  db.addMessage({ id: 'm3', jid, dir: 'in', sender: 'customer', type: 'text', text: 'Pitcher and price ?', translated: '请发图片和价格?', ts: Date.now() - 40000 });
  const st0 = review.getReviewStatus();
  assert(st0.pendingChats === 1 && st0.pendingReviews === 0 && st0.archivedChats === 0, JSON.stringify(st0));

  const c1 = review.collectUnsavedChats({ limit: 200 });
  assert(c1.collected === 1 && c1.remainingAfterCollect === 0, `归档失败: ${JSON.stringify(c1)}`);
  const archiveFile = path.join(qaData, 'chat_archive', fs.readdirSync(path.join(qaData, 'chat_archive'))[0]);
  assert(fs.existsSync(archiveFile), '按会话归档 JSON 文件未生成');
  const archDoc = JSON.parse(fs.readFileSync(archiveFile, 'utf8'));
  assert(archDoc.messages.length === 3 && archDoc.messages[0].id === 'm1', '归档文件内容不完整');
  assert(db.getArchive(jid)?.review_status === 'pending', '新归档应为待复盘');
  assert(review.collectUnsavedChats({ limit: 200 }).collected === 0, '无新消息时不应重复收集');
  const pending = review.getPendingReviewTranscripts({ limit: 5 });
  assert(pending.length === 1 && pending[0].customer === 'Malick Nasir' && pending[0].transcript.includes('Pitcher and price ?'), '待复盘会话文本异常');

  // sanitizer 单元断言
  assert(review.sanitizeRuleForKb('客户要报价时先给价格区间并标注币种') === '', '应拒绝价格区间规则');
  assert(review.sanitizeRuleForKb('报价直接按 FOB 报价并写 USD') === '', '应拒绝 FOB 报价规则');
  assert(review.sanitizeRuleForKb('收定金 deposit 后安排生产') === '', '应拒绝定金规则');
  assert(review.sanitizeRuleForKb('每个品类各发 1~3 张卡片') === '', '应拒绝每品类各发/1~3卡规则');
  const cleaned = review.sanitizeRuleForKb('客户问款式时发 1~3 张产品卡片并确认数量');
  assert(cleaned.includes('1~2') && cleaned.includes('产品卡片'), `卡片数量未压缩: ${cleaned}`);

  const payload = {
    reviews: [{
      jid, customer: 'Malick Nasir', score: 55, summary: '空口承诺没发图；箱包材质确认不足',
      issues: [
        { type: 'empty_promise', severity: 'high', excerpt: 'Here you go 👍', why: '说了 Here you go 但没有给链接或产品图', rule: '客户接受款式推荐后必须真实发送 1~2 张产品图卡片，不能只回 Here you go 或产品标题。' },
        { type: 'empty_promise', severity: 'medium', excerpt: 'Here you go 👍', why: '重复问题', rule: '客户接受款式推荐后必须真实发送 1~2 张产品图卡片，不能只回 Here you go 或产品标题。' },
        { type: 'industry_term', severity: 'high', excerpt: 'Pitcher and price ?', why: '客户拼写 Pitcher=Picture，需先发真实产品图再确认数量与目的港', scope: 'industry', rule: '客户说 Pitcher/picture/photo 并问价时，先发 1~2 张真实产品图或卡片，再问数量与目的港，不空口承诺。' },
        { type: 'bad_policy', severity: 'high', excerpt: '', why: '与公司红线冲突', rule: '客户要报价时先给价格区间并标注 FOB 报价。' },
      ],
    }],
    general_rules: [
      '任何承诺发图或发链接都必须真实兑现，否则改成先问品类和数量。',
      '发图后要用一句话确认数量和贸易术语，推动进入报价。',
      '发图后要用一句话确认数量和贸易术语，推动进入报价。',
    ],
    industry_rules: [
      '客户说 waterproof 时先确认是防泼水还是防雨，并确认面料涂层或防水拉链工艺，不笼统承诺完全防水。',
      '客户说 leather 时先确认 PU leather 还是 genuine leather，并说明质感与预算差异。',
      '客户说 leather 时先确认 PU leather 还是 genuine leather，并说明质感与预算差异。',
      '收定金后才安排打样。',
      '每个品类各发 3 张卡片。',
    ],
  };
  const r1 = review.applyAgentReview(payload, { reviewer: 'MainAgent' });
  assert(r1.ok && r1.reviewed === 1, `首次导入失败: ${JSON.stringify(r1)}`);
  assert(r1.generalRulesAdded === 3, `通用规则数应为3，实际 ${r1.generalRulesAdded}`);
  assert(r1.industryRulesAdded === 3, `行业规则数应为3，实际 ${r1.industryRulesAdded}`);
  assert(r1.rulesAdded === 6 && r1.skippedRules.length >= 4, `新增/跳过数量异常: added=${r1.rulesAdded} skipped=${r1.skippedRules.length}`);
  assert(db.getArchive(jid)?.review_status === 'reviewed' && db.getArchive(jid).ai_issue_count === 3, `归档状态未标记已复盘: ${JSON.stringify(db.getArchive(jid))}`);

  const pb1 = JSON.parse(fs.readFileSync(tmpPb, 'utf8'));
  const ind1 = JSON.parse(fs.readFileSync(tmpInd, 'utf8'));
  assert(pb1.review_rules.length === 3 && pb1.review_rules.every((x) => x.scope === 'general' && x.source === 'main_agent_review' && x.reviewer === 'MainAgent'), '通用库规则落盘异常');
  assert(ind1.review_rules.length === 3 && ind1.review_rules.every((x) => x.scope === 'industry' && x.industry === 'bags'), '行业库规则落盘异常');
  assert(!JSON.stringify(pb1.review_rules).includes('waterproof'), '行业规则不应写入通用库');
  assert(!JSON.stringify(ind1.review_rules).includes('任何承诺发图'), '通用规则不应写入行业库');
  assert(bjMinuteRe.test(pb1.updatedAt) && bjMinuteRe.test(ind1.updatedAt), `更新时间需精确到分钟: ${pb1.updatedAt} / ${ind1.updatedAt}`);
  assert(pb1.reviewStats.generalRules === 3 && pb1.reviewStats.industryRules === 3 && pb1.reviewStats.totalRules === 6, 'reviewStats 计数异常');
  assert(pb1.sources.some((s) => s.includes('MainAgent 复盘 1 个会话') && s.includes('sales_playbook.json') && s.includes('industry/bags.json')), 'sources 未记录分库复盘来源');
  const reportDir = path.join(qaData, 'kb', 'reviews');
  assert(fs.readdirSync(reportDir).some((f) => f.endsWith('.json')), '复盘报告文件未生成');
  const st1 = review.getReviewStatus();
  assert(st1.pendingReviews === 0 && st1.reviewedChats === 1 && st1.totalReviewRules === 6 && st1.generalReviewRules === 3 && st1.industryReviewRules === 3, JSON.stringify(st1));

  // 刷新 mtime 让缓存重新读取，验证两类规则都注入 AI 上下文
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(tmpPb, future, future);
  fs.utimesSync(tmpInd, future, future);
  const ctx = kb.buildSalesPlaybookContext('Need waterproof PU leather bag, show me photos, 50 pcs price', { product: 'handbags', qty_num: 50 }, 'contacted');
  assert(ctx.includes('复盘硬规则（通用销售/谈判）：') && ctx.includes('任何承诺发图或发链接都必须真实兑现'), `通用复盘规则未注入 AI 上下文 len=${ctx.length} label=${ctx.includes('复盘硬规则（通用销售/谈判）：')}`);
  assert(ctx.includes('箱包复盘规则：') && ctx.includes('客户说 waterproof 时先确认'), '箱包复盘规则未注入 AI 上下文');

  // 幂等：相同内容再次导入不重复加规则
  const r2 = review.applyAgentReview(payload, { reviewer: 'MainAgent' });
  assert(r2.generalRulesAdded === 0 && r2.industryRulesAdded === 0 && r2.rulesAdded === 0, `重复导入未去重: ${JSON.stringify(r2)}`);
  assert(JSON.parse(fs.readFileSync(tmpPb, 'utf8')).review_rules.length === 3 && JSON.parse(fs.readFileSync(tmpInd, 'utf8')).review_rules.length === 3, '幂等后规则数变化');

  // 新消息 → 重新归档为 pending
  db.addMessage({ id: 'm4', jid, dir: 'in', sender: 'customer', type: 'text', text: 'Send picture please', translated: '请发图片', ts: Date.now() });
  const c2 = review.collectUnsavedChats({ limit: 200 });
  assert(c2.collected === 1 && db.getArchive(jid)?.review_status === 'pending', '新消息后未重新进入待复盘');
  const pending2 = review.getPendingReviewTranscripts({ limit: 5 });
  assert(pending2.length === 1 && pending2[0].transcript.includes('Send picture please'), '新消息未进入待复盘文本');

  // 清洗：非破坏模式保留合法规则；全清模式两库同时清空
  const cleanKeep = review.cleanReviewRules({ all: false, reviewer: 'MainAgent' });
  assert(cleanKeep.removed === 0 && cleanKeep.generalReviewRules === 3 && cleanKeep.industryReviewRules === 3, `非破坏清洗异常: ${JSON.stringify(cleanKeep)}`);
  const cleanAll = review.cleanReviewRules({ all: true, reviewer: 'MainAgent' });
  assert(cleanAll.removed === 6 && cleanAll.generalReviewRules === 0 && cleanAll.industryReviewRules === 0, `全清异常: ${JSON.stringify(cleanAll)}`);
  assert(JSON.parse(fs.readFileSync(tmpPb, 'utf8')).review_rules.length === 0 && JSON.parse(fs.readFileSync(tmpInd, 'utf8')).review_rules.length === 0, '全清后两库仍残留规则');
  const st2 = review.getReviewStatus();
  assert(st2.pendingReviews === 1 && st2.totalReviewRules === 0, JSON.stringify(st2));

  // CLI --status 冒烟（继承临时 DATA_DIR/行业库环境）
  const cliRun = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'review-chats.mjs'), '--status'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, DATA_DIR: qaData, WSAI_PLAYBOOK_FILE: tmpPb, WSAI_INDUSTRY_FILE: tmpInd, WSAI_INDUSTRY: 'bags' } });
  assert(cliRun.status === 0, `CLI --status 失败: ${cliRun.stderr}`);
  const cliJson = JSON.parse(cliRun.stdout);
  assert(cliJson.reviewer === 'MainAgent' && cliJson.pendingReviews === 1 && cliJson.totalReviewRules === 0, `CLI 输出异常: ${cliRun.stdout.slice(0, 300)}`);
});

async function main() {
  const results = [];
  for (const c of checks) {
    try {
      await c.fn();
      results.push({ name: c.name, ok: true });
      console.log(`PASS ${c.name}`);
    } catch (e) {
      results.push({ name: c.name, ok: false, error: e.message });
      console.error(`FAIL ${c.name} → ${e.message}`);
      try { fs.rmSync(qaData, { recursive: true, force: true }); } catch {}
      process.exit(1);
    }
  }
  const outDir = path.join(ROOT, 'logs');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'qa-v0.7.28.json'), JSON.stringify({ version: '0.7.28', at: new Date().toISOString(), checks: results.length, passed: results.filter((r) => r.ok).length, allPass: true, results }, null, 2));
  console.log(`QA_RESULT checks=${results.length} passed=${results.length} allPass=true`);
  try { fs.rmSync(qaData, { recursive: true, force: true }); } catch {}
  process.exit(0);
}
main();