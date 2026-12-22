import {createTrade} from './trade.js';
import {printTrade} from './trade-print.js';
export function registerTrade(app,db){
 const service=createTrade(db.db,db);
 const handle=(fn)=>async c=>{
  try{
   const body=c.req.method==='GET'?{}:await c.req.json();
   if(!body||typeof body!=='object'||Array.isArray(body))throw Error('数据格式不正确');
   return c.json(fn(body,Number(c.req.param('id')),c.req.query()));
  }catch(e){
   const msg=String(e.message||'');
   return c.json({error:/UNIQUE constraint/i.test(msg)?'该编号已登记，请核对原记录':/[\u4e00-\u9fff]/.test(msg)?msg:'无法处理该操作，请检查数据后重试'},400);
  }
 };
 app.get('/api/trade',handle((b,id,q)=>service.list(q)));
 app.get('/api/trade/available-pi',handle(()=>service.availablePi()));
 app.get('/api/trade/export',handle((b,id,q)=>service.exportOrders(q)));
 app.get('/api/trade/orders/:id',handle((b,id)=>service.bundle(id)));
 app.get('/api/trade/orders/:id/print',c=>{
  try{return c.html(printTrade(service.bundle(Number(c.req.param('id'))),c.req.query('shipment')))}
  catch{return c.text('Order or shipment not found',404)}
 });
 app.post('/api/trade/convert/:id',handle((b,id)=>service.convert(id)));
 app.post('/api/trade/orders',handle(b=>service.create(b)));
 app.post('/api/trade/suppliers',handle(b=>service.supplier(b)));
 app.post('/api/trade/tasks',handle(b=>service.task(b)));
 app.post('/api/trade/tasks/:id/done',handle((b,id)=>service.taskDone(id)));
 for(const op of ['update','payment','reversePayment','purchase','purchaseStatus','disburse','reverseDisbursement','qc','transition','ship','delivered','ticket','resolveTicket']){
  app.post('/api/trade/orders/:id/'+op,handle((b,id)=>service[op](id,b)));
 }
 return service;
}
