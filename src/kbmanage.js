// 知识库分类管理（网页端增删改）：直接操作两份独立知识库文件，改完即时生效
// 通用销售谈判库：data/kb/sales_playbook.json
// 行业技能库：data/kb/industry/<行业>.json（当前 bags.json）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { invalidatePlaybookCache } from './kb.js';
import { verifiedFaq, cards } from './reception-knowledge.js';
import { receptionManage } from './reception-manage.js';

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

function buildReceptionSections(reception) {
  const groups = new Map();
  for (const m of reception.methods || []) {
    if (!groups.has(m.scope)) groups.set(m.scope, []);
    groups.get(m.scope).push(m);
  }
  const out = [];
  for (const [scope, rows] of groups) {
    const scopeLabel = rows[0]?.scopeLabel || scope;
    const label = `${scopeLabel}${scopeLabel.endsWith('销售') ? '方法' : '销售方法'}`;
    const items = rows.map((m, i) => {
      const status = m.status === 'approved' ? 'approved' : (m.status === 'draft' ? 'draft' : 'base');
      const text = status === 'approved' ? m.text : (m.active?.text || m.base);
      return {
        i, format: 'method', text,
        meta: [m.source ? '依据：' + m.source : '', m.reviewer ? '核准：' + m.reviewer : ''].filter(Boolean).join(' · ') || '可直接编辑调整，启用后下一条回复生效',
        hash: itemHash({ id: m.id, text, status, source: m.source || '', reviewer: m.reviewer || '' }),
        method: {
          id: m.id, label: m.label || m.id, scope: m.scope, scopeLabel: m.scopeLabel || '',
          status, text: m.text || '', base: m.base || '', activeText: m.active?.text || '',
          source: m.source || '', reviewer: m.reviewer || '', updatedAt: m.updatedAt || '',
          currentText: text,
        },
      };
    });
    out.push({
      id: `method.${scope}`, library: 'method', section: scope, source: 'method', sourceLabel: '销售方法',
      group: `method.${scope}`, label, count: items.length, items, editable: true,
    });
  }
  return out;
}

function buildUnifiedData(pb, ind, generalSections, industrySections) {
  let reception = { methods: [], faq: [], hash: '' };
  try { reception = receptionManage(cards, verifiedFaq('MOQ sample price deliver payment logo factory catalog', true)); } catch {}
  const methodSections = buildReceptionSections(reception);
  const policyItems = (reception.faq || []).map((f, i) => ({ i, format: 'policy', text: f.a, meta: `核准政策 · ${f.id}`, hash: itemHash(f) }));
  const policySection = {
    id: 'policy.policies', library: 'policy', section: 'policies', source: 'method', sourceLabel: '核准政策',
    group: 'policy', label: '核准政策（只读）', count: policyItems.length, items: policyItems, readonly: true,
  };
  const gSections = generalSections.map((s) => ({
    ...s, id: `general.${s.id}`, library: 'general', section: s.id, source: 'general', sourceLabel: '通用知识库', group: 'general',
  }));
  const iSections = industrySections.map((s) => ({
    ...s, id: `industry.${s.id}`, library: 'industry', section: s.id, source: 'industry', sourceLabel: `${ind.name || '箱包'}行业库`, group: 'industry',
  }));
  const notesSection = {
    id: 'notes.supplement', library: 'notes', section: 'notes', source: 'notes', sourceLabel: '补充资料',
    group: 'notes', label: '补充资料与提示词', count: 2, items: [], special: 'notes',
  };
  const sections = [...methodSections, policySection, ...gSections, ...iSections, notesSection];
  const updatedAt = [pb.updatedAt, ind.updatedAt].filter(Boolean).sort().pop() || '';
  return {
    id: 'unified', name: '融合知识库', version: [pb.version, ind.version].filter(Boolean).join(' / '),
    updatedAt, count: sections.reduce((n, s) => n + (s.special === 'notes' ? 0 : s.count || 0), 0),
    methodCount: methodSections.reduce((n, s) => n + s.count, 0),
    policyCount: policySection.count,
    generalCount: gSections.reduce((n, s) => n + s.count, 0),
    industryCount: iSections.reduce((n, s) => n + s.count, 0),
    receptionHash: reception.hash || '', sections,
  };
}

/** 网页知识库页初始数据：通用库 + 当前行业库全部分类与条目；unified 为融合后的单一知识库视图 */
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
    unified: buildUnifiedData(pb, ind, generalSections, industrySections),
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

// ---------- 产品库（独立页面）：按行业维护推荐方式 + 网页推荐资料 + 图片推荐资料 ----------
const PRODUCTS_FILE = process.env.WSAI_PRODUCTS_FILE || path.join(ROOT, 'data', 'kb', 'products.json');
const PRODUCT_TYPES = ['web', 'image'];
const PRODUCT_MODES = ['web', 'image'];
const MAX_PRODUCT_ITEMS = 500;

function productId(prefix = 'p') {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

/** 首次使用且 products.json 不存在时，从 kb.json 的品类与实拍样本自动生成初始产品库 */
function seedProductLibrary() {
  const kb = readJson(path.join(ROOT, 'data', 'kb', 'kb.json'), {}) || {};
  const base = String(kb.siteInfo?.base || 'https://orientcarry.com').replace(/\/+$/, '');
  const industryKey = activeIndustryKey();
  const cats = Array.isArray(kb.categories) ? kb.categories : [];
  const web = [{ id: productId('w'), title: '官网产品总目录', url: `${base}/en/products`, desc: '全品类目录入口，适合首次发目录/客户自己逛', tags: '目录' }];
  const images = [];
  for (const c of cats) {
    if (!c || !c.slug) continue;
    web.push({
      id: productId('w'),
      title: `${c.name || c.slug} 分类页`,
      url: `${base}/en/c/${c.slug}`,
      desc: `${c.count || 0} 款产品 · 官网分类页，可直接发客户`,
      tags: c.slug,
    });
    for (const s of (Array.isArray(c.samples) ? c.samples : []).slice(0, 6)) {
      if (!s || !s.img) continue;
      images.push({
        id: productId('m'),
        title: String(s.t || s.sku || c.name || '产品实拍').slice(0, 180),
        url: String(s.img),
        desc: [s.sku, c.name, (s.colors || []).slice(0, 3).join('/')].filter(Boolean).join(' · ').slice(0, 300),
        tags: [c.slug, s.sku].filter(Boolean).join(' '),
      });
    }
  }
  return {
    version: '2026-12-23-v1',
    updatedAt: bjMinute(),
    activeIndustry: industryKey,
    industries: [{
      id: industryKey,
      name: `${String(kb.siteInfo?.brand || '箱包')}（${industryKey}）`,
      mode: 'web',
      desc: '网页目录 + 实拍图片双推荐资料；可自由切换当前推荐方式',
      web,
      images,
    }],
  };
}

function normalizeProductLibrary(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.industries) || !raw.industries.length) return null;
  const cleanItem = (it, type) => {
    if (!it || typeof it !== 'object') return null;
    const url = String(it.url || '').trim();
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return null;
    return {
      id: String(it.id || productId(type === 'web' ? 'w' : 'm')),
      title: String(it.title || '').trim().slice(0, 200),
      url: url.slice(0, 1000),
      desc: String(it.desc || it.caption || '').trim().slice(0, 600),
      tags: String(it.tags || '').trim().slice(0, 160),
    };
  };
  const industries = raw.industries.map((ind) => {
    if (!ind || typeof ind !== 'object') return null;
    const id = String(ind.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
    if (!id) return null;
    return {
      id,
      name: String(ind.name || id).trim().slice(0, 80) || id,
      mode: PRODUCT_MODES.includes(ind.mode) ? ind.mode : 'web',
      desc: String(ind.desc || '').trim().slice(0, 300),
      web: (Array.isArray(ind.web) ? ind.web : []).map((x) => cleanItem(x, 'web')).filter(Boolean),
      images: (Array.isArray(ind.images) ? ind.images : []).map((x) => cleanItem(x, 'image')).filter(Boolean),
    };
  }).filter(Boolean);
  if (!industries.length) return null;
  const active = industries.some((x) => x.id === raw.activeIndustry) ? raw.activeIndustry : industries[0].id;
  return {
    version: String(raw.version || '2026-12-23-v1'),
    updatedAt: String(raw.updatedAt || ''),
    activeIndustry: active,
    industries,
  };
}

function loadProductLibrary() {
  const raw = readJson(PRODUCTS_FILE, null);
  const normalized = normalizeProductLibrary(raw);
  if (normalized) return normalized;
  return normalizeProductLibrary(seedProductLibrary());
}

export function getProductLibraryData() {
  const doc = loadProductLibrary();
  return { ok: true, generatedAt: bjMinute(), file: path.basename(PRODUCTS_FILE), ...doc };
}

function cleanProductUrl(raw, label = '链接') {
  const url = String(raw ?? '').trim();
  if (!url) throw new Error(`${label}不能为空`);
  if (url.length > 1000) throw new Error(`${label}过长`);
  if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new Error(`${label}需以 http:// 或 https:// 开头`);
  return url;
}

function cleanProductItem(input, type) {
  if (!PRODUCT_TYPES.includes(type)) throw new Error('推荐资料类型不合法');
  const title = String(input.title ?? '').trim();
  const url = cleanProductUrl(input.url, type === 'web' ? '网页链接' : '图片链接');
  const desc = String(input.desc ?? input.caption ?? '').trim();
  const tags = String(input.tags ?? '').trim();
  if (!title) throw new Error('标题不能为空');
  if (title.length > 200) throw new Error('标题最多 200 字');
  if (desc.length > 600) throw new Error('说明最多 600 字');
  if (tags.length > 160) throw new Error('分类/标签最多 160 字');
  return { title, url, desc, tags };
}

/**
 * 产品库增删改：行业维护 / 推荐方式切换 / 网页推荐资料与图片推荐资料 CRUD
 */
export function mutateProductLibrary(input = {}) {
  const action = String(input.action || '');
  const doc = loadProductLibrary();
  const now = Date.now();
  const at = bjMinute(now);
  const findInd = (id) => {
    const ind = doc.industries.find((x) => x.id === String(id || ''));
    if (!ind) { const e = new Error('行业不存在，请刷新后重试'); e.status = 404; throw e; }
    return ind;
  };
  if (action === 'active') {
    const ind = findInd(input.id);
    doc.activeIndustry = ind.id;
  } else if (action === 'industry-add') {
    const name = String(input.name ?? '').trim();
    if (!name) throw new Error('行业名称不能为空');
    if (name.length > 80) throw new Error('行业名称最多 80 字');
    if (doc.industries.length >= 30) throw new Error('行业数量已达上限');
    let id = String(input.id ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!id) id = `industry_${now.toString(36)}`;
    if (doc.industries.some((x) => x.id === id)) throw new Error('行业 ID 已存在，请换一个');
    doc.industries.push({
      id, name,
      mode: PRODUCT_MODES.includes(input.mode) ? input.mode : 'web',
      desc: String(input.desc ?? '').trim().slice(0, 300),
      web: [], images: [],
    });
    doc.activeIndustry = id;
  } else if (action === 'industry-update') {
    const ind = findInd(input.id);
    if (input.name !== undefined) {
      const name = String(input.name).trim();
      if (!name) throw new Error('行业名称不能为空');
      if (name.length > 80) throw new Error('行业名称最多 80 字');
      ind.name = name;
    }
    if (input.mode !== undefined) {
      if (!PRODUCT_MODES.includes(input.mode)) throw new Error('推荐方式只能是网页推荐或图片推荐');
      ind.mode = input.mode;
    }
    if (input.desc !== undefined) ind.desc = String(input.desc).trim().slice(0, 300);
  } else if (action === 'industry-delete') {
    if (doc.industries.length <= 1) throw new Error('至少保留 1 个行业');
    const ind = findInd(input.id);
    doc.industries = doc.industries.filter((x) => x.id !== ind.id);
    if (doc.activeIndustry === ind.id) doc.activeIndustry = doc.industries[0].id;
  } else if (action === 'item-add' || action === 'item-update' || action === 'item-delete') {
    const ind = findInd(input.industryId);
    const type = String(input.type || '');
    if (!PRODUCT_TYPES.includes(type)) throw new Error('推荐资料类型不合法');
    const field = type === 'web' ? 'web' : 'images';
    const arr = ind[field];
    if (action === 'item-add') {
      if (arr.length >= MAX_PRODUCT_ITEMS) throw new Error('该行业资料数量已达上限');
      const item = { id: productId(type === 'web' ? 'w' : 'm'), ...cleanProductItem(input, type) };
      arr.push(item);
    } else {
      const idx = arr.findIndex((x) => x.id === String(input.itemId || ''));
      if (idx < 0) throw new Error('资料不存在，请刷新后重试');
      if (action === 'item-delete') arr.splice(idx, 1);
      else arr[idx] = { ...arr[idx], ...cleanProductItem(input, type) };
    }
  } else {
    throw new Error('操作类型不合法');
  }
  doc.updatedAt = at;
  backupBeforeWrite(PRODUCTS_FILE, 'products');
  writeJsonAtomic(PRODUCTS_FILE, doc);
  return { ok: true, action, updatedAt: at, ...getProductLibraryData() };
}

export const _kbFiles = { playbookFile: PLAYBOOK_FILE, industryFile, productsFile: PRODUCTS_FILE };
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
  if (lib === 'unified') {
    const pb = loadGeneralRaw();
    const ind = loadIndustryRaw();
    const unified = buildUnifiedData(pb, ind, buildGeneralSections(pb), buildIndustrySections(ind));
    if (!sec) {
      let reception = null;
      try { reception = receptionManage(cards, verifiedFaq('MOQ sample price deliver payment logo factory catalog', true)); } catch {}
      return {
        filename: `融合知识库_${stamp}.json`,
        data: {
          library: 'unified', libraryName: '融合知识库', exportedAt: new Date().toISOString(),
          versions: { general: pb.version || '', industry: ind.version || '' },
          general: { id: 'general', name: '通用知识库', sections: buildGeneralSections(pb), raw: pb },
          industry: { id: 'industry', name: `行业知识库（${ind.name || ind.industry || activeIndustryKey()}）`, sections: buildIndustrySections(ind), raw: ind },
          methods: (reception?.methods || []).map((m) => ({ id: m.id, label: m.label, scope: m.scope, scopeLabel: m.scopeLabel, status: m.status || 'base', text: m.status === 'approved' ? m.text : (m.active?.text || m.base), source: m.source || '', reviewer: m.reviewer || '', updatedAt: m.updatedAt || '' })),
          policies: reception?.faq || [],
          unified: { count: unified.count, sections: unified.sections.map((s) => ({ id: s.id, label: s.label, sourceLabel: s.sourceLabel, count: s.count })) },
        },
      };
    }
    const dot = sec.indexOf('.');
    const src = dot > 0 ? sec.slice(0, dot) : '';
    const sub = dot > 0 ? sec.slice(dot + 1) : '';
    if (src === 'general' || src === 'industry') return exportKbDownload(src, sub);
    if (src === 'method') {
      let reception = { methods: [] };
      try { reception = receptionManage(cards, verifiedFaq('MOQ sample price deliver payment logo factory catalog', true)); } catch {}
      const rows = (reception.methods || []).filter((m) => m.scope === sub);
      return {
        filename: `销售方法_${safeName(sub)}_${rows.length}条_${stamp}.json`,
        data: { library: 'method', scope: sub, exportedAt: new Date().toISOString(), items: rows.map((m) => ({ id: m.id, label: m.label, status: m.status || 'base', text: m.status === 'approved' ? m.text : (m.active?.text || m.base), base: m.base, source: m.source || '', reviewer: m.reviewer || '' })) },
      };
    }
    if (src === 'policy') {
      let reception = { faq: [] };
      try { reception = receptionManage(cards, verifiedFaq('MOQ sample price deliver payment logo factory catalog', true)); } catch {}
      return { filename: `核准政策_${reception.faq?.length || 0}条_${stamp}.json`, data: { library: 'policy', exportedAt: new Date().toISOString(), items: reception.faq || [] } };
    }
    throw new Error('知识库分类不存在');
  }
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