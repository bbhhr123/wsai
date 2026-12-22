// v0.8.10 回归：官网链接纠错 + 目录链接分两条消息发送（第二条纯链接）
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-v0810-'));
fs.mkdirSync(path.join(data, 'kb', 'industry'), { recursive: true });
for (const f of ['kb.json', 'reception.json', 'sales_playbook.json', 'image_index.json', 'industry/bags.json']) {
  fs.copyFileSync(path.join('data/kb', f), path.join(data, 'kb', f));
}
Object.assign(process.env, { DATA_DIR: data, NODE_ENV: 'test', WSAI_INDUSTRY: 'bags', KB_BACKUP_DISABLE: '1', LLM_API_KEY: 'offline' });
const sc = await import('../src/screen.js');
const kb = await import('../src/kb.js');
const links = kb.siteLinks('en');
const base = 'https://orientcarry.com';
const results = [];
const ok = (name, fn) => { try { fn(); results.push([name, 'PASS']); } catch (e) { results.push([name, 'FAIL ' + e.message]); } };

ok('L1 错路由 /products/womens-bags 自动纠正为 /c/womens-bags', () => {
  const r = sc.sanitizeOfficialLinks([{ t: 'Sure! Here is our handbag collection: https://orientcarry.com/en/products/womens-bags, see anything?' }], { links, categorySlug: 'womens-bags' });
  assert.ok(r[0].t.includes(`${base}/en/c/womens-bags`), r[0].t);
  assert.ok(!r[0].t.includes('/products/womens-bags'), r[0].t);
});
ok('L2 错路由 /products/<product-slug> 纠正为 /p/<slug>', () => {
  const r = sc.sanitizeOfficialLinks([{ t: 'See https://orientcarry.com/en/products/ss-28111-bag' }], { links });
  assert.equal(r[0].t, `See ${base}/en/p/ss-28111-bag`);
});
ok('L3 合法分类/总目录/产品链接保持不变', () => {
  const src = `Here: ${base}/en/c/womens-bags\nCatalog: ${base}/en/products\nItem: ${base}/en/p/ss-w65062-tote-bag`;
  const r = sc.sanitizeOfficialLinks([{ t: src }], { links });
  assert.equal(r[0].t, src);
});
ok('L4 未知错路由回退到真实目录/分类', () => {
  const r = sc.sanitizeOfficialLinks([{ t: 'Link: https://orientcarry.com/en/products/does-not-exist' }], { links, categorySlug: 'womens-bags' });
  assert.equal(r[0].t, `Link: ${base}/en/c/womens-bags`);
});
ok('S1 回复含链接 -> 拆成说明 + 纯链接两条，链接固定在第二条', () => {
  const replies = [{ t: "Sure! Here's our handbags collection, lots of styles to browse: https://orientcarry.com/en/products/womens-bags, see anything you like?", zh: '好的！这是我们的女包系列，很多款式：https://orientcarry.com/en/products/womens-bags，有喜欢的吗？', }];
  const fixed = sc.sanitizeOfficialLinks(replies, { links, categorySlug: 'womens-bags' });
  const out = sc.splitLinkBubbles(fixed, { lang: 'en', links, categorySlug: 'womens-bags' });
  assert.equal(out.length, 2, JSON.stringify(out));
  assert.ok(!/https?:\/\//.test(out[0].t), '第一条不应含链接: ' + out[0].t);
  assert.ok(/real photos|handbag|collection/i.test(out[0].t), out[0].t);
  assert.equal(out[1].t, `${base}/en/c/womens-bags`);
  assert.ok(!/https?:\/\//.test(out[0].zh), '中文也应去掉链接: ' + out[0].zh);
});
ok('S2 裸链接经 ensureLinkHasContext -> 拆成两条', () => {
  const replies = [{ t: 'https://orientcarry.com/en/c/womens-bags', zh: 'https://orientcarry.com/en/c/womens-bags' }];
  const ctx = sc.ensureLinkHasContext(replies, { lang: 'en', links, categorySlug: 'womens-bags' });
  const out = sc.splitLinkBubbles(ctx, { lang: 'en', links, categorySlug: 'womens-bags' });
  assert.equal(out.length, 2, JSON.stringify(out));
  assert.ok(/best-selling/i.test(out[0].t), out[0].t);
  assert.equal(out[1].t, `${base}/en/c/womens-bags`);
});
ok('S3 目录模板多链接 -> 只保留一条主链接第二条，说明第一条', () => {
  const replies = [{ t: `Our catalog: ${base}/en/products\nCustom: ${base}/en/custom`, zh: `总目录：${base}/en/products\n定制：${base}/en/custom` }];
  const out = sc.splitLinkBubbles(replies, { lang: 'en', links, matched: [], categorySlug: '' });
  assert.equal(out.length, 2, JSON.stringify(out));
  assert.equal(out[1].t, `${base}/en/products`);
  assert.ok(/catalog/i.test(out[0].t), out[0].t);
  assert.ok(!/https?:\/\//.test(out[0].t));
});
ok('S4 前面已有寒暄气泡 -> 合并成第一条说明，链接仍为第二条', () => {
  const replies = [{ t: 'Hi! Great to hear from you.', zh: '您好！很高兴收到您的消息。' }, { t: 'Here is our collection: https://orientcarry.com/en/c/womens-bags', zh: '这是女包系列：https://orientcarry.com/en/c/womens-bags' }];
  const out = sc.splitLinkBubbles(replies, { lang: 'en', links, categorySlug: 'womens-bags' });
  assert.equal(out.length, 2, JSON.stringify(out));
  assert.equal(out[1].t, `${base}/en/c/womens-bags`);
  assert.ok(out[0].t.startsWith('Hi!'), out[0].t);
  assert.ok(!/https?:\/\//.test(out[0].t));
});
ok('S5 中文客户：链接双条、说明口语中文、不出现英文模板', () => {
  const replies = [{ t: '这是我们的女包系列，下面有实拍图：https://orientcarry.com/zh/c/womens-bags', zh: '这是我们的女包系列，下面有实拍图：https://orientcarry.com/zh/c/womens-bags' }];
  const out = sc.splitLinkBubbles(replies, { lang: 'zh', links: kb.siteLinks('zh'), categorySlug: 'womens-bags' });
  assert.equal(out.length, 2, JSON.stringify(out));
  assert.ok(/女包/.test(out[0].t), out[0].t);
  assert.ok(!/https?:\/\//.test(out[0].t));
  assert.ok(/\/c\/womens-bags$/.test(out[1].t), out[1].t);
});
ok('S6 产品页链接：拆条后第一条有标题说明，第二条是产品 URL', () => {
  const replies = [{ t: `This is Everyday Tote Bag in Nylon — see more details and photos here: ${base}/en/p/ss-w65062-tote-bag`, zh: `这款是 Everyday Tote Bag in Nylon，看详情：${base}/en/p/ss-w65062-tote-bag` }];
  const out = sc.splitLinkBubbles(replies, { lang: 'en', links, categorySlug: 'totes' });
  assert.equal(out.length, 2, JSON.stringify(out));
  assert.ok(/Everyday Tote|details/i.test(out[0].t), out[0].t);
  assert.equal(out[1].t, `${base}/en/p/ss-w65062-tote-bag`);
});
ok('S7 拆分幂等：再次执行分条不会重复发链接/重复加说明', () => {
  const replies = [{ t: `Sure! Here are our Women’s Bags — real photos below. https://orientcarry.com/en/c/womens-bags`, zh: '好的，这是女包系列，下面有实拍图。' }];
  const once = sc.splitLinkBubbles(replies, { lang: 'en', links, categorySlug: 'womens-bags' });
  const twice = sc.splitLinkBubbles(once, { lang: 'en', links, categorySlug: 'womens-bags' });
  assert.equal(once.length, 2, JSON.stringify(once));
  assert.equal(twice.length, 2, JSON.stringify(twice));
  assert.equal(twice[1].t, `${base}/en/c/womens-bags`);
  assert.equal((twice[1].t.match(/https?:\/\//g) || []).length, 1);
});
ok('S8 已有具体建议+品类词：保留建议并补一句有实拍图/下条发链接，不丢失问题', () => {
  const replies = [{ t: "For students, I'd compare a backpack for books with a tote for lighter days. Will they usually carry a laptop? https://orientcarry.com/en/c/backpacks", zh: '对学生，我会对比装书的双肩包和轻便托特包。他们通常带笔记本吗？' }];
  const out = sc.splitLinkBubbles(replies, { lang: 'en', links, categorySlug: 'backpacks' });
  assert.equal(out.length, 2, JSON.stringify(out));
  assert.ok(/students/i.test(out[0].t), out[0].t);
  assert.ok(/real photos/i.test(out[0].t), out[0].t);
  assert.ok(/laptop\?/.test(out[0].t), out[0].t);
  assert.equal(out[1].t, `${base}/en/c/backpacks`);
});
ok('S9 短泛化说明（Here is the collection）→ 补全品类名+实拍说明', () => {
  const replies = [{ t: "Here's the collection: https://orientcarry.com/en/c/womens-bags", zh: '这是系列：https://orientcarry.com/en/c/womens-bags' }];
  const out = sc.splitLinkBubbles(replies, { lang: 'en', links, categorySlug: 'womens-bags' });
  assert.equal(out.length, 2, JSON.stringify(out));
  assert.ok(/women['’]s bags/i.test(out[0].t), out[0].t);
  assert.ok(/real photos/i.test(out[0].t), out[0].t);
});
ok('S10 西语短说明缺品类词 → 补本地化品类+实拍说明并保留问句（有标点间隔）', () => {
  const esLinks = kb.siteLinks('es');
  const replies = [{ t: 'Aquí tienes algunos estilos de nuestra colección, fotos reales abajo. Mira la colección completa aquí: https://orientcarry.com/es/c/backpacks ¿Cuántas unidades buscas?', zh: '这是我们的系列，下面有实拍图。看完整系列：https://orientcarry.com/es/c/backpacks 你要多少件？' }];
  const out = sc.splitLinkBubbles(replies, { lang: 'es', links: esLinks, categorySlug: 'backpacks' });
  assert.equal(out.length, 2, JSON.stringify(out));
  assert.ok(/Mochilas/.test(out[0].t), out[0].t);
  assert.ok(/fotos reales/i.test(out[0].t), out[0].t);
  assert.ok(/completa\.\s+¿Cuántas unidades buscas\?/.test(out[0].t), out[0].t);
  assert.equal(out[1].t, 'https://orientcarry.com/es/c/backpacks');
});
for (const [n, r] of results) console.log((r === 'PASS' ? 'PASS ' : 'FAIL ') + n + (r === 'PASS' ? '' : ' ' + r));
const fails = results.filter((x) => x[1] !== 'PASS');
console.log(`v0.8.10 链接/分条回归 ${results.length - fails.length}/${results.length} PASS`);
process.exit(fails.length ? 1 : 0);
