// v0.7.30 QA：我方气泡立即翻译修复、消息菜单复制译文/原文、输入框占位适配、Esc 关闭弹窗、
// 知识库每次更新自动备份 Gitee（专用 kb-backup 分支，按分类拆分 + manifest + README）、网页按分类/整库导出
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync, execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa730-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, ...(detail ? { detail: String(detail) } : {}) }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? ' :: ' + detail : '')); };

// 0) 静态 & 语法：全部 JS --check、静态资源 v40、关键修复存在、旧的“人工出站不翻译”排除逻辑已移除
try {
  const jsFiles = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => 'src/' + f);
  jsFiles.push('public/app.js', 'scripts/review-chats.mjs', 'scripts/kb-backup.mjs');
  let bad = [];
  for (const f of jsFiles) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    if (r.status !== 0) bad.push(f);
  }
  const html = read('public/index.html');
  const app = read('public/app.js');
  const pipe = read('src/pipeline.js');
  const srv = read('src/server.js');
  const ok = bad.length === 0
    && html.includes('/app.js?v=43') && html.includes('/style.css?v=43')
    && html.includes('id="btnKbDownload"') && html.includes('id="btnKbDownloadLib"')
    && html.includes('id="chatBadge"') && html.includes('class="grade-pick"') && app.includes('setContactGrade') && app.includes('grade_manual') && app.includes('gradeOptionsHtml') && app.includes('id="infoGradeSelect"') && app.includes('id="pmGrade"') && srv.includes('grade_manual = grade ? 1 : 0') && read('src/screen.js').includes('manualGrade || aiGrade')
    && app.includes('function msgHasMeaningfulTranslation') && app.includes('function msgCanTranslate')
    && app.includes('msgLooksAlreadyZh') && app.includes('markMsgNoTranslate') && app.includes('noTranslate')
    && app.includes('refreshKbBackupStatusSoon') && app.includes('复制译文（客户语言）')
    && app.includes('manualTranslated') && app.includes("['copy_alt'") && app.includes('复制译文（中文）')
    && app.includes("e.key !== 'Escape'") && app.includes('输入中文自动翻译发送')
    && !app.includes("!(m.dir === 'out' && m.sender === 'human') && !m.translated")
    && !app.includes('!m.translated && !isHumanOut')
    && pipe.includes('manualTranslated = 1') && pipe.includes("manual: m.dir === 'out'")
    && pipe.includes('noNeed: true') && pipe.includes('cachedMeta.noTranslate')
    && !pipe.includes("if (m.dir === 'out' && m.sender === 'human') return { translated")
    && srv.includes("app.get('/api/kb/manage/download'") && srv.includes("scheduleKbBackup('kb-edit')")
    && srv.includes("scheduleKbBackup('kb-notes')")
    && read('src/kbbackup.js').includes("notes/kb_notes.md") && read('src/kbbackup.js').includes("notes/extra_prompt.md");
  check('语法检查 + v40 静态资源 + 气泡翻译/同语言无需翻译/复制译文标签/占位/Esc/知识库下载与备份接入', ok, `bad=${bad.join(',')}`);
} catch (e) { check('语法检查 + v37 静态资源 + 关键修复存在', false, e.message); }

// 准备临时知识库与 DB 环境
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.LLM_API_KEY = 'qa730-key-00000000000000000000000000';
process.env.WSAI_INDUSTRY = 'bags';
const pbFile = path.join(tmp, 'sales_playbook.json');
const indFile = path.join(tmp, 'bags.json');
fs.copyFileSync(path.join(ROOT, 'data/kb/sales_playbook.json'), pbFile);
fs.copyFileSync(path.join(ROOT, 'data/kb/industry/bags.json'), indFile);
process.env.WSAI_PLAYBOOK_FILE = pbFile;
process.env.WSAI_INDUSTRY_FILE = indFile;

// 本地裸仓库模拟 Gitee kb-backup 分支
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
const remote = path.join(tmp, 'remote.git');
const repo = path.join(tmp, 'kb-backup-repo');
git(tmp, ['init', '--bare', remote]);
git(tmp, ['clone', remote, repo]);
git(repo, ['checkout', '-b', 'kb-backup']);
git(repo, ['config', 'user.name', 'qa730']); git(repo, ['config', 'user.email', 'qa730@local']);
fs.writeFileSync(path.join(repo, '.keep'), 'kb-backup\n');
git(repo, ['add', '.keep']); git(repo, ['commit', '-m', 'init']); git(repo, ['push', '-u', 'origin', 'kb-backup']);
process.env.KB_GITEE_REPO_DIR = repo;
process.env.KB_GITEE_BRANCH = 'kb-backup';

const kbmanage = await import(modUrl('src/kbmanage.js'));
const kbbackup = await import(modUrl('src/kbbackup.js'));
const db = await import(modUrl('src/db.js'));

// 1) 我方气泡「立即翻译」后端：mock 翻译模型返回，覆盖自动翻译缓存 / 直发中文 / 直发英文 / 二次点击缓存 / 客户中文 / 媒体占位
try {
  let fetchCount = 0; let nextReply = '';
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('/chat/completions')) return realFetch(url, init);
    fetchCount += 1;
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: nextReply } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const { translateMessageById } = await import(modUrl('src/pipeline.js'));
  db.setSetting('llm_model_translate', 'zhipu|glm-5.3-flash');
  db.setSetting('llm_model_translate_fallback', '');
  const jid = '923000000001@s.whatsapp.net';
  db.touchContact(jid, 'QA Buyer', ''); db.updateContact(jid, { name: 'QA Buyer', lang: 'en' });
  const now = Date.now();
  const addMsg = (id, fields) => db.addMessage({ id, jid, dir: 'out', sender: 'human', type: 'text', media: '', ts: now, wa_ts: now, ack: 1, ack_ts: now, ...fields });
  addMsg('qa-auto', { text: 'Hello, we can do custom logo.', translated: '你好，我们可以定制logo。', meta: JSON.stringify({ human: 1, translated: 1, srcLang: 'zh', tgtLang: 'en' }) });
  let r = await translateMessageById('qa-auto');
  assert(r.cached === true && fetchCount === 0, 'auto cached');
  addMsg('qa-direct-zh', { text: '请确认数量', translated: '请确认数量', meta: 'orig' });
  nextReply = 'Please confirm the quantity.';
  r = await translateMessageById('qa-direct-zh');
  assert(r.manual === true && r.translated === 'Please confirm the quantity.' && fetchCount === 1, 'direct zh: ' + JSON.stringify(r));
  let row = db.getMessage('qa-direct-zh');
  let mj = JSON.parse(row.meta || '{}');
  assert(row.translated === 'Please confirm the quantity.' && mj.manualTranslated === 1 && mj.human === 1 && mj.orig === 1, 'direct zh db/meta');
  r = await translateMessageById('qa-direct-zh');
  assert(r.cached === true && r.manual === true && fetchCount === 1, 'second click cache');
  addMsg('qa-direct-en', { text: 'Please send your catalog.', translated: 'Please send your catalog.', meta: 'orig' });
  nextReply = '请发送您的产品目录。';
  r = await translateMessageById('qa-direct-en');
  assert(r.manual === true && r.translated === '请发送您的产品目录。' && fetchCount === 2, 'direct en');
  row = db.getMessage('qa-direct-en');
  assert(row.translated === '请发送您的产品目录。' && JSON.parse(row.meta || '{}').manualTranslated === 1, 'direct en db');
  db.addMessage({ id: 'qa-in-zh', jid, dir: 'in', sender: 'customer', type: 'text', text: '你好', translated: '你好', media: '', ts: now + 100, wa_ts: now + 100, meta: '' });
  r = await translateMessageById('qa-in-zh');
  assert(r.cached === true && fetchCount === 2, 'incoming zh cached');
  // 客户本来就发中文、无译文缓存：不报错，返回 noNeed 并落库，按钮不再反复报「无需翻译」
  db.addMessage({ id: 'qa-in-zh2', jid, dir: 'in', sender: 'customer', type: 'text', text: '你好', translated: '', media: '', ts: now + 120, wa_ts: now + 120, meta: '' });
  nextReply = '你好';
  r = await translateMessageById('qa-in-zh2');
  assert(r.noNeed === true && r.translated === '你好' && db.getMessage('qa-in-zh2').translated === '你好', 'incoming same zh noNeed: ' + JSON.stringify(r));
  // 我方直发文本翻译结果与原文相同：持久化 noTranslate，二次点击直接命中缓存不再调模型
  addMsg('qa-direct-same', { text: 'Hello', translated: 'Hello', meta: 'orig' });
  nextReply = 'Hello';
  const beforeSame = fetchCount;
  r = await translateMessageById('qa-direct-same');
  assert(r.noNeed === true && fetchCount === beforeSame + 1 && JSON.parse(db.getMessage('qa-direct-same').meta || '{}').noTranslate === 1, 'out same noNeed: ' + JSON.stringify(r));
  r = await translateMessageById('qa-direct-same');
  assert(r.noNeed === true && r.cached === true && fetchCount === beforeSame + 1, 'out same cached noNeed');
  db.addMessage({ id: 'qa-media', jid, dir: 'out', sender: 'human', type: 'image', text: '[图片]', translated: '', meta: 'orig', media: '', ts: now + 200, wa_ts: now + 200 });
  let rejected = false; try { await translateMessageById('qa-media'); } catch (e) { rejected = /无需翻译/.test(e.message); }
  assert(rejected, 'media reject');
  globalThis.fetch = realFetch;
  check('我方气泡立即翻译后端：直发中文译英文、直发英文译中文、手动译文入库标记、缓存、同语言无需翻译与拦截', true);
} catch (e) { check('我方气泡立即翻译后端', false, e.message); }

// 1b) 联系人合并（LID -> 手机号）：人工锁定等级与人工备注不能被另一条 AI 自动数据覆盖
try {
  db.touchContact('qa-lid-manual@lid', 'QA LID Buyer', '');
  db.updateContact('qa-lid-manual@lid', { grade: 'A', grade_manual: 1, note: '人工备注优先', note_manual: '1', score: 8 });
  db.touchContact('923000000088@s.whatsapp.net', 'QA Phone Buyer', '');
  db.updateContact('923000000088@s.whatsapp.net', { grade: 'C', grade_manual: 0, note: 'AI 自动备注', note_manual: '', score: 3 });
  assert(db.mergeContactJid('qa-lid-manual@lid', '923000000088@s.whatsapp.net') === true, 'merge failed');
  const mc = db.getContact('923000000088@s.whatsapp.net');
  assert(mc && mc.grade === 'A' && mc.grade_manual === 1 && mc.note === '人工备注优先' && String(mc.note_manual) !== '', 'manual grade/note lost in merge: ' + JSON.stringify(mc && { grade: mc.grade, grade_manual: mc.grade_manual, note: mc.note, note_manual: mc.note_manual }));
  check('联系人合并保留人工锁定等级与人工备注（不被 AI 数据覆盖）', true);
} catch (e) { check('联系人合并保留人工等级/备注', false, e.message); }

// 2) 知识库自动备份：初始化 + 每次增/改/删各生成提交并推送到 kb-backup 分支，分类拆分、manifest、README、恢复
try {
  let r = await kbbackup.syncKbBackupNow('init');
  assert(r.ok && r.enabled && r.changed, 'init: ' + JSON.stringify(r));
  let logCount = Number(git(repo, ['rev-list', '--count', 'HEAD']));
  assert(logCount === 2, 'init commit count ' + logCount);
  const add = kbmanage.mutateKb({ library: 'general', section: 'core', action: 'add', text: 'QA730 自动备份规则测试' });
  r = await kbbackup.scheduleKbGiteeBackup('kb-edit');
  assert(r.ok && r.changed, 'add backup: ' + JSON.stringify(r));
  assert(Number(git(repo, ['rev-list', '--count', 'HEAD'])) === 3, 'add commit count');
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'manifest.json'), 'utf8'));
  const gen = manifest.libraries.find((x) => x.id === 'general');
  const ind = manifest.libraries.find((x) => x.id === 'industry');
  const coreCat = gen.categories.find((c) => c.id === 'core');
  assert(manifest.branch === 'kb-backup' && gen.categories.length > 50 && ind.categories.length === 4, 'manifest categories');
  assert(coreCat && coreCat.label === '核心原则' && coreCat.file === 'general/categories/core.json', 'core category meta');
  const coreFile = JSON.parse(fs.readFileSync(path.join(repo, coreCat.file), 'utf8'));
  assert(coreFile.category.id === 'core' && coreFile.category.label === '核心原则' && coreFile.items.some((x) => String(x).includes('QA730 自动备份规则测试')), 'core category file content');
  assert(ind.categories.some((c) => c.id === 'glossary' && c.label.includes('箱包术语') && fs.existsSync(path.join(repo, c.file))), 'industry categories');
  const readme = fs.readFileSync(path.join(repo, 'README.md'), 'utf8');
  assert(readme.includes('分类清单与下载') && readme.includes('核心原则') && readme.includes('箱包术语') && readme.includes('行业技能库') && readme.includes('GitHub'), 'readme categories');
  assert(git(remote, ['log', '--oneline', '--all']).split('\n').filter(Boolean).length === 3, 'remote got commits');
  // 行业库修改同样触发新提交
  const indAdd = kbmanage.mutateKb({ library: 'industry', section: 'glossary', action: 'add', text: 'QA730 箱包术语备份测试' });
  r = await kbbackup.scheduleKbGiteeBackup('kb-edit');
  assert(r.ok && r.changed && Number(git(repo, ['rev-list', '--count', 'HEAD'])) === 4, 'industry add backup');
  const indFileNow = JSON.parse(fs.readFileSync(path.join(repo, 'industry/categories/glossary.json'), 'utf8'));
  assert(indFileNow.items.some((x) => String(x).includes('QA730 箱包术语备份测试')), 'industry category file updated');
  // 删除也触发新提交，且分类文件同步移除
  kbmanage.mutateKb({ library: 'general', section: 'core', action: 'delete', index: add.index, expectHash: add.hash });
  r = await kbbackup.scheduleKbGiteeBackup('kb-edit');
  assert(r.ok && r.changed && Number(git(repo, ['rev-list', '--count', 'HEAD'])) === 5, 'delete backup');
  const coreAfter = JSON.parse(fs.readFileSync(path.join(repo, 'general/categories/core.json'), 'utf8'));
  assert(!coreAfter.items.some((x) => String(x).includes('QA730 自动备份规则测试')), 'deleted item still in backup');
  kbmanage.mutateKb({ library: 'industry', section: 'glossary', action: 'delete', index: indAdd.index });
  r = await kbbackup.scheduleKbGiteeBackup('kb-edit');
  assert(r.ok && r.changed && Number(git(repo, ['rev-list', '--count', 'HEAD'])) === 6, 'industry delete backup');
  const st = kbbackup.getKbGiteeBackupStatus();
  assert(st.enabled && st.lastSuccessAt && st.lastCommit && !st.lastError && st.lastCategoryFiles > 50, 'status');
  check('知识库自动备份：每次新增/删除都生成提交并推送 Gitee 分支，分类文件/README/manifest/状态齐全', true);
} catch (e) { check('知识库自动备份与分类拆分', false, e.message); }

// 3) 导出数据：通用/行业单分类、整库、非法分类
try {
  const g = kbmanage.exportKbDownload('general', 'core');
  const i = kbmanage.exportKbDownload('industry', 'glossary');
  const w = kbmanage.exportKbDownload('general', '');
  const wi = kbmanage.exportKbDownload('industry', '');
  assert(g.filename.includes('核心原则') && g.data.category.id === 'core' && Array.isArray(g.data.items) && g.data.items.length > 0, 'general export');
  assert(i.filename.includes('箱包') && i.data.category.id === 'glossary' && i.data.items.length > 0, 'industry export');
  assert(w.data.version && Array.isArray(w.data.core), 'whole general');
  assert(wi.data.industry === 'bags' && Array.isArray(wi.data.review_rules), 'whole industry');
  let st = 0; try { kbmanage.exportKbDownload('general', 'no_such_section'); } catch (e) { st = e.status || 0; }
  let st2 = 0; try { kbmanage.exportKbDownload('evil', ''); } catch (e) { st2 = e.status || 0; }
  assert(st === 404 && st2 === 0, 'invalid export behavior');
  check('导出数据：通用/行业单分类、整库、非法分类拦截', true);
} catch (e) { check('导出数据：分类/整库', false, e.message); }

// 4) HTTP 集成：独立 DATA_DIR + 独立 kb-backup 仓库，验证下载接口与“网页保存后自动备份并推送”
const sTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa730-srv-'));
const sPb = path.join(sTmp, 'sales_playbook.json');
const sInd = path.join(sTmp, 'bags.json');
fs.copyFileSync(path.join(ROOT, 'data/kb/sales_playbook.json'), sPb);
fs.copyFileSync(path.join(ROOT, 'data/kb/industry/bags.json'), sInd);
const sRemote = path.join(sTmp, 'remote.git');
const sRepo = path.join(sTmp, 'kb-backup-repo');
git(sTmp, ['init', '--bare', sRemote]);
git(sTmp, ['clone', sRemote, sRepo]);
git(sRepo, ['checkout', '-b', 'kb-backup']);
git(sRepo, ['config', 'user.name', 'qa730']); git(sRepo, ['config', 'user.email', 'qa730@local']);
fs.writeFileSync(path.join(sRepo, '.keep'), 'kb-backup\n');
git(sRepo, ['add', '.keep']); git(sRepo, ['commit', '-m', 'init']); git(sRepo, ['push', '-u', 'origin', 'kb-backup']);

const port = 4499;
const server = spawn(process.execPath, ['src/server.js'], {
  cwd: ROOT,
  env: {
    ...process.env, DATA_DIR: sTmp, ADMIN_PASSWORD: 'qa730-pass', WA_DISABLED: '1', PORT: String(port),
    WSAI_INDUSTRY: 'bags', WSAI_PLAYBOOK_FILE: sPb, WSAI_INDUSTRY_FILE: sInd,
    KB_GITEE_REPO_DIR: sRepo, KB_GITEE_BRANCH: 'kb-backup', KB_GITEE_DISABLE: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let slog = ''; server.stdout.on('data', (x) => slog += x); server.stderr.on('data', (x) => slog += x);
const base = `http://127.0.0.1:${port}`;
try {
  let up = false;
  for (let n = 0; n < 80; n++) { try { if ((await fetch(base + '/health')).ok) { up = true; break; } } catch {} await sleep(200); }
  if (!up) throw new Error('server not up: ' + slog.slice(0, 500));
  const unauth1 = await fetch(base + '/api/kb/manage');
  const unauth2 = await fetch(base + '/api/kb/manage/download?library=general&section=core');
  const lr = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'qa730-pass' }) });
  const cookie = (lr.headers.getSetCookie?.()[0] || lr.headers.get('set-cookie') || '').split(';')[0];
  const H = { 'Content-Type': 'application/json', Cookie: cookie };
  const man0 = await (await fetch(base + '/api/kb/manage', { headers: H })).json();
  assert(man0.kbBackup && man0.kbBackup.enabled === true && man0.kbBackup.provider === 'github', 'kbBackup not enabled: ' + JSON.stringify(man0.kbBackup));
  const dl = await fetch(base + '/api/kb/manage/download?library=general&section=core', { headers: H });
  const dlj = await dl.json();
  const dlHead = dl.headers.get('content-disposition') || '';
  const dlInd = await fetch(base + '/api/kb/manage/download?library=industry&section=glossary', { headers: H });
  const dlIndJ = await dlInd.json();
  const dlWhole = await fetch(base + '/api/kb/manage/download?library=general', { headers: H });
  const dlWholeJ = await dlWhole.json();
  const dlBad = await fetch(base + '/api/kb/manage/download?library=general&section=nope', { headers: H });
  const dlBadLib = await fetch(base + '/api/kb/manage/download?library=evil', { headers: H });
  assert(unauth1.status === 401 && unauth2.status === 401, 'download auth not protected: ' + unauth1.status + '/' + unauth2.status);
  assert(dl.status === 200 && dlHead.includes('attachment') && dlHead.includes('filename*=UTF-8') && dlHead.includes(encodeURIComponent('核心原则')) && dlj.category?.id === 'core' && Array.isArray(dlj.items), 'download header/body bad: ' + dlHead);
  assert(dlInd.status === 200 && dlIndJ.category?.id === 'glossary' && dlIndJ.items.length > 0, 'industry download bad');
  assert(dlWhole.status === 200 && dlWholeJ.version && Array.isArray(dlWholeJ.core), 'whole download bad');
  assert(dlBad.status === 404 && dlBadLib.status === 400, 'invalid download codes: ' + dlBad.status + '/' + dlBadLib.status);

  // 网页新增 -> 等待异步 Gitee 备份完成并真正推到远端
  const addRes = await fetch(base + '/api/kb/manage', { method: 'POST', headers: H, body: JSON.stringify({ library: 'general', section: 'core', action: 'add', text: 'QA730 网页保存自动备份' }) });
  const addJson = await addRes.json();
  assert(addRes.status === 200 && addJson.ok && addJson.kbBackupQueued === true, 'add route/queue: ' + JSON.stringify(addJson));
  let pushed1 = false; let lastMan = null;
  for (let n = 0; n < 80; n++) {
    const remoteCount = Number(git(sRemote, ['rev-list', '--count', 'kb-backup']));
    if (remoteCount >= 2) {
      lastMan = JSON.parse(git(sRemote, ['show', 'kb-backup:manifest.json']));
      pushed1 = true; break;
    }
    await sleep(250);
  }
  assert(pushed1 && lastMan && lastMan.libraries.length === 2, 'auto backup not pushed within timeout: ' + slog.slice(-300));
  const remoteCore = JSON.parse(git(sRemote, ['show', 'kb-backup:general/categories/core.json']));
  assert(remoteCore.items.some((x) => String(x).includes('QA730 网页保存自动备份')), 'remote category file missing added item');
  const remoteReadme = git(sRemote, ['show', 'kb-backup:README.md']);
  assert(remoteReadme.includes('核心原则') && remoteReadme.includes('分类清单与下载'), 'remote README missing categories');

  // 网页删除 -> 再产生一次备份提交并推送
  const delRes = await fetch(base + '/api/kb/manage', { method: 'POST', headers: H, body: JSON.stringify({ library: 'general', section: 'core', action: 'delete', index: addJson.index, expectHash: addJson.hash }) });
  const delJson = await delRes.json();
  assert(delRes.status === 200 && delJson.ok && delJson.kbBackupQueued === true, 'delete route/queue');
  let pushed2 = false;
  for (let n = 0; n < 80; n++) {
    if (Number(git(sRemote, ['rev-list', '--count', 'kb-backup'])) >= 3) { pushed2 = true; break; }
    await sleep(250);
  }
  assert(pushed2, 'second update did not create/push backup commit');
  const remoteCore2 = JSON.parse(git(sRemote, ['show', 'kb-backup:general/categories/core.json']));
  assert(!remoteCore2.items.some((x) => String(x).includes('QA730 网页保存自动备份')), 'remote category file still has deleted item');

  // 知识库「补充资料与提示词」保存 -> 同样自动备份 commit（notes 原文 + manifest + README）
  const notesRes = await fetch(base + '/api/settings', { method: 'POST', headers: H, body: JSON.stringify({ kb_notes: 'QA730 补充资料原文', extra_prompt: 'QA730 追加提示词原文' }) });
  const notesJson = await notesRes.json();
  assert(notesRes.status === 200 && notesJson.ok && notesJson.kbBackupQueued === true, 'notes save queue: ' + JSON.stringify(notesJson));
  let pushed3 = false;
  for (let n = 0; n < 80; n++) {
    if (Number(git(sRemote, ['rev-list', '--count', 'kb-backup'])) >= 4) { pushed3 = true; break; }
    await sleep(250);
  }
  assert(pushed3, 'notes save did not create/push backup commit');
  const manNotes = JSON.parse(git(sRemote, ['show', 'kb-backup:manifest.json']));
  assert(manNotes.notes && manNotes.notes.kbNotes.file === 'notes/kb_notes.md' && manNotes.notes.kbNotes.chars === 'QA730 补充资料原文'.length && manNotes.notes.extraPrompt.chars === 'QA730 追加提示词原文'.length, 'manifest notes meta: ' + JSON.stringify(manNotes.notes));
  assert(git(sRemote, ['show', 'kb-backup:notes/kb_notes.md']) === 'QA730 补充资料原文', 'notes kb_notes content');
  assert(git(sRemote, ['show', 'kb-backup:notes/extra_prompt.md']) === 'QA730 追加提示词原文', 'notes extra_prompt content');
  assert(git(sRemote, ['show', 'kb-backup:README.md']).includes('notes/kb_notes.md') && git(sRemote, ['show', 'kb-backup:README.md']).includes('补充资料与提示'), 'README notes list');
  const man1 = await (await fetch(base + '/api/kb/manage', { headers: H })).json();
  assert(man1.kbBackup.lastSuccessAt && man1.kbBackup.lastCommit && man1.kbBackup.lastGithubCommit && !man1.kbBackup.lastError, 'status after http backup bad: ' + JSON.stringify(man1.kbBackup));
  const html = await (await fetch(base + '/')).text();
  assert(html.includes('id="btnKbDownload"') && html.includes('?v=43'), 'html version/download button');

  // 客户等级手动修改 API：A/B/C 人工锁定、未评恢复自动、非法值拦截
  const Database = (await import('better-sqlite3')).default;
  const gdb = new Database(path.join(sTmp, 'wsai.db'));
  const gjid = '923000000099@s.whatsapp.net';
  gdb.prepare(`INSERT OR REPLACE INTO contacts (jid, phone, name, country, lang, grade, grade_manual, status, last_ts, created_ts) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(gjid, '923000000099', 'QA Grade Buyer', 'Pakistan', 'en', '', 0, 'ai', Date.now(), Date.now());
  gdb.close();
  const gr1 = await fetch(base + '/api/contacts/' + encodeURIComponent(gjid) + '/grade', { method: 'POST', headers: H, body: JSON.stringify({ grade: 'A' }) });
  const gr1j = await gr1.json();
  assert(gr1.status === 200 && gr1j.ok && gr1j.contact.grade === 'A' && gr1j.contact.grade_manual === 1, 'manual grade A: ' + JSON.stringify(gr1j));
  const gr2 = await fetch(base + '/api/contacts/' + encodeURIComponent(gjid) + '/grade', { method: 'POST', headers: H, body: JSON.stringify({ grade: 'C' }) });
  const gr2j = await gr2.json();
  assert(gr2.status === 200 && gr2j.contact.grade === 'C' && gr2j.contact.grade_manual === 1, 'manual grade C: ' + JSON.stringify(gr2j));
  const grBad = await fetch(base + '/api/contacts/' + encodeURIComponent(gjid) + '/grade', { method: 'POST', headers: H, body: JSON.stringify({ grade: 'D' }) });
  assert(grBad.status === 400, 'invalid grade status ' + grBad.status);
  const gr3 = await fetch(base + '/api/contacts/' + encodeURIComponent(gjid) + '/grade', { method: 'POST', headers: H, body: JSON.stringify({ grade: '' }) });
  const gr3j = await gr3.json();
  assert(gr3.status === 200 && gr3j.contact.grade === '' && gr3j.contact.grade_manual === 0, 'reset grade: ' + JSON.stringify(gr3j));
  check('HTTP：客户等级手动修改 A/B/C 人工锁定、未评恢复 AI 自动评级、非法值 400', true);
  check('HTTP：下载接口鉴权/中文文件名/分类与整库导出；网页每次保存/删除自动提交并推送 kb-backup 分支', true);
} catch (e) {
  check('HTTP 下载接口与网页保存自动备份', false, e.message + ' | ' + slog.slice(-300));
} finally {
  try { server.kill(); } catch {}
  await sleep(400);
}

// 5) 回归：v0.7.29 与 v0.7.27 QA
try {
  const env = { ...process.env, KB_GITEE_DISABLE: '1' };
  const q29 = spawnSync(process.execPath, ['scripts/qa-v0729.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 180000, env });
  const q27 = spawnSync(process.execPath, ['scripts/qa-v0727.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 180000, env });
  const ok = q29.status === 0 && /allPass=true/.test(q29.stdout || '') && q27.status === 0 && /allPass=true/.test(q27.stdout || '');
  check('既有 QA 回归：v0.7.29（13 项）与 v0.7.27（6 项）全通过', ok, `q29=${q29.status} ${(q29.stdout || '').slice(-160)} | q27=${q27.status} ${(q27.stdout || '').slice(-160)}`);
} catch (e) { check('既有 QA 回归', false, e.message); }

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
try { fs.rmSync(sTmp, { recursive: true, force: true }); } catch {}
const passed = results.filter((x) => x.ok).length;
const allPass = passed === results.length;
console.log(`QA_RESULT checks=${results.length} passed=${passed} allPass=${allPass}`);
try {
  fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'logs', 'qa-v0.7.30.json'), JSON.stringify({ ts: new Date().toISOString(), passed, total: results.length, allPass, results }, null, 2));
} catch {}
process.exit(allPass ? 0 : 1);