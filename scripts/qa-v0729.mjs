// v0.7.29 QA：知识库独立选项卡（分类展示/增删改）、设置迁移、十轮回归检查
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail && !cond ? ' — ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1) 语法与静态资源 / 设置迁移
for (const f of ['src/kbmanage.js', 'src/kb.js', 'src/server.js', 'public/app.js', 'scripts/review-chats.mjs']) {
  const r = spawnSync(process.execPath, ['--check', f], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) check(`语法 ${f}`, false, r.stderr.slice(0, 200));
}
const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const appjs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public/style.css'), 'utf8');
const settingsPart = idx.slice(idx.indexOf('id="settingsModal"'), idx.indexOf('id="kbEditModal"'));
check('静态资源版本与知识库界面挂载',
  /style\.css\?v=(\d+)/.test(idx) && Number(/style\.css\?v=(\d+)/.exec(idx)[1]) >= 36
  && idx.includes('id="tabKb"') && idx.includes('id="kbView"') && idx.includes('id="kbLibTabs"')
  && idx.includes('id="kbEditModal"') && css.includes('.kb-view') && css.includes('.kb-cat-select'));
check('设置页知识库信息与提示已迁移',
  !settingsPart.includes('id="kbStats"') && !settingsPart.includes('id="setKbNotes"') && !settingsPart.includes('id="setExtra"')
  && settingsPart.includes('id="setFollowEnabled"')
  && idx.slice(idx.indexOf('id="kbView"'), idx.indexOf('id="chatPane"')).includes('id="kbStats"')
  && idx.slice(idx.indexOf('id="kbView"'), idx.indexOf('id="chatPane"')).includes('id="setKbNotes"')
  && idx.slice(idx.indexOf('id="kbView"'), idx.indexOf('id="chatPane"')).includes('id="setExtra"'));
check('前端安全转义与移动端适配',
  appjs.includes('esc(it.text') && appjs.includes('esc(it.meta') && appjs.includes('esc(s.label)')
  && appjs.includes('expectHash') && css.includes('@media (max-width: 900px)') && css.includes('.kb-stat-short'));
check('旧站内 AI 复盘按钮/接口保持移除',
  !idx.includes('reviewStatus') && !idx.includes('btnReviewChats') && !appjs.includes('/api/review/') && !appjs.includes('refreshReviewStatus'));

// 准备隔离知识库文件
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa729-'));
fs.mkdirSync(path.join(tmp, 'kb', 'industry'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'data/kb/sales_playbook.json'), path.join(tmp, 'kb', 'sales_playbook.json'));
fs.copyFileSync(path.join(ROOT, 'data/kb/industry/bags.json'), path.join(tmp, 'kb', 'industry', 'bags.json'));
const playbookFile = path.join(tmp, 'kb', 'sales_playbook.json');
const industryFile = path.join(tmp, 'kb', 'industry', 'bags.json');
process.env.WSAI_PLAYBOOK_FILE = playbookFile;
process.env.WSAI_INDUSTRY_FILE = industryFile;
process.env.WSAI_INDUSTRY = 'bags';

const m = await import('../src/kbmanage.js');
const kb = await import('../src/kb.js');

// 2) 读取两库全部分类
let d = m.getKbManageData();
const hasHash = d.general.sections.every((s) => s.items.every((it) => /^[0-9a-f]{16}$/.test(it.hash || '')));
check('通用库/行业库分类读取与条目指纹',
  d.general.sections.length >= 100 && d.general.sections.some((s) => s.id === 'review_rules')
  && d.industry.sections.length === 4 && d.industry.sections.map((s) => s.id).join(',') === 'glossary,dialogue_tips,product_card_policy,review_rules'
  && d.general.count > 400 && d.industry.count >= 30 && hasHash);

// 3) 通用库新增 / 修改 / 删除
let r = m.mutateKb({ library: 'general', section: 'core', action: 'add', text: 'QA729 通用新增' });
const core0 = m.getKbManageData().general.sections.find((s) => s.id === 'core');
const added = core0.items.find((it) => it.i === r.index);
canCheck();
function canCheck() {
  const ok1 = added && added.text === 'QA729 通用新增' && added.hash === r.hash;
  m.mutateKb({ library: 'general', section: 'core', action: 'update', index: r.index, text: 'QA729 通用修改', expectHash: r.hash });
  const core1 = m.getKbManageData().general.sections.find((s) => s.id === 'core');
  const updated = core1.items.find((it) => it.i === r.index);
  m.mutateKb({ library: 'general', section: 'core', action: 'delete', index: r.index, expectHash: updated.hash });
  const core2 = m.getKbManageData().general.sections.find((s) => s.id === 'core');
  check('通用库分类条目 新增/编辑/删除', ok1 && updated.text === 'QA729 通用修改' && !core2.items.some((it) => it.i === r.index));
}

// 4) 行业库术语/技巧/复盘规则（元数据保留、两库分开）
const basePbStats = JSON.parse(fs.readFileSync(playbookFile, 'utf8')).reviewStats || {};
const baseIndRules = Number(basePbStats.industryRules || 0);
const baseGenRules = Number(basePbStats.generalRules || 0);
let ir = m.mutateKb({ library: 'industry', section: 'glossary', action: 'add', text: 'QA729 箱包术语测试' });
m.mutateKb({ library: 'industry', section: 'dialogue_tips', action: 'add', text: 'QA729 箱包技巧测试' });
let rr = m.mutateKb({ library: 'industry', section: 'review_rules', action: 'add', text: 'QA729 行业复盘规则' });
let ind = m.getKbManageData().industry;
const ruleItem = ind.sections.find((s) => s.id === 'review_rules').items.find((it) => it.i === rr.index);
const ruleBefore = JSON.parse(fs.readFileSync(industryFile, 'utf8')).review_rules.find((x) => x.rule === 'QA729 行业复盘规则');
m.mutateKb({ library: 'industry', section: 'review_rules', action: 'update', index: rr.index, text: 'QA729 行业复盘规则修改', expectHash: ruleItem.hash });
const ruleAfter = JSON.parse(fs.readFileSync(industryFile, 'utf8')).review_rules.find((x) => x.id === ruleBefore.id);
const pbAfter = JSON.parse(fs.readFileSync(playbookFile, 'utf8'));
const genTouched = JSON.parse(fs.readFileSync(playbookFile, 'utf8')).core.length;
check('行业库增删改与复盘规则元数据保留/分库统计',
  ruleBefore && ruleBefore.scope === 'industry' && ruleBefore.industry === 'bags' && ruleBefore.reviewer === 'manual'
  && ruleAfter.rule === 'QA729 行业复盘规则修改' && ruleAfter.createdAt === ruleBefore.createdAt
  && pbAfter.reviewStats.industryRules === baseIndRules + 1 && pbAfter.reviewStats.generalRules === baseGenRules && genTouched > 0
  && ind.sections.find((s) => s.id === 'glossary').items.some((it) => it.text === 'QA729 箱包术语测试')
  && ind.sections.find((s) => s.id === 'dialogue_tips').items.some((it) => it.text === 'QA729 箱包技巧测试'));

// 5) JSON 对话条目校验与增改删
const jr = m.mutateKb({ library: 'general', section: 'negotiation_dialogues_v8', action: 'add', text: JSON.stringify({ scene: 'QA', customer: 'hi', reply: 'hello' }) });
let jitem = m.getKbManageData().general.sections.find((s) => s.id === 'negotiation_dialogues_v8').items.find((x) => x.i === jr.index);
m.mutateKb({ library: 'general', section: 'negotiation_dialogues_v8', action: 'update', index: jr.index, text: JSON.stringify({ scene: 'QA2', customer: 'hi', reply: 'hey' }), expectHash: jitem.hash });
const jitem2 = m.getKbManageData().general.sections.find((s) => s.id === 'negotiation_dialogues_v8').items.find((x) => x.i === jr.index);
m.mutateKb({ library: 'general', section: 'negotiation_dialogues_v8', action: 'delete', index: jr.index, expectHash: jitem2.hash });
let badJsonRejected = 0;
for (const text of ['not json', '[1,2]', '123', '"str"']) {
  try { m.mutateKb({ library: 'general', section: 'negotiation_dialogues_v8', action: 'add', text }); } catch { badJsonRejected++; }
}
check('JSON 对话分类增改删与非法 JSON 拦截', jitem.format === 'json' && jitem2.text.includes('QA2') && badJsonRejected === 4);

// 6) 非法输入 / 路径与原型污染 / 产品卡片至少 1 条
const bads = [
  { library: 'general', section: '__proto__', action: 'add', text: 'x' },
  { library: 'general', section: 'core.__proto__', action: 'add', text: 'x' },
  { library: 'general', section: 'constructor', action: 'add', text: 'x' },
  { library: 'general', section: 'core', action: 'add', text: 'x'.repeat(4001) },
  { library: 'general', section: 'core', action: 'add', text: '   ' },
  { library: 'general', section: 'core', action: 'update', index: 99999, text: 'x' },
  { library: 'general', section: 'core', action: 'hack', text: 'x' },
  { library: 'evil', section: 'core', action: 'add', text: 'x' },
  { library: 'industry', section: 'review_stats', action: 'delete', index: 0 },
];
let badRejected = 0;
for (const b of bads) { try { m.mutateKb(b); } catch { badRejected++; } }
let productErr = '';
try {
  for (let n = 0; n < 20; n++) {
    const arr = m.getKbManageData().industry.sections.find((s) => s.id === 'product_card_policy').items;
    m.mutateKb({ library: 'industry', section: 'product_card_policy', action: 'delete', index: 0, expectHash: arr[0].hash });
  }
} catch (e) { productErr = e.message; }
const remainingPolicy = m.getKbManageData().industry.sections.find((s) => s.id === 'product_card_policy').count;
check('越权/非法输入拦截与产品卡片底线保护', badRejected === bads.length && remainingPolicy === 1 && /至少保留 1 条/.test(productErr));

// 7) 乐观锁、快速连续写入与自动备份上限
const sx = m.mutateKb({ library: 'general', section: 'core', action: 'add', text: '<img src=x onerror=alert(1)> & "quote"' });
let staleRejected = 0;
try { m.mutateKb({ library: 'general', section: 'core', action: 'update', index: sx.index, text: 'x', expectHash: 'deadbeefdeadbeef' }); } catch (e) { staleRejected = e.status === 409 ? 1 : 0; }
for (let i = 0; i < 25; i++) m.mutateKb({ library: 'general', section: 'core', action: 'add', text: 'QA729 快速写入 ' + i });
const parsedPb = JSON.parse(fs.readFileSync(playbookFile, 'utf8'));
const bdir = path.join(path.dirname(playbookFile), '.kb-backups');
const backups = fs.existsSync(bdir) ? fs.readdirSync(bdir).filter((f) => f.startsWith('sales_playbook-')) : [];
check('期望指纹冲突保护、连续写入与自动备份上限',
  staleRejected === 1 && parsedPb.core.filter((x) => x === 'QA729 快速写入 0').length === 1
  && backups.length > 0 && backups.length <= 20);

// 8) 修改后缓存立即失效并进入 AI 上下文
const ctx = kb.buildSalesPlaybookContext('Please show me photo of this backpack');
const st = kb.salesPlaybookStats();
check('网页修改后知识库上下文与统计立即生效',
  ctx.includes('QA729 行业复盘规则修改') && ctx.includes('QA729 箱包术语测试') && ctx.includes('QA729 箱包技巧测试')
  && st.industry.reviewRules === baseIndRules + 1 && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(st.updatedAt));

// 9) HTTP 接口鉴权、并发写入、设置保存
const port = 4498;
const server = spawn(process.execPath, ['src/server.js'], {
  cwd: ROOT,
  env: {
    ...process.env, DATA_DIR: tmp, ADMIN_PASSWORD: 'qa729-pass', WA_DISABLED: '1', PORT: String(port),
    WSAI_INDUSTRY: 'bags', WSAI_PLAYBOOK_FILE: playbookFile, WSAI_INDUSTRY_FILE: industryFile,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let slog = ''; server.stdout.on('data', (x) => slog += x); server.stderr.on('data', (x) => slog += x);
const base = `http://127.0.0.1:${port}`;
try {
  let up = false;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/health')).ok) { up = true; break; } } catch {} await sleep(200); }
  if (!up) throw new Error('server not up: ' + slog.slice(0, 500));
  const unauth = await fetch(base + '/api/kb/manage');
  const lr = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'qa729-pass' }) });
  const cookie = (lr.headers.getSetCookie?.()[0] || lr.headers.get('set-cookie') || '').split(';')[0];
  const H = { 'Content-Type': 'application/json', Cookie: cookie };
  const before = (await (await fetch(base + '/api/kb/manage', { headers: H })).json()).general.sections.find((s) => s.id === 'whatsapp').count;
  const parallel = await Promise.all(Array.from({ length: 10 }, (_, i) => fetch(base + '/api/kb/manage', {
    method: 'POST', headers: H, body: JSON.stringify({ library: 'general', section: 'whatsapp', action: 'add', text: 'QA729 并发 ' + i }),
  }).then((x) => x.status)));
  const after = (await (await fetch(base + '/api/kb/manage', { headers: H })).json()).general.sections.find((s) => s.id === 'whatsapp').count;
  const badText = await fetch(base + '/api/kb/manage', { method: 'POST', headers: H, body: JSON.stringify({ library: 'general', section: 'core', action: 'add', text: ' ' }) });
  const settingsRes = await fetch(base + '/api/settings', { method: 'POST', headers: H, body: JSON.stringify({ kb_notes: 'QA729 补充资料', extra_prompt: 'QA729 提示词' }) });
  const sj = await settingsRes.json();
  const html = await (await fetch(base + '/')).text();
  check('HTTP 鉴权、并发新增、错误码、补充资料接口与页面加载',
    unauth.status === 401 && lr.status === 200 && parallel.every((s) => s === 200)
    && after === before + 10 && badText.status === 400 && settingsRes.status === 200
    && sj.settings?.kb_notes === 'QA729 补充资料' && sj.settings?.extra_prompt === 'QA729 提示词'
    && html.includes('id="tabKb"') && html.includes('?v=43'));
} finally {
  try { server.kill(); } catch {}
  await sleep(400);
}

// 10) 文件完整性与既有 QA 回归
let qaOldOk = false;
try {
  const q = spawnSync(process.execPath, ['scripts/qa-v0727.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  qaOldOk = q.status === 0 && /allPass=true/.test(q.stdout || '');
} catch {}
const finalPb = JSON.parse(fs.readFileSync(playbookFile, 'utf8'));
const finalInd = JSON.parse(fs.readFileSync(industryFile, 'utf8'));
check('知识库 JSON 文件完整与 v0.7.28 既有 QA 回归通过',
  Array.isArray(finalPb.core) && Array.isArray(finalInd.glossary) && Array.isArray(finalInd.review_rules)
  && finalPb.scope === 'general-sales-negotiation' && finalInd.industry === 'bags' && qaOldOk);

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
const passed = results.filter((x) => x.ok).length;
const allPass = passed === results.length;
console.log(`QA_RESULT checks=${results.length} passed=${passed} allPass=${allPass}`);
try {
  fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'logs', 'qa-v0.7.29.json'), JSON.stringify({ ts: new Date().toISOString(), passed, total: results.length, allPass, results }, null, 2));
} catch {}
process.exit(allPass ? 0 : 1);