// 知识库 Gitee 自动备份：每次知识库更新（网页增删改 / 复盘回灌）后，生成按分类拆分的备份并推送到 Gitee 的 kb-backup 分支
// 目录结构：
//   README.md                 中文说明 + 分类清单（分类名 / 分类ID / 条数 / 对应文件）
//   manifest.json             机器可读清单（各库、各分类、文件路径、条数、版本、更新时间）
//   general/sales_playbook.json          通用销售谈判库整库原文件
//   general/categories/<分类>.json       通用库单分类文件（含分类信息 + items 原始条目）
//   industry/<行业>.json                 行业技能库整库原文件
//   industry/categories/<分类>.json      行业库单分类文件
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './config.js';
import * as db from './db.js';
import { getKbManageData, getKbRawFiles } from './kbmanage.js';

const execFileP = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATUS_FILE = path.join(DATA_DIR, 'kb', '.gitee-backup-status.json');
const DEFAULT_REPO = path.join(ROOT, 'kb-backup-repo');

function repoDir() { return process.env.KB_GITEE_REPO_DIR || DEFAULT_REPO; }
function branchName() { return process.env.KB_GITEE_BRANCH || 'kb-backup'; }
// 服务器无法直连 Gitee 时用 bridge 模式：服务器只在本机 git 生成分类备份提交，由本机同步助手推送 Gitee 的 kb-backup 分支
function pushMode() { return process.env.KB_GITEE_PUSH_MODE === 'bridge' ? 'bridge' : 'direct'; }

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

function readStatus() {
  try {
    const s = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
    return s && typeof s === 'object' ? s : {};
  } catch { return {}; }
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
  if (process.env.KB_GITEE_DISABLE === '1') return false;
  try { return fs.existsSync(path.join(repoDir(), '.git')); } catch { return false; }
}

export function getKbGiteeBackupStatus() {
  const s = readStatus();
  const mode = pushMode();
  const lastCommit = s.lastCommit || '';
  const lastGiteeCommit = s.lastGiteeCommit || '';
  return {
    enabled: isKbGiteeBackupEnabled(),
    mode,
    branch: branchName(),
    lastAttemptAt: s.lastAttemptAt || '',
    lastSuccessAt: s.lastSuccessAt || '',
    lastCommit,
    lastReason: s.lastReason || '',
    lastError: s.lastError || '',
    lastChanged: !!s.lastChanged,
    lastCategoryFiles: Number(s.lastCategoryFiles || 0),
    lastGiteeSyncAt: s.lastGiteeSyncAt || '',
    lastGiteeCommit,
    pendingGitee: mode === 'bridge' && !!lastCommit
      && !(lastGiteeCommit && (lastGiteeCommit === lastCommit || lastCommit.startsWith(lastGiteeCommit) || lastGiteeCommit.startsWith(lastCommit))),
  };
}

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

function buildBackupFiles(reason) {
  const data = getKbManageData();
  const paths = getKbRawFiles();
  const generalRaw = JSON.parse(fs.readFileSync(paths.general, 'utf8'));
  const industryRaw = JSON.parse(fs.readFileSync(paths.industry, 'utf8'));
  const generatedAt = bjMinute();
  const manifest = {
    schema: 1,
    project: 'wsai',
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
  files.set('manifest.json', JSON.stringify(manifest, null, 2) + '\n');

  // 中文 README：分类备注 + 下载方式
  const lines = [];
  lines.push('# wsai 知识库自动备份（Gitee 专用分支）');
  lines.push('');
  lines.push(`- 最近备份时间（北京时间）：${generatedAt}`);
  lines.push(`- 本次触发原因：${manifest.reasonLabel}`);
  lines.push(`- 备份分支：\`${branchName()}\`（与代码分支分开，互不干扰）`);
  lines.push('- 自动备份规则：知识库每次在网页端新增 / 修改 / 删除、保存「补充资料与提示词」，或「天贸复盘」回灌新规则后，系统自动重新生成本目录并提交推送到 Gitee；每次提交都保留历史版本。');
  lines.push('- 目录说明：');
  lines.push('  - `manifest.json`：机器可读清单（库、分类名称、分类 ID、条数、文件路径、版本、更新时间、备注字数）');
  lines.push('  - `general/sales_playbook.json`：通用销售谈判库整库原文件');
  lines.push('  - `general/categories/`：通用销售谈判库按分类拆分的文件');
  lines.push(`  - \`industry/${paths.industryKey || 'bags'}.json\`：行业技能库整库原文件`);
  lines.push('  - `industry/categories/`：行业技能库按分类拆分的文件');
  lines.push('  - `notes/kb_notes.md`：知识库「补充知识库资料」原文');
  lines.push('  - `notes/extra_prompt.md`：知识库「补充规则（追加 AI 提示词）」原文');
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
  lines.push('1. 在 Gitee 打开本仓库，切到 `kb-backup` 分支，按上表进入对应文件点击「原始数据 / 下载」。');
  lines.push('2. 登录 wsai 网页后台 →「知识库」选项卡 → 选中分类 → 点「导出本分类」；点「导出整库」可下载整个通用库或行业库。');
  lines.push('3. 分类 JSON 结构：`{ library, libraryName, category:{ id, label, path, count }, exportedAt, items:[...原始条目] }`。');
  lines.push('');
  files.set('README.md', lines.join('\n'));
  return { files, manifest, generatedAt, categoryFiles };
}

async function git(args, timeout = 60000) {
  const authorName = process.env.KB_GIT_AUTHOR_NAME || 'wsai-kb-backup';
  const authorEmail = process.env.KB_GIT_AUTHOR_EMAIL || 'wsai-kb-backup@local';
  const { stdout } = await execFileP('git', args, {
    cwd: repoDir(),
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: authorName,
      GIT_AUTHOR_EMAIL: authorEmail,
      GIT_COMMITTER_NAME: authorName,
      GIT_COMMITTER_EMAIL: authorEmail,
    },
  });
  return String(stdout || '').trim();
}

/** 立即同步一次（串行队列保证不并发写同一 git 工作区）；失败只记录状态，不抛出 */
export async function syncKbBackupNow(reason = 'manual') {
  const attemptAt = bjMinute();
  if (!isKbGiteeBackupEnabled()) {
    const status = getKbGiteeBackupStatus();
    return { ok: true, enabled: false, skipped: true, ...status };
  }
  writeStatus({ lastAttemptAt: attemptAt, lastReason: reason, lastError: '' });
  try {
    const dir = repoDir();
    const built = buildBackupFiles(reason);
    // 每次整目录重建 general/industry，避免换行业（WSAI_INDUSTRY）或分类改名后残留旧行业/旧分类文件
    for (const sub of ['general', 'industry']) { try { fs.rmSync(path.join(dir, sub), { recursive: true, force: true }); } catch {} }
    for (const [rel, content] of built.files) writeFileAtomic(path.join(dir, rel), content);

    await git(['add', '-A', '--', 'README.md', 'manifest.json', 'general', 'industry', 'notes']);
    const por = await git(['status', '--porcelain']);
    let changed = false;
    if (por) {
      const msg = `kb: 知识库自动备份 ${built.generatedAt}（${REASON_LABELS[reason] || reason || '手动同步'}）`;
      await git(['commit', '--no-gpg-sign', '-m', msg]);
      changed = true;
    }
    let head = '';
    try { head = await git(['rev-parse', '--short', 'HEAD']); } catch {}
    const mode = pushMode();
    if (mode === 'direct') {
      // 即使本次文件无变化，也尝试推送（覆盖“上次提交成功但推送失败”的重试场景）
      await git(['push', 'origin', `HEAD:refs/heads/${branchName()}`], 90000);
    }
    // bridge 模式：本地提交已完成，Gitee 同步由桌面助手拉取 kb-backup 分支完成，这里不阻塞、不报错
    const status = {
      lastSuccessAt: bjMinute(), lastCommit: head, lastReason: reason, lastError: '',
      lastChanged: changed, lastCategoryFiles: built.categoryFiles,
    };
    writeStatus(status);
    return { ok: true, enabled: true, changed, ...status, ...getKbGiteeBackupStatus() };
  } catch (e) {
    const msg = String(e?.stderr || e?.message || e || 'Gitee 备份失败')
      .replace(/(https?:\/\/)[^\s/@]+@/g, '$1***@')
      .replace(/\s+/g, ' ').trim().slice(0, 300);
    writeStatus({ lastError: msg, lastReason: reason });
    try { console.warn('[kb-backup] Gitee 备份失败:', msg); } catch {}
    return { ok: false, enabled: true, error: msg, ...getKbGiteeBackupStatus() };
  }
}

/** 桌面同步助手把某个提交推送到 Gitee 后回写同步状态（服务器状态文件） */
export function markKbGiteePushed(commit) {
  const sha = String(commit || '').trim().slice(0, 12);
  if (!sha) throw new Error('缺少提交号');
  writeStatus({ lastGiteeCommit: sha, lastGiteeSyncAt: bjMinute(), lastError: '' });
  return getKbGiteeBackupStatus();
}

let backupQueue = Promise.resolve();
/** 串行排队：每次调用对应一次备份；连续修改时后一次会读到最新知识库，确保最终状态一定落备份 */
export function scheduleKbGiteeBackup(reason = 'kb-edit') {
  if (!isKbGiteeBackupEnabled()) return Promise.resolve({ ok: true, enabled: false, skipped: true });
  const job = backupQueue.then(() => syncKbBackupNow(reason), () => syncKbBackupNow(reason));
  backupQueue = job.catch(() => {});
  return job;
}