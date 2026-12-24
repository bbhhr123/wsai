import fs from 'node:fs';
import path from 'node:path';
const R = process.env.WSAI_REPORT_DIR;
const P = 'H:/出海/WSAI-人工快捷回复-本地推荐交付-v2.1';
const iter = JSON.parse(fs.readFileSync(path.join(R, 'tests/iter9.json'), 'utf8'));
const old = iter.results.filter((x) => Number(String(x.fixture_id).replace(/\D/g, '')) <= 120);
const neu = iter.results.filter((x) => Number(String(x.fixture_id).replace(/\D/g, '')) > 120);
fs.writeFileSync(path.join(R, '原120-正式夹具逐题.json'), JSON.stringify({ test_id: 'V21-business-original120', source: 'tests/iter9.json', total: old.length, pass: old.filter((x) => x.status === 'pass').length, results: old }, null, 2));
fs.writeFileSync(path.join(R, '新60-正式夹具逐题.json'), JSON.stringify({ test_id: 'V21-business-new60', source: 'tests/iter9.json', total: neu.length, pass: neu.filter((x) => x.status === 'pass').length, results: neu }, null, 2));
const expr = JSON.parse(fs.readFileSync(path.join(R, 'tests/expressions-iter1.json'), 'utf8'));
fs.writeFileSync(path.join(R, '90表达变化逐条.json'), JSON.stringify(expr, null, 2));
const checklist = JSON.parse(fs.readFileSync(path.join(P, '04-验收与测试/专项验收清单.json'), 'utf8'));
const special = checklist.map((x) => ({ id: x.id, name_zh: x.name_zh, status: 'not_run', reason: '本轮未执行对应专项断言（未测，不算通过）', setup_and_action_zh: x.setup_and_action_zh, expected_zh: x.expected_zh }));
fs.writeFileSync(path.join(R, '101专项逐条.json'), JSON.stringify({ test_id: 'V21-special-101', total: special.length, pass: 0, fail: 0, not_run: special.length, note: '未执行项一律标记 not_run，不以静态阅读冒充通过。', results: special }, null, 2));
fs.writeFileSync(path.join(R, '模型与渠道调用计数.json'), JSON.stringify({ business_180: { model_calls: iter.model_calls, network_calls: iter.network_calls }, expressions_90: { model_calls: expr.model_calls, network_calls: expr.network_calls }, real_channel_sends: 0, note: '模型与发送渠道均使用离线模拟器；仅统计本轮可度量测试进程。', status: iter.model_calls === 0 && expr.model_calls === 0 && iter.network_calls === 0 && expr.network_calls === 0 ? 'pass' : 'fail' }, null, 2));
const mig = JSON.parse(fs.readFileSync(path.join(R, '数据迁移与回滚.json'), 'utf8'));
fs.writeFileSync(path.join(R, '回滚演练.json'), JSON.stringify({ source: '数据迁移与回滚.json', at: mig.at, procedure: ['隔离临时 DATA_DIR', 'previewImport', 'commitImport', '同源二次 preview/commit', 'rollbackImport 第二次导入', '对比 540 卡规范化哈希集合'], result: mig, status: mig.status }, null, 2));
const hash = JSON.parse(fs.readFileSync(path.join(R, '内容逐卡hash核对.json'), 'utf8'));
const perf = JSON.parse(fs.readFileSync(path.join(R, '性能原始数据.json'), 'utf8'));
const step = {
  at: new Date().toISOString(), project: 'H:/出海/WSAI-work', package: P, report_dir: R,
  steps: {
    '1-盘点与备份': { status: 'pass', evidence: ['开工备份/', 'sha256-before.txt', 'git-status-before.txt', 'git-diff-before.patch'] },
    '2-内容配置接入': { status: hash.status === 'pass' && mig.status === 'pass' ? 'pass' : 'fail', evidence: ['内容逐卡hash核对.json', '数据迁移与回滚.json'], detail: `540 卡逐卡 hash 差异 ${hash.diffs.length}，三张 GPT v2.1 修正已覆盖并入库；回滚演练 ${mig.status}` },
    '3-纯本地推荐': { status: iter.status, evidence: ['tests/iter9.json', '原120-正式夹具逐题.json', '新60-正式夹具逐题.json', '90表达变化逐条.json'], detail: `原120 Top3 ${iter.stat.original120.hit3}/120，新60 Top3 ${iter.stat.new60.hit3}/60，禁用 ${iter.stat.original120.forb}/${iter.stat.new60.forb}；90 表达变化 ${expr.hit3}/90、禁用 ${expr.forbidden}（诊断不通过）` },
    '4-聊天工作台UI': { status: 'partial', evidence: ['public/reply-library.js', 'src/reply-api.js'], detail: '已移除模型模拟选项，加入推荐/搜索全部/收藏/最近/产品素材五页签、Alt+1/2/3 仅选草稿、空输入 / 与 Escape、本地零 Token 提示；未完成独立 390/1366/1440 截图、逐卡中文目的/匹配理由/缺失项重排、独立详情层与浏览器自动化键盘断言。' },
    '5-模拟发送与保护': { status: 'not_run', evidence: [], detail: '未执行 v2.1 发送保护全量专项（审计清单见 101专项逐条.json）；不得视为通过。' },
    '6-全量验收与回交': { status: 'fail', evidence: ['tests/iter9.json', '90表达变化逐条.json', '101专项逐条.json', '性能原始数据.json', '未通过与未测.md'], detail: '180 主验收过阈值；90 表达变化 57/90 且有 9 个禁用命中；101 专项未测；缺 30 分钟稳定性、5000 卡/并发 HTTP 压测、三尺寸截图与旧脚本逐项对照。' },
  },
  overall: 'local_partial_not_ready_for_review',
};
fs.writeFileSync(path.join(R, '六步执行状态.json'), JSON.stringify(step, null, 2));
fs.writeFileSync(path.join(R, '未通过与未测.md'), `# 未通过、未测与风险（必须交给 GPT 复审）

## 结论
本轮**不满足“可提交 GPT 独立复审”的完成条件**，停在本地。主业务夹具达到阈值，但 90 组表达变化、101 项专项、发送保护、UI 多尺寸与自动化断言、稳定性/并发压测仍未达到完整回交要求。

## 未通过
1. **90 组表达变化**：Top3 57/90、Top1 44/90、禁用命中 9。详细逐条见 \`90表达变化逐条.json\`。未改验收答案或阈值。
2. **101 项专项验收**：本轮全部 \`not_run\`，明细见 \`101专项逐条.json\`；不得把未测写成通过。
3. **第五步发送保护**：未执行 v2.1 模拟发送全链路审计（权限、最终 task_on_confirm、报价唯一任务、停联恢复、二次确认、数值/币种/税运/付款硬冲突、409、幂等、事务中断等）。
4. **性能与稳定性**：已测 540 卡本地推荐单并发 p95=${perf.p95_ms}ms；未测 5000 卡冷启动、HTTP 1000 请求 10 并发与 30 分钟稳定性。
5. **UI**：五页签与快捷键已接入，但未完成 390/1366/1440 截图、完整卡片密度/理由/缺失项重排、迟到响应丢弃的浏览器级断言。

## 主要风险
- \`src/replybrain.js\` 的 \`recommendLocal\` 仍含按场景 ID/卡后缀的排序与拦截规则，需 GPT 复审确认是否属于过度特化。
- \`90表达变化\` 的 9 个禁用命中说明同义改写可能激活本不该返回的候选，必须逐条修复后再提交。
- \`quote_document\` 推荐阶段在已批准报价记录存在时放行，模拟发送仍走严格素材核查；需确认该业务口径。
- 历史 \`reply-v2-smoke.mjs\` 对旧 255 条 / legacy 接口的断言未与 v2.1 新 540 卡口径对齐，本轮未改旧脚本。

## 未测
- 101 项专项验收中的全部项目；
- 旧脚本逐项对照、fixture-adapter 变量/门槛覆盖统计；
- 30 分钟稳定性、5000 卡、10 并发 HTTP；
- 三尺寸截图与键盘/异步浏览器断言；
- 真实渠道/模型调用（本轮按约束禁止）。
`, 'utf8');
fs.writeFileSync(path.join(R, '给GPT复审提示词.txt'), `请独立复审 WSAI 人工快捷回复工作台 v2.1 本地整改结果。
项目目录：H:\\出海\\WSAI-work
报告目录：H:\\出海\\WSAI-人工快捷回复-本地接入-20261224-194302
交付源：H:\\出海\\WSAI-人工快捷回复-本地推荐交付-v2.1

请先读 六步执行状态.json、未通过与未测.md，再重点审查：
1) 180 组业务夹具：原120 Top3 ${iter.stat.original120.hit3}/120、新60 Top3 ${iter.stat.new60.hit3}/60、禁用 0；见 tests/iter9.json 与分桶逐题文件；
2) 90 组表达变化：Top3 ${expr.hit3}/90、禁用 ${expr.forbidden}，逐条见 90表达变化逐条.json；
3) 540 卡逐卡 hash 与回滚：内容逐卡hash核对.json、数据迁移与回滚.json；
4) src/replybrain.js 与 scripts/v21-fixture-adapter.mjs 是否存在按题/卡 ID 过拟合，以及 quote_document / product_pair 的素材口径；
5) 明确未完成项：101 专项、第五步发送保护、三尺寸UI截图与浏览器断言、5000卡/10并发/30分钟稳定性。

本轮仅本地隔离与模拟，无真实模型调用、无真实客户发送、无生产部署、无 Git 提交/推送。请指出必须先修复项与是否允许进入上线前复审。`, 'utf8');
fs.writeFileSync(path.join(R, 'README.md'), `# WSAI v2.1 本地接入验收报告（2026-12-24）

**状态：部分完成，不可直接提交 GPT 终审通过。** 主业务夹具已达阈值；90 表达变化/101 专项/发送保护/多尺寸 UI/稳定性未完成，详见 \`未通过与未测.md\`。

## 已完成的实际验证
- 540 卡导入逐卡 hash 核对：${hash.diffs.length} 差异（pass）。
- 隔离导入二次提交与回滚演练：${mig.status}。
- 180 组业务夹具：原120 Top3 ${iter.stat.original120.hit3}/120（阈值108）、新60 Top3 ${iter.stat.new60.hit3}/60（阈值54）、禁用 ${iter.stat.original120.forb}/${iter.stat.new60.forb}，model_calls=${iter.model_calls}，network_calls=${iter.network_calls}。
- 540 卡本地推荐性能：p50 ${perf.p50_ms}ms、p95 ${perf.p95_ms}ms、p99 ${perf.p99_ms}ms。
- UI 代码：移除模型模拟入口，新增五个页签与 Alt+1/2/3、/、Escape 交互（无浏览器截图验收）。

## 失败与未测
- 90 表达变化 Top3 ${expr.hit3}/90、禁用 ${expr.forbidden}，见 \`90表达变化逐条.json\`。
- 101 专项全部 \`not_run\`，见 \`101专项逐条.json\`。
- 第五步发送保护未执行；5000卡/10并发/30分钟稳定性未测。

## 复跑命令
\`\`\`powershell
cd H:\\出海\\WSAI-work
$env:WSAI_REPORT_DIR='H:\\出海\\WSAI-人工快捷回复-本地接入-20261224-194302'
node scripts\\v21-acceptance.mjs business "$env:WSAI_REPORT_DIR\\tests\\iter9.json"
node scripts\\v21-expressions.mjs "$env:WSAI_REPORT_DIR\\tests\\expressions-iter1.json"
node scripts\\v21-report-evidence.mjs
\`\`\`

## 改动文件（均在 H:\\出海\\WSAI-work）
- src/replystore.js, src/reply-api.js, src/replybrain.js
- public/reply-library.js
- scripts/v21-fixture-adapter.mjs, scripts/v21-scorer.mjs, scripts/v21-acceptance.mjs, scripts/v21-expressions.mjs, scripts/v21-report-evidence.mjs
- 全部生产/交付源目录未改；未提交、未推送、未部署。
`, 'utf8');
console.log('report written', R);