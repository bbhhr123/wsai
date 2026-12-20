// 知识库检索：从 data/kb/kb.json（官网 1479 款产品 + 分类/产品链接 + 产品图 + 80 条 FAQ）取与当前对话相关的片段
// 纯本地检索（不调用外部服务、不把整个知识库塞给模型）；绝不包含价格字段
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';

const KB_FILE = path.join(ROOT, 'data', 'kb', 'kb.json');
const PLAYBOOK_FILE = path.join(ROOT, 'data', 'kb', 'sales_playbook.json');
let playbookCache = { mtime: 0, data: null };

export function loadSalesPlaybook() {
  try {
    const st = fs.statSync(PLAYBOOK_FILE);
    if (!playbookCache.data || playbookCache.mtime !== st.mtimeMs) {
      playbookCache = { mtime: st.mtimeMs, data: JSON.parse(fs.readFileSync(PLAYBOOK_FILE, 'utf8')) };
    }
    return playbookCache.data;
  } catch {
    if (!playbookCache.data) playbookCache.data = { version: '', title: '', core: [], discovery: {}, catalog_policy: [], objections: {}, followup: [], whatsapp: [] };
    return playbookCache.data;
  }
}

export function salesPlaybookStats() {
  const pb = loadSalesPlaybook();
  const sections = ['core', 'discovery', 'catalog_policy', 'quote_policy', 'objections', 'followup', 'whatsapp'].filter((k) => pb[k] && Object.keys(pb[k]).length).length;
  let bytes = 0; try { bytes = fs.statSync(PLAYBOOK_FILE).size; } catch {}
  return { loaded: !!pb.version, version: pb.version || '', title: pb.title || '', sections, bytes, sources: (pb.sources || []).length };
}

/** 按对话内容/阶段挑选销售方法片段，注入系统提示词（只取相关片段，不整库塞给模型） */
export function buildSalesPlaybookContext(text = '', slots = {}, stage = '') {
  const pb = loadSalesPlaybook();
  const s = String(text || '').toLowerCase();
  const out = [];
  out.push(`【销售方法知识库：${pb.title || '外贸销售精英方法论'}】`);
  for (const line of (pb.core || []).slice(0, 8)) out.push(`- ${line}`);
  const disc = pb.discovery || {};
  if (disc.order && disc.order.length) out.push(`需求诊断顺序：${disc.order.join(' → ')}（一次只问一个最关键的）`);
  for (const line of (disc.rules || []).slice(0, 4)) out.push(`- ${line}`);
  if (/catalog|cat[aá]logo|目录|brochure|design|dise[nñ]o|设计|website|photo|picture|image|图|款式|oem|odm|logo/i.test(s) || stage === 'new') {
    for (const line of (pb.catalog_policy || []).slice(0, 4)) out.push(`- ${line}`);
  }
  if (/quote|quotation|price|pricing|cost|how much|rate|offer|fob|cif|报价|价格|单价|多少钱|出厂价|运费/i.test(s)) {
    for (const line of (pb.quote_policy || []).slice(0, 7)) out.push(`- 报价纪律：${line}`);
  }
  if (/price|expensive|cheap|discount|cost|precio|caro|prix|cher|سعر|цена|дорого|price|贵|价格|报价|比价|competitor|sample|quality/.test(s)) {
    const obj = pb.objections || {};
    for (const k of ['price', 'thinking', 'sample', 'trust', 'competitor', 'no_reply']) {
      if (Array.isArray(obj[k]) && obj[k].length) out.push(`- 异议处理(${k})：${obj[k][0]}`);
    }
  }
  if (Array.isArray(pb.followup) && pb.followup.length) out.push('跟进节奏：' + pb.followup.slice(0, 3).join(' '));
  for (const line of (pb.whatsapp || []).slice(0, 5)) out.push(`- ${line}`);
  return out.join('\n').slice(0, 1800);
}

let cache = { mtime: 0, kb: null };

export function loadKb() {
  try {
    const st = fs.statSync(KB_FILE);
    if (!cache.kb || cache.mtime !== st.mtimeMs) {
      cache = { mtime: st.mtimeMs, kb: JSON.parse(fs.readFileSync(KB_FILE, 'utf8')) };
    }
  } catch (e) {
    if (!cache.kb) cache.kb = { total: 0, categories: [], faq: [] };
  }
  return cache.kb;
}

const SITE_LANGS = ['en', 'es', 'fr', 'ar', 'ru'];
const DEFAULT_PATHS = {
  catalog: '/{lang}/products', categories: '/{lang}/categories', custom: '/{lang}/custom', quote: '/{lang}/quote',
  howItWorks: '/{lang}/how-it-works', faq: '/{lang}/faq', shipping: '/{lang}/shipping', contact: '/{lang}/contact',
  category: '/{lang}/c/{slug}', product: '/{lang}/p/{slug}',
};
function langPath(lang) {
  const l = String(lang || 'en').toLowerCase().slice(0, 2);
  return SITE_LANGS.includes(l) ? l : 'en';
}
function siteBase(kb) {
  const si = kb.siteInfo || {};
  const raw = String(si.baseUrl || si.domain || 'orientcarry.com').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}
/** 官网链接集合（按客户语言取 /en /es /fr /ar /ru 路径；全部来自官网真实路由） */
export function siteLinks(lang) {
  const kb = loadKb();
  const base = siteBase(kb);
  const l = langPath(lang);
  const paths = { ...DEFAULT_PATHS, ...(kb.siteInfo && kb.siteInfo.paths ? kb.siteInfo.paths : {}) };
  const fill = (tpl, slug = '') => `${base}${String(tpl || '').replace('{lang}', l).replace('{slug}', slug)}`;
  return {
    base, lang: l,
    catalog: fill(paths.catalog), categories: fill(paths.categories), custom: fill(paths.custom),
    quote: fill(paths.quote), howItWorks: fill(paths.howItWorks), faq: fill(paths.faq), shipping: fill(paths.shipping), contact: fill(paths.contact),
    category: (slug) => (slug ? fill(paths.category, slug) : ''),
    product: (slug) => (slug ? fill(paths.product, slug) : ''),
  };
}

// 品类关键词 → 官网分类 slug（/en/c/<slug>）；覆盖客户常用语种（英/西/法/阿/俄/葡/德/意/土/印尼/越/中）
const CATEGORY_HINTS = [
  ['backpacks', /backpack|daypack|rucksack|mochilas?|sac[s]? à dos|حقيبة ظهر|حقائب ظهر|рюкзак|mochila|rucksack|zaino|sırt çantası|tas punggung|ba lô|双肩|背包|户外包/i],
  ['womens-bags', /women'?s?\s*bags?|handbag|lady\s*bags?|ladies\s*bags?|purse|shoulder bag|bolsos? (de|para) mujer|bolso de mano|sac à main|حقيبة يد|حقائب نسائية|женская сумка|женские сумки|bolsa feminina|damenhandtasche|borsa donna|kadın çanta|tas wanita|túi xách nữ|女包|女士包/i],
  ['crossbody', /cross[- ]?body|bandolera|sac bandoulière|حقيبة كتف|кросс-боди|сумка через плечо|transversal|umhängetasche|tracolla|çapraz çanta|tas selempang|túi đeo chéo|斜挎/i],
  ['totes', /\btotes?\b|shopper|cabas|bolso tote|حقيبة توت|тоут|sacola tote|einkaufstasche|borsa tote|tote çanta|tas tote|túi tote|托特/i],
  ['clutches', /clutch|cartera de mano|pochette|كلاتش|клатч|bolsa de mão|abendtasche|pochette|clutch çanta|tas genggam|ví cầm tay|手拿包/i],
  ['travel', /travel|duffel|duffle|weekend bag|luggage|trolley|viaje|voyage|سفر|дорожн|viagem|reisetasche|viaggio|seyahat|perjalanan|du lịch|行李|旅行包|健身包/i],
  ['chest', /chest bag|sling|waist bag|fanny|pecho|poitrine|صدر|нагрудн|peito|brusttasche|göğüs|dada|ngực|胸包|腰包/i],
  ['mens', /men'?s?\s*bags?|briefcase|messenger|bolsos? (de|para) hombre|maletín|sac à main homme|رجالي|мужская|мужские|masculina|herren|borsa uomo|erkek çanta|tas pria|túi nam|男包|公文包/i],
  ['laptop', /laptop|portátil|ordinateur|لابتوب|ноутбук|notebook|computertasche|portatile|dizüstü|tas laptop|túi laptop|电脑包/i],
  ['school', /school bag|schoolbag|bolsa escolar|mochila escolar|cartable|sac à dos école|مدرسة|школьн|escolar|schultasche|zaino scuola|okul çantası|tas sekolah|cặp đi học|学生包|书包/i],
  ['kids', /\bkids?\b|children|child|niños?|enfant|أطفال|детск|crianças|kinder|bambini|çocuk|anak|trẻ em|儿童|小孩|宝宝包/i],
  ['mummy', /mummy|mom bag|mother bag|baby bag|diaper|maternal|maman|أمومة|мама|maternidade|wickeltasche|cambio|bebek çantası|tas ibu|túi mẹ|母婴|妈咪包/i],
];

// 多语言颜色 → 英文（用于匹配产品标题/颜色，如 "mochila negra" → black）
const COLOR_MAP = [
  ['black', /negro|negra|noir|noire|أسود|ч[её]рн|черн|preto|preta|schwarz|nero|nera|siyah|hitam|đen|黑色|黑/i],
  ['white', /blanco|blanca|blanc|blanche|أبيض|бел[ыа]|branco|branca|weiß|weiss|bianco|beyaz|putih|trắng|白色|白/i],
  ['red', /rojo|roja|rouge|أحمر|красн|vermelho|rot|rosso|kırmızı|merah|đỏ|红色|红/i],
  ['blue', /azul|bleu|bleue|أزرق|син[ияе]|голуб|blau|blu|mavi|biru|xanh|蓝色|蓝/i],
  ['green', /verde|vert|أخضر|зел[её]н|grün|verde|yeşil|hijau|xanh lá|绿色|绿/i],
  ['grey', /gris|grise|رمادي|сер[ыа]|cinza|grau|grigio|gri|abu-?abu|abú|灰色|灰/i],
  ['beige', /beige|crema|creme|بيج|бежев|bege|sand|krem|kem|米色|米白/i],
  ['brown', /marr[oó]n|caf[eé]|brun|brune|بني|коричнев|castanho|marrom|braun|marrone|kahverengi|coklat|cokelat|nâu|棕色|咖啡色/i],
  ['pink', /rosa|rose|وردي|розов|cor-de-rosa|rosa|pembe|pink|hồng|粉色|粉/i],
  ['purple', /morado|morada|violet|بنفسجي|фиолетов|фиолет|roxo|violet|mor|ungu|tím|紫色|紫/i],
  ['yellow', /amarillo|jaune|أصفر|жёлт|желт|amarelo|gelb|giallo|sarı|kuning|vàng|黄色|黄/i],
  ['orange', /naranja|orange|برتقالي|оранжев|laranja|laranja|orange|arancione|turuncu|oranye|cam|橙色|橙/i],
  ['navy', /navy|marino|azul marino|marine|كحلي|т[её]мно-син|темно-син|azul-marinho|marineblau|blu navy|lacivert|biru tua|xanh navy|藏青|深蓝/i],
  ['khaki', /khaki|caqui|kaki|كاكي|хаки|khaki|haki|卡其/i],
];
function normalizeColors(hay) {
  const s = String(hay || '');
  const extra = [];
  for (const [en, re] of COLOR_MAP) if (re.test(s)) extra.push(en);
  return extra.length ? `${s} ${extra.join(' ')}` : s;
}

const FAQ_KEYWORDS = [
  ['moq', /moq|minimum|最小起订|起订量|多少件|pedido m[ií]nimo|quantit[eé] minimum|الحد الأدنى|минимальн/i],
  ['sample', /sample|打样|样品|muestra|échantillon|عينة|образец|amostra/i],
  ['price', /price|cost|quote|quotation|how much|fob|报价|价格|多少钱|precio|cotizaci[oó]n|prix|devis|سعر|цена|pre[cç]o/i],
  ['shipping', /ship|delivery|freight|dhl|fedex|ddp|dap|fob|cif|运费|物流|发货|交期|env[ií]o|livraison|شحن|доставк|frete/i],
  ['payment', /pay|payment|t\/t|tt|deposit|l\/c|付款|定金|pago|paiement|دفع|оплат|pagamento/i],
  ['custom', /logo|oem|odm|private label|custom|brand|packag|design|定制|贴牌|包装|设计|personaliz|dise[nñ]o|personnalis|تصميم|бренд|дизайн/i],
  ['factory', /factory|manufacturer|trading|who are you|工厂|贸易商|f[aá]brica|usine|مصنع|фабрик/i],
  ['catalog', /catalog|catalogue|cat[aá]logo|website|brochure|directory|目录|网站|画册|كتالوج|каталог/i],
];

// 客户在要目录 / 设计 / 产品/图片：多语言意图识别
const CATALOG_INTENT_RE = /\bcatalog(?:ue)?\b|cat[aá]logo|كتالوج|каталог|\bbrochure\b|\bdirectory\b|\bwebsite\b|\bweb\s?site\b|p[aá]gina web|site web|موقع|сайт|网站|\bdesign\b|dise[nñ]o|dessin|تصميم|дизайн|\boem\b|\bodm\b|\blogo\b|\bprivate label\b|\bcustom\b|personaliz|personnalis|画册|目录|设计|贴牌|定制|款式|\bphotos?\b|\bpictures?\b|\bimages?\b|\bpics\b|fotos?|صور|фото|gambar|产品图|图片|照片|\bstyles?\b|\bmodels?\b|estilos?|modelos?|modèles|موديلات|модел/i;
const PRODUCT_ASK_RE = /(show|send|see|need|want|looking for|look for|find|recommend|do you have|have|browse).{0,30}\b(products?|styles?|models?)\b|(mu[eé]strame|enviar|enviarme|necesito|busco|recomiend|tienen).{0,30}(productos?|modelos?|estilos?)|(montre|envoyer|besoin|cherche|avez).{0,30}(produits?|modèles?)|(أرسل|عندي|أبحث|أريد).{0,20}(منتجات|موديلات)|(нужн|ищу|покаж|пришлите).{0,25}(товар|модел|продукт)|产品|款式|型号/i;
export function wantsCatalogOrDesign(text) {
  const s = String(text || '');
  return CATALOG_INTENT_RE.test(s) || PRODUCT_ASK_RE.test(s);
}

const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'you', 'your', 'are', 'can', 'how', 'what', 'this', 'that', 'have', 'need', 'want', 'please', 'send', 'show', 'some', 'any', 'about', 'from', 'our', 'his', 'her', 'its', 'not', 'but', 'all', 'bag', 'bags', 'price', 'cost', 'quote', 'shipping', 'moq', 'sample', 'samples', 'good', 'best', 'new', 'hot', 'cheap', 'bulk', 'wholesale', 'factory', 'china', 'design', 'catalog', 'catalogue', 'product', 'products', 'image', 'images', 'photo', 'photos', 'picture', 'pictures']);

function uniqBy(arr, keyFn, limit) {
  const seen = new Set();
  const out = [];
  for (const x of arr) {
    const k = keyFn(x);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
    if (out.length >= limit) break;
  }
  return out;
}

function matchCategories(kb, hay) {
  const hits = [];
  for (const [slug, re] of CATEGORY_HINTS) {
    if (!re.test(hay)) continue;
    const c = kb.categories.find((x) => x.slug === slug) || kb.categories.find((x) => String(x.name || '').toLowerCase().replace(/[^a-z]/g, '').includes(slug.replace(/[^a-z]/g, '')));
    if (c && !hits.includes(c)) hits.push(c);
  }
  return hits;
}

function queryWords(hay) {
  return [...new Set((String(hay || '').toLowerCase().match(/[a-z]{3,}/g) || []).filter((w) => !STOP_WORDS.has(w)))].slice(0, 12);
}

/** 按客户消息/已采集品类匹配最相关的 2~3 款产品（带真实产品页链接 + 产品图），用于回复与自动发图 */
export function findMatchingProducts(text, slots = {}, lang = 'en', limit = 3) {
  const kb = loadKb();
  const links = siteLinks(lang);
  const rawHay = `${text || ''} ${slots.product || ''}`.trim();
  if (!rawHay) return [];
  const hay = normalizeColors(rawHay);
  const words = queryWords(hay);
  const hitCats = matchCategories(kb, hay);
  const hitSlugs = new Set(hitCats.map((c) => c.slug));
  const scored = [];
  for (const c of kb.categories) {
    const prodList = Array.isArray(c.products) ? c.products : [];
    for (const p of prodList) {
      const tl = String(p.t || '').toLowerCase();
      const cl = Array.isArray(p.colors) ? p.colors.join(' ').toLowerCase() : '';
      const ml = Array.isArray(p.materials) ? p.materials.join(' ').toLowerCase() : '';
      const sl = String(p.summary || '').toLowerCase();
      let score = hitSlugs.has(c.slug) ? 1 : 0;
      for (const w of words) {
        if (tl.includes(w)) score += 2;
        if (String(p.sku || '').toLowerCase().includes(w)) score += 3;
        if (cl.includes(w)) score += 1;
        if (ml.includes(w)) score += 1;
        if (sl.includes(w)) score += 1;
      }
      if (score <= (hitSlugs.has(c.slug) ? 1 : 0)) continue;
      if (!hitSlugs.has(c.slug) && score < 2) continue;
      scored.push({ p: { ...p, category: c.slug, categoryName: c.name }, c, score });
    }
  }
  scored.sort((a, b) => b.score - a.score || (b.p.img ? 1 : 0) - (a.p.img ? 1 : 0));
  let picked = uniqBy(scored, (x) => x.p.slug || x.p.sku || x.p.t, limit);
  if (!picked.length && hitCats.length) {
    // 有品类但没有具体标题/颜色命中：取该品类带图样例款（最多 limit）
    const pool = [];
    for (const c of hitCats) for (const p of c.samples || []) pool.push({ p: { ...p, category: c.slug, categoryName: c.name }, c, score: 0 });
    picked = uniqBy(pool, (x) => x.p.slug || x.p.sku || x.p.t, limit);
  }
  return picked.map(({ p, c }) => ({
    sku: p.sku || '', title: p.t || '', slug: p.slug || '', category: c.slug, categoryName: c.name,
    colors: Array.isArray(p.colors) ? p.colors : [],
    materials: Array.isArray(p.materials) ? p.materials : [],
    sizes: Array.isArray(p.sizes) ? p.sizes : [],
    moq: p.moq || '',
    summary: p.summary || '',
    url: p.slug ? links.product(p.slug) : '', img: p.img || '', gallery: Array.isArray(p.gallery) ? p.gallery : [],
  }));
}

/** 所有品类的一句话摘要（固定放在系统提示里，很短） */
export function categoryDigest() {
  const kb = loadKb();
  return kb.categories
    .map((c) => `- ${c.name} (${c.count} styles; common colors: ${(c.topColors || []).slice(0, 8).join(', ')})`)
    .join('\n');
}

/** 按当前客户消息 + 已采集品类 + 客户语言，返回最相关的产品/FAQ/官网链接片段（不含任何价格） */
export function buildKbContext(text, slots = {}, lang = 'en') {
  const kb = loadKb();
  const links = siteLinks(lang);
  const hay = normalizeColors(`${text || ''} ${slots.product || ''} ${slots.market || ''}`);
  const parts = [];
  const hitCats = matchCategories(kb, hay);
  const matched = findMatchingProducts(text, slots, lang, 3);
  const wantsCatalog = wantsCatalogOrDesign(hay);

  if (hitCats.length) {
    parts.push('Matched categories from our catalog (real official links — share with customer):');
    for (const c of hitCats.slice(0, 3)) {
      const url = links.category(c.slug);
      parts.push(`- ${c.name} (${c.count} styles; colors: ${(c.topColors || []).slice(0, 10).join(', ')}); category page: ${url}`);
    }
  }
  if (matched.length) {
    parts.push('Matched products (real official product pages & photos — recommend these when relevant):');
    for (const p of matched) {
      const bits = [];
      if (p.colors && p.colors.length) bits.push(`colors: ${p.colors.slice(0, 6).join(', ')}`);
      if (p.materials && p.materials.length) bits.push(`material: ${p.materials.slice(0, 4).join(', ')}`);
      if (p.sizes && p.sizes.length) bits.push(`sizes: ${p.sizes.slice(0, 3).join(', ')}`);
      if (p.moq) bits.push(`moq: ${p.moq}`);
      if (p.summary) bits.push(`desc: ${p.summary.slice(0, 120)}`);
      parts.push(`- ${p.title} [${p.sku}]${bits.length ? ` (${bits.join('; ')})` : ''}${p.url ? ` — page: ${p.url}` : ''}${p.img ? ` | image: ${p.img}` : ''}`);
    }
  }
  if (wantsCatalog || hitCats.length || matched.length) {
    parts.push('Official website links (use these exact full URLs when the customer asks for catalog / design / products / photos):');
    parts.push(`Catalog: ${links.catalog}`);
    parts.push(`All categories: ${links.categories}`);
    parts.push(`OEM/ODM design & custom logo page: ${links.custom}`);
    parts.push(`Online quote page: ${links.quote}`);
  }

  // FAQ 命中
  const faqHits = [];
  for (const [tag, re] of FAQ_KEYWORDS) {
    if (re.test(hay)) {
      const f = (kb.faq || []).find((x) => re.test(x.q) || re.test(x.a));
      if (f && !faqHits.some((h) => h.q === f.q)) faqHits.push({ tag, ...f });
      if (faqHits.length >= 2) break;
    }
  }
  if (faqHits.length) {
    parts.push('FAQ reference (paraphrase, do not dump verbatim):');
    for (const f of faqHits) parts.push(`Q: ${f.q}\nA: ${String(f.a).slice(0, 320)}`);
  }

  // 按整行截断，避免把链接/产品行切一半
  const lines = parts.join('\n').split('\n');
  const kept = [];
  let len = 0;
  for (const line of lines) {
    if (len + line.length + 1 > 2200) {
      if (!kept.length) kept.push(line.slice(0, 2200));
      break;
    }
    kept.push(line);
    len += line.length + 1;
  }
  return kept.join('\n');
}