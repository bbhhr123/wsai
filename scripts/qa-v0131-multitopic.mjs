// v0.13.1 多问题一次问齐集成回归（隔离 DATA_DIR + mock LLM）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa131-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.LLM_API_KEY = 'qa131-key-00000000000000000000000000';
process.env.WSAI_INDUSTRY = 'bags';
const pbFile = path.join(tmp, 'sales_playbook.json');
const indFile = path.join(tmp, 'bags.json');
fs.copyFileSync(path.join(ROOT, 'data/kb/sales_playbook.json'), pbFile);
fs.copyFileSync(path.join(ROOT, 'data/kb/industry/bags.json'), indFile);
process.env.WSAI_PLAYBOOK_FILE = pbFile;
process.env.WSAI_INDUSTRY_FILE = indFile;
const kbTmp = path.join(tmp, 'kb.json');
fs.copyFileSync(path.join(ROOT, 'data/kb/kb.json'), kbTmp);
process.env.WSAI_KB_FILE = kbTmp;

const ORIGINAL_FETCH = globalThis.fetch.bind(globalThis);
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const db = await import(modUrl('src/db.js'));
const screen = await import(modUrl('src/screen.js'));

let llmCalls = 0;
globalThis.fetch = async (url, init) => {
  if (!String(url).includes('/chat/completions')) return ORIGINAL_FETCH(url, init);
  llmCalls++;
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify({
    replies: [{ t: "I'll check with our team whether we can meet your target date before confirming, when exactly do you need them to arrive?", zh: '' }],
    lang: 'en', slots: { product: 'womens-bags' }, action: 'continue', summary: 'QA',
    profile: { stage: 'contacted', note: 'QA', deal_value: 0, tags: [] },
    next_followup_minutes: 0, wait_for_customer: false,
  }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

db.setSetting('ai_global', '1');
db.setSetting('agent_name', '高');
db.setSetting('agent_name_en', 'Gao');
db.setSetting('moq_style', '30');
db.setSetting('moq_order', '300');

let seq = 0;
let sent = [];
screen.setSendFn(async (j, t) => { sent.push(String(t)); return `qa131-${++seq}`; });
screen.setMediaSendFn(async () => ({ ok: true }));

const jid = '923000000160@s.whatsapp.net';
db.touchContact(jid, 'QA C0160', '');
db.updateContact(jid, { status: 'ai', needs_human: 0, lang: 'en', source_ad: '', ai_followup_on: 0, slots: {}, summary: '', grade: '', score: 0, bot_turns: 0, last_ts: 0 });
const now = Date.now();
db.addMessage({ id: 'm1', jid, dir: 'in', sender: 'customer', type: 'text', text: 'Hi', translated: '', media: '', ts: now - 60000, wa_ts: now - 60000, ack: 0, ack_ts: 0, meta: '', reply_to: '' });
db.addMessage({ id: 'm2', jid, dir: 'out', sender: 'ai', type: 'text', text: 'Hi! This is Gao from Orient Carry 👋 How can I help you today?', translated: '', media: '', ts: now - 50000, wa_ts: now - 50000, ack: 1, ack_ts: now - 50000, meta: '{"ai":1}', reply_to: '' });
const msg = `Hi Gao, I am interested in ladies handbags. Please send me:
1. Catalogue with photos and price per piece
2. Minimum order quantity (MOQ)
3. Can I order a sample first?
4. Total cost with shipping to Hyderabad, Pakistan
5. Does this include customs duty and taxes?
6. Delivery time and payment method
Thank you.`;
db.addMessage({ id: 'm3', jid, dir: 'in', sender: 'customer', type: 'text', text: msg, translated: '', media: '', ts: now, wa_ts: now, ack: 0, ack_ts: 0, meta: '', reply_to: '' });

const res = await screen.aiRespond(jid, async (j, t) => { sent.push(String(t)); return `qa131-${++seq}`; });
const all = sent.join('\n');
const checks = [
  ['两个气泡逐条回答 + 销售反问', sent.length === 2],
  ['第一条包含 MOQ 30/300', /30 pcs per style and 300 pcs per order/i.test(all)],
  ['第一条包含样品收费说明', /Samples are chargeable/i.test(all)],
  ['第一条包含运费与关税核实说明', /shipping and total cost/i.test(all) && /Customs duty & taxes/i.test(all)],
  ['第一条包含交期与 100% 付款', /Delivery time/i.test(all) && /100% before shipment/i.test(all)],
  ['第二条按女包问数量/销售渠道，不追问托特/斜挎细分款式', /how many pieces/i.test(sent[1] || '') && /shop|online|wholesale/i.test(sent[1] || '') && !/totes|crossbody|shoulder/i.test(sent[1] || '')],
  ['没有直接发链接', !/https?:\/\/orientcarry\.com/i.test(all)],
  ['不再只回一句干巴的交期追问', !/whether we can meet your target date before confirming, when exactly/i.test(all)],
  ['调用了模型但被确定性多问题守卫正确接管', llmCalls === 1 && res && res.action !== 'close'],
];
let failed = 0;
for (const [name, ok] of checks) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name);
  if (!ok) failed++;
}
console.log(`v0.13.1 多问题集成回归 ${checks.length - failed}/${checks.length} PASS`);
if (sent.length) console.log('--- sent bubbles ---\n' + sent.map((x, i) => `[${i + 1}] ${x}`).join('\n---\n'));
try { db.db.close(); } catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
if (failed) process.exit(1);