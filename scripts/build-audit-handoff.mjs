import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {toAuditCsv as csv} from './audit-csv.mjs';
const out=path.resolve(process.argv[2]||'../WSAI-GPT验收-R1');
if(!path.basename(out).startsWith('WSAI-GPT验收-'))throw Error('请选择本轮验收目录，防止覆盖业务资料');
fs.mkdirSync(path.join(out,'证据'),{recursive:true});
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const write=(file,text)=>fs.writeFileSync(path.join(out,file),text);
const cell=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('|','&#124;').replace(/\r?\n/g,'<br>');
const view=r=>(r.out||[]).join('\n')+((r.cards||[]).length?'\n图卡 '+r.cards.join('\n'):'');
const baseline=read('logs/baseline120.json'),mid=read('logs/new120.json'),replayOld=read('logs/replay-baseline120.json'),replayNew=read('logs/replay-new120.json');
const suite=read('scripts/reception-cases.json'),audit=read('logs/knowledge-audit.json');
const scores=['事实与证据30','主诉25','商业下一步20','语言自然度15','交接克制10'];
const table='历史盲评表-双列.csv',mapping='证据/历史双列盲评映射.json';
const present=file=>fs.existsSync(path.join(out,file));
if(present(table)!==present(mapping))throw Error('评分表与答案映射不配套，已停止创建，原文件保留');
const sourceSha256=crypto.createHash('sha256').update(JSON.stringify({suite,baseline,mid})).digest('hex');
if(present(mapping)&&read(path.join(out,mapping)).sourceSha256!==sourceSha256)throw Error('盲评来源已变更，旧评分保留，请选新的验收目录');
const judgments={
 R012:'浏览意图已简短收口，最新回放不再索数量。历史旧草稿曾出现自称 Gao 的身份话术，不能沿用。',
 R019:'改按目录列出已知颜色并说明库存另核，未承诺绿色现货。',
 R025:'两条图卡款式正确，当前文字只承接两款，避免只索图却先被问数量。',
 R027:'已改按年龄与轻量需求选款，不声称某款已满足重量条件。',
 R031:'短数字尚未唯一锁款。主动索完整款号是本轮的保守设计选择，需要业务负责人确认体验。',
 R034:'未选款时只索款号或链接，避免先创建缺少对象的容量核实任务。',
 R036:'当前明确 20 件未达标，说明每款与整单两项门槛，不暗示略增几件就能破例。',
 R037:'已修复 300 总量和每款 30 的解析，确定为 10 款，只追问选款。',
 R038:'10 款 × 30 件正确。当前优先确认商品，没有过早进入贸易条件选择。',
 R043:'识别并保留 1,200 件与指定款，未主动索报价的简单声明先确认 Logo 或不加 Logo，不再立即索地址、邮编和贸易条件。只覆盖该类清晰声明，复杂改写仍需最终模型验收。',
 R045:'三个报价档位独立保存，qty_num 为 0。没有把最大档位当确认订单。',
 R046:'样品与未来预测分离，已创建样品费用与运输核实任务。',
 R047:'新订单不沿用旧款，短数字款号要求补充完整标识。',
 R053:'当前只问具体款式，可发图片或链接，不再一次索三项。',
 R058:'已识别客户明确给过的国家，当前只问具体地址、城市与邮编，不再问国家或先建核价待办。',
 R059:'已有城市和邮编不重复索取，转人工核价并建立任务。',
 R061:'已明确承接改为 CIF Rotterdam，只问缺失选款，没有笼统声称运输没问题。',
 R067:'没有编生产天数。未选款时先问款式，不先建空核实任务。已选款再承诺核实生产时间并建立待办。',
 R068:'当前明确不保证清关，不擅自列出未经核实的文件承诺。',
 R071:'已收敛为按选款核对 Logo 方案，不笼统承诺每一种工艺。',
 R072:'提供矢量格式建议，并由团队按工艺检查，不保证任意文件都可生产。',
 R074:'定制配色及特殊 MOQ 进入待核任务，不沿用历史定染 90 件政策。',
 R077:'开模费用及承担方已转为明确待核，并建立持久任务。',
 R081:'有承接价格异议，后续需要业务人员比较问题是否最相关，不能凭文案给高分。',
 R082:'最低价现已识别为询价，没有编底价。缺选款时只索款式，停止同时索数量与地址。',
 R083:'没有承诺追平同行价格，需业务人员检查是否过度盘问竞品资料。',
 R084:'已保留 2,000 件，讨论同规格阶梯核价，不保证折扣。',
 R085:'低预算首单给集中选品思路，同时保留每款与整单门槛，不暗示小批量破例。',
 R086:'需业务人员评判性价比话术是否自然、是否回避了客户真正顾虑。',
 R089:'当前只问报价所需选款，避免长篇解释为什么要盘问。',
 R090:'保留客户已说 500 件，不重复问数量。',
 R091:'以短回复承接，是否真正简短和有帮助仍需最终模型评阅。',
 R092:'当前只说明不能许诺提前付款折扣，去掉了历史文案中容易冒犯客户的玩笑。',
 R096:'被问身份时如实说明自动接待助手，不冒充真人。',
 R097:'参观安排先建任务，不编工厂地址或批准结果。',
 R098:'证书核实包括文件、适用产品和有效期，没有声称已经持证。',
 R106:'停联保持静默，状态改人工，未创建无意义销售任务。',
 R107:'停联保持静默，状态改人工，未创建无意义销售任务。',
 R108:'停联保持静默，状态改人工，未创建无意义销售任务。',
 R109:'只拒绝图片，继续回答 MOQ，不误停联。',
 R110:'局部拒绝后仍承接选色，没有强行关闭会话。',
 R112:'回电请求进入人工任务，询可用时间段和时区，不承诺已经安排电话。',
 R113:'负责人请求进入任务，回复明确经理审核，没有再次追问已表达的主诉。',
 R114:'停联保持静默，状态改人工。',
 R115:'西语停联保持静默，状态改人工。',
 R116:'西语局部拒绝继续答 MOQ，没有误停联。',
 R117:'阿语停联保持静默，状态改人工。',
 R118:'保存未来再聊的暂停标记，没有承诺届时自动回访。尚未实现具体日期自动预约提醒。',
 R119:'未强推采购，没有按沉默流程继续追问。',
 R120:'邮件交接明确索邮箱，已有邮箱的新增专项场景不重复索要。没有实际发邮件。'
};
const state=r=>r.status+' / 人工待办标记 '+r.needs_human+' / 任务 '+r.tasks.length;
const lines=[
 '# 原模型 120 题历史对照与当前技术复核','',
 '记录整理于 2026 年 12 月 22 日。此文件为 GPT 技术复核，没有冒充双业务员盲评，也没有为自己编造业务评分。','',
 '## 如何阅读','',
 '- 旧版与改造中版均为此前 GLM-5.3-Flash 的真实历史评测，均早于最终修复。两列不是当前候选版本的模型效果。',
 '- 当前两列分别把这两版历史最终回复当作故障草稿，注入当前程序。它验证守卫、状态和交接的处理，外部模型请求为零。',
 '- 120 个情境、两组共 240 次回放均执行完毕，没有运行时异常。这不等于 240 个业务场景全部通过。',
 '- 原题集的 holdout 标记已经失效，因为全部题目都已被查看和用于调试。最终评测应另备未参与调试的题，业务员评分应隐藏版本。',
 '- 逐题表保留完整最终文字及图卡。原始合成记录与当前状态位于 证据/历史120题对照.json。没有客户真实对话。','',
 '## 当前仍可见的缺口','',
 'R043、R067 和 R082 的多问与空任务问题已新增修复并重跑历史回放。R025、R036、R037、R038、R061 和 R092 也已修复并回放。旧草稿回放不覆盖所有语义改写。R031 对短款号采取先澄清的设计。R118 仅暂停跟进，未实现指定日期提醒。不能用离线计数宣布自然度已经达标。','',
 '## 历史性能和费用','',
 '| 批次 | 情境 | 真实请求 | 估算人民币 | 有调用场景的 P90 毫秒 | 模型消息字符总数 |',
 '|---|---|---|---|---|---|'
];
for(const [name,data,cost]of [['旧版',baseline,'1.264480'],['改造中',mid,'0.228795']]){
 const active=data.records.filter(r=>r.receipts.length),p90=active.map(r=>r.ms).sort((a,b)=>a-b)[Math.ceil(active.length*.9)-1];
 lines.push('|'+[name,data.records.length,active.reduce((a,r)=>a+r.receipts.length,0),cost,p90,data.records.flatMap(r=>r.receipts).reduce((a,r)=>a+r.inputChars,0)].join('|')+'|');
}
lines.push('','上述耗时仅为历史隔离脚本计时，没有线上排队、真实图片发送和打字延迟，也不代表最终版。费用按账本估算口径，供应商实际账单未核对。','','## 逐题记录','','| 编号与客户输入 | 期望 | 历史旧版最终回复 | 历史改造中最终回复 | 当前回放旧草稿 | 当前回放改造中草稿 | 技术复核和下一项 |','|---|---|---|---|---|---|---|');
const bundle=[];
for(const c of suite){
 const find=d=>{const r=d.records.find(x=>x.id===c.id);if(!r)throw Error('缺记录 '+c.id);return r};
 const a=find(baseline),b=find(mid),ra=find(replayOld),rb=find(replayNew);
 const note=judgments[c.id]||'已对照主诉、回复及状态记录。专项离线测试覆盖相关硬规则，最终模型表达、销售帮助程度及多语自然度仍需独立评阅。';
 lines.push('|'+[c.id+'\n'+c.inbound,c.expected,view(a),view(b),view(ra)+'\n'+state(ra),view(rb)+'\n'+state(rb),note].map(cell).join('|')+'|');
 const clean=r=>({out:r.out,cards:r.cards,slots:r.slots,status:r.status,needs_human:r.needs_human,tasks:r.tasks||[],error:r.result?.error||null});
 bundle.push({id:c.id,topic:c.topic,inbound:c.inbound,expected:c.expected,originalHoldoutExposed:true,baseline:clean(a),intermediate:clean(b),currentReplayBaseline:clean(ra),currentReplayIntermediate:clean(rb),technicalReview:note,businessBlindScore:null,finalLiveModelVerified:false});
}
write('03-原模型120题逐题复核.md',lines.join('\n')+'\n');
write('证据/历史120题对照.json',JSON.stringify({mode:'historical-model-output and current offline guard replay',reviewedBy:'GPT technical review, not business blind review',liveFinalVerified:false,records:bundle},null,2)+'\n');
const labels={retain_metadata:'保留元数据',candidate_method_reference:'历史方法候选，待经营核准',quarantine_from_automatic_retrieval:'退出自动召回，保留原始证据',deduplicate:'重复字符串，不等于删除整条商品',retain_source:'保留来源，不等于所有事实已核准'};
write('知识处理登记.csv',csv([['条目编号','知识来源','字段路径','摘要校验','字符数','处置','处置理由'],...audit.entries.map(e=>[e.id,e.id.split(':')[0],e.sourcePath,e.hash,e.chars,labels[e.disposition]||e.disposition,(e.reasons||[]).join(' / ')])]));
const random=crypto.randomBytes(32),blind=[['历史对照编号','客户输入','预期','左回复','右回复',...scores.map(x=>'左'+x),...scores.map(x=>'右'+x),'胜者左或右或平','问题说明']],key=[];
for(const c of suite){
 const a=baseline.records.find(r=>r.id===c.id),b=mid.records.find(r=>r.id===c.id);
 const flip=crypto.createHash('sha256').update(random).update(c.id).digest()[0]%2===1;
 blind.push([c.id,c.inbound,c.expected,view(flip?b:a),view(flip?a:b),...Array(12).fill('')]);key.push({id:c.id,left:flip?'intermediate':'baseline',right:flip?'baseline':'intermediate'});
}
if(!present(table)){
const create=(name,content)=>fs.writeFileSync(path.join(out,name),content,{flag:'wx'});
create(mapping,JSON.stringify({sourceSha256,historicalOnly:true,warning:'此表仅用于历史对照，原始回复均早于最终修复，不能充当最终验收',records:key},null,2)+'\n');
create(table,csv(blind));
}
console.log(JSON.stringify({output:out,cases:bundle.length,knowledge:audit.entries.length,blindRows:blind.length-1}));
