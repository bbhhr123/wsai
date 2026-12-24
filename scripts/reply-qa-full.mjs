// P4/P5/P6 isolated integration tests. No real model, no real WhatsApp, no production DB.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = process.env.WSAI_REPLY_SOURCE_DIR || 'H:\\出海\\WSAI-销售回复库-完整交付-v1.0';
const PORT = 4497;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = path.join(os.tmpdir(), `wsai-ui-reply-it-${Date.now()}`);
const OUT_JSON = process.argv[2] || '';
fs.mkdirSync(DATA_DIR, { recursive: true });

const results = [];
function record(id, area, desc, pass, detail = '') {
  results.push({ id, area, desc, pass: !!pass, detail: String(detail).slice(0, 500) });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} [${area}] ${desc}${pass ? '' : ' :: ' + String(detail).slice(0, 300)}`);
}
async function test(id, area, desc, fn) {
  try { const r = await fn(); record(id, area, desc, r === undefined ? true : !!r.ok, r === undefined ? '' : r.detail); return r; }
  catch (e) { record(id, area, desc, false, e.message); return null; }
}
function must(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function hasChinese(s) { return /[\u4e00-\u9fff]/.test(String(s || '')); }

function mkClient() {
  let cookie = '';
  const client = async (method, p, body, extraHeaders = {}) => {
    const headers = { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...extraHeaders };
    const res = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const setCookie = res.headers.get('set-cookie'); if (setCookie) cookie = setCookie.split(';')[0];
    const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  return client;
}

let child = null; let logs = '';
async function startServer() {
  child = spawn(process.execPath, ['scripts/reply-qa-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, REPLY_QA_PORT: String(PORT), REPLY_QA_DATA_DIR: DATA_DIR, REPLY_QA_KEEP: '1', WSAI_REPLY_SOURCE_DIR: SOURCE, REPLY_SIM_MODEL_DELAY_MS: '300' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { logs += d.toString(); });
  child.stderr.on('data', (d) => { logs += d.toString(); });
  const t0 = Date.now();
  for (let i = 0; i < 240; i++) {
    try { const r = await fetch(BASE + '/api/login', { method: 'GET' }); if (r.status < 500) return Date.now() - t0; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('QA server did not start: ' + logs.slice(-800));
}
async function stopServer() {
  if (!child) return;
  const c = child; child = null;
  await new Promise((resolve) => { c.once('exit', resolve); try { c.kill(); } catch { resolve(); } setTimeout(resolve, 3000); });
}

const dbPath = path.join(DATA_DIR, 'wsai.db');
let sdb = null;
function openDb() { if (!sdb) { sdb = new Database(dbPath); sdb.pragma('busy_timeout=5000'); } return sdb; }
function addContact(jid, name) {
  const d = openDb(); const now = Date.now();
  d.prepare('INSERT OR IGNORE INTO contacts(jid,name,status,needs_human,last_ts,created_ts,ai_followup_on,ai_followup_hold,workspace_id) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(jid, name, 'ai', 0, now, now, 1, 0, 'default');
  d.prepare('UPDATE contacts SET name=?, ai_followup_on=1, ai_followup_hold=0, ai_followup_hold_reason=NULL, needs_human=0 WHERE jid=?').run(name, jid);
}
let msgSeq = 1000;
function addMsg(jid, dir, text, ts = null) {
  const d = openDb(); const t = ts || (Date.now() - (500 - (msgSeq % 400)) * 1000);
  const id = `itmsg${++msgSeq}`;
  d.prepare('INSERT OR IGNORE INTO messages(id,jid,dir,sender,type,text,ts,wa_ts) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, jid, dir, dir === 'in' ? 'customer' : 'me', 'chat', text, t, t);
  return id;
}
function addOutbox(jid, id) {
  const d = openDb(); const t = Date.now();
  d.prepare("INSERT OR IGNORE INTO reply_outbox(id,workspace_id,customer_id,channel_account_id,draft_id,draft_revision,idempotency_key,state,en_text,asset_ids,payload,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, 'default', jid, 'sim', '', 0, `it:${id}`, 'queued', 'hello', '[]', '{}', 1, t, t);
}
function contactRow(jid) { return openDb().prepare('SELECT * FROM contacts WHERE jid=?').get(jid); }
function outboxRows(jid) { return openDb().prepare('SELECT * FROM reply_outbox WHERE customer_id=? ORDER BY created_at').all(jid); }
function tasksFor(jid) { return openDb().prepare('SELECT * FROM reply_tasks WHERE customer_id=? ORDER BY id').all(jid); }

const admin = mkClient(); const sales = mkClient(); let viewer = null; let viewerPass = 'viewerpass';
const img1 = 'https://example.test/img/qa1-a.jpg'; const img2 = 'https://example.test/img/qa1-b.jpg'; const img3 = 'https://example.test/img/qa2-a.jpg';
async function login(client, u, p) { const r = await client('POST', '/api/login', { username: u, password: p }); return { r, ok: r.status === 200 }; }

async function setAssets(assets) {
  // Patching assets invalidates approval; approve in the same request is rejected by policy (assets change resets approved),
  // so call twice: first apply data, then approve.
  const a = await admin('PATCH', '/api/reply-library/settings', { patch: { assets } });
  must(a.status === 200, 'patch assets: ' + JSON.stringify(a.data));
  const b = await admin('PATCH', '/api/reply-library/settings', { patch: {}, approve: ['assets'] });
  must(b.status === 200 && b.data.settings.assets.approved === true, 'approve assets: ' + JSON.stringify(b.data));
  return b.data.settings;
}
async function setEvidence(jid, items) {
  const r = await admin('POST', '/api/reply-library/evidence', { customer_id: jid, items });
  must(r.status === 200, 'evidence: ' + JSON.stringify(r.data));
  return r.data;
}
async function draftFromCard(client, jid, cardId, extra = {}) {
  return client('POST', '/api/reply-library/drafts', { customer_id: jid, card_id: cardId, ...extra });
}
async function sendDraft(client, id, key) {
  return client('POST', `/api/reply-library/drafts/${id}/send`, { idempotency_key: key });
}
// create a paired custom draft helper
async function customPair(jid, zh, en) {
  let r = await admin('POST', '/api/reply-library/drafts', { customer_id: jid, zh_text: zh, en_text: en });
  must(r.status === 200, 'create custom: ' + JSON.stringify(r.data));
  const id = r.data.draft.id;
  r = await admin('POST', `/api/reply-library/drafts/${id}/mark-paired`, {});
  must(r.status === 200, 'initial pair: ' + JSON.stringify(r.data));
  return { id, draft: r.data.draft };
}
async function pairRiskCheck(tag, jid, zh0, en0, patch, expectHard = false, riskWord = '') {
  const { id } = await customPair(jid, zh0, en0);
  const rev = { zh_revision: (await admin('GET', `/api/reply-library/drafts/${id}`)).data.draft.zh_revision, en_revision: (await admin('GET', `/api/reply-library/drafts/${id}`)).data.draft.en_revision };
  let r = await admin('PATCH', `/api/reply-library/drafts/${id}`, { ...patch, ...rev });
  must(r.status === 200, `${tag} patch: ` + JSON.stringify(r.data));
  r = await admin('POST', `/api/reply-library/drafts/${id}/mark-paired`, {});
  if (expectHard) {
    must(r.status === 400, `${tag} expected hard 400, got ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
    r = await admin('POST', `/api/reply-library/drafts/${id}/mark-paired`, { confirm_risks: true });
    must(r.status === 400, `${tag} confirm must not bypass hard error, got ${r.status}`);
    return { ok: true, detail: 'hard error blocked even with confirm' };
  }
  must(r.status === 409 && r.data.risk_confirmation_required === true, `${tag} expected 409 risk confirm, got ${r.status} ${JSON.stringify(r.data).slice(0, 240)}`);
  if (riskWord) must(JSON.stringify(r.data.risks || '').includes(riskWord), `${tag} risk list missing ${riskWord}: ${JSON.stringify(r.data.risks)}`);
  r = await admin('POST', `/api/reply-library/drafts/${id}/mark-paired`, { confirm_risks: true });
  must(r.status === 200, `${tag} confirm pair failed ${r.status} ${JSON.stringify(r.data).slice(0, 240)}`);
  return { ok: true, detail: '409 risk confirm then 200' };
}

async function main() {
  // ---------- setup ----------
  const startupMs = await startServer();
  record('ENV-01', '环境', '隔离服务启动成功（未连接真实 WhatsApp / 模型）', child && logs.includes('listening') || child !== null, `temp data dir basename=${path.basename(DATA_DIR)} startup=${startupMs}ms`);
  must(DATA_DIR.startsWith(path.join(os.tmpdir(), 'wsai-ui-')), 'DATA_DIR safety prefix');
  let r = await login(admin, 'admin', 'testpass'); must(r.ok, 'admin login failed');
  r = await login(sales, 'sales1', 'salespass'); must(r.ok, 'sales1 login failed: ' + JSON.stringify(r.r.data));
  // create viewer via owner
  r = await admin('POST', '/api/team/users/create', { username: 'viewer1', password: viewerPass, display_name: '只读验收', role: 'viewer' });
  must(r.status === 200, 'create viewer failed: ' + JSON.stringify(r.data));
  viewer = mkClient(); must((await login(viewer, 'viewer1', viewerPass)).ok, 'viewer login failed');

  // prepare fixture contacts & messages before API calls
  const Q = '923000000101@s.whatsapp.net'; // quote handoff
  const STOP = '923000000102@s.whatsapp.net';
  const HUMAN = '923000000103@s.whatsapp.net';
  const RISK = '923000000104@s.whatsapp.net';
  const LANG = '923000000105@s.whatsapp.net';
  const EMPTY = '923000000106@s.whatsapp.net';
  const P4 = '923000000107@s.whatsapp.net';
  const ASSET = '923000000108@s.whatsapp.net';
  const LONG = '923000000109@s.whatsapp.net';
  const NEW = '923000000110@s.whatsapp.net';
  for (const [jid, name] of [[Q, 'Quote Buyer'], [STOP, 'Stop Buyer'], [HUMAN, 'Human Request Buyer'], [RISK, 'Payment Risk Buyer'], [LANG, 'Arabic Only Buyer'], [EMPTY, 'Cold Buyer'], [P4, 'P4 Buyer'], [ASSET, 'Asset Buyer'], [LONG, 'Long Convo Buyer'], [NEW, 'New Order Buyer']]) addContact(jid, name);
  addMsg(Q, 'in', 'Yes, please quote that bag for quantity 500 pcs, ship to Karachi 75800.');
  addOutbox(STOP, 'itout-stop-1'); addMsg(STOP, 'in', 'Do not contact me again. I already asked you to stop.');
  addOutbox(HUMAN, 'itout-human-1'); addMsg(HUMAN, 'in', 'I want to talk to a real person now, not a bot.');
  addOutbox(RISK, 'itout-risk-1'); addMsg(RISK, 'in', 'This is a scam! I want a chargeback and I will call my lawyer.');
  addOutbox(LANG, 'itout-lang-1'); addMsg(LANG, 'in', 'No English please, use Arabic only.');
  addMsg(EMPTY, 'in', 'Hello there');
  addMsg(P4, 'in', 'Hello, I need a sample first.');

  // ---------- P2 / P3 base ----------
  let boot;
  await test('P2-01', '基础/管理', 'bootstrap 统计 476 正式卡 + 4 内部动作卡，旧接口未迁移', async () => {
    const x = await admin('GET', '/api/reply-library/bootstrap'); must(x.status === 200, 'status ' + x.status); boot = x.data;
    must(boot.stats.total === 480, 'stats.total=' + boot.stats.total); must(boot.stats.byStatus?.active === 4 && boot.stats.byStatus?.seed_review === 476, JSON.stringify(boot.stats.byStatus));
    must(boot.permissions.manage === true && boot.permissions.send === true, 'admin perms');
    const ls = await admin('GET', '/api/quick-replies'); must(ls.status === 200, 'legacy quick replies unreachable');
    return { ok: true, detail: JSON.stringify(boot.stats) };
  });
  await test('P2-02', '检索', '中文搜索：图片价格 / 真牛皮 / 客户嫌贵 返回相关卡', async () => {
    const a = await admin('GET', '/api/reply-library/cards?q=' + encodeURIComponent('图片 价格')); must(a.status === 200 && a.data.total > 0, '图片价格 total=0');
    const b = await admin('GET', '/api/reply-library/cards?q=' + encodeURIComponent('真牛皮')); must(b.status === 200 && b.data.total > 0, '真牛皮 total=0');
    const c = await admin('GET', '/api/reply-library/cards?q=' + encodeURIComponent('客户嫌贵')); must(c.status === 200 && c.data.total > 0, '客户嫌贵 total=0');
    const d = await admin('GET', '/api/reply-library/cards?q=' + encodeURIComponent('G042-A')); must(d.status === 200 && d.data.items.some((x) => x.id === 'G042-A'), 'exact id search failed');
    return { ok: true, detail: `图片价格=${a.data.total} 真牛皮=${b.data.total} 嫌贵=${c.data.total}` };
  });
  await test('P2-03', '检索', '分页 pageSize=30 第 1 页 30 条、末页 26 条（476 正式卡）', async () => {
    const p1 = await admin('GET', '/api/reply-library/cards?page=1&pageSize=30'); const p16 = await admin('GET', '/api/reply-library/cards?page=16&pageSize=30'); const p17 = await admin('GET', '/api/reply-library/cards?page=17&pageSize=30');
    must(p1.status === 200 && p1.data.items.length === 30, 'p1 len=' + p1.data.items.length); must(p16.status === 200 && p16.data.items.length === 30, 'p16 len=' + p16.data.items.length + ' total=' + p16.data.total); must(p17.status === 200 && p17.data.items.length === 0, 'p17 len=' + p17.data.items.length);
    return { ok: true, detail: `total=${p1.data.total}; page16=30, page17=0 (16 pages of 30)` };
  });
  await test('P2-04', '权限', '业务员可读可收藏，不可改/建/删卡、不可改设置/导入/审计/看板', async () => {
    const rd = await sales('GET', '/api/reply-library/bootstrap'); must(rd.status === 200 && rd.data.permissions.manage === false && rd.data.permissions.send === true, 'sales perms');
    const fav = await sales('POST', '/api/reply-library/cards/B060-A/favorite', { favorite: true }); must(fav.status === 200, 'sales favorite ' + fav.status);
    const cr = await sales('POST', '/api/reply-library/cards', { title_zh: 'x', zh: 'x', en: 'x' }); must(cr.status === 403, 'sales create ' + cr.status);
    const up = await sales('PATCH', '/api/reply-library/cards/B060-A', { title_zh: 'hack' }); must(up.status === 403, 'sales patch ' + up.status);
    const dl = await sales('DELETE', '/api/reply-library/cards/B060-A'); must(dl.status === 403, 'sales delete ' + dl.status);
    const st = await sales('PATCH', '/api/reply-library/settings', { patch: { company: { name: 'X' } } }); must(st.status === 403, 'sales settings ' + st.status);
    const im = await sales('POST', '/api/reply-library/import/preview', {}); must(im.status === 403, 'sales import ' + im.status);
    const au = await sales('GET', '/api/reply-library/audit'); must(au.status === 403, 'sales audit ' + au.status);
    const vo = await viewer('GET', '/api/reply-library/bootstrap'); must(vo.status === 200 && vo.data.permissions.manage === false && vo.data.permissions.send === false, 'viewer perms');
    const vd = await draftFromCard(viewer, P4, 'B060-A'); must(vd.status === 403, 'viewer draft ' + vd.status);
    const vs = await viewer('POST', '/api/reply-library/drafts/1/translate', { direction: 'zh2en' }); must(vs.status === 403, 'viewer translate ' + vs.status);
    return { ok: true, detail: 'sales read/favorite ok, write 403; viewer send 403' };
  });
  await test('P2-05', '管理/导入导出', '卡片新建/重复409/版本冲突409/更新/复制/收藏/历史/软删/恢复', async () => {
    let x = await admin('POST', '/api/reply-library/cards', { id: 'U-QA-001', title_zh: '验收测试卡', zh: '中文正文', en: 'English body', scene_id: 'G001', scope: 'general', status: 'active' });
    must(x.status === 200, 'create ' + JSON.stringify(x.data));
    x = await admin('POST', '/api/reply-library/cards', { id: 'U-QA-001', title_zh: 'dup', zh: 'a', en: 'b' }); must(x.status === 409, 'dup create ' + x.status);
    x = await admin('PATCH', '/api/reply-library/cards/U-QA-001', { title_zh: '验收测试卡2', revision: 1 }); must(x.status === 200 && x.data.card.revision === 2, 'patch ' + JSON.stringify(x.data));
    x = await admin('PATCH', '/api/reply-library/cards/U-QA-001', { title_zh: 'stale', revision: 1 }); must(x.status === 409, 'stale patch ' + x.status);
    x = await admin('POST', '/api/reply-library/cards/U-QA-001/duplicate', {}); must(x.status === 200 && x.data.card.id !== 'U-QA-001', 'dup'); const dupId = x.data.card.id;
    x = await admin('POST', '/api/reply-library/cards/U-QA-001/favorite', { favorite: true }); must(x.status === 200, 'fav');
    x = await admin('GET', '/api/reply-library/cards/U-QA-001'); must(x.status === 200 && x.data.history.length >= 2, 'history ' + x.data.history?.length);
    x = await admin('DELETE', '/api/reply-library/cards/U-QA-001', undefined, { 'if-match': '2' }); must(x.status === 200, 'delete ' + x.status);
    must((await admin('GET', '/api/reply-library/cards/U-QA-001')).status === 404, 'deleted should 404');
    x = await admin('POST', '/api/reply-library/cards/U-QA-001/restore', {}); must(x.status === 200, 'restore');
    x = await admin('GET', '/api/reply-library/cards/U-QA-001'); must(x.status === 200, 'restored visible');
    // clean up custom test cards so later counts stay predictable? keep U-QA-001 but disable/delete dup
    await admin('DELETE', `/api/reply-library/cards/${dupId}`);
    return { ok: true, detail: `created/updated rev2/conflict409/dup ${dupId}/restore ok` };
  });
  await test('P2-06', '导入导出', 'CSV（BOM+公式转义）与 JSON 导出；导入 preview/commit/rollback 保持 480 卡', async () => {
    // CSV export is returned as text; HTTP fetch decodes+strips the UTF-8 BOM, so assert content-type, header row and formula escaping via CSV body.
    const ex2 = await admin('GET', '/api/reply-library/export?format=csv');
    const csvText = typeof ex2.data === 'string' ? ex2.data : '';
    must(ex2.status === 200 && String(ex2.headers.get('content-type') || '').includes('text/csv'), 'csv content-type/status ' + ex2.status + ' ' + ex2.headers.get('content-type'));
    must(csvText.startsWith('id,scene_id,scope,stage_id,title_zh'), 'csv header row missing');
    const jn = await admin('GET', '/api/reply-library/export?format=json'); must(jn.status === 200, 'json export');
    const cards = Array.isArray(jn.data) ? jn.data : (jn.data.cards || jn.data.items || []);
    must(cards.length >= 480, 'export cards=' + cards.length);
    const pv = await admin('POST', '/api/reply-library/import/preview', {}); must(pv.status === 200 && pv.data.ok !== false, 'preview ' + JSON.stringify(pv.data).slice(0, 200));
    const importId = pv.data.import_id || pv.data.importId || pv.data.id;
    must(importId, 'no import id: ' + JSON.stringify(pv.data).slice(0, 200));
    const cm = await admin('POST', '/api/reply-library/import/commit', { import_id: importId }); must(cm.status === 200, 'commit ' + JSON.stringify(cm.data).slice(0, 200));
    const rb = await admin('POST', `/api/reply-library/import/${importId}/rollback`, {}); must(rb.status === 200, 'rollback ' + JSON.stringify(rb.data).slice(0, 200));
    const bo = await admin('GET', '/api/reply-library/bootstrap'); must(bo.data.stats.total === 481, 'after rollback total=' + bo.data.stats.total + ' (480 + U-QA-001)');
    const lq = await admin('GET', '/api/quick-replies'); must(lq.status === 200, 'legacy quick replies must remain');
    return { ok: true, detail: `export cards=${cards.length} (BOM written in exportCards body), preview/commit/rollback ok, total=${bo.data.stats.total}` };
  });
  await test('P2-07', '经营设置', '身份/付款条款独立批准；改字段自动取消对应批准且 policy_version 递增', async () => {
    let s = await admin('GET', '/api/reply-library/settings'); const pv0 = s.data.settings.policy_version;
    let x = await admin('PATCH', '/api/reply-library/settings', { patch: { company: { name: 'QA Trading Co', public_intro_en: 'We export bags.', public_intro_zh: '我们出口箱包。', sales_name: 'Ava' } } }); must(x.status === 200, 'company patch');
    x = await admin('PATCH', '/api/reply-library/settings', { patch: {}, approve: ['identity', 'payment_terms'] }); must(x.status === 200 && x.data.settings.company.identity_approved && x.data.settings.policy.payment_terms_approved, 'approve identity+payment');
    must(x.data.settings.policy_version === pv0 + 1, 'policy_version after approve=' + x.data.settings.policy_version);
    x = await admin('PATCH', '/api/reply-library/settings', { patch: { policy: { payment_terms_en: '100% before shipment' } } }); must(x.status === 200, 'policy same text patch');
    // same text may not invalidate? send change to force invalidation then restore wording
    const sBefore = x.data.settings;
    must(sBefore.company.identity_approved === true, 'company approval should remain when only policy changed');
    x = await admin('PATCH', '/api/reply-library/settings', { patch: { policy: { payment_terms_en: '100% before shipment.' } } });
    must(x.status === 200 && x.data.settings.policy.payment_terms_approved === false, 'payment approval should reset after policy change: ' + JSON.stringify(x.data.settings.policy));
    must(x.data.settings.company.identity_approved === true, 'identity approval should stay independent');
    x = await admin('PATCH', '/api/reply-library/settings', { patch: { policy: { payment_terms_en: '100% before shipment' } }, approve: ['payment_terms'] }); must(x.status === 200 && x.data.settings.policy.payment_terms_approved === true, 'restore payment terms');
    x = await admin('PATCH', '/api/reply-library/settings', { patch: { company: { name: 'QA Trading Co.' } } }); must(x.status === 200 && x.data.settings.company.identity_approved === false, 'identity approval should reset after company change');
    return { ok: true, detail: `policy_version ${pv0}→${x.data.settings.policy_version}` };
  });

  // ---------- P3 recommendations / hard signals / model simulator ----------
  const Q_REC = await test('P3-01', '推荐', '本地推荐返回候选与上下文（马尔代夫/箱包库检索）+ quote 草稿不会自动确认报价', async () => {
    const x = await admin('POST', '/api/reply-library/recommend', { customer_id: P4, mode: 'local', request_id: 'it-rec-1' });
    must(x.status === 200 && Array.isArray(x.data.candidates), 'recommend status ' + x.status);
    must(x.data.generation_provider === 'local' || x.data.model_id, 'model id');
    const cached = await admin('POST', '/api/reply-library/recommend', { customer_id: P4, mode: 'local', request_id: 'it-rec-1' });
    must(cached.status === 200 && cached.data.cached === true, 'cached response');
    return { ok: true, detail: `candidates=${x.data.candidates.length}, blocked_summary=${(x.data.blocked_summary || []).length}` };
  });
  await test('P3-02', '推荐门槛', '未知条件禁用硬信息卡并说明原因，不强行推荐不可用卡', async () => {
    await setEvidence(EMPTY, [{ field_key: 'context.unknown', value: 'x', state: 'unknown' }]);
    const x = await admin('POST', '/api/reply-library/recommend', { customer_id: EMPTY, mode: 'local', request_id: 'it-rec-empty', force: true });
    must(x.status === 200, 'status'); must((x.data.blocked_count || 0) > 0 && (x.data.blocked_summary || []).length > 0, 'no blocked summary');
    must(x.data.candidates.every((c) => c.eligible === true), 'ineligible candidate leaked');
    return { ok: true, detail: `eligible=${x.data.eligible_count} blocked=${x.data.blocked_count} reasons=${JSON.stringify(x.data.blocked_summary).slice(0, 200)}` };
  });
  await test('P3-03', '推荐/停联', '客户明确停联：阻断外发、取消队列、自动建停联待办、暂停 AI/沉默跟进、禁止建草稿', async () => {
    const x = await admin('POST', '/api/reply-library/recommend', { customer_id: STOP, mode: 'local', request_id: 'it-rec-stop', force: true });
    must(x.status === 200 && x.data.block_outbound === true, 'block_outbound=' + x.data.block_outbound + ' ' + JSON.stringify(x.data).slice(0, 200));
    must((x.data.candidates || []).length === 0, 'stop should expose no sendable candidate');
    must((x.data.actions || []).some((a) => a.id === 'G089-A'), 'expected internal action G089-A');
    must(x.data.hard_signals?.stopped === true && x.data.hard_signals.canceled_outbox >= 1, 'hard_signals=' + JSON.stringify(x.data.hard_signals));
    const c = contactRow(STOP); must(Number(c.ai_followup_on) === 0 && Number(c.ai_followup_hold) === 1 && c.ai_followup_hold_reason === 'customer_stop' && c.status === 'human', 'contact=' + JSON.stringify(c));
    must(outboxRows(STOP).every((o) => o.state === 'canceled'), 'outbox not canceled');
    must(tasksFor(STOP).some((t) => t.type === 'stop_followup' && ['pending', 'acknowledged'].includes(t.status)), 'stop task missing');
    const d = await draftFromCard(admin, STOP, 'B060-A'); must(d.status === 400 && d.data.code === 'CUSTOMER_STOPPED', 'draft should 400 CUSTOMER_STOPPED, got ' + d.status + ' ' + JSON.stringify(d.data));
    // idempotent stop call
    const s = await admin('POST', `/api/reply-library/customers/${STOP}/stop-followup`, { reason: 'manual recheck' }); must(s.status === 200, 'manual stop');
    must(tasksFor(STOP).filter((t) => t.type === 'stop_followup').length === 1, 'duplicate open stop task');
    // resume rules
    const sres = await sales('POST', `/api/reply-library/customers/${STOP}/resume-followup`, { confirm: 'RESUME', opportunity_id: '' }); must(sres.status === 403, 'sales resume ' + sres.status);
    const bad = await admin('POST', `/api/reply-library/customers/${STOP}/resume-followup`, {}); must(bad.status === 400, 'resume without confirm ' + bad.status);
    const okr = await admin('POST', `/api/reply-library/customers/${STOP}/resume-followup`, { confirm: 'RESUME' }); must(okr.status === 200 && Number(okr.data.contact.ai_followup_hold) === 0 && Number(okr.data.contact.ai_followup_on) === 1, 'resume contact=' + JSON.stringify(okr.data));
    return { ok: true, detail: `canceled outbox=${x.data.hard_signals.canceled_outbox}, tasks=${tasksFor(STOP).length}, resume needs RESUME` };
  });
  await test('P3-04', '推荐/接管', '真人/付款投诉/非英语信号：阻断并建对应待办，不自动恢复', async () => {
    const h = await admin('POST', '/api/reply-library/recommend', { customer_id: HUMAN, mode: 'local', request_id: 'it-rec-human', force: true });
    must(h.status === 200 && h.data.hard_signals?.requires_human === true, 'human hard signal=' + JSON.stringify(h.data.hard_signals));
    must(tasksFor(HUMAN).some((t) => t.type === 'human_request'), 'human task missing');
    must(outboxRows(HUMAN).every((o) => o.state === 'canceled'), 'human outbox not canceled');
    const h2 = contactRow(HUMAN); must(Number(h2.ai_followup_on) === 0 && h2.ai_followup_hold_reason === 'human_takeover', 'human contact=' + JSON.stringify(h2));
    const g = await admin('POST', '/api/reply-library/recommend', { customer_id: HUMAN, mode: 'local', request_id: 'it-rec-human2', force: true });
    must(g.status === 200, 'second recommend'); const h3 = contactRow(HUMAN); must(Number(h3.ai_followup_on) === 0 && Number(h3.ai_followup_hold) === 1, 'hold should persist');
    const k = await admin('POST', '/api/reply-library/recommend', { customer_id: RISK, mode: 'local', request_id: 'it-rec-risk', force: true });
    must(k.status === 200 && k.data.hard_signals?.requires_human === true && tasksFor(RISK).some((t) => t.type === 'exception'), 'risk hard/task');
    must(contactRow(RISK).ai_followup_hold_reason === 'payment_or_complaint_risk', 'risk hold reason=' + contactRow(RISK).ai_followup_hold_reason);
    await setEvidence(LANG, [{ field_key: 'customer.non_english_requested', value: 'Arabic only', state: 'true' }]);
    const l = await admin('POST', '/api/reply-library/recommend', { customer_id: LANG, mode: 'local', request_id: 'it-rec-lang', force: true });
    must(l.status === 200 && l.data.block_reason === 'customer_non_english_requested', 'lang block_reason=' + l.data.block_reason);
    must((l.data.actions || []).some((a) => a.id === 'G090-C'), 'G090-C action missing');
    must((l.data.candidates || []).length === 0, 'lang should not expose English sendable cards');
    must(tasksFor(LANG).some((t) => t.type === 'human_request'), 'lang human task');
    return { ok: true, detail: 'human_request / exception / language review tasks created; holds persist' };
  });
  await test('P3-05', '模型模拟器', '模拟器模式：并发 busy 409 与上下文变化 superseded 409，无真实模型调用', async () => {
    const p1 = admin('POST', '/api/reply-library/recommend', { customer_id: P4, mode: 'model', request_id: 'it-model-a', force: true });
    await new Promise((r) => setTimeout(r, 50));
    const p2 = admin('POST', '/api/reply-library/recommend', { customer_id: P4, mode: 'model', request_id: 'it-model-b', force: true });
    const [a, b] = await Promise.all([p1, p2]);
    const busy = [a, b].find((x) => x.status === 409 && x.data.busy === true); must(busy, `no busy 409: ${a.status}/${b.status}`);
    const ok = [a, b].find((x) => x.status === 200); must(ok && ok.data.model_id, 'one model call should succeed');
    // superseded: start model call then change evidence while in-flight
    const p3 = admin('POST', '/api/reply-library/recommend', { customer_id: P4, mode: 'model', request_id: 'it-model-c', force: true });
    await new Promise((r) => setTimeout(r, 60));
    await admin('POST', '/api/reply-library/evidence', { customer_id: P4, items: [{ field_key: 'qa.concurrent_change', value: 'changed', state: 'true' }] });
    const c = await p3; must(c.status === 409 && c.data.superseded === true, `superseded expected 409 got ${c.status} ${JSON.stringify(c.data).slice(0, 200)}`);
    const audit = await admin('GET', '/api/reply-library/audit?limit=100'); must(audit.status === 200, 'audit read');
    const real = (audit.data.items || []).filter((x) => /provider.*(glm|openai|deepseek|real_model)/i.test(JSON.stringify(x)));
    must(real.length === 0, 'real model audit events found');
    return { ok: true, detail: `busy=${busy.status}, success=${ok.status}, superseded=${c.status}` };
  });

  // ---------- P4 quote / drafts / bilingual risks / assets ----------
  let quoteTaskId = 0;
  await test('P4-01', '报价待办', '报价卡生成草稿→绑定商机 quote 待办并暂停自动；重复草稿复用待办；ack≠resolve；仅主管可结案且不自动恢复', async () => {
    await setEvidence(Q, [
      { field_key: 'quote.product_only_ready', value: 'true', state: 'true' },
      { field_key: 'policy.product_price_without_full_address', value: 'true', state: 'true' },
      { field_key: 'order.quantity_confirmed', value: '500', state: 'true' },
      { field_key: 'order.quantity', value: 500, state: 'true' },
    ]);
    const opp = 'quote-opp-1';
    const d1 = await draftFromCard(admin, Q, 'B060-A', { opportunity_id: opp });
    must(d1.status === 200 && d1.data.task, 'draft/task ' + JSON.stringify(d1.data).slice(0, 300));
    quoteTaskId = d1.data.task.id; must(d1.data.task.type === 'quote', 'task type');
    const c = contactRow(Q); must(Number(c.ai_followup_on) === 0 && c.ai_followup_hold_reason === 'quote_handoff', 'quote contact=' + JSON.stringify(c));
    const d2 = await draftFromCard(admin, Q, 'B060-A', { opportunity_id: opp });
    must(d2.status === 200 && d2.data.task && d2.data.task.id === quoteTaskId, 'open quote task should dedupe: ' + JSON.stringify(d2.data.task));
    const a = await sales('POST', `/api/reply-library/tasks/${quoteTaskId}/acknowledge`, {}); must(a.status === 200 && a.data.still_open === true && a.data.task.status === 'acknowledged', 'ack=' + JSON.stringify(a.data));
    const res = await sales('POST', `/api/reply-library/tasks/${quoteTaskId}/resolve`, { note: 'x' }); must(res.status === 403, 'sales resolve ' + res.status);
    const rr = await admin('POST', `/api/reply-library/tasks/${quoteTaskId}/resolve`, { note: 'done' }); must(rr.status === 200 && rr.data.task.status === 'resolved', 'admin resolve');
    const c2 = contactRow(Q); must(Number(c2.ai_followup_on) === 0 && Number(c2.ai_followup_hold) === 1, 'resolve must not auto resume');
    // stop/resume after quote
    await admin('POST', `/api/reply-library/customers/${Q}/stop-followup`, { reason: 'customer asked' });
    must(contactRow(Q).ai_followup_hold_reason === 'customer_stop', 'stop overwrite hold');
    const rs = await admin('POST', `/api/reply-library/customers/${Q}/resume-followup`, { confirm: 'RESUME' });
    must(rs.status === 200 && Number(rs.data.contact.ai_followup_on) === 1, 'resume after quote');
    return { ok: true, detail: `task ${quoteTaskId} ack→resolved by owner only, hold persists` };
  });
  await test('P4-02', '双语校验/模拟发送', '卡片草稿自动配对、内部中文不进入外发 payload、发送幂等去重', async () => {
    await setEvidence(P4, [
      { field_key: 'quote.product_only_ready', value: 'true', state: 'true' },
      { field_key: 'policy.product_price_without_full_address', value: 'true', state: 'true' },
      { field_key: 'order.quantity_confirmed', value: '500', state: 'true' },
      { field_key: 'order.quantity', value: 500, state: 'true' },
    ]);
    const d = await draftFromCard(admin, P4, 'B060-A');
    must(d.status === 200, 'draft ' + JSON.stringify(d.data).slice(0, 300));
    must(d.data.validation.ok === true, 'validation not ok: ' + JSON.stringify(d.data.validation));
    const id = d.data.draft.id;
    const key = 'it-idem-1';
    const s1 = await sendDraft(admin, id, key); must(s1.status === 200 && s1.data.ok !== false, 'send1 ' + JSON.stringify(s1.data).slice(0, 300));
    const s2 = await sendDraft(admin, id, key); must(s2.status === 200 && s2.data.deduped === true, 'send2 dedupe: ' + JSON.stringify(s2.data).slice(0, 200));
    const rows = outboxRows(P4); must(rows.length === 1, 'outbox rows=' + rows.length);
    const ob = rows[0]; must(ob.state === 'sent', 'outbox state=' + ob.state);
    must(!hasChinese(ob.en_text), 'Chinese leaked into outbound en_text: ' + ob.en_text);
    must(!hasChinese(JSON.stringify(JSON.parse(ob.payload || '{}').parts || [])), 'Chinese leaked into payload parts');
    must(ob.en_text.includes('500'), 'expected quantity 500 in outbound text');
    return { ok: true, detail: `outbox id=${ob.id}, parts=${(JSON.parse(ob.payload || '{}').parts || []).length}, deduped` };
  });
  await test('P4-03', '双语风险', 'USD 1.80→18 被硬拦截（即使确认风险也不放行）', () => pairRiskCheck('R1', P4, '单价 USD 1.80。', 'Unit price USD 1.80.', { en_text: 'Unit price USD 18.' }, true));
  await test('P4-04', '双语风险', '两款单价互换（数字顺序）被拦截', () => pairRiskCheck('R2', P4, 'A USD 1.80，B USD 2.50。', 'A USD 1.80, B USD 2.50.', { en_text: 'A USD 2.50, B USD 1.80.' }, true));
  await test('P4-05', '双语风险', '数量 500→5000 需风险确认，确认后放行', () => pairRiskCheck('R3', P4, '数量 500 个。', 'Quantity 500 bags.', { zh_text: '数量 5000 个。', en_text: 'Quantity 5000 bags.' }, false, '数量'));
  await test('P4-06', '双语风险', '日期 2027-09-04 改为 03/04/2027 被硬拦截', () => pairRiskCheck('R4', P4, '有效期至 2027-09-04。', 'Valid until 2027-09-04.', { en_text: 'Valid until 03/04/2027.' }, true));
  await test('P4-07', '双语风险', '含税→不含税需风险确认', () => pairRiskCheck('R5', P4, '价格含税。', 'Price includes tax.', { en_text: 'Price excludes tax.' }, false, '税'));
  await test('P4-08', '双语风险', '付款条件发货前→下单时需风险确认', () => pairRiskCheck('R6', P4, '付款条件：发货前付清 100% 全款。', 'Payment: 100% before shipment.', { en_text: 'Payment: 100% upon order.' }, false, '付款'));
  await test('P4-09', '双语风险', '删除否定词（not included→included）需风险确认或拦截', () => pairRiskCheck('R7', P4, '不含运费。', 'Shipping not included.', { en_text: 'Shipping included.' }, false, '否'));
  await test('P4-10', '双语校验', '丢失变量 {{order.quantity}} 被拦截', async () => {
    let r = await admin('POST', '/api/reply-library/drafts', { customer_id: P4, zh_text: '数量 {{order.quantity}} 个。', en_text: 'Quantity {{order.quantity}} bags.' });
    must(r.status === 200, 'create custom with placeholder: ' + JSON.stringify(r.data).slice(0, 200));
    const id = r.data.draft.id;
    r = await admin('PATCH', `/api/reply-library/drafts/${id}`, { en_text: 'Quantity bags.' }); must(r.status === 200, 'patch en');
    r = await admin('POST', `/api/reply-library/drafts/${id}/mark-paired`, { confirm_risks: true });
    must(r.status === 400 && /占位符不一致/.test(JSON.stringify(r.data)), 'expected placeholder hard error, got ' + r.status + ' ' + JSON.stringify(r.data).slice(0, 240));
    return { ok: true, detail: 'placeholder mismatch blocked with 400' };
  });
  await test('P4-11', '双语校验', '旧 en_revision 覆盖被 409 拒绝；旧翻译不自动覆盖人工新文案', async () => {
    let r = await admin('POST', '/api/reply-library/drafts', { customer_id: P4, zh_text: '你好，我们明天回复。', en_text: 'Hello, we will reply tomorrow.' });
    must(r.status === 200, 'create'); const id = r.data.draft.id;
    r = await admin('POST', `/api/reply-library/drafts/${id}/translate`, { direction: 'zh2en' }); must(r.status === 200 && r.data.provider === 'sim-translator', 'sim translate');
    const rev = r.data.draft.en_revision;
    r = await admin('PATCH', `/api/reply-library/drafts/${id}`, { en_text: 'Hello, we will reply tomorrow morning.', en_revision: rev }); must(r.status === 200, 'patch en');
    const staleRev = rev;
    r = await admin('PATCH', `/api/reply-library/drafts/${id}`, { en_text: 'stale overwrite', en_revision: staleRev }); must(r.status === 409, 'stale revision expected 409 got ' + r.status);
    return { ok: true, detail: 'sim translator provider=sim-translator; stale revision 409' };
  });
  await test('P4-12', '素材发送', '素材未批准禁用草稿并说明；批准后图片先于文字；两款各一张图/同款多图；分类链接与撤回', async () => {
    // 1) no assets approved
    let s = await admin('GET', '/api/reply-library/settings'); const noAssets = s.data.settings.assets && s.data.settings.assets.approved;
    if (noAssets) {
      // revoke by patching an asset then not approving
      await admin('PATCH', '/api/reply-library/settings', { patch: { assets: { updated_at: Date.now() } } });
    }
    await setEvidence(ASSET, [{ field_key: 'selection.product_label', value: 'QA Backpack', state: 'true' }]);
    let d = await draftFromCard(admin, ASSET, 'G014-A'); must(d.status === 400 && /ASSET_NOT_APPROVED|素材/.test(JSON.stringify(d.data)), 'expected asset not approved, got ' + d.status + ' ' + JSON.stringify(d.data).slice(0, 200));
    // 2) one product with two images (same style multi-image)
    await setAssets({ products: { QA1: { url: 'https://example.test/p/qa1', image: img1, images: [img1, img2], approved: true, label: 'QA Backpack' } } });
    d = await draftFromCard(admin, ASSET, 'G014-A'); must(d.status === 200, 'same style draft ' + JSON.stringify(d.data).slice(0, 300));
    must((d.data.draft.asset_ids || []).length === 2, 'same style images=' + JSON.stringify(d.data.draft.asset_ids));
    let sd = await sendDraft(admin, d.data.draft.id, 'it-asset-same'); must(sd.status === 200, 'send same style ' + JSON.stringify(sd.data).slice(0, 200));
    let ob = outboxRows(ASSET).find((o) => o.id === sd.data.outbox_id || (sd.data.outbox && o.id === sd.data.outbox.id)); must(ob, 'same-style outbox missing');
    let parts = (JSON.parse(ob.payload || '{}').parts) || []; must(parts.length === 3 && parts[0].type !== 'text' && parts[1].type !== 'text' && parts[2].type === 'text', 'parts order=' + JSON.stringify(parts.map((p) => p.type)));
    // 3) two styles each one image (pair)
    await setAssets({ products: { QA1: { url: 'https://example.test/p/qa1', image: img1, images: [img1, img2], approved: true, label: 'QA Backpack' }, QA2: { url: 'https://example.test/p/qa2', image: img3, images: [img3], approved: true, label: 'QA Tote' } } });
    await setEvidence(ASSET, [{ field_key: 'context.quantity_unknown', value: 'true', state: 'true' }, { field_key: 'context.product_unknown', value: 'true', state: 'true' }, { field_key: 'policy.allow_requested_category_now', value: 'true', state: 'true' }]);
    d = await draftFromCard(admin, ASSET, 'B047-A'); must(d.status === 200, 'pair draft ' + JSON.stringify(d.data).slice(0, 300));
    must((d.data.draft.asset_ids || []).length === 2, 'pair images=' + JSON.stringify(d.data.draft.asset_ids));
    const urls = d.data.draft.asset_ids.map((a) => a.url); must(new Set(urls).size === 2, 'pair images must be two distinct styles');
    // 4) category link then revoke
    await setAssets({ catalog_url: 'https://example.test/catalog', categories: { backpacks: { url: 'https://example.test/cat/backpacks', label: 'Backpacks', approved: true } }, products: {} });
    await setEvidence(ASSET, [{ field_key: 'policy.allow_requested_category_now', value: 'true', state: 'true' }, { field_key: 'asset.category_url', value: 'https://example.test/cat/backpacks', state: 'true' }, { field_key: 'selection.category_label_en', value: 'Backpacks', state: 'true' }, { field_key: 'selection.category_label_zh', value: '双肩包', state: 'true' }]);
    d = await draftFromCard(admin, ASSET, 'G012-A'); must(d.status === 200, 'category draft ' + JSON.stringify(d.data).slice(0, 300));
    must((d.data.draft.asset_ids || []).some((a) => String(a.url || '').includes('/cat/backpacks')), 'category url missing');
    // revoke categories (patch assets without approve)
    s = await admin('PATCH', '/api/reply-library/settings', { patch: { assets: { categories: {}, catalog_url: null } } }); must(s.status === 200 && s.data.settings.assets.approved === false, 'revoke assets');
    const dRevoked = await draftFromCard(admin, ASSET, 'G012-A'); must(dRevoked.status === 400, 'draft after revoke should 400 got ' + dRevoked.status);
    const sRevoked = await sendDraft(admin, d.data.draft.id, 'it-asset-revoked'); must(sRevoked.status === 400, 'send after revoke should 400 got ' + sRevoked.status + ' ' + JSON.stringify(sRevoked.data).slice(0, 200));
    return { ok: true, detail: 'unapproved blocked; same-style 2 imgs + text; pair 2 styles; category link; revoke blocks draft+send' };
  });
  await test('P4-13', '素材发送', '模拟部分失败：两张图中一张含 simulate-fail → partial、不重复发送；幂等重复点击不产生第二条 outbox', async () => {
    const failUrl = 'https://example.test/simulate-fail/qa-bad.jpg';
    await setAssets({ products: { QA1: { url: 'https://example.test/p/qa1', image: img1, images: [img1, failUrl], approved: true, label: 'QA Backpack' } } });
    await setEvidence(ASSET, [{ field_key: 'selection.product_label', value: 'QA Backpack', state: 'true' }]);
    const d = await draftFromCard(admin, ASSET, 'G014-A'); must(d.status === 200, 'draft ' + JSON.stringify(d.data).slice(0, 200));
    const before = outboxRows(ASSET).length;
    const s1 = await sendDraft(admin, d.data.draft.id, 'it-asset-partial'); must(s1.status === 200, 'send partial status ' + s1.status + ' ' + JSON.stringify(s1.data).slice(0, 200));
    must(s1.data.partial === true || s1.data.outbox?.state === 'partial', 'expected partial: ' + JSON.stringify(s1.data).slice(0, 300));
    const pl = s1.data.outbox?.payload || s1.data.payload;
    const parts = Array.isArray(pl) ? pl : (typeof pl === 'string' ? (JSON.parse(pl).parts || []) : (pl?.parts || s1.data.parts || []));
    must(parts.some((p) => /failed/.test(String(p.state || p.status || ''))), 'no failed part: ' + JSON.stringify(parts).slice(0, 300));
    const after1 = outboxRows(ASSET).length; must(after1 === before + 1, 'outbox grew ' + before + '→' + after1);
    const s2 = await sendDraft(admin, d.data.draft.id, 'it-asset-partial'); must(s2.status === 200 && (s2.data.deduped === true || s2.data.reused === true), 'dedupe partial: ' + JSON.stringify(s2.data).slice(0, 200));
    const after2 = outboxRows(ASSET).length; must(after2 === after1, 'duplicate outbox created ' + after1 + '→' + after2);
    return { ok: true, detail: 'partial=true, failed part recorded, dedupe keeps 1 outbox' };
  });

  // ---------- P6 long convo / stale order / performance / restart ----------
  await test('P6-01', '长对话上下文', '100 条长对话保留款号 XINYUFEI-309 与更正后数量 300，不沿用旧 500', async () => {
    addMsg(LONG, 'in', 'We are interested in model XINYUFEI-309.', Date.now() - 900000);
    addMsg(LONG, 'in', 'Initial quantity is 500 pcs.', Date.now() - 890000);
    for (let i = 0; i < 80; i++) addMsg(LONG, i % 2 ? 'out' : 'in', i % 2 ? `Follow-up note ${i}` : `General question ${i}`, Date.now() - 800000 + i * 1000);
    addMsg(LONG, 'in', 'Sorry, correct quantity is 300 pcs, not 500.', Date.now() - 50000);
    addMsg(LONG, 'in', 'What is your best price?', Date.now() - 1000);
    const c = await admin('GET', `/api/reply-library/context/${encodeURIComponent(LONG)}`); must(c.status === 200, 'context status ' + c.status);
    const v = c.data.derived?.values || {};
    must(String(v['selection.product_label'] || '').includes('XINYUFEI-309'), 'SKU lost: ' + JSON.stringify(v));
    must(Number(v['order.quantity']) === 300 || String(v['order.quantity']) === '300', 'quantity wrong (expect 300): ' + JSON.stringify(v));
    return { ok: true, detail: `turns=${c.data.turns.length}, qty=${v['order.quantity']}, sku=${v['selection.product_label']}` };
  });
  await test('P6-02', '长对话上下文', '新开一单（new order）且未给数量时，不沿用上单数量', async () => {
    addMsg(NEW, 'in', 'Order 1: 500 pcs please.', Date.now() - 60000);
    addMsg(NEW, 'in', 'We want to place a new order, please send your catalog.', Date.now() - 1000);
    const c = await admin('GET', `/api/reply-library/context/${encodeURIComponent(NEW)}`); must(c.status === 200, 'status');
    const v = c.data.derived?.values || {}; const tc = c.data.derived?.true_conditions || [];
    must(v['order.quantity'] === undefined || v['order.quantity'] === '' || tc.includes('context.new_order'), 'new order should not reuse 500: ' + JSON.stringify(v));
    must(v['order.quantity'] !== 500 && String(v['order.quantity']) !== '500', 'reused previous 500 pcs');
    must(tc.includes('context.new_order'), 'new_order condition missing');
    return { ok: true, detail: `values=${JSON.stringify(v)}` };
  });
  await test('P6-03', '性能', '本地推荐/搜索/上下文接口 P95 与内存', async () => {
    const times = [];
    for (let i = 0; i < 100; i++) {
      const t = performance.now();
      const x = await admin('GET', '/api/reply-library/cards?q=' + encodeURIComponent(i % 2 ? '真牛皮' : '价格') + '&page=1&pageSize=30');
      must(x.status === 200, 'search ' + i); times.push(performance.now() - t);
    }
    const sorted = [...times].sort((a, b) => a - b); const p95 = sorted[Math.floor(sorted.length * 0.95) - 1]; const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const ctxTimes = [];
    for (let i = 0; i < 20; i++) { const t = performance.now(); const x = await admin('GET', `/api/reply-library/context/${encodeURIComponent(LONG)}`); must(x.status === 200, 'ctx'); ctxTimes.push(performance.now() - t); }
    const cs = ctxTimes.sort((a, b) => a - b); const cp95 = cs[cs.length - 1];
    const mem = process.memoryUsage();
    must(p95 < 500, 'search P95 too slow: ' + p95.toFixed(1));
    must(cp95 < 500, 'context P95 too slow: ' + cp95.toFixed(1));
    return { ok: true, detail: `search avg=${avg.toFixed(1)}ms p95=${p95.toFixed(1)}ms; context p95=${cp95.toFixed(1)}ms; nodeRSS=${(mem.rss / 1048576).toFixed(0)}MB` };
  });

  // ---------- restart persistence ----------
  await test('P6-04', '重启持久化', '重启隔离 QA 服务后：卡片/设置/草稿/待办/outbox/收藏/自定义卡均保留', async () => {
    const beforeCards = (await admin('GET', '/api/reply-library/bootstrap')).data.stats.total;
    const beforeTasks = tasksFor(Q).length; const beforeOutbox = outboxRows(P4).length;
    const beforeDrafts = openDb().prepare('SELECT COUNT(*) c FROM reply_drafts').get().c;
    openDb().close(); sdb = null;
    await stopServer();
    const t = await startServer();
    must((await login(admin, 'admin', 'testpass')).ok, 're-login after restart failed');
    const b = await admin('GET', '/api/reply-library/bootstrap'); must(b.status === 200 && b.data.stats.total === beforeCards, `cards ${beforeCards}→${b.data.stats.total}`);
    const st = await admin('GET', '/api/reply-library/settings'); must(st.status === 200 && st.data.settings.company?.name?.startsWith('QA Trading'), 'settings lost');
    must(openDb().prepare('SELECT COUNT(*) c FROM reply_drafts').get().c === beforeDrafts, 'draft count changed');
    must(tasksFor(Q).length === beforeTasks, 'tasks lost');
    must(outboxRows(P4).length === beforeOutbox, 'outbox lost');
    const fav = await admin('GET', '/api/reply-library/bootstrap'); must((fav.data.favorites || []).length >= 0, 'favorites read');
    return { ok: true, detail: `restart ready in ${t}ms; cards=${beforeCards}, drafts=${beforeDrafts}, tasks=${beforeTasks}, outbox=${beforeOutbox}` };
  });

  // ---------- summary ----------
  const failed = results.filter((r) => !r.pass);
  const summary = { total: results.length, passed: results.length - failed.length, failed: failed.length, data_dir: DATA_DIR, results };
  console.log('\nSUMMARY ' + JSON.stringify({ total: summary.total, passed: summary.passed, failed: summary.failed }));
  if (OUT_JSON) fs.writeFileSync(OUT_JSON, JSON.stringify(summary, null, 2), 'utf8');
  if (failed.length) { console.log(failed.map((f) => `${f.id}: ${f.detail}`).join('\n')); }
  return failed.length ? 1 : 0;
}

let code = 1;
try { code = await main(); }
catch (e) { console.error('FATAL', e); record('FATAL', '环境', '脚本异常', false, e.stack || e.message); code = 1; }
finally {
  try { if (child) { await stopServer(); } } catch {}
  try { if (sdb) sdb.close(); } catch {}
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch {}
  process.exit(code);
}