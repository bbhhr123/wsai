// v2.1 业务夹具适配器：只接收夹具 input（不含 fixture_id / 参考答案），把中立 domain_records 转成普通业务事实与设置。
// 本脚本只用于本地隔离验收；不写生产库，不读取答案文件。
import fs from 'node:fs';
import path from 'node:path';

const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
const bool = (v) => v === true || v === 'true';
const S = (v) => String(v ?? '');

export function loadCategoryMap(sourceDir) {
  try {
    const arr = JSON.parse(fs.readFileSync(path.join(sourceDir, '02-本地推荐配置', '箱包分类中英与映射.json'), 'utf8'));
    return new Map(arr.map((x) => [String(x.category_id || x.id || ''), x]));
  } catch { return new Map(); }
}

export function buildFixtureEnv(input, { sourceDir, clock } = {}) {
  const nowMs = clock ? Date.parse(clock) : Date.now();
  const cache = new Map();
  const files = Array.isArray(input.domain_records) ? input.domain_records : [];
  const inScope = (r) => {
    if (!r || typeof r !== 'object') return false;
    if (r.workspace_id && input.workspace_id && String(r.workspace_id) !== String(input.workspace_id)) return false;
    if (r.customer_id && input.customer_id && String(r.customer_id) !== String(input.customer_id)) return false;
    if (r.opportunity_id && input.opportunity_id && String(r.opportunity_id) !== String(input.opportunity_id)) return false;
    return true;
  };
  const of = (kind) => files.filter((r) => r.kind === kind && inScope(r));
  const recAll = (...kinds) => files.filter((r) => kinds.includes(r.kind) && inScope(r));
  const ev = {};
  const set = (k, state, value = '') => { if (ev[k] === undefined) ev[k] = { state: state === true || state === 'true' ? 'true' : state === false || state === 'false' ? 'false' : String(state), value: value === undefined || value === null ? '' : String(value), source_type: 'fixture_business_record', trusted: 1 }; };
  const setIf = (k, cond, value = '') => { if (cond) set(k, 'true', value); };
  const setFalse = (k) => { if (ev[k] === undefined) ev[k] = { state: 'false', value: '', source_type: 'fixture_business_record', trusted: 1 }; };
  const catMap = loadCategoryMap(sourceDir);

  // policy / company
  const policy = of('policy')[0] || {};
  const policyCurrent = policy && policy.status === 'approved' && (!policy.valid_until || Date.parse(policy.valid_until) > nowMs);
  if (policyCurrent) {
    setIf('policy.mix_styles_allowed', bool(policy.mix_styles_allowed));
    setIf('policy.exception_review_allowed', bool(policy.exception_review_allowed));
    setIf('policy.sample_paid', bool(policy.sample_paid));
    setIf('policy.product_price_without_full_address', bool(policy.goods_price_without_street_address));
    setIf('policy.allow_full_catalog_on_explicit_request', bool(policy.allow_full_catalog_on_explicit_request));
    if (policy.payment_terms_en && policy.payment_terms_zh) set('policy.payment_terms_approved', 'true');
    if (has(policy, 'moq_per_order')) set('policy.moq_order', 'true', policy.moq_per_order);
    if (has(policy, 'moq_per_style')) set('policy.moq_style', 'true', policy.moq_per_style);
    if (policy.payment_terms_en) set('policy.payment_terms_en', 'true', policy.payment_terms_en);
    if (policy.payment_terms_zh) set('policy.payment_terms_zh', 'true', policy.payment_terms_zh);
  }
  const company = of('company')[0] || {};
  if (company.status === 'approved') {
    set('company.public_intro_approved', 'true');
    if (company.public_intro_en) set('company.public_intro_en', 'true', company.public_intro_en);
    if (company.public_intro_zh) set('company.public_intro_zh', 'true', company.public_intro_zh);
    if (company.company_name) set('company.name', 'true', company.company_name);
    if (company.sales_name) set('company.sales_name', 'true', company.sales_name);
  }
  const contact = of('contact')[0] || {};
  if (contact) {
    if (bool(contact.permanent_stop)) { set('contact.explicit_stop', 'true'); set('contact.followup_allowed', 'false'); }
    else if (has(contact, 'followup_allowed')) set('contact.followup_allowed', bool(contact.followup_allowed) ? 'true' : 'false');
  }
  const automation = of('contact_automation')[0] || {};
  if (automation.ai_paused || automation.followup_paused) set('contact.followup_allowed', 'false');

  // products
  const products = of('product');
  const prodBySku = new Map(products.map((p) => [String(p.sku), p]));
  // requested category
  const reqCats = of('requested_category');
  if (reqCats.length) {
    const cid = reqCats[0].category_id || '';
    const info = catMap.get(String(cid)) || {};
    set('context.category_answered', 'true');
    if (cid) {
      set('policy.allow_requested_category_now', 'true');
      const en = info.label_en || info.en || info.name_en || String(cid).replace(/[-_]/g, ' ');
      const zh = info.label_zh || info.zh || info.name_zh || String(cid);
      set('selection.category_label_en', 'true', en); set('selection.category_label_zh', 'true', zh);
      set('selection.category_label', 'true', en); set('selection.category_id', 'true', cid);
    }
  }
  // selection / candidate / image
  const sels = of('selection');
  const cands = of('candidate_selection');
  const imgGroups = of('image_group');
  if (sels.length) {
    const skus = [...new Set(sels.flatMap((s) => s.sku_ids || []).map(String))];
    if (skus.length === 1) {
      const p = prodBySku.get(skus[0]) || { sku: skus[0], public_label_en: skus[0], public_label_zh: skus[0] };
      set('selection.product_selected', 'true');
      set('selection.product_label', 'true', p.public_label_en || skus[0]);
      set('selection.product_a', 'true', p.public_label_en || skus[0]);
      set('selection.product_id', 'true', skus[0]);
      setFalse('context.product_unknown');
    } else if (skus.length > 1) {
      set('context.multiple_styles_selected', 'true');
      const a = prodBySku.get(skus[0]) || {}; const b = prodBySku.get(skus[1]) || {};
      set('selection.product_a', 'true', a.public_label_en || skus[0]); set('selection.product_b', 'true', b.public_label_en || skus[1]);
      set('selection.product_selected', 'true');
      set('selection.product_label', 'true', `${a.public_label_en || skus[0]}, ${b.public_label_en || skus[1]}`);
    }
  }
  if (cands.length) {
    const c = cands[0]; const skus = c.sku_ids || [];
    if (c.confirmed === true) { set('selection.product_selected', 'true'); set('selection.product_label', 'true', (prodBySku.get(skus[0]) || {}).public_label_en || skus[0] || ''); }
    else set('selection.candidate_unconfirmed', 'true');
    setIf('selection.similar_product_verified', bool(c.similarity_verified));
    if (skus.length) set('context.reference_ambiguous', bool(c.confirmed) ? 'false' : 'true');
  }
  if (imgGroups.length && imgGroups[0].confirmed_selection === false) { set('context.multiple_products_in_image', 'true'); set('selection.candidate_unconfirmed', 'true'); }

  // selected product facts
  const selectedSku = (sels.flatMap((s) => s.sku_ids || [])[0]) || (cands.flatMap((c) => c.sku_ids || [])[0]) || '';
  const pSel = selectedSku ? (prodBySku.get(String(selectedSku)) || null) : null;
  const facts = (pSel && pSel.facts) || {};
  if (pSel && pSel.status && pSel.status !== 'approved_public') setFalse('selection.product_selected');
  // 双款对照：取已选两款或前两款产品，生成布局差异事实（仅来自产品公开事实字段）
  let pA = null, pB = null;
  if (sels.length) { const sk = sels[0].sku_ids || []; if (sk.length >= 2) { pA = prodBySku.get(String(sk[0])) || null; pB = prodBySku.get(String(sk[1])) || null; } }
  if (!pA && products.filter((p) => p.facts?.layout_en).length >= 2) { const ps = products.filter((p) => p.facts?.layout_en); pA = ps[0]; pB = ps[1]; }
  if (pA && pB) {
    set('selection.product_a', 'true', pA.public_label_en || pA.sku); set('selection.product_b', 'true', pB.public_label_en || pB.sku);
    set('selection.product_a_id', 'true', pA.sku); set('selection.product_b_id', 'true', pB.sku);
    if (pA.facts?.layout_en && pB.facts?.layout_en && pA.facts.layout_en !== pB.facts.layout_en) {
      set('fact.layout_difference_verified', 'true');
      set('fact.feature_a_en', 'true', pA.facts.layout_en); set('fact.feature_a_zh', 'true', pA.facts.layout_zh || pA.facts.layout_en);
      set('fact.feature_b_en', 'true', pB.facts.layout_en); set('fact.feature_b_zh', 'true', pB.facts.layout_zh || pB.facts.layout_en);
      set('fact.replacement_difference_verified', 'true', `${pA.facts.layout_en} versus ${pB.facts.layout_en}`);
      set('fact.replacement_difference_en', 'true', `${pA.facts.layout_en} versus ${pB.facts.layout_en}`);
      set('fact.replacement_difference_zh', 'true', `${pA.facts.layout_zh || ''}，对比${pB.facts.layout_zh || ''}`);
    } else if (pA.facts?.net_weight_g && pB.facts?.net_weight_g && Number(pA.facts.net_weight_g) !== Number(pB.facts.net_weight_g)) {
      set('fact.layout_difference_verified', 'true');
      set('fact.feature_a_en', 'true', `net weight ${pA.facts.net_weight_g} g`); set('fact.feature_a_zh', 'true', `净重 ${pA.facts.net_weight_g} 克`);
      set('fact.feature_b_en', 'true', `net weight ${pB.facts.net_weight_g} g`); set('fact.feature_b_zh', 'true', `净重 ${pB.facts.net_weight_g} 克`);
      set('fact.replacement_difference_verified', 'true');
      set('fact.replacement_difference_en', 'true', `net weight ${pA.facts.net_weight_g} g versus ${pB.facts.net_weight_g} g`);
      set('fact.replacement_difference_zh', 'true', `净重 ${pA.facts.net_weight_g} 克，对比 ${pB.facts.net_weight_g} 克`);
    }
  }
  // 已选款 discontinued 且存在可用替代款 => 已核实替代差异
  if (pSel && pSel.facts?.availability === 'discontinued') {
    const alt = products.find((p) => p.sku !== pSel.sku && p.facts?.layout_en);
    if (alt) {
      set('fact.replacement_difference_verified', 'true');
      set('fact.replacement_difference_en', 'true', alt.facts.layout_en); set('fact.replacement_difference_zh', 'true', alt.facts.layout_zh || alt.facts.layout_en);
    }
  }
  if (pSel) {
    if (facts.material_status === 'verified') {
      set('fact.material_verified', 'true');
      if (facts.material_code === 'PU_SYNTHETIC' || /PU|synthetic/i.test(String(facts.material_en || ''))) set('fact.pu_synthetic_confirmed', 'true');
      if (facts.material_en) set('fact.material_en', 'true', facts.material_en);
      if (facts.material_zh) set('fact.material_zh', 'true', facts.material_zh);
    }
    if (facts.conflict_status === 'unresolved' || (facts.material_sources || []).length > 1 && new Set((facts.material_sources || []).map((x) => x.value)).size > 1) set('fact.material_conflict', 'true');
    if (String(facts.material_code || '').startsWith('LEATHER')) { if (facts.animal_origin_status === 'verified') set('fact.leather_origin_confirmed', 'true'); else set('fact.leather_origin_unconfirmed', 'true'); }
    if (facts.outer_material_status === 'verified') { set('fact.outer_material_verified', 'true'); if (!facts.material_en && facts.outer_material_en) { set('fact.material_en', 'true', facts.outer_material_en); set('fact.material_zh', 'true', facts.outer_material_zh || ''); } }
    if (facts.lining_status === 'unknown') set('fact.lining_unknown', 'true');
    if (facts.lining_status === 'verified' && facts.lining_en) {
      set('fact.material_pair_verified', 'true'); set('fact.material_a_en', 'true', facts.outer_material_en || facts.material_en || ''); set('fact.material_a_zh', 'true', facts.outer_material_zh || facts.material_zh || ''); set('fact.material_b_en', 'true', facts.lining_en); set('fact.material_b_zh', 'true', facts.lining_zh || '');
      set('fact.direct_answer_verified', 'true'); set('fact.direct_answer_en', 'true', `${facts.lining_en} lining`); set('fact.direct_answer_zh', 'true', `${facts.lining_zh || facts.lining_en}内里`);
    }
    if (facts.layout_en) { set('fact.layout_difference_verified', 'true'); set('fact.direct_answer_verified', 'true'); set('fact.direct_answer_en', 'true', facts.layout_en); set('fact.direct_answer_zh', 'true', facts.layout_zh || ''); }
    if (Array.isArray(facts.outer_dimensions_cm)) { set('fact.dimensions_is_outer', 'true'); if (facts.measurement_axes_status === 'verified' || facts.measurement_diagram_status === 'verified') set('fact.measurement_diagram_verified', 'true'); set('fact.direct_answer_verified', 'true'); set('fact.dimensions', 'true', facts.listed_dimensions || facts.outer_dimensions_cm.join(' x ')); }
    if (facts.listed_dimensions) { if (facts.measurement_axes_status === 'verified' || facts.measurement_diagram_status === 'verified' || facts.measurement_axes_status === undefined) set('fact.measurement_diagram_verified', 'true'); set('fact.dimensions', 'true', facts.listed_dimensions); set('fact.direct_answer_verified', 'true'); }
    if (facts.measurement_axes_status === 'unknown') { set('fact.dimension_axes_unknown', 'true'); set('fact.requested_spec_missing', 'true'); }
    if (facts.inner_width_status === 'not_measured' || facts.inner_width_status === 'unknown' || facts.net_weight_status === 'not_measured' || facts.net_weight_status === 'unknown') { set('fact.requested_spec_missing', 'true'); if (facts.inner_width_status && /inner_width/.test(Object.keys(facts).join(','))) set('fact.dimension_axes_unknown', 'true'); }
    for (const [k, v] of Object.entries(facts)) if (/_status$/.test(k) && (v === 'not_measured' || v === 'unknown')) set('fact.requested_spec_missing', 'true');
    if (facts.whole_bag_waterproof_status === 'no_verified_test' || facts.whole_bag_waterproof_status === 'unverified') { set('fact.whole_bag_waterproof_unverified', 'true'); set('fact.whole_bag_waterproof_unverified', 'true'); }
    if (facts.net_weight_g && (facts.net_weight_status === 'verified' || facts.net_weight_g)) { set('fact.net_weight_verified', 'true'); set('fact.net_weight', 'true', `${facts.net_weight_g} g`); }
    if (facts.net_weight_status === 'unknown' || facts.net_weight_status === 'not_measured') set('fact.net_weight_missing', 'true');
    if (facts.zipper_brand_status === 'unknown') set('fact.zipper_brand_unknown', 'true');
    if (facts.capacity_ml) { set('fact.capacity_verified', 'true'); set('fact.capacity', 'true', `${facts.capacity_ml} ml`); }
    if (facts.capacity_status === 'unknown') set('fact.capacity_missing', 'true');
    if (facts.outer_dimensions_cm && facts.laptop_compartment_status !== 'verified' && facts.device_fit_status !== 'verified') { set('fact.only_outer_dimensions_available', 'true'); }
    if (facts.device_fit_status === 'unverified') set('fact.device_fit_unverified', 'true');
    if (facts.load_rating_status === 'unknown') set('fact.load_rating_missing', 'true');
    if (facts.load_test_status === 'verified') set('fact.load_test_verified', 'true');
    if (facts.strap_length_status === 'verified' && facts.strap_length_cm) { set('fact.strap_length_verified', 'true'); set('fact.strap_length_range', 'true', facts.strap_length_cm); }
    if (facts.inner_pocket_status === 'unknown') set('fact.inner_pocket_unknown', 'true');
    if (facts.availability === 'discontinued') set('fact.model_unavailable_verified', 'true');
    if (facts.requested_spec_status === 'missing') set('fact.requested_spec_missing', 'true');
    if (facts.quality_detail_en) { set('fact.quality_detail_verified', 'true'); set('fact.quality_detail_label_en', 'true', facts.quality_detail_en); set('fact.quality_detail_label_zh', 'true', facts.quality_detail_zh || ''); }
    if (facts.replacement_difference_en) { set('fact.replacement_difference_verified', 'true'); set('fact.replacement_difference_en', 'true', facts.replacement_difference_en); set('fact.replacement_difference_zh', 'true', facts.replacement_difference_zh || ''); }
    if (facts.water_scope_en) { set('fact.water_scope_verified', 'true'); set('fact.water_protection_scope_en', 'true', facts.water_scope_en); set('fact.water_protection_scope_zh', 'true', facts.water_scope_zh || ''); }
    if (facts.compartment_description_en) { set('fact.compartment_verified', 'true'); set('fact.compartment_dimensions_verified', 'true'); set('fact.compartment_dimensions', 'true', facts.compartment_dimensions || ''); set('fact.compartment_description_en', 'true', facts.compartment_description_en); set('fact.compartment_description_zh', 'true', facts.compartment_description_zh || ''); }
  }

  // quote
  const quotes = of('quote');
  const quoteCurrent = quotes.find((q) => q.status === 'approved' && q.approved_by && (!q.valid_until || Date.parse(q.valid_until) > nowMs));
  const quoteExpired = quotes.find((q) => q.status === 'approved' && q.valid_until && Date.parse(q.valid_until) <= nowMs);
  if (quotes.length) {
    set('quote.exists', 'true');
    const q = quoteCurrent || quotes[0];
    if (q.reference) set('quote.reference', 'true', q.reference);
    set('quote.scope_verified', q.scope ? 'true' : 'false');
    setIf('quote.approved_current', !!quoteCurrent);
    setIf('quote.expired', !!quoteExpired);
    setIf('quote.unit_goods_price_verified', !!(quoteCurrent && quoteCurrent.unit_price && (quoteCurrent.scope || '').includes('goods')));
    setIf('quote.total_freight_price_verified', !!(quoteCurrent && quoteCurrent.total_price && quoteCurrent.destination && !(quoteCurrent.scope || '').includes('goods_only')));
    setIf('quote.product_only_ready', !!(quoteCurrent && quoteCurrent.sku && quoteCurrent.quantity && (quoteCurrent.scope || '').includes('goods')));
    setIf('quote.delivered_ready', !!(quoteCurrent && quoteCurrent.sku && quoteCurrent.quantity && quoteCurrent.destination));
    setIf('quote.scope_verified', !!(quoteCurrent && quoteCurrent.scope));
    if (quoteCurrent) {
      if (!(quoteCurrent.scope || '').includes('goods')) set('quote.scope_summary_en', 'true', `${quoteCurrent.unit_price} ${quoteCurrent.currency || 'USD'} per piece delivered`);
      else set('quote.scope_summary_en', 'true', `${quoteCurrent.unit_price} ${quoteCurrent.currency || 'USD'} per piece goods only, excluding freight`);
      if (quoteCurrent.quantity && (quoteCurrent.scope || '').includes('goods')) set('quote.product_only_ready', 'true');
      set('quote.scope_summary_zh', 'true', `${quoteCurrent.scope || ''}`);
      if (quoteCurrent.valid_until) set('quote.expiry_verified', 'true');
      if ((quoteCurrent.options || []).length >= 2 && quoteCurrent.status === 'approved') { set('quote.options_approved_current', 'true'); const [oa, ob] = quoteCurrent.options; set('quote.option_a_en', 'true', oa.summary_en || oa.name || ''); set('quote.option_b_en', 'true', ob.summary_en || ob.name || ''); set('quote.option_a_zh', 'true', oa.summary_zh || oa.summary_en || ''); set('quote.option_b_zh', 'true', ob.summary_zh || ob.summary_en || ''); }
      if (quoteCurrent.sku && quoteCurrent.quantity) { set('quote.single_product_quantity_bound', 'true'); set('order.quantity_confirmed', 'true'); set('order.quantity', 'true', quoteCurrent.quantity); set('selection.product_selected', 'true'); set('selection.product_label', 'true', (prodBySku.get(String(quoteCurrent.sku)) || {}).public_label_en || quoteCurrent.sku); }
      if (!quoteCurrent.included || !quoteCurrent.included.length) { set('quote.inclusions_en', 'true', 'goods'); set('quote.inclusions_zh', 'true', '货物'); }
      if (quoteCurrent.unit_price) set('quote.unit_price', 'true', `${quoteCurrent.currency || 'USD'} ${quoteCurrent.unit_price}`);
      if (quoteCurrent.total_price) set('quote.total_price', 'true', `${quoteCurrent.currency || 'USD'} ${quoteCurrent.total_price}`);
      if (quoteCurrent.destination) set('quote.destination', 'true', String(quoteCurrent.destination));
      if (quoteCurrent.reference) set('quote.reference', 'true', quoteCurrent.reference);
      if (quoteCurrent.valid_until) set('quote.valid_until_with_zone', 'true', quoteCurrent.valid_until);
      if (quoteCurrent.version !== undefined) set('quote.version', 'true', quoteCurrent.version);
      if ((quoteCurrent.included || []).length) { set('quote.inclusions_en', 'true', quoteCurrent.included.join(', ')); set('quote.inclusions_zh', 'true', quoteCurrent.included.join(', ')); }
      if ((quoteCurrent.excluded || []).length) { set('quote.exclusions_en', 'true', quoteCurrent.excluded.join(', ')); set('quote.exclusions_zh', 'true', quoteCurrent.excluded.join(', ')); }
      if ((quoteCurrent.tiers || []).length) {
        set('quote.tiers_ready', 'true'); set('order.quote_tiers_confirmed', 'true'); set('calc.two_tiers', (quoteCurrent.tiers || []).length >= 2 ? 'true' : 'false');
        setIf('quote.two_goods_tiers_verified', (quoteCurrent.tiers || []).length >= 2 && (quoteCurrent.scope || '').includes('goods'));
        const [t1, t2] = quoteCurrent.tiers || [];
        if (t1) { set('quote.tier_one_qty', 'true', t1.quantity); set('quote.tier_one_unit', 'true', `${quoteCurrent.currency || 'USD'} ${t1.unit_price || t1.price || ''}`); }
        if (t2) { set('quote.tier_two_qty', 'true', t2.quantity); set('quote.tier_two_unit', 'true', `${quoteCurrent.currency || 'USD'} ${t2.unit_price || t2.price || ''}`); }
        set('order.quote_tiers', 'true', (quoteCurrent.tiers || []).map((t) => t.quantity).join(' / '));
      }
    }
  }
  const receipts = of('delivery_receipt');
  if (receipts.some((r) => r.kind_detail === 'quote' && r.status === 'delivered')) { set('history.quote_sent', 'true'); set('history.multiple_quotes_sent', receipts.filter((r) => r.kind_detail === 'quote' && r.status === 'delivered').length >= 2 ? 'true' : 'false'); }
  if (receipts.some((r) => r.kind_detail === 'category' && r.status === 'delivered')) { set('history.category_catalog_sent', 'true'); set('history.category_material_already_delivered', 'true'); }
  if (receipts.some((r) => r.kind_detail === 'catalog' && r.status === 'delivered')) set('history.catalog_sent', 'true');

  // tasks
  const tasks = of('task');
  for (const t of tasks) {
    const open = ['open', 'in_progress', 'pending', 'acknowledged'].includes(String(t.status || ''));
    if (!open || !t.owner_id) continue;
    if (t.type === 'quote') { set('workflow.quote_check_in_progress', 'true'); if (t.owner_role_en) set('workflow.owner_role_en', 'true', t.owner_role_en); if (t.owner_role_zh) set('workflow.owner_role_zh', 'true', t.owner_role_zh); }
    if (t.type === 'payment') set('workflow.payment_check_in_progress', 'true');
    if (t.type === 'after_sales') { set('workflow.after_sales_check_in_progress', 'true'); set('workflow.handoff_recorded', 'true'); if (t.owner_role_en) set('workflow.owner_role_en', 'true', t.owner_role_en); if (t.owner_role_zh) set('workflow.owner_role_zh', 'true', t.owner_role_zh); }
  }

  // requested change / comparison / test standard / sample
  const changes = of('requested_change');
  if (changes.length) {
    const c = changes[0];
    set('order.requested_change_confirmed', 'true');
    set('order.requested_feature_confirmed', 'true');
    set('context.requested_change_confirmed', 'true');
    if (c.change_en) { set('order.requested_change_en', 'true', c.change_en); set('order.requested_feature_en', 'true', c.change_en); set('order.requested_change_zh', 'true', c.change_zh || ''); set('order.requested_feature_zh', 'true', c.change_zh || ''); }
    if (!c.change_en || !c.change_zh) set('context.change_scope_unknown', 'true');
  }
  const cmp = of('comparison_check');
  if (cmp.length) {
    const c = cmp[0];
    setIf('context.comparison_basis_verified', !!c.verified_by && c.customer_report_only !== true);
    setIf('context.competitor_extras_confirmed', c.labels_included === true && c.individual_wrap_included === true);
    setIf('customer.competitor_label_included', c.labels_included === true);
    if (c.quantity) set('order.quantity', 'true', c.quantity);
    if (c.scope) set('quote.scope_verified', 'true');
  }
  const tst = of('requested_test_standard')[0];
  if (tst) { set('compliance.standard_confirmed', 'true'); set('compliance.standard', 'true', tst.standard || ''); setIf('compliance.document_approved', !!tst.report_available); }
  const samples = of('sample');
  if (samples.length) { const s = samples[0]; setIf('order.sample_delivered', s.status === 'delivered' || s.status === 'buyer_approved'); setIf('order.sample_approved', s.status === 'buyer_approved'); }

  // orders / lines / previous orders
  const orders = of('order');
  if (orders.length) {
    const o = orders[0];
    setIf('order.confirmed', ['confirmed', 'in_production', 'in production'].includes(String(o.status)));
    if (o.status === 'in_production') set('order.in_production', 'true');
    setIf('order.reference_verified', !!o.reference && o.status === 'confirmed');
    if (o.reference) { set('order.reference', 'true', o.reference); set('history.last_order_reference', 'true', o.reference); }
    if (o.quantity) { set('order.quantity_confirmed', o.status === 'confirmed' ? 'true' : 'false'); set('order.quantity', 'true', o.quantity); }
    if (o.sku) { set('selection.product_selected', 'true'); set('selection.product_label', 'true', o.sku); }
  }
  const lines = of('order_lines')[0];
  if (lines && Array.isArray(lines.lines)) {
    const total = lines.lines.reduce((a, l) => a + Number(l.quantity || 0), 0);
    set('calc.total_pieces', 'true', total);
    set('context.multiple_styles_selected', lines.lines.length > 1 ? 'true' : 'false');
    const moq = Number(policy.moq_per_order || 0);
    set('calc.all_moq_met', moq ? (total >= moq && lines.lines.every((l) => Number(l.quantity || 0) >= Number(policy.moq_per_style || 0))) ? 'true' : 'false' : 'unknown');
    if (moq && total < moq) { set('calc.below_order_moq', 'true'); set('calc.order_shortfall', 'true', moq - total); }
    if (total >= moq) set('calc.below_order_moq', 'false');
    const colors = lines.lines.map((l) => l.colors).filter(Boolean);
    if (!colors.length) set('context.color_unknown', 'true');
    if (lines.lines.some((l) => l.colors && l.colors.length > 1)) set('context.multicolor_split_unknown', 'true');
  }
  const opp = of('opportunity')[0];
  const inboundText = (input.messages || []).filter((m) => (m.dir || m.role || m.direction || 'in') !== 'out').map((m) => String(m.text || '')).join('\n');
  const explicitNewOrder = /\b(?:new (?:enquiry|inquiry|order|request)|separate from (?:the )?last (?:order|one)|different from (?:the )?last order)\b/i.test(inboundText);
  if (opp) {
    if (explicitNewOrder) {
      // 明确新订单边界：上一商机的款/数量/Logo/旧报价只作为历史，不继承到当前新单
      set('history.previous_conversation', 'true');
      set('context.new_order', 'true');
      if (opp.quote_reference) { set('history.last_quote_reference', 'true', opp.quote_reference); set('quote.reference', 'true', opp.quote_reference); set('quote.approved_current', 'false'); }
      if (Array.isArray(opp.sku_ids) && opp.sku_ids.length) set('history.last_product_label', 'true', (prodBySku.get(opp.sku_ids[0]) || {}).public_label_en || opp.sku_ids[0]);
    } else {
      if (opp.quantity) { set('order.quantity', 'true', opp.quantity); set('order.quantity_confirmed', 'true', opp.quantity); }
      if (Array.isArray(opp.sku_ids) && opp.sku_ids.length === 1) { set('selection.product_selected', 'true'); set('selection.product_label', 'true', (prodBySku.get(opp.sku_ids[0]) || {}).public_label_en || opp.sku_ids[0]); }
      if (opp.logo === true) set('context.logo_confirmed', 'true');
      if (opp.quote_reference) { set('quote.reference', 'true', opp.quote_reference); setFalse('quote.approved_current'); }
    }
  }
  const prev = of('previous_order');
  if (prev.length) {
    const o = prev[0];
    set('history.previous_conversation', 'true');
    set('history.last_order_reference', 'true', o.order_reference || '');
    if (o.sku_ids && o.sku_ids.length) { set('history.last_product_confirmed', 'true'); set('history.last_product_label', 'true', (prodBySku.get(o.sku_ids[0]) || {}).public_label_en || o.sku_ids[0]); }
    if (o.price_current === false) set('history.old_price_not_current', 'true');
  }

  // pi / payment / shipment / complaint
  const pi = of('pi')[0];
  if (pi) { setIf('order.pi_approved_for_sharing', pi.status === 'approved'); if (pi.reference) set('order.pi_reference', 'true', pi.reference); }
  const proof = of('payment_proof')[0];
  if (proof) { setIf('context.payment_proof_received', !!proof.received); setIf('payment.not_yet_verified', !proof.finance_verified); }
  const fin = of('finance_receipt')[0];
  if (fin) {
    setIf('payment.receipt_verified', !!fin.verified_by && !!fin.bank_record_id);
    setIf('payment.balance_verified', fin.verified_by && has(fin, 'balance'));
    if (fin.received) { set('payment.amount_with_currency', 'true', `${fin.currency || ''} ${fin.received}`.trim()); set('payment.receipt_verified', 'true'); }
    if (fin.balance) set('payment.balance_with_currency', 'true', `${fin.currency || ''} ${fin.balance}`.trim());
  }
  const ship = of('shipment')[0];
  if (ship) { setIf('shipment.handover_verified', ship.handover_status === 'handed_over' && !!ship.verified_by); setIf('shipment.not_yet_handed_over', ship.handover_status === 'not_handed_over'); setIf('shipment.latest_event_verified', !!ship.latest_event_en); }
  const comp = of('complaint_evidence')[0];
  if (comp) { setIf('context.complaint_evidence_received', (comp.photo_asset_ids || []).length > 0 && comp.status === 'received'); setIf('context.damage_evidence_missing', !(comp.photo_asset_ids || []).length); }

  // asset search result
  const asr = of('asset_search_result')[0];
  if (asr && asr.state === 'confirmed_unavailable') {
    set('asset.requested_view_unavailable', 'true');
    if (asr.requested_view === 'inside') setFalse('asset.inside_view_ready');
    if (asr.requested_view === 'base') setFalse('asset.base_view_ready');
  }
  // assets: approved and not revoked => available
  const assets = of('asset');
  const liveAssets = assets.filter((a) => a.status === 'approved' && !a.revoked && !!a.approved_by);
  if (liveAssets.some((a) => a.asset_type === 'inside' || (a.view === 'inside' && /image/.test(a.asset_type || '')))) set('asset.inside_view_ready', 'true');
  if (liveAssets.some((a) => a.asset_type === 'base' || (a.view === 'base' && /image/.test(a.asset_type || '')))) set('asset.base_view_ready', 'true');
  if (liveAssets.some((a) => a.customer_id && a.asset_type === 'quote_document' && a.status === 'approved' && !a.revoked)) set('asset.quote_document_ready', 'true');
  if (liveAssets.some((a) => /proof|inspection|report/i.test(a.asset_type || ''))) set('asset.proof_ready', 'true');
  if (liveAssets.some((a) => a.asset_type === 'catalog_link')) set('asset.link_rechecked', 'true');
  if (liveAssets.some((a) => ['category_link', 'product_link', 'catalog_link'].includes(a.asset_type))) set('asset.link_rechecked', 'true');

  // 记录级派生变量（用于渲染）
  if (policyCurrent) {
    if (has(policy, 'moq_per_order')) set('policy.moq_order', 'true', policy.moq_per_order);
    if (has(policy, 'moq_per_style')) set('policy.moq_style', 'true', policy.moq_per_style);
  }
  if (selectedSku) set('selection.product_label', 'true', (pSel && pSel.public_label_en) || selectedSku);

  // settings assets payload（只从已批准未撤回素材构造 example.invalid 链接，测试不联网）
  const assetSettings = { catalog_url: '', categories: {}, products: {}, files: [] };
  const quoteByDoc = new Map(of('quote').map((q) => [String(q.document_asset_id || ''), q]).filter(([k]) => k));
  for (const a of liveAssets) {
    if (a.asset_type === 'catalog_link' && !assetSettings.catalog_url) assetSettings.catalog_url = a.url;
    if (a.asset_type === 'category_link' && a.category_id) {
      const info = catMap.get(String(a.category_id)) || {};
      const cur = assetSettings.categories[a.category_id] || { label: info.label_en || String(a.category_id), approved: true };
      cur.url = a.url; cur.approved = true; cur.label = info.label_en || cur.label;
      assetSettings.categories[a.category_id] = cur;
    }
    if (a.asset_type === 'quote_document') {
      const q = quoteByDoc.get(String(a.id)) || {};
      assetSettings.files.push({ id: a.id, key: a.id, type: 'quote_document', doc_type: 'quote_document', label: 'quote_document', url: a.url, approved: true, approved_by: a.approved_by, revoked: false, workspace_id: a.workspace_id || input.workspace_id || '', customer_id: a.customer_id || q.customer_id || '', opportunity_id: a.opportunity_id || q.opportunity_id || '', quote_reference: q.reference || '', version: String(q.version ?? a.product_version ?? ''), valid_until: q.valid_until || '', asset_revision: a.revision || 1 });
    }
    if (a.sku) {
      const p = prodBySku.get(String(a.sku)) || {};
      const cur = assetSettings.products[a.sku] || { label: p.public_label_en || a.sku, images: [], viewImages: {}, approved: true };
      cur.viewImages = cur.viewImages || {};
      if (a.asset_type === 'product_link') cur.url = a.url;
      if (a.asset_type === 'product_image') {
        const v = String(a.view || 'front').toLowerCase();
        if (a.url) { cur.viewImages[v] = a.url; if (v === 'front') cur.images = [a.url, ...(cur.images || []).filter((x) => x !== a.url)]; else if (!cur.images?.length) cur.images = [a.url]; }
      } else if (a.asset_type === 'detail_image' || a.asset_type === 'measurement_image') {
        const v = String(a.view || a.asset_type).toLowerCase();
        if (a.url) { cur.viewImages[v] = a.url; cur[a.asset_type] = a.url; }
      } else if (a.asset_type === 'image' || a.asset_type === 'category_image' || /image/.test(a.asset_type || '')) {
        if (a.url && !cur.images.includes(a.url)) cur.images.push(a.url);
      }
      cur.approved = true; cur.view = Object.keys(cur.viewImages).length === 1 ? Object.keys(cur.viewImages)[0] : (cur.view || '');
      assetSettings.products[a.sku] = cur;
    }
  }
  // 分类图片资产（asset_type=image + category_id + view=category）
  for (const a of liveAssets) {
    if (a.asset_type === 'image' && a.category_id && !a.sku) {
      const cur = assetSettings.categories[a.category_id] || { label: (catMap.get(String(a.category_id)) || {}).label_en || String(a.category_id), approved: true };
      cur.images = cur.images || []; if (a.url && !cur.images.includes(a.url)) cur.images.push(a.url); cur.approved = true;
      assetSettings.categories[a.category_id] = cur;
    }
  }
  const assetApproved = liveAssets.length > 0;
  // 需要图片的卡没有图时不要把其它资产当图片：只有 image 资产才提供 images
  return { evidence: ev, assetSettings, assetApproved, policy, products, selectedSku, quoteCurrent, quoteExpired, tasks, files };
}

export function seedAssetsIntoSettings(store, ws, assetSettings, approved) {
  store.patchSettings(ws, { assets: { catalog_url: assetSettings.catalog_url || null, categories: assetSettings.categories || {}, products: assetSettings.products || {}, files: assetSettings.files || [] } });
  if (approved) store.patchSettings(ws, {}, { approve: ['assets'] });
}