// 知识库分类管理（网页端增删改）：直接操作两份独立知识库文件，改完即时生效
// 通用销售谈判库：data/kb/sales_playbook.json
// 行业技能库：data/kb/industry/<行业>.json（当前 bags.json）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { invalidatePlaybookCache } from './kb.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLAYBOOK_FILE = process.env.WSAI_PLAYBOOK_FILE || path.join(ROOT, 'data', 'kb', 'sales_playbook.json');
const INDUSTRY_DIR = path.join(ROOT, 'data', 'kb', 'industry');
const MAX_TEXT = 4000;
const MAX_BACKUPS = 20;

function activeIndustryKey() {
  return String(process.env.WSAI_INDUSTRY || 'bags').toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'bags';
}

function industryFile() {
  if (process.env.WSAI_INDUSTRY_FILE) return process.env.WSAI_INDUSTRY_FILE;
  return path.join(INDUSTRY_DIR, `${activeIndustryKey()}.json`);
}

function bjMinute(ts = Date.now()) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ts));
    const get = (t) => parts.find((p) => p.type === t)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
  } catch { return ''; }
}

const META_KEYS = new Set(['version', 'updatedAt', 'title', 'intro', 'scope', 'sources', 'reviewStats', 'industry_library']);
const GENERAL_LABELS = {
  core: '核心原则',
  do_not: '禁止红线',
  discovery: '需求诊断',
  buyer_types: '买家类型',
  catalog_policy: '目录发送政策',
  quote_policy: '报价前提与政策',
  oem_custom: 'OEM / ODM 定制',
  objections: '异议处理',
  negotiation: '谈判原则',
  trade_terms: '贸易术语',
  trust: '信任建立',
  followup: '跟进原则',
  whatsapp: 'WhatsApp 沟通',
  market_notes: '市场备注',
  scenarios: '客户场景话术',
  compliance: '合规红线',
  soho_playbook: 'SOHO 手册',
  pain_points: '痛点分析',
  discovery_spin: 'SPIN 提问',
  negotiation_playbook: '谈判实战手册',
  buyer_psychology: '买家心理',
  objection_frameworks: '异议处理框架',
  followup_angles: '跟进角度',
  moq_policy: 'MOQ 政策',
  sample_policy: '样品政策',
  discovery_advanced: '高级需求诊断',
  negotiation_tactics_v7: '谈判策略 v7',
  objection_playbook_v7: '异议话术 v7',
  whatsapp_sales_v7: 'WhatsApp 销售 v7',
  closing_playbook: '成交推进',
  followup_cadence: '跟进节奏',
  cross_culture_v7: '跨文化沟通',
  soho_advanced_v7: 'SOHO 进阶',
  sales_mindset_v7: '销冠心态',
  dialogue_principles_v8: '对话原则 v8',
  why_we_ask_v8: '为什么收集信息',
  negotiation_dialogues_v8: '谈判对话案例 v8',
  price_objection_v8: '价格异议 v8',
  discovery_questions_v8: '需求诊断问题 v8',
  closing_dialogues_v8: '成交对话 v8',
  followup_playbook_v8: '跟进实战 v8',
  payment_trust_v8: '付款与信任 v8',
  trade_terms_v8: '贸易术语概念 v8',
  whatsapp_dialogues_v8: 'WhatsApp 对话 v8',
  distributor_brand_v8: '渠道商 / 品牌商 v8',
  buyer_psychology_culture_v8: '买家心理与跨文化 v8',
  after_sales_growth_v8: '售后复购增长 v8',
  ai_tone_guard_v8: 'AI 语气红线 v8',
  skill_methodology_v9: '销售方法论技能包 v9（精炼）',
  review_rules: '复盘规则（通用销售 / 谈判）',
};
const SUB_LABELS = {
  order: '提问顺序', rules: '规则',
  wholesale: '批发商', retailer: '零售商', brand: '品牌商', ecommerce: '电商', dropship: '一件代发', promo: '促销礼品', trader: '贸易公司', distributor: '经销商', small_buyer: '小买家', personal: '个人自用', reseller: '转售商', service: '服务商',
  price: '嫌贵 / 价格', thinking: '考虑中', sample: '样品', trust: '信任', competitor: '对比竞品', no_reply: '不回复', quality: '质量担忧', delivery: '交期担忧', moq: '起订量担忧', payment: '付款担忧', need: '需求', budget: '预算', support: '支持', other: '其他',
  europe: '欧洲', north_america: '北美', middle_east: '中东', latin_america: '拉美', russia_cis: '俄罗斯 / 独联体', southeast_asia: '东南亚', africa: '非洲', south_asia: '南亚', oceania: '大洋洲',
  situation: '现状提问', problem: '难点提问', implication: '暗示提问', need_payoff: '需求回报提问',
  principles: '原则', small_trial_orders: '小单 / 试单', trust_without_factory: '无工厂信任建立', negotiation_style: '谈判风格', boundaries: '边界',
  core: '核心', by_type: '按买家类型',
  deal_strategy: '重点商机赢单策略', buyer_psychology: '消费者心理与营销策略', target_accounts: '目标客户筛选与触达', discovery: '需求与商机判断', compliant_scripts: '合规客户沟通话术',
};
const INDUSTRY_LABELS = {
  glossary: '箱包术语 / 材质 / 工艺',
  dialogue_tips: '箱包对话技巧',
  product_card_policy: '箱包产品卡片纪律',
  review_rules: '复盘规则（箱包行业）',
};
const INDUSTRY_KEYS = ['glossary', 'dialogue_tips', 'product_card_policy', 'review_rules'];

function labelGeneral(k) { return GENERAL_LABELS[k] || k; }
function labelSub(k) { return SUB_LABELS[k] || k; }

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function loadGeneralRaw() {
  const obj = readJson(PLAYBOOK_FILE, null);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('通用知识库文件读取失败');
  return obj;
}
function loadIndustryRaw() {
  const obj = readJson(industryFile(), null);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('行业知识库文件读取失败');
  return obj;
}

function backupBeforeWrite(file, label) {
  try {
    if (!fs.existsSync(file)) return;
    const dir = path.join(path.dirname(file), '.kb-backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + String(Date.now()).slice(-4);
    const name = `${label}-${stamp}.json`;
    fs.copyFileSync(file, path.join(dir, name));
    const files = fs.readdirSync(dir).filter((f) => f.startsWith(label + '-') && f.endsWith('.json')).sort();
    while (files.length > MAX_BACKUPS) {
      const old = files.shift();
      try { fs.unlinkSync(path.join(dir, old)); } catch {}
    }
  } catch {}
}

function writeJsonAtomic(file, obj) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch {}
  const tmp = `${file}.${process.pid}.tmp`;
  const body = JSON.stringify(obj, null, 2) + '\n';
  fs.writeFileSync(tmp, body, 'utf8');
  try { fs.renameSync(tmp, file); }
  catch { fs.writeFileSync(file, body, 'utf8'); try { fs.unlinkSync(tmp); } catch {} }
}

function itemHash(v) {
  const raw = typeof v === 'string' ? v : JSON.stringify(v);
  return crypto.createHash('sha1').update(String(raw ?? '')).digest('hex').slice(0, 16);
}

function serializeItems(sectionKey, arr) {
  return (Array.isArray(arr) ? arr : []).map((v, i) => {
    if (typeof v === 'string') return { i, format: 'text', text: v, hash: itemHash(v) };
    if (v && typeof v === 'object') {
      if (sectionKey === 'review_rules') {
        const meta = [v.scope === 'industry' ? `行业:${v.industry || activeIndustryKey()}` : '通用', v.reviewer ? `来源:${v.reviewer}` : '', v.createdAt || v.editedAt || ''].filter(Boolean).join(' · ');
        return { i, format: 'rule', text: String(v.rule || ''), meta, hash: itemHash(v) };
      }
      return { i, format: 'json', text: JSON.stringify(v, null, 2), hash: itemHash(v) };
    }
    return { i, format: 'text', text: String(v ?? ''), hash: itemHash(v) };
  });
}

function buildGeneralSections(pb) {
  const sections = [];
  for (const [key, val] of Object.entries(pb)) {
    if (META_KEYS.has(key) || key.startsWith('_')) continue;
    if (Array.isArray(val)) {
      sections.push({ id: key, label: labelGeneral(key), path: [key], count: val.length, items: serializeItems(key, val) });
    } else if (val && typeof val === 'object') {
      for (const [sub, subVal] of Object.entries(val)) {
        if (Array.isArray(subVal)) {
          sections.push({
            id: `${key}.${sub}`, label: `${labelGeneral(key)} / ${labelSub(sub)}`, path: [key, sub],
            count: subVal.length, items: serializeItems(sub, subVal),
          });
        } else if (subVal && typeof subVal === 'object') {
          for (const [ss, ssVal] of Object.entries(subVal)) {
            if (Array.isArray(ssVal)) {
              sections.push({
                id: `${key}.${sub}.${ss}`, label: `${labelGeneral(key)} / ${labelSub(sub)} / ${labelSub(ss)}`, path: [key, sub, ss],
                count: ssVal.length, items: serializeItems(ss, ssVal),
              });
            }
          }
        }
      }
    }
  }
  return sections;
}

function buildIndustrySections(ind) {
  const sections = [];
  for (const key of INDUSTRY_KEYS) {
    if (!Array.isArray(ind[key])) continue;
    sections.push({ id: key, label: INDUSTRY_LABELS[key] || key, path: [key], count: ind[key].length, items: serializeItems(key, ind[key]) });
  }
  return sections;
}

/** 网页知识库页初始数据：通用库 + 当前行业库全部分类与条目 */
export function getKbManageData() {
  const pb = loadGeneralRaw();
  const ind = loadIndustryRaw();
  const generalSections = buildGeneralSections(pb);
  const industrySections = buildIndustrySections(ind);
  return {
    ok: true,
    generatedAt: bjMinute(),
    general: {
      id: 'general', name: '通用销售谈判库', fileName: 'sales_playbook.json',
      version: pb.version || '', updatedAt: pb.updatedAt || '', scope: pb.scope || '',
      sections: generalSections, count: generalSections.reduce((n, s) => n + s.count, 0),
    },
    industry: {
      id: 'industry', name: `行业技能库（${ind.name || ind.industry || activeIndustryKey()}）`, fileName: `industry/${ind.industry || activeIndustryKey()}.json`,
      key: ind.industry || activeIndustryKey(), version: ind.version || '', updatedAt: ind.updatedAt || '',
      sections: industrySections, count: industrySections.reduce((n, s) => n + s.count, 0),
    },
  };
}

/** 按路径读取指定分类的数组 */
function resolveSection(library, section) {
  if (library === 'general') {
    const pb = loadGeneralRaw();
    const parts = String(section || '').split('.');
    if (!parts.length || parts.some((p) => !p || p === '__proto__' || p === 'constructor' || p === 'prototype')) throw new Error('分类参数不合法');
    if (META_KEYS.has(parts[0])) throw new Error('该分类不可编辑');
    let cur = pb;
    for (const p of parts) {
      if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, p)) { const e = new Error('分类不存在'); e.status = 404; throw e; }
      cur = cur[p];
    }
    if (!Array.isArray(cur)) throw new Error('该分类不是可编辑列表');
    return { library, file: PLAYBOOK_FILE, doc: pb, arr: cur, section: parts.join('.'), key: parts[parts.length - 1] };
  }
  if (library === 'industry') {
    const ind = loadIndustryRaw();
    if (!INDUSTRY_KEYS.includes(section)) { const e = new Error('行业分类不存在'); e.status = 404; throw e; }
    if (!Array.isArray(ind[section])) ind[section] = [];
    return { library, file: industryFile(), doc: ind, arr: ind[section], section, key: section };
  }
  throw new Error('知识库类型不合法');
}

function cleanText(raw) {
  let s = String(raw ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  s = s.trim();
  if (!s) throw new Error('内容不能为空');
  if (s.length > MAX_TEXT) throw new Error(`内容过长（最多 ${MAX_TEXT} 字，当前 ${s.length} 字）`);
  return s;
}

function parseJsonItem(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new Error('该分类条目需要合法 JSON 格式'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('该分类条目需要 JSON 对象');
  return parsed;
}

function makeRuleEntry(library, text, at, now, n, industryKey) {
  return {
    id: `kb_${now}_${library === 'industry' ? 'ind' : 'gen'}_${n}`,
    ts: now,
    createdAt: at,
    source: 'manual_kb',
    reviewer: 'manual',
    scope: library === 'industry' ? 'industry' : 'general',
    ...(library === 'industry' ? { industry: industryKey || activeIndustryKey() } : {}),
    customer: '手动维护', type: 'manual', severity: 'medium', rule: text,
  };
}

function syncReviewStats(pb, ind, at) {
  const generalRules = Array.isArray(pb.review_rules) ? pb.review_rules.length : 0;
  const industryRules = Array.isArray(ind.review_rules) ? ind.review_rules.length : 0;
  pb.reviewStats = {
    ...(pb.reviewStats || {}),
    totalRules: generalRules + industryRules,
    generalRules,
    industryRules,
    lastManualEditAt: at,
  };
}

/**
 * 增删改知识库条目（同步执行、原子写入、写前自动备份）
 * @param {{library:'general'|'industry', section:string, action:'add'|'update'|'delete', index?:number, text?:string}} input
 */
export function mutateKb(input = {}) {
  const library = String(input.library || '');
  const section = String(input.section || '').trim();
  const action = String(input.action || '');
  if (!['general', 'industry'].includes(library)) throw new Error('知识库类型不合法');
  if (!['add', 'update', 'delete'].includes(action)) throw new Error('操作类型不合法');
  const target = resolveSection(library, section);
  const arr = target.arr;
  const isReview = target.key === 'review_rules';
  const isJsonSection = section === 'negotiation_dialogues_v8';
  const industryKey = library === 'industry' ? (target.doc.industry || activeIndustryKey()) : activeIndustryKey();
  const expectHash = typeof input.expectHash === 'string' ? input.expectHash.trim() : '';
  const now = Date.now();
  const at = bjMinute(now);
  let savedIndex = null;

  if (action === 'add') {
    const text = cleanText(input.text);
    let item;
    if (isReview) item = makeRuleEntry(library, text, at, now, arr.length + 1, industryKey);
    else if (isJsonSection) item = parseJsonItem(text);
    else item = text;
    arr.push(item);
    savedIndex = arr.length - 1;
  } else {
    const idx = Number(input.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= arr.length) { const e = new Error('条目不存在或已被其他人修改，请刷新后重试'); e.status = 409; throw e; }
    if (expectHash && itemHash(arr[idx]) !== expectHash) {
      const e = new Error('该条目已被其他人修改或知识库已更新，请刷新后重试'); e.status = 409; throw e;
    }
    if (action === 'delete') {
      if (arr.length <= 1 && section === 'product_card_policy') {
        // 产品卡片纪律至少保留 1 条，避免行业库空心化
        throw new Error('产品卡片纪律至少保留 1 条');
      }
      arr.splice(idx, 1);
      savedIndex = idx;
    } else {
      const text = cleanText(input.text);
      const cur = arr[idx];
      if (isReview) {
        if (cur && typeof cur === 'object' && !Array.isArray(cur)) {
          if (!String(cur.rule || '').trim()) throw new Error('原复盘规则格式异常，请删除后重新新增');
          cur.rule = text;
          cur.editedAt = at;
        } else {
          arr[idx] = makeRuleEntry(library, text, at, now, idx + 1, industryKey);
        }
      } else if (isJsonSection || (cur && typeof cur === 'object' && !Array.isArray(cur))) {
        arr[idx] = parseJsonItem(text);
      } else {
        arr[idx] = text;
      }
      savedIndex = idx;
    }
  }

  // 记录更新时间（精确到分钟）；行业库修改也刷新通用库的更新时间与组合统计，设置/知识库页可看到最新时间
  const pb = library === 'general' ? target.doc : loadGeneralRaw();
  const ind = library === 'industry' ? target.doc : loadIndustryRaw();
  pb.updatedAt = at;
  if (library === 'industry') ind.updatedAt = at;
  syncReviewStats(pb, ind, at);

  if (library === 'general') {
    backupBeforeWrite(PLAYBOOK_FILE, 'sales_playbook');
    writeJsonAtomic(PLAYBOOK_FILE, pb);
  } else {
    backupBeforeWrite(industryFile(), `industry-${activeIndustryKey()}`);
    writeJsonAtomic(industryFile(), ind);
    backupBeforeWrite(PLAYBOOK_FILE, 'sales_playbook');
    writeJsonAtomic(PLAYBOOK_FILE, pb);
  }
  invalidatePlaybookCache();

  return {
    ok: true, library, section, action, index: savedIndex,
    updatedAt: at,
    hash: savedIndex !== null && arr[savedIndex] !== undefined ? itemHash(arr[savedIndex]) : '',
    generalReviewRules: Array.isArray(pb.review_rules) ? pb.review_rules.length : 0,
    industryReviewRules: Array.isArray(ind.review_rules) ? ind.review_rules.length : 0,
  };
}

export const _kbFiles = { playbookFile: PLAYBOOK_FILE, industryFile };
/** 当前生效的知识库原始文件路径（供 GitHub 备份同步读取） */
export function getKbRawFiles() {
  return { general: PLAYBOOK_FILE, industry: industryFile(), industryKey: activeIndustryKey() };
}

/** 导出知识库（整库或单个分类，原始条目结构）供网页分类下载 */
export function exportKbDownload(library, section = '') {
  const lib = String(library || '').trim();
  const sec = String(section || '').trim();
  const stamp = bjMinute().replace(/[-: ]/g, '').slice(0, 12) || String(Date.now());
  const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\s/]+/g, '_').slice(0, 60) || '分类';
  if (lib === 'general') {
    const pb = loadGeneralRaw();
    const libName = '通用销售谈判库';
    if (!sec) {
      return { filename: `${libName}_sales_playbook_${stamp}.json`, data: pb };
    }
    const target = resolveSection('general', sec);
    const meta = buildGeneralSections(pb).find((s) => s.id === target.section);
    return {
      filename: `${libName}_${safeName(meta?.label || target.section)}_${target.arr.length}条_${stamp}.json`,
      data: {
        library: 'general', libraryName: libName, version: pb.version || '', updatedAt: pb.updatedAt || '',
        category: { id: target.section, label: meta?.label || target.section, path: target.section, count: target.arr.length },
        exportedAt: new Date().toISOString(), items: target.arr,
      },
    };
  }
  if (lib === 'industry') {
    const ind = loadIndustryRaw();
    const libName = `行业技能库（${ind.name || ind.industry || activeIndustryKey()}）`;
    const key = ind.industry || activeIndustryKey();
    if (!sec) {
      return { filename: `${libName}_${safeName(key)}_${stamp}.json`, data: ind };
    }
    const target = resolveSection('industry', sec);
    const meta = buildIndustrySections(ind).find((s) => s.id === sec);
    return {
      filename: `${libName}_${safeName(meta?.label || sec)}_${target.arr.length}条_${stamp}.json`,
      data: {
        library: 'industry', libraryName: libName, industry: key, version: ind.version || '', updatedAt: ind.updatedAt || '',
        category: { id: sec, label: meta?.label || sec, path: sec, count: target.arr.length },
        exportedAt: new Date().toISOString(), items: target.arr,
      },
    };
  }
  throw new Error('知识库类型不合法');
}