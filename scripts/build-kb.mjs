// 从外贸站产品数据构建轻量知识库 data/kb/kb.json
// 用法：node scripts/build-kb.mjs [products.json] [faqs.json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC_PRODUCTS = process.argv[2] || 'H:/外贸站/data/products.json';
const SRC_FAQ = process.argv[3] || 'H:/外贸站/data/oc_faqs_export_20261216.json';
const SRC_SETTINGS = process.argv[4] || 'H:/外贸站/data/settings.json';
const OUT = path.join(ROOT, 'data', 'kb', 'kb.json');

// 对外话术地址只写 China，不出现省份/城市/产业带地名
const LOCATION_RE = [
  [/Baigou Bag Industrial Zone,?\s*Gaobeidian,?\s*Hebei,?\s*China/gi, 'China'],
  [/Baigou bag cluster,?\s*Hebei,?\s*China/gi, 'China bag cluster'],
  [/Baigou,?\s*Hebei,?\s*China/gi, 'China'],
  [/Gaobeidian,?\s*Hebei/gi, 'China'],
  [/Hebei,?\s*China/gi, 'China'],
  [/Baigou/gi, 'China'],
  [/Gaobeidian/gi, 'China'],
  [/Hebei/gi, 'China'],
  [/Baoding/gi, 'China'],
  [/Xingtai/gi, 'China'],
];
function sanitize(s) {
  let t = String(s || '');
  for (const [re, rep] of LOCATION_RE) t = t.replace(re, rep);
  return t.replace(/\s{2,}/g, ' ').trim();
}

const products = JSON.parse(fs.readFileSync(SRC_PRODUCTS, 'utf8'));
const faqs = fs.existsSync(SRC_FAQ) ? JSON.parse(fs.readFileSync(SRC_FAQ, 'utf8')) : [];
const siteSettings = fs.existsSync(SRC_SETTINGS) ? JSON.parse(fs.readFileSync(SRC_SETTINGS, 'utf8')) : {};

const cats = new Map();
for (const p of products) {
  const c = p.category || 'Other';
  if (!cats.has(c)) cats.set(c, { name: c, count: 0, colors: new Map(), sizes: new Set(), titles: [] });
  const g = cats.get(c);
  g.count++;
  for (const col of p.colors || []) g.colors.set(col, (g.colors.get(col) || 0) + 1);
  for (const sz of p.sizes || []) g.sizes.add(sz);
  const title = sanitize(String(p.title || '').replace(/\s*[–-]\s*[A-Za-z0-9-]+\s*$/, '')).trim();
  g.titles.push({ sku: String(p.sku || p.id || ''), t: title });
}

const categories = [...cats.values()]
  .sort((a, b) => b.count - a.count)
  .map((g) => ({
    name: g.name,
    count: g.count,
    topColors: [...g.colors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map((e) => e[0]),
    sizes: [...g.sizes].slice(0, 10),
    samples: g.titles.slice(0, 6),
    titles: g.titles,
  }));

const cleanFaq = faqs
  .map((f) => ({ q: sanitize(f.q), a: sanitize(f.a) }))
  .filter((f) => f.q && f.a && !/baigou|hebei|gaobeidian/i.test(f.q + f.a))
  .slice(0, 80);

const kb = {
  builtAt: new Date().toISOString(),
  total: products.length,
  source: 'orientcarry.com product catalog',
  categories,
  faq: cleanFaq,
  siteInfo: {
    brand: siteSettings.brand || 'Orient Carry',
    domain: siteSettings.domain || 'orientcarry.com',
    hours: siteSettings.hours || '',
    intro: sanitize(siteSettings.intro || ''),
  },
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(kb));
console.log(`kb.json 写入完成：${products.length} 款产品，${categories.length} 个品类，${cleanFaq.length} 条 FAQ，${(fs.statSync(OUT).size / 1024).toFixed(1)} KB`);
for (const c of categories) console.log(' -', c.name, c.count);