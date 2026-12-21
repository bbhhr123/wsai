// v0.7.21 十轮自动化 QA：MOQ 达标不乱说 / 报价追问换角度不复读 / 知识库 v6 / 提示词 / 性能与稳定性回归
// 运行：node scripts/qa-v0721.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const qaData = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa721-'));
process.env.DATA_DIR = qaData; // 全部落临时目录，不碰正式数据

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;

const MONEY_TIME_RE = /(?:\$\s*\d|€\s*\d|£\s*\d|¥\s*\d|\b(?:USD|EUR|RMB|CNY)\b|\d+(?:[.,]\d+)?\s*(?:usd|dollars?|美元|美金|元|块|days?|weeks?|months?|hours?|天|周|个月|小时))/i;
const SCREENSHOT_MOQ_TEXT = 'Not fanished yeat but i want to order 8 Design with there 3 different colours\nAnd minimum 200 pcs\nFor 1 unit';
const SCREENSHOT_OLD_ASK = 'Sure — to prepare the quotation, could you tell me the order quantity, your shipping address and postal code? Best to send all three.';
const SCREENSHOT_IN_CNY = 'Please tell me the price of the bag I sent you, in China currency (CNY).\n\nI am from Pakistan.\n\nAfter that, I will send you all my details. First I will find my agent. My agent will contact you and will pack the goods from you.';
const SETTINGS = { moq_style: 30, moq_order: 300, agent_name: '高', agent_name_en: 'Gao' };

let kb, pb, screen, kbMod;

const checks = [];
const add = (name, fn) => checks.push({ name, fn });

// 1. 语法与知识库
add('语法检查 src/*.js 与 public/app.js', () => {
  const files = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => path.join('src', f));
  files.push(path.join('public', 'app.js'));
  for (const f of files) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    assert(r.status === 0, `${f}: ${r.stderr || r.stdout}`);
  }
});

add('知识库 v6+/v7：moq_policy ≥7 条、≥24 章节、≥25 来源、零价格/交期数据', () => {
  pb = readJson('data/kb/sales_playbook.json');
  kb = readJson('data/kb/kb.json');
  assert(/^2026-12-(20|21)-v(?:[6-9]|1[0-9])$/.test(pb.version), `playbook 版本 ${pb.version}`);
  assert(Array.isArray(pb.moq_policy) && pb.moq_policy.length >= 7, 'moq_policy 少于 7 条');
  const text = JSON.stringify(pb);
  for (const kw of ['客户已经给出数量/款式组合', '绝对不要再重复', '不要计算', '每款数量 × 款式数', '不要纠结数字']) {
    assert(text.includes(kw), `moq_policy 缺少关键规则：${kw}`);
  }
  assert(!MONEY_TIME_RE.test(JSON.stringify(pb.moq_policy)), 'moq_policy 出现价格/交期数字');
  assert(kb.total >= 1400 && kb.categories.length === 13 && kb.faq.length >= 200, '知识库基础数据异常');
});

add('MOQ 提示词注入：达标场景带硬规则且不超长，目录场景仍保留 WhatsApp', () => {
  const c1 = kbMod.buildSalesPlaybookContext(SCREENSHOT_MOQ_TEXT, {}, 'contacted');
  assert(c1.length <= 5600, `MOQ 上下文过长 ${c1.length}`);
  assert(c1.includes('MOQ 硬规则') && (c1.includes('不要') || c1.includes('不算')) && c1.includes('起订量'), '达标上下文未注入 MOQ 硬规则');
  assert(c1.includes('每款数量 × 款式数') || c1.includes('多款式'), '未注入达标判定口径');
  const c2 = kbMod.buildSalesPlaybookContext('hello, can I get your catalog and design?', {}, 'new');
  assert(c2.length <= 5600 && c2.includes('WhatsApp'), `目录上下文异常 len=${c2.length}`);
});

add('知识库统计：sections≥24 且含 moq_policy', () => {
  const st = kbMod.salesPlaybookStats();
  assert(/^2026-12-(20|21)-v(?:[6-9]|1[0-9])$/.test(st.version) && st.sections >= 24 && st.sources >= 25, JSON.stringify(st));
  assert(st.bytes > 40000, `bytes=${st.bytes}`);
});

// 2. MOQ 判定与过滤
add('MOQ 达标判定：8 款×3 色×每款 200 件明显达标；低量/模糊不达标', () => {
  const cases = [
    [SCREENSHOT_MOQ_TEXT, {}, true, '截图原文'],
    ['8 styles x 3 colors, minimum 200 pcs each', {}, true, '多款多色'],
    ['8 styles 50 pcs each', {}, true, '每款50×8款=400'],
    ['I want 400 pcs', {}, true, '单量 400'],
    ['want 10 pcs', {}, false, '低于每款'],
    ['I want 50 pcs for 1 style', {}, false, '总量低于每单'],
    ['need some bags, send price', {}, false, '模糊需求'],
    ['hello', { qty_num: 300 }, true, '槽位数量达标'],
    ['hello', { qty_num: 20 }, false, '槽位数量不足'],
  ];
  for (const [text, slots, want, name] of cases) {
    assert(screen.moqClearlySatisfied(text, slots, SETTINGS) === want, `${name}: 期望 ${want}`);
  }
});

add('MOQ 追问识别：陈述自己起订量不算问我们，问“your MOQ”才算', () => {
  assert(screen.isAskingMoqQuestion(SCREENSHOT_MOQ_TEXT) === false, '截图“minimum 200 pcs”被误判为问 MOQ');
  assert(screen.isAskingMoqQuestion('my minimum order is 200 pcs') === false, '客户陈述自己起订量被误判');
  assert(screen.isAskingMoqQuestion('What is your MOQ?') === true, '客户问 MOQ 未识别');
  assert(screen.isAskingMoqQuestion('MOQ?') === true, 'MOQ? 未识别');
  assert(screen.isAskingMoqQuestion('你们起订量多少？') === true, '中文问 MOQ 未识别');
  assert(screen.isAskingMoqQuestion('我们起订量 200 件') === false, '中文陈述自己起订量被误判');
});

add('MOQ 文本兜底：删掉“Just so you know.../凑 300 件”说教，保留自然承接', () => {
  const old = "Nice, 8 designs x 3 colors each — that's a solid range to start with 👍 Just so you know, our MOQ is 30 pcs per style, and minimum 300 pcs per order. So for 8 designs you'd need at least ~40 pcs per design to hit 300 total.";
  const stripped = screen.stripMoqPitch(old);
  assert(stripped.includes('Nice, 8 designs'), '误删了自然承接');
  assert(!/moq|minimum 300|hit 300|pcs per style/i.test(stripped), `MOQ 说教未删干净：${stripped}`);
});

add('MOQ 回复过滤：达标时丢弃纯 MOQ 气泡；未达标/主动问 MOQ 时不误删', () => {
  const hist = [{ dir: 'in', text: SCREENSHOT_MOQ_TEXT }];
  const replies = [
    { t: "Nice, 8 designs x 3 colors each — that's a solid range to start with 👍", zh: '不错' },
    { t: "Just so you know, our MOQ is 30 pcs per style, and minimum 300 pcs per order. So for 8 designs you'd need at least ~40 pcs per design to hit 300 total.", zh: '起订量说明' },
  ];
  const out = screen.filterMoqPitchReplies(replies, 'en', { history: hist, slots: {}, settings: SETTINGS, inboundRecent: SCREENSHOT_MOQ_TEXT });
  assert(out.length === 1 && out[0].t.includes('Nice, 8 designs'), '达标时 MOQ 气泡未被过滤');
  const onlyMoq = screen.filterMoqPitchReplies([{ t: replies[1].t, zh: replies[1].zh }], 'en', { history: hist, slots: {}, settings: SETTINGS });
  assert(onlyMoq.length === 1 && !/moq|300|起订/i.test(onlyMoq[0].t) && onlyMoq[0].t.includes('styles'), '全被过滤时未换认可话术');
  const lowHist = [{ dir: 'in', text: 'I need 10 pcs' }];
  const keepLow = screen.filterMoqPitchReplies(replies, 'en', { history: lowHist, slots: {}, settings: SETTINGS, inboundRecent: 'I need 10 pcs' });
  assert(keepLow.length === 2 && keepLow[1].t.includes('MOQ'), '未达标时误删 MOQ 说明');
  const askHist = [{ dir: 'in', text: SCREENSHOT_MOQ_TEXT }, { dir: 'in', text: 'What is your MOQ?' }];
  const keepAsk = screen.filterMoqPitchReplies(replies, 'en', { history: askHist, slots: {}, settings: SETTINGS, inboundRecent: 'What is your MOQ?' });
  assert(keepAsk.length === 2, '客户主动问 MOQ 时误删说明');
});

// 3. 报价追问灵活换说法
add('报价兜底：首次普通询价问三项；反复追问/CNY 换角度说明原因且与旧句不重复', () => {
  const q0 = { asked: true, styleConfirmed: true, qty: 0, hasAddress: false, hasZip: false, allProvided: false };
  const h0 = [{ dir: 'in', text: 'How much for this bag?' }];
  const k0 = screen.pickQuoteFallbackKey(q0, h0, h0[0].text);
  assert(k0 === 'quote_ask', `首次普通询价 key=${k0}`);
  const h1 = [
    { dir: 'in', text: 'price of the bag?' },
    { dir: 'out', sender: 'ai', text: SCREENSHOT_OLD_ASK },
    { dir: 'in', text: SCREENSHOT_IN_CNY },
  ];
  const k1 = screen.pickQuoteFallbackKey(q0, h1, SCREENSHOT_IN_CNY);
  assert(k1 === 'quote_reason_cny', `截图 CNYY 追问 key=${k1}`);
  const t1 = screen.pickQuoteFallback('en', q0, h1, SCREENSHOT_IN_CNY);
  assert(t1 !== SCREENSHOT_OLD_ASK && !screen.isNearDuplicateText(t1, SCREENSHOT_OLD_ASK), '仍复制旧句');
  for (const kw of ['CNY', 'quantity', 'address', 'postal', 'wrong price']) assert(t1.includes(kw), `CNY 解释缺少 ${kw}`);
  const h2 = [...h1, { dir: 'out', sender: 'ai', text: t1 }, { dir: 'in', text: 'Please just give me the price first' }];
  const k2 = screen.pickQuoteFallbackKey(q0, h2, 'Please just give me the price first');
  assert(k2 === 'quote_reason_repeat', `再次追问 key=${k2}`);
  const t2 = screen.pickQuoteFallback('en', q0, h2, 'Please just give me the price first');
  assert(t2 !== t1 && !screen.isNearDuplicateText(t2, t1), '二次追问仍重复');
});

add('报价兜底：只给数量/缺邮编/款式未确认分别有首问版与追问版', () => {
  const h = [{ dir: 'in', text: 'how much for 500 pcs?' }];
  const qAddr = { asked: true, styleConfirmed: true, qty: 500, hasAddress: false, hasZip: false, allProvided: false };
  const kA = screen.pickQuoteFallbackKey(qAddr, h, h[0].text);
  assert(kA === 'quote_qty_only', `首次只有数量应 quote_qty_only，实际 ${kA}`);
  const hA = [...h, { dir: 'out', sender: 'ai', text: screen.pickQuoteFallback('en', qAddr, h, h[0].text) }, { dir: 'in', text: 'Can you give a price now?' }];
  const kA2 = screen.pickQuoteFallbackKey(qAddr, hA, 'Can you give a price now?');
  assert(kA2 === 'quote_reason_addr', `只有数量追问应 quote_reason_addr，实际 ${kA2}`);
  const qZip = { asked: true, styleConfirmed: true, qty: 500, hasAddress: true, hasZip: false, allProvided: false };
  const kZ = screen.pickQuoteFallbackKey(qZip, h, h[0].text);
  assert(kZ === 'quote_need_zip', `首次缺邮编 key=${kZ}`);
  const hZ = [...h, { dir: 'out', sender: 'ai', text: screen.pickQuoteFallback('en', qZip, h, h[0].text) }];
  assert(screen.pickQuoteFallbackKey(qZip, hZ, '') === 'quote_reason_zip', '缺邮编追问未换说法');
  const qStyle = { asked: true, styleConfirmed: false, qty: 0, hasAddress: false, hasZip: false, allProvided: false };
  assert(screen.pickQuoteFallbackKey(qStyle, h, h[0].text) === 'quote_need_style', '款式未确认首问异常');
  const hStyle = [...h, { dir: 'out', sender: 'ai', text: screen.pickQuoteFallback('en', qStyle, h, h[0].text) }];
  assert(screen.pickQuoteFallbackKey(qStyle, hStyle, '') === 'quote_reason_style', '款式未确认追问未换说法');
});

add('报价模板全语言检查：无具体金额/定金/空模板，13 语言齐全', () => {
  const keys = ['quote_reason_qty', 'quote_reason_cny', 'quote_reason_repeat', 'quote_reason_addr', 'quote_reason_zip', 'quote_reason_style'];
  const langs = ['en', 'es', 'fr', 'ar', 'ru', 'pt', 'de', 'it', 'tr', 'id', 'vi', 'th', 'zh'];
  // 通过 pickT 逐语言校验：每个语言必须独立存在（不等于 default 兜底）
  const src = read('src/screen.js');
  for (const k of keys) {
    assert(src.includes(`${k}: {`), `缺少模板 ${k}`);
    const en = screen.pickT(k, 'en');
    const dflt = screen.pickT(k, 'zz');
    assert(en.length > 30 && en === dflt && screen.redlineCheck(en).ok, `英文模板异常 ${k}`);
    assert(!/deposit|定金|预付款|advance payment/i.test(en), `模板出现定金 ${k}`);
    for (const l of langs) {
      const tl = screen.pickT(k, l);
      assert(tl && tl.length > 20, `模板 ${k} ${l} 为空`);
      assert(l === 'en' || tl !== dflt, `模板 ${k} 缺少 ${l} 独立翻译（落到 default）`);
      assert(!/deposit|定金|预付款|advance payment/i.test(tl), `模板 ${k} ${l} 出现定金`);
    }
  }
});

add('防复读过滤：与最近 AI 消息高度相似则拦截，拦截后替换为换角度话术而非静默', () => {
  const h = [
    { dir: 'in', text: 'price?' },
    { dir: 'out', sender: 'ai', text: SCREENSHOT_OLD_ASK },
    { dir: 'in', text: SCREENSHOT_IN_CNY },
    { dir: 'out', sender: 'ai', text: 'I can prepare it in CNY...' },
  ];
  assert(screen.isNearDuplicateText(SCREENSHOT_OLD_ASK, SCREENSHOT_OLD_ASK), '完全相同未识别');
  assert(!screen.isNearDuplicateText(SCREENSHOT_OLD_ASK, 'I can prepare it in CNY for you.'), '不同内容误判重复');
  const q = { asked: true, styleConfirmed: true, qty: 0, hasAddress: false, hasZip: false, allProvided: false };
  const out = screen.filterDuplicateReplies([{ t: SCREENSHOT_OLD_ASK, zh: '重复旧句' }], h, 'en', { quote: q, inboundRecent: SCREENSHOT_IN_CNY });
  assert(out.length === 1 && !screen.isNearDuplicateText(out[0].t, SCREENSHOT_OLD_ASK) && !screen.isNearDuplicateText(out[0].t, 'I can prepare it in CNY...'), '重复气泡未被替换');
  const out2 = screen.filterDuplicateReplies([{ t: 'Got it, which styles are you interested in?', zh: '新款' }], h, 'en', { inboundRecent: 'ok' });
  assert(out2[0].t.includes('Got it'), '不重复的气泡被误删');
});

// 4. 提示词与设置/红线
add('主提示词/建议提示词包含 MOQ 达标规则、反复追问换角度、CNY 先报价解释', () => {
  const src = read('src/screen.js');
  for (const kw of [
    '客户已提供数量/款式组合且明显达到或超过以上最低起订量时',
    '当前判断：客户已给出的数量/款式组合明确达到或超过我们的最低起订量',
    '客户反复追问时：灵活换说法，绝不重复上一句（硬性规定）',
    '先说数量→先给大概 CNY 出厂参考单价',
    '绝对不要提 MOQ、不要解释起订量、不要计算',
    '【反复追问/防复读】',
  ]) assert(src.includes(kw) || kw.startsWith('先说数量') && src.includes('先给大概 CNY 出厂参考价'), `提示词缺少：${kw}`);
  assert(src.includes('每一轮回复前') || src.includes('每轮回复前在脑内对比你最近 3 条已发消息'), '缺少对比最近 3 条已发消息规则');
});

add('红线/身份/样品/全款/地址规则未回归', () => {
  const src = read('src/screen.js');
  assert(screen.redlineCheck('The price is $12').ok === false, '美元数字未拦截');
  assert(screen.redlineCheck('Please pay a deposit first').ok === false, '定金未拦截');
  assert(screen.redlineCheck('Payment is 100% before shipment').ok === true, '全款误拦截');
  assert(screen.sanitizeReply('Hebei factory, AI: hello').includes('China factory'), '地名脱敏失效');
  for (const kw of ['身份纪律（最高优先级', '样品政策（硬性规定', '绝对不要主动提“寄样', '100% before shipment', '地址只说 "China"']) assert(src.includes(kw), `规则缺失 ${kw}`);
});

add('前端/回执/静态资源未回归', () => {
  const html = read('public/index.html');
  const js = read('public/app.js');
  const css = read('public/style.css');
  assert(!js.includes('translate-text') && !html.includes('btnTranslateInput'), '旧翻译入口残留');
  assert(js.includes('threadCache') && js.includes('fastPollThread(45000)'), '缓存/回执轮询回归');
  assert(css.includes('.mticks.read') && css.includes('#3ddc84'), '已读绿勾样式回归');
  assert(!html.includes('undefined'), 'HTML 模板异常');
});

// 5. 性能与稳定性
add('性能：MOQ 判定 2000 次、防复读 100 次、默认知识检索 30 次在预算内', () => {
  const t0 = Date.now();
  for (let i = 0; i < 2000; i++) screen.moqClearlySatisfied(SCREENSHOT_MOQ_TEXT, {}, SETTINGS);
  const dMoq = Date.now() - t0;
  assert(dMoq < 1500, `MOQ 判定过慢 ${dMoq}ms`);
  const h = [{ dir: 'in', text: SCREENSHOT_IN_CNY }, { dir: 'out', sender: 'ai', text: SCREENSHOT_OLD_ASK }];
  const t1 = Date.now();
  for (let i = 0; i < 100; i++) screen.filterDuplicateReplies([{ t: SCREENSHOT_OLD_ASK, zh: 'x' }], h, 'en', { inboundRecent: SCREENSHOT_IN_CNY });
  const dDup = Date.now() - t1;
  assert(dDup < 2500, `防复读过慢 ${dDup}ms`);
  const queries = ['black backpack', 'women handbag', 'laptop bag', 'travel duffel', 'tote bag', 'crossbody bag'];
  const t2 = Date.now();
  for (let i = 0; i < 30; i++) {
    const list = kbMod.findMatchingProducts(queries[i % queries.length], {}, 'en', 3);
    assert(list.length >= 1 && list.every((p) => /^https?:\/\//.test(p.url) && /^https?:\/\//.test(p.img)), '检索结果异常');
  }
  const dSearch = Date.now() - t2;
  assert(dSearch < 3000, `产品检索过慢 ${dSearch}ms`);
});

add('稳定性：20 组随机产品/分类/FAQ 抽检 + 知识库上下文不超限', () => {
  kb = readJson('data/kb/kb.json');
  const all = kb.categories.flatMap((c) => c.products || []);
  for (let i = 0; i < 20; i++) {
    const p = all[Math.floor(Math.random() * all.length)];
    assert(p && p.sku && p.t && p.slug && /^https?:\/\//.test(p.img), '产品字段异常');
    const ctx = kbMod.buildKbContext(`${p.t} ${p.sku}`, {}, 'en');
    assert(ctx && ctx.length <= 3200, `KB 上下文异常 len=${ctx?.length}`);
  }
  for (const f of kb.faq.slice(0, 20)) assert(f.q && f.a && f.a.length > 10, 'FAQ 异常');
});

add('接线检查：aiRespond/aiFollowup/suggestReplies 均接入 MOQ 过滤、防复读与报价换角度兜底', () => {
  const src = read('src/screen.js');
  const a = src.indexOf('export async function aiRespond');
  const f = src.indexOf('export async function aiFollowup');
  const s = src.indexOf('export async function suggestReplies');
  const aiBlock = src.slice(a, f);
  const fuBlock = src.slice(f, s);
  const sugBlock = src.slice(s);
  assert(aiBlock.includes('filterMoqPitchReplies(replies, lang, { history, slots, settings, inboundRecent: recentInboundWindow })'), 'aiRespond 未接 MOQ 过滤');
  assert(aiBlock.includes('filterDuplicateReplies(replies, history, lang, { quote, inboundRecent: recentInboundWindow })'), 'aiRespond 未接防复读');
  assert(aiBlock.includes('pickQuoteFallbackReply(lang, quote, history, recentInboundWindow)'), 'aiRespond 未接报价换角度兜底');
  assert(fuBlock.includes('filterMoqPitchReplies') && fuBlock.includes('filterDuplicateReplies'), 'aiFollowup 未接过滤');
  assert(sugBlock.includes('pickQuoteFallbackReply') && sugBlock.includes('MOQ_PITCH_RE.test') && sugBlock.includes('sugDup'), 'suggestReplies 未接报价换角度/MOQ/防复读');
});

add('链接重发保护：客户再次索要目录时真实链接消息不被防复读误删', () => {
  const linkText = 'Our Backpacks: https://orientcarry.com/en/c/backpacks\nFull catalog: https://orientcarry.com/en/products';
  const h = [
    { dir: 'out', sender: 'ai', text: linkText },
    { dir: 'in', text: 'send me catalog link again please' },
  ];
  const out = screen.filterDuplicateReplies([{ t: linkText, zh: '目录链接' }], h, 'en', { inboundRecent: 'send me catalog link again please' });
  assert(out.length === 1 && out[0].t === linkText, '真实链接重发被误删/篡改');
});

async function main() {
  kbMod = await import(modUrl('src/kb.js'));
  screen = await import(modUrl('src/screen.js'));
  const rounds = [];
  let totalPass = 0, totalChecks = 0;
  for (let round = 1; round <= 10; round++) {
    const results = [];
    for (const c of checks) {
      const started = Date.now();
      try {
        await c.fn();
        results.push({ name: c.name, ok: true, ms: Date.now() - started });
        totalPass++;
      } catch (e) {
        results.push({ name: c.name, ok: false, ms: Date.now() - started, error: e.message });
        console.error(`[round ${round}] FAIL ${c.name} → ${e.message}`);
      }
      totalChecks++;
    }
    const passed = results.filter((r) => r.ok).length;
    const ms = results.reduce((s, r) => s + (r.ms || 0), 0);
    rounds.push({ round, passed, total: results.length, ms, results });
    console.log(`[ROUND ${String(round).padStart(2, '0')}/10] ${passed}/${results.length} checks passed (${ms}ms)`);
  }
  const allPass = totalPass === totalChecks;
  const outDir = path.join(ROOT, 'logs');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'qa-v0.7.21.json'), JSON.stringify({
    at: new Date().toISOString(), rounds: 10, checksPerRound: checks.length, totalChecks, totalPass, allPass, detail: rounds,
  }, null, 2));
  console.log(`\nQA_RESULT rounds=10 checks=${totalChecks} passed=${totalPass} allPass=${allPass}`);
  try { fs.rmSync(qaData, { recursive: true, force: true }); } catch {}
  process.exit(allPass ? 0 : 1);
}
main();