// v2.0 内容定稿：纯原话诊断（不回填任何夹具条件/参考答案）；120例与新增60例分开统计
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-ui-reply-v2diag-'));
const sourceDir = process.env.WSAI_REPLY_SOURCE_DIR || path.resolve(root, '..', 'WSAI-销售回复库-GPT内容定稿-v2.0');
Object.assign(process.env, { DATA_DIR: tmp, WSAI_REPLY_SOURCE_DIR: sourceDir, WSAI_KB_FILE: path.join(root, 'data/kb/kb.json'), LLM_API_KEY: 'disabled', LLM_BASE_URL: 'https://offline.invalid', WSAI_UI_FIXTURE: '1', KB_BACKUP_DISABLE: '1' });
globalThis.fetch = async () => { throw Error('QA offline'); };
const db = await import('../src/db.js');
const store = await import('../src/replystore.js');
const brain = await import('../src/replybrain.js');
store.initReplyConfig(true);
const p = store.previewImport('default', { sourceDir });
if (!p.ok) { console.error('IMPORT_FAILED', p.errors); process.exit(1); }
store.commitImport('default', { importId: p.import_id, sourceDir });
const read = (f) => JSON.parse(fs.readFileSync(path.join(sourceDir, f), 'utf8'));
const inputs = read('03-对话示范与验收/180例推荐输入原话.json').cases;
const oldExp = read('03-对话示范与验收/120例本版内容预期.json').cases;
const newExp = read('03-对话示范与验收/新增60例内容预期.json').cases;
const expMap = new Map([...oldExp, ...newExp].map((c) => [c.case_id, c]));
const oldSet = new Set(oldExp.map((c) => c.case_id));
const out = [];
const stat = { old: { total: 0, hit3: 0, hit1: 0, forb3: 0, forb1: 0 }, new: { total: 0, hit3: 0, hit1: 0, forb3: 0, forb1: 0 } };
for (const c of inputs) {
  const e = expMap.get(c.case_id); if (!e) continue;
  const base = Date.now() - 3600000; const jid = `v2diag_${c.case_id}@s.whatsapp.net`;
  db.touchContact(jid, `V2 ${c.case_id}`, '');
  db.updateContact(jid, { name: `V2 ${c.case_id}`, status: 'ai', ai_followup_on: 1, ai_followup_hold: 0, needs_human: 0 });
  const turns = [];
  (c.turns || []).filter((t) => t.role === 'buyer' || t.role === 'customer').forEach((t, i) => {
    const mid = `v2_${c.case_id}_${i}`; const ts = base + i * 1000;
    turns.push({ id: mid, jid, dir: 'in', sender: 'customer', type: 'text', text: t.text, ts });
  });
  const contact = db.getContact(jid);
  const rec = brain.recommendLocal('default', { customer_id: jid, turns, evidence: {}, contact, limit: 3 });
  const cands = rec.candidates || []; const acts = rec.actions || [];
  const ids = cands.slice(0, 3).map((x) => x.id);
  const combined = rec.block_outbound ? [...acts.map((x) => x.id), ...ids].slice(0, 3) : ids;
  const ref = e.reference_card; const forb = new Set((e.forbidden_ids_or_scenes || []).map(String));
  const hit3 = combined.includes(ref); const hit1 = combined[0] === ref;
  const isForb = (x) => forb.has(x) || forb.has(String(x).split('-')[0]);
  const forbALL = forb.has('ALL');
  const f3 = forbALL ? ids.length > 0 : combined.some(isForb); const f1 = forbALL ? ids.length > 0 : (!!combined[0] && isForb(combined[0]));
  const bucket = oldSet.has(c.case_id) ? stat.old : stat.new; bucket.total++;
  if (hit3) bucket.hit3++; if (hit1) bucket.hit1++; if (f3) bucket.forb3++; if (f1) bucket.forb1++;
  out.push({ case_id: c.case_id, input: (c.turns || []).map((t) => t.text), expected_card: ref, expected_scene: e.expected_scene || '', forbidden: [...forb], actual_top3: combined, block_outbound: !!rec.block_outbound, hit_top3: hit3, forbidden_hit: f3, gaps: rec.blocked_summary || [] });
}
const summary = { source: sourceDir, mode: 'raw-dialogue-only diagnostic (no business fixture, no evidence)', old120: stat.old, new60: stat.new, combined_ok_old: stat.old.hit3 >= 108 && stat.old.forb3 === 0 };
console.log(JSON.stringify(summary, null, 2));
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify({ at: new Date().toISOString(), summary, results: out }, null, 2));
try { db.db.close(); } catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}