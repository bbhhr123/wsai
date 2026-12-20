// wsai Web 服务：网页后台 API + 静态页面
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import QRCode from 'qrcode';
import { config } from './config.js';
import * as db from './db.js';
import { getWaState, getQr, startWa, requestPairing, resetAuth } from './wa.js';
import { humanSend, translateContactPending, cleanupMedia } from './pipeline.js';
import { catalog, getKeys, resolveSpec, settingSpec } from './models.js';
import { chatDirect } from './llm.js';

// 去掉敏感字段后的设置（Key 永不下发前端）
function publicSettings() {
  const s = db.allSettings();
  delete s.llm_keys;
  return s;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
process.chdir(ROOT);

const tokens = new Set();
const app = new Hono();

app.get('/health', (c) => c.json({ ok: true, ts: Date.now() }));

// ---------- 登录 ----------
app.post('/api/login', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const pw = String(body.password || '');
  const a = Buffer.from(pw), b = Buffer.from(config.adminPassword);
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!ok) return c.json({ error: '密码错误' }, 401);
  const token = crypto.randomBytes(24).toString('hex');
  tokens.add(token);
  setCookie(c, 'wsai_token', token, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 60 * 60 * 24 * 30 });
  return c.json({ ok: true });
});

app.post('/api/logout', (c) => {
  const t = getCookie(c, 'wsai_token');
  if (t) tokens.delete(t);
  deleteCookie(c, 'wsai_token', { path: '/' });
  return c.json({ ok: true });
});

// 鉴权中间件（/api/* 除 /api/login 外）
app.use('/api/*', async (c, next) => {
  if (c.req.path === '/api/login') return next();
  const t = getCookie(c, 'wsai_token');
  if (!t || !tokens.has(t)) return c.json({ error: '未登录' }, 401);
  return next();
});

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
      a_min_score: settings.a_min_score,
      company: settings.company,
      extra_prompt: settings.extra_prompt,
      llm_model_chat: settings.llm_model_chat,
      llm_model_translate: settings.llm_model_translate,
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

// ---------- 桌面提醒轮询：返回 since 之后新到的客户来信 + 到点的跟进提醒 ----------
app.get('/api/notify', (c) => {
  const since = Number(c.req.query('since') || 0);
  const now = Date.now();
  const items = since > 0 ? db.getIncomingSince(since, 20) : [];
  const followups = since > 0 ? db.getDueFollowups(since, now, 10) : [];
  return c.json({ now, items, followups });
});

// ---------- 联系人 ----------
app.get('/api/contacts', (c) => {
  const filter = c.req.query('filter') || 'all';
  const q = c.req.query('q') || '';
  const limit = Number(c.req.query('limit') || 500);
  return c.json({ contacts: db.listContacts({ filter, q, limit }), stats: db.contactStats() });
});

app.get('/api/contacts/:jid', (c) => {
  const jid = c.req.param('jid');
  const contact = db.getContact(jid);
  if (!contact) return c.json({ error: '联系人不存在' }, 404);
  if (contact.unread) { db.clearUnread(jid); contact.unread = 0; }
  translateContactPending(jid); // 历史消息按需翻译：后台补齐中文译文（译文落库），前端轮询自动出现
  return c.json({ contact, messages: db.getMessages(jid, 300), events: db.listEvents(jid, 80) });
});

// 客户资料管理：昵称 / 备注 / 标签 / 跟进计划（只改人工字段，不碰 AI 槽位）
app.post('/api/contacts/:jid/profile', async (c) => {
  const jid = c.req.param('jid');
  const old = db.getContact(jid);
  if (!old) return c.json({ error: '联系人不存在' }, 404);
  let body = {};
  try { body = await c.req.json(); } catch {}
  const patch = {};
  const events = [];
  if (typeof body.name === 'string') {
    const name = body.name.trim().slice(0, 80);
    if (name && name !== old.name) { patch.name = name; events.push(['note', `修改昵称：${old.name || '-'} → ${name}`]); }
  }
  if (typeof body.note === 'string') {
    const note = body.note.slice(0, 1500);
    if (note !== (old.note || '')) { patch.note = note; events.push(['note', note ? `更新备注：${note.slice(0, 200)}` : '清空备注']); }
  }
  if (typeof body.tags === 'string' || Array.isArray(body.tags)) {
    const tags = (Array.isArray(body.tags) ? body.tags.join(',') : String(body.tags))
      .split(/[,，]/).map((s) => s.trim()).filter(Boolean).slice(0, 12).join(',');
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

app.post('/api/contacts/:jid/status', (c) => {
  return (async () => {
    const jid = c.req.param('jid');
    let body = {};
    try { body = await c.req.json(); } catch {}
    const status = ['ai', 'human', 'closed'].includes(body.status) ? body.status : null;
    if (!status) return c.json({ error: 'status 不合法' }, 400);
    const patch = { status };
    if (status === 'ai') { patch.bot_turns = 0; patch.needs_human = 0; }
    if (status === 'human') patch.needs_human = 1;
    if (status === 'closed') patch.needs_human = 0;
    db.updateContact(jid, patch);
    db.addEvent(jid, 'status', `状态改为：${status === 'ai' ? 'AI 托管' : status === 'human' ? '人工跟进' : '已结束'}`);
    return c.json({ ok: true, contact: db.getContact(jid) });
  })();
});

app.post('/api/contacts/:jid/grade', async (c) => {
  const jid = c.req.param('jid');
  let body = {};
  try { body = await c.req.json(); } catch {}
  const grade = ['A', 'B', 'C', ''].includes(body.grade) ? body.grade : null;
  if (grade === null) return c.json({ error: 'grade 不合法' }, 400);
  db.updateContact(jid, { grade });
  db.addEvent(jid, 'grade', `等级手动改为：${grade || '未评'}`);
  return c.json({ ok: true, contact: db.getContact(jid) });
});

// ---------- 人工发送 ----------
app.post('/api/send', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  try {
    const res = await humanSend(body.jid, body.text);
    return c.json({ ok: true, ...res });
  } catch (e) {
    return c.json({ error: e.message }, 400);
  }
});

// ---------- 设置 ----------
app.get('/api/settings', (c) => c.json({ settings: publicSettings() }));

app.post('/api/settings', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const allow = ['ai_global', 'moq', 'a_min_score', 'company', 'extra_prompt', 'llm_model_chat', 'llm_model_translate'];
  for (const k of allow) {
    if (body[k] !== undefined) db.setSetting(k, typeof body[k] === 'object' ? JSON.stringify(body[k]) : String(body[k]));
  }
  // 各供应商 Key：留空=不改；"__clear__"=清除；否则覆盖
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
  // 自定义 OpenAI 兼容接口
  if (body.llm_custom && typeof body.llm_custom === 'object') {
    const baseUrl = String(body.llm_custom.baseUrl ?? '').trim().replace(/\/+$/, '');
    const models = Array.isArray(body.llm_custom.models) ? body.llm_custom.models.join(',') : String(body.llm_custom.models ?? '').trim();
    if (baseUrl && !/^https?:\/\//i.test(baseUrl)) return c.json({ error: '自定义接口地址需以 http:// 或 https:// 开头' }, 400);
    db.setSetting('llm_custom', JSON.stringify({ baseUrl, models }));
  }
  return c.json({ ok: true, settings: publicSettings() });
});

// ---------- 模型服务：目录 / 测试 ----------
app.get('/api/llm/catalog', (c) => {
  return c.json({
    providers: catalog(),
    chat: settingSpec('chat'),
    translate: settingSpec('translate'),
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
    ], { temperature: 0, maxTokens: 512 });
    return c.json({ ok: true, ms: Date.now() - t0, provider: ep.providerName, model: ep.model, reply: String(reply).slice(0, 60) });
  } catch (e) {
    return c.json({ error: String(e.message || e).slice(0, 200), ms: Date.now() - t0, provider: ep.providerName, model: ep.model });
  }
});

// ---------- 媒体文件（需登录） ----------
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf', mp4: 'video/mp4', ogg: 'audio/ogg', mp3: 'audio/mpeg' };
app.get('/api/media/:name', (c) => {
  const name = c.req.param('name');
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return c.json({ error: 'bad name' }, 400);
  const fp = path.join(config.mediaDir, name);
  if (!fs.existsSync(fp)) return c.json({ error: 'not found' }, 404);
  const buf = fs.readFileSync(fp);
  const ext = name.split('.').pop().toLowerCase();
  return new Response(buf, { headers: { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'private, max-age=86400' } });
});

// ---------- 静态页面 ----------
// 页面/脚本/样式不做强缓存，保证更新后刷新即生效
app.use('/*', async (c, next) => {
  await next();
  const p = c.req.path;
  if (c.res && (p === '/' || p.endsWith('.html') || p.endsWith('.js') || p.endsWith('.css'))) {
    try { c.res.headers.set('Cache-Control', 'no-cache'); } catch {}
  }
});
app.use('/*', serveStatic({ root: './public' }));
app.get('/', serveStatic({ path: './public/index.html' }));

startWa();
try { const n = db.backfillGeo(); if (n) console.log(new Date().toISOString(), `[geo] 为 ${n} 个老联系人补齐国家/时区`); } catch {}

// ---------- 定期维护（不阻塞启动，定时器 unref 不阻止进程退出） ----------
function maintenance() {
  try {
    const n = db.pruneOldMessages();
    db.optimizeDb();
    const m = cleanupMedia();
    if (n || m) console.log(new Date().toISOString(), `[maint] 清理超期消息 ${n} 条，媒体文件 ${m} 个`);
  } catch (e) { console.warn('[maint]', e.message); }
}
setTimeout(maintenance, 60 * 1000).unref();
setInterval(maintenance, 12 * 3600 * 1000).unref();

serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`[wsai] 服务已启动 http://${config.host}:${info.port}`);
});

process.on('SIGINT', () => { console.log('[wsai] 退出'); process.exit(0); });
process.on('SIGTERM', () => { console.log('[wsai] 退出'); process.exit(0); });