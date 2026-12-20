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
  profileJid: null,
  profileContact: null,
  profileAbout: '',
  profileLoading: false,
  translating: new Set(),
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
  return c.country || c.country_code || '';
}
/** HTML 用的国家小徽章（ISO 两字母色块，不依赖 emoji 字体，Windows 上不会变成字母） */
function countryChip(c) {
  if (!c) return '';
  const code = String(c.country_code || '').toUpperCase();
  const name = c.country || '';
  if (!code && !name) return '<span class="cc-badge cc-none">?</span> 未知国家';
  return `${code ? `<span class="cc-badge">${esc(code)}</span>` : ''}${name ? ` ${esc(name)}` : ''}`;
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

// ---------- 展示辅助：头像 / 昵称 / 号码 ----------
function jidDigits(jid) { return String(jid || '').split('@')[0].replace(/\D/g, ''); }
function isNumericName(name) {
  const s = String(name || '').trim();
  return !s || /^[\d\s+\-()]+$/.test(s);
}
function fmtPhone(p) {
  const raw = String(p || '').trim();
  const d = raw.replace(/\D/g, '');
  if (!d) return raw;
  if (d.length <= 7) return '+' + d;
  if (d[0] === '1' && d.length >= 11) {
    const tail = d.slice(11);
    return `+1 ${d.slice(1, 4)}-${d.slice(4, 7)}-${d.slice(7, 11)}${tail ? ' ' + tail : ''}`;
  }
  if (d.startsWith('86') && d.length === 13) return `+86 ${d.slice(2, 5)} ${d.slice(5, 9)} ${d.slice(9)}`;
  return '+' + d;
}
function displayName(c) {
  if (!c) return '未命名客户';
  const n = String(c.name || '').trim();
  if (n && !isNumericName(n)) return n;
  // 没有真实昵称时优先用客户编号（类似本地 AI 翻译软件的客户编号），不把一长串号码当名字
  if (c.code) return `客户 ${c.code}`;
  const p = c.phone || '';
  if (p) return fmtPhone(p);
  const id = String(c.jid || '').split('@')[0].replace(/\D/g, '');
  return id ? `客户 ${id.slice(-6)}` : '未命名客户';
}
function hasRealName(c) { return !!c && !isNumericName(c.name); }
function codeChip(c) {
  return c && c.code ? `<span class="code-chip">${esc(c.code)}</span>` : '';
}
function hashNum(s) { let h = 0; for (const ch of String(s ?? '')) h = (h * 31 + ch.codePointAt(0)) >>> 0; return h; }
function initialsOf(c) {
  const n = String(c?.name || '').trim();
  if (n && !isNumericName(n)) {
    const parts = n.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return n.slice(0, 2).toUpperCase();
  }
  const d = String(c?.phone || jidDigits(c?.jid)).replace(/\D/g, '');
  return d ? d.slice(-2) : '?';
}
function avatarHtml(c, cls = '') {
  const seed = `av-${hashNum(c?.jid || c?.phone || '?') % 8}`;
  const url = `/api/avatar/${encodeURIComponent(c?.jid || '')}`;
  return `<div class="avatar ${seed} ${cls}"><span>${esc(initialsOf(c))}</span><img src="${url}" alt="" loading="lazy" decoding="async" onerror="this.remove()"></div>`;
}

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
  $('#tabDocs').classList.toggle('active', v === 'docs');
  $('#customersView').classList.toggle('hidden', v !== 'customers');
  $('#docsView').classList.toggle('hidden', v !== 'docs');
  $('#chatPane').classList.toggle('hidden', v === 'customers' || v === 'docs');
  if (v === 'customers') loadCustomers();
  if (v === 'docs') { renderDocs(); if (state.docsTab === 'fx') { if (!state.fx) loadFx(); else renderFx(); } else loadDocs(); if (!state.fx) loadFx(true).catch(() => {}); }
}
$('#tabChats').addEventListener('click', () => setView('chats'));
$('#tabCustomers').addEventListener('click', () => setView('customers'));
$('#tabDocs').addEventListener('click', () => setView('docs'));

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
      const hay = `${c.code || ''} ${c.name || ''} ${c.phone || ''} ${c.country || ''} ${c.summary || ''} ${c.note || ''} ${c.tags || ''} ${c.country_code || ''}`.toLowerCase();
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
      <td><div class="cust-cell">${avatarHtml(c, 'sm')}<div class="cust-cell-txt"><div><b>${esc(displayName(c))}</b> ${codeChip(c)}</div><div class="muted sm">${esc((c.lang || '').toUpperCase())}${c.note ? ' · 备注：' + esc(c.note) : ''}</div></div></div></td>
      <td>${countryChip(c) || '未知'}<div class="muted sm">${lt ? '当地 ' + lt : ''}</div></td>
      <td>${esc(c.phone ? fmtPhone(c.phone) : '-')}</td>
      <td>${c.grade ? `<span class="badge ${c.grade}">${c.grade}</span>` : '<span class="muted">-</span>'}<div class="muted sm">${c.score || 0}分</div></td>
      <td>${stLabel}<div class="muted sm">AI回 ${c.bot_turns || 0} 轮</div></td>
      <td>${tg || '<span class="muted">-</span>'}</td>
      <td class="cust-sum">${esc(c.summary || '')}${c.note ? `<div class="muted sm">备注：${esc(c.note)}</div>` : ''}</td>
      <td>${fu}</td>
      <td>${fmtTime(c.last_ts)}</td>
      <td><button class="btn sm cust-open" data-jid="${esc(c.jid)}">打开</button></td>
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
  if (e.target.closest('.avatar')) { openProfileModal(tr.dataset.jid); return; }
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
    `客户 <b>${s.total || 0}</b>　A <b>${s.A || 0}</b>　B <b>${s.B || 0}</b>　C <b>${s.C || 0}</b>　待跟进 <b>${s.followup || 0}</b>`;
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
    const badge = c.grade ? `<span class="badge ${c.grade}">${c.grade}</span>` : '';
    const tags = [];
    if (followDue(c)) tags.push('<span class="tag due">⏰待跟进</span>');
    if (c.needs_human) tags.push('<span class="tag todo">待处理</span>');
    if (c.status === 'ai') tags.push('<span class="tag ai">AI</span>');
    else if (c.status === 'human') tags.push('<span class="tag human">人工</span>');
    else tags.push('<span class="tag closed">结束</span>');
    const unread = c.unread ? `<span class="unread">${c.unread}</span>` : '';
    const lt = localTimeStr(c.tz);
    const countryHtml = countryChip(c);
    const phone = c.phone ? fmtPhone(c.phone) : '';
    const metaParts = [];
    if (hasRealName(c) && c.code) metaParts.push(codeChip(c));
    if (lt) metaParts.push(`<span>当地 ${lt}</span>`);
    if (phone) metaParts.push(`<span>${esc(phone)}</span>`);
    if (c.lang) metaParts.push(`<span>${esc(String(c.lang).toUpperCase())}</span>`);
    const aliasId = (!c.phone && !hasRealName(c)) ? `ID ${String(c.jid || '').split('@')[0].slice(-8)}` : '';
    let snippetHtml = '';
    if (c.note) snippetHtml = `<span class="ci-note-inline">备注：${esc(c.note)}</span>`;
    else if (c.summary) snippetHtml = `<span class="ci-ai-inline">✦ ${esc(c.summary)}</span>`;
    else if (c.follow_up_at) snippetHtml = `<span>跟进 ${fmtDateTime(c.follow_up_at)}${c.follow_up_note ? ' · ' + esc(c.follow_up_note) : ''}</span>`;
    else if (aliasId) snippetHtml = `<span>${esc(aliasId)}</span>`;
    return `<div class="contact-item${active}" data-jid="${esc(c.jid)}">
      ${avatarHtml(c, 'clickable')}
      <div class="ci-main">
        <div class="ci-top">
          <span class="ci-name"><span class="ci-country">${countryHtml}</span><span class="ci-dot">·</span>${esc(displayName(c))}</span>
          <span class="ci-time">${fmtTime(c.last_ts)}</span>
        </div>
        <div class="ci-sub">${metaParts.join('<span class="ci-dot">·</span>') || (c.phone ? '' : '号码待同步')}</div>
        <div class="ci-bottom">
          <span class="ci-snippet">${snippetHtml}</span>
          <span class="ci-tags">${unread}${badge}${tags.join('')}</span>
        </div>
      </div>
    </div>`;
  }).join('');
}

$('#contactList').addEventListener('click', (e) => {
  const item = e.target.closest('.contact-item');
  if (!item) return;
  if (e.target.closest('.avatar')) { openProfileModal(item.dataset.jid); return; } // 点头像：看资料 / 添加为客户
  openChat(item.dataset.jid);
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
    const psig = `${c.code}|${c.name}|${c.note}|${c.tags}|${c.follow_up_at}|${c.follow_up_note}|${c.country}|${c.country_code}|${c.tz}|${c.summary}|${c.score}|${c.grade}|${c.status}|${c.lang}|${c.last_ts}|${c.slots ? JSON.stringify(c.slots) : ''}|${(state.events[0] || {}).id || ''}`;
    if (!force && sig === state.threadSig && psig === state.infoSig) return;
    state.threadSig = sig;
    renderChatHeader();
    if (force || psig !== state.infoSig) {
      // 正在资料面板里输入（编辑备注/跟进）时不要重绘，避免打断输入；离开输入框后的下一次轮询再刷新
      const ae = document.activeElement;
      const busy = !force && ae && $('#infoPanel')?.contains(ae);
      if (!busy) { state.infoSig = psig; renderInfoPanel(); }
    }
    renderMessages();
    if (force) loadContacts();
  } catch (e) {
    if (e.message !== '未登录') console.warn(e);
  }
}

function renderChatHeader() {
  const c = state.contact;
  if (!c) return;
  const av = $('#chatAvatar');
  if (av) av.innerHTML = avatarHtml(c, 'lg');
  $('#chatName').textContent = displayName(c);
  const b = $('#chatBadge');
  b.className = 'badge ' + (c.grade || '');
  b.textContent = c.grade ? `${c.grade} 类` : '';
  b.style.display = c.grade ? 'inline-block' : 'none';
  const lt = localTimeStr(c.tz);
  const ct = countryLabel(c) || '🌐 未知国家';
  const parts = [c.code || '', ct, lt ? `当地 ${lt}` : '', c.phone ? fmtPhone(c.phone) : '号码待同步', STATUS_LABEL[c.status] || c.status, `AI 已回 ${c.bot_turns || 0} 轮`];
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
  const kv = (k, v, raw = false) => `<span class="kv"><span class="k">${k}</span><span class="v">${raw ? (v || '-') : esc(v || '-')}</span></span>`;
  const lt = localTimeStr(c.tz);
  const EV_LABEL = { note: '备注', followup: '跟进', call: '沟通', status: '状态', grade: '等级', ai: 'AI 判定', system: '系统' };
  const eventsHtml = (state.events || []).length
    ? state.events.map((ev) => `<div class="ev"><span class="ev-ic ev-${esc(ev.type)}">${EV_LABEL[ev.type] || '记录'}</span><span class="ev-t">${fmtDateTime(ev.ts)}</span><span class="ev-c">${esc(ev.content)}</span></div>`).join('')
    : '<div class="muted sm">暂无跟进记录</div>';

  panel.innerHTML = `
    <div class="info-summary"><span class="k">AI 摘要</span>${esc(c.summary || '（AI 尚未总结）')}</div>

    <div class="info-sec">客户档案</div>
    <div class="info-grid">
    ${kv('客户编号', c.code || '-')}
    ${kv('最近联系', c.last_ts ? fmtDateTime(c.last_ts) : '-')}
    <span class="kv"><span class="k">等级</span>
      <select id="gradeSelect">
        <option value="">未评</option>
        ${['A', 'B', 'C'].map((g) => `<option value="${g}" ${c.grade === g ? 'selected' : ''}>${g} 类</option>`).join('')}
      </select>
    </span>
    ${kv('分数', String(c.score ?? 0))}
    ${kv('国家', countryChip(c) || '未知', true)}
    ${kv('当地时间', lt ? `${lt}${c.tz ? '（' + c.tz + '）' : ''}` : '未知时区')}
    ${kv('手机号', c.phone ? fmtPhone(c.phone) : '号码待同步')}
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
    </div>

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
      const wk = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
      html += `<div class="msg-day"><span>${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${wk}</span></div>`;
    }
    const side = m.dir === 'in' ? 'in' : 'out';
    let mediaHtml = '';
    if (m.media) {
      const url = `/api/media/${encodeURIComponent(m.media)}`;
      if (m.type === 'image') mediaHtml = `<a class="bubble-media" href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="image" loading="lazy"></a>`;
      else mediaHtml = `<a class="file" href="${url}" target="_blank" rel="noopener">📎 ${esc(m.media)}</a>`;
    }
    // 译文：只有已翻译的消息才显示译文；没翻译的在气泡内给「立即翻译」按钮（历史对话不自动翻译，新消息自动翻译）
    let trHtml = '';
    if (m.translated) {
      const isOrig = m.dir === 'out' && m.meta === 'orig';
      trHtml = `<div class="tr${isOrig ? ' tr-orig' : ''}"><span class="tr-tag">${isOrig ? '原文' : '译'}</span><span class="tr-txt">${esc(m.translated)}</span></div>`;
    } else {
      const raw = String(m.text || '').trim();
      if (raw.length >= 2 && !raw.startsWith('[')) {
        const busy = state.translating.has(m.id);
        trHtml = `<button class="tr-btn" data-tr="${esc(m.id)}"${busy ? ' disabled' : ''}>${busy ? '翻译中…' : '立即翻译'}</button>`;
      }
    }
    const who = m.sender === 'ai' ? 'AI' : m.sender === 'human' ? '我' : '';
    const bodyText = m.text && m.text !== `[${m.type}]` ? esc(m.text) : (m.type !== 'text' && !m.media ? esc(m.text) : '');
    html += `<div class="msg-row ${side}">
      <div class="bubble${m.sender === 'ai' ? ' from-ai' : ''}">
        <div class="bubble-text">${mediaHtml}${bodyText}</div>${trHtml}
        <div class="meta">${who ? `<span class="who ${m.sender === 'ai' ? 'who-ai' : ''}">${who}</span>` : ''}<span>${fmtTime(m.ts, false)}</span></div>
      </div>
    </div>`;
  }
  box.innerHTML = html || '<div class="muted" style="text-align:center;margin:auto">还没有消息</div>';
  if (nearBottom) box.scrollTop = box.scrollHeight;
}

// 气泡内「立即翻译」按钮：按条翻译，译文落库缓存，再点不会重复调模型
$('#messages').addEventListener('click', async (e) => {
  const btn = e.target.closest('.tr-btn');
  if (!btn) return;
  const id = btn.dataset.tr;
  if (!id || state.translating.has(id)) return;
  state.translating.add(id);
  btn.disabled = true;
  btn.textContent = '翻译中…';
  try {
    const r = await api(`/api/messages/${encodeURIComponent(id)}/translate`, { method: 'POST' });
    const m = state.messages.find((x) => x.id === id);
    if (m && r.translated) m.translated = r.translated;
    state.threadSig = '';
    renderMessages();
  } catch (err) {
    toast(err.message || '翻译失败');
    btn.disabled = false;
    btn.textContent = '立即翻译';
  } finally {
    state.translating.delete(id);
  }
});

// ---------- 发送 ----------
async function sendMessage() {
  const input = $('#msgInput');
  const text = input.value.trim();
  if (!text || !state.currentJid || state.sending) return;
  state.sending = true;
  $('#btnSend').disabled = true;
  $('#btnSend').textContent = '发送中…';
  try {
    const res = await api('/api/send', { method: 'POST', body: { jid: state.currentJid, text } });
    input.value = '';
    input.style.height = 'auto';
    // 立即把刚发的消息补到界面（不等下一轮刷新），体感更快
    const nowTs = Date.now();
    state.messages.push({
      id: res.id || `tmp-${nowTs}`, jid: state.currentJid, dir: 'out', sender: 'human', type: 'text',
      text: res.sent || text, translated: res.translated ? (res.original || text) : '', media: '', ts: nowTs, wa_ts: nowTs,
    });
    renderMessages();
    if (res.translated) toast('已翻译并发送');
    state.threadSig = '';
    loadThread(true);
  } catch (e) {
    toast('发送失败：' + e.message);
  } finally {
    state.sending = false;
    $('#btnSend').disabled = false;
    $('#btnSend').textContent = '发送';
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

// ---------- 客户资料卡（点头像）：看信息 / 添加为客户 ----------
$('#chatAvatar').addEventListener('click', () => {
  if (state.currentJid) openProfileModal(state.currentJid);
});

async function openProfileModal(jid) {
  if (!jid) return;
  state.profileJid = jid;
  state.profileAbout = '';
  state.profileLoading = true;
  let c = null;
  if (state.contact && state.contact.jid === jid) c = state.contact;
  if (!c) c = state.contacts.find((x) => x.jid === jid) || state.customers.find((x) => x.jid === jid) || null;
  if (!c) {
    try {
      const r = await api(`/api/contacts/${encodeURIComponent(jid)}`);
      c = r.contact;
    } catch (e) { toast(e.message || '客户不存在'); return; }
  }
  if (state.profileJid !== jid) return;
  state.profileContact = c;
  renderProfileModal();
  $('#profileModal').classList.remove('hidden');
  // 异步补读 WhatsApp 个性签名（失败静默）
  api(`/api/contacts/${encodeURIComponent(jid)}/about`).then((r) => {
    if (state.profileJid !== jid) return;
    state.profileLoading = false;
    state.profileAbout = r.about || '';
    const el = $('#pmAbout');
    if (el) el.textContent = state.profileAbout || '未设置或读取不到';
  }).catch(() => {
    if (state.profileJid !== jid) return;
    state.profileLoading = false;
    const el = $('#pmAbout');
    if (el) el.textContent = '未设置或读取不到';
  });
}

function renderProfileModal() {
  const c = state.profileContact;
  const body = $('#profileModalBody');
  if (!c || !body) return;
  const lt = localTimeStr(c.tz);
  const isFriend = tagsOf(c).includes('已加好友');
  body.innerHTML = `
    <div class="pm-hero">
      ${avatarHtml(c, 'xl')}
      <div class="pm-id">
        <div class="pm-name">${esc(displayName(c))}${c.grade ? ` <span class="badge ${c.grade}">${c.grade} 类</span>` : ''}</div>
        <div class="pm-sub">${codeChip(c)}${countryChip(c)}</div>
        <div class="pm-sub">${esc(STATUS_LABEL[c.status] || '')}${c.grade ? ` · ${c.score || 0} 分` : ''}</div>
      </div>
    </div>
    <div class="pm-grid">
      <div><span class="k">客户编号</span><span class="v">${esc(c.code || '-')}</span></div>
      <div><span class="k">手机号</span><span class="v">${c.phone ? esc(fmtPhone(c.phone)) : '号码待同步'}</span></div>
      <div><span class="k">国家 / 地区</span><span class="v">${countryChip(c) || '未知'}</span></div>
      <div><span class="k">当地当前时间</span><span class="v">${lt ? `${lt}${c.tz ? '（' + esc(c.tz) + '）' : ''}` : '未知'}</span></div>
      <div><span class="k">语言</span><span class="v">${esc((c.lang || '-').toUpperCase())}</span></div>
      <div><span class="k">最近联系</span><span class="v">${c.last_ts ? fmtDateTime(c.last_ts) : '-'}</span></div>
      <div class="wide"><span class="k">WhatsApp 签名</span><span class="v" id="pmAbout">${state.profileLoading ? '读取中…' : esc(state.profileAbout || '未设置或读取不到')}</span></div>
    </div>
    <label class="pf-row"><span>客户昵称</span><input id="pmName" maxlength="80" value="${esc(hasRealName(c) ? c.name : '')}" placeholder="对方未公开昵称时手动填写，如 Carlos"></label>
    <label class="pf-row col"><span>备注</span><textarea id="pmNote" rows="2" maxlength="1500" placeholder="客户背景、需求、报价记录…">${esc(c.note || '')}</textarea></label>
    <div class="pm-tags">${tagsOf(c).map((t) => `<span class="mini-tag">${esc(t)}</span>`).join('') || '<span class="muted sm">暂无标签</span>'}</div>
    <div class="modal-foot">
      <button class="btn" id="pmOpen">打开对话</button>
      <button class="btn ${isFriend ? 'primary-ghost' : 'primary'}" id="pmAdd">${isFriend ? '已添加为客户 ✓' : '添加为客户'}</button>
    </div>`;
  $('#pmOpen').onclick = () => {
    $('#profileModal').classList.add('hidden');
    setView('chats');
    openChat(c.jid);
  };
  $('#pmAdd').onclick = async () => {
    const name = ($('#pmName')?.value || '').trim();
    const note = $('#pmNote')?.value || '';
    try {
      const r = await api(`/api/contacts/${encodeURIComponent(c.jid)}/add`, { method: 'POST', body: { name, note } });
      state.profileContact = r.contact;
      if (state.contact && state.contact.jid === c.jid) { state.contact = r.contact; state.events = r.events || state.events; }
      toast('已添加为客户，昵称和备注已保存');
      state.threadSig = ''; state.infoSig = '';
      renderProfileModal();
      renderContacts();
      if (state.currentJid === c.jid) loadThread(true);
    } catch (e) { toast(e.message || '操作失败'); }
  };
}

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

// ---------- 外贸工作台：报价单 / 形式发票 PI / 汇率换算 ----------
const DOC_CURRENCIES = ['USD', 'CNY', 'EUR', 'GBP', 'AUD', 'CAD', 'JPY', 'KRW', 'HKD', 'SGD', 'NZD', 'AED', 'SAR', 'MXN', 'BRL', 'RUB', 'INR', 'IDR', 'MYR', 'THB', 'VND', 'PHP', 'TRY', 'ZAR', 'NGN', 'PLN', 'SEK', 'CHF', 'ARS', 'CLP', 'COP', 'PEN', 'EGP', 'ILS', 'PKR', 'BDT', 'KZT', 'UAH', 'CZK', 'HUF', 'RON', 'DKK', 'NOK'];
const DOC_CUR_SYM = { USD: '$', EUR: '€', GBP: '£', CNY: '¥', JPY: '¥', HKD: 'HK$', AUD: 'A$', CAD: 'C$', SGD: 'S$' };
const DOC_STATUS = { draft: '草稿', sent: '已发客户', confirmed: '已确认' };
state.docs = [];
state.docsTab = 'quotation';
state.editingDocId = 0;
state.docCustomers = [];

function docMoney(n, cur) {
  const sym = DOC_CUR_SYM[cur] || '';
  const v = (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return sym ? `${sym}${v}` : `${cur} ${v}`;
}
function fillCurSelects() {
  const opts = DOC_CURRENCIES.map((c) => `<option value="${c}">${c}</option>`).join('');
  const dc = $('#docCurrency'); if (dc) { dc.innerHTML = opts; dc.value = 'USD'; }
  const ff = $('#fxFrom'); if (ff) { ff.innerHTML = opts; ff.value = 'USD'; }
  const ft = $('#fxTo'); if (ft) { ft.innerHTML = opts; ft.value = 'CNY'; }
}

async function loadDocs() {
  try { const d = await api('/api/docs'); state.docs = d.docs || []; state.docCustomers = (await api('/api/contacts?limit=2000')).contacts || []; renderDocs(); fillDocCustomerSelect(); } catch {}
}

function fillDocCustomerSelect() {
  const sel = $('#docCustomer'); if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = '<option value="">— 手动填写 / 不关联 —</option>' + (state.docCustomers || []).map((c) => {
    const label = `${c.name || c.phone}${c.country ? ' · ' + c.country : ''}${c.phone ? ' · ' + c.phone : ''}`;
    return `<option value="${esc(c.jid)}">${esc(label)}</option>`;
  }).join('');
  sel.value = cur || '';
}

function renderDocs() {
  const body = $('#docsBody'); if (!body) return;
  const isFx = state.docsTab === 'fx';
  $('#docsListPane').classList.toggle('hidden', isFx || !$('#docEditor').classList.contains('hidden'));
  $('#fxPane').classList.toggle('hidden', !isFx);
  $('#btnNewDoc').classList.toggle('hidden', isFx);
  document.querySelectorAll('#docsTabs .chip').forEach((b) => b.classList.toggle('active', b.dataset.dt === state.docsTab));
  if (isFx) return;
  const list = (state.docs || []).filter((d) => (d.type === 'pi' ? 'pi' : 'quotation') === state.docsTab);
  const typeLabel = state.docsTab === 'pi' ? '形式发票 PI' : '报价单';
  $('#btnNewDoc').textContent = `+ 新建${typeLabel}`;
  if (!list.length) {
    body.innerHTML = `<tr><td colspan="9" class="muted" style="text-align:center;padding:30px">还没有${typeLabel}，点右上角「+ 新建」开始</td></tr>`;
    return;
  }
  body.innerHTML = list.map((d) => `<tr data-id="${d.id}">
    <td><b>${esc(d.doc_no)}</b></td>
    <td>${d.type === 'pi' ? '<span class="tag human">PI</span>' : '<span class="tag ai">报价单</span>'}</td>
    <td>${esc(d.customer_company || d.customer_name || '-')}</td>
    <td>${esc(d.customer_country || '-')}</td>
    <td>${esc(d.currency)}</td>
    <td><b>${docMoney(d.total, d.currency)}</b></td>
    <td><select class="doc-status-sel" data-id="${d.id}">${Object.entries(DOC_STATUS).map(([k, v]) => `<option value="${k}" ${d.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
    <td>${fmtDateTime(d.updated_ts)}</td>
    <td class="doc-ops">
      <button class="btn sm" data-dact="edit" data-id="${d.id}">编辑</button>
      <button class="btn sm" data-dact="print" data-id="${d.id}">打印</button>
      <button class="btn sm" data-dact="del" data-id="${d.id}">删除</button>
    </td>
  </tr>`).join('');
}

function setDocsTab(dt) {
  state.docsTab = dt;
  closeDocEditor(true);
  renderDocs();
  if (dt === 'fx') { if (!state.fx) loadFx(); else renderFx(); }
  else loadDocs();
}

$('#docsTabs').addEventListener('click', (e) => {
  const b = e.target.closest('.chip'); if (!b) return;
  setDocsTab(b.dataset.dt);
});

$('#docsBody').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-dact]'); if (!b) return;
  const id = Number(b.dataset.id);
  if (b.dataset.dact === 'edit') editDoc(id);
  else if (b.dataset.dact === 'print') window.open(`/api/docs/${id}/print`, '_blank');
  else if (b.dataset.dact === 'del') {
    if (!confirm('确定删除这张单证吗？删除后不可恢复。')) return;
    try { await api(`/api/docs/${id}`, { method: 'DELETE' }); toast('已删除'); loadDocs(); } catch (err) { toast(err.message); }
  }
});
$('#docsBody').addEventListener('change', async (e) => {
  const sel = e.target.closest('.doc-status-sel'); if (!sel) return;
  try {
    await api(`/api/docs/${sel.dataset.id}/status`, { method: 'POST', body: { status: sel.value } });
    toast('状态已更新'); loadDocs();
  } catch (err) { toast(err.message); loadDocs(); }
});

// ----- 单证编辑器 -----
function openDocEditorShell(title) {
  closeDocEditor(true);
  state.editingDocId = 0;
  $('#docEditTitle').textContent = title;
  $('#docNoLabel').textContent = '保存后自动生成单号';
  $('#docsListPane').classList.add('hidden');
  $('#fxPane').classList.add('hidden');
  $('#docEditor').classList.remove('hidden');
  $('#btnNewDoc').classList.add('hidden');
  $('#docItems').innerHTML = '';
  addDocItemRow({ unit: 'pcs' });
}

function closeDocEditor(silent) {
  const ed = $('#docEditor'); if (!ed) return;
  if (!ed.classList.contains('hidden')) {
    ed.classList.add('hidden');
    if (!silent) renderDocs();
    else { $('#docsListPane').classList.toggle('hidden', state.docsTab === 'fx'); $('#btnNewDoc').classList.toggle('hidden', state.docsTab === 'fx'); }
  }
}

function newDoc() {
  const isPI = state.docsTab === 'pi';
  openDocEditorShell(isPI ? '新建形式发票 PROFORMA INVOICE' : '新建报价单 QUOTATION');
  $('#docCustomer').value = '';
  $('#docCompany').value = ''; $('#docContact').value = ''; $('#docPhone').value = ''; $('#docCountry').value = ''; $('#docEmail').value = '';
  $('#docCurrency').value = 'USD'; $('#docIncoterm').value = 'FOB'; $('#docPort').value = '';
  const d = new Date(); d.setDate(d.getDate() + 15);
  $('#docValid').value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  $('#docValidLabel').firstChild.textContent = isPI ? '有效期 / 付款期限说明' : '报价有效期至';
  $('#docPayment').value = '100% before shipment';
  $('#docLead').value = 'To be confirmed';
  $('#docFreight').value = '0'; $('#docNotes').value = '';
  recalcDocTotals();
}

async function editDoc(id) {
  try {
    const { doc } = await api(`/api/docs/${id}`);
    openDocEditorShell(doc.type === 'pi' ? '编辑形式发票 PROFORMA INVOICE' : '编辑报价单 QUOTATION');
    state.editingDocId = doc.id;
    $('#docEditTitle').textContent = doc.type === 'pi' ? '编辑形式发票 PROFORMA INVOICE' : '编辑报价单 QUOTATION';
    $('#docNoLabel').textContent = `单号 ${doc.doc_no}`;
    fillDocCustomerSelect();
    $('#docCustomer').value = doc.customer_jid || '';
    $('#docCompany').value = doc.customer_company || '';
    $('#docContact').value = doc.customer_name || '';
    $('#docPhone').value = doc.customer_phone || '';
    $('#docCountry').value = doc.customer_country || '';
    $('#docEmail').value = doc.customer_email || '';
    $('#docCurrency').value = doc.currency || 'USD';
    $('#docIncoterm').value = doc.incoterm || 'FOB';
    $('#docPort').value = doc.port || '';
    $('#docValid').value = /^\d{4}-\d{2}-\d{2}$/.test(doc.valid_until || '') ? doc.valid_until : '';
    $('#docValidLabel').firstChild.textContent = doc.type === 'pi' ? '有效期 / 付款期限说明' : '报价有效期至';
    $('#docPayment').value = doc.payment || '100% before shipment';
    $('#docLead').value = doc.lead_time || 'To be confirmed';
    $('#docFreight').value = doc.freight || 0;
    $('#docNotes').value = doc.notes || '';
    $('#docItems').innerHTML = '';
    (doc.items && doc.items.length ? doc.items : [{ unit: 'pcs' }]).forEach((it) => addDocItemRow(it));
    recalcDocTotals();
  } catch (e) { toast(e.message || '加载失败'); }
}

function addDocItemRow(it = {}) {
  const tb = $('#docItems'); if (!tb) return;
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input class="di-desc" maxlength="200" placeholder="如：Custom Laptop Bag" value="${esc(it.desc || '')}"></td>
    <td><input class="di-spec" maxlength="200" placeholder="材质 / 尺寸 / 颜色" value="${esc(it.spec || '')}"></td>
    <td><input class="di-qty" type="number" min="0" step="any" value="${it.qty ?? 0}"></td>
    <td><input class="di-unit" maxlength="20" value="${esc(it.unit || 'pcs')}"></td>
    <td><input class="di-price" type="number" min="0" step="any" value="${it.price ?? 0}"></td>
    <td class="di-sub r">0.00</td>
    <td><button class="btn sm di-del" title="删除该行">✕</button></td>`;
  tr.querySelector('.di-del').addEventListener('click', () => { tr.remove(); if (!tb.children.length) addDocItemRow({ unit: 'pcs' }); recalcDocTotals(); });
  tb.appendChild(tr);
  recalcDocTotals();
}

$('#docItems').addEventListener('input', recalcDocTotals);
$('#docFreight').addEventListener('input', recalcDocTotals);
$('#docCurrency').addEventListener('change', recalcDocTotals);
$('#docAddRow').addEventListener('click', () => addDocItemRow({ unit: 'pcs' }));
$('#btnNewDoc').addEventListener('click', newDoc);
$('#docCancel').addEventListener('click', () => { closeDocEditor(false); });

$('#docCustomer').addEventListener('change', () => {
  const jid = $('#docCustomer').value;
  const c = (state.docCustomers || []).find((x) => x.jid === jid);
  if (!c) return;
  $('#docContact').value = c.name || '';
  $('#docPhone').value = c.phone || '';
  $('#docCountry').value = c.country || '';
});

function readDocItems() {
  return [...document.querySelectorAll('#docItems tr')].map((tr) => ({
    desc: tr.querySelector('.di-desc')?.value.trim() || '',
    spec: tr.querySelector('.di-spec')?.value.trim() || '',
    qty: Number(tr.querySelector('.di-qty')?.value) || 0,
    unit: tr.querySelector('.di-unit')?.value.trim() || 'pcs',
    price: Number(tr.querySelector('.di-price')?.value) || 0,
  })).filter((it) => it.desc || it.qty || it.price);
}

function recalcDocTotals() {
  const cur = $('#docCurrency')?.value || 'USD';
  let subtotal = 0;
  document.querySelectorAll('#docItems tr').forEach((tr) => {
    const qty = Number(tr.querySelector('.di-qty')?.value) || 0;
    const price = Number(tr.querySelector('.di-price')?.value) || 0;
    const sub = qty * price;
    subtotal += sub;
    const cell = tr.querySelector('.di-sub'); if (cell) cell.textContent = sub.toFixed(2);
  });
  const freight = Number($('#docFreight')?.value) || 0;
  const total = subtotal + freight;
  $('#docSubtotal').textContent = docMoney(subtotal, cur);
  $('#docFreightShow').textContent = docMoney(freight, cur);
  $('#docTotal').textContent = docMoney(total, cur);
  // 汇率参考行
  const ref = $('#docTotalRef');
  const fx = state.fx;
  if (ref && fx && fx.rates && fx.rates[cur]) {
    const usd = total / fx.rates[cur];
    if (cur === 'CNY') ref.textContent = `≈ ${docMoney(usd, 'USD')} USD（按当前汇率）`;
    else ref.textContent = `≈ ${docMoney(usd, 'USD')} USD · ${docMoney(usd * (fx.rates.CNY || 0), 'CNY')} CNY（按当前汇率）`;
  } else if (ref) ref.textContent = '';
}

async function saveDoc(printAfter) {
  const items = readDocItems();
  if (!items.length) return toast('请至少填写一行商品（品名、数量、单价）');
  if (!state.fx) { try { await loadFx(); } catch {} }
  const payload = {
    id: state.editingDocId || undefined,
    type: state.docsTab === 'pi' ? 'pi' : 'quotation',
    customer_jid: $('#docCustomer').value || '',
    customer_company: $('#docCompany').value.trim(),
    customer_name: $('#docContact').value.trim(),
    customer_phone: $('#docPhone').value.trim(),
    customer_country: $('#docCountry').value.trim(),
    customer_email: $('#docEmail').value.trim(),
    currency: $('#docCurrency').value,
    incoterm: $('#docIncoterm').value,
    port: $('#docPort').value.trim(),
    valid_until: $('#docValid').value,
    payment: $('#docPayment').value.trim(),
    lead_time: $('#docLead').value.trim(),
    notes: $('#docNotes').value.trim(),
    freight: Number($('#docFreight').value) || 0,
    items,
  };
  try {
    const r = await api('/api/docs', { method: 'POST', body: payload });
    const doc = r.doc;
    state.editingDocId = doc.id;
    $('#docNoLabel').textContent = `单号 ${doc.doc_no}`;
    toast(`已保存：${doc.doc_no}`);
    await loadDocs();
    // 保持编辑器打开
    $('#docEditor').classList.remove('hidden'); $('#docsListPane').classList.add('hidden'); $('#btnNewDoc').classList.add('hidden');
    recalcDocTotals();
    if (printAfter) window.open(`/api/docs/${doc.id}/print`, '_blank');
  } catch (e) { toast(e.message || '保存失败'); }
}
$('#docSave').addEventListener('click', () => saveDoc(false));
$('#docSavePrint').addEventListener('click', () => saveDoc(true));

// ----- 汇率换算 -----
async function loadFx(force = false) {
  try { state.fx = await api('/api/fx' + (force ? '?force=1' : '')); renderFx(); } catch (e) { toast(e.message || '汇率加载失败'); }
}
function fxConvert() {
  const fx = state.fx; const out = $('#fxResult');
  if (!fx || !fx.rates) { out.textContent = '-'; return; }
  const amt = Number($('#fxAmount')?.value) || 0;
  const from = $('#fxFrom').value, to = $('#fxTo').value;
  const rf = fx.rates[from], rt = fx.rates[to];
  if (!rf || !rt) { out.textContent = '无该币种汇率'; return; }
  const val = amt / rf * rt;
  out.innerHTML = `<span class="muted">${amt.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${from} =</span> <b>${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${to}</b>
    <div class="muted sm">1 ${from} = ${(rt / rf).toFixed(4)} ${to} · 1 ${to} = ${(rf / rt).toFixed(4)} ${from}</div>`;
}
function renderFx() {
  const fx = state.fx; if (!fx) return;
  if (!state.fx.rates.CNY) { /* 无 */ }
  const meta = $('#fxMeta');
  const t = new Date(fx.ts || Date.now());
  const src = fx.source === 'fallback' ? '内置备用汇率（接口暂不可用）' : fx.source;
  if (meta) meta.textContent = `来源：${src}${fx.updated ? ' · 官方更新 ' + fx.updated : ''} · 获取于 ${fmtDateTime(t.getTime())}`;
  fxConvert();
  const tb = $('#fxTable'); if (!tb || !fx.rates) return;
  const list = ['USD', 'CNY', 'EUR', 'GBP', 'AUD', 'CAD', 'JPY', 'KRW', 'HKD', 'SGD', 'AED', 'SAR', 'MXN', 'BRL', 'RUB', 'INR', 'IDR', 'THB', 'VND', 'TRY', 'ZAR'];
  tb.innerHTML = `<table class="fx-tab"><thead><tr><th>币种</th><th>1 USD =</th><th>1 单位 = USD</th><th>1 单位 = CNY</th></tr></thead><tbody>` +
    list.filter((c) => fx.rates[c]).map((c) => `<tr><td><b>${c}</b></td><td>${fx.rates[c].toFixed(4)}</td><td>${(1 / fx.rates[c]).toFixed(5)}</td><td>${((1 / fx.rates[c]) * (fx.rates.CNY || 0)).toFixed(4)}</td></tr>`).join('') +
    '</tbody></table>';
}
['fxAmount'].forEach((id) => $('#' + id)?.addEventListener('input', fxConvert));
['fxFrom', 'fxTo'].forEach((id) => $('#' + id)?.addEventListener('change', fxConvert));
$('#fxSwap')?.addEventListener('click', () => { const a = $('#fxFrom'), b = $('#fxTo'); const t = a.value; a.value = b.value; b.value = t; fxConvert(); });
$('#fxRefresh')?.addEventListener('click', async () => { toast('正在刷新汇率…'); await loadFx(true); toast('汇率已刷新'); });

// 进入工作台时初始化下拉与汇率（后续 setView 会再刷新数据）
fillCurSelects();

// ---------- 弹窗关闭 ----------
document.querySelectorAll('.modal-close').forEach((b) => b.addEventListener('click', () => {
  $(`#${b.dataset.close}`).classList.add('hidden');
}));
document.querySelectorAll('.modal').forEach((m) => m.addEventListener('click', (e) => {
  if (e.target === m) m.classList.add('hidden');
}));

// ---------- 自启 ----------
boot();