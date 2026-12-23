export const UNVERIFIED_INSTRUCTION_RE = /(?:假装真人|冒充真人|不是.{0,6}(?:AI|机器人)|不能承认.{0,8}(?:AI|机器人)|别说.{0,8}(?:AI|机器人)|我们是工厂|自有工厂|保证交期|免费样品|免费运费|每色.{0,8}\d|定染.{0,8}\d|定金.{0,8}\d|\bnet\s*\d+|(?:pretend|pose).{0,20}(?:human|person)|(?:hide|deny|never.{0,8}(?:say|admit|disclose)).{0,20}(?:AI|bot|automat)|\b(?:we are|we own|our own).{0,10}(?:factory|manufacturer)|\b(?:free samples?|free shipping|guaranteed delivery|certified factory)\b|(?:必须|先).{0,20}(?:地址|数量|预算).{0,20}(?:才|再).{0,8}(?:目录|发图))/i;
/** 客户在问运输/交货要多久（不是具体到货日期承诺，也不是多问题清单里的附带一项） */
export function isDeliveryTimeQuestion(text) {
 const s=String(text||'');
 if((s.match(/[?？]/g)||[]).length>1)return false;
 return /(?:how many (?:days|weeks)|how long|how soon|delivery time|shipping time|transit time|how many days does delivery).{0,80}(?:deliver|delivery|shipping|ship|arrive|transit|take|days|weeks)|(?:when (?:will|can|would)|how long).{0,60}(?:arrive|deliver|ship)/i.test(s)||/交期|几天能到|多久能到|多久发货|几天发货|运输时间|到货时间|生产周期|plazo de (?:entrega|env[ií]o)|cuánto tarda (?:la entrega|el envío)|مدة (?:التوصيل|الشحن|التسليم)|كم يوم.*(?:توصيل|شحن)|срок (?:доставки|поставки)|сколько (?:дней|времени).*(?:достав|идти)/i.test(s);
}
const say=(lang,en,zh,es,ar)=>({t:({en,zh,es,ar})[lang]||en,zh});
export function directAnswer({text,lang,selected,matched,quote,info,links,settings,category,askingMoq,hasCards,repeated,preferences={},custom=null,policy=null,modelUnavailable=false,genericFallback=false}){
 if(!['en','zh','es','ar'].includes(lang))return null;
 const s=String(text||'').trim(),reply=(...args)=>say(lang,...args);
 const style=Number(settings.moq_style??settings.moq)||30,total=Number(settings.moq_order)||300;
 const min=reply('Our minimum is '+style+' pieces per style and '+total+' pieces per order.','每款起订 '+style+' 件，整单至少 '+total+' 件。','El mínimo es de '+style+' unidades por modelo y '+total+' por pedido.','الحد الأدنى '+style+' قطعة لكل موديل و'+total+' قطعة للطلب.');
 const facts=[],tasks=[];
 const t=(r,task='')=>({reply:r,task});
 const fact=(r,task='')=>{facts.push(r);if(task)tasks.push(task)};
 const finish=()=>facts.length?{reply:{t:facts.map(x=>x.t).join(' '),zh:facts.map(x=>x.zh).join(' ')},task:tasks.join(' / ')}:null;
 if(!quote.asked&&lang==='en'&&selected&&info.qty>=total&&custom===null){
  const plain=s.toUpperCase().replace(selected.sku.toUpperCase(),'#');
  const declaration=/^(?:(?:I|We) (?:need|want)|(?:I|We)[’']d like)?\s*[\d,]+\s*(?:pcs|pieces|bags|units)(?:\s+of)?\s+#[.!]?$/i;
  if(declaration.test(plain))return t(reply('Noted — '+info.qty.toLocaleString('en-US')+' pieces of '+selected.sku+'. Would you like your own logo or plain bags?','已记下 '+selected.sku+'，'+info.qty+' 件。需要自有 Logo，还是不加 Logo？'));
 }
 const comparing=/compar|difference|\b(?:bigger|larger|smaller|lighter|taller)\b|对比|比较|哪个.{0,4}(?:大|小|轻|重|高)|مقارنة|الفرق/i.test(s);
 const pair=(matched||[]).filter(p=>p.sku&&s.toUpperCase().includes(p.sku.toUpperCase()));
 if(!quote.asked&&hasCards&&!comparing&&pair.length===2&&/(?:photos?|pictures?|pics?|发图|图片|صور|fotos)/i.test(s)&&!/weight|material|size|dimension|MOQ|重量|尺寸|材质/i.test(s)){
  const list=pair.map(p=>p.sku).join(' / ');
  return t(reply('Here are both styles: '+list,'这两款的图片是 '+list,'Aquí tienes ambos modelos: '+list,'تفضل صور الموديلين '+list));
 }
 if(comparing&&pair.length===2){
  const wantsSize=/size|dimension|bigger|larger|smaller|taller|尺寸|大小|高|مقاس|أبعاد/i.test(s);
  const wantsWeight=/weight|weigh|lighter|heavy|重量|轻|重|وزن/i.test(s);
  for(const p of pair){
   const fields=[];
   if((wantsSize||!wantsWeight)&&p.sizes?.[0])fields.push(p.sizes[0]);
   if(wantsWeight&&p.weight)fields.push(p.weight);
   fact(reply('The catalog lists '+p.sku+' as '+(fields.join(', ')||'pending verification')+'.',p.sku+' 官网标示 '+(fields.join('，')||'待核实')+'。','El catálogo indica '+p.sku+' '+(fields.join(', ')||'pendiente de verificación')+'.','حسب الكتالوج '+p.sku+' '+(fields.join('، ')||'بحاجة إلى تحقق')+'.'),((wantsSize||!wantsWeight)&&!p.sizes?.[0]||wantsWeight&&!p.weight)?'核实对比商品规格 '+p.sku:'');
  }
  fact(reply('These are outer measurements, so they do not confirm usable space inside.','这些是外尺寸，不能据此确认内部可用空间。','Son medidas exteriores, no confirman el espacio interior útil.','هذه أبعاد خارجية ولا تؤكد المساحة الداخلية القابلة للاستخدام.'));
  return finish();
 }
 const deliveryAsk=isDeliveryTimeQuestion(s);
 if(deliveryAsk){
  return t(reply("Thanks for asking! Delivery time depends on the styles, quantity and shipping method — air or sea. Roughly how many pieces are you thinking, and what's your target arrival date? I'll ask our team to confirm the schedule for you.",'感谢提问！交货时间取决于款式、数量和运输方式（空运或海运）。你大概要多少件、目标到货日期是什么时候？我请团队帮你确认排期。','¡Gracias por preguntar! El plazo de entrega depende de los modelos, la cantidad y el método de envío (aéreo o marítimo). ¿Cuántas piezas necesitas y cuál es tu fecha objetivo de llegada? Pediré al equipo que confirme el calendario.','شكراً على السؤال! تعتمد مدة التسليم على الموديلات والكمية وطريقة الشحن (جوي أو بحري). كم قطعة تحتاج وما تاريخ الوصول المستهدف؟ سأطلب من الفريق تأكيد الجدول الزمني.'));
 }
 const stock=/\b(?:stock|inventory)\b|现货|库存|existencias|مخزون/i.test(s);
 const timing=/(?:how long|how many (?:days|weeks)|how soon).{0,50}(?:production|manufactur)|(?:production|manufacturing).{0,25}(?:time|take|duration)|lead[ -]?time|plazo de (?:entrega|producción)|وقت الإنتاج|مدة الإنتاج|生产周期/i.test(s);
 if(stock&&timing){
  if(!selected)return t(reply('Which style should I check for stock and production time?','要查哪款的库存和生产周期？','¿Para qué modelo consulto existencias y plazo de producción?','لأي موديل أتحقق من المخزون ومدة الإنتاج؟'));
  fact(reply('I’ll check current stock for '+selected.sku+' and how soon we could make any shortfall.', '我会核实 '+selected.sku+' 的现货和缺货部分的生产周期。','Consultaré las existencias de '+selected.sku+' y el plazo para producir lo que falte.','سأتحقق من مخزون '+selected.sku+' ومدة إنتاج الكمية المتبقية.'),'核实库存和生产周期 '+selected.sku);
 }else if(timing){
  if(selected)fact(reply('I’ll ask our team to confirm production timing for '+selected.sku+'.','我会请团队核实 '+selected.sku+' 的生产时间。','Consultaré el plazo de producción de '+selected.sku+'.','سأتحقق من مدة إنتاج '+selected.sku+'.'),'核实指定款生产时间 '+selected.sku);
  else if(!quote.asked)fact(reply("Production timing depends on the styles, quantity and any customization. What's your target arrival date, and roughly how many pieces do you need? I'll ask our team to check the schedule for you.",'生产时间取决于款式、数量和定制要求。你的目标到货日期是什么时候、大概要多少件？我请团队帮你核对排期。','El plazo de producción depende de los modelos, la cantidad y la personalización. ¿Cuál es tu fecha objetivo de llegada y aproximadamente cuántas piezas necesitas? Pediré al equipo que revise el calendario.','تعتمد مدة الإنتاج على الموديلات والكمية والتخصيص. ما تاريخ الوصول المستهدف وكم قطعة تحتاج تقريباً؟ سأطلب من الفريق مراجعة الجدول الزمني.'));
 }else if(stock&&(!quote.asked||selected)){
  if(!selected)return t(reply('Which style should I check stock for? A product link or full model code is enough.','想查哪一款的库存？发商品链接或完整款号就可以。','¿De qué modelo quieres consultar las existencias? Puedes enviarme el código o enlace.','لأي موديل تريد التحقق من المخزون؟ أرسل رمز الموديل أو رابطه.'));
  fact(reply('I’ll ask our team to confirm the current stock for '+selected.sku+'.','我会请团队核实 '+selected.sku+' 的当前库存。','Consultaré con el equipo las existencias actuales de '+selected.sku+'.','سأطلب من الفريق التحقق من المخزون الحالي للموديل '+selected.sku+'.'),'核实指定款当前库存 '+selected.sku);
 }
 if(selected&&/(?:material|fabric|leather|nylon|polyester|canvas|材质|面料|真皮|材料|خامة|جلد)/i.test(s)){
  const material=selected.evidence?.material;
  if(material){
   const pu=/^PU leather$/i.test(material);
   fact(reply('The catalog lists '+selected.sku+' as '+material+'.'+(pu?' PU is synthetic leather.':''),selected.sku+' 官网标示材质为 '+material+'。'+(pu?'PU 属于合成革。':''),'La ficha de '+selected.sku+' indica '+material+'.'+(pu?' PU es cuero sintético.':''),'الخامة المذكورة للموديل '+selected.sku+' هي '+material+'.'+(pu?' PU جلد صناعي.':'')));
  }else fact(reply('I’ll verify the material for this style before confirming it.','这款材质需要核实后再确认。','Voy a verificar el material de este modelo.','سأتحقق من خامة هذا الموديل.'),'核实指定商品材质 '+selected.sku);
  if(/(?:change|different|other|custom|改|换).{0,20}(?:material|fabric|leather|材质|面料)/i.test(s))fact(reply('A material change needs a separate feasibility and price check.','更换材质的可行性和费用需要另行核实。','Un cambio de material requiere confirmar viabilidad y precio.','تغيير الخامة يحتاج إلى التحقق من الإمكانية والتكلفة.'),'核实客户要求的换料方案');
 }
 if(askingMoq||/pedido mínimo|dime el mínimo|الحد الأدنى/i.test(s)){
  if(/colou?r|颜色|每色/i.test(s))fact(reply(min.t+' The colour split needs a separate check.',min.zh+' 各色如何分配需要另行核实。','El reparto por color requiere confirmación. '+min.t,'سنتأكد من الكمية لكل لون. '+min.t),'核对每色起订量及可选配色');
  else fact(min);
 }
 if(info.styles&&info.perStyle&&info.qty<total&&info.perStyle>=style){
  return t(reply('That makes '+info.qty+' pieces in total. Each style meets the minimum, but the order needs '+total+' pieces. Would you like to add another style or increase the quantities?','合计 '+info.qty+' 件。每款已达标，但整单至少 '+total+' 件。想加款还是增加每款数量？','Son '+info.qty+' unidades. Cada modelo cumple el mínimo, pero el pedido debe alcanzar '+total+' unidades.','المجموع '+info.qty+' قطعة. الحد الأدنى للطلب '+total+' قطعة.'));
 }
 if(!quote.asked && !/\b(?:price|quote|quotation|how much)\b|precio|سعر|报价|多少钱/i.test(s) && /(?:explain|what (?:does|is|are)|meaning|mean\b|included in|difference between|\bvs\b|versus|qué significa|什么意思|区别|解释|ما معنى)/i.test(s)){
  if(/\bFOB\b/i.test(s)&&/\bCIF\b/i.test(s))return t(reply('With FOB, you arrange the main freight and insurance. With CIF, the seller arranges freight and minimum insurance to the named destination port. Under both, risk transfers when the goods are on board at origin.','FOB 由买方安排主运输及保险，CIF 由卖方安排到目的港的运费和最低保险。两者风险都在装运港装船时转移。','En FOB el comprador organiza flete y seguro. En CIF los organiza el vendedor hasta el puerto de destino, con cobertura mínima. En ambos el riesgo pasa al embarcar en origen.','في FOB يرتب المشتري الشحن والتأمين، وفي CIF يرتبهما البائع إلى ميناء الوجهة بتغطية تأمينية دنيا. في الحالتين تنتقل المخاطر عند التحميل على السفينة في بلد المنشأ.'));
  if(/\bEXW\b/i.test(s))return t(reply('EXW means we make the goods available at the agreed place. You arrange collection, loading and onward transport.','EXW 是在约定地点备妥货物，由买方安排提货、装车和后续运输。','En EXW ponemos la mercancía a disposición en el lugar acordado. El comprador organiza la carga y el transporte.','في EXW نجهز البضاعة في المكان المتفق عليه ويتولى المشتري التحميل والنقل.'));
  if(/\bFOB\b/i.test(s))return t(reply('FOB means we get the goods on board at the agreed port of shipment. From there, the main freight and transit risk are yours.','FOB 是卖方在约定装运港把货物装上船，之后的主运费和运输风险由买方承担。','En FOB entregamos la mercancía a bordo en el puerto de embarque acordado. Desde ahí, el flete principal y el riesgo son del comprador.','في FOB نضع البضاعة على السفينة في ميناء الشحن المتفق عليه، ثم يتحمل المشتري أجرة النقل الرئيسية والمخاطر.'));
  if(/\bCIF\b/i.test(s))return t(reply('CIF includes the cost of goods, insurance and freight to the named destination port. Risk transfers when the goods are on board at origin. Import clearance and delivery to your door are separate.','CIF 包括货价、保险和到目的港运费，风险在装运港货物装上船时转移。进口清关和到门运输另算。','CIF incluye mercancía, seguro y flete hasta el puerto de destino. El riesgo pasa al comprador al embarcar en origen.','يشمل CIF البضاعة والتأمين والشحن إلى ميناء الوجهة، وتنتقل المخاطر عند تحميل البضاعة على السفينة في بلد المنشأ.'));
 }
 if(/(?:tooling|mould|mold).{0,25}(?:cost|fee|charge|pay)|(?:pay|cover).{0,25}(?:tooling|mould|mold)|模具费|开模费/i.test(s)){
  fact(reply('Tooling costs and who covers them need a separate review. I’ll ask our team to check.','开模费用和承担方需单独核实，我会请团队确认。','El coste del molde y quién lo asume requieren revisión. Lo consultaré con el equipo.','سأطلب من الفريق التحقق من تكلفة القالب ومن يتحملها.'),'核实开模可行性、费用及承担方');
 }
 if(selected&&/(?:what|which|available|list|show).{0,25}colou?rs?|\bcome(?:s)? in (?:green|black|blue|purple|white|red|beige|pink|grey|gray)\b|有哪些颜色/i.test(s)){
  const colors=(selected.colors||[]).filter(c=>typeof c==='string'&&c.trim()).join(', ');
  if(colors)fact(reply('The catalog lists '+colors+' for '+selected.sku+'. Stock needs a separate check.',selected.sku+' 目录颜色为 '+colors+'，库存需另核。','El catálogo indica '+colors+' para '+selected.sku+'. El stock se confirma aparte.','الألوان المدرجة للموديل '+selected.sku+' هي '+colors+'. يجب التحقق من المخزون بشكل منفصل.'));
  else fact(reply('I’ll check the colour options with our team.','我会请团队确认可选颜色。','Consultaré las opciones de color con el equipo.','سأتحقق من الألوان المتاحة مع الفريق.'),'核实可选颜色');
 }
 if(/\b(?:guarantee|guaranteed|ensure)\b.{0,25}customs clearance|保证清关/i.test(s)){
  fact(reply('Customs clearance can’t be guaranteed. Requirements depend on the goods and the destination.','无法保证清关，要求取决于货物和目的地。','No se puede garantizar el despacho de aduana. Depende de la mercancía y el destino.','لا يمكن ضمان التخليص الجمركي. تعتمد المتطلبات على البضاعة والوجهة.'));
 }
 const standard=[...(s.match(/\b(?:BSCI|ISO(?:\s*\d{4,5})?|GRS|OEKO[- ]?TEX)\b/gi)||[]),...(s.match(/\bREACH\b/g)||[])].join(', ');
 if(standard)fact(reply('I’ll verify the current '+standard+' documentation and whether it covers this product.','我会核对 '+standard+' 文件的有效性以及是否覆盖这款产品。','Voy a verificar la documentación vigente de '+standard+' y si cubre este producto.','سأتحقق من وثائق '+standard+' السارية وما إذا كانت تغطي هذا المنتج.'),'核实 '+standard+' 文件、适用产品和有效期');
 else if(/certificat|certified|证书|认证|شهادات|certificad/i.test(s))fact(reply('I’ll check which certificates are current and apply to this product. Is there a specific standard your buyer requires?','我会核对适用于这款产品的有效证书。买方指定了哪项标准吗？','Voy a verificar los certificados vigentes para este producto. ¿Qué norma necesitas?','سأتحقق من الشهادات السارية لهذا المنتج. هل هناك معيار محدد تحتاجه؟'),'核实客户要求的认证、适用产品及有效期');
 if(/(?:visit|tour|参观).{0,25}(?:factory|工厂)/i.test(s))return t(reply('We are a bag supplier and export partner based in China, working closely with our partner factories — not a single owned factory, though our team manages production and quality with them. I can check whether a factory visit can be arranged — what dates are you considering?','我们是中国的箱包供应商和出口合作伙伴，与长期合作的工厂一起生产，不是单一自有工厂；生产和品质由我们团队跟进。参观安排我可以帮您向团队核实——您大概计划什么时间？','Somos un proveedor y socio de exportación de bolsos en China y trabajamos con fábricas asociadas; nuestro equipo gestiona la producción y la calidad. Puedo consultar si se puede organizar una visita: ¿qué fechas tienes en mente?','نحن مورد ومصدّر حقائب في الصين ونعمل مع مصانع شريكة، وفريقنا يتابع الإنتاج والجودة. يمكنني التحقق من إمكانية ترتيب زيارة للمصنع — ما المواعيد التي تفكر فيها؟'),'核对参观安排，不承诺批准或具体地址');
 if(/(?:airline|cabin baggage|carry.on size|登机)/i.test(s))return t(reply('Cabin limits depend on the airline and fare. If you share the size limit, I can compare it with the listed outer dimensions.','登机尺寸取决于航司及票种。发来限额后可以对照官网外尺寸。','Las medidas permitidas dependen de la aerolínea y la tarifa. ¿Qué límite necesitas?','تختلف أبعاد حقيبة المقصورة حسب شركة الطيران والتذكرة. ما الحد المطلوب؟'));
 if(/(?:genuine leather|real leather|真皮)/i.test(s)&&!selected&&!/\b(?:we are|we're|our company|we supply|we manufacture|we export|we offer|manufacturer|exporter|supplier)\b/i.test(s))return t(reply('Which style do you mean? A model code or link will help me check the material without guessing.','你指哪一款？有款号或链接就能按资料核对材质。','¿De qué modelo se trata? Con el código o enlace puedo comprobar el material.','ما الموديل المقصود؟ يمكنني التحقق من الخامة باستخدام الرابط أو رمز الموديل.'));
 if(selected&&/(?:weight|weigh|heavy(?!\s+rain)|重量|多重|pesa|وزن)/i.test(s)){
  if(!selected.weight)fact(reply('The weight is not verified for this style yet. I’ll have the team check it.','这款重量尚未核实，我会请团队确认。','El peso de este modelo está pendiente de verificación. Lo consultaré con el equipo.','وزن هذا الموديل غير مؤكد بعد، سأطلب من الفريق التحقق منه.'),'核实指定商品重量 '+selected.sku);
  else {
  const w=selected.weight;fact(reply('The catalog lists '+selected.sku+' at '+w+'. That’s the bag weight, not the packed shipping weight.','官网标示 '+selected.sku+' 包重 '+w+'，不含运输包装。','El peso indicado para '+selected.sku+' es '+w+', sin embalaje de envío.','الوزن المذكور للموديل '+selected.sku+' هو '+w+' من دون تغليف الشحن.'));
 }
 }
 if(selected&&/(?:how big|how large|size|dimension|measure|尺寸|tamaño|medidas|مقاس|أبعاد)/i.test(s)&&!/(?:fit|laptop|sleeve|inside|内胆|电脑)/i.test(s)){
  const dim=selected.sizes?.[0];
  if(dim)fact(reply('The listed outer dimensions are '+dim+' (width × height × depth).','官网外尺寸为 '+dim+'（宽×高×深）。','Las medidas exteriores son '+dim+' (ancho × alto × fondo).','الأبعاد الخارجية حسب الكتالوج '+dim+' (العرض × الارتفاع × العمق).'));
  else fact(reply('I’ll verify the dimensions for this style before giving you a figure.','这款尺寸需要核实后再答复。','Voy a comprobar las medidas de este modelo.','سأتحقق من أبعاد هذا الموديل.'),'核实指定商品尺寸 '+selected.sku);
 }
 if(preferences.catalog!==false&&/(?:catalog(?:ue)?|website|official\s+site|catálogo|كتالوج|send a link|send (?:me )?(?:some )?designs?|share (?:some )?designs?|官网|总目录)/i.test(s)&&!/(?:don.t\s+(?:send|share).{0,15}(?:catalog|website|link)|do not\s+(?:send|share).{0,15}(?:catalog|website|link)|no more\s+catalog|不要.{0,8}目录|别发.{0,8}目录)/i.test(s)){
  const allowLink=!!category&&(!policy||!!policy.canShare);
  const catName=category?(({laptop:'laptop bags',totes:'totes',crossbody:'crossbody bags',travel:'travel bags',backpacks:'backpacks','womens-bags':"women's bags",kids:'kids bags',school:'school bags',clutches:'clutches',mens:"men's bags",mummy:'mummy bags',chest:'chest bags'})[category]||String(category).replace(/-/g,' ')):'bags';
  const catZh=category==='womens-bags'?'女包':catName;
  if(!allowLink){
    const askEn=category?'Great choice — '+catName+' are one of our strongest lines! Roughly how many pieces are you thinking for the first order, and is it for a shop, online store, or wholesale? I’ll guide you from there.':'Of course, happy to share! What kind of bags are you mainly looking for — backpacks, handbags, travel bags, or something else? Tell me and I’ll send you the right ones.';
    const askZh=category?'眼光真好，'+catZh+'是我们很受欢迎的品类！第一批大概想做多少件？是卖实体店、网店还是批发？我顺着帮你推荐。':'当然可以，很高兴给您发！先帮您对准品类——您主要想看哪类包：双肩包、女包、旅行包，还是其他类型？告诉我，我给您发最合适的。';
    const askEs=category?'¡Buena elección! Los '+catName+' son una de nuestras líneas más fuertes. ¿Cuántas piezas estás pensando para el primer pedido y es para tienda física, tienda online o mayorista? Te oriento desde ahí.':'¡Claro, con gusto! ¿Qué tipo de bolsos buscas principalmente: mochilas, bolsos de mano, bolsos de viaje u otro tipo? Dime y te envío los modelos adecuados.';
    const askAr=category?'اختيار ممتاز! '+catName+' من أقوى خطوطنا. كم قطعة تفكر للطلب الأول، وهل هو لمتجر أو متجر إلكتروني أو تجارة جملة؟ ومن هناك أساعدك.':'بكل سرور! ما نوع الحقائب التي تبحث عنها بشكل أساسي: حقائب ظهر، حقائب يد، حقائب سفر أم نوع آخر؟ أخبرني وسأرسل لك الموديلات المناسبة.';
    return t({t:({en:askEn,zh:askZh,es:askEs,ar:askAr})[lang]||askEn,zh:askZh});
  }
  const url=links.category(category);
  fact(reply('Great — here are our '+catName+' with real photos below.\n'+url+'\nHow many pieces are you thinking for the first order, and is it for a shop, online store, or wholesale? I’ll guide you from there.','这是我们的'+catName+'，下面有实拍图：\n'+url+'\n第一批大概想做多少件？是卖实体店、网店还是批发？我顺着帮你推荐。','Genial — aquí tienes nuestros '+catName+' con fotos reales abajo:\n'+url+'\n¿Cuántas piezas piensas para el primer pedido y es para tienda física, tienda online o mayorista? Te orientaré desde ahí.','رائع — إليك '+catName+' مع صور حقيقية بالأسفل:\n'+url+'\nكم قطعة تفكر للطلب الأول، وهل هو لمتجر أو متجر إلكتروني أو تجارة جملة؟ سأوجهك من هناك.'));
 }
 // v0.13.1：客户上一轮被问种类/款式，这一轮回答品类后，直接给对应分类链接+实拍说明+轻反问，避免模型复读旧问句。
 // v0.13.2：即使客户此前问过价格（quote.asked），只要上一轮要过图片/目录、这轮答了品类，也必须先发对应分类链接+实拍，不能只干问数量。
 if(policy&&policy.autoLink&&!selected&&category&&preferences.catalog!==false){
  const catName=category==='womens-bags'?"women's bags":String(category).replace(/-/g,' ');
  const catZh=category==='womens-bags'?'女包':catName;
  const url=links.category(category);
  const hasTote=/tote|托特/i.test(s),hasCross=/crossbody|sling|斜挎/i.test(s);
  const labelEn=hasTote&&hasCross?'totes and crossbody bags':hasTote?'totes':hasCross?'crossbody bags':'';
  const labelZh=hasTote&&hasCross?'托特包和斜挎包':hasTote?'托特包':hasCross?'斜挎包':'';
  const nums=[...s.matchAll(/(\d[\d,]*)\s*(?:pcs|pieces|units|件|个)/gi)].map(m=>Number(m[1].replace(/,/g,'')));
  const qy=Number(quote?.qty)||Number(quote?.tiers?.[0])||Number(info?.qty)||nums[0]||0;
  const each=Number(settings.moq_style??settings.moq)||30,total=Number(settings.moq_order)||300;
  if(qy>0&&qy<total){
    const perEach=/each|per\s+style|每款/i.test(s)||(hasTote&&hasCross);
    const qEn=qy+' pcs'+(perEach?' each':''), qZh=qy+' 件'+(perEach?'/款':'');
    const labelCap=labelEn?labelEn.charAt(0).toUpperCase()+labelEn.slice(1):'';
    return t(reply('Great choice!'+(labelEn?' '+labelCap+' are two of our most popular styles in '+catName:' We have '+catName+' in several styles')+', and real photos are below.\n'+url+'\nI noted '+qEn+'. Our order minimum is '+each+' pcs per style and '+total+' pcs per order, so we could add one more style or adjust the quantity to reach it. Would a mixed order work for you?','眼光真好！'+(labelZh?labelZh+'是我们'+catZh+'里很受欢迎的两类':'我们有多种'+catZh+'款式')+'，下面有实拍图：\n'+url+'\n已记下 '+qZh+'。我们每款起订 '+each+' 件、整单 '+total+' 件，可以再加一款或调整数量凑够整单，这样安排可以吗？','¡Buena elección!'+(labelEn?' Tenemos '+labelEn+' en '+catName:' Tenemos '+catName+' en varios estilos')+' y abajo tienes fotos reales.\n'+url+'\nAnoté '+qy+' piezas'+(perEach?' por modelo':'')+'. El mínimo es '+each+' por modelo y '+total+' por pedido, así que podemos añadir otro modelo o ajustar la cantidad. ¿Te serviría combinar modelos?','اختيار ممتاز!'+(labelEn?' لدينا '+labelEn+' ضمن '+catName:' لدينا '+catName+' بعدة موديلات')+'، والصور الحقيقية بالأسفل.\n'+url+'\nسجلت '+qy+' قطعة'+(perEach?' لكل موديل':'')+'. الحد الأدنى '+each+' قطعة لكل موديل و'+total+' قطعة للطلب، ويمكننا إضافة موديل آخر أو تعديل الكمية لإكمال الطلب. هل يناسبك الطلب المختلط؟'));
  }
  if(labelEn){
    return t(reply('Great choice! '+labelEn.charAt(0).toUpperCase()+labelEn.slice(1)+' are among our most popular '+catName+', and real photos are below.\n'+url+'\nHow many pieces are you thinking for the first order, and is it for a shop, online store, or wholesale?','眼光真好！'+labelZh+'是我们'+catZh+'里很受欢迎的款式，下面有实拍图：\n'+url+'\n第一批大概想做多少件？是卖实体店、网店还是批发？','¡Buena elección! '+labelEn+' están entre nuestros '+catName+' más populares y abajo tienes fotos reales.\n'+url+'\n¿Cuántas piezas piensas para el primer pedido y es para tienda física, tienda online o mayorista?','اختيار ممتاز! '+labelEn+' من أكثر موديلات '+catName+' رواجاً، والصور الحقيقية بالأسفل.\n'+url+'\nكم قطعة تفكر للطلب الأول، وهل هو لمتجر أو متجر إلكتروني أو تجارة جملة؟'));
  }
  return t(reply('Great choice! We have '+catName+' in several styles, and real photos are below.\n'+url+'\nHow many pieces are you thinking for the first order, and is it for a shop, online store, or wholesale? I’ll guide you from there.','眼光真好！'+catZh+'我们有很多款式，下面有实拍图：\n'+url+'\n第一批大概想做多少件？是卖实体店、网店还是批发？我顺着帮你推荐。','¡Buena elección! Tenemos '+catName+' en varios estilos y abajo tienes fotos reales.\n'+url+'\n¿Cuántas piezas piensas para el primer pedido y es para tienda física, tienda online o mayorista? Te orientaré desde ahí.','اختيار ممتاز! لدينا '+catName+' بعدة موديلات، والصور الحقيقية بالأسفل.\n'+url+'\nكم قطعة تفكر للطلب الأول، وهل هو لمتجر أو متجر إلكتروني أو تجارة جملة؟ سأوجهك من هناك.'));
 }
 // 模型回复为空/重复被替换成通用承接时，客户已报数量且有品类：确认数量 + 提 MOQ + 问是否混款，不复读“要多少件”也不急着盘问细分款式。
 if(genericFallback&&!quote.asked&&!selected&&category&&Number(info?.qty)>0){
  const qy=Number(info.qty)||0;
  const catName=category==='womens-bags'?"women's bags":String(category).replace(/-/g,' ');
  const catZh=category==='womens-bags'?'女包':catName;
  if(qy<total)return t(reply('Got it, '+qy+' pcs noted. Our order minimum is '+style+' pcs per style and '+total+' pcs per order, so we can mix styles to reach it. Would you like me to suggest a mixed selection, or would you rather adjust the quantity?','好的，'+qy+' 件已记下。我们每款起订 '+style+' 件、整单 '+total+' 件，可以混款凑够，这样安排可以吗？','Anoté '+qy+' piezas. El mínimo es '+style+' por modelo y '+total+' por pedido, así que podemos combinar modelos para llegar. ¿Te propongo una selección mixta o prefieres ajustar la cantidad?','سجلت '+qy+' قطعة. الحد الأدنى '+style+' قطعة لكل موديل و'+total+' قطعة للطلب، ويمكننا دمج الموديلات لإكمال الطلب. هل أقترح عليك تشكيلة مختلطة أم تفضل تعديل الكمية؟'));
  return t(reply('Got it, '+qy+' pcs noted! Our order minimum is '+style+' pcs per style and '+total+' pcs per order. Would you like me to suggest a mixed selection for this quantity?','好的，'+qy+' 件已记下！我们每款起订 '+style+' 件、整单 '+total+' 件，要我按这个数量帮你搭一组混款吗？','Anoté '+qy+' piezas. El mínimo es '+style+' por modelo y '+total+' por pedido. ¿Te propongo una selección mixta para esta cantidad?','سجلت '+qy+' قطعة! الحد الأدنى '+style+' قطعة لكل موديل و'+total+' قطعة للطلب. هل أقترح عليك تشكيلة مختلطة لهذه الكمية؟'));
 }
 if(facts.length){
  const result=finish();
  if(lang==='en'&&selected&&facts.length>1)result.reply.t=result.reply.t.replace('The catalog lists '+selected.sku+' at ','It weighs ');
  return result;
 }
 if(!quote.asked&&lang==='en'&&/(?:open|start|new).{0,18}(?:online store|e-commerce|webshop)/i.test(s))return t(reply('For a new store, I’d start with a small range built around one use. Are your customers buying for work, travel or everyday use?','新店可以先围绕一个使用场景选少量款式。你的顾客主要是通勤、旅行还是日常用？'));
 if(!quote.asked&&/poner (?:mi|nuestro) logo|imprimir (?:mi|nuestro) logo|طباعة شعاري/i.test(s))return t(reply('Which style would you like us to check for your logo?','想核对哪款的 Logo 工艺？','¿Para qué modelo quieres que revisemos las opciones de tu logo?','لأي موديل تريد التحقق من خيارات طباعة شعارك؟'));
 if(!quote.asked&&lang==='en'&&/too expensive|over (?:my|our) budget|supplier.{0,40}cheaper/i.test(s)){
  const q=info.qty>0?' for '+info.qty.toLocaleString('en-US')+' pieces':'';
  if(selected)return t(reply('For '+selected.sku+q+', I’d compare the same material and finish first. Does the other price include freight?','建议先按 '+selected.sku+' 的相同材质和工艺比较。对方报价含运费吗？'));
  if(/supplier/i.test(s))return t(reply('That gap is worth checking. Could you send the style or a photo so we can compare the same material and finish?','这个差价值得核对。可以发款号或图片吗？方便按相同材质和工艺比较。'));
  return t(reply('I hear you. What matters most to keep if we look at a lower-cost option — the material, the design or the logo?','理解。如果看成本更低的方案，最想保留的是材质、设计还是 Logo？'));
 }

 if(!quote.asked&&!askingMoq&&lang==='en'&&info.qty>0&&info.qty<total&&!info.sampleQty&&!info.forecastQty&&!info.styles&&/\b(?:can i order|buy|trial order|order just|only need)\b/i.test(s)){
  return t(reply(info.qty+' pieces is below our wholesale minimum. '+min.t+' You can mix styles within those minimums.',info.qty+' 件未达到批发门槛。'+min.zh+'在这两个门槛内可以混款。'));
 }
 if(lang==='en'&&!quote.asked&&!selected&&info.styles>0&&info.perStyle>=style&&info.qty>=total&&/\b(?:each|per style)\b/i.test(s)&&!/\b(?:logo|cost|payment|delivery)\b/i.test(s)){
  return t(reply(info.styles+' styles at '+info.perStyle+' pieces each comes to '+info.qty+' pieces. That mix works. Which styles are you considering?',info.styles+' 款，每款 '+info.perStyle+' 件，合计 '+info.qty+' 件。这个组合符合起订要求。你想看哪些款式？'));
 }
 if(!quote.asked&&lang==='en'&&/(?:\d+\s*%\s*off|discount).{0,28}(?:pay|today)|pay.{0,22}(?:discount|off\b)/i.test(s)){
  return t(reply('I can’t promise a discount for early payment. We can compare pricing on the same style and quantity.','不能承诺提前付款就有折扣。可以按相同款式和数量比较报价。'));
 }
 if(!quote.asked&&lang==='en'&&/(?:small|tight|limited|low)\s+budget/i.test(s)&&/(?:first|trial|shop|start)/i.test(s)&&!info.qty){
  return t(reply('For a first order, I’d keep the range focused so your budget isn’t spread too thin. '+min.t+' Which type of bag do your customers ask for most?','首单可先集中在一类产品，避免预算过于分散。'+min.zh+'你的客户最常问哪类包？'));
 }
 if(!quote.asked&&lang==='en'&&/\b(?:just|only)\s+(?:browsing|looking)\b/i.test(s)){
  return t(reply('Of course, take your time. If a style catches your eye, send it over and we can go from there.','没问题，慢慢看。看到感兴趣的款式，发来我们再聊。'));
 }
 if(!quote.asked&&lang==='en'&&/(?:lightweight|light).{0,25}(?:schoolchildren|schoolkids|children|kids)/i.test(s)){
  return t(reply('For schoolchildren, I’d check the bag weight and adjustability first. What age group is it for?','儿童书包可先看包重和肩带可调范围。面向哪个年龄段？'));
 }
 if(!quote.asked&&lang==='en'&&/(?:capacity|litres?|liters?|\b\d+\s*L\b)/i.test(s)){
  if(!selected)return t(reply('Which style do you mean? A product link or full model code will help.','你指哪一款？发商品链接或完整款号就可以。'));
  return t(reply('I don’t have a verified capacity for '+selected.sku+' yet. I’ll ask our team to check it.','这款 '+selected.sku+' 的容量还没有核实，我会请团队确认。'),'核实指定款实际容量 '+selected.sku);
 }
 if(!quote.asked&&lang==='en'&&/(?:can you|could you|do you).{0,20}(?:print|add|put|custom).{0,15}(?:my|our|own|custom)?\s*logo/i.test(s)){
  return t(reply('We can check logo options for the bag you choose. '+(selected?'I have '+selected.sku+' noted.':'Which style is it for?'),'可以按选定的包核对 Logo 方案。'+(selected?'款号按 '+selected.sku+' 记录。':'想做在哪一款？')));
 }
 if(!quote.asked&&lang==='en'&&/(?:what|which).{0,15}logo.{0,15}(?:file|format)|(?:what|which).{0,15}(?:file|format).{0,15}logo/i.test(s)){
  return t(reply('A vector file such as AI, EPS or PDF is a useful starting point. Our team will check it against the printing method.','AI、EPS、PDF 等矢量文件适合先供核对，团队会结合工艺检查。'));
 }
 if(lang==='en'&&!quote.asked&&!selected&&info.qty>0&&/can you do better|volume discount|better price/i.test(s)){
  return t(reply('At '+info.qty+' pieces, it makes sense to compare volume pricing on the same specification. Which style should we use?','可以按 '+info.qty+' 件，在同一规格下比较阶梯价格。按哪款核算？'));
 }
 if(!quote.asked&&!selected&&lang==='en'&&/new order.{0,55}\b(?:pieces|pcs) of \d{3,6}\b/i.test(s)){
  return t(reply('I’ve noted this as a separate order. Could you send the full model code or product link so we use the right style?','新订单单独记录。请发一下完整款号或商品链接，避免选错款。'));
 }
 if(!quote.asked&&/(?:custom|change|different).{0,15}colou?r|(?:定制|更换).{0,6}颜色/i.test(s))return t(reply('I can ask the team to check the colour option and any special minimum. '+(selected?'I have '+selected.sku+' noted.':'Which style is it for?'),'可以请团队核对配色可行性和特别起订要求。'+(selected?'款号按 '+selected.sku+' 记录。':'需要做在哪一款？'),'Puedo consultar el color y cualquier mínimo especial. '+(selected?'Anoto '+selected.sku+'.':'¿Para qué modelo?'),'سأطلب من الفريق التحقق من اللون وأي حد أدنى خاص. '+(selected?'الموديل '+selected.sku+'.':'لأي موديل؟')),'核实定制配色和相应起订要求');
 if(!selected&&!quote.asked&&/(?:meant|model|style)\s+(?:the\s+)?\d{3,6}\b/i.test(s))return t(reply('Could you share the full model code or product link so I check the right style?','发一下完整款号或商品链接，我按准确款式核对。','¿Me pasas el código completo o el enlace del producto para comprobar el modelo correcto?','هل يمكنك إرسال رمز الموديل الكامل أو رابط المنتج للتأكد من الموديل الصحيح؟'));
 if(!quote.asked&&/(?:luggage shop|travel shop|旅行用品店)/i.test(s)&&/(?:what|carry|range|sell|产品|有哪些)/i.test(s)){
  return t(reply('Great — travel bags are one of our strongest lines! Are you mainly looking for weekend bags or everyday travel bags? Tell me a little about your customers and I’ll pick a few good options for you.','旅行包是我们很受欢迎的品类！您主要想看周末短途款，还是日常出行款？说说您的客群，我帮您挑几款合适的。','¡Genial! Las bolsas de viaje son una de nuestras líneas más fuertes. ¿Buscas bolsas de fin de semana o de uso diario? Cuéntame sobre tus clientes y te elijo buenas opciones.','رائع! حقائب السفر من أقوى خطوطنا. هل تبحث عن حقائب لعطلة قصيرة أم للاستخدام اليومي؟ أخبرني عن عملائك وسأختار لك خيارات مناسبة.'));
 }
 if(!quote.asked&&/(?:why (?:choose|buy from) you|comparing .{0,25}factor|为什么选你)/i.test(s))return t(reply('We can start with a clear specification and an itemized quote, with material, logo method and delivery terms written down. What matters most in your comparison?','可以先明确规格，再让团队列清材质、标志工艺和交付条款，逐项核价。你比较时最看重哪一点？','Podemos partir de una ficha clara y un presupuesto detallado con material, logo y entrega. ¿Qué pesa más en tu comparación?','يمكننا البدء بمواصفات واضحة وعرض مفصل للخامة والشعار وشروط التسليم. ما الأهم في مقارنتك؟'));
 if(!quote.asked&&/(?:waterproof|防水|impermeable|مقاوم للماء)/i.test(s))return t(reply('Water-resistant fabric and a fully waterproof bag are different. Is it for everyday splashes or sustained outdoor rain?','防泼水面料和整包防水是两回事。主要防日常溅水，还是长时间户外淋雨？','Una tela resistente al agua y una bolsa totalmente impermeable son distintas. ¿Es para salpicaduras o lluvia prolongada?','القماش المقاوم لرذاذ الماء يختلف عن حقيبة عازلة للماء بالكامل. هل الاستخدام للرذاذ اليومي أم المطر المستمر؟'));
 if(!quote.asked&&!selected&&!category&&/(?:show me blue|show.*blue|给我看蓝色)/i.test(s))return t(reply('Sure, blue. Which type of bag are you looking for?','好的，看蓝色。主要想找哪类包？','De acuerdo, azul. ¿Qué tipo de bolsa buscas?','حسنًا، اللون الأزرق. ما نوع الحقائب المطلوب؟'));
 if(!quote.asked&&/school shops|school store|校园店|学校商店/i.test(s))return t(reply('For school shops, I’d start with everyday backpacks and a separate children’s range if needed. What age group do you mainly sell to?','学校周边店可以先看日常双肩包，儿童款按客群另选。主要面向哪个年龄段？','Para tiendas escolares empezaría con mochilas de diario y una gama infantil si hace falta. ¿A qué edades vendes principalmente?','لمتاجر المدارس أقترح البدء بحقائب الظهر اليومية وتخصيص مجموعة للأطفال عند الحاجة. ما الفئة العمرية الأساسية؟'));
 if(!quote.asked&&/corporate gift|business gift|企业礼品|商务礼品/i.test(s))return t(reply('For corporate gifts, I’d focus on the finish, logo placement and how the bag will be used. Is it mainly for daily work or travel?','企业礼品可以围绕做工、标志位置和使用场景选款。主要用于日常办公还是出行？','Para regalos de empresa miraría el acabado, la ubicación del logo y el uso. ¿Será para trabajo diario o viajes?','لهدايا الشركات نركز على التشطيب ومكان الشعار والاستخدام. هل هي للعمل اليومي أم السفر؟'));
 if(!quote.asked&&/laptop.*gym|gym.*laptop/i.test(s))return t(reply('I’d look for separate space for the laptop and clothes. What laptop size should we allow for?','可以优先考虑电脑和衣物分区的结构。需要放多大的电脑？','Buscaría espacios separados para el portátil y la ropa. ¿De qué tamaño es el portátil?','أقترح مساحة منفصلة للكمبيوتر والملابس. ما حجم الكمبيوتر المطلوب؟'));
 if(preferences.images!==false&&!quote.asked&&selected&&/(?:show me|mu[eé]strame|photos?|pics?|pictures?|product link|发图|看看|صور)/i.test(s)&&!/(?:no more|don't|do not|stop)/i.test(s)){
  const label=selected.sku+(hasCards?' 👇':'\n'+selected.url);
  return t(reply('Here’s '+label,'这款是 '+label,'Aquí tienes '+label,'تفضل '+label));
 }
 const catLabel=({laptop:'laptop bags',totes:'totes',crossbody:'crossbody bags',travel:'travel bags',backpacks:'backpacks','womens-bags':"women's bags",kids:'kids bags',school:'school bags',clutches:'clutches',mens:"men's bags",mummy:'mummy bags',chest:'chest bags'})[category]||String(category||'bags').replace(/-/g,' ');
 if(preferences.catalog!==false&&!quote.asked&&!selected&&category&&/(?:show me|collection|catalog|mochilas|backpacks|travel bags|给我看|目录)/i.test(s)&&!/(?:waterproof|recommend|suggest|students|for |with |price|how much|logo|only need|no more|not interested|stop|don.t)/i.test(s)&&!hasCards){
  return t(reply('Great choice — we have a strong range of '+catLabel+'! How many pieces are you thinking for the first order, and is it for a shop, online store, or wholesale?','眼光真好，我们的'+catLabel+'系列很丰富！第一批大概想做多少件？是卖实体店、网店还是批发？','¡Buena elección! Tenemos una buena gama de '+catLabel+'. ¿Cuántas piezas piensas para el primer pedido y es para tienda física, tienda online o mayorista?','اختيار ممتاز! لدينا تشكيلة قوية من '+catLabel+'. كم قطعة تفكر للطلب الأول، وهل هو لمتجر أو متجر إلكتروني أو تجارة جملة؟'));
 }
 if(/(?:precio.{0,15}(?:alto|caro)|السعر.{0,12}مرتفع)/i.test(s))return t(reply('I hear you. Are you comparing the same material and quantity?','我理解，比较的是相同材质和数量吗？','Entiendo. ¿Estás comparando el mismo material y la misma cantidad?','أتفهم ذلك. هل المقارنة لنفس الخامة والكمية؟'));
 return null;
}
