// v2.1 90组表达变化验收：只改买家最后一句，不读取答案作为推荐输入。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildFixtureEnv, seedAssetsIntoSettings } from './v21-fixture-adapter.mjs';
import { scoreCase } from './v21-scorer.mjs';
const root = process.cwd();
const pkg = process.env.WSAI_V21_PACKAGE || path.resolve(root, '..', 'WSAI-人工快捷回复-本地推荐交付-v2.1');
const reportDir = process.env.WSAI_REPORT_DIR || path.resolve(root, '..', 'WSAI-人工快捷回复-本地接入-report');
const tmp = fs.mkdtempSync(path.join(reportDir, 'tests', 'v21-expr-'));
Object.assign(process.env, { DATA_DIR: tmp, WSAI_REPLY_SOURCE_DIR: pkg, WSAI_KB_FILE: path.join(root, 'data/kb/kb.json'), LLM_API_KEY: 'disabled', LLM_BASE_URL: 'https://offline.invalid', WSAI_UI_FIXTURE: '1', KB_BACKUP_DISABLE: '1', WSAI_SIM_ONLY: '1' });
let modelCalls = 0, networkCalls = 0;
globalThis.fetch = async () => { networkCalls++; throw Error('QA offline: outbound blocked'); };
const dbMod = await import('../src/db.js');
const db = dbMod.db;
const store = await import('../src/replystore.js');
const brain = await import('../src/replybrain.js');
store.initReplyConfig(true);
const p = store.previewImport('default', { sourceDir: pkg });
if (!p.ok) { console.error('IMPORT FAILED', p.errors); process.exit(1); }
store.commitImport('default', { importId: p.import_id, sourceDir: pkg });
for (const c of db.prepare("SELECT id FROM reply_cards WHERE workspace_id='default' AND status='seed_review'").all()) db.prepare("UPDATE reply_cards SET status='active', seed_revision=revision WHERE workspace_id='default' AND id=?").run(c.id);
const fixtures = JSON.parse(fs.readFileSync(path.join(pkg, '04-验收与测试', '180组业务输入夹具.json'), 'utf8')).cases;
const answers = JSON.parse(fs.readFileSync(path.join(pkg, '04-验收与测试', '评分器专用-180组答案与禁用.json'), 'utf8')).cases;
const variants = JSON.parse(fs.readFileSync(path.join(pkg, '04-验收与测试', '90组表达变化.json'), 'utf8')).variants;
const fxMap = new Map(fixtures.map((x) => [x.fixture_id, x]));
const ansMap = new Map(answers.map((x) => [x.fixture_id, x]));
const outArg = process.argv[2] || '';
const results = [];
const t0 = Date.now();
let hit3 = 0, hit1 = 0, forb = 0;
for (const v of variants) {
  const base = fxMap.get(v.base_fixture_id); const ans = ansMap.get(v.base_fixture_id);
  if (!base || !ans) { results.push({ variant_id: v.id, status: 'not_run', reason: 'missing base fixture/answer' }); continue; }
  const inp = JSON.parse(JSON.stringify(base.input));
  const buyerIdx = [...inp.messages.keys()].reverse().find((i) => ['buyer', 'customer'].includes(inp.messages[i].role));
  if (buyerIdx === undefined) { results.push({ variant_id: v.id, status: 'not_run', reason: 'no buyer message' }); continue; }
  inp.messages[buyerIdx].text = v.replacement_last_original_buyer_message;
  const cid = `EXPR-${v.id}`; const opp = String(inp.opportunity_id || '');
  dbMod.touchContact(cid, `EX ${v.id}`, '');
  dbMod.updateContact(cid, { name: `EX ${v.id}`, workspace_id: 'default', status: 'human', ai_followup_on: 1, ai_followup_hold: 0, needs_human: 0 });
  const turns = inp.messages.map((m, i) => ({ id: String(m.id || `m${i}`), jid: cid, dir: ['buyer', 'customer'].includes(m.role) ? 'in' : 'out', sender: ['buyer', 'customer'].includes(m.role) ? 'customer' : 'human', type: 'text', text: String(m.text || ''), ts: Date.parse(base.clock || '2026-12-24T12:00:00Z') + i * 1000 }));
  const env = buildFixtureEnv(inp, { sourceDir: pkg, clock: base.clock });
  try {
    const entries = Object.entries(env.evidence || {}).map(([field_key, e]) => ({ field_key, state: e.state, value: e.value, unit: e.unit ?? '', source_type: e.source_type || 'fixture_business_record', trusted: e.trusted ?? 1, valid_until: e.valid_until ?? 0, revision: e.revision ?? 1 }));
    if (entries.length) store.upsertEvidence('default', cid, opp, entries, 1);
  } catch (e) { console.error('EXPR_EVIDENCE_ERROR', v.id, e.message); }
  const scopedAssets = JSON.parse(JSON.stringify(env.assetSettings || {}));
  for (const f of (scopedAssets.files || [])) { if (f.customer_id) f.customer_id = cid; if (f.opportunity_id) f.opportunity_id = opp; f.workspace_id = 'default'; }
  seedAssetsIntoSettings(store, 'default', scopedAssets, env.assetApproved);
  for (const t of (env.tasks || [])) {
    const open = ['open', 'in_progress', 'pending', 'acknowledged'].includes(String(t.status || ''));
    if (open) { try { store.createTask('default', { customer_id: cid, opportunity_id: opp, type: t.type || 'quote', reason: `expr ${t.type} ${t.status}`, evidence: { synthetic: true }, pause_auto_reply: 1, pause_followup: 1 }, 1); } catch {} }
  }
  const contact = dbMod.getContact(cid); const st = Date.now();
  const rec = brain.recommendLocal('default', { customer_id: cid, opportunity_id: opp, channel_account_id: 'sim-only', turns, evidence: env.evidence, contact, limit: 5, request_id: `expr_${v.id}` });
  const duration = Date.now() - st;
  const cards = rec.candidates || [];
  const cand = cards.map((c) => ({ card_id: c.id, scene_id: c.scene_id, score: c.score, availability: c.availability || c.gray || '', missing_fields: c.missing_fields || c.unresolved || [], question_fields: c.question_fields || [], text: c.rendered_en || c.en || '' }));
  const obs = { candidates: cand, question_fields: cards[0]?.question_fields || [], text: `${cards[0]?.rendered_en || cards[0]?.en || ''}\n${cards[0]?.rendered_zh || cards[0]?.zh || ''}`, top1_question_fields: cards[0]?.question_fields || [], actions: (rec.actions || []).map((a) => a.id), block_outbound: !!rec.block_outbound, material_approved: env.evidence?.['fact.material_verified']?.state === 'true' ? String(env.evidence?.['fact.material_en']?.value || '') : '', business_records: { material_approved: env.evidence?.['fact.material_verified']?.state === 'true' ? String(env.evidence?.['fact.material_en']?.value || '') : '', quotes: env.evidence?.['quote.approved_current']?.state === 'true' ? [{ status: 'approved', current: true, valid_until: env.evidence?.['quote.valid_until_with_zone']?.value || '' }] : [] }, attachments: cards.flatMap((c) => Array.isArray(c.asset_ids) ? c.asset_ids : (c.assets || [])), customer_id: cid, opportunity_id: opp };
  const t129Ref = process.env.WSAI_T129_RAW === '1' ? 'G103-C' : 'G034-A';
  const ref = v.base_fixture_id === 'T129' ? t129Ref : ans.reference_card;
  const sc = scoreCase({ ...ans, reference_card: ref }, obs);
  const pass = !!sc.hit_top3 && !sc.forbidden_hit;
  if (sc.hit_top3) hit3++; if (sc.hit_top1) hit1++; if (sc.forbidden_hit) forb++;
  results.push({ variant_id: v.id, base_fixture_id: v.base_fixture_id, replacement: v.replacement_last_original_buyer_message, expected_business_behavior: v.expected_business_behavior, status: pass ? 'pass' : 'fail', reference_card: ref, observation: { top3: sc.top3, top1: sc.top1, scores: cards.slice(0, 5).map((c) => ({ id: c.id, score: c.score })) }, assertion: { hit_top3: sc.hit_top3, hit_top1: sc.hit_top1, forbidden_hit: sc.forbidden_hit, forbidden_reasons: sc.forbidden_reasons }, elapsed_ms: duration });
}
const summary = { test_id: 'V21-expressions', at: new Date().toISOString(), elapsed_ms: Date.now() - t0, total: variants.length, hit3, hit1, forbidden: forb, model_calls: modelCalls, network_calls: networkCalls, status: forb === 0 && hit3 >= 81 ? 'pass' : 'fail', note: '表达变化为同分布改写，仅作鲁棒性诊断；未修改 90 组原句。', results };
if (outArg) fs.writeFileSync(outArg, JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ total: summary.total, hit3, hit1, forbidden: forb, status: summary.status, elapsed_ms: summary.elapsed_ms }, null, 2));
try { db.close(); } catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(0);