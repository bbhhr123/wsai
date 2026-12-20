// MainAgent 对话复盘 CLI（暗语：天贸复盘）
// 复盘由 MainAgent（我本人）读取聊天记录并分析，不调用任何站内 LLM / GLM。
// 用法（在项目根目录）：
//   node scripts/review-chats.mjs --status                       查看归档/待复盘/规则统计
//   node scripts/review-chats.mjs [--limit 200]                  归档未保存聊天记录（默认动作，只归档）
//   node scripts/review-chats.mjs --collect-only --limit 200     仅归档未保存聊天记录
//   node scripts/review-chats.mjs --list-pending 3 [--no-collect] 先归档再输出待复盘会话文本（给 MainAgent 阅读）
//   node scripts/review-chats.mjs --apply-review review.json     导入 MainAgent 写的规则（通用→sales_playbook.json；行业→industry/<行业>.json）
//   node scripts/review-chats.mjs --clean-rules                  清洗两库旧规则（过滤越权/去重）
//   node scripts/review-chats.mjs --purge-rules                  清空两库旧规则（清除旧站内模型规则时用）
import fs from 'node:fs';
import path from 'node:path';
import {
  collectUnsavedChats,
  getPendingReviewTranscripts,
  applyAgentReview,
  cleanReviewRules,
  getReviewStatus,
} from '../src/review.js';
import { scheduleKbGiteeBackup } from '../src/kbbackup.js';

const args = process.argv.slice(2);
function optValue(name, def) {
  const i = args.indexOf(name);
  if (i < 0) return def;
  const raw = args[i + 1];
  if (raw == null || raw.startsWith('--')) return def;
  return raw;
}
const numArg = (name, def) => {
  const n = Number(optValue(name, def));
  return Number.isFinite(n) && n > 0 ? n : def;
};
const has = (name) => args.includes(name);
const out = (obj, code = 0) => { console.log(JSON.stringify(obj, null, 2)); process.exit(code); };

if (has('--status')) out(getReviewStatus(), 0);

const applyIdx = args.indexOf('--apply-review');
if (applyIdx >= 0) {
  const file = args[applyIdx + 1];
  if (!file || file.startsWith('--')) {
    console.error(JSON.stringify({ ok: false, error: '--apply-review 需要 JSON 文件路径' }, null, 2));
    process.exit(1);
  }
  try {
    const abs = path.resolve(process.cwd(), file);
    const payload = JSON.parse(fs.readFileSync(abs, 'utf8'));
    const reviewer = String(optValue('--reviewer', 'MainAgent') || 'MainAgent').slice(0, 40);
    const res = applyAgentReview(payload, { reviewer });
    const gb = await scheduleKbGiteeBackup('review');
    out({ ...res, giteeBackup: gb }, 0);
  } catch (e) {
    out({ ok: false, error: (e && e.message) || String(e) }, 1);
  }
}

if (has('--clean-rules') || has('--purge-rules')) {
  const res = cleanReviewRules({ all: has('--purge-rules'), reviewer: String(optValue('--reviewer', 'MainAgent') || 'MainAgent').slice(0, 40) });
  const gb = await scheduleKbGiteeBackup('review');
  out({ ...res, giteeBackup: gb }, 0);
}

const wantCollectOnly = has('--collect-only');
const listIdx = args.indexOf('--list-pending');
const wantListPending = listIdx >= 0;
const explicitNoCollect = has('--no-collect');
const explicitAction = wantCollectOnly || wantListPending || has('--collect');
const limit = numArg('--limit', 200);

let collected = null;
if (!explicitNoCollect && (wantCollectOnly || wantListPending || !explicitAction)) {
  collected = collectUnsavedChats({ limit });
} else if (wantCollectOnly && explicitNoCollect) {
  collected = { collected: 0, saved: [], hasMoreUnsaved: false, remainingAfterCollect: 0 };
}

if (wantListPending) {
  const limitPending = numArg('--list-pending', 3);
  const maxChars = numArg('--max-chars', 4200);
  const pending = getPendingReviewTranscripts({ limit: limitPending, maxChars });
  const status = getReviewStatus();
  out({ ok: true, collected, pending, status }, 0);
}

try {
  const status = getReviewStatus();
  out({ ok: true, ...(collected || { collected: 0, saved: [], hasMoreUnsaved: false, remainingAfterCollect: status.pendingChats || 0 }), status }, 0);
} catch (e) {
  out({ ok: false, error: (e && e.message) || String(e) }, 1);
}