// 知识库检索：从 data/kb/kb.json（外贸站 1327 款产品 + FAQ）取与当前对话相关的片段
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';

const KB_FILE = path.join(ROOT, 'data', 'kb', 'kb.json');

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

const CATEGORY_HINTS = [
  ['Backpack', /backpack|daypack|rucksack|school bag|laptop bag|hiking|户外|双肩|书包|背包/i],
  ['Womens Bags', /tote|handbag|women|woman|lady|ladies|purse|shoulder|satchel|clutch|hobo|bucket|crossbody bag|女包|手提|斜挎|单肩/i],
  ['Chest Bag', /chest bag|sling|waist|fanny|胸包|腰包/i],
  ['Travel Bag', /travel|duffel|duffle|weekend|luggage|trolley|行李|旅行|健身包/i],
  ['Mens Bags', /men'?s|briefcase|messenger|男包|公文包/i],
];

const FAQ_KEYWORDS = [
  ['moq', /moq|minimum|最小起订|起订量|多少件/i],
  ['sample', /sample|打样|样品/i],
  ['price', /price|cost|quote|quotation|how much|fob|报价|价格|多少钱/i],
  ['shipping', /ship|delivery|freight|dhl|fedex|ddp|dap|fob|cif|运费|物流|发货|交期/i],
  ['payment', /pay|payment|t\/t|tt|deposit|l\/c|付款|定金/i],
  ['custom', /logo|oem|odm|private label|custom|brand|packag|定制|贴牌|包装/i],
  ['factory', /factory|manufacturer|trading|who are you|工厂|贸易商/i],
  ['catalog', /catalog|catalogue|website|目录|网站/i],
];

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

/** 所有品类的一句话摘要（固定放在系统提示里，很短） */
export function categoryDigest() {
  const kb = loadKb();
  return kb.categories
    .map((c) => `- ${c.name}: ${c.count} styles; common colors: ${c.topColors.slice(0, 8).join(', ')}`)
    .join('\n');
}

/** 按当前客户消息 + 已采集品类，返回最相关的产品片段（不含任何价格） */
export function buildKbContext(text, slots = {}) {
  const kb = loadKb();
  const hay = `${text || ''} ${slots.product || ''} ${slots.market || ''}`;
  const parts = [];

  // 1) 命中的品类 + 样例款
  const hitCats = [];
  for (const [catName, re] of CATEGORY_HINTS) {
    if (re.test(hay)) {
      const c = kb.categories.find((x) => x.name === catName);
      if (c && !hitCats.includes(c)) hitCats.push(c);
    }
  }
  // 2) 标题词匹配
  const words = hay.toLowerCase().match(/[a-z]{3,}/g) || [];
  const titleHits = [];
  if (words.length) {
    for (const c of kb.categories) {
      for (const t of c.titles) {
        const tl = t.t.toLowerCase();
        let score = 0;
        for (const w of words) if (tl.includes(w)) score++;
        if (score > 0) titleHits.push({ cat: c.name, sku: t.sku, title: t.t, score });
      }
    }
    titleHits.sort((a, b) => b.score - a.score);
  }

  if (hitCats.length) {
    parts.push('Matched categories from our catalog:');
    for (const c of hitCats.slice(0, 3)) {
      parts.push(
        `- ${c.name} (${c.count} styles; colors: ${c.topColors.slice(0, 10).join(', ')}); examples: ` +
          c.samples.slice(0, 4).map((s) => `${s.t} [${s.sku}]`).join(' | ')
      );
    }
  }
  const topTitles = uniqBy(titleHits, (x) => x.sku, 5);
  if (topTitles.length && !hitCats.length) {
    parts.push('Potentially related styles: ' + topTitles.map((x) => `${x.title} [${x.sku}]`).join(' | '));
  }

  // 3) FAQ 命中
  const faqHits = [];
  for (const [tag, re] of FAQ_KEYWORDS) {
    if (re.test(hay)) {
      const f = kb.faq.find((x) => re.test(x.q) || re.test(x.a));
      if (f && !faqHits.some((h) => h.q === f.q)) faqHits.push({ tag, ...f });
      if (faqHits.length >= 2) break;
    }
  }
  if (faqHits.length) {
    parts.push('FAQ reference (paraphrase, do not dump verbatim):');
    for (const f of faqHits) parts.push(`Q: ${f.q}\nA: ${String(f.a).slice(0, 360)}`);
  }

  const out = parts.join('\n');
  return out.length > 1500 ? out.slice(0, 1500) + '…' : out;
}