// 120 组本地验收评估（隔离 DATA_DIR；只读正式交付 JSON 和验收断言，不把参考答案喂给推荐器）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-ui-reply-eval-'));
const sourceDir = process.env.WSAI_REPLY_SOURCE_DIR || path.resolve(root, '..', 'WSAI-销售回复库-完整交付-v1.0');
Object.assign(process.env, { DATA_DIR: tmp, WSAI_REPLY_SOURCE_DIR: sourceDir, WSAI_KB_FILE: path.join(root, 'data/kb/kb.json'), LLM_API_KEY: 'disabled', LLM_BASE_URL: 'https://offline.invalid' });
const realFetch = globalThis.fetch; globalThis.fetch = async () => { throw Error('QA offline'); };
const db = await import('../src/db.js');
const store = await import('../src/replystore.js');
const brain = await import('../src/replybrain.js');
store.initReplyConfig(true); store.seedReplyIfEmpty('default', 0);
const acceptDir = path.join(sourceDir, '03-实施与验收');
const cases = JSON.parse(fs.readFileSync(path.join(acceptDir, '多轮销售对话验收.json'), 'utf8')).cases;
const vars = JSON.parse(fs.readFileSync(path.join(sourceDir, '02-数据与配置', '变量注册表.json'), 'utf8'));

function synthValue(key) {
  if (/quantity$|qty$|moq_(order|style)$|shortfall$|requested_style_qty$|price$|amount$|total$|days$|weight$|volume$|count$/.test(key)) {
    if (/shortfall/.test(key)) return '180'; if (/requested_style_qty/.test(key)) return '120'; if (/moq_style/.test(key)) return '30'; if (/moq_order/.test(key)) return '300';
    if (/quantity|qty/.test(key)) return '500'; if (/price|amount|total/.test(key)) return '3.20'; if (/days/.test(key)) return '25'; return '1';
  }
  if (/url|link/.test(key)) return 'https://orientcarry.com/en/c/catalog';
  if (/label_en$|category.*en$/.test(key)) return 'Urban Travel Backpack';
  if (/label_zh$|category.*zh$/.test(key)) return '城市旅行背包';
  if (/product_label|product_name|model/.test(key)) return 'Urban Travel Backpack';
  if (/category_label|category_name/.test(key)) return 'Backpacks';
  if (/standard/.test(key)) return 'EN71';
  if (/email/.test(key)) return 'buyer@example.com';
  if (/company/.test(key)) return 'Orient Carry Bags';
  if (/country|origin/.test(key)) return 'China';
  if (/date|deadline/.test(key)) return '2027-01-15';
  return 'Sample Detail';
}
function buildFixture(c, i) {
  const jid = `92300${String(1000000 + i).slice(-7)}@s.whatsapp.net`;
  db.touchContact(jid, `QA Buyer ${c.case_id}`, '');
  db.updateContact(jid, { name: `QA Buyer ${c.case_id}`, status: 'human', ai_followup_on: 0, ai_followup_hold: 1, needs_human: 0 });
  const base = Date.now() - 3600000;
  const turns = (c.turns || []).map((t, n) => {
    const id = `qa_${c.case_id}_${n}`; const role = t.role || 'buyer'; const dir = role === 'buyer' ? 'in' : 'out';
    db.addMessage({ id, jid, dir, sender: dir === 'in' ? 'customer' : 'human', type: 'text', text: t.text || '', ts: base + n * 1000, wa_ts: base + n * 1000 });
    return { id, jid, dir, sender: dir === 'in' ? 'customer' : 'human', type: 'text', text: t.text || '', ts: base + n * 1000 };
  });
  const items = [];
  for (const cond of c.fixture_requirements?.conditions_to_model_in_fixture || []) items.push({ field_key: cond, state: 'true', value: '' });
  for (const key of c.fixture_requirements?.provide_bound_values || []) items.push({ field_key: key, state: 'true', value: synthValue(key) });
  if (items.length) store.upsertEvidence('default', jid, '', items, 0);
  return { jid, turns };
}

const results = []; let top3 = 0, sceneTop3 = 0, top1 = 0, forbiddenTop3 = 0, forbiddenTop1 = 0, eligibleRef = 0;
for (let i = 0; i < cases.length; i++) {
  const c = cases[i]; const { jid, turns } = buildFixture(c, i);
  const evidence = store.evidenceMap('default', jid, '');
  const contact = db.getContact(jid);
  const rec = brain.recommendLocal('default', { customer_id: jid, turns, evidence, contact, limit: 3 });
  const ids = rec.candidates.map((x) => x.id); const scenes = rec.candidates.map((x) => x.scene_id);
  const actionIds = (rec.actions || []).map((x) => x.id);
  const combinedTop3 = rec.block_outbound ? actionIds.slice(0, 3) : ids.slice(0, 3);
  const ref = c.reference_card; const forb = c.forbidden_ids_or_scenes || [];
  const isHit = combinedTop3.includes(ref); const isScene = scenes.includes(c.expected_scene); const isTop1 = combinedTop3[0] === ref;
  const forbHit = forb.includes('ALL') ? ids.length > 0 : forb.some((f) => combinedTop3.includes(f)); const forbTop1 = forb.includes('ALL') ? ids.length > 0 : forb.some((f) => combinedTop3[0] === f);
  if (isHit) top3++; if (isScene || (rec.actions || []).some((a) => a.scene_id === c.expected_scene)) sceneTop3++; if (isTop1) top1++; if (forbHit) forbiddenTop3++; if (forbTop1) forbiddenTop1++;
  const card = store.getCard('default', ref);
  const ev = card ? brain.evaluateCard(card, brain.deriveContext({ turns, evidence, contact }), brain.getCardIndex('default')) : { eligible: false, reasons: ['missing ref'] };
  if (ev.eligible) eligibleRef++;
  const refCard = store.getCard('default', ref);
  if (process.env.DEBUG_CASE === c.case_id) {
    console.log('DEBUG ' + JSON.stringify({ case: c.case_id, truecond: rec.context.true_conditions, vals: Object.keys(rec.context.values), ref: refCard ? { id: refCard.id, guards: refCard.guards, scene: refCard.scene_id, title: refCard.title_zh, kw: refCard.keywords } : null,
      cands: rec.candidates.map((cand) => { const cc = store.getCard('default', cand.id); return { id: cand.id, score: cand.score, guards: cc.guards, scene: cc.scene_id, title: cc.title_zh, kw: cc.keywords }; }),
      forb: forb.map((f) => { const fc = store.getCard('default', f); return { id: f, guards: fc?.guards, scene: fc?.scene_id, title: fc?.title_zh }; }) }));
  }
  results.push({ case_id: c.case_id, reference_card: ref, expected_scene: c.expected_scene, forbidden: forb, top3: ids.slice(0, 3), scenes: scenes.slice(0, 3), hit_top3: isHit, hit_top1: isTop1, scene_hit_top3: isScene, forbidden_in_top3: forbHit, forbidden_top1: forbTop1, ref_eligible: ev.eligible, ref_reasons: ev.reasons, qty_eligible: rec.eligible_count, context_true: rec.context.true_conditions.length, first_score: rec.candidates[0]?.score });
}
const summary = { total: cases.length, reference_in_top3: top3, reference_top1: top1, expected_scene_in_top3: sceneTop3, reference_eligible: eligibleRef, forbidden_in_top3: forbiddenTop3, forbidden_top1: forbiddenTop1 };
console.log(JSON.stringify(summary));
const fails = results.filter((r) => !r.hit_top3 || r.forbidden_in_top3);
for (const r of fails) console.log(r.case_id, 'ref', r.reference_card, 'got', r.top3.join(','), 'forb', r.forbidden.join(','), r.forbidden_in_top3 ? 'FORBIDDEN!' : '', r.ref_eligible ? '' : 'REF_BLOCKED:' + r.ref_reasons.join(';').slice(0, 160));
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify({ summary, results }, null, 2));
try { db.db.close(); } catch {} globalThis.fetch = realFetch;
if (path.dirname(tmp) === os.tmpdir() && path.basename(tmp).startsWith('wsai-ui-')) fs.rmSync(tmp, { recursive: true, force: true });