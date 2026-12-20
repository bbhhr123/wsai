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
import { handleMessages, importHistory, bindSocket } from './pipeline.js';

const logger = pino({ level: process.env.WA_LOG_LEVEL || 'silent' });

let sock = null;
let starting = false;
let reconnectTimer = null;
const st = { state: 'idle', qr: '', pairingCode: '', phone: '', me: '', lastError: '', since: Date.now() };

export function getWaState() {
  return { state: st.state, pairingCode: st.pairingCode, phone: st.phone, me: st.me, lastError: st.lastError, hasQr: !!st.qr, since: st.since };
}
export function getQr() { return st.qr; }
export function getSocket() { return sock; }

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
  try {
    const { state: authState, saveCreds } = await useMultiFileAuthState(config.authDir);
    let version;
    try { ({ version } = await fetchLatestBaileysVersion()); } catch { version = undefined; }
    sock = makeWASocket({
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
    bindSocket(sock);
    st.state = 'connecting';
    st.lastError = '';
    st.since = Date.now();

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (u) => {
      const { connection, lastDisconnect, qr } = u || {};
      if (qr) { st.qr = qr; if (st.state !== 'connected') st.state = 'qr'; }
      if (connection === 'open') {
        st.state = 'connected';
        st.qr = '';
        st.pairingCode = '';
        st.me = sock.user?.id || '';
        console.log(new Date().toISOString(), '[wa] 已连接:', st.me);
      }
      if (connection === 'close') {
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
    sock.ev.on('messages.upsert', async (ev) => {
      try {
        if (ev.type === 'notify') await handleMessages(sock, ev.messages);
        else if (ev.type === 'append') await importHistory({ messages: ev.messages }); // 离线期间积压/历史消息：只入库不触发 AI
      } catch (e) { console.error('[wa] upsert 处理失败:', e.message); }
    });
    // 配对时 WhatsApp 会分批推送历史会话：只导入到后台列表，不触发 AI 回复
    sock.ev.on('messaging-history.set', async (ev) => {
      try {
        console.log(new Date().toISOString(), `[wa] 收到历史同步: chats=${ev.chats?.length || 0} msgs=${ev.messages?.length || 0} contacts=${ev.contacts?.length || 0} isLatest=${ev.isLatest}`);
        await importHistory(ev);
      } catch (e) { console.error('[wa] 历史导入失败:', e.message); }
    });
  } catch (e) {
    st.state = 'error';
    st.lastError = e.message;
    console.error('[wa] 启动失败:', e.message);
    scheduleReconnect(5000);
  } finally {
    starting = false;
  }
}

/** 用手机号要配对码：手机 WhatsApp → 已关联的设备 → 关联设备 → 用手机号码关联 → 输入 8 位码 */
export async function requestPairing(phoneRaw) {
  const phone = String(phoneRaw || '').replace(/\D/g, '');
  if (phone.length < 8) throw new Error('请输入带国家区号的手机号（只填数字）');
  if (st.state === 'connected') throw new Error('当前已连接，无需配对');
  if (!sock) { await startWa(); }
  try {
    await waitFor(() => (st.qr || st.state === 'connected' ? true : ''), 20000);
  } catch (e) {
    throw new Error('WhatsApp 通道还没准备好，请等几秒再试');
  }
  if (st.state === 'connected') throw new Error('当前已连接，无需配对');
  const code = await sock.requestPairingCode(phone);
  st.pairingCode = code;
  st.phone = phone;
  console.log('[wa] 已生成配对码:', code);
  return code;
}

/** 清空登录态并重启（仅当需要换号/重新配对时调用） */
export async function resetAuth() {
  try { if (sock) await sock.logout().catch(() => {}); } catch {}
  try { sock?.end?.(new Error('reset')); } catch {}
  sock = null;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  try {
    if (fs.existsSync(config.authDir)) {
      for (const f of fs.readdirSync(config.authDir)) fs.rmSync(path.join(config.authDir, f), { force: true, recursive: true });
    }
  } catch (e) { console.warn('[wa] 清理 auth 失败:', e.message); }
  st.state = 'idle'; st.qr = ''; st.pairingCode = ''; st.phone = ''; st.me = ''; st.lastError = '';
  await startWa();
}