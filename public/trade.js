/* Isolated trade workspace. All entries are manual business records, never sent to customers automatically. */
window.TradeUI=(()=>{
 let api,toast,chat,el,data,selected=null,filter='',query='',pages={orders:1,tasks:1,tickets:1},requestSeq=0;
 const stages={confirmed:'已确认',production:'生产中',ready:'待发货',shipped:'已发货',completed:'已完成',cancelled:'已取消'};
 const h=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const today=()=>{const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')};
 const fmt=(n,c)=>c+' '+(Number(n)/10**(data?.currencies?.[c]??2)).toLocaleString('en-US',{minimumFractionDigits:data?.currencies?.[c]??2,maximumFractionDigits:data?.currencies?.[c]??2});
 const btn=(act,label,id='',extra='')=>'<button class="btn sm" data-tact="'+act+'" data-id="'+h(id)+'" '+extra+'>'+h(label)+'</button>';
 const title=s=>'<h3>'+h(s)+'</h3>';
 const empty=s=>'<div class="trade-empty">'+h(s)+'</div>';
 const table=(heads,rows)=>'<div class="trade-scroll"><table class="cust-table"><thead><tr>'+heads.map(s=>'<th>'+h(s)+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>';
 const cell=s=>'<td>'+s+'</td>';
 const row=arr=>'<tr>'+arr.map(cell).join('')+'</tr>';
 const currOpts=()=>Object.keys(data.currencies).map(c=>[c,c]);
 const dateInput=(name,label,value=today())=>({name,label,type:'date',value,required:true});
 const params=()=>new URLSearchParams({q:query,status:filter,ordersPage:pages.orders,tasksPage:pages.tasks,ticketsPage:pages.tickets}).toString();
 const pager=name=>{
  const p=data.pagination?.[name];if(!p||p.pages<=1)return '';
  return '<div class="trade-pagination" data-pager="'+name+'">'+btn('page','上一页',name+':'+(p.page-1),p.page<=1?'disabled':'')+'<span>第 '+p.page+' / '+p.pages+' 页，共 '+p.total+' 条</span>'+btn('page','下一页',name+':'+(p.page+1),p.page>=p.pages?'disabled':'')+'</div>';
 };
 async function load(){
  const seq=++requestSeq, fresh=await api('/api/trade?'+params());
  if(seq!==requestSeq)return;
  data=fresh;
  for(const k of Object.keys(pages))pages[k]=data.pagination?.[k]?.page||1;
  if(selected){const id=selected.id,detail=await api('/api/trade/orders/'+id);if(seq!==requestSeq||selected?.id!==id)return;selected=detail}
  render()
 }
 function render(){
  if(!data)return;
  el.innerHTML='<div class="trade-toolbar"><div><h2>外贸业务管理</h2><p class="muted">确认订单到交付，一处跟进。这里的操作均不会自动联系客户。</p></div><div>'+btn('reload','刷新')+btn('task','添加任务')+btn('supplier','添加供应商')+btn('new','从已确认 PI 建订单')+'</div></div>';
  if(selected){detail();return}
  if(data.counts)el.innerHTML+='<p class="trade-note">总计 '+h(data.counts.orders)+' 笔订单、'+h(data.counts.tasks)+' 条待办、'+h(data.counts.tickets)+' 条售后。搜索覆盖全部订单，汇总包含全部订单，导出包含全部匹配订单。</p>';
  const sums=Object.entries(data.totals).map(([c,t])=>'<article class="trade-stat"><small>'+h(c)+' · '+t.orders+' 笔订单</small><strong>'+fmt(t.outstanding,c)+'</strong><span>待收款</span><p>订单额 '+fmt(t.sales,c)+'<br>已收 '+fmt(t.received,c)+'</p></article>').join('');
  el.innerHTML+='<div class="trade-stats">'+(sums||'<article class="trade-stat"><strong>从第一笔订单开始</strong><p>先在形式发票中确认客户和金额，再建立订单。</p></article>')+'</div>';
  const tasks=data.tasks;
  el.innerHTML+='<div class="trade-alerts">'+title('待办任务 · '+data.counts.tasks)+(tasks.length?table(['任务','到期日','负责人','操作'],tasks.map(t=>row([h(t.title)+(t.note?'<details><summary>详情</summary><p class="trade-note">'+h(t.note)+'</p></details>':''),'<span class="'+(t.due_date<today()?'trade-late':'')+'">'+h(t.due_date)+'</span>',h(t.owner||'未分配'),(t.order_id?btn('open','查看订单',t.order_id):'')+(t.customer_jid?btn('chat','客户会话',t.customer_jid):'')+btn('taskDone','完成',t.id)])).join('')):empty('目前没有待办，可添加核价、回访或交付提醒。'))+pager('tasks')+'<p class="muted">完成任务不会交还 AI，也不会解除停联。核实后请在客户会话中回复。</p></div>';
  el.innerHTML+='<div class="trade-filters"><label>搜索订单或客户<input id="tradeSearch" type="search" value="'+h(query)+'" placeholder="输入订单号、客户名称"></label><label>业务阶段<select id="tradeStage"><option value="">全部阶段</option>'+Object.entries(stages).map(([s,l])=>'<option value="'+s+'" '+(s===filter?'selected':'')+'>'+l+'</option>').join('')+'</select></label>'+btn('csv','导出全部匹配订单')+'</div>';
  const list=data.orders;
  el.innerHTML+=table(['订单','客户','阶段','订单金额','待收款','交付日期','负责人',''],list.map(o=>row(['<b>'+h(o.number)+'</b>',h(o.customer_name),'<span class="trade-stage">'+h(stages[o.status])+'</span>',fmt(o.total_minor,o.currency),fmt(o.balance_minor,o.currency),'<span class="'+(o.due_date&&o.due_date<today()&&!['completed','cancelled','shipped'].includes(o.status)?'trade-late':'')+'">'+h(o.due_date||'待定')+'</span>',h(o.owner||'未分配'),btn('open','查看',o.id)])).join('')||'<tr><td colspan="8">'+empty('没有匹配订单。已发报价可一键生成 PI，确认后即可建订单。')+'</td></tr>')+pager('orders');
  el.innerHTML+=title('采购成本 · 按币种分别统计')+(data.costs.length?'<p>'+data.costs.map(c=>'采购 '+fmt(c.cost,c.currency)+' · 已付 '+fmt(c.paid,c.currency)+' · 待付 '+fmt(c.payable,c.currency)).join('　')+'</p><p class="muted">成本不做自动换汇，未计入运费、手续费等完整履约成本，不能直接视为净利润。</p>':empty('尚无采购成本记录'));
  if(data.suppliers.length)el.innerHTML+=title('供应商')+table(['名称','联系人','备注'],data.suppliers.map(s=>row([h(s.name),h(s.contact),h(s.notes)])).join(''));
  if(data.tickets.length)el.innerHTML+=title('待解决售后')+table(['问题','订单',''],data.tickets.map(t=>row([h(t.title),h(t.order_id),btn('open','处理',t.order_id)])).join(''))+pager('tickets');
 }
 function detail(){
  const o=selected,c=o.currency;
  el.innerHTML+=btn('back','← 返回订单列表')+'<div class="trade-detail-head"><div><h2>'+h(o.number)+'</h2><p>'+h(o.customer_name)+' · '+h(stages[o.status])+' · '+h(o.snapshot.incoterm)+' '+h(o.snapshot.port)+'</p></div><div>'+btn('edit','修改计划')+btn('print','打印订单',o.id)+(o.customer_jid?btn('chat','客户会话',o.customer_jid):'')+'</div></div>';
  const active=!['completed','cancelled'].includes(o.status);
  el.innerHTML+='<ol class="trade-steps">'+['confirmed','production','ready','shipped','completed'].map(s=>'<li class="'+(s===o.status?'active':'')+'">'+stages[s]+'</li>').join('')+'</ol>';
  el.innerHTML+='<div class="trade-stats">'+[['订单金额',o.total_minor],['已收款',o.received_minor],['待收款',o.balance_minor]].map(([l,n])=>'<article class="trade-stat"><small>'+l+'</small><strong>'+fmt(n,c)+'</strong></article>').join('')+'</div>';
  el.innerHTML+='<p>负责人 '+h(o.owner||'未分配')+'　交付日 '+h(o.due_date||'待定')+'</p><p class="trade-note">'+h(o.notes)+'</p>';
  const actions=[];
  if(o.status==='confirmed')actions.push(btn('transition','进入生产','production'));
  if(o.status==='production')actions.push(btn('qc','登记质检'),btn('transition','完成备货','ready'));
  if(o.status==='ready')actions.push(btn('qc','补充质检'),btn('ship','登记分批发货'));
  if(o.status==='shipped')actions.push(btn('transition','结束订单','completed'));
  if(active)actions.push(...(o.balance_minor>0?[btn('payment','登记收款')]:[]),...(['confirmed','production'].includes(o.status)?[btn('purchase','添加采购')]:[]),btn('task','添加订单任务'),...(!o.shipments.length?[btn('transition','取消订单','cancelled')]:[]));
  actions.push(btn('ticket','新增售后'));
  el.innerHTML+='<div class="trade-actions">'+actions.join('')+'</div><p class="muted">发货需最新质检通过、相关采购到货且全款到账。系统不自动收款、退款或查询物流。</p>';
  el.innerHTML+=title('订单商品')+table(['商品','规格','数量','单价'],o.snapshot.items.map(i=>row([h(i.desc),h(i.spec),h(i.qty)+' '+h(i.unit),h(c)+' '+h(i.price)])).join(''));
  el.innerHTML+=title('收款流水')+(o.payments.length?table(['日期','金额','方式','流水号',''],o.payments.map(p=>row([h(p.date),fmt(p.amount_minor,c),h(p.method),h(p.reference),active&&p.amount_minor>0&&!o.payments.some(x=>x.reverses_id===p.id)&&!o.shipments.length?btn('reversePayment','登记冲正',p.id):h(p.note)])).join('')):empty('尚未登记到账。请以银行实际到账为准。'));
  el.innerHTML+=title('采购')+(o.purchases.length?table(['采购单','供应商','金额','已付 / 待付','明细','状态',''],o.purchases.map(p=>row([h(p.reference),h(data.suppliers.find(s=>s.id===p.supplier_id)?.name),fmt(p.total_minor,p.currency),fmt(p.paid_minor,p.currency)+' / '+fmt(p.payable_minor,p.currency)+(p.payable_minor>0?btn('disburse','登记付款',p.id):''),h(p.notes),h({placed:'采购中',received:'已到货',cancelled:'已取消'}[p.status]),active&&p.status==='placed'?btn('purchaseReceived','标记到货',p.id)+btn('purchaseCancel','取消采购',p.id):''])).join('')):empty('按订单关联采购，可登记不同币种成本。'));
  el.innerHTML+=title('质检')+(o.qc.length?table(['结果','负责人','报告摘要'],o.qc.map(q=>row([q.result==='pass'?'通过':'未通过',h(q.inspector),h(q.report)])).join('')):empty('尚无质检记录。'));
  if(o.disbursements.length)el.innerHTML+=title('采购付款流水')+table(['采购单','日期','金额','流水号','备注',''],o.disbursements.map(p=>row([h(o.purchases.find(x=>x.id===p.purchase_id)?.reference),h(p.date),fmt(p.amount_minor,p.currency),h(p.reference),h(p.note),p.amount_minor>0&&!o.disbursements.some(x=>x.reverses_id===p.id)?btn('reverseDisbursement','冲正付款',p.id):''])).join(''));
  el.innerHTML+=title('发货与签收')+(o.shipments.length?table(['承运人','运单号','箱数 / 毛重','数量','目的地','状态',''],o.shipments.map(s=>row([h(s.carrier),h(s.tracking),h(s.cartons)+' / '+h(s.gross_kg||'未填')+' kg',h(s.items.reduce((n,i)=>n+i.qty,0)),h(s.destination),s.status==='delivered'?'已签收':'运输中',btn('packing','装箱单',s.id)+(s.status!=='delivered'?btn('delivered','登记签收',s.id):'')])).join('')):empty('可分多次发货，每次校验剩余数量。'));
  el.innerHTML+=title('售后')+(o.tickets.length?table(['问题','证据说明','处理',''],o.tickets.map(t=>row([h(t.title),h(t.detail),h(t.resolution||'待处理'),t.status!=='resolved'?btn('resolveTicket','登记结果',t.id):'已解决'])).join('')):empty('尚无售后问题。'));
  el.innerHTML+=title('任务')+(o.tasks.length?table(['任务','到期','状态',''],o.tasks.map(t=>row([h(t.title),h(t.due_date),h(t.status==='open'?'待办':'完成'),t.status==='open'?btn('taskDone','完成',t.id):''])).join('')):empty('可添加跟单、验货和回访任务。'));
  el.innerHTML+=title('操作记录')+'<ul class="trade-audit">'+o.audit.map(a=>'<li><time>'+h(new Date(a.created_ts).toLocaleString())+'</time> '+h(({created:'创建订单',updated:'修改计划',payment:'登记收款',payment_reversed:'收款冲正',purchase_created:'创建采购',purchase_status:'采购状态',disbursement:'采购付款',disbursement_reversed:'采购付款冲正',qc:'登记质检',stage:'变更阶段',shipment:'发货',delivered:'签收',aftercare_created:'新增售后',aftercare_resolved:'处理售后',task_created:'创建任务',task_done:'完成任务'})[a.action]||a.action)+'<details><summary>详情</summary><pre>'+h(JSON.stringify(JSON.parse(a.detail),null,2))+'</pre></details></li>').join('')+'</ul>';
 }
 function modal(heading,fields,submit,label='保存'){
  const dialog=document.createElement('dialog');dialog.className='trade-dialog';
  dialog.innerHTML='<form><div class="trade-dialog-head"><h2>'+h(heading)+'</h2><button type="button" class="icon-btn" aria-label="关闭">×</button></div><div class="trade-fields">'+fields.map(f=>{
   const attrs=' name="'+h(f.name)+'" '+(f.required?' required':'')+(f.readOnly?' readonly':'')+(f.min!==undefined?' min="'+h(f.min)+'"':'')+(f.max!==undefined?' max="'+h(f.max)+'"':'');
   return '<label>'+h(f.label)+(f.type==='select'?'<select'+attrs+'>'+f.options.map(([v,l])=>'<option value="'+h(v)+'" '+(String(f.value)===String(v)?'selected':'')+'>'+h(l)+'</option>').join('')+'</select>':f.type==='textarea'?'<textarea'+attrs+' maxlength="3000">'+h(f.value||'')+'</textarea>':'<input type="'+h(f.type||'text')+'"'+attrs+' value="'+h(f.value??'')+'" maxlength="2000">')+(f.hint?'<small class="muted">'+h(f.hint)+'</small>':'')+'</label>';
  }).join('')+'</div><p class="trade-error" role="alert"></p><div class="trade-dialog-foot"><button type="button" class="btn" data-cancel>取消</button><button type="submit" class="btn primary">'+h(label)+'</button></div></form>';
  document.body.append(dialog);
  const close=()=>{dialog.close();dialog.remove()};
  dialog.querySelector('.icon-btn').onclick=close;dialog.querySelector('[data-cancel]').onclick=close;dialog.addEventListener('cancel',e=>{e.preventDefault();close()});
  dialog.querySelector('form').onsubmit=async e=>{
   e.preventDefault();const b=dialog.querySelector('[type=submit]');if(b.disabled)return;b.disabled=true;
   const values=Object.fromEntries(new FormData(e.target));
   try{await submit(values)}catch(err){dialog.querySelector('.trade-error').textContent=err.message;b.disabled=false;return}
   close();
   try{await load();toast('已保存')}catch{el.innerHTML=empty('已经保存，列表刷新失败。请刷新查看，勿重复提交。')+btn('reload','刷新')}
  };
  dialog.showModal();dialog.querySelector('input,select,textarea')?.focus();
 }
 const field=(name,label,required=true,value='')=>({name,label,required,value});
 async function action(act,id){
  const o=selected;
  const post=(op,v)=>api('/api/trade/orders/'+o.id+'/'+op,{method:'POST',body:v});
  const keyed=()=>crypto.randomUUID();
  if(act==='reload'){await load();return}
   if(act==='page'){const [name,n]=id.split(':');if(!Object.hasOwn(pages,name))return;pages[name]=Number(n);await load();el.querySelector('[data-pager="'+name+'"]')?.previousElementSibling?.scrollIntoView({block:'start'});return}
  if(act==='back'){++requestSeq;selected=null;render();return}
  if(act==='open'){const seq=++requestSeq,detail=await api('/api/trade/orders/'+Number(id));if(seq!==requestSeq)return;selected=detail;render();el.scrollTop=0;return}
  if(act==='chat'){await chat(id);return}
  if(act==='print'||act==='packing'){window.open('/api/trade/orders/'+o.id+'/print'+(act==='packing'?'?shipment='+Number(id):''),'_blank','noopener');return}
  if(act==='csv'){
   const items=(await api('/api/trade/export?'+params())).orders;
   const quote=v=>'"'+String(v??'').replace(/^(?=\s*[=+\-@＝＋－＠]|[\t\r\n])/u,"'").replaceAll('"','""')+'"';
   const csv='\uFEFF'+[['订单','客户','阶段','币种','订单金额','已收','待收','交付日期','负责人'],...items.map(o=>[o.number,o.customer_name,stages[o.status],o.currency,(o.total_minor/10**data.currencies[o.currency]).toFixed(data.currencies[o.currency]),(o.received_minor/10**data.currencies[o.currency]).toFixed(data.currencies[o.currency]),(o.balance_minor/10**data.currencies[o.currency]).toFixed(data.currencies[o.currency]),o.due_date,o.owner])].map(r=>r.map(quote).join(',')).join('\r\n');
   const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='wsai-orders-'+today()+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return;
  }
  if(act==='new'){
   const docs=(await api('/api/trade/available-pi')).docs;
   if(!docs.length){toast('没有可建单的 PI。请先确认形式发票，已建单的 PI 不会重复列出。');return}
   modal('从 PI 建立订单',[{name:'pi_filter',label:'查找单号或客户',type:'search'},{name:'pi_id',label:'已确认形式发票',type:'select',options:[['','请选择已确认的 PI'],...docs.map(d=>[d.id,d.doc_no+' · '+(d.customer_company||d.customer_name)+' · '+d.currency+' '+d.total])],required:true},{...dateInput('due_date','计划交付日'),required:false},field('owner','负责人',false)],async v=>{selected=await api('/api/trade/orders',{method:'POST',body:v})});
   const filterInput=document.querySelector('.trade-dialog [name=pi_filter]'),selector=document.querySelector('.trade-dialog [name=pi_id]');
   const options=[...selector.options];filterInput.addEventListener('input',()=>{
    const q=filterInput.value.trim().toLowerCase();const matches=options.filter(o=>!o.value||o.textContent.toLowerCase().includes(q));
    selector.replaceChildren(...matches);selector.value='';selector.options[0].textContent=matches.length>1?'请选择已确认的 PI':'没有匹配的 PI';
   });return;
  }
  if(act==='task')return modal('添加任务',[field('title','要做什么'),dateInput('due_date','到期日'),field('owner','负责人',false),{name:'note',label:'补充说明',type:'textarea'}],v=>api('/api/trade/tasks',{method:'POST',body:{...v,order_id:o?.id||null}}));
  if(act==='taskDone'){await api('/api/trade/tasks/'+Number(id)+'/done',{method:'POST',body:{}});await load();toast('任务已完成。客户接待状态保持原样。');return}
  if(act==='supplier')return modal('添加供应商',[field('name','供应商名称'),field('contact','联系人 / 电话 / 邮箱',false),{name:'notes',label:'品类与备注',type:'textarea'}],v=>api('/api/trade/suppliers',{method:'POST',body:v}));
  if(act==='edit')return modal('修改跟单计划',[{...dateInput('due_date','交付日',o.due_date),required:false},field('owner','负责人',false,o.owner),{name:'notes',label:'订单备注',type:'textarea',value:o.notes}],v=>post('update',{...v,revision:o.revision}));
  if(act==='transition')return modal('变更为'+stages[id],[field('reason','变更说明')],v=>post('transition',{...v,status:id,revision:o.revision}),'确认变更');
  if(act==='disburse'){
   const p=o.purchases.find(x=>x.id===Number(id)),request_key=keyed();
   return modal('登记采购付款 · '+p.reference,[{...field('amount','实际付款金额（'+p.currency+'）'),hint:'剩余应付 '+fmt(p.payable_minor,p.currency)+'。仅记账，不会发起转账。'},field('reference','付款流水号'),dateInput('date','付款日期'),field('note','备注',false)],v=>post('disburse',{...v,currency:p.currency,purchase_id:p.id,request_key}));
  }
  if(act==='reverseDisbursement')return modal('冲正采购付款',[dateInput('date','冲正日期'),field('note','核账原因（仅修改账面记录）')],v=>post('reverseDisbursement',{...v,disbursement_id:Number(id)}),'确认冲正');
  if(act==='payment'){
   const request_key=keyed();return modal('登记实际到账',[{...field('amount','到账金额（'+o.currency+'）'),hint:'待收 '+fmt(o.balance_minor,o.currency)+'。以银行流水实际到账为准。'},field('reference','银行流水号 / 交易编号'),dateInput('date','到账日期'),field('method','收款方式',false),{name:'note',label:'备注',type:'textarea'}],v=>post('payment',{...v,currency:o.currency,request_key}));
  }
  if(act==='reversePayment')return modal('登记收款冲正',[dateInput('date','冲正日期'),field('note','冲正原因')],v=>post('reversePayment',{...v,payment_id:Number(id)}),'确认冲正');
  if(act==='purchase'){
   if(!data.suppliers.length){toast('请先添加供应商');return}
   const request_key=keyed();return modal('添加采购记录',[{name:'supplier_id',label:'供应商',type:'select',options:data.suppliers.map(s=>[s.id,s.name]),required:true},field('reference','采购单号'),{name:'currency',label:'成本币种',type:'select',value:'CNY',options:currOpts()},field('amount','采购金额'),{...dateInput('due_date','预计到货'),required:false},{name:'notes',label:'商品、规格和数量明细',type:'textarea',required:true}],v=>post('purchase',{...v,request_key}));
  }
  if(act==='purchaseReceived'||act==='purchaseCancel')return modal(act==='purchaseReceived'?'确认采购已到货':'取消采购',[{name:'check',label:'确认说明',required:true,hint:'请核对采购商品和数量后确认。'}],v=>post('purchaseStatus',{purchase_id:Number(id),status:act==='purchaseReceived'?'received':'cancelled',note:v.check}),'确认');
  if(act==='qc')return modal('登记质检',[{name:'result',label:'结果',type:'select',options:[['pass','通过'],['fail','未通过']]},field('inspector','验货负责人'),{name:'report',label:'报告编号及检查结果',type:'textarea',required:true}],v=>post('qc',v));
  if(act==='ship'){
   const request_key=keyed(),shipped={};for(const s of o.shipments)for(const i of s.items)shipped[i.line]=(shipped[i.line]||0)+i.qty;
   const items=o.snapshot.items.map((it,n)=>({n,it,remaining:Number(it.qty)-(shipped[n]||0)})).filter(i=>i.remaining>0);
   const fields=[field('carrier','承运人'),field('tracking','运单号'),{...field('cartons','本次总箱数'),type:'number',min:1},field('gross_kg','本次总毛重 kg',false),field('destination','实际目的地'),...items.map(i=>({name:'line_'+i.n,label:i.it.desc+'（剩余 '+i.remaining+' '+i.it.unit+'）',type:'number',min:0,max:i.remaining,value:i.remaining,required:true})),{name:'notes',label:'装箱及发货备注',type:'textarea'}];
   return modal('登记本次发货',fields,v=>post('ship',{...v,request_key,items:items.map(i=>({line:i.n,qty:Number(v['line_'+i.n])})).filter(i=>i.qty>0)}),'确认发货');
  }
  if(act==='delivered')return modal('登记实际签收',[field('evidence','签收人或物流签收记录')],v=>post('delivered',{...v,shipment_id:Number(id)}));
  if(act==='ticket')return modal('新增售后记录',[field('title','问题概述'),{name:'detail',label:'订单问题及证据说明',type:'textarea',required:true}],v=>post('ticket',v));
  if(act==='resolveTicket')return modal('登记售后处理结果',[{name:'resolution',label:'实际处理结果',type:'textarea',required:true,hint:'此操作不会退款或向客户发送消息。'}],v=>post('resolveTicket',{...v,ticket_id:Number(id)}));
 }
 return {
  init(options){({api,toast,chat}=options);el=document.querySelector('#tradePane');el.addEventListener('click',async e=>{const b=e.target.closest('[data-tact]');if(!b)return;b.disabled=true;try{await action(b.dataset.tact,b.dataset.id)}catch(err){toast(err.message)}finally{b.disabled=false}});
   el.addEventListener('change',async e=>{try{if(e.target.id==='tradeStage'){filter=e.target.value;pages.orders=1;await load()}if(e.target.id==='tradeSearch'){query=e.target.value;pages.orders=1;await load()}}catch(err){toast(err.message)}});
   el.addEventListener('keydown',async e=>{if(e.target.id==='tradeSearch'&&e.key==='Enter'){e.preventDefault();query=e.target.value;pages.orders=1;try{await load();el.querySelector('#tradeSearch')?.focus()}catch(err){toast(err.message)}}});
  },
  async show(){el.innerHTML=empty('正在读取订单和任务…');try{await load()}catch(e){el.innerHTML='<div class="trade-empty"><p>'+h(e.message)+'</p>'+btn('reload','重试')+'</div>'}},
  async convert(id){await api('/api/trade/convert/'+Number(id),{method:'POST',body:{}});toast('已生成 PI 草稿，可在形式发票中核对并确认。')}
 };
})();
