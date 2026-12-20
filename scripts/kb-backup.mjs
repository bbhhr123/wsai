// 知识库 GitHub 备份 CLI（手动同步 / 查看备份状态）
// 用法：
//   node scripts/kb-backup.mjs             手动立即生成分类备份并直接推送到 GitHub kb-backup 分支
//   node scripts/kb-backup.mjs --status    查看上次备份状态
//   node scripts/kb-backup.mjs --reason review
import { syncKbBackupNow, getKbBackupStatus } from '../src/kbbackup.js';

const args = process.argv.slice(2);
const val = (name, def = '') => {
  const i = args.indexOf(name);
  if (i < 0) return def;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : def;
};
if (args.includes('--status')) {
  console.log(JSON.stringify(getKbBackupStatus(), null, 2));
  process.exit(0);
}
const r = await syncKbBackupNow(String(val('--reason', 'manual') || 'manual').slice(0, 40));
console.log(JSON.stringify(r, null, 2));
process.exit(r.ok ? 0 : 1);