// 消息流水线：收消息 → 入库 → 翻译中文 → AI 初筛；以及人工发送（自动翻译）
import fs from 'node:fs';
import path from 'node:path';
import { downloadMediaMessage } from 'baileys';
import { config } from './config.js';
import * as db from './db.js';
import { translateToZh, translateToLang } from './llm.js';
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
  const jid = m.key?.remoteJid || '';
  if (!jid.endsWith('@s.whatsapp.net')) return; // 跳过群组/频道/状态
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