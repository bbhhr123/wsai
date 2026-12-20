// 官网产品图片指纹匹配：客户发来网站截图/产品图时，用 pHash 粗匹配找候选款式
// 索引由 scripts/build-image-index.mjs 离线生成；运行时不下载整库图片，只在本地计算客户图片指纹
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import sharp from 'sharp';

const INDEX_FILE = path.join(ROOT, 'data', 'kb', 'image_index.json');
let cache = { mtime: 0, index: null, items: [] };
function hexPair(hex) {
  const s = String(hex || '').padEnd(16, '0');
  return [parseInt(s.slice(0, 8), 16) >>> 0, parseInt(s.slice(8, 16), 16) >>> 0];
}
export function loadImageIndex() {
  try {
    const st = fs.statSync(INDEX_FILE);
    if (!cache.index || cache.mtime !== st.mtimeMs) {
      const index = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
      const items = (index.items || []).map((it) => {
        const [ha, hb] = hexPair(it.h);
        return { ...it, ha, hb };
      });
      cache = { mtime: st.mtimeMs, index, items };
    }
    return cache.index;
  } catch { return { count: 0, items: [] }; }
}
function indexedItems() {
  loadImageIndex();
  return cache.items;
}

const COS = [];
for (let u = 0; u < 8; u++) {
  COS[u] = [];
  for (let x = 0; x < 32; x++) COS[u][x] = Math.cos(((2 * x + 1) * u * Math.PI) / 64);
}
function popcount32(x) {
  x >>>= 0;
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  x = (x + (x >>> 4)) & 0x0f0f0f0f;
  return (Math.imul(x, 0x01010101) >>> 24) & 63;
}
function hammingPair(a, b, c, d) {
  return popcount32(a ^ c) + popcount32(b ^ d);
}
function bitsToPair(bits) {
  return [parseInt(bits.slice(0, 32), 2) >>> 0, parseInt(bits.slice(32, 64), 2) >>> 0];
}

/** 用积分图对区域做 32×32 盒式降采样后算 pHash64（与官网缩略图降采样方式接近，旋转/缩放更稳） */
function makeGrayIntegral(buf, W, H, ch) {
  const gray = new Float32Array(W * H);
  for (let i = 0, p = 0; i < W * H; i++, p += ch) {
    const a = ch === 4 ? buf[p + 3] / 255 : 1;
    gray[i] = (buf[p] * 0.299 + buf[p + 1] * 0.587 + buf[p + 2] * 0.114) * a + 255 * (1 - a);
  }
  const iw = W + 1;
  const integral = new Float64Array(iw * (H + 1));
  for (let y = 0; y < H; y++) {
    let rowSum = 0;
    const base = (y + 1) * iw;
    const prev = y * iw;
    const gbase = y * W;
    for (let x = 0; x < W; x++) {
      rowSum += gray[gbase + x];
      integral[base + x + 1] = integral[prev + x + 1] + rowSum;
    }
  }
  return { gray, integral };
}

function makePhashRect(grayLinear, W, H) {
  const { integral } = grayLinear;
  const iw = W + 1;
  const rectAvg = (x0, y0, x1, y1) => {
    const a = integral[y1 * iw + x1] - integral[y0 * iw + x1] - integral[y1 * iw + x0] + integral[y0 * iw + x0];
    return a / Math.max(1, (x1 - x0) * (y1 - y0));
  };
  return (rx, ry, rw, rh) => {
    const f = new Float32Array(32 * 32);
    for (let y = 0; y < 32; y++) {
      let y0 = Math.floor(ry + (y * rh) / 32);
      let y1 = Math.floor(ry + ((y + 1) * rh) / 32);
      if (y1 <= y0) y1 = y0 + 1;
      y0 = Math.max(0, Math.min(H - 1, y0));
      y1 = Math.max(y0 + 1, Math.min(H, y1));
      for (let x = 0; x < 32; x++) {
        let x0 = Math.floor(rx + (x * rw) / 32);
        let x1 = Math.floor(rx + ((x + 1) * rw) / 32);
        if (x1 <= x0) x1 = x0 + 1;
        x0 = Math.max(0, Math.min(W - 1, x0));
        x1 = Math.max(x0 + 1, Math.min(W, x1));
        f[y * 32 + x] = rectAvg(x0, y0, x1, y1);
      }
    }
    const tmp = new Float32Array(32 * 8);
    for (let y = 0; y < 32; y++) {
      const row = y * 32;
      for (let u = 0; u < 8; u++) {
        let sum = 0;
        const cu = COS[u];
        for (let x = 0; x < 32; x++) sum += f[row + x] * cu[x];
        tmp[y * 8 + u] = sum;
      }
    }
    const coeff = [];
    for (let u = 0; u < 8; u++) {
      for (let v = 0; v < 8; v++) {
        if (u === 0 && v === 0) continue;
        const cv = COS[v];
        let sum = 0;
        for (let y = 0; y < 32; y++) sum += tmp[y * 8 + u] * cv[y];
        coeff.push(sum);
      }
    }
    const sorted = [...coeff].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    let bits = '0';
    for (const v of coeff) bits += v > median ? '1' : '0';
    return bitsToPair(bits);
  };
}

/** 生成客户图片的候选裁剪窗口（覆盖整图截图、商品图卡片、滑动网格） */
function buildRegions(W, H) {
  const regs = [];
  const seen = new Set();
  const add = (x, y, w, h) => {
    if (w < 14 || h < 14 || x < -0.5 || y < -0.5 || x + w > W + 0.5 || y + h > H + 0.5) return;
    const r = [Math.round(Math.max(0, x)), Math.round(Math.max(0, y)), Math.round(w), Math.round(h)];
    if (r[0] + r[2] > W) r[2] = W - r[0];
    if (r[1] + r[3] > H) r[3] = H - r[1];
    if (r[2] < 14 || r[3] < 14) return;
    const k = r.join(',');
    if (seen.has(k)) return;
    seen.add(k);
    regs.push(r);
  };
  add(0, 0, W, H);
  for (const fw of [0.95, 0.85, 0.75, 0.65, 0.55]) {
    for (const fh of [0.95, 0.85, 0.75, 0.65, 0.55]) {
      const w = W * fw, h = H * fh;
      add((W - w) / 2, (H - h) / 2, w, h);
    }
  }
  for (let gy = 0; gy < 3; gy++) for (let gx = 0; gx < 3; gx++) add((gx * W) / 3, (gy * H) / 3, W / 3, H / 3);
  for (const [x, y] of [[0, 0], [W / 2, 0], [0, H / 2], [W / 2, H / 2]]) add(x, y, W / 2, H / 2);
  // 网站截图里的商品图常见为方形/竖版/横版图片：多尺寸 + 多长宽比 + 细步长滑动
  const m = Math.min(W, H);
  const sizes = [0.2, 0.24, 0.28, 0.32, 0.36, 0.4, 0.44, 0.48, 0.53, 0.58, 0.64, 0.7, 0.77, 0.85, 0.94];
  const aspects = [[1, 1], [0.78, 1], [1.28, 1]];
  const fracs = [0, 0.07, 0.14, 0.21, 0.29, 0.36, 0.43, 0.5, 0.57, 0.64, 0.71, 0.79, 0.86, 0.93, 1];
  for (const sf of sizes) {
    for (const [aw, ah] of aspects) {
      const w = Math.min(W, m * sf * aw);
      const h = Math.min(H, m * sf * ah);
      if (w < 16 || h < 16) continue;
      const dx = W - w, dy = H - h;
      for (const fx of fracs) {
        for (const fy of fracs) add(fx * dx, fy * dy, w, h);
      }
      add(dx / 2, dy / 2, w, h);
    }
  }
  return regs;
}

/**
 * 匹配客户发来的图片与官网产品库
 * @returns {Promise<{matches:Array, best:object|null, confidence:string, topDist:number, regions:number}>}
 */
export async function matchProductImage(filePath, opts = {}) {
  const items = indexedItems();
  if (!items.length) return { matches: [], best: null, confidence: 'none', topDist: 999, regions: 0 };
  const buf = fs.readFileSync(filePath);
  const maxSide = Number(opts.maxSide || 320);
  const { data, info } = await sharp(buf, { failOn: 'none' })
    .rotate()
    .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: false })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, ch = info.channels;
  const phashRect = makePhashRect(makeGrayIntegral(data, W, H, ch), W, H);

  const scoreHash = (ha, hb, outMap) => {
    for (const it of items) {
      const d = hammingPair(ha, hb, it.ha, it.hb);
      const cur = outMap.get(it);
      if (!cur || d < cur.dist) outMap.set(it, { dist: d, ha, hb });
    }
  };
  const map = new Map();
  // 先算整图哈希：客户直接发产品图/官网主图时通常距离很低，命中即可提前结束
  const [fha, fhb] = phashRect(0, 0, W, H);
  scoreHash(fha, fhb, map);
  const quick = [...map.values()].sort((a, b) => a.dist - b.dist);
  const quickConf = quick[0] && quick[0].dist <= 5 && (!quick[1] || quick[1].dist - quick[0].dist >= 4);
  if (!quickConf || opts.dense === true) {
    const regs = buildRegions(W, H);
    // 构造区域哈希：复用已算过的整图哈希，避免重复计算
    const hashSeen = new Set([`${fha}:${fhb}`]);
    const hashes = [];
    for (const rect of regs) {
      const [ha, hb] = phashRect(...rect);
      const k = `${ha}:${hb}`;
      if (hashSeen.has(k)) continue;
      hashSeen.add(k);
      hashes.push({ ha, hb, rect });
    }
    for (const hh of hashes) {
      for (const it of items) {
        const d = hammingPair(hh.ha, hh.hb, it.ha, it.hb);
        const cur = map.get(it);
        if (!cur || d < cur.dist) map.set(it, { dist: d, ha: hh.ha, hb: hh.hb, rect: hh.rect });
      }
    }
    // 局部细化：围绕粗匹配得分最高的若干窗口，微调位置和大小，解决网格步长导致的错位
    const seeds = [...map.values()]
      .filter((v) => v.rect)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 22)
      .map((v) => v.rect);
    const seedSeen = new Set();
    const refineHashes = [];
    const scales = [0.68, 0.76, 0.84, 0.92, 1.0, 1.08];
    const shifts = [-0.18, -0.09, 0, 0.09, 0.18];
    for (const [sx, sy, sw, sh] of seeds) {
      const sk = `${sx},${sy},${sw},${sh}`;
      if (seedSeen.has(sk)) continue;
      seedSeen.add(sk);
      for (const sc of scales) {
        const w = sw * sc, h = sh * sc;
        for (const fx of shifts) {
          for (const fy of shifts) {
            const x = sx + sw * fx + (sw - w) / 2;
            const y = sy + sh * fy + (sh - h) / 2;
            if (x < 0 || y < 0 || x + w > W || y + h > H || w < 14 || h < 14) continue;
            const rect = [Math.round(x), Math.round(y), Math.round(w), Math.round(h)];
            const [ha, hb] = phashRect(...rect);
            const k = `${ha}:${hb}`;
            if (hashSeen.has(k)) continue;
            hashSeen.add(k);
            refineHashes.push({ ha, hb, rect });
          }
        }
      }
    }
    for (const hh of refineHashes) {
      for (const it of items) {
        const d = hammingPair(hh.ha, hh.hb, it.ha, it.hb);
        const cur = map.get(it);
        if (!cur || d < cur.dist) map.set(it, { dist: d, ha: hh.ha, hb: hh.hb, rect: hh.rect });
      }
    }
  }
  const scored = [];
  for (const [it, v] of map) scored.push({ ...it, dist: v.dist, rect: v.rect || [0, 0, W, H] });
  scored.sort((a, b) => a.dist - b.dist);
  const matches = scored.slice(0, Number(opts.limit || 8));
  const top = matches[0] || null;
  const second = matches[1] || null;
  const gap = top && second ? second.dist - top.dist : 99;
  let confidence = 'none';
  if (top) {
    if (top.dist <= 8 && gap >= 4) confidence = 'high';
    else if (top.dist <= 12 && gap >= 2) confidence = 'medium';
    else if (top.dist <= 18) confidence = 'low';
  }
  return { matches, best: top, confidence, topDist: top ? top.dist : 999, gap, regions: Math.max(1, map.size ? map.size : 0) };
}

export function imageIndexStats() {
  const idx = loadImageIndex();
  const size = (() => { try { return fs.statSync(INDEX_FILE).size; } catch { return 0; } })();
  return { count: idx.count || (idx.items || []).length, builtAt: idx.builtAt || '', bytes: size };
}