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
  starred: [],
  pinned: [],
  settings: null,
  wa: null,
  infoOpen: false,
  infoTab: 'info',
  infoSig: '',
  infoDirty: false,
  infoRenderSig: '',
  events: [],
  view: 'chats',
  kb: { data: null, lib: 'all', sectionId: '', search: '', catQ: '', editing: null, busy: false, notesLoaded: false, loadSeq: 0 },
  products: { data: null, industryId: '', busy: false, editing: null, industryEditing: null, loadSeq: 0, lastAt: 0 },
  hideCountry: (() => { try { return localStorage.getItem('wsai_hide_country') === '1'; } catch { return false; } })(),
  customers: [],
  custFilter: 'all',
  custQ: '',
  custStage: '',
  threadSig: '',
  lastIncomingId: '',
  sending: false,
  notifySince: 0,
  profileJid: null,
  profileContact: null,
  profileAbout: '',
  profileLoading: false,
  translating: new Set(),
  replyTo: null,
  suggestions: [],
  suggestCache: new Map(),
  suggestTried: new Set(),
  suggestLang: 'en',
  suggestLoading: false,
  suggestOpen: false,
  suggestError: '',
  suggestSig: '',
  suggestSeq: 0,
  quickReplies: [],
  quickLoaded: false,
  upload: null,
  forwardMsgId: null,
  contactsEtag: '',
  contactsSig: '',
  customersSig: '',
  threadCache: new Map(),
  threadBusy: false,
  threadBusyId: 0,
  threadBusyJid: '',
  threadReqId: 0,
  threadLoading: false,
  threadSeq: 0,
  contactsBusy: false,
  contactsPending: false,
  waBusy: false,
  notifyBusy: false,
  shownMsgIds: new Set(),
  shownHandoffs: new Map(),
  msgSig: '',
  customersBusy: false,
  customersPending: false,
  customersEtag: '',
  copiedHint: false,
  addPromptDismissed: new Set(),
  addBarSig: '',
  mediaLoading: new Set(),
  olderHistoryLoading: false,
  olderHistorySeq: 0,
  noOlderJid: '',
  lastOlderAttemptAt: 0,
  suppressOlderAutoUntil: 0,
  scrollUnread: 0,
  expandedCustTags: new Set(),
  user: null, perms: [], waAccounts: [], workspaces: [], teamUsers: [],
  wsScope: '', accFilter: '',
};
const ROLE_BADGE = { owner: '老板', admin: '主管', sales: '业务员', support: '客服', viewer: '只读' };
const ROLE_FULL = { owner: '老板 / 超级管理员', admin: '管理员', sales: '业务员', support: '客服', viewer: '只读账号' };
/** 账号按钮显示名：显示名若是角色称呼（如“老板”）则优先用登录名，避免右上角只剩一个“老板” */
function accountDisplayName(user) {
  const uname = String(user?.username || '').trim();
  const dname = String(user?.display_name || '').trim();
  const generic = !dname || /^(老板|主管|管理员|业务员|客服|只读|owner|admin|sales|support|viewer)$/i.test(dname);
  if (generic && uname) return uname;
  return dname || uname || '账号';
}
/** 当前登录账号是否拥有某权限 */
function can(perm) { return Array.isArray(state.perms) && state.perms.includes(perm); }
/** 按角色显示/隐藏入口：业务员看不到知识库、设置、团队；只读账号不能发消息 */
function applyRoleUi() {
  const kbTab = $('#tabKb'); if (kbTab) kbTab.classList.toggle('hidden', !can('kb.read'));
  const prodTab = $('#tabProducts'); if (prodTab) prodTab.classList.toggle('hidden', !can('kb.read'));
  const setBtn = $('#btnSettings'); if (setBtn) setBtn.classList.toggle('hidden', !can('settings.write'));
  const teamBtn = $('#btnTeam'); if (teamBtn) teamBtn.classList.toggle('hidden', !(can('team.manage') || can('wa.manage')));
  const fmtChip = document.querySelector('#docsTabs [data-dt="funnel"]'); if (fmtChip) fmtChip.classList.toggle('hidden', !(can('funnel') || can('funnel.view')));
  const expBtn = $('#btnExportCust'); if (expBtn) expBtn.classList.toggle('hidden', !can('data.export'));
  const badge = $('#userBadge');
  const menuSettings = $('#userMenuSettings');
  const menuTeam = $('#userMenuTeam');
  if (menuSettings) menuSettings.classList.toggle('hidden', !can('settings.write'));
  if (menuTeam) menuTeam.classList.toggle('hidden', !(can('team.manage') || can('wa.manage')));
  if (badge && state.user) {
    const u = state.user;
    const primary = accountDisplayName(u);
    const roleLabel = ROLE_BADGE[u.role] || u.role || '';
    const fullRole = ROLE_FULL[u.role] || roleLabel;
    const initial = (String(u.username || primary || 'U').trim()[0] || 'U').toUpperCase();
    badge.innerHTML = `<span class="ub-avatar">${esc(initial)}</span><span class="ub-name">${esc(primary)}</span>${roleLabel ? `<span class="ub-role">${esc(roleLabel)}</span>` : ''}`;
    const btn = $('#userMenuBtn');
    if (btn) btn.setAttribute('title', `${primary} · ${fullRole} · 账号菜单`);
    const av = $('#userMenuAvatar'); if (av) av.textContent = initial;
    const nm = $('#userMenuName'); if (nm) nm.textContent = primary;
    const rl = $('#userMenuRole'); if (rl) rl.textContent = fullRole;
  }
  const sep = $('#userMenuSep'); if (sep) sep.classList.toggle('hidden', !(menuSettings && !menuSettings.classList.contains('hidden')) && !(menuTeam && !menuTeam.classList.contains('hidden')));
  const sideCtx = $('#sideCtx'); if (sideCtx) sideCtx.classList.remove('hidden');
  if (!can('chat')) {
    const input = $('#msgInput'); if (input) { input.disabled = true; input.placeholder = '只读账号：不能发送消息'; }
    const send = $('#btnSend'); if (send) { send.disabled = true; send.title = '只读账号'; }
  }
  if (!can('kb.read') && state.view === 'kb') setView('chats');
  try {
    window.__wsaiState = state; window.__wsaiCan = can;
    document.documentElement.dataset.role = state.user?.role || '';
    window.dispatchEvent(new CustomEvent('wsai:role', { detail: { role: state.user?.role || '', perms: state.perms || [], user: state.user || null } }));
  } catch {}
}
/** 侧栏上下文：工作空间（老板可切换）+ WhatsApp 账号筛选 + 当前用户 */
function setupSideCtx() {
  const wsSel = $('#wsSelect'), accSel = $('#accSelect');
  if (wsSel) {
    const ws = Array.isArray(state.workspaces) ? state.workspaces : [];
    const showWs = state.user?.role === 'owner' && ws.length > 1;
    wsSel.classList.toggle('hidden', !showWs);
    wsSel.innerHTML = `<option value="">${window.matchMedia('(max-width: 520px)').matches ? '全部空间' : '全部工作空间'}</option>` + ws.map((w) => `<option value="${esc(w.id)}">${esc(w.name || w.id)}</option>`).join('');
    wsSel.value = state.wsScope || '';
    wsSel.onchange = () => { state.wsScope = wsSel.value; state.contactsEtag = ''; state.customersEtag = ''; loadContacts(true); if (state.view === 'customers') loadCustomers(); };
  }
  if (accSel) {
    const accs = Array.isArray(state.waAccounts) ? state.waAccounts : [];
    accSel.classList.toggle('hidden', accs.length <= 1 && state.user?.role !== 'owner');
    accSel.innerHTML = '<option value="">全部账号</option>' + accs.map((a) => `<option value="${esc(a.id)}">${esc(a.name || a.id)}</option>`).join('');
    accSel.value = state.accFilter || '';
    accSel.onchange = () => { state.accFilter = accSel.value; state.contactsEtag = ''; state.customersEtag = ''; loadContacts(true); if (state.view === 'customers') loadCustomers(); };
  }
}

const STATUS_LABEL = { ai: 'AI 托管中', human: '人工 / 待跟进', closed: '已结束' };
const STAGE_LABEL = { new: '新询盘', contacted: '已联系', quoted: '已报价', sampling: '样品中', won: '已成交', lost: '已流失' };
const STAGE_ORDER = ['new', 'contacted', 'quoted', 'sampling', 'won', 'lost'];
const LOST_REASONS = ['价格太高', '交期/运费', '付款方式', '规格/质量不符', '已选别家', '暂无需求', '失联未回复', '其他'];
const ROLE_LABEL = { wholesale: '批发/品牌/进口', retailer: '零售店', dropship: '一件代发', personal: '个人自用' };
const TL_LABEL = { lt1m: '1 个月内', '1_3m': '1–3 个月', gt3m: '3 个月以上' };
/** 清理 AI 槽位/字段里的占位值：unknown / 未知 / null / n/a 一律视为“未确认”，界面上不展示生硬的“未知” */
function knownVal(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (/^(unknown|未知|未识别|n\/?a|null|undefined|none|-|—)$/i.test(s)) return '';
  return s;
}
function knownRole(s) { const v = knownVal(s?.role); return v ? (ROLE_LABEL[v] || '') : ''; }
function knownTimeline(s) { const v = knownVal(s?.timeline); return v ? (TL_LABEL[v] || '') : ''; }
function langLabel(c) { const v = knownVal(c?.lang); return v ? v.toUpperCase() : ''; }
function aiGlobalOn() { return String(state.settings?.ai_global ?? '1') === '1'; }
function followupGlobalOn() { return String(state.settings?.ai_followup_enabled ?? '1') === '1'; }
/** 总开关语义：AI 接待总开关关闭时，任何客户的 AI 接待都视为关；总开关打开时按单个客户状态显示 */
function effectiveAiOn(c) { return aiGlobalOn() && c?.status === 'ai'; }
/** 总开关语义：沉默跟进必须同时满足总开关开、AI 接待生效、单客开关开且未跟满 */
function effectiveFollowupOn(c) {
  return followupGlobalOn() && effectiveAiOn(c) && Number(c?.ai_followup_on ?? 0) === 1 && Number(c?.ai_followup_done || 0) !== 1;
}
function statusLabel(c) {
  const v = knownVal(c?.status);
  const base = STATUS_LABEL[v] || (v ? v : '待跟进');
  if (!aiGlobalOn()) return 'AI 接待关（总开关关）';
  if (v === 'ai') return base;
  if (v === 'human') return 'AI 接待关（人工跟进）';
  return base;
}
const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const EMOJIS = ['😀','😁','😂','🤣','😊','😇','🙂','😉','😍','🥰','😘','😜','🤝','👍','👎','👏','🙏','💪','🔥','✨','🎉','✅','❌','⏰','📌','📝','📎','📄','🖼️','🎥','🎤','💰','💵','🛒','📦','🚚','✈️','🌍','📱','💬','❤️','🧡','💛','💚','💙','💜','🤍','😮','😢','😭','😡','🤔','😴','🤗','🤩','😎','🙌','👌','🤙'];
const EMOJI_GROUPS = {
  all: EMOJIS,
  smile: ['😀','😁','😂','🤣','😊','😇','🙂','😉','😍','🥰','😘','😜','😮','😢','😭','😡','🤔','😴','🤗','🤩','😎'],
  hand: ['🤝','👍','👎','👏','🙏','💪','🙌','👌','🤙'],
  thing: ['🔥','✨','🎉','✅','❌','⏰','📌','📝','📎','📄','🖼️','🎥','🎤','💰','💵','🛒','📦','🚚','✈️','🌍','📱','💬'],
  heart: ['❤️','🧡','💛','💚','💙','💜','🤍'],
};
let emojiGroup = 'all';
function renderEmojiPanel() {
  const panel = $('#emojiPanel'); if (!panel) return;
  const tabs = [['all', '全部'], ['smile', '表情'], ['hand', '手势'], ['thing', '物件'], ['heart', '爱心']];
  const list = EMOJI_GROUPS[emojiGroup] || EMOJIS;
  panel.innerHTML = `<div class="emoji-tabs">${tabs.map(([id, label]) => `<button type="button" class="emoji-tab${emojiGroup === id ? ' active' : ''}" data-eg="${id}">${label}</button>`).join('')}</div>
    <div class="emoji-grid">${list.map((e) => `<button type="button" class="emoji-btn">${e}</button>`).join('')}</div>`;
  panel.dataset.ready = '1';
}

// ---------- 基础 ----------
async function api(path, opts = {}) {
  const { etag, ...fetchOpts } = opts;
  const isForm = typeof FormData !== 'undefined' && fetchOpts.body instanceof FormData;
  const headers = isForm ? {} : { 'Content-Type': 'application/json' };
  if (etag) headers['If-None-Match'] = etag;
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers,
    ...fetchOpts,
    body: fetchOpts.body ? (isForm ? fetchOpts.body : JSON.stringify(fetchOpts.body)) : undefined,
  });
  if (res.status === 304) return { __notModified: true };
  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 401) { showLogin(); throw new Error('未登录'); }
  if (!res.ok) { const err = new Error(data.error || `HTTP ${res.status}`); err.status = res.status; err.data = data; throw err; }
  return data;
}

let toastTimer = null;
function toast(msg, duration = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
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
const tzFmtCache = new Map();
const localTimeCache = new Map();
function localTimeStr(tz) {
  if (!tz) return '';
  // 按分钟缓存 + 复用 Intl 格式器（列表几百个联系人时不再每次重绘都新建格式器）
  const key = `${tz}|${Math.floor(Date.now() / 60000)}`;
  const hit = localTimeCache.get(key);
  if (hit !== undefined) return hit;
  try {
    let fmt = tzFmtCache.get(tz);
    if (!fmt) { fmt = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }); tzFmtCache.set(tz, fmt); }
    const v = fmt.format(new Date());
    if (localTimeCache.size > 600) localTimeCache.clear();
    localTimeCache.set(key, v);
    return v;
  } catch { return ''; }
}
function countryLabel(c) {
  if (!c || state.hideCountry) return '';
  return knownVal(c.country) || knownVal(c.country_code) || '';
}
/** HTML 用的国家小徽章（ISO 两字母色块，不依赖 emoji 字体）；识别不到国家或全局隐藏时返回空字符串 */
function countryChip(c) {
  if (!c || state.hideCountry) return '';
  const code = knownVal(c.country_code).toUpperCase();
  const name = knownVal(c.country);
  if (!code && !name) return '';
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
  // 名字获取链：真实昵称 > 格式化手机号 > 客户编号（用户要求：拿不到名字就写电话号码）
  const p = c.phone || '';
  if (p) return fmtPhone(p);
  if (c.code) return `客户 ${c.code}`;
  const id = String(c.jid || '').split('@')[0].replace(/\D/g, '');
  return id ? `客户 ${id.slice(-6)}` : '未命名客户';
}
function hasRealName(c) { return !!c && !isNumericName(c.name); }
function isWaAdded(c) { return Number(c?.wa_saved) === 1 || Number(c?.wa_confirmed) === 1; }
function isWaConfirmed(c) { return Number(c?.wa_confirmed) === 1; }
function waStatusHtml(c) {
  return isWaAdded(c) ? '<span class="tag saved">已添加联系人</span>' : '';
}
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
function resetUiSigs() {
  state.contactsSig = '';
  state.customersSig = '';
  state.headerSig = '';
  state.infoSig = '';
  state.threadSig = '';
  state.threadMsgSig = '';
  state.addBarSig = '';
}
let loginBusy = false;
function setLoginBusy(busy) {
  loginBusy = !!busy;
  const btn = $('#loginSubmit');
  const form = $('#loginForm');
  if (btn) { btn.disabled = loginBusy; btn.classList.toggle('loading', loginBusy); btn.setAttribute('aria-busy', loginBusy ? 'true' : 'false'); }
  if (form) form.classList.toggle('busy', loginBusy);
}
function showLogin() {
  timers.forEach(clearInterval); timers = [];
  try { if (sseConn) sseConn.close(); } catch {}
  sseConn = null;
  if (sseRetryTimer) { clearTimeout(sseRetryTimer); sseRetryTimer = null; }
  sseRetry = 0;
  // 会话失效/退出登录：清掉内存与本地会话缓存和联系人缓存，避免换账号登录后看到上一个账号的对话内容
  try { closeChat(); state.threadCache.clear(); clearThreadPersistCache(); localStorage.removeItem(CACHE_KEY); } catch {}
  resetUiSigs();
  setLoginBusy(false);
  const errEl = $('#loginErr'); if (errEl) errEl.textContent = '';
  const pass = $('#loginPassword'); if (pass) pass.type = 'password';
  $('#loginTogglePass')?.classList.remove('showing');
  $('#bootView')?.classList.add('hidden');
  $('#appView').classList.add('hidden');
  $('#loginView').classList.remove('hidden');
  setTimeout(() => { try { $('#loginPassword')?.focus(); } catch {} }, 30);
}
function showBoot() {
  $('#loginView').classList.add('hidden');
  $('#appView').classList.add('hidden');
  $('#bootView')?.classList.remove('hidden');
  $('#bootRetry')?.classList.add('hidden');
}
function showApp() {
  $('#bootView')?.classList.add('hidden');
  $('#loginView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
}

$('#loginTogglePass')?.addEventListener('click', () => {
  const inp = $('#loginPassword'); if (!inp) return;
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  const btn = $('#loginTogglePass');
  if (btn) {
    btn.classList.toggle('showing', show);
    const label = show ? '隐藏密码' : '显示密码';
    btn.setAttribute('aria-label', label); btn.title = label;
  }
  try { inp.focus({ preventScroll: true }); } catch {}
});

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (loginBusy) return;
  const errEl = $('#loginErr'); if (errEl) errEl.textContent = '';
  setLoginBusy(true);
  try {
    await api('/api/login', { method: 'POST', body: { username: ($('#loginUsername')?.value || 'admin').trim() || 'admin', password: $('#loginPassword').value } });
    $('#loginPassword').value = '';
    await boot();
  } catch (err) {
    if (errEl) errEl.textContent = err.message || '登录失败';
  } finally {
    setLoginBusy(false);
  }
});

// ---------- 启动 ----------
const CACHE_KEY = 'wsai_cache_v1';
let saveCacheTimer = null;
function saveContactsCache() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      contacts: state.contacts, stats: state.stats, settings: state.settings, wa: state.wa, ts: Date.now(),
    }));
  } catch {}
}
// 高频 SSE 场景下合并写缓存，避免每条消息都同步序列化全部联系人阻塞主线程
function scheduleSaveContactsCache() {
  if (saveCacheTimer) return;
  saveCacheTimer = setTimeout(() => { saveCacheTimer = null; try { saveContactsCache(); } catch {} }, 800);
}
function readContactsCache() {
  try { const o = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); return o && Array.isArray(o.contacts) ? o : null; } catch { return null; }
}
// 建议缓存持久化到 sessionStorage（最多 20 条，切客户/刷新后秒开，不重复调模型）
const SUGGEST_CACHE_KEY = 'wsai_suggest_v2';
function loadSuggestCache() {
  try {
    const arr = JSON.parse(sessionStorage.getItem(SUGGEST_CACHE_KEY) || '[]');
    if (!Array.isArray(arr)) return;
    for (const [k, v] of arr.slice(-20)) {
      if (!k || !Array.isArray(v)) continue;
      // 旧缓存里可能有缺译文/中文译文条目：直接丢弃，避免点击建议把中文填进输入框
      const clean = v.filter((s) => s && String(s.zh || '').trim() && String(s.target || '').trim() && !/[\u3400-\u9fff]/.test(String(s.target)));
      if (clean.length) state.suggestCache.set(k, clean);
    }
  } catch {}
}
function saveSuggestCache() {
  try {
    const entries = [...state.suggestCache.entries()].slice(-20);
    sessionStorage.setItem(SUGGEST_CACHE_KEY, JSON.stringify(entries));
  } catch {}
}
async function boot() {
  loadSuggestCache();
  // 注意：先验证登录态，再显示主界面。旧版先读本地缓存 showApp()，刷新时未登录会闪一下对话页，这里彻底杜绝。
  showBoot();
  // 缓存只用于后台预填数据（不渲染），登录验证通过后首屏直接出内容，仍然秒开
  const cached = readContactsCache();
  if (cached) {
    state.contacts = cached.contacts || [];
    state.stats = cached.stats || {};
    state.settings = cached.settings || state.settings;
    state.wa = cached.wa || state.wa;
  }
  try {
    const data = await api('/api/bootstrap');
    state.contacts = data.contacts || [];
    state.stats = data.stats || {};
    state.settings = data.settings || {};
    state.wa = data.wa || {};
    state.user = data.user || null;
    state.perms = data.perms || [];
    state.waAccounts = data.waAccounts || [];
    state.workspaces = data.workspaces || [];
    state.teamUsers = data.users || [];
    state.outToday = data.outToday || 0;
    state.maxOut = data.maxOutPerDay || 300;
    state.contactsEtag = '';
    resetUiSigs();
    showApp();
    applyRoleUi();
    setupSideCtx();
    applySettings();
    renderWaPill();
    renderContacts();
    saveContactsCache();
    startTimers();
    renderBell();
    pollNotify();
    connectEvents();
    // 空闲预热知识库：首次点“知识库”不再等接口/渲染，切换毫秒级
    setTimeout(() => { if (can('kb.read') && !state.kb.data) loadKbManage(); }, 900);
  } catch (e) {
    if (e.message !== '未登录') {
      console.warn(e);
      // 网络/服务器异常：停在启动页并给重试按钮，不显示主界面也不误跳登录页
      $('#bootRetry')?.classList.remove('hidden');
      const p = $('#bootView p'); if (p) p.textContent = '连接服务器失败，请检查网络后重试';
    }
  }
}
$('#bootRetry')?.addEventListener('click', () => { boot(); });

let timers = [];
let visibilityBound = false;
function startTimers() {
  timers.forEach(clearInterval);
  // 降低请求频率 + 页面隐藏时暂停 + 各自的 in-flight 防重入：省接口、省服务器、不卡顿
  // 主链路：SSE 毫秒级推送；以下轮询只做兜底校准 + 降低频率，省服务器 CPU/带宽
  timers = [
    setInterval(() => { if (!document.hidden) loadContacts(); }, 30000),
    setInterval(() => { if (!document.hidden && state.currentJid && state.view === 'chats' && $('#chatView') && !$('#chatView').classList.contains('hidden')) loadThread(false); }, 15000),
    setInterval(() => { if (!document.hidden) loadWa(); }, 20000),
    setInterval(() => { if (!document.hidden) pollNotify(); }, 5000),
  ];
  if (!visibilityBound) {
    visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (!sseConn) connectEvents();
      loadContacts();
      if (state.currentJid) loadThread(false);
      pollNotify();
    });
    window.addEventListener('pagehide', () => { try { if (sseConn) sseConn.close(); } catch {} sseConn = null; });
  }
}

async function loadContacts(force = false) {
  if (state.contactsBusy) { state.contactsPending = true; return; }
  state.contactsBusy = true;
  try {
    const scopeQ = `&workspace=${encodeURIComponent(state.wsScope || '')}&account=${encodeURIComponent(state.accFilter || '')}`;
    const data = await api(`/api/contacts?limit=2000&filter=${encodeURIComponent(state.filter)}&q=${encodeURIComponent(state.q)}${scopeQ}`, { etag: force ? '' : state.contactsEtag });
    if (data.__notModified) return;
    // 服务端未返回新 ETag 时保持兼容；正常会带新 ETag
    state.contactsEtag = data.etag || '';
    state.contacts = data.contacts || [];
    state.stats = data.stats || {};
    // 联系人列表刷新后同步当前打开的会话（总开关重置/状态变更后，header 与侧栏必须立即一致）
    if (state.currentJid) {
      const cur = state.contacts.find((x) => x.jid === state.currentJid);
      if (cur) applyCurrentContactSnapshot(cur);
      else if (force) api(`/api/contacts/${encodeURIComponent(state.currentJid)}`).then((r) => {
        if (r?.contact && state.currentJid === r.contact.jid) applyCurrentContactSnapshot(r.contact);
      }).catch(() => {});
    }
    renderContacts();
    saveContactsCache();
    if (state.view === 'customers') loadCustomers();
  } catch {} finally {
    state.contactsBusy = false;
    if (state.contactsPending) {
      state.contactsPending = false;
      setTimeout(() => { if (!state.contactsBusy) loadContacts(); }, 0);
    }
  }
}

// ---------- 客户管理视图 ----------
async function loadCustomers() {
  if (state.customersBusy) { state.customersPending = true; return; }
  state.customersBusy = true;
  try {
    const data = await api(`/api/contacts?filter=all&limit=2000&workspace=${encodeURIComponent(state.wsScope || '')}&account=${encodeURIComponent(state.accFilter || '')}`, { etag: state.customersEtag || '' });
    if (data.__notModified) return;
    if (data.etag) state.customersEtag = data.etag;
    state.customers = data.contacts || [];
    state.stats = data.stats || {};
    renderCustomers();
  } catch {} finally {
    state.customersBusy = false;
    if (state.customersPending) {
      state.customersPending = false;
      setTimeout(() => { if (!state.customersBusy) loadCustomers(); }, 0);
    }
  }
}

function setView(v, fromPop = false) {
  if ((v === 'kb' || v === 'products') && !can('kb.read')) v = 'chats';
  state.view = v;
  $('#tabChats').classList.toggle('active', v === 'chats');
  $('#tabCustomers').classList.toggle('active', v === 'customers');
  $('#tabDocs').classList.toggle('active', v === 'docs');
  $('#tabKb').classList.toggle('active', v === 'kb');
  $('#tabProducts')?.classList.toggle('active', v === 'products');
  $('#tabReplyLib')?.classList.toggle('active', v === 'replylib');
  $('#customersView').classList.toggle('hidden', v !== 'customers');
  $('#docsView').classList.toggle('hidden', v !== 'docs');
  $('#kbView').classList.toggle('hidden', v !== 'kb');
  $('#productsView')?.classList.toggle('hidden', v !== 'products');
  $('#replyLibView')?.classList.toggle('hidden', v !== 'replylib');
  $('#chatPane').classList.toggle('hidden', v === 'customers' || v === 'docs' || v === 'kb' || v === 'products' || v === 'replylib');
  document.body.classList.toggle('view-customers', v === 'customers');
  document.body.classList.toggle('view-docs', v === 'docs');
  document.body.classList.toggle('view-kb', v === 'kb');
  document.body.classList.toggle('view-products', v === 'products');
  document.body.classList.toggle('view-replylib', v === 'replylib');
  if (v !== 'chats' && !fromPop && window.matchMedia('(max-width: 900px)').matches) pushUi();
  if (v === 'customers') {
    // 先用本地缓存秒开表格，再后台校验最新数据，切换视图不再白屏等待网络
    if (state.customers && state.customers.length) renderCustomers();
    loadCustomers();
  }
  if (v === 'docs') {
    renderDocs();
    if(['trade','board','funnel'].includes(state.docsTab))return;
    if (state.docsTab === 'fx') {
      if (!state.fx) loadFx().catch(() => {}); else renderFx();
    } else {
      loadDocs();
      if (!state.fx) loadFx().catch(() => {});
    }
  }
  if (v === 'kb') openKbView();
  if (v === 'products') openProductsView();
  if (v === 'replylib') window.WSAIReplyLib?.openView?.();
  if (v === 'chats') requestAnimationFrame(updateContactScrollTopBtn);
}
$('#tabChats').addEventListener('click', () => setView('chats'));
$('#tabCustomers').addEventListener('click', () => setView('customers'));
$('#tabDocs').addEventListener('click', () => setView('docs'));
$('#tabKb').addEventListener('click', () => setView('kb'));
$('#tabProducts')?.addEventListener('click', () => setView('products'));
$('#tabReplyLib')?.addEventListener('click', () => setView('replylib'));
$('#btnReplyLibBack')?.addEventListener('click', () => setView('chats'));
$('#btnKbBack').addEventListener('click', () => setView('chats'));
$('#btnProductsBack')?.addEventListener('click', () => setView('chats'));

// ---------- 知识库管理选项卡（分类展示 + 增删改 + 补充资料与提示词） ----------
function loadReceptionKnowledge(force = false){return window.ReceptionKnowledge.show(force)}
window.ReceptionKnowledge.init({api,toast});
function kbUnified() {
  return state.kb.data?.unified || null;
}
function kbCurrentLib() {
  const u = kbUnified();
  if (!u) return null;
  const f = state.kb.lib || 'all';
  const sections = (u.sections || []).filter((s) => f === 'all' || s.source === f);
  return { name: u.name || '融合知识库', sections, total: u.count || 0, allCount: (u.sections || []).length };
}
function kbCurrentSection() {
  const u = kbUnified();
  if (!u) return null;
  return (u.sections || []).find((s) => s.id === state.kb.sectionId) || null;
}
function kbLibButtons() {
  document.querySelectorAll('#kbLibTabs [data-kblib]').forEach((b) => b.classList.toggle('active', b.dataset.kblib === state.kb.lib));
}
function renderKbCats() {
  const lib = kbCurrentLib();
  const listBox = $('#kbCatsList');
  const sel = $('#kbCatSelect');
  if (!lib) { if (listBox) listBox.innerHTML = ''; if (sel) sel.innerHTML = ''; return; }
  const sections = lib.sections || [];
  if (!sections.some((s) => s.id === state.kb.sectionId)) state.kb.sectionId = sections[0]?.id || '';
  if (sel) {
    sel.innerHTML = sections.map((s) => `<option value="${esc(s.id)}"${s.id === state.kb.sectionId ? ' selected' : ''}>【${esc(s.sourceLabel || '知识')}】${esc(s.label)}（${s.count}）</option>`).join('');
    sel.value = state.kb.sectionId;
  }
  if (!listBox) return;
  const q = String(state.kb.catQ || '').trim().toLowerCase();
  const filtered = sections.filter((s) => !q || `${s.label} ${s.id} ${s.sourceLabel || ''}`.toLowerCase().includes(q));
  const groups = new Map();
  for (const s of filtered) {
    const k = s.sourceLabel || '知识库';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  const srcClass = (s) => (s.source === 'notes' ? 'notes' : s.readonly ? 'policy' : (s.library === 'industry' ? 'industry' : (s.library === 'method' ? 'method' : 'general')));
  const head = `<div class="kb-cats-head"><span>${esc(lib.name)}</span><i>${filtered.length} / ${lib.allCount} 个分类 · ${lib.total} 条</i></div>`;
  listBox.innerHTML = head + (filtered.length
    ? [...groups].map(([label, rows]) => `<div class="kb-cat-group"><div class="kb-cat-group-title"><span>${esc(label)}</span><i>${rows.length}</i></div>` + rows.map((s) => (
      `<button class="kb-cat${s.id === state.kb.sectionId ? ' active' : ''}" data-kbsec="${esc(s.id)}" title="${esc(s.label)}"><span class="kb-cat-name">${esc(s.label)}</span><span class="kb-cat-right"><em class="kb-source-badge src-${srcClass(s)}">${s.readonly ? '只读' : (s.library === 'method' ? '启用' : s.source === 'notes' ? '补充' : '知识')}</em><i>${s.count}</i></span></button>`
    )).join('') + '</div>').join('')
    : '<div class="kb-cats-empty">没有匹配的分类</div>');
}
function renderKbItems() {
  const sec = kbCurrentSection();
  const wrap = $('#kbItems');
  const addBtn = $('#btnKbAdd');
  const dlBtn = $('#btnKbDownload');
  const dlLibBtn = $('#btnKbDownloadLib');
  if (!sec) {
    $('#kbCatTitle').textContent = '未选择分类';
    $('#kbCatCount').textContent = '';
    if (addBtn) addBtn.disabled = true;
    if (dlBtn) dlBtn.disabled = true;
    if (dlLibBtn) dlLibBtn.disabled = false;
    wrap.innerHTML = '<div class="kb-empty">暂无分类，请点击刷新重新读取知识库。</div>';
    return;
  }
  const readonly = !!sec.readonly;
  const isMethod = sec.library === 'method';
  const writable = (sec.library === 'general' || sec.library === 'industry');
  if (dlBtn) dlBtn.disabled = sec.special === 'notes';
  if (dlLibBtn) dlLibBtn.disabled = false;
  const q = String(state.kb.search || '').trim().toLowerCase();
  const list = (sec.items || []).filter((it) => !q || `${it.text || ''} ${it.meta || ''}`.toLowerCase().includes(q));
  $('#kbCatTitle').textContent = sec.label;
  $('#kbCatCount').textContent = `${list.length} / ${sec.count} 条 · ${sec.sourceLabel || ''}`;
  if (addBtn) {
    addBtn.disabled = !writable;
    addBtn.textContent = !writable ? (isMethod ? '方法卡仅可编辑' : (readonly ? '核准政策只读' : '+ 新增条目')) : (sec.section === 'negotiation_dialogues_v8' ? '+ 新增（JSON 对象）' : (sec.section === 'review_rules' ? '+ 新增（规则正文）' : '+ 新增条目'));
  }
  if (!list.length) {
    wrap.innerHTML = `<div class="kb-empty">${q ? '当前分类没有匹配的条目' : '当前分类还没有条目，点右上角新增'}</div>`;
    return;
  }
  wrap.innerHTML = list.map((it) => {
    const fmt = it.format || 'text';
    const tag = fmt === 'json' ? '<span class="mini-tag">JSON</span>'
      : (fmt === 'rule' ? '<span class="mini-tag kb-tag-rule">复盘规则</span>'
        : (fmt === 'method' ? `<span class="mini-tag kb-tag-method${it.method?.status === 'approved' ? ' on' : ''}">${it.method?.status === 'approved' ? '已启用' : (it.method?.status === 'draft' ? '草稿' : '基础方法')}</span>`
          : (fmt === 'policy' ? '<span class="mini-tag kb-tag-policy">核准政策</span>' : '')));
    const ops = fmt === 'policy' ? '<span class="kb-readonly-tag">只读</span>'
      : (fmt === 'method' ? `<div class="kb-item-ops"><button class="btn sm" data-kbedit="${it.i}">编辑 / 调整</button></div>`
        : `<div class="kb-item-ops"><button class="btn sm" data-kbedit="${it.i}">编辑</button><button class="btn sm kb-del" data-kbdel="${it.i}">删除</button></div>`);
    return `<div class="kb-item${fmt === 'method' ? ' kb-item-method' : ''}" data-kbi="${it.i}">
      <div class="kb-item-head">
        <span class="kb-num">#${it.i + 1}</span>${tag}${it.meta ? `<span class="kb-meta">${esc(it.meta)}</span>` : ''}
        ${ops}
      </div>
      <div class="kb-item-text">${esc(it.text || '')}</div>
    </div>`;
  }).join('');
}
function renderKbView() {
  const lib = state.kb.lib || 'all';
  kbLibButtons();
  const u = kbUnified();
  $('#kbReceptionPane').classList.add('hidden');
  if (!u) { $('#kbMain').classList.remove('hidden'); return; }
  const sections = kbCurrentLib()?.sections || [];
  if (!sections.some((s) => s.id === state.kb.sectionId)) state.kb.sectionId = sections[0]?.id || '';
  const sec = kbCurrentSection();
  const notesMode = !!sec && sec.special === 'notes';
  $('#kbMain').classList.remove('hidden');
  $('#kbCats').classList.remove('hidden');
  $('#kbContentPane').classList.toggle('hidden', notesMode);
  $('#kbNotesPane').classList.toggle('hidden', !notesMode);
  if (notesMode) { loadKbNotes(); renderKbCats(); return; }
  renderKbCats();
  renderKbItems();
}
async function loadKbManage(showToast = false) {
  const seq = ++state.kb.loadSeq;
  const wrap = $('#kbItems');
  if (!state.kb.data && wrap) wrap.innerHTML = '<div class="kb-empty">加载知识库…</div>';
  try {
    const d = await api('/api/kb/manage');
    if (seq !== state.kb.loadSeq) return;
    if (!d || !d.general || !d.industry || !d.unified) throw new Error('知识库数据格式异常');
    state.kb.data = d;
    state.kb.lastManageAt = Date.now();
    renderKbView();
    refreshKbStats();
    if (showToast) toast('知识库已刷新');
  } catch (e) {
    if (seq !== state.kb.loadSeq) return;
    if (wrap) wrap.innerHTML = `<div class="kb-empty">知识库加载失败：${esc(e.message)}</div>`;
    toast('知识库加载失败：' + e.message);
  }
}
let kbBackupPollTimers = [];
// 知识库保存接口立即返回时异步 git 备份可能还没完成：稍后静默刷新备份状态（不改动正在编辑/搜索的列表）
function refreshKbBackupStatusSoon() {
  for (const t of kbBackupPollTimers) clearTimeout(t);
  kbBackupPollTimers = [1100, 3200].map((ms) => setTimeout(async () => {
    try {
      const d = await api('/api/kb/manage');
      if (d && d.general && d.industry && d.unified) {
        state.kb.data = d;
        refreshKbStats();
      }
    } catch {}
  }, ms));
}
async function loadKbNotes(force = false) {
  if (state.kb.notesLoaded && !force) return;
  const msg = $('#kbNotesMsg');
  try {
    const r = await api('/api/settings');
    state.settings = r.settings || state.settings;
    const s = r.settings || {};
    $('#setKbNotes').value = s.kb_notes || '';
    $('#setExtra').value = s.extra_prompt || '';
    state.kb.notesLoaded = true;
    if (msg) msg.textContent = '已加载最新内容';
  } catch (e) {
    if (msg) msg.textContent = '读取失败：' + e.message;
  }
}
function openKbView() {
  renderKbView();
  // 秒开：缓存仍新鲜时不重复拉取整库，手动“刷新”或保存后再强制更新
  if (!state.kb.data || Date.now() - (state.kb.lastManageAt || 0) > 20000) loadKbManage();
  if (!state.kb.notesLoaded) loadKbNotes();
}
function setKbModalMode(mode) {
  const isMethod = mode === 'method';
  const fields = $('#kbMethodFields'), draft = $('#kbMethodDraft'), base = $('#kbMethodBase'), save = $('#kbEditSave');
  if (fields) fields.classList.toggle('hidden', !isMethod);
  if (draft) draft.classList.toggle('hidden', !isMethod);
  if (base) base.classList.toggle('hidden', !isMethod);
  if (save) save.textContent = isMethod ? '核准并启用' : (mode === 'add' ? '新增条目' : '保存修改');
}
function openKbEditor(action, index) {
  const sec = kbCurrentSection();
  if (!sec) { toast('请先选择分类'); return; }
  if (sec.readonly || sec.special === 'notes') { toast('该分类为只读展示，不能编辑'); return; }
  const isMethod = sec.library === 'method';
  if (isMethod && action === 'add') { toast('方法卡仅可编辑或恢复基础方法，不能新增'); return; }
  if (!isMethod && sec.library !== 'general' && sec.library !== 'industry') { toast('该分类不支持编辑'); return; }
  let item = null;
  if (action === 'update') {
    item = (sec.items || []).find((x) => x.i === Number(index));
    if (!item) { toast('条目不存在，请刷新后重试'); return; }
  }
  state.kb.editing = {
    kind: isMethod ? 'method' : 'item', library: sec.library, section: sec.section, sectionKey: sec.id,
    action, index: action === 'update' ? Number(index) : undefined,
    expectHash: action === 'update' ? (item?.hash || '') : '',
    method: isMethod ? item?.method || null : null,
  };
  $('#kbEditTitle').textContent = action === 'add' ? `新增 · ${sec.label}` : `${isMethod ? '编辑 / 调整' : '编辑'} · ${isMethod ? (item?.method?.label || sec.label) : sec.label}`;
  $('#kbEditMeta').textContent = action === 'update' && item && item.meta ? `来源信息：${item.meta}` : (isMethod ? `所属：${sec.sourceLabel || ''} · ${sec.label}` : '');
  $('#kbEditMsg').textContent = '';
  const ta = $('#kbEditText');
  if (isMethod) {
    const m = item?.method || {};
    setKbModalMode('method');
    $('#kbEditLabel').textContent = '方法正文（草稿或启用内容）';
    $('#kbEditHint').textContent = '保存草稿时原启用方法继续生效；核准并启用后下一条回复立即按新方法执行。';
    $('#kbMethodSource').value = m.source || '';
    $('#kbMethodReviewer').value = m.reviewer || '';
    ta.value = m.text || m.currentText || m.base || '';
    ta.rows = 7;
  } else {
    setKbModalMode(action === 'add' ? 'add' : 'edit');
    const fmt = action === 'update' ? (item?.format || 'text') : (sec.section === 'negotiation_dialogues_v8' ? 'json' : (sec.section === 'review_rules' ? 'rule' : 'text'));
    if (fmt === 'json') {
      $('#kbEditLabel').textContent = 'JSON 对象内容';
      $('#kbEditHint').textContent = '此分类每条是一个 JSON 对象，请保持合法 JSON（例如 scene / customer / reply 三个字段）。';
      ta.value = action === 'add' ? JSON.stringify({ scene: '', customer: '', reply: '' }, null, 2) : (item?.text || '');
      ta.rows = 12;
    } else if (fmt === 'rule') {
      $('#kbEditLabel').textContent = '复盘规则正文';
      $('#kbEditHint').textContent = '只修改规则正文；原有来源、时间、复盘人等信息会自动保留。修改立即生效，下一条回复按新规则执行。';
      ta.value = action === 'add' ? '' : (item?.text || '');
      ta.rows = 8;
    } else {
      $('#kbEditLabel').textContent = '条目内容';
      $('#kbEditHint').textContent = '修改保存后立即生效，下一条 AI 回复/建议即按新内容执行。';
      ta.value = action === 'add' ? '' : (item?.text || '');
      ta.rows = 8;
    }
  }
  showModal('kbEditModal');
  setTimeout(() => { try { ta.focus(); } catch {} }, 30);
}
async function saveMethodEditor(status) {
  const ed = state.kb.editing;
  if (!ed || ed.kind !== 'method' || state.kb.busy) return;
  const ta = $('#kbEditText');
  const text = String(ta.value || '').trim();
  const source = String($('#kbMethodSource')?.value || '').trim();
  const reviewer = String($('#kbMethodReviewer')?.value || '').trim();
  const msg = $('#kbEditMsg');
  if (status === 'base' && !window.confirm('恢复为基础方法？当前自定义方法内容会被移除。')) return;
  if (status !== 'base') {
    if (!text) { msg.textContent = '方法正文不能为空'; ta.focus(); return; }
    if (text.length > 1200) { msg.textContent = '方法正文最多 1200 字'; return; }
    if (!source) { msg.textContent = '请填写依据与来源'; $('#kbMethodSource')?.focus(); return; }
    if (status === 'approved' && !reviewer) { msg.textContent = '启用前请填写核准人'; $('#kbMethodReviewer')?.focus(); return; }
  }
  state.kb.busy = true;
  const btns = [$('#kbEditSave'), $('#kbMethodDraft'), $('#kbMethodBase')].filter(Boolean);
  const oldTxts = btns.map((b) => b.textContent);
  btns.forEach((b) => { b.disabled = true; });
  const mainBtn = $('#kbEditSave');
  if (mainBtn) mainBtn.textContent = '保存中…';
  try {
    await api('/api/kb/reception', { method: 'POST', body: { id: ed.method.id, status, text, source, reviewer, expectHash: ed.expectHash || '' } });
    state.kb.editing = null;
    $('#kbEditModal').classList.add('hidden');
    state.kb.sectionId = ed.sectionKey;
    await loadKbManage();
    toast(status === 'approved' ? '已核准并启用，下一条回复生效' : (status === 'draft' ? '草稿已保存，原启用方法继续生效' : '已恢复基础方法'));
    refreshKbBackupStatusSoon();
  } catch (e) {
    if (msg) msg.textContent = e.message || '保存失败';
  } finally {
    state.kb.busy = false;
    btns.forEach((b, i) => { b.disabled = false; b.textContent = oldTxts[i]; });
    const m = state.kb.editing?.method;
    if (m) { const sv = $('#kbEditSave'); if (sv) sv.textContent = '核准并启用'; }
  }
}
async function saveKbEditor() {
  const ed = state.kb.editing;
  if (!ed || state.kb.busy) return;
  if (ed.kind === 'method') { saveMethodEditor('approved'); return; }
  const ta = $('#kbEditText');
  const text = String(ta.value || '').trim();
  const msg = $('#kbEditMsg');
  if (!text) { msg.textContent = '内容不能为空'; ta.focus(); return; }
  if (text.length > 4000) { msg.textContent = `内容过长（最多 4000 字，当前 ${text.length} 字）`; return; }
  if (ed.section === 'negotiation_dialogues_v8') {
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('必须是 JSON 对象');
    } catch (e) { msg.textContent = `JSON 格式不正确：${e.message}`; return; }
  }
  const btn = $('#kbEditSave');
  state.kb.busy = true; btn.disabled = true;
  const oldTxt = btn.textContent; btn.textContent = '保存中…';
  try {
    const payload = { library: ed.library, section: ed.section, action: ed.action, text };
    if (ed.action === 'update') { payload.index = ed.index; if (ed.expectHash) payload.expectHash = ed.expectHash; }
    const r = await api('/api/kb/manage', { method: 'POST', body: payload });
    state.kb.editing = null;
    $('#kbEditModal').classList.add('hidden');
    state.kb.sectionId = ed.sectionKey || state.kb.sectionId;
    await loadKbManage();
    toast(`${ed.action === 'add' ? '已新增条目' : '已保存修改'}，知识库更新于 ${r?.updatedAt || ''}，下一条回复生效${r?.kbBackupQueued ? '，已开始备份（自动推送 GitHub）' : ''}`);
    refreshKbBackupStatusSoon();
  } catch (e) {
    msg.textContent = e.message || '保存失败';
  } finally {
    state.kb.busy = false; btn.disabled = false; btn.textContent = oldTxt;
  }
}
async function deleteKbItem(index) {
  if (state.kb.busy) return;
  const sec = kbCurrentSection();
  if (!sec) return;
  if (sec.library !== 'general' && sec.library !== 'industry') { toast('该分类不支持删除'); return; }
  const item = (sec.items || []).find((x) => x.i === Number(index));
  if (!item) { toast('条目不存在，请刷新后重试'); return; }
  const preview = String(item.text || '').replace(/\s+/g, ' ').slice(0, 80);
  if (!window.confirm(`确定删除这条知识吗？\n\n${preview}${(item.text || '').length > 80 ? '…' : ''}`)) return;
  state.kb.busy = true;
  try {
    const r = await api('/api/kb/manage', { method: 'POST', body: { library: sec.library, section: sec.section, action: 'delete', index: Number(index), expectHash: item.hash || '' } });
    await loadKbManage();
    toast(`已删除，知识库更新于 ${r?.updatedAt || ''}${r?.kbBackupQueued ? '，已开始备份（自动推送 GitHub）' : ''}`);
    refreshKbBackupStatusSoon();
  } catch (e) { toast('删除失败：' + e.message); }
  finally { state.kb.busy = false; }
}
$('#kbLibTabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-kblib]');
  if (!b) return;
  const lib = b.dataset.kblib;
  if (lib === state.kb.lib) return;
  state.kb.lib = lib;
  state.kb.sectionId = '';
  state.kb.search = '';
  state.kb.catQ = '';
  clearTimeout(kbSearchTimer);
  const inp = $('#kbSearch'); if (inp) inp.value = '';
  const catInp = $('#kbCatSearch'); if (catInp) catInp.value = '';
  renderKbView();
});
$('#kbCats').addEventListener('click', (e) => {
  const b = e.target.closest('[data-kbsec]');
  if (!b) return;
  state.kb.sectionId = b.dataset.kbsec;
  state.kb.search = '';
  clearTimeout(kbSearchTimer);
  const inp = $('#kbSearch'); if (inp) inp.value = '';
  renderKbView();
});
$('#kbCatSearch').addEventListener('input', (e) => {
  state.kb.catQ = e.target.value || '';
  renderKbCats();
});
$('#kbCatSelect').addEventListener('change', (e) => {
  const id = e.target.value;
  if (!id) return;
  state.kb.sectionId = id;
  state.kb.search = '';
  clearTimeout(kbSearchTimer);
  const inp = $('#kbSearch'); if (inp) inp.value = '';
  renderKbView();
});
let kbSearchTimer = null;
$('#kbSearch').addEventListener('input', (e) => {
  state.kb.search = e.target.value || '';
  clearTimeout(kbSearchTimer);
  kbSearchTimer = setTimeout(renderKbItems, 80);
});
$('#btnKbAdd').addEventListener('click', () => openKbEditor('add'));
function downloadKb(library, section = '') {
  const q = new URLSearchParams({ library });
  if (section) q.set('section', section);
  window.location.href = `/api/kb/manage/download?${q.toString()}`;
}
$('#btnKbDownload').addEventListener('click', () => {
  const sec = kbCurrentSection();
  if (!sec) return toast('请先选择分类');
  if (sec.special === 'notes') return toast('补充资料请直接在本页编辑保存');
  downloadKb(sec.library || 'general', sec.section || '');
});
$('#btnKbDownloadLib').addEventListener('click', () => downloadKb('unified'));
$('#kbItems').addEventListener('click', (e) => {
  const editBtn = e.target.closest('[data-kbedit]');
  if (editBtn) { openKbEditor('update', editBtn.dataset.kbedit); return; }
  const delBtn = e.target.closest('[data-kbdel]');
  if (delBtn) deleteKbItem(delBtn.dataset.kbdel);
});
$('#kbEditSave').addEventListener('click', saveKbEditor);
$('#kbMethodDraft')?.addEventListener('click', () => saveMethodEditor('draft'));
$('#kbMethodBase')?.addEventListener('click', () => saveMethodEditor('base'));
$('#kbEditCancel').addEventListener('click', () => { state.kb.editing = null; hideModal('kbEditModal'); });
$('#btnKbRefresh').addEventListener('click', async () => {
  state.kb.notesLoaded = false;
  await loadKbManage(true);
  const cur = kbCurrentSection();
  if (cur && cur.special === 'notes') await loadKbNotes(true);
});
$('#btnSaveKbNotes').addEventListener('click', async () => {
  const btn = $('#btnSaveKbNotes');
  if (btn.disabled) return;
  const notes = String($('#setKbNotes').value || '').trim();
  const extra = String($('#setExtra').value || '').trim();
  if (notes.length > 30000) { $('#kbNotesMsg').textContent = '补充知识库资料最多 30000 字'; return; }
  if (extra.length > 8000) { $('#kbNotesMsg').textContent = '补充提示词最多 8000 字'; return; }
  const oldTxt = btn.textContent;
  btn.disabled = true; btn.textContent = '保存中…';
  $('#kbNotesMsg').textContent = '';
  try {
    const res = await api('/api/settings', { method: 'POST', body: { kb_notes: notes, extra_prompt: extra } });
    state.settings = { ...state.settings, ...res.settings };
    state.kb.notesLoaded = true;
    const backupNote = res?.kbBackupQueued ? '，已开始备份（自动推送 GitHub）' : '';
    $('#kbNotesMsg').textContent = '已保存，下一条 AI 回复生效' + backupNote;
    toast('补充资料与提示词已保存' + (res?.kbBackupQueued ? '，已开始备份' : ''));
    refreshKbStats();
    refreshKbBackupStatusSoon();
  } catch (e) { $('#kbNotesMsg').textContent = e.message || '保存失败'; }
  finally { btn.disabled = false; btn.textContent = oldTxt; }
});
$('#kbEditModal')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) { state.kb.editing = null; hideModal('kbEditModal'); } });

// ---------- 产品库独立页面：按行业维护推荐方式 + 网页推荐资料 + 图片推荐资料 ----------
function prodData() { const d = state.products.data; return d && Array.isArray(d.industries) ? d : null; }
function prodIndustry() {
  const d = prodData();
  if (!d) return null;
  return d.industries.find((x) => x.id === state.products.industryId) || d.industries[0] || null;
}
function prodModeLabel(mode) { return mode === 'image' ? '图片推荐' : '网页推荐'; }
function prodItemById(ind, type, id) {
  const arr = type === 'image' ? (ind.images || []) : (ind.web || []);
  return arr.find((x) => x.id === id) || null;
}
function renderProductsSide() {
  const d = prodData();
  const box = $('#prodIndustries');
  if (!box) return;
  if (!d) { box.innerHTML = '<div class="prod-empty sm">加载中…</div>'; return; }
  const cur = prodIndustry();
  if (cur && state.products.industryId !== cur.id) state.products.industryId = cur.id;
  $('#prodIndCount').textContent = `${d.industries.length} 个`;
  box.innerHTML = d.industries.map((ind) => {
    const on = cur && ind.id === cur.id;
    const wc = (ind.web || []).length;
    const ic = (ind.images || []).length;
    return `<button type="button" class="prod-ind-item${on ? ' active' : ''}" data-prodind="${esc(ind.id)}">
      <span class="prod-ind-ic">${esc(String(ind.name || ind.id).trim().slice(0, 1).toUpperCase())}</span>
      <span class="prod-ind-tx"><b>${esc(ind.name || ind.id)}</b><small>${esc(ind.id)} · ${prodModeLabel(ind.mode)}</small></span>
      <span class="prod-ind-count"><i>${wc}</i><i>${ic}</i></span>
    </button>`;
  }).join('');
}
function renderProducts() {
  const d = prodData();
  const ind = prodIndustry();
  const hero = $('#prodHero');
  const webBox = $('#prodWebList');
  const imgBox = $('#prodImageList');
  if (!hero || !webBox || !imgBox) return;
  renderProductsSide();
  if (!ind) {
    hero.innerHTML = `<div class="prod-empty">${d ? '还没有行业，点击右上角“+ 新增行业”开始配置产品库。' : '加载产品库…'}</div>`;
    webBox.innerHTML = ''; imgBox.innerHTML = '';
    $('#prodStats').textContent = '';
    return;
  }
  state.products.industryId = ind.id;
  const mode = ind.mode === 'image' ? 'image' : 'web';
  document.querySelectorAll('.prod-mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.prodmode === mode));
  $('#prodWebSection')?.classList.toggle('mode-active', mode === 'web');
  $('#prodImgSection')?.classList.toggle('mode-active', mode === 'image');
  hero.innerHTML = `
    <div class="prod-hero-main">
      <span class="prod-hero-ic"><svg class="ic" aria-hidden="true"><use href="#ic-package"></use></svg></span>
      <div class="prod-hero-tx">
        <div class="prod-hero-title"><b>${esc(ind.name || ind.id)}</b><span class="prod-mode-badge ${mode}">${mode === 'image' ? '图片推荐模式' : '网页推荐模式'}</span></div>
        <p>${esc(ind.desc || '该行业暂无说明，可点击“编辑行业”补充推荐策略。')}</p>
      </div>
    </div>
    <div class="prod-hero-stats">
      <div class="prod-hstat"><small>网页资料</small><b>${(ind.web || []).length}</b></div>
      <div class="prod-hstat"><small>图片资料</small><b>${(ind.images || []).length}</b></div>
      <div class="prod-hstat"><small>当前推荐</small><b>${prodModeLabel(mode)}</b></div>
    </div>`;
  $('#prodStats').textContent = `更新于 ${d.updatedAt || d.generatedAt || '—'} · 行业 ID：${ind.id}`;
  const web = Array.isArray(ind.web) ? ind.web : [];
  const imgs = Array.isArray(ind.images) ? ind.images : [];
  webBox.innerHTML = web.length ? web.map((it) => `
    <article class="prod-web-card" data-prodid="${esc(it.id)}">
      <div class="prod-web-top">
        <span class="prod-web-ic"><svg class="ic" aria-hidden="true"><use href="#ic-globe"></use></svg></span>
        <div class="prod-web-tx">
          <b>${esc(it.title || '未命名网页')}</b>
          <a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" title="${esc(it.url)}">${esc(it.url)}</a>
        </div>
      </div>
      <p class="prod-web-desc">${esc(it.desc || '暂无说明')}</p>
      <div class="prod-card-foot">
        <span class="prod-tags">${esc(it.tags || '网页推荐')}</span>
        <div class="prod-ops">
          <button type="button" class="btn sm primary" data-prodsend="web" data-id="${esc(it.id)}">发送</button>
          <button type="button" class="btn sm" data-prodedit="web" data-id="${esc(it.id)}">编辑</button>
          <button type="button" class="btn sm kb-del" data-proddel="web" data-id="${esc(it.id)}">删除</button>
        </div>
      </div>
    </article>`).join('') : '<div class="prod-empty">还没有网页推荐资料，点击右上角“+ 新增网页资料”。</div>';
  imgBox.innerHTML = imgs.length ? imgs.map((it) => `
    <article class="prod-img-card" data-prodid="${esc(it.id)}">
      <div class="prod-thumb">
        <img src="${esc(it.url)}" alt="${esc(it.title || '产品图片')}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="if(!this.dataset.retry){this.dataset.retry='1';const u=this.src;this.src=u+(u.includes('?')?'&':'?')+'retry='+Date.now();}else{this.style.display='none';this.parentElement.classList.add('img-fail');}">
        <span class="prod-thumb-ph"><svg class="ic" aria-hidden="true"><use href="#ic-package"></use></svg>图片加载失败</span>
        <button type="button" class="prod-thumb-view" data-prodview="${esc(it.id)}" title="查看大图">预览</button>
      </div>
      <div class="prod-img-body">
        <b>${esc(it.title || '未命名图片')}</b>
        <p>${esc(it.desc || '实拍 / 款式推荐图')}</p>
        <div class="prod-card-foot">
          <span class="prod-tags">${esc(it.tags || '图片推荐')}</span>
          <div class="prod-ops">
            <button type="button" class="btn sm primary" data-prodsend="image" data-id="${esc(it.id)}">发送</button>
            <button type="button" class="btn sm" data-prodedit="image" data-id="${esc(it.id)}">编辑</button>
            <button type="button" class="btn sm kb-del" data-proddel="image" data-id="${esc(it.id)}">删除</button>
          </div>
        </div>
      </div>
    </article>`).join('') : '<div class="prod-empty">还没有图片推荐资料，点击右上角“+ 新增图片资料”。</div>';
}
function prodModalSetPreview() {
  const wrap = $('#prodPreviewWrap');
  const img = $('#prodPreviewImg');
  const empty = $('#prodPreviewEmpty');
  if (!wrap || !img) return;
  const isImg = state.products.editing?.type === 'image';
  wrap.classList.toggle('hidden', !isImg);
  if (!isImg) return;
  const url = String($('#prodUrl')?.value || '').trim();
  delete img.dataset.retry;
  img.onload = () => { img.style.display = 'block'; if (empty) empty.style.display = 'none'; img.parentElement?.classList.remove('img-fail'); };
  img.onerror = () => {
    if (!img.dataset.retry && /^https?:\/\//i.test(img.src || '')) {
      img.dataset.retry = '1';
      const u = img.src;
      img.src = u + (u.includes('?') ? '&' : '?') + 'retry=' + Date.now();
      return;
    }
    img.style.display = 'none';
    if (empty) { empty.textContent = '图片链接无法加载，请检查地址'; empty.style.display = ''; }
    img.parentElement?.classList.add('img-fail');
  };
  if (/^https?:\/\/\S+$/i.test(url)) img.src = url;
  else { img.removeAttribute('src'); img.style.display = 'none'; if (empty) { empty.textContent = '填写图片链接后显示预览'; empty.style.display = ''; } }
}
function openProductEditor(action, type, id) {
  const ind = prodIndustry();
  if (!ind) return;
  let item = null;
  if (action === 'update') {
    item = prodItemById(ind, type, id);
    if (!item) { toast('资料不存在，请刷新后重试'); return; }
  }
  state.products.editing = { action, type, id, industryId: ind.id };
  const isImg = type === 'image';
  $('#productEditTitle').textContent = `${action === 'add' ? '新增' : '编辑'}${isImg ? '图片' : '网页'}推荐资料`;
  $('#prodUrlLabelText').textContent = isImg ? '图片链接' : '网页链接';
  $('#prodUrl').placeholder = isImg ? 'https://.../photo.jpg' : 'https://orientcarry.com/...';
  $('#prodDescLabel').firstChild.textContent = isImg ? '说明 / 图片说明' : '说明';
  $('#prodTitle').value = item?.title || '';
  $('#prodUrl').value = item?.url || '';
  $('#prodDesc').value = item?.desc || '';
  $('#prodTags').value = item?.tags || '';
  $('#prodEditMsg').textContent = '';
  $('#prodEditSave').disabled = false;
  prodModalSetPreview();
  showModal('productEditModal');
  setTimeout(() => { try { $('#prodTitle').focus(); } catch {} }, 30);
}
async function saveProductItem() {
  const ed = state.products.editing;
  if (!ed || state.products.busy) return;
  const title = $('#prodTitle').value.trim();
  const url = $('#prodUrl').value.trim();
  const desc = $('#prodDesc').value.trim();
  const tags = $('#prodTags').value.trim();
  const msg = $('#prodEditMsg');
  if (!title) { msg.textContent = '标题不能为空'; $('#prodTitle').focus(); return; }
  if (!/^https?:\/\/\S+$/i.test(url)) { msg.textContent = '请输入以 http:// 或 https:// 开头的链接'; $('#prodUrl').focus(); return; }
  if (desc.length > 600) { msg.textContent = '说明最多 600 字'; return; }
  const btn = $('#prodEditSave');
  state.products.busy = true; btn.disabled = true; btn.textContent = '保存中…';
  try {
    const action = ed.action === 'add' ? 'item-add' : 'item-update';
    const payload = { action, industryId: ed.industryId, type: ed.type, title, url, desc, tags };
    if (ed.id) payload.itemId = ed.id;
    const r = await api('/api/kb/products', { method: 'POST', body: payload });
    state.products.data = r;
    state.products.industryId = ed.industryId;
    hideModal('productEditModal');
    state.products.editing = null;
    renderProducts();
    toast(`${ed.action === 'add' ? '已新增' : '已保存'}${ed.type === 'image' ? '图片' : '网页'}资料`);
  } catch (e) { msg.textContent = e.message || '保存失败'; }
  finally { state.products.busy = false; btn.disabled = false; btn.textContent = '保存资料'; }
}
async function deleteProductItem(type, id) {
  const ind = prodIndustry();
  if (!ind || state.products.busy) return;
  const item = prodItemById(ind, type, id);
  if (!item) return;
  if (!window.confirm(`确定删除这条${type === 'image' ? '图片' : '网页'}推荐资料吗？\n\n${item.title || item.url}`)) return;
  state.products.busy = true;
  try {
    const r = await api('/api/kb/products', { method: 'POST', body: { action: 'item-delete', industryId: ind.id, type, itemId: id } });
    state.products.data = r;
    renderProducts();
    toast('已删除推荐资料');
  } catch (e) { toast('删除失败：' + e.message); }
  finally { state.products.busy = false; }
}
async function setProductMode(mode) {
  const ind = prodIndustry();
  if (!ind || ind.mode === mode || state.products.busy) return;
  state.products.busy = true;
  try {
    const r = await api('/api/kb/products', { method: 'POST', body: { action: 'industry-update', id: ind.id, mode } });
    state.products.data = r;
    renderProducts();
    toast(`已切换为${prodModeLabel(mode)}`);
  } catch (e) { toast('切换失败：' + e.message); }
  finally { state.products.busy = false; }
}

// ---------- 产品库：选择 WhatsApp 账号 + 客户发送产品资料 ----------
function fillProductSendCustomers() {
  const sel = $('#prodSendCust');
  if (!sel) return;
  const q = String($('#prodSendSearch')?.value || '').trim().toLowerCase();
  const prev = sel.value || state.currentJid || '';
  const list = (state.contacts || []).filter((c) => {
    if (!q) return true;
    const hay = [displayName(c), c.phone, c.country, c.code, c.name, c.first_name, c.last_name, c.jid].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(q);
  }).sort((a, b) => Number(b.last_ts || 0) - Number(a.last_ts || 0));
  sel.innerHTML = list.length ? list.map((c) => {
    const sub = [c.code, c.country, c.phone].filter(Boolean).join(' · ');
    return `<option value="${esc(c.jid)}">${esc(displayName(c))}${sub ? ' — ' + esc(sub) : ''}</option>`;
  }).join('') : '<option value="" disabled>没有匹配的客户</option>';
  if (list.some((c) => c.jid === prev)) sel.value = prev;
  else if (state.currentJid && list.some((c) => c.jid === state.currentJid)) sel.value = state.currentJid;
  else if (list[0]) sel.value = list[0].jid;
}
function fillProductSendAccounts() {
  const sel = $('#prodSendAcc');
  const hint = $('#prodSendAccHint');
  if (!sel) return;
  const accs = Array.isArray(state.waAccounts) ? state.waAccounts : [];
  const prev = sel.value || state.accFilter || '';
  if (!accs.length) {
    sel.innerHTML = '<option value="">暂无可用 WhatsApp 账号</option>';
    if (hint) hint.textContent = '当前账号没有绑定任何 WhatsApp 账号，请先在「团队与权限」中配置';
    return;
  }
  sel.innerHTML = '<option value="">请选择发送账号…</option>' + accs.map((a) => {
    const st = a.wa?.state === 'connected' ? '已连接' : (WA_STATE_TXT[a.wa?.state]?.[0] || '未连接');
    const me = a.wa?.me ? ` · ${String(a.wa.me).split(':')[0]}` : '';
    return `<option value="${esc(a.id)}">${esc(a.name || a.id)}（${st}${me}）</option>`;
  }).join('');
  const cur = state.contacts?.find((x) => x.jid === (state.currentJid || ''));
  const wanted = [prev, cur?.source_account_id || '', accs.find((a) => a.wa?.state === 'connected')?.id || '', accs[0].id].find((id) => id && accs.some((a) => a.id === id));
  sel.value = wanted || '';
  if (hint) hint.textContent = accs.length > 1 ? '可指定任意已连接的 WhatsApp 账号发送（未连接账号无法发送）' : '当前仅配置了一个 WhatsApp 账号';
  const cust = $('#prodSendCust');
  if (cust && cust.value && !sel.value) {
    const cc = state.contacts?.find((x) => x.jid === cust.value);
    if (cc?.source_account_id && accs.some((a) => a.id === cc.source_account_id)) sel.value = cc.source_account_id;
  }
}
function openProductSendModal(type, id) {
  const ind = prodIndustry();
  const item = ind && prodItemById(ind, type, id);
  if (!ind || !item) { toast('产品资料不存在，请刷新后重试'); return; }
  state.products.sending = { industryId: ind.id, type: type === 'image' ? 'image' : 'web', itemId: item.id, item };
  const preview = $('#prodSendPreview');
  if (preview) {
    const kind = type === 'image' ? '图片资料' : '网页资料';
    preview.innerHTML = type === 'image'
      ? `<img src="${esc(item.url)}" alt="${esc(item.title || '产品图片')}" referrerpolicy="no-referrer" loading="lazy"><div><span class="prod-send-kind">${kind}</span><b>${esc(item.title || '未命名图片')}</b><p>${esc(item.desc || '实拍 / 款式推荐图')}</p><a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${esc(item.url)}</a></div>`
      : `<span class="prod-send-ic">🔗</span><div><span class="prod-send-kind">${kind}</span><b>${esc(item.title || '未命名网页')}</b><p>${esc(item.desc || '暂无说明')}</p><a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${esc(item.url)}</a></div>`;
  }
  const msg = $('#prodSendMsg'); if (msg) msg.textContent = '';
  const go = $('#prodSendGo'); if (go) { go.disabled = false; go.textContent = '发送'; }
  const search = $('#prodSendSearch'); if (search) search.value = '';
  const accSel = $('#prodSendAcc'); if (accSel) accSel.value = '';
  const custSel = $('#prodSendCust'); if (custSel) custSel.value = state.currentJid || '';
  fillProductSendAccounts();
  fillProductSendCustomers();
  if (state.currentJid) {
    const cc = state.contacts?.find((x) => x.jid === state.currentJid);
    if (cc?.source_account_id && accSel && state.waAccounts?.some((a) => a.id === cc.source_account_id)) accSel.value = cc.source_account_id;
  }
  showModal('productSendModal');
  setTimeout(() => { try { $('#prodSendSearch')?.focus(); } catch {} }, 30);
}
async function submitProductSend() {
  const snd = state.products.sending;
  if (!snd || state.products.busy) return;
  const jid = String($('#prodSendCust')?.value || '');
  const accountId = String($('#prodSendAcc')?.value || '');
  const msg = $('#prodSendMsg');
  if (!accountId) { if (msg) msg.textContent = '请选择要发送的 WhatsApp 账号'; return; }
  if (!jid) { if (msg) msg.textContent = '请选择要发送的客户'; return; }
  const btn = $('#prodSendGo');
  state.products.busy = true; if (btn) { btn.disabled = true; btn.textContent = '发送中…'; }
  try {
    await api('/api/products/send', { method: 'POST', body: { industryId: snd.industryId, type: snd.type, itemId: snd.itemId, jid, accountId } });
    const cust = state.contacts?.find((x) => x.jid === jid);
    const acc = state.waAccounts?.find((a) => a.id === accountId);
    hideModal('productSendModal');
    state.products.sending = null;
    toast(`已通过「${acc?.name || accountId}」发送给 ${cust ? displayName(cust) : '客户'}`, 4200);
    if (state.currentJid === jid) {
      state.threadSig = '';
      fastPollThread(30000);
      loadThread(true);
    }
    loadContacts(true);
  } catch (e) {
    if (msg) msg.textContent = e.message || '发送失败';
    toast(e.message || '发送失败', 4600);
    if (btn) { btn.disabled = false; btn.textContent = '发送'; }
  } finally { state.products.busy = false; }
}
function openIndustryEditor(action) {
  const ind = prodIndustry();
  if (action === 'update' && !ind) return;
  state.products.industryEditing = { action };
  $('#productIndustryTitle').textContent = action === 'add' ? '新增行业' : '编辑行业';
  $('#prodIndIdWrap').classList.toggle('hidden', action === 'update');
  $('#prodIndName').value = action === 'update' ? (ind.name || '') : '';
  $('#prodIndId').value = '';
  $('#prodIndMode').value = action === 'update' ? (ind.mode || 'web') : 'web';
  $('#prodIndDesc').value = action === 'update' ? (ind.desc || '') : '';
  $('#prodIndMsg').textContent = '';
  $('#prodIndSave').disabled = false;
  showModal('productIndustryModal');
  setTimeout(() => { try { $('#prodIndName').focus(); } catch {} }, 30);
}
async function saveProductIndustry() {
  const ed = state.products.industryEditing;
  if (!ed || state.products.busy) return;
  const name = $('#prodIndName').value.trim();
  const mode = $('#prodIndMode').value === 'image' ? 'image' : 'web';
  const desc = $('#prodIndDesc').value.trim();
  const msg = $('#prodIndMsg');
  if (!name) { msg.textContent = '行业名称不能为空'; $('#prodIndName').focus(); return; }
  const payload = ed.action === 'add'
    ? { action: 'industry-add', name, mode, desc, id: $('#prodIndId').value.trim() }
    : { action: 'industry-update', id: prodIndustry()?.id, name, mode, desc };
  const btn = $('#prodIndSave');
  state.products.busy = true; btn.disabled = true; btn.textContent = '保存中…';
  try {
    const r = await api('/api/kb/products', { method: 'POST', body: payload });
    state.products.data = r;
    if (r.activeIndustry) state.products.industryId = r.activeIndustry;
    hideModal('productIndustryModal');
    state.products.industryEditing = null;
    renderProducts();
    toast(ed.action === 'add' ? '已新增行业' : '已保存行业设置');
  } catch (e) { msg.textContent = e.message || '保存失败'; }
  finally { state.products.busy = false; btn.disabled = false; btn.textContent = '保存行业'; }
}
async function deleteProductIndustry() {
  const ind = prodIndustry();
  const d = prodData();
  if (!ind || !d || state.products.busy) return;
  if (d.industries.length <= 1) { toast('至少保留 1 个行业'); return; }
  if (!window.confirm(`确定删除行业「${ind.name || ind.id}」及其中全部网页/图片推荐资料吗？`)) return;
  state.products.busy = true;
  try {
    const r = await api('/api/kb/products', { method: 'POST', body: { action: 'industry-delete', id: ind.id } });
    state.products.data = r;
    state.products.industryId = r.activeIndustry || '';
    renderProducts();
    toast('已删除行业');
  } catch (e) { toast('删除失败：' + e.message); }
  finally { state.products.busy = false; }
}
async function loadProducts(showToast = false) {
  const seq = ++state.products.loadSeq;
  try {
    const d = await api('/api/kb/products');
    if (seq !== state.products.loadSeq) return;
    if (!d || !Array.isArray(d.industries)) throw new Error('产品库数据格式异常');
    state.products.data = d;
    state.products.lastAt = Date.now();
    if (!d.industries.some((x) => x.id === state.products.industryId)) state.products.industryId = d.activeIndustry || d.industries[0]?.id || '';
    renderProducts();
    if (showToast) toast('产品库已刷新');
  } catch (e) {
    const hero = $('#prodHero');
    if (hero) hero.innerHTML = `<div class="prod-empty">产品库加载失败：${esc(e.message)}</div>`;
    if (showToast) toast('产品库加载失败：' + e.message);
  }
}
function openProductsView() {
  renderProducts();
  if (!state.products.data || Date.now() - (state.products.lastAt || 0) > 20000) loadProducts();
}
$('#btnProdRefresh')?.addEventListener('click', () => loadProducts(true));
$('#btnAddIndustry')?.addEventListener('click', () => openIndustryEditor('add'));
$('#btnProdEditIndustry')?.addEventListener('click', () => openIndustryEditor('update'));
$('#btnProdDelIndustry')?.addEventListener('click', deleteProductIndustry);
$('#btnProdAddWeb')?.addEventListener('click', () => openProductEditor('add', 'web'));
$('#btnProdAddImage')?.addEventListener('click', () => openProductEditor('add', 'image'));
document.querySelectorAll('.prod-mode-btn').forEach((b) => b.addEventListener('click', () => setProductMode(b.dataset.prodmode === 'image' ? 'image' : 'web')));
$('#prodIndustries')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-prodind]');
  if (!b) return;
  const id = b.dataset.prodind;
  if (id === state.products.industryId) return;
  state.products.industryId = id;
  renderProducts();
  api('/api/kb/products', { method: 'POST', body: { action: 'active', id } }).then((r) => { if (state.products.data) state.products.data.activeIndustry = id; }).catch(() => {});
});
$('#prodWebList')?.addEventListener('click', (e) => {
  const send = e.target.closest('[data-prodsend]'); if (send) { openProductSendModal(send.dataset.prodsend, send.dataset.id); return; }
  const edit = e.target.closest('[data-prodedit]'); if (edit) { openProductEditor('update', edit.dataset.prodedit, edit.dataset.id); return; }
  const del = e.target.closest('[data-proddel]'); if (del) deleteProductItem(del.dataset.proddel, del.dataset.id);
});
$('#prodImageList')?.addEventListener('click', (e) => {
  const send = e.target.closest('[data-prodsend]'); if (send) { openProductSendModal(send.dataset.prodsend, send.dataset.id); return; }
  const edit = e.target.closest('[data-prodedit]'); if (edit) { openProductEditor('update', edit.dataset.prodedit, edit.dataset.id); return; }
  const del = e.target.closest('[data-proddel]'); if (del) { deleteProductItem(del.dataset.proddel, del.dataset.id); return; }
  // 点击“预览”按钮或缩略图本身都能打开大图预览（之前这里多了无条件 return，导致预览永远不触发）
  const view = e.target.closest('[data-prodview]');
  const thumb = e.target.closest('.prod-thumb');
  if (view || thumb) {
    const ind = prodIndustry();
    const id = view?.dataset.prodview || thumb.closest('.prod-img-card')?.dataset.prodid || '';
    const it = ind && prodItemById(ind, 'image', id);
    if (it?.url) openLightbox(it.url, it.title || 'product-image');
  }
});
$('#prodUrl')?.addEventListener('input', prodModalSetPreview);
$('#prodSendSearch')?.addEventListener('input', fillProductSendCustomers);
$('#prodSendCust')?.addEventListener('change', () => {
  const jid = $('#prodSendCust')?.value || '';
  const cc = state.contacts?.find((x) => x.jid === jid);
  const accSel = $('#prodSendAcc');
  if (accSel && !accSel.value && cc?.source_account_id && state.waAccounts?.some((a) => a.id === cc.source_account_id)) accSel.value = cc.source_account_id;
});
$('#prodSendGo')?.addEventListener('click', submitProductSend);
$('#prodSendCancel')?.addEventListener('click', () => { state.products.sending = null; hideModal('productSendModal'); });
$('#productSendModal')?.addEventListener('click', (e) => {
  if (e.target === e.currentTarget || e.target.closest('[data-close="productSendModal"]')) { state.products.sending = null; hideModal('productSendModal'); }
});
$('#prodEditSave')?.addEventListener('click', saveProductItem);
$('#prodEditCancel')?.addEventListener('click', () => { state.products.editing = null; hideModal('productEditModal'); });
$('#productEditModal')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) { state.products.editing = null; hideModal('productEditModal'); } });
$('#prodIndSave')?.addEventListener('click', saveProductIndustry);
$('#prodIndCancel')?.addEventListener('click', () => { state.products.industryEditing = null; hideModal('productIndustryModal'); });
$('#productIndustryModal')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) { state.products.industryEditing = null; hideModal('productIndustryModal'); } });

function renderCustomers() {
  const q = (state.custQ || '').toLowerCase();
  let list = state.customers || [];
  const f = state.custFilter;
  const stage = state.custStage || '';
  list = list.filter((c) => {
    if (f === 'followup' && !followDue(c)) return false;
    if (f === 'tagged' && !tagsOf(c).length) return false;
    if (f === 'saved' && !isWaAdded(c)) return false;
    if (['A', 'B', 'C'].includes(f) && c.grade !== f) return false;
    if (f === 'ai') { if (!effectiveAiOn(c)) return false; }
    else if (f === 'human') { if (c.status === 'closed' || effectiveAiOn(c)) return false; }
    else if (f === 'closed') { if (c.status !== 'closed') return false; }
    if (stage && (c.stage || 'new') !== stage) return false;
    if (q) {
      const hay = `${c.code || ''} ${c.name || ''} ${c.first_name || ''} ${c.last_name || ''} ${c.phone || ''} ${c.country || ''} ${c.summary || ''} ${c.note || ''} ${c.tags || ''} ${c.country_code || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const st = state.stats || {};
  const expandedTagJids = [...(state.expandedCustTags || [])].sort().join(',');
  const csig = `${state.hideCountry ? 1 : 0}|${st.total}|${st.A}|${st.B}|${st.C}|${st.won}|${st.followup}|${expandedTagJids}|` + list.map((c) => [c.jid, c.code, c.name, c.first_name, c.last_name, c.saved, c.wa_saved, c.wa_confirmed, c.phone, c.country, c.country_code, c.lang, c.grade, c.grade_manual, c.score, c.stage, c.deal_value, c.status, c.bot_turns, c.tags, c.summary, c.note, c.follow_up_at, c.follow_up_note, c.least_ts, c.last_ts, c.tz].join('~')).join('|');
  if (csig === state.customersSig) return;
  state.customersSig = csig;
  $('#custStats').textContent = `共 ${st.total || 0} 位 · A ${st.A || 0} · B ${st.B || 0} · C ${st.C || 0} · 已成交 ${st.won || 0} · 到期待跟进 ${st.followup || 0}`;
  const kpiEl = $('#custKpis');
  if (kpiEl) {
    const kpis = [
      { tone: 'teal', ic: 'ic-users', label: '总客户', val: st.total || 0, sub: `A ${st.A || 0} · B ${st.B || 0} · C ${st.C || 0}`, bars: [42, 62, 48, 78, 58, 86] },
      { tone: 'amber', ic: 'ic-star', label: 'A 类重点', val: st.A || 0, sub: '高意向优先跟进', bars: [30, 45, 58, 52, 72, 66] },
      { tone: 'green', ic: 'ic-trend', label: '已成交', val: st.won || 0, sub: '累计成交客户', bars: [25, 38, 44, 55, 64, 80] },
      { tone: 'violet', ic: 'ic-clock', label: '到期待跟进', val: st.followup || 0, sub: '今天需要跟进', bars: [72, 55, 62, 44, 38, 30] },
    ];
    kpiEl.innerHTML = kpis.map((k) => `<div class="kpi-card kpi-${k.tone}">
      <span class="kpi-ic"><svg class="ic" aria-hidden="true"><use href="#${k.ic}"></use></svg></span>
      <div class="kpi-tx"><small>${k.label}</small><b>${k.val}</b><span>${k.sub}</span></div>
      <span class="kpi-bars" aria-hidden="true">${k.bars.map((h) => `<i style="height:${h}%"></i>`).join('')}</span>
    </div>`).join('');
  }
  const body = $('#custBody');
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="10" class="muted" style="text-align:center;padding:28px">没有符合条件的客户</td></tr>';
    return;
  }
  body.innerHTML = list.map((c) => {
    const lt = localTimeStr(c.tz);
    const tg = customerTagsCell(c);
    const stLabel = !aiGlobalOn()
          ? (c.status === 'closed' ? '<span class="tag closed">已结束</span>' : '<span class="tag closed">AI 接待关</span>')
          : (c.status === 'ai' ? '<span class="tag ai">AI 代聊中</span>' : c.status === 'human' ? '<span class="tag human">AI 接待关 · 人工跟进</span>' : '<span class="tag closed">已结束</span>');
    const stageKey = c.stage || 'new';
    const stageTag = `<span class="stage-tag st-${stageKey}">${esc(STAGE_LABEL[stageKey] || stageKey)}</span>`;
    const fu = c.follow_up_at
      ? `<span class="${followDue(c) ? 'due-text' : ''}">${fmtDateTime(c.follow_up_at)}</span>${c.follow_up_note ? `<div class="muted sm">${esc(c.follow_up_note)}</div>` : ''}`
      : '<span class="muted">未安排</span>';
    const cc = countryChip(c);
    const dv = Number(c.deal_value) > 0 ? ` <span class="deal-val">$${Number(c.deal_value).toLocaleString('en-US')}</span>` : '';
    const sumText = c.summary || '';
    const noteText = c.note ? `备注：${c.note}` : '';
    return `<tr data-jid="${esc(c.jid)}">
      <td><div class="cust-cell">${avatarHtml(c, 'sm')}<div class="cust-cell-txt"><div><b>${esc(displayName(c))}</b> ${codeChip(c)} ${isWaAdded(c) ? '<span class="tag saved">已添加联系人</span>' : ''}</div>${langLabel(c) ? `<div class="muted sm">${esc(langLabel(c))}</div>` : ''}</div></div></td>
      <td>${cc || '<span class="muted">—</span>'}${lt ? `<div class="muted sm">当地时间 ${lt}</div>` : ''}</td>
      <td>${esc(c.phone ? fmtPhone(c.phone) : '—')}</td>
      <td><div class="cust-grade-cell"><span class="grade-pick"><select class="grade-ctl grade-ctl-sm ${gradeColorClass(c.grade)}" data-grade-jid="${esc(c.jid)}" aria-label="手动更改 ${esc(displayName(c))} 的客户等级" title="${c.grade_manual ? '人工锁定等级，AI 不自动覆盖；点击可更改' : '点击手动更改客户等级 A/B/C'}">${gradeOptionsHtml(c.grade || '')}</select></span><span class="grade-manual ${c.grade_manual ? '' : 'hidden'}" data-grade-manual="${esc(c.jid)}" title="人工设置等级，AI 不会自动覆盖">手动</span></div><div class="muted sm">${c.score || 0}分</div><div>${stageTag}${dv}</div></td>
      <td>${stLabel}<div class="muted sm">AI回 ${c.bot_turns || 0} 轮</div></td>
      <td>${tg || '<span class="muted">—</span>'}</td>
      <td class="cust-sum"><div class="cust-sum-txt" title="${esc(sumText)}">${esc(sumText)}</div>${noteText ? `<div class="cust-note-txt muted sm" title="${esc(noteText)}">${esc(noteText)}</div>` : ''}</td>
      <td>${fu}</td>
      <td>${fmtTime(c.last_ts) || '<span class="muted">—</span>'}</td>
      <td><button class="btn sm cust-open" data-jid="${esc(c.jid)}">打开</button></td>
    </tr>`;
  }).join('');
}

/** 客户管理标签单元格：默认单行折叠 + 完整悬停提示，点击展开/收起，避免多标签撑高行高 */
function customerTagsCell(c) {
  const all = tagsOf(c);
  if (!all.length) return '<span class="muted">—</span>';
  const jid = c.jid || '';
  const expanded = !!(state.expandedCustTags && state.expandedCustTags.has(jid));
  const fullTip = `标签（${all.length}）：${all.join('、')}`;
  if (expanded) {
    return `<div class="cust-tags is-open" data-cust-tags="${esc(jid)}">${all.map((t) => `<span class="mini-tag">${esc(t)}</span>`).join('')}<button type="button" class="cust-tag-toggle" data-tag-toggle="${esc(jid)}" aria-expanded="true" title="收起标签">收起 ▴</button></div>`;
  }
  let n = 0;
  let used = 0;
  for (const t of all) {
    if (n >= 2) break;
    const w = 16 + Math.min(14, String(t).length) * 11;
    const next = used + (n ? 4 : 0) + w;
    const moreAfter = all.length - (n + 1);
    const reserve = moreAfter > 0 ? 32 : 0;
    if (n === 0 || next + reserve <= 116) { n += 1; used = next; } else break;
  }
  n = Math.min(all.length, Math.max(1, n));
  const rest = all.length - n;
  return `<div class="cust-tags" data-cust-tags="${esc(jid)}" title="${esc(fullTip)}">${all.slice(0, n).map((t) => `<span class="mini-tag">${esc(t)}</span>`).join('')}${rest > 0 ? `<button type="button" class="cust-tag-more" data-tag-toggle="${esc(jid)}" aria-expanded="false" aria-label="${esc(fullTip)}，点击展开" title="${esc(fullTip + '，点击展开')}">+${rest}</button>` : ''}</div>`;
}

$('#custFilters').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  state.custFilter = b.dataset.cf;
  document.querySelectorAll('#custFilters .chip').forEach((x) => x.classList.toggle('active', x === b));
  renderCustomers();
});
$('#custSearch').addEventListener('input', (e) => { state.custQ = e.target.value.trim(); renderCustomers(); });
$('#custStage').addEventListener('change', (e) => { state.custStage = e.target.value; renderCustomers(); });
$('#btnExportCust').addEventListener('click', () => { window.location.href = '/api/contacts/export'; });
$('#btnCustBack').addEventListener('click', () => setView('chats'));
$('#btnDocsBack').addEventListener('click', () => setView('chats'));
$('#custBody').addEventListener('click', (e) => {
  const tagToggle = e.target.closest('[data-tag-toggle]');
  if (tagToggle) {
    e.preventDefault();
    e.stopPropagation();
    const jid = tagToggle.getAttribute('data-tag-toggle') || '';
    if (!jid) return;
    if (!state.expandedCustTags) state.expandedCustTags = new Set();
    if (state.expandedCustTags.has(jid)) state.expandedCustTags.delete(jid);
    else state.expandedCustTags.add(jid);
    state.customersSig = '';
    renderCustomers();
    return;
  }
  if (e.target.closest('.grade-pick, select[data-grade-jid], .grade-manual')) return;
  const tr = e.target.closest('tr');
  if (!tr) return;
  if (e.target.closest('.avatar')) { openProfileModal(tr.dataset.jid); return; }
  setView('chats');
  openChat(tr.dataset.jid);
});

// ---------- 客户等级手动修改（A/B/C 人工锁定，AI 自动评级不覆盖；选未评恢复自动评级） ----------
function gradeOptionsHtml(selected = '') {
  return `<option value="">待评级</option>` + ['A', 'B', 'C'].map((g) => `<option value="${g}" ${selected === g ? 'selected' : ''}>${g} 类</option>`).join('');
}
function gradeColorClass(grade = '') {
  return ['A', 'B', 'C'].includes(grade) ? `g${grade}` : 'gU';
}
function syncGradeControls(jid, c) {
  if (!jid) return;
  const g = ['A', 'B', 'C'].includes(c?.grade) ? c.grade : '';
  const manual = !!c?.grade_manual;
  document.querySelectorAll('select[data-grade-jid]').forEach((sel) => {
    if (sel.dataset.gradeJid !== jid) return;
    sel.value = g;
    const base = sel.classList.contains('grade-ctl-sm') ? 'grade-ctl grade-ctl-sm' : 'grade-ctl';
    sel.className = `${base} ${gradeColorClass(g)}`;
    sel.title = manual ? '人工锁定等级，AI 不自动覆盖；点击可更改' : '点击手动更改客户等级 A/B/C';
  });
  document.querySelectorAll('[data-grade-manual]').forEach((el) => {
    if (el.dataset.gradeManual !== jid) return;
    el.classList.toggle('hidden', !manual);
  });
  if (state.currentJid === jid) {
    const wrap = $('#chatGradeWrap');
    if (wrap) wrap.title = manual ? '客户等级：人工设置（AI 不自动覆盖），点击可更改' : '点击手动更改客户等级 A/B/C';
    const gt = $('#infoGradeText');
    if (gt) gt.textContent = g ? `${g} 类${manual ? '（人工锁定）' : '（AI 自动）'}` : '待评级（AI 自动）';
  }
  if (state.profileJid === jid) {
    const pb = $('#pmGradeBadge');
    if (pb) { pb.className = `badge ${g} ${g ? '' : 'hidden'}`; pb.textContent = g ? `${g} 类` : ''; }
  }
}
async function setContactGrade(jid, rawGrade) {
  if (!jid) return null;
  const grade = ['', 'A', 'B', 'C'].includes(rawGrade) ? rawGrade : '';
  try {
    const r = await api(`/api/contacts/${encodeURIComponent(jid)}/grade`, { method: 'POST', body: { grade } });
    const c = r.contact || { jid, grade, grade_manual: grade ? 1 : 0 };
    for (const key of ['contacts', 'customers']) {
      if (!Array.isArray(state[key])) continue;
      const i = state[key].findIndex((x) => x.jid === jid);
      if (i >= 0) state[key][i] = { ...state[key][i], ...c };
    }
    if (state.contact && state.contact.jid === jid) {
      state.contact = { ...state.contact, ...c };
      const tc = state.threadCache?.get?.(jid);
      if (tc) tc.contact = state.contact;
    }
    if (state.profileContact && state.profileContact.jid === jid) state.profileContact = { ...state.profileContact, ...c };
    toast(grade ? `已手动设为 ${grade} 类（AI 不再自动改等级）` : '已清空等级，恢复 AI 自动评级');
    state.headerSig = ''; state.infoSig = ''; state.infoRenderSig = ''; state.contactsSig = ''; state.customersSig = '';
    state.contactsEtag = ''; state.customersEtag = '';
    syncGradeControls(jid, c);
    if (state.currentJid === jid) renderChatHeader();
    renderContacts();
    if (state.view === 'customers') renderCustomers();
    // 后台刷新列表与统计（A/B/C 数量），不重建正在编辑的资料面板
    loadContacts(true);
    if (state.view === 'customers') loadCustomers();
    return c;
  } catch (e) {
    toast(e.message || '等级更新失败');
    const cur = state.contact && state.contact.jid === jid ? state.contact : (state.contacts || state.customers || []).find((x) => x.jid === jid);
    if (cur) syncGradeControls(jid, cur);
    return null;
  }
}
document.addEventListener('change', (e) => {
  const sel = e.target?.closest?.('select[data-grade-jid]');
  if (!sel) return;
  setContactGrade(sel.dataset.gradeJid, sel.value);
});

async function loadWa() {
  if (state.waBusy) return;
  state.waBusy = true;
  try {
    const data = await api('/api/wa/status');
    const prev = JSON.stringify([state.wa?.state, state.wa?.me, state.wa?.pairingCode, state.wa?.lastError]);
    state.wa = data.wa;
    if (Array.isArray(data.accounts)) { const sig = JSON.stringify(data.accounts.map((a) => [a.id, a.wa?.state, a.wa?.me])); if (!state.accSig || state.accSig !== sig) { state.accSig = sig; state.waAccounts = data.accounts; setupSideCtx(); try { window.dispatchEvent(new CustomEvent('wsai:role', { detail: { role: state.user?.role || '' } })); } catch {} } }
    if (prev !== JSON.stringify([state.wa?.state, state.wa?.me, state.wa?.pairingCode, state.wa?.lastError])) renderWaPill();
    // 弹窗由 refreshWaModal 单独轮询渲染，这里不再重复渲染，避免闪烁
  } catch {} finally { state.waBusy = false; }
}

// ---------- 侧栏列表 ----------
let statsSig = '';
function renderStats() {
  const s = state.stats || {};
  const chip=$('#chips [data-filter="quote"]');
  if(chip)chip.textContent='待报价'+(s.pendingQuotes?' '+s.pendingQuotes:'');
  const txt = `客户 ${s.total || 0}　A ${s.A || 0}　B ${s.B || 0}　C ${s.C || 0}　待跟进 ${s.followup || 0}`;
  if (txt === statsSig) return;
  statsSig = txt;
  $('#statsRow').innerHTML =
    `客户 <b>${s.total || 0}</b>　A <b>${s.A || 0}</b>　B <b>${s.B || 0}</b>　C <b>${s.C || 0}</b>　待跟进 <b>${s.followup || 0}</b>`;
}

function syncActiveContact() {
  const list = $('#contactList');
  if (!list) return;
  const cur = state.currentJid || '';
  if (state.activeCardJid && state.activeCardJid !== cur) {
    const p = contactCardNodes.get(state.activeCardJid);
    if (p) p.el.classList.remove('active');
  }
  if (cur) {
    const c = contactCardNodes.get(cur);
    if (c) c.el.classList.add('active');
  }
  state.activeCardJid = cur;
}

const contactCardCache = new Map(); // jid -> { sig, html }，联系人数据没变的卡片直接复用 HTML
const contactCardNodes = new Map(); // jid -> { sig, el }，按 jid 增量更新 DOM：只替换真正变化的卡片
let contactCardOrder = [];
function contactCardSig(c, due) {
  return [state.hideCountry ? 1 : 0, due ? 1 : 0, aiGlobalOn() ? 1 : 0, followupGlobalOn() ? 1 : 0, c.jid, c.code, c.name, c.first_name, c.last_name, c.grade, c.needs_human, c.alert_id, c.alert_kind, c.alert_clicks, c.ai_followup_hold_reason, c.ai_followup_on ?? 0, c.ai_followup_done || 0, c.saved, c.wa_saved, c.wa_confirmed, c.source_ad, c.status, c.unread, c.tz, c.country, c.country_code, c.phone, c.lang, c.note, c.summary, c.follow_up_at, c.follow_up_note, c.stage, c.last_ts].join('~');
}
function contactCardHtml(c, due) {
  const sig = contactCardSig(c, due);
  const hit = contactCardCache.get(c.jid);
  if (hit && hit.sig === sig) return { sig, html: hit.html };
  const badge = c.grade ? `<span class="badge ${c.grade}">${c.grade}</span>` : '';
  const tags = [];
  if (due) tags.push('<span class="tag due">⏰待跟进</span>');
  const alertKind = c.ai_followup_hold_reason === 'customer_stop' ? 'stop' : c.alert_kind;
  const quoteAlert = alertKind === 'quote' && Number(c.alert_clicks) < 2;
  const alertText = ({ stop: '已停联', quote: '待报价', human: '请接手', payment: '核对付款', manager: '找负责人', callback: '请回电', aftercare: '售后', email: '邮件报价', verification: '待核实', release: '待回复' })[alertKind];
  if (alertText) tags.push('<span class="tag reception-tag ' + (alertKind === 'quote' ? 'price-task' : '') + '" title="' + (quoteAlert ? '再点击客户卡片 ' + (2 - Number(c.alert_clicks)) + ' 次停止高亮，待办仍保留' : '请在外贸业务中处理待办') + '">' + alertText + '</span>');
  else if (c.needs_human) tags.push('<span class="tag todo">待处理</span>');
  if (isWaAdded(c)) tags.push('<span class="tag saved">已添加联系人</span>');
  if (c.source_ad) tags.push('<span class="tag ad">广告</span>');
  if (effectiveAiOn(c)) tags.push('<span class="tag ai">AI</span>');
  else tags.push('<span class="tag closed">AI接待关</span>');
  tags.push(effectiveFollowupOn(c) ? '<span class="tag ai">沉默跟进开</span>' : '<span class="tag closed">沉默跟进关</span>');
  if (c.status === 'closed') tags.push('<span class="tag closed">结束</span>');
  else if (aiGlobalOn() && c.status === 'human') tags.push('<span class="tag human">人工</span>');
  const unreadCount = Math.max(0, Number(c.unread) || 0);
  const unreadBadge = unreadCount ? `<span class="unread-badge" title="${unreadCount} 条未读消息" aria-label="${unreadCount} 条未读消息">${unreadCount > 99 ? '99+' : unreadCount}</span>` : '';
  const lt = localTimeStr(c.tz);
  const countryHtml = countryChip(c);
  const phone = c.phone ? fmtPhone(c.phone) : '';
  const subParts = [];
  if (countryHtml) subParts.push(`<span class="ci-country">${countryHtml}</span>`);
  if (c.code) subParts.push(codeChip(c));
  if (lt) subParts.push(`<span>当地 ${lt}</span>`);
  const langTxt = langLabel(c);
  if (langTxt) subParts.push(`<span>${esc(langTxt)}</span>`);
  if (!subParts.length && phone) subParts.push(`<span>${esc(phone)}</span>`);
  const aliasId = (!c.phone && !hasRealName(c)) ? `ID ${String(c.jid || '').split('@')[0].slice(-8)}` : '';
  let snippetHtml = '';
  if (c.note) snippetHtml = `<span class="ci-note-inline">备注：${esc(c.note)}</span>`;
  else if (c.summary) snippetHtml = `<span class="ci-ai-inline">✦ ${esc(c.summary)}</span>`;
  else if (c.follow_up_at) snippetHtml = `<span>跟进 ${fmtDateTime(c.follow_up_at)}${c.follow_up_note ? ' · ' + esc(c.follow_up_note) : ''}</span>`;
  else if (aliasId) snippetHtml = `<span>${esc(aliasId)}</span>`;
  const stage = `<span class="stage-tag st-${c.stage || 'new'}">${esc(STAGE_LABEL[c.stage || 'new'] || '新询盘')}</span>`;
  const snippetTitle = c.note ? `备注：${c.note}` : (c.summary ? `✦ ${c.summary}` : (c.follow_up_at ? `跟进 ${fmtDateTime(c.follow_up_at)}${c.follow_up_note ? ' · ' + c.follow_up_note : ''}` : aliasId));
  const subTitle = subParts.map((x) => x.replace(/<[^>]+>/g, '')).join(' · ');
  // 姓名独占整行，国家/编号/当地时间/语言放到副信息行；标签独立一行小号展示，避免挤压姓名与备注
  const html = `<div class="contact-item${quoteAlert ? ' quote-waiting' : ''}${unreadCount ? ' has-unread' : ''}" data-seen="${Number(c.alert_clicks || 0)}" data-jid="${esc(c.jid)}">
    ${avatarHtml(c, 'clickable')}
    ${unreadBadge}
    <div class="ci-main">
      <div class="ci-top">
        <span class="ci-name" title="${esc(displayName(c))}">${esc(displayName(c))}</span>
        <span class="ci-time">${fmtTime(c.last_ts)}</span>
      </div>
      ${subParts.length ? `<div class="ci-sub" title="${esc(subTitle)}">${subParts.join('<span class="ci-dot">·</span>')}</div>` : ''}
      ${snippetHtml ? `<div class="ci-snippet" title="${esc(snippetTitle || '')}">${snippetHtml}</div>` : ''}
      <div class="ci-tags-row">${badge}${stage}${tags.join('')}</div>
    </div>
  </div>`;
  contactCardCache.set(c.jid, { sig, html });
  return { sig, html };
}
let contactTopRaf = 0;
let contactTopShown = false;
function updateContactScrollTopBtn() {
  const box = $('#contactList');
  const btn = $('#btnContactScrollTop');
  if (!box || !btn) return;
  const canScroll = box.scrollHeight > box.clientHeight + 80;
  const show = canScroll && box.scrollTop > 200;
  if (show === contactTopShown) return;
  contactTopShown = show;
  btn.classList.toggle('hidden', !show);
}
function jumpContactToTop() {
  const box = $('#contactList');
  if (!box) return;
  // 瞬时回到列表顶部，避免长列表平滑滚动耗时
  box.scrollTop = 0;
  updateContactScrollTopBtn();
}
(function initContactScrollTop() {
  const box = $('#contactList');
  if (!box) return;
  box.addEventListener('scroll', () => {
    if (contactTopRaf) return;
    contactTopRaf = requestAnimationFrame(() => {
      contactTopRaf = 0;
      updateContactScrollTopBtn();
    });
  }, { passive: true });
  $('#btnContactScrollTop')?.addEventListener('click', jumpContactToTop);
  if (window.ResizeObserver) new ResizeObserver(updateContactScrollTopBtn).observe(box);
  window.addEventListener('resize', updateContactScrollTopBtn, { passive: true });
})();

function renderContacts() {
  renderStats();
  const list = $('#contactList');
  if (!list) return;
  if (!state.contacts.length) {
    const empty = '<div class="muted" style="padding:24px 14px;text-align:center">暂无客户。客户从 FB 广告点进 WhatsApp 发来消息后会自动出现在这里。</div>';
    if (state.contactsSig !== 'EMPTY') {
      state.contactsSig = 'EMPTY';
      list.innerHTML = empty;
      contactCardNodes.clear();
      contactCardOrder = [];
    }
    updateContactScrollTopBtn();
    return;
  }
  // 列表签名：数据没变化不碰 DOM（修复每 4 秒整表重绘造成的闪烁/掉滚动位置）
  const sigs = [];
  for (const c of state.contacts) sigs.push(`${state.hideCountry ? 1 : 0}~${contactCardSig(c, !!followDue(c))}`);
  const csig = sigs.join('|');
  if (csig === state.contactsSig) { syncActiveContact(); return; }
  state.contactsSig = csig;
  const alive = new Set();
  const nodes = [];
  for (let i = 0; i < state.contacts.length; i += 1) {
    const c = state.contacts[i];
    const due = !!followDue(c);
    alive.add(c.jid);
    let rec = contactCardNodes.get(c.jid);
    if (!rec) {
      const tmp = document.createElement('div');
      tmp.innerHTML = contactCardHtml(c, due).html;
      rec = { sig: sigs[i], el: tmp.firstElementChild };
      contactCardNodes.set(c.jid, rec);
    } else if (rec.sig !== sigs[i]) {
      const tmp = document.createElement('div');
      tmp.innerHTML = contactCardHtml(c, due).html;
      const el = tmp.firstElementChild;
      rec.el.replaceWith(el);
      rec.el = el;
      rec.sig = sigs[i];
    }
    nodes.push(rec.el);
  }
  for (const [jid, rec] of contactCardNodes) {
    if (!alive.has(jid)) { rec.el.remove(); contactCardNodes.delete(jid); }
  }
  let sameOrder = contactCardOrder.length === nodes.length;
  if (sameOrder) {
    for (let i = 0; i < nodes.length; i += 1) {
      if (contactCardOrder[i] !== nodes[i]) { sameOrder = false; break; }
    }
  }
  if (!sameOrder) {
    const frag = document.createDocumentFragment();
    for (const el of nodes) frag.appendChild(el);
    list.replaceChildren(frag);
    contactCardOrder = nodes;
  }
  if (contactCardCache.size > 2500) {
    const aliveSet = new Set(state.contacts.map((c) => c.jid));
    for (const k of contactCardCache.keys()) if (!aliveSet.has(k)) contactCardCache.delete(k);
  }
  syncActiveContact();
  updateContactScrollTopBtn();
}

// 鼠标滑过会话卡片 80ms 即预取；触摸/按下立即预取，点击时直接命中内存或复用同一请求
$('#contactList').addEventListener('pointerover', (e) => {
  const item = e.target.closest?.('.contact-item');
  const jid = item?.dataset.jid;
  if (jid) prefetchThread(jid, false);
});
$('#contactList').addEventListener('pointerleave', () => {
  prefetchHoverJid = '';
  if (prefetchHoverTimer) { clearTimeout(prefetchHoverTimer); prefetchHoverTimer = null; }
});
$('#contactList').addEventListener('pointerdown', (e) => {
  // 仅鼠标左键按下才提前走正式接口；触摸屏按下可能是滑动列表，不能提前清未读
  if (e.pointerType && e.pointerType !== 'mouse') return;
  if (e.button !== undefined && e.button !== 0) return;
  const item = e.target.closest?.('.contact-item');
  const jid = item?.dataset.jid;
  if (jid) prefetchThread(jid, true);
}, { passive: true });
$('#contactList').addEventListener('click', (e) => {
  const item = e.target.closest('.contact-item');
  if (!item) return;
  if (e.target.closest('.avatar')) { openProfileModal(item.dataset.jid); return; } // 点头像：看资料 / 添加为客户
  const jid=item.dataset.jid;
  openChat(jid);
  const c=state.contacts.find(x=>x.jid===jid);
  if(!item.classList.contains('quote-waiting')||!c?.alert_id||e.detail>1)return;
  const taskId=c.alert_id,clicks=c.alert_clicks;
  api('/api/contacts/'+encodeURIComponent(jid)+'/alert-seen',{method:'POST',body:{taskId,clicks}}).then(({contact})=>{
    const now=state.contacts.find(x=>x.jid===jid);
    if(now?.alert_id===taskId&&contact?.alert_id===taskId&&now.alert_clicks<contact.alert_clicks)mergeSseContact(contact);
    else loadContacts(true);
  }).catch(()=>toast('报价提醒未同步，请稍后重试'));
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
function pushUi() { try { history.pushState({ wsai: Date.now() }, ''); } catch {} }
function closePops() {
  $('#attachMenu')?.classList.add('hidden');
  $('#emojiPanel')?.classList.add('hidden');
  $('#quickPanel')?.classList.add('hidden');
  closeMsgMenu();
}
// ---------- 会话秒开：本地持久化缓存 + 滑过/按下即预取 + 请求去重 ----------
// 刷新后打开过的会话直接从浏览器本地缓存同步渲染（0 网络等待），再用 ETag 后台校验增量更新
const THREAD_CACHE_PREFIX = 'wsai_thread_v3:';
const THREAD_CACHE_MAX = 24;
const THREAD_PERSIST_MAX = 10;
const THREAD_PERSIST_TTL = 3 * 24 * 3600 * 1000;
const threadInflight = new Map();
let threadPersistTimer = null;
const threadPersistDirty = new Set();
function readPersistedThread(jid) {
  try {
    const raw = localStorage.getItem(THREAD_CACHE_PREFIX + jid);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o || !o.contact || !Array.isArray(o.messages)) return null;
    if (Date.now() - (Number(o.ts) || 0) > THREAD_PERSIST_TTL) { try { localStorage.removeItem(THREAD_CACHE_PREFIX + jid); } catch {} return null; }
    return o;
  } catch { return null; }
}
function trimThreadCache(keepJid) {
  while (state.threadCache.size > THREAD_CACHE_MAX) {
    const first = state.threadCache.keys().next().value;
    if (first === keepJid && state.threadCache.size <= 1) break;
    state.threadCache.delete(first);
  }
}
function schedulePersistThread(jid) {
  if (!jid) return;
  threadPersistDirty.add(jid);
  if (threadPersistTimer) return;
  threadPersistTimer = setTimeout(flushPersistThreads, 350);
}
function flushPersistThreads() {
  threadPersistTimer = null;
  if (!threadPersistDirty.size) return;
  let idx = [];
  try { idx = JSON.parse(localStorage.getItem('wsai_thread_idx') || '[]'); } catch {}
  const set = new Set((Array.isArray(idx) ? idx : []).filter(Boolean));
  for (const jid of threadPersistDirty) {
    const tc = state.threadCache.get(jid);
    if (!tc) continue;
    const allMsgs = Array.isArray(tc.messages) ? tc.messages : [];
    const slim = {
      // 浏览器本地缓存只留最近 500 条（可被回收的缓存）；服务端文本档案仍长期保留，往上翻可按需加载
      contact: tc.contact, messages: allMsgs.slice(-500), events: tc.events || [], starred: tc.starred || [], pinned: tc.pinned || [], docs: tc.docs || [],
      etag: tc.etag || '', threadMsgSig: tc.threadMsgSig || '', infoSig: tc.infoSig || '', ts: Date.now(),
    };
    try {
      localStorage.setItem(THREAD_CACHE_PREFIX + jid, JSON.stringify(slim));
      set.delete(jid); set.add(jid);
    } catch {
      // localStorage 配额满：淘汰最旧的缓存再继续，绝不让保存异常影响界面
      const oldest = set.values().next().value;
      if (oldest) { try { localStorage.removeItem(THREAD_CACHE_PREFIX + oldest); } catch {} set.delete(oldest); }
    }
  }
  threadPersistDirty.clear();
  while (set.size > THREAD_PERSIST_MAX) {
    const oldest = set.values().next().value;
    set.delete(oldest);
    try { localStorage.removeItem(THREAD_CACHE_PREFIX + oldest); } catch {}
  }
  try { localStorage.setItem('wsai_thread_idx', JSON.stringify([...set])); } catch {}
}
function clearThreadPersistCache() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(THREAD_CACHE_PREFIX)) localStorage.removeItem(k);
    }
    localStorage.removeItem('wsai_thread_idx');
  } catch {}
  threadPersistDirty.clear();
  if (threadPersistTimer) { clearTimeout(threadPersistTimer); threadPersistTimer = null; }
}
function fetchThreadOnce(jid, etag = '', peek = false) {
  const key = `${jid}|${etag || ''}|${peek ? 'p' : 'o'}`;
  const hit = threadInflight.get(key);
  if (hit) return hit;
  const url = `/api/contacts/${encodeURIComponent(jid)}${peek ? '?peek=1' : ''}`;
  const p = api(url, { etag: etag || '' });
  threadInflight.set(key, p);
  p.then((data) => {
    // 预取只写入缓存，不触碰当前界面；当前会话由 loadThread 处理
    if (data && !data.__notModified && data.contact && Array.isArray(data.messages) && state.currentJid !== jid) {
      state.threadCache.delete(jid);
      state.threadCache.set(jid, {
        contact: data.contact, messages: data.messages, events: data.events || [], starred: data.starred || [], pinned: data.pinned || [], docs: data.docs || [],
        etag: data.etag || '', threadMsgSig: '', infoSig: '', ts: Date.now(),
      });
      trimThreadCache(jid);
      schedulePersistThread(jid);
    }
  }).catch(() => {}).finally(() => { if (threadInflight.get(key) === p) threadInflight.delete(key); });
  return p;
}
let prefetchHoverTimer = null;
let prefetchHoverJid = '';
function prefetchThread(jid, immediate = false) {
  if (!jid || state.currentJid === jid || state.threadCache.has(jid)) return;
  // 非点击场景（仅悬停）同时最多 1 个预取，防止快速扫过会话列表时堆积请求；按下/点击不限
  if (!immediate && threadInflight.size >= 1) return;
  // 悬停预取走 ?peek=1 只读接口（绝不提前清未读）；按下/点击预取走正式接口，与 openChat 复用同一个在途请求
  const run = () => {
    if (!jid || state.currentJid === jid || state.threadCache.has(jid)) return;
    if (!immediate && threadInflight.size >= 1) return;
    fetchThreadOnce(jid, '', !immediate).catch(() => {});
  };
  if (immediate) { if (prefetchHoverTimer) { clearTimeout(prefetchHoverTimer); prefetchHoverTimer = null; } run(); return; }
  if (prefetchHoverJid === jid) return;
  prefetchHoverJid = jid;
  if (prefetchHoverTimer) clearTimeout(prefetchHoverTimer);
  prefetchHoverTimer = setTimeout(() => { prefetchHoverTimer = null; run(); }, 120);
}

async function openChat(jid) {
  if (!jid) return;
  if (state.currentJid === jid && !$('#chatView').classList.contains('hidden')) return;
  if (fastPollTimer) { clearInterval(fastPollTimer); fastPollTimer = null; }
  stickBottom = true;
  jumpingBottom = false;
  state.scrollUnread = 0;
  lastRenderedJid = '';
  lastRenderedLastId = '';
  resetScrollBottomBtn();
  hideChatDateFloat();
  state.currentJid = jid;
  // 打开会话即视为已读：立即清掉左侧红点与闪烁，避免等待接口返回期间仍显示未读
  let unreadCleared = false;
  const hitC = state.contacts.find((x) => x.jid === jid);
  if (hitC && Number(hitC.unread)) { hitC.unread = 0; unreadCleared = true; }
  const hitCust = state.customers.find((x) => x.jid === jid);
  if (hitCust && Number(hitCust.unread)) { hitCust.unread = 0; unreadCleared = true; }
  if (state.contact && state.contact.jid === jid && Number(state.contact.unread)) { state.contact = { ...state.contact, unread: 0 }; unreadCleared = true; }
  const mySeq = ++state.threadSeq;
  state.infoDirty = false;
  state.infoRenderSig = '';
  state.replyTo = null;
  state.mediaLoading.clear();
  state.olderHistoryLoading = false;
  state.noOlderJid = '';
  state.lastOlderAttemptAt = 0;
  state.suppressOlderAutoUntil = 0;
  state.suggestions = [];
  state.suggestOpen = false;
  state.suggestLoading = false;
  state.suggestError = '';
  state.suggestSig = '';
  state.suggestSeq++;
  // 桌面端默认右侧常驻客户资料栏（记住用户的收起/展开选择）；窄屏仍保持抽屉式
  let infoPref = '';
  try { infoPref = localStorage.getItem('wsai_info_open') || ''; } catch {}
  state.infoOpen = window.innerWidth >= 1000 && infoPref !== '0';
  if (state.infoOpen && !state.infoTab) state.infoTab = 'info';
  closePops();
  document.body.classList.add('chat-open');
  $('#emptyChat').classList.add('hidden');
  $('#chatView').classList.remove('hidden');
  const input = $('#msgInput'); if (input) { input.value = ''; input.style.height = 'auto'; }
  let cached = state.threadCache.get(jid);
  if (!cached) {
    const persisted = readPersistedThread(jid);
    if (persisted) {
      state.threadCache.set(jid, persisted);
      trimThreadCache(jid);
      cached = persisted;
    }
  }
  if (cached) {
    // 有缓存（内存或上次刷新前落盘的本地缓存）：立刻渲染该客户自己的数据，0 网络等待
    state.contact = cached.contact;
    state.messages = cached.messages || [];
    state.events = cached.events || [];
    state.starred = cached.starred || [];
    state.pinned = cached.pinned || [];
    state.customerDocs = cached.docs || [];
    state.threadEtag = cached.etag || '';
    state.threadMsgSig = cached.threadMsgSig || '';
    state.infoSig = cached.infoSig || '';
    state.threadLoading = false;
    if (Number(cached.contact?.unread)) { cached.contact = { ...cached.contact, unread: 0 }; state.contact = cached.contact; unreadCleared = true; }
  } else {
    const stub = state.contacts.find((c) => c.jid === jid) || state.customers.find((c) => c.jid === jid)
      || { jid, name: '', phone: '', status: 'ai', stage: 'new' };
    state.contact = stub;
    state.messages = [];
    state.events = [];
    state.starred = [];
    state.pinned = [];
    state.customerDocs = [];
    state.threadEtag = '';
    state.threadMsgSig = '';
    state.infoSig = '';
    state.threadLoading = true;
  }
  state.msgSig = '';
  state.headerSig = '';
  state.pinSig = '';
  if (unreadCleared) { renderContacts(); scheduleSaveContactsCache(); }
  syncActiveContact();
  if (window.matchMedia('(max-width: 900px)').matches) pushUi();
  renderChatHeader();
  renderInfoPanel();
  renderOlderHistoryBtn();
  renderMessages();
  renderReplyBar();
  renderPinBar();
  renderSuggestBar();
  // 先同步切换快捷回复栏到当前客户，再等待聊天记录加载；避免等待期间仍显示上一客户，以及快速切换时旧会话的异步步骤回写界面
  try { window.WSAIReplyLib?.onChatChange?.(jid); } catch {}
  // 有缓存时带 ETag 校验（内容没变直接 304，切换会话秒开）；仅在缓存不在时才强制拉取
  await loadThread(!cached, jid, mySeq);
}

function closeChat() {
  if (fastPollTimer) { clearInterval(fastPollTimer); fastPollTimer = null; }
  hideChatDateFloat();
  state.currentJid = null;
  jumpingBottom = false;
  state.scrollUnread = 0;
  resetScrollBottomBtn();
  state.threadSeq++;
  state.threadLoading = false;
  state.threadBusy = false;
  state.threadBusyId = 0;
  state.threadBusyJid = '';
  state.infoOpen = false;
  state.infoDirty = false;
  state.infoRenderSig = '';
  state.replyTo = null;
  state.mediaLoading.clear();
  state.olderHistoryLoading = false;
  state.noOlderJid = '';
  state.suggestOpen = false;
  state.suggestions = [];
  closePops();
  document.body.classList.remove('chat-open');
  $('#chatView').classList.add('hidden');
  $('#emptyChat').classList.remove('hidden');
  renderSuggestBar();
  renderReplyBar();
  syncActiveContact();
  try { window.WSAIReplyLib?.onChatChange?.(null); } catch {}
}
$('#btnBack').addEventListener('click', closeChat);
// 点击左上角 WSAI Logo：回到聊天中心并关闭当前会话，显示工作台首页（与截图一致）
(() => {
  const brand = $('#topBrand');
  if (!brand) return;
  const goHome = () => {
    closePops();
    if (state.view !== 'chats') setView('chats');
    closeChat();
  };
  brand.addEventListener('click', goHome);
  brand.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHome(); }
  });
})();

// 兜底：任何情况下文档层被浏览器/输入框聚焦/文件选择拉出滚动，立刻归零，只允许消息列表内部滚动
function lockOuterScroll() {
  try {
    if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
    const de = document.documentElement;
    if (de && de.scrollTop) de.scrollTop = 0;
    if (document.body && document.body.scrollTop) document.body.scrollTop = 0;
  } catch {}
}
// 只处理文档层滚动；会话列表/聊天记录/客户表等内部滚动容器的 scroll 会冒泡到 window，直接忽略，避免每次滚动都读布局
window.addEventListener('scroll', (e) => {
  const t = e.target;
  if (t && t !== document && t !== document.documentElement && t !== document.body) return;
  lockOuterScroll();
}, { passive: true });
if (window.visualViewport) window.visualViewport.addEventListener('scroll', lockOuterScroll, { passive: true });
window.addEventListener('focusin', () => { requestAnimationFrame(lockOuterScroll); }, true);

// 贴底滚动：AI 建议条 / 输入区 / 图片加载导致消息区高度变化时，仍保持看到最新消息；用户上滑查看历史时不打扰
let stickBottom = true;
let lastRenderedJid = '';
let lastRenderedLastId = '';
let scrollBottomRaf = 0;
let jumpingBottom = false;
const SCROLL_BOTTOM_SHOW_PX = 160; // 距底部超过该距离才显示「回到底部」按钮

function scrollBottomDistance(box) {
  const el = box || $('#messages');
  if (!el) return 0;
  return Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);
}
// 程序化贴底用瞬时滚动，避免 smooth 中间态让按钮/贴底状态抖动
function pinToBottom(box) {
  const el = box || $('#messages');
  if (!el) return;
  const prev = el.style.scrollBehavior;
  el.style.scrollBehavior = 'auto';
  el.scrollTop = el.scrollHeight;
  el.style.scrollBehavior = prev;
}
function resetScrollBottomBtn() {
  lastScrollBtnKey = '';
  const btn = $('#btnScrollBottom');
  if (btn) btn.classList.add('hidden');
  const topBtn = $('#btnScrollTop');
  if (topBtn) topBtn.classList.add('hidden');
  const cnt = $('#scrollBottomCount');
  if (cnt) { cnt.textContent = ''; cnt.classList.add('hidden'); }
}
// 聊天顶部悬浮日期条：滚动时显示当前看到的那一天，不用再往上翻日期分隔
let lastFloatDateKey = '';
function hideChatDateFloat() {
  const el = $('#chatDateFloat');
  if (el && !el.classList.contains('hidden')) el.classList.add('hidden');
  lastFloatDateKey = '';
}
function updateChatDateFloat() {
  const box = $('#messages');
  const el = $('#chatDateFloat');
  const lbl = $('#chatDateFloatLabel');
  if (!box || !el || !lbl) return;
  const days = box.querySelectorAll('.msg-day');
  const show = days.length > 0 && box.scrollTop > 12 && !!state.currentJid;
  if (!show) { hideChatDateFloat(); return; }
  // 二分查找当前位于悬浮条下方（顶部阈值内）的最后一天，避免长会话逐条读取布局
  const boxTop = box.getBoundingClientRect().top;
  const threshold = boxTop + 38;
  let lo = 0, hi = days.length - 1, idx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (days[mid].getBoundingClientRect().top <= threshold) { idx = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  const active = days[idx];
  const label = active?.dataset.dayLabel || active?.textContent?.trim() || '';
  if (!label) { hideChatDateFloat(); return; }
  const key = `${label}|${state.currentJid}`;
  if (key === lastFloatDateKey) return;
  lastFloatDateKey = key;
  if (lbl.textContent !== label) lbl.textContent = label;
  el.classList.remove('hidden');
}
let lastScrollBtnKey = '';
function updateScrollBottomBtn() {
  const box = $('#messages');
  const btn = $('#btnScrollBottom');
  if (!box || !btn) return;
  const dist = scrollBottomDistance(box);
  const canScroll = box.scrollHeight > box.clientHeight + 80;
  const show = dist > SCROLL_BOTTOM_SHOW_PX && canScroll;
  const showTop = canScroll && box.scrollTop > 260;
  if (!show) state.scrollUnread = 0;
  const n = Math.max(0, Number(state.scrollUnread) || 0);
  // 滚动每帧都会调用：只有显示状态/未读数/上下按钮状态/容器高度真正变化时才碰 DOM，避免每帧写 class/title 触发重绘
  const uiKey = `${show ? 1 : 0}|${showTop ? 1 : 0}|${n}|${box.clientHeight}`;
  if (uiKey === lastScrollBtnKey) return;
  lastScrollBtnKey = uiKey;
  if (!show) btn.classList.add('hidden');
  else btn.classList.remove('hidden');
  const topBtn = $('#btnScrollTop');
  if (topBtn) { if (showTop) topBtn.classList.remove('hidden'); else topBtn.classList.add('hidden'); }
  const cnt = $('#scrollBottomCount');
  if (cnt) {
    if (show && n > 0) { const nt = n > 99 ? '99+' : String(n); if (cnt.textContent !== nt) cnt.textContent = nt; cnt.classList.remove('hidden'); }
    else { if (cnt.textContent) cnt.textContent = ''; cnt.classList.add('hidden'); }
  }
  btn.title = n > 0 ? `${n} 条新消息，点击回到底部` : '回到最新消息';
  btn.setAttribute('aria-label', n > 0 ? `回到底部，有 ${n} 条新消息` : '回到最底部');
}
function jumpToBottom() {
  const box = $('#messages');
  if (!box) return;
  // 瞬时跳到底部：去掉长距离平滑滚动动画，点击即到位，避免滚动过程占用主线程
  jumpingBottom = false;
  stickBottom = true;
  state.scrollUnread = 0;
  pinToBottom(box);
  updateScrollBottomBtn();
  updateChatDateFloat();
}
function jumpToTop() {
  const box = $('#messages');
  if (!box) return;
  // 瞬时回到顶部（长会话平滑滚动要 1 秒以上，改成 0ms 直达）
  jumpingBottom = false;
  stickBottom = false;
  state.scrollUnread = 0;
  state.suppressOlderAutoUntil = Date.now() + 1500; // 点击“回到顶部”只回到当前窗口顶部，不立刻触发自动拉取历史
  box.scrollTop = 0;
  updateScrollBottomBtn();
  updateChatDateFloat();
}
(function initStickBottom() {
  const box = $('#messages');
  if (!box) return;
  box.addEventListener('scroll', () => {
    // 滚动事件可能一帧触发多次：合并到下一帧只读一次布局、只更新一次按钮
    if (scrollBottomRaf) return;
    scrollBottomRaf = requestAnimationFrame(() => {
      scrollBottomRaf = 0;
      const dist = scrollBottomDistance(box);
      if (jumpingBottom) {
        if (dist <= 2) { jumpingBottom = false; stickBottom = true; state.scrollUnread = 0; }
        updateScrollBottomBtn();
        updateChatDateFloat();
        return;
      }
      stickBottom = dist < 140;
      if (stickBottom) state.scrollUnread = 0;
      updateScrollBottomBtn();
      updateChatDateFloat();
      // 类 WhatsApp 网页版：滑到顶部时按需加载更早记录（本地优先，本地翻完才向手机请求；带冷却避免抖动）
      if (box.scrollTop <= 4 && state.currentJid && box.scrollHeight > box.clientHeight + 80 && !state.olderHistoryLoading) {
        loadOlderHistory(true);
      }
    });
  }, { passive: true });
  $('#btnScrollBottom')?.addEventListener('click', jumpToBottom);
  $('#btnScrollTop')?.addEventListener('click', jumpToTop);
  $('#btnOlderHistory')?.addEventListener('click', () => loadOlderHistory(false));
  if (window.ResizeObserver) {
    new ResizeObserver(() => {
      if (stickBottom) pinToBottom(box);
      updateScrollBottomBtn();
      updateChatDateFloat();
    }).observe(box);
  }
})();

let fastPollTimer = null;
function fastPollThread(ms = 15000) {
  clearInterval(fastPollTimer);
  const started = Date.now();
  fastPollTimer = setInterval(() => {
    if (Date.now() - started > ms || !state.currentJid) { clearInterval(fastPollTimer); fastPollTimer = null; return; }
    if (document.hidden) return;
    loadThread(false);
  }, 1200);
}

// 历史图片/文件改为单条点击按需加载（类 WhatsApp 网页版）：打开会话不再自动向手机批量拉取

async function loadThread(force = false, jidArg = null, seqArg = null) {
  const jid = jidArg || state.currentJid;
  if (!jid) return;
  if (seqArg && seqArg !== state.threadSeq) return;
  // 只在“同一个会话已有请求在途”时去重；切换到别的会话不能被上一个会话的请求卡住
  if (state.threadBusy && state.threadBusyJid === jid && !force) return;
  const reqId = ++state.threadReqId;
  state.threadBusy = true;
  state.threadBusyId = reqId;
  state.threadBusyJid = jid;
  try {
    const etag = force ? '' : (state.currentJid === jid ? state.threadEtag : '');
    const data = await fetchThreadOnce(jid, etag);
    if (state.currentJid !== jid || reqId !== state.threadReqId) return;
    if (data.__notModified) return;
    if (data.etag) state.threadEtag = data.etag;
    state.threadLoading = false;
    state.contact = data.contact;
    const fetched = data.messages || [];
    // 如果用户已经按需加载过更早记录，刷新时保留本地更早窗口，避免新消息一来自动缩回最近 300 条
    const prevMsgs = state.currentJid === jid ? state.messages : [];
    if (prevMsgs.length && fetched.length) {
      const firstF = fetched[0];
      const older = prevMsgs.filter((m) => m && (m.ts < firstF.ts || (m.ts === firstF.ts && (Number(m._rid) || 0) < (Number(firstF._rid) || 0))));
      if (older.length) {
        const seen = new Set(fetched.map((m) => m.id));
        state.messages = [...older.filter((m) => !seen.has(m.id)), ...fetched].sort((a, b) => (a.ts - b.ts) || ((Number(a._rid) || 0) - (Number(b._rid) || 0)));
      } else state.messages = fetched;
    } else state.messages = fetched;
    state.events = data.events || [];
    state.starred = data.starred || [];
    state.pinned = data.pinned || [];
    state.customerDocs = data.docs || [];
    const c = state.contact;
    const msig = state.messages.map((m) => `${m.id}:${m.ack || 0}:${m.ack_ts || 0}:${(m.translated || '').length}:${m.media || ''}:${(m.meta || '').length}:${m.reaction || ''}:${m.starred ? 1 : 0}:${m.pinned ? 1 : 0}:${m.deleted ? 1 : 0}:${m.reply_to || ''}`).join('|');
    const dcsig = (state.customerDocs || []).map((d) => `${d.id}:${d.status}:${d.updated_ts}:${d.total}`).join(',');
    const psig = `${state.hideCountry ? 1 : 0}|${c.code}|${c.name}|${c.first_name}|${c.last_name}|${c.saved}|${c.wa_saved}|${c.wa_confirmed}|${c.auto_translate}|${c.stage}|${c.deal_value}|${c.note}|${c.note_manual}|${c.tags}|${c.follow_up_at}|${c.follow_up_note}|${c.country}|${c.country_code}|${c.tz}|${c.summary}|${c.score}|${c.grade}|${c.grade_manual}|${c.status}|${c.needs_human}|${c.lang}|${c.last_ts}|${c.bot_turns}|${c.ai_followups}|${c.ai_next_followup_at}|${c.ai_followup_on ?? 0}|${c.ai_followup_done || 0}|${c.ai_followup_hold || 0}|${c.ai_followup_hold_reason || ''}|${c.source_ad}|${c.lost_reason || ''}|${c.profile_ts || 0}|${c.slots ? JSON.stringify(c.slots) : ''}|${(state.events[0] || {}).id || ''}|${state.starred.length}|${aiGlobalOn() ? 1 : 0}|${followupGlobalOn() ? 1 : 0}|${dcsig}`;
    const msgChanged = msig !== state.threadMsgSig;
    const infoChanged = psig !== state.infoSig;
    state.threadMsgSig = msig;
    state.threadSig = `${msig}|${c.status}|${c.grade}|${c.grade_manual}|${c.needs_human}`;
    // 同步写入内存缓存（最多 12 个会话，省内存）；再切回来瞬时显示
    state.threadCache.delete(jid);
    state.threadCache.set(jid, {
      contact: c, messages: state.messages, events: state.events, starred: state.starred, pinned: state.pinned, docs: state.customerDocs,
      etag: state.threadEtag, threadMsgSig: msig, infoSig: infoChanged ? state.infoSig : psig, ts: Date.now(),
    });
    trimThreadCache(jid);
    schedulePersistThread(jid);
    if (state.currentJid === jid) renderOlderHistoryBtn();
    renderChatHeader();
    if (infoChanged) {
      // 正在资料面板里输入（含刚失焦但未保存的编辑）时不要重绘，避免打断输入/覆盖未保存内容
      const ae = document.activeElement;
      const focusInPanel = ae && $('#infoPanel')?.contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName);
      const busy = !force && (state.infoDirty || focusInPanel);
      if (!busy) { state.infoSig = psig; renderInfoPanel(); }
    }
    const entAfter = state.threadCache.get(jid);
    if (entAfter) entAfter.infoSig = state.infoSig;
    if (msgChanged) {
      renderMessages();
      renderPinBar();
    } else if (force) {
      renderMessages();
      renderPinBar();
    }
    // 同步当前客户到左侧列表（不重新请求联系人接口，避免每次切客户多打一次接口）
    const idx = state.contacts.findIndex((x) => x.jid === jid);
    if (idx >= 0) {
      const old = state.contacts[idx];
      if (old.last_ts !== c.last_ts || old.name !== c.name || old.grade !== c.grade || old.grade_manual !== c.grade_manual || old.status !== c.status || old.unread !== c.unread || old.stage !== c.stage || old.saved !== c.saved || old.wa_saved !== c.wa_saved || old.wa_confirmed !== c.wa_confirmed || old.tags !== c.tags || old.code !== c.code || old.auto_translate !== c.auto_translate) {
        state.contacts[idx] = { ...old, name: c.name, grade: c.grade, grade_manual: c.grade_manual, status: c.status, stage: c.stage, last_ts: c.last_ts, unread: c.unread, code: c.code, saved: c.saved, wa_saved: c.wa_saved, wa_confirmed: c.wa_confirmed, tags: c.tags, auto_translate: c.auto_translate };
        renderContacts();
        scheduleSaveContactsCache();
      }
    }
  } catch (e) {
    if (e.message !== '未登录') console.warn(e);
  } finally {
    if (state.threadBusyId === reqId) { state.threadBusy = false; state.threadBusyId = 0; state.threadBusyJid = ''; }
  }
}

function renderChatHeader() {
  const c = state.contact;
  if (!c) return;
  renderAddContactBar();
  const lt = localTimeStr(c.tz);
  const ct = countryLabel(c);
  const parts = [];
  if (c.code) parts.push(c.code);
  if (ct) parts.push(ct);
  if (lt) parts.push(`当地 ${lt}`);
  if (c.phone) parts.push(fmtPhone(c.phone));
  parts.push(STAGE_LABEL[c.stage || 'new'] || '新询盘');
  parts.push(statusLabel(c));
  if (isWaAdded(c)) parts.push('已添加联系人');
  parts.push(`AI 已回 ${c.bot_turns || 0} 轮`);
  if (c.last_ts) parts.push('最近 ' + fmtTime(c.last_ts));
  const sub = parts.filter(Boolean).join(' · ');
  const hsig = `${state.hideCountry ? 1 : 0}|${c.jid}|${c.name}|${c.first_name}|${c.last_name}|${c.phone}|${c.country}|${c.country_code}|${c.tz}|${c.code}|${c.grade}|${c.grade_manual}|${c.stage}|${c.status}|${c.bot_turns}|${c.last_ts}|${c.saved}|${c.wa_saved}|${c.wa_confirmed}|${c.source_ad}|${c.ai_followup_on ?? 0}|${c.ai_followup_done || 0}|${c.ai_followup_hold || 0}|${c.ai_followup_hold_reason || ''}|${aiGlobalOn() ? 1 : 0}|${followupGlobalOn() ? 1 : 0}`;
  salesCue(c);
  if (hsig === state.headerSig) return;
  state.headerSig = hsig;
  const av = $('#chatAvatar');
  const avSig = `${c.jid}|${displayName(c)}|${c.code || ''}`;
  if (av && state.avatarSig !== avSig) { state.avatarSig = avSig; av.innerHTML = avatarHtml(c, 'lg'); }
  $('#chatName').textContent = displayName(c);
  const b = $('#chatBadge');
  if (b && b.tagName === 'SELECT') {
    b.dataset.gradeJid = c.jid;
    b.innerHTML = gradeOptionsHtml(c.grade || '');
    b.value = c.grade || '';
    b.className = `grade-ctl ${gradeColorClass(c.grade)}`;
    const wrap = $('#chatGradeWrap');
    if (wrap) wrap.title = c.grade_manual ? '客户等级：人工设置（AI 不自动覆盖），点击可更改' : '点击手动更改客户等级 A/B/C';
  } else if (b) {
    b.className = 'badge ' + (c.grade || '');
    b.textContent = c.grade ? `${c.grade} 类` : '';
    b.style.display = c.grade ? 'inline-block' : 'none';
  }
  $('#chatSub').textContent = sub;
  const gAi = aiGlobalOn();
  const aiOn = effectiveAiOn(c);
  $('#btnTakeover')?.classList.toggle('hidden', !aiOn);
  $('#btnResume')?.classList.toggle('hidden', !gAi || aiOn);
  const fbtn = $('#btnFollowToggle');
  if (fbtn) {
    const gFollow = followupGlobalOn();
    const rawOn = Number(c.ai_followup_on ?? 0) === 1;
    const on = effectiveFollowupOn(c);
    const done = Number(c.ai_followup_done || 0) === 1;
    fbtn.textContent = done ? '沉默跟进: 已满' : (on ? '沉默跟进: 开' : '沉默跟进: 关');
    fbtn.classList.toggle('primary-ghost', on && !done);
    fbtn.classList.toggle('off', !on || done);
    fbtn.disabled = done || !gAi || !gFollow || c.status !== 'ai';
    fbtn.title = done
      ? '该客户累计自动跟进已达设置上限，永久不再自动沉默跟进（客户来消息时 AI 仍正常回复）'
      : !gAi ? 'AI 接待总开关已关闭，所有对话的 AI 接待和沉默跟进均为关；只有之后的新对话才默认开启'
      : !gFollow ? '沉默跟进总开关已关闭，所有对话均为关；请先到设置中打开总开关'
      : c.status !== 'ai' ? '当前 AI 接待为关，沉默跟进不生效；请先点「交还 AI」'
      : (rawOn ? '点击关闭该客户的自动沉默跟进开关' : '点击开启该客户的自动沉默跟进开关');
  }
}

// 对话页默认提示：未保存为联系人的会话显示「添加到 WhatsApp 联系人？」；点一下直接添加并自动沿用 WhatsApp 昵称
function renderAddContactBar() {
  const bar = $('#addContactBar');
  if (!bar) return;
  const c = state.contact;
  const show = !!(c && c.jid && !isWaAdded(c) && !state.threadLoading && !state.addPromptDismissed.has(c.jid));
  const sig = `${c?.jid || ''}|${show ? 1 : 0}|${c?.wa_saved || 0}|${c?.wa_confirmed || 0}|${c?.name || ''}|${c?.phone || ''}|${c?.code || ''}|${c?.country || ''}`;
  if (sig === state.addBarSig) return;
  state.addBarSig = sig;
  if (!show) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
  const nm = displayName(c);
  const phone = c.phone ? fmtPhone(c.phone) : '';
  const sub = hasRealName(c)
    ? `将直接添加到 WhatsApp 联系人（同网页版，立即生效）：${nm}${phone ? ' · ' + phone : ''}`
    : `WhatsApp 暂未公开昵称，将先用手机号 ${phone || '号码'} 添加为联系人；之后拿到昵称会自动更新`;
  bar.innerHTML = `
    <div class="add-contact-ic">👤</div>
    <div class="add-contact-txt">
      <div class="add-contact-title">是否添加此联系人？</div>
      <div class="add-contact-sub">${esc(sub)}</div>
    </div>
    <div class="add-contact-actions">
      <button type="button" class="btn sm primary" id="btnQuickAddContact">添加联系人</button>
      <button type="button" class="btn sm" id="btnDismissAddContact">暂不添加</button>
    </div>`;
  bar.classList.remove('hidden');
  $('#btnQuickAddContact')?.addEventListener('click', () => quickAddContact(c.jid));
  $('#btnDismissAddContact')?.addEventListener('click', () => {
    state.addPromptDismissed.add(c.jid);
    state.addBarSig = '';
    renderAddContactBar();
  });
}

function mergeContactUpdate(jid, contact, events) {
  const base = state.contacts.find((x) => x.jid === jid) || state.customers.find((x) => x.jid === jid) || {};
  const c = { ...base, ...(contact || {}) };
  const mergeList = (arr) => { const i = arr.findIndex((x) => x.jid === jid); if (i >= 0) arr[i] = { ...arr[i], ...c }; };
  mergeList(state.contacts); mergeList(state.customers);
  const tc = state.threadCache.get(jid);
  if (tc) { tc.contact = { ...(tc.contact || {}), ...c }; tc.etag = ''; tc.infoSig = ''; }
  if (state.currentJid === jid) {
    state.contact = { ...(state.contact || {}), ...c };
    if (events) state.events = events;
    state.threadEtag = '';
    state.headerSig = '';
    state.infoSig = '';
    state.addBarSig = '';
    state.threadSig = '';
    renderChatHeader();
    renderAddContactBar();
    if (state.infoOpen) renderInfoPanel();
  }
  renderContacts();
  state.customersSig = '';
  if (state.view === 'customers') renderCustomers();
  scheduleSaveContactsCache();
  return c;
}

let quickAdding = false;
async function quickAddContact(jid) {
  if (quickAdding) return;
  quickAdding = true;
  const btn = $('#btnQuickAddContact');
  if (btn) { btn.disabled = true; btn.textContent = '写入中…'; }
  try {
    const r = await api(`/api/contacts/${encodeURIComponent(jid)}/add`, { method: 'POST', body: {} });
    const c = mergeContactUpdate(jid, r.contact, r.events);
    const nm = displayName(c);
    if (r.waSaved) toast(`已添加联系人：${nm}`, 3600);
    else toast(`已保存到客户库，但添加 WhatsApp 联系人失败：${r.waError || '请检查 WhatsApp 连接'}`, 5200);
    setTimeout(() => { if (!state.contactsBusy) loadContacts(true); }, 400);
    if (state.view === 'customers') { state.customersEtag = ''; loadCustomers(); }
    // 昵称异步补全后自动刷新页面显示（无需手动刷新）
    for (const delay of [3500, 8000, 16000]) {
      setTimeout(() => { if (state.currentJid === jid) loadThread(false); }, delay);
    }
  } catch (e) {
    toast(e.message || '添加联系人失败');
    state.addBarSig = '';
    renderAddContactBar();
  } finally {
    quickAdding = false;
    if (btn) { btn.disabled = false; btn.textContent = '添加联系人'; }
  }
}

function parseAd(c, messages) {
  if (c?.source_ad) {
    try {
      const j = JSON.parse(c.source_ad);
      if (j && typeof j === 'object' && (j.title || j.body || j.sourceUrl || j.ctwaClid)) return j;
    } catch {}
    return { title: String(c.source_ad).slice(0, 200), body: '', sourceUrl: '' };
  }
  for (const m of messages || []) {
    if (!m.meta || m.meta === 'orig') continue;
    try {
      const j = JSON.parse(m.meta);
      if (j && typeof j === 'object' && (j.title || j.body || j.sourceUrl || j.ctwaClid)) return j;
    } catch {}
  }
  return null;
}
function safeUrl(u) {
  const s = String(u || '').trim();
  return /^https?:\/\//i.test(s) ? s : '';
}
function adCardHtml(ad) {
  if (!ad) return '';
  const url = safeUrl(ad.sourceUrl);
  const title = ad.title || (ad.ctwaClid ? 'Facebook / Instagram 广告' : '广告来源');
  return `<div class="ad-card">
    <div class="ad-icon">📣</div>
    <div class="ad-main">
      <div class="ad-title">${esc(title)}</div>
      ${ad.body ? `<div class="ad-body">${esc(ad.body)}</div>` : ''}
      <div class="ad-foot"><span>来自 Meta 广告 · 点击广告直接发起 WhatsApp 对话</span>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">查看广告详情 ↗</a>` : ''}</div>
    </div>
  </div>`;
}

function followupInfoText(c) {
  let s = `${c.ai_followups || 0} 次`;
  if (!followupGlobalOn()) return s + ' · 总开关已关闭（所有对话均为关）';
  if (Number(c.ai_followup_done || 0) === 1) return s + ' · 已达上限（永久停止）';
  if (!aiGlobalOn()) return s + ' · AI 接待总开关已关闭';
  if (c.status !== 'ai') return s + ' · AI 接待关（人工跟进）';
  if (Number(c.ai_followup_on ?? 0) !== 1) return s + ' · 单客开关已关闭';
  if (c.ai_followup_hold) {
    const reason = { future_appointment: '客户约定以后再聊', customer_stop: '客户明确拒绝', human_takeover: '人工接管中', no_new_value:'无新增信息，等客户来信', unsafe_followup:'内容待人工复核' }[c.ai_followup_hold_reason] || '等待中';
    return `${s} · 已暂停（${reason}）`;
  }
  if (c.ai_next_followup_at) s += ' · 下次 ' + fmtTime(c.ai_next_followup_at);
  return s;
}
function renderInfoPanel() {
  const panel = $('#infoPanel');
  panel.classList.toggle('hidden', !state.infoOpen);
  if (!state.infoOpen || !state.contact) { state.infoRenderSig = ''; return; }
  const c = state.contact;
  const s = c.slots || {};
  const ad = parseAd(c, state.messages);
  const adTitle = ad ? (ad.title || 'Facebook 广告') : '';
  // 数据没变化就跳过整块 DOM 重建（SSE 高频推送/轮询时省掉大量重排）
  const renderSig = JSON.stringify([
    state.hideCountry ? 1 : 0,
    c.jid, state.infoTab, c.code, c.name, c.first_name, c.last_name, c.saved, c.wa_saved, c.wa_confirmed, c.auto_translate,
    c.stage, c.deal_value, c.note, c.note_manual, c.tags, c.follow_up_at, c.follow_up_note, c.country, c.country_code, c.tz,
    c.summary, c.score, c.grade, c.grade_manual, c.status, c.needs_human, c.lang, c.last_ts, c.bot_turns, c.ai_followups, c.ai_next_followup_at, c.ai_followup_on ?? 0, c.ai_followup_done || 0, c.ai_followup_hold || 0, c.ai_followup_hold_reason || '',
    aiGlobalOn() ? 1 : 0, followupGlobalOn() ? 1 : 0,
    c.lost_reason || '', c.lost_ts || 0, c.profile_ts || 0,
    c.phone, s, (state.events || []).length, (state.events || [])[0]?.id || '', (state.events || []).map((ev) => `${ev.id}:${ev.ts}`).slice(0, 3).join(','),
    (state.starred || []).map((m) => m.id).join(','),
    (state.customerDocs || []).map((d) => `${d.id}:${d.status}:${d.updated_ts}:${d.total}`).join(','), adTitle,
  ]);
  if (renderSig === state.infoRenderSig) return;
  state.infoRenderSig = renderSig;
  const lt = localTimeStr(c.tz);
  const EV_LABEL = { note: '备注', followup: '跟进', call: '沟通', status: '状态', grade: '等级', stage: '阶段', ai: 'AI 判定', handoff: '转人工', system: '系统' };
  const eventsHtml = (state.events || []).length
    ? state.events.map((ev) => `<div class="ev"><span class="ev-ic ev-${esc(ev.type)}">${EV_LABEL[ev.type] || '记录'}</span><span class="ev-t">${fmtDateTime(ev.ts)}</span><span class="ev-c">${esc(ev.content)}</span></div>`).join('')
    : '<div class="muted sm">暂无跟进记录</div>';
  const cc = countryChip(c);
  const langText = langLabel(c);
  const roleText = knownRole(s);
  const timelineText = knownTimeline(s);
  const marketText = knownVal(s.market);
  const productText = knownVal(s.product);
  const qtyNum = Number(s.qty_num) > 0 ? Number(s.qty_num) : 0;
  const kv = (k, v, raw = false) => `<span class="kv"><span class="k">${k}</span><span class="v">${raw ? (v || '—') : esc(v || '—')}</span></span>`;
  const stage = c.stage || 'new';
  // 只展示已确认的客户画像字段：AI 尚未问到的槽位（unknown/空）直接省略，不显示“未知”或一排“-”
  const profileKvs = [];
  if (roleText) profileKvs.push(kv('身份', roleText));
  if (marketText) profileKvs.push(kv('自述市场', marketText));
  if (productText) profileKvs.push(kv('品类', productText));
  if (qtyNum) profileKvs.push(kv('采购量', qtyNum + ' pcs'));
  if (typeof s.custom === 'boolean') profileKvs.push(kv('定制', s.custom ? '要定制' : '不要定制'));
  if (timelineText) profileKvs.push(kv('要货时间', timelineText));
  if (typeof s.business === 'boolean') profileKvs.push(kv('有店/公司', s.business ? '是' : '否'));
  if (adTitle) profileKvs.push(kv('广告来源', adTitle));
  const profileExtraHtml = profileKvs.length
    ? profileKvs.join('')
    : '<span class="kv kv-empty">AI 会在对话中逐步补齐客户画像（身份、市场、品类、采购量等）</span>';
  const starredHtml = (state.starred || []).length
    ? state.starred.slice(0, 30).map((m) => `<button class="star-item" data-jump="${esc(m.id)}"><span class="star-txt">${esc(String(m.text || m.translated || '[' + m.type + ']').slice(0, 90))}</span><span class="star-t">${fmtTime(m.ts)}</span></button>`).join('')
    : '<div class="muted sm">暂无星标消息（消息菜单里可加星标）</div>';
  const autoOn = c.auto_translate !== 0;

  const hero = `<div class="info-hero">
    ${avatarHtml(c, 'xl clickable')}
    <div class="info-hero-txt">
      <div class="info-hero-name">${esc(displayName(c))}</div>
      <div class="info-hero-sub">${codeChip(c)} ${cc || ''} ${waStatusHtml(c)}</div>
      <div class="info-hero-sub">${esc(STAGE_LABEL[stage] || '新询盘')} · ${esc(statusLabel(c))}</div>
      <div class="info-hero-actions">
        <label class="info-grade-edit" title="${c.grade_manual ? '人工锁定等级，AI 不会自动覆盖；点击可更改' : '手动更改客户等级 A/B/C；选未评恢复 AI 自动评级'}">
          <span class="muted sm">等级</span>
          <span class="grade-pick"><select id="infoGradeSelect" class="grade-ctl ${gradeColorClass(c.grade)}" data-grade-jid="${esc(c.jid)}" aria-label="手动更改客户等级">${gradeOptionsHtml(c.grade || '')}</select></span>
          <span class="grade-manual ${c.grade_manual ? '' : 'hidden'}" data-grade-manual="${esc(c.jid)}">人工锁定</span>
        </label>
        ${isWaAdded(c) ? '' : `<button class="btn sm primary" id="infoAddContact">＋ 添加联系人</button>`}
      </div>
    </div>
  </div>`;

  const infoTabHtml = `
    <div class="info-summary"><span class="k">AI 画像 / 跟进摘要${c.profile_ts ? ' · 更新于 ' + esc(fmtDateTime(c.profile_ts)) : ''}</span>${esc(c.summary || '（AI 尚未总结，交给 AI 聊几轮会自动生成）')}</div>
    ${tagsOf(c).length ? `<div class="info-tags-row">${tagsOf(c).map((t) => `<button type="button" class="mini-tag info-tag-btn" data-tagfilter="${esc(t)}" title="点击按该标签筛选客户">${esc(t)}</button>`).join(' ')}</div>` : ''}
    ${(c.note || can('chat')) ? `<div class="wb-note-card">
      <div class="wb-note-title"><span>客户备注（业务员跟进）</span><span>${c.note ? (c.note_manual ? '人工备注' : 'AI 备注') : '快速记录'}</span></div>
      <textarea id="wbQuickNote" maxlength="1500" ${can('chat') ? '' : 'disabled'} placeholder="客户背景、偏好款式、预算、报价要点、注意事项…">${esc(c.note || '')}</textarea>
      <div class="wb-note-foot"><span id="wbQuickNoteMsg" class="muted">保存后同步到客户列表，人工保存后 AI 不再覆盖</span><span class="wb-note-acts">${can('chat') ? `<button type="button" id="wbQuickNoteAI" class="wb-note-ai" title="读取该客户全部来回对话，让 AI 提炼重点并一键生成备注">✨ 提炼对话重点</button><button type="button" id="wbQuickNoteSave" class="wb-note-save">保存备注</button>` : ''}</span></div>
    </div>` : ''}
    ${ad ? `<div class="info-sec">客户来源广告</div>${adCardHtml(ad)}` : ''}

    <div class="info-sec">会话与设置</div>
    <div class="conv-card">
      ${cc ? `<div class="conv-row"><span class="conv-k">国家 / 地区</span><span>${cc}</span></div>` : ''}
      ${lt ? `<div class="conv-row"><span class="conv-k">客户当地时间</span><span><b>${lt}</b>${c.tz ? ` <span class="muted sm">${esc(c.tz)}</span>` : ''}</span></div>` : ''}
      <div class="conv-row"><span class="conv-k">自动翻译</span>
        <label class="switch sm"><input type="checkbox" id="autoTrans" ${autoOn ? 'checked' : ''}><i></i></label>
      </div>
      <div class="muted sm">开启后：客户新消息自动翻译成中文；关闭后仅在你点击气泡「立即翻译」时才翻译。你发送的消息默认自动翻译成客户语言（翻译失败或异常会拦截，绝不直出中文）；只有点「直接发送」才原样发送原文。</div>
      <div class="conv-row"><span class="conv-k">发送设置</span><span class="muted sm">Enter = 翻译后发送 · Shift+Enter 换行 · 要原样发中文请点「直接发送」</span></div>
    </div>

    <div class="info-sec">客户档案</div>
    <div class="info-grid">
      ${kv('客户编号', c.code)}
      ${c.last_ts ? kv('最近联系', fmtDateTime(c.last_ts)) : ''}
      ${c.follow_up_at ? kv('下次跟进', fmtDateTime(c.follow_up_at) + (c.follow_up_note ? ' · ' + c.follow_up_note : '')) : ''}
      ${tagsOf(c).length ? `<span class="kv"><span class="k">标签</span><span class="v">${tagsOf(c).map((t) => `<span class="mini-tag">${esc(t)}</span>`).join(' ')}</span></span>` : ''}
      <span class="kv"><span class="k">等级</span><span class="v" id="infoGradeText">${c.grade ? `${c.grade} 类${c.grade_manual ? '（人工锁定）' : '（AI 自动）'}` : '待评级（AI 自动）'}</span></span>
      ${kv('分数', String(c.score ?? 0))}
      ${kv('阶段', STAGE_LABEL[stage] || '新询盘')}
      ${stage === 'lost' ? kv('输单原因', c.lost_reason || '待补充') : ''}
      ${Number(c.deal_value) > 0 ? kv('意向金额', '$' + Number(c.deal_value).toLocaleString('en-US')) : ''}
      ${c.phone ? kv('手机号', fmtPhone(c.phone)) : ''}
      ${langText ? kv('语言', langText) : ''}
      ${profileExtraHtml}
      ${kv('AI 已回', `${c.bot_turns || 0} 轮`)}
      ${kv('AI 自动跟进', followupInfoText(c))}
    </div>

    <div class="info-sec">已加星标消息</div>
    <div class="star-list">${starredHtml}</div>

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

  const TAGS_PRESET = ['重点客户', '高意向', '待报价', '已报价', '要样品', '价格敏感', '大客户', '老客户', '已成交', '无效'];
  const profileTabHtml = `
    <div class="info-sec">联系人资料 <span class="muted sm">名字优先显示昵称；无昵称显示手机号</span></div>
    <div class="pf-grid2">
      <label class="pf-row col"><span>名字 First</span><input id="pfFirstName" maxlength="40" placeholder="如 Rubina" value="${esc(c.first_name || '')}"></label>
      <label class="pf-row col"><span>姓氏 Last</span><input id="pfLastName" maxlength="40" placeholder="如 Nazir" value="${esc(c.last_name || '')}"></label>
    </div>
    <label class="pf-row"><span>昵称</span><input id="pfName" maxlength="80" placeholder="WhatsApp 昵称或自定义称呼" value="${esc(hasRealName(c) ? c.name : '')}"></label>
    <div class="pf-top-actions">
      <button class="btn sm ${isWaAdded(c) ? 'primary-ghost' : 'primary'}" id="pfAddContact">${isWaAdded(c) ? '✓ 已添加联系人（编辑）' : '＋ 添加联系人'}</button>
      ${isWaAdded(c) ? `<button class="btn sm" id="pfSyncWa" title="用当前昵称更新 WhatsApp 联系人">更新联系人资料</button>` : ''}
      ${c.phone ? `<span class="muted sm">${esc(fmtPhone(c.phone))}</span>` : ''}
    </div>

    <div class="info-sec">销售跟进</div>
    <div class="pf-grid2">
      <label class="pf-row col"><span>销售阶段</span>
        <select id="pfStage">${STAGE_ORDER.map((k) => `<option value="${k}" ${stage === k ? 'selected' : ''}>${STAGE_LABEL[k]}</option>`).join('')}</select>
      </label>
      <label class="pf-row col"><span>意向金额（USD）</span><input id="pfDeal" type="number" min="0" step="any" value="${Number(c.deal_value) || 0}"></label>
    </div>
    <label class="pf-row col ${stage === 'lost' ? '' : 'hidden'}" id="pfLostRow"><span>输单原因 <span class="muted sm">阶段选「已流失」时填写，用于商机漏斗统计</span></span>
      <select id="pfLostReason"><option value="">请选择（未填写）</option>${LOST_REASONS.map((r) => `<option value="${esc(r)}" ${c.lost_reason === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select>
    </label>
    <label class="pf-row"><span>标签</span><input id="pfTags" maxlength="200" placeholder="多个标签用逗号分隔" value="${esc(c.tags || '')}"></label>
    <div class="pf-tag-presets">${TAGS_PRESET.map((t) => `<button type="button" class="mini-tag pf-tag-btn" data-tag="${esc(t)}">+ ${esc(t)}</button>`).join('')}</div>
    <div class="pf-row col">
      <span class="pf-note-head"><span>客户备注 <span class="muted sm">${c.note_manual ? '人工编辑，AI 不再覆盖' : '由 AI 自动维护，手动修改后锁定'}</span></span>${can('chat') ? `<button type="button" class="btn sm pf-note-ai" id="pfNoteAI" title="读取该客户全部来回对话，提炼重点并生成备注">✨ 提炼对话重点</button>` : ''}</span>
      <textarea id="pfNote" rows="4" maxlength="1500" placeholder="客户背景、需求细节、报价记录、注意事项…">${esc(c.note || '')}</textarea>
    </div>
    <label class="pf-row"><span>下次跟进</span><input id="pfFollowAt" type="datetime-local" value="${toLocalInput(c.follow_up_at)}"></label>
    <div class="pf-quick">
      <button class="btn sm" id="fuTom">明天上午</button>
      <button class="btn sm" id="fu3d">3 天后</button>
      <button class="btn sm" id="fuClear">清除跟进</button>
    </div>
    <label class="pf-row"><span>跟进事项</span><input id="pfFollowNote" maxlength="300" placeholder="如：发报价 / 确认 logo 稿" value="${esc(c.follow_up_note || '')}"></label>
    <div class="pf-actions"><button class="btn primary wide" id="pfSave">保存客户资料</button></div>
    <div class="muted sm pf-tip">保存后立即生效；把客户「交还 AI」后，AI 会根据对话自动更新阶段、备注、意向金额和标签。</div>
  `;

  const cDocs = state.customerDocs || [];
  const docsTabHtml = `
    <div class="info-sec">该客户的报价单 / 形式发票 PI</div>
    <div class="pf-quick">
      <button class="btn sm primary" data-newdoc="quotation">＋ 新建报价单</button>
      <button class="btn sm" data-newdoc="pi">＋ 新建 PI</button>
    </div>
    <div class="star-list">
      ${cDocs.length ? cDocs.map((d) => `<button class="star-item" data-docopen="${d.id}" data-doctype="${esc(d.type || 'quotation')}"><span class="star-txt"><b>${esc(d.doc_no)}</b> · ${d.type === 'pi' ? 'PI' : '报价单'} · ${esc(docMoney(d.total, d.currency || 'USD'))}</span><span class="star-t">${esc((typeof DOC_STATUS !== 'undefined' && DOC_STATUS[d.status]) || d.status || '')} · ${fmtTime(d.updated_ts)}</span></button>`).join('') : '<div class="muted sm">还没有报价单 / PI，点上面按钮可直接用该客户资料创建</div>'}
    </div>
    <div class="muted sm pf-tip">报价单 / PI 会归到对应客户名下，金额与状态在「单证中心」统一管理；报价一律不含定金条款，付款默认 100% before shipment。</div>
  `;

  panel.innerHTML = `
    <div class="info-head">
      <div class="info-tabs">
        <button class="info-tab ${state.infoTab === 'info' ? 'active' : ''}" data-itab="info">客户信息</button>
        <button class="info-tab ${state.infoTab === 'profile' ? 'active' : ''}" data-itab="profile">客户资料卡</button>
        <button class="info-tab ${state.infoTab === 'docs' ? 'active' : ''}" data-itab="docs">报价/订单</button>
      </div>
      <button id="infoClose" class="icon-btn" title="收起">✕</button>
    </div>
    <div class="info-scroll">
      ${hero}
      ${state.infoTab === 'profile' ? profileTabHtml : state.infoTab === 'docs' ? docsTabHtml : infoTabHtml}
    </div>
  `;
  state.infoDirty = false;

  // 通用绑定
  panel.querySelectorAll('.info-tab').forEach((b) => b.addEventListener('click', () => {
    state.infoTab = b.dataset.itab;
    state.infoSig = ''; // 强制重绘新 tab（保存前输入会丢失，切 tab 前提示）
    state.infoDirty = false;
    state.infoRenderSig = '';
    renderInfoPanel();
  }));
  $('#infoClose')?.addEventListener('click', () => { state.infoOpen = false; state.infoDirty = false; try { localStorage.setItem('wsai_info_open', '0'); } catch {} renderInfoPanel(); });
  panel.querySelectorAll('[data-newdoc]').forEach((b) => b.addEventListener('click', () => {
    state.docsTab = b.dataset.newdoc === 'pi' ? 'pi' : 'quotation';
    state.pendingDocCustomer = { jid: c.jid, type: state.docsTab };
    setView('docs');
  }));
  panel.querySelectorAll('[data-docopen]').forEach((b) => b.addEventListener('click', () => {
    state.docsTab = b.dataset.doctype === 'pi' ? 'pi' : 'quotation';
    state.pendingDocEdit = Number(b.dataset.docopen) || 0;
    setView('docs');
  }));
  panel.querySelector('.info-hero .avatar')?.addEventListener('click', () => openProfileModal(c.jid));
  $('#infoAddContact')?.addEventListener('click', () => openContactAdd(c.jid));
  $('#pfAddContact')?.addEventListener('click', () => openContactAdd(c.jid));
  $('#pfSyncWa')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (!btn || btn.disabled) return;
    const oldTxt = btn.textContent;
    btn.disabled = true; btn.textContent = '写入中…';
    const body = {
      first_name: $('#pfFirstName')?.value || '',
      last_name: $('#pfLastName')?.value || '',
      name: $('#pfName')?.value || '',
    };
    try {
      const r = await api(`/api/contacts/${encodeURIComponent(c.jid)}/add`, { method: 'POST', body });
      mergeContactUpdate(c.jid, r.contact, r.events);
      if (r.waSaved) toast(`已添加联系人：${displayName(r.contact)}`, 3600);
      else toast(`添加 WhatsApp 联系人失败：${r.waError || '请检查 WhatsApp 连接'}`, 5200);
      btn.disabled = false; btn.textContent = oldTxt;
    } catch (err) {
      toast(err.message || '写入失败');
      btn.disabled = false; btn.textContent = oldTxt;
    }
  });

  // 自动翻译开关
  $('#autoTrans')?.addEventListener('change', async (e) => {
    try {
      const r = await api(`/api/contacts/${encodeURIComponent(c.jid)}/profile`, { method: 'POST', body: { auto_translate: e.target.checked ? 1 : 0 } });
      state.contact = r.contact;
      toast(e.target.checked ? '已开启该客户自动翻译' : '已关闭该客户自动翻译');
      state.infoSig = ''; state.infoDirty = false; state.infoRenderSig = ''; renderInfoPanel();
    } catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
  });

  // 星标消息点击跳转
  panel.querySelectorAll('.star-item[data-jump]').forEach((b) => b.addEventListener('click', () => {
    if (!b.dataset.jump) return;
    const el = document.querySelector(`.msg-row[data-mid="${CSS.escape(b.dataset.jump)}"]`);
    const mbox = $('#messages');
    if (el && mbox) { scrollMessageInBox(el, mbox, 'center'); flashMessage(b.dataset.jump); }
    else toast('这条消息在更早的历史记录里，先向上加载或搜索');
  }));

  const setFollow = (ts) => { const el = $('#pfFollowAt'); if (el) { el.value = ts ? toLocalInput(ts) : ''; state.infoDirty = true; } };
  $('#fuTom')?.addEventListener('click', () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); setFollow(d.getTime()); });
  $('#fu3d')?.addEventListener('click', () => { const d = new Date(); d.setDate(d.getDate() + 3); d.setHours(9, 0, 0, 0); setFollow(d.getTime()); });
  $('#fuClear')?.addEventListener('click', () => setFollow(0));
  panel.querySelectorAll('.pf-tag-btn').forEach((b) => b.addEventListener('click', () => {
    const inp = $('#pfTags'); if (!inp) return;
    const list = inp.value.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
    if (!list.includes(b.dataset.tag)) list.push(b.dataset.tag);
    inp.value = list.slice(0, 16).join(',');
    state.infoDirty = true;
  }));
  // 标签点击筛选：按标签过滤左侧客户列表
  panel.querySelectorAll('[data-tagfilter]').forEach((b) => b.addEventListener('click', () => {
    const tag = b.dataset.tagfilter;
    if (state.view === 'docs' || state.view === 'kb') setView('chats');
    const inp = $('#searchInput'); if (inp) inp.value = tag;
    state.q = tag; loadContacts(true);
    toast(`已按标签「${tag}」筛选客户`);
  }));
  // 阶段切换时显示/隐藏输单原因
  $('#pfStage')?.addEventListener('change', (e) => {
    $('#pfLostRow')?.classList.toggle('hidden', e.target.value !== 'lost');
    state.infoDirty = true;
  });
  $('#pfSave')?.addEventListener('click', async () => {
    const ft = $('#pfFollowAt')?.value ? new Date($('#pfFollowAt').value).getTime() : 0;
    const patch = {
      first_name: $('#pfFirstName')?.value || '',
      last_name: $('#pfLastName')?.value || '',
      name: $('#pfName')?.value || '',
      tags: $('#pfTags')?.value || '',
      note: $('#pfNote')?.value || '',
      stage: $('#pfStage')?.value || 'new',
      lost_reason: ($('#pfStage')?.value === 'lost') ? ($('#pfLostReason')?.value || '') : '',
      deal_value: Number($('#pfDeal')?.value) || 0,
      follow_up_at: Number.isFinite(ft) ? ft : 0,
      follow_up_note: $('#pfFollowNote')?.value || '',
    };
    try {
      const r = await api(`/api/contacts/${encodeURIComponent(c.jid)}/profile`, { method: 'POST', body: patch });
      state.contact = r.contact; state.events = r.events || state.events;
      toast('客户资料已保存');
      state.threadSig = ''; state.infoSig = ''; state.infoDirty = false; state.infoRenderSig = '';
      renderContacts();
      loadThread(true);
    } catch (e) { toast(e.message); }
  });
  // 一键提炼对话重点 → 生成并保存客户备注
  const runNoteSummarize = async (jid, btn, after) => {
    if (!jid || !btn || btn.disabled) return;
    const oldTxt = btn.textContent;
    btn.disabled = true; btn.textContent = '提炼中…';
    const active = $('#wbQuickNoteAI') === btn ? $('#wbQuickNoteMsg') : null;
    if (active) active.textContent = '正在读取全部对话并提炼重点…';
    try {
      const r = await api(`/api/contacts/${encodeURIComponent(jid)}/note/summarize`, { method: 'POST' });
      if (Array.isArray(state.contacts)) {
        const i = state.contacts.findIndex((x) => x.jid === jid);
        if (i >= 0 && r.contact) state.contacts[i] = { ...state.contacts[i], ...r.contact };
      }
      if (state.currentJid === jid) {
        if (r.contact) state.contact = { ...(state.contact || {}), ...r.contact };
        state.infoSig = ''; state.infoRenderSig = ''; state.infoDirty = false;
      }
      if (state.profileContact && state.profileContact.jid === jid && r.contact) state.profileContact = { ...state.profileContact, ...r.contact };
      after?.(r.note || '');
      toast(`已根据全部 ${r.total || 0} 条对话提炼并生成备注`, 3800);
      if (state.currentJid === jid) {
        state.headerSig = ''; state.contactsSig = '';
        renderContacts();
        try { if (state.infoOpen) renderInfoPanel(); } catch {}
      } else renderContacts();
    } catch (err) {
      toast(err.message || '提炼备注失败，请稍后重试', 4600);
      btn.disabled = false; btn.textContent = oldTxt;
      if (active) active.textContent = '提炼失败，可重试';
    }
  };
  $('#wbQuickNoteAI')?.addEventListener('click', (e) => runNoteSummarize(c.jid, e.currentTarget));
  $('#pfNoteAI')?.addEventListener('click', (e) => runNoteSummarize(c.jid, e.currentTarget, (note) => { const ta = $('#pfNote'); if (ta) ta.value = note; }));
  $('#wbQuickNoteSave')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (!btn || btn.disabled) return;
    const v = String($('#wbQuickNote')?.value || '').trim();
    if (v.length > 1500) return toast('客户备注最多 1500 字');
    btn.disabled = true;
    const old = btn.textContent; btn.textContent = '保存中…';
    try {
      const r = await api(`/api/contacts/${encodeURIComponent(c.jid)}/profile`, { method: 'POST', body: { note: v } });
      state.contact = r.contact; state.events = r.events || state.events;
      if (Array.isArray(state.contacts)) { const i = state.contacts.findIndex((x) => x.jid === c.jid); if (i >= 0) state.contacts[i] = { ...state.contacts[i], ...r.contact }; }
      toast('客户备注已保存');
      state.threadSig = ''; state.infoSig = ''; state.infoDirty = false; state.infoRenderSig = '';
      renderContacts();
      renderInfoPanel();
    } catch (err) {
      toast(err.message || '保存失败');
      btn.disabled = false; btn.textContent = old;
    }
  });
  $('#evAdd')?.addEventListener('click', async () => {
    const content = ($('#evContent')?.value || '').trim();
    if (!content) return toast('请填写跟进记录内容');
    try {
      const r = await api(`/api/contacts/${encodeURIComponent(c.jid)}/event`, { method: 'POST', body: { type: $('#evType')?.value || 'note', content } });
      state.events = r.events || state.events;
      $('#evContent').value = '';
      state.infoSig = ''; state.infoDirty = false; state.infoRenderSig = '';
      renderInfoPanel();
      toast('已添加跟进记录');
    } catch (e) { toast(e.message); }
  });
}
// 记录资料面板里的未保存输入：输入框失焦后 SSE/轮询也不能覆盖用户正在编辑的内容
$('#infoPanel')?.addEventListener('input', (e) => {
  const el = e.target;
  if (!el) return;
  if (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(checkbox|radio|file|button|submit|hidden)$/i.test(String(el.type || 'text')))) {
    state.infoDirty = true;
  }
});

function parseJsonSafe(s) { try { return JSON.parse(s); } catch { return null; } }
const QUOTE_PLACEHOLDER_TEXTS = new Set(['[图片]', '[视频]', '[语音]', '[文件]', '[贴纸]', '[document]', '[image]', '[video]', '[audio]', '[sticker]']);
function quoteTypeLabel(type = '') {
  return ({ image: '图片', video: '视频', audio: '语音', document: '文件', sticker: '贴纸', contact: '联系人', location: '位置', poll: '投票' })[type] || '消息';
}
function messagePreviewText(m) {
  if (!m) return '';
  const raw = String(m.text || '').trim();
  if (raw && !QUOTE_PLACEHOLDER_TEXTS.has(raw)) return raw.slice(0, 300);
  return quoteTypeLabel(m.type);
}
function quoteOf(m) {
  if (!m || !m.reply_to) return null;
  const q = parseJsonSafe(m.reply_to);
  if (!q || typeof q !== 'object') return null;

  // 后端已按引用 ID 回填媒体；前端再用当前已加载消息兜底一次，保证乐观渲染和旧接口缓存也能显示图。
  if (q.id) {
    const ref = (state.messages || []).find((x) => String(x.id) === String(q.id));
    if (ref) {
      q.type = q.type || ref.type || 'text';
      q.media = q.media || ref.media || '';
      q.dir = q.dir || ref.dir || '';
      q.sender = q.sender || ref.sender || '';
      if (!q.text || QUOTE_PLACEHOLDER_TEXTS.has(String(q.text))) q.text = messagePreviewText(ref);
    }
  }
  if (!q.text && q.type) q.text = quoteTypeLabel(q.type);
  return (q.text || q.id || q.media) ? q : null;
}
function quoteMediaUrl(q) {
  return q && q.media && (q.type === 'image' || q.type === 'sticker')
    ? `/api/media/${encodeURIComponent(q.media)}`
    : '';
}
function quoteHtmlOf(q) {
  if (!q) return '';
  const who = q.dir === 'out' ? '我方' : '客户';
  const mediaUrl = quoteMediaUrl(q);
  const icon = ({ video: '🎥', audio: '🎤', document: '📄', sticker: '🖼️' })[q.type] || '🖼️';
  const visual = mediaUrl
    ? `<a class="quote-thumb" href="${esc(mediaUrl)}" target="_blank" rel="noopener noreferrer" title="打开原图" onclick="event.stopPropagation()"><img src="${esc(mediaUrl)}" alt="被引用图片" loading="lazy" decoding="async"></a>`
    : (q.type && q.type !== 'text' ? `<span class="quote-thumb quote-thumb-icon" title="${esc(quoteTypeLabel(q.type))}">${icon}</span>` : '');
  const jumpAttr = q.id
    ? ` data-quote-jump="${esc(q.id)}" role="button" tabindex="0" title="点击定位原消息"`
    : '';
  return `<div class="quote${visual ? ' has-visual' : ''}"${jumpAttr}>
    ${visual}
    <div class="quote-body">
      <div class="quote-head"><span class="quote-who">${who}</span></div>
      <div class="quote-txt">${esc(q.text || quoteTypeLabel(q.type))}</div>
    </div>
  </div>`;
}
function mediaHtmlOf(m) {
  if (!m.media) return '';
  const url = `/api/media/${encodeURIComponent(m.media)}`;
  if (m.type === 'image' || m.type === 'sticker') return `<a class="bubble-media${m.type === 'sticker' ? ' sticker' : ''}" href="${url}" target="_blank" rel="noopener" data-img-view="${m.type === 'image' ? '1' : ''}"><img src="${url}" alt="${m.type === 'sticker' ? '贴纸' : '图片'}" loading="lazy" decoding="async"></a>`;
  if (m.type === 'video') return `<div class="bubble-media"><video src="${url}" controls preload="metadata" playsinline></video></div>`;
  if (m.type === 'audio') return `<div class="bubble-audio"><audio src="${url}" controls preload="metadata"></audio></div>`;
  if (m.type === 'document') {
    const mj = msgMeta(m);
    const fn = mj.fileName || m.media;
    const info = fileKindInfo(fn, mj.mimetype || '');
    const size = fmtBytes(mj.fileSize || 0);
    return `<a class="file-card ${info.cls}" href="${url}" download="${esc(fn)}" target="_blank" rel="noopener" title="下载 ${esc(fn)}">
      <span class="fc-ic">${info.ic}</span>
      <span class="fc-meta"><b>${esc(fn)}</b><small>${esc(info.label)}${size ? ` · ${esc(size)}` : ''} · 点击下载</small></span>
      <span class="fc-dl" aria-hidden="true">⬇</span>
    </a>`;
  }
  if (m.type === 'contact') return `<div class="wa-card contact-card"><span class="wa-card-ic">👤</span><div><b>${esc(String(m.text || '').replace(/^\[联系人\]\s*/, '') || '联系人')}</b><small>WhatsApp 联系人卡片</small></div></div>`;
  if (m.type === 'location') return `<div class="wa-card loc-card"><span class="wa-card-ic">📍</span><div><b>位置</b><small>${esc(String(m.text || '').replace(/^\[位置\]\s*/, ''))}</small></div></div>`;
  if (m.type === 'poll') return `<div class="wa-card poll-card"><span class="wa-card-ic">📊</span><div><b>投票</b><small>${esc(String(m.text || '').replace(/^\[投票\]\s*/, '').slice(0, 200))}</small></div></div>`;
  return `<a class="file-card gen" href="${url}" download="${esc(m.media)}" target="_blank" rel="noopener"><span class="fc-ic">📎</span><span class="fc-meta"><b>${esc(m.media)}</b><small>点击下载</small></span><span class="fc-dl">⬇</span></a>`;
}
function missingMediaHtml(m) {
  const loading = state.mediaLoading.has(String(m.id));
  const mj = msgMeta(m) || {};
  const label = MEDIA_LABELS[m.type] || '媒体';
  const icon = m.type === 'image' || m.type === 'sticker' ? '🖼️' : m.type === 'video' ? '🎥' : m.type === 'audio' ? '🎤' : '📄';
  const extra = m.type === 'document' && mj.fileName
    ? ` · ${esc(String(mj.fileName).slice(0, 48))}${mj.fileSize ? ` (${esc(fmtBytes(mj.fileSize))})` : ''}`
    : (mj.fileSize ? ` · ${esc(fmtBytes(mj.fileSize))}` : '');
  return `<div class="bubble-placeholder missing-media">${icon} ${label}${extra}${loading ? ' · 正在从手机获取原文件…' : ''}${loading ? '' : ` <button class="media-retry" data-media-retry="${esc(m.id)}" title="点击从手机按需加载原文件">加载</button>`}</div>`;
}
const PLACEHOLDER_TEXTS = new Set(['[图片]', '[视频]', '[语音]', '[文件]', '[document]', '[sticker]', '[image]', '[video]', '[audio]']);
const MEDIA_LABELS = { image: '图片', video: '视频', audio: '语音', document: '文件', sticker: '贴纸', contact: '联系人', location: '位置', poll: '投票' };
function fmtBytes(n) {
  const x = Number(n || 0);
  if (!x || x < 1024) return x ? `${x} B` : '';
  if (x < 1024 * 1024) return `${(x / 1024).toFixed(x < 10240 ? 1 : 0)} KB`;
  return `${(x / 1024 / 1024).toFixed(x < 10 * 1024 * 1024 ? 2 : 1)} MB`;
}
function fileKindInfo(name = '', mime = '') {
  const ext = String(name || '').toLowerCase().split('.').pop();
  const mt = String(mime || '').toLowerCase();
  if (ext === 'pdf' || mt.includes('pdf')) return { ic: '📕', cls: 'pdf', label: 'PDF' };
  if (['xls', 'xlsx', 'xlsm', 'csv'].includes(ext) || mt.includes('sheet') || mt.includes('excel') || mt.includes('csv')) return { ic: '📊', cls: 'xls', label: (ext || 'XLS').toUpperCase() };
  if (['doc', 'docx', 'rtf', 'odt'].includes(ext) || mt.includes('word')) return { ic: '📘', cls: 'doc', label: (ext || 'DOC').toUpperCase() };
  if (['ppt', 'pptx', 'odp'].includes(ext) || mt.includes('powerpoint') || mt.includes('presentation')) return { ic: '📙', cls: 'ppt', label: (ext || 'PPT').toUpperCase() };
  if (['zip', 'rar', '7z', 'gz', 'tar'].includes(ext) || mt.includes('zip') || mt.includes('rar') || mt.includes('compressed')) return { ic: '🗜️', cls: 'zip', label: (ext || 'ZIP').toUpperCase() };
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic', 'heif', 'svg'].includes(ext) || mt.startsWith('image/')) return { ic: '🖼️', cls: 'img', label: (ext || 'IMG').toUpperCase() };
  if (['mp4', 'mov', '3gp', 'webm', 'mkv', 'avi'].includes(ext) || mt.startsWith('video/')) return { ic: '🎬', cls: 'vid', label: (ext || 'VID').toUpperCase() };
  if (['mp3', 'ogg', 'oga', 'm4a', 'wav', 'aac', 'amr', 'opus'].includes(ext) || mt.startsWith('audio/')) return { ic: '🎵', cls: 'aud', label: (ext || 'AUD').toUpperCase() };
  if (['txt', 'md', 'json', 'xml', 'html'].includes(ext)) return { ic: '📄', cls: 'txt', label: (ext || 'TXT').toUpperCase() };
  return { ic: '📎', cls: 'gen', label: (ext || 'FILE').toUpperCase().slice(0, 6) };
}
function msgMeta(m) { try { const x = JSON.parse(m?.meta || '{}'); return x && typeof x === 'object' ? x : {}; } catch { return {}; } }

// 我方消息回执（与 WhatsApp 原版一致的视觉语义）：双灰勾 ✓✓ = 已发送 / 已送达；绿色 ✓✓ = 客户已读
function receiptHtml(m) {
  if (!m || m.dir !== 'out') return '';
  const ack = Number(m.ack || 0);
  if (ack >= 3) return `<span class="mticks read" title="客户已读" aria-label="客户已读">✓✓</span>`;
  if (ack === 2) return `<span class="mticks delivered" title="已送达客户手机" aria-label="已送达">✓✓</span>`;
  if (ack === 1) return `<span class="mticks sent" title="已发送成功" aria-label="已发送">✓✓</span>`;
  if (ack < 0) return `<span class="mticks failed" title="发送失败" aria-label="发送失败">!</span>`;
  return '';
}

// 判断消息是否已有“真正译文”：人工直发/原样发送的消息把原文同时写进了 translated，不能当成已有译文
function msgHasMeaningfulTranslation(m) {
  const raw = String(m?.text || '').trim();
  const tr = String(m?.translated || '').trim();
  if (!tr) return false;
  if (tr !== raw) return true;
  const mj = parseJsonSafe(m?.meta);
  if (m?.dir === 'out' && m?.sender === 'human' && !(mj && typeof mj === 'object' && mj.translated)) return false;
  return true;
}
function msgIsHumanOriginal(m) {
  if (!(m?.dir === 'out' && m?.sender === 'human')) return false;
  const mj = parseJsonSafe(m?.meta);
  if (mj && typeof mj === 'object' && mj.manualTranslated) return false;
  return true;
}
function markMsgManualTranslated(m) {
  if (!m) return;
  let mj = parseJsonSafe(m.meta);
  if (!mj || typeof mj !== 'object' || Array.isArray(mj)) mj = (m.meta === 'orig' ? { orig: 1 } : {});
  if (m.dir === 'out' && m.sender === 'human') mj.human = 1;
  mj.manualTranslated = 1;
  m.meta = JSON.stringify(mj);
}
function markMsgNoTranslate(m) {
  if (!m) return;
  let mj = parseJsonSafe(m.meta);
  if (!mj || typeof mj !== 'object' || Array.isArray(mj)) mj = (m.meta === 'orig' ? { orig: 1 } : {});
  if (m.dir === 'out' && m.sender === 'human') mj.human = 1;
  mj.noTranslate = 1;
  m.meta = JSON.stringify(mj);
}
// 判断消息本身是否已经是中文且不需要再翻译：客户来向纯中文；我方发给中文客户的中文
function msgLooksAlreadyZh(m, raw) {
  if (!/[\u3400-\u9fff]/.test(raw)) return false;
  if (m?.dir === 'out') return /^zh\b/i.test(String(state.contact?.lang || ''));
  const nonZhLetters = raw.replace(/[\u3400-\u9fff]/g, '').match(/\p{L}/gu);
  return !nonZhLetters;
}
function msgCanTranslate(m) {
  if (!m) return false;
  if (msgHasMeaningfulTranslation(m)) return false;
  const mj = parseJsonSafe(m.meta);
  if (mj && typeof mj === 'object' && mj.noTranslate) return false;
  const raw = String(m.text || '').trim();
  if (raw.length < 2 || raw.startsWith('[')) return false;
  if (!/\p{L}/u.test(raw)) return false;
  if (msgLooksAlreadyZh(m, raw)) return false;
  const isMediaType = m.type && m.type !== 'text';
  if (isMediaType && (!raw || PLACEHOLDER_TEXTS.has(raw))) return false;
  return true;
}

function renderMessages() {
  const box = $('#messages');
  if (!box) return;
  const prevRenderJid = lastRenderedJid;
  const curJid = state.currentJid || '';
  const sameConvo = prevRenderJid === curJid;
  // 切会话/首次打开一律贴底；同一会话内按真实滚动位置判断，避免滚动事件尚未处理时把上滑的用户拽回底部
  const nearBottom = !sameConvo || (box.scrollHeight - box.scrollTop - box.clientHeight) < 140;
  const lastMsg = state.messages[state.messages.length - 1];
  const lastId = lastMsg ? String(lastMsg.id) : '';
  // 用户上拉看历史期间来了新消息：累计未读数显示在「回到底部」按钮上，不打扰阅读
  if (!nearBottom && curJid && lastRenderedJid === curJid && lastRenderedLastId && lastId && lastId !== lastRenderedLastId) {
    const prevIdx = state.messages.findIndex((x) => String(x.id) === lastRenderedLastId);
    const added = prevIdx >= 0 ? state.messages.length - 1 - prevIdx : 1;
    state.scrollUnread = (Number(state.scrollUnread) || 0) + Math.max(1, added);
  }
  lastRenderedJid = curJid;
  lastRenderedLastId = lastId;
  let items = [];
  const keyPre = curJid + '|';
  const pushItem = (key, h, extra = {}) => items.push({ key: keyPre + key, html: h, ...extra });
  let lastDate = '';
  let adShown = false;
  const cAd = state.contact ? parseAd({ source_ad: state.contact.source_ad }, []) : null;
  if (state.contact) {
    const ad0 = parseJsonSafe(state.contact.source_ad);
    if (ad0 && typeof ad0 === 'object' && (ad0.title || ad0.body || ad0.sourceUrl || ad0.ctwaClid)) { pushItem('ad:contact', adCardHtml(ad0)); adShown = true; }
  }
  for (const m of state.messages) {
    if (!adShown && m.meta && m.meta !== 'orig' && m.meta.startsWith('{')) {
      const mj = parseJsonSafe(m.meta);
      if (mj && (mj.title || mj.body || mj.sourceUrl || mj.ctwaClid)) { pushItem('ad:msg:' + m.id, adCardHtml(mj)); adShown = true; }
    }
    const d = new Date(m.ts);
    const dayKey = d.toDateString();
    if (dayKey !== lastDate) {
      lastDate = dayKey;
      const wk = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
      const dayLabel = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${wk}`;
      pushItem('day:' + dayKey, `<div class="msg-day" data-day-label="${esc(dayLabel)}"><span>${dayLabel}</span></div>`);
    }
    const side = m.dir === 'in' ? 'in' : 'out';
    const mediaHtml = mediaHtmlOf(m);
    // 客户图片识别标签：提示文字（识别到的款式/型号/文字）下方附对应官网产品链接，业务员可直接点开给客户报价
    let imgRecHtml = '';
    if (m.dir === 'in' && m.type === 'image' && m.meta && m.meta.startsWith('{')) {
      const mj = parseJsonSafe(m.meta);
      const rec = mj && mj.image_recognition;
      if (rec && typeof rec === 'object') {
        const confMap = { high: '高', medium: '中', low: '低' };
        const vt = `${rec.visible_text || ''} ${(Array.isArray(rec.product_titles) ? rec.product_titles.join(' ') : '')}`.replace(/\s+/g, ' ').trim();
        // 对应产品链接：优先后端确认的 product_link/best；旧消息兜底用 OCR 里出现的型号匹配候选
        let plink = rec.product_link && /^https?:\/\//i.test(rec.product_link.url || '') ? rec.product_link : null;
        if (!plink && rec.best && /^https?:\/\//i.test(rec.best.url || '') && (rec.confidence === 'high' || rec.confidence === 'medium')) plink = { ...rec.best, confidence: rec.confidence };
        if (!plink && vt && Array.isArray(rec.candidates)) {
          const lowVt = vt.toLowerCase();
          const hitC = rec.candidates.find((c) => c && /^https?:\/\//i.test(c.url || '') && c.sku && String(c.sku).length >= 4 && lowVt.includes(String(c.sku).toLowerCase()));
          if (hitC) plink = { ...hitC, confidence: 'medium' };
        }
        const ocrLine = vt ? `<div class="img-rec-ocr" title="${esc(vt)}">识别文字：${esc(vt.slice(0, 120))}</div>` : '';
        let hintLine = '';
        if (rec.is_bag === false) hintLine = `<div class="img-rec muted">已识别：非箱包图片</div>`;
        else if (rec.best) {
          const conf = confMap[rec.confidence] || '低';
          const t = `${rec.best.title || ''}${rec.best.sku ? ` · ${rec.best.sku}` : ''}`.slice(0, 90);
          hintLine = `<div class="img-rec" title="${esc(rec.description_zh || '')}"><span class="img-rec-tag">款 ${esc(conf)}</span>${esc(t)}${ocrLine}</div>`;
        } else if (rec.description_zh) {
          hintLine = `<div class="img-rec muted" title="${esc(rec.description_zh)}">已识别：${esc(String(rec.description_zh).slice(0, 46))}${ocrLine}</div>`;
        } else if (rec.error) {
          hintLine = `<div class="img-rec muted">图片识别暂不可用</div>`;
        } else if (ocrLine) {
          hintLine = `<div class="img-rec muted">${ocrLine}</div>`;
        }
        if (hintLine) {
          const linkHtml = plink ? `<div class="img-rec-link"><a href="${esc(plink.url)}" target="_blank" rel="noopener noreferrer">打开产品链接${plink.sku ? `（${esc(plink.sku)}）` : ''}</a>${plink.confidence === 'medium' ? '<span class="img-rec-link-tip">待确认</span>' : ''}</div>` : '';
          imgRecHtml = `${hintLine}${linkHtml}`;
        }
      }
    }
    // 译文行：有真正译文才显示第二行；没有译文（包含我方直发中文/英文）显示「立即翻译」按钮
    let trHtml = '';
    const raw = String(m.text || '').trim();
    const isHumanOut = m.dir === 'out' && m.sender === 'human';
    const trText = String(m.translated || '').trim();
    const hasMeaningfulTr = msgHasMeaningfulTranslation(m);
    const isMediaType = m.type && m.type !== 'text';
    const isPlaceholderText = isMediaType && (!raw || PLACEHOLDER_TEXTS.has(raw));
    if (hasMeaningfulTr && trText !== raw) {
      const isOrig = msgIsHumanOriginal(m);
      trHtml = `<div class="tr${isOrig ? ' tr-orig' : ''}"><span class="tr-tag">${isOrig ? '原文' : '译'}</span><span class="tr-txt">${esc(trText)}</span></div>`;
    } else if (msgCanTranslate(m)) {
      const busy = state.translating.has(m.id);
      trHtml = `<button class="tr-btn" data-tr="${esc(m.id)}"${busy ? ' disabled' : ''}>${busy ? '翻译中…' : '立即翻译'}</button>`;
    }
    const who = m.sender === 'ai' ? 'AI 销售' : m.sender === 'human' ? '我' : '';
    let bodyText = '';
    if (!mediaHtml && isMediaType) {
      // 历史媒体懒加载：即使有说明文字，也必须显示占位与「加载」按钮，否则用户无法按需取回原文件
      const capHtml = raw && !isPlaceholderText ? `<div class="bubble-text">${esc(raw)}</div>` : '';
      bodyText = `${missingMediaHtml(m)}${capHtml}`;
    } else if (raw && !isPlaceholderText) bodyText = `<div class="bubble-text">${esc(raw)}</div>`;
    else if (!mediaHtml && raw) bodyText = `<div class="bubble-text">${esc(raw)}</div>`;
    const q = quoteOf(m);
    const quoteHtml = quoteHtmlOf(q);
    const reaction = m.reaction ? `<div class="reaction-chip" title="表情回应">${esc(m.reaction)}</div>` : '';
    const flags = `${m.starred ? '<span class="mflag" title="已加星标">★</span>' : ''}${m.pinned ? '<span class="mflag" title="已置顶">📌</span>' : ''}`;
    const more = `<button class="msg-more" data-more="${esc(m.id)}" title="消息操作" aria-label="消息操作">⋯</button>`;
    pushItem('msg:' + m.id, `<div class="msg-row ${side}" data-mid="${esc(m.id)}">
      <div class="bubble${m.sender === 'ai' ? ' from-ai' : ''}${q ? ' has-quote' : ''}">
        ${quoteHtml}
        ${mediaHtml}
        ${imgRecHtml}
        ${bodyText}
        ${trHtml}
        <div class="meta">${who ? `<span class="who ${m.sender === 'ai' ? 'who-ai' : ''}">${who}</span>` : ''}${flags}<span class="mtime">${fmtTime(m.ts, false)}</span>${receiptHtml(m)}${more}</div>
        ${reaction}
      </div>
    </div>`, { isMsg: true });
  }
  if (!items.length) pushItem('empty', state.threadLoading && !state.messages.length ? '<div class="muted" style="text-align:center;margin:auto">正在加载对话…</div>' : '<div class="muted" style="text-align:center;margin:auto">还没有消息</div>');
  const htmlSig = `${curJid}\n${state.starred?.length || 0}\n${state.contact?.source_ad || ''}\n${[...state.mediaLoading].join(',')}\n${state.olderHistoryLoading ? 1 : 0}\n${items.map((it) => it.key + '\u0001' + it.html).join('\u0002')}`;
  if (htmlSig === state.msgSig) return; // 内容没变不重建 DOM（图片不重载、不闪烁）
  state.msgSig = htmlSig;
  // Keyed DOM 复用：只追加新消息/替换真正变化的单条消息，未变化的消息节点（图片、视频、滚动位置）原样保留；
  // 仅新追加的消息加 msg-new 播放一次气泡动画，避免回执/翻译/SSE 触发整屏气泡重播导致闪动。
  const existing = new Map();
  for (const ch of Array.from(box.children)) { const k = ch.dataset && ch.dataset.mkey; if (k) existing.set(k, ch); }
  const wantNodes = [];
  for (const it of items) {
    let node = existing.get(it.key);
    if (node && node._wsaiHtml === it.html) {
      wantNodes.push(node);
      continue;
    }
    const tmp = document.createElement('div');
    tmp.innerHTML = it.html;
    const fresh = tmp.firstElementChild;
    if (!fresh) continue;
    fresh._wsaiHtml = it.html;
    fresh.dataset.mkey = it.key;
    // 气泡不做入场动画（避免长会话滚动时任何额外动画/合成开销）
    if (node) node.replaceWith(fresh);
    wantNodes.push(fresh);
  }
  // 原地顺序校正/追加（不整体重建，避免正在播放的视频/图片被打断）
  for (let i = 0; i < wantNodes.length; i += 1) {
    const want = wantNodes[i];
    const cur = box.children[i];
    if (cur === want) continue;
    box.insertBefore(want, cur || null);
  }
  while (box.children.length > wantNodes.length) box.removeChild(box.lastElementChild);
  // 清理已不存在消息的旧节点（更换会话/删除消息时）
  const aliveKeys = new Set(items.map((it) => it.key));
  for (const [k, node] of existing) { if (!aliveKeys.has(k) && node.parentNode === box) node.remove(); }
  if (nearBottom) {
    pinToBottom(box);
    stickBottom = true;
    state.scrollUnread = 0;
    resetScrollBottomBtn();
    lockOuterScroll();
    requestAnimationFrame(() => {
      // 下一帧再确认一次：如果用户刚在同一帧内上滑，不能把列表拽回底部
      if (stickBottom && scrollBottomDistance(box) < 140) pinToBottom(box);
      lockOuterScroll();
      updateScrollBottomBtn();
      updateChatDateFloat();
    });
  } else {
    updateScrollBottomBtn();
    updateChatDateFloat();
  }
  // 图片/视频异步加载会改变消息高度：保持在底部时加载完成后重新贴底，避免内容看起来整体上移
  box.querySelectorAll('img, video').forEach((el) => {
    if (el.dataset.pinBound) return;
    el.dataset.pinBound = '1';
    const keepBottom = () => {
      if (state.currentJid !== curJid) return;
      // 只在用户仍停在底部时贴底；上滑看历史期间图片加载不得把列表拽回底部
      if (stickBottom) pinToBottom(box);
      requestAnimationFrame(updateScrollBottomBtn);
    };
    if (el.tagName === 'IMG') {
      if (el.complete) { if (stickBottom) keepBottom(); }
      else el.addEventListener('load', keepBottom, { once: true });
    } else {
      el.addEventListener('loadedmetadata', keepBottom, { once: true });
    }
  });
}

// 置顶消息条
function renderPinBar() {
  const bar = $('#pinBar');
  if (!bar) return;
  const list = state.pinned || [];
  const psig = (state.currentJid || '') + '|' + list.map((x) => `${x.id}:${x.pinned}`).join(',');
  if (psig === state.pinSig) return;
  state.pinSig = psig;
  if (!list.length) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
  const m = list[0];
  const txt = String(m.text || m.translated || (m.type === 'image' ? '[图片]' : m.type === 'video' ? '[视频]' : m.type === 'audio' ? '[语音]' : m.type === 'document' ? '[文档]' : '[消息]')).slice(0, 120);
  bar.innerHTML = `<span class="pin-ic">📌</span><span class="pin-label">置顶消息${list.length > 1 ? '（' + list.length + '）' : ''}</span><button class="pin-jump" data-jump="${esc(m.id)}">${esc(txt)}</button><button class="icon-btn sm pin-off" id="pinOff" title="取消置顶">✕</button>`;
  bar.classList.remove('hidden');
  bar.querySelector('.pin-jump')?.addEventListener('click', () => jumpToMessage(m.id));
  $('#pinOff')?.addEventListener('click', async () => {
    try { await api(`/api/messages/${encodeURIComponent(m.id)}/pin`, { method: 'POST', body: { pinned: false } }); const mm = state.messages.find((x) => x.id === m.id); if (mm) mm.pinned = 0; state.pinned = state.pinned.filter((x) => x.id !== m.id); renderPinBar(); renderMessages(); } catch (e) { toast(e.message); }
  });
}
function scrollMessageInBox(el, box, block = 'center') {
  if (!el || !box) return;
  const er = el.getBoundingClientRect();
  const br = box.getBoundingClientRect();
  const relTop = box.scrollTop + (er.top - br.top);
  const target = block === 'nearest'
    ? box.scrollTop
    : Math.max(0, relTop - Math.max(0, (box.clientHeight - er.height) / 2));
  box.scrollTo({ top: target, behavior: 'smooth' });
}
function flashMessage(id) {
  const el = document.querySelector(`.msg-row[data-mid="${CSS.escape(id)}"]`);
  if (!el) return false;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1300);
  return true;
}
function jumpToMessage(id) {
  const el = document.querySelector(`.msg-row[data-mid="${CSS.escape(id)}"]`);
  const box = $('#messages');
  if (el && box) { scrollMessageInBox(el, box, 'center'); flashMessage(id); }
  else toast('这条消息在更早的历史记录里');
}

// 引用回复条
function renderReplyBar() {
  const bar = $('#replyBar'); if (!bar) return;
  const m = state.replyTo;
  if (!m) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
  const txt = String(m.text || (m.type === 'image' ? '[图片]' : m.type === 'video' ? '[视频]' : m.type === 'audio' ? '[语音]' : m.type === 'document' ? '[文档]' : '消息')).slice(0, 140);
  bar.innerHTML = `<div class="reply-info"><span class="reply-tag">回复 ${m.dir === 'out' ? '我方' : '客户'}</span><span class="reply-txt">${esc(txt)}</span></div><button class="icon-btn sm" id="replyCancel" title="取消回复">✕</button>`;
  bar.classList.remove('hidden');
  $('#replyCancel')?.addEventListener('click', () => { state.replyTo = null; renderReplyBar(); });
}

async function retryCurrentMedia(id) {
  const mid = String(id || '');
  const jid = state.currentJid;
  if (!jid || !mid || state.mediaLoading.has(mid)) return;
  state.mediaLoading.add(mid);
  renderMessages();
  try {
    const r = await api(`/api/messages/${encodeURIComponent(mid)}/media`, { method: 'POST' });
    if (!r || !r.media) throw new Error(r?.error || '获取原文件失败');
    const tc = state.threadCache.get(jid);
    if (state.currentJid === jid) {
      const target = state.messages.find((x) => String(x.id) === mid);
      if (target) target.media = r.media;
      if (tc) { tc.messages = state.messages; schedulePersistThread(jid); }
      state.msgSig = '';
      renderMessages();
    } else if (tc && Array.isArray(tc.messages)) {
      // 请求返回前已切走会话：只更新原会话缓存，绝不触碰当前会话的消息数组
      const target = tc.messages.find((x) => String(x.id) === mid);
      if (target) target.media = r.media;
      schedulePersistThread(jid);
    }
    toast(r.cached ? '原文件已加载' : '原文件已从手机获取');
  } catch (e) {
    toast(e.message || '获取原文件失败');
  } finally {
    state.mediaLoading.delete(mid);
    if (state.currentJid === jid) renderMessages();
  }
}

function renderOlderHistoryBtn() {
  const btn = $('#btnOlderHistory');
  if (!btn) return;
  const hasChat = !!state.currentJid;
  btn.classList.toggle('hidden', !hasChat);
  btn.disabled = !!state.olderHistoryLoading || !state.messages.length;
  btn.textContent = state.olderHistoryLoading ? '…' : '⏳';
  const tip = !hasChat ? '从手机加载更早聊天记录'
    : state.olderHistoryLoading ? '正在从手机加载更早记录…'
      : !state.messages.length ? '当前会话暂无消息' : '从手机加载更早聊天记录（也可向上滑到顶部自动加载）';
  if (btn.title !== tip) btn.title = tip;
  btn.setAttribute('aria-label', tip);
}

/** 合并更早消息到当前窗口（去重 + 稳定排序），并同步到会话缓存；返回新增条数 */
function mergeOlderMessages(jid, list) {
  if (state.currentJid !== jid) return 0; // 防止切换会话后旧请求把消息混入新会话
  const cur = Array.isArray(state.messages) ? state.messages : [];
  const have = new Set(cur.map((m) => m && m.id));
  const fresh = (Array.isArray(list) ? list : []).filter((m) => m && m.id && !have.has(m.id));
  if (!fresh.length) return 0;
  state.messages = [...fresh, ...cur].sort((a, b) => (Number(a.ts) - Number(b.ts)) || ((Number(a._rid) || 0) - (Number(b._rid) || 0)));
  const tc = state.threadCache.get(jid);
  if (tc) { tc.messages = state.messages; schedulePersistThread(jid); }
  return fresh.length;
}

/**
 * 按需加载更早聊天记录：
 * 1) 先翻本地已同步的轻量档案（毫秒级，不碰手机）；
 * 2) 本地翻完后再向手机请求更早一批（50 条，媒体不预下载）；
 * 3) 插入后用 scrollHeight 差值保持当前阅读位置不跳动。
 */
async function loadOlderHistory(auto = false) {
  const jid = state.currentJid;
  if (!jid || state.olderHistoryLoading) return;
  if (auto) {
    if (state.noOlderJid === jid) return;
    if (Date.now() < (Number(state.suppressOlderAutoUntil) || 0)) return;
    if (Date.now() - (Number(state.lastOlderAttemptAt) || 0) < 6000) return;
  }
  const oldest = state.messages[0];
  if (!oldest || !oldest.ts) { if (!auto) toast('当前没有可继续加载的历史游标'); return; }
  const beforeTs = oldest.ts;
  const beforeRid = Number(oldest._rid) || 0;
  const reqSeq = (state.olderHistorySeq = (Number(state.olderHistorySeq) || 0) + 1);
  state.lastOlderAttemptAt = Date.now();
  state.olderHistoryLoading = true;
  renderOlderHistoryBtn();
  const box = $('#messages');
  const prevH = box ? box.scrollHeight : 0;
  const prevTop = box ? box.scrollTop : 0;
  let added = 0;
  try {
    let r = await api(`/api/contacts/${encodeURIComponent(jid)}/messages?beforeTs=${encodeURIComponent(beforeTs)}&beforeRid=${encodeURIComponent(beforeRid)}&limit=100`);
    if (state.currentJid !== jid || state.olderHistorySeq !== reqSeq) return;
    added = mergeOlderMessages(jid, r && r.messages);
    if (!added) {
      if (!auto) toast('正在从手机请求更早记录…');
      const hr = await api(`/api/contacts/${encodeURIComponent(jid)}/older-history`, { method: 'POST', body: { count: 50 } });
      if (state.currentJid !== jid || state.olderHistorySeq !== reqSeq) return;
      if (!hr || !hr.ok) {
        if (!auto) toast((hr && hr.error) || '没有更早记录了');
        if (!hr || (!hr.timeout && !hr.busy)) state.noOlderJid = jid;
        return;
      }
      r = await api(`/api/contacts/${encodeURIComponent(jid)}/messages?beforeTs=${encodeURIComponent(beforeTs)}&beforeRid=${encodeURIComponent(beforeRid)}&limit=100`);
      if (state.currentJid !== jid || state.olderHistorySeq !== reqSeq) return;
      added = mergeOlderMessages(jid, r && r.messages);
      if (!added) {
        state.noOlderJid = jid;
        if (!auto) toast(Number(hr.added) > 0 ? '手机已返回更早记录，但未匹配到当前可见窗口' : '手机上也没有更早记录了');
        return;
      }
      state.noOlderJid = '';
    }
    if (state.currentJid !== jid || state.olderHistorySeq !== reqSeq) return;
    state.msgSig = '';
    state.threadMsgSig = '';
    stickBottom = false;
    renderMessages();
    if (box) {
      requestAnimationFrame(() => {
        if (state.currentJid !== jid || state.olderHistorySeq !== reqSeq) return;
        const delta = box.scrollHeight - prevH;
        if (delta > 0) box.scrollTop = prevTop + delta;
        updateScrollBottomBtn();
        updateChatDateFloat();
      });
    }
    if (!auto) toast(`已加载 ${added} 条更早记录`);
  } catch (e) {
    if (!auto) toast(e.message || '加载更早记录失败');
  } finally {
    // 只有当前会话且仍是最新一次加载请求才清除 loading，避免旧请求/切换会话后误清状态
    if (state.currentJid === jid && state.olderHistorySeq === reqSeq) {
      state.olderHistoryLoading = false;
      renderOlderHistoryBtn();
    }
  }
}

// 气泡内「立即翻译」按钮：按条翻译，译文落库缓存，再点不会重复调模型
$('#messages').addEventListener('click', async (e) => {
  const retryBtn = e.target.closest('.media-retry');
  if (retryBtn) { e.preventDefault(); e.stopPropagation(); retryCurrentMedia(retryBtn.dataset.mediaRetry); return; }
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
    if (m && r.translated) {
      if (m.dir === 'out' && r.manual) markMsgManualTranslated(m);
      if (r.noNeed && m.dir === 'out') markMsgNoTranslate(m);
      m.translated = r.translated;
    }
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

// ---------- 发送（默认：中文自动翻译成客户语言后发送；direct=true 才原样发送） ----------
async function sendMessage(direct = false) {
  const input = $('#msgInput');
  const text = input.value.trim();
  const jid = state.currentJid;
  if (!text || !jid || state.sending) return;
  state.sending = true;
  $('#btnSend').disabled = true;
  $('#btnSendDirect').disabled = true;
  $('#btnSend').textContent = direct ? '发送中…' : '翻译发送中…';
  const replyMsg = state.replyTo;
  try {
    const res = await api('/api/send', { method: 'POST', body: { jid, text, replyTo: replyMsg?.id || '', direct: !!direct } });
    // 发送期间用户可能已切到别的会话：只更新原会话缓存，绝不把消息/清空动作打到新会话里
    if (state.currentJid !== jid) {
      state.threadCache.delete(jid);
      return;
    }
    if (input.value.trim() === text) { input.value = ''; input.style.height = 'auto'; }
    if (state.replyTo === replyMsg) { state.replyTo = null; renderReplyBar(); }
    closePops();
    // 立即把刚发的消息补到界面（不等下一轮刷新），体感更快
    const nowTs = Date.now();
    stickBottom = true;
    state.scrollUnread = 0;
    const optMsg = {
      id: res.id || `tmp-${nowTs}`, jid, dir: 'out', sender: 'human', type: 'text',
      text: res.sent || text, translated: res.original || text, media: '', ts: nowTs, wa_ts: nowTs,
      ack: 1, ack_ts: nowTs, reply_to: res.reply_to || '',
      meta: res.translated ? JSON.stringify({ human: 1, translated: 1, tgtLang: res.tgtLang || '' }) : 'orig',
    };
    // SSE 推送可能比 HTTP 响应先到：按 id 去重，已存在就原地更新，避免同一条消息渲染两遍
    const existing = res.id ? state.messages.find((x) => x.id === res.id) : null;
    if (existing) Object.assign(existing, optMsg);
    else state.messages.push(optMsg);
    renderMessages();
    state.threadSig = '';
    loadThread(true);
    fastPollThread(45000); // 发送后短时高频刷新回执，让双灰勾→绿勾尽快显示
  } catch (e) {
    toast('发送失败：' + e.message);
  } finally {
    state.sending = false;
    $('#btnSend').disabled = false;
    $('#btnSendDirect').disabled = false;
    $('#btnSend').textContent = '发送';
  }
}
$('#btnSend').addEventListener('click', () => sendMessage(false));
$('#btnSendDirect').addEventListener('click', () => sendMessage(true));
$('#msgInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); }
});
$('#msgInput').addEventListener('input', (e) => {
  e.target.style.height = 'auto';
  e.target.style.height = Math.min(140, e.target.scrollHeight) + 'px';
});

// ---------- 消息菜单（右键 / 长按 / ⋯ 按钮） ----------
let msgMenuPos = null;
function openLightbox(url, name) {
  const box = $('#imgLightbox'), img = $('#ilImg'), dl = $('#ilDownload');
  if (!box || !img) return;
  img.src = url;
  if (dl) { dl.href = url; dl.setAttribute('download', name || 'image'); }
  box.classList.remove('hidden');
}
function closeLightbox() {
  const box = $('#imgLightbox'); if (!box || box.classList.contains('hidden')) return;
  box.classList.add('hidden');
  const img = $('#ilImg'); if (img) img.src = '';
}
$('#imgLightbox')?.addEventListener('click', (e) => {
  if (e.target.closest('#ilDownload')) return;
  if (e.target.closest('#ilClose') || e.target.id === 'imgLightbox' || e.target.classList.contains('il-stage')) closeLightbox();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeLightbox(); });
$('#messages').addEventListener('click', (e) => {
  const img = e.target.closest('.bubble-media:not(.sticker) img');
  if (!img) return;
  const a = img.closest('.bubble-media'); if (!a) return;
  e.preventDefault();
  const m = img.closest('.msg-row'); const mm = m && state.messages.find((x) => String(x.id) === String(m.dataset.mid));
  openLightbox(a.getAttribute('href') || img.src, (mm && (msgMeta(mm).fileName || mm.media)) || 'image');
});
function closeMsgMenu() { $('#msgMenu')?.classList.add('hidden'); }
function openMsgMenu(id, x, y) {
  const m = state.messages.find((z) => z.id === id);
  if (!m) return;
  const menu = $('#msgMenu');
  const rawText = String(m.text || '').trim();
  const trText = String(m.translated || '').trim();
  const hasAltText = msgHasMeaningfulTranslation(m) && !!trText && trText !== rawText;
  const canTrans = msgCanTranslate(m);
  // 人工直发的中文消息由服务器人工翻译后，译文是客户语言而不是中文；人工直发的英文消息译文才是中文
  let altLabel = '📋 复制译文（中文）';
  if (msgIsHumanOriginal(m)) altLabel = '📋 复制原文（中文）';
  else if (m.dir === 'out' && /[\u3400-\u9fff]/.test(rawText)) altLabel = '📋 复制译文（客户语言）';
  const items = [
    ['reply', '↩️ 回复'],
    ['copy', '📋 复制'],
    ...(hasAltText ? [['copy_alt', altLabel]] : []),
    ...(m.media ? [['download', m.type === 'document' ? '⬇ 下载文件' : '⬇ 下载媒体']] : []),
    ...(canTrans ? [['translate', '🌐 立即翻译']] : []),
    ['forward', '➡️ 转发'],
    [m.pinned ? 'unpin' : 'pin', m.pinned ? '📌 取消置顶' : '📌 置顶'],
    [m.starred ? 'unstar' : 'star', m.starred ? '★ 取消星标' : '☆ 添加星标'],
    ['delete', '🗑 删除（仅本地）'],
  ];
  menu.innerHTML = `
    <div class="mm-reacts">${QUICK_REACTIONS.map((e) => `<button class="mm-react${m.reaction === e ? ' active' : ''}" data-emoji="${e}">${e}</button>`).join('')}<button class="mm-react mm-react-x" data-emoji="" title="取消表情回应">✕</button></div>
    <div class="mm-list">${items.map(([act, label]) => `<button class="mm-item${act === 'delete' ? ' danger' : ''}" data-act="${act}">${label}</button>`).join('')}</div>`;
  menu.classList.remove('hidden');
  const rect = menu.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight;
  let left = Math.min(Math.max(8, x), vw - rect.width - 8);
  let top = y;
  if (top + rect.height > vh - 8) top = Math.max(8, y - rect.height);
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  msgMenuPos = { id };
  const onAct = async (act, extra) => {
    closeMsgMenu();
    if (act === 'react') {
      const emoji = m.reaction === extra ? '' : extra;
      try {
        const r = await api(`/api/messages/${encodeURIComponent(id)}/react`, { method: 'POST', body: { emoji } });
        m.reaction = r.reaction ?? emoji;
        state.threadSig = ''; renderMessages();
      } catch (err) { toast(err.message); }
    } else if (act === 'reply') {
      state.replyTo = m; renderReplyBar(); $('#msgInput')?.focus();
    } else if (act === 'copy' || act === 'copy_alt') {
      const txt = String((act === 'copy_alt' ? m.translated : (m.text || m.translated)) || '').trim();
      if (!txt) return toast(act === 'copy_alt' ? '没有可复制的第二行文字' : '没有可复制的文字');
      const doneMsg = act === 'copy_alt' ? (msgIsHumanOriginal(m) ? '已复制原文' : '已复制译文') : '已复制';
      try { await navigator.clipboard.writeText(txt); toast(doneMsg); }
      catch { const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); toast(doneMsg); } catch {} ta.remove(); }
    } else if (act === 'download') {
      if (!m.media) return toast('原文件还未加载，请先点“重新获取”');
      const fn = msgMeta(m).fileName || m.media;
      const a = document.createElement('a');
      a.href = `/api/media/${encodeURIComponent(m.media)}`;
      a.download = fn;
      document.body.appendChild(a); a.click(); a.remove();
      toast('开始下载');
    } else if (act === 'translate') {
      if (state.translating.has(id)) return;
      state.translating.add(id); renderMessages();
      try {
        const r = await api(`/api/messages/${encodeURIComponent(id)}/translate`, { method: 'POST' });
        if (r.translated) {
          if (m.dir === 'out' && r.manual) markMsgManualTranslated(m);
          if (r.noNeed && m.dir === 'out') markMsgNoTranslate(m);
          m.translated = r.translated;
        }
        state.threadSig = '';
      }
      catch (err) { toast(err.message || '翻译失败'); }
      finally { state.translating.delete(id); renderMessages(); }
    } else if (act === 'forward') {
      openForwardModal(id);
    } else if (act === 'pin' || act === 'unpin') {
      try {
        const val = act === 'pin' ? 1 : 0;
        await api(`/api/messages/${encodeURIComponent(id)}/pin`, { method: 'POST', body: { pinned: val } });
        m.pinned = val;
        if (val) { state.pinned = [m, ...state.pinned.filter((x) => x.id !== m.id)]; } else state.pinned = state.pinned.filter((x) => x.id !== m.id);
        state.threadSig = ''; renderMessages(); renderPinBar();
      } catch (err) { toast(err.message); }
    } else if (act === 'star' || act === 'unstar') {
      try {
        const val = act === 'star' ? 1 : 0;
        await api(`/api/messages/${encodeURIComponent(id)}/star`, { method: 'POST', body: { starred: val } });
        m.starred = val;
        state.starred = val ? [m, ...state.starred.filter((x) => x.id !== m.id)] : state.starred.filter((x) => x.id !== m.id);
        state.threadSig = ''; state.infoSig = ''; renderMessages(); renderInfoPanel();
      } catch (err) { toast(err.message); }
    } else if (act === 'delete') {
      if (!confirm('仅从本机工作台删除这条消息记录（不会撤回对方手机上的消息），确定吗？')) return;
      try {
        await api(`/api/messages/${encodeURIComponent(id)}`, { method: 'DELETE' });
        state.messages = state.messages.filter((x) => x.id !== id);
        state.starred = state.starred.filter((x) => x.id !== id);
        state.pinned = state.pinned.filter((x) => x.id !== id);
        state.threadSig = ''; state.infoSig = '';
        renderMessages(); renderPinBar(); renderInfoPanel();
        toast('已从本机删除');
      } catch (err) { toast(err.message); }
    }
  };
  menu.querySelectorAll('.mm-react').forEach((b) => b.addEventListener('click', (ev) => { ev.stopPropagation(); onAct('react', b.dataset.emoji); }));
  menu.querySelectorAll('.mm-item').forEach((b) => b.addEventListener('click', (ev) => { ev.stopPropagation(); onAct(b.dataset.act); }));
}
$('#messages').addEventListener('error', (e) => {
  const img = e.target;
  if (!img || img.tagName !== 'IMG') return;
  const box = img.closest('.bubble-media');
  if (!box || box.classList.contains('broken')) return;
  box.classList.add('broken');
  const sp = document.createElement('span');
  sp.className = 'media-fallback';
  sp.textContent = '图片无法加载（原图可能已过期）';
  box.replaceChildren(sp);
}, true);
$('#messages').addEventListener('click', (e) => {
  const quoteJump = e.target.closest('[data-quote-jump]');
  if (quoteJump && !e.target.closest('a')) {
    e.stopPropagation();
    jumpToMessage(quoteJump.dataset.quoteJump);
    return;
  }
  const more = e.target.closest('.msg-more');
  if (more) { e.stopPropagation(); const r = more.getBoundingClientRect(); openMsgMenu(more.dataset.more, r.left - 180, r.bottom + 4); return; }
  const react = e.target.closest('.reaction-chip');
  if (react) {
    const row = react.closest('.msg-row'); if (!row) return;
    const r = react.getBoundingClientRect(); openMsgMenu(row.dataset.mid, r.left, r.top - 10);
  }
});
$('#messages').addEventListener('contextmenu', (e) => {
  // 触屏设备保留系统长按选字/复制菜单；桌面端鼠标右键才呼出自定义消息菜单
  const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  const touch = (navigator.maxTouchPoints || 0) > 0 || 'ontouchstart' in window;
  if (coarse || touch) return;
  const row = e.target.closest('.msg-row');
  if (!row) return;
  if (e.target.closest('.bubble-text, .bubble .tr')) return; // 允许桌面端原生右键复制选中文本
  e.preventDefault();
  openMsgMenu(row.dataset.mid, e.clientX, e.clientY);
});
// 手机端长按交给系统原生选字/复制（菜单仍可通过消息右上角“⋯”按钮打开），不再拦截 touch 事件
document.addEventListener('click', (e) => {
  if (!e.target.closest('#msgMenu') && !e.target.closest('.msg-more') && !e.target.closest('.reaction-chip')) closeMsgMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  closeMsgMenu(); closePops();
  const modals = [...document.querySelectorAll('.modal:not(.hidden)')];
  if (!modals.length) return;
  const top = modals[modals.length - 1];
  if (top.id === 'kbEditModal') {
    if (state.kb.busy) return;
    state.kb.editing = null;
  }
  hideModal(top.id);
});
window.addEventListener('scroll', () => { if (!$('#msgMenu')?.classList.contains('hidden')) closeMsgMenu(); }, { passive: true, capture: true });

// ---------- AI 聊天建议 ----------
function renderSuggestBar() {
  const bar = $('#suggestBar'); if (!bar) return;
  if (!state.suggestOpen) {
    if (state.suggestSig !== '__hidden__') { state.suggestSig = '__hidden__'; bar.classList.add('hidden'); bar.innerHTML = ''; }
    return;
  }
  const rsig = `open|${state.currentJid || ''}|${state.suggestLoading ? 1 : 0}|${state.suggestError || ''}|${state.suggestLang || ''}|${JSON.stringify(state.suggestions || [])}`;
  if (rsig === state.suggestSig) return;
  state.suggestSig = rsig;
  let inner = '';
  if (state.suggestLoading) {
    inner = '<div class="sg-loading"><span class="spinner"></span> AI 正在结合客户资料与对话生成回复建议…</div>';
  } else if (state.suggestError) {
    inner = `<div class="sg-err">${esc(state.suggestError)} <button class="btn sm" id="suggestRetry">重试</button></div>`;
  } else if (!state.suggestions.length) {
    inner = '<div class="muted sm">点击「刷新」让 AI 生成回复建议</div>';
  } else {
    inner = state.suggestions.map((s, i) => `<button class="sg-item" data-si="${i}">
      <span class="sg-top"><span class="sg-label">${esc(s.label || ['建议 ' + (i + 1), '推进成交', '解答疑虑'][i] || '建议')}</span><span class="sg-zh">${esc(s.zh)}</span></span>
      ${s.target && s.target !== s.zh ? `<span class="sg-target">${esc((state.suggestLang || '').toUpperCase())} · ${esc(s.target)}</span>` : ''}
    </button>`).join('');
  }
  bar.innerHTML = `<div class="sg-head"><span class="sg-title">✨ AI 聊天建议</span><span class="muted sm">点击填入输入框，可直接修改后发送</span>
    <button class="icon-btn sm" id="suggestRefresh" title="刷新建议">↻</button><button class="icon-btn sm" id="suggestClose" title="关闭">✕</button></div>
    <div class="sg-body">${inner}</div>`;
  bar.classList.remove('hidden');
  $('#suggestRefresh')?.addEventListener('click', () => loadSuggestions(true));
  $('#suggestRetry')?.addEventListener('click', () => loadSuggestions(true));
  $('#suggestClose')?.addEventListener('click', () => { state.suggestOpen = false; renderSuggestBar(); });
  bar.querySelectorAll('.sg-item').forEach((b) => b.addEventListener('click', () => {
    const s = state.suggestions[Number(b.dataset.si)];
    if (!s) return;
    const input = $('#msgInput');
    // 建议卡片上已给出客户语言译文时，默认填入客户语言（如英文），绝不把中文主文案填进输入框
    const rawTarget = String(s.target || '').trim();
    const targetText = rawTarget && !/[\u3400-\u9fff]/.test(rawTarget) ? rawTarget : '';
    if (!targetText && /[\u3400-\u9fff]/.test(String(s.zh || '')) && String(state.suggestLang || 'en') !== 'zh') {
      toast('该条建议缺少客户语言译文，正在重新生成…');
      loadSuggestions(true);
      return;
    }
    input.value = targetText || s.zh;
    input.focus();
    input.dispatchEvent(new Event('input'));
    toast(targetText ? `已填入 ${String(state.suggestLang || 'EN').toUpperCase()} 建议，可直接发送或修改` : '已填入建议，点「发送」自动翻译成客户语言并发出');
  }));
}
async function loadSuggestions(force = false) {
  const jid = state.currentJid; if (!jid) return;
  if (state.suggestLoading && !force) return;
  const lastIn = [...state.messages].reverse().find((m) => m.dir === 'in');
  const key = `${jid}:${lastIn?.id || 'latest'}`;
  if (!force && state.suggestCache.has(key)) {
    state.suggestions = state.suggestCache.get(key);
    const cl = String(state.contact?.lang || '').toLowerCase();
    state.suggestLang = cl && cl !== 'zh' ? cl : 'en';
    state.suggestError = '';
    state.suggestOpen = true; state.suggestSig = key;
    renderSuggestBar();
    return;
  }
  const mySeq = ++state.suggestSeq;
  state.suggestOpen = true;
  state.suggestLoading = true;
  state.suggestError = '';
  state.suggestSig = key;
  renderSuggestBar();
  try {
    const r = await api(`/api/contacts/${encodeURIComponent(jid)}/suggest`, { method: 'POST', body: {} });
    if (state.currentJid !== jid || mySeq !== state.suggestSeq) return;
    state.suggestions = r.suggestions || [];
    state.suggestLang = r.lang || state.contact?.lang || 'en';
    state.suggestCache.set(key, state.suggestions);
    if (state.suggestCache.size > 40) { const k0 = state.suggestCache.keys().next().value; state.suggestCache.delete(k0); }
    saveSuggestCache();
  } catch (e) {
    if (state.currentJid !== jid || mySeq !== state.suggestSeq) return;
    state.suggestError = e.message || '生成失败';
    state.suggestTried.add(key);
  } finally {
    if (mySeq === state.suggestSeq) {
      state.suggestLoading = false;
      if (state.currentJid === jid) renderSuggestBar();
    }
  }
}
// 注意：AI 聊天建议只能由用户主动点击「✨ 建议」触发，切换客户 / 打开历史对话 / 收到消息都不自动弹出
$('#btnSuggest').addEventListener('click', () => {
  if (state.suggestOpen) { state.suggestOpen = false; renderSuggestBar(); return; }
  if (state.suggestions.length) { state.suggestOpen = true; renderSuggestBar(); return; }
  loadSuggestions(false);
});

// ---------- 附件 / 表情 / 快捷回复 ----------
// 弹出菜单挂到 body 并使用 fixed 动态锚定触发按钮，彻底避免被输入区裁剪或位置跑偏
const COMPOSER_POP_IDS = ['attachMenu', 'emojiPanel', 'quickPanel'];
const composerPopAnchors = new Map();
function ensureComposerPopsInBody() {
  for (const id of COMPOSER_POP_IDS) { const el = document.getElementById(id); if (el && el.parentElement !== document.body) document.body.appendChild(el); }
}
function positionComposerPop(el, anchor, settled) {
  if (!el || el.classList.contains('hidden')) return;
  const trigger = anchor || composerPopAnchors.get(el) || $('#btnAttach');
  if (anchor) composerPopAnchors.set(el, anchor);
  if (!trigger) return;
  const r = trigger.getBoundingClientRect();
  const vv = window.visualViewport;
  const layoutW = document.documentElement.clientWidth || window.innerWidth;
  const layoutH = document.documentElement.clientHeight || window.innerHeight;
  const vw = Math.min(layoutW, vv && vv.width ? vv.width : layoutW);
  const vh = Math.min(layoutH, vv && vv.height ? vv.height : layoutH);
  const ox = vv ? vv.offsetLeft : 0, oy = vv ? vv.offsetTop : 0;
  const gap = 10, pad = 8;
  el.style.position = 'fixed'; el.style.right = 'auto'; el.style.bottom = 'auto';
  // 先解除旧 max-height 限制再取自然尺寸，避免 max-height 裁剪把测量高度压小、导致面板压住触发按钮
  el.style.maxWidth = Math.max(120, Math.floor(vw - pad * 2)) + 'px';
  el.style.maxHeight = 'none';
  const pw = Math.min(el.offsetWidth || 200, vw - pad * 2);
  const ph = el.offsetHeight || 0;
  let left;
  if (el.id === 'quickPanel') {
    const cm = document.querySelector('#chatView .composer-main');
    const cr = cm ? cm.getBoundingClientRect() : r;
    left = cr.left + 6;
  } else if (el.id === 'attachMenu') {
    left = r.left;
  } else {
    left = r.left - 8;
  }
  left = Math.max(ox + pad, Math.min(left, ox + vw - pw - pad));
  let top = r.top - ph - gap;
  let placement = 'top';
  if (top < oy + pad) { placement = 'bottom'; top = r.bottom + gap; }
  if (top + ph > oy + vh - pad) top = Math.max(oy + pad, oy + vh - ph - pad);
  el.dataset.placement = placement;
  el.style.left = Math.round(left) + 'px';
  el.style.top = Math.round(top) + 'px';
  el.style.maxHeight = Math.max(80, Math.floor((placement === 'top' ? r.top - gap - pad - oy : oy + vh - gap - pad - r.bottom))) + 'px';
  // 部分布局（如移动端滚动条/动态内容）会在打开后的下一帧微调输入栏位置，补一次结算校正
  if (!settled) requestAnimationFrame(() => { if (!el.classList.contains('hidden')) positionComposerPop(el, undefined, true); });
}
let composerPopRaf = 0;
function repositionOpenComposerPops() {
  if (composerPopRaf) return;
  composerPopRaf = requestAnimationFrame(() => {
    composerPopRaf = 0;
    for (const id of COMPOSER_POP_IDS) { const el = document.getElementById(id); if (el && !el.classList.contains('hidden')) positionComposerPop(el); }
  });
}
ensureComposerPopsInBody();
// 移动端锁定缩放：阻止 iOS 手势缩放与双指触摸缩放（输入框字号同时在 CSS 中固定为 16px，避免聚焦自动放大）
if (!window.__wsaiZoomLock) {
  window.__wsaiZoomLock = true;
  try { document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false }); } catch {}
  try { document.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false }); } catch {}
  document.addEventListener('touchmove', (e) => { if (e.touches && e.touches.length > 1) e.preventDefault(); }, { passive: false });
  document.addEventListener('dblclick', (e) => { if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches && e.target && e.target.closest && e.target.closest('button, .chip')) e.preventDefault(); }, { passive: false });
}
for (const ev of ['resize', 'orientationchange']) window.addEventListener(ev, repositionOpenComposerPops, { passive: true });
// 弹出菜单挂载在 body 且 fixed 定位，聊天记录/会话列表滚动不会移动输入区与触发按钮，无需监听内部滚动
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', repositionOpenComposerPops, { passive: true });
  window.visualViewport.addEventListener('scroll', repositionOpenComposerPops, { passive: true });
}
// 移动端软键盘适配：把应用外壳与全屏聊天层贴合 visualViewport 的可视区域。
// iOS Safari 键盘只缩小 visualViewport 而不改 100dvh，Android Chrome 默认也只缩可视视口；
// 因此用可视视口高度/偏移驱动 CSS 变量，并在键盘动画各阶段补一次同步，确保底部输入框始终可见。
let appViewportRaf = 0;
let appViewportTimers = [];
let lastAppViewport = { h: 0, top: 0, kb: false };
function syncAppViewportHeight() {
  const root = document.documentElement;
  if (!root) return;
  const vv = window.visualViewport;
  const layoutH = window.innerHeight || root.clientHeight || 0;
  const rawH = vv && vv.height ? vv.height : layoutH;
  const visibleH = Math.max(1, Math.round(rawH || 1));
  const visibleTop = Math.max(0, Math.round(vv && vv.offsetTop ? vv.offsetTop : 0));
  const keyboardInset = vv ? Math.max(0, layoutH - vv.height) : 0;
  const kbOpen = keyboardInset > 100;
  if (lastAppViewport.h === visibleH && lastAppViewport.top === visibleTop && lastAppViewport.kb === kbOpen) return;
  lastAppViewport = { h: visibleH, top: visibleTop, kb: kbOpen };
  root.style.setProperty('--wsai-app-h', visibleH + 'px');
  root.style.setProperty('--wsai-app-top', visibleTop + 'px');
  root.classList.toggle('wsai-kb-open', kbOpen);
}
function scheduleAppViewportSync() {
  if (appViewportRaf) cancelAnimationFrame(appViewportRaf);
  appViewportRaf = requestAnimationFrame(() => { appViewportRaf = 0; syncAppViewportHeight(); });
  for (const timer of appViewportTimers) clearTimeout(timer);
  appViewportTimers = [120, 320].map((ms) => setTimeout(syncAppViewportHeight, ms));
}
function isEditableFocusTarget(target) {
  return !!(target && target.matches && target.matches('input, textarea, select, [contenteditable="true"]'));
}
syncAppViewportHeight();
window.addEventListener('resize', scheduleAppViewportSync, { passive: true });
window.addEventListener('orientationchange', scheduleAppViewportSync, { passive: true });
window.addEventListener('pageshow', scheduleAppViewportSync, { passive: true });
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', scheduleAppViewportSync, { passive: true });
  window.visualViewport.addEventListener('scroll', scheduleAppViewportSync, { passive: true });
}
document.addEventListener('focusin', (e) => { if (isEditableFocusTarget(e.target)) scheduleAppViewportSync(); }, true);
document.addEventListener('focusout', (e) => { if (isEditableFocusTarget(e.target)) scheduleAppViewportSync(); }, true);
if (window.ResizeObserver) {
  const cm = document.querySelector('#chatView .composer-main');
  if (cm) new ResizeObserver(repositionOpenComposerPops).observe(cm);
}
function insertAtCursor(text) {
  const el = $('#msgInput');
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  el.value = el.value.slice(0, start) + text + el.value.slice(end);
  el.selectionStart = el.selectionEnd = start + text.length;
  el.focus();
  el.dispatchEvent(new Event('input'));
}
$('#btnEmoji').addEventListener('click', (e) => {
  e.stopPropagation();
  $('#attachMenu').classList.add('hidden');
  $('#quickPanel').classList.add('hidden');
  const panel = $('#emojiPanel');
  if (!panel.dataset.ready) renderEmojiPanel();
  panel.classList.toggle('hidden');
  if (!panel.classList.contains('hidden')) positionComposerPop(panel, $('#btnEmoji'));
});
$('#emojiPanel').addEventListener('click', (e) => {
  const tab = e.target.closest('.emoji-tab');
  if (tab) { emojiGroup = tab.dataset.eg || 'all'; renderEmojiPanel(); positionComposerPop($('#emojiPanel'), $('#btnEmoji'), true); return; }
  const b = e.target.closest('.emoji-btn'); if (!b) return;
  insertAtCursor(b.textContent);
});
$('#btnAttach').addEventListener('click', (e) => {
  e.stopPropagation();
  $('#emojiPanel').classList.add('hidden');
  $('#quickPanel').classList.add('hidden');
  const menu = $('#attachMenu');
  menu.classList.toggle('hidden');
  if (!menu.classList.contains('hidden')) positionComposerPop(menu, $('#btnAttach'));
});
$('#attachMenu').addEventListener('click', (e) => {
  const b = e.target.closest('[data-attach]'); if (!b) return;
  const a = b.dataset.attach;
  $('#attachMenu').classList.add('hidden');
  if (a === 'media') $('#fileImage').click();
  else if (a === 'gif') $('#fileGif').click();
  else if (a === 'doc') $('#fileDoc').click();
  else if (a === 'audio') $('#fileAudio').click();
  else if (a === 'sticker') $('#fileSticker').click();
  else if (a === 'contact') openWaSendModal('contact');
  else if (a === 'poll') openWaSendModal('poll');
  else if (a === 'location') openWaSendModal('location');
  else if (a === 'quick') openQuickPanel();
});
const FILE_LIMIT_MB = { document: 200, image: 100, video: 100, audio: 32, sticker: 8 };
function fileLimitMb(kind) { return FILE_LIMIT_MB[kind] || 200; }
function fileKindLabel(kind) { return ({ image: '照片', video: '视频', audio: '音频', document: '文档', sticker: '贴纸' })[kind] || '文件'; }
function kindOfFile(file, forceKind = '') {
  if (forceKind === 'document' || forceKind === 'audio' || forceKind === 'sticker') return forceKind;
  const t = String(file?.type || '').toLowerCase();
  const nm = String(file?.name || '').toLowerCase();
  if (forceKind !== 'media') {
    if (t.startsWith('image/')) return 'image';
    if (t.startsWith('video/')) return 'video';
    if (t.startsWith('audio/')) return 'audio';
  }
  if (t.startsWith('video/') || /\.(mp4|mov|3gp|webm|mkv|avi)$/i.test(nm)) return 'video';
  if (t.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif|bmp|heic|heif|svg)$/i.test(nm)) return 'image';
  if (t.startsWith('audio/') || /\.(mp3|ogg|oga|m4a|wav|aac|amr|opus)$/i.test(nm)) return 'audio';
  return 'document';
}
function queueFiles(fileList, opts = {}) {
  if (!state.currentJid) return toast('请先选择一个会话');
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;
  const incoming = [];
  for (const f of files) {
    const kind = kindOfFile(f, opts.forceKind || '');
    const mb = fileLimitMb(kind);
    if (f.size > mb * 1024 * 1024) { toast(`${f.name || '文件'} 过大（${fileKindLabel(kind)}最多 ${mb}MB）`); continue; }
    const previewUrl = (kind === 'image' || kind === 'video' || kind === 'audio') ? URL.createObjectURL(f) : '';
    incoming.push({ file: f, kind, previewUrl });
  }
  if (!incoming.length) return;
  const opened = !$('#uploadModal').classList.contains('hidden') && state.upload && state.upload.targetJid === state.currentJid;
  if (opened) { state.upload.items.push(...incoming); renderUploadModal(); return; }
  openUploadModal(incoming);
}
function onPickFile(e, forceKind) {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  if (!files.length) return;
  if (forceKind === 'sticker') {
    makeStickerFile(files[0]).then((f) => { if (f) queueFiles([f], { forceKind: 'sticker' }); }).catch(() => toast('贴纸生成失败'));
    return;
  }
  queueFiles(files, { forceKind: forceKind || '' });
}
async function makeStickerFile(file) {
  const base = String(file.name || 'sticker').replace(/\.[^.]+$/, '');
  try {
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const max = 512;
    const scale = Math.min(max / img.width, max / img.height, 1);
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const c = document.createElement('canvas'); c.width = 512; c.height = 512;
    const ctx = c.getContext('2d'); ctx.clearRect(0, 0, 512, 512);
    ctx.drawImage(img, (512 - w) / 2, (512 - h) / 2, w, h);
    URL.revokeObjectURL(url);
    const blob = await new Promise((r) => c.toBlob(r, 'image/webp', 0.92));
    if (blob) return new File([blob], `${base}.webp`, { type: 'image/webp' });
  } catch {}
  return new File([file], `${base}.webp`, { type: file.type || 'image/webp' });
}
$('#fileImage').addEventListener('change', (e) => onPickFile(e, 'media'));
$('#fileGif').addEventListener('change', (e) => onPickFile(e, 'media'));
$('#fileDoc').addEventListener('change', (e) => onPickFile(e, 'document'));
$('#fileAudio').addEventListener('change', (e) => onPickFile(e, 'audio'));
$('#fileSticker').addEventListener('change', (e) => onPickFile(e, 'sticker'));
$('#fileAny').addEventListener('change', (e) => onPickFile(e, ''));

// 输入框/聊天区 Ctrl+V 粘贴任意文件（截图、PDF、Excel、Word…）→ 弹出预览窗口 → 可附一句话 → 发送
function collectPastedFiles(cd) {
  const files = []; const seen = new Set();
  const add = (f) => { if (!f) return; const k = `${f.name || ''}|${f.size}|${f.type || ''}`; if (seen.has(k)) return; seen.add(k); files.push(f); };
  for (const it of cd.items || []) {
    if (it.kind !== 'file') continue;
    try { const f = it.getAsFile(); if (f) add(f); } catch {}
  }
  for (const f of cd.files || []) add(f);
  return files;
}
function isFilePasteTarget(el) {
  if (!el) return true;
  if (el.id === 'msgInput') return true;
  const tag = String(el.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || el.isContentEditable) return false;
  return true;
}
document.addEventListener('paste', (e) => {
  if (!state.currentJid) return;
  const el = e.target && e.target.nodeType === 1 ? e.target : document.activeElement;
  if (!isFilePasteTarget(el)) return;
  const cd = e.clipboardData;
  if (!cd) return;
  const files = collectPastedFiles(cd);
  if (!files.length) return; // 普通文字粘贴不受影响
  e.preventDefault();
  const d = new Date(); const pad = (n) => String(n).padStart(2, '0');
  const suffix = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const named = files.map((f, i) => {
    if (f.name && f.name !== 'image.png') return f;
    if (/^image\//i.test(f.type || '')) {
      const ext = (String(f.type).split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
      const nm = `paste-${suffix}${files.length > 1 ? `-${i + 1}` : ''}.${ext}`;
      try { return new File([f], nm, { type: f.type || 'image/png' }); } catch { return f; }
    }
    return f;
  });
  queueFiles(named);
  toast(files.length > 1 ? `已粘贴 ${files.length} 个文件，可写说明后发送` : '已粘贴文件，可写一句说明后发送');
});

// 拖拽文件到聊天区任意位置：松手弹出预览框（和 WhatsApp Web 一致）
(function setupDropZone() {
  if (window.__wsaiDropInit) return; window.__wsaiDropInit = 1;
  let depth = 0;
  const hasFiles = (e) => Array.from((e.dataTransfer && e.dataTransfer.types) || []).includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!state.currentJid || !hasFiles(e)) return;
    e.preventDefault(); depth++;
    const ov = $('#dropOverlay'); if (ov) ov.classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => {
    if (!state.currentJid || !hasFiles(e)) return;
    e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) $('#dropOverlay')?.classList.add('hidden');
  });
  window.addEventListener('drop', (e) => {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length || !state.currentJid) return;
    e.preventDefault(); depth = 0;
    $('#dropOverlay')?.classList.add('hidden');
    queueFiles(files);
  });
})();

function revokeUploadUrls(u) {
  if (!u || !Array.isArray(u.items)) return;
  for (const it of u.items) { if (it.previewUrl) try { URL.revokeObjectURL(it.previewUrl); } catch {} }
}
function openUploadModal(items) {
  closePops();
  if (state.upload) revokeUploadUrls(state.upload);
  state.upload = { items: Array.isArray(items) ? items : [items], targetJid: state.currentJid, replyTo: state.replyTo || null, captionUsed: false, replyUsed: false };
  renderUploadModal();
  showModal('uploadModal');
}
function uploadItemThumb(it) {
  const f = it.file || {};
  const info = fileKindInfo(f.name || '', f.type || '');
  if (it.kind === 'image' || it.kind === 'sticker') return `<div class="up-thumb"><img src="${it.previewUrl || ''}" alt=""></div>`;
  if (it.kind === 'video') return `<div class="up-thumb"><video src="${it.previewUrl || ''}" muted playsinline></video></div>`;
  if (it.kind === 'audio') return `<div class="up-thumb audio"><span>🎵</span></div>`;
  return `<div class="up-thumb file ${info.cls}"><span>${info.ic}</span><small>${esc(info.label)}</small></div>`;
}
function renderUploadModal() {
  const u = state.upload;
  if (!u || !u.items.length) return;
  const n = u.items.length;
  const singleLabel = fileKindLabel(u.items[0].kind);
  const title = n === 1 ? `发送${singleLabel}` : `发送 ${n} 个文件`;
  $('#uploadTitle').textContent = title;
  const prevCap = u.captionUsed ? '' : ($('#upCaption')?.value || '');
  const prevDirect = !!$('#upDirect')?.checked;
  const showReply = u.replyTo && !u.replyUsed;
  const listHtml = `<div class="up-list">${u.items.map((it, idx) => {
    const f = it.file || {};
    const info = fileKindInfo(f.name || '', f.type || '');
    return `<div class="up-item" data-idx="${idx}">
      ${uploadItemThumb(it)}
      <div class="up-item-meta"><b title="${esc(f.name || '')}">${esc(f.name || singleLabel)}</b><span>${esc(fmtBytes(f.size || 0))}${it.kind === 'sticker' ? ' · 将作为贴纸发送' : it.kind === 'document' ? ` · ${esc(info.label)} 文件 · 点击下载` : it.kind === 'image' ? ' · 图片（可直接预览）' : ''}</span></div>
      ${n > 1 ? `<button class="icon-btn sm up-rm" data-rm="${idx}" title="移除">✕</button>` : ''}
    </div>`;
  }).join('')}</div>`;
  $('#uploadBody').innerHTML = `${listHtml}
    <div class="up-add-row"><button class="btn sm" id="upAddMore" type="button">＋ 继续添加文件</button><span class="muted sm">支持 PDF / Excel / Word / 图片 / 视频 / 压缩包，文档最大 200MB</span></div>
    ${showReply ? `<div class="up-reply">↩️ 将附带引用：${esc(String(u.replyTo.text || '消息').slice(0, 80))}</div>` : ''}
    <label class="pf-row col"><span>${u.captionUsed ? '说明文字已随前面已发送的文件发出，不会重复发送' : `说明文字（可选，中文会自动翻译成客户语言${n > 1 ? '；多个文件时附在第一个文件上' : ''}）`}</span><textarea id="upCaption" rows="2" maxlength="1000" placeholder="${u.captionUsed ? '已发送过说明文字' : '给客户说点什么…'}"${u.captionUsed ? ' disabled' : ''}>${esc(prevCap)}</textarea></label>
    <label class="pf-check"><input type="checkbox" id="upDirect"${prevDirect ? ' checked' : ''}> 直接发送原文（不翻译）</label>
    <div class="modal-foot">
      <span id="upMsg" class="muted"></span>
      <button class="btn" id="upCancel" type="button">取消</button>
      <button class="btn primary" id="upSend" type="button">${esc(n === 1 ? `发送${singleLabel}` : `发送 ${n} 个文件`)}</button>
    </div>`;
  $('#upCancel').onclick = () => hideModal('uploadModal');
  $('#upAddMore').onclick = () => $('#fileAny').click();
  $('#uploadBody').querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
    const idx = Number(b.dataset.rm);
    const it = u.items[idx]; if (!it) return;
    if (it.previewUrl) try { URL.revokeObjectURL(it.previewUrl); } catch {}
    u.items.splice(idx, 1);
    if (!u.items.length) { hideModal('uploadModal'); return; }
    renderUploadModal();
  }));
  $('#upSend').onclick = async () => {
    const btn = $('#upSend'); if (btn.disabled) return;
    const caption = u.captionUsed ? '' : ($('#upCaption')?.value || '').trim();
    const direct = !!$('#upDirect')?.checked;
    const jid = u.targetJid || state.currentJid;
    const total = u.items.length;
    const sendLabel = total === 1 ? singleLabel : `发送 ${total} 个文件`;
    let sentCount = 0, lastId = '';
    btn.disabled = true; $('#upCancel').disabled = true;
    try {
      for (let i = 0; i < u.items.length; i++) {
        const it = u.items[i];
        btn.textContent = total > 1 ? `发送中 ${i + 1}/${total}…` : '发送中…';
        const msgEl = $('#upMsg'); if (msgEl) msgEl.textContent = `正在上传：${it.file.name || singleLabel}`;
        const fd = new FormData();
        fd.append('jid', jid);
        fd.append('kind', it.kind);
        fd.append('file', it.file, it.file.name || `${it.kind}.bin`);
        fd.append('caption', i === 0 ? caption : '');
        fd.append('direct', direct ? '1' : '0');
        fd.append('replyTo', i === 0 && !u.replyUsed ? (u.replyTo?.id || '') : '');
        const r = await api('/api/send-media', { method: 'POST', body: fd });
        sentCount++;
        if (r?.id) lastId = r.id;
      }
      if (state.currentJid === jid && state.replyTo && state.replyTo === u.replyTo) { state.replyTo = null; renderReplyBar(); }
      hideModal('uploadModal');
      toast(total > 1 ? `已发送 ${total} 个文件` : `已发送${singleLabel}`);
      if (state.currentJid !== jid) { state.threadCache.delete(jid); return; }
      state.threadSig = '';
      await loadThread(true);
      requestAnimationFrame(() => {
        const box = $('#messages');
        stickBottom = true;
        if (box) { pinToBottom(box); }
        lockOuterScroll();
        if (lastId) flashMessage(lastId);
        requestAnimationFrame(() => { if (box) pinToBottom(box); lockOuterScroll(); });
      });
    } catch (e) {
      // 部分成功：只保留尚未发出的文件，避免重复发送
      u.items = u.items.slice(sentCount);
      if (sentCount > 0) {
        // 说明文字和引用只随第一个文件发一次；剩余文件重试时绝不重复附带
        u.captionUsed = true; u.replyUsed = true;
        if (state.currentJid === jid && state.replyTo && state.replyTo === u.replyTo) { state.replyTo = null; renderReplyBar(); }
        if (state.currentJid === jid) { state.threadSig = ''; loadThread(true); }
        if (!u.items.length) { hideModal('uploadModal'); toast('已发送'); return; }
        renderUploadModal();
        const msgEl = $('#upMsg'); if (msgEl) msgEl.textContent = `已发送 ${sentCount} 个，剩余发送失败：${e.message || '发送失败'}`;
      } else {
        const msgEl = $('#upMsg'); if (msgEl) msgEl.textContent = e.message || '发送失败';
        btn.disabled = false; btn.textContent = sendLabel;
        const cbtn = $('#upCancel'); if (cbtn) cbtn.disabled = false;
      }
    }
  };
}

// ---------- WhatsApp 原生消息：联系人 / 投票 / 位置 ----------
function finishSpecialSend(jid, r, okMsg) {
  hideModal('waSendModal');
  toast(okMsg);
  if (state.currentJid !== jid) { state.threadCache.delete(jid); return; }
  state.threadSig = '';
  loadThread(true).then(() => {
    requestAnimationFrame(() => {
      const box = $('#messages'); if (box) pinToBottom(box);
      if (r?.id) flashMessage(r.id);
    });
  });
}
function openWaSendModal(type) {
  const jid = state.currentJid;
  if (!jid) return toast('请先选择一个会话');
  const title = $('#waSendTitle'), body = $('#waSendBody');
  const foot = (label) => `<div class="modal-foot"><span id="wsMsg" class="muted"></span><button class="btn" id="wsCancel" type="button">取消</button><button class="btn primary" id="wsSend" type="button">${label}</button></div>`;
  if (type === 'contact') {
    title.textContent = '发送联系人';
    body.innerHTML = `<div class="pf-row col"><span>联系人姓名</span><input id="wsName" maxlength="80" placeholder="如：仓库 / 同事 / 供应商名称"></div>
      <div class="pf-row col"><span>WhatsApp 号码（含国家区号）</span><input id="wsPhone" inputmode="tel" maxlength="20" placeholder="如：8613800000000"></div>${foot('发送联系人')}`;
    $('#wsCancel').onclick = () => hideModal('waSendModal');
    $('#wsSend').onclick = async () => {
      const name = ($('#wsName')?.value || '').trim(), phone = ($('#wsPhone')?.value || '').trim();
      if (!name || !phone) return toast('请填写联系人姓名和号码');
      const btn = $('#wsSend'); btn.disabled = true; btn.textContent = '发送中…';
      try { const r = await api('/api/send-contact', { method: 'POST', body: { jid, name, phone } }); finishSpecialSend(jid, r, '联系人卡片已发送'); }
      catch (e) { $('#wsMsg').textContent = e.message || '发送失败'; btn.disabled = false; btn.textContent = '发送联系人'; }
    };
  } else if (type === 'poll') {
    title.textContent = '发送投票';
    body.innerHTML = `<div class="pf-row col"><span>投票问题</span><input id="wsQuestion" maxlength="200" placeholder="如：Which styles would you like to see first?"></div>
      <div class="pf-row col"><span>选项（每行一个，至少 2 个）</span><textarea id="wsOptions" rows="5" maxlength="1200" placeholder="Style A&#10;Style B&#10;Style C"></textarea></div>
      <p class="muted sm">投票会以 WhatsApp 原生投票卡片发送，客户可直接在手机上点选。</p>${foot('发送投票')}`;
    $('#wsCancel').onclick = () => hideModal('waSendModal');
    $('#wsSend').onclick = async () => {
      const question = ($('#wsQuestion')?.value || '').trim();
      const options = ($('#wsOptions')?.value || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      if (!question) return toast('请填写投票问题');
      if (options.length < 2) return toast('至少填写 2 个选项');
      const btn = $('#wsSend'); btn.disabled = true; btn.textContent = '发送中…';
      try { const r = await api('/api/send-poll', { method: 'POST', body: { jid, question, options } }); finishSpecialSend(jid, r, '投票已发送'); }
      catch (e) { $('#wsMsg').textContent = e.message || '发送失败'; btn.disabled = false; btn.textContent = '发送投票'; }
    };
  } else {
    title.textContent = '发送位置';
    body.innerHTML = `<div class="pf-row col"><span>地点名称</span><input id="wsLocName" maxlength="120" placeholder="如：Orient Carry Showroom"></div>
      <div class="pf-row col"><span>地址（可选）</span><input id="wsLocAddr" maxlength="240" placeholder="街道 / 城市 / 国家"></div>
      <div class="pf-row col"><span>经纬度</span><div class="loc-row"><input id="wsLat" inputmode="decimal" placeholder="纬度 如 37.0708"><input id="wsLng" inputmode="decimal" placeholder="经度 如 114.5048"><button class="btn sm" id="wsGeo" type="button">📍 用当前位置</button></div></div>${foot('发送位置')}`;
    $('#wsCancel').onclick = () => hideModal('waSendModal');
    $('#wsGeo').onclick = () => {
      if (!navigator.geolocation) return toast('当前浏览器不支持定位');
      $('#wsGeo').disabled = true; $('#wsGeo').textContent = '定位中…';
      navigator.geolocation.getCurrentPosition((pos) => {
        $('#wsLat').value = Number(pos.coords.latitude).toFixed(6);
        $('#wsLng').value = Number(pos.coords.longitude).toFixed(6);
        $('#wsGeo').disabled = false; $('#wsGeo').textContent = '📍 用当前位置';
      }, (err) => { toast('定位失败：' + (err.message || '请手动填写经纬度')); $('#wsGeo').disabled = false; $('#wsGeo').textContent = '📍 用当前位置'; }, { timeout: 10000 });
    };
    $('#wsSend').onclick = async () => {
      const lat = Number($('#wsLat')?.value), lng = Number($('#wsLng')?.value);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !$('#wsLat')?.value || !$('#wsLng')?.value) return toast('请填写正确的经纬度');
      const btn = $('#wsSend'); btn.disabled = true; btn.textContent = '发送中…';
      try {
        const r = await api('/api/send-location', { method: 'POST', body: { jid, lat, lng, name: $('#wsLocName')?.value || '', address: $('#wsLocAddr')?.value || '' } });
        finishSpecialSend(jid, r, '位置已发送');
      } catch (e) { $('#wsMsg').textContent = e.message || '发送失败'; btn.disabled = false; btn.textContent = '发送位置'; }
    };
  }
  showModal('waSendModal');
}

async function loadQuickReplies() {
  try { const r = await api('/api/quick-replies'); state.quickReplies = r.items || []; state.quickLoaded = true; } catch {}
}
async function openQuickPanel() {
  // 统一入口：打开右侧“快捷回复”工作台（默认全部，推荐按需加载；选卡→预览/改写→确认发送），不再直接插入输入框
  try { window.WSAIReplyLib?.openPanel?.(); } catch {}
  closePops();
}
function renderQuickPanel() {
  const p = $('#quickPanel'); if (!p || p.classList.contains('hidden')) return;
  const list = state.quickReplies || [];
  p.innerHTML = `<div class="qp-head"><span class="sg-title">⚡ 快捷回复</span><button class="icon-btn sm" id="qpClose" title="关闭">✕</button></div>
    <div class="qp-list">${list.length ? list.map((q) => `<div class="qp-item"><button class="qp-use" data-qid="${q.id}">${q.title ? `<b>${esc(q.title)}</b>` : ''}<span>${esc(q.content)}</span></button><button class="qp-del" data-delq="${q.id}" title="删除">✕</button></div>`).join('') : '<div class="muted sm" style="padding:8px">还没有快捷回复，在下面添加常用话术</div>'}</div>
    <div class="qp-add"><input id="qrTitle" maxlength="30" placeholder="标题（可选）"><textarea id="qrContent" rows="2" maxlength="800" placeholder="常用话术内容，点击即可填入输入框，原样发送"></textarea><button class="btn sm primary" id="qrAdd">添加模板</button></div>`;
  $('#qpClose')?.addEventListener('click', () => p.classList.add('hidden'));
  p.querySelectorAll('.qp-use').forEach((b) => b.addEventListener('click', () => {
    const q = state.quickReplies.find((x) => String(x.id) === String(b.dataset.qid));
    if (q) { insertAtCursor(q.content); p.classList.add('hidden'); toast('已填入快捷回复'); }
  }));
  p.querySelectorAll('.qp-del').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/api/quick-replies/${b.dataset.delq}`, { method: 'DELETE' }); await loadQuickReplies(); renderQuickPanel(); } catch (e) { toast(e.message); }
  }));
  $('#qrAdd')?.addEventListener('click', async () => {
    const content = ($('#qrContent')?.value || '').trim();
    if (!content) return toast('请填写话术内容');
    try {
      await api('/api/quick-replies', { method: 'POST', body: { title: $('#qrTitle')?.value || '', content } });
      await loadQuickReplies(); renderQuickPanel(); toast('已添加快捷回复');
    } catch (e) { toast(e.message); }
  });
  requestAnimationFrame(() => positionComposerPop(p));
}

// ---------- 转发弹窗 ----------
function openForwardModal(msgId) {
  state.forwardMsgId = msgId;
  const src = state.messages.find((x) => x.id === msgId);
  const body = $('#forwardBody');
  const contacts = (state.contacts || []).filter((c) => c.jid !== state.currentJid);
  body.innerHTML = `<div class="fwd-src muted sm">转发内容：${esc(String(src?.text || (src?.type ? '[' + src.type + ']' : '')).slice(0, 120))}</div>
    <input id="fwdSearch" placeholder="搜索客户 姓名 / 编号 / 手机号 / 国家">
    <div class="fwd-list" id="fwdList">${renderFwdItems(contacts)}</div>`;
  showModal('forwardModal');
  const render = (q) => {
    const list = contacts.filter((c) => {
      if (!q) return true;
      const hay = `${c.name || ''} ${c.first_name || ''} ${c.last_name || ''} ${c.code || ''} ${c.phone || ''} ${c.country || ''}`.toLowerCase();
      return hay.includes(q.toLowerCase());
    });
    const box = $('#fwdList'); if (box) box.innerHTML = renderFwdItems(list);
  };
  $('#fwdSearch').oninput = (e) => render(e.target.value.trim());
  $('#fwdList').onclick = async (e) => {
    const item = e.target.closest('.fwd-item'); if (!item) return;
    try {
      await api(`/api/messages/${encodeURIComponent(state.forwardMsgId)}/forward`, { method: 'POST', body: { targetJid: item.dataset.jid } });
      hideModal('forwardModal');
      toast(`已转发给 ${item.dataset.name || '客户'}`);
    } catch (err) { toast(err.message || '转发失败'); }
  };
}
function renderFwdItems(list) {
  if (!list.length) return '<div class="muted sm" style="padding:16px;text-align:center">没有匹配的客户</div>';
  return list.slice(0, 200).map((c) => `<button class="fwd-item" data-jid="${esc(c.jid)}" data-name="${esc(displayName(c))}">${avatarHtml(c, 'sm')}<span class="fwd-name">${esc(displayName(c))}</span><span class="muted sm">${esc(c.code || '')} ${esc(c.country || '')}</span></button>`).join('');
}

// ---------- 接管 / 交还 / 资料 ----------
function showModal(id) {
  const el = $('#' + id); if (!el) return;
  // 关键：先让当前焦点失焦再弹窗/选文件，避免手机端关闭文件选择器后焦点回到输入框把整体页面顶起
  try { if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur(); } catch {}
  el.classList.remove('hidden'); pushUi();
  requestAnimationFrame(lockOuterScroll);
}
function hideModal(id) {
  const el = $('#' + id); if (el) el.classList.add('hidden');
  try { if (el && document.activeElement && el.contains(document.activeElement) && typeof document.activeElement.blur === 'function') document.activeElement.blur(); } catch {}
  if (id === 'uploadModal' && state.upload) {
    revokeUploadUrls(state.upload);
    state.upload = null;
  }
  if (id === 'uploadModal' || id === 'productSendModal' || id === 'productEditModal') {
    requestAnimationFrame(() => { lockOuterScroll(); if (state.currentJid) requestAnimationFrame(() => { const box = $('#messages'); if (box && stickBottom) pinToBottom(box); }); });
  }
}

$('#btnTakeover').addEventListener('click', async () => {
  try {
    await api(`/api/contacts/${encodeURIComponent(state.currentJid)}/status`, { method: 'POST', body: { status: 'human' } });
    toast('已人工接管，AI 静默');
    state.threadSig = ''; state.infoSig = '';
    loadThread(true);
  } catch (e) { toast(e.message); }
});
$('#btnFollowToggle').addEventListener('click', async () => {
  const c = state.contact;
  if (!c) return;
  const curOn = Number(c.ai_followup_on ?? 0) === 1;
  if (!followupGlobalOn()) return toast('沉默跟进总开关已关闭，请先在设置中打开总开关', 3600);
  if (!aiGlobalOn()) return toast('AI 接待总开关已关闭，请先打开 AI 接待总开关', 3600);
  if (!curOn && c.status !== 'ai') return toast('当前客户 AI 接待为关，请先点「交还 AI」再开启沉默跟进', 3600);
  try {
    const r = await api(`/api/contacts/${encodeURIComponent(c.jid)}/followup`, { method: 'POST', body: { enabled: !curOn } });
    if (r.contact) state.contact = r.contact;
    toast(!curOn ? '已开启该客户的沉默跟进' : '已关闭该客户的沉默跟进');
    state.headerSig = ''; state.infoSig = '';
    renderChatHeader();
    try { if (state.infoOpen) renderInfoPanel(); } catch {}
    loadThread(true);
  } catch (e) { toast(e.message); }
});
$('#btnResume').addEventListener('click', async () => {
  try {
    const r = await api(`/api/contacts/${encodeURIComponent(state.currentJid)}/status`, { method: 'POST', body: { status: 'ai' } });
    if (r.contact) state.contact = r.contact;
    toast(r.aiResume ? 'AI 已接管，正在根据对话自动回复…' : '已交还 AI 托管');
    state.threadSig = ''; state.infoSig = '';
    renderChatHeader();
    fastPollThread(30000);
    loadThread(true);
  } catch (e) { toast(e.message); }
});
$('#btnInfo').addEventListener('click', () => {
  state.infoOpen = !state.infoOpen;
  try { localStorage.setItem('wsai_info_open', state.infoOpen ? '1' : '0'); } catch {}
  state.infoSig = '';
  if (state.infoOpen && !state.infoTab) state.infoTab = 'info';
  renderInfoPanel();
  if (state.infoOpen && window.matchMedia('(max-width: 900px)').matches) pushUi();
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
  showModal('profileModal');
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
  const isFriend = isWaAdded(c);
  const cc = countryChip(c);
  const ad = parseAd(c, []);
  body.innerHTML = `
    <div class="pm-hero">
      ${avatarHtml(c, 'xl')}
      <div class="pm-id">
        <div class="pm-name">${esc(displayName(c))} <span id="pmGradeBadge" class="badge ${c.grade || ''} ${c.grade ? '' : 'hidden'}">${c.grade ? c.grade + ' 类' : ''}</span></div>
        <div class="pm-sub">${codeChip(c)} ${cc || ''} ${waStatusHtml(c)}</div>
        <div class="pm-sub">${esc(STAGE_LABEL[c.stage || 'new'] || '新询盘')} · ${esc(statusLabel(c))}${c.grade ? ` · ${c.score || 0} 分` : ''}</div>
      </div>
    </div>
    <div class="pm-grid">
      <div><span class="k">客户编号</span><span class="v">${esc(c.code || '-')}</span></div>
      <div class="wide"><span class="k">客户等级（可手动更改）</span><span class="v pm-grade-ctl">
        <span class="grade-pick"><select id="pmGrade" class="grade-ctl ${gradeColorClass(c.grade)}" data-grade-jid="${esc(c.jid)}" aria-label="手动更改客户等级">${gradeOptionsHtml(c.grade || '')}</select></span>
        <span class="grade-manual ${c.grade_manual ? '' : 'hidden'}" data-grade-manual="${esc(c.jid)}">人工锁定（AI 不覆盖）</span>
      </span></div>
      <div><span class="k">手机号</span><span class="v">${c.phone ? esc(fmtPhone(c.phone)) : '号码待同步'}</span></div>
      ${cc || lt ? `<div><span class="k">国家 / 地区</span><span class="v">${cc || '—'}</span></div>` : ''}
      ${lt ? `<div><span class="k">客户当地当前时间</span><span class="v">${lt}${c.tz ? `（${esc(c.tz)}）` : ''}</span></div>` : ''}
      ${langLabel(c) ? `<div><span class="k">语言</span><span class="v">${esc(langLabel(c))}</span></div>` : ''}
      <div><span class="k">最近联系</span><span class="v">${c.last_ts ? fmtDateTime(c.last_ts) : '—'}</span></div>
      <div class="wide"><span class="k">WhatsApp 签名</span><span class="v" id="pmAbout">${state.profileLoading ? '读取中…' : esc(state.profileAbout || '未设置或读取不到')}</span></div>
    </div>
    ${ad ? `<div class="info-sec">客户来源广告</div>${adCardHtml(ad)}` : ''}
    <label class="pf-row"><span>客户昵称</span><input id="pmName" maxlength="80" value="${esc(hasRealName(c) ? c.name : '')}" placeholder="对方未公开昵称时手动填写，如 Carlos"></label>
    <div style="display:flex;justify-content:flex-end;margin:-4px 0 8px"><button type="button" class="btn ghost sm" id="pmSyncName">🔄 同步 WhatsApp 昵称</button></div>
    <label class="pf-row col"><span>备注</span><textarea id="pmNote" rows="2" maxlength="1500" placeholder="客户背景、需求、报价记录…">${esc(c.note || '')}</textarea></label>
    <div class="pm-tags">${tagsOf(c).map((t) => `<span class="mini-tag">${esc(t)}</span>`).join('') || '<span class="muted sm">暂无标签</span>'}</div>
    <div class="modal-foot">
      <button class="btn" id="pmOpen">打开对话</button>
      <button class="btn ${isFriend ? 'primary-ghost' : 'primary'}" id="pmAdd">${isFriend ? '编辑联系人 / 更新资料' : '＋ 添加联系人'}</button>
    </div>`;
  $('#pmSyncName').onclick = async (e) => {
    const b = e.currentTarget; if (b.disabled) return;
    b.disabled = true; b.textContent = '正在向 WhatsApp 获取…';
    try {
      const r = await api(`/api/contacts/${encodeURIComponent(c.jid)}/refresh`, { method: 'POST' });
      const nc = r.contact || c;
      const gotNewName = nc.name && !isNumericName(nc.name) && nc.name !== c.name;
      state.profileContact = nc;
      if (state.contact && state.contact.jid === c.jid) { state.contact = { ...state.contact, ...nc }; state.headerSig = ''; state.infoSig = ''; renderChatHeader(); }
      const lc = state.contacts.find((x) => x.jid === c.jid);
      if (lc) { Object.assign(lc, nc); state.contactsSig = ''; renderContacts(); saveContactsCache(); }
      if (gotNewName) toast('已同步昵称：' + nc.name);
      else if ((r.name && r.name.updated)) toast('已同步最新资料');
      else toast('已向手机请求刷新资料；若对方未公开昵称，可手动填写或先写入通讯录');
      renderProfileModal();
      if (state.infoOpen) { state.infoSig = ''; renderInfoPanel(); }
    } catch (err) { toast(err.message || '同步失败'); b.disabled = false; b.textContent = '🔄 同步 WhatsApp 昵称'; }
  };
  $('#pmOpen').onclick = () => {
    hideModal('profileModal');
    setView('chats');
    openChat(c.jid);
  };
  $('#pmAdd').onclick = () => {
    const name = ($('#pmName')?.value || '').trim();
    const note = $('#pmNote')?.value || '';
    if (name !== (c.name || '') || note !== (c.note || '')) {
      api(`/api/contacts/${encodeURIComponent(c.jid)}/profile`, { method: 'POST', body: { name: hasRealName({ name }) ? name : '', note } }).then((r) => {
        state.profileContact = r.contact;
        if (state.contact && state.contact.jid === c.jid) { state.contact = r.contact; state.events = r.events || state.events; }
        state.infoSig = ''; state.threadSig = '';
      }).catch(() => {});
    }
    hideModal('profileModal');
    openContactAdd(c.jid, { name, note });
  };
}

// ---------- 添加联系人（名字/姓氏/手机号/验证 WhatsApp） ----------
function openContactAdd(jid, pre = {}) {
  const c = (state.contact && state.contact.jid === jid) ? state.contact
    : (state.contacts.find((x) => x.jid === jid) || state.customers.find((x) => x.jid === jid) || (state.profileContact && state.profileContact.jid === jid ? state.profileContact : null));
  if (!c) return toast('客户不存在');
  let first = c.first_name || '';
  let last = c.last_name || '';
  if (!first && !last && hasRealName(c)) {
    const parts = String(c.name || '').trim().split(/\s+/).filter(Boolean);
    first = parts[0] || '';
    last = parts.slice(1).join(' ');
  }
  if (!first && pre.name && !isWaAdded(c)) {
    const parts = String(pre.name || '').trim().split(/\s+/).filter(Boolean);
    first = parts[0] || '';
    if (!last) last = parts.slice(1).join(' ');
  }
  const cc = countryChip(c);
  const body = $('#contactAddBody');
  body.innerHTML = `
    <div class="ca-hero">${avatarHtml(c, 'lg')}<div><div class="ca-name">${esc(displayName(c))}</div><div class="muted sm">${codeChip(c)} ${c.phone ? esc(fmtPhone(c.phone)) : '号码待同步'}${cc ? ' · ' + cc : ''}</div></div></div>
    <div class="pf-grid2">
      <label class="pf-row col"><span>名字 First name</span><input id="caFirst" maxlength="40" placeholder="WhatsApp 昵称或自定义称呼" value="${esc(first)}"></label>
      <label class="pf-row col"><span>姓氏 Last name</span><input id="caLast" maxlength="40" placeholder="可选" value="${esc(last)}"></label>
    </div>
    <div class="pf-grid2">
      <label class="pf-row col"><span>手机号（WhatsApp 号码）</span><input id="caPhone" value="${esc(c.phone ? fmtPhone(c.phone) : '号码待同步（匿名号）')}" readonly></label>
      <label class="pf-row col"><span>国家 / 地区（识别不到可留空）</span><input id="caCountry" maxlength="40" placeholder="自动识别，可留空" value="${esc(c.country || '')}"></label>
    </div>
    <div class="ca-verify-row">
      <button type="button" class="btn sm" id="caVerify">验证该号码是否注册 WhatsApp</button>
      <span id="caVerifyMsg" class="muted sm">${c.phone ? '' : '匿名号无法验证'}</span>
    </div>
    <div class="ca-sync-row">
      <div class="ca-sync-txt">
        <div class="ca-sync-title">将联系人信息同步到手机</div>
        <div class="muted sm">关闭时仅添加到 WhatsApp 联系人（与 WhatsApp 网页版默认一致，立即生效）；开启后会同时尝试写入手机系统通讯录（需手机在线并允许通讯录权限）。</div>
      </div>
      <label class="switch sm" title="同步到手机系统通讯录"><input type="checkbox" id="caSyncPhone"><i></i></label>
    </div>
    <label class="pf-row col"><span>客户备注（可选）</span><textarea id="caNote" rows="2" maxlength="1500" placeholder="客户需求、来源、注意事项…">${esc(pre.note ?? c.note ?? '')}</textarea></label>
    <p class="muted sm ca-tip">和 WhatsApp 网页版一样：点保存立即添加到 WhatsApp 联系人。有昵称自动沿用昵称，拿不到昵称时先用手机号；之后获取到真实昵称会自动更新联系人名字。</p>
    <div class="modal-foot">
      <span id="caMsg" class="muted sm"></span>
      <button class="btn" id="caCancel">取消</button>
      <button class="btn primary" id="caSave">✓ 保存联系人</button>
    </div>`;
  showModal('contactAddModal');
  $('#caCancel').onclick = () => hideModal('contactAddModal');
  $('#caVerify').onclick = async () => {
    const msg = $('#caVerifyMsg');
    if (!c.phone) { msg.textContent = '没有真实手机号，无法验证'; return; }
    msg.textContent = '验证中…';
    try {
      const r = await api(`/api/wa/check-number?phone=${encodeURIComponent(c.phone)}`);
      if (r.ok === false) msg.textContent = r.error || '验证失败';
      else if (r.exists) msg.textContent = '✅ 已注册 WhatsApp，可正常聊天';
      else msg.textContent = '⚠️ 该号码未检测到 WhatsApp 账号';
    } catch (e) { msg.textContent = e.message || '验证失败'; }
  };
  $('#caSave').onclick = async () => {
    const btn = $('#caSave');
    if (btn.disabled) return;
    const firstV = ($('#caFirst')?.value || '').trim();
    const lastV = ($('#caLast')?.value || '').trim();
    const country = ($('#caCountry')?.value || '').trim();
    const note = $('#caNote')?.value || '';
    const syncPhone = !!$('#caSyncPhone')?.checked;
    btn.disabled = true; btn.textContent = '添加中…';
    $('#caMsg').textContent = '';
    try {
      const r = await api(`/api/contacts/${encodeURIComponent(jid)}/add`, { method: 'POST', body: { first_name: firstV, last_name: lastV, country, note, sync_phone: syncPhone } });
      const merged = mergeContactUpdate(jid, r.contact, r.events);
      state.profileContact = merged;
      hideModal('contactAddModal');
      if (r.waSaved) toast(`已添加联系人：${displayName(merged)}${syncPhone ? '（已请求同步到手机）' : ''}`, 4200);
      else toast(`已保存到客户库，但添加 WhatsApp 联系人失败：${r.waError || '请检查 WhatsApp 连接'}`, 5200);
      state.threadSig = ''; state.infoSig = '';
      renderChatHeader();
      renderAddContactBar();
      if (state.infoOpen) renderInfoPanel();
      if (state.currentJid === jid) loadThread(true);
      if (state.profileJid === jid) { state.profileContact = merged; renderProfileModal(); }
      for (const delay of [3500, 8000, 16000]) {
        setTimeout(() => { if (state.currentJid === jid) loadThread(false); }, delay);
      }
    } catch (e) {
      $('#caMsg').textContent = e.message || '保存失败';
      btn.disabled = false; btn.textContent = '✓ 保存联系人';
    }
  };
}

// ---------- 界面显示偏好：全局一键显示 / 隐藏国家名（仅 UI 层，不改底层数据） ----------
function updateUiCountryControl() {
  const show = !state.hideCountry;
  const cb = $('#setShowCountry');
  if (cb) cb.checked = show;
  const prev = $('#uiCountryPreview');
  if (prev) prev.classList.toggle('ui-country-off', !show);
  const st = $('#uiCountryState');
  if (st) st.textContent = show ? '当前：全局显示国家名' : '当前：已全局隐藏国家名';
}
function applyCountryVisibility(show, persist = true) {
  const hide = !show;
  state.hideCountry = hide;
  if (persist) { try { localStorage.setItem('wsai_hide_country', hide ? '1' : '0'); } catch {} }
  updateUiCountryControl();
  // 清空各区域渲染签名并立即重绘：会话列表 / 聊天顶部 / 右侧客户信息 / 客户管理表
  state.contactsSig = '';
  state.headerSig = '';
  state.infoRenderSig = '';
  state.customersSig = '';
  state.addBarSig = '';
  if (state.contacts && state.contacts.length) renderContacts();
  if (state.contact) { try { renderChatHeader(); } catch {} }
  if (state.infoOpen && state.contact) { try { renderInfoPanel(); } catch {} }
  if (state.view === 'customers') { try { renderCustomers(); } catch {} }
}

// ---------- AI 总开关 ----------
function updateMasterSwitchHint() {
  const aiOn = aiGlobalOn();
  const fuOn = followupGlobalOn();
  const hint = $('#aiGlobalHint');
  if (hint) {
    hint.textContent = aiOn
      ? `总开关：开 · 新对话默认 AI 接待开${fuOn ? '' : ' · 沉默跟进总开关关'}`
      : `总开关：关 · 全部对话 AI 接待关${fuOn ? '' : ' · 沉默跟进关'}`;
    hint.classList.toggle('on', aiOn);
    hint.classList.toggle('off', !aiOn);
  }
  const row = $('#aiMainRow');
  if (row) row.classList.toggle('master-off', !aiOn);
  const frow = $('#setFollowEnabled')?.closest('label');
  if (frow) frow.title = fuOn ? '总开关开：仅打开之后新产生的对话默认开启沉默跟进' : '总开关关：所有对话沉默跟进一律显示为关';
}
function refreshMasterSwitchUi(opts = {}) {
  contactCardCache.clear();
  state.contactsSig = '';
  state.customersSig = '';
  state.headerSig = '';
  state.infoSig = '';
  state.infoRenderSig = '';
  state.avatarSig = '';
  if (!aiGlobalOn()) {
    if (state.filter === 'ai') {
      state.filter = 'all';
      document.querySelectorAll('#chips .chip').forEach((x) => x.classList.toggle('active', x.dataset.filter === 'all'));
      state.contactsEtag = '';
      if (!opts.skipContacts) loadContacts(true);
    }
    if (state.custFilter === 'ai') state.custFilter = 'all';
  }
  applySettings();
  renderStats();
  try { renderContacts(); } catch {}
  if (state.contact) { try { renderChatHeader(); } catch {} }
  try { if (state.infoOpen && state.contact) renderInfoPanel(); } catch {}
  if (state.view === 'customers') { try { renderCustomers(); } catch {} }
}
function applySettings() {
  const s = state.settings || {};
  const cb = $('#aiGlobal'); if (cb) cb.checked = String(s.ai_global ?? '0') === '1';
  updateMasterSwitchHint();
  updateUiCountryControl();
}
$('#setShowCountry')?.addEventListener('change', (e) => {
  const show = !!e.target.checked;
  applyCountryVisibility(show, true);
  toast(show ? '已全局显示客户国家名' : '已全局隐藏客户国家名（仅 UI 层，不影响客户数据）');
});
$('#aiGlobal').addEventListener('change', async (e) => {
  const on = e.target.checked ? '1' : '0';
  const prev = state.settings?.ai_global;
  state.masterSwitchAt = Date.now();
  try {
    const res = await api('/api/settings', { method: 'POST', body: { ai_global: on } });
    state.settings = { ...state.settings, ...(res?.settings || {}), ai_global: on };
    refreshMasterSwitchUi({ skipContacts: true });
    toast(on === '1' ? 'AI 接待总开关已开启：已有对话保持 AI 接待关，之后的新对话默认开启' : 'AI 接待总开关已关闭：所有对话统一显示 AI 接待关', 4500);
    loadContacts(true);
  } catch (err) {
    state.masterSwitchAt = 0;
    e.target.checked = prev === '1';
    toast(err.message || '切换失败');
  }
});

// ---------- WhatsApp 状态 ----------
function renderWaPill() {
  const accounts = Array.isArray(state.waAccounts) && state.waAccounts.length ? state.waAccounts : [{ id: 'main', wa: state.wa || {} }];
  const states = accounts.map((a) => a.wa?.state || a.state || '');
  const wa = state.wa || {};
  const dot = $('#waDot');
  const txt = $('#waText');
  dot.className = 'dot';
  const connected = states.filter((s) => s === 'connected').length;
  if (connected > 0) { dot.classList.add('ok'); txt.textContent = accounts.length > 1 ? `已连接 ${connected}/${accounts.length}` : '已连接'; }
  else if (states.includes('logged_out')) { dot.classList.add('bad'); txt.textContent = '需重新配对'; }
  else if (states.some((s) => s === 'qr' || s === 'connecting')) { dot.classList.add('warn'); txt.textContent = '等待配对'; }
  else { dot.classList.add('warn'); txt.textContent = '未连接'; }
}
$('#btnWa').addEventListener('click', () => {
  if (can('wa.manage')) { openTeamModal('wa'); return; }
  showModal('waModal'); refreshWaModal();
});
$('#btnSettings')?.addEventListener('click', openSettings);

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

async function loadLlmCatalog(force = false) {
  try {
    const url = force ? `/api/llm/catalog?_=${Date.now()}` : '/api/llm/catalog';
    llmCatalog = await api(url, { cache: 'no-store' });
  } catch { llmCatalog = { providers: [], chat: '', translate: '' }; }
  return llmCatalog;
}

function fillModelSelect(sel, value, opts = {}) {
  if (!sel) return;
  // 自动获取的全量模型里可能包含向量/语音/画图/审核等非对话模型，下拉框只展示可用于对话的模型
  const nonChat = /(embed|rerank|tts|asr|speech|audio|image|video|moderation|bge|m3e|charglm|codegeex)/i;
  const provs = ((llmCatalog && llmCatalog.providers) || [])
    .filter((p) => p.hasKey && p.models && p.models.length)
    .map((p) => ({ ...p, models: p.models.filter((m) => !nonChat.test(m.id)) }))
    .filter((p) => p.models.length);
  let html = opts.allowEmpty ? `<option value=""${!value ? ' selected' : ''}>${esc(opts.emptyLabel || '不启用（仅主模型，失败不切换）')}</option>` : '';
  html += provs.map((p) =>
    `<optgroup label="${esc(p.name)}">` + p.models.map((m) => {
      const spec = `${p.id}|${m.id}`;
      return `<option value="${esc(spec)}"${spec === value ? ' selected' : ''}>${esc(m.label || m.id)}</option>`;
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
    const warning = p.keyWarning ? `<div class="llm-warn" style="color:#fbbf24;font-size:12.5px;margin:4px 0 2px">⚠️ ${esc(p.keyWarning)}</div>` : '';
    const modelsText = (p.models || []).map((m) => m.id).join(', ');
    const fetchedAt = p.modelsFetchedAt ? new Date(p.modelsFetchedAt).toLocaleString('zh-CN', { hour12: false }) : '';
    const modelsInfo = p.modelsSource === 'auto'
      ? `已自动获取 ${p.models.length} 个${fetchedAt ? ' · ' + fetchedAt : ''}`
      : `内置 ${p.models.length} 个（点「测试」自动获取全部最新模型）`;
    const customRow = p.id === 'custom'
      ? `<div class="llm-custom">
           <input type="text" id="llmCustomBase" placeholder="接口地址，如 https://api.openai.com/v1（不带 /chat/completions）" value="${esc((p.custom && p.custom.baseUrl) || '')}">
           <div class="llm-custom-models">
             <input type="text" id="llmCustomModels" placeholder="模型 ID，多个用英文逗号分隔，如 gpt-4o-mini,gemini-2.5-flash" value="${esc((p.custom && p.custom.models) || '')}">
             <button type="button" class="btn ghost" id="llmFetchModels">自动获取模型</button>
           </div>
           <div class="llm-models" id="llmModelsHint">填好接口地址和 Key，点「测试」会自动获取全部模型并实测连通性；点「保存设置」后生效。</div>
         </div>`
      : `<div class="llm-models"><div class="llm-models-head">可选模型：${esc(modelsInfo)}</div><div class="llm-models-list">${esc(modelsText)}</div></div>`;
    return `<div class="llm-row" data-pid="${esc(p.id)}">
      <div class="llm-head"><b>${esc(p.name)}</b>${status}</div>
      ${warning}
      ${customRow}
      <div class="row-inline llm-keyrow">
        <input type="password" name="wsai-llm-key-${esc(p.id)}" autocomplete="new-password" autocapitalize="off" spellcheck="false" data-lpignore="true" data-llmkey="${esc(p.id)}" placeholder="${p.hasKey ? '已配置，留空不改；输入新 Key 可覆盖' : '粘贴 API Key'}">
        <button type="button" class="btn ghost llm-test" data-test="${esc(p.id)}">测试</button>
        ${p.hasKey ? `<button type="button" class="btn ghost llm-clear" data-clear="${esc(p.id)}">清除</button>` : ''}
      </div>
    </div>`;
  }).join('');

  box.querySelector('#llmFetchModels')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const baseUrl = (box.querySelector('#llmCustomBase')?.value || '').trim();
    const typedKey = (box.querySelector('[data-llmkey="custom"]')?.value || '').trim();
    const hint = box.querySelector('#llmModelsHint');
    if (!baseUrl) return toast('请先填写接口地址');
    btn.disabled = true; const old = btn.textContent; btn.textContent = '获取中…';
    try {
      const r = await api('/api/llm/custom/models', { method: 'POST', body: { baseUrl, key: typedKey || undefined } });
      const models = r.models || [];
      const inp = box.querySelector('#llmCustomModels');
      if (inp) inp.value = models.join(', ');
      if (r.baseUrl) { const baseInp = box.querySelector('#llmCustomBase'); if (baseInp) baseInp.value = r.baseUrl; }
      if (hint) hint.textContent = `已自动获取 ${models.length} 个模型${r.baseUrl ? '，接口地址已规范为 ' + r.baseUrl : ''}：${models.slice(0, 8).join(', ')}${models.length > 8 ? ' …' : ''}（点「测试」或「保存设置」生效）`;
      toast(`已获取 ${models.length} 个模型`);
    } catch (err) {
      if (hint) hint.textContent = '自动获取失败：' + err.message;
      toast('获取失败：' + err.message);
    } finally { btn.disabled = false; btn.textContent = old; }
  });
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
    // 先保存本行输入的 Key（若有），再自动获取该品牌全部模型 + 实测对话连通性
    const inp = box.querySelector(`[data-llmkey="${pid}"]`);
    const typed = inp ? inp.value.trim() : '';
    try {
      if (typed || pid === 'custom') {
        const body = { llm_keys: typed ? { [pid]: typed } : {} };
        if (pid === 'custom') body.llm_custom = { baseUrl: $('#llmCustomBase')?.value || '', models: $('#llmCustomModels')?.value || '' };
        await api('/api/settings', { method: 'POST', body });
        await loadLlmCatalog(true);
        const p2 = (llmCatalog.providers || []).find((x) => x.id === pid);
        if (p2) Object.assign(p, p2);
        if (inp) inp.value = '';
      }
    } catch (e) { toast('保存失败：' + e.message); return; }
    if (!p.hasKey) return toast('请先填写并保存 API Key');
    b.disabled = true; const oldTxt = b.textContent; b.textContent = '获取模型中…';
    let fetchedCount = 0; let fetchErr = '';
    try {
      if (pid === 'custom') {
        const baseUrl = ($('#llmCustomBase')?.value || '').trim();
        if (!baseUrl) fetchErr = '请先填写接口地址';
        else {
          const r = await api('/api/llm/custom/models', { method: 'POST', body: { baseUrl } });
          const models = r.models || [];
          const inpM = $('#llmCustomModels'); if (inpM) inpM.value = models.join(', ');
          if (r.baseUrl) { const bi = $('#llmCustomBase'); if (bi) bi.value = r.baseUrl; }
          await api('/api/settings', { method: 'POST', body: { llm_custom: { baseUrl: ($('#llmCustomBase')?.value || '').trim(), models: ($('#llmCustomModels')?.value || '').trim() } } });
          fetchedCount = models.length;
        }
      } else {
        const r = await api('/api/llm/models', { method: 'POST', body: { providerId: pid } });
        fetchedCount = r.count || (r.ids || []).length || 0;
      }
    } catch (e) { fetchErr = e.message || '自动获取模型失败'; }
    await loadLlmCatalog(true);
    const p2 = (llmCatalog.providers || []).find((x) => x.id === pid) || p;
    const all = (p2.models || []).map((m) => (typeof m === 'string' ? m : m.id)).filter(Boolean);
    // 从全部模型里挑一个用于对话测试：排除明显非对话模型，优先推荐型号
    const bad = /(embed|rerank|tts|asr|speech|audio|image|video|moderation|bge|m3e|charglm|codegeex|glm-4v|glm-5v)/i;
    const preferred = {
      zhipu: ['glm-5-turbo', 'glm-4.5', 'glm-5.4'],
      ark: ['doubao-seed-2-2-turbo-261215', 'doubao-seed-2-1-lite-260915'],
      deepseek: ['deepseek-chat'],
      qwen: ['qwen-plus', 'qwen-max'],
    };
    const pref = (preferred[pid] || []).find((id) => all.includes(id));
    const chatModels = all.filter((id) => !bad.test(id));
    const testModel = pref || chatModels[0] || all[0] || '';
    if (!testModel) {
      renderSettingsModels();
      toast(fetchErr ? `模型列表获取失败：${fetchErr}` : '未获取到可用模型，请检查接口地址或 Key', 5200);
      return;
    }
    b.textContent = '测试中…';
    let testMsg = ''; let ok = false;
    try {
      const r = await api('/api/llm/test', { method: 'POST', body: { spec: `${pid}|${testModel}` } });
      ok = true; testMsg = `${testModel} 对话测试通过（${r.ms}ms）`;
    } catch (e) { testMsg = `${testModel} 对话测试失败：${e.message}`; }
    renderSettingsModels();
    if (ok && !fetchErr) toast(`✅ 已自动获取 ${fetchedCount} 个模型，${testMsg}`, 4500);
    else if (ok && fetchErr) toast(`✅ ${testMsg}；模型列表获取失败：${fetchErr}`, 5500);
    else if (!ok && fetchedCount) toast(`⚠️ 已自动获取 ${fetchedCount} 个模型，但${testMsg}`, 5500);
    else toast(`❌ ${fetchErr || '模型列表获取失败'}；${testMsg}`.trim(), 5500);
  }));
}

function renderSettingsModels() {
  const s = state.settings || {};
  const chatVal = s.llm_model_chat || (llmCatalog && llmCatalog.chat) || '';
  const transVal = s.llm_model_translate || (llmCatalog && llmCatalog.translate) || chatVal;
  const chatFb = llmCatalog && llmCatalog.chat_fallback !== undefined ? llmCatalog.chat_fallback : (s.llm_model_chat_fallback || '');
  const transFb = llmCatalog && llmCatalog.translate_fallback !== undefined ? llmCatalog.translate_fallback : (s.llm_model_translate_fallback || '');
  fillModelSelect($('#setModelChat'), chatVal);
  fillModelSelect($('#setModelChatFb'), chatFb, { allowEmpty: true, emptyLabel: '不启用兜底（主模型失败不切换）' });
  fillModelSelect($('#setModelTrans'), transVal);
  fillModelSelect($('#setModelTransFb'), transFb, { allowEmpty: true, emptyLabel: '不启用兜底（主模型失败不切换）' });
  const thinkVal = s.llm_thinking !== undefined ? String(s.llm_thinking) : ((llmCatalog && llmCatalog.thinking) ? '1' : '0');
  if ($('#setThinking')) $('#setThinking').value = thinkVal === '1' ? '1' : '0';
  renderLlmProviders();
}

/** 设置中心分区切换：只切换当前面板，保留全部表单值与权限逻辑 */
function setSettingsTab(tab) {
  const nav = $('#settingsNav');
  const body = $('#settingsBody');
  if (!nav || !body) return;
  const tabs = [...nav.querySelectorAll('[data-set-tab]')];
  const panes = [...body.querySelectorAll('[data-set-pane]')];
  const valid = tabs.some((b) => b.dataset.setTab === tab) ? tab : 'quote';
  tabs.forEach((b) => { const on = b.dataset.setTab === valid; b.classList.toggle('active', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
  panes.forEach((p) => { const on = p.dataset.setPane === valid; p.classList.toggle('active', on); p.hidden = !on; });
  body.scrollTop = 0;
}
$('#settingsNav')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-set-tab]');
  if (!b) return;
  setSettingsTab(b.dataset.setTab);
});
function updateQuoteSummary() {
  const n = (v, fb) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : fb; };
  const st = n($('#setMoqStyle')?.value, 30);
  const od = n($('#setMoqOrder')?.value, 300);
  const am = Number($('#setAMin')?.value);
  const aTxt = Number.isFinite(am) && am > 0 ? `${am} 分` : '未设置';
  if ($('#sumMoqStyle')) $('#sumMoqStyle').textContent = `${st} 件/款`;
  if ($('#sumMoqOrder')) $('#sumMoqOrder').textContent = `${od} 件/单`;
  if ($('#sumAMin')) $('#sumAMin').textContent = aTxt;
  if ($('#pvMoqStyle')) $('#pvMoqStyle').textContent = String(st);
  if ($('#pvMoqOrder')) $('#pvMoqOrder').textContent = String(od);
  if ($('#pvAMin')) $('#pvAMin').textContent = Number.isFinite(am) && am > 0 ? String(am) : '—';
}
['setMoqStyle', 'setMoqOrder', 'setAMin'].forEach((id) => $('#' + id)?.addEventListener('input', updateQuoteSummary));
async function openSettings() {
  const s = state.settings || {};
  let co = {};
  try { co = JSON.parse(s.company || '{}'); } catch {}
  setSettingsTab('quote');
  $('#setMoqStyle').value = s.moq_style || s.moq || 30;
  $('#setMoqOrder').value = s.moq_order || 300;
  $('#setAMin').value = s.a_min_score || 5.5;
  $('#setName').value = co.name || '';
  $('#setWebsite').value = co.website || '';
  $('#setAddress').value = co.address || 'China';
  $('#setIntro').value = co.intro || '';
  $('#setAgentName').value = s.agent_name || '高';
  $('#setAgentNameEn').value = s.agent_name_en || 'Gao';
  $('#setWechat').value = s.wechat_id || '';
  $('#setThinking').value = String(s.llm_thinking || '0') === '1' ? '1' : '0';
  $('#setMoqNote').value = co.moqNote || '';
  $('#setPayment').value = co.payment || '';
  $('#setShipping').value = co.shipping || '';
  $('#setSamplePolicy').value = s.sample_policy || '样品收费：不主动提出邮寄样品或安排做样；只有当客户明确索要样品时，才说明样品费和运费需确认后由业务员安排，不承诺免费样品或具体金额。';
  $('#setFollowEnabled').value = String(s.ai_followup_enabled ?? '1') === '1' ? '1' : '0';
  $('#setFollowAfter').value = Math.min(1440, Math.max(15, Number(s.ai_followup_after_min) || 180));
  $('#setFollowMax').value = Math.min(10, Math.max(1, Number(s.ai_max_followups) || 3));
  $('#setMsg').textContent = '';
  updateQuoteSummary();
  updateUiCountryControl();
  showModal('settingsModal');
  await loadLlmCatalog();
  renderSettingsModels();
}

async function refreshKbStats() {
  const kbEl = $('#kbStats');
  if (!kbEl) return;
  kbEl.textContent = '加载知识库状态…';
  try {
    const k = await api('/api/kb/stats');
    const d = k.builtAt ? new Date(k.builtAt).toLocaleString('zh-CN', { hour12: false }) : '';
    const pb = k.playbook || {};
    const rawU = String(pb.updatedAt || '').trim();
    const mU = rawU.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
    const showU = rawU ? (mU ? `${mU[1]} ${mU[2]}` : rawU) : '';
    const pu = showU ? `${showU}${pb.version ? '（' + pb.version + '）' : ''}` : (pb.version || '未记录');
    const ind = pb.industry || {};
    const indText = ind.name ? ` · 行业技能库 ${ind.name}${ind.version ? '（' + ind.version + '）' : ''} · 行业复盘规则 ${ind.reviewRules || 0} 条` : '';
    const gb = state.kb.data?.kbBackup || state.kb.data?.giteeBackup;
    let gbText = '';
    if (gb) {
      if (!gb.enabled) gbText = ' · GitHub 备份未启用';
      else if (gb.lastError) gbText = ' · GitHub 备份失败（已保留本地备份）';
      else if (gb.lastCommit) {
        const synced = gb.lastGithubCommit && (gb.lastCommit.startsWith(gb.lastGithubCommit) || gb.lastGithubCommit.startsWith(gb.lastCommit));
        gbText = ` · 知识库已备份 ${gb.lastSuccessAt || gb.lastAttemptAt || ''}（${gb.lastCommit}）` + (synced ? ` · GitHub 已同步 ${gb.lastGithubSyncAt || ''}` : ' · 等待推送 GitHub');
      } else gbText = ' · GitHub 备份等待首次同步';
    }
    const uni = state.kb.data?.unified || {};
    const fullText = `融合知识库 ${uni.count || 0} 条（启用方法 ${uni.methodCount || 0} · 核准政策 ${uni.policyCount || 0} · 通用知识 ${uni.generalCount || 0} · 行业知识 ${uni.industryCount || 0}） · 官网产品库 ${k.total || 0} 款 · ${k.categories || 0} 个品类 · 历史 FAQ ${k.faq || 0} 条 · 通用复盘规则 ${pb.reviewRules || 0} 条${indText} · 最后更新时间：${pu}（北京时间） · 补充资料 ${k.kbNotesLen || 0} 字${d ? ' · 产品目录更新于 ' + d : ''}${gbText}`;
    const shortText = `融合知识库 ${uni.count || 0} 条 · 通用规则 ${pb.reviewRules || 0} 条 / 行业规则 ${ind.reviewRules || 0} 条 · 更新 ${showU || '未记录'}（北京时间）${gbText}`;
    kbEl.innerHTML = `<span class="kb-stat-full">${esc(fullText)}</span><span class="kb-stat-short">${esc(shortText)}</span>`;
  } catch { kbEl.textContent = '知识库状态读取失败'; }
}

$('#btnSaveSettings').addEventListener('click', async () => {
  const saveBtn = $('#btnSaveSettings');
  if (saveBtn.disabled) return;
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
  for (const [pid, v] of Object.entries(llm_keys)) {
    if (/\s/.test(v) || v.length < 12 || v === ($('#loginPassword')?.value || '').trim()) {
      $('#setMsg').textContent = `${pid} 的 API Key 格式不对（不要填后台登录密码，也不要带空格）`;
      return;
    }
  }
  const moqStyle = $('#setMoqStyle').value;
  const moqOrder = $('#setMoqOrder').value;
  const body = {
    moq: moqStyle, moq_style: moqStyle, moq_order: moqOrder, a_min_score: $('#setAMin').value, company,
    sample_policy: $('#setSamplePolicy').value.trim(),
    ai_followup_enabled: $('#setFollowEnabled').value,
    ai_followup_after_min: $('#setFollowAfter').value,
    ai_max_followups: $('#setFollowMax').value,
    llm_model_chat: $('#setModelChat').value, llm_model_translate: $('#setModelTrans').value,
    llm_model_chat_fallback: $('#setModelChatFb').value,
    llm_model_translate_fallback: $('#setModelTransFb').value,
    llm_thinking: $('#setThinking').value,
    wechat_id: $('#setWechat').value.trim(),
    agent_name: $('#setAgentName').value.trim() || '高',
    agent_name_en: $('#setAgentNameEn').value.trim() || 'Gao',
  };
  if (Object.keys(llm_keys).length) body.llm_keys = llm_keys;
  if ($('#llmCustomBase')) body.llm_custom = { baseUrl: $('#llmCustomBase').value.trim(), models: $('#llmCustomModels').value.trim() };
  const oldSaveTxt = saveBtn.textContent;
  state.masterSwitchAt = Date.now();
  saveBtn.disabled = true; saveBtn.textContent = '保存中…';
  try {
    const res = await api('/api/settings', {
      method: 'POST',
      body,
    });
    state.settings = { ...state.settings, ...res.settings };
    refreshMasterSwitchUi({ skipContacts: true });
    loadContacts(true);
    if (res?.masterResetCount > 0) toast(`总开关已切换：已有 ${res.masterResetCount} 个对话全部回到关；之后的新对话才按新总开关默认开启`, 5000);
    else toast('设置已保存（下一条回复生效）');
    $('#settingsModal').classList.add('hidden');
  } catch (e) { state.masterSwitchAt = 0; $('#setMsg').textContent = e.message; }
  finally { saveBtn.disabled = false; saveBtn.textContent = oldSaveTxt; }
});

// ---------- 桌面提醒（电脑浏览器系统通知 + 提示音 + 标题闪烁） ----------
let notifySound = localStorage.getItem('wsai_sound') !== '0';
let audioCtx = null;
let titleBlinkTimer = null;
let titleResetTimer = null;
function startTitleBlink(label, ms) {
  // 不再 900ms 定时闪烁标题（省掉常驻定时器与整页标题重绘），只静态提示并自动恢复
  clearTimeout(titleResetTimer);
  document.title = label || 'wsai · WhatsApp 接待台';
  titleResetTimer = setTimeout(() => {
    titleResetTimer = null;
    document.title = 'wsai · WhatsApp 接待台';
  }, ms);
}
let lastNotifiedTs = 0;
let lastFollowupTs = 0;
let lastHandoffTs = 0;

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
  const bellHtml = (icon, text) => `<span class="top-btn-ic"><svg class="ic" aria-hidden="true"><use href="#${icon}"></use></svg></span><span class="top-btn-tx">${text}</span>`;
  if (!('Notification' in window)) { btn.innerHTML = bellHtml('ic-bell-off', '无通知'); btn.title = '当前浏览器不支持系统通知'; btn.classList.add('off'); return; }
  const p = Notification.permission;
  if (p === 'granted') {
    btn.innerHTML = bellHtml(notifySound ? 'ic-bell' : 'ic-bell-off', notifySound ? '提醒已开' : '仅弹窗');
    btn.title = '桌面提醒已开启；点击' + (notifySound ? '关闭' : '开启') + '提示音';
    btn.classList.add('on');
  } else if (p === 'denied') {
    btn.innerHTML = bellHtml('ic-bell-off', '通知被拦截');
    btn.title = '浏览器已拦截通知：点地址栏左侧站点图标 → 通知 → 允许';
    btn.classList.add('off');
  } else {
    btn.innerHTML = bellHtml('ic-bell', '开提醒');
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
  startTitleBlink(`🔔 新消息 · ${name}`, 15000);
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
  startTitleBlink(`⏰ 待跟进 · ${name}`, 15000);
}

function showHandoffNotify(h) {
  const key = `${h.jid || ''}|${h.ts || 0}|${h.content || ''}`;
  const now = Date.now();
  if (!state.shownHandoffs) state.shownHandoffs = new Map();
  const prev = state.shownHandoffs.get(key);
  if (prev && now - prev < 120000) return;
  state.shownHandoffs.set(key, now);
  if (state.shownHandoffs.size > 300) state.shownHandoffs.delete(state.shownHandoffs.keys().next().value);
  const c = state.contacts.find((x) => x.jid === h.jid) || state.customers.find((x) => x.jid === h.jid);
  const name = h.name || (c && c.name) || h.phone || '客户';
  const isQuote = h.quoteReady === true || /报价信息已齐|报价信息齐全/.test(String(h.content || ''));
  const title = isQuote ? `🔥 报价信息齐全 · 请人工接手：${name}` : `👤 客户需要人工接管：${name}`;
  const body = h.content || (isQuote ? '报价所需信息已齐全，AI 已停止托管，等待你制作报价单' : 'AI 已停止托管，等待你人工接手跟进');
  let shown = false;
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(title, { body, tag: `wsai-handoff-${h.jid}`, renotify: true });
      n.onclick = () => { window.focus(); if (state.currentJid !== h.jid) { setView('chats'); openChat(h.jid); } n.close(); };
      shown = true;
    } catch {}
  }
  if (!shown) toast(`${title}：${body}`);
  else toast(`${title}（已停止 AI，等待处理）`, 6000);
  beep();
  startTitleBlink(`🔥 待报价 · ${name}`, 20000);
}

async function pollNotify() {
  if (state.notifyBusy) return; // 网络慢时避免 5 秒轮询叠加堆积
  state.notifyBusy = true;
  try {
    const since = state.notifySince || 0;
    const data = await api(`/api/notify?since=${since}`);
    if (!since) { state.notifySince = data.now; lastNotifiedTs = data.now; lastFollowupTs = data.now; lastHandoffTs = data.now; return; } // 首次只对齐时间，不弹旧消息
    state.notifySince = Math.max(state.notifySince, data.now);
    for (const m of data.items || []) {
      if (m.ts <= lastNotifiedTs) continue;
      lastNotifiedTs = Math.max(lastNotifiedTs, m.ts);
      if (Date.now() - m.ts > 5 * 60000) continue; // 超过 5 分钟的旧消息不弹
      if (!state.shownMsgIds) state.shownMsgIds = new Set();
      if (state.shownMsgIds.has(m.id)) continue;
      state.shownMsgIds.add(m.id);
      if (state.shownMsgIds.size > 600) state.shownMsgIds.delete(state.shownMsgIds.values().next().value);
      if (document.hidden || state.currentJid !== m.jid) showNotify(m); // 正在看这个会话时不打扰
    }
    for (const f of data.followups || []) {
      if (f.follow_up_at <= lastFollowupTs) continue;
      lastFollowupTs = Math.max(lastFollowupTs, f.follow_up_at);
      showFollowupNotify(f);
    }
    for (const h of data.handoffs || []) {
      if (h.ts <= lastHandoffTs) continue;
      lastHandoffTs = Math.max(lastHandoffTs, h.ts);
      if (Date.now() - h.ts > 10 * 60000) continue;
      showHandoffNotify(h);
    }
  } catch {} finally { state.notifyBusy = false; }
}

// ---------- SSE 实时事件（毫秒级：来信置顶、气泡直出、回执变绿、译文回填、转人工提醒） ----------
let sseConn = null;
let sseRetryTimer = null;
let sseRetry = 0;
let sseRaf = 0;
function scheduleRenderMessages() {
  if (state.currentJid) schedulePersistThread(state.currentJid);
  if (sseRaf) return;
  sseRaf = requestAnimationFrame(() => { sseRaf = 0; renderMessages(); renderPinBar(); });
}
function applyCurrentContactSnapshot(contact) {
  if (!contact || state.currentJid !== contact.jid) return;
  const ae = document.activeElement;
  const busyInfo = state.infoDirty || (ae && $('#infoPanel')?.contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName));
  state.contact = { ...(state.contact || {}), ...contact };
  const tc = state.threadCache.get(contact.jid);
  if (tc) { tc.contact = state.contact; schedulePersistThread(contact.jid); }
  state.headerSig = '';
  if (!busyInfo) { state.infoSig = ''; state.infoRenderSig = ''; }
  try { renderChatHeader(); } catch {}
  if (!busyInfo && state.infoOpen) { try { renderInfoPanel(); } catch {} }
}
function mergeSseContact(contact, opts = {}) {
  if (!contact || !contact.jid) return;
  const jid = contact.jid;
  const mergeArr = (arr, allowPush = true) => {
    if (!Array.isArray(arr)) return false;
    const i = arr.findIndex((x) => x.jid === jid);
    if (i >= 0) arr[i] = { ...arr[i], ...contact };
    else if (allowPush) arr.push(contact);
    return true;
  };
  // 左侧列表有筛选/搜索时，不把不符合当前筛选的新联系人硬塞进去；后续 loadContacts 会按服务端筛选结果刷新
  const listUnfiltered = state.filter === 'all' && !state.q;
  mergeArr(state.contacts, listUnfiltered);
  if (state.customers && state.customers.length) mergeArr(state.customers, true);
  state.contacts.sort((a, b) => (Number(b.last_ts) || 0) - (Number(a.last_ts) || 0));
  if (state.currentJid === jid) {
    const ae = document.activeElement;
    const busyInfo = state.infoDirty || (ae && $('#infoPanel')?.contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName));
    state.contact = { ...(state.contact || {}), ...contact };
    const tc = state.threadCache.get(jid);
    if (tc) { tc.contact = state.contact; schedulePersistThread(jid); }
    renderChatHeader();
    if (!busyInfo) renderInfoPanel();
  }
  renderContacts();
  scheduleSaveContactsCache();
  if (state.view === 'customers' && state.customers && state.customers.length) renderCustomers();
  if (opts.after) opts.after();
}
function mergeSseMessage(message, jid) {
  if (!message || state.currentJid !== jid) return false;
  if (!Array.isArray(state.messages)) state.messages = [];
  const i = state.messages.findIndex((m) => m.id === message.id);
  if (i >= 0) state.messages[i] = { ...state.messages[i], ...message };
  else { state.messages.push(message); state.messages.sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0)); }
  state.threadEtag = '';
  // 不再清空 msgSig：由 renderMessages 的 keyed 对比只更新变化的那一条，避免整屏重绘/气泡重播
  const tc = state.threadCache.get(jid);
  if (tc) { tc.messages = state.messages; tc.etag = ''; tc.contact = state.contact; schedulePersistThread(jid); }
  return true;
}
function handleSsePayload(e) {
  let d = {};
  try { d = JSON.parse(e.data || '{}'); } catch { return null; }
  return d;
}
function connectEvents() {
  if (!('EventSource' in window)) return;
  try { if (sseConn) sseConn.close(); } catch {}
  if (sseRetryTimer) { clearTimeout(sseRetryTimer); sseRetryTimer = null; }
  try { sseConn = new EventSource('/api/events'); } catch { return; }
  const es = sseConn;
  sseConn.addEventListener('hello', () => { sseRetry = 0; });
  sseConn.addEventListener('settings', (e) => {
    const d = handleSsePayload(e); if (!d) return;
    const changed = (d.ai_global !== undefined && String(d.ai_global) !== String(state.settings?.ai_global ?? ''))
      || (d.ai_followup_enabled !== undefined && String(d.ai_followup_enabled) !== String(state.settings?.ai_followup_enabled ?? ''));
    if (d.ai_global !== undefined) { state.settings = state.settings || {}; state.settings.ai_global = String(d.ai_global); }
    if (d.ai_followup_enabled !== undefined) { state.settings = state.settings || {}; state.settings.ai_followup_enabled = String(d.ai_followup_enabled); }
    if ((changed || d.masterResetCount > 0) && Date.now() - (state.masterSwitchAt || 0) > 2000) {
      refreshMasterSwitchUi({ skipContacts: true });
      loadContacts(true);
    } else { applySettings(); }
  });
  sseConn.addEventListener('contact', (e) => {
    const d = handleSsePayload(e); if (!d || !d.contact) return;
    mergeSseContact(d.contact);
  });
  sseConn.addEventListener('msg', (e) => {
    const d = handleSsePayload(e); if (!d || !d.jid) return;
    const isCurrent = state.currentJid === d.jid;
    const m = d.message || {};
    // 正在看的会话不显示未读：服务端稍后会随线程加载清零，这里先把推送中的 unread 视为 0
    if (d.contact) mergeSseContact(isCurrent ? { ...d.contact, unread: 0 } : d.contact);
    if (isCurrent && m.id) {
      mergeSseMessage(m, d.jid);
      scheduleRenderMessages();
      // 客户来信：清未读并同步最新线程状态；自家外发消息已实时带全量 contact/message，不再每条都整段回拉
      if (m.dir === 'in') setTimeout(() => { if (state.currentJid === d.jid && !(state.threadBusy && state.threadBusyJid === d.jid)) loadThread(false); }, 60);
    }
    if (m.dir === 'in' && (document.hidden || !isCurrent)) {
      if (!state.shownMsgIds) state.shownMsgIds = new Set();
      if (!state.shownMsgIds.has(m.id)) {
        state.shownMsgIds.add(m.id);
        if (state.shownMsgIds.size > 600) state.shownMsgIds.delete(state.shownMsgIds.values().next().value);
        const c = d.contact || state.contacts.find((x) => x.jid === d.jid) || {};
        showNotify({ ...c, ...m, jid: d.jid, name: c.name || m.push_name || '' });
      }
    }
  });
  sseConn.addEventListener('ack', (e) => {
    const d = handleSsePayload(e); if (!d || !d.id) return;
    const apply = (arr) => { const m = (arr || []).find((x) => x.id === d.id); if (m) { m.ack = d.ack; m.ack_ts = d.ack_ts || m.ack_ts; return true; } return false; };
    let hit = false;
    if (state.currentJid === d.jid) hit = apply(state.messages);
    if (!hit) { const tc = state.threadCache.get(d.jid); if (tc) { apply(tc.messages); schedulePersistThread(d.jid); } }
    if (hit && state.currentJid === d.jid) scheduleRenderMessages();
  });
  sseConn.addEventListener('translate', (e) => {
    const d = handleSsePayload(e); if (!d || !d.id) return;
    const apply = (arr) => { const m = (arr || []).find((x) => x.id === d.id); if (m) { m.translated = d.translated || m.translated; return true; } return false; };
    let hit = false;
    if (state.currentJid === d.jid) { hit = apply(state.messages); if (hit) { state.threadEtag = ''; scheduleRenderMessages(); } }
    if (!hit) { const tc = state.threadCache.get(d.jid); if (tc) { apply(tc.messages); schedulePersistThread(d.jid); } }
  });
  sseConn.addEventListener('refresh', (e) => {
    const d = handleSsePayload(e); if (!d) return;
    if (state.currentJid && (!d.jid || d.jid === state.currentJid)) {
      state.threadEtag = '';
      setTimeout(() => { if (!(state.threadBusy && state.threadBusyJid === state.currentJid)) loadThread(false); }, 40);
    }
  });
  sseConn.addEventListener('handoff', (e) => {
    const d = handleSsePayload(e); if (!d) return;
    if (d.contact) mergeSseContact(d.contact);
    showHandoffNotify(d);
    if (state.currentJid === d.jid) {
      state.threadEtag = '';
      setTimeout(() => { if (!(state.threadBusy && state.threadBusyJid === d.jid)) loadThread(false); }, 40);
    } else {
      // 非当前会话也同步线程缓存失效，点击切换时直接拿到最新状态
      const tc = state.threadCache.get(d.jid); if (tc) tc.etag = '';
    }
  });
  es.onerror = () => {
    if (sseConn !== es) return; // 旧连接已废弃后的迟到错误，不能关掉新连接
    try { es.close(); } catch {}
    sseConn = null;
    sseRetry = Math.min(6, sseRetry + 1);
    sseRetryTimer = setTimeout(connectEvents, 500 * Math.pow(2, sseRetry - 1));
  };
}

// ---------- 外贸工作台：报价单 / 形式发票 PI / 汇率换算 ----------
const DOC_CURRENCIES = ['USD', 'CNY', 'EUR', 'GBP', 'AUD', 'CAD', 'JPY', 'KRW', 'HKD', 'SGD', 'NZD', 'AED', 'SAR', 'MXN', 'BRL', 'RUB', 'INR', 'IDR', 'MYR', 'THB', 'VND', 'PHP', 'TRY', 'ZAR', 'NGN', 'PLN', 'SEK', 'CHF', 'ARS', 'CLP', 'COP', 'PEN', 'EGP', 'ILS', 'PKR', 'BDT', 'KZT', 'UAH', 'CZK', 'HUF', 'RON', 'DKK', 'NOK'];
const DOC_CUR_SYM = { USD: '$', EUR: '€', GBP: '£', CNY: '¥', JPY: '¥', HKD: 'HK$', AUD: 'A$', CAD: 'C$', SGD: 'S$' };
const DOC_STATUS = { draft: '草稿', sent: '已发客户', confirmed: '已确认' };
// Incoterms 2020 中文说明：给老板看的费用/风险/清关责任提示，选不同条款心里有底
const INCOTERM_INFO = {
  EXW: '【EXW 工厂交货】卖方只在工厂把货交给买方，出口报关、内陆运输、海运费、保险、进口清关全由买方负责。报价最低、卖方责任最小；适合客户在中国有货代/代理，或老客户自己安排提货。',
  FCA: '【FCA 货交承运人】卖方负责出口报关，把货交给买方指定的承运人（仓库/货代）后风险转移；适合空运、快递或买方指定货代。',
  FAS: '【FAS 装运港船边交货】卖方把货运到装运港码头船边即完成交货（海运/内河），出口报关由卖方办；装船费和海运费由买方承担，适合大件/散货。',
  FOB: '【FOB 装运港船上交货】最常见出口条款：卖方负责出口报关和货物装上船前的费用，货物在装运港装上船后风险转给买方；海运费和保险由买方付。报价要写清装运港（如 FOB Shanghai）。',
  CFR: '【CFR 成本加运费】卖方负责出口报关并支付到目的港的海运费，但风险仍在装运港装船时转移给买方；买方自己买保险。适合客户想让你包海运费但自己安排保险。',
  CIF: '【CIF 成本、保险费加运费】卖方负责出口报关、海运费和基础货运保险（通常 ICC C 条款），风险同样在装运港装船时转移；中小买家常用。注意：保险赔的是买方，清关和进口税费仍由买方负责。',
  CPT: '【CPT 运费付至】卖方支付到指定目的地（如内陆城市/机场）的运费，货交给第一承运人后风险转移；适合空运/陆运/快递，不包含进口清关和关税。',
  CIP: '【CIP 运费和保险费付至】卖方负责运费和保险到指定目的地，货交第一承运人后风险转移；CIP 通常要求 ICC A 条款全额保险，费用比 CIF 高。',
  DAP: '【DAP 目的地交货】卖方负责把货运到买方指定目的地（不含卸货），风险到目的地交给买方时转移；买方负责进口清关、税费和卸货。适合门到门但客户自己清关。',
  DPU: '【DPU 卸货地交货】卖方负责运到指定目的地并卸货，交给买方后风险转移；买方负责进口清关和关税。必须写清具体交货地点。',
  DDP: '【DDP 完税后交货】卖方负责出口报关、国际运输、进口清关和全部关税/税费，送到买方指定地点；卖方责任和风险最大，报价前务必核对目的国关税、认证和清关要求，谨慎使用。',
};
function updateIncotermHint() {
  const sel = $('#docIncoterm'); const hint = $('#docIncotermHint');
  if (!sel || !hint) return;
  hint.textContent = INCOTERM_INFO[sel.value] || '按 Incoterms 2020：贸易术语决定费用、风险与清关由谁负责，请按本次单证/报检和客户要求选择。';
}
function docFxRateOf(cur, fx = state.fx) {
  const c = String(cur || 'USD').toUpperCase();
  if (c === 'CNY') return 1;
  const rates = fx && fx.rates;
  if (!rates || !(Number(rates.CNY) > 0) || !(Number(rates[c]) > 0)) return 0;
  return Number(rates.CNY) / Number(rates[c]); // 1 单位报价币种 = 多少人民币
}
function round4(n) { return Math.round((Number(n) || 0) * 10000) / 10000; }
function round2f(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function docUnitMoney(n, cur) {
  const sym = DOC_CUR_SYM[cur] || '';
  const v = (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  return sym ? `${sym}${v}` : `${cur} ${v}`;
}
async function copyPlainText(text) {
  const s = String(text || '');
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(s); return true; }
  } catch {}
  const ta = document.createElement('textarea');
  ta.value = s; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch {}
  ta.remove();
  return ok;
}
state.docs = [];
state.docsPage=1;
state.docsPagination={page:1,pages:1,total:0};
let docsLoadSequence=0;
state.docsTab = 'quotation'; // v0.7.45：去掉销售看板入口，工作台默认打开报价单
state.editingDocId = 0;
state.editingDocType = '';
state.savingDoc = false;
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

async function loadDocs(skipCustomers = false) {
  const sequence=++docsLoadSequence;
  try {
    const params=new URLSearchParams({page:String(state.docsPage),type:state.docsTab==='pi'?'pi':'quotation',q:$('#docSearch').value.trim(),status:$('#docStatusFilter').value});
    const d = await api('/api/docs?'+params);
    if(sequence!==docsLoadSequence)return;
    state.docs = d.docs || [];state.docsPagination=d.pagination||{page:1,pages:1,total:state.docs.length};state.docsPage=state.docsPagination.page;
    if (!skipCustomers || !state.docCustomers.length){
      const contacts=await api('/api/contacts?limit=2000');
      if(sequence!==docsLoadSequence)return;
      state.docCustomers=contacts.contacts||[];
    }
    renderDocs(); fillDocCustomerSelect();
    // 从右侧客户栏跳转：直接为该客户新建报价单/PI，或打开已有单证编辑
    if (state.pendingDocCustomer) {
      const pd = state.pendingDocCustomer; state.pendingDocCustomer = null;
      if(!state.docCustomers.some(c=>c.jid===pd.jid)){toast('未找到对应客户，暂未创建报价草稿');return}
      await newDoc();
      if(sequence!==docsLoadSequence)return;
      $('#docCustomer').value = pd.jid;
      $('#docCustomer').dispatchEvent(new Event('change', { bubbles: true }));
    } else if (state.pendingDocEdit) {
      const id = state.pendingDocEdit; state.pendingDocEdit = 0;
      editDoc(id);
    }
  } catch(e) {if(sequence===docsLoadSequence)toast(e.message||'单证加载失败')}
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

window.TradeUI.init({api,toast,chat:jid=>{setView('chats');openChat(jid)}});
const salesLabels={all:'全部',quote:'待报价',reply:'待回复',review:'待核实 / 接手',due:'到期跟进',collect:'询价中'};
const steps={category:'先确认包型',style:'请客户选款',quantity:'确认采购量',review:'核对报价条件'};
let boardFilter='all',boardPage=1,boardRequest=0,boardSearch='';
function salesCue(c){
  const node=$('#salesCue'),s=c.slots||{},sale=s.sales||{};
  const quote=c.alert_kind==='quote',stop=c.ai_followup_hold_reason==='customer_stop';
  const label=stop?'客户已停联 · 请勿主动联系':quote?'待人工核价 · 请核对最新来信':sale.price&&c.status==='ai'?steps[sale.step]:c.alert_kind==='verification'?'待核实 · 请查看接待任务':'';
  node.classList.toggle('hidden',!label);
  node.classList.toggle('urgent',quote||stop);
  node.textContent=[label,!stop&&s.sku,!stop&&s.qty_num>0&&s.qty_num+' 件',quote&&'自动跟进已关闭'].filter(Boolean).join('  ·  ');
}
async function loadBoard(){
  const id=++boardRequest,el=$('#salesBoard');
  try{
    const d=await api('/api/sales-board?'+new URLSearchParams({filter:boardFilter,page:String(boardPage),q:boardSearch}));
    if(id!==boardRequest||state.docsTab!=='board')return;
    boardPage=d.page;
    const cards=Object.entries(salesLabels).map(([k,label])=>`<button data-bucket="${k}" aria-pressed="${k===boardFilter}">${label}<strong>${d.counts[k]}</strong></button>`).join('');
    const rows=d.rows.map(r=>{
      const t=r.bucket==='due'?r.follow_up_at:r.created_ts||r.ts;
      const minutes=Math.max(0,Math.floor((d.now-t)/60000));
      const age=!t?'':minutes>=1440?Math.floor(minutes/1440)+' 天':minutes>=60?Math.floor(minutes/60)+' 小时':minutes+' 分钟';
      const next=r.updated?'转交后有新来信，先复核再报价':r.title||({due:r.follow_up_note||'查看跟进计划',reply:'客户最后发言，查看是否需要回复',collect:steps[r.step]||'确认需求'})[r.bucket]||'查看对话并核实需求';
      return `<article class="queue-row ${r.bucket}"><div class="queue-who"><b>${esc(r.name||r.code||'未命名客户')}</b><small>${esc([r.code,r.country].filter(Boolean).join(' · '))}</small></div>
       <div class="queue-work"><strong>${esc(next)}</strong><small>${esc((r.dir==='in'?'客户 · ':r.dir==='out'?'我方 · ':'')+(r.latest||r.summary||'查看对话'))}</small></div>
       <div class="queue-clock">${salesLabels[r.bucket]}<small>${esc(age)}${age?'前':''}</small></div>
       <div class="queue-actions"><button class="btn sm" data-thread="${esc(r.jid)}">看对话</button>${r.bucket==='quote'&&!r.updated?'<button class="btn primary sm" data-draft="'+esc(r.jid)+'">建报价</button>':''}</div></article>`;
    }).join('');
    el.innerHTML=`<div class="queue-top"><div><h2>销售看板</h2><span>每位客户按优先事项显示一次 · ${esc(new Date(d.now).toLocaleTimeString())}</span></div><button class="btn sm" data-refresh>刷新</button></div>
      <div class="queue-count">${cards}</div>
      <form id="queueFind"><input aria-label="搜索销售看板" maxlength="100" value="${esc(boardSearch)}" placeholder="客户、国家、款号或任务"><button class="btn sm">搜索</button>${boardSearch?'<button type="button" class="btn sm" data-clear>清除</button>':''}</form>
      <div class="queue-list">${rows||'<p>当前没有匹配的客户</p>'}</div><div class="queue-foot"><button class="btn sm" data-page="-1" ${d.page<=1?'disabled':''}>上一页</button> ${d.page} / ${d.pages} <button class="btn sm" data-page="1" ${d.page>=d.pages?'disabled':''}>下一页</button></div>`;
  }catch(e){if(id===boardRequest)el.innerHTML='<p>看板加载失败 <button class="btn sm" data-refresh>重试</button></p>'}
}
$('#salesBoard').addEventListener('submit',e=>{
 e.preventDefault();boardSearch=e.target.querySelector('input').value.trim();boardPage=1;loadBoard();
});
$('#salesBoard').addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b||b.type==='submit'&&b.form)return;
 const a=b.dataset;
 if(a.thread){setView('chats');openChat(a.thread);return}
 if(a.draft){
   b.disabled=true;
   try{
     const d=await api('/api/sales-board/check?jid='+encodeURIComponent(a.draft));
     if(!b.isConnected||state.view!=='docs'||state.docsTab!=='board')return;
     if(!d.eligible){toast('报价状态已变化，请先看最新对话');loadBoard();return}
     state.pendingDocCustomer={jid:a.draft,type:'quotation'};setDocsTab('quotation');
   }catch(e){toast('暂时无法核对状态，请重试')}finally{b.disabled=false}
   return;
 }
 if(a.bucket){boardFilter=a.bucket;boardPage=1}
 if(a.page)boardPage+=Number(a.page);
 if('clear' in a){boardSearch='';boardPage=1}
 loadBoard();
});

// ---------- v0.7.45 商机漏斗 + 输单原因 ----------
const FUNNEL_LABEL = { new: '新询盘', contacted: '已联系', quoted: '已报价', sampling: '样品中', won: '已成交', lost: '已流失' };
let funnelRequest = 0;
async function loadFunnel() {
  const id = ++funnelRequest, el = $('#funnelPane');
  if (!el) return;
  try {
    const d = await api('/api/funnel');
    if (id !== funnelRequest || state.docsTab !== 'funnel') return;
    const stages = d.stages || [];
    const max = Math.max(1, ...stages.map((s) => s.count));
    const money = (v) => (Number(v) || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
    const stageCards = stages.map((s) => {
      const w = Math.max(s.count ? 6 : 0, Math.round((s.count / max) * 100));
      return `<div class="fn-stage st-${esc(s.stage)}">
        <span class="fn-stage-name">${esc(FUNNEL_LABEL[s.stage] || s.stage)}</span>
        <b class="fn-stage-count">${s.count}</b>
        <span class="fn-bar"><i style="width:${w}%"></i></span>
        <small>意向金额 $${money(s.value)}</small>
      </div>`;
    }).join('');
    const lostTotal = d.lostTotal || 0;
    const totalValue = stages.reduce((n, s) => n + (Number(s.value) || 0), 0);
    const wonCount = stages.find((s) => s.stage === 'won')?.count || 0;
    const openCount = Math.max(0, (d.total || 0) - lostTotal);
    const winRate = openCount ? Math.round((wonCount / openCount) * 100) : 0;
    const moneyShort = (v) => Number(v) >= 1000000 ? '$' + (Number(v) / 1000000).toFixed(1) + 'M' : '$' + money(v);
    const reasonRows = (d.lostReasons || []).map((r) => {
      const pct = lostTotal ? Math.round((r.count / lostTotal) * 100) : 0;
      return `<div class="fn-reason"><span class="fn-reason-name">${esc(r.reason)}</span><span class="fn-reason-bar"><i style="width:${Math.max(r.count ? 6 : 0, pct)}%"></i></span><b>${r.count}</b><small>${pct}%</small></div>`;
    }).join('') || '<p class="muted sm">还没有标记为「已流失」的客户。在右侧「客户资料卡 → 销售阶段」选「已流失」并选择输单原因即可统计。</p>';
    const lostRows = (d.lostRows || []).map((r) => `<article class="fn-lost-row">
      <div class="fn-lost-who"><b>${esc(r.name || r.code || '未命名客户')}</b><small>${esc([r.code, r.country, r.phone].filter(Boolean).join(' · '))}</small></div>
      <div class="fn-lost-why"><span class="mini-tag">${esc(r.lost_reason || '未填写')}</span><small>${esc(r.summary || r.note || '—')}</small></div>
      <div class="fn-lost-meta">${Number(r.deal_value) > 0 ? `<small>意向 $${money(r.deal_value)}</small>` : ''}<small>${r.lost_ts ? fmtDateTime(r.lost_ts) : fmtTime(r.last_ts)}</small></div>
      <button class="btn sm" data-fn-open="${esc(r.jid)}">看对话</button>
    </article>`).join('');
    el.innerHTML = `<div class="fn-hero">
      <div class="fn-head"><div class="fn-title"><span class="fn-title-ic"><svg class="ic" aria-hidden="true"><use href="#ic-trend"></use></svg></span><div><h2>商机漏斗</h2><span class="muted sm">共 ${d.total || 0} 位客户 · 已流失 ${lostTotal} 位 · 更新于 ${esc(new Date(d.now || Date.now()).toLocaleTimeString())}</span></div></div><button class="btn sm" data-funnel-refresh><svg class="ic" aria-hidden="true"><use href="#ic-refresh"></use></svg> 刷新</button></div>
      <div class="fn-summary">
        <div class="fn-sum"><small>客户总数</small><b>${d.total || 0}</b><span>位客户</span></div>
        <div class="fn-sum fn-sum-teal"><small>意向总金额</small><b>${moneyShort(totalValue)}</b><span>全部阶段合计</span></div>
        <div class="fn-sum fn-sum-green"><small>已成交</small><b>${wonCount}</b><span>赢单率 ${winRate}%</span></div>
        <div class="fn-sum fn-sum-violet"><small>推进中</small><b>${openCount - wonCount}</b><span>待转化商机</span></div>
      </div>
    </div>
      <div class="fn-stages">${stageCards}</div>
      <div class="fn-grid">
        <div class="fn-card"><h3>输单原因分布</h3><div class="fn-reasons">${reasonRows}</div></div>
        <div class="fn-card"><h3>最近流失客户（${lostTotal}）</h3><div class="fn-lost-list">${lostRows || '<p class="muted sm">暂无流失客户</p>'}</div></div>
      </div>`;
  } catch (e) {
    if (id === funnelRequest) el.innerHTML = '<p class="muted" style="padding:20px">商机漏斗加载失败 <button class="btn sm" data-funnel-refresh>重试</button></p>';
  }
}
$('#funnelPane')?.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.funnelRefresh !== undefined) { loadFunnel(); return; }
  if (b.dataset.fnOpen) { setView('chats'); openChat(b.dataset.fnOpen); }
});

function renderDocs() {
  const board=state.docsTab==='board';
  const funnel=state.docsTab==='funnel';
  $('#salesBoard').classList.toggle('hidden',!board);
  const body = $('#docsBody'); if (!body) return;
  const isFx = state.docsTab === 'fx';
  const isTrade = state.docsTab === 'trade';
  $('#tradePane').classList.toggle('hidden',!isTrade);
  $('#funnelPane')?.classList.toggle('hidden',!funnel);
  $('#docsListPane').classList.toggle('hidden', board || funnel || isTrade || isFx || !$('#docEditor').classList.contains('hidden'));
  $('#fxPane').classList.toggle('hidden', !isFx);
  $('#btnNewDoc').classList.toggle('hidden', board || funnel || isTrade || isFx);
  document.querySelectorAll('#docsTabs .chip').forEach((b) => b.classList.toggle('active', b.dataset.dt === state.docsTab));
  if(board){loadBoard();return}
  if(funnel){loadFunnel();return}
  if (isTrade) { window.TradeUI.show(); return; }
  if (isFx) return;
  const list = (state.docs || []).filter((d) => (d.type === 'pi' ? 'pi' : 'quotation') === state.docsTab);
  const typeLabel = state.docsTab === 'pi' ? '形式发票 PI' : '报价单';
  $('#btnNewDoc').textContent = `+ 新建${typeLabel}`;
  const pg=state.docsPagination;
  $('#docPageInfo').textContent='共 '+pg.total+' 张 · 第 '+pg.page+' / '+pg.pages+' 页';
  $('#docPagePrev').disabled=pg.page<=1;
  $('#docPageNext').disabled=pg.page>=pg.pages;
  const docsTbl = document.querySelector('#docsListPane .cust-table');
  if (docsTbl) docsTbl.classList.toggle('is-empty', !list.length);
  if (!list.length) {
    body.innerHTML = `<tr class="docs-empty-row"><td colspan="9"><div class="docs-empty">
      <span class="docs-empty-ic"><svg class="ic" aria-hidden="true"><use href="#ic-file"></use></svg></span>
      <b>还没有匹配的${typeLabel}</b>
      <p>调整筛选条件，或新建一份${typeLabel}。确认款式、数量与报价后即可打印或发送给客户。</p>
      <button type="button" class="btn primary sm" data-docs-new>+ 新建${typeLabel}</button>
    </div></td></tr>`;
    return;
  }
  body.innerHTML = list.map((d) => `<tr data-id="${d.id}">
    <td><b>${esc(d.doc_no)}</b></td>
    <td>${d.type === 'pi' ? '<span class="tag human">PI</span>' : '<span class="tag ai">报价单</span>'}</td>
    <td>${esc(d.customer_company || d.customer_name || '-')}</td>
    <td>${esc(d.customer_country || '-')}</td>
    <td>${esc(d.currency)}</td>
    <td><b>${docMoney(d.total, d.currency)}</b>${d.base_currency === 'CNY' && d.currency !== 'CNY' && Number(d.fx_rate) > 0 ? `<div class="muted sm">≈ ¥${((Number(d.total) || 0) * Number(d.fx_rate)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>` : ''}</td>
    <td><select class="doc-status-sel" data-id="${d.id}">${Object.entries(DOC_STATUS).map(([k, v]) => `<option value="${k}" ${d.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
    <td>${fmtDateTime(d.updated_ts)}</td>
    <td class="doc-ops">
      ${d.type === 'quotation' && d.status !== 'draft' ? '<button class="btn sm" data-dact="convert" data-id="'+d.id+'">转 PI</button>' : ''}
      <button class="btn sm" data-dact="edit" data-id="${d.id}">编辑</button>
      <button class="btn sm" data-dact="print" data-id="${d.id}">打印</button>
      <button class="btn sm" data-dact="copy" data-id="${d.id}" title="复制排版好的文字报价，直接粘贴到 WhatsApp">复制文字</button>
      <button class="btn sm" data-dact="del" data-id="${d.id}">删除</button>
    </td>
  </tr>`).join('');
}

function setDocsTab(dt) {
  state.docsPage=1;
  ++docsLoadSequence;
  state.docsTab = dt;
  closeDocEditor(true);
  renderDocs();
  if(['board','trade','funnel'].includes(dt))return;
  if (dt === 'fx') { if (!state.fx) loadFx(); else renderFx(); }
  else loadDocs();
}

$('#docsTabs').addEventListener('click', (e) => {
  const b = e.target.closest('.chip'); if (!b) return;
  setDocsTab(b.dataset.dt);
});

$('#docFilters').addEventListener('submit',e=>{e.preventDefault();state.docsPage=1;loadDocs(true)});
$('#docStatusFilter').addEventListener('change',()=>{state.docsPage=1;loadDocs(true)});
$('#docPagePrev').addEventListener('click',()=>{if(state.docsPage>1){state.docsPage--;loadDocs(true)}});
$('#docPageNext').addEventListener('click',()=>{if(state.docsPage<state.docsPagination.pages){state.docsPage++;loadDocs(true)}});
$('#docsBody').addEventListener('click', async (e) => {
  if (e.target.closest('[data-docs-new]')) { newDoc(); return; }
  const b = e.target.closest('[data-dact]'); if (!b) return;
  const id = Number(b.dataset.id);
  if (b.dataset.dact === 'edit') editDoc(id);
  else if (b.dataset.dact === 'convert') {
    try { await window.TradeUI.convert(id); setDocsTab('pi'); } catch(e) { toast(e.message); }
  }
  else if (b.dataset.dact === 'print') window.open(`/api/docs/${id}/print`, '_blank');
  else if (b.dataset.dact === 'copy') {
    try {
      const r = await api(`/api/docs/${id}/text`);
      const ok = await copyPlainText(r.text);
      toast(ok ? '已复制文字报价，可直接粘贴到 WhatsApp 发送' : '复制失败，请进入编辑后重试');
    } catch (err) { toast(err.message || '复制失败'); }
  }
  else if (b.dataset.dact === 'del') {
    if (!confirm('确定删除这张单证吗？删除后不可恢复。')) return;
    try { await api(`/api/docs/${id}`, { method: 'DELETE' }); toast('已删除'); loadDocs(true); } catch (err) { toast(err.message); }
  }
});
$('#docsBody').addEventListener('change', async (e) => {
  const sel = e.target.closest('.doc-status-sel'); if (!sel) return;
  try {
    await api(`/api/docs/${sel.dataset.id}/status`, { method: 'POST', body: { status: sel.value } });
    toast('状态已更新'); loadDocs(true);
  } catch (err) { toast(err.message); loadDocs(true); }
});

// ----- 单证编辑器 -----
function openDocEditorShell(title) {
  closeDocEditor(true);
  state.editingDocId = 0;
  $('#docEditTitle').textContent = title;
  $('#docNoLabel').textContent = '保存后自动生成单号';
  $('#docsView')?.classList.add('editing');
  $('#docsListPane').classList.add('hidden');
  $('#fxPane').classList.add('hidden');
  $('#docEditor').classList.remove('hidden');
  $('#btnNewDoc').classList.add('hidden');
  fillDocCustomerSelect();
  $('#docItems').innerHTML = '';
  addDocItemRow({ unit: 'pcs' });
}

function closeDocEditor(silent) {
  $('#docsView')?.classList.remove('editing');
  const ed = $('#docEditor'); if (!ed) return;
  if (!ed.classList.contains('hidden')) {
    ed.classList.add('hidden');
    if (!silent) renderDocs();
    else { $('#docsListPane').classList.toggle('hidden', state.docsTab === 'fx'); $('#btnNewDoc').classList.toggle('hidden', state.docsTab === 'fx'); }
  }
}

function applyDocFx(cur, savedRate = 0, savedSource = '', savedTs = 0) {
  // 不阻塞等待网络：汇率缺失时先让编辑器立即可用，后台拉取完成后自动回填
  if ((!state.fx || !state.fx.rates) && cur !== 'CNY') loadFx().catch(() => {});
  const live = docFxRateOf(cur, state.fx);
  const rate = Number(savedRate) > 0 ? Number(savedRate) : live;
  const inp = $('#docFxRate');
  if (inp) inp.value = rate > 0 ? String(round4(rate)) : '';
  const curEl = $('#docFxCur'); if (curEl) curEl.textContent = cur;
  const srcEl = $('#docFxSrc');
  if (srcEl) {
    if (cur === 'CNY') srcEl.textContent = '报价币种为人民币，无需换算';
    else if (Number(savedRate) > 0) srcEl.textContent = savedSource ? `已存汇率 · ${savedSource}` : '单证已保存汇率';
    else srcEl.textContent = rate > 0 ? `自动汇率${state.fx?.source ? ' · ' + state.fx.source : ''}` : '未取到汇率，请手动填写';
  }
  state.docFxSavedRate = Number(savedRate) > 0 ? Number(savedRate) : 0;
  state.docFxSource = Number(savedRate) > 0 ? (savedSource || '单证已保存汇率') : (cur === 'CNY' ? 'CNY' : (state.fx?.source || ''));
  state.docFxTs = Number(savedRate) > 0 ? (Number(savedTs) || Date.now()) : (state.fx?.ts || Date.now());
}

async function newDoc() {
  const isPI = state.docsTab === 'pi';
  state.editingDocId = 0;
  state.editingDocType = isPI ? 'pi' : 'quotation';
  openDocEditorShell(isPI ? '新建形式发票 PROFORMA INVOICE' : '新建报价单 QUOTATION');
  $('#docCustomer').value = '';
  $('#docCompany').value = ''; $('#docContact').value = ''; $('#docPhone').value = ''; $('#docCountry').value = ''; $('#docEmail').value = '';
  $('#docCurrency').value = 'USD'; $('#docIncoterm').value = 'FOB'; $('#docPort').value = '';
  const validEl = $('#docValid');
  if (validEl) {
    validEl.type = isPI ? 'text' : 'date';
    validEl.placeholder = isPI ? '例如 100% before shipment 或 2027-01-15' : '';
    if (isPI) validEl.value = '';
    else {
      const d = new Date(); d.setDate(d.getDate() + 15);
      validEl.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
  }
  const vl = $('#docValidLabel');
  if (vl && vl.firstChild) vl.firstChild.textContent = isPI ? '付款期限 / 有效期说明' : '报价有效期至';
  $('#docPayment').value = '100% before shipment';
  $('#docLead').value = 'To be confirmed';
  $('#docFreight').value = '0'; $('#docNotes').value = '';
  await applyDocFx('USD', 0, '', 0);
  updateIncotermHint();
  // 初始一行：人民币单价输入，自动显示折算
  $('#docItems').innerHTML = '';
  addDocItemRow({ unit: 'pcs' });
  recalcDocTotals();
}

async function editDoc(id) {
  try {
    const { doc } = await api(`/api/docs/${id}`);
    // 后台补汇率，不阻塞打开编辑器（网络慢时此前会卡住 8 秒）
    if (!state.fx || !state.fx.rates) loadFx().catch(() => {});
    openDocEditorShell(doc.type === 'pi' ? '编辑形式发票 PROFORMA INVOICE' : '编辑报价单 QUOTATION');
    state.editingDocId = doc.id;
    state.editingDocType = doc.type === 'pi' ? 'pi' : 'quotation';
    $('#docEditTitle').textContent = doc.type === 'pi' ? '编辑形式发票 PROFORMA INVOICE' : '编辑报价单 QUOTATION';
    $('#docNoLabel').textContent = `单号 ${doc.doc_no}`;
    fillDocCustomerSelect();
    $('#docCustomer').value = doc.customer_jid || '';
    $('#docCompany').value = doc.customer_company || '';
    $('#docContact').value = doc.customer_name || '';
    $('#docPhone').value = doc.customer_phone || '';
    $('#docCountry').value = doc.customer_country || '';
    $('#docEmail').value = doc.customer_email || '';
    const cur = doc.currency || 'USD';
    $('#docCurrency').value = cur;
    const legacy = doc.base_currency !== 'CNY';
    const liveRate = docFxRateOf(cur, state.fx);
    const rate = Number(doc.fx_rate) > 0 ? Number(doc.fx_rate) : (cur === 'CNY' ? 1 : liveRate);
    await applyDocFx(cur, Number(doc.fx_rate) > 0 ? Number(doc.fx_rate) : 0, doc.fx_source || '', doc.fx_ts || 0);
    $('#docIncoterm').value = doc.incoterm || 'FOB';
    if (!$('#docIncoterm').value) { $('#docIncoterm').value = 'FOB'; }
    updateIncotermHint();
    $('#docPort').value = doc.port || '';
    const isPIEdit = doc.type === 'pi';
    const validEl = $('#docValid');
    if (validEl) {
      validEl.type = isPIEdit ? 'text' : 'date';
      validEl.placeholder = isPIEdit ? '例如 100% before shipment 或 2027-01-15' : '';
      validEl.value = isPIEdit
        ? String(doc.valid_until || '')
        : (/^\d{4}-\d{2}-\d{2}$/.test(doc.valid_until || '') ? doc.valid_until : '');
    }
    const vl = $('#docValidLabel');
    if (vl && vl.firstChild) vl.firstChild.textContent = isPIEdit ? '付款期限 / 有效期说明' : '报价有效期至';
    $('#docPayment').value = doc.payment || '100% before shipment';
    $('#docLead').value = doc.lead_time || 'To be confirmed';
    // 旧单证保存的是报价币种单价：编辑时按当前/已存汇率折算回人民币输入，保持总价一致
    const effRate = rate > 0 ? rate : 1;
    const fCny = Number(doc.freight_cny) > 0 ? Number(doc.freight_cny) : round2f((Number(doc.freight) || 0) * effRate);
    $('#docFreight').value = legacy ? fCny : (Number(doc.freight_cny) || fCny);
    $('#docNotes').value = doc.notes || '';
    $('#docItems').innerHTML = '';
    (doc.items && doc.items.length ? doc.items : [{ unit: 'pcs' }]).forEach((it) => {
      const cnyInput = Number(it.price_cny) > 0 ? Number(it.price_cny) : round2f((Number(it.price) || 0) * effRate);
      addDocItemRow({ ...it, price_cny: cnyInput });
    });
    recalcDocTotals();
  } catch (e) { toast(e.message || '加载失败'); }
}

function addDocItemRow(it = {}) {
  const tb = $('#docItems'); if (!tb) return;
  const tr = document.createElement('tr');
  const pCny = it.price_cny !== undefined && it.price_cny !== null ? Number(it.price_cny) : (Number(it.price) || 0);
  tr.innerHTML = `
    <td><textarea class="di-desc" rows="2" maxlength="200" aria-label="商品名称" placeholder="如：Custom Laptop Bag">${esc(it.desc || '')}</textarea></td>
    <td><textarea class="di-spec" rows="2" maxlength="200" aria-label="商品规格" placeholder="材质 / 尺寸 / 颜色">${esc(it.spec || '')}</textarea></td>
    <td><input class="di-qty" type="number" min="0" step="any" value="${it.qty ?? 0}"></td>
    <td><input class="di-unit" maxlength="20" value="${esc(it.unit || 'pcs')}"></td>
    <td><input class="di-price" type="number" min="0" step="any" title="人民币出厂单价，系统按汇率折算成所选报价币种" placeholder="¥ 人民币" value="${pCny}"></td>
    <td class="di-sub r">0.00</td>
    <td><button class="btn sm di-del" title="删除该行">✕</button></td>`;
  tr.querySelector('.di-del').addEventListener('click', () => { tr.remove(); if (!tb.children.length) addDocItemRow({ unit: 'pcs' }); recalcDocTotals(); });
  tb.appendChild(tr);
  for (const field of tr.querySelectorAll('textarea')) {
    const fit=()=>{field.style.height='auto';field.style.height=Math.max(64,field.scrollHeight+3)+'px'};
    field.addEventListener('input',fit);requestAnimationFrame(fit);
  }
  recalcDocTotals();
}

$('#docItems').addEventListener('input', recalcDocTotals);
$('#docFreight').addEventListener('input', recalcDocTotals);
$('#docIncoterm').addEventListener('change', updateIncotermHint);
$('#docCurrency').addEventListener('change', async () => {
  const cur = $('#docCurrency').value || 'USD';
  await applyDocFx(cur, 0, '', 0); // 切换币种时重置为当前自动汇率（可再手动改）
  recalcDocTotals();
});
$('#docFxRate').addEventListener('input', () => {
  state.docFxSource = '手动填写'; state.docFxTs = Date.now();
  const srcEl = $('#docFxSrc'); if (srcEl) srcEl.textContent = '手动汇率';
  recalcDocTotals();
});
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
  const cur = $('#docCurrency')?.value || 'USD';
  const rate = currentDocRate();
  return [...document.querySelectorAll('#docItems tr')].map((tr) => {
    const qty = Number(tr.querySelector('.di-qty')?.value) || 0;
    const cny = Math.max(0, Number(tr.querySelector('.di-price')?.value) || 0);
    const price = cur === 'CNY' ? round4(cny) : (rate > 0 ? round4(cny / rate) : 0);
    return {
      desc: tr.querySelector('.di-desc')?.value.trim() || '',
      spec: tr.querySelector('.di-spec')?.value.trim() || '',
      qty,
      unit: tr.querySelector('.di-unit')?.value.trim() || 'pcs',
      price_cny: round2f(cny),
      price,
    };
  }).filter((it) => it.desc || it.qty || it.price_cny);
}

function currentDocRate() {
  const cur = $('#docCurrency')?.value || 'USD';
  if (cur === 'CNY') return 1;
  const raw = Number($('#docFxRate')?.value) || 0;
  if (raw > 0) return raw;
  return docFxRateOf(cur, state.fx) || 0;
}

function recalcDocTotals() {
  const cur = $('#docCurrency')?.value || 'USD';
  const fx = state.fx;
  if (!state.fx || !state.fx.rates) { if (cur !== 'CNY' && !state.fxLoading) loadFx(); }
  const rate = currentDocRate();
  const curLabel = $('#docFxCur'); if (curLabel) curLabel.textContent = cur;
  const hint = $('#docFxHint');
  let subtotalCny = 0, subtotal = 0;
  document.querySelectorAll('#docItems tr').forEach((tr) => {
    const qty = Number(tr.querySelector('.di-qty')?.value) || 0;
    const cny = Number(tr.querySelector('.di-price')?.value) || 0;
    const converted = cur === 'CNY' ? cny : (rate > 0 ? cny / rate : 0);
    const subCny = qty * cny;
    const sub = qty * converted;
    subtotalCny += subCny; subtotal += sub;
    const cell = tr.querySelector('.di-sub');
    if (cell) {
      if (cur === 'CNY') cell.innerHTML = `<div>${docMoney(sub, cur)}</div>`;
      else if (rate > 0) cell.innerHTML = `<div>${docMoney(sub, cur)}</div><div class="muted">¥${subCny.toFixed(2)}</div>`;
      else cell.innerHTML = `<div class="muted">请先填写汇率</div><div class="muted">¥${subCny.toFixed(2)}</div>`;
    }
  });
  const freightCny = Number($('#docFreight')?.value) || 0;
  const freight = cur === 'CNY' ? freightCny : (rate > 0 ? freightCny / rate : 0);
  const total = subtotal + freight;
  const totalCny = subtotalCny + freightCny;
  const showCny = cur !== 'CNY';
  $('#docSubtotal').textContent = docMoney(subtotal, cur);
  $('#docFreightShow').textContent = docMoney(freight, cur);
  $('#docTotal').textContent = docMoney(total, cur);
  const stCny = $('#docSubtotalCny'), frCny = $('#docFreightCny'), totCny = $('#docTotalCny');
  if (stCny) stCny.textContent = showCny ? `≈ ¥${subtotalCny.toFixed(2)}` : '';
  if (frCny) frCny.textContent = showCny ? `≈ ¥${freightCny.toFixed(2)}` : '';
  if (totCny) totCny.textContent = showCny ? `≈ ¥${totalCny.toFixed(2)}` : '';
  const ref = $('#docTotalRef');
  if (ref) {
    if (cur === 'CNY') ref.textContent = '报价币种为人民币，无需汇率换算';
    else if (rate > 0) ref.textContent = `汇率：1 ${cur} = ${Number(rate.toFixed(4))} CNY${state.docFxSource ? ' · ' + state.docFxSource : ''}（人民币单价 ÷ 汇率 = ${cur} 单价）`;
    else ref.textContent = '未取到汇率：请在币种下方手动填写 1 ' + cur + ' 等于多少 CNY';
  }
  if (hint) {
    hint.textContent = cur === 'CNY'
      ? '当前报价币种为人民币：单价输入多少就显示多少。'
      : (rate > 0 ? `你输入的是人民币 ¥ 单价，报价单主显示 ${cur}（按 1 ${cur} = ${Number(rate.toFixed(4))} CNY 折算），副显示人民币原价。` : '请先在币种下方填写汇率，才能把人民币单价折算为 ' + cur + '。');
  }
}

async function saveDoc(printAfter, printWin = null) {
  if (state.savingDoc) return null;
  state.savingDoc = true;
  try {
  const items = readDocItems();
  if (!items.length) { toast('请至少填写一行商品（品名、数量、单价）'); return null; }
  const cur = $('#docCurrency').value || 'USD';
  if ((!state.fx || !state.fx.rates) && cur !== 'CNY') { try { await loadFx(); } catch {} }
  const rate = currentDocRate();
  if (cur !== 'CNY' && !(rate > 0)) { toast('汇率未获取成功，请手动填写汇率后再保存'); return null; }
  const payload = {
    id: state.editingDocId || undefined,
    type: state.editingDocType || (state.docsTab === 'pi' ? 'pi' : 'quotation'),
    customer_jid: $('#docCustomer').value || '',
    customer_company: $('#docCompany').value.trim(),
    customer_name: $('#docContact').value.trim(),
    customer_phone: $('#docPhone').value.trim(),
    customer_country: $('#docCountry').value.trim(),
    customer_email: $('#docEmail').value.trim(),
    currency: cur,
    base_currency: 'CNY',
    fx_rate: cur === 'CNY' ? 1 : rate,
    fx_source: cur === 'CNY' ? 'CNY' : (state.docFxSource || ''),
    fx_ts: cur === 'CNY' ? Date.now() : (state.docFxTs || Date.now()),
    incoterm: $('#docIncoterm').value,
    port: $('#docPort').value.trim(),
    valid_until: $('#docValid').value,
    payment: $('#docPayment').value.trim(),
    lead_time: $('#docLead').value.trim(),
    notes: $('#docNotes').value.trim(),
    freight_cny: Number($('#docFreight').value) || 0,
    items,
  };
  try {
    const r = await api('/api/docs', { method: 'POST', body: payload });
    const doc = r.doc;
    state.editingDocId = doc.id;
    state.editingDocType = doc.type === 'pi' ? 'pi' : 'quotation';
    $('#docNoLabel').textContent = `单号 ${doc.doc_no}`;
    toast(`已保存：${doc.doc_no}`);
    await loadDocs(true);
    // 保持编辑器打开
    $('#docEditor').classList.remove('hidden'); $('#docsListPane').classList.add('hidden'); $('#btnNewDoc').classList.add('hidden');
    recalcDocTotals();
    if (printAfter) {
      const url = `/api/docs/${doc.id}/print`;
      if (printWin && !printWin.closed) printWin.location.href = url;
      else window.open(url, '_blank');
    }
    return doc;
  } catch (e) { toast(e.message || '保存失败'); return null; }
  } finally { state.savingDoc = false; }
}
$('#docSave').addEventListener('click', () => saveDoc(false));
$('#docSavePrint').addEventListener('click', async () => {
  if (state.savingDoc) return;
  // 在点击事件内同步打开打印窗口（后续有 await，异步再 window.open 会被浏览器拦截）
  let w = null;
  try { w = window.open('about:blank', '_blank'); } catch {}
  const doc = await saveDoc(true, w);
  if (!doc && w && !w.closed) { try { w.close(); } catch {} }
});
$('#docCopy').addEventListener('click', async () => {
  // 先保存当前编辑内容（含未保存的修改），再复制最新文字报价，避免复制到旧版本
  const doc = await saveDoc(false);
  if (!doc) return;
  const id = doc.id;
  try {
    const r = await api(`/api/docs/${id}/text`);
    const ok = await copyPlainText(r.text);
    toast(ok ? '已复制文字报价，可直接粘贴到 WhatsApp 发送' : '复制失败，请到打印页点击「一键复制文字报价」');
  } catch (e) { toast(e.message || '复制失败'); }
});

// ----- 汇率换算 -----
let fxLoadPromise = null;
function loadFx(force = false) {
  if (fxLoadPromise) {
    if (!force) return fxLoadPromise;
    // 强制刷新时如果已有普通加载在途：等它结束后再真正执行一次 force 刷新，避免误报“已刷新”
    return fxLoadPromise.then(() => loadFx(true));
  }
  state.fxLoading = true;
  fxLoadPromise = (async () => {
    try {
      const fx = await api('/api/fx' + (force ? '?force=1' : ''));
      state.fx = fx;
      const ed = $('#docEditor');
      if (ed && !ed.classList.contains('hidden')) {
        const cur = $('#docCurrency')?.value || 'USD';
        const inp = $('#docFxRate');
        if (inp && !(Number(inp.value) > 0) && !state.docFxSavedRate) {
          const r = docFxRateOf(cur, state.fx);
          if (r > 0) { inp.value = String(round4(r)); state.docFxSource = state.fx.source || ''; state.docFxTs = state.fx.ts || Date.now(); }
        }
      }
      renderFx();
      const ed2 = $('#docEditor');
      if (ed2 && !ed2.classList.contains('hidden')) recalcDocTotals();
      if (force && fx && fx.refreshFailed) {
        toast('汇率刷新失败，仍显示缓存/备用汇率');
        return false;
      }
      return true;
    } catch (e) { toast(e.message || '汇率加载失败'); return false; }
    finally { state.fxLoading = false; }
  })();
  fxLoadPromise.finally(() => { fxLoadPromise = null; });
  return fxLoadPromise;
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
$('#fxRefresh')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    toast('正在刷新汇率…');
    const ok = await loadFx(true);
    if (ok) toast('汇率已刷新');
    else if (!state.fx?.refreshFailed) { /* 失败提示已在 loadFx 内展示 */ }
  } finally { btn.disabled = false; }
});

// 进入工作台时初始化下拉与汇率（后续 setView 会再刷新数据）
fillCurSelects();
// 手机端输入框变窄：用更短的占位文案，避免折行被裁切；用媒体查询 change 监听，避免手机滚动地址栏时反复写 DOM
(function syncComposerPlaceholder() {
  const el = $('#msgInput'); if (!el) return;
  const mq900 = window.matchMedia('(max-width: 900px)');
  const apply = () => {
    el.placeholder = mq900.matches ? '输入消息…' : '输入中文自动翻译发送';
  };
  apply();
  const bind = (mq) => {
    if (mq.addEventListener) mq.addEventListener('change', apply);
    else if (mq.addListener) mq.addListener(apply);
  };
  bind(mq900);
})();

// ---------- 弹窗关闭 / 浏览器返回键 ----------
document.querySelectorAll('.modal-close').forEach((b) => b.addEventListener('click', () => {
  hideModal(b.dataset.close);
}));
document.querySelectorAll('.modal').forEach((m) => m.addEventListener('click', (e) => {
  if (e.target === m) hideModal(m.id);
}));
// 点击空白处关闭附件/表情/快捷回复浮层
document.addEventListener('click', (e) => {
  if (e.target.closest('#attachMenu') || e.target.closest('#btnAttach') || e.target.closest('#emojiPanel') || e.target.closest('#btnEmoji') || e.target.closest('#quickPanel')) return;
  $('#attachMenu')?.classList.add('hidden');
  $('#emojiPanel')?.classList.add('hidden');
  $('#quickPanel')?.classList.add('hidden');
});
// 手机浏览器返回键 / 返回手势：依次关闭菜单 → 弹窗 → 资料抽屉 → 二级页面 → 聊天
window.addEventListener('popstate', () => {
  if (!$('#msgMenu').classList.contains('hidden')) { closeMsgMenu(); return; }
  closePops();
  const modals = [...document.querySelectorAll('.modal:not(.hidden)')];
  if (modals.length) { hideModal(modals[modals.length - 1].id); return; }
  if (state.infoOpen) { state.infoOpen = false; renderInfoPanel(); return; }
  if (state.view !== 'chats') { setView('chats', true); return; }
  if (state.currentJid) { closeChat(); return; }
});

// ---------- 自启 ----------
boot();

// ================= v0.8.0 团队 · WhatsApp 多账号（每号代理）· 权限 =================
state.tmEdit = '';       // '' | '__new__' | 账号 id
state.tmTab = 'accounts'; // 团队弹窗标签页：accounts / members / workspaces / audit
state.tmData = {};        // 最近一次团队数据缓存，用于标签切换秒开
state.waCodes = {};      // accountId -> 配对码
function setUserMenu(open) {
  const pop = $('#userMenuPop');
  const btn = $('#userMenuBtn');
  if (!pop) return;
  pop.classList.toggle('hidden', !open);
  if (btn) btn.setAttribute('aria-expanded', String(!!open));
}
$('#userMenuBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const pop = $('#userMenuPop');
  setUserMenu(!!pop?.classList.contains('hidden'));
});
document.addEventListener('click', (e) => { if (!e.target.closest?.('#userMenu')) setUserMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setUserMenu(false); });
$('#userMenuSettings')?.addEventListener('click', () => { setUserMenu(false); openSettings(); });
$('#userMenuTeam')?.addEventListener('click', () => { setUserMenu(false); openTeamModal('wa'); });
$('#btnLogout')?.addEventListener('click', async () => {
  setUserMenu(false);
  if (!confirm('退出登录？')) return;
  try { await api('/api/logout', { method: 'POST', body: {} }); } catch {}
  try { clearThreadPersistCache(); localStorage.removeItem(CACHE_KEY); } catch {}
  location.reload();
});

// ================= v0.11.0 会话栏拖拽调宽（仅桌面；记忆宽度、双击复位、键盘可调） =================
const SIDEBAR_W_KEY = 'wsai_sidebar_w';
const SIDEBAR_MIN_W = 320, SIDEBAR_MAX_W = 680;
const sidebarEl = $('#sidebar');
function sidebarWidthLimit() { return Math.min(SIDEBAR_MAX_W, Math.max(380, Math.round(window.innerWidth * 0.38))); }
function setSidebarWidth(px, persist) {
  if (!sidebarEl) return null;
  if (window.innerWidth <= 860) {
    sidebarEl.style.removeProperty('width'); sidebarEl.style.removeProperty('flex-basis');
    return null;
  }
  const rz = $('#sidebarResizer');
  if (rz) rz.setAttribute('aria-valuemax', String(sidebarWidthLimit()));
  if (px == null || !Number.isFinite(px)) {
    sidebarEl.style.removeProperty('width'); sidebarEl.style.removeProperty('flex-basis');
    if (persist) { try { localStorage.removeItem(SIDEBAR_W_KEY); } catch {} }
    const cur = Math.round(sidebarEl.getBoundingClientRect().width);
    if (rz && cur > 0) rz.setAttribute('aria-valuenow', String(cur));
    return null;
  }
  const w = Math.max(SIDEBAR_MIN_W, Math.min(sidebarWidthLimit(), Math.round(px)));
  sidebarEl.style.width = w + 'px';
  sidebarEl.style.flexBasis = w + 'px';
  if (persist) { try { localStorage.setItem(SIDEBAR_W_KEY, String(w)); } catch {} }
  if (rz) rz.setAttribute('aria-valuenow', String(w));
  return w;
}
function restoreSidebarWidth() {
  if (!sidebarEl) return;
  if (window.innerWidth <= 860) {
    sidebarEl.style.removeProperty('width'); sidebarEl.style.removeProperty('flex-basis');
    return;
  }
  let saved = 0;
  try { saved = parseInt(localStorage.getItem(SIDEBAR_W_KEY) || '', 10); } catch {}
  if (saved) setSidebarWidth(saved, false);
  else setSidebarWidth(null, false);
}
(() => {
  const rz = $('#sidebarResizer');
  if (!rz || !sidebarEl) return;
  let drag = null;
  const endDrag = (e) => {
    if (!drag) return;
    drag = null;
    document.body.classList.remove('sidebar-resizing');
    try { if (e && e.pointerId != null) rz.releasePointerCapture(e.pointerId); } catch {}
    setSidebarWidth(Math.round(sidebarEl.getBoundingClientRect().width), true);
  };
  rz.addEventListener('pointerdown', (e) => {
    if (window.innerWidth <= 860 || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    drag = { x: e.clientX, w: sidebarEl.getBoundingClientRect().width };
    try { rz.setPointerCapture(e.pointerId); } catch {}
    document.body.classList.add('sidebar-resizing');
  });
  rz.addEventListener('pointermove', (e) => {
    if (!drag) return;
    e.preventDefault();
    setSidebarWidth(drag.w + (e.clientX - drag.x), false);
  });
  rz.addEventListener('pointerup', endDrag);
  rz.addEventListener('pointercancel', endDrag);
  rz.addEventListener('lostpointercapture', () => { if (drag) endDrag(); });
  rz.addEventListener('dblclick', () => { setSidebarWidth(null, true); try { toast('会话栏宽度已恢复默认'); } catch {} });
  rz.addEventListener('focus', () => {
    const cur = Math.round(sidebarEl.getBoundingClientRect().width);
    if (cur > 0) rz.setAttribute('aria-valuenow', String(cur));
    rz.setAttribute('aria-valuemax', String(sidebarWidthLimit()));
  });
  rz.addEventListener('keydown', (e) => {
    if (window.innerWidth <= 860) return;
    const cur = sidebarEl.getBoundingClientRect().width;
    let next = null;
    if (e.key === 'ArrowLeft') next = cur - (e.shiftKey ? 32 : 8);
    else if (e.key === 'ArrowRight') next = cur + (e.shiftKey ? 32 : 8);
    else if (e.key === 'Home') next = SIDEBAR_MIN_W;
    else if (e.key === 'End') next = sidebarWidthLimit();
    if (next == null) return;
    e.preventDefault();
    setSidebarWidth(next, true);
  });
  let rzTimer = 0;
  let wasMobileInfo = window.innerWidth <= 900;
  window.addEventListener('resize', () => {
    clearTimeout(rzTimer);
    rzTimer = setTimeout(restoreSidebarWidth, 140);
    const mobileInfo = window.innerWidth <= 900;
    if (mobileInfo !== wasMobileInfo) {
      wasMobileInfo = mobileInfo;
      // 从桌面缩到手机宽度时，客户资料会变成全屏浮层，自动收起，避免遮住聊天区与快捷回复
      if (mobileInfo && state.infoOpen) { state.infoOpen = false; try { renderInfoPanel(); } catch {} }
    }
  }, { passive: true });
})();
restoreSidebarWidth();

async function openTeamModal(section = 'wa') {
  state.tmEdit = '';
  if (section === 'wa') state.tmTab = 'accounts';
  // 已有团队数据时先秒开渲染缓存，再并行拉取最新数据刷新，避免点开弹窗等待两轮网络
  if (Array.isArray(state.teamUsers) && state.teamUsers.length) {
    renderTeamBody({ users: state.teamUsers, workspaces: state.workspaces, roles: state.teamRoles, audit: state.teamAudit || [] });
  }
  showModal('teamModal');
  await refreshTeamModal();
}
async function refreshTeamModal() {
  const body = $('#teamModalBody');
  if (!body) return;
  let team = {};
  let waData = {};
  const [teamRes, waRes] = await Promise.allSettled([api('/api/team'), api('/api/wa/accounts')]);
  if (teamRes.status === 'fulfilled') team = teamRes.value || {};
  else toast(teamRes.reason?.message || '读取团队失败');
  if (waRes.status === 'fulfilled') waData = waRes.value || {};
  if (Array.isArray(team.users)) state.teamUsers = team.users;
  if (Array.isArray(team.workspaces)) state.workspaces = team.workspaces;
  if (Array.isArray(team.roles)) state.teamRoles = team.roles;
  if (Array.isArray(team.audit)) state.teamAudit = team.audit;
  if (Array.isArray(waData.accounts)) state.waAccounts = waData.accounts;
  if (Array.isArray(waData.workspaces)) state.workspaces = waData.workspaces;
  setupSideCtx();
  renderTeamBody(team);
}
const WA_STATE_TXT = { connected: ['已连接', 'ok'], qr: ['等待扫码', 'warn'], connecting: ['连接中', 'warn'], logged_out: ['已登出 · 需重新配对', 'bad'], idle: ['未启动', 'muted'], error: ['出错', 'bad'] };

function renderTeamBody(team = {}) {
  const body = $('#teamModalBody');
  if (!body) return;
  state.tmData = { ...(state.tmData || {}), ...team };
  const accs = state.waAccounts || [];
  const users = team.users || state.teamUsers || [];
  const wss = team.workspaces || state.workspaces || [];
  const roles = team.roles || state.teamRoles || [
    { id: 'owner', label: '老板' }, { id: 'admin', label: '主管' }, { id: 'sales', label: '业务员' }, { id: 'support', label: '客服' }, { id: 'viewer', label: '只读' },
  ];
  const roleLabel = (r) => (roles.find((x) => x.id === r)?.label) || ROLE_BADGE[r] || r;
  const wsName = (id) => wss.find((w) => w.id === id)?.name || id || '—';
  const wsOpts = (sel) => wss.map((w) => `<option value="${esc(w.id)}" ${w.id === sel ? 'selected' : ''}>${esc(w.name || w.id)}</option>`).join('');
  const editing = state.tmEdit ? (accs.find((a) => a.id === state.tmEdit) || { id: '' }) : null;
  const tab = ['accounts', 'members', 'workspaces', 'audit'].includes(state.tmTab) ? state.tmTab : 'accounts';
  const targetTab = state.tmEdit ? 'accounts' : tab;
  const onlineCount = accs.filter((a) => (a.wa?.state || '') === 'connected').length;
  const enabledCount = accs.filter((a) => a.enabled).length;

  const accHtml = accs.map((a) => {
    const w = a.wa || {};
    const st = WA_STATE_TXT[w.state || 'idle'] || [w.state || '未启动', 'muted'];
    const proxyTxt = a.proxy_type ? `${String(a.proxy_type).toUpperCase()} · ${esc(a.proxy_host)}:${a.proxy_port}${a.proxy_user ? ' · 已设账号' : ''}` : '直接连接';
    const code = state.waCodes[a.id];
    const qr = w.qrDataUrl ? `<div class="tm-qr"><img src="${w.qrDataUrl}" alt="QR"><div class="muted">手机 WhatsApp → 已关联的设备 → 扫描二维码</div></div>` : '';
    return `<div class="tm-acc st-${st[1]}">
      <div class="tm-acc-head">
        <span class="tm-acc-ic"><svg class="ic" aria-hidden="true"><use href="#ic-chat"></use></svg></span>
        <div class="tm-acc-title"><b>${esc(a.name || a.id)}</b><span class="tm-id">${esc(a.id)}</span></div>
        <span class="tm-tag ${st[1]}"><i class="dot"></i>${st[0]}</span>
      </div>
      <div class="tm-acc-meta"><span>工作空间<b>${esc(wsName(a.workspace_id))}</b></span><span>代理<b>${a.proxy_type ? proxyTxt : '直接连接'}</b></span><span> AI 接待<b>${a.ai_enabled ? '开启' : '关闭'}</b></span><span>每日上限<b>${a.daily_cap || '不限'}</b></span></div>
      ${a.phone ? `<div class="tm-acc-sub"><svg class="ic" aria-hidden="true"><use href="#ic-user"></use></svg>${esc(a.phone)}</div>` : ''}
      ${w.me ? `<div class="tm-acc-sub"><svg class="ic" aria-hidden="true"><use href="#ic-check"></use></svg>已登录：${esc(w.me)}</div>` : ''}
      ${code ? `<div class="tm-code">配对码：<b>${esc(code)}</b>（手机 WhatsApp → 已关联的设备 → 用手机号码关联 → 输入此码）</div>` : ''}
      ${qr}
      <div class="tm-acc-actions">
        <button class="btn sm primary" data-act="pair" data-id="${esc(a.id)}">手机号配对码</button>
        <button class="btn sm" data-act="reset" data-id="${esc(a.id)}">清除登录重配</button>
        ${a.enabled ? `<button class="btn sm" data-act="stop" data-id="${esc(a.id)}">停用</button>` : `<button class="btn sm" data-act="start" data-id="${esc(a.id)}">启用</button>`}
        <button class="btn sm" data-act="edit" data-id="${esc(a.id)}">编辑 / 代理设置</button>
        ${a.id !== 'main' ? `<button class="btn sm danger" data-act="del" data-id="${esc(a.id)}">删除</button>` : ''}
      </div>
    </div>`;
  }).join('') || '<div class="tm-empty"><svg class="ic" aria-hidden="true"><use href="#ic-inbox"></use></svg><b>暂无 WhatsApp 账号</b><span>点击下方按钮接入第一个账号</span></div>';

  const accForm = editing ? `
    <form id="tmAccForm" class="tm-form tm-form-card">
      <div class="tm-form-title"><span class="tm-form-ic"><svg class="ic" aria-hidden="true"><use href="#ic-settings"></use></svg></span><div><b>${state.tmEdit === '__new__' ? '新增 WhatsApp 账号' : `编辑账号 ${esc(editing.id)}`}</b><small>账号 ID、工作空间与独立代理配置</small></div></div>
      <div class="grid3">
        <label>账号 ID（小写字母/数字）<input name="id" value="${esc(editing.id || '')}" ${state.tmEdit === '__new__' ? '' : 'disabled'} placeholder="如 bags2 / yiwu1"></label>
        <label>账号名称<input name="name" value="${esc(editing.name || '')}" placeholder="如 箱包二部 · 义乌号"></label>
        <label>工作空间<select name="workspace_id">${wsOpts(editing.workspace_id || 'default')}</select></label>
      </div>
      <div class="tm-proxy">
        <div class="tm-form-title sm"><span class="tm-form-ic"><svg class="ic" aria-hidden="true"><use href="#ic-globe"></use></svg></span><div><b>代理设置（每号独立 IP）</b><small>降低 WhatsApp 风控；不改本机其它软件</small></div></div>
        <div class="grid3">
          <label>连接方式<select name="proxy_type">
            <option value="" ${!editing.proxy_type ? 'selected' : ''}>直接连接（默认）</option>
            <option value="socks5" ${editing.proxy_type === 'socks5' ? 'selected' : ''}>使用代理 · SOCKS5</option>
            <option value="http" ${editing.proxy_type === 'http' ? 'selected' : ''}>使用代理 · HTTP/HTTPS</option>
          </select></label>
          <label>代理地址<input name="proxy_host" value="${esc(editing.proxy_host || '')}" placeholder="IP 或域名，如 gate.example.com"></label>
          <label>端口<input name="proxy_port" type="number" min="0" max="65535" value="${editing.proxy_port || ''}" placeholder="如 1080 / 8080"></label>
        </div>
        <div class="grid3">
          <label>代理账号（可留空）<input name="proxy_user" value="${esc(editing.proxy_user || '')}" autocomplete="off"></label>
          <label>代理密码（留空 = 不修改）<input name="proxy_pass" type="password" value="" placeholder="${editing.has_proxy_pass ? '已保存，留空不修改' : '可留空'}" autocomplete="new-password"></label>
          <label>每日发送上限（0 = 不限）<input name="daily_cap" type="number" min="0" value="${editing.daily_cap || 0}"></label>
        </div>
        <p class="muted tm-hint">每个账号单独配置代理，登录态与 IP 独立；稳定账号建议“一号一固定代理 IP”。「测试网络」只检测代理地址端口是否可达。</p>
      </div>
      <div class="tm-form-foot">
        <button type="button" class="btn" data-act="testproxy">测试网络</button>
        <span class="tm-form-spacer"></span>
        <button type="button" class="btn" data-act="cancelacc">取消</button>
        <button type="submit" class="btn primary">保存账号</button>
      </div>
    </form>` : `<div class="tm-add-acc"><button class="btn primary sm" data-act="newacc"><svg class="ic" aria-hidden="true"><use href="#ic-inbox"></use></svg> 新增 WhatsApp 账号</button><span class="muted sm">每号独立登录态与代理，可绑定给指定业务员</span></div>`;

  const userHtml = users.map((u) => `<tr>
      <td data-label="成员"><div class="tm-user"><span class="tm-uava">${esc(String(u.display_name || u.username || 'U').trim()[0].toUpperCase())}</span><div><b>${esc(u.display_name || u.username)}</b><span class="tm-id">${esc(u.username)}</span></div></div></td>
      <td data-label="角色"><select data-uact="role" data-id="${u.id}" class="tm-role-sel">${roles.map((r) => `<option value="${r.id}" ${r.id === u.role ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select></td>
      <td data-label="工作空间"><select data-uact="ws" data-id="${u.id}"><option value="" ${!u.workspace_id ? 'selected' : ''}>全部（老板）</option>${wsOpts(u.workspace_id)}</select></td>
      <td data-label="绑定账号"><div class="tm-acc-picks">${accs.length ? accs.map((a) => `<label class="tm-acc-pick"><input type="checkbox" data-uact="waacc" data-id="${u.id}" value="${esc(a.id)}" ${(u.wa_accounts || []).includes(a.id) ? 'checked' : ''} ${u.role === 'owner' ? 'disabled' : ''}><span>${esc(a.name || a.id)}</span></label>`).join('') : '<span class="muted sm">暂无账号</span>'}</div></td>
      <td data-label="状态">${u.status ? '<span class="tm-tag ok"><i class="dot"></i>启用</span>' : '<span class="tm-tag muted-t"><i class="dot"></i>已停用</span>'}</td>
      <td class="tm-ops" data-label="操作">
        <button class="btn sm" data-act="utoggle" data-id="${u.id}" data-status="${u.status ? 0 : 1}">${u.status ? '停用' : '启用'}</button>
        <button class="btn sm" data-act="upw" data-id="${u.id}">改密</button>
        <button class="btn sm danger" data-act="udel" data-id="${u.id}">删除</button>
      </td>
    </tr>`).join('') || '<tr><td colspan="6" class="muted tm-table-empty">还没有团队成员，在下方添加第一位成员</td></tr>';

  const wsHtml = can('workspace.manage') ? `
    <div class="tm-sec">
      <div class="tm-sec-title"><span class="tm-sec-ic"><svg class="ic" aria-hidden="true"><use href="#ic-layers"></use></svg></span><div><b>工作空间（行业隔离）</b><small class="muted">不同行业/站点可独立配置知识库与账号范围</small></div></div>
      <div class="tm-ws-grid">${wss.map((w, i) => `<article class="tm-ws-card tm-ws-c${i % 4}">
        <span class="tm-ws-ic"><svg class="ic" aria-hidden="true"><use href="#ic-globe"></use></svg></span>
        <div class="tm-ws-tx"><b>${esc(w.name || w.id)}</b><small>${esc(w.id)}${w.site ? ' · ' + esc(w.site) : ''}${w.industry ? ' · ' + esc(w.industry) : ''}</small></div>
        <span class="tm-tag ok"><i class="dot"></i>已启用</span>
      </article>`).join('') || '<div class="tm-empty"><b>暂无工作空间</b><span>在下方新增第一个工作空间</span></div>'}</div>
      <form id="tmWsForm" class="tm-form tm-form-card">
        <div class="tm-form-title"><span class="tm-form-ic"><svg class="ic" aria-hidden="true"><use href="#ic-plus"></use></svg></span><div><b>新增 / 保存工作空间</b><small>相同 ID 会更新已有工作空间</small></div></div>
        <div class="tm-form-grid tm-form-grid-4">
          <label>工作空间 ID<input name="id" placeholder="如 yiwu" required></label>
          <label>显示名称<input name="name" placeholder="如 义乌小商品" required></label>
          <label>行业（可选）<input name="industry" placeholder="如 箱包 / 小商品"></label>
          <label>官网域名（可选）<input name="site" placeholder="如 orientcarry.com"></label>
        </div>
        <div class="tm-form-foot"><span class="tm-form-spacer"></span><button class="btn primary sm" type="submit">新增 / 保存</button></div>
      </form>
    </div>` : `<div class="tm-sec"><div class="tm-empty"><svg class="ic" aria-hidden="true"><use href="#ic-shield"></use></svg><b>需要工作空间管理权限</b><span>仅老板或具备工作空间管理权限的账号可配置</span></div></div>`;

  const auditRows = (team.audit || state.teamAudit || []).slice(0, 40).map((a) => `<div class="tm-audit-row">
      <span class="tm-audit-dot"></span>
      <div class="tm-audit-main">
        <div class="tm-audit-line"><time>${new Date(a.ts).toLocaleString('zh-CN', { hour12: false })}</time><span class="tm-audit-user">${esc(a.username)}</span><b>${esc(a.action)}</b><span class="tm-id">${esc(a.target)}</span></div>
        <p class="muted">${esc(a.detail)}</p>
      </div>
    </div>`).join('') || '<div class="tm-empty"><svg class="ic" aria-hidden="true"><use href="#ic-clock"></use></svg><b>暂无操作记录</b><span>添加成员、修改角色或账号配置后会记录在这里</span></div>';

  const ovCards = [
    { tone: 'teal', ic: 'ic-chat', label: 'WhatsApp 账号', val: accs.length, sub: `${onlineCount} 个已连接 · ${enabledCount} 个启用` },
    { tone: 'violet', ic: 'ic-users', label: '团队成员', val: users.length, sub: `${users.filter((u) => u.status).length} 位启用中` },
    { tone: 'amber', ic: 'ic-layers', label: '工作空间', val: wss.length, sub: '行业与客户范围隔离' },
    { tone: 'green', ic: 'ic-shield', label: '账号绑定', val: users.reduce((n, u) => n + ((u.wa_accounts || []).length), 0), sub: '成员可见账号授权数' },
  ];
  const tabDefs = [
    { id: 'accounts', label: 'WhatsApp 账号', ic: 'ic-chat', count: accs.length },
    { id: 'members', label: '成员与权限', ic: 'ic-users', count: users.length },
    { id: 'workspaces', label: '工作空间', ic: 'ic-layers', count: wss.length },
    { id: 'audit', label: '操作审计', ic: 'ic-clock', count: (team.audit || state.teamAudit || []).length },
  ];

  body.innerHTML = `
    <div class="tm-hero">
      <div class="tm-overview">${ovCards.map((c) => `<div class="tm-ov tm-ov-${c.tone}">
        <span class="tm-ov-ic"><svg class="ic" aria-hidden="true"><use href="#${c.ic}"></use></svg></span>
        <div class="tm-ov-tx"><small>${c.label}</small><b>${c.val}</b><span>${esc(c.sub)}</span></div>
      </div>`).join('')}</div>
      <div class="tm-tabs" role="tablist" aria-label="团队与权限分区">${tabDefs.map((t) => `<button type="button" role="tab" aria-selected="${t.id === targetTab}" class="tm-tab ${t.id === targetTab ? 'active' : ''}" data-tmtab="${t.id}">
        <svg class="ic" aria-hidden="true"><use href="#${t.ic}"></use></svg><span>${t.label}</span><i>${t.count}</i>
      </button>`).join('')}</div>
    </div>
    <div class="tm-panels">
      <section class="tm-panel ${targetTab === 'accounts' ? 'active' : ''}" data-tmpanel="accounts">
        <div class="tm-sec">
          <div class="tm-sec-title"><span class="tm-sec-ic"><svg class="ic" aria-hidden="true"><use href="#ic-chat"></use></svg></span><div><b>WhatsApp 账号（${accs.length}）</b><small class="muted">每号独立登录态 + 独立代理，可绑定给指定业务员</small></div></div>
          <div class="tm-acc-grid">${accHtml}</div>
          ${accForm}
        </div>
      </section>
      <section class="tm-panel ${targetTab === 'members' ? 'active' : ''}" data-tmpanel="members">
        <div class="tm-sec">
          <div class="tm-sec-title"><span class="tm-sec-ic"><svg class="ic" aria-hidden="true"><use href="#ic-users"></use></svg></span><div><b>团队成员（${users.length}）</b><small class="muted">业务员看不到设置 / 知识库 / 团队，只能看到自己绑定账号的客户</small></div></div>
          <div class="tm-table-wrap"><table class="tm-table"><thead><tr><th>成员</th><th>角色</th><th>工作空间</th><th>绑定 WhatsApp 账号（仅对其可见）</th><th>状态</th><th>操作</th></tr></thead><tbody>${userHtml}</tbody></table></div>
          <form id="tmUserForm" class="tm-form tm-form-card tm-add-form">
            <div class="tm-form-title"><span class="tm-form-ic"><svg class="ic" aria-hidden="true"><use href="#ic-users"></use></svg></span><div><b>添加新成员</b><small>创建登录账号、分配角色与可见 WhatsApp 账号</small></div></div>
            <div class="tm-form-grid tm-form-grid-3">
              <label>登录用户名（小写）<input name="username" placeholder="如 sales3" required></label>
              <label>显示名字<input name="display_name" placeholder="如 业务员小李"></label>
              <label>初始密码（≥6位）<input name="password" type="password" placeholder="至少 6 位" required autocomplete="new-password"></label>
              <label>角色<select name="role">${roles.filter((r) => r.id !== 'owner' || can('workspace.manage')).map((r) => `<option value="${r.id}" ${r.id === 'sales' ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select></label>
              <label>工作空间<select name="workspace_id">${wsOpts('default')}</select></label>
            </div>
            <div class="tm-new-accs"><span class="tm-form-label">绑定 WhatsApp 账号（可多选，仅该成员可见）</span><div class="tm-acc-picks">${accs.length ? accs.map((a) => `<label class="tm-acc-pick"><input type="checkbox" name="wa_accounts" value="${esc(a.id)}"><span>${esc(a.name || a.id)}</span></label>`).join('') : '<span class="muted sm">暂无账号</span>'}</div></div>
            <div class="tm-form-foot"><span class="muted tm-hint">新客户会按工作空间内启用的业务员轮流自动分配；业务员可在客户资料里认领公共池客户。</span><span class="tm-form-spacer"></span><button class="btn primary sm" type="submit">添加成员</button></div>
          </form>
        </div>
      </section>
      <section class="tm-panel ${targetTab === 'workspaces' ? 'active' : ''}" data-tmpanel="workspaces">${wsHtml}</section>
      <section class="tm-panel ${targetTab === 'audit' ? 'active' : ''}" data-tmpanel="audit">
        <div class="tm-sec">
          <div class="tm-sec-title"><span class="tm-sec-ic"><svg class="ic" aria-hidden="true"><use href="#ic-clock"></use></svg></span><div><b>操作审计</b><small class="muted">最近 40 条团队、账号与工作空间变更记录</small></div></div>
          <div class="tm-audit">${auditRows}</div>
        </div>
      </section>
    </div>
  `;
}

// 团队弹窗事件（委托）
$('#teamModalBody')?.addEventListener('click', async (e) => {
  const tabBtn = e.target.closest('[data-tmtab]');
  if (tabBtn) {
    state.tmTab = tabBtn.dataset.tmtab;
    state.tmEdit = '';
    renderTeamBody(state.tmData || {});
    return;
  }
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act, id = btn.dataset.id || '';
  if (['newacc', 'edit', 'cancelacc'].includes(act)) { state.tmTab = 'accounts'; state.tmEdit = act === 'newacc' ? '__new__' : act === 'edit' ? id : ''; renderTeamBody(state.tmData || {}); return; }
  try {
    if (act === 'pair') {
      const phone = prompt('输入该 WhatsApp 账号的手机号（带国家区号，只填数字，如 8618103397788）');
      if (!phone) return;
      btn.disabled = true;
      const r = await api('/api/wa/pair', { method: 'POST', body: { accountId: id, phone } });
      state.waCodes[id] = r.code || '';
      toast('配对码已生成：' + (r.code || ''));
      await refreshTeamModal(); return;
    }
    if (act === 'reset') {
      if (!confirm('清除该账号登录态并重新配对？现有登录会失效。')) return;
      btn.disabled = true;
      await api('/api/wa/reset', { method: 'POST', body: { accountId: id } });
      delete state.waCodes[id];
      toast('已清除，正在重新生成二维码…');
      await refreshTeamModal(); return;
    }
    if (act === 'stop') { await api('/api/wa/accounts/' + encodeURIComponent(id), { method: 'PUT', body: { enabled: 0 } }); toast('已停用该账号'); await refreshTeamModal(); return; }
    if (act === 'start') { await api('/api/wa/accounts/' + encodeURIComponent(id), { method: 'PUT', body: { enabled: 1, restart: true } }); toast('已启用，正在连接'); await refreshTeamModal(); return; }
    if (act === 'del') {
      if (!confirm(`删除账号 ${id}？将同时删除其本地登录态（不会注销手机 WhatsApp）。`)) return;
      await api('/api/wa/accounts/' + encodeURIComponent(id), { method: 'DELETE' });
      toast('已删除'); await refreshTeamModal(); return;
    }
    if (act === 'testproxy') {
      const f = $('#tmAccForm'); if (!f) return;
      const fd = new FormData(f);
      btn.disabled = true;
      const r = await api('/api/wa/test-proxy', { method: 'POST', body: { proxy_type: fd.get('proxy_type'), proxy_host: fd.get('proxy_host'), proxy_port: fd.get('proxy_port'), proxy_user: fd.get('proxy_user'), proxy_pass: fd.get('proxy_pass') } });
      btn.disabled = false;
      toast(r.ok ? `代理端口可达（${r.ms}ms）— 还需确认账号密码与出口 IP 正确` : (r.error || '无法连接代理'), 3600);
      return;
    }
    if (act === 'utoggle') { await api('/api/team/users/' + btn.dataset.id, { method: 'PUT', body: { status: Number(btn.dataset.status) } }); await refreshTeamModal(); return; }
    if (act === 'upw') {
      const pw = prompt('输入新密码（至少 6 位）'); if (!pw) return;
      await api('/api/team/users/' + btn.dataset.id, { method: 'PUT', body: { password: pw } });
      toast('密码已更新'); return;
    }
    if (act === 'udel') {
      if (!confirm('删除该成员账号？')) return;
      await api('/api/team/users/' + btn.dataset.id, { method: 'DELETE' });
      toast('已删除成员'); await refreshTeamModal(); return;
    }
  } catch (err) { btn.disabled = false; toast(err.message || '操作失败', 3600); }
});
$('#teamModalBody')?.addEventListener('change', async (e) => {
  const cb = e.target.closest('input[data-uact="waacc"]');
  if (cb) {
    const id = cb.dataset.id;
    const ids = [...document.querySelectorAll(`input[data-uact="waacc"][data-id="${id}"]:checked`)].map((x) => x.value);
    try { await api('/api/team/users/' + id, { method: 'PUT', body: { wa_accounts: ids } }); toast('已保存账号绑定'); }
    catch (err) { toast(err.message || '保存失败'); await refreshTeamModal(); }
    return;
  }
  const sel = e.target.closest('select[data-uact]');
  if (!sel) return;
  const id = sel.dataset.id;
  const body = sel.dataset.uact === 'role' ? { role: sel.value } : { workspace_id: sel.value };
  try { await api('/api/team/users/' + id, { method: 'PUT', body }); toast('已保存'); if (sel.dataset.uact === 'ws') await refreshTeamModal(); } catch (err) { toast(err.message || '保存失败'); await refreshTeamModal(); }
});
$('#teamModalBody')?.addEventListener('submit', async (e) => {
  if (e.target.id === 'tmAccForm') {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      id: String(fd.get('id') || '').trim(), name: String(fd.get('name') || '').trim(), workspace_id: fd.get('workspace_id') || 'default',
      proxy_type: fd.get('proxy_type') || '', proxy_host: String(fd.get('proxy_host') || '').trim(), proxy_port: Number(fd.get('proxy_port') || 0),
      proxy_user: String(fd.get('proxy_user') || ''), proxy_pass: String(fd.get('proxy_pass') || ''), daily_cap: Number(fd.get('daily_cap') || 0),
    };
    try {
      if (state.tmEdit === '__new__') { delete payload.id; await api('/api/wa/accounts', { method: 'POST', body: payload }); toast('账号已创建，正在连接'); }
      else {
        const body = { ...payload }; delete body.id; if (!body.proxy_pass) delete body.proxy_pass;
        await api('/api/wa/accounts/' + encodeURIComponent(state.tmEdit), { method: 'PUT', body });
        toast('账号已保存');
      }
      state.tmEdit = '';
      await refreshTeamModal();
    } catch (err) { toast(err.message || '保存失败', 3600); }
    return;
  }
  if (e.target.id === 'tmUserForm') {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/team/users/create', { method: 'POST', body: { username: fd.get('username'), display_name: fd.get('display_name'), password: fd.get('password'), role: fd.get('role'), workspace_id: fd.get('workspace_id'), wa_accounts: fd.getAll('wa_accounts') } });
      toast('成员已添加'); await refreshTeamModal();
    } catch (err) { toast(err.message || '添加失败', 3600); }
    return;
  }
  if (e.target.id === 'tmWsForm') {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/workspaces', { method: 'POST', body: { id: fd.get('id'), name: fd.get('name'), industry: fd.get('industry'), site: fd.get('site') } });
      toast('工作空间已保存'); await refreshTeamModal();
    } catch (err) { toast(err.message || '保存失败', 3600); }
  }
});

// 团队弹窗打开时低频刷新账号状态（有二维码/配对中时自动更新；正在编辑表单时不打断）
setInterval(async () => {
  const m = $('#teamModal');
  if (!m || m.classList.contains('hidden') || state.tmEdit) return;
  if (document.hidden) return;
  try {
    const d = await api('/api/wa/accounts');
    const sig = JSON.stringify((d.accounts || []).map((a) => [a.id, a.enabled, a.wa?.state, a.wa?.me, !!a.wa?.qrDataUrl, a.wa?.qrDataUrl ? String(a.wa.qrDataUrl).length : 0]));
    if (sig !== state.tmSig) { state.waAccounts = d.accounts || state.waAccounts; state.tmSig = sig; await refreshTeamModal(); }
  } catch {}
}, 4500);

// 初次渲染团队内容时记录签名（用于轮询对比，避免整块闪烁）
const __origRenderTeamBody = renderTeamBody;
renderTeamBody = function (team = {}) {
  state.tmSig = JSON.stringify((state.waAccounts || []).map((a) => [a.id, a.enabled, a.wa?.state, a.wa?.me, !!a.wa?.qrDataUrl, a.wa?.qrDataUrl ? String(a.wa.qrDataUrl).length : 0]));
  return __origRenderTeamBody(team);
};

// 销售回复库前端（reply-library.js）与现有工作台的只读桥接：不改动原发送/权限链路
window.WSAIReplyHost = {
  api, toast,
  can: (perm) => { try { return can(perm); } catch { return false; } },
  setView: (v) => setView(v),
  getJid: () => state.currentJid || '',
  getContact: () => state.contact || null,
  getUser: () => state.me || null,
  getView: () => state.view,
  onQuickReplySent: (msg) => {
    if (!msg || !state.currentJid || String(msg.jid) !== String(state.currentJid)) return;
    const nowTs = msg.ts || Date.now();
    const optMsg = {
      ...msg, jid: state.currentJid, dir: 'out', sender: 'human', type: msg.type || 'text',
      text: msg.text || msg.en_text || '', translated: msg.translated || msg.zh_text || '',
      media: '', ts: nowTs, wa_ts: nowTs, ack: 1, ack_ts: nowTs, reply_to: msg.reply_to || '',
      meta: msg.meta || JSON.stringify({ human: 1, translated: 1, quick_reply: 1 }),
    };
    stickBottom = true; state.scrollUnread = 0;
    const existing = msg.id ? state.messages.find((x) => x.id === msg.id) : null;
    if (existing) Object.assign(existing, optMsg);
    else state.messages.push(optMsg);
    renderMessages();
    state.threadSig = '';
    // 本地模拟发送不会落真实聊天库：保留本地气泡即可；真实发送仍重新拉取回执
    const simulated = /"simulated":1/.test(String(msg.meta || ''));
    if (!simulated) {
      loadThread(true);
      try { fastPollThread(45000); } catch {}
    }
  },
};
