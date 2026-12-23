import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-catkind-'));
Object.assign(process.env, { DATA_DIR: data, NODE_ENV: 'test', WSAI_INDUSTRY: 'bags', KB_BACKUP_DISABLE: '1', LLM_API_KEY: 'offline', KB_BACKUP_DISABLE_OVERRIDE: '1' });

const sc = await import('../src/screen.js');
const { directAnswer } = await import('../src/reception-policy.js');
const { bagDiscovery, salesAdvice } = await import('../src/bag-discovery.js');
const { pictureLink } = await import('../src/sales-guide.js');

const links = { base: 'orientcarry.com', catalog: 'https://orientcarry.com/en/products', categories: 'https://orientcarry.com/en/collections', custom: 'https://orientcarry.com/en/custom', quote: '', category: (s) => `https://orientcarry.com/en/c/${s}` };
const settings = { moq_style: 30, moq_order: 300 };

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('PASS', name); } catch (e) { console.error('FAIL', name, e.message); process.exitCode = 1; } };

const firstAsk = [{ dir: 'in', text: 'Can you send me your catalog?', translated: '' }];
test('first catalog ask: consult, no link, asks kind', () => {
  const p = sc.buildSalesPolicy(firstAsk, {}, [], 'Can you send me your catalog?');
  assert.equal(p.consult, true);
  assert.equal(p.needsKindFirst, true);
  assert.equal(p.canShare, false);
  assert.equal(p.autoLink, false);
  const ask = sc.catalogKindAsk('en', { known: false });
  assert.match(ask.t, /what kind of bags/i);
  assert.doesNotMatch(ask.t, /orientcarry\.com/);
  const out = sc.enforceLinkAndPromise([{ t: ask.t, zh: ask.zh }], { policy: p, quote: {}, links, matched: [], lang: 'en', history: firstAsk });
  assert.equal(out.length, 1);
  assert.doesNotMatch(out[0].t, /orientcarry\.com/);
  assert.match(out[0].t, /what kind of bags/i);
});

test('first catalog ask with model link: link stripped, no direct catalog', () => {
  const p = sc.buildSalesPolicy(firstAsk, {}, [], 'Can you send me your catalog?');
  const out = sc.enforceLinkAndPromise([{ t: 'Sure! Here is our catalog: https://orientcarry.com/en/products', zh: '' }], { policy: p, quote: {}, links, matched: [], lang: 'en', history: firstAsk });
  assert.ok(out.every(r => !/orientcarry\.com/.test(r.t)));
});

test('handbags catalog ask with known kind: no kind question, link allowed, still no sub-style interrogation', () => {
  const h = [{ dir: 'in', text: 'Please send me handbags catalog', translated: '' }];
  const p = sc.buildSalesPolicy(h, { product: 'womens-bags' }, [], 'Please send me handbags catalog', { categorySlug: 'womens-bags' });
  // v0.13.3：客户已明确说 handbags，不再反问品类/细分款，直接给女包分类链接
  assert.equal(p.consult, false);
  assert.equal(p.needsKindFirst, false);
  assert.equal(p.canShare, true);
  assert.equal(p.autoLink, true);
  const ask = sc.catalogKindAsk('en', { known: true, catSlug: 'womens-bags' });
  assert.doesNotMatch(ask.t, /totes|crossbody|shoulder/i);
  assert.doesNotMatch(ask.t, /which style/i);
  assert.match(ask.t, /how many pieces/i);
  assert.match(ask.t, /shop|online|wholesale/i);
  assert.doesNotMatch(ask.t, /orientcarry\.com/);
});

test('after customer answers kind: targeted link allowed', () => {
  const h = [
    { dir: 'in', text: 'Can you send me your catalog?', translated: '' },
    { dir: 'out', text: sc.catalogKindAsk('en', { known: false }).t, zh: '' },
    { dir: 'in', text: 'Handbags please', translated: '' },
  ];
  const p = sc.buildSalesPolicy(h, { product: 'womens-bags' }, [], 'Handbags please', { categorySlug: 'womens-bags' });
  assert.equal(p.pendingAskBefore, true);
  assert.equal(p.consult, false);
  assert.equal(p.canShare, true);
  assert.equal(p.autoLink, true);
  const out = sc.enforceLinkAndPromise([{ t: 'Great choice! Handbags are one of our strongest lines. Which styles catch your eye?', zh: '' }], { policy: p, quote: {}, links, matched: [], lang: 'en', history: h });
  assert.ok(out.some(r => /orientcarry\.com\/en\/c\/womens-bags/.test(r.t)), 'should add category link');
});

test('after kind ask but customer still unclear: keep asking, no link', () => {
  const h = [
    { dir: 'in', text: 'Can you send me your catalog?', translated: '' },
    { dir: 'out', text: sc.catalogKindAsk('en', { known: false }).t, zh: '' },
    { dir: 'in', text: 'Hello? send it please', translated: '' },
  ];
  const p = sc.buildSalesPolicy(h, {}, [], 'Hello? send it please');
  assert.equal(p.pendingAskBefore, true);
  assert.equal(p.productKnown, false);
  assert.equal(p.consult, true);
  assert.equal(p.canShare, false);
  assert.equal(p.autoLink, false);
});

test('no catalog request: no proactive link', () => {
  const h = [{ dir: 'in', text: 'I need 300 handbags for my boutique', translated: '' }];
  const p = sc.buildSalesPolicy(h, { product: 'womens-bags', qty_num: 300 }, [], h[0].text, { categorySlug: 'womens-bags' });
  assert.equal(p.canShare, false);
  assert.equal(p.autoLink, false);
});

test('directAnswer catalog ask asks kind, no URL', () => {
  const ans = directAnswer({ text: 'Send me your catalog', lang: 'en', selected: null, matched: [], quote: {}, info: {}, links, settings, category: '', askingMoq: false, hasCards: false, repeated: false, preferences: {}, custom: null, policy: { canShare: false, consult: true } });
  assert.ok(ans && ans.reply);
  assert.doesNotMatch(ans.reply.t, /orientcarry\.com/);
  assert.match(ans.reply.t, /what kind of bags|Which styles/i);
});

test('directAnswer catalog after qualified can share category link', () => {
  const ans = directAnswer({ text: 'Send me your catalog', lang: 'en', selected: null, matched: [], quote: {}, info: {}, links, settings, category: 'womens-bags', askingMoq: false, hasCards: false, repeated: false, preferences: {}, custom: null, policy: { canShare: true, consult: false } });
  assert.ok(ans && ans.reply);
  assert.match(ans.reply.t, /orientcarry\.com\/en\/c\/womens-bags/);
});

test('bagDiscovery and salesAdvice do not attach links proactively', () => {
  const r1 = bagDiscovery({ text: 'What products do you have?', lang: 'en', preferences: { catalog: true, images: true }, links, context: { brand: false, channel: '' }, selected: null, category: '', hasPrice: false, previous: '' });
  assert.ok(r1 && !/orientcarry\.com/.test(r1.t));
  const r2 = salesAdvice({ text: 'My customers buy for phone keys, where do I start?', lang: 'en', compares: false, selected: null, minimum: { order: 300, style: 30 }, info: { styles: 0, perStyle: 0, qty: 0 }, links, preferences: { catalog: true, images: true } });
  assert.ok(r2 && !/orientcarry\.com/.test(r2.t));
});

test('pictureLink only returns product link for selected style', () => {
  assert.equal(pictureLink(null, 'womens-bags', links, { catalog: true, images: true }), '');
  assert.equal(pictureLink({ url: 'https://orientcarry.com/en/p/abc' }, '', links, { catalog: true, images: true }), 'https://orientcarry.com/en/p/abc');
});

test('multi-question requirements: answers every point with sales follow-up (C0160 case)', () => {
  const text = `Hi Gao, I am interested in ladies handbags. Please send me:
1. Catalogue with photos and price per piece
2. Minimum order quantity (MOQ)
3. Can I order a sample first?
4. Total cost with shipping to Hyderabad, Pakistan
5. Does this include customs duty and taxes?
6. Delivery time and payment method
Thank you.`;
  const topics = sc.detectMultiTopics(text);
  assert.ok(topics.count >= 6, 'topics=' + JSON.stringify(topics));
  const ans = sc.multiTopicAnswer({ text, lang: 'en', settings: { moq_style: 30, moq_order: 300 }, categorySlug: 'womens-bags' });
  assert.ok(ans && ans.replies.length === 2, 'should return 2 bubbles');
  const [a, b] = ans.replies;
  assert.match(a.t, /price per piece/i);
  assert.match(a.t, /MOQ/i);
  assert.match(a.t, /30 pcs per style and 300 pcs per order/i);
  assert.match(a.t, /sample first/i);
  assert.match(a.t, /Hyderabad|shipping/i);
  assert.match(a.t, /customs duty/i);
  assert.match(a.t, /Delivery time/i);
  assert.match(a.t, /100% before shipment/i);
  assert.match(a.t, /ladies’ handbags|handbags/i);
  assert.doesNotMatch(a.t, /orientcarry\.com/);
  assert.doesNotMatch(b.t, /totes|crossbody|shoulder|which 2-3 styles/i);
  assert.match(b.t, /how many pieces/i);
  assert.match(b.t, /shop|online|wholesale/i);
  assert.doesNotMatch(b.t, /ladies’ handbags/i);
  assert.equal(sc.multiTopicAnswer({ text: 'What is the delivery time?', lang: 'en', settings: {}, categorySlug: '' }), null);
});

console.log(`catalog-kind-first regression ${passed}/11 PASS`);
try { const dbm = await import('../src/db.js'); if (dbm.db && typeof dbm.db.close === 'function') dbm.db.close(); } catch {}
try { fs.rmSync(data, { recursive: true, force: true }); } catch {}