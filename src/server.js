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
import { config } from './config.js';
import * as db from './db.js';
import { getWaState, getQr, startWa, requestPairing, resetAuth, fetchWaAbout, checkWaNumber, syncContactsNow } from './wa.js';
import { humanSend, humanSendMedia, reactToMessage, forwardMessage, resumeAi, sendPaced, translateMessageById, cleanupMedia, migrateLidContacts, refreshContactName, requestChatHistoryForMedia, saveContactToWa, resolveQuickName, requestWaContactRefresh } from './pipeline.js';
import { runAiFollowups, suggestReplies, STAGE_LABELS } from './screen.js';
import { primeTranslateCache, chatDirect, translateToLang } from './llm.js';
import { loadKb, salesPlaybookStats } from './kb.js';
import { getKbManageData, mutateKb, exportKbDownload } from './kbmanage.js';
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
  return s;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
process.chdir(ROOT);

const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;
const tokens = new Map(); // token -> 过期时间戳（服务端也做 30 天过期，防 token 永久有效）
const loginFails = new Map(); // ip -> { n, until } 登录失败限速
const app = new Hono();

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
  const limit = c.req.path === '/api/send-media' ? 26 * 1024 * 1024 : 1024 * 1024;
  if (cl > limit) return c.json({ error: '请求内容过大' }, 413);
  return next();
});

app.get('/health', (c) => c.json({ ok: true, ts: Date.now() }));

// ---------- 登录 ----------
app.post('/api/login', async (c) => {
  const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'local';
  const now = Date.now();
  const fail = loginFails.get(ip);
  if (fail && fail.until > now) return c.json({ error: `密码错误次数过多，请 ${Math.ceil((fail.until - now) / 60000)} 分钟后再试` }, 429);
  let body = {};
  try { body = await c.req.json(); } catch {}
  const pw = String(body.password || '');
  const a = Buffer.from(pw), b = Buffer.from(config.adminPassword);
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!ok) {
    const n = (fail && fail.until <= now ? 0 : fail?.n || 0) + 1;
    loginFails.set(ip, { n, until: n >= 8 ? now + 10 * 60 * 1000 : 0 });
    if (loginFails.size > 2000) loginFails.clear();
    return c.json({ error: '密码错误' }, 401);
  }
  loginFails.delete(ip);
  const token = crypto.randomBytes(24).toString('hex');
  tokens.set(token, now + TOKEN_TTL_MS);
  if (tokens.size > 500) { for (const [t, exp] of tokens) if (exp <= now) tokens.delete(t); }
  setCookie(c, 'wsai_token', token, {
    httpOnly: true, sameSite: 'Lax', path: '/', maxAge: Math.floor(TOKEN_TTL_MS / 1000),
    secure: String(c.req.header('x-forwarded-proto') || '').split(',')[0].trim() === 'https',
  });
  return c.json({ ok: true });
});

app.post('/api/logout', (c) => {
  const t = getCookie(c, 'wsai_token');
  if (t) tokens.delete(t);
  deleteCookie(c, 'wsai_token', {
    path: '/', httpOnly: true, sameSite: 'Lax',
    secure: String(c.req.header('x-forwarded-proto') || '').split(',')[0].trim() === 'https',
  });
  return c.json({ ok: true });
});

// 鉴权中间件（/api/* 除 /api/login 外）
app.use('/api/*', async (c, next) => {
  if (c.req.path === '/api/login') return next();
  const t = getCookie(c, 'wsai_token');
  const exp = t ? tokens.get(t) : 0;
  if (!t || !exp || exp <= Date.now()) { if (t) tokens.delete(t); return c.json({ error: '未登录' }, 401); }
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
      const client = (payload) => send(payload);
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
app.get('/api/bootstrap', (c) => {
  const settings = db.allSettings();
  return c.json({
    wa: getWaState(),
    contacts: db.listContacts({}),
    stats: db.contactStats(),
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

// ---------- WhatsApp 连接 ----------
let qrCache = { raw: '', url: '' };
app.get('/api/wa/status', async (c) => {
  const wa = getWaState();
  let qrDataUrl = '';
  const raw = wa.state === 'qr' ? getQr() : '';
  if (raw) {
    if (qrCache.raw !== raw) {
      try { qrCache = { raw, url: await QRCode.toDataURL(raw, { width: 280, margin: 1, errorCorrectionLevel: 'M' }) }; } catch {}
    }
    qrDataUrl = qrCache.url;
  }
  return c.json({ wa: { ...wa, qrDataUrl } });
});

app.post('/api/wa/pair', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  try {
    const code = await requestPairing(body.phone);
    return c.json({ ok: true, code, wa: getWaState() });
  } catch (e) {
    return c.json({ error: e.message }, 400);
  }
});

app.post('/api/wa/reset', async (c) => {
  await resetAuth();
  return c.json({ ok: true, wa: getWaState() });
});

app.get('/api/wa/check-number', async (c) => {
  const r = await checkWaNumber(c.req.query('phone') || '');
  return c.json(r);
});

// ---------- 桌面提醒轮询：返回 since 之后新到的客户来信 + 到点的跟进提醒 ----------
app.get('/api/notify', (c) => {
  const since = Number(c.req.query('since') || 0);
  const now = Date.now();
  const items = since > 0 ? db.getIncomingSince(since, 20) : [];
  const followups = since > 0 ? db.getDueFollowups(since, now, 10) : [];
  const handoffs = since > 0 ? db.getHandoffsSince(since, 10) : [];
  return c.json({ now, items, followups, handoffs });
});

// ---------- 联系人 ----------
const sha1 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 20);

app.get('/api/contacts', (c) => {
  const filter = c.req.query('filter') || 'all';
  const q = c.req.query('q') || '';
  const rawLimit = Number(c.req.query('limit'));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(2000, Math.max(1, Math.floor(rawLimit))) : 500;
  const etag = `"${sha1(`${filter}|${q}|${limit}|${db.contactsVersion()}`)}"`;
  if (normEtag(c.req.header('if-none-match')) === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'private, no-cache' } });
  }
  const payload = { contacts: db.listContacts({ filter, q, limit }), stats: db.contactStats(), etag };
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ETag: etag, 'Cache-Control': 'private, no-cache' },
  });
});

// ---------- 客户 CSV 导出（Excel 可直接打开，带 BOM） ----------
app.get('/api/contacts/export', (c) => {
  const rows = db.exportContacts();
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
  const contact = db.getContact(jid);
  if (!contact) return c.json({ error: '联系人不存在' }, 404);
  if (contact.unread) { db.clearUnread(jid); contact.unread = 0; }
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

// 按需向手机拉取该会话最近历史，用于回填历史图片/文件的缺失媒体（每会话 5 分钟最多一次，结果通过历史同步事件异步写回）
app.post('/api/contacts/:jid/media-sync', async (c) => {
  const jid = c.req.param('jid');
  if (!db.getContact(jid)) return c.json({ error: '联系人不存在' }, 404);
  const r = await requestChatHistoryForMedia(jid);
  return c.json(r, r.ok ? 200 : 400);
});

// 单条消息「立即翻译」（历史/任意气泡按钮触发，译文落库后不再重复调模型）
app.post('/api/messages/:id/translate', async (c) => {
  const id = c.req.param('id');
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
  if (!db.getContact(jid)) return c.json({ error: '联系人不存在' }, 404);
  const about = await fetchWaAbout(jid);
  return c.json({ about });
});

// 「添加联系人」：添加到 WhatsApp 联系人（与 WhatsApp 网页版行为一致，立即生效；可选同步到手机系统通讯录），同时保存本地客户库（昵称/备注/标签）
app.post('/api/contacts/:jid/add', async (c) => {
  const jid = c.req.param('jid');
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

// 追加一条跟进/沟通记录（人工跟踪）
app.post('/api/contacts/:jid/event', async (c) => {
  const jid = c.req.param('jid');
  if (!db.getContact(jid)) return c.json({ error: '联系人不存在' }, 404);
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
  const jid=c.req.param('jid'),body=await c.req.json().catch(()=>null);
  if(!db.getContact(jid))return c.json({error:'客户不存在'},404);
  if(db.acknowledgeAlert(jid,body?.taskId,body?.clicks))pushContact(jid);
  return c.json({contact:db.getContact(jid)});
});
app.post('/api/contacts/:jid/status', async (c) => {
  const jid = c.req.param('jid');
  const curContact = db.getContact(jid);
  if (!curContact) return c.json({ error: '联系人不存在' }, 404);
  let body = {};
  try { body = await c.req.json(); } catch {}
  const status = ['ai', 'human', 'closed'].includes(body.status) ? body.status : null;
  if (!status) return c.json({ error: 'status 不合法' }, 400);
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
  const cur = db.getContact(jid);
  if (!cur) return c.json({ error: '联系人不存在' }, 404);
  let body = {};
  try { body = await c.req.json(); } catch {}
  if (body.enabled === undefined) return c.json({ error: '缺少 enabled' }, 400);
  const enabled = body.enabled === true || body.enabled === 1 || body.enabled === '1';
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
  try {
    const res = await humanSend(body.jid, body.text, { replyTo: body.replyTo || '', direct: body.direct === true || body.direct === '1' });
    return c.json({ ok: true, ...res });
  } catch (e) {
    return c.json({ error: e.message }, 400);
  }
});

// ---------- 人工发送媒体（图片/视频/音频/文档） ----------
app.post('/api/send-media', async (c) => {
  try {
    const fd = await c.req.formData();
    const f = fd.get('file');
    if (!f || typeof f === 'string') return c.json({ error: '缺少文件' }, 400);
    if (f.size > 25 * 1024 * 1024) return c.json({ error: '文件过大（最多 25MB）' }, 413);
    const buf = Buffer.from(await f.arrayBuffer());
    const mime = String(f.type || '');
    let kind = String(fd.get('kind') || '').trim();
    if (!['image', 'video', 'audio', 'document'].includes(kind)) {
      kind = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'document';
    }
    const res = await humanSendMedia(String(fd.get('jid') || ''), {
      buffer: buf, mimetype: mime, fileName: f.name || '', kind,
      caption: String(fd.get('caption') || ''), replyTo: String(fd.get('replyTo') || ''),
      direct: String(fd.get('direct') || '') === '1' || String(fd.get('direct') || '') === 'true',
    });
    return c.json({ ok: true, ...res });
  } catch (e) {
    return c.json({ error: e.message || '发送失败' }, 400);
  }
});

// ---------- 消息操作：表情回应 / 星标 / 置顶 / 本地删除 / 转发 / AI 聊天建议 ----------
app.post('/api/messages/:id/react', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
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
  const val = body.pinned === undefined ? (m.pinned ? 0 : 1) : (body.pinned ? 1 : 0);
  db.updateMessage(m.id, { pinned: val });
  ssePublish('refresh', { jid: m.jid, kind: 'pin' });
  return c.json({ ok: true, id: m.id, pinned: val });
});
app.delete('/api/messages/:id', (c) => {
  const m = db.getMessage(c.req.param('id'));
  if (!m) return c.json({ error: '消息不存在' }, 404);
  db.updateMessage(m.id, { deleted: 1, pinned: 0, starred: 0 });
  ssePublish('refresh', { jid: m.jid, kind: 'delete' });
  return c.json({ ok: true, id: m.id });
});
app.post('/api/messages/:id/forward', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  try {
    const r = await forwardMessage(c.req.param('id'), body.targetJid || '');
    return c.json({ ok: true, ...r });
  } catch (e) { return c.json({ error: e.message }, 400); }
});
app.post('/api/contacts/:jid/refresh-name', async (c) => {
  const jid = c.req.param('jid');
  try {
    const r = await refreshContactName(jid);
    return c.json(r, r.ok ? 200 : 400);
  } catch (e) { return c.json({ ok: false, error: e.message || '补全昵称失败' }, 500); }
});

app.post('/api/contacts/:jid/suggest', async (c) => {
  const jid = c.req.param('jid');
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
  // 兼容新旧字段：moq 始终同步 moq_style（每款起订量）
  if (body.moq_style !== undefined) db.setSetting('moq', db.getSetting('moq_style'));
  else if (body.moq !== undefined) db.setSetting('moq_style', db.getSetting('moq'));
  else if (body.moq_order !== undefined) db.setSetting('moq', db.getSetting('moq_style'));
  // 知识库「补充资料与提示词」也属于知识库内容：每次网页保存后异步排队直接备份到 GitHub kb-backup（不阻塞保存）
  const kbNotesChanged = body.kb_notes !== undefined || body.extra_prompt !== undefined;
  if (kbNotesChanged) scheduleKbBackup('kb-notes');
  const kbBackup = kbNotesChanged ? getKbBackupStatus() : null;
  return c.json({ ok: true, settings: publicSettings(), ...(kbBackup ? { kbBackupQueued: !!kbBackup.enabled, kbBackup, giteeBackupQueued: !!kbBackup.enabled, giteeBackup: kbBackup } : {}) });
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
app.get('/api/funnel',c=>{c.header('Cache-Control','private, no-store');return c.json(db.funnelStats())});
app.get('/api/sales-board/check',c=>{
  c.header('Cache-Control','private, no-store');
  return c.json({eligible:db.canDraftQuote(c.req.query('jid'))});
});
app.get('/api/docs', (c) => {
  try{return c.json(db.listDocsPage(c.req.query()))}
  catch(e){return c.json({error:e.message},400)}
});

app.get('/api/docs/:id', (c) => {
  const doc = db.getDoc(c.req.param('id'));
  if (!doc) return c.json({ error: '单证不存在' }, 404);
  return c.json({ doc });
});

app.post('/api/docs', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: '单证数据格式不正确' }, 400);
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
  if (!doc) return c.json({ error: '单证不存在' }, 404);
  c.header('Cache-Control', 'no-store');
  const en = await englishDocContext(doc);
  return c.json({ text: buildQuoteText(en.doc, en.company) });
});

app.post('/api/docs/:id/status', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  let doc;
  try { doc = db.setDocStatus(c.req.param('id'), body.status); }
  catch { return c.json({error:'此单据已产生后续业务，请保留原始状态'},409); }
  if (!doc) return c.json({ error: '状态或单证不合法' }, 400);
  return c.json({ ok: true, doc });
});

app.delete('/api/docs/:id', (c) => {
  try { return db.deleteDoc(c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: '单证不存在' }, 404); } catch { return c.json({error:'此单据已被引用，不能删除'},409); }
});

app.get('/api/docs/:id/print', async (c) => {
  const doc = db.getDoc(c.req.param('id'));
  if (!doc) return c.text('Doc not found', 404);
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
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', '3gp': 'video/3gpp',
  ogg: 'audio/ogg', oga: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', aac: 'audio/aac',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv; charset=utf-8', txt: 'text/plain; charset=utf-8', zip: 'application/zip', rar: 'application/vnd.rar',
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
startWa();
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
    if (n || m || av) console.log(new Date().toISOString(), `[maint] 清理超期消息 ${n} 条，媒体文件 ${m} 个，旧头像 ${av} 个`);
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
