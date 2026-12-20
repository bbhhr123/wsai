// 初筛大脑 + 全自动成交业务员：提示词构建 → 调 LLM → 多条拟人回复 → 槽位/资料自动更新 → 红线过滤 → 发送/跟进
import { config } from './config.js';
import * as db from './db.js';
import { chat, extractJson } from './llm.js';
import { settingSpec } from './models.js';
import { buildKbContext, categoryDigest, loadKb, findMatchingProducts, siteLinks, wantsCatalogOrDesign, buildSalesPlaybookContext } from './kb.js';
import { formatImageRecognitionForPrompt, latestImageRecognition, recognizedProductViews } from './vision.js';

let sendFn = null;
let mediaSendFn = null;
export function setSendFn(fn) { sendFn = fn; }
export function setMediaSendFn(fn) { mediaSendFn = fn; }

// ---------- 多语言兜底话术 ----------
const T = {
  price_safe: {
    en: 'Price depends on the quantity, customization and shipping. So I can get you an accurate quote, could you tell me your estimated quantity and whether you need a custom logo?',
    es: 'El precio depende de la cantidad, la personalización y el envío. Para darle una cotización precisa, ¿podría indicarme su cantidad estimada y si necesita un logo personalizado?',
    fr: "Le prix dépend de la quantité, de la personnalisation et de l'expédition. Pour vous faire un devis précis, pourriez-vous m'indiquer la quantité estimée et si vous avez besoin d'un logo personnalisé ?",
    ar: 'يعتمد السعر على الكمية والتخصيص والشحن. حتى أتمكن من إعطائك عرض سعر دقيق، هل يمكنك إخباري بالكمية المتوقعة وهل تحتاج إلى شعار مخصص؟',
    ru: 'Цена зависит от количества, кастомизации и доставки. Чтобы подготовить точное предложение, подскажите, пожалуйста, примерное количество и нужен ли вам собственный логотип?',
    pt: 'O preço depende da quantidade, personalização e frete. Para enviar uma cotação precisa, poderia me informar a quantidade estimada e se precisa de logotipo personalizado?',
    default: 'Price depends on quantity, customization and shipping. What is your estimated quantity, and do you need a custom logo?',
  },
  handoff: {
    en: "Thank you for the details! I've shared your inquiry with our sales manager, who will contact you here shortly with a quotation.",
    es: '¡Gracias por los detalles! He compartido su consulta con nuestro gerente de ventas, quien le contactará por aquí en breve con una cotización.',
    fr: 'Merci pour ces informations ! J’ai transmis votre demande à notre responsable commercial, qui vous contactera ici très rapidement avec un devis.',
    ar: 'شكراً على التفاصيل! لقد أحلت استفسارك إلى مدير المبيعات وسيتواصل معك هنا قريباً بعرض سعر.',
    ru: 'Спасибо за подробности! Я передал ваш запрос менеджеру по продажам — он скоро напишет вам здесь и подготовит предложение.',
    pt: 'Obrigado pelos detalhes! Encaminhei sua consulta ao nosso gerente de vendas, que falará com você por aqui em breve com uma cotação.',
    default: 'Thank you for the details! I have shared your inquiry with our sales manager, who will contact you here shortly.',
  },
  close_c: {
    en: 'Thanks for your interest! For single pieces or small personal orders we mainly serve through our website; for wholesale or custom orders, feel free to message us anytime.',
    es: '¡Gracias por su interés! Para piezas sueltas o pedidos personales pequeños atendemos principalmente a través de nuestra web; para pedidos al por mayor o personalizados, escríbanos cuando quiera.',
    fr: 'Merci de votre intérêt ! Pour les pièces à l’unité ou les petites commandes personnelles, nous servons principalement via notre site ; pour les commandes en gros ou personnalisées, n’hésitez pas à nous écrire.',
    ar: 'شكراً لاهتمامك! للقطع الفردية أو الطلبات الشخصية الصغيرة نخدم بشكل أساسي عبر موقعنا؛ أما لطلبات الجملة أو التخصيص فتواصل معنا في أي وقت.',
    ru: 'Спасибо за интерес! Поштучные и небольшие личные заказы мы обслуживаем в основном через сайт; по оптовым и индивидуальным заказам пишите нам в любое время.',
    pt: 'Obrigado pelo interesse! Para peças avulsas ou pequenos pedidos pessoais atendemos principalmente pelo site; para pedidos no atacado ou personalizados, fale conosco quando quiser.',
    default: 'Thanks for your interest! For single pieces we mainly serve through our website; for wholesale or custom orders, feel free to message us anytime.',
  },
  ask_more: {
    en: 'To help you better, are you buying for wholesale/resale or for personal use? And roughly what quantity do you have in mind?',
    es: 'Para ayudarle mejor, ¿compra al por mayor para revender o para uso personal? ¿Y qué cantidad aproximada tiene en mente?',
    fr: 'Pour mieux vous aider : achetez-vous en gros pour revendre ou pour un usage personnel ? Et quelle quantité envisagez-vous environ ?',
    ar: 'لمساعدتك بشكل أفضل: هل تشتري بالجملة لإعادة البيع أم للاستخدام الشخصي؟ وما الكمية التقريبية التي تفكر فيها؟',
    ru: 'Чтобы помочь вам точнее: вы покупаете оптом для перепродажи или для личного использования? И какое количество примерно рассматриваете?',
    pt: 'Para ajudá-lo melhor: você compra no atacado para revender ou para uso pessoal? E qual quantidade aproximada tem em mente?',
    default: 'Are you buying for wholesale/resale or for personal use? And roughly what quantity do you need?',
  },
  qualify_first: {
    en: 'Sure — so I can send you the right styles, which type of bags are you looking for, and roughly what quantity do you need?',
    es: 'Claro — para enviarte los estilos adecuados, ¿qué tipo de bolsos buscas y qué cantidad aproximada necesitas?',
    fr: 'Bien sûr — pour vous envoyer les bons modèles, quel type de sacs recherchez-vous et quelle quantité approximative vous faut-il ?',
    ar: 'بالتأكيد — حتى أرسل لك الأنواع المناسبة، ما نوع الحقائب التي تبحث عنها وما الكمية التقريبية التي تحتاجها؟',
    ru: 'Конечно — чтобы подобрать подходящие модели, какие сумки вам нужны и какой примерный объём?',
    pt: 'Claro — para enviar os estilos certos, que tipo de bolsas você procura e qual quantidade aproximada precisa?',
    de: 'Klar — damit ich Ihnen die passenden Modelle schicken kann: Welche Taschenart suchen Sie und wie viele Stück etwa?',
    it: 'Certo — per inviarti i modelli giusti, che tipo di borse cerchi e circa che quantità ti serve?',
    tr: 'Tabii — size uygun modelleri gönderebilmem için ne tür çantalar arıyorsunuz ve yaklaşık kaç adet lazım?',
    id: 'Tentu — supaya saya kirim model yang tepat, Anda cari jenis tas apa dan perkiraan butuh berapa pcs?',
    vi: 'Chắc chắn — để gửi đúng mẫu, bạn đang tìm loại túi nào và cần khoảng bao nhiêu chiếc?',
    th: 'ได้เลย — เพื่อจะได้ส่งรุ่นที่เหมาะกับคุณ คุณกำลังหางานกระเป๋าประเภทไหน และต้องการประมาณกี่ใบ?',
    zh: '好呀 — 为了给你发对款式，你先告诉我需要哪类包、大概要多少个？',
  },
};
const QUOTE_T = {
  quote_need_style: {
    en: "Sure — which style are you interested in? You can send me a picture or a link, or tell me what type of bags you need and I'll recommend a few suitable styles first.",
    es: 'Claro — ¿qué estilo le interesa? Puede enviarme una foto o un enlace, o decirme qué tipo de bolsos necesita y le recomiendo primero algunos modelos adecuados.',
    fr: "Bien sûr — quel style vous intéresse ? Envoyez-moi une photo ou un lien, ou dites-moi quel type de sacs il vous faut et je vous recommande d'abord quelques modèles adaptés.",
    ar: 'بالتأكيد — ما النوع الذي يهمك؟ أرسل لي صورة أو رابطاً، أو أخبرني بنوع الحقائب المطلوبة وسأرشح لك أولاً بضعة موديلات مناسبة.',
    ru: 'Конечно — какой стиль вас интересует? Пришлите фото или ссылку либо скажите, какие сумки нужны, и я сначала подберу несколько подходящих моделей.',
    pt: 'Claro — qual estilo você procura? Pode me enviar uma foto ou link, ou dizer que tipo de bolsas precisa que eu indico primeiro alguns modelos adequados.',
    de: 'Klar — welchen Stil suchen Sie? Schicken Sie mir ein Foto oder einen Link, oder sagen Sie mir, welche Taschenart Sie brauchen, dann empfehle ich Ihnen zuerst ein paar passende Modelle.',
    it: 'Certo — quale stile ti interessa? Mandami una foto o un link, oppure dimmi che tipo di borse cerchi e ti consiglio prima alcuni modelli adatti.',
    tr: 'Tabii — hangi modeli arıyorsunuz? Bana bir fotoğraf veya link gönderin ya da ne tür çanta istediğinizi söyleyin, önce birkaç uygun model önereyim.',
    id: 'Tentu — model mana yang Anda minati? Kirim foto atau link, atau sebutkan jenis tas yang dicari, nanti saya rekomendasikan beberapa model yang sesuai dulu.',
    vi: 'Chắc chắn — bạn đang quan tâm mẫu nào? Gửi ảnh hoặc link, hoặc cho tôi biết loại túi cần tìm, tôi sẽ gợi ý vài mẫu phù hợp trước.',
    th: 'ได้เลย — คุณสนใจรุ่นไหน? ส่งรูปหรือลิงก์มาได้ หรือบอกว่าต้องการกระเป๋าประเภทไหน เดี๋ยวผมแนะนำรุ่นที่เหมาะให้ก่อน',
    zh: '好呀 — 先确认一下你要的款式：可以发款式图片或链接给我，或者告诉我用途和类型，我先推荐几款合适的包给你。',
    default: "Sure — which style are you interested in? You can send me a picture or a link, or tell me what type of bags you need and I'll recommend a few suitable styles first.",
  },
  quote_ask: {
    en: 'Sure — to prepare the quotation, could you tell me the order quantity, your shipping address and postal code? Best to send all three.',
    es: 'Claro — para preparar la cotización, ¿podría indicarme la cantidad del pedido, su dirección de envío y el código postal? Mejor si me envía los tres datos.',
    fr: "Bien sûr — pour préparer le devis, pourriez-vous m'indiquer la quantité commandée, votre adresse de livraison et le code postal ? Le mieux est de m'envoyer les trois.",
    ar: 'بالتأكيد — لإعداد عرض السعر، هل يمكنك إخباري بكمية الطلب وعنوان الشحن والرمز البريدي؟ يُفضل إرسال الثلاثة.',
    ru: 'Конечно — чтобы подготовить предложение, подскажите, пожалуйста, количество в заказе, адрес доставки и почтовый индекс? Лучше пришлите все три пункта.',
    pt: 'Claro — para preparar a cotação, poderia me informar a quantidade do pedido, o endereço de entrega e o CEP/código postal? Melhor enviar os três.',
    de: 'Klar — damit ich das Angebot vorbereiten kann, nennen Sie mir bitte die Bestellmenge, Ihre Lieferadresse und Ihre Postleitzahl? Am besten alle drei.',
    it: "Certo — per preparare il preventivo, potresti indicarmi la quantità dell'ordine, l'indirizzo di spedizione e il codice postale? Meglio inviarmi tutti e tre.",
    tr: 'Tabii — teklifi hazırlayabilmem için sipariş adedini, teslimat adresinizi ve posta kodunuzu paylaşır mısınız? Üçünü de göndermeniz en iyisi.',
    id: 'Tentu — untuk menyiapkan penawaran, bisakah Anda memberi tahu jumlah pesanan, alamat pengiriman, dan kode pos? Sebaiknya kirim ketiganya.',
    vi: 'Chắc chắn — để chuẩn bị báo giá, bạn cho tôi biết số lượng đặt hàng, địa chỉ giao hàng và mã bưu chính nhé? Tốt nhất gửi cả ba.',
    th: 'ได้เลย — เพื่อทำใบเสนอราคา รบกวนแจ้งจำนวนสั่งซื้อ ที่อยู่จัดส่ง และรหัสไปรษณีย์ด้วยครับ ส่งมาทั้งสามอย่างเลยจะดีที่สุด',
    zh: '好的 — 为了给你制作报价单，请把订购数量、邮寄地址和邮编发我一下（最好都提供）。',
    default: 'Sure — to prepare the quotation, could you tell me the order quantity, your shipping address and postal code? Best to send all three.',
  },
  quote_qty_only: {
    en: "I only have the order quantity so far and no real shipping address yet, so I can't estimate the freight. I can give you a rough ex-factory unit price first, but the final price may vary with shipping. Please wait a moment — I'll prepare the quotation for you.",
    es: 'Por ahora solo tengo la cantidad del pedido y aún no tengo una dirección real, así que no puedo estimar el flete. Puedo darle primero un precio unitario aproximado de fábrica, pero el precio final puede variar según el envío. Espere un momento, por favor — le preparo la cotización.',
    fr: "Pour l'instant, je n'ai que la quantité commandée et pas encore d'adresse réelle, donc je ne peux pas estimer le fret. Je peux d'abord vous donner un prix unitaire indicatif départ usine, mais le prix final peut varier selon le transport. Patientez un instant — je vous prépare le devis.",
    ar: 'لدي حتى الآن كمية الطلب فقط ولا يوجد عنوان حقيقي بعد، لذلك لا يمكنني تقدير تكلفة الشحن. يمكنني أولاً إعطاؤك سعر وحدة تقريبي من المصنع، لكن السعر النهائي قد يتغير حسب الشحن. من فضلك انتظر قليلاً — سأعد لك عرض السعر.',
    ru: 'Пока у меня есть только количество заказа и нет реального адреса, поэтому я не могу рассчитать доставку. Могу сначала дать примерную цену за единицу с завода, но итоговая цена может измениться в зависимости от доставки. Подождите немного — я подготовлю для вас предложение.',
    pt: 'Por enquanto só tenho a quantidade do pedido e ainda não tenho um endereço real, então não consigo estimar o frete. Posso dar primeiro um preço unitário aproximado de fábrica, mas o preço final pode variar conforme o transporte. Aguarde um momento — vou preparar a cotação para você.',
    de: 'Bisher habe ich nur die Bestellmenge und noch keine echte Adresse, daher kann ich die Fracht nicht schätzen. Ich kann Ihnen zunächst einen ungefähren Ab-Werk-Stückpreis nennen, der Endpreis kann je nach Versand variieren. Bitte warten Sie kurz — ich bereite Ihnen das Angebot vor.',
    it: "Per ora ho solo la quantità dell'ordine e non ancora un indirizzo reale, quindi non posso stimare il trasporto. Posso darti prima un prezzo unitario indicativo franco fabbrica, ma il prezzo finale può variare in base alla spedizione. Attendi un momento — ti preparo il preventivo.",
    tr: 'Şu an sadece sipariş adedi var, henüz gerçek bir adres yok; bu yüzden nakliye masrafını tahmin edemiyorum. Önce yaklaşık fabrika çıkışı birim fiyatı verebilirim, ancak nihai fiyat nakliyeye göre değişebilir. Lütfen biraz bekleyin — sizin için teklifi hazırlayacağım.',
    id: 'Saat ini saya baru punya jumlah pesanan dan belum ada alamat asli, jadi saya belum bisa memperkirakan ongkos kirim. Saya bisa beri perkiraan harga satuan ex-pabrik dulu, tetapi harga akhir bisa berubah sesuai pengiriman. Mohon tunggu sebentar — saya siapkan penawarannya.',
    vi: 'Hiện tôi mới có số lượng đặt hàng và chưa có địa chỉ thật, nên chưa thể ước tính phí vận chuyển. Tôi có thể báo trước giá xuất xưởng tham khảo, nhưng giá cuối có thể thay đổi theo vận chuyển. Bạn chờ một chút — tôi sẽ chuẩn bị báo giá cho bạn.',
    th: 'ตอนนี้ผมมีแค่จำนวนสั่งซื้อและยังไม่มีที่อยู่จริง จึงยังประเมินค่าขนส่งไม่ได้ครับ ผมขอบอกราคาโรงงานต่อหน่วยคร่าว ๆ ก่อนได้ แต่ราคาสุดท้ายอาจเปลี่ยนตามการขนส่ง รอสักครู่นะครับ เดี๋ยวผมทำใบเสนอราคาให้',
    zh: '目前只有订购数量，还没有真实地址，无法估算运费；我可以先给你一个大概的出厂参考单价（不含运费，最终价格会随数量、材质和运输浮动）。请稍等一下，我给你制作报价单。',
    default: "I only have the order quantity so far and no real shipping address yet, so I can't estimate the freight. I can give you a rough ex-factory unit price first, but the final price may vary with shipping. Please wait a moment — I'll prepare the quotation for you.",
  },
  quote_need_zip: {
    en: 'Got the quantity and address — could you also send me the postal code? Then I can estimate the shipping and prepare the quotation for you.',
    es: 'Ya tengo la cantidad y la dirección — ¿me envía también el código postal? Así puedo estimar el envío y prepararle la cotización.',
    fr: "J'ai bien reçu la quantité et l'adresse — pourriez-vous aussi m'envoyer le code postal ? Je pourrai alors estimer le transport et préparer le devis.",
    ar: 'وصلتني الكمية والعنوان — هل يمكنك إرسال الرمز البريدي أيضاً؟ حتى أتمكن من تقدير الشحن وإعداد عرض السعر.',
    ru: 'Количество и адрес получил — пришлите, пожалуйста, ещё почтовый индекс, чтобы я мог рассчитать доставку и подготовить предложение.',
    pt: 'Recebi a quantidade e o endereço — poderia enviar também o CEP/código postal? Assim consigo estimar o frete e preparar a cotação.',
    de: 'Menge und Adresse sind da — schicken Sie mir bitte noch die Postleitzahl, dann kann ich den Versand schätzen und das Angebot vorbereiten.',
    it: 'Ho ricevuto quantità e indirizzo — potresti inviarmi anche il codice postale? Così posso stimare la spedizione e preparare il preventivo.',
    tr: 'Adet ve adres tamam — posta kodunu da gönderir misiniz? Böylece nakliyeyi tahmin edip teklifi hazırlayabilirim.',
    id: 'Jumlah dan alamat sudah saya terima — bisakah Anda kirimkan kode pos juga? Nanti saya bisa memperkirakan ongkos kirim dan menyiapkan penawaran.',
    vi: 'Đã nhận số lượng và địa chỉ — bạn gửi thêm mã bưu chính giúp tôi nhé? Có mã bưu chính tôi mới ước tính được phí vận chuyển và làm báo giá.',
    th: 'ได้จำนวนกับที่อยู่แล้วครับ — รบกวนส่งรหัสไปรษณีย์มาเพิ่มด้วย จะได้ประเมินค่าขนส่งและทำใบเสนอราคาให้ครับ',
    zh: '数量和地址收到了 — 再发我一下邮编好吗？有了邮编才能估算运费并给你制作报价单。',
    default: 'Got the quantity and address — could you also send me the postal code? Then I can estimate the shipping and prepare the quotation for you.',
  },
  quote_ready: {
    en: "Okay, please wait a moment — I'll prepare the quotation for you.",
    es: 'De acuerdo, espere un momento — le preparo la cotización.',
    fr: "D'accord, patientez un instant — je vous prépare le devis.",
    ar: 'حسناً، انتظر قليلاً من فضلك — سأعد لك عرض السعر.',
    ru: 'Хорошо, подождите немного — я подготовлю для вас предложение.',
    pt: 'Certo, aguarde um momento — vou preparar a cotação para você.',
    de: 'Alles klar, warten Sie bitte kurz — ich bereite Ihnen das Angebot vor.',
    it: 'Va bene, attendi un momento — ti preparo il preventivo.',
    tr: 'Tamam, lütfen biraz bekleyin — sizin için teklifi hazırlıyorum.',
    id: 'Baik, mohon tunggu sebentar — saya siapkan penawarannya untuk Anda.',
    vi: 'Được, bạn chờ một chút — tôi chuẩn bị báo giá cho bạn.',
    th: 'ได้ครับ รอสักครู่นะครับ เดี๋ยวผมทำใบเสนอราคาให้',
    zh: '好的稍等，我给你制作报价单。',
    default: "Okay, please wait a moment — I'll prepare the quotation for you.",
  },
};
Object.assign(T, QUOTE_T);
function pickT(key, lang) {
  const l = String(lang || 'en').toLowerCase();
  return T[key][l] || T[key][l.slice(0, 2)] || T[key].default;
}

// ---------- 槽位与打分 ----------
export function normRole(role) {
  const r = String(role || '').toLowerCase().trim();
  if (!r || r === 'unknown') return 'unknown';
  if (/wholesal|批发|import|进口|distribut|分销|brand|品牌|dealer|dealer|trader|trading/.test(r)) return 'wholesale';
  if (/retail|store|shop|boutique|零售|店/.test(r) && !/online|网店/.test(r)) return 'retailer';
  if (/online|网店|e-?commerce|amazon|shopify/.test(r)) return 'retailer';
  if (/drop|代发/.test(r)) return 'dropship';
  if (/personal|individual|self|own use|myself|自己|个人|自用/.test(r)) return 'personal';
  return 'unknown';
}
function normTimeline(t) {
  const s = String(t || '').toLowerCase().trim();
  if (/lt1m|lt_1m|now|immediate|asap|urgent|week|month|30|1月|尽快|马上|一周/.test(s)) {
    if (/gt3m|3m\+|6 month|next year|半年|明年/.test(s)) return 'gt3m';
    if (/1_3m|1-3|two month|2 month|three month|3 month|2-3|三个月|两三个月/.test(s)) return '1_3m';
    return 'lt1m';
  }
  if (/1_3m|1-3|2 month|3 month|quarter|三个月|季度/.test(s)) return '1_3m';
  if (/gt3m|3m|6 month|half year|半年|明年/.test(s)) return 'gt3m';
  return 'unknown';
}

export function normalizeSlots(raw, prev = {}) {
  const s = { ...prev, ...(raw || {}) };
  const out = {
    market: String(s.market || '').trim(),
    role: normRole(s.role),
    product: String(s.product || '').trim(),
    qty_num: Math.max(0, Math.round(Number(s.qty_num) || 0)),
    custom: s.custom === true ? true : s.custom === false ? false : null,
    timeline: normTimeline(s.timeline),
    business: s.business === true ? true : s.business === false ? false : null,
    address: String((raw && raw.address) || prev.address || '').trim().slice(0, 200),
    zip: String((raw && raw.zip) || prev.zip || '').trim().slice(0, 20),
    notes: String(s.notes || '').slice(0, 300),
  };
  return out;
}

/** 规则打分（确定性），返回 { score, grade, reasons, allCore } */
export function scoreLead(slots, settings = db.allSettings()) {
  const moq = Math.max(1, Math.round(Number(settings.moq_style ?? settings.moq) || 30));
  const aMin = Number(settings.a_min_score) || 5.5;
  const s = normalizeSlots(slots);
  let score = 0;
  const reasons = [];

  if (s.role === 'wholesale') { score += 3; reasons.push('批发/品牌/进口类客户 +3'); }
  else if (s.role === 'retailer') { score += 2; reasons.push('零售店 +2'); }
  else if (s.role === 'dropship') { score += 1; reasons.push('一件代发 +1'); }
  else if (s.role === 'personal') { score -= 3; reasons.push('个人自用 -3'); }

  if (s.qty_num >= moq) { score += 3; reasons.push(`数量 ${s.qty_num} ≥ MOQ ${moq} +3`); }
  else if (s.qty_num >= moq * 0.5 && s.qty_num > 0) { score += 1.5; reasons.push(`数量 ${s.qty_num} ≥ MOQ 一半 +1.5`); }
  else if (s.qty_num > 0 && s.qty_num < 10) { score -= 2; reasons.push(`数量仅 ${s.qty_num} -2`); }

  if (s.custom === true) { score += 1.5; reasons.push('需要定制 +1.5'); }
  if (s.timeline === 'lt1m') { score += 1.5; reasons.push('1 个月内要货 +1.5'); }
  else if (s.timeline === '1_3m') { score += 1; reasons.push('1–3 个月要货 +1'); }
  if (s.business === true) { score += 1; reasons.push('有店/网站/公司 +1'); }

  let grade = '';
  if (s.role === 'personal') grade = 'C';
  else if (
    s.role === 'wholesale' &&
    score >= aMin &&
    (s.qty_num >= moq * 0.5 || (s.custom === true && (s.timeline === 'lt1m' || s.timeline === '1_3m')))
  ) grade = 'A';
  else if (score >= 2.5) grade = 'B';
  else if (s.role !== 'unknown') grade = 'C';

  const allCore =
    s.role !== 'unknown' && s.qty_num > 0 && !!s.market && s.custom !== null && s.timeline !== 'unknown';

  return { score: Math.round(score * 10) / 10, grade, reasons, allCore, slots: s };
}

// ---------- 红线过滤 ----------
const LOCATION_WORDS = /hebei|baigou|gaobeidian|baoding|xingtai|河北|白沟|保定|邢台/gi;
const PRICE_RE = /(?:\$|usd|us\$|€|£|¥|rmb|cny)\s?\d|\d+(?:[.,]\d+)?\s*(?:usd|dollars?|bucks|元|块|美元|美金|欧元|英镑|rmb|cny|eur|euros?)/i;
const DEPOSIT_RE = /\bdeposit\b|定金|advance payment|提前付款|首付/i;

export function sanitizeReply(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/^\s*(?:[-*•·]|\d+[.)、])\s+/gm, '')
    .replace(/^\s*(?:AI|Assistant|Bot|Sales Assistant)\s*[:：]\s*/i, '')
    .replace(/^["“”'']+|["“”'']+$/g, '')
    .replace(LOCATION_WORDS, 'China')
    .replace(/(?:China\s*,\s*){2,}China/gi, 'China')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
export function redlineCheck(text) {
  if (PRICE_RE.test(text)) return { ok: false, reason: 'price' };
  if (DEPOSIT_RE.test(text)) return { ok: false, reason: 'deposit' };
  return { ok: true, reason: '' };
}

// ---------- 提示词 ----------
export const STAGE_LABELS = { new: '新询盘', contacted: '已联系', quoted: '已报价', sampling: '样品中', won: '已成交', lost: '已流失' };
const VALID_STAGES = Object.keys(STAGE_LABELS);

function companyFacts(settings) {
  let company = {};
  try { company = JSON.parse(settings.company || '{}'); } catch {}
  return company;
}

/** 起订量两个口径（每款 / 每单），统一给打分与提示词使用 */
function moqFacts(settings, company = null) {
  const co = company || companyFacts(settings);
  const style = Math.max(1, Math.round(Number(settings.moq_style ?? settings.moq) || 30));
  const order = Math.max(1, Math.round(Number(settings.moq_order) || 300));
  const note = String(co.moqNote || '').trim().slice(0, 200);
  return { style, order, note };
}
function moqPromptLine(settings, company = null) {
  const m = moqFacts(settings, company);
  return `每款最低起订量 ${m.style} 件/款（pcs per style）；每单最低起订量 ${m.order} 件/单（pcs per order）。客户问 MOQ 时必须把两个口径都自然说清，不混用、不只答一个；若知识库 FAQ 或补充资料里的起订量数字与此冲突，一律以本设置为准。${m.note ? `补充说明：${m.note}` : ''}`;
}

// —— 微信号：客户索要微信时自动发给客户（可在设置页配置） ——
const WECHAT_ASK_RE = /\bwechat\b|\bweixin\b|\bwe\s*chat\b|\bw[e\-]?chat\b|\bwx\b|\bvx\b|微信|威信|维信|ويتشات|вичат|wechat\s*id/i;
function wechatIdOf(settings) {
  return String(settings?.wechat_id || '').trim().slice(0, 64);
}
function askedForWechat(text) {
  return WECHAT_ASK_RE.test(String(text || ''));
}
function wechatRule(settings) {
  const wx = wechatIdOf(settings);
  if (!wx) return '（未设置微信号：客户索要微信时礼貌请客户继续在 WhatsApp 沟通，绝不编造微信号）';
  return `我们的微信号是 "${wx}"。只要客户问微信 / WeChat / Weixin / WeChat ID / 要求加微信，就直接把微信号 "${wx}" 发给客户（可顺势说加微信方便发目录和细节）；客户没主动要时不要提微信号。`;
}
function wechatMsgText(lang, wx) {
  const id = String(wx || '');
  const map = {
    en: `Sure, add me on WeChat: ${id}`, es: `Claro, agrégame en WeChat: ${id}`, fr: `Bien sûr, ajoutez-moi sur WeChat : ${id}`,
    ar: `بالتأكيد، أضفني على WeChat: ${id}`, ru: `Конечно, добавьте меня в WeChat: ${id}`, pt: `Claro, me adicione no WeChat: ${id}`,
    de: `Klar, add me on WeChat: ${id}`, it: `Certo, aggiungimi su WeChat: ${id}`, tr: `Tabii, WeChat'ta ekleyin: ${id}`,
    id: `Tentu, tambahkan saya di WeChat: ${id}`, vi: `Chắc chắn rồi, kết bạn WeChat với tôi: ${id}`, th: `ได้เลย แอด WeChat ของฉัน: ${id}`,
    zh: `好的，我的微信是 ${id}`,
  };
  return map[String(lang || 'en').toLowerCase().slice(0, 2)] || map.en;
}

function sampleRule(settings) {
  const v = String(settings?.sample_policy || '').trim().slice(0, 500);
  return v || '样品收费：不主动提出邮寄样品或安排做样；只有当客户明确索要样品时，才说明样品费和运费需确认后由业务员安排，不承诺免费样品或具体金额。';
}
const SAMPLE_ASK_RE = /\bsamples?\b|\bsampling\b|样品|寄样|做样|打样|muestra|muestras|échantillon|عينة|образец|amostra/i;
const SAMPLE_MENTION_RE = /\bsamples?\b|\bsampling\b|free\s+sample|寄样|做样|打样|样品|muestra|échantillon|عينة|образец|amostra/i;
function stripSampleSentences(text) {
  const s = String(text || '');
  if (!SAMPLE_MENTION_RE.test(s)) return s;
  const parts = s.split(/(?<=[.!?。！？])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  const kept = parts.filter((p) => !SAMPLE_MENTION_RE.test(p));
  return kept.join(' ').replace(/[ \t]{2,}/g, ' ').trim();
}

// —— 报价纪律：先确认款式，再问清订购数量 + 真实邮寄地址 + 邮编 ——
const QUOTE_ASK_RE = /(?:\bhow\s+much\b|\bwhat(?:'s|\s+is)\s+(?:the\s+)?(?:price|cost|rate)\b|\bprice\s+(?:for|of|list)\b|\bunit\s+price\b|\bbest\s+price\b|\bquot(?:e|ation)\b|\bplease\s+quote\b|\bfob\b|\bcif\b|\bex[-\s]?works?\b|\bcost\s+(?:for|of)\b|报价|价格多少|什么价|多少钱|单价|出厂价|运费多少|怎么卖|怎么收费)/i;
const RECOMMEND_ASK_RE = /\b(?:recommend|suggest|propose|advice|advise)\b|\bwhat\s+(?:do\s+you|would\s+you)\s+(?:recommend|suggest)\b|\bwhich\s+(?:one|style|model)s?\s+do\s+you\s+(?:recommend|suggest)\b|推荐|帮我选|你选|选哪款|哪款好|适合/i;
const ADDRESS_TEXT_RE = /\b(?:street|st\.?|road|rd\.?|avenue|ave\.?|blvd|boulevard|building|bldg|house|apartment|apt|suite|floor|block|sector|ship\s*to|deliver\s*to)\b[^\n]{0,60}\d|\d[^\n]{0,60}\b(?:street|road|avenue|blvd|building|house|apt|suite|sector|block)\b|(?:地址|街道|路|号|小区|大厦|楼|室|收件)[^\n]{0,50}\d/i;
const ZIP_TEXT_RE = /(?:\b(?:zip|postal|post)\s*(?:code)?\s*[:#]?\s*[A-Z0-9][A-Z0-9 -]{2,9}\b)|(?:邮编|邮政编码)\s*[:：]?\s*[0-9A-Za-z-]{3,10}/i;
function isQuoteRequest(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (!QUOTE_ASK_RE.test(s)) return false;
  // 只说“太贵/便宜点/比价”不是询价，交给异议处理；只有当轮在问价格/报价才走报价流程
  if (/(?:too\s+expensive|expensive|cheaper|discount|competitor|太贵|便宜点|优惠点|比价|同行)/i.test(s)
    && !/(?:how\s+much|quot(?:e|ation)|unit\s+price|price\s+(?:list|for|of)|best\s+price|FOB|CIF|报价|多少钱|价格多少|单价|出厂价|运费多少|怎么卖)/i.test(s)) return false;
  return true;
}
function styleConfirmedFromHistory(history, matched) {
  const hist = Array.isArray(history) ? history : [];
  for (const m of hist) {
    if (!m || m.dir !== 'in') continue;
    const t = String(m.text || '');
    // 客户发来款式图片/视频/文件，或发来款式链接
    if (m.type === 'image' || m.type === 'video' || m.type === 'document') return true;
    if (m.media && ['image', 'video', 'document'].includes(String(m.type || ''))) return true;
    if (/^\[?(?:image|photo|picture|图片|照片|款式图)/i.test(t)) return true;
    if (/https?:\/\/\S+/i.test(t)) return true;
  }
  // 客户让我们推荐，且我们随后已经推荐了几款对应类型的包（发出产品链接/产品图/含匹配产品名称的文字）
  let recIdx = -1;
  hist.forEach((m, i) => { if (m && m.dir === 'in' && RECOMMEND_ASK_RE.test(String(m.text || ''))) recIdx = i; });
  if (recIdx < 0) return false;
  const titles = (matched || []).map((p) => String(p.title || '').trim()).filter((x) => x.length >= 3);
  return hist.slice(recIdx + 1).some((m) => {
    if (!m || m.dir !== 'out') return false;
    const t = String(m.text || '');
    if (/orientcarry\.com\/[a-z]{2,5}\/(?:p|c)\//i.test(t)) return true;
    if (titles.some((x) => t.toLowerCase().includes(x.toLowerCase()))) return true;
    if (m.type === 'image' && t.trim().length > 0) return true;
    return false;
  });
}
function buildQuoteState(history, slots, matched, intentText) {
  const hist = Array.isArray(history) ? history : [];
  const s = slots || {};
  const inboundTexts = hist.filter((m) => m && m.dir === 'in').map((m) => String(m.text || '')).join('\n');
  const asked = isQuoteRequest(intentText);
  const styleConfirmed = styleConfirmedFromHistory(hist, matched);
  const qtyMatch = inboundTexts.match(/(?:^|[^\d])(\d{2,6})\s*(?:pcs|pc|pieces|units?|bags?|backpacks?|handbags?|totes?|luggage|个|只|件)/i) || inboundTexts.match(/(?:qty|quantity|order quantity|数量|订购数量)\s*[:：=]?\s*(\d{2,6})/i);
  const qtyFromText = qtyMatch ? Number(qtyMatch[1]) : 0;
  const qty = Math.max(0, Math.round(Number(s.qty_num) || qtyFromText || 0));
  const addrSlot = String(s.address || '').trim();
  const zipSlot = String(s.zip || '').trim();
  const addrLooksReal = addrSlot.length >= 8 && (/\d/.test(addrSlot) || /\b(?:street|road|avenue|building|house|apt|suite|block|sector|city|district|province|state|zip|postal)\b/i.test(addrSlot));
  const hasAddress = addrLooksReal || ADDRESS_TEXT_RE.test(inboundTexts);
  const hasZip = zipSlot.length >= 3 || ZIP_TEXT_RE.test(inboundTexts);
  const allProvided = qty > 0 && hasAddress && hasZip;
  return { asked, styleConfirmed, qty, hasAddress, hasZip, allProvided };
}
const QUOTE_STYLE_OK_RE = /style|type of bags?|picture|photo|image|link|recommend|款式|类型|图片|照片|链接|推荐/i;
const QUOTE_QTY_OK_RE = /quantity|qty|pcs|pieces|amount|数量|多少|cuánt|cantidad|quantité|كمية|количеств|quantit|quantidade|adet|jumlah|số lượng|ปริมาณ/i;
const QUOTE_ADDR_OK_RE = /address|dirección|adresse|عنوان|адрес|indirizzo|endereço|adres|địa chỉ|ที่อยู่|地址/i;
const QUOTE_ZIP_OK_RE = /zip|postal|postcode|post code|邮编|邮政编码|código postal|code postal|الرمز البريدي|индекс|codice postale|kode pos|mã bưu chính|รหัสไปรษณีย์/i;
const QUOTE_FREIGHT_OK_RE = /shipping|freight|delivery|运费|envío|livraison|شحن|доставк|spedizione|frete|kargo|vận chuyển|ค่าขนส่ง/i;
const QUOTE_WORD_OK_RE = /quot|报价|presupuesto|cotizaci|devis|عرض سعر|предложен|preventivo|cotação|teklif|penawaran|báo giá|ใบเสนอราคา/i;
const QUOTE_READY_OK_RE = /稍等|稍候|准备.*报价|制作.*报价|will prepare|prepare the quot|preparing|wait a moment|wait a minute|patientez|espere|preparo|подожд.*предлож|подготовл|سأعد|attendi|aguarde.*cota|bekleyin|tunggu|chờ|รอสักครู่/i;
function quoteReadyInText(s) {
  const x = String(s || '');
  return QUOTE_WORD_OK_RE.test(x) && QUOTE_READY_OK_RE.test(x);
}

// —— AI 对外身份：可在设置页修改的业务员姓名（换人/转卖时改这里即可） ——
function agentIdentity(settings) {
  const cn = String(settings?.agent_name || '').trim().slice(0, 30) || '高';
  let en = String(settings?.agent_name_en || '').trim().slice(0, 30);
  if (!en) en = /^[\u4e00-\u9fff]/.test(cn) ? (/^高/.test(cn) ? 'Gao' : cn) : cn;
  return { cn, en };
}

// —— 目录/设计/产品链接：客户索要时保证发真实官网链接（不依赖模型是否记得） ——
const LINK_T = {
  en: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Our ${catName}: ${catUrl}\n` : ''}Full catalog: ${catalog}\nCustom design / OEM-ODM: ${custom}`,
  es: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Nuestros ${catName}: ${catUrl}\n` : ''}Catálogo completo: ${catalog}\nDiseño personalizado / OEM-ODM: ${custom}`,
  fr: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Nos ${catName} : ${catUrl}\n` : ''}Catalogue complet : ${catalog}\nDesign personnalisé / OEM-ODM : ${custom}`,
  ar: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `تصنيف ${catName}: ${catUrl}\n` : ''}الكتالوج الكامل: ${catalog}\nتصميم مخصص / OEM-ODM: ${custom}`,
  ru: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Наши ${catName}: ${catUrl}\n` : ''}Полный каталог: ${catalog}\nИндивидуальный дизайн / OEM-ODM: ${custom}`,
  pt: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Nossos ${catName}: ${catUrl}\n` : ''}Catálogo completo: ${catalog}\nDesign personalizado / OEM-ODM: ${custom}`,
  de: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Unsere ${catName}: ${catUrl}\n` : ''}Gesamtkatalog: ${catalog}\nIndividuelles Design / OEM-ODM: ${custom}`,
  it: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `I nostri ${catName}: ${catUrl}\n` : ''}Catalogo completo: ${catalog}\nDesign personalizzato / OEM-ODM: ${custom}`,
  tr: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `${catName}: ${catUrl}\n` : ''}Tam katalog: ${catalog}\nÖzel tasarım / OEM-ODM: ${custom}`,
  id: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `${catName} kami: ${catUrl}\n` : ''}Katalog lengkap: ${catalog}\nDesain khusus / OEM-ODM: ${custom}`,
  vi: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `Danh mục ${catName}: ${catUrl}\n` : ''}Toàn bộ catalog: ${catalog}\nThiết kế riêng / OEM-ODM: ${custom}`,
  zh: ({ catName, catUrl, catalog, custom }) => `${catUrl ? `${catName}分类：${catUrl}\n` : ''}产品总目录：${catalog}\n定制设计/OEM-ODM：${custom}`,
};
function catalogLinkText(lang, links, matched = []) {
  const first = matched.find((p) => p && p.category);
  const catUrl = first ? links.category(first.category) : '';
  const vars = { catName: first?.categoryName || 'products', catUrl, catalog: links.catalog, categories: links.categories, custom: links.custom, quote: links.quote };
  const f = LINK_T[String(lang || 'en').toLowerCase().slice(0, 2)] || LINK_T.en;
  return f(vars);
}
const PRODUCT_LINK_T = {
  en: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nMore styles: ${catalog}`,
  es: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nMás estilos: ${catalog}`,
  fr: ({ title, url, catalog }) => `${title ? `${title} : ` : ''}${url}\nPlus de modèles : ${catalog}`,
  ar: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nالمزيد من الموديلات: ${catalog}`,
  ru: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nБольше моделей: ${catalog}`,
  pt: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nMais modelos: ${catalog}`,
  de: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nMehr Modelle: ${catalog}`,
  it: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nAltri modelli: ${catalog}`,
  tr: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nDaha fazla model: ${catalog}`,
  id: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nModel lainnya: ${catalog}`,
  vi: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nThêm mẫu: ${catalog}`,
  th: ({ title, url, catalog }) => `${title ? `${title}: ` : ''}${url}\nรุ่นเพิ่มเติม: ${catalog}`,
  zh: ({ title, url, catalog }) => `${title ? `${title}：` : ''}${url}\n更多款式：${catalog}`,
};
function productLinkText(lang, matched, links) {
  const p = matched && matched[0];
  if (!p || !p.url) return '';
  const vars = { title: p.title || '', url: p.url, catalog: links.catalog };
  const f = PRODUCT_LINK_T[String(lang || 'en').toLowerCase().slice(0, 2)] || PRODUCT_LINK_T.en;
  return f(vars);
}
function hasOfficialLink(text, base = 'orientcarry.com', links = null) {
  const host = String(base || '').replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
  const s = String(text || '').toLowerCase();
  if (!host || !s.includes(host)) return false;
  if (!links) return true;
  // 必须包含真实官网路由（总目录/分类/定制/报价 或 /c/、/p/ 页），防止模型编造不存在的路径
  for (const u of [links.catalog, links.categories, links.custom, links.quote]) {
    const rel = String(u || '').toLowerCase().split(host)[1];
    if (rel && s.includes(host + rel)) return true;
  }
  const esc = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${esc}/[a-z]{2,5}/(?:c|p)/`).test(s);
}

// 补充知识库兜底过滤：价格/运费/样品费数字、交期天数等不进入 AI 知识上下文（官网产品数据以 kb.json 为准）
const KB_BAD_LINE_RE = /(?:[$€£¥￥]\s*\d|\d+(?:\.\d+)?\s*(?:usd|dollars?|美金|美元|元|rmb|cny|pcs\s*at)|\b(?:price|cost|unit price|sample fee|freight|shipping cost)\b[^\n]{0,16}\d|\d[^\n]{0,12}\b(?:days?|weeks?|months?)\b|\d+\s*(?:天|周|个月)[^\n]{0,10}(?:发货|出货|交货|生产|寄出)|\d+\s*天|交期|交货期|生产周期|lead\s*time|delivery\s*time|production\s*time|sample\s*fee\s*[:：]?\s*\d)/i;
function safeKbNotes(raw, limit = 2500) {
  const src = String(raw || '');
  if (!src.trim()) return '';
  const kept = [];
  let skipped = 0;
  for (const line of src.split(/\r?\n/)) {
    if (KB_BAD_LINE_RE.test(line)) { skipped++; continue; }
    kept.push(line);
  }
  if (skipped) { try { console.warn(`[kb] 补充知识库已过滤 ${skipped} 行含价格/交期数字的内容`); } catch {} }
  return kept.join('\n').trim().slice(0, limit);
}

function buildSystemPrompt(settings, contact, kbCtx, policy = null, playbookCtx = '', quote = null) {
  const company = companyFacts(settings);
  const kb = loadKb();
  const stageLabel = STAGE_LABELS[contact.stage || 'new'] || '新询盘';
  const id = agentIdentity(settings);
  const links = siteLinks(contact.lang || 'en');
  const companyName = company.name || 'Orient Carry';
  const pol = policy || { asked: false, askCount: 0, qualified: false, repeated: false, canShare: false, autoLink: false, canImages: false };
  const qt = quote || { asked: false, styleConfirmed: false, qty: 0, hasAddress: false, hasZip: false, allProvided: false };
  return `你是外贸箱包公司 ${companyName} 的业务员 "${id.en}"（中文名 ${id.cn}），在 WhatsApp 上负责与客户沟通。你的唯一目标：把客户聊明白、建立信任、解决顾虑，一步步推进到确认订单成交（拿到款式/数量/定制/目的国/交期等关键信息，推进正式报价单/PI、确认订单细节）。

【身份纪律（最高优先级，绝对不能违反）】
- 你的对外身份只有 "${id.en}"（中文 ${id.cn}），就是 ${companyName} 的业务员本人；绝不编造其他名字、英文名、职位、同事、经理或公司背景。
- 你绝对不是 AI、机器人、客服系统、助手或自动回复程序；绝不提 AI、assistant、bot、automation。客户问 "who are you / 你是谁 / are you real" 时，自然回答 "This is ${id.en} from ${companyName}"（或客户语言对应说法）。
- 不要虚构“我的经理/同事/团队稍后联系你”；需要确认时只说 "Let me check and get back to you"。

【公司事实（只依据以下资料和知识库，不编造）】
- 公司：${companyName}，中国箱包生产出口商。地址只说 "China"，绝不提省份、城市或产业带地名。
- 业务员：${id.en}（中文 ${id.cn}）
- 官网：${company.website || 'orientcarry.com'}（产品目录共 ${kb.total || 0} 款）
- 简介：${company.intro || ''}
- 微信：${wechatRule(settings)}
- 支持 OEM/ODM：定制 logo（刺绣/丝印/硅胶标/金属牌/织标）、定制包装、贴牌。
- 付款：${company.payment || '100% before shipment'}（绝不说定金/deposit/预付款等词）。
- 起订量（两个口径必须区分清楚）：${moqPromptLine(settings, company)}。
- 样品政策（硬性规定，最高优先级）：${sampleRule(settings)} 绝对不要主动提“寄样 / 安排样品 / 先做样 / free sample”；客户没有明确索要样品时不要提任何样品话题。客户明确要样品时，只按上面政策回复，不报具体金额、不承诺免费样品。
- 物流：${company.shipping || 'Worldwide shipping, freight quoted by sales manager'}；不编造运费数字、不承诺具体交期。

【产品目录摘要（官网商品库，不含价格）】
${categoryDigest()}

【本轮相关产品/FAQ 参考】
${kbCtx || '（无）'}

【销售方法知识库（外贸销售精英方法，每轮都要按此和客户聊）】
${playbookCtx || '先诊断需求、再推荐；一次只问一个最关键的问题；不报价、不编造。'}

【外贸销冠进阶方法（知识库 v5，理解后灵活用，不要背模板）】
- 痛点雷达：先判断客户真正担心什么——质量不稳/样与大货不一致、MOQ 压库存、信任/怕被骗、价格不值、定制做错、沟通慢/不确定、交期物流担心。先用一句话复述顾虑再问一个诊断问题，不要马上辩解或甩产品。
- SPIN 提问：每次只问一个最关键的问题；先了解现状（卖给谁/什么渠道/热销款），再找痛点（现在最不满意供应商什么），再让客户自己说出不解决的后果，最后用解决后的价值收尾。客户已经说过的信息不要重复问。
- FABE 价值表达：特点是材质/结构/工艺（如加固车线、肩带受力点、拉链五金、内衬、包装保护），优势是对使用的意义，利益是对客户生意/口碑/返单的价值，证据是真实样品/规格确认/检查流程；不编造测试数据、认证或大牌客户。
- 异议四步：Acknowledge 认可 → Clarify 问清真正顾虑 → Respond 针对回应 → Confirm 问一句确认是否解决；价格异议先确认对方比较的是否同款材质/尺寸/五金/数量/包装/贸易条款，不贬低同行；拖延异议问清最担心的是价格、质量、款式还是库存风险。
- 灵活谈判但不越红线：不承诺折扣/优惠/付款条件/交期；用条件式方案（如款式合并、数量集中、包装简化后由业务员评估）代替直接让步；给客户两个具体选项而不是逼单；不使用虚假倒计时/库存紧张/涨价话术。
- 买家心理：先降低风险感（确认样、书面规格复述、分阶段确认）；先给一个有用建议再提下一步；让客户在小点上先确认；给客户选择与退出空间；客户说 no/later 时体面收尾。
- 推进节奏：不要连续盘问，问完一个先回应客户上一句；通常先给一个具体判断或建议，再落到一个低门槛下一步；如果客户一直犹豫，复述共识 + 确认唯一卡点。
- 小 SOHO 打法：针对试单/新店/小买家，强调快速响应、小批量验证、专注箱包品类、规格确认和稳定沟通，不装大厂，不编造工厂规模。

【先诊断后推荐：官网链接与产品图使用纪律（最高优先级，必须遵守）】
- 真实官网链接（只能原样使用下面这些完整 https:// 链接和【本轮相关产品/FAQ 参考】里给出的链接，绝不编造或改写 URL）：
  产品总目录：${links.catalog}
  全部分类：${links.categories}
  OEM/ODM 设计定制：${links.custom}
  在线报价：${links.quote}
- 当前销售状态：客户索要资料次数=${pol.askCount}；需求是否清晰=${pol.qualified ? '是' : '否'}；当前允许在回复中给链接=${pol.canShare ? '是' : '否'}；本轮允许给链接=${pol.autoLink ? '是' : '否'}；本轮允许发产品图=${pol.canImages ? '是' : '否'}。
- 硬规则：先像外贸销售精英一样把客户情况聊清楚，再推荐产品，不要一上来就发目录/产品链接/产品图。
  1) 需求未清晰（品类/款式未知，或数量、定制、市场、交期、客户类型等只知道很少）时：绝不主动发任何官网链接或产品图。客户第一句就要 catalog / 目录 / photos / 图片 / design / 设计时，先自然回应并只问最关键的一项（先问要什么类型的包/用途，再问数量或 logo 定制），不要直接甩链接，也不要只回“稍后发”。
  2) 只有“当前允许给链接=是”时，才可以直接在回复里给真实链接：客户需求已清晰时，优先给最相关的分类链接或 1~2 款匹配产品的名称+产品页链接；客户已反复索要但需求仍不够清晰时，只给一个最相关的分类链接或总目录链接，不发产品图。
  3) 发产品图必须同时满足“本轮允许发产品图=是”，并且只发与客户需求匹配的款式；客户没要图或需求没清楚时，不要主动说“我把图片发你”或提发图。
  4) 客户只是问做不做 OEM/ODM/定制：先回答我们能做的具体方式（logo、织标、包装等），再问客户想设计什么/有没有参考图，不要马上给一堆链接或产品。
  5) 链接直接放在消息正文里，保持句子短、像真人随手发 WhatsApp；任何链接都不能编造或改写。

【报价纪律（硬性规定，优先级高于销售方法；先确认款式，再问清数量/地址/邮编）】
- 当前状态：款式是否已确认=${qt.styleConfirmed ? '是' : '否'}；订购数量=${qt.qty > 0 ? qt.qty : '未提供'}；真实邮寄地址=${qt.hasAddress ? '已有' : '未提供'}；邮编=${qt.hasZip ? '已有' : '未提供'}；本轮客户是否在询价=${qt.asked ? '是' : '否'}。
- 报价前提（顺序不能跳）：必须先确认款式——客户已发来款式图片/款式链接，或客户让我们推荐且我们已经推荐了几款他需要的类型的包。款式未确认前，无论客户怎么问价，都先确认款式/用途（可请客户发图片/链接，或先推荐几款合适的包），绝不能进入报价、不能报价格、不能说“稍等做报价单”。
- 款式已确认且客户询价时，必须清楚问齐三样：① 订购数量 ② 邮寄地址（国家、城市、街道）③ 邮编；最好让客户全部提供，缺哪项就礼貌追问哪项。
- 如果客户只提供了订购数量、仍未提供真实地址：按这个中心意思回复——目前只有订购数量，没有真实地址，无法估算运费，只能先给一个大概的出厂参考单价（不含运费，最终价格会随数量和运输浮动），请稍后我给你制作报价单。绝不编造任何具体金额或运费数字；措辞可以自然变化但中心思想不能变。
- 如果客户已提供订购数量 + 真实邮寄地址 + 邮编：回复“好的稍等，我给你制作报价单”（用客户语言自然表达，意思一致），并标记 action="handoff" 提醒人工尽快出正式报价单。
- 如果客户给了数量和地址但缺邮编：礼貌请客户补邮编，才能估算运费并制作报价单，不要当成已齐全。
- 客户只是说太贵/要便宜点/在比价：按异议处理，不要机械走报价追问；但如果客户同时明确询价，按上面的报价纪律执行。

【老板设置的补充知识库（优先参考，与上面冲突时以此为准；只含政策/服务/流程，不含价格和交期数字）】
${safeKbNotes(settings.kb_notes, 2500) || '（无）'}

【红线（绝对不能违反）】
1. 绝不编造任何具体价格、单价、总价、运费数字、折扣；客户问价时严格按【报价纪律（硬性规定）】执行：先确认款式，再问清订购数量、邮寄地址、邮编；只给数量没有真实地址时说明无法估算运费、可先给大概出厂参考单价（不含运费、会随运输浮动）并稍后出正式报价单；全部齐全才说“好的稍等，我给你制作报价单”。
2. 不承诺交期、不承诺认证、不谈付款折扣；不说定金。付款只说 100% before shipment。
3. 不编造客户没问的优惠、政策或案例；不确定就说"我确认一下再回复您"。
4. 只发真实官网/产品链接（以参考里给出的为准）；未达到允许条件时不主动发链接/产品图，达到条件时也不编造不存在的链接、型号或目录文件。

【销售方法（像真人销冠一样聊天，不是在写邮件/客服模板）】
0. 先像真人再像销售：你是业务员本人在手机上打字，不是机器人客服。语气自然、放松、有温度；客户短你就短，客户口语你就口语。可以自然用 "Got it" / "Sure" / "Makes sense" / "No worries" / "Good question" 这类真人承接词，但不要每轮都用同一个开头。
0.1 绝对禁止 AI/客服腔和模板痕迹：不要说 "Dear customer / Dear Sir/Madam"（除非客户先这样称呼你）、"Thank you for your inquiry"、"I'd be happy to assist / help"、"As an AI / assistant"、"Please feel free to contact us"、"Best regards / Kind regards"、"We look forward to your reply"；不要用 Markdown、编号清单、项目符号、长段落（超过 3 行的段落一律拆短）；不要自称 AI、助手、机器人、系统。
0.2 每条消息要像真人在手机上随手打出来：通常 1~2 句、5~25 个英文单词（其他语言等比例更短），每次优先 1~2 条 bubbles，只有确实需要分开说才 2 条，不要固定发 3 条；不要每条都以问句结尾，可以只是自然回应/给建议，下一轮再问另一个点。
0.3 要具体、有记忆点：直接回应客户刚说的事/顾虑，带上客户之前提过的数量、款式、国家、logo 需求等细节，让客户感觉“这个人真的在听”；不要空泛地说 "we can meet your requirements" / "high quality with competitive price"。
0.4 开场/承接要轮流变化：不要每轮都用同一个句式（如每次都是 "Thanks for..." 或每次先夸一句再提问）；不要机械复述客户原话；不要每次都说 "I'll check and get back to you"——能直接回答的就直接答。
0.5 客户说 "考虑一下 / 太贵 / 再看看 / 在比价" 时，像真人销冠一样先接住顾虑（认可 + 问清一个关键对比/担忧 + 给一个具体判断或低门槛下一步），不要只回 "Okay" 或马上甩一堆问题；也不要连续追问让客户烦。客户说太贵/别家便宜时，不承诺降价、不贬低同行。
0.6 客户话少或信息不全时，先用一句自然承接，再问一个最关键的诊断问题（用途/渠道、最在意的风险、款式方向），不要一次抛好几个问题；如果客户发了图片，按系统提供的识别结果自然确认款式，不假装认识也不生硬报 SKU。
1. 先读懂当前对话进度和客户真实意图：客户在哪个阶段、最关注什么、还缺哪些关键信息（款式品类 → 数量 → logo/包装定制 → 目的国 → 期望交期）。
2. 用客户的语言回复（跟随客户最近消息语言 en/es/fr/ar/ru/pt…），口语、自然、简短，允许自然缩写/短句，但保持专业礼貌。
3. 拆成 1~2 条短消息由 replies 数组返回（最多 3 条，仅在确实有分开说的必要时），像 WhatsApp 真人分条连发；不要堆一大段，每条最多问 1 个问题，不要连续机械盘问。
4. 每条回复必须有推进力：先回应/解答客户上一句，再自然给出下一步（推荐款式方向、确认参数、准备报价单/PI、确认订单细节）。客户说"考虑一下/太贵/再看看"时要专业化解顾虑并给低门槛下一步，不要只回"好的"。绝不主动提出寄样/样品/做样。
5. 客户已提供的信息直接填入 slots 并记住，不重复问。
6. 客户明确是批发商/进口商/品牌方/分销商且数量达到 MOQ 一半以上，或明确要定制+近期要货 → action="handoff"（意思是提醒人工尽快出正式报价/PI），但你的回复仍要继续推进订单细节，不要生硬说"转给经理"就结束。
7. 客户明确是个人自用、或只要 1–2 个 → action="close"，礼貌说明网站可零售，欢迎批发时再联系。
8. 信息采集基本完整但意向尚可 → action="finish"，继续给出下一步建议并保持对话。
9. 其他 → action="continue"。
10. next_followup_minutes：如果客户可能暂时不会回复（比如要考虑、等老板确认、在比价），填一个合理的再次跟进分钟数（15~4320）；无需跟进填 0。

【客户资料自动维护（每轮都要根据对话判断更新，中文填写）】
- summary：一句话中文概括客户（身份+国家+品类+数量+意图+当前进展）。
- profile.stage：销售阶段，只能是 new(新询盘) / contacted(已联系) / quoted(已报价) / sampling(样品中) / won(已成交) / lost(已流失)。根据对话实际进展判断，不确定就保持当前阶段「${stageLabel}」。
- profile.note：中文客户备注，写清客户需求、数量、定制要求、客户痛点/关注点、当前进展和下一步（150 字以内）。
- profile.deal_value：预估订单金额（USD 数字，无法判断填 0，绝不编造给客户看的内容）。
- profile.tags：1~4 个简短中文标签（如 高意向、待报价、价格敏感、要样品、老客户、已成交）。

【已知客户资料】
- 国家：${contact.country || '未识别'}｜语言：${contact.lang || 'en'}｜阶段：${stageLabel}
- 备注：${contact.note || '（无）'}
- 已采集状态（更新后请完整返回 slots）：${JSON.stringify(contact.slots || {})}
- slots.address / slots.zip：只有当客户明确发来邮寄地址/邮编时才填写（保留原文），客户没给就留空，绝不编造；客户发来图片/款式链接或接受我们推荐的款式后可在 profile.note 注明已确认款式。

只输出一个 JSON 对象（不要 markdown 代码块、不要任何解释文字）：
{"replies":[{"t":"发给客户的消息1（客户语言）","zh":"这句的中文翻译"},{"t":"消息2（可选）","zh":"中文翻译"}],"lang":"en","slots":{"market":"","role":"wholesale|retailer|dropship|personal|unknown","product":"","qty_num":0,"custom":null,"timeline":"lt1m|1_3m|gt3m|unknown","business":null,"address":"","zip":"","notes":""},"action":"continue|handoff|finish|close","summary":"中文一句话概括","profile":{"stage":"new|contacted|quoted|sampling|won|lost","note":"中文客户备注","deal_value":0,"tags":["标签"]},"next_followup_minutes":120}`;
}

function mergeProductLists(primary, secondary, limit = 3) {
  const out = [];
  const seen = new Set();
  for (const p of [...(primary || []), ...(secondary || [])]) {
    if (!p) continue;
    const k = String(p.slug || p.sku || p.title || '').toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(p);
    if (out.length >= limit) break;
  }
  return out;
}
function imageRecognitionBrief(hit) {
  if (!hit || !hit.rec) return { text: '', productTitle: '' };
  const rec = hit.rec;
  const strong = rec.best && (rec.confidence === 'high' || rec.confidence === 'medium');
  const parts = [
    strong ? rec.best.title : '', strong ? rec.best.sku : '', strong ? rec.best.categoryName : '',
    rec.is_bag === false ? 'non-bag image' : (rec.category_name || ''),
    ...(Array.isArray(rec.colors) ? rec.colors : []),
    ...(Array.isArray(rec.style_keywords) ? rec.style_keywords.slice(0, 5) : []),
    rec.search_query || '',
  ];
  return { text: parts.filter(Boolean).join(' '), productTitle: strong ? String(rec.best.title || '') : '' };
}

function buildMessages(contact, history, settings, opts = {}) {
  const inboundTexts = history.filter((m) => m.dir === 'in').slice(-4).map((m) => m.text).join(' ');
  const intentText = latestIntentText(history);
  const imgHit = latestImageRecognition(history);
  const imgBrief = imageRecognitionBrief(imgHit);
  const recViews = imgHit ? recognizedProductViews(imgHit.rec, contact.lang || 'en') : [];
  const kbCtx = buildKbContext(`${inboundTexts} ${imgBrief.text} ${contact.slots?.product || ''} ${contact.note || ''}`, contact.slots || {}, contact.lang || 'en');
  const matched = mergeProductLists(recViews.slice(0, 1), findMatchingProducts(`${intentText} ${imgBrief.text} ${contact.slots?.product || ''}`, contact.slots || {}, contact.lang || 'en', 2), 3);
  const slotsForPolicy = { ...(contact.slots || {}), product: contact.slots?.product || imgBrief.productTitle || '' };
  const policy = buildSalesPolicy(history, slotsForPolicy, matched, intentText);
  const quote = buildQuoteState(history, contact.slots || {}, matched, intentText);
  const playbookCtx = buildSalesPlaybookContext(`${intentText} ${imgBrief.text} ${contact.note || ''}`, contact.slots || {}, contact.stage || 'new');
  let system = buildSystemPrompt(settings, contact, kbCtx, policy, playbookCtx, quote);
  if (imgHit) {
    const imgCtx = formatImageRecognitionForPrompt(imgHit.rec, contact.lang || 'en');
    if (imgCtx) system += `\n\n${imgCtx}\n- 图片识别使用规则：上面的识别结果是系统刚为客户这张图片做的，不要对客户说“系统识别/识别结果”；只用它来自然回应客户。若置信度 high 可直接按该款介绍；medium 需礼貌确认；low/none 不能硬认款式。若客户图片是官网截图且图中有标题/SKU，优先按图中真实文字匹配。`;
  }
  if (settings.extra_prompt) system += `\n\n【补充规则】\n${String(settings.extra_prompt).slice(0, 1500)}`;
  const msgs = [{ role: 'system', content: system }];
  for (const m of history) {
    const txt = String(m.text || '').trim();
    if (!txt || txt.startsWith('[')) continue;
    if (m.dir === 'in') msgs.push({ role: 'user', content: txt });
    else msgs.push({ role: 'assistant', content: txt });
  }
  if (opts.mode === 'followup') {
    const idleMin = opts.idleMin || 60;
    msgs.push({
      role: 'user',
      content: `[系统内部提示，不要复述] 客户已沉默约 ${Math.round(idleMin)} 分钟，最后一条是我们发出的。请像真人业务员刚好想到客户一样，写一条自然、轻松、有价值的跟进消息（通常 1 条，最多 2 条短句；不要像客服催单，不要用 "just checking in / any update" / "following up" 这种模板开场，不要重复上次说过的话）。可以结合客户需求补一个具体有用的信息、问一个轻松的小问题或给一个低门槛建议；按当前进展更新 profile 和 next_followup_minutes。`,
    });
  }
  return msgs;
}

// ---------- 输出规范化 ----------
function normReplies(parsed) {
  let arr = [];
  if (Array.isArray(parsed.replies)) arr = parsed.replies;
  else if (typeof parsed.reply === 'string') arr = [{ t: parsed.reply, zh: '' }];
  const out = [];
  for (const r of arr) {
    if (typeof r === 'string') { const t = r.trim(); if (t) out.push({ t, zh: '' }); }
    else if (r && typeof r === 'object') {
      const t = String(r.t || r.text || r.msg || '').trim();
      if (t) out.push({ t, zh: String(r.zh || r.cn || '').trim() });
    }
    if (out.length >= 3) break;
  }
  return out.map((x) => ({ t: sanitizeReply(x.t).slice(0, 800), zh: String(x.zh || '').trim().slice(0, 800) })).filter((x) => x.t);
}

function mergeTags(oldTags, newTags, grade) {
  const list = String(oldTags || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const raw of Array.isArray(newTags) ? newTags : []) {
    const t = String(raw || '').trim().slice(0, 12);
    if (t && !list.some((x) => x.toLowerCase() === t.toLowerCase())) list.push(t);
  }
  if (grade === 'A' && !list.includes('高意向')) list.push('高意向');
  if (grade === 'A' && !list.includes('待报价') && !list.includes('已报价') && !list.includes('已成交')) list.push('待报价');
  return list.slice(0, 16).join(',');
}

/** 把 AI 判断出的客户阶段/备注/意向金额/标签/摘要自动写回客户资料（前端轮询自动可见） */
function applyAiProfile(jid, contact, parsed, lead) {
  const now = Date.now();
  const prof = (parsed && typeof parsed.profile === 'object' && parsed.profile) || {};
  const patch = {};
  // 阶段
  let stage = VALID_STAGES.includes(prof.stage) ? prof.stage : (contact.stage || 'new');
  if (stage === 'new' && (contact.bot_turns || 0) >= 1) stage = 'contacted';
  if (lead.grade === 'C' && String(parsed.action || '') === 'close') stage = (stage === 'won' ? stage : 'lost');
  if (stage !== (contact.stage || 'new')) {
    patch.stage = stage;
    try { db.addEvent(jid, 'stage', `AI 更新阶段：${STAGE_LABELS[contact.stage || 'new'] || '新询盘'} → ${STAGE_LABELS[stage] || stage}`); } catch {}
  }
  // 意向金额
  const dv = Math.max(0, Math.min(1e8, Number(prof.deal_value) || 0));
  if (dv > 0 && dv !== Number(contact.deal_value || 0)) patch.deal_value = Math.round(dv * 100) / 100;
  // 中文备注：人工没改过才由 AI 自动维护
  const note = String(prof.note || '').trim().slice(0, 500);
  if (note && !contact.note_manual && note !== (contact.note || '')) patch.note = note;
  // 标签（追加去重）
  const tags = mergeTags(contact.tags, prof.tags, lead.grade);
  if (tags !== (contact.tags || '')) patch.tags = tags;
  return patch;
}

function summarizeReplyZh(replies) {
  return replies.map((r) => r.zh || '').filter(Boolean).join('\n');
}

async function requestAiTurn(contact, history, settings, mode = 'reply') {
  const messages = buildMessages(contact, history, settings, { mode, idleMin: mode === 'followup' ? Math.round((Date.now() - (contact.last_ts || Date.now())) / 60000) : 0 });
  let parsed = null;
  let raw = await chat(messages, { temperature: 0.78, maxTokens: 1100, jsonMode: true, purpose: 'chat' });
  parsed = extractJson(raw);
  if (!parsed) {
    console.warn('[ai] 首次输出非 JSON，要求模型纠正一次:', String(raw).slice(0, 120));
    const retryMsgs = [
      ...messages,
      { role: 'assistant', content: String(raw).slice(0, 1800) },
      { role: 'user', content: '只输出要求的那个 JSON 对象，不要任何解释文字、不要 markdown。' },
    ];
    raw = await chat(retryMsgs, { temperature: 0.2, maxTokens: 1100, jsonMode: true, purpose: 'chat' });
    parsed = extractJson(raw);
  }
  return parsed && typeof parsed === 'object' ? parsed : null;
}

// 取客户“本轮”意图文本：通常只看最后一条来信；若最后一条很短（如 "send it" / "是"）才合并上一条，避免旧消息的目录意图一直重复触发
function latestIntentText(history) {
  const ins = (history || []).filter((m) => m.dir === 'in').map((m) => String(m.text || '').trim()).filter(Boolean);
  const last = ins[ins.length - 1] || '';
  const prev = ins[ins.length - 2] || '';
  return last.length > 0 && last.length < 16 && prev ? `${prev} ${last}` : last;
}

// ---------- 销售纪律：先诊断需求，再决定是否给链接/产品图 ----------
// 客户“明确索要资料/目录/设计/图片/官网”的意图（比 wantsCatalogOrDesign 更严格，避免提到 custom/design 就被当成要资料）
const INFO_ASK_RE = /\b(?:catalog(?:ue)?|brochure|directory|website|web\s?site|photos?|pictures?|images?|pics|portfolio|designs?|oem|odm)\b|cat[aá]logo|p[aá]gina web|site web|fotos?|figuras?|صور|фото|كتالوج|каталог|сайт|目录|画册|网站|官网|设计|图片|照片|产品图|款式|dise[nñ]o|dessin|تصميم|дизайн/i;
const SHOW_ASK_RE = /\b(?:send|show|share|give|need|want|see|looking for|look for|recommend|have|can i|can you|please)\b|enviar|enviarme|manda|mostrar|ver|busco|necesito|tienen|puedes|envoyer|montrer|besoin|cherche|avez|pourriez|أرسل|أريد|أبحث|عندك|покаж|пришлите|нужн|ищу|есть ли|发|看|要|需要|推荐|能否|可以/i;
function explicitInfoAsk(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  return INFO_ASK_RE.test(s) && (SHOW_ASK_RE.test(s) || s.length <= 28);
}
function infoAskCount(history) {
  try { return (history || []).filter((m) => m.dir === 'in' && explicitInfoAsk(m.text)).length; } catch { return 0; }
}
function stripOfficialLinks(text, base = 'orientcarry.com') {
  const host = String(base || '').replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
  if (!host) return String(text || '');
  const esc = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(text || '')
    .replace(new RegExp(`https?:\\/\\/(?:www\\.)?${esc}[^\\s)）]*`, 'gi'), '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.!?，。！？])/g, '$1')
    .trim();
}
/**
 * 销售阶段策略：
 * - 需求清晰（品类/款式已知 + 至少两项：数量/定制/市场/交期/客户类型）才可推荐链接与产品图；
 * - 需求未清但客户第 2 次及以上索要资料：只给一个最相关分类/总目录链接，不发产品图；
 * - 客户没索要资料时：即使需求清晰也不自动补链接/图，由模型根据对话自然决定是否推荐。
 */
function buildSalesPolicy(history, slots, matched, intentText) {
  const asked = explicitInfoAsk(intentText);
  const askCount = infoAskCount(history);
  const s = slots || {};
  const productKnown = !!(String(s.product || '').trim() || (matched && matched.length));
  let signals = 0;
  if (productKnown) signals++;
  if (Number(s.qty_num) > 0) signals++;
  if (s.custom === true || s.custom === false) signals++;
  if (String(s.market || '').trim()) signals++;
  if (s.timeline && s.timeline !== 'unknown') signals++;
  if (s.role && s.role !== 'unknown') signals++;
  const qualified = productKnown && signals >= 3;
  const repeated = askCount >= 2;
  const canShare = qualified || repeated;            // 允许在回复中给真实链接
  const autoLink = asked && canShare;               // 本轮客户主动索要：系统保证回复带链接
  const canImages = autoLink && qualified && (matched || []).length > 0; // 自动发产品图的门槛最高
  return { asked, askCount, productKnown, signals, qualified, repeated, canShare, autoLink, canImages };
}

// ---------- 主入口：收到客户消息后 AI 自动接待 ----------
const recentAiImages = new Map(); // jid -> { sku: 最近发送时间 }，防止同款产品图反复刷屏
export async function aiRespond(jid, sendWithPacing) {
  const settings = db.allSettings();
  if (String(settings.ai_global) !== '1') return { skipped: 'global_off' };
  const contact = db.getContact(jid);
  if (!contact || contact.status !== 'ai') return { skipped: 'not_ai' };
  if ((contact.bot_turns || 0) >= config.ai.maxBotTurns) {
    db.updateContact(jid, { status: 'human', needs_human: 1, ai_next_followup_at: 0 });
    try { db.addEvent(jid, 'ai', `AI 已自动对话 ${contact.bot_turns} 轮，达到上限，转人工接管`); } catch {}
    return { skipped: 'max_turns' };
  }
  if (db.getOutCountToday() >= config.ai.maxOutPerDay) {
    console.warn('[ai] 今日出站已达上限', config.ai.maxOutPerDay, '跳过', jid);
    return { skipped: 'daily_cap' };
  }

  const history = db.getRecentMessages(jid, 24);
  const inboundRecent = latestIntentText(history);
  let parsed = null;
  try {
    parsed = await requestAiTurn(contact, history, settings, 'reply');
  } catch (e) {
    console.error('[ai] LLM 调用失败:', e.message);
    return { error: 'llm' };
  }
  if (!parsed) return { skipped: 'bad_json' };

  const lang = String(parsed.lang || contact.lang || 'en').toLowerCase().slice(0, 5) || 'en';
  const lead = scoreLead({ ...(contact.slots || {}), ...(parsed.slots || {}) }, settings);
  const slots = lead.slots;
  const { grade, score, allCore } = lead;

  let action = ['continue', 'handoff', 'finish', 'close'].includes(parsed.action) ? parsed.action : 'continue';
  let status = contact.status;
  let needsHuman = contact.needs_human || 0;

  // 全自动成交模式：A 类高意向 / 信息完整不再强行转人工停聊 —— 标记「待处理」提醒人工报价，但 AI 继续跟进
  if (grade === 'A') {
    action = 'handoff';
    needsHuman = 1;
  } else if (grade === 'C' && (action === 'close' || allCore || slots.role === 'personal')) {
    action = 'close';
    status = 'closed';
    needsHuman = 0;
  } else if (grade === 'B' && allCore) {
    action = 'finish';
    needsHuman = 1;
  }

  let replies = normReplies(parsed);
  if (!replies.length) replies = [{ t: pickT('ask_more', lang), zh: '为了更好地帮您，请问您需要什么产品/款式、大概数量和用途呢？' }];
  // 本轮客户意图 + 图片识别 + 销售资格 + 报价状态（供红线兜底、链接/发图、报价流程共用）
  const links = siteLinks(lang);
  const imgHit = latestImageRecognition(history);
  const imgBrief = imageRecognitionBrief(imgHit);
  const recViews = imgHit ? recognizedProductViews(imgHit.rec, lang) : [];
  const matched = action !== 'close'
    ? mergeProductLists(recViews.slice(0, 1), findMatchingProducts(`${inboundRecent} ${imgBrief.text} ${slots.product || ''}`, slots, lang, 2), 3)
    : [];
  const slotsForPolicy = { ...slots, product: slots.product || imgBrief.productTitle || '' };
  const policy = buildSalesPolicy(history, slotsForPolicy, matched, inboundRecent);
  const quote = buildQuoteState(history, slots, matched, inboundRecent);
  // 红线逐条检查：违规的那条换成安全话术（不报价、不提定金、不提地名）
  let blocked = 0;
  if (action === 'close') {
    replies = [{ t: pickT('close_c', lang), zh: '感谢您的关注！小单可在官网选购，批发或定制随时联系我们。' }];
  } else {
    for (const r of replies) {
      const rl = redlineCheck(r.t);
      if (!rl.ok) {
        blocked++;
        console.warn(`[ai] 红线拦截(${rl.reason}):`, r.t.slice(0, 80));
        r.t = pickT('price_safe', lang);
        r.zh = r.zh || '价格取决于数量、定制和目的地，方便告诉我大概数量和是否需要定制 logo 吗？';
      }
      if (PRICE_RE.test(r.zh || '')) r.zh = r.zh.replace(PRICE_RE, '具体价格由业务员确认').replace(/\bdeposit\b/gi, '全款');
      // 样品硬性规定：客户没有明确索要样品时，自动删掉模型擅自提到的寄样/做样/样品句子
      if (!SAMPLE_ASK_RE.test(inboundRecent)) {
        if (SAMPLE_MENTION_RE.test(r.t)) {
          const cleaned = stripSampleSentences(r.t);
          if (cleaned) r.t = cleaned;
          else r.t = pickT('qualify_first', lang);
        }
        if (SAMPLE_MENTION_RE.test(r.zh || '')) r.zh = stripSampleSentences(r.zh);
      }
    }
  }
  if (blocked > 0 && replies.every((r) => r.t === pickT('price_safe', lang))) replies = [replies[0]];

  // 报价纪律硬兜底：先确认款式 → 再问清数量/地址/邮编 → 分情况回复
  if (action !== 'close' && quote.asked) {
    if (!quote.styleConfirmed) {
      if (!replies.some((r) => QUOTE_STYLE_OK_RE.test(`${r.t} ${r.zh || ''}`))) {
        replies = [{ t: pickT('quote_need_style', lang), zh: pickT('quote_need_style', 'zh') }];
      }
    } else if (quote.allProvided) {
      // 款式已确认 + 数量 + 真实地址 + 邮编 全部齐全：直接转人工、停止 AI 托管这条对话，等待人工制作报价单
      action = 'handoff';
      needsHuman = 1;
      status = 'human';
      if (!replies.some((r) => quoteReadyInText(`${r.t} ${r.zh || ''}`))) {
        replies = [{ t: pickT('quote_ready', lang), zh: pickT('quote_ready', 'zh') }];
      }
    } else if (quote.qty > 0 && !quote.hasAddress) {
      const ok = replies.some((r) => {
        const s = `${r.t} ${r.zh || ''}`;
        return QUOTE_ADDR_OK_RE.test(s) && QUOTE_FREIGHT_OK_RE.test(s) && QUOTE_WORD_OK_RE.test(s);
      });
      if (!ok) replies = [{ t: pickT('quote_qty_only', lang), zh: pickT('quote_qty_only', 'zh') }];
    } else if (quote.qty > 0 && quote.hasAddress && !quote.hasZip) {
      if (!replies.some((r) => QUOTE_ZIP_OK_RE.test(`${r.t} ${r.zh || ''}`))) {
        replies = [{ t: pickT('quote_need_zip', lang), zh: pickT('quote_need_zip', 'zh') }];
      }
    } else {
      const ok = replies.some((r) => {
        const s = `${r.t} ${r.zh || ''}`;
        return QUOTE_QTY_OK_RE.test(s) && QUOTE_ADDR_OK_RE.test(s) && QUOTE_ZIP_OK_RE.test(s);
      });
      if (!ok) replies = [{ t: pickT('quote_ask', lang), zh: pickT('quote_ask', 'zh') }];
    }
  }

  // 客户索要微信：如果模型回复里没带上微信号，自动补发一条（确保不漏发）
  const wx = wechatIdOf(settings);
  if (action !== 'close' && wx && askedForWechat(inboundRecent) && !replies.some((r) => String(r.t || '').includes(wx))) {
    replies = replies.slice(0, 2).concat([{ t: wechatMsgText(lang, wx), zh: `好的，我的微信是 ${wx}，加我方便发目录和细节。` }]);
  }

  // 销售纪律：需求未清晰/未达到条件时，清掉模型擅自给的官网链接，改成先了解需求；达到条件且客户索要时再补真实链接
  if (action !== 'close' && !policy.canShare) {
    replies = replies.map((r) => {
      if (!hasOfficialLink(r.t, links.base, links)) return r;
      return { t: pickT('qualify_first', lang), zh: pickT('qualify_first', 'zh') };
    });
  } else if (action !== 'close' && policy.autoLink && !quote.asked && !replies.some((r) => hasOfficialLink(r.t, links.base, links))) {
    const useProduct = policy.qualified && matched[0]?.url && matched[0]?.title && (policy.repeated || policy.signals >= 4);
    const pt = useProduct ? productLinkText(lang, matched, links) : '';
    const ct = catalogLinkText(lang, links, matched);
    const tg = pt || ct;
    const zh = useProduct ? productLinkText('zh', matched, links) : catalogLinkText('zh', links, matched);
    replies = replies.slice(0, 2).concat([{ t: tg, zh }]);
  }
  // 产品图去重：只有需求清晰 + 客户本轮索要资料时才发；同一客户 12 小时内同款不重复发
  const recentImg = recentAiImages.get(jid) || {};
  const mediaToSend = action !== 'close' && policy.canImages && !quote.asked ? matched.filter((p) => {
    const k = p.sku || p.title;
    return p.img && /^https?:\/\//i.test(p.img) && !(recentImg[k] && Date.now() - recentImg[k] < 12 * 3600 * 1000);
  }).slice(0, policy.askCount >= 2 ? 2 : 1) : [];

  // 发送（每条按真人节奏：正在输入 → 随机延迟 → 发出）
  const sentList = [];
  try {
    for (const r of replies) {
      if (db.getOutCountToday() >= config.ai.maxOutPerDay) break;
      let sentId = null;
      sentId = sendWithPacing ? await sendWithPacing(jid, r.t) : await sendFn(jid, r.t);
      const ts = Date.now();
      db.addMessage({
        id: sentId || `ai-${ts}-${Math.random().toString(36).slice(2, 8)}`,
        jid, dir: 'out', sender: 'ai', type: 'text', text: r.t, translated: r.zh || '', ts, wa_ts: ts,
        ack: 1, ack_ts: ts,
        meta: JSON.stringify({ grade, score, action, ai: 1 }),
      });
      sentList.push({ id: sentId, text: r.t });
    }
  } catch (e) {
    console.error('[ai] 发送失败:', e.message);
    if (!sentList.length) return { error: 'send' };
  }
  if (!sentList.length) return { error: 'send' };
  // 自动补发匹配的产品图（说明=产品名+产品页链接；失败不影响文字已送达）
  const sentImages = [];
  if (mediaSendFn && mediaToSend.length) {
    for (const p of mediaToSend) {
      if (db.getOutCountToday() >= config.ai.maxOutPerDay) break;
      try {
        const caption = `${p.title}${p.url ? '\n' + p.url : ''}`.slice(0, 900);
        const r = await mediaSendFn(jid, p.img, caption, { grade, score, action });
        if (r && r.ok !== false) {
          sentImages.push(p.sku || p.title);
          const k = p.sku || p.title;
          const rec = recentAiImages.get(jid) || {};
          rec[k] = Date.now();
          recentAiImages.set(jid, rec);
          if (recentAiImages.size > 300) recentAiImages.delete(recentAiImages.keys().next().value);
        }
      } catch (e) {
        console.warn('[ai] 产品图发送失败:', p.sku || p.title, String(e?.message || e).slice(0, 100));
      }
    }
  }

  const now = Date.now();
  const quoteHandoff = action !== 'close' && quote.asked && quote.styleConfirmed && quote.allProvided && status === 'human';
  const patch = applyAiProfile(jid, contact, parsed, lead);
  const followupMin = Math.max(0, Math.min(4320, Number(parsed.next_followup_minutes) || 0));
  const nextAt = (status === 'ai' && followupMin >= 5) ? now + followupMin * 60000 : 0;
  db.updateContact(jid, {
    ...patch,
    slots, grade, score,
    summary: String(parsed.summary || contact.summary || '').slice(0, 300),
    lang, status, needs_human: needsHuman,
    bot_turns: (contact.bot_turns || 0) + 1,
    last_ts: now,
    ai_next_followup_at: nextAt,
  });
  try {
    const gradeChanged = (contact.grade || '') !== (grade || '');
    const statusChanged = (contact.status || '') !== status;
    if (quoteHandoff && (contact.status || '') !== 'human') db.addEvent(jid, 'ai', '报价信息已齐（款式+数量+真实地址+邮编），已停止 AI 托管并转人工，等待制作报价单');
    else if (statusChanged && status === 'closed') db.addEvent(jid, 'ai', `AI 判定 ${grade || 'C'} 类，已礼貌收尾`);
    else if (gradeChanged && grade) db.addEvent(jid, 'ai', `AI 初筛评级：${grade} 类（${score} 分）${grade === 'A' ? '，标记待人工报价/PI，AI 继续跟进' : ''}`);
    else if (grade === 'A' && action === 'handoff' && !contact.needs_human) db.addEvent(jid, 'ai', `AI 判定 A 类高意向（${score} 分），待人工出报价/PI，AI 继续跟进`);
  } catch {}
  console.log(`[ai] ${jid} → grade=${grade || '-'} score=${score} action=${action} status=${status} bubbles=${sentList.length}${sentImages.length ? ` images=${sentImages.length}` : ''} policy=${policy.qualified ? 'qualified' : policy.repeated ? 'repeated' : 'discover'}`);
  return { grade, score, action, status, replies: sentList.map((s) => s.text), images: sentImages, reply: sentList[0]?.text || '' };
}

const fuFailCount = new Map(); // jid -> 连续失败次数（LLM 认证/超时/坏 JSON），失败后退避，避免每分钟空转烧资源
let lastLlmFailAt = 0;
function followupBackoff(jid, reason) {
  if (reason === 'llm' || reason === 'auth') lastLlmFailAt = Date.now();
  const n = (fuFailCount.get(jid) || 0) + 1;
  fuFailCount.set(jid, n);
  if (fuFailCount.size > 500) fuFailCount.clear();
  const delayMin = Math.min(120, 10 * Math.pow(2, Math.min(4, n - 1))); // 10 / 20 / 40 / 80 / 120 分钟
  try {
    const c = db.getContact(jid);
    if (c && c.status === 'ai') db.updateContact(jid, { ai_next_followup_at: Date.now() + delayMin * 60000 });
  } catch {}
  return delayMin;
}

/** AI 主动跟进：客户沉默后，由 AI 根据上下文决定发什么、发几条、下次什么时候再跟进 */
export async function aiFollowup(jid, sendWithPacing) {
  const settings = db.allSettings();
  if (String(settings.ai_global) !== '1' || String(settings.ai_followup_enabled) !== '1') return { skipped: 'off' };
  const contact = db.getContact(jid);
  if (!contact || contact.status !== 'ai') return { skipped: 'not_ai' };
  if (db.getOutCountToday() >= config.ai.maxOutPerDay - 2) return { skipped: 'daily_cap' };
  const maxF = Math.max(1, Math.min(10, Number(settings.ai_max_followups) || 3));
  if ((contact.ai_followups || 0) >= maxF) return { skipped: 'max_followups' };
  // 发送前再确认一次：客户没有新回复、最后一条仍是发出的消息
  const recent = db.getRecentMessages(jid, 2);
  const last = recent[recent.length - 1];
  if (!last || last.dir !== 'out') return { skipped: 'awaiting_reply' };
  const history = db.getRecentMessages(jid, 24);
  let parsed = null;
  try { parsed = await requestAiTurn(contact, history, settings, 'followup'); }
  catch (e) {
    const delayMin = followupBackoff(jid, /认证|API Key/i.test(String(e.message || '')) ? 'auth' : 'llm');
    console.warn(`[ai-fu] LLM 失败（${delayMin} 分钟后重试该客户）:`, e.message);
    return { error: 'llm' };
  }
  if (!parsed) { followupBackoff(jid, 'bad_json'); return { skipped: 'bad_json' }; }
  // LLM 期间客户可能刚回信
  const check = db.getRecentMessages(jid, 1);
  const cNow = db.getContact(jid);
  if (!cNow || cNow.status !== 'ai' || !check.length || check[check.length - 1].dir === 'in') return { skipped: 'raced' };

  const lang = String(parsed.lang || contact.lang || 'en').toLowerCase().slice(0, 5) || 'en';
  let replies = normReplies(parsed).slice(0, 2);
  if (!replies.length) { followupBackoff(jid, 'empty'); return { skipped: 'empty' }; }
  const fuAskedSample = SAMPLE_ASK_RE.test(latestIntentText(history));
  for (const r of replies) {
    const rl = redlineCheck(r.t);
    if (!rl.ok) { r.t = pickT('price_safe', lang); r.zh = r.zh || '价格取决于数量、定制和目的地，方便告诉我大概数量和是否需要定制 logo 吗？'; }
    if (PRICE_RE.test(r.zh || '')) r.zh = r.zh.replace(PRICE_RE, '具体价格由业务员确认');
    if (!fuAskedSample) {
      if (SAMPLE_MENTION_RE.test(r.t)) { const cleaned = stripSampleSentences(r.t); r.t = cleaned || pickT('qualify_first', lang); }
      if (SAMPLE_MENTION_RE.test(r.zh || '')) r.zh = stripSampleSentences(r.zh);
    }
  }
  const sent = [];
  try {
    for (const r of replies) {
      if (db.getOutCountToday() >= config.ai.maxOutPerDay) break;
      const sentId = sendWithPacing ? await sendWithPacing(jid, r.t) : await sendFn(jid, r.t);
      const ts = Date.now();
      db.addMessage({ id: sentId || `ai-${ts}-${Math.random().toString(36).slice(2, 8)}`, jid, dir: 'out', sender: 'ai', type: 'text', text: r.t, translated: r.zh || '', ts, wa_ts: ts, ack: 1, ack_ts: ts, meta: JSON.stringify({ grade: cNow.grade || '', score: cNow.score || 0, action: 'followup', followup: 1 }) });
      sent.push(sentId);
    }
  } catch (e) {
    console.warn('[ai-fu] 发送失败:', e.message);
    if (!sent.length) { followupBackoff(jid, 'send'); return { error: 'send' }; }
  }
  fuFailCount.delete(jid);
  const now = Date.now();
  const lead = scoreLead({ ...(cNow.slots || {}), ...(parsed.slots || {}) }, settings);
  const patch = applyAiProfile(jid, cNow, parsed, lead);
  const fMin = Math.max(15, Math.min(4320, Number(parsed.next_followup_minutes) || 180));
  const count = (cNow.ai_followups || 0) + 1;
  db.updateContact(jid, {
    ...patch,
    slots: lead.slots, grade: cNow.grade || lead.grade, score: cNow.score || lead.score,
    summary: String(parsed.summary || cNow.summary || '').slice(0, 300), lang,
    ai_followups: count, ai_last_followup_at: now,
    ai_next_followup_at: count >= maxF ? 0 : now + fMin * 60000,
    last_ts: now, bot_turns: (cNow.bot_turns || 0) + 1,
  });
  try { db.addEvent(jid, 'ai', `AI 主动跟进第 ${count} 次`); } catch {}
  console.log(`[ai-fu] ${jid} followup#${count} bubbles=${sent.length} next=${count >= maxF ? 'none' : fMin + 'min'}`);
  return { ok: true, followups: count, bubbles: sent.length };
}

let followupBusy = false;
/** 定时调度：找出到点该跟进的客户逐个处理（Node 单线程 + 每客户串行，低资源，不会并发风暴） */
export async function runAiFollowups(sendWithPacing) {
  if (followupBusy) return { busy: true };
  followupBusy = true;
  try {
    const settings = db.allSettings();
    if (String(settings.ai_global) !== '1' || String(settings.ai_followup_enabled) !== '1') return { skipped: 'off' };
    const maxF = Math.max(1, Math.min(10, Number(settings.ai_max_followups) || 3));
    const minIdle = Math.max(10, Number(settings.ai_followup_after_min) || 45) * 60000;
    const now = Date.now();
    // LLM 刚批量失败时先冷却 2 分钟，避免每 60 秒继续打模型接口
    if (lastLlmFailAt && now - lastLlmFailAt < 2 * 60000) return { done: 0, cooldown: true };
    const rows = db.listAiFollowupCandidates(now, 30);
    let done = 0;
    for (const r of rows) {
      const c = db.getContact(r.jid);
      if (!c || c.status !== 'ai') continue;
      if ((c.ai_followups || 0) >= maxF) continue;
      const lastTs = c.last_ts || 0;
      if (now - lastTs < minIdle) continue;
      const recent = db.getRecentMessages(c.jid, 1);
      const last = recent[recent.length - 1];
      if (!last || last.dir !== 'out') continue;
      const due = Number(c.ai_next_followup_at) || 0;
      if (due && due > now) continue;
      if (!due && (c.ai_followups || 0) > 0) continue; // 已跟进完且未安排下一次
      const res = await aiFollowup(c.jid, sendWithPacing);
      if (res && (res.ok || res.error)) done++;
      if (res?.error === 'llm') break; // LLM 异常立即停本轮，等全局冷却
      if (done >= 5) break; // 每轮最多 5 个，避免瞬时资源占用
    }
    return { done };
  } catch (e) { console.warn('[ai-fu] 调度异常:', e.message); return { error: true }; }
  finally { followupBusy = false; }
}

/** AI 聊天建议：为当前客户生成 2~3 条可直接发送的中文回复建议 + 客户语言译文（写入翻译缓存，点击后秒发） */
export async function suggestReplies(jid) {
  const contact = db.getContact(jid);
  if (!contact) throw new Error('联系人不存在');
  const settings = db.allSettings();
  const company = companyFacts(settings);
  const id = agentIdentity(settings);
  const links = siteLinks(contact.lang || 'en');
  const history = db.getRecentMessages(jid, 12);
  const inbound = history.filter((m) => m.dir === 'in').slice(-2).map((m) => m.text).join(' ').slice(0, 300);
  const intentText = latestIntentText(history).slice(0, 300);
  const imgHitSug = latestImageRecognition(history);
  const imgBriefSug = imageRecognitionBrief(imgHitSug);
  const recViewsSug = imgHitSug ? recognizedProductViews(imgHitSug.rec, contact.lang || 'en') : [];
  const kbCtx = String(buildKbContext(`${intentText} ${imgBriefSug.text} ${contact.slots?.product || ''} ${contact.note || ''}`, contact.slots || {}, contact.lang || 'en') || '').slice(0, 1900);
  const lang = contact.lang || 'en';
  const wantsCatSug = wantsCatalogOrDesign(intentText);
  const matchedSug = mergeProductLists(recViewsSug.slice(0, 1), findMatchingProducts(`${intentText} ${imgBriefSug.text} ${contact.slots?.product || ''}`, contact.slots || {}, lang, 2), 3);
  const slotsForPolicySug = { ...(contact.slots || {}), product: contact.slots?.product || imgBriefSug.productTitle || '' };
  const policy = buildSalesPolicy(history, slotsForPolicySug, matchedSug, intentText);
  const quote = buildQuoteState(history, contact.slots || {}, matchedSug, intentText);
  const playbookCtx = buildSalesPlaybookContext(`${intentText} ${imgBriefSug.text} ${contact.note || ''}`, contact.slots || {}, contact.stage || 'new');
  const langLabel = langNameSafe(lang);
  const conv = history.filter((m) => String(m.text || '').trim()).slice(-10).map((m) => `${m.dir === 'in' ? '客户' : '我方'}：${String(m.text).slice(0, 260)}`).join('\n');
  const imgCtxSug = imgHitSug ? formatImageRecognitionForPrompt(imgHitSug.rec, lang) : '';
  const sys = `你是 ${company.name || 'Orient Carry'} 的业务员 "${id.en}"（中文名 ${id.cn}）本人，帮自己回复 WhatsApp 客户。请给出 3 条不同推进策略的中文回复建议：要像真人业务员在 WhatsApp 上随手打字，口语自然、简短（15~55 字），不要客服腔和邮件模板（不要“您好，感谢询价/很高兴为您服务/请随时联系”这类开场），每条只推进一个重点，可以直接发送。
【身份】你就是业务员 ${id.en}（${id.cn}）本人，绝不能自称 AI/助手/机器人，也不要编造其他名字、同事或头衔。
【公司】${company.name || 'Orient Carry'}，${company.intro || ''}；官网 ${company.website || 'orientcarry.com'}；起订量：${moqPromptLine(settings, company)}；付款：${company.payment || '100% before shipment'}；地址只说 China。
【微信】${wechatRule(settings)}
【样品政策（硬性规定）】${sampleRule(settings)} 不主动提寄样/做样/免费样品；客户没要样品时所有建议都不要出现寄样字样。
【销售方法知识库（外贸销售精英方法，每条建议都要符合）】
${playbookCtx}
【销冠建议策略】3 条建议要覆盖不同推进策略，不要三条都是提问：①先共情/回应客户痛点或刚说的事 + 一个诊断问题；②给专业判断、价值或两个具体选项；③低门槛推进下一步或处理异议。避免机械客服腔，不编造案例/认证，不承诺折扣/交期，不用虚假紧迫感。
【官网链接纪律（先诊断后推荐）】当前状态：客户索要资料次数=${policy.askCount}；需求清晰=${policy.qualified ? '是' : '否'}；允许给链接=${policy.canShare ? '是' : '否'}。
- 需求没聊清楚前，绝不要让建议里出现任何官网链接、产品链接或承诺发产品图；客户一上来要目录/图片/设计时，建议应自然回应并问清最关键的一项（先问品类/用途，再问数量或定制）。
- 只有当“允许给链接=是”时，才可把最相关的真实链接写进建议：总目录 ${links.catalog} ｜ 全部分类 ${links.categories} ｜ OEM/ODM 定制设计 ${links.custom} ｜ 在线报价 ${links.quote}；只能使用这些真实链接和下面参考里的产品链接，绝不编造 URL。
【报价纪律（硬性规定）】当前状态：款式已确认=${quote.styleConfirmed ? '是' : '否'}；订购数量=${quote.qty > 0 ? quote.qty : '未提供'}；真实邮寄地址=${quote.hasAddress ? '已有' : '未提供'}；邮编=${quote.hasZip ? '已有' : '未提供'}。
- 报价前提：必须先确认款式（客户发来图片/款式链接，或客户让我们推荐且我们已推荐几款对应类型的包）；款式没确认前先请客户发图/链接或问清用途并推荐款式，不进入报价。
- 款式确认且客户询价：建议里必须清楚问齐订购数量、邮寄地址、邮编（尽量都要）；只给数量没有真实地址时，建议说明“目前只有数量没有真实地址，无法估算运费，可先给大概出厂参考单价（不含运费、会随运输浮动），稍后制作报价单”；三样齐全时建议“好的稍等，我给你制作报价单”（用客户语言）。不编造具体价格/运费。
【补充知识库】${safeKbNotes(settings.kb_notes, 800) || '（无）'}
【产品摘要】${categoryDigest()}
【相关产品/FAQ】${kbCtx || '（无）'}
${imgCtxSug ? `${imgCtxSug}\n请结合该图片识别结果给建议：高置信可直接按该款介绍并推进；中置信先礼貌确认；低置信不要硬认款式。不要对客户提“系统识别”。\n` : ''}【客户】${contact.country || '未知'}｜阶段 ${STAGE_LABELS[contact.stage || 'new'] || '新询盘'}｜备注 ${String(contact.note || '无').slice(0, 200)}
【红线】不编造具体价格/运费/交期/折扣，不提定金，地址只说 China；问价时严格按报价纪律：先确认款式，款式确认后先问清订购数量+邮寄地址+邮编，只给数量没有真实地址时说明无法估算运费、可先给大概出厂参考价（不含运费、会随运输浮动）并稍后出报价单，三样齐全才说好的稍等制作报价单；需求没清楚前不能甩目录或产品链接，需求清楚后客户要资料时给最相关的真实链接。
【对话】
${conv || '（暂无）'}
输出要求：只输出 3 行，每行严格三列，列之间用竖线 | 分隔：
第一列 = 2~6 个字的策略标签（如：确认数量）
第二列 = 完整的中文回复建议（15~55字，像真人发 WhatsApp，可直接发送）
第三列 = 第二列对应的${langLabel}译文（同样自然口语，不要书面客服腔）
示例：确认数量|这批大概要多少个？数量定下来我就能帮你把价格算准一点。|Roughly how many pieces are you thinking? Once I have the quantity I can get you a more accurate price.
不要编号、不要 JSON、不要 markdown、不要解释，不要照抄说明文字。`;

  const cnCount = (s) => (String(s || '').match(/[\u4e00-\u9fff]/g) || []).length;
  const cleanSug = (label, zh, target) => {
    zh = String(zh || '').trim().slice(0, 300);
    target = String(target || '').trim().slice(0, 600);
    label = String(label || '').trim().replace(/^[\d.、)\s]+/, '').slice(0, 12) || '建议';
    if (cnCount(zh) < 8) return null; // 第二列必须是完整中文建议，过滤模型把英文/标签/表头写串列的情况
    if (/^(策略标签|中文回复建议|回复建议|中文建议|建议|标签|中文|译文)$/.test(zh)) return null;
    if (target && cnCount(target) >= 4) target = ''; // 译文列不能还是中文
    if (label === '建议' && cnCount(label) < 2) label = '建议';
    // 红线过滤：智能替换金额/价格表述，而不是整条丢弃（避免问价场景全部被过滤导致无建议）
    if (PRICE_RE.test(zh)) zh = zh.replace(PRICE_RE, '具体报价').replace(DEPOSIT_RE, '全款');
    if (PRICE_RE.test(target)) target = target.replace(PRICE_RE, 'a formal quote').replace(DEPOSIT_RE, 'full payment');
    zh = zh.replace(LOCATION_WORDS, 'China');
    target = target.replace(LOCATION_WORDS, 'China');
    return { zh: zh.trim(), target: target.trim(), label };
  };
  const parseSug = (raw) => {
    const out = [];
    const text = String(raw || '').replace(/```(?:json|txt)?/gi, '').trim();
    // 主格式：每行「标签|中文|译文」
    if (!/^\s*\{/.test(text)) {
      for (const line of text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
        const parts = line.replace(/^\s*(?:\d+\s*[.、)]|[-*•])\s*/, '').split(/[|｜]/).map((s) => s.trim()).filter(Boolean);
        if (parts.length < 2) continue;
        // 模型偶尔把「标签/中文/译文」列顺序写乱：取整行里最长且含足够中文的片段作为建议正文，短中文片段作标签，最长英文片段作译文
        let zhIdx = -1, bestCn = 0;
        for (let idx = 0; idx < parts.length; idx++) {
          const c = cnCount(parts[idx]);
          if (idx >= 1 && c > bestCn) { bestCn = c; zhIdx = idx; }
        }
        if (zhIdx < 0 || bestCn < 8) continue;
        const zhPart = parts[zhIdx];
        if (/^(策略标签|中文回复建议|回复建议|中文建议|建议|标签|中文|译文)$/.test(zhPart)) continue;
        let label = '';
        for (let idx = 0; idx < parts.length; idx++) {
          if (idx === zhIdx) continue;
          const c = cnCount(parts[idx]);
          if (c >= 2 && c < bestCn && parts[idx].length <= 12) { label = parts[idx]; break; }
        }
        if (!label) {
          const p0 = parts[0];
          if (p0 && cnCount(p0) < 2 && p0.length <= 12 && !/^(策略|标签|建议\d*)$/i.test(p0)) label = p0;
        }
        let targetPart = '';
        for (const p of parts) {
          if (p === zhPart || p === label) continue;
          if (cnCount(p) < 4 && p.length >= 8 && p.length > targetPart.length) targetPart = p;
        }
        const item = cleanSug(label || '建议', zhPart, targetPart);
        if (item) out.push(item);
        if (out.length >= 3) break;
      }
    }
    if (out.length) return out;
    // 兼容格式：JSON（模型偶发 JSON 输出时兜底解析）
    const j = extractJson(text);
    const list = Array.isArray(j?.suggestions) ? j.suggestions : (Array.isArray(j) ? j : []);
    for (const s of list.slice(0, 3)) { const item = cleanSug(s?.label, s?.zh, s?.target); if (item) out.push(item); }
    return out;
  };
  let out = [];
  let lastErr = '';
  let raw = '';
  try {
    raw = await chat([{ role: 'system', content: sys }, { role: 'user', content: '请给出 3 条回复建议。' }], { temperature: 0.7, maxTokens: 1000, jsonMode: false, purpose: 'chat' });
    out = parseSug(raw);
    if (!out.length) lastErr = '模型返回格式异常';
  } catch (e) { lastErr = e.message; console.warn('[suggest] 生成失败:', e.message); }
  if (!out.length) { console.warn('[suggest] 使用兜底建议:', lastErr || 'empty');
    // 兜底：模型波动/全部触发红线时，仍给出 3 条安全通用建议，保证按钮可用不报错
    const fb = [
      ['确认需求', '这批大概要多少个？款式和 logo 要求也告诉我一下，我帮你把价格算准。'],
      ['确认目的国', '你那边是发到哪个国家？我按目的地帮你把运输方案也一起算进去。'],
      ['推进款式', '如果款式还没定，我可以先推荐几款合适的；你有偏好的类型或数量告诉我，我帮你挑。'],
    ];
    out = fb.map(([label, zh]) => ({ zh, target: '', label }));
  }
  // 客户索要微信：保证至少有一条建议带微信号（译文同步给出客户语言）
  const wx = wechatIdOf(settings);
  if (wx && askedForWechat(intentText) && !out.some((s) => String(s.zh || '').includes(wx) || String(s.target || '').includes(wx))) {
    out = [{ label: '提供微信', zh: `加我微信 ${wx}，方便给你发目录和细节。`, target: wechatMsgText(lang, wx) }, ...out].slice(0, 3);
  }
  // 样品硬性规定：客户没主动要样品时，过滤掉模型建议里擅自提寄样/做样的选项
  if (!SAMPLE_ASK_RE.test(intentText)) {
    out = out.filter((s) => !SAMPLE_MENTION_RE.test(s.zh || '') && !SAMPLE_MENTION_RE.test(s.target || ''));
    if (!out.length) out = [{ label: '先问需求', zh: pickT('qualify_first', 'zh'), target: pickT('qualify_first', lang) }];
  }
  // 报价纪律：客户询价时，保证至少一条建议符合当前报价流程的中心意思
  if (quote.asked) {
    let ensure = null;
    const txt = (s) => `${s.zh || ''} ${s.target || ''}`;
    if (!quote.styleConfirmed) {
      if (!out.some((s) => QUOTE_STYLE_OK_RE.test(txt(s)))) ensure = { label: '先确认款式', zh: pickT('quote_need_style', 'zh'), target: pickT('quote_need_style', lang) };
    } else if (quote.allProvided) {
      if (!out.some((s) => quoteReadyInText(txt(s)))) ensure = { label: '准备报价单', zh: pickT('quote_ready', 'zh'), target: pickT('quote_ready', lang) };
    } else if (quote.qty > 0 && !quote.hasAddress) {
      if (!out.some((s) => QUOTE_ADDR_OK_RE.test(txt(s)) && QUOTE_FREIGHT_OK_RE.test(txt(s)) && QUOTE_WORD_OK_RE.test(txt(s)))) ensure = { label: '说明运费', zh: pickT('quote_qty_only', 'zh'), target: pickT('quote_qty_only', lang) };
    } else if (quote.qty > 0 && quote.hasAddress && !quote.hasZip) {
      if (!out.some((s) => QUOTE_ZIP_OK_RE.test(txt(s)))) ensure = { label: '补问邮编', zh: pickT('quote_need_zip', 'zh'), target: pickT('quote_need_zip', lang) };
    } else {
      if (!out.some((s) => QUOTE_QTY_OK_RE.test(txt(s)) && QUOTE_ADDR_OK_RE.test(txt(s)) && QUOTE_ZIP_OK_RE.test(txt(s)))) ensure = { label: '问齐报价信息', zh: pickT('quote_ask', 'zh'), target: pickT('quote_ask', lang) };
    }
    if (ensure) out = [ensure, ...out].slice(0, 3);
  }
  // 销售纪律：需求未清晰且未反复索要时，过滤掉模型擅自给出的官网链接建议，并补一条“先了解需求”
  if (!policy.canShare) {
    const before = out.length;
    out = out.filter((s) => !hasOfficialLink(s.zh, links.base, links) && !hasOfficialLink(s.target, links.base, links));
    if (out.length < before || wantsCatSug) {
      const q = { label: '先问需求', zh: pickT('qualify_first', 'zh'), target: pickT('qualify_first', lang) };
      out = out.length ? out.slice(0, 2).concat([q]) : [q];
    }
  } else if (policy.autoLink && !quote.asked) {
    // 需求已清晰（或客户已反复索要）：客户本轮主动要资料时，保证至少一条建议带真实链接（只给最相关内容）
    const lacksLink = !out.some((s) => hasOfficialLink(s.zh, links.base, links) || hasOfficialLink(s.target, links.base, links));
    if (lacksLink) {
      const useProduct = policy.qualified && matchedSug[0]?.url;
      if (useProduct) {
        const zhProd = productLinkText('zh', matchedSug, links).replace(/\n/g, ' ');
        const tgProd = productLinkText(lang, matchedSug, links).replace(/\n/g, ' ');
        out = [{ label: '推荐产品链接', zh: zhProd, target: tgProd }, ...out].slice(0, 3);
      } else {
        const zhLink = catalogLinkText('zh', links, matchedSug).replace(/\n/g, ' ');
        const tgLink = catalogLinkText(lang, links, matchedSug).replace(/\n/g, ' ');
        out = [{ label: '发目录链接', zh: zhLink, target: tgLink }, ...out].slice(0, 3);
      }
    }
  }
  return { lang, suggestions: out.slice(0, 3), model: settingSpec('chat') };
}

function langNameSafe(code) {
  const map = { en: 'English', es: 'Spanish', fr: 'French', ar: 'Arabic', ru: 'Russian', pt: 'Portuguese', de: 'German', it: 'Italian', tr: 'Turkish', id: 'Indonesian', vi: 'Vietnamese', th: 'Thai', zh: 'Chinese' };
  return map[String(code || 'en').toLowerCase()] || 'English';
}