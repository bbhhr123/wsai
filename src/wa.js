// Baileys 网关：连接管理 / 配对码 / 自动重连（关联设备 #1，手机仍是主机）
import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  Browsers,
} from 'baileys';
import pino from 'pino';
import { config, ensureDirs } from './config.js';
import { handleMessages, importHistory, bindSocket, updateContactsFromSync, learnLidMapping, resolveLidContacts, enrichPlaceholderNames, handleMessageUpdates, handleReceiptUpdates } from './pipeline.js';

const logger = pino({ level: process.env.WA_LOG_LEVEL || 'silent' });

let sock = null;
let starting = false;
let reconnectTimer = null;
let contactsResyncTimer = null;
let sockGen = 0;        // socket 代数：重连/重置后旧 socket 的事件一律忽略，防串台
let pairingBusy = false;
const st = { state: 'idle', qr: '', pairingCode: '', phone: '', me: '', lastError: '', since: Date.now() };

export function getWaState() {
  return { state: st.state, pairingCode: st.pairingCode, phone: st.phone, me: st.me, lastError: st.lastError, hasQr: !!st.qr, since: st.since };
}
/** 主动拉一次通讯录应用状态增量（写入联系人/刷新资料后用来确认手机是否真的保存了） */
export async function syncContactsNow(verbose = false) {
  if (!sock || st.state !== 'connected' || typeof sock.resyncAppState !== 'function') return false;
  try {
    await sock.resyncAppState(['critical_unblock_low'], false);
    if (verbose) console.log(new Date().toISOString(), '[wa] 通讯录应用状态已同步（确认已保存联系人 / 补全昵称）');
    return true;
  } catch (e) {
    console.warn('[wa] 通讯录应用状态同步失败:', e?.message || e);
    return false;
  }
}
export function getQr() { return st.qr; }
export function getSocket() { return sock; }

// 带超时的 Promise：完成后清除定时器，避免频繁查号/读签名堆积残留 timer
function withTimeout(promise, ms, message = 'timeout') {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

/** 读取客户 WhatsApp 个性签名（About），用于头像资料卡；失败/不支持时返回空串 */
export async function fetchWaAbout(jid) {
  if (!sock || st.state !== 'connected') return '';
  try {
    const r = await withTimeout(sock.fetchStatus(jid), 5000);
    return String(r?.status || '').slice(0, 200);
  } catch { return ''; }
}

/** 验证手机号是否注册了 WhatsApp（添加联系人表单用） */
export async function checkWaNumber(phoneRaw) {
  if (!sock || st.state !== 'connected') return { ok: false, error: 'WhatsApp 未连接' };
  const digits = String(phoneRaw || '').replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return { ok: false, error: '号码格式不正确（需带国家区号）' };
  try {
    const r = await withTimeout(sock.onWhatsApp(`${digits}@s.whatsapp.net`), 8000);
    const hit = Array.isArray(r) ? r.find((x) => x && x.exists) : null;
    return { ok: true, exists: !!hit, jid: hit?.jid || `${digits}@s.whatsapp.net` };
  } catch (e) {
    return { ok: false, error: e.message || '查询失败' };
  }
}

function scheduleReconnect(ms = 3000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => { reconnectTimer = null; startWa(); }, ms);
}

function waitFor(fn, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const timer = setInterval(() => {
      const v = fn();
      if (v) { clearInterval(timer); resolve(v); }
      else if (Date.now() - t0 > timeoutMs) { clearInterval(timer); reject(new Error('等待 WhatsApp 通道就绪超时，请重试')); }
    }, 300);
  });
}

export async function startWa() {
  if (starting) return;
  starting = true;
  ensureDirs();
  const gen = ++sockGen;
  const alive = () => gen === sockGen;
  try {
    // 关掉上一只 socket 并摘掉监听，避免旧连接的事件覆盖新连接状态
    if (sock) {
      try { sock.ev.removeAllListeners(); } catch {}
      try { sock.end(new Error('restart')); } catch {}
      sock = null;
    }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    const { state: authState, saveCreds } = await useMultiFileAuthState(config.authDir);
    let version;
    try { ({ version } = await fetchLatestBaileysVersion()); } catch { version = undefined; }
    const newSock = makeWASocket({
      version,
      auth: { creds: authState.creds, keys: makeCacheableSignalKeyStore(authState.keys, logger) },
      logger,
      printQRInTerminal: false,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: true,
      syncFullHistory: true,                       // 配对时同步最近的历史聊天（导入后台列表）
      shouldSyncHistoryMessage: () => true,
      generateHighQualityLinkPreview: false,
    });
    sock = newSock;
    bindSocket(newSock);
    st.state = 'connecting';
    st.lastError = '';
    st.since = Date.now();

    newSock.ev.on('creds.update', () => { if (alive()) saveCreds(); });
    newSock.ev.on('connection.update', (u) => {
      if (!alive()) return;
      const { connection, lastDisconnect, qr } = u || {};
      if (qr) { st.qr = qr; if (st.state !== 'connected') st.state = 'qr'; }
      if (connection === 'open') {
        st.state = 'connected';
        st.qr = '';
        st.pairingCode = '';
        st.me = newSock.user?.id || '';
        console.log(new Date().toISOString(), '[wa] 已连接:', st.me);
        // 连接后读取协议层保存的 LID→手机号映射，把匿名客户归并到真实号码（不阻塞连接）
        setTimeout(() => { if (alive()) resolveLidContacts(newSock).catch(() => {}); }, 2500);
        // 连接后自动做一次通讯录应用状态增量同步，确认手机通讯录已保存的联系人；之后每 10 分钟低频同步一次
        const syncContactsAppState = () => {
          if (!alive()) return;
          syncContactsNow(false).catch(() => {});
        };
        setTimeout(() => { if (alive()) syncContactsNow(true).catch(() => {}); }, 1200);
        if (contactsResyncTimer) clearInterval(contactsResyncTimer);
        contactsResyncTimer = setInterval(syncContactsAppState, Number(process.env.WA_CONTACTS_SYNC_MS || 10 * 60 * 1000));
        if (contactsResyncTimer.unref) contactsResyncTimer.unref();
        // 低频率用 USync 给「名字还是数字」的客户补 WhatsApp 用户名/昵称（每批最多 25 个，温和限速）
        setTimeout(() => { if (alive()) enrichPlaceholderNames(newSock).catch(() => {}); }, 12000);
      }
      if (connection === 'close') {
        if (contactsResyncTimer) { clearInterval(contactsResyncTimer); contactsResyncTimer = null; }
        const err = lastDisconnect?.error;
        const code = err?.output?.statusCode;
        st.lastError = String(err?.message || code || '');
        st.qr = '';
        st.pairingCode = '';
        if (code === DisconnectReason.loggedOut) {
          st.state = 'logged_out';
          console.warn('[wa] 已登出（401），需重新配对');
        } else {
          st.state = 'connecting';
          console.warn('[wa] 连接断开，3 秒后重连:', code || st.lastError);
          scheduleReconnect();
        }
      }
    });
    newSock.ev.on('messages.upsert', async (ev) => {
      if (!alive()) return;
      try {
        if (ev.type === 'notify') await handleMessages(newSock, ev.messages);
        else if (ev.type === 'append') await importHistory({ messages: ev.messages }); // 离线期间积压/历史消息：只入库不触发 AI
      } catch (e) { console.error('[wa] upsert 处理失败:', e.message); }
    });
    // 消息回执：已发送/已送达/已读（气泡 ✓/✓✓/蓝色✓✓）
    newSock.ev.on('messages.update', (list) => {
      if (!alive()) return;
      try { handleMessageUpdates(list); } catch (e) { console.warn('[wa] messages.update 回执处理失败:', e.message); }
    });
    newSock.ev.on('message-receipt.update', (list) => {
      if (!alive()) return;
      try { handleReceiptUpdates(list); } catch (e) { console.warn('[wa] receipt.update 回执处理失败:', e.message); }
    });
    // 通讯录同步（与 WhatsApp Web 一样：通讯录名字/推送昵称随时更新，补全 LID→手机号映射）
    const onContacts = (list) => {
      if (!alive()) return;
      try { updateContactsFromSync(list); } catch (e) { console.warn('[wa] 通讯录同步失败:', e.message); }
    };
    newSock.ev.on('contacts.upsert', onContacts);
    newSock.ev.on('contacts.update', onContacts);
    // WhatsApp 应用状态同步推来的 LID↔手机号 映射：立刻记录并归并对应客户
    newSock.ev.on('lid-mapping.update', (m) => {
      if (!alive() || !m) return;
      try { learnLidMapping(m.lid, m.pn); } catch (e) { console.warn('[wa] LID 映射处理失败:', e.message); }
    });
    // 配对时 WhatsApp 会分批推送历史会话：只导入到后台列表，不触发 AI 回复
    newSock.ev.on('messaging-history.set', async (ev) => {
      if (!alive()) return;
      try {
        console.log(new Date().toISOString(), `[wa] 收到历史同步: chats=${ev.chats?.length || 0} msgs=${ev.messages?.length || 0} contacts=${ev.contacts?.length || 0} isLatest=${ev.isLatest}`);
        await importHistory(ev);
        resolveLidContacts(newSock).catch(() => {});
      } catch (e) { console.error('[wa] 历史导入失败:', e.message); }
    });
  } catch (e) {
    if (gen === sockGen) {
      st.state = 'error';
      st.lastError = e.message;
      console.error('[wa] 启动失败:', e.message);
      scheduleReconnect(5000);
    }
  } finally {
    starting = false;
  }
}

function clearAuthFiles() {
  try {
    if (fs.existsSync(config.authDir)) {
      for (const f of fs.readdirSync(config.authDir)) fs.rmSync(path.join(config.authDir, f), { force: true, recursive: true });
    }
  } catch (e) { console.warn('[wa] 清理 auth 失败:', e.message); }
}

/** 用手机号要配对码：手机 WhatsApp → 已关联的设备 → 关联设备 → 用手机号码关联 → 输入 8 位码 */
export async function requestPairing(phoneRaw) {
  const phone = String(phoneRaw || '').replace(/\D/g, '');
  if (phone.length < 8) throw new Error('请输入带国家区号的手机号（只填数字）');
  if (st.state === 'connected') throw new Error('当前已连接，无需配对');
  if (pairingBusy) throw new Error('正在生成配对码，请稍候…');
  pairingBusy = true;
  try {
    // 已登出(401)或没有可用通道：清掉失效登录态，重新拉起通道等二维码
    if (!sock || st.state === 'logged_out' || st.state === 'error' || st.state === 'idle') {
      if (st.state === 'logged_out') clearAuthFiles();
      sockGen++; // 让旧 socket 的事件失效
      try { sock?.ev?.removeAllListeners?.(); } catch {}
      try { sock?.end?.(new Error('re-pair')); } catch {}
      sock = null;
      await startWa();
    }
    try {
      await waitFor(() => (st.qr || st.state === 'connected' || st.state === 'logged_out' ? true : ''), 20000);
    } catch (e) {
      throw new Error('WhatsApp 通道还没准备好，请等几秒再试');
    }
    if (st.state === 'connected') throw new Error('当前已连接，无需配对');
    if (st.state === 'logged_out') throw new Error('登录态已失效，请点「清除登录」后重试');
    const code = await sock.requestPairingCode(phone);
    st.pairingCode = code;
    st.phone = phone;
    console.log('[wa] 已生成配对码:', code);
    return code;
  } finally {
    pairingBusy = false;
  }
}

/** 清空登录态并重启（仅当需要换号/重新配对时调用） */
export async function resetAuth() {
  sockGen++; // 旧 socket 事件全部失效
  try { sock?.ev?.removeAllListeners?.(); } catch {}
  try { if (sock) await withTimeout(sock.logout().catch(() => {}), 3000); } catch {}
  try { sock?.end?.(new Error('reset')); } catch {}
  sock = null;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  clearAuthFiles();
  st.state = 'idle'; st.qr = ''; st.pairingCode = ''; st.phone = ''; st.me = ''; st.lastError = '';
  await startWa();
}