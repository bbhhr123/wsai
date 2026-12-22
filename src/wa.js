// Baileys 网关：多 WhatsApp 账号连接管理 / 每账号独立代理 / 配对码 / 自动重连（手机仍是主机）
import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  Browsers,
} from 'baileys';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';
import pino from 'pino';
import { config, ensureDirs, DATA_DIR } from './config.js';
import * as db from './db.js';
import {
  handleMessages, importHistory, bindSocket, updateContactsFromSync, learnLidMapping, resolveLidContacts,
  enrichPlaceholderNames, handleMessageUpdates, handleReceiptUpdates, getSocketForJid,
} from './pipeline.js';

const logger = pino({ level: process.env.WA_LOG_LEVEL || 'silent' });

// accId -> runtime 状态（单进程多 socket）
const runtime = new Map();

function emptyState() {
  return { state: 'idle', qr: '', pairingCode: '', phone: '', me: '', lastError: '', since: Date.now() };
}

/** 取（或初始化）某账号的运行时对象 */
function rt(accId = 'main') {
  const id = String(accId || 'main');
  let r = runtime.get(id);
  if (!r) {
    r = { id, sock: null, starting: false, reconnectTimer: null, contactsResyncTimer: null, pairingBusy: false, sockGen: 0, st: emptyState() };
    runtime.set(id, r);
  }
  return r;
}

function authDirOf(acc) {
  if (acc?.auth_dir) return acc.auth_dir;
  if (!acc || acc.id === 'main') return config.authDir;
  return path.join(DATA_DIR, 'wa-auth', acc.id);
}

/** 按账号代理配置生成 Baileys 用的 agent；''/未配置 = 直接连接 */
export function proxyAgentFor(acc) {
  try {
    if (!acc || !acc.proxy_type || !acc.proxy_host || !acc.proxy_port) return undefined;
    const auth = acc.proxy_user ? `${encodeURIComponent(acc.proxy_user)}:${encodeURIComponent(acc.proxy_pass || '')}@` : '';
    const host = String(acc.proxy_host).includes(':') && !String(acc.proxy_host).startsWith('[') ? `[${acc.proxy_host}]` : acc.proxy_host;
    const url = acc.proxy_type === 'socks5'
      ? `socks5://${auth}${host}:${acc.proxy_port}`
      : `http://${auth}${host}:${acc.proxy_port}`;
    return acc.proxy_type === 'socks5' ? new SocksProxyAgent(url) : new HttpsProxyAgent(url);
  } catch (e) {
    console.warn('[wa] 代理配置无效:', e.message);
    return undefined;
  }
}

export function getWaState(accId = 'main') {
  const r = rt(accId);
  return { id: r.id, state: r.st.state, pairingCode: r.st.pairingCode, phone: r.st.phone, me: r.st.me, lastError: r.st.lastError, hasQr: !!r.st.qr, since: r.st.since };
}
export function listWaStates() { return [...runtime.values()].map((r) => getWaState(r.id)); }

/** 主动拉一次通讯录应用状态增量（写入联系人/刷新资料后用来确认手机是否真的保存了） */
export async function syncContactsNow(verbose = false, accId = 'main') {
  const r = rt(accId);
  if (!r.sock || r.st.state !== 'connected' || typeof r.sock.resyncAppState !== 'function') return false;
  try {
    await r.sock.resyncAppState(['critical_unblock_low'], false);
    if (verbose) console.log(new Date().toISOString(), `[wa:${r.id}] 通讯录应用状态已同步（确认已保存联系人 / 补全昵称）`);
    return true;
  } catch (e) {
    console.warn(`[wa:${r.id}] 通讯录应用状态同步失败:`, e?.message || e);
    return false;
  }
}
export function getQr(accId = 'main') { return rt(accId).st.qr; }
export function getSocket(accId = 'main') { return rt(accId).sock; }
/** 任一已连接账号的 socket（查号/查签名等无明确归属的操作使用） */
export function anyConnectedSocket() {
  for (const r of runtime.values()) if (r.sock && r.st.state === 'connected') return r.sock;
  return null;
}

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
  const s = getSocketForJid(jid) || anyConnectedSocket();
  if (!s) return '';
  try {
    const r = await withTimeout(s.fetchStatus(jid), 5000);
    return String(r?.status || '').slice(0, 200);
  } catch { return ''; }
}

/** 验证手机号是否注册了 WhatsApp（添加联系人表单用） */
export async function checkWaNumber(phoneRaw, accId = '') {
  const s = accId ? getSocket(accId) : anyConnectedSocket();
  if (!s) return { ok: false, error: 'WhatsApp 未连接' };
  const digits = String(phoneRaw || '').replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return { ok: false, error: '号码格式不正确（需带国家区号）' };
  try {
    const r = await withTimeout(s.onWhatsApp(`${digits}@s.whatsapp.net`), 8000);
    const hit = Array.isArray(r) ? r.find((x) => x && x.exists) : null;
    return { ok: true, exists: !!hit, jid: hit?.jid || `${digits}@s.whatsapp.net` };
  } catch (e) {
    return { ok: false, error: e.message || '查询失败' };
  }
}

function scheduleReconnect(r, ms = 3000) {
  if (r.reconnectTimer) return;
  r.reconnectTimer = setTimeout(() => { r.reconnectTimer = null; startWa(r.id); }, ms);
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

function clearAuthFiles(dir) {
  try {
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { force: true, recursive: true });
    }
  } catch (e) { console.warn('[wa] 清理 auth 失败:', e.message); }
}

/** 关闭某账号的 socket 与定时器（保留登录态） */
export function stopWa(accId = 'main') {
  const r = rt(accId);
  r.sockGen++;
  if (r.reconnectTimer) { clearTimeout(r.reconnectTimer); r.reconnectTimer = null; }
  if (r.contactsResyncTimer) { clearInterval(r.contactsResyncTimer); r.contactsResyncTimer = null; }
  try { r.sock?.ev?.removeAllListeners?.(); } catch {}
  try { r.sock?.end?.(new Error('stop')); } catch {}
  r.sock = null;
  r.st.state = 'idle';
  r.st.qr = '';
  r.st.pairingCode = '';
}

export async function startWa(accId = 'main') {
  ensureDirs();
  const acc = db.getWaAccount(accId) || { id: accId, auth_dir: config.authDir, enabled: 1 };
  if (acc.enabled === 0) { stopWa(accId); return; }
  const r = rt(accId);
  if (r.starting) return;
  r.starting = true;
  const gen = ++r.sockGen;
  const alive = () => gen === r.sockGen;
  const authDir = authDirOf(acc);
  try {
    fs.mkdirSync(authDir, { recursive: true });
    // 关掉该账号上一只 socket 并摘掉监听，避免旧连接的事件覆盖新连接状态
    if (r.sock) {
      try { r.sock.ev.removeAllListeners(); } catch {}
      try { r.sock.end(new Error('restart')); } catch {}
      r.sock = null;
    }
    if (r.reconnectTimer) { clearTimeout(r.reconnectTimer); r.reconnectTimer = null; }
    const { state: authState, saveCreds } = await useMultiFileAuthState(authDir);
    let version;
    try { ({ version } = await fetchLatestBaileysVersion()); } catch { version = undefined; }
    const agent = proxyAgentFor(acc);
    const sockOpts = {
      version,
      auth: { creds: authState.creds, keys: makeCacheableSignalKeyStore(authState.keys, logger) },
      logger,
      printQRInTerminal: false,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: true,
      syncFullHistory: true,                       // 配对时同步最近的历史聊天（导入后台列表）
      shouldSyncHistoryMessage: () => true,
      generateHighQualityLinkPreview: false,
    };
    if (agent) { sockOpts.agent = agent; sockOpts.fetchAgent = agent; }
    let newSock;
    try {
      newSock = makeWASocket(sockOpts);
    } catch (e) {
      // 某些 Baileys 版本不识别 fetchAgent：退化为只传 agent
      if (agent) { delete sockOpts.fetchAgent; newSock = makeWASocket(sockOpts); } else throw e;
    }
    r.sock = newSock;
    bindSocket(newSock, accId);
    r.st.state = 'connecting';
    r.st.lastError = '';
    r.st.since = Date.now();

    newSock.ev.on('creds.update', () => { if (alive()) saveCreds(); });
    newSock.ev.on('connection.update', (u) => {
      if (!alive()) return;
      const { connection, lastDisconnect, qr } = u || {};
      if (qr) { r.st.qr = qr; if (r.st.state !== 'connected') r.st.state = 'qr'; }
      if (connection === 'open') {
        r.st.state = 'connected';
        r.st.qr = '';
        r.st.pairingCode = '';
        r.st.me = newSock.user?.id || '';
        console.log(new Date().toISOString(), `[wa:${accId}] 已连接:`, r.st.me, acc.proxy_type ? `(代理 ${acc.proxy_type})` : '(直连)');
        try { db.touchWaAccountConnected(accId); } catch {}
        // 连接后读取协议层保存的 LID→手机号映射，把匿名客户归并到真实号码（不阻塞连接）
        setTimeout(() => { if (alive()) resolveLidContacts(newSock).catch(() => {}); }, 2500);
        // 连接后自动做一次通讯录应用状态增量同步；之后每 10 分钟低频同步一次
        setTimeout(() => { if (alive()) syncContactsNow(false, accId).catch(() => {}); }, 1200);
        if (r.contactsResyncTimer) clearInterval(r.contactsResyncTimer);
        r.contactsResyncTimer = setInterval(() => {
          if (!alive()) return;
          syncContactsNow(false, accId).catch(() => {});
        }, Number(process.env.WA_CONTACTS_SYNC_MS || 10 * 60 * 1000));
        if (r.contactsResyncTimer.unref) r.contactsResyncTimer.unref();
        // 低频率用 USync 给「名字还是数字」的客户补 WhatsApp 用户名/昵称（每批最多 25 个，温和限速）
        setTimeout(() => { if (alive()) enrichPlaceholderNames(newSock).catch(() => {}); }, 12000);
      }
      if (connection === 'close') {
        if (r.contactsResyncTimer) { clearInterval(r.contactsResyncTimer); r.contactsResyncTimer = null; }
        const err = lastDisconnect?.error;
        const code = err?.output?.statusCode;
        r.st.lastError = String(err?.message || code || '');
        r.st.qr = '';
        r.st.pairingCode = '';
        if (code === DisconnectReason.loggedOut) {
          r.st.state = 'logged_out';
          console.warn(`[wa:${accId}] 已登出（401），需重新配对`);
        } else {
          r.st.state = 'connecting';
          console.warn(`[wa:${accId}] 连接断开，3 秒后重连:`, code || r.st.lastError);
          scheduleReconnect(r);
        }
      }
    });
    newSock.ev.on('messages.upsert', async (ev) => {
      if (!alive()) return;
      try {
        if (ev.type === 'notify') await handleMessages(newSock, ev.messages, accId);
        else if (ev.type === 'append') await importHistory({ messages: ev.messages }, accId); // 离线期间积压/历史消息：只入库不触发 AI
      } catch (e) { console.error(`[wa:${accId}] upsert 处理失败:`, e.message); }
    });
    // 消息回执：已发送/已送达/已读（气泡 ✓/✓✓/蓝色✓✓）
    newSock.ev.on('messages.update', (list) => {
      if (!alive()) return;
      try { handleMessageUpdates(list); } catch (e) { console.warn(`[wa:${accId}] messages.update 回执处理失败:`, e.message); }
    });
    newSock.ev.on('message-receipt.update', (list) => {
      if (!alive()) return;
      try { handleReceiptUpdates(list); } catch (e) { console.warn(`[wa:${accId}] receipt.update 回执处理失败:`, e.message); }
    });
    // 通讯录同步（与 WhatsApp Web 一样：通讯录名字/推送昵称随时更新，补全 LID→手机号映射）
    const onContacts = (list) => {
      if (!alive()) return;
      try { updateContactsFromSync(list); } catch (e) { console.warn(`[wa:${accId}] 通讯录同步失败:`, e.message); }
    };
    newSock.ev.on('contacts.upsert', onContacts);
    newSock.ev.on('contacts.update', onContacts);
    // WhatsApp 应用状态同步推来的 LID↔手机号 映射：立刻记录并归并对应客户
    newSock.ev.on('lid-mapping.update', (m) => {
      if (!alive() || !m) return;
      try { learnLidMapping(m.lid, m.pn); } catch (e) { console.warn(`[wa:${accId}] LID 映射处理失败:`, e.message); }
    });
    // 配对时 WhatsApp 会分批推送历史会话：只导入到后台列表，不触发 AI 回复
    newSock.ev.on('messaging-history.set', async (ev) => {
      if (!alive()) return;
      try {
        console.log(new Date().toISOString(), `[wa:${accId}] 收到历史同步: chats=${ev.chats?.length || 0} msgs=${ev.messages?.length || 0} contacts=${ev.contacts?.length || 0} isLatest=${ev.isLatest}`);
        await importHistory(ev, accId);
        resolveLidContacts(newSock).catch(() => {});
      } catch (e) { console.error(`[wa:${accId}] 历史导入失败:`, e.message); }
    });
  } catch (e) {
    if (gen === r.sockGen) {
      r.st.state = 'error';
      r.st.lastError = e.message;
      console.error(`[wa:${accId}] 启动失败:`, e.message);
      scheduleReconnect(r, 5000);
    }
  } finally {
    r.starting = false;
  }
}

/** 启动所有启用的 WhatsApp 账号（错峰 1.5 秒，避免同时爆发连接） */
export function startAllWa() {
  if (process.env.WA_DISABLED === '1') { console.log('[wa] WA_DISABLED=1，跳过 WhatsApp 连接（离线/测试模式）'); return; }
  let accounts = [];
  try { accounts = db.listWaAccounts().filter((a) => Number(a.enabled) !== 0); } catch { accounts = [{ id: 'main', enabled: 1 }]; }
  if (!accounts.length) return;
  accounts.forEach((a, i) => {
    const t = setTimeout(() => { startWa(a.id).catch((e) => console.warn(`[wa:${a.id}] 启动异常:`, e.message)); }, i * 1500);
    if (t.unref) t.unref();
  });
}

/** 用手机号要配对码：手机 WhatsApp → 已关联的设备 → 关联设备 → 用手机号码关联 → 输入 8 位码 */
export async function requestPairing(phoneRaw, accId = 'main') {
  const phone = String(phoneRaw || '').replace(/\D/g, '');
  if (phone.length < 8) throw new Error('请输入带国家区号的手机号（只填数字）');
  const r = rt(accId);
  const acc = db.getWaAccount(accId);
  const authDir = authDirOf(acc);
  if (r.st.state === 'connected') throw new Error('当前已连接，无需配对');
  if (r.pairingBusy) throw new Error('正在生成配对码，请稍候…');
  r.pairingBusy = true;
  try {
    // 已登出(401)或没有可用通道：清掉失效登录态，重新拉起通道等二维码
    if (!r.sock || r.st.state === 'logged_out' || r.st.state === 'error' || r.st.state === 'idle') {
      if (r.st.state === 'logged_out') clearAuthFiles(authDir);
      r.sockGen++; // 让旧 socket 的事件失效
      try { r.sock?.ev?.removeAllListeners?.(); } catch {}
      try { r.sock?.end?.(new Error('re-pair')); } catch {}
      r.sock = null;
      await startWa(accId);
    }
    try {
      await waitFor(() => (r.st.qr || r.st.state === 'connected' || r.st.state === 'logged_out' ? true : ''), 20000);
    } catch (e) {
      throw new Error('WhatsApp 通道还没准备好，请等几秒再试');
    }
    if (r.st.state === 'connected') throw new Error('当前已连接，无需配对');
    if (r.st.state === 'logged_out') throw new Error('登录态已失效，请点「清除登录」后重试');
    const code = await r.sock.requestPairingCode(phone);
    r.st.pairingCode = code;
    r.st.phone = phone;
    try { db.updateWaAccount(accId, { phone }); } catch {}
    console.log(`[wa:${accId}] 已生成配对码:`, code);
    return code;
  } finally {
    r.pairingBusy = false;
  }
}

/** 清空某账号登录态并重启（仅当需要换号/重新配对时调用） */
export async function resetAuth(accId = 'main') {
  const r = rt(accId);
  const acc = db.getWaAccount(accId);
  const authDir = authDirOf(acc);
  r.sockGen++; // 旧 socket 事件全部失效
  try { r.sock?.ev?.removeAllListeners?.(); } catch {}
  try { if (r.sock) await withTimeout(r.sock.logout().catch(() => {}), 3000); } catch {}
  try { r.sock?.end?.(new Error('reset')); } catch {}
  r.sock = null;
  if (r.reconnectTimer) { clearTimeout(r.reconnectTimer); r.reconnectTimer = null; }
  clearAuthFiles(authDir);
  r.st.state = 'idle'; r.st.qr = ''; r.st.pairingCode = ''; r.st.phone = ''; r.st.me = ''; r.st.lastError = '';
  await startWa(accId);
}

/** 删除账号时清理其独立登录态目录（不含默认主账号 data/auth） */
export function removeAccountAuth(accId) {
  if (!accId || accId === 'main') return;
  const dir = path.join(DATA_DIR, 'wa-auth', String(accId));
  try { if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { console.warn('[wa] 删除登录态目录失败:', e.message); }
}