// Human work items are separate from automatic customer follow-ups.
const initialized=new WeakSet();
function schema(store){
 if(initialized.has(store))return;
 store.exec(`
 CREATE TABLE IF NOT EXISTS trade_tasks(id INTEGER PRIMARY KEY,order_id INTEGER,customer_jid TEXT NOT NULL DEFAULT "",title TEXT NOT NULL,due_date TEXT NOT NULL,owner TEXT NOT NULL DEFAULT "",status TEXT NOT NULL DEFAULT "open",note TEXT NOT NULL DEFAULT "",created_ts INTEGER NOT NULL,updated_ts INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS reception_task_sources(source_key TEXT PRIMARY KEY,task_id INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS idx_trade_tasks_customer_status ON trade_tasks(customer_jid,status);
 `);
 initialized.add(store);
}
export function hasReceptionTasks(db,jid){
 schema(db.db);
 return !!db.db.prepare("SELECT 1 FROM trade_tasks t JOIN reception_task_sources s ON s.task_id=t.id WHERE customer_jid=? AND status='open' LIMIT 1").get(jid);
}
export function recordReceptionTask(db,{jid,messageId,kind,title,note,alert=kind}){
 if(!jid||!messageId||!kind)throw Error('接待任务缺少来源');
 const store=db.db;schema(store);
 return store.transaction(()=>{
  const key=JSON.stringify([jid,messageId,kind]),old=store.prepare('SELECT task_id FROM reception_task_sources WHERE source_key=?').get(key);
  if(old)return old.task_id;
  const now=Date.now(),due=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const id=Number(store.prepare('INSERT INTO trade_tasks(customer_jid,title,due_date,note,created_ts,updated_ts) VALUES(?,?,?,?,?,?)').run(jid,String(title).slice(0,300),due,String(note).slice(0,1500),now,now).lastInsertRowid);
  store.prepare('INSERT INTO reception_task_sources VALUES(?,?)').run(key,id);
  store.prepare('INSERT INTO reception_alerts(task_id,customer_jid,kind) VALUES(?,?,?)').run(id,jid,alert);
  db.updateContact(jid,{needs_human:1,ai_next_followup_at:0});return id;
 })();
}
