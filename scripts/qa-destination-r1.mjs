import assert from 'node:assert/strict';
import fs from 'node:fs';
import {customerDestination as resolve} from '../src/reception-destination.js';
let checks=0,seq=0;
const input=t=>({dir:'in',text:t,id:'synthetic-'+(++seq)});
const out=t=>({dir:'out',text:t});
const expect=(name,history,expected,saved={})=>{
 const got=resolve(history,saved);
 for(const [key,value]of Object.entries(expected))assert.equal(got[key],value,name+' '+key+' '+JSON.stringify(got));
 for(const item of Object.values(got.destination_evidence))assert.ok(item.quote.includes(item.value),name+' source');
 checks++;
};
expect('untrusted slots',[input('Quote 600 pcs please')],{address:'',zip:''},{address:'12 Fictional Road',zip:'10115'});
for(const text of ['MOQ is 300','I want 600 bags','My budget is 300','XINYUFEI-8622','600','Quote 600 EXW','500 units','Total 1000','Need 2026 pieces'])expect(text,[input(text)],{address:'',zip:''});
for(const [text,zip]of [['DDP Berlin 10115.','10115'],['Berlin 10115 Germany','10115'],['75800 Karachi Pakistan','75800'],['London SW1A 1AA','SW1A 1AA'],['Toronto M5V 2T6','M5V 2T6'],['DDP برلين ١٠١١٥','10115']]){
 const got=resolve([input(text)]);assert.ok(got.address,text);assert.equal(got.zip,zip,text);checks++;
}
expect('postal answer',[input('25 Example Road, Berlin'),out('What is the postal code?'),input('10115')],{address:'25 Example Road, Berlin',zip:'10115'});
expect('quantity answer',[out('How many pieces?'),input('10115')],{address:'',zip:''});
expect('model answer',[out('Which model number?'),input('8622')],{address:'',zip:''});
const old=resolve([input('DDP Berlin 10115')]);
expect('persist verified',[input('No logo')],{address:old.address,zip:'10115'},old);
expect('new inquiry resets',[input('New order, 300 totes')],{address:'',zip:''},old);
expect('city correction invalidates old',[input('Actually ship to Madrid instead.')],{address:'',zip:''},old);
expect('street correction clears postcode',[input('My new address is 26 Sample Road, Madrid')],{zip:''},old);
expect('postal correction preserves street',[input('The new postal code is 10117')],{address:old.address,zip:'10117'},old);
expect('label does not invent address',[input('postal code 10115')],{address:'',zip:'10115'});
expect('refusal is not address',[out('Your address please?'),input("I don't want to share it")],{address:'',zip:''});
for(const text of ['Send tomorrow','I will share later','Use the cheaper option','600 pcs no logo','Thanks very much','We need 300 backpacks']){
 expect('free text is not address '+text,[out('Your address please?'),input(text)],{address:'',zip:''});
}
const germany=resolve([input('600 pcs DDP Germany.')]);assert.equal(germany.destination_evidence.country.value,'Germany');checks++;
expect('country is not city with postal',[input('DDP Germany 10115')],{address:'',zip:'10115'});
expect('country postal label',[out('Country?'),input('Germany'),out('Postal code?'),input('10115')],{address:'',zip:'10115'});
fs.writeFileSync('logs/qa-destination-r1.json',JSON.stringify({checks,passed:checks},null,2));console.log('DESTINATION PASS '+checks);
