// v0.8.0 新功能回归：多工作空间 / 用户角色权限 / 多 WhatsApp 账号 + 每号代理 / 客户分配 / 主规则
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa080-'));
process.env.DATA_DIR = tmp;
process.env.NODE_ENV = 'test';
process.env.WSAI_INDUSTRY = 'bags';
process.env.KB_BACKUP_DISABLE = '1';
process.env.LLM_API_KEY = 'disabled';
process.env.LLM_BASE_URL = 'https://offline.invalid';
const db = await import('../src/db.js');

const results = [];
let failed = 0;
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function add(name, fn) {
  try { await fn(); results.push(`PASS ${name}`); console.log(`PASS ${name}`); }
  catch (e) { failed++; results.push(`FAIL ${name}: ${e.message}`); console.log(`FAIL ${name}: ${e.message}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await add('D1 工作空间与默认种子：default 工作空间 + 主账号 + 老数据归属', async () => {
  assert(db.getWorkspace('default'), '缺少 default 工作空间');
  const main = db.getWaAccount('main');
  assert(main && main.id === 'main', '缺少主账号 main');
  db.upsertWorkspace({ id: 'yiwu', name: '义乌小商品', industry: 'gift', site: 'yiwu.example.com' });
  assert(db.getWorkspace('yiwu')?.name === '义乌小商品', '工作空间保存失败');
});

await add('D2 用户与口令：scrypt 哈希、角色校验、老板至少保留一个', async () => {
  const owner = db.ensureOwnerUser('owner-pass-123');
  assert(owner && owner.role === 'owner', '未创建老板账号');
  assert(db.verifyPassword('owner-pass-123', db.getUserAuth('admin').pass_hash), '口令校验失败');
  assert(!db.verifyPassword('wrong', db.getUserAuth('admin').pass_hash), '错误口令通过了校验');
  const s1 = db.createUser({ username: 'sales1', password: 'sales-pass-1', display_name: '业务一号', role: 'sales', workspace_id: 'default' });
  const s2 = db.createUser({ username: 'sales2', password: 'sales-pass-2', display_name: '业务二号', role: 'sales', workspace_id: 'default' });
  const y1 = db.createUser({ username: 'yiwu1', password: 'yiwu-pass-1', display_name: '义乌业务', role: 'sales', workspace_id: 'yiwu' });
  assert(s1.role === 'sales' && s2.role === 'sales' && y1.workspace_id === 'yiwu', '用户创建字段错误');
  let dup = false; try { db.createUser({ username: 'sales1', password: 'xxxxxx' }); } catch { dup = true; }
  assert(dup, '重复用户名应报错');
});

await add('D3 权限矩阵：业务员看不到知识库/设置/团队/漏斗；只读不能发消息', async () => {
  assert(db.roleCan('owner', 'kb.edit') && db.roleCan('owner', 'workspace.manage'), '老板权限不全');
  assert(db.roleCan('admin', 'kb.edit') && db.roleCan('admin', 'team.manage') && !db.roleCan('admin', 'workspace.manage'), '主管权限不符合预期');
  assert(db.roleCan('sales', 'chat') && db.roleCan('sales', 'docs') && !db.roleCan('sales', 'kb.read') && !db.roleCan('sales', 'settings.write') && !db.roleCan('sales', 'team.manage') && !db.roleCan('sales', 'funnel.view') && !db.roleCan('sales', 'data.export'), '业务员权限不符合预期');
  assert(db.roleCan('viewer', 'chat.view') && !db.roleCan('viewer', 'chat'), '只读角色权限不符合预期');
  assert(db.roleCan('support', 'chat.view') && !db.roleCan('support', 'kb.read'), '客服权限不符合预期');
});

await add('D4 新客户轮询分配 + 业务员数据范围 + 工作空间隔离', async () => {
  db.setSetting('rr:default', '0');
  const { contact: c1 } = db.touchContact('qa-a1@s.whatsapp.net', 'Buyer A1', '', { accountId: 'main' });
  const { contact: c2 } = db.touchContact('qa-a2@s.whatsapp.net', 'Buyer A2', '', { accountId: 'main' });
  const { contact: c3 } = db.touchContact('qa-a3@s.whatsapp.net', 'Buyer A3', '', { accountId: 'main' });
  assert(c1.workspace_id === 'default' && c1.source_account_id === 'main', '新客户未记录工作空间/来源账号');
  assert(c1.owner_user_id > 0 && c2.owner_user_id > 0 && c1.owner_user_id !== c2.owner_user_id, `轮询分配未生效: ${c1.owner_user_id}, ${c2.owner_user_id}`);
  assert(c3.owner_user_id === c1.owner_user_id, '轮询应循环回到第一个业务员');
  const s1 = db.getUserByName('sales1'), s2 = db.getUserByName('sales2');
  const listS1 = db.listContacts({ workspaceId: 'default', ownerId: s1.id });
  assert(listS1.some((x) => x.jid === 'qa-a1@s.whatsapp.net') && !listS1.some((x) => x.jid === 'qa-a2@s.whatsapp.net'), '业务员1不应看到业务员2的客户');
  assert(listS1.some((x) => x.jid === 'qa-a3@s.whatsapp.net'), '业务员1应看到自己名下客户');
  const listYiwu = db.listContacts({ workspaceId: 'yiwu' });
  assert(!listYiwu.some((x) => x.jid === 'qa-a1@s.whatsapp.net'), '义乌工作空间不应看到箱包客户');
  const fAll = db.funnelStats({ workspaceId: 'default' });
  assert(fAll.total >= 3, '漏斗统计未包含新客户');
  const fS1 = db.funnelStats({ workspaceId: 'default', ownerId: s2.id });
  assert(fS1.total >= 1 && fS1.total < fAll.total, '业务员漏斗统计未按范围过滤');
});

await add('D5 多 WhatsApp 账号：每号独立代理配置校验与增删改', async () => {
  const acc = db.createWaAccount({ id: 'bags2', workspace_id: 'default', name: '箱包二部', proxy_type: 'socks5', proxy_host: '127.0.0.1', proxy_port: 65530, proxy_user: 'u1', proxy_pass: 'p1' });
  assert(acc.proxy_type === 'socks5' && acc.proxy_port === 65530 && acc.workspace_id === 'default', '账号代理字段未保存');
  let bad = false; try { db.updateWaAccount('bags2', { proxy_type: 'socks5', proxy_host: '', proxy_port: 0 }); } catch { bad = true; }
  assert(bad, '启用代理但未填地址应报错');
  const upd = db.updateWaAccount('bags2', { proxy_type: '', proxy_host: '', proxy_port: 0, daily_cap: 80 });
  assert(upd.proxy_type === '' && upd.daily_cap === 80, '改回直连/日上限未生效');
  assert(db.listWaAccounts('default').some((a) => a.id === 'bags2'), '账号列表缺少新账号');
  let delMain = false; try { db.deleteWaAccount('main'); } catch { delMain = true; }
  assert(delMain, '默认主账号不应允许删除');
  db.deleteWaAccount('bags2');
  assert(!db.getWaAccount('bags2'), '账号删除失败');
});

await add('D6 审计日志：记录登录与账号操作', async () => {
  const owner = db.getUserByName('admin');
  db.addAudit(owner, 'login', 'local', '');
  const logs = db.listAudit(20);
  assert(logs.length && logs[0].action === 'login' && logs[0].username === 'admin', '审计日志未写入');
});

await add('D7 静态：前端角色隐藏、团队面板、主规则均在代码里', async () => {
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  assert(idx.includes('id="loginUsername"'), '登录页缺少用户名输入');
  assert(idx.includes('id="teamModal"') && idx.includes('id="sideCtx"'), '缺少团队弹窗/侧栏上下文');
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  assert(app.includes("tabKb')?.classList.toggle('hidden', !can('kb.read'))") || app.includes("kbTab.classList.toggle('hidden', !can('kb.read'))"), '缺少按权限隐藏知识库');
  assert(app.includes('data-act="testproxy"') && app.includes('proxy_type'), '团队面板缺少代理设置表单');
  const scr = fs.readFileSync(path.join(ROOT, 'src/screen.js'), 'utf8');
  assert(scr.includes('【主规则·最高优先级】') && scr.includes('热情接待每一位客户') && scr.includes('不要让客户烦'), '缺少热情接待主规则');
});

// ---------- 真实启动服务端冒烟：登录 / 权限拦截 / 多账号接口 ----------
await add('S1 真实服务端：旧版只填密码可登录；销售账号被拦截知识库/设置/团队/WA；多账号接口可用', async () => {
  const srvData = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa080-srv-'));
  const port = await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const env = { ...process.env, DATA_DIR: srvData, PORT: String(port), HOST: '127.0.0.1', ADMIN_PASSWORD: 'qa080-pass', LLM_API_KEY: '', LLM_BASE_URL: '', LLM_MODEL: '', WA_DISABLED: '1', KB_BACKUP_DISABLE: '1' };
  const child = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', (d) => { logs += d.toString(); });
  child.stderr.on('data', (d) => { logs += d.toString(); });
  const base = `http://127.0.0.1:${port}`;
  const jfetch = async (p, { method = 'GET', body, cookie } = {}) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await r.json(); } catch {}
    return { status: r.status, j, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  try {
    let up = false;
    for (let i = 0; i < 100; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { up = true; break; } } catch {} await sleep(150); }
    assert(up, '测试服务未启动：' + logs.slice(0, 600));

    // 1) 旧版只填密码登录（老板）
    const lr = await jfetch('/api/login', { method: 'POST', body: { password: 'qa080-pass' } });
    assert(lr.status === 200 && lr.j.user?.role === 'owner', `老板登录失败: ${JSON.stringify(lr.j)}`);
    const ownerH = lr.cookie;
    const bs = await jfetch('/api/bootstrap', { cookie: ownerH });
    assert(bs.status === 200 && bs.j.user.role === 'owner' && bs.j.perms.includes('kb.edit') && bs.j.perms.includes('team.manage'), '老板 bootstrap 权限不全');
    assert(Array.isArray(bs.j.waAccounts) && bs.j.waAccounts.some((a) => a.id === 'main'), 'bootstrap 缺少 WhatsApp 账号列表');
    assert(bs.j.waAccounts.every((a) => a.proxy_pass === undefined), 'bootstrap 不应下发代理密码');

    // 2) 老板创建业务员 + 工作空间
    const cu = await jfetch('/api/team/users/create', { method: 'POST', cookie: ownerH, body: { username: 'seller1', display_name: '业务员甲', password: 'seller-pass-1', role: 'sales', workspace_id: 'default' } });
    assert(cu.status === 200 && cu.j.user?.id, `创建业务员失败: ${JSON.stringify(cu.j)}`);
    const cw = await jfetch('/api/workspaces', { method: 'POST', cookie: ownerH, body: { id: 'yiwu', name: '义乌小商品', industry: 'gift' } });
    assert(cw.status === 200 && cw.j.workspace?.id === 'yiwu', '创建工作空间失败');

    // 3) 业务员登录，验证权限分层
    const ls = await jfetch('/api/login', { method: 'POST', body: { username: 'seller1', password: 'seller-pass-1' } });
    assert(ls.status === 200 && ls.j.user?.role === 'sales', '业务员登录失败');
    const sellerH = ls.cookie;
    const sbs = await jfetch('/api/bootstrap', { cookie: sellerH });
    assert(sbs.status === 200 && !sbs.j.perms.includes('kb.read') && !sbs.j.perms.includes('settings.write') && !sbs.j.perms.includes('team.manage') && !sbs.j.perms.includes('funnel.view'), '业务员 bootstrap 权限未收敛');
    assert(Array.isArray(sbs.j.users) && sbs.j.users.length === 0, '业务员不应拿到团队成员列表');
    const deny = [
      ['/api/kb/stats', 'GET'], ['/api/kb/manage', 'GET'], ['/api/settings', 'GET'], ['/api/settings', 'POST'], ['/api/team', 'GET'], ['/api/wa/accounts', 'GET'], ['/api/funnel', 'GET'], ['/api/contacts/export', 'GET'], ['/api/audit', 'GET'], ['/api/workspaces', 'POST'],
    ];
    for (const [p, m] of deny) {
      const r = await jfetch(p, { method: m, cookie: sellerH, body: m === 'POST' ? {} : undefined });
      assert(r.status === 403, `业务员访问 ${m} ${p} 应 403，实际 ${r.status}`);
    }
    const okChat = await jfetch('/api/contacts', { cookie: sellerH });
    assert(okChat.status === 200 && Array.isArray(okChat.j.contacts), '业务员应能读取自己范围内的客户列表');
    assert(okChat.j.stats && okChat.j.stats.total === 0, '业务员不应看到老板工作空间里的客户统计');
    assert((await jfetch('/api/docs', { cookie: sellerH })).status === 200, '业务员应能使用工作台单证');

    // 4) 老板：多账号 + 代理接口
    const na = await jfetch('/api/wa/accounts', { method: 'POST', cookie: ownerH, body: { id: 'bags2', name: '箱包二部', workspace_id: 'default', proxy_type: 'socks5', proxy_host: '127.0.0.1', proxy_port: 65530, proxy_user: 'u', proxy_pass: 'secret' } });
    assert(na.status === 200 && na.j.account?.proxy_type === 'socks5' && !JSON.stringify(na.j).includes('secret'), `创建代理账号失败: ${JSON.stringify(na.j)}`);
    const accList = await jfetch('/api/wa/accounts', { cookie: ownerH });
    assert(accList.j.accounts.some((a) => a.id === 'bags2' && a.has_proxy_pass === true), '账号列表未显示代理配置状态');
    const tp = await jfetch('/api/wa/test-proxy', { method: 'POST', cookie: ownerH, body: { proxy_type: 'socks5', proxy_host: '127.0.0.1', proxy_port: 65530 } });
    assert(tp.status === 200 && tp.j.ok === false, '不可达代理应返回 ok:false');
    const tp2 = await jfetch('/api/wa/test-proxy', { method: 'POST', cookie: ownerH, body: { proxy_type: 'socks5', proxy_host: '', proxy_port: 0 } });
    assert(tp2.status === 200 && tp2.j.ok === false, '空代理地址应返回 ok:false');
    const upd = await jfetch('/api/wa/accounts/bags2', { method: 'PUT', cookie: ownerH, body: { proxy_type: '', proxy_host: '', proxy_port: 0, name: '箱包二部-改' } });
    assert(upd.status === 200 && upd.j.account?.proxy_type === '' && upd.j.account?.name === '箱包二部-改', '更新账号代理失败');
    const del = await jfetch('/api/wa/accounts/bags2', { method: 'DELETE', cookie: ownerH });
    assert(del.status === 200, '删除账号失败');
    const delMain = await jfetch('/api/wa/accounts/main', { method: 'DELETE', cookie: ownerH });
    assert(delMain.status === 400, '不应允许删除 main 账号');

    // 5) 客户分配接口：不存在客户 404
    const as = await jfetch('/api/contacts/none@s.whatsapp.net/assign', { method: 'POST', cookie: ownerH, body: { userId: cu.j.user.id } });
    assert(as.status === 404, `不存在的客户分配应 404，实际 ${as.status}`);
    // 业务员访问分配接口 403
    const as2 = await jfetch('/api/contacts/none@s.whatsapp.net/assign', { method: 'POST', cookie: sellerH, body: { userId: 1 } });
    assert(as2.status === 403, '业务员分配客户应 403');

    // 6) 审计日志：老板能看到登录/建号记录
    const au = await jfetch('/api/audit', { cookie: ownerH });
    assert(au.status === 200 && au.j.items.some((x) => x.action === 'team.create') && au.j.items.some((x) => x.action === 'login'), '审计日志缺少关键操作');

    // 7) 未登录 / 注销
    const u0 = await jfetch('/api/bootstrap');
    assert(u0.status === 401, '未登录应 401');
    const lo = await jfetch('/api/logout', { method: 'POST', cookie: sellerH });
    assert(lo.status === 200, '登出失败');
    const after = await jfetch('/api/bootstrap', { cookie: sellerH });
    assert(after.status === 401, '登出后 token 仍有效（应 401）');
  } finally {
    try { child.kill(); } catch {}
    await sleep(300);
    if (process.platform === 'win32' && child.pid) { try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} }
    try { fs.rmSync(srvData, { recursive: true, force: true }); } catch {}
  }
});

console.log(`\nv0.8.0 回归：${results.length - failed}/${results.length} PASS`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(failed ? 1 : 0);