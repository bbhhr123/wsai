/* WSAI v0.8.7 workbench shell: role navigation, collapsible rail, mobile helpers */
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
  const NAV_COLLAPSED_KEY = 'wsai.nav.collapsed';
  let navTipEl = null;
  let tipTarget = null;

  function isDesktopRail() {
    return window.matchMedia('(min-width: 861px)').matches;
  }

  function highlightByView() {
    // 以当前视图（body class）为准重新高亮；团队/设置弹窗打开时高亮对应菜单，关闭后恢复视图菜单
    const viewTab = document.body.classList.contains('view-customers') ? 'tabCustomers'
      : document.body.classList.contains('view-docs') ? 'tabDocs'
      : document.body.classList.contains('view-products') ? 'tabProducts'
      : document.body.classList.contains('view-kb') ? 'tabKb' : 'tabChats';
    $$('.w-nav-item').forEach((b) => b.classList.remove('active'));
    const teamModal = $('#teamModal');
    const setModal = $('#settingsModal');
    const teamOpen = teamModal && !teamModal.classList.contains('hidden');
    const setOpen = setModal && !setModal.classList.contains('hidden');
    if (teamOpen) $('#btnTeam')?.classList.add('active');
    else if (setOpen) $('#btnSettings')?.classList.add('active');
    else $('#' + viewTab)?.classList.add('active');
  }

  function syncRole(detail) {
    const role = detail?.role || document.documentElement.dataset.role || '';
    const hint = $('#navRoleHint');
    if (hint) hint.textContent = role ? '当前身份：' + (roleLabels[role] || role) : '';

    const mgmt = ['tabKb', 'btnTeam', 'btnSettings'].map((id) => $('#' + id)).filter(Boolean);
    const anyVisible = mgmt.some((el) => !el.classList.contains('hidden') && el.style.display !== 'none');
    const title = $('#navMgmtLabel');
    if (title) title.classList.toggle('hidden', !anyVisible);

    if (role === 'sales' || role === 'support' || role === 'viewer') {
      mgmt.forEach((el) => { if (el) el.classList.add('hidden'); });
      if (title) title.classList.add('hidden');
    }

    try {
      const st = window.__wsaiState;
      const needTip = (role === 'sales' || role === 'support') && st && st.user &&
        Array.isArray(st.waAccounts) && st.waAccounts.length === 0;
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
      } else if (tip) {
        tip.remove();
      }
    } catch {}

    annotateNavTips();
    highlightByView();
  }

  function navLabel(item) {
    if (!item) return '';
    const explicit = item.getAttribute('data-tip');
    if (explicit) return explicit;
    const label = item.querySelector('.w-nav-label');
    if (label) return label.textContent.trim();
    const clone = item.cloneNode(true);
    clone.querySelector('.w-nav-ic')?.remove();
    return clone.textContent.replace(/\s+/g, ' ').trim();
  }

  function annotateNavTips() {
    $$('.w-nav-item, #navToggle').forEach((item) => {
      if (!item.getAttribute('aria-label')) item.setAttribute('aria-label', navLabel(item));
      if (!item.getAttribute('title')) item.setAttribute('title', navLabel(item));
    });
    updateToggleState();
  }

  function updateToggleState() {
    const btn = $('#navToggle');
    if (!btn) return;
    const collapsed = document.body.classList.contains('nav-collapsed');
    const text = collapsed ? '展开菜单' : '收起菜单';
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.setAttribute('aria-label', text);
    btn.setAttribute('title', text);
    const label = btn.querySelector('.w-nav-label');
    if (label) label.textContent = text;
  }

  function setNavCollapsed(collapsed, persist = true) {
    document.body.classList.toggle('nav-collapsed', !!collapsed);
    if (persist) {
      try { localStorage.setItem(NAV_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch {}
    }
    updateToggleState();
    hideNavTip();
  }

  function initNavRail() {
    if ($('#navToggle')) {
      let initial = false;
      try { initial = localStorage.getItem(NAV_COLLAPSED_KEY) === '1'; } catch {}
      // Collapsed preference only applies to desktop rail; mobile uses bottom tabs.
      setNavCollapsed(initial && isDesktopRail(), false);
      $('#navToggle').addEventListener('click', () => {
        setNavCollapsed(!document.body.classList.contains('nav-collapsed'));
      });
    }
    annotateNavTips();

    window.addEventListener('resize', () => {
      if (!isDesktopRail()) {
        hideNavTip();
      } else {
        try {
          const saved = localStorage.getItem(NAV_COLLAPSED_KEY) === '1';
          if (saved !== document.body.classList.contains('nav-collapsed')) setNavCollapsed(saved, false);
        } catch {}
      }
    });
  }

  function ensureTipEl() {
    if (navTipEl) return navTipEl;
    navTipEl = document.createElement('div');
    navTipEl.id = 'wNavTip';
    navTipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(navTipEl);
    return navTipEl;
  }

  function showNavTip(item) {
    if (!item || !isDesktopRail() || !document.body.classList.contains('nav-collapsed')) return;
    if (item.closest('.w-nav') === null) return;
    const text = navLabel(item);
    if (!text) return;
    tipTarget = item;
    const tip = ensureTipEl();
    tip.textContent = text;
    const r = item.getBoundingClientRect();
    tip.style.left = `${Math.round(r.right + 10)}px`;
    tip.style.top = `${Math.round(r.top + r.height / 2)}px`;
    tip.style.transform = 'translateY(-50%) translateX(-4px)';
    requestAnimationFrame(() => tip.classList.add('show'));
  }

  function hideNavTip() {
    tipTarget = null;
    if (navTipEl) navTipEl.classList.remove('show');
  }

  function initNavTooltipEvents() {
    document.addEventListener('pointerover', (e) => {
      const item = e.target.closest?.('.w-nav-item, #navToggle');
      if (item) showNavTip(item);
    });
    document.addEventListener('pointerout', (e) => {
      const from = e.target.closest?.('.w-nav-item, #navToggle');
      if (from && (!e.relatedTarget || !from.contains(e.relatedTarget))) hideNavTip();
    });
    document.addEventListener('focusin', (e) => {
      const item = e.target.closest?.('.w-nav-item, #navToggle');
      if (item) showNavTip(item);
    });
    document.addEventListener('focusout', hideNavTip);
    document.addEventListener('click', hideNavTip, true);
    // 只有导航提示真的显示时才响应滚动，避免会话/消息列表每次滚动都触发主线程回调
    window.addEventListener('scroll', () => {
      if (navTipEl && navTipEl.classList.contains('show')) hideNavTip();
    }, true);
  }

  window.addEventListener('wsai:role', (e) => syncRole(e.detail || {}));
  window.addEventListener('wsai:view', () => highlightByView());

  document.addEventListener('DOMContentLoaded', () => {
    initNavRail();
    initNavTooltipEvents();
    syncRole({});

    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      const role = document.documentElement.dataset.role;
      if (role || tries > 20) {
        syncRole({ role });
        clearInterval(timer);
      }
    }, 250);

    if (window.MutationObserver) {
      let lastView = '';
      new MutationObserver(() => {
        const v = document.body.classList.contains('view-customers') ? 'customers'
          : document.body.classList.contains('view-docs') ? 'docs'
          : document.body.classList.contains('view-kb') ? 'kb' : 'chats';
        if (v !== lastView) { lastView = v; highlightByView(); }
      }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

      ['teamModal', 'settingsModal'].forEach((id) => {
        const modal = $('#' + id);
        if (!modal) return;
        new MutationObserver(() => {
          if (modal.classList.contains('hidden')) highlightByView();
        }).observe(modal, { attributes: true, attributeFilter: ['class'] });
      });
    }
  });

  // Nav clicks: switch highlight immediately for team/settings modals.
  document.addEventListener('click', (e) => {
    const item = e.target.closest('.w-nav-item');
    if (!item) return;
    if (item.id === 'btnTeam' || item.id === 'btnSettings') {
      $$('.w-nav-item').forEach((b) => {
        if (!['btnTeam', 'btnSettings'].includes(b.id)) b.classList.remove('active');
      });
      item.classList.add('active');
    }
  });

  // Mobile: selecting a conversation opens the full-height chat; back restores list.
  document.addEventListener('click', (e) => {
    if (e.target.closest('.contact-item')) document.body.classList.add('chat-open');
  });
})();
