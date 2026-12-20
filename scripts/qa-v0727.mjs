// v0.7.27 专项回归：产品卡片/空承诺/图片请求修复 + 知识库 v9 + 对话归档/AI 复盘/规则回灌 + 设置页 UI 静态检查
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const qaData = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa727-'));
process.env.DATA_DIR = qaData;
const tmpPb = path.join(qaData, 'sales_playbook.json');
fs.copyFileSync(path.join(ROOT, 'data', 'kb', 'sales_playbook.json'), tmpPb);
process.env.WSAI_PLAYBOOK_FILE = tmpPb;

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

add('语法与静态资源：全部 JS --check，index 静态资源同版本 v34', () => {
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
  assert(jsV && cssV && jsV === cssV && Number(jsV) >= 34, `静态资源版本异常 js=${jsV} css=${cssV}`);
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

add('知识库 v9：product_cards_v9 注入 + review_rules 优先注入 + 更新时间精确到分钟', () => {
  const pb = JSON.parse(fs.readFileSync(tmpPb, 'utf8'));
  assert(/^2026-12-21-v9$/.test(pb.version), `version=${pb.version}`);
  assert(/^2026-12-21 \d{2}:\d{2}$/.test(pb.updatedAt), `updatedAt=${pb.updatedAt}`);
  assert(Array.isArray(pb.product_cards_v9) && pb.product_cards_v9.length >= 4, 'product_cards_v9 缺失');
  const st = kb.salesPlaybookStats();
  assert(st.reviewRules === 0 && st.sections >= 49, JSON.stringify(st));
  const cardCtx = kb.buildSalesPlaybookContext('Cheapest handbags 50 pcs, show me photo', { product: 'handbags', qty_num: 50 }, 'contacted');
  assert(cardCtx.includes('产品卡片与兑现纪律：') && cardCtx.length <= 5600, '产品卡片规则未注入或超长');
  const normalCtx = kb.buildSalesPlaybookContext('hello, how are you', {}, 'new');
  assert(!normalCtx.includes('产品卡片与兑现纪律：'), '普通寒暄不应注入产品卡片规则');
});

add('对话归档 + AI 复盘 + 规则回灌（假 LLM 隔离 E2E）：按会话保存、去重、幂等、新消息重新复盘、并发保护', async () => {
  const jid = '923006905961@s.whatsapp.net';
  db.touchContact(jid, 'Malick Nasir');
  db.addMessage({ id: 'm1', jid, dir: 'in', sender: 'customer', type: 'text', text: 'Handbags 50 bags price, cheapest one', translated: '女包50个价格，最便宜的', ts: Date.now() - 60000 });
  db.addMessage({ id: 'm2', jid, dir: 'out', sender: 'ai', type: 'text', text: 'Here you go 👍', translated: '给你 👍', ts: Date.now() - 50000, ack: 3 });
  db.addMessage({ id: 'm3', jid, dir: 'in', sender: 'customer', type: 'text', text: 'Pitcher and price ?', translated: '请发图片和价格?', ts: Date.now() - 40000 });
  const st0 = review.getReviewStatus();
  assert(st0.pendingChats === 1 && st0.pendingReviews === 0 && st0.archivedChats === 0, JSON.stringify(st0));

  let calls = 0;
  const fakeLlm = async (msgs, opts) => {
    calls++;
    assert(opts && opts.jsonMode === true && opts.timeoutMs === 32000, '复盘 LLM 参数异常');
    assert(msgs[0].content.includes('空口承诺') && msgs[1].content.includes('Malick Nasir'), '复盘提示词缺少质检点或聊天记录');
    return JSON.stringify({
      reviews: [{
        jid, customer: 'Malick Nasir', score: 52, summary: '空口承诺没发图，MOQ 说教',
        issues: [
          { type: 'empty_promise', severity: 'high', excerpt: 'Here you go 👍', why: '说了 Here you go 但没有给链接或产品图', rule: '客户接受款式推荐后必须真实发送1~2张产品图卡片，不能只回 Here you go 或产品标题。' },
          { type: 'empty_promise', severity: 'medium', excerpt: 'Here you go 👍', why: '重复问题', rule: '客户接受款式推荐后必须真实发送1~2张产品图卡片，不能只回 Here you go 或产品标题！' },
        ],
      }],
      global_rules: ['任何承诺发图或发链接都必须真实兑现，否则改成先问品类和数量。'],
    });
  };
  const r1 = await review.runReviewCycle({ llmFn: fakeLlm });
  assert(r1.ok && r1.collected === 1 && r1.reviewed === 1 && r1.rulesAdded === 2, `首次复盘结果异常: ${JSON.stringify(r1)}`);
  assert(calls === 1 && r1.reviews.length === 1 && r1.reviews[0].issues.length === 2, '复盘结果解析异常');
  assert(db.getArchive(jid)?.review_status === 'reviewed' && db.getArchive(jid).ai_issue_count === 2 && db.getArchive(jid).rules_added === 1, `归档状态未标记已复盘: ${JSON.stringify(db.getArchive(jid))}`);
  const archiveFile = path.join(qaData, 'chat_archive', fs.readdirSync(path.join(qaData, 'chat_archive'))[0]);
  assert(fs.existsSync(archiveFile), '按会话归档 JSON 文件未生成');
  const archDoc = JSON.parse(fs.readFileSync(archiveFile, 'utf8'));
  assert(archDoc.messages.length === 3 && archDoc.messages[0].id === 'm1', '归档文件内容不完整');
  const reportDir = path.join(qaData, 'kb', 'reviews');
  assert(fs.readdirSync(reportDir).some((f) => f.endsWith('.json')), '复盘报告文件未生成');
  const pb1 = JSON.parse(fs.readFileSync(tmpPb, 'utf8'));
  assert(pb1.review_rules.length === 2 && /^2026-12-21 \d{2}:\d{2}$/.test(pb1.updatedAt), `规则未写入知识库或更新时间异常: ${JSON.stringify(pb1.reviewStats)}`);
  assert(pb1.review_rules[0].rule.includes('产品图卡片') && pb1.review_rules[1].type === 'global', '规则内容/类型异常');
  assert(pb1.sources.some((s) => s.includes('对话复盘 2026-12-21')), 'sources 未记录复盘来源');

  // 知识库上下文能读到复盘规则（强制刷新 mtime 避免文件系统同毫秒缓存）
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(tmpPb, future, future);
  const ctx = kb.buildSalesPlaybookContext('show me the cheapest handbags', { product: 'handbags', qty_num: 50 }, 'contacted');
  assert(ctx.includes('复盘硬规则（必须遵守）：') && ctx.includes('产品图卡片'), '复盘规则未注入 AI 上下文');
  const st1 = review.getReviewStatus();
  assert(st1.pendingReviews === 0 && st1.reviewedChats === 1 && st1.totalReviewRules === 2, JSON.stringify(st1));

  // 幂等：无新消息时再跑不调用模型、不重复收集/复盘
  const r2 = await review.runReviewCycle({ llmFn: fakeLlm });
  assert(r2.collected === 0 && r2.reviewed === 0 && r2.rulesAdded === 0 && calls === 1, `重复运行不幂等: ${JSON.stringify(r2)}`);

  // 新消息 → 重新归档 → 重新复盘；相似规则去重，仅新增新规则
  db.addMessage({ id: 'm4', jid, dir: 'in', sender: 'customer', type: 'text', text: 'Send picture please', translated: '请发图片', ts: Date.now() });
  const fakeLlm2 = async () => JSON.stringify({
    reviews: [{ jid, customer: 'Malick Nasir', score: 70, summary: '仍然只承诺不兑现', issues: [
      { type: 'empty_promise', severity: 'high', excerpt: 'Here you go 👍', why: '旧问题重复', rule: '客户接受款式推荐后必须真实发送1~2张产品图卡片，不能只回 Here you go 或产品标题。' },
      { type: 'sales', severity: 'medium', excerpt: 'Send picture please', why: '没有推进价格确认', rule: '发图后要用一句话问客户目标数量和贸易术语，推动进入报价。' },
    ] }], global_rules: [] });
  const r3 = await review.runReviewCycle({ llmFn: fakeLlm2 });
  assert(r3.collected === 1 && r3.reviewed === 1 && r3.rulesAdded === 1, `新消息复盘/去重异常: ${JSON.stringify(r3)}`);
  const pb2 = JSON.parse(fs.readFileSync(tmpPb, 'utf8'));
  assert(pb2.review_rules.length === 3, `去重后规则数应为3，实际 ${pb2.review_rules.length}`);
  assert(pb2.reviewStats.totalRuns === 2 && pb2.reviewStats.lastRulesAdded === 1, 'reviewStats 计数异常');

  // 并发保护：一个复盘进行中第二个直接 busy 失败，避免重复调模型
  db.addMessage({ id: 'm5', jid, dir: 'in', sender: 'customer', type: 'text', text: 'price?', translated: '价格?', ts: Date.now() + 100 });
  const slowLlm = async () => { await sleep(120); return JSON.stringify({ reviews: [], global_rules: [] }); };
  const p1 = review.runReviewCycle({ llmFn: slowLlm });
  await sleep(15);
  let busyErr = null;
  try { await review.runReviewCycle({ llmFn: slowLlm }); } catch (e) { busyErr = e; }
  assert(busyErr && busyErr.busy, '并发复盘未被拦截');
  const r4 = await p1;
  assert(r4.ok, '首个并发复盘失败');
});

add('LLM 输出非法 JSON 时自动纠正重试一次；仍失败不破坏归档 pending 状态', async () => {
  const jid = '923006905962@s.whatsapp.net';
  db.touchContact(jid, 'Retry Buyer');
  db.addMessage({ id: 'r1', jid, dir: 'in', sender: 'customer', type: 'text', text: 'Need 100 bags price', translated: '要100个包价格', ts: Date.now() });
  db.addMessage({ id: 'r2', jid, dir: 'out', sender: 'ai', type: 'text', text: 'Here you go', ts: Date.now() + 1 });
  let n = 0;
  const retryLlm = async () => { n++; return n === 1 ? 'not json at all' : JSON.stringify({ reviews: [{ jid, customer: 'Retry Buyer', score: 60, summary: '空承诺', issues: [{ type: 'empty_promise', severity: 'high', excerpt: 'Here you go', why: '没有兑现', rule: '说 Here you go 时必须同时附带真实目录或产品链接。' }] }], global_rules: [] }); };
  const r = await review.runReviewCycle({ llmFn: retryLlm });
  assert(n === 2 && r.rulesAdded === 1 && r.reviewed === 1, `JSON 纠错重试异常: calls=${n} ${JSON.stringify(r)}`);
  db.addMessage({ id: 'r3', jid, dir: 'in', sender: 'customer', type: 'text', text: 'hello?', ts: Date.now() + 2 });
  let m = 0;
  const failLlm = async () => { m++; return 'still bad'; };
  let failErr = null;
  try { await review.runReviewCycle({ llmFn: failLlm }); } catch (e) { failErr = e; }
  assert(failErr && m === 2, '非法 JSON 两次失败应抛错且只尝试2次');
  assert(db.getArchive(jid)?.review_status === 'pending', '复盘失败不应把归档标成已复盘');
  const st = review.getReviewStatus();
  assert(st.pendingReviews === 1 && !st.busy, `失败后状态异常: ${JSON.stringify(st)}`);
});

add('设置页 UI 静态检查：复盘按钮/状态/结果区/暗语说明/缓存版本', () => {
  const html = read('public/index.html');
  for (const id of ['reviewStatus', 'btnReviewChats', 'reviewResult']) assert(html.includes(`id="${id}"`), `设置页缺少 ${id}`);
  assert(html.includes('天贸复盘') && html.includes('AI 对话复盘（规则训练）') && html.includes('一键收集未保存聊天并 AI 复盘'), '设置页复盘说明不完整');
  assert(html.includes('/style.css?v=34') && html.includes('/app.js?v=34'), '静态资源版本未升级到 v34');
  const app = read('public/app.js');
  assert(app.includes("api('/api/review/run'") && app.includes("api('/api/review/status'") && app.includes('refreshKbStats()') && app.includes('refreshReviewStatus()'), '前端未接入复盘接口');
  assert(app.includes('reviewRefresh') === false && app.includes('复盘规则 ${pb.reviewRules || 0} 条'), '知识库统计未显示复盘规则数');
  const css = read('public/style.css');
  assert(css.includes('.review-train') && css.includes('@media (max-width:480px)'), '复盘设置区缺少响应式样式');
  const serverSrc = read('src/server.js');
  assert(serverSrc.includes("app.get('/api/review/status'") && serverSrc.includes("app.post('/api/review/run'") && serverSrc.includes('e.busy'), '服务端复盘接口缺失');
  const cli = read('scripts/review-chats.mjs');
  assert(cli.includes('runReviewCycle') && cli.includes('--collect-only') && cli.includes('--limit'), '复盘命令行脚本不完整');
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
  fs.writeFileSync(path.join(outDir, 'qa-v0.7.27.json'), JSON.stringify({ version: '0.7.27', at: new Date().toISOString(), checks: results.length, passed: results.filter((r) => r.ok).length, allPass: true, results }, null, 2));
  console.log(`QA_RESULT checks=${results.length} passed=${results.length} allPass=true`);
  try { fs.rmSync(qaData, { recursive: true, force: true }); } catch {}
  process.exit(0);
}
main();