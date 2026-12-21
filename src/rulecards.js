// v0.7.34 规则卡引擎：多语言概念识别 + 规则卡元数据 + 本地混合评分路由
// 目标：客户换说法也能命中正确规则；多意图同时处理；避免把无关/冲突规则塞进提示词；不增加任何模型调用。
// 说明：本模块只做本地规则计算，不联网、不调用 LLM、不读写客户隐私。

export const RULE_GROUP_LABELS = {
  discovery: '- 技能包·需求与商机：',
  deal_strategy: '- 技能包·重点商机：',
  buyer_psychology: '- 技能包·买家心理：',
  target_accounts: '- 技能包·目标客户：',
  compliant_scripts: '- 技能包·合规话术：',
};

const GROUP_KEYS = ['discovery', 'deal_strategy', 'buyer_psychology', 'target_accounts', 'compliant_scripts'];

// 多语言概念识别：客户换说法时先归一成业务概念，再由规则卡按概念+优先级+阶段匹配。
// 英文用 \b 边界，其他语言用词组包含；输入同时检测原文与去重音小写文本。
const CONCEPT_RULES = {
  first_contact: /(?:^|[\s,!?？。，])(?:hi|hello|hey|good (?:morning|afternoon|evening|day)|greetings|first time|new inquiry|new enquiry)(?:$|[\s,!?？。，])|你好|您好|在吗|第一次|新询盘|新客户|hola|buenos dias|buenas tardes|bonjour|bonsoir|salut|مرحبا|السلام عليكم|привет|здравствуйте|salam|namaste|namaskar|assalamualaikum/i,
  need_discovery: /\b(?:need|needs|want|wants|looking for|look for|interested in|more info|more information|more details|details|information|require|requires|import|buy|purchase|sourcing|inquiry|enquiry|looking to buy|want to buy|want to order|need a quote|send details|tell me more|what do you have)\b|需要|想找|找厂家|找供应商|求购|采购|了解一下|详情|介绍|有什么|需要什么|busco|buscando|necesito|quiero comprar|quiero importar|mas informacion|detalles|informacion|quiero cotizar|cherche|recherche|besoin|je veux acheter|importer|plus d'infos|plus de details|informations|أبحث|أحتاج|أريد|معلومات|تفاصيل|ищу|нужн|хочу купить|импорт|подробнее|информац|chahiye|chahie|dhundh|kharidna|import karna|detail|jankari|चाहिए|ढूंढ|खरीदना|जानकारी|विवरण/i,
  vague_interest: /\b(?:interested|maybe interested|just looking|just browsing|browsing|more info|information|details|tell me more|send details|what do you have|hello|hi|hey|ok|okay)\b|了解一下|感兴趣|看看|详情|介绍|有什么|你好|在吗|interesado|solo mirando|informacion|detalles|mas informacion|interesse|je regarde|informations|details|مهتم|أطلع|تفاصيل|معلومات|интерес|смотрю|подробнее|информац|interested|details|jankari|dekh raha|जानकारी|रुचि|देख/i,
  supplier_switch: /\b(?:new supplier|looking for (?:a )?(?:new )?supplier|find (?:a )?(?:new )?supplier|change (?:my |our )?supplier|switch (?:my |our )?supplier|replace (?:my |our )?supplier|current supplier|existing supplier|change factory|new factory|new manufacturer|switch vendor)\b|换供应商|换厂家|找新供应商|找新厂家|新供应商|现有供应商|其他供应商|cambiar proveedor|cambiar de proveedor|nuevo proveedor|otro proveedor|busco proveedor|changer fournisseur|changer de fournisseur|nouveau fournisseur|autre fournisseur|cherche fournisseur|تغيير المورد|مورد جديد|مورد آخر|сменить поставщика|новый поставщик|другой поставщик|ищу поставщика|naya supplier|supplier change|doosra supplier|badalna|नया सप्लायर|सप्लायर बदलना|दूसरा सप्लायर/i,
  repeat_question: /\b(?:why (?:do you )?(?:ask|need|want|require)|why are you asking|asked (?:me )?(?:before|already)|you asked already|same question|again|repeat|told you|already told you|how many times|too many questions|stop asking)\b|为什么问|干嘛要|要这些|问这个|说了几次|不是说了|怎么又|又问|重复问|问这么多|别问了|ya kyun pooch raha|kitni baar|pehle bataya|फिर से क्यों|क्यों पूछ|बार-बार|por que preguntas|por que necesitas|ya te dije|otra vez|pourquoi demander|deja dit|encore|لماذا تسأل|قلت لك|مرة أخرى|почему спрашиваешь|уже говорил|зачем|снова|повтор/i,
  price: /\b(?:price|prices|pricing|cost|costs|how much|quote|quotation|quotation price|rate|rates|offer|unit price|factory price|fob price|cif price|ddp price|cheap|cheaper|cheapest|affordable)\b|价格|单价|报价|多少钱|怎么卖|出厂价|便宜点|最便宜|优惠点|precio|precios|cotizacion|cotizar|cuanto cuesta|cuanto vale|mas barato|barato|tarifa|prix|tarif|combien|devis|moins cher|pas cher|سعر|أسعار|كم|بكم|رخيص|أرخص|цена|стоимость|сколько|дешевле|дешевый|прайс|kitne ka|kitna paisa|rate kya|price kya|sasta|सस्ता|कीमत|रेट|कितना|दाम/i,
  price_objection: /\b(?:too expensive|expensive|too much|too high|way too high|way too much|way too expensive|high price|price is high|price is too high|quote is high|quote is too high|higher than|can'?t afford|can not afford|cannot afford|afford|out of (?:my |our )?budget|over (?:my |our )?budget|budget|tight budget|limited budget|low budget|cheaper|cheapest|lower price|lower the price|best price|better price|better on (?:the )?price|do better on (?:the )?price|price can be (?:better|lower)|come down (?:on price|in price)|beat (?:this|the) price|match (?:this|the) price|price match|good price|special price|last price|final price|discount|reduce|reduction|reduce the price|can you lower|give me a better price|negotiate|negotiation|negotiable|room for negotiation|any discount|give discount|cheaper price|only have .{0,18}(?:per|for|budget)|target price is|steep|beyond (?:my |our )?budget|beyond what i (?:planned|wanted) to spend|beyond what i can spend|more than i (?:planned|wanted) to spend|can'?t go that high|that'?s too much for me|sharpen (?:your )?pencil|best offer|work with (?:my |our )?(?:budget|target)|within (?:my |our )?budget)\b|太贵|贵了|太贵了|有点贵|便宜|便宜点|再便宜|优惠|优惠点|折扣|打折|预算|预算只有|预算有限|超出预算|降价|降点|压价|最低价|价格高|价格能|价格有点高|价格太高|能少|少点|能再低|再低|caro(?![a-z])|caros(?![a-z])|muy caro|carisimo|precio alto|precio es alto|precio es muy alto|precio elevado|esta muy alto|descuento|rebaja|mejor precio|precio especial|presupuesto|barato|mas barato|bajar precio|bajar el precio|mejorar el precio|solo tengo|fuera de mi presupuesto|fuera de presupuesto|trop cher(?![a-z])|(?<![a-z])cher(?![a-z])|(?<![a-z])chere(?![a-z])|prix est eleve|prix trop eleve|prix est trop eleve|prix.*baisser|baisser.*prix|prix haut|prix est haut|remise|reduction|meilleur prix|budget|moins cher|prix special|baisser le prix|ameliorer le prix|au-dessus de mon budget|je n'ai que|غالي|غالية|السعر عالي|السعر مرتفع|سعر عالي|خصم|تخفيض|سعر افضل|ميزانية|فوق ميزانيتي|ارخص|дорого|дорогой|слишком дорого|цена высок|цена слишком высокая|цена.*дорог|скидк|дешевле|дешевый|лучшая цена|бюджет|снизить цену|уступить|лучше цену|торг|выше бюджета|mehnga|mehngi|zyada|rate zyada|price zyada|kam karo|kam kar do|kam price|discount do|discount milega|best rate|sasta karo|budget se bahar|budget se bahar hai|बहुत महंगा|महंगा|महंगी|कीमत.*ज्यादा|कीमत.*ज़्यादा|दाम.*ज्यादा|छूट|कम कीमत|कम करो|कम कीजिए|डिस्काउंट|बजट|बजट से ज्यादा|बजट से ज़्यादा/i,
  competitor: /\b(?:other supplier|another supplier|other factory|another factory|other seller|another seller|other sellers|other vendor|another vendor|other manufacturers?|other companies?|competitor|competition|compare|compared|comparing|comparison|comparing (?:two|three|several|multiple|different)? ?(?:suppliers?|factories|vendors)|multiple suppliers|several suppliers|supplier comparison|cheaper elsewhere|somewhere else|another company|local supplier|existing supplier|already have (?:a )?supplier|other quote|other quotes|lower quote from|cheaper quote|better quote|other manufacturer|beat this price|match this price)\b|别家|别人家|其他家|另外一家|另一家|货比三家|同行|其他供应商|别家更便宜|比价|对比|已有供应商|已经有供应商|已有工厂|已有厂家|已经有工厂|已经有厂家|现有供应商|别家报价|别人家|otro proveedor|otra fabrica|otra empresa|otro fabricante|ya tengo proveedor|otros? mas baratos?|mas barato que|comparar|comparando|comparacion|competencia|autre fournisseur|autre usine|autre fabricant|deja un fournisseur|moins cher qu|moins cher ailleurs|comparer|concurrent|مورد آخر|مصنع آخر|ارخص من|منافس|مقارنة|другой поставщик|другая фабрика|уже есть поставщик|дешевле чем|сравнить|сравниваю|конкурент|doosra supplier|doosri factory|pehle se supplier|sasta karke|compare kiya|compare kar raha|doosre ne|दूसरा सप्लायर|दूसरी फैक्ट्री|पहले से सप्लायर|तुलना|प्रतिस्पर्धा/i,
  quality_trust: /\b(?:quality|good quality|bad quality|high quality|low quality|trust|trusted|trustworthy|scam|fake|fraud|cheat|real factory|real supplier|real manufacturer|factory|manufacturer|manufacturers|inspection|inspect|qc|defect|defective|broken|stitch|stitching|material|genuine|verify|reliable|reliability|guarantee quality|how is (?:the )?quality|is it real|are you factory|are you a factory|are you trading company|middleman|take my money|disappear|never deliver|won'?t deliver|will not deliver|won'?t ship|steal|prove you are|how do i know you|how can i trust|protect my payment|what if (?:the goods are )?bad|third.?party inspection|production line|factory video|workshop video|quality control|show me (?:the )?factory|real photos of (?:the )?factory)\b|质量|品质|做工|验货|质检|工厂|真实|靠谱|骗子|骗钱|骗人|假货|山寨|跑路|中间商|信任|怎么相信|怎么信任|怎么证明|材质|料子|质量怎么样|是工厂吗|贸易商|真的吗|calidad|buena calidad|mala calidad|confianza|estafa|falso|fraude|fabrica|fabricante|intermediario|inspeccion|revisar|defecto|roto(?![a-z])|material|genuino|confiable|verificar|qualite|bonne qualite|mauvaise qualite|confiance|arnaque|faux|usine(?![a-z])|fabricant|intermediaire|inspection|defaut|casse(?![a-z])|matiere|verifier|fiable|جودة|ثقة|احتيال|مزيف|مصنع|مورد|فحص|عيب|مكسور|качество|довер|обман|подделк|фабрик|завод|посредник|инспекц|проверк|дефект|брак|материал|quality kaisi|quality kya|asli|bharosa|dhoka|factory real|middleman|भरोसा|गुणवत्ता|गुणवत्ता कैसी|फैक्ट्री|नकली|धोखा|बिचौलिया/i,
  certification: /\b(?:certificate|certificates|certified|certification|ce|ce cert|iso|iso9001|fda|rohs|reach|audit|factory audit|inspection report|test report|lab report|compliance|tender|bid|bidding|qualification|license|bsci|sedex|wrap|sgs|tuv|bureau veritas|intertek|ul)\b|认证|证书|资质|验厂|质检报告|检测报告|测试报告|招标|投标|合规|许可证|合格证|certificado|certificacion|certificados|auditoria|licencia|permiso|compliance|certificat|certification|audit|norme|licence|autorisation|شهادة|شهادات|تدقيق|تفتيش|رخصة|сертификат|сертификация|аудит|инспекция|лицензи|тендер|сертификат chahiye|certificate hai|audit karoge|प्रमाणन|प्रमाण पत्र|सर्टिफिकेट|ऑडिट|टेंडर/i,
  sample: /\b(?:sample|samples|sampling|sample fee|sample charge|free sample|sample price|sample cost|sample order|pre.?production sample|golden sample|trial sample|test sample|test piece|try one|sample before bulk|sample first|can i get (?:a )?sample|send (?:me )?(?:a )?sample|do you have sample|order (?:one|1|a few|a couple).{0,20}(?:to test|to try|to check)|one piece.{0,15}(?:test|try)|physical (?:unit|piece|sample)|see (?:a )?sample first|see one first|check (?:a )?sample|buy (?:just )?one to try|buy one to try)\b|打样|样品|寄样|索样|样衣|拿样|先拿个样|拿个样品|要样|样品费|样品费多少|样品收钱吗|要个样品试试|寄.*样|发.*样|muestra|muestras|muestra gratis|muestra fisica|muestra para probar|probar una muestra|precio de muestra|pedir muestra|enviar muestra|echantillon|echantillons|exemplaire|echantillon gratuit|echantillon pour tester|tester un echantillon|frais d'echantillon|demander echantillon|عينة|عينات|عينة مجانية|عينة للتجربة|تجربة عينة|سعر العينة|образец|образцы|образец на пробу|пробный образец|бесплатный образец|стоимость образца|sample chahiye|sample bhejo|sample mil sakta|sample ka price|sample try karna|test sample|नमूना|सैंपल|सैंपल चाहिए|सैंपल भेजो|ट्रायल सैंपल|सैंपल टेस्ट/i,
  sample_free: /\b(?:free sample|sample free|no charge sample|free of charge sample|can u send free sample|send free sample)\b|免费样品|免费打样|包邮样品|不要钱样品|muestra gratis|muestra sin costo|echantillon gratuit|echantillon offert|عينة مجانية|бесплатный образец|free sample chahiye|sample free me|मुफ्त सैंपल|फ्री सैंपल/i,
  moq: /\b(?:moq|minimum order|minimum quantity|minimum qty|min order|min\.? qty|minimum order quantity|what is your moq|minimum order value|minimum per style|minimum per design|minimum per color|minimum per colour|smallest order|smallest quantity|least quantity|lowest quantity|how many (?:pieces|pcs|units).{0,20}(?:minimum|at least)|start (?:with|from) \d+ (?:pieces|pcs|units|bags)|small (?:first )?orders?|can i (?:start|try) (?:with )?\d+|first order quantity|small (?:trial|test|first) orders?|trial orders?|test orders?|less than \d+|fewer than \d+|below \d+ (?:pieces|pcs|units|bags)|order less than)\b|起订量|起订|每款多少件|每单多少件|最低订量|最少订多少|多少件起订|最少做多少|可以从.*件开始|先做.*件|小批量|试单|少订|可以少订|能不能少做|可以少做|moq多少|moq 多少|pedido minimo|pedido pequeno|cantidad minima|minimo de pedido|pedido minimo por estilo|empezar con \d+|primer pedido pequeno|cantidad mas pequena|commande minimum|quantite minimum|minimum de commande|commencer avec \d+|plus petite quantite|petite quantite|petite premiere commande|الحد الأدنى|الكمية الدنيا|الحد الادنى للطلب|ابدأ ب|اصغر كمية|اقل كمية|минимальный заказ|минимальное количество|минимальная партия|начать с \d+|самый маленький заказ|заказать меньше|меньше минимального|min order kitna|minimum kitna|kitne piece se|moq kya|kam se kam kitne|chhota order|न्यूनतम ऑर्डर|कितने पीस से|कम से कम कितने|छोटा ऑर्डर|शुरू कर सकते|मिनिमम|एमओक्यू/i,
  catalog: /\b(?:catalog|catalogue|brochure|directory|portfolio|website|web site|photo|photos|picture|pictures|image|images|pic|pics|styles?|designs?|collection|collections|models?|lookbook|line sheet|catalog price|send catalog|send photos|send pictures|show me photos|show me styles|what styles|what designs|what models|show me what you have|show me your (?:products|bags|collection)|send me your (?:products|styles|designs)|do you have a website|your website|product list|catalog link|product catalog|product range|your range|full range|lineup|line-up|best ?sellers|bestselling|your collection)\b|目录|画册|产品图|图片|照片|款式|设计|网站|官网|图册|发图|看图|有什么款|款式图|有什么款式|发些款式|产品目录|产品册|看看产品|cat[aá]logo|fotos?|imagenes?|disenos?|fotos de productos|ver catalogo|catalogue|photos?|images?|modeles|site web|كتالوج|صور|صور المنتجات|المجموعة|каталог|коллекц|фото|сайт|изображени|tasveer|tasweer|pic bhejo|photo bhejo|catalog bhejo|dikhao|catalog dikhao|कैटलॉग|फोटो|तस्वीर|डिजाइन|दिखाओ/i,
  custom_oem: /\b(?:oem|odm|logo|custom|customized|customised|customize|customise|private label|packaging|package|packing|box|label|hang tag|embroidery|print|silk screen|own design|my design|my logo|brand my|brand label|drawing|sketch|artwork|design file|tech pack|print our|printed|our brand.{0,12}print|imprimer)\b|定制|贴牌|包装|包装盒|包装袋|logo|商标|印logo|丝印|刺绣|自己的品牌|设计稿|个人标签|oem|odm|personalizado|personalizar|logotipo|logo personalizado|embalaje|empaque|etiqueta|marca privada|personnalise|personnaliser|logo personnalise|emballage|etiquette|marque privee|تخصيص|شعار|تغليف|علامة خاصة|логотип|упаковк|на заказ|индивидуальн|свой бренд|logo lagana|custom karna|custom banana|packing karwana|logo print|कस्टम|लोगो|पैकेजिंग|ब्रांड लेबल/i,
  shipping: /\b(?:shipping|ship|freight|delivery|deliver|lead time|production time|how long|when.*(?:ship|deliver|finish)|fob|cif|ddp|dap|exw|incoterm|incoterms|port|air freight|sea freight|express|courier|tracking|shipping cost|shipping fee|shipping time|delivery time)\b|运费|物流|发货|发到|寄到|送到|交期|多久|到货|到岸价|贸易术语|fob|cif|ddp|dap|exw|快递|海运|空运|几天|多长时间|envio|flete|entrega|cuanto tarda|cuanto tiempo|tiempo de entrega|costo de envio|transport|livraison|livrer|livrez|fret|delai|expedition|combien de temps|frais de livraison|شحن|توصيل|كم يستغرق|مدة التوصيل|تكلفة الشحن|доставк|отправ|логистик|срок|фоб|сиф|ддп|сколько идет|freight kitna|shipping charge|shipping kitni|kitne din|delivery time|कितने दिन|शिपिंग|डिलीवरी|माल ढुलाई/i,
  payment: /\b(?:payment|pay|paying|deposit|advance|advance payment|balance|t.?t|bank transfer|wire transfer|lc|l.?c|letter of credit|western union|paypal|moneygram|installment|payment terms|how to pay|when to pay|trade assurance|secure payment|payment method|credit card|debit card|bank card|visa|mastercard|amex|invoice|proforma)\b|付款|付钱|定金|订金|尾款|账期|付款方式|怎么付|如何付款|银行转账|信用证|西联|贝宝|预付|先付|货到付款|信用卡|刷卡|pago|pagar|pago con|deposito|anticipo|saldo|transferencia|tarjeta|tarjeta de credito|factura|proforma|metodo de pago|como pago|cuando pago|cart?e de credit|بطاقة|ائتمان|paiement|acompte|solde|virement|lettre de credit|facture|comment payer|quand payer|modalites de paiement|دفع|عربون|مقدم|دفعة|تحويل بنكي|فاتورة|طريقة الدفع|كيف ادفع|оплат|предоплат|аванс|счет|банковский перевод|аккредитив|как платить|условия оплаты|payment kaise|advance kitna|deposit kitna|payment terms kya|pay kaise kare|भुगतान|एडवांस|जमा राशि|कैसे भुगतान|बैंक ट्रांसफर/i,
  order_confirm: /\b(?:order|orders|ordering|place (?:an |the )?order|place my order|confirm (?:my |the )?order|confirm order|ready to (?:order|buy|pay|confirm|proceed|move forward)|ready to move forward|move forward|want to order|i want to buy|i will take|i'?ll take it|let'?s go ahead|let'?s do it|go ahead|proceed|send (?:me )?(?:the )?(?:pi|invoice|proforma)|pi|proforma invoice|purchase order|checkout|how to order)\b|下单|确认订单|成交|安排订单|订单|开票|发票|采购单|我要买|怎么买|怎么下单|开始做|安排生产|pedido|ordenar|hacer pedido|confirmar pedido|confirmar orden|quiero ordenar|quiero comprar|factura proforma|emitir factura|commande|commander|passer commande|confirmer commande|je veux commander|facture proforma|طلب|تأكيد الطلب|أريد أن أطلب|إنشاء طلب|فاتورة مبدئية|заказ|заказать|подтверд|оформ|счет|проформа|хочу заказать|order karna|order confirm|confirm karo|pi bhejo|invoice bhejo|ऑर्डर|कन्फर्म|ऑर्डर करना|इनवॉइस|प्रोफार्मा/i,
  consider_later: /\b(?:think|thinking|think about it|consider|considering|let me think|let me consider|sleep on it|later|maybe later|maybe|maybe after|after the holidays|after new year|next week|next month|next season|another time|some other time|not now|not right now|not at the moment|not yet|no rush|not in a hurry|let me check|i will check|will check|check with my|check and (?:tell|reply|confirm)|will let you know|let you know|get back to you|i'll get back|we'll get back|come back|get back|i will reply|reply tomorrow|reply later|wait|please wait|i am busy|need time|give me time|decide later|not decided|still deciding|need to discuss|discuss with|talk to my|comparing options|still comparing)\b|考虑|考虑一下|再想|再想想|再考虑|我再想想|晚点|回头|回头联系|明天|下周|下个月|再看看|暂时不|让我想想|我看看|看完(?:再|后)|再回复|回复你|等我想想|有空再|不急|不着急|过段时间|商量一下|有空再聊|pensar|lo pienso|lo voy a pensar|lo voy a considerar|considerar|mas tarde|manana|la proxima semana|lo veo|luego te aviso|te aviso|me lo pienso|lo consulto|hablar con mi|despues de las fiestas|no por ahora|sin prisa|plus tard|reflechir|je vais reflechir|je vais voir|demain|la semaine prochaine|je te dis|je reviens vers vous|en parler|pas maintenant|apres les vacances|pas presse|attendez|je suis occupe|سأفكر|أفكر|غدا|لاحقا|سأخبرك|ليس الآن|بعد العطلة|سأرد|انتظر|مشغول|подума|подумаю|я подумаю|позже|завтра|на следующей неделе|отвечу|сообщу|свяжусь|не сейчас|после праздников|подождите|занят|sochta|soch ke|soch ke batata|kal|baad me|baat karte|baad me batata|reply karunga|wait karo|busy hu|abhi nahi|jaldi nahi|consult karna|सोच|सोचता हूं|सोचकर बताऊंगा|बाद में|कल|जवाब दूंगा|अभी नहीं|जल्दी नहीं|रुको|व्यस्त/i,
  appointment: /\b(?:tomorrow|next week|next month|after i check|after checking|after i see|after review|after reviewing|when i (?:check|see|review)|once i (?:check|see|review)|i will (?:check|visit|reply|let you know)|will (?:reply|let you know|contact you)|let you know (?:tomorrow|later|after|next)|get back to you (?:tomorrow|later|after)|reply (?:tomorrow|later|next week)|come back (?:tomorrow|later|next week)|kal|baad me|phir batata|phir baat)\b|明天|晚点|下周|下个月|看完(?:再|后)|回头|回复你|再联系你|明天回复|稍后回复|等我(?:看看|确认)|看完了|再聊|manana|mas tarde|la proxima semana|despues reviso|te aviso|te respondo|mañana por la manana|demain|plus tard|la semaine prochaine|je regarde et je vous dis|je vous reponds|je reviens|غدا|لاحقا|سأرد|سأرجع|после проверю|завтра|позже|отвечу|напишу|soch ke batata|kal batata|kal reply|baad me batata|baad me reply|कल|बाद में|देखकर बताऊंगा|जवाब दूंगा/i,
  followup_context: /\b(?:follow.?up|follow up|no reply|no response|not reply|not replying|didn'?t reply|did not reply|hasn'?t responded|has not responded|didn'?t respond|not responding|stopped responding|went silent|went cold(?!\s*calling)|gone cold|left me on read|on read|seen message no reply|no answer|silent|still waiting|waiting for (?:your )?reply|after (?:a few|some|\d+) days|how many times.*(?:follow|message|remind)|remind|reminder|should i (?:message|contact|follow)|message (?:them|him|her|the customer) again|send another message|follow up again|chase|chasing)\b|跟进|回访|没回|没回复|不回|不回复|已读|沉默|催单|等回复|跟一下|要不要再发|再跟进|再问问|客户不回|客户没回|几天没回|要不要再联系|再发消息|seguimiento|sin respuesta|no responde|no contesta|esperando respuesta|recordatorio|relance|sans reponse|pas de reponse|ne repond pas|relancer|rappel|متابعة|لا يرد|لا يوجد رد|تذكير|напомин|нет ответа|не отвечает|ждем ответ|фоллоу|follow up|no reply|reply nahi|jawab nahi|followup|yaad dilana|जवाब नहीं|फॉलो अप|याद दिलाना/i,
  refusal: /\b(?:no need|not interested|not interested now|don'?t need|do not need|stop|stop messaging|stop message|stop sending|don'?t message|don'?t send|don'?t text|don'?t email|do not contact me|don'?t contact me|unsubscribe|remove me|remove my number|remove from list|take me off|opt out|leave me|leave me alone|no thanks|no thank you|go away|not now|i'?ll pass|pass on this|not for us|no interest|we are good|we'?re good|we are okay|we'?re all set|all set|not looking to buy|not buying|no purchase|no,? thank you|no,? thanks|kindly stop|please stop)\b|不需要|不需要了|不用了|没兴趣|不感兴趣|别发|别发了|不要再发|不要发|不要联系|停止|退订|拉黑|删除我|别烦|不想要|暂时不需要|别再发|不用联系|no necesito|no gracias|no me interesa|no estoy interesado|ya tengo proveedor|detener|deje de|no me envie|no me escriba|no escribas mas|dar de baja|eliminar|pas interesse|pas besoin|pas interesse maintenant|non merci|deja un fournisseur|arretez|ne pas envoyer|ne m'envoyez plus|plus de messages|desabonner|supprimer mon numero|لا أحتاج|غير مهتم|توقف|توقف عن|لا ترسل|لا تتواصل|إلغاء الاشتراك|الغاء|не нужно|не интересно|не интересуюсь|уже есть поставщик|отпис|прекрат|не пишите|больше не пишите|не отправляйте|удалите|nahi chahiye|interest nahi|pehle se supplier|stop karo|message mat karo|mat bhejo|band karo|pareshan mat karo|nahi chahiye|जरूरत नहीं|रुचि नहीं|पहले से सप्लायर|रुको|मैसेज न करें|मैसेज मत करो|मत भेजो|भेजना बंद|बंद करो|परेशान मत करो/i,
  complaint: /\b(?:complaint|complain|damaged|broken|defective|bad quality|poor quality|wrong (?:item|style|color|colour|size)|missing|refund|return|money back|disappointed|terrible|worst|scam|cheated|after.?sale|after.?sales|warranty|repair|replace|exchange|not as described|not what i ordered)\b|投诉|退款|退货|退钱|质量差|质量差|质量不行|坏了|破损|少发|错发|发错|差评|售后|返修|赔偿|不满意|货不对板|queja|reembolso|devolucion|dinero de vuelta|danado|roto|mala calidad|defectuoso|falta pieza|equivocado|devolver|garantia|plainte|remboursement|retour|endommage|casse|mauvaise qualite|defectueux|piece manquante|mauvaise reference|reclamation|garantie|شكوى|استرداد|إرجاع|تالف|مكسور|جودة سيئة|نقص|خطأ في المنتج|жалоб|возврат|брак|поврежд|плохое качество|недостача|не тот товар|гаранти|shikayat|refund|return|kharab|toota|galat saman|paise wapas|शिकायत|रिफंड|वापसी|खराब|टूटा|गलत सामान/i,
  wholesale_brand: /\b(?:wholesale|wholesaler|wholesale price|distributor|distribution|dealer|reseller|importer|import|imports|brand|my brand|own brand|private label|amazon|amazon seller|shopify|tiktok|tiktok shop|instagram|facebook|influencer|ecommerce|e-commerce|ebay|etsy|walmart|mercado libre|mercadolibre|online store|online shop|dropship|dropshipping|bulk|bulk order|small order|trial order|test order|first order|startup|small business|start(?:ing)? a (?:small )?business|new business|new store|new shop|retailer|retail store|boutique|supermarket|chain store|chain of stores|retail chain|store chain|own a store|own a shop|run a store|resell|reseller|reselling|affiliate|distributor)\b|批发|经销商|分销|代理|进口商|品牌|自有品牌|电商|独立站|网店|实体店|试单|小单|首单|第一次进|亚马逊|我开网店|我是做批发|tengo una tienda|mi tienda|mayorista|por mayor|distribuidor|importador|marca|mi marca|tienda online|tienda fisica|dropshipping|pedido pequeno|primer pedido|grossiste|distributeur|importateur|marque|ma marque|boutique en ligne|dropshipping|petite commande|premiere commande|جملة|بالجملة|موزع|مستورد|علامة تجارية|متجر|طلب صغير|اول طلب|оптов|оптом|дистрибьютор|импортер|бренд|свой бренд|интернет магазин|магазин|владелец|дропшиппинг|пробный заказ|первый заказ|wholesale|distributor|brand|first order|small order|trial order|dropship|reseller|होलसेल|डिस्ट्रीब्यूटर|ब्रांड|छोटा ऑर्डर|पहला ऑर्डर|ऑनलाइन स्टोर|दुकान/i,
  target_outreach: /\b(?:cold (?:outreach|email|message|call|calling|lead|list|prospects?)|first (?:message|contact|outreach)|sales leads|new leads|lead list|lead generation|lead gen|prospect|prospects|prospecting|customer list|contact list|mailing list|buyer list|buyer database|buyer contacts|customer database|leads list|reach out|outreach|email list|whatsapp number|contact number|phone number|new market|find buyers)\b|开发|开发信|触达|名单|客户名单|联系方式|电话|邮箱|找客户|买家名单|prospeccion|lista de clientes|lista de contactos|contacto|primer mensaje|prospection|liste de clients|liste de contacts|contacter|premier message|قائمة|تواصل|قائمة عملاء|أول رسالة|база клиентов|рассылка|лид|первое сообщение|холодн|buyers list|नंबर|लिस्ट|संपर्क|पहला संदेश|ग्राहक सूची/i,
  health_risk: /\b(?:health|medical|doctor|doctors|clinic|hospital|symptom|symptoms|allergy|allergic|allergies|rash|redness|red skin|skin is red|skin turned red|itch|itchy|itching|swelling|swollen|bleed|bleeding|(?:feel|feeling|have|having|severe|bad|sharp|strong) pain|pain (?:in|on|after|when|from|and)|painful (?:rash|swelling|area|skin|spot|redness)|(?:it|my \w+) hurts?|breastfeed|breastfeeding|nursing|heart condition|asthma|epilepsy|cancer|kidney|liver disease|disease|illness|diabetes|blood pressure|pregnan|pregnancy|pregnant|medicine|medication|drug|treatment|cure|heal|therapy|side effect|side effects|skin problem|skin issue|sick|ill|infection|wound|sore|dizzy|dizziness|nausea|vomit|breathing|difficulty breathing|anaphylaxis|(?:allergic|skin|bad|adverse) reaction|broke out|break out|burning skin|skin burning|burning sensation)\b|健康|医疗|医生|医院|诊所|症状|过敏|红肿|红疹|疹子|起疹子|发红|瘙痒|很痒|痒|发痒|水疱|水泡|破皮|疼痛|不舒服|疾病|糖尿病|血压|怀孕|孕妇|药物|药膏|药|治疗|治愈|根治|副作用|生病|发炎|感染|伤口|溃疡|salud|medico|doctor|hospital|clinica|sintoma|sintomas|alergia|alergico|erupcion|sarpullido|rojez|enrojecimiento|hinchazon|hinchado|picazon|comezon|sangrado|dolor|enfermedad|diabetes|presion|embarazo|medicina|medicamento|tratamiento|cura(?![a-z])|sanar|efecto secundario|infeccion|herida|sante|medecin|hopital|clinique|symptome|symptomes|allergie|allergique|eruption|boutons rouges|boutons|rougeur|gonflement|saignement|douleur|maladie|diabete|tension arterielle|tension haute|tension basse|hypertension|grossesse|medicament|traitement|guerir|effet secondaire|demangeaison|infection|blessure|صحة|طبيب|مستشفى|عيادة|اعراض|عرض|حساسية|طفح|احمرار|تورم|نزيف|الم|مرض|سكري|ضغط|حمل|دواء|علاج|شفاء|اثار جانبية|حكة|عدوى|جرح|здоров|врач|больниц|клиник|симптом|аллерг|сыпь|покраснен|отек|кровотеч|боль(?!ш)|болезн|диабет|давлен|беремен|лекарств|лечен|вылеч|побочн|зуд|инфекция|рана|sehat|doctor|dawai|bimari|ilaj|allergy|khujli|jalan|dard|sujan|lakwa|infection|zakhm|स्वास्थ्य|डॉक्टर|अस्पताल|लक्षण|एलर्जी|दाने|लाली|सूजन|खून|दर्द|बीमारी|इलाज|दवा|गर्भावस्था|खुजली|जलन|संक्रमण|घाव/i,
  finance_legal_tax: /\b(?:finance|financial|loan|loans|invest|investment|investor|investing|profit|profits|margin|roi|return on investment|guaranteed return|tax|taxes|tax invoice|vat|gst|legal|lawyer|attorney|solicitor|court|lawsuit|contract review|liability)\b|金融|贷款|投资|收益|利润|税务|税|增值税|关税|法律|律师|合同审查|合同审核|诉讼|finanzas|prestamo|inversion|inversor|ganancia|ganancias|margen|impuesto|impuestos|factura fiscal|iva|legal|abogado|contrato|demanda|finance|pret(?![a-z])|investissement|benefice|marge|impot|taxe|tva|juridique|avocat|contrat|مالية|قرض|تمويل|استثمار|ربح|ارباح|هامش|ضريبة|فاتورة ضريبية|قانوني|محامي|عقد|финанс|кредит(?!н)|займ|инвест|прибыл|маржа|налог|счет фактура|ндс|юрист|юридическ|договор|kanoon|karz|munafa|कर्ज|निवेश|मुनाफा|कर|जीएसटी|कानूनी|वकील|अनुबंध/i,
  guarantee_absolute: /\b(?:guarantee|guaranteed|guarantees|absolutely safe|no risk|zero risk|risk.?free|lowest price|best price in|best in market|number one|never fail|no side effects?|sure profit|ensure profit|assure profit|promise me|you must promise|make sure it works|(?:100\s*%|100\s*percent|hundred\s*percent)\s*(?:guarantee[ds]?|safe|secure|sure|effective|money.?back))\b|保证|绝对|百分百|零风险|无风险|最低价|全网最低|绝对安全|一定有效|一定可以|包治|保证收益|保证效果|保证质量|承诺|garantizar|garantia|garantizado|sin riesgo|cero riesgo|precio minimo|mejor del mercado|garantir|garantie|garanti|sans risque|zero risque|prix le plus bas|meilleur du marche|مضمون|ضمان|بدون مخاطر|без риск|гарант|самый низкий|лучшая цена|безопасн|paka|pakka|guarantee do|गारंटी|पक्का|सबसे कम|बिना जोखिम/i,
  decision_roles: /\b(?:boss|my boss|owner|company owner|store owner|manager|general manager|category manager|director|my director|ceo|founder|co-founder|cofounder|partner|procurement|procurement manager|purchasing|purchasing team|purchase manager|purchaser|buyer|my team|our team|team|colleague|colleagues|decision|decide|decision maker|decision.?making|approval|approve|approver|committee|department head|my manager|our manager|board|sign off|signoff|run (?:this|it) by|buying team|vp|vice president|my wife|my husband)\b|老板|负责人|经理|采购|采购经理|采购团队|决策|决策人|审批|团队|合伙人|同事|股东|主管|领导|董事会|jefe|dueno|gerente|comprador|encargado|equipo|socio|decision|aprobar|aprobacion|patron|directeur|gerant|responsable|acheteur|equipe|associe|decision|valider|validation|مدير|مسؤول|مالك|فريق|شريك|قرار|موافقة|اعتماد|начальник|директор|руководител|закупк|команд|партнер|решени|согласован|утвержд|boss|manager|owner|team|decision|approval|malik|adhikari|team|decision|मालिक|मैनेजर|टीम|फैसला|मंजूरी|खरीदार/i,
  budget_question: /\b(?:budget|my budget|target price|target budget|price range|what price|how much can|cheap range|low price range|too low budget|budget is)\b|预算|目标价|价格范围|预算有限|预算多少|预算不高|presupuesto|mi presupuesto|rango de precio|precio objetivo|budget|fourchette de prix|budget limite|budget|ميزانية|سعر مستهدف|نطاق السعر|бюджет|целевая цена|диапазон цен|budget kitna|budget kya|budget hai|बजट|लक्ष्य मूल्य|बजट कितना/i,
  price_numbers: /[$€¥£]\s*\d|\b\d+(?:[.,]\d+)?\s*(?:usd|dollars?|eur|euros?|cny|rmb|yuan|pcs|pc|pieces?|units?|days?|weeks?|months?|kg|tons?)\b|\d+(?:[.,]\d+)?\s*(?:元|块|件|个|天|周|个月|公斤|吨)/i,
  complaint_or_after_sales: /(?:after.?sales|after sale|warranty|reorder|repeat order|re-order|order again|referral|refer a friend|next order)/i,
};

const CONCEPT_KEYS = Object.keys(CONCEPT_RULES);
// 客户只是说“不需要样品/目录/折扣”时不能误判为拒绝合作；仅剥离这类“拒绝小对象”的短语再识别 refusal
const REFUSAL_MINOR_OBJECT_RE = /\b(?:i\s+)?(?:don'?t|do not|no)\s+(?:need\s+(?:to\s+)?(?:send\s+|share\s+|show\s+|order\s+|buy\s+|get\s+|see\s+|receive\s+|have\s+)?|(?:send|share|show|order|buy)\s+)(?:me\s+|us\s+)?(?:a\s+|any\s+|the\s+|your\s+)?(?:samples?|catalog(?:ue)?|brochures?|photos?|pics?|pictures?|images?|discounts?|logo|oem|moq|quotation|quote|price\s*list|details?|info(?:rmation)?|website|links?|videos?)\b|(?:不要|别|不用)\s*(?:再)?\s*(?:发|发送|寄|给|推)\s*(?:样品|目录|画册|图片|照片|报价单|资料|链接|宣传册|视频)|不需要\s*(?:样品|目录|画册|图片|照片|款式图|报价单|报价|折扣|定制|logo|LOGO|MOQ|宣传册|网站|链接|视频)|no\s+necesito\s+(?:muestra|catalogo|fotos?|descuento|logo)|no\s+me\s+envie\s+(?:muestra|catalogo|fotos?)|pas\s+besoin\s+(?:d'echantillon|de\s+catalogue|de\s+photos?|de\s+remise)|ne\s+pas\s+envoyer\s+(?:d'echantillon|de\s+catalogue)|не\s+нуж(?:ен|на|но)\s+(?:образец|каталог|фото|скидк)|не\s+отправляйте\s+(?:образец|каталог|фото)|لا\s+أحتاج\s+(?:عينة|صور|كتالوج|خصم)|لا\s+ترسل\s+(?:عينة|صور|كتالوج)/gi;

// 56 条技能包规则卡（与 skill_methodology_v9 五个数组一一对应）。
// priority: 3=高优先红线/关键策略，2=重要，1=补充；stages 缺省表示全阶段；exclude 表示命中这些概念时绝不注入。
export const SKILL_GROUP_META = {
  discovery: [
    { id: 'DISC-01', priority: 3, concepts: ['first_contact', 'need_discovery', 'vague_interest'], stages: ['new'] },
    { id: 'DISC-02', priority: 2, concepts: ['need_discovery', 'budget_question'] },
    { id: 'DISC-03', priority: 2, concepts: ['need_discovery', 'repeat_question'] },
    { id: 'DISC-04', priority: 2, concepts: ['need_discovery', 'catalog', 'vague_interest', 'price'] },
    { id: 'DISC-05', priority: 2, concepts: ['need_discovery', 'decision_roles', 'payment'] },
    { id: 'DISC-06', priority: 2, concepts: ['budget_question', 'need_discovery', 'price_objection'] },
    { id: 'DISC-07', priority: 2, concepts: ['decision_roles', 'wholesale_brand'] },
    { id: 'DISC-08', priority: 2, concepts: ['need_discovery', 'catalog', 'custom_oem'] },
    { id: 'DISC-09', priority: 2, concepts: ['first_contact', 'need_discovery', 'followup_context', 'appointment', 'consider_later', 'catalog'] },
    { id: 'DISC-10', priority: 2, concepts: ['need_discovery', 'payment', 'order_confirm', 'vague_interest'] },
    { id: 'DISC-11', priority: 2, concepts: ['supplier_switch', 'competitor'] },
    { id: 'DISC-12', priority: 2, concepts: ['repeat_question', 'custom_oem', 'need_discovery', 'price_numbers'] },
  ],
  deal_strategy: [
    { id: 'DEAL-01', priority: 2, concepts: ['decision_roles', 'certification', 'quality_trust', 'price', 'competitor', 'price_objection'] },
    { id: 'DEAL-02', priority: 2, concepts: ['need_discovery', 'decision_roles', 'certification', 'quality_trust'] },
    { id: 'DEAL-03', priority: 3, concepts: ['price_numbers', 'price', 'custom_oem', 'shipping', 'payment'] },
    { id: 'DEAL-04', priority: 2, concepts: ['decision_roles'] },
    { id: 'DEAL-05', priority: 1, concepts: ['decision_roles'] },
    { id: 'DEAL-06', priority: 2, concepts: ['competitor', 'price_objection', 'quality_trust', 'price'] },
    { id: 'DEAL-07', priority: 2, concepts: ['competitor', 'price_objection', 'price'] },
    { id: 'DEAL-08', priority: 2, concepts: ['payment', 'order_confirm', 'shipping', 'custom_oem'] },
    { id: 'DEAL-09', priority: 2, concepts: ['need_discovery', 'price', 'certification', 'competitor', 'guarantee_absolute', 'vague_interest'] },
    { id: 'DEAL-10', priority: 1, concepts: ['consider_later', 'followup_context', 'competitor', 'appointment', 'refusal'] },
    { id: 'DEAL-11', priority: 3, concepts: ['certification', 'finance_legal_tax', 'guarantee_absolute'] },
  ],
  buyer_psychology: [
    { id: 'PSY-01', priority: 1, concepts: ['need_discovery', 'catalog', 'quality_trust', 'custom_oem'] },
    { id: 'PSY-02', priority: 2, concepts: ['quality_trust', 'certification', 'sample', 'complaint'] },
    { id: 'PSY-03', priority: 3, concepts: ['price_objection', 'guarantee_absolute', 'consider_later', 'price', 'competitor'] },
    { id: 'PSY-04', priority: 2, concepts: ['price_objection', 'competitor', 'price'] },
    { id: 'PSY-05', priority: 2, concepts: ['quality_trust', 'certification', 'competitor'] },
    { id: 'PSY-06', priority: 1, concepts: ['consider_later', 'price_objection', 'appointment'] },
    { id: 'PSY-07', priority: 1, concepts: ['catalog', 'need_discovery', 'decision_roles', 'price_objection'] },
    { id: 'PSY-08', priority: 2, concepts: ['payment', 'order_confirm', 'custom_oem', 'need_discovery'] },
    { id: 'PSY-09', priority: 2, concepts: ['sample', 'sample_free'] },
    { id: 'PSY-10', priority: 1, concepts: ['price', 'price_objection', 'shipping', 'payment'] },
    { id: 'PSY-11', priority: 1, concepts: ['catalog', 'need_discovery', 'consider_later', 'vague_interest', 'followup_context'] },
    { id: 'PSY-12', priority: 1, concepts: ['consider_later', 'custom_oem', 'catalog'] },
    { id: 'PSY-13', priority: 1, concepts: ['complaint', 'refusal', 'complaint_or_after_sales', 'followup_context', 'price_objection'] },
  ],
  target_accounts: [
    { id: 'TARG-01', priority: 2, concepts: ['target_outreach', 'wholesale_brand', 'refusal'] },
    { id: 'TARG-02', priority: 1, concepts: ['target_outreach', 'wholesale_brand'] },
    { id: 'TARG-03', priority: 2, concepts: ['target_outreach', 'first_contact'] },
    { id: 'TARG-04', priority: 2, concepts: ['target_outreach', 'first_contact', 'catalog', 'vague_interest'] },
    { id: 'TARG-05', priority: 3, concepts: ['target_outreach', 'refusal', 'followup_context', 'appointment'] },
    { id: 'TARG-06', priority: 2, concepts: ['target_outreach', 'finance_legal_tax', 'guarantee_absolute'] },
    { id: 'TARG-07', priority: 2, concepts: ['followup_context', 'target_outreach', 'consider_later', 'appointment'] },
    { id: 'TARG-08', priority: 1, concepts: ['target_outreach', 'wholesale_brand'] },
  ],
  compliant_scripts: [
    { id: 'COMP-01', priority: 2, concepts: ['vague_interest', 'need_discovery', 'guarantee_absolute', 'complaint', 'sample_free'] },
    { id: 'COMP-02', priority: 2, concepts: ['quality_trust', 'certification', 'price_numbers', 'complaint', 'guarantee_absolute'] },
    { id: 'COMP-03', priority: 3, concepts: ['certification', 'price', 'shipping', 'custom_oem', 'quality_trust', 'payment'] },
    { id: 'COMP-04', priority: 2, concepts: ['price_objection', 'competitor', 'price', 'shipping', 'payment'] },
    { id: 'COMP-05', priority: 2, concepts: ['price_numbers', 'price', 'shipping', 'budget_question'] },
    { id: 'COMP-06', priority: 3, concepts: ['guarantee_absolute', 'price_objection', 'health_risk', 'finance_legal_tax'] },
    { id: 'COMP-07', priority: 3, concepts: ['health_risk', 'finance_legal_tax'] },
    { id: 'COMP-08', priority: 3, concepts: ['health_risk'] },
    { id: 'COMP-09', priority: 1, concepts: ['complaint', 'complaint_or_after_sales', 'price_objection', 'refusal', 'consider_later'] },
    { id: 'COMP-10', priority: 2, concepts: ['price_objection', 'competitor', 'price'] },
    { id: 'COMP-11', priority: 2, concepts: ['refusal', 'followup_context', 'consider_later', 'appointment'] },
    { id: 'COMP-12', priority: 2, concepts: ['guarantee_absolute', 'price_numbers', 'complaint', 'certification', 'health_risk', 'finance_legal_tax'] },
  ],
};

const GROUP_TRIGGERS = {
  discovery: new Set(['first_contact', 'need_discovery', 'vague_interest', 'supplier_switch', 'repeat_question', 'catalog', 'custom_oem', 'budget_question', 'decision_roles']),
  deal_strategy: new Set(['price', 'price_objection', 'competitor', 'quality_trust', 'certification', 'shipping', 'payment', 'order_confirm', 'consider_later', 'followup_context', 'decision_roles', 'supplier_switch', 'guarantee_absolute', 'budget_question']),
  buyer_psychology: new Set(['price_objection', 'competitor', 'quality_trust', 'certification', 'sample', 'sample_free', 'consider_later', 'complaint', 'complaint_or_after_sales', 'custom_oem', 'price', 'refusal']),
  target_accounts: new Set(['target_outreach', 'wholesale_brand', 'followup_context', 'refusal', 'appointment', 'consider_later']),
  compliant_scripts: new Set(['price', 'price_objection', 'price_numbers', 'competitor', 'budget_question', 'guarantee_absolute', 'health_risk', 'finance_legal_tax', 'certification', 'quality_trust', 'complaint', 'complaint_or_after_sales', 'refusal', 'followup_context', 'sample_free', 'payment', 'shipping']),
};
const GROUP_MAX = { discovery: 2, deal_strategy: 2, buyer_psychology: 2, target_accounts: 2, compliant_scripts: 2 };

function hashStr(s) {
  let h = 2166136261;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function normalizeText(text = '') {
  let s = String(text || '').toLowerCase();
  try { s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch {}
  return s.replace(/\s+/g, ' ').trim();
}

/** 多语言概念识别：同时看原文与去重音文本；返回概念集合和关键风险标记 */
export function detectConcepts(text = '', slots = {}, stage = '') {
  const raw = String(text || '').toLowerCase();
  const norm = normalizeText(text);
  // 统一剥离“不需要/不要发某小对象”的短语：既不误判拒绝，也不把被拒绝的样品/目录当成当前意图
  const rawClean = raw.replace(REFUSAL_MINOR_OBJECT_RE, ' ').replace(/\s+/g, ' ').trim();
  const normClean = norm.replace(REFUSAL_MINOR_OBJECT_RE, ' ').replace(/\s+/g, ' ').trim();
  const probe = `${rawClean} ${normClean}`;
  const concepts = new Set();
  for (const key of CONCEPT_KEYS) {
    const re = CONCEPT_RULES[key];
    const hit = re && re.test(key === 'refusal' ? normClean : probe);
    if (hit) concepts.add(key);
  }
  if (stage === 'new') concepts.add('first_contact');
  if (stage === 'followup') concepts.add('followup_context');
  // 槽位只做温和补充：有产品/数量不代表客户当前在问价或提问，避免把规则误判成价格场景
  if (Number(slots?.qty_num) > 0) concepts.add('need_discovery');
  if (String(slots?.role || '').match(/brand|amazon|shopify|ecommerce|wholesale|distributor/i)) concepts.add('wholesale_brand');
  const flags = {
    healthRisk: concepts.has('health_risk'),
    financeLegalRisk: concepts.has('finance_legal_tax'),
    guarantee: concepts.has('guarantee_absolute'),
    sample: concepts.has('sample'),
    sampleFree: concepts.has('sample_free'),
    asksMoq: concepts.has('moq'),
    refusal: concepts.has('refusal'),
    appointment: concepts.has('appointment'),
    followup: concepts.has('followup_context'),
    priceObjection: concepts.has('price_objection'),
    competitor: concepts.has('competitor'),
  };
  return { concepts, flags, probe };
}

function bigrams(s) {
  const t = String(s || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const out = [];
  if (!t) return out;
  const parts = t.split(/\s+/).filter(Boolean);
  for (const p of parts) {
    if (/^[a-z0-9]+$/i.test(p)) { if (p.length >= 4) out.push(p); continue; }
    for (let i = 0; i < p.length - 1; i++) out.push(p.slice(i, i + 2));
  }
  return out;
}

function textOverlapScore(probe, ruleText) {
  const q = new Set(bigrams(probe));
  const r = new Set(bigrams(ruleText));
  if (!q.size || !r.size) return 0;
  let hit = 0;
  for (const g of q) if (r.has(g)) hit++;
  return Math.min(4, (hit / Math.max(6, q.size)) * 8);
}

/** 把当前通用库的 56 条规则与元数据配成规则卡；如果网页端新增/改写规则，缺省元数据用文本自动兜底 */
export function buildSkillCards(pb) {
  const sm = pb?.skill_methodology_v9 || {};
  const cards = [];
  for (const group of GROUP_KEYS) {
    const arr = Array.isArray(sm[group]) ? sm[group] : [];
    const metaArr = SKILL_GROUP_META[group] || [];
    for (let i = 0; i < arr.length; i++) {
      const text = String(arr[i] || '').trim();
      if (!text) continue;
      const meta = metaArr[i] || null;
      const id = meta?.id || `${group.toUpperCase().slice(0, 4)}-${String(i + 1).padStart(2, '0')}`;
      // 网页新增/修改的规则没有手工元数据：从规则正文自动推断概念，确保仍可被检索
      const inferred = meta ? null : [...detectConcepts(text).concepts];
      cards.push({
        id,
        group,
        index: i,
        text,
        priority: meta?.priority ?? 1,
        concepts: meta?.concepts || (inferred || []),
        stages: meta?.stages || null,
        exclude: meta?.exclude || [],
        auto: !meta,
      });
    }
  }
  return cards;
}

export function scoreRuleCards(pb, text = '', slots = {}, stage = '', opts = {}) {
  const ctx = detectConcepts(text, slots, stage);
  const cards = buildSkillCards(pb);
  const selected = [];
  const debug = { concepts: [...ctx.concepts], flags: ctx.flags, groups: {}, cards: [] };

  // 高风险硬路由：健康/医疗/过敏等症状只允许合规边界规则，绝不混入销售促单心理规则
  if (ctx.flags.healthRisk) {
    const ids = ['COMP-07', 'COMP-08'];
    for (const id of ids) {
      const card = cards.find((c) => c.id === id);
      if (card) { selected.push(card); debug.cards.push({ id: card.id, group: card.group, score: 100 }); }
    }
    debug.groups = { health_gate: true };
    const lines = selected.map((c) => `${RULE_GROUP_LABELS[c.group] || '- 技能包：'}${c.text}`);
    return { selected, lines, ctx, debug };
  }
  // 金融/法律/税务/担保高风险：只注入合规高风险边界规则（必要时加禁止绝对化规则），不混入任何销售方法论
  if (ctx.flags.financeLegalRisk) {
    for (const id of ['COMP-07', 'COMP-06']) {
      if (id === 'COMP-06' && !ctx.flags.guarantee) continue;
      const card = cards.find((c) => c.id === id);
      if (card) { selected.push(card); debug.cards.push({ id: card.id, group: card.group, score: id === 'COMP-07' ? 100 : 96 }); }
    }
    debug.groups = { finance_legal_gate: true };
    const lines = selected.map((c) => `${RULE_GROUP_LABELS[c.group] || '- 技能包：'}${c.text}`);
    return { selected, lines, ctx, debug };
  }

  // 沉默跟进阶段：只注入跟进纪律/触达上限/止损/合规规则，不被旧消息里的价格词带偏去讲报价心理
  if (stage === 'followup') {
    const ids = ctx.flags.refusal ? ['TARG-05', 'COMP-11'] : ['TARG-05', 'TARG-07', 'DEAL-10', 'COMP-11'];
    for (const id of ids) {
      const card = cards.find((c) => c.id === id);
      if (card) { selected.push(card); debug.cards.push({ id: card.id, group: card.group, score: 95 }); }
    }
    debug.groups = { followup_gate: true };
    const lines = selected.map((c) => `${RULE_GROUP_LABELS[c.group] || '- 技能包：'}${c.text}`);
    return { selected, lines, ctx, debug };
  }

  // 纯拒绝/退订场景：直接锁定停止触达 + 拒绝合规两条，不再轮换其他合规/触达规则，避免出现“继续跟进/推方案”倾向
  const pureRefusal = ctx.flags.refusal && !ctx.concepts.has('price') && !ctx.concepts.has('order_confirm') && !ctx.concepts.has('wholesale_brand');
  if (pureRefusal) {
    for (const id of ['TARG-05', 'COMP-11']) {
      const card = cards.find((c) => c.id === id);
      if (card) { selected.push(card); debug.cards.push({ id: card.id, group: card.group, score: 98 }); }
    }
    debug.groups = { refusal_gate: true };
    const lines = selected.map((c) => `${RULE_GROUP_LABELS[c.group] || '- 技能包：'}${c.text}`);
    return { selected, lines, ctx, debug };
  }

  // 网页端新增的自定义规则（无手工元数据）：只要与当前消息正文有足够重合，即使用户没命中现有概念也允许注入（最多 1 条）
  const autoPicks = cards
    .filter((c) => c.auto && !selected.some((s) => s.id === c.id))
    .map((c) => ({ card: c, overlap: textOverlapScore(ctx.probe, c.text) }))
    .filter((x) => x.overlap >= 2.2)
    .sort((a, b) => b.overlap - a.overlap)
    .slice(0, 1);
  for (const x of autoPicks) {
    selected.push(x.card);
    debug.cards.push({ id: x.card.id, group: x.card.group, score: Math.round(x.overlap * 100) / 100, auto: true });
  }

  for (const group of GROUP_KEYS) {
    const groupHasTrigger = [...ctx.concepts].some((c) => GROUP_TRIGGERS[group]?.has(c));
    if (!groupHasTrigger) continue;
    // 健康已硬路由：不再加入其它销售组；金融/法律/税务只保留合规高风险+必要业务组（不跑买家心理/目标客户）
    if (ctx.flags.healthRisk && group !== 'compliant_scripts') continue;
    if (ctx.flags.financeLegalRisk && (group === 'buyer_psychology' || group === 'target_accounts')) continue;
    // 纯拒绝/退订：不推销售发现/心理/目标客户，只保留合规停止规则与触达上限规则
    if (ctx.flags.refusal && !ctx.concepts.has('price') && !ctx.concepts.has('order_confirm') && !ctx.concepts.has('wholesale_brand') && (group === 'discovery' || group === 'buyer_psychology')) continue;

    const candidates = [];
    for (const card of cards) {
      if (card.group !== group) continue;
      if (selected.some((s) => s.id === card.id)) continue;
      if (card.exclude.some((c) => ctx.concepts.has(c))) continue;
      const hits = card.concepts.filter((c) => ctx.concepts.has(c)).length;
      const overlap = textOverlapScore(ctx.probe, card.text);
      // 网页端新增的自定义规则（无手工元数据）：允许凭概念或正文重合命中，保证后续维护的新规则也能被调用
      if (hits <= 0 && !(card.auto && overlap >= 1.2)) continue;
      const stageBonus = card.stages ? (card.stages.includes(stage) ? 2 : -1) : 0;
      const score = hits * 12 + (card.priority || 0) * 2 + stageBonus + overlap + ((hashStr(`${text}|${card.id}`) % 1000) / 1000) * 2.4;
      candidates.push({ card, score, hits });
    }
    candidates.sort((a, b) => b.score - a.score);
    const configuredMax = opts.maxPerGroup ?? GROUP_MAX[group] ?? 2;
    const maxTake = Math.max(0, Number(configuredMax));
    const alreadyInGroup = selected.filter((s) => s.group === group).length;
    const take = Math.max(0, maxTake - alreadyInGroup);
    if (!candidates.length || take <= 0) { debug.groups[group] = []; continue; }
    // 第一条始终取最高分（稳定精准）；第二条在同样命中概念的候选池中按消息指纹轮换，兼顾不同角度且保证 56 条可达。
    const picks = [candidates[0]];
    if (take > 1 && candidates.length > 1) {
      const primary = candidates[0];
      const primaryCovered = new Set(primary.card.concepts.filter((c) => ctx.concepts.has(c)));
      const eligible = candidates.slice(1).filter((c) => c.hits >= 1 && c.score >= Math.max(12, primary.score - 18));
      // 优先补足主规则未覆盖到的当前意图概念（如“找新供应商+要目录”同时带出换供应商规则），再在同概念候选里轮换
      const uncovered = eligible.filter((c) => c.card.concepts.some((x) => ctx.concepts.has(x) && !primaryCovered.has(x)));
      const pool = uncovered.length ? uncovered : eligible;
      if (pool.length) picks.push(pool[hashStr(`${text}|${group}|second`) % pool.length]);
    }
    for (const c of picks.slice(0, take)) {
      selected.push(c.card);
      debug.cards.push({ id: c.card.id, group, score: Math.round(c.score * 100) / 100, hits: c.hits });
    }
    debug.groups[group] = candidates.slice(0, 3).map((c) => ({ id: c.card.id, score: Math.round(c.score * 100) / 100 }));
  }

  // 价格/竞争场景必须保证至少命中一条合规报价边界（防止高分业务规则把合规规则挤出前 2）
  if ((ctx.concepts.has('price_objection') || ctx.concepts.has('competitor')) && !selected.some((c) => c.group === 'compliant_scripts')) {
    const card = cards.find((c) => c.id === 'COMP-04') || cards.find((c) => c.group === 'compliant_scripts');
    if (card) { selected.push(card); debug.cards.push({ id: card.id, group: card.group, score: 88, forced: 'price_compliance' }); }
  }
  // 样品场景：压制任何正文含 MOQ/起订量 的规则（客户没明确问 MOQ 时）
  const filtered = (ctx.flags.asksMoq || !ctx.flags.sample)
    ? selected
    : selected.filter((c) => !/MOQ|minimum\s*order|起订/i.test(c.text));
  if (filtered.length !== selected.length) {
    const keptIds = new Set(filtered.map((c) => c.id));
    debug.cards = debug.cards.filter((c) => keptIds.has(c.id));
  }
  const lines = filtered.map((c) => `${RULE_GROUP_LABELS[c.group] || '- 技能包：'}${c.text}`);
  return { selected: filtered, lines, ctx, debug };
}

export function ruleCardSummary(pb) {
  const cards = buildSkillCards(pb);
  return {
    total: cards.length,
    groups: cards.reduce((o, c) => { o[c.group] = (o[c.group] || 0) + 1; return o; }, {}),
    concepts: CONCEPT_KEYS.length,
    cards,
  };
}

// 供模拟/质检使用的调试信息（不进入提示词）
export function explainRuleSelection(pb, text = '', slots = {}, stage = '') {
  const r = scoreRuleCards(pb, text, slots, stage);
  return {
    concepts: r.debug.concepts,
    flags: r.debug.flags,
    selected: r.selected.map((c) => ({ id: c.id, group: c.group, text: c.text })),
    debug: r.debug,
  };
}