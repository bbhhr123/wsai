// 发布双备份：把当前 main 分支与版本标签同时推送到 Gitee(origin) 与 GitHub(github)，并校验两端提交完全一致。
// 同一个 git tag 对象（含相同标签名、版本号与更新说明）推到两端，保证标签与版本一致。
// 用法：node scripts/push-dual.mjs [--tag v0.7.31]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GIT_CANDS = [process.env.WSAI_GIT_BIN, 'D:\\app\\Git\\cmd\\git.exe', 'C:\\Program Files\\Git\\cmd\\git.exe'].filter(Boolean);
const GIT_BIN = GIT_CANDS.find((p) => fs.existsSync(p)) || 'git';

function git(args, opts = {}) {
  return execFileSync(GIT_BIN, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: opts.timeout || 180000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env || {}) },
  }).trim();
}
function fail(msg) {
  console.error('DUAL_PUSH_FAIL: ' + msg);
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const args = process.argv.slice(2);
const ti = args.indexOf('--tag');
const tag = ti >= 0 ? String(args[ti + 1] || '') : `v${pkg.version}`;
if (!/^v\d+\.\d+\.\d+$/.test(tag)) fail(`标签格式不合法: ${tag || '(空)'}`);
if (tag !== `v${pkg.version}`) fail(`标签 ${tag} 与 package.json 版本 v${pkg.version} 不一致`);
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
if (branch !== 'main') fail(`当前分支是 ${branch}，只允许从 main 发布双推`);
const head = git(['rev-parse', 'HEAD']);
let tagCommit = '';
try { tagCommit = git(['rev-list', '-n', '1', tag]); } catch { fail(`本地标签 ${tag} 不存在`); }
if (tagCommit !== head) fail(`标签 ${tag} 指向 ${tagCommit.slice(0, 12)}，与当前 HEAD ${head.slice(0, 12)} 不一致`);
let tagType = '';
try { tagType = git(['cat-file', '-t', tag]); } catch {}
if (tagType !== 'tag') fail(`标签 ${tag} 不是带说明的 annotated tag（请用 git tag -a 创建，确保更新内容随标签保存）`);
const tagMessage = git(['for-each-ref', `refs/tags/${tag}`, '--format=%(contents)']);

const remotes = git(['remote']).split(/\s+/).filter(Boolean);
for (const r of ['origin', 'github']) {
  if (!remotes.includes(r)) fail(`缺少远端 ${r}`);
}
const refs = {};
for (const r of ['origin', 'github']) {
  git(['push', r, 'refs/heads/main:refs/heads/main']);
  git(['push', r, `refs/tags/${tag}:refs/tags/${tag}`]);
}
for (const r of ['origin', 'github']) {
  const mainLine = git(['ls-remote', r, 'refs/heads/main']);
  const tagObjLine = git(['ls-remote', r, `refs/tags/${tag}`]);
  const tagPeeledLine = git(['ls-remote', r, `refs/tags/${tag}^{}`]);
  const mainSha = (mainLine.split(/\s+/)[0] || '').trim();
  const tagObj = (tagObjLine.split(/\s+/)[0] || '').trim();
  const tagPeeled = (tagPeeledLine.split(/\s+/)[0] || '').trim();
  if (mainSha !== head) fail(`${r} 的 main 指向 ${mainSha.slice(0, 12)}，与本地 ${head.slice(0, 12)} 不一致`);
  if (tagPeeled !== head) fail(`${r} 的标签 ${tag} 指向 ${tagPeeled.slice(0, 12)}，与本地 ${head.slice(0, 12)} 不一致`);
  refs[r] = { main: mainSha, tagObject: tagObj, tagCommit: tagPeeled };
}
if (refs.origin.main !== refs.github.main || refs.origin.tagCommit !== refs.github.tagCommit) fail('Gitee 与 GitHub 引用不一致');
if (refs.origin.tagObject !== refs.github.tagObject) fail('Gitee 与 GitHub 标签对象不一致');
console.log(JSON.stringify({
  ok: true, version: pkg.version, tag, commit: head, tagMessage: tagMessage.split(/\r?\n/)[0] || '', remotes: refs,
}, null, 2));