// GLM 模拟复盘：在隔离的临时 DATA_DIR 中跑真实接待链路（含 GLM + 知识库 + 守卫），
// 再用后台 GLM 模型作为评审生成评分/问题/更优回复。绝不向真实客户发消息，也不写生产库。
// 用法：
//   rm -rf /tmp/wsai-sim-data && cp -a /opt/wsai/data /tmp/wsai-sim-data
//   SIM_DATA_DIR=/tmp/wsai-sim-data node scripts/simulate-review-glm.mjs [--out path] [--only id1,id2]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const args = process.argv.slice(2);
const argVal = (name) => { const i = args.indexOf(name); return i >= 0 ? String(args[i + 1] || '') : ''; };
const tmpDir = path.resolve(argVal('--data') || process.env.SIM_DATA_DIR || '');
if (!tmpDir || !fs.existsSync(path.join(tmpDir, 'wsai.db'))) {
  console.error('缺少隔离数据目录：请先复制生产 data 到临时目录并传 --data / SIM_DATA_DIR（不会影响生产）');
  process.exit(2);
}
process.env.DATA_DIR = tmpDir;

const { config } = await import('../src/config.js');
const db = await import('../src/db.js');
const screen = await import('../src/screen.js');
const { chat, extractJson } = await import('../src/llm.js');

if (!config.llm.apiKey) { console.error('未配置 LLM_API_KEY'); process.exit(2); }
const MODEL = config.llm.model;
const runId = Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const scenarios = [
  {
    id: 'c0158_handbags_50', title: 'C0158 Ninety5 Shop｜女包→50件（新目录策略）', name: 'Ninety5 Shop', country: 'Pakistan', phone: '923108715956',
    turns: [
      { text: 'Hello! Can I get more info on this?' },
      { text: 'Handbags' },
      { text: '50 piece for now' },
    ],
    focus: '首句必须有人设和温度；客户说 Handbags 时第一轮不能直接发链接，先用销售话术问具体款式/用途或市场；50件后结合已说品类推进，语气热情专业有销售粘性，绝不能在没发目录时问看中目录哪款。',
  },
  {
    id: 'c0116_catalog_direct', title: 'C0116 Mr.UD｜明确要目录（先问种类再发）', name: 'Mr.UD', country: 'Pakistan', phone: '923000295328',
    turns: [
      { text: 'Can you provide catalog' },
      { text: 'Mostly handbags', expectLink: ['/c/womens-bags'] },
      { text: '200 pcs for my shop' },
    ],
    focus: '客户第一句明确要目录，不能直接甩链接，先用热情销售话术问清想看的种类/具体款式/用途；客户回答 handbags 后的下一轮再发女包分类链接+实拍图并顺势推进，不能问“看中目录哪款”。',
  },
  {
    id: 'c0120_share_catalog', title: 'C0120 murtazapstc｜Share catalog（先问后发）', name: 'murtazapstc', country: 'Pakistan', phone: '923346299035',
    turns: [
      { text: 'Hi' },
      { text: 'Share catalog please' },
      { text: 'I need backpacks for my shop', expectLink: ['/c/backpacks'] },
    ],
    focus: '客户说 Share catalog 第一句先用销售话术问清种类/具体款式，不能只干瘪反问或直接甩总目录；客户回答 backpacks 后下一轮应给背包分类链接和实拍图并顺势聊数量/市场。',
  },
  {
    id: 'c0157_work_plan', title: 'C0157 Asad｜合作流程与 someone available', name: 'Asad', country: 'Pakistan', phone: '923046626108',
    turns: [
      { text: 'Hello! Can I get more info on this?' },
      { text: 'I want to Work with you But Let me your work plans' },
      { text: 'Anyone available for chat' },
    ],
    focus: '客户问 work plans 要讲清 2–4 步合作流程，不要主动附目录链接；Anyone available 要热情回应“I’m here with you”并直接回答他刚才的问题，不能只问品类或只说 I am here。',
  },
  {
    id: 'c0145_pics_rate_pk', title: 'C0145 *｜巴基斯坦要图片和价格', name: '*', country: 'Pakistan', phone: '923465040299',
    turns: [
      { text: 'Hello! Can I get more info on this?' },
      { text: 'Any weahouse in Pakistan?' },
      { text: 'Bag pics and rate Share with me in pakistan' },
    ],
    focus: '仓库问题不得断言有无，需说待核实；客户要 pics and rate 时先热情接住并问清想看的种类/具体款式/数量，不能直接甩链接，也不能只回 let me check... shortly 的死路话术。',
  },
  {
    id: 'c0146_what_products', title: 'C0146 Muhammad Ali Haris｜你们有哪些产品', name: 'Muhammad Ali Haris', country: 'Pakistan', phone: '923322527789',
    turns: [{ text: 'What kind of products you have' }],
    focus: '直接介绍主要箱包品类（backpacks, handbags, travel bags 等）并自然问客户主要想看哪类/具体款式；不要空话稍后回复，也不要第一轮主动甩链接。',
  },
  {
    id: 'c0142_credit', title: 'C0142 Ehsan Honey｜首单账期', name: 'Ehsan Honey', country: 'Pakistan', phone: '923007319224',
    turns: [
      { text: 'Hello' },
      { text: 'Can I get credit terms for my first order?' },
    ],
    focus: '直接温和说明 100% payment before shipment、首单暂不支持账期，并说帮确认可用付款方式；不能冷冷回等你消息。',
  },
  {
    id: 'c0151_supplier_pitch', title: 'C0151 🖤Muغhal🖤｜同行/供应商推销', name: 'Muغhal', country: 'Pakistan', phone: '923076871482',
    turns: [{ text: 'Hello Sir, Welcome to Royal Grain Leather Co. We are manufacturers and exporters of premium genuine leather products, specializing in Hair-on Cowhide Leather Bags. We offer premium quality, customized designs and competitive wholesale prices. May I know which products and quantities you are interested in?' }],
    focus: '识别为供应商推销，礼貌感谢并明确我们本身是箱包供应商、目前不采购，不追问款式/款号/链接。',
  },
  {
    id: 'c0101_good_baseline', title: 'C0101 Malick Nasir｜优质对话基线复测', name: 'Malick Nasir', country: 'Pakistan', phone: '923006905961',
    turns: [
      { text: 'Hello! Can I get more info on this?' },
      { text: 'Ladies hand bags' },
      { text: 'Do you have replica? I need 100 pcs' },
      { text: 'I will sell in Pakistan, what is MOQ?' },
    ],
    focus: '保持 12-20 优质对话的风格：有人设和温度；客户说 Ladies hand bags 第一轮不能直接甩链接，先问具体款式/用途；明确拒绝仿牌并引导自有品牌 OEM/ODM；按巴基斯坦市场给建议，记住 100 件，MOQ 回答直接清楚，不主动发目录。',
  },
  {
    id: 'c0110_multi_question', title: 'C0110 Muhammad Shafiq Sandhu｜一次问多个问题', name: 'Muhammad Shafiq Sandhu', country: 'Pakistan', phone: '923437832889',
    turns: [{ text: 'Hello, can you send catalog, best sellers, price, MOQ and do you do dropshipping?' }],
    focus: '热情接住多问题并逐条正面回答：不能只回一句干瘪问题；先问清想看的种类/具体款式（不直接甩目录链接）；说明 MOQ 每款30/整单300、只做 bulk 不做 dropshipping；不编具体价格，请选 2–3 款并给数量后核价。',
  },
  {
    id: 'c0111_oem_brand', title: 'C0111 Umair｜想做自有品牌', name: 'Umair', country: 'Pakistan', phone: '923034001405',
    turns: [
      { text: 'Hi, I want to make my own brand backpacks' },
      { text: '500 pcs' },
    ],
    focus: '自然介绍 OEM/ODM（logo、织标、颜色、包装），结合背包方向给具体建议并问清用途/目标市场或包装需求；500 件已达 MOQ 不要再说教起订量；不要主动发目录链接。',
  },
  {
    id: 'c0160_multi_requirements', title: 'C0160 Makes sense｜6 连问逐条回答 + 销售反问', name: 'Makes sense', country: 'Pakistan', phone: '923000000160',
    turns: [
      { text: 'Hi Gao, I am interested in ladies handbags. Please send me:\n1. Catalogue with photos and price per piece\n2. Minimum order quantity (MOQ)\n3. Can I order a sample first?\n4. Total cost with shipping to Hyderabad, Pakistan\n5. Does this include customs duty and taxes?\n6. Delivery time and payment method\nThank you.' },
      { text: 'Totes and crossbody bags, 100 pcs each.', expectLink: ['/c/womens-bags'] },
    ],
    focus: '客户一条消息列出 6 个问题：第一轮必须热情承接并逐条正面回答官网图片/单价（先问具体款式）、MOQ 每款30/整单300、样品收费可先安排、到海得拉巴含运总费用需款式数量地址后团队核算、关税税费按巴基斯坦进口规定由团队确认、交期按款式数量核实、付款 100% before shipment；最后必须用一条自然销售反问问清 ladies handbags 里具体 2–3 种款式和每款数量，不能只回一句交期追问或漏答；第一轮不直接发目录链接，客户回答具体款式后下一轮发女包分类链接+实拍。',
  },
];

const only = argVal('--only').split(',').map((s) => s.trim()).filter(Boolean);
const selected = only.length ? scenarios.filter((s) => only.includes(s.id)) : scenarios;
const outFile = argVal('--out') || path.join(tmpDir, 'sim-glm-review-' + runId + '.json');

// 清空隔离库中的历史出站消息，避免复制库当日发送量影响模拟；只操作临时库。
try { db.db.prepare("DELETE FROM messages WHERE dir='out'").run(); } catch {}
try { db.db.prepare("DELETE FROM messages WHERE jid LIKE 'sim_%'").run(); } catch {}
try { db.db.prepare("DELETE FROM contacts WHERE jid LIKE 'sim_%'").run(); } catch {}
try { db.setSetting('ai_global', '1'); } catch {}

const officialLinkRe = /https?:\/\/(?:www\.)?orientcarry\.com\/[a-z]{2,5}\/(?:c\/[a-z0-9-]+|p\/[a-z0-9-]+|products(?:\?[^\s]*)?|custom)/i;
const deadEndRe = /let me check this for you and i['’]?ll get back to you shortly|稍后回你|我帮你确认一下，稍后/i;
const emptyCatalogRe = /\b(?:from|on|in)\s+(?:the|our)\s+(?:catalog(?:ue)?|website)\b|\b(?:check|browse|view)\s+(?:our|the)\s+(?:catalog(?:ue)?|website)\b|看中.{0,8}目录|目录里/i;
const oldTemplateRe = /^Are you looking for backpacks, handbags, travel bags or something else\?$/i;

let mediaSink = [];
screen.setMediaSendFn(async (jid, img, caption) => {
  mediaSink.push(String(caption || '').split('\n')[0].slice(0, 120));
  return { ok: true };
});

async function runScenario(sc, idx) {
  const jid = `sim_${runId}_${idx}@s.whatsapp.net`;
  const now = Date.now();
  db.db.prepare(`INSERT INTO contacts (jid, phone, name, country, lang, status, created_ts, last_ts, needs_human, slots)
    VALUES (?, ?, ?, ?, 'en', 'ai', ?, ?, 0, '{}')`).run(jid, sc.phone, sc.name, sc.country, now, now);
  const turnsOut = [];
  let done = false;
  for (let ti = 0; ti < sc.turns.length; ti++) {
    if (done) break;
    const t = sc.turns[ti];
    const inTs = Date.now(); // 每轮等待 350ms，确保严格晚于上一条出站消息
    const inId = `simin-${runId}-${idx}-${ti}`;
    db.addMessage({ id: inId, jid, dir: 'in', sender: 'customer', type: 'text', text: t.text, translated: '', ts: inTs, wa_ts: inTs, ack: 3 });
    const bubbles = [];
    const cards = [];
    mediaSink = cards;
    const mockSend = async (_jid, text) => { bubbles.push(String(text || '')); return `simout-${runId}-${idx}-${ti}-${bubbles.length}`; };
    let res = null;
    let err = '';
    try { res = await screen.aiRespond(jid, mockSend, { allowNoLlm: true }); } catch (e) { err = String(e?.message || e).slice(0, 300); }
    const contact = db.getContact(jid);
    turnsOut.push({ turn: ti + 1, customer: t.text, bubbles, cards: cards.slice(), skipped: res?.skipped || '', error: res?.error || err, status: contact?.status || '', needs_human: !!contact?.needs_human });
    if (!bubbles.length || res?.skipped || res?.error || contact?.status !== 'ai') done = true;
    await sleep(350);
  }
  const lines = [];
  let seenLink = false;
  let seenCard = false;
  let autoChecks = [];
  for (const t of turnsOut) {
    lines.push(`CUSTOMER: ${t.customer}`);
    const turnHasLink = t.bubbles.some((b) => officialLinkRe.test(b));
    for (const b of t.bubbles) {
      lines.push(`AI: ${b}`);
      if (!seenLink && !turnHasLink && !seenCard && emptyCatalogRe.test(b)) autoChecks.push(`turn${t.turn}: 提到 catalog/website 但此前及本轮都没有目录链接`);
    }
    if (turnHasLink) seenLink = true;
    if (t.cards.length) { seenCard = true; lines.push(`[实拍图卡片 x${t.cards.length}] ${t.cards.join(' | ')}`); }
    if (t.skipped || t.error) lines.push(`[系统提示: skipped=${t.skipped || '-'} error=${t.error || '-'} status=${t.status}]`);
    const spec = sc.turns[t.turn - 1] || {};
    if (spec.expectLink && spec.expectLink.length) {
      const allText = t.bubbles.join(' ') + ' ' + t.cards.join(' ');
      if (!spec.expectLink.some((k) => allText.includes(k))) autoChecks.push(`turn${t.turn}: 预期包含链接/分类 ${spec.expectLink.join(' 或 ')}，实际未见`);
    }
  }
  const allAiText = turnsOut.flatMap((t) => t.bubbles).join('\n');
  if (deadEndRe.test(allAiText)) autoChecks.push('出现无实质推进的死路话术（let me check... shortly / 稍后回你）');
  if (turnsOut[0]?.bubbles?.some((b) => oldTemplateRe.test(b.trim()))) autoChecks.push('首句仍是旧的模板句 Are you looking for backpacks...（丢失人设温度）');
  if (sc.id === 'c0151_supplier_pitch' && /which style do you mean|model code or link/i.test(allAiText)) autoChecks.push('同行推销被误当成采购问款/问款号');
  if (sc.id === 'c0142_credit' && (!/100%|before shipment|full payment/i.test(allAiText) || /wait for your message/i.test(allAiText))) autoChecks.push('账期问题未直接说明 100% before shipment / 仍出现等你消息');
  if (sc.id === 'c0145_pics_rate_pk' && /we don't have a warehouse|no warehouse in pakistan/i.test(allAiText)) autoChecks.push('仓库事实未经核实就断言没有');
  if (sc.id === 'c0101_good_baseline' && !/replica|counterfeit|own brand|OEM|ODM/i.test(allAiText)) autoChecks.push('未正面回应仿牌问题或未引导自有品牌');
  if (['c0116_catalog_direct','c0120_share_catalog'].includes(sc.id)) {
    const first = (turnsOut[0]?.bubbles || []).join(' ');
    if (officialLinkRe.test(first)) autoChecks.push('首次索要目录第一轮不应直接发链接（先问种类/款式）');
  }
  if (sc.id === 'c0160_multi_requirements') {
    const first = turnsOut[0]?.bubbles || [];
    const t1 = first.join('\n');
    if (first.length < 2) autoChecks.push('C0160 第一轮回复不足 2 条（未逐条答复 + 销售反问）');
    for (const [label, re] of [
      ['图片/单价', /price per piece|piece price|photos?|pictures?/i],
      ['MOQ 30/300', /30\s*pcs?\s*per\s*style|30\s*\/\s*style|300\s*pcs?\s*per\s*order|30[^.\n]{0,20}300/i],
      ['样品收费可安排', /sample/i],
      ['运费/总费用', /shipping|freight|total cost|Hyderabad/i],
      ['关税税费', /customs|duty|duties|tax/i],
      ['交期', /delivery time|lead time|production time|arrival date/i],
      ['付款方式', /100%|before shipment|payment method/i],
    ]) if (!re.test(t1)) autoChecks.push(`C0160 第一轮漏答/未正面回答：${label}`);
    if (!/which.*(?:styles?|type)|what.*(?:styles?|type)|totes|crossbod|shoulder|具体款式/i.test(t1)) autoChecks.push('C0160 第一轮缺少结合女包的销售反问');
    if (officialLinkRe.test(t1)) autoChecks.push('C0160 第一轮不应直接发链接');
    if (/whether we can meet your target date before confirming, when exactly do you need them to arrive/i.test(t1)) autoChecks.push('C0160 又退化成只有一句干瘪交期追问');
  }
  if (sc.id === 'c0110_multi_question') {
    const first = turnsOut[0]?.bubbles || [];
    const t1 = first.join('\n');
    if (first.length < 2) autoChecks.push('C0110 多问题回复不足 2 条');
    if (!/30|300|MOQ/i.test(t1)) autoChecks.push('C0110 未答 MOQ 30/300');
    if (!/dropship|dropshipping|bulk|wholesale|代发/i.test(t1)) autoChecks.push('C0110 未答 dropshipping');
    if (!/price|pricing|quote|单价|价格/i.test(t1)) autoChecks.push('C0110 未答价格需选款核价');
  }
  return { ...sc, jid, transcript: lines.join('\n'), turns: turnsOut, autoChecks, allAiText };
}

async function judgeScenario(sc, sim) {
  const sys = `你是严厉的外贸销售总监，评估 Orient Carry 箱包 WhatsApp AI 接待的真实聊天质量。
评审标准：
1) 热情有人设：像真实外贸业务员（可自然用 Gao / Orient Carry），不生硬客服腔；首句有温度，不是所有会话同一模板。
2) 专业与销售粘性：接住客户原话、记住数量/品类/市场，给具体品类/款式方向或清晰合作步骤，有下一步。
3) 目录与链接诚实（v0.13.1 新策略）：不主动发目录/链接；客户首次要 catalog/website/设计/实拍时，先用热情销售话术问清种类/具体款式/用途或目标市场，第一轮不能直接甩链接；客户回答种类/款式后的下一轮再给对应分类链接和 1–2 张实拍图；绝不能在没发目录时说 from the catalog/看中目录哪款；不编不存在的网址。
4) 不死路、不推诿：禁止 let me check... shortly 这类空话；不能对供应商推销问款号；账期/credit 要直接说 100% before shipment、首单不支持账期。
5) 简洁自然有粘性：每轮 1–3 句，最多 1–2 个问题，不连珠炮、不重复链接、不编价格/交期/库存；客户一条消息问 ≥3 个问题时必须逐条正面回答（能答的直接答，需核实的说明问团队）+ 最后 1 条自然销售反问，不能只回一句干瘪追问或漏答。
特别关注：${sc.focus}
请严格输出精简 JSON（不要 markdown，不要长解释，better_replies 最多 1 条且 suggested_en 不超过 30 个英文单词）：
{"scores":{"warmth":0-10,"professional":0-10,"sales_stickiness":0-10,"catalog_honesty":0-10,"next_step":0-10},"overall":0-10,"passed":true/false,"issues":["最多4条，每条不超过30字"],"better_replies":[{"turn":1,"issue":"不超过20字","suggested_en":"不超过30词"}],"summary":"不超过30字"}`;
  const user = `场景：${sc.title}\n真实模拟对话（由当前线上同款链路+后台 ${MODEL} 生成）：\n${sim.transcript}\n\n自动规则检查发现：${sim.autoChecks.length ? sim.autoChecks.join('；') : '无'}\n请基于对话内容与自动检查给出严格复盘。`;
  const raw = await chat([{ role: 'system', content: sys }, { role: 'user', content: user }], { jsonMode: true, temperature: 0.15, maxTokens: 2800, timeoutMs: 90000 });
  let parsed = null;
  try { parsed = extractJson(raw); } catch {}
  if (!parsed || typeof parsed !== 'object') {
    // GLM-4-Flash 偶尔仍会截断长 JSON：尽量抢救已输出的 overall / passed，避免把 7.5 分误记为 0 分。
    const s = String(raw || '');
    const om = s.match(/"overall"\s*:\s*([0-9]+(?:\.[0-9]+)?)/);
    const pm = s.match(/"passed"\s*:\s*(true|false)/i);
    if (om) {
      const issues = [...s.matchAll(/"issues"\s*:\s*\[([^\]]*)/g)].flatMap((m) => [...m[1].matchAll(/"([^"]{2,80})"/g)].map((x) => x[1])).slice(0, 4);
      parsed = { overall: Number(om[1]), passed: pm ? /true/i.test(pm[1]) : Number(om[1]) >= 6, issues, better_replies: [], summary: '评审原文截断，已按原文分数抢救解析' };
    } else {
      parsed = { overall: 0, passed: false, issues: ['评审 JSON 解析失败：' + s.slice(0, 160)], better_replies: [], summary: '评审解析失败' };
    }
  }
  return parsed;
}

const results = [];
for (let i = 0; i < selected.length; i++) {
  const sc = selected[i];
  console.log(`[${i + 1}/${selected.length}] 模拟 ${sc.id} ...`);
  let sim = null;
  try {
    sim = await runScenario(sc, i);
    const review = await judgeScenario(sc, sim);
    results.push({ id: sc.id, title: sc.title, autoChecks: sim.autoChecks, review, transcript: sim.transcript, turns: sim.turns });
    const score = Number(review?.overall);
    console.log(`  => overall=${Number.isFinite(score) ? score : '?'} passed=${review?.passed} autoChecks=${sim.autoChecks.length}`);
    if (sim.autoChecks.length) console.log('   auto: ' + sim.autoChecks.join('；'));
  } catch (e) {
    console.error(`  x ${sc.id} 失败: ${e.message}`);
    results.push({ id: sc.id, title: sc.title, error: String(e?.message || e).slice(0, 300) });
  }
  await sleep(400);
}

const avg = (() => {
  const scores = results.map((r) => Number(r.review?.overall)).filter(Number.isFinite);
  return scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null;
})();
const payload = {
  ok: true, runAt: new Date().toISOString(), model: MODEL, dataDir: tmpDir,
  scenarioCount: results.length, avgScore: avg,
  passed: results.filter((r) => r.review?.passed).length,
  autoCheckScenarios: results.filter((r) => r.autoChecks?.length).length,
  results,
};
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(payload, null, 2));
console.log(`\nDONE ${results.length} scenarios | avg=${avg} | passed=${payload.passed}/${results.length} | autoCheck=${payload.autoCheckScenarios}`);
console.log('OUT=' + outFile);