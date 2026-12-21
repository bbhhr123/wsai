// v0.7.32 QA：沉默跟进严格按设置间隔/次数执行 + 单客永久上限 + 全局/单客开关 + 约定暂停 + 首次要目录先咨询/点名品类针对推荐 + 裸型号/身份守卫
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa732-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.LLM_API_KEY = 'qa732-key-00000000000000000000000000';
process.env.WSAI_INDUSTRY = 'bags';
const pbFile = path.join(tmp, 'sales_playbook.json');
const indFile = path.join(tmp, 'bags.json');
fs.copyFileSync(path.join(ROOT, 'data/kb/sales_playbook.json'), pbFile);
fs.copyFileSync(path.join(ROOT, 'data/kb/industry/bags.json'), indFile);
process.env.WSAI_PLAYBOOK_FILE = pbFile;
process.env.WSAI_INDUSTRY_FILE = indFile;
// 注入 QA 合成复盘规则，验证“全部复盘规则注入”不是旧的最新 6+4 条截断
try {
  const pbObj = JSON.parse(fs.readFileSync(pbFile, 'utf8'));
  const indObj = JSON.parse(fs.readFileSync(indFile, 'utf8'));
  pbObj.review_rules = Array.from({ length: 8 }, (_, i) => ({ rule: `QA通用复盘规则${i + 1}：客户约定未来再聊时绝不自动跟进`, scope: 'general', ts: `2026-12-21 0${i}:00` }));
  indObj.review_rules = Array.from({ length: 5 }, (_, i) => ({ rule: `QA箱包复盘规则${i + 1}：推荐具体款必须附真实产品卡片或链接`, scope: 'bags', ts: `2026-12-21 0${i}:00` }));
  fs.writeFileSync(pbFile, JSON.stringify(pbObj, null, 2));
  fs.writeFileSync(indFile, JSON.stringify(indObj, null, 2));
} catch {}
const ORIGINAL_FETCH = globalThis.fetch.bind(globalThis);

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, ...(detail ? { detail: String(detail) } : {}) }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? ' :: ' + detail : '')); };
const MIN = 60000;

// 1) 静态检查：版本/静态资源/开关/新字段/旧频繁策略已移除
try {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  const html = read('public/index.html');
  const app = read('public/app.js');
  const screenSrc = read('src/screen.js');
  const pipe = read('src/pipeline.js');
  const srv = read('src/server.js');
  const dbSrc = read('src/db.js');
  const jsFiles = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => 'src/' + f);
  jsFiles.push('public/app.js', 'scripts/push-dual.mjs', 'scripts/review-chats.mjs');
  const bad = [];
  for (const f of jsFiles) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    if (r.status !== 0) bad.push(f + ':' + (r.stderr || r.stdout).slice(0, 160));
  }
  const versionOk = /^0\.7\.(?:3[2-9]|[4-9]\d)$/.test(pkg.version) && lock.version === pkg.version && lock.packages?.['']?.version === pkg.version;
  const conds = {
    version: versionOk,
    assets: html.includes('/app.js?v=42') && html.includes('/style.css?v=42'),
    followBtn: html.includes('id="btnFollowToggle"') && html.includes('整体沉默跟进开关') && html.includes('id="setFollowEnabled"') && html.includes('id="setFollowAfter" type="number" min="15"') && html.includes('id="setFollowMax"'),
    appApi: app.includes('/followup`') && app.includes('followupInfoText'),
    serverRoute: srv.includes("app.post('/api/contacts/:jid/followup'"),
    canShare: screenSrc.includes('const canShare = qualified || repeated || budgetReady || categoryReady || (asked && productKnown)') && screenSrc.includes('const consult = asked && !productKnown && !repeated && !qualified && !budgetReady'),
    screenFields: screenSrc.includes('ai_followup_done') && screenSrc.includes('ai_followup_on') && screenSrc.includes('effectiveMinIdleMs(settings)'),
    roman: screenSrc.includes('ROMAN_INFO_ASK_RE') && screenSrc.includes('explicitInfoAsk') && screenSrc.includes('fixIdentityInReplies') && screenSrc.includes('ensureProductModelHasLink') && screenSrc.includes('wait_for_customer') && screenSrc.includes('followup_exhausted'),
    dbFields: dbSrc.includes("['ai_followup_on', 'INTEGER DEFAULT 1']") && dbSrc.includes("['ai_followup_done', 'INTEGER DEFAULT 0']") && dbSrc.includes('COALESCE(ai_followup_on, 1) = 1') && dbSrc.includes('COALESCE(ai_followup_done, 0) = 0'),
    noReset: !pipe.includes('ai_followups: 0') && !pipe.includes('ai_followups:0') && !srv.includes('patch.ai_followups = 0'),
    noHiddenDaily: !screenSrc.includes('ROLLING_DAY_MS') && !screenSrc.includes('MAX_PER_DAY') && !screenSrc.includes('daily_followup_cap'),
  };
  const failed = Object.entries(conds).filter(([, v]) => !v).map(([k]) => k);
  const ok = bad.length === 0 && failed.length === 0;
  check('静态检查：版本0.7.32/资源v41/开关UI/字段/旧隐藏每日上限已移除', ok, `bad=${bad.join('; ')} failed=${failed.join(',')}`);
} catch (e) { check('静态检查', false, e.message); }

// 2) 纯函数守卫：约定暂停、拒聊、罗马乌尔都/中文、设置时间夹取、人工接管保留约定
try {
  const f = await import(modUrl('src/followup.js'));
  const r1 = f.analyzeFollowupIntent(['I will visit the website and tomorrow will reply you']);
  assert(r1.hold && r1.appointment && r1.reason === 'future_appointment', 'C0103 约定未识别: ' + JSON.stringify(r1));
  assert(f.detectAppointmentHold('I will let you know tomorrow'), 'let you know');
  assert(f.detectAppointmentHold('let me check and get back to you'), 'let me check');
  assert(f.detectAppointmentHold('kal dekhe hain phir baat karenge'), 'roman urdu kal');
  assert(f.detectAppointmentHold('明天看完目录再回复你'), '中文约定');
  assert(!f.detectAppointmentHold('Noted with thanks dear'), '普通感谢误判');
  assert(!f.detectAppointmentHold('Tomorrow delivery?'), '问交期误判为约定');
  const r2 = f.analyzeFollowupIntent(['No, not interested please stop messaging']);
  assert(r2.hold && r2.stop && r2.reason === 'customer_stop', '拒聊未识别: ' + JSON.stringify(r2));
  const held = f.humanTakeoverHoldPatch({ ai_followup_hold: 1, ai_followup_hold_reason: 'future_appointment', ai_followup_hold_ts: 111 }, 999);
  assert(held.ai_followup_hold === 1 && held.ai_followup_hold_reason === 'future_appointment' && held.ai_followup_hold_ts === 111, '人工接管覆盖约定: ' + JSON.stringify(held));
  const human = f.humanTakeoverHoldPatch({ ai_followup_hold: 0, ai_followup_hold_reason: '' }, 999);
  assert(human.ai_followup_hold === 1 && human.ai_followup_hold_reason === 'human_takeover' && human.ai_followup_hold_ts === 999, '人工接管未写 hold');
  assert(f.effectiveMinIdleMs({ ai_followup_after_min: '60' }) === 60 * MIN, '设置60分钟未严格生效');
  assert(f.effectiveMinIdleMs({ ai_followup_after_min: '180' }) === 180 * MIN, '设置180分钟');
  assert(f.effectiveMinIdleMs({ ai_followup_after_min: '0' }) === 180 * MIN, '设置0回退默认180');
  assert(f.effectiveMinIdleMs({ ai_followup_after_min: '5' }) === 15 * MIN, '设置低于下限夹取15');
  assert(f.effectiveMinIdleMs({ ai_followup_after_min: '99999' }) === 1440 * MIN, '设置超上限夹取1440');
  check('纯函数：C0103/多语言约定/拒聊/人工接管保留约定/设置时间严格夹取', true);
} catch (e) { check('纯函数守卫', false, e.message); }

const db = await import(modUrl('src/db.js'));
const screen = await import(modUrl('src/screen.js'));
const kbMod = await import(modUrl('src/kb.js'));

// 3) 首次泛泛要目录/图片先咨询需求（不自动发链接）；点名品类或二次坚持才允许链接；旧裸型号/身份守卫
try {
  const p1 = screen.buildSalesPolicy([{ dir: 'in', text: 'Pars ke pic' }], {}, [], 'Pars ke pic');
  assert(p1.asked && p1.consult && !p1.canShare && !p1.autoLink, '首次泛泛要图应先问需求: ' + JSON.stringify(p1));
  const p2 = screen.buildSalesPolicy([{ dir: 'in', text: 'Please send me your catalog' }], {}, [], 'Please send me your catalog');
  assert(p2.asked && p2.consult && !p2.canShare && !p2.autoLink, '首次 catalog 应先问需求: ' + JSON.stringify(p2));
  assert(p2.canImages === false, '泛泛要 catalog 不应直接发随机产品图');
  const links = { base: 'orientcarry.com', catalog: 'https://orientcarry.com/en/c/all', categories: 'https://orientcarry.com/en/c', custom: 'https://orientcarry.com/en/custom', quote: 'https://orientcarry.com/en/quote', category: (c) => `https://orientcarry.com/en/c/${c}` };
  const out = screen.enforceLinkAndPromise([{ t: 'Sure, here you go:', zh: '好的，给你：' }], { policy: p2, quote: {}, links, matched: [], lang: 'en' });
  assert(out.length === 1 && !/https?:\/\//.test(out[0].t) && /kind of bags|pieces|quantity/i.test(out[0].t), '泛泛要目录应先问需求而不是补链接: ' + JSON.stringify(out));
  const pNamed = screen.buildSalesPolicy([{ dir: 'in', text: 'Please send ladies bags catalog' }], { product: 'ladies bags' }, [], 'Please send ladies bags catalog');
  pNamed.categorySlug = 'womens-bags';
  assert(pNamed.asked && pNamed.canShare && pNamed.autoLink && !pNamed.consult, '点名品类后应允许针对性链接: ' + JSON.stringify(pNamed));
  const outNamed = screen.enforceLinkAndPromise([{ t: 'Sure, how many pieces do you need?', zh: '' }], { policy: pNamed, quote: {}, links, matched: [], lang: 'en' });
  assert(outNamed.some((r) => /\/en\/c\/womens-bags/.test(r.t)) && !outNamed.some((r) => /\/en\/c\/all/.test(r.t)), '点名品类应只补对应分类链接: ' + JSON.stringify(outNamed));
  const pRepeat = screen.buildSalesPolicy([{ dir: 'in', text: 'Please send me your catalog' }, { dir: 'in', text: 'Send catalog again' }], {}, [], 'Send catalog again');
  assert(pRepeat.repeated && pRepeat.canShare && pRepeat.autoLink && !pRepeat.consult, '二次坚持要目录应允许给链接: ' + JSON.stringify(pRepeat));
  const fixed = screen.fixIdentityInReplies([{ t: "Hi, I'm Sarah from Orient Carry. This is Gao speaking.", zh: "我是Sarah" }], { agent_name: '高', agent_name_en: 'Gao' });
  assert(!/Sarah/.test(fixed[0].t) && /I'm Gao/.test(fixed[0].t) && /This is Gao/.test(fixed[0].t), '身份守卫失败: ' + JSON.stringify(fixed));
  const matched = [{ title: 'Practical Handbag in PU Leather', sku: 'SS-W7808', url: 'https://orientcarry.com/en/p/ss-w7808-handbag', img: 'https://orientcarry.com/media/x.jpg', category: 'handbags' }];
  const bare = screen.ensureProductModelHasLink([{ t: 'SS-W7808', zh: 'SS-W7808' }], { matched, links, cardsToSend: [], lang: 'en' });
  assert(bare[0].t.includes('https://orientcarry.com/en/p/ss-w7808-handbag'), '裸型号未补产品链接: ' + JSON.stringify(bare));
  const bareTitle = screen.ensureProductModelHasLink([{ t: 'Practical Handbag in PU Leather', zh: '' }], { matched, links, cardsToSend: [], lang: 'en' });
  assert(bareTitle[0].t.includes('https://orientcarry.com/en/p/ss-w7808-handbag'), '纯产品名未补产品链接: ' + JSON.stringify(bareTitle));
  const withCard = screen.ensureProductModelHasLink([{ t: 'SS-W7808', zh: 'SS-W7808' }], { matched, links, cardsToSend: [matched[0]], lang: 'en' });
  assert(withCard[0].t === 'SS-W7808', '已有对应产品卡片仍重复加链接: ' + JSON.stringify(withCard));
  check('销售纪律：首次目录先咨询/点名品类只给分类链接/二次坚持给链接、空承诺改问需求、身份守卫、裸型号补链', true);
} catch (e) { check('销售纪律与身份/裸型号守卫', false, e.message); }

// 4) 全量复盘规则注入：所有通用/行业规则都在上下文中（不再只取最新 6+4 条）
try {
  const pb = JSON.parse(read('data/kb/sales_playbook.json'));
  const ind = JSON.parse(read('data/kb/industry/bags.json'));
  const pbQa = JSON.parse(fs.readFileSync(pbFile, 'utf8'));
  const indQa = JSON.parse(fs.readFileSync(indFile, 'utf8'));
  const ctx = kbMod.buildSalesPlaybookContext('catalog followup price MOQ', {}, 'new');
  const generalRules = (pbQa.review_rules || []).map((x) => String(typeof x === 'string' ? x : x.rule || '').slice(0, 20)).filter(Boolean);
  const industryRules = (indQa.review_rules || []).map((x) => String(typeof x === 'string' ? x : x.rule || '').slice(0, 20)).filter(Boolean);
  assert(generalRules.length === 8 && industryRules.length === 5, 'QA规则夹具未写入');
  assert(generalRules.every((r) => ctx.includes(r)), `通用规则未全部注入(${generalRules.length})，ctx=${ctx.length}`);
  assert(industryRules.every((r) => ctx.includes(r)), `行业规则未全部注入(${industryRules.length})`);
  check(`知识库注入：全部复盘规则可见（通用${generalRules.length}/行业${industryRules.length}，上下文${ctx.length}字）`, true);
} catch (e) { check('全量复盘规则注入', false, e.message); }

// 5) DB 候选过滤 + 合并保留 + 默认设置
try {
  db.setSetting('ai_global', '1');
  db.setSetting('ai_followup_enabled', '1');
  db.setSetting('ai_followup_after_min', '60');
  db.setSetting('ai_max_followups', '2');
  const now = Date.now();
  const old = now - 61 * MIN;
  const jid = '923000000101@s.whatsapp.net';
  db.touchContact(jid, 'QA Candidate', '');
  db.updateContact(jid, { status: 'ai', last_ts: old, ai_followup_on: 1, ai_followup_done: 0, ai_followup_hold: 0, ai_followups: 0, ai_next_followup_at: 0 });
  let rows = db.listAiFollowupCandidates(now, 30, 2, 60 * MIN);
  assert(rows.some((r) => r.jid === jid), '到期候选未包含: ' + JSON.stringify(rows));
  db.updateContact(jid, { ai_followup_on: 0 });
  rows = db.listAiFollowupCandidates(now, 30, 2, 60 * MIN);
  assert(!rows.some((r) => r.jid === jid), '单客关闭仍被选中');
  db.updateContact(jid, { ai_followup_on: 1, ai_followup_done: 1 });
  rows = db.listAiFollowupCandidates(now, 30, 2, 60 * MIN);
  assert(!rows.some((r) => r.jid === jid), '已达上限仍被选中');
  db.updateContact(jid, { ai_followup_done: 0, ai_followup_hold: 1 });
  rows = db.listAiFollowupCandidates(now, 30, 2, 60 * MIN);
  assert(!rows.some((r) => r.jid === jid), 'hold 仍被选中');
  db.updateContact(jid, { ai_followup_hold: 0, status: 'human' });
  rows = db.listAiFollowupCandidates(now, 30, 2, 60 * MIN);
  assert(!rows.some((r) => r.jid === jid), '非 AI 接待仍被选中');
  db.updateContact(jid, { status: 'ai', last_ts: now - 30 * MIN });
  rows = db.listAiFollowupCandidates(now, 30, 2, 60 * MIN);
  assert(!rows.some((r) => r.jid === jid), '未到设置时间仍被选中');
  // 合并 LID/手机号：hold/on/done 保留
  const from = '111222333@s.whatsapp.net', to = '111222334@s.whatsapp.net';
  db.touchContact(from, 'A', ''); db.updateContact(from, { ai_followup_hold: 1, ai_followup_hold_reason: 'future_appointment', ai_followup_hold_ts: 123, ai_followup_done: 1, ai_followups: 2, ai_followup_on: 0 });
  db.touchContact(to, 'B', ''); db.updateContact(to, { status: 'ai' });
  assert(db.mergeContactJid(from, to), 'merge failed');
  const merged = db.getContact(to);
  assert(Number(merged.ai_followup_hold) === 1 && merged.ai_followup_hold_reason === 'future_appointment' && Number(merged.ai_followup_done) === 1 && Number(merged.ai_followup_on) === 0 && Number(merged.ai_followups) === 2, '合并丢失 guard 字段: ' + JSON.stringify(merged));
  // 升级前已用满次数但 done 未写的客户：统一补写永久停止标记
  const exJid = '923000000199@s.whatsapp.net';
  db.touchContact(exJid, 'QA Exhausted Legacy', '');
  db.updateContact(exJid, { status: 'ai', ai_followups: 5, ai_followup_done: 0, ai_followup_on: 1, ai_next_followup_at: 123 });
  const marked = db.markFollowupsExhausted(3);
  assert(marked >= 1, '未补写已达上限客户');
  const exC = db.getContact(exJid);
  assert(Number(exC.ai_followup_done) === 1 && Number(exC.ai_next_followup_at) === 0, '旧客户达上限未永久停止: ' + JSON.stringify(exC));
  // 旧库异常设置值：读取时夹取到合法范围，引擎/界面一致
  db.setSetting('ai_followup_after_min', '99999'); db.setSetting('ai_max_followups', '99');
  const sClamp = db.allSettings();
  assert(sClamp.ai_followup_after_min === '1440' && sClamp.ai_max_followups === '10', '设置读取未夹取: ' + JSON.stringify({ a: sClamp.ai_followup_after_min, m: sClamp.ai_max_followups }));
  db.setSetting('ai_followup_after_min', '60'); db.setSetting('ai_max_followups', '2');
  check('DB：候选过滤（单客开关/上限/hold/非AI接待/沉默时间）与合并保留字段、旧达上限补标、设置夹取', true);
} catch (e) { check('DB 候选过滤与合并', false, e.message); }

// 6) aiFollowup 全流程（mock LLM）：严格沉默时间、计数累计、达上限永久停止、单客关闭、约定暂停、wait_for_customer
try {
  let fetchCount = 0;
  let nextReply = '';
  const realFetch = ORIGINAL_FETCH;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('/chat/completions')) return realFetch(url, init);
    fetchCount += 1;
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: nextReply } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const sent = [];
  const fakeSend = async (j, t) => { sent.push({ j, t }); return `qa-fu-${sent.length}`; };
  screen.setSendFn(fakeSend);
  const oldTs = Date.now() - 61 * MIN;
  const mkContact = (n, extra = {}) => {
    const jid = `9230000002${n}@s.whatsapp.net`;
    db.db.prepare('DELETE FROM messages WHERE jid = ?').run(jid);
    db.touchContact(jid, `QA Followup ${n}`, '');
    db.updateContact(jid, { status: 'ai', ai_followup_on: 1, ai_followup_done: 0, ai_followup_hold: 0, ai_followup_hold_reason: '', ai_followups: 0, ai_next_followup_at: 0, lang: 'en', ...extra });
    return jid;
  };
  const addOut = (jid, id, ts) => db.addMessage({ id, jid, dir: 'out', sender: 'ai', type: 'text', text: 'Thanks, let me know.', translated: '谢谢，请告诉我。', ts, wa_ts: ts, ack: 1, ack_ts: ts, meta: '{"ai":1}' });
  const replyJson = JSON.stringify({ replies: [{ t: 'Just checking if you had a chance to look at the styles?', zh: '想确认下您是否看了款式？' }], lang: 'en', action: 'continue', summary: '跟进', profile: { stage: 'contacted', note: '跟进', deal_value: 0, tags: [] }, next_followup_minutes: 0, wait_for_customer: false });

  // 6.1 未到设置时间（60分钟）：直接跳过且不调模型
  let jid = mkContact('01', { last_ts: Date.now() - 30 * MIN });
  addOut(jid, 'fu-too-soon', Date.now() - 30 * MIN);
  db.updateContact(jid, { last_ts: Date.now() - 30 * MIN });
  let r = await screen.aiFollowup(jid);
  assert(r.skipped === 'too_soon' && fetchCount === 0 && sent.length === 0, '未到时间仍调用模型/发送: ' + JSON.stringify(r));
  // 6.2 单客开关关闭：不调模型、不发送
  jid = mkContact('02', { ai_followup_on: 0, last_ts: oldTs });
  addOut(jid, 'fu-off', oldTs);
  r = await screen.aiFollowup(jid);
  assert(r.skipped === 'followup_off' && fetchCount === 0, '单客关闭仍执行: ' + JSON.stringify(r));
  // 6.3 约定“明天回复”：不调模型、写 hold、不排期
  jid = mkContact('03', { last_ts: oldTs, ai_followup_hold: 0 });
  db.addMessage({ id: 'fu-in-appt', jid, dir: 'in', sender: 'customer', type: 'text', text: 'I will visit the website and tomorrow will reply you', translated: '我明天看完网站回复你', ts: oldTs - 1000, wa_ts: oldTs - 1000, meta: '' });
  addOut(jid, 'fu-out-appt', oldTs);
  db.updateContact(jid, { last_ts: oldTs });
  r = await screen.aiFollowup(jid);
  let c = db.getContact(jid);
  assert(r.skipped === 'followup_hold' && fetchCount === 0 && Number(c.ai_followup_hold) === 1 && c.ai_followup_hold_reason === 'future_appointment' && Number(c.ai_next_followup_at) === 0, '约定暂停失败: ' + JSON.stringify({ r, hold: c.ai_followup_hold, reason: c.ai_followup_hold_reason }));
  // 6.4 第一次跟进：按设置60分钟排下一次，count=1 done=0
  jid = mkContact('04', { last_ts: oldTs, ai_followup_hold: 0 });
  db.addMessage({ id: 'fu-in-1', jid, dir: 'in', sender: 'customer', type: 'text', text: 'Please send catalog', translated: '请发目录', ts: oldTs - 2000, wa_ts: oldTs - 2000, meta: '' });
  addOut(jid, 'fu-out-1', oldTs);
  db.updateContact(jid, { last_ts: oldTs });
  nextReply = replyJson;
  r = await screen.aiFollowup(jid);
  c = db.getContact(jid);
  assert(r.ok && r.followups === 1 && Number(c.ai_followups) === 1 && Number(c.ai_followup_done) === 0, '首次跟进状态异常: ' + JSON.stringify({ r, c: { f: c.ai_followups, d: c.ai_followup_done } }));
  assert(c.ai_next_followup_at >= Date.now() + 59 * MIN && c.ai_next_followup_at <= Date.now() + 61 * MIN, '下次跟进未按设置60分钟排期: ' + c.ai_next_followup_at);
  assert(sent.length === 1 && fetchCount === 1, '首次跟进发送次数异常');
  // 6.5 模拟60分钟后第二次跟进：达到 max=2 → done=1、next=0、永久停止
  const oldTs2 = Date.now() - 61 * MIN;
  db.db.prepare("UPDATE messages SET ts = ?, wa_ts = ? WHERE jid = ? AND dir = 'out'").run(oldTs2, oldTs2, jid);
  db.db.prepare("UPDATE messages SET ts = ?, wa_ts = ? WHERE jid = ? AND dir = 'in'").run(oldTs2 - 2000, oldTs2 - 2000, jid);
  db.updateContact(jid, { last_ts: oldTs2, ai_next_followup_at: Date.now() - 1000 });
  r = await screen.aiFollowup(jid);
  c = db.getContact(jid);
  assert(r.ok && r.followups === 2 && Number(c.ai_followups) === 2 && Number(c.ai_followup_done) === 1 && Number(c.ai_next_followup_at) === 0, '达到上限未永久停止: ' + JSON.stringify({ r, c: { f: c.ai_followups, d: c.ai_followup_done, n: c.ai_next_followup_at } }));
  const fcBefore = fetchCount;
  r = await screen.aiFollowup(jid);
  assert(r.skipped === 'followup_exhausted' && fetchCount === fcBefore, '已达上限仍调用模型: ' + JSON.stringify(r));
  // 6.6 wait_for_customer=true（模型识别约定）→ 不发送、不排期、写 hold
  const jid2 = '923000000103@s.whatsapp.net';
  db.db.prepare('DELETE FROM messages WHERE jid = ?').run(jid2);
  db.touchContact(jid2, 'QA Wait', '');
  db.updateContact(jid2, { status: 'ai', ai_followup_on: 1, ai_followup_done: 0, ai_followup_hold: 0, ai_followups: 0, ai_next_followup_at: 0, lang: 'en', last_ts: oldTs });
  db.addMessage({ id: 'fu2-in', jid: jid2, dir: 'in', sender: 'customer', type: 'text', text: 'ok', translated: '好', ts: oldTs - 1000, wa_ts: oldTs - 1000, meta: '' });
  db.addMessage({ id: 'fu2-out', jid: jid2, dir: 'out', sender: 'ai', type: 'text', text: 'Sure', translated: '好的', ts: oldTs, wa_ts: oldTs, ack: 1, ack_ts: oldTs, meta: '{"ai":1}' });
  db.updateContact(jid2, { last_ts: oldTs });
  nextReply = JSON.stringify({ replies: [{ t: 'Sorry to bother you.', zh: '抱歉打扰' }], lang: 'en', action: 'continue', summary: '等待', profile: { stage: 'contacted', note: '等待', deal_value: 0, tags: [] }, next_followup_minutes: 0, wait_for_customer: true });
  const sentBefore = sent.length;
  r = await screen.aiFollowup(jid2);
  c = db.getContact(jid2);
  assert(r.skipped === 'followup_hold' && sent.length === sentBefore && Number(c.ai_followup_hold) === 1 && Number(c.ai_next_followup_at) === 0, 'wait_for_customer 未阻止发送: ' + JSON.stringify({ r, h: c.ai_followup_hold }));
  check('aiFollowup：严格按设置时间/次数、达上限永久停止、单客关闭、约定/模型暂停、不超发', true);
} catch (e) { check('aiFollowup 全流程', false, e.message); }

// 7) runAiFollowups 调度：设置上限=1，只发一次，之后 done=1 永久不再选；全局开关关闭不执行
try {
  let fetchCount = 0;
  let nextReply = '';
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('/chat/completions')) return ORIGINAL_FETCH(url, init);
    fetchCount += 1;
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: nextReply } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const sent = [];
  screen.setSendFn(async (j, t) => { sent.push({ j, t }); return `qa-run-${sent.length}`; });
  const jid = '923000000104@s.whatsapp.net';
  const oldTs = Date.now() - 61 * MIN;
  db.db.prepare("UPDATE contacts SET status = 'closed' WHERE jid != ?").run(jid);
  db.db.prepare('DELETE FROM messages WHERE jid = ?').run(jid);
  db.touchContact(jid, 'QA Runner', '');
  db.updateContact(jid, { status: 'ai', lang: 'en', ai_followup_on: 1, ai_followup_done: 0, ai_followup_hold: 0, ai_followups: 0, ai_next_followup_at: 0, last_ts: oldTs });
  db.addMessage({ id: 'run-in', jid, dir: 'in', sender: 'customer', type: 'text', text: 'Hi', translated: '你好', ts: oldTs - 1000, wa_ts: oldTs - 1000, meta: '' });
  db.addMessage({ id: 'run-out', jid, dir: 'out', sender: 'ai', type: 'text', text: 'Hello', translated: '你好', ts: oldTs, wa_ts: oldTs, ack: 1, ack_ts: oldTs, meta: '{"ai":1}' });
  db.setSetting('ai_max_followups', '1');
  db.setSetting('ai_followup_enabled', '1');
  nextReply = JSON.stringify({ replies: [{ t: 'Would you like me to recommend a few styles?', zh: '需要我推荐几款吗？' }], lang: 'en', action: 'continue', summary: '跟进', profile: { stage: 'contacted', note: '跟进', deal_value: 0, tags: [] }, next_followup_minutes: 0, wait_for_customer: false });
  let r = await screen.runAiFollowups();
  let c = db.getContact(jid);
  assert(r.done === 1 && Number(c.ai_followups) === 1 && Number(c.ai_followup_done) === 1 && Number(c.ai_next_followup_at) === 0, '调度首轮异常: ' + JSON.stringify({ r, c: { f: c.ai_followups, d: c.ai_followup_done, n: c.ai_next_followup_at } }));
  db.updateContact(jid, { last_ts: oldTs, ai_next_followup_at: 0 });
  r = await screen.runAiFollowups();
  assert(r.done === 0, '达上限后调度仍执行: ' + JSON.stringify(r));
  db.setSetting('ai_followup_enabled', '0');
  const jid3 = '923000000105@s.whatsapp.net';
  db.db.prepare('DELETE FROM messages WHERE jid = ?').run(jid3);
  db.touchContact(jid3, 'QA GlobalOff', '');
  db.updateContact(jid3, { status: 'ai', lang: 'en', ai_followup_on: 1, ai_followup_done: 0, ai_followup_hold: 0, ai_followups: 0, ai_next_followup_at: 0, last_ts: oldTs });
  db.addMessage({ id: 'run3-in', jid: jid3, dir: 'in', sender: 'customer', type: 'text', text: 'Hi', translated: '你好', ts: oldTs - 1000, wa_ts: oldTs - 1000, meta: '' });
  db.addMessage({ id: 'run3-out', jid: jid3, dir: 'out', sender: 'ai', type: 'text', text: 'Hello', translated: '你好', ts: oldTs, wa_ts: oldTs, ack: 1, ack_ts: oldTs, meta: '{"ai":1}' });
  r = await screen.runAiFollowups();
  assert(r.skipped === 'off', '全局关闭仍执行: ' + JSON.stringify(r));
  db.setSetting('ai_followup_enabled', '1');
  check('runAiFollowups：严格上限一次后永久停止、全局开关关闭不执行', true);
} catch (e) { check('runAiFollowups 调度', false, e.message); }

// 8) aiRespond：按设置间隔排下一次、计数达到上限标记 done、客户约定不排期、裸型号/身份兜底
try {
  let nextReply = '';
  const realFetch = ORIGINAL_FETCH;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('/chat/completions')) return realFetch(url, init);
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: nextReply } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const sent = [];
  const fakeSend = async (j, t) => { sent.push({ j, t }); return `qa-resp-${sent.length}`; };
  const jid = '923000000106@s.whatsapp.net';
  db.db.prepare('DELETE FROM messages WHERE jid = ?').run(jid);
  db.touchContact(jid, 'QA Respond', '');
  db.updateContact(jid, { status: 'ai', lang: 'en', ai_followup_on: 1, ai_followup_done: 0, ai_followup_hold: 0, ai_followups: 0, ai_next_followup_at: 0 });
  db.setSetting('agent_name', '高');
  db.setSetting('agent_name_en', 'Gao');
  db.addMessage({ id: 'resp-in', jid, dir: 'in', sender: 'customer', type: 'text', text: 'Please send me your catalog', translated: '请发目录', ts: Date.now(), wa_ts: Date.now(), meta: '' });
  nextReply = JSON.stringify({ replies: [{ t: "Sure, here it is. I'm Sarah from Orient Carry.", zh: '好的，给你。' }], lang: 'en', slots: { product: '', qty_num: 0 }, action: 'continue', summary: '客户要目录', profile: { stage: 'contacted', note: '要目录', deal_value: 0, tags: [] }, next_followup_minutes: 0, wait_for_customer: false });
  db.setSetting('ai_after_test', '1');
  db.setSetting('ai_followup_after_min', '60');
  db.setSetting('ai_max_followups', '2');
  let r = await screen.aiRespond(jid, fakeSend);
  let c = db.getContact(jid);
  assert(r && r.status === 'ai' && Array.isArray(r.replies) && Number(c.ai_followups) === 0 && Number(c.ai_followup_done) === 0, '正常回复不应改累计计数/done: ' + JSON.stringify({ r, f: c.ai_followups, d: c.ai_followup_done }));
  assert(c.ai_next_followup_at >= Date.now() + 59 * MIN && c.ai_next_followup_at <= Date.now() + 61 * MIN, '回复后未按设置60分钟排下一次: ' + c.ai_next_followup_at);
  assert(sent.length >= 1 && !/Sarah/.test(sent.map((x) => x.t).join('\n')), '身份未替换: ' + JSON.stringify(sent));
  const sentTxt = sent.map((x) => x.t).join('\n');
  assert(!/https:\/\/orientcarry\.com\//.test(sentTxt) && /kind of bags|pieces|quantity/i.test(sentTxt), '首次泛泛要目录应先问需求、不能直接发链接: ' + JSON.stringify(sent));
  // 约定未来再聊：aiRespond 不排期 + hold
  const jid2 = '923000000107@s.whatsapp.net';
  db.db.prepare('DELETE FROM messages WHERE jid = ?').run(jid2);
  db.touchContact(jid2, 'QA Appt', '');
  db.updateContact(jid2, { status: 'ai', lang: 'en', ai_followup_on: 1, ai_followup_done: 0, ai_followup_hold: 0, ai_followups: 0, ai_next_followup_at: 0 });
  db.addMessage({ id: 'appt-in', jid: jid2, dir: 'in', sender: 'customer', type: 'text', text: 'I will visit the website and tomorrow will reply you', translated: '我明天看完网站回复你', ts: Date.now(), wa_ts: Date.now(), meta: '' });
  nextReply = JSON.stringify({ replies: [{ t: 'Noted with thanks, talk tomorrow.', zh: '收到，明天聊。' }], lang: 'en', slots: {}, action: 'continue', summary: '约定明天', profile: { stage: 'contacted', note: '明天回复', deal_value: 0, tags: [] }, next_followup_minutes: 0, wait_for_customer: true });
  r = await screen.aiRespond(jid2, fakeSend);
  c = db.getContact(jid2);
  assert(r && r.status === 'ai' && Number(c.ai_followup_hold) === 1 && c.ai_followup_hold_reason === 'future_appointment' && Number(c.ai_next_followup_at) === 0, 'aiRespond 约定后仍排跟进: ' + JSON.stringify({ r, h: c.ai_followup_hold, reason: c.ai_followup_hold_reason, n: c.ai_next_followup_at }));
  // 次数已达上限：回复后仍 done=1 next=0（客户来消息 AI 仍回复）
  const jid3 = '923000000108@s.whatsapp.net';
  db.db.prepare('DELETE FROM messages WHERE jid = ?').run(jid3);
  db.touchContact(jid3, 'QA Max', '');
  db.updateContact(jid3, { status: 'ai', lang: 'en', ai_followup_on: 1, ai_followup_done: 0, ai_followup_hold: 0, ai_followups: 2, ai_next_followup_at: 0 });
  db.addMessage({ id: 'max-in', jid: jid3, dir: 'in', sender: 'customer', type: 'text', text: 'Any update?', translated: '有更新吗', ts: Date.now(), wa_ts: Date.now(), meta: '' });
  nextReply = JSON.stringify({ replies: [{ t: 'Let me check and get back to you.', zh: '我确认一下再回复您。' }], lang: 'en', slots: {}, action: 'continue', summary: '客户追问', profile: { stage: 'contacted', note: '追问', deal_value: 0, tags: [] }, next_followup_minutes: 0, wait_for_customer: false });
  r = await screen.aiRespond(jid3, fakeSend);
  c = db.getContact(jid3);
  assert(r && r.status === 'ai' && Number(c.ai_followup_done) === 1 && Number(c.ai_next_followup_at) === 0 && Number(c.ai_followups) === 2, '达上限回复后未永久停止后续跟进: ' + JSON.stringify({ r, d: c.ai_followup_done, n: c.ai_next_followup_at, f: c.ai_followups }));
  check('aiRespond：回复后按设置排期/身份与目录兜底/约定不排期/达上限永久停止但正常回复', true);
} catch (e) { check('aiRespond 全流程', false, e.message); }

// 9) HTTP 接口：单客开关 POST /api/contacts/:jid/followup（达上限 400 永久拒绝重新开启）、设置保存夹取范围
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port9 = 4499;
const srv9 = spawn(process.execPath, ['src/server.js'], {
  cwd: ROOT,
  env: { ...process.env, ADMIN_PASSWORD: 'qa732-pass', WA_DISABLED: '1', PORT: String(port9) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let slog9 = ''; srv9.stdout.on('data', (x) => slog9 += x); srv9.stderr.on('data', (x) => slog9 += x);
try {
  let up = false;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${port9}/health`)).ok) { up = true; break; } } catch {} await sleep(200); }
  assert(up, 'server not up: ' + slog9.slice(0, 500));
  const base9 = `http://127.0.0.1:${port9}`;
  const lr = await fetch(base9 + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'qa732-pass' }) });
  const cookie = (lr.headers.getSetCookie?.()[0] || lr.headers.get('set-cookie') || '').split(';')[0];
  const H9 = { 'Content-Type': 'application/json', Cookie: cookie };
  const jidOk = '923000000101@s.whatsapp.net';
  let rr = await fetch(`${base9}/api/contacts/${encodeURIComponent(jidOk)}/followup`, { method: 'POST', headers: H9, body: JSON.stringify({ enabled: 0 }) });
  assert(rr.status === 200, '关闭单客跟进失败 ' + rr.status);
  rr = await fetch(`${base9}/api/contacts/${encodeURIComponent(jidOk)}/followup`, { method: 'POST', headers: H9, body: JSON.stringify({ enabled: 1 }) });
  assert(rr.status === 200, '开启单客跟进失败 ' + rr.status);
  rr = await fetch(`${base9}/api/contacts/${encodeURIComponent(jidOk)}/followup`, { method: 'POST', headers: H9, body: JSON.stringify({}) });
  assert(rr.status === 400, '缺 enabled 未 400');
  const exJid = '923000000199@s.whatsapp.net';
  rr = await fetch(`${base9}/api/contacts/${encodeURIComponent(exJid)}/followup`, { method: 'POST', headers: H9, body: JSON.stringify({ enabled: 1 }) });
  const exBody = await rr.json();
  assert(rr.status === 400 && /上限/.test(exBody.error || ''), '达上限客户重新开启未返回 400: ' + rr.status + ' ' + JSON.stringify(exBody));
  rr = await fetch(`${base9}/api/contacts/${encodeURIComponent(exJid)}/followup`, { method: 'POST', headers: H9, body: JSON.stringify({ enabled: 0 }) });
  assert(rr.status === 200, '达上限客户关闭单客开关应允许');
  rr = await fetch(base9 + '/api/settings', { method: 'POST', headers: H9, body: JSON.stringify({ ai_followup_enabled: 0, ai_followup_after_min: 5, ai_max_followups: 99 }) });
  let sj = await rr.json();
  assert(rr.status === 200 && sj.settings.ai_followup_enabled === '0' && sj.settings.ai_followup_after_min === '15' && sj.settings.ai_max_followups === '10', '设置夹取失败: ' + JSON.stringify(sj.settings && { en: sj.settings.ai_followup_enabled, a: sj.settings.ai_followup_after_min, m: sj.settings.ai_max_followups }));
  rr = await fetch(base9 + '/api/settings', { method: 'POST', headers: H9, body: JSON.stringify({ ai_followup_enabled: 1, ai_followup_after_min: 99999, ai_max_followups: 0 }) });
  sj = await rr.json();
  assert(rr.status === 200 && sj.settings.ai_followup_enabled === '1' && sj.settings.ai_followup_after_min === '1440' && sj.settings.ai_max_followups === '1', '设置下限夹取失败: ' + JSON.stringify(sj.settings && { a: sj.settings.ai_followup_after_min, m: sj.settings.ai_max_followups }));
  check('HTTP：单客开关接口开/关/缺参/达上限永久拒绝，整体开关+时间/次数保存范围夹取', true);
} catch (e) { check('HTTP 单客开关与设置接口', false, e.message); }
finally { try { srv9.kill(); } catch {} await sleep(300); }

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
const passed = results.filter((x) => x.ok).length;
const allPass = passed === results.length;
console.log(`QA_RESULT checks=${results.length} passed=${passed} allPass=${allPass}`);
try { fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true }); fs.writeFileSync(path.join(ROOT, 'logs', 'qa-v0.7.32.json'), JSON.stringify({ ts: new Date().toISOString(), passed, total: results.length, allPass, results }, null, 2)); } catch {}
process.exit(allPass ? 0 : 1);