// 本地隔离 UI 截图：无外部依赖，走 Chrome DevTools Protocol；不访问外网
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const outDir = process.argv[2];
const base = process.argv[3] || 'http://127.0.0.1:4491';
if (!outDir) { console.error('usage: node reply-ui-capture.mjs <outDir> [baseUrl]'); process.exit(1); }
fs.mkdirSync(outDir, { recursive: true });
const chrome = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
if (!chrome) throw new Error('no chrome');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-cdp-'));
const port = 9333 + Math.floor(Math.random() * 200);
const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', '--hide-scrollbars', '--window-size=1600,1000', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitDevtools() { for (let i = 0; i < 40; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/json/list`); const a = await r.json(); const p = a.find((x) => x.type === 'page'); if (p) return p; } catch {} await sleep(300); } throw new Error('devtools timeout'); }
let ws, mid = 0; const pending = new Map(); const errors = [];
async function conn(url) { ws = new WebSocket(url); await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; }); ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.text || 'exception'); else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push((m.params.args || []).map((a) => a.value || a.description).join(' ')); }; }
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result?.value; };
const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); const f = path.join(outDir, name); fs.writeFileSync(f, Buffer.from(r.data, 'base64')); console.log('shot', f); };
async function main() {
  const target = await waitDevtools(); await conn(target.webSocketDebuggerUrl);
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  const lr = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'testpass' }) });
  const sc = lr.headers.get('set-cookie') || ''; const token = (sc.match(/wsai_token=([^;]+)/) || [])[1];
  if (!token) throw new Error('no login token');
  await send('Network.setCookie', { name: 'wsai_token', value: token, url: base, path: '/' });
  await send('Page.navigate', { url: base + '/' }); await sleep(2800);
  await shot('01-home.png');
  // 打开销售回复库管理页
  await ev(`document.querySelector('#tabReplyLib')?.click()`); await sleep(1500);
  await shot('02-reply-library.png');
  console.log('replylib state', await ev(`({view: document.querySelector('#replyLibView')?.className, items: document.querySelectorAll('#rlList .rl-item').length, count: document.querySelector('#rlCount')?.textContent})`));
  const first = await ev(`(()=>{const it=document.querySelector('#rlList .rl-item'); if(!it) return null; it.click(); return it.dataset.id;})()`); await sleep(900);
  await shot('03-reply-card-detail.png'); console.log('opened card', first);
  await ev(`document.querySelector('[data-rltab="settings"]')?.click()`); await sleep(700); await shot('04-settings.png');
  await ev(`document.querySelector('[data-rltab="import"]')?.click()`); await sleep(600); await shot('05-import.png');
  await ev(`document.querySelector('[data-rltab="tasks"]')?.click()`); await sleep(800); await shot('06-tasks.png');
  // 回聊天页，打开第一个客户
  await ev(`document.querySelector('#tabChats')?.click()`); await sleep(900);
  const jid = await ev(`(()=>{const x=document.querySelector('.contact-item[data-jid]'); if(!x) return ''; x.click(); return x.dataset.jid;})()`); await sleep(1800);
  await shot('07-chat-with-assist.png'); console.log('opened chat', jid);
  await ev(`document.querySelector('#reRecommendBtn')?.click()`); await sleep(1600);
  await shot('08-recommendations.png');
  console.log('assist', await ev(`({head: !!document.querySelector('#replyAssistPanel .ra-head'), cands: document.querySelectorAll('#replyAssistPanel .ra-cand').length, hint: document.querySelector('#replyAssistPanel .ra-hint')?.textContent?.slice(0,80)})`));
  const draftBtn = await ev(`(()=>{const b=document.querySelector('#replyAssistPanel [data-new-draft]'); if(!b) return false; b.click(); return true;})()`); await sleep(1100);
  await shot('09-draft.png');
  console.log('draft panel', draftBtn, await ev(`({draft: !!document.querySelector('#raDraft'), err: document.querySelector('#raDraft .rl-msg.err')?.textContent || '', ok: document.querySelector('#raDraft .rl-msg.ok')?.textContent || ''})`));
  const pair = await ev(`(()=>{const b=document.querySelector('#dPair'); if(!b) return false; b.click(); return true;})()`); await sleep(700);
  if (pair) await ev(`document.querySelector('#dSend')?.click()`); await sleep(800);
  await shot('10-sent.png');
  console.log('toast', await ev(`document.querySelector('.toast')?.textContent || ''`));
  await ev(`document.querySelector('[data-ratab="info"]')?.click()`); await sleep(500); await shot('11-assist-info.png');
  for (const [w, h] of [[1366, 768], [1920, 1080], [390, 844]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 });
    await sleep(600); await shot(`12-chat-${w}x${h}.png`);
    console.log('viewport', w, await ev(`({sw:document.documentElement.scrollWidth, iw:innerWidth, chat: !!document.querySelector('#chatView')})`));
  }
  console.log('errors', JSON.stringify(errors));
}
try { await main(); } catch (e) { console.error('CAPTURE FAIL', e.message); process.exitCode = 1; }
finally { try { ws?.close(); } catch {} try { proc.kill(); } catch {} await sleep(400); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} }