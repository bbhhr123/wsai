// v0.7.22 十轮自动化 QA：未选款不推产品图 / 报价齐全强制转人工+通知 / 报价单人民币+汇率+文字报价 / 翻译严禁直出中文 / 样品不提 MOQ / KB v7 / SSE 毫秒级推送 / 性能回归
// 运行：node scripts/qa-v0722.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const qaData = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa722-'));
process.env.DATA_DIR = qaData; // 全部落临时目录，不碰正式数据

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MONEY_TIME_RE = /(?:\$\s*\d|€\s*\d|£\s*\d|¥\s*\d|\b(?:USD|EUR|RMB|CNY)\b|\d+(?:[.,]\d+)?\s*(?:usd|dollars?|美元|美金|元|块|days?|weeks?|months?|hours?|天|周|个月|小时))/i;

let kbMod, screen, db, pipeline, quotetext, docprint, realtime;

const checks = [];
const add = (name, fn) => checks.push({ name, fn });

const PRODUCT_URL = 'https://orientcarry.com/en/p/zyx-w-01-backpack';
const MATCHED = [{ title: 'Travel Bag with Detachable Shoulder Strap', sku: 'ZYX-W-01', url: PRODUCT_URL, img: 'https://orientcarry.com/media/zyx-w-01.jpg' }];
const SETTINGS = { moq_style: 30, moq_order: 300, agent_name: '高', agent_name_en: 'Gao' };

// 1. 语法与静态资源
add('语法检查 + 前端静态资源版本 v≥27', () => {
  const files = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => path.join('src', f));
  files.push(path.join('public', 'app.js'));
  for (const f of files) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    assert(r.status === 0, `${f}: ${r.stderr || r.stdout}`);
  }
  const html = read('public/index.html');
  const vers = [...html.matchAll(/\?v=(\d+)/g)].map((m) => Number(m[1]));
  assert(vers.length >= 2 && vers.every((v) => v >= 27), '静态资源版本低于 v=27');
  assert(/\/app\.js\?v=\d+/.test(html) && /\/style\.css\?v=\d+/.test(html), '缺少静态资源版本号');
});

// 2. 知识库 v7
add('知识库 v7：34 章节、36 来源、样品硬规则入 moq_policy/sample_policy、updatedAt、无价格/交期数字', () => {
  const pb = readJson('data/kb/sales_playbook.json');
  assert(/^2026-12-21-v(?:[7-9]|1[0-9])$/.test(pb.version), `版本 ${pb.version}`);
  assert(/^2026-12-21 \d{2}:\d{2}$/.test(pb.updatedAt), `updatedAt ${pb.updatedAt}`);
  assert(Array.isArray(pb.sample_policy) && pb.sample_policy.length >= 6, 'sample_policy 缺失');
  assert(pb.moq_policy.some((x) => /样品/.test(x) && /不要提/.test(x)), 'moq_policy 缺少样品例外');
  for (const k of ['discovery_advanced', 'negotiation_tactics_v7', 'objection_playbook_v7', 'whatsapp_sales_v7', 'closing_playbook', 'followup_cadence', 'cross_culture_v7', 'soho_advanced_v7', 'sales_mindset_v7']) {
    assert(pb[k] && Object.keys(pb[k]).length, `缺少章节 ${k}`);
  }
  const newKeys = ['sample_policy', 'discovery_advanced', 'negotiation_tactics_v7', 'objection_playbook_v7', 'whatsapp_sales_v7', 'closing_playbook', 'followup_cadence', 'cross_culture_v7', 'soho_advanced_v7', 'sales_mindset_v7'];
  for (const k of newKeys) {
    const text = JSON.stringify(pb[k]);
    assert(!MONEY_TIME_RE.test(text), `${k} 含疑似价格/交期数字`);
  }
  const st = kbMod.salesPlaybookStats();
  assert(st.loaded && /^2026-12-21-v(?:[7-9]|1[0-9])$/.test(st.version) && /^2026-12-21 \d{2}:\d{2}$/.test(st.updatedAt), JSON.stringify(st));
  assert(st.sections >= 48 && st.sources >= 44, `stats 异常 ${JSON.stringify(st)}`);
});

add('知识库注入：样品场景只注入样品硬规则、剔除 MOQ 规则；问价注入谈判战术；巴基斯坦注入南亚跨文化；显式问 MOQ 仍回答', () => {
  const sampleCtx = kbMod.buildSalesPlaybookContext('Hi, can you send a sample? How much for 30 pcs?', { qty_num: 30, market: 'Pakistan' }, 'new');
  assert(sampleCtx.length <= 5600, `样品上下文过长 ${sampleCtx.length}`);
  assert(sampleCtx.includes('样品硬规则') && sampleCtx.includes('样品收费'), '未注入样品硬规则');
  assert(!sampleCtx.includes('MOQ 规则：') && !sampleCtx.includes('MOQ 硬规则：'), '样品场景仍注入了 MOQ 规则');
  assert(sampleCtx.includes('跨文化沟通(south_asia)'), '未注入南亚跨文化沟通');
  const moqCtx = kbMod.buildSalesPlaybookContext('What is your MOQ? I need 10 pcs', {}, 'new');
  assert(moqCtx.includes('MOQ 硬规则') && moqCtx.includes('每款'), '显式问 MOQ 未注入两个口径');
  const priceCtx = kbMod.buildSalesPlaybookContext('Your price is too expensive, another supplier is cheaper', { qty_num: 300 }, 'quote');
  assert(priceCtx.includes('谈判战术') && priceCtx.includes('异议应对话术'), '讲价场景未注入谈判/异议模块');
  assert(priceCtx.length <= 5600, `讲价上下文过长 ${priceCtx.length}`);
});

// 3. 未选款不推具体产品图/链接
add('款式确认识别：官网首页/分类页/随便网址不算；具体产品页 /p/、SKU、图片、推荐后已给款算', () => {
  assert(screen.styleConfirmedFromHistory([{ dir: 'in', text: 'https://orientcarry.com/' }], MATCHED) === false, '官网首页被误判为确认款式');
  assert(screen.styleConfirmedFromHistory([{ dir: 'in', text: 'https://orientcarry.com/en/c/backpacks' }], MATCHED) === false, '分类页被误判为确认款式');
  assert(screen.styleConfirmedFromHistory([{ dir: 'in', text: 'I like www.example.com' }], MATCHED) === false, '随便网址被误判为确认款式');
  assert(screen.styleConfirmedFromHistory([{ dir: 'in', text: `I want this one ${PRODUCT_URL}` }], MATCHED) === true, '具体产品页未识别');
  assert(screen.styleConfirmedFromHistory([{ dir: 'in', type: 'image', text: '[图片]' }], MATCHED) === true, '客户发图未识别');
  assert(screen.styleConfirmedFromHistory([{ dir: 'in', text: 'model ZYX-W-01' }], MATCHED) === true, '客户发 SKU 未识别');
  const recHist = [{ dir: 'in', text: 'please recommend some backpacks' }, { dir: 'out', sender: 'ai', text: `Here are 2 styles:\n${PRODUCT_URL}` }];
  assert(screen.styleConfirmedFromHistory(recHist, MATCHED) === true, '推荐后已给款未识别');
});

add('销售策略：泛要 catalog / best sellers / clear photos 不算选款（canImages=false）；发了具体产品链接再要照片才可发图', () => {
  const vagueHist = [{ dir: 'in', text: 'I am interested in handbags and backpacks. Can you send me your catalog with best selling designs and clear photos?' }];
  const p1 = screen.buildSalesPolicy(vagueHist, { product: 'backpacks', qty_num: 300, custom: true, market: 'Pakistan' }, MATCHED, vagueHist[0].text);
  assert(p1.qualified === true, '需求已清场景应 qualified');
  assert(p1.specificStyleKnown === false, '泛泛要目录/热卖款被误判为锁定具体款式');
  assert(p1.canImages === false, '未选款仍允许发具体产品图');
  const linkHist = [{ dir: 'in', text: `I want ${PRODUCT_URL}` }, { dir: 'in', text: 'Send me the photos please' }];
  const p2 = screen.buildSalesPolicy(linkHist, { product: 'backpacks', qty_num: 300, custom: true, market: 'Pakistan' }, MATCHED, 'Send me the photos please');
  assert(p2.specificStyleKnown === true, '客户已发具体产品链接仍未锁定款式');
  assert(p2.canImages === true, '已锁定款式+索要照片仍不能发图');
  const reaskHist = [{ dir: 'in', text: `price? ${PRODUCT_URL}` }, { dir: 'in', text: 'Can you send your catalog photos again?' }];
  const p3 = screen.buildSalesPolicy(reaskHist, {}, MATCHED, 'Can you send your catalog photos again?');
  assert(p3.canImages === false, '未达标/未锁款却允许发图');
});

// 4. 报价信息齐全强制转人工
add('报价状态（图2 Sahir 场景）：客户最后只发 “75800 karachi Pakistan” 时 asked/styleConfirmed/qty/address/zip 全齐', () => {
  const hist = [
    { dir: 'in', text: `Hello, I want wholesale price for this bag ${PRODUCT_URL}` },
    { dir: 'out', sender: 'ai', text: 'Could you tell me the order quantity, shipping address and postal code?' },
    { dir: 'in', text: '30 pcs' },
    { dir: 'out', sender: 'ai', text: 'Thanks! Could you share your shipping address and postal code?' },
    { dir: 'in', text: '75800 karachi Pakistan' },
  ];
  const q = screen.buildQuoteState(hist, {}, MATCHED, '75800 karachi Pakistan');
  assert(q.asked === true, `asked=${q.asked}`);
  assert(q.styleConfirmed === true, 'styleConfirmed=false');
  assert(q.qty === 30, `qty=${q.qty}`);
  assert(q.hasAddress === true, 'hasAddress=false');
  assert(q.hasZip === true, 'hasZip=false');
  assert(q.allProvided === true, 'allProvided=false');
});

add('报价状态防误判：1200 pcs 不被当邮编/地址；只给数量不达标 allProvided；倒序 Karachi 75800 Pakistan 可识别', () => {
  const m = [{ title: 'Travel Bag', url: PRODUCT_URL }];
  const q1 = screen.buildQuoteState([{ dir: 'in', text: `price for this ${PRODUCT_URL}` }, { dir: 'in', text: 'I want 1200 pcs' }], {}, m, 'I want 1200 pcs');
  assert(q1.hasAddress === false && q1.allProvided === false, `1200 pcs 误判为地址/邮编 ${JSON.stringify(q1)}`);
  const q2 = screen.buildQuoteState([{ dir: 'in', text: `price for this ${PRODUCT_URL}` }, { dir: 'in', text: '30 pcs' }], {}, m, '30 pcs');
  assert(q2.qty === 30 && q2.allProvided === false, '只给数量不应 allProvided');
  const q3 = screen.buildQuoteState([{ dir: 'in', text: `price for this ${PRODUCT_URL} 30 pcs` }, { dir: 'in', text: 'Karachi 75800 Pakistan' }], {}, m, 'Karachi 75800 Pakistan');
  assert(q3.hasAddress && q3.hasZip && q3.allProvided, `倒序地址未识别 ${JSON.stringify(q3)}`);
});

add('转人工接线：quoteReady 无条件 handoff/human/needs_human；模型 handoff 非 A 类也切人工；handoff 事件+SSE', () => {
  const src = read('src/screen.js');
  const block = src.slice(src.indexOf('export async function aiRespond'), src.indexOf('export async function aiFollowup'));
  assert(block.includes("quoteReady = quote.asked && quote.styleConfirmed && quote.allProvided"), 'quoteReady 判定缺失');
  assert(block.includes("action = 'handoff'") && block.includes('needsHuman = 1') && block.includes("status = 'human'"), 'quoteReady 未强制转人工');
  assert(block.includes("modelAction === 'handoff'") && block.includes("status === 'ai'"), '模型 handoff 未切人工状态');
  assert(block.includes("db.addEvent(jid, 'handoff'") && block.includes("ssePublish('handoff'"), '转人工事件/SSE 推送缺失');
  assert(block.includes('return {') && /handoff/.test(block.slice(block.indexOf("ssePublish('handoff'"))), 'aiRespond 返回未带 handoff');
});

add('通知与实时推送接线：/api/notify 带 handoffs；SSE /api/events；pipeline 入站/回执/译文/人工发送推送', () => {
  const srv = read('src/server.js');
  const pipe = read('src/pipeline.js');
  assert(srv.includes("app.get('/api/events'") && srv.includes("'X-Accel-Buffering': 'no'"), 'SSE 路由/响应头缺失');
  assert(srv.includes('getHandoffsSince(') && srv.includes('handoffs'), '/api/notify 未返回 handoffs');
  assert(srv.includes("app.get('/api/docs/:id/text'") && srv.includes('buildQuoteText('), '文字报价接口缺失');
  for (const k of ['pushMsgEvent(', 'pushAck(', 'pushContactEvent(']) assert(pipe.includes(k), `pipeline 缺少 ${k}`);
  assert(pipe.includes('ssePublish') && pipe.includes('humanSend') && pipe.includes('humanSendMedia'), 'pipeline SSE/人工发送接线缺失');
});

// 5. 翻译严谨性（绝不直出中文）
add('人工发送翻译守卫：默认中文先翻译，译文失败/仍含中文则拦截；仅 direct=true 原样发送', async () => {
  const pipe = read('src/pipeline.js');
  assert(pipe.includes('export async function translateOutgoingText') && pipe.includes('if (opts.direct) return'), '缺少翻译守卫');
  assert(pipe.includes('if (HAN_RE.test(out)) throw new Error(') && pipe.includes('未发送；请重试或点「直接发送」'), '译文含中文未拦截');
  assert(pipe.includes("if (!HAN_RE.test(t)) return { out: t"), '非中文消息未原样发送');
  assert(pipe.includes('const tr = await translateOutgoingText(jid, t, { direct: !!opts.direct })'), 'humanSend 未走翻译守卫');
  assert(pipe.includes('const rawCover') === false, 'sanity');
  assert(pipe.includes('const tr = await translateOutgoingText(jid, rawCap, { direct: !!direct })'), '媒体说明未走翻译守卫');
  // direct=true 不调翻译模型，直接原样返回
  db.db.prepare("INSERT OR IGNORE INTO contacts(jid, phone, name, lang) VALUES (?,?,?,?)").run('qa-trans@s.whatsapp.net', '920000000001', 'QA Trans', 'en');
  const raw = await pipeline.translateOutgoingText('qa-trans@s.whatsapp.net', '这款包可以给你批发价30元人民币', { direct: true });
  assert(raw.out === '这款包可以给你批发价30元人民币' && raw.translated === false, 'direct=true 未原样返回');
  const rawEn = await pipeline.translateOutgoingText('qa-trans@s.whatsapp.net', 'Please share your address', {});
  assert(rawEn.out === 'Please share your address' && rawEn.translated === false, '英文消息不应触发翻译');
  // 联系人语言被误记为 zh 时，出站目标语言仍必须是非中文（从历史/默认英语恢复）
  const zhContact = 'qa-zh@s.whatsapp.net';
  db.db.prepare("INSERT OR IGNORE INTO contacts(jid, phone, name, lang, country) VALUES (?,?,?,?,?)").run(zhContact, '920000000002', 'QA ZH', 'zh', 'Pakistan');
  db.addMessage({ id: 'qa-zh-in', jid: zhContact, dir: 'in', sender: 'customer', type: 'text', text: '好的，我们可以加好友', ts: Date.now() });
  assert(screen.customerOutLang({ lang: 'zh' }, 'zh', db.getRecentMessages(zhContact, 8)) === 'en', 'zh 联系人未恢复成非中文出站语言');
  const pipeSrc = read('src/pipeline.js');
  assert(!pipeSrc.includes("tgt === 'zh' || c?.lang === 'zh'"), '出站翻译仍允许目标语言为中文');
  assert(!/if \(HAN_RE\.test\(t\)\) return 'zh'/.test(pipeSrc), '出站目标语言仍会推断为中文');
});

add('AI 出站语言硬守卫 + 前端直接发送按钮 + 设置/占位文案', () => {
  const scr = read('src/screen.js');
  const pipe = read('src/pipeline.js');
  const app = read('public/app.js');
  const html = read('public/index.html');
  const css = read('public/style.css');
  assert(scr.includes('出站语言硬守卫') && scr.includes('translateToLang(txt, lang, { priority: true })'), 'AI 出站语言守卫缺失');
  assert(scr.includes('customerOutLang(contact, parsed.lang, history)') && scr.includes('出站语言硬守卫（跟进）'), 'AI/跟进语言归一化守卫缺失');
  assert(scr.includes('replies[].t（发给客户的正文）必须使用客户常用语言') && scr.includes('绝不能填 "zh"'), '主提示词缺少禁止中文出站规则');
  assert(app.includes("id=\"btnSendDirect\"") || html.includes('id="btnSendDirect"'), '直接发送按钮缺失');
  assert(app.includes("sendMessage(false)") && app.includes("sendMessage(true)"), '发送/直接发送未区分');
  assert(app.includes("direct: !!direct"), '发送请求未带 direct 参数');
  assert(html.includes('输入中文自动翻译发送'), '输入框占位文案未更新');
  assert(css.includes('.cmp-btn.send-direct'), '直接发送按钮样式缺失');
  assert(app.includes('const kbEl') && app.includes('知识库最后更新时间'), '设置页未显示知识库更新时间');
});

// 6. 样品不提 MOQ
add('样品硬规则：客户提 sample 时剥离 MOQ 说教；只剩 MOQ 时替换 sample_ok；显式问 MOQ 才保留', () => {
  const hist = [{ dir: 'in', text: 'Can you send a sample? I want to check quality.' }];
  const replies = [
    { t: 'Sure, samples are available. Our MOQ is 30 pcs per style and 300 pcs per order, so you can start with 300 pcs.', zh: '样品可以，起订量每款30件每单300件。' },
    { t: 'The sample cost and shipping will be confirmed by our sales team.', zh: '样品费和运费由业务员确认。' },
  ];
  const out = screen.filterMoqPitchReplies(replies, 'en', { history: hist, slots: {}, settings: SETTINGS, inboundRecent: hist[0].text });
  assert(out.length >= 1, '样品回复被清空');
  const joined = out.map((r) => r.t).join(' ');
  assert(!/\bmoq\b|起订量|300 pcs|30 pcs per style/i.test(joined), `样品场景仍出现 MOQ：${joined}`);
  const onlyMoq = screen.filterMoqPitchReplies([{ t: 'Our MOQ is 30 pcs per style, minimum 300 pcs per order.', zh: '起订量每款30件每单300件' }], 'en', { history: hist, slots: {}, settings: SETTINGS, inboundRecent: hist[0].text });
  assert(onlyMoq.length === 1 && !/\bmoq\b|300|30 pcs/i.test(onlyMoq[0].t) && /sample/i.test(onlyMoq[0].t), `只剩 MOQ 时未替换 sample_ok：${JSON.stringify(onlyMoq)}`);
  const askHist = [{ dir: 'in', text: 'What is your MOQ?' }];
  const keep = screen.filterMoqPitchReplies([{ t: 'Our MOQ is 30 pcs per style, minimum 300 pcs per order.', zh: '起订量' }], 'en', { history: askHist, slots: {}, settings: SETTINGS, inboundRecent: askHist[0].text });
  assert(keep.length === 1 && /\bMOQ\b/.test(keep[0].t), '客户明确问 MOQ 时应保留回答');
});

add('样品模板与提示词：13 语言 sample_ok 齐全且无 MOQ/定金；提示词含样品不提 MOQ 硬规则', () => {
  const langs = ['en', 'es', 'fr', 'ar', 'ru', 'pt', 'de', 'it', 'tr', 'id', 'vi', 'th', 'zh'];
  const def = screen.pickT('sample_ok', 'zz');
  for (const l of langs) {
    const t = screen.pickT('sample_ok', l);
    assert(t && t.length > 20, `sample_ok ${l} 为空`);
    assert(l === 'en' || t !== def, `sample_ok 缺少 ${l} 独立翻译`);
    assert(!/\bmoq\b|minimum order|300|deposit|定金/i.test(t), `sample_ok ${l} 出现 MOQ/定金`);
  }
  const src = read('src/screen.js');
  assert(src.includes('样品硬规则：客户只要提到样品') && src.includes('绝对不要提我们的起订量/MOQ'), '提示词缺少样品不提 MOQ 规则');
  assert(src.includes('样品硬规则：客户只要提到样品') && src.includes('绝对不要提我们的起订量/MOQ'), 'KB 注入/提示词样品规则不完整');
});

// 7. 报价单人民币 + 汇率 + 文字报价
add('报价单人民币折算：30 元×100 + 运费 720 元，汇率 7.2 → 单价 4.1667 USD、运费 100 USD、合计 516.67 USD', () => {
  const doc = db.saveDoc({
    type: 'quotation', currency: 'USD', base_currency: 'CNY', fx_rate: 7.2, fx_source: 'QA 固定汇率',
    customer_name: 'QA Buyer', incoterm: 'FOB', payment: '100% before shipment',
    items: [{ desc: 'Travel Bag', spec: 'Black', qty: 100, unit: 'pcs', price_cny: 30 }], freight_cny: 720,
  });
  assert(doc && doc.base_currency === 'CNY' && Number(doc.fx_rate) === 7.2, '单证人民币基准/汇率未保存');
  const it = doc.items[0];
  assert(Number(it.price_cny) === 30 && Math.abs(Number(it.price) - 4.1667) < 1e-6, `人民币/外币单价异常 ${JSON.stringify(it)}`);
  assert(Math.abs(Number(doc.subtotal) - 416.67) < 0.011, `小计异常 ${doc.subtotal}`);
  assert(Math.abs(Number(doc.freight) - 100) < 0.011 && Number(doc.freight_cny) === 720, `运费异常 ${doc.freight}/${doc.freight_cny}`);
  assert(Math.abs(Number(doc.total) - 516.67) < 0.011, `合计异常 ${doc.total}`);
  assert(db.docItemCny(it, doc) === 30 && db.docFreightCny(doc) === 720, 'docItemCny/docFreightCny 异常');
  let threw = false;
  try { db.saveDoc({ type: 'quotation', currency: 'USD', base_currency: 'CNY', items: [{ desc: 'X', qty: 1, price_cny: 30 }] }); } catch (e) { threw = /汇率/.test(e.message); }
  assert(threw, '缺少汇率未拦截');
});

add('旧单证兼容 + 文字版报价 + 打印页：外币主显示/人民币副显示/汇率/贸易术语/一键复制', () => {
  const oldDoc = db.saveDoc({
    type: 'quotation', currency: 'USD', incoterm: 'DDP', payment: '100% before shipment',
    items: [{ desc: 'Old Handbag', qty: 10, unit: 'pcs', price: 12.5 }], freight: 50,
  });
  assert(Number(oldDoc.total) === 175 && oldDoc.base_currency === '', '旧单证保存回归');
  const doc = db.saveDoc({
    type: 'quotation', currency: 'USD', base_currency: 'CNY', fx_rate: 7.2, fx_source: 'QA 固定汇率',
    customer_name: 'QA Buyer', incoterm: 'FOB', payment: '100% before shipment',
    items: [{ desc: 'Travel Bag', spec: 'Black', qty: 100, unit: 'pcs', price_cny: 30 }], freight_cny: 720,
  });
  const txt = quotetext.buildQuoteText(doc, { name: 'ORIENT CARRY', website: 'orientcarry.com' });
  for (const kw of ['*QUOTATION*', 'TOTAL (USD): $516.67', '¥3,720.00', '¥3,000.00', 'Unit Price: $4.1667', '¥30.00', '1 USD = 7.20 CNY', 'FOB', '100% before shipment', 'China']) {
    assert(txt.includes(kw), `文字报价缺少 ${kw}\n${txt}`);
  }
  assert(!/deposit|定金/i.test(txt), '文字报价出现定金');
  assert(!/[\u3400-\u9fff]/.test(txt), '文字报价出现中文（应全英文）');
  const html = docprint.renderDocHtml(doc, { name: 'ORIENT CARRY', website: 'orientcarry.com' });
  for (const kw of ['Copy Quote Text', 'copyQuoteText', 'QUOTE_TEXT', '¥30.00', '¥3,720.00', '1 USD = 7.20 CNY', 'Currency:</b>', 'CNY reference']) {
    assert(html.includes(kw), `打印页缺少 ${kw}`);
  }
  assert(!/[\u3400-\u9fff]/.test(html), '打印页出现中文（应全英文）');
});

add('报价单前端：Incoterms 11 项中文提示、汇率输入、人民币副显示、复制文字按钮与事件接线', () => {
  const html = read('public/index.html');
  const app = read('public/app.js');
  const css = read('public/style.css');
  for (const kw of ['id="docFxCur"', 'id="docFxRate"', 'id="docFxSrc"', 'id="docIncotermHint"', 'id="docCopy"', 'id="docSubtotalCny"', 'id="docTotalCny"']) {
    assert(html.includes(kw), `index.html 缺少 ${kw}`);
  }
  for (const t of ['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP']) {
    assert(app.includes(`${t}:`), `INCOTERM_INFO 缺少 ${t}`);
    assert(html.includes(`value="${t}"`), `贸易术语下拉缺少 ${t}`);
  }
  for (const kw of ['function updateIncotermHint', 'function applyDocFx', 'function copyPlainText', 'function readDocItems', 'function recalcDocTotals', 'docFxRateOf', "base_currency: 'CNY'", "data-dact=\"copy\""]) {
    assert(app.includes(kw), `app.js 缺少 ${kw}`);
  }
  assert(css.includes('.term-hint') && css.includes('.doc-cny'), '缺少报价单中文提示/人民币副显示样式');
});

// 8. SSE 与接口冒烟
add('realtime 发布中心：订阅/广播/退订/计数正常', () => {
  const got = [];
  const un = realtime.sseSubscribe((chunk) => got.push(chunk));
  assert(realtime.sseClientCount() >= 1, '订阅计数未增加');
  realtime.ssePublish('contact', { jid: 'qa', n: 1 });
  realtime.ssePublish('handoff', { jid: 'qa', content: '测试' });
  const all = got.join('');
  assert(all.includes('event: contact') && all.includes('event: handoff') && all.includes('测试'), 'SSE 广播内容缺失');
  un();
  assert(realtime.sseClientCount() === 0, '退订后计数未归零');
});

let serverSmokePromise = null;
function runServerSmoke() {
  if (serverSmokePromise) return serverSmokePromise;
  serverSmokePromise = (async () => {
    const srvData = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa722-srv-'));
    const port = await new Promise((resolve, reject) => {
      const s = net.createServer();
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
    const env = { ...process.env, DATA_DIR: srvData, PORT: String(port), HOST: '127.0.0.1', ADMIN_PASSWORD: 'qa-pass-722', LLM_API_KEY: '', WA_DISABLED: '1' };
    const child = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = '';
    child.stdout.on('data', (d) => { logs += d.toString(); });
    child.stderr.on('data', (d) => { logs += d.toString(); });
    const base = `http://127.0.0.1:${port}`;
    let ok = false;
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch(`${base}/health`); if (r.ok) { ok = true; break; } } catch {}
      await sleep(150);
    }
    if (!ok) { try { child.kill(); } catch {} throw new Error('测试服务未启动：' + logs.slice(0, 500)); }
    try {
      const lr = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'qa-pass-722' }) });
      assert(lr.ok, '登录失败');
      const cookie = (lr.headers.get('set-cookie') || '').split(';')[0];
      assert(cookie.startsWith('wsai_token='), '未返回登录 cookie');
      const H = { cookie, 'content-type': 'application/json' };
      const kb = await (await fetch(`${base}/api/kb/stats`, { headers: { cookie } })).json();
      assert(/^2026-12-21-v(?:[7-9]|1[0-9])$/.test(kb.playbook?.version) && /^2026-12-21 \d{2}:\d{2}$/.test(kb.playbook?.updatedAt), `线上 kb/stats 异常 ${JSON.stringify(kb.playbook)}`);
      const dr = await fetch(`${base}/api/docs`, { method: 'POST', headers: H, body: JSON.stringify({
        type: 'quotation', currency: 'USD', base_currency: 'CNY', fx_rate: 7.2, fx_source: 'QA', customer_name: 'QA Buyer',
        incoterm: 'FOB', payment: '100% before shipment', items: [{ desc: 'Travel Bag', qty: 100, unit: 'pcs', price_cny: 30 }], freight_cny: 720,
      }) });
      const dj = await dr.json();
      assert(dr.ok && dj.doc?.id && Math.abs(Number(dj.doc.total) - 516.67) < 0.011, `/api/docs 保存异常 ${JSON.stringify(dj)}`);
      const tr = await (await fetch(`${base}/api/docs/${dj.doc.id}/text`, { headers: { cookie } })).json();
      assert(tr.text && tr.text.includes('TOTAL (USD): $516.67') && tr.text.includes('¥3,720.00'), '文字报价接口异常');
      const nt = await (await fetch(`${base}/api/notify?since=${Date.now() - 60000}`, { headers: { cookie } })).json();
      assert(Array.isArray(nt.handoffs), '/api/notify 未返回 handoffs 数组');
      // SSE：拿到 hello 事件与响应头
      const ac = new AbortController();
      const to = setTimeout(() => ac.abort(), 4000);
      const sr = await fetch(`${base}/api/events`, { headers: { cookie }, signal: ac.signal });
      assert((sr.headers.get('content-type') || '').includes('text/event-stream'), 'SSE content-type 异常');
      assert(sr.headers.get('x-accel-buffering') === 'no', 'SSE X-Accel-Buffering 头缺失');
      const rd = sr.body.getReader();
      let buf = '';
      while (!buf.includes('event: hello') && buf.length < 2000) {
        const { value, done } = await rd.read();
        if (done) break;
        buf += new TextDecoder().decode(value);
      }
      clearTimeout(to); ac.abort();
      assert(buf.includes('event: hello'), `SSE 未收到 hello 事件：${buf.slice(0, 200)}`);
    } finally {
      try { child.kill(); } catch {}
      await sleep(300);
      if (process.platform === 'win32' && child.pid) { try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} }
      try { fs.rmSync(srvData, { recursive: true, force: true }); } catch {}
    }
  })();
  serverSmokePromise.catch(() => { serverSmokePromise = null; });
  return serverSmokePromise;
}

add('服务端冒烟：/health、登录、/api/kb/stats(v7+updatedAt)、/api/docs 人民币汇率保存、/api/docs/:id/text、/api/notify handoffs、/api/events SSE', async () => {
  await runServerSmoke();
});

// 9. 性能
add('性能预算：报价状态 2000 次 + 销售策略 2000 次 + 知识库注入 100 次均在预算内', () => {
  const hist = [
    { dir: 'in', text: `Hello, I want wholesale price for this bag ${PRODUCT_URL}` },
    { dir: 'out', sender: 'ai', text: 'Could you tell me the order quantity, shipping address and postal code?' },
    { dir: 'in', text: '30 pcs' }, { dir: 'out', sender: 'ai', text: 'Thanks! Could you share your shipping address and postal code?' },
    { dir: 'in', text: '75800 karachi Pakistan' },
  ];
  const t0 = Date.now();
  for (let i = 0; i < 2000; i++) {
    const q = screen.buildQuoteState(hist, {}, MATCHED, '75800 karachi Pakistan');
    assert(q.allProvided, 'quote state perf check failed');
  }
  const d1 = Date.now() - t0;
  const t1 = Date.now();
  for (let i = 0; i < 2000; i++) screen.buildSalesPolicy(hist, { product: 'backpacks', qty_num: 300, custom: true, market: 'Pakistan' }, MATCHED, '75800 karachi Pakistan');
  const d2 = Date.now() - t1;
  const t2 = Date.now();
  for (let i = 0; i < 100; i++) kbMod.buildSalesPlaybookContext('price too expensive for 300 pcs backpack in Pakistan', { qty_num: 300, market: 'Pakistan' }, 'quote');
  const d3 = Date.now() - t2;
  assert(d1 < 1500, `buildQuoteState 过慢 ${d1}ms`);
  assert(d2 < 1500, `buildSalesPolicy 过慢 ${d2}ms`);
  assert(d3 < 2500, `buildSalesPlaybookContext 过慢 ${d3}ms`);
});

// 10. 稳定性
add('稳定性：报价判定边界、SSE 多次广播、知识库随机注入长度不超限', () => {
  const langs = ['en', 'es', 'fr', 'ar', 'ru', 'pt', 'de', 'it', 'tr', 'id', 'vi', 'th', 'zh'];
  for (const l of langs) {
    const t = screen.pickT('sample_ok', l);
    assert(!/\bmoq\b|300|定金|deposit/i.test(t), `sample_ok ${l} 违规`);
  }
  for (let i = 0; i < 30; i++) {
    const texts = ['sample price?', 'too expensive cheaper supplier', 'send catalog photos', 'what is your MOQ?', '75800 karachi Pakistan', 'need 500 pcs with logo'];
    const ctx = kbMod.buildSalesPlaybookContext(texts[i % texts.length], { qty_num: 500, market: i % 2 ? 'Pakistan' : 'USA' }, i % 2 ? 'quote' : 'new');
    assert(ctx.length <= 5600, `上下文超长 ${ctx.length}`);
    assert(!MONEY_TIME_RE.test(ctx), '知识库上下文混入价格/交期数字');
  }
  for (let i = 0; i < 50; i++) {
    let n = 0; const un = realtime.sseSubscribe(() => { n++; });
    realtime.ssePublish('msg', { jid: 'qa', i }); un();
    assert(n === 1 && realtime.sseClientCount() === 0, 'SSE 订阅/退订泄漏');
  }
});

add('前端 UI 回归：SSE 连接、手写无中文占位错误、通知去重与报价单编辑器关键函数均存在', () => {
  const app = read('public/app.js');
  for (const kw of ['function connectEvents', 'function mergeSseContact', 'function mergeSseMessage', 'function showHandoffNotify', 'function scheduleRenderMessages', 'state.shownHandoffs', 'state.shownMsgIds']) {
    assert(app.includes(kw), `app.js 缺少 ${kw}`);
  }
  assert(app.includes('new EventSource(\'/api/events\')'), '未连接 SSE');
  assert(!app.includes('输入消息原样发送，需要时点「立即翻译」'), '旧占位文案残留');
  assert(app.includes('visibilitychange'), 'SSE 可见性重连缺失');
});

async function main() {
  db = await import(modUrl('src/db.js'));
  kbMod = await import(modUrl('src/kb.js'));
  screen = await import(modUrl('src/screen.js'));
  pipeline = await import(modUrl('src/pipeline.js'));
  quotetext = await import(modUrl('src/quotetext.js'));
  docprint = await import(modUrl('src/docprint.js'));
  realtime = await import(modUrl('src/realtime.js'));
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
  fs.writeFileSync(path.join(outDir, 'qa-v0.7.22.json'), JSON.stringify({
    at: new Date().toISOString(), rounds: 10, checksPerRound: checks.length, totalChecks, totalPass, allPass, detail: rounds,
  }, null, 2));
  console.log(`\nQA_RESULT rounds=10 checks=${totalChecks} passed=${totalPass} allPass=${allPass}`);
  try { fs.rmSync(qaData, { recursive: true, force: true }); } catch {}
  process.exit(allPass ? 0 : 1);
}
main();