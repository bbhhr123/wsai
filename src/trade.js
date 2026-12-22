import crypto from 'node:crypto';
export const currencyScale={USD:2,EUR:2,GBP:2,CNY:2,CAD:2,AUD:2,JPY:0,KRW:0,AED:2,SAR:2,INR:2,MXN:2,BRL:2};
const clean=(v,n=500)=>String(v??'').trim().slice(0,n);
function fail(s){throw new Error(s)}
export function moneyMinor(amount,currency='USD'){
 const scale=currencyScale[currency];if(scale===undefined)fail('不支持该币种');
 const m=String(amount??'').trim().match(/^(\d{1,12})(?:\.(\d+))?$/);
 if(!m||((m[2]||'').length>scale))fail('金额格式或币种小数位不正确');
 const n=Number(m[1])*10**scale+Number((m[2]||'').padEnd(scale,'0'));
 if(!Number.isSafeInteger(n)||n>1e13)fail('金额超出范围');return n;
}
export function createTrade(store,{getDoc,saveDoc,getContact=()=>null}={}){
 store.exec([
 'CREATE TABLE IF NOT EXISTS trade_orders(id INTEGER PRIMARY KEY,number TEXT UNIQUE NOT NULL,pi_id INTEGER UNIQUE NOT NULL,customer_jid TEXT NOT NULL DEFAULT "",customer_name TEXT NOT NULL,currency TEXT NOT NULL,total_minor INTEGER NOT NULL CHECK(total_minor>0),snapshot TEXT NOT NULL,status TEXT NOT NULL DEFAULT "confirmed",due_date TEXT NOT NULL DEFAULT "",owner TEXT NOT NULL DEFAULT "",notes TEXT NOT NULL DEFAULT "",revision INTEGER NOT NULL DEFAULT 1,created_ts INTEGER NOT NULL,updated_ts INTEGER NOT NULL)',
 'CREATE TABLE IF NOT EXISTS trade_payments(id INTEGER PRIMARY KEY,order_id INTEGER NOT NULL,request_key TEXT UNIQUE NOT NULL,reference TEXT NOT NULL,amount_minor INTEGER NOT NULL CHECK(amount_minor<>0),currency TEXT NOT NULL,date TEXT NOT NULL,method TEXT NOT NULL DEFAULT "",reverses_id INTEGER UNIQUE,note TEXT NOT NULL DEFAULT "",created_ts INTEGER NOT NULL)',
 'CREATE UNIQUE INDEX IF NOT EXISTS trade_receipt_ref ON trade_payments(order_id,reference) WHERE reverses_id IS NULL',
 'CREATE TABLE IF NOT EXISTS trade_suppliers(id INTEGER PRIMARY KEY,name TEXT NOT NULL UNIQUE,contact TEXT NOT NULL DEFAULT "",notes TEXT NOT NULL DEFAULT "",created_ts INTEGER NOT NULL)',
 'CREATE TABLE IF NOT EXISTS trade_purchases(id INTEGER PRIMARY KEY,order_id INTEGER NOT NULL,supplier_id INTEGER NOT NULL,request_key TEXT UNIQUE NOT NULL,reference TEXT NOT NULL,currency TEXT NOT NULL,total_minor INTEGER NOT NULL CHECK(total_minor>0),status TEXT NOT NULL DEFAULT "placed",due_date TEXT NOT NULL DEFAULT "",notes TEXT NOT NULL DEFAULT "",created_ts INTEGER NOT NULL)',
 'CREATE UNIQUE INDEX IF NOT EXISTS trade_purchase_ref ON trade_purchases(order_id,reference)',
 'CREATE TABLE IF NOT EXISTS trade_qc(id INTEGER PRIMARY KEY,order_id INTEGER NOT NULL,result TEXT NOT NULL,report TEXT NOT NULL,inspector TEXT NOT NULL,created_ts INTEGER NOT NULL)',
 'CREATE TABLE IF NOT EXISTS trade_shipments(id INTEGER PRIMARY KEY,order_id INTEGER NOT NULL,request_key TEXT UNIQUE NOT NULL,carrier TEXT NOT NULL,tracking TEXT NOT NULL UNIQUE,items_json TEXT NOT NULL,cartons INTEGER NOT NULL,gross_kg TEXT NOT NULL DEFAULT "",destination TEXT NOT NULL,status TEXT NOT NULL DEFAULT "shipped",notes TEXT NOT NULL DEFAULT "",created_ts INTEGER NOT NULL,delivered_ts INTEGER NOT NULL DEFAULT 0)',
 'CREATE TABLE IF NOT EXISTS trade_tasks(id INTEGER PRIMARY KEY,order_id INTEGER,customer_jid TEXT NOT NULL DEFAULT "",title TEXT NOT NULL,due_date TEXT NOT NULL,owner TEXT NOT NULL DEFAULT "",status TEXT NOT NULL DEFAULT "open",note TEXT NOT NULL DEFAULT "",created_ts INTEGER NOT NULL,updated_ts INTEGER NOT NULL)',
 'CREATE TABLE IF NOT EXISTS trade_tickets(id INTEGER PRIMARY KEY,order_id INTEGER NOT NULL,title TEXT NOT NULL,detail TEXT NOT NULL,status TEXT NOT NULL DEFAULT "open",resolution TEXT NOT NULL DEFAULT "",created_ts INTEGER NOT NULL,updated_ts INTEGER NOT NULL)',
 'CREATE TABLE IF NOT EXISTS trade_audit(id INTEGER PRIMARY KEY,order_id INTEGER,action TEXT NOT NULL,detail TEXT NOT NULL,created_ts INTEGER NOT NULL)',
 'CREATE TABLE IF NOT EXISTS trade_conversions(quotation_id INTEGER PRIMARY KEY,pi_id INTEGER UNIQUE NOT NULL,created_ts INTEGER NOT NULL)',
 'CREATE TABLE IF NOT EXISTS trade_disbursements(id INTEGER PRIMARY KEY,order_id INTEGER NOT NULL,purchase_id INTEGER NOT NULL,request_key TEXT UNIQUE NOT NULL,reference TEXT NOT NULL,amount_minor INTEGER NOT NULL CHECK(amount_minor<>0),currency TEXT NOT NULL,date TEXT NOT NULL,reverses_id INTEGER UNIQUE,note TEXT NOT NULL,created_ts INTEGER NOT NULL)',
 'CREATE UNIQUE INDEX IF NOT EXISTS trade_disbursement_ref ON trade_disbursements(purchase_id,reference) WHERE reverses_id IS NULL',
 ...['payments','purchases','qc','shipments','tasks','tickets','audit','disbursements'].map(t=>'CREATE INDEX IF NOT EXISTS trade_'+t+'_order_id ON trade_'+t+'(order_id,id)'),
 'CREATE INDEX IF NOT EXISTS trade_tasks_customer ON trade_tasks(customer_jid,status)',
 "CREATE INDEX IF NOT EXISTS trade_open_ticket ON trade_tickets(updated_ts DESC,id DESC) WHERE status<>'resolved'",
 'CREATE INDEX IF NOT EXISTS trade_order_status ON trade_orders(status,updated_ts)',
 'CREATE INDEX IF NOT EXISTS trade_tasks_due ON trade_tasks(status,due_date)',
 "CREATE TRIGGER IF NOT EXISTS trade_doc_delete BEFORE DELETE ON docs WHEN EXISTS(SELECT 1 FROM trade_orders WHERE pi_id=OLD.id) OR EXISTS(SELECT 1 FROM trade_conversions WHERE quotation_id=OLD.id OR pi_id=OLD.id) BEGIN SELECT RAISE(ABORT,'单据已被后续业务引用，不能删除'); END",
 "CREATE TRIGGER IF NOT EXISTS trade_doc_update BEFORE UPDATE ON docs WHEN EXISTS(SELECT 1 FROM trade_orders WHERE pi_id=OLD.id) OR EXISTS(SELECT 1 FROM trade_conversions WHERE quotation_id=OLD.id) BEGIN SELECT RAISE(ABORT,'单据已被后续业务引用，请另建修订版'); END"
 ].join(';\n')+';');
 const one=(sql,...p)=>store.prepare(sql).get(...p),all=(sql,...p)=>store.prepare(sql).all(...p);
 const run=(sql,...p)=>store.prepare(sql).run(...p),now=()=>Date.now();
 const log=(id,action,detail)=>{
  run('INSERT INTO trade_audit(order_id,action,detail,created_ts) VALUES(?,?,?,?)',id||null,action,JSON.stringify(detail),now());
  if(id)run('UPDATE trade_orders SET revision=revision+1,updated_ts=? WHERE id=?',now(),id);
 };
 const required=(v,label,n=500)=>{const s=clean(v,n);if(!s)fail('请填写'+label);return s};
 const date=(v,must=false)=>{const s=String(v??'').trim();if(!s&&!must)return '';if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s)fail('日期不正确');return s};
 const repeat=(table,key,orderId,expected)=>{
  const k=required(key,'操作编号',120);if(k!==key||k.startsWith('reverse-'))fail('操作编号不正确');const existing=one('SELECT * FROM '+table+' WHERE request_key=?',k);
  if(existing&&existing.order_id!==Number(orderId))fail('操作编号已用于另一订单');
  if(existing&&Object.entries(expected).some(([k,v])=>existing[k]!==v))fail('同一操作编号的内容已改变，请刷新核对原记录');
  return existing;
 };
 function order(id){
  const r=one('SELECT * FROM trade_orders WHERE id=?',Number(id));if(!r)fail('订单不存在');
  const received=one('SELECT COALESCE(SUM(amount_minor),0) n FROM trade_payments WHERE order_id=?',r.id).n;
  return {...r,snapshot:JSON.parse(r.snapshot),received_minor:received,balance_minor:r.total_minor-received};
 }
 const active=id=>{const o=order(id);if(['cancelled','completed'].includes(o.status))fail('该订单已结束');return o};
 const result=r=>Number(r.lastInsertRowid);
 function bundle(id){
  const o=order(id);
  for(const [k,t]of Object.entries({payments:'trade_payments',disbursements:'trade_disbursements',purchases:'trade_purchases',qc:'trade_qc',shipments:'trade_shipments',tasks:'trade_tasks',tickets:'trade_tickets',audit:'trade_audit'}))o[k]=all('SELECT * FROM '+t+' WHERE order_id=? ORDER BY id DESC',o.id);
  const paid=new Map();
  for(const p of o.disbursements)paid.set(p.purchase_id,(paid.get(p.purchase_id)||0)+p.amount_minor);
  for(const p of o.purchases){
   p.paid_minor=paid.get(p.id)||0;
   p.payable_minor=p.status==='cancelled'?0:p.total_minor-p.paid_minor;
  }
  o.shipments=o.shipments.map(s=>({...s,items:JSON.parse(s.items_json)}));
  o.suppliers=all('SELECT * FROM trade_suppliers ORDER BY name');return o;
 }
 const transact=fn=>(...args)=>store.transaction(()=>fn(...args)).immediate();
 const positive=(v,fallback,max)=>{if(v===undefined||v==='')return fallback;const n=Number(v);if(!Number.isSafeInteger(n)||n<1||n>max)fail('分页参数不正确');return n};
 const orderFilter=v=>{
  const q=clean(v.q,200),status=clean(v.status,20);
  if(status&&!['confirmed','production','ready','shipped','completed','cancelled'].includes(status))fail('业务阶段不正确');
  return {where:" WHERE (?='' OR instr(lower(o.number||' '||o.customer_name||' '||o.customer_jid),lower(?))>0) AND (?='' OR o.status=?)",args:[q,q,status,status]};
 };
 const summaries=(where,args,tail='')=>all("SELECT o.id,o.number,o.customer_jid,o.customer_name,o.currency,o.total_minor,o.status,o.due_date,o.owner,o.revision,o.updated_ts,COALESCE(p.received,0) received_minor,o.total_minor-COALESCE(p.received,0) balance_minor FROM trade_orders o LEFT JOIN (SELECT order_id,SUM(amount_minor) received FROM trade_payments GROUP BY order_id) p ON p.order_id=o.id"+where+" ORDER BY o.updated_ts DESC,o.id DESC"+tail,...args);
 return {
  bundle,
  availablePi(){
   return {docs:all("SELECT d.id,d.doc_no,d.customer_name,d.customer_company,d.currency,d.total FROM docs d WHERE d.type='pi' AND d.status='confirmed' AND NOT EXISTS(SELECT 1 FROM trade_orders o WHERE o.pi_id=d.id) ORDER BY d.updated_ts DESC,d.id DESC")};
  },
  exportOrders(v={}){
   const f=orderFilter(v);return {orders:summaries(f.where,f.args)};
  },
  list(v={}){
   const size=positive(v.pageSize,50,100),f=orderFilter(v),pagination={};
   const page=(name,total)=>{
    const pages=Math.max(1,Math.ceil(total/size)),p=Math.min(positive(v[name+'Page'],1,1e9),pages);
    pagination[name]={page:p,pages,total,pageSize:size};return (p-1)*size;
   };
   const orderCount=one('SELECT COUNT(*) n FROM trade_orders o'+f.where,...f.args).n;
   const taskCount=one("SELECT COUNT(*) n FROM trade_tasks WHERE status='open'").n;
   const ticketCount=one("SELECT COUNT(*) n FROM trade_tickets WHERE status<>'resolved'").n;
   const orders=summaries(f.where,[...f.args,size,page('orders',orderCount)],' LIMIT ? OFFSET ?');
   const tasks=all("SELECT * FROM trade_tasks WHERE status='open' ORDER BY due_date,id LIMIT ? OFFSET ?",size,page('tasks',taskCount));
   const tickets=all("SELECT * FROM trade_tickets WHERE status<>'resolved' ORDER BY updated_ts DESC,id DESC LIMIT ? OFFSET ?",size,page('tickets',ticketCount));
   const totals={};
   for(const t of all("SELECT o.currency,COUNT(*) orders,SUM(o.total_minor) sales,SUM(COALESCE(p.received,0)) received,SUM(o.total_minor-COALESCE(p.received,0)) outstanding FROM trade_orders o LEFT JOIN (SELECT order_id,SUM(amount_minor) received FROM trade_payments GROUP BY order_id) p ON p.order_id=o.id WHERE o.status<>'cancelled' GROUP BY o.currency")) {const {currency,...v}=t;totals[currency]=v}
   const costs=all("SELECT p.currency,SUM(p.total_minor) cost,SUM(COALESCE(x.paid,0)) paid,SUM(p.total_minor-COALESCE(x.paid,0)) payable FROM trade_purchases p LEFT JOIN (SELECT purchase_id,SUM(amount_minor) paid FROM trade_disbursements GROUP BY purchase_id) x ON x.purchase_id=p.id JOIN trade_orders o ON o.id=p.order_id WHERE p.status<>'cancelled' AND o.status<>'cancelled' GROUP BY p.currency");
   const counts={orders:one('SELECT COUNT(*) n FROM trade_orders').n,tasks:one("SELECT COUNT(*) n FROM trade_tasks WHERE status='open'").n,tickets:one("SELECT COUNT(*) n FROM trade_tickets WHERE status<>'resolved'").n};
   return {orders,totals,costs,counts,pagination,currencies:currencyScale,suppliers:all('SELECT * FROM trade_suppliers ORDER BY name'),tasks,tickets};
  },
  convert:transact(id=>{
   const old=one('SELECT pi_id FROM trade_conversions WHERE quotation_id=?',Number(id));if(old)return getDoc(old.pi_id);
   const d=getDoc(id);if(!d||d.type!=='quotation'||!['sent','confirmed'].includes(d.status))fail('请先保存并核准已发出的报价单');
   const pi=saveDoc({...d,id:0,type:'pi',status:'draft',freight_is_cny:false});
   if(pi.total!==d.total||pi.currency!==d.currency||JSON.stringify(pi.items)!==JSON.stringify(d.items))fail('转换后单据金额或商品发生变化，已撤销转换');
   run('INSERT INTO trade_conversions VALUES(?,?,?)',d.id,pi.id,now());log(null,'quotation_to_pi',{quotation:d.id,pi:pi.id});return pi;
  }),
  create:transact(v=>{
   const old=one('SELECT id FROM trade_orders WHERE pi_id=?',Number(v.pi_id));if(old)return bundle(old.id);
   const d=getDoc(v.pi_id);if(!d||d.type!=='pi'||d.status!=='confirmed')fail('请先确认形式发票 PI');
   if(!d.customer_name&&!d.customer_company)fail('PI 缺少客户');
   if(!d.items?.length||d.items.some(i=>!(Number(i.qty)>0)||!Number.isSafeInteger(Number(i.qty))||!(Number(i.price)>=0)))fail('PI 商品数量或单价无效');
   const scale=currencyScale[d.currency];if(scale===undefined)fail('暂不支持 PI 币种');
   const total=moneyMinor(String(d.total),d.currency);if(total<=0)fail('PI 总金额必须大于零');
   const number='SO-'+new Date().toISOString().slice(0,10).replaceAll('-','')+'-'+crypto.randomBytes(4).toString('hex').toUpperCase();
   const r=run('INSERT INTO trade_orders(number,pi_id,customer_jid,customer_name,currency,total_minor,snapshot,due_date,owner,notes,created_ts,updated_ts) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',number,d.id,d.customer_jid||'',d.customer_company||d.customer_name,d.currency,total,JSON.stringify(d),date(v.due_date),clean(v.owner,80),clean(v.notes,2000),now(),now());
   const oid=result(r);log(oid,'created',{pi_id:d.id,total_minor:total});return bundle(oid);
  }),
  update:transact((id,v)=>{
   const o=active(id);if(Number(v.revision)!==o.revision)fail('订单已更新，请刷新后重试');
   run('UPDATE trade_orders SET due_date=?,owner=?,notes=?,updated_ts=? WHERE id=?',date(v.due_date),clean(v.owner,80),clean(v.notes,2000),now(),o.id);
   log(o.id,'updated',{due_date:v.due_date,owner:v.owner});return bundle(o.id);
  }),
  payment:transact((id,v)=>{
   if(repeat('trade_payments',v.request_key,id,{reference:required(v.reference,'流水号',150),amount_minor:moneyMinor(v.amount,v.currency),currency:v.currency,date:date(v.date,true),method:clean(v.method,80),note:clean(v.note,1000)}))return bundle(id);
   const o=active(id);if(v.currency!==o.currency)fail('收款币种须与订单一致，换汇请另行核账');
   const amount=moneyMinor(v.amount,o.currency);if(amount<=0||amount>o.balance_minor)fail('收款必须大于零且不超过应收余额');
   run('INSERT INTO trade_payments(order_id,request_key,reference,amount_minor,currency,date,method,note,created_ts) VALUES(?,?,?,?,?,?,?,?,?)',o.id,clean(v.request_key,120),required(v.reference,'流水号',150),amount,o.currency,date(v.date,true),clean(v.method,80),clean(v.note,1000),now());
   log(o.id,'payment',{amount_minor:amount,reference:v.reference});return bundle(o.id);
  }),
  reversePayment:transact((id,v)=>{
   const o=order(id);if(o.status==='cancelled')fail('订单已取消');
   if(one('SELECT 1 FROM trade_shipments WHERE order_id=?',o.id))fail('订单已有发货，冲正请先由负责人线下核账');
   const p=one('SELECT * FROM trade_payments WHERE id=? AND order_id=?',Number(v.payment_id),o.id);if(!p||p.amount_minor<=0)fail('原收款不存在');
   if(one('SELECT id FROM trade_payments WHERE reverses_id=?',p.id))return bundle(o.id);
   const note=required(v.note,'冲正原因',1000);
   run('INSERT INTO trade_payments(order_id,request_key,reference,amount_minor,currency,date,method,reverses_id,note,created_ts) VALUES(?,?,?,?,?,?,?,?,?,?)',o.id,'reverse-'+p.id,'冲正 '+p.reference,-p.amount_minor,p.currency,date(v.date,true),'reversal',p.id,note,now());
   log(o.id,'payment_reversed',{payment_id:p.id,note});return bundle(o.id);
  }),
  supplier:transact(v=>{
   const name=required(v.name,'供应商名称',150),id=result(run('INSERT INTO trade_suppliers(name,contact,notes,created_ts) VALUES(?,?,?,?)',name,clean(v.contact,300),clean(v.notes,1500),now()));
   log(null,'supplier_created',{id,name});return one('SELECT * FROM trade_suppliers WHERE id=?',id);
  }),
  purchase:transact((id,v)=>{
   if(repeat('trade_purchases',v.request_key,id,{supplier_id:Number(v.supplier_id),reference:required(v.reference,'采购单号',150),currency:v.currency,total_minor:moneyMinor(v.amount,v.currency),due_date:date(v.due_date),notes:required(v.notes,'采购商品及规格明细',2000)}))return bundle(id);
   const o=active(id);if(!['confirmed','production'].includes(o.status))fail('采购请在备货完成前登记');
   if(!one('SELECT id FROM trade_suppliers WHERE id=?',Number(v.supplier_id)))fail('供应商不存在');
   const amount=moneyMinor(v.amount,v.currency);if(amount<=0)fail('采购金额须大于零');
   run('INSERT INTO trade_purchases(order_id,supplier_id,request_key,reference,currency,total_minor,due_date,notes,created_ts) VALUES(?,?,?,?,?,?,?,?,?)',o.id,Number(v.supplier_id),clean(v.request_key,120),required(v.reference,'采购单号',150),v.currency,amount,date(v.due_date),required(v.notes,'采购商品及规格明细',2000),now());
   log(o.id,'purchase_created',{reference:v.reference,currency:v.currency,total_minor:amount});return bundle(o.id);
  }),
  disburse:transact((id,v)=>{
   const purchase_id=Number(v.purchase_id),reference=required(v.reference,'付款流水号',150);
   const entry={purchase_id,reference,currency:v.currency,amount_minor:moneyMinor(v.amount,v.currency),date:date(v.date,true),note:clean(v.note,1000)};
   if(repeat('trade_disbursements',v.request_key,id,entry))return bundle(id);
   const o=bundle(id),p=o.purchases.find(p=>p.id===purchase_id);
   if(!p||p.status==='cancelled'||o.status==='cancelled')fail('采购单无效或已取消');
   if(entry.currency!==p.currency||entry.amount_minor<=0||entry.amount_minor>p.payable_minor)fail('请核对采购币种和剩余应付金额');
   run('INSERT INTO trade_disbursements(order_id,purchase_id,request_key,reference,amount_minor,currency,date,note,created_ts) VALUES(?,?,?,?,?,?,?,?,?)',o.id,p.id,clean(v.request_key,120),reference,entry.amount_minor,p.currency,entry.date,entry.note,now());
   log(o.id,'disbursement',entry);return bundle(o.id);
  }),
  reverseDisbursement:transact((id,v)=>{
   const o=order(id),p=one('SELECT * FROM trade_disbursements WHERE id=? AND order_id=?',Number(v.disbursement_id),o.id);
   if(!p||p.amount_minor<=0)fail('找不到原采购付款');
   const note=required(v.note,'冲正原因',1000),day=date(v.date,true);
   const old=one('SELECT * FROM trade_disbursements WHERE reverses_id=?',p.id);
   if(old){
    if(old.note!==note||old.date!==day)fail('已冲正，请核对原记录');
    return bundle(o.id);
   }
   if(day<p.date)fail('冲正日期不能早于原付款日期');
   run('INSERT INTO trade_disbursements(order_id,purchase_id,request_key,reference,amount_minor,currency,date,reverses_id,note,created_ts) VALUES(?,?,?,?,?,?,?,?,?,?)',o.id,p.purchase_id,'reverse-'+p.id,'冲正 '+p.reference,-p.amount_minor,p.currency,day,p.id,note,now());
   log(o.id,'disbursement_reversed',{disbursement_id:p.id,note});return bundle(o.id);
  }),
  purchaseStatus:transact((id,v)=>{
   const o=active(id),p=one('SELECT * FROM trade_purchases WHERE id=? AND order_id=?',Number(v.purchase_id),o.id);
   if(!p||!['received','cancelled'].includes(v.status)||p.status!=='placed')fail('采购状态不允许修改');
   if(v.status==='cancelled'&&one('SELECT SUM(amount_minor) n FROM trade_disbursements WHERE purchase_id=?',p.id).n)fail('已有采购付款，取消前请先核账');
   const note=clean(v.note,1000);
   run('UPDATE trade_purchases SET status=? WHERE id=?',v.status,p.id);log(o.id,'purchase_status',{id:p.id,status:v.status,note});return bundle(o.id);
  }),
  qc:transact((id,v)=>{
   const o=active(id);if(!['production','ready'].includes(o.status))fail('请先进入生产阶段');
   if(!['pass','fail'].includes(v.result))fail('请选择质检结果');
   const report=required(v.report,'质检报告编号及结果摘要',2000),inspector=required(v.inspector,'验货负责人',80);
   run('INSERT INTO trade_qc(order_id,result,report,inspector,created_ts) VALUES(?,?,?,?,?)',o.id,v.result,report,inspector,now());
   if(o.status==='ready'&&v.result==='fail')run("UPDATE trade_orders SET status='production',updated_ts=? WHERE id=?",now(),o.id);
   log(o.id,'qc',{result:v.result,report,inspector});return bundle(o.id);
  }),
  transition:transact((id,v)=>{
   const o=active(id);if(Number(v.revision)!==o.revision)fail('订单已更新，请刷新');
   const next={confirmed:['production','cancelled'],production:['ready','cancelled'],ready:['cancelled'],shipped:['completed']}[o.status]||[];
   if(!next.includes(v.status))fail('不允许跳过业务阶段');
   if(v.status==='cancelled'&&(o.received_minor||one('SELECT 1 FROM trade_shipments WHERE order_id=?',o.id)||one("SELECT 1 FROM trade_purchases WHERE order_id=? AND status<>'cancelled'",o.id)))fail('请先核销收款及采购，已发货订单不可取消');
   if(v.status==='ready'){
    if(one('SELECT result FROM trade_qc WHERE order_id=? ORDER BY id DESC LIMIT 1',o.id)?.result!=='pass')fail('最新质检必须通过');
    if(one("SELECT 1 FROM trade_purchases WHERE order_id=? AND status='placed'",o.id))fail('仍有未到货采购');
   }
   if(v.status==='completed'){
    if(one("SELECT 1 FROM trade_shipments WHERE order_id=? AND status<>'delivered'",o.id))fail('还有未签收的发货');
    if(one("SELECT 1 FROM trade_tickets WHERE order_id=? AND status<>'resolved'",o.id))fail('还有未解决售后');
   }
   const reason=required(v.reason,'阶段变更说明',1000);
   run('UPDATE trade_orders SET status=?,updated_ts=? WHERE id=?',v.status,now(),o.id);
   log(o.id,'stage',{from:o.status,to:v.status,reason});return bundle(o.id);
  }),
  ship:transact((id,v)=>{
   if(repeat('trade_shipments',v.request_key,id,{carrier:required(v.carrier,'承运人',120),tracking:required(v.tracking,'运单号',200),items_json:JSON.stringify((v.items||[]).map(i=>({line:Number(i.line),qty:Number(i.qty)}))),cartons:Number(v.cartons),gross_kg:clean(v.gross_kg,20),destination:required(v.destination,'实际目的地',300),notes:clean(v.notes,1500)}))return bundle(id);
   const o=active(id);if(o.status!=='ready'||o.balance_minor!==0)fail('需备货完成且全款到账才能发货');
   if(one('SELECT result FROM trade_qc WHERE order_id=? ORDER BY id DESC LIMIT 1',o.id)?.result!=='pass')fail('最新质检须通过');
   if(one("SELECT 1 FROM trade_purchases WHERE order_id=? AND status='placed'",o.id))fail('仍有未到货采购');
   const entries=Array.isArray(v.items)?v.items.map(i=>({line:Number(i.line),qty:Number(i.qty)})):[];
   if(!entries.length||entries.length>1000)fail('请填写本次发货明细');
   const shipped={};for(const s of all('SELECT items_json FROM trade_shipments WHERE order_id=?',o.id))for(const i of JSON.parse(s.items_json))shipped[i.line]=(shipped[i.line]||0)+i.qty;
   const used=new Set();for(const i of entries){
    if(!Number.isSafeInteger(i.line)||!o.snapshot.items[i.line]||used.has(i.line)||!Number.isSafeInteger(i.qty)||i.qty<=0)fail('发货行号或数量不正确');
    used.add(i.line);shipped[i.line]=(shipped[i.line]||0)+i.qty;if(shipped[i.line]>Number(o.snapshot.items[i.line].qty))fail('发货数量超出订单');
   }
   const cartons=Number(v.cartons);if(!Number.isSafeInteger(cartons)||cartons<=0||cartons>1e6)fail('箱数须为正整数');
   const kg=clean(v.gross_kg,20);if(kg&&(!/^\d{1,7}(\.\d{1,3})?$/.test(kg)||Number(kg)<=0))fail('毛重格式不正确');
   run('INSERT INTO trade_shipments(order_id,request_key,carrier,tracking,items_json,cartons,gross_kg,destination,notes,created_ts) VALUES(?,?,?,?,?,?,?,?,?,?)',o.id,clean(v.request_key,120),required(v.carrier,'承运人',120),required(v.tracking,'运单号',200),JSON.stringify(entries),cartons,kg,required(v.destination,'实际目的地',300),clean(v.notes,1500),now());
   const complete=o.snapshot.items.every((i,n)=>(shipped[n]||0)===Number(i.qty));
   run('UPDATE trade_orders SET status=?,updated_ts=? WHERE id=?',complete?'shipped':'ready',now(),o.id);
   log(o.id,'shipment',{tracking:v.tracking,items:entries});return bundle(o.id);
  }),
  delivered:transact((id,v)=>{
   const o=order(id),s=one('SELECT * FROM trade_shipments WHERE id=? AND order_id=?',Number(v.shipment_id),o.id);if(!s)fail('运单不存在');
   const evidence=required(v.evidence,'签收记录',500);
   if(s.status==='delivered')return bundle(o.id);
   run("UPDATE trade_shipments SET status='delivered',delivered_ts=? WHERE id=?",now(),s.id);log(o.id,'delivered',{shipment_id:s.id,evidence});return bundle(o.id);
  }),
  task:transact(v=>{
   const title=required(v.title,'任务内容',300),due=date(v.due_date,true);if(v.order_id)order(v.order_id);
   if(v.order_id&&v.customer_jid&&order(v.order_id).customer_jid!==v.customer_jid)fail('订单和任务客户不一致');
   if(v.customer_jid&&!getContact(v.customer_jid))fail('客户不存在');
   const id=result(run('INSERT INTO trade_tasks(order_id,customer_jid,title,due_date,owner,note,created_ts,updated_ts) VALUES(?,?,?,?,?,?,?,?)',Number(v.order_id)||null,clean(v.customer_jid,120),title,due,clean(v.owner,80),clean(v.note,1500),now(),now()));
   log(Number(v.order_id)||null,'task_created',{id,title,due_date:due});return {id};
  }),
  taskDone:transact(id=>{
   const t=one('SELECT * FROM trade_tasks WHERE id=?',Number(id));if(!t)fail('任务不存在');
   if(t.status==='done')return {ok:true};
   run("UPDATE trade_tasks SET status='done',updated_ts=? WHERE id=?",now(),t.id);if(one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reception_alerts'")){
    const closed=run('DELETE FROM reception_alerts WHERE task_id=?',t.id);
    if(closed.changes)run("UPDATE contacts SET needs_human=0 WHERE jid=? AND status='ai' AND NOT EXISTS(SELECT 1 FROM reception_alerts WHERE customer_jid=?)",t.customer_jid,t.customer_jid);
   }
   log(t.order_id,'task_done',{id:t.id});return {ok:true};
  }),
  ticket:transact((id,v)=>{
   const o=order(id),t=result(run('INSERT INTO trade_tickets(order_id,title,detail,created_ts,updated_ts) VALUES(?,?,?,?,?)',o.id,required(v.title,'售后问题',200),required(v.detail,'问题及证据说明',3000),now(),now()));
   if(o.status==='completed')run("UPDATE trade_orders SET status='shipped' WHERE id=?",o.id);
   log(o.id,'aftercare_created',{ticket_id:t});return bundle(o.id);
  }),
  resolveTicket:transact((id,v)=>{
   const o=order(id),t=one('SELECT * FROM trade_tickets WHERE id=? AND order_id=?',Number(v.ticket_id),o.id);if(!t)fail('售后单不存在');
   if(t.status==='resolved'){if(t.resolution===clean(v.resolution,2000))return bundle(o.id);fail('已登记售后处理结果，不可覆盖')}
   const resolution=required(v.resolution,'处理结果，不代表自动退款',2000);
   run("UPDATE trade_tickets SET status='resolved',resolution=?,updated_ts=? WHERE id=?",resolution,now(),t.id);
   log(o.id,'aftercare_resolved',{ticket_id:t.id,resolution});return bundle(o.id);
  })
 };
}
