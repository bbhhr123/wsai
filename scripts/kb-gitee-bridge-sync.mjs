// wsai 知识库 Gitee 同步助手（运行在本机）：把服务器 /opt/wsai/kb-backup-repo 的 kb-backup 分支
// 通过 SSH 拉取到本地镜像，再推送到 Gitee 的 kb-backup 分支，并回写服务器同步状态。
// 背景：线上服务器（腾讯云硅谷）直连 Gitee 超时，因此服务器每次知识库更新只做本地 git 分类备份提交，
// 由本机计划任务（每 2 分钟）自动完成 Gitee 推送；本机离线时服务器仍保留完整提交历史，开机后自动补齐。
// 可用环境变量覆盖：WSAI_SSH_KEY / WSAI_SSH_HOST / WSAI_SSH_USER / WSAI_KB_REMOTE_REPO /
//                  WSAI_KB_LOCAL_MIRROR / WSAI_KB_GITEE_REMOTE / WSAI_KB_GITEE_BRANCH
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = os.homedir();
const BASE = path.join(HOME, '.wsai');
const KEY = process.env.WSAI_SSH_KEY || path.join(HOME, '.ssh', 'bbhhr_vps.pem');
const SSH_HOST = process.env.WSAI_SSH_HOST || '240d:c000:f07f:8e00:7818:6140:5cce:0';
const SSH_USER = process.env.WSAI_SSH_USER || 'ubuntu';
const REMOTE_REPO = process.env.WSAI_KB_REMOTE_REPO || '/opt/wsai/kb-backup-repo';
const BRANCH = process.env.WSAI_KB_GITEE_BRANCH || 'kb-backup';
const MIRROR = process.env.WSAI_KB_LOCAL_MIRROR || path.join(BASE, 'kb-gitee-mirror.git');
const GITEE_REMOTE = process.env.WSAI_KB_GITEE_REMOTE || 'https://gitee.com/a-whirlwind-of-joy-and-wonder/wsai.git';
const STATE_FILE = path.join(BASE, 'kb-gitee-bridge-state.json');
const LOG_FILE = path.join(BASE, 'kb-gitee-bridge.log');
const GIT_CANDS = [
  process.env.WSAI_GIT_BIN,
  'D:\\app\\Git\\cmd\\git.exe',
  'C:\\Program Files\\Git\\cmd\\git.exe',
].filter(Boolean);
const GIT_BIN = GIT_CANDS.find((p) => fs.existsSync(p)) || 'git';

function bjNow() {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date());
    const g = (t) => parts.find((p) => p.type === t)?.value || '';
    return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`;
  } catch { return new Date().toISOString(); }
}

function rotateLog() {
  try {
    const st = fs.statSync(LOG_FILE);
    if (st.size > 512 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
  } catch {}
}
function log(msg) {
  try {
    fs.mkdirSync(BASE, { recursive: true });
    rotateLog();
    fs.appendFileSync(LOG_FILE, `[${bjNow()}] ${msg}\n`, 'utf8');
  } catch {}
}
function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) || {}; } catch { return {}; }
}
function writeState(s) {
  try {
    fs.mkdirSync(BASE, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + '\n', 'utf8');
  } catch {}
}
function git(args, opts = {}) {
  return execFileSync(GIT_BIN, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: opts.timeout || 120000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env || {}) },
  }).trim();
}
function sshExec(remoteCmd) {
  return execFileSync('ssh', [
    '-6', '-i', KEY, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ConnectTimeout=15', `${SSH_USER}@${SSH_HOST}`, remoteCmd,
  ], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 45000,
  }).trim();
}

function main() {
  if (!fs.existsSync(KEY)) throw new Error(`SSH 密钥不存在: ${KEY}`);
  fs.mkdirSync(BASE, { recursive: true });
  const gh = path.dirname(MIRROR);
  if (!fs.existsSync(path.join(MIRROR, 'HEAD'))) {
    fs.mkdirSync(MIRROR, { recursive: true });
    git(['init', '--bare', MIRROR]);
    log(`初始化本地镜像仓库 ${MIRROR}`);
  }
  let remotes = '';
  try { remotes = git(['--git-dir', MIRROR, 'remote']); } catch {}
  if (!remotes.split(/\s+/).includes('origin')) git(['--git-dir', MIRROR, 'remote', 'add', 'origin', GITEE_REMOTE]);
  else git(['--git-dir', MIRROR, 'remote', 'set-url', 'origin', GITEE_REMOTE]);

  const sshCmd = `ssh -6 -i "${KEY.replace(/\\/g, '/')}" -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15`;
  const sshUrl = `ssh://${SSH_USER}@[${SSH_HOST}]${REMOTE_REPO}`;
  try {
    git(['--git-dir', MIRROR, 'fetch', '--force', '--no-tags', sshUrl, `refs/heads/${BRANCH}:refs/remotes/server/${BRANCH}`], {
      timeout: 90000, env: { GIT_SSH_COMMAND: sshCmd },
    });
  } catch (e) {
    const em = String(e?.stderr || e?.message || e);
    if (/couldn't find remote ref|not found/i.test(em)) {
      log(`服务器 ${BRANCH} 分支尚未生成，等待服务器完成首次备份提交`);
      return { skipped: 'no_server_branch' };
    }
    throw new Error(`从服务器拉取备份提交失败: ${em.replace(/\s+/g, ' ').slice(0, 200)}`);
  }
  const serverSha = git(['--git-dir', MIRROR, 'rev-parse', `refs/remotes/server/${BRANCH}`]);
  const lsOut = git(['--git-dir', MIRROR, 'ls-remote', 'origin', `refs/heads/${BRANCH}`], { timeout: 60000 });
  const giteeSha = (lsOut.split(/\s+/)[0] || '').trim();
  let pushed = false;
  if (giteeSha !== serverSha) {
    git(['--git-dir', MIRROR, 'push', 'origin', `refs/remotes/server/${BRANCH}:refs/heads/${BRANCH}`], { timeout: 120000 });
    pushed = true;
    log(`已推送 kb-backup -> Gitee: ${serverSha.slice(0, 10)}（${pushed ? 'new' : ''}）`);
  }
  const state = readState();
  const needMark = pushed || state.lastMarkedSha !== serverSha;
  if (needMark) {
    const out = sshExec(`cd /opt/wsai && node scripts/kb-backup.mjs --mark-pushed ${serverSha.slice(0, 10)}`);
    let st = null;
    try { st = JSON.parse(out.slice(out.indexOf('{'))); } catch {}
    if (!st || !st.lastGiteeCommit) throw new Error('回写服务器同步状态失败: ' + out.slice(0, 180));
    const newState = { ...state, lastMarkedSha: serverSha, lastMarkedAt: bjNow() };
    writeState(newState);
    log(`Gitee 同步完成并回写线上状态: ${serverSha.slice(0, 10)} @ ${st.lastGiteeSyncAt || bjNow()}`);
  }
  return { serverSha, giteeSha, pushed, marked: needMark };
}

try {
  const r = main();
  if (r && r.skipped) process.exit(0);
  process.exit(0);
} catch (e) {
  log(`同步失败: ${String(e?.stderr || e?.message || e).replace(/\s+/g, ' ').slice(0, 400)}`);
  process.exit(1);
}