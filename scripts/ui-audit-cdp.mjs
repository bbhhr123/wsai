// 本地 UI 自动化审计：无头 Chrome CDP 截图 + 检测横向溢出/裁剪/控件重叠（仅针对本地测试服务）
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.UI_BASE || 'http://127.0.0.1:4411';
const CDP = process.env.UI_CDP || 'http://127.0.0.1:9223';
const OUT = path.resolve(process.env.UI_OUT || 'logs/ui-audit');
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const target = await (await fetch(`${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0; const pending = new Map(), errors=[];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);
  if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
};
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const waitFor = async (expr, timeout = 12000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { if (await ev(expr)) return true; } catch {}
    await sleep(150);
  }
  return false;
};
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const fp = path.join(OUT, `${name}.png`);
  fs.writeFileSync(fp, Buffer.from(r.data, 'base64'));
  return fp;
};
await send('Page.enable');
await send('Runtime.enable');

const auditExpr = `(() => {
  const out = { title: document.title, viewport: [innerWidth, innerHeight], docScrollWidth: document.documentElement.scrollWidth, docScrollHeight: document.documentElement.scrollHeight, offscreen: [], clippedX: [], clippedY: [], overlap: [] };
  const vis = (el) => {
    // Chromium keeps layout rectangles for form controls inside collapsed details.
    if (el.closest('details:not([open])') && !el.closest('summary')) return false;
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.01;
  };
  const scrollerX = (el) => {
    let p = el.parentElement;
    while (p && p !== document.body) {
      const cs = getComputedStyle(p);
      if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && p.scrollWidth > p.clientWidth + 1) return true;
      p = p.parentElement;
    }
    return false;
  };
  const byDesign = (el) => {
    let n = el;
    while (n && n !== document.body) {
      const s = getComputedStyle(n);
      if ((s.overflowX === 'hidden' || s.overflowX === 'clip' || s.overflowY === 'hidden' || s.overflowY === 'clip') && (s.textOverflow === 'ellipsis' || (s.webkitLineClamp && s.webkitLineClamp !== 'none'))) return true;
      n = n.parentElement;
    }
    return false;
  };
  const inOverlay = (el) => !!el.closest('.modal, .info-drawer, .pop-menu, .msg-menu, .suggest-bar, .emoji-panel, .quick-panel');
  const desc = (el) => {
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0,3).join('.') : '';
    const txt = (el.innerText || el.value || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
    return el.tagName.toLowerCase() + id + cls + (txt ? ' [' + txt + ']' : '');
  };
  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el)) continue;
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
    if ((cs.position === 'fixed' || cs.position === 'absolute' || cs.position === 'sticky') && cs.visibility === 'hidden') continue;
    if ((r.right > innerWidth + 1.5 || r.left < -1.5) && !scrollerX(el) && !byDesign(el) && el.tagName !== 'HTML' && el.tagName !== 'BODY') {
      out.offscreen.push({ el: desc(el), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width) });
    }
    if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && (cs.overflowX === 'hidden' || cs.overflowX === 'clip') && !byDesign(el)) {
      out.clippedX.push({ el: desc(el), cw: el.clientWidth, sw: el.scrollWidth });
    }
    if (el.scrollHeight > el.clientHeight + 2 && el.clientHeight > 0 && (cs.overflowY === 'hidden' || cs.overflowY === 'clip') && !['TEXTAREA','INPUT','SELECT'].includes(el.tagName) && !byDesign(el)) {
      out.clippedY.push({ el: desc(el), ch: el.clientHeight, sh: el.scrollHeight });
    }
  }
  const ctrls = [...document.querySelectorAll('button, a, select, input, textarea, [role="button"]')].filter(vis).filter(el => {
    const r = el.getBoundingClientRect();
    if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return false;
    if (el.disabled) return false;
    return true;
  });
  const boxes=ctrls.map(el=>({el,rect:el.getBoundingClientRect(),overlay:inOverlay(el)})).sort((a,b)=>a.rect.left-b.rect.left);
  const clipCache=new WeakMap();
  const clipAncestor = el => {
    if(clipCache.has(el))return clipCache.get(el);
    let p=el.parentElement,found=null;
    while(p&&p!==document.body){
      const cs=getComputedStyle(p);
      if(/auto|scroll|hidden/.test(cs.overflowX+' '+cs.overflowY)&&(p.scrollWidth>p.clientWidth+1||p.scrollHeight>p.clientHeight+1)&&p!==document.querySelector('#appView')){found=p;break}
      p=p.parentElement;
    }
    clipCache.set(el,found);return found;
  };
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a=boxes[i].el,b=boxes[j].el,ra=boxes[i].rect,rb=boxes[j].rect;
    if(rb.left>=ra.right-2)break;
    if (a.contains(b) || b.contains(a)) continue;
    if (boxes[i].overlay !== boxes[j].overlay) continue;
    // 被 overflow 裁切/滚动容器遮住的不算覆盖（比如滚动到上方的消息操作按钮）
    const ca = clipAncestor(a), cb = clipAncestor(b);
    if (ca !== cb) continue;
    const iw = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
    const ih = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
    if (iw > 2 && ih > 2) {
      const area = iw * ih; const min = Math.min(ra.width * ra.height, rb.width * rb.height);
      if (area / min > 0.25) out.overlap.push({ a: desc(a), b: desc(b), frac: +(area / min).toFixed(2) });
    }
  }
  out.offscreen = out.offscreen.slice(0, 30); out.clippedX = out.clippedX.slice(0, 30); out.clippedY = out.clippedY.slice(0, 30); out.overlap = out.overlap.slice(0, 20);
  return out;
})()`;

async function setViewport(width, height, mobile) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: !!mobile, screenWidth: width, screenHeight: height });
  await send('Emulation.setTouchEmulationEnabled', { enabled: !!mobile, maxTouchPoints: mobile ? 5 : 1 });
}
async function gotoAndLogin() {
  await send('Page.navigate', { url: BASE + '/' });
  await waitFor(`(() => { const l = document.querySelector('#loginView'); const b = document.querySelector('#bootView'); const a = document.querySelector('#appView'); const lv = l && !l.classList.contains('hidden'); const av = a && !a.classList.contains('hidden'); const bv = b && !b.classList.contains('hidden'); return lv || (av && !!document.querySelector('#contactList .contact-item')); })()`, 15000);
  const logged = await ev(`(() => { const a = document.querySelector('#appView'); return !!(a && !a.classList.contains('hidden') && document.querySelector('#contactList .contact-item')); })()`);
  if (!logged) {
    await ev(`(() => { const i = document.querySelector('#loginPassword'); if (!i) return false; i.value = 'testpass'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#loginForm button[type="submit"]').click(); return true; })()`);
    const ok = await waitFor(`(() => { const a = document.querySelector('#appView'); return !!(a && !a.classList.contains('hidden') && document.querySelector('#contactList .contact-item')); })()`, 15000);
    if (!ok) throw new Error('login did not reach app view');
  }
  await sleep(700);
  const state = await ev(`(() => ({ loginHidden: document.querySelector('#loginView')?.classList.contains('hidden'), appHidden: document.querySelector('#appView')?.classList.contains('hidden'), err: document.querySelector('#loginErr')?.textContent || '', items: document.querySelectorAll('#contactList .contact-item').length }))()`);
  if (state.appHidden || !state.items) throw new Error('not logged in: ' + JSON.stringify(state));
}
async function runScenarios(tag, width, height, mobile) {
  await setViewport(width, height, mobile);
  await gotoAndLogin();
  const report = { tag, width, height, mobile, states: {} };
  const record = async (state, shotName) => {
    await sleep(450);
    report.states[state] = await ev(auditExpr);
    if (shotName) await shot(`${tag}-${shotName}`);
  };
  await record('list', '01-list');
  // 打开第一个客户
  await ev(`(() => { const el = document.querySelector('#contactList .contact-item'); if (el) el.click(); return !!el; })()`);
  await waitFor(`!document.querySelector('#chatView').classList.contains('hidden') && document.querySelectorAll('#messages .bubble').length > 0`, 10000);
  await record('chat', '02-chat');
  // 打开附件菜单
  await ev(`document.querySelector('#btnAttach')?.click()`);
  await sleep(250);
  await record('attach-menu', '03-attach-menu');
  await ev(`document.querySelector('#btnAttach')?.click()`);
  // 打开客户资料抽屉
  await ev(`document.querySelector('#btnInfo')?.click()`);
  await waitFor(`!document.querySelector('#infoPanel').classList.contains('hidden')`, 5000);
  await sleep(400);
  await record('info', '04-info');
  // 资料 tab 里的单证/时间线区域
  await ev(`(() => { const b = [...document.querySelectorAll('#infoPanel [data-itab]')].find(x => x.dataset.itab === 'docs'); if (b) b.click(); })()`);
  await sleep(400);
  await record('info-docs', '05-info-docs');
  await ev(`(() => { const b = [...document.querySelectorAll('#infoPanel [data-itab]')].find(x => x.dataset.itab === 'events'); if (b) b.click(); })()`);
  await sleep(400);
  await record('info-events', '06-info-events');
  await ev(`document.querySelector('#infoClose')?.click(); document.querySelector('#infoPanel')?.classList.add('hidden');`);
  await sleep(200);
  // 工作台：报价单
  await ev(`document.querySelector('#tabDocs')?.click()`);
  await ev(`document.querySelector('#docsTabs [data-dt="quotation"]').click()`);
  if (!await waitFor(`!document.querySelector('#docsView').classList.contains('hidden') && !!document.querySelector('#docsTabs [data-dt="quotation"].active') && !!document.querySelector('#docsListPane:not(.hidden)') && document.querySelectorAll('#docsBody tr[data-id]').length > 0`, 8000)) throw Error('Quotation list not visible');
  await sleep(500);
  await record('docs-list', '07-docs-list');
  await ev(`document.querySelector('[data-dact="edit"]')?.click()`);
  await waitFor(`!document.querySelector('#docEditor').classList.contains('hidden')`, 5000);
  await sleep(500);
  await ev(`(() => { const el = document.querySelector('#docEditor'); if (el) el.scrollTop = 0; })()`);
  await record('doc-editor', '08-doc-editor');
  await ev(`(() => { const el = document.querySelector('#docEditor'); if (el) el.scrollTop = el.scrollHeight; })()`);
  await sleep(300);
  await record('doc-editor-bottom', '09-doc-editor-bottom');
  await ev(`document.querySelector('#docCancel')?.click()`);
  await sleep(300);
  // 汇率
  await ev(`document.querySelector('#docsTabs [data-dt="fx"]')?.click()`);
  await sleep(900);
  await record('fx', '10-fx');
  // 客户管理
  await ev(`document.querySelector('#tabCustomers')?.click()`);
  await waitFor(`!document.querySelector('#customersView').classList.contains('hidden') && document.querySelectorAll('#custBody tr').length > 0`, 8000);
  await sleep(500);
  await record('customers', '11-customers');
  // 知识库管理：通用库 / 行业库 / 补充资料与提示词 / 编辑弹窗
  await ev(`document.querySelector('#tabKb')?.click()`);
  await ev(`document.querySelector('#kbLibTabs [data-kblib="reception"]').click()`);
  if(!await waitFor(`document.querySelector('#kbReceptionPane [data-method]')?.offsetWidth>0 && document.querySelectorAll('#kbReceptionPane [data-method]').length===40 && document.querySelectorAll('#kbReceptionPane [data-scope=general] [data-method]').length===26 && document.querySelectorAll('#kbReceptionPane [data-scope=bags] [data-method]').length===14`,6000))throw Error('Reception page missing general or bag methods');
  await record('kb-reception','11a-kb-reception');
  await ev(`(()=>{const m=document.querySelector('[data-method="price"]');m.open=true;m.scrollIntoView()})()`);
  await record('kb-method','11a-kb-method');
  await ev(`(()=>{const m=document.querySelector('[data-scope=bags] [data-method=launch]');m.open=true;m.scrollIntoView()})()`);
  await record('kb-brand','11a-kb-brand');
  await ev(`document.querySelector('#kbLibTabs [data-kblib="general"]').click()`);
  if(!await waitFor(`document.querySelector('#kbItems .kb-item')?.offsetWidth>0`,6000))throw Error('General knowledge not visible');
  await sleep(500);
  await record('kb-general', '11b-kb-general');
  await ev(`document.querySelector('#kbLibTabs [data-kblib="industry"]')?.click()`);
  await waitFor(`!document.querySelector('#kbView').classList.contains('hidden') && document.querySelector('#kbCatTitle')?.textContent?.includes('箱包') && document.querySelectorAll('#kbItems .kb-item').length > 0`, 8000);
  await sleep(400);
  await record('kb-industry', '11c-kb-industry');
  await ev(`document.querySelector('#kbLibTabs [data-kblib="notes"]')?.click()`);
  await waitFor(`!document.querySelector('#kbNotesPane').classList.contains('hidden')`, 5000);
  await sleep(400);
  await record('kb-notes', '11d-kb-notes');
  await ev(`document.querySelector('#kbLibTabs [data-kblib="general"]')?.click()`);
  await waitFor(`document.querySelectorAll('#kbItems .kb-item').length > 0`, 8000);
  await sleep(350);
  await ev(`document.querySelector('#kbItems [data-kbedit]')?.click()`);
  await waitFor(`!document.querySelector('#kbEditModal').classList.contains('hidden')`, 5000);
  await sleep(350);
  await record('kb-edit', '11e-kb-edit');
  await ev(`document.querySelector('#kbEditCancel')?.click()`);
  await sleep(300);
  // 设置
  await ev(`document.querySelector('#btnSettings')?.click()`);
  await waitFor(`!document.querySelector('#settingsModal').classList.contains('hidden')`, 5000);
  await sleep(800);
  await record('settings-top', '12-settings-top');
  await ev(`(() => { const el = document.querySelector('#setFollowEnabled')?.closest('.llm-box'); if (el) el.scrollIntoView({ block: 'center' }); return !!el; })()`);
  await sleep(350);
  await record('settings-followup', '12b-settings-followup');
  await ev(`(() => { const b = document.querySelector('#settingsModal .modal-card'); if (b) b.scrollTop = b.scrollHeight; })()`);
  await sleep(300);
  await record('settings-bottom', '13-settings-bottom');
  await ev(`(() => { document.querySelector('#settingsModal [data-close]')?.click(); })()`);
  await sleep(300);
  return report;
}

const reports = [];
reports.push(await runScenarios('pc1440', 1440, 900, false));
reports.push(await runScenarios('pc1280', 1280, 800, false));
reports.push(await runScenarios('pc1024', 1024, 768, false));
reports.push(await runScenarios('m390', 390, 844, true));
reports.push(await runScenarios('m320', 320, 568, true));
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(reports, null, 2));
for (const r of reports) {
  console.log(`\n=== ${r.tag} ${r.width}x${r.height} ===`);
  for (const [name, s] of Object.entries(r.states)) {
    const issues = [];
    if (s.docScrollWidth > s.viewport[0] + 1) issues.push(`PAGE_HSCROLL ${s.docScrollWidth}>${s.viewport[0]}`);
    if (s.offscreen.length) issues.push(`offscreen=${s.offscreen.length} ${s.offscreen.slice(0,4).map(x=>x.el+'@'+x.left+'..'+x.right).join(' | ')}`);
    if (s.clippedX.length) issues.push(`clippedX=${s.clippedX.length} ${s.clippedX.slice(0,4).map(x=>x.el).join(' | ')}`);
    if (s.clippedY.length) issues.push(`clippedY=${s.clippedY.length} ${s.clippedY.slice(0,3).map(x=>x.el).join(' | ')}`);
    if (s.overlap.length) issues.push(`overlap=${s.overlap.length} ${s.overlap.slice(0,3).map(x=>x.a+' <> '+x.b).join(' | ')}`);
    console.log(`${name}: ${issues.length ? issues.join(' ; ') : 'ok'}`);
  }
}
fs.writeFileSync(path.join(OUT,'errors.json'),JSON.stringify(errors));
if(errors.length)process.exitCode=1;
ws.close();
await fetch(`${CDP}/json/close/${target.id}`).catch(() => {});
