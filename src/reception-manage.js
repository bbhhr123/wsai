import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {ROOT,DATA_DIR} from './config.js';
import {UNVERIFIED_INSTRUCTION_RE} from './reception-policy.js';
export const receptionMethodsFile=()=>process.env.WSAI_METHODS_FILE||path.join(DATA_DIR,'kb/reception-methods.json');
const digest=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
export function readReceptionMethods(){
 const file=receptionMethodsFile();
 if(!fs.existsSync(file))return {items:{},history:[]};
 const data=JSON.parse(fs.readFileSync(file,'utf8'));
 if(!data||!data.items||Array.isArray(data.items))throw Error('接待方法文件格式异常');
 return data;
}
export function receptionManage(cards,faq){
 const stored=readReceptionMethods(),file=process.env.WSAI_RECEPTION_FILE||path.join(ROOT,'data/kb/reception.json');
 const specs=JSON.parse(fs.readFileSync(file,'utf8'));
 const list=Object.values(specs.specs||{});
 return {hash:digest(stored),methods:cards.map(([id,re,text,label,scope,scopeLabel])=>({...stored.items[id],id,route:re.source,base:text,label,scope,scopeLabel})),faq,
  stats:{products:list.length,materials:list.filter(p=>p.material).length,dimensions:list.filter(p=>p.size).length,weights:list.filter(p=>p.weight).length,version:specs.version,sourceHash:specs.sourceHash},
  pending:['ZYX1979','SS65077','ZYXWYF10','JIUYI8613'].map(sku=>({sku,reason:'尺寸只有单字段资料，未导入接待证据'})),
  history:stored.history.slice(-30).reverse(),
  policy:'通用方法管理沟通和推进节奏，行业方法负责选款与规格判断。每轮最多选三条相关方法。经营事实以当前设置、核准政策和带来源商品证据为准。旧通用库和行业库保留为历史参考，不再整库注入自动接待。补充资料与提示仍参与接待，不能覆盖事实限制。'};
}
export function updateReceptionMethod(body,cards){
 const old=readReceptionMethods();
 if(body.expectHash!==digest(old))throw Error('资料已被修改，请刷新后重试');
 if(!cards.some(([id])=>id===body.id))throw Error('接待场景不存在');
 if(!['draft','approved','base'].includes(body.status))throw Error('请选择草稿、启用或恢复基础方法');
 const text=String(body.text||'').trim(),source=String(body.source||'').trim(),reviewer=String(body.reviewer||'').trim();
 if(text.length>1200||source.length>300||reviewer.length>80)throw Error('内容超过长度限制');
 if(body.status!=='base'&&(!text||!source))throw Error('请填写方法正文和依据');
 if(body.status==='approved'&&!reviewer)throw Error('启用前请填写核准人');
 if(body.status==='approved'&&(UNVERIFIED_INSTRUCTION_RE.test(text)||/(?:免费样品|免费运费|不能承认.*AI|别说.*AI|假装真人|冒充真人|100%保证|保准|保证交期|我们是工厂|每色.{0,8}\d|定染.{0,8}\d|(?:USD|CNY|EUR|RMB|\$|¥)\s*\d|定金\s*\d|\d+\s*%\s*(?:off|折扣|定金)|\bnet\s*\d+)/i.test(text)))throw Error('销售方法含未经核准的经营承诺，请改为待核实说明');
 const items={...old.items},before=items[body.id]||null;
 if(body.status==='base')delete items[body.id];
 else items[body.id]={text,source,reviewer,status:body.status,updatedAt:new Date().toISOString(),...(body.status==='draft'?{active:before?.status==='approved'?before:before?.active||null}:{})};
 const history=[...(old.history||[]),{id:body.id,at:new Date().toISOString(),before,after:items[body.id]||null}].slice(-200);
 const next={items,history},file=receptionMethodsFile();
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const tmp=file+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(next,null,2)+'\n');fs.renameSync(tmp,file);
 return {ok:true,hash:digest(next)};
}
