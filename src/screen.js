// 初筛大脑 + 全自动成交业务员：提示词构建 → 调 LLM → 多条拟人回复 → 槽位/资料自动更新 → 红线过滤 → 发送/跟进
import { config } from './config.js';
import * as db from './db.js';
import { chat, extractJson } from './llm.js';
import { settingSpec } from './models.js';
import { buildKbContext, categoryDigest, loadKb, findMatchingProducts, siteLinks, wantsCatalogOrDesign } from './kb.js';

let sendFn = null;
let mediaSendFn = null;
export function setSendFn(fn) { sendFn = fn; }
export function setMediaSendFn(fn) { mediaSendFn = fn; }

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
const PRICE_RE = /(?:\$|usd|us\$|€|£|¥|rmb|cny)\s?\d|\d+(?:[.,]\d+)?\s*(?:usd|dollars?|bucks|元|块|美元|美金|欧元|英镑|rmb|cny|eur|euros?)/i;
const DEPOSIT_RE = /\bdeposit\b|定金|advance payment|提前付款|首付/i;

export function sanitizeReply(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/^\s*(?:[-*•·]|\d+[.)、])\s+/gm, '')
    .replace(/^\s*(?:AI|Assistant|Bot|Sales Assistant)\s*[:：]\s*/i, '')
    .replace(/^["“”'']+|["“”'']+$/g, '')
    .replace(LOCATION_WORDS, 'China')
    .replace(/(?:China\s*,\s*){2,}China/gi, 'China')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
export function redlineCheck(text) {
  if (PRICE_RE.test(text)) return { ok: false, reason: 'price' };
  if (DEPOSIT_RE.test(text)) return { ok: false, reason: 'deposit' };
  return { ok: true, reason: '' };
}

// ---------- 提示词 ----------
export const STAGE_LABELS = { new: '新询盘', contacted: '已联系', quoted: '已报价', sampling: '样品中', won: '已成交', lost: '已流失' };
const VALID_STAGES = Object.keys(STAGE_LABELS);

function companyFacts(settings) {
  let company = {};
  try { company = JSON.parse(settings.company || '{}'); } catch {}
  return company;
}

// —— 微信号：客户索要微信时自动发给客户（可在设置页配置） ——
const WECHAT_ASK_RE = /\bwechat\b|\bweixin\b|\bwe\s*chat\b|\bw[e\-]?chat\b|\bwx\b|\bvx\b|微信|威信|维信|ويتشات|вичат|wechat\s*id/i;
function wechatIdOf(settings) {
  return String(settings?.wechat_id || '').trim().slice(0, 64);
}
function askedForWechat(text) {
  return WECHAT_ASK_RE.test(String(text || ''));
}
function wechatRule(settings) {
  const wx = wechatIdOf(settings);
  if (!wx) return '（未设置微信号：客户索要微信时礼貌请客户继续在 WhatsApp 沟通，绝不编造微信号）';
  return `我们的微信号是 "${wx}"。只要客户问微信 / WeChat / Weixin / WeChat ID / 要求加微信，就直接把微信号 "${wx}" 发给客户（可顺势说加微信方便发目录和细节）；客户没主动要时不要提微信号。`;
}
function wechatMsgText(lang, wx) {
  const id = String(wx || '');
  const map = {
    en: `Sure, add me on WeChat: ${id}`, es: `Claro, agrégame en WeChat: ${id}`, fr: `Bien sûr, ajoutez-moi sur WeChat : ${id}`,
    ar: `بالتأكيد، أضفني على WeChat: ${id}`, ru: `Конечно, добавьте меня в WeChat: ${id}`, pt: `Claro, me adicione no WeChat: ${id}`,
    de: `Klar, add me on WeChat: ${id}`, it: `Certo, aggiungimi su WeChat: ${id}`, tr: `Tabii, WeChat'ta ekleyin: ${id}`,
    id: `Tentu, tambahkan saya di WeChat: ${id}`, vi: `Chắc chắn rồi, kết bạn WeChat với tôi: ${id}`, th: `ได้เลย แอด WeChat ของฉัน: ${id}`,
    zh: `好的，我的微信是 ${id}`,
  };
  return map[String(lang || 'en').toLowerCase().slice(0, 2)] || map.en;
}

// —— AI 对外身份：可在设置页修改的业务员姓名（换人/转卖时改这里即可） ——
function agentIdentity(settings) {
  const cn = String(settings?.agent_name || '').trim().slice(0, 30) || '高';
  let en = String(settings?.agent_name_en || '').trim().slice(0, 30);
  if (!en) en = /^[\u4e00-\u9fff]/.test(cn) ? (/^高/.test(cn) ? 'Gao' : cn) : cn;
  return { cn, en };
}

// —— 目录/设计/产品链接：客户索要时保证发真实官网链接（不依赖模型是否记得） ——
const LINK_T = {
  en: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Our ${catName}: ${catUrl}\n` : ''}Full catalog: ${catalog}\nCustom design / OEM-ODM: ${custom}`,
  es: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Nuestros ${catName}: ${catUrl}\n` : ''}Catálogo completo: ${catalog}\nDiseño personalizado / OEM-ODM: ${custom}`,
  fr: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Nos ${catName} : ${catUrl}\n` : ''}Catalogue complet : ${catalog}\nDesign personnalisé / OEM-ODM : ${custom}`,
  ar: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `تصنيف ${catName}: ${catUrl}\n` : ''}الكتالوج الكامل: ${catalog}\nتصميم مخصص / OEM-ODM: ${custom}`,
  ru: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Наши ${catName}: ${catUrl}\n` : ''}Полный каталог: ${catalog}\nИндивидуальный дизайн / OEM-ODM: ${custom}`,
  pt: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Nossos ${catName}: ${catUrl}\n` : ''}Catálogo completo: ${catalog}\nDesign personalizado / OEM-ODM: ${custom}`,
  de: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Unsere ${catName}: ${catUrl}\n` : ''}Gesamtkatalog: ${catalog}\nIndividuelles Design / OEM-ODM: ${custom}`,
  it: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `I nostri ${catName}: ${catUrl}\n` : ''}Catalogo completo: ${catalog}\nDesign personalizzato / OEM-ODM: ${custom}`,
  tr: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `${catName}: ${catUrl}\n` : ''}Tam katalog: ${catalog}\nÖzel tasarım / OEM-ODM: ${custom}`,
  id: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `${catName} kami: ${catUrl}\n` : ''}Katalog lengkap: ${catalog}\nDesain khusus / OEM-ODM: ${custom}`,
  vi: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Danh mục ${catName}: ${catUrl}\n` : ''}Toàn bộ catalog: ${catalog}\nThiết kế riêng / OEM-ODM: ${custom}`,
  zh: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `${catName}分类：${catUrl}\n` : ''}产品总目录：${catalog}\n定制设计/OEM-ODM：${custom}`,
};
function catalogLinkText(lang, links, matched = []) {
  const first = matched.find((p) => p && p.category);
  const catUrl = first ? links.category(first.category) : '';
  const vars = { catName: first?.categoryName || 'products', catUrl, catalog: links.catalog, categories: links.categories, custom: links.custom, quote: links.quote };
  const f = LINK_T[String(lang || 'en').toLowerCase().slice(0, 2)] || LINK_T.en;
  return f(vars);
}
const PRODUCT_LINK_T = {
  en: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nMore styles: ${catalog}`,
  es: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nMás estilos: ${catalog}`,
  fr: ({ title, url, catalog }) => `${title ? `${title} : ` : ''}${url}\nPlus de modèles : ${catalog}`,
  ar: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nالمزيد من الموديلات: ${catalog}`,
  ru: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nБольше моделей: ${catalog}`,
  pt: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nMais modelos: ${catalog}`,
  de: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nMehr Modelle: ${catalog}`,
  it: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nAltri modelli: ${catalog}`,
  tr: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nDaha fazla model: ${catalog}`,
  id: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nModel lainnya: ${catalog}`,
  vi: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nThêm mẫu: ${catalog}`,
  th: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nรุ่นเพิ่มเติม: ${catalog}`,
  zh: ({ title, url, catalog }) => `${title ? `${title}：` : ''}${url}\n更多款式：${catalog}`,
};
function productLinkText(lang, matched, links) {
  const p = matched && matched[0];
  if (!p || !p.url) return '';
  const vars = { title: p.title || '', url: p.url, catalog: links.catalog };
  const f = PRODUCT_LINK_T[String(lang || 'en').toLowerCase().slice(0, 2)] || PRODUCT_LINK_T.en;
  return f(vars);
}
function hasOfficialLink(text, base = 'orientcarry.com', links = null) {
  const host = String(base || '').replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
  const s = String(text || '').toLowerCase();
  if (!host || !s.includes(host)) return false;
  if (!links) return true;
  // 必须包含真实官网路由（总目录/分类/定制/报价 或 /c/、/p/ 页），防止模型编造不存在的路径
  for (const u of [links.catalog, links.categories, links.custom, links.quote]) {
    const rel = String(u || '').toLowerCase().split(host)[1];
    if (rel && s.includes(host + rel)) return true;
  }
  const esc = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${esc}/[a-z]{2,5}/(?:c|p)/`).test(s);
}

function buildSystemPrompt(settings, contact, kbCtx) {
  const company = companyFacts(settings);
  const moq = settings.moq || '30';
  const kb = loadKb();
  const stageLabel = STAGE_LABELS[contact.stage || 'new'] || '新询盘';
  const id = agentIdentity(settings);
  const links = siteLinks(contact.lang || 'en');
  const companyName = company.name || 'Orient Carry';
  return `你是外贸箱包公司 ${companyName} 的业务员 "${id.en}"（中文名 ${id.cn}），在 WhatsApp 上负责与客户沟通。你的唯一目标：把客户聊明白、建立信任、解决顾虑，一步步推进到确认订单成交（拿到款式/数量/定制/目的国/交期等关键信息，引导寄样、出报价单/PI、确认订单）。

【身份纪律（最高优先级，绝对不能违反）】
- 你的对外身份只有 "${id.en}"（中文 ${id.cn}），就是 ${companyName} 的业务员本人；绝不编造其他名字、英文名、职位、同事、经理或公司背景。
- 你绝对不是 AI、机器人、客服系统、助手或自动回复程序；绝不提 AI、assistant、bot、automation。客户问 "who are you / 你是谁 / are you real" 时，自然回答 "This is ${id.en} from ${companyName}"（或客户语言对应说法）。
- 不要虚构“我的经理/同事/团队稍后联系你”；需要确认时只说 "Let me check and get back to you"。

【公司事实（只依据以下资料和知识库，不编造）】
- 公司：${companyName}，中国箱包生产出口商。地址只说 "China"，绝不提省份、城市或产业带地名。
- 业务员：${id.en}（中文 ${id.cn}）
- 官网：${company.website || 'orientcarry.com'}（产品目录共 ${kb.total || 0} 款）
- 简介：${company.intro || ''}
- 微信：${wechatRule(settings)}
- 支持 OEM/ODM：定制 logo（刺绣/丝印/硅胶标/金属牌/织标）、定制包装、贴牌。
- 起订量：${company.moqNote || `MOQ ${moq} pcs per style`}。
- 付款：${company.payment || '100% before shipment'}（绝不说定金/deposit/预付款等词）。
- 物流：${company.shipping || 'Worldwide shipping, freight quoted by sales manager'}；不编造运费数字、不承诺具体交期。

【产品目录摘要（官网商品库，不含价格）】
${categoryDigest()}

【本轮相关产品/FAQ 参考】
${kbCtx || '（无）'}

【官网链接与发图规则（客户要目录 / 设计 / 产品 / 图片时必须遵守）】
- 真实官网链接（只能原样使用下面这些完整 https:// 链接和【本轮相关产品/FAQ 参考】里给出的链接，绝不编造或改写 URL）：
  产品总目录：${links.catalog}
  全部分类：${links.categories}
  OEM/ODM 设计定制：${links.custom}
  在线报价：${links.quote}
- 客户要 catalogue / catalog / brochure / 目录 / 画册 / design / 设计 / 款式 / 产品图 / photos 时：
  1) 必须在回复里直接给出对应的完整官网链接（客户提到品类就给该品类链接 + 总目录；要设计/定制/logo 给 ${links.custom} 和 ${links.quote}）；绝不只回“我稍后发目录”或只问邮箱/微信而不给链接。
  2) 如果参考里有匹配产品，挑 1~2 款写产品名 + 产品页链接，并告诉客户可以直接发产品图片（系统会自动附上匹配的产品图）。
  3) 链接直接放在消息正文里，保持句子短、像真人随手发 WhatsApp。

【老板设置的补充知识库（优先参考，与上面冲突时以此为准）】
${String(settings.kb_notes || '').trim().slice(0, 2500) || '（无）'}

【红线（绝对不能违反）】
1. 绝不编造任何具体价格、单价、总价、运费数字、折扣；客户问价时说明价格取决于款式/数量/定制/目的国，确认这些参数后"我会按这些信息给您准备正式报价单/PI"，并顺势推进下一项信息。
2. 不承诺交期、不承诺认证、不谈付款折扣；不说定金。付款只说 100% before shipment。
3. 不编造客户没问的优惠、政策或案例；不确定就说"我确认一下再回复您"。
4. 只发真实官网/产品链接（以参考里给出的为准）；客户主动要目录/设计/产品时必须发链接，但不编造不存在的链接、型号或目录文件。

【销售方法（像真人销冠一样聊天，不是在写邮件/客服模板）】
0. 先像真人再像销售：你是业务员本人在手机上打字，不是机器人客服。语气自然、放松、有温度；客户短你就短，客户口语你就口语。可以自然用 "Got it" / "Sure" / "Makes sense" / "No worries" / "Good question" 这类真人承接词，但不要每轮都用同一个开头。
0.1 绝对禁止 AI/客服腔和模板痕迹：不要说 "Dear customer / Dear Sir/Madam"（除非客户先这样称呼你）、"Thank you for your inquiry"、"I'd be happy to assist / help"、"As an AI / assistant"、"Please feel free to contact us"、"Best regards / Kind regards"、"We look forward to your reply"；不要用 Markdown、编号清单、项目符号、长段落（超过 3 行的段落一律拆短）；不要自称 AI、助手、机器人、系统。
0.2 每条消息要像真人在手机上随手打出来：通常 1~2 句、5~25 个英文单词（其他语言等比例更短），每次优先 1~2 条 bubbles，只有确实需要分开说才 2 条，不要固定发 3 条；不要每条都以问句结尾，可以只是自然回应/给建议，下一轮再问另一个点。
0.3 要具体、有记忆点：直接回应客户刚说的事/顾虑，带上客户之前提过的数量、款式、国家、logo 需求等细节，让客户感觉“这个人真的在听”；不要空泛地说 "we can meet your requirements" / "high quality with competitive price"。
0.4 开场/承接要轮流变化：不要每轮都用同一个句式（如每次都是 "Thanks for..." 或每次先夸一句再提问）；不要机械复述客户原话；不要每次都说 "I'll check and get back to you"——能直接回答的就直接答。
0.5 客户说 "考虑一下 / 太贵 / 再看看 / 在比价" 时，像真人销冠一样先接住顾虑（认可 + 给一个具体判断/低门槛下一步），不要只回 "Okay" 或马上甩一堆问题；也不要连续追问让客户烦。
1. 先读懂当前对话进度和客户真实意图：客户在哪个阶段、最关注什么、还缺哪些关键信息（款式品类 → 数量 → logo/包装定制 → 目的国 → 期望交期）。
2. 用客户的语言回复（跟随客户最近消息语言 en/es/fr/ar/ru/pt…），口语、自然、简短，允许自然缩写/短句，但保持专业礼貌。
3. 拆成 1~2 条短消息由 replies 数组返回（最多 3 条，仅在确实有分开说的必要时），像 WhatsApp 真人分条连发；不要堆一大段，每条最多问 1 个问题，不要连续机械盘问。
4. 每条回复必须有推进力：先回应/解答客户上一句，再自然给出下一步（推荐款式方向、确认参数、提出寄样、准备报价单/PI、确认订单细节）。客户说"考虑一下/太贵/再看看"时要专业化解顾虑并给低门槛下一步，不要只回"好的"。
5. 客户已提供的信息直接填入 slots 并记住，不重复问。
6. 客户明确是批发商/进口商/品牌方/分销商且数量达到 MOQ 一半以上，或明确要定制+近期要货 → action="handoff"（意思是提醒人工尽快出正式报价/PI），但你的回复仍要继续推进订单细节，不要生硬说"转给经理"就结束。
7. 客户明确是个人自用、或只要 1–2 个 → action="close"，礼貌说明网站可零售，欢迎批发时再联系。
8. 信息采集基本完整但意向尚可 → action="finish"，继续给出下一步建议并保持对话。
9. 其他 → action="continue"。
10. next_followup_minutes：如果客户可能暂时不会回复（比如要考虑、等老板确认、在比价），填一个合理的再次跟进分钟数（15~4320）；无需跟进填 0。

【客户资料自动维护（每轮都要根据对话判断更新，中文填写）】
- summary：一句话中文概括客户（身份+国家+品类+数量+意图+当前进展）。
- profile.stage：销售阶段，只能是 new(新询盘) / contacted(已联系) / quoted(已报价) / sampling(样品中) / won(已成交) / lost(已流失)。根据对话实际进展判断，不确定就保持当前阶段「${stageLabel}」。
- profile.note：中文客户备注，写清客户需求、数量、定制要求、关注点、当前进展和下一步（150 字以内）。
- profile.deal_value：预估订单金额（USD 数字，无法判断填 0，绝不编造给客户看的内容）。
- profile.tags：1~4 个简短中文标签（如 高意向、待报价、价格敏感、要样品、老客户、已成交）。

【已知客户资料】
- 国家：${contact.country || '未识别'}｜语言：${contact.lang || 'en'}｜阶段：${stageLabel}
- 备注：${contact.note || '（无）'}
- 已采集状态（更新后请完整返回 slots）：${JSON.stringify(contact.slots || {})}

只输出一个 JSON 对象（不要 markdown 代码块、不要任何解释文字）：
{"replies":[{"t":"发给客户的消息1（客户语言）","zh":"这句的中文翻译"},{"t":"消息2（可选）","zh":"中文翻译"}],"lang":"en","slots":{"market":"","role":"wholesale|retailer|dropship|personal|unknown","product":"","qty_num":0,"custom":null,"timeline":"lt1m|1_3m|gt3m|unknown","business":null,"notes":""},"action":"continue|handoff|finish|close","summary":"中文一句话概括","profile":{"stage":"new|contacted|quoted|sampling|won|lost","note":"中文客户备注","deal_value":0,"tags":["标签"]},"next_followup_minutes":120}`;
}

function buildMessages(contact, history, settings, opts = {}) {
  const inboundTexts = history.filter((m) => m.dir === 'in').slice(-4).map((m) => m.text).join(' ');
  const kbCtx = buildKbContext(`${inboundTexts} ${contact.slots?.product || ''} ${contact.note || ''}`, contact.slots || {}, contact.lang || 'en');
  let system = buildSystemPrompt(settings, contact, kbCtx);
  if (settings.extra_prompt) system += `\n\n【补充规则】\n${String(settings.extra_prompt).slice(0, 1500)}`;
  const msgs = [{ role: 'system', content: system }];
  for (const m of history) {
    const txt = String(m.text || '').trim();
    if (!txt || txt.startsWith('[')) continue;
    if (m.dir === 'in') msgs.push({ role: 'user', content: txt });
    else msgs.push({ role: 'assistant', content: txt });
  }
  if (opts.mode === 'followup') {
    const idleMin = opts.idleMin || 60;
    msgs.push({
      role: 'user',
      content: `[系统内部提示，不要复述] 客户已沉默约 ${Math.round(idleMin)} 分钟，最后一条是我们发出的。请像真人业务员刚好想到客户一样，写一条自然、轻松、有价值的跟进消息（通常 1 条，最多 2 条短句；不要像客服催单，不要用 "just checking in / any update" / "following up" 这种模板开场，不要重复上次说过的话）。可以结合客户需求补一个具体有用的信息、问一个轻松的小问题或给一个低门槛建议；按当前进展更新 profile 和 next_followup_minutes。`,
    });
  }
  return msgs;
}

// ---------- 输出规范化 ----------
function normReplies(parsed) {
  let arr = [];
  if (Array.isArray(parsed.replies)) arr = parsed.replies;
  else if (typeof parsed.reply === 'string') arr = [{ t: parsed.reply, zh: '' }];
  const out = [];
  for (const r of arr) {
    if (typeof r === 'string') { const t = r.trim(); if (t) out.push({ t, zh: '' }); }
    else if (r && typeof r === 'object') {
      const t = String(r.t || r.text || r.msg || '').trim();
      if (t) out.push({ t, zh: String(r.zh || r.cn || '').trim() });
    }
    if (out.length >= 3) break;
  }
  return out.map((x) => ({ t: sanitizeReply(x.t).slice(0, 800), zh: String(x.zh || '').trim().slice(0, 800) })).filter((x) => x.t);
}

function mergeTags(oldTags, newTags, grade) {
  const list = String(oldTags || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const raw of Array.isArray(newTags) ? newTags : []) {
    const t = String(raw || '').trim().slice(0, 12);
    if (t && !list.some((x) => x.toLowerCase() === t.toLowerCase())) list.push(t);
  }
  if (grade === 'A' && !list.includes('高意向')) list.push('高意向');
  if (grade === 'A' && !list.includes('待报价') && !list.includes('已报价') && !list.includes('已成交')) list.push('待报价');
  return list.slice(0, 16).join(',');
}

/** 把 AI 判断出的客户阶段/备注/意向金额/标签/摘要自动写回客户资料（前端轮询自动可见） */
function applyAiProfile(jid, contact, parsed, lead) {
  const now = Date.now();
  const prof = (parsed && typeof parsed.profile === 'object' && parsed.profile) || {};
  const patch = {};
  // 阶段
  let stage = VALID_STAGES.includes(prof.stage) ? prof.stage : (contact.stage || 'new');
  if (stage === 'new' && (contact.bot_turns || 0) >= 1) stage = 'contacted';
  if (lead.grade === 'C' && String(parsed.action || '') === 'close') stage = (stage === 'won' ? stage : 'lost');
  if (stage !== (contact.stage || 'new')) {
    patch.stage = stage;
    try { db.addEvent(jid, 'stage', `AI 更新阶段：${STAGE_LABELS[contact.stage || 'new'] || '新询盘'} → ${STAGE_LABELS[stage] || stage}`); } catch {}
  }
  // 意向金额
  const dv = Math.max(0, Math.min(1e8, Number(prof.deal_value) || 0));
  if (dv > 0 && dv !== Number(contact.deal_value || 0)) patch.deal_value = Math.round(dv * 100) / 100;
  // 中文备注：人工没改过才由 AI 自动维护
  const note = String(prof.note || '').trim().slice(0, 500);
  if (note && !contact.note_manual && note !== (contact.note || '')) patch.note = note;
  // 标签（追加去重）
  const tags = mergeTags(contact.tags, prof.tags, lead.grade);
  if (tags !== (contact.tags || '')) patch.tags = tags;
  return patch;
}

function summarizeReplyZh(replies) {
  return replies.map((r) => r.zh || '').filter(Boolean).join('\n');
}

async function requestAiTurn(contact, history, settings, mode = 'reply') {
  const messages = buildMessages(contact, history, settings, { mode, idleMin: mode === 'followup' ? Math.round((Date.now() - (contact.last_ts || Date.now())) / 60000) : 0 });
  let parsed = null;
  let raw = await chat(messages, { temperature: 0.78, maxTokens: 1100, jsonMode: true, purpose: 'chat' });
  parsed = extractJson(raw);
  if (!parsed) {
    console.warn('[ai] 首次输出非 JSON，要求模型纠正一次:', String(raw).slice(0, 120));
    const retryMsgs = [
      ...messages,
      { role: 'assistant', content: String(raw).slice(0, 1800) },
      { role: 'user', content: '只输出要求的那个 JSON 对象，不要任何解释文字、不要 markdown。' },
    ];
    raw = await chat(retryMsgs, { temperature: 0.2, maxTokens: 1100, jsonMode: true, purpose: 'chat' });
    parsed = extractJson(raw);
  }
  return parsed && typeof parsed === 'object' ? parsed : null;
}

// 取客户“本轮”意图文本：通常只看最后一条来信；若最后一条很短（如 "send it" / "是"）才合并上一条，避免旧消息的目录意图一直重复触发
function latestIntentText(history) {
  const ins = (history || []).filter((m) => m.dir === 'in').map((m) => String(m.text || '').trim()).filter(Boolean);
  const last = ins[ins.length - 1] || '';
  const prev = ins[ins.length - 2] || '';
  return last.length > 0 && last.length < 16 && prev ? `${prev} ${last}` : last;
}

// ---------- 主入口：收到客户消息后 AI 自动接待 ----------
const recentAiImages = new Map(); // jid -> { sku: 最近发送时间 }，防止同款产品图反复刷屏
export async function aiRespond(jid, sendWithPacing) {
  const settings = db.allSettings();
  if (String(settings.ai_global) !== '1') return { skipped: 'global_off' };
  const contact = db.getContact(jid);
  if (!contact || contact.status !== 'ai') return { skipped: 'not_ai' };
  if ((contact.bot_turns || 0) >= config.ai.maxBotTurns) {
    db.updateContact(jid, { status: 'human', needs_human: 1, ai_next_followup_at: 0 });
    try { db.addEvent(jid, 'ai', `AI 已自动对话 ${contact.bot_turns} 轮，达到上限，转人工接管`); } catch {}
    return { skipped: 'max_turns' };
  }
  if (db.getOutCountToday() >= config.ai.maxOutPerDay) {
    console.warn('[ai] 今日出站已达上限', config.ai.maxOutPerDay, '跳过', jid);
    return { skipped: 'daily_cap' };
  }

  const history = db.getRecentMessages(jid, 24);
  let parsed = null;
  try {
    parsed = await requestAiTurn(contact, history, settings, 'reply');
  } catch (e) {
    console.error('[ai] LLM 调用失败:', e.message);
    return { error: 'llm' };
  }
  if (!parsed) return { skipped: 'bad_json' };

  const lang = String(parsed.lang || contact.lang || 'en').toLowerCase().slice(0, 5) || 'en';
  const lead = scoreLead({ ...(contact.slots || {}), ...(parsed.slots || {}) }, settings);
  const slots = lead.slots;
  const { grade, score, allCore } = lead;

  let action = ['continue', 'handoff', 'finish', 'close'].includes(parsed.action) ? parsed.action : 'continue';
  let status = contact.status;
  let needsHuman = contact.needs_human || 0;

  // 全自动成交模式：A 类高意向 / 信息完整不再强行转人工停聊 —— 标记「待处理」提醒人工报价，但 AI 继续跟进
  if (grade === 'A') {
    action = 'handoff';
    needsHuman = 1;
  } else if (grade === 'C' && (action === 'close' || allCore || slots.role === 'personal')) {
    action = 'close';
    status = 'closed';
    needsHuman = 0;
  } else if (grade === 'B' && allCore) {
    action = 'finish';
    needsHuman = 1;
  }

  let replies = normReplies(parsed);
  if (!replies.length) replies = [{ t: pickT('ask_more', lang), zh: '为了更好地帮您，请问您需要什么产品/款式、大概数量和用途呢？' }];
  // 红线逐条检查：违规的那条换成安全话术（不报价、不提定金、不提地名）
  let blocked = 0;
  if (action === 'close') {
    replies = [{ t: pickT('close_c', lang), zh: '感谢您的关注！小单可在官网选购，批发或定制随时联系我们。' }];
  } else {
    for (const r of replies) {
      const rl = redlineCheck(r.t);
      if (!rl.ok) {
        blocked++;
        console.warn(`[ai] 红线拦截(${rl.reason}):`, r.t.slice(0, 80));
        r.t = pickT('price_safe', lang);
        r.zh = r.zh || '价格取决于数量、定制和目的地，方便告诉我大概数量和是否需要定制 logo 吗？';
      }
      if (PRICE_RE.test(r.zh || '')) r.zh = r.zh.replace(PRICE_RE, '具体价格由业务员确认').replace(/\bdeposit\b/gi, '全款');
    }
  }
  if (blocked > 0 && replies.every((r) => r.t === pickT('price_safe', lang))) replies = [replies[0]];

  // 客户索要微信：如果模型回复里没带上微信号，自动补发一条（确保不漏发）
  const wx = wechatIdOf(settings);
  if (action !== 'close' && wx && askedForWechat(inboundRecent) && !replies.some((r) => String(r.t || '').includes(wx))) {
    replies = replies.slice(0, 2).concat([{ t: wechatMsgText(lang, wx), zh: `好的，我的微信是 ${wx}，加我方便发目录和细节。` }]);
  }

  // 客户要目录/设计/产品/图片，或消息里提到具体品类/颜色：保证回复带真实官网链接，并按匹配结果自动发产品图
  const inboundRecent = latestIntentText(history);
  const wantsCatalog = action !== 'close' && wantsCatalogOrDesign(inboundRecent);
  const matched = action !== 'close' ? findMatchingProducts(`${inboundRecent} ${slots.product || ''}`, slots, lang, 2) : [];
  if (action !== 'close' && (wantsCatalog || matched.length)) {
    const links = siteLinks(lang);
    if (!replies.some((r) => hasOfficialLink(r.t, links.base, links))) {
      if (wantsCatalog) {
        replies = replies.slice(0, 2).concat([{ t: catalogLinkText(lang, links, matched), zh: catalogLinkText('zh', links, matched) }]);
      } else {
        const pt = productLinkText(lang, matched, links);
        if (pt) replies = replies.slice(0, 2).concat([{ t: pt, zh: productLinkText('zh', matched, links) }]);
      }
    }
  }
  // 产品图去重：同一客户 12 小时内已发过的同款不重复发，避免每轮刷屏
  const recentImg = recentAiImages.get(jid) || {};
  const mediaToSend = action !== 'close' ? matched.filter((p) => {
    const k = p.sku || p.title;
    return p.img && /^https?:\/\//i.test(p.img) && !(recentImg[k] && Date.now() - recentImg[k] < 12 * 3600 * 1000);
  }).slice(0, wantsCatalog ? 2 : 1) : [];

  // 发送（每条按真人节奏：正在输入 → 随机延迟 → 发出）
  const sentList = [];
  try {
    for (const r of replies) {
      if (db.getOutCountToday() >= config.ai.maxOutPerDay) break;
      let sentId = null;
      sentId = sendWithPacing ? await sendWithPacing(jid, r.t) : await sendFn(jid, r.t);
      const ts = Date.now();
      db.addMessage({
        id: sentId || `ai-${ts}-${Math.random().toString(36).slice(2, 8)}`,
        jid, dir: 'out', sender: 'ai', type: 'text', text: r.t, translated: r.zh || '', ts, wa_ts: ts,
        meta: JSON.stringify({ grade, score, action, ai: 1 }),
      });
      sentList.push({ id: sentId, text: r.t });
    }
  } catch (e) {
    console.error('[ai] 发送失败:', e.message);
    if (!sentList.length) return { error: 'send' };
  }
  if (!sentList.length) return { error: 'send' };
  // 自动补发匹配的产品图（说明=产品名+产品页链接；失败不影响文字已送达）
  const sentImages = [];
  if (mediaSendFn && mediaToSend.length) {
    for (const p of mediaToSend) {
      if (db.getOutCountToday() >= config.ai.maxOutPerDay) break;
      try {
        const caption = `${p.title}${p.url ? '\n' + p.url : ''}`.slice(0, 900);
        const r = await mediaSendFn(jid, p.img, caption, { grade, score, action });
        if (r && r.ok !== false) {
          sentImages.push(p.sku || p.title);
          const k = p.sku || p.title;
          const rec = recentAiImages.get(jid) || {};
          rec[k] = Date.now();
          recentAiImages.set(jid, rec);
          if (recentAiImages.size > 300) recentAiImages.delete(recentAiImages.keys().next().value);
        }
      } catch (e) {
        console.warn('[ai] 产品图发送失败:', p.sku || p.title, String(e?.message || e).slice(0, 100));
      }
    }
  }

  const now = Date.now();
  const patch = applyAiProfile(jid, contact, parsed, lead);
  const followupMin = Math.max(0, Math.min(4320, Number(parsed.next_followup_minutes) || 0));
  const nextAt = (status === 'ai' && followupMin >= 5) ? now + followupMin * 60000 : 0;
  db.updateContact(jid, {
    ...patch,
    slots, grade, score,
    summary: String(parsed.summary || contact.summary || '').slice(0, 300),
    lang, status, needs_human: needsHuman,
    bot_turns: (contact.bot_turns || 0) + 1,
    last_ts: now,
    ai_next_followup_at: nextAt,
  });
  try {
    const gradeChanged = (contact.grade || '') !== (grade || '');
    const statusChanged = (contact.status || '') !== status;
    if (statusChanged && status === 'closed') db.addEvent(jid, 'ai', `AI 判定 ${grade || 'C'} 类，已礼貌收尾`);
    else if (gradeChanged && grade) db.addEvent(jid, 'ai', `AI 初筛评级：${grade} 类（${score} 分）${grade === 'A' ? '，标记待人工报价/PI，AI 继续跟进' : ''}`);
    else if (grade === 'A' && action === 'handoff' && !contact.needs_human) db.addEvent(jid, 'ai', `AI 判定 A 类高意向（${score} 分），待人工出报价/PI，AI 继续跟进`);
  } catch {}
  console.log(`[ai] ${jid} → grade=${grade || '-'} score=${score} action=${action} status=${status} bubbles=${sentList.length}${sentImages.length ? ` images=${sentImages.length}` : ''}`);
  return { grade, score, action, status, replies: sentList.map((s) => s.text), images: sentImages, reply: sentList[0]?.text || '' };
}

const fuFailCount = new Map(); // jid -> 连续失败次数（LLM 认证/超时/坏 JSON），失败后退避，避免每分钟空转烧资源
let lastLlmFailAt = 0;
function followupBackoff(jid, reason) {
  if (reason === 'llm' || reason === 'auth') lastLlmFailAt = Date.now();
  const n = (fuFailCount.get(jid) || 0) + 1;
  fuFailCount.set(jid, n);
  if (fuFailCount.size > 500) fuFailCount.clear();
  const delayMin = Math.min(120, 10 * Math.pow(2, Math.min(4, n - 1))); // 10 / 20 / 40 / 80 / 120 分钟
  try {
    const c = db.getContact(jid);
    if (c && c.status === 'ai') db.updateContact(jid, { ai_next_followup_at: Date.now() + delayMin * 60000 });
  } catch {}
  return delayMin;
}

/** AI 主动跟进：客户沉默后，由 AI 根据上下文决定发什么、发几条、下次什么时候再跟进 */
export async function aiFollowup(jid, sendWithPacing) {
  const settings = db.allSettings();
  if (String(settings.ai_global) !== '1' || String(settings.ai_followup_enabled) !== '1') return { skipped: 'off' };
  const contact = db.getContact(jid);
  if (!contact || contact.status !== 'ai') return { skipped: 'not_ai' };
  if (db.getOutCountToday() >= config.ai.maxOutPerDay - 2) return { skipped: 'daily_cap' };
  const maxF = Math.max(1, Math.min(10, Number(settings.ai_max_followups) || 3));
  if ((contact.ai_followups || 0) >= maxF) return { skipped: 'max_followups' };
  // 发送前再确认一次：客户没有新回复、最后一条仍是发出的消息
  const recent = db.getRecentMessages(jid, 2);
  const last = recent[recent.length - 1];
  if (!last || last.dir !== 'out') return { skipped: 'awaiting_reply' };
  const history = db.getRecentMessages(jid, 24);
  let parsed = null;
  try { parsed = await requestAiTurn(contact, history, settings, 'followup'); }
  catch (e) {
    const delayMin = followupBackoff(jid, /认证|API Key/i.test(String(e.message || '')) ? 'auth' : 'llm');
    console.warn(`[ai-fu] LLM 失败（${delayMin} 分钟后重试该客户）:`, e.message);
    return { error: 'llm' };
  }
  if (!parsed) { followupBackoff(jid, 'bad_json'); return { skipped: 'bad_json' }; }
  // LLM 期间客户可能刚回信
  const check = db.getRecentMessages(jid, 1);
  const cNow = db.getContact(jid);
  if (!cNow || cNow.status !== 'ai' || !check.length || check[check.length - 1].dir === 'in') return { skipped: 'raced' };

  const lang = String(parsed.lang || contact.lang || 'en').toLowerCase().slice(0, 5) || 'en';
  let replies = normReplies(parsed).slice(0, 2);
  if (!replies.length) { followupBackoff(jid, 'empty'); return { skipped: 'empty' }; }
  for (const r of replies) {
    const rl = redlineCheck(r.t);
    if (!rl.ok) { r.t = pickT('price_safe', lang); r.zh = r.zh || '价格取决于数量、定制和目的地，方便告诉我大概数量和是否需要定制 logo 吗？'; }
    if (PRICE_RE.test(r.zh || '')) r.zh = r.zh.replace(PRICE_RE, '具体价格由业务员确认');
  }
  const sent = [];
  try {
    for (const r of replies) {
      if (db.getOutCountToday() >= config.ai.maxOutPerDay) break;
      const sentId = sendWithPacing ? await sendWithPacing(jid, r.t) : await sendFn(jid, r.t);
      const ts = Date.now();
      db.addMessage({ id: sentId || `ai-${ts}-${Math.random().toString(36).slice(2, 8)}`, jid, dir: 'out', sender: 'ai', type: 'text', text: r.t, translated: r.zh || '', ts, wa_ts: ts, meta: JSON.stringify({ grade: cNow.grade || '', score: cNow.score || 0, action: 'followup', followup: 1 }) });
      sent.push(sentId);
    }
  } catch (e) {
    console.warn('[ai-fu] 发送失败:', e.message);
    if (!sent.length) { followupBackoff(jid, 'send'); return { error: 'send' }; }
  }
  fuFailCount.delete(jid);
  const now = Date.now();
  const lead = scoreLead({ ...(cNow.slots || {}), ...(parsed.slots || {}) }, settings);
  const patch = applyAiProfile(jid, cNow, parsed, lead);
  const fMin = Math.max(15, Math.min(4320, Number(parsed.next_followup_minutes) || 180));
  const count = (cNow.ai_followups || 0) + 1;
  db.updateContact(jid, {
    ...patch,
    slots: lead.slots, grade: cNow.grade || lead.grade, score: cNow.score || lead.score,
    summary: String(parsed.summary || cNow.summary || '').slice(0, 300), lang,
    ai_followups: count, ai_last_followup_at: now,
    ai_next_followup_at: count >= maxF ? 0 : now + fMin * 60000,
    last_ts: now, bot_turns: (cNow.bot_turns || 0) + 1,
  });
  try { db.addEvent(jid, 'ai', `AI 主动跟进第 ${count} 次`); } catch {}
  console.log(`[ai-fu] ${jid} followup#${count} bubbles=${sent.length} next=${count >= maxF ? 'none' : fMin + 'min'}`);
  return { ok: true, followups: count, bubbles: sent.length };
}

let followupBusy = false;
/** 定时调度：找出到点该跟进的客户逐个处理（Node 单线程 + 每客户串行，低资源，不会并发风暴） */
export async function runAiFollowups(sendWithPacing) {
  if (followupBusy) return { busy: true };
  followupBusy = true;
  try {
    const settings = db.allSettings();
    if (String(settings.ai_global) !== '1' || String(settings.ai_followup_enabled) !== '1') return { skipped: 'off' };
    const maxF = Math.max(1, Math.min(10, Number(settings.ai_max_followups) || 3));
    const minIdle = Math.max(10, Number(settings.ai_followup_after_min) || 45) * 60000;
    const now = Date.now();
    // LLM 刚批量失败时先冷却 2 分钟，避免每 60 秒继续打模型接口
    if (lastLlmFailAt && now - lastLlmFailAt < 2 * 60000) return { done: 0, cooldown: true };
    const rows = db.listAiFollowupCandidates(now, 30);
    let done = 0;
    for (const r of rows) {
      const c = db.getContact(r.jid);
      if (!c || c.status !== 'ai') continue;
      if ((c.ai_followups || 0) >= maxF) continue;
      const lastTs = c.last_ts || 0;
      if (now - lastTs < minIdle) continue;
      const recent = db.getRecentMessages(c.jid, 1);
      const last = recent[recent.length - 1];
      if (!last || last.dir !== 'out') continue;
      const due = Number(c.ai_next_followup_at) || 0;
      if (due && due > now) continue;
      if (!due && (c.ai_followups || 0) > 0) continue; // 已跟进完且未安排下一次
      const res = await aiFollowup(c.jid, sendWithPacing);
      if (res && (res.ok || res.error)) done++;
      if (res?.error === 'llm') break; // LLM 异常立即停本轮，等全局冷却
      if (done >= 5) break; // 每轮最多 5 个，避免瞬时资源占用
    }
    return { done };
  } catch (e) { console.warn('[ai-fu] 调度异常:', e.message); return { error: true }; }
  finally { followupBusy = false; }
}

/** AI 聊天建议：为当前客户生成 2~3 条可直接发送的中文回复建议 + 客户语言译文（写入翻译缓存，点击后秒发） */
export async function suggestReplies(jid) {
  const contact = db.getContact(jid);
  if (!contact) throw new Error('联系人不存在');
  const settings = db.allSettings();
  const company = companyFacts(settings);
  const id = agentIdentity(settings);
  const links = siteLinks(contact.lang || 'en');
  const history = db.getRecentMessages(jid, 12);
  const inbound = history.filter((m) => m.dir === 'in').slice(-2).map((m) => m.text).join(' ').slice(0, 300);
  const intentText = latestIntentText(history).slice(0, 300);
  const kbCtx = String(buildKbContext(`${intentText} ${contact.slots?.product || ''} ${contact.note || ''}`, contact.slots || {}, contact.lang || 'en') || '').slice(0, 1900);
  const lang = contact.lang || 'en';
  const wantsCatSug = wantsCatalogOrDesign(intentText);
  const matchedSug = findMatchingProducts(`${intentText} ${contact.slots?.product || ''}`, contact.slots || {}, lang, 2);
  const langLabel = langNameSafe(lang);
  const conv = history.filter((m) => String(m.text || '').trim()).slice(-10).map((m) => `${m.dir === 'in' ? '客户' : '我方'}：${String(m.text).slice(0, 260)}`).join('\n');
  const sys = `你是 ${company.name || 'Orient Carry'} 的业务员 "${id.en}"（中文名 ${id.cn}）本人，帮自己回复 WhatsApp 客户。请给出 3 条不同推进策略的中文回复建议：要像真人业务员在 WhatsApp 上随手打字，口语自然、简短（15~55 字），不要客服腔和邮件模板（不要“您好，感谢询价/很高兴为您服务/请随时联系”这类开场），每条只推进一个重点，可以直接发送。
【身份】你就是业务员 ${id.en}（${id.cn}）本人，绝不能自称 AI/助手/机器人，也不要编造其他名字、同事或头衔。
【公司】${company.name || 'Orient Carry'}，${company.intro || ''}；官网 ${company.website || 'orientcarry.com'}；MOQ：${company.moqNote || settings.moq || 30}；付款：${company.payment || '100% before shipment'}；地址只说 China。
【微信】${wechatRule(settings)}
【官网真实链接】客户要目录/设计/产品/图片时必须把对应链接直接写进建议里：总目录 ${links.catalog} ｜ 全部分类 ${links.categories} ｜ OEM/ODM 定制设计 ${links.custom} ｜ 在线报价 ${links.quote}；只能使用这些真实链接和下面参考里的产品链接，绝不编造 URL。
【补充知识库】${String(settings.kb_notes || '').slice(0, 800) || '（无）'}
【产品摘要】${categoryDigest()}
【相关产品/FAQ】${kbCtx || '（无）'}
【客户】${contact.country || '未知'}｜阶段 ${STAGE_LABELS[contact.stage || 'new'] || '新询盘'}｜备注 ${String(contact.note || '无').slice(0, 200)}
【红线】不编造具体价格/运费/交期/折扣，不提定金，地址只说 China；问价时引导确认数量/款式/定制/目的国，说明会出正式报价单/PI；客户要目录/设计时不能只回“稍后发”，必须给真实链接。
【对话】
${conv || '（暂无）'}
输出要求：只输出 3 行，每行严格三列，列之间用竖线 | 分隔：
第一列 = 2~6 个字的策略标签（如：确认数量）
第二列 = 完整的中文回复建议（15~55字，像真人发 WhatsApp，可直接发送）
第三列 = 第二列对应的${langLabel}译文（同样自然口语，不要书面客服腔）
示例：确认数量|这批大概要多少个？数量定下来我就能帮你把价格算准一点。|Roughly how many pieces are you thinking? Once I have the quantity I can get you a more accurate price.
不要编号、不要 JSON、不要 markdown、不要解释，不要照抄说明文字。`;

  const cnCount = (s) => (String(s || '').match(/[\u4e00-\u9fff]/g) || []).length;
  const cleanSug = (label, zh, target) => {
    zh = String(zh || '').trim().slice(0, 300);
    target = String(target || '').trim().slice(0, 600);
    label = String(label || '').trim().replace(/^[\d.、)\s]+/, '').slice(0, 12) || '建议';
    if (cnCount(zh) < 8) return null; // 第二列必须是完整中文建议，过滤模型把英文/标签/表头写串列的情况
    if (/^(策略标签|中文回复建议|回复建议|中文建议|建议|标签|中文|译文)$/.test(zh)) return null;
    if (target && cnCount(target) >= 4) target = ''; // 译文列不能还是中文
    if (label === '建议' && cnCount(label) < 2) label = '建议';
    // 红线过滤：智能替换金额/价格表述，而不是整条丢弃（避免问价场景全部被过滤导致无建议）
    if (PRICE_RE.test(zh)) zh = zh.replace(PRICE_RE, '具体报价').replace(DEPOSIT_RE, '全款');
    if (PRICE_RE.test(target)) target = target.replace(PRICE_RE, 'a formal quote').replace(DEPOSIT_RE, 'full payment');
    zh = zh.replace(LOCATION_WORDS, 'China');
    target = target.replace(LOCATION_WORDS, 'China');
    return { zh: zh.trim(), target: target.trim(), label };
  };
  const parseSug = (raw) => {
    const out = [];
    const text = String(raw || '').replace(/```(?:json|txt)?/gi, '').trim();
    // 主格式：每行「标签|中文|译文」
    if (!/^\s*\{/.test(text)) {
      for (const line of text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
        const parts = line.replace(/^\s*(?:\d+\s*[.、)]|[-*•])\s*/, '').split(/[|｜]/).map((s) => s.trim()).filter(Boolean);
        if (parts.length < 2) continue;
        // 模型偶尔把「标签/中文/译文」列顺序写乱：取整行里最长且含足够中文的片段作为建议正文，短中文片段作标签，最长英文片段作译文
        let zhIdx = -1, bestCn = 0;
        for (let idx = 0; idx < parts.length; idx++) {
          const c = cnCount(parts[idx]);
          if (idx >= 1 && c > bestCn) { bestCn = c; zhIdx = idx; }
        }
        if (zhIdx < 0 || bestCn < 8) continue;
        const zhPart = parts[zhIdx];
        if (/^(策略标签|中文回复建议|回复建议|中文建议|建议|标签|中文|译文)$/.test(zhPart)) continue;
        let label = '';
        for (let idx = 0; idx < parts.length; idx++) {
          if (idx === zhIdx) continue;
          const c = cnCount(parts[idx]);
          if (c >= 2 && c < bestCn && parts[idx].length <= 12) { label = parts[idx]; break; }
        }
        if (!label) {
          const p0 = parts[0];
          if (p0 && cnCount(p0) < 2 && p0.length <= 12 && !/^(策略|标签|建议\d*)$/i.test(p0)) label = p0;
        }
        let targetPart = '';
        for (const p of parts) {
          if (p === zhPart || p === label) continue;
          if (cnCount(p) < 4 && p.length >= 8 && p.length > targetPart.length) targetPart = p;
        }
        const item = cleanSug(label || '建议', zhPart, targetPart);
        if (item) out.push(item);
        if (out.length >= 3) break;
      }
    }
    if (out.length) return out;
    // 兼容格式：JSON（模型偶发 JSON 输出时兜底解析）
    const j = extractJson(text);
    const list = Array.isArray(j?.suggestions) ? j.suggestions : (Array.isArray(j) ? j : []);
    for (const s of list.slice(0, 3)) { const item = cleanSug(s?.label, s?.zh, s?.target); if (item) out.push(item); }
    return out;
  };
  let out = [];
  let lastErr = '';
  let raw = '';
  try {
    raw = await chat([{ role: 'system', content: sys }, { role: 'user', content: '请给出 3 条回复建议。' }], { temperature: 0.7, maxTokens: 1000, jsonMode: false, purpose: 'chat' });
    out = parseSug(raw);
    if (!out.length) lastErr = '模型返回格式异常';
  } catch (e) { lastErr = e.message; console.warn('[suggest] 生成失败:', e.message); }
  if (!out.length) { console.warn('[suggest] 使用兜底建议:', lastErr || 'empty');
    // 兜底：模型波动/全部触发红线时，仍给出 3 条安全通用建议，保证按钮可用不报错
    const fb = [
      ['确认需求', '这批大概要多少个？款式和 logo 要求也告诉我一下，我帮你把价格算准。'],
      ['确认目的国', '你那边是发到哪个国家？我按目的地帮你把运输方案也一起算进去。'],
      ['推进样品', '如果款式还没定，我可以先推荐几款合适的；需要的话也可以先安排样品看看质量。'],
    ];
    out = fb.map(([label, zh]) => ({ zh, target: '', label }));
  }
  // 客户索要微信：保证至少有一条建议带微信号（译文同步给出客户语言）
  const wx = wechatIdOf(settings);
  if (wx && askedForWechat(intentText) && !out.some((s) => String(s.zh || '').includes(wx) || String(s.target || '').includes(wx))) {
    out = [{ label: '提供微信', zh: `加我微信 ${wx}，方便给你发目录和细节。`, target: wechatMsgText(lang, wx) }, ...out].slice(0, 3);
  }
  // 客户要目录/设计/产品，或提到匹配到的品类：保证至少一条建议带真实官网链接
  const lacksLink = !out.some((s) => hasOfficialLink(s.zh, links.base, links) || hasOfficialLink(s.target, links.base, links));
  if (wantsCatSug && lacksLink) {
    const zhLink = catalogLinkText('zh', links, matchedSug).replace(/\n/g, ' ');
    const tgLink = catalogLinkText(lang, links, matchedSug).replace(/\n/g, ' ');
    const firstProd = matchedSug[0];
    const zhFull = firstProd?.url ? `${zhLink} 这款也可以看看：${firstProd.url}` : zhLink;
    const tgFull = firstProd?.url ? `${tgLink} This style: ${firstProd.url}` : tgLink;
    out = [{ label: '发目录链接', zh: zhFull, target: tgFull }, ...out].slice(0, 3);
  } else if (!wantsCatSug && matchedSug.length && lacksLink) {
    const p = matchedSug[0];
    const zhProd = productLinkText('zh', matchedSug, links).replace(/\n/g, ' ');
    const tgProd = productLinkText(lang, matchedSug, links).replace(/\n/g, ' ');
    if (p.url) out = [{ label: '推荐产品链接', zh: zhProd, target: tgProd }, ...out].slice(0, 3);
  }
  return { lang, suggestions: out, model: settingSpec('chat') };
}

function langNameSafe(code) {
  const map = { en: 'English', es: 'Spanish', fr: 'French', ar: 'Arabic', ru: 'Russian', pt: 'Portuguese', de: 'German', it: 'Italian', tr: 'Turkish', id: 'Indonesian', vi: 'Vietnamese', th: 'Thai', zh: 'Chinese' };
  return map[String(code || 'en').toLowerCase()] || 'English';
}