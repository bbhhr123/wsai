import fs from 'node:fs';

const PB = 'H:/出海/WSAI-work/data/kb/sales_playbook.json';
const BAGS = 'H:/出海/WSAI-work/data/kb/industry/bags.json';
const now = new Date();
const iso = now.toISOString();
const stamp = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(now).replace(/\//g, '-');

function setByPath(obj, path, val) {
  const parts = path.replace(/\[(\d+)\]/g, '.$1').split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]];
  cur[parts[parts.length - 1]] = val;
}

const pb = JSON.parse(fs.readFileSync(PB, 'utf8'));
const p = {
  'core[2]': '不要主动发目录或链接：先用聊天了解需求；客户明确索要资料时，先用热情销售话术问清想要哪类包/具体款式/用途，等客户回答后再给最相关分类或产品链接与实拍图；不发无关内容。',
  'discovery.rules[3]': '客户说 send catalog / share designs / website / photos 等明确要资料时：不要直接甩链接；先用热情销售话术接住并问清他想要哪类包/具体款式/用途，等客户回答后再给最相关真实分类链接和 1–2 张实拍图，再顺势问一个轻问题。',
  'discovery.rules[4]': '客户给出明确品类后：如果客户此前索要过目录/资料，先用销售话术问清其偏好的具体款式（托特/斜挎/单肩等）或目标市场，等客户回答后再发对应分类链接与实拍图；不要直接甩链接，也不要只问问题让客户自己找。',
  'discovery.rules[5]': '客户多次索要资料：仍先用销售话术问清具体种类/款式，不设生硬门槛；客户回答种类后立刻给最相关链接与实拍图，只发最相关内容。',
  'catalog_policy[0]': '不主动发目录/链接；客户明确索要目录/画册/官网/设计/实拍图时，先热情接住并用销售话术问清要什么种类/具体款式/用途（如 Backpacks, handbags, travel bags or something else?），等客户回答后再给最相关真实分类链接并配 1–2 张实拍图；不要一上来直接甩链接。',
  'catalog_policy[1]': '客户回答种类/款式后再给资料：按品类给分类链接，挑 1~2 款匹配产品，产品名称 + 真实产品页链接；客户明确要图片时再配图。客户未索要资料时不主动贴链接。',
  'catalog_policy[2]': '客户第一句只是问 more info / 了解一下：先用有温度的人设自我介绍（如 Hi! This is Gao from Orient Carry 👋）回应来意，再给 2–3 个容易回答的品类例子；客户若明确要目录/画册/产品图，也先用销售话术问清想看哪类包/款式，再在下一轮发对应链接和实拍图。',
  'whatsapp[17]': '只在客户锁定具体款式或明确索要具体款式图片时才发产品图；泛泛要目录/热销款时，先用销售话术问清品类/具体款式/用途，等客户回答后再按需求给最相关分类链接或总目录并引导选款，不直接甩总目录。',
  'scenarios.catalog_qualified[0]': '客户已回答种类/款式且明确要资料：确认需求，给最相关分类链接或 1~2 款匹配产品链接，必要时配图；保持 1–2 条短消息，再用销售话术推进下一步。',
  'whatsapp_sales_v7[5]': '客户要目录/热销款/照片但还没选款：先用热情销售话术问清他想要哪类包/具体款式/用途和目标市场；客户回答后再给最相关分类链接或挑两三款请客户选 2-3 款；绝不直接甩总目录，不自动推随机产品图/产品页，也不说“Here are the photos”却没发。',
  'negotiation_dialogues_v8[10].cn': '先用销售话术问清想看哪类包/具体款式/用途和目标市场，客户回答后再按需求给最相关分类链接或挑两三款；不直接甩总目录，不自动乱推单款。',
  'whatsapp_dialogues_v8[2]': '客户要目录但没选款：先用销售话术问清想看的品类/具体款式/用途和目标市场，客户回答后再按需求给最相关分类链接或目录链接，请客户挑两三款；不要直接甩总目录，不要自动推随机产品图/单页，也不要说“Here are the photos”却不发。',
  'ai_tone_guard_v8[11]': '链接与说明分离：第一条说清“这是什么系列/目录、下面有实拍图”，第二条单独发真实官网链接；不把长段文字和链接塞在同一条气泡里。只在客户已回答种类/款式、允许发链接时才发；首次索要目录先问清种类。',
  'ai_tone_guard_v8[13]': '客户明确要目录/画册/官网/设计/实拍图时，先用热情销售话术问清要什么种类/具体款式/用途，等客户回答后再发最相关真实链接和实拍图；绝不直接甩链接，也绝不在没发目录时问客户“看中目录哪款 / from the catalog”。',
  'ai_tone_guard_v8[14]': '客户问合作流程/工作规划时用 2–4 步讲清：选款目录 → 确认数量与 logo/包装 → 报价打样 → 大货生产发货，再问一个轻问题；不要主动附目录链接。客户问 anyone available 先回应“I’m here with you”并回答其问题。',
};
for (const [k, v] of Object.entries(p)) setByPath(pb, k, v);
if (!pb.catalog_policy.some(x => String(x).includes('目录策略硬规则（v0.13.1）'))) {
  pb.catalog_policy.push('目录策略硬规则（v0.13.1）：不要主动发目录；客户索要目录/资料时，第一轮只问种类/具体款式/市场，不能直接发链接；客户回答种类后的下一轮才发对应分类链接并配实拍图；严禁没发目录却问“看中目录哪款”。');
}
const pbReview = {
  rv_v080_general_2: '首次来消息先用有温度的人设自我介绍（如 Hi! This is Gao from Orient Carry 👋）接住问候和来意，再问一个自然的问题；客户明确索要目录/画册/官网/设计/实拍图时，先用销售话术问清要什么种类/具体款式/用途，等客户回答后再发最相关真实链接和实拍图，不直接甩链接。',
  rv_v0810_9_qfbr: '目录/产品链接必须分两条消息：第一条用口语说明这是什么目录/系列、强调下面有实拍图；第二条单独发纯链接，链接后紧跟 1–2 张同系列实拍图；不要一条消息里混多个链接或只丢网址。注意：只有客户已回答种类/款式、允许发链接时才发，首次索要目录先问清种类。',
  rv_1798006382403_gen_11: '客户明确索要 catalog/catalogue/website/画册/产品图/设计图时，不要直接发链接；先用热情、专业的销售话术接住并问清想要哪类包/具体款式/用途或目标市场，等客户回答后再给最相关真实分类链接和 1–2 张实拍图，再顺势问一个轻问题。',
  rv_1798006382403_gen_12: '客户说出或回答具体品类（如 Handbags/Backpacks）后：如果此前客户索要过目录/资料，先确认他偏好的具体款式和用途，再给对应分类链接和实拍图；不要在客户首次提品类时就自动发链接，更不能没发链接却问“看中哪款 / which styles catch your eye”。',
  rv_1798006382403_gen_13: '严禁在从未发过目录/官网链接的情况下说“from the catalog / 看中目录哪款 / check our catalog / on our website”；提到目录时必须确保同轮附上真实链接，或改成 collection/款式 等不误导的说法。',
  rv_1798006382403_gen_14: '客户问“你的工作规划/合作流程/how do you work/how to start”时不要只重复问品类：用 2–4 个短步骤说明选款目录→确认数量与 logo/包装→报价打样→大货生产发货，再问一个容易回答的品类/款式或市场问题，不要主动附目录链接；客户问“anyone available”先热情回应“I’m here with you”并直接回答他刚才的问题。',
};
for (const r of pb.review_rules || []) {
  if (r && pbReview[r.id]) r.rule = pbReview[r.id];
}
if (!(pb.review_rules || []).some(r => r && r.id === 'rv_v0131_catalog_kind_first')) {
  pb.review_rules = pb.review_rules || [];
  pb.review_rules.push({
    id: 'rv_v0131_catalog_kind_first',
    ts: now.getTime(),
    createdAt: stamp,
    source: 'v0131_catalog_policy',
    reviewer: 'MainAgent',
    scope: 'general',
    customer: '全部会话',
    type: 'global',
    severity: 'high',
    excerpt: '不主动发目录；索要目录先问种类',
    why: '直接甩目录缺少销售沟通，先问清种类/款式再发最相关链接更专业',
    rule: '【目录策略·最高优先级】不要主动发目录/官网链接；客户索要目录/画册/官网/设计/实拍图时，先用热情销售话术问清“要什么种类/具体款式/用途/市场”，第一轮不能直接发链接；客户回答种类后的下一轮再发对应分类链接+实拍图。客户只聊天未索要资料时绝不主动贴链接。'
  });
}
pb.version = '2026-12-23-v16';
pb.updatedAt = iso;
if (pb.reviewStats && typeof pb.reviewStats === 'object') {
  pb.reviewStats.totalRules = pb.review_rules.length;
}
fs.writeFileSync(PB, JSON.stringify(pb, null, 2) + '\n', 'utf8');

const bags = JSON.parse(fs.readFileSync(BAGS, 'utf8'));
const b = {
  'dialogue_tips[5]': '客户只说 catalog / best sellers / clear photos，未给品类数量预算：先用热情销售话术问清想看的品类/具体款式/用途和目标市场，客户回答后再给最相关分类链接或挑几款，不自动乱推某一款；不要第一句直接甩链接或总目录。',
  'dialogue_tips[11]': '客户要多个品类或每个品类 Top 推荐：先确认优先级和每个品类的具体款式/用途，客户回答后再逐项给最相关分类链接或最多 2 张真实匹配产品卡片；不要没发链接却问看中哪款，也不主动发总目录。',
  'product_card_policy[3]': '泛泛要 catalog / catalogue / best sellers / clear photos（未锁款、未给品类/数量预算）时：先用热情销售话术问清想看的品类/具体款式/用途和目标市场，客户回答后再给最相关分类链接并请客户选 2~3 款；不直接发链接或总目录，不自动发随机产品卡片。',
  'review_rules[1].rule': '箱包客户明确品类或索要目录后：先用热情销售话术问清偏好的具体款式（托特/斜挎/单肩等）或目标市场；等客户回答后再给对应分类链接与实拍图，再根据用途/目标客群给 1–2 个具体款式方向，不堆一堆款式让客户自己挑，也不要在没发链接时问“看中目录哪款”。',
  'review_rules[4].rule': '发给客户女包/背包等分类链接前，先用销售话术问清具体款式/用途；客户回答后再分两条发：第一条说明这是哪类包、下面有实拍图，第二条单独发 /c/<分类> 链接，再用 1–2 张同品类实拍图帮客户确认。',
  'review_rules[5].why': '客户没收到目录却被问看中目录哪款会显得莫名其妙；同时一上来直接甩目录缺少销售沟通。',
  'review_rules[5].rule': '箱包客户说出女包/背包/旅行包等具体品类时，不要立刻自动发链接；先问清偏好的具体款式（托特/斜挎/单肩等）或目标市场，等客户回答后再发对应分类链接（女包 /en/c/womens-bags、背包 /en/c/backpacks、旅行包 /en/c/travel）并配 1–2 张实拍图，再问数量或用途；不要问“看中目录哪款”。',
  'review_rules[6].rule': '客户已告知数量（如 50 pcs）时，先热情确认数量并问清他偏好的具体款式/用途；客户回答后再给对应分类链接或款式方向，链接没发出去前不要让 catalog 成为空指代，也不能没发链接却问看中目录哪款。',
  'review_rules[7].rule': '客户问“I want to work with you, let me your work plans”时，用箱包合作流程回答：先聊清选款方向/品类款式 → 确认数量、logo/包装与市场 → 报价打样 → 大货生产与发货，再问容易回答的品类/款式或数量问题；不要主动附目录链接，也不要只回“which type”或“I’m here”。',
  'review_rules[8].rule': '箱包客户发“Bag pics and rate”但未说品类时，给一句热情确认 + 用销售话术问清想看哪类包/具体款式或请客户发参考图；等客户回答后再发对应分类链接与实拍图；不能直接甩总目录，也不能只回“稍后回复”的空话。',
};
for (const [k, v] of Object.entries(b)) setByPath(bags, k, v);
if (!(bags.review_rules || []).some(r => r && r.id === 'rv_v0131_bags_catalog_kind_first')) {
  bags.review_rules = bags.review_rules || [];
  bags.review_rules.push({
    id: 'rv_v0131_bags_catalog_kind_first',
    ts: now.getTime(),
    createdAt: stamp,
    source: 'v0131_catalog_policy',
    reviewer: 'MainAgent',
    scope: 'industry',
    industry: 'bags',
    customer: '全部会话',
    type: 'global',
    severity: 'high',
    excerpt: '箱包索要目录先问种类',
    why: '先聊清种类/款式再发最相关分类链接，避免第一句直接甩目录',
    rule: '箱包目录策略（v0.13.1）：不要主动发目录/链接；客户索要目录/画册/图片时，先用热情销售话术问清他想要哪类包（双肩包/女包/旅行包等）或具体款式/用途，客户回答后的下一轮再发对应分类链接（女包 /en/c/womens-bags、背包 /en/c/backpacks、旅行包 /en/c/travel）并配 1–2 张实拍图；不要第一句直接发链接。'
  });
}
bags.version = '2026-12-23-v7';
bags.updatedAt = iso;
fs.writeFileSync(BAGS, JSON.stringify(bags, null, 2) + '\n', 'utf8');
console.log('patched', pb.version, pb.review_rules.length, bags.version, bags.review_rules.length);