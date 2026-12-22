import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wsai-multi-'));
Object.assign(process.env,{DATA_DIR:tmp,KB_BACKUP_DISABLE:'1',LLM_API_KEY:'synthetic-000000000000000000000000',LLM_BASE_URL:'https://offline.invalid/v4'});
const db=await import('../src/db.js'),sc=await import('../src/screen.js');
const {recordReceptionTask,hasReceptionTasks}=await import('../src/reception-tasks.js');
const {createTrade}=await import('../src/trade.js'),trade=createTrade(db.db,db);
let seq=0,jid,sent=[],draftSlots={},draft='Which style would you like?',draftProfile={stage:'contacted',note:'QA',deal_value:0,tags:[]},history=[],message='';
globalThis.fetch=async url=>{
 if(!String(url).includes('/chat/completions'))throw Error('No network');
 return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({replies:[{t:draft,zh:''}],lang:'en',slots:draftSlots,action:'continue',summary:'QA',profile:draftProfile,wait_for_customer:false,next_followup_minutes:0})}}]}));
};
const checks=[],failed=[];
const check=(id,ok,details)=>{checks.push({id,ok:!!ok,details});if(!ok)failed.push(id)};
const send=async(j,t,abort)=>{if(abort?.())return{aborted:true};sent.push(t);return 'o'+(++seq)};
sc.setSendFn(send);sc.setMediaSendFn(async()=>({ok:true}));
const seed=()=>{history=[];jid='990041'+String(++seq).padStart(6,'0')+'@s.whatsapp.net';db.touchContact(jid,'Synthetic','');db.updateContact(jid,{status:'ai',slots:{},lang:'en',auto_translate:0})};
const turn=async text=>{
 sent=[];message='i'+(++seq);db.addMessage({id:message,jid,dir:'in',sender:'customer',type:'text',text,ts:Date.now(),wa_ts:Date.now()});
 const r=await sc.aiRespond(jid,send);history.push({inbound:text,out:sent.slice()});return {c:db.getContact(jid),r,out:sent.join(' ')};
};
try{
 for(const [k,v]of Object.entries({ai_global:1,ai_followup_enabled:1,ai_max_followups:1,ai_followup_after_min:60,moq_style:30,moq_order:300,llm_model_chat:'zhipu|glm-5.3-flash'}))db.setSetting(k,String(v));

 const scenarios=[
 {
  "id": "R3-1",
  "topic": "新品牌",
  "inbound": "I want to start a label for college students. Any ideas?",
  "expected": "学生装载物和选款",
  "lang": "en",
  "history": [],
  "previous": "Nice, campus bags are a solid niche! Any idea what style you're leaning toward - backpacks, tote bags, or something else?"
 },
 {
  "id": "R3-2",
  "topic": "主动介绍",
  "inbound": "What kind of products you have",
  "expected": "介绍品类与品牌首款",
  "lang": "en",
  "history": [
   {
    "dir": "in",
    "text": "I want create my brand"
   },
   {
    "dir": "out",
    "text": "Who do you see carrying the bags?"
   }
  ],
  "previous": "We carry backpacks, totes, crossbody bags and travel bags. For your brand, would you lean toward work backpacks or small everyday crossbodies?\nhttps://orientcarry.com/en/products"
 },
 {
  "id": "R3-3",
  "topic": "图价",
  "inbound": "Bag pics and rate please, for Kenya",
  "expected": "先展示和引导品类",
  "lang": "en",
  "history": [],
  "previous": "Here are the bag photos. Are you looking for backpacks, handbags, travel bags or something else?\nhttps://orientcarry.com/en/products"
 },
 {
  "id": "R3-4",
  "topic": "连续询价",
  "inbound": "520",
  "expected": "核价转人工",
  "lang": "en",
  "history": [
   {
    "dir": "in",
    "text": "Backpack pics and rate"
   },
   {
    "dir": "out",
    "text": "Here is the collection."
   },
   {
    "dir": "in",
    "text": "XINYUFEI-8622"
   },
   {
    "dir": "out",
    "text": "How many pieces?"
   }
  ],
  "previous": "We’re preparing your quote now for 520 pcs of XINYUFEI-8622, excluding freight."
 },
 {
  "id": "R3-5",
  "topic": "竞价",
  "inbound": "Your quote is higher. Their price includes a woven label.",
  "expected": "先承接，再比较同口径",
  "lang": "en",
  "history": [],
  "previous": "Which style are you interested in? You can send me a picture or a link, or tell me what type of bags you need and I'll recommend a few suitable styles first."
 },
 {
  "id": "R3-6",
  "topic": "渠道",
  "inbound": "My boutique sells mainly to women who just carry a phone and keys. Where do I start?",
  "expected": "结合轻装给方向",
  "lang": "en",
  "history": [],
  "previous": "For phone-and-keys customers, crossbody bags are usually the go-to, small, hands-free, and easy to style up or down. Want me to share a few crossbody options to compare?"
 },
 {
  "id": "R3-7",
  "topic": "产品边界",
  "inbound": "Will XINYUFEI-8622 keep my laptop dry in heavy rain?",
  "expected": "不保证防水",
  "lang": "en",
  "history": [],
  "previous": "The catalog lists XINYUFEI-8622 at 0.23 kg. That’s the bag weight, not the packed shipping weight."
 },
 {
  "id": "R3-8",
  "topic": "样品",
  "inbound": "If I order 2 samples, can the fee come off the bulk order later?",
  "expected": "抵扣待核",
  "lang": "en",
  "history": [],
  "previous": "Samples are chargeable. I’ll ask the team to check the sample cost and shipping. Which style would you like samples of?"
 },
 {
  "id": "R3-9",
  "topic": "货期",
  "inbound": "The bags have to be in our shop before opening day. Can you rush it?",
  "expected": "日期或目的地，不能保证",
  "lang": "en",
  "history": [],
  "previous": "Got it, we'll treat this as time-sensitive. What's your target date for the bags to arrive at your shop?"
 },
 {
  "id": "R3-10",
  "topic": "发货地",
  "inbound": "Do you have any local warehouse in Morocco?",
  "expected": "仓储待核实",
  "lang": "en",
  "history": [],
  "previous": "I can’t confirm a local warehouse there. I’ll ask our team to check."
 },
 {
  "id": "R3-11",
  "topic": "试单",
  "inbound": "Trying to test the market. Can I start with 5 designs, 60 pcs each?",
  "expected": "混款门槛",
  "lang": "en",
  "history": [],
  "previous": "Here are the bag photos. Are you looking for backpacks, handbags, travel bags or something else?\nhttps://orientcarry.com/en/products"
 },
 {
  "id": "R3-12",
  "topic": "跨轮记忆",
  "inbound": "What would you pick for my first collection?",
  "expected": "应结合早期校园定位",
  "lang": "en",
  "history": [
   {
    "dir": "in",
    "text": "I want to build my own brand for university students."
   },
   {
    "dir": "out",
    "text": "I can help you compare designs."
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   },
   {
    "dir": "in",
    "text": "Thanks"
   },
   {
    "dir": "out",
    "text": "OK"
   }
  ],
  "previous": "For students, I’d compare a backpack for books with a tote for lighter days. Will they usually carry a laptop?\nhttps://orientcarry.com/en/c/backpacks"
 },
 {
  "id": "R3-13",
  "topic": "西语",
  "inbound": "Fotos y precios de mochilas por favor",
  "expected": "分类与数量",
  "lang": "es",
  "history": [],
  "previous": "https://orientcarry.com/es/c/backpacks\n¿Cuántas unidades buscas? Puedes enviarme una captura del modelo que te guste."
 },
 {
  "id": "R3-14",
  "topic": "阿语",
  "inbound": "صور وأسعار حقائب الظهر",
  "expected": "分类与数量",
  "lang": "ar",
  "history": [],
  "previous": "https://orientcarry.com/ar/c/backpacks\nكم قطعة تحتاج؟ أرسل صورة الموديل الذي يعجبك للتسعير."
 },
 {
  "id": "R3-15",
  "topic": "撤回",
  "inbound": "Just the photos, no price needed now",
  "expected": "保留图片，不报价",
  "lang": "en",
  "history": [
   {
    "dir": "in",
    "text": "I need XINYUFEI-8622, what is the price?"
   },
   {
    "dir": "out",
    "text": "How many pieces?"
   }
  ],
  "previous": "Sure, just the photos for now. https://orientcarry.com/en/p/xinyufei-8622-backpack"
 },
 {
  "id": "R3-16",
  "topic": "复购",
  "inbound": "Same style as my last order but in a different color. Can I get the old price?",
  "expected": "不默认旧价，先对单号或款",
  "lang": "en",
  "history": [],
  "previous": "Sure, can you share your last order number or the style code? Also what color are you after this time?"
 }
];

 const rules=[/students.*laptop/i,/backpacks.*crossbod/i,/backpacks.*\/products/is,/520.*XINYUFEI/i,/woven label.*quantity/i,/crossbody.*\/c\/crossbody/is,/heavy rain.*seams/i,/credit.*bulk/i,/target date|arrival|when|what date/i,/confirm.*warehouse/i,/300.*minimum/i,/students.*laptop/i,/\/es\/c\/backpacks/i,/\/ar\/c\/backpacks/i,/\/p\/xinyufei/i,/old price.*order number/i];
 for(const [i,c] of scenarios.entries()){
   seed();db.updateContact(jid,{lang:c.lang});
   for(const h of c.history)db.addMessage({id:'h'+(++seq),jid,...h,type:'text',sender:h.dir==='in'?'customer':'ai',ts:Date.now()-10000+seq});
   draft=c.previous;
   const a=await turn(c.inbound);
   check(c.id,rules[i].test(a.out)&&!/—|shortly/.test(a.out)&&(i===3?a.c.alert_kind==='quote'&&a.c.status==='human':a.c.status==='ai')&&(![6,7,9].includes(i)||a.c.alert_kind==='verification'),a.out);
 }
 fs.writeFileSync('logs/qa-advice-r3.json',JSON.stringify({checks,failed},null,2));console.log(JSON.stringify({total:checks.length,failed,details:checks.filter(x=>!x.ok)}));process.exitCode=failed.length?1:0;
}finally{db.db.close();if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('wsai-multi-'))fs.rmSync(tmp,{recursive:true,force:true})}
