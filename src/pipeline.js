// 消息流水线：收消息 → 入库 → 翻译中文 → AI 初筛；以及人工发送（自动翻译）
import fs from 'node:fs';
import path from 'node:path';
import { downloadMediaMessage } from 'baileys';
import { config } from './config.js';
import * as db from './db.js';
import { translateToZh, translateToLang, translateInbound } from './llm.js';
import { aiRespond, setSendFn } from './screen.js';

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 本进程发出的消息 id（AI + 网页人工），用于区分“手机手动发的 fromMe”
const sentIds = new Set();
// 每个联系人一条串行队列，避免并发抢话
const queues = new Map();
function enqueue(jid, fn) {
  const prev = queues.get(jid) || Promise.resolve();
  const next = prev.then(fn, fn).catch((e) => console.error('[queue]', jid, e?.message));
  queues.set(jid, next);
  next.finally(() => { if (queues.get(jid) === next) queues.delete(jid); });
  return next;
}

let sockRef = null;
export function bindSocket(sock) { sockRef = sock; }

/** 从消息 key 解析出客户手机号 JID（兼容新版 WhatsApp 的 @lid 寻址：优先 remoteJid，其次 remoteJidAlt） */
function resolveJid(key) {
  const pick = (j) => (typeof j === 'string' && j.endsWith('@s.whatsapp.net') ? j : '');
  return pick(key?.remoteJid) || pick(key?.remoteJidAlt) || '';
}

function unwrap(msg) {
  const keys = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'editedMessage'];
  let m = msg || {};
  for (let i = 0; i < 4; i++) {
    const hit = keys.find((k) => m && m[k] && m[k].message);
    if (!hit) break;
    m = m[hit].message;
  }
  return m || {};
}

function mimeExt(mime = '', fallback = 'bin') {
  const map = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
    'application/pdf': 'pdf', 'video/mp4': 'mp4', 'audio/ogg; codecs=opus': 'ogg', 'audio/mpeg': 'mp3',
  };
  if (map[mime]) return map[mime];
  const sub = mime.split('/')[1]?.split(';')[0];
  return sub || fallback;
}

function extract(msg) {
  const m = unwrap(msg);
  let text = '';
  let type = 'text';
  let media = null;
  let ctx = null;

  if (m.conversation) text = m.conversation;
  else if (m.extendedTextMessage) { text = m.extendedTextMessage.text || ''; ctx = m.extendedTextMessage.contextInfo; }
  else if (m.imageMessage) { text = m.imageMessage.caption || ''; type = 'image'; media = m.imageMessage; ctx = m.imageMessage.contextInfo; }
  else if (m.videoMessage) { text = m.videoMessage.caption || '[video]'; type = 'video'; media = m.videoMessage; ctx = m.videoMessage.contextInfo; }
  else if (m.documentMessage) { text = m.documentMessage.caption || `[document: ${m.documentMessage.fileName || 'file'}]`; type = 'document'; media = m.documentMessage; ctx = m.documentMessage.contextInfo; }
  else if (m.audioMessage) { text = '[voice message]'; type = 'audio'; media = m.audioMessage; ctx = m.audioMessage.contextInfo; }
  else if (m.stickerMessage) { text = '[sticker]'; type = 'sticker'; }
  else if (!m.protocolMessage && !m.reactionMessage && !m.senderKeyDistributionMessage) { text = ''; }
  else return null; // 协议/表情回应等忽略

  let ad = '';
  const ext = ctx?.externalAdReply;
  if (ext) {
    ad = JSON.stringify({ title: ext.title || '', body: ext.body || '', sourceUrl: ext.sourceUrl || '', ctwaClid: ext.ctwaClid || ext.sourceId || '' });
  }
  return { text: String(text || '').trim(), type, media, ad, m };
}

async function saveMedia(waMsg, media, id) {
  try {
    const buf = await downloadMediaMessage(waMsg, 'buffer', {}, { logger: console });
    const name = `${String(id).replace(/[^A-Za-z0-9_-]/g, '_')}.${mimeExt(media.mimetype)}`;
    fs.mkdirSync(config.mediaDir, { recursive: true });
    fs.writeFileSync(path.join(config.mediaDir, name), buf);
    return name;
  } catch (e) {
    console.warn('[media] 下载失败:', e.message);
    return '';
  }
}

/** 真人节奏发送：先“正在输入”，随机延迟后发出；返回消息 id */
export async function sendPaced(jid, text) {
  if (!sockRef) throw new Error('WhatsApp 未连接');
  const min = config.ai.paceMinMs, max = config.ai.paceMaxMs;
  const base = Math.floor(min + Math.random() * (max - min));
  const extra = Math.min(6000, Math.floor(String(text).length * 35));
  await sleep(base);
  try { await sockRef.sendPresenceUpdate('composing', jid); } catch {}
  await sleep(Math.min(4000, 600 + extra));
  try { await sockRef.sendPresenceUpdate('paused', jid); } catch {}
  if (db.getOutCountToday() >= config.ai.maxOutPerDay) throw new Error('今日出站已达上限');
  const sent = await sockRef.sendMessage(jid, { text });
  const id = sent?.key?.id || '';
  if (id) sentIds.add(id);
  db.bumpOutCount();
  return id;
}
setSendFn(sendPaced);

async function handleOne(sock, m) {
  const jid = resolveJid(m.key);
  if (!jid) return; // 跳过群组/频道/状态/无法映射到手机号的 @lid
  const id = m.key.id || `${Date.now()}`;
  const waTs = Number(m.messageTimestamp || 0) * 1000 || Date.now();
  const fromMe = !!m.key.fromMe;
  const ex = extract(m.message);
  if (!ex) return;
  const { text, type, media, ad } = ex;

  if (fromMe) {
    if (sentIds.has(id) || db.hasMessage(id)) return; // 自己程序发的回声
    // 手机/其它设备手动发的 → 人工已接手
    db.touchContact(jid, '', '');
    db.addMessage({ id, jid, dir: 'out', sender: 'human', type, text, ts: Date.now(), wa_ts: waTs });
    const c = db.getContact(jid);
    if (c && c.status === 'ai') {
      db.updateContact(jid, { status: 'human', needs_human: 0 });
      log(`[takeover] 检测到手机手动回复，AI 已暂停: ${jid}`);
    }
    return;
  }

  if (!text && !media) return;
  if (db.hasMessage(id)) return;

  // 媒体落盘
  let mediaName = '';
  if (media) mediaName = await saveMedia(m, media, id);

  const pushName = m.pushName || '';
  const { contact, isNew } = db.touchContact(jid, pushName, ad);
  db.addMessage({ id, jid, dir: 'in', sender: 'customer', type, text: text || `[${type}]`, media: mediaName, ts: Date.now(), wa_ts: waTs, meta: ad || '' });
  db.bumpUnread(jid);

  // 之前是 closed（C类）但客户又主动来了 → 重新交给 AI 接待一轮
  if (contact.status === 'closed') {
    db.updateContact(jid, { status: 'ai', bot_turns: 0 });
    log(`[reopen] 已关闭客户再次来信，重新启用 AI: ${jid}`);
  }
  if (isNew) log(`[new] 新客户 ${jid} (${pushName || '-'})`);

  enqueue(jid, async () => {
    // 1) 翻译成中文（供后台显示）
    if (text && text !== '[voice message]' && text !== '[sticker]') {
      try {
        const zh = await translateToZh(text);
        if (zh) db.setTranslated(id, zh);
      } catch (e) { console.warn('[tr] 译中失败:', e.message); }
    }
    // 2) AI 初筛（只看状态；人工已接手则静默）
    const c = db.getContact(jid);
    if (c && c.status === 'ai') {
      await aiRespond(jid, sendPaced);
    }
  });
}

export async function handleMessages(sock, msgs) {
  for (const m of msgs || []) {
    try { await handleOne(sock, m); } catch (e) { console.error('[msg] 处理失败:', e.message); }
  }
}

// ---------- 历史聊天记录导入（配对/重连时 WhatsApp 推送的旧消息） ----------
// 只入库用于查看和人工接待：不触发 AI、不自动回复、不下载媒体、不计未读。
// 导入的联系人默认 status='human'（人工/待跟进），避免 AI 突然去回复老客户。
const HISTORY_DAYS = Number(process.env.HISTORY_DAYS || 120);
const HISTORY_MAX_MESSAGES = Number(process.env.HISTORY_MAX_MESSAGES || 20000);
let historyImported = 0;

export async function importHistory(ev = {}) {
  const chats = ev.chats || [];
  const msgs = ev.messages || [];
  const contacts = ev.contacts || [];
  const cutoff = Date.now() - HISTORY_DAYS * 86400 * 1000;

  const nameMap = new Map();
  for (const c of contacts) {
    const j = resolveJid({ remoteJid: c.id, remoteJidAlt: c.id });
    const n = c.name || c.notify || c.verifiedName || '';
    if (j && n) nameMap.set(j, n);
  }
  for (const ch of chats) {
    const j = resolveJid({ remoteJid: ch.id });
    const n = ch.name || '';
    if (j && n && !nameMap.has(j)) nameMap.set(j, n);
  }

  let added = 0;
  const lastByJid = new Map();
  const historyNewContacts = [];
  // 整批放进一个事务：几千条历史消息一次提交，写入快、不长时间占用数据库锁
  db.runInTransaction(() => {
    for (const m of msgs) {
      if (historyImported >= HISTORY_MAX_MESSAGES) break;
      const jid = resolveJid(m.key);
      if (!jid) continue;
      const id = m.key.id;
      if (!id || db.hasMessage(id)) continue;
      const waTs = Number(m.messageTimestamp || 0) * 1000 || 0;
      if (!waTs || waTs < cutoff) continue;
      const ex = extract(m.message);
      if (!ex) continue;
      const { text, type, ad } = ex;
      const fromMe = !!m.key.fromMe;
      if (!text && fromMe) continue;
      const name = (!fromMe && m.pushName) || nameMap.get(jid) || '';
      const { isNew } = db.touchContact(jid, fromMe ? '' : name, ad || '');
      if (isNew) {
        db.updateContact(jid, { status: 'human', needs_human: 0, unread: 0, last_ts: waTs });
        historyNewContacts.push(jid);
      }
      db.addMessage({
        id, jid, dir: fromMe ? 'out' : 'in', sender: fromMe ? 'human' : 'customer', type,
        text: text || `[${type}]`, ts: waTs, wa_ts: waTs, meta: ad || '',
      });
      added++; historyImported++;
      const prev = lastByJid.get(jid) || 0;
      if (waTs > prev) lastByJid.set(jid, waTs);
    }
    // 联系人排序时间 = 最近一条历史消息时间
    const upd = db.db.prepare('UPDATE contacts SET last_ts = ? WHERE jid = ? AND (last_ts IS NULL OR last_ts < ?)');
    for (const [jid, ts] of lastByJid) upd.run(ts, jid, ts);
  });
  for (const jid of historyNewContacts) log(`[history] 导入历史客户 ${jid} (${nameMap.get(jid) || '-'})`);
  if (added) {
    console.log(new Date().toISOString(), `[history] 本批导入 ${added} 条消息，累计 ${historyImported} 条，涉及 ${lastByJid.size} 个会话`);
  }
}

// ---------- 历史消息按需翻译队列（译文落库缓存，限并发/限速，避免占满 2 核小服务器与刷爆额度） ----------
// 规则：全局最多 2 个并发；每分钟最多 25 次模型调用；单次最多取 25 条；每条超长文本截断到 2500 字；
//       失败的条目录入冷却 10 分钟不再重试；已翻译（messages.translated 非空）永不再调模型。
const TR = {
  concurrency: Number(process.env.TR_CONCURRENCY || 2),
  perMinute: Number(process.env.TR_PER_MINUTE || 25),
  batch: Number(process.env.TR_BATCH || 25),
  maxTextLen: Number(process.env.TR_MAX_TEXT_LEN || 2500),
  failCooldownMs: 10 * 60 * 1000,
};
const trWaiting = [];          // 等待翻译的 { jid, limit }
const trQueued = new Set();    // 已在队列里的 jid（去重）
const trActive = new Set();    // 正在翻译的 jid
const trFailedAt = new Map();  // 消息 id -> 失败时间（冷却）
const trCalls = [];            // 最近 60 秒的模型调用时间戳（滑窗限速）
let trTimer = null;

function trPrune() {
  const cut = Date.now() - 60000;
  while (trCalls.length && trCalls[0] < cut) trCalls.shift();
}
function trCanCall() { trPrune(); return trCalls.length < TR.perMinute; }

export function translateContactPending(jid, limit = TR.batch) {
  if (!jid || trActive.has(jid) || trQueued.has(jid)) return;
  trQueued.add(jid);
  trWaiting.push({ jid, limit });
  pumpTranslate();
}

function pumpTranslate() {
  trPrune();
  while (trActive.size < TR.concurrency && trWaiting.length) {
    if (!trCanCall()) {
      // 超过每分钟限额：5 秒后再检查，不空转
      if (!trTimer) trTimer = setTimeout(() => { trTimer = null; pumpTranslate(); }, 5000);
      return;
    }
    const job = trWaiting.shift();
    trQueued.delete(job.jid);
    if (trActive.has(job.jid)) continue;
    trActive.add(job.jid);
    runTranslateJob(job.jid, job.limit)
      .catch((e) => console.warn('[tr] 任务异常:', e.message))
      .finally(() => { trActive.delete(job.jid); pumpTranslate(); });
  }
}

async function runTranslateJob(jid, limit) {
  const now = Date.now();
  // 冷却表定期清理，防止无限增长
  if (trFailedAt.size > 5000) {
    for (const [id, t] of trFailedAt) if (now - t > TR.failCooldownMs) trFailedAt.delete(id);
  }
  const rows = db.getUntranslatedInbound(jid, limit).filter((r) => {
    const f = trFailedAt.get(r.id);
    return !f || now - f > TR.failCooldownMs;
  });
  if (!rows.length) return;
  let c = db.getContact(jid);
  for (const r of rows) {
    if (!trCanCall()) {
      // 本轮额度用完：把该会话放回队尾，稍后继续（最多再排一次，由下一次轮询接管）
      if (!trQueued.has(jid)) { trQueued.add(jid); trWaiting.push({ jid, limit: 0 }); }
      return;
    }
    trCalls.push(Date.now());
    try {
      const text = r.text.length > TR.maxTextLen ? r.text.slice(0, TR.maxTextLen) : r.text;
      const { zh, lang } = await translateInbound(text);
      if (zh) db.setTranslated(r.id, zh); // 译文入库（messages.translated），下次直接读库不再调模型
      if (lang && lang !== 'zh' && c && (c.bot_turns || 0) === 0 && c.lang !== lang) {
        db.updateContact(jid, { lang });
        c = { ...c, lang };
      }
    } catch (e) {
      trFailedAt.set(r.id, Date.now());
      console.warn('[tr] 翻译失败(冷却10分钟):', e.message);
    }
  }
}

// ---------- 媒体文件清理：超龄删除 + 总量封顶（最旧的先删），避免磁盘被图片视频吃满 ----------
export function cleanupMedia({
  maxAgeDays = Number(process.env.MEDIA_RETENTION_DAYS || 30),
  maxTotalMB = Number(process.env.MEDIA_MAX_TOTAL_MB || 200),
} = {}) {
  try {
    if (!fs.existsSync(config.mediaDir)) return 0;
    const cut = Date.now() - maxAgeDays * 86400000;
    let files = fs.readdirSync(config.mediaDir).map((n) => {
      const fp = path.join(config.mediaDir, n);
      try { const st = fs.statSync(fp); return st.isFile() ? { fp, size: st.size, mtime: st.mtimeMs } : null; } catch { return null; }
    }).filter(Boolean);
    let removed = 0;
    for (const f of files) {
      if (f.mtime < cut) { try { fs.unlinkSync(f.fp); removed++; } catch {} }
    }
    files = files.filter((f) => f.mtime >= cut).sort((a, b) => a.mtime - b.mtime);
    let total = files.reduce((s, f) => s + f.size, 0);
    const cap = maxTotalMB * 1024 * 1024;
    for (const f of files) {
      if (total <= cap) break;
      try { fs.unlinkSync(f.fp); total -= f.size; removed++; } catch {}
    }
    if (removed) console.log(new Date().toISOString(), `[media-clean] 清理媒体文件 ${removed} 个`);
    return removed;
  } catch (e) { console.warn('[media-clean]', e.message); return 0; }
}

/** 网页后台人工发送：中文/英文自动翻成客户语言再发 */
export async function humanSend(jid, text) {
  const t = String(text || '').trim();
  if (!t) throw new Error('内容为空');
  const c = db.getContact(jid);
  if (!c) throw new Error('联系人不存在');
  const lang = (c.lang || 'en').toLowerCase();
  let out = t;
  try {
    out = await translateToLang(t, lang);
  } catch (e) {
    console.warn('[send] 翻译失败，原样发送:', e.message);
    out = t;
  }
  const sentId = await sendPaced(jid, out);
  const now = Date.now();
  db.addMessage({
    id: sentId || `hm-${now}-${Math.random().toString(36).slice(2, 8)}`,
    jid, dir: 'out', sender: 'human', type: 'text',
    text: out, translated: out === t ? '' : t, ts: now, wa_ts: now,
  });
  db.updateContact(jid, { status: 'human', needs_human: 0, last_ts: now });
  db.clearUnread(jid);
  return { sent: out, original: t, translated: out !== t, id: sentId };
}