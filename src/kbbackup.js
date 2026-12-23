// 知识库 GitHub 自动备份：每次知识库更新（网页增删改 / 补充资料与提示词 / 天贸复盘回灌）后，
// 生成按分类拆分的备份并由服务器直接推送到 GitHub 的 kb-backup 分支（Gitee 仅保存项目代码，不再备份知识库）。
// 目录结构：
//   README.md                 中文说明 + 分类清单（分类名 / 分类ID / 条数 / 对应文件）
//   manifest.json             机器可读清单（各库、各分类、文件路径、条数、版本、更新时间）
//   general/sales_playbook.json          通用销售谈判库整库原文件
//   general/categories/<分类>.json       通用库单分类文件（含分类信息 + items 原始条目）
//   industry/<行业>.json                 行业技能库整库原文件
//   industry/categories/<分类>.json      行业库单分类文件
//   notes/kb_notes.md                    知识库「补充知识库资料」原文
//   notes/extra_prompt.md                知识库「补充规则（追加 AI 提示词）」原文
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './config.js';
import * as db from './db.js';
import { getKbManageData, getKbRawFiles, _kbFiles } from './kbmanage.js';
import {readReceptionMethods} from './reception-manage.js';
import {cards,verifiedFaq} from './reception-knowledge.js';

const execFileP = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATUS_FILE = path.join(DATA_DIR, 'kb', '.kb-backup-status.json');
const LEGACY_STATUS_FILE = path.join(DATA_DIR, 'kb', '.gitee-backup-status.json');
const DEFAULT_REPO = path.join(ROOT, 'kb-backup-repo');
const DEFAULT_REMOTE_URL = 'https://github.com/bbhhr123/wsai.git';

function repoDir() { return process.env.KB_BACKUP_REPO_DIR || process.env.KB_GITEE_REPO_DIR || DEFAULT_REPO; }
function branchName() { return process.env.KB_BACKUP_BRANCH || process.env.KB_GITEE_BRANCH || 'kb-backup'; }
// 显式配置远端时（线上 .env 配置 GitHub 地址）每次同步前校正 origin；未配置时沿用仓库现有 origin，便于测试与迁移
function configuredRemoteUrl() { return String(process.env.KB_BACKUP_REPO_URL || process.env.KB_GITEE_REMOTE || '').trim(); }
function kbToken() { return String(process.env.KB_GITHUB_TOKEN || process.env.KB_BACKUP_TOKEN || process.env.GITHUB_TOKEN || '').trim(); }

function bjMinute(ts = Date.now()) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ts));
    const get = (t) => parts.find((p) => p.type === t)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
  } catch { return ''; }
}

const REASON_LABELS = {
  'kb-edit': '网页知识库增删改',
  'kb-notes': '知识库补充资料与提示词更新',
  review: '天贸复盘回灌',
  manual: '手动同步',
  init: '初始化备份',
};

function sameCommit(a, b) {
  const x = String(a || '').trim();
  const y = String(b || '').trim();
  return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x));
}

function readStatus() {
  for (const file of [STATUS_FILE, LEGACY_STATUS_FILE]) {
    try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!s || typeof s !== 'object') continue;
      return {
        ...s,
        // 兼容旧版 Gitee bridge 状态字段（迁移后统一写入新状态文件）
        lastGithubCommit: s.lastGithubCommit || s.lastGiteeCommit || '',
        lastGithubSyncAt: s.lastGithubSyncAt || s.lastGiteeSyncAt || '',
      };
    } catch {}
  }
  return {};
}

function writeStatus(patch) {
  try {
    fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
    const cur = readStatus();
    const next = { ...cur, ...patch };
    const tmp = `${STATUS_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, STATUS_FILE);
  } catch {}
}

export function isKbGiteeBackupEnabled() {
  if (process.env.KB_BACKUP_DISABLE === '1' || process.env.KB_GITEE_DISABLE === '1') return false;
  try { return fs.existsSync(path.join(repoDir(), '.git')); } catch { return false; }
}
export const isKbBackupEnabled = isKbGiteeBackupEnabled;

export function getKbGiteeBackupStatus() {
  const s = readStatus();
  const lastCommit = s.lastCommit || '';
  const lastGithubCommit = s.lastGithubCommit || '';
  return {
    enabled: isKbGiteeBackupEnabled(),
    mode: 'direct',
    provider: 'github',
    branch: branchName(),
    lastAttemptAt: s.lastAttemptAt || '',
    lastSuccessAt: s.lastSuccessAt || '',
    lastCommit,
    lastReason: s.lastReason || '',
    lastError: s.lastError || '',
    lastChanged: !!s.lastChanged,
    lastCategoryFiles: Number(s.lastCategoryFiles || 0),
    lastGithubSyncAt: s.lastGithubSyncAt || '',
    lastGithubCommit,
    pendingGithub: !!lastCommit && !sameCommit(lastGithubCommit, lastCommit),
  };
}
export const getKbBackupStatus = getKbGiteeBackupStatus;

function safeBaseName(id) {
  const s = String(id || 'section').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);
  return s || 'section';
}

function getByPath(obj, parts) {
  let cur = obj;
  for (const p of parts || []) {
    if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, p)) return undefined;
    cur = cur[p];
  }
  return cur;
}

function writeFileAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  try { fs.renameSync(tmp, file); }
  catch { fs.writeFileSync(file, content, 'utf8'); try { fs.unlinkSync(tmp); } catch {} }
}

function sanitizeGitError(e) {
  let msg = String(e?.stderr || e?.message || e || 'GitHub 备份失败');
  const token = kbToken();
  if (token) msg = msg.split(token).join('***');
  return msg
    .replace(/(https?:\/\/)[^\s/@]+@/g, '$1***@')
    .replace(/AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+/gi, 'AUTHORIZATION: basic ***')
    .replace(/\bbasic\s+[A-Za-z0-9+/=]{16,}/gi, 'basic ***')
    .replace(/\s+/g, ' ').trim().slice(0, 300);
}

export function buildBackupFiles(reason) {
  const data = getKbManageData();
  const paths = getKbRawFiles();
  const generalRaw = JSON.parse(fs.readFileSync(paths.general, 'utf8'));
  const industryRaw = JSON.parse(fs.readFileSync(paths.industry, 'utf8'));
  const generatedAt = bjMinute();
  const manifest = {
    schema: 2,
    project: 'wsai',
    provider: 'github',
    branch: branchName(),
    generatedAt,
    reason: reason || 'manual',
    reasonLabel: REASON_LABELS[reason] || reason || '手动同步',
    libraries: [],
  };
  const files = new Map();
  const libs = [
    { key: 'general', info: data.general, raw: generalRaw, rawFile: 'general/sales_playbook.json' },
    { key: 'industry', info: data.industry, raw: industryRaw, rawFile: `industry/${paths.industryKey || 'bags'}.json` },
  ];
  let categoryFiles = 0;
  for (const L of libs) {
    files.set(L.rawFile, JSON.stringify(L.raw, null, 2) + '\n');
    const libEntry = {
      id: L.key,
      name: L.info.name,
      version: L.info.version || '',
      updatedAt: L.info.updatedAt || '',
      count: Number(L.info.count || 0),
      rawFile: L.rawFile,
      categories: [],
    };
    const used = new Set();
    for (const sec of L.info.sections || []) {
      const arr = getByPath(L.raw, sec.path);
      const items = Array.isArray(arr) ? arr : [];
      let base = safeBaseName(sec.id);
      if (used.has(base)) base = `${base}_${crypto.createHash('sha1').update(String(sec.id)).digest('hex').slice(0, 6)}`;
      used.add(base);
      const rel = `${L.key}/categories/${base}.json`;
      const payload = {
        library: L.key,
        libraryName: L.info.name,
        libraryVersion: L.info.version || '',
        libraryUpdatedAt: L.info.updatedAt || '',
        category: { id: sec.id, label: sec.label, path: sec.path, count: items.length },
        exportedAt: new Date().toISOString(),
        items,
      };
      files.set(rel, JSON.stringify(payload, null, 2) + '\n');
      libEntry.categories.push({ id: sec.id, label: sec.label, path: sec.path, count: items.length, file: rel });
      categoryFiles += 1;
    }
    manifest.libraries.push(libEntry);
  }
  // 知识库「补充资料与提示」同样属于知识库内容：网页保存后单独原文备份，便于按文件下载/恢复
  const notesText = String(db.getSetting('kb_notes') || '');
  const extraPrompt = String(db.getSetting('extra_prompt') || '');
  manifest.notes = {
    kbNotes: { label: '补充知识库资料', file: 'notes/kb_notes.md', chars: notesText.length },
    extraPrompt: { label: '补充规则（追加 AI 提示词）', file: 'notes/extra_prompt.md', chars: extraPrompt.length },
  };
  files.set('notes/kb_notes.md', notesText);
  files.set('notes/extra_prompt.md', extraPrompt);
  // 产品库（按行业维护网页/图片推荐资料）一并进入知识库备份
  try {
    const productsFile = _kbFiles?.productsFile;
    if (productsFile && fs.existsSync(productsFile)) {
      const productsRaw = JSON.parse(fs.readFileSync(productsFile, 'utf8'));
      files.set('products/products.json', JSON.stringify(productsRaw, null, 2) + '\n');
    }
  } catch {}
  const specs=fs.readFileSync(process.env.WSAI_RECEPTION_FILE||path.join(ROOT,'data/kb/reception.json'),'utf8');
  const methods=readReceptionMethods();
  const catalog=JSON.parse(specs);
  if(!catalog.specs||!Object.keys(catalog.specs).length)throw Error('商品规格文件为空，已停止本次备份');
  const curated={cards:cards.map(([id,re,text,label,scope,scopeLabel])=>({id,match:re.source,flags:re.flags,text,label,scope,scopeLabel})),policies:verifiedFaq('MOQ sample price deliver payment logo factory catalog',true)};
  const groups=[];
  for(const scope of new Set(curated.cards.map(c=>c.scope))){
    const entries=curated.cards.filter(c=>c.scope===scope);
    const file='reception/methods-'+scope+'.json';
    groups.push({scope,label:entries[0].scopeLabel,count:entries.length,file});
    files.set(file,JSON.stringify(entries,null,2)+'\n');
  }
  files.set('reception/reception.json',specs);
  files.set('reception/reception-methods.json',JSON.stringify(methods,null,2)+'\n');
  files.set('reception/curated.json',JSON.stringify(curated,null,2)+'\n');
  manifest.reception={version:catalog.version,products:Object.keys(catalog.specs).length,methods:curated.cards.length,groups,policies:curated.policies.length,
    files:[...files].filter(([k])=>k.startsWith('reception/')).map(([file,data])=>({file,sha256:crypto.createHash('sha256').update(data).digest('hex')}))};
  files.set('manifest.json', JSON.stringify(manifest, null, 2) + '\n');

  // 中文 README：分类备注 + 下载方式
  const lines = [];
  lines.push('# wsai 知识库自动备份（GitHub 专用分支）');
  lines.push('接待知识位于 reception 目录，包含商品规格、销售方法草稿及核准历史、精选基础方法与政策快照。通用与行业基础方法按 methods- 文件分别保存。草稿及核准记录以 reception-methods.json 为准。恢复基础方法时应配合同版本的项目代码，文件校验值见 manifest.json。');
  lines.push('');
  lines.push(`- 最近备份时间（北京时间）：${generatedAt}`);
  lines.push(`- 本次触发原因：${manifest.reasonLabel}`);
  lines.push(`- 备份位置：GitHub 仓库 \`bbhhr123/wsai\` 的 \`${branchName()}\` 分支（与代码分支分开，互不干扰）`);
  lines.push('- 自动备份规则：知识库每次在网页端新增 / 修改 / 删除、保存「补充资料与提示词」，或「天贸复盘」回灌新规则后，服务器自动重新生成本目录并直接推送到 GitHub；每次提交都保留历史版本。');
  lines.push('- 项目代码仓库每次发布同步双备份到 Gitee 与 GitHub（同一版本号、同一标签、同一更新说明）；知识库只备份到 GitHub。');
  lines.push('- 目录说明：');
  lines.push('  - `manifest.json`：机器可读清单（库、分类名称、分类 ID、条数、文件路径、版本、更新时间、备注字数）');
  lines.push('  - `general/sales_playbook.json`：通用销售谈判库整库原文件');
  lines.push('  - `general/categories/`：通用销售谈判库按分类拆分的文件');
  lines.push(`  - \`industry/${paths.industryKey || 'bags'}.json\`：行业技能库整库原文件`);
  lines.push('  - `industry/categories/`：行业技能库按分类拆分的文件');
  lines.push('  - `notes/kb_notes.md`：知识库「补充知识库资料」原文');
  lines.push('  - `notes/extra_prompt.md`：知识库「补充规则（追加 AI 提示词）」原文');
  lines.push('  - `products/products.json`：产品库（按行业维护的网页推荐与图片推荐资料）');
  lines.push('');
  lines.push('## 分类清单与下载');
  for (const L of manifest.libraries) {
    lines.push('');
    lines.push(`### ${L.name}`);
    lines.push('');
    lines.push(`- 版本：${L.version || '-'}`);
    lines.push(`- 更新时间（北京时间）：${L.updatedAt || '-'}`);
    lines.push(`- 条目总数：${L.count} 条（${L.categories.length} 个分类）`);
    lines.push(`- 整库文件：[${L.rawFile}](${L.rawFile})`);
    lines.push('');
    lines.push('| 分类 | 分类 ID | 条数 | 分类文件（可单独下载） |');
    lines.push('| --- | --- | ---: | --- |');
    for (const c of L.categories) {
      const label = String(c.label || c.id).replace(/\|/g, '\\|');
      lines.push(`| ${label} | \`${c.id}\` | ${c.count} | [${c.file}](${c.file}) |`);
    }
  }
  lines.push('');
  lines.push('### 补充资料与提示（纯文本原文）');
  lines.push('');
  lines.push('| 内容 | 文件（可单独下载） | 字数 |');
  lines.push('| --- | --- | ---: |');
  lines.push(`| 补充知识库资料 | [${manifest.notes.kbNotes.file}](${manifest.notes.kbNotes.file}) | ${manifest.notes.kbNotes.chars} |`);
  lines.push(`| 补充规则（追加 AI 提示词） | [${manifest.notes.extraPrompt.file}](${manifest.notes.extraPrompt.file}) | ${manifest.notes.extraPrompt.chars} |`);
  lines.push('');
  lines.push('## 如何按分类下载');
  lines.push('');
  lines.push(`1. 在 GitHub 打开仓库 \`bbhhr123/wsai\`，切到 \`${branchName()}\` 分支，按上表进入对应文件点击「Raw / Download」。`);
  lines.push('2. 登录 wsai 网页后台 →「知识库」选项卡 → 选中分类 → 点「导出本分类」；点「导出整库」可下载整个通用库或行业库。');
  lines.push('3. 分类 JSON 结构：`{ library, libraryName, category:{ id, label, path, count }, exportedAt, items:[...原始条目] }`。');
  lines.push('');
  files.set('README.md', lines.join('\n'));
  return { files, manifest, generatedAt, categoryFiles };
}

function gitEnv(extra = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extra };
  const token = kbToken();
  if (token) {
    // 通过进程环境注入 GitHub HTTP 认证头，不写入 git config / 命令行参数 / 日志
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    const n = Number(env.GIT_CONFIG_COUNT || 0) || 0;
    env.GIT_CONFIG_COUNT = String(n + 1);
    env[`GIT_CONFIG_KEY_${n}`] = 'http.https://github.com/.extraheader';
    env[`GIT_CONFIG_VALUE_${n}`] = `AUTHORIZATION: basic ${basic}`;
  }
  return env;
}

async function git(args, timeout = 60000) {
  const authorName = process.env.KB_GIT_AUTHOR_NAME || 'wsai-kb-backup';
  const authorEmail = process.env.KB_GIT_AUTHOR_EMAIL || 'wsai-kb-backup@local';
  const { stdout } = await execFileP('git', args, {
    cwd: repoDir(),
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    env: gitEnv({
      GIT_AUTHOR_NAME: authorName,
      GIT_AUTHOR_EMAIL: authorEmail,
      GIT_COMMITTER_NAME: authorName,
      GIT_COMMITTER_EMAIL: authorEmail,
    }),
  });
  return String(stdout || '').trim();
}

async function ensureRemote() {
  let current = '';
  try { current = await git(['remote', 'get-url', 'origin']); } catch {}
  const want = configuredRemoteUrl();
  if (want) {
    if (!current) await git(['remote', 'add', 'origin', want]);
    else if (current !== want) await git(['remote', 'set-url', 'origin', want]);
  } else if (!current) {
    await git(['remote', 'add', 'origin', DEFAULT_REMOTE_URL]);
  }
}

/** 立即同步一次（串行队列保证不并发写同一 git 工作区）；失败只记录状态，不抛出 */
export async function syncKbBackupNow(reason = 'manual') {
  const attemptAt = bjMinute();
  if (!isKbBackupEnabled()) {
    const status = getKbBackupStatus();
    return { ok: true, enabled: false, skipped: true, ...status };
  }
  writeStatus({ lastAttemptAt: attemptAt, lastReason: reason, lastError: '' });
  let head = '';
  try {
    const dir = repoDir();
    const built = buildBackupFiles(reason);
    // 每次整目录重建 general/industry，避免换行业（WSAI_INDUSTRY）或分类改名后残留旧行业/旧分类文件
    for (const sub of ['general', 'industry', 'products']) { try { fs.rmSync(path.join(dir, sub), { recursive: true, force: true }); } catch {} }
    for (const [rel, content] of built.files) writeFileAtomic(path.join(dir, rel), content);

    await git(['add', '-A', '--', 'README.md', 'manifest.json', 'general', 'industry', 'notes', 'reception', 'products']);
    const por = await git(['status', '--porcelain']);
    let changed = false;
    if (por) {
      const msg = `kb: 知识库自动备份 ${built.generatedAt}（${REASON_LABELS[reason] || reason || '手动同步'}）`;
      await git(['commit', '--no-gpg-sign', '-m', msg]);
      changed = true;
    }
    try { head = await git(['rev-parse', '--short=12', 'HEAD']); } catch { try { head = await git(['rev-parse', '--short', 'HEAD']); } catch {} }
    if (head) writeStatus({ lastCommit: head, lastReason: reason, lastChanged: changed, lastCategoryFiles: built.categoryFiles });

    await ensureRemote();
    // 即使本次文件无变化，也尝试推送（覆盖“上次提交成功但推送失败”的重试场景）
    await git(['push', 'origin', `HEAD:refs/heads/${branchName()}`], 90000);
    const now = bjMinute();
    const status = {
      lastSuccessAt: now, lastCommit: head, lastGithubCommit: head, lastGithubSyncAt: now,
      lastReason: reason, lastError: '', lastChanged: changed, lastCategoryFiles: built.categoryFiles,
    };
    writeStatus(status);
    return { ok: true, enabled: true, changed, ...status, ...getKbBackupStatus() };
  } catch (e) {
    const msg = sanitizeGitError(e);
    writeStatus({ lastError: msg, lastReason: reason, ...(head ? { lastCommit: head } : {}) });
    try { console.warn('[kb-backup] GitHub 备份失败:', msg); } catch {}
    return { ok: false, enabled: true, error: msg, ...getKbBackupStatus() };
  }
}

let backupQueue = Promise.resolve();
/** 串行排队：每次调用对应一次备份；连续修改时后一次会读到最新知识库，确保最终状态一定落备份 */
export function scheduleKbBackup(reason = 'kb-edit') {
  if (!isKbBackupEnabled()) return Promise.resolve({ ok: true, enabled: false, skipped: true });
  const job = backupQueue.then(() => syncKbBackupNow(reason), () => syncKbBackupNow(reason));
  backupQueue = job.catch(() => {});
  return job;
}
// 兼容旧调用名
export const scheduleKbGiteeBackup = scheduleKbBackup;
