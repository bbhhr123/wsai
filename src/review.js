// 对话存档 + AI 复盘 + 经验回灌知识库（规则式“对话训练”，不改模型权重）
// 流程：收集未保存聊天 → 按客户会话归档（SQLite + data/chat_archive/*.json）→ AI 复盘找问题 → 新规则写入 sales_playbook.json 的 review_rules → 后续 AI 回复/建议自动遵守
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ROOT } from './config.js';
import * as db from './db.js';
import { chat, extractJson } from './llm.js';

const PLAYBOOK_FILE = process.env.WSAI_PLAYBOOK_FILE || path.join(ROOT, 'data', 'kb', 'sales_playbook.json');
const ARCHIVE_DIR = path.join(DATA_DIR, 'chat_archive');
const REVIEW_DIR = path.join(DATA_DIR, 'kb', 'reviews');
const MAX_REVIEW_RULES = 120;

let reviewBusy = false;

export function isReviewBusy() { return reviewBusy; }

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

function formatTranscript(transcriptJson, maxChars = 3600) {
  let arr = [];
  try { arr = JSON.parse(transcriptJson); } catch {}
  if (!Array.isArray(arr)) return '';
  const lines = [];
  for (const m of arr) {
    if (!m) continue;
    const t = String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 320);
    const tr = String(m.translated || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (!t && !m.media && m.type === 'text') continue;
    const label = m.sender === 'ai' ? 'AI销售' : m.sender === 'human' ? '人工' : m.dir === 'in' ? '客户' : (m.sender === 'sys' ? '系统' : '外发');
    let line = `[${shortTime(m.ts)}] ${label}: ${t || `[${m.type || 'media'}]`}`;
    if (m.type && m.type !== 'text' && t) line += ` [${m.type}]`;
    if (tr && tr !== t && (m.sender === 'ai' || m.sender === 'human' || m.dir === 'in')) line += ` （译文：${tr}）`;
    lines.push(line);
  }
  // 从最近消息往前取，保证不超字符上限（保留上下文尾部）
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

const REVIEW_SYSTEM = `你是一名资深外贸销售总监 + AI 客服质检员。你要复盘 WhatsApp 外贸工作台里业务员（AI销售/人工）与客户的真实聊天记录，找出回复中的问题，并提炼成以后 AI 回复必须遵守的知识库规则。

只输出 JSON 对象，不要 markdown，不要解释。不要编造聊天里不存在的内容；excerpt 必须引用聊天原文片段（<=90 字）。

重点检查这些问题：
1. empty_promise 空口承诺：说 Here you go / Here are... / these two styles / Here's the style with photo / 发你链接 等，但没有真正给出链接、产品卡片或图片；
2. product_mismatch 产品不匹配：客户已给品类+数量、问 cheapest/lowest/budget，或说 show me / 看看接受推荐，却只空泛说款式、只给一个产品标题、没发 1~2 张真实产品图卡片；客户明确要 picture/photo 却只回文字；链接与品类不符、把分类目录当具体款；
3. repeat 重复盘问/复读：重复问客户已经给过的信息，或连续说同一句话，没换角度；
4. quote 报价问题：信息没确认就乱报价格/运费/交期，编造数字或链接；客户要报价/付款/物流账号却不转人工；报价单缺币种、贸易术语、数量、有效期等；
5. moq 起订量：客户提 sample/样品 还提 MOQ；客户数量已达标还说教 MOQ；数量未达标时应先给替代方案（混款/试单）而不是冷冰冰拒绝；
6. language 语言：出站不是客户语言、出站夹中文、翻译译文丢失或与正文不对应；
7. sales 销售谈判：没有推进下一步（没问关键问题/没给选择/没确认数量、目的港、贸易术语），语气机械、太长、缺价值；
8. handoff 转人工：客户明确要人工/信息齐全等应转人工却继续自动回复；
9. link 链接/事实：链接错、编造官网不存在的款号、承诺后没兑现；
10. other：其他明显影响成交或专业度的问题。

规则 rule 要求：通用、可执行、中文、<=120 字，针对“以后遇到类似情况怎么做”，避免只写某个客户名字或单个 SKU；优先写具体动作（先做什么、说什么、禁止什么）；规则里不要写具体价格、运费金额、交期天数（价格与交期以实时报价/业务员确认为准）。why 用一句中文说明原因。没有问题的会话 issues 必须是空数组。不要重复已有规则。

输出 JSON 格式：
{"reviews":[{"jid":"会话jid","customer":"客户名","score":0,"summary":"<=60字结论","issues":[{"type":"empty_promise","severity":"high","excerpt":"聊天原文片段","why":"问题原因","rule":"以后必须遵守的规则"}]}],"global_rules":["跨会话通用规则，可为空"]}`;

function findArchiveForReview(r, archives, used) {
  const jid = String(r && r.jid || '').trim();
  const name = String(r && r.customer || '').trim().toLowerCase();
  let hit = archives.find((a) => a.jid === jid && !used.has(a.jid));
  if (!hit && jid) {
    const num = jid.split('@')[0].replace(/\D/g, '');
    hit = archives.find((a) => num && String(a.jid).replace(/\D/g, '').includes(num) && !used.has(a.jid));
  }
  if (!hit && name) {
    hit = archives.find((a) => String(a.contact_name || '').trim().toLowerCase() === name && !used.has(a.jid))
      || archives.find((a) => String(a.contact_code || '').trim().toLowerCase() === name && !used.has(a.jid));
  }
  return hit || null;
}

function sanitizeIssue(it) {
  if (!it || typeof it !== 'object') return null;
  const rule = String(it.rule || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  if (rule.length < 6) return null;
  return {
    type: String(it.type || 'other').slice(0, 30),
    severity: ['high', 'medium', 'low'].includes(it.severity) ? it.severity : 'medium',
    excerpt: String(it.excerpt || '').replace(/\s+/g, ' ').trim().slice(0, 140),
    why: String(it.why || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    rule,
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

async function callReviewModel(messages, timeoutMs = 32000, maxTokens = 2400, llmFn = null) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const msgs = attempt === 0 ? messages : [
        ...messages,
        { role: 'user', content: '上一个输出不是合法 JSON。请只输出符合格式要求的合法 JSON 对象，不要 markdown，不要解释。' },
      ];
      const fn = typeof llmFn === 'function' ? llmFn : chat;
      const txt = await fn(msgs, { temperature: attempt === 0 ? 0.2 : 0.05, maxTokens, jsonMode: true, timeoutMs });
      const data = extractJson(txt);
      if (data && Array.isArray(data.reviews)) return data;
      lastErr = new Error('复盘模型未返回合法 JSON');
    } catch (e) {
      lastErr = e;
      if (e && e.fatal) break; // 主备模型都失败时不再空转
    }
  }
  throw lastErr || new Error('复盘模型调用失败');
}

/** AI 复盘已归档的待复盘聊天，把新规则写入知识库 */
async function aiReviewArchives({ limit = 5, llmFn = null } = {}) {
  const cap = Math.max(1, Math.min(10, Number(limit) || 5));
  const batch = db.listChatsPendingReview(cap);
  if (!batch.length) return { reviewed: 0, rulesAdded: 0, reviews: [], globalRules: [], pendingReviews: 0 };
  const pb = loadPlaybookRaw();
  const existingRules = Array.isArray(pb.review_rules) ? pb.review_rules.slice(-40) : [];
  const existingLines = existingRules.map((x) => `- ${typeof x === 'string' ? x : (x && x.rule) || ''}`).filter((x) => x.length > 3).join('\n');
  let convText = '';
  const included = [];
  for (let i = 0; i < batch.length; i++) {
    const a = batch[i];
    const tr = formatTranscript(a.transcript_json, 3400);
    if (!tr) continue;
    included.push(a);
    convText += `\n\n### 会话${included.length}（jid: ${a.jid}，客户: ${a.contact_name || '未知'}${a.contact_code ? '，编号: ' + a.contact_code : ''}，消息数: ${a.last_count || 0}）\n${tr}`;
  }
  if (!included.length) {
    const now = Date.now();
    for (const a of batch) db.markChatReviewed(a.jid, { last_message_id: a.last_message_id, review_json: JSON.stringify({ jid: a.jid, summary: '无有效文本消息，跳过', issues: [] }), issue_count: 0, rules_added: 0 });
    return { reviewed: batch.length, rulesAdded: 0, reviews: [], globalRules: [], pendingReviews: db.chatArchiveStats().pendingReviews, skippedEmpty: true, at: now };
  }
  const userPrompt = `${existingLines ? `已有复盘规则（不要重复或换汤不换药）：\n${existingLines}\n\n` : ''}请复盘下面 ${included.length} 个真实客户会话：${convText}`;
  const raw = await callReviewModel([
    { role: 'system', content: REVIEW_SYSTEM },
    { role: 'user', content: userPrompt },
  ], 32000, 2400, llmFn);
  const rawReviews = Array.isArray(raw.reviews) ? raw.reviews : [];
  const used = new Set();
  const usedReviewIdx = new Set();
  const now = Date.now();
  const at = bjMinute(now);
  const pbNow = loadPlaybookRaw();
  if (!Array.isArray(pbNow.review_rules)) pbNow.review_rules = [];
  // 保留原有规则（字符串统一成对象/保持原样），准备去重
  const allRuleTexts = pbNow.review_rules.map((x) => (typeof x === 'string' ? x : x && x.rule)).filter(Boolean);
  const addedRules = [];
  const reviewsOut = [];
  let totalAdded = 0;

  const addRule = (rule, meta) => {
    const clean = String(rule || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (clean.length < 6) return false;
    if (hasSimilarRule(clean, allRuleTexts)) return false;
    allRuleTexts.push(clean);
    pbNow.review_rules.push({ id: `rv_${now}_${pbNow.review_rules.length + 1}`, ts: now, createdAt: at, source: 'dialogue_review', ...meta, rule: clean });
    addedRules.push(clean);
    totalAdded++;
    return true;
  };

  for (const a of included) {
    let rIdx = -1;
    for (let i = 0; i < rawReviews.length; i++) {
      if (usedReviewIdx.has(i)) continue;
      if (findArchiveForReview(rawReviews[i], included, used) === a) { rIdx = i; break; }
    }
    let r = rIdx >= 0 ? rawReviews[rIdx] : null;
    if (rIdx >= 0) usedReviewIdx.add(rIdx);
    if (!r) r = { jid: a.jid, customer: a.contact_name, score: null, summary: '模型未单列该会话，未发现需要入库的新规则', issues: [] };
    used.add(a.jid);
    const issues = (Array.isArray(r.issues) ? r.issues : []).map(sanitizeIssue).filter(Boolean).slice(0, 6);
    let rulesAddedHere = 0;
    for (const it of issues) {
      if (addRule(it.rule, { customer: a.contact_name || a.contact_code || '', type: it.type, severity: it.severity, excerpt: it.excerpt, why: it.why })) rulesAddedHere++;
    }
    const cleanReview = {
      jid: a.jid,
      customer: a.contact_name || a.contact_code || '',
      score: Number.isFinite(Number(r.score)) ? Math.max(0, Math.min(100, Number(r.score))) : null,
      summary: String(r.summary || '').trim().slice(0, 160),
      issues,
      rulesAdded: rulesAddedHere,
      reviewedAt: at,
    };
    reviewsOut.push(cleanReview);
    db.markChatReviewed(a.jid, {
      last_message_id: a.last_message_id,
      review_json: JSON.stringify(cleanReview).slice(0, 30000),
      issue_count: issues.length,
      rules_added: rulesAddedHere,
    });
  }
  const globals = (Array.isArray(raw.global_rules) ? raw.global_rules : []).map((x) => String(x || '').trim()).filter((x) => x.length >= 6).slice(0, 4);
  for (const g of globals) addRule(g, { customer: '全部会话', type: 'global', severity: 'medium', excerpt: '', why: '跨会话通用复盘规则' });

  // 只保留最新 MAX_REVIEW_RULES 条，避免知识库无限膨胀；规则更新时间精确到分钟
  if (pbNow.review_rules.length > MAX_REVIEW_RULES) pbNow.review_rules = pbNow.review_rules.slice(-MAX_REVIEW_RULES);
  pbNow.updatedAt = at;
  if (!pbNow.version) pbNow.version = 'v9';
  pbNow.reviewStats = {
    ...(pbNow.reviewStats || {}),
    lastReviewAt: at,
    lastReviewTs: now,
    totalRuns: (Number((pbNow.reviewStats || {}).totalRuns) || 0) + 1,
    lastReviewedChats: reviewsOut.length,
    lastRulesAdded: totalAdded,
    totalRules: pbNow.review_rules.length,
  };
  if (Array.isArray(pbNow.sources)) {
    pbNow.sources = pbNow.sources.filter((s) => !String(s || '').startsWith('对话复盘 '));
    pbNow.sources.push(`对话复盘 ${at}：AI 复盘 ${reviewsOut.length} 个会话，新增 ${totalAdded} 条规则（自动写入 review_rules，后续回复优先遵守）`);
    if (pbNow.sources.length > 30) pbNow.sources = pbNow.sources.slice(-30);
  }
  savePlaybookRaw(pbNow);

  const report = { at, reviewed: reviewsOut.length, rulesAdded: totalAdded, reviews: reviewsOut, globalRules: globals };
  writeJsonFile(path.join(REVIEW_DIR, `review-${at.replace(/[-: ]/g, '')}-${now}.json`), report);

  return {
    reviewed: reviewsOut.length,
    rulesAdded: totalAdded,
    reviews: reviewsOut,
    globalRules: globals,
    pendingReviews: db.chatArchiveStats().pendingReviews,
    kbUpdatedAt: at,
    kbVersion: pbNow.version || '',
    at,
  };
}

/** 一键闭环：收集未保存聊天 → AI 复盘 → 知识库规则回灌（串行防并发重复调模型） */
export async function runReviewCycle({ collect = true, review = true, collectLimit = 200, reviewLimit = 5, llmFn = null } = {}) {
  if (reviewBusy) {
    const err = new Error('正在复盘，请稍候再试');
    err.busy = true;
    throw err;
  }
  reviewBusy = true;
  try {
    const started = Date.now();
    let collectedInfo = { collected: 0, saved: [], remainingAfterCollect: 0, hasMoreUnsaved: false };
    if (collect) collectedInfo = collectUnsavedChats({ limit: collectLimit });
    let reviewInfo = { reviewed: 0, rulesAdded: 0, reviews: [], globalRules: [], pendingReviews: db.chatArchiveStats().pendingReviews };
    if (review) reviewInfo = await aiReviewArchives({ limit: reviewLimit, llmFn });
    const stats = db.chatArchiveStats();
    const pb = loadPlaybookRaw();
    return {
      ok: true,
      ms: Date.now() - started,
      collected: collectedInfo.collected,
      savedChats: collectedInfo.saved.map((x) => ({ customer: x.customer, messages: x.messages })),
      remainingUnsaved: collectedInfo.remainingAfterCollect,
      hasMoreUnsaved: collectedInfo.hasMoreUnsaved,
      reviewed: reviewInfo.reviewed,
      rulesAdded: reviewInfo.rulesAdded,
      reviews: reviewInfo.reviews || [],
      globalRules: reviewInfo.globalRules || [],
      pendingReviews: stats.pendingReviews,
      totalReviewRules: Array.isArray(pb.review_rules) ? pb.review_rules.length : 0,
      archivedChats: stats.archivedChats,
      reviewedChats: stats.reviewedChats,
      lastSavedAt: stats.lastSavedAt,
      lastReviewedAt: stats.lastReviewedAt,
      kbUpdatedAt: pb.updatedAt || '',
      kbVersion: pb.version || '',
      lastSavedAtBj: stats.lastSavedAt ? bjMinute(stats.lastSavedAt) : '',
      lastReviewedAtBj: stats.lastReviewedAt ? bjMinute(stats.lastReviewedAt) : '',
    };
  } finally {
    reviewBusy = false;
  }
}

export function getReviewStatus() {
  const stats = db.chatArchiveStats();
  const pb = loadPlaybookRaw();
  let pendingChats = 0;
  try { pendingChats = db.listUnsavedChats(500).length; } catch {}
  return {
    ...stats,
    pendingChats,
    totalReviewRules: Array.isArray(pb.review_rules) ? pb.review_rules.length : 0,
    kbUpdatedAt: pb.updatedAt || '',
    kbVersion: pb.version || '',
    reviewStats: pb.reviewStats || null,
    lastSavedAtBj: stats.lastSavedAt ? bjMinute(stats.lastSavedAt) : '',
    lastReviewedAtBj: stats.lastReviewedAt ? bjMinute(stats.lastReviewedAt) : '',
    busy: reviewBusy,
  };
}