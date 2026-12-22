/* WSAI v0.8.6 workbench shell: role navigation, management pages, responsive helpers */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const roleLabels = {
    owner: '老板 / 超级管理员',
    admin: '管理员',
    sales: '业务员',
    support: '客服',
    viewer: '只读账号',
  };

  function highlightByView() {
    const activeTab = ['tabChats', 'tabCustomers', 'tabDocs', 'tabKb'].find((id) => {
      const el = $('#' + id);
      return el && el.classList.contains('active');
    });
    $$('.w-nav-item').forEach((b) => b.classList.remove('active'));
    if (activeTab) $('#' + activeTab)?.classList.add('active');
  }

  function syncRole(detail) {
    const role = detail?.role || document.documentElement.dataset.role || '';
    const hint = $('#navRoleHint');
    if (hint) hint.textContent = role ? '当前身份：' + (roleLabels[role] || role) : '';
    // Hide the management group label when every management item is hidden for this role.
    const mgmt = ['tabKb', 'btnTeam', 'btnSettings'].map((id) => $('#' + id)).filter(Boolean);
    const anyVisible = mgmt.some((el) => !el.classList.contains('hidden') && el.style.display !== 'none');
    const title = $('#navMgmtLabel');
    if (title) title.classList.toggle('hidden', !anyVisible);
    // Business staff never see the management divider or management items.
    if (role === 'sales' || role === 'support' || role === 'viewer') {
      mgmt.forEach((el) => { if (el) el.classList.add('hidden'); });
      if (title) title.classList.add('hidden');
    }
    // Explain empty workspace to sales/support who have no bound WhatsApp account yet.
    try {
      const st = window.__wsaiState;
      const needTip = (role === 'sales' || role === 'support') && st && st.user && Array.isArray(st.waAccounts) && st.waAccounts.length === 0;
      let tip = $('#wbBindTip');
      if (needTip) {
        if (!tip) {
          tip = document.createElement('div');
          tip.id = 'wbBindTip';
          tip.className = 'wb-bind-tip';
          const list = $('#contactList');
          list?.parentNode?.insertBefore(tip, list);
        }
        tip.textContent = '尚未绑定 WhatsApp 账号：请联系管理员在「团队与权限」中为你绑定账号；绑定后才会显示对应账号的客户与会话。';
      } else if (tip) tip.remove();
    } catch {}
    highlightByView();
  }

  window.addEventListener('wsai:role', (e) => syncRole(e.detail || {}));
  window.addEventListener('wsai:view', () => highlightByView());

  document.addEventListener('DOMContentLoaded', () => {
    syncRole({});
    // Fallback: state may already have been booted before this script attached.
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      const role = document.documentElement.dataset.role;
      if (role || tries > 20) {
        syncRole({ role });
        clearInterval(timer);
      }
    }, 250);
    // Re-apply when app.js toggles view via its own functions.
    const chatPane = $('#chatPane');
    if (chatPane && window.MutationObserver) {
      let lastView = '';
      new MutationObserver(() => {
        const v = document.body.classList.contains('view-customers') ? 'customers'
          : document.body.classList.contains('view-docs') ? 'docs'
          : document.body.classList.contains('view-kb') ? 'kb' : 'chats';
        if (v !== lastView) { lastView = v; highlightByView(); }
      }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }
    // Management pages: restore nav highlight when full-screen modal closes.
    ['teamModal', 'settingsModal'].forEach((id) => {
      const modal = $('#' + id);
      if (!modal || !window.MutationObserver) return;
      new MutationObserver(() => {
        if (modal.classList.contains('hidden')) highlightByView();
      }).observe(modal, { attributes: true, attributeFilter: ['class'] });
    });
  });

  // Nav clicks: switch highlight immediately for team/settings modals.
  document.addEventListener('click', (e) => {
    const item = e.target.closest('.w-nav-item');
    if (!item) return;
    if (item.id === 'btnTeam' || item.id === 'btnSettings') {
      $$('.w-nav-item').forEach((b) => b.classList.remove('active'));
      item.classList.add('active');
    }
  });

  // Mobile: legacy app.js already toggles body.chat-open; keep a safety listener.
  document.addEventListener('click', (e) => {
    if (e.target.closest('.contact-item')) document.body.classList.add('chat-open');
  });
})();