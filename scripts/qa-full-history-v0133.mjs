// v0.13.3 QA：完整对话记录喂给 AI、AI 主导（模板不覆盖）、销售技巧注入、目录链接策略
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-fullhist-'));
Object.assign(process.env, { DATA_DIR: data, NODE_ENV: 'test', WSAI_INDUSTRY: 'bags', KB_BACKUP_DISABLE: '1', LLM_API_KEY: 'offline' });
const db = await import('../src/db.js');
const sc = await import('../src/screen.js');
const { fullTranscriptWithStats } = await import('../src/sales-history.js');
const { coachingContext, SALES_COACH_CORE } = await import('../src/sales-coaching.js');
const settings = db.allSettings();

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('PASS', name); }
  catch (e) { console.error('FAIL', name, e.message); process.exitCode = 1; }
};

const jid = 'qa_fullhist_1@s.whatsapp.net';
const now = Date.now() - 100000;
db.db.prepare(`INSERT OR REPLACE INTO contacts (jid, phone, name, country, lang, status, created_ts, last_ts, needs_human, slots) VALUES (?, ?, ?, ?, ?, 'ai', ?, ?, 0, '{}')`).run(jid, '923000001', 'QA Full Hist', 'France', 'en', now, now);
for (let i = 0; i < 80; i++) {
  const inbound = i % 2 === 0;
  const text = i === 30
    ? 'New order — another inquiry: I also need travel bags later, but first remember TOKEN_30_LYON'
    : `UNIQUE_MSG_${String(i).padStart(2, '0')}_${inbound ? 'buyer' : 'seller'}_payload_${'x'.repeat(60 + i)}`;
  db.addMessage({ id: `qafh-${i}`, jid, dir: inbound ? 'in' : 'out', sender: inbound ? 'customer' : 'ai', type: 'text', text, translated: inbound ? `中文译意_${i}` : '', ts: now + i * 1000, wa_ts: now + i * 1000, ack: inbound ? 3 : 1 });
}
const contact = db.getContact(jid);
const history = db.getRecentMessages(jid, 24);

test('full transcript keeps all 80 messages (no 240/6000 clipping, no new-order reset)', () => {
  const rows = db.getConversationMessages(jid);
  assert.equal(rows.length, 80);
  const t = fullTranscriptWithStats(rows, { jid });
  assert.equal(t.total, 80);
  assert.equal(t.included, 80);
  assert.equal(t.truncated, false);
  for (let i = 0; i < 80; i++) { if (i === 30) continue; assert.ok(t.text.includes(`UNIQUE_MSG_${String(i).padStart(2, '0')}`), `missing message ${i}`); }
  assert.ok(t.text.includes('TOKEN_30_LYON'));
  assert.ok(t.text.includes('中文译意：中文译意_30') || t.text.includes('中文译意_30'));
});

test('buildMessages feeds complete transcript + full-history header + sales coaching', () => {
  const msgs = sc.buildMessages(contact, history, settings, {});
  assert.equal(msgs.length, 2);
  const sys = msgs[0].content;
  const user = msgs[1].content;
  assert.ok(user.includes('完整来往记录'));
  assert.ok(user.includes('共 80 条'));
  assert.ok(user.includes('未截断、未省略'));
  assert.ok(user.includes('UNIQUE_MSG_00_buyer'));
  assert.ok(user.includes('UNIQUE_MSG_79_seller'));
  assert.ok(user.includes('TOKEN_30_LYON'));
  assert.ok(sys.includes('先读懂完整对话'));
  assert.ok(sys.includes('SALES') || sys.includes(SALES_COACH_CORE.slice(0, 12)));
  assert.ok(sys.includes('互惠') || sys.includes('先给价值'));
  assert.ok(sys.includes('不是台词'));
  assert.ok(!/多问题一次问齐·硬规则/.test(sys), 'old rigid hard-rule block should be removed');
});

test('coachingContext extracts focused sales tips from skill learnings', () => {
  const a = coachingContext('Can you send me the catalog and price for handbags?');
  assert.ok(a.includes('先给再问') || a.includes('客户想先看东西'));
  assert.ok(a.includes('价格'));
  const b = coachingContext('I need to think about it and talk to my partner next week.');
  assert.ok(b.includes('犹豫') || b.includes('空间'));
  const c = coachingContext('Your price is too expensive, another supplier is cheaper.', 'followup');
  assert.ok(c.includes('比价') || c.includes('嫌贵') || c.includes('沉默跟进'));
});

test('catalog policy: unknown kind asks first; known kind + explicit ask allows target link', () => {
  const askOnly = [{ dir: 'in', text: 'Can you send me your catalog?', translated: '' }];
  const p1 = sc.buildSalesPolicy(askOnly, {}, [], 'Can you send me your catalog?');
  assert.equal(p1.needsKindFirst, true);
  assert.equal(p1.canShare, false);
  const known = [{ dir: 'in', text: 'Can you send me your handbags catalog?', translated: '' }];
  const p2 = sc.buildSalesPolicy(known, { product: 'womens-bags' }, [], 'Can you send me your handbags catalog?', { categorySlug: 'womens-bags' });
  assert.equal(p2.needsKindFirst, false);
  assert.equal(p2.canShare, true);
  assert.equal(p2.autoLink, true);
});

test('no proactive links when customer does not ask for materials', () => {
  const chat = [{ dir: 'in', text: 'Hi, I am looking for women handbags for my boutique.', translated: '' }];
  const p = sc.buildSalesPolicy(chat, { product: 'womens-bags' }, [], 'Hi, I am looking for women handbags for my boutique.', { categorySlug: 'womens-bags' });
  assert.equal(p.asked, false);
  assert.equal(p.canShare, false);
  assert.equal(p.autoLink, false);
});

test('mixed-style / MOQ question does not false-trigger catalog link (EN + translated ZH)', () => {
  const t1 = 'Thanks, checking the link now. These look nice! If I order, how many pcs can I mix per style?';
  const p1 = sc.buildSalesPolicy([{ dir: 'in', text: t1, translated: '' }], { product: 'womens-bags' }, [], t1, { categorySlug: 'womens-bags' });
  assert.equal(p1.asked, false);
  assert.equal(p1.autoLink, false);
  const zhTxt = '如果下单的话，每个款式可以混多少件？';
  const p2 = sc.buildSalesPolicy([{ dir: 'in', text: zhTxt, translated: '' }], { product: 'womens-bags' }, [], zhTxt, { categorySlug: 'womens-bags' });
  assert.equal(p2.asked, false);
  assert.equal(p2.autoLink, false);
});

test('channelKnown strips redundant shop/online/wholesale clause but keeps quantity question', () => {
  const out = sc.stripKnownInfoQuestions(
    [{ t: 'How many pieces are you thinking for the first order, and is it for a shop, online store, or wholesale? I’ll guide you from there.', zh: '第一批大概想做多少件？是卖实体店、网店还是批发？我顺着帮你推荐。' }],
    { lang: 'en', channelKnown: true },
  );
  assert.equal(out.length, 1);
  assert.ok(/how many pieces/i.test(out[0].t));
  assert.ok(!/shop, online store, or wholesale/i.test(out[0].t));
  assert.ok(/多少件/.test(out[0].zh));
  assert.ok(!/实体店|网店|批发/.test(out[0].zh));
});

test('link prompt lets AI write naturally without forcing split template bubbles', () => {
  const msgs = sc.buildMessages(contact, history, settings, {});
  const sys = msgs[0].content;
  assert.ok(!/链接单独放另一条气泡/.test(sys));
  assert.ok(/系统会自动拆条/.test(sys));
});

console.log(`\n${passed} passed`);