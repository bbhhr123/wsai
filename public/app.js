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
  threadSig: '',
  lastIncomingId: '',
  sending: false,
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
  ];
}

async function loadContacts() {
  try {
    const data = await api(`/api/contacts?filter=${encodeURIComponent(state.filter)}&q=${encodeURIComponent(state.q)}`);
    state.contacts = data.contacts || [];
    state.stats = data.stats || {};
    renderContacts();
  } catch {}
}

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
    `客户 <b>${s.total || 0}</b>　待处理 <b>${s.todo || 0}</b>　A <b>${s.A || 0}</b>　B <b>${s.B || 0}</b>　C <b>${s.C || 0}</b>`;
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
    if (c.needs_human) tags.push('<span class="tag todo">待跟进</span>');
    if (c.status === 'ai') tags.push('<span class="tag ai">AI</span>');
    else if (c.status === 'human') tags.push('<span class="tag human">人工</span>');
    else tags.push('<span class="tag closed">结束</span>');
    const unread = c.unread ? `<span class="unread">${c.unread}</span>` : '';
    return `<div class="contact-item${active}" data-jid="${esc(c.jid)}">
      <div class="avatar">${initial}</div>
      <div class="ci-main">
        <div class="ci-top"><span class="ci-name">${esc(c.name || c.phone)}</span><span class="ci-time">${fmtTime(c.last_ts)}</span></div>
        <div class="ci-bottom">
          <span class="ci-snippet">${esc(c.summary || (c.country ? c.country + ' · ' : '') + (c.phone || ''))}</span>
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
    const sig = `${state.messages.length}|${state.messages[state.messages.length - 1]?.id || ''}|${state.messages.map((m) => (m.translated || '').length).join(',')}|${state.contact.status}|${state.contact.grade}|${state.contact.needs_human}`;
    if (!force && sig === state.threadSig) return;
    state.threadSig = sig;
    renderChatHeader();
    renderInfoPanel();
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
  const parts = [c.phone, c.country, STATUS_LABEL[c.status] || c.status, `AI 已回 ${c.bot_turns} 轮`];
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
  panel.innerHTML = `
    <div class="info-summary"><span class="k">摘要</span>${esc(c.summary || '（AI 尚未总结）')}</div>
    ${kv('等级', '')}
    <span class="kv"><span class="k">等级</span>
      <select id="gradeSelect">
        <option value="">未评</option>
        ${['A', 'B', 'C'].map((g) => `<option value="${g}" ${c.grade === g ? 'selected' : ''}>${g} 类</option>`).join('')}
      </select>
    </span>
    ${kv('分数', String(c.score ?? 0))}
    ${kv('身份', ROLE_LABEL[s.role] || s.role || '-')}
    ${kv('市场', s.market)}
    ${kv('品类', s.product)}
    ${kv('数量', s.qty_num ? s.qty_num + ' pcs' : '-')}
    ${kv('定制', s.custom === true ? '要定制' : s.custom === false ? '不要定制' : '-')}
    ${kv('时间', TL_LABEL[s.timeline] || '-')}
    ${kv('有店/公司', s.business === true ? '是' : s.business === false ? '否' : '-')}
    ${kv('语言', c.lang)}
    ${kv('广告来源', ad)}
    ${s.notes ? `<div class="info-summary"><span class="k">备注</span>${esc(s.notes)}</div>` : ''}
  `;
  const sel = $('#gradeSelect');
  if (sel) sel.addEventListener('change', async () => {
    try {
      await api(`/api/contacts/${encodeURIComponent(c.jid)}/grade`, { method: 'POST', body: { grade: sel.value } });
      toast('等级已更新');
      state.threadSig = '';
      loadThread(true);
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
function openSettings() {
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
  try {
    const res = await api('/api/settings', {
      method: 'POST',
      body: { moq: $('#setMoq').value, a_min_score: $('#setAMin').value, company, extra_prompt: $('#setExtra').value.trim() },
    });
    state.settings = { ...state.settings, ...res.settings };
    toast('设置已保存（下一条回复生效）');
    $('#settingsModal').classList.add('hidden');
  } catch (e) { $('#setMsg').textContent = e.message; }
});

// ---------- 弹窗关闭 ----------
document.querySelectorAll('.modal-close').forEach((b) => b.addEventListener('click', () => {
  $(`#${b.dataset.close}`).classList.add('hidden');
}));
document.querySelectorAll('.modal').forEach((m) => m.addEventListener('click', (e) => {
  if (e.target === m) m.classList.add('hidden');
}));

// ---------- 自启 ----------
boot();