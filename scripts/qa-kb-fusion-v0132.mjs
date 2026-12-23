// v0.13.2 QA：融合知识库（通用历史库 + 行业库 + 当前启用方法/政策）后端融合检索、统一界面结构、增删改保留、移动端长按复制修复
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-kbfusion-'));
fs.mkdirSync(path.join(tmp, 'industry'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'data/kb/sales_playbook.json'), path.join(tmp, 'sales_playbook.json'));
fs.copyFileSync(path.join(ROOT, 'data/kb/industry/bags.json'), path.join(tmp, 'industry/bags.json'));
process.env.WSAI_PLAYBOOK_FILE = path.join(tmp, 'sales_playbook.json');
process.env.WSAI_INDUSTRY_FILE = path.join(tmp, 'industry/bags.json');
process.env.WSAI_INDUSTRY = 'bags';
process.env.KB_BACKUP_DISABLE = '1';

const { getKbManageData, mutateKb, exportKbDownload } = await import('../src/kbmanage.js');
const { fusedHistoryContext, fusedKnowledgeStats, reviewRuleStats } = await import('../src/reception-review.js');
const { curatedSalesContext } = await import('../src/reception-knowledge.js');

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('PASS', name); }
  catch (e) { console.error('FAIL', name, e.message); process.exitCode = 1; }
};

const d = getKbManageData();
test('统一知识库数据包含方法/政策/通用/行业/补充五类', () => {
  const u = d.unified;
  assert.ok(u && u.sections.length >= 120);
  assert.equal(u.methodCount, 40);
  assert.equal(u.policyCount, 8);
  assert.equal(u.generalCount, d.general.count);
  assert.equal(u.industryCount, d.industry.count);
  assert.deepEqual([...new Set(u.sections.map((s) => s.source))].sort(), ['general', 'industry', 'method', 'notes']);
  assert.ok(u.sections.some((s) => s.library === 'method' && s.items.every((i) => i.format === 'method')));
  assert.ok(u.sections.some((s) => s.id === 'policy.policies' && s.readonly));
  assert.ok(u.sections.some((s) => s.id === 'general.review_rules'));
  assert.ok(u.sections.some((s) => s.id === 'industry.review_rules'));
  assert.ok(u.sections.some((s) => s.special === 'notes'));
  assert.ok(u.receptionHash);
});
test('融合检索实体覆盖全部历史章节且安全过滤', () => {
  const st = fusedKnowledgeStats();
  assert.ok(st.entries > 500, `entries=${st.entries}`);
  const q = 'Your price is too high, another supplier is cheaper. What is your MOQ?';
  const out = fusedHistoryContext(q, 'new', { maxLines: 2, budget: 460 });
  assert.ok(out.includes('融合') || out.includes('[通用·'));
  assert.ok(out.length <= 900);
  assert.ok(!/\bUSD\s*\d|免费样品|假装真人|我们是工厂|deposit\s*\d/i.test(out), 'unsafe line leaked');
});
test('不同意图召回对应章节（catalog / shipping / quality / payment）', () => {
  for (const [q, re] of [
    ['Can you send catalog and pictures of handbags?', /目录|画册|图片|catalog/i],
    ['How much is shipping to Dubai?', /运费|物流|交期|shipping/i],
    ['Quality is my biggest worry, are you a real factory?', /质量|验货|工厂|trust|quality/i],
    ['Do you accept deposit or credit terms?', /付款|全款|付款方式|payment/i],
  ]) {
    const out = fusedHistoryContext(q, 'new', { maxLines: 3, budget: 700 });
    assert.ok(out, `no recall for ${q}`);
    assert.match(out, re, `unrelated recall for ${q}: ${out.slice(0, 160)}`);
  }
});
test('接待上下文注入融合知识库参考', () => {
  const ctx = curatedSalesContext('Your price is too high, another supplier is cheaper', {}, 'new');
  assert.ok(ctx.includes('融合知识库参考'));
  assert.ok(ctx.includes('[通用·') || ctx.includes('[箱包·'));
  assert.ok(ctx.length < 2600, `ctx too long: ${ctx.length}`);
  assert.equal(curatedSalesContext('hello', {}, 'followup'), '跟进只补与客户需求相关且尚未告知的确凿信息。无新增价值就replies=[]。不催回复，不重问，不自行改变系统跟进次数与时刻。');
});
test('增删改保留：通用库新增/修改/删除同步进入统一视图且不动行业库', () => {
  const g = d.general.sections.find((s) => s.id === 'core');
  const beforeCount = g.count;
  const add = mutateKb({ library: 'general', section: 'core', action: 'add', text: 'QA融合测试条目-唯一标记A' });
  let d1 = getKbManageData();
  let sg = d1.unified.sections.find((s) => s.id === 'general.core');
  assert.equal(sg.count, beforeCount + 1);
  assert.equal(d1.industry.count, d.industry.count);
  const item = sg.items[sg.count - 1];
  assert.equal(item.text, 'QA融合测试条目-唯一标记A');
  const upd = mutateKb({ library: 'general', section: 'core', action: 'update', index: item.i, text: 'QA融合测试条目-已修改', expectHash: item.hash });
  let d2 = getKbManageData();
  assert.equal(d2.unified.sections.find((s) => s.id === 'general.core').items[item.i].text, 'QA融合测试条目-已修改');
  mutateKb({ library: 'general', section: 'core', action: 'delete', index: item.i, expectHash: upd.hash });
  let d3 = getKbManageData();
  assert.equal(d3.unified.sections.find((s) => s.id === 'general.core').count, beforeCount);
});
test('增删改保留：行业库新增/修改/删除同步进入统一视图', () => {
  const before = d.industry.count;
  const add = mutateKb({ library: 'industry', section: 'dialogue_tips', action: 'add', text: 'QA融合行业测试条目' });
  let d1 = getKbManageData();
  let si = d1.unified.sections.find((s) => s.id === 'industry.dialogue_tips');
  const item = si.items[si.count - 1];
  assert.equal(item.text, 'QA融合行业测试条目');
  mutateKb({ library: 'industry', section: 'dialogue_tips', action: 'delete', index: item.i, expectHash: item.hash });
  let d2 = getKbManageData();
  assert.equal(d2.unified.industryCount, before);
});
test('融合整库导出包含通用/行业/方法/政策', () => {
  const ex = exportKbDownload('unified', '');
  assert.match(ex.filename, /融合知识库/);
  assert.ok(ex.data.general?.sections?.length >= 100);
  assert.ok(ex.data.industry?.sections?.length === 4);
  assert.equal(ex.data.methods.length, 40);
  assert.ok(ex.data.policies.length >= 8);
  const cat = exportKbDownload('unified', 'general.core');
  assert.equal(cat.data.category.id, 'core');
  const method = exportKbDownload('unified', 'method.general');
  assert.equal(method.data.items.length, 26);
});
test('前端统一知识库界面结构（无分离历史页签）', () => {
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/workbench.css'), 'utf8');
  assert.ok(idx.includes('融合知识库'));
  assert.ok(idx.includes('data-kblib="all"'));
  assert.ok(!idx.includes('>当前接待知识<'));
  assert.ok(!idx.includes('>历史通用库<'));
  assert.ok(!idx.includes('>历史行业库<'));
  assert.ok(idx.includes('id="kbMethodFields"'));
  assert.ok(app.includes('function kbUnified()'));
  assert.ok(app.includes("downloadKb('unified')"));
  assert.ok(app.includes('saveMethodEditor'));
  assert.ok(css.includes('.kb-source-badge'));
});
test('移动端长按复制修复 + 禁缩放保持', () => {
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/workbench.css'), 'utf8');
  assert.match(idx, /maximum-scale=1[^>]*user-scalable=no/);
  assert.ok(!app.includes('lpTimer'), 'custom long-press timer should be removed');
  assert.ok(app.includes("addEventListener('contextmenu'"));
  assert.ok(app.includes("if (coarse || touch) return;"));
  assert.ok(css.includes('-webkit-user-select: text !important; user-select: text !important;'));
  assert.ok(css.includes('-webkit-touch-callout: default !important;'));
  assert.ok(app.includes('gesturestart'));
  assert.ok(app.includes('touches.length > 1'));
});
console.log(JSON.stringify({ passed, total: passed + (process.exitCode ? 1 : 0), stats: reviewRuleStats() }));