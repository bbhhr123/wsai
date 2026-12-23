// Input is oldest first, as returned by getRecentMessages. No shared state or other conversations.
const newOrder = /\b(?:another|new|separate|different)\s+(?:order|inquiry|enquiry|project)\b|新订单|另一个订单|nuevo pedido|otra cotización|طلب جديد/i;
const topics = [
  /actually|correction|instead|change to|hold off|cancel|do not|don['’]?t|no more|not interested|rather than|更正|取消|改为|不要|en vez de|cambiar|بدلا/i,
  /\b(?:brand|oem|odm|logo|label|printing|customize|packaging)\b|品牌|定制|贴牌|marca|علامة/i,
  /online|wholesal|retail|distribution|distributor|e-?commerce|shop|store|amazon|resell|target audience|customer base|批发|网店|客户群|tienda|mayorista|متجر/i,
  /budget|expensive|cheaper|competitor|margin|discount|target price|too high|prefer|concern|worry|problem|quality|feedback|预算|贵|偏好|质量|caro|prefiero|غالي/i,
  /\b(?:EXW|FOB|CIF|CFR|DDP|DAP|port|shipping|delivery|deadline|urgent|freight|arrive|due)\b|交期|运费|到货|entrega|شحن/i,
  /(?:\d[\d,.]*\s*(?:pcs?|pieces?|units?|sets?|bags?|件|个|unidades|قطعة))|\b(?:qty|quantity|sample|moq|trial|forecast)\b|样品|数量|起订|cantidad|عينة/i,
  /\b[a-z]{2,}[-_]\w*\d|\/p\/|model|material|colou?r|size|dimensions?|weight|waterproof|leather|nylon|canvas|款号|颜色|材质|尺寸|modelo|موديل/i,
];
const filler = /^(?:hi|hello|hey|ok(?:ay)?|yes|no|thanks?(?: you)?|thank you|sure|noted|please|你好|好的|谢谢|gracias|hola|نعم|شكرا)[ .!?,👍]*$/iu;
const media = {image:'图片',video:'视频',document:'文件',audio:'语音',ptt:'语音'};

function clean(text) {
  return text.normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\s]+/gu,' ')
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/gu,c=>String(c.charCodeAt(0)&15))
    .replace(/https?:\/\/\S+/gi,link=>/^https?:\/\/(?:www\.)?orientcarry\.com\//i.test(link)?link.split(/[?#]/,1)[0]:'[外部链接]')
    .replace(/[^\s@]{1,128}@[^\s@]+/gu,'[邮箱]')
    .replace(/\b(?:swift|bic)\s*(?:code\s*)?[:=#-]?\s*[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?\b/gi,'[银行代码]')
    .replace(/\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}\b/gi,'[账户]')
    .replace(/\+?\d(?:[(). -]{0,3}\d){7,}/g,'[号码]')
    .replace(/(\b(?:iban|swift|bic|cvc|cvv|pin|otp|password|routing number|account (?:number|no\.?)|bank account|card (?:number|no\.?))\b|卡号|账号|验证码|密码)\s*(?:(?:is|为)\s*)?[:=#-]?\s*(?=[A-Z0-9-]*\d|[A-Z]{8,11}\b)[A-Za-z0-9_-]{3,}/gi,'$1 [已隐藏]')
    .trim();
}
function clipped(s,n) {
  if(s.length<=n)return s;
  const cut=Math.floor((n-1)*.65);
  return (s.slice(0,cut)+'…'+s.slice(-(n-cut-1))).toWellFormed();
}
function reference(m) {
  try {
    const ref=typeof m.reply_to==='string'?JSON.parse(m.reply_to):m.reply_to;
    return ref?.id;
  } catch { return null; }
}

/**
 * v0.13.3 完整对话记录：把该客户从第一条到当前的每一条来往消息原样交给 AI，
 * 不再按 240 条窗口切片、不再按 6000 字预算裁剪/打分丢弃、不因新订单重置。
 * 唯一例外：极端超长会话（默认 >24 万字符）才保留最早 20% + 最新 80%，并在文中明确标注省略区间。
 */
export function fullTranscript(history, opts = {}) {
  return fullTranscriptWithStats(history, opts).text;
}

export function fullTranscriptWithStats(history, opts = {}) {
  const rowsAll = Array.isArray(history) ? history : [];
  const jid = opts.jid || '';
  const rows = rowsAll.filter((m) => m && (!jid || !m.jid || m.jid === jid) && !Number(m.deleted) && m.sender !== 'sys'
    && (m.dir === 'in' || (m.dir === 'out' && Number(m.ack) !== -1)));
  const lines = [];
  let seq = 0;
  for (const m of rows) {
    const who = m.dir === 'in' ? '客户' : m.sender === 'human' ? '我方人工' : m.sender === 'ai' ? '我方AI' : '我方';
    const label = Object.hasOwn(media, m.type) ? `[${media[m.type]}]` : '';
    let text = clean(String(m.text || ''));
    const original = text;
    const tr = clean(String(m.translated || ''));
    if (tr && tr !== original && m.dir === 'in') text = `${original}（中文译意：${tr}）`;
    if (!label && !text) continue;
    seq += 1;
    const ts = Number(m.ts) || 0;
    const time = ts ? new Date(ts).toISOString().slice(5, 16).replace('T', ' ') : '';
    lines.push(`#${seq}${time ? ` [${time} UTC]` : ''} ${who}：${label && !text.startsWith(label) ? label : ''}${text || label}`);
  }
  const total = lines.length;
  let included = total;
  let truncated = false;
  let out = lines.join('\n');
  const budget = Math.min(600000, Math.max(4000, Math.floor(Number(opts.maxChars ?? 240000))));
  if (out.length > budget) {
    truncated = true;
    const head = [];
    const tail = [];
    let used = 0;
    for (let i = 0; i < lines.length; i++) { head.push(lines[i]); used += lines[i].length + 1; if (used >= budget * 0.2) break; }
    let tailUsed = 0;
    for (let i = lines.length - 1; i >= head.length; i--) { tail.unshift(lines[i]); tailUsed += lines[i].length + 1; if (tailUsed >= budget * 0.78) break; }
    out = head.join('\n') + `\n…（此处为超长会话省略区间：第 ${head.length + 1}–${lines.length - tail.length} 条，原文共 ${total} 条）…\n` + tail.join('\n');
    included = head.length + tail.length;
  }
  return { text: out, total, included, chars: out.length, truncated };
}

export function compactHistory(history,opts={}) {
  if(!Array.isArray(history)||!history.length)return '';
  const budget=Math.min(24000,Math.max(0,Math.floor(Number(opts.maxChars??6000))));
  if(!Number.isFinite(budget)||budget<16)return '';
  const window=history.slice(-240);
  const jid=opts.jid||window.findLast(m=>m?.jid)?.jid;
  const rows=window.filter(m=>m&&(!jid||m.jid===jid)&&!Number(m.deleted)&&m.sender!=='sys'
    &&(m.dir==='in'||(m.dir==='out'&&Number(m.ack)!==-1)));
  const boundary=rows.findLastIndex(m=>m.dir==='in'&&(newOrder.test(m.text)||opts.isNewInquiry?.(m.text)));
  const current=rows.slice(Math.max(0,boundary));
  const ids=new Map(),items=[];
  for(const [i,m] of current.entries()) {
    const who=m.dir==='in'?'客户':m.sender==='human'?'我方人工':m.sender==='ai'?'我方AI':'我方';
    const label=Object.hasOwn(media,m.type)?'['+media[m.type]+']':'';
    const text=clean(String(m.text||''));
    if(!label&&!text)continue;
    const ref=ids.get(reference(m));
    const item={i,ref,who,text:(label&&!text.startsWith(label)?label:'')+text};
    if(m.id)ids.set(m.id,item);
    items.push(item);
  }
  if(!items.length)return '';
  const keep=new Map(),seen=new Set(),covered=new Set(),older=[];
  let left=budget;
  const prefix=m=>'#'+(m.i+1)+' '+m.who+(m.ref?' 回复#'+(m.ref.i+1):'')+' ';
  function put(m,cap) {
    if(!m||keep.has(m))return;
    const head=prefix(m),room=Math.min(cap,left-head.length-(keep.size?1:0));
    if(room<Math.min(10,m.text.length))return;
    const line=head+clipped(m.text,room);
    left-=line.length+(keep.size?1:0);
    keep.set(m,line);
  }
  // Leave room for earlier facts when the latest turns are unusually long.
  const latest=items.at(-1);
  put(latest,Math.max(16,Math.min(2000,Math.floor(budget*.48))));
  put(latest.ref,Math.floor(budget*.16));
  for(const m of items.slice().reverse()){
    const age=latest.i-m.i;
    const key=m.who+'|'+m.text.toLowerCase()+'|'+(m.ref?.i??'');
    if(seen.has(key)&&!keep.has(m))continue;
    seen.add(key);
    if(age<14&&left>budget*.34)put(m,Math.min(600,Math.floor(left-budget*.32)));
    const tags=topics.flatMap((re,j)=>re.test(m.text)?[j]:[]);
    const fresh=tags.some(t=>!covered.has(t));
    if(m.who==='客户')for(const t of tags)covered.add(t);
    if(keep.has(m)||filler.test(m.text))continue;
    const score=(m.who==='客户'?25:0)+(fresh?80:0)+(tags.length?35:0)
      +(tags.includes(0)?30:0)+(m.ref?15:0)+(m.i===0?10:0)-age/10;
    older.push({m,score});
  }
  for(const {m} of older.sort((a,b)=>b.score-a.score)){
    if(left<12)break;
    put(m,320);
    if(keep.has(m))put(m.ref,180);
  }
  return items.filter(m=>keep.has(m)).map(m=>keep.get(m)).join('\n');
}
