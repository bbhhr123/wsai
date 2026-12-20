// 从官网当前产品数据构建轻量知识库 data/kb/kb.json（供 wsai 本地 RAG 检索：分类链接 / 产品链接 / 产品图 / FAQ）
// 用法：node scripts/build-kb.mjs [products.json] [faqs.json] [settings.json]
// 默认读取官网小应用数据 H:/外贸站/app/data/products.json（1479 款 live 产品，带 slug/封面图）；不含任何价格字段
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC_PRODUCTS = process.argv[2] || process.env.KB_SRC_PRODUCTS || 'H:/外贸站/app/data/products.json';
const SRC_FAQ = process.argv[3] || process.env.KB_SRC_FAQ || 'H:/外贸站/data/oc_faqs_export_20261216.json';
const SRC_SETTINGS = process.argv[4] || process.env.KB_SRC_SETTINGS || 'H:/外贸站/data/settings.json';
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

// 价格与交期数据绝不进入知识库：
// 1) 产品对象只按白名单复制字段（price / currency / leadTime / deliveryTime / productionTime 等一律丢弃）
// 2) 任何正文（产品简介、FAQ）里出现具体金额、单价或几天/几周/几月的交期承诺，整句剔除
const PRICE_DATA_RE = /(?:US\$|USD|EUR|RMB|CNY|GBP|\$|€|£|¥)\s*\d|\b\d+(?:[.,]\d+)?\s*(?:USD|EUR|RMB|CNY|GBP|dollars?|euros?|pounds?|元|美元|欧元|英镑)\b|(?:unit\s*price|ex-?factory\s*price|price|价格|单价)[^。.!?\n\d]{0,12}\d+(?:[.,]\d+)?/i;
const LEAD_DATA_RE = /(?:lead\s*time|delivery\s*time|production\s*(?:time|cycle)|turnaround(?:\s*time)?|交期|交货期|生产周期|出货时间)[^。.!?\n]{0,40}\d|\b\d+\s*(?:-|–|—|to)?\s*\d*\s*(?:business\s*)?(?:days?|weeks?|months?)\b[^.\n]{0,30}(?:lead|deliver|production|ship|turnaround)|\b(?:lead|deliver|production|ship|turnaround)[^.\n]{0,30}\b\d+\s*(?:-|–|—|to)?\s*\d*\s*(?:business\s*)?(?:days?|weeks?|months?)\b|(?:交期|交货期|生产周期)[^。\n]{0,20}\d+\s*(?:天|周|个月)/i;

function stripSensitiveSentences(text) {
  const s = String(text || '');
  // 按句号/感叹号/问号/换行切句（小数点 2.5 不切）；中文句号也作为边界
  const parts = s.split(/(?<=[.!?。！？])\s+|\n+/);
  return parts
    .filter((x) => !PRICE_DATA_RE.test(x) && !LEAD_DATA_RE.test(x))
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
function hasSensitiveData(text) {
  const s = String(text || '');
  return PRICE_DATA_RE.test(s) || LEAD_DATA_RE.test(s);
}

const CAT_LABELS = {
  backpacks: 'Backpacks', 'womens-bags': 'Womens Bags', crossbody: 'Crossbody Bags', totes: 'Tote Bags',
  clutches: 'Clutches', travel: 'Travel Bags', chest: 'Chest Bags', mens: 'Mens Bags', laptop: 'Laptop Bags',
  school: 'School Bags', kids: 'Kids Bags', mummy: 'Mummy Bags', 'other-bags': 'Other Bags',
};
const catLabel = (slug, fallback) => fallback || CAT_LABELS[slug] || String(slug || 'Other').replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const rawProducts = JSON.parse(fs.readFileSync(SRC_PRODUCTS, 'utf8'));
const products = (Array.isArray(rawProducts) ? rawProducts : []).filter((p) => p && (!p.status || p.status === 'live' || p.status === 'published'));
const faqs = fs.existsSync(SRC_FAQ) ? JSON.parse(fs.readFileSync(SRC_FAQ, 'utf8')) : [];
const siteSettings = fs.existsSync(SRC_SETTINGS) ? JSON.parse(fs.readFileSync(SRC_SETTINGS, 'utf8')) : {};

const domain = siteSettings.domain || 'orientcarry.com';
const BASE_URL = `https://${domain}`;
// 官网部分商品图是站内相对路径（/media/...），知识库统一转成绝对 URL，保证产品图能发给客户/模型
function absAsset(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('//')) return `https:${s}`;
  return `${BASE_URL}${s.startsWith('/') ? '' : '/'}${s}`;
}

const cats = new Map();
for (const p of products) {
  const slug = String(p.category || p.cat || (Array.isArray(p.cats) && p.cats[0] && p.cats[0].slug) || 'other-bags').trim().toLowerCase();
  if (!cats.has(slug)) cats.set(slug, { slug, name: '', count: 0, colors: new Map(), sizes: new Set(), items: [] });
  const g = cats.get(slug);
  if (!g.name) g.name = catLabel(slug, p.categoryLabel || (Array.isArray(p.cats) && p.cats[0] && p.cats[0].name) || '');
  g.count++;
  for (const col of Array.isArray(p.colors) ? p.colors : []) g.colors.set(col, (g.colors.get(col) || 0) + 1);
  for (const sz of Array.isArray(p.sizes) ? p.sizes : []) g.sizes.add(sz);
  const img = absAsset(p.cover || (Array.isArray(p.images) && p.images[0]) || p.img || '');
  const title = stripSensitiveSentences(sanitize(String(p.title || '').replace(/\s*[–-]\s*[A-Za-z0-9-]+\s*$/, ''))).trim();
  if (!title) continue;
  const summary = stripSensitiveSentences(sanitize(String(p.summary || p.desc || p.seoDesc || '').replace(/<[^>]+>/g, ' '))).slice(0, 220);
  const materials = (Array.isArray(p.materials) ? p.materials : []).map((x) => String(x || '').trim().toLowerCase()).filter(Boolean).slice(0, 8);
  const sizes = (Array.isArray(p.sizes) ? p.sizes : []).map((x) => String(x || '').trim()).filter(Boolean).slice(0, 10);
  const moq = String(p.moq ?? '').trim().slice(0, 40);
  const extraImgs = [...new Set([
    ...(Array.isArray(p.detailImages) ? p.detailImages : []),
    ...(Array.isArray(p.images) ? p.images : []),
  ].map(absAsset).filter((u) => /^https?:\/\//i.test(u) && u !== img))].slice(0, 2);
  g.items.push({
    sku: String(p.sku || p.id || ''),
    t: title.slice(0, 140),
    slug: String(p.slug || '').trim(),
    img,
    ...(extraImgs.length ? { gallery: extraImgs } : {}),
    colors: (Array.isArray(p.colors) ? p.colors : []).slice(0, 16),
    ...(materials.length ? { materials } : {}),
    ...(sizes.length ? { sizes } : {}),
    ...(moq ? { moq } : {}),
    ...(summary ? { summary } : {}),
  });
}

const categories = [...cats.values()]
  .sort((a, b) => b.count - a.count)
  .map((g) => ({
    slug: g.slug,
    name: g.name,
    count: g.count,
    topColors: [...g.colors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map((e) => e[0]),
    sizes: [...g.sizes].slice(0, 10),
    samples: g.items.filter((x) => x.img).slice(0, 6),
    products: g.items,
  }));

const cleanFaq = (Array.isArray(faqs) ? faqs : [])
  .map((f) => ({
    q: stripSensitiveSentences(sanitize(f.q)),
    a: stripSensitiveSentences(sanitize(f.a)),
  }))
  // 地名脱敏后仍含地名、或含具体价格/交期数据、或剔除敏感句后内容过短的 FAQ 一律不入库
  .filter((f) => f.q && f.a && f.a.length >= 40 && !/baigou|hebei|gaobeidian/i.test(f.q + f.a))
  .filter((f) => !hasSensitiveData(f.q + ' ' + f.a))
  .slice(0, 300);

const kb = {
  builtAt: new Date().toISOString(),
  total: products.length,
  source: `${domain} product catalog`,
  categories,
  faq: cleanFaq,
  siteInfo: {
    brand: siteSettings.brand || 'Orient Carry',
    domain,
    baseUrl: BASE_URL,
    langs: ['en', 'es', 'fr', 'ar', 'ru'],
    paths: { catalog: '/{lang}/products', categories: '/{lang}/categories', custom: '/{lang}/custom', quote: '/{lang}/quote', howItWorks: '/{lang}/how-it-works', faq: '/{lang}/faq', shipping: '/{lang}/shipping', contact: '/{lang}/contact', category: '/{lang}/c/{slug}', product: '/{lang}/p/{slug}' },
    hours: siteSettings.hours || '',
    intro: sanitize(siteSettings.intro || ''),
  },
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(kb));
console.log(`kb.json 写入完成：${products.length} 款产品，${categories.length} 个品类，${cleanFaq.length} 条 FAQ，${(fs.statSync(OUT).size / 1024).toFixed(1)} KB`);
for (const c of categories) console.log(' -', c.slug, c.name, c.count, 'withImg', c.samples.length);