// 初筛大脑：提示词构建 → 调 LLM → 槽位合并 → 规则打分 → 红线过滤 → 发送
import { config } from './config.js';
import * as db from './db.js';
import { chat, extractJson, langName } from './llm.js';
import { buildKbContext, categoryDigest } from './kb.js';

let sendFn = null;
export function setSendFn(fn) { sendFn = fn; }

// ---------- 多语言兜底话术 ----------
const T = {
  price_safe: {
    en: 'Price depends on the quantity, customization and shipping. So I can get you an accurate quote, could you tell me your estimated quantity and whether you need a custom logo?',
    es: 'El precio depende de la cantidad, la personalización y el envío. Para darle una cotización precisa, ¿podría indicarme su cantidad estimada y si necesita un logo personalizado?',
    fr: "Le prix dépend de la quantité, de la personnalisation et de l'expédition. Pour vous faire un devis précis, pourriez-vous m'indiquer la quantité estimée et si vous avez besoin d'un logo personnalisé ?",
    ar: 'يعتمد السعر على الكمية والتخصيص والشحن. حتى أتمكن من إعطائك عرض سعر دقيق، هل يمكنك إخباري بالكمية المتوقعة وهل تحتاج إلى شعار مخصص؟',
    ru: 'Цена зависит от количества, кастомизации и доставки. Чтобы подготовить точное предложение, подскажите, пожалуйста, примерное количество и нужен ли вам собственный логотип?',
    pt: 'O preço depende da quantidade, personalização e frete. Para enviar uma cotação precisa, poderia me informar a quantidade estimada e se precisa de logotipo personalizado?',
    default: 'Price depends on quantity, customization and shipping. What is your estimated quantity, and do you need a custom logo?',
  },
  handoff: {
    en: "Thank you for the details! I've shared your inquiry with our sales manager, who will contact you here shortly with a quotation.",
    es: '¡Gracias por los detalles! He compartido su consulta con nuestro gerente de ventas, quien le contactará por aquí en breve con una cotización.',
    fr: 'Merci pour ces informations ! J’ai transmis votre demande à notre responsable commercial, qui vous contactera ici très rapidement avec un devis.',
    ar: 'شكراً على التفاصيل! لقد أحلت استفسارك إلى مدير المبيعات وسيتواصل معك هنا قريباً بعرض سعر.',
    ru: 'Спасибо за подробности! Я передал ваш запрос менеджеру по продажам — он скоро напишет вам здесь и подготовит предложение.',
    pt: 'Obrigado pelos detalhes! Encaminhei sua consulta ao nosso gerente de vendas, que falará com você por aqui em breve com uma cotação.',
    default: 'Thank you for the details! I have shared your inquiry with our sales manager, who will contact you here shortly.',
  },
  close_c: {
    en: 'Thanks for your interest! For single pieces or small personal orders we mainly serve through our website; for wholesale or custom orders, feel free to message us anytime.',
    es: '¡Gracias por su interés! Para piezas sueltas o pedidos personales pequeños atendemos principalmente a través de nuestra web; para pedidos al por mayor o personalizados, escríbanos cuando quiera.',
    fr: 'Merci de votre intérêt ! Pour les pièces à l’unité ou les petites commandes personnelles, nous servons principalement via notre site ; pour les commandes en gros ou personnalisées, n’hésitez pas à nous écrire.',
    ar: 'شكراً لاهتمامك! للقطع الفردية أو الطلبات الشخصية الصغيرة نخدم بشكل أساسي عبر موقعنا؛ أما لطلبات الجملة أو التخصيص فتواصل معنا في أي وقت.',
    ru: 'Спасибо за интерес! Поштучные и небольшие личные заказы мы обслуживаем в основном через сайт; по оптовым и индивидуальным заказам пишите нам в любое время.',
    pt: 'Obrigado pelo interesse! Para peças avulsas ou pequenos pedidos pessoais atendemos principalmente pelo site; para pedidos no atacado ou personalizados, fale conosco quando quiser.',
    default: 'Thanks for your interest! For single pieces we mainly serve through our website; for wholesale or custom orders, feel free to message us anytime.',
  },
  ask_more: {
    en: 'To help you better, are you buying for wholesale/resale or for personal use? And roughly what quantity do you have in mind?',
    es: 'Para ayudarle mejor, ¿compra al por mayor para revender o para uso personal? ¿Y qué cantidad aproximada tiene en mente?',
    fr: 'Pour mieux vous aider : achetez-vous en gros pour revendre ou pour un usage personnel ? Et quelle quantité envisagez-vous environ ?',
    ar: 'لمساعدتك بشكل أفضل: هل تشتري بالجملة لإعادة البيع أم للاستخدام الشخصي؟ وما الكمية التقريبية التي تفكر فيها؟',
    ru: 'Чтобы помочь вам точнее: вы покупаете оптом для перепродажи или для личного использования? И какое количество примерно рассматриваете?',
    pt: 'Para ajudá-lo melhor: você compra no atacado para revender ou para uso pessoal? E qual quantidade aproximada tem em mente?',
    default: 'Are you buying for wholesale/resale or for personal use? And roughly what quantity do you need?',
  },
};
function pickT(key, lang) {
  return T[key][lang] || T[key].default;
}

// ---------- 槽位与打分 ----------
export function normRole(role) {
  const r = String(role || '').toLowerCase().trim();
  if (!r || r === 'unknown') return 'unknown';
  if (/wholesal|批发|import|进口|distribut|分销|brand|品牌|dealer|dealer|trader|trading/.test(r)) return 'wholesale';
  if (/retail|store|shop|boutique|零售|店/.test(r) && !/online|网店/.test(r)) return 'retailer';
  if (/online|网店|e-?commerce|amazon|shopify/.test(r)) return 'retailer';
  if (/drop|代发/.test(r)) return 'dropship';
  if (/personal|individual|self|own use|myself|自己|个人|自用/.test(r)) return 'personal';
  return 'unknown';
}
function normTimeline(t) {
  const s = String(t || '').toLowerCase().trim();
  if (/lt1m|lt_1m|now|immediate|asap|urgent|week|month|30|1月|尽快|马上|一周/.test(s)) {
    if (/gt3m|3m\+|6 month|next year|半年|明年/.test(s)) return 'gt3m';
    if (/1_3m|1-3|two month|2 month|three month|3 month|2-3|三个月|两三个月/.test(s)) return '1_3m';
    return 'lt1m';
  }
  if (/1_3m|1-3|2 month|3 month|quarter|三个月|季度/.test(s)) return '1_3m';
  if (/gt3m|3m|6 month|half year|半年|明年/.test(s)) return 'gt3m';
  return 'unknown';
}

export function normalizeSlots(raw, prev = {}) {
  const s = { ...prev, ...(raw || {}) };
  const out = {
    market: String(s.market || '').trim(),
    role: normRole(s.role),
    product: String(s.product || '').trim(),
    qty_num: Math.max(0, Math.round(Number(s.qty_num) || 0)),
    custom: s.custom === true ? true : s.custom === false ? false : null,
    timeline: normTimeline(s.timeline),
    business: s.business === true ? true : s.business === false ? false : null,
    notes: String(s.notes || '').slice(0, 300),
  };
  return out;
}

/** 规则打分（确定性），返回 { score, grade, reasons, allCore } */
export function scoreLead(slots, settings = db.allSettings()) {
  const moq = Number(settings.moq) || 30;
  const aMin = Number(settings.a_min_score) || 5.5;
  const s = normalizeSlots(slots);
  let score = 0;
  const reasons = [];

  if (s.role === 'wholesale') { score += 3; reasons.push('批发/品牌/进口类客户 +3'); }
  else if (s.role === 'retailer') { score += 2; reasons.push('零售店 +2'); }
  else if (s.role === 'dropship') { score += 1; reasons.push('一件代发 +1'); }
  else if (s.role === 'personal') { score -= 3; reasons.push('个人自用 -3'); }

  if (s.qty_num >= moq) { score += 3; reasons.push(`数量 ${s.qty_num} ≥ MOQ ${moq} +3`); }
  else if (s.qty_num >= moq * 0.5 && s.qty_num > 0) { score += 1.5; reasons.push(`数量 ${s.qty_num} ≥ MOQ 一半 +1.5`); }
  else if (s.qty_num > 0 && s.qty_num < 10) { score -= 2; reasons.push(`数量仅 ${s.qty_num} -2`); }

  if (s.custom === true) { score += 1.5; reasons.push('需要定制 +1.5'); }
  if (s.timeline === 'lt1m') { score += 1.5; reasons.push('1 个月内要货 +1.5'); }
  else if (s.timeline === '1_3m') { score += 1; reasons.push('1–3 个月要货 +1'); }
  if (s.business === true) { score += 1; reasons.push('有店/网站/公司 +1'); }

  let grade = '';
  if (s.role === 'personal') grade = 'C';
  else if (
    s.role === 'wholesale' &&
    score >= aMin &&
    (s.qty_num >= moq * 0.5 || (s.custom === true && (s.timeline === 'lt1m' || s.timeline === '1_3m')))
  ) grade = 'A';
  else if (score >= 2.5) grade = 'B';
  else if (s.role !== 'unknown') grade = 'C';

  const allCore =
    s.role !== 'unknown' && s.qty_num > 0 && !!s.market && s.custom !== null && s.timeline !== 'unknown';

  return { score: Math.round(score * 10) / 10, grade, reasons, allCore, slots: s };
}

// ---------- 红线过滤 ----------
const LOCATION_WORDS = /hebei|baigou|gaobeidian|baoding|xingtai|河北|白沟|保定|邢台/gi;
const PRICE_RE = /(?:\$|usd|us\$|€|£|¥|rmb|cny)\s?\d|\d+(?:[.,]\d+)?\s*(?:usd|dollars?|bucks|元|rmb|cny|eur|euros?)/i;
const DEPOSIT_RE = /\bdeposit\b|定金|advance payment|提前付款|首付/i;

export function sanitizeReply(text) {
  return String(text || '')
    .replace(LOCATION_WORDS, 'China')
    .replace(/(?:China\s*,\s*){2,}China/gi, 'China')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
export function redlineCheck(text) {
  if (PRICE_RE.test(text)) return { ok: false, reason: 'price' };
  if (DEPOSIT_RE.test(text)) return { ok: false, reason: 'deposit' };
  return { ok: true, reason: '' };
}

// ---------- 提示词 ----------
function buildSystemPrompt(settings, contact, kbCtx) {
  let company = {};
  try { company = JSON.parse(settings.company || '{}'); } catch {}
  const moq = settings.moq || '30';
  return `你是外贸箱包公司 ${company.name || 'Orient Carry'} 的 WhatsApp 询盘初筛助手，负责接待 Facebook 广告点进来的新客户并做首轮筛选。

【公司事实（只说这些，不编造）】
- 公司：${company.name || 'Orient Carry'}，中国箱包生产出口商。地址只说 "China"，绝不提省份、城市或产业带地名。
- 官网：${company.website || 'orientcarry.com'}
- 简介：${company.intro || ''}
- 支持 OEM/ODM：定制 logo（刺绣/丝印/硅胶标/金属牌/织标）、定制包装、贴牌。
- 起订量：${company.moqNote || `MOQ ${moq} pcs per style`}。
- 付款：${company.payment || '100% before shipment'}（绝不说定金/预付款等词）。
- 物流：${company.shipping || 'Worldwide shipping, freight quoted by sales manager'}；不报价、不承诺运费和交期。

【产品目录摘要（不含价格）】
${categoryDigest()}

【本轮相关产品/FAQ 参考】
${kbCtx || '（无）'}

【红线（绝对不能违反）】
1. 绝不报任何具体价格、单价、总价、运费数字、折扣；客户问价时解释"价格取决于数量、定制和目的地，负责人会给他报"。
2. 不承诺交期、不承诺认证、不谈付款折扣；不说定金。
3. 不编造客户没问的优惠或政策；不确定就说"我让负责人确认后回复您"。
4. 不主动发链接、不主动发目录文件。

【对话规则】
1. 用客户的语言回复（跟随客户最近消息的语言：en/es/fr/ar/ru/pt…），口语自然，1–3 句，每条最多问 1 个问题。
2. 先自然回应客户上一句，再问一个还缺的筛选字段。采集顺序：市场/国家 → 角色（批发/零售/代发/个人）→ 想看的品类/款式 → 采购数量 → 是否要定制(logo/包装) → 什么时候要货。
3. 客户已提供的信息直接填入 slots，不重复问。
4. 客户只发 "price? / catalog? / hello" 时：先友好回应，再按顺序问下一个缺失字段，不要连续抛多个问题。
5. 客户用不同语言时，lang 填客户当前使用的语言代码（en/es/fr/ar/ru/pt 等）。
6. 客户明确是批发商/进口商/品牌方/分销商，且数量达到 MOQ 的一半以上或明确要定制+近期要货 → action="handoff"，reply 用客户语言说"已把需求转给负责经理，他很快联系您"。
7. 客户明确是个人自用、或只要 1–2 个 → action="close"，礼貌收尾，可提网站有零售但不要给链接。
8. 信息采集基本完整但不够 A 类 → action="finish"，礼貌收尾说明负责人会跟进。
9. 其他 → action="continue"。

【已采集状态（更新后请完整返回）】
${JSON.stringify(contact.slots || {})}

只输出一个 JSON 对象（不要 markdown 代码块、不要任何解释文字）：
{"reply":"发给客户的文本（客户语言）","lang":"en","slots":{"market":"","role":"wholesale|retailer|dropship|personal|unknown","product":"","qty_num":0,"custom":null,"timeline":"lt1m|1_3m|gt3m|unknown","business":null,"notes":""},"action":"continue|handoff|finish|close","summary":"中文一句话概括这个客户（身份+国家+品类+数量+意图）"}`;
}

function buildMessages(contact, history, settings) {
  const lastIn = [...history].reverse().find((m) => m.dir === 'in');
  const kbCtx = buildKbContext(`${lastIn?.text || ''} ${contact.slots?.product || ''}`, contact.slots || {});
  const system = buildSystemPrompt(settings, contact, kbCtx) + (settings.extra_prompt ? `\n\n【补充规则】\n${settings.extra_prompt}` : '');
  const msgs = [{ role: 'system', content: system }];
  for (const m of history) {
    if (!m.text) continue;
    if (m.dir === 'in') msgs.push({ role: 'user', content: m.text });
    else msgs.push({ role: 'assistant', content: m.text });
  }
  return msgs;
}

// ---------- 主入口 ----------
export async function aiRespond(jid, sendWithPacing) {
  const settings = db.allSettings();
  if (String(settings.ai_global) !== '1') return { skipped: 'global_off' };
  const contact = db.getContact(jid);
  if (!contact || contact.status !== 'ai') return { skipped: 'not_ai' };
  if (contact.bot_turns >= config.ai.maxBotTurns) {
    db.updateContact(jid, { status: 'human', needs_human: 1 });
    return { skipped: 'max_turns' };
  }
  if (db.getOutCountToday() >= config.ai.maxOutPerDay) {
    console.warn('[ai] 今日出站已达上限', config.ai.maxOutPerDay, '跳过', jid);
    return { skipped: 'daily_cap' };
  }

  const history = db.getRecentMessages(jid, 20);
  const messages = buildMessages(contact, history, settings);

  let parsed = null;
  try {
    let raw = await chat(messages, { temperature: 0.6, maxTokens: 900, jsonMode: true });
    parsed = extractJson(raw);
    if (!parsed) {
      console.warn('[ai] 首次输出非 JSON，要求模型纠正一次:', String(raw).slice(0, 120));
      const retryMsgs = [
        ...messages,
        { role: 'assistant', content: String(raw).slice(0, 1500) },
        { role: 'user', content: '只输出要求的那个 JSON 对象，不要任何解释文字、不要 markdown。' },
      ];
      raw = await chat(retryMsgs, { temperature: 0.2, maxTokens: 900, jsonMode: true });
      parsed = extractJson(raw);
      if (!parsed) console.warn('[ai] 模型输出非 JSON，跳过本轮:', String(raw).slice(0, 160));
    }
  } catch (e) {
    console.error('[ai] LLM 调用失败:', e.message);
    return { error: 'llm' };
  }
  if (!parsed || typeof parsed !== 'object') return { skipped: 'bad_json' };

  const lang = String(parsed.lang || contact.lang || 'en').toLowerCase().slice(0, 5) || 'en';
  const lead = scoreLead({ ...(contact.slots || {}), ...(parsed.slots || {}) }, settings);
  const slots = lead.slots;
  const { grade, score, reasons, allCore } = lead;

  let action = ['continue', 'handoff', 'finish', 'close'].includes(parsed.action) ? parsed.action : 'continue';
  let status = contact.status;
  let needsHuman = contact.needs_human || 0;
  let reply = String(parsed.reply || '').trim();

  if (grade === 'A') {
    action = 'handoff';
    status = 'human';
    needsHuman = 1;
    reply = pickT('handoff', lang);
  } else if (grade === 'C' && (action === 'close' || allCore || slots.role === 'personal')) {
    action = 'close';
    status = 'closed';
    needsHuman = 0;
    reply = pickT('close_c', lang);
  } else if (grade === 'B' && allCore) {
    action = 'finish';
    status = 'human';
    needsHuman = 1;
    reply = pickT('handoff', lang);
  } else if (action === 'handoff' || action === 'finish') {
    // 规则未判 A/B 达标，但模型想交人工 → 继续聊
    action = 'continue';
    if (!reply) reply = pickT('ask_more', lang);
  }

  if (!reply) reply = pickT('ask_more', lang);
  reply = sanitizeReply(reply);
  if (action === 'continue') {
    const rl = redlineCheck(reply);
    if (!rl.ok) {
      console.warn(`[ai] 红线拦截(${rl.reason})，改用安全话术:`, reply.slice(0, 80));
      reply = pickT('price_safe', lang);
    }
  }

  // 发送（含真人节奏延迟 + 正在输入）
  let sentId = null;
  try {
    sentId = sendWithPacing ? await sendWithPacing(jid, reply) : await sendFn(jid, reply);
  } catch (e) {
    console.error('[ai] 发送失败:', e.message);
    return { error: 'send' };
  }

  const now = Date.now();
  db.addMessage({
    id: sentId || `ai-${now}-${Math.random().toString(36).slice(2, 8)}`,
    jid, dir: 'out', sender: 'ai', type: 'text', text: reply, ts: now, wa_ts: now,
    meta: JSON.stringify({ grade, score, action }),
  });
  db.updateContact(jid, {
    slots, grade, score,
    summary: String(parsed.summary || contact.summary || '').slice(0, 300),
    lang, status, needs_human: needsHuman,
    bot_turns: contact.bot_turns + 1,
    last_ts: now,
  });
  // 客户跟踪记录：AI 初筛出等级变化 / 转人工 / 收尾时记一笔
  try {
    const gradeChanged = (contact.grade || '') !== (grade || '');
    const statusChanged = (contact.status || '') !== status;
    if (statusChanged && status === 'human') db.addEvent(jid, 'ai', `AI 初筛 ${grade || '-'} 类（${score} 分），已转人工跟进`);
    else if (statusChanged && status === 'closed') db.addEvent(jid, 'ai', `AI 判定 ${grade || 'C'} 类（${score} 分），已礼貌收尾`);
    else if (gradeChanged && grade) db.addEvent(jid, 'ai', `AI 初筛评级：${grade} 类（${score} 分）`);
  } catch {}
  console.log(`[ai] ${jid} → grade=${grade || '-'} score=${score} action=${action} status=${status}`);
  return { grade, score, action, status, reply };
}