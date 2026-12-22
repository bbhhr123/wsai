// v0.7.45 回归：商机漏斗/输单原因、AI 画像标签白名单、知识库融合链路、去掉销售看板入口
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-v0745-'));
Object.assign(process.env, { DATA_DIR: data, NODE_ENV: 'test', WSAI_INDUSTRY: 'bags', KB_BACKUP_DISABLE: '1', LLM_API_KEY: 'offline' });
let db, sc, rk;
try {
  db = await import('../src/db.js');
  sc = await import('../src/screen.js');
  rk = await import('../src/reception-knowledge.js');
  const reviewMod = await import('../src/reception-review.js');
  const results = [];
  const ok = (name, fn) => { try { fn(); results.push([name, 'PASS']); } catch (e) { results.push([name, 'FAIL ' + e.message]); } };

  ok('F1 漏斗按阶段统计人数与意向金额', () => {
    const a = '1@s.whatsapp.net', b = '2@s.whatsapp.net', c = '3@s.whatsapp.net';
    db.touchContact(a, 'Buyer A', 'other'); db.updateContact(a, { stage: 'new', deal_value: 1000 });
    db.touchContact(b, 'Buyer B', 'other'); db.updateContact(b, { stage: 'quoted', deal_value: 2500 });
    db.touchContact(c, 'Buyer C', 'other'); db.updateContact(c, { stage: 'lost', deal_value: 800, lost_reason: '价格太高', lost_ts: 123456 });
    const f = db.funnelStats();
    const m = Object.fromEntries(f.stages.map((s) => [s.stage, s]));
    assert.equal(m.new.count, 1); assert.equal(m.quoted.count, 1); assert.equal(m.quoted.value, 2500);
    assert.equal(m.lost.count, 1); assert.equal(f.lostTotal, 1);
    assert.equal(f.lostReasons[0].reason, '价格太高'); assert.equal(f.lostReasons[0].count, 1);
    assert.equal(f.lostRows.length, 1); assert.equal(f.lostRows[0].lost_reason, '价格太高');
    assert.ok(f.reasons.includes('交期/运费'));
  });

  ok('F2 输单原因只有固定选项（LOST_REASONS 常量）', () => {
    assert.equal(db.LOST_REASONS.length, 8);
    assert.ok(db.LOST_REASONS.includes('价格太高') && db.LOST_REASONS.includes('其他'));
  });

  ok('P1 AI 画像标签只接受白名单 + 槽位自动派生', () => {
    const out = sc.mergeTags('', ['瞎写的标签', '电商', '价格敏感'], '', { role: 'retailer', custom: true, timeline: 'lt1m' });
    const list = out.split(',');
    assert.ok(list.includes('电商')); assert.ok(list.includes('价格敏感'));
    assert.ok(!list.includes('瞎写的标签'), '非白名单词应被过滤：' + out);
    assert.ok(list.includes('门店') && list.includes('定制') && list.includes('急单'), '槽位派生标签缺失：' + out);
  });

  ok('P2 AI 标签不允许伪造交易结果', () => {
    const out = sc.mergeTags('', ['已成交', '已报价', '高意向'], '');
    assert.ok(!out.includes('已成交') && !out.includes('已报价'), out);
  });

  ok('P3 人工标签保留不被 AI 覆盖', () => {
    const out = sc.mergeTags('老客户,重点客户', ['电商'], '');
    assert.ok(out.startsWith('老客户,重点客户'), out);
    assert.ok(out.includes('电商'));
  });

  ok('K1 知识库融合：技能方法论 + 行业术语低优先级接入同一链路', () => {
    const out = rk.curatedSalesContext('Hi, I need 500 pcs backpack, PU leather or Oxford? what is MOQ and price?', { product: 'backpacks', qty_num: 500 }, 'new');
    assert.ok(out.includes('技能包·'), '缺少技能方法论补充：' + out);
    assert.ok(out.includes('PU leather') || out.includes('leather'), '缺少行业术语补充：' + out);
    assert.ok(out.includes('补充参考'), '缺少低优先级补充标识');
    // v0.8.0 起本地也带复盘规则：方法卡仍严格 ≤3 张；复盘补充 ≤1 行标题 + 2 条规则；低优先级补充 ≤1 行
    const __lines = out.split('\n').filter(Boolean);
    assert.ok(__lines.filter((l) => l.startsWith('[')).length <= 3, '方法卡超出 3 张预算');
    assert.ok(__lines.length <= 7, '超出总预算（3 方法卡 + 复盘标题 + 2 规则 + 1 补充）：' + __lines.length);
  });

  ok('K1b 方法卡/复盘已占满 3 行时不挤入补充（预算纪律）', () => {
    const out = rk.curatedSalesContext('student school logo laptop private label pictures cheap wholesale sample for my own brand');
    assert.ok(out.split('\n').filter(Boolean).length <= 3, '超出 3 行预算');
    assert.ok(!out.includes('补充参考'), '满预算时不应追加补充');
  });

  ok('K2 跟进阶段不注入方法论/复盘补充（保持跟进纪律）', () => {
    const out = rk.curatedSalesContext('any update? just following up', {}, 'followup');
    assert.ok(!out.includes('补充参考') && !out.includes('复盘补充规则'), out.slice(0, 80));
  });

  ok('K3 补充规则安全过滤：未核准承诺/冒充真人一律拦截', () => {
    assert.equal(reviewMod.isSafeRuleLine('我们是工厂，可以免费寄样'), false);
    assert.equal(reviewMod.isSafeRuleLine('假装真人和客户聊天，不要说自己是AI'), false);
    assert.equal(reviewMod.isSafeRuleLine('先问清用途和数量再推荐款式。'), true);
  });

  ok('U1 UI 已去掉销售看板入口并新增商机漏斗页', () => {
    const root = path.resolve('.');
    const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
    const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    assert.ok(!/data-dt="board"/.test(html), '仍存在销售看板 Tab 入口');
    assert.ok(/data-dt="funnel"/.test(html), '缺少商机漏斗 Tab');
    assert.ok(html.includes('id="funnelPane"'), '缺少漏斗面板容器');
    assert.ok(app.includes("state.docsTab = 'quotation'"), '工作台默认页未改为报价单');
    assert.ok(app.includes("api('/api/funnel')"), '前端未调用 /api/funnel');
    assert.ok(app.includes('pfLostReason'), '资料卡缺少输单原因选择');
    assert.ok(app.includes('data-tagfilter'), '画像标签缺少点击筛选');
  });

  ok('U2 后端漏斗接口与资料保存字段已接线', () => {
    const root = path.resolve('.');
    const srv = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
    assert.ok(srv.includes("app.get('/api/funnel'"), '缺少 /api/funnel');
    assert.ok(srv.includes('lost_reason'), '资料保存未处理 lost_reason');
    assert.ok(srv.includes('db.LOST_REASONS.includes'), '输单原因未做白名单校验');
  });

  for (const [n, r] of results) console.log(r.startsWith('PASS') ? `PASS ${n}` : `FAIL ${n} :: ${r}`);
  const failed = results.filter(([, r]) => !r.startsWith('PASS')).length;
  console.log(`v0.7.45 回归 ${results.length - failed}/${results.length} PASS`);
  if (failed) process.exitCode = 1;
} finally {
  try { db?.db?.close?.(); } catch {}
}