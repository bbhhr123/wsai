// 消息流水线：收消息 → 入库 → 翻译中文 → AI 初筛；以及人工发送（自动翻译）
import fs from 'node:fs';
import path from 'node:path';
import { downloadMediaMessage } from 'baileys';
import { config } from './config.js';
import * as db from './db.js';
import { translateToZh, translateToLang, translateInbound } from './llm.js';
import {recordReceptionTask} from './reception-tasks.js';
import { aiRespond, redlineCheck, setSendFn, setMediaSendFn } from './screen.js';
import { recognizeInboundImage } from './vision.js';
import { ssePublish } from './realtime.js';
import { analyzeFollowupIntent, currentTurnInboundTexts, lastCustomerTurnTexts, humanTakeoverHoldPatch, effectiveMinIdleMs } from './followup.js';

const log = (...a) => console.log(new Date().toISOString(), ...a);
function pushContactEvent(jid, extra = {}) {
  try { const contact = db.getContact(jid); if (contact) ssePublish('contact', { jid, contact, ...extra }); } catch {}
}
function pushMsgEvent(jid, id, extra = {}) {
  try {
    const message = db.getMessage(id);
    const contact = db.getContact(jid);
    if (message) ssePublish('msg', { jid, message, contact, ...extra });
  } catch {}
}
function pushAck(id, ack, ts) {
  try { const m = db.getMessage(id); if (m) ssePublish('ack', { id, jid: m.jid, ack, ack_ts: ts || Date.now() }); } catch {}
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message || '操作超时')), ms); });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

// 本进程发出的消息 id（AI + 网页人工），用于区分“手机手动发的 fromMe”
// 上限 5000 条（插入顺序淘汰最旧），长期运行不会无限吃内存；DB 消息本身仍可用 db.hasMessage 判定
const sentIds = new Set();
const SENT_IDS_MAX = 5000;
function trackSentId(id) {
  if (!id) return;
  sentIds.add(String(id));
  while (sentIds.size > SENT_IDS_MAX) sentIds.delete(sentIds.values().next().value);
}
// 每个联系人一条串行队列，避免并发抢话
const queues = new Map();
function enqueue(jid, fn) {
  const prev = queues.get(jid) || Promise.resolve();
  const next = prev.then(fn, fn).catch((e) => console.error('[queue]', jid, e?.message));
  queues.set(jid, next);
  next.finally(() => { if (queues.get(jid) === next) queues.delete(jid); });
  return next;
}

// 图片识别独立并发池：同一客户连发多张图并行识别（默认并发 4，可用 VISION_CONCURRENCY 调整），不占用文字消息串行队列；
// AI 回复前按客户等待本批图片识别完成（有上限），超时则用已完成结果先回复，避免客户久等。
const imagePending = new Map();
const imageWaiters = new Map();
const visionQueue = [];
let visionActive = 0;
const VISION_CONCURRENCY = Math.max(1, Math.min(6, Number(process.env.VISION_CONCURRENCY || 4)));
function drainVisionQueue() {
  while (visionActive < VISION_CONCURRENCY && visionQueue.length) {
    const job = visionQueue.shift();
    visionActive++;
    Promise.resolve().then(job).catch(() => {}).finally(() => { visionActive--; drainVisionQueue(); });
  }
}
function runVisionJob(fn) {
  return new Promise((resolve) => {
    visionQueue.push(() => Promise.resolve().then(fn).then(resolve, () => resolve()));
    drainVisionQueue();
  });
}
function incImagePending(jid) { imagePending.set(jid, (imagePending.get(jid) || 0) + 1); }
function decImagePending(jid) {
  const n = Math.max(0, (imagePending.get(jid) || 0) - 1);
  if (n > 0) { imagePending.set(jid, n); return; }
  imagePending.delete(jid);
  const set = imageWaiters.get(jid);
  if (set) { imageWaiters.delete(jid); for (const fn of set) { try { fn(); } catch {} } }
}
function waitForJidImages(jid, timeoutMs = 60000) {
  if (!(imagePending.get(jid) > 0)) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const s = imageWaiters.get(jid);
      if (s) { s.delete(finish); if (!s.size) imageWaiters.delete(jid); }
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    if (timer.unref) timer.unref();
    let set = imageWaiters.get(jid);
    if (!set) { set = new Set(); imageWaiters.set(jid, set); }
    set.add(finish);
  });
}

// AI 回复防抖：客户连续发几条（像真人聊天那样）时合并成一轮再回，避免机器人式逐条秒回/重复回复
const aiReplyTimers = new Map();
function cancelScheduledAi(jid) {
  const t = aiReplyTimers.get(jid);
  if (t) { clearTimeout(t); aiReplyTimers.delete(jid); }
}
export function cancelAllScheduledAi() {
  for (const t of aiReplyTimers.values()) { try { clearTimeout(t); } catch {} }
  aiReplyTimers.clear();
}
// 仅取消指定客户的待发 AI 回复（客户明确停联/要求真人时使用，不影响其他会话）
export function cancelScheduledAiFor(jid) {
  const k = String(jid || '');
  const t = aiReplyTimers.get(k);
  if (!t) return 0;
  try { clearTimeout(t); } catch {}
  aiReplyTimers.delete(k);
  return 1;
}
function scheduleAiReply(jid, attempt = 0, delayOverride = 0) {
  cancelScheduledAi(jid);
  // 合并客户连发消息的防抖窗口：1.5 秒足够合并连续短句，又不会让客户觉得 AI 迟迟不回
  const baseDelay = Math.max(600, Number(process.env.AI_REPLY_DEBOUNCE_MS || 1500));
  const delay = delayOverride > 0 ? delayOverride : baseDelay;
  const t = setTimeout(() => {
    aiReplyTimers.delete(jid);
    enqueue(jid, async () => {
      // 客户本轮发了图片：等本批图片识别完成（最多 IMAGE_WAIT_MAX_MS）再生成回复，避免只看到 1 张就回复
      if (imagePending.get(jid) > 0) {
        const waitMs = Math.max(5000, Math.min(180000, Number(process.env.AI_IMAGE_WAIT_MAX_MS || 60000)));
        await waitForJidImages(jid, waitMs);
      }
      const c = db.getContact(jid);
      if (!c || c.status !== 'ai') return;
      const recent = db.getRecentMessages(jid, 1);
      const last = recent[recent.length - 1];
      if (!last || last.dir !== 'in') return; // 已被人工/AI 回复过，不重复抢话
      let retryable = false;
      try {
        const res = await aiRespond(jid, sendPaced);
        // LLM 临时失败 / 坏 JSON 且客户最后一条仍是来信：短退避重试，避免客户被永久晾着
        if (res && (res.error === 'llm' || res.skipped === 'bad_json')) retryable = true;
      } catch (e) {
        console.error('[queue]', jid, e?.message);
        retryable = true;
      }
      // 竞态兜底：AI 正在生成/发送时客户又补发了新消息（不在本轮 history 里）→ 立刻再回一轮，绝不漏回
      if (String(db.getSetting('ai_global') || '1') === '1') {
        const cAfterTurn = db.getContact(jid);
        if (cAfterTurn && cAfterTurn.status === 'ai') {
          const rows = db.getRecentMessages(jid, 8) || [];
          let newestIn = null;
          for (let i = rows.length - 1; i >= 0; i--) { if (rows[i] && rows[i].dir === 'in') { newestIn = rows[i]; break; } }
          if (newestIn && newestIn.id !== last.id) {
            scheduleAiReply(jid, 0, 200);
            return;
          }
        }
      }
      if(retryable&&attempt>=2&&db.getSetting('ai_global')==='1'&&db.getContact(jid)?.status==='ai'&&db.getRecentMessages(jid,1)[0]?.id===last.id){
        // 连续 3 次模型失败：先发一条不依赖模型的确定性销售兜底回复，避免客户被彻底晾着，再转人工复核。
        try { await aiRespond(jid, sendPaced, { allowNoLlm: true }); } catch (e) { console.error('[queue] 确定性兜底失败', e?.message); }
        if(db.getSetting('ai_global')==='1'&&db.getContact(jid)?.status==='ai'){
        db.db.transaction(()=>{
          recordReceptionTask(db,{jid,messageId:last.id,kind:'human',title:'自动回复多次失败 · 请人工回复',note:last.text});
          db.updateContact(jid,{status:'human',ai_followup_on:0,ai_next_followup_at:0,...humanTakeoverHoldPatch()});
          db.addEvent(jid,'handoff','自动回复多次失败，请接手本次询盘');
        })();
        ssePublish('contact',{jid,contact:db.getContact(jid)});
        }
      }
      if (retryable && attempt < 2 && String(db.getSetting('ai_global') || '1') === '1') {
        const c2 = db.getContact(jid);
        const latest = db.getRecentMessages(jid, 1);
        const lastNow = latest[latest.length - 1];
        if (c2 && c2.status === 'ai' && lastNow && lastNow.dir === 'in') {
          // 只等待一次短退避（3 秒 / 6 秒）；之前外层 20 秒 + 内层 15 秒叠加会拖到 40 秒以上
          const waitMs = 3000 * (attempt + 1);
          const rt = setTimeout(() => {
            if (aiReplyTimers.get(jid) === rt) aiReplyTimers.delete(jid);
            if (String(db.getSetting('ai_global') || '1') !== '1') return;
            scheduleAiReply(jid, attempt + 1, 100);
          }, waitMs);
          if (rt.unref) rt.unref();
          aiReplyTimers.set(jid, rt);
          console.warn(`[queue] ${jid} AI 回复临时失败，${Math.round(waitMs / 1000)} 秒后第 ${attempt + 1} 次重试`);
        }
      }
    });
  }, delay);
  if (t.unref) t.unref();
  aiReplyTimers.set(jid, t);
}

let sockRef = null;
// 多 WhatsApp 账号：accId -> socket；jid -> 最近一次收发该客户的账号（回复必须从同一账号发回）
const accountSockets = new Map();
const jidAccount = new Map();
/** socket 是否处于已连接可用状态（socket 存在但尚未登录/断开时 user 为空） */
function sockReady(s) { return !!(s && s.user && (s.user.id || s.user.lid)); }
/** 是否处于已连接可用状态（可选指定 WhatsApp 账号） */
function waReady(jid = '', accountId = '') { const s = accountId ? accountSockets.get(String(accountId)) : sockFor(jid); return sockReady(s); }
export function bindSocket(sock, accId = 'main') {
  accountSockets.set(accId, sock);
  if (accId === 'main' || !sockRef) sockRef = sock;
}
export function setJidAccount(jid, accId) { if (jid && accId) jidAccount.set(String(jid), String(accId)); }
export function getSocketForJid(jid = '') {
  if (jid) {
    const a = jidAccount.get(String(jid));
    if (a && accountSockets.get(a)) return accountSockets.get(a);
    try {
      const c = db.getContact(jid);
      const sa = c?.source_account_id;
      if (sa && accountSockets.get(sa)) return accountSockets.get(sa);
    } catch {}
  }
  return sockRef;
}
const sockFor = (jid) => getSocketForJid(jid);
/** 人工发送选择指定 WhatsApp 账号：显式选了账号就必须用该账号且已连接，绝不静默换号发出 */
function resolveSendSock(jid, accountId = '') {
  if (accountId) {
    const id = String(accountId);
    const s = accountSockets.get(id);
    if (!sockReady(s)) throw new Error(`WhatsApp 账号（${id}）未连接或未登录，请先在团队与权限中连接该账号`);
    return s;
  }
  const s = sockFor(jid);
  if (!sockReady(s)) throw new Error('WhatsApp 未连接，请先在设置里扫码连接');
  return s;
}
export function hasReadySock(accountId = '') { return !!(accountId && sockReady(accountSockets.get(String(accountId)))); }

// ---------- 消息回执（已发送 ✓ → 已送达 ✓✓ → 已读 蓝色✓✓） ----------
// Baileys/WhatsApp 状态：0 ERROR, 1 PENDING, 2 SERVER_ACK(已发送), 3 DELIVERY_ACK(已送达), 4 READ(已读), 5 PLAYED
export function ackFromWaStatus(status) {
  if (typeof status === 'string' && !/^-?\d+$/.test(status.trim())) {
    const s = status.trim().toUpperCase();
    if (s === 'ERROR' || s === 'FAILED') return -1;
    if (s === 'SERVER_ACK' || s === 'SENT') return 1;
    if (s === 'DELIVERY_ACK' || s === 'DELIVERED') return 2;
    if (s === 'READ') return 3;
    if (s === 'PLAYED') return 4;
    return 0;
  }
  const n = Number(status);
  if (n === 2) return 1;
  if (n === 3) return 2;
  if (n === 4) return 3;
  if (n === 5) return 4;
  if (n === 0) return -1;
  return 0;
}
function tsMsOf(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return Date.now();
  return n > 1e12 ? n : n * 1000;
}
/** 处理 messages.update（状态变更：已发送/已送达/已读/失败） */
export function handleMessageUpdates(list = []) {
  let changed = 0;
  for (const u of Array.isArray(list) ? list : []) {
    try {
      const id = u?.key?.id;
      if (!id) continue;
      const ack = ackFromWaStatus(u?.update?.status);
      if (!ack) continue;
      if (db.setMessageAck(id, ack, Date.now())) { changed++; pushAck(id, ack, Date.now()); }
    } catch {}
  }
  return changed;
}
/** 处理 message-receipt.update（带送达/已读时间戳） */
export function handleReceiptUpdates(list = []) {
  let changed = 0;
  for (const item of Array.isArray(list) ? list : []) {
    try {
      const id = item?.key?.id;
      const rc = item?.receipt || {};
      if (!id) continue;
      let ack = 0, ts = 0;
      if (rc.playedTimestamp) { ack = 4; ts = tsMsOf(rc.playedTimestamp); }
      else if (rc.readTimestamp) { ack = 3; ts = tsMsOf(rc.readTimestamp); }
      else if (rc.receiptTimestamp) { ack = 2; ts = tsMsOf(rc.receiptTimestamp); }
      if (!ack) continue;
      if (db.setMessageAck(id, ack, ts)) { changed++; pushAck(id, ack, ts); }
    } catch {}
  }
  return changed;
}

// ---------- 类 WhatsApp 网页版：历史按需向手机拉取 + 历史媒体懒加载 ----------
// WhatsApp 的主数据在手机：网页端先用近期历史建轻量档案，用户往上翻时再按需请求更早批次。
// 约束：同一时刻只向手机发一个 on-demand 请求（避免多个会话的返回包无法对应）；超时自动释放；不阻塞其他消息收发。
const onDemandState = { pending: null, blockedUntil: 0 };
const olderHistoryBusy = new Map();
const ON_DEMAND_SYNC_TYPE = 7; // proto.HistorySync.HistorySyncType.ON_DEMAND

/** 新版 WhatsApp 会话多按 LID 寻址：优先用该客户对应的 @lid 作为 chatJid，手机端才认 */
function waChatJidOf(jid) {
  let chatJid = String(jid || '');
  for (const [l, p] of lidMap) {
    if (p !== jid) continue;
    const lu = lidUserOf(l) || String(l).replace(/@.*$/, '');
    if (lu) { chatJid = `${lu}@lid`; break; }
  }
  return chatJid;
}
function historyAnchorKey(chatJid, anchor) {
  return { remoteJid: chatJid, fromMe: anchor.dir === 'out', id: anchor.id };
}
function isOnDemandHistoryEvent(ev = {}) {
  return Number(ev.syncType) === ON_DEMAND_SYNC_TYPE || /ON_DEMAND/i.test(String(ev.syncType || ''));
}
/** 历史同步处理完后，把手机返回结果交还给正在等待的按需请求（只可能有一个在途请求） */
function resolveOnDemandWaiter(stats = {}, ev = {}) {
  const p = onDemandState.pending;
  if (!p) return;
  // 只把“确实属于当前等待会话”的批次交给等待者；空批次视为手机已无更早记录，直接放行
  const jids = new Set();
  for (const mm of ev.messages || []) {
    try { const j = resolveJid(mm && mm.key); if (j) jids.add(j); } catch {}
  }
  if (jids.size && !jids.has(p.jid)) return;
  clearTimeout(p.timer);
  onDemandState.pending = null;
  try { p.resolve({ ok: true, ...stats }); } catch {}
}
async function fetchHistoryFromPhone(jid, anchor, opts = {}) {
  if (!jid || !anchor) return { ok: false, error: '缺少历史拉取锚点' };
  const sock = sockFor(jid);
  if (!sockReady(sock)) return { ok: false, error: 'WhatsApp 未连接，请确认手机在线' };
  if (typeof sock.fetchMessageHistory !== 'function') return { ok: false, error: '当前协议版本不支持按需历史同步' };
  if (onDemandState.pending) {
    if (onDemandState.pending.jid === jid) return onDemandState.pending.promise;
    return { ok: false, busy: true, error: '正在从手机加载其他会话记录，请稍候再试' };
  }
  // 上一次超时后的短暂冷却：避免手机迟到的旧批次被误认成新请求的返回
  if (Date.now() < (onDemandState.blockedUntil || 0)) return { ok: false, timeout: true, error: '手机暂未响应，请稍候几秒再试' };
  const count = Math.max(1, Math.min(100, Number(opts.count) || 50));
  const timeoutMs = Math.max(1500, Math.min(20000, Number(opts.timeoutMs) || 9000));
  const key = historyAnchorKey(waChatJidOf(jid), anchor);
  const anchorTs = Number(anchor.wa_ts || anchor.ts || 0);
  const token = Symbol('ondemand');
  let resolveFn = null;
  const promise = new Promise((resolve) => { resolveFn = resolve; });
  const timer = setTimeout(() => {
    if (onDemandState.pending && onDemandState.pending.token === token) {
      onDemandState.pending = null;
      onDemandState.blockedUntil = Date.now() + 2500;
      resolveFn({ ok: false, timeout: true, error: '手机暂未响应，请确认手机在线且 WhatsApp 已连接后重试' });
    }
  }, timeoutMs);
  timer.unref?.();
  onDemandState.pending = { jid, token, timer, resolve: resolveFn, promise, at: Date.now() };
  try {
    const reqId = await sock.fetchMessageHistory(count, key, anchorTs);
    log(`[history] 已向手机请求更早记录: ${jid} chat=${key.remoteJid} anchor=${anchor.id} count=${count} req=${reqId || '-'}`);
    return await promise;
  } catch (e) {
    if (onDemandState.pending && onDemandState.pending.token === token) {
      clearTimeout(timer);
      onDemandState.pending = null;
    }
    return { ok: false, error: String(e.message || e) };
  }
}
/** 按需向手机拉取该会话更早的一批历史（50 条/次，旧消息不受 HISTORY_DAYS 限制，也不自动下载媒体） */
export async function requestOlderHistory(jid, opts = {}) {
  const id = String(jid || '');
  if (!id) return { ok: false, error: '缺少会话' };
  if (olderHistoryBusy.has(id)) return olderHistoryBusy.get(id);
  const oldest = db.getOldestMessage(id);
  if (!oldest) return { ok: false, error: '该会话没有消息' };
  const p = (async () => {
    const r = await fetchHistoryFromPhone(id, oldest, { count: opts.count || 50, timeoutMs: opts.timeoutMs || 9000 });
    if (!r.ok) return r;
    const added = Number(r.added || 0);
    const newer = db.getOldestMessage(id);
    return { ok: true, added, skippedOld: Number(r.skippedOld || 0), anchorTs: oldest.ts, oldestTs: newer ? newer.ts : oldest.ts };
  })();
  olderHistoryBusy.set(id, p);
  try { return await p; } finally { olderHistoryBusy.delete(id); }
}
/** 兼容旧接口：/api/contacts/:jid/media-sync 现在按“拉取更早历史批次”处理（媒体改为点击单条按需加载） */
export async function requestChatHistoryForMedia(jid, opts = {}) {
  return requestOlderHistory(jid, opts);
}

// ---------- JID 解析：新版 WhatsApp 大量会话改用 @lid 地址，需要映射回手机号 @s.whatsapp.net ----------
// 映射来源：历史同步里的 lidPnMappings / contacts.phoneNumber / chats.pnJid，及实时消息的 remoteJidAlt。
// 映射表落盘到 data/lidmap.json（上限 2 万条），重启后实时消息也能继续用。
const LID_FILE = path.join(path.dirname(config.dbFile), 'lidmap.json');
const LID_MAP_MAX = 20000;
const lidMap = new Map();
try {
  const saved = JSON.parse(fs.readFileSync(LID_FILE, 'utf8'));
  if (saved && typeof saved === 'object') for (const [k, v] of Object.entries(saved)) lidMap.set(k, v);
} catch {}
let lidSaveTimer = null;
function saveLidMapSoon() {
  if (lidSaveTimer) return;
  lidSaveTimer = setTimeout(() => {
    lidSaveTimer = null;
    try {
      while (lidMap.size > LID_MAP_MAX) lidMap.delete(lidMap.keys().next().value);
      fs.writeFileSync(LID_FILE, JSON.stringify(Object.fromEntries(lidMap)));
    } catch (e) { console.warn('[lid] 保存映射失败:', e.message); }
  }, 1500);
  lidSaveTimer.unref?.();
}
function bareUser(j) { return String(j || '').split('@')[0].split(':')[0]; }
function isLidUser(j) { return /@(lid|hosted\.lid)$/i.test(String(j || '')); }
/** 归一化为 @s.whatsapp.net；不是手机号 JID 返回 '' */
function pnJid(j) {
  const s = String(j || '');
  if (!/@(s\.whatsapp\.net|c\.us)$/i.test(s)) return '';
  const u = bareUser(s);
  return /^\d{5,}$/.test(u) ? `${u}@s.whatsapp.net` : '';
}
/** 取 @lid 的用户号；不是 lid 返回 '' */
function lidUserOf(j) {
  const s = String(j || '');
  return /@(lid|hosted\.lid)$/i.test(s) ? bareUser(s) : '';
}
function lidLookup(lid) {
  return lidMap.get(lid) || '';
}
function learnLidPair(lid, pn) {
  if (!lid || !pn) return;
  const isNew = lidMap.get(lid) !== pn;
  if (isNew) { lidMap.set(lid, pn); saveLidMapSoon(); }
  // 之前按 LID 匿名号存过这位客户：合并到真实手机号会话，列表不再出现重复的「长数字客户」
  try { db.mergeContactJid(`${lid}@lid`, pn); db.mergeContactJid(`${lid}@hosted.lid`, pn); } catch {}
}

/** 供事件/外部调用：记录一组 LID→手机号 映射并归并联系人 */
export function learnLidMapping(lidRaw, pnRaw) {
  const l = lidUserOf(lidRaw) || bareUser(lidRaw);
  const p = pnJid(pnRaw);
  if (!l || !p) return false;
  learnLidPair(l, p);
  return true;
}

let resolvingLids = false;
/** 从协议层已保存的 LID↔手机号映射（auth 目录 lid-mapping 键）批量解析匿名客户并归并，避免满屏长数字 */
export async function resolveLidContacts(sock) {
  if (resolvingLids || !sock) return 0;
  const lids = db.lidContactJids(500);
  if (!lids.length) return 0;
  const lm = sock.signalRepository?.lidMapping;
  if (!lm || typeof lm.getPNsForLIDs !== 'function') return 0;
  resolvingLids = true;
  let merged = 0;
  try {
    for (let i = 0; i < lids.length; i += 50) {
      const chunk = lids.slice(i, i + 50);
      try {
        const pairs = await lm.getPNsForLIDs(chunk);
        for (const pair of pairs || []) {
          if (pair?.lid && pair?.pn && learnLidMapping(pair.lid, pair.pn)) merged++;
        }
      } catch (e) { console.warn('[lid] 批量解析失败:', e.message); }
    }
    const n = migrateLidContacts();
    if (merged || n) log(`[lid] 协议层映射解析完成：登记 ${merged} 个映射，迁移 ${n} 个历史匿名客户`);
  } finally { resolvingLids = false; }
  return merged;
}

/** 启动/导入后：把历史上按 LID 匿名号存下的客户，按已知映射全部归并到真实手机号 */
export function migrateLidContacts() {
  let n = 0;
  try {
    for (const [lid, pn] of lidMap) {
      if (!lid || !pn) continue;
      if (db.mergeContactJid(`${lid}@lid`, pn)) n++;
      if (db.mergeContactJid(`${lid}@hosted.lid`, pn)) n++;
    }
  } catch (e) { console.warn('[lid] 迁移失败:', e.message); }
  if (n) log(`[lid] 已将 ${n} 个匿名会话归并到真实手机号客户`);
  return n;
}

/** 把手机通讯录里已保存的联系人同步标记到本地客户库（saved=1 + 「已加好友」标签），与 WhatsApp 网页端的「已添加联系人」状态保持一致 */
function normalizeTags(raw) {
  let s = String(raw || '').trim();
  if (s.startsWith('[')) { try { const a = JSON.parse(s); if (Array.isArray(a)) s = a.join(','); } catch {} }
  return [...new Set(s.split(/[,，]/).map((x) => x.trim()).filter(Boolean))];
}
function markAddressBookSaved(jid) {
  try {
    const c = db.getContact(jid);
    if (!c) return false;
    const patch = {};
    if (!c.saved) patch.saved = 1;
    if (!c.wa_saved) patch.wa_saved = 1;
    if (!c.wa_confirmed) patch.wa_confirmed = 1;
    if (!Object.keys(patch).length) return false;
    db.updateContact(jid, patch);
    return true;
  } catch { return false; }
}

/** 实时通讯录同步（contacts.upsert / contacts.update）：补昵称、补 LID→手机号映射；手机通讯录已保存的联系人同步标记 saved=1 */
export function updateContactsFromSync(list = []) {
  if (!Array.isArray(list)) return;
  let updated = 0, savedMarked = 0;
  for (const c of list) {
    if (!c) continue;
    const pn = pnJid(c.phoneNumber) || pnJid(c.id);
    const lid = lidUserOf(c.lid) || lidUserOf(c.id);
    const name = db.bestName(c.name, c.notify, c.verifiedName, c.username, c.pushName);
    // Baileys 里只有「应用状态通讯录集合」推来的联系人记录才带 name/lid/phoneNumber；消息推送名 contacts.update 只有 notify/verifiedName，不能当成手机通讯录已保存
    const fromAddressBook = !!(String(c.name || '').trim() || String(c.lid || '').trim() || String(c.phoneNumber || '').trim());
    if (lid && pn) learnLidPair(lid, pn);
    const targets = new Set();
    if (pn) targets.add(pn);
    if (lid) { targets.add(`${lid}@lid`); targets.add(`${lid}@hosted.lid`); const mapped = lidLookup(lid); if (mapped) targets.add(mapped); }
    if (name && !db.isNumericName(name)) {
      for (const j of targets) {
        if (db.setNameIfPlaceholder(j, name)) {
          updated++;
          // 已添加到 WhatsApp 联系人且之前是用手机号占位的：拿到真实推送昵称后，后台把联系人名字同步更新为昵称
          const cur = db.getContact(j);
          if (cur?.wa_saved) setTimeout(() => { saveContactToWa(j, name, { syncPhone: !!cur.wa_confirmed }).catch(() => {}); }, 300);
        }
      }
    }
    if (fromAddressBook) {
      let confirmed = 0;
      for (const j of targets) if (markAddressBookSaved(j)) confirmed++;
      if (confirmed) {
        savedMarked += confirmed;
        log(`[contacts] 手机 WhatsApp 已确认保存联系人: ${pn || [...targets][0]}${name && !db.isNumericName(name) ? ` (${name})` : ''}`);
      }
    }
  }
  if (updated || savedMarked) log(`[contacts] 通讯录同步：补全 ${updated} 个客户昵称，确认 ${savedMarked} 个 WhatsApp 通讯录联系人`);
}

/** 解析一位客户在 WhatsApp 里的手机号 JID 与 LID 用户号（用于写通讯录 / 拉昵称） */
function waTargets(jid) {
  const pn = pnJid(jid) || (isLidUser(jid) ? lidLookup(lidUserOf(jid)) : '');
  let lid = lidUserOf(jid);
  if (!lid && pn) {
    for (const [l, p] of lidMap) { if (p === pn) { lid = bareUser(l); break; } }
  }
  return { pn, lid: lid ? bareUser(lid) : '' };
}

/** 把真实昵称写入本地联系人（只替换空/号码占位名，不覆盖人工昵称） */
function applyContactName(jid, name) {
  const clean = db.bestName(name);
  if (!clean || db.isNumericName(clean)) return false;
  const t = waTargets(jid);
  const targets = new Set([jid, t.pn, t.lid ? `${t.lid}@lid` : '', t.lid ? `${t.lid}@hosted.lid` : ''].filter(Boolean));
  let changed = false;
  for (const j of targets) { if (db.setNameIfPlaceholder(j, clean)) changed = true; }
  return changed;
}

const contactSaveQueues = new Map();
/** 添加/更新 WhatsApp 联系人：默认与 WhatsApp 网页版一致只写入 WhatsApp 联系人（saveOnPrimaryAddressbook=false，立即生效）；
 *  opts.syncPhone=true 时才尝试同步到手机系统通讯录（索引用 @c.us，并等待手机应用状态回传确认） */
export async function saveContactToWa(jid, nameOverride, opts = {}) {
  const c = db.getContact(jid);
  if (!c) return { ok: false, error: '联系人不存在' };
  if (!waReady()) return { ok: false, error: 'WhatsApp 未连接' };
  if (typeof sockRef.addOrEditContact !== 'function') return { ok: false, error: '当前协议版本不支持写入通讯录' };
  const t = waTargets(jid);
  const targetJid = t.pn || jid;
  let fullName = String(nameOverride ?? c.name ?? '').trim().replace(/^~+\s*/, '');
  if (!fullName || db.isNumericName(fullName)) {
    // 实在拿不到昵称时按用户要求回退为手机号
    const phone = String(c.phone || (t.pn ? bareUser(t.pn) : '')).replace(/\D/g, '');
    fullName = phone ? `+${phone}` : '';
  }
  if (!fullName) return { ok: false, error: '缺少联系人昵称和手机号' };
  const firstName = fullName.split(/\s+/)[0].slice(0, 40) || fullName.slice(0, 40);
  const run = async () => {
    const syncPhone = !!opts.syncPhone;
    // 与 WhatsApp Web 的 WAWebSaveContactAction 对齐：默认 saveOnPrimaryAddressbook=false，立即写入 WhatsApp 联系人；
    // 开启「同步到手机」时 saveOnPrimaryAddressbook=true，并沿用网页版的旧版 @c.us 索引让手机端落地到系统通讯录。
    const indexJid = syncPhone ? targetJid.replace(/@s\.whatsapp\.net$/i, '@c.us') : targetJid;
    const contact = { fullName: fullName.slice(0, 80), firstName, saveOnPrimaryAddressbook: syncPhone, pnJid: indexJid };
    if (t.lid) contact.lidJid = `${t.lid}@lid`;
    try {
      await withTimeout(sockRef.addOrEditContact(indexJid, contact), 10000, '添加 WhatsApp 联系人超时');
      // 写入 WhatsApp 联系人集合成功即视为已添加（与 WhatsApp 网页版一致，网页上立刻显示联系人）
      try { db.updateContact(jid, { wa_saved: 1 }); } catch {}
      log(`[contacts] 已添加 WhatsApp 联系人: ${jid} -> ${indexJid} (${fullName})${syncPhone ? ' [已请求同步到手机通讯录]' : ''}`);
      return { ok: true, waJid: indexJid, name: fullName, syncPhone };
    } catch (e) {
      const msg = String(e?.message || e).slice(0, 160);
      console.warn('[contacts] 写入 WhatsApp 通讯录失败:', jid, msg);
      return { ok: false, error: msg };
    }
  };
  // 同一客户的写入串行排队：避免并发修改 WhatsApp 通讯录导致旧名字覆盖新名字
  const prev = contactSaveQueues.get(targetJid) || Promise.resolve();
  const task = prev.catch(() => {}).then(run);
  contactSaveQueues.set(targetJid, task);
  try { return await task; } finally { if (contactSaveQueues.get(targetJid) === task) contactSaveQueues.delete(targetJid); }
}

const autoAddNewTimers = new Map();
/** 新客户第一次来信：自动加入 WhatsApp 联系人（避免后续丢失客户）；去重+延迟，异步执行不阻塞消息处理 */
export function autoAddNewContactToWa(jid, pushName) {
  if (!jid || autoAddNewTimers.has(jid)) return;
  const t = setTimeout(async () => {
    autoAddNewTimers.delete(jid);
    try {
      if (!waReady()) return;
      const c = db.getContact(jid);
      if (!c || c.wa_saved) return;
      const prefer = pushName && !db.isNumericName(pushName) ? pushName : ((c.name && !db.isNumericName(c.name)) ? c.name : '');
      const r = await saveContactToWa(jid, prefer, { syncPhone: false });
      if (r.ok) {
        log(`[new] 新客户 ${jid} 已自动加入 WhatsApp 联系人 (${r.name})`);
        try { db.addEvent(jid, 'contact', `新客户已自动添加到 WhatsApp 联系人：${r.name}`); } catch {}
      } else {
        console.warn(`[new] 新客户自动加入 WhatsApp 联系人失败 ${jid}: ${r.error || '-'}`);
      }
    } catch (e) { console.warn('[new] 自动加入 WhatsApp 联系人异常:', String(e?.message || e).slice(0, 120)); }
  }, 1500);
  if (typeof t.unref === 'function') t.unref();
  autoAddNewTimers.set(jid, t);
}

/** 只查一次 WhatsApp 用户名（USync），快速补昵称，不请求历史同步 */
export async function resolveQuickName(jid) {
  if (!waReady() || typeof sockRef.fetchUsernames !== 'function') return '';
  try {
    const t = waTargets(jid);
    const list = await withTimeout(sockRef.fetchUsernames(t.pn || jid), 4000, '查询 WhatsApp 用户名超时');
    for (const item of list || []) {
      const uname = String(item?.username || '').replace(/^@+/, '').trim();
      if (uname && !db.isNumericName(uname)) {
        const targets = [item?.id, jid, t.pn, t.lid ? `${t.lid}@lid` : ''].filter(Boolean);
        for (const j of targets) applyContactName(j, uname);
        return uname;
      }
    }
  } catch {}
  return '';
}

/** 按需请手机刷新联系人资料（PDO CONTACT_REFRESH_REQUEST=14），全局 60 秒最多一次；结果通过通讯录/应用状态同步异步回写 */
let pdoContactRefreshAt = 0;
export async function requestWaContactRefresh() {
  if (!waReady() || typeof sockRef.sendPeerDataOperationMessage !== 'function') return { ok: false, error: '当前协议版本不支持刷新联系人资料' };
  const now = Date.now();
  if (now - pdoContactRefreshAt < 60000) return { ok: true, throttled: true };
  pdoContactRefreshAt = now;
  try {
    const r = await withTimeout(sockRef.sendPeerDataOperationMessage({ peerDataOperationRequestType: 14 }), 10000, '刷新联系人资料请求超时');
    log(`[contacts] 已向手机发送联系人资料刷新请求: ${r || '-'}`);
    return { ok: true, id: r || '' };
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 160);
    console.warn('[contacts] 刷新联系人资料请求失败:', msg);
    return { ok: false, error: msg };
  }
}

const nameRefreshAt = new Map();
let nameRefreshActive = 0;
const NAME_REFRESH_MAX_ACTIVE = 2;
/** 按需补全单个客户昵称：先查 WhatsApp 用户名（USync），再按 LID 请求该会话按需历史同步（带会话显示名） */
export async function refreshContactName(jid, opts = {}) {
  const before = db.getContact(jid);
  if (!before) return { ok: false, error: '联系人不存在' };
  if (!waReady()) return { ok: false, error: 'WhatsApp 未连接' };
  let updated = false;
  if (!opts.skipQuick) {
    const quick = await resolveQuickName(jid);
    if (quick) updated = true;
  }
  const lastTry = nameRefreshAt.get(jid) || 0;
  if (!updated && !opts.skipHistory && typeof sockRef.fetchMessageHistory === 'function' && Date.now() - lastTry > 60000 && nameRefreshActive < NAME_REFRESH_MAX_ACTIVE) {
    nameRefreshAt.set(jid, Date.now());
    if (nameRefreshAt.size > 500) nameRefreshAt.delete(nameRefreshAt.keys().next().value);
    nameRefreshActive++;
    try {
      const r = await requestChatHistoryForMedia(jid, { force: true });
      if (r.ok && !r.throttled) {
        for (let i = 0; i < 10; i++) {
          await sleep(600);
          const nowC = db.getContact(jid);
          if (nowC && !db.isNumericName(nowC.name)) { updated = true; break; }
        }
      }
    } catch (e) { console.warn('[name] 按需历史同步失败:', String(e.message || e).slice(0, 100)); }
    finally { nameRefreshActive = Math.max(0, nameRefreshActive - 1); }
  }
  const after = db.getContact(jid);
  const hasReal = !!after?.name && !db.isNumericName(after.name);
  let waSaved = null;
  // 只有之前确实由本工作台写入过 WhatsApp 通讯录（wa_saved=1）才自动更新通讯录名字，避免把未添加的老客户误写进手机通讯录
  if (after?.wa_saved && hasReal && before.name !== after.name) {
    waSaved = await saveContactToWa(jid, after.name, { syncPhone: !!after.wa_confirmed });
  }
  return { ok: true, updated: updated || after.name !== before.name, name: after.name, numeric: !hasReal, waSaved };
}

/** 用协议层 USync 批量补全占位名客户（没有昵称/名字是号码）：拿对方 WhatsApp 用户名，低频率、每批最多 25 个 */
let enrichingNames = false;
export async function enrichPlaceholderNames(sock) {
  if (enrichingNames || !sock || typeof sock.fetchUsernames !== 'function' || !waReady()) return 0;
  const rows = db.placeholderNameContacts(25);
  if (!rows.length) return 0;
  enrichingNames = true;
  let updated = 0;
  try {
    for (let i = 0; i < rows.length; i += 10) {
      const chunk = rows.slice(i, i + 10);
      try {
        const list = await sock.fetchUsernames(...chunk.map((r) => r.jid));
        for (const item of list || []) {
          const uname = String(item?.username || '').trim().replace(/^@+/, '');
          if (!uname || !item?.id) continue;
          const jid = String(item.id);
          if (db.setNameIfPlaceholder(jid, uname)) updated++;
          const lid = lidUserOf(jid);
          if (lid) { const p = lidLookup(lid); if (p && db.setNameIfPlaceholder(p, uname)) updated++; }
        }
      } catch (e) { console.warn('[name] USync 用户名补全失败:', String(e.message || e).slice(0, 100)); }
      await sleep(600); // 温和限速，避免触发 WhatsApp 风控
    }
  } finally { enrichingNames = false; }
  if (updated) log(`[name] 协议层补全 ${updated} 个客户昵称/用户名`);
  return updated;
}

/** 从消息 key 解析客户手机号 JID：优先手机号，其次 @lid 映射，再其次保留 @lid 地址（不丢消息） */
function resolveJid(key) {
  if (!key) return '';
  const rj = String(key.remoteJid || '');
  if (/@(g\.us|broadcast|newsletter)$/i.test(rj)) return ''; // 群组/广播/频道一律跳过
  const direct = pnJid(key.remoteJid);
  if (direct) return direct;
  for (const alt of [key.remoteJidAlt, key.senderPn, key.participantAlt]) {
    const p = pnJid(alt);
    if (p) {
      const lid = lidUserOf(key.remoteJid) || lidUserOf(key.participant);
      if (lid) learnLidPair(lid, p);
      return p;
    }
  }
  const lid = lidUserOf(key.remoteJid);
  if (lid) return lidLookup(lid) || `${lid}@lid`;
  return '';
}

/** 把 WhatsApp 的 int64 时间戳（Long 对象 / number / string，单位秒）转成毫秒；解析不了返回 0 */
function waTsMs(v) {
  let sec = 0;
  if (typeof v === 'number') sec = v;
  else if (typeof v === 'string') sec = Number(v) || 0;
  else if (v && typeof v === 'object') {
    if (typeof v.toNumber === 'function') { try { sec = v.toNumber(); } catch {} }
    if (!sec && typeof v.low === 'number') sec = v.low + (Number(v.high) || 0) * 4294967296;
  }
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  if (sec < 1e12) sec *= 1000; // 秒 → 毫秒（已是毫秒则不动）
  return Math.round(sec);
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
    'application/pdf': 'pdf', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/3gpp': '3gp',
    'audio/ogg; codecs=opus': 'ogg', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav',
    'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.ms-excel': 'xls',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'application/vnd.ms-powerpoint': 'ppt',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
    'application/zip': 'zip', 'application/vnd.rar': 'rar', 'text/csv': 'csv', 'text/plain': 'txt',
  };
  if (map[mime]) return map[mime];
  const sub = mime.split('/')[1]?.split(';')[0]?.split('+')[0];
  return String(sub || fallback).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6) || fallback;
}

function mediaPlaceholder(type) {
  return `[${type === 'image' ? '图片' : type === 'video' ? '视频' : type === 'audio' ? '语音' : type === 'document' ? '文件' : type === 'sticker' ? '贴纸' : type === 'contact' ? '联系人' : type === 'location' ? '位置' : type === 'poll' ? '投票' : type}]`;
}
/** 把 WhatsApp 媒体 proto 压成轻量可重建描述（只留下载/重传必需字段，base64 存 32 字节密钥，不含缩略图大二进制） */
function compactWaMedia(media) {
  if (!media || typeof media !== 'object') return null;
  const out = {};
  for (const k of ['url', 'directPath', 'mimetype', 'fileName']) {
    if (media[k] !== undefined && media[k] !== null && String(media[k]) !== '') out[k] = String(media[k]);
  }
  for (const k of ['fileLength', 'mediaKeyTimestamp', 'pageCount', 'seconds', 'width', 'height']) {
    if (media[k] === undefined || media[k] === null) continue;
    const s = String(media[k]);
    if (/^-?\d+$/.test(s)) out[k] = Number(s);
  }
  for (const k of ['mediaKey', 'fileEncSha256', 'fileSha256']) {
    const v = media[k];
    if (!v) continue;
    try {
      const buf = Buffer.isBuffer(v) ? v
        : v instanceof Uint8Array ? Buffer.from(v)
          : typeof v === 'string' ? Buffer.from(v.replace(/^data:;base64,/, ''), 'base64') : null;
      if (buf && buf.length) out[k] = buf.toString('base64');
    } catch {}
  }
  return (out.url || out.directPath) && out.mediaKey ? out : null;
}
/** 从 meta.waMedia 还原可传给 downloadMediaMessage/updateMediaMessage 的媒体对象 */
function expandWaMedia(d) {
  if (!d || typeof d !== 'object') return null;
  const out = {};
  for (const k of ['url', 'directPath', 'mimetype', 'fileName']) if (d[k]) out[k] = String(d[k]);
  for (const k of ['fileLength', 'mediaKeyTimestamp', 'pageCount', 'seconds', 'width', 'height']) if (d[k] !== undefined && d[k] !== null) out[k] = Number(d[k]);
  for (const k of ['mediaKey', 'fileEncSha256', 'fileSha256']) if (typeof d[k] === 'string' && d[k]) out[k] = Buffer.from(d[k], 'base64');
  return out.mediaKey && (out.url || out.directPath) ? out : null;
}
function parseMetaObj(meta) {
  if (!meta || meta === 'orig' || typeof meta !== 'string' || !meta.startsWith('{')) return {};
  try { const o = JSON.parse(meta); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; }
}
function mediaMessageMeta(ad, media, docName) {
  let o = {};
  if (ad) { try { const p = JSON.parse(ad); if (p && typeof p === 'object') o = p; } catch {} }
  if (docName) o.fileName = docName;
  if (media) {
    const n = Number(media.fileLength || 0);
    if (n > 0) o.fileSize = n;
    if (media.mimetype) o.mimetype = String(media.mimetype);
    const wm = compactWaMedia(media);
    if (wm) o.waMedia = wm;
  }
  return Object.keys(o).length ? JSON.stringify(o) : '';
}

function extract(msg) {
  const m = unwrap(msg);
  let text = '';
  let type = 'text';
  let media = null;
  let ctx = null;
  let fileName = '';

  if (m.conversation) text = m.conversation;
  else if (m.extendedTextMessage) { text = m.extendedTextMessage.text || ''; ctx = m.extendedTextMessage.contextInfo; }
  else if (m.imageMessage) { text = m.imageMessage.caption || ''; type = 'image'; media = m.imageMessage; ctx = m.imageMessage.contextInfo; }
  else if (m.videoMessage) { text = m.videoMessage.caption || ''; type = 'video'; media = m.videoMessage; ctx = m.videoMessage.contextInfo; }
  else if (m.documentMessage) { text = m.documentMessage.caption || ''; type = 'document'; media = m.documentMessage; ctx = m.documentMessage.contextInfo; fileName = String(m.documentMessage.fileName || '').slice(0, 120); }
  else if (m.audioMessage) { text = ''; type = 'audio'; media = m.audioMessage; ctx = m.audioMessage.contextInfo; }
  else if (m.stickerMessage) { text = ''; type = 'sticker'; media = m.stickerMessage; ctx = m.stickerMessage.contextInfo; }
  else if (m.contactMessage) { type = 'contact'; const nm = String(m.contactMessage.displayName || '').trim(); const vc = String(m.contactMessage.vcard || ''); const ph = (vc.match(/waid=(\d+)/) || vc.match(/TEL[^:]*:([+\d\s-]{6,})/) || [])[1] || ''; text = `[联系人] ${nm}${ph ? ` +${String(ph).replace(/\D/g, '')}` : ''}`.trim(); }
  else if (m.locationMessage) { type = 'location'; const l = m.locationMessage; const nm = String(l.name || '').trim(); const addr = String(l.address || '').trim(); const lat = Number(l.degreesLatitude || 0), lng = Number(l.degreesLongitude || 0); text = `[位置] ${nm}${addr ? ` ${addr}` : ''}${lat && lng ? ` (${lat}, ${lng}) https://maps.google.com/?q=${lat},${lng}` : ''}`.trim(); }
  else if (m.pollCreationMessage || m.pollCreationMessageV2 || m.pollCreationMessageV3) {
    type = 'poll';
    const p = m.pollCreationMessage || m.pollCreationMessageV2 || m.pollCreationMessageV3 || {};
    const opts = (p.options || []).map((o) => String(o.optionName || '').trim()).filter(Boolean);
    text = `[投票] ${String(p.name || '').trim()}${opts.length ? `\n${opts.map((x, i) => `${i + 1}. ${x}`).join('\n')}` : ''}`.trim();
  }
  else if (!m.protocolMessage && !m.reactionMessage && !m.senderKeyDistributionMessage) { text = ''; }
  else return null; // 协议/表情回应等忽略

  // 回复引用：上下文里带 quotedMessage 时提取被引用内容
  let reply = '';
  if (ctx?.quotedMessage) {
    const qm = unwrap(ctx.quotedMessage);
    let qt = '';
    let qtype = 'text';
    if (qm.conversation) qt = qm.conversation;
    else if (qm.extendedTextMessage) qt = qm.extendedTextMessage.text || '';
    else if (qm.imageMessage) { qtype = 'image'; qt = qm.imageMessage.caption || '图片'; }
    else if (qm.videoMessage) { qtype = 'video'; qt = qm.videoMessage.caption || '视频'; }
    else if (qm.documentMessage) { qtype = 'document'; qt = qm.documentMessage.caption || `文件: ${qm.documentMessage.fileName || ''}`; }
    else if (qm.audioMessage) { qtype = 'audio'; qt = '语音'; }
    else if (qm.stickerMessage) { qtype = 'sticker'; qt = '贴纸'; }
    qt = String(qt || '').trim().slice(0, 300);
    const qid = ctx.stanzaId || '';
    if (qt || qid) {
      const known = qid ? db.getMessage(qid) : null;
      let dir = known?.dir || 'out';
      if (!known && ctx.participant && sockRef?.user?.id) {
        // 引用的是自己发的 → out；引用的是对方发的 → in
        dir = bareUser(ctx.participant) === bareUser(sockRef.user.id) ? 'out' : 'in';
      }
      reply = JSON.stringify({
        id: qid,
        text: known?.text?.slice(0, 300) || qt,
        dir,
        sender: known?.sender || '',
        type: known?.type || qtype,
        media: known?.media || '',
      });
    }
  }

  let ad = '';
  const ext = ctx?.externalAdReply;
  if (ext) {
    ad = JSON.stringify({ title: ext.title || '', body: ext.body || '', sourceUrl: ext.sourceUrl || '', ctwaClid: ext.ctwaClid || ext.sourceId || '' });
  }
  return { text: String(text || '').trim(), type, media, ad, reply, m, fileName };
}

const QUIET_WA_LOGGER = { level: 'silent', trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child() { return QUIET_WA_LOGGER; } };

async function saveMedia(waMsg, media, id, opts = {}) {
  try {
    const mime = String(media?.mimetype || '').toLowerCase();
    const kind = /^image\//.test(mime) ? (mime === 'image/webp' ? 'sticker' : 'image')
      : /^video\//.test(mime) ? 'video' : /^audio\//.test(mime) ? 'audio' : 'document';
    const maxBytes = Number(opts.maxBytes || mediaMaxBytes(kind));
    const size = Number(media?.fileLength || 0);
    if (size > maxBytes) {
      if (!opts.quiet) console.warn(`[media] 跳过超大文件 ${id} (${Math.round(size / 1048576)}MB)`);
      return '';
    }
    const ctx = { logger: QUIET_WA_LOGGER };
    const sock = opts.sock || null;
    if (sock && typeof sock.updateMediaMessage === 'function') ctx.reuploadRequest = (msg) => sock.updateMediaMessage(msg);
    const buf = await downloadMediaMessage(waMsg, 'buffer', {}, ctx);
    if (!buf || !buf.length) return '';
    if (Number(buf.length) > maxBytes) {
      if (!opts.quiet) console.warn(`[media] 实际文件超过上限，取消落盘 ${id} (${Math.round(buf.length / 1048576)}MB > ${Math.round(maxBytes / 1048576)}MB)`);
      return '';
    }
    const ext = mimeExt(media?.mimetype || '', opts.fallbackExt || 'bin');
    const name = `${String(opts.prefix || id).replace(/[^A-Za-z0-9_-]/g, '_')}.${ext}`;
    fs.mkdirSync(config.mediaDir, { recursive: true });
    await fs.promises.writeFile(path.join(config.mediaDir, name), buf);
    return name;
  } catch (e) {
    if (opts.throwOnError) throw e;
    if (!opts.quiet) console.warn('[media] 下载失败:', e.message);
    return '';
  }
}

// ---------- 媒体按需加载：历史消息只存 meta.waMedia 描述，用户点击时才下载；缓存被回收后同样按需回源 ----------
const WA_MEDIA_PROTO_KEY = { image: 'imageMessage', video: 'videoMessage', audio: 'audioMessage', document: 'documentMessage', sticker: 'stickerMessage' };
const mediaLoadInflight = new Map();
function mediaFileExists(name) {
  try {
    const base = path.basename(String(name || ''));
    return !!base && fs.existsSync(path.join(config.mediaDir, base));
  } catch { return false; }
}
async function downloadMediaByMeta(m) {
  const meta = parseMetaObj(m.meta);
  const desc = expandWaMedia(meta && meta.waMedia);
  if (!desc) return { ok: false, error: '缺少媒体原始描述' };
  const protoKey = WA_MEDIA_PROTO_KEY[m.type];
  if (!protoKey) return { ok: false, error: '不支持的媒体类型' };
  const waMsg = { key: { remoteJid: waChatJidOf(m.jid), fromMe: m.dir === 'out', id: m.id }, message: { [protoKey]: desc } };
  const sock = sockFor(m.jid);
  const cap = HIST_MEDIA_CAP[m.type] || 20 * 1024 * 1024;
  const fbExt = meta?.fileName ? String(meta.fileName).split('.').pop() : '';
  try {
    const name = await saveMedia(waMsg, desc, m.id, { maxBytes: cap, quiet: true, prefix: `h-${m.id}`, sock, throwOnError: true, fallbackExt: fbExt });
    return name ? { ok: true, media: name, loaded: true } : { ok: false, error: '下载结果为空' };
  } catch (e) {
    return { ok: false, error: String(e?.message || e || '下载失败').slice(0, 160) };
  }
}
/**
 * 单条媒体按需加载：
 * 1) 本地缓存还在 → 直接返回；
 * 2) meta.waMedia 可用 → 直接向 WhatsApp CDN 下载（过期自动让手机重新上传）；
 * 3) 没有描述或直连失败 → 以紧邻更新的一条消息为锚点向手机按需回源一批历史，拿到新描述后再下载；
 * 4) 成功后写回 messages.media 并通知前端刷新。全程保留消息文本/元数据，不批量预下载。
 */
export async function loadMessageMedia(id) {
  const mid = String(id || '').trim();
  if (!mid) return { ok: false, error: '缺少消息ID' };
  let m = db.getMessage(mid);
  if (!m) return { ok: false, error: '消息不存在' };
  if (!WA_MEDIA_PROTO_KEY[m.type]) return { ok: false, error: '该消息没有可加载的媒体文件' };
  if (m.media) {
    if (mediaFileExists(m.media)) return { ok: true, media: m.media, cached: true };
    db.updateMessage(mid, { media: '' });
    m = { ...m, media: '' };
  }
  if (mediaLoadInflight.has(mid)) return mediaLoadInflight.get(mid);
  const p = (async () => {
    const first = await downloadMediaByMeta(m);
    if (first.ok && first.media) {
      db.updateMessage(mid, { media: first.media });
      ssePublish('refresh', { jid: m.jid, kind: 'media', id: mid });
      return first;
    }
    // 直连失败 / 缺少描述：用“紧邻更新的一条消息”作锚点，请求包含目标消息的那一批历史
    const after = db.getMessageAfter(m.jid, m.ts, m._rid || 0);
    if (!after) return { ok: false, error: first.error ? `原文件暂不可用：${first.error}` : '手机上找不到可用于回源的消息锚点' };
    const h = await fetchHistoryFromPhone(m.jid, after, { count: 50, timeoutMs: 9000 });
    if (!h.ok) return { ok: false, error: h.error || '向手机请求原文件失败', timeout: !!h.timeout, busy: !!h.busy };
    const fresh = db.getMessage(mid);
    if (!fresh) return { ok: false, error: '手机返回的历史中未找到该消息' };
    const second = await downloadMediaByMeta(fresh);
    if (second.ok && second.media) {
      db.updateMessage(mid, { media: second.media });
      ssePublish('refresh', { jid: fresh.jid, kind: 'media', id: mid });
      return { ...second, viaHistory: true };
    }
    return { ok: false, error: '手机上这条原文件已过期或已被清理，无法恢复' };
  })();
  mediaLoadInflight.set(mid, p);
  try { return await p; } finally { mediaLoadInflight.delete(mid); }
}

// ---------- 历史媒体回填队列：单并发、低频、带大小上限，避免一次性下载 100+ 图片拖慢 2 核小服务器 ----------
// 历史消息导入时只拿到 WhatsApp 的历史元数据；这里在后台逐个下载落盘并回写 messages.media，前端轮询自动显示。
const HIST_MEDIA_CAP = { image: 30 * 1024 * 1024, sticker: 4 * 1024 * 1024, video: 100 * 1024 * 1024, audio: 32 * 1024 * 1024, document: 200 * 1024 * 1024 };
const histMediaQueue = [];
const histMediaQueued = new Set();
let histMediaBusy = false;
let histMediaTimer = null;
const histMediaStat = { ok: 0, fail: 0, skip: 0 };

function scheduleHistMedia(delay = 350) {
  if (histMediaTimer || histMediaBusy) return;
  histMediaTimer = setTimeout(() => { histMediaTimer = null; pumpHistoryMedia(); }, delay);
  if (histMediaTimer.unref) histMediaTimer.unref();
}

/** 把一条历史/补发媒体加入后台下载队列（按消息 id 去重，队列封顶 400 条） */
function queueHistoryMedia(job) {
  if (!job || !job.id || !job.waMsg || histMediaQueued.has(job.id)) return;
  if (histMediaQueue.length >= 400) return;
  histMediaQueued.add(job.id);
  histMediaQueue.push(job);
  scheduleHistMedia(1200);
}

async function pumpHistoryMedia() {
  if (histMediaBusy) return;
  const job = histMediaQueue.shift();
  if (!job) {
    if (histMediaStat.ok || histMediaStat.fail || histMediaStat.skip) {
      log(`[media] 历史媒体后台处理：成功 ${histMediaStat.ok} / 失败或过期 ${histMediaStat.fail} / 跳过 ${histMediaStat.skip}`);
      histMediaStat.ok = histMediaStat.fail = histMediaStat.skip = 0;
    }
    return;
  }
  histMediaBusy = true;
  try {
    const known = db.getMessage(job.id);
    if (!known || known.media) { histMediaStat.skip++; return; }
    const cap = HIST_MEDIA_CAP[job.type] || 10 * 1024 * 1024;
    if (Number(job.fileLength || 0) > cap) { histMediaStat.skip++; return; }
    const name = await saveMedia(job.waMsg, { mimetype: job.mimetype || '', fileLength: job.fileLength || 0 }, job.id, {
      maxBytes: cap, quiet: true, prefix: `h-${job.id}`, sock: sockFor(job.jid),
    });
    if (name) {
      db.updateMessage(job.id, { media: name });
      histMediaStat.ok++;
    } else {
      histMediaStat.fail++;
    }
  } catch (e) {
    histMediaStat.fail++;
  } finally {
    histMediaQueued.delete(job.id);
    histMediaBusy = false;
    if (histMediaQueue.length) scheduleHistMedia(300);
    else scheduleHistMedia(1500); // 让最后一轮统计日志能打印
  }
}

/** 轻量拟人发送：先亮“正在输入”让客户立刻看到反馈，再做短延迟发出；返回消息 id
 *  旧版固定等 1.6–4.2s + 最长 2.4s 打字延迟，一条回复要 4–7 秒才发出；现降到约 0.5–1.7s，兼顾效率与防风控 */
export async function sendPaced(jid, text, shouldAbort = null) {
  if (!waReady(jid)) throw new Error('WhatsApp 未连接，请先在设置里扫码连接');
  const sock = sockFor(jid);
  const min = config.ai.paceMinMs, max = config.ai.paceMaxMs;
  const base = Math.floor(min + Math.random() * Math.max(0, max - min));
  const extra = Math.min(1100, Math.floor(280 + String(text || '').length * 12));
  try { await sock.sendPresenceUpdate('composing', jid); } catch {}
  // 分片等待：等待期间客户又发来新消息（改数量/改需求）时立刻放弃这条过期草稿，绝不发出去
  const deadline = Date.now() + base + extra;
  while (Date.now() < deadline) {
    await sleep(Math.min(150, Math.max(1, deadline - Date.now())));
    if (typeof shouldAbort === 'function' && shouldAbort()) {
      try { sock.sendPresenceUpdate('paused', jid).catch(() => {}); } catch {}
      return { aborted: true };
    }
  }
  if (typeof shouldAbort === 'function' && shouldAbort()) {
    try { sock.sendPresenceUpdate('paused', jid).catch(() => {}); } catch {}
    return { aborted: true };
  }
  if (db.getOutCountToday() >= config.ai.maxOutPerDay) throw new Error('今日出站已达上限');
  const sent = await sock.sendMessage(jid, { text });
  // 发送后再清输入状态，不阻塞消息落库与界面回显
  sock.sendPresenceUpdate('paused', jid).catch(() => {});
  const id = sent?.key?.id || '';
  if (id) trackSentId(id);
  db.bumpOutCount();
  return id;
}
setSendFn(sendPaced);

/** AI 自动发送产品图（按知识库匹配到的官网产品图）：下载图片→发送→落盘回显；不改变会话接管状态，不触发翻译 */
export async function sendAiImage(jid, url, caption = '', meta = {}, shouldAbort = null) {
  const cancelled = () => {
    const c = db.getContact(jid);
    return !c || c.status !== 'ai' || c.ai_followup_hold_reason === 'customer_stop'
      || db.getSetting('ai_global') !== '1' || shouldAbort?.();
  };
  if (cancelled()) return { ok: false, aborted: true };
  if (!waReady(jid)) throw new Error('WhatsApp 未连接');
  const sock = sockFor(jid);
  if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('图片地址不合法');
  if (db.getOutCountToday() >= config.ai.maxOutPerDay) throw new Error('今日出站已达上限');
  const resp = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!resp.ok) throw new Error(`图片下载失败 HTTP ${resp.status}`);
  const mime = String(resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!/^image\//.test(mime)) throw new Error(`不是图片类型：${mime || '未知'}`);
  const buf = Buffer.from(await resp.arrayBuffer());
  if (!buf.length || buf.length > 8 * 1024 * 1024) throw new Error('图片大小异常');
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'jpg';
  const now = Date.now();
  const mid = `aiimg-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const storedName = `${mid}.${ext}`;
  fs.mkdirSync(config.mediaDir, { recursive: true });
  const fp = path.join(config.mediaDir, storedName);
  fs.writeFileSync(fp, buf);
  const cap = String(caption || '').trim().slice(0, 1024);
  // 产品标题若来自知识库且含中文，发送前强制翻译成客户语言；译文失败/仍含中文则不发送该图
  let outCap = cap;
  if (HAN_RE.test(cap)) {
    const tgt = outgoingTargetLang(db.getContact(jid));
    let translated = '';
    try { translated = await translateToLang(cap, tgt, { priority: false }); } catch (e) { translated = ''; }
    if (!translated || HAN_RE.test(translated)) {
      try { fs.unlinkSync(fp); } catch {}
      throw new Error('产品图说明翻译失败，已跳过发送');
    }
    outCap = String(translated).trim();
  }
  if (cancelled() || !redlineCheck(outCap).ok || db.getOutCountToday() >= config.ai.maxOutPerDay) {
    try { fs.unlinkSync(fp); } catch {}
    return { ok: false, aborted: true };
  }
  let sent;
  try {
    sent = await sock.sendMessage(jid, { image: buf, mimetype: mime, caption: outCap });
  } catch (e) { try { fs.unlinkSync(fp); } catch {} throw Object.assign(e, { deliveryUnknown: true }); }
  const sentId = sent?.key?.id || mid;
  if (sent?.key?.id) trackSentId(sent.key.id);
  db.bumpOutCount();
  db.addMessage({
    id: sentId, jid, dir: 'out', sender: 'ai', type: 'image', text: outCap, translated: '', media: storedName,
    ts: now, wa_ts: now, ack: 1, ack_ts: now, meta: JSON.stringify({ ...(meta || {}), ai: 1, productImage: 1 }),
  });
  db.bumpLastTs(jid, now);
  pushMsgEvent(jid, sentId);
  return { ok: true, id: sentId, media: storedName };
}
setMediaSendFn(sendAiImage);

/** 人工即时发送：不等待模拟打字延迟（翻译完立刻发），保证你网页发消息给客户是秒发 */
function protoQuoted(jid, info) {
  if (!info || !info.id) return undefined;
  return {
    key: { remoteJid: jid, fromMe: info.dir === 'out', id: info.id },
    message: { conversation: String(info.text || ' ').slice(0, 500) },
  };
}
export async function sendNow(jid, text, opts = {}) {
  const sock = resolveSendSock(jid, opts.accountId || '');
  if (db.getOutCountToday() >= config.ai.maxOutPerDay) throw new Error('今日出站已达上限');
  const quoted = protoQuoted(jid, opts.quoted);
  let sent;
  try {
    sent = await sock.sendMessage(jid, { text }, quoted ? { quoted } : undefined);
  } catch (e) {
    // 被引用的旧消息可能已不在对方服务器，退化为普通文本发送，确保消息不丢
    if (!quoted) throw e;
    console.warn('[send] 引用回复失败，改为普通发送:', e.message);
    sent = await sock.sendMessage(jid, { text });
  }
  const id = sent?.key?.id || '';
  if (id) trackSentId(id);
  db.bumpOutCount();
  return id;
}

/** 由被回复消息构造引用信息（存 DB reply_to 字段 + 协议层 quoted） */
function buildReplyTo(jid, replyId) {
  if (!replyId) return { stored: '', quoted: null };
  const m = db.getMessage(String(replyId));
  if (!m || m.jid !== jid) return { stored: '', quoted: null };
  const preview = String(m.text || '').trim() || (m.type === 'image' ? '图片' : m.type === 'video' ? '视频' : m.type === 'audio' ? '语音' : m.type === 'document' ? '文件' : '');
  const info = { id: m.id, text: preview.slice(0, 300), dir: m.dir, sender: m.sender, type: m.type || 'text', media: m.media || '' };
  return { stored: JSON.stringify(info), quoted: info };
}

async function handleOne(sock, m, accId = 'main') {
  const jid = resolveJid(m.key);
  if (!jid) return; // 跳过群组/频道/状态/无法映射到手机号的 @lid
  setJidAccount(jid, accId);
  const id = m.key.id || `${Date.now()}`;
  const waTs = waTsMs(m.messageTimestamp) || Date.now();
  const fromMe = !!m.key.fromMe;
  const raw = unwrap(m.message);
  // 表情回应（reactionMessage）：更新被回应消息的 reaction，不建会话、不算未读
  if (raw?.reactionMessage) {
    const r = raw.reactionMessage;
    const targetId = r.key?.id;
    const target = targetId ? db.getMessage(targetId) : null;
    if (target) {
      try {
        db.setReaction(targetId, String(r.text || '').trim());
        ssePublish('msg', { jid: target.jid, message: db.getMessage(targetId), contact: db.getContact(target.jid) });
      } catch {}
    }
    return;
  }
  const ex = extract(m.message);
  if (!ex) return;
  const { text, type, media, ad, reply, fileName: docName } = ex;
  if (!fromMe && !text && !media) return; // 协议/空内容消息不建会话

  if (fromMe) {
    if (sentIds.has(id) || db.hasMessage(id)) return; // 自己程序发的回声
    // 手机/其它设备手动发的 → 人工已接手
    db.touchContact(jid, '', '', { accountId: accId });
    let mediaName = '';
    if (media) mediaName = await saveMedia(m, media, id, { sock });
    const fallbackText = text || (media ? mediaPlaceholder(type) : '');
    db.addMessage({ id, jid, dir: 'out', sender: 'human', type, text: fallbackText, media: mediaName, ts: Date.now(), wa_ts: waTs, ack: ackFromWaStatus(m.status) || 1, ack_ts: Date.now(), meta: mediaMessageMeta(ad, media, docName), reply_to: reply || '' });
    if (media && !mediaName) queueHistoryMedia({ waMsg: m, id, jid, type, mimetype: media.mimetype || '', fileLength: Number(media.fileLength || 0) });
    db.bumpLastTs(jid, Date.now());
    const c = db.getContact(jid);
    if (c && (c.status === 'ai' || c.needs_human)) {
      cancelScheduledAi(jid);
      db.updateContact(jid, { status: 'human', needs_human: 0, ai_next_followup_at: 0, ...humanTakeoverHoldPatch(c) });
      if (c.status === 'ai') log(`[takeover] 检测到手机手动回复，AI 已暂停: ${jid}`);
      else if (c.needs_human) log(`[takeover] 检测到手机手动回复，已清除待人工提醒: ${jid}`);
    } else if (c) {
      db.updateContact(jid, humanTakeoverHoldPatch(c));
    }
    pushMsgEvent(jid, id, { contactChanged: true });
    return;
  }

  if (!text && !media) return;
  if (db.hasMessage(id)) return;

  // 媒体落盘（实时单条仍即时下载，保证 AI 看图与当前对话体验；历史批量改懒加载）
  let mediaName = '';
  if (media) mediaName = await saveMedia(m, media, id, { sock });

  const pushName = m.pushName || '';
  const { contact, isNew } = db.touchContact(jid, pushName, ad, { accountId: accId });
  const metaIn = mediaMessageMeta(ad, media, docName);
  db.addMessage({ id, jid, dir: 'in', sender: 'customer', type, text: text || mediaPlaceholder(type), media: mediaName, ts: Date.now(), wa_ts: waTs, meta: metaIn, reply_to: reply || '' });
  if (media && !mediaName) {
    // 首次下载失败（媒体刚上传还没就绪/网络抖动）：交给低频后台队列重试并回写
    queueHistoryMedia({ waMsg: m, id, jid, type, mimetype: media.mimetype || '', fileLength: Number(media.fileLength || 0) });
  }
  db.bumpLastTs(jid, Date.now());
  db.bumpUnread(jid);

  // 客户回复了：清空下次跟进排期，让 AI 本轮回复后按设置间隔重新计时；累计跟进次数 ai_followups 不清零（达到设置上限后永久停止）
  // 若本轮客户说“明天/晚点/看完目录再回复/let you know”或明确拒绝，立刻挂起自动跟进
  const turnHistory = db.getRecentMessages(jid, 12);
  const turnIntent = analyzeFollowupIntent(currentTurnInboundTexts(turnHistory));
  const stopped = contact.ai_followup_hold_reason === 'customer_stop' || turnIntent.stop;
  if (stopped) {
    cancelScheduledAi(jid);
    db.updateContact(jid, { status: 'human', needs_human: 1, ai_followup_on:0, ai_next_followup_at: 0, ai_followup_hold: 1,
      ai_followup_hold_ts: contact.ai_followup_hold_reason === 'customer_stop' ? contact.ai_followup_hold_ts : Date.now(),
      ai_followup_hold_reason: 'customer_stop' });
    if (contact.ai_followup_hold_reason !== 'customer_stop') db.addEvent(jid, 'handoff', '客户要求停联，已取消自动回复和跟进');
  } else if(contact.alert_kind&&contact.alert_kind!=='verification'){
    cancelScheduledAi(jid);
    db.updateContact(jid,{status:'human',needs_human:1,ai_followup_on:0,ai_next_followup_at:0,...humanTakeoverHoldPatch(contact)});
  } else {
    db.updateContact(jid, { ai_next_followup_at: 0, ai_followup_hold: turnIntent.hold ? 1 : 0,
      ai_followup_hold_ts: turnIntent.hold ? Date.now() : 0, ai_followup_hold_reason: turnIntent.reason });
  }
  if (turnIntent.hold) {
    log(`[follow-up] ${turnIntent.stop ? '客户明确拒绝' : '客户约定未来再聊'}，已暂停自动跟进: ${jid}`);
  }

  // 之前是 closed（C类）但客户又主动来了 → 仅在 AI 接待总开关打开时重新交给 AI 接待一轮
  if (!stopped && contact.status === 'closed' && (!contact.alert_kind||contact.alert_kind==='verification') && String(db.getSetting('ai_global') || '0') === '1') {
    db.updateContact(jid, { status: 'ai', bot_turns: 0 });
    log(`[reopen] 已关闭客户再次来信，重新启用 AI: ${jid}`);
  }
  if (isNew) {
    log(`[new] 新客户 ${jid} (${pushName || '-'})，已自动添加到联系人`);
    autoAddNewContactToWa(jid, pushName);
  }
  // 毫秒级推送：客户来信一入库就推给网页，左侧列表立刻置顶、当前会话直接冒泡，不等翻译/AI
  pushMsgEvent(jid, id);

  // 先把客户原话翻成中文（气泡即时可见），不占用该客户的 AI 队列：翻译再慢也不能挡住 AI 生成回复
  void (async () => {
    try {
      const c0 = db.getContact(jid);
      if (!c0 || c0.auto_translate === 0) return; // 该客户关闭了自动翻译
      if (!text || text.startsWith('[')) return;
      const zh = await translateToZh(text);
      if (zh) { db.setTranslated(id, zh); ssePublish('translate', { jid, id, translated: zh }); }
    } catch (e) { console.warn('[tr] 译中失败:', e.message); }
  })();
  // 客户发来图片：后台并发识别（OCR 标题/SKU/URL + 官网图片指纹 + 视觉复核），结果写入该消息 meta；
  // 独立并发池不阻塞文字消息，AI 回复前等待本客户待识别图片完成（有超时上限），客户连发文字+多图也能全部带上
  if (type === 'image' && mediaName) {
    incImagePending(jid);
    runVisionJob(async () => {
      try {
        const fp = path.join(config.mediaDir, mediaName);
        const rec = await recognizeInboundImage(fp, { lang: (db.getContact(jid) || {}).lang || 'en', mediaName });
        const cur = db.getMessage(id);
        let metaObj = {};
        try { metaObj = JSON.parse(cur?.meta || '{}') || {}; } catch {}
        metaObj.image_recognition = rec;
        db.updateMessage(id, { meta: JSON.stringify(metaObj) });
        ssePublish('refresh', { jid, kind: 'vision', id });
        log(`[vision] 图片识别 ${id}: ok=${rec.ok} bag=${rec.is_bag} cat=${rec.category || '-'} shot=${rec.is_screenshot} best=${rec.best?.sku || rec.best?.slug || '-'} conf=${rec.confidence} method=${rec.match_method}${rec.error ? ` err=${rec.error}` : ''}`);
      } catch (e) {
        console.warn('[vision] 图片识别异常:', String(e?.message || e).slice(0, 200));
      } finally {
        decImagePending(jid);
      }
    });
  }
  const cAfter = db.getContact(jid);
  if (cAfter && cAfter.status === 'ai' && String(db.getSetting('ai_global') || '0') === '1') scheduleAiReply(jid);
}

export async function handleMessages(sock, msgs, accId = 'main') {
  for (const m of msgs || []) {
    try { await handleOne(sock, m, accId); } catch (e) { console.error('[msg] 处理失败:', e.message); }
  }
}

// ---------- 历史聊天记录导入（配对/重连时 WhatsApp 推送的旧消息，以及用户按需向手机拉取的更早批次） ----------
// 类 WhatsApp 网页版：文本与元数据长期保留；历史媒体只保存 meta.waMedia 轻量描述，用户点击某条媒体时才按需下载。
// 普通历史导入忽略 HISTORY_DAYS 之前的消息（之后可向上翻按需拉取）；on-demand 批次不受天数/总条数上限限制。
const HISTORY_DAYS = Number(process.env.HISTORY_DAYS || 3650);
const HISTORY_MAX_MESSAGES = Number(process.env.HISTORY_MAX_MESSAGES || 50000);
let historyImported = 0;

// 历史同步结构快照：每个进程只在第一次收到历史包时写一份（脱敏：不含手机号/消息正文），用于远程排查格式问题
let historySnapDone = false;
function dumpHistorySample(ev) {
  if (historySnapDone) return;
  if (!(ev.messages?.length || ev.chats?.length || ev.contacts?.length)) return;
  historySnapDone = true;
  try {
    const mask = (s) => String(s || '').replace(/\d{4,}/g, '***');
    const sample = {
      at: new Date().toISOString(),
      counts: { chats: ev.chats?.length || 0, msgs: ev.messages?.length || 0, contacts: ev.contacts?.length || 0, lidPnMappings: ev.lidPnMappings?.length || 0 },
      syncType: ev.syncType || '', isLatest: ev.isLatest ?? null, progress: ev.progress ?? null,
      chat0: ev.chats?.[0] ? { keys: Object.keys(ev.chats[0]), id: mask(ev.chats[0].id), hasLidJid: !!ev.chats[0].lidJid, hasPnJid: !!ev.chats[0].pnJid } : null,
      contact0: ev.contacts?.[0] ? { keys: Object.keys(ev.contacts[0]), id: mask(ev.contacts[0].id), hasPhoneNumber: !!ev.contacts[0].phoneNumber, hasLid: !!ev.contacts[0].lid } : null,
      msgs0: (ev.messages || []).slice(0, 3).map((m) => ({
        keyKeys: Object.keys(m.key || {}),
        remoteJid: mask(m.key?.remoteJid), hasAlt: !!m.key?.remoteJidAlt, fromMe: !!m.key?.fromMe,
        tsType: typeof m.messageTimestamp,
        ts: m.messageTimestamp && typeof m.messageTimestamp === 'object' ? { keys: Object.keys(m.messageTimestamp), toNumber: typeof m.messageTimestamp.toNumber } : m.messageTimestamp,
        contentKeys: Object.keys(m.message || {}).slice(0, 6),
      })),
      mapping0: ev.lidPnMappings?.[0] ? { keys: Object.keys(ev.lidPnMappings[0]) } : null,
    };
    const dir = path.join(path.dirname(config.dbFile), '..', 'logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'history-debug.json'), JSON.stringify(sample, null, 1));
  } catch {}
}

export async function importHistory(ev = {}, accId = 'main') {
  dumpHistorySample(ev);
  const chats = ev.chats || [];
  const msgs = ev.messages || [];
  const contacts = ev.contacts || [];
  const isOnDemand = isOnDemandHistoryEvent(ev);
  const cutoff = Date.now() - HISTORY_DAYS * 86400 * 1000;

  // 1) 先收集 LID→手机号 映射（Baileys 会把历史同步里的 lidPnMappings 一起给出）
  let learned = 0;
  const learn = (lid, pnRaw) => {
    const l = lidUserOf(lid);
    const p = pnJid(pnRaw);
    if (!l || !p) return;
    if (lidMap.get(l) !== p) {
      lidMap.set(l, p); learned++;
      // 已有按 LID 存的旧客户：立刻归并到手机号，历史消息跟着迁移
      db.mergeContactJid(`${l}@lid`, p);
      db.mergeContactJid(`${l}@hosted.lid`, p);
    }
  };
  for (const p of ev.lidPnMappings || []) learn(p.lid, p.pn);
  for (const c of contacts) {
    learn(c.lid, c.phoneNumber);
    learn(c.id, c.phoneNumber);
    learn(c.lid || c.id, c.id);
  }
  for (const ch of chats) {
    learn(ch.lidJid || ch.accountLid, ch.pnJid);
    learn(ch.id, ch.pnJid);
    learn(ch.lidJid || ch.accountLid || ch.id, ch.id);
  }
  if (learned) {
    while (lidMap.size > LID_MAP_MAX) lidMap.delete(lidMap.keys().next().value);
    try { fs.writeFileSync(LID_FILE, JSON.stringify(Object.fromEntries(lidMap))); } catch {}
  }

  // 2) 昵称表：按解析后的手机号 JID 存昵称
  const nameMap = new Map();
  const putName = (j, n) => {
    if (!j || !n) return;
    const clean = String(n).trim();
    if (!clean) return;
    const old = nameMap.get(j);
    // 已经存了真实昵称就不被号码式名字覆盖；反之把号码式名字升级成真实昵称
    if (!old) { nameMap.set(j, clean); return; }
    if (db.isNumericName(old) && !db.isNumericName(clean)) nameMap.set(j, clean);
  };
  const pnToLid = new Map();
  for (const [l, p] of lidMap) { if (!pnToLid.has(p)) pnToLid.set(p, l); }
  const putAll = (j, n) => {
    if (!j || !n) return;
    const clean = String(n).trim();
    if (!clean) return;
    putName(j, clean);
    // LID 与手机号都登记同一昵称，消息无论以哪种 JID 落库都能拿到名字
    if (isLidUser(j)) {
      const p = lidMap.get(bareUser(j));
      if (p) putName(p, clean);
    } else {
      const l = pnToLid.get(j);
      if (l) putName(`${l}@lid`, clean);
    }
  };
  const resolveDirectoryJid = (idRaw, lidRaw, pnRaw) => {
    const p = pnJid(pnRaw) || pnJid(idRaw);
    if (p) return p;
    const l = (lidUserOf(lidRaw) || lidUserOf(idRaw));
    if (l) return lidLookup(l) || `${l}@lid`;
    return '';
  };
  for (const c of contacts) {
    const j = resolveDirectoryJid(c.id, c.lid, c.phoneNumber);
    putAll(j, db.bestName(c.name, c.notify, c.verifiedName, c.username));
    const pn = pnJid(c.phoneNumber) || pnJid(c.id);
    if (pn) putAll(pn, db.bestName(c.name, c.notify, c.verifiedName, c.username));
    const l = lidUserOf(c.lid) || lidUserOf(c.id);
    if (l) putAll(`${l}@lid`, db.bestName(c.name, c.notify, c.verifiedName, c.username));
  }
  for (const ch of chats) {
    const j = resolveDirectoryJid(ch.id, ch.lidJid || ch.accountLid, ch.pnJid);
    putAll(j, db.bestName(ch.name, ch.displayName, ch.username));
  }
  // 历史同步里单独一批 PUSH_NAME 联系人（只有 id + notify）以前只写进临时 nameMap 就丢了：
  // 这里立即回填到数据库已有联系人（只替换空/号码占位名，不覆盖真实昵称/人工修改）
  for (const [l, p] of lidMap) { if (p && !pnToLid.has(p)) pnToLid.set(p, l); }
  const applyNameMap = () => {
    let n = 0;
    for (const [j, name] of nameMap) {
      if (!j || !name || db.isNumericName(name)) continue;
      if (db.setNameIfPlaceholder(j, name)) n++;
      const lid = lidUserOf(j);
      if (lid) {
        const p = lidLookup(lid);
        if (p && db.setNameIfPlaceholder(p, name)) n++;
      } else {
        const l = pnToLid.get(j);
        if (l && db.setNameIfPlaceholder(`${l}@lid`, name)) n++;
      }
    }
    return n;
  };
  const nameBackfilled = applyNameMap();
  if (nameBackfilled) log(`[history] 通讯录/推送名回填 ${nameBackfilled} 个客户昵称`);

  let added = 0, skippedOld = 0, skippedNoJid = 0, skippedEmpty = 0, mediaDescriptors = 0;
  const lastByJid = new Map();
  const historyNewContacts = [];
  // 整批放进一个事务：几千条历史消息一次提交，写入快、不长时间占用数据库锁
  db.runInTransaction(() => {
    for (const m of msgs) {
      if (historyImported >= HISTORY_MAX_MESSAGES && !isOnDemand) break;
      if (!m || !m.key) continue;
      const jid = resolveJid(m.key);
      if (!jid) { skippedNoJid++; continue; }
      const id = m.key.id;
      if (!id) continue;
      const waTs = waTsMs(m.messageTimestamp);
      if (!waTs || (!isOnDemand && waTs < cutoff)) { skippedOld++; continue; }
      const ex = extract(m.message);
      if (!ex) { skippedEmpty++; continue; }
      const { text, type, ad, media, fileName: docName } = ex;
      // 已入库消息：按需重同步回来时只补全 meta.waMedia 原始媒体描述（不重复建消息、不自动下载媒体）
      if (db.hasMessage(id)) {
        if (media && type !== 'text') {
          const known = db.getMessage(id);
          if (known) {
            const oldMeta = parseMetaObj(known.meta);
            const newMeta = parseMetaObj(mediaMessageMeta(ad, media, docName));
            if (newMeta.waMedia && (!oldMeta.waMedia || !known.media)) {
              try { db.updateMessage(id, { meta: JSON.stringify({ ...oldMeta, ...newMeta }) }); mediaDescriptors++; } catch {}
            }
          }
        }
        continue;
      }
      const fromMe = !!m.key.fromMe;
      // 纯空文本/无内容（如仅 messageContextInfo 的系统消息）不建会话
      if (!text && !media) { skippedEmpty++; continue; }
      const name = (!fromMe && db.bestName(nameMap.get(jid), m.pushName)) || nameMap.get(jid) || '';
      // 历史会话不自动保存，留到用户在对话页点击「添加联系人」确认；实时新会话才自动保存
      const { isNew } = db.touchContact(jid, fromMe ? '' : name, ad || '', { autoSaved: false, accountId: accId });
      if (isNew) {
        db.updateContact(jid, { status: 'human', needs_human: 0, unread: 0, last_ts: waTs, ai_followup_on: 0, ai_next_followup_at: 0 });
        historyNewContacts.push(jid);
      }
      db.addMessage({
        id, jid, dir: fromMe ? 'out' : 'in', sender: fromMe ? 'human' : 'customer', type,
        text: text || mediaPlaceholder(type), ts: waTs, wa_ts: waTs,
        ack: fromMe ? ackFromWaStatus(m.status) : 0, ack_ts: 0,
        meta: mediaMessageMeta(ad, media, docName),
      });
      if (media) mediaDescriptors++;
      added++; historyImported++;
      const prev = lastByJid.get(jid) || 0;
      if (waTs > prev) lastByJid.set(jid, waTs);
    }
    // 联系人排序时间 = 该会话最后一条消息的时间（从 messages 表直接算，避免被导入时刻/同步事件覆盖成"今天"）
    const recalc = db.db.prepare('UPDATE contacts SET last_ts = COALESCE((SELECT MAX(ts) FROM messages WHERE messages.jid = ?), 0) WHERE jid = ?');
    for (const jid of lastByJid.keys()) recalc.run(jid, jid);
  });
  // 历史媒体不再自动下载：meta.waMedia 已随消息落库，用户点击气泡里的「加载」时再按需向手机取原文件
  migrateLidContacts();
  const backfilled2 = applyNameMap();
  if (backfilled2) log(`[history] 合并后再次回填 ${backfilled2} 个客户昵称`);
  for (const jid of historyNewContacts) log(`[history] 导入历史客户 ${jid} (${nameMap.get(jid) || '-'})`);
  const stats = { added, skippedOld, skippedNoJid, skippedEmpty, mediaDescriptors, isOnDemand };
  if (isOnDemand) {
    log(`[history] 按需历史批次：新增 ${added} 条，媒体描述 ${mediaDescriptors} 条（无JID ${skippedNoJid} / 空内容 ${skippedEmpty}）`);
    resolveOnDemandWaiter(stats, ev);
  } else if (added) {
    console.log(new Date().toISOString(), `[history] 本批导入 ${added} 条消息，累计 ${historyImported} 条，涉及 ${lastByJid.size} 个会话（跳过: 无JID ${skippedNoJid} / 超期 ${skippedOld} / 空内容 ${skippedEmpty}）`);
  }
  return stats;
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
// 人工点「立即翻译」单独限速（60 次/分钟），不被后台历史翻译额度挤占，点一下就能翻
const manualCalls = [];
function manualCanCall(perMinute = 60) {
  const cut = Date.now() - 60000;
  while (manualCalls.length && manualCalls[0] < cut) manualCalls.shift();
  return manualCalls.length < perMinute;
}

function trPrune() {
  const cut = Date.now() - 60000;
  while (trCalls.length && trCalls[0] < cut) trCalls.shift();
}
function trCanCall() { trPrune(); return trCalls.length < TR.perMinute; }

export function translateContactPending(jid, limit = TR.batch) {
  if (!jid || trActive.has(jid) || trQueued.has(jid)) return;
  if (trWaiting.length >= 300) return; // 排队上限：防极端情况内存膨胀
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
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!trCanCall()) {
      // 本轮额度用完：把该会话剩余未翻条数放回队尾，稍后继续
      const remain = Math.max(1, rows.length - i);
      if (!trQueued.has(jid)) { trQueued.add(jid); trWaiting.push({ jid, limit: remain }); }
      return;
    }
    trCalls.push(Date.now());
    try {
      const text = r.text.length > TR.maxTextLen ? r.text.slice(0, TR.maxTextLen) : r.text;
      const { zh, lang } = await translateInbound(text);
      if (zh) { db.setTranslated(r.id, zh); try { ssePublish('translate', { jid, id: r.id, translated: zh }); } catch {} } // 译文入库并实时推送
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

// ---------- 媒体缓存回收（类 WhatsApp：文本/资料长期保留，媒体是可回收缓存） ----------
// 默认不按天数删媒体；只在缓存总量超过 MEDIA_CACHE_MAX_MB（默认 20GB）时，从最久未访问的开始回收。
// 只回收 meta 里已有 waMedia 描述的可恢复文件；回收后清空对应消息 media 字段，用户点击该条时按需向手机重新取回。
// 未保存描述的文件（如 AI 产品图、历史无描述文件）不主动回收，避免不可恢复；如显式设置正数 MEDIA_RETENTION_DAYS 才按天回收可恢复缓存。
export function cleanupMedia({
  maxTotalMB = Number(process.env.MEDIA_CACHE_MAX_MB || process.env.MEDIA_MAX_TOTAL_MB || 20480),
  maxAgeDays = process.env.MEDIA_RETENTION_DAYS ? Number(process.env.MEDIA_RETENTION_DAYS) : 0,
} = {}) {
  try {
    if (!fs.existsSync(config.mediaDir)) return 0;
    const capMB = Number(maxTotalMB);
    const cap = (Number.isFinite(capMB) && capMB > 0 ? capMB : 20480) * 1024 * 1024;
    const ageDays = Number(maxAgeDays);
    const useAge = Number.isFinite(ageDays) && ageDays > 0;
    const cut = useAge ? Date.now() - ageDays * 86400000 : 0;
    const now = Date.now();
    const evictable = typeof db.getEvictableMediaNames === 'function' ? db.getEvictableMediaNames() : new Set();
    let files = fs.readdirSync(config.mediaDir).map((n) => {
      const fp = path.join(config.mediaDir, n);
      try {
        const st = fs.statSync(fp);
        if (!st.isFile()) return null;
        return { name: n, fp, size: st.size, mtime: st.mtimeMs, lastUsed: Math.max(st.atimeMs || 0, st.mtimeMs || 0) };
      } catch { return null; }
    }).filter(Boolean);
    let total = files.reduce((s, f) => s + f.size, 0);
    let removed = 0, removedBytes = 0;
    const cleared = [];
    const drop = (f) => {
      try { fs.unlinkSync(f.fp); removed++; removedBytes += f.size; total -= f.size; if (evictable.has(f.name)) cleared.push(f.name); return true; } catch { return false; }
    };
    // 1) 仅显式开启时才按天回收（且只回收可恢复缓存）
    if (useAge) {
      for (const f of files.slice()) {
        if (f.mtime < cut && evictable.has(f.name) && drop(f)) files = files.filter((x) => x !== f);
      }
    }
    // 2) 超过容量上限：按最近访问时间从旧到新回收可恢复缓存；最近 10 分钟刚访问/下载的跳过
    if (total > cap) {
      const candidates = files
        .filter((f) => evictable.has(f.name) && now - Math.max(f.lastUsed, f.mtime) > 10 * 60000)
        .sort((a, b) => Math.max(a.lastUsed, a.mtime) - Math.max(b.lastUsed, b.mtime));
      for (const f of candidates) {
        if (total <= cap) break;
        drop(f);
      }
    }
    if (cleared.length && typeof db.clearMediaRefs === 'function') {
      try { db.clearMediaRefs(cleared); } catch (e) { console.warn('[media-cache] 清空消息媒体引用失败:', e.message); }
    }
    if (removed) {
      const mb = (removedBytes / 1048576).toFixed(1);
      const left = (total / 1048576).toFixed(1);
      log(`[media-cache] 回收缓存 ${removed} 个（${mb}MB），当前媒体 ${left}MB / 上限 ${Math.round(cap / 1048576)}MB；文本、客户资料与媒体描述均保留`);
    } else if (total > cap) {
      console.warn(`[media-cache] 媒体总量 ${(total / 1048576).toFixed(1)}MB 超过上限，但没有可安全回收的可恢复缓存（其余文件不可从手机重取，已保留）`);
    }
    return removed;
  } catch (e) { console.warn('[media-cache]', e.message); return 0; }
}

const HAN_RE = /[\u3400-\u9fff]/;
const OUT_LANG_OK = new Set(['en', 'es', 'fr', 'ar', 'ru', 'pt', 'de', 'it', 'tr', 'id', 'vi', 'th', 'fa', 'ur', 'nl', 'pl', 'ja', 'ko']);
export function outgoingTargetLang(c) {
  let l = String(c?.lang || '').toLowerCase().trim().slice(0, 2);
  if (OUT_LANG_OK.has(l)) return l;
  // 联系人语言缺失/被误记为 zh 时按最近客户来信字符集推断，默认英语；出站永远不以中文为目标语言
  try {
    const rows = typeof db.getRecentMessages === 'function' ? db.getRecentMessages(c.jid, 12) : [];
    for (const r of rows || []) {
      if (r.dir !== 'in' || !r.text) continue;
      const t = String(r.text);
      if (/\p{Script=Cyrillic}/u.test(t)) return 'ru';
      if (/\p{Script=Arabic}/u.test(t)) return 'ar';
      if (/[ñ¿¡]|\b(el|la|los|las|precio|cuánto|necesito|hola)\b/i.test(t)) return 'es';
      if (/[ãõç]|\b(você|nao|não|preço|olá)\b/i.test(t)) return 'pt';
      // 最新来信可能只是 "ok"/数字，继续翻看更早来信直到识别出语言，不能只看第一条就放弃
    }
  } catch {}
  return 'en';
}
/**
 * 出站文本翻译守卫：客户不是中文客户时，只要我输入含中文，就必须先翻译成客户语言；
 * 翻译失败或译文仍含中文一律拒绝发送（绝不直出中文），除非显式 direct=true 点「直接发送」。
 */
export async function translateOutgoingText(jid, text, opts = {}) {
  const t = String(text || '').trim();
  if (!t) throw new Error('内容为空');
  if (opts.direct) return { out: t, translated: false, tgtLang: '', srcLang: HAN_RE.test(t) ? 'zh' : '' };
  const c = db.getContact(jid);
  const tgt = outgoingTargetLang(c);
  if (!HAN_RE.test(t)) return { out: t, translated: false, tgtLang: tgt, srcLang: '' }; // 我原本就写客户语言，原样发送
  let out = '';
  try {
    out = await translateToLang(t, tgt, { priority: true });
  } catch (e) {
    const msg = String(e?.message || '');
    if (/认证|API Key|未配置/i.test(msg)) throw new Error('翻译模型未配置或认证失败，未发送；请到设置检查翻译模型，或点「直接发送」');
    throw new Error('翻译失败，未发送（为防直出中文已拦截）；请重试或点「直接发送」');
  }
  out = String(out || '').trim();
  if (!out || out === t) throw new Error('翻译结果异常，未发送；请重试或点「直接发送」');
  if (HAN_RE.test(out)) throw new Error('翻译结果仍含中文，未发送；请重试或点「直接发送」');
  return { out, translated: true, tgtLang: tgt, srcLang: 'zh' };
}

/** 网页后台人工发送：默认中文自动翻译成客户语言后发送（译文异常/失败绝不直出中文）；direct=true 才原样发送；支持引用回复 */
export async function humanSend(jid, text, opts = {}) {
  const t = String(text || '').trim();
  if (!t) throw new Error('内容为空');
  if (t.length > 4000) throw new Error('内容过长（最多 4000 字）');
  const c = db.getContact(jid);
  if (!c) throw new Error('联系人不存在');
  cancelScheduledAi(jid); // 人工已出手，撤掉尚未触发的 AI 回复定时器
  // 立即落为人工接管：防止正在翻译/发送的几秒内，在途 AI 回复检查到旧状态后抢发
  db.updateContact(jid, { status: 'human', needs_human: 0, ai_next_followup_at: 0, ...humanTakeoverHoldPatch(c) });
  const tr = await translateOutgoingText(jid, t, { direct: !!opts.direct });
  const out = tr.out;
  const { stored, quoted } = buildReplyTo(jid, opts.replyTo);
  const sentId = await sendNow(jid, out, { quoted, accountId: opts.accountId || '' });
  const now = Date.now();
  // 翻译发送：气泡主文本=发给客户的译文，翻译行直接展示我输入的中文原文（不再二次调模型，省 token）
  // 直接发送：meta=orig，气泡主文本与原文行都是我输入的内容
  const mid = sentId || `hm-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const meta = tr.translated ? JSON.stringify({ human: 1, translated: 1, srcLang: 'zh', tgtLang: tr.tgtLang }) : 'orig';
  db.addMessage({
    id: mid,
    jid, dir: 'out', sender: 'human', type: 'text',
    text: out, translated: t, ts: now, wa_ts: now, ack: 1, ack_ts: now,
    meta, reply_to: stored,
  });
  db.updateContact(jid, { status: 'human', needs_human: 0, ai_next_followup_at: 0, ...humanTakeoverHoldPatch(c) });
  db.bumpLastTs(jid, now);
  db.clearUnread(jid);
  pushMsgEvent(jid, mid, { contactChanged: true });
  return { sent: out, original: t, translated: tr.translated, tgtLang: tr.tgtLang || '', id: mid, reply_to: stored };
}

// 对齐 WhatsApp Web 的文件能力：文档最高 200MB，图片/视频 100MB，音频 32MB（可用环境变量覆盖）
export const MEDIA_MAX_BYTES = {
  document: Math.max(25, Number(process.env.MAX_DOC_MB || 200)) * 1024 * 1024,
  image: Math.max(10, Number(process.env.MAX_MEDIA_MB || 100)) * 1024 * 1024,
  video: Math.max(10, Number(process.env.MAX_MEDIA_MB || 100)) * 1024 * 1024,
  audio: Math.max(10, Number(process.env.MAX_AUDIO_MB || 32)) * 1024 * 1024,
  sticker: 8 * 1024 * 1024,
};
export function mediaMaxBytes(kind = 'document') {
  return MEDIA_MAX_BYTES[kind] || MEDIA_MAX_BYTES.document;
}

const MEDIA_KINDS = ['image', 'video', 'audio', 'document', 'sticker'];
export function mimeFromFile(name = '') {
  const ext = String(name || '').toLowerCase().split('.').pop();
  const map = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', heic: 'image/heic', heif: 'image/heif', svg: 'image/svg+xml',
    mp4: 'video/mp4', mov: 'video/quicktime', '3gp': 'video/3gpp', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
    mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', wav: 'audio/wav', aac: 'audio/aac', amr: 'audio/amr', opus: 'audio/opus',
    pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
    ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    csv: 'text/csv; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', json: 'application/json', xml: 'application/xml', html: 'text/html; charset=utf-8',
    zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed', gz: 'application/gzip', tar: 'application/x-tar',
  };
  return map[ext] || 'application/octet-stream';
}

/** 网页后台发送媒体（图片/视频/音频/文档/贴纸）：直接走 Baileys 协议发送，同时本地落盘便于聊天窗回显 */
export async function humanSendMedia(jid, { buffer, mimetype = '', fileName = '', kind = 'document', caption = '', replyTo = '', direct = false, ptt = false, accountId = '' } = {}) {
  if (!waReady(jid, accountId)) throw new Error(accountId ? `WhatsApp 账号（${accountId}）未连接或未登录` : 'WhatsApp 未连接，请先在设置里扫码连接');
  const c = db.getContact(jid);
  if (!c) throw new Error('联系人不存在');
  if (!buffer || !buffer.length) throw new Error('文件为空');
  const k = MEDIA_KINDS.includes(kind) ? kind : 'document';
  const maxBytes = mediaMaxBytes(k);
  if (buffer.length > maxBytes) {
    const mb = Math.round(maxBytes / 1048576);
    throw new Error(k === 'document' ? `文件过大（文档最多 ${mb}MB）` : `文件过大（该类型最多 ${mb}MB）`);
  }
  cancelScheduledAi(jid); // 人工已出手，撤掉尚未触发的 AI 回复定时器
  // 立即落为人工接管：防止正在翻译/发送的几秒内，在途 AI 回复检查到旧状态后抢发
  db.updateContact(jid, { status: 'human', needs_human: 0, ai_next_followup_at: 0, ...humanTakeoverHoldPatch(c) });
  let mime = String(mimetype || '').split(';')[0].trim().toLowerCase();
  if (!mime || mime === 'application/octet-stream') mime = mimeFromFile(fileName);
  if (!mime || mime === 'application/octet-stream') {
    mime = k === 'image' ? 'image/jpeg' : k === 'video' ? 'video/mp4' : k === 'audio' ? 'audio/ogg' : k === 'sticker' ? 'image/webp' : 'application/octet-stream';
  }
  const rawCap = String(caption || '').trim().slice(0, 1024);
  const now = Date.now();
  const mid = `om-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const dot = String(fileName || '').match(/\.([A-Za-z0-9]{1,6})$/);
  const ext = ((dot && dot[1]) || mimeExt(mime, k) || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6) || 'bin';
  const storedName = `${mid}.${ext}`;
  fs.mkdirSync(config.mediaDir, { recursive: true });
  const filePath = path.join(config.mediaDir, storedName);
  await fs.promises.writeFile(filePath, buffer);
  const safeFileName = String(fileName || `${k}.${ext}`).replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 120) || `${k}.${ext}`;
  // 说明文字：含中文默认翻译成客户语言（失败绝不直出中文），direct=true 才原样发送
  let outCap = rawCap;
  let capTranslated = false;
  if (rawCap) {
    try {
      const tr = await translateOutgoingText(jid, rawCap, { direct: !!direct });
      outCap = tr.out;
      capTranslated = tr.translated;
    } catch (e) {
      try { fs.unlinkSync(filePath); } catch {}
      throw e;
    }
  }
  const content = k === 'image' ? { image: buffer, mimetype: mime, caption: outCap, ...(mime === 'image/gif' ? { gifPlayback: true } : {}) }
    : k === 'video' ? { video: buffer, mimetype: mime, caption: outCap, ...(/gif/i.test(mime) ? { gifPlayback: true } : {}) }
    : k === 'audio' ? { audio: buffer, mimetype: mime, ptt: !!ptt }
    : k === 'sticker' ? { sticker: buffer, mimetype: mime || 'image/webp' }
    : { document: buffer, mimetype: mime, fileName: safeFileName, caption: outCap };
  const { stored, quoted: quotedInfo } = buildReplyTo(jid, replyTo);
  const quoted = protoQuoted(jid, quotedInfo);
  let sent;
  let sock = null;
  try {
    if (db.getOutCountToday() >= config.ai.maxOutPerDay) throw new Error('今日出站已达上限');
    sock = resolveSendSock(jid, accountId);
    try {
      sent = await sock.sendMessage(jid, content, quoted ? { quoted } : undefined);
    } catch (e) {
      // 被引用的旧消息不在对方服务器时退化为普通媒体发送，避免引用失败导致文件发不出去
      if (!quoted) throw e;
      console.warn('[send-media] 引用回复失败，改为普通发送:', e.message);
      sent = await sock.sendMessage(jid, content);
    }
  } catch (e) {
    try { fs.unlinkSync(filePath); } catch {}
    throw e;
  }
  const sentId = sent?.key?.id || mid;
  if (sent?.key?.id) trackSentId(sent.key.id);
  db.bumpOutCount();
  // WhatsApp 贴纸本身不带说明文字：若用户写了 caption，紧跟着补发一条单独的文字消息，避免文字被静默吞掉
  let extraText = null;
  if (k === 'sticker' && outCap) {
    try {
      const st = await sock.sendMessage(jid, { text: outCap });
      const sid = st?.key?.id || '';
      if (sid) trackSentId(sid);
      extraText = { id: sid || `om-text-${now}-${Math.random().toString(36).slice(2, 8)}`, text: outCap };
    } catch (e) { console.warn('[send-media] 贴纸说明文字补发失败:', e.message); }
  }
  const metaOut = JSON.stringify({ fileName: safeFileName, fileSize: buffer.length, mimetype: mime, human: 1, orig: !capTranslated, translated: capTranslated ? 1 : 0 });
  db.addMessage({
    id: sentId, jid, dir: 'out', sender: 'human', type: k,
    text: outCap, translated: capTranslated ? rawCap : '', media: storedName, ts: now, wa_ts: now,
    ack: 1, ack_ts: now,
    meta: metaOut, reply_to: stored,
  });
  if (extraText) {
    db.addMessage({
      id: extraText.id, jid, dir: 'out', sender: 'human', type: 'text',
      text: extraText.text, translated: capTranslated ? rawCap : '', media: '', ts: now + 1, wa_ts: now + 1,
      ack: 1, ack_ts: now + 1,
      meta: JSON.stringify({ human: 1, orig: !capTranslated, translated: capTranslated ? 1 : 0 }),
    });
  }
  db.updateContact(jid, { status: 'human', needs_human: 0, ai_next_followup_at: 0, ...humanTakeoverHoldPatch(c) });
  db.bumpLastTs(jid, now);
  db.clearUnread(jid);
  pushMsgEvent(jid, sentId, { contactChanged: true });
  return { id: sentId, type: k, media: storedName, fileName: safeFileName, fileSize: buffer.length, mimetype: mime, caption: outCap, originalCaption: rawCap, translated: capTranslated };
}

/** 人工发送特殊消息（联系人 / 投票 / 位置），走 WhatsApp 原生协议并落库回显 */
async function sendSpecialMessage(jid, content, { type = 'text', text = '', meta = null } = {}) {
  if (!waReady(jid)) throw new Error('WhatsApp 未连接，请先在设置里扫码连接');
  const c = db.getContact(jid);
  if (!c) throw new Error('联系人不存在');
  if (db.getOutCountToday() >= config.ai.maxOutPerDay) throw new Error('今日出站已达上限');
  cancelScheduledAi(jid);
  db.updateContact(jid, { status: 'human', needs_human: 0, ai_next_followup_at: 0, ...humanTakeoverHoldPatch(c) });
  const now = Date.now();
  let sent;
  try { sent = await sockFor(jid).sendMessage(jid, content); } catch (e) { throw e; }
  const id = sent?.key?.id || `${type}-${now}-${Math.random().toString(36).slice(2, 8)}`;
  if (sent?.key?.id) trackSentId(sent.key.id);
  db.bumpOutCount();
  db.addMessage({ id, jid, dir: 'out', sender: 'human', type, text, translated: '', media: '', ts: now, wa_ts: now, ack: 1, ack_ts: now, meta: meta ? JSON.stringify(meta) : '' });
  db.updateContact(jid, { status: 'human', needs_human: 0, ai_next_followup_at: 0, ...humanTakeoverHoldPatch(c) });
  db.bumpLastTs(jid, now);
  db.clearUnread(jid);
  pushMsgEvent(jid, id, { contactChanged: true });
  return { id, type, text };
}
export async function humanSendContact(jid, { name = '', phone = '' } = {}) {
  const nm = String(name || '').replace(/[\r\n;]/g, ' ').trim().slice(0, 80);
  const ph = String(phone || '').replace(/\D/g, '').slice(0, 18);
  if (!nm) throw new Error('请填写联系人姓名');
  if (ph.length < 6) throw new Error('请填写正确的联系人号码（含国家区号）');
  const vcard = `BEGIN:VCARD\nVERSION:3.0\nFN:${nm}\nTEL;type=CELL;type=VOICE;waid=${ph}:+${ph}\nEND:VCARD`;
  return sendSpecialMessage(jid, { contacts: { displayName: nm, contacts: [{ vcard }] } }, { type: 'contact', text: `[联系人] ${nm} +${ph}`, meta: { kind: 'contact', name: nm, phone: ph, vcard } });
}
export async function humanSendPoll(jid, { question = '', options = [] } = {}) {
  const q = String(question || '').trim().slice(0, 200);
  const vals = (Array.isArray(options) ? options : []).map((x) => String(x || '').trim().slice(0, 100)).filter(Boolean).slice(0, 12);
  if (!q) throw new Error('请填写投票问题');
  if (vals.length < 2) throw new Error('投票至少需要 2 个选项');
  const text = `[投票] ${q}\n${vals.map((x, i) => `${i + 1}. ${x}`).join('\n')}`;
  return sendSpecialMessage(jid, { poll: { name: q, values: vals, selectableCount: 1 } }, { type: 'poll', text, meta: { kind: 'poll', question: q, options: vals } });
}
export async function humanSendLocation(jid, { lat, lng, name = '', address = '' } = {}) {
  const latitude = Number(lat), longitude = Number(lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw new Error('经纬度不合法');
  const nm = String(name || '').trim().slice(0, 120);
  const addr = String(address || '').trim().slice(0, 240);
  const text = `[位置] ${nm}${addr ? ` ${addr}` : ''} (${latitude}, ${longitude}) https://maps.google.com/?q=${latitude},${longitude}`.trim();
  return sendSpecialMessage(jid, { location: { degreesLatitude: latitude, degreesLongitude: longitude, ...(nm ? { name: nm } : {}), ...(addr ? { address: addr } : {}) } }, { type: 'location', text, meta: { kind: 'location', lat: latitude, lng: longitude, name: nm, address: addr } });
}

/** 表情回应：给某条消息点/取消 emoji（通过 Baileys react 协议发送，并更新本地记录） */
export async function reactToMessage(messageId, emoji) {
  const m = db.getMessage(String(messageId || ''));
  if (!m) throw new Error('消息不存在');
  const text = String(emoji || '').trim().slice(0, 16);
  if (waReady(m.jid)) {
    try {
      const key = { remoteJid: m.jid, fromMe: m.dir === 'out', id: m.id };
      await sockFor(m.jid).sendMessage(m.jid, { react: { text, key } });
    } catch (e) {
      console.warn('[react] 协议发送失败（仅本地生效）:', e.message);
    }
  }
  db.setReaction(m.id, text);
  ssePublish('refresh', { jid: m.jid, kind: 'reaction', id: m.id });
  return { id: m.id, reaction: text };
}

/** 转发消息到另一个客户：文本原样发送（不翻译），媒体直接重发原文件 */
export async function forwardMessage(messageId, targetJid) {
  const src = db.getMessage(String(messageId || ''));
  if (!src) throw new Error('原消息不存在');
  const target = db.getContact(String(targetJid || ''));
  if (!target) throw new Error('目标客户不存在');
  if (target.jid === src.jid) throw new Error('不能转发给同一客户');
  if (!waReady()) throw new Error('WhatsApp 未连接，请先在设置里扫码连接');
  const now = Date.now();
  if (MEDIA_KINDS.includes(src.type)) {
    // 媒体消息（图片/视频/语音/文件）禁止降级成 "[图片]" 等占位文本发出去
    if (!src.media) throw new Error('该媒体消息没有可转发的原文件');
    const fp = path.join(config.mediaDir, src.media);
    let buffer = null;
    try { buffer = await fs.promises.readFile(fp); } catch {}
    if (!buffer || !buffer.length) throw new Error('原媒体文件已过期或不存在，无法转发');
    const rawSrcText = String(src.text || '').trim();
    const srcCaption = /^\[[^\]]{1,20}\]$/.test(rawSrcText) ? '' : rawSrcText; // 去掉 [图片]/[文件] 等媒体占位符
    let srcMeta = {};
    try { const p = JSON.parse(src.meta || '{}'); if (p && typeof p === 'object') srcMeta = p; } catch {}
    const fwdName = String(srcMeta.fileName || `${src.type}.${src.media.split('.').pop() || 'bin'}`).slice(0, 120);
    const res = await humanSendMedia(target.jid, {
      buffer, mimetype: srcMeta.mimetype || mimeFromFile(fwdName), fileName: fwdName,
      kind: src.type, caption: srcCaption, replyTo: '',
    });
    return { ok: true, to: target.jid, type: src.type, id: res.id };
  }
  const text = String(src.text || '').trim();
  if (!text) throw new Error('该消息没有可转发的内容');
  // 转发文本也走翻译守卫：含中文且目标客户非中文时自动翻译，失败则不发送（绝不直出中文）
  const tr = await translateOutgoingText(target.jid, text, {});
  const outText = tr.out;
  const sentId = await sendNow(target.jid, outText);
  const fwId = sentId || `fw-${now}-${Math.random().toString(36).slice(2, 8)}`;
  db.addMessage({ id: fwId, jid: target.jid, dir: 'out', sender: 'human', type: 'text', text: outText, translated: tr.translated ? text : '', ts: now, wa_ts: now, ack: 1, ack_ts: now, meta: tr.translated ? JSON.stringify({ human: 1, translated: 1, fwd: 1, tgtLang: tr.tgtLang }) : 'orig' });
  db.updateContact(target.jid, { status: 'human', needs_human: 0, ai_next_followup_at: 0, ...humanTakeoverHoldPatch(target) });
  db.bumpLastTs(target.jid, now);
  db.clearUnread(target.jid);
  pushMsgEvent(target.jid, fwId, { contactChanged: true });
  return { ok: true, to: target.jid, type: 'text', id: fwId };
}

/** 点击「交还 AI」后立即让 AI 接管：客户在等回复 → 马上生成回复；刚回过 → 安排稍后自动跟进 */
export function resumeAi(jid) {
  return enqueue(jid, async () => {
    const c = db.getContact(jid);
    if (!c || c.status !== 'ai') return { skipped: 'not_ai' };
    const settings = db.allSettings();
    if (String(settings.ai_global) !== '1') return { skipped: 'global_off' };
    const recent = db.getRecentMessages(jid, 12);
    const last = recent[recent.length - 1];
    if (!last || last.dir === 'in') {
      return aiRespond(jid, sendPaced);
    }
    // 最后一条是我方发的：先看是否存在“客户约定/拒绝/人工接管”暂停标记；有则绝不安排自动跟进
    const cur = recent[recent.length - 1];
    // 人工最后回复晚于客户最后来信：切回 AI 只恢复“接待客户新消息”，绝不自动跟进/抢话
    const lastHumanOut = [...recent].reverse().find((m) => m && m.dir === 'out' && m.sender === 'human');
    const lastCustIn = [...recent].reverse().find((m) => m && m.dir === 'in');
    if (lastHumanOut && (!lastCustIn || Number(lastHumanOut.ts || 0) > Number(lastCustIn.ts || 0))) {
      db.updateContact(jid, { ai_next_followup_at: 0, ...humanTakeoverHoldPatch(c) });
      try { db.addEvent(jid, 'ai', '切回 AI：检测到人工最后回复后客户尚未发来新消息，AI 仅接待新消息，不自动跟进'); } catch {}
      return { ok: true, skipped: 'human_takeover_recent' };
    }
    const turnIntent = analyzeFollowupIntent(lastCustomerTurnTexts(recent));
    if (c.ai_followup_hold || turnIntent.hold) {
      db.updateContact(jid, { ai_next_followup_at: 0, ...(turnIntent.hold ? { ai_followup_hold: 1, ai_followup_hold_ts: Date.now(), ai_followup_hold_reason: turnIntent.reason } : {}) });
      return { ok: true, skipped: 'followup_hold' };
    }
    if (Number(c.ai_followup_done || 0) === 1) return { ok: true, skipped: 'followup_exhausted' };
    if (Number(c.ai_followup_on ?? 1) === 0) return { ok: true, skipped: 'followup_off' };
    const maxF = Math.max(1, Math.min(10, Number(settings.ai_max_followups) || 3));
    if ((Number(c.ai_followups) || 0) >= maxF) {
      db.updateContact(jid, { ai_followup_done: 1, ai_next_followup_at: 0 });
      return { ok: true, skipped: 'followup_exhausted' };
    }
    // 最后一条是我们发的：不重复发，严格按设置的沉默间隔安排下一次自动跟进（累计次数不清零）
    const idleMs = effectiveMinIdleMs(settings);
    const due = Math.max(Date.now() + 60000, (cur.ts || last.ts || Date.now()) + idleMs);
    db.updateContact(jid, { ai_next_followup_at: due });
    return { scheduled: due };
  });
}

/** 单条消息「立即翻译」（气泡按钮触发）：来向译成中文 / 我方向译回中文，译文入库缓存 */
export async function translateMessageById(id) {
  const mid = String(id || '').trim();
  if (!mid) throw new Error('缺少消息 ID');
  const m = db.getMessage(mid);
  if (!m) throw new Error('消息不存在');
  const text = String(m.text || '').trim();
  const cachedTr = String(m.translated || '').trim();
  let cachedMeta = null;
  try { cachedMeta = JSON.parse(m.meta || ''); } catch {}
  // 已有真正译文则直接返回缓存；人工直发/原样发送的消息把原文也存进了 translated，需要视为“未翻译”
  const hasMeaningfulTr = !!cachedTr && (cachedTr !== text || !(m.dir === 'out' && m.sender === 'human' && !(cachedMeta && typeof cachedMeta === 'object' && cachedMeta.translated)));
  if (cachedMeta && typeof cachedMeta === 'object' && cachedMeta.noTranslate) {
    return { translated: text, cached: true, noNeed: true, manual: m.dir === 'out' };
  }
  if (hasMeaningfulTr) return { translated: cachedTr, cached: true, manual: m.dir === 'out' };
  if (!text || text.length < 2 || text.startsWith('[')) throw new Error('该消息无需翻译');
  if (!manualCanCall(60)) throw new Error('翻译请求太频繁，请稍后再试');
  manualCalls.push(Date.now());
  const t = text.length > TR.maxTextLen ? text.slice(0, TR.maxTextLen) : text;
  let zh = '';
  try {
    if (m.dir === 'in') {
      const r = await translateInbound(t, { priority: true });
      zh = r.zh || '';
      if (r.lang && r.lang !== 'zh') {
        const c = db.getContact(m.jid);
        if (c && (c.bot_turns || 0) === 0 && c.lang !== r.lang) db.updateContact(m.jid, { lang: r.lang });
      }
    } else {
      // 我方消息默认译成中文；若我发的是中文且客户是外语客户，则译成客户语言供参考/复制
      const c = db.getContact(m.jid);
      const clang = String(c?.lang || 'en').toLowerCase();
      if (/[\u4e00-\u9fff]/.test(t) && clang && clang !== 'zh') zh = await translateToLang(t, clang, { priority: true });
      else zh = await translateToZh(t, { priority: true });
    }
  } catch (e) {
    console.warn('[translate] 单条翻译失败:', e.message);
    const msg = String(e.message || '');
    if (/认证|API Key|未配置/i.test(msg)) throw new Error(msg);
    throw new Error('翻译失败，请稍后重试');
  }
  zh = String(zh || '').trim();
  if (!zh) throw new Error('翻译失败，请稍后重试');
  // 与原文相同（例如客户本来就发中文、或中文客户消息）：不是失败，标记无需翻译并正常返回，避免按钮点击后反复报错
  if (zh === text) {
    if (m.dir === 'in') {
      db.setTranslated(mid, text);
    } else {
      let mj = {};
      if (cachedMeta && typeof cachedMeta === 'object' && !Array.isArray(cachedMeta)) mj = { ...cachedMeta };
      if (m.meta === 'orig') mj.orig = 1;
      if (m.sender === 'human') mj.human = 1;
      mj.noTranslate = 1;
      db.updateMessage(mid, { meta: JSON.stringify(mj) });
    }
    return { translated: text, cached: true, noNeed: true, manual: m.dir === 'out' };
  }
  if (zh !== text) db.setTranslated(mid, zh);
  // 我方气泡手动翻译：标记 manualTranslated，界面据此显示「译」而不是误标成「原文」
  if (m.dir === 'out') {
    let mj = {};
    if (cachedMeta && typeof cachedMeta === 'object' && !Array.isArray(cachedMeta)) mj = { ...cachedMeta };
    if (m.meta === 'orig') mj.orig = 1;
    if (m.sender === 'human') mj.human = 1;
    mj.manualTranslated = 1;
    db.updateMessage(mid, { meta: JSON.stringify(mj) });
  }
  return { translated: zh, cached: false, manual: m.dir === 'out' };
}
