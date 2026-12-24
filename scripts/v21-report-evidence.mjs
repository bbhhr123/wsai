// 生成 v2.1 本地证据：逐卡 hash、迁移与回滚、性能原始数据。仅隔离临时 DB。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const root = process.cwd();
const pkg = process.env.WSAI_V21_PACKAGE || path.resolve(root, '..', 'WSAI-人工快捷回复-本地推荐交付-v2.1');
const reportDir = process.env.WSAI_REPORT_DIR || path.resolve(root, '..', 'WSAI-人工快捷回复-本地接入-report');
const tmp = fs.mkdtempSync(path.join(reportDir, 'tests', 'v21-evidence-'));
Object.assign(process.env, { DATA_DIR: tmp, WSAI_REPLY_SOURCE_DIR: pkg, WSAI_KB_FILE: path.join(root, 'data/kb/kb.json'), LLM_API_KEY: 'disabled', LLM_BASE_URL: 'https://offline.invalid', WSAI_UI_FIXTURE: '1', KB_BACKUP_DISABLE: '1', WSAI_SIM_ONLY: '1' });
globalThis.fetch = async () => { throw Error('QA offline: outbound blocked'); };
const dbMod = await import('../src/db.js');
const db = dbMod.db;
const store = await import('../src/replystore.js');
const brain = await import('../src/replybrain.js');
const sha = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex');
const read = (f) => JSON.parse(fs.readFileSync(path.join(pkg, f), 'utf8'));
const raw = [...read('01-完整回复内容/通用行业回复库.json'), ...read('01-完整回复内容/箱包行业回复库.json'), ...read('01-完整回复内容/内部动作卡.json')];
const fixes = read('01-完整回复内容/GPT批准的v2.1修正.json');
const fixMap = new Map(fixes.map((x) => [x.card_id, x]));
const src = raw.map((x) => { const fx = fixMap.get(x.id); return fx ? { ...x, ...fx.patch } : { ...x }; });
const keys = ['id', 'scene_id', 'scope', 'title_zh', 'zh', 'en', 'guards', 'question_fields', 'task_on_confirm', 'asset_request', 'revision', 'content_version', 'auto_send', 'sendable', 'kind'];
const norm = (o) => {
  const out = {};
  for (const k of keys) {
    if (k === 'guards' || k === 'question_fields') out[k] = JSON.stringify(Array.isArray(o[k]) ? o[k] : (() => { try { return JSON.parse(o[k] || '[]'); } catch { return []; } })());
    else if (k === 'auto_send' || k === 'sendable') out[k] = o[k] === true || o[k] === 1 ? 1 : 0;
    else if (k === 'revision') out[k] = Number(o[k] || 1);
    else if (['task_on_confirm', 'asset_request', 'content_version', 'title_zh', 'zh', 'en', 'scope', 'scene_id'].includes(k)) out[k] = o[k] == null ? '' : String(o[k]);
    else if (o[k] !== undefined) out[k] = o[k];
  }
  return out;
};
store.initReplyConfig(true);
const beforeCount = db.prepare('SELECT COUNT(*) n FROM reply_cards').get().n;
const p1 = store.previewImport('default', { sourceDir: pkg });
if (!p1.ok) { console.error(p1.errors); process.exit(1); }
const c1 = store.commitImport('default', { importId: p1.import_id, sourceDir: pkg });
const rows1 = db.prepare("SELECT * FROM reply_cards WHERE workspace_id='default' AND deleted_at=0").all();
const rowMap = new Map(rows1.map((r) => [r.id, r]));
const diffs = [];
for (const s of src) {
  const r = rowMap.get(s.id);
  if (!r) { diffs.push({ id: s.id, reason: 'missing in db' }); continue; }
  const a = sha(norm(s)); const b = sha(norm(r));
  if (a !== b) diffs.push({ id: s.id, source_hash: a, db_hash: b });
}
const extra = rows1.filter((r) => !src.some((s) => s.id === r.id)).map((r) => r.id);
const hashReport = { at: new Date().toISOString(), source_dir: pkg, source_cards: src.length, gpt_corrections_applied: fixes.map((x) => ({ id: x.card_id, revision: x.patch.revision, content_version: x.patch.content_version, sha256: sha(norm({ ...(raw.find((r) => r.id === x.card_id) || {}), ...x.patch })) })), db_cards: rows1.length, hash_equal: diffs.length, diffs, extra_in_db: extra, source_seed_review: src.filter((c) => c.status === 'seed_review' || !c.status).length, source_auto_send_true: src.filter((c) => c.auto_send === true).length, db_status_counts: rows1.reduce((m, r) => (m[r.status] = (m[r.status] || 0) + 1, m), {}), db_auto_send_true: rows1.filter((r) => r.auto_send === true).length, status: diffs.length === 0 && extra.length === 0 && rows1.length === src.length ? 'pass' : 'fail' };
fs.writeFileSync(path.join(reportDir, '内容逐卡hash核对.json'), JSON.stringify(hashReport, null, 2));
// 回滚演练：同源二次导入形成 import 记录，再回滚到上一版，核对卡片哈希集合不变
const beforeRollback = rows1.map((r) => sha(norm(r))).sort().join('|');
const p2 = store.previewImport('default', { sourceDir: pkg });
const c2 = store.commitImport('default', { importId: p2.import_id, sourceDir: pkg });
let rb = null; try { rb = store.rollbackImport('default', c2.import_id, 1); } catch (e) { rb = { ok: false, error: e.message }; }
const rows2 = db.prepare("SELECT * FROM reply_cards WHERE workspace_id='default' AND deleted_at=0").all();
const afterRollback = rows2.map((r) => sha(norm(r))).sort().join('|');
const mig = { at: new Date().toISOString(), temp_db: tmp, before_count: beforeCount, preview_ok: p1.ok, commit1: { ok: !!c1, import_id: p1.import_id }, reimport: { commit_ok: !!c2, import_id: p2.import_id }, rollback: rb, counts: { after_import: rows1.length, after_rollback: rows2.length }, hashes_intact_after_rollback: beforeRollback === afterRollback, status: p1.ok && rows1.length === src.length && beforeRollback === afterRollback ? 'pass' : 'fail' };
fs.writeFileSync(path.join(reportDir, '数据迁移与回滚.json'), JSON.stringify(mig, null, 2));
// 性能：540 卡实际库 + 真实夹具上下文，预热后 200 次推荐（只读）。
store.initReplyConfig(false);
for (const c of db.prepare("SELECT id FROM reply_cards WHERE workspace_id='default' AND status='seed_review'").all()) db.prepare("UPDATE reply_cards SET status='active', seed_revision=revision WHERE workspace_id='default' AND id=?").run(c.id);
const fx = read('04-验收与测试/180组业务输入夹具.json').cases[0];
const inp = fx.input; const cid = String(inp.customer_id);
dbMod.touchContact(cid, 'PERF', ''); dbMod.updateContact(cid, { name: 'PERF', workspace_id: 'default', status: 'human', ai_followup_on: 1, ai_followup_hold: 0, needs_human: 0 });
const turns = (inp.messages || []).map((m, i) => ({ id: String(m.id || i), jid: cid, dir: ['buyer', 'customer'].includes(m.role) ? 'in' : 'out', sender: ['buyer', 'customer'].includes(m.role) ? 'customer' : 'human', type: 'text', text: String(m.text || ''), ts: Date.parse(fx.clock || '2026-12-24T12:00:00Z') + i * 1000 }));
const contact = dbMod.getContact(cid); const lat = [];
for (let i = 0; i < 220; i++) {
  const t = performance.now();
  brain.recommendLocal('default', { customer_id: cid, opportunity_id: String(inp.opportunity_id || ''), channel_account_id: 'sim-only', turns, evidence: {}, contact, limit: 5, request_id: `perf_${i}` });
  const d = performance.now() - t; if (i >= 20) lat.push(d);
}
lat.sort((a, b) => a - b);
const q = (p) => Math.round(lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] * 100) / 100;
const perf = { at: new Date().toISOString(), node: process.version, platform: process.platform, cards_in_db: rows2.length, note: '隔离临时库 540 卡、真实本地推荐函数、单并发 200 次采样；5000 卡冷启动与 HTTP 1000 请求 10 并发未测。', samples: lat.length, warmup: 20, p50_ms: q(0.5), p95_ms: q(0.95), p99_ms: q(0.99), max_ms: Math.round(lat[lat.length - 1] * 100) / 100, avg_ms: Math.round(lat.reduce((a, b) => a + b, 0) / lat.length * 100) / 100, status: q(0.95) <= 100 ? 'pass' : 'fail' };
fs.writeFileSync(path.join(reportDir, '性能原始数据.json'), JSON.stringify(perf, null, 2));
console.log(JSON.stringify({ hash: hashReport.status, diffs: diffs.length, mig: mig.status, perf: { p50: perf.p50_ms, p95: perf.p95_ms, p99: perf.p99_ms, max: perf.max_ms, status: perf.status } }, null, 2));
try { db.close(); } catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(0);