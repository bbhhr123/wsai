// v0.8.0 GLM-5.3-Flash 全量对话复盘（用系统同款模型；不改客户会话，不发送任何消息）
// 用法（在生产 /opt/wsai 或带 .env 的目录执行）：
//   node scripts/glm-review-v080.mjs [--passes 3] [--concurrency 3] [--limit 0] [--dry 1]
// 流程：逐个客户读取真实对话（含早期人工聊天）→ 调 GLM-5.3-Flash 复盘打分给规则 → 多遍统计 → applyAgentReview 写入知识库（自动安全过滤/去重）
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from '../src/config.js';

const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def; };
const PASSES = Math.max(1, Math.min(5, Number(arg('--passes', '3')) || 3));
const CONC = Math.max(1, Math.min(6, Number(arg('--concurrency', '3')) || 3));
const LIMIT = Math.max(0, Number(arg('--limit', '0')) || 0);
const DRY = String(arg('--dry', '0')) === '1';
const MODEL = process.env.GLM_REVIEW_MODEL || config.llm.model || 'glm-5.3-flash';
const API_KEY = config.llm.apiKey;
const BASE = (config.llm.baseUrl || '').replace(/\/+$/, '');
if (!API_KEY) { console.error('缺少 LLM_API_KEY（请在带 .env 的目录执行）'); process.exit(2); }
if (!/glm-5\.3/i.test(MODEL)) console.warn(`[warn] 当前模型为 ${MODEL}，用户要求使用系统 GLM-5.3-Flash`);

const db = await import('../src/db.js');
const { applyAgentReview } = await import('../src/review.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildTranscript(msgs) {
  const lines = [];
  for (const m of msgs.slice(-30)) {
    const who = m.dir === 'in' ? '客户' : (m.sender === 'ai' ? 'AI' : (m.sender === 'human' ? '人工' : '系统'));
    let t = String(m.text || '').replace(/\s+/g, ' ').trim();
    if (m.dir === 'in' && m.translated) t += `（中文译文：${String(m.translated).replace(/\s+/g, ' ').slice(0, 220)}）`;
    if (m.type && m.type !== 'text') t = `[${m.type}] ${t}`;
    if (!t) continue;
    lines.push(`${who}: ${t.slice(0, 220)}`);
  }
  return lines.join('\n');
}

async function callLLM(prompt, maxTokens = 5000, tries = 2) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 150000);
      const res = await fetch(`${BASE}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
        body: JSON.stringify({
          model: MODEL,
          messages: [
            { role: 'system', content: '你是资深外贸销售教练。只输出严格 JSON，不要 Markdown，不要解释，不要复述对话。' },
            { role: 'user', content: prompt },
          ],
          temperature: 0.3,
          max_tokens: maxTokens, // GLM-5.3-Flash 强制思考，思考+JSON 都要占用额度
          stream: false,
        }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const ch = data?.choices?.[0];
      const txt = String(ch?.message?.content || '').trim();
      const m = txt.match(/\{[\s\S]*\}/);
      if (!m) throw new Error(`模型未返回 JSON（finish=${ch?.finish_reason || '?'} content_len=${txt.length}）`);
      try { return JSON.parse(m[0]); } catch { throw new Error(`JSON 解析失败（finish=${ch?.finish_reason || '?'} len=${txt.length}）`); }
    } catch (e) {
      lastErr = e;
      if (i + 1 < tries) { await sleep(1500 * (i + 1)); maxTokens = Math.min(8000, maxTokens + 2000); }
    }
  }
  throw lastErr;
}

const PROMPT = (customer, transcript) => `复盘下面这段真实 WhatsApp 外贸销售对话（客户：${customer}）。
对话中「AI」是自动接待机器人，「人工」是业务员本人，「客户」是买家。
你要找的问题（按重要性）：
1) 回复机械/模板化/客服腔/不像真人；2) 过度热情刷屏、追着问、惹人烦；3) 没问清客户需求就甩目录/链接，或同一链接重复发；4) 不灵活、答非所问、语言不一致；5) 没推进销售（没给出下一步/没引导选款或数量）；6) 乱报价/乱承诺交期运费/答应免费样品定金等越权；7) 缺规格数据时没坦诚说核实、没转人工；8) 沉默跟进生硬千篇一律。
只输出 JSON：
{"score":0-100,"summary":"一句中文总结（≤40字）","issues":[{"type":"warmth_annoying|robotic|repetitive_link|no_discovery|not_flexible|weak_push|overpromise|missing_handoff|followup_stiff|language","severity":"high|medium|low","excerpt":"对话原文片段（≤50字）","why":"为什么是问题（中文≤40字）","rule":"提炼为可复用的长期销售规则（中文≤70字；不要写任何具体价格/交期承诺，不要写定金/免费样品）","scope":"general|industry"}],"better_replies":[{"customer":"客户原话","original":"原回复","improved":"更自然灵活的口语化回复（用客户的语言）"}]}
要求：issues 最多 4 条，只留能变成长期规则的高价值问题；没明显问题给空数组；better_replies 最多 2 条。
对话：
${transcript}`;

// 收集所有有实质对话的客户（包含早期人工聊天）
const contacts = db.listContacts({ limit: 2000 });
const jobs = [];
for (const c of contacts) {
  let msgs = [];
  try { msgs = db.getMessages(c.jid, 220); } catch { continue; }
  if (!Array.isArray(msgs) || msgs.length < 3) continue;
  const hasIn = msgs.some((m) => m.dir === 'in' && String(m.text || '').trim());
  if (!hasIn) continue;
  const transcript = buildTranscript(msgs);
  if (transcript.length < 40) continue;
  jobs.push({ jid: c.jid, name: c.name || c.code || c.jid, code: c.code || '', transcript });
}
const list = LIMIT > 0 ? jobs.slice(0, LIMIT) : jobs;
console.log(`[glm-review] model=${MODEL} passes=${PASSES} concurrency=${CONC} 待复盘会话=${list.length}/${jobs.length}`);

const ruleStats = new Map(); // key -> {rule, scope, count, types:Set, examples:[]}
const betterReplies = [];
const perContactReviews = new Map(); // jid -> {customer, score, summary, issues:[]}
let done = 0, failed = 0;
const failedNames = [];
const totalCalls = list.length * PASSES;
let calls = 0;

async function worker(queue) {
  while (queue.length) {
    const job = queue.shift();
    for (let pass = 0; pass < PASSES; pass++) {
      calls++;
      try {
        const out = await callLLM(PROMPT(job.name, job.transcript));
        const score = Number.isFinite(Number(out.score)) ? Math.max(0, Math.min(100, Math.round(Number(out.score)))) : null;
        const issues = Array.isArray(out.issues) ? out.issues.slice(0, 4) : [];
        for (const it of issues) {
          const rule = String(it && it.rule || '').replace(/\s+/g, ' ').trim();
          if (rule.length < 6) continue;
          const scope = it.scope === 'industry' ? 'industry' : 'general';
          const key = scope + '|' + rule.toLowerCase().replace(/[\s，。；;：:,.!?！？"'“”‘’()（）\-—_/\\]+/g, '');
          let s = ruleStats.get(key);
          if (!s) { s = { rule, scope, count: 0, types: new Map(), excerpt: String(it.excerpt || '').slice(0, 80), why: String(it.why || '').slice(0, 120), severity: 'medium' }; ruleStats.set(key, s); }
          s.count++;
          s.types.set(String(it.type || 'other'), (s.types.get(String(it.type || 'other')) || 0) + 1);
          if (it.severity === 'high') s.severity = 'high';
        }
        if (Array.isArray(out.better_replies)) {
          for (const br of out.better_replies.slice(0, 2)) {
            if (br && br.improved && betterReplies.length < 120) betterReplies.push({ jid: job.jid, customer: job.name, ...br });
          }
        }
        // 记录每个客户最近一遍的复盘（供 applyAgentReview 存档）
        const prev = perContactReviews.get(job.jid);
        const rev = {
          jid: job.jid, customer: job.name,
          score: score ?? prev?.score ?? null,
          summary: String(out.summary || '').slice(0, 120),
          issues: issues.map((it) => ({
            type: String(it.type || 'other').slice(0, 30), severity: it.severity, excerpt: String(it.excerpt || '').slice(0, 140),
            why: String(it.why || '').slice(0, 200), rule: String(it.rule || '').slice(0, 180), scope: it.scope === 'industry' ? 'industry' : 'general',
          })),
        };
        perContactReviews.set(job.jid, rev);
      } catch (e) {
        failed++;
        failedNames.push(job.name);
        console.warn(`[glm-review] 复盘失败 ${job.name}: ${e.message}`);
      }
      if (calls % 10 === 0 || calls === totalCalls) console.log(`[glm-review] 进度 ${calls}/${totalCalls} 失败=${failed} 已提炼规则=${ruleStats.size}`);
    }
    done++;
  }
}
const queue = list.slice();
await Promise.all(Array.from({ length: Math.min(CONC, Math.max(1, queue.length)) }, () => worker(queue)));

// 多遍都出现的规则优先（>=2 次）；GLM 复述规则措辞差异大，因此再按主题桶聚合，每个桶选一条代表规则（不把 700+ 条原样灌进知识库）
const minCount = PASSES >= 2 ? 2 : 1;
const BUCKETS = [
  ['warm', /热情|口语|打招呼|开场|greeting|warm|friendly|tone|语气|太正式|机械|robot|informal|natural/i],
  ['ask_needs', /需求|先问|问清|提问|need|requirement|ask|clarif|discover/i],
  ['link', /目录|链接|link|catalog|重复发|网址|website|url/i],
  ['price', /价格|报价|quote|price|砍价|议价|discount|bargain|cheap|贵/i],
  ['delivery', /交期|货期|加急|delivery|lead.?time|rush|arriv|发货时间|ship/i],
  ['moq', /起订|moq|minimum|数量/i],
  ['sample', /样品|sample/i],
  ['payment', /付款|定金|payment|deposit|T\/T|before shipment|发货前/i],
  ['image', /图片|照片|photo|picture|image|款式|选款|style|design/i],
  ['followup', /跟进|follow.?up|沉默|追问|催|silent/i],
  ['verify', /核实|转人工|handoff|human|confirm|编造|fabricat|不确定|unknown/i],
  ['length', /太长|简短|连发|多条|啰嗦|concise|short|multiple message|气泡/i],
  ['lang', /语言|翻译|translat|language|english|英文|西语|阿语/i],
  ['trust', /工厂|资质|认证|trust|factory|certif|地址|公司|company/i],
  ['logistics', /运费|发货|freight|courier|DHL|港口|warehouse|发货地/i],
  ['cta', /行动|推进|下一步|next step|close|cta|成交|推进/i],
];
function bucketOf(rule, scope) {
  for (const [id, re] of BUCKETS) if (re.test(rule)) return scope + '|' + id;
  return scope + '|raw:' + rule.toLowerCase().replace(/[\s，。；;：:,.!?！？"'“”‘’()（）\-—_/\\]+/g, '').slice(0, 40);
}
const bucketStats = new Map(); // 主题桶 → { rule(代表), scope, count(命中次数/规则数), severity, types, rules:Set }
for (const s of ruleStats.values()) {
  const bk = bucketOf(s.rule, s.scope);
  let b = bucketStats.get(bk);
  if (!b) { b = { bucket: bk, rule: s.rule, scope: s.scope, count: 0, severity: s.severity, types: new Map(), rules: new Set() }; bucketStats.set(bk, b); }
  b.count += s.count;
  b.rules.add(s.rule);
  if (s.severity === 'high') b.severity = 'high';
  for (const [t, n] of s.types) b.types.set(t, (b.types.get(t) || 0) + n);
  // 代表规则：优先选更具体（更长）且高严重的
  if ((s.severity === 'high' && b.severity !== 'high') || (s.severity === b.severity && s.rule.length > b.rule.length)) b.rule = s.rule;
}
const topGeneral = [...bucketStats.values()].filter((s) => s.scope === 'general' && s.count >= minCount).sort((a, b) => b.count - a.count).slice(0, 14);
const topIndustry = [...bucketStats.values()].filter((s) => s.scope === 'industry' && s.count >= minCount).sort((a, b) => b.count - a.count).slice(0, 8);
const toEntry = (s) => ({
  type: [...s.types.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'other',
  severity: s.severity, excerpt: '', why: '', rule: s.rule, scope: s.scope, hits: s.count,
});

const reviewDir = path.join(ROOT, 'data', 'kb', 'reviews');
try { fs.mkdirSync(reviewDir, { recursive: true }); } catch {}
const summaryFile = path.join(reviewDir, `glm-v080-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
const summary = {
  at: new Date().toISOString(), model: MODEL, passes: PASSES, conversations: list.length, calls, failed,
  avgScore: (() => { const sc = [...perContactReviews.values()].map((r) => r.score).filter((n) => typeof n === 'number'); return sc.length ? Math.round(sc.reduce((a, b) => a + b, 0) / sc.length) : null; })(),
  topGeneral: topGeneral.map((s) => ({ ...toEntry(s), count: s.count })),
  topIndustry: topIndustry.map((s) => ({ ...toEntry(s), count: s.count })),
  allRules: [...ruleStats.values()].map((s) => ({ rule: s.rule, scope: s.scope, count: s.count, severity: s.severity })).slice(0, 2000),
  failedList: failedNames,
  betterReplies: betterReplies.slice(0, 60),
};
try { fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 2)); } catch (e) { console.warn('[glm-review] 写摘要失败:', e.message); }
console.log(`[glm-review] 完成：会话=${list.length} 调用=${calls} 失败=${failed} 平均分=${summary.avgScore} 通用规则候选=${topGeneral.length} 行业规则候选=${topIndustry.length}`);
console.log(`[glm-review] 摘要文件：${summaryFile}`);

if (!DRY) {
  // 每个客户的 review 里，只保留命中入选主题桶的 issue，并统一用桶的代表规则（避免 700+ 条近似规则原样入库）
  const chosenBuckets = new Map([...topGeneral, ...topIndustry].map((s) => [s.bucket, s]));
  const reviews = [];
  for (const r of perContactReviews.values()) {
    const issues = [];
    for (const it of (r.issues || [])) {
      const scope = it.scope === 'industry' ? 'industry' : 'general';
      const b = chosenBuckets.get(bucketOf(String(it.rule || ''), scope));
      if (b) issues.push({ ...it, rule: b.rule, scope: b.scope });
    }
    if (issues.length || r.score != null) reviews.push({ ...r, issues });
  }
  try {
    const r = applyAgentReview({ reviews }, { reviewer: `GLM-5.3-Flash(${MODEL})` });
    console.log('[glm-review] 写入知识库结果:', JSON.stringify({
      general: (r.general_rules || r.addedGeneral || []).length,
      industry: (r.industry_rules || r.addedIndustry || []).length,
      skipped: (r.skipped_rules || r.skippedRules || []).length,
      keys: Object.keys(r),
    }));
  } catch (e) {
    console.error('[glm-review] 写入知识库失败:', e.message);
    process.exitCode = 1;
  }
}