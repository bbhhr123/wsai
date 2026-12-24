// 整改验收（本地隔离）：不连真实 WhatsApp / 模型 / 生产库。所有断言均来自 GPT 复审发现项。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = process.env.WSAI_REPLY_SOURCE_DIR || 'H:\\出海\\WSAI-销售回复库-完整交付-v1.0';
const PORT = 4498;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = path.join(os.tmpdir(), `wsai-ui-remediation-${Date.now()}`);
const OUT_JSON = process.argv[2] || '';
// 父进程同样必须隔离：任何后续动态 import replystore/db 都只允许打开这个全新临时库
if (fs.existsSync(DATA_DIR) || !path.basename(DATA_DIR).startsWith('wsai-ui-') || path.resolve(DATA_DIR) === path.resolve(ROOT, 'data')) throw new Error('隔离失败：DATA_DIR 必须是全新临时目录 wsai-ui-*：' + DATA_DIR);
Object.assign(process.env, { DATA_DIR, WSAI_REPLY_SOURCE_DIR: SOURCE, LLM_API_KEY: 'disabled', LLM_BASE_URL: 'https://offline.invalid', WSAI_UI_FIXTURE: '1', KB_BACKUP_DISABLE: '1' });
fs.mkdirSync(DATA_DIR, { recursive: true });
const results = [];
function record(id, area, desc, pass, detail = '') {
  results.push({ id, area, desc, pass: !!pass, detail: String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 900) });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} [${area}] ${desc}${pass ? '' : ' :: ' + String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 260)}`);
}
async function test(id, area, desc, fn) {
  try { const r = await fn(); record(id, area, desc, r === undefined ? true : !!r.ok, r === undefined ? '' : r.detail); return r; }
  catch (e) { record(id, area, desc, false, e.stack || e.message); return null; }
}
function must(c, m) { if (!c) throw new Error(m || 'assertion failed'); }
function mkClient() {
  let cookie = '';
  return async (method, p, body) => {
    const headers = { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) };
    const res = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };
}
let child = null, logs = '';
async function startServer() {
  child = spawn(process.execPath, ['scripts/reply-qa-server.mjs'], { cwd: ROOT, env: { ...process.env, REPLY_QA_PORT: String(PORT), REPLY_QA_DATA_DIR: DATA_DIR, REPLY_QA_KEEP: '1', WSAI_REPLY_SOURCE_DIR: SOURCE, REPLY_SIM_MODEL_DELAY_MS: '250' }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { logs += d; }); child.stderr.on('data', (d) => { logs += d; });
  for (let i = 0; i < 240; i++) { try { const r = await fetch(BASE + '/api/login'); if (r.status < 500) return; } catch {} await new Promise((r) => setTimeout(r, 150)); }
  throw new Error('server start failed: ' + logs.slice(-600));
}
async function stopServer() { if (!child) return; const c = child; child = null; await new Promise((r) => { c.once('exit', r); try { c.kill(); } catch { r(); } setTimeout(r, 3000); }); }

let sdb = null;
const openDb = () => { if (!sdb) { sdb = new Database(path.join(DATA_DIR, 'wsai.db')); sdb.pragma('busy_timeout=5000'); } return sdb; };
function addContact(jid, name = 'QA') {
  const d = openDb(); const t = Date.now();
  d.prepare('INSERT OR IGNORE INTO contacts(jid,name,status,needs_human,last_ts,created_ts,ai_followup_on,ai_followup_hold,workspace_id) VALUES(?,?,?,?,?,?,?,?,?)').run(jid, name, 'ai', 0, t, t, 1, 0, 'default');
  d.prepare('UPDATE contacts SET name=?, ai_followup_on=1, ai_followup_hold=0, ai_followup_hold_reason=NULL, needs_human=0 WHERE jid=?').run(name, jid);
}
let seq = 5000;
function addMsg(jid, dir, text, ts = null) {
  const d = openDb(); const t = ts || (Date.now() - (400 - (seq % 300)) * 1000); const id = `rm${++seq}`;
  d.prepare('INSERT OR IGNORE INTO messages(id,jid,dir,sender,type,text,ts,wa_ts) VALUES(?,?,?,?,?,?,?,?)').run(id, jid, dir, dir === 'in' ? 'customer' : 'me', 'chat', text, t, t);
  return id;
}
const admin = mkClient();
const draft = (jid, body) => admin('POST', '/api/reply-library/drafts', { customer_id: jid, channel_account_id: 'sim', ...body });
const ctx = (jid, opp = '') => admin('GET', `/api/reply-library/context/${encodeURIComponent(jid)}${opp ? `?opportunity_id=${encodeURIComponent(opp)}` : ''}`);
function contactRow(jid) { return openDb().prepare('SELECT * FROM contacts WHERE jid=?').get(jid); }
function tasksFor(jid) { return openDb().prepare('SELECT * FROM reply_tasks WHERE customer_id=? ORDER BY id').all(jid); }
function outboxFor(jid) { return openDb().prepare('SELECT * FROM reply_outbox WHERE customer_id=? ORDER BY created_at').all(jid); }

async function main() {
  await startServer();
  const lg = await admin('POST', '/api/login', { username: 'admin', password: 'testpass' });
  must(lg.status === 200, 'admin login ' + JSON.stringify(lg.data));

  await test('R01', '上下文', '改量否定在后：500 pcs / 300 pcs, not 500 pcs => 300', async () => {
    addContact('c_r01@c.us'); addMsg('c_r01@c.us', 'in', '500 pcs'); addMsg('c_r01@c.us', 'in', '300 pcs, not 500 pcs');
    const r = await ctx('c_r01@c.us'); const v = r.data.derived.values['order.quantity'];
    return { ok: String(v) === '300', detail: { v, q: r.data.derived.qty_events } };
  });
  await test('R02', '上下文', '新单下一轮：500 pcs / A new order / Any price? 不沿用旧量', async () => {
    addContact('c_r02@c.us'); addMsg('c_r02@c.us', 'in', '500 pcs'); addMsg('c_r02@c.us', 'in', 'A new order'); addMsg('c_r02@c.us', 'in', 'Any price?');
    const r = await ctx('c_r02@c.us'); const v = r.data.derived.values['order.quantity'];
    return { ok: !v, detail: { v } };
  });
  await test('R03', '上下文', '换款：取最后有效 SKU XY456', async () => {
    addContact('c_r03@c.us'); addMsg('c_r03@c.us', 'in', 'I want AB123'); addMsg('c_r03@c.us', 'in', 'Change to XY456 instead');
    const r = await ctx('c_r03@c.us'); const v = r.data.derived.values['selection.product_label'];
    return { ok: String(v) === 'XY456', detail: { v } };
  });
  await test('R04', '上下文', '预测量：300 now / maybe 3000 next year => 300', async () => {
    addContact('c_r04@c.us'); addMsg('c_r04@c.us', 'in', '300 pcs now. Maybe 3000 pcs next year.');
    const r = await ctx('c_r04@c.us'); const v = r.data.derived.values['order.quantity'];
    return { ok: String(v) === '300', detail: { v } };
  });
  await test('R05', '上下文', '分档询价：300 and 500 不把 500 当确定量', async () => {
    addContact('c_r05@c.us'); addMsg('c_r05@c.us', 'in', 'Quote for 300 pcs and 500 pcs');
    const r = await ctx('c_r05@c.us'); const v = r.data.derived.values['order.quantity'];
    return { ok: !v || String(v) === '300', detail: { v, q: r.data.derived.qty_events } };
  });
  await test('R06', '上下文', '历史读取超过200条（201条）', async () => {
    addContact('c_r06@c.us'); const base = Date.now() - 900000;
    for (let i = 0; i < 201; i++) addMsg('c_r06@c.us', 'in', i === 0 ? '300 pcs' : `msg ${i}`, base + i * 1000);
    const r = await ctx('c_r06@c.us');
    return { ok: r.data.turns.length === 201 && String(r.data.derived.values['order.quantity']) === '300', detail: { n: r.data.turns.length, v: r.data.derived.values['order.quantity'] } };
  });
  await test('R07', '证据', '订单量不跨商机继承，仅客户级语言可继承', async () => {
    addContact('c_r07@c.us');
    const a = await admin('POST', '/api/reply-library/evidence', { customer_id: 'c_r07@c.us', opportunity_id: 'opp1', items: [{ field_key: 'order.quantity', value: '300', state: 'true', source_type: 'manager_approved' }] });
    must(a.status === 200, JSON.stringify(a.data));
    const b = await admin('POST', '/api/reply-library/evidence', { customer_id: 'c_r07@c.us', items: [{ field_key: 'customer.language', value: 'en', state: 'true', source_type: 'manager_approved' }] });
    must(b.status === 200, JSON.stringify(b.data));
    const other = await ctx('c_r07@c.us', 'opp2'); const same = await ctx('c_r07@c.us', 'opp1');
    return { ok: other.data.derived.values['order.quantity'] === undefined && other.data.derived.values['customer.language'] === 'en' && String(same.data.derived.values['order.quantity']) === '300', detail: { other: Object.keys(other.data.derived.values), same: same.data.derived.values['order.quantity'] } };
  });
  await test('R08', '证据', '过期证据（valid_until 已过）失效', async () => {
    addContact('c_r08@c.us');
    const a = await admin('POST', '/api/reply-library/evidence', { customer_id: 'c_r08@c.us', opportunity_id: 'opp1', items: [{ field_key: 'order.quantity', value: '700', state: 'true', valid_until: Date.now() - 1000, source_type: 'manager_approved' }] });
    must(a.status === 200, JSON.stringify(a.data));
    const r = await ctx('c_r08@c.us', 'opp1');
    return { ok: r.data.derived.values['order.quantity'] === undefined, detail: { v: r.data.derived.values['order.quantity'] } };
  });
  await test('R09', '证据', '销售不能写入商务承诺证据（403），主管可写', async () => {
    addContact('c_r09@c.us'); const s = mkClient();
    const created = await admin('POST', '/api/team/users/create', { username: 'salesr9', password: 'salespass', display_name: '业务员R9', role: 'sales' });
    must(created.status === 200 && created.data.user?.id, 'create sales: ' + JSON.stringify(created.data));
    openDb().prepare('UPDATE contacts SET owner_user_id=? WHERE jid=?').run(created.data.user.id, 'c_r09@c.us');
    const lg = await s('POST', '/api/login', { username: 'salesr9', password: 'salespass' }); must(lg.status === 200, 'sales login ' + lg.status);
    const r = await s('POST', '/api/reply-library/evidence', { customer_id: 'c_r09@c.us', opportunity_id: 'opp1', items: [{ field_key: 'order.quantity', value: '300', state: 'true' }] });
    return { ok: r.status === 403, detail: r.status };
  });
  await test('R10', '双语文稿', '首建付款冲突：发货前付清 vs Pay upon order 必须阻断', async () => {
    addContact('c_r10@c.us');
    const r = await draft('c_r10@c.us', { zh_text: '发货前付清', en_text: 'Pay upon order.' });
    return { ok: r.data.validation.ok === false, detail: r.data.validation.errors };
  });
  await test('R11', '双语文稿', '首建否定冲突：不含运费 vs Shipping included 必须阻断', async () => {
    addContact('c_r11@c.us');
    const r = await draft('c_r11@c.us', { zh_text: '不含运费', en_text: 'Shipping included.' });
    return { ok: r.data.validation.ok === false, detail: r.data.validation.errors };
  });
  await test('R12', '双语文稿', '币种冲突：USD 25 vs EUR 25 必须阻断', async () => {
    addContact('c_r12@c.us');
    const r = await draft('c_r12@c.us', { zh_text: '单价 USD 25', en_text: 'Price EUR 25' });
    return { ok: r.data.validation.ok === false, detail: r.data.validation.errors };
  });
  await test('R13', '双语文稿', '单位冲突：20 cm vs 20 inches 必须阻断', async () => {
    addContact('c_r13@c.us');
    const r = await draft('c_r13@c.us', { zh_text: '尺寸 20 cm', en_text: 'Size 20 inches' });
    return { ok: r.data.validation.ok === false, detail: r.data.validation.errors };
  });
  await test('R14', '双语文稿', '对象错位：红 USD 2 蓝 USD 3 vs Blue USD 2 Red USD 3 必须阻断', async () => {
    addContact('c_r14@c.us');
    const r = await draft('c_r14@c.us', { zh_text: '红 USD 2 蓝 USD 3', en_text: 'Blue USD 2 Red USD 3' });
    return { ok: r.data.validation.ok === false, detail: r.data.validation.errors };
  });
  await test('R15', '双语文稿', '英文原始文本保存正确（original_language=en, original_text=英文）', async () => {
    addContact('c_r15@c.us');
    const r = await draft('c_r15@c.us', { original_language: 'en', zh_text: '你好', en_text: 'Hello there' });
    return { ok: r.data.draft.original_language === 'en' && r.data.draft.original_text === 'Hello there', detail: { l: r.data.draft.original_language, t: r.data.draft.original_text } };
  });
  await test('R16', '双语文稿', '英译中只返回候选，不改草稿', async () => {
    addContact('c_r16@c.us'); const d = await draft('c_r16@c.us', { original_language: 'en', zh_text: '', en_text: 'Hello there' }); const id = d.data.draft.id;
    const r = await admin('POST', `/api/reply-library/drafts/${id}/translate`, { direction: 'en2zh', text: 'Hello there', base_revision: d.data.draft.en_revision, base_text: 'Hello there' });
    const after = await admin('GET', `/api/reply-library/drafts/${id}`);
    return { ok: r.status === 200 && r.data.candidate && r.data.applied === false && after.data.draft.zh_text === '', detail: { st: r.status, cand: r.data.candidate?.text, zh: after.data.draft.zh_text } };
  });
  await test('R17', '双语文稿', '并发编辑旧版本 PATCH 返回 409 STALE_DRAFT', async () => {
    addContact('c_r17@c.us'); const d = await draft('c_r17@c.us', { zh_text: '你好', en_text: 'Hello' }); const id = d.data.draft.id;
    await admin('PATCH', `/api/reply-library/drafts/${id}`, { zh_text: '你好呀', base_zh_revision: d.data.draft.zh_revision, base_zh_text: '你好', base_en_revision: d.data.draft.en_revision, base_en_text: 'Hello' });
    const r2 = await admin('PATCH', `/api/reply-library/drafts/${id}`, { zh_text: '旧窗口', base_zh_revision: d.data.draft.zh_revision, base_zh_text: '你好', base_en_revision: d.data.draft.en_revision, base_en_text: 'Hello' });
    return { ok: r2.status === 409 && r2.data.code === 'STALE_DRAFT', detail: { st: r2.status, code: r2.data.code } };
  });
  let seedDraftId = '';
  await test('R18', '草稿', '待审卡（seed_review）建稿无副作用：校验不通过、不建任务、不暂停、不改左栏', async () => {
    addContact('c_r18@c.us');
    const r = await draft('c_r18@c.us', { card_id: 'B060-A' });
    must(r.status === 200, JSON.stringify(r.data));
    seedDraftId = r.data.draft.id; const c = contactRow('c_r18@c.us');
    const alert = openDb().prepare('SELECT * FROM reception_alerts WHERE customer_jid=?').all('c_r18@c.us');
    return { ok: r.data.validation.ok === false && tasksFor('c_r18@c.us').length === 0 && c.status === 'ai' && Number(c.ai_followup_hold) === 0 && alert.length === 0, detail: { ok: r.data.validation.ok, errors: r.data.validation.errors, tasks: tasksFor('c_r18@c.us').length, status: c.status, alert: alert.length } };
  });
  await test('R19', '发送', '待审卡草稿发送被阻断', async () => {
    const r = await admin('POST', `/api/reply-library/drafts/${seedDraftId}/send`, { idempotency_key: 'r19' });
    return { ok: r.status >= 400 && r.data.ok !== true, detail: { st: r.status, err: r.data.error || r.data.errors } };
  });
  await test('R20', '发送', '手写核价承诺发送时原子创建唯一报价任务、暂停客户并写左栏标注', async () => {
    addContact('c_r20@c.us');
    const zh = '请稍等，我帮您核对价格，USD 25 一箱。'; const en = 'Please wait, I am checking the price for you: USD 25 per carton.';
    const c = await draft('c_r20@c.us', { zh_text: zh, en_text: en }); const id = c.data.draft.id;
    const p = await admin('POST', `/api/reply-library/drafts/${id}/mark-paired`, { zh_revision: c.data.draft.zh_revision, en_revision: c.data.draft.en_revision, zh_text: zh, en_text: en, confirm_risks: true });
    must(p.status === 200, 'pair: ' + JSON.stringify(p.data));
    const s = await admin('POST', '/api/reply-library/outbox/send', { draft_id: id, idempotency_key: 'r20' });
    must(s.status === 200, 'send: ' + JSON.stringify(s.data));
    const t1 = tasksFor('c_r20@c.us'); const con = contactRow('c_r20@c.us');
    const alerts = openDb().prepare('SELECT * FROM reception_alerts WHERE customer_jid=?').all('c_r20@c.us');
    const s2 = await admin('POST', '/api/reply-library/outbox/send', { draft_id: id, idempotency_key: 'r20-other' });
    const t2 = tasksFor('c_r20@c.us');
    return { ok: t1.filter((x) => x.type === 'quote').length === 1 && con.status !== 'ai' && alerts.length === 1 && s2.data.deduped === true && t2.length === 1, detail: { tasks: t1.length, status: con.status, alerts: alerts.length, s2: s2.data.deduped, t2: t2.length } };
  });
  await test('R21', '发送', '模拟渠道记录英文逐字等于已审英文', async () => {
    const row = outboxFor('c_r20@c.us')[0];
    return { ok: row && row.en_text === 'Please wait, I am checking the price for you: USD 25 per carton.', detail: row?.en_text };
  });
  await test('R22', '结案', '结案保留原证据并删除对应左栏标注', async () => {
    const t = tasksFor('c_r20@c.us')[0];
    const r = await admin('POST', `/api/reply-library/tasks/${t.id}/resolve`, { note: 'complete' });
    const rawEv = r.data.task.evidence; const ev = typeof rawEv === 'string' ? JSON.parse(rawEv) : rawEv; const alerts = openDb().prepare('SELECT * FROM reception_alerts WHERE task_id=?').all(2000000000 + t.id);
    return { ok: r.status === 200 && ev.resolved_note === 'complete' && ev.draft_id === t.draft_id && ev.en_text && alerts.length === 0, detail: { ev, alerts: alerts.length } };
  });
  await test('R23', '停联', '停联→显式恢复后旧停联消息不再触发，历史被忽略', async () => {
    addContact('c_r23@c.us'); addMsg('c_r23@c.us', 'in', 'Please stop messaging me.');
    const st = await admin('POST', '/api/reply-library/customers/c_r23@c.us/stop-followup', { reason: 'test' }); must(st.status === 200, JSON.stringify(st.data));
    const rs = await admin('POST', '/api/reply-library/customers/c_r23@c.us/resume-followup', { confirm: 'RESUME', scope: 'stop_followup' });
    must(rs.status === 200, JSON.stringify(rs.data));
    const c = contactRow('c_r23@c.us'); const r = await ctx('c_r23@c.us');
    return { ok: Number(c.ai_followup_hold) === 0 && r.data.derived.risks.explicit_stop === false && r.data.derived.values['contact.explicit_stop'] !== 'true', detail: { hold: c.ai_followup_hold, risks: r.data.derived.risks, v: r.data.derived.values['contact.explicit_stop'] } };
  });
  await test('R24', '停联', '恢复必须二次确认且仅主管；未确认 400', async () => {
    addContact('c_r24@c.us'); await admin('POST', '/api/reply-library/customers/c_r24@c.us/stop-followup', { reason: 'test' });
    const a = await admin('POST', '/api/reply-library/customers/c_r24@c.us/resume-followup', { scope: 'stop_followup' });
    const s = mkClient(); await admin('POST', '/api/team/users/create', { username: 'salesr24', password: 'salespass', display_name: '业务员R24', role: 'sales' }); await s('POST', '/api/login', { username: 'salesr24', password: 'salespass' });
    const b = await s('POST', '/api/reply-library/customers/c_r24@c.us/resume-followup', { confirm: 'RESUME', scope: 'stop_followup' });
    return { ok: a.status === 400 && b.status === 403, detail: { a: a.status, b: b.status } };
  });
  await test('R25', '停联', '非英语请求：不误标停联，英文外发被阻断', async () => {
    addContact('c_r25@c.us'); addMsg('c_r25@c.us', 'in', 'Por favor hablame en español, no English');
    const c = contactRow('c_r25@c.us'); const r = await ctx('c_r25@c.us');
    const d = await draft('c_r25@c.us', { zh_text: '你好', en_text: 'Hello friend' }); const id = d.data.draft.id;
    const p = await admin('POST', `/api/reply-library/drafts/${id}/mark-paired`, { zh_revision: d.data.draft.zh_revision, en_revision: d.data.draft.en_revision, zh_text: '你好', en_text: 'Hello friend', confirm_risks: true });
    const s = await admin('POST', '/api/reply-library/outbox/send', { draft_id: id, idempotency_key: 'r25' });
    return { ok: String(c.ai_followup_hold_reason || '') !== 'customer_stop' && s.status >= 400 && s.data.ok !== true, detail: { reason: c.ai_followup_hold_reason, risks: r.data.derived.risks, send: s.status, err: s.data.error || s.data.errors } };
  });
  await test('R26', '同稿幂等', '同稿同版本换幂等键不产生第二条 outbox', async () => {
    addContact('c_r26@c.us'); const zh = '好的，收到。'; const en = 'Okay, noted.';
    const d = await draft('c_r26@c.us', { zh_text: zh, en_text: en }); const id = d.data.draft.id;
    await admin('POST', `/api/reply-library/drafts/${id}/mark-paired`, { zh_revision: d.data.draft.zh_revision, en_revision: d.data.draft.en_revision, zh_text: zh, en_text: en, confirm_risks: true });
    const a = await admin('POST', '/api/reply-library/outbox/send', { draft_id: id, idempotency_key: 'k1' });
    const b = await admin('POST', '/api/reply-library/outbox/send', { draft_id: id, idempotency_key: 'k2' });
    const rows = outboxFor('c_r26@c.us');
    return { ok: a.status === 200 && a.data.ok && b.data.deduped === true && rows.length === 1, detail: { a: a.status, b: b.data.deduped, rows: rows.length } };
  });
  await test('R27', '停用卡缓存', '停用卡片后推荐缓存立即失效，不再返回已停用卡', async () => {
    addContact('c_r27@c.us'); addMsg('c_r27@c.us', 'in', 'What is your price?');
    const r1 = await admin('POST', '/api/reply-library/recommend', { customer_id: 'c_r27@c.us', mode: 'local' });
    const pick = (r1.data.candidates || [])[0] || (r1.data.actions || [])[0];
    must(pick, 'no candidate: ' + JSON.stringify(r1.data).slice(0, 300));
    const dis = await admin('PATCH', `/api/reply-library/cards/${encodeURIComponent(pick.id)}`, { status: 'disabled', revision: pick.revision || 0 });
    must(dis.status === 200, 'disable: ' + JSON.stringify(dis.data));
    const r2 = await admin('POST', '/api/reply-library/recommend', { customer_id: 'c_r27@c.us', mode: 'local' });
    const ids = [...(r2.data.candidates || []), ...(r2.data.actions || [])].map((x) => x.id);
    await admin('POST', `/api/reply-library/cards/${encodeURIComponent(pick.id)}/restore`, {});
    return { ok: !ids.includes(pick.id), detail: { disabled: pick.id, ids } };
  });
  await test('R28', '导入', '含行业场景不一致的卡导入校验应拒绝', async () => {
    const st = await import('../src/replystore.js');
    const files = st.loadOfficialFiles(SOURCE);
    const bad = JSON.parse(JSON.stringify(files));
    const card = bad.cards.find((c) => c.scope === 'bags');
    must(card, 'no bags card');
    card.scope = 'general';
    const r = st.validateSources(bad);
    return { ok: r.ok === false && (r.errors || []).some((e) => /不一致/.test(e)), detail: r.errors };
  });
  await test('R29', '导入', '正文缺少变量声明应拒绝（占位符未在 variables 声明）', async () => {
    const st = await import('../src/replystore.js');
    const files = st.loadOfficialFiles(SOURCE); const bad = JSON.parse(JSON.stringify(files));
    const card = bad.cards[0];
    must(card, 'no card');
    card.zh = String(card.zh || '') + ' {{unregistered_test_var}}';
    const r = st.validateSources(bad);
    return { ok: r.ok === false && (r.errors || []).some((e) => /占位符未声明|未注册变量/.test(e)), detail: r.errors };
  });
  await test('R30', '前端事件', '前端输入后立即撤销有效校验；发送/配对/翻译/保存均先 PATCH，翻译不自动写回', async () => {
    const vm = await import('node:vm');
    const src = fs.readFileSync(path.join(ROOT, 'public/reply-library.js'), 'utf8');
    const el = {}, calls = []; const document = { readyState: 'loading', addEventListener() {}, querySelector: (k) => el[k] || null, querySelectorAll: () => [] };
    for (const k of ['#dZh', '#dEn', '#dPair', '#dSend', '#dSave', '#dCopy', '#dZh2En']) el[k] = { value: '', addEventListener(n, f) { this[n] = f; } };
    const old = { id: 'example', customer_id: 'A', zh_revision: 1, en_revision: 1, paired_revision: 1, zh_text: '原稿', en_text: 'Old version' };
    let resume; const window = { WSAIReplyHost: { api: async (p, o) => { calls.push([p, o?.method]); if (p.endsWith('/drafts')) await new Promise((r) => { resume = r; }); return { draft: { ...old }, validation: { ok: true }, outbox: { channel_message_id: 'sim' }, ok: true }; } } };
    vm.runInNewContext(src.replace('window.WSAIReplyLib = {', 'window.WSAIReplyLib = { S, bindDraftBox, createDraftFromCardId, loadContext,'), { window, document, console });
    const { S, bindDraftBox, createDraftFromCardId, onChatChange } = window.WSAIReplyLib; const out = [];
    S.bootLoaded = true; S.boot = {};
    for (const key of ['#dSend', '#dPair', '#dZh2En', '#dSave']) {
      calls.length = 0; S.chatJid = 'A'; S.draft = { ...old }; S.draftVal = { ok: true };
      bindDraftBox(); el['#dZh'].value = old.zh_text; el['#dEn'].value = 'Changed version'; el['#dEn'].input({ target: el['#dEn'] });
      const stale = S.draftVal.ok; await el[key].click();
      out.push({ key, validAfterInput: stale, first: calls[0], patchFirst: calls[0]?.[1] === 'PATCH' });
    }
    S.chatJid = 'A'; const pending = createDraftFromCardId('example'); await onChatChange('B'); resume(); await pending;
    const late = { selected: S.chatJid, draftCustomer: S.draft?.customer_id };
    return { ok: out.every((o) => o.validAfterInput === false && o.patchFirst) && late.selected === 'B' && late.draftCustomer !== 'A', detail: { out, late } };
  });
  const passed = results.filter((r) => r.pass).length;
  console.log(`\nSUMMARY ${passed}/${results.length}`);
  if (OUT_JSON) fs.writeFileSync(OUT_JSON, JSON.stringify({ at: new Date().toISOString(), node: process.version, passed, total: results.length, results }, null, 2));
  return { passed, total: results.length };
}

let code = 1;
try { const r = await main(); code = r.passed === r.total ? 0 : 1; }
catch (e) { console.error('FATAL', e.stack || e.message); record('FATAL', 'setup', '测试启动/执行异常', false, e.stack || e.message); if (OUT_JSON) fs.writeFileSync(OUT_JSON, JSON.stringify({ at: new Date().toISOString(), error: e.message, results }, null, 2)); }
finally { try { sdb?.close(); } catch {} await stopServer(); try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch {} }
process.exit(code);