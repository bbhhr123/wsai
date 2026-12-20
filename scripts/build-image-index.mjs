// 生成官网产品图片感知指纹（pHash64），供客户发来网站截图/产品图时离线匹配具体款式
// 用法：node scripts/build-image-index.mjs [limit]
// 输出：data/kb/image_index.json（只存 sku/slug/img/哈希/尺寸/平均色，不含价格交期）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const KB_FILE = path.join(ROOT, 'data', 'kb', 'kb.json');
const OUT = path.join(ROOT, 'data', 'kb', 'image_index.json');
const LIMIT = Number(process.argv[2] || 0);

const kb = JSON.parse(fs.readFileSync(KB_FILE, 'utf8'));
const items = [];
const seen = new Set();
for (const c of kb.categories || []) {
  for (const p of c.products || []) {
    if (!p || !p.img || !/^https?:\/\//i.test(p.img)) continue;
    const key = p.slug || p.sku || p.t;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    items.push({ sku: p.sku || '', slug: p.slug || '', img: p.img, category: c.slug || '', title: p.t || '' });
  }
}
const todo = LIMIT > 0 ? items.slice(0, LIMIT) : items;
console.log(`[image-index] 待处理 ${todo.length} 张产品图`);

// 32x32 DCT 感知哈希（64 bit）
const COS = [];
for (let u = 0; u < 8; u++) {
  COS[u] = [];
  for (let x = 0; x < 32; x++) COS[u][x] = Math.cos(((2 * x + 1) * u * Math.PI) / 64);
}
function phash64FromGray(gray, w, h) {
  // gray 为 w*h 的 0-255；按 32x32 采样
  const f = new Float32Array(32 * 32);
  for (let y = 0; y < 32; y++) {
    const sy = Math.min(h - 1, Math.floor((y + 0.5) * h / 32));
    for (let x = 0; x < 32; x++) {
      const sx = Math.min(w - 1, Math.floor((x + 0.5) * w / 32));
      f[y * 32 + x] = gray[sy * w + sx];
    }
  }
  const coeff = [];
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      let sum = 0;
      for (let y = 0; y < 32; y++) {
        const cy = COS[v][y];
        for (let x = 0; x < 32; x++) sum += f[y * 32 + x] * COS[u][x] * cy;
      }
      if (!(u === 0 && v === 0)) coeff.push(sum);
    }
  }
  const sorted = [...coeff].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  let bits = '';
  for (let i = 0; i < 64; i++) {
    // bit0 固定 0（DC 位），其余 63 位是 AC 系数
    if (i === 0) bits += '0';
    else bits += coeff[i - 1] > median ? '1' : '0';
  }
  let hex = '';
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}
async function hashBuffer(buf) {
  const img = sharp(buf, { failOn: 'none' }).rotate();
  const meta = await img.metadata();
  const { data } = await sharp(buf, { failOn: 'none' }).rotate().resize(32, 32, { fit: 'fill' }).grayscale().raw().toBuffer({ resolveWithObject: true });
  const hash = phash64FromGray(data, 32, 32);
  const { data: q } = await sharp(buf, { failOn: 'none' }).rotate().resize(2, 2, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const quad = [...q].map((v) => Math.round(v / 32).toString(16)).join('');
  return { h: hash, w: Number(meta.width || 0), hgt: Number(meta.height || 0), ah: quad };
}

async function fetchImg(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 wsai-image-index' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const ab = await r.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length < 1000 || buf.length > 12 * 1024 * 1024) throw new Error(`size ${buf.length}`);
    return buf;
  } finally { clearTimeout(timer); }
}

const out = [];
let ok = 0, fail = 0;
const CONC = 10;
let idx = 0;
async function worker() {
  while (idx < todo.length) {
    const i = idx++;
    const it = todo[i];
    try {
      const buf = await fetchImg(it.img);
      const info = await hashBuffer(buf);
      out.push({ sku: it.sku, slug: it.slug, img: it.img, cat: it.category, t: String(it.title).slice(0, 120), h: info.h, w: info.w, hgt: info.hgt, c: info.ah });
      ok++;
    } catch (e) {
      fail++;
      if (fail <= 5) console.warn('[image-index] 失败:', it.sku || it.slug, e.message);
    }
    if ((ok + fail) % 100 === 0) console.log(`[image-index] 进度 ${ok + fail}/${todo.length} 成功=${ok} 失败=${fail}`);
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
out.sort((a, b) => (a.cat + a.slug).localeCompare(b.cat + b.slug));
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ builtAt: new Date().toISOString(), algo: 'phash64-v1', count: out.length, items: out }));
console.log(`[image-index] 写入完成：${out.length} 张，失败 ${fail}，${(fs.statSync(OUT).size / 1024).toFixed(1)} KB`);