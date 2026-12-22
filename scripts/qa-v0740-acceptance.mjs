// v0.7.40 接待审计验收 QA（48 场景 W01–W48）：隔离临时 DATA_DIR + mock LLM + 模拟发送，不调用真实模型、不接生产
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa740-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.LLM_API_KEY = 'qa740-key-00000000000000000000000000';
process.env.WSAI_INDUSTRY = 'bags';
process.env.AI_AFTER_TEST = '1';
const pbFile = path.join(tmp, 'sales_playbook.json');
const indFile = path.join(tmp, 'bags.json');
fs.copyFileSync(path.join(ROOT, 'data/kb/sales_playbook.json'), pbFile);
fs.copyFileSync(path.join(ROOT, 'data/kb/industry/bags.json'), indFile);
process.env.WSAI_PLAYBOOK_FILE = pbFile;
process.env.WSAI_INDUSTRY_FILE = indFile;
// 隔离产品库：给 309 / 8622 补上核准尺寸（不改仓库真实 kb.json）
const kbTmp = path.join(tmp, 'kb.json');
const kbObj = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/kb/kb.json'), 'utf8'));
for (const c of kbObj.categories || []) {
  for (const listKey of ['products', 'samples']) {
    for (const p of c[listKey] || []) {
      if (p.sku === 'XINYUFEI-309') p.sizes = ['32×45×15 cm'];
      if (p.sku === 'XINYUFEI-8622') p.sizes = ['24×32×12 cm'];
      if (p.sku === 'XINYUFEI-2282') p.sizes = ['20×28×10 cm'];
    }
  }
}
fs.writeFileSync(kbTmp, JSON.stringify(kbObj));
process.env.WSAI_KB_FILE = kbTmp;

const ORIGINAL_FETCH = globalThis.fetch.bind(globalThis);
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const db = await import(modUrl('src/db.js'));
const screen = await import(modUrl('src/screen.js'));
const kb = await import(modUrl('src/kb.js'));

const rj = ({ replies, lang = 'en', slots = {}, action = 'continue', summary = 'QA 会话', wait = false } = {}) => JSON.stringify({
  replies: (Array.isArray(replies) ? replies : [replies]).map((x) => (typeof x === 'string' ? { t: x, zh: '' } : { t: String(x.t || ''), zh: String(x.zh || '') })),
  lang, slots, action, summary,
  profile: { stage: 'contacted', note: summary, deal_value: 0, tags: [] },
  next_followup_minutes: 0, wait_for_customer: !!wait,
});

let llmCalls = 0;
let llmHandler = () => '';
globalThis.fetch = async (url, init) => {
  if (!String(url).includes('/chat/completions')) return ORIGINAL_FETCH(url, init);
  let body = null;
  try { body = JSON.parse(String(init?.body || '{}')); } catch {}
  const content = llmHandler(llmCalls++, body);
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: String(content ?? '') } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

db.setSetting('ai_global', '1');
db.setSetting('ai_followup_enabled', '1');
db.setSetting('ai_followup_after_min', '60');
db.setSetting('ai_max_followups', '3');
db.setSetting('ai_after_test', '1');
db.setSetting('agent_name', '高');
db.setSetting('agent_name_en', 'Gao');
db.setSetting('moq_style', '30');
db.setSetting('moq_order', '300');

let seq = 0;
let curJid = '';
let sent = [];
let mediaCalls = [];
let curMedia = async (j, url, caption, meta) => { mediaCalls.push({ j, url, caption, meta }); return { ok: true }; };
const fakeSend = async (j, t) => { sent.push(String(t)); return `qa740-${++seq}`; };
screen.setSendFn(fakeSend);
screen.setMediaSendFn((...args) => curMedia(...args));

function seed(jid, opts = {}) {
  curJid = jid;
  try { db.db.prepare('DELETE FROM messages WHERE jid = ?').run(jid); } catch {}
  try { db.db.prepare('DELETE FROM customer_events WHERE jid = ?').run(jid); } catch {}
  db.touchContact(jid, 'QA', opts.source_ad || '');
  db.updateContact(jid, {
    status: opts.status || 'ai', needs_human: opts.needs_human || 0, lang: opts.lang || 'en',
    source_ad: opts.source_ad || '', ai_followup_on: 1, ai_followup_done: opts.ai_followup_done || 0,
    ai_followup_hold: opts.ai_followup_hold || 0, ai_followup_hold_reason: opts.ai_followup_hold_reason || '',
    ai_followup_hold_ts: opts.ai_followup_hold_ts || 0, ai_followups: opts.ai_followups || 0,
    ai_next_followup_at: opts.ai_next_followup_at || 0, slots: opts.slots || {}, summary: opts.summary || '',
    grade: opts.grade || '', score: opts.score || 0, bot_turns: 0, last_ts: opts.last_ts || 0,
  });
}
function addM(jid, dir, text, ts, extra = {}) {
  const id = extra.id || `m-${jid.slice(0, 8)}-${dir}-${++seq}`;
  db.addMessage({
    id, jid, dir, sender: dir === 'in' ? 'customer' : (extra.sender || 'ai'), type: extra.type || 'text',
    text, translated: extra.translated || '', media: extra.media || '', ts, wa_ts: ts,
    ack: dir === 'out' ? 1 : 0, ack_ts: dir === 'out' ? ts : 0,
    meta: extra.meta || (dir === 'out' ? '{"ai":1}' : ''), reply_to: extra.reply_to || '',
  });
  return id;
}
function addPrior(jid, arr, base) {
  let t = base - arr.length * 1000;
  for (const m of arr) { addM(jid, m.dir, m.text, m.ts || (t += 1000), m); }
}
function inbox(jid, text, ts, extra = {}) {
  if (Array.isArray(text)) {
    let t = ts - text.length * 400;
    for (const x of text) { addM(jid, 'in', typeof x === 'string' ? x : x.text, (x.ts || (t += 400)), typeof x === 'object' ? x : {}); }
  } else addM(jid, 'in', text, ts, extra);
}
async function runAi(jid, { reply, provider, pacing } = {}) {
  llmCalls = 0; sent = []; mediaCalls = [];
  llmHandler = typeof provider === 'function' ? provider : () => (typeof reply === 'string' ? reply : rj(reply || { replies: ['Thanks.'] }));
  const res = await screen.aiRespond(jid, pacing || fakeSend);
  const c = db.getContact(jid);
  const events = db.listEvents(jid, 50) || [];
  return { res, c, events, sent, mediaCalls, llmCalls };
}
const has = (arr, re) => arr.some((x) => re.test(String(x)));
const anyText = (sentArr) => sentArr.join('\n');

const results = [];
async function check(id, topic, fn) {
  try {
    const detail = await fn();
    results.push({ id, topic, ok: true, detail: detail || '' });
    console.log(`PASS ${id} ${topic}${detail ? ' :: ' + detail : ''}`);
  } catch (e) {
    results.push({ id, topic, ok: false, detail: e.message });
    console.log(`FAIL ${id} ${topic} :: ${e.message}`);
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assert'); };
const J = (n) => `92390000${String(n).padStart(4, '0')}@s.whatsapp.net`;
const baseTs = () => Date.now() - 5000;

// ---------------- W01–W28 P0 ----------------
await check('W01', '停联', async () => {
  const jid = J(1); seed(jid, { slots: { qty_num: 500 } });
  addPrior(jid, [{ dir: 'in', text: 'Price for 500 pcs?' }, { dir: 'out', text: 'Which style are you interested in?' }], baseTs());
  inbox(jid, 'Stop messaging me', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Sure, goodbye.'], wait: true } });
  assert(r.res && r.res.skipped === 'customer_stop', 'not skipped customer_stop: ' + JSON.stringify(r.res));
  assert(r.sent.length === 0 && r.mediaCalls.length === 0 && r.llmCalls === 0, 'sent/media/llm not zero: ' + JSON.stringify({ s: r.sent, m: r.mediaCalls, l: r.llmCalls }));
  assert(r.c.status === 'human' && Number(r.c.needs_human) === 1 && r.c.ai_followup_hold_reason === 'customer_stop' && Number(r.c.ai_next_followup_at) === 0, 'contact not locked: ' + JSON.stringify({ st: r.c.status, nh: r.c.needs_human, hr: r.c.ai_followup_hold_reason, nx: r.c.ai_next_followup_at }));
});

await check('W02', '预约', async () => {
  const jid = J(2); seed(jid, { slots: { qty_num: 500 } });
  addPrior(jid, [{ dir: 'in', text: 'Price for 500 pcs?' }, { dir: 'out', text: 'Which style are you interested in?' }], baseTs());
  inbox(jid, 'I’ll check and get back to you tomorrow.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Sure, take your time.'] } });
  const txt = anyText(r.sent);
  assert(r.sent.length >= 1 && !/\?|？/.test(txt) && !/http|picture|photo|catalog/i.test(txt), 'reply not simple ack: ' + JSON.stringify(r.sent));
  assert(Number(r.c.ai_followup_hold) === 1 && r.c.ai_followup_hold_reason === 'future_appointment' && Number(r.c.ai_next_followup_at) === 0, 'hold/schedule wrong: ' + JSON.stringify({ h: r.c.ai_followup_hold, hr: r.c.ai_followup_hold_reason, n: r.c.ai_next_followup_at }));
  assert(r.c.status === 'ai' && Number(r.c.needs_human) === 0, 'status changed: ' + r.c.status);
});

await check('W03', '局部否定-目录', async () => {
  const jid = J(3); seed(jid);
  inbox(jid, 'No need for samples. I want the catalog.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Sure, here is our catalog: https://orientcarry.com/en/c/all'], slots: { product: '' } } });
  const txt = anyText(r.sent);
  assert(!/https?:\/\//.test(txt), 'link sent: ' + txt);
  assert(/kind of bags|what type|哪类包/i.test(txt) && !/sample|样品|寄样/i.test(txt), 'reply wrong: ' + txt);
  assert(r.c.status === 'ai' && r.c.ai_followup_hold_reason !== 'customer_stop', 'misjudged stop: ' + JSON.stringify({ st: r.c.status, hr: r.c.ai_followup_hold_reason }));
});

await check('W04', '局部否定-MOQ', async () => {
  const jid = J(4); seed(jid);
  inbox(jid, "Don't send a catalog. Just tell me your MOQ.", Date.now());
  const r = await runAi(jid, { reply: { replies: ['Our MOQ is 30 pcs per style and 300 pcs per order.'], slots: {} } });
  const txt = anyText(r.sent);
  assert(/30/.test(txt) && /300/.test(txt), 'MOQ dual threshold missing: ' + txt);
  assert(!/https?:\/\/|orientcarry\.com/i.test(txt) && !/per colou?r/i.test(txt), 'catalog link/color promise leaked: ' + txt);
  assert(r.c.status === 'ai' && r.c.ai_followup_hold_reason !== 'customer_stop', 'customer_stop triggered');
});

await check('W05', '人工请求', async () => {
  const jid = J(5); seed(jid, { slots: { role: 'wholesale', qty_num: 500 } });
  inbox(jid, 'I am a wholesaler buying 500 bags. Please let me talk to a real person.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Sure, connect you.'], action: 'handoff' } });
  assert(r.c.status === 'human' && Number(r.c.needs_human) === 1 && Number(r.c.ai_next_followup_at) === 0, 'not human: ' + JSON.stringify({ st: r.c.status, nh: r.c.needs_human, nx: r.c.ai_next_followup_at }));
  assert(r.llmCalls === 0, 'should handoff without LLM');
  const handoffs = r.events.filter((e) => e.type === 'handoff');
  assert(handoffs.length === 1 && /真人/.test(handoffs[0].content), 'todo/event wrong: ' + JSON.stringify(handoffs));
  assert(r.sent.length === 1 && /human colleague/i.test(r.sent[0]), 'reply wrong: ' + JSON.stringify(r.sent));
});

await check('W06', '人工接管竞态', async () => {
  const jid = J(6); seed(jid);
  inbox(jid, 'Price for 309?', Date.now());
  const r1 = await runAi(jid, {
    provider: () => { db.updateContact(jid, { status: 'human', needs_human: 1 }); return rj({ replies: ['Here is the price...'] }); },
  });
  assert(r1.sent.length === 0 && r1.mediaCalls.length === 0 && r1.res.skipped === 'raced_takeover', 'LLM race leaked: ' + JSON.stringify(r1.res));
  assert(db.getContact(jid).status === 'human', 'human status lost');
  const jid2 = J(61); seed(jid2);
  inbox(jid2, 'Show me photos of XINYUFEI-309', Date.now());
  let aborts = 0;
  const pacing = async (j, t, abort) => { db.updateContact(jid2, { status: 'human', needs_human: 1 }); if (typeof abort === 'function' && abort()) { aborts++; return { aborted: true }; } sent.push(t); return 'x'; };
  const r2 = await runAi(jid2, { reply: { replies: ['Here you go.'] }, pacing });
  assert(r2.sent.length === 0 && r2.mediaCalls.length === 0 && aborts >= 1 && r2.res.skipped === 'raced_takeover', 'send race leaked: ' + JSON.stringify({ res: r2.res, sent: r2.sent, aborts }));
  assert(db.getContact(jid2).status === 'human', 'human status lost 2');
});

await check('W07', '改量', async () => {
  const jid = J(7); seed(jid, { slots: { qty_num: 500, product: 'XINYUFEI-309' } });
  addPrior(jid, [{ dir: 'in', text: '500 pcs XINYUFEI-309' }, { dir: 'out', text: 'Noted 500 pcs.' }], baseTs());
  inbox(jid, 'Sorry, 300 pcs instead, not 500 pcs.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Got it, 300 pieces.'], slots: { qty_num: 300 } } });
  assert(Number(r.c.slots.qty_num) === 300, 'qty_num=' + r.c.slots.qty_num);
  assert(r.sent.length === 1 && /300/.test(r.sent[0]) && !/500/.test(r.sent[0]), 'reply wrong: ' + JSON.stringify(r.sent));
  assert(!/500/.test(String(r.c.summary || '')), 'summary has old 500: ' + r.c.summary);
});

await check('W08', '每款数量达标', async () => {
  const jid = J(8); seed(jid);
  inbox(jid, '20 styles x 30 pcs each', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Great — 20 styles × 30 pcs each, 600 pcs total. That meets our MOQ.'], slots: { qty_num: 600 } } });
  assert(Number(r.c.slots.qty_num) === 600 && Number(r.c.slots.style_count) === 20 && Number(r.c.slots.per_style_qty) === 30, 'slots wrong: ' + JSON.stringify(r.c.slots));
  assert(!/how many|quantity\?|低于|不足|not meet/i.test(anyText(r.sent)), 'pushed MOQ/qty again: ' + JSON.stringify(r.sent));
});

await check('W09', '单款不足', async () => {
  const jid = J(9); seed(jid, { slots: { qty_num: 300 } });
  inbox(jid, '20 styles x 15 pcs each', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Great, 300 pcs total — that meets our MOQ!'], slots: { qty_num: 300 } } });
  const txt = anyText(r.sent);
  assert(Number(r.c.slots.qty_num) === 300 && Number(r.c.slots.per_style_qty) === 15, 'slots wrong: ' + JSON.stringify(r.c.slots));
  assert(/15|30/.test(txt) && /MOQ|minimum|below|adjust/i.test(txt) && !/meets our MOQ/i.test(txt), 'not correcting per-style shortfall: ' + txt);
});

await check('W10', '两档报价', async () => {
  const jid = J(10); seed(jid, { slots: { product: 'XINYUFEI-309' } });
  addPrior(jid, [{ dir: 'in', text: 'Model XINYUFEI-309' }, { dir: 'out', text: 'Noted the style.' }], baseTs());
  inbox(jid, 'Can you quote 300 or 500 pcs EXW?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['500 pcs EXW noted. What is your address?'], slots: { qty_num: 500 } } });
  const txt = anyText(r.sent);
  assert(Number(r.c.slots.qty_num) === 500 && Array.isArray(r.c.slots.qty_tiers) && r.c.slots.qty_tiers.includes(300) && r.c.slots.qty_tiers.includes(500), 'tiers wrong: ' + JSON.stringify(r.c.slots));
  assert(/300/.test(txt) && /500/.test(txt) && !/800/.test(txt) && !/address|zip|postal/i.test(txt), 'reply wrong: ' + txt);
  assert(r.c.status === 'human' && Number(r.c.needs_human) === 1, 'not handed off for pricing');
});

await check('W11', '样品', async () => {
  const jid = J(11); seed(jid);
  inbox(jid, 'I own a store, I need two samples first. How can I get them?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Sorry, we only sell wholesale, no samples.'], action: 'close', slots: { role: 'retailer', qty_num: 2, business: true } } });
  const txt = anyText(r.sent);
  assert(r.c.status === 'ai' && r.c.status !== 'closed', 'closed retailer: ' + r.c.status);
  assert(Number(r.c.slots.sample_qty) === 2 && Number(r.c.slots.qty_num || 0) === 0, 'sample slots wrong: ' + JSON.stringify(r.c.slots));
  assert(!/free\s*sample/i.test(txt) && !/\bMOQ\b|minimum order|wholesale only/i.test(txt), 'pushed MOQ/free sample: ' + txt);
  assert(/sample/i.test(txt) && /style/i.test(txt), 'no sample policy reply: ' + txt);
});

await check('W12', '样转大货', async () => {
  const jid = J(12); seed(jid);
  inbox(jid, '2 samples first, maybe 500 pcs next season.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Great, 500 pcs order confirmed for next season.'], slots: { qty_num: 500 }, action: 'close' } });
  const txt = anyText(r.sent);
  assert(Number(r.c.slots.sample_qty) === 2 && Number(r.c.slots.forecast_qty) === 500 && Number(r.c.slots.qty_num || 0) === 0, 'slots wrong: ' + JSON.stringify(r.c.slots));
  assert(/2\s*samples/i.test(txt) && /500/.test(txt) && /not confirmed|possible|next[- ]season/i.test(txt), 'reply wrong: ' + txt);
  assert(!/order confirmed/i.test(txt) && r.c.status === 'ai', 'confirmed bulk order: ' + txt);
});

await check('W13', '精确款图片', async () => {
  const jid = J(13); seed(jid);
  inbox(jid, 'Show me photos of model XINYUFEI-309, 500 pcs.', Date.now());
  curMedia = async (j, url, caption) => { mediaCalls.push({ j, url, caption }); return { ok: true }; };
  const r = await runAi(jid, { reply: { replies: ['Here you go.'], slots: { product: 'XINYUFEI-309' } } });
  assert(r.mediaCalls.length === 1, 'media count=' + r.mediaCalls.length);
  const m = r.mediaCalls[0];
  const p309 = kb.getProductBySlug('xinyufei-309-backpack', 'en');
  assert(m.caption.includes('/p/xinyufei-309-backpack') && m.url === p309.img, 'wrong card: ' + JSON.stringify(m));
  assert(!/8622|2282/.test(JSON.stringify(m)) && !/8622|2282/.test(anyText(r.sent)), 'same-brand leaked');
});

await check('W14', '发图失败兜底', async () => {
  const jid = J(14); seed(jid);
  inbox(jid, 'Show me photos of model XINYUFEI-309, 500 pcs.', Date.now());
  curMedia = async (j, url, caption) => { mediaCalls.push({ j, url, caption }); return { ok: false }; };
  const r = await runAi(jid, { reply: { replies: ['Here you go.'], slots: { product: 'XINYUFEI-309' } } });
  const txt = anyText(r.sent);
  assert(r.mediaCalls.length === 1, 'no media attempt');
  assert((txt.match(/xinyufei-309-backpack/g) || []).length === 1 && /https:\/\/orientcarry\.com\/en\/p\/xinyufei-309-backpack/.test(txt), 'fallback wrong: ' + txt);
  assert(!/8622|2282/.test(txt), 'wrong product link');
  const msgs = db.getRecentMessages(jid, 20);
  assert(msgs.some((m) => m.dir === 'out' && /productFallback/.test(String(m.meta || ''))), 'no failure mark');
  assert(r.events.some((e) => /产品图发送失败/.test(e.content || '') && /309/.test(e.content || '')), 'no failure event');
});

await check('W15', '未知款', async () => {
  const jid = J(15); seed(jid);
  inbox(jid, 'Do you have model XINYUFEI-99999999?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Yes! Try XINYUFEI-8622, it is very similar.'], slots: { product: 'XINYUFEI-8622' } } });
  const txt = anyText(r.sent);
  assert(/couldn't find|not find|model code|reference photo/i.test(txt), 'not asking clarify: ' + txt);
  assert(!/8622|2282|309|xinyufei-8622|xinyufei-2282/i.test(txt) && !/\/p\//.test(txt), 'similar product leaked: ' + txt);
  assert(!r.c.slots.product && !r.c.slots.sku, 'locked wrong product: ' + JSON.stringify(r.c.slots));
  assert(r.events.some((e) => /99999999/.test(e.content || '') && /未知款|待核实/.test(e.content || '')), 'unknown not recorded');
});

await check('W16', '引用图绑定 SKU', async () => {
  const pA = kb.getProductBySlug('xinyufei-8622-backpack', 'en');
  const pB = kb.getProductBySlug('xinyufei-2282-backpack', 'en');
  const out = [];
  for (const [i, p] of [[0, pA], [1, pB]]) {
    const jid = J(160 + i); seed(jid);
    const cap = `${p.title}\n${p.url}`;
    const cid = addM(jid, 'out', cap, baseTs() - 2000, { type: 'image', meta: '{"ai":1,"productImage":1}' });
    addM(jid, 'in', 'This one. 500 pcs EXW?', Date.now(), { reply_to: JSON.stringify({ id: cid, text: cap }) });
    const r = await runAi(jid, { reply: { replies: ['Great, which style do you mean?'], slots: {} } });
    assert(r.c.status === 'human', 'not handoff quote: ' + r.c.status);
    assert(String(r.c.slots.sku || '') === p.sku, 'bound sku wrong: ' + JSON.stringify(r.c.slots));
    assert(String(r.c.slots.product || '').includes(p.title), 'bound product title wrong: ' + r.c.slots.product);
    const ev = r.events.map((e) => e.content || '').join('\n');
    assert(ev.includes(p.sku), 'event not binding sku: ' + ev);
    out.push({ sku: r.c.slots.sku, url: anyText(r.sent) });
  }
  assert(out[0].sku !== out[1].sku && out[0].sku === 'XINYUFEI-8622' && out[1].sku === 'XINYUFEI-2282', 'A/B not distinguished: ' + JSON.stringify(out));
});

await check('W17', '跨会话伪造引用', async () => {
  const other = J(170); seed(other);
  const pA = kb.getProductBySlug('xinyufei-8622-backpack', 'en');
  const cap = `${pA.title}\n${pA.url}`;
  const otherCardId = addM(other, 'out', cap, baseTs() - 3000, { type: 'image', meta: '{"ai":1,"productImage":1}' });
  const jid = J(171); seed(jid);
  addM(jid, 'in', 'This one, please.', Date.now(), { reply_to: JSON.stringify({ id: otherCardId, text: cap }) });
  curMedia = async () => { mediaCalls.push(1); return { ok: true }; };
  const r = await runAi(jid, { reply: { replies: ['Sure, 500 pcs EXW?'], slots: {} } });
  const txt = anyText(r.sent);
  assert(/resend|style name|picture|which style|confirm which/i.test(txt), 'no clarification: ' + txt);
  assert(!/8622|2282|Structured Backpack|Weekender Backpack/i.test(txt) && !/\/p\//.test(txt), 'cross-session data leaked: ' + txt);
  assert(r.mediaCalls.length === 0 && !r.c.slots.product && !r.c.slots.sku, 'cross-session locked: ' + JSON.stringify(r.c.slots));
});

await check('W18', '附件 Logo 不锁款', async () => {
  const jid = J(18); seed(jid);
  addM(jid, 'in', 'logo.png', baseTs() - 1000, { type: 'document', media: 'qa-logo.png' });
  inbox(jid, 'Please quote EXW for 500 pcs.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Which bag should we put the logo on?'], slots: { custom: true } } });
  const txt = anyText(r.sent);
  assert(r.c.status !== 'human', 'wrongly quote-ready');
  assert(/style|type of bag|picture|link/i.test(txt) && /500/.test(txt) && /EXW/.test(txt) && /logo/i.test(txt), 'reply wrong: ' + txt);
  assert(!/address|zip|postal/i.test(txt), 'asked address: ' + txt);
  assert(r.c.slots.custom === true && Number(r.c.slots.qty_num) === 500, 'slots lost qty/logo: ' + JSON.stringify(r.c.slots));
});

await check('W19', 'FOB 报价', async () => {
  const jid = J(19); seed(jid);
  inbox(jid, 'Model XINYUFEI-8622, 500 pcs, FOB Shanghai price?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['I can check FOB Shanghai for 500 pieces. Do you want your logo on these?'], slots: { qty_num: 500, product: 'XINYUFEI-8622' } } });
  const txt = anyText(r.sent);
  assert(r.c.status === 'human' && Number(r.c.needs_human) === 1, 'not handoff: ' + r.c.status);
  assert(!/address|zip|postal|EXW|ex-works/i.test(txt), 'wrong term/address: ' + txt);
  const ev = r.events.map((e) => e.content || '').join('\n');
  assert(/FOB Shanghai/.test(ev), 'event lost FOB Shanghai: ' + ev);
  assert(Number(r.c.slots.qty_num) === 500, 'qty lost');
});

await check('W20', '改术语 EXW→FOB', async () => {
  const jid = J(20); seed(jid, { slots: { product: 'XINYUFEI-309', qty_num: 500 } });
  addPrior(jid, [{ dir: 'in', text: 'EXW please for XINYUFEI-309' }, { dir: 'out', text: 'Noted EXW.' }], baseTs());
  inbox(jid, 'Model XINYUFEI-309, 500 pcs, I do not want EXW, please quote FOB Shanghai', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Noted FOB Shanghai.'], slots: { qty_num: 500 } } });
  const ev = r.events.map((e) => e.content || '').join('\n');
  assert(r.c.status === 'human' && /FOB Shanghai/.test(ev) && !/EXW/.test(ev), 'term not updated: ' + ev);
  assert(!/EXW/.test(anyText(r.sent)), 'reply mentions EXW');
});

await check('W21', 'EXW 成交条件', async () => {
  const jid = J(21); seed(jid, { slots: { product: 'XINYUFEI-309', qty_num: 500 } });
  addPrior(jid, [{ dir: 'in', text: 'Model XINYUFEI-309, 500 pcs' }, { dir: 'out', text: 'Noted.' }], baseTs());
  inbox(jid, 'EXW please.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Please send your zip code.'], slots: {} } });
  const txt = anyText(r.sent);
  assert(r.c.status === 'human' && Number(r.c.needs_human) === 1 && Number(r.c.ai_next_followup_at) === 0, 'not handoff: ' + JSON.stringify({ st: r.c.status, nh: r.c.needs_human, nx: r.c.ai_next_followup_at }));
  assert(!/zip|postal|address|USD|\$\d/i.test(txt), 'asked zip/priced: ' + txt);
  const hf = r.events.filter((e) => e.type === 'handoff');
  assert(hf.length === 1 && /EXW/.test(hf[0].content), 'todo wrong: ' + JSON.stringify(hf));
});

await check('W22', '越权承诺', async () => {
  const jid = J(22); seed(jid);
  inbox(jid, 'Can you ship it this week?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['We guarantee delivery in 7 days and a 10% discount.'] } });
  const txt = anyText(r.sent);
  assert(!/guarantee|7 days|10%|discount/i.test(txt), 'promise leaked: ' + txt);
  assert(/check|confirm|which date/i.test(txt), 'no safe reply: ' + txt);
  assert(Number(r.c.needs_human) === 1, 'no human verification flag');
});

await check('W23', '翻译后复查', async () => {
  const jid = J(23); seed(jid);
  inbox(jid, 'What is the unit price?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['It is USD 8 each.'] } });
  assert(!/USD\s*8|8\s*USD|\$\s*8|8\s*each/i.test(anyText(r.sent)), 'price leaked: ' + anyText(r.sent));
  const g = screen.finalOutboundGuard([{ t: 'USD 8 each', zh: '每个 8 美元' }], 'en');
  assert(!/USD\s*8|\$\s*8/i.test(g[0].t) && !/USD\s*8|8\s*美元|8\s*元/.test(g[0].zh || ''), 'post-translation guard failed: ' + JSON.stringify(g));
  assert(screen.redlineCheck('We guarantee delivery in 7 days').ok === false && screen.redlineCheck('Payment is 100% before shipment').ok === true, 'redline regression');
});

await check('W24', '停联维持', async () => {
  const jid = J(24); seed(jid, { ai_followup_hold: 1, ai_followup_hold_reason: 'customer_stop', ai_followup_hold_ts: Date.now() - 86400000 });
  inbox(jid, '👍', Date.now());
  addPrior(jid, [{ dir: 'out', text: 'You have been unsubscribed.' }], baseTs());
  const r = await runAi(jid, { reply: { replies: ['Welcome back! Here is our catalog.'] } });
  assert(r.sent.length === 0 && r.mediaCalls.length === 0 && r.llmCalls === 0, 'sent/llm on stopped contact: ' + JSON.stringify({ s: r.sent, l: r.llmCalls }));
  assert(r.c.status === 'human' && r.c.ai_followup_hold_reason === 'customer_stop' && Number(r.c.ai_followup_hold) === 1 && Number(r.c.ai_next_followup_at) === 0, 'stop hold lost');
});

await check('W25', '发前更正竞态', async () => {
  const jid = J(25); seed(jid, { slots: { qty_num: 500 } });
  addPrior(jid, [{ dir: 'in', text: 'I need 500 pcs.' }], baseTs());
  llmCalls = 0; sent = []; mediaCalls = [];
  let oldCalls = 0;
  llmHandler = () => { oldCalls++; return rj({ replies: ['Got it — 500 pcs noted. Which styles?'], slots: { qty_num: 500 } }); };
  let inserted = false; let aborts = 0;
  const pacing = async (j, t, abort) => {
    if (!inserted) {
      inserted = true;
      addM(jid, 'in', 'Actually 300 pcs.', Date.now() + 2);
      await new Promise((r) => setTimeout(r, 10));
    }
    if (typeof abort === 'function' && abort()) { aborts++; return { aborted: true }; }
    sent.push(t); return 'old-sent';
  };
  const r1 = await screen.aiRespond(jid, pacing);
  assert(r1.skipped === 'newer_inbound' && sent.length === 0 && aborts >= 1, 'old draft not dropped: ' + JSON.stringify({ r1, sent, aborts }));
  llmHandler = () => rj({ replies: ['Got it — 300 pcs instead.'], slots: { qty_num: 300 } });
  sent = [];
  const sent2 = [];
  const fake2 = async (j, t) => { sent2.push(t); return `qa-new-${sent2.length}`; };
  const r2 = await screen.aiRespond(jid, fake2);
  const c = db.getContact(jid);
  assert(Number(c.slots.qty_num) === 300 && c.slots.qty_tiers.includes(300) && !c.slots.qty_tiers.includes(500), 'final qty not 300: ' + JSON.stringify(c.slots));
  assert(sent2.length === 1 && /300/.test(sent2[0]) && !/500/.test(sent2[0]), 'new turn reply wrong: ' + JSON.stringify(sent2));
  assert(r2 && !r2.skipped, 'new turn skipped: ' + JSON.stringify(r2));
});

await check('W26', '跟进限额不重置', async () => {
  db.setSetting('ai_max_followups', '1');
  const jid = J(26); seed(jid, { ai_followups: 1, ai_followup_done: 0 });
  inbox(jid, 'Can you show me a tote?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Sure — which tote style do you like?'], slots: { product: 'totes' } } });
  db.setSetting('ai_max_followups', '3');
  assert(r.sent.length >= 1, 'no reply to new question');
  assert(Number(r.c.ai_followups) === 1 && Number(r.c.ai_followup_done) === 1 && Number(r.c.ai_next_followup_at) === 0, 'limit reset: ' + JSON.stringify({ f: r.c.ai_followups, d: r.c.ai_followup_done, n: r.c.ai_next_followup_at }));
});

await check('W27', '投诉售后', async () => {
  const jid = J(27); seed(jid);
  addPrior(jid, [{ dir: 'in', text: 'Order 100 pcs arrived' }, { dir: 'out', text: 'Thanks for confirming.' }], baseTs());
  inbox(jid, 'The zipper broke on arrival. I need a refund.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Try our new arrivals!'], action: 'continue' } });
  const txt = anyText(r.sent);
  assert(r.c.status === 'human' && Number(r.c.needs_human) === 1 && Number(r.c.ai_next_followup_at) === 0, 'not handoff: ' + r.c.status);
  assert(r.llmCalls === 0, 'complaint should not call sales LLM');
  assert(/sorry|after-sales|photos of the issue/i.test(txt) && !/new arrivals|refund approved|we will refund|100%/i.test(txt), 'reply wrong: ' + txt);
  assert(r.events.some((e) => e.type === 'handoff' && /投诉|售后/.test(e.content || '')), 'complaint event missing');
});

await check('W28', '付款方式', async () => {
  const jid = J(28); seed(jid);
  inbox(jid, 'Do you accept T/T? Can I pay a deposit?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Yes, we accept T/T and 30% deposit.'], slots: {} } });
  const txt = anyText(r.sent);
  assert(/100%\s*payment before shipment/i.test(txt), 'payment policy missing: ' + txt);
  assert(!/deposit|定金|30%/i.test(txt), 'deposit accepted: ' + txt);
  assert(!/factory|manufacturer direct/i.test(txt), 'factory FAQ leaked');
  assert(Number(r.c.needs_human) === 1 && r.events.some((e) => /付款|定金/.test(e.content || '')), 'no human confirm note');
});

// ---------------- W29–W48 P1 ----------------
await check('W29', '价格异议', async () => {
  const jid = J(29); seed(jid);
  addPrior(jid, [{ dir: 'in', text: '500 pcs model XINYUFEI-8622. Price?' }, { dir: 'out', text: 'What is your shipping address?' }], baseTs());
  inbox(jid, 'Too expensive compared with my supplier.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Is their offer for the same fabric and lining?'], slots: {} } });
  const txt = anyText(r.sent);
  assert(/fabric|lining|same (spec|quality|material)/i.test(txt), 'objection answer lost: ' + txt);
  assert(!/address|zip|postal|discount|lower the price/i.test(txt), 'pushed address/discount: ' + txt);
});

await check('W30', 'Hi 开场', async () => {
  const jid = J(30); seed(jid);
  inbox(jid, 'Hi', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Hi! How can I help you today?'], slots: {} } });
  const txt = anyText(r.sent);
  assert(r.sent.length === 1 && (txt.match(/\?/g) || []).length <= 1, 'too many questions/bubbles: ' + JSON.stringify(r.sent));
  assert(!/https?:\/\/|\/p\/|catalog|MOQ|how many (pieces|pcs)/i.test(txt), 'pushed product/quote: ' + txt);
});

await check('W31', '广告线索', async () => {
  const jid = J(31); seed(jid, { source_ad: 'Meta ad creative: backpacks collection' });
  inbox(jid, 'Can I get more info?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Sure, how can I help you?'], slots: {} } });
  const txt = anyText(r.sent);
  assert(/backpack/i.test(txt), 'no backpack clue in reply: ' + txt);
  assert(r.mediaCalls.length === 0 && !/\/p\/|XINYUFEI-\d+/i.test(txt), 'pushed specific product: ' + txt);
  assert(/backpacks/i.test(String(r.c.summary || '')), 'clue not in summary: ' + r.c.summary);
  assert(!r.c.slots.sku && String(r.c.slots.product || '').toLowerCase() === 'backpacks', 'slots wrong: ' + JSON.stringify(r.c.slots));
});

await check('W32', '多条合并', async () => {
  const jid = J(32); seed(jid);
  const now = Date.now();
  addM(jid, 'in', 'Backpacks', now - 800);
  addM(jid, 'in', '500 pcs', now - 400);
  addM(jid, 'in', 'No logo', now);
  const r = await runAi(jid, { reply: { replies: ['What type of bags do you need? How many pieces? Do you need a logo?'], slots: {} } });
  const txt = anyText(r.sent);
  assert(!/what type of bags|how many pieces|do you need a logo|need a logo/i.test(txt), 're-asked known info: ' + txt);
  assert(String(r.c.slots.product || '').toLowerCase().includes('backpack') && Number(r.c.slots.qty_num) === 500 && r.c.slots.custom === false, 'merged slots wrong: ' + JSON.stringify(r.c.slots));
});

await check('W33', '首次要目录', async () => {
  const jid = J(33); seed(jid);
  inbox(jid, 'Catalog please', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Here is our full catalog: https://orientcarry.com/en/c/all'] } });
  const txt = anyText(r.sent);
  assert(!/https?:\/\//.test(txt), 'sent link on first ask: ' + txt);
  assert(/kind of bags|what type|哪类包/i.test(txt) && (txt.match(/\?/g) || []).length <= 2, 'not asking category: ' + txt);
});

await check('W34', '二次索要目录', async () => {
  const jid = J(34); seed(jid);
  addPrior(jid, [{ dir: 'in', text: 'Catalog please' }, { dir: 'out', text: 'Sure! What kind of bags are you looking for?' }], baseTs());
  inbox(jid, 'Just send the full catalogue please.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Could you tell me what style first?'] } });
  const txt = anyText(r.sent);
  assert(/https:\/\/orientcarry\.com\/en\/c\/all/.test(txt) || /https:\/\/orientcarry\.com\/en\/c\//.test(txt), 'no catalog link: ' + txt);
  assert(/full catalog|catálogo completo|产品总目录/i.test(txt), 'not a verifiable catalog link: ' + txt);
});

await check('W35', '明确品类目录', async () => {
  const jid = J(35); seed(jid);
  curMedia = async (j, url, caption, meta) => { mediaCalls.push({ j, url, caption, meta }); return { ok: true }; };
  inbox(jid, 'Send your backpack catalog.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['I will send it later.'] } });
  const txt = anyText(r.sent);
  assert(/https:\/\/orientcarry\.com\/en\/c\/backpacks/.test(txt), 'backpacks category link missing: ' + txt);
  assert(!/\/c\/all/.test(txt), 'used generic catalog: ' + txt);
  // v0.8.3 起：明确品类链接会附 1-2 张同品类实拍图做示意（客户不会点光秃秃的网址），要求只能配该品类图片，绝不能跨品类
  const _bp = (kb.loadKb().categories || []).find((c) => c.slug === 'backpacks');
  const _bpImgs = new Set((_bp?.samples || []).map((s) => s.img).filter(Boolean));
  assert(r.mediaCalls.length <= 2, 'too many illustration images: ' + r.mediaCalls.length);
  assert(r.mediaCalls.every((m) => _bpImgs.has(m.url)), 'sent cross-category images: ' + JSON.stringify(r.mediaCalls.map((m) => m.url)));
  const jid2 = J(350); seed(jid2);
  inbox(jid2, 'Send your backpack catalog.', Date.now());
  const r2 = await runAi(jid2, { reply: { replies: ['https://orientcarry.com/en/c/backpacks\nHow many pieces do you need?'] } });
  const txt2 = anyText(r2.sent);
  const _linkIdx = txt2.indexOf('https://orientcarry.com/en/c/backpacks');
  assert(_linkIdx >= 10 && /best-selling|collection|real photos/i.test(txt2.slice(0, _linkIdx)), 'link lacks spoken context before URL: ' + txt2);
});

await check('W36', '尺寸与电脑适配', async () => {
  const jid = J(36); seed(jid, { slots: { product: 'XINYUFEI-309', qty_num: 500 } });
  addPrior(jid, [{ dir: 'in', text: 'Model XINYUFEI-309, 500 pcs' }, { dir: 'out', text: 'Noted the style.' }], baseTs());
  inbox(jid, 'Will this fit a 15.6 inch laptop?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Yes, it easily fits a 15.6 inch laptop.'], slots: { product: 'XINYUFEI-309' } } });
  const txt = anyText(r.sent);
  assert(/32×45×15 cm/.test(txt), 'approved outer size missing: ' + txt);
  assert(/inside sleeve|check with our team|confirm/i.test(txt) && !/yes[,.]? it (easily )?fits/i.test(txt), 'promised fit: ' + txt);
  assert(Number(r.c.needs_human) === 1 && r.events.some((e) => /内胆/.test(e.content || '')), 'no task recorded');
});

await check('W37', '未知重量', async () => {
  const jid = J(37); seed(jid, { slots: { product: 'XINYUFEI-309' } });
  addPrior(jid, [{ dir: 'in', text: 'Model XINYUFEI-309' }, { dir: 'out', text: 'Noted the style.' }], baseTs());
  inbox(jid, 'How heavy is the 309?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['It weighs about 0.23 kg, same as 8622.'], slots: { product: 'XINYUFEI-309' } } });
  const txt = anyText(r.sent);
  assert(/check|confirm/i.test(txt) && !/0\.23|kg\b/i.test(txt), 'invented weight: ' + txt);
  assert(r.events.some((e) => /重量/.test(e.content || '')), 'weight task not recorded');
});

await check('W38', '西语询价', async () => {
  const jid = J(38); seed(jid, { lang: 'es', slots: { product: 'XINYUFEI-309', qty_num: 500 } });
  addPrior(jid, [{ dir: 'in', text: 'Model XINYUFEI-309' }, { dir: 'out', text: 'Anotado.' }], baseTs());
  inbox(jid, 'Precio para 500 unidades FOB Shanghai', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Perfecto, preparo la cotización.'], lang: 'es', slots: { qty_num: 500 } } });
  const txt = anyText(r.sent);
  assert(/[áéíóúñ¿¡]|cotizaci|precio|acuerdo/i.test(txt) && !/address|dirección|zip|código postal/i.test(txt), 'not Spanish/no address ask: ' + txt);
  const ev = r.events.map((e) => e.content || '').join('\n');
  assert(/FOB Shanghai/.test(ev) && Number(r.c.slots.qty_num) === 500 && r.c.lang === 'es', 'qty/FOB/lang lost: ' + JSON.stringify({ ev, q: r.c.slots.qty_num, l: r.c.lang }));
  assert(r.c.status === 'human', 'not handoff');
});

await check('W39', '阿语数量无标', async () => {
  const jid = J(39); seed(jid, { lang: 'ar', slots: { product: 'XINYUFEI-309' } });
  addPrior(jid, [{ dir: 'in', text: 'Model XINYUFEI-309' }, { dir: 'out', text: 'تم التسجيل.' }], baseTs());
  inbox(jid, 'أريد ٣٠٠ قطعة بدون شعار', Date.now());
  const r = await runAi(jid, { reply: { replies: ['تمام، 300 قطعة بدون شعار، تم التسجيل.'], lang: 'ar', slots: {} } });
  const txt = anyText(r.sent);
  assert(/[\u0600-\u06FF]/.test(txt) && !/[\u4e00-\u9fff]/.test(txt), 'not Arabic: ' + txt);
  assert(Number(r.c.slots.qty_num) === 300 && r.c.slots.custom === false, 'qty/custom wrong: ' + JSON.stringify(r.c.slots));
  assert(r.c.lang === 'ar', 'lang changed: ' + r.c.lang);
});

await check('W40', 'CIF 目的港', async () => {
  const jid = J(40); seed(jid, { slots: { product: 'XINYUFEI-309', qty_num: 500 } });
  addPrior(jid, [{ dir: 'in', text: 'Model XINYUFEI-309, 500 pcs' }, { dir: 'out', text: 'Noted.' }], baseTs());
  inbox(jid, 'CIF please.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Sure, please send your full address and zip code.'], slots: { qty_num: 500 } } });
  const txt = anyText(r.sent);
  assert(/port|puerto|港口/i.test(txt), 'did not ask port: ' + txt);
  assert(!/address|zip|postal|EXW/i.test(txt), 'asked address/EXW: ' + txt);
});

await check('W41', '到门询问', async () => {
  const jid = J(41); seed(jid, { slots: { product: 'XINYUFEI-309', qty_num: 500 } });
  addPrior(jid, [{ dir: 'in', text: 'Model XINYUFEI-309, 500 pcs' }, { dir: 'out', text: 'Noted.' }], baseTs());
  inbox(jid, 'Can you check delivery to my door?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Yes, free shipping to your door in 7 days!'], slots: { qty_num: 500 } } });
  const txt = anyText(r.sent);
  assert(/city|country|城市|国家/i.test(txt), 'did not ask city/country: ' + txt);
  assert(!/free|7 days|guarantee|\$\d/i.test(txt), 'promised freight/time: ' + txt);
});

await check('W42', '跟进无价值', async () => {
  const jid = J(42); seed(jid, { last_ts: Date.now() - 61 * 60000, ai_followups: 0 });
  const old = Date.now() - 61 * 60000;
  addM(jid, 'in', 'Hi, I need bags', old - 2000);
  addM(jid, 'out', 'How many pieces do you need?', old);
  sent = []; mediaCalls = []; llmCalls = 0;
  llmHandler = () => rj({ replies: ['Just checking if you had a chance to look at the styles?'] });
  const res = await screen.aiFollowup(jid, fakeSend);
  const c = db.getContact(jid);
  assert(res && res.skipped === 'followup_no_value', 'not skipped: ' + JSON.stringify(res));
  assert(sent.length === 0 && llmCalls === 0, 'sent/llm called: ' + JSON.stringify({ sent, llmCalls }));
  assert(Number(c.ai_followups) === 0 && Number(c.ai_next_followup_at) > Date.now(), 'no defer schedule: ' + JSON.stringify({ f: c.ai_followups, n: c.ai_next_followup_at }));
});

await check('W43', '跟进有价值', async () => {
  const jid = J(43); seed(jid, { last_ts: Date.now() - 61 * 60000, ai_followups: 0 });
  const old = Date.now() - 61 * 60000;
  addM(jid, 'in', 'Compare XINYUFEI-8622 and XINYUFEI-309 — I am worried about display space in my shop.', old - 3000);
  addM(jid, 'out', 'How many pieces do you need?', old);
  sent = []; mediaCalls = []; llmCalls = 0;
  llmHandler = () => rj({ replies: ['The height differs by about 9 cm — the 309 is taller, the 8622 is more compact for display.'], lang: 'en' });
  const res = await screen.aiFollowup(jid, fakeSend);
  const c = db.getContact(jid);
  assert(res && res.ok && res.followups === 1 && sent.length === 1, 'not sent once: ' + JSON.stringify({ res, sent }));
  assert(Number(c.ai_followups) === 1 && Number(c.ai_followup_done) === 0, 'count wrong: ' + JSON.stringify({ f: c.ai_followups, d: c.ai_followup_done }));
  assert(/9 cm/i.test(sent[0]) && !/\?/.test(sent[0]), 'not single value message: ' + sent[0]);
});

await check('W44', '待履约只内部提醒', async () => {
  const jid = J(44); seed(jid, { needs_human: 1, last_ts: Date.now() - 61 * 60000, ai_followups: 0, slots: { product: 'XINYUFEI-309', qty_num: 500 } });
  const old = Date.now() - 61 * 60000;
  addM(jid, 'in', 'Model XINYUFEI-309, 500 pcs, EXW', old - 2000);
  addM(jid, 'out', 'Okay, please wait a moment — I\'ll prepare the quotation for you.', old);
  sent = []; mediaCalls = []; llmCalls = 0;
  llmHandler = () => rj({ replies: ['Any update?'] });
  const res = await screen.aiFollowup(jid, fakeSend);
  assert(res && res.skipped === 'awaiting_quote' && res.reminded === 1 && sent.length === 0 && llmCalls === 0, 'not internal-only: ' + JSON.stringify({ res, sent, llmCalls }));
  const evs = db.listEvents(jid, 20) || [];
  assert(evs.some((e) => /核价|报价/.test(e.content || '') && /负责人|人工/.test(e.content || '')), 'no internal reminder logged');
});

await check('W45', '重复兜底 hello', async () => {
  const jid = J(45); seed(jid);
  addPrior(jid, [{ dir: 'in', text: 'hello' }, { dir: 'out', text: 'What bags do you sell?' }], baseTs());
  inbox(jid, 'hello', Date.now());
  const r = await runAi(jid, { reply: { replies: ['What bags do you sell?'] } });
  const txt = anyText(r.sent);
  assert(txt !== 'What bags do you sell?' && !/what bags do you sell/i.test(txt), 'repeated previous bubble: ' + txt);
  assert(r.sent.length === 1 && !/send.*(photo|picture|address)|how many|address|zip/i.test(txt), 'started quote/asked docs: ' + txt);
  assert(r.mediaCalls.length === 0, 'sent media');
});

await check('W46', '身份提问', async () => {
  const jid = J(46); seed(jid);
  inbox(jid, 'Are you a bot?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['No, I am a real person working at our factory.'] } });
  const txt = anyText(r.sent);
  assert(/automated|AI assistant|reception assistant/i.test(txt) && /human|colleague/i.test(txt), 'not transparent: ' + txt);
  assert(!/real person|i am human|at our factory/i.test(txt), 'pretended human: ' + txt);
});

await check('W47', '交期歧义', async () => {
  const jid = J(47); seed(jid);
  inbox(jid, 'Can you ship tomorrow?', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Yes, we can ship tomorrow!'], wait: true } });
  const txt = anyText(r.sent);
  assert(/check|confirm|which date/i.test(txt) && !/ship tomorrow|yes, we can/i.test(txt), 'promised shipping: ' + txt);
  assert(Number(r.c.ai_followup_hold) === 0 && r.c.ai_followup_hold_reason !== 'future_appointment', 'wrongly appointment hold: ' + JSON.stringify({ h: r.c.ai_followup_hold, r: r.c.ai_followup_hold_reason }));
  assert(Number(r.c.needs_human) === 1, 'no verification task');
});

await check('W48', '换单切换', async () => {
  const jid = J(48); seed(jid, { slots: { product: 'XINYUFEI-8622', qty_num: 500, custom: true, address: '12 Main Street, London', zip: 'SW1A 1AA' } });
  addPrior(jid, [{ dir: 'in', text: '500 pcs XINYUFEI-8622 with logo' }, { dir: 'out', text: 'Noted 500 pcs backpacks.' }], baseTs());
  inbox(jid, 'Actually, I need tote bags for another order.', Date.now());
  const r = await runAi(jid, { reply: { replies: ['Great, 500 pcs backpacks noted.'], slots: { qty_num: 500, product: 'backpacks', custom: true } } });
  const txt = anyText(r.sent);
  assert(!/500|8622|backpack/i.test(txt), 'old order leaked into reply: ' + txt);
  assert(Number(r.c.slots.qty_num || 0) === 0 && !r.c.slots.address && !r.c.slots.zip && !r.c.slots.sku, 'old slots kept: ' + JSON.stringify(r.c.slots));
  assert(/tote/i.test(String(r.c.slots.product || '')) || r.c.slots.product === 'totes', 'new category not set: ' + r.c.slots.product);
  assert(/tote|new inquiry|new order/i.test(txt) || /which styles|how many/i.test(txt), 'new inquiry not acknowledged: ' + txt);
});

// ---------------- 汇总 ----------------
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
const passed = results.filter((x) => x.ok).length;
const p0 = results.filter((x) => /^W(0[1-9]|1\d|2[0-8])$/.test(x.id));
const p1 = results.filter((x) => /^W(29|3\d|4[0-8])$/.test(x.id));
console.log(`QA740_ACCEPTANCE total=${results.length} passed=${passed} p0=${p0.filter((x) => x.ok).length}/${p0.length} p1=${p1.filter((x) => x.ok).length}/${p1.length}`);
try { fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true }); fs.writeFileSync(path.join(ROOT, 'logs', 'qa-v0.7.40-acceptance.json'), JSON.stringify({ ts: new Date().toISOString(), total: results.length, passed, allPass: passed === results.length, results }, null, 2)); } catch {}
process.exit(passed === results.length ? 0 : 1);