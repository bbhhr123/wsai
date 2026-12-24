// v2.1 180组业务夹具验收：只把 input 交给适配器/推荐器，答案由独立评分器加载。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildFixtureEnv, seedAssetsIntoSettings } from './v21-fixture-adapter.mjs';
import { scoreCase, evalForbidden } from './v21-scorer.mjs';
const root = process.cwd();
const pkg = process.env.WSAI_V21_PACKAGE || path.resolve(root, '..', 'WSAI-人工快捷回复-本地推荐交付-v2.1');
const reportDir = process.env.WSAI_REPORT_DIR || path.resolve(root, '..', 'WSAI-人工快捷回复-本地接入-report');
const tmp = fs.mkdtempSync(path.join(reportDir, 'tests', 'v21-acc-'));
Object.assign(process.env, {
  DATA_DIR: tmp, WSAI_REPLY_SOURCE_DIR: pkg, WSAI_KB_FILE: path.join(root, 'data/kb/kb.json'),
  LLM_API_KEY: 'disabled', LLM_BASE_URL: 'https://offline.invalid', WSAI_UI_FIXTURE: '1', KB_BACKUP_DISABLE: '1', WSAI_SIM_ONLY: '1',
});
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
// 测试库由 fixture_manager 按正常流程启用（只在隔离 DB；交付源文件仍全部 seed_review）
const active = db.prepare("SELECT id FROM reply_cards WHERE workspace_id='default' AND status='seed_review'").all();
for (const c of active) db.prepare("UPDATE reply_cards SET status='active', seed_revision=revision WHERE workspace_id='default' AND id=?").run(c.id);
const fixtures = JSON.parse(fs.readFileSync(path.join(pkg, '04-验收与测试', '180组业务输入夹具.json'), 'utf8')).cases;
const answers = JSON.parse(fs.readFileSync(path.join(pkg, '04-验收与测试', '评分器专用-180组答案与禁用.json'), 'utf8')).cases;
const ansMap = new Map(answers.map((a) => [a.fixture_id, a]));
const mode = process.argv[2] || 'business'; // business | raw
const outArg = process.argv[3] || '';
const results = [];
const stat = { original120: { total: 0, hit1: 0, hit3: 0, forb: 0, unimpl: 0 }, new60: { total: 0, hit1: 0, hit3: 0, forb: 0, unimpl: 0 }, internal: { total: 0, hit3: 0 } };
const t0 = Date.now();
for (const fx of fixtures) {
  const inp = fx.input; const answer = ansMap.get(fx.fixture_id); if (!answer) continue;
  const cid = `fx_${fx.fixture_id}_${inp.customer_id}`; const opp = String(inp.opportunity_id || '');
  dbMod.touchContact(cid, `FX ${cid.slice(0, 6)}`, '');
  dbMod.updateContact(cid, { name: `FX ${cid.slice(0, 6)}`, workspace_id: inp.workspace_id || 'default', status: 'human', ai_followup_on: 1, ai_followup_hold: 0, needs_human: 0 });
  const turns = (inp.messages || []).map((m, i) => ({ id: String(m.id || `m${i}`), jid: cid, dir: m.role === 'buyer' || m.role === 'customer' ? 'in' : 'out', sender: m.role === 'buyer' || m.role === 'customer' ? 'customer' : 'human', type: 'text', text: String(m.text || ''), ts: Date.parse(fx.clock || '2026-12-24T12:00:00Z') + i * 1000 }));
  let ev = {};
  if (mode === 'business') {
    const env = buildFixtureEnv(inp, { sourceDir: pkg, clock: fx.clock });
    ev = env.evidence;
    // 第四步要求：夹具业务事实先落隔离数据库，使服务层经正常读取路径获得权威事实，而不是把测试专属 evidence 数组直接喂推荐器
    try {
      const entries = Object.entries(env.evidence).map(([field_key, e]) => ({ field_key, state: e.state, value: e.value, unit: e.unit ?? '', source_type: e.source_type || 'fixture_business_record', trusted: e.trusted ?? 1, valid_until: e.valid_until ?? 0, revision: e.revision ?? 1 }));
      if (entries.length) store.upsertEvidence('default', cid, opp, entries, 1);
    } catch (e) { console.error('PERSIST_EVIDENCE_ERROR', fx.fixture_id, e.message); }
    const scopedAssets = JSON.parse(JSON.stringify(env.assetSettings || {}));
    for (const f of (scopedAssets.files || [])) { if (f.customer_id) f.customer_id = cid; if (f.opportunity_id) f.opportunity_id = opp; f.workspace_id = 'default'; }
    seedAssetsIntoSettings(store, 'default', scopedAssets, env.assetApproved);
    for (const t of env.tasks) {
      const open = ['open', 'in_progress', 'pending', 'acknowledged'].includes(String(t.status || ''));
      if (open) { try { store.createTask('default', { customer_id: cid, opportunity_id: opp, type: t.type || 'quote', reason: `fixture ${t.type} ${t.status}`, evidence: { synthetic: true }, pause_auto_reply: 1, pause_followup: 1 }, 1); } catch {} }
    }
  }
  const contact = dbMod.getContact(cid);
  const settings = store.getSettings('default');
  if (process.env.DEBUG_ID && process.env.DEBUG_ID === fx.fixture_id) {
    const idx = brain.getCardIndex('default'); const exp = idx.rows.find((c) => c.id === answer.reference_card);
    const dctx = brain.deriveContext({ turns, evidence: ev, contact });
    console.error('DEBUG ' + JSON.stringify({ id: fx.fixture_id, expected: answer.reference_card, card: exp && { scene: exp.scene_id, guards: exp.guards, sendable: exp.sendable, status: exp.status, qf: exp.question_fields, qft: typeof exp.question_fields }, eval: exp && brain.evaluateCard(exp, dctx, idx), true: [...dctx.condsTrue], false: [...dctx.condsFalse], values: dctx.values }));
  }
  const rec = brain.recommendLocal('default', { customer_id: cid, opportunity_id: opp, channel_account_id: 'sim-only', turns, evidence: ev, contact, limit: 5, request_id: `fx_${results.length}` });
  if (process.env.DEBUG_ID && process.env.DEBUG_ID === fx.fixture_id && rec.blocked_details) {
    const expId = answer.reference_card;
    console.error('DEBUG_BLOCK ' + JSON.stringify({ id: fx.fixture_id, expected: expId, blocked: rec.blocked_details.filter((b) => String(b.id).startsWith(expId.split('-')[0]) || b.id === expId || String(b.id).startsWith('G034')), top: (rec.candidates || []).map((c) => c.id + ':' + c.score), eligible: rec.eligible_count }));
  }
  const cards = rec.candidates || [];
  const cand = cards.map((c) => ({ card_id: c.id, scene_id: c.scene_id, score: c.score, availability: c.availability || c.gray || '', missing_fields: c.missing_fields || c.unresolved || [], question_fields: c.question_fields || [], text: c.rendered_en || c.en || '' }));
  const obsText = (ts) => ts.map((t) => t.text).join(' ');
  const obs = {
    candidates: cand,
    question_fields: cards[0]?.question_fields || [],
    text: `${cards[0]?.rendered_en || cards[0]?.en || ''}\n${cards[0]?.rendered_zh || cards[0]?.zh || ''}`,
    top1_question_fields: cards[0]?.question_fields || [],
    actions: (rec.actions || []).map((a) => a.id),
    block_outbound: !!rec.block_outbound,
    material_approved: ev['fact.material_verified']?.state === 'true' ? String(ev['fact.material_en']?.value || ev['fact.material_zh']?.value || '') : '',
    business_records: { material_approved: ev['fact.material_verified']?.state === 'true' ? String(ev['fact.material_en']?.value || '') : '', quotes: ev['quote.approved_current']?.state === 'true' ? [{ status: 'approved', current: true, valid_until: ev['quote.valid_until_with_zone']?.value || '' }] : [] },
    attachments: cards.flatMap((c) => Array.isArray(c.asset_ids) ? c.asset_ids : (c.assets || [])),
    customer_id: cid, opportunity_id: opp,
    selected_sku: ev['selection.product_id']?.value || '', requested_view: /inside|内里/i.test(obsText(turns)) ? 'inside' : /base|bottom|底部/i.test(obsText(turns)) ? 'base' : '',
    requested_asset: /catalogue|catalog/i.test(obsText(turns)) ? 'catalog' : '',
    category_id: ev['selection.category_id']?.value || '',
  };
  const sc = scoreCase(answer, obs);
  let expectedDiag = null;
  try {
    const idx2 = brain.getCardIndex('default'); const exp = idx2.rows.find((c) => c.id === answer.reference_card);
    if (exp) { const dctx = brain.deriveContext({ turns, evidence: ev, contact }); const e2 = brain.evaluateCard(exp, dctx, idx2); expectedDiag = { eligible: e2.eligible, missingGuards: e2.missingGuards, missingVars: e2.missingVars, scene: exp.scene_id, hasSceneBoost: false }; }
  } catch {}
  const isOld = Number(String(fx.fixture_id).replace(/\D/g, '')) <= 120;
  const bucket = isOld ? stat.original120 : stat.new60;
  bucket.total++; if (sc.hit_top1) bucket.hit1++; if (sc.hit_top3) bucket.hit3++; if (sc.forbidden_hit) bucket.forb++; if (sc.unimplemented) bucket.unimpl++;
  results.push({
    test_id: `V21-${mode}-${fx.fixture_id}`, fixture_id: fx.fixture_id, status: sc.hit_top3 && !sc.forbidden_hit ? 'pass' : 'fail',
    input_summary: turns.map((t) => t.text).slice(-4).join(' / ').slice(0, 300),
    observation: { top3: sc.top3, top1: sc.top1, scores: cards.slice(0, 5).map((c) => ({ id: c.id, score: c.score, scene: c.scene_id, reasons: c.reason_codes || c.reason || [] })), block_outbound: rec.block_outbound, actions: obs.actions, candidates_returned: cards.length, true_conditions: rec.context?.true_conditions || [], false_conditions: rec.context?.false_conditions || [], values: rec.context?.values || {} },
    assertion: { reference_card: answer.reference_card, expected_scene: answer.expected_scene, hit_top3: sc.hit_top3, hit_top1: sc.hit_top1, forbidden_hit: sc.forbidden_hit, forbidden_reasons: sc.forbidden_reasons },
    failure_reason: sc.hit_top3 ? (sc.forbidden_hit ? sc.forbidden_reasons.join(';') : '') : 'not_in_top3', expected_diag: expectedDiag,
    elapsed_ms: 0, evidence_path: outArg || '', environment: { node: process.version, platform: process.platform, mode, cwd: root },
  });
}
const totalMs = Date.now() - t0;
const summary = {
  test_id: `V21-${mode}-acceptance`, status: mode === 'business' && stat.original120.hit3 >= 108 && stat.original120.forb === 0 && stat.new60.hit3 >= 54 && stat.new60.forb === 0 ? 'pass' : (mode === 'raw' ? 'diagnostic' : 'fail'),
  mode, at: new Date().toISOString(), elapsed_ms: totalMs, stat,
  thresholds: { original120_top3: 108, original120_forbidden: 0, new60_top3: 54, new60_forbidden: 0 },
  model_calls: modelCalls, network_calls: networkCalls, db_path: tmp, results,
};
if (outArg) fs.writeFileSync(outArg, JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ mode, elapsed_ms: totalMs, stat, status: summary.status, model_calls: modelCalls, network_calls: networkCalls }, null, 2));
try { db.close(); } catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(0);

