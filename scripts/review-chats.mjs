// 命令行触发“对话复盘经验回灌”（暗语：天贸复盘）
// 用法（在项目根目录）：node scripts/review-chats.mjs [--limit 20] [--review-limit 5] [--collect-only] [--status]
import { runReviewCycle, getReviewStatus } from '../src/review.js';

const args = process.argv.slice(2);
const numArg = (name, def) => {
  const i = args.indexOf(name);
  if (i < 0) return def;
  const v = Number(args[i + 1]);
  return Number.isFinite(v) && v > 0 ? v : def;
};
const has = (name) => args.includes(name);

if (has('--status')) {
  console.log(JSON.stringify(getReviewStatus(), null, 2));
  process.exit(0);
}

try {
  const res = await runReviewCycle({
    collect: !has('--no-collect'),
    review: !has('--collect-only'),
    collectLimit: numArg('--limit', 200),
    reviewLimit: numArg('--review-limit', 5),
  });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res && res.ok ? 0 : 1);
} catch (e) {
  console.error(JSON.stringify({ ok: false, error: (e && e.message) || String(e), busy: !!(e && e.busy) }, null, 2));
  process.exit(1);
}