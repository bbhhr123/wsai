// 对话存档 + 复盘规则入库（由 MainAgent 亲自复盘，不调用任何站内 LLM / GLM）
// 流程：命令行收集未保存聊天 → 按客户会话归档（SQLite + data/chat_archive/*.json）
//      → MainAgent 读取记录并分析 → 用 --apply-review 导入规则 → 写入 sales_playbook.json 的 review_rules → 后续回复优先遵守
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ROOT } from './config.js';
import * as db from './db.js';

const PLAYBOOK_FILE = process.env.WSAI_PLAYBOOK_FILE || path.join(ROOT, 'data', 'kb', 'sales_playbook.json');
const ARCHIVE_DIR = path.join(DATA_DIR, 'chat_archive');
const REVIEW_DIR = path.join(DATA_DIR, 'kb', 'reviews');
const MAX_REVIEW_RULES = 120;
const MAX_INDUSTRY_REVIEW_RULES = 120;

function activeIndustryKey() {
  return String(process.env.WSAI_INDUSTRY || 'bags').toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'bags';
}

/** 行业技能库文件：与通用销售库 sales_playbook.json 分开保存，换行业只替换行业文件 */
export function industryPlaybookFile(key = '') {
  const k = key || activeIndustryKey();
  if (process.env.WSAI_INDUSTRY_FILE && (!key || k === activeIndustryKey())) return process.env.WSAI_INDUSTRY_FILE;
  return path.join(ROOT, 'data', 'kb', 'industry', `${k}.json`);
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

function shortTime(ts) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(Number(ts) || 0));
    return `${parts.find((p) => p.type === 'hour')?.value || '00'}:${parts.find((p) => p.type === 'minute')?.value || '00'}`;
  } catch { return ''; }
}

function safeFileName(s) {
  return String(s || '').replace(/[^0-9A-Za-z_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 70) || 'chat';
}

function writeJsonFile(file, obj) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    try { fs.renameSync(tmp, file); } catch { fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8'); try { fs.unlinkSync(tmp); } catch {} }
    return true;
  } catch (e) {
    console.warn('[review] 写文件失败', file, e.message);
    return false;
  }
}

function loadPlaybookRaw() {
  try { return JSON.parse(fs.readFileSync(PLAYBOOK_FILE, 'utf8')); }
  catch { return { version: '', updatedAt: '', review_rules: [] }; }
}

function savePlaybookRaw(pb) {
  try { fs.mkdirSync(path.dirname(PLAYBOOK_FILE), { recursive: true }); } catch {}
  const tmp = `${PLAYBOOK_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(pb, null, 2), 'utf8');
  try { fs.renameSync(tmp, PLAYBOOK_FILE); }
  catch { fs.writeFileSync(PLAYBOOK_FILE, JSON.stringify(pb, null, 2), 'utf8'); try { fs.unlinkSync(tmp); } catch {} }
}

function loadIndustryRaw() {
  const file = industryPlaybookFile();
  try {
    const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!obj || typeof obj !== 'object') throw new Error('bad industry file');
    if (!Array.isArray(obj.review_rules)) obj.review_rules = [];
    return obj;
  } catch {
    const k = activeIndustryKey();
    return {
      industry: k,
      name: k === 'bags' ? '箱包' : k,
      version: '',
      updatedAt: '',
      glossary: [],
      dialogue_tips: [],
      product_card_policy: [],
      review_rules: [],
    };
  }
}

function saveIndustryRaw(ind) {
  const file = industryPlaybookFile();
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch {}
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(ind, null, 2), 'utf8');
  try { fs.renameSync(tmp, file); }
  catch { fs.writeFileSync(file, JSON.stringify(ind, null, 2), 'utf8'); try { fs.unlinkSync(tmp); } catch {} }
}

function normalizeTranscript(m) {
  return {
    id: String(m.id || ''),
    dir: m.dir === 'in' ? 'in' : 'out',
    sender: String(m.sender || ''),
    type: String(m.type || 'text'),
    text: String(m.text || ''),
    translated: String(m.translated || ''),
    media: m.media ? String(m.media).slice(0, 500) : '',
    ts: Number(m.ts) || 0,
    ack: Number(m.ack) || 0,
  };
}

/** 收集未保存（或保存后有新消息）的客户会话，按对话保存快照 */
export function collectUnsavedChats({ limit = 200 } = {}) {
  const cap = Math.max(1, Math.min(300, Number(limit) || 200));
  const pending = db.listUnsavedChats(cap + 1);
  const todo = pending.slice(0, cap);
  const saved = [];
  const now = Date.now();
  for (const item of todo) {
    try {
      const msgs = db.getMessages(item.jid, 500);
      if (!msgs.length) continue;
      const transcript = msgs.map(normalizeTranscript);
      const last = msgs[msgs.length - 1];
      const safe = safeFileName(`${item.code || 'C'}_${item.jid}`);
      const file = path.join(ARCHIVE_DIR, `${safe}.json`);
      const archiveDoc = {
        jid: item.jid,
        code: item.code || '',
        name: item.name || '',
        country: item.country || '',
        phone: item.phone || '',
        savedAt: now,
        savedAtBj: bjMinute(now),
        lastTs: Number(last.ts) || 0,
        lastMessageId: String(last.id || ''),
        messageCount: msgs.length,
        messages: transcript,
      };
      writeJsonFile(file, archiveDoc);
      db.saveChatArchive({
        jid: item.jid,
        contact_code: item.code || '',
        contact_name: item.name || '',
        saved_at: now,
        last_ts: Number(last.ts) || 0,
        last_message_id: String(last.id || ''),
        last_count: Number(item.message_count) || msgs.length,
        transcript_json: JSON.stringify(transcript),
        file_path: file,
      });
      saved.push({ jid: item.jid, customer: item.name || item.code || item.jid, messages: msgs.length, file });
    } catch (e) {
      console.warn('[review] 保存会话失败', item.jid, e.message);
    }
  }
  return { collected: saved.length, saved, hasMoreUnsaved: pending.length > cap, remainingAfterCollect: db.listUnsavedChats(500).length };
}

/** 把归档聊天记录格式化成 MainAgent 可读的文本（给 --list-pending 用） */
export function formatTranscript(transcriptJson, maxChars = 4200) {
  let arr = [];
  try { arr = typeof transcriptJson === 'string' ? JSON.parse(transcriptJson) : transcriptJson; } catch {}
  if (!Array.isArray(arr)) return '';
  const lines = [];
  for (const m of arr) {
    if (!m) continue;
    const t = String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 340);
    const tr = String(m.translated || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (!t && !m.media && m.type === 'text') continue;
    const label = m.sender === 'ai' ? 'AI销售' : m.sender === 'human' ? '人工' : m.dir === 'in' ? '客户' : (m.sender === 'sys' ? '系统' : '外发');
    let line = `[${shortTime(m.ts)}] ${label}: ${t || `[${m.type || 'media'}]`}`;
    if (m.type && m.type !== 'text' && t) line += ` [${m.type}]`;
    if (tr && tr !== t && (m.sender === 'ai' || m.sender === 'human' || m.dir === 'in')) line += ` （译文：${tr}）`;
    lines.push(line);
  }
  const kept = [];
  let len = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (len + l.length + 1 > maxChars) break;
    kept.push(l);
    len += l.length + 1;
  }
  kept.reverse();
  return kept.join('\n');
}

/** 取待复盘的归档会话文本，供 MainAgent 亲自阅读复盘 */
export function getPendingReviewTranscripts({ limit = 3, maxChars = 4200 } = {}) {
  const cap = Math.max(1, Math.min(20, Number(limit) || 3));
  const rows = db.listChatsPendingReview(cap);
  return rows.map((a) => ({
    jid: a.jid,
    customer: a.contact_name || a.contact_code || a.jid,
    code: a.contact_code || '',
    messageCount: a.last_count || 0,
    lastTs: a.last_ts || 0,
    lastTimeBj: a.last_ts ? bjMinute(a.last_ts) : '',
    transcript: formatTranscript(a.transcript_json, Math.max(800, Math.min(8000, Number(maxChars) || 4200))),
  }));
}

/**
 * 复盘规则安全过滤：防止规则与公司红线冲突（AI 绝不报价/不承诺交期/不收定金/不免费样品/一次最多2张卡片）
 * 返回空字符串表示该规则必须丢弃
 */
export function sanitizeRuleForKb(raw) {
  let r = String(raw || '').replace(/\s+/g, ' ').trim();
  if (r.length < 6) return '';
  // 先去掉括号里的“含价格区间/含报价”等副说明（保留“发产品卡片含名称”这类有效规则），再检查是否越权
  const pre = r.replace(/[（(][^）)]*(?:价格|报价)[^）)]*[）)]/g, '');
  const FORBIDDEN = /价格区间|报价区间|给出[^。；，]{0,12}(?:价格|报价)|给客户[^。；，]{0,8}(?:价格|报价)|(?:先|直接|立即|主动)[^。；，]{0,12}(?:给|报)[^。；，]{0,6}(?:价格|报价)|标注币种|承诺[^。；，]{0,10}(?:交期|发货期|免费样品|免费寄样)|接受定金|收定金|定金|deposit|price\s*range|quote\s+(?:the\s+)?price|\bFOB\b[^。；，]{0,8}(?:报价|\$|USD|RMB|CNY)|\b(?:CIF|DDP|EXW)\b[^。；，]{0,8}(?:报价|价格)/i;
  if (FORBIDDEN.test(pre)) return '';
  r = pre;
  // 卡片数量与系统能力对齐：禁止每品类各发，其余 1~3 张改为最多 1~2 张真实产品卡片
  if (/每个?品类各发|每类各发/.test(r)) return '';
  r = r.replace(/(\d+)\s*[~-–]\s*(\d+)\s*(张|个)([^。；]{0,10}卡片)/g, (m, a, b, u, tail) => `${Math.min(2, Number(a) || 1)}~2${u}${tail}`);
  r = r.replace(/[（(]\s*[）)]/g, '').replace(/\s{2,}/g, ' ').replace(/^[，,。；;、\s]+|[，,、\s]+$/g, '').trim().slice(0, 180);
  if (r.length < 6) return '';
  return r;
}

function sanitizeIssue(it) {
  if (!it || typeof it !== 'object') return null;
  const rule = sanitizeRuleForKb(it.rule);
  if (!rule) return null;
  const scope = (it.scope === 'industry' || it.industry) ? 'industry' : 'general';
  return {
    type: String(it.type || 'other').slice(0, 30),
    severity: ['high', 'medium', 'low'].includes(it.severity) ? it.severity : 'medium',
    excerpt: String(it.excerpt || '').replace(/\s+/g, ' ').trim().slice(0, 140),
    why: String(it.why || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    rule,
    scope,
  };
}

function ruleKey(s) {
  return String(s || '').toLowerCase().replace(/[\s，。；;：:,.!?！？"'“”‘’()（）\-—_/\\]+/g, '');
}
function bigrams(s) {
  const m = new Map();
  for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); }
  return m;
}
function ruleSimilar(a, b) {
  const ka = ruleKey(a), kb = ruleKey(b);
  if (!ka || !kb) return false;
  if (ka === kb || (ka.length >= 12 && kb.length >= 12 && (ka.includes(kb) || kb.includes(ka)))) return true;
  if (ka.length < 8 || kb.length < 8) return false;
  const ma = bigrams(ka), mb = bigrams(kb);
  let inter = 0;
  for (const [g, n] of ma) inter += Math.min(n, mb.get(g) || 0);
  const sim = (2 * inter) / Math.max(1, (ka.length - 1) + (kb.length - 1));
  return sim >= 0.68;
}
function hasSimilarRule(rule, existing) {
  for (const e of existing) {
    const txt = typeof e === 'string' ? e : e && e.rule;
    if (txt && ruleSimilar(rule, txt)) return true;
  }
  return false;
}

function findArchive(jid, customer) {
  let arch = jid ? db.getArchive(String(jid)) : null;
  if (!arch && customer) arch = db.findChatArchiveByName(String(customer));
  return arch || null;
}

/**
 * 导入 MainAgent 亲自复盘的规则（不调用任何模型）
 * 两类分开保存：
 *  - 通用销售/谈判规则 → sales_playbook.json 的 review_rules（scope=general）
 *  - 行业技巧/术语/对话话术 → data/kb/industry/<行业>.json 的 review_rules（scope=industry, industry=bags...）
 * payload: {
 *   reviews: [{ jid?, customer?, score?, summary?, issues: [{type,severity,excerpt,why,rule,scope?}] }],
 *   general_rules?: [string], industry_rules?: [string|{rule,...}], global_rules?: [string]（兼容旧字段，按通用规则处理）
 * }
 */
export function applyAgentReview(payload = {}, { reviewer = 'MainAgent' } = {}) {
  const rawReviews = Array.isArray(payload.reviews) ? payload.reviews : [];
  const generalInput = [
    ...(Array.isArray(payload.general_rules) ? payload.general_rules : []),
    ...(Array.isArray(payload.global_rules) ? payload.global_rules : []),
  ];
  const industryInput = Array.isArray(payload.industry_rules) ? payload.industry_rules : [];
  if (!rawReviews.length && !generalInput.length && !industryInput.length) throw new Error('复盘内容为空：需要 reviews、general_rules 或 industry_rules');

  const now = Date.now();
  const at = bjMinute(now);
  const pbNow = loadPlaybookRaw();
  if (!Array.isArray(pbNow.review_rules)) pbNow.review_rules = [];
  const indNow = loadIndustryRaw();
  if (!Array.isArray(indNow.review_rules)) indNow.review_rules = [];
  if (!indNow.industry) indNow.industry = activeIndustryKey();
  if (!indNow.name && indNow.industry === 'bags') indNow.name = '箱包';

  const generalTexts = pbNow.review_rules.map((x) => (typeof x === 'string' ? x : x && x.rule)).filter(Boolean);
  const industryTexts = indNow.review_rules.map((x) => (typeof x === 'string' ? x : x && x.rule)).filter(Boolean);
  const addedGeneral = [];
  const addedIndustry = [];
  const skippedRules = [];
  let industryTouched = false;

  const addRule = (rule, meta, scope = 'general') => {
    const clean = sanitizeRuleForKb(rule);
    if (!clean) { skippedRules.push(String(rule || '').slice(0, 120)); return false; }
    const texts = scope === 'industry' ? industryTexts : generalTexts;
    if (hasSimilarRule(clean, texts)) { skippedRules.push(clean); return false; }
    texts.push(clean);
    const isIndustry = scope === 'industry';
    const arr = isIndustry ? indNow.review_rules : pbNow.review_rules;
    const entry = {
      id: `rv_${now}_${isIndustry ? 'ind' : 'gen'}_${arr.length + 1}`,
      ts: now,
      createdAt: at,
      source: 'main_agent_review',
      reviewer,
      scope: isIndustry ? 'industry' : 'general',
      ...(isIndustry ? { industry: indNow.industry || activeIndustryKey() } : {}),
      ...meta,
      rule: clean,
    };
    arr.push(entry);
    const out = { ...meta, scope: entry.scope, ...(isIndustry ? { industry: entry.industry } : {}), rule: clean };
    (isIndustry ? addedIndustry : addedGeneral).push(out);
    if (isIndustry) industryTouched = true;
    return true;
  };

  const reviewsOut = [];
  for (const r of rawReviews) {
    if (!r || typeof r !== 'object') continue;
    const arch = findArchive(r.jid, r.customer);
    const issues = (Array.isArray(r.issues) ? r.issues : []).map(sanitizeIssue).filter(Boolean).slice(0, 8);
    let rulesAddedHere = 0;
    let generalHere = 0;
    let industryHere = 0;
    for (const it of issues) {
      const scope = it.scope === 'industry' ? 'industry' : 'general';
      const ok = addRule(it.rule, {
        customer: (arch && arch.contact_name) || r.customer || '',
        jid: (arch && arch.jid) || r.jid || '',
        type: it.type, severity: it.severity, excerpt: it.excerpt, why: it.why,
      }, scope);
      if (ok) { rulesAddedHere++; if (scope === 'industry') industryHere++; else generalHere++; }
    }
    const cleanReview = {
      jid: (arch && arch.jid) || String(r.jid || ''),
      customer: (arch && arch.contact_name) || String(r.customer || ''),
      score: Number.isFinite(Number(r.score)) ? Math.max(0, Math.min(100, Number(r.score))) : null,
      summary: String(r.summary || '').trim().slice(0, 200),
      issues,
      rulesAdded: rulesAddedHere,
      generalRulesAdded: generalHere,
      industryRulesAdded: industryHere,
      reviewer,
      reviewedAt: at,
    };
    reviewsOut.push(cleanReview);
    if (arch) {
      db.markChatReviewed(arch.jid, {
        last_message_id: arch.last_message_id,
        review_json: JSON.stringify(cleanReview).slice(0, 30000),
        issue_count: issues.length,
        rules_added: rulesAddedHere,
      });
    }
  }

  // 通用规则（跨会话）→ 通用销售谈判库
  for (const g of generalInput) {
    if (typeof g !== 'string') continue;
    addRule(g, { customer: '全部会话', type: 'global', severity: 'medium', excerpt: '', why: '跨会话通用复盘规则' }, 'general');
  }
  // 行业规则 → 当前行业技能库
  for (const item of industryInput) {
    const src = typeof item === 'string' ? { rule: item } : (item && typeof item === 'object' ? item : null);
    if (!src || typeof src.rule !== 'string') continue;
    addRule(src.rule, {
      customer: '全部会话（行业）',
      type: String(src.type || 'industry_rule').slice(0, 30),
      severity: ['high', 'medium', 'low'].includes(src.severity) ? src.severity : 'medium',
      excerpt: String(src.excerpt || '').slice(0, 140),
      why: String(src.why || '跨会话行业技巧/术语/对话话术').slice(0, 200),
    }, 'industry');
  }

  if (pbNow.review_rules.length > MAX_REVIEW_RULES) pbNow.review_rules = pbNow.review_rules.slice(-MAX_REVIEW_RULES);
  if (indNow.review_rules.length > MAX_INDUSTRY_REVIEW_RULES) indNow.review_rules = indNow.review_rules.slice(-MAX_INDUSTRY_REVIEW_RULES);
  const rulesAdded = addedGeneral.length + addedIndustry.length;
  pbNow.updatedAt = at;
  pbNow.reviewStats = {
    ...(pbNow.reviewStats || {}),
    lastReviewAt: at,
    lastReviewTs: now,
    lastReviewer: reviewer,
    totalRuns: (Number((pbNow.reviewStats || {}).totalRuns) || 0) + 1,
    lastReviewedChats: reviewsOut.length,
    lastRulesAdded: rulesAdded,
    lastGeneralRulesAdded: addedGeneral.length,
    lastIndustryRulesAdded: addedIndustry.length,
    totalRules: pbNow.review_rules.length + indNow.review_rules.length,
    generalRules: pbNow.review_rules.length,
    industryRules: indNow.review_rules.length,
  };
  if (Array.isArray(pbNow.sources)) {
    pbNow.sources = pbNow.sources.filter((s) => !String(s || '').startsWith('对话复盘 '));
    pbNow.sources.push(`对话复盘 ${at}：${reviewer} 复盘 ${reviewsOut.length} 个会话，新增通用销售规则 ${addedGeneral.length} 条（sales_playbook.json）+ ${indNow.name || indNow.industry} 行业规则 ${addedIndustry.length} 条（industry/${indNow.industry || activeIndustryKey()}.json），后续回复优先遵守`);
    if (pbNow.sources.length > 30) pbNow.sources = pbNow.sources.slice(-30);
  }
  savePlaybookRaw(pbNow);
  if (industryTouched) {
    indNow.updatedAt = at;
    saveIndustryRaw(indNow);
  }

  const report = {
    at, reviewer, reviewed: reviewsOut.length,
    rulesAdded, generalRulesAdded: addedGeneral.length, industryRulesAdded: addedIndustry.length,
    addedRules: [...addedGeneral, ...addedIndustry], addedGeneral, addedIndustry, skippedRules, reviews: reviewsOut,
  };
  writeJsonFile(path.join(REVIEW_DIR, `review-${at.replace(/[-: ]/g, '')}-${now}.json`), report);
  const stats = db.chatArchiveStats();
  return {
    ok: true,
    at,
    reviewer,
    reviewed: reviewsOut.length,
    rulesAdded,
    generalRulesAdded: addedGeneral.length,
    industryRulesAdded: addedIndustry.length,
    addedRules: report.addedRules,
    skippedRules,
    reviews: reviewsOut,
    totalReviewRules: pbNow.review_rules.length + indNow.review_rules.length,
    generalReviewRules: pbNow.review_rules.length,
    industryReviewRules: indNow.review_rules.length,
    industry: { key: indNow.industry || activeIndustryKey(), name: indNow.name || '', updatedAt: indNow.updatedAt || '' },
    pendingReviews: stats.pendingReviews,
    archivedChats: stats.archivedChats,
    reviewedChats: stats.reviewedChats,
    kbUpdatedAt: at,
    kbVersion: pbNow.version || '',
  };
}

/** 清洗已有复盘规则（通用库+行业库都清洗，过滤越权/去重）；all=true 时两库全部清空（用于清除站内模型旧规则） */
export function cleanReviewRules({ all = false, reviewer = 'MainAgent' } = {}) {
  const now = Date.now();
  const at = bjMinute(now);
  const pb = loadPlaybookRaw();
  if (!Array.isArray(pb.review_rules)) pb.review_rules = [];
  const ind = loadIndustryRaw();
  if (!Array.isArray(ind.review_rules)) ind.review_rules = [];

  const cleanList = (arr) => {
    const kept = [];
    const removed = [];
    if (all) {
      for (const x of arr) removed.push(typeof x === 'string' ? x : x && x.rule);
      return { kept: [], removed };
    }
    const seen = [];
    for (const x of arr) {
      const src = typeof x === 'string' ? x : x && x.rule;
      const rule = sanitizeRuleForKb(src);
      if (!rule || hasSimilarRule(rule, seen)) { removed.push(src); continue; }
      seen.push(rule);
      kept.push(typeof x === 'string' ? { rule, source: 'legacy_review', reviewer, createdAt: at } : { ...x, rule });
    }
    return { kept, removed };
  };

  const g = cleanList(pb.review_rules);
  const i = cleanList(ind.review_rules);
  pb.review_rules = g.kept;
  ind.review_rules = i.kept;
  const removedCount = g.removed.length + i.removed.length;
  pb.updatedAt = at;
  pb.reviewStats = {
    ...(pb.reviewStats || {}),
    lastCleanedAt: at,
    totalRules: pb.review_rules.length + ind.review_rules.length,
    generalRules: pb.review_rules.length,
    industryRules: ind.review_rules.length,
  };
  if (removedCount || all) {
    if (Array.isArray(pb.sources)) {
      pb.sources = pb.sources.filter((s) => !String(s || '').startsWith('对话复盘清洗 '));
      pb.sources.push(`对话复盘清洗 ${at}：${reviewer} 清除 ${removedCount} 条站内模型旧规则/越权规则（通用 ${g.removed.length} + 行业 ${i.removed.length}），改由 MainAgent 亲自复盘回灌`);
      if (pb.sources.length > 30) pb.sources = pb.sources.slice(-30);
    }
    savePlaybookRaw(pb);
    if (i.removed.length || all) { ind.updatedAt = at; saveIndustryRaw(ind); }
  }
  return {
    ok: true,
    at,
    removed: removedCount,
    removedGeneral: g.removed.length,
    removedIndustry: i.removed.length,
    remaining: pb.review_rules.length + ind.review_rules.length,
    generalReviewRules: pb.review_rules.length,
    industryReviewRules: ind.review_rules.length,
    kbUpdatedAt: pb.updatedAt || '',
    kbVersion: pb.version || '',
  };
}

export function getReviewStatus() {
  const stats = db.chatArchiveStats();
  const pb = loadPlaybookRaw();
  const ind = loadIndustryRaw();
  let pendingChats = 0;
  try { pendingChats = db.listUnsavedChats(500).length; } catch {}
  const general = Array.isArray(pb.review_rules) ? pb.review_rules.length : 0;
  const industry = Array.isArray(ind.review_rules) ? ind.review_rules.length : 0;
  return {
    ...stats,
    pendingChats,
    totalReviewRules: general + industry,
    generalReviewRules: general,
    industryReviewRules: industry,
    industry: { key: ind.industry || activeIndustryKey(), name: ind.name || '', updatedAt: ind.updatedAt || '' },
    kbUpdatedAt: pb.updatedAt || '',
    kbVersion: pb.version || '',
    reviewStats: pb.reviewStats || null,
    lastSavedAtBj: stats.lastSavedAt ? bjMinute(stats.lastSavedAt) : '',
    lastReviewedAtBj: stats.lastReviewedAt ? bjMinute(stats.lastReviewedAt) : '',
    reviewer: 'MainAgent',
  };
}