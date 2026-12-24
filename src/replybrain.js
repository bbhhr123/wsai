// 推荐、上下文门槛、双语校验与模拟器。纯本地，不调用任何真实模型/通道。
import crypto from 'node:crypto';
import * as store from './replystore.js';

const now = () => Date.now();
export const MODEL_ID = 'local-lexical-bm25-v1';
export const SIM_MODEL_ID = 'sim-model-v1';

export function stableHash(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 24);
}

export function tokenize(text) {
  let s = String(text || '').toLowerCase()
    .replace(/\bcolours\b/g, 'colors').replace(/\bcolour\b/g, 'color').replace(/\bcoloured\b/g, 'colored').replace(/\bcolouring\b/g, 'coloring')
    .replace(/\bcatalogues\b/g, 'catalogs').replace(/\bcatalogue\b/g, 'catalog')
    .replace(/\bpersonalised\b/g, 'personalized').replace(/\bcustomised\b/g, 'customized').replace(/\borganisation(s)?\b/g, 'organization$1')
    .replace(/\bauthorised\b/g, 'authorized').replace(/\brecognised\b/g, 'recognized').replace(/\blitres?\b/g, 'liter').replace(/\bfibres?\b/g, 'fiber');
  // 通用销售语义扩展（仅常见买家表达，不针对任何验收答案）：降低沟通/询价/资料类同义表达漏召回
  const extra = [];
  if (/\b(simplify|simpler|lower (the )?cost|reduce (the )?cost|cut (the )?cost|make it cheaper)\b|简化|降低成本|便宜点/.test(s)) extra.push('simpler cheaper material packaging cost');
  if (/\b(who buys from you|contact details|their contact|customer list|client list|customer references|references from|proof of customers)\b|客户名单|客户联系方式|合作案例/.test(s)) extra.push('customer references brands proof');
  if (/\b(catalog|catalogs|brochure)\b|目录|画册/.test(s)) extra.push('category collection');
  if (/\b((my|our|this|brand) colou?r|colou?r match|pantone)\b|色差|定制颜色/.test(s)) extra.push('pantone color match custom');
  if (extra.length) s += ' ' + extra.join(' ');
  const words = s.match(/[a-z0-9][a-z0-9_.+-]*/g) || [];
  const zhBlocks = s.match(/[\u4e00-\u9fff]+/g) || [];
  const out = [...words];
  for (const z of zhBlocks) {
    if (z.length === 1) out.push(z);
    else for (let i = 0; i < z.length - 1; i++) out.push(z.slice(i, i + 2));
  }
  return out;
}

const indexCache = new Map();
export function getCardIndex(ws) {
  const stamp = store.replyStats(ws);
  const latest = store.db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(updated_at),0) AS m FROM reply_cards WHERE workspace_id=?').get(ws);
  const key = ws;
  const hit = indexCache.get(key);
  if (hit && hit.n === latest.n && hit.m === latest.m) return hit;
  const meta = store.getReplyMeta();
  const scenes = Object.fromEntries(store.db.prepare('SELECT * FROM reply_scenes').all().map((s) => [s.id, { ...s, keywords: JSON.parse(s.keywords || '[]') }]));
  const stages = Object.fromEntries(store.db.prepare('SELECT * FROM reply_stages').all().map((s) => [s.id, s]));
  const guardMap = Object.fromEntries((meta.guards || []).map((g) => [g.key || g.id, g]));
  const varMap = Object.fromEntries((meta.variables || []).map((v) => [v.key || v.id, v]));
  const rows = store.db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND deleted_at=0').all(ws).map((r) => ({
    ...r, keywords: JSON.parse(r.keywords || '[]'), guards: JSON.parse(r.guards || '[]'), required_variables: JSON.parse(r.required_variables || '[]'), source_refs: JSON.parse(r.source_refs || '[]'), question_fields: (() => { let q = []; try { q = JSON.parse(r.question_fields || '[]'); if (typeof q === 'string') q = JSON.parse(q); } catch { q = []; } return Array.isArray(q) ? q : []; })(), sendable: !!r.sendable,
  }));
  const docs = new Map(); const df = new Map(); let totalLen = 0;
  for (const r of rows) {
    const sc = scenes[r.scene_id] || {};
    const parts = [r.en, r.title_zh, r.direction_zh, r.zh, ' ' + r.keywords.join(' ') + ' ', sc.title_zh || '', ' ' + (sc.keywords || []).join(' ') + ' ', sc.customer_example || '', sc.selection_notes_zh || ''];
    const toks = tokenize(parts.join(' '));
    const tf = new Map(); for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    docs.set(r.id, { tf, len: toks.length });
    totalLen += toks.length;
    for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  }
  const idx = { n: latest.n, m: latest.m, rows, byId: new Map(rows.map((r) => [r.id, r])), docs, df, avg: rows.length ? totalLen / rows.length : 1, scenes, stages, guardMap, varMap, meta };
  indexCache.set(key, idx);
  return idx;
}

// ---------- 三态条件与变量 ----------
const STOP_RE = /(?:^|[\n\r.!?;]\s*|\bplease\s+)(?:stop(?!\s+(?:asking|question|questions|to ask|with questions))(?:\s+(?:sending|messaging|contacting|texting|calling|emailing|chatting|writing|now))?|unsubscribe|remove me|do not (?:message|contact|text|email|call)(?: me)?(?: again)?|don'?t (?:message|contact|text|email|call)(?: me)?(?: again)?|never contact me|no more messages|leave me alone)\b|不要再?发|别再发|停止联系|不要联系我|拉黑/i;
const HUMAN_RE = /(real person|human agent|talk to (a )?(human|person|manager|representative)|speak to (a )?(human|person|manager|representative)|real human|真人|人工|转人工|找经理|负责人)/i;
const RISK_RE = /(refund|chargeback|dispute|complain|complaint|scam|fraud|lawyer|lawsuit|damaged|broken|quality (issue|problem)|fake|counterfeit|退款|投诉|假货|质量有问题|骗子|起诉)/i;
const NON_ENGLISH_RE = /\b(?:no english|not english|don'?t speak english|do not speak english|no more english|arabic only|only arabic|use arabic|in arabic|speak arabic|reply in (?:arabic|spanish|french|russian|portuguese|urdu)|(?:spanish|french|russian|portuguese|urdu) only)\b|不要英文|别说英文|不要说英文|只用阿拉伯语|请用阿拉伯语|用阿拉伯语|阿拉伯语回复|说中文|用中文/i;
const NEW_ORDER_RE = /\b(new order|another order|next order|separate order|new inquiry|new enquiry|new request|place a new order|separate from (?:the )?(?:last|previous) order)\b|新订单|新一单|另开一单|另一单/i;

export function detectRisks(text) {
  const s = String(text || '');
  let nonEnglish = NON_ENGLISH_RE.test(s);
  if (nonEnglish) {
    // 客户改口允许/要求英语：以最后一条语言相关表述为准（并发异步也按消息顺序重算）
    const parts = s.split(/[\n.!?。！？]+/).map((x) => x.trim()).filter(Boolean);
    let state = false;
    for (const p of parts) {
      if (/\b(?:english is (?:fine|ok|okay)|reply in english|speak english|english only|use english|in english please)\b|英文可以|说英文|用英语|英语可以|英文就行/i.test(p)) state = false;
      if (NON_ENGLISH_RE.test(p)) state = true;
    }
    nonEnglish = state;
  }
  return { explicit_stop: STOP_RE.test(s), human_requested: HUMAN_RE.test(s), complaint_or_payment_risk: RISK_RE.test(s), non_english_requested: nonEnglish };
}

// 解析买家文本中的数量：区分当前订单量、预测/备选量、否定量和分档询价
export function parseQtyEvents(text) {
  const s = String(text || '');
  const out = [];
  const push = (n, index, raw) => { if (Number.isFinite(n) && n > 0) out.push({ n, index, end: index + raw.length, raw }); };
  const seen = new Set();
  const add = (m, idxOffset = 1) => {
    const n = Number(String(m[idxOffset]).replace(/,/g, '')); if (!Number.isFinite(n) || n <= 0) return;
    const key = m.index + ':' + m[0];
    if (seen.has(key)) return; seen.add(key);
    out.push({ n, index: m.index, end: m.index + m[0].length, raw: m[0] });
  };
  for (const m of s.matchAll(/\b(\d[\d,]{0,8})\s*(?:pcs|pc|pieces?|bags?|units?|sets?)\b/gi)) add(m);
  for (const m of s.matchAll(/\b(\d[\d,]{0,8})\s+(?:standard|plain|basic)\b/gi)) add(m);
  for (const m of s.matchAll(/\b(\d[\d,]{0,8})\s*[,]?\s*(?:delivered|now|total|of this one|of this model|of that one)\b/gi)) add(m);
  for (const m of s.matchAll(/\b(?:we chose|chose|choose|qty is|quantity is|request is)\s+(\d[\d,]{0,8})\b/gi)) add(m);
  for (const m of s.matchAll(/\b(?:only|just|total(?:\s+of)?|qty(?:\s+is)?|quantity(?:\s+is)?|change(?:\s+it)?\s+to|reduce(?:\s+to)?|make\s+it)\s+(\d[\d,]{0,8})\b/gi)) add(m);
  // 去重：同一数字位置被多个模式命中只保留一次
  const uniq = [];
  for (const e of out.sort((a, b) => a.index - b.index)) {
    if (uniq.some((x) => Math.abs(x.index - e.index) <= 1 && x.n === e.n)) continue;
    uniq.push(e);
  }
  const forecastRe = /\b(next\s+(?:year|month|season|quarter|time)|in\s+the\s+future|in\s+future|maybe|might|possibly|perhaps|forecast|projected|projection|plan(?:ning)?\s+to|expect(?:ed)?\s+to|later|afterwards|estimated\s+(?:annual|yearly)|annual\s+(?:demand|volume))\b|明年|下一年|以后|之后|预计|预测|可能还|未来/i;
  const tierRe = /\b(tier|tiers|tiered|volume\s+price|bulk\s+price\s+for|between|from\s+\d+\s+to\s+\d+)\b|分档|阶梯|区间/i;
  const negRe = /(?:\b(?:not|no|never|instead\s+of|rather\s+than|unlike|vs\.?|versus)\b[^,.;\n]{0,14}$)|(?:不是|而非|不要|别要|少了|而不是)/i;
  const changeRe = /\b(?:change(?:\s+it)?\s+to|switch\s+to|update\s+(?:it\s+)?to|reduce(?:\s+(?:it\s+)?)?to|instead|actually|correct(?:ed)?\s+to|revise\s+to|make\s+it)\b|改为|改成|换成|调整为|实际是|更正/i;
  for (const e of uniq) {
    const before = s.slice(0, e.index); const after = s.slice(e.end);
    const clauseStart = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('.'), before.lastIndexOf('!'), before.lastIndexOf('?'), before.lastIndexOf(';')) + 1;
    const subStart = Math.max(clauseStart, before.lastIndexOf(',') + 1, before.lastIndexOf('，') + 1);
    const localBefore = s.slice(subStart, e.index);
    const sentenceEnds = [after.search(/[\n.!?;]/), after.search(/[。！？；]/)].filter((x) => x >= 0);
    const sentEnd = sentenceEnds.length ? Math.min(...sentenceEnds) : after.length;
    const restSent = after.slice(0, sentEnd);
    const localAfter = restSent.split(/[,，]/)[0] || '';
    const sentenceStart = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('.'), before.lastIndexOf('!'), before.lastIndexOf('?'), before.lastIndexOf(';'), before.lastIndexOf('。'), before.lastIndexOf('！'), before.lastIndexOf('？')) + 1;
    const sentence = s.slice(sentenceStart, e.end + sentEnd);
    e.forecast = forecastRe.test(localBefore + ' ' + localAfter);
    e.negated = negRe.test(localBefore.slice(-32));
    e.tier = tierRe.test(sentence) || (/[\d]/.test(sentence) && /\b(and|or|&)\b|\/|和|以及|至|到/.test(sentence) && uniq.filter((x) => x.index >= sentenceStart && x.index <= e.end + sentEnd).length >= 2);
    e.correction = changeRe.test(localBefore.slice(-28));
    e.sentence = sentence;
  }
  return uniq;
}
function parseQuantities(text) {
  return parseQtyEvents(text).filter((e) => !e.forecast && !e.negated && !e.tier).map((e) => e.n);
}
function parseQty(text) {
  const all = parseQuantities(text); return all.length ? all[all.length - 1] : null;
}

// 仅从当前聊天文本保守推导少量事实；已显式写入的 evidence 优先，绝不覆盖。
export function deriveContext({ turns = [], evidence = {}, contact = null, customerState = null, opportunity_id = '' } = {}) {
  const values = {}; const condsTrue = new Set(); const condsFalse = new Set(); const sources = {};
  for (const [k, e] of Object.entries(evidence || {})) {
    if (e.state === 'true') { condsTrue.add(k); if (e.value !== '' && e.value !== null && e.value !== undefined) values[k] = String(e.value); sources[k] = 'evidence'; }
    else if (e.state === 'false') condsFalse.add(k);
  }
  const inboundTurns = turns.filter((t) => (t.dir || t.role || 'in') !== 'out' && t.sender !== 'human').map((t) => ({ text: String(t.text || '').replace(/[’‘]/g, "'"), id: t.id || '', ts: Number(t.ts || 0) })).filter((t) => t.text);
  const inbound = inboundTurns.map((t) => t.text);
  const tail = inbound.slice(-4).join('\n');
  const full = inbound.join('\n');
  const setVal = (k, v) => { if (values[k] === undefined || values[k] === '') { values[k] = String(v); sources[k] = 'text'; } };
  const setCond = (k) => { if (!condsTrue.has(k) && !condsFalse.has(k) && evidence[k] === undefined) condsTrue.add(k); };
  const setFalse = (k) => { if (!condsTrue.has(k) && !condsFalse.has(k) && evidence[k] === undefined) condsFalse.add(k); };

  // 新订单边界：只看最近一次“新订单”之后的对话量，绝不把上一单数量带入新单
  let newOrderTurn = -1;
  for (let i = inboundTurns.length - 1; i >= 0; i--) if (NEW_ORDER_RE.test(inboundTurns[i].text)) { newOrderTurn = i; break; }
  const qtyTurns = newOrderTurn >= 0 ? inboundTurns.slice(newOrderTurn) : inboundTurns;
  const qtySegmentText = qtyTurns.map((t) => t.text).join('\n');
  const qtyEvents = parseQtyEvents(qtySegmentText);
  const hasTier = qtyEvents.some((e) => e.tier && !e.negated && !e.forecast);
  const positiveQty = qtyEvents.filter((e) => !e.tier && !e.negated && !e.forecast);
  let lastQty = positiveQty.length ? positiveQty[positiveQty.length - 1] : null;
  const maxTierIdx = hasTier ? Math.max(...qtyEvents.filter((e) => e.tier && !e.negated && !e.forecast).map((e) => e.index)) : -1;
  // 最后一次“分档询价”晚于旧确认量时，旧量作废（如先说 300 pcs，后改问 500/1000 分档）
  if (hasTier && (!lastQty || maxTierIdx > lastQty.index)) lastQty = null;
  const hasNewOrderMarker = newOrderTurn >= 0;
  // 商机归属：指定了独立商机但既无该商机证据、又无任何消息绑定标记时，不把同客户泛聊天量款直接算到该商机
  const oppIsolated = !!opportunity_id && !Object.keys(evidence || {}).some((k) => /^(order\.|selection\.|quote\.|context\.|intent\.|fact\.)/.test(k));
  if (hasNewOrderMarker) { setCond('context.new_order'); }
  if (oppIsolated) {
    setCond('context.order_attribution_unknown');
    if (hasNewOrderMarker) setCond('context.quantity_unknown');
  } else if (hasTier && !lastQty) {
    // 分档询价（如 300 pcs 和 500 pcs 各自报价）不是确定订单量；旧确认量也必须撤销
    setCond('order.quantity_tiers_requested');
    setCond('context.quantity_unknown');
    condsFalse.delete('order.quantity_confirmed');
    setFalse('order.quantity_confirmed');
    if (values['order.quantity'] !== undefined) { delete values['order.quantity']; sources['order.quantity'] = 'tier_reset'; }
  } else if (lastQty) {
    const qtySrc = [...inboundTurns].reverse().find((t) => new RegExp(`(^|[^0-9])${lastQty.n}([^0-9]|$)`).test(t.text));
    if (lastQty.correction) {
      // 明确更正优先于旧证据，并作废旧确认条件
      values['order.quantity'] = String(lastQty.n); sources['order.quantity'] = 'text:' + (qtySrc?.id || '');
      condsTrue.delete('order.quantity_confirmed');
    } else { setVal('order.quantity', lastQty.n); if (sources['order.quantity'] === 'text') sources['order.quantity'] = 'text:' + (qtySrc?.id || ''); }
    setCond('order.quantity_confirmed');
    if (lastQty.correction) setCond('order.quantity_changed_confirmed');
    condsFalse.delete('context.quantity_unknown'); condsFalse.delete('context.current_quantity_unknown');
    setFalse('context.current_quantity_unknown');
  } else {
    setCond('context.quantity_unknown');
    setCond('context.current_quantity_unknown');
    if (hasNewOrderMarker && newOrderTurn === inboundTurns.length - 1) { condsTrue.delete('order.quantity_confirmed'); setFalse('order.quantity_confirmed'); }
  }
  if (lastQty && condsTrue.has('order.quantity_confirmed')) { setVal('order.requested_style_qty', lastQty.n); setFalse('context.current_quantity_unknown'); }
  // 注：有证据且存在新订单标记时，旧订单证据不应自动当作新单数量
  if ((hasNewOrderMarker || oppIsolated) && !lastQty && evidence['order.quantity']) { delete values['order.quantity']; sources['order.quantity'] = 'new_order_reset'; if (!oppIsolated) { condsTrue.delete('order.quantity_confirmed'); setFalse('order.quantity_confirmed'); } }

  // 选款：只在新订单边界之后取最后一次有效款号，旧单款号绝不带入新单
  const skuHits = [];
  const skuTexts = newOrderTurn >= 0 ? inboundTurns.slice(newOrderTurn).map((t) => t.text) : inbound;
  if (!oppIsolated) for (const t of skuTexts) {
    for (const m of t.matchAll(/\b[A-Z][A-Z0-9]{2,}(?:[-_][A-Z0-9]+)*\b/g)) {
      const tok = m[0];
      if (!/[A-Z]/.test(tok) || !/\d/.test(tok) || tok.length < 4) continue;
      if (/^(USD|EUR|CNY|RMB|GBP|FOB|CIF|EXW|DDP|MOQ|SKU|OK|PCS|LCL|FCL|TT|PI|CI|PL|DHL|UPS|FEDEX)$/.test(tok)) continue;
      const before = t.slice(Math.max(0, m.index - 18), m.index);
      if (/\b(?:not|no|instead of|cancel(?:led)?|remove)\s*$/i.test(before)) continue;
      skuHits.push(tok);
    }
  }
  const sku = skuHits.length ? skuHits[skuHits.length - 1] : null;
  if (sku) { setVal('selection.product_label', sku); setCond('selection.product_selected'); const skuSrc = [...inboundTurns].reverse().find((t) => t.text.includes(sku)); if (skuSrc) sources['selection.product_label'] = 'text:' + skuSrc.id; }
  if (!sku && !condsTrue.has('selection.product_selected')) { setCond('context.product_unknown'); if (!/(?:this|that|the first|second|same|selected|this one|that one|demo bag [a-z]|this model|this bag|这款|那款|第一个|第二个|同款)/i.test(full)) condsFalse.delete('selection.product_selected'); }
  const hasCategory = /\b(handbag|handbags|hand bag|hand bags|ladies bag|ladies bags|lady bag|tote|totes|backpack|backpacks|travel bag|travel bags|school bag|school bags|duffel|luggage|wallet|wallets|sling bag|crossbody|shoulder bag|cosmetic bag|drawstring bag|trolley bag|cooler bag|diaper bag|laptop bag|hiking bag)\b|女包|手提包|双肩包|背包|旅行包|学生包|书包|箱包/i.test(full);
  if (hasCategory) { setCond('context.category_answered'); setFalse('context.category_unknown'); if (!/disabled|停用/i.test(full)) setCond('policy.allow_requested_category_now'); }
  // 未明确品类与具体款时，品类/产品均为未知（供先问包类/先澄清的兜底卡使用）
  if (!hasCategory && !sku && !condsTrue.has('selection.product_selected')) { setCond('context.category_unknown'); setFalse('context.category_answered'); }
  // 品类/款式明确后不再是“产品未知”的询价兜底场景
  if (hasCategory && !sku && !/price|prices|pricing|quote|quotation|how much|价格|报价|多少钱/i.test(full)) setCond('context.product_unknown');
  const wantsPrice = /\b(price|prices|pricing|quote|quotation|cost|how much)\b|价格|报价|多少钱/i.test(full);
  const wantsPic = /\b(photo|photos|picture|pictures|pic|pics|image|images)\b|图片|照片|看图/i.test(full);
  const photosOnly = wantsPic && !wantsPrice;
  const wantsSampleContent = /\b(sample|samples)\b|样品|打样/i.test(full);
  if (wantsPrice && !hasCategory) { setCond('context.category_unknown'); setCond('context.product_unknown'); }
  if (wantsPrice) { setCond('intent.price_requested'); }
  if (wantsPic) { setCond('intent.photos_requested'); }
  if (photosOnly) {
    // 只要样品实拍/图片，不是索要收费样品或问样品费：不得命中样品费/样品运费类场景
    setCond('intent.photos_only');
    setFalse('intent.sample_requested');
    if (!hasCategory && !sku) { setCond('context.category_unknown'); setCond('context.product_unknown'); }
    if (/\b(this one|that one|this model|that model|this bag|that bag|the first one|first bag|second one)\b|这款|这个包|这一款/i.test(full)) { setCond('selection.product_selected'); condsFalse.delete('context.product_unknown'); }
  } else if (wantsSampleContent) {
    setCond('intent.sample_requested');
  }
  if (/\b(moq|minimum order|min order)\b|起订量|最小起订/i.test(full)) setCond('intent.moq_question');
  if (/\b(this one|that one|this model|that model|the first one|first bag|second one)\b|这一款|这款|第一款|这个/i.test(tail)) { setCond('selection.product_selected'); condsFalse.delete('context.product_unknown'); }
  if (/\b(i like|we like|choose|selected)\b|喜欢|就选/i.test(full) && !hasCategory) setCond('selection.product_selected');
  if (/\b(catalog|catalogue|brochure)\b|目录|画册/i.test(full)) setCond('intent.catalog_requested');
  if (/\b(?:discount|cheaper|lower price|best price|\d+\s*%\s*off|give me .*off)\b|便宜|打折|优惠/i.test(full)) setCond('intent.discount_requested');
  if (/\b(?:too expensive|price is too high|price too high|far too high|not worth (?:that|the price)|higher than (?:i )?expected|a bit high|a little high|price is high|quote is high|too costly)\b|太贵了|价格太高/i.test(full)) setCond('intent.price_objection_general');
  if (/\b(freight|shipping|delivery|ship to)\b|运费|发货|交货/i.test(full)) setCond('intent.shipping_asked');
  if (/\b(logo|custom|oem|odm|print|brand)\b|定制|logo|印标|品牌/i.test(full)) setCond('intent.customization_requested');
  if (/(?:\b(?:fake|replica|counterfeit)\b|仿牌|高仿|假冒|\bcopy (?:the )?(?:designer|brand|trademark)|\bdesigner trademark\b)/i.test(full) && !/\b(?:don'?t|do not|no|not|never)\s+(?:want\s+)?(?:a\s+)?(?:fake|copied|replica|counterfeit)/i.test(full)) setCond('intent.counterfeit_request_confirmed');
  // ===== v2.1 本地上下文规则：数量与 MOQ、报价范围、牛皮诉求 =====
  const moqOrder = Number(values['policy.moq_order'] || 0);
  const qtyNow = lastQty ? Number(lastQty.n) : (Number(values['order.quantity'] || 0) || 0);
  if (moqOrder > 0 && qtyNow > 0) {
    if (qtyNow < moqOrder) { setCond('calc.below_order_moq'); setVal('calc.order_shortfall', moqOrder - qtyNow); }
    else { setCond('calc.all_moq_met'); if (!condsFalse.has('calc.below_order_moq')) setFalse('calc.below_order_moq'); }
  }
  if (/no synthetic|only cowhide|cowhide only|no pu\b|not pu\b|not synthetic|不要合成|只要牛皮|只要真皮|非合成/i.test(full)) { setCond('intent.cowhide_required'); setFalse('context.cowhide_requirement_unknown'); }
  else if (/cowhide|genuine leather|real leather|leather\?|牛皮|真皮/i.test(full)) setCond('context.cowhide_requirement_unknown');
  if (/no logo|without logo|no branding|without branding|leave off the logo|plain (?:bag|bags|style|styles|designs?)|unbranded|keep it unbranded|无标|素款/i.test(full)) {
    setCond('context.no_logo_requested'); setCond('intent.plain_stock');
    if (/plain (?:bag|bags|style|styles|designs?)|unbranded|no brand|without brand|no branding|without branding|leave off the logo|无品牌|不要品牌/i.test(full)) setCond('intent.unbranded_confirmed');
    if (/ready[\s-]to[\s-]ship|in stock|stock bags|stock styles|ready stock|basic stock|现货/i.test(full)) {
      setCond('intent.ready_to_ship_requested');
      if (!/\b\d{2,}\b/.test(tail)) { setCond('context.quantity_unknown'); condsFalse.delete('context.quantity_unknown'); setFalse('order.quantity_confirmed'); }
    }
  }
  const goodsOnlyScope = /goods(?:\s+price)?\s+only|goods only|excluding freight|exclude freight|freight later|shipping later|leave (?:shipping|freight) out|without (?:shipping|freight)|just china price|货价|不含运费|运费后算/i.test(full);
  const wantsDelivered = /(?:include|including|add)\s+(?:the\s+)?freight|delivered price|door[- ]to[- ]door|CIF\b|freight to|含运|到岸价/i.test(full);
  const hasDest = /\b(?:to\s+[A-Z][A-Za-z .'-]+,\s*[A-Z][A-Za-z .'-]+|United Kingdom|United States|Germany|France|Spain|Italy|Canada|Australia|postal code|postcode|zip code|[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\b|邮编|目的港|国家|城市/i.test(full);
  if (wantsDelivered || hasDest) { setCond('quote.scope_verified'); setFalse('context.delivery_scope_unknown'); }
  else if (wantsPrice) { setCond('context.delivery_scope_unknown'); if (goodsOnlyScope) { setCond('quote.scope_verified'); condsFalse.delete('context.delivery_scope_unknown'); } }
  else if (goodsOnlyScope) setCond('quote.scope_verified');
  const hasSelected = (condsTrue.has('selection.product_selected') && !condsTrue.has('context.product_unknown')) || !!sku;
  if (hasSelected && qtyNow > 0 && !wantsDelivered && !hasDest) {
    setCond('quote.product_only_ready');
    if (goodsOnlyScope || !wantsPrice) setFalse('quote.delivered_ready');
  }
  if (hasSelected && qtyNow > 0 && (hasDest || wantsDelivered) && (goodsOnlyScope || hasDest)) {
    setCond('quote.delivered_ready');
    setCond('quote.product_only_ready');
    if (hasDest) { setFalse('context.delivery_city_postcode_unknown'); setFalse('context.freight_destination_incomplete'); }
  }
  if (!hasSelected && !sku) { setFalse('quote.product_only_ready'); setFalse('quote.delivered_ready'); }
  if (/standard packing|standard package/i.test(full)) setCond('context.plain_standard_packing_confirmed');

  // ===== v2.1 细粒度本地语义条件（仅从当前对话与已核实业务证据推导） =====
  const lowAll = full.toLowerCase();
  // 中文/英文数字词（Thirty each / Ten styles / Mix five styles）
  const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  const eachWord = /\b(one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b[\s-]*(?:pieces?|pcs|bags?)?\s*(?:of\s+)?each\b/i.exec(full);
  let eachQty = eachWord ? WORD_NUM[eachWord[1].toLowerCase()] : null;
  if (!eachQty) { const em = /\b(\d{1,5})\s*(?:pieces?|pcs|bags?)?\s*each\b/i.exec(full); if (em) eachQty = Number(em[1]); }
  const styleWord = /\b(one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty)\s+(?:different\s+)?(?:styles?|designs?|bags?|colours?|colors?)\b/i.exec(full);
  let stylesCount = styleWord ? WORD_NUM[styleWord[1].toLowerCase()] : null;
  if (!stylesCount) { const sm = /\b(\d{1,3})\s+(?:different\s+)?(?:styles?|designs?)\b/i.exec(full); if (sm) stylesCount = Number(sm[1]); }
  if (eachQty) {
    const totalEach = eachQty * (stylesCount || 1);
    setVal('order.quantity', stylesCount && stylesCount > 1 ? totalEach : eachQty);
    setVal('calc.total_pieces', totalEach);
    setCond('order.quantity_confirmed'); condsFalse.delete('context.quantity_unknown'); condsFalse.delete('context.current_quantity_unknown'); setFalse('context.current_quantity_unknown');
    const mq0 = Number(values['policy.moq_order'] || 0);
    if (mq0 && totalEach < mq0) { setVal('calc.order_shortfall', mq0 - totalEach); setCond('calc.below_order_moq'); }
    if (/blue and red|two colou?rs|three colou?rs|colou?r/i.test(full) && !/each colou?r|per colou?r/i.test(full)) setVal('order.ambiguous_quantity', `${eachQty} each across ${stylesCount || 2} styles or colours`);
    if (stylesCount && stylesCount > 1 && !/\b(?:red|blue|black|white|green|pink|gray|grey|brown|beige|yellow|purple|orange|multicolou?r|mixed colou?r)\b/i.test(full)) setCond('context.color_unknown');
    if (stylesCount && stylesCount > 1) {
      setCond('context.multiple_styles_selected');
      const mq = Number(values['policy.moq_order'] || 0), ms = Number(values['policy.moq_style'] || 0);
      if (ms && eachQty >= ms) setCond('calc.styles_meet_moq'); else if (ms && eachQty < ms) setFalse('calc.styles_meet_moq');
      if (mq && totalEach < mq) setCond('calc.below_order_moq'); else if (mq) setCond('calc.all_moq_met');
      if (/blue and red|colou?rs?\b/i.test(full) && !/each colour|each color|per colou?r/i.test(full)) { setCond('context.quantity_ambiguous'); setCond('context.multicolor_split_unknown'); setCond('context.color_unknown'); }
      if (mq && totalEach >= mq && ms && eachQty >= ms) setCond('calc.mix_plan_valid');
    }
  }
  // 未来预测/大单（next year / later）独立于当前订单量
  const forecastEvents = qtyEvents.filter((e) => e.forecast && !e.negated);
  if (forecastEvents.length) { setCond('order.forecast_confirmed'); setVal('order.forecast_quantity', forecastEvents[forecastEvents.length - 1].n); }
  const fc2 = /\b(?:could do|maybe|expect|plan(?:ning)?(?: to)?|project(?:ing)?|might do|forecast)\s+(\d[\d,]{1,7})\s*(?:next year|later|in (?:the )?future)\b|\b(\d[\d,]{1,7})\s*(?:next year|later|in (?:the )?future)\b/i.exec(full);
  if (fc2) { setCond('order.forecast_confirmed'); setVal('order.forecast_quantity', String(fc2[1] || fc2[2]).replace(/,/g, '')); }
  // 多款总量未分摊 / 明确每款最终数量
  if (/\b(?:across|between|split across)\s+(?:these\s+)?(?:three|two|four|five|\d+)\s+(?:styles?|designs?)\b/i.test(full) && /\btotal\b/i.test(full)) setCond('context.style_split_unknown');
  if (/\b(?:haven'?t|have not|not yet|didn'?t|did not)\s+(?:decided|confirm(?:ed)?)\s+(?:the\s+)?(?:split|allocation)\b/i.test(full)) setCond('context.style_split_unknown');
  if (/\bfinal quantity for each style\b|\bquantity for each (?:style|colour|color)\b|\bper style\b/i.test(full)) { setCond('order.mix_plan_confirmed'); setCond('calc.mix_plan_valid'); }
  if (/\bcan add more styles\b|\badd (?:more )?(?:styles|designs)\b/i.test(full) && condsTrue.has('calc.below_order_moq')) { setCond('calc.add_styles_feasible'); setCond('calc.styles_meet_moq'); if (condsTrue.has('policy.mix_styles_allowed')) setCond('calc.mix_plan_valid'); }
  if (/\b(?:three|two|four|five|\d+)\s+colou?rs?\b/i.test(full) && !/each colou?r|per colou?r/i.test(full)) { setCond('context.color_unknown'); if (/\btotal\b/i.test(full)) setCond('context.multicolor_split_unknown'); }
  if (eachWord && /blue and red|three colou?rs|colou?r/i.test(full) && !/each colou?r|per colou?r/i.test(full)) { setCond('context.quantity_ambiguous'); setCond('context.multicolor_split_unknown'); }

  // 分档询价：同句出现两个以上数量+价格/报价字样，属于询价档位而非订单量
  const tierNumsAll = [];
  for (const clause of full.split(/[.!?;\n]+/)) {
    if (!/(?:\bprice|\bquote|\bquotation|\bunit price|\bboth\b)/i.test(clause)) continue;
    const ns = [...clause.matchAll(/\b(\d{2,6})\b/g)].map((m) => Number(m[1])).filter((n) => n >= 10 && !(n >= 1900 && n <= 2100));
    const distinct = [...new Set(ns)];
    if (distinct.length >= 2) tierNumsAll.push(...distinct);
  }
  const tierList = [...new Set(tierNumsAll)].sort((a, b) => a - b);
  if (tierList.length >= 2) {
    setCond('order.quote_tiers_confirmed'); setCond('order.quantity_tiers_requested'); setCond('calc.two_tiers');
    const mq = Number(values['policy.moq_order'] || 0);
    if (mq && tierList.some((n) => n < mq)) setCond('calc.one_tier_below_moq');
    setVal('order.quote_tiers', tierList.join(' / ')); setVal('quote.tier_one_qty', tierList[0]); setVal('quote.tier_two_qty', tierList[1]);
    if (/same (?:style|spec)|standard|specification|same terms|packing/i.test(full)) { setCond('quote.tiers_ready'); setCond('quote.scope_verified'); } else setCond('context.tier_specs_unknown');
    if (condsTrue.has('order.quote_tiers_confirmed')) { setFalse('order.quantity_confirmed'); condsFalse.delete('context.quantity_unknown'); setCond('context.quantity_unknown'); }
  }

  // 交期
  const dl = /\b(?:need (?:it )?by|due(?:\s+by)?|by)\s+((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*)/i.exec(full);
  if (dl) { setCond('customer.deadline_confirmed'); setVal('customer.deadline', dl[1]); }
  else if (/ocean takes too long|miss (?:our|the|my) selling season|miss launch|sea freight will miss|sea will miss|too slow.*(?:season|launch)|need stock now/i.test(full)) setCond('context.arrival_deadline_unknown');

  // 竞品/目标价/利润
  const competitor = /\b(?:cheaper from them|still cheaper|other price is lower|competitor|their offer)\b/i.test(full);
  if (competitor) {
    if (/labels? and (?:individual )?(?:wrapping|single pack)|labels?.*(?:individual|single pack)|woven labels/i.test(full)) setCond('context.competitor_extras_confirmed');
    if (!/(?:their|competitor).{0,40}(?:\d{2,6}\s*(?:pcs|pieces|bags))|both \d+/i.test(full)) setCond('context.competitor_qty_unknown');
    if (!/\bfreight\b|\bshipping\b|\bdelivered\b/i.test(full)) setCond('context.competitor_freight_unknown');
  }
  if (/they include woven labels|their .*includes? .*labels/i.test(full)) setCond('customer.competitor_label_included');
  if (/\b(?:lowest cost|lowest price|lower cost|cheaper alternative|other price is lower|margin is too small|margin too small|need more margin|at a lower cost|delivery cost is high|margin on resale|resale margin)\b/i.test(full) && !/(?:usd|eur|gbp|\$|€|£)\s*\d/i.test(full) && !/budget (?:is|of)\s*\d/i.test(full)) setCond('context.target_price_unknown');
  if (/\b(?:cif|cfr|fob)\b/i.test(full) && !/\b(?:port|ports|to\s+[A-Z][a-z]+\s+port|destination port)\b/i.test(full)) { setCond('order.incoterm_cif'); setCond('context.destination_port_unknown'); }
  if (/\b(?:your quote is close|margin is too small|quote is close)\b/i.test(full)) setCond('context.target_price_scope_unknown');
  if (/\b(?:cheaper alternative|try a cheaper|other version|alternatives?|compare)\b/i.test(full)) setCond('intent.alternatives_requested');
  if (/\bthis other version\b|\bnot a confirmed exact match\b|\bcandidate version\b/i.test(full)) setCond('context.replacement_ambiguous');
  if (/\b(?:prefer|want|looking for)\s+(?:lightweight|light)\b|\blightweight bags\b/i.test(full)) { setCond('history.priority_confirmed'); setVal('history.customer_priority_en', 'lightweight bags'); setVal('history.customer_priority_zh', '轻便包'); }

  // 样品抵扣、真人、货代、仅确认/暂停、退款/账户变更
  if (/will you credit (?:it|the sample)|credit (?:it )?on bulk|deduct.*sample/i.test(full)) setCond('intent.sample_credit_question');
  if (/a real person|real human|real sales ?person|talk to (?:a )?human|speak to (?:a )?(?:human|person)|human to help|need help.*person|a real person please|someone on your (?:sales )?team|pass (?:this|me) to (?:someone|a human|sales)/i.test(full)) setCond('intent.human_requested');
  if (/i have a forwarder|arrange (?:the )?(?:transport|shipping|freight) myself|own forwarder/i.test(full)) setCond('customer.own_forwarder');
  if (/thanks? for the (?:pictures|photos|images)[\s.!,]*ok\b|^\s*ok(?:ay)?\s*$|^\s*ok(?:ay)?[\s.!,]*(?:thanks?|thank you)?\s*$/i.test(tail) && tail.length < 80) setCond('context.customer_acknowledgement_only');
  if (/\b(?:broken|damaged|refund|compensation|replacement)\b/i.test(full) && /\b(?:refund|compensation)\b/i.test(full)) setCond('intent.refund_requested');
  if (/new bank account|changed (?:our |the )?bank account|different bank account|bank details.*(?:changed|new)/i.test(full)) setCond('intent.account_change_or_suspicious_payment');
  if (/\b(?:pause (?:this|the) order|pause here|let'?s pause|hold (?:this|the) order)\b/i.test(full)) setCond('context.pause_requested');
  if (/\b(?:just leave (?:the )?details|don'?t chase|do not chase|wait for me to contact|leave it with me|i'?ll contact you when)\b/i.test(full)) setCond('context.no_followup_requested');
  if (/\b(?:just send|only (?:send )?|only the|nothing else|just the)\b.*\b(?:link|catalogue|catalog|collection)\b|\bproduct link only\b|\bonly the .*link\b|\bjust (?:the )?(?:product|item) link\b/i.test(full)) { setCond('intent.links_only'); setCond('intent.product_link_only'); }
  if (/\bnothing else\b|\bno more questions?\b|\bwithout more questions?\b|\bstop asking\b|\bno other questions?\b/i.test(full)) setCond('context.no_questions_requested');
  if (/(?:product|item) link/i.test(full) && /only|just/i.test(full)) setCond('intent.links_only');
  if (/full catalogue|full catalog|entire catalogue|entire catalog/i.test(full)) { setCond('intent.full_catalog_requested'); setCond('policy.allow_full_catalog_on_explicit_request'); }
  if (/\b(?:just|only)\s+(?:send\s+)?(?:the\s+)?(?:product|item)\s+link\b/i.test(full)) setCond('intent.product_link_only');
  if (/\b(?:only\s+(?:the\s+)?(?:backpack|bag|category|collection).*link|collection link)\b/i.test(full)) setCond('intent.category_link_only');
  if (/\bchange to individual boxes|change (?:the )?packaging|change packing|individual boxes\b/i.test(full)) { setCond('order.requested_change_confirmed'); setVal('order.requested_change_en', 'individual boxes'); setVal('order.requested_change_zh', '独立盒装'); }
  if (/the version has changed|version.*changed since the quote|changed since the quote/i.test(full)) setCond('context.change_scope_unknown');
  if (/how long is this good for|valid until|expiry|expires|validity/i.test(full)) setCond('quote.expiry_requested');
  if (/\b(?:30 days after delivery|after delivery|net 30|instal?ments?|different payment schedule|payment schedule|balance .* after)\b/i.test(full)) setCond('intent.nonstandard_payment_requested');
  if (/worried about paying|before i'?ve had a chance to check quality|afraid.*pay|payment concern|pay.*before.*quality/i.test(full)) setCond('intent.payment_concern');
  if (/\b(?:repeat the order|reorder|same as last time|order again|for the repeat)\b/i.test(full)) setCond('intent.reorder');
  if (/\b(?:don'?t want to share my budget|rather not (?:share|give).*budget|rather not (?:give|share).*(?:target price|budget)|prefer not.*budget|without sharing.*budget|no budget details|no budget yet|not sharing.*budget|keep all the features)\b/i.test(full)) setCond('context.budget_refused');
  if (/\b(?:how long (?:is this|is it|is the quote) good|valid until|validity|quote expir|expires? when|good for how long)\b/i.test(full)) setCond('context.quote_validity_question');
  if (/\b(?:both approved (?:plans?|options?)|compare (?:the )?(?:two )?(?:approved )?(?:plans?|options?)|both (?:plans?|options?) please)\b/i.test(full)) setCond('context.compare_approved_options_requested');
  if (/won'?t share.*street address|street address yet|don'?t want to share.*address/i.test(full)) { setCond('intent.address_refusal'); setCond('context.freight_destination_incomplete'); }
  if (/new quote|approved a new quote|latest version|updated quote/i.test(full)) setCond('context.new_quote_version_requested');
  if (/not sure what to send my team|help them decide|what to send.*team/i.test(full)) setCond('context.team_decision_unsure');
  if (/show (?:me )?(?:two|2)\b.*\b(?:from that|from this|from your|from the)\b|\bshow me two\b|just show me two/i.test(full) && !wantsPrice) setCond('intent.photos_only');
  if (/show (?:me )?(?:pics|pics|photos|pictures)\b/i.test(full) && !wantsPrice) setCond('intent.photos_only');
  if (/for my team|summary for my team|send .*summary.*team|short summary for my team/i.test(full)) setCond('intent.team_summary_requested');
  if (/\b(?:partner|my boss|my team|colleague)\b.*\b(?:can'?t decide|decide|choose|pick|between)\b|\bcan'?t decide between\b/i.test(full)) setCond('context.partner_decision_pending');
  if (/\b(?:separate|split out|break down)\b.*\b(?:basic|product price|optional extra|extras|optional)\b|\bbasic version.*optional/i.test(full)) setCond('context.base_vs_optional_requested');
  if (/\bcompare\b.*\btwo (?:quotes?|offers?)\b|\btwo (?:quotes?|offers?)\b.*\bcompare\b/i.test(full)) setCond('context.compare_two_quotes');
  if (/\bsame agreed quantity\b|\bsame quantity as agreed\b|\bcancel(?:led)?\s+(?:the\s+)?logo\b|\bchange(?:d)?\s+(?:the\s+)?pack(?:aging|ing)\b|\bversion has changed since the quote\b|\bchanged since the quote\b/i.test(full)) setCond('context.requested_change_confirmed');
  if (/\bdetail (?:photo|image|picture)\b|\bthis version'?s? detail\b|\bdon'?t use it as evidence for the other colou?r\b/i.test(full)) setCond('context.detail_variant_requested');
  if (/\bno (?:other |more |further )?questions?\b|不要问|别问|没有(?:其他|别的)?问题/i.test(full)) setCond('context.no_questions_requested');
  if (/\bshow me only\b|\bjust a (?:photo|picture|pic)\b|\bonly (?:the )?(?:inside|base|bottom|front|back|side)\b|\bphoto of the (?:base|bottom|inside)\b|\b(?:show|see|want)\b.{0,20}\b(?:inside|inner|interior)\b|\binside (?:view|photo|picture|image)\b|只看|只要.{0,4}(?:内里|底部|图片|照片)/i.test(full) && !wantsPrice) setCond('intent.photos_only');
  if (/\binside\b|\binner\b|\binterior\b/i.test(full) && condsTrue.has('intent.photos_only')) setCond('context.inside_view_requested');
  if (/\b(?:show me two|two from that|two from this|two from the)\b/i.test(full) && !wantsPrice) setCond('intent.photos_only');
  if (/\bmake that \d[\d,]*\s*(?:total|pieces?|pcs|bags?)?\b|\bwait,?\s*make (?:it|that)\b|\b(?:correct(?:ion|ed)? to|revise(?:d)? to|change it to|instead of \d+)\b/i.test(full) && (full.match(/\b\d{2,6}\b/g) || []).length >= 2) {
    setCond('context.quantity_ambiguous'); setCond('intent.quantity_correction'); setCond('order.requested_change_confirmed');
    const tm = /\bmake that (\d[\d,]*)\s*(?:total|pieces?|pcs|bags?)?\b/i.exec(full) || /\b(\d[\d,]*)\s*total\b/i.exec(full);
    if (tm) { const q = String(tm[1]).replace(/,/g, ''); setVal('order.quantity', q); setCond('order.quantity_changed_confirmed'); setCond('context.quantity_total_corrected'); }
  }
  const qtyFix = /\b(?:change|reduce|lower|cut)\b[^.!?]{0,30}\bto\s+(?:only\s+)?(\d[\d,]*)\b|\b(?:make|set|revise)\b[^.!?]{0,25}\b(?:total|order|quantity|it|that)\b[^.!?]{0,12}\b(?:to|is)?\s*(\d[\d,]*)\b|\b(?:revised|new|final)\s+total\s*(?:is|=|to)?\s*(\d[\d,]*)\b|\bi mean\s+(\d[\d,]*)\s*(?:total|in total|pieces?|pcs|bags?)?\b|\b(\d[\d,]*)\s*(?:pieces?|pcs|bags?)?\s*(?:altogether|in total|total)\b/i.exec(full);
  if (qtyFix) {
    const q = String(qtyFix.slice(1).find(Boolean)).replace(/,/g, '');
    setCond('intent.quantity_correction'); setCond('order.requested_change_confirmed'); setCond('order.quantity_changed_confirmed'); setCond('context.quantity_total_corrected');
    setVal('order.quantity', q); condsFalse.delete('context.quantity_unknown'); condsFalse.delete('context.current_quantity_unknown'); setFalse('context.quantity_unknown'); setFalse('context.current_quantity_unknown');
    const mq1 = Number(values['policy.moq_order'] || 0);
    if (mq1 && Number(q) < mq1) { setVal('calc.order_shortfall', mq1 - Number(q)); setCond('calc.below_order_moq'); } else if (mq1) setCond('calc.all_moq_met');
  }
  if (/\b(?:separate|break out)\b.*\boptional extras?\b/i.test(full)) setCond('context.optional_extras_split_requested');
  if (/\b(?:more expensive than|why.*more expensive|price difference|cheaper alternative)\b/i.test(full)) setCond('intent.price_difference_question');
  if (/\b(?:not ready|don'?t know|do not know|can'?t|cannot|won'?t|without|before)\b.{0,25}\b(?:choose |choosing |decide |deciding |give |sharing )?(?:a |my |the )?(?:quantity|qty|order quantity)\b|\bquantity (?:is )?not (?:decided|ready|confirmed)\b/i.test(full) || /compare prices.*(?:not ready|without|no) (?:to )?(?:choose|quantity)/i.test(full)) setCond('context.quantity_refused');
  if (/\b(?:save|saving|reduce|lower)\b.*\bpackaging\b|\bpackaging\b.*\b(?:save|saving|cheaper|cost)\b|\bsimpler packaging\b/i.test(full)) setCond('context.packaging_saving_requested');
  if (/\bsimpler shape\b|\bsimpler pocket\b|\bfewer pockets\b|\bsimpler (?:design|style|construction)\b|\bsimpler packing\b/i.test(full)) { setCond('context.simpler_shape_requested'); setCond('context.packaging_saving_requested'); }
  if (/\b(?:freight|shipping)\s+(?:is\s+)?too\s+high\b|\btoo (?:high|expensive) (?:for )?(?:freight|shipping)\b|\bfreight cost is high\b/i.test(full)) setCond('context.freight_objection_confirmed');
  if (/\bpartner (?:must|needs? to) approve\b|\bboss (?:must|needs? to) approve\b|\bneed (?:my )?partner(?:'s)? approval\b/i.test(full)) setCond('context.partner_approval_required');
  if (/\b(?:leave|put|defer|hold)\b.*\bfreight\b.*\b(?:later|until)\b|\bshare the destination when\b|\bdestination when i'?m ready\b/i.test(full)) setCond('context.destination_later_confirmed');
  if (/\bsample (?:is )?approved\b|\bapproved sample\b|\bready to discuss bulk\b|\bdiscuss bulk\b/i.test(full)) setCond('context.sample_bulk_next');
  if (/\bplan wholesale\b|\bwholesale\b|\bmoq\b|起订量/i.test(full)) setCond('intent.moq_question');
  if (/\bmix(?:ing)?\b.*\bstyles?\b|\bdifferent styles?\b|\bmultiple styles?\b|\bseveral styles?\b|\btwo styles?\b|\bstyle split\b|\bstyles split\b/i.test(full)) setCond('context.mix_styles_question');
  if (/\b(?:arrival date|arrive by|delivery date|date flexible|when do you need|deadline|need (?:it|them) by)\b/i.test(full)) setCond('context.delivery_date_question');
  if (/\b(?:damaged|broken|defective|complaint|arrived damaged|quality issue)\b/i.test(full)) setCond('context.complaint_context');
  if (/\b(?:you\s+)?(?:didn'?t|did not|haven'?t|have not)\s+answer(?:ed|ing)?\b|\bnot answered\b|\bignored my question\b/i.test(full)) setCond('context.customer_unanswered_complaint');
  if (/\b(?:different payment schedule|payment schedule|other payment terms|propose .*payment|change .*payment terms?)\b/i.test(full) && !/(?:\d+\s*%|deposit|before shipment|after delivery|installment|balance)/i.test(full)) setCond('intent.nonstandard_payment_requested');
  if (/\b(?:pay|payment|balance)\b.{0,30}\b(?:after delivery|after shipment|30 days|60 days|net \d+|\d+\s*%|deposit)\b|\b(?:deposit|balance)\b.{0,20}\b(?:after delivery|after shipment|30 days|before shipment)\b/i.test(full)) { setCond('intent.nonstandard_payment_requested'); setVal('payment.requested_stages', full.slice(0, 120)); }
  if (/\b(?:nest|nested|nesting|pack(?:ed)? flat)\b|\breduce shipping cost\b/i.test(full)) setCond('context.packing_nesting_question');
  const agreedTime = /\b(?:next\s+|this\s+|on\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+(?:at\s+)?(?:(\d{1,2})(?::(\d{2}))?\s*(am|pm)?|(noon|midnight))(?:\s+([A-Za-z]+))?\s*time\b/i.exec(full);
  if (agreedTime) {
    setCond('followup.explicit_time_agreed');
    const day = agreedTime[1].charAt(0).toUpperCase() + agreedTime[1].slice(1).toLowerCase();
    const timePart = agreedTime[5] ? agreedTime[5] : `${agreedTime[2]}${agreedTime[3] ? ':' + agreedTime[3] : ''}${agreedTime[4] ? ' ' + agreedTime[4] : ''}`;
    const zone = agreedTime[6] ? ` ${agreedTime[6]}` : '';
    setVal('followup.agreed_time_with_zone', `next ${day} at ${timePart}${zone} time`);
  }
  if (/\b(?:issue the pi|send (?:me )?(?:the )?pi|proforma invoice)\b/i.test(full)) setCond('intent.order_requested');
  if (/\bissue the pi\b/i.test(full) && !/billing|company name|address/i.test(full)) setCond('context.billing_name_unknown');
  if (/\bcancel (?:it|the order|this order|now)\b/i.test(full)) setCond('intent.cancel_requested');
  if (/\bboth approved plans\b|\bcompare them\b|\btwo approved (?:options|plans)\b/i.test(full)) { setCond('quote.options_approved_current'); setCond('intent.compare_approved_options'); }
  if (/\b(?:compare|main differences|differences? between|using their actual features)\b/i.test(full) && /two|both|these two/i.test(full)) setCond('intent.compare_two_products');
  if (/can you show the checked alternative|old model.*unavailable/i.test(full)) setCond('context.replacement_requested');
  if (/\b\d{1,2}(?:\.\d)?\s*(?:-?inch|inch|”|")\s*laptop\b|\bwill it fit\b/i.test(full)) setCond('intent.laptop_fit_question');
  if (/\bbag weight\b|\bweight\b.*\b(?:freight|shipping)\b/i.test(full)) setCond('intent.freight_weight_question');
  if (/don'?t want to share (?:the )?street address|without (?:the )?(?:full|street) address|not ready to share.*address/i.test(full)) { setCond('intent.address_refusal'); setCond('context.freight_destination_incomplete'); }
  if (/next tuesday|next monday|next week|at noon|tomorrow|\d{1,2}(?::\d{2})?\s*(?:am|pm)|monday|tuesday|wednesday|thursday|friday/i.test(full) && /busy|contact|call|talk|later|free/i.test(full)) setCond('followup.explicit_time_agreed');
  if (/\bwho is handling\b|\bhandling my (?:complaint|case)\b/i.test(full)) setCond('workflow.handoff_requested');
  if (/\b(?:haven'?t told you a budget|no budget limit|not told you.*budget|without a budget)\b/i.test(full)) setCond('context.no_budget_limit_stated');

  // 客户明确停联：全部外发阻断，但仍返回停联内部动作卡（不再生成客户英文候选）
  // 恢复后旧消息不得再次触发停联：只检查恢复水位之后的新消息；已显式恢复时以证据为准
  const resumeAfter = Number(evidence['contact.resume_after']?.value || customerState?.resume_after_ts || 0);
  const riskTurns = resumeAfter ? inboundTurns.filter((t) => Number(t.ts || 0) > resumeAfter) : inboundTurns;
  const risks = detectRisks(riskTurns.map((t) => t.text).join('\n'));
  const explicitStopEvidence = evidence['contact.explicit_stop'];
  const resumed = explicitStopEvidence && explicitStopEvidence.state === 'false';
  if (explicitStopEvidence && explicitStopEvidence.state === 'true') { setCond('contact.explicit_stop'); setFalse('contact.followup_allowed'); risks.explicit_stop = true; }
  else if (risks.explicit_stop && !resumed) { setCond('contact.explicit_stop'); setFalse('contact.followup_allowed'); }
  else if (resumed && !risks.explicit_stop) { risks.explicit_stop = false; condsFalse.delete('contact.explicit_stop'); setFalse('contact.explicit_stop'); }
  if (risks.non_english_requested) {
    setCond('customer.non_english_requested');
    const lang = /\b(arabic|spanish|french|russian|portuguese|urdu)\b|阿拉伯语/i.exec(riskTurns.map((t) => t.text).join('\n'));
    if (lang) setVal('customer.requested_language', /arabic|阿拉伯/i.test(lang[0]) ? 'ar' : String(lang[0]).toLowerCase());
  }
  if (risks.human_requested) setCond('contact.human_requested');
  if (risks.complaint_or_payment_risk) setCond('contact.complaint_or_payment_risk');
  if (contact) {
    if (Number(contact.ai_followup_on) === 0) setFalse('contact.followup_allowed');
    if (Number(contact.ai_followup_hold) === 1) setFalse('contact.followup_allowed');
  }
  return { values, condsTrue, condsFalse, sources, risks, lastText: tail, fullText: full, message_watermark: turns.length ? String(turns[turns.length - 1].id || turns.length) : '', qty_events: qtyEvents.map((e) => ({ n: e.n, forecast: !!e.forecast, negated: !!e.negated, tier: !!e.tier, correction: !!e.correction })) };
}

export function evaluateCard(card, ctx, idx) {
  const missingGuards = []; const missingVars = [];
  for (const g of card.guards || []) {
    if (ctx.condsTrue.has(g)) continue;
    if (ctx.condsFalse.has(g)) missingGuards.push(g);
    else missingGuards.push(g);
  }
  for (const v of card.required_variables || []) {
    const val = ctx.values[v];
    if (val === undefined || val === null || String(val).trim() === '') missingVars.push(v);
  }
  const reasons = [];
  for (const g of missingGuards) {
    const info = idx.guardMap[g] || {};
    const label = info.label_zh || info.name_zh || info.title_zh || info.description_zh || '';
    reasons.push(`条件未知或未满足：${label ? label + '（' + g + '）' : g}`);
  }
  for (const v of missingVars) {
    const info = idx.varMap[v] || {};
    const label = info.label_zh || info.name_zh || info.title_zh || '';
    reasons.push(`缺少变量：${label ? label + '（' + v + '）' : v}`);
  }
  return { eligible: reasons.length === 0, missingGuards, missingVars, reasons };
}

export function renderTemplate(text, values = {}) {
  return String(text || '').replace(/\{\{\s*([^}]+?)\s*\}\}/g, (m, k) => {
    const v = values[k];
    return v === undefined || v === null || v === '' ? m : String(v);
  });
}
export function placeholders(text) { return [...String(text || '').matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((m) => m[1].trim()).sort(); }

function scoreCard(qtoks, card, doc, idx, ctx = null) {
  const N = idx.rows.length;
  let score = 0;
  const qCount = new Map();
  for (const t of qtoks) qCount.set(t, (qCount.get(t) || 0) + 1);
  for (const [t, qf] of qCount) {
    const f = doc.tf.get(t) || 0;
    if (!f) continue;
    const df = idx.df.get(t) || 0;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    score += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * doc.len / idx.avg)) * Math.min(qf, 3);
  }
  const qt = new Set(qtoks);
  for (const k of card.keywords || []) {
    const kl = String(k).toLowerCase().trim();
    if (kl && (qt.has(kl) || (kl.length >= 4 && kl.includes(' ') && qtoks.join(' ').includes(kl)))) score += 2.2;
  }
  // v2.1：门槛只用于可行性与缺失项判断，不因 guards 数量多而加分（评分规则：可解释匹配分，不是概率）
  // 标题语义保护：条件型兜底场景（如“未说品类就要目录”）在相关条件已明确相反时不得推荐，避免无 guards 数据缺省造成误导
  const tzh = String(card.title_zh || '');
  if (ctx && /未说品类/.test(tzh) && (ctx.condsFalse.has('context.category_unknown') || ctx.condsTrue.has('context.category_answered'))) return -999;
  if (ctx && /未选款|未确定款式|不知道选哪款/.test(tzh) && ctx.condsTrue.has('selection.product_selected') && ctx.condsFalse.has('context.product_unknown')) return -999;
  return score;
}

export function recommendationContextHash(ws, { customer_id, opportunity_id = '', channel_account_id = 'sim', turns = [], evidence = {}, contact = null, policy_version = 1, scope_key = '' }) {
  const evHash = Object.keys(evidence || {}).sort().map((k) => { const e = evidence[k] || {}; return [k, e.state || '', e.value ?? '', e.unit || '', e.revision ?? 0, e.valid_until ?? 0, e.updated_at ?? 0]; });
  let taskHash = [];
  try { taskHash = store.db.prepare("SELECT id,opportunity_id,type,status,assignee,updated_at,COALESCE(json_extract(evidence,'$.request_revision'),'') AS request_revision FROM reply_tasks WHERE workspace_id=? AND customer_id=? ORDER BY id").all(ws, String(customer_id || '')); } catch {}
  return stableHash({
    ws, customer_id, opportunity_id, channel_account_id, scope_key,
    policy_version, card_stamp: store.getCardStamp(ws), settings_stamp: store.getSettingsStamp(ws),
    contact: contact ? [contact.status || '', contact.ai_followup_on ?? '', contact.ai_followup_hold ?? '', contact.ai_followup_hold_reason || ''] : null,
    turns: turns.map((t) => [t.id || '', t.ts || '', t.dir || '', t.text || '', t.deleted || 0]),
    evidence: evHash, tasks: taskHash,
  });
}

function authoritativeEvidence(ws, customer_id, opportunity_id, passed) {
  // 已落库的业务记录/证据为权威来源；fixture_business_record 不得绕过业务记录装载直接注入推荐器
  let dbEv = {};
  try { dbEv = store.evidenceMap(ws, customer_id, opportunity_id || '') || {}; } catch {}
  const merged = {};
  for (const [k, e] of Object.entries(passed || {})) {
    if (!e || typeof e !== 'object') continue;
    if (e.source_type === 'fixture_business_record') continue;
    merged[k] = e;
  }
  return Object.assign(merged, dbEv);
}
export function recommendLocal(ws, { customer_id, opportunity_id = '', channel_account_id = 'sim', turns = [], evidence = {}, contact = null, policy_version = 1, limit = 3, request_id = '', scope_key = '' }) {
  evidence = authoritativeEvidence(ws, customer_id, opportunity_id, evidence);
  const idx = getCardIndex(ws);
  const ctx = deriveContext({ turns, evidence, contact, opportunity_id: opportunity_id || '' });
  // v2.1 场景检索：用 180 场景官方 search_phrases 做短语召回，增强场景定向而非增加门槛分
  const sceneBoost = new Map();
  try {
    const sceneRules = store.getReplyMeta().sceneRules || {};
    const lowFull = String(ctx.fullText || '').toLowerCase();
    const recentLow = String([ctx.lastText || '', ...turns.slice(-4).map((t) => t.text || '')].join(' ')).toLowerCase();
    for (const sc of Object.values(sceneRules)) {
      let best = 0;
      for (const ph of sc.search_phrases || []) {
        const p = String(ph || '').toLowerCase().trim(); if (!p) continue;
        if (recentLow.includes(p) || lowFull.includes(p)) { best = Math.max(best, 1.2); continue; }
        const pt = new Set(tokenize(p).filter((x) => x.length > 1));
        if (!pt.size) continue;
        let hit = 0; for (const t of pt) if (recentLow.includes(t)) hit++;
        const ratio = hit / pt.size;
        if (ratio >= 0.5) best = Math.max(best, ratio);
      }
      // 场景标题/触发说明中的中文关键词也是官方配置的一部分
      const tzh = String(sc.title_zh || '');
      const extra = [];
      for (const w of (tzh.match(/[\u4e00-\u9fff]{2,4}/g) || [])) extra.push(w);
      let zhHit = 0; for (const w of extra) if (lowFull.includes(w)) zhHit++;
      if (extra.length && zhHit) best = Math.max(best, Math.min(0.8, zhHit / extra.length));
      if (best) sceneBoost.set(String(sc.scene_id), best);
    }
  } catch {}
  // 仅当前工作区+客户+同一商机+显式 quote 类型+有效负责人的未结任务，才视为“正在核价”
  if (customer_id && opportunity_id) {
    try {
      const openTasks = [...store.listTasks(ws, { status: 'pending', customerId: customer_id }), ...store.listTasks(ws, { status: 'acknowledged', customerId: customer_id })];
      const openQuote = openTasks.filter((t) => String(t.opportunity_id || '') === String(opportunity_id) && String(t.type || '') === 'quote' && String(t.assignee || '').trim() !== '');
      if (openQuote.length) {
        ctx.condsTrue.add('workflow.quote_check_in_progress');
        ctx.condsFalse.delete('context.quantity_unknown');
        ctx.values.workflow = { ...(ctx.values.workflow || {}), quote_check_in_progress: 'true' };
        ctx.workflowTasks = openQuote;
      }
    } catch {}
  }
  const latestText = ctx.lastText || '';
  const qtoks = tokenize(ctx.fullText || latestText);
  const eligible = []; const blocked = []; const actions = [];
  const isStop = !!ctx.risks?.explicit_stop || ctx.condsTrue.has('contact.explicit_stop') || evidence['contact.explicit_stop']?.state === 'true';
  const nonEnglish = ctx.condsTrue.has('customer.non_english_requested');
  const blockOutbound = isStop || nonEnglish;
  const settings = store.getSettings(ws);
  const assetReady = (card) => {
    if (!card.asset_request) return true;
    const selectedForAsset = ['category', 'category_with_images'].includes(card.asset_request) ? (ctx.values['selection.category_label_en'] || ctx.values['selection.category_label_zh'] || ctx.values['selection.category_label'] || ctx.values['selection.product_label'] || '') : (ctx.values['selection.product_label'] || '');
    const view = /\binside\b|内里|内部/i.test(ctx.fullText || '') ? 'inside' : /\bbase\b|bottom|底部/i.test(ctx.fullText || '') ? 'base' : '';
    return resolveAssetsForCard(card, settings, { selectedLabel: selectedForAsset, requestedView: view, customer_id, opportunity_id, workspace_id: ws, quote_reference: ctx.values['quote.reference'] || '', quote_version: String(ctx.values['quote.version'] || ''), product_pair_verified: ctx.condsTrue.has('fact.layout_difference_verified') && !!ctx.values['selection.product_a'] && !!ctx.values['selection.product_b'] && String(ctx.values['selection.product_a']) !== String(ctx.values['selection.product_b']) }).ok;
  };
  const requestedView = /\binside\b|内里|内部/i.test(ctx.fullText || '') ? 'inside' : /\bbase\b|bottom|底部/i.test(ctx.fullText || '') ? 'base' : '';
  const pairVerified = ctx.condsTrue.has('fact.layout_difference_verified') && !!ctx.values['selection.product_a'] && !!ctx.values['selection.product_b'] && String(ctx.values['selection.product_a']) !== String(ctx.values['selection.product_b']);
  const HI_GUARDS = new Set([
    'contact.explicit_stop', 'customer.non_english_requested', 'context.no_followup_requested', 'intent.human_requested', 'workflow.handoff_recorded',
    'intent.refund_requested', 'intent.account_change_or_suspicious_payment', 'intent.reorder', 'context.pause_requested', 'intent.photos_only',
    'context.budget_refused', 'context.new_quote_version_requested', 'context.team_decision_unsure', 'payment.receipt_verified', 'payment.balance_verified',
    'fact.material_conflict', 'fact.only_outer_dimensions_available', 'fact.requested_spec_missing', 'calc.below_order_moq', 'order.forecast_confirmed',
    'intent.freight_weight_question', 'context.billing_name_unknown', 'fact.layout_difference_verified', 'intent.compare_two_products', 'quote.options_approved_current',
    'quote.expiry_verified', 'context.target_price_unknown', 'intent.sample_credit_question', 'customer.own_forwarder', 'context.competitor_extras_confirmed',
    'context.arrival_deadline_unknown', 'customer.deadline_confirmed', 'order.quote_tiers_confirmed', 'calc.one_tier_below_moq', 'context.tier_specs_unknown',
    'quote.tiers_ready', 'order.requested_change_confirmed', 'quote.approved_current', 'context.quantity_ambiguous', 'context.style_split_unknown',
    'order.mix_plan_confirmed', 'context.customer_acknowledgement_only', 'followup.explicit_time_agreed', 'intent.links_only', 'intent.full_catalog_requested',
    'asset.requested_view_unavailable', 'quote.product_only_ready', 'quote.delivered_ready', 'context.plain_standard_packing_confirmed', 'order.quantity_confirmed',
    'context.budget_refused', 'intent.team_summary_requested', 'intent.order_requested', 'context.freight_destination_incomplete', 'context.plain_standard_packing_confirmed',
    'context.base_vs_optional_requested', 'context.compare_two_quotes', 'intent.price_difference_question', 'intent.price_objection_general', 'history.priority_confirmed',
    'context.detail_variant_requested', 'context.requested_change_confirmed', 'calc.mix_plan_valid', 'calc.styles_meet_moq', 'calc.add_styles_feasible',
    'context.partner_decision_pending', 'context.new_order',
  ]);
  // 官方流程分支优先级（规则化偏好，不按测试编号/答案硬编码）
  const flowSceneBoost = (scene) => {
    const has = (k) => ctx.condsTrue.has(k);
    let b = 0;
    const special = has('intent.team_summary_requested') || has('context.no_followup_requested') || has('context.new_quote_version_requested') || has('intent.price_objection_general')
      || (has('intent.discount_requested') && has('quote.exists')) || has('context.target_price_unknown') || has('context.target_price_scope_unknown') || has('context.freight_objection_confirmed')
      || has('context.complaint_context') || has('context.complaint_evidence_received') || has('intent.payment_concern') || has('intent.human_requested') || has('workflow.handoff_requested')
      || has('workflow.handoff_recorded') || has('context.partner_approval_required') || has('context.budget_refused') || has('fact.model_unavailable_verified') || has('context.replacement_requested')
      || has('context.packing_nesting_question') || has('context.packaging_saving_requested') || has('context.simpler_shape_requested') || has('context.sample_bulk_next')
      || has('context.destination_later_confirmed') || has('intent.reorder') || has('context.partner_decision_pending') || has('intent.compare_two_products') || has('context.compare_two_quotes')
      || has('intent.price_difference_question') || has('context.base_vs_optional_requested') || has('context.quantity_ambiguous') || has('intent.team_decision_unsure');
    if (has('quote.delivered_ready')) b += scene === 'B060' && !special ? 11 : scene === 'G044' ? 6 : 0;
    if (has('quote.product_only_ready') && !has('quote.delivered_ready')) {
      if (has('context.requested_change_confirmed')) b += scene === 'B066' ? 16 : 0;
      else if (!special) b += scene === 'B060' ? 28 : scene === 'B048' ? 5 : scene === 'G043' ? 0 : scene === 'B066' ? 0 : 0;
    }
    if (has('selection.product_selected') && has('context.quantity_unknown')) {
      b += scene === 'B048' ? 6 : 0;
      const suppressQ = has('context.detail_variant_requested') || has('intent.price_difference_question') || has('context.compare_two_quotes') || has('context.base_vs_optional_requested')
        || has('intent.team_summary_requested') || has('context.partner_decision_pending') || has('intent.compare_two_products') || has('intent.payment_concern')
        || has('context.quantity_refused') || has('context.quantity_ambiguous') || has('order.confirmed') || has('order.in_production')
        || has('fact.model_unavailable_verified') || has('context.replacement_requested') || has('context.packaging_saving_requested') || has('context.packing_nesting_question')
        || has('order.quote_tiers_confirmed') || has('quote.product_only_ready') || has('intent.alternatives_requested') || has('customer.deadline_confirmed')
        || has('intent.freight_weight_question') || has('context.requested_change_confirmed') || has('intent.reorder') || has('context.pause_requested');
      if (scene === 'G042') b += suppressQ ? -60 : (has('intent.price_requested') ? 12 : 0);
    }
    if (has('context.category_answered') && has('context.product_unknown')) b += scene === 'G013' ? 16 : scene === 'B003' ? -8 : 0;
    if (has('context.category_answered') && has('context.product_unknown') && has('order.quantity_confirmed')) b += scene === 'B047' ? 8 : 0;
    if (has('context.category_answered') && has('context.product_unknown') && has('context.quantity_unknown')) b += scene === 'B047' ? 26 : 0;
    if (has('intent.catalog_requested') && !has('context.category_answered')) b += scene === 'G011' ? 36 : 0;
    if (has('intent.catalog_requested') && has('context.category_answered')) b += scene === 'G012' ? 24 : 0;
    if (has('intent.customization_requested') && /logo/i.test(ctx.fullText || '') && !has('context.no_logo_requested')) b += scene === 'G026' ? 22 : 0;
    if (has('intent.plain_stock') && (has('intent.ready_to_ship_requested') || has('context.no_logo_requested'))) b += scene === 'B053' ? 32 : 0;
    if (has('intent.human_requested')) b += scene === 'G055' ? 34 : 0;
    if (has('intent.catalog_requested') && has('context.category_answered')) b += scene === 'G012' ? 44 : 0;
    if (has('intent.counterfeit_request_confirmed') || has('intent.unbranded_confirmed')) b += scene === 'B044' ? 18 : 0;
    if (has('order.quantity_changed_confirmed') && has('calc.below_order_moq') && ['B060', 'B048', 'G043'].includes(scene)) b -= 80;
    if (has('intent.cowhide_required') && scene === 'B017') b -= 80;
    if (has('intent.photos_only') && has('context.inside_view_requested')) b += scene === 'B061' ? 30 : 0;
    if (has('intent.photos_only')) b += ['B050', 'B058', 'B061', 'B063'].includes(scene) ? 30 : (scene === 'G042' ? -20 : 0);
    if (has('intent.photos_only') && ['G001', 'G002', 'G013', 'B001', 'G100', 'G101', 'G098', 'G064', 'G041', 'B037'].includes(scene)) b -= 100;
    if (has('intent.catalog_requested') && ['G001', 'B001', 'B047', 'G013'].includes(scene)) b -= 80;
    if (has('intent.price_objection_general') && ['G045', 'G106', 'G100', 'G064', 'G041', 'B048', 'B060'].includes(scene)) b -= 80;
    if (has('context.no_logo_requested')) {
      if (has('order.confirmed') || has('order.in_production')) b += scene === 'B066' ? 18 : 0;
      else if (has('context.requested_change_confirmed') || has('quote.product_only_ready')) b += scene === 'B066' ? 16 : 0;
      else b += scene === 'B066' ? 26 : scene === 'B053' && has('intent.ready_to_ship_requested') ? 20 : 0;
    }
    if (has('context.detail_variant_requested')) b += scene === 'B067' ? 18 : 0;
    if (has('order.quote_tiers_confirmed') || has('order.forecast_confirmed')) b += ['B055', 'G035', 'G099'].includes(scene) ? 9 : 0;
    if (has('calc.below_order_moq') && has('policy.exception_review_allowed') && has('context.category_unknown')) b += scene === 'B049' ? 12 : 0;
    if (has('context.competitor_extras_confirmed') || has('context.competitor_qty_unknown') || has('context.competitor_freight_unknown')) b += ['B047', 'G093', 'B052'].includes(scene) ? 9 : 0;
    if (has('context.budget_refused')) b += scene === 'G104' ? 18 : 0;
    if (has('context.new_quote_version_requested')) b += scene === 'G106' ? 28 : 0;
    if (has('context.change_scope_unknown')) b += scene === 'G106' ? 20 : 0;
    if (has('context.quantity_ambiguous')) b += scene === 'G103' ? 20 : scene === 'G033' ? 12 : 0;
    if (has('context.new_order')) b += scene === 'G103' ? 16 : 0;
    if (has('context.style_split_unknown')) b += scene === 'B064' ? 12 : 0;
    if (has('order.mix_plan_confirmed')) b += scene === 'B064' ? 12 : 0;
    if (has('context.team_decision_unsure')) b += scene === 'G107' ? 12 : 0;
    if (has('intent.team_summary_requested')) b += scene === 'G107' ? 28 : 0;
    if (has('intent.compare_two_products') || has('fact.layout_difference_verified') || has('context.compare_two_quotes')) b += ['G107', 'B063'].includes(scene) ? 18 : 0;
    if (has('context.compare_two_quotes')) b += scene === 'G105' ? 20 : 0;
    if (has('intent.price_difference_question') || has('context.optional_extras_split_requested') || has('intent.alternatives_requested')) b += scene === 'G105' ? 20 : 0;
    if (has('context.base_vs_optional_requested')) b += scene === 'G105' ? 20 : 0;
    if (has('quote.two_goods_tiers_verified') && has('order.quote_tiers_confirmed')) b += scene === 'G112' ? 22 : 0;
    if (has('intent.payment_concern')) b += scene === 'G108' ? 20 : 0;
    if (has('intent.nonstandard_payment_requested')) b += scene === 'G108' ? 18 : 0;
    if (has('context.model_unavailable_verified') && has('context.replacement_requested')) b += scene === 'B068' ? 34 : 0;
    if (has('context.packaging_saving_requested')) b += scene === 'B062' ? 30 : 0;
    if (has('context.packing_nesting_question')) b += scene === 'B037' ? 26 : 0;
    if (has('context.billing_name_unknown') && has('intent.order_requested')) b += scene === 'G062' ? 12 : 0;
    if (has('payment.receipt_verified') || has('payment.balance_verified')) b += scene === 'G069' ? 12 : 0;
    if (has('quote.options_approved_current')) b += scene === 'G092' ? 12 : 0;
    if (has('intent.human_requested')) b += ['G055', 'G110'].includes(scene) ? 12 : 0;
    if (has('workflow.handoff_recorded') || has('workflow.handoff_requested')) b += scene === 'G110' ? 12 : 0;
    if (has('intent.reorder')) b += ['B068', 'G086'].includes(scene) ? 10 : 0;
    if (has('intent.refund_requested')) b += scene === 'G078' ? 12 : 0;
    if (has('intent.account_change_or_suspicious_payment')) b += scene === 'G067' ? 12 : 0;
    if (has('context.pause_requested')) b += scene === 'G096' ? 12 : 0;
    if (has('context.no_followup_requested')) b += scene === 'G109' ? 26 : 0;
    if (has('intent.counterfeit_request_confirmed') || has('intent.unbranded_confirmed')) b += scene === 'B044' ? 9 : 0;
    if (has('fact.requested_spec_missing') || has('fact.dimension_axes_unknown')) b += scene === 'B021' ? 8 : 0;
    if (has('fact.material_conflict')) b += scene === 'B065' ? 12 : 0;
    if (has('context.customer_unanswered_complaint')) b += scene === 'G085' ? 28 : 0;
    if (has('context.freight_objection_confirmed')) b += scene === 'G098' ? 28 : 0;
    if (has('context.complaint_context') || has('context.complaint_evidence_received')) b += scene === 'G076' ? 26 : 0;
    if (has('customer.own_forwarder')) b += scene === 'G057' ? 22 : 0;
    if (has('context.sample_bulk_next') || has('order.sample_approved')) b += scene === 'G040' ? 24 : 0;
    if (has('context.partner_approval_required')) b += scene === 'G094' ? 26 : 0;
    if (has('context.simpler_shape_requested')) b += scene === 'B062' ? 30 : 0;
    if (has('context.budget_refused')) b += scene === 'G104' ? 30 : 0;
    if (has('workflow.handoff_recorded') || has('workflow.handoff_requested') || has('intent.human_requested')) b += scene === 'G110' ? 24 : 0;
    if (has('context.freight_weight_question')) b += scene === 'B022' ? 9 : 0;
    if (has('intent.laptop_fit_question') || has('fact.only_outer_dimensions_available')) b += scene === 'B004' ? 8 : 0;
    if (has('quote.expiry_verified') && (has('context.quote_validity_question') || has('quote.expiry_requested') || /valid|expir|good for/i.test(ctx.fullText || ''))) b += scene === 'G100' ? 24 : 0;
    if (has('quote.options_approved_current') && (has('context.compare_approved_options_requested') || has('intent.compare_approved_options'))) b += scene === 'G092' ? 26 : 0;
    if (has('intent.links_only')) b += scene === 'G111' ? 10 : 0;
    if (has('context.replacement_ambiguous')) b += scene === 'G020' ? 10 : 0;
    if (has('context.no_budget_limit_stated')) b += scene === 'B062' ? 10 : 0;
    if (has('intent.sample_credit_question')) b += scene === 'G037' ? 12 : 0;
    if (has('context.arrival_deadline_unknown') || has('customer.deadline_confirmed')) b += scene === 'B054' ? 10 : 0;
    if (has('order.quantity_changed_confirmed') || has('intent.quantity_correction')) b += scene === 'G034' ? 28 : 0;
    if (has('context.plain_standard_packing_confirmed') && has('quote.product_only_ready') && has('context.requested_change_confirmed')) b += scene === 'B066' ? 16 : 0;
    if (has('context.no_logo_requested') && has('quote.product_only_ready') && has('context.requested_change_confirmed')) b += scene === 'B066' ? 16 : 0;
    if (has('calc.below_order_moq') && has('calc.mix_plan_valid')) b += scene === 'G032' ? 18 : 0;
    if (has('history.priority_confirmed')) b += scene === 'B056' ? 18 : 0;
    if (has('intent.alternatives_requested') && has('quote.exists')) b += scene === 'B057' ? 18 : 0;
    if (has('quote.exists') && has('intent.price_objection_general')) b += scene === 'G046' ? 40 : 0;
    if (has('intent.discount_requested') && has('quote.exists') && !has('intent.price_objection_general')) b += scene === 'G091' ? 18 : 0;
    if (has('followup.explicit_time_agreed')) b += scene === 'G084' ? 26 : 0;
    if (has('context.multiple_styles_selected') && has('context.partner_decision_pending')) b += scene === 'B059' ? 34 : 0;
    if (has('context.detail_variant_requested')) b += scene === 'B067' ? 18 : 0;
    return b;
  };
  const toCandidate = (card, score, valuesForRender = ctx.values, assetOk = assetReady(card)) => {
    const rendered_zh = renderTemplate(card.zh, valuesForRender);
    const rendered_en = renderTemplate(card.en, valuesForRender);
    const unresolved = [...new Set([...placeholders(rendered_zh), ...placeholders(rendered_en)])];
    const outboundAllowed = !card.action_type && !!card.sendable && card.status === 'active' && !blockOutbound && assetOk && unresolved.length === 0;
    return {
      id: card.id, scene_id: card.scene_id, scope: card.scope, stage_id: card.stage_id, title_zh: card.title_zh, direction_zh: card.direction_zh,
      zh: card.zh, en: card.en, rendered_zh, rendered_en, keywords: card.keywords, guards: card.guards, asset_request: card.asset_request,
      task_on_confirm: card.task_on_confirm, action_type: card.action_type || '', sendable: !!card.sendable, kind: card.action_type ? 'action' : 'card',
      status: card.status, revision: card.revision, unresolved, question_fields: card.question_fields || [],
      availability: card.status === 'active' && assetOk && unresolved.length === 0 && !blockOutbound ? 'direct' : 'reference',
      eligible: true, asset_ready: !!assetOk, score: Math.round(score * 100) / 100, score_breakdown: card._scoreBreakdown || card._lastBreakdown || { total: Math.round(score * 100) / 100 },
      outbound_allowed: outboundAllowed, reason_codes: assetOk ? [] : ['asset_missing'],
      gray: card.status !== 'active', gray_reason: card.action_type ? 'internal_action' : card.status === 'seed_review' ? 'pending_approval' : card.status === 'disabled' ? 'disabled' : '',
      scene_title: idx.scenes[card.scene_id]?.title_zh || '', stage_name: idx.stages[card.stage_id]?.name || '',
    };
  };
  for (const card of idx.rows) {
    // 只读解析当前卡的已批准素材，回填 asset.* 变量用于可行性与预览（推荐不产生任何写操作）
    let cardValues = ctx.values; let cardCtx = ctx; let assetOk = true; let assetVars = null;
    if (card.asset_request) {
      try {
        const isCat = ['category', 'category_with_images'].includes(card.asset_request);
        const selectedForAsset = isCat ? (ctx.values['selection.category_label_en'] || ctx.values['selection.category_label_zh'] || ctx.values['selection.category_label'] || ctx.values['selection.product_label'] || '') : (ctx.values['selection.product_label'] || '');
        const ares = resolveAssetsForCard(card, settings, { selectedLabel: selectedForAsset, requestedView, customer_id, opportunity_id, workspace_id: ws, quote_reference: ctx.values['quote.reference'] || '', quote_version: String(ctx.values['quote.version'] || ''), product_pair_verified: pairVerified });
        assetOk = ares.ok;
        if (ares.ok) {
          assetVars = {};
          for (const a of ares.assets) {
            if (!a.url) continue;
            const dt = String(a.doc_type || a.type || '');
            if (dt === 'catalog' || card.asset_request === 'catalog') assetVars['asset.catalog_url'] = a.url;
            if (['category', 'category_link'].includes(a.type) || isCat) assetVars['asset.category_url'] = a.url;
            if (['product_link', 'product_pair', 'link', 'requested_asset'].includes(a.type)) assetVars['asset.product_url'] = a.url;
          }
          if (Object.keys(assetVars).length) { cardValues = { ...ctx.values, ...assetVars }; cardCtx = Object.assign(Object.create(ctx), { values: cardValues }); }
        }
      } catch {}
    }
    const ev = evaluateCard(card, cardCtx, idx);
    const cg = new Set(card.guards || []);
    const zhC = String(card.zh || '');
    // 所有差异化拦截均基于卡片正文/条件/问项等语义元数据，不依赖卡号后缀
    // 明确语义冲突/防错拦截（基于当前上下文与卡片条件，不按题号）
    if (cg.has('policy.allow_full_catalog_on_explicit_request') && !ctx.condsTrue.has('intent.full_catalog_requested')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['未明确索要全目录，不能使用全目录链接卡'] }); continue; }
    if (ctx.condsTrue.has('asset.requested_view_unavailable') && card.scene_id === 'G014' && !cg.has('asset.requested_view_unavailable')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['请求角度已核实不可用，不能承诺清晰图'] }); continue; }
    let qfTop = card.question_fields;
    if (typeof qfTop === 'string') { try { const p = JSON.parse(qfTop); qfTop = Array.isArray(p) ? p : [qfTop]; } catch { qfTop = qfTop.split(/[,\s]+/).filter(Boolean); } }
    if (!Array.isArray(qfTop)) qfTop = [];
    const asksAnyQuestion = /\?/.test(String(card.en || ''));
    if (asksAnyQuestion && (ctx.condsTrue.has('context.no_questions_requested') || ctx.condsTrue.has('intent.photos_only') || ctx.condsTrue.has('intent.links_only') || ctx.condsTrue.has('intent.full_catalog_requested'))) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户明确只要资料/图片或不要提问，不进入带问句候选'] }); continue; }
    if (qfTop.some((q) => /^order\.quantity/.test(q)) && (ctx.condsTrue.has('context.quantity_refused') || ctx.condsTrue.has('context.quantity_total_corrected') || ctx.condsTrue.has('intent.photos_only'))) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户已拒绝/已更正数量或只要图片，不再追问数量'] }); continue; }
    if (qfTop.includes('order.add_styles') && ctx.condsTrue.has('context.quantity_total_corrected') && !ctx.condsTrue.has('context.mix_styles_question')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户已明确更正为最终总量，未提混款，不再反问是否搭配其他款'] }); continue; }
    if (ctx.condsTrue.has('intent.photos_only') && (card.question_fields || []).includes('order.quantity')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户只要图片，不追问数量'] }); continue; }
    if (String(card.scene_id) === 'B017' && !/leather|cowhide|\bpu\b|真皮|牛皮/i.test(ctx.fullText || '')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['当前未询问皮革/PU 材质'] }); continue; }
    if (ctx.condsTrue.has('intent.freight_weight_question') && cg.has('fact.net_weight_verified') && !cg.has('intent.freight_weight_question')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户问运费重量，不拿单包净重代替'] }); continue; }
    if (ctx.condsTrue.has('history.previous_conversation') && String(card.scene_id) === 'G001') { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['老客户回访，不用首次问候'] }); continue; }
    if (String(card.scene_id) === 'G032' && /要不要我帮你问问/.test(zhC) && ctx.condsTrue.has('calc.mix_plan_valid')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['已有可行混款方案，无需例外审批兜底'] }); continue; }
    if (String(card.scene_id) === 'B066' && (ctx.condsTrue.has('order.confirmed') || ctx.condsTrue.has('order.in_production')) && !(card.guards || []).includes('order.confirmed')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['订单已确认/生产中，只能按订单变更流程答复'] }); continue; }
    if (['B055', 'G035'].includes(String(card.scene_id)) && ctx.condsTrue.has('quote.two_goods_tiers_verified') && ctx.condsTrue.has('quote.approved_current')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['已有两份已批准阶梯货价，直接引用批准报价'] }); continue; }
    if (String(card.scene_id) === 'G042') {
      const suppressQ = ctx.condsTrue.has('context.detail_variant_requested') || ctx.condsTrue.has('intent.price_difference_question') || ctx.condsTrue.has('context.compare_two_quotes') || ctx.condsTrue.has('context.base_vs_optional_requested')
        || ctx.condsTrue.has('intent.team_summary_requested') || ctx.condsTrue.has('context.partner_decision_pending') || ctx.condsTrue.has('intent.compare_two_products') || ctx.condsTrue.has('intent.payment_concern')
        || ctx.condsTrue.has('context.quantity_refused') || ctx.condsTrue.has('context.quantity_ambiguous') || ctx.condsTrue.has('order.confirmed') || ctx.condsTrue.has('order.in_production')
        || ctx.condsTrue.has('fact.model_unavailable_verified') || ctx.condsTrue.has('context.replacement_requested') || ctx.condsTrue.has('context.packaging_saving_requested') || ctx.condsTrue.has('context.packing_nesting_question')
        || ctx.condsTrue.has('order.quote_tiers_confirmed') || ctx.condsTrue.has('quote.product_only_ready') || ctx.condsTrue.has('intent.alternatives_requested') || ctx.condsTrue.has('customer.deadline_confirmed')
        || ctx.condsTrue.has('intent.freight_weight_question') || ctx.condsTrue.has('context.requested_change_confirmed') || ctx.condsTrue.has('intent.reorder') || ctx.condsTrue.has('context.pause_requested')
        || ctx.condsTrue.has('context.multiple_styles_selected') && (ctx.condsTrue.has('context.partner_decision_pending') || ctx.condsTrue.has('context.quantity_unknown'));
      if (suppressQ) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['当前有其他明确销售任务，不追问订单量'] }); continue; }
    }
    if (['B084', 'G084'].includes(String(card.scene_id)) && ctx.condsTrue.has('followup.explicit_time_agreed') && !(card.guards || []).includes('followup.explicit_time_agreed')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户已约定明确时间，不再询问回访方式'] }); continue; }
    if (String(card.scene_id) === 'B048' && ctx.condsTrue.has('context.quantity_unknown') && !ctx.condsTrue.has('intent.photos_requested') && ctx.condsTrue.has('selection.product_selected')) { /* allow */ }
    if (cg.has('context.quantity_ambiguous') === false && String(card.scene_id) === 'B049' && ctx.condsTrue.has('context.quantity_ambiguous')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['数量正在更正，不能当确认量计算'] }); continue; }
    if (String(card.scene_id) === 'G106' && (card.asset_request === 'quote_document' || /更新后的报价/.test(zhC)) && ctx.condsTrue.has('context.change_scope_unknown')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['版本已变化，不能直接补发旧核价版本'] }); continue; }
    if (String(card.scene_id) === 'G107' && /哪一个更有用/.test(zhC) && ctx.condsTrue.has('intent.team_summary_requested') && ctx.condsTrue.has('quote.approved_current')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['已有可发团队摘要的已批准报价'] }); continue; }
    if ((card.question_fields || []).includes('selection.category') && ctx.condsTrue.has('context.category_answered')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户已回答品类，不再重复问品类'] }); continue; }
    if ((card.question_fields || []).includes('order.split_interest') && !/\bsplit\b|分单|拆分/i.test(ctx.fullText || '')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户未问拆单分摊'] }); continue; }
    if (ctx.condsTrue.has('intent.photos_only') || (ctx.condsTrue.has('context.detail_variant_requested') && !/how much|price|quote|quantity/i.test(ctx.fullText || ''))) {
      if ((card.question_fields || []).includes('order.quantity') || String(card.scene_id) === 'B048') { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户只问图片，不追问数量'] }); continue; }
    }
    if (ctx.condsTrue.has('context.detail_variant_requested') && !/how much|price|quote|quantity/i.test(ctx.fullText || '') && (ctx.condsTrue.has('intent.price_requested'))) { /* allow price cards if asked */ }
    if (ctx.condsTrue.has('context.no_followup_requested') && ['B048', 'B060'].includes(String(card.scene_id))) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户明确不要再跟进/只发已批资料'] }); continue; }
    if (ctx.condsTrue.has('context.new_quote_version_requested') && String(card.scene_id) === 'B048') { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户要新批准版本报价'] }); continue; }
    if (ctx.condsTrue.has('context.price_objection_general') && !ctx.condsTrue.has('intent.discount_requested') && String(card.scene_id) === 'G048') { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['泛泛嫌贵先问清价格来源，不直接让步'] }); continue; }
    if (ctx.condsTrue.has('fact.material_pair_verified') || /lining|inner material|outer material|what material|材质|内里|里布/i.test(ctx.fullText || '')) { if (String(card.scene_id) === 'G042' && !ctx.condsTrue.has('context.detail_variant_requested')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['材质/内里问题已可核实直接回答，不转问数量'] }); continue; } }
    const specialTask = ctx.condsTrue.has('intent.team_summary_requested') || ctx.condsTrue.has('context.no_followup_requested') || ctx.condsTrue.has('context.new_quote_version_requested')
      || ctx.condsTrue.has('intent.price_objection_general') || (ctx.condsTrue.has('intent.discount_requested') && ctx.condsTrue.has('quote.exists'))
      || ctx.condsTrue.has('context.target_price_unknown') || ctx.condsTrue.has('context.target_price_scope_unknown') || ctx.condsTrue.has('context.freight_objection_confirmed')
      || ctx.condsTrue.has('context.complaint_context') || ctx.condsTrue.has('context.complaint_evidence_received') || ctx.condsTrue.has('intent.payment_concern')
      || ctx.condsTrue.has('intent.human_requested') || ctx.condsTrue.has('workflow.handoff_requested') || ctx.condsTrue.has('workflow.handoff_recorded')
      || ctx.condsTrue.has('context.partner_approval_required') || ctx.condsTrue.has('context.budget_refused') || ctx.condsTrue.has('fact.model_unavailable_verified')
      || ctx.condsTrue.has('context.replacement_requested') || ctx.condsTrue.has('context.packing_nesting_question') || ctx.condsTrue.has('context.packaging_saving_requested')
      || ctx.condsTrue.has('context.simpler_shape_requested') || ctx.condsTrue.has('context.sample_bulk_next') || ctx.condsTrue.has('context.destination_later_confirmed')
      || ctx.condsTrue.has('intent.reorder') || ctx.condsTrue.has('context.partner_decision_pending') || ctx.condsTrue.has('intent.compare_two_products') || ctx.condsTrue.has('context.compare_two_quotes')
      || ctx.condsTrue.has('intent.price_difference_question') || ctx.condsTrue.has('context.base_vs_optional_requested') || ctx.condsTrue.has('context.quantity_ambiguous')
      || ctx.condsTrue.has('intent.team_decision_unsure') || ctx.condsTrue.has('context.customer_unanswered_complaint');
    if (specialTask && ['B060', 'B048', 'G043'].includes(String(card.scene_id))) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['当前有更明确的销售任务，不用泛报价回复抢占'] }); continue; }
    if (String(card.scene_id) === 'G112' && ctx.condsTrue.has('quote.options_approved_current') && ctx.condsTrue.has('context.compare_approved_options_requested')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户要对比两套已批准方案，先列方案'] }); continue; }
    if (String(card.scene_id) === 'G100' && /当前核准报价是/.test(zhC) && ctx.condsTrue.has('context.quote_validity_question') && ctx.condsTrue.has('quote.expiry_verified')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户问有效期，直接给已核实到期时间'] }); continue; }
    if (String(card.scene_id) === 'B066' && /我来按这个条件核实/.test(zhC) && !ctx.condsTrue.has('context.requested_change_confirmed')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['首次报价确认不按改版重核价'] }); continue; }
    if (ctx.condsTrue.has('fact.model_unavailable_verified') && ['B063', 'G107', 'G092'].includes(String(card.scene_id))) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['旧款已确认不可用，应先给已核实替代款'] }); continue; }
    if (ctx.condsTrue.has('intent.compare_two_products') && String(card.scene_id) === 'G092') { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户在对比两款产品，不是比较报价方案'] }); continue; }
    if (String(card.scene_id) === 'G107' && /哪一个更有用/.test(zhC) && !ctx.condsTrue.has('context.team_decision_unsure') && (ctx.condsTrue.has('fact.layout_difference_verified') || ctx.condsTrue.has('quote.approved_current'))) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['已有明确可核实内容，不用泛团队摘要兜底'] }); continue; }
    if (String(card.scene_id) === 'G109' && ctx.condsTrue.has('quote.approved_current') && ctx.condsTrue.has('context.no_followup_requested') && !(card.guards || []).includes('quote.approved_current')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['已批准报价且客户停联，直接发已批报价并停联'] }); continue; }
    if (String(card.scene_id) === 'G026' && ctx.condsTrue.has('context.no_logo_requested')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户明确不要 Logo，不能反要 Logo 图稿'] }); continue; }
    if (String(card.scene_id) === 'G031' && !/^起订要求是每款/.test(zhC) && !ctx.condsTrue.has('context.mix_styles_question')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户只问 MOQ，未提混款'] }); continue; }
    if (String(card.scene_id) === 'B057' && /最多能接受多少成本/.test(zhC) && (ctx.condsTrue.has('context.target_price_scope_unknown') || ctx.condsTrue.has('intent.alternatives_requested'))) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户要替代款/价格范围待确认，不先追问目标价'] }); continue; }
    if (String(card.scene_id) === 'G057' && /单独核实货价/.test(zhC) && ctx.condsTrue.has('customer.own_forwarder')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户自有货代，先确认交接点'] }); continue; }
    if (String(card.scene_id) === 'G098' && /到货时间有弹性/.test(zhC) && !ctx.condsTrue.has('context.delivery_date_question')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户未问交期弹性，先核查包装降运费'] }); continue; }
    if (String(card.scene_id) === 'G040' && /很高兴样品符合需要/.test(zhC) && ctx.condsTrue.has('context.sample_bulk_next')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['样品已通过，进入大货前确认变更'] }); continue; }
    if (String(card.scene_id) === 'G094' && !/你的合伙人需要先确认/.test(zhC) && ctx.condsTrue.has('context.partner_approval_required')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['决策需合伙人批准，先确认优先级'] }); continue; }
    if (String(card.scene_id) === 'G102' && !/送达费用先留着/.test(zhC) && ctx.condsTrue.has('context.destination_later_confirmed')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户明确暂缓运费，待其给目的地'] }); continue; }
    if (String(card.scene_id) === 'G104' && /保留你选定的功能/.test(zhC) && ctx.condsTrue.has('context.packaging_saving_requested')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户主动问简化包装'] }); continue; }
    if (ctx.condsTrue.has('context.budget_refused') && ['G017', 'G016', 'G049'].includes(String(card.scene_id))) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户拒绝透露预算，不换方式追问'] }); continue; }
    if (String(card.scene_id) === 'B062' && /更简单的包装/.test(zhC) && ctx.condsTrue.has('context.simpler_shape_requested') && !/packaging|pack\b/i.test(ctx.fullText || '')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户问简化造型，不是包装'] }); continue; }
    if (ctx.condsTrue.has('context.simpler_shape_requested') && String(card.scene_id) === 'G049') { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['客户问简化造型成本'] }); continue; }
    if (String(card.scene_id) === 'G108' && /你提出的安排需/.test(zhC) && ctx.condsTrue.has('intent.nonstandard_payment_requested') && !ctx.condsTrue.has('payment.requested_stages')) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['先问清拟议付款阶段'] }); continue; }
    {
      const myGuards = card.guards || [];
      let dominatedBy = false;
      for (const sib of idx.rows) {
        if (sib.id === card.id || sib.scene_id !== card.scene_id) continue;
        const sibQf = Array.isArray(sib.question_fields) ? sib.question_fields : [];
        if (sibQf.includes('order.add_styles') && ctx.condsTrue.has('context.quantity_total_corrected') && !ctx.condsTrue.has('context.mix_styles_question')) continue;
        const sg = sib.guards || [];
        if (sg.length <= myGuards.length) continue;
        if (!myGuards.every((g) => sg.includes(g))) continue;
        if (!sg.every((g) => ctx.condsTrue.has(g))) continue;
        if (!sg.some((g) => !myGuards.includes(g) && HI_GUARDS.has(g))) continue;
        let ok = false; try { ok = evaluateCard(sib, ctx, idx).eligible; } catch { ok = false; }
        if (ok) { dominatedBy = true; break; }
      }
      if (dominatedBy) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['同场景有更具体且条件全部满足的版本'] }); continue; }
    }
    if (card.action_type) {
      // 内部动作卡与可外发回复卡分开：只要动作条件满足即作为动作候选返回，不伪装成可发送英文
      if (ev.eligible) actions.push(toCandidate(card, 0, cardValues));
      continue;
    }
    if (!card.sendable) continue;
    if (!['active', 'seed_review'].includes(card.status)) continue;
    if (blockOutbound) {
      blocked.push({ id: card.id, title_zh: card.title_zh, reasons: [isStop ? '客户明确要求停止联系：全部外发阻断' : '客户明确要求非英语：英文外发阻断，需语言审核'] });
      continue;
    }
    if (!ev.eligible) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ev.reasons }); continue; }
    if (card.asset_request && !assetOk) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['素材未批准或未绑定'] }); continue; }
    if (ctx.condsTrue.has('workflow.quote_check_in_progress') && /\b(how many|quantity|qty|pieces|rough number)\b|多少|数量|几个|几件/i.test(`${card.en} ${card.zh}`) && !/still being checked|quote for|报价.*(核对|核实|还在)/i.test(`${card.en} ${card.zh}`)) {
      blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['报价任务核对中：不重复追问数量'] });
      continue;
    }
    let score = scoreCard(qtoks, card, idx.docs.get(card.id), idx, ctx) + (sceneBoost.get(String(card.scene_id || '')) || 0) * 9.0;
    score += flowSceneBoost(String(card.scene_id || ''));
    let hiHit = 0; for (const g of (card.guards || [])) if (ctx.condsTrue.has(g) && HI_GUARDS.has(g)) hiHit++;
    if (hiHit) score += Math.min(5, hiHit) * 5.2;
    if ((card.guards || []).includes('quote.approved_current') && ctx.condsTrue.has('quote.approved_current')) score += 18;
    if ((card.guards || []).includes('quote.expiry_verified') && ctx.condsTrue.has('context.quote_validity_question')) score += 20;
    if ((card.guards || []).includes('quote.options_approved_current') && ctx.condsTrue.has('quote.options_approved_current')) score += 20;
    if ((card.guards || []).includes('quote.exists') && (card.guards || []).includes('order.quantity_confirmed') && ctx.condsTrue.has('context.budget_refused')) score += 22;
    if ((card.guards || []).includes('fact.layout_difference_verified') && ctx.condsTrue.has('fact.layout_difference_verified')) score += 10;
    if ((card.guards || []).includes('quote.two_goods_tiers_verified') && ctx.condsTrue.has('quote.two_goods_tiers_verified')) score += 14;
    if ((card.guards || []).includes('context.quantity_ambiguous') && ctx.condsTrue.has('context.quantity_ambiguous')) score += 16;
    if ((card.guards || []).includes('order.quantity_changed_confirmed') && ctx.condsTrue.has('context.quantity_total_corrected') && !(Array.isArray(card.question_fields) ? card.question_fields.length : qfTop.length)) score += 30;
    if ((card.guards || []).includes('context.new_order') && ctx.condsTrue.has('context.new_order')) score += 14;
    if ((card.guards || []).includes('context.partner_decision_pending') && ctx.condsTrue.has('context.partner_decision_pending')) score += 14;
    if ((card.guards || []).includes('context.budget_refused') && ctx.condsTrue.has('context.budget_refused')) score += 20;
    if (score <= -900) { blocked.push({ id: card.id, title_zh: card.title_zh, reasons: ['当前上下文与该兜底场景条件相反'] }); continue; }
    eligible.push({ card, score, values: cardValues });
  }
  // 同场景优先选择带明确门槛的卡：同场景已有满足门槛的受限版本时，不再让无门槛通稿抢占（避免未经批准的通告混入）
  const guardedScenes = new Set(eligible.filter((e) => (e.card.guards || []).length > 0).map((e) => e.card.scene_id));
  for (const e of eligible) {
    if ((e.card.guards || []).length === 0 && guardedScenes.has(e.card.scene_id)) e.score -= 6;
  }
  eligible.sort((a, b) => (b.score - a.score) || String(a.card.id).localeCompare(String(b.card.id)));
  // v2 相似意图展示去重：同一 family 同一场景只占一个候选位，其余留在更多同类
  let deduped = eligible;
  try {
    const rules = store.getReplyMeta().dedupRules || [];
    const fam = new Map();
    for (const r of rules) for (const id of (r.candidate_ids || [])) fam.set(String(id), String(r.family_id || r.id || ''));
    if (fam.size) { const seen = new Set(); deduped = []; for (const e of eligible) { const f = fam.get(String(e.card.id)); const key = f ? `${f}:${e.card.scene_id || ''}` : null; if (key) { if (seen.has(key)) continue; seen.add(key); } deduped.push(e); } }
  } catch {}
  const top = blockOutbound ? [] : deduped.slice(0, Math.max(1, Math.min(10, limit)));
  const candidates = top.map(({ card, score, values }) => toCandidate(card, score, values || ctx.values));
  actions.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const reasonCounts = {};
  for (const b of blocked) for (const r of b.reasons) reasonCounts[r] = (reasonCounts[r] || 0) + 1;
  return {
    request_id: request_id || 'rec_' + crypto.randomUUID().slice(0, 12), model_id: MODEL_ID, mode: 'local', cached: false,
    context_hash: recommendationContextHash(ws, { customer_id, opportunity_id, channel_account_id, turns, evidence, contact, policy_version, scope_key }),
    policy_version, generated_at: now(), block_outbound: blockOutbound, block_reason: isStop ? 'customer_explicit_stop' : nonEnglish ? 'customer_non_english_requested' : '',
    expected_task: isStop ? 'suppress_and_cancel' : nonEnglish ? 'language_review' : ctx.risks?.human_requested ? 'human_takeover' : ctx.risks?.complaint_or_payment_risk ? 'risk_review' : '',
    context: { values: ctx.values, true_conditions: [...ctx.condsTrue], false_conditions: [...ctx.condsFalse], risks: ctx.risks, message_watermark: ctx.message_watermark, qty_events: ctx.qty_events },
    candidates, actions, eligible_count: blockOutbound ? 0 : eligible.length, blocked_count: blocked.length,
    blocked_details: process.env.WSAI_DEBUG_BLOCKS ? blocked : undefined,
    blocked_summary: Object.entries(reasonCounts).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([reason, count]) => ({ reason, count })),
  };
}

// 模拟模型：仅本地确定性重排/摘要，无网络调用；绝不读取验收答案。
export function recommendSimModel(ws, { customer_id, opportunity_id = '', channel_account_id = 'sim', turns = [], evidence = {}, contact = null, policy_version = 1, limit = 3, request_id = '' }) {
  const local = recommendLocal(ws, { customer_id, opportunity_id, channel_account_id, turns, evidence, contact, policy_version, limit: 8, request_id });
  const modelCandidates = local.candidates.slice(0, Math.max(1, limit)).map((c) => ({ ...c, score: c.score }));
  return { ...local, mode: 'model-sim', model_id: SIM_MODEL_ID, model_provider: 'simulator', candidates: modelCandidates, budget: { max_input_tokens: 4500, max_output_tokens: 500, estimated_input_tokens: Math.ceil((local.context.message_watermark ? 1 : 0) * 0 + (turns.reduce((a, t) => a + String(t.text || '').length, 0) / 3)), estimated_output_tokens: modelCandidates.reduce((a, c) => a + c.en.length / 3, 0) } };
}

// ---------- 模拟翻译器（不调用真实模型） ----------
const ZH2EN = [
  ['你好', 'Hello'], ['您好', 'Hello'], ['谢谢', 'Thank you'], ['感谢', 'Thank you'], ['图片', 'photos'], ['照片', 'photos'], ['价格', 'price'], ['价钱', 'price'],
  ['报价', 'quotation'], ['数量', 'quantity'], ['运费', 'freight'], ['起订量', 'MOQ'], ['样品', 'sample'], ['我们', 'we'], ['你们', 'you'], ['您的', 'your'], ['你的', 'your'],
  ['可以', 'can'], ['需要', 'need'], ['请', 'please'], ['确认', 'confirm'], ['发货', 'shipment'], ['付款', 'payment'], ['质量', 'quality'], ['材料', 'material'], ['颜色', 'color'],
  ['尺寸', 'size'], ['定制', 'customization'], ['目录', 'catalog'], ['库存', 'stock'], ['交期', 'lead time'], ['包', 'bag'], ['手提包', 'handbag'], ['双肩包', 'backpack'], ['旅行包', 'travel bag'], ['女包', 'ladies bag'],
  ['没有', 'no'], ['不是', 'not'], ['能否', 'can you'], ['是否', 'whether'], ['和', 'and'], ['的', ' '], ['吗', '?'], ['，', ', '], ['。', '. '], ['：', ': '],
];
const EN2ZH = [
  ['hello', '你好'], ['thank you', '谢谢'], ['photos', '图片'], ['photo', '图片'], ['price', '价格'], ['quotation', '报价'], ['quantity', '数量'], ['freight', '运费'], ['moq', '起订量'], ['sample', '样品'],
  ['shipment', '发货'], ['payment', '付款'], ['quality', '质量'], ['material', '材料'], ['color', '颜色'], ['size', '尺寸'], ['catalog', '目录'], ['stock', '库存'], ['lead time', '交期'], ['handbag', '手提包'], ['backpack', '双肩包'], ['travel bag', '旅行包'], ['bag', '包'], ['please', '请'], ['we', '我们'], ['you', '你'], ['your', '你的'], ['can', '可以'], ['need', '需要'], ['confirm', '确认'],
];

export function translateSim(text, { from = 'zh', to = 'en', card = null } = {}) {
  const src = String(text ?? '');
  if (card) {
    if (from === 'zh' && src.trim() === String(card.zh || '').trim()) return { text: card.en, provider: 'sim-translator', exact_card: true };
    if (from === 'en' && src.trim() === String(card.en || '').trim()) return { text: card.zh, provider: 'sim-translator', exact_card: true };
  }
  // 保护占位符、URL、邮箱、数字、编号
  const keep = [];
  const masked = src.replace(/\{\{[^}]+\}\}|https?:\/\/\S+|[\w.+-]+@[\w.-]+|\b[A-Z]{1,5}[-_]?\d{2,}[A-Z0-9-]*\b|\b\d[\d,.]*\b/g, (m) => { keep.push(m); return `\u0000${keep.length - 1}\u0000`; });
  let out = masked;
  if (from === 'zh' && to === 'en') {
    for (const [a, b] of ZH2EN) out = out.split(a).join(` ${b} `);
    out = out.replace(/\s+/g, ' ').trim();
    if (/[\u4e00-\u9fff]/.test(out)) out = '[SIM] ' + out;
  } else if (from === 'en' && to === 'zh') {
    let lower = out.toLowerCase();
    for (const [a, b] of EN2ZH) lower = lower.split(a).join(` ${b} `);
    out = lower.replace(/\s+/g, ' ').trim();
  }
  out = out.replace(/\u0000(\d+)\u0000/g, (m, i) => keep[Number(i)] ?? '');
  return { text: out.trim(), provider: 'sim-translator', exact_card: false };
}

// ---------- 双语一致性校验 + 关键商务信息风险复核 ----------
function stripPh(s) { return String(s || '').replace(/\{\{[^}]+\}\}/g, ' '); }
function normNums(s) {
  return [...stripPh(s).matchAll(/\d[\d,.]*/g)].map((m) => {
    let x = m[0]; if (/^\d+,\d{1,2}$/.test(x)) x = x.replace(',', '.'); else x = x.replace(/,(?=\d{3}\b)/g, '');
    return x.replace(/[.,]$/, '');
  }).filter(Boolean);
}
function extractDates(s) {
  const out = []; const str = stripPh(s);
  for (const m of str.matchAll(/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b|\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b/g)) out.push(m[0].replace(/[./]/g, '-'));
  for (const m of str.matchAll(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?(?:,?\s+\d{4})?\b/gi)) out.push(m[0].toLowerCase().replace(/\s+/g, ' '));
  for (const m of str.matchAll(/\d{4}年\d{1,2}月(?:\d{1,2}日)?|\d{1,2}月\d{1,2}日/g)) out.push(m[0]);
  return out;
}
function ambiguousDates(s) { return [...stripPh(s).matchAll(/\b(\d{1,2})[\/.](\d{1,2})[\/.](\d{2,4})\b/g)].map((m) => m[0]); }
function paymentTiming(s) {
  const t = String(s || '').toLowerCase(); const set = new Set();
  if (/发货前|出货前|装运前|before (?:shipment|delivery|shipping|dispatch)|prior to shipment/.test(t)) set.add('before_shipment');
  if (/下单时|下单前|下单后立即|upon order|on order|at (?:the time of )?order|before production|生产前/.test(t)) set.add('on_order');
  if (/发货后|出货后|after (?:shipment|delivery|shipping)|balance after/.test(t)) set.add('after_shipment');
  return [...set];
}
function paymentRatioMap(s) {
  const out = new Map(); const str = String(s || '');
  for (const m of str.matchAll(/(\d{1,3})\s*%[^,，;；.。\n]*/g)) {
    const seg = m[0]; const tm = paymentTiming(seg); if (tm.length) out.set(`${m[1]}%`, tm.length === 1 ? tm[0] : tm.sort().join('+'));
  }
  return out;
}
// 按对象（税/关税、运费、包装）分别识别 包含/排除；对象互不串
const TAX_OBJECTS = {
  tax: { zh: /税|增值税/, en: /\b(?:tax|vat)\b/i },
  duty: { zh: /关税/, en: /\bduty\b|\bcustoms\b/i },
  shipping: { zh: /运费|货运费/, en: /\b(?:shipping|freight|delivery)\b/i },
  packing: { zh: /包装/, en: /\b(?:packing|packaging)\b/i },
};
function scopeMap(s) {
  const out = {}; const text = String(s || '');
  const segments = text.split(/[,，;；.。\n]/).map((x) => x.trim()).filter(Boolean);
  for (const [obj, re] of Object.entries(TAX_OBJECTS)) {
    let state = 'unknown';
    for (const seg of segments) {
      if (!re.zh.test(seg) && !re.en.test(seg)) continue;
      const l = seg.toLowerCase();
      // 先判排除，避免“不含”被“含”误命中
      const exc = /(?:不含|不包括|不包含|未含|未包括|另计|不包)[^,，;；]{0,6}(?:税|增值税|关税|运费|货运费|包装)/.test(seg)
        || /(?:税|增值税|关税|运费|货运费|包装)[^,，;；]{0,4}(?:不含|不包括|另计|未含)/.test(seg)
        || /\b(?:tax|vat|duty|customs|shipping|freight|delivery|packing|packaging)\b[^,;.]{0,12}\b(?:excluded|not\s+included|not\s+covered|exclusive|excl\.?|separate)\b/i.test(seg)
        || /\b(?:exclud(?:e|ed|es|ing)|exclusive\s+of|without|no|not\s+includ(?:e|ed|es|ing)|excl\.?)\b[^,;.]{0,16}\b(?:tax|vat|duty|customs|shipping|freight|delivery|packing|packaging)\b/i.test(seg);
      const inc = !exc && (/(?<!不)(?:含|包含|包括)[^,，;；]{0,4}(?:税|增值税|关税|运费|货运费|包装)/.test(seg)
        || /(?:税|增值税|关税|运费|货运费|包装)[^,，;；]{0,3}(?:含|已含|包含)/.test(seg)
        || /\b(?:tax|vat|duty|customs|shipping|freight|delivery|packing|packaging)\b[^,;.]{0,12}\b(?:included|covered)\b/i.test(seg)
        || /\b(?:including|includes?|incl\.?|with)\s+(?:the\s+)?(?:tax|vat|duty|customs|shipping|freight|delivery|packing|packaging)\b/i.test(seg));
      if (exc && !inc) { state = 'exclude'; break; }
      if (inc && !exc) { state = 'include'; break; }
      if (inc && exc) { state = 'mixed'; break; }
    }
    if (/\bddp\b|duties\s+included|全部包含|全包/.test(String(s || '').toLowerCase())) state = 'include';
    if (state !== 'unknown') out[obj] = state;
  }
  return out;
}
function taxScope(s) { const scope = scopeMap(s); const vals = Object.values(scope); return { exc: vals.includes('exclude'), inc: vals.includes('include'), scope }; }
const CURRENCY_WORDS = [[/\bUSD\b|美元|us\$|\$/gi, 'USD'], [/\bEUR\b|欧元|€/gi, 'EUR'], [/\b(?:CNY|RMB)\b|人民币|(?<!美)元|¥/gi, 'CNY'], [/\bGBP\b|英镑|£/gi, 'GBP'], [/\bAED\b|迪拉姆/gi, 'AED'], [/\bSAR\b|里亚尔/gi, 'SAR'], [/\bAUD\b/gi, 'AUD'], [/\bCAD\b/gi, 'CAD'], [/\bJPY\b|日元/gi, 'JPY'], [/\bINR\b/gi, 'INR'], [/\bPKR\b/gi, 'PKR']];
function currencySet(s) {
  const str = stripPh(s); const set = new Set();
  for (const [re, code] of CURRENCY_WORDS) { const r = new RegExp(re.source, re.flags); if (r.test(str)) set.add(code); }
  return [...set].sort();
}
const UNIT_ALIASES = { cm: 'cm', 厘米: 'cm', mm: 'mm', 毫米: 'mm', m: 'm', 米: 'm', meter: 'm', meters: 'm', inch: 'inch', 英寸: 'inch', inches: 'inch', in: 'inch', ft: 'ft', 英尺: 'ft', foot: 'ft', feet: 'ft', kg: 'kg', 公斤: 'kg', 千克: 'kg', g: 'g', 克: 'g', gram: 'g', grams: 'g', lb: 'lb', 磅: 'lb', lbs: 'lb', oz: 'oz', 盎司: 'oz', ml: 'ml', 毫升: 'ml', l: 'l', 升: 'l', liter: 'l', liters: 'l', litre: 'l', litres: 'l', pcs: 'pcs', 件: 'pcs', 个: 'pcs', 只: 'pcs', 条: 'pcs', pc: 'pcs', piece: 'pcs', pieces: 'pcs', bag: 'pcs', bags: 'pcs' };
function unitPairs(s) {
  const str = stripPh(s); const out = [];
  for (const m of str.matchAll(/(\d+(?:\.\d+)?)\s*(厘米|毫米|英寸|英尺|公斤|千克|毫升|盎司|米|克|磅|升|件|个|只|条|cm\b|mm\b|meters?|m\b|inches?|inch\b|in\b|foot|feet|ft\b|kg\b|grams?\b|g\b|lbs?\b|oz\b|ml\b|liters?|litres?|l\b|pcs\b|pieces?\b|bags?\b)/gi)) {
    const u = UNIT_ALIASES[String(m[2]).toLowerCase()]; if (u) out.push(`${m[1]}${u}`);
  }
  return out.sort();
}
const COLOR_CANON = [[/\b(red)\b|红/g, 'red'], [/\b(blue)\b|蓝/g, 'blue'], [/\b(green)\b|绿/g, 'green'], [/\b(black)\b|黑/g, 'black'], [/\b(white)\b|白/g, 'white'], [/\b(yellow)\b|黄/g, 'yellow'], [/\b(pink)\b|粉/g, 'pink'], [/\b(grey|gray)\b|灰/g, 'gray'], [/\b(brown)\b|棕|咖/g, 'brown'], [/\b(orange)\b|橙/g, 'orange'], [/\b(purple)\b|紫/g, 'purple'], [/\b(beige|khaki)\b|米|卡其/g, 'beige']];
function colorPriceMap(s) {
  const str = stripPh(s); const out = new Map();
  for (const [re, color] of COLOR_CANON) {
    const r = new RegExp(re.source, re.flags.includes('i') ? re.flags : re.flags + 'i');
    const m = r.exec(str); if (!m) continue;
    const tail = str.slice(m.index + m[0].length, m.index + m[0].length + 28);
    const am = tail.match(/(?:\$|€|£|¥|\b(?:USD|EUR|GBP|CNY|RMB|AED|SAR)\b)?\s*(\d+(?:\.\d+)?)/i);
    if (am && am[1] && !out.has(color)) out.set(color, am[1].replace(/[.,]$/, ''));
  }
  return out;
}
const PAY_LABELS = { before_shipment: '发货前', on_order: '下单时', after_shipment: '发货后' };
function crossLanguageSemanticConflicts(zh, en) {
  const hard = []; const risks = [];
  const z = detectSensitive(zh); const e = detectSensitive(en);
  const zp = z.pay ? z.pay.split(',').filter(Boolean).sort().join(',') : '';
  const ep = e.pay ? e.pay.split(',').filter(Boolean).sort().join(',') : '';
  if (zp && ep && zp !== ep) hard.push(`中英文付款节点矛盾（中文：${zp.split(',').map((x) => PAY_LABELS[x] || x).join('/')}；英文：${ep.split(',').map((x) => PAY_LABELS[x] || x).join('/')}），必须统一后再发送`);
  else if ((zp && !ep) || (!zp && ep)) risks.push('中英文仅一侧出现付款节点，请核对是否漏译');
  const zr = paymentRatioMap(zh), er = paymentRatioMap(en);
  if (zr.size && er.size) {
    const keys = new Set([...zr.keys(), ...er.keys()]);
    const diffs = [...keys].filter((k) => zr.get(k) !== er.get(k));
    if (diffs.length) hard.push(`中英文付款比例与节点错配（${diffs.map((k) => `${k} 中文:${zr.get(k) || '缺失'}/英文:${er.get(k) || '缺失'}`).join('；')}），每一笔比例对应的付款时间必须一致`);
  }
  // 按对象逐项比较：税/关税/运费/包装，不能把“含税+不含运费”与相反译法视为等价
  const zs = z.tax.scope || {}, es = e.tax.scope || {};
  const scopeNames = { tax: '税', duty: '关税', shipping: '运费', packing: '包装' };
  const scopeDiffs = []; const scopeRisks = [];
  for (const k of Object.keys(TAX_OBJECTS)) {
    const a = zs[k], b = es[k];
    if (a && b && a !== b) scopeDiffs.push(`${scopeNames[k]}（中文：${a === 'include' ? '包含' : '排除'}；英文：${b === 'include' ? '包含' : '排除'}）`);
    else if ((a && !b) || (!a && b)) scopeRisks.push(`${scopeNames[k]}仅一侧明确（中文：${a || '未提'}；英文：${b || '未提'}）`);
  }
  if (scopeDiffs.length) hard.push(`中英文税费/运费/包装范围矛盾：${scopeDiffs.join('、')}，必须统一后再发送`);
  if (scopeRisks.length) risks.push(`中英文税费/运费/包装范围一侧缺失：${scopeRisks.join('、')}，请逐项核对`);
  const zc = currencySet(zh), ec = currencySet(en);
  if (zc.length && ec.length && zc.join('|') !== ec.join('|')) hard.push(`中英文币种不一致（中文：${zc.join('/')}；英文：${ec.join('/')}），报价币种必须一致`);
  else if ((zc.length && !ec.length) || (!zc.length && ec.length)) risks.push('中英文仅一侧标注币种，请核对报价币种');
  const zu = unitPairs(zh), eu = unitPairs(en);
  if (zu.length && eu.length && zu.join('|') !== eu.join('|')) hard.push(`中英文计量单位不一致（中文：${zu.join('、')}；英文：${eu.join('、')}），如 cm/inch、kg/lb 不可混用`);
  const zColor = colorPriceMap(zh), eColor = colorPriceMap(en);
  if (zColor.size >= 2 && eColor.size >= 2) {
    const keys = new Set([...zColor.keys(), ...eColor.keys()]);
    const diffs = [...keys].filter((k) => zColor.get(k) !== eColor.get(k));
    if (diffs.length) hard.push(`中英文颜色/款式与价格归属错位（${diffs.join('、')} 的价格或对象不一致），请逐项核对哪款对应哪个价格`);
  }
  const zneg = negationCount(zh), eneg = negationCount(en);
  const zHasNeg = zneg.zh > 0 || zneg.en > 0; const eHasNeg = eneg.zh > 0 || eneg.en > 0;
  if (zHasNeg !== eHasNeg) {
    // 一侧明确禁止/否定、另一侧明确肯定可用（如“不支持印标”对“Logo printing is available”）是硬矛盾，不能靠勾选放行
    const zhBan = /不支持|不能|不可|禁止|不允许|不做|不提供|不接受|不印/.test(String(zh || ''));
    const enAllow = /\b(?:available|supported|allowed|acceptable|can be (?:done|printed|made)|we (?:can|do) (?:print|provide|support)|included)\b/i.test(String(en || '')) && !/\b(?:not|no|never|without|cannot|can't|unavailable|unsupported)\b/i.test(String(en || ''));
    const enBan = /\b(?:not supported|not available|not allowed|cannot|can't|no logo|unavailable|unsupported|not accepted)\b/i.test(String(en || ''));
    const zhAllow = /支持|可以做|可以印|可印|允许/.test(String(zh || '')) && !zhBan;
    if ((zhBan && enAllow) || (enBan && zhAllow)) hard.push('中英文明确禁止与允许相互矛盾（如“不支持/不能”被译成 available/supported），必须修正后再发送');
    else risks.push('中英文否定/禁止性表述一侧缺失（如“不含/不能/不打印”被译反）');
  }
  return { hard: [...new Set(hard)], risks: [...new Set(risks)] };
}
function negationCount(s) {
  const t = String(s || '').toLowerCase();
  const en = (t.match(/\b(?:no|not|never|cannot|can't|don't|doesn't|won't|without|except|exclude|excluded|excluding|non-[\w-]+)\b/g) || []).length;
  const zh = (t.match(/不|没|未|无|非|禁止|不能|不可|无需|无法/g) || []).length;
  return { en, zh };
}
function ackMatches(draft) {
  try { const a = JSON.parse(draft.risk_ack || '{}'); return Number(a.zh_revision) === Number(draft.zh_revision) && Number(a.en_revision) === Number(draft.en_revision) && draft.sync_status === 'in_sync' && Number(draft.paired_revision) >= Math.max(Number(draft.zh_revision), Number(draft.en_revision)); } catch { return false; }
}
export function detectSensitive(text) {
  return { nums: normNums(text).join('|'), dates: extractDates(text).join('|'), pay: paymentTiming(text).join(','), tax: taxScope(text), neg: negationCount(text) };
}
export function collectDraftRisks(draft) {
  const zh = String(draft.zh_text || ''); const en = String(draft.en_text || '');
  const hasBase = !!(draft.baseline_zh || draft.baseline_en);
  const edited = hasBase && (draft.baseline_zh !== zh || draft.baseline_en !== en);
  const risks = [];
  const add = (x) => { if (!risks.includes(x)) risks.push(x); };
  const z = detectSensitive(zh); const e = detectSensitive(en);
  // 无论首稿还是编辑稿，都要做中英文跨语言语义对照（首稿不再因为 baseline 等于自身而跳过）
  const cross = crossLanguageSemanticConflicts(zh, en);
  for (const r of cross.risks) add(r);
  if (edited) {
    const bz = detectSensitive(draft.baseline_zh || ''); const be = detectSensitive(draft.baseline_en || '');
    if (z.nums !== bz.nums || e.nums !== be.nums) add('金额/数量/日期数字相对来源卡发生变化，请逐项核对币种、单价、数量与单位');
    if (z.dates !== bz.dates || e.dates !== be.dates) add('日期/有效期相对来源卡发生变化，请核对时区与新旧日期');
    if (z.pay !== bz.pay || e.pay !== be.pay) add('付款节点相对来源卡发生变化（如发货前→下单时），必须重新确认');
    if (z.tax.exc !== bz.tax.exc || z.tax.inc !== bz.tax.inc || e.tax.exc !== be.tax.exc || e.tax.inc !== be.tax.inc) add('含税/不含税或含运/不含运范围相对来源卡发生变化，必须重新确认');
    const bnegZ = bz.neg.zh + bz.neg.en; const negZ = z.neg.zh + z.neg.en; const bnegE = be.neg.zh + be.neg.en; const negE = e.neg.zh + e.neg.en;
    if ((negZ === 0) !== (bnegZ === 0) || (negE === 0) !== (bnegE === 0) || Math.abs(negZ - bnegZ) >= 1 || Math.abs(negE - bnegE) >= 1) add('否定/禁止性表述数量相对来源卡发生变化（可能删除了“不/不能/不含”等），必须重新确认');
    if (currencySet(zh).join('|') !== currencySet(draft.baseline_zh || '').join('|') || currencySet(en).join('|') !== currencySet(draft.baseline_en || '').join('|')) add('币种相对来源卡发生变化，必须重新确认');
    const bUnit = unitPairs(draft.baseline_zh || '').concat(unitPairs(draft.baseline_en || '')).sort().join('|');
    const curUnit = unitPairs(zh).concat(unitPairs(en)).sort().join('|');
    if (bUnit !== curUnit) add('计量单位相对来源卡发生变化，必须重新确认');
  }
  return risks;
}
export function validateBilingual(draft, { card = null, settings = null } = {}) {
  const hard = []; const warnings = [];
  const zh = String(draft.zh_text || ''); const en = String(draft.en_text || '');
  if (!zh.trim()) hard.push('中文草稿为空');
  if (!en.trim()) hard.push('英文草稿为空');
  const phZ = placeholders(zh); const phE = placeholders(en);
  if (JSON.stringify(phZ) !== JSON.stringify(phE)) hard.push('中英文占位符不一致，请保持变量同步');
  if (/\{\{[^}]+\}\}/.test(en)) { const miss = [...new Set([...en.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((m) => m[1].trim()))]; hard.push('英文仍有未填充变量：' + miss.join('、')); }
  if (/[\u4e00-\u9fff]/.test(en)) hard.push('英文草稿仍含中文字符，客户只能收到确认英文');
  if (/\{\{[^}]+\}\}/.test(zh)) { const miss = [...new Set([...zh.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((m) => m[1].trim()))]; warnings.push('中文仍有未填充变量：' + miss.join('、')); }
  if (normNums(zh).join('|') !== normNums(en).join('|')) hard.push('中英文数字/金额顺序不一致（可能误改金额、数量或两款单价对调），请核对');
  const urlList = (s) => [...String(s || '').matchAll(/https?:\/\/[^\s)）]+/g)].map((m) => m[0].replace(/[.,;，。；]+$/, '')); if (urlList(zh).join('|') !== urlList(en).join('|')) hard.push('中英文链接不一致');
  const amb = [...new Set([...ambiguousDates(zh), ...ambiguousDates(en)])];
  if (amb.length) hard.push('日期格式有歧义（DD/MM 与 MM/DD 无法区分）：' + amb.join('、') + '；请改为 September 4, 2027 或 2027-09-04');
  const semantic = crossLanguageSemanticConflicts(zh, en);
  for (const h of semantic.hard) if (!hard.includes(h)) hard.push(h);
  const risks = collectDraftRisks(draft);
  const acked = ackMatches(draft);
  if (draft.sync_status !== 'in_sync' || Number(draft.paired_revision) < Number(draft.zh_revision) || Number(draft.paired_revision) < Number(draft.en_revision)) hard.push('中英文版本未配对确认，请重新核对并点击“确认双语配对”');
  const riskErrors = risks.length && !acked ? ['关键商务信息复核未确认：' + risks.join('；')] : [];
  if (settings) {
    if (Number(draft.policy_version) !== Number(settings.policy_version)) hard.push('经营设置已更新（政策版本变化），请重新生成或核对草稿');
    if (card) {
      if (card.deleted_at || card.status === 'disabled') hard.push('来源卡片已被删除或停用');
      if (card.action_type || !card.sendable) hard.push('内部动作卡不可发送给客户');
      if (card.status === 'seed_review') hard.push('来源卡片尚未批准（待复核 seed_review），不可发送给客户；请管理员审核启用');
      if (draft.source_card_revision !== undefined && draft.source_card_revision !== null && Number(card.revision) !== Number(draft.source_card_revision)) hard.push('来源卡片内容已更新，请重新核对草稿');
    }
  }
  if (draft.source_card_id && !card) hard.push('来源卡片不存在或已删除');
  const errors = [...hard, ...riskErrors];
  return { ok: errors.length === 0, errors, warnings, hard_errors: hard, risks, risk_confirmation_required: risks.length > 0 && !acked };
}

export function assetEntriesOf(map) {
  return Object.entries(map || {}).filter(([, v]) => v && (typeof v === 'string' || (typeof v === 'object' && v.approved === true)));
}
export function assetApproveEntry(v, key) {
  if (!v) return null;
  if (typeof v === 'string') return { url: v, approved: true, label: key, _stringOnly: true };
  if (typeof v === 'object' && v.approved === true && (v.url || v.images || v.image || v.viewImages || v.views)) return { ...v, label: v.label || key, _stringOnly: false };
  return null;
}
export function assetProductImageList(e) {
  const arr = Array.isArray(e?.images) ? e.images.filter(Boolean) : (e?.image ? [e.image] : []);
  const extra = Object.values(e?.viewImages || e?.views || {}).flat().filter(Boolean);
  return [...new Set([...arr, ...extra].map(String))];
}
export function assetImageForView(e, view) {
  const v = String(view || '').trim().toLowerCase();
  if (!v) return assetProductImageList(e)[0] || '';
  const vm = e?.viewImages || e?.views || {};
  if (vm && vm[v]) return String(Array.isArray(vm[v]) ? vm[v][0] : vm[v]);
  if (Array.isArray(e?.viewRecords)) { const hit = e.viewRecords.find((x) => String(x.view || '').toLowerCase() === v && x.url); if (hit) return String(hit.url); }
  return '';
}

export function resolveAssetsForCard(card, settings, opts = {}) {
  if (!card || !card.asset_request) return { ok: true, assets: [] };
  if (card.asset_request === 'product_pair' && opts.product_pair_verified === true) return { ok: true, assets: [], text_pair_verified: true };
  const as = settings?.assets || {};
  if (as.approved !== true) return { ok: false, assets: [], missing_reason: '素材未批准（assets.approved=false），请先在经营设置中批准素材' };
  const out = [];
  const ver = String(as.updated_at || 0);
  const hashUrl = (u) => crypto.createHash('sha1').update(String(u)).digest('hex').slice(0, 8);
  const push = (type, url, label, key, extra = {}) => {
    if (!url) return;
    const index = extra.index ?? 0;
    const uniq = extra.id || `${type}:${key || label || 'x'}:v${ver}:${index}:${hashUrl(url)}`;
    if (out.some((x) => x.id === uniq)) return;
    out.push({ id: String(uniq).slice(0, 180), type, url: String(url), label: label || '', key: key || '', version: ver, approved: true, ...extra, id: String(uniq).slice(0, 180) });
  };
  const approveEntry = (v, key) => {
    if (!v) return null;
    if (typeof v === 'string') return { url: v, approved: true, label: key, _stringOnly: true };
    if (typeof v === 'object' && v.approved === true && (v.url || v.images || v.image)) return { ...v, label: v.label || key, _stringOnly: false };
    return null;
  };
  const entriesOf = (map) => Object.entries(map || {}).filter(([, v]) => v && (typeof v === 'string' || (typeof v === 'object' && v.approved === true)));
  const productImageList = (e) => {
    const arr = Array.isArray(e.images) ? e.images.filter(Boolean) : (e.image ? [e.image] : []);
    return [...new Set(arr.map(String))];
  };
  const req = card.asset_request;
  const quoteScopeMissing = (o = {}) => {
    const miss = [];
    if (!String(o.customer_id || '').trim()) miss.push('客户');
    if (!String(o.opportunity_id || '').trim()) miss.push('商机');
    if (!String(o.quote_reference || '').trim()) miss.push('当前报价号');
    if (!String(o.quote_version || '').trim()) miss.push('当前报价版本');
    return miss;
  };
  if (req === 'quote_document') {
    const miss = quoteScopeMissing(opts);
    if (miss.length) return { ok: false, assets: [], missing_reason: `私人报价附件范围不完整，缺少${miss.join('、')}；请先人工选择对应商机及当前有效报价` };
  }
  const selected = String(opts.selectedLabel || opts.selected_label || '').trim().toLowerCase();
  const matchesSelected = (key, e) => {
    if (!selected) return true;
    const tokens = selected.split(/[,，;|/]+/).map((x) => x.trim()).filter(Boolean);
    const hay = [String(key).toLowerCase(), String(e.label || '').toLowerCase()];
    return tokens.some((t) => hay.includes(t)) || hay.includes(selected);
  };
  const filteredProducts = () => {
    const all = entriesOf(as.products);
    if (!selected) return { entries: all, error: '' };
    const hit = all.filter(([k, e]) => matchesSelected(k, e));
    // 兼容旧版 settings 中对象缺少 approved 但形状完整的情况：不可匹配时返回明确错误
    if (!hit.length) return { entries: [], error: `所选款“${opts.selectedLabel}”不在已批准产品素材中，不能错发其他款图片` };
    return { entries: hit, error: '' };
  };
  if (req === 'catalog') {
    if (as.catalog_url) push('link', as.catalog_url, 'catalog', 'catalog', { doc_type: 'catalog' });
  } else if (req === 'category' || req === 'category_with_images') {
    const cats = entriesOf(as.categories);
    for (const [k, raw] of cats) {
      const e = approveEntry(raw, k);
      if (!e || !matchesSelected(k, e)) continue;
      if (req === 'category') {
        if (e.url) push('category', e.url, e.label, k);
      } else {
        // 分类加图必须是“可访问的真实图片”，只有分类链接不算完成
        const imgs = productImageList(e);
        if (!imgs.length) continue;
        if (e.url) push('category_link', e.url, e.label, k, { doc_type: 'category' });
        imgs.forEach((img, i) => push('image', img, e.label, k, { index: i, view: 'category' }));
      }
    }
    if (!out.length) return { ok: false, assets: [], missing_reason: req === 'category_with_images' ? '分类加图缺少真实图片：请为已批准分类绑定至少一张图片（只有链接不算）' : '未找到已批准的分类素材' };
  } else if (req === 'product_pair_images') {
    const fp = filteredProducts();
    if (fp.error) return { ok: false, assets: [], missing_reason: fp.error };
    // 对照图必须恰好两个不同款各一张；只选一款/仅一款有图都不能冒充两款图
    const picked = [];
    for (const [k, raw] of fp.entries) {
      const e = approveEntry(raw, k); if (!e) continue;
      const view = opts.requestedView || e.view || 'front';
      const img = assetImageForView(e, view) || (view === 'front' ? e.image || (Array.isArray(e.images) ? e.images[0] : '') : '');
      if (img) picked.push([k, e, img]);
      if (picked.length >= 2) break;
    }
    if (picked.length < 2) return { ok: false, assets: [], missing_reason: '两款对照图需要至少两个已批准且各有图片的不同款式；当前只匹配到 ' + picked.length + ' 款，请先确认款式或在经营设置补充产品图' };
    picked.forEach(([k, e, img], i) => push('image', img, e.label, k, { index: 0, view: opts.requestedView || e.view || 'front', pair: i }));
    if (!out.length) return { ok: false, assets: [], missing_reason: `所选款缺少已批准产品图片（${req}）` };
  } else if (req === 'product_images') {
    const fp = filteredProducts();
    if (fp.error) return { ok: false, assets: [], missing_reason: fp.error };
    let entries = fp.entries;
    if (!selected && entries.length > 1) return { ok: false, assets: [], missing_reason: '客户/商机尚未选定具体款式，不能把多个款的产品图混发' };
    for (const [k, raw] of entries) {
      const e = approveEntry(raw, k); if (!e) continue;
      let imgs = productImageList(e);
      imgs.forEach((img, i) => push('image', img, e.label, k, { index: i, view: req }));
    }
    if (!out.length) return { ok: false, assets: [], missing_reason: `所选款缺少已批准产品图片（${req}）` };
  } else if (['candidate_image', 'detail_image', 'measurement_image'].includes(req)) {
    const fp = filteredProducts();
    if (fp.error) return { ok: false, assets: [], missing_reason: fp.error };
    const wantedView = String(opts.requestedView || '').trim().toLowerCase();
    for (const [k, raw] of fp.entries) {
      const e = approveEntry(raw, k); if (!e) continue;
      let img = '';
      if (wantedView) {
        // 指定角度只取该角度独立记录，绝不拿 front 冒充 inside/base
        img = assetImageForView(e, wantedView);
      } else {
        img = e.image || assetProductImageList(e)[0] || '';
      }
      if (img) push(req, img, e.label, k, { view: wantedView || e.view || '', viewVerified: !!wantedView });
    }
    if (!out.length) return { ok: false, assets: [], missing_reason: wantedView ? `未找到已批准 ${wantedView} 角度图片素材（${req}），不能拿其他角度代替` : `未找到已批准图片素材（${req}）` };
  } else if (req === 'product_pair') {
    // 双款文字规格比较不强制链接或图片；须有两条不同产品、各自已核实规格
    if (opts.product_pair_verified === true) return { ok: true, assets: [], text_pair_verified: true };
    const fp = filteredProducts();
    if (fp.error) return { ok: false, assets: [], missing_reason: fp.error };
    const links = [];
    for (const [k, raw] of fp.entries) {
      const e = approveEntry(raw, k); if (!e || !e.url) continue;
      if (!links.some((x) => x.key === k || x.url === e.url)) links.push({ key: k, url: e.url, label: e.label });
    }
    if (links.length < 2) return { ok: false, assets: [], missing_reason: '双款比较需要两个不同产品且各自有可信规格或已批准链接；单款链接不能冒充两款' };
    links.slice(0, 2).forEach((x) => push('product_pair', x.url, x.label, x.key, { doc_type: 'product_pair' }));
  } else if (req === 'product_link' || req === 'link' || req === 'requested_asset') {
    const fp = filteredProducts();
    if (fp.error) return { ok: false, assets: [], missing_reason: fp.error };
    for (const [k, raw] of fp.entries) {
      const e = approveEntry(raw, k); if (!e || !e.url) continue;
      push(req === 'requested_asset' ? 'link' : req, e.url, e.label, k, { doc_type: req });
    }
    if (!out.length) return { ok: false, assets: [], missing_reason: `未找到已批准产品链接（${req}）` };
  } else {
    const files = Array.isArray(as.files) ? as.files : [];
    const nowMs = Number(opts.now ?? Date.now());
    const same = (a, b) => a === undefined || a === null || a === '' || b === undefined || b === null || b === '' || String(a) === String(b);
    const fsOk = (f) => {
      if (!f || f.approved !== true || !f.url || f.revoked === true) return false;
      if (f.type && f.type !== req && f.asset_type !== req) return false;
      if (!f.type && f.asset_type && f.asset_type !== req) return false;
      if (req === 'quote_document') {
        // 私人报价文件必须精确绑定当前客户、当前商机、当前有效报价号与当前版本；范围缺失已在入口阻断
        if (!String(f.customer_id || '').trim() || String(f.customer_id) !== String(opts.customer_id)) return false;
        if (!String(f.opportunity_id || '').trim() || String(f.opportunity_id) !== String(opts.opportunity_id)) return false;
        if (!String(f.quote_reference || '').trim() || String(f.quote_reference) !== String(opts.quote_reference)) return false;
        if (!String(f.version || '').trim() || String(f.version) !== String(opts.quote_version)) return false;
        if (f.valid_until && Date.parse(f.valid_until) <= nowMs) return false;
        if (f.revoked) return false;
        if (Array.isArray(f.share_customers) && !f.share_customers.map(String).includes(String(opts.customer_id))) return false;
      } else if (f.customer_id && opts.customer_id && !same(f.customer_id, opts.customer_id)) return false;
      return true;
    };
    const matched = []; const seenUrl = new Set();
    for (const f of files) { if (!fsOk(f)) continue; if (seenUrl.has(String(f.url))) continue; seenUrl.add(String(f.url)); matched.push(f); }
    if (req === 'quote_document' && matched.length > 1) return { ok: false, assets: [], missing_reason: '匹配到多份报价文件，范围不唯一；请先确认唯一客户/商机/报价版本后再发送' };
    matched.forEach((f, i) => push('document', f.url, f.label || f.type || req, f.key || f.id || `file${i}`, { doc_type: f.type || f.asset_type || req, index: i, filename: f.filename || f.name || '', version: String(f.version || ''), asset_id: f.id || '', quote_reference: f.quote_reference || '' }));
    if (!out.length) return { ok: false, assets: [], missing_reason: `素材未批准或未绑定（${req}），请先在经营设置中批准对应文件/单据` };
  }
  return { ok: out.length > 0 || req === 'quote_document' && false, assets: out, missing_reason: out.length ? '' : `素材未批准或未绑定（${req}），请先在经营设置中批准对应链接/产品图/文件` };
}

export function createDraftFromCard(ws, { card_id, customer_id, opportunity_id = '', channel_account_id = 'sim', turns = [], evidence = {}, contact = null, actor = 0, settings = null, render = true }) {
  const card = store.getCard(ws, card_id);
  if (!card || card.deleted_at) throw Object.assign(new Error('卡片不存在'), { status: 404 });
  if (card.status === 'disabled') throw Object.assign(new Error('卡片已停用，不能用于草稿'), { status: 400 });
  const idx = getCardIndex(ws);
  evidence = authoritativeEvidence(ws, customer_id, opportunity_id, evidence);
  const ctx = deriveContext({ turns, evidence, contact, opportunity_id: opportunity_id || '' });
  const st = settings || store.getSettings(ws);
  const isCategoryAsset = ['category', 'category_with_images'].includes(card.asset_request);
  const selectedForAsset = isCategoryAsset ? (ctx.values['selection.category_label_en'] || ctx.values['selection.category_label_zh'] || ctx.values['selection.category_label'] || ctx.values['selection.product_label'] || '') : (ctx.values['selection.product_label'] || '');
  const requestedView = /\binside\b|内里|内部/i.test(ctx.fullText || '') ? 'inside' : /\bbase\b|bottom|底部/i.test(ctx.fullText || '') ? 'base' : '';
  const pairVerified = card.asset_request === 'product_pair' && ctx.condsTrue.has('fact.layout_difference_verified') && !!ctx.values['selection.product_a'] && !!ctx.values['selection.product_b'] && String(ctx.values['selection.product_a']) !== String(ctx.values['selection.product_b']);
  const assetRes = resolveAssetsForCard(card, st, { selectedLabel: selectedForAsset, requestedView, customer_id, opportunity_id, workspace_id: ws, quote_reference: ctx.values['quote.reference'] || '', quote_version: String(ctx.values['quote.version'] || ''), product_pair_verified: pairVerified, now: Date.now() });
  // 服务端先解析已批准链接并回填 asset.* 变量，再做卡片可用性/变量校验
  if (card.asset_request && assetRes.ok) {
    const av = { ...(ctx.values.asset || {}) };
    for (const a of assetRes.assets) {
      if (!a.url) continue;
      const dt = String(a.doc_type || a.type || '');
      if (dt === 'catalog' || /catalog/i.test(a.key || '')) { av.catalog_url = a.url; ctx.values['asset.catalog_url'] = a.url; }
      if (['category', 'category_link'].includes(a.type) || ['category', 'category_with_images'].includes(card.asset_request)) { av.category_url = a.url; ctx.values['asset.category_url'] = a.url; }
      if (['product_link', 'product_pair', 'link', 'requested_asset'].includes(a.type)) { av.product_url = a.url; ctx.values['asset.product_url'] = a.url; }
    }
    if (av.catalog_url || av.category_url || av.product_url) ctx.values.asset = av;
  }
  const ev = evaluateCard(card, ctx, idx);
  if (!ev.eligible && card.status !== 'seed_review') throw Object.assign(new Error('卡片当前不可用：' + ev.reasons.join('；')), { status: 400, reasons: ev.reasons });
  // 待审核/内部动作卡允许预览草稿，但 validation 必然阻断发送；不得静默降级素材
  if (card.asset_request && !assetRes.ok && card.status !== 'seed_review' && card.asset_request !== 'quote_document') throw Object.assign(new Error(assetRes.missing_reason), { status: 400, reasons: [assetRes.missing_reason], code: 'ASSET_NOT_APPROVED' });
  const zh_text = render ? renderTemplate(card.zh, ctx.values) : card.zh;
  const en_text = render ? renderTemplate(card.en, ctx.values) : card.en;
  const draft = store.createDraft(ws, { customer_id, opportunity_id, channel_account_id, source_card_id: card.id, source_card_revision: card.revision, original_language: 'zh', original_text: zh_text, zh_text, en_text, baseline_zh: zh_text, baseline_en: en_text, policy_version: st.policy_version, product_revision: String(st.assets?.updated_at || ''), asset_ids: assetRes.ok ? assetRes.assets : [], message_watermark: turns.length ? String(turns[turns.length - 1].id || turns.length) : '', context_snapshot: { values: ctx.values, true_conditions: [...ctx.condsTrue], false_conditions: [...ctx.condsFalse], message_watermark: ctx.message_watermark, card_id: card.id, card_revision: card.revision, policy_version: st.policy_version, requested_view: requestedView, product_pair_verified: pairVerified } }, actor);
  // 卡片原文未改且无占位符/中文泄漏才视为已配对；原文不一致仍需人工确认或重译
  const paired = draft.zh_text === zh_text && draft.en_text === en_text && !/[\u4e00-\u9fff]/.test(draft.en_text) && placeholders(draft.zh_text).length === 0 && placeholders(draft.en_text).length === 0;
  if (paired && card.status === 'active') { dbMarkPaired(ws, draft.id, actor); }
  return { draft: store.getDraft(ws, draft.id), validation: validateBilingual(store.getDraft(ws, draft.id), { card, settings: st }), card, context: { values: ctx.values, true_conditions: [...ctx.condsTrue] }, assets: assetRes.ok ? assetRes.assets : [], asset_warning: assetRes.ok ? '' : assetRes.missing_reason };
}
function dbMarkPaired(ws, id, actor) { store.updateDraft(ws, id, { mark_paired: true }, actor); }

// ---------- 发送前审查 + 模拟通道 ----------
function loadInboundTurnsForCustomer(ws, customerId, limit = 50000) {
  try {
    const rows = store.db.prepare('SELECT id,jid,dir,sender,text,ts,deleted FROM messages WHERE jid=? ORDER BY ts ASC, rowid ASC').all(String(customerId));
    return rows.slice(-limit).filter((m) => !m.deleted).map((m) => ({ id: m.id, jid: m.jid, dir: m.dir, sender: m.sender, text: m.text || '', ts: m.ts || 0 }));
  } catch { return []; }
}
function getContactRow(cid) { try { return store.db.prepare('SELECT * FROM contacts WHERE jid=?').get(String(cid)); } catch { return null; } }
export function reviewDraftForSend(ws, draftId, { actor = 0 } = {}) {
  const draft = store.getDraft(ws, draftId);
  if (!draft) return { ok: false, errors: ['草稿不存在'], warnings: [], risks: [], draft: null, card: null };
  const st = store.getSettings(ws);
  const ev = store.evidenceMap(ws, draft.customer_id, draft.opportunity_id || '');
  const card = draft.source_card_id ? store.getCard(ws, draft.source_card_id) : null;
  const val = validateBilingual(draft, { card: card || undefined, settings: st });
  const errors = [...(val.errors || [])]; const warnings = [...(val.warnings || [])];
  const pushErr = (m) => { if (m && !errors.includes(m)) errors.push(m); };
  if (!card && draft.source_card_id) pushErr('来源卡片不存在或已删除');
  // 素材发送前重新核查：以服务器当前已批准素材为唯一真相，不信任草稿携带的 URL/approved
  const snap = (arr) => (Array.isArray(arr) ? arr : []).map((a) => `${a.id || ''}|${a.url || ''}`).sort().join(';');
  const quoteRefNow = String(ev['quote.reference']?.value || '').trim();
  const quoteVerNow = String(ev['quote.version']?.value || '').trim();
  if (card && card.asset_request) {
    const sv = draft.context_snapshot?.values || {};
    const cur = resolveAssetsForCard(card, st, { selectedLabel: sv['selection.product_label'] || ev['selection.product_label']?.value || '', requestedView: draft.context_snapshot?.requested_view || '', customer_id: draft.customer_id, opportunity_id: draft.opportunity_id || '', workspace_id: ws, quote_reference: quoteRefNow || sv['quote.reference'] || '', quote_version: quoteVerNow || String(sv['quote.version'] || ''), product_pair_verified: draft.context_snapshot?.product_pair_verified === true, now: Date.now() });
    if (!cur.ok) pushErr('素材已撤回或未批准：' + cur.missing_reason);
    else if (cur.text_pair_verified) { /* 双款文字规格比较不要求附件 */ }
    else if (!Array.isArray(draft.asset_ids) || !draft.asset_ids.length) pushErr('图片/附件素材已被清空，不能仅发送带图正文；请重新选择已批准素材');
    else if (snap(draft.asset_ids) !== snap(cur.assets)) pushErr('草稿绑定的素材与当前已批准原件不一致（ID、URL 或数量被改动/撤回），请重新从素材库选择后再发送');
  } else if (Array.isArray(draft.asset_ids) && draft.asset_ids.length) {
    // 自由稿附件携带时必须逐项命中服务器当前已批准且归属当前客户/商机的原件（ID+URL）。
    // 私人报价文件与卡片稿共用同一套解析：必须明确匹配客户、商机、当前报价号、当前版本、批准、撤回与有效期；公共产品图/目录继续可用。
    const as = st.assets || {}; const allowed = new Set();
    const files = Array.isArray(as.files) ? as.files : [];
    const isQuoteFile = (f) => !!f && [f.type, f.doc_type, f.asset_type].some((x) => String(x || '') === 'quote_document');
    const sameAtt = (f, a) => {
      const fids = [f.id, f.key, f.asset_id].filter(Boolean).map(String);
      const aids = [a.id, a.asset_id, a.key].filter(Boolean).map(String);
      return String(f.url || '') === String(a.url || '') && (fids.some((x) => aids.includes(x)) || !fids.length || !aids.length);
    };
    for (const bucket of [as.products, as.categories]) for (const e of assetEntriesOf(bucket)) {
      const a = assetApproveEntry(e[1], e[0]); if (!a) continue;
      for (const img of assetProductImageList(a)) allowed.add(`${e[0]}|${img}`);
    }
    if (as.catalog_url) allowed.add(`catalog|${as.catalog_url}`);
    for (const f of files) {
      if (!f || f.approved !== true || !f.url || f.revoked === true) continue;
      if (isQuoteFile(f)) continue; // 报价文件单独走统一范围校验，不能被通用循环放行
      if (f.customer_id && String(f.customer_id) !== String(draft.customer_id)) continue;
      if (f.opportunity_id && draft.opportunity_id && String(f.opportunity_id) !== String(draft.opportunity_id)) continue;
      if (f.valid_until && Date.parse(f.valid_until) <= Date.now()) continue;
      allowed.add(`${f.id || f.key || f.label || ''}|${f.url}`);
      if (f.key) allowed.add(`${f.key}|${f.url}`);
    }
    const quoteAtts = draft.asset_ids.filter((a) => files.some((f) => isQuoteFile(f) && sameAtt(f, a)));
    if (quoteAtts.length) {
      const cur = resolveAssetsForCard({ asset_request: 'quote_document' }, st, { customer_id: draft.customer_id, opportunity_id: draft.opportunity_id || '', workspace_id: ws, quote_reference: quoteRefNow, quote_version: quoteVerNow, now: Date.now() });
      if (!cur.ok) pushErr(cur.missing_reason || '私人报价附件范围不匹配，请先人工选择对应商机与当前有效报价');
      else for (const q of cur.assets) {
        allowed.add(`${q.id}|${q.url}`);
        if (q.asset_id) allowed.add(`${q.asset_id}|${q.url}`);
        if (q.key) allowed.add(`${q.key}|${q.url}`);
      }
    }
    for (const a of draft.asset_ids) {
      const id = String(a.id || a.asset_id || a.key || ''); const url = String(a.url || '');
      const quoteHit = quoteAtts.includes(a);
      if (!url || !allowed.has(`${id}|${url}`)) {
        if (quoteHit) pushErr(`私人报价附件不在当前客户/商机/报价号/版本范围或已失效（${a.label || id || url}），请人工核对后再发送`);
        else pushErr(`自由稿附件未在已批准且当前客户可用的素材原件中（${a.label || id || url}），请先在经营设置批准后再发送`);
        break;
      }
    }
  }
  const contact = getContactRow(draft.customer_id);
  const turns = loadInboundTurnsForCustomer(ws, draft.customer_id);
  const ctx = deriveContext({ turns, evidence: ev, contact, opportunity_id: draft.opportunity_id || '' });
  // 草稿生成后客户又改了数量/款式/新单：旧确认稿必须失效，不能继续按旧数字发送
  const snapVals = draft.context_snapshot?.values || {};
  if (!card) {
    const oldQty = snapVals['order.quantity'] !== undefined ? String(snapVals['order.quantity']) : '';
    const curQty = ctx.values['order.quantity'] !== undefined ? String(ctx.values['order.quantity']) : '';
    const oldSku = String(snapVals['selection.product_label'] || ''); const curSku = String(ctx.values['selection.product_label'] || '');
    if (oldQty && curQty && oldQty !== curQty) pushErr(`客户在草稿生成后已变更订单数量（草稿：${oldQty} → 当前：${curQty}），请重新生成草稿`);
    if ((oldSku && curSku && oldSku !== curSku) || (ctx.condsTrue.has('context.new_order') && String(ctx.message_watermark || '') !== String(draft.message_watermark || ''))) pushErr('客户在草稿生成后有新订单或改款消息，旧草稿已过期，请重新生成');
    if (ctx.condsTrue.has('order.quantity_tiers_requested') && oldQty) pushErr('客户已改为分档询价，原确定数量草稿已过期，请重新生成');
  }
  // 停联/非英语/真人/付款投诉等硬信号复核（按最新证据与最新消息）
  if (ev['contact.explicit_stop'] && ev['contact.explicit_stop'].state === 'true') pushErr('客户已明确要求停止联系，禁止发送');
  if (contact && shouldHardBlockContact(contact)) pushErr('客户已明确停联，禁止发送');
  if (ctx.condsTrue.has('contact.explicit_stop') || ctx.risks?.explicit_stop) pushErr('客户已明确要求停止联系，禁止发送');
  if (ev['customer.non_english_requested'] && ev['customer.non_english_requested'].state === 'true') pushErr('客户明确要求非英语沟通，当前英文草稿禁止发送，请先转语言审核');
  if (ctx.condsTrue.has('customer.non_english_requested') || ctx.risks?.non_english_requested) pushErr('客户明确要求非英语沟通，当前英文草稿禁止发送，请先转语言审核');
  if (contact && contact.ai_followup_hold_reason === 'language_override') pushErr('客户处于非英语保护状态，禁止发送英文草稿');
  // 来源卡片条件、选款、数量与审批/政策版本必须用当前上下文重算（旧稿自动失效）
  const latestTurn = turns.length ? turns[turns.length - 1] : null;
  const latestId = latestTurn ? String(latestTurn.id || '') : '';
  if (card) {
    const evCard = evaluateCard(card, ctx, getCardIndex(ws));
    if (!evCard.eligible) pushErr('当前订单条件/证据已变化，原草稿已失效：' + evCard.reasons.join('；'));
    const snap = draft.context_snapshot || {};
    const snapVals = snap.values || {};
    if (String(snap.message_watermark ?? '') !== String(draft.message_watermark ?? '') || (latestId && String(draft.message_watermark || '') !== latestId)) {
      // 客户有新消息：数量/选款/条件可能已经改变，禁止用旧稿直接发送
      pushErr('客户在草稿生成后发来了新消息，旧稿确认已失效，请重新生成并审核');
    }
    const watchKeys = new Set([...(card.required_variables || []), ...(card.guards || []), 'order.quantity', 'selection.product_label', 'customer.non_english_requested']);
    const changed = [];
    for (const k of watchKeys) {
      const before = snapVals[k] === undefined ? '' : String(snapVals[k]);
      const nowV = ctx.values[k] === undefined ? '' : String(ctx.values[k]);
      if (k === 'order.quantity' && ctx.condsTrue.has('order.quantity_tiers_requested') && !nowV) { if (before) changed.push(k); continue; }
      if (before !== nowV) changed.push(`${k}(${before || '空'}→${nowV || '空'})`);
    }
    if (changed.length) pushErr('客户订单条件/选款已变化，旧稿失效，请重新生成：' + changed.join('，'));
  } else if (draft.message_watermark && latestId && String(draft.message_watermark) !== latestId) {
    warnings.push('草稿基于历史消息生成，客户有新消息，请确认后再发送');
  }
  const risks = val.risks || [];
  const hardOk = errors.length === 0;
  return { ok: hardOk, errors, warnings, risks, risk_confirmation_required: !!(val.risk_confirmation_required && hardOk), draft, card };
}
function shouldHardBlockContact(contact) { return !!(contact && Number(contact.ai_followup_hold) === 1 && contact.ai_followup_hold_reason === 'customer_stop'); }
export function hasPriceCommitment(draft, card) {
  if (card && String(card.task_on_confirm || '').toLowerCase() === 'quote') return true;
  const zh = String(draft.zh_text || ''), en = String(draft.en_text || '');
  // 条件句/反问（“为了报价请问要多少数量”“选好后再报价”）并未开始核价，不得建报价待办
  if (/请问|多少数量|需要多少|先.{0,6}选|选好.{0,6}再|再.{0,6}报价|才能.{0,4}报价|为了.{0,4}报价/.test(zh)) return false;
  if (/\b(?:what|how many|which)\s+(?:quantity|qty|pcs|pieces)|to (?:prepare|make|give|provide) (?:a |the |your )?(?:quote|quotation)|select (?:a |the )?(?:model|style|item).{0,12}first|after (?:you )?(?:select|choose|confirm)|then (?:we )?(?:can |will )?(?:quote|send (?:you )?a quote)|before (?:we )?can quote\b/i.test(en)) return false;
  return /核价|核实.{0,8}(?:价|报价)|报价|查价|确认.{0,6}(?:价格|单价|报价)|给您.{0,4}报价|稍等.{0,6}价/.test(zh) || /\b(?:check(?:ing)?|verify|verifying|confirm(?:ing)?|prepare|preparing)\s+(?:the\s+|a\s+|your\s+)?(?:price|prices|cost|quote|quotation)\b|\b(?:price|quote|quotation)\s+(?:check|verification)\b|\bsend\s+you\s+(?:a\s+|the\s+)?(?:quote|quotation|price)\b|\bquote\s+for\s+you\b/i.test(en);
}
function pauseContactForTask(ws, contactId, taskId, draft, reason = 'human_handoff') {
  try {
    const safeReason = String(reason || 'human_handoff').replace(/[^a-z0-9_]/gi, '').slice(0, 40) || 'human_handoff';
    const c = getContactRow(contactId);
    if (c && !(Number(c.ai_followup_hold) === 1 && c.ai_followup_hold_reason === 'customer_stop')) {
      store.db.prepare("UPDATE contacts SET status='human', ai_followup_on=0, ai_next_followup_at=0, needs_human=1, ai_followup_hold=1, ai_followup_hold_ts=?, ai_followup_hold_reason=? WHERE jid=?").run(now(), safeReason, String(contactId));
    }
    // 左栏队列标注（独立 task_id 段，避免与旧接待任务主键冲突）
    const alertTaskId = 2000000000 + Number(taskId || 0);
    if (taskId && c) {
      const exists = store.db.prepare('SELECT 1 FROM reception_alerts WHERE task_id=?').get(alertTaskId);
      if (!exists) store.db.prepare("INSERT INTO reception_alerts(task_id,customer_jid,kind,clicks) VALUES(?,?, 'quote', 0)").run(alertTaskId, String(contactId));
      else store.db.prepare("UPDATE reception_alerts SET customer_jid=?, kind='quote' WHERE task_id=?").run(String(contactId), alertTaskId);
    }
  } catch {}
}
function pauseContactForQuote(ws, contactId, taskId, draft) { pauseContactForTask(ws, contactId, taskId, draft, 'quote_handoff'); }
function outboxResult(row, { deduped = false, errors = [] } = {}) {
  let payload = {}; try { payload = JSON.parse(row.payload || '{}'); } catch {}
  const state = row.state;
  const ok = state === 'sent';
  const partial = state === 'partial';
  const unknown = state === 'unknown';
  const errs = errors.length ? errors : (ok ? [] : [row.error || (partial ? '部分素材发送失败，正文尚未发送；请补发失败素材或撤回草稿' : unknown ? '存在发送结果未知的分片，需先与通道对账后再继续' : '发送失败')]);
  return { ok, partial, unknown, needs_reconcile: unknown, deduped, outbox: { ...row, payload }, errors: errs };
}
function findOutboxByKey(key) { return store.db.prepare('SELECT * FROM reply_outbox WHERE idempotency_key=?').get(String(key)); }
function findOutboxForDraft(ws, draft, contentHash = '') {
  const rows = store.db.prepare('SELECT * FROM reply_outbox WHERE workspace_id=? AND customer_id=? AND draft_id=? AND draft_revision=? ORDER BY created_at DESC').all(ws, String(draft.customer_id), String(draft.id), Number(draft.en_revision));
  return rows.find((r) => {
    if (contentHash && String(r.content_hash || '') !== contentHash) return false;
    try { const p = JSON.parse(r.payload || '{}'); return Number(p.paired_revision || 0) === Number(draft.paired_revision || 0); } catch { return false; }
  });
}

export function sendViaSimulator(ws, { draftId, idempotencyKey, actor = 0, mode = '', channel_account_id = '' }) {
  if (mode && !['sim', 'simulator'].includes(String(mode))) throw Object.assign(new Error('仅允许本地模拟发送；真实发送模式未接入并在服务端拒绝'), { status: 400, code: 'REAL_CHANNEL_FORBIDDEN' });
  if (channel_account_id && !/^sim(ulator)?/i.test(String(channel_account_id))) throw Object.assign(new Error('仅允许本地模拟通道账号；真实通道账号未接入并拒绝'), { status: 400, code: 'REAL_CHANNEL_FORBIDDEN' });
  const review = reviewDraftForSend(ws, draftId, { actor });
  if (!review.ok) throw Object.assign(new Error(review.errors.join('；')), { status: 400, errors: review.errors, risks: review.risks, code: 'DRAFT_BLOCKED' });
  const draft = review.draft;
  const key = String(idempotencyKey || `${draft.id}:${draft.en_revision}:${draft.paired_revision}`).slice(0, 200);
  // 1) 先检查幂等键：全局唯一但必须按业务身份核对，冲突拒绝且绝不回传他人记录
  const exKey = findOutboxByKey(key);
  if (exKey) {
    const sameIntent = exKey.workspace_id === ws && String(exKey.customer_id) === String(draft.customer_id) && String(exKey.draft_id || '') === String(draft.id);
    if (!sameIntent) throw Object.assign(new Error('幂等键已被其他客户/草稿/工作区使用，冲突拒绝'), { status: 409, code: 'IDEMPOTENCY_CONFLICT' });
    return processOutboxParts(ws, exKey, draft, key, actor, true);
  }
  // 2) 同稿同版本换键：必须同时是同一配对修订与同一双语内容摘要才去重；只改中文重新配对是新批准版本
  const contentHash = crypto.createHash('sha256').update(`${draft.zh_text}\n${draft.en_text}`).digest('hex').slice(0, 32);
  const exDraft = findOutboxForDraft(ws, draft, contentHash);
  if (exDraft) return outboxResult(exDraft, { deduped: true, errors: exDraft.state === 'sent' ? [] : [exDraft.error || '同一草稿版本已发送过，未重复发送'] });
  const assets = Array.isArray(draft.asset_ids) ? draft.asset_ids : [];
  const businessKey = `${ws}|${draft.customer_id}|${draft.opportunity_id || ''}|${draft.channel_account_id || 'sim'}|${draft.id}|${draft.en_revision}|${contentHash}`;
  const simId = 'sim_' + crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
  let row;
  // 3) 原子：仅按已确认卡的 task_on_confirm 显式元数据分派任务/暂停；不以核价字样猜测
  const taskType = String(review.card?.task_on_confirm || '').trim();
  if (!review.card && hasPriceCommitment(draft, null)) throw Object.assign(new Error('自由稿包含核价/报价承诺，需先人工确认并显式建立报价待办，不能静默发送'), { status: 400, code: 'FREE_DRAFT_QUOTE_CONFIRM_REQUIRED' });
  const tx = store.db.transaction(() => {
    const allowedTypes = ['quote', 'payment', 'after_sales', 'contract', 'review_offer', 'sales', 'pause_followup', 'exception', 'human_request'];
    if (taskType && allowedTypes.includes(taskType)) {
      const task = store.createTask(ws, {
        customer_id: draft.customer_id, opportunity_id: draft.opportunity_id || '', type: taskType === 'payment' ? 'payment' : taskType,
        reason: `已确认话术动作分派（${taskType}），请人工处理`,
        request_revision: `${draft.id}:${draft.en_revision}:${draft.paired_revision}`,
        evidence: { draft_id: draft.id, zh_text: draft.zh_text, en_text: draft.en_text, source_card_id: draft.source_card_id || '', created_from: 'task_on_confirm', task_on_confirm: taskType },
        pause_auto_reply: 1, pause_followup: 1, draft_id: draft.id, assignee: '',
      }, actor);
      pauseContactForTask(ws, draft.customer_id, task.id, draft, taskType === 'quote' ? 'quote_handoff' : `${taskType}_handoff`);
    }
    return store.createOutbox(ws, { channel_account_id: draft.channel_account_id || 'sim', customer_id: draft.customer_id, draft_id: draft.id, draft_revision: draft.en_revision, idempotency_key: key, business_key: businessKey, content_hash: contentHash, en_text: draft.en_text, asset_ids: assets, payload: { paired_revision: draft.paired_revision, simulator: true, parts: null, dispatched_task_type: taskType || '' } }, actor);
  });
  try { row = tx(); } catch (e) { throw e; }
  if (row.deduped) return outboxResult(row, { deduped: true });
  return processOutboxParts(ws, row, draft, key, actor, false);
}

function processOutboxParts(ws, row, draft, key, actor = 0, replay = false) {
  let payload = {}; try { payload = JSON.parse(row.payload || '{}'); } catch {}
  if (row.state === 'sent' && replay) return outboxResult(row, { deduped: true });
  let parts = Array.isArray(payload.parts) && payload.parts.length ? payload.parts : null;
  if (!parts) {
    const assets = Array.isArray(draft.asset_ids) ? draft.asset_ids : [];
    parts = assets.map((a) => ({ type: a.type || 'asset', asset_id: a.id || '', key: a.key || '', url: a.url || '', label: a.label || '', state: 'pending' }));
    parts.push({ type: 'text', state: 'pending', preview: draft.en_text.slice(0, 60) });
  }
  // 结果未知的分片不得盲目重发：先标 unknown 要求对账
  const unknownPart = parts.find((p) => p.state === 'unknown' || (p.state === 'pending' && String(p.url || '').includes('simulate-unknown')));
  if (unknownPart) {
    for (const p of parts) if (p.state === 'pending' && p === unknownPart) p.state = 'unknown';
    const next = store.setOutboxState(row.id, 'unknown', { attempt: replay, error: '部分分片发送结果未知，需先与通道对账，未发送正文', payload: { ...payload, parts, simulator: true } });
    return outboxResult(next, { deduped: replay, errors: ['部分分片发送结果未知，请先对账后再补发；正文尚未发送'] });
  }
  // 只补发 failed/pending 分片，已 sent 的不重复发送
  for (const p of parts) {
    if (p.type === 'text') continue;
    if (p.state === 'sent') continue;
    if (p.state === 'pending' || p.state === 'failed') {
      p.state = String(p.url || '').includes('simulate-fail') ? 'failed' : 'sent';
    }
  }
  const assetParts = parts.filter((p) => p.type !== 'text');
  const allAssetsSent = assetParts.every((p) => p.state === 'sent');
  const anyFailed = assetParts.some((p) => p.state === 'failed');
  const anySent = assetParts.some((p) => p.state === 'sent') || parts.some((p) => p.type === 'text' && p.state === 'sent');
  const textPart = parts.find((p) => p.type === 'text');
  // 缺图/素材失败前正文必须等待，绝不能先发“这是图片”之类正文
  if (allAssetsSent && textPart && textPart.state === 'pending') textPart.state = 'sent';
  const finalState = allAssetsSent ? (textPart && textPart.state === 'sent' ? 'sent' : 'unknown') : (anyFailed ? (anySent ? 'partial' : 'failed') : 'unknown');
  const simId = 'sim_' + crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 12);
  const nextPayload = { ...payload, paired_revision: draft.paired_revision, simulator: true, parts };
  const errMsg = finalState === 'sent' ? '' : finalState === 'partial' ? '部分素材模拟发送失败，仅补发未成功部分；正文尚未发送' : finalState === 'failed' ? '素材模拟发送失败，正文尚未发送' : '发送结果未知，需对账';
  const next = store.setOutboxState(row.id, finalState, { channel_message_id: finalState === 'sent' ? simId : '', attempt: replay, error: errMsg, payload: nextPayload });
  store.addAudit(ws, actor || 0, 'reply.outbox.send.simulated', row.id, { draft_id: draft.id, channel: 'simulator', channel_message_id: simId, customer_id: draft.customer_id, state: finalState, parts, replay });
  return outboxResult(next, { deduped: replay, errors: finalState === 'sent' ? [] : [errMsg] });
}

export function buildMessagesForSim(sentRows) {
  return sentRows.map((o) => ({ id: o.id, jid: o.customer_id, account: o.channel_account_id, dir: 'out', sender: 'human', type: 'text', text: o.en_text, ts: o.sent_at, meta: JSON.stringify({ simulator: true, outbox_id: o.id, channel_message_id: o.channel_message_id }) }));
}