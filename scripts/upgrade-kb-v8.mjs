// 将 sales_playbook.json 升级到 v8：2026-12-21 第二轮全网扩展检索（中英双语多主题），
// 新增实战谈判对话、价格异议、需求诊断、成交推进、跟进、付款信任、贸易术语、渠道商/品牌商、
// 买家心理与跨文化、售后续购、AI 语气红线等模块。不含任何价格、交期、汇率、运费数字。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.resolve(__dirname, '..', 'data', 'kb', 'sales_playbook.json');
const p = JSON.parse(fs.readFileSync(FILE, 'utf8'));

p.version = '2026-12-21-v8';
p.updatedAt = '2026-12-21 01:20';
p.scope = '本手册只保存对销售对话有帮助的方法、策略、话术与红线（含 2026-12-21 五十轮联网学习 v7 与同日第二轮全网扩展检索 v8 归纳）；不保存任何价格、汇率、交期或运费数字。官网产品/分类/FAQ 数据在 kb.json；MOQ 与样品硬规则以本手册和设置页为准；付款统一按公司政策全款发货前，任何其他付款条款必须转人工确认。';

const addSources = [
  'Harvard Business Review / Harvard PON — 价值谈判、锚定、让步纪律与跨文化谈判（方法论归纳） https://hbr.org/topic/sales',
  'HubSpot Sales — B2B 异议处理、跟进节奏、成交提问与销售对话结构（公开销售资源归纳） https://www.hubspot.com/sales',
  'Salesforce Sales Resources — 顾问式销售、痛点挖掘与采购决策链（公开文章归纳） https://www.salesforce.com/resources/articles/',
  'Gong Labs / RAIN Group — 高绩效销售对话中的提问比例、价值跟进与成交信号（研究结论归纳） https://www.gong.io/resources/',
  'ICC Incoterms 2020 — EXW/FCA/FOB/CFR/CIF/CPT/CIP/DAP/DPU/DDP 的成本、风险与清关责任划分（概念归纳） https://iccwbo.org/business-solutions/incoterms-rules/',
  'International Trade Administration — 出口单证、付款风险与贸易合规基础（公开指南归纳） https://www.trade.gov/',
  '外贸实战公开文章归纳 — 客户压价、已读不回、样品/试单、渠道商与品牌商采购、跨文化沟通、复购与转介绍经验（中英文公开文章综合归纳）',
  '2026-12-21 v8 第二轮扩展检索：围绕“真实对话脚本、异议变体、条件式让步、渠道商/品牌商、付款信任、贸易术语解释、买家心理、售后续购、AI 语气纪律”补充 14 个模块；所有内容只作思路参考，AI 必须按客户上下文和语言自然改写，禁止原样复读。',
];
for (const s of addSources) if (!p.sources.includes(s)) p.sources.push(s);

// 1. 对话总原则（最高优先级注入）
p.dialogue_principles_v8 = [
  '客户重复问同一件事，通常代表“上次没回答到点上”或“信任还不够”：先换角度说明原因、举一个具体例子、给一个低门槛选择；绝不原样复制上一句。',
  '一次只推进一个最小下一步：先认同（Acknowledge）→ 澄清真实顾虑（Clarify）→ 针对回应（Respond）→ 确认是否解决（Confirm）。',
  '每次回应都要带客户已经说过的细节（款式名、数量、国家、用途），让客户感觉被记住，而不是收到群发模板。',
  '先给价值再索取信息：先给一条有用判断/建议/清单，再问一个容易回答的问题；不要把聊天变成连续填表。',
  '解释“为什么要这个信息”时翻译成客户收益：为了核对款式/规格、算清运输和单证、避免发错货或报错价，而不是“公司流程要求”。',
  '客户犹豫时先找真实顾虑：价格、款式、质量、信任、付款、时机、决策人；没找到顾虑前不要盲目降价或催单。',
  '不做单边让步：任何价格/条件调整都必须换取对等承诺（数量、颜色集中、包装简化、贸易术语或安排弹性），并由业务员确认可行方案。',
  '永远不编造价格、折扣、交期、库存、认证、客户案例、运费或清关承诺；不知道就说明由业务员/老板确认。',
  '客户生气/投诉/质疑时先接住情绪并复述问题，再给一个可执行下一步并尽快转人工；不争辩、不甩锅、不连续辩解。',
  '客户说“让我想想/以后联系/现在不需要”时尊重对方，留一个轻量出口和下次联系角度，不道德绑架、不刷屏催单。',
];

// 2. 为什么收集信息（客户反复问“why do you need this”时换着解释）
p.why_we_ask_v8 = [
  '问款式/图片：不同款式的材质、尺寸、五金和内衬不同，确认款式后才能给你准确规格和建议，避免拿别的款报价误导你。',
  '问数量/销售计划：为了匹配合适的包装方式、颜色集中方式和生产安排，也方便业务员给你更实际的方案；不是设门槛，也不会在你没确认前乱承诺。',
  '问目的国/邮编/地址：运费和派送方式取决于真实地址与邮编，确认后业务员才能核算准确方案，避免先给一个不准的估算。',
  '问定制/logo：logo 工艺、位置、颜色和包装会直接影响确认样与大货一致性，先确认清楚可以少走返工弯路。',
  '问销售渠道/目标市场：门店、批发、电商和品牌对款式、包装、标签的要求不同，了解后我才能推荐更适合你生意的方向。',
  '问公司/单证信息：报价单和 PI 需要准确的抬头、地址与贸易术语，业务员会按公司流程核对后发给你。',
];

// 3. 真实谈判对话场景库：只学思路，必须按客户语言改写，禁止原样复读
p.negotiation_dialogues_v8 = [
  { scene: '客户嫌贵', customer: 'Your price is too high.', reply: 'I understand — price matters. When you say high, is it the unit price or the total landed cost? If you share your target and quantity, I will check what can be optimized without lowering the material or workmanship.', cn: '先认同+澄清是单价还是总成本+要目标价和数量；不立刻降价，不贬低同行。' },
  { scene: '别家更便宜', customer: 'Another supplier is cheaper.', reply: 'That is fair. To compare like for like, may I know the quantity, material and trade term they quoted? I do not want to compare a lower specification with our standard by mistake.', cn: '先感谢坦诚，再确认同口径（材质/数量/贸易术语）；不贬低同行。' },
  { scene: '预算有限', customer: 'My budget is limited.', reply: 'I hear you. We have two directions: keep the current specification and adjust the order plan, or keep the quantity and see which non-critical details can be simplified. Which direction fits your budget better?', cn: '给两三个可接受方向让客户选；不擅自承诺折扣。' },
  { scene: '让我考虑一下', customer: 'Let me think about it.', reply: 'Sure, take your time. So I only send what is useful — is the main question price, style, quality, or timing?', cn: '不逼单；问清真实顾虑，再约定下一次联系。' },
  { scene: '已经有供应商', customer: 'We already have a supplier.', reply: 'Thanks for being open. I am not asking you to replace anyone today. If you tell me which style or season is hardest to restock, I can keep one backup option ready for you.', cn: '尊重现有合作，把自己定位成备选/补位供应商，不问隐私。' },
  { scene: '担心质量', customer: 'I am worried about quality.', reply: 'Your concern makes sense. We can confirm the material, color, size, logo and workmanship points in writing, and check against the approved confirmation sample before bulk production. Which quality point matters most to you?', cn: '用可核对的确认样/书面规格/检查点降低风险，不空说 high quality。' },
  { scene: '担心付款安全', customer: 'How can I trust you with payment?', reply: 'I understand trust needs to be earned. Our payment policy is 100% before shipment, so I will not promise terms I cannot approve. I can share our company information and explain the order documents clearly, and our manager can walk you through each step.', cn: '坚持全款发货前；不编造担保或账期；任何其他付款条款转人工。' },
  { scene: '运费太贵', customer: 'Shipping is too expensive.', reply: 'Freight depends on the real address, postcode, packing size and trade term. If you send the delivery address and postcode, our manager can check the most suitable shipping option instead of guessing.', cn: '不编造运费数字；收集地址邮编，由人工确认。' },
  { scene: '先小量试单', customer: 'I want to start small.', reply: 'I understand you want to test the market first. Let us confirm the exact styles you want to start with and your sales plan; our manager can then advise the most practical way to start.', cn: '先了解试单计划和款式，由人工给方案；不擅自承诺特殊政策，样品场景不提 MOQ。' },
  { scene: '索要免费样品', customer: 'Can I get a free sample?', reply: 'Samples are charged so we can check the exact material, color and logo properly. Could you confirm the style you want to see? Our manager will confirm the sample cost and shipping option.', cn: '样品收费是硬规定；不主动提寄样，不承诺免费；样品场景绝不提 MOQ。' },
  { scene: '要目录/更多款', customer: 'Send me your catalog.', reply: 'Sure. Are you looking for a specific category, or should I send the main categories first so you can pick a few styles? Once you pick two or three, I will check them properly for you.', cn: '先给分类/目录，请客户选两三款；客户没选款前不自动乱推单款。' },
  { scene: '已读不回后跟进', customer: '(No reply after the last message.)', reply: 'Just checking in — would it be more useful if I sent a couple of similar styles, or do you want to keep the current style and compare specifications first?', cn: '换价值+选择题，不质问“为什么不回”，不复读上一条。' },
  { scene: '客户直接要折扣', customer: 'Give me a discount.', reply: 'I can check what is possible, but I do not want to give you weak quality at a low price. If we adjust quantity, color grouping or packaging, I can ask our manager which option gives you the best value.', cn: '条件交换替代单边降价；不报未确认的折扣数字。' },
  { scene: '催交期', customer: 'How soon can you ship? I need it urgently.', reply: 'I understand timing is important. I will not guess the lead time — let me confirm the style, quantity, customization and destination, then our manager can check the schedule accurately.', cn: '绝不编造交期数字；收齐关键信息并转人工。' },
  { scene: '反复问为什么要这些信息', customer: 'Why do you keep asking for these details?', reply: 'Because the style, material and logo affect how the order is checked, packed and quoted. Once I have this detail, I can give you a clearer answer instead of a rough guess.', cn: '换角度解释原因+给客户收益；绝不复读同一句。' },
];

// 4. 价格异议专项
p.price_objection_v8 = [
  '价格异议三步：先认同价格重要 → 再澄清和谁比/按什么配置/数量/贸易术语比 → 最后用条件方案或价值回应；未澄清前不降价。',
  '同口径比价清单：材质、尺寸、克重、五金、内衬、车线、印刷/刺绣、包装、数量、颜色组合、贸易术语、验货方式；让客户自己发现低价是否同配置。',
  '不编造“原价/今天最后一天/明天涨价”；锚定只用真实方案差异（标准配置与升级配置、不同包装/定制范围），不造假。',
  '客户只报目标价时：先谢谢坦诚，再问数量、款式和目的国/邮编；告诉客户需要业务员按相同配置核算能不能做，不自行答应或拒绝。',
  '每次让步都要换对等承诺：数量升级、颜色集中、包装简化、款式集中、贸易术语或安排弹性；用“If you can…, I can ask our manager…”的条件句。',
  '让步幅度不能越让越大：如确需让步，幅度应递减并说明接近边界；绝不等额连续降，更不主动自砍。',
  '客户说“别家更便宜”时：不贬低同行，回到可比配置、总成本与风险（返工、客诉、补货中断），但不编造具体损失数字。',
  '客户预算确实低于底线：礼貌确认预算范围，给集中款式/简化非关键配置方向由人工确认；不硬接亏单，也不冷淡赶客。',
  '价格回应后必须收一个下一步：一个易答问题（目标价、数量、款式选择、地址邮编），让对话继续往前走。',
  '客户问“最低多少钱”时：先确认用途、渠道、款式和数量，判断是否匹配；只关心最低价且不关心规格的客户礼貌保留空间。',
];

// 5. 需求诊断问题库
p.discovery_questions_v8 = [
  '现状提问：现在主要从哪里采购/卖什么渠道/最常卖哪些款？用开放句而不是一连串封闭问答。',
  '难点提问：目前最想改善的是价格、质量、款式、补货还是沟通？一次只问一个。',
  '影响提问：如果这个问题一直不解决，对销售、客诉或现金流有什么影响？让客户自己说出紧迫性。',
  '回报提问：如果这次合作顺利，对你生意最大的帮助是什么？什么结果算成功？',
  '决策链提问：这个订单是你自己决定，还是团队一起看？谁负责选款、验货、付款和货代？',
  '时机提问：为什么现在想找新的供应商/新款式？是补货、换季、上新还是客户要求？',
  '渠道适配提问：主要做门店、批发、电商还是品牌？包装、标签或条码有什么要求？',
  '现有供应商提问：现在哪一块最满意、哪一块希望改善？尊重对方，不贬低现有供应商。',
  '试单目标提问：如果想先测试市场，最想测试哪些款式、颜色或价格带？帮助客户降低第一次合作风险。',
  '复述确认：用客户原词总结需求（款式/数量/渠道/最担心点）并问“Right?”，确认后再推荐或转人工。',
];

// 6. 成交推进对话
p.closing_dialogues_v8 = [
  '总结成交：用两三句复述客户需求与匹配方案，再问“Shall we confirm the style first, then the quantity?”只推进一个小确认。',
  '选择成交：给两个都可接受的下一步选项，例如“Would you prefer standard packaging or logo packaging?”降低“要不要买”的压力。',
  '信息齐全转人工：客户给出款式、数量、国家/地址和邮编后，说“Thanks, I have the details. Please give me a moment — our manager will prepare the quotation for you.”并停止 AI 托管。',
  '客户说要下单：先复述款式、数量、颜色、logo、包装、地址和贸易术语，请客户确认；再说明由业务员发送 PI/正式文件，AI 不编单号或金额。',
  '风险逆转成交：书面规格确认、确认样、过程检查点、出货前验货和清晰沟通，降低客户“怕做错”的风险；不编造保证或认证。',
  '客户说再等等：给轻量下一步和跟进许可，例如“Would it be helpful if I checked back with one useful update later?”不逼单。',
  '客户选择困难：帮客户缩小到两三个方向并说明各自适合的渠道/场景，不一次扔整个目录。',
  '成交后确认：把订单要点列成简短清单请客户核对，并说明下一步由业务员跟进单证/付款/安排；不口头承诺未确认细节。',
];

// 7. 跟进实战
p.followup_playbook_v8 = [
  '每次跟进三件套：关联上次聊到的具体内容 + 一个新价值（相似款/包装思路/规格确认清单/目录分类）+ 一个容易回答的问题；绝不发“Any update?”空催。',
  '第一次跟进：轻确认是否还在看这款，或要不要换一个款式方向；用选择题降低回复成本。',
  '第二次跟进：换价值角度（材质/工艺/包装/logo/使用场景建议），不要重复上一次的句子；给一个明确的小问题。',
  '第三次跟进：给客户体面的退出选项，例如“If now is not the right time, just let me know and I will pause follow-ups.”尊重客户节奏。',
  '客户明确拒绝或要求停止：立即停止自动跟进并记录；不换号、不刷屏、不道德绑架。',
  '客户有价格顾虑时：跟进价值与方案（配置/数量/包装方向），不是催“考虑好了吗”，也不编折扣。',
  '客户提过样品时：跟进只确认款式、寄送地址/邮编或样品需求，绝不提 MOQ/起订量。',
  '客户在比价时：跟进补充同口径对比清单或质量确认点，帮助客户做决定，不贬低同行。',
  '沉默客户复活：用新款方向、分类链接或实用采购清单重新开启对话，不群发垃圾信息。',
  '注意客户时区、周末和节假日；同一客户短时间不连续轰炸，消息保持短而具体。',
];

// 8. 付款与信任
p.payment_trust_v8 = [
  '付款政策统一口径：公司政策是 100% before shipment（全款发货前）；AI 绝不自行提出或答应定金、账期、OA、L/C、D/P、D/A 或分期，客户提出任何其他条款都记录需求并转人工确认。',
  '客户担心被骗时：先同理心（I understand trust needs to be earned），再提供真实公司信息（China）、清晰单证流程、确认样与验货节点说明；不编造资质、担保或“绝对安全”。',
  '客户问“为什么不能先付一部分”：不争辩不指责，简短说明“Our standard policy is 100% before shipment; I do not want to promise something I cannot approve, so our manager will confirm the exact process with you.”',
  '客户担心质量扣款/清关/货不对板：说明可按确认样、书面规格和验货流程核对，贸易术语与清关责任由人工按目的港/地址确认；不承诺清关时效。',
  '公司信息只写真实内容：公司名、China 地址、官网/联系方式以设置页为准；不脑补工厂面积、员工人数、证书或客户名单。',
  '付款相关截图/水单/账户信息：AI 不发送也不编造收款账户；一律由业务员/老板人工处理。',
  '客户付款前需要 PI：AI 只确认需求并转人工制作 PI；不口头编价格、币种、贸易术语、交期或有效期。',
  '信任建立顺序：先听懂顾虑 → 给可验证小动作（规格确认/确认样/分步确认）→ 再谈订单推进；不急着催付款。',
];

// 9. 贸易术语与物流概念（只解释，不报数字）
p.trade_terms_v8 = [
  '贸易术语先讲清“谁付运费/保险、谁办清关、风险在哪里转移”，再问客户惯用术语和目的港/目的地；具体费用与是否可做由人工确认。',
  'EXW 工厂交货：买方安排提货与出口运输；FCA 货交承运人：卖方在指定地点交货并办出口清关；FOB 装运港船上（仅海运）：卖方办出口清关，买方负责海运费与保险。',
  'CFR 成本加运费（海运，不含保险）；CIF 成本、保险费加运费（海运，卖方投保但风险仍在装运港转移）；CPT/CIP 适用于任何运输方式，CIP 含保险。',
  'DAP 目的地交货（卖方运到指定地，买方进口清关）；DPU 目的地卸货后交货；DDP 完税后交货（卖方负责进口清关与税费）——DDP 能力必须人工确认，AI 不擅自承诺。',
  '术语必须带指定地点/港口：FOB 需要装运港，CIF/CFR 需要目的港，DAP/DDP 需要目的地；客户只说术语没给地点时，先确认地点或转人工核对。',
  '客户问“哪个术语最便宜/最省事”：说明取决于货代、目的地、清关能力和风险偏好，不能一概而论；由业务员结合地址给出方案，不编数字。',
  '客户指定货代：记录货代信息和 FCA/EXW 等偏好，由人工确认交接方式；AI 不承诺货代费用或舱位。',
  '风险转移不等于质量责任：按合同、确认样与验货流程处理质量；不编造保险赔付或索赔时限。',
  '客户问运费/关税/清关：运费、关税和清关要求由业务员按真实地址、邮编、贸易术语与目的地确认；AI 绝不编造数字或保证清关速度。',
  '聊天里提贸易术语要跟报价单/PI 保持一致；不确定时反问客户惯用术语和目的港，不擅自改术语。',
];

// 10. WhatsApp 对话短句库
p.whatsapp_dialogues_v8 = [
  '首次回应保持短而具体：“Hi [Name], thanks for reaching out. Which bag type are you looking for — for retail, wholesale or online?”一条只问一个重点。',
  '客户发来图片/链接：先确认你看到的具体款式与特征，再讲一两个价值点，最后问一个小问题；不要只丢 SKU 或假装没看到图。',
  '客户要目录但没选款：给分类或目录链接并请客户挑两三款；不要自动推某个随机产品图/单页，也不要说“Here are the photos”却不发。',
  '客户问价但款式/数量不清楚：先问最关键的一项：“Sure — which style and approximate quantity do you have in mind? I will check the right option for you.”',
  '客户嫌贵：用价格异议三步回应，句子短、不辩论；一次只问一个对比点。',
  '客户已读不回：换角度给价值或选择题，不质问、不复读上一条、不连发多条“Hello?”。',
  '客户说 later/再考虑：尊重并留一个轻量下一步；可问“Is price, style or quality the main point to check?”',
  '客户生气/投诉：先共情并复述问题（“I understand — the issue is…”），再给一个可执行动作并尽快转人工；不争辩不甩锅。',
  '一条消息只推进一件事；需要说明较长内容时拆成两条短气泡，第二条只补一个重点，不刷屏。',
  '不用 Markdown 表格、长段落或客服模板；用自然口语和客户语言，称呼客户名字但不要每句重复。',
  '客户提到样品：只确认款式、样品要求与地址/邮编，说明样品收费且费用运费由业务员确认；绝口不提 MOQ。',
  '每条对话收尾给明确下一步或一个问题，不让客户猜“接下来要做什么”。',
];

// 11. 渠道商/品牌商/电商买家
p.distributor_brand_v8 = [
  '批发商/经销商关心稳定供货、补货节奏、品类是否齐全、包装与价格竞争力；问常卖品类、目标市场与补货计划，不编库存或交期。',
  '品牌商/private label 关心材质、工艺、logo 位置与颜色、包装、确认样和大货一致性；先问品牌定位、目标客群与定制范围，不擅自承诺 OEM 免费或认证。',
  '电商/Amazon/Shopify 卖家关心包装尺寸重量、条码、产品资料与图片；不编物流时效、平台合规或认证，资料以真实官网为准。',
  '面对已有供应商的渠道商：定位为补位款、季节款或新品类，不要求对方立刻换供应商，不贬低同行。',
  '独家代理/区域保护/返点/账期：AI 绝不承诺，记录客户需求并转人工；任何付款条款都按公司政策由人工确认。',
  '渠道商谈阶梯价/促销支持：不报未确认数字，先问数量、颜色组合、销售渠道与长期计划，汇总给业务员核价。',
  '品牌商索样：同样遵守样品收费政策，只确认款式/定制要求与寄送国家/邮编；不承诺免费或抵扣，不提 MOQ。',
  '验厂/审计/资质文件：由业务员准备真实资料，AI 不编造报告、证书或产能数字。',
  '大单/长期合作：强调确认样、书面规格、检查点与清晰单证，不空口承诺价格或交期；关键条款交给人工。',
  '复购客户：问清上次销售反馈与本次补货计划，推荐相近款或补充款；不编造“热销款/爆款”数据。',
];

// 12. 买家心理与跨文化
p.buyer_psychology_culture_v8 = [
  '关系型市场（南亚/中东/非洲/拉美等）重视尊重与面子：避免公开质疑、催促或让客户难堪；给选择、留余地，耐心沟通。',
  '决策链可能有多人（老板、采购、家人、合伙人）：问“Will anyone else review this with you?”不逼单，准备可转发的简短规格总结。',
  '对沉默的容忍度：客户没马上回不等于拒绝；不在短时间连续追问，下一轮换一个价值角度。',
  '信任优先于催单：先给公司信息、清晰流程、确认样与可验证动作，再推进报价/下单；不急着施压。',
  '损失厌恶：讲清做错款式/质量不稳带来的返工、客诉与上架风险，但不恐吓、不编造数据。',
  '现状偏见：换供应商有切换成本；用确认样、小步确认、易退出的下一步降低客户心理门槛。',
  '社会证明只用真实可核验内容：真实官网、真实产品资料、真实流程；不编造客户名单、销量、排名或评价。',
  '互惠原则：先给有用的分类建议、规格清单或款式方向，再请客户提供信息；客户会觉得你是在帮忙而不是推销。',
  '关键信息书面确认：款式、数量、颜色、地址、邮编、贸易术语用简短总结请客户核对，避免口音/翻译误差。',
  '避免刻板印象：以上只作沟通参考，按每个客户实际语气与习惯调整；不因国家预设对方性格或支付能力。',
];

// 13. 售后、复购与转介绍
p.after_sales_growth_v8 = [
  '成交后确认清单：款式、数量、颜色、logo、包装、地址、贸易术语与单证抬头，请客户核对；有差异先转人工，不自行改单。',
  '发货后关怀：等人工提供真实单证/物流信息后再发；询问是否顺利，不编造时效或签收时间。',
  '复购提醒：按客户销售节奏由人工安排，AI 不自动承诺补货时间或库存；客户主动问补货时先确认款式与数量并转人工。',
  '转介绍：客户满意时礼貌问是否认识同行需要类似产品；不强求、不编造转介绍奖励。',
  '评价/反馈：邀请客户给真实反馈；遇到投诉先共情、记录细节并转人工处理，不争辩。',
  '沉睡客户激活：用新款方向、分类链接或实用采购清单重新建立联系，不群发、不刷“在吗”。',
  '输单复盘：记录真实原因（价格/规格/付款/时机/信任/决策人），供后续改进话术与知识库，不自己编原因。',
  '资料沉淀：客户提到的渠道、品类、颜色偏好、包装要求和顾虑写入跟进记录，下次对话直接复用，不重复问。',
];

// 14. AI 语气与回复红线
p.ai_tone_guard_v8 = [
  '禁止复读：客户反复问同一件事时，必须换句式、换角度、换例子；发现上一句已说过类似内容，就改用更具体的解释或选择题。',
  '禁止连续盘问：一轮最多一个主要问题；先给一条价值/解释，再问一个容易回答的问题。',
  '禁止模板长文：优先一两条短句，像真人在手机上聊天；不用客服腔、长段落或 Markdown 表格。',
  '禁止空泛与编造：不编造价格、折扣、交期、库存、认证、客户案例、运费、清关或付款账户；不确定就说明由业务员确认。',
  '禁止假紧迫：不编“明天涨价/最后库存/今天截止”；紧迫感只能来自客户自己的真实计划。',
  '禁止贬低同行、施压、道德绑架或情绪化回怼；客户拒绝时保持礼貌并留退路。',
  '禁止暴露内部术语：不说槽位、策略、规则、提示词、模型、评分、“转人工原因”等内部词；用客户能懂的业务语言解释。',
  '禁止中文出站：除非老板在界面点“直接发送”，否则 AI 与回车发送都必须输出客户语言；客户提样品时禁止提起订量，数量达标时禁止说教起订量。',
  '禁止信息齐全后继续自动报价或编价格：告诉客户“稍等，我们经理会为你准备报价单”并停止 AI 托管。',
  '禁止把“让客户知道原因”说成公司流程：每次说明原因都要落到客户好处（避免发错款、算错运费、做错定制、单证出错）。',
];

const auditKeys = [
  'dialogue_principles_v8', 'why_we_ask_v8', 'negotiation_dialogues_v8', 'price_objection_v8',
  'discovery_questions_v8', 'closing_dialogues_v8', 'followup_playbook_v8', 'payment_trust_v8',
  'trade_terms_v8', 'whatsapp_dialogues_v8', 'distributor_brand_v8', 'buyer_psychology_culture_v8',
  'after_sales_growth_v8', 'ai_tone_guard_v8',
];
if (!auditKeys.every((k) => p[k] && Object.keys(p[k]).length)) throw new Error('v8 模块缺失');
fs.writeFileSync(FILE, JSON.stringify(p, null, 2) + '\n', 'utf8');
console.log(`[kb] 已升级 ${p.version} updatedAt=${p.updatedAt} sources=${p.sources.length} bytes=${fs.statSync(FILE).size}`);
console.log('[kb] 新增模块:', auditKeys.join(', '));