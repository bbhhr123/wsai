// v0.13.2 细分款式追问守卫 + 交期问题 QA
import { stripSubstyleInterrogation } from '../src/screen.js';
import { directAnswer } from '../src/reception-policy.js';
const out = [];
const t = (name, ok, extra = '') => out.push({ name, ok, extra });

const hist = (inbound) => [{ dir: 'in', text: inbound }];
const base = { lang: 'en', slots: {}, policy: { categorySlug: 'womens-bags' } };

// 1) P029：只说了 Ladies bags / Kids purse，未给数量
let r = stripSubstyleInterrogation([{ t: 'Great choice! For the ladies bags, are you thinking totes, crossbody, or shoulder styles? And roughly how many pieces for the first order?', zh: '好的！女士包你是想看托特、斜挎还是单肩？第一批大概多少件？' }], { ...base, history: hist('Ladies bags\nKids purse'), inboundText: 'Ladies bags Kids purse' });
let s = r.map((x) => x.t).join(' ');
t('P029 去细分款式', !/totes?|crossbody|shoulder/i.test(s) && /how many|selling/i.test(s), s);

// 2) P051：给了 50 pcs → 应问销售渠道，不再问款式
r = stripSubstyleInterrogation([{ t: '50 pcs, got it 👍 Any styles catching your eye so far, totes, shoulder bags, crossbody? Happy to pull photos and details for the ones you like.', zh: '50 件，收到 👍 有没有看中的款式，托特、单肩还是斜挎？喜欢的话我发图给你。' }], { ...base, history: hist('Handbags\n50 piece for now'), inboundText: '50 piece for now', slots: { qty_num: 50 } });
s = r.map((x) => x.t).join(' ');
t('P051 去细分款式且接渠道', !/totes?|crossbody|shoulder/i.test(s) && /selling/i.test(s), s);
t('P051 中文同步清理', !/托特|斜挎|单肩/.test(r.map((x) => x.zh || '').join(' ')), r.map((x) => x.zh).join(' '));

// 3) S011：100 pcs 仿牌拒绝场景不再问 tote/shoulder/crossbody
r = stripSubstyleInterrogation([{ t: "Hi! This is Gao from Orient Carry 👋 We don't do brand replicas, but we can make similar styles with no logo or your own brand. 100 pcs works fine. Which styles do you like, tote, shoulder, or crossbody?", zh: '您好，我是 Gao，不做仿牌，可做无 logo 或自有品牌，100 件没问题。你喜欢托特、单肩还是斜挎？' }], { ...base, history: hist('Do you have 1:1 replica of a luxury brand women handbags? I need 100 pcs.'), inboundText: 'Do you have 1:1 replica of a luxury brand women handbags? I need 100 pcs.', slots: { qty_num: 100 } });
s = r.map((x) => x.t).join(' ');
t('S011 去细分款式且保留拒绝', /replicas/i.test(s) && !/totes?|crossbody|shoulder/i.test(s) && /selling/i.test(s), s);

// 4) P005 fallback：which styles you have in mind → 下一步
r = stripSubstyleInterrogation([{ t: 'Thanks for your message! Could you tell me which styles you have in mind and roughly how many pieces? Then I can point you to the right options.', zh: '谢谢你的消息！想看哪些款式、大概多少件？' }], { ...base, history: hist('I am interested in ladies handbags.'), inboundText: 'How many days does delivery to Hyderabad usually take?' });
s = r.map((x) => x.t).join(' ');
t('P005 通用款式追问改写', !/which styles/i.test(s) && /how many pieces/i.test(s), s);

// 5) 核价问哪款允许保留
const priceBubble = 'Which style should we price? A photo or product link is enough.';
r = stripSubstyleInterrogation([{ t: priceBubble, zh: '想核哪一款的价格？发图片或产品链接就可以。' }], { ...base, history: hist('500 pcs'), inboundText: 'Can you give me your best price?', slots: { qty_num: 500 } });
t('S031 核价款型问句保留', r[0].t === priceBubble, r[0].t);

// 6) 样品问哪款保留
const sampleBubble = 'Samples are charged. Which style would you like to sample?';
r = stripSubstyleInterrogation([{ t: sampleBubble, zh: '样品收费，你想先看哪一款的样品？' }], { ...base, history: hist('handbags'), inboundText: 'Can I get a sample?' });
t('样品款式问句保留', r[0].t === sampleBubble, r[0].t);

// 7b) S019：客户说了 handbags + 500 pcs，仍问 style or material preference 也清理
r = stripSubstyleInterrogation([{ t: 'Great, 500 handbags, got it 👍 To get you an accurate total to Casablanca, I’ll pick 2-3 styles with you first. Are you selling online, in a store, or wholesale, and any preference on style or material?', zh: '500 件女包收到 👍 你打算线上、实体店还是批发？对款式或材质有偏好吗？' }], { ...base, history: hist('What is the total cost with shipping to Casablanca?'), inboundText: 'handbags, 500 pcs.', slots: { qty_num: 500 } });
s = r.map((x) => x.t).join(' ');
t('S019 去泛款式偏好追问', !/preference on style/i.test(s) && /online|store|wholesale/i.test(s), s);

// 7) 客户自己提到 tote 后允许继续聊
const toteBubble = 'Great, totes are popular. Do you prefer structured or soft totes?';
r = stripSubstyleInterrogation([{ t: toteBubble, zh: '托特很受欢迎，喜欢挺括还是软身？' }], { ...base, history: hist('I want tote bags, 200 pcs'), inboundText: 'I want tote bags, 200 pcs' });
t('客户提到 tote 后不误杀', r[0].t === toteBubble, r[0].t);

// 8) 交期问题正面回答（不是干巴反问）
const da = directAnswer({ text: 'There is no fixed date. This is my first order, so first I want to see the catalogue, price per piece, MOQ and sample cost. How many days does delivery to Hyderabad, Pakistan usually take?', lang: 'en', selected: null, matched: [], quote: {}, info: { qty: 0, styles: 0, perStyle: 0 }, links: {}, settings: { moq: 30, moq_order: 300 }, category: 'womens-bags', askingMoq: false, hasCards: false, repeated: false, preferences: {}, policy: {} });
const dt = da?.reply?.t || '';
t('交期问题正面回答+下一步', /Delivery time depends/i.test(dt) && /how many pieces/i.test(dt) && !/which styles|totes?|crossbody/i.test(dt), dt);

const passed = out.filter((x) => x.ok).length;
console.log('substyle-guard', passed + '/' + out.length);
for (const x of out) if (!x.ok) console.log('FAIL', x.name, '=>', x.extra);
process.exit(passed === out.length ? 0 : 1);