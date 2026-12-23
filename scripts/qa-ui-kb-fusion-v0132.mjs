// v0.13.2 UI 验收：融合知识库统一界面 / 增删改 / 方法卡编辑弹窗 / 移动端长按复制 CSS
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.UI_BASE || 'http://127.0.0.1:4411';
const CDP = process.env.UI_CDP || 'http://127.0.0.1:9223';
const PASS = process.env.UI_PASS || 'test-pass';
const OUT = path.resolve(process.env.UI_OUT || 'logs/ui-audit-v0132');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const target = await (await fetch(`${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0; const pending = new Map(); const errors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text + ' ' + (m.params.exceptionDetails.exception?.description || ''));
  if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
};
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const waitFor = async (expr, timeout = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { try { if (await ev(expr)) return true; } catch {} await sleep(150); }
  return false;
};
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const fp = path.join(OUT, `${name}.png`);
  fs.writeFileSync(fp, Buffer.from(r.data, 'base64'));
  return fp;
};
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { if (ok) { passed++; console.log('PASS', name); } else { failed++; console.log('FAIL', name, detail); } };
await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: BASE + '/' });
await sleep(900);
await ev(`(async()=>{const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:${JSON.stringify(PASS)}})});return r.status})()`);
await send('Page.navigate', { url: BASE + '/' });
check('登录并进入主界面', await waitFor(`!!document.querySelector('#appView:not(.hidden)')`), 'appView not visible');
await ev(`document.querySelector('#tabKb').click()`);
check('融合知识库页面打开', await waitFor(`!!document.querySelector('#kbView:not(.hidden)') && document.querySelectorAll('#kbCatsList .kb-cat').length > 120`), 'categories missing');
await sleep(500);
const tabs = await ev(`[...document.querySelectorAll('#kbLibTabs [data-kblib]')].map(b=>b.textContent.trim())`);
check('顶部为融合视图 + 来源筛选（无独立历史页签）', tabs[0] === '全部融合' && tabs.join(',').includes('通用知识') && !tabs.some((t) => t.includes('历史')));
const info = await ev(`(()=>{const cats=document.querySelectorAll('#kbCatsList .kb-cat'); const groups=document.querySelectorAll('#kbCatsList .kb-cat-group').length; const items=document.querySelectorAll('#kbItems .kb-item').length; const active=document.querySelector('#kbCatsList .kb-cat.active')?.textContent||''; return {cats:cats.length,groups,items,active,title:document.querySelector('#kbCatTitle').textContent,stat:document.querySelector('#kbStats').textContent.slice(0,80)};})()`);
check('左侧分类融合分组展示', info.groups >= 3 && info.cats >= 120 && info.items > 0, JSON.stringify(info));
check('顶部状态栏显示融合知识库统计', /融合知识库/.test(info.stat), info.stat);
await shot('01-kb-fusion-desktop');

// 方法卡编辑弹窗
await ev(`document.querySelector('#kbItems [data-kbedit]')?.click()`);
check('方法卡编辑弹窗（含草稿/启用/恢复基础）', await waitFor(`!!document.querySelector('#kbEditModal:not(.hidden) #kbMethodFields:not(.hidden)') && !document.querySelector('#kbMethodDraft').classList.contains('hidden')`));
await shot('02-kb-method-editor');
await ev(`document.querySelector('#kbEditCancel').click()`);

// 通用知识：新增 -> 编辑 -> 删除
await ev(`document.querySelector('#kbLibTabs [data-kblib="general"]').click()`);
await sleep(300);
check('筛选通用知识分类', await waitFor(`document.querySelectorAll('#kbCatsList .kb-cat').length > 90`));
await ev(`document.querySelector('#kbCatsList [data-kbsec="general.core"]')?.click()`);
await sleep(300);
const pre = await ev(`document.querySelectorAll('#kbItems .kb-item').length`);
await ev(`document.querySelector('#btnKbAdd').click()`);
await sleep(250);
await ev(`(()=>{document.querySelector('#kbEditText').value='UI融合测试新增条目'; document.querySelector('#kbEditSave').click();})()`);
check('通用知识新增条目即时生效', await waitFor(`document.querySelectorAll('#kbItems .kb-item').length === ${pre + 1}`), 'item not added');
const addedIdx = await ev(`document.querySelectorAll('#kbItems .kb-item').length - 1`);
await ev(`document.querySelectorAll('#kbItems [data-kbedit]')[${addedIdx}].click()`);
await sleep(250);
await ev(`(()=>{document.querySelector('#kbEditText').value='UI融合测试修改条目'; document.querySelector('#kbEditSave').click();})()`);
check('通用知识修改条目生效', await waitFor(`[...document.querySelectorAll('#kbItems .kb-item-text')].some(e=>e.textContent==='UI融合测试修改条目')`));
await ev(`window.confirm=()=>true; document.querySelectorAll('#kbItems [data-kbdel]')[${addedIdx}].click()`);
check('通用知识删除条目生效', await waitFor(`document.querySelectorAll('#kbItems .kb-item').length === ${pre}`));

// 补充资料分类
await ev(`document.querySelector('#kbLibTabs [data-kblib="all"]').click()`);
await sleep(250);
await ev(`document.querySelector('#kbCatsList [data-kbsec="notes.supplement"]')?.click()`);
check('补充资料已融合进统一侧栏', await waitFor(`!!document.querySelector('#kbNotesPane:not(.hidden)')`));
await shot('03-kb-notes');

// 移动端：聊天气泡可选中 + 禁缩放 viewport
await ev(`document.querySelector('#kbBack, #btnKbBack')?.click()`);
await sleep(300);
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });
await sleep(400);
await ev(`document.querySelector('#sessList .sess-card, #sessionList .sess-item, .sess-item, [data-jid]')?.click()`);
await sleep(800);
const mob = await ev(`(()=>{const meta=document.querySelector('meta[name=viewport]')?.content||''; const bt=document.querySelector('#messages .bubble-text'); const cs=bt?getComputedStyle(bt):null; const hasLongPress=/lpTimer/.test(document.querySelector('script[src*="app.js"]')?.src||''); return {meta, sel:cs?.webkitUserSelect||cs?.userSelect||'', callout:cs?.webkitTouchCallout||'', bubbles:document.querySelectorAll('#messages .msg-row').length, kb:document.querySelector('#kbView')?.classList.contains('hidden')};})()`);
check('移动端 viewport 禁缩放保持', /maximum-scale=1/.test(mob.meta) && /user-scalable=no/.test(mob.meta), mob.meta);
check('移动端聊天气泡文本可系统选择复制', mob.sel === 'text' && (mob.callout === 'default' || mob.callout === ''), JSON.stringify(mob));
await shot('04-mobile-chat');
console.log(JSON.stringify({ passed, failed, errors: errors.slice(0, 5), info, mob }, null, 2));
if (failed || errors.length) process.exitCode = 1;
await fetch(`${CDP}/json/close/${target.id}`).catch(() => {});