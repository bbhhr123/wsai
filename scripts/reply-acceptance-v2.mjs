// 整改版 120 组验收（隔离 DATA_DIR；只从客户原话推导事实，严禁喂题设条件/参考答案变量/预期任务）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-ui-reply-eval2-'));
const sourceDir = process.env.WSAI_REPLY_SOURCE_DIR || path.resolve(root, '..', 'WSAI-销售回复库-完整交付-v1.0');
const reviewCsv = process.env.WSAI_REVIEW_CSV || path.resolve(root, '..', 'WSAI-销售回复库-GPT复审-63b7b5f', '120组复核.csv');
Object.assign(process.env, { DATA_DIR: tmp, WSAI_REPLY_SOURCE_DIR: sourceDir, WSAI_KB_FILE: path.join(root, 'data/kb/kb.json'), LLM_API_KEY: 'disabled', LLM_BASE_URL: 'https://offline.invalid' });
globalThis.fetch = async () => { throw Error('QA offline'); };
const db = await import('../src/db.js');
const store = await import('../src/replystore.js');
const brain = await import('../src/replybrain.js');
store.initReplyConfig(true); store.seedReplyIfEmpty('default', 0);
function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); cur = ''; rows.push(row); row = []; }
    else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.length > 1);
}
const rows = parseCsv(fs.readFileSync(reviewCsv, 'utf8'));
const header = rows.shift().map((h) => h.replace(/^\uFEFF/, '')); const ci = (n) => header.indexOf(n);
const results = [];
let refTop3 = 0, refTop1 = 0, sceneTop3 = 0, forbTop3 = 0, forbLast = 0, sendableRef = 0, actionOnly = 0, grayRef = 0, blockedRef = 0;
for (let i = 0; i < rows.length; i++) {
  const r = rows[i]; const id = r[ci('id')], raw = r[ci('原话')], ref = r[ci('参考')], forb = String(r[ci('禁用')] || '').split('|').map((s) => s.trim()).filter(Boolean);
  const lines = raw.split('/').map((s) => s.trim()).filter(Boolean);
  const jid = `92300${String(1000000 + i).slice(-7)}@s.whatsapp.net`; const base = Date.now() - 3600000;
  db.touchContact(jid, `QA2 ${id}`, ''); db.updateContact(jid, { name: `QA2 ${id}`, status: 'ai', ai_followup_on: 1, ai_followup_hold: 0, needs_human: 0 });
  const turns = [];
  for (let n = 0; n < lines.length; n++) {
    const mid = `qa2_${id}_${n}`; const ts = base + n * 1000;
    try { db.addMessage({ id: mid, jid, dir: 'in', sender: 'customer', type: 'text', text: lines[n], ts, wa_ts: ts }); } catch {}
    turns.push({ id: mid, jid, dir: 'in', sender: 'customer', type: 'text', text: lines[n], ts });
  }
  const contact = db.getContact(jid); const evidence = {}; const state = store.getCustomerState('default', jid);
  const dctx = brain.deriveContext({ turns, evidence, contact, customerState: state });
  // 注意：不调用 /context，不接受任何题设条件；仅用原话推导结果
  const rec = brain.recommendLocal('default', { customer_id: jid, turns, evidence, contact, customer_state: state, limit: 3 });
  const cands = rec.candidates || []; const acts = rec.actions || [];
  const ids = cands.map((x) => x.id); const scenes = cands.map((x) => x.scene_id);
  const combined = rec.block_outbound ? [...acts.map((x) => x.id), ...ids].slice(0, 3) : ids.slice(0, 3);
  const hit3 = combined.includes(ref); const hit1 = combined[0] === ref;
  const sceneHit = scenes.includes(ref.split('-')[0]) || acts.some((a) => a.scene_id === ref.split('-')[0]);
  const refCand = cands.find((x) => x.id === ref);
  const forbSet = new Set(forb);
  const forbALL = forbSet.has('ALL');
  const forbHit3 = forbALL ? ids.length > 0 : combined.some((x) => forbSet.has(String(x).split('-')[0]) || forbSet.has(x));
  const forbHit1 = forbALL ? ids.length > 0 : (combined[0] && (forbSet.has(combined[0]) || forbSet.has(String(combined[0]).split('-')[0])));
  if (refCand) { if (refCand.gray) grayRef++; else sendableRef++; }
  if (acts.some((a) => a.id === ref)) actionOnly++;
  if (refCand && refCand.gray_reason && /阻断|不可|停|非英语/.test(refCand.gray_reason)) blockedRef++;
  if (hit3) refTop3++; if (hit1) refTop1++; if (sceneHit) sceneTop3++; if (forbHit3) forbTop3++; if (forbHit1) forbLast++;
  results.push({ id, raw, reference: ref, forbidden: forb, derived_values: dctx.values, true_conditions: [...dctx.condsTrue], risks: dctx.risks, top3: combined, top3_scenes: scenes, candidates_status: cands.slice(0, 3).map((x) => ({ id: x.id, gray: !!x.gray, outbound_allowed: x.outbound_allowed, gray_reason: x.gray_reason || '' })), actions: acts.map((a) => a.id), block_outbound: !!rec.block_outbound, hit_top3: hit3, hit_top1: hit1, forbidden_in_top3: !!forbHit3, reference_is_internal_action: acts.some((a) => a.id === ref) });
}
const summary = { total: rows.length, reference_in_top3: refTop3, reference_top1: refTop1, expected_scene_in_top3: sceneTop3, forbidden_in_top3: forbTop3, forbidden_top1: forbLast, reference_sendable_candidate: sendableRef, reference_gray: grayRef, reference_internal_action: actionOnly, reference_blocked_context: blockedRef, threshold_top3_108: refTop3 >= 108, forbidden_zero_tolerance: forbTop3 === 0, mode: 'local-only (no model call)' };
console.log(JSON.stringify(summary, null, 2));
for (const x of results.filter((y) => !y.hit_top3 || y.forbidden_in_top3)) console.log(x.id, 'ref', x.reference, 'got', x.top3.join(','), x.forbidden_in_top3 ? 'FORBIDDEN!' : '', 'actions=' + x.actions.join(','));
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify({ at: new Date().toISOString(), mode: 'local-only', summary, results }, null, 2));
try { db.db.close(); } catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}