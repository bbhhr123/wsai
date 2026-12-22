import fs from 'node:fs';
import crypto from 'node:crypto';
const html='public/index.html';
let text=fs.readFileSync(html,'utf8');
const assets=['style.css','trade.css','workbench.css','trade.js','reception.js','app.js','workbench.js'];
for(const asset of assets){
 const version=crypto.createHash('sha256').update(fs.readFileSync('public/'+asset,'utf8').replaceAll('\r\n','\n')).digest('hex').slice(0,16);
 const pattern=new RegExp('/'+asset.replaceAll('.','\\.')+'\\?v=[^"\\s]+','g');
 if(!pattern.test(text))throw Error('Missing asset '+asset);
 text=text.replace(pattern,'/'+asset+'?v='+version);
}
fs.writeFileSync(html,text);
console.log('Updated content versions for '+assets.length+' assets');
