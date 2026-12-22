window.ReceptionKnowledge=(()=>{
 let current,api,toast,el,lastAt=0,pending=null;
 const h=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const fmtTime=v=>{if(!v)return '';const d=new Date(v);return isNaN(d.getTime())?String(v):d.toLocaleString('zh-CN',{hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})};
 const policies={MOQ:'每款和整单分开计算，每色及定染门槛待确认。',SAMPLE:'样品收费。具体金额、运费和抵扣办法需核实。',QUOTE:'只核货价须确认款式和有效数量。含运费按条款补目的地，团队核价，AI 不给成交价。',DELIVERY:'交期、运费和清关安排按实际订单核实。',PAYMENT:'发货前收齐全款。支付方式、收款账号、账期和定金另行核实。',CUSTOM:'明确款式及定制需求，再核对工艺、费用和起订量。',IDENTITY:'使用 Orient Carry 名义接待。工厂归属、证书待核。被问及身份时如实说明是 AI。',CATALOG:'客户明确索目录时直接给对应官网链接；同一链接发过就不每轮重复发（客户再次明确索要才重发），发出前不声称已发送。'};
 function methodRow(m){return '<details class="kb-item" data-method="'+h(m.id)+'"><summary>'+h(m.label||m.id)+' · '+({approved:'已启用',draft:'有待核草稿'}[m.status]||'基础方法')+'</summary><p>当前启用内容</p><p class="kb-item-text">'+h(m.status==='approved'?m.text:m.active?.text||m.base)+'</p><label>方法正文<textarea data-field="text" rows="5" maxlength="1200">'+h(m.text||m.base)+'</textarea></label><label>依据与来源<input data-field="source" value="'+h(m.source||'')+'" maxlength="300"></label><label>核准人<input data-field="reviewer" value="'+h(m.reviewer||'')+'" maxlength="80"></label><p><button class="btn sm" data-action="draft">保存草稿</button> <button class="btn primary sm" data-action="approved">核准并启用</button> <button class="btn sm" data-action="base">恢复基础方法</button></p><p class="muted" data-error role="status"></p></details>'}
 async function show(force=false){
  if(!force&&current&&Date.now()-lastAt<20000&&el&&el.innerHTML)return;
  if(pending&&!force)return pending;
  pending=(async()=>{
   try{
    current=await api('/api/kb/reception');lastAt=Date.now();const s=current.stats;
   const names=Object.fromEntries(current.methods.map(m=>[m.id,m.label||m.id]));
   const groups=new Map();
   for(const m of current.methods){
    if(!groups.has(m.scope))groups.set(m.scope,[]);
    groups.get(m.scope).push(m);
   }
   const methodGroups=[...groups].map(([scope,rows])=>'<section data-scope="'+h(scope)+'"><h3>'+h(rows[0].scopeLabel)+' · '+rows.length+' 条</h3>'+rows.map(methodRow).join('')+'</section>').join('');
   el.innerHTML='<h2>当前接待知识</h2><p class="kb-tip">'+h(current.policy)+'</p><p>有来源规格 '+s.products+' 款 · 材质 '+s.materials+' 款 · 外尺寸 '+s.dimensions+' 款 · 重量 '+s.weights+' 款</p><p class="muted">复盘规则已接入接待（低优先级）：通用 '+((current.review&&current.review.general)||0)+' 条 · 行业 '+((current.review&&current.review.industry)||0)+' 条。</p><p class="muted">标注为官网刊载数据，不能推断内胆尺寸、容量、运输毛重或登机合规。缺项待核共 '+(current.pendingTotal!=null?current.pendingTotal:current.pending.length)+' 款'+(current.pending.length?'，例如 '+current.pending.slice(0,12).map(p=>h(p.sku)).join('、'):'')+'。</p><h3>核准政策</h3>'+current.faq.map(f=>'<details class="kb-item"><summary>'+h(f.id)+' · '+h(policies[f.id]||'')+'</summary><p>'+h(f.a)+'</p></details>').join('')+'<h3>销售方法</h3><p class="muted">可保存草稿，原启用方法继续生效。启用须填写依据和核准人。经营事实与当前设置优先。</p>'+methodGroups+'<h3>最近变更</h3>'+current.history.map(x=>'<p>'+h(fmtTime(x.at))+' · '+h(names[x.id]||x.id)+' · '+h(x.after?.status==='approved'?'启用':x.after?'草稿':'恢复基础方法')+'</p>').join('');
  }catch(e){el.textContent='接待知识加载失败，'+e.message}
   finally{pending=null}
  })();
  return pending;
 }
 return {init(o){({api,toast}=o);el=document.querySelector('#kbReceptionPane');el.addEventListener('click',async e=>{
  const b=e.target.closest('[data-action]');if(!b)return;const wrap=b.closest('[data-method]'),body={id:wrap.dataset.method,status:b.dataset.action,expectHash:current.hash};
  for(const f of wrap.querySelectorAll('[data-field]'))body[f.dataset.field]=f.value;
  const buttons=[...wrap.querySelectorAll('button')];buttons.forEach(x=>x.disabled=true);
  try{await api('/api/kb/reception',{method:'POST',body});await show(true);const saved=el.querySelector('[data-method="'+body.id+'"]');if(saved){saved.open=true;saved.scrollIntoView({block:'nearest'})}toast(body.status==='draft'?'草稿已保存，当前方法继续生效':'接待方法已更新')}
  catch(e){wrap.querySelector('[data-error]').textContent=e.message}
  finally{buttons.forEach(x=>x.disabled=false)}
 })},show};
})();
