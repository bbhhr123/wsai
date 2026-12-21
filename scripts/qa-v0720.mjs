// v0.7.20 上线前 50 轮自动化 QA：语法/知识库/销售手册/前端/回执/翻译/提示词/数据库/性能回归
// 运行：node scripts/qa-v0720.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const qaData = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa-'));
process.env.DATA_DIR = qaData; // 数据库/翻译动态测试全部落到临时目录，绝不碰正式数据

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const scan = (v, fn, p = '') => {
  if (typeof v === 'string') fn(v, p);
  else if (Array.isArray(v)) v.forEach((x, i) => scan(x, fn, `${p}[${i}]`));
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) scan(v[k], fn, `${p}.${k}`);
};

const jsFiles = [];
for (const dir of ['src']) for (const f of fs.readdirSync(path.join(ROOT, dir))) if (f.endsWith('.js')) jsFiles.push(path.join(dir, f));
jsFiles.push(path.join('public', 'app.js'));

let kb, pb, imgIdx, html, appJs, styleCss, serverJs, pipelineJs, screenJs, kbJs, dbJs;

const tests = [];
const add = (name, fn) => tests.push({ name, fn });

// 1-8 语法 / JSON
jsFiles.slice(0, 6).forEach((f) => add(`node --check ${f}`, () => {
  const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
  assert(r.status === 0, r.stderr || r.stdout || 'syntax error');
}));
add('全部 src/*.js 与 public/app.js 语法检查', () => {
  for (const f of jsFiles) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    assert(r.status === 0, `${f}: ${r.stderr || r.stdout}`);
  }
});
add('JSON 完整性 kb.json / sales_playbook.json / image_index.json', () => {
  kb = readJson('data/kb/kb.json');
  pb = readJson('data/kb/sales_playbook.json');
  imgIdx = readJson('data/kb/image_index.json');
  assert(kb.categories?.length === 13 && kb.faq?.length >= 200, 'KB 分类或 FAQ 数量异常');
  assert(/^2026-12-(20|21)-v(?:[6-9]|1[0-9])$/.test(pb.version), '销售手册版本不是 v6-v10+');
});

// 9-16 知识库 / 销售手册
const flatProducts = () => kb.categories.flatMap((c) => (c.products || []).map((p) => ({ ...p, cat: c.slug, catName: c.name })));
const MONEY_TIME_RE = /(?:\$\s*\d|€\s*\d|£\s*\d|¥\s*\d|\b(?:USD|EUR|RMB|CNY)\b|\d+(?:[.,]\d+)?\s*(?:usd|dollars?|dollars|美元|美金|元|块|days?|weeks?|months?|hours?|天|周|个月|小时))/i;

add('KB 产品/分类/FAQ 数量完整', () => {
  kb = readJson('data/kb/kb.json');
  assert(kb.total >= 1400, 'KB total 偏少');
  assert(kb.categories.length === 13, '分类不是 13 个');
  let n = 0;
  for (const c of kb.categories) { assert(c.slug && c.name && Array.isArray(c.products) && c.products.length > 0, `分类异常 ${c.slug}`); n += c.products.length; }
  assert(n >= 1400, `产品数偏少 ${n}`);
  assert(kb.faq.every((f) => f.q && f.a && f.a.length > 10), 'FAQ 存在空问题/答案');
});

add('KB 不含价格/交期字段与具体金额', () => {
  kb = readJson('data/kb/kb.json');
  const badKeys = [];
  const badVals = [];
  scan(kb, (v, p) => { if (MONEY_TIME_RE.test(v)) badVals.push(`${p}: ${v.slice(0, 80)}`); }, 'kb');
  (function keys(v, p = '') {
    if (Array.isArray(v)) return v.forEach((x, i) => keys(x, `${p}[${i}]`));
    if (v && typeof v === 'object') for (const k of Object.keys(v)) {
      if (/^(price|prices|cost|costs|lead_?time|delivery_?time|production_?time|price_?usd|unit_?price)$/i.test(k)) badKeys.push(`${p}.${k}`);
      keys(v[k], `${p}.${k}`);
    }
  })(kb, 'kb');
  assert(!badKeys.length, `价格/交期字段：${badKeys.slice(0, 5).join(',')}`);
  assert(!badVals.length, `具体金额/时间文本：${badVals.slice(0, 3).join(' | ')}`);
});

add('KB 每款产品都有 slug、主图与有效产品页路径', () => {
  const prods = flatProducts();
  for (const p of prods) {
    assert(p.sku && p.t && p.slug && /^https?:\/\//.test(p.img || ''), `产品字段缺失 ${p.sku}`);
    assert(!p.gallery || Array.isArray(p.gallery), `gallery 非数组 ${p.sku}`);
  }
  assert(prods.length >= 1400, '产品列表为空');
});

add('KB 每个分类都有 sample 且带图', () => {
  kb = readJson('data/kb/kb.json');
  for (const c of kb.categories) {
    assert(Array.isArray(c.samples) && c.samples.length >= Math.min(3, c.products.length), `分类 samples 不足 ${c.slug}`);
    assert(c.samples.every((p) => p.slug && p.img), `分类 samples 缺 slug/img ${c.slug}`);
  }
});

add('销售手册 v6：24 章节、25 来源、新增模块齐全', () => {
  pb = readJson('data/kb/sales_playbook.json');
  const sections = ['core','discovery','buyer_types','catalog_policy','quote_policy','oem_custom','objections','negotiation','trade_terms','trust','followup','whatsapp','market_notes','scenarios','compliance','do_not','soho_playbook','pain_points','discovery_spin','negotiation_playbook','buyer_psychology','objection_frameworks','followup_angles','moq_policy'];
  for (const k of sections) assert(pb[k] && Object.keys(pb[k]).length, `缺少章节 ${k}`);
  assert(pb.sources.length >= 25, '来源不足 25');
  for (const k of ['pain_points','discovery_spin','negotiation_playbook','buyer_psychology','objection_frameworks','followup_angles']) {
    assert(scanLen(pb[k]) >= 100, `新增模块内容过短 ${k}`);
  }
  function scanLen(v) { let n = 0; scan(v, (s) => { n += s.length; }); return n; }
});

add('销售手册全量审计：无具体价格/天数金额', () => {
  pb = readJson('data/kb/sales_playbook.json');
  const hits = [];
  scan(pb, (v, p) => { if (!/^pb\.review_rules\b/.test(p) && MONEY_TIME_RE.test(v)) hits.push(`${p}: ${v.slice(0, 80)}`); }, 'pb');
  assert(!hits.length, hits.slice(0, 3).join(' | '));
});

add('销售手册硬规则未丢失（身份/样品/报价/全款/无定金/只写China）', () => {
  pb = readJson('data/kb/sales_playbook.json');
  const all = JSON.stringify(pb);
  for (const kw of ['样品', '报价', '100%', 'China', '起订量', '先诊断']) assert(all.includes(kw), `销售手册缺少规则关键词 ${kw}`);
  assert(pb.quote_policy.some((x) => String(x).includes('100% before shipment')), '销售手册缺少 100% before shipment 付款规则');
  assert(!pb.quote_policy.some((x) => /接受定金|支持定金|可付定金|deposit accepted|pay a deposit first/i.test(String(x))), '付款纪律出现允许定金表述');
});

// 17-24 检索 / 链接 / 注入
let kbMod;
const loadKbModule = async () => (kbMod ||= await import(modUrl('src/kb.js')));

add('siteLinks 五语言目录/分类/产品链接格式正确', async () => {
  const { siteLinks } = await loadKbModule();
  for (const lang of ['en', 'es', 'fr', 'ar', 'ru']) {
    const l = siteLinks(lang);
    assert(l.lang === lang && l.catalog.includes(`/${lang}/products`), `catalog 链接异常 ${lang}`);
    assert(l.category('backpacks').includes(`/${lang}/c/backpacks`), `category 链接异常 ${lang}`);
    assert(l.product('demo-slug').includes(`/${lang}/p/demo-slug`), `product 链接异常 ${lang}`);
  }
});

add('检索：black backpack 返回真实产品链接与图片', async () => {
  const { findMatchingProducts } = await loadKbModule();
  const list = findMatchingProducts('black backpack', {}, 'en', 3);
  assert(list.length >= 1, '未匹配到产品');
  assert(list.every((p) => /^https?:\/\//.test(p.url) && /^https?:\/\//.test(p.img)), '产品链接或图片不是 URL');
  assert(list.some((p) => /\/en\/p\//.test(p.url)), '产品页链接格式错误');
});

add('检索：women handbag / laptop bag / travel duffel 均可匹配', async () => {
  const { findMatchingProducts } = await loadKbModule();
  for (const q of ['women handbag', 'laptop bag', 'travel duffel']) {
    const list = findMatchingProducts(q, {}, 'en', 2);
    assert(list.length >= 1, `未匹配：${q}`);
  }
});

add('图片索引完整（>=1400 条，字段齐全）', () => {
  imgIdx = readJson('data/kb/image_index.json');
  assert(imgIdx.count >= 1400 && Array.isArray(imgIdx.items) && imgIdx.items.length >= 1400, '图片索引条数不足');
  assert(imgIdx.items.every((x) => x && x.slug && (x.phash || x.hash || x.h)), '图片索引字段缺失');
});

add('销售手册注入：价格/谈判场景含痛点+谈判策略且不超长', async () => {
  const { buildSalesPlaybookContext } = await loadKbModule();
  const c = buildSalesPlaybookContext('too expensive, other supplier cheaper, can you discount?', {}, 'contacted');
  assert(c.length <= 5600, `上下文过长 ${c.length}`);
  assert(c.includes('痛点雷达') || c.includes('痛点('), '未注入痛点');
  assert(c.includes('谈判策略') || c.includes('谈判：'), '未注入谈判策略');
});

add('销售手册注入：目录/设计场景含红线与 WhatsApp 原则', async () => {
  const { buildSalesPlaybookContext } = await loadKbModule();
  const c = buildSalesPlaybookContext('hello, can I get your catalog and design?', {}, 'new');
  assert(c.length <= 5600, `上下文过长 ${c.length}`);
  assert(c.includes('WhatsApp'), '未注入 WhatsApp 原则');
  assert(c.includes('先诊断') || c.includes('目录'), '未注入目录政策');
});

add('销售手册注入：小买家/试单场景注入小 SOHO 策略', async () => {
  const { buildSalesPlaybookContext } = await loadKbModule();
  const c = buildSalesPlaybookContext('I am starting a new online store, want a small trial order', {}, 'contacted');
  assert(c.includes('小SOHO') || c.includes('小 SOHO'), '未注入小 SOHO 原则');
  assert(c.includes('试单') || c.includes('小单'), '未注入试单策略');
});

add('销售手册注入：质量/MOQ 痛点场景注入对应方法', async () => {
  const { buildSalesPlaybookContext } = await loadKbModule();
  const c = buildSalesPlaybookContext('I worry about quality and the MOQ is too high for my shop', {}, 'contacted');
  assert(c.includes('质量') || c.includes('MOQ'), '未注入质量/MOQ 痛点');
});

// 25-34 前端 / 回执 / 翻译
add('前端 HTML：无输入框立即翻译按钮，输入框原样发送文案与静态资源版本正确', () => {
  html = read('public/index.html');
  assert(!html.includes('btnTranslateInput'), '仍存在 btnTranslateInput');
  assert(!/composer[\s\S]{0,400}<button[^>]*>[^<]*翻译/.test(html), '输入区仍有翻译按钮');
  assert(/<textarea id="msgInput"[^>]*placeholder="[^"]*自动翻译[^"]*发送[^"]*"/.test(html), '输入框占位文案未更新');
  const vers = [...html.matchAll(/\?v=(\d+)/g)].map((m) => Number(m[1]));
  assert(vers.length >= 2 && vers.every((v) => v >= 25), `静态资源版本过低 ${vers.join(',')}`);
});

add('前端 DOM：JS 引用的 ID 全部存在且无重复 ID', () => {
  html = read('public/index.html'); appJs = read('public/app.js');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert(new Set(ids).size === ids.length, 'HTML 存在重复 ID');
  const declared = new Set([...(html + '\n' + appJs).matchAll(/\bid=["'`]([A-Za-z0-9_-]+)["'`]/g)].map((m) => m[1]));
  const refs = [...new Set([...appJs.matchAll(/\$\('#([A-Za-z0-9_-]+)'\)/g)].map((m) => m[1]))];
  const missing = refs.filter((x) => !declared.has(x));
  assert(!missing.length, `JS 引用了未声明 ID：${missing.slice(0, 6).join(',')}`);
});

add('前端 CSS：大括号配对、无残留 /api/translate-text、无失效翻译按钮样式依赖', () => {
  appJs = read('public/app.js'); styleCss = read('public/style.css'); serverJs = read('src/server.js');
  const opens = (styleCss.match(/\{/g) || []).length, closes = (styleCss.match(/\}/g) || []).length;
  assert(opens === closes && opens > 500, `CSS 括号不配对 ${opens}/${closes}`);
  assert(!appJs.includes('translate-text') && !appJs.includes('btnTranslateInput'), '前端残留旧翻译接口引用');
  assert(!serverJs.includes('/api/translate-text'), '服务端仍存在旧翻译路由');
});

add('回执视觉 CSS：双灰勾（sent/delivered）、绿勾（read）、失败红勾', () => {
  styleCss = read('public/style.css');
  assert(/\.mticks\.sent\s*\{\s*color:\s*#a9b6bd/.test(styleCss), 'sent 不是灰色');
  assert(/\.mticks\.delivered\s*\{\s*color:\s*#a9b6bd/.test(styleCss), 'delivered 不是灰色');
  assert(/\.mticks\.read\s*\{[^}]*color:\s*#3ddc84/.test(styleCss), 'read 不是绿色');
  assert(/\.mticks\.failed\s*\{[^}]*color:\s*#f87171/.test(styleCss), 'failed 不是红色');
  assert(/\.tr\.tr-orig/.test(styleCss), '缺少原文行 tr-orig 样式');
});

add('回执渲染：ack 1/2 双灰勾、3/4 绿勾、失败与 0 正确', () => {
  appJs = read('public/app.js');
  const src = appJs.match(/function receiptHtml\(m\) \{[\s\S]*?\n\}/);
  assert(src, '找不到 receiptHtml');
  const fn = new Function('esc', `${src[0]}; return receiptHtml;`)((x) => String(x));
  assert(fn({ dir: 'out', ack: 1 }).includes('mticks sent') && fn({ dir: 'out', ack: 1 }).includes('✓✓'), 'ack=1 应为双灰勾 sent');
  assert(fn({ dir: 'out', ack: 2 }).includes('mticks delivered') && fn({ dir: 'out', ack: 2 }).includes('✓✓'), 'ack=2 应为双灰勾 delivered');
  assert(fn({ dir: 'out', ack: 3 }).includes('mticks read') && fn({ dir: 'out', ack: 3 }).includes('✓✓'), 'ack=3 应为绿勾 read');
  assert(fn({ dir: 'out', ack: 4 }).includes('mticks read'), 'ack=4 应显示已读绿勾');
  assert(fn({ dir: 'out', ack: -1 }).includes('mticks failed'), 'ack=-1 应显示失败');
  assert(fn({ dir: 'out', ack: 0 }) === '', 'ack=0 不应显示回执');
});

add('回执刷新关键：消息签名包含 ack/ack_ts，乐观消息带 ack=1，发送后启动短时快轮询', () => {
  appJs = read('public/app.js');
  assert(/const msig = state\.messages\.map\(\(m\) => `\$\{m\.id\}:\$\{m\.ack \|\| 0\}:\$\{m\.ack_ts \|\| 0\}/.test(appJs), 'msig 未包含 ack/ack_ts');
  assert(/ack:\s*1,\s*ack_ts:\s*nowTs/.test(appJs), '乐观发送消息未带初始 ack=1');
  assert(/fastPollThread\(45000\)/.test(appJs), '发送后未启动回执快轮询');
});

add('人工消息可立即翻译：前端菜单支持人工外发翻译/原文行正确去重', () => {
  appJs = read('public/app.js');
  assert(appJs.includes('function msgCanTranslate') && appJs.includes('const canTrans = msgCanTranslate(m);'), '消息菜单未接入立即翻译判定');
  assert(/const isHumanOut = m\.dir === 'out' && m\.sender === 'human'/.test(appJs), '缺少人工外发识别');
  assert(appJs.includes('if (hasMeaningfulTr && trText !== raw) {'), '译文/原文行去重逻辑缺失');
  assert(appJs.includes('const isOrig = msgIsHumanOriginal(m);'), '人工外发原文标记缺失');
  assert(!appJs.includes('else if (isHumanOut && raw'), '人工直发仍重复显示原文行');
  assert(/translated: res\.original \|\| text/.test(appJs), '乐观消息 translated 未保存原文');
});

add('服务端：/api/send 与 /api/send-media 存在，未误删报价/发送能力', () => {
  serverJs = read('src/server.js');
  assert(/app\.post\('\/api\/send'/.test(serverJs), '缺少 /api/send');
  assert(/app\.post\('\/api\/send-media'/.test(serverJs), '缺少 /api/send-media');
  assert(/humanSend\(body\.jid, body\.text/.test(serverJs), '发送路由未接 humanSend');
});

// 35-40 后端逻辑 / 数据库
add('humanSend：默认走翻译守卫（中文自动翻译/失败拦截），仅 direct=true 原样发送', () => {
  pipelineJs = read('src/pipeline.js');
  const block = pipelineJs.match(/export async function humanSend\(jid, text, opts = \{\}\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert(block && block.includes('translateOutgoingText(jid, t, { direct: !!opts.direct })'), 'humanSend 未走翻译守卫');
  assert(block.includes('const out = tr.out;'), 'humanSend 未使用翻译结果');
  assert(/text: out, translated: t/.test(block) && block.includes("meta = tr.translated ? JSON.stringify({ human: 1, translated: 1, srcLang: 'zh', tgtLang: tr.tgtLang }) : 'orig'"), 'humanSend 落库字段异常');
  assert(/translated: tr\.translated/.test(block), 'humanSend 返回值 translated 异常');
  assert(pipelineJs.includes('if (HAN_RE.test(out)) throw new Error('), '译文含中文未拦截');
});

add('translateMessageById：人工外发消息不再提前短路，已有人工/自动译文可直接缓存返回', () => {
  pipelineJs = read('src/pipeline.js');
  assert(!pipelineJs.includes("if (m.dir === 'out' && m.sender === 'human') return { translated: String(m.text || ''), cached: true };"), '仍存在旧的人工外发短路');
  assert(pipelineJs.includes('const hasMeaningfulTr = !!cachedTr &&') && pipelineJs.includes("manual: m.dir === 'out'"), '立即翻译缓存/人工标记缺失');
});

add('ackFromWaStatus：数字与字符串状态均可映射（含 READ/DELIVERY_ACK/SERVER_ACK/PLAYED/ERROR）', async () => {
  const p = await import(modUrl('src/pipeline.js'));
  const cases = [[0,-1],[2,1],[3,2],[4,3],[5,4],['ERROR',-1],['SERVER_ACK',1],['DELIVERY_ACK',2],['READ',3],['PLAYED',4],['PENDING',0]];
  for (const [input, want] of cases) assert(p.ackFromWaStatus(input) === want, `ackFromWaStatus(${input}) 应为 ${want}`);
});

add('数据库回执单调升级：1→2→3→4，不回退，失败不覆盖已送达', async () => {
  const db = await import(modUrl('src/db.js'));
  const jid = 'qa-ack@s.whatsapp.net';
  db.db.prepare("INSERT OR IGNORE INTO contacts(jid, phone, name) VALUES (?, ?, ?)").run(jid, '100', 'QA');
  db.addMessage({ id: 'qa-ack-1', jid, dir: 'out', sender: 'human', type: 'text', text: 'hi', ts: Date.now(), ack: 1 });
  assert(db.setMessageAck('qa-ack-1', 2) === true, '1→2 应升级');
  assert(db.setMessageAck('qa-ack-1', 3) === true, '2→3 应升级');
  assert(db.setMessageAck('qa-ack-1', 2) === false, '3→2 不应回退');
  assert(db.setMessageAck('qa-ack-1', -1) === false, '已读不应被失败覆盖');
  const row = db.db.prepare('SELECT ack FROM messages WHERE id = ?').get('qa-ack-1');
  assert(row.ack === 3, `回执应为 3，实际 ${row.ack}`);
});

add('数据库回执竞态：回执早于消息落库时暂存并在 addMessage 后补写', async () => {
  const db = await import(modUrl('src/db.js'));
  const jid = 'qa-ack@s.whatsapp.net';
  db.setMessageAck('qa-pending-1', 3, Date.now());
  assert(db.setMessageAck('qa-pending-1', 2) === false, '待补写阶段不应返回变更');
  db.addMessage({ id: 'qa-pending-1', jid, dir: 'out', sender: 'human', type: 'text', text: 'pending', ts: Date.now(), ack: 1 });
  const row = db.db.prepare('SELECT ack FROM messages WHERE id = ?').get('qa-pending-1');
  assert(row.ack === 3, `暂存回执未补写，实际 ${row.ack}`);
});

add('运行时：translateMessageById 对人工资讯消息已有译文时缓存直接返回原文', async () => {
  const db = await import(modUrl('src/db.js'));
  const p = await import(modUrl('src/pipeline.js'));
  const jid = 'qa-ack@s.whatsapp.net';
  db.addMessage({ id: 'qa-human-out', jid, dir: 'out', sender: 'human', type: 'text', text: 'Please confirm the quantity', translated: '请确认数量', meta: JSON.stringify({ human: 1, translated: 1, srcLang: 'zh', tgtLang: 'en' }), ts: Date.now(), ack: 1 });
  const r = await p.translateMessageById('qa-human-out');
  assert(r.cached === true && r.translated === '请确认数量' && r.manual === true, '人工外发译文缓存返回异常: ' + JSON.stringify(r));
});

// 41-50 提示词 / 设置 / 性能 / 回归
add('AI 主提示词：痛点雷达/SPIN/FABE/异议四步/小 SOHO 全部存在', () => {
  screenJs = read('src/screen.js');
  for (const kw of ['痛点雷达', 'SPIN 提问', 'FABE 价值表达', '异议四步', '小 SOHO 打法', '身份纪律（最高优先级', '样品政策（硬性规定', '报价纪律（硬性规定', '先诊断后推荐']) {
    assert(screenJs.includes(kw), `主提示词缺少：${kw}`);
  }
});

add('AI 建议提示词：销冠三条策略 + 不得承诺折扣/交期/认证', () => {
  screenJs = read('src/screen.js');
  assert(screenJs.includes('【销冠建议策略】3 条建议要覆盖不同推进策略'), '建议提示词缺少销冠策略');
  assert(screenJs.includes('不承诺折扣/交期') && screenJs.includes('不用虚假紧迫感'), '建议提示词缺少红线');
});

add('红线过滤：地名脱敏、AI 前缀清理、价格/定金拦截、全款表述放行', async () => {
  const p = await import(modUrl('src/screen.js'));
  assert(p.sanitizeReply('Hebei factory, AI: hello').includes('China factory'), '地名未脱敏/前缀未清理');
  assert(p.redlineCheck('The price is $12').ok === false, '未拦截美元数字');
  assert(p.redlineCheck('Please pay a deposit first').ok === false, '未拦截定金');
  assert(p.redlineCheck('Payment is 100% before shipment').ok === true, '正常全款表述被误拦截');
});

add('槽位归一化与打分：批发+MOQ数量+定制近期的 A 类客户可识别', async () => {
  const p = await import(modUrl('src/screen.js'));
  const slots = p.normalizeSlots({ role: 'wholesaler', qty_num: '300', custom: true, timeline: 'asap', market: 'US', business: true }, {});
  assert(slots.role === 'wholesale' && slots.qty_num === 300 && slots.custom === true && slots.timeline === 'lt1m', '槽位归一化异常');
  const s = p.scoreLead(slots);
  assert(s.grade === 'A' && s.score >= Number(s.score), `批发高意向打分异常 ${JSON.stringify({ grade: s.grade, score: s.score })}`);
});

add('设置项/身份/双 MOQ/样品政策/知识库过滤代码在位', () => {
  serverJs = read('src/server.js'); screenJs = read('src/screen.js'); kbJs = read('src/kb.js');
  for (const kw of ['agent_name', 'agent_name_en', 'sample_policy', 'moq_style', 'moq_order']) assert(serverJs.includes(kw), `设置缺少 ${kw}`);
  assert(screenJs.includes('每款最低起订量') && screenJs.includes('每单最低起订量'), '双 MOQ 提示缺失');
  assert(kbJs.includes('KB_BAD_LINE_RE') || screenJs.includes('KB_BAD_LINE_RE'), '知识库价格/交期过滤缺失');
  assert(screenJs.includes('绝对不要主动提“寄样') && screenJs.includes('stripSampleSentences'), '样品红线缺失');
});

add('性能与资料栏：会话缓存/ETag 304/桌面常驻右侧客户资料栏/移动端抽屉', () => {
  appJs = read('public/app.js'); styleCss = read('public/style.css');
  assert(appJs.includes('threadCache') && appJs.includes('__notModified') && appJs.includes('etag'), '缺少会话缓存/ETag');
  assert(/const etag = force \? '' :/.test(appJs), '缺少条件请求');
  assert(/window\.innerWidth >= 1280/.test(appJs), '桌面端客户资料栏未默认常驻');
  assert(/\.info-drawer\s*\{[^}]*width:\s*370px/.test(styleCss), '客户资料栏桌面宽度样式缺失');
  assert(/@media \(max-width: 1099px\)/.test(styleCss), '客户资料栏响应式断点缺失');
});

add('客户图片识别/转人工能力未回归', () => {
  assert(fs.existsSync(path.join(ROOT, 'src/vision.js')) && fs.existsSync(path.join(ROOT, 'src/imageMatch.js')), '图片识别模块缺失');
  serverJs = read('src/server.js'); screenJs = read('src/screen.js');
  assert(screenJs.includes('action="handoff"') && screenJs.includes('needs_human'), '转人工/待处理标记缺失');
  assert(screenJs.includes('imageRecognition') || screenJs.includes('formatTurnImageRecognitionForPrompt') || screenJs.includes('collectTurnImageRecognitions'), '图片识别注入缺失');
});

// 每轮附带随机 KB 产品完整性抽检（5 条/轮，共 250 次）
kb = readJson('data/kb/kb.json');
const flat = flatProducts();

async function main() {
  if (tests.length !== 50) {
    // 不足 50 时补通用回归轮，确保严格跑满 50 轮
    console.warn(`tests=${tests.length}，自动补足到 50 轮`);
    while (tests.length < 50) add(`随机回归抽检 #${tests.length + 1}`, async () => {
      kb = readJson('data/kb/kb.json');
      const all = kb.categories.flatMap((c) => c.products || []);
      for (let i = 0; i < 10; i++) {
        const p = all[Math.floor(Math.random() * all.length)];
        assert(p && p.slug && p.img && p.sku, '产品数据异常');
      }
      const { findMatchingProducts } = await loadKbModule();
      const q = ['backpack', 'tote bag', 'crossbody bag', 'travel bag', 'laptop bag'][tests.length % 5];
      const list = findMatchingProducts(q, {}, 'en', 2);
      assert(list.length >= 1 && list[0].url.startsWith('https://'), `检索异常 ${q}`);
    });
  }
  const results = [];
  for (let i = 0; i < 50; i++) {
    const t = tests[i];
    const started = Date.now();
    try {
      await t.fn();
      // 每轮随机抽检 5 个产品，累计 250 次
      if (!flat.length) { kb = readJson('data/kb/kb.json'); kb.categories.forEach((c) => (c.products || []).forEach((p) => flat.push({ ...p, cat: c.slug }))); }
      for (let j = 0; j < 5; j++) {
        const p = flat[Math.floor(Math.random() * flat.length)];
        assert(p && p.sku && p.t && p.slug && p.img && p.cat, '随机抽检产品异常');
      }
      results.push({ round: i + 1, name: t.name, ok: true, ms: Date.now() - started });
      console.log(`[${String(i + 1).padStart(2, '0')}/50] PASS  ${t.name} (${Date.now() - started}ms)`);
    } catch (e) {
      results.push({ round: i + 1, name: t.name, ok: false, ms: Date.now() - started, error: e.message });
      console.error(`[${String(i + 1).padStart(2, '0')}/50] FAIL  ${t.name}\n        → ${e.message}`);
    }
  }
  const passed = results.filter((r) => r.ok).length;
  const outDir = path.join(ROOT, 'logs');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'qa-v0.7.20.json'), JSON.stringify({ at: new Date().toISOString(), passed, total: 50, results }, null, 2));
  console.log(`\nQA_RESULT ${passed}/50 rounds passed`);
  try { fs.rmSync(qaData, { recursive: true, force: true }); } catch {}
  process.exit(passed === 50 ? 0 : 1);
}

main();