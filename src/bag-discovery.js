import {activeIndustry} from './reception-knowledge.js';
import {bagsMethods} from './reception-bags.js';
const range=bagsMethods.find(r=>r[0]==='range')[1];
const launch=new RegExp(bagsMethods.find(r=>r[0]==='launch')[1].source+'|(?:start|launch|create|build) (?:my |a |our )?(?:own )?label','i');
const browse=/what (?:all )?(?:kind|types?|variet(?:y|ies))?.{0,15}(?:products?|bags?) (?:do |can )?(?:u|you) (?:have|sell|make|offer|deal)|what(?:'s| is) (?:in )?your (?:catalog|collection|line)|show me (?:your|all) (?:products|range)|your products please|what do u (?:sell|have)|what products are available|which products|product list|product range|what.*speciali[sz]e in|qué (?:tipo de )?(?:productos|bolsos)|منتجاتكم/i;
const channels=[
 [/\b(?:college|campus|students?|university)\b/i,'backpacks','For students, I’d compare a backpack for books with a tote for lighter days.','Will they usually carry a laptop?','学生款可比较装书的双肩包和轻便托特包。平时需要带电脑吗？'],
 [/\b(?:offices?|commut\w*|professionals?|workwear)\b/i,'laptop','For work, I’d start with a laptop bag or a structured tote.','Do your buyers prefer a shoulder strap or a backpack?','通勤可以从电脑包或挺括的托特包开始。顾客更喜欢单肩还是双肩？'],
 [/\b(?:gym|sports?|fitness|weekends?|short trips?)\b/i,'travel','I’d start with a duffel for a change of clothes.','Do you want a separate shoe pocket?','可先看能装换洗衣物的旅行包。需要独立鞋袋吗？'],
 [/\b(?:fashion|boutique|women|ladies|girls|streetwear)\b/i,'crossbody','I’d compare a compact crossbody with a roomier everyday tote.','Do your buyers carry just a phone and wallet or a bit more?','可比较小斜挎包和日常托特包。顾客只装手机钱包，还是要更多空间？'],
 [/\b(?:kids|children|primary school)\b/i,'kids','For a kids’ line, I’d choose the size around what they take to school.','What age group are you designing for?','儿童包可以先按上学携带物选尺寸。面向哪个年龄段？']
];
export function buyerContext(rows){
 const recent=rows.filter(m=>m.dir==='in'&&!m.deleted).map(m=>String(m.text||'').slice(0,500));
 const branded=recent.findLast(t=>launch.test(t)||/no brand|unbranded|without branding|not (?:my|our) brand/i.test(t));
 const focus=recent.findLast(t=>channels.some(([re])=>re.test(t)));
 const channel=channels.find(([re])=>re.test(focus||''));
 return {brand:!!branded&&!/no brand|unbranded|without branding|not (?:my|our) brand/i.test(branded),channel:channel?.[1]||''};
}
export function bagDiscovery({text,lang,preferences,links,context,selected,category,hasPrice,previous}){
 if(activeIndustry!=='bags'||!['en','ar','es'].includes(lang)||selected||hasPrice)return;
 const t=text.trim(),brand=context.brand,listing=range.test(t)||browse.test(t),starting=brand&&launch.test(t);
 const fit=channels.find(row=>row[1]===context.channel);
 const addressing=brand&&fit&&fit[0].test(t);
 const picking=brand&&category&&/^(?:i (?:want|prefer|like|need) |maybe |show me )?(?:backpacks?|hand ?bags?|crossbod(?:y|ies)|totes?(?: bags?)?|travel bags?|school bags?|laptop bags?)[.!? ]*$/i.test(t);
 if(!(listing||starting||addressing||picking)||/not interested|no more|don.t want|not (?:my|our)|ship|deliver|logo|customi[sz]|print|minimum|samples?|inventory|price|quot|rate\b|how much|factory|visit|certif|colour|color|waterproof|size|material|warrant|return|payment|discount|cheaper|fabric|weight|stock|\d|(?:^| )no (?:brand|catalog)|refund/i.test(t))return;
 const say=(en,zh,es,ar)=>({t:({en,es,ar})[lang],zh});
 const canLink=preferences.catalog!==false&&preferences.images!==false;
 const specific=picking?category:fit?.[1];
 const url=canLink?(specific?links.category(specific):links.catalog):'';
 const attach=r=>url&&!previous.includes(url)?{t:r.t+'\n'+url,zh:r.zh+'\n'+url}:r;
 if(lang==='en'&&picking){
   const choice=({backpacks:['A clean front panel gives your logo more room. Or would you prefer a zip-pocket design?','首款双肩包可以比较适合展示标志的简洁前幅和实用的拉链袋款。哪种更适合你的品牌？'],
    totes:['A tote gives your logo room to stand out. Do you prefer a soft everyday shape or a more structured look?','托特包有较大的标志展示空间。你喜欢柔软日常款还是挺括款？'],
    travel:['I’d look at the opening and strap comfort first. Is this for gym gear or overnight trips?','旅行包建议先看开口和肩带舒适度。是健身用还是过夜出行？'],
    crossbody:['For a crossbody, the first choice is size. Just a phone and wallet, or room for a water bottle too?','斜挎包先看大小。只装手机钱包，还是还需要装水瓶？']})[category];
   if(choice)return attach({t:choice[0],zh:choice[1]});
 }
 if(listing){
   const choice=brand?'For your brand, would you lean toward work backpacks or small everyday crossbodies?':'What would your customers use them for?';
   const intro='We carry backpacks, totes, crossbody bags and travel bags.';
   const next=fit&&lang==='en'?fit[2]+' '+fit[3]:choice;
   const en=previous.includes(intro)?'Our range also includes laptop bags and school bags. '+(brand?'I’d pick one main style for the launch.':'You can send me a screenshot of a style you like.'):intro+' '+next;
   return attach(say(en,previous.includes(intro)?'另有电脑包和书包。'+(brand?'建议首发聚焦一个主打款。':'可以发看中款的截图。'):'我们有双肩包、托特包、斜挎包和旅行包。'+(fit?fit[4]:brand?'做你自己的品牌，想先从通勤双肩包还是日常小斜挎包开始？':'顾客主要用在哪种场景？'),
   'Tenemos mochilas, bolsos tote, bandoleras y bolsas de viaje. ¿Qué uso les darían tus clientes?',
   'لدينا حقائب ظهر وتوت وحقائب كتف وسفر. كيف سيستخدمها عملاؤك؟'));
 }
 if(fit&&lang==='en')return attach({t:fit[2]+' '+fit[3],zh:fit[4]});
 if(starting)return say('I’d start with one signature bag for your first collection. Who do you see carrying it?','品牌首发建议先做一款有辨识度的包，把标志融入设计。你想卖给哪类人？','Para empezar tu marca, elegiría un modelo que la represente. ¿Para quién lo imaginas?','لبداية علامتك أقترح موديلًا واحدًا يعكس هويتها. لمن تصممه؟');
}
// Preserve model and SKU punctuation. Avoid the repetitive “Thanks — …” cadence.
export function conversational(text,lang){
 let s=String(text??'').trim();
 if(/^https?:\/\/\S+$/.test(s))return s;
 if(lang==='en')s=s.replace(/^(?:great|sure|nice|thanks|got it|noted|absolutely|of course|happy to help)[!, .]*[—–]+\s*(?=[a-z])/i,'');
 s=s.replace(/(\d)[–—](?=\d)/g,'$1-').replace(/\s*[—]{1,3}\s*|\s+–\s+/g,', ').replace(/([.!?]), /g,'$1 ');
 return lang==='en'?s.replace(/^[a-z](?!ttps?:)/,c=>c.toUpperCase()):s;
}

export function salesAdvice({text,lang,compares,selected,minimum,info,links,preferences}){
 if(activeIndustry!=='bags')return;
 if(!['en','es','ar','fr','ru'].includes(lang))return;
 const s=text.trim(),reply=(t,zh,verify=false)=>({t,zh,verify});
 if(compares){
  if(/last order|reorder/i.test(s))return reply('I can’t confirm the old price until we compare the new specs. '+(selected?'Is the quantity staying the same?':'Could you share the previous order number?'),'上次价格要按新规格核对。'+(selected?'数量保持不变吗？':'有上次订单号吗？'));
  if(/woven label|hang ?tag|packaging|embroid|logo/i.test(s)){
    const item=/woven label/i.test(s)?'woven label':/hang ?tag/i.test(s)?'hang tag':/packaging/i.test(s)?'packaging':'logo work';
    return reply('The '+item+' makes a difference. Let’s compare both offers with that included. Are they for the same quantity?','这个附加项会影响成本。建议把它算进去再比，两边报的数量一样吗？');
  }
  return reply('I see why you’re comparing them. Does the other offer include shipping?','理解你想比较成本。对方报价含运费吗？');
 }
 if(/\bsamples?\b/i.test(s)&&/\b(?:offset|deduct\w*|credit\w*|refund\w*|come off|waive\w*|knock.{0,10}off|taken off)\b/i.test(s)){
   return reply('Samples are charged. I’ll ask our team whether the sample fee can be credited toward your bulk order.'+(selected?'':' Which style are you considering?'),'样品收费。我会请团队核实样品费能否抵扣大货款。'+(selected?'':'想看哪一款？'),true);
 }
 if(selected&&/\b(?:heavy rain|downpour|waterproof|keep .{1,28}dry|rainproof|wet weather)\b/i.test(s)){
   return reply('I wouldn’t rely on '+selected.sku+' in heavy rain without a test. I’ll ask our team to check the fabric, seams and zippers.','没有测试证据，无法保证 '+selected.sku+' 能防大雨。我会请团队核实面料、接缝和拉链。',true);
 }
 if(info.styles&&info.perStyle&&info.qty>=minimum.order&&info.perStyle>=minimum.style&&/designs?|styles?/i.test(s)&&/test the market|can i start|trial run|first batch/i.test(s)&&!/custom|logo|sample|colou?r/i.test(s)){
   return reply('Yes, '+info.styles+' styles at '+info.perStyle+' each comes to '+info.qty+' pieces. That meets both minimums. '+(selected?'Which other styles are on your list?':'Do you have a shortlist, or would you like help picking a mix?'),'可以，'+info.styles+' 款每款 '+info.perStyle+' 件，共 '+info.qty+' 件，两项起订要求都满足。'+(selected?'还有哪些备选款？':'已经选好款了，还是要我帮你搭配？'));
 }
 if(!selected&&/phone/i.test(s)&&/keys|wallet/i.test(s)&&/wear|boutique|shop|where do i start|recommend/i.test(s)){
   const url=preferences.catalog!==false&&preferences.images!==false?'\n'+links.category('crossbody'):'';
   return reply('I’d start with a compact crossbody. It keeps both hands free and suits a light everyday carry.'+url,'建议先看小斜挎包。能腾出双手，适合日常轻装。'+url);
 }
 if(lang==='en')return;
 // 批次2：四个关键销售场景扩展到 es/ar/fr/ru，只借鉴方法、不承诺，核实类转团队。
 const mComp=compares||/(?:su|vuestra|tu|el) (?:precio|cotización|oferta).{0,24}(?:más (?:alto|caro)|car[oa])|otro proveedor|la competencia|precio de otro|leur (?:prix|offre|devis).{0,24}(?:plus (?:cher|élevé))|concurrent|autre fournisseur|سعرهم|عرضهم|منافس|их цен|предложение конкурента|дороже|ваша цена выше|у конкурент/i.test(s);
 const mReorder=/pedido anterior|último pedido|commande précédente|dernière commande|طلب سابق|последн|повторн/i.test(s);
 const mSample=/(?:muestra|échantillon|образц|عين).{0,45}(?:descont|descuent|rembours|dédui|зач|верн|خصم|استرداد)|(?:descont|rembours|dédui|зач|خصم).{0,45}(?:muestra|échantillon|образц|عين)/i.test(s);
 const mRain=/(?:lluvia (?:intensa|fuerte)|averse|imperméable|pluie (?:forte|battante)|ливень|сильн(?:ый|ого) дожд|водонепроницаем|مطر (?:غزير|شديد)|مقاوم للماء)/i.test(s)&&!/(?:lluvia ligera|salpicad|pluie légère|éclabouss|легк(?:ий|ого) дожд|брызг|رذاذ|مطر خفيف)/i.test(s);
 const mTrial=/(?:prueba|primer pedido|mezcl|surtid|essai|première commande|mélang|assortiment|пробн|перв заказ|микс|ассорти|تجرب|طلب أول|خلط|تشكيل)/i.test(s);
 const R={
  es:{comp:'Entiendo que compares. ¿La otra oferta incluye el envío?',reord:'No puedo confirmar el precio anterior hasta revisar las nuevas especificaciones. ',reordQ:selected?'¿Se mantiene la cantidad?':'¿Me pasas el número del pedido anterior?',samp:'Las muestras se cobran. Consultaré al equipo si la tarifa de muestra puede descontarse del pedido grande.',sampQ:selected?'':' ¿Qué modelo tienes en mente?',rain:'No me fiaría de '+(selected?.sku||'este modelo')+' bajo lluvia intensa sin una prueba. Pediré al equipo que revise el tejido, las costuras y las cremalleras.',mix:'Sí, '+info?.styles+' modelos a '+info?.perStyle+' cada uno suman '+info?.qty+' piezas. Cumples ambos mínimos. ',mixQ:selected?'¿Qué otros modelos tienes en la lista?':'¿Tienes una selección o te ayudo a combinar?'},
  ar:{comp:'أتفهم المقارنة. هل عرضهم يشمل الشحن؟',reord:'لا أستطيع تأكيد السعر السابق قبل مراجعة المواصفات الجديدة. ',reordQ:selected?'هل الكمية كما هي؟':'هل ترسل رقم الطلب السابق؟',samp:'العينات مدفوعة. سأسأل الفريق إن كان يمكن خصم رسوم العينة من الطلب الكبير.',sampQ:selected?'':' أي موديل تفكر فيه؟',rain:'لا أنصح بالاعتماد على '+(selected?.sku||'هذا الموديل')+' تحت المطر الغزير دون اختبار. سأطلب من الفريق فحص القماش والدرزات والسحابات.',mix:'نعم، '+info?.styles+' موديلات × '+info?.perStyle+' قطعة = '+info?.qty+' قطعة. هذا يحقق الحدين. ',mixQ:selected?'ما الموديلات الأخرى في قائمتك؟':'هل لديك قائمة أم أساعدك في التشكيل؟'},
  fr:{comp:'Je comprends la comparaison. Leur offre inclut-elle le fret ?',reord:'Je ne peux pas confirmer l’ancien prix avant de vérifier les nouvelles spécifications. ',reordQ:selected?'La quantité reste-t-elle la même ?':'Pouvez-vous m’envoyer le numéro de la commande précédente ?',samp:'Les échantillons sont payants. Je demanderai à l’équipe si les frais d’échantillon peuvent être déduits de la commande en gros.',sampQ:selected?'':' Quel modèle envisagez-vous ?',rain:'Je ne compterais pas sur '+(selected?.sku||'ce modèle')+' sous une pluie forte sans test. Je demanderai à l’équipe de vérifier le tissu, les coutures et les fermetures.',mix:'Oui, '+info?.styles+' modèles à '+info?.perStyle+' pièces chacun font '+info?.qty+' pièces. Les deux minimums sont atteints. ',mixQ:selected?'Quels autres modèles avez-vous en tête ?':'Avez-vous une sélection ou je vous aide à composer ?'},
  ru:{comp:'Понимаю сравнение. Их предложение включает доставку?',reord:'Не могу подтвердить прежнюю цену, пока не проверю новые спецификации. ',reordQ:selected?'Количество остаётся прежним?':'Пришлите номер предыдущего заказа?',samp:'Образцы платные. Уточню у команды, можно ли зачесть стоимость образца в оптовый заказ.',sampQ:selected?'':' Какую модель рассматриваете?',rain:'Я бы не полагался на '+(selected?.sku||'эту модель')+' при сильном дожде без теста. Попрошу команду проверить ткань, швы и молнии.',mix:'Да, '+info?.styles+' моделей по '+info?.perStyle+' штук — это '+info?.qty+' штук. Оба минимума выполнены. ',mixQ:selected?'Какие ещё модели в вашем списке?':'Есть подборка или помочь составить микс?'},
 }[lang];
 if(mComp&&mReorder)return reply(R.reord+R.reordQ,'新规格核对前不能直接确认旧价格。'+(selected?'数量还一样吗？':'可以发一下之前的订单号吗？'));
 if(mComp)return reply(R.comp,'我理解你在比价，对方报价含运费吗？');
 if(mSample)return reply(R.samp+R.sampQ,'样品需要收费，我会请团队核实样品费能否抵扣后续大货。'+(selected?'':'你在考虑哪一款？'),true);
 if(selected&&mRain)return reply(R.rain,'未经测试不建议当作可承受大雨，我会请团队核对面料、接缝和拉链。',true);
 if(info?.styles>=2&&info.perStyle>0&&info.qty>=minimum.order&&info.perStyle>=minimum.style&&mTrial)return reply(R.mix+R.mixQ,'符合每款与整单两项起订门槛。'+(selected?'另外几款选好了吗？':'已有候选款还是需要我帮你搭配？'));
}
