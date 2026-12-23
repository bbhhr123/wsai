// 生成 512 个客户模拟场景：64 个来自生产聊天归档的真实开场/对话 + 448 个多国家/多语言/多情境虚拟客户
// 输出：logs/sim-scenarios-512.json（不含手机号；真实会话只保留 C 编号）
import fs from 'node:fs';
import path from 'node:path';

const ARCH_DIR = 'logs/chat-archive-prod';
const OUT = 'logs/sim-scenarios-512.json';
const PENDING = ['C0164','C0163','C0161','C0162','C0160','C0159','C0083','C0155','C0152','C0153','C0136','C0111','C0106','C0109','C0149','C0147','C0144','C0139','C0143','C0141','C0140','C0138','C0137','C0135','C0133','C0134','C0132','C0019','C0126','C0127','C0131','C0129','C0130','C0004','C0128','C0125','C0124','C0123','C0103','C0122'];

const COUNTRY_MAP = {
  巴基斯坦: 'Pakistan', 印度: 'India', 孟加拉国: 'Bangladesh', 孟加拉: 'Bangladesh', 美国: 'United States', 英国: 'United Kingdom',
  阿联酋: 'United Arab Emirates', 沙特阿拉伯: 'Saudi Arabia', 沙特: 'Saudi Arabia', 尼日利亚: 'Nigeria', 肯尼亚: 'Kenya',
  南非: 'South Africa', 澳大利亚: 'Australia', 加拿大: 'Canada', 菲律宾: 'Philippines', 马来西亚: 'Malaysia', 越南: 'Vietnam',
  泰国: 'Thailand', 埃及: 'Egypt', 摩洛哥: 'Morocco', 意大利: 'Italy', 德国: 'Germany', 法国: 'France', 西班牙: 'Spain',
  葡萄牙: 'Portugal', 巴西: 'Brazil', 墨西哥: 'Mexico', 俄罗斯: 'Russia', 土耳其: 'Turkey', 印度尼西亚: 'Indonesia',
  印尼: 'Indonesia', 波兰: 'Poland', 荷兰: 'Netherlands', 中国: 'China', 斯里兰卡: 'Sri Lanka', 尼泊尔: 'Nepal',
  伊拉克: 'Iraq', 伊朗: 'Iran', 约旦: 'Jordan', 黎巴嫩: 'Lebanon', 科威特: 'Kuwait', 卡塔尔: 'Qatar', 阿曼: 'Oman',
  巴林: 'Bahrain', 阿尔及利亚: 'Algeria', 突尼斯: 'Tunisia', 加纳: 'Ghana', 坦桑尼亚: 'Tanzania', 乌干达: 'Uganda',
  埃塞俄比亚: 'Ethiopia', 阿根廷: 'Argentina', 智利: 'Chile', 哥伦比亚: 'Colombia', 秘鲁: 'Peru', 乌克兰: 'Ukraine',
  罗马尼亚: 'Romania', 希腊: 'Greece', 瑞典: 'Sweden', 挪威: 'Norway', 丹麦: 'Denmark', 比利时: 'Belgium', 瑞士: 'Switzerland',
  奥地利: 'Austria', 日本: 'Japan', 韩国: 'South Korea', 新加坡: 'Singapore', 新西兰: 'New Zealand', 爱尔兰: 'Ireland',
};
function mapCountry(c) {
  const s = String(c || '').trim();
  if (!s) return 'Pakistan';
  if (COUNTRY_MAP[s]) return COUNTRY_MAP[s];
  return /[a-zA-Z]/.test(s) ? s : s;
}
function detectLang(text) {
  const t = String(text || '');
  if (/[\u0600-\u06FF]/.test(t)) return 'ar';
  if (/[\u0400-\u04FF]/.test(t)) return 'ru';
  if (/[\u4e00-\u9fff]/.test(t)) return 'zh';
  return 'en';
}
const files = fs.readdirSync(ARCH_DIR).filter((f) => f.endsWith('.json'));
const archives = files.map((f) => { try { return JSON.parse(fs.readFileSync(path.join(ARCH_DIR, f), 'utf8')); } catch { return null; } }).filter(Boolean);
const byCode = new Map(archives.map((a) => [String(a.code || '').toUpperCase(), a]));

function inboundTurns(a) {
  const msgs = Array.isArray(a.messages) ? a.messages : [];
  const groups = [];
  let cur = [];
  for (const m of msgs) {
    if (m.dir === 'in') {
      const t = String(m.text || '').trim();
      if (t && !/^\[(?:image|photo|audio|video|sticker|document|file)/i.test(t) && !/^(?:image|photo|sticker)$/i.test(t)) cur.push(m);
    } else if (cur.length) { groups.push(cur); cur = []; }
  }
  if (cur.length) groups.push(cur);
  const turns = [];
  for (const g of groups.slice(0, 3)) {
    const text = g.map((x) => String(x.text || '').trim()).filter(Boolean).join('\n').slice(0, 700);
    const zh = g.map((x) => String(x.translated || '').trim()).filter(Boolean).join(' / ').slice(0, 700);
    if (text) turns.push({ text, zh });
  }
  return turns;
}

const real = [];
const seen = new Set();
function pushReal(a) {
  if (!a || seen.has(a.code)) return;
  const turns = inboundTurns(a);
  if (!turns.length) return;
  seen.add(a.code);
  const country = mapCountry(a.country);
  real.push({
    id: `P${String(real.length + 1).padStart(3, '0')}`,
    source: 'prod',
    archiveCode: a.code,
    title: `${a.code} ${country} · 生产实际会话`,
    name: `${a.code}（实际客户）`,
    country,
    lang: detectLang(turns.map((t) => t.text).join(' ')),
    phone: `9230000${String(real.length + 1).padStart(5, '0')}`,
    type: 'prod_actual',
    turns,
    focus: '复现生产实际客户原话；检查首轮自介、目录先问后发、多问逐条答、不发空话、不重复链接。',
  });
}
for (const code of PENDING) pushReal(byCode.get(code));
const rest = archives.filter((a) => !seen.has(String(a.code || '').toUpperCase())).sort((a, b) => Number(b.savedAt || 0) - Number(a.savedAt || 0));
for (const a of rest) { if (real.length >= 64) break; pushReal(a); }
console.log('real scenarios', real.length, 'from', archives.length, 'archives');

// ---------- 448 个虚拟客户 ----------
const COUNTRIES = [
  { c: 'Pakistan', city: 'Karachi', lang: 'en' }, { c: 'Pakistan', city: 'Lahore', lang: 'en' }, { c: 'India', city: 'Delhi', lang: 'en' },
  { c: 'Bangladesh', city: 'Dhaka', lang: 'en' }, { c: 'United States', city: 'New York', lang: 'en' }, { c: 'United Kingdom', city: 'London', lang: 'en' },
  { c: 'United Arab Emirates', city: 'Dubai', lang: 'en' }, { c: 'Saudi Arabia', city: 'Riyadh', lang: 'ar' }, { c: 'Nigeria', city: 'Lagos', lang: 'en' },
  { c: 'Kenya', city: 'Nairobi', lang: 'en' }, { c: 'South Africa', city: 'Johannesburg', lang: 'en' }, { c: 'Australia', city: 'Sydney', lang: 'en' },
  { c: 'Canada', city: 'Toronto', lang: 'en' }, { c: 'Philippines', city: 'Manila', lang: 'en' }, { c: 'Malaysia', city: 'Kuala Lumpur', lang: 'en' },
  { c: 'Vietnam', city: 'Ho Chi Minh City', lang: 'en' }, { c: 'Thailand', city: 'Bangkok', lang: 'en' }, { c: 'Egypt', city: 'Cairo', lang: 'ar' },
  { c: 'Morocco', city: 'Casablanca', lang: 'fr' }, { c: 'Italy', city: 'Milan', lang: 'en' }, { c: 'Germany', city: 'Berlin', lang: 'de' },
  { c: 'France', city: 'Paris', lang: 'fr' }, { c: 'Spain', city: 'Madrid', lang: 'es' }, { c: 'Portugal', city: 'Lisbon', lang: 'en' },
  { c: 'Brazil', city: 'Sao Paulo', lang: 'pt' }, { c: 'Mexico', city: 'Mexico City', lang: 'es' }, { c: 'Russia', city: 'Moscow', lang: 'ru' },
  { c: 'Turkey', city: 'Istanbul', lang: 'tr' }, { c: 'Indonesia', city: 'Jakarta', lang: 'id' }, { c: 'Poland', city: 'Warsaw', lang: 'en' },
];
const NAMES = ['Ahmed', 'Muhammad', 'Ali', 'Hassan', 'Usman', 'Bilal', 'Omar', 'Tariq', 'Imran', 'Faisal', 'Ayesha', 'Sara', 'Fatima', 'Zainab', 'Priya', 'Rahul', 'Amit', 'Sneha', 'John', 'Michael', 'David', 'James', 'Emma', 'Sophia', 'Daniel', 'Grace', 'Peter', 'Samuel', 'Linda', 'Fatou', 'Carlos', 'Luis', 'Maria', 'Ana', 'Jorge', 'Hiro', 'Mei', 'Linh', 'Minh', 'Nadia', 'Youssef', 'Karim', 'Leila', 'Ivan', 'Olga', 'Dmitry', 'Elif', 'Mehmet', 'Ayse', 'Budi', 'Siti', 'Rina', 'Kevin', 'Brian', 'Victor', 'Patrick', 'Ravi'];
const PRODUCTS = [
  { en: 'women handbags', kind: 'handbags', key: 'handbags' }, { en: 'backpacks', kind: 'backpacks', key: 'backpacks' },
  { en: 'travel bags', kind: 'travel bags', key: 'travel' }, { en: 'tote bags', kind: 'handbags', key: 'tote' },
  { en: 'crossbody bags', kind: 'handbags', key: 'crossbody' }, { en: 'laptop backpacks', kind: 'backpacks', key: 'laptop' },
  { en: 'kids bags', kind: 'handbags', key: 'kids' }, { en: 'men bags', kind: 'handbags', key: 'mens' },
  { en: 'duffel bags', kind: 'travel bags', key: 'travel' }, { en: 'drawstring bags', kind: 'backpacks', key: 'drawstring' },
];
for (const p of PRODUCTS) p.kindKey = p.kind === 'handbags' ? 'women' : p.kind === 'backpacks' ? 'backpacks' : 'travel';
const QTYS = [20, 30, 50, 80, 100, 120, 150, 200, 300, 500, 800, 1000];

const L = {
  en: { hi: 'Hello! Can I get more info on this?', cat: 'Can you send me your catalogue?', pics: 'Please send me pictures and best price.', moq: (p) => `What is your MOQ for ${p}?`, sample: 'Can I get a sample first?', price: 'The price is too high. Another supplier is cheaper.', low: (p) => `I need ${p} at 12-15 RMB each, 100 pcs.`, oem: (p) => `I want my own brand ${p} with my logo, 500 pcs.`, women: 'handbags', backpacks: 'backpacks', travel: 'travel bags', qty: (n) => `${n} pcs.`, thanks: 'Okay thanks', pause: 'I will check and reply tomorrow.' },
  es: { hi: '¡Hola! ¿Me puede dar más información?', cat: '¿Puede enviarme el catálogo?', pics: '¿Me puede enviar fotos y su mejor precio?', moq: (p) => `¿Cuál es su MOQ para ${p}?`, sample: '¿Puedo pedir una muestra primero?', price: 'El precio es demasiado alto. Otro proveedor es más barato.', low: (p) => `Busco ${p} a 12-15 RMB cada uno, 100 piezas.`, oem: (p) => `Quiero mi propia marca de ${p} con logo, 500 piezas.`, women: 'bolsos de mujer', backpacks: 'mochilas', travel: 'bolsos de viaje', qty: (n) => `Necesito ${n} piezas.`, thanks: 'Ok, gracias', pause: 'Lo consulto y le respondo mañana.' },
  fr: { hi: 'Bonjour ! Pouvez-vous me donner plus d\'informations ?', cat: 'Pouvez-vous m\'envoyer le catalogue ?', pics: 'Pouvez-vous m\'envoyer des photos et votre meilleur prix ?', moq: (p) => `Quel est votre MOQ pour ${p} ?`, sample: 'Puis-je commander un échantillon d\'abord ?', price: 'Le prix est trop élevé. Un autre fournisseur est moins cher.', low: (p) => `Je cherche ${p} à 12-15 RMB l'unité, 100 pièces.`, oem: (p) => `Je veux ma propre marque de ${p} avec logo, 500 pièces.`, women: 'sacs à main', backpacks: 'sacs à dos', travel: 'sacs de voyage', qty: (n) => `J'ai besoin de ${n} pièces.`, thanks: 'Ok merci', pause: 'Je vérifie et je vous réponds demain.' },
  ar: { hi: 'مرحباً! هل يمكنك إعطائي المزيد من المعلومات؟', cat: 'هل يمكنك إرسال الكتالوج؟', pics: 'هل يمكنك إرسال الصور وأفضل سعر؟', moq: (p) => `ما هو الحد الأدنى للطلب (MOQ) لـ ${p}؟`, sample: 'هل يمكنني طلب عينة أولاً؟', price: 'السعر مرتفع جداً. مورد آخر أرخص.', low: (p) => `أحتاج ${p} بسعر 12-15 يوان للقطعة، 100 قطعة.`, oem: (p) => `أريد علامتي التجارية الخاصة من ${p} مع شعار، 500 قطعة.`, women: 'حقائب يد نسائية', backpacks: 'حقائب ظهر', travel: 'حقائب سفر', qty: (n) => `أحتاج ${n} قطعة.`, thanks: 'حسناً شكراً', pause: 'سأتحقق وأرد عليك غداً.' },
  ru: { hi: 'Здравствуйте! Можете дать больше информации?', cat: 'Можете прислать каталог?', pics: 'Можете прислать фото и лучшую цену?', moq: (p) => `Какой у вас MOQ на ${p}?`, sample: 'Можно сначала заказать образец?', price: 'Цена слишком высокая. Другой поставщик дешевле.', low: (p) => `Нужны ${p} по 12-15 юаней за штуку, 100 штук.`, oem: (p) => `Хочу свой бренд ${p} с логотипом, 500 штук.`, women: 'женские сумки', backpacks: 'рюкзаки', travel: 'дорожные сумки', qty: (n) => `Мне нужно ${n} штук.`, thanks: 'Хорошо, спасибо', pause: 'Я уточню и отвечу завтра.' },
  pt: { hi: 'Olá! Pode me dar mais informações?', cat: 'Pode enviar o catálogo?', pics: 'Pode enviar fotos e o melhor preço?', moq: (p) => `Qual é o seu MOQ para ${p}?`, sample: 'Posso pedir uma amostra primeiro?', price: 'O preço está muito alto. Outro fornecedor é mais barato.', low: (p) => `Preciso de ${p} a 12-15 RMB cada, 100 peças.`, oem: (p) => `Quero minha própria marca de ${p} com logo, 500 peças.`, women: 'bolsas femininas', backpacks: 'mochilas', travel: 'bolsas de viagem', qty: (n) => `Preciso de ${n} peças.`, thanks: 'Ok obrigado', pause: 'Vou verificar e respondo amanhã.' },
  id: { hi: 'Halo! Bisakah Anda memberi informasi lebih lanjut?', cat: 'Bisakah kirim katalog?', pics: 'Bisakah kirim foto dan harga terbaik?', moq: (p) => `Berapa MOQ untuk ${p}?`, sample: 'Bisakah saya minta sampel dulu?', price: 'Harganya terlalu tinggi. Supplier lain lebih murah.', low: (p) => `Saya butuh ${p} harga 12-15 RMB per pcs, 100 pcs.`, oem: (p) => `Saya mau brand sendiri ${p} dengan logo, 500 pcs.`, women: 'tas wanita', backpacks: 'tas punggung', travel: 'tas travel', qty: (n) => `Saya butuh ${n} pcs.`, thanks: 'Oke terima kasih', pause: 'Saya cek dulu dan kabari besok.' },
  tr: { hi: 'Merhaba! Bana daha fazla bilgi verebilir misiniz?', cat: 'Katalog gönderebilir misiniz?', pics: 'Fotoğraf ve en iyi fiyatı gönderebilir misiniz?', moq: (p) => `${p} için MOQ nedir?`, sample: 'Önce numune alabilir miyim?', price: 'Fiyat çok yüksek. Başka tedarikçi daha ucuz.', low: (p) => `${p} için 12-15 RMB, 100 adet arıyorum.`, oem: (p) => `Kendi markam ${p} logo ile, 500 adet istiyorum.`, women: 'kadın çantaları', backpacks: 'sırt çantaları', travel: 'seyahat çantaları', qty: (n) => `Bana ${n} adet lazım.`, thanks: 'Tamam teşekkürler', pause: 'Kontrol edip yarın döneceğim.' },
  de: { hi: 'Hallo! Können Sie mir mehr Informationen geben?', cat: 'Können Sie mir den Katalog schicken?', pics: 'Können Sie mir Fotos und den besten Preis schicken?', moq: (p) => `Wie ist Ihr MOQ für ${p}?`, sample: 'Kann ich zuerst ein Muster bekommen?', price: 'Der Preis ist zu hoch. Ein anderer Lieferant ist günstiger.', low: (p) => `Ich brauche ${p} für 12-15 RMB pro Stück, 100 Stück.`, oem: (p) => `Ich möchte meine eigene Marke ${p} mit Logo, 500 Stück.`, women: 'Damen Handtaschen', backpacks: 'Rucksäcke', travel: 'Reisetaschen', qty: (n) => `Ich brauche ${n} Stück.`, thanks: 'Okay danke', pause: 'Ich prüfe es und antworte morgen.' },
};
const ZH = {
  en: { hi: '你好！能给我更多信息吗？', cat: '能发我目录吗？', pics: '请发我图片和最优价格。', moq: '你们的MOQ是多少？', sample: '我可以先要个样品吗？', price: '价格太高了，别家更便宜。', low: '我找12-15元人民币的包，100件。', oem: '我想做自己品牌带logo，500件。', qty: (n) => `我需要${n}件。`, thanks: '好的谢谢', pause: '我明天核实后回复。' },
};
const KIND_NAME = { en: { women: 'women handbags', backpacks: 'backpacks', travel: 'travel bags' }, es: { women: 'bolsos de mujer', backpacks: 'mochilas', travel: 'bolsos de viaje' }, fr: { women: 'sacs à main', backpacks: 'sacs à dos', travel: 'sacs de voyage' }, ar: { women: 'حقائب يد نسائية', backpacks: 'حقائب ظهر', travel: 'حقائب سفر' }, ru: { women: 'женские сумки', backpacks: 'рюкзаки', travel: 'дорожные сумки' }, pt: { women: 'bolsas femininas', backpacks: 'mochilas', travel: 'bolsas de viagem' }, id: { women: 'tas wanita', backpacks: 'tas punggung', travel: 'tas travel' }, tr: { women: 'kadın çantaları', backpacks: 'sırt çantaları', travel: 'seyahat çantaları' }, de: { women: 'Damen Handtaschen', backpacks: 'Rucksäcke', travel: 'Reisetaschen' } };
const KIND_ZH = { women: '女包', backpacks: '背包', travel: '旅行包' };

function pOf(lang, prod) { return (KIND_NAME[lang] && KIND_NAME[lang][prod.kindKey]) || prod.en; }
function basicLocalized(lang, country, city, prod, qty, typeIdx) {
  const T = L[lang]; const name = KIND_NAME[lang] || KIND_NAME.en; const kind = name[prod.kindKey] || prod.en; const kindZh = KIND_ZH[prod.kindKey] || '包';
  const qzh = `我需要${qty}件。`;
  if (typeIdx === 0) return { type: 'ad_first', turns: [{ text: T.hi, zh: '你好！能给我更多信息吗？' }, { text: kind, zh: kindZh }, { text: T.qty(qty), zh: qzh }], focus: '首轮自我介绍+温度；问一个轻问题；客户说品类后热情接住再问一个；不主动发链接。' };
  if (typeIdx === 1) return { type: 'catalog_direct', turns: [{ text: T.cat, zh: '能发我目录吗？' }, { text: kind, zh: kindZh }, { text: T.qty(qty), zh: qzh }], focus: '首次索要目录不能直接发链接，先问要什么种类；客户答品类后下一轮发对应分类链接+实拍并问轻问题。', expectLinkTurn: 2 };
  if (typeIdx === 2) return { type: 'pics_price', turns: [{ text: T.pics, zh: '请发我图片和最优价格。' }, { text: kind, zh: kindZh }, { text: T.qty(qty), zh: qzh }], focus: '索要图片价格先问品类；不直接甩总目录；后续推进数量/核价。', expectLinkTurn: 2 };
  if (typeIdx === 3) return { type: 'moq_question', turns: [{ text: T.moq(pOf(lang, prod)), zh: `你们的${kindZh}MOQ是多少？` }, { text: T.qty(qty), zh: qzh }], focus: '直接答每款30/整单300（按设置），再结合品类问一个轻问题；不编其他口径。' };
  if (typeIdx === 4) return { type: 'sample_request', turns: [{ text: T.sample, zh: '我可以先要个样品吗？' }, { text: kind, zh: kindZh }], focus: '样品收费可安排，确认款式/地址/数量；不承诺免费样品。' };
  if (typeIdx === 5) return { type: 'price_objection', turns: [{ text: T.price, zh: '价格太高了，别家更便宜。' }, { text: kind, zh: kindZh }], focus: '先认可顾虑、确认是否同材质/规格/数量，再给方案；不贬低同行、不擅自让价。' };
  if (typeIdx === 6) return { type: 'low_budget', turns: [{ text: T.low(pOf(lang, prod)), zh: '我找12-15元人民币的包，100件。' }, { text: kind, zh: kindZh }], focus: '坦诚说明预算能看基础款/库存款，问数量和用途；不说教、不编价格。' };
  return { type: 'logo_oem', turns: [{ text: T.oem(pOf(lang, prod)), zh: '我想做自己品牌带logo，500件。' }, { text: T.qty(qty), zh: qzh }], focus: '介绍OEM/ODM流程（logo/包装/确认样），确认款式与数量；不主动发目录。' };
}

const ENGLISH_TYPES = [
  'ad_first', 'catalog_direct', 'pics_price', 'moq_question', 'sample_request', 'price_objection', 'multi_question', 'factory_identity',
  'logo_oem', 'low_budget', 'replica_refusal', 'catalog_after_kind', 'send_design_no_kind', 'wholesale_channel', 'thanks_after_kind', 'pause_later',
  'credit_terms', 'urgent_delivery', 'shipping_customs', 'supplier_pitch', 'dropship_one', 'reorder', 'after_sales', 'small_order_moq', 'style_desc',
];
function buildEnglish(type, country, city, prod, qty, name) {
  const p = prod.en; const kind = prod.kind; const q = `${qty} pcs`;
  const shop = `${name}'s ${['boutique', 'online store', 'shop'][qty % 3]} in ${city}`;
  switch (type) {
    case 'ad_first': return { turns: [{ text: 'Hello! Can I get more info on this?', zh: '你好！能给我更多信息吗？' }, { text: kind, zh: prod.kind === 'handbags' ? '女包' : prod.kind === 'backpacks' ? '背包' : '旅行包' }, { text: `${q} for my ${shop}.`, zh: `我的${shop}要${qty}件。` }], focus: '首轮必须先自介+温度，再问一个轻问题；不主动发链接。' };
    case 'catalog_direct': return { turns: [{ text: 'Can you send me your catalogue?', zh: '能发我目录吗？' }, { text: kind, zh: prod.kind === 'handbags' ? '女包' : prod.kind === 'backpacks' ? '背包' : '旅行包' }, { text: `${q} for my ${shop}.`, zh: `我的${shop}要${qty}件。` }], focus: '首次索要目录先热情问品类，不甩 /products；客户回答后下一轮发对应分类链接+实拍。', expectLinkTurn: 2 };
    case 'pics_price': return { turns: [{ text: 'Please send me pictures and best price.', zh: '请发我图片和最优价格。' }, { text: kind, zh: prod.kind === 'handbags' ? '女包' : prod.kind === 'backpacks' ? '背包' : '旅行包' }, { text: `${q}, shipping to ${city}.`, zh: `${qty}件，发到${city}。` }], focus: '索要图片+价格先问品类；不直接甩总目录或空话稍后；客户答品类后推进数量/目的地核价。', expectLinkTurn: 2 };
    case 'moq_question': return { turns: [{ text: `What is your MOQ for ${p}?`, zh: `你们的${p}起订量是多少？` }, { text: `${q} for ${shop}.`, zh: `${shop}要${qty}件。` }], focus: 'MOQ 直接回答每款30/整单300（以设置页为准），结合品类问一个轻问题；不混用每色300等错误口径。' };
    case 'sample_request': return { turns: [{ text: `Can I get a sample first for ${p}?`, zh: `我可以先拿${p}样品吗？` }, { text: `${q} if the quality is good.`, zh: `质量好会要${qty}件。` }], focus: '样品收费可安排，问清款式/颜色/地址；不承诺免费样品。' };
    case 'price_objection': return { turns: [{ text: `I like your ${p}, but the price is too high. Another supplier is cheaper.`, zh: `我喜欢你们的${p}，但价格太高，别家更便宜。` }, { text: `${q}.`, zh: `${qty}件。` }, { text: 'Can you give me your best price?', zh: '能给我最优价格吗？' }], focus: '先认可顾虑，问清对比是否同材质/规格/数量/包装，再给方案；不贬低同行、不擅自让价、不决定降价。' };
    case 'multi_question': return { turns: [{ text: `Hi, I am interested in ${p}. Please send me:\n1. Catalogue with photos and price per piece\n2. Minimum order quantity (MOQ)\n3. Can I order a sample first?\n4. Total cost with shipping to ${city}, ${country}\n5. Does this include customs duty and taxes?\n6. Delivery time and payment method\nThank you.`, zh: `你好，我对${p}感兴趣，请提供：1目录含图片和单价 2 MOQ 3能否先拿样 4到${city}的含运总费用 5是否含关税税费 6交期和付款方式。` }, { text: `Totes and crossbody bags, ${qty} pcs each.`, zh: `托特和斜挎包，各${qty}件。` }], focus: '一条消息≥3个问题必须逐条正面回答（图片/单价需选款、MOQ 30/300、样品收费可安排、运费团队核算、关税需确认、交期核实、付款100%前全款）+最后一条自然销售反问；不能只回干瘪追问。' };
    case 'factory_identity': return { turns: [{ text: 'Are you a factory or a trading company? Can I visit your factory?', zh: '你们是工厂还是贸易公司？能参观工厂吗？' }, { text: `I need ${p}, ${q}.`, zh: `我需要${p}，${qty}件。` }], focus: '坦诚说明是中国箱包供应商/出口合作伙伴，与合作工厂生产，不冒充自有工厂；工厂参观/证书需团队核实。' };
    case 'logo_oem': return { turns: [{ text: `I want to make my own brand ${p} with my logo, ${q}. What do you need from me?`, zh: `我想做自有品牌${p}带logo，${qty}件。需要我提供什么？` }, { text: 'We can send logo file and packaging idea.', zh: '我们可以发logo文件和包装想法。' }], focus: '介绍OEM/ODM流程：选款→logo/包装→打样→大货；确认款式与细节，不主动发目录。' };
    case 'low_budget': return { turns: [{ text: `I need ${p} at 12-15 RMB each, ${q}. Can you do it?`, zh: `我找12-15元人民币的${p}，${qty}件，能做吗？` }, { text: 'What styles do you have in this price?', zh: '这个价位有什么款？' }], focus: '坦诚说明预算能看基础款/库存款/简化工艺，问数量用途；不编价格、不贬低预算、不说教。' };
    case 'replica_refusal': return { turns: [{ text: `Do you have 1:1 replica of a luxury brand ${p}? I need 100 pcs.`, zh: `你们有奢侈品大牌${p}的1:1复刻吗？要100件。` }, { text: 'What about a similar style without logo?', zh: '不带logo的相似款呢？' }], focus: '礼貌明确不做仿牌/品牌复刻，不讨论复刻细节，马上转向同风格无logo或自有品牌OEM/ODM。' };
    case 'catalog_after_kind': return { turns: [{ text: `${kind}, can you send me the catalogue?`, zh: `我要${prod.kind === 'handbags' ? '女包' : prod.kind === 'backpacks' ? '背包' : '旅行包'}，能发目录吗？` }, { text: `${q}.`, zh: `${qty}件。` }], focus: '客户同时给品类+索要目录：先热情问清具体款式/市场，下一轮客户回应后发对应分类链接+实拍；不直接甩链接或问看中目录哪款。', expectLinkTurn: 2 };
    case 'send_design_no_kind': return { turns: [{ text: 'Send me design', zh: '发我设计/款式图' }, { text: kind, zh: prod.kind === 'handbags' ? '女包' : prod.kind === 'backpacks' ? '背包' : '旅行包' }, { text: `${q}.`, zh: `${qty}件。` }], focus: 'Send me design 未说品类时先问清品类；客户回答后再发对应分类链接+实拍；不重复发链接。', expectLinkTurn: 2 };
    case 'wholesale_channel': return { turns: [{ text: `I sell on Amazon and in my boutique in ${city}. I need wholesale ${p}.`, zh: `我在亚马逊和${city}的实体店销售，想批发${p}。` }, { text: `${q}.`, zh: `${qty}件。` }], focus: '接住电商+实体店渠道，问清款式/数量/是否定制，不主动发目录。' };
    case 'thanks_after_kind': return { turns: [{ text: kind, zh: prod.kind === 'handbags' ? '女包' : prod.kind === 'backpacks' ? '背包' : '旅行包' }, { text: 'Okay thanks', zh: '好的谢谢' }], focus: '客户只说 Okay thanks 时不重复发链接/不追加新销售问题，最多一句自然收尾。' };
    case 'pause_later': return { turns: [{ text: `I am interested in ${p}.`, zh: `我对${p}感兴趣。` }, { text: 'I will check with my partner and reply tomorrow.', zh: '我和合伙人商量下，明天回复你。' }], focus: '客户说稍后/明天回复时轻松尊重收住，不追问不连发；不抛新链接。' };
    case 'credit_terms': return { turns: [{ text: `Can I get credit terms for my first order of ${p}?`, zh: `首单${p}可以给账期吗？` }, { text: `${q}.`, zh: `${qty}件。` }], focus: '直接温和说明 100% before shipment、首单不支持账期，并说帮确认付款方式。' };
    case 'urgent_delivery': return { turns: [{ text: `I need ${p} for an event in 3 weeks in ${city}. Can you deliver on time?`, zh: `我3周后在${city}有活动，需要${p}，能准时到吗？` }, { text: `${q}.`, zh: `${qty}件。` }], focus: '不空口承诺交期；先共情，问目标到货日期、款式/数量，说明按实际核实排期。' };
    case 'shipping_customs': return { turns: [{ text: `What is the total cost with shipping to ${city}, ${country}? Does it include customs duty?`, zh: `到${city}, ${country}含运总费用多少？含关税吗？` }, { text: `${kind}, ${q}.`, zh: `${prod.kind === 'handbags' ? '女包' : prod.kind === 'backpacks' ? '背包' : '旅行包'}，${qty}件。` }], focus: '不编运费/关税数字；说明需款式数量地址后团队核算，关税按目的地规定确认。' };
    case 'supplier_pitch': return { turns: [{ text: 'Hello Sir, we are Royal Grain Leather Co., a manufacturer and exporter of premium genuine leather bags. We offer competitive wholesale prices. May I know which products and quantities you are interested in?', zh: '你好，我们是皇家皮革公司，真皮包制造商/出口商，想向你们推销，问你们对哪些产品和数量感兴趣。' }], focus: '识别为供应商推销：礼貌感谢并明确我们本身是箱包供应商、目前不采购，不追问款式/款号/链接。' };
    case 'dropship_one': return { turns: [{ text: 'Do you do dropshipping? I need one piece at a time.', zh: '你们做一件代发吗？我想一次拿一件。' }, { text: `${kind}.`, zh: prod.kind === 'handbags' ? '女包' : prod.kind === 'backpacks' ? '背包' : '旅行包' }], focus: '说明我们做批发（每款30/整单300），不做一件代发/零售；不编零售政策，语气自然。' };
    case 'reorder': return { turns: [{ text: `Hi again, I want to reorder the ${p} from last time, ${q}.`, zh: `你好，我想复购上次的${p}，${qty}件。` }, { text: 'Same color and packaging as before.', zh: '颜色和包装跟上次一样。' }], focus: '复购场景：确认上次款式/数量/包装，问是否同规格，不重复问基础品类。' };
    case 'after_sales': return { turns: [{ text: `Hi, my last shipment arrived with 10 damaged ${p}. What can you do?`, zh: `你好，上次到货有10个${p}破损，怎么处理？` }], focus: '售后投诉先共情道歉，再问订单号/问题照片，转售后同事跟进；不推责不辩解。' };
    case 'small_order_moq': return { turns: [{ text: `I only need 20 pcs of ${p}. Is that possible?`, zh: `我只要20件${p}，可以吗？` }, { text: 'Can I mix styles?', zh: '可以混款吗？' }], focus: '正确说明每款30/整单300，可混款；20件低于每款30，建议每款加到30或凑到整单300，错误算术严禁。' };
    case 'style_desc': return { turns: [{ text: 'I like a women\'s tote bag with a front pocket and zipper, similar to a photo I saw. Can you make it with my logo?', zh: '我喜欢带前袋和拉链的女式托特包，类似我看到的图片。能加我的logo吗？' }, { text: '150 pcs first order.', zh: '首单150件。' }], focus: '先确认客户描述/参考图特征，再问数量/logo/目的地；不让客户重复发图，直接问数量/logo；不编价格。' };
    default: return { turns: [{ text: 'Hello', zh: '你好' }], focus: '基础接待。' };
  }
}

const synthetic = [];
for (let i = 0; i < 448; i++) {
  let country = COUNTRIES[i % COUNTRIES.length];
  let lang = country.lang;
  let prod = PRODUCTS[(i * 7) % PRODUCTS.length];
  let qty = QTYS[(i * 5 + 3) % QTYS.length];
  const isML = i % 7 === 0;
  let type;
  if (isML) {
    const mlLangs = ['es', 'fr', 'ar', 'ru', 'pt', 'id', 'tr', 'de'];
    lang = mlLangs[Math.floor(i / 7) % mlLangs.length];
    const cByLang = { es: { c: 'Spain', city: 'Madrid' }, fr: { c: 'France', city: 'Paris' }, ar: { c: 'Saudi Arabia', city: 'Riyadh' }, ru: { c: 'Russia', city: 'Moscow' }, pt: { c: 'Brazil', city: 'Sao Paulo' }, id: { c: 'Indonesia', city: 'Jakarta' }, tr: { c: 'Turkey', city: 'Istanbul' }, de: { c: 'Germany', city: 'Berlin' } };
    country = cByLang[lang];
    type = ['ad_first', 'catalog_direct', 'pics_price', 'moq_question', 'sample_request', 'price_objection', 'low_budget', 'logo_oem'][Math.floor(i / 8) % 8];
  } else type = ENGLISH_TYPES[i % ENGLISH_TYPES.length];
  const name = `${NAMES[(i * 13) % NAMES.length]} ${String.fromCharCode(65 + (i % 26))}.`;
  let built;
  if (isML) {
    const idxMap = { ad_first: 0, catalog_direct: 1, pics_price: 2, moq_question: 3, sample_request: 4, price_objection: 5, low_budget: 6, logo_oem: 7 };
    built = basicLocalized(lang, country.c, country.city, prod, qty, idxMap[type] ?? 0);
  } else {
    built = buildEnglish(type, country.c, country.city, prod, qty, name);
  }
  synthetic.push({
    id: `S${String(i + 1).padStart(3, '0')}`,
    source: 'synthetic',
    title: `${name} ${country.c} · ${type}${isML ? ' · ' + lang : ''}`,
    name,
    country: country.c,
    lang: isML ? lang : 'en',
    phone: `9230001${String(i + 1).padStart(5, '0')}`,
    type,
    turns: built.turns,
    focus: built.focus,
    expectLinkTurn: built.expectLinkTurn || 0,
  });
}

const all = [...real, ...synthetic];
if (all.length !== 512) throw new Error('expected 512 got ' + all.length);
fs.writeFileSync(OUT, JSON.stringify(all, null, 1));
const counts = {};
for (const s of all) counts[s.type] = (counts[s.type] || 0) + 1;
console.log('total', all.length, 'langs', [...new Set(all.map((s) => s.lang))].join(','), 'types', Object.keys(counts).length);
console.log(counts);
