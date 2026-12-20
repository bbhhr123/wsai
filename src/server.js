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
import { humanSend } from './pipeline.js';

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

// ---------- 联系人 ----------
app.get('/api/contacts', (c) => {
  const filter = c.req.query('filter') || 'all';
  const q = c.req.query('q') || '';
  return c.json({ contacts: db.listContacts({ filter, q }), stats: db.contactStats() });
});

app.get('/api/contacts/:jid', (c) => {
  const jid = c.req.param('jid');
  const contact = db.getContact(jid);
  if (!contact) return c.json({ error: '联系人不存在' }, 404);
  db.clearUnread(jid);
  contact.unread = 0;
  return c.json({ contact, messages: db.getMessages(jid, 300) });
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
app.get('/api/settings', (c) => c.json({ settings: db.allSettings() }));

app.post('/api/settings', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const allow = ['ai_global', 'moq', 'a_min_score', 'company', 'extra_prompt'];
  for (const k of allow) {
    if (body[k] !== undefined) db.setSetting(k, typeof body[k] === 'object' ? JSON.stringify(body[k]) : String(body[k]));
  }
  return c.json({ ok: true, settings: db.allSettings() });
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

serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`[wsai] 服务已启动 http://${config.host}:${info.port}`);
});

process.on('SIGINT', () => { console.log('[wsai] 退出'); process.exit(0); });
process.on('SIGTERM', () => { console.log('[wsai] 退出'); process.exit(0); });