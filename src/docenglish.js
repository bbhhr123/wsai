// 单证/文字报价全英文保障：
// 1) 国家名用 ICU 映射（中文→英文）；2) 常见中文单位映射英文；
// 3) 服务端出单/复制前用翻译模型把用户填写的中文商品名/备注/公司名翻成英文（带缓存）；
// 4) 兜底同步清洗任何残留中文与全角标点，保证打印单证与文字报价绝不出现中文。
import { countryToEnglish } from './geo.js';

export const DOC_HAN_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const DOC_HAN_ALL_RE = /[\u3400-\u9fff\uf900-\ufaff]/g;
const HAN_PUNCT_RE = /[\u3000-\u303f\uff00-\uffef]/g;

export const UNIT_MAP = {
  个: 'pcs', 件: 'pcs', 只: 'pcs', 支: 'pcs', 条: 'pcs', 张: 'pcs', 把: 'pcs', 顶: 'pcs', 片: 'pcs', 枚: 'pcs', 本: 'pcs', 粒: 'pcs', 颗: 'pcs',
  套: 'sets', 箱: 'cartons', 双: 'pairs', 对: 'pairs', 包: 'packs', 卷: 'rolls', 台: 'units', 盒: 'boxes', 袋: 'bags', 打: 'dozens',
};

export function hasHan(v) {
  return DOC_HAN_RE.test(String(v ?? ''));
}

/** 去掉所有中文/全角标点并清理多余空白（用于翻译失败兜底，仍保证全英文） */
export function stripHan(v) {
  return String(v ?? '')
    .replace(DOC_HAN_ALL_RE, ' ')
    .replace(HAN_PUNCT_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:.·|/()\-]+|[\s,;:.·|/()\-]+$/g, '')
    .trim();
}

function baseCopy(doc, company) {
  const d = { ...(doc || {}) };
  d.items = Array.isArray(doc?.items) ? doc.items.map((it) => {
    const cp = { ...(it || {}) };
    const u = String(cp.unit || '').trim();
    if (UNIT_MAP[u]) cp.unit = UNIT_MAP[u];
    return cp;
  }) : [];
  if (d.customer_country) d.customer_country = countryToEnglish(d.customer_country);
  const comp = {
    name: String(company?.name || '').trim(),
    website: String(company?.website || '').trim(),
    address: String(company?.address || '').trim(),
  };
  return { doc: d, company: comp };
}

function safeStr(v, fallback = '') {
  const raw = String(v ?? '').trim();
  if (!raw) return fallback;
  const out = (hasHan(raw) ? stripHan(raw) : raw.replace(HAN_PUNCT_RE, ' ').replace(/\s+/g, ' ').trim());
  return out || fallback;
}

function sanitizeItemUnit(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'pcs';
  if (UNIT_MAP[s]) return UNIT_MAP[s];
  if (hasHan(s)) {
    const stripped = stripHan(s);
    return stripped || 'pcs';
  }
  return s;
}

/** 同步兜底清洗：无论何种情况，返回值中绝不包含中文 */
export function sanitizeDocEnglish(doc, company) {
  const { doc: d, company: comp } = baseCopy(doc, company);
  d.customer_name = safeStr(d.customer_name, '');
  d.customer_company = safeStr(d.customer_company, '');
  d.customer_country = safeStr(d.customer_country, '');
  d.customer_phone = safeStr(d.customer_phone, '');
  d.customer_email = safeStr(d.customer_email, '');
  d.port = safeStr(d.port, '');
  d.valid_until = safeStr(d.valid_until, '');
  d.incoterm = safeStr(d.incoterm, 'FOB').toUpperCase().replace(/[^A-Z]/g, '') || 'FOB';
  d.payment = safeStr(d.payment, '100% before shipment');
  d.lead_time = safeStr(d.lead_time, 'To be confirmed');
  d.notes = safeStr(d.notes, '');
  d.doc_no = safeStr(d.doc_no, '');
  d.items = d.items.map((it, i) => ({
    ...it,
    desc: safeStr(it.desc, `Item ${i + 1}`),
    spec: safeStr(it.spec, ''),
    unit: sanitizeItemUnit(it.unit),
    qty: Number(it.qty) || 0,
    price: Number(it.price) || 0,
  }));
  comp.name = safeStr(comp.name, 'ORIENT CARRY');
  comp.website = safeStr(comp.website, 'orientcarry.com');
  comp.address = safeStr(comp.address, 'China');
  return { doc: d, company: comp };
}

const trCache = new Map();
const TR_CACHE_MAX = 600;

/**
 * 异步把单证中用户填写的中文字段翻成英文（结果带内存缓存）；任何失败都会降级为同步清洗，绝不抛错。
 * @param {object} doc
 * @param {object} company
 * @param {(text:string, targetLang:string)=>Promise<string>} translator
 */
export async function translateDocEnglish(doc, company, translator) {
  const { doc: d, company: comp } = baseCopy(doc, company);
  const fields = [
    ['customer_name', d.customer_name], ['customer_company', d.customer_company],
    ['customer_country', d.customer_country], ['port', d.port], ['valid_until', d.valid_until],
    ['payment', d.payment], ['lead_time', d.lead_time], ['notes', d.notes],
    ['company_name', comp.name], ['company_website', comp.website],
  ];
  const need = [];
  for (const [k, v] of fields) if (hasHan(v)) need.push([k, String(v).trim()]);
  d.items.forEach((it, i) => {
    for (const k of ['desc', 'spec', 'unit']) if (hasHan(it[k])) need.push([`item:${i}:${k}`, String(it[k]).trim()]);
  });
  if (!need.length || typeof translator !== 'function') return sanitizeDocEnglish(d, comp);

  const trOne = async (text) => {
    if (!hasHan(text)) return text;
    if (trCache.has(text)) return trCache.get(text);
    let out = '';
    try {
      out = String((await translator(text, 'en')) || '').trim();
      if (hasHan(out)) out = stripHan(out);
    } catch { out = stripHan(text); }
    out = String(out || '').trim();
    // 只缓存有效结果：翻译失败/空结果不缓存，后续出单还能重试，避免一次抖动永久把字段锁成空
    if (out) {
      if (trCache.size >= TR_CACHE_MAX) trCache.delete(trCache.keys().next().value);
      trCache.set(text, out);
    }
    return out;
  };

  // 去重 + 小并发翻译：多行中文商品/备注时不再一条条串行等模型，打印/复制单证明显更快
  const uniqueTexts = [...new Set(need.map(([, raw]) => raw))];
  const enByText = new Map();
  let cursor = 0;
  const worker = async () => {
    while (cursor < uniqueTexts.length) {
      const text = uniqueTexts[cursor++];
      enByText.set(text, await trOne(text));
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, uniqueTexts.length) }, () => worker()));

  for (const [key, raw] of need) {
    const en = enByText.get(raw) || '';
    if (key === 'company_name') comp.name = en || comp.name;
    else if (key === 'company_website') comp.website = en || comp.website;
    else if (key.startsWith('item:')) {
      const [, idx, prop] = key.split(':');
      const it = d.items[Number(idx)];
      if (it) it[prop] = en || (prop === 'unit' ? 'pcs' : '');
    } else {
      d[key] = en || d[key];
      if (key === 'customer_country') d[key] = countryToEnglish(d[key]);
    }
  }
  return sanitizeDocEnglish(d, comp);
}

/** 供测试/诊断：清空翻译缓存 */
export function clearDocEnglishCache() { trCache.clear(); }