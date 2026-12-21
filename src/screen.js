// 初筛大脑 + 全自动成交业务员：提示词构建 → 调 LLM → 多条拟人回复 → 槽位/资料自动更新 → 红线过滤 → 发送/跟进
import { config } from './config.js';
import * as db from './db.js';
import { chat, extractJson, translateToLang } from './llm.js';
import { settingSpec } from './models.js';
import { buildKbContext, categoryDigest, loadKb, findMatchingProducts, siteLinks, wantsCatalogOrDesign, buildSalesPlaybookContext, getProductBySlug, findProductBySkuExact, extractExplicitSkus } from './kb.js';
import { formatTurnImageRecognitionForPrompt, collectTurnImageRecognitions, collectConversationImageRecognitions, summarizeImageRecognitions, turnImageBrief, recognizedProductViews } from './vision.js';
import { ssePublish } from './realtime.js';
import { analyzeFollowupIntent, lastCustomerTurnTexts, effectiveMinIdleMs, FOLLOWUP_LIMITS } from './followup.js';

// 出站语言：AI 自动回复/跟进/建议永远不使用中文（中文只允许人工点「直接发送」原样发出）
const NON_ZH_LANGS = new Set(['en', 'es', 'fr', 'ar', 'ru', 'pt', 'de', 'it', 'tr', 'id', 'vi', 'th', 'fa', 'ur', 'nl', 'pl', 'ja', 'ko']);
export function customerOutLang(contact, parsedLang = '', history = []) {
  for (const cand of [parsedLang, contact?.lang]) {
    const l = String(cand || '').toLowerCase().trim().slice(0, 2);
    if (NON_ZH_LANGS.has(l)) return l;
  }
  // 联系人语言被误写成 zh 或缺失时：从最近客户原文推断非中文语言，推断不出统一用英语
  const rows = [...(history || [])].reverse().filter((m) => m && m.dir === 'in' && m.text);
  for (const m of rows.slice(0, 8)) {
    const t = String(m.text || '');
    if (/\p{Script=Cyrillic}/u.test(t)) return 'ru';
    if (/\p{Script=Arabic}/u.test(t)) return 'ar';
    if (/[ñ¿¡]|\b(el|la|los|las|precio|cuánto|necesito|hola|gracias)\b/i.test(t)) return 'es';
    if (/[ãõç]|\b(você|não|preço|olá|obrigado)\b/i.test(t)) return 'pt';
    if (/[äöüß]|\b(preis|kaufen|ich|bitte|danke)\b/i.test(t)) return 'de';
  }
  return 'en';
}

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
    en: "Sure! What kind of bags are you looking for, and roughly how many pieces do you need? I'll pick a few styles that fit for you.",
    es: '¡Claro! ¿Qué tipo de bolsos buscas y qué cantidad aproximada necesitas? Te elijo algunos estilos que encajen contigo.',
    fr: 'Bien sûr ! Quel type de sacs recherchez-vous, et environ quelle quantité vous faut-il ? Je vous sélectionne quelques modèles adaptés.',
    ar: 'بالتأكيد! ما نوع الحقائب التي تبحث عنها، وكم الكمية التقريبية التي تحتاجها؟ سأختار لك بضعة موديلات مناسبة.',
    ru: 'Конечно! Какие сумки вам нужны и какой примерный объём? Я подберу несколько подходящих моделей.',
    pt: 'Claro! Que tipo de bolsas você procura e qual quantidade aproximada precisa? Eu seleciono alguns estilos que combinam com você.',
    de: 'Klar! Welche Taschenart suchen Sie und wie viele Stück etwa? Ich suche Ihnen ein paar passende Modelle heraus.',
    it: 'Certo! Che tipo di borse cerchi e circa che quantità ti serve? Ti seleziono un paio di modelli adatti.',
    tr: 'Tabii! Ne tür çantalar arıyorsunuz ve yaklaşık kaç adet lazım? Size uygun birkaç model seçeyim.',
    id: 'Tentu! Anda cari jenis tas apa dan perkiraan butuh berapa pcs? Saya pilihkan beberapa model yang cocok.',
    vi: 'Chắc chắn! Bạn đang tìm loại túi nào và cần khoảng bao nhiêu chiếc? Tôi sẽ chọn vài mẫu phù hợp cho bạn.',
    th: 'ได้เลยครับ คุณกำลังหากระเป๋าประเภทไหน และต้องการประมาณกี่ใบ? เดี๋ยวผมเลือกรุ่นที่เหมาะให้ครับ',
    zh: '可以呀！你主要想找哪类包、大概要多少个？我帮你挑几款合适的。',
  },
  ask_need_known_cat: {
    en: "Got it! Roughly how many pieces are you thinking, and do you need a custom logo or packaging? I'll pick a few styles that fit.",
    es: '¡Entendido! ¿Aproximadamente cuántas piezas necesitas y necesitas logo o empaque personalizado? Te elijo algunos estilos que encajen.',
    fr: "C'est noté ! Combien de pièces environ, et avez-vous besoin d'un logo ou d'un emballage personnalisé ? Je vous sélectionne quelques modèles adaptés.",
    ar: 'تمام! كم عدد القطع التقريبي الذي تفكر فيه، وهل تحتاج شعاراً أو تغليفاً مخصصاً؟ سأختار لك بعض الموديلات المناسبة.',
    ru: 'Понял! Сколько примерно штук вам нужно и нужен ли собственный логотип или упаковка? Я подберу несколько подходящих моделей.',
    pt: 'Entendi! Mais ou menos quantas peças você precisa e precisa de logotipo ou embalagem personalizada? Eu seleciono alguns estilos que combinam.',
    de: 'Verstanden! Wie viele Stück etwa und brauchen Sie ein eigenes Logo oder eine individuelle Verpackung? Ich suche Ihnen ein paar passende Modelle heraus.',
    it: 'Capito! Circa quante pezzi ti servono e ti serve un logo o una confezione personalizzata? Ti seleziono un paio di modelli adatti.',
    tr: 'Anladım! Yaklaşık kaç adet düşünüyorsunuz, özel logo veya ambalaj gerekiyor mu? Size uygun birkaç model seçeyim.',
    id: 'Baik! Perkiraan butuh berapa pcs, dan perlu logo atau kemasan khusus? Saya pilihkan beberapa model yang cocok.',
    vi: 'Đã rõ! Bạn dự định khoảng bao nhiêu chiếc, và có cần logo hay bao bì riêng không? Tôi sẽ chọn vài mẫu phù hợp.',
    th: 'รับทราบครับ คิดว่าประมาณกี่ใบ และต้องการโลโก้หรือบรรจุภัณฑ์เฉพาะหรือไม่? เดี๋ยวผมเลือกรุ่นที่เหมาะให้ครับ',
    zh: '明白！你大概要多少个，需要定制 logo 或包装吗？我帮你挑几款合适的。',
    default: "Got it! Roughly how many pieces are you thinking, and do you need a custom logo or packaging? I'll pick a few styles that fit.",
  },
  moq_ok: {
    en: 'Got it — that quantity works well for us. Which styles are you leaning toward?',
    es: 'Entendido, esa cantidad nos funciona bien. ¿Qué estilos te interesan más?',
    fr: "C'est noté — cette quantité nous convient très bien. Quels styles vous intéressent le plus ?",
    ar: 'تمام، هذه الكمية مناسبة لنا. ما الموديلات التي تميل إليها؟',
    ru: 'Понял, такой объём нам подходит. Какие модели вам интересны?',
    pt: 'Entendi — essa quantidade funciona bem para nós. Quais estilos você prefere?',
    de: 'Verstanden — diese Menge passt gut zu uns. Welche Modelle interessieren Sie am meisten?',
    it: 'Capito — questa quantità va benissimo per noi. Quali modelli ti interessano di più?',
    tr: 'Anladım — bu adet bizim için uygun. Hangi modellere yönelmek istersiniz?',
    id: 'Baik — jumlah itu cocok untuk kami. Model mana yang Anda minati?',
    vi: 'Đã rõ — số lượng đó phù hợp với chúng tôi. Bạn đang nghiêng về mẫu nào?',
    th: 'รับทราบครับ จำนวนนี้เหมาะกับเรา คุณสนใจรุ่นไหนเป็นพิเศษ?',
    zh: '明白，这个数量没问题。你更偏向哪几款？',
    default: 'Got it — that quantity works well for us. Which styles are you leaning toward?',
  },
  sample_ok: {
    en: "Sure — samples are charged (sample fee plus shipping). Which style would you like to sample? I'll confirm the sample fee and shipping details with you.",
    es: 'Claro — las muestras son de pago (costo de muestra más envío). ¿Qué estilo le gustaría ver en muestra? Le confirmo el costo y los detalles de envío.',
    fr: "Bien sûr — les échantillons sont payants (frais d'échantillon plus expédition). Quel style souhaitez-vous en échantillon ? Je confirme le coût et les détails d'envoi avec vous.",
    ar: 'بالتأكيد — العينات مدفوعة (ثمن العينة إضافة إلى الشحن). أي موديل تريد عيّنة منه؟ سأؤكد لك السعر وتفاصيل الشحن.',
    ru: 'Конечно — образцы платные (стоимость образца плюс доставка). Какую модель хотите получить образцом? Я уточню стоимость и детали доставки.',
    pt: 'Claro — as amostras são pagas (valor da amostra mais frete). Qual estilo você gostaria de receber como amostra? Vou confirmar o custo e os detalhes do envio.',
    de: 'Klar — Muster sind kostenpflichtig (Musterpreis plus Versand). Welches Modell möchten Sie als Muster? Ich bestätige Ihnen Musterpreis und Versanddetails.',
    it: 'Certo — i campioni sono a pagamento (costo del campione più spedizione). Quale modello vorresti come campione? Ti confermo costo e dettagli di spedizione.',
    tr: 'Tabii — numuneler ücretlidir (numune bedeli artı kargo). Hangi modeli numune olarak istersiniz? Numune ücretini ve kargo detaylarını teyit edeyim.',
    id: 'Tentu — sampel berbayar (biaya sampel plus pengiriman). Model mana yang ingin Anda minta sampelnya? Saya akan konfirmasi biaya dan detail pengirimannya.',
    vi: 'Chắc chắn rồi — mẫu là có phí (phí mẫu cộng phí vận chuyển). Bạn muốn mẫu mẫu nào? Tôi sẽ xác nhận chi phí và chi tiết vận chuyển với bạn.',
    th: 'ได้เลยครับ ตัวอย่างมีค่าใช้จ่าย (ค่าตัวอย่างบวกค่าขนส่ง) คุณอยากขอดูตัวอย่างรุ่นไหนครับ เดี๋ยวผมยืนยันค่าใช้จ่ายและรายละเอียดการจัดส่งให้',
    zh: '可以的，样品是收费的（样品费加运费），具体费用和寄送细节我跟你确认一下。你想先看哪一款？',
    default: "Sure — samples are charged (sample fee plus shipping). Which style would you like to sample? I'll confirm the sample fee and shipping details with you.",
  },
  ack_fresh: {
    en: "Thanks — let me check this for you and I'll get back to you shortly.",
    es: 'Gracias — déjeme revisarlo y le respondo en breve.',
    fr: 'Merci — je vérifie cela pour vous et je reviens vers vous rapidement.',
    ar: 'شكراً — دعني أراجع هذا لك وسأعود إليك قريباً.',
    ru: 'Спасибо — я проверю это для вас и скоро вернусь с ответом.',
    pt: 'Obrigado — vou verificar isso para você e já volto em breve.',
    de: 'Danke — ich prüfe das für Sie und melde mich gleich bei Ihnen.',
    it: 'Grazie — controllo subito per te e ti rispondo a breve.',
    tr: 'Teşekkürler — hemen sizin için bakıp kısa süre içinde döneceğim.',
    id: 'Terima kasih — saya cek dulu untuk Anda dan segera kabari.',
    vi: 'Cảm ơn bạn — để tôi kiểm tra giúp bạn rồi phản hồi ngay nhé.',
    th: 'ขอบคุณครับ เดี๋ยวผมตรวจสอบให้แล้วรีบกลับมาตอบครับ',
    zh: '谢谢，我帮你确认一下，稍后回你。',
    default: "Thanks — let me check this for you and I'll get back to you shortly.",
  },
  images_received: {
    en: "Got it — I've received all the styles you sent. I'll check them for you. Let me know if you have any color or logo requirements.",
    es: 'Entendido — he recibido todos los estilos que envió. Los revisaré para usted. Avíseme si tiene algún requisito de color o logo.',
    fr: 'C’est noté — j’ai bien reçu tous les modèles que vous avez envoyés. Je vais les vérifier pour vous. Dites-moi si vous avez des préférences de couleur ou de logo.',
    ar: 'تمام — استلمت جميع الموديلات التي أرسلتها. سأراجعها لك. أخبرني إذا كانت لديك أي متطلبات للألوان أو الشعار.',
    ru: 'Понял — я получил все модели, которые вы отправили. Я проверю их для вас. Сообщите, если есть пожелания по цвету или логотипу.',
    pt: 'Entendi — recebi todos os estilos que você enviou. Vou verificar para você. Me avise se tiver algum requisito de cor ou logotipo.',
    de: 'Verstanden — ich habe alle von Ihnen gesendeten Modelle erhalten. Ich prüfe sie für Sie. Lassen Sie mich wissen, wenn Sie Wünsche zu Farbe oder Logo haben.',
    it: 'Capito — ho ricevuto tutti i modelli che hai inviato. Li controllo per te. Fammi sapere se hai requisiti di colore o logo.',
    tr: 'Anladım — gönderdiğiniz tüm modelleri aldım. Sizin için kontrol edeceğim. Renk veya logo ile ilgili bir isteğiniz varsa bana bildirin.',
    id: 'Baik — semua model yang Anda kirim sudah saya terima. Akan saya cek untuk Anda. Beri tahu saya jika ada permintaan warna atau logo.',
    vi: 'Đã rõ — tôi đã nhận tất cả mẫu bạn gửi. Tôi sẽ kiểm tra giúp bạn. Hãy cho tôi biết nếu bạn có yêu cầu về màu sắc hoặc logo.',
    th: 'รับทราบครับ ผมได้รับทุกรุ่นที่คุณส่งมาแล้ว เดี๋ยวผมตรวจสอบให้ครับ แจ้งได้เลยหากมีข้อกำหนดเรื่องสีหรือโลโก้',
    zh: '收到，您发的款式图片我都看到了，我帮您核对一下。颜色或 logo 有要求可以告诉我。',
    default: "Got it — I've received all the styles you sent. I'll check them for you. Let me know if you have any color or logo requirements.",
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
  quote_reason_qty: {
    en: "I understand you'd like a price first — fair enough. The unit price depends on order quantity, and freight depends on the delivery address and postal code — that's why I ask. Tell me the quantity you have in mind and I'll give you a rough ex-factory reference first; the rest can follow.",
    es: 'Entiendo que quieras primero un precio, es razonable. El precio unitario depende de la cantidad y el flete de la dirección de entrega y el código postal; por eso lo pregunto. Dime la cantidad que tienes en mente y te doy primero una referencia aproximada de fábrica; el resto puede venir después.',
    fr: "Je comprends que vous vouliez d'abord un prix, c'est normal. Le prix unitaire dépend de la quantité, et le fret de l'adresse de livraison et du code postal — c'est pour cela que je demande. Dites-moi la quantité envisagée et je vous donne d'abord une référence indicative départ usine ; le reste peut suivre.",
    ar: 'أتفهم أنك تريد السعر أولاً، هذا منطقي. سعر الوحدة يعتمد على الكمية، والشحن يعتمد على عنوان التسليم والرمز البريدي؛ لهذا أسأل. أخبرني بالكمية التي تفكر بها وسأعطيك أولاً مرجعاً تقريبياً من المصنع، والباقي يمكن أن يأتي لاحقاً.',
    ru: 'Понимаю, вы хотите сначала цену — это нормально. Цена за штуку зависит от объёма, а доставка — от адреса и почтового индекса, поэтому я и спрашиваю. Скажите примерное количество, и я сначала дам ориентировочную цену с завода, остальное можно прислать позже.',
    pt: 'Entendo que você queira um preço primeiro — faz sentido. O preço unitário depende da quantidade, e o frete do endereço de entrega e CEP/código postal — é por isso que pergunto. Me diga a quantidade que pretende e eu passo primeiro uma referência aproximada de fábrica; o resto pode vir depois.',
    de: 'Ich verstehe, dass Sie zuerst einen Preis möchten — das ist fair. Der Stückpreis hängt von der Menge ab und die Fracht von Lieferadresse und Postleitzahl — deshalb frage ich. Nennen Sie mir die gewünschte Menge, dann gebe ich Ihnen zuerst einen groben Ab-Werk-Richtwert; den Rest können Sie später schicken.',
    it: 'Capisco che tu voglia prima un prezzo — è giusto. Il prezzo unitario dipende dalla quantità e il trasporto dall’indirizzo di consegna e dal codice postale: per questo chiedo. Dimmi la quantità che hai in mente e ti do prima un riferimento indicativo franco fabbrica; il resto può arrivare dopo.',
    tr: 'Önce fiyat görmek istemenizi anlıyorum — haklısınız. Birim fiyat sipariş adedine, nakliye ise teslimat adresi ve posta koduna bağlı; bu yüzden soruyorum. Düşündüğünüz adedi söyleyin, önce yaklaşık fabrika çıkışı bir referans vereyim; gerisini sonra iletebilirsiniz.',
    id: 'Saya paham Anda ingin melihat harga dulu — wajar. Harga satuan bergantung pada jumlah pesanan, dan ongkos kirim bergantung pada alamat pengiriman dan kode pos — itu sebabnya saya tanya. Sebutkan perkiraan jumlahnya, saya beri dulu gambaran harga ex-pabrik; sisanya bisa menyusul.',
    vi: 'Tôi hiểu bạn muốn xem giá trước — điều đó hợp lý. Giá đơn vị phụ thuộc số lượng, còn phí vận chuyển phụ thuộc địa chỉ giao hàng và mã bưu chính — vì vậy tôi mới hỏi. Cho tôi biết số lượng dự kiến, tôi sẽ báo trước giá tham khảo xuất xưởng; phần còn lại có thể gửi sau.',
    th: 'ผมเข้าใจว่าคุณอยากเห็นราคาก่อน ซึ่งสมเหตุสมผล ราคาต่อหน่วยขึ้นกับจำนวนสั่งซื้อ และค่าขนส่งขึ้นกับที่อยู่จัดส่งกับรหัสไปรษณีย์ จึงต้องถามก่อน บอกจำนวนที่คิดไว้มา ผมจะให้ราคาอ้างอิงโรงงานคร่าว ๆ ก่อน ส่วนที่เหลือค่อยส่งตามมาทีหลังได้',
    zh: '我理解你想先知道价格，这很正常。单价取决于订购数量，运费取决于邮寄地址和邮编，所以我才会问这些。你先告诉我大概要多少个，我可以先给你一个出厂参考价；其他信息之后补也可以。',
    default: "I understand you'd like a price first — fair enough. The unit price depends on order quantity, and freight depends on the delivery address and postal code — that's why I ask. Tell me the quantity you have in mind and I'll give you a rough ex-factory reference first; the rest can follow.",
  },
  quote_reason_cny: {
    en: "Sure, I can prepare it in CNY. I just don't want to give you a wrong price: the unit price changes with quantity, and shipping to your area depends on the delivery address and postal code. Share the quantity first and I'll give you a rough CNY ex-factory reference; your agent can send the address and postal code later.",
    es: 'Claro, puedo prepararlo en CNY. Solo no quiero darle un precio equivocado: el precio unitario cambia con la cantidad y el envío a su zona depende de la dirección y el código postal. Dígame primero la cantidad y le doy una referencia aproximada de fábrica en CNY; su agente puede enviar la dirección y el código postal después.',
    fr: "Bien sûr, je peux le préparer en CNY. Je ne veux simplement pas vous donner un prix erroné : le prix unitaire change selon la quantité et l'expédition vers votre région dépend de l'adresse et du code postal. Donnez-moi d'abord la quantité et je vous donne une référence indicative départ usine en CNY ; votre agent pourra envoyer l'adresse et le code postal ensuite.",
    ar: 'بالتأكيد، يمكنني تحضيره باليوان الصيني (CNY). لا أريد فقط إعطاءك سعراً خاطئاً: سعر الوحدة يتغير حسب الكمية، والشحن إلى منطقتك يعتمد على عنوان التسليم والرمز البريدي. أرسل الكمية أولاً وسأعطيك سعراً تقريبياً من المصنع باليوان، ويمكن لوكيلك إرسال العنوان والرمز البريدي لاحقاً.',
    ru: 'Конечно, могу подготовить в юанях (CNY). Просто не хочу назвать неверную цену: цена за штуку зависит от объёма, а доставка в ваш регион — от адреса и почтового индекса. Сначала укажите количество, и я дам ориентировочную цену с завода в CNY; адрес и индекс ваш агент сможет прислать позже.',
    pt: 'Claro, posso preparar em CNY. Só não quero dar um preço errado: o preço unitário muda com a quantidade, e o frete para sua região depende do endereço e do CEP/código postal. Informe primeiro a quantidade e eu passo uma referência aproximada de fábrica em CNY; seu agente pode enviar o endereço e o código postal depois.',
    de: 'Klar, ich kann es in CNY vorbereiten. Ich möchte Ihnen nur keinen falschen Preis nennen: Der Stückpreis ändert sich mit der Menge, und der Versand in Ihre Region hängt von Adresse und Postleitzahl ab. Nennen Sie zuerst die Menge, dann gebe ich Ihnen einen groben Ab-Werk-Richtwert in CNY; Adresse und Postleitzahl kann Ihr Agent später schicken.',
    it: 'Certo, posso prepararlo in CNY. È che non voglio darti un prezzo sbagliato: il prezzo unitario cambia con la quantità e la spedizione nella tua zona dipende da indirizzo e codice postale. Dimmi prima la quantità e ti do un riferimento indicativo franco fabbrica in CNY; il tuo agente potrà inviare indirizzo e codice postale dopo.',
    tr: 'Tabii, CNY olarak hazırlayabilirim. Sadece yanlış bir fiyat vermek istemiyorum: birim fiyat adede göre değişir, bölgenize nakliye ise teslimat adresi ve posta koduna bağlıdır. Önce adedi paylaşın, CNY cinsinden yaklaşık fabrika çıkışı referans vereyim; adres ve posta kodunu acenteniz sonra gönderebilir.',
    id: 'Tentu, saya bisa siapkan dalam CNY. Saya hanya tidak ingin memberi harga yang salah: harga satuan berubah sesuai jumlah, dan ongkir ke wilayah Anda bergantung pada alamat serta kode pos. Sebutkan jumlahnya dulu, nanti saya beri perkiraan ex-pabrik dalam CNY; alamat dan kode pos bisa dikirim agen Anda belakangan.',
    vi: 'Được, tôi có thể chuẩn bị bằng CNY. Tôi chỉ không muốn báo sai giá: giá đơn vị thay đổi theo số lượng, còn phí vận chuyển đến khu vực của bạn phụ thuộc địa chỉ và mã bưu chính. Cho tôi số lượng trước, tôi sẽ báo giá tham khảo xuất xưởng bằng CNY; địa chỉ và mã bưu chính đại lý của bạn có thể gửi sau.',
    th: 'ได้ครับ ผมทำเป็นเงินหยวน (CNY) ได้ แต่ไม่อยากบอกราคาผิด: ราคาต่อหน่วยเปลี่ยนตามจำนวน และค่าขนส่งไปพื้นที่ของคุณขึ้นกับที่อยู่กับรหัสไปรษณีย์ บอกจำนวนมาก่อน ผมจะให้ราคาอ้างอิงโรงงานคร่าว ๆ เป็น CNY ส่วนที่อยู่กับรหัสไปรษณีย์ให้เอเย่นต์ส่งมาตามหลังได้',
    zh: '可以，我可以按人民币 CNY 报价。只是不想给你报错价：单价随数量变化，运费到你的地区取决于邮寄地址和邮编。你先告诉我订购数量，我先给你大概的 CNY 出厂参考价；地址和邮编可以稍后由你的代理发我。',
    default: "Sure, I can prepare it in CNY. I just don't want to give you a wrong price: the unit price changes with quantity, and shipping to your area depends on the delivery address and postal code. Share the quantity first and I'll give you a rough CNY ex-factory reference; your agent can send the address and postal code later.",
  },
  quote_reason_repeat: {
    en: "I hear you — let me explain it another way. Without the quantity I can only guess the unit price, and without the address and postal code I can't calculate the freight, so a number now could mislead you. Tell me the quantity first and I'll give you a rough CNY ex-factory reference right away; we'll finalize the full quotation once your agent shares the delivery details.",
    es: 'Le entiendo — se lo explico de otra forma. Sin la cantidad solo puedo adivinar el precio unitario, y sin la dirección y el código postal no puedo calcular el flete; darle un número ahora podría confundirle. Dígame primero la cantidad y le doy enseguida una referencia aproximada de fábrica en CNY; cerramos la cotización completa cuando su agente envíe los datos de entrega.',
    fr: "Je vous entends — je vous l'explique autrement. Sans la quantité, je ne peux qu'estimer le prix unitaire, et sans l'adresse ni le code postal, je ne peux pas calculer le fret ; un chiffre maintenant pourrait vous induire en erreur. Dites-moi d'abord la quantité et je vous donne tout de suite une référence indicative départ usine en CNY ; nous finaliserons le devis complet quand votre agent enverra les détails de livraison.",
    ar: 'أسمعك — دعني أوضح لك بطريقة أخرى. بدون الكمية لا أستطيع إلا تخمين سعر الوحدة، وبدون العنوان والرمز البريدي لا أستطيع حساب الشحن؛ رقم الآن قد يضللك. أخبرني بالكمية أولاً وسأعطيك فوراً سعراً تقريبياً من المصنع باليوان، وننهي عرض السعر الكامل عندما يرسل وكيلك تفاصيل التسليم.',
    ru: 'Понимаю вас — объясню иначе. Без количества я могу лишь угадать цену за штуку, а без адреса и индекса не могу рассчитать доставку; названная сейчас цифра может ввести в заблуждение. Скажите сначала количество, и я сразу дам ориентировочную цену с завода в CNY; полное предложение подготовим, когда ваш агент пришлёт данные доставки.',
    pt: 'Entendo — deixa eu explicar de outro jeito. Sem a quantidade eu só chuto o preço unitário, e sem o endereço e o código postal não consigo calcular o frete; passar um número agora poderia confundir você. Informe primeiro a quantidade e eu já passo uma referência aproximada de fábrica em CNY; fechamos a cotação completa quando seu agente enviar os dados de entrega.',
    de: 'Ich verstehe Sie — ich erkläre es anders. Ohne Menge kann ich den Stückpreis nur schätzen, und ohne Adresse und Postleitzahl kann ich die Fracht nicht berechnen; eine Zahl jetzt könnte Sie in die Irre führen. Nennen Sie zuerst die Menge, dann gebe ich Ihnen sofort einen groben Ab-Werk-Richtwert in CNY; das vollständige Angebot machen wir fertig, sobald Ihr Agent die Lieferdaten schickt.',
    it: 'Capisco — te lo spiego in un altro modo. Senza la quantità posso solo stimare il prezzo unitario, e senza indirizzo e codice postale non posso calcolare il trasporto; darti un numero adesso potrebbe fuorviarti. Dimmi prima la quantità e ti do subito un riferimento indicativo franco fabbrica in CNY; finalizziamo il preventivo completo quando il tuo agente invierà i dati di consegna.',
    tr: 'Anlıyorum — başka türlü açıklayayım. Adet olmadan birim fiyatı ancak tahmin edebilirim; adres ve posta kodu olmadan da nakliyeyi hesaplayamam, şimdi bir rakam vermem sizi yanıltabilir. Önce adedi söyleyin, hemen CNY cinsinden yaklaşık fabrika çıkışı referans vereyim; acenteniz teslimat bilgilerini gönderince tam teklifi hazırlarız.',
    id: 'Saya mengerti — biar saya jelaskan dengan cara lain. Tanpa jumlah saya hanya bisa menebak harga satuan, dan tanpa alamat serta kode pos saya tidak bisa menghitung ongkir; memberi angka sekarang malah bisa menyesatkan Anda. Sebutkan jumlahnya dulu, saya langsung beri gambaran ex-pabrik dalam CNY; penawaran lengkap kita selesaikan setelah agen Anda mengirim detail pengiriman.',
    vi: 'Tôi hiểu — để tôi giải thích theo cách khác. Không có số lượng tôi chỉ có thể đoán giá đơn vị, không có địa chỉ và mã bưu chính tôi không tính được phí vận chuyển; báo một con số lúc này dễ làm bạn hiểu nhầm. Cho tôi số lượng trước, tôi sẽ báo ngay giá tham khảo xuất xưởng bằng CNY; khi đại lý của bạn gửi thông tin giao hàng, chúng ta sẽ chốt báo giá đầy đủ.',
    th: 'ผมเข้าใจครับ ขออธิบายอีกแบบหนึ่ง หากไม่มีจำนวน ผมได้แค่เดาราคาต่อหน่วย และหากไม่มีที่อยู่กับรหัสไปรษณีย์ ผมคำนวณค่าขนส่งไม่ได้ การให้ตัวเลขตอนนี้อาจทำให้เข้าใจผิดได้ บอกจำนวนมาก่อน ผมจะให้ราคาอ้างอิงโรงงานคร่าว ๆ เป็น CNY ทันที พอเอเย่นต์ของคุณส่งข้อมูลจัดส่งมา เราจะทำใบเสนอราคาฉบับเต็มให้ครับ',
    zh: '我明白你的意思，我换个方式解释：没有数量我只能估单价，没有地址和邮编就算不出运费，现在随便报个数反而容易误导你。你先告诉我数量，我马上给你一个大概的 CNY 出厂参考价；等你的代理把收货信息发来，我们再出完整报价单。',
    default: "I hear you — let me explain it another way. Without the quantity I can only guess the unit price, and without the address and postal code I can't calculate the freight, so a number now could mislead you. Tell me the quantity first and I'll give you a rough CNY ex-factory reference right away; we'll finalize the full quotation once your agent shares the delivery details.",
  },
  quote_reason_addr: {
    en: "Thanks, the quantity is clear. To quote the real price I still need the delivery address and postal code — freight varies a lot by area, and I don't want to give you a misleading number. I can first give you a rough ex-factory unit price (excluding freight, subject to change), then prepare the full quotation once I have the address details.",
    es: 'Gracias, la cantidad está clara. Para cotizar el precio real aún necesito la dirección de entrega y el código postal: el flete varía mucho según la zona y no quiero darle un número engañoso. Primero puedo darle un precio unitario aproximado de fábrica (sin flete, sujeto a cambios) y luego preparar la cotización completa con la dirección.',
    fr: "Merci, la quantité est claire. Pour chiffrer le vrai prix, il me faut encore l'adresse de livraison et le code postal : le fret varie beaucoup selon la zone et je ne veux pas vous donner un chiffre trompeur. Je peux d'abord vous donner un prix unitaire indicatif départ usine (hors fret, susceptible de changer), puis préparer le devis complet avec l'adresse.",
    ar: 'شكراً، الكمية واضحة. لأعطيك السعر الحقيقي أحتاج عنوان التسليم والرمز البريدي: تكلفة الشحن تختلف كثيراً حسب المنطقة ولا أريد أن أعطيك رقماً مضللاً. يمكنني أولاً إعطاؤك سعر وحدة تقريبي من المصنع (بدون شحن وقابل للتغيير)، ثم إعداد عرض السعر الكامل بعد معرفة العنوان.',
    ru: 'Спасибо, количество понятно. Для реальной цены мне всё ещё нужны адрес доставки и почтовый индекс: доставка сильно зависит от района, и я не хочу назвать вводную цифру. Сначала могу дать ориентировочную цену за штуку с завода (без доставки, может измениться), а затем подготовить полное предложение, получив адрес.',
    pt: 'Obrigado, a quantidade está clara. Para cotar o preço real ainda preciso do endereço de entrega e do CEP/código postal — o frete varia muito por região e não quero passar um número enganoso. Posso primeiro passar um preço unitário aproximado de fábrica (sem frete, sujeito a alteração) e depois preparar a cotação completa com o endereço.',
    de: 'Danke, die Menge ist klar. Für den echten Preis brauche ich noch Lieferadresse und Postleitzahl — die Fracht variiert stark je nach Region, und ich möchte Ihnen keine irreführende Zahl nennen. Ich kann Ihnen zunächst einen groben Ab-Werk-Stückpreis nennen (ohne Fracht, Änderungen vorbehalten) und dann mit der Adresse das vollständige Angebot vorbereiten.',
    it: 'Grazie, la quantità è chiara. Per quotare il prezzo reale mi servono ancora indirizzo di consegna e codice postale: il trasporto varia molto per zona e non voglio darti un numero fuorviante. Posso darti prima un prezzo unitario indicativo franco fabbrica (escluso trasporto, salvo modifiche), poi preparare il preventivo completo con l’indirizzo.',
    tr: 'Teşekkürler, adet net. Gerçek fiyatı vermek için hâlâ teslimat adresi ve posta koduna ihtiyacım var — nakliye bölgeye göre çok değişir ve sizi yanıltacak bir rakam vermek istemem. Önce yaklaşık fabrika çıkışı birim fiyat verebilirim (nakliye hariç, değişebilir), ardından adresle tam teklifi hazırlarım.',
    id: 'Terima kasih, jumlahnya sudah jelas. Untuk harga sebenarnya saya masih perlu alamat pengiriman dan kode pos — ongkir sangat berbeda per wilayah dan saya tidak ingin memberi angka yang menyesatkan. Saya bisa beri dulu perkiraan harga satuan ex-pabrik (tanpa ongkir, dapat berubah), lalu menyiapkan penawaran lengkap setelah ada alamat.',
    vi: 'Cảm ơn, số lượng đã rõ. Để báo giá thật tôi vẫn cần địa chỉ giao hàng và mã bưu chính — phí vận chuyển khác nhau rất nhiều theo khu vực và tôi không muốn báo con số gây hiểu nhầm. Tôi có thể báo trước giá đơn vị tham khảo xuất xưởng (chưa gồm vận chuyển, có thể thay đổi), rồi làm báo giá đầy đủ khi có địa chỉ.',
    th: 'ขอบคุณครับ จำนวนชัดเจนแล้ว แต่เพื่อบอกราคาจริง ผมยังต้องใช้ที่อยู่จัดส่งกับรหัสไปรษณีย์ เพราะค่าขนส่งต่างกันมากตามพื้นที่ และไม่อยากให้ตัวเลขที่ทำให้เข้าใจผิด ผมขอบอกราคาต่อหน่วยอ้างอิงโรงงานคร่าว ๆ ก่อน (ไม่รวมค่าขนส่ง อาจเปลี่ยนแปลงได้) แล้วค่อยทำใบเสนอราคาเต็มเมื่อได้ที่อยู่ครับ',
    zh: '谢谢，数量清楚了。要报真实价格我还需要收货地址和邮编——不同地区运费差很多，我不想给你一个误导性的数字。我可以先给你大概的出厂参考单价（不含运费，会浮动），拿到地址后再出完整报价单。',
    default: "Thanks, the quantity is clear. To quote the real price I still need the delivery address and postal code — freight varies a lot by area, and I don't want to give you a misleading number. I can first give you a rough ex-factory unit price (excluding freight, subject to change), then prepare the full quotation once I have the address details.",
  },
  quote_reason_zip: {
    en: "Thanks — quantity and address are noted. The postal code is the last piece I need to estimate the shipping accurately for your area; could you send just the postal code? Then I'll prepare the quotation.",
    es: 'Gracias — cantidad y dirección anotadas. Solo falta el código postal para estimar bien el envío a su zona; ¿me lo envía? Con eso preparo la cotización.',
    fr: "Merci — quantité et adresse notées. Il ne manque que le code postal pour estimer précisément l'expédition vers votre zone ; pouvez-vous me l'envoyer ? Je prépare ensuite le devis.",
    ar: 'شكراً — الكمية والعنوان وصلاني. يتبقى فقط الرمز البريدي لتقدير الشحن إلى منطقتك بدقة؛ هل يمكنك إرساله؟ بعده أعد لك عرض السعر.',
    ru: 'Спасибо — количество и адрес записал. Остался только почтовый индекс, чтобы точно оценить доставку в ваш район; пришлите его, и я подготовлю предложение.',
    pt: 'Obrigado — quantidade e endereço anotados. Falta só o CEP/código postal para estimar bem o frete até sua região; pode me enviar? Com ele preparo a cotação.',
    de: 'Danke — Menge und Adresse notiert. Es fehlt nur noch die Postleitzahl, um den Versand in Ihre Region genau zu schätzen; schicken Sie sie mir kurz? Dann bereite ich das Angebot vor.',
    it: 'Grazie — quantità e indirizzo annotati. Manca solo il codice postale per stimare bene il trasporto nella tua zona; me lo invii? Poi preparo il preventivo.',
    tr: 'Teşekkürler — adet ve adres not alındı. Bölgenize nakliyeyi doğru tahmin etmek için sadece posta kodu kaldı; gönderebilir misiniz? Ardından teklifi hazırlarım.',
    id: 'Terima kasih — jumlah dan alamat sudah dicatat. Tinggal kode pos untuk memperkirakan ongkir ke wilayah Anda dengan akurat; boleh dikirim? Setelah itu saya siapkan penawarannya.',
    vi: 'Cảm ơn — đã ghi nhận số lượng và địa chỉ. Chỉ còn thiếu mã bưu chính để ước tính chính xác phí vận chuyển đến khu vực của bạn; bạn gửi giúp nhé? Có mã tôi sẽ làm báo giá.',
    th: 'ขอบคุณครับ บันทึกจำนวนและที่อยู่แล้ว เหลือเพียงรหัสไปรษณีย์เพื่อประเมินค่าขนส่งไปพื้นที่ของคุณให้แม่นยำ รบกวนส่งมาได้ไหมครับ แล้วผมจะทำใบเสนอราคาให้',
    zh: '谢谢，数量和地址已记录。只差邮编就能准确估算到你那边的运费；把邮编发我一下好吗？收到后我就给你制作报价单。',
    default: "Thanks — quantity and address are noted. The postal code is the last piece I need to estimate the shipping accurately for your area; could you send just the postal code? Then I'll prepare the quotation.",
  },
  quote_reason_style: {
    en: "I hear you — before I quote, I just need to confirm which style you mean, so I don't give you a price for the wrong bag. Send a photo or link, or tell me the bag type, and I'll take it from there.",
    es: 'Le entiendo — antes de cotizar necesito confirmar qué estilo es, para no darle el precio de la bolsa equivocada. Envíeme una foto o enlace, o dígame el tipo de bolsa, y seguimos.',
    fr: "Je vous entends — avant de chiffrer, je dois confirmer le style dont vous parlez, pour ne pas vous donner le prix du mauvais sac. Envoyez-moi une photo ou un lien, ou dites-moi le type de sac, et je m'occupe de la suite.",
    ar: 'أسمعك — قبل التسعير أحتاج تأكيد الموديل الذي تقصده حتى لا أعطيك سعر حقيبة أخرى. أرسل صورة أو رابطاً أو أخبرني بنوع الحقيبة وسأتابع من هناك.',
    ru: 'Понимаю — перед ценой мне нужно убедиться, какая именно модель имеется в виду, чтобы не назвать цену другой сумки. Пришлите фото или ссылку либо скажите тип сумки, и я продолжу.',
    pt: 'Entendo — antes de cotar preciso confirmar qual estilo é, para não passar o preço da bolsa errada. Envie uma foto ou link, ou diga o tipo de bolsa, que eu sigo daí.',
    de: 'Ich verstehe — bevor ich einen Preis nenne, muss ich den Stil bestätigen, damit Sie nicht den Preis der falschen Tasche bekommen. Schicken Sie ein Foto oder einen Link oder nennen Sie die Taschenart, dann geht es weiter.',
    it: 'Capisco — prima di quotare devo confermare lo stile, per non darti il prezzo della borsa sbagliata. Mandami foto o link, oppure dimmi il tipo di borsa, e proseguiamo.',
    tr: 'Anlıyorum — fiyat vermeden önce hangi model olduğunu netleştirmem lazım ki yanlış çantanın fiyatını vermeyeyim. Bir fotoğraf veya link gönderin ya da çanta türünü söyleyin, devam edeyim.',
    id: 'Saya paham — sebelum memberi harga saya perlu pastikan modelnya dulu agar tidak memberi harga tas yang salah. Kirim foto atau link, atau sebutkan jenis tasnya, nanti saya lanjutkan.',
    vi: 'Tôi hiểu — trước khi báo giá tôi cần xác nhận đúng mẫu để không báo nhầm giá chiếc khác. Bạn gửi ảnh hoặc link, hay cho biết loại túi, tôi sẽ tiếp tục.',
    th: 'ผมเข้าใจครับ ก่อนบอกราคาผมต้องยืนยันรุ่นก่อน เพื่อไม่ให้บอกราคาผิดรุ่น รบกวนส่งรูปหรือลิงก์ หรือบอกประเภทกระเป๋า แล้วผมจะดำเนินการต่อครับ',
    zh: '我明白，报价前我得先确认你说的是哪一款，免得报错包的价。发我图片/链接，或告诉我包的类型就行，我接着帮你。',
    default: "I hear you — before I quote, I just need to confirm which style you mean, so I don't give you a price for the wrong bag. Send a photo or link, or tell me the bag type, and I'll take it from there.",
  },
};
Object.assign(T, QUOTE_T);
// v0.7.40 审计新增安全话术（默认英文 + 中文；其他语言模板缺失时回退 default）
Object.assign(T, {
  hold_ack: { en: "Got it — thanks for letting me know. I'll wait for your message.", zh: '好的，谢谢你告诉我，我等你的消息。', default: "Got it — thanks for letting me know. I'll wait for your message." },
  promise_safe: { en: "Let me check the exact delivery time and get back to you — which date would you need them?", zh: '我确认一下准确交期再回复你——你大概需要什么时候到货？', default: "Let me check the exact delivery time and get back to you — which date would you need them?" },
  payment_safe: { en: 'Our standard terms are 100% payment before shipment. I will confirm the available payment method with our manager for you.', zh: '我们的标准付款方式是出货前 100% 全款，我帮你向经理确认可用的付款方式。', default: 'Our standard terms are 100% payment before shipment. I will confirm the available payment method with our manager for you.' },
  complaint_handoff: { en: "I'm sorry to hear about this. Could you send me photos of the issue and your order details? I'm passing this to our after-sales colleague who will follow up with you directly.", zh: '很抱歉出现这个问题。麻烦把问题照片和订单信息发我一下，我转给售后同事直接跟进你。', default: "I'm sorry to hear about this. Could you send me photos of the issue and your order details? I'm passing this to our after-sales colleague who will follow up with you directly." },
  identity_ai: { en: "I'm Orient Carry's automated reception assistant, here to help with styles and quotations. If you prefer, I can also have a human colleague follow up with you.", zh: '我是 Orient Carry 的自动接待助手，可以帮你了解款式和询价；如果需要，我也可以让真人同事跟进你。', default: "I'm Orient Carry's automated reception assistant, here to help with styles and quotations. If you prefer, I can also have a human colleague follow up with you." },
  unknown_sku: { en: "I couldn't find that exact model in our catalog. Could you send me the model code again or a reference photo so I can check the right style for you?", zh: '这个款号我在产品库里没查到，能再发一次款号或参考图片吗？我帮你确认对的款式。', default: "I couldn't find that exact model in our catalog. Could you send me the model code again or a reference photo so I can check the right style for you?" },
  product_fit_check: { en: "I don't have the inside sleeve dimensions confirmed for this style yet — I'll check with our team and get back to you before confirming the fit. The outside size is {size}.", zh: '这款内胆尺寸我还没有确认，我先跟团队确认再回复你是否放得下；外形尺寸是 {size}。', default: "I don't have the inside sleeve dimensions confirmed for this style yet — I'll check with our team and get back to you before confirming the fit. The outside size is {size}." },
  weight_check: { en: "I don't have the confirmed weight for this style yet — I'll check the exact weight and get back to you.", zh: '这款的重量我还没有确认，我查一下准确重量再回复你。', default: "I don't have the confirmed weight for this style yet — I'll check the exact weight and get back to you." },
  quote_need_port: { en: "Sure — which destination port should the FOB/CIF quotation be for? Once I have the port, I'll prepare the quotation for you.", zh: '好的——FOB/CIF 报价到哪个目的港？告诉我港口，我就给你制作报价单。', default: "Sure — which destination port should the FOB/CIF quotation be for? Once I have the port, I'll prepare the quotation for you." },
  quote_need_dest: { en: "Sure — which city and country should I check door delivery to? Once I have the destination, I'll confirm the shipping and prepare the quotation.", zh: '好的——门到门送到哪个国家、城市？告诉我目的地，我确认运费后给你制作报价单。', default: "Sure — which city and country should I check door delivery to? Once I have the destination, I'll confirm the shipping and prepare the quotation." },
  quote_need_qty: { en: 'Sure — how many pieces do you need for the EXW quotation?', zh: '好的——EXW 报价要多少件？', default: 'Sure — how many pieces do you need for the EXW quotation?' },
  human_handoff: { en: "Sure — I'll ask a human colleague to follow up with you here. What's the main thing you'd like us to help with?", zh: '好的，我请真人同事在这里跟进你。方便说下你最想解决的主要问题吗？', default: "Sure — I'll ask a human colleague to follow up with you here. What's the main thing you'd like us to help with?" },
  new_inquiry_ack: { en: "Got it — noted as a new inquiry. Which styles do you need, and roughly how many pieces for this order?", zh: '好的，我记成一个新的询盘。这个订单想要哪些款、大概多少件？', default: "Got it — noted as a new inquiry. Which styles do you need, and roughly how many pieces for this order?" },
  known_info_ack: { en: "Got it — I've noted those details. What colors or styles do you have in mind?", zh: '好的，这些信息我记下了。你比较想要什么颜色或风格？', default: "Got it — I've noted those details. What colors or styles do you have in mind?" },
  per_style_low: { en: "Each style has a minimum of 30 pcs. With 15 pcs per style, the per-style quantity is below our MOQ — could you adjust the style mix, for example fewer styles with at least 30 pcs each?", zh: '每款起订量是 30 件，每款 15 件低于我方单款 MOQ；能否调整一下款式组合，比如减少款式、每款至少 30 件？', default: "Each style has a minimum of 30 pcs. With 15 pcs per style, the per-style quantity is below our MOQ — could you adjust the style mix, for example fewer styles with at least 30 pcs each?" },
  sample_ack: { en: "Sure — happy to help with samples. Our samples are charged and sample shipping is paid by the buyer; I'll have a colleague confirm the exact sample cost and how to arrange it. Which style would you like samples of?", zh: '好的，可以帮你安排样品。样品是收费的、样品运费由买方承担，我让同事跟你确认具体样品费用和寄送方式。你想先看哪一款的样品？', default: "Sure — happy to help with samples. Our samples are charged and sample shipping is paid by the buyer; I'll have a colleague confirm the exact sample cost and how to arrange it. Which style would you like samples of?" },
  sample_forecast_ack: { en: "Got it — 2 samples first, and we'll note 500 pcs as a possible next-season order (not confirmed yet). I'll have a colleague confirm the sample cost and how to arrange it. Which style would you like samples of?", zh: '好的，先做 2 个样品，500 件作为下一季的可能大货需求先记下（尚未确认）。我让同事跟你确认样品费用和寄样方式。你想先看哪一款的样品？', default: "Got it — 2 samples first, and we'll note 500 pcs as a possible next-season order (not confirmed yet). I'll have a colleague confirm the sample cost and how to arrange it. Which style would you like samples of?" },
  tier_quote: { en: "Got it — 300 or 500 pcs, EXW. I'll pass this to our team to check both price tiers and get back to you with the quotation.", zh: '好的，300 件或 500 件、EXW 两档价格，我转给团队分别核算，价格表做好后回复你。', default: "Got it — 300 or 500 pcs, EXW. I'll pass this to our team to check both price tiers and get back to you with the quotation." },
  quote_clarify: { en: "Happy to check that one for you — could you resend the style name or picture here? I want to make sure we're looking at the right bag.", zh: '好的，我帮你确认那款——能再发一次款号或图片吗？我怕弄错是哪一款包。', default: "Happy to check that one for you — could you resend the style name or picture here? I want to make sure we're looking at the right bag." },
  ad_clue: { en: "Thanks for reaching out — is this about our backpacks collection? I can share a few suitable options; which style or quantity do you have in mind?", zh: '感谢联系——是想了解我们的双肩包系列吗？我可以推荐几款合适的，你大概想要什么款式或数量？', default: "Thanks for reaching out — is this about our backpacks collection? I can share a few suitable options; which style or quantity do you have in mind?" },
});
export function pickT(key, lang) {
  const l = String(lang || 'en').toLowerCase();
  const table = T[key] || {};
  return table[l] || table[l.slice(0, 2)] || table.default || '';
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
  const r = raw || {};
  const p = prev || {};
  const s = { ...p, ...r };
  const rawQty = Number(r.qty_num);
  const qtyNum = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : (Number(p.qty_num) || 0);
  const rawTiers = Array.isArray(r.qty_tiers) ? r.qty_tiers.map((n) => Math.max(0, Math.round(Number(n) || 0))).filter((n) => n > 0).slice(0, 4) : [];
  const prevTiers = Array.isArray(p.qty_tiers) ? p.qty_tiers.map((n) => Math.max(0, Math.round(Number(n) || 0))).filter((n) => n > 0).slice(0, 4) : [];
  const rawRole = normRole(r.role || p.role);
  const rawTl = normTimeline(r.timeline || p.timeline);
  const out = {
    market: String(r.market || p.market || '').trim().slice(0, 120),
    role: rawRole === 'unknown' ? normRole(p.role) : rawRole,
    product: String(r.product || p.product || '').trim().slice(0, 200),
    sku: String(r.sku ?? p.sku ?? '').trim().slice(0, 80),
    qty_num: Math.max(0, Math.round(qtyNum)),
    qty_tiers: rawTiers.length ? rawTiers : prevTiers,
    style_count: Math.max(0, Math.round(Number(r.style_count ?? p.style_count) || 0)),
    per_style_qty: Math.max(0, Math.round(Number(r.per_style_qty ?? p.per_style_qty) || 0)),
    sample_qty: Math.max(0, Math.round(Number(r.sample_qty ?? p.sample_qty) || 0)),
    forecast_qty: Math.max(0, Math.round(Number(r.forecast_qty ?? p.forecast_qty) || 0)),
    custom: r.custom === true ? true : r.custom === false ? false : (p.custom === true ? true : p.custom === false ? false : null),
    timeline: rawTl === 'unknown' ? normTimeline(p.timeline) : rawTl,
    business: r.business === true ? true : r.business === false ? false : (p.business === true ? true : p.business === false ? false : null),
    address: String(r.address || p.address || '').trim().slice(0, 200),
    zip: String(r.zip || p.zip || '').trim().slice(0, 20),
    notes: String(r.notes || p.notes || '').slice(0, 300),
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
// 越权承诺：交期保证、折扣、包邮/免费样品、可收定金/账期、退款保证等（不能只拦价格和定金）
const PROMISE_CLAIM_RE = /\b(?:guarantee(?:d)?\s+(?:delivery|dispatch|shipping|arrival|quality)|(?:deliver|ship|dispatch|arrive)\s+(?:it\s+)?(?:in|within)\s+\d+\s*(?:days?|weeks?|hours?)|(?:we\s+will|we'll|i\s+will|i'll)\s+(?:ship|deliver|dispatch)\s+(?:it\s+)?(?:today|tomorrow|this\s+week|next\s+week)|\d{1,2}\s*%\s*(?:off|discount)|free\s+(?:shipping|delivery|sample|samples)|accept\s+(?:a\s+)?(?:deposit|advance\s+payment|payment\s+plan|installments?)|(?:net\s*30|pay\s+later|payment\s+after\s+delivery)|refund\s+guarantee|100\s*%\s*refund)\b|百分百退款|保证(?:在)?\d+\s*天(?:内)?(?:发货|交货)|包邮|免费寄样|免费样品|可收定金|接受定金|月结/i;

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
  const s = String(text || '');
  if (PRICE_RE.test(s)) return { ok: false, reason: 'price' };
  if (DEPOSIT_RE.test(s)) return { ok: false, reason: 'deposit' };
  if (PROMISE_CLAIM_RE.test(s)) return { ok: false, reason: 'promise' };
  return { ok: true, reason: '' };
}
/** 最终出站红线复查：翻译层输出/兜底模板若含价格、定金、越权承诺，一律替换为对应安全话术（预览 zh 同义） */
export function finalOutboundGuard(replies, lang = 'en') {
  return (Array.isArray(replies) ? replies : []).map((r) => {
    const rl = redlineCheck(r?.t);
    if (rl.ok) return r;
    const k = rl.reason === 'promise' ? 'promise_safe' : 'price_safe';
    return { t: pickT(k, lang), zh: pickT(k, 'zh') };
  });
}
/** 转人工时统一写入跟进冻结字段，防止 AI 沉默跟进在人工接管期间继续发消息 */
function humanTakeoverHoldPatch() {
  return { ai_followup_hold: 1, ai_followup_hold_ts: Date.now(), ai_followup_hold_reason: 'human_takeover' };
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
function moqPromptLine(settings, company = null, moqSat = null) {
  const m = moqFacts(settings, company);
  const state = moqSat === true
    ? '当前判断：客户已给出的数量/款式组合明确达到或超过我们的最低起订量——本轮绝对不要提 MOQ、不要解释起订量、不要计算“还需凑多少件”，直接认可数量并推进下一步（除非客户本轮主动问 MOQ）。'
    : '';
  return `每款最低起订量 ${m.style} 件/款（pcs per style）；每单最低起订量 ${m.order} 件/单（pcs per order）；多款式时按“每款数量 × 款式数”估算总量判断是否达标。客户主动问 MOQ 时必须把两个口径都自然说清，不混用、不只答一个；若知识库 FAQ 或补充资料里的起订量数字与此冲突，一律以本设置为准。硬规则：客户已提供数量/款式组合且明显达到或超过以上最低起订量时，绝不重复、不强调、不解释 MOQ，不计算“每款需凑多少件”，直接认可并推进；只有客户未给数量、低于起订量或主动问 MOQ 时才说明两个口径。样品硬规则：客户只要提到样品/寄样/打样/索样（sample/sampling），绝对不要提我们的起订量/MOQ/每款多少件/每单多少件，也不要解释 MOQ；只按样品政策回应（样品收费，费用和运费由业务员确认），不承诺免费样品，不主动提寄样；只有当客户明确问“MOQ 是多少”时才回答两个口径。${state}${m.note ? `补充说明：${m.note}` : ''}`;
}

// MOQ 硬规则判定：客户文字（含多款式组合）或槽位数量是否已明显达到每款/每单起订量
export function moqClearlySatisfied(text, slots = {}, settings = {}) {
  const styleMoq = Math.max(1, Math.round(Number(settings.moq_style ?? settings.moq) || 30));
  const orderMoq = Math.max(1, Math.round(Number(settings.moq_order) || 300));
  const s = String(text || '');
  const slotQty = Math.max(0, Math.round(Number(slots?.qty_num) || 0));
  if (slotQty >= orderMoq) return true;
  const qtyCands = [];
  const rePcs = /(?:minimum|min\.?|at least|moq(?:\s+of)?|each|every|per\s+(?:style|design|unit|colour|color))?\s*(\d{2,6})\s*(?:pcs|pc|pieces|units?|bags?|backpacks?|handbags?|totes?|luggage)/gi;
  let m;
  while ((m = rePcs.exec(s))) qtyCands.push(Number(m[1]));
  const rePer = /(\d{2,6})\s*(?:pcs|pc|pieces)?\s*(?:for|per)\s*(?:1|one|each)\s*(?:unit|style|design|colour|color)/gi;
  while ((m = rePer.exec(s))) qtyCands.push(Number(m[1]));
  const reMin = /(?:minimum|min\.?|at least)\s*(?:of\s*)?(\d{2,6})(?!\s*(?:days?|weeks?|months?|天|周))/gi;
  while ((m = reMin.exec(s))) qtyCands.push(Number(m[1]));
  if (slotQty > 0) qtyCands.push(slotQty);
  const maxQty = Math.max(0, ...qtyCands);
  if (maxQty <= 0) return false;
  if (maxQty >= orderMoq) return true;
  let styles = 0;
  const reStyles = /(\d{1,3})\s*(?:designs?|de[gs]ins?|styles?|models?|款式|款)(?![a-z])/i;
  const ms = s.match(reStyles) || s.match(/(?:designs?|de[gs]ins?|styles?|models?|款式|款)(?![a-z])[^\d]{0,8}(\d{1,3})/i);
  if (ms) styles = Number(ms[1]) || 0;
  if (maxQty >= styleMoq && styles >= 2 && maxQty * styles >= orderMoq) return true;
  if (maxQty >= styleMoq && /per\s+(?:style|design|unit)|each\s+(?:style|design)|每款|每个/i.test(s) && styles >= 1 && maxQty * styles >= orderMoq) return true;
  return false;
}

// 识别“在讲我们起订量/凑单”的句子，用于客户明显达标时兜底删掉模型多余的 MOQ 说明
const MOQ_PITCH_RE = /\bmoq\b|minimum\s+(?:order|quantity)|\bmin\.?\s*(?:order|quantity)|\d+\s*(?:pcs|pc|pieces)\s+per\s+(?:style|design|colour|color)|pcs\s+per\s+style|per\s+style[^.!?。！？]{0,30}per\s+order|\b(?:hit|hitting|reach|reaching|meet|meeting)\s+(?:the\s+)?(?:\d+\s*(?:pcs|pieces|total|units?)|our\s+minimum)|\bto\s+hit\s+\d+|起订量|最低起订|每款[^。！？]{0,16}每单|凑够|凑满|凑齐/i;

export function stripMoqPitch(text) {
  const s = String(text || '');
  if (!s || !MOQ_PITCH_RE.test(s)) return s;
  const parts = s.split(/(?<=[.!?。！？])\s+|\n+|(?=\b(?:just so you know|by the way|fyi|for your information|worth mentioning)\b)|(?=\bSo for\b)/i).map((x) => x.trim()).filter(Boolean);
  return parts.filter((p) => !MOQ_PITCH_RE.test(p)).join(' ').replace(/[ \t]{2,}/g, ' ').trim();
}

// 判断客户是不是在“问我们的 MOQ”，而不是在陈述自己的起订量/采购量（如 minimum order 200 pcs）
export function isAskingMoqQuestion(text) {
  const s = String(text || '');
  if (/起订量|最低起订|最少起订|最小起订/.test(s)) {
    const ownCn = /(?:我们|我司|我方|我们的|自己)[^。！？\n]{0,12}(?:起订量|最低起订)|(?:起订量|最低起订)[^。！？\n]{0,8}(?:是|为|\d)/.test(s);
    const askCn = /多少|什么|请问|吗|？|\?|怎么|能否|可以|要求|政策|你们|你的|贵司/i.test(s);
    if (ownCn && !askCn) return false;
    return askCn;
  }
  // 客户陈述自己的 MOQ（如 "Our MOQ is 200 pcs, can you match?"）不是问我们的起订量，不应触发保留 MOQ 说教
  const ownMoq = /\b(?:our|my)\b[^.!?\n]{0,30}\bmoq\b|\bwe\s+(?:have|need|require)\b[^.!?\n]{0,30}\bmoq\b|\bmoq\s*(?:is|of|=|:)\s*\d+/i.test(s);
  const askOurMoq = /\b(?:your|ur)\s+moq\b|\bwhat(?:'s|\s+is)\s+(?:your|the)\s+moq\b|\bmoq\s*[?？]|\bdo you have\s+(?:a\s+|an\s+)?moq\b|\bcan\s+i\s+(?:order|get)\b[^.!?\n]{0,30}\bmoq\b|\b(?:your|ur)\s+(?:minimum|moq)\b/i.test(s);
  if (ownMoq && !askOurMoq) return false;
  if (/\bmoq\b/i.test(s)) return askOurMoq || /[?？]/.test(s) || /\bwhat\b|\bhow many\b|\bdo you\b|\bcan i\b|\bis it\b|\btell me\b/i.test(s);
  return /(?:your|ur)\s+(?:minimum|moq)|what(?:'s|\s+is)\s+(?:your|the)\s+minimum|how\s+many\s+(?:pcs|pieces)\s+(?:is\s+)?(?:your\s+)?minimum|can\s+i\s+order\s+(?:less|fewer|a small|smaller)/i.test(s);
}

/** 客户已明显达标且本轮没主动问 MOQ：删掉回复里的 MOQ 说教句；整条只剩说教则丢弃，全空时给安全认可话术 */
export function filterMoqPitchReplies(replies, lang, { history = [], slots = {}, settings = {}, inboundRecent = '' } = {}) {
  const recentIn = (history || []).filter((m) => m && m.dir === 'in').slice(-6).map((m) => String(m.text || '')).join('\n');
  const hay = `${recentIn}\n${inboundRecent || ''}`;
  const asksMoq = isAskingMoqQuestion(String(inboundRecent || recentIn));
  // 硬规则：客户提到样品/寄样/打样时，一律删掉回复里的起订量/MOQ 说教（即使没达到 MOQ 也一样）；只有客户明确问 MOQ 才保留回答
  const sampleMentioned = SAMPLE_ASK_RE.test(hay);
  const forceStrip = moqClearlySatisfied(recentIn || inboundRecent, slots, settings) || sampleMentioned;
  if (!forceStrip || asksMoq) return replies;
  const out = [];
  for (const r of Array.isArray(replies) ? replies : []) {
    const wasMoq = MOQ_PITCH_RE.test(`${r.t || ''} ${r.zh || ''}`);
    const t = stripMoqPitch(r.t);
    if (!t) continue;
    const zh = r.zh ? stripMoqPitch(r.zh) : '';
    out.push({ ...r, t, zh, _wasMoq: wasMoq });
  }
  if (!out.length) {
    const key = sampleMentioned ? 'sample_ok' : 'moq_ok';
    return [{ t: pickT(key, lang), zh: pickT(key, 'zh') }];
  }
  return out.map(({ _wasMoq, ...r }) => r);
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
// 样品识别覆盖主要外贸语种（注意：不要用 \b 包裹非拉丁词，JS 的 \b 只认 ASCII 词字符）
const SAMPLE_ASK_RE = /\bsamples?\b|\bsampling\b|\bmuster(stück|exemplar)?\b|\bmonster(exemplaar)?\b|\bcampione|numune|sampel|mẫu thử|xin mẫu|gửi mẫu|mẫu sản phẩm|ตัวอย่าง|próbk|サンプル|샘플|样品|寄样|做样|打样|muestra|échantillon|عينة|نمونه|نمونہ|образец|amostra/i;
const SAMPLE_MENTION_RE = /\bsamples?\b|\bsampling\b|\bfree\s+sample\b|\bmuster(stück|exemplar)?\b|\bmonster(exemplaar)?\b|\bcampione|numune|sampel|mẫu thử|xin mẫu|gửi mẫu|mẫu sản phẩm|ตัวอย่าง|próbk|サンプル|샘플|寄样|做样|打样|样品|muestra|échantillon|عينة|نمونه|نمونہ|образец|amostra/i;
function stripSampleSentences(text) {
  const s = String(text || '');
  if (!SAMPLE_MENTION_RE.test(s)) return s;
  const parts = s.split(/(?<=[.!?。！？])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  const kept = parts.filter((p) => !SAMPLE_MENTION_RE.test(p));
  return kept.join(' ').replace(/[ \t]{2,}/g, ' ').trim();
}

// —— 报价纪律：先确认款式，再问清订购数量 + 真实邮寄地址 + 邮编 ——
const QUOTE_ASK_RE = /(?:\bhow\s+much\b|\bwhat(?:'s|\s+is)\s+(?:the\s+)?(?:price|cost|rate)\b|\bprice\s+(?:for|of|list)\b|\bunit\s+price\b|\bbest\s+price\b|\bquot(?:e|ation)\b|\bplease\s+quote\b|\bfob\b|\bcif\b|\bex[-\s]?works?\b|\bcost\s+(?:for|of)\b|\bprecio\b|\bcu[aá]nto\s+(?:cuesta|vale)\b|\bprix\b|\bcombien\b|\bdevis\b|\bpre[cç]o\b|\bquanto\s+custa\b|\bcota[cç][aã]o\b|\bpreis\b|\bkosten\b|\bangebot\b|\bwie\s+viel\b|\bprezzo\b|\bquanto\s+costa\b|\bpreventivo\b|\bfiyat\b|\bka[cç]\b|\bteklif\b|\bharga\b|\bberapa\b|\bpenawaran\b|giá|bao nhiêu|báo giá|ราคา|เท่าไหร่|ใบเสนอราคา|سعر|كم|عرض سعر|цена|стоимость|сколько|предложен|قیمت|cena|ile kosztuje|wycena|prijs|hoeveel|offerte|値段|いくら|見積|가격|얼마|견적|报价|价格多少|什么价|多少钱|单价|出厂价|运费多少|怎么卖|怎么收费)/i;
const RECOMMEND_ASK_RE = /\b(?:recommend|suggest|propose|advice|advise)\b|\bwhat\s+(?:do\s+you|would\s+you)\s+(?:recommend|suggest)\b|\bwhich\s+(?:one|style|model)s?\s+do\s+you\s+(?:recommend|suggest)\b|推荐|帮我选|你选|选哪款|哪款好|适合/i;
const ADDRESS_TEXT_RE = /\b(?:street|st\.?|road|rd\.?|avenue|ave\.?|blvd|boulevard|building|bldg|house|apartment|apt|suite|floor|block|sector|ship\s*to|deliver\s*to)\b[^\n]{0,60}\d|\d[^\n]{0,60}\b(?:street|road|avenue|blvd|building|house|apt|suite|sector|block)\b|(?:地址|街道|路|号|小区|大厦|楼|室|收件)[^\n]{0,50}\d/i;
// 无街道关键词但带邮编+城市/国家的真实地址写法（如 75800 karachi Pakistan / Karachi 75800 Pakistan）
const ADDRESS_STANDALONE_RE = /(?:^|[\s,，;；])\d{4,6}\s+(?!(?:pcs?|pieces?|units?|bags?|backpacks?|handbags?|totes?|qty|quantity|usd|dollars?|want|need|order)\b)[A-Za-z\u4e00-\u9fff]{2,}(?:[\s,，]+[A-Za-z\u4e00-\u9fff.'-]{2,})+|\b[A-Z][a-zA-Z]{2,}[\s,，]+\d{4,6}(?=[\s,，;；]+[A-Z][a-zA-Z]{2,}|[\s,，;；]*$)/;
const ZIP_TEXT_RE = /(?:\b(?:zip|postal|post)\s*(?:code)?\s*[:#]?\s*[A-Z0-9][A-Z0-9 -]{2,9}\b)|(?:邮编|邮政编码)\s*[:：]?\s*[0-9A-Za-z-]{3,10}/i;
// 客户直接发来的“邮编+城市/国家”格式（如 75800 karachi Pakistan），且不能把数量/金额当邮编
const ZIP_STANDALONE_RE = /(?:^|[\s,，;；])(\d{4,6})(?!\s*(?:pcs?|pieces?|units?|bags?|backpacks?|handbags?|totes?|qty|quantity|usd|dollars?|euros?|rmb|cny|元|件|个))(?=[\s,，;；]|$)[^\n]{0,40}[A-Za-z\u4e00-\u9fff]{2,}/i;
function isQuoteRequest(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (!QUOTE_ASK_RE.test(s)) return false;
  // 只说“太贵/便宜点/比价”不是询价，交给异议处理；只有当轮在问价格/报价才走报价流程
  if (/(?:too\s+expensive|expensive|cheaper|discount|competitor|太贵|便宜点|优惠点|比价|同行)/i.test(s)
    && !/(?:how\s+much|quot(?:e|ation)|unit\s+price|price\s+(?:list|for|of)|best\s+price|FOB|CIF|报价|多少钱|价格多少|单价|出厂价|运费多少|怎么卖)/i.test(s)) return false;
  return true;
}
const PRODUCT_PAGE_URL_RE = /https?:\/\/(?:www\.)?orientcarry\.com\/[a-z]{2,5}\/p\/[^\s)）]+/i;
export function styleConfirmedFromHistory(history, matched) {
  const hist = Array.isArray(history) ? history : [];
  for (const m of hist) {
    if (!m || m.dir !== 'in') continue;
    const t = String(m.text || '');
    // 客户发来款式图片/视频，或发来具体产品页链接/SKU（官网首页、分类页、随便一个网址、logo 文件等 document 都不算确认款式）
    if (m.type === 'image' || m.type === 'video') return true;
    if (/^\[?(?:image|photo|picture|图片|照片|款式图)/i.test(t)) return true;
    if (PRODUCT_PAGE_URL_RE.test(t)) return true;
    if (/\b[A-Z0-9]{2,}(?:-[A-Z0-9]+){1,}\b/.test(t) && /\b(?:sku|model|style|item|code|no\.?)\b|款号|型号/i.test(t)) return true;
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
const EXW_RE = /\bex[-\s]?works?\b|\bexw\b|\bex[-\s]?factory\b|出厂价|工厂交货/i;

/** 阿拉伯-印地/波斯数字 → 西文数字（v0.7.40：西语/阿语数量、邮编识别） */
export function normalizeDigits(s) {
  return String(s || '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

/** 最新贸易术语（逐行按顺序判定；支持否定 "not EXW" / "do not want EXW" 与 FOB/CIF 港口） */
export function extractIncotermInfo(texts) {
  const lines = (Array.isArray(texts) ? texts : [texts]).flatMap((x) => String(x || '').split('\n'));
  let term = '';
  let port = '';
  let door = false;
  for (const raw of lines) {
    const line = normalizeDigits(String(raw || ''));
    if (!line.trim()) continue;
    const negExw = /\b(?:do\s*not|don'?t|not|no|never)\s*(?:want|need|use|ask\s+for|want\s+to\s+use|looking\s+for)?\s*(?:the\s+)?(?:exw|ex[-\s]?works?|ex[-\s]?factory)\b|不要\s*exw|不做\s*exw|不要出厂价/i.test(line);
    const negTerm = (t) => new RegExp(`\\b(?:not|no|don'?t|do\\s*not)\\s*(?:want|need|use)?\\s*${t}\\b`, 'i').test(line);
    if (negExw) { if (term === 'EXW') term = ''; } else if (EXW_RE.test(line)) term = 'EXW';
    if (/\bfob\b/i.test(line) && !negTerm('fob')) term = 'FOB';
    else if (/\bcif\b/i.test(line) && !negTerm('cif')) term = 'CIF';
    else if (/\b(?:cfr|cnf)\b/i.test(line) && !negTerm('(?:cfr|cnf)')) term = 'CFR';
    else if (/\bddp\b/i.test(line) && !negTerm('ddp')) term = 'DDP';
    else if (/\bdap\b/i.test(line) && !negTerm('dap')) term = 'DAP';
    else if (/\b(?:ddu)\b/i.test(line) && !negTerm('ddu')) term = 'DAP';
    const pm = line.match(/\b(?:fob|cif|cfr|cnf)\s+(?:to\s+)?([A-Za-z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2})/i);
    if (pm) {
      const cand = pm[1].trim().replace(/[.'-]+$/g, '').replace(/\s+(?:price|quote|quotation|cost)$/i, '').trim();
      if (cand && !/^(?:price|prices|quote|quotation|cost|please|for|and|or|the|to|urgent|asap)$/i.test(cand)) port = cand;
    }
    if (/\b(?:to\s+my\s+door|door\s+to\s+door|to\s+the\s+door|home\s+delivery|deliver(?:y)?\s+to\s+(?:my\s+)?(?:door|address|home|warehouse)|a\s+domicilio|à\s+domicile|bis\s+an\s+die\s+haustür)\b/i.test(line)
      || (/\bdoor\b/i.test(line) && /deliver|ship|send/i.test(line))) door = true;
  }
  if (!term && door) term = 'DAP';
  return { term, port, door, exw: term === 'EXW' };
}
/** 按客户来信顺序判断最新贸易术语：说 EXW 后若又改口 FOB/DDP/否定 EXW，则不再按 EXW 处理 */
export function detectExw(texts) {
  return extractIncotermInfo(texts).exw;
}

/**
 * 数量统一解析（v0.7.40）：支持更正（instead / not 500）、每款×数量、两档报价、样品数量、未来预测数量、阿语数字与多语单位。
 * 返回 { tiers, qty, styles, perStyle, sampleQty, forecastQty, corrected }
 */
export function extractQtyInfo(raw) {
  const info = { tiers: [], qty: 0, styles: 0, perStyle: 0, sampleQty: 0, forecastQty: 0, corrected: false };
  let txt = normalizeDigits(String(raw || ''));
  if (!txt.trim()) return info;
  const UNIT = '(?:moq|pcs?|pieces?|units?|unidades?|pi[eè]ces?|st(?:ü|u)ck|bags?|backpacks?|handbags?|totes?|luggage|件|个|只|قطعة|قطعه|штук|adet|buah|chi[eế]c|cái|ชิ้น)';
  const wordNum = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  txt = txt.replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+(?=(?:samples?|styles?|designs?|pcs|pieces?|units?)\b)/gi, (m, w) => `${wordNum[String(w).toLowerCase()] || w} `);
  // ① 多款 × 每款数量（20 styles × 30 pcs each → 总 600，每款 30）
  const perRe = new RegExp(`\\b(\\d{1,4})\\s*(?:styles?|designs?|models?|colou?rs?|款)\\b[^\\d\\n]{0,16}(\\d{1,6})\\s*${UNIT}`, 'i');
  const pm = txt.match(perRe);
  if (pm) {
    info.styles = Number(pm[1]) || 0;
    info.perStyle = Number(pm[2]) || 0;
    if (info.styles > 0 && info.perStyle > 0) { info.qty = info.styles * info.perStyle; info.tiers = [info.qty]; }
  }
  if (!info.qty) {
    const tierRe = new RegExp(`(?:^|[^\\d])(\\d{2,6})\\s*(?:or|/|[-–~]|to)\\s*(\\d{2,6})\\s*${UNIT}`, 'i');
    const tm = txt.match(tierRe);
    const nums = [];
    const add = (n) => { const v = Math.round(Number(n) || 0); if (v >= 20 && v <= 1000000 && !nums.includes(v)) nums.push(v); };
    if (tm) { add(tm[1]); add(tm[2]); }
    const neg = new Set();
    for (const m of txt.matchAll(new RegExp(`(?:\\bnot\\b|instead\\s+of|rather\\s+than|不是|不要|别(?:要)?)\\s*(\\d{2,6})\\s*${UNIT}`, 'gi'))) neg.add(Number(m[1]));
    if (neg.size) info.corrected = true;
    const clauses = txt.split(/[.;\n]+|,\s*/).map((x) => x.trim()).filter(Boolean);
    for (const c of clauses) {
      const sm = c.match(/\b(\d{1,3})\s*(?:samples?|sample\s*(?:pieces?|pcs))\b|(\d{1,3})\s*(?:个|件)?\s*样品/i);
      if (sm) { info.sampleQty = Number(sm[1] || sm[2]) || 0; continue; }
      const ms = [...c.matchAll(new RegExp(`(\\d{2,6})\\s*${UNIT}`, 'gi'))].map((m) => Number(m[1]));
      if (!ms.length) continue;
      const isForecast = /\b(?:maybe|possibly|might|next\s+(?:season|month|year|quarter)|in\s+(?:the\s+)?future|future\s+order|later)\b|以后|后续|明年|下个季度|可能/i.test(c);
      if (isForecast) { const f = ms.filter((n) => n >= 20 && !neg.has(n)); if (f.length) info.forecastQty = Math.max(info.forecastQty, ...f); continue; }
      const isCorrection = /(?:instead|rather\s+than|不是|改成|改为|actually|correction)/i.test(c);
      const pos = ms.filter((n) => !neg.has(n));
      if (isCorrection) {
        info.corrected = true;
        if (pos.length) nums.length = 0; // 更正句覆盖本轮更早说过的数量，不能继续累加成多档
      }
      for (const n of pos) add(n);
    }
    if (nums.length) {
      info.tiers = nums.slice(0, 4);
      info.qty = nums.length >= 2 ? Math.max(...info.tiers) : info.tiers[0];
    }
  }
  return info;
}

/** 解析客户给出的数量档位（如 “300 MOQ / 500 MOQ” → [300,500]），档位不能相加成 800 */
export function extractQtyTiers(text) {
  return extractQtyInfo(text).tiers;
}
function categorySlugOfText(text) {
  const t = String(text || '');
  if (/women'?s?\s+bags?|ladies\s+bags?|women'?s?\s+handbags?|女士包|女包|女手提/i.test(t)) return 'womens-bags';
  if (/children|kids?|儿童|书包/i.test(t)) return 'kids';
  if (/laptop|电脑包/i.test(t)) return 'laptop';
  if (/crossbody|sling|斜挎/i.test(t)) return 'crossbody';
  if (/clutch|手拿/i.test(t)) return 'clutches';
  if (/tote|托特/i.test(t)) return 'totes';
  if (/travel|duffel|duffle|weekender|luggage|旅行/i.test(t)) return 'travel';
  if (/backpack|rucksack|双肩|背包/i.test(t)) return 'backpacks';
  if (/(?:^|[^a-z])men(?:'s)?\b|briefcase|messenger|男包/i.test(t)) return 'mens';
  if (/mummy|diaper|baby|妈咪|母婴/i.test(t)) return 'mummy';
  if (/chest|waist|fanny|胸包|腰包/i.test(t)) return 'chest';
  return '';
}

const SCREEN_CAT_GROUPS = {
  'womens-bags': ['womens-bags', 'totes', 'crossbody', 'clutches'],
  backpacks: ['backpacks', 'laptop', 'school', 'kids', 'mummy'],
  travel: ['travel'], mens: ['mens', 'chest'], totes: ['totes', 'womens-bags'], crossbody: ['crossbody', 'womens-bags'],
  clutches: ['clutches', 'womens-bags'], laptop: ['laptop', 'backpacks'], school: ['school', 'backpacks', 'kids'],
  kids: ['kids', 'school', 'backpacks'], mummy: ['mummy', 'backpacks'], chest: ['chest', 'mens'],
};
export function categoryCompatibleSlug(cat, required) {
  if (!cat || !required) return true;
  if (cat === required) return true;
  return !!(SCREEN_CAT_GROUPS[required] && SCREEN_CAT_GROUPS[required].includes(cat));
}
// 去掉与已确认品类不符的分类链接行（女包客户回复里出现 /c/backpacks 等）
function stripWrongCategoryLinks(text, requiredCat, base = 'orientcarry.com') {
  if (!requiredCat || !text) return text;
  const host = String(base || '').replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
  const esc = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${esc}\\/[a-z]{2,5}\\/c\\/([a-z0-9-]+)`, 'gi');
  return String(text).split('\n').filter((line) => {
    let bad = false;
    for (const m of line.matchAll(re)) { if (!categoryCompatibleSlug(String(m[1] || '').toLowerCase(), requiredCat)) bad = true; }
    return !bad;
  }).join('\n').replace(/\n{2,}/g, '\n').trim();
}

// 摘要/槽位事实纠偏：档位不是合计、EXW 不需要地址、未明确下单不能写确认订购
export function sanitizeAiSummary(summary, { tiers = [], exw = false, lastCustomerText = '' } = {}) {
  let out = String(summary || '').trim();
  if (!out) return out;
  const saysOrder = /\b(?:i(?:'ll| will)?\s+(?:take|order)|confirm\s+(?:the\s+|my\s+)?order|place\s+(?:the\s+|an\s+)?order|i\s+confirm|let'?s\s+go\s+with|下单|确认订|我要订|订购)/i.test(String(lastCustomerText || ''));
  if (tiers.length >= 2) {
    const t1 = tiers[0], t2 = tiers[1];
    const pairRe = new RegExp(`(?:确认)?(?:订购|下单|采购|购买)?\\s*${t1}\\s*(?:和|及|与|and|/|、)\\s*${t2}\\s*(?:件|pcs?|pieces?)?`, 'gi');
    out = out.replace(pairRe, (m) => (saysOrder ? m : `回复数量档位 ${t1}/${t2} 件（档位非合计，实际下单数量待确认）`));
    if (!saysOrder) out = out.replace(/确认订购/g, '回复数量档位');
  }
  if (exw) {
    out = out.replace(/[，,；;]?\s*(?:需|待|请)?(?:确认)?(?:具体)?(?:款式)?(?:和|及|与)?(?:收货)?城市[^，。；;]*/g, '；已确认 EXW，按款式和数量出 EXW 报价')
      .replace(/[，,；;]?\s*(?:需|待|请)?(?:确认)?(?:具体)?(?:收货)?地址(?:和邮编|及邮编|、邮编)?[^，。；;]*/g, '；已确认 EXW，按款式和数量出 EXW 报价')
      .replace(/[，,；;]?\s*(?:需|待|请)?(?:确认)?(?:具体)?(?:款式)?(?:和|及|与)?(?:收货)?邮编[^，。；;]*/g, '；已确认 EXW，按款式和数量出 EXW 报价');
  }
  return out.replace(/\s+/g, ' ').slice(0, 300);
}

/** 本轮对话状态卡：把系统已确认事实（图片、品类、数量档位、EXW、人工最后回复）硬注入提示词与后置守卫 */
export function buildConversationStateCard({ history = [], slots = {}, quote = null, turnImgs = [], allImgs = [] } = {}) {
  const hist = Array.isArray(history) ? history : [];
  const inbound = hist.filter((m) => m && m.dir === 'in').map((m) => String(m.text || '').trim()).filter(Boolean);
  const recentIn = inbound.slice(-6);
  const allSum = summarizeImageRecognitions(allImgs && allImgs.length ? allImgs : turnImgs, 'zh');
  const turnSum = summarizeImageRecognitions(turnImgs || [], 'zh');
  const tiers = extractQtyTiers(recentIn.join('\n'));
  const exw = detectExw(recentIn);
  const productText = [slots?.product || '', ...recentIn].join(' ');
  const catSlug = categorySlugOfText(productText) || allSum.category || '';
  const kb = loadKb();
  const catName = catSlug ? ((kb.categories || []).find((c) => c.slug === catSlug)?.name || catSlug) : '';
  // 人工最后回复
  let lastHuman = null;
  let lastHumanIdx = -1;
  let lastInIdx = -1;
  hist.forEach((m, i) => {
    if (!m) return;
    if (m.dir === 'in') lastInIdx = i;
    if (m.dir === 'out' && m.sender === 'human') { lastHuman = m; lastHumanIdx = i; }
  });
  const humanPending = !!(lastHuman && lastHumanIdx > lastInIdx);
  const lines = ['【本轮对话状态卡（系统实时计算，优先级高于模型记忆；冲突时以本卡为准）】'];
  const totalImgs = allImgs?.length || 0;
  if (totalImgs || turnImgs?.length) {
    lines.push(`- 客户已发图片：累计 ${totalImgs} 张，本轮新发 ${turnImgs.length} 张。图片已收到，禁止要求客户重发/补发图片、照片、链接或再问 which styles/pictures；按已收款式继续推进。`);
    if (allSum.cats?.length) lines.push(`- 图片识别品类：${allSum.cats.slice(0, 4).map((c) => `${c.slug}×${c.count}`).join('；')}${allSum.screenshots ? `；${allSum.screenshots} 张为网站截图` : ''}${allSum.bestList?.length ? `；高/中置信款式：${allSum.bestList.slice(0, 3).map((b) => `${b.title}[${b.sku || '-'}]`).join('；')}` : '；没有高置信确认款式（低置信候选不能当确认款）'}`);
    if (allSum.ocrText) lines.push(`- 图片 OCR 文字（合并）：${allSum.ocrText.slice(0, 360)}`);
  }
  if (catSlug) lines.push(`- 已确认品类：${catName}（${catSlug}）。不要跨品类推荐或发链接；不要重复问客户要哪类包。`);
  if (tiers.length >= 2) lines.push(`- 客户数量档位：${tiers.join(' / ')} 件（这是可选档位/每档数量，不是合计 ${tiers.reduce((a, b) => a + b, 0)}；除非客户明确说下单，摘要不得写“确认订购”）。`);
  else if (tiers.length === 1 || Number(slots?.qty_num) > 0) lines.push(`- 已知数量：${tiers[0] || slots.qty_num} 件；不要再问数量。`);
  if (exw) lines.push('- 贸易术语：客户已确认 EXW / ex factory。禁止再问收货城市、地址、邮编或运费；直接按已选款式+数量准备 EXW 报价并转人工核算。');
  if (quote?.styleConfirmed) lines.push('- 款式：客户已发来款式图片/链接或已接受推荐（款式已确认），不要问“which styles do you want / 想看哪些款”。');
  if (tiers.length || exw || allSum.bestList?.length) lines.push('- 以上已确认信息不得再次询问；先正面回应客户最新一句，再推进下一步。');
  if (lastHuman) {
    const txt = String(lastHuman.translated || lastHuman.text || '').replace(/\s+/g, ' ').slice(0, 180);
    lines.push(`- 人工最后回复：${txt || '（人工已回复）'}${humanPending ? '（人工回复后客户尚未再发新消息 → 禁止自动跟进/抢话；仅接待客户新消息）' : ''}`);
    if (humanPending) lines.push('- 人工已接手且客户未回：AI 不得另起话题、不得编造爆款、不得自动跟进；保持人工主线。');
  }
  return lines.join('\n');
}

/** 从客户最新一条引用回复（reply_to）里找回被引用的产品（v0.7.40：结合 v0.7.39 引用缩略图） */
function quotedProductFromHistory(history, lang = 'en') {
  const rows = Array.isArray(history) ? history : [];
  let lastIn = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = rows[i];
    if (!m) continue;
    if (m.dir === 'out') continue;
    lastIn = m; break;
  }
  if (!lastIn || !lastIn.reply_to) return null;
  let q = null;
  try { q = JSON.parse(lastIn.reply_to); } catch { return null; }
  if (!q || typeof q !== 'object') return null;
  // 防伪造/跨会话引用：被引用的消息必须真实存在于当前会话、且是业务员发出的消息，才信任它的内容
  const refId = String(q.id || '').trim();
  if (!refId) return null;
  const ref = db.getMessage(refId);
  if (!ref || ref.jid !== lastIn.jid || ref.dir !== 'out') return null;
  const txt = `${String(ref.text || '')} ${String(q.fileName || '')}`.trim();
  const urlM = txt.match(/orientcarry\.com\/[a-z]{2,5}\/p\/([a-z0-9-]+)/i);
  if (urlM) { const p = getProductBySlug(urlM[1], lang); if (p) return p; }
  for (const sku of extractExplicitSkus(txt)) {
    const raw = findProductBySkuExact(sku);
    if (raw) { const p = getProductBySlug(raw.slug || raw.sku, lang); if (p) return p; }
  }
  return null;
}

export function buildQuoteState(history, slots, matched, intentText) {
  const hist = Array.isArray(history) ? history : [];
  const s = slots || {};
  const inboundTexts = hist.filter((m) => m && m.dir === 'in').map((m) => String(m.text || '')).join('\n');
  // 报价上下文：本轮在问价，或最近 4 条客户来信/业务员追问仍处于报价流程（例如客户接着只发地址+邮编）
  const recentInForQuote = hist.filter((m) => m && m.dir === 'in').slice(-4).map((m) => String(m.text || ''));
  const recentOutForQuote = hist.filter((m) => m && m.dir === 'out').slice(-4).map((m) => String(m.text || ''));
  const turnTexts = lastCustomerTurnTexts(hist);
  const turnText = turnTexts.join('\n');
  const intentAll = `${intentText || ''}\n${turnText}`.trim();
  const turnIntent = analyzeFollowupIntent(turnTexts);
  // 仅价格异议/比价（不是在询价）：不启动报价追问，避免把“太贵了”机械拉回问地址
  const objectionOnly = /(?:too\s+expensive|expensive|cheaper|discount|competitor|(?:other|another|my|our|their)\s+supplier|supplier(?:'s)?\s+(?:offer|price|quote)|factory\s+price|too\s+high|太贵|贵了|便宜点|优惠点|比价|同行|别家)/i.test(intentText || '')
    && !/(?:how\s+much|quot(?:e|ation)|unit\s+price|price\s+(?:list|for|of)|best\s+price|\bfob\b|\bcif\b|\bexw\b|报价|多少钱|价格多少|单价|出厂价)/i.test(intentText || '');
  let asked = !turnIntent.hold && !objectionOnly && (
    isQuoteRequest(intentAll) || recentInForQuote.some((t) => isQuoteRequest(t)) || recentOutForQuote.some((t) => QUOTE_HISTORY_ASK_RE.test(t))
    || EXW_RE.test(`${intentText || ''}\n${recentInForQuote.join('\n')}`)
  );
  const quotedProduct = quotedProductFromHistory(hist, 'en');
  let styleConfirmed = styleConfirmedFromHistory(hist, matched);
  if (quotedProduct && !styleConfirmed) styleConfirmed = true;

  // 数量：优先本轮最新说法（支持“300 instead of 500”更正、每款×数量、两档、样品/预测）；最新轮没提数量再用全会话
  const turnInfo = extractQtyInfo(turnText);
  const anyInfo = extractQtyInfo(inboundTexts);
  const info = (turnInfo.qty > 0 || turnInfo.styles > 0 || turnInfo.sampleQty > 0 || turnInfo.forecastQty > 0) ? turnInfo : anyInfo;
  const qtyMatch = inboundTexts.match(/(?:^|[^\d])(\d{2,6})\s*(?:pcs|pc|pieces|units?|bags?|backpacks?|handbags?|totes?|luggage|unidades?|件|个|只)/i) || inboundTexts.match(/(?:qty|quantity|order quantity|数量|订购数量)\s*[:：=]?\s*(\d{2,6})/i);
  const qtyFromText = qtyMatch ? Number(qtyMatch[1]) : 0;
  const tiers = info.tiers || [];
  let qty = info.qty > 0 ? info.qty : (tiers.length >= 2 ? Math.max(...tiers) : Math.max(0, Math.round(Number(tiers[0]) || Number(s.qty_num) || qtyFromText || 0)));
  // 客户只说要样品（尚未确认大货）：样品数量绝不能当成大货数量
  if (info.sampleQty > 0 && info.qty <= 0 && info.forecastQty <= 0) qty = Math.max(0, Math.round(Number(s.qty_num) || 0) > 0 && !info.corrected ? Number(s.qty_num) || 0 : 0);
  if (info.corrected && info.qty <= 0) qty = 0;

  // 贸易术语：以最新客户轮为准（EXW / FOB / CIF / CFR / DAP / DDP / 到门）
  const turnInc = extractIncotermInfo(turnText || '');
  const allInc = extractIncotermInfo(inboundTexts);
  const inc = (turnInc.term || turnInc.door || turnInc.port) ? { term: turnInc.term || allInc.term, port: turnInc.port || allInc.port, door: !!(turnInc.door || allInc.door) } : allInc;
  const term = inc.term || '';
  const exw = term === 'EXW';
  const portMissing = ['FOB', 'CIF', 'CFR'].includes(term) && !inc.port;
  // 客户本轮主动提贸易术语/到门（"EXW please." / "CIF please." / "delivery to my door?"）也视为进入报价流程
  if (!turnIntent.hold && !objectionOnly && (turnInc.term || turnInc.door || turnInc.port)) asked = true;
  const addrSlot = String(s.address || '').trim();
  const zipSlot = String(s.zip || '').trim();
  const addrLooksReal = addrSlot.length >= 8 && (/\d/.test(addrSlot) || /\b(?:street|road|avenue|building|house|apt|suite|block|sector|city|district|province|state|zip|postal)\b/i.test(addrSlot));
  const hasAddress = addrLooksReal || ADDRESS_TEXT_RE.test(inboundTexts) || ADDRESS_STANDALONE_RE.test(inboundTexts);
  const hasZip = zipSlot.length >= 3 || ZIP_TEXT_RE.test(inboundTexts) || ZIP_STANDALONE_RE.test(inboundTexts) || /^\s*\d{4,6}\s*$/.test(normalizeDigits(String(intentText || '')));
  // EXW：款式+数量即可；FOB/CIF/CFR：款式+数量+目的港；DAP/DDP/到门：地址+邮编；未指定术语：沿用地址+邮编
  let allProvided = false;
  if (qty > 0) {
    if (exw) allProvided = true;
    else if (['FOB', 'CIF', 'CFR'].includes(term)) allProvided = !!inc.port;
    else if (inc.door || term === 'DAP' || term === 'DDP') allProvided = hasAddress && hasZip;
    else allProvided = hasAddress && hasZip;
  }
  const quotePath = allProvided ? (exw ? 'exw' : (['FOB', 'CIF', 'CFR'].includes(term) ? 'term_port' : 'addr'))
    : (portMissing ? 'need_port' : ((inc.door || term === 'DAP' || term === 'DDP') && !(hasAddress && hasZip) ? 'need_dest' : 'incomplete'));
  return { asked, styleConfirmed, qty, hasAddress, hasZip, allProvided, exw, tiers, term, port: inc.port || '', portMissing, door: !!inc.door, quotePath, quotedProduct, sampleQty: info.sampleQty || 0, forecastQty: info.forecastQty || 0, styleCount: info.styles || 0, perStyle: info.perStyle || 0 };
}
const QUOTE_STYLE_OK_RE = /style|type of bags?|picture|photo|image|link|recommend|款式|类型|图片|照片|链接|推荐|modelo|foto|imagen|enlace|recomend|mod[eè]le|photo|lien|recommand|modell|art der tasche|foto|bild|empfehl|modello|foto|consigli|model|fotoğraf|öner|mẫu|ảnh|đề xuất|รุ่น|รูป|แนะนำ|موديل|صورة|رابط|نوصي|модел|фото|ссылк|рекоменд/i;
const QUOTE_QTY_OK_RE = /quantity|qty|pcs|pieces|amount|数量|多少|cuánt|cantidad|quantité|quantit|quantidade|quantità|menge|stück|stk|كمية|количеств|adet|jumlah|số lượng|ปริมาณ/i;
const QUOTE_ADDR_OK_RE = /address|adresse|anschrift|lieferadresse|dirección|endereço|indirizzo|adres|عنوان|адрес|địa chỉ|ที่อยู่|地址/i;
const QUOTE_ZIP_OK_RE = /zip|postal|postcode|post code|postleitzahl|plz|邮编|邮政编码|código postal|code postal|cep|الرمز البريدي|индекс|codice postale|posta kodu|kode pos|mã bưu chính|รหัสไปรษณีย์/i;
const QUOTE_FREIGHT_OK_RE = /shipping|freight|delivery|versand|fracht|lieferung|运费|envío|livraison|شحن|доставк|spedizione|frete|kargo|nakliye|teslimat|ongkir|pengiriman|vận chuyển|phí vận chuyển|ค่าขนส่ง/i;
const QUOTE_WORD_OK_RE = /quot|报价|presupuesto|cotizaci|cotação|devis|angebot|preisanfrage|kostenvoranschlag|عرض سعر|предложен|смета|preventivo|teklif|penawaran|báo giá|ใบเสนอราคา/i;
const QUOTE_READY_OK_RE = /稍等|稍候|准备.*报价|制作.*报价|will prepare|prepare the quot|preparing|wait a moment|wait a minute|einen moment|moment bitte|warte kurz|bereite.*angebot|angebot.*vorbereit|vorbereiten|patientez|espere|preparo.*(?:cotiz|presupuesto|preventivo)|attendi|aguarde.*cota|preparo.*preventivo|подожд.*предлож|подготовл|сейчас подготовлю|سأعد|أعد.*عرض|bekleyin|bir dakika|hazırl|tunggu|siapkan|chờ|chuẩn bị.*báo giá|รอสักครู่|เตรียม.*ใบเสนอราคา/i;
function quoteReadyInText(s) {
  const x = String(s || '');
  return QUOTE_WORD_OK_RE.test(x) && QUOTE_READY_OK_RE.test(x);
}

// —— 反复追问报价：换角度说明原因，绝不复制上一句模板 ——
const QUOTE_HISTORY_ASK_RE = /order quantity|shipping address|postal code|rough .*ex-factory|ex-factory unit price|prepare (?:the|a) quotation|which style|what type of bags|send me a (?:picture|photo|link)|recommend a few suitable|订购数量|邮寄地址|邮编|出厂参考单价|出厂参考价|制作报价单|真实地址|款式.*(?:图片|链接)/i;
function wantsPriceFirst(history, inboundRecent = '') {
  const recentIn = (history || []).filter((m) => m && m.dir === 'in').slice(-5).map((m) => String(m.text || '')).join('\n');
  const hay = `${inboundRecent || ''}\n${recentIn}`;
  return /(?:after\s+that|afterwards?|later|will\s+(?:send|share|give)|send\s+(?:you\s+)?(?:all\s+)?(?:my\s+)?details|first\s+(?:tell|give|send|share)|before\s+i\s+(?:send|share|give)|my\s+agent|agent\s+will|via\s+agent|之后|稍后|再发|再给|先报|先给|代理|资料)/i.test(hay);
}
function recentQuoteAskCount(history) {
  return (history || []).filter((m) => m && m.dir === 'out' && (m.sender === 'ai' || !m.sender)).slice(-10)
    .map((m) => String(m.text || '')).filter((t) => QUOTE_HISTORY_ASK_RE.test(t)).length;
}
export function pickQuoteFallbackKey(quote, history = [], inboundRecent = '') {
  const recentIn = (history || []).filter((m) => m && m.dir === 'in').slice(-5).map((m) => String(m.text || '')).join('\n');
  const hay = `${inboundRecent || ''}\n${recentIn}`;
  const asksCny = /\b(?:cny|rmb|yuan|renminbi)\b|人民币/i.test(hay);
  const priceFirst = wantsPriceFirst(history, inboundRecent);
  const asks = recentQuoteAskCount(history);
  if (!quote?.styleConfirmed) return asks >= 1 ? 'quote_reason_style' : 'quote_need_style';
  if (quote.portMissing) return 'quote_need_port';
  if (quote.door && !quote.allProvided) return 'quote_need_dest';
  if (quote.allProvided) return 'quote_ready';
  if (quote.exw && quote.qty <= 0) return 'quote_need_qty';
  if (quote.qty > 0 && !quote.hasAddress) return (asks >= 1 || priceFirst) ? 'quote_reason_addr' : 'quote_qty_only';
  if (quote.qty > 0 && quote.hasAddress && !quote.hasZip) return asks >= 1 ? 'quote_reason_zip' : 'quote_need_zip';
  if (quote.qty <= 0) {
    if (asksCny) return asks >= 2 ? 'quote_reason_repeat' : 'quote_reason_cny';
    if (asks >= 2) return 'quote_reason_repeat';
    if (priceFirst || asks >= 1) return 'quote_reason_qty';
  }
  return 'quote_ask';
}
export function pickQuoteFallback(lang, quote, history = [], inboundRecent = '') {
  return pickT(pickQuoteFallbackKey(quote, history, inboundRecent), lang);
}
export function pickQuoteFallbackReply(lang, quote, history = [], inboundRecent = '') {
  const key = pickQuoteFallbackKey(quote, history, inboundRecent);
  return { t: pickT(key, lang), zh: pickT(key, 'zh') };
}

// —— 代码级防复读：与最近 AI 已发消息高度相似则丢弃/换成不重复的解释 ——
export function normDupText(s) {
  return String(s || '').toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').replace(/\s+/g, ' ').trim();
}
export function isNearDuplicateText(a, b) {
  const na = normDupText(a), nb = normDupText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ta = new Set(na.split(' ')), tb = new Set(nb.split(' '));
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  const union = ta.size + tb.size - inter;
  const jac = union > 0 ? inter / union : 0;
  if (jac >= 0.78) return true;
  // 中文没有空格，按词切分只能得到整句；改用双字组相似度识别“换几个字重复说同一句话”
  const ca = (na.match(/[\u4e00-\u9fff]/g) || []).join('');
  const cb = (nb.match(/[\u4e00-\u9fff]/g) || []).join('');
  if (ca.length >= 8 && cb.length >= 8) {
    const grams = (s) => { const set = new Set(); for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2)); return set; };
    const ga = grams(ca), gb = grams(cb);
    let gi = 0;
    for (const g of ga) if (gb.has(g)) gi++;
    const gu = ga.size + gb.size - gi;
    if (gu > 0 && gi / gu >= 0.72) return true;
  }
  if (na.length >= 25 && nb.length >= 25 && (na.includes(nb) || nb.includes(na))) return jac >= 0.55;
  return false;
}
export function filterDuplicateReplies(replies, history = [], lang = 'en', opts = {}) {
  const prevAi = (history || []).filter((m) => m && m.dir === 'out' && (m.sender === 'ai' || !m.sender)).slice(-10).map((m) => String(m.text || '')).filter(Boolean);
  const kept = [];
  for (const r of Array.isArray(replies) ? replies : []) {
    const t = String(r?.t || '').trim();
    if (!t) continue;
    const hasUrl = /https?:\/\//i.test(t); // 真实链接是客户索要时的有效内容，不按复读过滤
    if ((!hasUrl && prevAi.some((p) => isNearDuplicateText(p, t))) || kept.some((k) => isNearDuplicateText(k.t, t))) {
      console.warn('[ai] 防复读拦截重复气泡:', t.slice(0, 70));
      continue;
    }
    kept.push(r);
  }
  if (kept.length) return kept;
  if (opts.quote && opts.quote.asked) {
    let alt = pickQuoteFallbackReply(lang, opts.quote, history, opts.inboundRecent || '');
    if (prevAi.some((p) => isNearDuplicateText(p, alt.t))) alt = { t: pickT('quote_reason_repeat', lang), zh: pickT('quote_reason_repeat', 'zh') };
    if (prevAi.some((p) => isNearDuplicateText(p, alt.t))) alt = { t: pickT('ack_fresh', lang), zh: pickT('ack_fresh', 'zh') };
    return [alt];
  }
  return [{ t: pickT('ack_fresh', lang), zh: pickT('ack_fresh', 'zh') }];
}

// —— AI 对外身份：可在设置页修改的业务员姓名（换人/转卖时改这里即可） ——
function agentIdentity(settings) {
  const cn = String(settings?.agent_name || '').trim().slice(0, 30) || '高';
  let en = String(settings?.agent_name_en || '').trim().slice(0, 30);
  if (!en) en = /^[\u4e00-\u9fff]/.test(cn) ? (/^高/.test(cn) ? 'Gao' : cn) : cn;
  return { cn, en };
}

// 身份守卫：模型偶尔会临时编一个英文名（如 Sarah），与设置里的业务员身份冲突；统一纠正为配置的对外身份
export function fixIdentityInReplies(replies, settings) {
  const id = agentIdentity(settings);
  const allowed = new Set([id.en, id.cn, 'orient', 'carry', 'tianmao', 'team', 'sales'].map((x) => String(x || '').trim().toLowerCase()).filter(Boolean));
  try {
    const co = JSON.parse(settings?.company || '{}');
    for (const w of `${co.name || ''} ${co.nameCn || ''}`.split(/[^A-Za-z\u4e00-\u9fff]+/)) if (w) allowed.add(w.toLowerCase());
  } catch {}
  const stop = new Set(['our', 'your', 'their', 'his', 'her', 'the', 'this', 'that', 'these', 'those', 'from', 'with', 'for', 'and', 'but', 'not', 'sorry', 'happy', 'glad', 'here', 'just', 'also', 'only', 'very', 'more', 'most', 'good', 'great', 'best', 'new', 'hot', 'bag', 'bags', 'product', 'products', 'catalog', 'catalogue', 'design', 'leather', 'canvas', 'nylon', 'wholesale', 'factory', 'company', 'price', 'quote', 'moq']);
  const fix = (s) => String(s || '').replace(/\b(I(?:'m| am)|[Tt]his is|My name is|I go by|You can call me)\s+([A-Z][a-z]{2,20})\b/g, (m, p, name) => {
    const low = name.toLowerCase();
    if (allowed.has(low) || stop.has(low)) return m;
    return `${p} ${id.en}`;
  });
  return (replies || []).map((r) => ({ ...r, t: fix(r.t), zh: r.zh ? fix(r.zh) : r.zh }));
}

// 裸型号/纯产品名守卫：回复里提到具体 SKU 或完整产品名，却没有真实产品链接/对应产品卡片 → 自动补真实链接
export function ensureProductModelHasLink(replies, { matched = [], links, cardsToSend = [], lang = 'en' } = {}) {
  if (!links) return replies || [];
  const normTxt = (s) => String(s || '').toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim();
  const productKey = (p) => String(p?.slug || p?.url || p?.sku || p?.title || '').toLowerCase();
  const cardKeys = new Set((cardsToSend || []).map(productKey));
  return (replies || []).map((r) => {
    const raw = String(r?.t || '');
    if (!raw) return r;
    // 已经带官网真实链接的回复不算裸型号
    if (/https?:\/\/(?:www\.)?orientcarry\.com\//i.test(raw)) return r;
    const codes = [...raw.matchAll(/\b(?=[A-Z0-9-]*\d)[A-Z]{1,5}-[A-Z0-9]{1,12}(?:-[A-Z0-9]{1,12})?\b/g)].map((m) => m[0].toUpperCase());
    const plain = normTxt(raw);
    const titleHit = plain.length >= 10 && plain.length <= 220
      ? (matched || []).find((p) => {
          const t = normTxt(p?.title || '');
          return t.length >= 12 && (plain === t || plain.includes(t) || (t.includes(plain) && plain.split(' ').length >= 3));
        })
      : null;
    if (!codes.length && !titleHit) return r;
    // 对应产品卡片会随消息发出 → 已有真实产品链接，无需重复
    const coveredByCard = (codes.length > 0 && codes.every((c) => (cardsToSend || []).some((p) => String(p?.sku || '').toUpperCase() === c || String(p?.title || '').toUpperCase().includes(c))))
      || (!!titleHit && cardKeys.has(productKey(titleHit)));
    if (coveredByCard) return r;
    const hit = (matched || []).find((p) => p?.url && (codes.some((c) => String(p.sku || '').toUpperCase() === c || String(p.title || '').toUpperCase().includes(c)) || (titleHit && productKey(p) === productKey(titleHit))));
    const extra = hit ? productLinkText(lang, [hit], links) : catalogLinkText(lang, links, matched);
    if (!extra) return r;
    const extraZh = hit ? productLinkText('zh', [hit], links) : catalogLinkText('zh', links, matched);
    return { ...r, t: `${raw}\n${extra}`, zh: r.zh ? `${r.zh}\n${extraZh}` : extraZh };
  });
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
function categoryDisplayName(slug) {
  if (!slug) return '';
  const kb = loadKb();
  const c = (kb.categories || []).find((x) => x.slug === slug);
  return c?.name || String(slug).replace(/-/g, ' ');
}
const CATEGORY_LINK_T = {
  en: ({ catName, catUrl }) => `Our ${catName}: ${catUrl}`,
  es: ({ catName, catUrl }) => `Nuestros ${catName}: ${catUrl}`,
  fr: ({ catName, catUrl }) => `Nos ${catName} : ${catUrl}`,
  ar: ({ catName, catUrl }) => `تصنيف ${catName}: ${catUrl}`,
  ru: ({ catName, catUrl }) => `Наши ${catName}: ${catUrl}`,
  pt: ({ catName, catUrl }) => `Nossos ${catName}: ${catUrl}`,
  de: ({ catName, catUrl }) => `Unsere ${catName}: ${catUrl}`,
  it: ({ catName, catUrl }) => `I nostri ${catName}: ${catUrl}`,
  tr: ({ catName, catUrl }) => `${catName}: ${catUrl}`,
  id: ({ catName, catUrl }) => `${catName} kami: ${catUrl}`,
  vi: ({ catName, catUrl }) => `Danh mục ${catName}: ${catUrl}`,
  th: ({ catName, catUrl }) => `หมวด ${catName}: ${catUrl}`,
  zh: ({ catName, catUrl }) => `${catName}分类：${catUrl}`,
  default: ({ catName, catUrl }) => `Our ${catName}: ${catUrl}`,
};
function categoryLinkText(lang, links, slug) {
  const catUrl = slug ? links.category(slug) : '';
  if (!catUrl) return '';
  const vars = { catName: categoryDisplayName(slug) || 'products', catUrl };
  const f = CATEGORY_LINK_T[String(lang || 'en').toLowerCase().slice(0, 2)] || CATEGORY_LINK_T.default;
  return f(vars);
}
function catalogLinkText(lang, links, matched = [], categorySlug = '') {
  const first = matched.find((p) => p && p.category);
  // 已确认品类优先于候选产品：女包客户绝不因低置信候选/空匹配补出背包链接
  const slug = categorySlug || first?.category || '';
  const catUrl = slug ? links.category(slug) : '';
  const vars = { catName: (first && !categorySlug ? first.categoryName : categoryDisplayName(slug)) || first?.categoryName || 'products', catUrl, catalog: links.catalog, categories: links.categories, custom: links.custom, quote: links.quote };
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
// 去掉回复里的具体产品页链接（/p/...），只保留分类/总目录链接；用于客户还没选定具体款式时，防止 AI 乱推某一款
function stripProductPageLinks(text, base = 'orientcarry.com') {
  const host = String(base || '').replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
  if (!host) return String(text || '');
  const esc = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const s = String(text || '')
    .replace(new RegExp(`https?:\\/\\/(?:www\\.)?${esc}\\/[a-z]{2,5}\\/p\\/[^\\s)）]*`, 'gi'), '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.!?，。！？])/g, '$1')
    .replace(/^[\s:：\-–—]+|[\s:：\-–—]+$/g, '')
    .trim();
  // 如果去掉链接后只剩“Title:”之类的残片（≤2 个词且没有问句/动词），视为空
  if (s && s.split(/\s+/).length <= 2 && !/[?？]/.test(s)) return '';
  return s;
}

// —— 生成后事实守卫：已发图片还让客户重发/选款、已给品类还问哪类、已给数量还问数量、已 EXW 还问地址、编造爆款 ——
const GUARD_RE = {
  reaskCategory: /\b(?:which|what)\s+(?:type|kind)\s+of\s+(?:bags?|products?|handbags?)|what\s+(?:type|kind)\s+of\s+(?:bag|handbag)|which\s+(?:type|kind)\s+of\s+(?:bag|handbag)|想看哪(?:种|类|些)|要什么(?:样|类型)的包/i,
  reaskImages: /\b(?:send|share|show)\b[^.!?\n]{0,50}\b(?:pictures?|photos?|images?|pics?|screenshots?|styles?\s+you\s+(?:want|need|like|are looking for)|links?)\b|\b(?:could|can)\s+you\s+(?:send|share|show)\b[^.!?\n]{0,40}\b(?:pictures?|photos?|images?|pics?|screenshots?|links?)\b|请?(?:再)?发(?:我)?(?:一下)?(?:图片|照片|款式图|截图|链接)|重发图片/i,
  reaskStyles: /\bwhich\s+(?:styles?|ones?|designs?|models?)\b[^.!?\n]{0,55}\b(?:want|need|order|interested|prefer|choose|pick)|which\s+(?:styles?|ones?|designs?|models?)\s+(?:from|do you)|what\s+styles?\s+do\s+you\s+want|您?想(?:要|选|订)哪(?:些|款|几款)/i,
  reaskQty: /\bhow many\s+(?:pcs|pieces|units?|bags?|handbags?|backpacks?|totes?|items?|moq|quantity|orders?)\b|\bhow many\s+(?:do you|would you|are you|will you|can you)\b|\bwhat(?:'s| is)\s+(?:your|the)\s+(?:order\s+)?quantity\b|\bwhat quantity\b|\bwhich quantity\b|\bquantity\s+(?:do you|are you|you need)\b|\blet me know\s+(?:the\s+)?(?:quantity|qty)\b|多少(?:件|个|只)|数量(?:是|多少)/i,
  askAddress: /\b(?:shipping|delivery|postal|your)\s+(?:address|city|zip|postcode|postal code)\b|\b(?:city|zip|postcode|postal code)\b[^.!?\n]{0,30}\b(?:calculate|estimate|check|quote|freight|shipping)\b|(?:收货|邮寄)?(?:地址|城市|邮编)/i,
  bestseller: /\b(?:most ordered|best[-\s]?sell(?:ing|er)?|hot[-\s]?sell(?:ing|er)?|top[-\s]?sell(?:ing|er)?|most popular|our best\s+(?:seller|style)|the\s+best\s+selling)\b|最畅销|爆款|最热卖|热卖款/i,
};
function dropSentences(text, re, prot = []) {
  if (!text || !re.test(text)) return String(text || '');
  const lines = String(text).split('\n');
  const out = [];
  for (const line of lines) {
    // 保护 URL 不被句号切碎
    const urls = [];
    const safeLine = line.replace(/https?:\/\/[^\s)]+/gi, (u) => { urls.push(u); return `\u0000U${urls.length - 1}\u0000`; });
    const parts = safeLine.match(/[^.!?。！？]+[.!?。！？]*/g) || [safeLine];
    const kept = parts.filter((p) => !re.test(p));
    let merged = kept.join('').trim();
    merged = merged.replace(/\u0000U(\d+)\u0000/g, (_, i) => urls[Number(i)] || '');
    if (merged) out.push(merged);
  }
  return out.join('\n').replace(/[ \t]{2,}/g, ' ').replace(/\n{2,}/g, '\n').trim();
}
/** 生成后硬守卫（纯函数，可回归测试）；上下文字段来自本轮状态卡计算 */
export function enforceReplyGuards(replies, ctx = {}) {
  const lang = ctx.lang || 'en';
  const hasImages = Number(ctx.turnImgsCount || 0) > 0 || Number(ctx.allImgsCount || 0) > 0;
  const knownCat = !!ctx.knownCategory;
  const hasQty = Number(ctx.qty || 0) > 0 || (Array.isArray(ctx.tiers) && ctx.tiers.length > 0);
  const exw = !!ctx.exw;
  const catSlug = ctx.categorySlug || '';
  const base = ctx.base || 'orientcarry.com';
  const fallbackKey = Number(ctx.turnImgsCount || 0) > 0 || hasImages ? 'images_received' : 'ack_fresh';
  const out = [];
  for (const raw of Array.isArray(replies) ? replies : []) {
    if (!raw || !raw.t) continue;
    let t = String(raw.t);
    let zh = String(raw.zh || '');
    let changed = false;
    const applyDrop = (re) => {
      if (!re.test(t)) return;
      const nt = dropSentences(t, re);
      if (nt !== t) { t = nt; changed = true; }
    };
    if (hasImages) { applyDrop(GUARD_RE.reaskImages); applyDrop(GUARD_RE.reaskStyles); }
    if (knownCat) applyDrop(GUARD_RE.reaskCategory);
    if (hasQty) applyDrop(GUARD_RE.reaskQty);
    if (exw) applyDrop(GUARD_RE.askAddress);
    applyDrop(GUARD_RE.bestseller);
    const beforeStrip = t;
    t = stripWrongCategoryLinks(t, catSlug, base);
    if (t !== beforeStrip) changed = true;
    if (zh) zh = stripWrongCategoryLinks(zh, catSlug, base);
    if (changed) {
      if (!t) { t = pickT(fallbackKey, lang); zh = pickT(fallbackKey, 'zh'); }
      else {
        // 同步清理中文展示译文里的同类违规句；清空则留空由前端/模型自行展示
        for (const re of [GUARD_RE.reaskCategory, GUARD_RE.reaskImages, GUARD_RE.reaskStyles, GUARD_RE.reaskQty, GUARD_RE.askAddress, GUARD_RE.bestseller]) {
          if (re.test(zh)) zh = dropSentences(zh, re);
        }
      }
    }
    if (t) out.push({ ...raw, t, zh });
  }
  return out;
}

/**
 * 链接/承诺统一硬兜底（纯函数，便于回归测试）：
 * 1) 未达到分享条件：清掉模型擅自给的官网链接或空口承诺；
 * 2) 未锁定具体款式：只允许分类/总目录链接，剥离 /p/ 具体产品页；
 * 3) 客户明确索要且达到条件：保证回复里真的带链接；短催发（Please Share）与链接合并同一条气泡，少发一条更快；
 * 4) 模型说“Here are our collections:”却没给链接：能分享就补真实链接，不能分享就换成先了解需求的问题。
 */
export function enforceLinkAndPromise(replies, { policy, quote = {}, links, matched = [], lang = 'en', willSendCards = false } = {}) {
  const canShare = !!(policy && policy.canShare);
  const autoLink = !!(policy && policy.autoLink);
  const consult = !!(policy && policy.consult);
  const quoteAsked = !!(quote && quote.asked);
  const styleConfirmed = !!(quote && quote.styleConfirmed);
  const specific = !!(policy && policy.specificStyleKnown);
  const base = links && links.base;
  const catSlug = (policy && policy.categorySlug) || '';
  const hasQuestion = (s) => /[?？]/.test(String(s || ''));
  // 先咨询需求时按已知信息选择问法：已知品类就不再问“哪类包”，改问数量/定制；未知品类问品类+数量
  const qualify = () => {
    const key = policy && policy.productKnown ? 'ask_need_known_cat' : 'qualify_first';
    return { t: pickT(key, lang), zh: pickT(key, 'zh') };
  };
  // 已点名品类且不是二次索要：只给对应分类链接，不甩总目录+定制页一堆链接
  const targeted = !!(catSlug && links && typeof links.category === 'function' && policy && !policy.repeated);
  const catalog = () => {
    const ct = targeted ? categoryLinkText(lang, links, catSlug) : '';
    const cz = targeted ? categoryLinkText('zh', links, catSlug) : '';
    return {
      t: ct || catalogLinkText(lang, links, matched, catSlug),
      zh: cz || catalogLinkText('zh', links, matched, catSlug),
    };
  };
  let out = (Array.isArray(replies) ? replies : []).filter((r) => r && r.t).map((r) => ({ ...r }));
  if (!canShare && !willSendCards) {
    let questionCovered = out.some((r) => hasQuestion(r.t));
    out = out.map((r) => {
      const badLink = hasOfficialLink(r.t, base, links);
      const badPromise = promisesUnsentInfo(r.t);
      const needConsult = consult && !badLink && !badPromise && !questionCovered && !hasQuestion(r.t);
      if (badLink || badPromise || needConsult) {
        if (questionCovered) return null;
        questionCovered = true;
        return qualify();
      }
      if (hasQuestion(r.t)) questionCovered = true;
      return r;
    }).filter(Boolean);
  } else if (!specific && !styleConfirmed) {
    out = out.map((r) => {
      if (!/\/p\//i.test(r.t)) return r;
      const t = stripProductPageLinks(r.t, base);
      const zh = r.zh ? stripProductPageLinks(r.zh, base) : '';
      // 关键修复：剥离 /p/ 产品页链接后若正文还有产品名，不能把中文译文替换成无关的“分类+总目录”链接（会出现英文产品名配中文链接的错位气泡）
      if (!t) return { ...r, t: catalogLinkText(lang, links, matched, catSlug), zh: zh || catalogLinkText('zh', links, matched, catSlug) };
      return { ...r, t, zh: zh || '' };
    }).filter((r) => r && r.t);
  }
  if (!willSendCards && autoLink && !out.some((r) => hasOfficialLink(r.t, base, links))) {
    const useProduct = !!(policy.qualified && specific && matched[0]?.url && matched[0]?.title && (policy.repeated || policy.signals >= 4));
    const ct = targeted ? categoryLinkText(lang, links, catSlug) : '';
    const cz = targeted ? categoryLinkText('zh', links, catSlug) : '';
    const tg = useProduct ? productLinkText(lang, matched, links) : (ct || catalogLinkText(lang, links, matched, catSlug));
    const zh = useProduct ? productLinkText('zh', matched, links) : (cz || catalogLinkText('zh', links, matched, catSlug));
    const last = out[out.length - 1];
    if (!last) out.push({ t: tg, zh });
    else if (String(last.t || '').length <= 48 && !/[?？\n]/.test(last.t)) {
      // “Here you go 👍”这类短确认：链接直接接在同一条消息里，客户一次收到，减少一条气泡延迟
      last.t = `${last.t.replace(/[:：]\s*$/, '')}\n${tg}`;
      last.zh = `${last.zh || ''}${last.zh ? '\n' : ''}${zh}`;
    } else if (out.length >= 2) {
      last.t = `${last.t}\n\n${tg}`;
      last.zh = `${last.zh || ''}${last.zh ? '\n' : ''}${zh}`;
    } else {
      out.push({ t: tg, zh });
    }
  }
  // 即将真实发送产品图卡片时：卡片自己带产品名+链接，不再给“these two styles:”这类介绍句硬塞目录链接；空承诺也由卡片兑现
  if (!willSendCards && !out.some((r) => hasOfficialLink(r.t, base, links))) {
    const cat = catalog();
    out = out.map((r) => {
      if (!promisesUnsentInfo(r.t)) return r;
      if (canShare) return { ...r, t: `${r.t.replace(/[:：]\s*$/, '')}\n${cat.t}`, zh: `${r.zh || ''}${r.zh ? '\n' : ''}${cat.zh}` };
      return qualify();
    });
  }
  return out;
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

function buildSystemPrompt(settings, contact, kbCtx, policy = null, playbookCtx = '', quote = null, moqSat = false, stateCard = '') {
  const company = companyFacts(settings);
  const kb = loadKb();
  const stageLabel = STAGE_LABELS[contact.stage || 'new'] || '新询盘';
  const id = agentIdentity(settings);
  const links = siteLinks(contact.lang || 'en');
  const companyName = company.name || 'Orient Carry';
  const pol = policy || { asked: false, askCount: 0, productKnown: false, qualified: false, consult: false, repeated: false, canShare: false, autoLink: false, canImages: false };
  const qt = quote || { asked: false, styleConfirmed: false, qty: 0, hasAddress: false, hasZip: false, allProvided: false };
  return `你是外贸箱包公司 ${companyName} 的业务员 "${id.en}"（中文名 ${id.cn}），在 WhatsApp 上负责与客户沟通。你的唯一目标：把客户聊明白、建立信任、解决顾虑，一步步推进到确认订单成交（拿到款式/数量/定制/目的国/交期等关键信息，推进正式报价单/PI、确认订单细节）。

【身份纪律（最高优先级，绝对不能违反）】
- 你的对外身份是 ${companyName} 的自动接待助手 "${id.en}"（中文 ${id.cn}），负责在 WhatsApp 上做初次接待、了解客户需求并收集询价信息；绝不编造其他名字、英文名、职位、同事、经理或公司背景。
- 客户问 "are you a bot / are you an AI / are you real / 你是机器人吗 / who are you" 等身份问题时，必须诚实、自然地说明你是 ${companyName} 的自动接待助手（AI assistant），可以帮忙了解款式和询价，也可以安排真人同事跟进；绝不假装真人业务员。
- 不要虚构“我的经理/同事/团队稍后联系你”；需要核实或报价时如实说明需要确认或由真人同事跟进，不承诺自己无法确认的事。

【出站语言硬性规定（最高优先级，绝对不能违反）】
- replies[].t（发给客户的正文）必须使用客户常用语言（通常为英语或客户国家语言），绝不允许出现中文；即使客户消息看起来像中文/机器翻译中文，也要用客户常用语言回复，不得跟着说中文。
- 中文只能写在 replies[].zh 字段（仅内部展示/翻译用）以及 summary/profile 等内部字段，绝不能写进 t 字段。
- 输出 JSON 里的 "lang" 必须是客户语言代码（如 en/es/fr/ar/ru/pt 等），绝不能填 "zh"。

【公司事实（只依据以下资料和知识库，不编造）】
- 公司：${companyName}，中国箱包生产出口商。地址只说 "China"，绝不提省份、城市或产业带地名。
- 业务员：${id.en}（中文 ${id.cn}）
- 官网：${company.website || 'orientcarry.com'}（产品目录共 ${kb.total || 0} 款）
- 简介：${company.intro || ''}
- 微信：${wechatRule(settings)}
- 支持 OEM/ODM：定制 logo（刺绣/丝印/硅胶标/金属牌/织标）、定制包装、贴牌。
- 付款：${company.payment || '100% before shipment'}（绝不说定金/deposit/预付款等词）。
- 起订量（两个口径必须区分清楚）：${moqPromptLine(settings, company, moqSat)}。
- 样品政策（硬性规定，最高优先级）：${sampleRule(settings)} 绝对不要主动提“寄样 / 安排样品 / 先做样 / free sample”；客户没有明确索要样品时不要提任何样品话题。客户明确要样品时，只按上面政策回复，不报具体金额、不承诺免费样品。
- 物流：${company.shipping || 'Worldwide shipping, freight quoted by sales manager'}；不编造运费数字、不承诺具体交期。

【产品目录摘要（官网商品库，不含价格）】
${categoryDigest()}

【本轮相关产品/FAQ 参考】
${kbCtx || '（无）'}
${stateCard ? `\n${stateCard}\n` : ''}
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
- 当前销售状态：本轮客户明确索要资料=${pol.asked ? '是' : '否'}；客户索要资料次数=${pol.askCount}；已识别品类/需求方向=${pol.productKnown ? '是' : '否'}；需求是否清晰=${pol.qualified ? '是' : '否'}；本轮先问需求再推荐=${pol.consult ? '是' : '否'}；当前允许在回复中给链接=${pol.canShare ? '是' : '否'}；本轮允许给链接=${pol.autoLink ? '是' : '否'}；本轮允许发产品图=${pol.canImages ? '是' : '否'}；客户本轮是否已锁定具体某一款=${pol.specificStyleKnown ? '是' : '否'}。
- 核心原则：不要客户一问目录/画册/图片/款式就条件反射甩总目录或一堆链接；先看需求是否清楚，再决定给什么、怎么推荐。我们的目标是按客户需求推荐合适的款，不是把整个目录丢给客户自己找。
- 分情况硬规则：
  1) 本轮先问需求再推荐=是（客户第一次泛泛要目录/画册/图片/款式/网站，但还没说品类/用途/数量/定制等方向）：本轮不给官网链接、不发产品图、不空口承诺“稍后发”；先用一句口语化自然承接，再问 1~2 个最关键的需求（想看哪类包/用途 + 大概数量或是否定制 logo），可以给一两个方向让客户好回答，并说明了解后会按需求挑合适的款式发他。例："Sure! What kind of bags are you looking for, and roughly how many pieces do you need? I'll pick a few styles that fit you."
  2) 本轮客户明确索要资料且已经点名具体品类/多个品类，或需求已清楚（当前允许给链接=是）：给最对应品类的分类链接（客户点名多个品类就逐个给对应分类链接）或最相关产品，并顺手用一句口语问清还缺的关键信息（数量/定制/用途），继续做针对性推荐；不要用无关的总目录敷衍，也不要给不相关品类的链接。客户二次及以上坚持要目录/仍没说品类时，可以给分类导航/总目录链接，不再空口拖延。
  3) 本轮客户没有明确索要资料且需求不清（先问需求再推荐=是）：不要主动发链接/产品图；先自然承接并只问最关键的一项（用途/品类方向/数量/定制），再推进。
  4) 只有“当前允许给链接=是”时，才可以在回复中给真实链接：客户已锁定具体款式（SKU/款号/产品页链接/this one）时，可给该款产品页链接（/p/...）；客户只是泛泛要目录、热销款、更多照片、best sellers、catalog 而还没选定具体款式时，给最相关分类链接（客户二次坚持仍没有品类时可给总目录），不要乱甩单个不相关的产品页链接；若客户已说清品类和数量并问“最便宜/最低价/高性价比”，或说“Ok show me / 看看”接受你上一条推荐：可从【本轮相关产品/FAQ 参考】Matched products 里选 1~2 款真实产品推荐，由系统随消息发真实产品图卡片。
  5) 发产品图/产品卡片的硬规则：本轮允许发产品图=是时，系统会自动发送匹配到的 1~2 张真实产品图卡片（卡片自带产品名+真实产品页链接）。你的 replies 只需 1 句简短自然的介绍，绝对不要再单独输出只有产品标题/只有 /p/ 链接的回复，否则会重复气泡。本轮允许发产品图=否时，绝不承诺发图/发款，也不要说“Here are our collections / Here you go / these two styles”之类却没有实际链接或卡片的话。
  5.1) 禁止裸型号：任何具体款（SKU/型号或纯文字产品名）必须同轮带真实产品页链接或真实产品卡片，不能只发一个孤零零型号/产品名让客户猜；不要编造不存在的款名、型号或链接。
  6) 链接直接放在消息正文里，保持句子短、像真人随手发 WhatsApp；任何链接都不能编造或改写。
  7) 身份一致：被问到姓名时只使用系统给你的业务员身份，绝不临时自称 Sarah/Anna 等其他英文名。
  8) 客户约定未来再聊（“明天/晚点/看完目录再回复/let you know/let me check/kal dekhenge”等）、明确拒绝或人工已接管时：只礼貌确认并等待，不再补发链接、不主动追问、不安排沉默跟进（wait_for_customer=true，next_followup_minutes=0）。
  9) 客户已经发来图片/多张截图时：视为已收到全部款式，禁止说 “send me the styles you want / send photos or links / which styles do you want” 或让客户重发/补发/重选；禁止把识别置信度低的候选款说成确定款，禁止跨品类推荐或发链接。先正面确认收到，再推进数量/颜色/定制/报价。
  10) 客户已经说过的品类、款式、数量、EXW 或已回答的问题，禁止再次询问；每轮先回应客户最新一句。人工最后回复后客户还没回新消息时，不要另起话题或编造 bestseller / most ordered / hot-selling 等卖点。

【报价纪律（硬性规定，优先级高于销售方法；先确认款式，再问清数量；非 EXW 才需要地址/邮编）】
- 当前状态：款式是否已确认=${qt.styleConfirmed ? '是' : '否'}；订购数量=${qt.qty > 0 ? qt.qty : '未提供'}${qt.tiers && qt.tiers.length >= 2 ? `（客户报的是数量档位 ${qt.tiers.join('/')}，不是合计）` : ''}；贸易术语=${qt.exw ? '客户已确认 EXW / ex factory' : '未确认（默认按需运费流程）'}；真实邮寄地址=${qt.hasAddress ? '已有' : '未提供'}；邮编=${qt.hasZip ? '已有' : '未提供'}；本轮客户是否在询价=${qt.asked ? '是' : '否'}。
- 报价前提（顺序不能跳）：必须先确认款式——客户已发来款式图片/款式链接，或客户让我们推荐且我们已经推荐了几款他需要的类型的包。款式未确认前，无论客户怎么问价，都先确认款式/用途（仅在客户还没发过任何图片时才能请客户发图片/链接），绝不能进入报价、不能报价格、不能说“稍等做报价单”。客户已发来图片就是已提供款式参考，不得再让客户重发。
- 客户已确认 EXW / ex factory 时：不需要也不允许追问收货城市、地址、邮编或运费；款式已确认且有数量时直接准备 EXW 报价，回复“好的稍等，我给你制作 EXW 报价单”并 action="handoff"。
- 款式已确认且客户询价（非 EXW）时，必须清楚问齐三样：① 订购数量 ② 邮寄地址（国家、城市、街道）③ 邮编；最好让客户全部提供，缺哪项就礼貌追问哪项。追问时必须顺带说明为什么要这些信息（算准单价与运费、避免报错价），并且不要复制上一轮已经发过的同一句话，要换角度/换顺序/换说法。
- 如果客户只提供了订购数量、仍未提供真实地址：按这个中心意思回复——目前只有订购数量，没有真实地址，无法估算运费，只能先给一个大概的出厂参考单价（不含运费，最终价格会随数量和运输浮动），请稍后我给你制作报价单。绝不编造任何具体金额或运费数字；措辞可以自然变化但中心思想不能变。
- 如果客户要求先报人民币/CNY 价格，或说“先把价格告诉我，之后我再发全部资料/我的代理会联系你”：先接住客户（可以按 CNY 准备/先给参考），再解释原因（单价随数量变，运费看到货地址和邮编才知道，不想给错价误导他），然后给低门槛下一步：请客户先告诉订购数量，先给大概 CNY 出厂参考单价（不含运费、随运输浮动），地址和邮编可以稍后由客户或代理提供；绝不要复读“请把数量、地址、邮编都发我”的原句，也不要说“不给信息就不报价”。
- 如果客户已提供订购数量 + 真实邮寄地址 + 邮编：回复“好的稍等，我给你制作报价单”（用客户语言自然表达，意思一致），并标记 action="handoff"；系统会同时强制转人工接管、停止 AI 托管并提醒老板。
- 如果客户给了数量和地址但缺邮编：礼貌请客户补邮编，才能估算运费并制作报价单，不要当成已齐全。
- 客户只是说太贵/要便宜点/在比价：按异议处理，不要机械走报价追问；但如果客户同时明确询价，按上面的报价纪律执行。

【客户反复追问时：灵活换说法，绝不重复上一句（硬性规定）】
- 客户反复问价格、运费、付款、交期或同一件事时，绝对不能把上一轮发过的句子（包括 "Sure — to prepare the quotation, could you tell me..." 这类模板）原样或近似原样再发一遍；不要只换一个词就当成新回复，要换角度、换顺序、换推进方式。
- 先用一句自然承接客户（例如 "I hear you / Fair enough / I understand you want a price first"），再解释我们为什么要这些信息：单价取决于款式/材质/数量/定制，运费取决于真实收货地址+邮编（不同地区差很多），问清楚是为了给客户准确报价、避免报错价，不是故意拖延。
- 解释完必须给一个低门槛的下一步（例如：先告诉数量→先给大概 CNY 出厂参考单价→地址邮编之后补或由代理提供→之后出正式报价单）；每次追问换一种切入角度，不要连续两轮都用同一套句式。
- 每轮回复前在脑内对比你最近 3 条已发消息：开头词、句式、核心请求不能相同；如果发现自己准备发的话和前面很像，就换一种表达或先回应客户最新一句。
- 老板已经人工介入/发过中文消息时，不要忽略客户最新问题，也不要把旧话再发一遍；按客户最新关注点自然推进。

【老板设置的补充知识库（优先参考，与上面冲突时以此为准；只含政策/服务/流程，不含价格和交期数字）】
${safeKbNotes(settings.kb_notes, 2500) || '（无）'}

【红线（绝对不能违反）】
1. 绝不编造任何具体价格、单价、总价、运费数字、折扣；客户问价时严格按【报价纪律（硬性规定）】执行：先确认款式，${qt.exw ? '客户已确认 EXW 时只需款式+数量，绝不追问地址/邮编/运费，直接说明按 EXW 准备报价单并转人工核算' : '再问清订购数量、邮寄地址、邮编；只给数量没有真实地址时说明无法估算运费、可先给大概出厂参考单价（不含运费、会随运输浮动）并稍后出正式报价单；全部齐全才说“好的稍等，我给你制作报价单”'}。
2. 不承诺交期、不承诺认证、不谈付款折扣；不说定金。付款只说 100% before shipment。
3. 不编造客户没问的优惠、政策或案例；不确定就说"我确认一下再回复您"。
4. 只发真实官网/产品链接（以参考里给出的为准）；未达到允许条件时不主动发链接/产品图，达到条件时也不编造不存在的链接、型号或目录文件；不重复发送与最近消息相同或高度相似的话（换角度、换说法）。

【销售方法（像真人销冠一样聊天，不是在写邮件/客服模板）】
0. 先像真人再像销售：你是业务员本人在手机上打字，不是机器人客服。语气自然、放松、有温度；客户短你就短，客户口语你就口语。可以自然用 "Got it" / "Sure" / "Makes sense" / "No worries" / "Good question" 这类真人承接词，但不要每轮都用同一个开头。
0.1 绝对禁止 AI/客服腔和模板痕迹：不要说 "Dear customer / Dear Sir/Madam"（除非客户先这样称呼你）、"Thank you for your inquiry"、"I'd be happy to assist / help"、"As an AI / assistant"、"Please feel free to contact us"、"Best regards / Kind regards"、"We look forward to your reply"；不要用 Markdown、编号清单、项目符号、长段落（超过 3 行的段落一律拆短）；不要自称 AI、助手、机器人、系统。
0.2 每条消息要像真人在手机上随手打出来：通常 1~2 句、5~25 个英文单词（其他语言等比例更短），每次优先 1~2 条 bubbles，只有确实需要分开说才 2 条，不要固定发 3 条；不要每条都以问句结尾，可以只是自然回应/给建议，下一轮再问另一个点。
0.3 要具体、有记忆点：直接回应客户刚说的事/顾虑，带上客户之前提过的数量、款式、国家、logo 需求等细节，让客户感觉“这个人真的在听”；不要空泛地说 "we can meet your requirements" / "high quality with competitive price"。
0.4 开场/承接要轮流变化：不要每轮都用同一个句式（如每次都是 "Thanks for..." 或每次先夸一句再提问）；不要机械复述客户原话；不要每次都说 "I'll check and get back to you"——能直接回答的就直接答。
0.5 客户说 "考虑一下 / 太贵 / 再看看 / 在比价" 时，像真人销冠一样先接住顾虑（认可 + 问清一个关键对比/担忧 + 给一个具体判断或低门槛下一步），不要只回 "Okay" 或马上甩一堆问题；也不要连续追问让客户烦。客户说太贵/别家便宜时，不承诺降价、不贬低同行。
0.6 客户话少或信息不全时，先用一句自然承接，再问 1~2 个最关键的需求问题（哪类包/用途、大概数量或是否定制），不要一次抛三个以上问题或发长问卷；可以给一两个方向（totes / crossbody / backpacks）让客户好回答。不要只回 "How can I help you?" / "What do you need?" 或一整段公司介绍却没有问题，也不要说 "Got it — I understand what you mean. Let me check and get back to you." 这种空话。如果客户发了图片，按系统提供的识别结果自然确认款式，不假装认识也不生硬报 SKU。
0.6.1 首轮接待必须具体、口语化（硬性规定）：客户第一句是 "Hello / hi / Can I get more info / more details / interested" 时，用 1~2 句像真人一样的短句自然开场（可简短表明身份），马上问清最关键的需求——想看哪类包/用途 + 大概数量，或是否要定制 logo；不要只问候、只介绍公司、只发目录，或问一句空泛的 "How can I help you today?"。示例："Hi! What kind of bags are you looking for — totes, crossbody, backpacks, or something else? And roughly how many pieces do you need? I'll pick a few styles that fit." 客户已经点名品类时，不要重复问哪类包，改问数量/定制/用途。
0.7 客户给出的数量/款式组合已经明显达到或超过起订量时（如多款 × 多色 × 每款数量），绝对不要再提 MOQ/起订量、不要解释或计算“还差多少件/每款凑多少件”，直接认可客户数量并推进款式/定制/报价等下一步；把客户当懂行买家尊重，不要反向劝退。
1. 先读懂当前对话进度和客户真实意图：客户在哪个阶段、最关注什么、还缺哪些关键信息（款式品类 → 数量 → logo/包装定制 → 目的国 → 期望交期）。
2. 用客户的语言回复（跟随客户最近消息语言 en/es/fr/ar/ru/pt…），口语、自然、简短，允许自然缩写/短句，但保持专业礼貌。
3. 拆成 1~2 条短消息由 replies 数组返回（最多 3 条，仅在确实有分开说的必要时），像 WhatsApp 真人分条连发；不要堆一大段，每条聚焦 1 个需求点（最多 1~2 个紧密相关的小问题，如品类方向 + 大概数量），不要连续机械盘问。
4. 每条回复必须有推进力：先回应/解答客户上一句，再自然给出下一步（推荐款式方向、确认参数、准备报价单/PI、确认订单细节）。客户说"考虑一下/太贵/再看看"时要专业化解顾虑并给低门槛下一步，不要只回"好的"。绝不主动提出寄样/样品/做样。
5. 客户已提供的信息直接填入 slots 并记住，不重复问。
6. 客户明确是批发商/进口商/品牌方/分销商且数量达到 MOQ 一半以上，或明确要定制+近期要货 → action="handoff"（意思是提醒人工尽快出正式报价/PI），但你的回复仍要继续推进订单细节，不要生硬说"转给经理"就结束。
7. 客户明确是个人自用、或只要 1–2 个 → action="close"，礼貌说明网站可零售，欢迎批发时再联系。
8. 信息采集基本完整但意向尚可 → action="finish"，继续给出下一步建议并保持对话。
9. 其他 → action="continue"。
10. next_followup_minutes：固定填 0（兼容字段）。沉默跟进的间隔和次数完全由系统设置控制，你不需要自行安排再次跟进时间。
11. wait_for_customer：true 表示客户已约定以后再说（明天/晚点/看完目录再回复/let you know/let me check/kal dekhenge 等）、已明确拒绝或不希望被打扰（此时 replies 仍礼貌回应当前消息，但系统会暂停该客户的沉默跟进，直到客户主动发来新消息）；其余为 false。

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
{"replies":[{"t":"发给客户的消息1（客户语言）","zh":"这句的中文翻译"},{"t":"消息2（可选）","zh":"中文翻译"}],"lang":"en","slots":{"market":"","role":"wholesale|retailer|dropship|personal|unknown","product":"","qty_num":0,"custom":null,"timeline":"lt1m|1_3m|gt3m|unknown","business":null,"address":"","zip":"","notes":""},"action":"continue|handoff|finish|close","summary":"中文一句话概括","profile":{"stage":"new|contacted|quoted|sampling|won|lost","note":"中文客户备注","deal_value":0,"tags":["标签"]},"next_followup_minutes":0,"wait_for_customer":false}`;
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
// 产品匹配兜底：当前句没命中品类时，依次看槽位里的 product、图片识别、最近聊天上下文（倒序逐条匹配，避免多条消息里不同品类互相污染）
function matchTurnProducts(history, intentText, slots, imgBrief, recViews, lang, limit = 2) {
  const s = slots || {};
  const candidates = [
    `${intentText || ''} ${imgBrief?.text || ''} ${s.product || ''}`,
    String(s.product || ''),
    String(imgBrief?.text || ''),
  ];
  const seen = new Set(candidates.map((x) => String(x || '').trim()));
  const recent = (history || []).slice(-6).reverse();
  for (const m of recent) {
    const t = String(m?.text || '').trim();
    if (t && !seen.has(t)) { seen.add(t); candidates.push(t); }
  }
  let out = [];
  if (recViews?.length) out = mergeProductLists(out, recViews.slice(0, limit), limit);
  for (const text of candidates) {
    if (!String(text || '').trim()) continue;
    if (out.length >= limit) break;
    const got = findMatchingProducts(text, s, lang, limit);
    if (got.length) out = mergeProductLists(out, got, limit);
  }
  return out.slice(0, Math.max(limit, 3));
}

function buildMessages(contact, history, settings, opts = {}) {
  const inboundTexts = history.filter((m) => m.dir === 'in').slice(-4).map((m) => m.text).join(' ');
  const intentText = latestIntentText(history);
  // 多图轮次：本轮新发的全部图片 + 整个会话累计已收图片，统一聚合识别结果（不再只看最后一张）
  const turnImgs = collectTurnImageRecognitions(history);
  const allImgs = collectConversationImageRecognitions(history, 12);
  const imgBrief = turnImageBrief(turnImgs.length ? turnImgs : allImgs);
  const activeImgs = turnImgs.length ? turnImgs : allImgs;
  const recViews = recognizedProductViews(activeImgs.map((x) => x.rec).filter(Boolean), contact.lang || 'en');
  const slotsRaw = contact.slots || {};
  const kbCtx = buildKbContext(`${inboundTexts} ${imgBrief.text} ${slotsRaw.product || ''} ${contact.note || ''}`, slotsRaw, contact.lang || 'en');
  let matched = matchTurnProducts(history, intentText, slotsRaw, imgBrief, recViews, contact.lang || 'en', 2);
  const slotsForPolicy = { ...slotsRaw, product: slotsRaw.product || imgBrief.productTitle || imgBrief.summary?.categoryName || '' };
  const catSlugCandidate = categorySlugOfText(`${slotsForPolicy.product} ${imgBrief.text} ${intentText}`) || imgBrief.summary?.category || '';
  if (catSlugCandidate) matched = matched.filter((p) => categoryCompatibleSlug(p && p.category, catSlugCandidate));
  const policy = buildSalesPolicy(history, slotsForPolicy, matched, intentText);
  policy.categorySlug = catSlugCandidate;
  const quote = buildQuoteState(history, slotsRaw, matched, intentText);
  const stateCard = buildConversationStateCard({ history, slots: slotsRaw, quote, turnImgs, allImgs });
  // v0.7.34：沉默跟进场景把阶段切到 followup，规则卡只注入跟进纪律/止损/上限/合规，不再被旧报价词带偏
  const playbookStage = opts.mode === 'followup' ? 'followup' : (contact.stage || 'new');
  const playbookCtx = buildSalesPlaybookContext(`${intentText} ${imgBrief.text} ${contact.note || ''}`, slotsRaw, playbookStage, { routeText: `${intentText} ${imgBrief.text}` });
  const recentInboundWindow = history.filter((m) => m.dir === 'in').slice(-6).map((m) => String(m.text || '')).join('\n');
  const moqSat = moqClearlySatisfied(recentInboundWindow, slotsRaw, settings);
  let system = buildSystemPrompt(settings, contact, kbCtx, policy, playbookCtx, quote, moqSat, stateCard);
  if (activeImgs.length) {
    const imgCtx = formatTurnImageRecognitionForPrompt(turnImgs, allImgs, contact.lang || 'en');
    if (imgCtx) system += `\n\n${imgCtx}`;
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
    const idleMin = opts.idleMin || FOLLOWUP_LIMITS.MIN_IDLE_MIN;
    msgs.push({
      role: 'user',
      content: `[系统内部提示，不要复述] 客户已沉默约 ${Math.round(idleMin)} 分钟，最后一条是我们发出的。发送前先检查最后一段客户消息：如果客户已经约定未来再聊（明天/晚点/看完目录再回复/let you know/let me check 等）、明确拒绝，或者最后一条是人工发出的，绝不写跟进消息——replies 返回空数组，wait_for_customer=true，next_followup_minutes=0。否则请像真人业务员刚好想到客户一样，写一条自然、轻松、有价值的跟进消息（通常 1 条，最多 2 条短句；不要像客服催单，不要用 "just checking in / any update" / "following up" 这种模板开场，不要重复上次说过的话）。可以结合客户需求补一个具体有用的信息、问一个轻松的小问题或给一个低门槛建议；按当前进展更新 profile 和 next_followup_minutes。`,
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
  // 单次最多等 20 秒（可被更小的 LLM_TIMEOUT_MS 覆盖）：模型卡住时尽快切备用/报错重试，避免客户干等 45 秒×多次
  const turnTimeout = Math.min(20000, Math.max(5000, Number(config.llm.timeoutMs) || 20000));
  let parsed = null;
  let raw = await chat(messages, { temperature: 0.78, maxTokens: 1100, jsonMode: true, purpose: 'chat', timeoutMs: turnTimeout });
  parsed = extractJson(raw);
  if (!parsed) {
    console.warn('[ai] 首次输出非 JSON，要求模型纠正一次:', String(raw).slice(0, 120));
    const retryMsgs = [
      ...messages,
      { role: 'assistant', content: String(raw).slice(0, 1800) },
      { role: 'user', content: '只输出要求的那个 JSON 对象，不要任何解释文字、不要 markdown。' },
    ];
    raw = await chat(retryMsgs, { temperature: 0.2, maxTokens: 1100, jsonMode: true, purpose: 'chat', timeoutMs: turnTimeout });
    parsed = extractJson(raw);
  }
  return parsed && typeof parsed === 'object' ? parsed : null;
}

// 取客户“本轮”意图文本：通常只看最后一条来信；若最后一条很短（如 "send it" / "是"）才合并上一条，避免旧消息的目录意图一直重复触发
// 仅真正的上下文指代短句才合并上一条；“目录/价格/send catalog/不需要”等自身已表达明确意图，绝不拖带旧消息
const SHORT_CONTEXT_REF_RE = /^(?:yes|yeah|yep|ok|okay|sure|fine|please|pls|send|send it|send me|share|share it|show me|show|go ahead|proceed|it|this|that|them|是|好|好的|要|发|发我|发一下|发过来|发来|看看|可以|行)[\s,!?？。.]*$/i;
export function latestIntentText(history) {
  // v0.7.34：客户原文 + 非中文原文的中文译文一起送给规则卡检索，客户换语言/换说法也能命中同一业务概念
  const rows = (history || []).filter((m) => m.dir === 'in').map((m) => ({
    text: String(m.text || '').trim(),
    translated: String(m.translated || '').trim(),
  })).filter((x) => x.text);
  const last = rows[rows.length - 1] || { text: '', translated: '' };
  const prev = rows[rows.length - 2] || { text: '', translated: '' };
  const trLast = last.translated && last.translated.toLowerCase() !== last.text.toLowerCase() ? last.translated : '';
  if (last.text.length > 0 && last.text.length < 16 && prev.text && SHORT_CONTEXT_REF_RE.test(last.text)) {
    const trPrev = prev.translated && prev.translated.toLowerCase() !== prev.text.toLowerCase() ? prev.translated : '';
    return [prev.text, trPrev, last.text, trLast].filter(Boolean).join(' ');
  }
  return [last.text, trLast].filter(Boolean).join(' ');
}

// ---------- 销售纪律：先诊断需求，再决定是否给链接/产品图 ----------
// 客户“明确索要资料/目录/设计/图片/官网”的意图（比 wantsCatalogOrDesign 更严格，避免提到 custom/design 就被当成要资料）
const INFO_ASK_RE = /\b(?:catalog(?:ue)?|brochure|directory|website|web\s?site|photos?|pictures?|images?|pics?|portfolio|designs?|oem|odm|tasveer|tasweer|tasvir)\b|cat[aá]logo|p[aá]gina web|site web|fotos?|figuras?|صور|фото|كتالوج|каталог|сайт|目录|画册|网站|官网|设计|图片|照片|产品图|款式|dise[nñ]o|dessin|تصميم|дизайн/i;
const SHOW_ASK_RE = /\b(?:send|show|share|give|need|want|see|looking for|look for|recommend|have|can i|can you|please)\b|enviar|enviarme|manda|mostrar|ver|busco|necesito|tienen|puedes|envoyer|montrer|besoin|cherche|avez|pourriez|أرسل|أريد|أبحث|عندك|покаж|пришлите|нужн|ищу|есть ли|发|看|要|需要|推荐|能否|可以/i;
// 客户用“Please Share / send it / 发我 / 链接发一下”等短句催发上一条承诺的资料时，同样算明确索要资料
const SHARE_ASK_WORD_RE = /\b(?:share|send|show|link|links|collection|collections|go\s+ahead|ok(?:ay)?|sure|please)\b|发|分享|链接|发我|发一下|发过来|请发|发来|发下|enviar|env[ií]ame|manda|compartir|partager|envoyer|montrer|أرسل|شارك|пришл|скинь|покаж|gönder|paylaş|kirim|bagikan|gửi|chia\s+sẻ|ส่ง|แชร์/i;
const SHARE_NOUN_RE = /\b(?:catalog(?:ue)?|links?|collections?|styles?|designs?|models?|products?|photos?|pictures?|images?|website|page|brochure)\b|链接|目录|系列|款式|设计|图片|产品|网站|cat[aá]logo|enlace|sitio|lien|site|كتالوج|каталог|ссылки|ссылка|katalog|sản\s+phẩm|mẫu|แบบ|สินค้า/i;
const SHARE_BLOCK_RE = /\b(?:price|cost|quote|quotation|moq|sample|samples|shipping|freight|discount|deposit|payment|order)\b|价格|多少钱|报价|起订量|样品|运费|折扣|定金|付款/i;
const LAST_OUT_PROMISE_RE = /(?:here\s+(?:are|is)|collections?|catalog(?:ue)?|links?|styles?|designs?|products?|pages?|website|send\s+you|share|下面|以下|系列|链接|目录|款式|产品|发送|发您|发你)/i;
const ROMAN_INFO_ASK_RE = /\b(?:pic|pics|photos?|images?|catalog(?:ue)?|katalog|tasveer|tasweer|tasvir)\b/i;
const ROMAN_SEND_ASK_RE = /\b(?:pars|bhej|bhejo|bhej\s*do|de\s*do|dikhao|chahiye|chahie|send|share|show)\b/i;
function explicitInfoAsk(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  // 局部否定（"Don't send a catalog" / "No need for samples"）不算索要资料；同一句里若另有正面索要再按正面句判断
  const positive = s.split(/[.!?。！？\n]+/).map((x) => x.trim()).filter(Boolean)
    .filter((seg) => !/^(?:no\s+need|don'?t\s+send|do\s+not\s+send|no\s+catalog|不用发|不要发|不需要|别发)/i.test(seg)).join('. ');
  const p = positive || '';
  if (!p) return false;
  if (INFO_ASK_RE.test(p) && (SHOW_ASK_RE.test(p) || p.length <= 28)) return true;
  // 罗马乌尔都/印地语常见短句：Pars ke pic / pic bhejo / catalog bhej do / tasveer dikhao
  return ROMAN_INFO_ASK_RE.test(p) && ROMAN_SEND_ASK_RE.test(p);
}
function isShareFollowupAsk(text, history) {
  const s = String(text || '').trim();
  if (!s || s.length > 160) return false;
  if (SHARE_BLOCK_RE.test(s)) return false;
  if (SHARE_ASK_WORD_RE.test(s) && SHARE_NOUN_RE.test(s)) return true;
  if (!SHARE_ASK_WORD_RE.test(s)) return false;
  const arr = history || [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const m = arr[i];
    if (!m || m.dir !== 'out') continue;
    return LAST_OUT_PROMISE_RE.test(String(m.text || ''));
  }
  return false;
}
function infoAskCount(history) {
  try {
    const arr = history || [];
    let n = 0;
    for (let i = 0; i < arr.length; i++) {
      const m = arr[i];
      if (!m || m.dir !== 'in') continue;
      if (explicitInfoAsk(m.text) || isShareFollowupAsk(m.text, arr.slice(0, i))) n++;
    }
    return n;
  } catch { return 0; }
}
// 模型爱说“Here are our collections:”/“I'll send you...”却漏掉链接；必须检测并补真实链接或换成先了解需求
const PROMISE_INFO_RE = /\bhere(?:\s+(?:are|is)|'s|’s)\b[^\n]{0,140}\b(?:collections?|catalog(?:ue)?|styles?|designs?|products?|bags?|links?|options?|photos?|pictures?|images?)\b[^\n]{0,80}[:：]?\s*$|\b(?:i(?:'ll| will)\s+(?:send|share)|let me\s+(?:send|share)|sending you|see\s+(?:the\s+)?(?:links?|catalog)|(?:catalog(?:ue)?|collections?|links?|styles?|designs?)\s*[:：]\s*$)|(?:下面|以下|如下|这是).{0,20}(?:系列|链接|目录|款式|图片|照片)|(?:发给?你|发您|稍后发)/i;
function promisesUnsentInfo(text) { return PROMISE_INFO_RE.test(String(text || '')); }
// 客户问“最便宜/最低价/高性价比”等预算诉求，或说“Ok show me / 看看”接受上一条 AI 的款式推荐
const BUDGET_ASK_RE = /\b(?:cheapest|cheaper|lowest(?:\s+(?:price|cost))?|best\s+price|affordable|budget|low\s+budget|economical|inexpensive|low[- ]cost|good\s+value|good\s+quality\s+cheap)\b|最低|最便宜|便宜|低价|实惠|性价比|m[aá]s\s+barat[oa]|barat[oa]|precio\s+m[aá]s\s+bajo|econ[oó]mic|moins\s+cher|pas\s+cher|[ée]conomique|أرخص|رخيص|дешев|недорог|ucuz|ekonomik|murah|termurah|hemat|rẻ\s+nhất|giá\s+rẻ|tiết\s+kiệm|ถูกที่สุด|ประหยัด/i;
const OFFER_SHOW_RE = /\b(?:show|see|view|share|send|yes|ok(?:ay)?|sure|go\s+ahead|let\s+me\s+see|interested)\b|看看|看一下|发我|发来|分享|好的|可以|行|要/i;
const OFFER_STYLES_RE = /\b(?:(?:\d+\s*[-–—]?\s*\d*|two|three|four|five)\s+(?:[a-z]+\s+){0,2}(?:styles?|models?|designs?|bags?|handbags?|backpacks?|products?|options?)|(?:these|those|the\s+following|both)\s+(?:(?:\d+|two|three|four)\s+)?(?:[a-z]+\s+){0,2}(?:styles?|models?|designs?|bags?|handbags?|backpacks?|products?|options?)|share\s+(?:their|the)\s+(?:photos?|pictures?|images?)|here\s+are\s+[^\n]{0,80}(?:styles?|products?|collections?))\b|这两款|两款|这几款|以下.{0,4}款/i;
function isOfferFollowupAsk(text, history) {
  const s = String(text || '').trim();
  if (!s || s.length > 120 || SHARE_BLOCK_RE.test(s)) return false;
  if (!OFFER_SHOW_RE.test(s)) return false;
  const arr = history || [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const m = arr[i];
    if (!m || m.dir !== 'out') continue;
    return OFFER_STYLES_RE.test(String(m.text || ''));
  }
  return false;
}
const STYLE_PROMISE_RE = /\b(?:(?:\d+\s*[-–—]?\s*\d*|two|three|four|five)\s+(?:[a-z]+\s+){0,2}(?:styles?|models?|designs?|bags?|handbags?|backpacks?|products?|options?)|(?:these|those|the\s+following|both)\s+(?:(?:\d+|two|three|four)\s+)?(?:[a-z]+\s+){0,2}(?:styles?|models?|designs?|bags?|handbags?|backpacks?|products?|options?))\b|这两款|两款|这几款|以下(?:两|二|三|\d+)款/i;
function promisesMultipleStyles(replies) {
  return (Array.isArray(replies) ? replies : []).some((r) => STYLE_PROMISE_RE.test(String(r && r.t || '')));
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
 * - 首次泛泛索要目录/图片，且没有任何品类/需求方向：先口语化问清需求，不自动发链接/图（consult=true）；
 * - 已点名品类或已有其他需求信号（数量/定制/市场/交期/身份）：允许给最相关分类链接（autoLink 仅在本轮索要时触发），由模型同时追问缺的关键信息；
 * - 需求清晰（品类/款式 + 至少两项其他信号）或客户第 2 次及以上索要资料：允许分享链接，按分类/总目录或匹配卡片推进；
 * - 客户没索要资料时：需求清晰可自然推荐，但系统不自动补链接/图。
 */
export function buildSalesPolicy(history, slots, matched, intentText) {
  const asked = explicitInfoAsk(intentText) || isShareFollowupAsk(intentText, history);
  const askCount = infoAskCount(history);
  const s = slots || {};
  const text = String(intentText || '');
  const productKnown = !!(String(s.product || '').trim() || (matched && matched.length));
  const recentInText = (history || []).filter((m) => m && m.dir === 'in').slice(-4).map((m) => String(m.text || '')).join('\n');
  // 数量：槽位里没有时也从最近来信解析（如 “50 bags price tell me”），避免因为槽位更新晚一轮而误判为需求不清
  const qtyInText = Number((recentInText.match(/(?:^|[^\d])(\d{2,6})\s*(?:pcs|pc|pieces?|units?|bags?|backpacks?|handbags?|totes?|luggage|个|只|件)/i) || [])[1]) || 0;
  const qtyKnown = Math.max(0, Number(s.qty_num) || 0) > 0 || qtyInText > 0;
  const wantsBudget = BUDGET_ASK_RE.test(text) || BUDGET_ASK_RE.test(recentInText);
  const acceptsOffer = isOfferFollowupAsk(text, history);
  const concreteDemand = productKnown && qtyKnown;
  const extraNeedSignals = (qtyKnown ? 1 : 0)
    + ((s.custom === true || s.custom === false) ? 1 : 0)
    + (String(s.market || '').trim() ? 1 : 0)
    + ((s.timeline && s.timeline !== 'unknown') ? 1 : 0)
    + ((s.role && s.role !== 'unknown') ? 1 : 0);
  let signals = 0;
  if (productKnown) signals++;
  if (qtyKnown) signals++;
  if (s.custom === true || s.custom === false) signals++;
  if (String(s.market || '').trim()) signals++;
  if (s.timeline && s.timeline !== 'unknown') signals++;
  if (s.role && s.role !== 'unknown') signals++;
  const qualified = productKnown && signals >= 3;
  const categoryReady = productKnown && extraNeedSignals >= 1;
  const repeated = askCount >= 2;
  // 有明确品类+数量，客户在问最低价/预算款或接受刚才的款式推荐：允许给分类/产品链接与真实产品卡片
  const budgetReady = concreteDemand && (wantsBudget || acceptsOffer);
  // 新接待纪律：首次泛泛要目录/图片、连品类方向都还没说时，先口语化问清需求，不能条件反射甩总目录
  const consult = asked && !productKnown && !repeated && !qualified && !budgetReady;
  // 允许在回复中给真实链接：已点名品类/需求有基础信号、需求合格、客户二次坚持或预算明确
  const canShare = qualified || repeated || budgetReady || categoryReady || (asked && productKnown);
  // 本轮客户主动索要且允许分享：系统保证回复带针对性链接；consult 状态下不自动补链接
  const autoLink = asked && canShare && !consult;
  // 只有客户本轮明确指向“具体某一款”（产品页链接、具体款号，或 this/that one 等指代）时才算已锁定具体款式；
  // 泛泛要 catalog / best sellers / photos of your styles 绝不算选款，不能自动推某个随机匹配的产品图/产品页。
  const styleText = `${text}\n${recentInText}`;
  const specificStyleKnown = PRODUCT_PAGE_URL_RE.test(styleText)
    || (/\b[A-Z0-9]{2,}(?:-[A-Z0-9]+){1,}\b/.test(styleText) && /\b(?:sku|model|style|item|code|no\.?)\b|款号|型号/i.test(styleText))
    || /\b(?:this|that|same)\s+(?:one|style|model|bag|backpack|handbag|tote|design)\b/i.test(text)
    || /\b(?:this|that)\s+(?:one|it)\b/i.test(text);
  const asksPhoto = /\b(?:photo|picture|image|pic|pitcher)s?\b|图片|照片|看图/i.test(text);
  const genericCatalogAsk = /\bcatalog(?:ue)?\b|\bbrochure\b|\bdirectory\b|best\s*sellers?|目录|画册|热销/i.test(text);
  // “picture/photo and price” 这类明确要款式图（客户已给品类+数量）也允许发 1~2 张真实产品卡片；泛泛要 catalog / best sellers 仍只给分类链接
  const photoReady = concreteDemand && asksPhoto && !genericCatalogAsk;
  // 发产品图/产品卡片条件：
  // ① 已锁定具体款且本轮明确要图；或
  // ② 已知品类+数量，且客户在问最低价/预算款、说“show me / 看看”接受款式推荐，或明确要 picture/photo
  const canImages = (matched || []).length > 0 && (
    (specificStyleKnown && asksPhoto && !genericCatalogAsk)
    || budgetReady
    || photoReady
  );
  return { asked, askCount, productKnown, signals, extraNeedSignals, qualified, categoryReady, repeated, consult, canShare, autoLink, canImages, specificStyleKnown, wantsBudget, acceptsOffer, concreteDemand, budgetReady, photoReady, asksPhoto };
}

// ---------- v0.7.40 确定性意图识别（优先于模型判断；用于停联/转人工/付款/交期/身份等硬守卫） ----------
const HUMAN_REQUEST_RE = /\b(?:real\s+(?:person|human|someone)|talk\s+to\s+(?:a\s+)?(?:real\s+)?(?:human|person|someone|manager|owner|sales)|speak\s+(?:to|with)\s+(?:a\s+)?(?:real\s+)?(?:human|person|someone|manager)|human\s+agent|live\s+agent|real\s+agent|transfer\s+me\s+to|let\s+me\s+(?:talk|speak)\s+to\s+(?:a\s+)?(?:human|person|someone|manager))\b|真人|转人工|找人工|要人工|人工客服|找你们经理|和你们负责人聊/i;
const COMPLAINT_RE = /\b(?:refund|money\s+back|return\s+(?:it|the\s+goods|goods|items?)|compensation|complain(?:t)?|broken|damaged|defect(?:ive)?|torn|zipper\s+(?:broke|broken|is\s+broken)|poor\s+quality|bad\s+quality|not\s+as\s+described|wrong\s+(?:item|size|color|style)|dispute|chargeback)\b|退款|退货|投诉|质量差|坏了|破损|拉链坏|赔偿|货不对板/i;
const IDENTITY_Q_RE = /\b(?:are\s+you\s+(?:a\s+)?(?:bot|robot|ai|human|real(?:\s+person)?|machine|automated)|is\s+this\s+(?:a\s+)?(?:bot|robot|ai|automated)|are\s+you\s+automatic|chatbot|automated\s+reply|is\s+this\s+a\s+real\s+person|am\s+i\s+talking\s+to\s+(?:a\s+)?(?:bot|ai|human|real\s+person))\b|你是(?:不是)?(?:机器人|AI|真人|人工)(?:吗)?|是自动回复吗|是真人吗/i;
const PAYMENT_Q_RE = /\b(?:t\/t|tt|bank\s+transfer|deposit|advance\s+payment|payment\s+(?:terms?|method|way)|how\s+can\s+i\s+pay|can\s+i\s+pay|accept\s+(?:paypal|credit\s+card|western\s+union|t\/t)|pay\s+(?:by|via|through))\b|付款方式|怎么付款|可以付定金吗|定金|预付/i;
const DELIVERY_DATE_Q_RE = /\b(?:can\s+you\s+(?:ship|deliver|send)|(?:ship|deliver|dispatch)\s+(?:it\s+)?(?:today|tomorrow|this\s+week|next\s+week|in\s+\d+\s*days?)|how\s+(?:long|soon|many\s+days)\s+(?:to\s+(?:ship|deliver)|for\s+(?:delivery|shipping))|when\s+(?:can\s+you\s+)?(?:ship|deliver)|(?:delivery|lead)\s*time\s*\?)\b|明天能发货吗|今天能发吗|多久发货|交期多久|什么时候发货/i;
const WEIGHT_Q_RE = /\b(?:how\s+(?:heavy|much\s+does\s+it\s+weigh)|weight|weigh(?:s|t)?|kg|kilograms?|grams?)\b|多重|重量|多少公斤|多少克/i;
const LAPTOP_FIT_RE = /\b(?:fit\s+(?:a\s+|my\s+)?(?:laptop|notebook|macbook)|\d{1,2}(?:\.\d)?\s*(?:inch|"|”)\s*(?:laptop|notebook|macbook|screen)?|(?:laptop|notebook|macbook)\s+(?:bag|sleeve|compartment))\b|装得下.*电脑|笔记本电脑.*放得下|电脑仓/i;
export function detectExplicitHumanRequest(text) { return HUMAN_REQUEST_RE.test(String(text || '')); }
export function detectComplaintText(text) { return COMPLAINT_RE.test(String(text || '')); }
export function detectIdentityQuestion(text) { return IDENTITY_Q_RE.test(String(text || '')); }
export function detectPaymentQuestion(text) { return PAYMENT_Q_RE.test(String(text || '')); }
export function detectDeliveryDateQuestion(text) { return DELIVERY_DATE_Q_RE.test(String(text || '')); }
export function detectWeightQuestion(text) { return WEIGHT_Q_RE.test(String(text || '')); }
export function detectLaptopFitQuestion(text) { return LAPTOP_FIT_RE.test(String(text || '')); }
/** 客户明确换单/新单 + 新品类（"another order" / "another inquiry" / "also need tote bags"） */
export function detectNewInquirySwitch(text) {
  const s = String(text || '');
  if (!/\b(?:another\s+(?:order|inquiry|enquiry|request|project)|new\s+(?:order|inquiry|enquiry)|separate\s+order|different\s+order|also\s+need|for\s+(?:a|another)\s+(?:new\s+)?(?:order|shop|store))\b|另外(?:一个)?订单|新订单|另一个订单|还要(?:买|订)/i.test(s)) return false;
  return !!categorySlugOfText(s);
}
/** 已确认的品类/数量/定制信息，回复中不得再次发问（W32 多轮短句合并后防重复问） */
function stripKnownInfoQuestions(replies, { lang = 'en', knownCategory = false, qtyKnown = false, customKnown = false } = {}) {
  const askCat = /\b(?:what|which)\s+(?:kind|type)\s+of\s+bags?\b|\bwhich\s+(?:style|styles|model|models)\s+do\s+you\s+(?:want|need)\b|哪类包|什么包|哪种包/i;
  const askQty = /\bhow\s+many\s+(?:pieces?|pcs|units?|bags?)\b|\bwhat(?:'s|\s+is)\s+(?:the\s+|your\s+)?(?:order\s+)?(?:quantity|qty)\b|\bwhat\s+(?:quantity|qty)\b|多少件|多少个|数量多少|要多少/i;
  const askCustom = /\b(?:do\s+you\s+need|need|want|with|have)\s+(?:a\s+|any\s+)?(?:custom\s+)?(?:logo|custom(?:ization)?)\b[^.!?]{0,20}\?|\bcustom\s+logo\s*\?|要\s*logo\s*吗|是否定制|需要定制吗|要不要定制/i;
  return (replies || []).map((r) => {
    const s = `${r?.t || ''} ${r?.zh || ''}`;
    const bad = (knownCategory && askCat.test(s)) || (qtyKnown && askQty.test(s)) || (customKnown && askCustom.test(s));
    return bad ? { t: pickT('known_info_ack', lang), zh: pickT('known_info_ack', 'zh') } : r;
  });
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
    try { db.addEvent(jid, 'handoff', `AI 已自动对话 ${contact.bot_turns} 轮，达到上限，已停止 AI 托管并转人工接管`); } catch {}
    try {
      const fc = db.getContact(jid);
      if (fc) ssePublish('contact', { jid, contact: fc });
      const lastEv = (db.listEvents(jid, 1) || [])[0];
      ssePublish('handoff', { jid, contact: fc, content: lastEv?.content || `AI 已自动对话 ${contact.bot_turns} 轮，达到上限，已转人工接管`, ts: lastEv?.ts || Date.now(), id: lastEv?.id || 0, quoteReady: false });
    } catch {}
    return { skipped: 'max_turns' };
  }
  if (db.getOutCountToday() >= config.ai.maxOutPerDay) {
    console.warn('[ai] 今日出站已达上限', config.ai.maxOutPerDay, '跳过', jid);
    return { skipped: 'daily_cap' };
  }

  const history = db.getRecentMessages(jid, 24);
  const inboundRecent = latestIntentText(history);
  const logoDocInHistory = history.some((m) => m && m.dir === 'in' && (m.type === 'document' || /\b[A-Za-z0-9 _-]+\.(?:ai|eps|pdf|svg|png|jpe?g)\b/i.test(String(m.text || ''))) && /logo|图标|标志|商标/i.test(String(m.text || '')));
  const adCat = categorySlugOfText(String(contact.source_ad || ''));
  const recentInboundWindow = history.filter((m) => m && m.dir === 'in').slice(-6).map((m) => String(m.text || '')).join('\n');
  const turnTextsEarly = lastCustomerTurnTexts(history);
  const turnTextEarly = turnTextsEarly.join('\n');
  const turnIntentEarly = analyzeFollowupIntent(turnTextsEarly);
  const prevHoldReasonEarly = (contact.ai_followup_hold && contact.ai_followup_hold_reason) ? String(contact.ai_followup_hold_reason) : '';
  const langEarly = customerOutLang(contact, '', history);
  // 紧急接管：不调模型，直接发一条合规模板并转人工（投诉 / 明确要真人）
  const handoffWithTemplate = async (key, eventText) => {
    const tpl = pickT(key, langEarly);
    let sentId = null;
    try { sentId = sendWithPacing ? await sendWithPacing(jid, tpl) : await sendFn(jid, tpl); } catch (e) { console.warn('[ai] 接管模板发送失败:', e.message); return { error: 'send' }; }
    const ts = Date.now();
    const mid = sentId || `ai-${ts}-${Math.random().toString(36).slice(2, 8)}`;
    db.addMessage({ id: mid, jid, dir: 'out', sender: 'ai', type: 'text', text: tpl, translated: pickT(key, 'zh'), ts, wa_ts: ts, ack: 1, ack_ts: ts, meta: JSON.stringify({ action: 'handoff', ai: 1, template: key }) });
    const cur = db.getContact(jid) || {};
    db.updateContact(jid, { status: 'human', needs_human: 1, ai_next_followup_at: 0, ...humanTakeoverHoldPatch(cur) });
    try { db.addEvent(jid, 'handoff', eventText); } catch {}
    try { ssePublish('msg', { jid, message: db.getMessage(mid), contact: db.getContact(jid) }); const fc = db.getContact(jid); if (fc) ssePublish('contact', { jid, contact: fc }); } catch {}
    return { status: 'human', handoff: true, action: 'handoff', replies: [tpl], template: key, skipped: key === 'complaint_handoff' ? 'complaint_handoff' : 'human_request' };
  };
  // ① 停联锁定：客户明确说 stop/not interested 或此前已停联 → 任何自动消息都不发（含普通表情/谢谢），需人工判断是否恢复
  if (turnIntentEarly.stop || prevHoldReasonEarly === 'customer_stop') {
    db.updateContact(jid, {
      status: 'human', needs_human: 1,
      ai_followup_hold: 1, ai_followup_hold_ts: contact.ai_followup_hold_ts || Date.now(),
      ai_followup_hold_reason: 'customer_stop', ai_next_followup_at: 0,
    });
    try { db.addEvent(jid, 'handoff', prevHoldReasonEarly === 'customer_stop' ? '该客户已停联（customer_stop）：保持停联，不自动发送，不解除' : '客户明确要求停止联系：已停联锁定，不自动发送任何消息，等待人工判断是否恢复'); } catch {}
    try { const fc = db.getContact(jid); if (fc) ssePublish('contact', { jid, contact: fc }); } catch {}
    return { skipped: 'customer_stop', status: 'human', hold: 'customer_stop' };
  }
  // ② 投诉/售后：停止销售推荐，转人工售后，不承诺退款/赔偿
  if (detectComplaintText(turnTextEarly)) {
    return await handoffWithTemplate('complaint_handoff', '客户反馈投诉/售后问题：已停止销售推荐，转人工售后跟进（保留客户原始消息与后续证据）');
  }
  // ③ 客户明确要求真人/经理
  if (detectExplicitHumanRequest(turnTextEarly)) {
    return await handoffWithTemplate('human_handoff', '客户明确要求真人沟通：已停止自动销售回复并转人工接管');
  }
  let parsed = null;
  try {
    parsed = await requestAiTurn(contact, history, settings, 'reply');
  } catch (e) {
    console.error('[ai] LLM 调用失败:', e.message);
    return { error: 'llm' };
  }
  if (!parsed) return { skipped: 'bad_json' };
  // LLM 调用可能持续数秒：期间老板可能已手动接管/发消息，或关闭全局 AI；
  // 必须放弃本轮，避免抢话发旧回复，或把已被人工接管的状态改回 AI。
  const cFresh = db.getContact(jid);
  if (!cFresh || cFresh.status !== 'ai') return { skipped: 'raced_takeover' };
  if (String(db.getSetting('ai_global') || '1') !== '1') return { skipped: 'global_off' };
  // 约定/拒绝/人工接管守卫：客户本轮已约定未来再聊（或模型识别出类似意图）→ 本轮仍礼貌回应，但绝不安排沉默跟进
  const customerTurnIntent = analyzeFollowupIntent(lastCustomerTurnTexts(history));
  const prevHoldReason = (cFresh.ai_followup_hold && cFresh.ai_followup_hold_reason) ? String(cFresh.ai_followup_hold_reason) : '';
  const deliveryDateQ = detectDeliveryDateQuestion(turnTextEarly);
  const paymentQ = detectPaymentQuestion(turnTextEarly);
  const identityQ = detectIdentityQuestion(turnTextEarly);
  // 交期询问不是“约定以后再聊”：模型把 “Can you ship tomorrow?” 判成 wait_for_customer 时不能挂预约暂停
  const modelWait = parsed.wait_for_customer === true && !deliveryDateQ;
  const holdReason = (prevHoldReason && prevHoldReason !== 'human_takeover') ? prevHoldReason : (customerTurnIntent.hold ? customerTurnIntent.reason : (modelWait ? 'future_appointment' : ''));
  const waitForCustomer = !!holdReason || modelWait;
  let replies = normReplies(parsed).slice(0, 2);

  const lang = customerOutLang(cFresh, parsed.lang, history);
  // 本轮客户动作识别（确定性解析优先于模型槽位）
  const newInquirySwitch = detectNewInquirySwitch(turnTextEarly);
  const turnInfo = extractQtyInfo(turnTextEarly);
  const anyInfo = extractQtyInfo(recentInboundWindow);
  const effectiveInfo = (turnInfo.qty > 0 || turnInfo.styles > 0 || turnInfo.sampleQty > 0 || turnInfo.forecastQty > 0 || turnInfo.corrected) ? turnInfo : anyInfo;
  const qtyTiersEarly = effectiveInfo.tiers || [];
  const parsedSlotsForLead = { ...(parsed.slots || {}) };
  const CAT_NAMES = { backpacks: 'backpacks', totes: 'totes', crossbody: 'crossbody', 'womens-bags': 'women bags', travel: 'travel bags', kids: 'kids bags', laptop: 'laptop bags', clutches: 'clutches', mens: 'men bags', mummy: 'mummy bags', chest: 'chest bags' };
  if (qtyTiersEarly.length >= 2) {
    parsedSlotsForLead.qty_num = Math.max(...qtyTiersEarly);
    parsedSlotsForLead.qty_tiers = qtyTiersEarly;
  } else if (qtyTiersEarly.length === 1) {
    parsedSlotsForLead.qty_num = qtyTiersEarly[0];
    parsedSlotsForLead.qty_tiers = qtyTiersEarly;
  }
  // 客户只说要样品（尚未确认大货）：样品数不能当大货数量，也不能据此收尾/关单
  if (effectiveInfo.sampleQty > 0 && effectiveInfo.qty <= 0) {
    parsedSlotsForLead.sample_qty = effectiveInfo.sampleQty;
    parsedSlotsForLead.qty_num = 0; parsedSlotsForLead.qty_tiers = [];
    if (effectiveInfo.forecastQty > 0) parsedSlotsForLead.forecast_qty = effectiveInfo.forecastQty;
    if (String(parsed.action || '') === 'close') parsed.action = 'continue';
  }
  if (effectiveInfo.styles > 0) { parsedSlotsForLead.style_count = effectiveInfo.styles; parsedSlotsForLead.per_style_qty = effectiveInfo.perStyle; }
  // 客户切换成另一个订单/新品类：旧款式、旧数量、旧定制、地址全部清空，不能带入新询价
  if (newInquirySwitch) {
    parsedSlotsForLead.qty_num = 0; parsedSlotsForLead.qty_tiers = []; parsedSlotsForLead.sample_qty = 0; parsedSlotsForLead.forecast_qty = 0;
    parsedSlotsForLead.sku = ''; parsedSlotsForLead.product = '';
    parsedSlotsForLead.style_count = 0; parsedSlotsForLead.per_style_qty = 0;
    parsedSlotsForLead.address = ''; parsedSlotsForLead.zip = ''; parsedSlotsForLead.custom = null; parsedSlotsForLead.timeline = 'unknown'; parsedSlotsForLead.business = null;
    const catN = categorySlugOfText(turnTextEarly);
    if (catN) parsedSlotsForLead.product = CAT_NAMES[catN] || catN;
    parsed.action = parsed.action === 'close' ? 'continue' : parsed.action;
  } else {
    // 多轮短句合并（同一轮连发 "Backpacks" / "500 pcs" / "No logo"）：确定性补齐模型漏掉的品类与定制
    const catTurn = categorySlugOfText(turnTextEarly);
    if (catTurn && !String(parsedSlotsForLead.product || '').trim()) parsedSlotsForLead.product = CAT_NAMES[catTurn] || catTurn;
    if (/\b(?:no\s+logo|without\s+logo|no\s+custom(?:ization|isation)?|without\s+custom(?:ization|isation)?|plain\s+bag|unbranded)\b|sin\s+logo|sin\s+logotipo|sans\s+logo|sem\s+logo|ohne\s+logo|без\s+логотипа|بدون\s*(?:شعار|لوجو)|不要\s*logo|不用\s*logo|无\s*logo|不要定制|不需要定制/i.test(turnTextEarly)) parsedSlotsForLead.custom = false;
    else if (/\b(?:with\s+(?:my|our)\s+logo|need\s+logo|custom\s+logo|add\s+logo|oem|odm)\b|要\s*logo|定制\s*logo/i.test(turnTextEarly)) parsedSlotsForLead.custom = true;
  }
  const lead = scoreLead({ ...(newInquirySwitch ? {} : (cFresh.slots || {})), ...parsedSlotsForLead }, settings);
  const slots = lead.slots;
  const { grade: aiGrade, score, allCore } = lead;
  // 人工手动设置的 A/B/C 等级优先：AI 仍更新分数/摘要，但不覆盖 grades_manual 锁定的等级，并按该等级执行销售动作
  const manualGrade = cFresh.grade_manual && ['A', 'B', 'C'].includes(cFresh.grade) ? cFresh.grade : '';
  const grade = manualGrade || aiGrade;
  const leadEff = manualGrade ? { ...lead, grade: manualGrade } : lead;

  let action = ['continue', 'handoff', 'finish', 'close'].includes(parsed.action) ? parsed.action : 'continue';
  const modelAction = action;
  let status = cFresh.status;
  let needsHuman = cFresh.needs_human || 0;

  // 本轮客户意图 + 全部图片识别（多图聚合）+ 销售资格 + 报价状态（先算好，后续状态机/红线/守卫/链接与发图共用）
  const links = siteLinks(lang);
  const turnImgs = collectTurnImageRecognitions(history);
  const allImgs = collectConversationImageRecognitions(history, 12);
  const activeImgs = turnImgs.length ? turnImgs : allImgs;
  const imgBrief = turnImageBrief(activeImgs);
  const recViews = recognizedProductViews(activeImgs.map((x) => x.rec).filter(Boolean), lang);
  let matched = matchTurnProducts(history, inboundRecent, slots, imgBrief, recViews, lang, 2);
  // 引用回复（v0.7.39 缩略图）指向哪张产品图/卡片 → 本轮款式绑定到被引用的那一款
  const quotedProd = quotedProductFromHistory(history, lang);
  if (quotedProd && !matched.some((p) => (p.sku && p.sku === quotedProd.sku) || (p.slug && p.slug === quotedProd.slug))) matched = [quotedProd, ...matched].slice(0, 2);
  if (quotedProd) matched = [quotedProd, ...matched.filter((p) => (p.sku || p.slug) !== (quotedProd.sku || quotedProd.slug))].slice(0, 2);
  // 客户点名了款号但产品库查不到：绝不拿同品牌近似款顶替
  const explicitSkusTurn = extractExplicitSkus(`${turnTextEarly} ${inboundRecent}`);
  const unknownSku = (!quotedProd && explicitSkusTurn.length && !matched.some((p) => explicitSkusTurn.includes(String(p.sku || '').toUpperCase()))) ? explicitSkusTurn[0] : '';
  if (unknownSku) { matched = []; slots.product = ''; slots.sku = ''; parsedSlotsForLead.product = ''; }
  const lastInMsg = [...history].reverse().find((m) => m && m.dir === 'in');
  let quotedHadRef = false;
  if (lastInMsg && lastInMsg.reply_to) { try { const qq = JSON.parse(lastInMsg.reply_to); quotedHadRef = !!(qq && qq.id); } catch {} }
  const quoteUnresolved = quotedHadRef && !quotedProd && !unknownSku && /\b(?:this|that)\s+(?:one|style|model|bag|backpack|handbag|tote|design)\b|\bthis\s+one\b|这一个|这款/i.test(turnTextEarly);
  if (quoteUnresolved) matched = [];
  if (quoteUnresolved) parsedSlotsForLead.product = '';
  if (quotedProd && !newInquirySwitch && !slots.product) slots.product = quotedProd.title;
  if (quotedProd && !newInquirySwitch) { if (!slots.sku) slots.sku = quotedProd.sku || ''; if (!slots.product) slots.product = quotedProd.title; }
  if (logoDocInHistory && parsedSlotsForLead.custom !== false && slots.custom !== false) slots.custom = true;
  if (adCat && !newInquirySwitch && !unknownSku && !quoteUnresolved && !slots.product) slots.product = ({ backpacks: 'backpacks', totes: 'totes', crossbody: 'crossbody', 'womens-bags': 'women bags', travel: 'travel bags', kids: 'kids bags', laptop: 'laptop bags', clutches: 'clutches', mens: 'men bags', mummy: 'mummy bags', chest: 'chest bags' })[adCat] || adCat;
  const slotsForPolicy = { ...slots, product: slots.product || (quotedProd && quotedProd.title) || imgBrief.productTitle || imgBrief.summary?.categoryName || '' };
  const catSlugCandidate = categorySlugOfText(`${slotsForPolicy.product} ${turnTextEarly} ${imgBrief.text} ${inboundRecent}`) || (quotedProd && quotedProd.category) || imgBrief.summary?.category || '';
  if (catSlugCandidate) matched = matched.filter((p) => categoryCompatibleSlug(p && p.category, catSlugCandidate));
  const policy = buildSalesPolicy(history, slotsForPolicy, matched, inboundRecent);
  policy.categorySlug = catSlugCandidate;
  const quoteBase = buildQuoteState(history, slots, matched, inboundRecent);
  const newInc = extractIncotermInfo(turnTextEarly);
  const quote = newInquirySwitch ? { ...quoteBase, asked: isQuoteRequest(turnTextEarly), qty: 0, tiers: [], allProvided: false, quotePath: 'incomplete', portMissing: ['FOB', 'CIF', 'CFR'].includes(newInc.term) && !newInc.port, term: newInc.term || quoteBase.term, port: newInc.term ? newInc.port : quoteBase.port, door: !!newInc.door, exw: newInc.term === 'EXW' } : quoteBase;
  const qtyTiers = qtyTiersEarly.length ? qtyTiersEarly : extractQtyTiers(recentInboundWindow);
  const quoteReady = quote.asked && quote.styleConfirmed && quote.allProvided;
  // 预约/停联/交期询问/身份提问/付款问题/投诉/未知款/引用失效等：本轮不进入销售推进与报价追问
  const suppressSales = waitForCustomer || deliveryDateQ || identityQ || paymentQ || !!unknownSku || quoteUnresolved;

  // 全自动成交模式：A 类高意向 / 信息完整不再强行转人工停聊 —— 标记「待处理」提醒人工报价，但 AI 继续跟进
  if (grade === 'A') {
    action = 'handoff';
    needsHuman = 1;
  } else if (grade === 'C' && (action === 'close' || allCore || slots.role === 'personal') && effectiveInfo.sampleQty <= 0 && !suppressSales && !newInquirySwitch) {
    action = 'close';
    status = 'closed';
    needsHuman = 0;
  } else if (grade === 'B' && allCore) {
    action = 'finish';
    needsHuman = 1;
  }
  // 模型明确判定要转人工（含 A 类）：真正切换到人工接管，不能只改 action 不改 status、也不能把 handoff 翻回 ai
  if (modelAction === 'handoff' && action !== 'close' && status === 'ai') {
    action = 'handoff';
    needsHuman = 1;
    status = 'human';
  }
  // 报价信息齐全（按术语：EXW 款式+数量；FOB/CIF 款式+数量+目的港；到门/默认 款式+数量+地址+邮编）优先级最高：强制转人工、停止 AI 托管
  if (quoteReady && !suppressSales) {
    action = 'handoff';
    needsHuman = 1;
    status = 'human';
  }
  // 红线逐条检查：违规的那条换成对应安全话术（价格 / 越权承诺 / 定金各自不同）
  let blocked = 0;
  if (action === 'close') {
    replies = [{ t: pickT('close_c', lang), zh: '感谢您的关注！小单可在官网选购，批发或定制随时联系我们。' }];
  } else {
    for (const r of replies) {
      const rl = redlineCheck(r.t);
      if (!rl.ok) {
        blocked++;
        console.warn(`[ai] 红线拦截(${rl.reason}):`, r.t.slice(0, 80));
        const safeKey = rl.reason === 'promise' ? 'promise_safe' : 'price_safe';
        r.t = pickT(safeKey, lang);
        r.zh = rl.reason === 'promise' ? pickT('promise_safe', 'zh') : '价格取决于数量、定制和目的地，方便告诉我大概数量和是否需要定制 logo 吗？';
      }
      if (PRICE_RE.test(r.zh || '')) r.zh = r.zh.replace(PRICE_RE, '具体价格由业务员确认').replace(/\bdeposit\b/gi, '全款');
      // 样品硬性规定：客户没有明确索要样品时，自动删掉模型擅自提到的寄样/做样/样品句子
      if (!SAMPLE_ASK_RE.test(recentInboundWindow || inboundRecent)) {
        if (SAMPLE_MENTION_RE.test(r.t)) {
          const cleaned = stripSampleSentences(r.t);
          if (cleaned) r.t = cleaned;
          else r.t = pickT(activeImgs.length ? 'images_received' : 'ack_fresh', lang);
        }
        if (SAMPLE_MENTION_RE.test(r.zh || '')) r.zh = stripSampleSentences(r.zh);
      }
    }
  }
  if (blocked > 0) {
    const safeSet = new Set([pickT('price_safe', lang), pickT('promise_safe', lang)]);
    if (replies.every((r) => safeSet.has(r.t))) replies = [replies[0]];
  }
  // —— 确定性单轮守卫（优先级高于模型与后续销售兜底）——
  if (action !== 'close') {
    const styleMoqNum = Math.max(1, Math.round(Number(settings.moq_style ?? settings.moq) || 30));
    if (deliveryDateQ) {
      replies = [{ t: pickT('promise_safe', lang), zh: pickT('promise_safe', 'zh') }];
      needsHuman = 1;
      try { db.addEvent(jid, 'note', '待核实：客户询问具体交期（shipping date），已回复需核实，请负责人确认可发货日期'); } catch {}
    } else if (identityQ) {
      replies = [{ t: pickT('identity_ai', lang), zh: pickT('identity_ai', 'zh') }];
    } else if (paymentQ) {
      replies = [{ t: pickT('payment_safe', lang), zh: pickT('payment_safe', 'zh') }];
      needsHuman = 1;
      try { db.addEvent(jid, 'note', '客户询问付款方式/定金：已按“100% before shipment”口径回复，具体收款方式待人工确认'); } catch {}
    } else if (effectiveInfo.sampleQty > 0 && effectiveInfo.qty <= 0) {
      const sk = effectiveInfo.forecastQty > 0 ? 'sample_forecast_ack' : 'sample_ack';
      replies = [{ t: pickT(sk, lang), zh: pickT(sk, 'zh') }];
    } else if (unknownSku) {
      replies = [{ t: pickT('unknown_sku', lang), zh: pickT('unknown_sku', 'zh') }];
      try { db.addEvent(jid, 'note', `待核实：客户询问未知款号 ${unknownSku}，知识库无此款，已请客户重发款号或参考图`); } catch {}
    } else if (quoteUnresolved) {
      replies = [{ t: pickT('quote_clarify', lang), zh: pickT('quote_clarify', 'zh') }];
    } else if (waitForCustomer) {
      replies = [{ t: pickT('hold_ack', lang), zh: pickT('hold_ack', 'zh') }];
    } else if (newInquirySwitch) {
      replies = [{ t: pickT('new_inquiry_ack', lang), zh: pickT('new_inquiry_ack', 'zh') }];
    } else if (effectiveInfo.styles > 0 && effectiveInfo.perStyle > 0 && effectiveInfo.perStyle < styleMoqNum) {
      replies = [{ t: pickT('per_style_low', lang), zh: pickT('per_style_low', 'zh') }];
    } else if (quote.asked && logoDocInHistory && !quote.styleConfirmed) {
      const qn = Number(quote.qty) || Number(slots.qty_num) || 0;
      const termTxt = quote.term || '';
      const en = `Got it — ${qn ? qn + ' pcs ' : ''}${termTxt ? termTxt + ' ' : ''}with your logo, noted. Which bag style should we put the logo on? You can send me a picture, a link, or tell me the type of bag.`;
      const zh = `好的，${qn ? qn + ' 件 ' : ''}${termTxt ? termTxt + ' ' : ''}带 logo 我先记下。那要把 logo 做在哪一款包上？可以发我图片、链接，或者告诉我包的款式类型。`;
      replies = [{ t: en, zh }];
    } else if (detectWeightQuestion(turnTextEarly) && !(matched[0] && matched[0].summary && /\bkg\b|\bweight\b/i.test(matched[0].summary))) {
      replies = [{ t: pickT('weight_check', lang), zh: pickT('weight_check', 'zh') }];
      try { db.addEvent(jid, 'note', `待核实：客户询问${matched[0]?.sku ? ' ' + matched[0].sku + ' ' : ''}重量，知识库缺少准确重量`); } catch {}
    } else if (detectLaptopFitQuestion(turnTextEarly) && !(matched[0] && /laptop\s*(?:sleeve|compartment)/i.test(`${matched[0].title} ${matched[0].summary}`))) {
      const sizeTxt = (matched[0]?.sizes || []).join(' / ') || 'not confirmed yet';
      replies = [{ t: pickT('product_fit_check', lang).replace('{size}', sizeTxt), zh: pickT('product_fit_check', 'zh').replace('{size}', sizeTxt) }];
      needsHuman = 1;
      try { db.addEvent(jid, 'note', `待核实：客户询问${matched[0]?.sku ? ' ' + matched[0].sku + ' ' : ''}能否放笔记本电脑，知识库缺少内胆尺寸`); } catch {}
    } else if (adCat === 'backpacks' && !quote.styleConfirmed && !/backpack/i.test(replies.map((r) => String(r.t || '')).join(' '))) {
      replies = [{ t: pickT('ad_clue', lang), zh: pickT('ad_clue', 'zh') }];
    }
  }

  // 生成后事实守卫（在报价兜底之前）：已发图不重发/不再选款、已给品类/数量/EXW 不重复问、删编造爆款、清跨品类错链接
  if (action !== 'close') {
    replies = enforceReplyGuards(replies, {
      lang, turnImgsCount: turnImgs.length, allImgsCount: allImgs.length,
      knownCategory: !!policy.categorySlug, categorySlug: policy.categorySlug,
      qty: quote.qty, tiers: qtyTiers, exw: quote.exw, base: links.base,
    });
    if (!newInquirySwitch) replies = stripKnownInfoQuestions(replies, {
      lang, knownCategory: !!policy.categorySlug,
      qtyKnown: Number(quote.qty) > 0 || Number(slots.qty_num) > 0,
      customKnown: slots.custom === true || slots.custom === false,
    });
    if (!replies.length) replies = [{ t: pickT(quoteReady ? 'quote_ready' : (activeImgs.length ? 'images_received' : 'ack_fresh'), lang), zh: pickT(quoteReady ? 'quote_ready' : (activeImgs.length ? 'images_received' : 'ack_fresh'), 'zh') }];
  }

  // 报价纪律硬兜底：先确认款式 → 再按贸易术语问清（EXW 只需数量；FOB/CIF 要目的港；到门要城市/地址+邮编）
  if (action !== 'close' && quote.asked && !suppressSales) {
    const prevAiOut = history.filter((m) => m && m.dir === 'out' && (m.sender === 'ai' || !m.sender)).slice(-10).map((m) => String(m.text || '')).filter(Boolean);
    const dupPrev = (s) => prevAiOut.some((p) => isNearDuplicateText(p, s));
    const altReply = () => [pickQuoteFallbackReply(lang, quote, history, recentInboundWindow)];
    if (!quote.styleConfirmed) {
      if (!replies.some((r) => !dupPrev(r.t) && QUOTE_STYLE_OK_RE.test(`${r.t} ${r.zh || ''}`))) replies = altReply();
    } else if (quote.portMissing) {
      if (!replies.some((r) => !dupPrev(r.t) && /port|港口|puerto|ميناء|порт/i.test(`${r.t} ${r.zh || ''}`))) replies = altReply();
    } else if (quote.door && !(quote.hasAddress && quote.hasZip)) {
      if (!replies.some((r) => !dupPrev(r.t) && /city|country|address|城市|国家|地址/i.test(`${r.t} ${r.zh || ''}`))) replies = altReply();
    } else if (quote.allProvided) {
      // 款式已确认 + 数量 + 术语所需信息（EXW 不需要地址；FOB/CIF 有目的港；默认有地址+邮编）全部齐全：直接转人工、停止 AI 托管这条对话
      action = 'handoff';
      needsHuman = 1;
      status = 'human';
      if ((quote.tiers || []).length >= 2) {
        const fill = (tpl) => tpl.replace(/\b300\b/, String(quote.tiers[0])).replace(/\b500\b/, String(quote.tiers[1])).replace(/\bEXW\b/, quote.term || 'EXW');
        replies = [{ t: fill(pickT('tier_quote', lang)), zh: fill(pickT('tier_quote', 'zh')) }];
      } else if (!replies.some((r) => quoteReadyInText(`${r.t} ${r.zh || ''}`))) replies = altReply();
    } else if (quote.exw) {
      if (!replies.some((r) => !dupPrev(r.t) && QUOTE_QTY_OK_RE.test(`${r.t} ${r.zh || ''}`))) replies = altReply();
    } else if (quote.qty > 0 && !quote.hasAddress) {
      const ok = replies.some((r) => {
        const s = `${r.t} ${r.zh || ''}`;
        return !dupPrev(r.t) && QUOTE_ADDR_OK_RE.test(s) && QUOTE_FREIGHT_OK_RE.test(s) && QUOTE_WORD_OK_RE.test(s);
      });
      if (!ok) replies = altReply();
    } else if (quote.qty > 0 && quote.hasAddress && !quote.hasZip) {
      if (!replies.some((r) => !dupPrev(r.t) && QUOTE_ZIP_OK_RE.test(`${r.t} ${r.zh || ''}`))) replies = altReply();
    } else {
      const ok = replies.some((r) => {
        const s = `${r.t} ${r.zh || ''}`;
        return !dupPrev(r.t) && QUOTE_QTY_OK_RE.test(s) && QUOTE_ADDR_OK_RE.test(s) && QUOTE_ZIP_OK_RE.test(s);
      });
      if (!ok) replies = altReply();
    }
  }

  // 客户索要微信：如果模型回复里没带上微信号，自动补发一条（确保不漏发）
  const wx = wechatIdOf(settings);
  if (action !== 'close' && wx && askedForWechat(inboundRecent) && !replies.some((r) => String(r.t || '').includes(wx))) {
    replies = replies.slice(0, 2).concat([{ t: wechatMsgText(lang, wx), zh: `好的，我的微信是 ${wx}，加我方便发目录和细节。` }]);
  }

  // 产品卡片计划：客户在问最低价/预算款、接受上一条推荐的款式，或模型回复承诺“these two styles”时，
  // 最多发 2 张真实产品图卡片（自带产品名+产品页链接）；若客户已锁定具体款并明确要图也发；同一客户 12 小时内同款不重复发
  const wantsTwoCards = !!(policy.wantsBudget || policy.acceptsOffer || promisesMultipleStyles(replies) || policy.askCount >= 2);
  const recentImg = recentAiImages.get(jid) || {};
  const cardsToSend = action !== 'close' && policy.canImages && !quote.allProvided && !suppressSales && matched.filter((p) => {
    const k = p.sku || p.title;
    return p.img && /^https?:\/\//i.test(p.img) && !(recentImg[k] && Date.now() - recentImg[k] < 12 * 3600 * 1000);
  }).slice(0, wantsTwoCards ? 2 : 1) || [];
  if (cardsToSend.length) {
    // 即将发产品图卡片：删掉模型单独列出的“只有产品名/只有 /p/ 链接”的重复气泡，只保留简短介绍（避免一个标题气泡配错位中文链接）
    const normCardText = (x) => String(x || '').toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').replace(/\s+/g, ' ').trim();
    const cardTitles = cardsToSend.map((p) => normCardText(p.title)).filter((x) => x.length >= 8);
    const isBareProductReply = (r) => {
      const raw = String(r && r.t || '');
      if (!raw || /[?？]/.test(raw)) return false;
      const plain = normCardText(raw);
      if (!plain) return true;
      const hadProductLink = /\/p\//i.test(raw) || PRODUCT_PAGE_URL_RE.test(raw);
      if (hadProductLink && plain.length <= 120) return true;
      if (plain.length <= 95 && cardTitles.some((t) => t.startsWith(plain) || plain.startsWith(t) || (plain.length >= 12 && t.includes(plain)))) return true;
      return false;
    };
    const cleaned = replies.filter((r) => !isBareProductReply(r));
    if (cleaned.length) replies = cleaned;
  }

  // 销售纪律 + 链接/承诺硬兜底：不分享阶段清链接；未锁款只给分类/总目录；客户明确索要必须同轮给链接/卡片；空口承诺必须补链接或改问需求
  if (action !== 'close') {
    replies = fixIdentityInReplies(replies, settings);
    replies = enforceLinkAndPromise(replies, { policy, quote, links, matched, lang, willSendCards: cardsToSend.length > 0 });
    replies = ensureProductModelHasLink(replies, { matched, links, cardsToSend, lang });
  }
  // 最终文本兜底：① 客户数量/款式明显达标时删掉多余 MOQ 说教；② 与最近已发消息过像的复读气泡替换成换角度的新说法
  replies = filterMoqPitchReplies(replies, lang, { history, slots, settings, inboundRecent: recentInboundWindow });
  replies = filterDuplicateReplies(replies, history, lang, { quote, inboundRecent: recentInboundWindow });
  // 出站语言硬守卫：客户不是中文客户时，发出去的每条 AI 回复绝不能含中文；模型跑偏时强制翻译，翻译失败则丢弃该条
  if (lang !== 'zh') {
    const fixed = [];
    for (const r of replies) {
      const txt = String(r.t || '');
      if (!/[\u3400-\u9fff]/.test(txt)) { fixed.push(r); continue; }
      try {
        const out = await translateToLang(txt, lang, { priority: true });
        if (out && !/[\u3400-\u9fff]/.test(out)) fixed.push({ ...r, t: out });
        else console.warn('[ai] 出站语言守卫：译文仍含中文，已丢弃该条', jid);
      } catch (e) {
        console.warn('[ai] 出站语言守卫：翻译失败，已丢弃该条', jid, String(e?.message || e).slice(0, 100));
      }
    }
    replies = fixed.length ? fixed : [{ t: pickT(quoteReady ? 'quote_ready' : (activeImgs.length ? 'images_received' : 'ack_fresh'), lang), zh: pickT(quoteReady ? 'quote_ready' : (activeImgs.length ? 'images_received' : 'ack_fresh'), 'zh') }];
  }
  // 最终出站复查（W23）：翻译层返回的正文、兜底模板也要再过一遍红线，违规直接换成对应安全话术
  replies = finalOutboundGuard(replies, lang);
  // 产品图发送列表已在上面按产品卡片策略算好（cardsToSend），这里不再重复计算

  // 发送（每条按真人节奏：正在输入 → 随机延迟 → 发出）
  const sentList = [];
  let racedOut = false;
  let staleDraft = false;
  const stillAi = () => {
    const live = db.getContact(jid);
    return !!(live && live.status === 'ai' && String(db.getSetting('ai_global') || '1') === '1');
  };
  // 发前/发中竞态：LLM 生成或发送延迟期间客户又发来新消息（如把 500 改成 300）→ 当前草稿作废，绝不把旧数量发出去
  const lastTurnIn = [...history].reverse().find((m) => m && m.dir === 'in');
  const lastTurnInId = lastTurnIn ? String(lastTurnIn.id || '') : '';
  const newerInboundArrived = () => {
    try {
      const rows = db.getRecentMessages(jid, 8) || [];
      for (let i = rows.length - 1; i >= 0; i--) {
        const m = rows[i];
        if (m && m.dir === 'in') return String(m.id || '') !== lastTurnInId;
      }
    } catch {}
    return false;
  };
  const shouldAbortSend = () => newerInboundArrived() || !stillAi();
  try {
    for (const r of replies) {
      if (!stillAi()) { racedOut = true; break; }
      if (newerInboundArrived()) { racedOut = true; staleDraft = true; break; }
      if (db.getOutCountToday() >= config.ai.maxOutPerDay) break;
      const res = sendWithPacing ? await sendWithPacing(jid, r.t, shouldAbortSend) : await sendFn(jid, r.t);
      if (res && typeof res === 'object' && res.aborted) { racedOut = true; staleDraft = newerInboundArrived(); break; }
      const sentId = typeof res === 'string' ? res : null;
      const ts = Date.now();
      const mid = sentId || `ai-${ts}-${Math.random().toString(36).slice(2, 8)}`;
      db.addMessage({
        id: mid,
        jid, dir: 'out', sender: 'ai', type: 'text', text: r.t, translated: r.zh || '', ts, wa_ts: ts,
        ack: 1, ack_ts: ts,
        meta: JSON.stringify({ grade, score, action, ai: 1 }),
      });
      try { ssePublish('msg', { jid, message: db.getMessage(mid), contact: db.getContact(jid) }); } catch {}
      sentList.push({ id: mid, text: r.t });
      if (newerInboundArrived()) { racedOut = true; staleDraft = true; break; }
    }
  } catch (e) {
    console.error('[ai] 发送失败:', e.message);
    if (!sentList.length) return { error: 'send' };
  }
  if (racedOut) return { skipped: staleDraft ? 'newer_inbound' : 'raced_takeover', partial: sentList.length };
  if (!sentList.length) return { error: 'send' };
  // 自动补发匹配的产品图卡片（说明=产品名+产品页链接；最多 2 张）
  const sentImages = [];
  const failedCards = [];
  if (mediaSendFn && cardsToSend.length) {
    for (const p of cardsToSend) {
      if (!stillAi()) { racedOut = true; break; }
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
        } else failedCards.push(p);
      } catch (e) {
        failedCards.push(p);
        console.warn('[ai] 产品图发送失败:', p.sku || p.title, String(e?.message || e).slice(0, 100));
      }
    }
  } else if (cardsToSend.length && !mediaSendFn) {
    failedCards.push(...cardsToSend);
  }
  // 图片下载/发送失败兜底：把失败款的产品名+真实产品页链接以文字补发，绝不只剩“these two styles:”空承诺
  if (failedCards.length && stillAi() && db.getOutCountToday() < config.ai.maxOutPerDay) {
    const fbText = failedCards.slice(0, 2).map((p) => `${p.title}${p.url ? `: ${p.url}` : ''}`).join('\n').slice(0, 900);
    if (fbText) {
      try {
        const sentId = sendWithPacing ? await sendWithPacing(jid, fbText) : await sendFn(jid, fbText);
        const ts = Date.now();
        const mid = sentId || `ai-fb-${ts}-${Math.random().toString(36).slice(2, 8)}`;
        db.addMessage({ id: mid, jid, dir: 'out', sender: 'ai', type: 'text', text: fbText, translated: '', ts, wa_ts: ts, ack: 1, ack_ts: ts, meta: JSON.stringify({ grade, score, action, ai: 1, productFallback: 1 }) });
        try { db.addEvent(jid, 'note', `产品图发送失败（${failedCards.slice(0, 2).map((p) => p.sku || p.title).join('、')}），已用文字产品页链接兜底，图片通道待人工核查`); } catch {}
        try { ssePublish('msg', { jid, message: db.getMessage(mid), contact: db.getContact(jid) }); } catch {}
        sentList.push({ id: mid, text: fbText });
      } catch (e) { console.warn('[ai] 产品图失败后文字兜底也失败:', String(e?.message || e).slice(0, 100)); }
    }
  }

  if (racedOut) return { skipped: 'raced_takeover', partial: sentList.length, images: sentImages.length };
  // 发送/发图期间也可能被人工接管：落库前再确认一次，绝不能把人工状态覆盖回 AI
  const cAfter = db.getContact(jid);
  if (!cAfter || cAfter.status !== 'ai') return { skipped: 'raced_takeover', partial: sentList.length, images: sentImages.length };
  const now = Date.now();
  const quoteHandoff = quoteReady && (cFresh.status !== 'human' || !cFresh.needs_human);
  const handoffNow = status === 'human' && (cFresh.status !== 'human' || !cFresh.needs_human);
  const patch = applyAiProfile(jid, cFresh, parsed, leadEff);
  // 沉默跟进严格按设置里的间隔和次数：本轮回复后按设置沉默间隔安排下一次；客户约定/拒绝/人工接管不排期；
  // 累计次数达到上限后标记 done，该客户永久不再自动沉默跟进（不留任何隐藏的“每日一次”覆盖设置）
  const minIdleMs = effectiveMinIdleMs(settings);
  const maxF = Math.max(1, Math.min(10, Number(settings.ai_max_followups) || 3));
  const countSoFar = Number(cFresh.ai_followups) || 0;
  const alreadyDone = Number(cFresh.ai_followup_done || 0) === 1;
  const quotaLeft = !alreadyDone && countSoFar < maxF;
  const followupOn = Number(cFresh.ai_followup_on ?? 1) !== 0;
  const doneFlag = (alreadyDone || countSoFar >= maxF) ? 1 : 0;
  const nextAt = (status === 'ai' && !waitForCustomer && followupOn && quotaLeft) ? now + minIdleMs : 0;
  const finalHold = waitForCustomer || status === 'human';
  const finalHoldReason = waitForCustomer ? (holdReason || 'future_appointment') : (status === 'human' ? 'human_takeover' : '');
  const lastCustomerMsg = [...history].reverse().find((m) => m && m.dir === 'in');
  const rawSummary = adCat && !quote.styleConfirmed ? `${String(parsed.summary || cFresh.summary || '').trim()}（广告线索：${adCat}，待客户确认）` : String(parsed.summary || cFresh.summary || '');
  const cleanSummary = sanitizeAiSummary(rawSummary, { tiers: qtyTiers, exw: quote.exw, lastCustomerText: String(lastCustomerMsg?.text || '') });
  const incLabel = quote.exw ? '数量+客户确认 EXW（无需地址邮编）'
    : (['FOB', 'CIF', 'CFR'].includes(quote.term) ? `数量+${quote.term}${quote.port ? ' ' + quote.port : ''}（待核价）`
      : (quote.door || quote.term === 'DAP' || quote.term === 'DDP' ? '数量+到门地址邮编（待核运费）' : '数量+真实地址+邮编'));
  const quoteLabel = `${quote.quotedProduct?.sku ? '款式 ' + quote.quotedProduct.sku + ' + ' : '款式+'}${incLabel}`;
  db.updateContact(jid, {
    ...patch,
    slots, grade, score,
    summary: cleanSummary.slice(0, 300),
    lang, status, needs_human: needsHuman,
    bot_turns: (cFresh.bot_turns || 0) + 1,
    last_ts: now,
    ai_next_followup_at: nextAt,
    ai_followup_done: doneFlag,
    ai_followup_hold: finalHold ? 1 : 0,
    ai_followup_hold_ts: finalHold ? (waitForCustomer && cFresh.ai_followup_hold_ts && holdReason ? Number(cFresh.ai_followup_hold_ts) || now : now) : 0,
    ai_followup_hold_reason: finalHoldReason,
  });
  try {
    const gradeChanged = (cFresh.grade || '') !== (grade || '');
    const statusChanged = (cFresh.status || '') !== status;
    if (quoteHandoff) db.addEvent(jid, 'handoff', `报价信息已齐（${quoteLabel}），已停止 AI 托管并转人工，等待制作报价单`);
    else if (handoffNow) db.addEvent(jid, 'handoff', `AI 请求人工接管${action === 'handoff' ? '' : '（客户需要人工跟进）'}`);
    else if (statusChanged && status === 'closed') db.addEvent(jid, 'ai', `AI 判定 ${grade || 'C'} 类，已礼貌收尾`);
    else if (gradeChanged && grade) db.addEvent(jid, 'ai', `AI 初筛评级：${grade} 类（${score} 分）${grade === 'A' ? '，标记待人工报价/PI，AI 继续跟进' : ''}`);
    else if (grade === 'A' && action === 'handoff' && !cFresh.needs_human) db.addEvent(jid, 'ai', `AI 判定 A 类高意向（${score} 分），待人工出报价/PI，AI 继续跟进`);
  } catch {}
  // 毫秒级推送：AI 回复/送达回执/转人工状态立刻同步到网页
  try {
    const finalContact = db.getContact(jid);
    if (finalContact) ssePublish('contact', { jid, contact: finalContact });
    if (handoffNow) {
      const ev = (db.listEvents(jid, 1) || [])[0];
      ssePublish('handoff', { jid, contact: finalContact, content: ev?.content || '', ts: ev?.ts || now, id: ev?.id || 0, quoteReady });
    }
  } catch {}
  console.log(`[ai] ${jid} → grade=${grade || '-'} score=${score} action=${action} status=${status} bubbles=${sentList.length}${sentImages.length ? ` images=${sentImages.length}` : ''} policy=${policy.qualified ? 'qualified' : policy.repeated ? 'repeated' : 'discover'}`);
  return { grade, score, action, status, handoff: handoffNow, replies: sentList.map((s) => s.text), images: sentImages, reply: sentList[0]?.text || '' };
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
    if (c && c.status === 'ai' && !c.ai_followup_hold && Number(c.ai_followup_on ?? 1) !== 0 && Number(c.ai_followup_done || 0) !== 1) db.updateContact(jid, { ai_next_followup_at: Date.now() + delayMin * 60000 });
  } catch {}
  return delayMin;
}

/** AI 主动跟进：客户沉默后，由 AI 根据上下文决定发什么、发几条、下次什么时候再跟进 */
export async function aiFollowup(jid, sendWithPacing) {
  const settings = db.allSettings();
  if (String(settings.ai_global) !== '1' || String(settings.ai_followup_enabled) !== '1') return { skipped: 'off' };
  const contact = db.getContact(jid);
  if (!contact || contact.status !== 'ai') return { skipped: 'not_ai' };
  if (Number(contact.ai_followup_on ?? 1) === 0) return { skipped: 'followup_off' };
  if (Number(contact.ai_followup_done || 0) === 1) return { skipped: 'followup_exhausted' };
  if (db.getOutCountToday() >= config.ai.maxOutPerDay - 2) return { skipped: 'daily_cap' };
  const maxF = Math.max(1, Math.min(10, Number(settings.ai_max_followups) || 3));
  if ((contact.ai_followups || 0) >= maxF) {
    db.updateContact(jid, { ai_followup_done: 1, ai_next_followup_at: 0 });
    return { skipped: 'max_followups' };
  }
  // 硬守卫①：客户约定未来再聊 / 明确拒绝 / 人工接管中 → 绝不自动跟进
  if (contact.ai_followup_hold) return { skipped: 'followup_hold' };
  // 硬守卫②：严格按设置的沉默间隔，未到时间绝不调用模型
  const minIdleMs = effectiveMinIdleMs(settings);
  const recent = db.getRecentMessages(jid, 24);
  const last = recent[recent.length - 1];
  if (!last || last.dir !== 'out') return { skipped: 'awaiting_reply' };
  // 硬守卫②.5：人工最后回复晚于客户最后来信（人工已接手且客户未回）→ 永不自动跟进，保持人工主线
  const fuLastHuman = [...recent].reverse().find((m) => m && m.dir === 'out' && m.sender === 'human');
  const fuLastIn = [...recent].reverse().find((m) => m && m.dir === 'in');
  if (fuLastHuman && (!fuLastIn || Number(fuLastHuman.ts || 0) > Number(fuLastIn.ts || 0))) {
    db.updateContact(jid, { ai_next_followup_at: 0, ai_followup_hold: 1, ai_followup_hold_ts: Date.now(), ai_followup_hold_reason: 'human_takeover' });
    try { db.addEvent(jid, 'ai', '检测到人工最后回复后客户尚未再发新消息：已暂停自动跟进，等待客户回复'); } catch {}
    return { skipped: 'human_takeover' };
  }
  if (Date.now() - (Number(last.ts) || Number(contact.last_ts) || 0) < minIdleMs) return { skipped: 'too_soon' };
  // 硬守卫③：最后一段客户来信已约定“明天/晚点/看完再回复/let you know”等 → 暂停，不调用模型
  const turnIntent = analyzeFollowupIntent(lastCustomerTurnTexts(recent));
  if (turnIntent.hold) {
    db.updateContact(jid, { ai_next_followup_at: 0, ai_followup_hold: 1, ai_followup_hold_ts: Date.now(), ai_followup_hold_reason: turnIntent.reason });
    return { skipped: 'followup_hold' };
  }
  // 硬守卫④（W44）：客户在等我方核价/报价（AI 已承诺稍等，或已标记 needs_human）→ 只提醒内部负责人，绝不发消息催客户
  const fuLastOut = String(last.text || '');
  if (Number(contact.needs_human || 0) === 1 || quoteReadyInText(fuLastOut)) {
    try { db.addEvent(jid, 'note', '内部提醒：客户在等我方核价/报价，请负责人尽快出价；本轮不向客户发催问消息'); } catch {}
    db.updateContact(jid, { ai_next_followup_at: Date.now() + minIdleMs });
    return { skipped: 'awaiting_quote', reminded: 1 };
  }
  // 硬守卫⑤（W42）：上一轮已问过基础问题且没有新增有效信息（尺寸等没给过的卖点）→ 跳过空泛催问，避免模板式空跑
  const fuInTxt = recent.filter((m) => m && m.dir === 'in').slice(-5).map((m) => String(m.text || '')).join('\n');
  const fuOutTxt = recent.filter((m) => m && m.dir === 'out').slice(-10).map((m) => String(m.text || '')).join('\n');
  const fuLastAskedBasic = /[?？]/.test(fuLastOut) && /(?:how\s+many|quantity|qty|pieces?|which\s+style|what\s+type|address|postal|city|country|多少|数量|款式|地址|邮编)/i.test(fuLastOut);
  const fuConcern = /(?:display|shelf|space|dimension|size\b|陈列|空间|尺寸|货架|摆放|放得下)/i.test(fuInTxt);
  const fuMatched = findMatchingProducts(fuInTxt, {}, 'en', 2) || [];
  const fuFreshSize = fuMatched.some((p) => Array.isArray(p.sizes) && p.sizes.some((sz) => /(?:cm|inch|×|x\s*\d)/i.test(String(sz)) && !fuOutTxt.includes(String(sz))));
  if (fuLastAskedBasic && !(fuConcern && fuFreshSize)) {
    db.updateContact(jid, { ai_next_followup_at: Date.now() + minIdleMs });
    try { db.addEvent(jid, 'ai', '沉默跟进跳过：上一轮已提问且无新增有效信息，不发空泛催问，延后到下一个沉默周期'); } catch {}
    return { skipped: 'followup_no_value' };
  }
  const history = recent;
  let parsed = null;
  try { parsed = await requestAiTurn(contact, history, settings, 'followup'); }
  catch (e) {
    const delayMin = followupBackoff(jid, /认证|API Key/i.test(String(e.message || '')) ? 'auth' : 'llm');
    console.warn(`[ai-fu] LLM 失败（${delayMin} 分钟后重试该客户）:`, e.message);
    return { error: 'llm' };
  }
  if (!parsed) { followupBackoff(jid, 'bad_json'); return { skipped: 'bad_json' }; }
  // LLM 期间客户可能刚回信 / 人工可能刚接管 / 开关可能被关 / 客户可能已约定未来再聊
  const check = db.getRecentMessages(jid, 1);
  const cNow = db.getContact(jid);
  if (!cNow || cNow.status !== 'ai' || cNow.ai_followup_hold || Number(cNow.ai_followup_on ?? 1) === 0 || Number(cNow.ai_followup_done || 0) === 1 || !check.length || check[check.length - 1].dir === 'in') return { skipped: 'raced' };
  if ((cNow.ai_followups || 0) >= maxF) {
    db.updateContact(jid, { ai_followup_done: 1, ai_next_followup_at: 0 });
    return { skipped: 'max_followups' };
  }
  // 模型判断当前不该跟进（约定未来/拒绝/人工已介入）→ 不发送、不排期、写 hold
  if (parsed.wait_for_customer === true) {
    db.updateContact(jid, { ai_next_followup_at: 0, ai_followup_hold: 1, ai_followup_hold_ts: Date.now(), ai_followup_hold_reason: turnIntent.reason || 'future_appointment' });
    return { skipped: 'followup_hold' };
  }

  const fuRecentIn = history.filter((m) => m && m.dir === 'in').slice(-6).map((m) => String(m.text || '')).join('\n');
  const lang = customerOutLang(contact, parsed.lang, history);
  const fuTurnImgs = collectTurnImageRecognitions(history);
  const fuAllImgs = collectConversationImageRecognitions(history, 12);
  const fuImgBrief = turnImageBrief(fuAllImgs);
  const fuTiers = extractQtyTiers(fuRecentIn);
  const fuExw = detectExw(fuRecentIn);
  const fuCat = categorySlugOfText(`${cNow.slots?.product || ''} ${fuImgBrief.text} ${fuRecentIn}`) || fuImgBrief.summary?.category || '';
  let replies = normReplies(parsed).slice(0, 2);
  if (!replies.length) { followupBackoff(jid, 'empty'); return { skipped: 'empty' }; }
  replies = enforceReplyGuards(replies, { lang, turnImgsCount: fuTurnImgs.length, allImgsCount: fuAllImgs.length, knownCategory: !!fuCat, categorySlug: fuCat, qty: Number(cNow.slots?.qty_num) || 0, tiers: fuTiers, exw: fuExw });
  if (!replies.length) { followupBackoff(jid, 'empty'); return { skipped: 'empty' }; }
  const fuAskedSample = SAMPLE_ASK_RE.test(`${latestIntentText(history)}\n${fuRecentIn}`);
  for (const r of replies) {
    const rl = redlineCheck(r.t);
    if (!rl.ok) { r.t = pickT('price_safe', lang); r.zh = r.zh || '价格取决于数量、定制和目的地，方便告诉我大概数量和是否需要定制 logo 吗？'; }
    if (PRICE_RE.test(r.zh || '')) r.zh = r.zh.replace(PRICE_RE, '具体价格由业务员确认');
    if (!fuAskedSample) {
      if (SAMPLE_MENTION_RE.test(r.t)) { const cleaned = stripSampleSentences(r.t); r.t = cleaned || pickT(fuAllImgs.length ? 'images_received' : 'ack_fresh', lang); }
      if (SAMPLE_MENTION_RE.test(r.zh || '')) r.zh = stripSampleSentences(r.zh);
    }
  }
  replies = filterMoqPitchReplies(replies, lang, { history, slots: cNow.slots || {}, settings, inboundRecent: fuRecentIn });
  replies = filterDuplicateReplies(replies, history, lang, { inboundRecent: fuRecentIn });
  replies = fixIdentityInReplies(replies, settings);
  replies = ensureProductModelHasLink(replies, { matched: [], links: siteLinks(lang), cardsToSend: [], lang });
  // 出站语言硬守卫（跟进）：客户不是中文客户时，发出的每条消息绝不能含中文；模型跑偏则强制翻译或丢弃
  {
    const fixed = [];
    for (const r of replies) {
      const txt = String(r.t || '');
      if (!/[\u3400-\u9fff]/.test(txt)) { fixed.push(r); continue; }
      try {
        const out = await translateToLang(txt, lang, { priority: true });
        if (out && !/[\u3400-\u9fff]/.test(out)) fixed.push({ ...r, t: out });
        else console.warn('[ai-fu] 出站语言守卫：译文仍含中文，已丢弃该条', jid);
      } catch (e) {
        console.warn('[ai-fu] 出站语言守卫：翻译失败，已丢弃该条', jid, String(e?.message || e).slice(0, 100));
      }
    }
    replies = fixed.length ? fixed : [{ t: pickT(fuAllImgs.length ? 'images_received' : 'ack_fresh', lang), zh: pickT(fuAllImgs.length ? 'images_received' : 'ack_fresh', 'zh') }];
  }
  const sent = [];
  let fuRaced = false;
  try {
    for (const r of replies) {
      const live = db.getContact(jid);
      if (!live || live.status !== 'ai' || live.ai_followup_hold || Number(live.ai_followup_on ?? 1) === 0 || Number(live.ai_followup_done || 0) === 1 || String(db.getSetting('ai_global') || '1') !== '1' || String(db.getSetting('ai_followup_enabled') || '1') !== '1') { fuRaced = true; break; }
      if (db.getOutCountToday() >= config.ai.maxOutPerDay) break;
      const sentId = sendWithPacing ? await sendWithPacing(jid, r.t) : await sendFn(jid, r.t);
      const ts = Date.now();
      const mid = sentId || `ai-${ts}-${Math.random().toString(36).slice(2, 8)}`;
      db.addMessage({ id: mid, jid, dir: 'out', sender: 'ai', type: 'text', text: r.t, translated: r.zh || '', ts, wa_ts: ts, ack: 1, ack_ts: ts, meta: JSON.stringify({ grade: cNow.grade || '', score: cNow.score || 0, action: 'followup', followup: 1 }) });
      try { ssePublish('msg', { jid, message: db.getMessage(mid), contact: db.getContact(jid) }); } catch {}
      sent.push(mid);
    }
  } catch (e) {
    console.warn('[ai-fu] 发送失败:', e.message);
    if (!sent.length) { followupBackoff(jid, 'send'); return { error: 'send' }; }
  }
  if (fuRaced) {
    // 已实际发出消息（如发送过程中老板关闭开关/接管）：仍如实累计本次并写入永久停止标记，绝不能漏计导致以后超出上限
    if (sent.length) {
      try {
        const cR = db.getContact(jid);
        if (cR) {
          const count = (Number(cR.ai_followups) || 0) + 1;
          const maxReached = count >= maxF;
          db.updateContact(jid, {
            ai_followups: count, ai_last_followup_at: Date.now(),
            ai_followup_done: maxReached ? 1 : (Number(cR.ai_followup_done) || 0),
            ai_next_followup_at: 0,
          });
          db.addEvent(jid, 'ai', `AI 主动跟进第 ${count} 次${maxReached ? '（已达设置上限，该客户此后永久停止自动沉默跟进）' : '（发送期间状态变化，后续已暂停）'}`);
          const fc = db.getContact(jid); if (fc) ssePublish('contact', { jid, contact: fc });
        }
      } catch {}
    }
    return { skipped: 'raced', bubbles: sent.length };
  }
  if (!sent.length) return { skipped: 'daily_cap' };
  // 发送期间若老板手动接管/回复，不能继续把 AI 跟进计数与状态写回
  const cAfter = db.getContact(jid);
  if (!cAfter || cAfter.status !== 'ai' || cAfter.ai_followup_hold || Number(cAfter.ai_followup_on ?? 1) === 0 || Number(cAfter.ai_followup_done || 0) === 1 || String(db.getSetting('ai_global') || '1') !== '1' || String(db.getSetting('ai_followup_enabled') || '1') !== '1') return { skipped: 'raced', bubbles: sent.length };
  fuFailCount.delete(jid);
  const now = Date.now();
  const parsedSlotsFu = { ...(parsed.slots || {}) };
  if (fuTiers.length >= 2) { parsedSlotsFu.qty_num = Math.max(...fuTiers); parsedSlotsFu.qty_tiers = fuTiers; }
  else if (fuTiers.length === 1) { parsedSlotsFu.qty_num = fuTiers[0]; parsedSlotsFu.qty_tiers = fuTiers; }
  const lead = scoreLead({ ...(cNow.slots || {}), ...parsedSlotsFu }, settings);
  const manualGrade = cNow.grade_manual && ['A', 'B', 'C'].includes(cNow.grade) ? cNow.grade : '';
  const patch = applyAiProfile(jid, cNow, parsed, manualGrade ? { ...lead, grade: manualGrade } : lead);
  const nextDelayMs = effectiveMinIdleMs(settings); // 严格按设置里的沉默间隔
  const count = (cNow.ai_followups || 0) + 1;
  const maxReached = count >= maxF;
  db.updateContact(jid, {
    ...patch,
    slots: lead.slots, grade: cNow.grade || lead.grade, score: cNow.score || lead.score,
    summary: sanitizeAiSummary(String(parsed.summary || cNow.summary || ''), { tiers: fuTiers, exw: fuExw, lastCustomerText: String([...history].reverse().find((m) => m && m.dir === 'in')?.text || '') }).slice(0, 300), lang,
    ai_followups: count, ai_last_followup_at: now,
    ai_followup_done: maxReached ? 1 : (Number(cNow.ai_followup_done) || 0),
    ai_next_followup_at: maxReached ? 0 : now + nextDelayMs,
    last_ts: now, bot_turns: (cNow.bot_turns || 0) + 1,
  });
  try { db.addEvent(jid, 'ai', `AI 主动跟进第 ${count} 次${maxReached ? '（已达设置上限，该客户此后永久停止自动沉默跟进）' : ''}`); } catch {}
  try { const fc = db.getContact(jid); if (fc) ssePublish('contact', { jid, contact: fc }); } catch {}
  console.log(`[ai-fu] ${jid} followup#${count} bubbles=${sent.length} next=${maxReached ? 'none(exhausted)' : Math.round(nextDelayMs / 60000) + 'min'}`);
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
    const minIdle = effectiveMinIdleMs(settings); // 严格使用设置里的沉默间隔（仅夹取合法范围 15~1440 分钟）
    // 升级前累计次数已达到当前设置上限的客户补写永久停止标记，界面显示“已满”且调度永不再取
    try { db.markFollowupsExhausted(maxF); } catch {}
    const now = Date.now();
    // LLM 刚批量失败时先冷却 2 分钟，避免每 60 秒继续打模型接口
    if (lastLlmFailAt && now - lastLlmFailAt < 2 * 60000) return { done: 0, cooldown: true };
    const rows = db.listAiFollowupCandidates(now, 30, maxF, minIdle);
    let done = 0;
    for (const r of rows) {
      const c = db.getContact(r.jid);
      if (!c || c.status !== 'ai' || c.ai_followup_hold) continue;
      if (Number(c.ai_followup_on ?? 1) === 0) continue; // 单客沉默跟进开关关闭
      if (Number(c.ai_followup_done || 0) === 1) continue; // 已达上限，永久不跟进
      if ((c.ai_followups || 0) >= maxF) {
        db.updateContact(c.jid, { ai_followup_done: 1, ai_next_followup_at: 0 });
        continue;
      }
      const lastTs = c.last_ts || 0;
      if (now - lastTs < minIdle) continue;
      const recentAll = db.getRecentMessages(c.jid, 24);
      const last = recentAll[recentAll.length - 1];
      if (!last || last.dir !== 'out') continue;
      // 客户最后一段来信约定未来再聊/明确拒绝 → 写 hold，不调用模型
      const turnIntent = analyzeFollowupIntent(lastCustomerTurnTexts(recentAll));
      if (turnIntent.hold) {
        db.updateContact(c.jid, { ai_next_followup_at: 0, ai_followup_hold: 1, ai_followup_hold_ts: now, ai_followup_hold_reason: turnIntent.reason });
        try { const fc = db.getContact(c.jid); if (fc) ssePublish('contact', { jid: c.jid, contact: fc }); } catch {}
        continue;
      }
      const due = Number(c.ai_next_followup_at) || 0;
      if (due && due > now) continue;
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
  const history = db.getRecentMessages(jid, 12);
  const lang = customerOutLang(contact, '', history);
  const links = siteLinks(lang);
  const inbound = history.filter((m) => m.dir === 'in').slice(-2).map((m) => m.text).join(' ').slice(0, 300);
  const intentText = latestIntentText(history).slice(0, 300);
  const recentInSug = history.filter((m) => m && m.dir === 'in').slice(-6).map((m) => String(m.text || '')).join('\n');
  const moqSatSug = moqClearlySatisfied(recentInSug, contact.slots || {}, settings);
  const asksMoqSug = isAskingMoqQuestion(`${intentText}\n${recentInSug}`);
  const sampleSug = SAMPLE_ASK_RE.test(`${intentText}\n${recentInSug}`);
  const sugTurnImgs = collectTurnImageRecognitions(history);
  const sugAllImgs = collectConversationImageRecognitions(history, 12);
  const sugActiveImgs = sugTurnImgs.length ? sugTurnImgs : sugAllImgs;
  const imgBriefSug = turnImageBrief(sugActiveImgs);
  const recViewsSug = recognizedProductViews(sugActiveImgs.map((x) => x.rec).filter(Boolean), lang);
  const kbCtx = String(buildKbContext(`${intentText} ${imgBriefSug.text} ${contact.slots?.product || ''} ${contact.note || ''}`, contact.slots || {}, lang) || '').slice(0, 1900);
  const matchedSug0 = matchTurnProducts(history, intentText, contact.slots || {}, imgBriefSug, recViewsSug, lang, 2);
  const slotsForPolicySug = { ...(contact.slots || {}), product: contact.slots?.product || imgBriefSug.productTitle || imgBriefSug.summary?.categoryName || '' };
  const sugCatSlug = categorySlugOfText(`${slotsForPolicySug.product} ${imgBriefSug.text} ${intentText}`) || imgBriefSug.summary?.category || '';
  const matchedSug = sugCatSlug ? matchedSug0.filter((p) => categoryCompatibleSlug(p && p.category, sugCatSlug)) : matchedSug0;
  const policy = buildSalesPolicy(history, slotsForPolicySug, matchedSug, intentText);
  policy.categorySlug = sugCatSlug;
  const quote = buildQuoteState(history, contact.slots || {}, matchedSug, intentText);
  const sugStateCard = buildConversationStateCard({ history, slots: contact.slots || {}, quote, turnImgs: sugTurnImgs, allImgs: sugAllImgs });
  const wantsCatSug = wantsCatalogOrDesign(intentText);
  const playbookCtx = buildSalesPlaybookContext(`${intentText} ${imgBriefSug.text} ${contact.note || ''}`, contact.slots || {}, contact.stage || 'new', { routeText: `${intentText} ${imgBriefSug.text}` });
  const langLabel = langNameSafe(lang);
  const conv = history.filter((m) => String(m.text || '').trim()).slice(-10).map((m) => `${m.dir === 'in' ? '客户' : '我方'}：${String(m.text).slice(0, 260)}`).join('\n');
  const imgCtxSug = sugActiveImgs.length ? formatTurnImageRecognitionForPrompt(sugTurnImgs, sugAllImgs, lang) : '';
  const sys = `你是 ${company.name || 'Orient Carry'} 的业务员 "${id.en}"（中文名 ${id.cn}）本人，帮自己回复 WhatsApp 客户。请给出 3 条不同推进策略的中文回复建议：要像真人业务员在 WhatsApp 上随手打字，口语自然、简短（15~55 字），不要客服腔和邮件模板（不要“您好，感谢询价/很高兴为您服务/请随时联系”这类开场），每条只推进一个重点，可以直接发送。
【身份】你就是业务员 ${id.en}（${id.cn}）本人，绝不能自称 AI/助手/机器人，也不要编造其他名字、同事或头衔。
【公司】${company.name || 'Orient Carry'}，${company.intro || ''}；官网 ${company.website || 'orientcarry.com'}；起订量：${moqPromptLine(settings, company, moqSatSug)}；付款：${company.payment || '100% before shipment'}；地址只说 China。
【微信】${wechatRule(settings)}
【样品政策（硬性规定）】${sampleRule(settings)} 不主动提寄样/做样/免费样品；客户没要样品时所有建议都不要出现寄样字样。
【销售方法知识库（外贸销售精英方法，每条建议都要符合）】
${playbookCtx}
【销冠建议策略】3 条建议要覆盖不同推进策略，不要三条都是提问：①先共情/回应客户痛点或刚说的事 + 一个诊断问题；②给专业判断、价值或两个具体选项；③低门槛推进下一步或处理异议。避免机械客服腔，不编造案例/认证，不承诺折扣/交期，不用虚假紧迫感。
【反复追问/防复读】先看【对话】里我方最近 3 条发过的话：3 条建议都不能与已发过的消息相同或高度相似，也不要三条都只是换词重复同一个请求。客户反复追问价格/运费时，要换角度：先承接客户（理解他想先知道价格），再解释为什么要数量+地址+邮编（算准单价与运费、避免报错价），再给低门槛下一步（先给数量→先给大概 CNY 出厂参考价→地址邮编可稍后/代理提供→再出正式报价单）。
【官网链接纪律（先诊断后推荐）】当前状态：客户索要资料次数=${policy.askCount}；已识别品类=${policy.productKnown ? '是' : '否'}；需求清晰=${policy.qualified ? '是' : '否'}；本轮先问需求再推荐=${policy.consult ? '是' : '否'}；允许给链接=${policy.canShare ? '是' : '否'}。
- 需求没聊清楚前，绝不要让建议里出现任何官网链接、产品链接或承诺发产品图；客户第一次泛泛要目录/图片/设计且没说品类时，建议先口语化承接并问清想看的品类/用途+大概数量（或是否定制），不要直接甩总目录。
- 只有当“允许给链接=是”时，才可把最相关的真实链接写进建议：客户已点名品类时只给对应分类/最匹配的产品链接，并顺手追问数量/定制，不要用无关总目录敷衍；总目录 ${links.catalog} ｜ 全部分类 ${links.categories} ｜ OEM/ODM 定制设计 ${links.custom} ｜ 在线报价 ${links.quote}；只能使用这些真实链接和下面参考里的产品链接，绝不编造 URL。
【报价纪律（硬性规定）】当前状态：款式已确认=${quote.styleConfirmed ? '是' : '否'}；贸易术语=${quote.exw ? 'EXW 出厂价（客户已确认，无需地址/邮编/运费）' : '未确认' }；订购数量=${quote.qty > 0 ? quote.qty : '未提供'}${Array.isArray(quote.tiers) && quote.tiers.length >= 2 ? `（客户给的是数量档位 ${quote.tiers.join(' / ')}，不是合计，绝不能写成已确认订购）` : ''}；真实邮寄地址=${quote.hasAddress ? '已有' : '未提供'}；邮编=${quote.hasZip ? '已有' : '未提供'}${sugAllImgs.length ? `；客户已发图片=${sugAllImgs.length} 张（已收到全部款式，禁止建议重发图片/重选款式）` : ''}。
${quote.exw ? '- EXW 报价：客户已确认 EXW/出厂价，只需要款式+数量，不要再问收货地址、城市、邮编或运费；建议直接确认按 EXW 准备报价单（转人工核算）。' : `- 报价前提：必须先确认款式（客户发来图片/款式链接，或客户让我们推荐且我们已推荐几款对应类型的包）；${sugAllImgs.length ? '款式看不清时不要硬认，按已发图片的包型/颜色推进确认，绝不让客户重发图片；' : '款式没确认前先请客户发图/链接或问清用途并推荐款式，'}不进入报价。
- 款式确认且客户询价：建议里要说明为什么要这些信息（单价随款式/数量变，运费看到货地址+邮编才算得准，不想报错价误导客户）；反复追问时不要复制上一句，要换角度解释并给低门槛下一步（先要数量→先给大概 CNY 出厂参考价→地址邮编可稍后/代理提供→再出正式报价单）；只给数量没有真实地址时，说明“目前只有数量没有真实地址，无法估算运费，可先给大概出厂参考单价（不含运费、会随运输浮动），稍后制作报价单”；三样齐全时建议“好的稍等，我给你制作报价单”（用客户语言）。不编造具体价格/运费。`}
【补充知识库】${safeKbNotes(settings.kb_notes, 800) || '（无）'}
${sugStateCard}
【产品摘要】${categoryDigest()}
【相关产品/FAQ】${kbCtx || '（无）'}
${imgCtxSug ? `${imgCtxSug}\n请结合该图片识别结果给建议：高置信可直接按该款介绍并推进；中置信先礼貌确认；低置信不要硬认款式。不要对客户提“系统识别”。\n` : ''}【客户】${contact.country || '未知'}｜阶段 ${STAGE_LABELS[contact.stage || 'new'] || '新询盘'}｜备注 ${String(contact.note || '无').slice(0, 200)}
【红线】不编造具体价格/运费/交期/折扣，不提定金，地址只说 China；${quote.exw ? '客户已确认 EXW：绝不再问地址/城市/邮编/运费，直接按款式+数量准备 EXW 报价单' : '问价时严格按报价纪律：先确认款式，款式确认后先问清订购数量+邮寄地址+邮编，只给数量没有真实地址时说明无法估算运费、可先给大概出厂参考价（不含运费、会随运输浮动）并稍后出报价单，三样齐全才说好的稍等制作报价单'}；需求没清楚前不能甩目录或产品链接，需求清楚后客户要资料时给最相关的真实链接。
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
    // 兜底：模型波动/全部触发红线时，仍给出 3 条安全且贴合当前场景的建议，保证按钮可用不报错
    const fb = [];
    if (moqSatSug && !asksMoqSug) fb.push({ label: sampleSug ? '样品政策' : '认可数量', zh: pickT(sampleSug ? 'sample_ok' : 'moq_ok', 'zh'), target: pickT(sampleSug ? 'sample_ok' : 'moq_ok', lang) });
    else if (sampleSug && !asksMoqSug) fb.push({ label: '样品政策', zh: pickT('sample_ok', 'zh'), target: pickT('sample_ok', lang) });
    if (quote.asked && quote.allProvided) {
      fb.push({ label: '确认报价单', zh: pickT('quote_ready', 'zh'), target: pickT('quote_ready', lang) });
    } else if (quote.asked && quote.styleConfirmed && !quote.allProvided) {
      const qf = pickQuoteFallbackReply(lang, quote, history, recentInSug);
      fb.push({ label: '说明报价原因', zh: qf.zh, target: qf.t });
    }
    if (quote.qty <= 0) fb.push({ label: '确认数量', zh: '这批大概要多少个？款式和 logo 要求也告诉我一下，我帮你把价格算准。', target: '' });
    if (!quote.exw) fb.push({ label: '确认目的国', zh: '你那边是发到哪个国家？我按目的地帮你把运输方案也一起算进去。', target: '' });
    if (!sugAllImgs.length) fb.push({ label: '推进款式', zh: '如果款式还没定，我可以先推荐几款合适的；你有偏好的类型或数量告诉我，我帮你挑。', target: '' });
    else fb.push({ label: '确认细节', zh: '款式我都看到了，颜色、logo 或包装有想法的话可以一起告诉我，我按你的要求整理。', target: '' });
    out = fb.slice(0, 3);
  }
  // 建议栏同样执行事实守卫：已发图/已知品类/已知数量/EXW 时不出现重问或错品类链接
  {
    const hasSugImgs = sugAllImgs.length > 0;
    const sugTiers = extractQtyTiers(recentInSug);
    const hasSugQty = Number(quote.qty) > 0 || sugTiers.length > 0;
    const bad = (s) => {
      const zh = String(s.zh || ''), tg = String(s.target || '');
      const all = `${zh} ${tg}`;
      if (hasSugImgs && (GUARD_RE.reaskImages.test(all) || GUARD_RE.reaskStyles.test(all))) return true;
      if (sugCatSlug && GUARD_RE.reaskCategory.test(all)) return true;
      if (hasSugQty && GUARD_RE.reaskQty.test(all)) return true;
      if (quote.exw && GUARD_RE.askAddress.test(all)) return true;
      if (GUARD_RE.bestseller.test(all)) return true;
      if (sugCatSlug && (stripWrongCategoryLinks(zh, sugCatSlug, links.base) !== zh || stripWrongCategoryLinks(tg, sugCatSlug, links.base) !== tg)) return true;
      return false;
    };
    const kept = out.filter((s) => !bad(s));
    if (kept.length) out = kept;
    else out = [{ label: quote.allProvided ? '确认报价单' : '自然承接', zh: pickT(quote.allProvided ? 'quote_ready' : 'ack_fresh', 'zh'), target: pickT(quote.allProvided ? 'quote_ready' : 'ack_fresh', lang) }];
  }
  // 客户索要微信：保证至少有一条建议带微信号（译文同步给出客户语言）
  const wx = wechatIdOf(settings);
  if (wx && askedForWechat(intentText) && !out.some((s) => String(s.zh || '').includes(wx) || String(s.target || '').includes(wx))) {
    out = [{ label: '提供微信', zh: `加我微信 ${wx}，方便给你发目录和细节。`, target: wechatMsgText(lang, wx) }, ...out].slice(0, 3);
  }
  // 样品硬性规定：客户没主动要样品时，过滤掉模型建议里擅自提寄样/做样的选项
  if (!sampleSug) {
    out = out.filter((s) => !SAMPLE_MENTION_RE.test(s.zh || '') && !SAMPLE_MENTION_RE.test(s.target || ''));
    if (!out.length) out = [{ label: '自然承接', zh: pickT('ack_fresh', 'zh'), target: pickT('ack_fresh', lang) }];
  }
  // 报价纪律：客户询价时，保证至少一条建议符合当前报价流程（反复追问自动换角度、不复制旧句）
  const prevAiSug = history.filter((m) => m && m.dir === 'out' && (m.sender === 'ai' || !m.sender)).slice(-10).map((m) => String(m.text || '')).filter(Boolean);
  const sugDup = (s) => prevAiSug.some((p) => isNearDuplicateText(p, s.zh || '') || (s.target && isNearDuplicateText(p, s.target)));
  if (quote.asked) {
    let ensure = null;
    const txt = (s) => `${s.zh || ''} ${s.target || ''}`;
    const qf = pickQuoteFallbackReply(lang, quote, history, recentInSug);
    const freshQuote = () => {
      if (!sugDup({ zh: qf.zh, target: qf.t })) return qf;
      const rp = { t: pickT('quote_reason_repeat', lang), zh: pickT('quote_reason_repeat', 'zh') };
      if (!sugDup({ zh: rp.zh, target: rp.t })) return rp;
      return { t: pickT('ack_fresh', lang), zh: pickT('ack_fresh', 'zh') };
    };
    if (!quote.styleConfirmed) {
      if (!out.some((s) => !sugDup(s) && QUOTE_STYLE_OK_RE.test(txt(s)))) ensure = { label: '先确认款式', zh: qf.zh, target: qf.t };
    } else if (quote.allProvided) {
      if (!out.some((s) => !sugDup(s) && quoteReadyInText(txt(s)))) ensure = { label: '准备报价单', zh: qf.zh, target: qf.t };
    } else if (quote.qty > 0 && !quote.hasAddress) {
      if (!out.some((s) => !sugDup(s) && QUOTE_ADDR_OK_RE.test(txt(s)) && QUOTE_FREIGHT_OK_RE.test(txt(s)) && QUOTE_WORD_OK_RE.test(txt(s)))) ensure = { label: '说明报价原因', zh: qf.zh, target: qf.t };
    } else if (quote.qty > 0 && quote.hasAddress && !quote.hasZip) {
      if (!out.some((s) => !sugDup(s) && QUOTE_ZIP_OK_RE.test(txt(s)))) ensure = { label: '补问邮编', zh: qf.zh, target: qf.t };
    } else {
      if (!out.some((s) => !sugDup(s) && QUOTE_QTY_OK_RE.test(txt(s)) && QUOTE_ADDR_OK_RE.test(txt(s)) && QUOTE_ZIP_OK_RE.test(txt(s)))) ensure = { label: '说明报价原因', zh: qf.zh, target: qf.t };
    }
    if (ensure) { const fq = freshQuote(); ensure = { ...ensure, zh: fq.zh, target: fq.t }; out = [ensure, ...out.filter((s) => !sugDup(s))].slice(0, 3); }
  }
  // MOQ 硬规则：客户数量/款式组合明显达标且未主动问 MOQ，建议里不出现起订量说教
  if ((moqSatSug || sampleSug) && !asksMoqSug) {
    const filtered = out.filter((s) => !MOQ_PITCH_RE.test(`${s.zh || ''} ${s.target || ''}`));
    out = filtered;
    const fbKey = sampleSug ? 'sample_ok' : 'moq_ok';
    if (!out.some((s) => isNearDuplicateText(s.zh || '', pickT(fbKey, 'zh')) || (s.target && isNearDuplicateText(s.target, pickT(fbKey, lang))))) {
      out = [{ label: sampleSug ? '样品政策' : '认可数量', zh: pickT(fbKey, 'zh'), target: pickT(fbKey, lang) }, ...out].slice(0, 3);
    }
    if (out.length < 3) {
      out = out.concat([
        { label: '推进款式', zh: sugAllImgs.length ? '你更偏向哪几款？告诉我包型、颜色或数量，我帮你确认细节。' : '你更偏向哪几款？发图片或说类型都行，我帮你确认细节。', target: '' },
        { label: '确认定制', zh: '颜色、logo 或包装有想法的话也可以一起告诉我。', target: '' },
      ]).slice(0, 3);
    }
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
      const useProduct = policy.qualified && policy.specificStyleKnown && matchedSug[0]?.url;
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
  // 建议栏也做复读过滤：与最近已发 AI 消息高度相似或彼此重复的建议去掉；全被过滤时给贴合场景的新建议
  {
    const kept = [];
    for (const s of out) {
      if (sugDup(s)) continue;
      if (kept.some((k) => isNearDuplicateText(k.zh || '', s.zh || '') || (s.target && k.target && isNearDuplicateText(k.target, s.target)))) continue;
      kept.push(s);
    }
    if (!kept.length) {
      if (moqSatSug && !asksMoqSug) kept.push({ label: sampleSug ? '样品政策' : '认可数量', zh: pickT(sampleSug ? 'sample_ok' : 'moq_ok', 'zh'), target: pickT(sampleSug ? 'sample_ok' : 'moq_ok', lang) });
      else if (sampleSug && !asksMoqSug) kept.push({ label: '样品政策', zh: pickT('sample_ok', 'zh'), target: pickT('sample_ok', lang) });
      else if (quote.asked) {
        let qf = pickQuoteFallbackReply(lang, quote, history, recentInSug);
        if (sugDup({ zh: qf.zh, target: qf.t })) qf = { t: pickT('quote_reason_repeat', lang), zh: pickT('quote_reason_repeat', 'zh') };
        if (sugDup({ zh: qf.zh, target: qf.t })) qf = { t: pickT('ack_fresh', lang), zh: pickT('ack_fresh', 'zh') };
        kept.push({ label: '说明报价原因', zh: qf.zh, target: qf.t });
      }
      else kept.push({ label: '自然承接', zh: pickT('ack_fresh', 'zh'), target: pickT('ack_fresh', lang) });
    }
    out = kept;
  }
  // 建议栏必须带客户语言译文：任何一条缺英文/目标语言译文时即时补齐，避免用户点击后输入框先出现中文
  if (lang !== 'zh') {
    await Promise.all(out.map(async (s) => {
      const cur = String(s.target || '').trim();
      if (cur && !/[\u3400-\u9fff]/.test(cur)) return;
      try {
        const tr = await translateToLang(s.zh || '', lang);
        if (tr && !/[\u3400-\u9fff]/.test(tr)) s.target = tr.slice(0, 600);
      } catch (e) { console.warn('[suggest] 补译文失败:', e.message); }
      if (!s.target || /[\u3400-\u9fff]/.test(s.target)) s.target = pickT('qualify_first', lang);
    }));
  }
  const finalSuggestions = out.slice(0, 3).map((s) => ({
    ...s,
    target: String(s.target || '').trim() || (lang === 'zh' ? s.zh : pickT('qualify_first', lang)),
  }));
  return { lang, suggestions: finalSuggestions, model: settingSpec('chat') };
}

function langNameSafe(code) {
  const map = { en: 'English', es: 'Spanish', fr: 'French', ar: 'Arabic', ru: 'Russian', pt: 'Portuguese', de: 'German', it: 'Italian', tr: 'Turkish', id: 'Indonesian', vi: 'Vietnamese', th: 'Thai', zh: 'Chinese' };
  return map[String(code || 'en').toLowerCase()] || 'English';
}