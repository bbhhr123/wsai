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

function parseVisionResult(raw) {
  const j = extractJson(raw) || {};
  const visibleText = String(j.visible_text || j.visibleText || '').trim().slice(0, 2000);
  return {
    isBag: j.is_bag !== false && j.isBag !== false,
    isScreenshot: !!(j.is_screenshot ?? j.isScreenshot),
    fromOurSite: !!(j.from_our_site ?? j.fromOurSite),
    category: normalizeCategory(j.category),
    colors: normalizeColors(j.colors),
    styleKeywords: Array.isArray(j.style_keywords) ? j.style_keywords.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 10) : [],
    material: String(j.material || '').trim().slice(0, 80),
    visibleText,
    searchQuery: String(j.search_query || j.searchQuery || '').trim().slice(0, 160),
    descriptionZh: String(j.description_zh || j.description || '').trim().slice(0, 500),
    isBagExplicit: j.is_bag !== undefined || j.isBag !== undefined,
  };
}

const STAGE1_PROMPT = `你是外贸箱包 B2B 网站 ORIENT CARRY 的商品图片分析助手。请分析客户在 WhatsApp 发来的图片，只输出一个严格合法的 JSON 对象（不要 Markdown、不要代码块、不要解释）：
{"is_bag":true,"is_screenshot":false,"from_our_site":false,"category":"backpacks|womens-bags|crossbody|totes|clutches|travel|chest|mens|laptop|school|kids|mummy|other-bags|unknown","colors":["black"],"style_keywords":["casual","laptop"],"material":"nylon|canvas|pu leather|polyester|unknown","visible_text":"图片中所有可辨认文字（产品标题、SKU/型号、网址/域名、导航/按钮文字），逐行转写；没有就空字符串","search_query":"English keywords to search this bag style","description_zh":"中文简短描述图片：包型、颜色、材质、用途、是否网站截图"}
规则：
1. is_bag 表示图片主体是不是箱包/皮具产品（人物、聊天截图、无关图片填 false）。
2. 如果是网站/手机网页截图，visible_text 必须尽力完整转写商品标题、SKU/型号、URL/域名；from_our_site 表示是否出现 ORIENT CARRY 或 orientcarry.com。
3. category 只能从给定枚举里选一个；不确定选 unknown。
4. 只做识别与转写，不编造型号/价格，不写销售话术。`;

const RERANK_PROMPT = `第一张图是客户发来的图片；后面依次是官网候选产品图（编号 1 到 N）。请判断第一张图里的主商品包，是否与某个候选款的官网产品图是同一款（看版型、口袋、肩带、拉链、logo 位置等细节是否一致）。
只输出一个严格合法的 JSON 对象（不要 Markdown/解释）：
{"match_index":0,"confidence":"high|medium|low","reason_zh":"简短理由"}
match_index 为 1..N 的编号；都不像或无法确定就填 0。客户图是网站截图且包含多款包时，重点判断画面里最大的主商品；不确定时 confidence 填 low 或 match_index 填 0，绝不硬猜。`;

async function rerankWithVision(dataUrl, candidates) {
  const ep = zhipuVisionEndpoint();
  if (!ep || !candidates.length) return null;
  const content = [{ type: 'image_url', image_url: { url: dataUrl } }];
  for (const c of candidates.slice(0, 4)) {
    if (c.img && /^https?:\/\//i.test(c.img)) content.push({ type: 'image_url', image_url: { url: c.img } });
  }
  content.push({ type: 'text', text: RERANK_PROMPT });
  const out = await chatDirect(ep, [{ role: 'user', content }], { temperature: 0.05, maxTokens: 300, timeoutMs: 20000 });
  const j = extractJson(out) || {};
  const idx = Number(j.match_index ?? j.matchIndex ?? 0);
  const conf = ['high', 'medium', 'low'].includes(String(j.confidence || '').toLowerCase()) ? String(j.confidence).toLowerCase() : 'low';
  return { idx: Number.isFinite(idx) ? idx : 0, confidence: conf, reason: String(j.reason_zh || j.reason || '').slice(0, 240) };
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
    visible_text: '', search_query: '', description_zh: '',
    candidates: [], best: null, confidence: 'none', match_method: 'none',
    vision: null, phash: null,
  };
  let vision = null;
  let dataUrl = '';
  try {
    if (!filePath || !fs.existsSync(filePath)) { base.error = '图片文件不存在'; return base; }
    dataUrl = await toDataUrl(filePath);
    const ep = zhipuVisionEndpoint();
    if (!ep) { base.error = '未配置视觉模型 Key（智谱）'; }
    else {
      const out = await chatDirect(ep, [{ role: 'user', content: [{ type: 'image_url', image_url: { url: dataUrl } }, { type: 'text', text: STAGE1_PROMPT }] }], { temperature: 0.05, maxTokens: 700, timeoutMs: 22000 });
      vision = parseVisionResult(out);
      base.ok = true;
      base.is_bag = vision.isBag;
      base.is_screenshot = vision.isScreenshot;
      base.from_our_site = vision.fromOurSite;
      base.category = vision.category;
      base.colors = vision.colors;
      base.style_keywords = vision.styleKeywords;
      base.material = vision.material;
      base.visible_text = vision.visibleText;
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
  for (const m of phash?.matches || []) {
    const p = getProductBySlug(m.slug || m.sku, lang);
    if (p) addCandidate(p, 'image', { matchDist: m.dist });
  }
  if (!merged.length) {
    for (const h of fuzzyText.slice(0, 3)) addCandidate(h, 'text_fuzzy', { matchScore: h.matchScore });
  }

  // 3) 结果判定：文字精确命中 -> 直接采纳；图片指纹高置信 -> 采纳；模糊时用视觉模型对候选做多图复核
  let best = null;
  let confidence = 'none';
  let method = 'none';
  let candidates = merged.slice(0, 5);
  if (vision && vision.isBag === false) {
    // 不是箱包图：不匹配任何款式
    candidates = [];
  } else if (textBest) {
    best = candidates.find((c) => c.slug === textBest.slug) || textBest;
    confidence = 'high';
    method = 'text';
  } else if (phash?.best && phash.confidence === 'high') {
    const bp = candidates.find((c) => c.slug === phash.best.slug || c.sku === phash.best.sku) || null;
    if (bp) { best = bp; confidence = 'high'; method = 'image'; }
  } else if (candidates.length && dataUrl && vision && vision.isBag !== false) {
    // 用视觉模型看候选官网图复核（最多 4 个带官网图的候选）；编号只对应真正带图的候选，避免缺图候选导致错位
    try {
      const rrCandidates = candidates.filter((c) => c.img && /^https?:\/\//i.test(c.img)).slice(0, 4);
      const rr = rrCandidates.length ? await rerankWithVision(dataUrl, rrCandidates) : null;
      if (rr && rr.idx >= 1 && rr.idx <= rrCandidates.length && rr.confidence !== 'low') {
        best = rrCandidates[rr.idx - 1];
        confidence = rr.confidence;
        method = 'vision_rerank';
        best.rerank_reason = rr.reason;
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

  // 候选字段瘦身（给消息 meta / AI 提示词用）
  const slim = (c) => ({
    sku: c.sku || '', title: c.title || '', slug: c.slug || '', category: c.category || '', categoryName: c.categoryName || '',
    colors: Array.isArray(c.colors) ? c.colors.slice(0, 6) : [], materials: Array.isArray(c.materials) ? c.materials.slice(0, 4) : [],
    sizes: Array.isArray(c.sizes) ? c.sizes.slice(0, 3) : [], summary: String(c.summary || '').slice(0, 200),
    url: c.url || '', img: c.img || '', matchSource: c.matchSource || '', matchScore: c.matchScore || 0, matchDist: c.matchDist,
    rerank_reason: c.rerank_reason || '',
  });
  base.candidates = candidates.map(slim);
  base.best = best ? slim(best) : null;
  base.confidence = confidence;
  base.match_method = method;
  if (best?.category && !base.category) base.category = best.category;
  base.category_name = (base.category && (loadKb().categories || []).find((c) => c.slug === base.category)?.name) || '';
  return base;
}

/** 把图片识别结果整理成给销售 AI 的提示词片段（明确置信度，低置信禁止硬认款） */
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
    else if (c === 'medium') lines.push('- 处理方式：这款是较可能匹配的候选。可以介绍这款并礼貌确认是否就是客户看中的款；如果客户否认，再请他发链接或更清晰图片。仍不报价。');
    else lines.push('- 处理方式：只是相似候选，不能当成客户确认的款式。不要直接说“您要的就是这款”；可以问客户想找的类型/用途，或礼貌请客户发产品链接/型号确认。');
  } else {
    lines.push('- 系统没有把握确定具体官网款式。不要编造型号或假装认识该款；可以描述你看到的款式特点（若上面有描述），询问客户想要的类型/数量，或推荐他看官网对应分类，并礼貌请客户发产品链接/型号以便精准确认。');
    if (rec.candidates?.length) {
      lines.push(`- 初步相似候选（未确认，仅供你参考；不要对客户说你“确定”是这些）：${rec.candidates.slice(0, 3).map((x) => `${x.title}[${x.sku || '-'}]`).join('；')}`);
    }
    if (rec.category) lines.push(`- 对应官网分类页（仅在客户索要目录/链接且销售规则允许时使用）：${links.category(rec.category)}`);
  }
  return lines.join('\n');
}

/** 从历史消息里找最近一张客户图片的识别结果 */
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

/** 按识别结果取官网产品视图（供 findMatchingProducts / 报价款式确认复用） */
export function recognizedProductViews(rec, lang = 'en') {
  if (!rec) return [];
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
  if (rec.best) push(rec.best);
  for (const c of rec.candidates || []) push(c);
  return out;
}

export function visionModelName() { return VISION_MODEL; }