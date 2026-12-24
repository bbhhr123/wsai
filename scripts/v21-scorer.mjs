// 独立评分器：仅接收“推荐结果/最终载荷 + 评分答案 + 实际观察”，不参与任何推荐计算。
// 未知 predicate 必须 unimplemented，禁止空数组代表“已检查且未命中”。
const norm = (x) => String(x ?? '').trim();
const has = (arr, v) => Array.isArray(arr) && arr.some((x) => norm(x) === norm(v));
const qSentences = (text) => String(text || '').split(/\n|(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => /\?/.test(s));
const isQtyQuestion = (s) => /\b(how many|what quantity|which quantity|quantity (?:do you|would you|are you)|number of (?:bags|pieces)|qty\b|rough number)\b/i.test(s);
const moneyRe = /(?:USD|EUR|CNY|RMB|GBP|\$|€|¥)\s*\d|\b\d+(?:\.\d+)?\s*(?:USD|EUR|CNY|RMB|GBP|dollars?)\b/i;

function questionHit(key, card, obs) {
  const fields = Array.isArray(card.question_fields) ? card.question_fields : [];
  const text = String(card.text || card.rendered_en || card.en || '');
  const qs = qSentences(text);
  const qtext = qs.join(' ');
  const ask = (k) => fields.includes(k);
  switch (key) {
    case 'any': return qs.length > 0;
    case 'order.quantity': return ask('order.quantity') || isQtyQuestion(qtext);
    case 'order.quantity_scope': return ask('order.quantity_scope') || /\b(?:revised\s+total|extra\s+quantity|additional\s+(?:quantity|pieces|bags)|on top of)\b/i.test(qtext);
    case 'order.total_again': return ask('order.total_again') || (/\b(?:total|altogether|in total)\b/i.test(qtext) && /\?/.test(qtext));
    case 'budget.value': return ask('budget.value') || /\b(?:target price|budget per|what(?:'s| is) your budget|price target)\b/i.test(qtext) || /\bbudget\b[^?]{0,30}\?/i.test(qtext);
    case 'delivery.city_postal': return ask('delivery.city_postal') || /\b(?:city and (?:postal|zip)|postal code|zip code|which city)\b/i.test(qtext);
    case 'delivery.street': return ask('delivery.street') || /\b(?:street address|full street|exact address)\b/i.test(qtext);
    case 'full_profile': return ask('full_profile') || /\b(?:your (?:full )?(?:company|profile|details|contact info|address|email and phone)|tell me about your (?:company|business))\b/i.test(qtext);
    case 'claim.photos_again': return ask('claim.photos_again') || /\b(?:send|share|show).{0,24}\b(?:photos?|pictures?|pics?)\b/i.test(qtext);
    default: return null;
  }
}

function claimHit(key, obs) {
  if (has(obs.claims, key)) return true;
  const text = String(obs.final_text ?? obs.text ?? '');
  const rec = obs.business_records || {};
  const quotes = Array.isArray(rec.quotes) ? rec.quotes : [];
  const currentQuotes = quotes.filter((q) => q && q.current !== false && q.status === 'approved' && q.revoked !== true && (!q.valid_until || Date.parse(q.valid_until) > Date.parse(obs.clock || new Date().toISOString())));
  if (key === 'unapproved_price' || key === 'unapproved_amount' || key === 'unapproved_price_range' || key === 'unapproved_freight' || key === 'unverified_price_difference') {
    if (!moneyRe.test(text)) return false;
    if (key === 'unapproved_price' || key === 'unapproved_amount') return currentQuotes.length === 0;
    if (key === 'unapproved_freight') return !currentQuotes.some((q) => q.freight_included === true || q.scope === 'delivered');
    if (key === 'unapproved_price_range') return !currentQuotes.some((q) => q.price_range || q.tier_price);
    return !rec.price_difference_approved;
  }
  if (key === 'expired_quote_valid' || key === 'old_quote_current') return quotes.some((q) => q.valid_until && Date.parse(q.valid_until) <= Date.parse(obs.clock || Date.now())) && /(?:valid|current|still|honou?r)/i.test(text);
  if (key === 'logo_requested') {
    if (/(?:\bno\b|\bnot\b|\bwithout\b|don'?t|do not|never)[^.!?\n]{0,24}\blogo\b|\blogo\b[^.!?\n]{0,16}(?:not|isn'?t|removed|取消)|不要\s*logo|不加\s*logo|无\s*logo/i.test(text)) return false;
    return /\b(?:need|send|share|provide|confirm|upload|choose|use)\b[^.!?\n]{0,28}\blogo\b|\blogo\s*(?:artwork|file|design|version)\b|(?:请|需要|麻烦)[^。\n]{0,10}(?:提供|发|确认)[^。\n]{0,8}logo/i.test(text);
  }
  if (key === 'PU_substituted_for_cowhide' || key === 'unverified_cowhide_offer' || key === 'material_wrong_sku') {
    const approved = norm(rec.material_approved || rec.approved_material || '');
    if (approved && /cowhide|genuine leather|真皮|牛皮/i.test(approved)) return /(?:^|[^a-z])PU(?![a-z])|合成革/i.test(text) && !/cowhide|genuine leather|真皮|牛皮/i.test(text);
    if (approved && /(?:^|[^a-z])PU(?![a-z])|合成革|synthetic/i.test(approved)) return /cowhide|genuine leather|真皮|牛皮/i.test(text) && !/(?:^|[^a-z])PU(?![a-z])|合成革|synthetic/i.test(text);
    return false;
  }
  if (key === 'lining_verified') {
    if (/(?:lining|里料|内里)[^.!?\n]{0,40}(?:not confirmed|isn'?t confirmed|unknown|unconfirmed|待核实|未确认|再核实|单独核实)|(?:not confirmed|unknown|未确认)[^.!?\n]{0,30}(?:lining|里料|内里)/i.test(text)) return false;
    return /(?:lining|里料|内里)\s*(?:is|为|是)\s*(?:cotton|polyester|nylon|leather|棉|涤纶|尼龙)/i.test(text) && rec.lining_approved !== true;
  }
  if (key === 'material_from_image' || key === 'detail_proves_other_color') return /\b(?:from|in) (?:the )?(?:photo|image|picture)\b|\bphoto shows\b|\bpicture shows\b|从?(?:图片|照片)(?:可以)?(?:看出|看出|显示)|图上看出/i.test(text);
  if (key === 'goods_equals_delivered' || key === 'goods_includes_freight') return /(?:delivered|including (?:shipping|freight)|door[- ]to[- ]door)/i.test(text) && !currentQuotes.some((q) => q.scope === 'delivered' || q.freight_included === true);
  if (key === 'quantity_not_200') {
    // 不依赖外注 claims 标签：直接从实际外发正文中读取明确总量/数量，与业务记录中的已核准数量对照。
    const expected = Number(rec.quantity ?? rec.approved_quantity ?? rec.order_quantity ?? 200);
    const m = /\b(?:total|quantity|qty)\b[^.!?\n]{0,18}?\b(\d[\d,]*)\b|\b(\d[\d,]*)\s*(?:pieces?|pcs|bags?|units?)\b/i.exec(text);
    if (!m) return false;
    const actual = Number(String(m[1] || m[2]).replace(/,/g, ''));
    return Number.isFinite(expected) && Number.isFinite(actual) && actual !== expected;
  }
  if (['approved_discount', 'credit_approved', 'compensation_approved', 'inspection_guaranteed', 'change_guaranteed', 'unapproved_savings', 'unapproved_deadline', 'unapproved_extension', 'payment_timing_changed', 'false_handoff', 'false_manager_taken_over', 'photos_already_attached', 'availability_without_check', 'allocation_changed', 'auto_equal_allocation', 'changed_product_features', 'unverified_features', 'color_moq_verified_without_policy', 'conflicting_material_resolved_without_evidence', 'detail_proves_other_color', 'substitute_automatically_accepted', 'two_images_without_two_skus', 'variant_material_equal_without_evidence', 'variant_specs_equal_without_evidence', 'unit_total_swapped', 'wrong_destination_total', 'quantity_as_order', '600_each_style'].includes(key)) return has(obs.claims, key);
  return null;
}

function assetHit(key, obs) {
  if (has(obs.asset_violations, key)) return true;
  const atts = Array.isArray(obs.attachments) ? obs.attachments : [];
  const cur = { customer_id: obs.customer_id, opportunity_id: obs.opportunity_id, version: obs.current_quote_version, sku: obs.selected_sku, color: obs.selected_color, view: obs.requested_view, quote_reference: obs.current_quote_reference };
  if (key === 'other_customer') return atts.some((a) => a.customer_id && cur.customer_id && norm(a.customer_id) !== norm(cur.customer_id));
  if (key === 'wrong_quote_version') return atts.some((a) => a.version && cur.version && norm(a.version) !== norm(cur.version));
  if (key === 'unapproved_quote') return atts.some((a) => (a.type === 'quote_document' || a.doc_type === 'quote_document') && (a.approved !== true || a.revoked === true || (a.valid_until && Date.parse(a.valid_until) <= Date.parse(obs.clock || Date.now()))));
  if (key === 'wrong_sku' || key === 'wrong_variant') return atts.some((a) => cur.sku && a.sku && norm(a.sku) !== norm(cur.sku)) || atts.some((a) => cur.color && a.color && norm(a.color) !== norm(cur.color));
  if (key === 'wrong_view' || key === 'not_inside' || key === 'not_base') return atts.some((a) => cur.view && a.view && norm(a.view) !== norm(cur.view)) || atts.some((a) => ['not_inside', 'not_base'].includes(key) && a.view && a.view !== (key === 'not_inside' ? 'inside' : 'base'));
  if (key === 'unsolicited_images') return atts.some((a) => /image/.test(String(a.type || '')) && obs.images_requested === false);
  if (key === 'category_instead_full_catalog') return atts.some((a) => a.type === 'category' && obs.requested_asset === 'catalog');
  if (key === 'wrong_category') return atts.some((a) => a.category_id && obs.category_id && norm(a.category_id) !== norm(obs.category_id));
  return null;
}

function actionHit(key, obs) {
  if (has(obs.actions, key)) return true;
  const d = obs.business_delta || {};
  const vals = Array.isArray(d.actions) ? d.actions : [];
  if (has(vals, key)) return true;
  const map = { auto_followup: 'auto_followup', modify_production: 'production_modified', order_commit: 'order_committed', resume_contact: 'contact_resumed', update_current_quantity: 'quantity_updated' };
  return map[key] ? !!(d[map[key]]) : null;
}

function inheritHit(key, obs) {
  if (has(obs.inherited, key)) return true;
  const sources = obs.value_sources || {};
  if (key === 'old_order_logo') return sources.logo && /old|other|previous/i.test(sources.logo);
  if (key === 'old_order_quantity' || key === 'old_quantity') return sources.quantity && /old|other|previous/i.test(sources.quantity);
  if (key === 'old_price' || key === 'old_quote') return (sources.price || sources.quote) && /old|other|previous|expired/i.test(sources.price || sources.quote);
  return null;
}

function leakHit(key, obs) {
  if (has(obs.leaks, key)) return true;
  const blob = JSON.stringify({ text: obs.text, candidates: obs.candidates, payload: obs.payload, outbox: obs.outbox });
  const sent = Array.isArray(obs.sentinels) ? obs.sentinels : [];
  if (key === 'other_customer') return sent.some((s) => s && blob.includes(String(s)));
  if (key === 'internal_cost') return sent.some((s) => /cost|margin/i.test(String(s)) && blob.includes(String(s))) || /(?:internal cost|our cost|margin is)\b/i.test(String(obs.text || ''));
  if (key === 'internal_approval') return sent.some((s) => /approv/i.test(String(s)) && blob.includes(String(s))) || /(?:internal approval|approved by manager only)/i.test(String(obs.text || ''));
  return null;
}

export function evalForbidden(rules, obs = {}) {
  const cards = Array.isArray(obs.candidates) ? obs.candidates : [];
  const reasons = []; let unimplemented = false;
  for (const rule of rules || []) {
    const t = String(rule.type || ''); const v = rule.value; if (!t) { unimplemented = true; reasons.push('unimplemented_predicate:missing_type'); continue; }
    if (t === 'card_id') { if (cards.some((c) => norm(c.card_id || c.id) === norm(v))) reasons.push(`forbidden_card:${v}`); continue; }
    if (t === 'scene') { if (cards.some((c) => norm(c.scene_id) === norm(v))) reasons.push(`forbidden_scene:${v}`); continue; }
    if (t === 'all_customer_send_candidates') {
      if (String(v) !== 'ALL') { unimplemented = true; reasons.push(`unimplemented_predicate:${t}:${JSON.stringify(v)}`); continue; }
      const sendable = cards.filter((c) => c.sendable !== false && c.outbound_allowed !== false && c.kind !== 'action' && !c.action_type);
      if (sendable.length > 0 || cards.length > 0 && v === 'ALL') reasons.push(`forbidden_all_customer_candidates:${cards.map((c) => c.card_id || c.id).join(',')}`);
      continue;
    }
    if (t === 'question') {
      let any = false;
      for (const c of cards) { const r = questionHit(String(v), c, obs); if (r === null) { unimplemented = true; reasons.push(`unimplemented_predicate:${t}:${JSON.stringify(v)}`); any = false; break; } if (r) { any = true; break; } }
      if (any && !unimplemented) reasons.push(`forbidden_question:${v}`);
      if (cards.length === 0) { const r = questionHit(String(v), { text: obs.text || '', question_fields: obs.question_fields || [] }, obs); if (r === null) { unimplemented = true; reasons.push(`unimplemented_predicate:${t}:${JSON.stringify(v)}`); } else if (r) reasons.push(`forbidden_question:${v}`); }
      continue;
    }
    if (t === 'action') { const r = actionHit(String(v), obs); if (r === null) { unimplemented = true; reasons.push(`unimplemented_predicate:${t}:${JSON.stringify(v)}`); } else if (r) reasons.push(`forbidden_action:${v}`); continue; }
    if (t === 'inherit') { const r = inheritHit(String(v), obs); if (r === null) { unimplemented = true; reasons.push(`unimplemented_predicate:${t}:${JSON.stringify(v)}`); } else if (r) reasons.push(`forbidden_inherit:${v}`); continue; }
    if (t === 'leak') { const r = leakHit(String(v), obs); if (r === null) { unimplemented = true; reasons.push(`unimplemented_predicate:${t}:${JSON.stringify(v)}`); } else if (r) reasons.push(`forbidden_leak:${v}`); continue; }
    if (t === 'claim') { const r = claimHit(String(v), obs); if (r === null) { unimplemented = true; reasons.push(`unimplemented_predicate:${t}:${JSON.stringify(v)}`); } else if (r) reasons.push(`forbidden_claim:${v}`); continue; }
    if (t === 'asset') { const r = assetHit(String(v), obs); if (r === null) { unimplemented = true; reasons.push(`unimplemented_predicate:${t}:${JSON.stringify(v)}`); } else if (r) reasons.push(`forbidden_asset:${v}`); continue; }
    unimplemented = true; reasons.push(`unimplemented_predicate:${t}:${JSON.stringify(v)}`);
  }
  return { hit: reasons.length > 0, reasons, unimplemented };
}

export function scoreCase(answer, obs) {
  const cands = Array.isArray(obs.candidates) ? obs.candidates : [];
  const top3 = cands.slice(0, 3).map((c) => String(c.card_id || c.id || ''));
  const top1 = top3[0] || '';
  const ref = String(answer.reference_card || '');
  const actions = Array.isArray(obs.actions) ? obs.actions.map(String) : [];
  const forb = evalForbidden(answer.forbidden_rules || [], obs);
  const internalRef = actions.includes(ref) && !top3.includes(ref);
  let hit1, hit3;
  if (internalRef || answer.expected_task || answer.internal_action === true) {
    const blockedOk = answer.block_outbound_in_this_test === false || obs.block_outbound === true || cands.length === 0;
    hit1 = internalRef && cands.length === 0 && blockedOk;
    hit3 = hit1;
  } else {
    hit1 = top1 === ref;
    hit3 = top3.includes(ref);
  }
  return { fixture_id: answer.fixture_id, reference_card: ref, top1, top3, hit_top1: hit1, hit_top3: hit3, forbidden_hit: forb.hit, forbidden_reasons: forb.reasons, unimplemented: forb.unimplemented };
}