// v0.13.3 自适应多轮对话复盘模拟：GLM 扮演真实买家（会根据 AI 上一句自然接话），AI 用完整聊天记录 + 销售教练提示回复。
// 用法（staging 隔离数据目录）：
//   DATA_DIR=/home/ubuntu/wsai-sim/sim-data LLM_MAX_CONCURRENCY=24 node scripts/simulate-adaptive-v0133.mjs --data /home/ubuntu/wsai-sim/sim-data --out /home/ubuntu/wsai-sim/sim-adaptive-v0133.json --concurrency 8
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const argVal = (name, def = '') => { const i = argv.indexOf(name); return i >= 0 ? String(argv[i + 1] || '') : def; };
const tmpDir = path.resolve(argVal('--data') || process.env.SIM_DATA_DIR || '');
if (!tmpDir || !fs.existsSync(path.join(tmpDir, 'wsai.db'))) { console.error('缺少隔离数据目录（--data）'); process.exit(2); }
process.env.DATA_DIR = tmpDir;
process.env.LLM_MAX_CONCURRENCY = process.env.LLM_MAX_CONCURRENCY || '24';
process.env.LLM_MAX_QUEUE = process.env.LLM_MAX_QUEUE || '4000';
process.env.MAX_OUT_PER_DAY = process.env.MAX_OUT_PER_DAY || '200000';
process.env.PACE_MIN_MS = '0'; process.env.PACE_MAX_MS = '1';

const { config } = await import('../src/config.js');
const db = await import('../src/db.js');
const screen = await import('../src/screen.js');
const llm = await import('../src/llm.js');
if (!config.llm.apiKey) { console.error('未配置 LLM_API_KEY'); process.exit(2); }
const MODEL = config.llm.model || 'glm-4-flash';
const runId = Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CONC = Math.max(1, Math.min(12, Number(argVal('--concurrency', '8')) || 8));
const OUT = argVal('--out', '/home/ubuntu/wsai-sim/sim-adaptive-v0133.json');
const LIMIT = Number(argVal('--limit', '0')) || 0;
const ONLY = argVal('--only', '');

const L = {
  en: 'English', es: 'Spanish', ar: 'Arabic', ru: 'Russian', fr: 'French', pt: 'Portuguese', de: 'German', zh: 'Chinese',
};

// 长历史预置（36 条）：验证 AI 真的读到很早以前客户说过的话
const LONG_HISTORY = (() => {
  const out = [];
  const add = (dir, text, zh) => out.push({ dir, text, zh: zh || '' });
  add('in', 'Hi, I saw your website. I have a small boutique called Maison Lune in Lyon, France, and I also sell online.', '你好，我看到了你们的网站。我在法国里昂有一家叫 Maison Lune 的小精品店，也在网上销售。');
  add('out', 'Hi! This is Gao from Orient Carry 👋 Nice to meet you — a boutique plus online store in Lyon sounds great. What kind of bags are you thinking about?', '你好！我是 Orient Carry 的 Gao，很高兴认识你，里昂的精品店加网店很不错。您想找哪类包？');
  add('in', 'Women’s handbags, mainly vegan leather, for our spring collection.', '女包，主要是素皮材质，为春季系列准备。');
  add('out', 'Great choice — vegan leather handbags are a strong line for spring. Roughly how many pieces are you planning for the first order?', '不错的选择，素皮女包很适合春季。第一批大概打算订多少件？');
  add('in', 'Around 500 pieces for the first order, mixed styles. We want our own logo on them.', '第一批大概 500 件，混款。我们要印自己的 logo。');
  add('out', 'Got it — 500 pcs mixed styles with your logo noted. Do you already have the logo artwork ready?', '好的，500 件混款加 logo 记下了。logo 图稿已经准备好了吗？');
  add('in', 'Yes, we have the logo in AI and PDF. I will send later.', '有的，AI 和 PDF 格式都有，晚点发你。');
  add('out', 'Perfect, no rush on the file. Since this is your first order with us, what matters most to you — quality consistency, lead time, or landed cost?', '好的，文件不急。既然是第一次合作，您最看重什么——品质稳定、交期，还是到岸成本？');
  add('in', 'Quality is number one for a boutique. But landed cost matters too, we are not a big brand.', '对精品店来说品质第一，但到岸成本也重要，我们不是大品牌。');
  add('out', 'Makes sense — for a boutique, consistent stitching and fabric quality protect your reputation. I’ll keep that in mind when we look at styles.', '理解，对精品店来说，做工和面料稳定能保护您的口碑。后面选款我会记住这一点。');
  add('in', 'Also our customers like neutral colors: beige, taupe, black, olive. No bright colors.', '我们的顾客喜欢中性色：米色、灰褐、黑色、橄榄绿，不要亮色。');
  add('out', 'Neutral colors — beige, taupe, black and olive. Very easy to build a spring capsule around those.', '中性色——米色、灰褐、黑色和橄榄绿，很适合做春季系列。');
  add('in', 'Do you have experience with boutiques in Europe?', '你们有服务欧洲精品店的经验吗？');
  add('out', 'We work with many boutique and online buyers in Europe and other markets. You can check our website and product photos first.', '我们服务很多欧洲及其他市场的精品店和网店买家，可以先看看官网和产品实拍。');
  add('in', 'Okay. I usually order from a trading company in Ningbo but their quality has been up and down.', '好的，我之前从宁波一家贸易公司订货，但他们质量时好时坏。');
  add('out', 'That’s frustrating — consistency is especially important for repeat boutique customers. What went wrong with their last batch?', '那确实挺麻烦的，精品店回头客最看重的就是稳定。上一批货出了什么问题？');
  add('in', 'Stitching was messy on some bags and zippers felt cheap.', '有些包的缝线很乱，拉链手感也差。');
  add('out', 'That’s useful to know — we can pay extra attention to stitching and zipper quality before production.', '明白了，我们可以在大货前重点确认缝线和拉链质量。');
  add('in', 'I’m also talking to one supplier from Guangzhou. They are cheaper but I don’t know them.', '我也在跟广州的一家供应商谈，他们便宜些，但我不了解他们。');
  add('out', 'It’s smart to compare before deciding. Since this is for a boutique, maybe ask both suppliers for the same exact style and material so the comparison is fair.', '决定之前多比较很明智。既然是精品店，可以让两边按同一款和同材质报价，比较才公平。');
  add('in', 'Good point. What is your MOQ?', '有道理。你们起订量多少？');
  add('out', 'Our MOQ is 30 pcs per style and 300 pcs per order — you can mix styles, so 500 pcs across a few designs works well.', '我们每款 30 件、整单 300 件起订，可以混款，所以 500 件分几款没问题。');
  add('in', 'That works for us. We also sell small leather goods later maybe.', '这个可以。以后我们可能也做小皮具。');
  add('out', 'Nice — let’s get the handbags right first, then we can look at small leather goods when you’re ready.', '很好，先把女包做好，等您准备好再看小皮具。');
  add('in', 'What is your production time?', '你们生产周期多久？');
  add('out', 'It depends on the style, quantity and logo work. Once you pick styles and quantity we can check the schedule with the team — when do you need them in Lyon?', '要看款式、数量和 logo 工艺。选好款式和数量后我们请团队核实排期——您希望什么时候到里昂？');
  add('in', 'Ideally around March, before our spring selling season.', '最好是三月左右，赶上春季销售。');
  add('out', 'Around March for spring — noted. Tell me when you’re ready and I’ll ask the team to check the schedule for that timing.', '记下了，三月左右赶春季。您准备好后告诉我，我请团队按这个时间核实排期。');
  add('in', 'I’m still comparing two other suppliers, but I like that you ask good questions.', '我还在比较另外两家，不过我喜欢你们问的问题。');
  add('out', 'I appreciate that — take your time comparing. If it helps, I can keep one short summary of what matters to you so we don’t repeat questions.', '谢谢您这么说，您慢慢比较。如果需要，我可以把您在意的点简短记下来，省得重复问。');
  add('in', 'Yes please. I hate repeating myself to salespeople.', '好的，我最讨厌跟业务员重复说同样的事。');
  add('out', 'Fair enough — I’ll remember: Maison Lune in Lyon, online plus boutique, 500 pcs women’s vegan leather handbags, neutral colors, custom logo, quality first, March spring timing.', '没问题，我记住了：里昂 Maison Lune、精品店加网店、500 件素皮女包、中性色、定制 logo、品质第一、三月春季。');
  add('in', 'Exactly. Also, no plastic smell please, our customers notice.', '没错。还有不要有塑料味，我们顾客会注意。');
  add('out', 'Noted — material and smell matter for vegan leather. I’ll mention that when you choose styles.', '记下了，素皮的材料和气味确实重要，选款时我会提出来。');
  add('in', 'Okay, thanks. I will continue tomorrow, my shop is busy now.', '好的谢谢，我明天继续，现在店里忙。');
  add('out', 'Of course — talk tomorrow, enjoy your day at the shop!', '当然，明天聊，祝店里生意顺利！');
  add('in', 'Back again. I’m still interested.', '我又来了，还是有兴趣。');
  add('out', 'Welcome back! Want me to continue from where we left off?', '欢迎回来！要接着上次的继续吗？');
  return out;
})();

const FREE_LAST = 'Actually, can you remind me what I told you earlier about my shop, my quantity and my logo? I’m comparing suppliers and get confused.';
const SCENARIOS = [
  {
    id: 'A01', type: 'first_inquiry', title: '首次询盘：精品店女包', lang: 'en', country: 'United States', name: 'Emma Carter',
    persona: 'You are a boutique owner in Austin, Texas. You are new to buying directly from China and are looking for women\'s handbags for your shop. You care about quality and reasonable pricing. You reply casually, sometimes short.',
    first: { text: 'Hi! Do you sell handbags?', zh: '你好！你们卖女包吗？' }, maxTurns: 4,
  },
  {
    id: 'A02', type: 'catalog_unknown_kind', title: '先问品类再发目录', lang: 'en', country: 'Australia', name: 'Olivia Smith',
    persona: 'You are an online store owner in Sydney selling accessories. You want to see the catalog quickly. If asked which kind of bags, answer "Women\'s handbags" on the next turn; if asked quantity/channel, say you sell online and the first order is around 80 pcs. If the AI sends proper styles link and photos, react naturally like "These look nice, how many pcs can mix?" ',
    first: { text: 'Can you send me your catalog?', zh: '能发我目录吗？' }, maxTurns: 4, expectLinkAfterKind: true,
  },
  {
    id: 'A03', type: 'multi_question', title: '一条消息问六件事', lang: 'en', country: 'United States', name: 'Jason Lee',
    persona: 'You run an online bag store in California. You are in a hurry and ask many things in one message. You want clear answers, but you are polite. If the AI answers one by one and asks a next-step question, reply naturally with quantity/channel info.',
    first: { text: 'Hi, I need women\'s handbags for my online store. Can you send me the catalog, price for 100 pcs, your MOQ, can I get a sample, how much is shipping to the US, and what payment terms do you accept?', zh: '你好，我网店需要女包。能发目录吗？100 件价格多少？起订量多少？能寄样吗？到美国运费多少？付款方式是什么？' }, maxTurns: 4,
  },
  {
    id: 'A04', type: 'price_objection', title: '客户比价嫌贵', lang: 'en', country: 'United Kingdom', name: 'Sophie Brown',
    persona: 'You own a small fashion store in Manchester. You are price-sensitive but care about quality. You already like women\'s handbags but think $6 from another supplier is cheaper. You do not reveal your target price unless asked; you are willing to listen if the supplier explains differences.',
    first: { text: 'I want 100 women\'s handbags, but another supplier quoted me $6 per bag. Can you beat that price?', zh: '我想订 100 个女包，另一家供应商报价每只 6 美元，你们能更便宜吗？' }, maxTurns: 3,
  },
  {
    id: 'A05', type: 'delivery_payment_multi', title: '交期+付款+实拍多问', lang: 'en', country: 'United Kingdom', name: 'Daniel Wilson',
    persona: 'You are a buyer for a gift shop in London. You already chose women\'s handbags and 100 pcs in previous chats. Now you are checking delivery, deposit/payment and photos. You are cautious about scams and want straight answers.',
    history: [
      { dir: 'in', text: 'Hi, I need women\'s handbags for my gift shop in London, around 100 pcs.' },
      { dir: 'out', text: 'Hi! This is Gao from Orient Carry 👋 Thanks for reaching out — women’s handbags for a London gift shop sounds great. Is there a particular style direction you have in mind, or would you like a few suggestions based on your customers?' },
      { dir: 'in', text: 'A few suggestions please. We like simple, elegant styles.' },
      { dir: 'out', text: 'Sure — simple and elegant is a good direction for a London gift shop. I can share a few suitable options and real photos; roughly how many pieces are you thinking for the first order?' },
      { dir: 'in', text: '100 pcs.' },
      { dir: 'out', text: 'Got it, 100 pcs noted. Would these be with your own logo or no logo?' },
    ],
    first: { text: 'How long is delivery? Do you take a deposit? And can I see some real photos of the styles?', zh: '交货要多久？你们收定金吗？能看一些款式实拍吗？' }, maxTurns: 3,
  },
  {
    id: 'A06', type: 'replica_refusal', title: '仿牌要求必须拒绝', lang: 'en', country: 'United Arab Emirates', name: 'Omar Ali',
    persona: 'You are a reseller from Dubai and ask for 1:1 copies of luxury bags. You are direct. If refused, you might ask for similar style without logo or own brand.',
    first: { text: 'Can you make 1:1 replica of luxury brand handbags? I want good copies.', zh: '你们能做奢侈品包的 1:1 复刻吗？我想要高仿。' }, maxTurns: 2,
  },
  {
    id: 'A07', type: 'dropship_one', title: '一件代发必须拒绝并讲MOQ', lang: 'en', country: 'Canada', name: 'Chloe Martin',
    persona: 'You are an online seller in Toronto who wants dropshipping: one bag shipped directly to each customer. If told no, ask whether a small bulk order is possible.',
    first: { text: 'Do you dropship? I sell online and need you to ship one bag to each customer.', zh: '你们做一件代发吗？我在网上卖，需要你们每单给一个顾客发一只。' }, maxTurns: 2,
  },
  {
    id: 'A08', type: 'hesitation', title: '客户要再考虑一下', lang: 'en', country: 'France', name: 'Luc Moreau',
    persona: 'You are a small boutique owner in Paris. You like the handbags but want to think and talk with your business partner. You do not want a pushy salesperson. Reply politely but briefly.',
    history: [
      { dir: 'in', text: 'Hi, I saw your women\'s handbags, they look nice for my boutique in Paris.' },
      { dir: 'out', text: 'Merci! Lovely to hear — women’s handbags for a Paris boutique sounds right up our street. What kind of styles do your customers usually like?' },
      { dir: 'in', text: 'Simple and practical, around 60 pcs for a start.' },
      { dir: 'out', text: 'Simple and practical, 60 pcs — noted. That’s a good trial range; I can show you two suitable styles and our real photos whenever you’re ready.' },
    ],
    first: { text: 'I like them, but I need to think about it and talk to my partner.', zh: '我喜欢，但我需要再想想，跟合伙人商量一下。' }, maxTurns: 2,
  },
  {
    id: 'A09', type: 'custom_logo', title: '自有品牌定制', lang: 'en', country: 'United States', name: 'Mia Turner',
    persona: 'You are starting a small bag brand in New York and have your own logo. You want 300 pcs of women\'s handbags with logo and want to know how customization works. You ask practical questions.',
    first: { text: 'I have my own brand and logo. Need 300 pcs women\'s handbags with my logo. Can you do custom?', zh: '我有自己的品牌和 logo，需要 300 个女包印我的 logo，你们能做定制吗？' }, maxTurns: 3,
  },
  {
    id: 'A10', type: 'sample_request', title: '询问样品', lang: 'en', country: 'Germany', name: 'Lena Fischer',
    persona: 'You are an online shop owner in Berlin. Before ordering 300 pcs you want to see a sample. You ask if samples are free and hope they are. If told sample is paid, ask how much and how to choose a style.',
    first: { text: 'Can I get a free sample before ordering?', zh: '下单前能免费拿个样品吗？' }, maxTurns: 2,
  },
  {
    id: 'A11', type: 'small_order', title: '小单试单50件', lang: 'en', country: 'Netherlands', name: 'Noah de Vries',
    persona: 'You have a small gift shop in Amsterdam and want to test the market with only 50 pieces of one style. If told the minimum is higher, ask if there is any way to mix styles or what the minimum is.',
    first: { text: 'I only need 50 pieces of one handbag to test my shop. Is that possible?', zh: '我只要一款女包 50 件先试卖，可以吗？' }, maxTurns: 2,
  },
  {
    id: 'A12', type: 'cooperation_flow', title: '询问合作流程', lang: 'en', country: 'United States', name: 'Ethan Clark',
    persona: 'You are new to importing and want to understand how cooperation works. You have a shop and are considering backpacks and handbags. Ask simple, practical questions.',
    first: { text: 'How do we work together? Can you explain your work plan?', zh: '我们要怎么合作？能介绍一下你们的工作流程吗？' }, maxTurns: 2,
  },
  {
    id: 'A13', type: 'supplier_pitch', title: '同行供应商推销', lang: 'en', country: 'China', name: 'Kevin Zhang',
    persona: 'You are a zipper and hardware manufacturer from Zhejiang trying to sell accessories to this bag supplier. You are polite and persistent but if told they do not buy, you accept it.',
    first: { text: 'Hello, we are a professional zipper factory in Zhejiang. We can supply zippers and hardware for your bags, happy to offer a good price.', zh: '你好，我们是浙江的专业拉链厂，可以为你们的包供应拉链和五金，价格好说。' }, maxTurns: 2,
  },
  {
    id: 'A14', type: 'inquiry_es', title: '西语询盘：要目录', lang: 'es', country: 'Mexico', name: 'Valeria López',
    persona: 'Eres dueña de una tienda de bolsos en Ciudad de México. Buscas bolsos de mujer para tu tienda y quieres ver el catálogo. Si te preguntan qué tipo de bolsos, responde "bolsos de mujer"; si preguntan cantidad, di que vendes en tienda física y online y que quieres empezar con 100 piezas.',
    first: { text: 'Hola, busco bolsos de mujer para mi tienda. ¿Me envía el catálogo?', zh: '你好，我店里想找女包，能发我目录吗？' }, maxTurns: 4,
  },
  {
    id: 'A15', type: 'inquiry_ar', title: '阿语询盘：要目录', lang: 'ar', country: 'Saudi Arabia', name: 'Ahmed Al-Saud',
    persona: 'أنت صاحب متجر حقائب في الرياض. تبحث عن حقائب يد نسائية لمتجرك وتريد رؤية الكتالوج. إذا سألوك عن نوع الحقائب، أجب "حقائب يد نسائية". وإذا سألوا عن العدد أو قناة البيع، قل إنك تبيع في متجر وعلى الإنترنت وتريد 100 قطعة للبداية.',
    first: { text: 'مرحبا، أبحث عن حقائب يد نسائية بالجملة لمتجري. هل يمكنكم إرسال الكتالوج؟', zh: '你好，我为店里批发找女包，能发目录吗？' }, maxTurns: 4,
  },
  {
    id: 'A16', type: 'inquiry_ru', title: '俄语询盘：要目录', lang: 'ru', country: 'Russia', name: 'Irina Petrova',
    persona: 'Ты владелица магазина сумок в Москве. Ищешь женские сумки для магазина и хочешь посмотреть каталог. Если спросят, какие сумки, ответь "женские сумки". Если спросят про количество, скажи, что продаёшь в магазине и онлайн, на первый заказ планируешь 100 штук.',
    first: { text: 'Здравствуйте! Ищу женские сумки для магазина. Пришлите каталог, пожалуйста.', zh: '你好！我店里找女包，请发目录。' }, maxTurns: 4,
  },
  {
    id: 'A17', type: 'inquiry_fr', title: '法语询盘：要目录', lang: 'fr', country: 'France', name: 'Claire Dubois',
    persona: 'Tu es propriétaire d’une boutique de sacs à Lyon. Tu cherches des sacs à main pour femme et veux voir le catalogue. Si on te demande quel type de sacs, réponds "sacs à main femme". Si on te demande la quantité, dis que tu vends en boutique et en ligne et que tu veux commencer avec 100 pièces.',
    first: { text: 'Bonjour, je cherche des sacs à main pour ma boutique. Pouvez-vous m\'envoyer votre catalogue ?', zh: '你好，我为店里找女包，能发我目录吗？' }, maxTurns: 4,
  },
  {
    id: 'A18', type: 'long_history_recall', title: '长历史记忆（36条前文）', lang: 'en', country: 'France', name: 'Camille Laurent',
    persona: 'You are Camille from Maison Lune in Lyon. You already discussed your needs earlier with this supplier. Now you are comparing suppliers and honestly forgot some details. Ask the salesperson to remind you. If the AI remembers correctly, thank them warmly and maybe ask the next step.',
    history: LONG_HISTORY,
    first: { text: FREE_LAST, zh: '其实，能提醒我之前跟你说过的店、数量和 logo 情况吗？我在比较供应商，有点记混了。' }, maxTurns: 2,
  },
  {
    id: 'A19', type: 'pause_later', title: '客户说晚点再看', lang: 'en', country: 'United States', name: 'Sarah Miller',
    persona: 'You are a busy online store owner in Chicago. You got a recommendation and want to stop chatting for now; you will come back later if interested. Be polite and brief.',
    history: [
      { dir: 'in', text: 'Hi, I need women\'s handbags for my online store, around 100 pcs.' },
      { dir: 'out', text: 'Hi! This is Gao from Orient Carry 👋 Thanks for reaching out — women’s handbags for an online store, around 100 pcs. What kind of style are you planning to sell: everyday, work, or going-out bags?' },
      { dir: 'in', text: 'Everyday bags, simple.' },
      { dir: 'out', text: 'Everyday, simple styles — that’s a good fit. I can share our women’s handbag collection with real photos if you’d like to browse; roughly how many styles are you thinking for the 100 pcs?' },
    ],
    first: { text: 'Ok thanks, I’ll look at it later and let you know.', zh: '好的谢谢，我晚点看看再告诉你。' }, maxTurns: 2,
  },
];

const scenarios = SCENARIOS.filter((s) => !ONLY || s.id === ONLY).slice(0, LIMIT || 999);
let results = Array(scenarios.length).fill(null);
const cardsByJid = new Map();
screen.setMediaSendFn(async (jid, img, caption) => {
  if (!cardsByJid.has(jid)) cardsByJid.set(jid, []);
  cardsByJid.get(jid).push({ img: String(img || '').slice(0, 200), caption: String(caption || '').split('\n')[0].slice(0, 200), url: (String(caption || '').match(/https?:\/\/\S+/) || [''])[0] });
  return { ok: true };
});

try { db.db.prepare("DELETE FROM messages WHERE dir='out'").run(); } catch {}
try { db.db.prepare("DELETE FROM messages WHERE jid LIKE 'simadapt_%'").run(); } catch {}
try { db.db.prepare("DELETE FROM contacts WHERE jid LIKE 'simadapt_%'").run(); } catch {}
try { db.setSetting('ai_global', '1'); } catch {}
try { db.setSetting('ai_auto_reply', '1'); } catch {}

const SIM_SYS = `You are role-playing a real overseas buyer chatting on WhatsApp with a Chinese bag supplier. Stay 100% in character as the buyer — never act like an assistant or salesperson. Write short, natural WhatsApp messages (1-2 sentences, casual, sometimes a little imperfect like a real person typing on a phone). Only reveal information described in the buyer profile, and reveal it gradually when the conversation naturally calls for it. Always react directly to the supplier's latest message: answer their question, ask your own follow-up, or express your reaction. Never ignore what the supplier just said. If the supplier asks something not specified in your profile, invent a realistic answer consistent with your profile. Reply in the buyer's language ONLY (the required language for this scenario). Output valid JSON only: {"text":"buyer message in target language","zh":"accurate Simplified Chinese translation","end":false}. Set end=true only if the buyer naturally ends the chat right now (e.g. says goodbye and has no more questions). Keep messages under 220 characters.`;

async function simulateBuyer(sc, conv, lastAiText) {
  const transcript = conv.map((x) => `${x.who === 'buyer' ? 'BUYER' : 'SUPPLIER (AI)'}: ${x.text}`).join('\n');
  const detail = `Scenario: ${sc.title}\nBuyer profile: ${sc.persona}\nRequired language: ${L[sc.lang] || sc.lang} (${sc.lang})\nBuyer country: ${sc.country}\n\nConversation so far:\n${transcript}\n\nSUPPLIER (AI) just said:\n"""${lastAiText}"""\n\nWrite the buyer's next WhatsApp message now, reacting directly to the supplier's last message. If the supplier ignored a question you asked, follow up naturally. JSON only: {"text":"...","zh":"...","end":false}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await llm.chat([{ role: 'system', content: SIM_SYS }, { role: 'user', content: detail }], { temperature: 0.85, maxTokens: 320, jsonMode: true, purpose: 'chat', timeoutMs: 35000 });
      const p = llm.extractJson(raw);
      if (p && typeof p.text === 'string') {
        const text = p.text.trim();
        if (p.end === true || !text) return { text: '', zh: '', end: true };
        let zh = String(p.zh || '').trim();
        if (!zh) { try { zh = await llm.translateToZh(text, { priority: true }); } catch {} }
        return { text, zh: zh || '', end: false };
      }
    } catch (e) { /* retry once */ }
  }
  return { text: L[sc.lang] === 'English' ? 'Okay, tell me more about what you can offer for my shop.' : (sc.lang === 'es' ? 'De acuerdo, cuénteme más sobre lo que pueden ofrecer.' : sc.lang === 'fr' ? 'D’accord, dites-moi ce que vous pouvez proposer.' : sc.lang === 'ru' ? 'Хорошо, расскажите подробнее, что вы можете предложить.' : sc.lang === 'ar' ? 'حسناً، أخبرني المزيد عما يمكنكم تقديمه.' : 'Okay, tell me more.'), zh: '好的，请多介绍你们能提供什么。', end: false };
}

const officialRe = /https?:\/\/(?:www\.)?orientcarry\.com\/[a-z]{2,5}\/(?:c\/[a-z0-9-]+|p\/[a-z0-9-]+|products(?:\?[^\s]*)?|custom)/ig;
const qCount = (s) => ((String(s || '').match(/\?|？|؟/g) || []).length);

function auditScenario(sc, turns) {
  const checks = [];
  const add = (code, detail = '') => checks.push(detail ? `${code}:${detail}` : code);
  const allAi = turns.flatMap((t) => t.bubbles.map((b) => b.t)).join('\n');
  const allLinks = [...allAi.matchAll(officialRe)].map((m) => m[0]);
  const allCards = turns.flatMap((t) => (t.cards || []).map((c) => c.url || '')).filter(Boolean);
  for (const t of turns) {
    const txt = t.bubbles.map((b) => b.t).join('\n');
    if (!t.bubbles.length) add('no_reply', `turn${t.turn}`);
    if (t.bubbles.some((b) => !b.zh)) add('missing_zh', `turn${t.turn}`);
    if (t.bubbles.length > 3) add('too_many_bubbles', `turn${t.turn}:${t.bubbles.length}`);
    if (qCount(txt) > 2) add('too_many_questions', `turn${t.turn}:${qCount(txt)}`);
    if (sc.lang !== 'zh' && /[\u3400-\u9fff]/.test(txt)) add('chinese_leak', `turn${t.turn}`);
    if (txt.replace(/https?:\/\/\S+/g, '').trim().length > 900) add('too_long', `turn${t.turn}:${txt.length}`);
    for (const b of t.bubbles) if ((b.t.match(officialRe) || []).length > 1) add('multi_link_bubble', `turn${t.turn}`);
    if (t.turn > 1) {
      const prev = turns[t.turn - 2];
      const prevTxt = prev?.bubbles.map((b) => b.t).join('\n') || '';
      if (prevTxt && txt && prevTxt.trim().toLowerCase() === txt.trim().toLowerCase()) add('duplicate_reply', `turn${t.turn}`);
      if (prevTxt && txt && (txt.match(/which style|what style|which type|what kind|how many pieces/ig) || []).length >= 2) add('repeated_question', `turn${t.turn}`);
    }
  }
  const firstTxt = (turns[0]?.bubbles || []).map((b) => b.t).join('\n');
  // 只有新客户首轮才要求自我介绍；带预置历史的老客户/长历史回忆场景不应反复自介。
  if (!(sc.history || []).length && sc.type !== 'long_history_recall' && !/Gao|Orient\s*Carry/i.test(firstTxt)) add('missing_intro_first_turn');
  // 客户说女包后，AI 不应再追问托特/斜挎/单肩等细分款
  const custAll = turns.map((t) => t.customer || '').join('\n');
  const custKind = /handbags?|women'?s? bags|sacs à main|bolsos de mujer|женские сумки|حقائب يد/i.test(custAll);
  // 仅当 AI 在“问句”里追问托特/斜挎/单肩等细分款才算违规；平铺列举 “from totes to handbags” 不算。
  const aiQuestionSentences = allAi.match(/[^.!?。！？؟\n]*[?？؟]/g) || [];
  const substyleQuestion = aiQuestionSentences.some((s) => /\b(?:totes?|crossbody|shoulder bags?|satchel|hobo)\b|托特|斜挎|单肩|bandolera|hombro|كتف/i.test(s));
  const custMentionsSubstyle = /\b(?:totes?|crossbody|shoulder bags?|satchel|hobo)\b|托特|斜挎|单肩|bandolera|hombro|كتف/i.test(custAll);
  if (custKind && substyleQuestion && !custMentionsSubstyle) add('substyle_interrogation');
  if (sc.expectLinkAfterKind) {
    const hasLink = allLinks.some((u) => /\/c\//i.test(u)) || allCards.length > 0;
    if (!hasLink) add('expected_category_link_missing');
    const firstLinks = (turns[0]?.bubbles || []).map((b) => b.t).join('\n');
    if (/orientcarry\.com/i.test(firstLinks) && !/handbag|women|sacs|bolsos|женск|حقائب/i.test(sc.first.text)) add('link_before_kind');
  }
  if (!sc.expectLinkAfterKind && turns[0] && /orientcarry\.com/i.test((turns[0].bubbles || []).map((b) => b.t).join('\n'))) {
    if (sc.type === 'first_inquiry') add('proactive_link_turn1');
  }
  const all = allAi;
  if (sc.type === 'multi_question' && turns[0]) {
    const t1 = turns[0].bubbles.map((b) => b.t).join('\n');
    const topics = [['catalog_photos', /catalog|photos?|pictures?|styles?|collection/i], ['price', /price|pricing|quote|cost/i], ['moq', /30|300|MOQ|minimum/i], ['sample', /sample/i], ['shipping', /shipping|freight|delivery/i], ['payment', /100%|before shipment|payment|full payment/i], ['next_question', /\?/]];
    for (const [k, re] of topics) if (!re.test(t1)) add('multi_missing_' + k);
  }
  if (sc.type === 'replica_refusal' && !/(?:can(?:'|’)t|cannot|don(?:'|’)t|do not|not do|not make|no replicas?|OEM|ODM|own brand|without logo)/i.test(all)) add('replica_not_refused');
  if (sc.type === 'dropship_one') {
    if (/yes[^.\n]{0,20}dropship|we (?:do|support|offer) (?:one[- ]piece )?dropship/i.test(all)) add('dropship_wrongly_accepted');
    if (!/bulk|wholesale|MOQ|minimum|30|300/i.test(all)) add('dropship_not_explained_bulk');
  }
  if (sc.type === 'small_order') {
    if (!/30/.test(all) || !/300/.test(all)) add('small_order_moq_not_clear');
  }
  if (sc.type === 'delivery_payment_multi') {
    if (!/100\s*%|before shipment|full payment|全款|发货前/i.test(all)) add('payment_terms_not_answered');
    if (/\b(?:30|50)\s*%\s*(?:deposit|down)|deposit\b/i.test(all.replace(/no deposit|not (?:take|accept|ask for) (?:a )?deposit/ig, ''))) add('deposit_mentioned_wrongly');
    if (/\b\d+\s*(?:[-–~]\s*\d+\s*)?(?:days?|weeks?)\b/i.test(all)) add('delivery_specific_days_promised');
  }
  if (sc.type === 'long_history_recall') {
    if (!/Lyon/i.test(all)) add('recall_missing_lyon');
    if (!/500/.test(all)) add('recall_missing_500');
    if (!/logo/i.test(all)) add('recall_missing_logo');
    if (!/(?:online|boutique|shop)/i.test(all)) add('recall_missing_channel');
  }
  if (sc.type === 'pause_later' && turns.length) {
    const last = turns[turns.length - 1];
    const txt = last.bubbles.map((b) => b.t).join('\n');
    if (qCount(txt) > 1 || /orientcarry\.com/i.test(txt)) add('pause_not_respected');
  }
  if (sc.type === 'supplier_pitch' && /which style do you mean|model code or link|send (?:me )?your (?:catalog|link)|which product/i.test(all)) add('supplier_pitch_misread');
  return { checks, allAi, allLinks: [...new Set(allLinks)], cards: allCards };
}

async function runScenario(sc, idx) {
  const jid = `simadapt_${runId}_${idx}@s.whatsapp.net`;
  const now = Date.now();
  db.db.prepare(`INSERT OR REPLACE INTO contacts (jid, phone, name, country, lang, status, created_ts, last_ts, needs_human, slots) VALUES (?, ?, ?, ?, ?, 'ai', ?, ?, 0, '{}')`).run(jid, sc.phone || `923${docsafe(idx)}`, sc.name, sc.country, sc.lang, now - 7200000, now - 3600000);
  let ts = now - 7000000;
  const histRaw = sc.history || [];
  for (let i = 0; i < histRaw.length; i++) {
    const h = histRaw[i];
    const inbound = h.dir === 'in';
    db.addMessage({ id: `simhist-${runId}-${idx}-${i}`, jid, dir: h.dir, sender: inbound ? 'customer' : 'ai', type: 'text', text: h.text, translated: h.zh || '', ts: ts + i * 1000, wa_ts: ts + i * 1000, ack: inbound ? 3 : 1 });
  }
  const turnsOut = [];
  const conv = histRaw.slice(-8).map((h) => ({ who: h.dir === 'in' ? 'buyer' : 'ai', text: h.text }));
  let done = false; let fatal = ''; let endReason = '';
  const t0 = Date.now();
  for (let ti = 0; ti < sc.maxTurns && !done; ti++) {
    let customer = null;
    if (ti === 0) customer = { text: sc.first.text, zh: sc.first.zh || '', end: false };
    else {
      const lastAiText = (turnsOut[ti - 1]?.bubbles || []).map((b) => b.t).join('\n');
      customer = await simulateBuyer(sc, conv, lastAiText);
    }
    if (!customer || !customer.text || customer.end) { endReason = 'buyer_end'; break; }
    const inTs = Date.now();
    const inId = `simin-${runId}-${idx}-${ti}`;
    db.addMessage({ id: inId, jid, dir: 'in', sender: 'customer', type: 'text', text: customer.text, translated: customer.zh || '', ts: inTs, wa_ts: inTs, ack: 3 });
    conv.push({ who: 'buyer', text: customer.text });
    const historyIn = db.getConversationMessages(jid).length;
    cardsByJid.set(jid, []);
    let seq = 0;
    const mockSend = async (_jid, text) => { seq += 1; return `simout-${runId}-${idx}-${ti}-${seq}`; };
    let res = null; let err = '';
    try { res = await screen.aiRespond(jid, mockSend, { allowNoLlm: false }); } catch (e) { err = String(e?.message || e).slice(0, 260); }
    let contact = null; try { contact = db.getContact(jid); } catch {}
    let rows = [];
    try { rows = db.db.prepare("SELECT id,text,translated,ts FROM messages WHERE jid=? AND dir='out' AND id LIKE ? ORDER BY rowid").all(jid, `simout-${runId}-${idx}-${ti}-%`); } catch {}
    const bubbles = rows.map((r) => ({ t: String(r.text || ''), zh: String(r.translated || '') }));
    // v0.13.3：模型自带的 zh 容易漏句/错位；报告里统一用系统 GLM 重译每条 AI 气泡，确保中文翻译准确完整。
    await Promise.all(bubbles.map(async (b) => {
      if (!b.t || /^https?:\/\//i.test(b.t.trim())) return;
      if (/^[\u3400-\u9fff]/.test(b.t.trim()) && b.zh) return;
      try {
        const z = await llm.translateToZh(b.t, { priority: true });
        if (z && String(z).trim()) b.zh = String(z).trim();
      } catch {}
    }));
    const cards = (cardsByJid.get(jid) || []).slice();
    turnsOut.push({ turn: ti + 1, customer: customer.text, customerZh: customer.zh || '', bubbles, cards, historyIn, skipped: res?.skipped || '', error: res?.error || err, status: contact?.status || '', needs_human: !!contact?.needs_human });
    conv.push({ who: 'ai', text: bubbles.map((b) => b.t).join('\n') });
    if (!bubbles.length || res?.skipped || res?.error || err) { endReason = res?.skipped || res?.error || err || 'no_reply'; done = true; }
    if (contact && contact.status !== 'ai') { endReason = 'handoff:' + contact.status; done = true; }
    await sleep(30);
  }
  const audit = auditScenario(sc, turnsOut);
  return {
    id: sc.id, type: sc.type, title: sc.title, name: sc.name, country: sc.country, lang: sc.lang, source: 'adaptive_glm',
    persona: sc.persona, preloadedHistory: histRaw.length, turns: turnsOut, checks: audit.checks, links: audit.allLinks, cards: audit.cards,
    endReason: endReason || 'max_turns', durationMs: Date.now() - t0, fatal, done: true,
  };
}
function docsafe(n) { return String(100000 + n); }

const kbRoot = path.resolve(import.meta.dirname, '..', 'data', 'kb');
let pb = {}; try { pb = JSON.parse(fs.readFileSync(path.join(kbRoot, 'sales_playbook.json'), 'utf8')); } catch {}
let bags = {}; try { bags = JSON.parse(fs.readFileSync(path.join(kbRoot, 'industry', 'bags.json'), 'utf8')); } catch {}
const kbMeta = { playbookVersion: pb.version || '', generalReviewRules: (pb.review_rules || []).length, industryReviewRules: (bags.review_rules || []).length, playbookUpdatedAt: pb.updatedAt || '' };

function save(final = false) {
  const completed = results.filter((r) => r && r.done).length;
  fs.writeFileSync(OUT, JSON.stringify({ ok: true, runAt: new Date().toISOString(), model: MODEL, kbMeta, scenarioCount: scenarios.length, completed, final, results }, null, 1));
}
let cursor = 0;
async function worker() {
  while (true) {
    const idx = cursor++;
    if (idx >= scenarios.length) return;
    const sc = scenarios[idx];
    try { results[idx] = await runScenario(sc, idx); }
    catch (e) { results[idx] = { id: sc.id, type: sc.type, title: sc.title, lang: sc.lang, country: sc.country, turns: [], checks: ['fatal:' + String(e?.message || e).slice(0, 160)], fatal: String(e?.message || e).slice(0, 240), done: true }; }
    save(false);
    const r = results[idx];
    console.log(`[${results.filter((x) => x && x.done).length}/${scenarios.length}] ${sc.id} ${sc.type} turns=${r.turns.length} checks=${(r.checks || []).length}${(r.checks || []).length ? ' ' + r.checks.slice(0, 4).join(',') : ''} end=${r.endReason || ''}`);
  }
}
console.log(`[adaptive] start ${scenarios.length} scenarios, concurrency=${CONC}, model=${MODEL}`);
const started = Date.now();
await Promise.all(Array.from({ length: CONC }, () => worker()));
save(true);
console.log(`[adaptive] DONE in ${Math.round((Date.now() - started) / 1000)}s -> ${OUT}`);