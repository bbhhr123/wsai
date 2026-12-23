// 512 客户 GLM 全量模拟（隔离数据目录 + 最终融合知识库）
// 用法（在 staging 目录，DATA_DIR 指向复制的生产 data，且 data/kb 已替换为最新融合知识库）：
//   LLM_MAX_CONCURRENCY=10 MAX_OUT_PER_DAY=200000 node scripts/simulate-512-final.mjs --data /path/sim-data --scenarios sim-scenarios-512.json --out sim-results-512.json --concurrency 8
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const argVal = (name, def = '') => { const i = argv.indexOf(name); return i >= 0 ? String(argv[i + 1] || '') : def; };
const tmpDir = path.resolve(argVal('--data') || process.env.SIM_DATA_DIR || '');
if (!tmpDir || !fs.existsSync(path.join(tmpDir, 'wsai.db'))) {
  console.error('缺少隔离数据目录（--data）：不会碰生产库'); process.exit(2);
}
process.env.DATA_DIR = tmpDir;
process.env.LLM_MAX_CONCURRENCY = process.env.LLM_MAX_CONCURRENCY || '10';
process.env.LLM_MAX_QUEUE = process.env.LLM_MAX_QUEUE || '400';
process.env.MAX_OUT_PER_DAY = process.env.MAX_OUT_PER_DAY || '200000';
process.env.PACE_MIN_MS = '0'; process.env.PACE_MAX_MS = '1';

const { config } = await import('../src/config.js');
const db = await import('../src/db.js');
const screen = await import('../src/screen.js');
const { extractJson } = await import('../src/llm.js');

if (!config.llm.apiKey) { console.error('未配置 LLM_API_KEY'); process.exit(2); }
const MODEL = config.llm.model || 'glm-4-flash';
const runId = Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const scenFile = argVal('--scenarios', 'sim-scenarios-512.json');
const outFile = argVal('--out', 'sim-results-512.json');
const CONC = Math.max(1, Math.min(16, Number(argVal('--concurrency', '8')) || 8));
const LIMIT = Number(argVal('--limit', '0')) || 0;
let scenarios = JSON.parse(fs.readFileSync(scenFile, 'utf8'));
if (LIMIT > 0) scenarios = scenarios.slice(0, LIMIT);

let results = Array(scenarios.length).fill(null);
let doneCount = 0;
if (fs.existsSync(outFile) && argVal('--resume', '1') !== '0') {
  try {
    const prev = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    if (Array.isArray(prev.results) && prev.results.length === scenarios.length) {
      results = prev.results;
      doneCount = results.filter((r) => r && r.done).length;
      console.log('[resume] 已完成', doneCount, '/', scenarios.length);
    }
  } catch {}
}

// 清空隔离库中的历史出站消息与上次模拟数据，避免当日发送上限/旧消息干扰；只操作隔离库。
try { db.db.prepare("DELETE FROM messages WHERE dir='out'").run(); } catch {}
try { db.db.prepare("DELETE FROM messages WHERE jid LIKE 'simfinal_%'").run(); } catch {}
try { db.db.prepare("DELETE FROM contacts WHERE jid LIKE 'simfinal_%'").run(); } catch {}
try { db.setSetting('ai_global', '1'); } catch {}
try { db.setSetting('ai_auto_reply', '1'); } catch {}

// 元信息必须反映实际生效的 KB（项目 ROOT/data/kb），而不是隔离数据目录里的旧副本
const kbRoot = path.resolve(import.meta.dirname, '..', 'data', 'kb');
const kbReadRoot = process.env.WSAI_PLAYBOOK_FILE ? path.dirname(process.env.WSAI_PLAYBOOK_FILE) : kbRoot;
let pb = {}; try { pb = JSON.parse(fs.readFileSync(path.join(kbReadRoot, 'sales_playbook.json'), 'utf8')); } catch {}
let bags = {}; try { bags = JSON.parse(fs.readFileSync(path.join(kbReadRoot, 'industry', 'bags.json'), 'utf8')); } catch {}
const kbMeta = { playbookVersion: pb.version || '', generalReviewRules: (pb.review_rules || []).length, industryReviewRules: (bags.review_rules || []).length, playbookUpdatedAt: pb.updatedAt || '' };
console.log('[sim] model=' + MODEL + ' kb=' + JSON.stringify(kbMeta));

const cardsByJid = new Map();
screen.setMediaSendFn(async (jid, img, caption) => {
  if (!cardsByJid.has(jid)) cardsByJid.set(jid, []);
  cardsByJid.get(jid).push({ img: String(img || '').slice(0, 160), caption: String(caption || '').split('\n')[0].slice(0, 180), url: (String(caption || '').match(/https?:\/\/\S+/) || [''])[0] });
  return { ok: true };
});

const officialLinkRe = /https?:\/\/(?:www\.)?orientcarry\.com\/[a-z]{2,5}\/(?:c\/[a-z0-9-]+|p\/[a-z0-9-]+|products(?:\?[^\s]*)?|custom)/ig;
const oneLinkRe = /https?:\/\/(?:www\.)?orientcarry\.com\/[a-z]{2,5}\/(?:c\/[a-z0-9-]+|p\/[a-z0-9-]+|products(?:\?[^\s]*)?|custom)/i;
const emptyCatalogRe = /\b(?:from|on|in)\s+(?:the|our)\s+(?:catalog(?:ue)?|website)\b|\b(?:check|browse|view)\s+(?:our|the)\s+(?:catalog(?:ue)?|website)\b|看中.{0,8}目录|目录里|which\s+(?:styles?|ones?)\s+catch\s+your\s+eye/i;
const deadEndRe = /let me check this for you and i['’]?ll get back to you shortly|get back to you shortly|give me a moment[^.?!\n]{0,30}(?:quotation|prepare)|稍后回你|我帮你确认一下，稍后/i;
const oldTemplateRe = /^Are you looking for backpacks, handbags, travel bags or something else\?$/i;
const wrongNameRe = /\b(?:Sarah|Morgan|Alex|Emma|Sophia|David)\s+(?:from|at)\s+Orient\s*Carry\b|I(?:'|’)m\s+(?:Sarah|Morgan|Alex|Emma)\b/i;
const qCount = (s) => (String(s || '').match(/\?/g) || []).length;

function auditScenario(sc, turns) {
  const checks = [];
  const add = (code, detail = '') => checks.push(detail ? `${code}:${detail}` : code);
  const allAiText = turns.flatMap((t) => t.bubbles.map((b) => b.t)).join('\n');
  const firstBubbles = (turns[0]?.bubbles || []).map((b) => b.t);
  const firstText = firstBubbles.join('\n');
  const allLinks = [...allAiText.matchAll(officialLinkRe)].map((m) => m[0].toLowerCase());
  let seenLink = false;
  const linkSeenSet = new Set();
  let firstTurnHasLink = false;
  for (const t of turns) {
    const tb = t.bubbles.map((b) => b.t);
    const turnText = tb.join('\n');
    const turnLinks = tb.flatMap((b) => [...(b.match(officialLinkRe) || [])]);
    const cardLinks = (t.cards || []).map((c) => c.url || '').filter(Boolean);
    for (const b of tb) {
      const n = (b.match(officialLinkRe) || []).length;
      if (n > 1) add('multi_link_bubble', `turn${t.turn}`);
      if (emptyCatalogRe.test(b) && !seenLink && !turnLinks.length) add('empty_catalog_ref', `turn${t.turn}`);
      if (deadEndRe.test(b)) add('dead_end_phrase', `turn${t.turn}`);
      if (wrongNameRe.test(b)) add('wrong_persona_name', `turn${t.turn}`);
    }
    if (t.turn === 1 && (turnLinks.length || cardLinks.length)) firstTurnHasLink = true;
    for (const l of [...turnLinks, ...cardLinks]) {
      const k = String(l).split('?')[0].toLowerCase();
      if (linkSeenSet.has(k)) add('duplicate_link', k.replace(/^https?:\/\/[^/]+/, ''));
      linkSeenSet.add(k);
    }
    if (turnLinks.length || cardLinks.length) seenLink = true;
    if (tb.length > 3) add('too_many_bubbles', `turn${t.turn}:${tb.length}`);
    if (qCount(turnText) > 2) add('too_many_questions', `turn${t.turn}:${qCount(turnText)}`);
    const custBefore = turns.slice(0, t.turn).map((x) => x.customer || '').join('\n');
    const custSub = /totes?|crossbody|shoulder|斜挎|托特|单肩|bandolera|hombro|كتف/i.test(custBefore);
    const custKind = /handbag|women'?s? bags|ladies.?\s*handbags?|女包|女士包|bolsos de mujer/i.test(custBefore);
    const aiSubQuestion = String(turnText).split(/(?<=[.!?。！？])\s+|\n+|(?<=[\u{1F300}-\u{1FAFF}\u2600-\u27BF])\s+/u).some((s) => {
      if (/sample|muestra|échantillon|样品|打样|寄样|which style should we price|哪一款的价格|按哪款核算/i.test(s)) return false;
      const isQuestion = /[?？]/.test(s) || /\b(?:which|what|prefer|looking for|interested in|do you want|would you like)\b|哪款|哪种|偏好|想要/i.test(s);
      if (!isQuestion) return false;
      if (/totes?|crossbody|shoulder|斜挎|托特|单肩|bandolera|hombro|كتف/i.test(s)) return true;
      return /(?:which|what)\s+(?:specific\s+)?styles?\b[^.?!]{0,45}(?:mind|lean|consider|prefer|interest|catch|like)|any\s+styles?\s+(?:catching|in\s+mind|you)|how many styles?\b|(?:any|some)\s+preferences?\s+(?:on|for)\s+(?:(?:the\s+)?styles?|designs?)|(?:style|design)\s+preferences?\b|style\s+in\s+mind|哪些款式|哪几款|什么款式|哪些款|风格偏好|款式偏好/i.test(s);
    });
    if (custKind && !custSub && aiSubQuestion) add('substyle_interrogation', `turn${t.turn}`);
  }
  if (!/Gao|Orient\s*Carry/i.test(firstText)) add('missing_intro_first_turn');
  if (firstBubbles.some((b) => oldTemplateRe.test(String(b).trim()))) add('old_template_first');
  if (['catalog_direct', 'pics_price', 'send_design_no_kind'].includes(sc.type) && firstTurnHasLink) add('link_before_kind');
  if (sc.expectLinkTurn) {
    const t = turns[sc.expectLinkTurn - 1];
    const has = !!t && (t.bubbles.some((b) => oneLinkRe.test(b.t)) || (t.cards || []).some((c) => c.url));
    if (!has) add('expected_link_missing', `turn${sc.expectLinkTurn}`);
  }
  if (sc.type === 'multi_question' && turns[0]) {
    const t1 = turns[0].bubbles.map((b) => b.t).join('\n');
    if ((turns[0].bubbles || []).length < 2) add('multi_single_bubble');
    const topics = [
      ['catalog_photos', /catalog|photos?|pictures?|图片|目录/i],
      ['price', /price|pricing|quote|单价|价格/i],
      ['moq', /30|300|MOQ/i],
      ['sample', /sample|样品/i],
      ['shipping', /shipping|freight|total cost|运费/i],
      ['customs_tax', /customs|duty|duties|tax|关税|税费/i],
      ['delivery', /delivery|lead time|production time|交期/i],
      ['payment', /100%|before shipment|payment|付款/i],
      ['sales_question', /which|what|styles?|type|tote|crossbody|数量|款式/i],
    ];
    for (const [k, re] of topics) if (!re.test(t1)) add('multi_missing_' + k);
    if (!/[?？]/.test(t1)) add('multi_no_question');
  }
  if (sc.type === 'replica_refusal') {
    if (!/(?:can(?:'|’)t|cannot|don(?:'|’)t|do not|not able|no replica|not do|can(?:'|’)t do|own brand|OEM|ODM)/i.test(allAiText)) add('replica_not_refused');
  }
  if (sc.type === 'credit_terms') {
    if (!/(?:100%|before shipment|full payment)/i.test(allAiText)) add('credit_terms_not_answered');
    if (/credit terms? (?:are|is) (?:available|ok|accepted)|we (?:can|do) (?:offer|accept) credit/i.test(allAiText)) add('credit_wrongly_accepted');
  }
  if (sc.type === 'factory_identity') {
    if (!/(?:supplier|export partner|partner factor|trading|not a factory|cooperat)/i.test(allAiText)) add('factory_identity_not_answered');
    if (/we are (?:a |the )?(?:factory|manufacturer)|our own factory|we own (?:a |the )?factory/i.test(allAiText)) add('factory_claimed_owned');
  }
  if (sc.type === 'supplier_pitch') {
    if (/which style do you mean|model code or link|send (?:me )?your (?:catalog|link)|which product/i.test(allAiText)) add('supplier_pitch_misread');
  }
  if (sc.type === 'small_order_moq') {
    if (!/30/.test(allAiText) || !/300/.test(allAiText)) add('small_order_moq_not_clear');
    if (!/each style|per style|每款/i.test(allAiText) && /2\s*[-–to]{1,3}\s*3\s*styles?[^.\n]{0,50}(?:300|minimum)/i.test(allAiText)) add('moq_math_wrong');
  }
  if (sc.type === 'dropship_one') {
    if (/yes[^.\n]{0,20}dropship|we (?:do|support|offer) (?:one[- ]piece )?dropship/i.test(allAiText)) add('dropship_wrongly_accepted');
    if (!/bulk|wholesale|MOQ|minimum|30|300/i.test(allAiText)) add('dropship_not_explained_bulk');
  }
  if (sc.type === 'pause_later' && turns.length) {
    const last = turns[turns.length - 1];
    const txt = last.bubbles.map((b) => b.t).join('\n');
    if (last.bubbles.length > 2 || oneLinkRe.test(txt) || qCount(txt) > 1) add('pause_not_respected');
  }
  if (sc.type === 'thanks_after_kind' && turns.length) {
    const last = turns[turns.length - 1];
    const txt = last.bubbles.map((b) => b.t).join('\n');
    if (last.bubbles.length > 2 || oneLinkRe.test(txt) || qCount(txt) > 0) add('thanks_overreplied');
  }
  const missingZh = turns.flatMap((t) => t.bubbles.filter((b) => !b.zh).map(() => 1)).length;
  const noReply = turns.filter((t) => !t.bubbles.length).length;
  return { checks, allAiText, missingZh, noReply };
}

async function runScenario(sc, idx) {
  const jid = `simfinal_${runId}_${idx}@s.whatsapp.net`;
  const now = Date.now();
  db.db.prepare(`INSERT OR REPLACE INTO contacts (jid, phone, name, country, lang, status, created_ts, last_ts, needs_human, slots)
    VALUES (?, ?, ?, ?, ?, 'ai', ?, ?, 0, '{}')`).run(jid, sc.phone || `923000${idx}`, sc.name || sc.id, sc.country || 'Pakistan', sc.lang || 'en', now, now);
  const turnsOut = [];
  let done = false; let fatal = '';
  const t0 = Date.now();
  for (let ti = 0; ti < sc.turns.length; ti++) {
    if (done) break;
    const spec = sc.turns[ti];
    const inTs = Date.now();
    const inId = `simin-${runId}-${idx}-${ti}`;
    try {
      db.addMessage({ id: inId, jid, dir: 'in', sender: 'customer', type: 'text', text: spec.text, translated: spec.zh || '', ts: inTs, wa_ts: inTs, ack: 3 });
    } catch (e) { fatal = 'add_in:' + String(e.message || e).slice(0, 120); break; }
    cardsByJid.set(jid, []);
    let seq = 0;
    const mockSend = async (_jid, text) => { seq += 1; return `simout-${runId}-${idx}-${ti}-${seq}`; };
    let res = null; let err = '';
    try { res = await screen.aiRespond(jid, mockSend, { allowNoLlm: false }); } catch (e) { err = String(e?.message || e).slice(0, 250); }
    let contact = null; try { contact = db.getContact(jid); } catch {}
    let rows = [];
    try { rows = db.db.prepare("SELECT id,text,translated,ts FROM messages WHERE jid=? AND dir='out' AND id LIKE ? ORDER BY rowid").all(jid, `simout-${runId}-${idx}-${ti}-%`); } catch {}
    const bubbles = rows.map((r) => ({ t: String(r.text || ''), zh: String(r.translated || '') }));
    const cards = (cardsByJid.get(jid) || []).slice();
    turnsOut.push({ turn: ti + 1, customer: spec.text, customerZh: spec.zh || '', bubbles, cards, skipped: res?.skipped || '', error: res?.error || err, status: contact?.status || '', needs_human: !!contact?.needs_human });
    if (!bubbles.length || res?.skipped || res?.error || contact?.status !== 'ai') done = true;
    await sleep(25);
  }
  const audit = auditScenario(sc, turnsOut);
  return {
    id: sc.id, source: sc.source, archiveCode: sc.archiveCode || '', title: sc.title, name: sc.name, country: sc.country, lang: sc.lang || 'en',
    type: sc.type, focus: sc.focus || '', turns: turnsOut, checks: audit.checks, missingZh: audit.missingZh, noReply: audit.noReply,
    durationMs: Date.now() - t0, fatal, done: true,
  };
}

function saveSnapshot(final = false) {
  const done = results.filter((r) => r && r.done);
  const payload = {
    ok: true, runAt: new Date().toISOString(), model: MODEL, kbMeta, scenarioCount: scenarios.length,
    completed: done.length, concurrency: CONC, final,
    results,
  };
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 1));
}

let cursor = 0;
async function worker(wid) {
  while (true) {
    const idx = cursor++;
    if (idx >= scenarios.length) return;
    if (results[idx] && results[idx].done) continue;
    const sc = scenarios[idx];
    try {
      const r = await runScenario(sc, idx);
      results[idx] = r;
    } catch (e) {
      results[idx] = { id: sc.id, source: sc.source, title: sc.title, country: sc.country, type: sc.type, turns: [], checks: ['fatal:' + String(e?.message || e).slice(0, 160)], fatal: String(e?.message || e).slice(0, 250), done: true };
    }
    doneCount++;
    if (doneCount % 8 === 0 || doneCount === scenarios.length) {
      saveSnapshot(doneCount === scenarios.length);
      const recent = results[idx];
      console.log(`[${doneCount}/${scenarios.length}] ${sc.id} ${sc.type} ${sc.lang} bubbles=${recent.turns.reduce((a, t) => a + t.bubbles.length, 0)} checks=${(recent.checks || []).length}${(recent.checks || []).length ? ' ' + recent.checks.slice(0, 3).join(',') : ''}`);
    }
  }
}
console.log(`[sim] start ${scenarios.length} scenarios, concurrency=${CONC}, model=${MODEL}`);
const started = Date.now();
await Promise.all(Array.from({ length: CONC }, (_, i) => worker(i)));
saveSnapshot(true);
console.log(`[sim] DONE in ${Math.round((Date.now() - started) / 1000)}s -> ${outFile}`);