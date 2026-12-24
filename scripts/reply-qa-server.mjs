// 仅限本地隔离验收：临时 DATA_DIR，不连真实 WhatsApp / 模型 / 生产库
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const root = process.cwd();
const tmp = process.env.REPLY_QA_DATA_DIR ? path.resolve(process.env.REPLY_QA_DATA_DIR) : fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-ui-reply-'));
if (!path.basename(tmp).startsWith('wsai-ui-') || tmp === path.resolve(root, 'data') || tmp.startsWith(path.resolve(root, 'data') + path.sep) || path.resolve(tmp) === path.resolve(root)) {
  throw new Error('拒绝启动：隔离验收 DATA_DIR 必须是临时目录且目录名以 wsai-ui- 开头，禁止使用项目/生产数据目录：' + tmp);
}
fs.mkdirSync(tmp, { recursive: true });
const fresh = !fs.existsSync(path.join(tmp, 'wsai.db'));
const sourceDir = process.env.WSAI_REPLY_SOURCE_DIR || path.resolve(root, '..', 'WSAI-销售回复库-完整交付-v1.0');
Object.assign(process.env, {
  WSAI_UI_FIXTURE: '1', DATA_DIR: tmp, HOST: '127.0.0.1', PORT: process.env.REPLY_QA_PORT || '4491',
  ADMIN_PASSWORD: 'testpass', KB_BACKUP_DISABLE: '1', LLM_API_KEY: 'disabled', LLM_BASE_URL: 'https://offline.invalid',
  WSAI_KB_FILE: path.join(root, 'data/kb/kb.json'), WSAI_REPLY_SOURCE_DIR: sourceDir,
});
for (const [k, file] of Object.entries({ WSAI_PLAYBOOK_FILE: 'sales_playbook.json', WSAI_INDUSTRY_FILE: 'industry/bags.json' })) {
  const src = path.join(root, 'data/kb', file);
  if (fs.existsSync(src)) { const dest = path.join(tmp, path.basename(file)); fs.copyFileSync(src, dest); process.env[k] = dest; }
}
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw Error('QA offline: real network disabled'); };
if (fresh) await import('./seed-ui-fixture.mjs');
const db = await import('../src/db.js');
db.setSetting('ai_global', '0');
try { db.ensureOwnerUser('testpass'); } catch {}
try { db.createUser({ username: 'sales1', password: 'salespass', display_name: '业务员甲', role: 'sales', workspace_id: 'default' }); } catch {}
await import('../src/server.js');
process.once('exit', () => {
  try { db.db.close(); } catch {}
  try { globalThis.fetch = realFetch; } catch {}
  if (!process.env.REPLY_QA_DATA_DIR && !process.env.REPLY_QA_KEEP && path.dirname(tmp) === os.tmpdir() && path.basename(tmp).startsWith('wsai-ui-')) fs.rmSync(tmp, { recursive: true, force: true });
});
setTimeout(() => process.exit(0), 20 * 60000).unref();