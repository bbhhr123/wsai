/* wsai 网页后台前端（原生 JS，无构建） */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  contacts: [],
  stats: {},
  filter: 'all',
  q: '',
  currentJid: null,
  contact: null,
  messages: [],
  settings: null,
  wa: null,
  infoOpen: false,
  events: [],
  view: 'chats',
  customers: [],
  custFilter: 'all',
  custQ: '',
  threadSig: '',
  lastIncomingId: '',
  sending: false,
  notifySince: 0,
};

const STATUS_LABEL = { ai: 'AI 托管中', human: '人工 / 待跟进', closed: '已结束' };
const ROLE_LABEL = { wholesale: '批发/品牌/进口', retailer: '零售店', dropship: '一件代发', personal: '个人自用', unknown: '未知' };
const TL_LABEL = { lt1m: '1 个月内', '1_3m': '1–3 个月', gt3m: '3 个月以上', unknown: '未知' };

// ---------- 基础 ----------
async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 401) { showLogin(); throw new Error('未登录'); }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

function fmtTime(ts, withDate = true) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  return withDate ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}` : hm;
}

// ---------- 客户资料展示辅助：国家旗帜 / 当地时间 / 跟进时间 ----------
function flagEmoji(iso) {
  if (!iso || !/^[A-Za-z]{2}$/.test(iso)) return '🌐';
  return iso.toUpperCase().replace(/./g, (ch) => String.fromCodePoint(127397 + ch.charCodeAt(0)));
}
function localTimeStr(tz) {
  if (!tz) return '';
  try {
    return new Intl.DateTimeFormat('zh-CN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  } catch { return ''; }
}
function countryLabel(c) {
  if (!c) return '';
  const name = c.country || '';
  if (!name) return c.country_code || '';
  return `${flagEmoji(c.country_code)} ${name}`;
}
function fmtDateTime(ts) {
  if (!ts) return '';
  const d = new Date(ts); const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function toLocalInput(ts) {
  if (!ts) return '';
  const d = new Date(ts); const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function tagsOf(c) { return String(c.tags || '').split(',').map((s) => s.trim()).filter(Boolean); }
function followDue(c) { return c.follow_up_at && c.follow_up_at <= Date.now(); }

// ---------- 登录 ----------
function showLogin() {
  $('#appView').classList.add('hidden');
  $('#loginView').classList.remove('hidden');
}
function showApp() {
  $('#loginView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: { password: $('#loginPassword').value } });
    $('#loginPassword').value = '';
    await boot();
  } catch (err) {
    $('#loginErr').textContent = err.message || '登录失败';
  }
});

// ---------- 启动 ----------
async function boot() {
  try {
    const data = await api('/api/bootstrap');
    state.contacts = data.contacts || [];
    state.stats = data.stats || {};
    state.settings = data.settings || {};
    state.wa = data.wa || {};
    state.outToday = data.outToday || 0;
    state.maxOut = data.maxOutPerDay || 300;
    showApp();
    applySettings();
    renderWaPill();
    renderContacts();
    startTimers();
    renderBell();
    pollNotify();
  } catch (e) {
    if (e.message !== '未登录') console.warn(e);
  }
}

let timers = [];
function startTimers() {
  timers.forEach(clearInterval);
  timers = [
    setInterval(loadContacts, 4000),
    setInterval(() => { if (state.currentJid) loadThread(false); }, 3000),
    setInterval(loadWa, 5000),
    setInterval(pollNotify, 4000),
  ];
}

async function loadContacts() {
  try {
    const data = await api(`/api/contacts?filter=${encodeURIComponent(state.filter)}&q=${encodeURIComponent(state.q)}`);
    state.contacts = data.contacts || [];
    state.stats = data.stats || {};
    renderContacts();
    if (state.view === 'customers') loadCustomers();
  } catch {}
}

// ---------- 客户管理视图 ----------
async function loadCustomers() {
  try {
    const data = await api('/api/contacts?filter=all&limit=2000');
    state.customers = data.contacts || [];
    state.stats = data.stats || {};
    renderCustomers();
  } catch {}
}

function setView(v) {
  state.view = v;
  $('#tabChats').classList.toggle('active', v === 'chats');
  $('#tabCustomers').classList.toggle('active', v === 'customers');
  $('#customersView').classList.toggle('hidden', v !== 'customers');
  $('#chatPane').classList.toggle('hidden', v === 'customers');
  if (v === 'customers') loadCustomers();
}
$('#tabChats').addEventListener('click', () => setView('chats'));
$('#tabCustomers').addEventListener('click', () => setView('customers'));

function renderCustomers() {
  const q = (state.custQ || '').toLowerCase();
  let list = state.customers || [];
  const f = state.custFilter;
  list = list.filter((c) => {
    if (f === 'followup' && !followDue(c)) return false;
    if (f === 'tagged' && !tagsOf(c).length) return false;
    if (['A', 'B', 'C'].includes(f) && c.grade !== f) return false;
    if (['ai', 'human', 'closed'].includes(f) && c.status !== f) return false;
    if (q) {
      const hay = `${c.name || ''} ${c.phone || ''} ${c.country || ''} ${c.summary || ''} ${c.note || ''} ${c.tags || ''} ${c.country_code || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const st = state.stats || {};
  $('#custStats').textContent = `共 ${st.total || 0} 位 · A ${st.A || 0} · B ${st.B || 0} · C ${st.C || 0} · 到期待跟进 ${st.followup || 0}`;
  const body = $('#custBody');
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="10" class="muted" style="text-align:center;padding:28px">没有符合条件的客户</td></tr>';
    return;
  }
  body.innerHTML = list.map((c) => {
    const lt = localTimeStr(c.tz);
    const tg = tagsOf(c).map((t) => `<span class="mini-tag">${esc(t)}</span>`).join('');
    const stLabel = c.status === 'ai' ? '<span class="tag ai">AI 代聊中</span>' : c.status === 'human' ? '<span class="tag human">人工跟进</span>' : '<span class="tag closed">已结束</span>';
    const fu = c.follow_up_at
      ? `<span class="${followDue(c) ? 'due-text' : ''}">${fmtDateTime(c.follow_up_at)}</span>${c.follow_up_note ? `<div class="muted sm">${esc(c.follow_up_note)}</div>` : ''}`
      : '<span class="muted">-</span>';
    return `<tr data-jid="${esc(c.jid)}">
      <td><b>${esc(c.name || c.phone)}</b><div class="muted sm">${esc(c.lang || '')}</div></td>
      <td>${esc(countryLabel(c) || '未知')}<div class="muted sm">${lt ? '当地 ' + lt : ''}</div></td>
      <td>${esc(c.phone || '')}</td>
      <td>${c.grade ? `<span class="badge ${c.grade}">${c.grade}</span>` : '<span class="muted">-</span>'}<div class="muted sm">${c.score || 0}分</div></td>
      <td>${stLabel}<div class="muted sm">AI回 ${c.bot_turns || 0} 轮</div></td>
      <td>${tg || '<span class="muted">-</span>'}</td>
      <td class="cust-sum">${esc(c.summary || '')}${c.note ? `<div class="muted sm">备注：${esc(c.note)}</div>` : ''}</td>
      <td>${fu}</td>
      <td>${fmtTime(c.last_ts)}</td>
      <td><button class="btn sm cust-open" data-jid="${esc(c.jid)}">打开聊</button></td>
    </tr>`;
  }).join('');
}

$('#custFilters').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  state.custFilter = b.dataset.cf;
  document.querySelectorAll('#custFilters .chip').forEach((x) => x.classList.toggle('active', x === b));
  renderCustomers();
});
$('#custSearch').addEventListener('input', (e) => { state.custQ = e.target.value.trim(); renderCustomers(); });
$('#custBody').addEventListener('click', (e) => {
  const tr = e.target.closest('tr');
  if (!tr) return;
  setView('chats');
  openChat(tr.dataset.jid);
});

async function loadWa() {
  try {
    const data = await api('/api/wa/status');
    state.wa = data.wa;
    renderWaPill();
    // 弹窗由 refreshWaModal 单独轮询渲染，这里不再重复渲染，避免闪烁
  } catch {}
}

// ---------- 侧栏列表 ----------
function renderStats() {
  const s = state.stats || {};
  $('#statsRow').innerHTML =
    `客户 <b>${s.total || 0}</b>　A <b>${s.A || 0}</b>　B <b>${s.B || 0}</b>　C <b>${s.C || 0}</b>　⏰<b>${s.followup || 0}</b>`;
}

function renderContacts() {
  renderStats();
  const list = $('#contactList');
  if (!state.contacts.length) {
    list.innerHTML = `<div class="muted" style="padding:24px 14px;text-align:center">暂无客户。客户从 FB 广告点进 WhatsApp 发来消息后会自动出现在这里。</div>`;
    return;
  }
  list.innerHTML = state.contacts.map((c) => {
    const active = c.jid === state.currentJid ? ' active' : '';
    const initial = esc((c.name || c.phone || '?').trim().slice(0, 1).toUpperCase());
    const badge = c.grade ? `<span class="badge ${c.grade}">${c.grade}</span>` : '';
    const tags = [];
    if (followDue(c)) tags.push('<span class="tag due">⏰待跟进</span>');
    if (c.needs_human) tags.push('<span class="tag todo">待处理</span>');
    if (c.status === 'ai') tags.push('<span class="tag ai">AI</span>');
    else if (c.status === 'human') tags.push('<span class="tag human">人工</span>');
    else tags.push('<span class="tag closed">结束</span>');
    const unread = c.unread ? `<span class="unread">${c.unread}</span>` : '';
    const lt = localTimeStr(c.tz);
    const ct = `${flagEmoji(c.country_code)} ${c.country || '未知国家'}${lt ? ' · 当地 ' + lt : ''}`;
    return `<div class="contact-item${active}" data-jid="${esc(c.jid)}">
      <div class="avatar">${initial}</div>
      <div class="ci-main">
        <div class="ci-top"><span class="ci-name">${esc(c.name || c.phone)}</span><span class="ci-time">${fmtTime(c.last_ts)}</span></div>
        <div class="ci-sub">${esc(ct)} · ${esc(c.phone || '')}</div>
        <div class="ci-bottom">
          <span class="ci-snippet">${esc(c.summary || c.note || '')}</span>
          <span class="ci-tags">${unread}${badge}${tags.join('')}</span>
        </div>
      </div>
    </div>`;
  }).join('');
}

$('#contactList').addEventListener('click', (e) => {
  const item = e.target.closest('.contact-item');
  if (item) openChat(item.dataset.jid);
});

$('#chips').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  state.filter = b.dataset.filter;
  document.querySelectorAll('#chips .chip').forEach((x) => x.classList.toggle('active', x === b));
  loadContacts();
});

let searchTimer = null;
$('#searchInput').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.q = e.target.value.trim(); loadContacts(); }, 300);
});

// ---------- 对话 ----------
async function openChat(jid) {
  state.currentJid = jid;
  state.threadSig = '';
  state.infoSig = '';
  document.body.classList.add('chat-open');
  $('#emptyChat').classList.add('hidden');
  $('#chatView').classList.remove('hidden');
  renderContacts();
  await loadThread(true);
}

function closeChat() {
  state.currentJid = null;
  document.body.classList.remove('chat-open');
  $('#chatView').classList.add('hidden');
  $('#emptyChat').classList.remove('hidden');
  renderContacts();
}
$('#btnBack').addEventListener('click', closeChat);

async function loadThread(force = false) {
  const jid = state.currentJid;
  if (!jid) return;
  try {
    const data = await api(`/api/contacts/${encodeURIComponent(jid)}`);
    if (state.currentJid !== jid) return;
    state.contact = data.contact;
    state.messages = data.messages || [];
    state.events = data.events || [];
    const c = state.contact;
    const sig = `${state.messages.length}|${state.messages[state.messages.length - 1]?.id || ''}|${state.messages.map((m) => (m.translated || '').length).join(',')}|${c.status}|${c.grade}|${c.needs_human}|${Math.floor(Date.now() / 60000)}`;
    const psig = `${c.name}|${c.note}|${c.tags}|${c.follow_up_at}|${c.follow_up_note}|${c.country}|${c.country_code}|${c.tz}|${c.summary}|${c.score}|${c.grade}|${c.status}|${c.lang}|${c.slots ? JSON.stringify(c.slots) : ''}|${(state.events[0] || {}).id || ''}`;
    if (!force && sig === state.threadSig && psig === state.infoSig) return;
    state.threadSig = sig;
    renderChatHeader();
    if (force || psig !== state.infoSig) { state.infoSig = psig; renderInfoPanel(); }
    renderMessages();
    if (force) loadContacts();
  } catch (e) {
    if (e.message !== '未登录') console.warn(e);
  }
}

function renderChatHeader() {
  const c = state.contact;
  if (!c) return;
  $('#chatName').textContent = c.name || c.phone;
  const b = $('#chatBadge');
  b.className = 'badge ' + (c.grade || '');
  b.textContent = c.grade || '';
  b.style.display = c.grade ? 'inline-block' : 'none';
  const lt = localTimeStr(c.tz);
  const ct = countryLabel(c);
  const parts = [ct, lt ? `当地 ${lt}` : '', c.phone, STATUS_LABEL[c.status] || c.status, `AI 已回 ${c.bot_turns} 轮`];
  if (c.last_ts) parts.push('最近 ' + fmtTime(c.last_ts));
  $('#chatSub').textContent = parts.filter(Boolean).join(' · ');
  $('#btnTakeover').classList.toggle('hidden', c.status === 'human');
  $('#btnResume').classList.toggle('hidden', c.status === 'ai');
}

function renderInfoPanel() {
  const panel = $('#infoPanel');
  panel.classList.toggle('hidden', !state.infoOpen);
  if (!state.infoOpen || !state.contact) return;
  const c = state.contact;
  const s = c.slots || {};
  let ad = '';
  try { ad = c.source_ad ? JSON.parse(c.source_ad).title || '' : ''; } catch { ad = c.source_ad || ''; }
  const kv = (k, v) => `<span class="kv"><span class="k">${k}</span><span class="v">${esc(v || '-')}</span></span>`;
  const lt = localTimeStr(c.tz);
  const EV_LABEL = { note: '备注', followup: '跟进', call: '沟通', status: '状态', grade: '等级', ai: 'AI 判定', system: '系统' };
  const eventsHtml = (state.events || []).length
    ? state.events.map((ev) => `<div class="ev"><span class="ev-ic ev-${esc(ev.type)}">${EV_LABEL[ev.type] || '记录'}</span><span class="ev-t">${fmtDateTime(ev.ts)}</span><span class="ev-c">${esc(ev.content)}</span></div>`).join('')
    : '<div class="muted sm">暂无跟进记录</div>';

  panel.innerHTML = `
    <div class="info-summary"><span class="k">AI 摘要</span>${esc(c.summary || '（AI 尚未总结）')}</div>

    <div class="info-sec">客户档案</div>
    <span class="kv"><span class="k">等级</span>
      <select id="gradeSelect">
        <option value="">未评</option>
        ${['A', 'B', 'C'].map((g) => `<option value="${g}" ${c.grade === g ? 'selected' : ''}>${g} 类</option>`).join('')}
      </select>
    </span>
    ${kv('分数', String(c.score ?? 0))}
    ${kv('国家', countryLabel(c) || '未知')}
    ${kv('当地时间', lt ? `${lt}${c.tz ? '（' + c.tz + '）' : ''}` : '未知时区')}
    ${kv('手机号', c.phone)}
    ${kv('语言', c.lang)}
    ${kv('身份', ROLE_LABEL[s.role] || s.role || '-')}
    ${kv('自述市场', s.market)}
    ${kv('品类', s.product)}
    ${kv('采购量', s.qty_num ? s.qty_num + ' pcs' : '-')}
    ${kv('定制', s.custom === true ? '要定制' : s.custom === false ? '不要定制' : '-')}
    ${kv('要货时间', TL_LABEL[s.timeline] || '-')}
    ${kv('有店/公司', s.business === true ? '是' : s.business === false ? '否' : '-')}
    ${kv('广告来源', ad)}
    ${kv('AI 已回', `${c.bot_turns || 0} 轮`)}

    <div class="info-sec">客户管理（人工资料）</div>
    <label class="pf-row"><span>昵称</span><input id="pfName" maxlength="80" placeholder="客户昵称" value="${esc(c.name || '')}"></label>
    <label class="pf-row"><span>标签</span><input id="pfTags" maxlength="200" placeholder="多个标签用逗号分隔，如：大客户,墨西哥,箱包" value="${esc(c.tags || '')}"></label>
    <label class="pf-row col"><span>备注</span><textarea id="pfNote" rows="2" maxlength="1500" placeholder="客户背景、需求细节、报价记录、注意事项…">${esc(c.note || '')}</textarea></label>
    <label class="pf-row"><span>下次跟进</span><input id="pfFollowAt" type="datetime-local" value="${toLocalInput(c.follow_up_at)}"></label>
    <div class="pf-quick">
      <button class="btn sm" id="fuTom">明天上午</button>
      <button class="btn sm" id="fu3d">3 天后</button>
      <button class="btn sm" id="fuClear">清除跟进</button>
    </div>
    <label class="pf-row"><span>跟进事项</span><input id="pfFollowNote" maxlength="300" placeholder="如：发报价 / 确认 logo 稿" value="${esc(c.follow_up_note || '')}"></label>
    <div class="pf-actions"><button class="btn primary" id="pfSave">保存客户资料</button></div>

    <div class="info-sec">跟进记录</div>
    <div class="ev-add">
      <select id="evType">
        <option value="call">📞 沟通</option><option value="followup">📌 跟进</option><option value="note">📝 备注</option><option value="other">其他</option>
      </select>
      <input id="evContent" maxlength="800" placeholder="记录一次沟通/跟进内容…">
      <button class="btn sm" id="evAdd">添加</button>
    </div>
    <div class="ev-list">${eventsHtml}</div>
    ${s.notes ? `<div class="info-summary"><span class="k">AI 对话备注</span>${esc(s.notes)}</div>` : ''}
  `;

  const sel = $('#gradeSelect');
  if (sel) sel.addEventListener('change', async () => {
    try {
      await api(`/api/contacts/${encodeURIComponent(c.jid)}/grade`, { method: 'POST', body: { grade: sel.value } });
      toast('等级已更新');
      state.threadSig = ''; state.infoSig = '';
      loadThread(true);
    } catch (e) { toast(e.message); }
  });

  const setFollow = (ts) => { const el = $('#pfFollowAt'); if (el) el.value = ts ? toLocalInput(ts) : ''; };
  $('#fuTom')?.addEventListener('click', () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); setFollow(d.getTime()); });
  $('#fu3d')?.addEventListener('click', () => { const d = new Date(); d.setDate(d.getDate() + 3); d.setHours(9, 0, 0, 0); setFollow(d.getTime()); });
  $('#fuClear')?.addEventListener('click', () => setFollow(0));
  $('#pfSave')?.addEventListener('click', async () => {
    const ft = $('#pfFollowAt')?.value ? new Date($('#pfFollowAt').value).getTime() : 0;
    const patch = {
      name: $('#pfName')?.value || '',
      tags: $('#pfTags')?.value || '',
      note: $('#pfNote')?.value || '',
      follow_up_at: Number.isFinite(ft) ? ft : 0,
      follow_up_note: $('#pfFollowNote')?.value || '',
    };
    try {
      const r = await api(`/api/contacts/${encodeURIComponent(c.jid)}/profile`, { method: 'POST', body: patch });
      state.contact = r.contact; state.events = r.events || state.events;
      toast('客户资料已保存');
      state.threadSig = ''; state.infoSig = '';
      renderContacts();
      loadThread(true);
    } catch (e) { toast(e.message); }
  });
  $('#evAdd')?.addEventListener('click', async () => {
    const content = ($('#evContent')?.value || '').trim();
    if (!content) return toast('请填写跟进记录内容');
    try {
      const r = await api(`/api/contacts/${encodeURIComponent(c.jid)}/event`, { method: 'POST', body: { type: $('#evType')?.value || 'note', content } });
      state.events = r.events || state.events;
      $('#evContent').value = '';
      state.infoSig = '';
      renderInfoPanel();
      toast('已添加跟进记录');
    } catch (e) { toast(e.message); }
  });
}

function renderMessages() {
  const box = $('#messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  let html = '';
  let lastDate = '';
  for (const m of state.messages) {
    const d = new Date(m.ts);
    const dayKey = d.toDateString();
    if (dayKey !== lastDate) {
      lastDate = dayKey;
      html += `<div class="msg-day">${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}</div>`;
    }
    const side = m.dir === 'in' ? 'in' : 'out';
    let mediaHtml = '';
    if (m.media) {
      const url = `/api/media/${encodeURIComponent(m.media)}`;
      if (m.type === 'image') mediaHtml = `<img src="${url}" alt="image" loading="lazy">`;
      else mediaHtml = `<a class="file" href="${url}" target="_blank" rel="noopener">📎 ${esc(m.media)}</a>`;
    }
    // 译文行：客户消息显示中文译文；我发出的消息若与原文不同则显示中文原文
    let trHtml = '';
    if (m.dir === 'in' && m.translated) trHtml = `<div class="tr">${esc(m.translated)}</div>`;
    else if (m.dir === 'out' && m.translated && m.translated !== m.text) trHtml = `<div class="tr">${esc(m.translated)}</div>`;
    const who = m.sender === 'ai' ? 'AI' : m.sender === 'human' ? '我' : '';
    html += `<div class="msg-row ${side}">
      <div class="bubble">${mediaHtml}${m.text && m.text !== `[${m.type}]` ? esc(m.text) : (m.type !== 'text' && !m.media ? esc(m.text) : '')}${trHtml}
        <div class="meta">${who ? `<span>${who}</span>` : ''}<span>${fmtTime(m.ts, false)}</span></div>
      </div>
    </div>`;
  }
  box.innerHTML = html || '<div class="muted" style="text-align:center;margin:auto">还没有消息</div>';
  if (nearBottom) box.scrollTop = box.scrollHeight;
}

// ---------- 发送 ----------
async function sendMessage() {
  const input = $('#msgInput');
  const text = input.value.trim();
  if (!text || !state.currentJid || state.sending) return;
  state.sending = true;
  $('#btnSend').disabled = true;
  try {
    const res = await api('/api/send', { method: 'POST', body: { jid: state.currentJid, text } });
    input.value = '';
    input.style.height = 'auto';
    if (res.translated) toast('已翻译并发送');
    state.threadSig = '';
    await loadThread(true);
  } catch (e) {
    toast('发送失败：' + e.message);
  } finally {
    state.sending = false;
    $('#btnSend').disabled = false;
  }
}
$('#btnSend').addEventListener('click', sendMessage);
$('#msgInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); }
});
$('#msgInput').addEventListener('input', (e) => {
  e.target.style.height = 'auto';
  e.target.style.height = Math.min(140, e.target.scrollHeight) + 'px';
});

// ---------- 接管 / 交还 / 资料 ----------
$('#btnTakeover').addEventListener('click', async () => {
  try {
    await api(`/api/contacts/${encodeURIComponent(state.currentJid)}/status`, { method: 'POST', body: { status: 'human' } });
    toast('已人工接管，AI 静默');
    state.threadSig = '';
    loadThread(true);
  } catch (e) { toast(e.message); }
});
$('#btnResume').addEventListener('click', async () => {
  try {
    await api(`/api/contacts/${encodeURIComponent(state.currentJid)}/status`, { method: 'POST', body: { status: 'ai' } });
    toast('已交还 AI 托管');
    state.threadSig = '';
    loadThread(true);
  } catch (e) { toast(e.message); }
});
$('#btnInfo').addEventListener('click', () => {
  state.infoOpen = !state.infoOpen;
  renderInfoPanel();
});

// ---------- AI 总开关 ----------
function applySettings() {
  const s = state.settings || {};
  $('#aiGlobal').checked = String(s.ai_global) === '1';
}
$('#aiGlobal').addEventListener('change', async (e) => {
  const on = e.target.checked ? '1' : '0';
  try {
    await api('/api/settings', { method: 'POST', body: { ai_global: on } });
    state.settings.ai_global = on;
    toast(on === '1' ? 'AI 自动接待已开启' : 'AI 自动接待已全局暂停');
  } catch (err) {
    e.target.checked = !e.target.checked;
    toast(err.message);
  }
});

// ---------- WhatsApp 状态 ----------
function renderWaPill() {
  const wa = state.wa || {};
  const dot = $('#waDot');
  const txt = $('#waText');
  dot.className = 'dot';
  if (wa.state === 'connected') { dot.classList.add('ok'); txt.textContent = '已连接'; }
  else if (wa.state === 'logged_out') { dot.classList.add('bad'); txt.textContent = '需重新配对'; }
  else if (wa.state === 'qr' || wa.state === 'connecting') { dot.classList.add('warn'); txt.textContent = '等待配对'; }
  else { dot.classList.add('warn'); txt.textContent = '未连接'; }
}
$('#btnWa').addEventListener('click', () => { $('#waModal').classList.remove('hidden'); refreshWaModal(); });
$('#btnSettings').addEventListener('click', openSettings);

let waModalTimer = null;
let waModalBuilt = false;
let lastQrUrl = '';
let lastCode = '';
let lastResetState = '';

function ensureWaModal() {
  if (waModalBuilt) return;
  waModalBuilt = true;
  $('#waModalBody').innerHTML = `
    <p class="muted" id="waStatusLine"></p>
    <div id="waCodeArea" style="display:none"></div>
    <div id="waQrArea" class="qr-wrap" style="display:none">
      <img id="waQrImg" alt="二维码">
      <p class="muted">或：手机 WhatsApp → 已关联的设备 → 关联设备 → 扫描此二维码（二维码约 2 分钟自动换新一次，请尽快扫描）</p>
    </div>
    <div class="row-inline" id="waPairRow">
      <input id="waPhone" inputmode="numeric" placeholder="手机号（带国家区号，只填数字，如 8613800138000）">
      <button class="btn primary" id="btnWaPair">获取配对码</button>
    </div>
    <div id="waResetArea"></div>
    <p class="muted" style="font-size:12px">提示：这是非官方协议层连接，请只用“被动回复来询盘的客户”，不要群发。</p>`;
  $('#btnWaPair').onclick = async () => {
    const phone = $('#waPhone').value.trim();
    if (!phone) return toast('请输入手机号');
    try {
      await api('/api/wa/pair', { method: 'POST', body: { phone } });
      toast('配对码已生成，请在手机上输入');
      refreshWaModal();
    } catch (e) { toast('获取失败：' + e.message); }
  };
}

async function refreshWaModal() {
  try {
    const data = await api('/api/wa/status');
    state.wa = data.wa;
    renderWaPill();
    renderWaModal();
  } catch {}
  clearTimeout(waModalTimer);
  if (!$('#waModal').classList.contains('hidden')) {
    waModalTimer = setTimeout(() => { if (!$('#waModal').classList.contains('hidden')) refreshWaModal(); }, 3000);
  }
}

// 增量更新弹窗：二维码/配对码/状态文字只有真正变化时才改 DOM，输入框与图片不会每 3 秒被重建
function renderWaModal() {
  ensureWaModal();
  const wa = state.wa || {};
  const statusLine = $('#waStatusLine');
  const codeArea = $('#waCodeArea');
  const qrArea = $('#waQrArea');
  const qrImg = $('#waQrImg');
  const pairRow = $('#waPairRow');
  const resetArea = $('#waResetArea');

  if (wa.state === 'connected') {
    const t = `✅ 已连接 WhatsApp，号码标识：${wa.me || '-'}`;
    if (statusLine.textContent !== t) statusLine.textContent = t;
    codeArea.style.display = 'none';
    qrArea.style.display = 'none';
    pairRow.style.display = 'none';
    lastQrUrl = ''; lastCode = '';
    if (lastResetState !== 'connected') {
      lastResetState = 'connected';
      resetArea.innerHTML = `<p class="muted">手机仍是主机；服务器以“关联设备”身份收发消息。保持手机 WhatsApp 登录联网，不要退出。</p><button class="btn ghost" id="btnWaReset">清除登录并重新配对</button>`;
      $('#btnWaReset').onclick = async () => {
        if (!confirm('确定清除服务器上的 WhatsApp 登录态？清除后需要重新用手机配对。')) return;
        await api('/api/wa/reset', { method: 'POST' });
        toast('已清除，请重新配对');
        refreshWaModal();
      };
    }
    return;
  }

  const stText = wa.state === 'logged_out'
    ? '已登出（需重新配对）。先点“清除登录态”再输入手机号获取新配对码。'
    : '当前未连接。推荐用手机号获取配对码（最稳）；也可以直接扫下面的二维码。';
  const line = stText + (wa.lastError ? ` · ${wa.lastError}` : '');
  if (statusLine.textContent !== line) statusLine.textContent = line;
  pairRow.style.display = '';

  if (lastResetState !== wa.state) {
    lastResetState = wa.state;
    if (wa.state === 'logged_out') {
      resetArea.innerHTML = '<button class="btn ghost" id="btnWaReset2">清除登录态</button>';
      $('#btnWaReset2').onclick = async () => { await api('/api/wa/reset', { method: 'POST' }); refreshWaModal(); };
    } else {
      resetArea.innerHTML = '';
    }
  }

  // 配对码：内容变化才重建
  if (wa.pairingCode) {
    if (lastCode !== wa.pairingCode) {
      lastCode = wa.pairingCode;
      codeArea.style.display = '';
      codeArea.innerHTML = `<div class="pair-code">${esc(wa.pairingCode)}</div>
       <ol class="steps">
         <li>打开手机 WhatsApp → 设置 → <b>已关联的设备</b></li>
         <li>点 <b>关联设备</b> → <b>用手机号码关联</b></li>
         <li>输入上面这 8 位配对码（在手机上输入，不是在这台电脑）</li>
         <li>配对成功后本页会自动变成“已连接”</li>
       </ol>`;
    }
  } else if (lastCode) {
    lastCode = '';
    codeArea.innerHTML = '';
    codeArea.style.display = 'none';
  }

  // 二维码：只有换新码时才替换图片；换码间隙保留旧图，不闪烁
  if (wa.qrDataUrl) {
    if (lastQrUrl !== wa.qrDataUrl) { lastQrUrl = wa.qrDataUrl; qrImg.src = wa.qrDataUrl; }
    qrArea.style.display = '';
  } else if (lastQrUrl) {
    qrArea.style.display = '';
  } else {
    qrArea.style.display = 'none';
  }
}

// ---------- 设置弹窗 ----------
let llmCatalog = null;

async function loadLlmCatalog() {
  try { llmCatalog = await api('/api/llm/catalog'); }
  catch { llmCatalog = { providers: [], chat: '', translate: '' }; }
  return llmCatalog;
}

function fillModelSelect(sel, value) {
  const provs = ((llmCatalog && llmCatalog.providers) || []).filter((p) => p.hasKey && p.models && p.models.length);
  let html = provs.map((p) =>
    `<optgroup label="${esc(p.name)}">` + p.models.map((m) => {
      const spec = `${p.id}|${m.id}`;
      return `<option value="${esc(spec)}"${spec === value ? ' selected' : ''}>${esc(m.label)}</option>`;
    }).join('') + '</optgroup>'
  ).join('');
  const exists = provs.some((p) => p.models.some((m) => `${p.id}|${m.id}` === value));
  if (value && !exists) html += `<option value="${esc(value)}" selected>${esc(value)}（未配置 Key 或模型不存在）</option>`;
  sel.innerHTML = html || '<option value="">（暂无可用模型，请先在下面填写 API Key 并保存）</option>';
}

function renderLlmProviders() {
  const box = $('#llmProviders');
  if (!box) return;
  const provs = (llmCatalog && llmCatalog.providers) || [];
  box.innerHTML = provs.map((p) => {
    const status = p.hasKey
      ? `<span class="llm-badge ok">已配置 ${esc(p.keyHint)}${p.envManaged ? '（来自 .env）' : ''}</span>`
      : '<span class="llm-badge">未配置</span>';
    const modelsText = (p.models || []).map((m) => m.id).join(', ');
    const customRow = p.id === 'custom'
      ? `<div class="llm-custom">
           <input type="text" id="llmCustomBase" placeholder="接口地址，如 https://api.openai.com/v1（不带 /chat/completions）" value="${esc((p.custom && p.custom.baseUrl) || '')}">
           <input type="text" id="llmCustomModels" placeholder="模型 ID，多个用英文逗号分隔，如 gpt-4o-mini,gemini-2.5-flash" value="${esc((p.custom && p.custom.models) || '')}">
         </div>`
      : `<div class="llm-models">可选模型：${esc(modelsText)}</div>`;
    return `<div class="llm-row" data-pid="${esc(p.id)}">
      <div class="llm-head"><b>${esc(p.name)}</b>${status}</div>
      ${customRow}
      <div class="row-inline llm-keyrow">
        <input type="password" autocomplete="off" data-llmkey="${esc(p.id)}" placeholder="${p.hasKey ? '已配置，留空不改；输入新 Key 可覆盖' : '粘贴 API Key'}">
        <button type="button" class="btn ghost llm-test" data-test="${esc(p.id)}">测试</button>
        ${p.hasKey ? `<button type="button" class="btn ghost llm-clear" data-clear="${esc(p.id)}">清除</button>` : ''}
      </div>
    </div>`;
  }).join('');

  box.querySelectorAll('.llm-clear').forEach((b) => b.addEventListener('click', async () => {
    const pid = b.dataset.clear;
    if (!confirm('确定清除该供应商的 API Key？')) return;
    try {
      await api('/api/settings', { method: 'POST', body: { llm_keys: { [pid]: '__clear__' } } });
      toast('已清除');
      await loadLlmCatalog();
      renderSettingsModels();
    } catch (e) { toast(e.message); }
  }));
  box.querySelectorAll('.llm-test').forEach((b) => b.addEventListener('click', async () => {
    const pid = b.dataset.test;
    const p = ((llmCatalog && llmCatalog.providers) || []).find((x) => x.id === pid);
    if (!p) return;
    // 先保存本行输入的 Key（若有），再测试该供应商第一个模型
    const inp = box.querySelector(`[data-llmkey="${pid}"]`);
    const typed = inp ? inp.value.trim() : '';
    try {
      if (typed || pid === 'custom') {
        const body = { llm_keys: typed ? { [pid]: typed } : {} };
        if (pid === 'custom') body.llm_custom = { baseUrl: $('#llmCustomBase')?.value || '', models: $('#llmCustomModels')?.value || '' };
        await api('/api/settings', { method: 'POST', body });
        await loadLlmCatalog();
        const p2 = (llmCatalog.providers || []).find((x) => x.id === pid);
        if (p2) Object.assign(p, p2);
        if (inp) inp.value = '';
      }
    } catch (e) { toast('保存失败：' + e.message); return; }
    const first = (p.models || [])[0];
    if (!p.hasKey) return toast('请先填写并保存 API Key');
    if (!first) return toast('请先填写模型 ID');
    b.disabled = true; const old = b.textContent; b.textContent = '测试中…';
    try {
      const r = await api('/api/llm/test', { method: 'POST', body: { spec: `${pid}|${first.id}` } });
      toast(`✅ ${first.id} 可用（${r.ms}ms）`);
    } catch (e) {
      toast(`❌ ${first.id} 失败：${e.message}`);
    } finally { b.disabled = false; b.textContent = old; }
  }));
}

function renderSettingsModels() {
  const s = state.settings || {};
  const chatVal = s.llm_model_chat || (llmCatalog && llmCatalog.chat) || '';
  const transVal = s.llm_model_translate || (llmCatalog && llmCatalog.translate) || chatVal;
  fillModelSelect($('#setModelChat'), chatVal);
  fillModelSelect($('#setModelTrans'), transVal);
  renderLlmProviders();
}

async function openSettings() {
  const s = state.settings || {};
  let co = {};
  try { co = JSON.parse(s.company || '{}'); } catch {}
  $('#setMoq').value = s.moq || 30;
  $('#setAMin').value = s.a_min_score || 5.5;
  $('#setName').value = co.name || '';
  $('#setWebsite').value = co.website || '';
  $('#setAddress').value = co.address || 'China';
  $('#setIntro').value = co.intro || '';
  $('#setMoqNote').value = co.moqNote || '';
  $('#setPayment').value = co.payment || '';
  $('#setShipping').value = co.shipping || '';
  $('#setExtra').value = s.extra_prompt || '';
  $('#setMsg').textContent = '';
  $('#settingsModal').classList.remove('hidden');
  await loadLlmCatalog();
  renderSettingsModels();
}
$('#btnSaveSettings').addEventListener('click', async () => {
  const company = {
    name: $('#setName').value.trim(), website: $('#setWebsite').value.trim(), address: $('#setAddress').value.trim() || 'China',
    intro: $('#setIntro').value.trim(), moqNote: $('#setMoqNote').value.trim(), payment: $('#setPayment').value.trim(), shipping: $('#setShipping').value.trim(),
  };
  if (/hebei|baigou|gaobeidian|baoding|xingtai|河北|白沟|保定|邢台/i.test(company.address)) {
    $('#setMsg').textContent = '地址只写 China，不要写省份城市';
    return;
  }
  const llm_keys = {};
  document.querySelectorAll('[data-llmkey]').forEach((inp) => {
    const v = inp.value.trim();
    if (v) llm_keys[inp.dataset.llmkey] = v;
  });
  const body = {
    moq: $('#setMoq').value, a_min_score: $('#setAMin').value, company, extra_prompt: $('#setExtra').value.trim(),
    llm_model_chat: $('#setModelChat').value, llm_model_translate: $('#setModelTrans').value,
  };
  if (Object.keys(llm_keys).length) body.llm_keys = llm_keys;
  if ($('#llmCustomBase')) body.llm_custom = { baseUrl: $('#llmCustomBase').value.trim(), models: $('#llmCustomModels').value.trim() };
  try {
    const res = await api('/api/settings', {
      method: 'POST',
      body,
    });
    state.settings = { ...state.settings, ...res.settings };
    toast('设置已保存（下一条回复生效）');
    $('#settingsModal').classList.add('hidden');
  } catch (e) { $('#setMsg').textContent = e.message; }
});

// ---------- 桌面提醒（电脑浏览器系统通知 + 提示音 + 标题闪烁） ----------
let notifySound = localStorage.getItem('wsai_sound') !== '0';
let audioCtx = null;
let titleBlinkTimer = null;
let lastNotifiedTs = 0;
let lastFollowupTs = 0;

function initAudio() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch {}
}
function beep() {
  if (!notifySound) return;
  try {
    initAudio();
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    [880, 1175].forEach((f, i) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, now + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.25, now + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.18 + 0.16);
      o.connect(g).connect(audioCtx.destination);
      o.start(now + i * 0.18); o.stop(now + i * 0.18 + 0.17);
    });
  } catch {}
}

function renderBell() {
  const btn = $('#btnBell'); if (!btn) return;
  btn.classList.remove('on', 'off', 'warn');
  if (!('Notification' in window)) { btn.textContent = '🔕 无通知'; btn.title = '当前浏览器不支持系统通知'; btn.classList.add('off'); return; }
  const p = Notification.permission;
  if (p === 'granted') {
    btn.textContent = notifySound ? '🔔 提醒已开' : '🔕 仅弹窗';
    btn.title = '桌面提醒已开启；点击' + (notifySound ? '关闭' : '开启') + '提示音';
    btn.classList.add('on');
  } else if (p === 'denied') {
    btn.textContent = '🔕 通知被拦截';
    btn.title = '浏览器已拦截通知：点地址栏左侧站点图标 → 通知 → 允许';
    btn.classList.add('off');
  } else {
    btn.textContent = '🔔 开提醒';
    btn.title = '点击开启电脑桌面弹窗提醒';
    btn.classList.add('warn');
  }
}

async function enableNotify() {
  if (!('Notification' in window)) return toast('当前浏览器不支持系统通知，请用 Chrome / Edge 打开');
  initAudio(); // 借用户点击手势解锁音频，后续提示音才能响
  const p = Notification.permission;
  if (p === 'default') {
    try {
      const r = await Notification.requestPermission();
      if (r === 'granted') {
        toast('桌面提醒已开启，新客户来信会弹窗+响铃');
        try { new Notification('wsai 桌面提醒', { body: '提醒已开启，新客户来信时会像这样弹出通知。', tag: 'wsai-welcome' }); } catch {}
      } else toast('未授权，可在地址栏左侧站点设置里允许通知');
    } catch {}
  } else if (p === 'granted') {
    notifySound = !notifySound;
    localStorage.setItem('wsai_sound', notifySound ? '1' : '0');
    toast(notifySound ? '提示音已开启' : '提示音已关闭（仍会弹窗）');
  } else {
    toast('通知被浏览器拦截：点地址栏左侧站点图标 → 通知 → 允许，然后刷新页面');
  }
  renderBell();
}
$('#btnBell').addEventListener('click', enableNotify);

function showNotify(item) {
  const name = item.name || item.phone || '客户';
  const zh = item.translated || item.text || '[消息]';
  const raw = item.translated && item.translated !== item.text ? `\n原文：${String(item.text || '').slice(0, 80)}` : '';
  const grade = item.grade ? `[${item.grade}类] ` : '';
  const title = `${grade}${name} 发来新消息`;
  const body = `${String(zh).slice(0, 120)}${raw}`;
  let shown = false;
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(title, { body, tag: `wsai-${item.jid}`, renotify: true });
      n.onclick = () => { window.focus(); if (state.currentJid !== item.jid) openChat(item.jid); n.close(); };
      shown = true;
    } catch {}
  }
  if (!shown) toast(`🔔 ${title}：${String(zh).slice(0, 60)}`);
  beep();
  let on = false;
  clearInterval(titleBlinkTimer);
  titleBlinkTimer = setInterval(() => { on = !on; document.title = on ? `🔔 新消息 · ${name}` : 'wsai · WhatsApp 接待台'; }, 900);
  setTimeout(() => { clearInterval(titleBlinkTimer); document.title = 'wsai · WhatsApp 接待台'; }, 15000);
}

function showFollowupNotify(f) {
  const name = f.name || f.phone || '客户';
  const title = `⏰ 跟进提醒：${name}`;
  const body = `${f.follow_up_note || '到点和客户跟进了'}${f.phone ? '\n' + f.phone : ''}`;
  let shown = false;
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(title, { body, tag: `wsai-fu-${f.jid}`, renotify: true });
      n.onclick = () => { window.focus(); if (state.currentJid !== f.jid) openChat(f.jid); n.close(); };
      shown = true;
    } catch {}
  }
  if (!shown) toast(`${title}：${f.follow_up_note || ''}`);
  beep();
  let on = false;
  clearInterval(titleBlinkTimer);
  titleBlinkTimer = setInterval(() => { on = !on; document.title = on ? `⏰ 待跟进 · ${name}` : 'wsai · WhatsApp 接待台'; }, 900);
  setTimeout(() => { clearInterval(titleBlinkTimer); document.title = 'wsai · WhatsApp 接待台'; }, 15000);
}

async function pollNotify() {
  try {
    const since = state.notifySince || 0;
    const data = await api(`/api/notify?since=${since}`);
    if (!since) { state.notifySince = data.now; lastNotifiedTs = data.now; lastFollowupTs = data.now; return; } // 首次只对齐时间，不弹旧消息
    state.notifySince = Math.max(state.notifySince, data.now);
    for (const m of data.items || []) {
      if (m.ts <= lastNotifiedTs) continue;
      lastNotifiedTs = Math.max(lastNotifiedTs, m.ts);
      if (Date.now() - m.ts > 5 * 60000) continue; // 超过 5 分钟的旧消息不弹
      if (document.hidden || state.currentJid !== m.jid) showNotify(m); // 正在看这个会话时不打扰
    }
    for (const f of data.followups || []) {
      if (f.follow_up_at <= lastFollowupTs) continue;
      lastFollowupTs = Math.max(lastFollowupTs, f.follow_up_at);
      showFollowupNotify(f);
    }
  } catch {}
}

// ---------- 弹窗关闭 ----------
document.querySelectorAll('.modal-close').forEach((b) => b.addEventListener('click', () => {
  $(`#${b.dataset.close}`).classList.add('hidden');
}));
document.querySelectorAll('.modal').forEach((m) => m.addEventListener('click', (e) => {
  if (e.target === m) m.classList.add('hidden');
}));

// ---------- 自启 ----------
boot();