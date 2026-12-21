// v0.7.32 QA：知识库备份改为服务器直连 GitHub（不再经过本机桥接/Gitee），页面文案与接口字段、错误脱敏、旧状态迁移
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-qa731-'));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const modUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, ...(detail ? { detail: String(detail) } : {}) }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? ' :: ' + detail : '')); };
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();

// 1) 静态检查：版本 0.7.32、静态资源 v41、知识库文案为 GitHub、旧桥接已移除
try {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  const html = read('public/index.html');
  const app = read('public/app.js');
  const kb = read('src/kbbackup.js');
  const srv = read('src/server.js');
  const jsFiles = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => 'src/' + f);
  jsFiles.push('public/app.js', 'scripts/review-chats.mjs', 'scripts/kb-backup.mjs', 'scripts/push-dual.mjs', 'scripts/qa-v0731.mjs');
  const bad = [];
  for (const f of jsFiles) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    if (r.status !== 0) bad.push(f);
  }
  const versionOk = /^0\.7\.(?:3[2-9]|[4-9]\d)$/.test(pkg.version);
  const ok = bad.length === 0
    && versionOk && lock.version === pkg.version && lock.packages?.['']?.version === pkg.version
    && pkg.scripts?.['push:dual'] === 'node scripts/push-dual.mjs'
    && html.includes('/app.js?v=41') && html.includes('/style.css?v=41')
    && html.includes('自动备份到 GitHub 的 kb-backup 分支') && !html.includes('自动备份到 Gitee')
    && app.includes("state.kb.data?.kbBackup") && app.includes('kbBackupQueued') && app.includes('lastGithubCommit') && app.includes('GitHub 已同步')
    && !app.includes('自动同步 Gitee') && !app.includes('Gitee 备份')
    && kb.includes("provider: 'github'") && kb.includes("mode: 'direct'") && kb.includes('KB_GITHUB_TOKEN')
    && kb.includes('https://github.com/bbhhr123/wsai.git') && kb.includes('项目代码仓库每次发布同步双备份到 Gitee 与 GitHub')
    && kb.includes('notes/kb_notes.md') && kb.includes('notes/extra_prompt.md')
    && srv.includes('scheduleKbBackup(\'kb-edit\')') && srv.includes('scheduleKbBackup(\'kb-notes\')')
    && srv.includes('kbBackupQueued') && !fs.existsSync(path.join(ROOT, 'scripts/kb-gitee-bridge-sync.mjs'));
  check('v0.7.32 静态检查：版本/资源 v41/ GitHub 文案与字段/旧桥接脚本已移除/脚本语法', ok, `bad=${bad.join(',')}`);
} catch (e) { check('v0.7.32 静态检查', false, e.message); }

// 准备隔离环境与本地裸仓库模拟 GitHub 远端
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.LLM_API_KEY = 'qa731-key-00000000000000000000000000';
process.env.WSAI_INDUSTRY = 'bags';
const pbFile = path.join(tmp, 'sales_playbook.json');
const indFile = path.join(tmp, 'bags.json');
fs.copyFileSync(path.join(ROOT, 'data/kb/sales_playbook.json'), pbFile);
fs.copyFileSync(path.join(ROOT, 'data/kb/industry/bags.json'), indFile);
process.env.WSAI_PLAYBOOK_FILE = pbFile;
process.env.WSAI_INDUSTRY_FILE = indFile;

const remote = path.join(tmp, 'remote.git');
const repo = path.join(tmp, 'kb-backup-repo');
git(tmp, ['init', '--bare', remote]);
git(tmp, ['clone', remote, repo]);
git(repo, ['checkout', '-b', 'kb-backup']);
git(repo, ['config', 'user.name', 'qa731']); git(repo, ['config', 'user.email', 'qa731@local']);
fs.writeFileSync(path.join(repo, '.keep'), 'kb-backup\n');
git(repo, ['add', '.keep']); git(repo, ['commit', '-m', 'init']); git(repo, ['push', '-u', 'origin', 'kb-backup']);
process.env.KB_BACKUP_REPO_DIR = repo;
process.env.KB_BACKUP_BRANCH = 'kb-backup';
delete process.env.KB_BACKUP_REPO_URL;
delete process.env.KB_GITEE_REMOTE;
delete process.env.KB_GITHUB_TOKEN;
delete process.env.KB_BACKUP_TOKEN;
delete process.env.GITHUB_TOKEN;
delete process.env.KB_BACKUP_DISABLE;
delete process.env.KB_GITEE_DISABLE;
delete process.env.KB_GITEE_PUSH_MODE;

const kbmanage = await import(modUrl('src/kbmanage.js'));
const kbbackup = await import(modUrl('src/kbbackup.js'));

// 2) 旧 Gitee 状态文件迁移读取，随后直接推送 GitHub 模拟远端
try {
  fs.mkdirSync(path.join(tmp, 'data', 'kb'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'data', 'kb', '.gitee-backup-status.json'), JSON.stringify({
    lastCommit: 'abc123def456', lastGiteeCommit: 'abc123def4567890', lastGiteeSyncAt: '2026-12-21 04:36', lastGiteePushMode: 'bridge',
  }));
  const legacy = kbbackup.getKbBackupStatus();
  assert(legacy.provider === 'github' && legacy.mode === 'direct' && legacy.lastGithubCommit === 'abc123def4567890' && legacy.lastGithubSyncAt === '2026-12-21 04:36' && legacy.pendingGithub === false, 'legacy migrate: ' + JSON.stringify(legacy));
  let r = await kbbackup.syncKbBackupNow('init');
  assert(r.ok && r.enabled && r.changed && r.provider === 'github' && r.mode === 'direct', 'init direct: ' + JSON.stringify(r));
  const head = git(repo, ['rev-parse', 'HEAD']);
  assert(r.lastCommit === head.slice(0, 12) && r.lastGithubCommit === head.slice(0, 12) && r.lastGithubSyncAt && r.pendingGithub === false && !r.lastError, 'status after init: ' + JSON.stringify(r));
  const remoteHead = git(remote, ['rev-parse', 'refs/heads/kb-backup']);
  assert(remoteHead === head, 'remote head != local');
  const manifest = JSON.parse(git(remote, ['show', 'kb-backup:manifest.json']));
  assert(manifest.provider === 'github' && manifest.libraries.length === 2 && manifest.notes.kbNotes.file === 'notes/kb_notes.md', 'manifest');
  const readme = git(remote, ['show', 'kb-backup:README.md']);
  assert(readme.includes('GitHub 专用分支') && readme.includes('bbhhr123/wsai') && readme.includes('分类清单与下载') && readme.includes('核心原则') && readme.includes('箱包术语') && !readme.includes('Gitee 专用分支'), 'readme');
  assert(fs.existsSync(path.join(tmp, 'data', 'kb', '.kb-backup-status.json')), 'new status file missing');
  check('服务器直连 GitHub：初始化备份直接推送成功、状态字段/README/manifest/旧状态迁移正确', true);
} catch (e) { check('服务器直连 GitHub 备份', false, e.message); }

// 3) 网页增/删知识条目后自动备份直接推送
try {
  const add = kbmanage.mutateKb({ library: 'general', section: 'core', action: 'add', text: 'QA731 直连 GitHub 备份测试' });
  let r = await kbbackup.scheduleKbBackup('kb-edit');
  assert(r.ok && r.changed, 'add backup: ' + JSON.stringify(r));
  const count1 = Number(git(remote, ['rev-list', '--count', 'kb-backup']));
  assert(count1 === 3, 'remote count after add ' + count1);
  const core = JSON.parse(git(remote, ['show', 'kb-backup:general/categories/core.json']));
  assert(core.items.some((x) => String(x).includes('QA731 直连 GitHub 备份测试')), 'added item not in remote category file');
  kbmanage.mutateKb({ library: 'general', section: 'core', action: 'delete', index: add.index, expectHash: add.hash });
  r = await kbbackup.scheduleKbBackup('kb-edit');
  assert(r.ok && r.changed, 'delete backup: ' + JSON.stringify(r));
  const count2 = Number(git(remote, ['rev-list', '--count', 'kb-backup']));
  assert(count2 === 4, 'remote count after delete ' + count2);
  const core2 = JSON.parse(git(remote, ['show', 'kb-backup:general/categories/core.json']));
  assert(!core2.items.some((x) => String(x).includes('QA731 直连 GitHub 备份测试')), 'deleted item still on remote');
  const st = kbbackup.getKbBackupStatus();
  assert(st.ok === undefined && st.enabled === true && st.pendingGithub === false && st.lastGithubCommit === st.lastCommit, 'status after edit: ' + JSON.stringify(st));
  check('知识库增删后自动生成分类备份并直接推送 GitHub、状态实时同步', true);
} catch (e) { check('知识库增删自动直推 GitHub', false, e.message); }

// 4) 推送失败：记录错误但绝不泄露 GitHub token 或 URL 密码；保留上一次远端同步提交并标记 pendingGithub
try {
  const token = 'ghp_FAKE_SECRET_TOKEN_1234567890abcdef';
  process.env.KB_GITHUB_TOKEN = token;
  process.env.KB_BACKUP_REPO_URL = 'https://user:supersecretpass@127.0.0.1:9/nope.git';
  const st0 = kbbackup.getKbBackupStatus();
  const prevGithub = st0.lastGithubCommit;
  kbmanage.mutateKb({ library: 'general', section: 'core', action: 'add', text: 'QA731 失败脱敏测试' });
  const r = await kbbackup.syncKbBackupNow('manual');
  assert(r.ok === false && r.error && r.lastError, 'expected failure: ' + JSON.stringify(r));
  const joined = JSON.stringify(r) + fs.readFileSync(path.join(tmp, 'data', 'kb', '.kb-backup-status.json'), 'utf8');
  assert(!joined.includes(token) && !joined.includes('supersecretpass') && !joined.includes('htpasswd'), 'secret leaked: ' + joined);
  assert(r.pendingGithub === true && r.lastGithubCommit === prevGithub && r.lastCommit && r.lastCommit !== r.lastGithubCommit, 'pending state: ' + JSON.stringify({ p: r.pendingGithub, lg: r.lastGithubCommit, lc: r.lastCommit }));
  check('推送失败只记录脱敏错误、不泄露 token/密码，并标记未同步待重试', true);
} catch (e) { check('推送失败脱敏与状态', false, e.message); }

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
const passed = results.filter((x) => x.ok).length;
const allPass = passed === results.length;
console.log(`QA_RESULT checks=${results.length} passed=${passed} allPass=${allPass}`);
try {
  fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'logs', 'qa-v0.7.32.json'), JSON.stringify({ ts: new Date().toISOString(), passed, total: results.length, allPass, results }, null, 2));
} catch {}
process.exit(allPass ? 0 : 1);