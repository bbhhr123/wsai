// 销售回复库前端：管理页 + 聊天右侧辅助区（人工辅助；不接管原发送链路）
(function () {
  'use strict';
  const H = window.WSAIReplyHost;
  if (!H) return;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const toast = (m, ms) => { try { H.toast(m, ms); } catch {} };
  const api = async (p, o) => {
    try { return await H.api(p, o); }
    catch (e) { const err = new Error(e.message || '请求失败'); err.status = e.status || 0; err.data = e.data || null; throw err; }
  };
  const pretty = (o) => JSON.stringify(o, null, 2);
  const QUICK_DEFAULT_STAGE = 'S01'; // 首次接待
  const QUICK_CACHE_MAX = 32;

  const S = {
    boot: null, cards: [], total: 0, page: 1, pages: 1, pageSize: 30, tab: 'cards', active: null, activeMode: 'edit',
    searchQ: '', preview: null, settingsDraft: null, tasks: [], audit: [], bootLoaded: false,
    chatJid: '', opportunityId: '', ctx: null, rec: null, draft: null, draftVal: null, draftEdit: null, draftCandidate: null, reqSeq: 0, assistTab: 'cards', assistHidden: true, recMode: 'local', recLoading: false, searchResults: null, entryQ: '', lastCard: null, entryMsg: '',
    quick: {
      stageId: QUICK_DEFAULT_STAGE, q: '', mode: 'all', list: [], total: 0, page: 1, pages: 1, hasMore: false,
      loading: false, recLoading: false, rec: null, recError: '', loadError: '', stages: [], canSend: true,
      bootLoading: false, bootFailedAt: 0, loadSeq: 0, recSeq: 0, timer: 0, focusSearch: false, modal: null,
      cache: new Map(), inflight: new Map(), cacheEpoch: 0,
    },
  };
  function ensureDraftEdit() {
    if (!S.draft) { S.draftEdit = null; return null; }
    if (!S.draftEdit || S.draftEdit.draft_id !== S.draft.id) S.draftEdit = { draft_id: S.draft.id, zh_text: S.draft.zh_text || '', en_text: S.draft.en_text || '', dirty: false };
    return S.draftEdit;
  }
  function setDraftFromServer(r) {
    if (!r || !r.draft) return;
    const view = { ...r.draft };
    if (r.confirm_state) view.confirm_state = r.confirm_state;
    if (r.asset_hash !== undefined) view.asset_hash = r.asset_hash;
    S.draft = view; S.draftVal = r.validation || S.draftVal;
    S.draftEdit = { draft_id: r.draft.id, zh_text: r.draft.zh_text || '', en_text: r.draft.en_text || '', dirty: false };
  }
  function clearDraftState() { S.draft = null; S.draftVal = null; S.draftEdit = null; S.draftCandidate = null; }

  // ================= 管理页 =================
  let bootPromise = null;
  function ensureBoot() {
    if (S.bootLoaded && S.boot) return Promise.resolve(S.boot);
    if (bootPromise) return bootPromise;
    S.bootLoading = true;
    bootPromise = loadBoot().finally(() => { S.bootLoading = false; bootPromise = null; });
    return bootPromise;
  }
  function syncQuickStagesFromBoot(b) {
    const q = S.quick;
    if (Array.isArray(b?.stages) && b.stages.length) q.stages = b.stages;
    if (b?.permissions) q.canSend = b.permissions.send !== false;
  }

  async function loadBoot() {
    const hadBoot = S.bootLoaded; // 首次启动保留并行预加载的快捷列表缓存；后续刷新才失效旧缓存
    const b = await api('/api/reply-library/bootstrap');
    S.boot = b; S.bootLoaded = true;
    const st = $('#rlStage'); if (st) st.innerHTML = '<option value="">全部阶段</option>' + (b.stages || []).map((x) => `<option value="${esc(x.id)}">${esc(x.id)} ${esc(x.name)}</option>`).join('');
    const sub = $('#rlHeadSub'); if (sub) sub.textContent = `人工辅助 · ${b.stats.total} 张卡（通用 ${b.stats.byScope.general || 0} / 箱包 ${b.stats.byScope.bags || 0}）· ${b.stats.stages} 阶段 / ${b.stats.scenes} 场景 · 政策版本 v${b.settings.policy_version}`;
    syncQuickStagesFromBoot(b);
    if (hadBoot) {
      // 回复库卡片/收藏/阶段可能已在管理页修改，清空快捷列表缓存，下次查看按需重取
      S.quick.cache.clear();
      S.quick.inflight.clear();
      S.quick.cacheEpoch += 1;
    }
    return b;
  }

  function openView() {
    ensureBoot(); renderTabs(); switchTab(S.tab || 'cards');
  }

  function renderTabs() {
    $$('#rlTabs [data-rltab]').forEach((b) => b.classList.toggle('active', b.dataset.rltab === S.tab));
  }
  function switchTab(tab) {
    S.tab = tab; renderTabs();
    const side = $('#rlSide'), main = $('#rlMain'), ed = $('#rlEditor');
    if (!side || !main || !ed) return;
    if (tab === 'cards' || tab === 'actions') {
      side.style.display = ''; ed.style.display = ''; main.style.gridColumn = '';
      if (!S.active) { renderCenter(); renderEditor(); }
      loadCards();
    } else {
      side.style.display = 'none'; ed.style.display = 'none'; main.style.gridColumn = '1 / -1';
      if (tab === 'settings') renderSettings();
      if (tab === 'import') renderImport();
      if (tab === 'tasks') renderTasks();
    }
  }

  function filtersQuery(extra = {}) {
    const kind = S.tab === 'actions' ? 'action' : 'card';
    const o = {
      kind, q: $('#rlSearch')?.value.trim() || '', scope: $('#rlScope')?.value || '', stage: $('#rlStage')?.value || '',
      status: $('#rlStatus')?.value || '', favorite: $('#rlFavOnly')?.checked ? '1' : '', page: S.page, pageSize: S.pageSize, ...extra,
    };
    return Object.entries(o).filter(([, v]) => v !== '' && v !== undefined && v !== null).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  }

  let searchTimer = 0;
  function debounceLoad() { clearTimeout(searchTimer); searchTimer = setTimeout(() => { S.page = 1; loadCards(); }, 220); }

  async function loadCards() {
    const list = $('#rlList'); if (!list) return;
    try {
      const r = await api('/api/reply-library/cards?' + filtersQuery());
      S.cards = r.items || []; S.total = r.total || 0; S.pages = r.pages || 1; S.page = r.page || 1;
      renderList();
      const info = $('#rlPageInfo'); if (info) info.textContent = `${S.page} / ${S.pages}`;
      const cnt = $('#rlCount'); if (cnt) cnt.textContent = `共 ${S.total} 条`;
      $('#rlPrev') && ($('#rlPrev').disabled = S.page <= 1);
      $('#rlNext') && ($('#rlNext').disabled = S.page >= S.pages);
    } catch (e) { list.innerHTML = `<div class="rl-msg err">${esc(e.message)}</div>`; }
  }

  function renderList() {
    const list = $('#rlList'); if (!list) return;
    if (!S.cards.length) { list.innerHTML = '<div class="rl-empty">没有匹配的卡片。可调整搜索词或分类筛选。</div>'; return; }
    list.innerHTML = S.cards.map((c) => `<div class="rl-item ${S.active && S.active.id === c.id ? 'active' : ''}" data-id="${esc(c.id)}">
      <div class="rl-item-top"><span class="rl-id">${esc(c.id)}</span><span class="rl-item-title">${esc(c.title_zh)}</span><button class="rl-star" data-fav="${esc(c.id)}" title="收藏/取消收藏">${c.favorite ? '★' : '☆'}</button></div>
      <div class="rl-item-sub"><span class="rl-badge">${c.scope === 'bags' ? '箱包' : '通用'}</span><span class="rl-badge ${c.status === 'active' ? 'ok' : c.status === 'disabled' ? 'bad' : 'warn'}">${c.status === 'active' ? '已启用' : c.status === 'disabled' ? '已停用' : '待复核'}</span>${c.action_type ? `<span class="rl-badge warn">动作:${esc(c.action_type)}</span>` : ''}<span>${esc(c.stage_id || '')}</span><span>${esc(c.scene_title || c.scene_id || '')}</span>${(c.guards || []).length ? `<span title="门槛">🔒${c.guards.length}</span>` : ''}</div>
    </div>`).join('');
  }

  async function selectCard(id) {
    S.activeMode = 'edit';
    try {
      const c = await api('/api/reply-library/cards/' + encodeURIComponent(id));
      S.active = c;
      renderList(); renderCenter(); renderEditor();
    } catch (e) { toast(e.message); }
  }

  function blankCard() {
    return { id: '', scene_id: '', scope: 'general', stage_id: 'S01', title_zh: '', direction_zh: '', zh: '', en: '', keywords: [], guards: [], required_variables: [], use_when_zh: '', do_not_use_when_zh: '', asset_request: '', status: 'active', sendable: true, task_on_confirm: '', action_type: '', revision: 0, origin: 'user', content_version: '', editorial_status: '', business_fact_status: '', question_fields: [], next_step_zh: '', sales_purpose_zh: '', asset_requirement_zh: '', task_trigger_zh: '', _new: true };
  }

  function renderCenter() {
    const m = $('#rlMain'); if (!m) return;
    if (S.tab !== 'cards' && S.tab !== 'actions') return;
    if (!S.active) {
      const b = S.boot;
      m.innerHTML = `<div class="rl-card"><h3>销售回复库 · 人工辅助</h3><div class="meta"><span class="rl-badge">中文/英文/SKU 搜索</span><span class="rl-badge">通用 ${b?.stats.byScope.general || 0}</span><span class="rl-badge">箱包 ${b?.stats.byScope.bags || 0}</span><span class="rl-badge">${b?.stats.scenes || 0} 场景</span></div>
      <div class="zh">正式回复库与内部动作卡独立存放，<b>不占用旧快捷回复</b>，也不会自动发送给客户。请选择左侧卡片查看门槛、变量与中英文文案。</div>
      <div class="guard-warn">发送原则：右栏按当前对话手动推荐 → 生成中英双语草稿 → 人工核对并确认双语配对 → 客户只收到确认英文；未知门槛会禁用对应卡片并显示原因。模型与发送渠道当前均为本地模拟器。</div></div>`;
      return;
    }
    const c = S.active;
    const hist = (c.history || []).slice(0, 8);
    m.innerHTML = `<div class="rl-card">
      <div class="meta"><span class="rl-id">${esc(c.id)}</span><span class="rl-badge">${c.scope === 'bags' ? '箱包行业' : '通用行业'}</span><span class="rl-badge">${esc(c.stage_id || '')}</span><span class="rl-badge">${esc(c.scene_id || '')}</span><span class="rl-badge ${c.status === 'active' ? 'ok' : c.status === 'disabled' ? 'bad' : 'warn'}">${esc(c.status)}</span><span class="rl-badge">rev ${c.revision}</span>${c.favorite ? '<span class="rl-badge warn">★ 收藏</span>' : ''}${c.action_type ? `<span class="rl-badge warn">内部动作 ${esc(c.action_type)}</span>` : ''}</div>
      <h3>${esc(c.title_zh)}</h3>
      <div class="meta"><b>方向：</b>${esc(c.direction_zh || '—')}</div>
      <div class="zh">${esc(c.zh)}</div><div class="en">${esc(c.en)}</div>
      <div class="meta" style="margin-top:10px"><b>关键词：</b>${(c.keywords || []).map((k) => `<span class="rl-badge">${esc(k)}</span>`).join('') || '—'}<b>素材：</b><span class="rl-badge">${esc(c.asset_request || '无需素材')}</span>${c.task_on_confirm ? `<b>确认后任务：</b><span class="rl-badge warn">${esc(c.task_on_confirm)}</span>` : ''}</div>
      ${(c.guards || []).length ? `<div class="guard-warn"><b>门槛（全部满足才可用，未知即禁用）：</b>${c.guards.map(esc).join('、')}</div>` : '<div class="meta">无门槛（仅需变量齐全）</div>'}
      ${(c.required_variables || []).length ? `<div class="meta"><b>必填变量：</b>${c.required_variables.map((v) => `<span class="rl-badge">${esc(v)}</span>`).join('')}</div>` : ''}
      ${(c.content_version || c.editorial_status || c.business_fact_status || (c.question_fields || []).length || c.next_step_zh || c.sales_purpose_zh || c.asset_requirement_zh || c.task_trigger_zh) ? `<div class="rl-card" style="margin-top:8px;padding:9px;background:rgba(255,255,255,.03)"><div class="meta"><b>v2 内容定稿信息：</b>${c.content_version ? `<span class="rl-badge">内容 v${esc(c.content_version)}</span>` : ''}${c.editorial_status ? `<span class="rl-badge">编辑：${esc(c.editorial_status)}</span>` : ''}${c.business_fact_status ? `<span class="rl-badge warn">商务事实：${esc(c.business_fact_status)}</span>` : ''}${c.auto_send ? '<span class="rl-badge bad">自动发送</span>' : '<span class="rl-badge">不自动发送</span>'}</div>${(c.question_fields || []).length ? `<div class="meta"><b>需确认字段：</b>${c.question_fields.map((v) => `<span class="rl-badge">${esc(v)}</span>`).join('')}</div>` : ''}${c.sales_purpose_zh ? `<div class="meta"><b>销售目的：</b>${esc(c.sales_purpose_zh)}</div>` : ''}${c.next_step_zh ? `<div class="meta"><b>下一步：</b>${esc(c.next_step_zh)}</div>` : ''}${c.asset_requirement_zh ? `<div class="meta"><b>素材要求：</b>${esc(c.asset_requirement_zh)}</div>` : ''}${c.task_trigger_zh ? `<div class="meta"><b>任务触发：</b>${esc(c.task_trigger_zh)}</div>` : ''}</div>` : ''}
      <div class="rl-actions"><button class="btn sm" id="rlFavToggle">${c.favorite ? '取消收藏' : '★ 收藏'}</button><button class="btn sm" id="rlDup">复制副本</button><button class="btn sm" id="rlDel">删除</button></div>
    </div>
    <div class="rl-card"><h3 style="font-size:13px">使用条件与禁止项</h3><div class="zh">${esc(c.use_when_zh || '—')}</div><div class="guard-warn" style="margin-top:6px"><b>不要使用：</b>${esc(c.do_not_use_when_zh || '—')}</div></div>
    <div class="rl-card"><h3 style="font-size:13px">修订历史</h3>${hist.length ? hist.map((h) => `<div class="meta"><span class="rl-badge">rev ${h.revision}</span><span>${esc(h.action)}</span><span>${new Date(h.ts).toLocaleString()}</span><button class="btn sm" data-restore-hist="${h.id}" style="margin-left:auto">恢复此版本</button></div>`).join('') : '<div class="zh">暂无历史</div>'}</div>`;
    $('#rlFavToggle')?.addEventListener('click', async () => { try { await api(`/api/reply-library/cards/${encodeURIComponent(c.id)}/favorite`, { method: 'POST', body: {} }); await loadBoot(); await selectCard(c.id); } catch (e) { toast(e.message); } });
    $('#rlDup')?.addEventListener('click', async () => { try { const r = await api(`/api/reply-library/cards/${encodeURIComponent(c.id)}/duplicate`, { method: 'POST', body: {} }); toast('已复制：' + r.card.id); await loadCards(); await selectCard(r.card.id); } catch (e) { toast(e.message); } });
    $('#rlDel')?.addEventListener('click', async () => { if (!confirm('确认删除这张回复卡？可稍后从“恢复/历史”找回。')) return; try { await api(`/api/reply-library/cards/${encodeURIComponent(c.id)}`, { method: 'DELETE' }); toast('已删除'); S.active = null; renderCenter(); renderEditor(); await loadCards(); await loadBoot(); } catch (e) { toast(e.message); } });
    $$('[data-restore-hist]', m).forEach((btn) => btn.addEventListener('click', async () => { if (!confirm('恢复到该历史版本？')) return; try { await api(`/api/reply-library/cards/${encodeURIComponent(c.id)}/history/${btn.dataset.restoreHist}/restore`, { method: 'POST', body: {} }); toast('已恢复'); await selectCard(c.id); } catch (e) { toast(e.message); } }));
  }

  function optionList(items, val, placeholder) {
    return `<option value="">${esc(placeholder || '请选择')}</option>` + items.map((x) => `<option value="${esc(x.value)}" ${String(x.value) === String(val || '') ? 'selected' : ''}>${esc(x.label)}</option>`).join('');
  }

  function renderEditor() {
    const ed = $('#rlEditor'); if (!ed) return;
    if (S.tab !== 'cards' && S.tab !== 'actions') return;
    const c = S.active;
    if (!c) { ed.innerHTML = '<div class="rl-empty">从左侧选择一张回复卡查看/编辑，或点击“新建回复卡”。</div>'; return; }
    const b = S.boot || {};
    const scenes = (b.scenes || []).filter((s) => !c.scope || s.scope === c.scope);
    const dis = b.permissions?.manage ? '' : 'disabled';
    ed.innerHTML = `<div class="rl-card" style="padding:11px"><h3 style="font-size:13px">${c._new ? '新建回复卡' : '编辑回复卡'}</h3>${dis ? '<div class="rl-msg warn">当前账号只读：仅主管/老板可以保存修改。</div>' : ''}
      <div class="rl-form" id="rlForm">
        ${c._new ? `<label>卡片 ID（留空自动生成）<input id="f_id" value="" placeholder="如 U-XXXX" ${dis}></label>` : `<div class="meta"><span class="rl-id">${esc(c.id)}</span><span>rev ${c.revision}</span></div>`}
        <div class="row2"><label>中文标题<input id="f_title" value="${esc(c.title_zh)}" ${dis}></label><label>方向/用途<input id="f_dir" value="${esc(c.direction_zh)}" ${dis}></label></div>
        <div class="row3"><label>分类<select id="f_scope" ${dis}><option value="general" ${c.scope === 'general' ? 'selected' : ''}>通用行业</option><option value="bags" ${c.scope === 'bags' ? 'selected' : ''}>箱包行业</option></select></label><label>阶段<select id="f_stage" ${dis}>${optionList((b.stages || []).map((x) => ({ value: x.id, label: x.id + ' ' + x.name })), c.stage_id)}</select></label><label>状态<select id="f_status" ${dis}><option value="active" ${c.status === 'active' ? 'selected' : ''}>已启用</option><option value="seed_review" ${c.status === 'seed_review' ? 'selected' : ''}>待复核</option><option value="disabled" ${c.status === 'disabled' ? 'selected' : ''}>已停用</option></select></label></div>
        <label>场景<select id="f_scene" ${dis}>${optionList(scenes.map((x) => ({ value: x.id, label: x.id + ' ' + x.title_zh })), c.scene_id)}</select></label>
        <label>中文正文<textarea id="f_zh" rows="4" ${dis}>${esc(c.zh)}</textarea></label>
        <label>英文正文（客户只会收到这里确认后的英文）<textarea id="f_en" rows="4" ${dis}>${esc(c.en)}</textarea></label>
        <label>关键词（逗号分隔）<input id="f_kw" value="${esc((c.keywords || []).join(', '))}" ${dis}></label>
        <label>门槛 guards（逗号分隔，需在门槛字典中）<input id="f_guards" value="${esc((c.guards || []).join(', '))}" ${dis}></label>
        <label>必填变量 required_variables（逗号分隔）<input id="f_vars" value="${esc((c.required_variables || []).join(', '))}" ${dis}></label>
        <div class="row2"><label>素材类型<select id="f_asset" ${dis}>${optionList(['', 'category', 'catalog', 'product_images', 'product_pair_images', 'product_pair', 'product_link', 'category_with_images', 'detail_image', 'inspection_report', 'pi_document', 'candidate_image', 'artwork_proof', 'case_asset', 'company_profile', 'compliance_document', 'contract_document', 'measurement_image', 'quote_document', 'requested_asset'].map((x) => ({ value: x, label: x || '无需素材' })), c.asset_request)}</select></label><label>确认后任务<select id="f_task" ${dis}>${optionList(['', 'quote', 'payment', 'review_offer', 'contract', 'after_sales', 'sales', 'exception'].map((x) => ({ value: x, label: x || '无' })), c.task_on_confirm)}</select></label></div>
        ${c.action_type ? `<label>内部动作类型<input id="f_action" value="${esc(c.action_type)}" ${dis}></label>` : ''}
        <label>适用场景说明<input id="f_use" value="${esc(c.use_when_zh || '')}" ${dis}></label>
        <label>不要使用（禁止项）<textarea id="f_dont" rows="2" ${dis}>${esc(c.do_not_use_when_zh || '')}</textarea></label>
        <div class="row2"><label>需确认字段 question_fields（逗号分隔）<input id="f_qfields" value="${esc((c.question_fields || []).join(', '))}" ${dis}></label><label>素材要求说明<input id="f_assetreq" value="${esc(c.asset_requirement_zh || '')}" ${dis}></label></div>
        <label>销售目的<input id="f_purpose" value="${esc(c.sales_purpose_zh || '')}" ${dis}></label>
        <div class="row2"><label>下一步<input id="f_next" value="${esc(c.next_step_zh || '')}" ${dis}></label><label>任务触发说明<input id="f_tasktrigger" value="${esc(c.task_trigger_zh || '')}" ${dis}></label></div>
        <div class="rl-actions"><button class="btn primary sm" id="rlSave" ${dis}>保存${c._new ? '新建' : ''}</button>${c._new ? '' : `<button class="btn sm" id="rlReset">重置</button>`}</div>
      </div></div>`;
    $('#rlSave')?.addEventListener('click', saveCard);
    $('#rlReset')?.addEventListener('click', () => renderEditor());
  }

  async function saveCard() {
    const c = S.active; if (!c) return;
    const split = (v) => String(v || '').split(/[,，\n]/).map((x) => x.trim()).filter(Boolean);
    const body = {
      title_zh: $('#f_title').value.trim(), direction_zh: $('#f_dir').value.trim(), scope: $('#f_scope').value, stage_id: $('#f_stage').value,
      status: $('#f_status').value, scene_id: $('#f_scene').value, zh: $('#f_zh').value, en: $('#f_en').value,
      keywords: split($('#f_kw').value), guards: split($('#f_guards').value), required_variables: split($('#f_vars').value),
      asset_request: $('#f_asset').value, task_on_confirm: $('#f_task').value, use_when_zh: $('#f_use').value.trim(), do_not_use_when_zh: $('#f_dont').value.trim(),
    };
    if ($('#f_qfields')) { body.question_fields = split($('#f_qfields').value); body.asset_requirement_zh = $('#f_assetreq').value.trim(); body.sales_purpose_zh = $('#f_purpose').value.trim(); body.next_step_zh = $('#f_next').value.trim(); body.task_trigger_zh = $('#f_tasktrigger').value.trim(); }
    if ($('#f_action')) body.action_type = $('#f_action').value.trim();
    if (!body.title_zh || !body.zh || !body.en) { toast('标题、中文和英文正文必填'); return; }
    try {
      let r;
      if (c._new) { const id = $('#f_id')?.value.trim(); if (id) body.id = id; body.sendable = !body.action_type; r = await api('/api/reply-library/cards', { method: 'POST', body }); toast('已新建 ' + r.card.id); }
      else { body.revision = c.revision; r = await api('/api/reply-library/cards/' + encodeURIComponent(c.id), { method: 'PATCH', body }); toast('已保存 rev ' + r.card.revision); }
      S.active = null; await loadCards(); await loadBoot(); await selectCard(r.card.id);
    } catch (e) {
      if (e.status === 409) toast('保存冲突：卡片已被其他人修改，请重新选择后再改');
      else toast(e.message || '保存失败');
    }
  }

  // ================= 设置 / 导入 / 待办 =================
  function renderSettings() {
    const m = $('#rlMain'); if (!m) return;
    if (!S.boot) { m.innerHTML = '<div class="rl-empty">加载中…</div>'; loadBoot().then(renderSettings); return; }
    const st = S.boot.settings || {}; const co = st.company || {}; const po = st.policy || {}; const as = st.assets || {};
    const ro = S.boot.permissions?.settings ? '' : 'disabled';
    m.innerHTML = `<div class="rl-card"><h3>经营设置 <span class="rl-badge ${st.policy_version > 1 ? 'warn' : ''}">政策版本 v${st.policy_version}</span></h3>
      <div class="rl-msg warn">经营政策只能由老板/主管修改；<b>保存修改不会自动批准</b>，审批需单独点击。修改公司/付款/素材后原批准标记会自动失效，防止未经批准对外承诺。</div>
      ${ro ? '<div class="rl-msg warn">当前账号只读。</div>' : ''}
      <div class="rl-form">
        <h4>公司对外身份（未批准前 card 中身份类内容禁用）</h4>
        <div class="row3"><label>公司名<input id="s_co_name" value="${esc(co.name || '')}" ${ro}></label><label>销售称呼<input id="s_co_sales" value="${esc(co.sales_name || '')}" ${ro}></label><label>身份批准<span class="rl-pill ${co.identity_approved ? 'ok' : 'warn'}">${co.identity_approved ? '已批准' : '未批准'}</span></label></div>
        <label>公开介绍（英文）<textarea id="s_co_en" rows="2" ${ro}>${esc(co.public_intro_en || '')}</textarea></label>
        <label>公开介绍（中文）<textarea id="s_co_zh" rows="2" ${ro}>${esc(co.public_intro_zh || '')}</textarea></label>
        <h4>经营政策（未经批准不得改动）</h4>
        <div class="row3"><label>单款 MOQ<input id="s_moq_style" type="number" value="${esc(po.moq_style ?? '')}" ${ro}></label><label>整单 MOQ<input id="s_moq_order" type="number" value="${esc(po.moq_order ?? '')}" ${ro}></label><label>混款允许<select id="s_mix" ${ro}><option value="false" ${!po.mix_styles_allowed ? 'selected' : ''}>否</option><option value="true" ${po.mix_styles_allowed ? 'selected' : ''}>是</option></select></label></div>
        <div class="row2"><label>付款条款（英文）<input id="s_pay_en" value="${esc(po.payment_terms_en || '')}" ${ro}></label><label>付款条款（中文）<input id="s_pay_zh" value="${esc(po.payment_terms_zh || '')}" ${ro}></label></div>
        <div class="row3"><label>默认客户语言<input id="s_lang" value="${esc(st.language?.customer_default || 'en')}" disabled></label><label>行业启用<select id="s_industry" ${ro}><option value="bags" ${st.industry?.active === 'bags' ? 'selected' : ''}>箱包为主（通用+箱包）</option><option value="general" ${st.industry?.active === 'general' ? 'selected' : ''}>仅通用</option></select></label><label>付款批准<span class="rl-pill ${po.payment_terms_approved ? 'ok' : 'warn'}">${po.payment_terms_approved ? '已批准' : '未批准'}</span></label></div>
        <h4>素材与产品图片绑定（只有批准的链接才会作为素材发送）</h4>
        <label>官网目录链接 catalog_url<input id="s_catalog_url" value="${esc(as.catalog_url || '')}" placeholder="https://…" ${ro}></label>
        <label>分类素材映射（JSON，key=分类标识，value=批准链接）<textarea id="s_categories" rows="2" ${ro}>${esc(pretty(as.categories || {}))}</textarea></label>
        <label>产品绑定（JSON，key=产品 ID/SKU，value={url,image,approved}）<textarea id="s_products" rows="3" ${ro}>${esc(pretty(as.products || {}))}</textarea></label>
        <div class="rl-actions"><button class="btn primary sm" id="sSave" ${ro}>保存设置（不自动批准）</button><button class="btn sm" id="sApproveIdentity" ${ro}>批准公司身份</button><button class="btn sm" id="sApprovePay" ${ro}>批准付款条款</button><button class="btn sm" id="sApproveAssets" ${ro}>批准素材</button></div>
      </div></div>`;
    $('#sSave')?.addEventListener('click', async () => {
      const parseJ = (id, fb) => { const t = $(id).value.trim(); if (!t) return fb; try { return JSON.parse(t); } catch { throw new Error('JSON 格式错误：' + id); } };
      try {
        const patch = { company: { name: $('#s_co_name').value.trim() || null, sales_name: $('#s_co_sales').value.trim() || null, public_intro_en: $('#s_co_en').value.trim() || null, public_intro_zh: $('#s_co_zh').value.trim() || null }, policy: { moq_style: $('#s_moq_style').value === '' ? null : Number($('#s_moq_style').value), moq_order: $('#s_moq_order').value === '' ? null : Number($('#s_moq_order').value), mix_styles_allowed: $('#s_mix').value === 'true', payment_terms_en: $('#s_pay_en').value.trim(), payment_terms_zh: $('#s_pay_zh').value.trim() }, assets: { catalog_url: $('#s_catalog_url').value.trim() || null, categories: parseJ('#s_categories', {}), products: parseJ('#s_products', {}) }, industry: { active: $('#s_industry').value, enabled: $('#s_industry').value === 'bags' ? ['general', 'bags'] : ['general'] } };
        const r = await api('/api/reply-library/settings', { method: 'PATCH', body: { patch } }); S.boot.settings = r.settings; toast('设置已保存（批准状态需另行确认）'); renderSettings(); loadBoot();
      } catch (e) { toast(e.message); }
    });
    const approve = async (field, label) => { if (!confirm(`确认以当前账号批准「${label}」？此操作会记入审计。`)) return; try { const r = await api('/api/reply-library/settings', { method: 'PATCH', body: { patch: {}, approve: [field] } }); S.boot.settings = r.settings; toast('已批准：' + label); renderSettings(); loadBoot(); } catch (e) { toast(e.message, 4200); } };
    $('#sApproveIdentity')?.addEventListener('click', () => approve('identity', '公司身份'));
    $('#sApprovePay')?.addEventListener('click', () => approve('payment_terms', '付款条款'));
    $('#sApproveAssets')?.addEventListener('click', () => approve('assets', '素材链接'));
  }

  function renderImport() {
    const m = $('#rlMain'); if (!m) return;
    const ro = S.boot?.permissions?.manage ? '' : 'disabled';
    m.innerHTML = `<div class="rl-card"><h3>从正式交付 JSON 导入</h3><div class="zh">只读取三个正式文件：通用行业回复库.json、箱包行业回复库.json、内部动作卡.json；先校验并预览（新增/更新/冲突/未变化），提交后可整批回滚。不会触碰旧快捷回复、客户资料、产品库或经营政策。</div>
      <div class="rl-actions"><button class="btn primary sm" id="impPreview" ${ro}>校验并预览</button><button class="btn sm" id="impCommit" disabled>提交导入</button></div><div id="impMsg"></div><div id="impPreviewBox"></div></div>
      <div class="rl-card"><h3>整批回滚</h3><div class="zh">输入已提交的导入批次 ID；只撤销该批次的增改，不影响之后人工修改的卡片。</div><div class="rl-form"><label>导入批次 ID<input id="impRollbackId" placeholder="imp_…" ${ro}></label><div class="rl-actions"><button class="btn sm" id="impRollback" ${ro}>回滚该批次</button></div></div></div>
      <div class="rl-card"><h3>导出</h3><div class="zh">CSV 导出用于 Excel 审阅（危险前导符自动加 ' 防公式注入）；JSON 用于备份与迁移。导出内容不含客户隐私。</div><div class="rl-actions"><button class="btn sm" id="impExpCsv">导出 CSV</button><button class="btn sm" id="impExpJson">导出 JSON</button></div></div>`;
    let previewId = '';
    $('#impPreview')?.addEventListener('click', async () => { try { const r = await api('/api/reply-library/import/preview', { method: 'POST', body: {} }); previewId = r.import_id; $('#impMsg').innerHTML = `<div class="rl-msg ok">校验通过：${esc(r.import_id)} · 新增 ${r.counts.new} / 更新 ${r.counts.update} / 冲突 ${r.counts.conflict} / 未变化 ${r.counts.unchanged}</div>`; $('#impPreviewBox').innerHTML = `<div class="rl-preview">${esc(pretty(r.preview || []))}</div>`; $('#impCommit').disabled = false; $('#impRollbackId').value = r.import_id; } catch (e) { $('#impMsg').innerHTML = `<div class="rl-msg err">${esc(e.message)}</div>`; } });
    $('#impCommit')?.addEventListener('click', async () => { if (!previewId) return; try { const r = await api('/api/reply-library/import/commit', { method: 'POST', body: { import_id: previewId } }); $('#impMsg').innerHTML = `<div class="rl-msg ok">已提交：新增 ${r.inserted} / 更新 ${r.updated}；批次 ${esc(r.import_id)}</div>`; $('#impRollbackId').value = r.import_id; await loadBoot(); } catch (e) { $('#impMsg').innerHTML = `<div class="rl-msg err">${esc(e.message)}</div>`; } });
    $('#impRollback')?.addEventListener('click', async () => { const id = $('#impRollbackId').value.trim(); if (!id || !confirm('确认回滚批次 ' + id + '？')) return; try { const r = await api(`/api/reply-library/import/${encodeURIComponent(id)}/rollback`, { method: 'POST', body: {} }); $('#impMsg').innerHTML = `<div class="rl-msg ok">已回滚：移除 ${r.removed} / 恢复 ${r.restored}</div>`; await loadBoot(); } catch (e) { $('#impMsg').innerHTML = `<div class="rl-msg err">${esc(e.message)}</div>`; } });
    const exp = (fmt) => { const a = document.createElement('a'); a.href = `/api/reply-library/export?format=${fmt}`; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); };
    $('#impExpCsv')?.addEventListener('click', () => exp('csv')); $('#impExpJson')?.addEventListener('click', () => exp('json'));
  }

  async function renderTasks() {
    const m = $('#rlMain'); if (!m) return;
    m.innerHTML = '<div class="rl-empty">加载待办与审计…</div>';
    try {
      const [tr, ar] = await Promise.all([api('/api/reply-library/tasks'), api('/api/reply-library/audit?limit=20').catch(() => ({ items: [] }))]);
      S.tasks = tr.items || []; S.audit = ar.items || [];
      const canResolve = S.boot?.permissions?.manage;
      m.innerHTML = `<div class="rl-card"><h3>报价 / 人工 / 停联待办</h3><div class="zh">确认接手（acknowledged）不等于结案；结案只能由老板/主管单独确认。报价待办期间自动回复和沉默跟进保持暂停。</div>
        ${S.tasks.length ? S.tasks.map((t) => `<div class="rl-task"><div class="meta"><span class="rl-badge ${t.status === 'resolved' ? 'ok' : 'warn'}">${esc(t.status)}</span><span class="rl-badge">${esc(t.type)}</span><span>客户 ${esc(t.customer_id)}</span><span>${new Date(t.created_at).toLocaleString()}</span></div><div>${esc(t.reason || '')}</div>${t.status !== 'resolved' ? `<div class="rl-actions">${t.status === 'pending' ? `<button class="btn sm" data-ack="${t.id}">确认接手</button>` : '<span class="rl-pill warn">已接手·未结案</span>'}${canResolve ? `<button class="btn sm" data-resolve="${t.id}">确认结案</button>` : ''}</div>` : `<div class="meta">结案时间 ${t.resolved_at ? new Date(t.resolved_at).toLocaleString() : ''}</div>`}</div>`).join('') : '<div class="rl-empty">暂无待办</div>'}</div>
        <div class="rl-card"><h3>最近审计</h3>${S.audit.length ? S.audit.map((a) => `<div class="meta"><span class="rl-badge">${esc(a.action)}</span><span>${esc(a.target || '')}</span><span>${new Date(a.ts).toLocaleString()}</span></div>`).join('') : '<div class="zh">暂无</div>'}</div>`;
      $$('[data-ack]', m).forEach((btn) => btn.addEventListener('click', async () => { try { await api(`/api/reply-library/tasks/${btn.dataset.ack}/acknowledge`, { method: 'POST', body: {} }); toast('已确认接手，待办仍未结案'); renderTasks(); } catch (e) { toast(e.message); } }));
      $$('[data-resolve]', m).forEach((btn) => btn.addEventListener('click', async () => { const note = prompt('结案说明（可选）') || ''; if (!confirm('确认该待办已完成并结案？')) return; try { await api(`/api/reply-library/tasks/${btn.dataset.resolve}/resolve`, { method: 'POST', body: { note } }); toast('已结案'); renderTasks(); } catch (e) { toast(e.message); } }));
    } catch (e) { m.innerHTML = `<div class="rl-msg err">${esc(e.message)}</div>`; }
  }

  // ================= 聊天内直达条 + 右侧辅助 =================
  async function loadContext() {
    if (!S.chatJid) { S.ctx = null; return; }
    const myJid = S.chatJid, mySeq = S.reqSeq;
    const oppQ = S.opportunityId ? ('?opportunity_id=' + encodeURIComponent(S.opportunityId)) : '';
    try {
      const r = await api('/api/reply-library/context/' + encodeURIComponent(myJid) + oppQ);
      if (S.chatJid !== myJid || S.reqSeq !== mySeq) return;
      S.ctx = r;
    } catch (e) { if (S.chatJid === myJid && S.reqSeq === mySeq) S.ctx = { error: e.message }; }
  }

  function entryBarHtml() {
    const b = S.boot;
    const chips = [];
    for (const c of (b?.recent || []).slice(0, 3)) chips.push(`<button class="re-chip" data-use-card="${esc(c.id)}" title="${esc(c.title_zh)}">🕘 ${esc(c.title_zh)}</button>`);
    for (const c of (b?.favorites || []).slice(0, 3)) chips.push(`<button class="re-chip" data-use-card="${esc(c.id)}" title="${esc(c.title_zh)}">★ ${esc(c.title_zh)}</button>`);
    return `<input class="re-input" id="reSearch" type="search" placeholder="回复库直达：中文/英文/SKU 搜索…" value="${esc(S.entryQ)}" autocomplete="off">
      <button class="btn sm" id="reSearchBtn" type="button">搜索</button><button class="btn sm primary-ghost" id="reRecommendBtn" type="button">✨ 按当前对话推荐</button>
      <span class="re-sep"></span>${chips.join('')}<span class="re-sep"></span><button class="re-chip" id="reOpenLib" type="button">全部回复库 →</button>`;
  }

  function renderEntryBar() {
    const bar = $('#replyEntryBar'); if (!bar) return;
    bar.innerHTML = entryBarHtml();
    const inp = $('#reSearch', bar);
    const doSearch = () => { S.entryQ = inp.value.trim(); if (!S.entryQ) { S.searchResults = null; renderAssist(); return; } runEntrySearch(S.entryQ); };
    $('#reSearchBtn', bar)?.addEventListener('click', doSearch);
    inp?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });
    inp?.addEventListener('input', () => { clearTimeout(bar._t); bar._t = setTimeout(() => { if (inp.value.trim().length >= 2) { S.entryQ = inp.value.trim(); runEntrySearch(S.entryQ); } else if (!inp.value.trim()) { S.searchResults = null; renderAssist(); } }, 260); });
    $('#reRecommendBtn', bar)?.addEventListener('click', () => doRecommend());
    $('#reOpenLib', bar)?.addEventListener('click', () => H.setView('replylib'));
    $$('[data-use-card]', bar).forEach((btn) => btn.addEventListener('click', () => useCard(btn.dataset.useCard)));
  }

  async function runEntrySearch(q) {
    if (!S.chatJid) return;
    try { const r = await api(`/api/reply-library/cards?q=${encodeURIComponent(q)}&pageSize=8&customer_id=${encodeURIComponent(S.chatJid)}`); S.searchResults = r; S.assistTab = 'search'; renderAssist(); } catch (e) { toast(e.message); }
  }

  // ================= 简单快捷回复右栏（默认首次接待 / 推荐按需 / 分类 / 搜索 / 会话内缓存 / 预览 / 弹窗改写 / 确认发送） =================
  const QUICK_PH = /\{\{[^}]+\}\}/;
  function quickEsc(s) { return esc(s); }
  function quickStageLabel(id) {
    const s = (S.quick.stages || []).find((x) => x.id === id);
    return s ? `${s.id} ${s.name}` : (id || '');
  }
  function ensureQuickStages() {
    const q = S.quick;
    if (q.stages.length) return;
    if (Array.isArray(S.boot?.stages) && S.boot.stages.length) { syncQuickStagesFromBoot(S.boot); return; }
    if (q.bootLoading) return;
    if (q.bootFailedAt && Date.now() - q.bootFailedAt < 4000) return;
    q.bootLoading = true;
    ensureBoot().then((b) => {
      syncQuickStagesFromBoot(b);
      q.bootLoading = false;
      if (S.chatJid && !q.modal && q.stages.length) renderAssist(); // 阶段来源与回复库 bootstrap 合并为一次请求
    }).catch(() => { q.bootLoading = false; q.bootFailedAt = Date.now(); });
  }
  function quickKey(mode, stageId, search, page) {
    return `${mode}|${stageId || ''}|${String(search || '').trim().toLowerCase()}|${page}`;
  }
  function quickCacheKey(page) {
    const q = S.quick;
    return quickKey(q.mode, q.stageId, q.q, page);
  }
  function quickCacheSet(key, data) {
    const cache = S.quick.cache;
    cache.delete(key); cache.set(key, data);
    while (cache.size > QUICK_CACHE_MAX) cache.delete(cache.keys().next().value);
  }
  function quickRestoreFocus(q) {
    if (!q.focusSearch) return;
    q.focusSearch = false;
    const inp = $('#qrSearch'); if (!inp) return;
    inp.focus({ preventScroll: true }); try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch {}
  }
  function quickInvalidateRecent() {
    for (const k of [...S.quick.cache.keys()]) if (k.startsWith('recent|')) S.quick.cache.delete(k);
  }
  function quickPatchFavorite(id, favorite) {
    const q = S.quick;
    for (const [key, val] of [...q.cache.entries()]) {
      if (key.startsWith('fav|')) { q.cache.delete(key); continue; }
      val.items = (val.items || []).map((c) => (c.id === id ? { ...c, favorite: !!favorite } : c));
    }
  }
  function quickResetToDefault() {
    const q = S.quick;
    q.loadSeq += 1; q.recSeq += 1; clearTimeout(q.timer);
    q.mode = 'all'; q.q = ''; q.stageId = QUICK_DEFAULT_STAGE;
    q.list = []; q.total = 0; q.page = 1; q.pages = 1; q.hasMore = false;
    q.loading = false; q.recLoading = false; q.rec = null; q.recError = ''; q.loadError = ''; q.focusSearch = false;
  }
  function quickSetTab(tab) {
    const q = S.quick;
    clearTimeout(q.timer);
    // 切走时立即作废在途请求，避免旧 Tab 的迟到推荐/列表回包覆盖当前视图
    q.loadSeq += 1; q.recSeq += 1;
    q.loading = false; q.recLoading = false;
    q.mode = tab; q.page = 1; q.list = []; q.total = 0; q.pages = 1; q.hasMore = false;
    q.loadError = ''; q.recError = '';
    if (tab === 'recs') {
      q.rec = null; // 不保留旧推荐，点开“推荐”时按当前对话重新匹配
      if (S.chatJid) quickLoadRecs(); else renderAssist();
    } else if (S.chatJid) {
      quickLoadCards(true); // 命中缓存同步渲染，未命中才显示加载态，避免无意义整块重绘
    } else renderAssist();
  }
  async function quickLoadCards(reset = true) {
    const q = S.quick; if (!S.chatJid || q.mode === 'recs') return;
    const page = reset ? 1 : q.page;
    if (reset) { q.page = 1; q.list = []; q.total = 0; q.pages = 1; q.hasMore = false; }
    const key = quickCacheKey(page);
    // 普通卡片列表不依赖客户；跨会话与重复筛选直接复用本次会话内缓存，毫秒级切换
    const cached = q.cache.get(key);
    if (cached) {
      q.loadSeq += 1; q.loading = false; q.loadError = '';
      q.list = reset ? cached.items.slice() : q.list.concat(cached.items);
      q.total = cached.total; q.page = cached.page || page; q.pages = cached.pages || 1; q.hasMore = !!cached.hasMore;
      if (reset) renderAssist(); else renderAssistKeepScroll();
      quickRestoreFocus(q);
      return;
    }
    const seq = ++q.loadSeq;
    const epoch = q.cacheEpoch;
    q.loading = true; q.loadError = '';
    if (reset) renderAssist(); else renderAssistKeepScroll();
    let p = q.inflight.get(key);
    if (!p) {
      const params = new URLSearchParams();
      const mode = q.mode;
      if (mode === 'general') params.set('scope', 'general');
      if (mode === 'bags') params.set('scope', 'bags');
      if (mode === 'fav') params.set('favorite', '1');
      if (mode === 'recent') params.set('recent', '1');
      if (q.stageId) params.set('stage_id', q.stageId);
      if (q.q) params.set('q', q.q);
      params.set('page', String(page)); params.set('pageSize', '30');
      p = api('/api/reply-library/quick/cards?' + params.toString()).then((r) => {
        const data = { items: r.items || [], total: r.total || 0, page: r.page || page, pages: r.pages || 1, hasMore: !!r.hasMore };
        if (epoch === q.cacheEpoch) quickCacheSet(key, data); // 管理页刷新后旧请求不得回填缓存
        return data;
      }).finally(() => { if (q.inflight.get(key) === p) q.inflight.delete(key); });
      q.inflight.set(key, p);
    }
    try {
      const r = await p;
      if (seq !== q.loadSeq) return; // 新请求/切换视图后丢弃迟到响应；列表与客户无关，切客户不重复拉取
      if (epoch !== q.cacheEpoch) { quickLoadCards(reset); return; } // 缓存代次已更新，按新数据重取一次
      q.list = reset ? r.items.slice() : q.list.concat(r.items);
      q.total = r.total || q.list.length; q.page = r.page || page; q.pages = r.pages || 1;
      q.hasMore = !!r.hasMore; q.loadError = '';
    } catch (e) {
      if (seq === q.loadSeq) {
        if (!reset) q.page = Math.max(1, page - 1); // 加载更多失败回退页码，避免重试跳页
        q.loadError = e.message || '加载快捷回复失败'; toast(q.loadError, 3600);
      }
    }
    finally { if (seq === q.loadSeq) { q.loading = false; if (reset) renderAssist(); else renderAssistKeepScroll(); quickRestoreFocus(q); } }
  }
  async function quickLoadRecs() {
    const q = S.quick; const jid = S.chatJid; if (!jid || q.mode !== 'recs') return;
    const seq = ++q.recSeq; q.recLoading = true; q.recError = ''; renderAssist();
    try {
      const r = await api('/api/reply-library/quick/recommend', { method: 'POST', body: { customer_id: jid, opportunity_id: S.opportunityId || '' } });
      if (seq !== q.recSeq || S.chatJid !== jid || q.mode !== 'recs') return;
      q.rec = r; q.recError = '';
    } catch (e) { if (seq === q.recSeq && S.chatJid === jid && q.mode === 'recs') { q.recError = e.message || '推荐失败'; toast(q.recError, 3600); } }
    finally { if (seq === q.recSeq) { q.recLoading = false; renderAssist(); } }
  }
  function quickCardPreview(card, rendered) {
    const zh = rendered?.rendered_zh || rendered?.zh || card.zh || '';
    const en = rendered?.rendered_en || rendered?.en || card.en || '';
    const ph = QUICK_PH.test(en) || QUICK_PH.test(zh);
    const stageName = card.stage_id ? (card.stage_name ? `${card.stage_id} ${card.stage_name}` : quickStageLabel(card.stage_id)) : '';
    return `<div class="qr-card${ph ? ' has-ph' : ''}" role="button" tabindex="0" data-qcard="${quickEsc(card.id)}">
      <div class="qr-card-top"><span class="qr-card-title">${quickEsc(card.title_zh || card.id)}</span><span class="qr-card-flags">${card.favorite ? '<span class="qr-star" title="已收藏">★</span>' : ''}${ph ? '<span class="qr-tag warn">含占位符</span>' : ''}</span></div>
      <div class="qr-card-meta"><span class="qr-tag">${card.scope === 'bags' ? '箱包' : '通用'}</span>${stageName ? `<span class="qr-tag">${quickEsc(stageName)}</span>` : ''}${rendered?.reason ? '<span class="qr-tag rec">推荐</span>' : ''}</div>
      <div class="qr-prev-zh"><b>中</b>${quickEsc(zh)}</div>
      <div class="qr-prev-en"><b>EN</b>${quickEsc(en)}</div>
      <div class="qr-card-hint">点击预览 / 改写 / 发送</div>
    </div>`;
  }

  function syncAssistToggle() {
    const btn = $('#btnReplyAssist'); const p = $('#replyAssistPanel'); if (!btn) return;
    btn.setAttribute('aria-expanded', p && !S.assistHidden && !p.classList.contains('hidden') ? 'true' : 'false');
  }
  function openQuickAssist(focusSelect = false) {
    S.assistHidden = false;
    const p = $('#replyAssistPanel'); if (p) p.classList.remove('hidden');
    const q = S.quick;
    // 折叠期间已预加载默认列表则直接渲染缓存；未加载/加载失败才重新请求
    if (S.chatJid && q.mode !== 'recs' && !q.list.length && !q.loading && !q.loadError) quickLoadCards(true);
    else renderAssist();
    if (S.chatJid) {
      const inp = $('#qrSearch');
      if (inp) { inp.focus({ preventScroll: true }); if (focusSelect) inp.select(); }
    }
  }
  function closeQuickAssist() {
    S.assistHidden = true;
    const p = $('#replyAssistPanel'); if (p) p.classList.add('hidden');
    syncAssistToggle();
    const btn = $('#btnReplyAssist'); if (btn) btn.focus({ preventScroll: true });
  }
  function renderAssist() {
    const panel = $('#replyAssistPanel'); if (!panel) return;
    const q = S.quick;
    if (S.assistHidden) { panel.classList.add('hidden'); syncAssistToggle(); return; }
    panel.classList.remove('hidden');
    if (!S.chatJid) { panel.innerHTML = '<div class="rl-empty">先选择左侧客户会话，再使用快捷回复。</div>'; syncAssistToggle(); return; }
    ensureQuickStages(); // 仅在已登录且已进入客户会话后拉取阶段，避免登录前 401
    const c = S.ctx?.contact || H.getContact() || {};
    const tabs = [['all', '全部'], ['recs', '推荐'], ['general', '通用'], ['bags', '箱包'], ['fav', '★ 收藏'], ['recent', '最近']];
    const recMode = q.mode === 'recs';
    let listHtml = '';
    if (recMode) {
      if (q.recLoading && !q.rec) listHtml = '<div class="qr-loading">正在从快捷回复库匹配最近对话…</div>';
      else if (q.recError && !q.rec) listHtml = `<div class="qr-error">${quickEsc(q.recError)}<div><button type="button" class="btn sm" id="qrRetryRec">重试推荐</button></div></div>`;
      else if (!q.rec) listHtml = '<div class="qr-empty">暂无推荐。<div><button type="button" class="btn sm" id="qrRetryRec">加载推荐</button></div></div>';
      else {
        const items = q.rec.items || [];
        if (q.rec.engine) {
          listHtml += `<div class="qr-rec-note">本地检索最近 ${(q.rec.recent_messages || []).length} 条对话 · 不调用 AI${q.rec.query_excerpt ? ` · 关键词：${quickEsc(q.rec.query_excerpt.slice(0, 60))}` : ''}</div>`;
        }
        listHtml += items.length ? items.map((card) => quickCardPreview(card, { rendered_zh: card.rendered_zh, rendered_en: card.rendered_en, reason: 'rec' })).join('')
          : '<div class="qr-empty">未找到匹配快捷回复，请到「全部」或分类中查找。</div>';
      }
    } else {
      if (q.loading && !q.list.length) listHtml = '<div class="qr-loading">加载中…</div>';
      else if (q.loadError && !q.list.length) listHtml = `<div class="qr-error">${quickEsc(q.loadError)}<div><button type="button" class="btn sm" id="qrRetryCards">重试加载</button></div></div>`;
      else if (!q.list.length) listHtml = '<div class="qr-empty">没有匹配的快捷回复，换个分类或搜索词。</div>';
      else listHtml = q.list.map((card) => quickCardPreview(card)).join('');
      if (q.hasMore && !q.loadError) listHtml += `<button type="button" class="btn sm qr-more" id="qrMore" ${q.loading ? 'disabled' : ''}>${q.loading ? '加载中…' : '加载更多'}</button>`;
    }
    const cnt = recMode
      ? (q.recLoading && !q.rec ? '匹配中…' : `${q.rec?.items?.length || 0} 条推荐`)
      : (q.loading && !q.list.length ? '加载中…' : `共 ${q.total || q.list.length} 条`);
    panel.innerHTML = `<div class="qr-panel">
      <div class="qr-head"><div class="qr-head-title">⚡ 快捷回复</div><div class="qr-head-sub" title="${quickEsc(c.name || c.phone || '')}">${quickEsc(c.name || c.phone || '未选客户')}</div><button class="qr-icon-btn" id="raToggle" type="button" title="收起快捷回复" aria-label="收起快捷回复">»</button></div>
      <div class="qr-tabs" role="tablist" aria-label="快捷回复分类">${tabs.map(([k, l]) => `<button type="button" role="tab" aria-selected="${q.mode === k}" class="qr-tab ${q.mode === k ? 'active' : ''}" data-qtab="${k}">${l}</button>`).join('')}</div>
      <div class="qr-search-row"><input id="qrSearch" class="qr-search" placeholder="搜索中英文 / 标题 / 关键词" value="${quickEsc(q.q)}"><button type="button" class="qr-search-clear${q.q ? '' : ' hidden'}" id="qrSearchClear" title="清空搜索" aria-label="清空搜索">×</button></div>
      <div class="qr-filter"><select id="qrStage" class="qr-stage" aria-label="按阶段筛选"><option value="">全部阶段 / 分类</option>${(q.stages || []).map((s) => `<option value="${quickEsc(s.id)}" ${q.stageId === s.id ? 'selected' : ''}>${quickEsc(s.id)} ${quickEsc(s.name)}</option>`).join('')}</select><span class="qr-count">${quickEsc(cnt)}</span></div>
      <div class="qr-list" id="qrList">${listHtml}</div>
    </div>`;
    syncAssistToggle();

    const markTab = () => $$('[data-qtab]', panel).forEach((b) => { const on = b.dataset.qtab === q.mode; b.classList.toggle('active', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
    $('#raToggle')?.addEventListener('click', () => closeQuickAssist());
    $$('[data-qtab]', panel).forEach((b) => b.addEventListener('click', () => quickSetTab(b.dataset.qtab)));
    const inp = $('#qrSearch');
    inp?.addEventListener('input', () => {
      q.q = inp.value;
      // 搜索时自动切到“全部”并清空阶段筛选，避免用户以为搜不到其实是旧筛选挡住
      if (q.mode !== 'all') { q.mode = 'all'; markTab(); }
      if (q.stageId) { q.stageId = ''; const st = $('#qrStage'); if (st) st.value = ''; }
      q.focusSearch = true;
      clearTimeout(q.timer);
      q.timer = setTimeout(() => quickLoadCards(true), 220);
    });
    inp?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(q.timer); q.focusSearch = true; quickLoadCards(true); } });
    $('#qrSearchClear')?.addEventListener('click', () => {
      q.q = ''; q.stageId = ''; q.focusSearch = true;
      if (q.mode !== 'all') q.mode = 'all';
      const st = $('#qrStage'); if (st) st.value = '';
      markTab(); quickLoadCards(true);
    });
    $('#qrStage')?.addEventListener('change', (e) => {
      q.stageId = e.target.value || '';
      if (q.mode === 'recs') q.mode = 'all';
      markTab(); q.focusSearch = true; quickLoadCards(true);
    });
    const list = $('#qrList');
    $('#qrRetryRec')?.addEventListener('click', () => quickLoadRecs());
    $('#qrRetryCards')?.addEventListener('click', () => quickLoadCards(true));
    list?.addEventListener('click', (e) => {
      const more = e.target.closest('#qrMore');
      if (more) { if (q.loading) return; q.page += 1; quickLoadCards(false); return; }
      const card = e.target.closest('[data-qcard]');
      if (card) quickOpenCard(card.dataset.qcard);
    });
    list?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('[data-qcard]');
      if (!card) return;
      e.preventDefault(); quickOpenCard(card.dataset.qcard);
    });
  }
  function renderAssistKeepScroll() {
    const top = $('#qrList')?.scrollTop || 0;
    renderAssist();
    const next = $('#qrList'); if (next && top) next.scrollTop = top;
  }
  function syncAssistHeader() {
    const sub = $('#replyAssistPanel .qr-head-sub'); if (!sub) return;
    const c = S.ctx?.contact || H.getContact() || {};
    const label = c.name || c.phone || '未选客户';
    if (sub.textContent !== label) { sub.textContent = label; sub.title = label; }
  }

  function renderQuickModal() {
    const m = S.quick.modal;
    let el = $('#qrModal');
    if (!m) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div'); el.id = 'qrModal';
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-qrclose]')) closeQuickModal();
      });
      document.body.appendChild(el);
    }
    if (m.loading) {
      el.innerHTML = '<div class="qr-modal-back" data-qrclose></div><div class="qr-modal-card qr-modal-loading"><div class="qr-modal-head"><div class="qr-modal-title"><b>载入快捷回复…</b></div><button type="button" class="qr-icon-btn" data-qrclose title="关闭">×</button></div><div class="qr-loading">正在载入，请稍候…</div></div>';
      return;
    }
    const meta = [m.scope === 'bags' ? '箱包' : '通用', m.stage_name || quickStageLabel(m.stage_id), m.scene_title].filter(Boolean).map((x) => `<span class="qr-tag">${quickEsc(x)}</span>`).join('');
    el.innerHTML = `<div class="qr-modal-back" data-qrclose></div>
      <div class="qr-modal-card" role="dialog" aria-modal="true" aria-label="改写并确认发送">
        <div class="qr-modal-head"><div class="qr-modal-title"><b>${quickEsc(m.title || '快捷回复')}</b><span class="qr-modal-meta">${meta}</span></div><button type="button" class="qr-fav-btn" id="qmFav" title="收藏/取消收藏" ${m.sending || m.favBusy ? 'disabled' : ''}>${m.favBusy ? '处理中…' : (m.favorite ? '★ 已收藏' : '☆ 收藏')}</button><button type="button" class="qr-icon-btn" data-qrclose title="关闭" ${m.sending ? 'disabled' : ''}>×</button></div>
        <div class="qr-modal-body">
          <div class="qr-modal-tip">中文只作内部对照；确认后客户只收到英文文本，不发送任何附件。请人工核对称呼、产品、价格与数量。</div>
          ${m.note ? `<div class="qr-modal-note">${quickEsc(m.note)}</div>` : ''}
          <label class="qr-field"><span>中文（内部对照）</span><textarea id="qmZh" rows="4" placeholder="填写中文内容" ${m.translating ? 'readonly' : ''}>${quickEsc(m.zh || '')}</textarea></label>
          <div class="qr-trans-row"><button type="button" class="btn sm" id="qmZh2En" ${m.translating ? 'disabled' : ''}>${m.translating === 'en' ? '翻译中…' : '中 → 英'}</button><button type="button" class="btn sm" id="qmEn2Zh" ${m.translating ? 'disabled' : ''}>${m.translating === 'zh' ? '翻译中…' : '英 → 中'}</button><span class="qr-trans-hint">翻译后仍需人工改写核对</span></div>
          <label class="qr-field"><span>英文（客户可见）</span><textarea id="qmEn" rows="6" class="en" placeholder="客户将收到这里的英文内容" ${m.translating ? 'readonly' : ''}>${quickEsc(m.en || '')}</textarea></label>
          <div class="qr-modal-err" id="qmError">${quickEsc(m.error || '')}</div>
          <div class="qr-modal-actions">${S.quick.canSend === false ? '<span class="qr-trans-hint">当前账号只读，不能发送</span>' : ''}<button type="button" class="btn sm" id="qmCancel" ${m.sending ? 'disabled' : ''}>取消</button><button type="button" class="btn sm primary" id="qmSend" ${m.sending || m.translating || S.quick.canSend === false ? 'disabled' : ''}>${m.sending ? '发送中…' : '确认发送'}</button></div>
        </div>
      </div>`;
    const zhEl = $('#qmZh'); const enEl = $('#qmEn');
    zhEl?.addEventListener('input', () => {
      if (S.quick.modal) { S.quick.modal.zh = zhEl.value; S.quick.modal.note = ''; S.quick.modal.error = ''; }
      const er = $('#qmError'); if (er) er.textContent = '';
    });
    enEl?.addEventListener('input', () => {
      if (S.quick.modal) { S.quick.modal.en = enEl.value; S.quick.modal.note = ''; S.quick.modal.error = ''; }
      const er = $('#qmError'); if (er) er.textContent = '';
    });
    $('#qmCancel')?.addEventListener('click', () => closeQuickModal());
    $('#qmFav')?.addEventListener('click', quickToggleFav);
    $('#qmZh2En')?.addEventListener('click', () => quickTranslateModal('zh', 'en'));
    $('#qmEn2Zh')?.addEventListener('click', () => quickTranslateModal('en', 'zh'));
    $('#qmSend')?.addEventListener('click', quickSendModal);
  }
  function closeQuickModal(force = false) {
    if (!force && S.quick.modal?.sending) return; // 发送请求在途时禁止关闭，避免已发出的消息被当成未发送
    S.quick.modal = null; const el = $('#qrModal'); if (el) el.remove();
  }

  async function quickToggleFav() {
    const m = S.quick.modal; if (!m || !m.id || m.favBusy || m.loading) return;
    const jid = S.chatJid, seq = S.reqSeq, mid = m.id;
    m.favBusy = true; m.error = ''; renderQuickModal();
    try {
      const r = await api(`/api/reply-library/cards/${encodeURIComponent(mid)}/favorite`, { method: 'POST', body: {} });
      if (S.chatJid !== jid || S.reqSeq !== seq || S.quick.modal !== m) return; // 迟到响应不得覆盖重新打开的弹窗
      m.favorite = !!r.favorite; m.favBusy = false; m.error = '';
      const q = S.quick;
      [q.list, q.rec?.items || []].forEach((arr) => (arr || []).forEach((c) => { if (c.id === mid) c.favorite = !!r.favorite; }));
      quickPatchFavorite(mid, r.favorite);
      if (q.mode === 'fav' && !r.favorite) { q.list = q.list.filter((c) => c.id !== mid); q.total = Math.max(0, q.total - 1); }
      renderQuickModal(); renderAssistKeepScroll();
      toast(r.favorite ? '已收藏到快捷回复' : '已取消收藏', 1800);
    } catch (e) {
      if (S.chatJid === jid && S.reqSeq === seq && S.quick.modal === m) { m.favBusy = false; m.error = e.message || '收藏操作失败'; renderQuickModal(); }
    }
  }

  async function quickOpenCard(id) {
    const jid = S.chatJid; if (!jid) { toast('请先选择客户会话'); return; }
    const seq = S.reqSeq;
    const modal = { id, loading: true, zh: '', en: '', title: '', favorite: false, favBusy: false, sending: false, translating: '', error: '', note: '' };
    S.quick.modal = modal;
    renderQuickModal();
    try {
      const r = await api(`/api/reply-library/quick/cards/${encodeURIComponent(id)}?customer_id=${encodeURIComponent(jid)}&opportunity_id=${encodeURIComponent(S.opportunityId || '')}`);
      if (S.chatJid !== jid || S.reqSeq !== seq || S.quick.modal !== modal) return; // 关闭/重开同一张卡时也要丢弃旧回包
      const ca = r.card || {};
      S.quick.modal = {
        id, title: ca.title_zh || id, scope: ca.scope, stage_id: ca.stage_id, stage_name: ca.stage_name, scene_title: ca.scene_title,
        zh: r.zh || '', en: r.en || '', original_zh: r.original_zh || '', original_en: r.original_en || '',
        favorite: !!ca.favorite, favBusy: false,
        loading: false, sending: false, translating: '', error: '',
        note: ((r.zh || '') !== (r.original_zh || '') || (r.en || '') !== (r.original_en || '')) ? '已按当前客户资料自动填充已知信息，请逐项核对' : '',
      };
      renderQuickModal();
      const ta = $('#qmZh'); if (ta) ta.focus();
    } catch (e) {
      if (S.chatJid === jid && S.reqSeq === seq && S.quick.modal === modal) { closeQuickModal(true); toast(e.message || '载入快捷回复失败', 4000); }
    }
  }

  async function quickTranslateModal(from, to) {
    const m = S.quick.modal; if (!m || m.translating) return;
    const src = from === 'zh' ? ($('#qmZh')?.value ?? m.zh) : ($('#qmEn')?.value ?? m.en);
    const text = String(src || '').trim();
    if (!text) { m.error = '请先填写要翻译的内容'; renderQuickModal(); return; }
    if (QUICK_PH.test(text)) { m.error = '文案里还有未填写的 {{占位符}}，请先填写或删除后再翻译'; renderQuickModal(); return; }
    const jid = S.chatJid, seq = S.reqSeq;
    m.translating = to; m.error = ''; renderQuickModal();
    try {
      const r = await api('/api/reply-library/quick/translate', { method: 'POST', body: { text, from, to } });
      if (S.chatJid !== jid || S.reqSeq !== seq || S.quick.modal !== m) return;
      m[to === 'en' ? 'en' : 'zh'] = r.text || '';
      m.translating = '';
      m.note = `已${to === 'en' ? '译为英文' : '译为中文'}（${r.provider || '本地'}），请人工核对`;
      renderQuickModal();
    } catch (e) {
      if (S.chatJid === jid && S.reqSeq === seq && S.quick.modal === m) { m.translating = ''; m.error = e.message || '翻译失败，请手动填写'; renderQuickModal(); }
    }
  }

  async function quickSendModal() {
    const m = S.quick.modal; if (!m || m.sending || m.loading || m.translating || S.quick.canSend === false) return;
    const zh = String($('#qmZh')?.value ?? m.zh ?? '').trim();
    const en = String($('#qmEn')?.value ?? m.en ?? '').trim();
    m.zh = zh; m.en = en;
    const fail = (msg) => { if (S.quick.modal === m) { m.error = msg; renderQuickModal(); } };
    if (!zh) return fail('中文内容不能为空');
    if (!en) return fail('英文内容不能为空');
    if (zh.length > 4000) return fail('中文内容过长（最多 4000 字）');
    if (en.length > 4000) return fail('英文内容过长（最多 4000 字）');
    if (QUICK_PH.test(zh) || QUICK_PH.test(en)) return fail('文案里还有未填写的 {{占位符}}，请填写完整后再发送');
    if (/[\u4e00-\u9fff]/.test(en)) return fail('发给客户的英文里不能夹带中文，请修改后再发送');
    const jid = S.chatJid, seq = S.reqSeq, mid = m.id;
    if (!jid) return fail('请先选择客户会话');
    m.sending = true; m.error = ''; renderQuickModal();
    try {
      const r = await api('/api/reply-library/quick/send', { method: 'POST', body: { customer_id: jid, card_id: mid, zh_text: zh, en_text: en } });
      if (S.chatJid !== jid || S.reqSeq !== seq || S.quick.modal !== m) return; // 迟到响应不得污染新客户
      closeQuickModal(true);
      toast(r.simulated ? '已模拟发送（本地测试通道，未触达真实客户）' : '已发送', 3200);
      try { H.onQuickReplySent?.(r.message); } catch {}
      S.quick.rec = null; // 已产生新消息，旧推荐作废；未点开“推荐”时不自动拉取
      quickInvalidateRecent(); // “最近”顺序已变化，其它分类列表内容未变，不整库重载
      if (S.quick.mode === 'recs') quickLoadRecs();
      else if (S.quick.mode === 'recent') quickLoadCards(true);
      loadContext().then(() => { if (S.chatJid === jid) syncAssistHeader(); }).catch(() => {});
    } catch (e) {
      if (S.chatJid === jid && S.reqSeq === seq && S.quick.modal === m) { m.sending = false; m.error = e.message || '发送失败'; renderQuickModal(); }
    }
  }

  function renderAssistRecs(body) {
    const b = S.boot;
    let h = `<div class="ra-hint">推荐区：全程本地规则与 BM25 检索，不调用 AI，不消耗 Token。先选卡生成中英草稿，再由你确认配对与模拟发送；刷新或选卡不会自动覆盖输入。</div>
      <div class="ra-row" style="display:flex;gap:5px;align-items:center;margin-bottom:7px"><button class="btn sm primary-ghost" id="raRecommend" ${S.recLoading ? 'disabled' : ''}>${S.recLoading ? '推荐中…' : '✨ 推荐当前对话'}</button><span class="why">本地零 Token · Alt+1/2/3 仅选用草稿不发送</span></div>`;
    if (S.rec) {
      const r = S.rec;
      if (r.block_outbound) {
        h += `<div class="rl-msg err"><b>外发已阻断：</b>${esc(r.block_reason === 'customer_explicit_stop' ? '客户明确要求停止联系' : '客户明确要求非英语，英文外发已阻断')}。${r.expected_task === 'suppress_and_cancel' ? '系统已自动取消待发队列并停止沉默跟进。' : '请人工确认目标语言后再生成对应语言草稿。'}</div>`;
      } else {
        h += `<div class="ra-hint">${r.mode === 'model-sim' ? '模拟模型' : '本地检索'} · 可选 ${r.eligible_count} 张 · 因未知条件禁用 ${r.blocked_count} 张 ${r.cached ? '· 命中缓存' : ''}${r.context_changed ? ' · 上下文已变化已刷新' : ''}</div>`;
      }
      if (r.hard_signals?.requires_human) h += `<div class="rl-msg warn">检测到真人请求 / 付款或投诉风险：已自动暂停 AI 接待与沉默跟进，并生成待人工事项。</div>`;
      if (r.actions?.length) h += r.actions.map((a) => `<div class="ra-cand"><div class="ra-cand-top"><span class="rl-id">${esc(a.id)}</span><span class="ra-cand-title">${esc(a.title_zh)}</span><span class="rl-badge warn">内部动作 · 不可发送</span></div><div class="zh">${esc(a.rendered_zh)}</div><div class="why">动作类型：${esc(a.action_type)}（仅内部执行，不产生客户外发文案）</div><div class="ra-row"><button class="btn sm ra-action" data-action-card="${esc(a.id)}" data-action-type="${esc(a.action_type)}">按动作类型处理</button></div></div>`).join('');
      if (r.candidates?.length) h += r.candidates.map((c) => `<div class="ra-cand"><div class="ra-cand-top"><span class="rl-id">${esc(c.id)}</span><span class="ra-cand-title">${esc(c.title_zh)}</span>${c.gray ? `<span class="rl-badge warn">灰卡·${c.status === 'seed_review' ? '待审批不可发送' : '已停用'}</span>` : ''}${c.task_on_confirm ? `<span class="rl-badge warn">${esc(c.task_on_confirm)}</span>` : ''}${c.asset_request ? `<span class="rl-badge ${c.asset_ready ? 'ok' : 'warn'}">素材:${esc(c.asset_request)}${c.asset_ready ? '' : ' 未批准'}</span>` : ''}</div><div class="zh">${esc(c.rendered_zh)}</div><div class="en">${esc(c.rendered_en)}</div>${c.unresolved?.length ? `<div class="why">⚠ 未填变量：${esc(c.unresolved.join('、'))}</div>` : ''}<div class="why">相关度 ${esc(c.score)} · ${esc(c.scene_title || c.scene_id)} ${c.outbound_allowed ? '· 点击生成草稿' : '· 当前不可外发'}</div><div class="ra-row"><button class="btn sm primary-ghost" data-new-draft="${esc(c.id)}" ${c.asset_ready && c.outbound_allowed ? '' : 'disabled title="待审批/已停用或素材未批准，不可生成外发草稿"'}>${c.outbound_allowed ? '生成双语草稿' : '不可外发（待审批/停用）'}</button>${!c.outbound_allowed ? '<span class="why">请管理员在回复库中审核启用该卡</span>' : (!c.asset_ready ? '<span class="why">素材未批准，已禁用</span>' : '')}</div></div>`).join('');
      else if (!r.actions?.length) h += '<div class="rl-msg warn">当前没有满足全部门槛与变量的可发送卡片。请补充客户已知信息或先问清未知条件。</div>';
      if (r.blocked_summary?.length) h += `<div class="ra-hint">禁用原因（未知条件不猜测）：<br>${r.blocked_summary.map((x) => `· ${esc(x.reason)} <b>${x.count}</b>`).join('<br>')}</div>`;
    }
    if (S.draft) h += renderDraftBox();
    body.innerHTML = h;
    $('#raRecommend')?.addEventListener('click', doRecommend);
        $$('[data-new-draft]', body).forEach((btn) => btn.addEventListener('click', () => createDraftFromCardId(btn.dataset.newDraft)));
    $$('[data-action-card]', body).forEach((btn) => btn.addEventListener('click', async () => {
      const at = String(btn.dataset.actionType || ''); const jid = S.chatJid; if (!jid) return;
      try {
        if (at === 'stop_contact') {
          if (!confirm('确认执行“停止联系”动作？将立即撤销待发队列并永久停止沉默跟进。')) return;
          const r = await api(`/api/reply-library/customers/${encodeURIComponent(jid)}/stop-followup`, { method: 'POST', body: { reason: '内部动作卡：客户明确停联' } });
          toast(`已停止联系并取消待发 ${r.canceled_outbox} 条`, 4200);
        } else if (at === 'cancel_pending_outbox') {
          if (!confirm('仅取消当前待发队列？不会为客户打上永久停联标记。')) return;
          const r = await api(`/api/reply-library/customers/${encodeURIComponent(jid)}/cancel-outbox`, { method: 'POST', body: { reason: '内部动作卡：仅撤销待发队列' } });
          toast(`已撤销待发队列 ${r.canceled_outbox} 条（未改变停联状态）`, 4200);
        } else if (at === 'open_stop_audit') {
          toast('停联审计已记录；已暂停外发。请在“待人工事项”中查看任务与证据，本动作不额外修改客户状态。', 4600);
        } else if (at === 'prepare_requested_language') {
          toast('已记录客户非英语请求：英文外发保持阻断，请在“待人工事项”安排对应语言人员，不会误标为停联。', 4600);
        } else {
          toast('未识别的内部动作类型：' + at + '（未执行任何修改）', 4200);
        }
        await loadContext(); renderAssist();
      } catch (e) { toast(e.message, 4200); }
    }));
    bindDraftBox(body);
  }

  function renderAssistSearch(body) {
    const r = S.searchResults;
    let h = `<div class="ra-hint">搜索“${esc(S.entryQ)}” · 共 ${r?.total ?? 0} 条（含可用性校验；未知条件会禁用并说明原因）。</div>`;
    if (!r?.items?.length) h += '<div class="rl-empty">没有匹配结果</div>';
    else h += r.items.map((c) => `<div class="ra-cand"><div class="ra-cand-top"><span class="rl-id">${esc(c.id)}</span><span class="ra-cand-title">${esc(c.title_zh)}</span><span class="rl-badge ${c.eligible ? 'ok' : 'bad'}">${c.eligible ? '可用' : '已禁用'}</span></div><div class="zh">${esc(c.zh)}</div><div class="en">${esc(c.en)}</div>${c.disabled_reasons?.length ? `<div class="why">${esc(c.disabled_reasons.join('；'))}</div>` : ''}<div class="ra-row"><button class="btn sm primary-ghost" data-new-draft="${esc(c.id)}" ${c.eligible ? '' : 'disabled'}>生成双语草稿</button><button class="btn sm" data-fav="${esc(c.id)}">${c.favorite ? '取消收藏' : '★ 收藏'}</button></div></div>`).join('');
    if (S.draft) h += renderDraftBox();
    body.innerHTML = h;
    $$('[data-new-draft]', body).forEach((btn) => btn.addEventListener('click', () => createDraftFromCardId(btn.dataset.newDraft)));
    $$('[data-fav]', body).forEach((btn) => btn.addEventListener('click', async () => { try { await api(`/api/reply-library/cards/${encodeURIComponent(btn.dataset.fav)}/favorite`, { method: 'POST', body: {} }); await loadBoot(); runEntrySearch(S.entryQ); renderEntryBar(); } catch (e) { toast(e.message); } }));
    bindDraftBox(body);
  }

  function renderAssistInfo(body) {
    const ctx = S.ctx;
    if (!ctx || ctx.error) { body.innerHTML = `<div class="rl-msg err">${esc(ctx?.error || '上下文加载失败')}</div>`; return; }
    const d = ctx.derived || {};
    const entries = Object.entries(d.values || {});
    const manager = !!S.boot?.permissions?.manage;
    body.innerHTML = `<div class="ra-hint">当前会话上下文（只从聊天记录和已核实信息推导；未知不猜测）。</div>
      <div class="ra-hint"><b>客户状态：</b>沉默跟进 ${ctx.contact.ai_followup_on ? '开' : '关'} · 暂停标记 ${ctx.contact.ai_followup_hold ? '是(' + esc(ctx.contact.ai_followup_hold_reason || '') + ')' : '否'} · 人工需要 ${ctx.contact.needs_human ? '是' : '否'}</div>
      ${(d.risks && (d.risks.explicit_stop || d.risks.human_requested || d.risks.complaint_or_payment_risk || d.risks.non_english_requested)) ? `<div class="rl-msg err">风险信号：${d.risks.explicit_stop ? '客户要求停止联系；' : ''}${d.risks.human_requested ? '客户要求真人；' : ''}${d.risks.complaint_or_payment_risk ? '投诉/付款风险；' : ''}${d.risks.non_english_requested ? '客户要求非英语；' : ''}</div>` : ''}
      ${ctx.contact.ai_followup_hold_reason === 'customer_stop' && manager ? `<div class="ra-row"><button class="btn sm" id="raResume">恢复停联（需二次确认）</button></div>` : ''}
      <h4 style="font-size:12px;color:#a9c2ff;margin:8px 0 5px">已知变量</h4>
      <div class="ra-ev">${entries.length ? entries.map(([k, v]) => `<div class="ra-ev-item"><b>${esc(k)}</b><span>${esc(v)}</span></div>`).join('') : '<div class="ra-hint">暂无</div>'}</div>
      <h4 style="font-size:12px;color:#a9c2ff;margin:8px 0 5px">已核实条件（true）</h4>
      <div class="ra-hint">${(d.true_conditions || []).length ? d.true_conditions.map((x) => `<span class="rl-badge">${esc(x)}</span>`).join(' ') : '暂无'}</div>
      <h4 style="font-size:12px;color:#a9c2ff;margin:8px 0 5px">人工补充已知条件</h4>
      <div class="ra-hint">${manager ? '主管可写入普通事实与审批类证据；订单量/报价/价格类证据必须绑定商机（opportunity_id）。' : '销售只能记录普通事实（如客户偏好/语言）；订单量/报价/价格/政策类商务承诺只能由主管录入，且需绑定商机。'}</div>
      <div class="ra-row" style="display:flex;gap:4px;flex-wrap:wrap"><input id="evKey" placeholder="如 context.category_unknown（商务字段主管专用）" style="flex:1;min-width:110px;background:#0a1124;border:1px solid var(--line);border-radius:6px;color:var(--txt);padding:4px 6px;font-size:11.5px"><input id="evVal" placeholder="值（可空）" style="width:80px;background:#0a1124;border:1px solid var(--line);border-radius:6px;color:var(--txt);padding:4px 6px;font-size:11.5px"><select id="evState" style="background:#0a1124;border:1px solid var(--line);border-radius:6px;color:var(--txt2);font-size:11.5px"><option value="true">成立</option><option value="false">不成立</option><option value="unknown">未知</option></select><input id="evOpp" placeholder="商机ID（订单量/报价必填）" style="width:130px;background:#0a1124;border:1px solid var(--line);border-radius:6px;color:var(--txt);padding:4px 6px;font-size:11.5px"><button class="btn sm" id="evAdd">保存</button></div>
      <div class="ra-row"><button class="btn sm" id="raRefresh">刷新上下文</button></div>`;
    $('#raRefresh')?.addEventListener('click', async () => { await loadContext(); renderAssist(); });
    $('#raResume')?.addEventListener('click', async () => {
      if (!confirm('确认恢复该客户的沉默跟进？需要主管二次确认；若存在未结保护事项需先处理。')) return;
      try {
        const r = await api(`/api/reply-library/customers/${encodeURIComponent(S.chatJid)}/resume-followup`, { method: 'POST', body: { confirm: 'RESUME', scope: 'stop_followup' } });
        toast('已恢复沉默跟进（旧停联消息不会再次触发）', 4200); await loadContext(); renderAssist();
      } catch (e) { const d2 = e.data || {}; toast(e.message + (d2.tasks?.length ? '（未结：' + d2.tasks.map((t) => t.type).join('、') + '）' : ''), 5000); }
    });
    $('#evAdd')?.addEventListener('click', async () => { const key = $('#evKey').value.trim(); if (!key) return toast('请输入条件 key'); try { await api('/api/reply-library/evidence', { method: 'POST', body: { customer_id: S.chatJid, opportunity_id: $('#evOpp')?.value.trim() || '', items: [{ field_key: key, value: $('#evVal').value.trim(), state: $('#evState').value, source_type: manager ? 'manager_approved' : 'operator' }] } }); await loadContext(); toast('已保存已知条件'); renderAssist(); } catch (e) { const d2 = e.data || {}; toast(e.message + (d2.permissions ? '（需主管角色）' : ''), 4600); } });
  }

  function renderAssistTasks(body) {
    const ctx = S.ctx || {}; const tasks = ctx.tasks || [];
    body.innerHTML = `<div class="ra-hint">要求真人、付款疑点、重大投诉或客户停联时必须先停自动流程；报价核对待办在主管确认结案前一直保留。</div>
      ${tasks.length ? tasks.map((t) => `<div class="ra-cand"><div class="ra-cand-top"><span class="rl-badge ${t.status === 'pending' ? 'warn' : 'ok'}">${t.status === 'pending' ? '待处理' : '已接手·未结案'}</span><span class="ra-cand-title">${esc(t.type)}</span></div><div class="zh">${esc(t.reason || '')}</div>${t.status === 'pending' ? `<div class="ra-row"><button class="btn sm" data-ack="${t.id}">确认接手</button></div>` : ''}</div>`).join('') : '<div class="ra-hint">当前没有待人工事项。</div>'}
      <div class="ra-row"><button class="btn sm" id="raRefreshTask">刷新</button><button class="btn sm ra-stop" id="raStop">⛔ 停止沉默跟进（永久）</button></div>
      <div class="ra-hint">停止后会立即取消该客户的待发队列/沉默跟进，并写入客户明确停联标记；只有主管/老板二次确认才可恢复。</div>`;
    $('#raRefreshTask')?.addEventListener('click', async () => { await loadContext(); renderAssist(); });
    $$('[data-ack]', body).forEach((btn) => btn.addEventListener('click', async () => { try { await api(`/api/reply-library/tasks/${btn.dataset.ack}/acknowledge`, { method: 'POST', body: {} }); await loadContext(); renderAssist(); } catch (e) { toast(e.message); } }));
    $('#raStop')?.addEventListener('click', async () => { if (!confirm('确认停止该客户的沉默跟进？此操作会立即取消待发消息并标记为明确停联。')) return; try { const r = await api(`/api/reply-library/customers/${encodeURIComponent(S.chatJid)}/stop-followup`, { method: 'POST', body: { reason: '人工确认客户要求停止联系' } }); toast(`已停止：取消待发 ${r.canceled_outbox} 条`); await loadContext(); renderAssist(); } catch (e) { toast(e.message); } });
  }

  function renderAssistBookmarks(body, key, label) {
    const list = (S.boot && S.boot[key]) || [];
    let h = `<div class="ra-hint">${label}：按当前操作者记录，仅作为快捷入口，不代表客户同意；点“选用”填入双语草稿。</div>`;
    if (!list.length) h += `<div class="rl-empty">暂无${label}记录</div>`;
    else h += list.map((c) => `<div class="ra-cand"><div class="ra-cand-top"><span class="rl-id">${esc(c.id)}</span><span class="ra-cand-title">${esc(c.title_zh || c.id)}</span></div><div class="zh">${esc(c.zh || '')}</div><div class="ra-row"><button class="btn sm primary-ghost" data-use-bookmark="${esc(c.id)}">选用</button></div></div>`).join('');
    if (S.draft) h += renderDraftBox();
    body.innerHTML = h;
    $$('[data-use-bookmark]', body).forEach((b) => b.addEventListener('click', () => useCard(b.dataset.useBookmark)));
    bindDraftBox(body);
  }

  function renderAssistAssets(body) {
    const a = (S.boot && S.boot.settings && S.boot.settings.assets) || {};
    const products = Object.entries(a.products || {}).filter(([, v]) => v && (typeof v === 'string' || v.approved === true));
    const cats = Object.entries(a.categories || {}).filter(([, v]) => v && (typeof v === 'string' || v.approved === true));
    const files = (Array.isArray(a.files) ? a.files : []).filter((f) => f && f.approved === true && f.url);
    let h = `<div class="ra-hint">产品素材（只显示已批准原件）：${a.approved === true ? '素材库已批准' : '素材库尚未批准，相关素材卡会被禁用并提示缺失项'}。素材随所选推荐卡绑定发送，不可混发其他款。</div>`;
    if (products.length) h += products.map(([k, v]) => { const e = typeof v === 'string' ? { url: v, label: k } : v; const img = e.image || (Array.isArray(e.images) ? e.images[0] : ''); return `<div class="ra-cand"><div class="ra-cand-top"><span class="rl-id">${esc(k)}</span><span class="ra-cand-title">${esc(e.label || k)}</span><span class="rl-badge ${a.approved ? 'ok' : 'warn'}">${a.approved ? '已批准' : '待批准'}</span></div><div class="ra-row">${img ? `<img src="${esc(img)}" alt="${esc(k)}" style="width:74px;height:54px;object-fit:cover;border-radius:6px;border:1px solid var(--line)">` : ''}${e.url ? `<a class="btn sm" href="${esc(e.url)}" target="_blank" rel="noopener">产品链接</a>` : ''}</div></div>`; }).join('');
    else h += '<div class="rl-empty">暂无已批准产品素材</div>';
    if (cats.length) h += `<div class="ra-hint">分类：${cats.map(([k]) => esc(k)).join('、')}</div>`;
    if (files.length) h += `<div class="ra-hint">已批准单据/文件：${files.map((f) => esc(f.label || f.type || f.filename || f.url)).join('、')}</div>`;
    if (S.draft) h += renderDraftBox();
    body.innerHTML = h;
    bindDraftBox(body);
  }

  function renderDraftBox() {
    const d = S.draft; if (!d) return '';
    const ed = ensureDraftEdit();
    const v = S.draftVal || { ok: false, errors: [], warnings: [] };
    const cand = S.draftCandidate;
    return `<div class="ra-draft" id="raDraft"><div class="ra-cand-top"><b class="ra-cand-title">双语草稿</b><span class="rl-id">${esc(d.id)}</span><span class="rl-pill ${ed.dirty ? 'warn' : (d.synced || (d.sync_status === 'in_sync' && Number(d.zh_revision) === Number(d.paired_revision) && Number(d.en_revision) === Number(d.paired_revision)) ? 'ok' : 'warn')}">${ed.dirty ? '有未保存修改' : (d.sync_status === 'in_sync' ? '已配对' : esc(d.sync_status))} · zh${d.zh_revision}/en${d.en_revision}/pair${d.paired_revision}</span></div>
      <div class="ra-internal-note">🔒 内部中文气泡只留内部，不直接发给客户。客户只会收到这里经人工确认的英文；发送前如英文被改动必须重新核对并确认配对。</div>
      <label>中文（内部）<textarea id="dZh" rows="4">${esc(ed.zh_text)}</textarea></label>
      <label>确认英文（客户可见）<textarea id="dEn" rows="4" class="en-ta">${esc(ed.en_text)}</textarea></label>
      <div class="ra-row"><button class="btn sm" id="dSave">保存草稿</button><button class="btn sm" id="dZh2En">中文 → 英文（模拟翻译）</button><button class="btn sm" id="dEn2Zh">英文 → 中文（内部参考）</button><button class="btn sm primary-ghost" id="dPair">确认双语配对</button></div>
      ${cand ? `<div class="rl-msg warn"><b>候选译文（尚未应用到草稿，需人工核对）：</b><div style="margin:5px 0;white-space:pre-wrap">${esc(cand.text)}</div><div class="ra-row"><button class="btn sm primary-ghost" id="dApplyCand">采用此候选译文</button><button class="btn sm" id="dDropCand">放弃候选</button></div></div>` : ''}
      ${(d.asset_ids || []).length ? `<div class="ra-hint"><b>已绑定素材：</b>${d.asset_ids.map((a) => `<span class="rl-badge ok">${esc(a.label || a.type || '素材')}</span>`).join(' ')}</div>` : ''}
      <div class="ra-row"><button class="btn sm primary" id="dSend" ${v.ok && !ed.dirty ? '' : 'disabled'}>发送确认英文（模拟）</button><button class="btn sm" id="dCopy" ${ed.dirty ? 'disabled' : (v.ok ? '' : 'disabled')}>复制英文</button><button class="btn sm" id="dClear">关闭草稿</button></div>
      ${(v.risks || []).length ? `<div class="rl-msg warn"><b>关键商务信息复核：</b><br>${v.risks.map(esc).join('<br>')}<br><label style="display:flex;gap:5px;align-items:center;margin-top:5px;color:#fde68a"><input type="checkbox" id="dRiskOk" ${d.risk_ack && v.ok ? 'checked' : ''}> 我已逐项核对以上改动并确认与客户协商一致</label></div>` : ''}
      ${v.errors?.length ? `<div class="rl-msg err">${v.errors.map(esc).join('<br>')}</div>` : (ed.dirty ? `<div class="rl-msg warn">文本已修改但尚未保存/重新核对，发送、配对、翻译前会自动先保存最新文本。</div>` : `<div class="rl-msg ok">校验通过：中英文配对一致，可进行模拟发送。</div>`)}
      ${v.warnings?.length ? `<div class="rl-msg warn">${v.warnings.map(esc).join('<br>')}</div>` : ''}
    </div>`;
  }

  function bindDraftBox(body) {
    if (!S.draft) return;
    const ed = ensureDraftEdit();
    const onInput = () => {
      const e2 = ensureDraftEdit();
      e2.zh_text = $('#dZh')?.value ?? e2.zh_text;
      e2.en_text = $('#dEn')?.value ?? e2.en_text;
      e2.dirty = e2.zh_text !== S.draft.zh_text || e2.en_text !== S.draft.en_text;
      // 一输入立即撤销旧校验与风险确认，禁止拿旧校验结果发送/配对/翻译
      S.draftVal = { ...(S.draftVal || {}), ok: false, dirty: true, errors: [], warnings: ['文本已修改，需先保存并重新校验/配对'] };
      S.draftCandidate = null;
      const risk = $('#dRiskOk'); if (risk) risk.checked = false;
      const send = $('#dSend'); if (send) send.disabled = true;
      const copy = $('#dCopy'); if (copy) copy.disabled = true;
    };
    $('#dZh')?.addEventListener('input', onInput);
    $('#dEn')?.addEventListener('input', onInput);
    const afterOp = () => { if ($('#replyAssistPanel') && S.draft) renderAssist(); };
    // 每次异步操作开始即锁定客户/请求序号/草稿ID；回包后身份不一致一律静默丢弃，绝不回填/清空新客户状态
    const token = () => ({ jid: S.chatJid, seq: S.reqSeq, id: S.draft?.id || '' });
    const still = (t) => S.chatJid === t.jid && S.reqSeq === t.seq && S.draft?.id === t.id;
    $('#dSave')?.addEventListener('click', async () => {
      const t = token();
      try { const cur = await saveDraftText(); if (!cur || !still(t)) return; toast('草稿已保存并重新校验'); afterOp(); } catch (e) { if (still(t)) toast(e.message, 4200); }
    });
    $('#dZh2En')?.addEventListener('click', async () => {
      const t = token();
      try {
        const cur = await saveDraftText(); if (!cur || !still(t)) return;
        const r = await api(`/api/reply-library/drafts/${encodeURIComponent(cur.id)}/translate`, { method: 'POST', body: { direction: 'zh2en', text: cur.zh_text, base_revision: cur.zh_revision, base_text: cur.zh_text, base_zh_revision: cur.zh_revision, base_en_revision: cur.en_revision } });
        if (!still(t)) return;
        if (r.candidate) { S.draftCandidate = r.candidate; toast(r.exact_card ? '已匹配正式英文卡（候选，需确认应用）' : '模拟翻译候选已生成（未自动写入，需人工确认应用）'); }
        else { toast('已生成翻译候选'); }
        afterOp();
      } catch (e) { if (still(t)) toast(e.message, 4200); }
    });
    $('#dEn2Zh')?.addEventListener('click', async () => {
      const t = token();
      try {
        const cur = await saveDraftText(); if (!cur || !still(t)) return;
        const r = await api(`/api/reply-library/drafts/${encodeURIComponent(cur.id)}/translate`, { method: 'POST', body: { direction: 'en2zh', text: cur.en_text, base_revision: cur.en_revision, base_text: cur.en_text, base_zh_revision: cur.zh_revision, base_en_revision: cur.en_revision } });
        if (!still(t)) return;
        if (r.candidate) { S.draftCandidate = r.candidate; toast('模拟翻译候选已生成（仅内部参考，未自动覆盖草稿）'); }
        else toast('已生成中文候选');
        afterOp();
      } catch (e) { if (still(t)) toast(e.message, 4200); }
    });
    $('#dApplyCand')?.addEventListener('click', async () => {
      const t = token();
      const cand = S.draftCandidate; if (!cand || !S.draft) return;
      try {
        const targetIsEn = cand.to === 'en';
        const body = { base_zh_revision: cand.base_zh_revision ?? S.draft.zh_revision, base_en_revision: cand.base_en_revision ?? S.draft.en_revision, base_zh_text: cand.base_zh_text ?? S.draft.zh_text, base_en_text: cand.base_en_text ?? S.draft.en_text };
        if (targetIsEn) body.en_text = cand.text; else body.zh_text = cand.text;
        const r = await api(`/api/reply-library/drafts/${encodeURIComponent(t.id)}`, { method: 'PATCH', body });
        if (!still(t)) return;
        setDraftFromServer(r); S.draftCandidate = null;
        toast('候选译文已写入草稿；请人工核对并重新确认双语配对', 4200);
        afterOp();
      } catch (e) { if (still(t)) toast(e.message, 4200); }
    });
    $('#dDropCand')?.addEventListener('click', () => { S.draftCandidate = null; afterOp(); });
    $('#dPair')?.addEventListener('click', async () => {
      const t = token();
      try {
        const cur = await saveDraftText(); if (!cur || !still(t)) return;
        const confirmRisks = !!$('#dRiskOk')?.checked;
        const r = await api(`/api/reply-library/drafts/${encodeURIComponent(cur.id)}/mark-paired`, { method: 'POST', body: { confirm_risks: confirmRisks, zh_revision: cur.zh_revision, en_revision: cur.en_revision, zh_text: cur.zh_text, en_text: cur.en_text } });
        if (!still(t)) return;
        setDraftFromServer(r); toast('双语已配对确认'); afterOp();
      } catch (e) { if (!still(t)) return; const d = e.data || {}; if (d.risk_confirmation_required) { S.draftVal = d.validation || S.draftVal; afterOp(); toast('关键商务信息已改动：请勾选“我已逐项核对”后再确认配对', 4200); } else toast(e.message, 4200); }
    });
    $('#dSend')?.addEventListener('click', async () => {
      const t = token();
      try {
        let cur = await saveDraftText(); if (!cur || !still(t)) return;
        if (!cur.confirm_state || !cur.asset_hash) {
          // 旧页面/缓存缺确认字段：只刷新并显示服务器新稿，停止本次发送；必须由操作员重新查看后再次点击发送
          let fresh;
          try { fresh = await api(`/api/reply-library/drafts/${encodeURIComponent(cur.id)}`); }
          catch (e) { if (still(t)) toast('刷新服务器草稿失败：' + (e.message || '网络错误') + '；本次未发送', 4800); return; }
          if (!still(t)) return;
          if (!fresh?.draft || fresh.draft.id !== cur.id) { toast('服务器草稿已变化或不存在，请重新载入核对；本次未发送', 4800); afterOp(); return; }
          const changed = fresh.draft.zh_text !== cur.zh_text || fresh.draft.en_text !== cur.en_text || Number(fresh.draft.en_revision) !== Number(cur.en_revision) || Number(fresh.draft.zh_revision) !== Number(cur.zh_revision) || String(fresh.draft.asset_hash || '') !== String(cur.asset_hash || '');
          setDraftFromServer(fresh);
          afterOp();
          toast(changed ? '服务器草稿已更新，已刷新显示新稿；本次未发送，请重新核对后再点击发送' : '已刷新服务器草稿确认信息；本次未发送，请重新核对后再点击发送', 5200);
          return;
        }
        // 若保存后校验仍不通过（配对/风险确认/待审卡等），禁止发送
        if (!S.draftVal || !S.draftVal.ok) { toast('草稿尚未通过校验/配对确认，不能发送', 4200); afterOp(); return; }
        const r = await api('/api/reply-library/outbox/send', { method: 'POST', body: { draft_id: cur.id, idempotency_key: cur.id + ':' + cur.en_revision + ':' + cur.paired_revision, zh_revision: cur.zh_revision, en_revision: cur.en_revision, paired_revision: cur.paired_revision, zh_text: cur.zh_text, en_text: cur.en_text, message_watermark: cur.message_watermark || '', asset_hash: cur.asset_hash || '', confirm_state: cur.confirm_state || '' } });
        if (!still(t)) return; // 客户A发送回包不能清掉客户B草稿
        if (r.ok) { toast('模拟发送成功：' + r.outbox.channel_message_id + (r.deduped ? '（幂等去重）' : ''), 4600); clearDraftState(); afterOp(); await loadContext(); }
        else { toast((r.errors || [r.error || '发送被拦截']).join('；'), 4600); await loadContext(); }
      } catch (e) { if (still(t)) toast(e.message, 4600); }
    });
    $('#dCopy')?.addEventListener('click', async () => {
      const t = token();
      try { const cur = await saveDraftText(); if (!cur || !still(t)) return; await navigator.clipboard.writeText(cur.en_text); toast('已复制确认英文（仅作内部参考；正式外发必须走已校验/配对后的模拟发送流程）'); }
      catch { toast('复制失败，请手动选择英文'); }
    });
    $('#dClear')?.addEventListener('click', () => { clearDraftState(); afterOp(); });
  }

  async function saveDraftText() {
    if (!S.draft) return null;
    const myJid = S.chatJid, mySeq = S.reqSeq, myDraftId = S.draft.id;
    const ed = ensureDraftEdit();
    const zh = $('#dZh') ? $('#dZh').value : ed.zh_text;
    const en = $('#dEn') ? $('#dEn').value : ed.en_text;
    ed.zh_text = zh; ed.en_text = en;
    const changed = zh !== S.draft.zh_text || en !== S.draft.en_text;
    if (!changed && !ed.dirty) return S.draft;
    try {
      const r = await api(`/api/reply-library/drafts/${encodeURIComponent(myDraftId)}`, { method: 'PATCH', body: { zh_text: zh, en_text: en, base_zh_revision: S.draft.zh_revision, base_en_revision: S.draft.en_revision, base_zh_text: S.draft.zh_text, base_en_text: S.draft.en_text } });
      if (S.chatJid !== myJid || S.reqSeq !== mySeq || S.draft?.id !== myDraftId) return null; // 迟到保存回包不得回填已切换客户
      setDraftFromServer(r);
      return S.draft;
    } catch (e) {
      if (S.chatJid !== myJid || S.reqSeq !== mySeq || S.draft?.id !== myDraftId) return null;
      S.draftVal = { ...(S.draftVal || {}), ok: false, errors: [e.message || '保存失败'] };
      throw e;
    }
  }

  async function doRecommend() {
    if (!S.chatJid || S.recLoading) return;
    const myJid = S.chatJid, mySeq = S.reqSeq;
    S.recLoading = true; renderAssist();
    try {
      const r = await api('/api/reply-library/recommend', { method: 'POST', body: { customer_id: myJid, opportunity_id: S.opportunityId || '', mode: S.recMode } });
      if (S.chatJid !== myJid || S.reqSeq !== mySeq) return; // 迟到响应不得污染已切换的客户
      S.rec = r; S.assistTab = 'recs'; clearDraftState();
      await loadContext();
      if (S.chatJid !== myJid || S.reqSeq !== mySeq) return;
    } catch (e) { if (S.chatJid === myJid && S.reqSeq === mySeq) toast(e.message, 4200); }
    finally { S.recLoading = false; if (S.chatJid === myJid) renderAssist(); }
  }

  async function useCard(cardId) {
    if (!S.chatJid) { toast('请先打开客户会话'); return; }
    await createDraftFromCardId(cardId);
    if (S.chatJid) renderAssist();
  }

  async function createDraftFromCardId(cardId) {
    const myJid = S.chatJid; if (!myJid) return;
    const mySeq = S.reqSeq;
    try {
      const r = await api('/api/reply-library/drafts', { method: 'POST', body: { card_id: cardId, customer_id: myJid, opportunity_id: S.opportunityId || '', channel_account_id: 'sim' } });
      // 客户已切换/请求已过期：丢弃迟到草稿，绝不写入全局状态
      if (S.chatJid !== myJid || S.reqSeq !== mySeq) return;
      if (!r || !r.draft) return;
      if (r.draft.customer_id && String(r.draft.customer_id) !== String(S.chatJid)) return;
      setDraftFromServer(r); S.assistTab = 'recs';
      if (r.validation && r.validation.ok === false) toast('草稿已生成，但当前校验未通过（待审卡/素材/冲突等），不可发送', 4600);
      await loadBoot(); await loadContext();
      if (S.chatJid !== myJid || S.reqSeq !== mySeq) return;
      renderEntryBar(); renderAssist();
    } catch (e) { if (S.chatJid === myJid && S.reqSeq === mySeq) toast(e.message || '无法生成草稿', 4600); }
  }

  async function onChatChange(jid) {
    S.reqSeq += 1; // 切换开始立即作废旧客户所有在途响应
    S.chatJid = jid || ''; S.opportunityId = ''; S.ctx = null; S.rec = null; clearDraftState(); S.searchResults = null; S.entryQ = ''; S.assistTab = 'cards'; S.recLoading = false;
    // 切换客户：关闭旧客户弹窗、作废旧推荐/搜索请求；默认回到“首次接待”，公共卡片列表复用缓存不重复加载
    quickResetToDefault();
    closeQuickModal(true);
    const mySeq = S.reqSeq;
    if (!jid) { renderEntryBar(); renderAssist(); return; } // 登录页/关闭会话不拉取鉴权数据，避免未登录 401
    renderEntryBar();
    // 无论快捷栏是否折叠都立即预加载默认“首次接待”列表；展开时直接命中缓存，不需要先等 bootstrap
    quickLoadCards(true);
    if (!S.bootLoaded) {
      ensureQuickStages(); // 与快捷阶段共用同一次 bootstrap，避免并发重复请求
      try { await ensureBoot(); } catch { S.quick.bootFailedAt = Date.now(); }
      if (S.reqSeq !== mySeq) return;
      renderEntryBar();
    } else {
      syncQuickStagesFromBoot(S.boot);
    }
    await loadContext();
    if (S.reqSeq !== mySeq || S.chatJid !== jid) return;
    renderEntryBar(); syncAssistHeader();
  }

  // ================= 事件绑定与初始化 =================
  function init() {
    S.assistHidden = true; // 默认折叠；仅由用户主动点击“快捷回复”展开
    let wasNarrow = window.innerWidth <= 1180;
    window.addEventListener('resize', () => {
      const narrow = window.innerWidth <= 1180;
      if (narrow === wasNarrow) return;
      wasNarrow = narrow;
      // 进入窄屏自动收起，避免抽屉遮挡聊天；离开窄屏不自动弹出，避免界面来回跳
      if (narrow && !S.assistHidden) { S.assistHidden = true; renderAssist(); }
    });
    $('#rlSearchBtn')?.addEventListener('click', () => { S.page = 1; loadCards(); });
    $('#rlSearch')?.addEventListener('input', debounceLoad);
    $('#rlSearch')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); S.page = 1; loadCards(); } });
    ['#rlScope', '#rlStage', '#rlStatus', '#rlFavOnly'].forEach((sel) => $(sel)?.addEventListener('change', () => { S.page = 1; loadCards(); }));
    $('#rlPrev')?.addEventListener('click', () => { if (S.page > 1) { S.page--; loadCards(); } });
    $('#rlNext')?.addEventListener('click', () => { if (S.page < S.pages) { S.page++; loadCards(); } });
    $('#rlBtnNew')?.addEventListener('click', () => { S.active = blankCard(); S.activeMode = 'new'; renderList(); renderCenter(); renderEditor(); });
    $('#rlBtnReload')?.addEventListener('click', async () => { try { await loadBoot(); if (S.tab === 'cards' || S.tab === 'actions') { await loadCards(); } else switchTab(S.tab); toast('已刷新'); } catch (e) { toast(e.message); } });
    $$('#rlTabs [data-rltab]').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.rltab)));
    $('#rlBtnExportCsv')?.addEventListener('click', () => { const a = document.createElement('a'); a.href = '/api/reply-library/export?format=csv'; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); });
    $('#rlBtnExportJson')?.addEventListener('click', () => { const a = document.createElement('a'); a.href = '/api/reply-library/export?format=json'; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); });
    const list = $('#rlList');
    list?.addEventListener('click', async (e) => {
      const fav = e.target.closest('[data-fav]'); if (fav) { e.stopPropagation(); try { await api(`/api/reply-library/cards/${encodeURIComponent(fav.dataset.fav)}/favorite`, { method: 'POST', body: {} }); await loadBoot(); await loadCards(); if (S.active?.id === fav.dataset.fav) selectCard(fav.dataset.fav); } catch (er) { toast(er.message); } return; }
      const it = e.target.closest('.rl-item'); if (it) selectCard(it.dataset.id);
    });
    $('#btnReplyAssist')?.addEventListener('click', () => {
      const p = $('#replyAssistPanel'); if (!p) return;
      const opening = p.classList.contains('hidden') || S.assistHidden;
      if (opening) openQuickAssist(false); else closeQuickAssist();
    });
    document.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (S.quick.modal && e.key === 'Escape') { e.preventDefault(); closeQuickModal(); return; }
      if (document.querySelector('.modal.show, .modal.open, dialog[open]')) return;
      const ae = document.activeElement;
      const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable);
      if (e.altKey && !e.ctrlKey && !e.metaKey && ['1', '2', '3'].includes(e.key) && !typing && S.chatJid && S.quick.rec?.items?.[Number(e.key) - 1]) {
        e.preventDefault(); quickOpenCard(S.quick.rec.items[Number(e.key) - 1].id); return;
      }
      if (e.key === '/' && ae && ae.id === 'msgInput' && !ae.value && S.chatJid) {
        e.preventDefault(); openQuickAssist(true);
      }
    });
    if (H.getJid && H.getJid()) onChatChange(H.getJid());
    renderEntryBar(); renderAssist();
  }

  window.WSAIReplyLib = {
    openView, onChatChange, reloadBoot: loadBoot,
    openPanel: () => openQuickAssist(false),
    showQuickPanel: () => openQuickAssist(true),
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();