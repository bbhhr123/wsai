// 沉默跟进硬守卫（纯函数，便于单测与跨模块复用）
// 目标：客户约定以后再聊 / 明确拒绝 / 人工已回复时，绝不自动沉默跟进；未约定时严格按设置的间隔与累计上限执行，达上限永久停止。

export const FOLLOWUP_LIMITS = {
  /** 首次自动跟进的最短沉默时间（分钟，硬下限，防止误填 0/负数） */
  MIN_IDLE_MIN: 15,
  /** 默认首次沉默跟进时间（分钟） */
  DEFAULT_IDLE_MIN: 180,
  /** 硬上限：单次沉默等待最多 24 小时 */
  MAX_IDLE_MIN: 1440,
};

function normText(text) {
  return String(text || '')
    .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
    .replace(/[ \t]+/g, ' ')
    .trim();
}

const STOP_PATTERNS = [
  /^(?:please\s+)?(?:stop(?:\s+sending)?|opt\s*out|unsubscribe)(?:\s+please)?[\s.!?,。！]*$/im,
  /(?:no\s+(?:me\s+)?(?:contactes?|escribas?|env[ií]es?\s+(?:más\s+)?mensajes)|deja\s+de\s+(?:escribirme|enviarme\s+mensajes)|لا\s+(?:ترسل\s+لي\s+(?:المزيد\s+من\s+)?(?:الرسائل|رسائل)|تتواصل\s+معي))/i,
  // 只拦截“停止联系/拒聊”的全局表达；"no need for samples"、"don't send a catalog" 属于局部拒绝，不能判停联（v0.7.40）
  /\b(?:stop\s+(?:messaging|sending\s+(?:me\s+)?(?:any\s+)?(?:more\s+)?(?:messages?|texts?|anything|whatsapps?)|texting|contacting|following(?:\s+up)?|whatsapp(?:ing)?)|don'?t\s+(?:message|text|contact|disturb)\s+me|do\s+not\s+(?:message|text|contact|disturb)\s+me|(?:don'?t|do\s+not)\s+send\s+(?:me\s+)?(?:any\s+)?(?:more\s+)?(?:messages?|texts?|follow[-\s]?ups?|whatsapps?)|(?:don'?t|do\s+not)\s+send\s+(?:me\s+)?anything|not\s+interested|no\s+longer\s+interested|remove\s+me|leave\s+me\s+alone|unsubscribe|no\s+more\s+(?:messages|follow[-\s]?ups?)|no\s+need\s+(?:to\s+(?:message|text|contact|send)|for\s+(?:any\s+)?(?:more\s+)?(?:messages|follow[-\s]?ups?)|anymore))\b/i,
  /\b(?:interest\s+nahi|nahi\s+chahiye|mat\s+bhejo|bhejna\s+band|band\s+karo|baat\s+nahi\s+karni|message\s+mat\s+karo|pareshan\s+mat\s+karo)\b/i,
  /(?:(?:不要发|别再发|不要再发)(?!送?(?:目录|图|样品|报价))|别发了|不需要了|没兴趣|不感兴趣|停止联系|别再联系|拉黑|删除我)/,
  /(?:لا\s+تراسلني|غير\s+مهتم)/i,
  /(?:не\s+пишите|не\s+интересно)/i,
];

// 明确约定“以后/明天/看完再回复”的高精度信号（中英 + 罗马乌尔都/印地语；其他语言由模型 wait_for_customer 兜底）
const APPOINTMENT_PATTERNS = [
  // 英文：I/We will ... check / review / reply / get back / let you know
  /\b(?:i|we)(?:'ll|'d|\s+will|\s+shall|\s+am\s+going\s+to|\s+are\s+going\s+to|\s+plan\s+to|\s+need\s+to|\s+want\s+to|\s+would\s+like\s+to)\b.{0,70}\b(?:check|review|browse|visit|look|think|discuss|confirm|decide|reply|respond|get\s+back|revert|contact|message|let\s+you\s+know|come\s+back)\b/i,
  // 英文：let me / need to / will check|think|review...
  /\b(?:let\s+me|i\s+need\s+to|i\s+have\s+to|i\s+want\s+to|need\s+to)\s+(?:check|review|browse|visit|look|think|discuss|confirm|see|talk|reply|ask|discuss)\b/i,
  // 英文：I will let you know / get back to you / reply tomorrow
  /\b(?:i|we)(?:'ll|\s+will)?\s+(?:let\s+you\s+know|get\s+back\s+to\s+you|revert\s+(?:to\s+you|back)|reply\s+(?:to\s+you\s+)?(?:later|tomorrow|soon)|inform\s+you)\b/i,
  // 英文：talk/chat/reply ... tomorrow/later/next week/weekend
  /\b(?:talk|chat|speak|discuss|reply|contact|message|whatsapp|call|meet|catch\s+up|get\s+back)\b.{0,25}\b(?:tomorrow|tmrw|tommorow|tomorow|later(?:\s+on)?|next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|weekend|tonight|this\s+evening|morning)\b/i,
  // 英文：tomorrow/later ... will/talk/reply
  /\b(?:tomorrow|tmrw|tommorow|tomorow|later(?:\s+on)?|next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|weekend|tonight|this\s+evening)\b.{0,45}\b(?:will|we\s+will|i\s+will|i'll|talk|chat|reply|respond|discuss|confirm|get\s+back|let\s+you\s+know|contact|message|call|come\s+back)\b/i,
  // 英文：will reply/confirm/get back/check/visit/review/discuss（即使没写明天）
  /\b(?:will\s+(?:reply|confirm|get\s+back|revert|let\s+you\s+know|check|visit|review|discuss|come\s+back)|going\s+to\s+(?:check|review|visit|reply|confirm|think))\b/i,
  // 英文：take/have a look / check the catalog/website then reply
  /\b(?:(?:let\s+me|i'll|i\s+will)\s+(?:have|take)\s+a\s+look|(?:check|review|browse)\s+(?:your\s+)?(?:catalog(?:ue)?|website|site|styles?|designs?|products?|it|them)|wait\s+(?:for\s+)?my\s+(?:reply|response|confirmation)|will\s+inform\s+you)\b/i,
  // 罗马乌尔都/印地语
  /\bkal\s+(?:baat|dekhe|dekh|bat|reply|milte|aayenge|aayenge|karenge|karte|ho\s+jaye|wapas|subah|shaam)\b/i,
  /\b(?:baad\s*(?:me|mein|main)?|phir\s+se)\b.{0,28}\b(?:baat|dekhe|dekh|bat|reply|contact|milte|karenge|karte|wapas)\b/i,
  /\b(?:dekhenge|dekh\s+(?:ke|kar|lete|lete\s+hai)|bata(?:yenge|dunga|denge)|batayenge|reply\s+dunga|jawab\s+dunga|rabita\s+karenge|baat\s+karenge|milte\s+hai|phir\s+baat|hum\s+check\s+karenge)\b/i,
  /\b(?:thodi\s+der|abhi\s+nahi|jaldi|shaam|sham|subah|raat)\b.{0,24}\b(?:baat|dekhe|dekh|reply|bat|contact|karenge)\b/i,
  /\b(?:mujhe\s+(?:dekh|soch|check)|main\s+(?:dekhta|sochta|check\s+karta|batata)\s+hu(?:n|n)?)\b/i,
  // 中文
  /(?:我|我们).{0,14}(?:看看|看一下|考虑|确认一下|问问|商量|明天|晚点|回头|稍后|看完).{0,24}(?:联系|回复|告诉你|再说|聊|找你|答复|回你)/,
  /(?:明天|明早|明晚|今晚|晚点|稍后|等会|回头|改天|过几天|下周|周末|看完(?:目录|网站|款式|产品)?).{0,16}(?:再聊|再联系|再谈|再说|回复|联系|聊|找你|告诉你|答复|回你)/,
  /(?:回头|晚点|稍后|明天|改天|看完).{0,12}(?:再聊|再联系|再谈|再说)/,
];

/** 返回客户是否明确拒绝继续联系 */
export function detectStopContact(text) {
  const s = normText(text);
  if (!s) return false;
  // Remove only explicit product-scoped refusals. A separate request to stop contact still wins.
  const globalText = s.replace(/\b(?:not\s+interested|no\s+longer\s+interested)\s+in\s+(?:(?:this|that|these|those|the|your|any|more)\s+)?(?:colou?rs?|samples?|catalog(?:ue)?s?|photos?|pictures?|styles?|models?|designs?)\b/gi, '')
    .replace(/(?:对|對)(?:这个|这款|那个|颜色|样品|目录|款式|图片)[^。！？!?;；]{0,10}(?:没兴趣|不感兴趣)/g, '');
  return STOP_PATTERNS.some((re) => re.test(globalText));
}

/** 返回是否约定“以后/明天/看完再聊”等未来回复（高精度；不把“明天发货吗”当约定） */
export function detectAppointmentHold(text) {
  const s = normText(text);
  if (!s) return false;
  if (detectStopContact(s)) return false;
  return APPOINTMENT_PATTERNS.some((re) => re.test(s));
}

/**
 * 分析客户本轮来信（可多条短句）是否应暂停自动跟进。
 * @param {string|string[]} texts 当前轮客户连续发来的消息（不含我们的话）
 * @returns {{hold:boolean, stop:boolean, appointment:boolean, reason:string}}
 */
export function analyzeFollowupIntent(texts) {
  const arr = Array.isArray(texts) ? texts : [texts];
  for (const raw of arr) {
    const s = normText(raw);
    if (!s) continue;
    if (detectStopContact(s)) return { hold: true, stop: true, appointment: false, reason: 'customer_stop' };
  }
  for (const raw of arr) {
    const s = normText(raw);
    if (!s) continue;
    if (detectAppointmentHold(s)) return { hold: true, stop: false, appointment: true, reason: 'future_appointment' };
  }
  return { hold: false, stop: false, appointment: false, reason: '' };
}

/** 人工接管时保留已有的“客户约定暂停”原因，否则标记 human_takeover */
export function humanTakeoverHoldPatch(contact, now = Date.now()) {
  const prevReason = String(contact?.ai_followup_hold_reason || '');
  const keep = !!(contact?.ai_followup_hold && prevReason && prevReason !== 'human_takeover');
  return {
    ai_followup_hold: 1,
    ai_followup_hold_ts: keep ? (Number(contact.ai_followup_hold_ts) || now) : now,
    ai_followup_hold_reason: keep ? prevReason : 'human_takeover',
  };
}

/** 当前设置下的有效沉默跟进间隔（毫秒，严格使用设置里的 minutes，仅做合法性夹取 15~1440） */
export function effectiveMinIdleMs(settings = {}) {
  const configured = Number(settings.ai_followup_after_min);
  const minutes = Math.min(FOLLOWUP_LIMITS.MAX_IDLE_MIN, Math.max(FOLLOWUP_LIMITS.MIN_IDLE_MIN, Number.isFinite(configured) && configured > 0 ? configured : FOLLOWUP_LIMITS.DEFAULT_IDLE_MIN));
  return minutes * 60000;
}

/** 取当前轮客户来信（最后一条必须是客户消息；向前合并连续来信，遇到我方消息截止） */
export function currentTurnInboundTexts(history = []) {
  const out = [];
  for (let i = (history || []).length - 1; i >= 0; i--) {
    const m = history[i];
    if (!m) continue;
    if (m.dir !== 'in') break;
    const t = String(m.text || '').trim();
    if (t) out.unshift(t);
  }
  return out;
}

/** 最后一条消息是否为我方人工发出 */
export function lastOutboundIsHuman(history = []) {
  const arr = history || [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const m = arr[i];
    if (!m) continue;
    if (m.dir === 'out') return m.sender === 'human';
    if (m.dir === 'in') return false;
  }
  return false;
}

/**
 * 取「最后一段客户来信」文本（即使后面已有 AI 回复/followup）：
 * 从末尾跳过所有 out 消息，再向前收集连续 in 消息；用于 AI 回复后的跟进守卫复检客户是否已约定未来再聊。
 */
export function lastCustomerTurnTexts(history = []) {
  const arr = history || [];
  let i = arr.length - 1;
  while (i >= 0 && arr[i] && arr[i].dir === 'out') i--;
  const out = [];
  while (i >= 0 && arr[i] && arr[i].dir === 'in') {
    const t = String(arr[i].text || '').trim();
    if (t) out.unshift(t);
    i--;
  }
  return out;
}
