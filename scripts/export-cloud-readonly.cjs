// 只读导出生产联系人+消息（readonly 打开，绝不写入生产库）。经 ssh stdin 在服务器执行，结果回传本地。
const D = require('better-sqlite3');
const db = new D('/opt/wsai/data/wsai.db', { readonly: true, fileMustExist: true });
const contacts = db.prepare('SELECT * FROM contacts').all();
const messages = db.prepare('SELECT * FROM messages WHERE COALESCE(deleted,0)=0 ORDER BY ts ASC').all();
process.stdout.write(JSON.stringify({ exportedAt: new Date().toISOString(), contacts, messages }));
db.close();