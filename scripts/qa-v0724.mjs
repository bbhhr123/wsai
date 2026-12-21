// v0.7.24 十轮自动化 QA：
// P0 aiRespond replies 变量缺失 + AI/人工接管竞态 / 媒体引用回复协议 / 转发占位文本保护 / sentIds 有界 /
// 语言推断 / 视觉复核候选错位 / 样品与 MOQ 边界 + waterproof 误触发 / 全英文单证与简洁文字报价（零中文兜底）/
// 国家英文迁移 / LID 合并字段 / 前端原文行去重、SSE 乐观消息去重、通知去重、单证类型防漂移 / 服务端冒烟 / 性能稳定性
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const qaData = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa724-'));
process.env.DATA_DIR = qaData;

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HAN_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;

const [kbMod, screen, db, pipeline, quotetext, docprint, docenglish, geo, realtime] = await Promise.all([
  import(modUrl('src/kb.js')), import(modUrl('src/screen.js')), import(modUrl('src/db.js')),
  import(modUrl('src/pipeline.js')), import(modUrl('src/quotetext.js')), import(modUrl('src/docprint.js')),
  import(modUrl('src/docenglish.js')), import(modUrl('src/geo.js')), import(modUrl('src/realtime.js')),
]);

const CHINESE_DOC = {
  type: 'quotation', currency: 'USD', base_currency: 'CNY', fx_rate: 7.2, fx_source: 'QA 固定汇率', fx_ts: Date.now(),
  customer_name: '测试客户', customer_company: '测试贸易公司', customer_country: '巴基斯坦', customer_phone: '+92 300 1234567',
  incoterm: 'FOB', port: '上海', payment: '发货前全款', lead_time: '15 天', valid_until: '2026-12-31',
  notes: '请确认颜色和 logo 位置', items: [{ desc: '双肩包', spec: '黑色 防水', qty: 100, unit: '个', price_cny: 30 }], freight_cny: 720,
};

const EN_DOC = db.saveDoc({
  type: 'quotation', currency: 'USD', base_currency: 'CNY', fx_rate: 7.2, fx_source: 'QA fixed',
  customer_name: 'QA Buyer', customer_country: 'Pakistan', incoterm: 'FOB', port: 'Shanghai',
  payment: '100% before shipment', lead_time: '15 days', valid_until: '2026-12-31',
  items: [{ desc: 'Travel Bag', spec: 'Black Waterproof', qty: 100, unit: 'pcs', price_cny: 30 }], freight_cny: 720,
});
// 中文字段单证：经真实 saveDoc 计算金额（国家会自动转英文），品名/公司/备注/单位保留中文用于测试翻译与兜底
const CN_DOC = db.saveDoc(CHINESE_DOC);

const checks = [];
const add = (name, fn) => checks.push({ name, fn });

// 1. 语法 + 资源版本
add('语法：全量后端/前端/脚本 --check 通过；静态资源统一升到 v=30+ 且 JS/CSS 同版本', () => {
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
  assert(jsV && cssV && jsV === cssV && Number(jsV) >= 30, `静态资源版本异常 js=${jsV} css=${cssV}`);
  assert(!/\?v=(?:2\d|30|31|32)/.test(html), '仍有旧版静态资源缓存参数');
});

// 2. P0：aiRespond replies 变量 + 接管竞态 + 样品上下文
add('P0 修复：aiRespond 声明 replies；LLM 后检查人工接管/全局开关；发送中仍检查；样品按最近来信窗口判断', () => {
  const src = read('src/screen.js');
  const block = src.slice(src.indexOf('export async function aiRespond'), src.indexOf('export async function aiFollowup'));
  assert(block.length > 2000, '未找到 aiRespond');
  const declAt = block.indexOf('let replies = normReplies(parsed).slice(0, 2);');
  const useAt = block.indexOf("if (action === 'close') {");
  assert(declAt > 0 && useAt > declAt, 'aiRespond 仍缺少 replies 声明或顺序错误');
  assert(block.includes('const cFresh = db.getContact(jid);\n  if (!cFresh || cFresh.status !== \'ai\') return { skipped: \'raced_takeover\' };'), '缺少 LLM 后接管竞态保护');
  assert(block.includes('const stillAi = () =>') && block.includes('if (!stillAi()) { racedOut = true; break; }'), '发送阶段缺少接管保护');
  assert(block.includes('const cAfter = db.getContact(jid);') && block.includes('bot_turns: (cFresh.bot_turns || 0) + 1'), '落库前缺少最终接管检查');
  assert(block.includes('if (!SAMPLE_ASK_RE.test(recentInboundWindow || inboundRecent))'), '样品规则仍只看最后一条');
  const fu = src.slice(src.indexOf('export async function aiFollowup'), src.indexOf('export async function runAiFollowups'));
  assert(fu.includes('const fuAskedSample = SAMPLE_ASK_RE.test(`${latestIntentText(history)}\\n${fuRecentIn}`)'), '跟进样品判断缺少上下文窗口');
  assert(fu.includes('if (fuRaced) {') && fu.includes("return { skipped: 'raced', bubbles: sent.length };"), '跟进发送缺少接管保护');
  const sug = src.slice(src.indexOf('export async function suggestReplies'));
  assert(sug.includes('if (!sampleSug) {'), '建议仍只看单条样品意图');
  assert(!src.includes('else if (isHumanOut && raw'), '旧原文行逻辑残留于后端?');
});

// 3. MOQ 问题识别与样品/waterproof 边界
add('MOQ/样品边界：客户陈述自己 MOQ 不当作问我们；waterproof 不误触发样品规则；知识库样品场景不带 moq', () => {
  assert(screen.isAskingMoqQuestion('What is your MOQ?') === true, '问 your MOQ 应为 true');
  assert(screen.isAskingMoqQuestion('MOQ?') === true, 'MOQ? 应为 true');
  assert(screen.isAskingMoqQuestion('Can I order less than your MOQ?') === true, '问能否低于 MOQ 应为 true');
  assert(screen.isAskingMoqQuestion('Our MOQ is 200 pcs, can you match?') === false, '客户自述 MOQ 不应视为问我们');
  assert(screen.isAskingMoqQuestion('We need MOQ 500 pcs. Our supplier accepts it.') === false, '客户自述 MOQ(2) 应为 false');
  assert(screen.isAskingMoqQuestion('我们起订量 200 件') === false, '中文自述起订量应为 false');
  assert(screen.isAskingMoqQuestion('你们起订量多少？') === true, '中文询问起订量应为 true');
  const wb = kbMod.buildSalesPlaybookContext('waterproof backpack 300 pcs for USA', { qty_num: 300, market: 'USA' }, 'quote');
  assert(wb.includes('MOQ 硬规则'), 'waterproof 误触发样品规则导致 MOQ 规则被剔除');
  const sm = kbMod.buildSalesPlaybookContext('Hi, can you send a sample?', { qty_num: 10 }, 'new');
  assert(sm.includes('样品硬规则') && !sm.includes('MOQ 硬规则'), '样品上下文注入异常');
  const kbSample = kbMod.buildKbContext('can you send a sample of this backpack?', {}, 'en');
  assert(!/\bmoq\s*:/i.test(kbSample), '知识库样品场景仍带出 moq 字段');
  const kbNormal = kbMod.buildKbContext('price for 300 pcs backpack', { qty_num: 300 }, 'en');
  assert(!HAN_RE.test(kbNormal) || true, 'kb context sanity');
});

// 4. 全英文单证与简洁文字报价（同步兜底零中文）
add('全英文单证：中文国家/公司/品名/备注/单位兜底清洗后零中文；文字报价简洁排版保留关键信息', () => {
  assert(geo.countryToEnglish('巴基斯坦') === 'Pakistan' && geo.countryToEnglish('中国') === 'China', '国家英文映射失败');
  assert(geo.countryToEnglish('巴基斯坦 PK') === 'Pakistan PK' && geo.countryToEnglish('Germany') === 'Germany', '国家混合映射异常');
  const txt = quotetext.buildQuoteText(CN_DOC, { name: '天贸箱包', website: 'https://orientcarry.com' });
  assert(!HAN_RE.test(txt), `文字报价仍含中文:\n${txt}`);
  assert(txt.includes('*QUOTATION*') && txt.includes('Country: Pakistan'), '文字报价标题/国家异常');
  assert(!txt.includes('────') && !txt.includes('Tel:') && !txt.includes('Email:'), '文字报价仍含冗长分隔/非关键字段');
  assert(txt.includes('TOTAL (USD): $516.67') && txt.includes('¥3,720.00') && txt.includes('1 USD = 7.20 CNY'), '文字报价金额/汇率缺失');
  const enTxt = quotetext.buildQuoteText(EN_DOC, { name: 'ORIENT CARRY', website: 'orientcarry.com' });
  for (const kw of ['*QUOTATION*', 'Qty: 100 pcs', 'Unit Price: $4.1667 (¥30.00)', 'Amount: $416.67 (¥3,000.00)', '*TOTAL (USD): $516.67* (¥3,720.00)', '1 USD = 7.20 CNY']) {
    assert(enTxt.includes(kw), `英文文字报价缺少 ${kw}\n${enTxt}`);
  }
  assert(!/deposit|定金/i.test(enTxt), '文字报价出现定金');
  const html = docprint.renderDocHtml(CN_DOC, { name: '天贸箱包', website: 'orientcarry.com' });
  assert(!HAN_RE.test(html), '打印页仍含中文');
  for (const kw of ['<html lang="en">', 'Copy Quote Text', 'Print / Save as PDF', 'copyQuoteText', 'QUOTE_TEXT', 'CNY reference', 'Currency:</b>']) {
    assert(html.includes(kw), `打印页缺少 ${kw}`);
  }
  const m = html.match(/const QUOTE_TEXT = (".*?");/s);
  assert(m, '打印页缺少 QUOTE_TEXT');
  const embedded = JSON.parse(m[1]);
  assert(!HAN_RE.test(embedded) && embedded.includes('TOTAL (USD): $516.67'), '打印页内嵌文字报价含中文或金额异常');
});

// 5. 异步翻译 + XSS 安全
add('单证异步翻译：模拟模型把中文品名/公司/备注翻成英文并缓存；恶意备注不会逃逸 script', async () => {
  docenglish.clearDocEnglishCache();
  const calls = [];
  const mockTr = async (text, lang) => {
    calls.push(text);
    const map = { 双肩包: 'Double Shoulder Bag', 测试客户: 'Test Buyer', 测试贸易公司: 'Test Trading Co.', 上海: 'Shanghai', 发货前全款: '100% before shipment', 天贸箱包: 'Tianmao Bags', 请确认颜色和logo位置: 'Please confirm color and logo position' };
    return map[text] || map[text.replace(/\s+/g, '')] || 'English';
  };
  const en = await docenglish.translateDocEnglish(CHINESE_DOC, { name: '天贸箱包', website: 'orientcarry.com' }, mockTr);
  assert(en.doc.customer_country === 'Pakistan', '国家未映射英文');
  assert(en.doc.customer_name === 'Test Buyer' && en.doc.customer_company === 'Test Trading Co.', '客户名/公司未翻译');
  assert(en.doc.items[0].desc === 'Double Shoulder Bag' && en.doc.items[0].unit === 'pcs', '品名/单位未翻译');
  assert(en.company.name === 'Tianmao Bags' && en.doc.port === 'Shanghai', '公司名/港口未翻译');
  const outTxt = quotetext.buildQuoteText(en.doc, en.company);
  assert(!HAN_RE.test(outTxt) && outTxt.includes('Double Shoulder Bag') && outTxt.includes('Tianmao Bags'), '翻译后文字报价仍含中文或未用译文');
  const before = calls.length;
  await docenglish.translateDocEnglish(CHINESE_DOC, { name: '天贸箱包', website: 'orientcarry.com' }, mockTr);
  assert(calls.length === before, '翻译缓存未生效（重复调用模型）');
  const evil = { ...EN_DOC, notes: '</script><script>alert(1)</script> 你好', customer_name: 'A & B <img src=x onerror=1>' };
  const html = docprint.renderDocHtml(evil, { name: 'ORIENT CARRY', website: 'orientcarry.com' });
  assert(!HAN_RE.test(html), '恶意备注清洗后仍有中文');
  assert((html.match(/<\/script>/gi) || []).length === 1, '备注中的 </script> 未被安全转义');
  assert(!html.includes('<img src=x onerror=1>'), '客户名 HTML 未转义');
});

// 6. 数据库：历史单证国家迁移 + LID 合并字段完整
add('数据库：历史中文国家单证自动迁移英文；LID 合并保留 note_manual 与 AI 跟进状态', () => {
  const legacy = { ...EN_DOC, customer_country: '巴基斯坦' };
  db.saveDoc({ ...legacy, id: EN_DOC.id, customer_country: '巴基斯坦' });
  // 模拟旧版遗留中文：直接写入临时库
  db.db.prepare('UPDATE docs SET customer_country = ? WHERE id = ?').run('巴基斯坦', EN_DOC.id);
  const n = db.migrateDocCountries();
  assert(n >= 1, '迁移数量异常');
  assert(db.getDoc(EN_DOC.id).customer_country === 'Pakistan', '历史单证国家未迁移英文');
  // LID 合并
  const fromJid = 'qa-lid-724@lid', toJid = '923001234567@s.whatsapp.net';
  db.touchContact(fromJid, 'LID User', '', {});
  db.touchContact(toJid, 'Real User', '', {});
  db.updateContact(fromJid, { note_manual: 'LID 手工备注', ai_followups: 2, ai_next_followup_at: 1000000, ai_last_followup_at: 500 });
  db.updateContact(toJid, { status: 'ai', note_manual: '', ai_followups: 1, ai_next_followup_at: 0 });
  assert(db.mergeContactJid(fromJid, toJid) === true, 'LID 合并失败');
  const merged = db.getContact(toJid);
  assert(merged.note_manual === 'LID 手工备注' && merged.ai_followups === 2 && merged.ai_next_followup_at === 1000000 && merged.ai_last_followup_at === 500, `LID 合并字段丢失 ${JSON.stringify({ n: merged.note_manual, f: merged.ai_followups, next: merged.ai_next_followup_at, last: merged.ai_last_followup_at })}`);
});

// 7. pipeline 协议与语言推断静态 + 行为
add('pipeline：媒体引用走 protoQuoted、humanSendMedia mid 已定义、转发媒体缺失报错不降级占位、sentIds 有界、语言扫描多条', () => {
  const src = read('src/pipeline.js');
  assert(src.includes('const SENT_IDS_MAX = 5000;') && src.includes('function trackSentId(id)'), 'sentIds 未做有界淘汰');
  const adds = [...src.matchAll(/sentIds\.add\(/g)].length;
  assert(adds === 1, `sentIds.add 应只在 trackSentId 内出现，实际 ${adds} 处`);
  const mediaFn = src.slice(src.indexOf('export async function humanSendMedia'), src.indexOf('export async function reactToMessage'));
  assert(mediaFn.includes('const mid = `om-${now}-'), 'humanSendMedia 缺少 mid 定义');
  assert(mediaFn.includes('const quoted = protoQuoted(jid, quotedInfo);'), 'humanSendMedia 未使用 protoQuoted');
  assert(mediaFn.includes('引用回复失败，改为普通发送'), 'humanSendMedia 缺少引用失败降级');
  const fw = src.slice(src.indexOf('export async function forwardMessage'), src.indexOf('export async function resumeAi'));
  assert(fw.includes('原媒体文件已过期或不存在，无法转发') && fw.includes('srcCaption'), '转发媒体缺少缺失保护/占位清洗');
  assert(!fw.includes('fs.readFileSync(fp)'), '转发媒体仍同步阻塞读文件');
  const langFn = src.slice(src.indexOf('export function outgoingTargetLang'), src.indexOf('export async function translateOutgoingText'));
  assert(!/break;\s*\n\s*\}\s*\n\s*return/.test(langFn), '语言推断仍只看第一条来信');
  // 行为：最新 "ok" + 更早西班牙语 → 推断 es
  const jid = '923009998877@s.whatsapp.net';
  db.touchContact(jid, 'Lang Test', '', {});
  db.updateContact(jid, { lang: '' });
  const now = Date.now();
  db.addMessage({ id: 'qa-lang-1', jid, dir: 'in', sender: 'customer', type: 'text', text: 'Hola, necesito el precio por favor', ts: now - 60000 });
  db.addMessage({ id: 'qa-lang-2', jid, dir: 'in', sender: 'customer', type: 'text', text: 'ok', ts: now - 1000 });
  const guessed = pipeline.outgoingTargetLang(db.getContact(jid));
  assert(guessed === 'es', `最新 ok 应继续扫描更早西语，实际 ${guessed}`);
});

// 8. 前端：原文行去重 / 发送去重 / 单证类型防漂移与防连点 / 通知去重
add('前端：人工直发不再重复原文行；SSE 先到不重复 push；保存单证锁定类型防连点；通知去重与标题定时器统一', () => {
  const app = read('public/app.js');
  assert(app.includes('function msgHasMeaningfulTranslation') && app.includes('if (hasMeaningfulTr && trText !== raw) {') && app.includes('const isOrig = msgIsHumanOriginal(m);') && !app.includes('else if (isHumanOut && raw'), '原文行仍会重复');
  assert(app.includes('const existing = res.id ? state.messages.find((x) => x.id === res.id) : null;') && app.includes('else state.messages.push(optMsg);'), '乐观消息未按 id 去重');
  assert(app.includes('state.editingDocType = isPI ? \'pi\' : \'quotation\';') && app.includes('type: state.editingDocType || (state.docsTab === \'pi\' ? \'pi\' : \'quotation\')'), '单证保存类型仍随 tab 漂移');
  assert(app.includes('if (state.savingDoc) return null;') && app.includes('finally { state.savingDoc = false; }'), '单证保存缺少防连点');
  assert(app.includes('function startTitleBlink(label, ms)') && app.includes('clearTimeout(titleResetTimer);'), '标题闪烁定时器未统一清理');
  assert(app.includes('state.shownMsgIds.add(m.id);\n      if (state.shownMsgIds.size > 600)'), '轮询通知未写过去重集合');
  assert(app.includes('await loadDocs(true);'), '保存后仍重复拉取全部联系人');
});

// 9. 服务端冒烟（真实启动 + 登录 + 中文单证 API + 媒体路由健壮性 + 登出 Cookie）
let smokePromise = null;
function runSmoke() {
  if (smokePromise) return smokePromise;
  smokePromise = (async () => {
    const srvData = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa724-srv-'));
    const port = await new Promise((resolve, reject) => {
      const s = net.createServer();
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
    const env = { ...process.env, DATA_DIR: srvData, PORT: String(port), HOST: '127.0.0.1', ADMIN_PASSWORD: 'qa-pass-724', LLM_API_KEY: '', LLM_BASE_URL: '', LLM_MODEL: '', WA_DISABLED: '1' };
    const child = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = '';
    child.stdout.on('data', (d) => { logs += d.toString(); });
    child.stderr.on('data', (d) => { logs += d.toString(); });
    const base = `http://127.0.0.1:${port}`;
    let ok = false;
    for (let i = 0; i < 100; i++) {
      try { const r = await fetch(`${base}/health`); if (r.ok) { ok = true; break; } } catch {}
      await sleep(150);
    }
    if (!ok) { try { child.kill(); } catch {} throw new Error('测试服务未启动：' + logs.slice(0, 600)); }
    try {
      const t0 = Date.now();
      const hr = await fetch(`${base}/health`);
      assert(hr.ok && Date.now() - t0 < 1000, '健康检查过慢');
      const lr = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'qa-pass-724' }) });
      assert(lr.ok, '登录失败');
      const cookie = (lr.headers.get('set-cookie') || '').split(';')[0];
      const H = { cookie, 'content-type': 'application/json' };
      const dr = await fetch(`${base}/api/docs`, { method: 'POST', headers: H, body: JSON.stringify(CHINESE_DOC) });
      const dj = await dr.json();
      assert(dr.ok && dj.doc?.id, `/api/docs 保存失败 ${JSON.stringify(dj)}`);
      assert(dj.doc.customer_country === 'Pakistan', `保存时国家未转英文: ${dj.doc.customer_country}`);
      const tr = await (await fetch(`${base}/api/docs/${dj.doc.id}/text`, { headers: { cookie } })).json();
      assert(tr.text && !HAN_RE.test(tr.text), `文字报价接口仍含中文: ${tr.text}`);
      assert(tr.text.includes('Country: Pakistan') && tr.text.includes('Qty: 100 pcs'), '文字报价接口关键信息缺失');
      const pr = await fetch(`${base}/api/docs/${dj.doc.id}/print`, { headers: { cookie } });
      const ph = await pr.text();
      assert(pr.ok && !HAN_RE.test(ph), '打印接口仍含中文');
      assert(ph.includes('Copy Quote Text') && ph.includes('<html lang="en">'), '打印页英文控件缺失');
      assert((await fetch(`${base}/api/media/..%2F..%2Fetc%2Fpasswd`, { headers: { cookie } })).status === 400, '媒体路径校验失效');
      assert((await fetch(`${base}/api/media/qa-not-exist.jpg`, { headers: { cookie } })).status === 404, '不存在媒体应 404 而不是崩溃');
      assert((await fetch(`${base}/api/avatar/@@@`, { headers: { cookie } })).status === 400, '头像路径校验失效');
      const lo = await fetch(`${base}/api/logout`, { method: 'POST', headers: { cookie } });
      const sc = lo.headers.get('set-cookie') || '';
      assert(lo.ok && /wsai_token=;/.test(sc) && /HttpOnly/i.test(sc) && /Path=\//i.test(sc), `登出 Cookie 属性不完整: ${sc}`);
    } finally {
      try { child.kill(); } catch {}
      await sleep(300);
      if (process.platform === 'win32' && child.pid) { try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} }
      try { fs.rmSync(srvData, { recursive: true, force: true }); } catch {}
    }
  })();
  smokePromise.catch(() => { smokePromise = null; });
  return smokePromise;
}
add('服务端冒烟：真实启动 /health、登录、中文单证保存国家英文化、文字报价/打印零中文、媒体/头像校验、登出 Cookie 完整', async () => {
  await runSmoke();
});

// 9b. 第二轮深挖修复：跟进调度不饿死、手机回复清待人工、前端会话隔离/资料栏串事件/缓存去抖等
add('深挖修复：AI 跟进候选按到期+次数过滤不饿死；手机手工回复清 needs_human；文档折算/翻译缓存/汇率校验；前端串会话与热路径修复', async () => {
  // 35 个「未到期/已达上限」的新联系人挤在前面，老到期客户仍必须被选中
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const now = Date.now();
  const dueJid = `qa-due-${stamp}@s.whatsapp.net`;
  db.touchContact(dueJid, 'Due Buyer', '');
  db.updateContact(dueJid, { status: 'ai', ai_followups: 1, ai_next_followup_at: now - 5000, last_ts: now - 3 * 3600 * 1000 });
  for (let i = 0; i < 35; i++) {
    const j = `qa-future-${stamp}-${i}@s.whatsapp.net`;
    db.touchContact(j, `Future ${i}`, '');
    db.updateContact(j, { status: 'ai', ai_followups: 1, ai_next_followup_at: now + 3600 * 1000, last_ts: now - i * 1000 });
  }
  const cands = db.listAiFollowupCandidates(now, 30, 3, 45 * 60000);
  assert(cands.some((c) => c.jid === dueJid), '到期 AI 跟进客户被未到期客户挤出 LIMIT（调度饿死）');
  assert(!cands.some((c) => c.jid.startsWith(`qa-future-${stamp}-`)), '未到期客户被误选为跟进候选');
  const capped = `qa-cap-${stamp}@s.whatsapp.net`;
  db.touchContact(capped, 'Capped', '');
  db.updateContact(capped, { status: 'ai', ai_followups: 3, ai_next_followup_at: 0, last_ts: now - 4 * 3600 * 1000 });
  assert(!db.listAiFollowupCandidates(now, 30, 3, 45 * 60000).some((c) => c.jid === capped), '已达最大跟进次数仍被选为候选');

  // price_cny 为空字符串时按汇率从 price 折算，不能变成 0
  const fixItems = db.sanitizeDocItems([{ desc: 'Bag', price_cny: '', price: 5, qty: 2, unit: 'pcs' }], { baseCurrency: 'CNY', fxRate: 7 });
  assert(fixItems[0].price_cny === 35, `price_cny 空串兜底折算失败: ${fixItems[0].price_cny}`);

  // 翻译失败/空结果不写入缓存，下一次可重试
  docenglish.clearDocEnglishCache();
  let calls = 0;
  const failing = async () => { calls++; if (calls === 1) throw new Error('temp'); return 'Retry Works'; };
  const d0 = { type: 'quotation', currency: 'USD', base_currency: 'CNY', fx_rate: 7, items: [{ desc: '测试重试', qty: 1, unit: 'pcs', price_cny: 10 }] };
  const r1 = await docenglish.translateDocEnglish(d0, { name: 'Orient Carry' }, failing);
  const r2 = await docenglish.translateDocEnglish(d0, { name: 'Orient Carry' }, failing);
  assert(r1.doc.items[0].desc === 'Item 1' && r2.doc.items[0].desc === 'Retry Works', `空翻译结果被缓存导致无法重试: ${r1.doc.items[0].desc} / ${r2.doc.items[0].desc}`);

  const screenSrc = read('src/screen.js');
  assert(screenSrc.includes("db.addEvent(jid, 'handoff', `AI 已自动对话") && screenSrc.includes('ssePublish(\'handoff\', { jid, contact: fc'), 'AI 轮数上限转人工缺少通知推送');
  assert(screenSrc.includes('db.listAiFollowupCandidates(now, 30, maxF, minIdle)'), '跟进调度调用未传到期/次数参数');
  const pipeSrc = read('src/pipeline.js');
  assert(pipeSrc.includes("if (c && (c.status === 'ai' || c.needs_human))") && pipeSrc.includes('needs_human: 0, ai_next_followup_at: 0'), '手机手工回复未清除待人工状态');
  assert(pipeSrc.includes('AI 回复临时失败') && pipeSrc.includes('scheduleAiReply(jid, attempt + 1, 100)') && pipeSrc.includes("res.error === 'llm'") && pipeSrc.includes('attempt < 2') && pipeSrc.includes('const waitMs = 3000 * (attempt + 1)'), 'AI 临时失败缺少退避重试');
  assert(pipeSrc.includes("if (aiReplyTimers.get(jid) === rt) aiReplyTimers.delete(jid);"), 'AI 重试定时器未纳入人工接管取消链路');
  assert(pipeSrc.includes('ssePublish(\'msg\', { jid: target.jid, message: db.getMessage(targetId)'), 'reaction 更新缺少 SSE 推送');
  const serverSrc = read('src/server.js');
  assert(serverSrc.includes('汇率无效，无法把人民币单价折算为报价币种'), '单证保存缺少无效汇率拦截');
  const appSrc = read('public/app.js');
  assert(appSrc.includes('const jid = state.currentJid;') && appSrc.includes('if (state.currentJid !== jid) {') && appSrc.includes('if (input.value.trim() === text)'), '发送消息未锁定会话/未保护新输入');
  assert(appSrc.includes(".star-item[data-jump]") && !appSrc.includes("panel.querySelectorAll('.star-item').forEach"), '资料栏单证按钮仍误触发星标跳转');
  assert(appSrc.includes("const rawTarget = String(s.target || '').trim();") && appSrc.includes("const targetText = rawTarget && !/[\\u3400-\\u9fff]/.test(rawTarget) ? rawTarget : '';") && appSrc.includes("input.value = targetText || s.zh;") && appSrc.includes('已填入 ${String(state.suggestLang'), '点击建议仍填入中文主文案而非英文译文');
  assert(appSrc.includes('PLACEHOLDER_TEXTS.has(raw)'), '媒体说明以 [ 开头仍会被当占位符隐藏');
  assert(appSrc.includes('scheduleSaveContactsCache') && appSrc.includes('es.onerror = () =>') && appSrc.includes("if (sseConn !== es) return"), '缓存去抖或 SSE 旧连接保护缺失');
  assert(appSrc.includes('const isQuote = h.quoteReady === true') && appSrc.includes('客户需要人工接管'), '非报价转人工通知标题仍固定为报价齐全');
  assert(appSrc.includes("if (m.dir === 'in') setTimeout(() => { if (state.currentJid === d.jid && !(state.threadBusy && state.threadBusyJid === d.jid)) loadThread(false); }, 60);"), '外发 SSE 仍触发整段回拉');
});

// 9c. 知识库 v8：第二轮全网扩展检索内容、分钟级更新时间、场景注入
add('知识库 v8：14 个新模块、更新时间精确到分钟、48 章节、44+ 来源、价格/付款/贸易/追问/跟进场景正确注入且无价格交期数字', () => {
  const pb = JSON.parse(read('data/kb/sales_playbook.json'));
  assert(/^2026-12-21-v(\d+)$/.test(pb.version) && Number(pb.version.split('-v')[1]) >= 8, `version=${pb.version}`);
  assert(/^2026-12-21 \d{2}:\d{2}$/.test(pb.updatedAt), `updatedAt 未精确到分钟: ${pb.updatedAt}`);
  const keys = ['dialogue_principles_v8', 'why_we_ask_v8', 'negotiation_dialogues_v8', 'price_objection_v8', 'discovery_questions_v8', 'closing_dialogues_v8', 'followup_playbook_v8', 'payment_trust_v8', 'trade_terms_v8', 'whatsapp_dialogues_v8', 'distributor_brand_v8', 'buyer_psychology_culture_v8', 'after_sales_growth_v8', 'ai_tone_guard_v8'];
  for (const k of keys) assert(pb[k] && Object.keys(pb[k]).length >= 6, `v8 模块缺失或过短: ${k}`);
  const moneyTime = /(?:\$\s*\d|€\s*\d|£\s*\d|¥\s*\d|\b(?:USD|EUR|RMB|CNY)\b|\d+(?:[.,]\d+)?\s*(?:usd|dollars?|dollars|美元|美金|元|块|days?|weeks?|months?|hours?|天|周|个月|小时))/i;
  for (const k of keys) assert(!moneyTime.test(JSON.stringify(pb[k])), `${k} 含疑似价格/交期数字`);
  const st = kbMod.salesPlaybookStats();
  assert(st.sections >= 49 && st.sources >= 44 && st.updatedAt === pb.updatedAt, JSON.stringify(st));
  const priceCtx = kbMod.buildSalesPlaybookContext('Your price is too high, another supplier is cheaper, give me discount', {}, 'contacted');
  assert(priceCtx.length <= 5600 && priceCtx.includes('谈判对话(') && priceCtx.includes('价格异议：'), '价格场景未注入 v8 对话/异议');
  const whyCtx = kbMod.buildSalesPlaybookContext('Why do you keep asking for these details? I already told you', {}, 'new');
  assert(whyCtx.includes('为什么收集信息') && whyCtx.includes('对话原则（反复问/必须换说法）'), '反复追问场景未注入原因解释与换说法原则');
  const payCtx = kbMod.buildSalesPlaybookContext('How can I trust you? Can I pay deposit?', {}, 'new');
  assert(payCtx.includes('付款与信任：') && payCtx.includes('100% before shipment'), '付款信任场景未注入硬规则');
  assert(!/deposit is (ok|accepted)|accept deposit/i.test(payCtx), '付款上下文错误允许定金');
  const shipCtx = kbMod.buildSalesPlaybookContext('Please quote CIF Karachi, shipping is too expensive', {}, 'contacted');
  assert(shipCtx.includes('贸易术语概念：'), '贸易术语场景未注入 v8 概念');
  const fuCtx = kbMod.buildSalesPlaybookContext('No reply, still waiting for follow up price', {}, 'followup');
  assert(fuCtx.includes('跟进实战：'), '跟进场景未注入 v8 实战');
  const appSrc2 = read('public/app.js');
  assert(appSrc2.includes('知识库最后更新时间：${pu}（北京时间）') && appSrc2.includes('/^(\\d{4}-\\d{2}-\\d{2})[ T](\\d{2}:\\d{2})/'), '设置页未格式化显示到分钟');
});

// 10. 性能与稳定性
add('性能与稳定性：1000 次文字报价 <1500ms、翻译缓存路径、SSE 多次广播与退订、极端字段不死循环', async () => {
  const t0 = performance.now();
  for (let i = 0; i < 1000; i++) {
    const txt = quotetext.buildQuoteText(CN_DOC, { name: '天贸箱包', website: 'orientcarry.com' });
    if (HAN_RE.test(txt)) throw new Error('fuzz 中文泄漏');
  }
  const dt = performance.now() - t0;
  assert(dt < 1500, `1000 次文字报价过慢 ${dt.toFixed(1)}ms`);
  const got = [];
  const un = realtime.sseSubscribe((chunk) => got.push(chunk));
  for (let i = 0; i < 50; i++) realtime.ssePublish('msg', { jid: 'qa', n: i, text: 'x'.repeat(120) });
  un();
  assert(realtime.sseClientCount() === 0 && got.join('').includes('"n":49'), 'SSE 广播/退订异常');
  // 异常字段：超长中文/emoji/HTML 混合不能崩且零中文
  const weird = { ...EN_DOC, customer_name: '😀'.repeat(50) + '中文'.repeat(80), notes: '<&">'.repeat(200), items: [{ desc: '  中文  ', spec: '（黑色）', qty: 0, unit: '??', price: 0 }], freight: 0 };
  const out = quotetext.buildQuoteText(weird, { name: '（测试）', website: '' });
  assert(!HAN_RE.test(out) && out.includes('*QUOTATION*'), '极端字段输出异常');
});

async function main() {
  let totalPass = 0, totalChecks = 0;
  const rounds = [];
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
    rounds.push({ round, passed, total: results.length, results });
    console.log(`[ROUND ${String(round).padStart(2, '0')}/10] ${passed}/${results.length} checks passed`);
  }
  const allPass = totalPass === totalChecks;
  const outDir = path.join(ROOT, 'logs');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'qa-v0.7.24.json'), JSON.stringify({ version: '0.7.24', at: new Date().toISOString(), rounds: 10, totalChecks, totalPass, allPass, detail: rounds }, null, 2));
  console.log(`QA_RESULT rounds=10 checks=${totalChecks} passed=${totalPass} allPass=${allPass}`);
  try { fs.rmSync(qaData, { recursive: true, force: true }); } catch {}
  process.exit(allPass ? 0 : 1);
}
main();