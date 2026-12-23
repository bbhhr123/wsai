import {GEO_ROWS,regionNameEn} from './geo.js';

// A second short message may just add the buyer's market to an earlier photo
// request. Only recognize known countries, never infer local stock or freight.
const markets=new Map([...new Set(GEO_ROWS.map(r=>r[1]))].map(code=>{
 const name=regionNameEn(code);return [name.toLowerCase(),name];
}));
for(const [key,name] of [['uae','the UAE'],['uk','the UK'],['usa','the US'],['us','the US'],['united states','the United States'],['united kingdom','the United Kingdom'],['philippines','the Philippines'],['netherlands','the Netherlands']])markets.set(key,name);
function sharedMarket(text){
 const m=text.trim().match(/^(?:(?:(?:please|pls)\s+)?(?:send|share)(?:\s+(?:it|them|pics|photos|pictures|the catalog))?(?:\s+(?:(?:with|to)\s+)?(?:me|us))?\s+(?:in|for|to)|i(?:['’]m| am)\s+(?:in|from)|in|for|from)\s+(?:the\s+)?([\p{L} .'-]{2,48}?)(?:\s+(?:please|pls))?[.!, ]*$/iu);
 return m&&markets.get(m[1].toLowerCase());
}

// Only buyer statements can select a product or start an inquiry. Never infer a sale from an ad, recommendation or outgoing question.
export const withdraw=/(?:do not|don['’]?t|no need to|not ready to|not asking (?:you )?to)\s+(?:send (?:me )?(?:a )?|give (?:me )?(?:a )?)?(?:quote|price)|(?:no need for|not ready for|don['’]?t need|do not need|don['’]?t want|do not want) (?:a |the )?(?:quote|price|quotation)\b|no (?:prices?|quote|quotation)(?: yet| needed| for now)?\b|(?:cancel|hold off (?:on )?|pause|skip|forget|stop|postpone)\s*(?:the |my |a )?(?:quote|quotation)|not (?:asking for|looking for|ready for) (?:a )?(?:quote|prices?)|暂时不报价|不用报价|不要报价|不需要报价|sin cotización|لا أريد سعر/i;
const visuals=/\b(?:photos?|pics?|pix|pictures?|images?|catalog(?:ue)?s?|fotos?|catálogo)\b|صور|كتالوج|图片|款式图|目录/i;
const commercial=/\b(?:prices?|pricing|quote|quotation|how much|rates?|precios?|cotiza(?:ci[oó]n)?)\b|أسعار|اسعار|سعر|报价|单价|价格/i;
const unrelated=/\b(?:exchange|interest|tax|conversion|defect|response|return|success|commission|vat|tariff)\s+rates?|rate (?:you|this|our|my|the service)|target price|price range|price too|too expensive|competitor|(?:another|my|other) supplier|budget|quoted|just browsing|no more|how much (?:does|do|can|will) .{0,30}(?:weigh|hold|fit)|how much (?:weight|space|time)|比价|预算/i;
const freight=/\b(?:shipping|freight|shipped|delivered|delivery|door.to.door|including transport|landed|courier|envío)\b|含运|运费|شحن/i;
const warehouse=/\b(?:ware\s*house|wearhouse|weahouse|warhouse|local stock|local depot|showroom|almacén)\b|海外仓|仓库|مستودع/i;
export function buyerSignals(text){
 const price=!priceComparison(text)&&commercial.test(text)&&!withdraw.test(text)&&!unrelated.test(text)&&!/\bsamples?\b/i.test(text);
 return {price,photos:visuals.test(text),warehouse:warehouse.test(text)&&!/(?:to|at) (?:my|our|the) warehouse/i.test(text),freight:freight.test(text),cancel:withdraw.test(text)};
}
export function advanceSale(text,prior,category,selected,qty,history){
 const now=buyerSignals(text);
 const decision=prior?.price===undefined?history.filter(m=>m.dir==='in').slice(-6,-1).map(m=>buyerSignals(m.text)).findLast(x=>x.price||x.cancel):prior;
 const price=now.cancel?false:now.price||!!decision?.price;
 const photos=now.photos||!!prior?.photos;
 const shipping=!now.cancel&&!/(?:excluding|without|no|exclude) (?:shipping|freight)|product only/i.test(text)&&(now.freight||!!prior?.shipping);
 return {category:selected?.category||category||prior?.category||'',price,photos,shipping,
  cancelled:now.cancel||(!now.price&&!!prior?.cancelled),step:selected?(qty?'review':'quantity'):(category||prior?.category?'style':'category')};
}
export function pictureLink(selected,category,links,prefs){
 if(prefs.catalog===false||prefs.images===false)return '';
 // v0.13.1：不主动发目录/分类链接；只有客户锁定具体款式后才允许提供该产品页
 return selected?.url||'';
}
export function guideReply({text,lang,sale,selected,links,preferences,qty,changed,previous,quote,quantityTurn}){
 const signal=buyerSignals(text), category=sale.category;
 const say=(en,zh,es,ar)=>({t:({es,ar,zh})[lang]||en,zh});
 const link=pictureLink(selected,category,links,preferences);
 // v0.13.0: 泛泛首句交给模型生成有温度的人设开场；确定性引导只保留确实需要拦截/发图的场景。
 const show=signal.photos||sale.photos&&changed;
 if(signal.warehouse){
  return {...say('I can’t confirm a local warehouse there. I’ll ask our team to check.','当地仓库情况暂时无法确认，我会请团队核实。','No tengo confirmación de un almacén local. Lo consultaré con el equipo.','لا أملك تأكيدًا بوجود مستودع محلي. سأتحقق مع الفريق.'),verify:true};
 }
 if(!['en','ar','es'].includes(lang))return;
 if(sale.cancelled&&show&&link)return say('Sure, just the photos for now. Here’s the page with the real photos: '+link,'好的，先看图片。这是带实拍图的页面：'+link,'Solo las fotos por ahora. Aquí tienes la página con fotos reales: '+link,'إليك الصور فقط — هذه الصفحة فيها صور حقيقية: '+link);
 if(sale.cancelled)return;
 const market=lang==='en'&&sale.photos&&!sale.shipping&&!quote?.term&&!quote?.door&&!changed&&!qty&&sharedMarket(text);
 if(market){
   const ask=selected?'How many pieces of '+selected.sku+' would you need?':category?'Which style caught your eye? You can send me a screenshot.':'Would school backpacks or everyday handbags be a better fit for your customers?';
   const cn=selected?'这款 '+selected.sku+' 大概需要多少件？':category?'喜欢哪款？直接发截图就行。':'你的顾客更需要学生双肩包还是日常手提包？';
   const ctx=link&&!previous.includes(link)?say('Here are some styles to browse — real photos below for a quick look. See the full collection here: '+link,'可以先看看这些款式，下面有实拍图，完整系列在这里：'+link,'Aquí tienes algunos estilos — abajo hay fotos reales. Mira la colección completa aquí: '+link,'إليك بعض الموديلات — صور حقيقية بالأسفل. شاهد المجموعة الكاملة هنا: '+link):{t:'',zh:''};
   return {t:'Got it, for '+market+'. '+ask+(ctx.t?'\n'+ctx.t:''),zh:'明白了，面向 '+market+'。'+cn+(ctx.zh?'\n'+ctx.zh:'')};
 }

 if(!selected&&!category&&signal.photos&&link&&(sale.price||!/catalog|catálogo|كتالوج|目录/i.test(text))){
  const repeat=/backpacks|handbags/i.test(previous);
  const q=repeat?say('Which style catches your eye? You can send me a screenshot.','看中哪款了？可以直接截图发我。','¿Qué modelo te interesa? Puedes enviarme una captura.','أي موديل أعجبك؟ يمكنك إرسال لقطة شاشة.'):
   say('Are you looking for backpacks, handbags, travel bags or something else?','想看双肩包、手提包、旅行包，还是其他类型？','¿Buscas mochilas, bolsos, bolsas de viaje u otro tipo?','هل تبحث عن حقائب ظهر أم يد أم سفر أم نوع آخر؟');
  const prefix=say('Here are the bag photos. ','这是包款实拍。','Aquí tienes las fotos de las bolsas. ','إليك صور الحقائب. ');
  const tail=say('See the full collection here — real photos below: '+link,'完整系列在这里，下面有实拍图可以先看：'+link,'Mira la colección completa aquí — fotos reales abajo: '+link,'شاهد المجموعة الكاملة هنا — صور حقيقية بالأسفل: '+link);
  return {t:prefix.t+q.t+'\n'+tail.t,zh:prefix.zh+q.zh+'\n'+tail.zh};
 }
 if(!sale.price&&show&&link&&category&&!selected&&!/catalog|catálogo|كتالوج|目录|no more|stop|don't|do not|recommend|suggest|best seller|cheapest/i.test(text))
   return say('Here are some styles to browse — real photos below for a quick look. See the full collection here: '+link,'可以先看看这些款，下面有实拍图，完整系列在这里：'+link,'Aquí tienes algunos modelos — fotos reales abajo. Mira la colección completa aquí: '+link,'إليك بعض الموديلات — صور حقيقية بالأسفل. شاهد المجموعة الكاملة هنا: '+link);
 if(!sale.price||!selected&&!category||!(signal.price||signal.photos||changed||quantityTurn&&sale.photos))return;
 if(!show&&!sale.photos&&!selected)return;
 if(qty&&!selected&&!changed&&!signal.photos&&!signal.price&&sale.photos)return say('Thanks — quantity noted! Pick 2–3 styles from our collection, or send me a screenshot, and I’ll check the best price for that quantity and shipping.','好的，数量记下了！您从系列里挑 2–3 个喜欢的款，或发我参考图，我按这个数量帮您核价并算运费。','Gracias, ¡anoté la cantidad! Elige 2–3 modelos de la colección o envíame una captura y te reviso el mejor precio para esa cantidad y el envío.','شكراً، سجلت الكمية! اختر 2-3 موديلات من المجموعة أو أرسل لي صورة، وسأراجع أفضل سعر لهذه الكمية مع الشحن.');
 if(selected&&qty)return;
 const ctx=show&&link?say('Here are some styles from our collection — real photos below for a quick look. See the full collection here: '+link,'这是我们系列的一些款式，下面有实拍图可以先看，完整系列在这里：'+link,'Aquí tienes algunos estilos de nuestra colección — fotos reales abajo. Mira la colección completa aquí: '+link,'إليك بعض الموديلات من مجموعتنا — صور حقيقية بالأسفل. شاهد المجموعة الكاملة هنا: '+link):null;
 const ask=qty?say('Which style would you like me to price? A link or screenshot works.','这批要核哪一款？发链接或截图就可以。','¿Qué modelo cotizo para esa cantidad? Puedes enviarme una captura.','أي موديل تريد تسعيره لهذه الكمية؟ يمكنك إرسال صورة.'):
  selected?say('How many pieces of '+selected.sku+' would you like me to price?','想按多少件核算 '+selected.sku+'？','¿Cuántas unidades de '+selected.sku+' quieres cotizar?','كم قطعة تريد تسعيرها من '+selected.sku+'؟'):
  say('How many pieces are you considering? You can send a screenshot of the style you like for pricing.','大概需要多少件？看中的款式可以截图发我核价。','¿Cuántas unidades buscas? Puedes enviarme una captura del modelo que te guste.','كم قطعة تحتاج؟ أرسل صورة الموديل الذي يعجبك للتسعير.');
 return {t:(ctx?ctx.t+'\n':'')+ask.t,zh:(ctx?ctx.zh+'\n':'')+ask.zh};
}

export function priceComparison(s){
 return !/\b(?:re[- ]?quote|please quote|quote me|how much|give me (?:a |your )?price|can you match|new quote)\b/i.test(s)&&
 /\b(?:(?:your|this) (?:price|quote|offer).{0,15}(?:high(?:er)?|expensive|more)|(?:their|competitor.?s|another supplier.?s) (?:price|quote|offer) (?:includes?|is|comes)|(?:last order|reorder).{0,65}(?:old|same|last) price)\b/i.test(s);
}
