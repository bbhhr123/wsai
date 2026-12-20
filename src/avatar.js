// WhatsApp 客户头像：按需从协议层取预览头像并落盘缓存（不刷屏、不拖慢列表）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, ensureDirs } from './config.js';
import { getSocket } from './wa.js';

const MAX_BYTES = 512 * 1024;
const NEG_TTL_MS = 30 * 60 * 1000;   // 取不到头像的 JID：30 分钟内不再重复问 WhatsApp
const negCache = new Map();          // jid -> 失败时间
function noteNeg(jid) {
  negCache.set(jid, Date.now());
  if (negCache.size > 5000) {
    const cutoff = Date.now() - NEG_TTL_MS;
    for (const [k, t] of negCache) if (t < cutoff) negCache.delete(k);
    while (negCache.size > 5000) negCache.delete(negCache.keys().next().value);
  }
}
const inflight = new Map();          // jid -> Promise<path|null>
let running = 0;
const waiters = [];

function withSlot(fn) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      running++;
      try { resolve(await fn()); } catch (e) { reject(e); } finally {
        running--;
        const next = waiters.shift();
        if (next) next();
      }
    };
    if (running < 4) run(); else waiters.push(run);
  });
}

function fileOf(jid) {
  return crypto.createHash('sha1').update(String(jid)).digest('hex');
}

function extOf(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return '';
}

/** 查找已缓存的头像文件（可能带不同后缀） */
export function findCachedAvatar(jid) {
  const base = fileOf(jid);
  for (const ext of ['jpg', 'png', 'webp']) {
    const fp = path.join(config.avatarsDir, `${base}.${ext}`);
    if (fs.existsSync(fp)) return fp;
  }
  return null;
}

async function download(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!/^image\//i.test(ct)) return null;
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_BYTES) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_BYTES) return null;
    const ext = extOf(buf);
    if (!ext) return null;
    return { buf, ext };
  } catch { return null; } finally { clearTimeout(timer); }
}

/** 取头像：先本地缓存 → 再向 WhatsApp 协议层要预览图；失败记负缓存，避免反复请求 */
export async function getAvatar(jid) {
  const cached = findCachedAvatar(jid);
  if (cached) return cached;
  const neg = negCache.get(jid);
  if (neg && Date.now() - neg < NEG_TTL_MS) return null;
  if (inflight.has(jid)) return inflight.get(jid);
  const sock = getSocket();
  if (!sock || !sock.user) return null;

  const task = withSlot(async () => {
    let timer = null;
    try {
      const url = await Promise.race([
        sock.profilePictureUrl(jid, 'preview'),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('avatar timeout')), 4500); }),
      ]);
      if (!url) { noteNeg(jid); return null; }
      const got = await download(url);
      if (!got) { noteNeg(jid); return null; }
      ensureDirs();
      const fp = path.join(config.avatarsDir, `${fileOf(jid)}.${got.ext}`);
      fs.writeFileSync(fp, got.buf);
      negCache.delete(jid);
      return fp;
    } catch {
      noteNeg(jid);
      return null;
    } finally {
      if (timer) clearTimeout(timer);
      inflight.delete(jid);
    }
  });
  inflight.set(jid, task);
  return task;
}

/** 定期清理：头像文件过多/过旧时只保留最近 800 张（每目录上限很小，省磁盘） */
export function cleanupAvatars(keep = 800) {
  try {
    if (!fs.existsSync(config.avatarsDir)) return 0;
    const files = fs.readdirSync(config.avatarsDir).map((name) => {
      const fp = path.join(config.avatarsDir, name);
      let t = 0;
      try { t = fs.statSync(fp).mtimeMs; } catch {}
      return { fp, t };
    }).filter((x) => x.t);
    if (files.length <= keep * 1.5) return 0;
    files.sort((a, b) => b.t - a.t);
    let n = 0;
    for (const f of files.slice(keep)) {
      try { fs.unlinkSync(f.fp); n++; } catch {}
    }
    if (negCache.size > 5000) negCache.clear();
    return n;
  } catch { return 0; }
}