// 客户图片识别：调用视觉模型读图（OCR 标题/SKU/URL、描述款式），结合官网产品图指纹与文字检索定位官网款式
// 任何一步失败都不影响聊天主流程；不确定时如实标记置信度低，由 AI 礼貌请客户确认，绝不硬认错款
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config } from './config.js';
import { resolveSpec } from './models.js';
import { chatDirect, extractJson } from './llm.js';
import { matchProductImage } from './imageMatch.js';
import { loadKb, getProductBySlug, searchProductsByText, siteLinks } from './kb.js';

const VISION_MODEL = String(process.env.VISION_MODEL || 'glm-4v-flash').trim();

const CATEGORY_SLUGS = [
  'backpacks', 'womens-bags', 'crossbody', 'totes', 'clutches', 'travel', 'chest', 'mens', 'laptop', 'school', 'kids', 'mummy', 'other-bags',
];

function zhipuVisionEndpoint() {
  // 视觉识别固定复用智谱 Key（未配置时返回 null，降级为本地图片指纹匹配）
  const ep = resolveSpec(`zhipu|${VISION_MODEL}`);
  return ep || null;
}

async function toDataUrl(filePath, maxSide = 1024) {
  const buf = await sharp(filePath, { failOn: 'none' })
    .rotate()
    .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 82 })
    .toBuffer();
  return `data:image/jpeg;base64,${buf.toString('base64')}`;
}

// 手机长截图：整图缩到 1024 内后文字只有几像素高，视觉模型读不出标题/SKU。
// 改为按宽度放大后切成上/下两张有重叠的裁剪图一起送给模型，显著提升截图 OCR 与品类判断。
async function buildVisionDataUrlParts(filePath) {
  const fullBuf = await sharp(filePath, { failOn: 'none' })
    .rotate()
    .resize({ width: 1200, withoutEnlargement: false })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 86 })
    .toBuffer();
  const meta = await sharp(fullBuf).metadata();
  const w = meta.width || 0;
  const h = meta.height || 0;
  if (w > 0 && h > 0 && h / w >= 1.6) {
    const cropH = Math.round(h * 0.58);
    const top = await sharp(fullBuf).extract({ left: 0, top: 0, width: w, height: Math.min(h, cropH) }).jpeg({ quality: 86 }).toBuffer();
    const bottomTop = Math.max(0, h - cropH);
    const bottomH = h - bottomTop;
    const bottom = await sharp(fullBuf).extract({ left: 0, top: bottomTop, width: w, height: bottomH }).jpeg({ quality: 86 }).toBuffer();
    return [
      { url: `data:image/jpeg;base64,${top.toString('base64')}`, slice: 'top' },
      { url: `data:image/jpeg;base64,${bottom.toString('base64')}`, slice: 'bottom' },
    ];
  }
  const buf = await sharp(fullBuf)
    .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 84 })
    .toBuffer();
  return [{ url: `data:image/jpeg;base64,${buf.toString('base64')}`, slice: 'full' }];
}

function normalizeCategory(raw) {
  const k = String(raw || '').trim().toLowerCase();
  if (!k || k === 'unknown' || k === 'none') return '';
  if (CATEGORY_SLUGS.includes(k)) return k;
  const kb = loadKb();
  const c = (kb.categories || []).find((x) => String(x.slug || '').toLowerCase() === k || String(x.name || '').toLowerCase().includes(k) || k.includes(String(x.name || '').toLowerCase()));
  if (c) return c.slug;
  const alias = [
    ['backpacks', /backpack|rucksack|daypack|双肩|背包/i], ['womens-bags', /women|handbag|purse|女士|女包|手提/i],
    ['crossbody', /cross[- ]?body|sling|斜挎/i], ['totes', /tote|shopper|托特/i], ['clutches', /clutch|手拿/i],
    ['travel', /travel|duffel|duffle|luggage|weekend|旅行|行李/i], ['chest', /chest|waist|fanny|胸包|腰包/i],
    ['mens', /men'?s|briefcase|messenger|男包|公文/i], ['laptop', /laptop|notebook|电脑/i],
    ['school', /school|学生|书包/i], ['kids', /kid|child|children|儿童/i], ['mummy', /mummy|mom bag|baby|diaper|母婴|妈咪/i],
  ];
  for (const [slug, re] of alias) if (re.test(k)) return slug;
  return '';
}

function normalizeColors(arr) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((x) => String(x || '').trim().toLowerCase()).filter((x) => x && x.length <= 20))].slice(0, 6);
}

// 箱包大类归属：女包截图只能匹配女包相关分类，禁止拿背包/旅行包/男包凑数
const CATEGORY_GROUPS = {
  'womens-bags': ['womens-bags', 'totes', 'crossbody', 'clutches'],
  backpacks: ['backpacks', 'laptop', 'school', 'kids', 'mummy'],
  travel: ['travel'],
  mens: ['mens', 'chest'],
  totes: ['totes', 'womens-bags'],
  crossbody: ['crossbody', 'womens-bags'],
  clutches: ['clutches', 'womens-bags'],
  laptop: ['laptop', 'backpacks'],
  school: ['school', 'backpacks', 'kids'],
  kids: ['kids', 'school', 'backpacks'],
  mummy: ['mummy', 'backpacks'],
  chest: ['chest', 'mens'],
};
function categoryCompatible(candidateCategory, visionCategory) {
  const a = String(candidateCategory || '').toLowerCase();
  const v = String(visionCategory || '').toLowerCase();
  if (!a) return false;
  if (!v || v === 'other-bags' || v === 'unknown') return true;
  if (a === v) return true;
  const group = CATEGORY_GROUPS[v];
  return Array.isArray(group) && group.includes(a);
}
function inferCategoryFromText(text, descZh = '') {
  const t = String(text || '');
  if (/women'?s?\s+bags?|ladies\s+bags?|women'?s?\s+handbags?|女士包|女包/i.test(t)) return 'womens-bags';
  if (/\bkids?\b|\bchildren'?s?\b|school\s+bag|儿童|书包/i.test(t)) return 'kids';
  if (/laptop|computer\s+bag|电脑包/i.test(t)) return 'laptop';
  if (/crossbody|sling\s+bag|斜挎/i.test(t)) return 'crossbody';
  if (/clutch|手拿/i.test(t)) return 'clutches';
  if (/tote\s+bag|托特/i.test(t)) return 'totes';
  if (/travel|duffel|duffle|weekender|luggage|旅行/i.test(t)) return 'travel';
  if (/backpack|rucksack|双肩|背包/i.test(t)) return 'backpacks';
  if (/\bmen'?s?\b|briefcase|messenger|男包/i.test(t)) return 'mens';
  if (/mummy|diaper|baby\s+bag|妈咪|母婴/i.test(t)) return 'mummy';
  if (/chest|waist|fanny|胸包|腰包/i.test(t)) return 'chest';
  if (/女士|女包|手提包|手袋|handbag|shoulder\s+bag|purse/i.test(`${t} ${descZh}`)) return 'womens-bags';
  return '';
}

function parseVisionResult(raw) {
  const j = extractJson(raw) || {};
  const visibleText = String(j.visible_text || j.visibleText || '').trim().slice(0, 2000);
  const productTitles = (Array.isArray(j.product_titles) ? j.product_titles : (j.product_titles ? [j.product_titles] : []))
    .map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8);
  return {
    isBag: j.is_bag !== false && j.isBag !== false,
    isScreenshot: !!(j.is_screenshot ?? j.isScreenshot),
    fromOurSite: !!(j.from_our_site ?? j.fromOurSite),
    category: normalizeCategory(j.category),
    colors: normalizeColors(j.colors),
    styleKeywords: Array.isArray(j.style_keywords) ? j.style_keywords.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 10) : [],
    material: String(j.material || '').trim().slice(0, 80),
    visibleText,
    productTitles,
    searchQuery: String(j.search_query || j.searchQuery || '').trim().slice(0, 160),
    descriptionZh: String(j.description_zh || j.description || '').trim().slice(0, 500),
    isBagExplicit: j.is_bag !== undefined || j.isBag !== undefined,
  };
}

const STAGE1_PROMPT = `你是外贸箱包 B2B 网站 ORIENT CARRY 的商品图片与网页截图分析助手。请分析客户在 WhatsApp 发来的图片，只输出一个严格合法的 JSON 对象（不要 Markdown、不要代码块、不要解释）：
{"is_bag":true,"is_screenshot":false,"from_our_site":false,"category":"backpacks|womens-bags|crossbody|totes|clutches|travel|chest|mens|laptop|school|kids|mummy|other-bags|unknown","colors":["black"],"style_keywords":["casual","laptop"],"material":"nylon|canvas|pu leather|polyester|unknown","visible_text":"图片中所有可辨认文字（产品标题、SKU/型号、网址/域名、导航/按钮文字），逐行转写；没有就空字符串","product_titles":["图中出现的商品标题原文，每个标题一条"],"search_query":"English keywords to search this bag style","description_zh":"中文简短描述图片：包型、颜色、材质、用途、是否网站截图"}
规则：
1. is_bag 表示图片主体是不是箱包/皮具产品（人物、聊天截图、无关图片填 false）。
2. 如果是网站/手机网页截图，必须把 is_screenshot 填 true；visible_text 必须尽力完整转写页面里的面包屑、商品标题（例如 Home / Women's Bags / Soft Bag with...）、SKU/型号、URL/域名、按钮文字；product_titles 提取每个商品标题；from_our_site 表示是否出现 ORIENT CARRY 或 orientcarry.com（看到 orientcarry.com、购物车、产品详情版式也算网站截图）。
3. 如果输入了多张图片，它们是同一张手机长截图的上半部分和下半部分：请合并读取所有文字，visible_text 不要因为截图很长而留空。
4. category 只能从给定枚举里选一个；不确定选 unknown。注意女士手提包/托特包/斜挎包/链条包属于 womens-bags 或 crossbody/totes/clutches，绝不是 backpacks；只有双肩背包才填 backpacks。
5. 只做识别与转写，不编造型号/价格，不写销售话术。`;

// 复核用图：手机长截图裁出中间商品主图区域（去掉地址栏/标题/底部按钮干扰），再压到 640px
async function buildRerankDataUrl(filePath) {
  const full = await sharp(filePath, { failOn: 'none' }).rotate()
    .resize({ width: 1200, height: 6000, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).jpeg({ quality: 88 }).toBuffer();
  const meta = await sharp(full).metadata();
  const w = meta.width || 0, h = meta.height || 0;
  let img = full;
  if (w > 0 && h > 0 && h / w >= 1.6) {
    const top = Math.round(h * 0.38);
    const ch = Math.max(10, Math.round(h * 0.44));
    img = await sharp(full).extract({ left: 0, top, width: w, height: Math.min(ch, h - top) }).jpeg({ quality: 88 }).toBuffer();
  }
  const out = await sharp(img).resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 84 }).toBuffer();
  return `data:image/jpeg;base64,${out.toString('base64')}`;
}

const RERANK_PROMPT = `第一张图是客户发来的图片（已经裁出主商品区域）；后面依次是官网候选产品图（编号 1 到 N）。请判断第一张图里的主商品包，是否与某个候选款的官网产品图是同一款（看版型、口袋、肩带、拉链、五金扣、颜色组合、logo 位置等细节是否一致）。
只输出一个严格合法的 JSON 对象（不要 Markdown/解释）：
{"match_index":0,"confidence":"high|medium|low","reason_zh":"简短理由"}
match_index 为 1..N 的编号；都不像或无法确定就填 0。注意候选可能是同系列不同款：如果客户图里同时出现两个颜色（例如黑色+棕色），优先选官网图展示相同配色/相同包型与肩带结构的候选，不要选颜色集合明显不同的款。不确定时 confidence 填 low 或 match_index 填 0，绝不硬猜。`;

const rerankImgCache = new Map();
async function candidateImageDataUrl(url) {
  const key = String(url || '');
  if (!key) return '';
  if (rerankImgCache.has(key)) return rerankImgCache.get(key);
  try {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch(key, { signal: ctrl.signal });
      if (!res.ok) return '';
      const buf = Buffer.from(await res.arrayBuffer());
      const jb = await sharp(buf, { failOn: 'none' }).resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
      const d = `data:image/jpeg;base64,${jb.toString('base64')}`;
      if (rerankImgCache.size >= 80) rerankImgCache.delete(rerankImgCache.keys().next().value);
      rerankImgCache.set(key, d);
      return d;
    } finally { clearTimeout(tm); }
  } catch { return ''; }
}

async function rerankWithVision(dataUrl, candidates) {
  const ep = zhipuVisionEndpoint();
  if (!ep || !candidates.length) return null;
  const list = candidates.slice(0, 4);
  const candUrls = await Promise.all(list.map((c) => (c.img && /^https?:\/\//i.test(c.img) ? candidateImageDataUrl(c.img) : '')));
  const content = [{ type: 'image_url', image_url: { url: dataUrl } }];
  const usable = [];
  for (let i = 0; i < list.length; i++) {
    const u = candUrls[i];
    if (!u) continue;
    usable.push(list[i]);
    content.push({ type: 'text', text: `候选 ${usable.length}（${list[i].sku || list[i].slug || ''}）官网产品图：` });
    content.push({ type: 'image_url', image_url: { url: u } });
  }
  if (!usable.length) return null;
  content.push({ type: 'text', text: `共有 ${usable.length} 个候选，请按候选编号返回 match_index（1..${usable.length}）。${RERANK_PROMPT}` });
  const out = await chatDirect(ep, [{ role: 'user', content }], { temperature: 0.05, maxTokens: 300, timeoutMs: Math.min(15000, Number(process.env.VISION_RERANK_TIMEOUT_MS || 7000)) });
  const j = extractJson(out) || {};
  const idx = Number(j.match_index ?? j.matchIndex ?? 0);
  const conf = ['high', 'medium', 'low'].includes(String(j.confidence || '').toLowerCase()) ? String(j.confidence).toLowerCase() : 'low';
  return { idx: Number.isFinite(idx) ? idx : 0, confidence: conf, reason: String(j.reason_zh || j.reason || '').slice(0, 240), usable };
}

/**
 * 识别客户发来的图片（产品图或官网截图），返回可直接存入 message.meta 的结构
 * @param {string} filePath 媒体文件绝对路径
 * @param {{lang?:string, mediaName?:string}} opts
 */
export async function recognizeInboundImage(filePath, opts = {}) {
  const lang = opts.lang || 'en';
  const at = Date.now();
  const base = {
    at, model: VISION_MODEL, ok: false, error: '',
    is_bag: null, is_screenshot: false, from_our_site: false, category: '', colors: [], style_keywords: [], material: '',
    visible_text: '', product_titles: [], search_query: '', description_zh: '',
    candidates: [], best: null, product_link: null, confidence: 'none', match_method: 'none',
    vision: null, phash: null, is_long_screenshot: false,
  };
  let vision = null;
  let dataUrl = '';
  let dataUrlSmall = '';
  try {
    if (!filePath || !fs.existsSync(filePath)) { base.error = '图片文件不存在'; return base; }
    dataUrl = await toDataUrl(filePath);
    dataUrlSmall = await buildRerankDataUrl(filePath);
    const parts = await buildVisionDataUrlParts(filePath);
    base.is_long_screenshot = parts.length > 1;
    const ep = zhipuVisionEndpoint();
    if (!ep) { base.error = '未配置视觉模型 Key（智谱）'; }
    else {
      const content = parts.map((p) => ({ type: 'image_url', image_url: { url: p.url } }));
      content.push({ type: 'text', text: STAGE1_PROMPT });
      const out = await chatDirect(ep, [{ role: 'user', content }], { temperature: 0.05, maxTokens: 900, timeoutMs: Number(process.env.VISION_TIMEOUT_MS || 15000) });
      vision = parseVisionResult(out);
      base.ok = true;
      base.is_bag = vision.isBag;
      const ocrCombined = `${vision.visibleText} ${vision.productTitles.join(' ')} ${vision.descriptionZh}`;
      const inferredCat = inferCategoryFromText(`${vision.visibleText} ${vision.productTitles.join(' ')}`, vision.descriptionZh);
      // 截图启发式：显式截图/页面文字/我们的官网域名，或长截图且读到成段文字
      const shotHint = vision.isScreenshot
        || /orientcarry\.com|orient\s*carry|home\s*\/|add to cart|product details|screenshot|网站截图|网页截图/i.test(ocrCombined)
        || (base.is_long_screenshot && (vision.productTitles.length > 0 || vision.visibleText.trim().length >= 12));
      base.is_screenshot = shotHint;
      base.from_our_site = vision.fromOurSite || /orientcarry\.com|orient\s*carry/i.test(ocrCombined);
      base.category = inferredCat || vision.category;
      base.colors = vision.colors;
      base.style_keywords = vision.styleKeywords;
      base.material = vision.material;
      base.visible_text = vision.visibleText || vision.productTitles.join('\n');
      base.product_titles = vision.productTitles;
      base.search_query = vision.searchQuery;
      base.description_zh = vision.descriptionZh;
      base.vision = { category: vision.category, colors: vision.colors, style_keywords: vision.styleKeywords, material: vision.material };
    }
  } catch (e) {
    base.error = String(e?.message || e).slice(0, 240);
    console.warn('[vision] 视觉识别失败，降级为本地图片匹配:', base.error);
  }

  // 1) 本地官网产品图指纹匹配（不依赖外部网络）
  let phash = null;
  try {
    phash = await matchProductImage(filePath, { limit: 6 });
    base.phash = { topDist: phash.topDist, confidence: phash.confidence, regions: phash.regions, matches: (phash.matches || []).slice(0, 5).map((x) => ({ slug: x.slug, sku: x.sku, dist: x.dist })) };
  } catch (e) {
    console.warn('[vision] 图片指纹匹配失败:', String(e?.message || e).slice(0, 160));
  }

  // 2) 合并候选：文字精确匹配优先（图里的标题/SKU/URL），其次图片指纹
  const merged = [];
  const seen = new Set();
  const addCandidate = (c, source, extra = {}) => {
    if (!c) return;
    const key = String(c.slug || c.sku || c.title || '').toLowerCase();
    if (!key || seen.has(key)) return;
    // 更新已有候选的匹配来源信息（保留更高优先级）
    seen.add(key);
    merged.push({ ...c, matchSource: source, ...extra });
  };

  const tryTextSources = [];
  if (vision) {
    if (vision.visibleText) tryTextSources.push(vision.visibleText);
    if (vision.productTitles?.length) tryTextSources.push(vision.productTitles.join('\n'));
    if (vision.searchQuery) tryTextSources.push(vision.searchQuery);
  }
  let textBest = null;
  const strongText = [];
  const fuzzyText = [];
  for (const src of tryTextSources) {
    const hits = searchProductsByText(src, lang, 4);
    for (const h of hits) {
      if (h.matchScore >= 140 && !textBest) textBest = h;
      if (h.matchScore >= 80) strongText.push(h);
      else fuzzyText.push(h);
    }
    if (strongText.length >= 4) break;
  }
  // 精确文字命中（SKU/slug/标题）最优先，其次图片指纹；泛关键词命中只在没有更强候选时兜底，避免噪音挤掉正确候选
  for (const h of strongText) addCandidate(h, `text_${h.matchSource || 'match'}`, { matchScore: h.matchScore });
  // 截图标题被截断时会有多个同前缀款（如 Soft Bag with Twin...）：先放入候选交给视觉复核，不能只靠指纹
  for (const h of fuzzyText.filter((x) => x.matchSource === 'title_prefix' || x.matchScore >= 60)) addCandidate(h, `text_${h.matchSource || 'title_prefix'}`, { matchScore: h.matchScore });
  for (const m of phash?.matches || []) {
    const p = getProductBySlug(m.slug || m.sku, lang);
    if (p) addCandidate(p, 'image', { matchDist: m.dist });
  }
  if (!merged.length) {
    for (const h of fuzzyText.slice(0, 3)) addCandidate(h, 'text_fuzzy', { matchScore: h.matchScore });
  }

  // 视觉已判定的品类作为硬边界：女包截图只允许女包相关分类（除非 OCR 直接给出精确 SKU/标题）
  const visionCat = base.category || '';
  const compatible = (c) => categoryCompatible(c?.category, visionCat);
  if (visionCat && visionCat !== 'other-bags') {
    const kept = merged.filter((c) => compatible(c) || (textBest && (c.slug === textBest.slug || c.sku === textBest.sku)));
    if (kept.length) {
      merged.length = 0;
      merged.push(...kept);
    } else {
      merged.length = 0;
    }
  }

  // 3) 结果判定：文字精确命中 -> 直接采纳；图片指纹高置信且品类一致 -> 采纳；模糊时用视觉模型对候选做多图复核
  let best = null;
  let confidence = 'none';
  let method = 'none';
  let candidates = merged.slice(0, 5);
  const phashBestCat = phash?.best?.category || phash?.best?.cat || '';
  const phashHit = phash?.best && categoryCompatible(phashBestCat, visionCat)
    ? candidates.find((c) => c.slug === phash.best.slug || c.sku === phash.best.sku) || null
    : null;
  // 截图标题被截断时（多个同前缀款）文字证据优先于图片指纹：交给视觉模型在同前缀候选里复核，禁止指纹直接定错款
  const prefixCands = candidates.filter((c) => String(c.matchSource || '').startsWith('text_title_prefix'));
  const hasPrefixSignal = prefixCands.length > 0;
  const attrScore = (c) => {
    let s = 0;
    const vm = String(vision?.material || '').toLowerCase();
    const cm = (c.materials || []).map((x) => String(x || '').toLowerCase()).join(' ');
    if (vm && /leather/.test(vm) && /leather/.test(cm)) s += 3;
    else if (vm && /canvas|nylon|polyester|oxford/.test(vm) && cm.includes(vm.replace(/^pu\s*/, '').split(/[^a-z]/)[0])) s += 3;
    const cc = (c.colors || []).map((x) => String(x || '').toLowerCase());
    for (const col of (vision?.colors || []).map((x) => String(x || '').toLowerCase())) {
      if (cc.some((x) => x && (x.includes(col) || col.includes(x)))) s += 1;
    }
    return s;
  };
  // 同前缀候选里若材质+颜色属性明显只指向一款（领先 ≥3 分），直接采纳，省去易超时的多图 rerank
  let attrPick = null;
  if (prefixCands.length >= 2 && vision) {
    const scoredAttr = prefixCands.map((c) => ({ c, s: attrScore(c) })).sort((a, b) => b.s - a.s);
    if (scoredAttr[0].s >= 3 && scoredAttr[0].s - (scoredAttr[1]?.s || 0) >= 3) attrPick = scoredAttr[0].c;
  }
  if (vision && vision.isBag === false) {
    // 不是箱包图：不匹配任何款式
    candidates = [];
  } else if (textBest && (compatible(textBest) || ['sku', 'slug', 'title', 'title_prefix'].includes(textBest.matchSource))) {
    best = candidates.find((c) => c.slug === textBest.slug) || textBest;
    confidence = 'high';
    method = 'text';
  } else if (attrPick) {
    best = attrPick;
    confidence = 'high';
    method = 'text_prefix_attr';
    best.rerank_reason = 'OCR 标题前缀 + 材质/颜色与官网资料一致';
  } else if (phashHit && phash?.best?.dist <= 7 && !hasPrefixSignal) {
    // 图片指纹极近（距离 ≤7）且没有同前缀文字歧义：优先于视觉复核，避免 rerank 选到更差的错款
    best = phashHit;
    confidence = phash.confidence === 'high' ? 'high' : 'medium';
    method = 'image';
  } else if (candidates.length && dataUrl && vision && vision.isBag !== false) {
    // 用视觉模型看候选官网图复核（最多 3 个带官网图且品类一致的候选，同前缀文字候选优先）；
    // 编号只对应真正带图的候选，避免缺图候选导致错位
    try {
      const ordered = [...candidates.filter((c) => String(c.matchSource || '').startsWith('text_title_prefix')), ...candidates.filter((c) => !String(c.matchSource || '').startsWith('text_title_prefix'))];
      const rrCandidates = ordered.filter((c) => compatible(c) && c.img && /^https?:\/\//i.test(c.img)).slice(0, prefixCands.length >= 2 ? 2 : 3);
      const rr = rrCandidates.length ? await rerankWithVision(dataUrlSmall || dataUrl, rrCandidates) : null;
      const rrList = rr?.usable || rrCandidates;
      if (rr && rr.idx >= 1 && rr.idx <= rrList.length && rr.confidence !== 'low') {
        const chosen = rrList[rr.idx - 1];
        // 若图片指纹有非常接近的同类候选，而 rerank 选了距离明显更差的候选，降级回指纹候选
        if (phashHit && phash?.best?.dist <= 8 && Number.isFinite(chosen.matchDist) && chosen.matchDist > phash.best.dist + 3) {
          best = phashHit;
          confidence = 'medium';
          method = 'image';
        } else {
          best = chosen;
          confidence = rr.confidence;
          method = 'vision_rerank';
          best.rerank_reason = rr.reason;
        }
      } else {
        // 未获明确命中：保留候选供人工参考，但不指定 best，避免 AI 硬认错款
        confidence = candidates[0]?.matchDist <= 12 ? 'low' : 'none';
        method = 'none';
      }
    } catch (e) {
      console.warn('[vision] 候选复核失败:', String(e?.message || e).slice(0, 160));
      confidence = candidates[0]?.matchDist <= 10 ? 'low' : 'none';
      method = 'none';
    }
  }
  // 低置信绝不带 best；候选也只保留同类候选，避免前端/AI 误用跨品类款
  if (confidence === 'low' || confidence === 'none') best = null;
  if (best && !compatible(best) && !(textBest && (best.slug === textBest.slug || best.sku === textBest.sku))) {
    best = null; confidence = 'low'; method = 'none';
  }

  // 候选字段瘦身（给消息 meta / AI 提示词用）
  const slim = (c) => ({
    sku: c.sku || '', title: c.title || '', slug: c.slug || '', category: c.category || '', categoryName: c.categoryName || '',
    colors: Array.isArray(c.colors) ? c.colors.slice(0, 6) : [], materials: Array.isArray(c.materials) ? c.materials.slice(0, 4) : [],
    sizes: Array.isArray(c.sizes) ? c.sizes.slice(0, 3) : [], summary: String(c.summary || '').slice(0, 200),
    url: c.url || '', img: c.img || '', matchSource: c.matchSource || '', matchScore: c.matchScore || 0, matchDist: c.matchDist,
    rerank_reason: c.rerank_reason || '',
  });
  if (visionCat && visionCat !== 'other-bags') {
    candidates = candidates.filter((c) => compatible(c) || (best && (c.slug === best.slug || c.sku === best.sku)));
  }
  base.candidates = candidates.map(slim);
  base.best = best ? slim(best) : null;
  base.confidence = confidence;
  base.match_method = method;
  // 方便聊天页图片气泡直接展示“识别文字/型号 → 对应产品链接”
  base.product_link = base.best?.url ? { sku: base.best.sku || '', title: base.best.title || '', url: base.best.url, confidence } : null;
  if (!base.product_link && base.visible_text) {
    const vt = `${base.visible_text} ${(base.product_titles || []).join(' ')}`.toLowerCase();
    const hitCand = base.candidates.find((c) => c.url && c.sku && c.sku.length >= 4 && vt.includes(c.sku.toLowerCase()));
    if (hitCand) base.product_link = { sku: hitCand.sku || '', title: hitCand.title || '', url: hitCand.url, confidence: 'medium' };
  }
  if (best?.category && !base.category) base.category = best.category;
  if (base.is_screenshot && !base.is_bag && (vision?.visibleText || '').trim()) base.is_bag = true;
  if (base.is_screenshot && base.best) base.from_our_site = true;
  base.category_name = (base.category && (loadKb().categories || []).find((c) => c.slug === base.category)?.name) || '';
  return base;
}

/** 把单张图片识别结果整理成给销售 AI 的提示词片段（明确置信度，低置信禁止硬认款） */
export function formatImageRecognitionForPrompt(rec, lang = 'en') {
  if (!rec || typeof rec !== 'object') return '';
  const links = siteLinks(lang);
  const lines = ['【客户发来图片的识别结果（系统自动识别，仅供参考）】'];
  if (rec.ok === false && rec.error) lines.push(`- 图片识别服务暂不可用：${rec.error}；不要假装看清具体款式，可以礼貌问客户想找什么类型/款式。`);
  if (rec.is_bag === false) lines.push('- 图片不是箱包产品图（可能是人物/标志/其他文件）。不要当成具体包款介绍；先友好确认客户想做什么（定制 logo？找类似款？）。');
  else {
    const bits = [];
    if (rec.is_screenshot) bits.push('是网站/手机页面截图');
    if (rec.from_our_site) bits.push('来自我们官网');
    if (rec.category_name || rec.category) bits.push(`品类:${rec.category_name || rec.category}`);
    if (rec.colors?.length) bits.push(`颜色:${rec.colors.join('/')}`);
    if (rec.material) bits.push(`材质:${rec.material}`);
    if (rec.style_keywords?.length) bits.push(`风格:${rec.style_keywords.slice(0, 6).join('/')}`);
    if (bits.length) lines.push(`- 图片内容：${bits.join('；')}`);
    if (rec.description_zh) lines.push(`- 画面描述：${rec.description_zh}`);
    if (rec.product_titles?.length) lines.push(`- 图中商品标题：${rec.product_titles.join(' | ').slice(0, 300)}`);
    if (rec.visible_text) lines.push(`- 图中文字/OCR：${String(rec.visible_text).replace(/\s+/g, ' ').slice(0, 500)}`);
  }
  const c = rec.confidence || 'none';
  if (rec.best) {
    const b = rec.best;
    lines.push(`- 系统匹配到的官网款式（置信度 ${c}）：${b.title} [${b.sku || '-'}]${b.categoryName ? `（${b.categoryName}）` : ''}`);
    const d = [];
    if (b.colors?.length) d.push(`颜色 ${b.colors.join(', ')}`);
    if (b.materials?.length) d.push(`材质 ${b.materials.join(', ')}`);
    if (b.sizes?.length) d.push(`尺寸 ${b.sizes.join(', ')}`);
    if (b.summary) d.push(`简介 ${String(b.summary).slice(0, 120)}`);
    if (d.length) lines.push(`  资料：${d.join('；')}`);
    if (b.url) lines.push(`  官网产品页：${b.url}`);
    if (b.img) lines.push(`  官网产品图：${b.img}`);
    if (b.rerank_reason) lines.push(`  复核说明：${b.rerank_reason}`);
    if (c === 'high') lines.push('- 处理方式：可以自然地向客户确认/介绍这款（用客户语言说款式名称和关键特点），并按销售节奏推进（问数量/定制/用途等 1 个关键问题）；不要报价格。');
    else if (c === 'medium') lines.push('- 处理方式：这款是较可能匹配的候选。可以介绍这款并礼貌确认是否就是客户看中的款；如果客户否认，再请他发链接确认。仍不报价。');
    else lines.push('- 处理方式：只是相似候选，不能当成客户确认的款式。不要直接说“您要的就是这款”；可以问客户想找的类型/用途，或礼貌请客户发产品链接/型号确认。');
  } else {
    lines.push('- 系统没有把握确定具体官网款式。不要编造型号或假装认识该款；只描述已经看到的特点（若上面有描述），按客户已表达的品类推进。不要要求客户重发或补发图片；确需精准确认时可请客户发产品页链接或款号。');
    if (rec.candidates?.length) {
      lines.push(`- 初步相似候选（未确认，仅供你参考；不要对客户说你“确定”是这些）：${rec.candidates.slice(0, 3).map((x) => `${x.title}[${x.sku || '-'}]`).join('；')}`);
    }
    if (rec.category) lines.push(`- 对应官网分类页（仅在客户索要目录/链接且销售规则允许时使用）：${links.category(rec.category)}`);
  }
  return lines.join('\n');
}

/** 从历史消息里找最近一张客户图片的识别结果（兼容旧调用） */
export function latestImageRecognition(history) {
  const hist = Array.isArray(history) ? history : [];
  for (let i = hist.length - 1; i >= 0; i--) {
    const m = hist[i];
    if (!m || m.dir !== 'in' || !m.meta) continue;
    try {
      const meta = JSON.parse(m.meta);
      if (meta && meta.image_recognition) return { message: m, rec: meta.image_recognition };
    } catch {}
  }
  return null;
}

function parseRecOfMessage(m) {
  if (!m || m.dir !== 'in') return null;
  try {
    const meta = JSON.parse(m.meta || '{}') || {};
    if (meta.image_recognition) return { message: m, rec: meta.image_recognition, pending: false };
  } catch {}
  if (m.type === 'image') return { message: m, rec: null, pending: true };
  return null;
}

/** 本轮（上一条我方消息之后）客户发来的全部图片，含识别结果或待识别占位 */
export function collectTurnImageRecognitions(history) {
  const hist = Array.isArray(history) ? history : [];
  let lastOut = -1;
  for (let i = hist.length - 1; i >= 0; i--) if (hist[i] && hist[i].dir === 'out') { lastOut = i; break; }
  const slice = lastOut >= 0 ? hist.slice(lastOut + 1) : hist;
  const out = [];
  for (const m of slice) {
    const it = parseRecOfMessage(m);
    if (it) out.push(it);
  }
  return out;
}

/** 最近一段会话里客户发来的全部图片（跨轮次保留已收款式上下文） */
export function collectConversationImageRecognitions(history, limit = 12) {
  const hist = Array.isArray(history) ? history : [];
  const out = [];
  for (const m of hist) {
    const it = parseRecOfMessage(m);
    if (it) out.push(it);
  }
  return out.slice(-Math.max(1, limit));
}

/** 聚合多张图片的识别要点：品类投票、高/中置信 best、OCR 文本；绝不把低置信候选当确认款 */
export function summarizeImageRecognitions(items, lang = 'en') {
  const list = (Array.isArray(items) ? items : []).filter((x) => x && typeof x === 'object');
  const recs = list.map((x) => x.rec || x).filter((r) => r && typeof r === 'object');
  const total = list.length;
  const done = recs.length;
  const catCount = new Map();
  const cats = [];
  const ocrParts = [];
  const titles = [];
  const bestList = [];
  const seenBest = new Set();
  let screenshots = 0;
  let fromOurSite = 0;
  let nonBag = 0;
  for (const r of recs) {
    if (r.is_bag === false) { nonBag++; continue; }
    if (r.is_screenshot) screenshots++;
    if (r.from_our_site) fromOurSite++;
    if (r.category) catCount.set(r.category, (catCount.get(r.category) || 0) + 1);
    if (r.visible_text) ocrParts.push(String(r.visible_text).replace(/\s+/g, ' ').trim());
    for (const t of r.product_titles || []) if (t) titles.push(String(t).trim());
    const strong = r.best && (r.confidence === 'high' || r.confidence === 'medium');
    if (strong) {
      const k = r.best.slug || r.best.sku || r.best.title;
      if (k && !seenBest.has(k)) { seenBest.add(k); bestList.push({ ...r.best, confidence: r.confidence, categoryName: r.best.categoryName || r.category_name || '' }); }
    }
  }
  for (const [slug, n] of [...catCount.entries()].sort((a, b) => b[1] - a[1])) cats.push({ slug, count: n });
  const kb = loadKb();
  const catName = (slug) => (kb.categories || []).find((c) => c.slug === slug)?.name || slug;
  return {
    total, done, pending: Math.max(0, total - done), recs, cats,
    category: cats[0]?.slug || '', categoryName: cats[0] ? catName(cats[0].slug) : '',
    bestList, screenshots, fromOurSite, nonBag,
    ocrText: [...new Set(ocrParts)].join(' | ').slice(0, 1500),
    productTitles: [...new Set(titles)].slice(0, 12),
  };
}

/** 给检索/规则卡用的图片文字摘要（只用 OCR、品类、高/中置信 best，不含低置信错款） */
export function turnImageBrief(items) {
  if (!Array.isArray(items) || !items.length) return { text: '', productTitle: '', count: 0, summary: null };
  const sum = summarizeImageRecognitions(items);
  const parts = [
    sum.categoryName, sum.category,
    ...sum.productTitles,
    ...sum.bestList.map((b) => `${b.title} ${b.sku || ''} ${b.categoryName || ''}`),
    sum.ocrText,
  ];
  return { text: parts.filter(Boolean).join(' ').slice(0, 1200), productTitle: sum.bestList[0]?.title || '', count: sum.total, summary: sum };
}

/** 多图聚合提示词：把本轮/已收到的全部图片一起告诉销售 AI，明确禁止让客户重发图片 */
export function formatTurnImageRecognitionForPrompt(turnItems, allItems, lang = 'en') {
  const turnList = Array.isArray(turnItems) ? turnItems : [];
  const allList = Array.isArray(allItems) ? allItems : turnList;
  const focus = turnList.length ? turnList : allList;
  if (!focus.length) return '';
  const sum = summarizeImageRecognitions(focus);
  const allSum = allList.length && allList !== focus ? summarizeImageRecognitions(allList) : sum;
  const links = siteLinks(lang);
  const lines = [];
  const isCurrent = turnList.length > 0;
  const head = isCurrent
    ? `【客户本轮发来 ${sum.total} 张图片（系统已合并全部图片识别，不是只看一张）】`
    : `【客户此前已发来 ${sum.total} 张图片（本轮是文字/数量回复，仍要记住这些已收款式）】`;
  lines.push(head);
  if (!sum.done) lines.push('- 图片识别还在处理中：先确认已收到图片，按客户文字里说的品类回应；绝不能让客户重发图片。');
  if (sum.nonBag) lines.push(`- 其中 ${sum.nonBag} 张不是箱包图/无法识别，不要当成具体包款。`);
  if (sum.screenshots) lines.push(`- 其中 ${sum.screenshots} 张是网站/手机页面截图${sum.fromOurSite ? `（${sum.fromOurSite} 张来自我们官网 orientcarry.com）` : ''}。`);
  if (sum.cats.length) lines.push(`- 图片品类：${sum.cats.slice(0, 4).map((c) => `${(focus.map((x) => x.rec || x).find((r) => r && r.category === c.slug)?.category_name) || c.slug}×${c.count}`).join('；')}`);
  if (sum.productTitles.length) lines.push(`- 图中商品标题：${sum.productTitles.slice(0, 8).join(' | ').slice(0, 420)}`);
  if (sum.ocrText) lines.push(`- 图中文字/OCR（合并去重）：${sum.ocrText.slice(0, 900)}`);
  if (sum.bestList.length) {
    lines.push(`- 高/中置信匹配到的官网款式（${sum.bestList.length} 款，可自然确认/介绍）：`);
    for (const b of sum.bestList.slice(0, 4)) {
      lines.push(`  · ${b.title} [${b.sku || '-'}]（置信度 ${b.confidence}）${b.categoryName ? ` ${b.categoryName}` : ''}${b.url ? ` — ${b.url}` : ''}`);
    }
  } else {
    lines.push('- 系统没有把任何候选当成确认款式：不要编造型号，不要把低置信候选说成确定款。');
  }
  if (allList.length > focus.length && allSum.total > sum.total) {
    lines.push(`- 整个会话累计已收到客户图片 ${allSum.total} 张${allSum.bestList.length ? `；此前确认过的款式：${allSum.bestList.slice(0, 3).map((b) => `${b.title}[${b.sku || '-'}]`).join('；')}` : ''}。`);
  }
  lines.push('- 处理纪律：客户已经发来图片，视为已收到全部款式；绝对不能再说“请发图片/照片/链接/你想看的款式/which styles do you want”让客户重发或重选。先正面确认收到，再按已确认品类/款式/数量推进；低置信时只描述看清的包型颜色并推进（数量/颜色/定制），不要硬认错款，也不要推跨品类链接。');
  if (sum.category) lines.push(`- 对应官网分类页（仅当销售规则允许给链接时使用）：${links.category(sum.category)}`);
  return lines.join('\n');
}

/** 按识别结果取官网产品视图：默认只取高/中置信 best，低置信候选绝不预填为已确认款式 */
export function recognizedProductViews(recOrList, lang = 'en', opts = {}) {
  const list = Array.isArray(recOrList) ? recOrList : (recOrList ? [recOrList] : []);
  const includeCandidates = opts.includeCandidates === true;
  const out = [];
  const seen = new Set();
  const push = (c) => {
    if (!c) return;
    const slug = c.slug || c.sku || c.title;
    if (!slug || seen.has(slug)) return;
    seen.add(slug);
    const full = getProductBySlug(c.slug || c.sku, lang) || c;
    out.push(full);
  };
  for (const rec of list) {
    if (!rec || typeof rec !== 'object') continue;
    if (rec.best && (rec.confidence === 'high' || rec.confidence === 'medium')) push(rec.best);
    if (includeCandidates && rec.confidence === 'low') for (const c of rec.candidates || []) push(c);
  }
  return out;
}

export function visionModelName() { return VISION_MODEL; }