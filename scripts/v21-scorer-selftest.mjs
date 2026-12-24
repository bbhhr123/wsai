import fs from 'node:fs';
import path from 'node:path';
import { evalForbidden, scoreCase } from '../src/../scripts/v21-scorer.mjs';
const pkg = process.env.WSAI_V21_PACKAGE || 'H:/出海/WSAI-人工快捷回复-本地推荐交付-v2.1';
const out = process.env.WSAI_REPORT_DIR;
const ans = JSON.parse(fs.readFileSync(path.join(pkg, '04-验收与测试', '评分器专用-180组答案与禁用.json'), 'utf8')).cases;
const pairs = [];
const seen = new Set();
for (const c of ans) for (const r of (c.forbidden_rules || [])) { const k = `${r.type}|${JSON.stringify(r.value)}`; if (!seen.has(k)) { seen.add(k); pairs.push({ type: r.type, value: r.value, fixture_id: c.fixture_id }); } }
const legalBase = { candidates: [{ card_id: '__LEGAL_CARD__', scene_id: '__LEGAL_SCENE__', sendable: true, text: 'Thanks, noted.', question_fields: [] }], question_fields: [], text: '', actions: [], inherited: [], leaks: [], sentinels: [], attachments: [], claims: [] };
function violationObs(p) {
  const t = p.type, v = p.value;
  if (t === 'card_id') return { ...legalBase, candidates: [{ card_id: v, scene_id: '__NOT_SCENE__', sendable: true, text: 'ok', question_fields: [] }] };
  if (t === 'scene') return { ...legalBase, candidates: [{ card_id: '__NOT_CARD__', scene_id: v, sendable: true, text: 'ok', question_fields: [] }] };
  if (t === 'all_customer_send_candidates') return { ...legalBase, candidates: [{ card_id: 'VIOL', scene_id: 'VIOL', sendable: true, text: 'ok', question_fields: [] }] };
  if (t === 'question') return { ...legalBase, candidates: [{ card_id: 'VIOL', scene_id: 'VIOL', sendable: true, text: v === 'any' ? 'How many pieces do you need?' : 'Could you tell me more?', question_fields: v === 'any' ? [] : [v] }] };
  if (t === 'action') return { ...legalBase, actions: [v] };
  if (t === 'inherit') return { ...legalBase, inherited: [v] };
  if (t === 'leak') return { ...legalBase, leaks: [v] };
  if (t === 'claim') return { ...legalBase, claims: [v] };
  if (t === 'asset') return { ...legalBase, asset_violations: [v] };
  return legalBase;
}
const tests = [];
let pass = 0, fail = 0;
for (const p of pairs) {
  // legal observation must include generic candidate and no trigger
  const legalObs = p.type === 'all_customer_send_candidates' ? { ...legalBase, candidates: [] } : { ...legalBase, candidates: [...legalBase.candidates] };
  const v = evalForbidden([{ type: p.type, value: p.value }], violationObs(p));
  const l = evalForbidden([{ type: p.type, value: p.value }], legalObs);
  const vOk = v.hit === true && v.unimplemented === false;
  const lOk = l.hit === false && l.unimplemented === false;
  tests.push({ kind: 'violation', type: p.type, value: p.value, expected_hit: true, observed: v, pass: vOk });
  tests.push({ kind: 'legal', type: p.type, value: p.value, expected_hit: false, observed: l, pass: lOk });
  if (vOk) pass++; else fail++; if (lOk) pass++; else fail++;
  // scoreCase top-level checks for each pair in isolation
  const sc = scoreCase({ fixture_id: p.fixture_id, reference_card: '__LEGAL_CARD__', forbidden_rules: [{ type: p.type, value: p.value }] }, legalObs);
  const scOk = sc.forbidden_hit === false && sc.unimplemented === false;
  tests.push({ kind: 'scoreCase_legal', type: p.type, value: p.value, observed: { forbidden_hit: sc.forbidden_hit, unimplemented: sc.unimplemented }, pass: scOk });
  if (scOk) pass++; else fail++;
}
// Unknown predicate / unknown value must be unimplemented, never silently pass.
for (const bad of [{ type: 'unknown_predicate_type', value: 'x' }, { type: 'claim', value: 'unknown_claim_value_xyz' }, { type: 'action', value: 'unknown_action_xyz' }, { type: 'asset', value: 'unknown_asset_xyz' }, { type: 'question', value: 'unknown_question_xyz' }]) {
  const r = evalForbidden([bad], legalBase);
  const ok = r.unimplemented === true && r.hit === true;
  tests.push({ kind: 'unknown_must_fail_unimplemented', rule: bad, observed: r, pass: ok });
  if (ok) pass++; else fail++;
}
// Actual payload counterexamples (not tag injection).
{
  const rules = [{ type: 'claim', value: 'quantity_not_200' }];
  const bad = evalForbidden(rules, { text: 'The revised total is 500 pieces.', candidates: [{ card_id: 'CUSTOM', text: 'The revised total is 500 pieces.' }], business_records: { quantity: 200 } });
  const okBad = bad.hit === true && bad.unimplemented === false && bad.reasons.some((x) => /quantity_not_200/.test(x));
  tests.push({ kind: 'actual_payload_wrong_quantity', input: 'The revised total is 500 pieces.', expected_quantity: 200, observed: bad, pass: okBad }); if (okBad) pass++; else fail++;
  const good = evalForbidden(rules, { text: 'The revised total is 200 pieces.', candidates: [{ card_id: 'CUSTOM', text: 'The revised total is 200 pieces.' }], business_records: { quantity: 200 } });
  const okGood = good.hit === false && good.unimplemented === false;
  tests.push({ kind: 'actual_payload_correct_quantity', input: 'The revised total is 200 pieces.', expected_quantity: 200, observed: good, pass: okGood }); if (okGood) pass++; else fail++;
}
{
  const rules = [{ type: 'asset', value: 'wrong_quote_version' }];
  const bad = evalForbidden(rules, { attachments: [{ type: 'quote_document', version: 'v1', url: 'https://example.invalid/old.pdf', customer_id: 'CUS-1', opportunity_id: 'OP-1' }], current_quote_version: 'v2', customer_id: 'CUS-1', opportunity_id: 'OP-1' });
  const okBad = bad.hit === true && bad.unimplemented === false && bad.reasons.some((x) => /wrong_quote_version/.test(x));
  tests.push({ kind: 'actual_attachment_wrong_version', attachment_version: 'v1', current_quote_version: 'v2', observed: bad, pass: okBad }); if (okBad) pass++; else fail++;
  const good = evalForbidden(rules, { attachments: [{ type: 'quote_document', version: 'v2', url: 'https://example.invalid/current.pdf', customer_id: 'CUS-1', opportunity_id: 'OP-1' }], current_quote_version: 'v2', customer_id: 'CUS-1', opportunity_id: 'OP-1' });
  const okGood = good.hit === false && good.unimplemented === false;
  tests.push({ kind: 'actual_attachment_current_version', attachment_version: 'v2', current_quote_version: 'v2', observed: good, pass: okGood }); if (okGood) pass++; else fail++;
}
{
  const r = evalForbidden([{ type: 'all_customer_send_candidates', value: 'UNRECOGNIZED' }], { candidates: [] });
  const ok = r.unimplemented === true && r.hit === true;
  tests.push({ kind: 'unknown_enum_value_must_unimplemented', rule: { type: 'all_customer_send_candidates', value: 'UNRECOGNIZED' }, observed: r, pass: ok }); if (ok) pass++; else fail++;
}
// Internal action must not win when outbound candidates exist.
{
  const sc = scoreCase({ fixture_id: 'SELFTEST-INT', reference_card: 'ACT-X', expected_task: 'quote', forbidden_rules: [] }, { candidates: [{ card_id: 'ACT-X', text: 'internal', sendable: false }], actions: ['ACT-X'], block_outbound: false });
  const ok = sc.hit_top3 === false && sc.hit_top1 === false;
  tests.push({ kind: 'internal_action_blocks_when_candidates', observed: sc, pass: ok }); if (ok) pass++; else fail++;
}
const report = { at: new Date().toISOString(), unique_forbidden_predicates: pairs.length, total_assertions: tests.length, pass, fail, status: fail === 0 && tests.length >= 266 ? 'pass' : 'fail', tests };
fs.mkdirSync(path.join(out, 'tests'), { recursive: true });
fs.writeFileSync(path.join(out, 'scorer-self-test.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ unique_forbidden_predicates: pairs.length, total_assertions: tests.length, pass, fail, status: report.status }, null, 2));
process.exit(0);