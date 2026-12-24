// wsai Web 服务：网页后台 API + 静态页面
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { registerTrade } from './trade-routes.js';
import {cards,verifiedFaq} from './reception-knowledge.js';
import {receptionManage,updateReceptionMethod} from './reception-manage.js';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { compress } from 'hono/compress';
import QRCode from 'qrcode';
import { config, DATA_DIR } from './config.js';
import * as db from './db.js';
import { getWaState, listWaStates, getQr, startWa, startAllWa, stopWa, removeAccountAuth, requestPairing, resetAuth, fetchWaAbout, checkWaNumber, syncContactsNow, proxyAgentFor } from './wa.js';
import net from 'node:net';
import { humanSend, humanSendMedia, humanSendContact, humanSendPoll, humanSendLocation, mediaMaxBytes, reactToMessage, forwardMessage, resumeAi, sendPaced, translateMessageById, translateOutgoingText, cleanupMedia, migrateLidContacts, refreshContactName, requestChatHistoryForMedia, requestOlderHistory, loadMessageMedia, saveContactToWa, resolveQuickName, requestWaContactRefresh, cancelAllScheduledAi, cancelScheduledAiFor } from './pipeline.js';
import { initReplyConfig, seedReplyIfEmpty } from './replystore.js';
import { mountReplyLibrary } from './reply-api.js';
import { runAiFollowups, suggestReplies, STAGE_LABELS } from './screen.js';
import { primeTranslateCache, chatDirect, chat, translateToLang, translateToZh } from './llm.js';
import { fullTranscriptWithStats } from './sales-history.js';
import { loadKb, salesPlaybookStats } from './kb.js';
import { getKbManageData, mutateKb, exportKbDownload, getProductLibraryData, mutateProductLibrary } from './kbmanage.js';
import { getKbBackupStatus, scheduleKbBackup } from './kbbackup.js';
import { fixFakeLidContacts } from './db.js';
import { catalog, getKeys, resolveSpec, settingSpec, sanitizeStoredKeys, isSaneKey, getCustom, getProvider, providerBase, providerKey, setProviderModels, modelLabel, fallbackSpec } from './models.js';
import { getFx } from './fx.js';
import { renderDocHtml } from './docprint.js';
import { buildQuoteText } from './quotetext.js';
import { translateDocEnglish } from './docenglish.js';
import { sseSubscribe, ssePublish, sseClientCount } from './realtime.js';
import { getAvatar, cleanupAvatars } from './avatar.js';
import { humanTakeoverHoldPatch, FOLLOWUP_LIMITS } from './followup.js';

// 进程级兜底：未捕获的 Promise 拒绝只记录日志，不让整个 WhatsApp 接待服务退出（未捕获同步异常仍交给 PM2 重启）
process.on('unhandledRejection', (reason) => {
  try { console.error('[process] unhandledRejection:', reason?.stack || reason); } catch {}
});

// 单证输出前准备：把用户填写的中文商品名/公司名/备注/国家等翻成英文（带缓存），并兜底清洗残留中文
async function englishDocContext(doc) {
  let company = {};
  try { company = JSON.parse(db.getSetting('company') || '{}'); } catch {}
  try {
    return await translateDocEnglish(doc, company, (text, lang) => translateToLang(text, lang || 'en', { priority: true }));
  } catch (e) {
    console.warn('[doc-english] 翻译失败，使用兜底清洗:', e.message);
    return translateDocEnglish(doc, company, null);
  }
}

// 去掉敏感字段后的设置（Key 永不下发前端）
function publicSettings() {
  const s = db.allSettings();
  delete s.llm_keys;
  // 内部迁移标记不暴露给前端
  for (const k of Object.keys(s)) if (/^master_.*_v\d+$/.test(k) || k === 'master_switch_semantics_v1') delete s[k];
  return s;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
process.chdir(ROOT);

const TOKEN_TTL_MS = 90 * 24 * 3600 * 1000;
const tokens = new Map(); // token -> { userId, exp }（90 天过期；持久化在 SQLite auth_sessions，重启/发版不再掉登录）
const loginFails = new Map(); // ip -> { n, until } 登录失败限速
// 启动时恢复未过期会话，并清理过期记录
try {
  db.purgeExpiredAuthSessions();
  for (const s of db.listAuthSessions()) {
    if (s && s.token && s.exp > Date.now()) tokens.set(s.token, { userId: Number(s.user_id) || 0, exp: Number(s.exp) || 0 });
  }
} catch (e) { console.warn('[auth] 恢复登录会话失败:', e.message); }
const app = new Hono();

// 当前登录用户（鉴权中间件写入 c.set('user', ...)）
const curUser = (c) => { try { return c.get('user'); } catch { return null; } };
/** 数据范围：owner 默认全工作空间；非 owner 限定自己工作空间；业务员仅本人名下 + 公共池 */
function scopeOf(c) {
  const u = curUser(c);
  if (!u) return { workspaceId: '', ownerId: 0 };
  const ws = u.workspace_id || 'default';
  if (u.role === 'owner') {
    const qws = String(c.req.query?.('workspace') || '').trim();
    return { workspaceId: qws || '', ownerId: 0 };
  }
  const bound = (u.role === 'sales' || u.role === 'support') ? db.userWaAccountIds(u.id) : [];
  if (u.role === 'sales') return { workspaceId: ws, ownerId: u.id, accountIds: bound, poolOnlyBound: true };
  if (u.role === 'support' && bound.length) return { workspaceId: ws, ownerId: u.id, accountIds: bound };
  return { workspaceId: ws, ownerId: 0 };
}
/** 联系人是否在指定用户可见范围内（跨工作空间/业务员/绑定账号越权一律视为不可见） */
function userCanSeeContact(u, contact) {
  if (!u || !contact) return false;
  if (u.role === 'owner') return true;
  if ((contact.workspace_id || 'default') !== (u.workspace_id || 'default')) return false;
  if (u.role === 'sales') {
    const owner = Number(contact.owner_user_id || 0);
    if (owner) return owner === Number(u.id);
    const bound = db.userWaAccountIds(u.id);
    return bound.length ? bound.includes(contact.source_account_id || 'main') : false;
  }
  if (u.role === 'support') {
    const owner = Number(contact.owner_user_id || 0);
    if (owner && owner === Number(u.id)) return true;
    const bound = db.userWaAccountIds(u.id);
    if (bound.length) return bound.includes(contact.source_account_id || 'main');
  }
  return true;
}
function contactInScope(c, contact) { return userCanSeeContact(curUser(c), contact); }
/** 联系人存在且在可见范围内才放行；否则返回 404 响应 */
function guardContact(c, jid) {
  const ct = db.getContact(jid);
  if (!ct || !contactInScope(c, ct)) return c.json({ error: '联系人不存在或不在你的客户范围内' }, 404);
  return null;
}
/** 消息存在且所属联系人可见才放行；否则返回 404 响应 */
function guardMessage(c, id) {
  const m = db.getMessage(id);
  if (!m || !contactInScope(c, db.getContact(m.jid))) return c.json({ error: '消息不存在或不在你的客户范围内' }, 404);
  return null;
}
/** 单证（报价单/PI）范围：带客户 jid 时按客户可见范围；无客户的由当前登录成员共享 */
function docInScope(c, doc) {
  if (!doc) return false;
  const jid = String(doc.customer_jid || '').trim();
  if (!jid) return true;
  return contactInScope(c, db.getContact(jid));
}
/** 让某用户的旧登录会话全部失效（停用/改密/删除时调用） */
function purgeUserSessions(userId) {
  for (const [t, s] of tokens) { if (s && Number(s.userId) === Number(userId)) tokens.delete(t); }
  try { db.deleteUserAuthSessions(userId); } catch {}
}
/** 路由级权限守卫 */
function need(perm) {
  return async (c, next) => {
    const u = curUser(c);
    if (!u || !db.roleCan(u.role, perm)) return c.json({ error: '没有权限执行该操作' }, 403);
    return next();
  };
}

app.onError((err, c) => {
  console.error('[http] 未捕获异常:', err?.message || err);
  return c.json({ error: '服务器内部错误，请稍后重试' }, 500);
});
// 开启 gzip/deflate 压缩（JSON 体积可缩小约 70~85%，显著加快列表/会话切换和轮询；SSE 自动跳过）
app.use('*', compress({ threshold: 1024 }));
// 兼容压缩后浏览器回传的弱 ETag（W/"..."）
const normEtag = (v) => String(v || '').replace(/^W\//, '').trim();
// 接口默认不缓存（联系人/会话接口自己设置的 private no-cache 保留），避免模型目录/设置被浏览器旧缓存覆盖
app.use('/api/*', async (c, next) => {
  await next();
  try { if (!c.res.headers.get('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store'); } catch {}
});

// 基础安全响应头 + 请求体大小限制（防止超大 JSON 打爆内存）
app.use('*', async (c, next) => {
  await next();
  try {
    c.res.headers.set('X-Content-Type-Options', 'nosniff');
    c.res.headers.set('X-Frame-Options', 'SAMEORIGIN');
    c.res.headers.set('Referrer-Policy', 'same-origin');
  } catch {}
});
app.use('/api/*', async (c, next) => {
  const cl = Number(c.req.header('content-length') || 0);
  const limit = c.req.path === '/api/send-media' ? 205 * 1024 * 1024 : 1024 * 1024;
  if (cl > limit) return c.json({ error: '请求内容过大' }, 413);
  return next();
});

app.get('/health', (c) => c.json({ ok: true, ts: Date.now() }));

// ---------- 登录（用户名 + 密码；不填用户名默认 admin，兼容旧版只填密码） ----------
function issueSession(c, user) {
  const token = crypto.randomBytes(24).toString('hex');
  const exp = Date.now() + TOKEN_TTL_MS;
  tokens.set(token, { userId: user.id, exp });
  try { db.saveAuthSession(token, user.id, exp); } catch (e) { console.warn('[auth] 保存会话失败:', e.message); }
  if (tokens.size > 500) { const now = Date.now(); for (const [t, s] of tokens) if (!s || s.exp <= now) { tokens.delete(t); try { db.deleteAuthSession(t); } catch {} } }
  setCookie(c, 'wsai_token', token, {
    httpOnly: true, sameSite: 'Lax', path: '/', maxAge: Math.floor(TOKEN_TTL_MS / 1000),
    secure: String(c.req.header('x-forwarded-proto') || '').split(',')[0].trim() === 'https',
  });
  return token;
}
app.post('/api/login', async (c) => {
  const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'local';
  const now = Date.now();
  const fail = loginFails.get(ip);
  if (fail && fail.until > now) return c.json({ error: `密码错误次数过多，请 ${Math.ceil((fail.until - now) / 60000)} 分钟后再试` }, 429);
  let body = {};
  try { body = await c.req.json(); } catch {}
  const username = String(body.username || 'admin').trim().toLowerCase() || 'admin';
  const pw = String(body.password || '');
  try { db.ensureOwnerUser(config.adminPassword); } catch {}
  const auth = db.getUserAuth(username);
  let ok = !!auth && Number(auth.status) === 1 && db.verifyPassword(pw, auth.pass_hash);
  // 兼容兜底：用户名 admin 仍可使用 .env 的 ADMIN_PASSWORD（改过 .env 密码时自动同步哈希；users 缺失时自动补建老板账号）
  if (!ok && username === 'admin') {
    const a = Buffer.from(pw), b = Buffer.from(config.adminPassword);
    if (a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b) && pw !== 'wsai-change-me') {
      try {
        if (!auth) db.createUser({ username: 'admin', password: pw, display_name: '老板', role: 'owner', workspace_id: '' });
        else db.updateUser(auth.id, { password: pw, status: 1 });
        ok = true;
      } catch (e) { console.warn('[auth] 同步 admin 口令失败:', e.message); }
    }
  }
  const auth2 = ok ? db.getUserAuth(username) : null;
  if (!ok) {
    const n = (fail && fail.until <= now ? 0 : fail?.n || 0) + 1;
    loginFails.set(ip, { n, until: n >= 8 ? now + 10 * 60 * 1000 : 0 });
    if (loginFails.size > 2000) loginFails.clear();
    return c.json({ error: '用户名或密码错误' }, 401);
  }
  loginFails.delete(ip);
  const user = db.getUserById(auth2.id);
  db.touchUserLogin(user.id);
  db.addAudit(user, 'login', ip, '');
  issueSession(c, user);
  return c.json({ ok: true, user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role, workspace_id: user.workspace_id } });
});

app.post('/api/logout', (c) => {
  const t = getCookie(c, 'wsai_token');
  if (t) { tokens.delete(t); try { db.deleteAuthSession(t); } catch {} }
  deleteCookie(c, 'wsai_token', {
    path: '/', httpOnly: true, sameSite: 'Lax',
    secure: String(c.req.header('x-forwarded-proto') || '').split(',')[0].trim() === 'https',
  });
  return c.json({ ok: true });
});

// 鉴权 + 权限中间件（/api/* 除 /api/login 外）
const PATH_PERMS = [
  [/^\/api\/wa\/check-number$/, 'chat', 'chat'],
  [/^\/api\/wa\/status$/, 'chat.view', 'chat'], // 所有登录角色可看自己工作空间账号的连接状态（内部仍做范围校验）
  [/^\/api\/kb(\/|$)/, 'kb.read', 'kb.edit'],
  [/^\/api\/settings$/, 'settings.write', 'settings.write'],
  [/^\/api\/llm(\/|$)/, 'settings.write', 'settings.write'],
  [/^\/api\/team(\/|$)/, 'team.manage', 'team.manage'],
  [/^\/api\/wa(\/|$)/, 'wa.manage', 'wa.manage'],
  [/^\/api\/workspaces(\/|$)/, 'workspace.manage', 'workspace.manage'],
  [/^\/api\/funnel$/, 'funnel.view', 'funnel.view'],
  [/^\/api\/sales-board(\/|$)/, 'funnel.view', 'funnel.view'],
  [/^\/api\/contacts\/export$/, 'data.export', 'data.export'],
  [/^\/api\/audit(\/|$)/, 'audit.view', 'audit.view'],
];
app.use('/api/*', async (c, next) => {
  if (c.req.path === '/api/login') return next();
  const t = getCookie(c, 'wsai_token');
  let s = t ? tokens.get(t) : null;
  if (t && !s) {
    // 进程重启/发版后内存 Map 为空时，从 SQLite 持久化会话恢复，避免已登录用户被强制退出
    try {
      const row = db.getAuthSession(t);
      if (row && Number(row.exp) > Date.now()) { s = { userId: Number(row.user_id) || 0, exp: Number(row.exp) || 0 }; tokens.set(t, s); }
      else if (row) { try { db.deleteAuthSession(t); } catch {} }
    } catch {}
  }
  if (!t || !s || !s.exp || s.exp <= Date.now()) { if (t) { tokens.delete(t); try { db.deleteAuthSession(t); } catch {} } return c.json({ error: '未登录' }, 401); }
  const user = db.getUserById(s.userId);
  if (!user || Number(user.status) !== 1) { tokens.delete(t); try { db.deleteAuthSession(t); } catch {} return c.json({ error: '账号已停用，请重新登录' }, 401); }
  c.set('user', user);
  c.set('sessionToken', t);
  const p = c.req.path;
  const method = (c.req.method || 'GET').toUpperCase();
  const readOnly = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  // 特定路径权限
  for (const [re, getPerm, writePerm] of PATH_PERMS) {
    if (re.test(p)) {
      const perm = readOnly ? getPerm : writePerm;
      if (!db.roleCan(user.role, perm)) return c.json({ error: '没有权限执行该操作' }, 403);
      return next();
    }
  }
  // 其余写操作需要接待权限（只读角色 viewer 不能发消息/改资料）
  if (!readOnly && p.startsWith('/api/') && p !== '/api/logout' && !db.roleCan(user.role, 'chat')) {
    return c.json({ error: '只读账号不能执行该操作' }, 403);
  }
  return next();
});

// ---------- SSE 实时推送：新消息 / 回执 / 译文 / 转人工 / 联系人状态 毫秒级到前端 ----------
app.get('/api/events', (c) => {
  const encoder = new TextEncoder();
  let cleanup = null;
  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const send = (chunk) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(chunk)); } catch { cleanup && cleanup(); }
      };
      // 按账号数据范围过滤 SSE：业务员/其它工作空间不会收到不属于自己的客户事件
      const viewer = curUser(c);
      const client = (payload) => {
        if (viewer && viewer.role !== 'owner') {
          try {
            const m = /^event: ([^\n]+)\ndata: ([\s\S]+)\n\n$/.exec(payload);
            if (m) {
              const data = JSON.parse(m[2]);
              const contact = data?.contact || null;
              const jid = data?.jid || data?.message?.jid || contact?.jid || '';
              if (jid) {
                const ct = contact && contact.jid === jid ? contact : db.getContact(jid);
                if (!userCanSeeContact(viewer, ct)) return;
              }
            }
          } catch {}
        }
        send(payload);
      };
      const unsub = sseSubscribe(client);
      const timer = setInterval(() => send(`event: ping\ndata: ${Date.now()}\n\n`), 25000);
      cleanup = () => { if (closed) return; closed = true; clearInterval(timer); try { unsub(); } catch {} try { controller.close(); } catch {} };
      send(`event: hello\ndata: ${JSON.stringify({ ts: Date.now(), clients: sseClientCount() })}\n\n`);
    },
    cancel() { if (cleanup) cleanup(); },
  });
  try { c.req.raw.signal.addEventListener('abort', () => { if (cleanup) cleanup(); }); } catch {}
  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
});
// 供路由层在状态更新后推送联系人快照（pipeline/screen 直接调用 realtime）
function pushContact(jid, extra = {}) {
  try {
    const contact = db.getContact(jid);
    if (contact) ssePublish('contact', { jid, contact, ...extra });
  } catch {}
}

// ---------- 初始化数据 ----------
/** 当前用户可见的 WhatsApp 账号（不含代理密码） */
function waAccountsForUser(user) {
  if (!user) return [];
  let list = db.listWaAccounts();
  if (user.role !== 'owner') list = list.filter((a) => (a.workspace_id || 'default') === (user.workspace_id || 'default'));
  if (user.role !== 'owner' && user.role !== 'admin') {
    const ids = db.userWaAccountIds(user.id);
    // 业务员/客服只能看到管理员绑定给自己的账号；未绑定就返回空，绝不回退到全部账号
    list = list.filter((a) => ids.includes(a.id));
  }
  const stMap = new Map(listWaStates().map((s) => [s.id, s]));
  return list.map((a) => ({
    id: a.id, workspace_id: a.workspace_id, name: a.name, phone: a.phone, enabled: a.enabled, ai_enabled: a.ai_enabled,
    daily_cap: a.daily_cap, proxy_type: a.proxy_type, proxy_host: a.proxy_host, proxy_port: a.proxy_port, proxy_user: a.proxy_user,
    has_proxy_pass: !!a.proxy_pass, last_connected_ts: a.last_connected_ts,
    wa: stMap.get(a.id) || getWaState(a.id),
  }));
}
app.get('/api/bootstrap', (c) => {
  const settings = db.allSettings();
  const user = curUser(c);
  const scope = scopeOf(c);
  const waAccounts = waAccountsForUser(user);
  return c.json({
    user: user ? { id: user.id, username: user.username, display_name: user.display_name, role: user.role, roleLabel: db.ROLE_LABELS[user.role] || user.role, workspace_id: user.workspace_id || '' } : null,
    perms: user ? ['chat', 'docs', 'trade', 'funnel', 'kb.read', 'kb.edit', 'wa.manage', 'team.manage', 'settings.write', 'data.export', 'audit.view', 'workspace.manage'].filter((p) => db.roleCan(user.role, p)) : [],
    workspaces: db.listWorkspaces(),
    waAccounts,
    users: db.roleCan(user?.role, 'team.manage') ? db.listUsers() : [],
    wa: getWaState('main'),
    contacts: db.listContacts({ ...scope }),
    stats: db.contactStats(scope),
    settings: {
      ai_global: settings.ai_global,
      moq: settings.moq,
      moq_style: settings.moq_style,
      moq_order: settings.moq_order,
      a_min_score: settings.a_min_score,
      company: settings.company,
      extra_prompt: settings.extra_prompt,
      kb_notes: settings.kb_notes || '',
      sample_policy: settings.sample_policy || '',
      ai_followup_enabled: settings.ai_followup_enabled,
      ai_followup_after_min: settings.ai_followup_after_min,
      ai_max_followups: settings.ai_max_followups,
      llm_model_chat: settings.llm_model_chat,
      llm_model_translate: settings.llm_model_translate,
      llm_model_chat_fallback: settings.llm_model_chat_fallback || '',
      llm_model_translate_fallback: settings.llm_model_translate_fallback || '',
      llm_thinking: settings.llm_thinking || '0',
      wechat_id: settings.wechat_id || '',
      agent_name: settings.agent_name || '高',
      agent_name_en: settings.agent_name_en || 'Gao',
    },
    outToday: db.getOutCountToday(),
    maxOutPerDay: config.ai.maxOutPerDay,
  });
});

// ---------- WhatsApp 多账号连接（每账号独立登录态 + 独立代理；仅 owner/admin 可见） ----------
const qrCacheMap = new Map(); // accId -> { raw, url }
async function waStatusPayload(accId = 'main') {
  const wa = getWaState(accId);
  let qrDataUrl = '';
  const raw = wa.state === 'qr' ? getQr(accId) : '';
  if (raw) {
    const hit = qrCacheMap.get(accId);
    if (hit && hit.raw === raw) qrDataUrl = hit.url;
    else {
      try { const url = await QRCode.toDataURL(raw, { width: 280, margin: 1, errorCorrectionLevel: 'M' }); qrCacheMap.set(accId, { raw, url }); qrDataUrl = url; } catch {}
    }
  }
  return { ...wa, qrDataUrl };
}
function waAccInScope(c, accId) {
  const u = curUser(c);
  if (!u) return false;
  if (u.role === 'owner') return true;
  // 与账号列表使用同一套可见性规则：未绑定给该业务员的账号一律不可操作
  return waAccountsForUser(u).some((a) => a.id === accId);
}
app.get('/api/wa/status', async (c) => {
  const u = curUser(c);
  const list = waAccountsForUser(u);
  const accId = c.req.query('accountId') || (list[0] && list[0].id) || 'main';
  if (!list.length && !c.req.query('accountId') && u && u.role !== 'owner') return c.json({ wa: { state: 'idle', me: '', lastError: '' }, accounts: [] });
  if (!waAccInScope(c, accId)) return c.json({ error: '没有权限查看该账号' }, 403);
  return c.json({ wa: await waStatusPayload(accId), accounts: list });
});

app.post('/api/wa/pair', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  try {
    const accId = body.accountId || 'main';
    if (!waAccInScope(c, accId)) return c.json({ error: '没有权限操作该账号' }, 403);
    const code = await requestPairing(body.phone, accId);
    return c.json({ ok: true, code, wa: getWaState(accId) });
  } catch (e) {
    return c.json({ error: e.message }, 400);
  }
});

app.post('/api/wa/reset', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const accId = body.accountId || c.req.query('accountId') || 'main';
  if (!waAccInScope(c, accId)) return c.json({ error: '没有权限操作该账号' }, 403);
  await resetAuth(accId);
  return c.json({ ok: true, wa: getWaState(accId) });
});

app.get('/api/wa/check-number', async (c) => {
  const accId = c.req.query('accountId') || '';
  if (accId && !waAccInScope(c, accId)) return c.json({ error: '没有权限使用该账号' }, 403);
  const r = await checkWaNumber(c.req.query('phone') || '', accId);
  return c.json(r);
});

// WhatsApp 账号列表 / 新增 / 修改 / 删除 / 启停 / 测试代理
app.get('/api/wa/accounts', (c) => {
  const u = curUser(c);
  const myWs = u.workspace_id || 'default';
  return c.json({ accounts: waAccountsForUser(u), workspaces: u.role === 'owner' ? db.listWorkspaces() : db.listWorkspaces().filter((w) => w.id === myWs) });
});
app.post('/api/wa/accounts', async (c) => {
  let b = {};
  try { b = await c.req.json(); } catch {}
  try {
    const u = curUser(c);
    const myWs = u.workspace_id || 'default';
    if (u.role !== 'owner' && b.workspace_id && b.workspace_id !== myWs) return c.json({ error: '只能为所属工作空间添加账号' }, 403);
    const acc = db.createWaAccount({
      id: b.id || '', workspace_id: u.role === 'owner' ? (b.workspace_id || 'default') : myWs, name: b.name || '', phone: b.phone || '',
      auth_dir: '', proxy_type: b.proxy_type || '', proxy_host: b.proxy_host || '', proxy_port: b.proxy_port || 0,
      proxy_user: b.proxy_user || '', proxy_pass: b.proxy_pass || '', daily_cap: b.daily_cap || 0,
      enabled: b.enabled === undefined ? 1 : b.enabled, ai_enabled: b.ai_enabled === undefined ? 1 : b.ai_enabled,
    });
    db.updateWaAccount(acc.id, { auth_dir: path.join(DATA_DIR, 'wa-auth', acc.id) });
    db.addAudit(curUser(c), 'wa.create', acc.id, `name=${acc.name} workspace=${acc.workspace_id} proxy=${acc.proxy_type}`);
    if (Number(acc.enabled) !== 0) startWa(acc.id).catch(() => {});
    return c.json({ ok: true, account: waAccountsForUser(curUser(c)).find((a) => a.id === acc.id) });
  } catch (e) { return c.json({ error: e.message || '创建失败' }, 400); }
});
app.put('/api/wa/accounts/:id', async (c) => {
  const id = c.req.param('id');
  let b = {};
  try { b = await c.req.json(); } catch {}
  try {
    const me0 = curUser(c);
    const before = db.getWaAccount(id);
    if (!before) return c.json({ error: '账号不存在' }, 404);
    if (me0.role !== 'owner' && before.workspace_id !== (me0.workspace_id || 'default')) return c.json({ error: '没有权限修改该账号' }, 403);
    const patch = {};
    for (const k of ['name', 'phone', 'workspace_id', 'proxy_type', 'proxy_host', 'proxy_port', 'proxy_user', 'enabled', 'ai_enabled', 'daily_cap']) {
      if (b[k] !== undefined) patch[k] = b[k];
    }
    if (me0.role !== 'owner') patch.workspace_id = before.workspace_id;
    if (id === 'main') delete patch.workspace_id;
    if (b.proxy_pass) patch.proxy_pass = String(b.proxy_pass);
    if (b.proxy_pass === '') patch.proxy_pass = '';
    const acc = db.updateWaAccount(id, patch);
    db.addAudit(curUser(c), 'wa.update', id, Object.keys(patch).join(','));
    // 代理或启用状态变化：重启该账号连接，让新代理立即生效
    const proxyChanged = ['proxy_type', 'proxy_host', 'proxy_port', 'proxy_user', 'proxy_pass'].some((k) => k in patch)
      && (before?.proxy_type !== acc.proxy_type || before?.proxy_host !== acc.proxy_host || before?.proxy_port !== acc.proxy_port || before?.proxy_user !== acc.proxy_user || String(before?.proxy_pass || '') !== String(acc.proxy_pass || ''));
    if (Number(acc.enabled) === 0) stopWa(id);
    else if (proxyChanged || b.enabled !== undefined || b.restart) startWa(id).catch(() => {});
    return c.json({ ok: true, account: waAccountsForUser(curUser(c)).find((a) => a.id === acc.id) });
  } catch (e) { return c.json({ error: e.message || '保存失败' }, 400); }
});
app.delete('/api/wa/accounts/:id', (c) => {
  const id = c.req.param('id');
  try {
    const me0 = curUser(c);
    const before = db.getWaAccount(id);
    if (!before) return c.json({ error: '账号不存在' }, 404);
    if (id === 'main') return c.json({ error: '主账号是系统默认账号，不能删除（可停用）' }, 400);
    if (me0.role !== 'owner' && before.workspace_id !== (me0.workspace_id || 'default')) return c.json({ error: '没有权限删除该账号' }, 403);
    stopWa(id);
    removeAccountAuth(id);
    db.deleteWaAccount(id);
    db.addAudit(curUser(c), 'wa.delete', id, '');
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: e.message || '删除失败' }, 400); }
});
// 测试代理连通性（仅 TCP 握手，验证地址/端口可达）
app.post('/api/wa/test-proxy', async (c) => {
  let b = {};
  try { b = await c.req.json(); } catch {}
  const host = String(b.proxy_host || '').trim();
  const port = Number(b.proxy_port) || 0;
  if (!host || !port) return c.json({ ok: false, error: '请填写代理地址和端口' });
  try { proxyAgentFor({ proxy_type: b.proxy_type || 'socks5', proxy_host: host, proxy_port: port, proxy_user: b.proxy_user, proxy_pass: b.proxy_pass }); }
  catch (e) { return c.json({ ok: false, error: '代理参数无效：' + e.message }); }
  const t0 = Date.now();
  const ok = await new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (v) => { try { s.destroy(); } catch {} resolve(v); };
    s.setTimeout(6000, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
  return c.json({ ok, ms: Date.now() - t0, error: ok ? '' : '无法连接到代理地址/端口（请检查地址、端口、白名单）' });
});

// ---------- 团队与权限（owner/admin） ----------
app.get('/api/team', (c) => {
  const u = curUser(c);
  const myWs = u.workspace_id || 'default';
  const allUsers = db.listUsers();
  const visibleUsers = (u.role === 'owner' ? allUsers : allUsers.filter((x) => x.workspace_id && x.workspace_id === myWs))
    .map((x) => ({ ...x, wa_accounts: db.userWaAccountIds(x.id) }));
  return c.json({
    users: visibleUsers,
    workspaces: u.role === 'owner' ? db.listWorkspaces() : db.listWorkspaces().filter((w) => w.id === myWs),
    roles: db.ROLES.map((r) => ({ id: r, label: db.ROLE_LABELS[r], perms: db.ROLE_PERMS[r] })),
    accounts: db.listWaAccounts(u.role === 'owner' ? '' : myWs).map((a) => ({ id: a.id, name: a.name, workspace_id: a.workspace_id })),
    audit: db.roleCan(u.role, 'audit.view') ? db.listAudit(120) : [],
  });
});
// 账号绑定只接受目标成员所属工作空间内已存在的 WhatsApp 账号，避免通过接口跨工作空间绑定
function allowedWaAccountIds(workspaceId, list) {
  const ws = workspaceId || 'default';
  const allowed = new Set(db.listWaAccounts().filter((a) => (a.workspace_id || 'default') === ws).map((a) => a.id));
  return [...new Set((Array.isArray(list) ? list : []).map((x) => String(x || '')).filter((id) => allowed.has(id)))];
}
app.post('/api/team/users/create', async (c) => {
  let b = {};
  try { b = await c.req.json(); } catch {}
  try {
    const u = curUser(c);
    if (b.role === 'owner' && u.role !== 'owner') return c.json({ error: '只有老板可以创建老板账号' }, 403);
    const workspace_id = u.role === 'owner' ? (b.workspace_id ?? 'default') : (u.workspace_id || 'default');
    const created = db.createUser({ username: b.username, password: b.password, display_name: b.display_name, role: b.role || 'sales', workspace_id });
    if (Array.isArray(b.wa_accounts)) db.setUserWaAccounts(created.id, allowedWaAccountIds(created.workspace_id, b.wa_accounts));
    db.addAudit(u, 'team.create', created.username, `role=${created.role} ws=${created.workspace_id}`);
    return c.json({ ok: true, user: created });
  } catch (e) { return c.json({ error: e.message || '创建失败' }, 400); }
});
app.put('/api/team/users/:id', async (c) => {
  const id = Number(c.req.param('id'));
  let b = {};
  try { b = await c.req.json(); } catch {}
  try {
    const me = curUser(c);
    const target = db.getUserById(id);
    if (!target) return c.json({ error: '用户不存在' }, 404);
    if (me.role !== 'owner' && ((target.workspace_id || 'default') !== (me.workspace_id || 'default'))) return c.json({ error: '没有权限修改该工作空间的成员' }, 403);
    if (me.role !== 'owner' && (target.role === 'owner' || target.role === 'admin')) return c.json({ error: '没有权限修改该账号' }, 403);
    if (b.role === 'owner' && me.role !== 'owner') return c.json({ error: '只有老板可以授予老板角色' }, 403);
    if (id === me.id && b.role && b.role !== me.role) return c.json({ error: '不能修改自己的角色' }, 400);
    const patch = {};
    for (const k of ['display_name', 'role', 'workspace_id', 'status', 'password']) if (b[k] !== undefined) patch[k] = b[k];
    if (me.role !== 'owner' && patch.workspace_id !== undefined) patch.workspace_id = target.workspace_id;
    if (id === 1) delete patch.status; // 主账号（老板本人）不允许被停用
    const updated = db.updateUser(id, patch);
    if (Array.isArray(b.wa_accounts)) db.setUserWaAccounts(id, allowedWaAccountIds(updated.workspace_id, b.wa_accounts));
    else if (patch.workspace_id !== undefined && (patch.workspace_id || 'default') !== (target.workspace_id || 'default')) {
      // 切换工作空间后，自动清掉不属于新工作空间的旧账号绑定
      const keep = allowedWaAccountIds(updated.workspace_id, db.userWaAccountIds(id));
      db.setUserWaAccounts(id, keep);
    }
    if (patch.password !== undefined || patch.status !== undefined) purgeUserSessions(id); // 改密/启停后旧会话立即失效
    db.addAudit(me, 'team.update', updated.username, Object.keys(patch).concat(Array.isArray(b.wa_accounts) ? ['wa_accounts'] : []).join(','));
    return c.json({ ok: true, user: updated });
  } catch (e) { return c.json({ error: e.message || '保存失败' }, 400); }
});
app.delete('/api/team/users/:id', (c) => {
  const me = curUser(c);
  const id = Number(c.req.param('id'));
  try {
    const target = db.getUserById(id);
    if (!target) return c.json({ error: '用户不存在' }, 404);
    if (id === me.id) return c.json({ error: '不能删除自己' }, 400);
    if (id === 1) return c.json({ error: '主账号（老板本人）不能删除' }, 400);
    if (me.role !== 'owner' && ((target.workspace_id || 'default') !== (me.workspace_id || 'default'))) return c.json({ error: '没有权限删除该工作空间的成员' }, 403);
    if (me.role !== 'owner' && (target.role === 'owner' || target.role === 'admin')) return c.json({ error: '没有权限删除该账号' }, 403);
    db.deleteUser(id);
    purgeUserSessions(id);
    db.addAudit(me, 'team.delete', target.username, '');
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: e.message || '删除失败' }, 400); }
});

// 工作空间（仅老板新建/修改）
app.get('/api/workspaces', (c) => {
  const u = curUser(c);
  const myWs = u.workspace_id || 'default';
  return c.json({ workspaces: u.role === 'owner' ? db.listWorkspaces() : db.listWorkspaces().filter((w) => w.id === myWs) });
});
app.post('/api/workspaces', async (c) => {
  if (curUser(c).role !== 'owner') return c.json({ error: '只有老板可以新建工作空间' }, 403);
  let b = {};
  try { b = await c.req.json(); } catch {}
  try {
    const w = db.upsertWorkspace({ id: b.id, name: b.name, industry: b.industry || '', site: b.site || '' });
    db.addAudit(curUser(c), 'workspace.upsert', w.id, w.name);
    return c.json({ ok: true, workspace: w });
  } catch (e) { return c.json({ error: e.message || '保存失败' }, 400); }
});
app.get('/api/audit', (c) => {
  const u = curUser(c);
  const items = db.listAudit(Math.min(500, Number(c.req.query('limit')) || 200));
  if (u.role === 'owner') return c.json({ items });
  const myWs = u.workspace_id || 'default';
  const names = new Set(db.listUsers().filter((x) => (x.workspace_id || 'default') === myWs).map((x) => x.username));
  const accIds = new Set(db.listWaAccounts(myWs).map((a) => a.id));
  names.add('system');
  return c.json({ items: items.filter((x) => names.has(x.username) || accIds.has(x.target)) });
});

// ---------- 桌面提醒轮询：返回 since 之后新到的客户来信 + 到点的跟进提醒 ----------
app.get('/api/notify', (c) => {
  const since = Number(c.req.query('since') || 0);
  const now = Date.now();
  const items = since > 0 ? db.getIncomingSince(since, 20).filter((x) => contactInScope(c, db.getContact(x.jid) || x)) : [];
  const followups = since > 0 ? db.getDueFollowups(since, now, 10).filter((x) => contactInScope(c, db.getContact(x.jid) || { jid: x.jid })) : [];
  const handoffs = since > 0 ? db.getHandoffsSince(since, 10).filter((x) => contactInScope(c, db.getContact(x.jid) || { jid: x.jid })) : [];
  return c.json({ now, items, followups, handoffs });
});

// ---------- 联系人 ----------
const sha1 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 20);

// ---------- 客户分配：主管/老板指派；业务员认领公共池客户 ----------
app.post('/api/contacts/:jid/assign', async (c) => {
  const me = curUser(c);
  if (!me || !db.roleCan(me.role, 'team.manage')) return c.json({ error: '没有权限分配客户' }, 403);
  const jid = c.req.param('jid');
  const contact = db.getContact(jid);
  if (!contact || !contactInScope(c, contact)) return c.json({ error: '联系人不存在' }, 404);
  let b = {};
  try { b = await c.req.json(); } catch {}
  const target = db.getUserById(Number(b.userId) || 0);
  const ownerId = Number(b.userId) === 0 || b.userId === null || b.userId === '' ? 0 : (target ? target.id : -1);
  if (ownerId < 0) return c.json({ error: '业务员不存在' }, 400);
  if (target && me.role !== 'owner' && (target.workspace_id || 'default') !== (me.workspace_id || 'default')) return c.json({ error: '不能跨工作空间分配' }, 403);
  db.updateContact(jid, { owner_user_id: ownerId });
  if (ownerId === 0) {
    try { db.addEvent(jid, 'system', '客户已释放回公共池'); } catch {}
  } else {
    try { db.addEvent(jid, 'system', `客户已分配给 ${target.display_name || target.username}`); } catch {}
  }
  db.addAudit(me, 'contact.assign', jid, ownerId ? `user=${target.username}` : 'pool');
  pushContact(jid);
  return c.json({ ok: true, contact: db.getContact(jid) });
});
app.post('/api/contacts/:jid/claim', (c) => {
  const me = curUser(c);
  if (!me || !db.roleCan(me.role, 'chat')) return c.json({ error: '没有权限认领客户' }, 403);
  const jid = c.req.param('jid');
  const contact = db.getContact(jid);
  if (!contact || !contactInScope(c, contact)) return c.json({ error: '联系人不存在' }, 404);
  if (Number(contact.owner_user_id || 0) === Number(me.id)) return c.json({ ok: true, contact, already: true });
  if (Number(contact.owner_user_id || 0) !== 0 && me.role !== 'owner') return c.json({ error: '该客户已被其他业务员跟进' }, 409);
  db.updateContact(jid, { owner_user_id: me.id });
  try { db.addEvent(jid, 'system', `客户由 ${me.display_name || me.username} 认领`); } catch {}
  db.addAudit(me, 'contact.claim', jid, '');
  pushContact(jid);
  return c.json({ ok: true, contact: db.getContact(jid) });
});

app.get('/api/contacts', (c) => {
  const filter = c.req.query('filter') || 'all';
  const q = c.req.query('q') || '';
  const rawLimit = Number(c.req.query('limit'));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(2000, Math.max(1, Math.floor(rawLimit))) : 500;
  const user = curUser(c);
  const scope = scopeOf(c);
  const waFilter = String(c.req.query('account') || '');
  const etag = `"${sha1(`${filter}|${q}|${limit}|${scope.workspaceId}|${scope.ownerId}|${(scope.accountIds || []).join(',')}|${scope.poolOnlyBound ? 1 : 0}|${waFilter}|${db.contactsVersion()}`)}"`;
  if (normEtag(c.req.header('if-none-match')) === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'private, no-cache' } });
  }
  let contacts = db.listContacts({ filter, q, limit, ...scope });
  if (waFilter) contacts = contacts.filter((x) => (x.source_account_id || 'main') === waFilter);
  const payload = { contacts, stats: db.contactStats(scope), etag };
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ETag: etag, 'Cache-Control': 'private, no-cache' },
  });
});

// ---------- 客户 CSV 导出（Excel 可直接打开，带 BOM） ----------
app.get('/api/contacts/export', (c) => {
  const rows = db.exportContacts(scopeOf(c));
  const head = ['编号', '昵称', '名字', '姓氏', '手机号', '国家', '语言', '等级', '阶段', '意向金额USD', '状态', '已添加联系人', '标签', '备注', 'AI摘要', '最近联系', '下次跟进', '跟进事项', 'AI跟进次数'];
  const esc = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s; // 防 CSV 公式注入
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const fmt = (ts) => (ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '');
  const statusMap = { ai: 'AI托管', human: '人工跟进', closed: '已结束' };
  const lines = [head.map(esc).join(',')];
  for (const r of rows) {
    lines.push([
      r.code, r.name, r.first_name, r.last_name, r.phone, r.country, r.lang, r.grade,
      STAGE_LABELS[r.stage || 'new'] || r.stage || '新询盘', r.deal_value || '', statusMap[r.status] || r.status,
      (r.wa_saved || r.wa_confirmed || r.saved) ? '是' : '否', String(r.tags || '').replace(/["\[\]]/g, '').replace(/,+/g, '、'), r.note, r.summary, fmt(r.last_ts), fmt(r.follow_up_at), r.follow_up_note,
      r.ai_followups || 0,
    ].map(esc).join(','));
  }
  const csv = '\uFEFF' + lines.join('\r\n');
  const day = new Date().toISOString().slice(0, 10);
  return new Response(csv, { status: 200, headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="wsai-customers-${day}.csv"`, 'Cache-Control': 'no-store' } });
});

app.get('/api/contacts/:jid', (c) => {
  const jid = c.req.param('jid');
  const peek = c.req.query('peek') === '1'; // 预取只读：不能因为鼠标滑过就把未读清零
  const contact = db.getContact(jid);
  if (!contact || !contactInScope(c, contact)) return c.json({ error: '联系人不存在' }, 404);
  if (!peek && contact.unread) { db.clearUnread(jid); contact.unread = 0; }
  const etag = `"${sha1(db.threadVersion(jid))}"`;
  if (normEtag(c.req.header('if-none-match')) === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'private, no-cache' } });
  }
  // 翻译策略：历史对话默认不自动翻译，气泡里点「立即翻译」按条翻译；新来的实时消息由 pipeline 自动翻译（受客户级自动翻译开关控制）
  const payload = {
    contact,
    messages: db.getMessages(jid, 300),
    events: db.listEvents(jid, 80),
    starred: db.listStarred(jid),
    pinned: db.listPinned(jid),
    docs: db.listDocsByCustomer(jid),
    etag,
  };
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ETag: etag, 'Cache-Control': 'private, no-cache' },
  });
});

// 本地更早已加载消息分页（升序返回，带 _rid 游标）：先把本地已有历史展示出来，不触发手机请求
app.get('/api/contacts/:jid/messages', (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  const beforeTs = Number(c.req.query('beforeTs') || 0);
  const beforeRid = Number(c.req.query('beforeRid') || 0);
  const limit = Math.max(1, Math.min(300, Number(c.req.query('limit') || 100)));
  if (!Number.isFinite(beforeTs) || beforeTs <= 0) return c.json({ error: '缺少分页游标' }, 400);
  const messages = db.getMessagesBefore(jid, beforeTs, Number.isFinite(beforeRid) ? beforeRid : 0, limit);
  return c.json({ ok: true, messages });
});

// 按需向手机拉取该会话更早的一批历史（类似 WhatsApp 网页版上滑加载；只导入文本/元数据，不批量下载媒体）
app.post('/api/contacts/:jid/older-history', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  let body = {};
  try { body = await c.req.json(); } catch {}
  const r = await requestOlderHistory(jid, {
    count: Math.max(1, Math.min(100, Number(body.count || 50))),
    timeoutMs: Math.max(2000, Math.min(20000, Number(body.timeoutMs || 9000))),
  });
  return c.json(r, r.ok ? 200 : (r.busy ? 409 : 400));
});

// 按需向手机拉取历史（保留旧入口给外部调用；现在等同拉取更早一批历史，媒体改为单条点击加载）
app.post('/api/contacts/:jid/media-sync', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  let body = {};
  try { body = await c.req.json(); } catch {}
  const r = await requestChatHistoryForMedia(jid, body.force === true || body.force === '1' ? { force: true } : {});
  return c.json(r, r.ok ? 200 : 400);
});

// 单条媒体按需加载：历史消息/缓存被回收的媒体，用户点击时才从 WhatsApp CDN 或手机回源取回
app.post('/api/messages/:id/media', async (c) => {
  const id = c.req.param('id');
  const g1 = guardMessage(c, id); if (g1) return g1;
  const r = await loadMessageMedia(id);
  return c.json(r, r.ok ? 200 : (r.busy ? 409 : 400));
});

// 单条消息「立即翻译」（历史/任意气泡按钮触发，译文落库后不再重复调模型）
app.post('/api/messages/:id/translate', async (c) => {
  const id = c.req.param('id');
  const g1 = guardMessage(c, id); if (g1) return g1;
  try {
    const r = await translateMessageById(id);
    return c.json({ ok: true, ...r });
  } catch (e) {
    return c.json({ error: e.message }, 400);
  }
});

// 头像资料卡：读取客户 WhatsApp 个性签名（About）
app.get('/api/contacts/:jid/about', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  const about = await fetchWaAbout(jid);
  return c.json({ about });
});

// 「添加联系人」：添加到 WhatsApp 联系人（与 WhatsApp 网页版行为一致，立即生效；可选同步到手机系统通讯录），同时保存本地客户库（昵称/备注/标签）
app.post('/api/contacts/:jid/add', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  const old = db.getContact(jid);
  if (!old) return c.json({ error: '联系人不存在' }, 404);
  let body = {};
  try { body = await c.req.json(); } catch {}
  // 是否已在 WhatsApp 通讯录只由手机同步确认（wa_confirmed），这里只保存本地客户库，不再自动贴「已加好友」标签
  const patch = { saved: 1 };
  const first = String(body.first_name || '').trim().slice(0, 40);
  const last = String(body.last_name || '').trim().slice(0, 40);
  const nameArg = String(body.name || '').trim().slice(0, 80);
  let name = '';
  if (first || last) {
    patch.first_name = first; patch.last_name = last;
    name = `${first} ${last}`.trim();
  } else if (nameArg && !db.isNumericName(nameArg)) {
    name = nameArg;
  } else if (old.first_name || old.last_name) {
    name = `${old.first_name || ''} ${old.last_name || ''}`.trim();
  } else if (old.name && !db.isNumericName(old.name)) {
    name = old.name;
  }
  // 还没有真实昵称：先快速查一次 WhatsApp 用户名（USync），有就用真实昵称写入通讯录
  if (!name || db.isNumericName(name)) {
    const quick = await resolveQuickName(jid);
    if (quick) name = quick;
  }
  if (name && !db.isNumericName(name)) {
    if (first || last || nameArg || !old.name || db.isNumericName(old.name)) patch.name = name;
  }
  const note = typeof body.note === 'string' ? body.note.slice(0, 1500) : '';
  if (note && note !== (old.note || '')) { patch.note = note; patch.note_manual = 1; }
  if (body.country !== undefined) {
    const country = String(body.country || '').trim().slice(0, 40);
    if (country && country !== (old.country || '')) patch.country = country;
  }
  db.updateContact(jid, patch);
  // 添加 WhatsApp 联系人：有昵称用昵称，拿不到按用户要求写手机号；默认与 WhatsApp 网页版一致立即添加，不强制同步手机系统通讯录
  const syncPhone = !!body.sync_phone;
  const wa = await saveContactToWa(jid, undefined, { syncPhone });
  const saved = db.getContact(jid);
  const hasNick = !!saved.name && !db.isNumericName(saved.name);
  const shown = hasNick ? saved.name : (saved.phone ? `+${String(saved.phone).replace(/\D/g, '')}` : '');
  db.addEvent(jid, 'note', wa.ok
    ? `已添加联系人${shown ? `：${shown}` : ''}${syncPhone ? '（已请求同步到手机通讯录）' : ''}`
    : `浏览器里保存成功，但添加 WhatsApp 联系人失败：${wa.error || '未知错误'}`);
  // 仍没有昵称：后台低频再试一次（只查 USync 用户名，不额外拉历史，省流量和省手机资源）；拿到后会自动更新联系人名字
  if (!hasNick) {
    setTimeout(() => { refreshContactName(jid, { skipQuick: false, skipHistory: true }).catch(() => {}); }, 150);
  }
  return c.json({ ok: true, waSaved: !!wa.ok, waError: wa.ok ? '' : (wa.error || '未知错误'), contact: saved, events: db.listEvents(jid, 80) });
});

/** 刷新客户资料：请手机刷新联系人资料（60 秒节流）+ 查 WhatsApp 用户名 + 按需补全昵称（用户主动触发，低频安全） */
app.post('/api/contacts/:jid/refresh', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  const c0 = db.getContact(jid);
  if (!c0) return c.json({ error: '联系人不存在' }, 404);
  const pdo = await requestWaContactRefresh();
  const nameRes = await refreshContactName(jid, { skipQuick: false });
  try { await syncContactsNow(false); } catch {}
  const contact = db.getContact(jid);
  return c.json({ ok: true, pdo, name: nameRes, contact, events: db.listEvents(jid, 80) });
});

// 客户资料管理：昵称/名字/姓氏 / 备注 / 标签 / 跟进计划 / 销售阶段 / 意向金额 / 自动翻译开关（只改人工字段，不碰 AI 槽位）
app.post('/api/contacts/:jid/profile', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  const old = db.getContact(jid);
  if (!old) return c.json({ error: '联系人不存在' }, 404);
  let body = {};
  try { body = await c.req.json(); } catch {}
  const patch = {};
  const events = [];
  if (typeof body.first_name === 'string' || typeof body.last_name === 'string') {
    const first = typeof body.first_name === 'string' ? body.first_name.trim().slice(0, 40) : (old.first_name || '');
    const last = typeof body.last_name === 'string' ? body.last_name.trim().slice(0, 40) : (old.last_name || '');
    const full = `${first} ${last}`.trim();
    if (first !== (old.first_name || '')) patch.first_name = first;
    if (last !== (old.last_name || '')) patch.last_name = last;
    if (full) {
      if (full !== old.name) { patch.name = full; events.push(['note', `修改联系人姓名：${full}`]); }
    } else if (typeof body.name === 'string') {
      const name = body.name.trim().slice(0, 80);
      if (name && name !== old.name) { patch.name = name; events.push(['note', `修改昵称：${old.name || '-'} → ${name}`]); }
    }
  } else if (typeof body.name === 'string') {
    const name = body.name.trim().slice(0, 80);
    if (name && name !== old.name) { patch.name = name; events.push(['note', `修改昵称：${old.name || '-'} → ${name}`]); }
  }
  if (typeof body.note === 'string') {
    const note = body.note.slice(0, 1500);
    if (note !== (old.note || '')) { patch.note = note; patch.note_manual = note ? 1 : 0; events.push(['note', note ? `更新备注：${note.slice(0, 200)}` : '清空备注']); }
  }
  if (typeof body.tags === 'string' || Array.isArray(body.tags)) {
    const tags = (Array.isArray(body.tags) ? body.tags.join(',') : String(body.tags))
      .split(/[,，]/).map((s) => s.trim()).filter(Boolean).slice(0, 16).join(',');
    if (tags !== (old.tags || '')) { patch.tags = tags; events.push(['note', tags ? `更新标签：${tags}` : '清空标签']); }
  }
  if (body.follow_up_at !== undefined) {
    const t = Number(body.follow_up_at) || 0;
    if (t !== (old.follow_up_at || 0)) {
      patch.follow_up_at = t >= 0 ? t : 0;
      const when = t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '';
      events.push(['followup', t ? `设置跟进时间：${when}` : '取消跟进提醒']);
    }
  }
  if (typeof body.follow_up_note === 'string') {
    const fn = body.follow_up_note.slice(0, 500);
    if (fn !== (old.follow_up_note || '')) { patch.follow_up_note = fn; if (fn) events.push(['followup', `跟进事项：${fn}`]); }
  }
  if (typeof body.stage === 'string' && Object.prototype.hasOwnProperty.call(STAGE_LABELS, body.stage)) {
    if (body.stage !== (old.stage || 'new')) {
      patch.stage = body.stage;
      events.push(['stage', `阶段改为：${STAGE_LABELS[old.stage || 'new'] || '新询盘'} → ${STAGE_LABELS[body.stage]}`]);
    }
  }
  // 输单原因：仅接受固定选项；阶段进入 lost 记录时间，离开 lost 清空原因与时间
  const nextStage = patch.stage || old.stage || 'new';
  if (typeof body.lost_reason === 'string') {
    const rawReason = body.lost_reason.trim();
    const lr = db.LOST_REASONS.includes(rawReason) ? rawReason : '';
    if (lr !== (old.lost_reason || '')) { patch.lost_reason = lr; events.push(['stage', lr ? `输单原因：${lr}` : '清空输单原因']); }
  }
  if (nextStage === 'lost') {
    if ((old.stage || 'new') !== 'lost' || !old.lost_ts) patch.lost_ts = old.lost_ts || Date.now();
  } else if (old.stage === 'lost' || old.lost_ts) {
    patch.lost_ts = 0;
    if (patch.lost_reason === undefined) patch.lost_reason = '';
  }
  if (body.deal_value !== undefined) {
    const dv = Math.max(0, Math.min(1e8, Number(body.deal_value) || 0));
    if (dv !== Number(old.deal_value || 0)) { patch.deal_value = Math.round(dv * 100) / 100; events.push(['note', `意向金额：$${patch.deal_value}`]); }
  }
  if (body.auto_translate !== undefined) {
    const at = body.auto_translate ? 1 : 0;
    if (at !== (old.auto_translate === 0 ? 0 : 1)) { patch.auto_translate = at; events.push(['status', at ? '开启自动翻译' : '关闭自动翻译']); }
  }
  if (Object.keys(patch).length) {
    db.updateContact(jid, patch);
    for (const [type, content] of events) db.addEvent(jid, type, content);
  }
  return c.json({ ok: true, contact: db.getContact(jid), events: db.listEvents(jid, 80) });
});

// ---------- 一键提炼客户备注：读取该客户全部来回对话，交给 AI 汇总成可直接使用的备注 ----------
app.post('/api/contacts/:jid/note/summarize', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  const contact = db.getContact(jid);
  if (!contact) return c.json({ error: '联系人不存在' }, 404);
  try {
    const history = db.getConversationMessages ? db.getConversationMessages(jid, 20000) : db.getRecentMessages(jid, 400);
    if (!history || !history.length) return c.json({ error: '该客户还没有对话记录，无法提炼备注' }, 400);
    const { text, total, included, truncated } = fullTranscriptWithStats(history, { jid, maxChars: 120000 });
    if (!text || !text.trim()) return c.json({ error: '该客户还没有可提炼的文字对话' }, 400);
    const sys = [
      '你是一名资深外贸销售助理。请阅读业务员与客户的完整 WhatsApp 来回对话，提炼一段供业务员快速接手的中文客户备注。',
      '要求：',
      '1. 只输出备注正文，不要标题、不要 Markdown、不要列表符号、不要“备注：”前缀；总字数控制在 120–260 个汉字。',
      '2. 按商机重点写：客户是谁/所在市场（若对话提到）、明确要的产品款式/材质/数量、价格/预算/报价反馈、交期或目的地、当前卡点、已经答应客户的事项、下一步跟进动作。',
      '3. 必须严格基于对话原文，不要编造；没有提到的信息直接省略，不要写“未知/未提到/unknown”。',
      '4. 用简洁的连续句子或分号分句，口吻像业务员自己写的备注，方便直接复制跟进。',
      `5. 本次提供 ${included}/${total} 条对话${truncated ? '（超长会话已省略中间部分）' : '（完整对话）'}；如对话中存在多轮改口、取消或最终确认，以最新明确表述为准。`,
    ].join('\n');
    let reply = '';
    try {
      reply = await chat([
        { role: 'system', content: sys },
        { role: 'user', content: `客户当前备注：${contact.note || '（无）'}\n\n完整对话记录：\n${text}` },
      ], { purpose: 'chat', temperature: 0.2, maxTokens: 700, timeoutMs: 60000 });
    } catch (e) {
      return c.json({ error: `模型提炼失败：${e.message || '请稍后重试'}` }, 502);
    }
    let note = String(reply || '').replace(/^[\s#*\-•]+/, '').replace(/^(备注|客户备注|Note|Summary)\s*[:：]\s*/i, '').replace(/\*\*/g, '').trim();
    note = note.replace(/\s*\n+\s*/g, '；').replace(/[；;]{2,}/g, '；').slice(0, 1200);
    if (!note) return c.json({ error: '模型未返回有效备注，请重试' }, 502);
    db.updateContact(jid, { note, note_manual: 1 });
    db.addEvent(jid, 'note', 'AI 根据全部对话提炼生成备注');
    pushContact(jid);
    return c.json({ ok: true, note, contact: db.getContact(jid), total, included, truncated });
  } catch (e) {
    return c.json({ error: e.message || '提炼备注失败' }, 500);
  }
});

// 追加一条跟进/沟通记录（人工跟踪）
app.post('/api/contacts/:jid/event', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  let body = {};
  try { body = await c.req.json(); } catch {}
  const content = String(body.content || '').trim().slice(0, 800);
  if (!content) return c.json({ error: '记录内容不能为空' }, 400);
  const type = ['note', 'followup', 'call', 'status', 'other'].includes(body.type) ? body.type : 'note';
  db.addEvent(jid, type, content);
  return c.json({ ok: true, events: db.listEvents(jid, 80) });
});

const resumeGuard = new Map(); // jid -> 上次触发时间，防连点重复触发 AI
app.post('/api/contacts/:jid/alert-seen', async c=>{
  const jid=c.req.param('jid'); if(guardContact(c,jid))return c.json({error:'客户不存在'},404); const body=await c.req.json().catch(()=>null);
  if(!db.getContact(jid))return c.json({error:'客户不存在'},404);
  if(db.acknowledgeAlert(jid,body?.taskId,body?.clicks))pushContact(jid);
  return c.json({contact:db.getContact(jid)});
});
app.post('/api/contacts/:jid/status', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  const curContact = db.getContact(jid);
  if (!curContact) return c.json({ error: '联系人不存在' }, 404);
  let body = {};
  try { body = await c.req.json(); } catch {}
  const status = ['ai', 'human', 'closed'].includes(body.status) ? body.status : null;
  if (!status) return c.json({ error: 'status 不合法' }, 400);
  // 总开关语义：AI 接待总开关关闭时，不允许把单个客户交还 AI（所有对话都显示 AI 接待关）
  if (status === 'ai' && String(db.getSetting('ai_global')) !== '1') return c.json({ error: 'AI 接待总开关已关闭，请先在设置中打开总开关' }, 409);
  const patch = { status };
  if (status === 'ai') {
    if(curContact.alert_kind&&curContact.alert_kind!=='verification')return c.json({error:'请先在外贸业务中处理本次人工接管待办，再交还 AI。'},409);
    patch.bot_turns = 0; patch.needs_human = 0;
    patch.ai_next_followup_at = 0; // 不清零 ai_followups / ai_followup_done：达到上限后永久不再自动沉默跟进
    // 交还 AI 只解除「人工接管」暂停；客户明确约定未来再聊的暂停仍然保留，不安排沉默跟进。
    if (curContact.ai_followup_hold_reason === 'customer_stop') return c.json({ error: '客户已明确停联，不能直接恢复 AI 托管。' }, 409);
    const keepHold = !!(curContact.ai_followup_hold && curContact.ai_followup_hold_reason && curContact.ai_followup_hold_reason !== 'human_takeover');
    patch.ai_followup_hold = keepHold ? 1 : 0;
    patch.ai_followup_hold_ts = keepHold ? (Number(curContact.ai_followup_hold_ts) || 0) : 0;
    patch.ai_followup_hold_reason = keepHold ? String(curContact.ai_followup_hold_reason || '') : '';
  }
  if (status === 'human') { patch.needs_human = 1; patch.ai_next_followup_at = 0; Object.assign(patch, humanTakeoverHoldPatch(curContact)); }
  if (status === 'closed') { patch.needs_human = 0; patch.ai_next_followup_at = 0; }
  db.updateContact(jid, patch);
  db.addEvent(jid, 'status', `状态改为：${status === 'ai' ? 'AI 托管（自动接待/跟进）' : status === 'human' ? '人工跟进' : '已结束'}`);
  pushContact(jid);
  let aiResume = false;
  if (status === 'ai' && String(db.getSetting('ai_global')) === '1') {
    const last = resumeGuard.get(jid) || 0;
    if (Date.now() - last > 3000) {
      resumeGuard.set(jid, Date.now());
      if (resumeGuard.size > 500) resumeGuard.clear();
      aiResume = true;
      // 异步让 AI 立即接管：客户在等回复就马上回，刚回过则自动安排跟进（不阻塞接口）
      resumeAi(jid).catch((e) => console.warn('[ai-resume]', e.message));
    }
  }
  return c.json({ ok: true, contact: db.getContact(jid), aiResume });
});

// 单个客户的沉默跟进开关（只影响自动沉默跟进，不影响 AI 接待客户来信；关闭后该客户不会被自动追问）
app.post('/api/contacts/:jid/followup', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  const cur = db.getContact(jid);
  if (!cur) return c.json({ error: '联系人不存在' }, 404);
  let body = {};
  try { body = await c.req.json(); } catch {}
  if (body.enabled === undefined) return c.json({ error: '缺少 enabled' }, 400);
  const enabled = body.enabled === true || body.enabled === 1 || body.enabled === '1';
  if (enabled && String(db.getSetting('ai_followup_enabled')) !== '1') return c.json({ error: '沉默跟进总开关已关闭，请先在设置中打开总开关' }, 409);
  if (enabled && String(db.getSetting('ai_global')) !== '1') return c.json({ error: 'AI 接待总开关已关闭，请先打开 AI 接待总开关' }, 409);
  const maxF = Math.max(1, Math.min(10, Number(db.allSettings().ai_max_followups) || 3));
  if(enabled&&(cur.ai_followup_hold_reason==='customer_stop'||(cur.alert_kind&&cur.alert_kind!=='verification')))return c.json({error:'停联或人工接管任务未完成，不能开启沉默跟进。'},409);
  if (enabled && (Number(cur.ai_followup_done || 0) === 1 || (Number(cur.ai_followups) || 0) >= maxF)) {
    if (Number(cur.ai_followup_done || 0) !== 1) db.updateContact(jid, { ai_followup_done: 1, ai_next_followup_at: 0 });
    return c.json({ error: '该客户已达到自动跟进次数上限，永久不再自动沉默跟进' }, 400);
  }
  const patch = { ai_followup_on: enabled ? 1 : 0 };
  if (!enabled) patch.ai_next_followup_at = 0;
  db.updateContact(jid, patch);
  db.addEvent(jid, 'status', enabled ? '已开启该客户的沉默跟进（仅在 AI 接待状态生效，并按设置间隔和次数执行）' : '已关闭该客户的沉默跟进（仅影响自动沉默跟进，AI 仍会接待客户来信）');
  pushContact(jid);
  return c.json({ ok: true, contact: db.getContact(jid) });
});

app.post('/api/contacts/:jid/grade', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  if (!db.getContact(jid)) return c.json({ error: '联系人不存在' }, 404);
  let body = {};
  try { body = await c.req.json(); } catch {}
  const grade = ['A', 'B', 'C', ''].includes(body.grade) ? body.grade : null;
  if (grade === null) return c.json({ error: 'grade 不合法' }, 400);
  // A/B/C 为人工设置并锁定，后续 AI 自动评分不再覆盖；选「未评」恢复 AI 自动评级
  const grade_manual = grade ? 1 : 0;
  db.updateContact(jid, { grade, grade_manual });
  db.addEvent(jid, 'grade', grade ? `等级手动改为：${grade} 类（人工锁定，AI 不再自动覆盖）` : '等级清空为未评（恢复 AI 自动评级）');
  pushContact(jid);
  return c.json({ ok: true, contact: db.getContact(jid) });
});

// ---------- 人工发送（文本：中文默认翻译成客户语言后发送，翻译失败/异常绝不直出中文；direct=true 才原样发送） ----------
app.post('/api/send', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  if (!contactInScope(c, db.getContact(body.jid))) return c.json({ error: '联系人不存在或不在你的客户范围内' }, 404);
  try {
    const res = await humanSend(body.jid, body.text, { replyTo: body.replyTo || '', direct: body.direct === true || body.direct === '1', accountId: String(body.accountId || '').trim() });
    return c.json({ ok: true, ...res });
  } catch (e) {
    return c.json({ error: e.message }, 400);
  }
});

// ---------- 人工发送媒体（图片/视频/音频/文档/贴纸，上限对齐 WhatsApp Web） ----------
const KIND_LABEL = { image: '图片', video: '视频', audio: '音频', document: '文档', sticker: '贴纸' };
app.post('/api/send-media', async (c) => {
  try {
    const fd = await c.req.formData();
    const f = fd.get('file');
    if (!f || typeof f === 'string') return c.json({ error: '缺少文件' }, 400);
    if (!contactInScope(c, db.getContact(String(fd.get('jid') || '')))) return c.json({ error: '联系人不存在或不在你的客户范围内' }, 404);
    const mime = String(f.type || '');
    let kind = String(fd.get('kind') || '').trim();
    if (!['image', 'video', 'audio', 'document', 'sticker'].includes(kind)) {
      kind = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'document';
    }
    const limit = mediaMaxBytes(kind);
    if (f.size > limit) {
      const mb = Math.round(limit / 1048576);
      return c.json({ error: `${KIND_LABEL[kind] || '文件'}过大（最多 ${mb}MB）` }, 413);
    }
    const buf = Buffer.from(await f.arrayBuffer());
    const res = await humanSendMedia(String(fd.get('jid') || ''), {
      buffer: buf, mimetype: mime, fileName: f.name || '', kind,
      caption: String(fd.get('caption') || ''), replyTo: String(fd.get('replyTo') || ''),
      direct: String(fd.get('direct') || '') === '1' || String(fd.get('direct') || '') === 'true',
      ptt: String(fd.get('ptt') || '') === '1',
      accountId: String(fd.get('accountId') || '').trim(),
    });
    return c.json({ ok: true, ...res });
  } catch (e) {
    return c.json({ error: e.message || '发送失败' }, 400);
  }
});

// ---------- 产品库资料发送：选择 WhatsApp 账号 + 客户，网页资料发链接卡片、图片资料发实拍图 ----------
app.post('/api/products/send', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const jid = String(body.jid || '').trim();
  if (!jid || !contactInScope(c, db.getContact(jid))) return c.json({ error: '请选择客户（联系人不存在或不在你的客户范围内）' }, 404);
  const accountId = String(body.accountId || '').trim();
  if (accountId && !waAccInScope(c, accountId)) return c.json({ error: '所选 WhatsApp 账号不在你的可用范围内' }, 403);
  if (!accountId) return c.json({ error: '请选择要发送的 WhatsApp 账号' }, 400);
  const type = body.type === 'image' ? 'image' : 'web';
  const data = getProductLibraryData();
  const ind = (data.industries || []).find((x) => x.id === String(body.industryId || ''));
  if (!ind) return c.json({ error: '产品库行业不存在，请刷新后重试' }, 404);
  const item = (type === 'image' ? ind.images : ind.web || []).find((x) => x.id === String(body.itemId || ''));
  if (!item) return c.json({ error: '产品资料不存在，请刷新后重试' }, 404);
  try {
    const rawCap = [item.title || '', type === 'web' ? '' : (item.desc || '')].filter(Boolean).join('\n').trim();
    let cap = '';
    if (rawCap) {
      try { const tr = await translateOutgoingText(jid, rawCap, { direct: false }); cap = String(tr.out || '').trim(); } catch (e) { console.warn('[product-send] 文案翻译失败，改为仅发链接/图片:', e.message); }
    }
    if (type === 'web') {
      const url = String(item.url || '').trim();
      if (!/^https?:\/\//i.test(url)) return c.json({ error: '该网页资料链接无效' }, 400);
      const text = cap ? `${cap}\n${url}` : url;
      const res = await humanSend(jid, text, { direct: true, accountId });
      return c.json({ ok: true, type: 'web', ...res });
    }
    const url = String(item.url || '').trim();
    if (!/^https?:\/\//i.test(url)) return c.json({ error: '该图片资料链接无效' }, 400);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    let resp;
    try { resp = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 WSAI-ProductSender' } }); }
    finally { clearTimeout(timer); }
    if (!resp.ok) return c.json({ error: `产品图片下载失败（HTTP ${resp.status}）` }, 400);
    const mime = String(resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!mime.startsWith('image/')) return c.json({ error: '该图片资料地址返回的不是图片，无法发送' }, 400);
    const len = Number(resp.headers.get('content-length') || 0);
    if (len > 15 * 1024 * 1024) return c.json({ error: '产品图片超过 15MB，无法发送' }, 413);
    const buffer = Buffer.from(await resp.arrayBuffer());
    if (buffer.length > 15 * 1024 * 1024) return c.json({ error: '产品图片超过 15MB，无法发送' }, 413);
    const ext = mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'jpg';
    const res = await humanSendMedia(jid, { buffer, mimetype: mime, fileName: `product-${item.id || Date.now()}.${ext}`, kind: 'image', caption: cap, direct: true, accountId });
    return c.json({ ok: true, type: 'image', ...res });
  } catch (e) {
    return c.json({ error: e.message || '发送失败' }, 400);
  }
});

// ---------- 人工发送 WhatsApp 原生消息：联系人 / 投票 / 位置 ----------
app.post('/api/send-contact', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  if (!contactInScope(c, db.getContact(String(body.jid || '')))) return c.json({ error: '联系人不存在或不在你的客户范围内' }, 404);
  try {
    const res = await humanSendContact(String(body.jid || ''), { name: body.name || '', phone: body.phone || '' });
    return c.json({ ok: true, ...res });
  } catch (e) { return c.json({ error: e.message || '发送失败' }, 400); }
});
app.post('/api/send-poll', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  if (!contactInScope(c, db.getContact(String(body.jid || '')))) return c.json({ error: '联系人不存在或不在你的客户范围内' }, 404);
  try {
    const res = await humanSendPoll(String(body.jid || ''), { question: body.question || '', options: body.options || [] });
    return c.json({ ok: true, ...res });
  } catch (e) { return c.json({ error: e.message || '发送失败' }, 400); }
});
app.post('/api/send-location', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  if (!contactInScope(c, db.getContact(String(body.jid || '')))) return c.json({ error: '联系人不存在或不在你的客户范围内' }, 404);
  try {
    const res = await humanSendLocation(String(body.jid || ''), { lat: body.lat, lng: body.lng, name: body.name || '', address: body.address || '' });
    return c.json({ ok: true, ...res });
  } catch (e) { return c.json({ error: e.message || '发送失败' }, 400); }
});

// ---------- 消息操作：表情回应 / 星标 / 置顶 / 本地删除 / 转发 / AI 聊天建议 ----------
app.post('/api/messages/:id/react', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const g1 = guardMessage(c, c.req.param('id')); if (g1) return g1;
  try {
    const r = await reactToMessage(c.req.param('id'), body.emoji || '');
    return c.json({ ok: true, ...r });
  } catch (e) { return c.json({ error: e.message }, 400); }
});
app.post('/api/messages/:id/star', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const m = db.getMessage(c.req.param('id'));
  if (!m) return c.json({ error: '消息不存在' }, 404);
  if (!contactInScope(c, db.getContact(m.jid))) return c.json({ error: '消息不存在或不在你的客户范围内' }, 404);
  const val = body.starred === undefined ? (m.starred ? 0 : 1) : (body.starred ? 1 : 0);
  db.updateMessage(m.id, { starred: val });
  ssePublish('refresh', { jid: m.jid, kind: 'star' });
  return c.json({ ok: true, id: m.id, starred: val });
});
app.post('/api/messages/:id/pin', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const m = db.getMessage(c.req.param('id'));
  if (!m) return c.json({ error: '消息不存在' }, 404);
  if (!contactInScope(c, db.getContact(m.jid))) return c.json({ error: '消息不存在或不在你的客户范围内' }, 404);
  const val = body.pinned === undefined ? (m.pinned ? 0 : 1) : (body.pinned ? 1 : 0);
  db.updateMessage(m.id, { pinned: val });
  ssePublish('refresh', { jid: m.jid, kind: 'pin' });
  return c.json({ ok: true, id: m.id, pinned: val });
});
app.delete('/api/messages/:id', (c) => {
  const m = db.getMessage(c.req.param('id'));
  if (!m) return c.json({ error: '消息不存在' }, 404);
  if (!contactInScope(c, db.getContact(m.jid))) return c.json({ error: '消息不存在或不在你的客户范围内' }, 404);
  db.updateMessage(m.id, { deleted: 1, pinned: 0, starred: 0 });
  ssePublish('refresh', { jid: m.jid, kind: 'delete' });
  return c.json({ ok: true, id: m.id });
});
app.post('/api/messages/:id/forward', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const g1 = guardMessage(c, c.req.param('id')); if (g1) return g1;
  if (!contactInScope(c, db.getContact(String(body.targetJid || '')))) return c.json({ error: '目标联系人不在你的客户范围内' }, 404);
  try {
    const r = await forwardMessage(c.req.param('id'), body.targetJid || '');
    return c.json({ ok: true, ...r });
  } catch (e) { return c.json({ error: e.message }, 400); }
});
app.post('/api/contacts/:jid/refresh-name', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  try {
    const r = await refreshContactName(jid);
    return c.json(r, r.ok ? 200 : 400);
  } catch (e) { return c.json({ ok: false, error: e.message || '补全昵称失败' }, 500); }
});

app.post('/api/contacts/:jid/suggest', async (c) => {
  const jid = c.req.param('jid');
  const g1 = guardContact(c, jid); if (g1) return g1;
  if (!db.getContact(jid)) return c.json({ error: '联系人不存在' }, 404);
  try {
    const r = await suggestReplies(jid);
    // 预热翻译缓存：点击建议直接命中缓存秒发
    for (const s of r.suggestions) {
      if (s.target) primeTranslateCache(r.lang, s.zh, s.target);
    }
    return c.json({ ok: true, ...r });
  } catch (e) {
    return c.json({ error: e.message || '生成建议失败' }, 400);
  }
});

// ---------- 快捷回复模板 ----------
app.get('/api/quick-replies', (c) => c.json({ items: db.listQuickReplies() }));
app.post('/api/quick-replies', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const item = db.addQuickReply(body.title || '', body.content || '');
  if (!item) return c.json({ error: '内容不能为空' }, 400);
  return c.json({ ok: true, item });
});
app.delete('/api/quick-replies/:id', (c) => {
  return db.deleteQuickReply(c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: '不存在' }, 404);
});

// ---------- 销售回复库（人工辅助；独立表，不占用旧快捷回复 200 条） ----------
try { initReplyConfig(); } catch (e) { console.warn('[reply-lib] 配置初始化失败:', e.message); }
try { const seeded = seedReplyIfEmpty('default', 0); if (seeded && !seeded.skipped) console.log('[reply-lib] 已从正式交付 JSON 导入：', JSON.stringify(seeded)); }
catch (e) { console.warn('[reply-lib] 种子导入跳过:', e.message); }
mountReplyLibrary(app, {
  curUser, contactInScope, waAccInScope,
  onStopContact: async (jid) => ({ canceled: cancelScheduledAiFor(jid) }),
  onPauseContact: (jid) => { cancelScheduledAiFor(jid); },
  // 简单快捷回复：人工点击“确认发送”后才直发已确认英文；本地模拟模式不触达真实 WhatsApp
  sendQuickReply: async (jid, text, extra = {}) => {
    if (['1', 'true'].includes(String(process.env.WSAI_SIM_ONLY || '').toLowerCase()) || ['1', 'true'].includes(String(process.env.WSAI_UI_FIXTURE || '').toLowerCase())) {
      return { id: 'sim_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7), sent: text, original: extra.zh_text || text, simulated: true };
    }
    const r = await humanSend(jid, text, { direct: true });
    // 快捷回复由人工确认过中英对照：落库后保留中文原文与 quick_reply 标记，刷新后气泡仍与发送时一致
    try {
      if (r?.id) db.updateMessage(r.id, {
        translated: extra.zh_text || '',
        meta: JSON.stringify({ human: 1, translated: 1, srcLang: 'zh', tgtLang: 'en', quick_reply: 1, card_id: extra.card_id || '', simulated: 0 }),
      });
    } catch {}
    return r;
  },
  translateText: async (text, { from, to } = {}) => {
    if (to === 'en') return await translateToLang(text, 'en', { priority: true });
    return await translateToZh(text, { priority: true });
  },
});

// ---------- 知识库状态（官网产品目录 + FAQ + 老板补充资料） ----------
app.get('/api/kb/stats', (c) => {
  const kb = loadKb();
  const s = db.allSettings();
  return c.json({
    total: kb.total || 0, categories: kb.categories?.length || 0, faq: kb.faq?.length || 0,
    builtAt: kb.builtAt || '', source: kb.source || '', site: kb.siteInfo || {},
    kbNotesLen: String(s.kb_notes || '').length,
    playbook: salesPlaybookStats(),
  });
});

// ---------- 知识库分类管理（网页端独立选项卡：查看 + 增删改） ----------
app.get('/api/kb/manage', (c) => {
  try { const kbBackup = getKbBackupStatus(); return c.json({ ...getKbManageData(), kbBackup, giteeBackup: kbBackup }); }
  catch (e) { return c.json({ error: e.message || '知识库读取失败' }, 500); }
});

app.get('/api/kb/reception',c=>{try{return c.json(receptionManage(cards,verifiedFaq('MOQ sample price deliver payment logo factory catalog',true)))}catch{return c.json({error:'接待知识读取失败，请检查知识文件'},500)}});
app.post('/api/kb/reception',async c=>{
 try{const body=await c.req.json();const r=updateReceptionMethod(body,cards);scheduleKbBackup('kb-edit');return c.json(r)}
 catch(e){return c.json({error:e.message||'保存失败'},400)}
});

// 知识库分类/整库导出下载（原始条目结构，带中文文件名）
app.get('/api/kb/manage/download', (c) => {
  try {
    const r = exportKbDownload(c.req.query('library') || 'general', c.req.query('section') || '');
    const body = JSON.stringify(r.data, null, 2) + '\n';
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="kb-export.json"; filename*=UTF-8''${encodeURIComponent(r.filename)}`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    return c.json({ error: e.message || '导出失败' }, Number(e.status) || 400);
  }
});

app.post('/api/kb/manage', async (c) => {
  const clen = Number(c.req.header('content-length') || 0);
  if (Number.isFinite(clen) && clen > 256 * 1024) return c.json({ error: '请求内容过大' }, 413);
  let body = {};
  try { body = await c.req.json(); } catch { return c.json({ error: '请求格式不正确' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: '请求格式不正确' }, 400);
  try {
    const r = mutateKb({
      library: body.library, section: body.section, action: body.action,
      index: body.index, text: body.text, expectHash: body.expectHash,
    });
    // 每次知识库更新后异步排队直接备份到 GitHub（失败不影响本次保存，状态记录在 kbBackup）
    scheduleKbBackup('kb-edit');
    const kbBackup = getKbBackupStatus();
    return c.json({ ...r, kbBackupQueued: kbBackup.enabled, kbBackup, giteeBackupQueued: kbBackup.enabled, giteeBackup: kbBackup });
  } catch (e) {
    return c.json({ error: e.message || '知识库保存失败' }, Number(e.status) || 400);
  }
});

// ---------- 产品库独立页面：按行业维护网页推荐 / 图片推荐资料 ----------
app.get('/api/kb/products', (c) => {
  try { return c.json(getProductLibraryData()); }
  catch (e) { return c.json({ error: e.message || '产品库读取失败' }, 500); }
});
app.post('/api/kb/products', async (c) => {
  const clen = Number(c.req.header('content-length') || 0);
  if (Number.isFinite(clen) && clen > 64 * 1024) return c.json({ error: '请求内容过大' }, 413);
  let body = {};
  try { body = await c.req.json(); } catch { return c.json({ error: '请求格式不正确' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: '请求格式不正确' }, 400);
  try {
    const r = mutateProductLibrary(body);
    scheduleKbBackup('kb-edit');
    const kbBackup = getKbBackupStatus();
    return c.json({ ...r, kbBackupQueued: kbBackup.enabled, kbBackup });
  } catch (e) { return c.json({ error: e.message || '产品库保存失败' }, Number(e.status) || 400); }
});

// ---------- 设置 ----------
app.get('/api/settings', (c) => c.json({ settings: publicSettings() }));

app.post('/api/settings', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
  // 先校验 Key，再保存任何设置；防止把后台登录密码/过短文本误存成 API Key（浏览器自动填充常见坑）
  if (body.llm_keys && typeof body.llm_keys === 'object') {
    for (const [pid, val] of Object.entries(body.llm_keys)) {
      if (typeof val !== 'string') continue;
      const v = val.trim();
      if (!v || v === '__clear__') continue;
      if (!isSaneKey(pid, v)) {
        return c.json({ error: 'API Key 格式不正确（疑似误填了后台登录密码或内容过短），设置未保存' }, 400);
      }
    }
  }
  // 先保存 Key / 自定义接口（已校验）；如果本次同时切换模型，需要能让新模型立即通过解析校验
  const oldKeysRaw = db.getSetting('llm_keys') || '';
  const oldCustomRaw = db.getSetting('llm_custom') || '';
  if (body.llm_keys && typeof body.llm_keys === 'object') {
    const cur = getKeys();
    for (const [pid, val] of Object.entries(body.llm_keys)) {
      if (typeof val !== 'string') continue;
      const v = val.trim();
      if (!v) continue;
      if (v === '__clear__') delete cur[pid];
      else cur[pid] = v;
    }
    db.setSetting('llm_keys', JSON.stringify(cur));
  }
  if (body.llm_custom && typeof body.llm_custom === 'object') {
    const baseUrl = String(body.llm_custom.baseUrl ?? '').trim().replace(/\/+$/, '');
    const models = Array.isArray(body.llm_custom.models) ? body.llm_custom.models.join(',') : String(body.llm_custom.models ?? '').trim();
    if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
      if (oldKeysRaw) db.setSetting('llm_keys', oldKeysRaw); else db.setSetting('llm_keys', '{}');
      return c.json({ error: '自定义接口地址需以 http:// 或 https:// 开头' }, 400);
    }
    db.setSetting('llm_custom', JSON.stringify({ baseUrl, models }));
  }
  // 校验所选模型：必须能解析出可用 Key，且模型 ID 在当前供应商的模型目录里（不是随便写的字符串）
  const canUseModel = (spec) => {
    const r = resolveSpec(spec);
    if (!r) return false;
    const p = catalog().find((x) => x.id === r.providerId);
    if (!p || !Array.isArray(p.models)) return false;
    return p.models.some((m) => (typeof m === 'string' ? m : m && m.id) === r.model);
  };
  for (const [k, label] of [['llm_model_chat', '对话/成交模型'], ['llm_model_translate', '翻译模型']]) {
    if (body[k] === undefined) continue;
    const spec = String(body[k] || '').trim();
    if (!spec || !canUseModel(spec)) {
      db.setSetting('llm_keys', oldKeysRaw || '{}');
      db.setSetting('llm_custom', oldCustomRaw || '{}');
      return c.json({ error: `${label}未配置可用 API Key 或模型不存在：${spec || '(空)'}，设置未保存` }, 400);
    }
  }
  // 兜底备用模型：允许留空（=不启用备用），填写了则必须是当前可用模型
  for (const [k, label] of [['llm_model_chat_fallback', '对话兜底备用模型'], ['llm_model_translate_fallback', '翻译兜底备用模型']]) {
    if (body[k] === undefined) continue;
    const spec = String(body[k] || '').trim();
    if (spec && !canUseModel(spec)) {
      db.setSetting('llm_keys', oldKeysRaw || '{}');
      db.setSetting('llm_custom', oldCustomRaw || '{}');
      return c.json({ error: `${label}不可用或模型不存在：${spec}，设置未保存` }, 400);
    }
  }
  if (body.wechat_id !== undefined) {
    const wx = String(body.wechat_id || '').trim();
    if (wx.length > 64 || /\s/.test(wx)) {
      db.setSetting('llm_keys', oldKeysRaw || '{}');
      db.setSetting('llm_custom', oldCustomRaw || '{}');
      return c.json({ error: '微信号格式不正确（不能包含空格，最长 64 个字符）' }, 400);
    }
  }
  const allow = ['ai_global', 'moq', 'moq_style', 'moq_order', 'a_min_score', 'company', 'extra_prompt', 'kb_notes', 'sample_policy', 'ai_followup_enabled', 'ai_followup_after_min', 'ai_max_followups', 'llm_model_chat', 'llm_model_translate', 'llm_model_chat_fallback', 'llm_model_translate_fallback', 'llm_thinking', 'wechat_id', 'agent_name', 'agent_name_en'];
  const prevAiGlobal = String(db.getSetting('ai_global') ?? '0') === '1';
  const prevFollowEnabled = String(db.getSetting('ai_followup_enabled') ?? '0') === '1';
  for (const k of allow) {
    if (body[k] === undefined) continue;
    let v = typeof body[k] === 'object' ? JSON.stringify(body[k]) : String(body[k]);
    if (k === 'ai_global' || k === 'ai_followup_enabled' || k === 'llm_thinking') {
      v = (v === '1' || v === 'true') ? '1' : '0';
    }
    if (k === 'wechat_id') v = String(body[k] || '').trim();
    if (k === 'agent_name' || k === 'agent_name_en') v = String(body[k] || '').trim().slice(0, 30);
    if (k === 'sample_policy') v = String(body[k] || '').trim().slice(0, 500);
    if (k === 'extra_prompt') v = String(body[k] ?? '').trim().slice(0, 8000);
    if (k === 'kb_notes') v = String(body[k] ?? '').trim().slice(0, 30000);
    if (k === 'company') {
      let co = body[k];
      if (typeof co === 'string') { try { co = JSON.parse(co); } catch { co = {}; } }
      if (!co || typeof co !== 'object' || Array.isArray(co)) co = {};
      const safe = {};
      for (const f of ['name', 'website', 'address', 'intro', 'moqNote', 'payment', 'shipping', 'email', 'phone']) {
        if (co[f] === undefined) continue;
        const cap = f === 'intro' ? 1500 : (f === 'shipping' || f === 'moqNote' ? 800 : 300);
        safe[f] = String(co[f] ?? '').trim().slice(0, cap);
      }
      v = JSON.stringify(safe);
    }
    if (k === 'llm_model_chat_fallback' || k === 'llm_model_translate_fallback') v = String(body[k] || '').trim();
    if (k === 'moq' || k === 'moq_style' || k === 'moq_order') {
      const fallback = k === 'moq_order' ? 300 : 30;
      const n = Math.max(1, Math.min(100000, Math.round(Number(body[k]) || fallback)));
      v = String(n);
    }
    if (k === 'a_min_score') {
      const n = Number(body[k]);
      const cur = Number(db.getSetting('a_min_score'));
      const use = Number.isFinite(n) ? n : (Number.isFinite(cur) ? cur : 5.5);
      v = String(Math.max(-10, Math.min(20, Math.round(use * 10) / 10)));
    }
    if (k === 'ai_followup_after_min') {
      const n = Number(body[k]);
      v = String(Number.isFinite(n) ? Math.max(FOLLOWUP_LIMITS.MIN_IDLE_MIN, Math.min(FOLLOWUP_LIMITS.MAX_IDLE_MIN, Math.round(n))) : FOLLOWUP_LIMITS.DEFAULT_IDLE_MIN);
    }
    if (k === 'ai_max_followups') {
      const n = Number(body[k]);
      v = String(Number.isFinite(n) ? Math.max(1, Math.min(10, Math.round(n))) : 3);
    }
    db.setSetting(k, v);
  }
  // 总开关语义：总开关只要发生切换，所有已有对话一律回到「关」；
  // 之后新产生的对话才按当前总开关初始化（总开→新对话默认开；总关→新对话默认关），绝不批量重开老对话。
  const nextAiGlobal = String(db.getSetting('ai_global') ?? '0') === '1';
  const nextFollowEnabled = String(db.getSetting('ai_followup_enabled') ?? '0') === '1';
  let masterResetCount = 0;
  let masterChanged = false;
  if (body.ai_global !== undefined && prevAiGlobal !== nextAiGlobal) {
    masterResetCount = db.resetAllContactsAiMasterOff();
    cancelAllScheduledAi();
    masterChanged = true;
  }
  if (body.ai_followup_enabled !== undefined && prevFollowEnabled !== nextFollowEnabled) {
    masterResetCount += db.resetAllContactsFollowupMasterOff();
    masterChanged = true;
  }
  if (masterChanged && masterResetCount > 0) {
    const fresh = publicSettings();
    ssePublish('settings', { ai_global: fresh.ai_global, ai_followup_enabled: fresh.ai_followup_enabled, masterResetCount });
  } else if (body.ai_global !== undefined || body.ai_followup_enabled !== undefined) {
    const fresh = publicSettings();
    ssePublish('settings', { ai_global: fresh.ai_global, ai_followup_enabled: fresh.ai_followup_enabled, masterResetCount: 0 });
  }
  // 兼容新旧字段：moq 始终同步 moq_style（每款起订量）
  if (body.moq_style !== undefined) db.setSetting('moq', db.getSetting('moq_style'));
  else if (body.moq !== undefined) db.setSetting('moq_style', db.getSetting('moq'));
  else if (body.moq_order !== undefined) db.setSetting('moq', db.getSetting('moq_style'));
  // 知识库「补充资料与提示词」也属于知识库内容：每次网页保存后异步排队直接备份到 GitHub kb-backup（不阻塞保存）
  const kbNotesChanged = body.kb_notes !== undefined || body.extra_prompt !== undefined;
  if (kbNotesChanged) scheduleKbBackup('kb-notes');
  const kbBackup = kbNotesChanged ? getKbBackupStatus() : null;
  return c.json({ ok: true, settings: publicSettings(), masterResetCount, ...(kbBackup ? { kbBackupQueued: !!kbBackup.enabled, kbBackup, giteeBackupQueued: !!kbBackup.enabled, giteeBackup: kbBackup } : {}) });
});

// ---------- 模型服务：目录 / 测试 ----------
app.get('/api/llm/catalog', (c) => {
  const s = db.allSettings();
  return c.json({
    providers: catalog(),
    chat: settingSpec('chat'),
    translate: settingSpec('translate'),
    chat_fallback: fallbackSpec('chat')?.spec || '',
    translate_fallback: fallbackSpec('translate')?.spec || '',
    thinking: String(s.llm_thinking || '0') === '1',
  });
});

app.post('/api/llm/test', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const ep = resolveSpec(body.spec);
  if (!ep) return c.json({ error: '该模型未配置 API Key，或模型 ID 不合法' }, 400);
  const t0 = Date.now();
  try {
    const reply = await chatDirect(ep, [
      { role: 'system', content: '你是一个连通性测试助手。' },
      { role: 'user', content: '请只回复：OK' },
    ], { temperature: 0, maxTokens: 800, thinking: false });
    return c.json({ ok: true, ms: Date.now() - t0, provider: ep.providerName, model: ep.model, reply: String(reply).slice(0, 60) });
  } catch (e) {
    return c.json({ error: String(e.message || e).slice(0, 200), ms: Date.now() - t0, provider: ep.providerName, model: ep.model });
  }
});

// 自动获取任意供应商的模型列表（GET {base}/models，Bearer Key）；成功后缓存，设置页模型展示与下拉框立即使用新列表
app.post('/api/llm/models', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const pid = String(body.providerId || '').trim();
  const p = getProvider(pid);
  if (!p) return c.json({ error: '未知的模型供应商' }, 400);
  let base = pid === 'custom' ? String(body.baseUrl ?? getCustom().baseUrl ?? '').trim() : providerBase(p);
  if (!/^https?:\/\//i.test(base)) return c.json({ error: '请先填写接口地址（以 http:// 或 https:// 开头）' }, 400);
  base = base.replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
  const key = String(body.key || '').trim() || providerKey(p);
  if (!key) return c.json({ error: '请先填写并保存 API Key' }, 400);
  const candidates = /\/v\d+$/i.test(base)
    ? [`${base}/models`, `${base.replace(/\/v\d+$/i, '')}/models`]
    : [`${base}/v1/models`, `${base}/models`];
  const attempts = [];
  for (const url of candidates) {
    let resp;
    try {
      resp = await fetch(url, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      });
    } catch (e) {
      attempts.push(`${url}(${e.name === 'TimeoutError' ? '超时' : '网络错误'})`);
      continue;
    }
    const text = await resp.text().catch(() => '');
    if (!resp.ok) { attempts.push(`${url}(HTTP ${resp.status})`); continue; }
    let j = null;
    try { j = JSON.parse(text); } catch {}
    if (!j) { attempts.push(`${url}(返回非 JSON，可能不是 OpenAI 兼容接口)`); continue; }
    const arr = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : Array.isArray(j) ? j : [];
    const ids = [...new Set(arr.map((x) => (typeof x === 'string' ? x : x?.id || x?.name || '')).map((s) => String(s).trim()).filter(Boolean))];
    if (!ids.length) { attempts.push(`${url}(返回 ${resp.status} 但没有模型列表)`); continue; }
    const sliced = ids.slice(0, 300);
    if (pid !== 'custom') setProviderModels(pid, sliced, 'auto');
    return c.json({
      ok: true, providerId: pid, ids: sliced,
      models: sliced.map((id) => ({ id, label: modelLabel(pid, id) })),
      count: sliced.length, endpoint: url, baseUrl: url.replace(/\/models\/?$/i, ''), fetchedAt: Date.now(),
    });
  }
  return c.json({ error: `未获取到模型列表，请检查接口地址或 Key（${attempts.join('；')}）` }, 400);
});

// 自动获取自定义 OpenAI 兼容接口的模型列表（GET {base}/v1/models 或 {base}/models，Bearer Key）
app.post('/api/llm/custom/models', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  let base = String(body.baseUrl ?? getCustom().baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return c.json({ error: '请先填写接口地址（以 http:// 或 https:// 开头）' }, 400);
  base = base.replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
  const key = String(body.key || '').trim() || providerKey(getProvider('custom'));
  if (!key) return c.json({ error: '请先填写 API Key（或先保存 Key）' }, 400);
  const candidates = /\/v\d+$/i.test(base)
    ? [`${base}/models`, `${base.replace(/\/v\d+$/i, '')}/models`]
    : [`${base}/v1/models`, `${base}/models`];
  const attempts = [];
  for (const url of candidates) {
    let resp;
    try {
      resp = await fetch(url, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      });
    } catch (e) {
      attempts.push(`${url}(${e.name === 'TimeoutError' ? '超时' : '网络错误'})`);
      continue;
    }
    const text = await resp.text().catch(() => '');
    if (!resp.ok) { attempts.push(`${url}(HTTP ${resp.status})`); continue; }
    let j = null;
    try { j = JSON.parse(text); } catch {}
    if (!j) { attempts.push(`${url}(返回非 JSON，可能不是 OpenAI 兼容接口)`); continue; }
    const arr = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : Array.isArray(j) ? j : [];
    const ids = [...new Set(arr.map((x) => (typeof x === 'string' ? x : x?.id || x?.name || '')).map((s) => String(s).trim()).filter(Boolean))];
    if (!ids.length) { attempts.push(`${url}(返回 ${resp.status} 但没有模型列表)`); continue; }
    const normBase = url.replace(/\/models\/?$/i, '');
    return c.json({ ok: true, models: ids.slice(0, 500), count: Math.min(ids.length, 500), endpoint: url, baseUrl: normBase });
  }
  return c.json({ error: `未获取到模型列表，请检查接口地址或 Key（${attempts.join('；')}）` }, 400);
});

// ---------- 外贸工作台：汇率 + 单证（报价单 / 形式发票 PI） ----------
app.get('/api/fx', async (c) => {
  const fx = await getFx(c.req.query('force') === '1');
  return c.json(fx);
});

registerTrade(app, db);
app.get('/api/sales-board',c=>{c.header('Cache-Control','private, no-store');return c.json(db.salesBoard(c.req.query()))});
app.get('/api/funnel',c=>{c.header('Cache-Control','private, no-store');return c.json(db.funnelStats(scopeOf(c)))});
app.get('/api/sales-board/check',c=>{
  c.header('Cache-Control','private, no-store');
  return c.json({eligible:db.canDraftQuote(c.req.query('jid'))});
});
app.get('/api/docs', (c) => {
  try {
    const data = db.listDocsPage(c.req.query());
    const me = curUser(c);
    if (me && me.role !== 'owner' && Array.isArray(data.items)) {
      data.items = data.items.filter((d) => docInScope(c, d));
      if (typeof data.total === 'number') data.total = data.items.length;
    }
    return c.json(data);
  } catch (e) { return c.json({ error: e.message }, 400); }
});

app.get('/api/docs/:id', (c) => {
  const doc = db.getDoc(c.req.param('id'));
  if (!doc || !docInScope(c, doc)) return c.json({ error: '单证不存在' }, 404);
  return c.json({ doc });
});

app.post('/api/docs', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: '单证数据格式不正确' }, 400);
  if (body.customer_jid) {
    const g1 = guardContact(c, String(body.customer_jid)); if (g1) return g1;
  }
  try {
    // 新版报价单：人民币录入 → 按汇率折算报价币种；客户端没带汇率/汇率无效时由服务端补实时汇率
    if (body && body.base_currency === 'CNY') {
      const cur = String(body.currency || 'USD').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5) || 'USD';
      body.currency = cur;
      let rate = Number(body.fx_rate) || 0;
      if (cur === 'CNY') {
        body.fx_rate = 1;
        body.fx_source = 'CNY';
        body.fx_ts = Date.now();
      } else if (!(rate > 0) || !Number.isFinite(rate)) {
        try {
          const fx = await getFx(false);
          const rc = Number(fx?.rates?.[cur] || 0);
          const rn = Number(fx?.rates?.CNY || 0);
          if (rc > 0 && rn > 0) {
            body.fx_rate = rn / rc;
            body.fx_source = fx.source || '';
            body.fx_ts = fx.ts || Date.now();
          }
        } catch {}
      }
      if (cur !== 'CNY' && !(Number(body.fx_rate) > 0 && Number.isFinite(Number(body.fx_rate)))) {
        return c.json({ error: '汇率无效，无法把人民币单价折算为报价币种，请刷新汇率或手动填写后再保存' }, 400);
      }
    }
    const doc = db.saveDoc(body || {});
    return c.json({ ok: true, doc });
  } catch (e) {
    return c.json({ error: `保存失败：${e.message}` }, 400);
  }
});

// 一键复制用：返回排版好的全英文文字版报价单（WhatsApp/微信/邮件可直接粘贴）
app.get('/api/docs/:id/text', async (c) => {
  const doc = db.getDoc(c.req.param('id'));
  if (!doc || !docInScope(c, doc)) return c.json({ error: '单证不存在' }, 404);
  c.header('Cache-Control', 'no-store');
  const en = await englishDocContext(doc);
  return c.json({ text: buildQuoteText(en.doc, en.company) });
});

app.post('/api/docs/:id/status', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const oldDoc = db.getDoc(c.req.param('id'));
  if (!oldDoc || !docInScope(c, oldDoc)) return c.json({ error: '单证不存在' }, 404);
  let doc;
  try { doc = db.setDocStatus(c.req.param('id'), body.status); }
  catch { return c.json({error:'此单据已产生后续业务，请保留原始状态'},409); }
  if (!doc) return c.json({ error: '状态或单证不合法' }, 400);
  return c.json({ ok: true, doc });
});

app.delete('/api/docs/:id', (c) => {
  const oldDoc = db.getDoc(c.req.param('id'));
  if (!oldDoc || !docInScope(c, oldDoc)) return c.json({ error: '单证不存在' }, 404);
  try { return db.deleteDoc(c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: '单证不存在' }, 404); } catch { return c.json({error:'此单据已被引用，不能删除'},409); }
});

app.get('/api/docs/:id/print', async (c) => {
  const doc = db.getDoc(c.req.param('id'));
  if (!doc || !docInScope(c, doc)) return c.text('Doc not found', 404);
  c.header('Cache-Control', 'no-store');
  const en = await englishDocContext(doc);
  return c.html(renderDocHtml(en.doc, en.company));
});

// ---------- 客户头像（需登录；按需从 WhatsApp 取预览头像并本地缓存） ----------
const AV_MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
// 没有头像/未连接时返回 1x1 透明 GIF（200），前端直接露出渐变色首字母头像，避免满屏 404 报错
const BLANK_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
app.get('/api/avatar/:jid', async (c) => {
  const jid = c.req.param('jid');
  if (!/^[A-Za-z0-9@._:-]{5,80}$/.test(jid)) return c.json({ error: 'bad jid' }, 400);
  let fp = null;
  try { fp = await getAvatar(jid); } catch {}
  if (!fp || !fp.startsWith(config.avatarsDir + path.sep)) {
    return new Response(BLANK_GIF, { status: 200, headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'private, max-age=180' } });
  }
  const ext = fp.split('.').pop().toLowerCase();
  let buf = null;
  try { buf = await fs.promises.readFile(fp); } catch {}
  if (!buf || !buf.length) return new Response(BLANK_GIF, { status: 200, headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'private, max-age=180' } });
  return new Response(buf, { headers: { 'Content-Type': AV_MIME[ext] || 'image/jpeg', 'Cache-Control': 'private, max-age=86400' } });
});

// ---------- 媒体文件（需登录） ----------
const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', heic: 'image/heic', heif: 'image/heif', svg: 'image/svg+xml',
  pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', '3gp': 'video/3gpp', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
  ogg: 'audio/ogg', oga: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', aac: 'audio/aac', amr: 'audio/amr', opus: 'audio/opus',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', json: 'application/json', xml: 'application/xml', html: 'text/html; charset=utf-8',
  zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed', gz: 'application/gzip', tar: 'application/x-tar',
};
app.get('/api/media/:name', async (c) => {
  const name = c.req.param('name');
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..') || name.startsWith('.')) return c.json({ error: 'bad name' }, 400);
  const fp = path.join(config.mediaDir, name);
  if (!fp.startsWith(config.mediaDir + path.sep)) return c.json({ error: 'not found' }, 404);
  let st = null;
  try { st = await fs.promises.stat(fp); } catch { return c.json({ error: 'not found' }, 404); }
  if (!st.isFile()) return c.json({ error: 'not found' }, 404);
  const ext = name.split('.').pop().toLowerCase();
  const size = st.size;
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'private, max-age=86400',
    'Accept-Ranges': 'bytes',
  };
  const range = String(c.req.header('range') || '').trim();
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(range);
    let start = NaN, end = NaN;
    if (m) {
      if (m[1] === '' && m[2] !== '') {
        const suffix = Number(m[2]);
        if (Number.isFinite(suffix) && suffix > 0) { start = Math.max(0, size - suffix); end = size - 1; }
      } else if (m[1] !== '') {
        start = Number(m[1]);
        end = m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]));
      }
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end >= size || start > end || size === 0) {
      return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
    }
    const stream = fs.createReadStream(fp, { start, end });
    stream.on('error', () => {});
    return new Response(Readable.toWeb(stream), {
      status: 206,
      headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) },
    });
  }
  if (size === 0) return new Response(null, { status: 200, headers: { ...headers, 'Content-Length': '0' } });
  const stream = fs.createReadStream(fp);
  stream.on('error', () => {});
  return new Response(Readable.toWeb(stream), { status: 200, headers: { ...headers, 'Content-Length': String(size) } });
});

// ---------- 静态页面 ----------
// 页面/脚本/样式不做强缓存，保证更新后刷新即生效
app.use('/*', async (c, next) => {
  await next();
  const p = c.req.path;
  const ok = c.res && (c.res.status === 200 || c.res.status === 304);
  if (!ok) return;
  try {
    if (p === '/' || p === '/index.html' || p.endsWith('.html')) {
      c.res.headers.set('Cache-Control', 'no-cache');
    } else if ((p.endsWith('.js') || p.endsWith('.css')) && c.req.query('v')) {
      c.res.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (p.endsWith('.js') || p.endsWith('.css')) {
      c.res.headers.set('Cache-Control', 'no-cache');
    }
  } catch {}
});
app.use('/*', serveStatic({ root: './public' }));
app.get('/', serveStatic({ path: './public/index.html' }));

const localQa = process.env.WSAI_UI_FIXTURE==='1' && config.host==='127.0.0.1' && path.basename(path.dirname(config.dbFile)).startsWith('wsai-ui-');
if (process.env.WSAI_UI_FIXTURE==='1' && !localQa) throw Error('仅允许使用隔离的本机验收数据库');
if(!localQa){
try { const n = db.migrateDocCountries(); if (n > 0) console.log(`[db] 已把 ${n} 张历史单证的中文国家名改为英文`); } catch {}
try { db.ensureOwnerUser(config.adminPassword); } catch (e) { console.warn('[auth] 初始化老板账号失败:', e.message); }
startAllWa();
try { sanitizeStoredKeys(); } catch (e) { console.warn('[models] 自愈清理失败:', e.message); }
try { const n = fixFakeLidContacts(); if (n) console.log(new Date().toISOString(), `[lid] 清理 ${n} 条被误当成手机号的匿名号记录`); } catch {}
try { migrateLidContacts(); } catch (e) { console.warn('[lid] 启动迁移失败:', e.message); }
try { const n = db.backfillGeo(); if (n) console.log(new Date().toISOString(), `[geo] 为 ${n} 个老联系人补齐国家/时区`); } catch {}
try { const n = db.ensureContactCodes(); if (n) console.log(new Date().toISOString(), `[code] 为 ${n} 个老客户补发客户编号`); } catch (e) { console.warn('[code] 生成编号失败:', e.message); }
try { const n = db.repairLastTs(); if (n) console.log(new Date().toISOString(), `[last_ts] 修正 ${n} 个客户的最近联系时间（按最后一条消息计算）`); } catch (e) { console.warn('[last_ts] 修正失败:', e.message); }
try {
  if (db.getSetting('migration_wa_confirmed_v2') !== '1') {
    const n = db.resetWaSavedFlags();
    db.setSetting('migration_wa_confirmed_v2', '1');
    if (n) console.log(new Date().toISOString(), `[contacts] 已清理 ${n} 个旧的误标通讯录/好友状态，等待手机应用状态同步重新确认`);
  }
} catch (e) { console.warn('[contacts] 清理通讯录误标失败:', e.message); }

// ---------- 定期维护（不阻塞启动，定时器 unref 不阻止进程退出） ----------
function maintenance() {
  try {
    const n = db.pruneOldMessages();
    db.optimizeDb();
    const m = cleanupMedia();
    const av = cleanupAvatars();
    if (n || m || av) console.log(new Date().toISOString(), `[maint] 过期消息 ${n} 条（长期保留默认关闭），媒体缓存回收 ${m} 个，旧头像 ${av} 个`);
  } catch (e) { console.warn('[maint]', e.message); }
}
setTimeout(maintenance, 60 * 1000).unref();
setInterval(maintenance, 12 * 3600 * 1000).unref();

// ---------- AI 全自动跟进调度（每 60 秒轻量检查一次；每轮最多处理 5 个客户，低资源占用） ----------
let fuBusy = false;
async function aiFollowupTick() {
  if (fuBusy) return;
  fuBusy = true;
  try {
    const r = await runAiFollowups(sendPaced);
    if (r && r.done) console.log(new Date().toISOString(), `[ai-fu] 本轮自动跟进 ${r.done} 个客户`);
  } catch (e) { console.warn('[ai-fu]', e.message); }
  finally { fuBusy = false; }
}
setTimeout(() => { aiFollowupTick(); }, 90 * 1000).unref();
setInterval(() => { aiFollowupTick(); }, 60 * 1000).unref();

}
serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`[wsai] 服务已启动 http://${config.host}:${info.port}`);
});

function shutdown() { console.log('[wsai] 退出'); try { db.optimizeDb(); } catch {} process.exit(0); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
