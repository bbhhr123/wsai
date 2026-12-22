import {compactHistory} from '../src/sales-history.js';
import assert from 'node:assert/strict';
let checks=0;
const check=(ok,why)=>{assert.ok(ok,why);checks++};
const buyer=(text,extra={})=>({dir:'in',sender:'customer',jid:'test',text,...extra});
const us=(text,extra={})=>({dir:'out',sender:'ai',jid:'test',text,...extra});
const log=compactHistory([
  buyer('Secret purchase'),us('New order'),buyer('another order: 500 pcs',{id:'a'}),
  buyer('foreign',{jid:'other'}),buyer('deleted',{deleted:1}),us('sys',{sender:'sys'}),
  us('failed',{ack:-1}),buyer(''),buyer('',{type:'image',id:'b'}),
  us('Product A',{sender:'human',reply_to:'{"id":"b","text":"fake"}'}),
  buyer('What do you stock?',{reply_to:'{oops'}),us('We offer several options'),
  buyer('Show me more',{reply_to:{id:'a'}}),
],{jid:'test'});
check(!/Secret|foreign|deleted|sys|failed|fake|New order/.test(log),'private, deleted, and pre-inquiry text');
check(log.includes('我方人工 回复#3 Product A'),'human plus image reference');
check(log.includes('客户 回复#1 Show me more'),'reply pointer');
check(log.includes('[图片]')&&log.includes('我方AI'),'media and assistant');
const secrets=compactHistory([buyer('IBAN GB82 WEST 1234 5698 7654 32\nSWIFT DEUTDEFF OTP 451209 CVV: 348'),
  buyer('Card 4111 1111 1111 1111 Phone +1 (123) 456 7890 a@example.invalid'),
  buyer('验证码 ９３６５. رقم ٠١٢٣٤٥٦٧٨٩'),
  buyer('https://orientcarry.com/en/p/abc?private=99 https://other.invalid/test'),
  buyer('Order 500 pcs XINYUFEI-8622')]);
check(!/WEST|DEUT|451209|348|4111|123|7890|example|9365|0123|private|invalid/.test(secrets),'payment and personal details');
check(secrets.includes('500 pcs XINYUFEI-8622')&&secrets.includes('/en/p/abc'),'quantity and product link');
check(!compactHistory([buyer('secret'),buyer('替换订单')],{isNewInquiry:t=>t==='替换订单'}).includes('secret'),'explicit boundary callback');
check(!compactHistory([buyer('other')],{jid:'me'}),'reject different customer');
check(!compactHistory([buyer('hidden',{ack:1}),buyer('nuevo pedido')]).includes('hidden'),'Spanish boundary');
check(!compactHistory([buyer('hidden'),buyer('طلب جديد')]).includes('hidden'),'Arabic boundary');
check(!compactHistory([buyer('too old'),...Array.from({length:240},()=>buyer('ok'))]).includes('too old'),'window');
check(compactHistory([buyer('ok'),buyer('ok')]).split('\n').length===1,'dedup');
const scenarios=[
 'I want to create my own brand', 'Our online shop sells to commuters',
 'Our budget is really tight', 'Please use CIF Hamburg',
 'I need 3000 pieces', 'Use model XINYUFEI-8622', 'Do not send any photos',
 '我们准备做自己的品牌','Tenemos una tienda en Madrid','أريد بناء علامة تجارية',
];
const start=performance.now();
for(const need of scenarios){
  const history=[buyer(need),...Array.from({length:237},(_,i)=>
    (i%2?us:buyer)('Discussing detail '+i+' '+('ordinary information '.repeat(6)))),
    buyer('Actually 450 pcs instead'),buyer('What products do you have?')];
  const copy=JSON.stringify(history);
  for(const maxChars of [0,9,25,64,200,900,1800,3500,6000]){
    const out=compactHistory(history,{maxChars});
    check(out.length<=maxChars,'budget '+maxChars);
    if(maxChars>=200)check(out.endsWith('What products do you have?'),'latest');
    if(maxChars>=1800)check(out.includes(need)&&out.includes('Actually 450 pcs instead'),'early fact and correction '+need);
    const numbers=out.split('\n').filter(Boolean).map(line=>Number(line.match(/^#(\d+)/)[1]));
    check(numbers.every((id,i)=>i===0||id>numbers[i-1]),'chronology');
  }
  check(JSON.stringify(history)===copy,'does not mutate input');
}
const long=compactHistory([buyer('Start '+'🧳'.repeat(6000)+' final change')]);
check(long.length<=6000&&long.endsWith('final change')&&long.includes('Start')&&long.isWellFormed(),'long Unicode head/tail');
console.log(JSON.stringify({checks,scenarios:scenarios.length,elapsedMs:Math.round(performance.now()-start)}));
