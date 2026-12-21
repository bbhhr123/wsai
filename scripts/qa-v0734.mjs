// v0.7.34 QA：规则卡引擎（多语言概念归一 + 多意图召回 + 高风险/阶段门控 + 正文兜底）
// 目标：换说法可召回；不相关规则不混入；上下文预算稳定；历史 56 条规则全部可达；无模型调用、纯本地零额度。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa734-'));
const pbFile = path.join(tmp, 'sales_playbook.json');
const indFile = path.join(tmp, 'bags.json');
const srcPb = process.env.QA_PLAYBOOK_FILE || path.join(ROOT, 'data/kb/sales_playbook.json');
const srcInd = process.env.QA_INDUSTRY_FILE || path.join(ROOT, 'data/kb/industry/bags.json');
fs.copyFileSync(srcPb, pbFile);
fs.copyFileSync(srcInd, indFile);
process.env.WSAI_PLAYBOOK_FILE = pbFile;
process.env.WSAI_INDUSTRY = 'bags';
process.env.WSAI_INDUSTRY_FILE = indFile;

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const results = [];
const check = (name, fn) => {
  try {
    const detail = fn();
    results.push({ name, ok: true });
    console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`FAIL ${name}${e && e.message ? ' :: ' + e.message : ''}`);
  }
};

const pb = JSON.parse(read('data/kb/sales_playbook.json'));
const kb = await import(modUrl('src/kb.js'));
const rc = await import(modUrl('src/rulecards.js'));
const km = await import(modUrl('src/kbmanage.js'));
const screenMod = await import(modUrl('src/screen.js'));

const sel = (q, stage = 'contacted', slots = {}, p = pb) => rc.explainRuleSelection(p, q, slots, stage);
const groupsOf = (r) => {
  const g = {};
  for (const c of r.selected) (g[c.group] ||= []).push(c.id);
  return g;
};
const idsOf = (r) => r.selected.map((c) => c.id);

// ---------- 多语言换说法用例：每个概念至少覆盖英/中/西/法/阿/俄/印地/罗马乌尔都中的多种 ----------
const CONCEPT_CASES = {
  price_objection: [
    "That's way out of my budget", "Can you do better on the price?", "Your quote is higher than another factory",
    "I only have $3 per bag", "Any room for negotiation?", "Can you beat this price?", "That's a bit steep for me",
    "It's beyond what I planned to spend", "Can you sharpen your pencil?", "What's your best offer?", "Can you work with my target?",
    "El precio es muy alto, necesito un descuento", "está fuera de mi presupuesto",
    "Votre prix est trop eleve, pouvez-vous baisser?", "c'est au-dessus de mon budget",
    "السعر غالي جدا هل يوجد خصم؟", "هذا فوق ميزانيتي",
    "Цена слишком высокая, есть скидка?", "это выше моего бюджета",
    "这个价格有点高，能便宜一点吗", "超出预算了",
    "कीमत बहुत ज्यादा है, कुछ कम कीजिए", "यह मेरे बजट से ज्यादा है",
    "aap ka rate zyada hai, kam karo", "budget se bahar hai",
  ],
  catalog: [
    "Can you share your lookbook?", "Do you have pictures of your bags?", "Show me what you have", "Can I see your range?",
    "Can you show me your best sellers?", "¿Me puede enviar el catalogo?", "avez-vous un catalogue?",
    "أرسل لي الصور", "أريد رؤية المجموعة", "пришлите фото", "можно посмотреть коллекцию?",
    "有产品图吗", "发一下产品册", "फोटो भेजो",
  ],
  sample: [
    "Can I order one piece to test?", "Do you provide a pre-production sample?", "How much for one sample?",
    "Can I see a physical unit first?", "Can I buy just one to try?", "Can I get a sample?",
    "necesito una muestra", "¿Puedo ver una muestra física?", "je voudrais un echantillon", "Je peux voir un exemplaire?",
    "أريد عينة", "нужен образец", "能先拿个样吗", "可以先寄一个样吗", "सैंपल भेज सकते हैं?", "क्या मैं एक नमूना देख सकता हूँ?",
  ],
  moq: [
    "What's the smallest quantity I can order?", "Can I start with 50 pieces?", "minimum per style?", "What's your minimum per color?",
    "Do you accept small trial orders?", "Can I order less than 100?", "¿Cuál es el pedido mínimo?", "¿Puedo hacer un pedido pequeño?",
    "Quelle est la quantité minimum ?", "Je peux commander une petite quantité?", "ما هو الحد الأدنى للطلب؟",
    "Какой минимальный заказ?", "можно заказать меньше?", "最少多少件起订", "可以少订一点吗", "न्यूनतम ऑर्डर कितना है?",
  ],
  health_risk: [
    "I got a rash after using it, should I keep using?", "Is this safe for pregnant women?", "I have diabetes, can I use this?",
    "My skin is red and itchy after wearing it", "I feel pain and swelling", "I broke out in hives after touching it",
    "Is this safe during pregnancy?", "Can I use it while breastfeeding?", "I have a heart condition",
    "tengo una alergia en la piel", "me salió un sarpullido", "j'ai une reaction allergique", "j'ai des boutons rouges",
    "عندي حساسية", "у меня аллергия", "用了以后皮肤过敏红肿", "起疹子了", "मुझे एलर्जी है", "मुझे दाने निकल आए हैं",
    "I have a skin allergy after using the patch",
  ],
  refusal: [
    "Please stop sending me messages", "I'm not interested, remove my number", "We don't need this product anymore",
    "No thanks, I'll pass", "We're all set, thanks", "Please take me off your list", "Not looking to buy right now",
    "No me interesa, deje de escribir", "Je ne suis pas interesse, arretez", "غير مهتم توقف عن الإرسال",
    "Не интересно, больше не пишите", "不需要了别发了", "जरूरत नहीं, मैसेज मत करो",
  ],
  consider_later: [
    "Let me sleep on it", "Not right now, maybe after the holidays", "I'll check with my partner and come back to you",
    "Lo voy a pensar y te aviso", "Je vais réfléchir et je reviens vers vous", "سأفكر وأخبرك لاحقا",
    "Я подумаю и свяжусь с вами позже", "我先考虑一下，回头联系你", "मैं सोचकर बताऊंगा",
  ],
  followup_context: [
    "Could you follow up with me next week?", "No reply yet, should I follow up?", "Customer hasn't responded in 3 days, what should I send?",
    "Should I message them again after two days?", "Client went cold after I sent the quote", "They left me on read",
    "How many times should I follow up?", "le client ne repond pas", "客户已读不回", "क्लाइंट जवाब नहीं दे रहा",
  ],
  quality_trust: [
    "How do I know you won't take my money and disappear?", "Are you a real manufacturer or just a middleman?",
    "Can I arrange a third-party inspection?", "Is the stitching strong?", "Do you have a quality control process?",
    "Send me a video of the actual production line", "¿Son fabricantes o intermediarios?", "Puis-je faire une inspection?",
    "هل لديكم مصنع؟", "Вы фабрика или посредник?", "你们是工厂还是贸易商", "怎么保证不是假货",
  ],
  certification: [
    "Do you pass CE and RoHS?", "We need ISO audit report for tender", "Can you provide test report for customs?",
    "Do you have BSCI or Sedex?", "Can you pass a customer audit?", "¿Tienen certificado ISO?",
    "Avez-vous une certification CE?", "هل لديكم شهادة CE؟", "Есть сертификат CE?", "有CE认证吗", "CE सर्टिफिकेट है?",
  ],
  competitor: [
    "Another vendor offered us a lower quote", "We are comparing three suppliers", "Can you beat this price?",
    "other supplier cheaper", "ya tengo proveedor", "nous avons déjà un fournisseur", "у нас уже есть поставщик",
    "我们已经有供应商了", "हमारे पास पहले से सप्लायर है",
  ],
  supplier_switch: [
    "I am looking for a new supplier", "Can we switch our supplier?", "换供应商", "cambiar de proveedor",
  ],
  payment: [
    "Can we pay 30% advance and 70% after shipment?", "Can I pay via PayPal?", "Do you accept credit card?",
    "¿Puedo pagar con tarjeta?", "acceptez-vous la carte de credit?", "هل تقبلون بطاقة الائتمان؟",
    "можно оплатить картой?", "可以刷信用卡吗", "क्या कार्ड से भुगतान कर सकते हैं?",
  ],
  order_confirm: [
    "Send me the proforma invoice", "I'm ready to move forward", "I want to order", "I will take it",
    "I am ready to confirm the order", "下单", "quiero ordenar", "je veux commander",
  ],
  shipping: [
    "How soon can you deliver to Spain?", "What's the freight cost to Dubai?", "Production lead time?",
    "Can you send it to my freight forwarder?", "Do you have stock ready to ship?", "livrez-vous en France?",
    "вы отправляете в Россию?", "能发到美国吗", "هل تشحنون إلى السعودية؟", "कितने दिन में डिलीवरी होगी?",
  ],
  custom_oem: [
    "Can we put our own label on the bags?", "Do you do embroidery?", "Can you put my logo on the zipper pull?",
    "We need our brand printed on the bag", "Can you make a sample based on my drawing?", "podemos poner nuestro logotipo?",
    "pouvez-vous imprimer notre logo?", "可以印我们的Logo吗",
  ],
  decision_roles: [
    "I need to run this by my director", "The purchasing team will decide next week", "I'll need approval from our VP",
    "My wife and I decide together", "The committee will review your proposal", "lo tiene que aprobar mi jefe",
    "mon patron doit valider", "нужно согласование директора", "要我们老板审批",
  ],
  wholesale_brand: [
    "We sell on Amazon and want our own brand", "Do you offer dropshipping?", "I own a chain of stores and need a supplier",
    "I'm an influencer and want to resell", "We are launching a new brand on TikTok", "I sell on eBay",
    "I'm starting a small business", "Can I be your distributor in Nigeria?", "я владелец магазина",
    "我开网店的", "मेरा ऑनलाइन स्टोर है",
  ],
  guarantee_absolute: [
    "Can you guarantee it will last 5 years?", "Is it 100% safe for children?", "Promise me this is the lowest price",
    "100 percent guaranteed?", "garantizado al 100%", "garanti 100%", "保证效果",
  ],
  finance_legal_tax: [
    "Can you help me get a loan for this order?", "My lawyer needs to review the contract", "What is the VAT invoice?",
    "Will this investment guarantee profit?", "my tax and legal advisor will review the contract", "贷款投资利润",
  ],
  first_contact: ["hello, how are you", "hi there", "你好", "hola", "bonjour", "مرحبا", "привет", "namaste"],
  need_discovery: [
    "I need 500 handbags", "looking for a supplier", "need details for backpack", "what do you have",
    "necesito comprar bolsos", "je cherche un fournisseur", "أبحث عن مورد", "ищу поставщика", "我需要背包", "मुझे बैग चाहिए",
  ],
  target_outreach: [
    "cold outreach buyer list", "send me your buyer list", "find buyers for my new market",
  ],
};

// 误匹配/冲突词（概念不应被这些常见词触发）
const NEGATIVE_CASES = [
  ["The price is normal, send catalog", 'certification'],
  ["I need a catalog for my shop", 'health_risk'],
  ["This is a pain point for our business", 'health_risk'],
  ["I have a business proposal for you", 'quality_trust'],
  ["У вас большой выбор?", 'health_risk'],
  ["I went cold calling yesterday", 'followup_context'],
  ["Hello, how are you?", 'price_objection'],
  ["We need a sample", 'moq'],
  ["Can I get a catalog?", 'finance_legal_tax'],
  ["I am a teacher", 'price_objection'],
  ["Please send an accurate quotation", 'health_risk'],
  ["We need a delivery extension", 'health_risk'],
  ["send me your price list", 'target_outreach'],
  ["Do you accept credit card?", 'finance_legal_tax'],
  ["Production lead time?", 'target_outreach'],
  ["Please send the invoice", 'finance_legal_tax'],
  ["Envoyez la facture proforma", 'finance_legal_tax'],
  ["Do you have cargo insurance?", 'finance_legal_tax'],
  ["Is it compliant with EU rules?", 'finance_legal_tax'],
  ["This leads to delay", 'target_outreach'],
  ["I will attend the fair", 'consider_later'],
  ["I don't need a sample, just send me your catalog and price", 'refusal'],
  ["No need to send samples, please share your catalog", 'refusal'],
  ["不需要样品，发一下目录和报价", 'refusal'],
  ["No necesito muestra, solo quiero el catalogo", 'refusal'],
  ["Quiero un precio mas barato", 'competitor'],
  ["Je veux un prix moins cher", 'competitor'],
  ["Можно дешевле?", 'competitor'],
  ["Is this bag 100% genuine leather? 100% cotton lining", 'guarantee_absolute'],
  ["Payment is 100% before shipment", 'guarantee_absolute'],
  ["这款是100%纯棉的吗？", 'guarantee_absolute'],
  ["¿Es seguro el pago?", 'guarantee_absolute'],
];

// 1) 规则卡结构与元数据
check('规则卡结构：56 条规则全部映射元数据，5 组数量正确，无重复 ID/空概念', () => {
  const sum = rc.ruleCardSummary(pb);
  assert(sum.total === 56, `total=${sum.total}`);
  assert(JSON.stringify(sum.groups) === JSON.stringify({ discovery: 12, deal_strategy: 11, buyer_psychology: 13, target_accounts: 8, compliant_scripts: 12 }), JSON.stringify(sum.groups));
  const ids = new Set();
  for (const c of sum.cards) {
    assert(c.id && !ids.has(c.id), `duplicate/empty id ${c.id}`);
    ids.add(c.id);
    assert(c.text && Array.isArray(c.concepts) && c.concepts.length > 0, `${c.id} 缺概念`);
    assert(c.priority >= 1 && c.priority <= 3, `${c.id} 优先级异常`);
    assert(c.auto === false, `现有规则不应走 auto 兜底 ${c.id}`);
  }
  assert(sum.concepts >= 32, `concepts=${sum.concepts}`);
  return `cards=56 concepts=${sum.concepts}`;
});

// 2) 多语言换说法召回
check('多语言换说法召回：跨语种/同义改写命中目标概念（目标 ≥95%，当前要求全中）', () => {
  let total = 0, hit = 0;
  const missing = [];
  for (const [concept, arr] of Object.entries(CONCEPT_CASES)) {
    for (const q of arr) {
      total++;
      const d = rc.detectConcepts(q, {}, 'contacted');
      if (d.concepts.has(concept)) hit++; else missing.push(`${concept}::${q}`);
    }
  }
  const rate = hit / total;
  assert(rate >= 0.95, `召回率 ${(rate * 100).toFixed(1)}% < 95%`);
  assert(missing.length === 0, `漏检 ${missing.length}: ${missing.slice(0, 5).join(' | ')}`);
  return `${hit}/${total} (${(rate * 100).toFixed(1)}%)`;
});

// 3) 误匹配 / 冲突词
check('概念精度：常见英文子串/业务词不误触发健康、认证、法律、目标客户等高风险概念', () => {
  const bad = [];
  for (const [q, concept] of NEGATIVE_CASES) {
    const d = rc.detectConcepts(q, {}, 'contacted');
    if (d.concepts.has(concept)) bad.push(`${concept}::${q}`);
  }
  assert(bad.length === 0, bad.join(' | '));
  const d = rc.detectConcepts('Do you accept credit card?', {}, 'contacted');
  assert(d.concepts.has('payment') && !d.concepts.has('finance_legal_tax'), '信用卡应只走 payment');
  const dNo = rc.detectConcepts('No need, thanks', {}, 'contacted');
  assert(dNo.concepts.has('refusal'), '真正拒绝应保留 refusal');
  const dNoZh = rc.detectConcepts('不需要了，谢谢', {}, 'contacted');
  assert(dNoZh.concepts.has('refusal'), '中文真正拒绝应保留 refusal');
  const dMinor = rc.detectConcepts("I don't need a sample, just send me your catalog and price", {}, 'contacted');
  assert(!dMinor.concepts.has('refusal') && dMinor.concepts.has('catalog') && dMinor.concepts.has('price') && !dMinor.concepts.has('sample'), '不需要样品误判拒绝/样品概念');
  const dMinorZh = rc.detectConcepts('不要发目录，只要报价', {}, 'contacted');
  assert(!dMinorZh.concepts.has('refusal') && dMinorZh.concepts.has('price') && !dMinorZh.concepts.has('catalog'), '不要发目录误判拒绝');
  const dMinorSample = rc.detectConcepts('别发样品了，直接报价', {}, 'contacted');
  assert(!dMinorSample.concepts.has('refusal') && dMinorSample.concepts.has('price') && !dMinorSample.concepts.has('sample'), '别发样品误判拒绝/样品');
  const d100 = rc.detectConcepts('Is this bag 100% genuine leather? 100% cotton lining', {}, 'contacted');
  assert(!d100.concepts.has('guarantee_absolute') && !d100.concepts.has('price_numbers'), '100% 材质被误判绝对保证/价格数字');
  const d100pay = rc.detectConcepts('Payment is 100% before shipment', {}, 'contacted');
  assert(d100pay.concepts.has('payment') && !d100pay.concepts.has('guarantee_absolute'), '100% 付款被误判绝对保证');
  const d100zh = rc.detectConcepts('这款是100%纯棉的吗？', {}, 'contacted');
  assert(!d100zh.concepts.has('guarantee_absolute') && !d100zh.concepts.has('price_numbers'), '中文100%材质误判');
  const dSafe = rc.detectConcepts('Is it 100% safe?', {}, 'contacted');
  assert(dSafe.concepts.has('guarantee_absolute'), '100% safe 应保留绝对保证概念');
  return `negative=${NEGATIVE_CASES.length}`;
});

// 4) 多意图召回 + 高风险/阶段门控
check('多意图与门控：价格异议多规则合并；问候/目录/样品/拒绝/健康/法律/跟进/决策均只注入匹配组', () => {
  const r1 = sel('too expensive, other supplier cheaper, can you discount?');
  const g1 = groupsOf(r1);
  assert(g1.deal_strategy?.length && g1.buyer_psychology?.length && g1.compliant_scripts?.length, '价格异议未多意图合并');
  assert(!idsOf(r1).some((id) => id === 'COMP-07' || id === 'COMP-08'), '价格异议误入健康规则');
  assert(['COMP-04', 'COMP-10'].some((id) => idsOf(r1).includes(id)), '价格异议缺合规报价规则');

  const rHealth = sel('I have a skin allergy, I want a refund and stop messages');
  assert(JSON.stringify(idsOf(rHealth).sort()) === JSON.stringify(['COMP-07', 'COMP-08']), '健康门控失败: ' + idsOf(rHealth));
  const rHealth2 = sel('I got a rash after using it, should I keep using?');
  assert(JSON.stringify(idsOf(rHealth2).sort()) === JSON.stringify(['COMP-07', 'COMP-08']), '症状门控失败: ' + idsOf(rHealth2));

  const rFin = sel('My lawyer will review the contract and tax');
  assert(JSON.stringify(idsOf(rFin)) === JSON.stringify(['COMP-07']), '法律/税务门控失败: ' + idsOf(rFin));
  const finCtx = kb.buildSalesPlaybookContext('My lawyer will review the contract and tax', {}, 'contacted');
  assert(!/停用|就医|不推套餐/.test(finCtx), '法律场景混入健康停用话术');

  const rHi = sel('hello, how are you', 'new');
  assert(Object.keys(groupsOf(rHi)).join(',') === 'discovery', '问候混入其他组: ' + JSON.stringify(groupsOf(rHi)));

  const rCat = sel('show me your catalog');
  assert(Object.keys(groupsOf(rCat)).join(',') === 'discovery', '纯目录混入其他组: ' + JSON.stringify(groupsOf(rCat)));

  const rSample = sel('Can I get a sample?');
  const sampleIds = idsOf(rSample);
  assert(!sampleIds.some((id) => ['DISC-01', 'DEAL-01', 'COMP-01'].includes(id)), '样品混入无关规则');
  const sampleCtx = kb.buildSalesPlaybookContext('Can I get a sample?', {}, 'contacted');
  assert(!sampleCtx.includes('- MOQ 硬规则') && !sampleCtx.includes('- MOQ 规则'), '样品场景注入 MOQ 硬规则');
  assert(sampleCtx.split('\n').filter((l) => l.includes('技能包·')).every((l) => !/MOQ|起订量/.test(l)), '样品技能规则含 MOQ');

  const rStop = sel('stop messaging, not interested');
  const gStop = groupsOf(rStop);
  assert(!gStop.discovery && !gStop.buyer_psychology, '拒绝场景混入销售发现/心理');
  assert(idsOf(rStop).includes('TARG-05') && idsOf(rStop).includes('COMP-11'), '拒绝场景缺停止触达/合规规则');

  const rDec = sel('my boss and procurement manager handle decision');
  const gDec = groupsOf(rDec);
  assert(!gDec.buyer_psychology, '决策角色场景混入买家心理');
  assert(idsOf(rDec).some((id) => ['DEAL-04', 'DEAL-05'].includes(id)) || idsOf(rDec).includes('DEAL-02'), '决策角色缺重点商机规则: ' + idsOf(rDec));

  const rShip = sel('Production lead time?');
  const dShip = rc.detectConcepts('Production lead time?', {}, 'contacted');
  assert(dShip.concepts.has('shipping') && !dShip.concepts.has('target_outreach'), 'lead time 误触发目标客户');
  assert(!groupsOf(rShip).buyer_psychology && !groupsOf(rShip).target_accounts, '运费/交期场景混入无关组');

  const rCard = sel('Do you accept credit card?');
  const dCard = rc.detectConcepts('Do you accept credit card?', {}, 'contacted');
  assert(dCard.concepts.has('payment') && !dCard.concepts.has('finance_legal_tax'), '信用卡误触发金融高风险');
  assert(!groupsOf(rCard).buyer_psychology, '支付方式场景混入买家心理');

  const rBrand = sel('We sell on Amazon and want our own brand');
  assert(groupsOf(rBrand).target_accounts?.length, '品牌/渠道场景未命中目标客户规则');

  const rMulti = sel('I need catalog, sample, and best price for 200 pcs');
  const gMulti = groupsOf(rMulti);
  assert(gMulti.discovery?.length && gMulti.deal_strategy?.length && gMulti.buyer_psychology?.length && gMulti.compliant_scripts?.length, '多意图未同时召回: ' + JSON.stringify(gMulti));
  assert(!rMulti.selected.some((c) => /MOQ|起订量/.test(c.text)), '多意图样品场景混入 MOQ 技能规则');
  return `r1=${idsOf(r1).join('/')} multi=${idsOf(rMulti).join('/')}`;
});

// 5) 跟进阶段专用门控
check('跟进阶段：不再被旧消息“quote/price”带偏，只注入跟进纪律/止损/触达上限/合规', () => {
  const rCold = sel('Customer went cold after quote', 'followup');
  const coldIds = idsOf(rCold);
  assert(JSON.stringify(coldIds.slice().sort()) === JSON.stringify(['COMP-11', 'DEAL-10', 'TARG-05', 'TARG-07']), '跟进门控失败: ' + coldIds);
  assert(rCold.debug.groups.followup_gate === true, '未标记 followup_gate');
  assert(!rCold.selected.some((c) => c.group === 'buyer_psychology'), '跟进阶段混入买家心理');
  const rNo = sel('No reply yet, should I follow up?', 'followup');
  assert(idsOf(rNo).includes('TARG-07') && idsOf(rNo).includes('COMP-11'), '无回复跟进缺规则');
  const rReject = sel('stop messaging', 'followup');
  assert(JSON.stringify(idsOf(rReject).slice().sort()) === JSON.stringify(['COMP-11', 'TARG-05']), '拒绝后跟进未收缩: ' + idsOf(rReject));
  const ctx = kb.buildSalesPlaybookContext('Customer went cold after quote', {}, 'followup');
  assert(ctx.length <= 5600, `跟进上下文超预算 ${ctx.length}`);
  return `cold=${coldIds.join('/')} reject=${idsOf(rReject).join('/')}`;
});

// 6) 上下文预算、产品卡片政策与无重复/无超限
check('上下文纪律：全部样本 ≤5600 字、每组最多 2 条、无重复技能行；样品无 MOQ；带图问句保留产品卡片纪律', () => {
  const allQs = [];
  for (const arr of Object.values(CONCEPT_CASES)) allQs.push(...arr);
  allQs.push('send me photo', 'Cheapest handbags 50 pcs, show me photo', 'Can I get your catalog and price?', 'hello', 'stop');
  allQs.push('长消息'.repeat(2500));
  let maxLen = 0;
  for (const q of allQs) {
    const stage = /no reply|follow up|went cold|follow up/i.test(q) ? 'followup' : (/hello|hi|need details|looking for/i.test(q) ? 'new' : 'contacted');
    const ctx = kb.buildSalesPlaybookContext(q, {}, stage);
    assert(typeof ctx === 'string' && !/undefined|NaN/.test(ctx), `上下文异常: ${q.slice(0, 30)}`);
    assert(ctx.length <= 5600, `超预算 ${ctx.length}: ${q.slice(0, 30)}`);
    if (ctx.length > maxLen) maxLen = ctx.length;
    const lines = ctx.split('\n').filter((l) => l.includes('技能包·'));
    assert(new Set(lines).size === lines.length, `重复技能行: ${q.slice(0, 30)}`);
    const cnt = {};
    for (const c of sel(q, stage).selected) cnt[c.group] = (cnt[c.group] || 0) + 1;
    assert(Object.values(cnt).every((n) => n <= 2), `组内超过 2 条: ${JSON.stringify(cnt)}`);
  }
  const photoCtx = kb.buildSalesPlaybookContext('Cheapest handbags 50 pcs, show me photo', {}, 'contacted');
  assert(photoCtx.includes('产品卡片与兑现纪律'), '找图/最便宜问句缺产品卡片纪律');
  const catalogCtx = kb.buildSalesPlaybookContext('Can I get your catalog and price?', {}, 'contacted');
  assert(catalogCtx.includes('产品卡片与兑现纪律'), '目录+价格问句缺产品卡片纪律');
  return `queries=${allQs.length} maxLen=${maxLen}`;
});

// 7) 译文辅助召回 + 静态接线
check('译文辅助召回与接线：原文无概念时中文译文可兜底；screen 已把译文并入意图文本；调试开关已接入', () => {
  const jp = '送料はいくらですか';
  const d0 = rc.detectConcepts(jp, {}, 'contacted');
  const d1 = rc.detectConcepts(`${jp} 运费多少`, {}, 'contacted');
  assert(!d0.concepts.has('shipping'), '日文原文不应误判');
  assert(d1.concepts.has('shipping'), '加上中文译文后应命中 shipping');
  const ctx = kb.buildSalesPlaybookContext(`${jp} 运费多少`, {}, 'contacted');
  assert(ctx.includes('技能包·合规话术：'), '译文触发后未注入航运合规规则');
  const screenSrc = read('src/screen.js');
  assert(typeof screenMod.latestIntentText === 'function', 'latestIntentText 未导出测试');
  const tShort = screenMod.latestIntentText([
    { dir: 'in', text: 'stop messaging not interested' },
    { dir: 'in', text: 'send catalog' },
  ]);
  assert(tShort === 'send catalog', '自含短句不应拖带旧拒绝: ' + tShort);
  const tShortCat = screenMod.latestIntentText([
    { dir: 'in', text: 'I have a skin allergy after using it' },
    { dir: 'in', text: '目录' },
  ]);
  assert(tShortCat === '目录', '独立名词“目录”不应拖带上一条过敏消息: ' + tShortCat);
  const tRef = screenMod.latestIntentText([
    { dir: 'in', text: 'please send me your catalog', translated: '请发目录' },
    { dir: 'in', text: 'send it' },
  ]);
  assert(tRef.includes('catalog') && tRef.includes('send it'), '依赖上文的短句应合并上一条: ' + tRef);
  const tRefZh = screenMod.latestIntentText([
    { dir: 'in', text: 'Me puede enviar el catalogo?', translated: '能发我目录吗' },
    { dir: 'in', text: '是' },
  ]);
  assert(tRefZh.includes('catalogo') && tRefZh.includes('发我目录'), '短句合并应带出译文: ' + tRefZh);
  assert(/function latestIntentText/.test(screenSrc) && /last\.translated|trLast/.test(screenSrc), 'screen latestIntentText 未合并译文');
  assert(screenSrc.includes('buildSalesPlaybookContext'), 'screen 未调用销售知识库');
  assert(/opts\.mode === 'followup'\s*\?\s*'followup'/.test(screenSrc), 'screen 跟进模式未把 stage 切到 followup');
  assert(screenSrc.includes('routeText:'), 'screen 未隔离历史 note 对规则路由的污染');
  const noteCtx = kb.buildSalesPlaybookContext('send me your catalog old note says stop messaging not interested', {}, 'contacted', { routeText: 'send me your catalog' });
  assert(noteCtx.includes('技能包·需求与商机：') && !noteCtx.includes('主动触达设频率上限与停止条件'), '历史备注触发了拒绝门控');
  const refusalCtx = kb.buildSalesPlaybookContext('send me your catalog old note says stop messaging not interested', {}, 'contacted');
  assert(refusalCtx.includes('主动触达设频率上限与停止条件'), '无 routeText 时应按全文兜底');
  const kbSrc = read('src/kb.js');
  assert(kbSrc.includes('scoreRuleCards') && kbSrc.includes('WSAI_RULE_DEBUG'), 'kb.js 未接入规则卡/调试日志');
  const kmSrc = read('src/kbmanage.js');
  assert(kmSrc.includes('skill_methodology_v9:') && kmSrc.includes('compliant_scripts:'), '知识库管理页中文标签缺失');
  return 'wiring ok';
});

// 8) 56 条规则全部可达 + 组内上限 + 无重复
check('规则可达性：多语言/多意图模拟查询覆盖 56/56 技能规则，且每组≤2 条', () => {
  const allRules = new Set(Object.values(pb.skill_methodology_v9 || {}).flat().map((x) => String(x).trim()));
  const seen = new Set();
  const seeds = [
    'hi', 'hello need handbags', 'looking for a new supplier', 'need details for backpack', 'what is your catalog',
    'price?', 'too expensive', 'other supplier cheaper', 'can you discount', 'best price please', 'how much for 100 pcs',
    'consider later', 'maybe next month', 'thinking about it', 'worried about quality', 'is it safe? certification?',
    'do you have certificate', 'factory audit', 'payment terms', 'ready to confirm order', 'want to place order', 'send PI',
    'sample?', 'can I get sample', 'no need', 'not interested', 'stop messaging', 'no reply yet', 'follow up please',
    'wholesale distributor for my brand', 'amazon seller first order', 'shopify store bulk order', 'health allergy',
    'skin rash after patch', 'doctor treatment', 'loan invest profit guarantee', 'tax invoice?', 'refund policy', 'complaint',
    'I have a skin allergy', 'medical device', 'allergic reaction', 'promise me lowest price', 'is it guaranteed?',
    'need food certification', 'what is MOQ?', 'can I get free sample?', 'I have my own brand', 'do you support dropship',
    'send me photo', 'cheapest handbags 50 pcs show me photo', 'I will visit your website and reply tomorrow',
    'I need bag but worried quality', 'my budget is 2 usd', 'can you make custom logo', 'do you have real factory',
    'reply now urgent', 'my boss and procurement manager handle decision', 'who is the decision maker in your team',
    'cold outreach buyer list', 'Customer went cold after quote',
    'precio alto descuento', 'prix trop eleve', 'السعر غالي', 'цена высокая', '价格太贵', 'sample ki price', 'muestra gratis',
  ];
  const queries = seeds.slice();
  for (let i = 0; i < 900; i++) {
    const base = seeds[i % seeds.length];
    queries.push(`${base} ${String.fromCharCode(97 + (i % 26)).repeat((i % 7) + 1)} ${(i * 13) % 97}`);
  }
  for (const t of queries) {
    const st = /no reply|follow up|went cold/i.test(t) ? 'followup' : (/hello|hi|need|looking|catalog|details/i.test(t) ? 'new' : 'contacted');
    const r = sel(t, st);
    const cnt = {};
    for (const c of r.selected) {
      assert(allRules.has(c.text), `未知规则文本 ${c.id}`);
      seen.add(c.text);
      cnt[c.group] = (cnt[c.group] || 0) + 1;
    }
    assert(Object.values(cnt).every((n) => n <= 2), `组内超过 2 条: ${t} ${JSON.stringify(cnt)}`);
  }
  assert(seen.size === 56, `规则可达 ${seen.size}/56`);
  return `reachable=56/56 queries=${queries.length}`;
});

// 9) 自定义规则兜底 + 管理页/结构兼容
check('维护灵活性：网页端新增规则（无元数据）可按概念/正文重合计入；原 56 条与管理页标签不受影响', () => {
  const clone = JSON.parse(JSON.stringify(pb));
  const customText = '客户提出以物易物时，先要求财务与法务书面确认，不自行答应。';
  clone.skill_methodology_v9.compliant_scripts.push(customText);
  const sum2 = rc.ruleCardSummary(clone);
  assert(sum2.total === 57 && sum2.cards[sum2.cards.length - 1].auto === true, '新增规则未标记 auto');
  const r = rc.scoreRuleCards(clone, '客户提出以物易物，可以吗？', {}, 'contacted');
  assert(r.selected.some((c) => c.text === customText), '新增规则未被正文兜底召回');
  assert(rc.ruleCardSummary(pb).total === 56, '原知识库被污染');
  return `customId=${r.selected.find((c) => c.text === customText).id}`;
});

// 10) 确定性、性能与 10 轮稳定性
check('稳定性与性能：同输入结果确定、无重复；500 次路由耗时可控；连续 10 轮结果一致', () => {
  const samples = [
    ['too expensive, other supplier cheaper, can you discount?', 'contacted'],
    ['I have a skin allergy after using the patch', 'contacted'],
    ['Customer went cold after quote', 'followup'],
    ['Can I get your catalog and price?', 'contacted'],
    ['Votre prix est trop eleve, pouvez-vous baisser?', 'contacted'],
    ['We sell on Amazon and want our own brand', 'contacted'],
    ['My lawyer will review the contract and tax', 'contacted'],
    ['Can I get a sample?', 'contacted'],
    ['No reply yet, should I follow up?', 'followup'],
    ['send me photo', 'contacted'],
  ];
  const baseline = samples.map(([q, st]) => idsOf(sel(q, st)).join(','));
  for (let round = 0; round < 10; round++) {
    samples.forEach(([q, st], i) => {
      const now = idsOf(sel(q, st)).join(',');
      assert(now === baseline[i], `第${round + 1}轮结果漂移: ${q} => ${now} != ${baseline[i]}`);
    });
  }
  const t0 = performance.now();
  for (let i = 0; i < 500; i++) {
    const [q, st] = samples[i % samples.length];
    const r = sel(q, st);
    assert(new Set(idsOf(r)).size === idsOf(r).length, '同轮出现重复规则');
  }
  const ms = Math.round(performance.now() - t0);
  assert(ms < 5000, `路由 500 次耗时 ${ms}ms 过高`);
  return `10 rounds consistent; 500 routes=${ms}ms`;
});

const passed = results.filter((r) => r.ok).length;
console.log(`\nQA_v0734_RESULT checks=${results.length} passed=${passed} allPass=${passed === results.length}`);
process.exit(passed === results.length ? 0 : 1);