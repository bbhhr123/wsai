// SQLite 存储层（独立库文件 data/wsai.db，不与其他项目共用）
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { config, ensureDirs } from './config.js';
import { geoFromPhone, countryToEnglish } from './geo.js';
import { FOLLOWUP_LIMITS } from './followup.js';

ensureDirs();

export const db = new Database(config.dbFile);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');   // WAL 下兼顾安全与写入速度（崩溃最多丢最后几次事务，不损库）
db.pragma('busy_timeout = 5000');
db.pragma('cache_size = -8000');     // 页缓存上限约 8MB，避免吃内存
db.pragma('temp_store = MEMORY');
db.pragma('mmap_size = 0');

db.exec(`
CREATE TABLE IF NOT EXISTS contacts (
  jid TEXT PRIMARY KEY,
  phone TEXT,
  name TEXT,
  country TEXT,
  lang TEXT DEFAULT 'en',
  grade TEXT DEFAULT '',
  score REAL DEFAULT 0,
  summary TEXT DEFAULT '',
  slots TEXT DEFAULT '{}',
  status TEXT DEFAULT 'ai',            -- ai=AI托管中 | human=人工/待跟进 | closed=C类已结束
  needs_human INTEGER DEFAULT 0,
  source_ad TEXT DEFAULT '',
  unread INTEGER DEFAULT 0,
  bot_turns INTEGER DEFAULT 0,
  last_ts INTEGER DEFAULT 0,
  created_ts INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  jid TEXT NOT NULL,
  dir TEXT NOT NULL,                  -- in | out
  sender TEXT NOT NULL,               -- customer | ai | human | sys
  type TEXT DEFAULT 'text',
  text TEXT DEFAULT '',
  translated TEXT DEFAULT '',
  media TEXT DEFAULT '',
  wa_ts INTEGER DEFAULT 0,
  ts INTEGER NOT NULL,
  meta TEXT DEFAULT '',
  ack INTEGER DEFAULT 0,
  ack_ts INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_messages_jid_ts ON messages(jid, ts);
CREATE INDEX IF NOT EXISTS idx_messages_untranslated ON messages(jid, ts) WHERE translated = '';
CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages(ts);
CREATE INDEX IF NOT EXISTS idx_contacts_last_ts ON contacts(last_ts DESC);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS reception_alerts (
 task_id INTEGER PRIMARY KEY, customer_jid TEXT NOT NULL, kind TEXT NOT NULL,
 clicks INTEGER NOT NULL DEFAULT 0 CHECK(clicks BETWEEN 0 AND 2)
);
CREATE INDEX IF NOT EXISTS reception_alert_contact ON reception_alerts(customer_jid,kind,task_id);
CREATE TABLE IF NOT EXISTS reception_task_sources(source_key TEXT PRIMARY KEY,task_id INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS reception_source_task ON reception_task_sources(task_id);
CREATE TABLE IF NOT EXISTS customer_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  jid TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'note',   -- note 备注 | followup 跟进 | status 状态 | grade 等级 | ai AI 判定 | system 系统
  content TEXT DEFAULT '',
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_jid_ts ON customer_events(jid, ts DESC);
CREATE INDEX IF NOT EXISTS idx_events_type_ts ON customer_events(type, ts DESC);
CREATE TABLE IF NOT EXISTS docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL DEFAULT 'quotation',       -- quotation 报价单 | pi 形式发票
  doc_no TEXT NOT NULL,
  customer_jid TEXT DEFAULT '',
  customer_name TEXT DEFAULT '',                -- 联系人
  customer_company TEXT DEFAULT '',             -- 公司名
  customer_phone TEXT DEFAULT '',
  customer_country TEXT DEFAULT '',
  customer_email TEXT DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'USD',
  incoterm TEXT DEFAULT 'FOB',
  port TEXT DEFAULT '',                         -- 装运港 / 目的港
  valid_until TEXT DEFAULT '',                  -- 有效期 / 付款期限说明
  payment TEXT DEFAULT '100% before shipment',
  lead_time TEXT DEFAULT 'To be confirmed',
  notes TEXT DEFAULT '',
  items_json TEXT DEFAULT '[]',
  freight REAL DEFAULT 0,
  freight_cny REAL DEFAULT 0,                   -- 人民币运费（录入值）
  subtotal REAL DEFAULT 0,
  total REAL DEFAULT 0,
  base_currency TEXT DEFAULT '',                -- 'CNY'=明细与运费按人民币录入，按 fx_rate 折算成 currency
  fx_rate REAL DEFAULT 0,                       -- 1 单位报价币种 = 多少人民币（如 1 USD = 7.15 CNY）
  fx_source TEXT DEFAULT '',                    -- 汇率来源/备注
  fx_ts INTEGER DEFAULT 0,                      -- 汇率获取时间（ms）
  status TEXT DEFAULT 'draft',                  -- draft 草稿 | sent 已发客户 | confirmed 已确认
  created_ts INTEGER NOT NULL,
  updated_ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_updated ON docs(updated_ts DESC);
CREATE TABLE IF NOT EXISTS quick_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT DEFAULT '',
  content TEXT NOT NULL,
  created_ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_archives (
  jid TEXT PRIMARY KEY,
  contact_code TEXT DEFAULT '',
  contact_name TEXT DEFAULT '',
  saved_at INTEGER NOT NULL,
  last_ts INTEGER DEFAULT 0,
  last_message_id TEXT DEFAULT '',
  last_count INTEGER DEFAULT 0,
  transcript_json TEXT DEFAULT '[]',   -- 按客户会话保存的聊天记录快照（JSON 数组）
  file_path TEXT DEFAULT '',           -- data/chat_archive/ 下的可读归档文件
  review_status TEXT DEFAULT 'pending', -- pending=待 AI 复盘 | reviewed=已复盘
  reviewed_at INTEGER DEFAULT 0,
  last_reviewed_message_id TEXT DEFAULT '',
  review_json TEXT DEFAULT '',
  ai_issue_count INTEGER DEFAULT 0,
  rules_added INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_chat_archives_last_ts ON chat_archives(last_ts DESC);
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  industry TEXT DEFAULT '',
  site TEXT DEFAULT '',
  created_ts INTEGER
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  pass_hash TEXT NOT NULL,
  display_name TEXT DEFAULT '',
  role TEXT DEFAULT 'sales',        -- owner 老板 | admin 主管 | sales 业务员 | support 客服 | viewer 只读
  workspace_id TEXT DEFAULT '',
  status INTEGER DEFAULT 1,
  created_ts INTEGER,
  last_login_ts INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  exp INTEGER NOT NULL,
  created_ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_exp ON auth_sessions(exp);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
CREATE TABLE IF NOT EXISTS wa_accounts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT DEFAULT 'default',
  name TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  auth_dir TEXT DEFAULT '',
  proxy_type TEXT DEFAULT '',       -- ''=直连 | socks5 | http
  proxy_host TEXT DEFAULT '',
  proxy_port INTEGER DEFAULT 0,
  proxy_user TEXT DEFAULT '',
  proxy_pass TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1,
  ai_enabled INTEGER DEFAULT 1,
  daily_cap INTEGER DEFAULT 0,
  last_connected_ts INTEGER DEFAULT 0,
  created_ts INTEGER
);
CREATE TABLE IF NOT EXISTS user_wa_accounts (
  user_id INTEGER NOT NULL,
  account_id TEXT NOT NULL,
  PRIMARY KEY(user_id, account_id)
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER DEFAULT 0,
  username TEXT DEFAULT '',
  action TEXT DEFAULT '',
  target TEXT DEFAULT '',
  detail TEXT DEFAULT '',
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(ts DESC);
`);

// ---------- 轻量迁移：老库补列（幂等） ----------
const contactCols = new Set(db.prepare('PRAGMA table_info(contacts)').all().map((c) => c.name));
const NEW_CONTACT_COLS = [
  ['code', "TEXT DEFAULT ''"],            // 客户编号 C0001（按入库顺序自动生成，类似本地 AI 翻译软件）
  ['country_code', "TEXT DEFAULT ''"],   // ISO2 国家码（由手机号区号识别）
  ['tz', "TEXT DEFAULT ''"],             // IANA 时区，用来算客户当地时间
  ['note', "TEXT DEFAULT ''"],           // 人工备注
  ['tags', "TEXT DEFAULT ''"],           // 标签，英文逗号分隔
  ['follow_up_at', 'INTEGER DEFAULT 0'], // 下次跟进时间（ms，0=未设置）
  ['follow_up_note', "TEXT DEFAULT ''"], // 跟进事项
  ['first_name', "TEXT DEFAULT ''"],     // 名字（WhatsApp 联系人表单）
  ['last_name', "TEXT DEFAULT ''"],      // 姓氏
  ['saved', 'INTEGER DEFAULT 0'],        // 本地客户库已保存（不代表已在手机 WhatsApp 通讯录）
  ['wa_saved', 'INTEGER DEFAULT 0'],     // 已向 WhatsApp 提交写入通讯录（等待手机同步确认）
  ['wa_confirmed', 'INTEGER DEFAULT 0'], // 手机 WhatsApp 通讯录已确认保存（以应用状态通讯录同步为准）
  ['auto_translate', 'INTEGER DEFAULT 1'], // 该客户是否自动翻译（1 开 0 关）
  ['stage', "TEXT DEFAULT 'new'"],       // 销售阶段：new / contacted / quoted / sampling / won / lost
  ['deal_value', 'REAL DEFAULT 0'],      // 意向金额（USD）
  ['ai_followups', 'INTEGER DEFAULT 0'], // AI 已主动跟进次数（累计，不在客户回复时清零）
  ['ai_next_followup_at', 'INTEGER DEFAULT 0'], // AI 计划下次跟进时间（ms，0=待调度）
  ['ai_last_followup_at', 'INTEGER DEFAULT 0'],
  ['ai_followup_on', 'INTEGER DEFAULT 1'], // 单个客户沉默跟进开关（1 开 0 关；默认开）
  ['ai_followup_done', 'INTEGER DEFAULT 0'], // 1=累计达到设置上限，永久不再自动沉默跟进
  ['ai_followup_hold', 'INTEGER DEFAULT 0'], // 1=暂停自动跟进（客户约定未来再聊 / 明确拒绝 / 人工接管），直到客户新消息或人工交还 AI
  ['ai_followup_hold_ts', 'INTEGER DEFAULT 0'],
  ['ai_followup_hold_reason', "TEXT DEFAULT ''"], // future_appointment | customer_stop | human_takeover
  ['note_manual', 'INTEGER DEFAULT 0'],  // 备注是否被人工改过（1=人工锁定，AI 不覆盖）
  ['grade_manual', 'INTEGER DEFAULT 0'], // 客户等级是否人工设置（1=人工锁定，AI 自动评级不覆盖）
  ['lost_reason', "TEXT DEFAULT ''"],    // 输单原因（stage=lost 时填写，固定选项）
  ['lost_ts', 'INTEGER DEFAULT 0'],      // 标记流失时间（ms）
  ['profile_ts', 'INTEGER DEFAULT 0'],   // AI 最近一次更新画像/标签/摘要的时间（ms）
  ['workspace_id', "TEXT DEFAULT 'default'"], // 所属工作空间
  ['owner_user_id', 'INTEGER DEFAULT 0'], // 负责业务员（0=公共池）
  ['source_account_id', "TEXT DEFAULT 'main'"], // 来源 WhatsApp 账号
];
// 输单原因固定选项（前后端与接口校验共用）
export const LOST_REASONS = ['价格太高', '交期/运费', '付款方式', '规格/质量不符', '已选别家', '暂无需求', '失联未回复', '其他'];
for (const [col, def] of NEW_CONTACT_COLS) {
  if (!contactCols.has(col)) {
    try { db.exec(`ALTER TABLE contacts ADD COLUMN ${col} ${def}`); } catch (e) { console.warn('[db] 迁移列失败', col, e.message); }
  }
}
// 总开关语义迁移（一次性）：老对话的沉默跟进开关默认清零；
// 之后只有「打开总开关后新产生的对话」才按全局设置默认开启，老对话保持关闭。
try {
  const _masterMig = db.prepare("SELECT value FROM kv WHERE key = 'master_switch_semantics_v1'").get();
  if (!_masterMig) {
    db.prepare('UPDATE contacts SET ai_followup_on = 0, ai_next_followup_at = 0').run();
    db.prepare("INSERT INTO kv(key, value) VALUES('master_switch_semantics_v1', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  }
} catch (e) { console.warn('[db] 总开关语义迁移失败:', e.message); }
// messages 表补列（老库升级；幂等）
const msgCols = new Set(db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name));
const NEW_MSG_COLS = [
  ['reaction', "TEXT DEFAULT ''"],   // 表情回应（单字符 emoji）
  ['starred', 'INTEGER DEFAULT 0'],  // 星标
  ['pinned', 'INTEGER DEFAULT 0'],   // 置顶
  ['deleted', 'INTEGER DEFAULT 0'],  // 本地删除（不撤回对方）
  ['reply_to', "TEXT DEFAULT ''"],   // 引用回复 JSON {id,text,dir,sender}
  ['ack', 'INTEGER DEFAULT 0'],      // 回执：0未知 | 1已发送✓ | 2已送达✓✓ | 3已读(蓝✓✓) | 4已播放 | -1发送失败
  ['ack_ts', 'INTEGER DEFAULT 0'],   // 回执时间
  ['wa_account_id', "TEXT DEFAULT 'main'"], // 收发该消息的 WhatsApp 账号
];
for (const [col, def] of NEW_MSG_COLS) {
  if (!msgCols.has(col)) {
    try { db.exec(`ALTER TABLE messages ADD COLUMN ${col} ${def}`); } catch (e) { console.warn('[db] messages 迁移列失败', col, e.message); }
  }
}
try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_messages_starred ON messages(jid, starred)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_messages_pinned ON messages(jid, pinned)');
  // v0.8.0 多工作空间/多账号查询加速
  db.exec('CREATE INDEX IF NOT EXISTS idx_contacts_ws_owner ON contacts(workspace_id, owner_user_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_contacts_source_acc ON contacts(source_account_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_messages_jid_acc ON messages(jid, wa_account_id)');
} catch {}
// docs 表补列（老库升级；幂等）：人民币录入 + 汇率折算 + 复制文字报价
const docCols = new Set(db.prepare('PRAGMA table_info(docs)').all().map((c) => c.name));
const NEW_DOC_COLS = [
  ['freight_cny', 'REAL DEFAULT 0'],
  ['base_currency', "TEXT DEFAULT ''"],
  ['fx_rate', 'REAL DEFAULT 0'],
  ['fx_source', "TEXT DEFAULT ''"],
  ['fx_ts', 'INTEGER DEFAULT 0'],
];
for (const [col, def] of NEW_DOC_COLS) {
  if (!docCols.has(col)) {
    try { db.exec(`ALTER TABLE docs ADD COLUMN ${col} ${def}`); } catch (e) { console.warn('[db] docs 迁移列失败', col, e.message); }
  }
}

const DEFAULT_COMPANY = {
  name: 'Orient Carry',
  website: 'orientcarry.com',
  address: 'China',
  intro:
    'Bag manufacturer and export partner based in China. Supports OEM/ODM (logo, woven label, packaging), samples before bulk orders.',
  moqNote: '',
  payment: '100% before shipment',
  shipping: 'Worldwide shipping; freight quoted by the sales manager after details are confirmed',
};

export const DEFAULT_SETTINGS = {
  ai_global: '1',
  // moq 为旧字段（保留给历史数据）；moq_style=每款最低起订量，moq_order=每单最低起订量
  moq: '30',
  moq_style: '30',
  moq_order: '300',
  a_min_score: '5.5',
  company: JSON.stringify(DEFAULT_COMPANY),
  extra_prompt: '',
  // 知识库补充资料（公司政策 / 产品说明 / 客户常问问题，AI 接待时会参考）
  kb_notes: '',
  // 样品政策（硬性 AI 规定）：默认样品收费、不主动提出寄样
  sample_policy: '样品收费：不主动提出邮寄样品或安排做样；只有当客户明确索要样品时，才说明样品费和运费需确认后由业务员安排，不承诺免费样品或具体金额。',
  // 全自动成交：AI 接管后可在客户沉默一段时间后自动跟进（0 关闭）
  ai_followup_enabled: '1',
  ai_followup_after_min: '180',
  ai_max_followups: '3',
  // 模型选择："provider|model"；留空=按 .env 默认（智谱 LLM_MODEL）
  llm_model_chat: '',
  llm_model_translate: '',
  // 各供应商 API Key（JSON，仅服务端使用，接口只返回是否已配置）
  llm_keys: '{}',
  // 自定义 OpenAI 兼容接口：{"baseUrl":"https://.../v1","models":"model-a,model-b"}
  llm_custom: '{"baseUrl":"","models":""}',
};

export function getSetting(key) {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  return row ? row.value : DEFAULT_SETTINGS[key];
}

export function setSetting(key, value) {
  db.prepare(
    'INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

export function allSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const row of db.prepare('SELECT key, value FROM kv').all()) out[row.key] = row.value;
  // 兼容旧库：把旧的单个 moq 口径迁移到“每款起订量”，并为“每单起订量”补默认值
  const validPositive = (v) => Number.isFinite(Number(v)) && Number(v) > 0;
  if (!validPositive(out.moq_style)) out.moq_style = validPositive(out.moq) ? String(Math.round(Number(out.moq))) : DEFAULT_SETTINGS.moq_style;
  if (!validPositive(out.moq_order)) out.moq_order = DEFAULT_SETTINGS.moq_order;
  if (!validPositive(out.moq)) out.moq = out.moq_style;
  // 自动跟进沉默时间：严格使用设置分钟数，仅夹取合法范围 15~1440（旧库默认 45 分钟不再强制改成 120）
  const fuAfter = Number(out.ai_followup_after_min);
  if (!Number.isFinite(fuAfter) || fuAfter <= 0) out.ai_followup_after_min = String(FOLLOWUP_LIMITS.DEFAULT_IDLE_MIN);
  else if (fuAfter < FOLLOWUP_LIMITS.MIN_IDLE_MIN) out.ai_followup_after_min = String(FOLLOWUP_LIMITS.MIN_IDLE_MIN);
  else if (fuAfter > FOLLOWUP_LIMITS.MAX_IDLE_MIN) out.ai_followup_after_min = String(FOLLOWUP_LIMITS.MAX_IDLE_MIN);
  // 每位客户最多自动跟进次数：夹取 1~10，避免旧库异常值导致界面与引擎不一致
  const fuMax = Number(out.ai_max_followups);
  out.ai_max_followups = String(Number.isFinite(fuMax) && fuMax > 0 ? Math.min(10, Math.max(1, Math.round(fuMax))) : 3);
  // 清理旧版存进 company.moqNote 的“300 pcs per colour per style”等与两个新字段冲突的数字说明
  try {
    const co = JSON.parse(out.company || '{}');
    if (typeof co.moqNote === 'string' && /^\s*\d+\s*(?:pcs?|pieces?)?\b.*\bper\s+(?:colou?r|style)\b/i.test(co.moqNote)) {
      co.moqNote = '';
      out.company = JSON.stringify(co);
    }
  } catch {}
  return out;
}

// ---------- contacts ----------

export function phoneFromJid(jid) {
  // @lid / @hosted.lid 是 WhatsApp 匿名地址，不是手机号，绝不能当成号码去识别国家
  if (/@(lid|hosted\.lid)$/i.test(String(jid || ''))) return '';
  return String(jid || '').split('@')[0].split(':')[0];
}

export function isLidJid(jid) {
  return /@(lid|hosted\.lid)$/i.test(String(jid || ''));
}

export function isNumericName(name) {
  const s = String(name || '').trim();
  return !s || /^[\d\s+\-()]+$/.test(s);
}

/** 从多个候选里挑最好的昵称：优先真实昵称，数字/号码式昵称只作兜底 */
export function bestName(...cands) {
  let fallback = '';
  for (const raw of cands) {
    // WhatsApp 推送名常见前导 ~（如 ~Rubina Nazir），去掉波浪号只留干净昵称
    const s = String(raw || '').trim().replace(/^~+\s*/, '');
    if (!s) continue;
    if (!isNumericName(s)) return s;
    if (!fallback) fallback = s;
  }
  return fallback;
}

/** 手机号 → 国家中文名（由区号表识别，识别不了返回 ''） */
export function countryFromPhone(phone) {
  const g = geoFromPhone(phone);
  return g ? g.name : '';
}

/** 手机号 → 国家/时区字段（写入 contacts） */
export function geoFieldsFromPhone(phone) {
  const g = geoFromPhone(phone);
  if (!g) return { country: '', country_code: '', tz: '' };
  return { country: g.name, country_code: g.code, tz: g.tz };
}

const contactWithAlert=`SELECT c.*,a.task_id AS alert_id,a.kind AS alert_kind,a.clicks AS alert_clicks
 FROM contacts c LEFT JOIN reception_alerts a ON a.task_id=(
 SELECT task_id FROM reception_alerts WHERE customer_jid=c.jid
 ORDER BY (kind='quote') DESC, (kind<>'verification') DESC, task_id DESC LIMIT 1)`;
export function acknowledgeAlert(jid,taskId,expected){
 if(!Number.isSafeInteger(taskId)||![0,1].includes(expected))return false;
 return db.prepare('UPDATE reception_alerts SET clicks=clicks+1 WHERE customer_jid=? AND task_id=? AND clicks=?').run(jid,taskId,expected).changes===1;
}
export function getContact(jid) {
  const row = db.prepare(contactWithAlert+' WHERE c.jid = ?').get(jid);
  if (!row) return null;
  return { ...row, slots: safeParse(row.slots, {}) };
}

function safeParse(s, fallback) {
  try { return JSON.parse(s); } catch { return fallback; }
}

// ---------- 客户编号 C0001 ----------
export function nextContactCode() {
  try {
    const rows = db.prepare("SELECT code FROM contacts WHERE code LIKE 'C%'").all();
    let max = 0;
    for (const r of rows) {
      const m = String(r.code || '').match(/^C(\d+)$/);
      if (m) max = Math.max(max, Number(m[1]) || 0);
    }
    return 'C' + String(max + 1).padStart(4, '0');
  } catch { return 'C' + String(Date.now()).slice(-6); }
}

/** 启动时为没有编号的老客户按入库顺序补齐编号（幂等） */
export function ensureContactCodes() {
  let n = 0;
  try {
    const rows = db.prepare("SELECT jid FROM contacts WHERE code IS NULL OR code = '' ORDER BY COALESCE(created_ts, 0), rowid").all();
    if (!rows.length) return 0;
    let next = Number(String(nextContactCode()).slice(1)) || 1;
    const upd = db.prepare('UPDATE contacts SET code = ? WHERE jid = ?');
    db.transaction(() => {
      for (const r of rows) { upd.run('C' + String(next++).padStart(4, '0'), r.jid); n++; }
    })();
  } catch (e) { console.warn('[db] ensureContactCodes:', e.message); }
  return n;
}

/** 最近联系时间 = 会话里最后一条消息的时间（修复历史导入时被写成"当前时间"的问题） */
export function repairLastTs() {
  let n = 0;
  try {
    const r = db.prepare(
      `UPDATE contacts SET last_ts = (
         SELECT MAX(ts) FROM messages WHERE messages.jid = contacts.jid
       ) WHERE EXISTS (SELECT 1 FROM messages WHERE messages.jid = contacts.jid)
         AND last_ts != (SELECT MAX(ts) FROM messages WHERE messages.jid = contacts.jid)`
    ).run();
    n = r.changes || 0;
  } catch (e) { console.warn('[db] repairLastTs:', e.message); }
  return n;
}

/** 某客户最近联系时间推进到 ts（只增不减） */
export function bumpLastTs(jid, ts) {
  const t = Number(ts) || 0;
  if (!jid || t <= 0) return;
  try { db.prepare('UPDATE contacts SET last_ts = CASE WHEN COALESCE(last_ts, 0) < ? THEN ? ELSE last_ts END WHERE jid = ?').run(t, t, jid); } catch {}
}

const QUOTE_PLACEHOLDER_TEXTS = new Set([
  '[图片]', '[视频]', '[语音]', '[文件]', '[贴纸]',
  '[image]', '[video]', '[audio]', '[document]', '[sticker]',
]);

function quoteTypeLabel(type = '') {
  return ({ image: '图片', video: '视频', audio: '语音', document: '文件', sticker: '贴纸' })[type] || '消息';
}

/**
 * 读取消息时补全引用快照：旧 reply_to 只存了“[图片]”文字，
 * 这里按被引用消息 ID 回填 type/media，前端才能显示缩略图并跳转原图。
 * 只改返回对象，不回写数据库，避免历史消息批量迁移和额外写锁。
 */
function hydrateMessageQuote(row) {
  if (!row || !row.reply_to) return row;
  let q = null;
  try { q = JSON.parse(row.reply_to); } catch { return row; }
  if (!q || typeof q !== 'object' || !q.id) return row;

  let ref = null;
  try {
    ref = db.prepare('SELECT jid, dir, sender, type, text, media FROM messages WHERE id = ?')
      .get(String(q.id));
  } catch { ref = null; }

  if (ref && (!ref.jid || ref.jid === row.jid)) {
    q.dir = q.dir || ref.dir || '';
    q.sender = q.sender || ref.sender || '';
    q.type = ref.type || q.type || 'text';
    q.media = ref.media || q.media || '';
    const qText = String(q.text || '').trim();
    const refText = String(ref.text || '').trim();
    if (!qText || QUOTE_PLACEHOLDER_TEXTS.has(qText)) {
      q.text = refText && !QUOTE_PLACEHOLDER_TEXTS.has(refText) ? refText : quoteTypeLabel(q.type);
    }
  } else if (!q.text) {
    q.text = quoteTypeLabel(q.type);
  }

  row.reply_to = JSON.stringify(q);
  return row;
}

/** 取单条消息（按需翻译用） */
export function getMessage(id) {
  try {
    const row = db.prepare('SELECT rowid AS _rid, * FROM messages WHERE id = ?').get(id) || null;
    return hydrateMessageQuote(row);
  } catch { return null; }
}

/** 新消息到达时创建/更新联系人；返回 { contact, isNew }
 *  实时新会话默认自动保存到联系人（saved=1 + 已加好友标签）；历史批量导入传 { autoSaved: false } 保留手动确认提示 */
export function touchContact(jid, pushName, sourceAd, opts = {}) {
  const now = Date.now();
  const exists = db.prepare('SELECT jid, name, phone, country_code, tz, country, tags, saved FROM contacts WHERE jid = ?').get(jid);
  const phone = phoneFromJid(jid);
  const geo = geoFieldsFromPhone(phone);
  const pn = bestName(pushName);
  const isPn = !!pn && !isNumericName(pn);
  const realName = isPn ? pn : '';
  const accId = String(opts.accountId || '');
  if (!exists) {
    const autoSaved = opts.autoSaved === false ? 0 : 1;
    const sourceAcc = accId || 'main';
    let wsId = String(opts.workspaceId || '');
    if (!wsId) { try { wsId = getWaAccount(sourceAcc)?.workspace_id || 'default'; } catch { wsId = 'default'; } }
    const ownerId = pickAssignee(wsId);
    // 总开关语义：只有总开关当前为开时，新对话才默认开启 AI 接待 / 沉默跟进；总开关关时新对话默认关（人工待跟进）
    const aiOn = String(getSetting('ai_global') ?? '0') === '1';
    const followOn = String(getSetting('ai_followup_enabled') ?? '0') === '1';
    const initStatus = aiOn ? 'ai' : 'human';
    const initFollow = followOn ? 1 : 0;
    db.prepare(
      `INSERT INTO contacts(jid, code, phone, name, country, country_code, tz, status, needs_human, ai_followup_on, source_ad, created_ts, last_ts, saved, tags, workspace_id, owner_user_id, source_account_id)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, '', ?, ?, ?)`
    ).run(jid, nextContactCode(), phone, realName || phone || '', geo.country, geo.country_code, geo.tz, initStatus, initFollow, sourceAd || '', now, 0,
      autoSaved, wsId, ownerId, sourceAcc);
    return { contact: getContact(jid), isNew: true };
  }
  // 客户在某个 WhatsApp 账号上来消息：记录来源账号（答复时从同一账号发回），来源为老数据时补工作空间
  if (accId) {
    try {
      const a = getWaAccount(accId);
      db.prepare("UPDATE contacts SET source_account_id = ?, workspace_id = CASE WHEN COALESCE(workspace_id,'') = '' THEN ? ELSE workspace_id END WHERE jid = ?")
        .run(accId, a?.workspace_id || 'default', jid);
    } catch {}
  }
  // 老数据缺国家/时区时补上（LID 匿名号没有真实手机号，不做区号猜测）
  if (phone && ((!exists.country_code && geo.country_code) || (!exists.tz && geo.tz))) {
    const patch = {};
    if (!exists.country_code && geo.country_code) { patch.country_code = geo.country_code; if (!exists.country) patch.country = geo.country; }
    if (!exists.tz && geo.tz) patch.tz = geo.tz;
    updateContact(jid, patch);
  }
  // 昵称：只在「还没有名字 / 名字是号码式默认值」时用真实 WhatsApp 昵称补上，绝不覆盖人工改过的昵称；拿到昵称只更新名字，不代表已在 WhatsApp 通讯录
  if (isPn && isNumericName(exists.name)) {
    db.prepare('UPDATE contacts SET name = ? WHERE jid = ?').run(realName, jid);
  }
  if (sourceAd) db.prepare("UPDATE contacts SET source_ad = CASE WHEN source_ad = '' THEN ? ELSE source_ad END WHERE jid = ?").run(sourceAd, jid);
  // 注意：last_ts（最近联系时间）由消息落库时间决定，这里不再写"当前时间"，避免把老客户顶到最上面
  return { contact: getContact(jid), isNew: false };
}

let _contactCols = null;
function contactColumns() {
  if (!_contactCols) {
    try { _contactCols = new Set(db.prepare('PRAGMA table_info(contacts)').all().map((c) => c.name)); }
    catch { _contactCols = new Set(); }
  }
  return _contactCols;
}
export function updateContact(jid, fields) {
  // 纵深防护：字段名必须真实存在于 contacts 表（防止将来调用方把外部对象的 key 直接传入拼进 SQL）
  const cols = contactColumns();
  fields = Object.fromEntries(Object.entries(fields || {}).filter(([k]) => k === 'slots' || cols.has(k)));
  // 普通状态切换、异步旧任务和合并操作不能撤销明确退订。
  if ('ai_followup_hold' in fields || 'ai_followup_hold_reason' in fields || fields.status === 'ai' || fields.ai_next_followup_at) {
    const prev = getContact(jid);
    if (prev?.ai_followup_hold_reason === 'customer_stop') {
      fields = { ...fields, status: 'human', ai_next_followup_at: 0, ai_followup_hold: 1,
        ai_followup_hold_ts: prev.ai_followup_hold_ts, ai_followup_hold_reason: 'customer_stop' };
    }
  }
  const keys = Object.keys(fields).filter((k) => k !== 'jid' && k !== 'slots');
  const sets = keys.map((k) => `${k} = ?`);
  const vals = keys.map((k) => fields[k]);
  if (fields.slots !== undefined) {
    sets.push('slots = ?');
    vals.push(typeof fields.slots === 'string' ? fields.slots : JSON.stringify(fields.slots || {}));
  }
  if (!sets.length) return;
  vals.push(jid);
  db.prepare(`UPDATE contacts SET ${sets.join(', ')} WHERE jid = ?`).run(...vals);
}

function normalizeTagList(raw) {
  let s = String(raw || '').trim();
  if (s.startsWith('[')) { try { const a = JSON.parse(s); if (Array.isArray(a)) s = a.join(','); } catch {} }
  return [...new Set(s.split(/[,，]/).map((x) => x.trim()).filter(Boolean))];
}
function tagsWithSaved(raw) {
  const tags = normalizeTagList(raw);
  if (!tags.includes('已加好友')) tags.push('已加好友');
  return tags.slice(0, 16).join(',');
}

/** 仅当当前昵称为空或号码式时，写入真实昵称（同步通讯录/推送名用，不覆盖人工昵称）；只更新名字，不改通讯录状态 */
export function setNameIfPlaceholder(jid, name) {
  const clean = String(name || '').trim();
  if (!jid || !clean || isNumericName(clean)) return false;
  const row = db.prepare('SELECT name FROM contacts WHERE jid = ?').get(jid);
  if (!row || !isNumericName(row.name)) return false;
  db.prepare('UPDATE contacts SET name = ? WHERE jid = ?').run(clean, jid);
  return true;
}

/** 兼容旧调用：不再把“有昵称”误判为“已在 WhatsApp 通讯录”，仅保留空实现 */
export function backfillSavedNamedContacts() {
  return 0;
}

/** 清理 v0.7.13 及以前“本地有昵称就自动标好友”的误标：通讯录状态只能由手机应用状态同步确认 */
export function resetWaSavedFlags() {
  let n = 0;
  try {
    const rows = db.prepare("SELECT jid, tags FROM contacts WHERE COALESCE(wa_saved,0)=1 OR COALESCE(wa_confirmed,0)=1 OR tags LIKE '%已加好友%'").all();
    const upd = db.prepare('UPDATE contacts SET wa_saved = 0, wa_confirmed = 0, tags = ? WHERE jid = ?');
    db.transaction(() => {
      for (const r of rows) {
        const tags = normalizeTagList(r.tags).filter((t) => t !== '已加好友').slice(0, 16).join(',');
        upd.run(tags, r.jid);
        n++;
      }
    })();
  } catch (e) { console.warn('[db] resetWaSavedFlags:', e.message); }
  return n;
}

/** 把 LID 匿名会话合并到真实手机号会话（同一客户的历史消息/跟进/单证归一，避免列表重复） */
export function mergeContactJid(fromJid, toJid) {
  if (!fromJid || !toJid || fromJid === toJid) return false;
  const a = db.prepare('SELECT * FROM contacts WHERE jid = ?').get(fromJid);
  if (!a) return false;
  const b = db.prepare('SELECT * FROM contacts WHERE jid = ?').get(toJid);
  const phone = phoneFromJid(toJid);
  const geo = geoFieldsFromPhone(phone);
  try {
    db.transaction(() => {
      if (!b) {
        // 目标不存在：直接把主键挪过去并补上真实手机号/国家
        db.prepare('UPDATE contacts SET jid = ?, phone = ?, country = ?, country_code = ?, tz = ? WHERE jid = ?')
          .run(toJid, phone || b?.phone || '', geo.country || a.country || '', geo.country_code || a.country_code || '', geo.tz || a.tz || '', fromJid);
      } else {
        const name = bestName(b.name, a.name);
        // 人工设置的等级 / 人工备注优先保留，避免合并 LID 与手机号会话时被另一条 AI 自动数据覆盖
        const bManualGrade = (Number(b.grade_manual) && ['A', 'B', 'C'].includes(b.grade)) ? b.grade : '';
        const aManualGrade = (Number(a.grade_manual) && ['A', 'B', 'C'].includes(a.grade)) ? a.grade : '';
        const mergedNote = (Number(b.note_manual) && b.note) ? b.note : ((Number(a.note_manual) && a.note) ? a.note : (b.note || a.note || ''));
        const merged = {
          code: b.code || a.code || '',
          phone: b.phone || phone,
          name,
          country: b.country || geo.country || a.country || '',
          country_code: b.country_code || geo.country_code || a.country_code || '',
          tz: b.tz || geo.tz || a.tz || '',
          lang: b.lang || a.lang || 'en',
          grade: bManualGrade || aManualGrade || b.grade || a.grade || '',
          score: Math.max(Number(b.score) || 0, Number(a.score) || 0),
          summary: b.summary || a.summary || '',
          slots: (() => { try { return JSON.stringify({ ...safeParse(a.slots, {}), ...safeParse(b.slots, {}) }); } catch { return '{}'; } })(),
          status: b.status === 'closed' && a.status !== 'closed' ? a.status : (b.status || a.status || 'ai'),
          needs_human: Math.max(Number(b.needs_human) || 0, Number(a.needs_human) || 0),
          source_ad: b.source_ad || a.source_ad || '',
          unread: Math.max(Number(b.unread) || 0, Number(a.unread) || 0),
          bot_turns: Math.max(Number(b.bot_turns) || 0, Number(a.bot_turns) || 0),
          last_ts: Math.max(Number(b.last_ts) || 0, Number(a.last_ts) || 0),
          note: mergedNote,
          tags: [b.tags, a.tags].filter(Boolean).join(',').split(',').map((s) => s.trim()).filter((s, i, arr) => s && arr.indexOf(s) === i).join(','),
          follow_up_at: Math.max(Number(b.follow_up_at) || 0, Number(a.follow_up_at) || 0),
          follow_up_note: b.follow_up_note || a.follow_up_note || '',
          first_name: b.first_name || a.first_name || '',
          last_name: b.last_name || a.last_name || '',
          saved: Math.max(Number(b.saved) || 0, Number(a.saved) || 0),
          wa_saved: Math.max(Number(b.wa_saved) || 0, Number(a.wa_saved) || 0),
          wa_confirmed: Math.max(Number(b.wa_confirmed) || 0, Number(a.wa_confirmed) || 0),
          auto_translate: b.auto_translate === 0 || a.auto_translate === 0 ? 0 : 1,
          stage: (b.stage && b.stage !== 'new') ? b.stage : (a.stage || b.stage || 'new'),
          deal_value: Math.max(Number(b.deal_value) || 0, Number(a.deal_value) || 0),
          note_manual: b.note_manual || a.note_manual || '',
          grade_manual: b.grade_manual || a.grade_manual || 0,
          ai_followups: Math.max(Number(b.ai_followups) || 0, Number(a.ai_followups) || 0),
          ai_followup_on: (Number(b.ai_followup_on) === 0 || Number(a.ai_followup_on) === 0) ? 0 : 1,
          ai_followup_done: Math.max(Number(a.ai_followup_done) || 0, Number(b.ai_followup_done) || 0),
          ai_last_followup_at: Math.max(Number(b.ai_last_followup_at) || 0, Number(a.ai_last_followup_at) || 0),
          ai_next_followup_at: (() => {
            const x = Number(b.ai_next_followup_at) || 0, y = Number(a.ai_next_followup_at) || 0;
            if (!x) return y; if (!y) return x; return Math.min(x, y);
          })(),
          // 暂停跟进的硬守卫字段必须随 LID/手机号会话合并保留；客户约定优先于人工接管原因
          ai_followup_hold: (Number(a.ai_followup_hold) || Number(b.ai_followup_hold)) ? 1 : 0,
          ai_followup_hold_ts: Math.max(Number(a.ai_followup_hold_ts) || 0, Number(b.ai_followup_hold_ts) || 0),
          ai_followup_hold_reason: (() => {
            const ra = String(a.ai_followup_hold_reason || ''), rb = String(b.ai_followup_hold_reason || '');
            if ([ra, rb].includes('customer_stop')) return 'customer_stop';
            const strong = [ra, rb].find((r) => r && r !== 'human_takeover');
            return strong || ra || rb || '';
          })(),
        };
        if (merged.ai_followup_hold_reason === 'customer_stop') Object.assign(merged, { status: 'human', ai_followup_hold: 1, ai_next_followup_at: 0 });
        const cols = Object.keys(merged);
        db.prepare(`UPDATE contacts SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE jid = ?`).run(...cols.map((k) => merged[k]), toJid);
        db.prepare('DELETE FROM contacts WHERE jid = ?').run(fromJid);
      }
      db.prepare('UPDATE OR IGNORE messages SET jid = ? WHERE jid = ?').run(toJid, fromJid);
      db.prepare('DELETE FROM messages WHERE jid = ?').run(fromJid);
      db.prepare('UPDATE customer_events SET jid = ? WHERE jid = ?').run(toJid, fromJid);
      db.prepare('UPDATE reception_alerts SET customer_jid=? WHERE customer_jid=?').run(toJid,fromJid);
      const exists=t=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
      if(exists('trade_tasks'))db.prepare('UPDATE trade_tasks SET customer_jid=? WHERE customer_jid=?').run(toJid,fromJid);
      if(exists('trade_orders')){
        db.prepare('UPDATE trade_orders SET customer_jid=? WHERE customer_jid=?').run(toJid,fromJid);
        // Immutable issued documents retain the original customer reference.
        db.prepare('UPDATE docs SET customer_jid=? WHERE customer_jid=? AND id NOT IN (SELECT pi_id FROM trade_orders UNION SELECT quotation_id FROM trade_conversions)').run(toJid,fromJid);
      }else db.prepare("UPDATE docs SET customer_jid = ? WHERE customer_jid = ?").run(toJid, fromJid);
      const alert=getContact(toJid);
      if(alert.alert_kind&&alert.alert_kind!=='verification')updateContact(toJid,{status:'human',ai_followup_on:0,ai_next_followup_at:0,needs_human:1,ai_followup_hold:1,ai_followup_hold_reason:'human_takeover'});
    })();
    return true;
  } catch (e) { console.warn('[db] mergeContactJid:', e.message); return false; }
}

/** 列出仍是 LID 匿名号的联系人（启动/同步后用于向协议层核验真实手机号） */
export function lidContactJids(limit = 500) {
  try {
    return db.prepare("SELECT jid FROM contacts WHERE jid LIKE '%@lid' OR jid LIKE '%@hosted.lid' ORDER BY last_ts DESC LIMIT ?").all(limit).map((r) => r.jid);
  } catch { return []; }
}

/** 旧数据修复：把 LID 匿名号当成手机号写进 phone/country 的记录清掉（下次拿到映射会自动合并） */
export function fixFakeLidContacts() {
  let n = 0;
  try {
    const rows = db.prepare("SELECT jid, phone FROM contacts WHERE jid LIKE '%@lid' OR jid LIKE '%@hosted.lid'").all();
    for (const r of rows) {
      if (!r.phone) continue;
      // LID 匿名号的 phone 字段必然是数字串（之前被误当成手机号），清空避免假国家/假号码
      db.prepare("UPDATE contacts SET phone = '', country = '', country_code = '', tz = '' WHERE jid = ?").run(r.jid);
      n++;
    }
  } catch (e) { console.warn('[db] fixFakeLidContacts:', e.message); }
  return n;
}

/** 名字仍是空/纯数字占位的客户（用于按需从 WhatsApp 协议补昵称/用户名） */
export function placeholderNameContacts(limit = 40) {
  try {
    const rows = db.prepare("SELECT jid, name, saved FROM contacts WHERE jid NOT LIKE '%@g.us' ORDER BY last_ts DESC LIMIT 800").all();
    return rows.filter((r) => isNumericName(r.name)).slice(0, limit);
  } catch { return []; }
}

/** 联系人列表轻量版本号（用于 HTTP ETag，内容没变时前端直接 304 不传数据） */
// Include same-length edits, external commits and the next reminder becoming due.
const bootId=crypto.randomUUID();
db.exec('CREATE INDEX IF NOT EXISTS idx_contacts_reminder ON contacts(follow_up_at)');
db.exec('CREATE INDEX IF NOT EXISTS idx_contacts_followup_queue ON contacts(status, ai_followup_done, ai_followup_hold, ai_next_followup_at)');
const changes=db.prepare('SELECT total_changes() AS local, (SELECT data_version FROM pragma_data_version) AS external');
const nextDue=db.prepare('SELECT min(follow_up_at) due FROM contacts WHERE follow_up_at>?');
let contactClock={};
export function contactsVersion(){
  const {local,external}=changes.get(),now=Date.now();
  if(local!==contactClock.local||external!==contactClock.external||now<contactClock.at||now>=contactClock.due){
    contactClock={local,external,at:now,due:nextDue.get(now).due??Infinity};
  }
  return [bootId,local,external,contactClock.at].join(':');
}

// A newer inbound invalidates the quote snapshot even if the next message is outgoing.
// At millisecond ties use the original customer message to separate it from a correction.
const changedSinceQuote=`EXISTS(
 SELECT 1 FROM messages later WHERE later.jid=c.jid AND later.dir='in'
 AND later.ts>=t.created_ts AND (later.ts>t.created_ts OR later.rowid>coalesce((
   SELECT original.rowid FROM reception_task_sources source JOIN messages original
     ON original.id=json_extract(source.source_key,'$[1]') AND original.jid=c.jid
   WHERE source.task_id=t.id LIMIT 1
 ),0)))`;
export function canDraftQuote(jid){
  if(typeof jid!=='string'||!jid||jid.length>160)return false;
  return !!db.prepare(`SELECT 1 FROM contacts c
    JOIN reception_alerts a ON a.task_id=(SELECT task_id FROM reception_alerts
      WHERE customer_jid=c.jid AND kind='quote' ORDER BY task_id DESC LIMIT 1)
    JOIN trade_tasks t ON t.id=a.task_id AND t.customer_jid=c.jid AND t.status='open'
    WHERE c.jid=? AND c.status='human' AND coalesce(c.ai_followup_hold_reason,'')<>'customer_stop'
      AND NOT ${changedSinceQuote}`).get(jid);
}
export function salesBoard({filter='all',page=1,q=''}={}){
  const now=Date.now(),like='%'+String(q).trim().slice(0,100).replace(/[!%_]/g,'!$&')+'%';
  const base=`WITH queue AS (
    SELECT c.jid,c.name,c.code,c.country,c.stage,c.status,c.follow_up_at,c.follow_up_note,
     c.slots,c.summary,a.kind,t.created_ts,t.title,m.dir,m.ts,substr(m.text,1,120) AS latest,
     CASE WHEN a.kind='quote' THEN ${changedSinceQuote} ELSE 0 END AS changed,
     CASE WHEN a.kind='quote' THEN 'quote'
          WHEN a.kind IS NOT NULL THEN 'review'
          WHEN m.dir='in' AND c.status='human' THEN 'reply'
          WHEN c.needs_human=1 THEN 'review'
          WHEN c.follow_up_at>0 AND c.follow_up_at<=@now THEN 'due'
          WHEN c.status='ai' AND CASE WHEN json_valid(c.slots) THEN json_extract(c.slots,'$.sales.price')=1 END THEN 'collect'
          END AS bucket
     FROM contacts c
     LEFT JOIN reception_alerts a ON a.task_id=(SELECT task_id FROM reception_alerts WHERE customer_jid=c.jid
       ORDER BY (kind='quote') DESC,(kind<>'verification') DESC,task_id DESC LIMIT 1)
     LEFT JOIN trade_tasks t ON t.id=a.task_id AND t.customer_jid=c.jid AND t.status='open'
     LEFT JOIN messages m ON m.rowid=(SELECT rowid FROM messages WHERE jid=c.jid AND deleted=0 ORDER BY ts DESC,rowid DESC LIMIT 1)
     WHERE c.status<>'closed' AND coalesce(c.ai_followup_hold_reason,'')<>'customer_stop'
       AND (a.task_id IS NULL OR t.id IS NOT NULL)
       AND (@like='%%' OR c.name LIKE @like ESCAPE '!' OR c.first_name LIKE @like ESCAPE '!'
         OR c.last_name LIKE @like ESCAPE '!' OR c.code LIKE @like ESCAPE '!' OR c.country LIKE @like ESCAPE '!'
         OR c.phone LIKE @like ESCAPE '!' OR c.slots LIKE @like ESCAPE '!' OR t.title LIKE @like ESCAPE '!')
   ) `;
  const counts={all:0,quote:0,review:0,reply:0,due:0,collect:0};
  for(const row of db.prepare(base+'SELECT bucket,count(*) n FROM queue WHERE bucket IS NOT NULL GROUP BY bucket').all({now,like})){
    counts[row.bucket]=row.n;counts.all+=row.n;
  }
  if(!Object.hasOwn(counts,filter))filter='all';
  const pages=Math.max(1,Math.ceil(counts[filter]/25));
  page=Math.max(1,Math.min(pages,Math.floor(Number(page)||1)));
  const rows=db.prepare(base+`SELECT * FROM queue WHERE bucket IS NOT NULL AND (@filter='all' OR bucket=@filter)
    ORDER BY CASE bucket WHEN 'quote' THEN 1 WHEN 'reply' THEN 2 WHEN 'review' THEN 3 WHEN 'due' THEN 4 ELSE 5 END,
    CASE WHEN bucket='due' THEN follow_up_at WHEN bucket='collect' THEN -ts ELSE coalesce(created_ts,ts) END,jid LIMIT 25 OFFSET @offset`).all({now,like,filter,offset:(page-1)*25});
  return {counts,page,pages,now,rows:rows.map(({slots,changed,...row})=>{
    const s=safeParse(slots,{})||{};
    return {...row,sku:s.sku,qty:s.qty_num,step:s.sales?.step,updated:!!changed};
  })};
}

/** 单个会话的轻量版本号（联系人字段 + 消息数/最后时间/译文长度/回应/星标/置顶/删除 + 事件数） */
export function threadVersion(jid) {
  try {
    const c = db.prepare(`SELECT code,name,first_name,last_name,saved,wa_saved,wa_confirmed,auto_translate,stage,deal_value,note,note_manual,grade_manual,tags,follow_up_at,follow_up_note,country,country_code,tz,summary,score,grade,status,needs_human,lang,last_ts,bot_turns,ai_followups,ai_next_followup_at,source_ad,slots,phone,unread,lost_reason,lost_ts,profile_ts FROM contacts WHERE jid = ?`).get(jid);
    const m = db.prepare(`SELECT COUNT(*) n, COALESCE(MAX(ts),0) mt, COALESCE(SUM(length(COALESCE(translated,''))),0) tl,
      COALESCE(SUM(length(COALESCE(media,''))),0) ml,
      COALESCE(SUM(length(COALESCE(meta,''))),0) ml2,
      COALESCE(SUM(length(COALESCE(reaction,''))),0) rl, COALESCE(SUM(COALESCE(starred,0)),0) st, COALESCE(SUM(COALESCE(pinned,0)),0) pn,
      COALESCE(SUM(COALESCE(deleted,0)),0) dl, COALESCE(SUM(length(COALESCE(reply_to,''))),0) rp,
      COALESCE(SUM(COALESCE(ack,0)),0) ak, COALESCE(SUM(COALESCE(ack_ts,0)),0) at FROM messages WHERE jid = ?`).get(jid);
    const e = db.prepare('SELECT COUNT(*) n, COALESCE(MAX(id),0) mid FROM customer_events WHERE jid = ?').get(jid);
    const s = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(length(COALESCE(text,''))),0) sl FROM messages WHERE jid = ? AND deleted = 0 AND (starred = 1 OR pinned = 1)`).get(jid);
    const d = db.prepare(`SELECT COUNT(*) n, COALESCE(MAX(updated_ts),0) mt, COALESCE(SUM(COALESCE(total,0)),0) t FROM docs WHERE customer_jid = ?`).get(jid);
    return JSON.stringify([c || {}, m || {}, e || {}, s || {}, d || {}]);
  } catch { return String(Date.now()); }
}

export function listContacts({ filter = 'all', q = '', limit = 500, workspaceId = '', ownerId = 0, accountIds = [], poolOnlyBound = false } = {}) {
  let where = [];
  const args = [];
  const now = Date.now();
  const sc = scopeClause({ workspaceId, ownerId, accountIds, poolOnlyBound }, '');
  if (sc.sql) { where.push(sc.sql); args.push(...sc.args); }
  if (filter === 'quote') where.push("a.kind='quote' AND c.status<>'closed' AND COALESCE(c.ai_followup_hold_reason,'')<>'customer_stop'");
  else if (filter === 'todo') where.push('(needs_human = 1 OR a.task_id IS NOT NULL)');
  else if (filter === 'A' || filter === 'B' || filter === 'C') { where.push('grade = ?'); args.push(filter); }
  else if (filter === 'human') where.push(String(getSetting('ai_global') ?? '0') === '1' ? "status = 'human'" : "status <> 'closed'");
  else if (filter === 'ai') where.push(String(getSetting('ai_global') ?? '0') === '1' ? "status = 'ai'" : '1 = 0');
  else if (filter === 'closed') where.push("status = 'closed'");
  else if (filter === 'followup') { where.push("follow_up_at > 0 AND follow_up_at <= ? AND c.status<>'closed' AND coalesce(c.ai_followup_hold_reason,'')<>'customer_stop'"); args.push(now); }
  else if (filter === 'saved') where.push('wa_confirmed = 1');
  else if (filter.startsWith('stage:')) { where.push('stage = ?'); args.push(filter.slice(6)); }
  if (q) {
    where.push('(name LIKE ? OR phone LIKE ? OR summary LIKE ? OR note LIKE ? OR tags LIKE ? OR country LIKE ? OR code LIKE ? OR first_name LIKE ? OR last_name LIKE ?)');
    const like = `%${q}%`;
    args.push(like, like, like, like, like, like, like, like, like);
  }
  const lim = Math.max(1, Math.min(2000, Number(limit) || 500));
  const sql = `${contactWithAlert} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY last_ts DESC LIMIT ${lim}`;
  return db.prepare(sql).all(...args).map((r) => ({ ...r, slots: safeParse(r.slots, {}) }));
}

/** 商机漏斗 + 输单原因统计（阶段分布、各阶段意向金额、流失原因分布、最近流失客户） */
export function funnelStats(opts = {}) {
  const stages = ['new', 'contacted', 'quoted', 'sampling', 'won', 'lost'];
  const sc = scopeClause(opts, '');
  const w = sc.sql ? `WHERE ${sc.sql}` : '';
  const rows = db.prepare(`SELECT COALESCE(NULLIF(stage,''),'new') AS stage, COUNT(*) AS n, COALESCE(SUM(deal_value),0) AS v FROM contacts ${w} GROUP BY 1`).all(...sc.args);
  const map = Object.fromEntries(rows.map((r) => [r.stage, r]));
  const funnel = stages.map((s) => ({ stage: s, count: Number(map[s]?.n || 0), value: Math.round(Number(map[s]?.v || 0) * 100) / 100 }));
  const totalContacts = db.prepare(`SELECT COUNT(*) AS n FROM contacts ${w}`).get(...sc.args).n || 0;
  const lostTotal = funnel.find((x) => x.stage === 'lost')?.count || 0;
  let lostReasons = [];
  let lostRows = [];
  try {
    const lw = `WHERE stage='lost'${sc.sql ? ' AND ' + sc.sql : ''}`;
    lostReasons = db.prepare(`SELECT COALESCE(NULLIF(lost_reason,''),'未填写') AS reason, COUNT(*) AS n FROM contacts ${lw} GROUP BY 1 ORDER BY n DESC, reason`).all(...sc.args).map((r) => ({ reason: r.reason, count: r.n }));
    lostRows = db.prepare(`SELECT jid,code,name,phone,country,lost_reason,deal_value,last_ts,lost_ts,summary,note,owner_user_id FROM contacts ${lw} ORDER BY COALESCE(NULLIF(lost_ts,0),last_ts,0) DESC LIMIT 60`).all(...sc.args);
  } catch {}
  return { stages: funnel, total: totalContacts, lostTotal, lostReasons, lostRows, reasons: LOST_REASONS, now: Date.now() };
}

export function contactStats(opts = {}) {
  const sc = scopeClause(opts, '');
  const w = sc.sql ? `WHERE ${sc.sql}` : '';
  const rows = db.prepare(`SELECT grade, status, needs_human, stage, COUNT(*) AS n FROM contacts ${w} GROUP BY grade, status, needs_human, stage`).all(...sc.args);
  const out = { total: 0, A: 0, B: 0, C: 0, todo: 0, ai: 0, human: 0, closed: 0, followup: 0, saved: 0, won: 0, quoted: 0, sampling: 0, contacted: 0, new: 0, lost: 0 };
  for (const r of rows) {
    out.total += r.n;
    if (r.grade === 'A' || r.grade === 'B' || r.grade === 'C') out[r.grade] += r.n;
    if (r.needs_human) out.todo += r.n;
    if (r.status in out) out[r.status] += r.n;
    const st = r.stage || 'new';
    if (st in out) out[st] += r.n;
  }
  out.pendingQuotes=db.prepare(`SELECT COUNT(DISTINCT a.customer_jid) n FROM reception_alerts a JOIN contacts c ON c.jid=a.customer_jid WHERE a.kind='quote' AND c.status<>'closed' AND COALESCE(c.ai_followup_hold_reason,'')<>'customer_stop'${sc.sql ? ' AND ' + scopeClause(opts, 'c').sql : ''}`).get(...scopeClause(opts, 'c').args).n;
  try { out.followup = db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE follow_up_at > 0 AND follow_up_at <= ? AND status<>'closed' AND coalesce(ai_followup_hold_reason,'')<>'customer_stop'${sc.sql ? ' AND ' + sc.sql : ''}`).get(Date.now(), ...sc.args).n || 0; } catch {}
  try { out.saved = db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE wa_confirmed = 1${sc.sql ? ' AND ' + sc.sql : ''}`).get(...sc.args).n || 0; } catch {}
  return out;
}

/** 导出全部客户（CSV 用，不截断；可按工作空间/负责人范围过滤） */
export function exportContacts(opts = {}) {
  try {
    const sc = scopeClause(opts, '');
    const w = sc.sql ? `WHERE ${sc.sql}` : '';
    return db.prepare(`SELECT * FROM contacts ${w} ORDER BY last_ts DESC`).all(...sc.args).map((r) => {
      let slots = {};
      try { slots = JSON.parse(r.slots || '{}'); } catch {}
      return { ...r, slots };
    });
  } catch { return []; }
}

/** 老联系人补齐国家/时区（启动时跑一次，绝不覆盖人工资料） */
export function backfillGeo() {
  let n = 0;
  try {
    const rows = db.prepare("SELECT jid, phone, country_code, tz FROM contacts WHERE (country_code IS NULL OR country_code = '' OR tz IS NULL OR tz = '')").all();
    for (const r of rows) {
      const g = geoFieldsFromPhone(r.phone || phoneFromJid(r.jid));
      if (!g.country_code && !g.tz) continue;
      const patch = {};
      if (!r.country_code && g.country_code) patch.country_code = g.country_code;
      if (!r.tz && g.tz) patch.tz = g.tz;
      updateContact(r.jid, patch);
      n++;
    }
  } catch (e) { console.warn('[db] backfillGeo:', e.message); }
  return n;
}

// ---------- 客户跟进记录（customer_events） ----------
export function addEvent(jid, type, content = '') {
  if (!jid) return;
  try {
    db.prepare('INSERT INTO customer_events(jid, type, content, ts) VALUES(?, ?, ?, ?)').run(jid, String(type || 'note'), String(content || '').slice(0, 1000), Date.now());
  } catch (e) { console.warn('[db] addEvent:', e.message); }
}
export function listEvents(jid, limit = 100) {
  try { return db.prepare('SELECT id, type, content, ts FROM customer_events WHERE jid = ? ORDER BY ts DESC LIMIT ?').all(jid, limit); } catch { return []; }
}
/** 桌面提醒：取 (since, now] 之间到点的跟进提醒 */
const stmtDueFollowups = db.prepare(
  `SELECT jid, name, phone, country, follow_up_at, follow_up_note, grade FROM contacts
   WHERE follow_up_at > ? AND follow_up_at <= ? AND status<>'closed'
     AND coalesce(ai_followup_hold_reason,'')<>'customer_stop' ORDER BY follow_up_at ASC LIMIT ?`
);
export function getDueFollowups(sinceTs, nowTs, limit = 10) {
  try { return stmtDueFollowups.all(sinceTs, nowTs, limit); } catch { return []; }
}
/** 桌面提醒：取 since 之后新产生的转人工事件（报价信息齐全转人工等） */
export function getHandoffsSince(sinceTs, limit = 10) {
  try {
    return db.prepare(
      `SELECT e.id, e.jid, e.content, e.ts, c.name, c.phone, c.country, c.status, c.grade
       FROM customer_events e LEFT JOIN contacts c ON c.jid = e.jid
       WHERE e.type = 'handoff' AND e.ts > ? ORDER BY e.ts ASC LIMIT ?`
    ).all(sinceTs, limit);
  } catch { return []; }
}

// ---------- messages ----------
// 预编译语句复用：批量导入/高频轮询时避免重复编译 SQL
const stmtHasMsg = db.prepare('SELECT 1 FROM messages WHERE id = ?');
const stmtAddMsg = db.prepare(
  `INSERT INTO messages(id, jid, dir, sender, type, text, translated, media, wa_ts, ts, meta, reaction, starred, pinned, deleted, reply_to, ack, ack_ts)
   VALUES(@id, @jid, @dir, @sender, @type, @text, @translated, @media, @wa_ts, @ts, @meta, @reaction, @starred, @pinned, @deleted, @reply_to, @ack, @ack_ts)
   ON CONFLICT(id) DO NOTHING`
);
const stmtGetMsgAck = db.prepare('SELECT ack FROM messages WHERE id = ?');
const stmtSetMsgAck = db.prepare('UPDATE messages SET ack = ?, ack_ts = ? WHERE id = ?');
const pendingMsgAcks = new Map(); // 回执事件可能早于 addMessage 落库（发送返回与事件到达竞态），先暂存后补写
const stmtSetTranslated = db.prepare('UPDATE messages SET translated = ? WHERE id = ?');
const stmtMsgsByJid = db.prepare('SELECT rowid AS _rid, * FROM messages WHERE jid = ? AND COALESCE(deleted, 0) = 0 ORDER BY ts DESC, rowid DESC LIMIT ?');
const stmtAllMsgsByJid = db.prepare('SELECT * FROM messages WHERE jid = ? AND COALESCE(deleted, 0) = 0 ORDER BY ts ASC, rowid ASC LIMIT ?');
const stmtMsgsBefore = db.prepare('SELECT rowid AS _rid, * FROM messages WHERE jid = ? AND COALESCE(deleted, 0) = 0 AND (ts < ? OR (ts = ? AND rowid < ?)) ORDER BY ts DESC, rowid DESC LIMIT ?');
const stmtOldestMsgByJid = db.prepare('SELECT rowid AS _rid, * FROM messages WHERE jid = ? AND COALESCE(deleted, 0) = 0 ORDER BY ts ASC, rowid ASC LIMIT 1');
const stmtMsgAfter = db.prepare('SELECT rowid AS _rid, * FROM messages WHERE jid = ? AND COALESCE(deleted, 0) = 0 AND (ts > ? OR (ts = ? AND rowid > ?)) ORDER BY ts ASC, rowid ASC LIMIT 1');
const stmtClearUnread = db.prepare('UPDATE contacts SET unread = 0 WHERE jid = ?');
const stmtUntranslated = db.prepare(
  "SELECT id, text, ts FROM messages WHERE jid = ? AND dir = 'in' AND translated = '' AND length(text) > 1 AND substr(text, 1, 1) != '[' ORDER BY ts DESC LIMIT ?"
);
const stmtTranslateFloor = db.prepare('SELECT ts FROM messages WHERE jid = ? ORDER BY ts DESC LIMIT 1 OFFSET ?');

export function hasMessage(id) {
  return !!stmtHasMsg.get(id);
}

const inboundHooks = [];
export function registerInboundHook(fn) { if (typeof fn === 'function' && !inboundHooks.includes(fn)) inboundHooks.push(fn); }
export function addMessage(m) {
  stmtAddMsg.run({
    id: m.id, jid: m.jid, dir: m.dir, sender: m.sender, type: m.type || 'text',
    text: m.text || '', translated: m.translated || '', media: m.media || '',
    wa_ts: m.wa_ts || 0, ts: m.ts || Date.now(), meta: m.meta || '',
    reaction: m.reaction || '', starred: m.starred ? 1 : 0, pinned: m.pinned ? 1 : 0,
    deleted: m.deleted ? 1 : 0, reply_to: m.reply_to || '',
    ack: Number.isFinite(Number(m.ack)) ? Number(m.ack) : 0, ack_ts: m.ack_ts || 0,
  });
  if (m.id) {
    const p = pendingMsgAcks.get(String(m.id));
    if (p) {
      pendingMsgAcks.delete(String(m.id));
      try { setMessageAck(m.id, p.ack, p.ts); } catch {}
    }
  }
  // 入站消息即时处理停联/语言/真人/付款投诉（销售回复库注册的同步钩子；失败不影响收信）
  if (m.dir === 'in') {
    for (const fn of inboundHooks) { try { fn({ ...m }); } catch {} }
  }
}

/** 更新消息回执（单调升级：已发送1 < 已送达2 < 已读3 < 已播放4；发送失败 -1 只在未送达前生效） */
export function setMessageAck(id, ack, ts = 0) {
  if (!id) return false;
  const a = Number(ack);
  if (!Number.isFinite(a) || a === 0) return false;
  const row = stmtGetMsgAck.get(String(id));
  if (!row) {
    const prev = pendingMsgAcks.get(String(id));
    if (!prev) {
      if (pendingMsgAcks.size > 5000) pendingMsgAcks.clear();
      pendingMsgAcks.set(String(id), { ack: a, ts: ts || Date.now() });
    } else {
      // 暂存阶段同样单调升级，避免先到的已读(3)被后到的已送达(2)覆盖
      let next = prev.ack;
      if (a < 0) { if (prev.ack <= 0) next = -1; }
      else if (prev.ack < 0) next = a;
      else if (a > prev.ack) next = a;
      if (next !== prev.ack) pendingMsgAcks.set(String(id), { ack: next, ts: ts || Date.now() });
    }
    return false;
  }
  const cur = Number(row.ack) || 0;
  let next = cur;
  if (a < 0) { if (cur <= 0) next = -1; }
  else if (cur < 0) next = a; // 之前失败但后来实际送达/已读，覆盖为更高状态
  else if (a > cur) next = a;
  if (next === cur) return false;
  stmtSetMsgAck.run(next, ts || Date.now(), String(id));
  return true;
}

export function setTranslated(id, translated) {
  return stmtSetTranslated.run(translated, id); // 注意占位符顺序：SET translated = ? (1) WHERE id = ? (2)
}

const MSG_EDITABLE = new Set(['translated', 'reaction', 'starred', 'pinned', 'deleted', 'reply_to', 'text', 'meta', 'media']);
/** 局部更新一条消息（表情回应 / 星标 / 置顶 / 本地删除 / 引用） */
export function updateMessage(id, fields = {}) {
  const keys = Object.keys(fields).filter((k) => MSG_EDITABLE.has(k));
  if (!keys.length) return null;
  const sets = keys.map((k) => `${k} = ?`);
  const vals = keys.map((k) => fields[k]);
  db.prepare(`UPDATE messages SET ${sets.join(', ')} WHERE id = ?`).run(...vals, String(id));
  return getMessage(id);
}
export function setReaction(id, emoji) {
  return updateMessage(id, { reaction: String(emoji || '').slice(0, 16) });
}
export function listStarred(jid) {
  try { return db.prepare('SELECT * FROM messages WHERE jid = ? AND starred = 1 AND COALESCE(deleted,0) = 0 ORDER BY ts DESC LIMIT 100').all(jid); } catch { return []; }
}
export function listPinned(jid) {
  try { return db.prepare('SELECT * FROM messages WHERE jid = ? AND pinned = 1 AND COALESCE(deleted,0) = 0 ORDER BY ts DESC LIMIT 20').all(jid); } catch { return []; }
}

// ---------- 快捷回复模板 ----------
export function listQuickReplies() {
  try { return db.prepare('SELECT id, title, content, created_ts FROM quick_replies ORDER BY id DESC LIMIT 200').all(); } catch { return []; }
}
export function addQuickReply(title, content) {
  const c = String(content || '').trim().slice(0, 1500);
  if (!c) return null;
  const r = db.prepare('INSERT INTO quick_replies(title, content, created_ts) VALUES(?, ?, ?)').run(String(title || '').trim().slice(0, 60), c, Date.now());
  return db.prepare('SELECT id, title, content, created_ts FROM quick_replies WHERE id = ?').get(r.lastInsertRowid);
}
export function deleteQuickReply(id) {
  return db.prepare('DELETE FROM quick_replies WHERE id = ?').run(Number(id) || 0).changes > 0;
}

/** 将累计跟进次数已达到当前上限的客户统一标记为永久停止（含升级前已被旧逻辑用满次数但未写 done 的客户） */
export function markFollowupsExhausted(maxFollowups = 3) {
  try {
    const cap = Math.max(1, Math.min(10, Number(maxFollowups) || 3));
    const r = db.prepare('UPDATE contacts SET ai_followup_done = 1, ai_next_followup_at = 0 WHERE COALESCE(ai_followup_done, 0) = 0 AND COALESCE(ai_followups, 0) >= ?').run(cap);
    return Number(r.changes) || 0;
  } catch { return 0; }
}

/** AI 自动跟进调度：只取「AI 托管 + 单客开关开 + 未达设置次数上限 + 未暂停 + 已到设置沉默时间」的客户 */
export function listAiFollowupCandidates(now = Date.now(), limit = 30, maxFollowups = 3, minIdleMs = 180 * 60000) {
  try {
    const cutoff = now - Math.max(0, Number(minIdleMs) || 0);
    return db.prepare(
      `SELECT jid, ai_followups, ai_next_followup_at, last_ts FROM contacts
       WHERE status = 'ai'
         AND COALESCE(ai_followup_on, 0) = 1
         AND COALESCE(ai_followup_done, 0) = 0
         AND COALESCE(ai_followup_hold, 0) = 0
         AND COALESCE(needs_human, 0) = 0
         AND COALESCE(ai_followups, 0) < ?
         AND COALESCE(last_ts, 0) > 0 AND last_ts <= ?
         AND (COALESCE(ai_next_followup_at, 0) = 0 OR ai_next_followup_at <= ?)
         AND NOT EXISTS (SELECT 1 FROM trade_tasks t WHERE t.customer_jid = contacts.jid AND t.status = 'open')
         AND (SELECT m.dir FROM messages m WHERE m.jid = contacts.jid AND COALESCE(m.deleted, 0) = 0 ORDER BY m.ts DESC, m.rowid DESC LIMIT 1) = 'out'
       ORDER BY CASE WHEN COALESCE(ai_next_followup_at, 0) > 0 THEN ai_next_followup_at ELSE last_ts END ASC
       LIMIT ?`
    ).all(maxFollowups, cutoff, now, limit);
  } catch { return []; }
}

/** 统计某客户在 sinceTs 之后已发出的 AI 主动跟进条数（按消息 meta.followup 标记） */
export function countAiFollowupsSince(jid, sinceTs) {
  try {
    const row = db.prepare(
      `SELECT COUNT(*) AS n FROM messages
       WHERE jid = ? AND dir = 'out' AND sender = 'ai' AND ts >= ? AND COALESCE(deleted, 0) = 0
         AND meta LIKE '%"followup":1%'`
    ).get(String(jid || ''), Number(sinceTs) || 0);
    return Number(row?.n) || 0;
  } catch { return 0; }
}

/** 最近一次 AI 主动跟进的时间（ms，0=无） */
export function lastAiFollowupTs(jid) {
  try {
    const row = db.prepare(
      `SELECT MAX(ts) AS ts FROM messages
       WHERE jid = ? AND dir = 'out' AND sender = 'ai' AND COALESCE(deleted, 0) = 0
         AND meta LIKE '%"followup":1%'`
    ).get(String(jid || ''));
    return Number(row?.ts) || 0;
  } catch { return 0; }
}

export function getMessages(jid, limit = 200) {
  return stmtMsgsByJid.all(jid, limit).reverse().map(hydrateMessageQuote);
}

export function getRecentMessages(jid, limit = 16) {
  return getMessages(jid, limit);
}

/** 按需加载更早的本地消息（升序返回，带 _rid 游标；不触发手机请求、不删数据） */
export function getMessagesBefore(jid, beforeTs = 0, beforeRid = 0, limit = 100) {
  const n = Math.max(1, Math.min(300, Number(limit) || 100));
  const ts = Number(beforeTs) || 0;
  const rid = Number(beforeRid) || 0;
  try {
    return stmtMsgsBefore.all(String(jid || ''), ts, ts, rid, n).reverse().map(hydrateMessageQuote);
  } catch { return []; }
}

/** 该会话当前最早一条消息（作为向手机按需请求更早历史的锚点） */
export function getOldestMessage(jid) {
  try { return stmtOldestMsgByJid.get(String(jid || '')) || null; } catch { return null; }
}

/** 目标消息之后紧邻的一条（向手机请求历史时，用它作“比它更早”的锚点，返回批次才会包含目标消息） */
export function getMessageAfter(jid, ts = 0, rid = 0) {
  const t = Number(ts) || 0;
  const r = Number(rid) || 0;
  try { return stmtMsgAfter.get(String(jid || ''), t, t, r) || null; } catch { return null; }
}

/** 取该客户从第一条到当前的全部消息（升序、未删除、不截断文本），用于把完整对话交给 AI。 */
export function getConversationMessages(jid, limit = 20000) {
  const n = Math.max(1, Math.min(50000, Number(limit) || 20000));
  try {
    return stmtAllMsgsByJid.all(String(jid || ''), n).map(hydrateMessageQuote);
  } catch { return []; }
}

// ---------- 对话存档与 AI 复盘 ----------
const stmtLatestMsg = db.prepare("SELECT id, ts FROM messages WHERE jid = ? AND COALESCE(deleted, 0) = 0 ORDER BY ts DESC, rowid DESC LIMIT 1");
const stmtMsgCount = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE jid = ? AND COALESCE(deleted, 0) = 0 AND COALESCE(text, '') != ''");

export function listUnsavedChats(limit = 200) {
  try {
    const rows = db.prepare(
      `SELECT c.jid, c.code, c.name, c.phone, c.country, c.last_ts,
              a.last_ts AS saved_last_ts, a.last_message_id, a.last_count, a.review_status, a.saved_at
       FROM contacts c
       LEFT JOIN chat_archives a ON a.jid = c.jid
       WHERE EXISTS (SELECT 1 FROM messages m WHERE m.jid = c.jid AND COALESCE(m.deleted, 0) = 0 AND COALESCE(m.text, '') != '')
       ORDER BY c.last_ts DESC
       LIMIT ?`
    ).all(Math.max(1, Math.min(500, Number(limit) || 200)));
    const out = [];
    for (const r of rows) {
      const latest = stmtLatestMsg.get(r.jid);
      const count = stmtMsgCount.get(r.jid)?.n || 0;
      if (!latest || !count) continue;
      const unsaved = !r.saved_at || r.last_message_id !== latest.id || Number(r.last_count || 0) !== count;
      if (!unsaved) continue;
      out.push({ ...r, latest_message_id: latest.id, message_count: count });
    }
    return out;
  } catch { return []; }
}

export function getArchive(jid) {
  try { return db.prepare('SELECT * FROM chat_archives WHERE jid = ?').get(jid) || null; } catch { return null; }
}

export function findChatArchiveByName(name) {
  try {
    const n = String(name || '').trim().toLowerCase();
    if (!n) return null;
    return db.prepare('SELECT * FROM chat_archives WHERE lower(contact_name) = ? OR lower(contact_code) = ? ORDER BY last_ts DESC LIMIT 1').get(n, n) || null;
  } catch { return null; }
}

export function saveChatArchive(row) {
  const jid = String(row && row.jid || '');
  if (!jid) return null;
  const old = getArchive(jid);
  const sameReviewed = !!(old && old.last_reviewed_message_id && old.last_reviewed_message_id === row.last_message_id && old.review_status === 'reviewed');
  const status = sameReviewed ? 'reviewed' : 'pending';
  db.prepare(
    `INSERT INTO chat_archives(jid, contact_code, contact_name, saved_at, last_ts, last_message_id, last_count, transcript_json, file_path, review_status, reviewed_at, last_reviewed_message_id, review_json, ai_issue_count, rules_added)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(jid) DO UPDATE SET
       contact_code = excluded.contact_code, contact_name = excluded.contact_name,
       saved_at = excluded.saved_at, last_ts = excluded.last_ts,
       last_message_id = excluded.last_message_id, last_count = excluded.last_count,
       transcript_json = excluded.transcript_json, file_path = excluded.file_path,
       review_status = excluded.review_status,
       reviewed_at = CASE WHEN excluded.review_status = 'reviewed' THEN chat_archives.reviewed_at ELSE 0 END,
       last_reviewed_message_id = CASE WHEN excluded.review_status = 'reviewed' THEN chat_archives.last_reviewed_message_id ELSE '' END,
       review_json = CASE WHEN excluded.review_status = 'reviewed' THEN chat_archives.review_json ELSE '' END,
       ai_issue_count = CASE WHEN excluded.review_status = 'reviewed' THEN chat_archives.ai_issue_count ELSE 0 END,
       rules_added = CASE WHEN excluded.review_status = 'reviewed' THEN chat_archives.rules_added ELSE 0 END`
  ).run(
    jid, String(row.contact_code || ''), String(row.contact_name || ''), Number(row.saved_at) || Date.now(),
    Number(row.last_ts) || 0, String(row.last_message_id || ''), Number(row.last_count) || 0,
    String(row.transcript_json || '[]'), String(row.file_path || ''), status,
    sameReviewed ? (old.reviewed_at || 0) : 0,
    sameReviewed ? (old.last_reviewed_message_id || '') : '',
    sameReviewed ? (old.review_json || '') : '',
    sameReviewed ? (old.ai_issue_count || 0) : 0,
    sameReviewed ? (old.rules_added || 0) : 0
  );
  return getArchive(jid);
}

export function listChatsPendingReview(limit = 10) {
  try {
    return db.prepare(
      `SELECT * FROM chat_archives
       WHERE review_status != 'reviewed' OR last_reviewed_message_id != last_message_id
       ORDER BY last_ts DESC LIMIT ?`
    ).all(Math.max(1, Math.min(50, Number(limit) || 10)));
  } catch { return []; }
}

export function markChatReviewed(jid, { last_message_id = '', review_json = '', issue_count = 0, rules_added = 0 } = {}) {
  try {
    db.prepare(
      `UPDATE chat_archives SET review_status = 'reviewed', reviewed_at = ?, last_reviewed_message_id = ?, review_json = ?, ai_issue_count = ?, rules_added = ?
       WHERE jid = ?`
    ).run(Date.now(), String(last_message_id || ''), String(review_json || ''), Number(issue_count) || 0, Number(rules_added) || 0, jid);
    return true;
  } catch { return false; }
}

export function chatArchiveStats() {
  try {
    const a = db.prepare('SELECT COUNT(*) AS n, MAX(saved_at) AS last_saved, MAX(reviewed_at) AS last_reviewed, SUM(CASE WHEN review_status = \'reviewed\' AND last_reviewed_message_id = last_message_id THEN 1 ELSE 0 END) AS reviewed FROM chat_archives').get() || {};
    const pendingReviews = db.prepare("SELECT COUNT(*) AS n FROM chat_archives WHERE review_status != 'reviewed' OR last_reviewed_message_id != last_message_id").get()?.n || 0;
    return {
      archivedChats: a.n || 0,
      reviewedChats: a.reviewed || 0,
      pendingReviews,
      lastSavedAt: a.last_saved || 0,
      lastReviewedAt: a.last_reviewed || 0,
    };
  } catch { return { archivedChats: 0, reviewedChats: 0, pendingReviews: 0, lastSavedAt: 0, lastReviewedAt: 0 }; }
}

/** 消息文本/元数据默认长期保留（100 年）；只有显式设置正数 MSG_RETENTION_DAYS 才会按天清理，0 表示关闭 */
export function pruneOldMessages() {
  const raw = process.env.MSG_RETENTION_DAYS;
  const keepDays = raw === undefined || raw === '' ? 36500 : Number(raw);
  if (!Number.isFinite(keepDays) || keepDays <= 0) return 0;
  const cut = Date.now() - keepDays * 86400000;
  const r = db.prepare('DELETE FROM messages WHERE ts < ?').run(cut);
  return r.changes || 0;
}

/** 可安全回收的媒体文件名：对应消息 meta 已保存 WhatsApp 原始媒体描述（waMedia），回收后可向手机重新拉取 */
export function getEvictableMediaNames() {
  try {
    const rows = db.prepare(`SELECT DISTINCT media FROM messages WHERE COALESCE(media, '') <> '' AND meta LIKE '%"waMedia"%'`).all();
    return new Set(rows.map((r) => r.media).filter(Boolean));
  } catch { return new Set(); }
}

/** 媒体缓存被回收后清空对应消息的本地文件名（保留消息文本、客户资料与 meta 里的 waMedia 描述，供以后按需重新加载） */
export function clearMediaRefs(names = []) {
  const list = (Array.isArray(names) ? names : []).filter(Boolean);
  if (!list.length) return 0;
  try {
    const stmt = db.prepare("UPDATE messages SET media = '' WHERE media = ?");
    let changed = 0;
    db.transaction((arr) => {
      for (const n of arr) { try { changed += stmt.run(String(n)).changes || 0; } catch {} }
    })(list);
    return changed;
  } catch { return 0; }
}

/** 定期维护：优化查询计划 + 截断 WAL 文件，保持体积小、查询快 */
export function optimizeDb() {
  try { db.pragma('optimize'); } catch {}
  try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch {}
}

/** 历史导入后按需翻译：取该联系人最近未翻译的客户来信（只翻最近 keep 条以内，更老的不翻） */
export function getUntranslatedInbound(jid, limit = 60, keep = 300) {
  const floorRow = stmtTranslateFloor.get(jid, keep);
  const floor = floorRow ? floorRow.ts : 0;
  return stmtUntranslated.all(jid, limit).filter((r) => r.ts >= floor);
}

/** 事务包装：历史批量导入时几千条消息一次提交，比逐条提交快一个数量级 */
export function runInTransaction(fn) {
  return db.transaction(fn)();
}

/** 桌面提醒用：取某时间点之后新到的客户来信（只含客户发来的 in 消息） */
const stmtIncomingSince = db.prepare(
  `SELECT m.id, m.jid, m.text, m.translated, m.ts, c.name, c.phone, c.grade, c.needs_human
   FROM messages m LEFT JOIN contacts c ON c.jid = m.jid
   WHERE m.dir = 'in' AND m.ts > ? ORDER BY m.ts ASC LIMIT ?`
);
export function getIncomingSince(sinceTs, limit = 20) {
  return stmtIncomingSince.all(sinceTs, limit);
}

export function bumpUnread(jid) {
  db.prepare('UPDATE contacts SET unread = unread + 1 WHERE jid = ?').run(jid);
}

export function clearUnread(jid) {
  stmtClearUnread.run(jid);
}

// 每日出站计数（限速/防封）
export function bumpOutCount() {
  const day = new Date().toISOString().slice(0, 10);
  const key = `out_count_${day}`;
  const n = Number(getSetting(key) || 0) + 1;
  setSetting(key, String(n));
  return n;
}

export function getOutCountToday() {
  const day = new Date().toISOString().slice(0, 10);
  return Number(getSetting(`out_count_${day}`) || 0);
}
// ---------- 外贸单证：报价单 / 形式发票（PI） ----------
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function round4(n) { return Math.round((Number(n) || 0) * 10000) / 10000; }

function finiteClamp(v, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(max, Math.max(0, n));
}

export function sanitizeDocItems(items, opts = {}) {
  const baseCny = opts.baseCurrency === 'CNY';
  const rate = Number(opts.fxRate) > 0 && Number.isFinite(Number(opts.fxRate)) ? Math.min(1e6, Number(opts.fxRate)) : 0;
  return (Array.isArray(items) ? items : []).slice(0, 60).map((it) => {
    const qty = finiteClamp(it?.qty, 1000000);
    const unit = String(it?.unit || 'pcs').trim().slice(0, 20) || 'pcs';
    const desc = String(it?.desc || '').trim().slice(0, 200);
    const spec = String(it?.spec || '').trim().slice(0, 200);
    if (baseCny) {
      // 新版报价单：老板录入人民币单价，报价币种单价 = 人民币单价 / 汇率（1 报价币 = rate 人民币）
      let cny = Number(it?.price_cny);
      if (!Number.isFinite(cny) || it?.price_cny === undefined || it?.price_cny === null || it?.price_cny === '' || cny < 0) cny = rate > 0 ? finiteClamp(it?.price, 1e8) * rate : 0;
      cny = Math.max(0, round2(Math.min(1e8, cny)));
      const price = rate > 0 ? round4(cny / rate) : 0;
      return { desc, spec, qty, unit, price, price_cny: cny };
    }
    const price = Math.max(0, round4(finiteClamp(it?.price, 1e8)));
    const rawCny = it?.price_cny;
    const priceCny = rawCny !== undefined && rawCny !== null && rawCny !== '' && Number.isFinite(Number(rawCny)) && Number(rawCny) >= 0
      ? Math.max(0, round2(Math.min(1e8, Number(rawCny))))
      : (rate > 0 ? round2(price * rate) : 0);
    return { desc, spec, qty, unit, price, price_cny: priceCny };
  }).filter((it) => it.desc || it.qty || it.price || it.price_cny);
}

// 供打印页/复制文字报价统一使用：取单证的人民币原价（旧单证无人民币原价且无汇率时返回 null）
export function docItemCny(it, doc) {
  if (!it || !doc) return null;
  if (Number(it.price_cny) > 0) return round2(it.price_cny);
  if (Number(doc.fx_rate) > 0) return round2((Number(it.price) || 0) * Number(doc.fx_rate));
  return null;
}
export function docFreightCny(doc) {
  if (!doc) return null;
  if (Number(doc.freight_cny) > 0) return round2(doc.freight_cny);
  if (Number(doc.fx_rate) > 0) return round2((Number(doc.freight) || 0) * Number(doc.fx_rate));
  return null;
}

function nextDocNo(type) {
  const d = new Date(); const pad = (n) => String(n).padStart(2, '0');
  const ym = `${d.getFullYear()}${pad(d.getMonth() + 1)}`;
  const prefix = `${type === 'pi' ? 'PI' : 'Q'}-${ym}-`;
  const row = db.prepare('SELECT doc_no FROM docs WHERE doc_no LIKE ? ORDER BY CAST(substr(doc_no, ?) AS INTEGER) DESC LIMIT 1').get(prefix + '%',prefix.length+1);
  let seq = 1;
  if (row) { const m = String(row.doc_no).slice(prefix.length).match(/^(\d+)/); if (m) seq = Number(m[1]) + 1; }
  return prefix + String(seq).padStart(3, '0');
}

export function listDocs() {
  return db.prepare('SELECT id, type, doc_no, customer_jid, customer_name, customer_company, customer_country, currency, base_currency, fx_rate, incoterm, total, status, created_ts, updated_ts FROM docs ORDER BY updated_ts DESC LIMIT 500').all();
}
export function listDocsPage({q='',type='',status='',page=1,pageSize=50}={}) {
  page=Number(page);pageSize=Number(pageSize);
  if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100)throw Error('分页参数无效');
  if(type&&!['quotation','pi'].includes(type))throw Error('单证类型无效');
  if(status&&!['draft','sent','confirmed'].includes(status))throw Error('单证状态无效');
  q=String(q).trim();if(q.length>120)throw Error('搜索内容最多 120 个字符');
  const where=[],args=[];
  if(type){where.push('type=?');args.push(type)}
  if(status){where.push('status=?');args.push(status)}
  if(q){
    const pattern='%'+q.replace(/[\\%_]/g,'\\$&')+'%';
    where.push("(doc_no LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\' OR customer_company LIKE ? ESCAPE '\\' OR customer_country LIKE ? ESCAPE '\\' OR customer_email LIKE ? ESCAPE '\\' OR customer_phone LIKE ? ESCAPE '\\')");
    args.push(...Array(6).fill(pattern));
  }
  const filter=where.length?' WHERE '+where.join(' AND '):'';
  const total=db.prepare('SELECT count(*) n FROM docs'+filter).get(...args).n;
  const pages=Math.max(1,Math.ceil(total/pageSize));page=Math.min(page,pages);
  const docs=db.prepare('SELECT id,type,doc_no,customer_jid,customer_name,customer_company,customer_country,currency,base_currency,fx_rate,incoterm,total,status,created_ts,updated_ts FROM docs'+filter+' ORDER BY updated_ts DESC,id DESC LIMIT ? OFFSET ?').all(...args,pageSize,(page-1)*pageSize);
  return {docs,pagination:{page,pageSize,total,pages}};
}
export function listDocsByCustomer(jid, limit = 50) {
  try {
    return db.prepare('SELECT id, type, doc_no, customer_jid, customer_name, customer_company, customer_country, currency, base_currency, fx_rate, incoterm, total, status, created_ts, updated_ts FROM docs WHERE customer_jid = ? ORDER BY updated_ts DESC LIMIT ?').all(String(jid || ''), limit);
  } catch { return []; }
}

/** 启动迁移：把历史单证里的中文国家名（如“巴基斯坦”）统一改为英文，打印/文字报价不再出现中文国家 */
export function migrateDocCountries() {
  try {
    const rows = db.prepare('SELECT id, customer_country FROM docs').all();
    const upd = db.prepare('UPDATE docs SET customer_country = ?, updated_ts = ? WHERE id = ?');
    let n = 0;
    const now = Date.now();
    for (const r of rows) {
      const raw = String(r.customer_country || '');
      if (!/[\u3400-\u9fff]/.test(raw)) continue;
      const en = countryToEnglish(raw);
      if (en && en !== raw && !/[\u3400-\u9fff]/.test(en)) { upd.run(en, now, r.id); n++; }
    }
    return n;
  } catch (e) { console.warn('[db] migrateDocCountries:', e.message); return 0; }
}

export function getDoc(id) {
  const row = db.prepare('SELECT * FROM docs WHERE id = ?').get(Number(id) || 0);
  if (!row) return null;
  let items = [];
  try { items = JSON.parse(row.items_json || '[]'); } catch {}
  return { ...row, items };
}

export function saveDoc(input = {}) {
  const id = Number(input.id) || 0;
  const old = id ? getDoc(id) : null;
  if (id && !old) throw new Error('单据不存在，请刷新后重试');
  const type = input.type === 'pi' ? 'pi' : 'quotation';
  const currency = String(input.currency || 'USD').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5) || 'USD';
  const baseCurrency = input.base_currency === 'CNY' ? 'CNY' : '';
  let fxRate = finiteClamp(input.fx_rate, 1e6);
  if (baseCurrency === 'CNY') {
    if (currency === 'CNY') fxRate = 1;
    if (!(fxRate > 0)) throw new Error('缺少汇率，无法把人民币折算为报价币种');
  }
  const items = sanitizeDocItems(input.items, { baseCurrency, fxRate });
  const subtotal = round2(items.reduce((s, it) => s + it.qty * it.price, 0));
  let freightCny = Math.max(0, round2(finiteClamp(input.freight_cny, 1e9)));
  let freight;
  if (baseCurrency === 'CNY') {
    if (!(freightCny > 0)) {
      const rawFreight = finiteClamp(input.freight, 1e9);
      // 新版界面传的是人民币运费；兼容旧调用方传报价币种运费时按汇率还原人民币
      freightCny = rawFreight > 0 && fxRate > 0 && input.freight_is_cny === false ? round2(Math.min(1e9, rawFreight * fxRate)) : Math.max(0, round2(rawFreight));
    }
    freight = round2(freightCny / fxRate);
  } else {
    freight = round2(finiteClamp(input.freight, 1e9));
    freightCny = fxRate > 0 ? round2(finiteClamp(freight * fxRate, 1e9)) : freightCny;
  }
  const total = round2(subtotal + freight);
  const now = Date.now();
  const f = {
    type,
    customer_jid: String(input.customer_jid || '').slice(0, 120),
    customer_name: String(input.customer_name || '').trim().slice(0, 120),
    customer_company: String(input.customer_company || '').trim().slice(0, 160),
    customer_phone: String(input.customer_phone || '').trim().slice(0, 40),
    customer_country: countryToEnglish(String(input.customer_country || '').trim().slice(0, 80)),
    customer_email: String(input.customer_email || '').trim().slice(0, 120),
    currency,
    incoterm: String(input.incoterm || 'FOB').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6) || 'FOB',
    port: String(input.port || '').trim().slice(0, 120),
    valid_until: String(input.valid_until || '').trim().slice(0, 40),
    payment: String(input.payment || '100% before shipment').trim().slice(0, 200),
    lead_time: String(input.lead_time || 'To be confirmed').trim().slice(0, 120),
    notes: String(input.notes || '').trim().slice(0, 2000),
    items_json: JSON.stringify(items),
    freight, freight_cny: freightCny,
    subtotal, total,
    base_currency: baseCurrency,
    fx_rate: fxRate,
    fx_source: String(input.fx_source || '').slice(0, 160),
    fx_ts: Math.max(0, Number(input.fx_ts) || 0),
    status: ['draft', 'sent', 'confirmed'].includes(input.status) ? input.status : (old?.status || 'draft'),
    updated_ts: now,
  };
  if (old) {
    db.prepare(`UPDATE docs SET type=@type, customer_jid=@customer_jid, customer_name=@customer_name, customer_company=@customer_company,
      customer_phone=@customer_phone, customer_country=@customer_country, customer_email=@customer_email, currency=@currency,
      incoterm=@incoterm, port=@port, valid_until=@valid_until, payment=@payment, lead_time=@lead_time, notes=@notes,
      items_json=@items_json, freight=@freight, freight_cny=@freight_cny, subtotal=@subtotal, total=@total,
      base_currency=@base_currency, fx_rate=@fx_rate, fx_source=@fx_source, fx_ts=@fx_ts, status=@status, updated_ts=@updated_ts WHERE id=@id`).run({ ...f, id });
    return getDoc(id);
  }
  f.doc_no = nextDocNo(type);
  f.created_ts = now;
  const r = db.prepare(`INSERT INTO docs(type, doc_no, customer_jid, customer_name, customer_company, customer_phone, customer_country, customer_email,
    currency, incoterm, port, valid_until, payment, lead_time, notes, items_json, freight, freight_cny, subtotal, total,
    base_currency, fx_rate, fx_source, fx_ts, status, created_ts, updated_ts)
    VALUES(@type, @doc_no, @customer_jid, @customer_name, @customer_company, @customer_phone, @customer_country, @customer_email,
    @currency, @incoterm, @port, @valid_until, @payment, @lead_time, @notes, @items_json, @freight, @freight_cny, @subtotal, @total,
    @base_currency, @fx_rate, @fx_source, @fx_ts, @status, @created_ts, @updated_ts)`).run(f);
  return getDoc(r.lastInsertRowid);
}

export function setDocStatus(id, status) {
  if (!['draft', 'sent', 'confirmed'].includes(status)) return null;
  db.prepare('UPDATE docs SET status = ?, updated_ts = ? WHERE id = ?').run(status, Date.now(), Number(id) || 0);
  return getDoc(id);
}

export function deleteDoc(id) {
  return db.prepare('DELETE FROM docs WHERE id = ?').run(Number(id) || 0).changes > 0;
}

// ================= 多工作空间 / 用户角色 / 多 WhatsApp 账号（v0.8.0） =================

/** 把明文口令做成 scrypt 哈希（内置随机盐） */
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(pw), salt, 32).toString('hex');
  return `${salt}:${h}`;
}
export function verifyPassword(pw, stored) {
  try {
    const [salt, h] = String(stored || '').split(':');
    if (!salt || !h) return false;
    const a = Buffer.from(crypto.scryptSync(String(pw), salt, 32).toString('hex'));
    const b = Buffer.from(h);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch { return false; }
}

export const ROLES = ['owner', 'admin', 'sales', 'support', 'viewer'];
export const ROLE_LABELS = { owner: '老板', admin: '主管', sales: '业务员', support: '客服', viewer: '只读' };
export const ROLE_PERMS = {
  owner: ['*'],
  admin: ['chat', 'docs', 'trade', 'funnel', 'kb.read', 'kb.edit', 'wa.manage', 'team.manage', 'settings.write', 'data.export', 'audit.view'],
  sales: ['chat', 'docs', 'trade'],
  support: ['chat', 'docs'],
  viewer: ['chat.view', 'docs.view'],
};
/** 权限判定：带 .view 的权限允许通过基础权限或同名 .view 权限满足 */
export function roleCan(role, perm) {
  const list = ROLE_PERMS[role] || [];
  if (list.includes('*') || list.includes(perm)) return true;
  if (perm.endsWith('.view') && list.includes(perm.replace(/\.view$/, ''))) return true;
  return false;
}

// ----- 工作空间 -----
export function listWorkspaces() {
  try { return db.prepare('SELECT * FROM workspaces ORDER BY created_ts ASC').all(); } catch { return []; }
}
export function getWorkspace(id) {
  try { return db.prepare('SELECT * FROM workspaces WHERE id = ?').get(String(id || '')) || null; } catch { return null; }
}
export function upsertWorkspace({ id, name, industry = '', site = '' }) {
  const wid = String(id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
  if (!wid) throw new Error('工作空间 ID 只能包含小写字母、数字、- 和 _');
  const now = Date.now();
  const old = getWorkspace(wid);
  if (old) {
    db.prepare('UPDATE workspaces SET name = ?, industry = ?, site = ? WHERE id = ?').run(String(name || old.name), String(industry ?? old.industry ?? ''), String(site ?? old.site ?? ''), wid);
  } else {
    db.prepare('INSERT INTO workspaces(id, name, industry, site, created_ts) VALUES(?,?,?,?,?)').run(wid, String(name || wid), String(industry || ''), String(site || ''), now);
  }
  return getWorkspace(wid);
}

// ----- 用户 -----
const USER_PUBLIC = 'id, username, display_name, role, workspace_id, status, created_ts, last_login_ts';
export function listUsers() {
  try { return db.prepare(`SELECT ${USER_PUBLIC} FROM users ORDER BY id ASC`).all(); } catch { return []; }
}
export function getUserById(id) {
  try { return db.prepare(`SELECT ${USER_PUBLIC} FROM users WHERE id = ?`).get(Number(id) || 0) || null; } catch { return null; }
}
export function getUserByName(username) {
  try { return db.prepare(`SELECT ${USER_PUBLIC} FROM users WHERE username = ?`).get(String(username || '').trim()) || null; } catch { return null; }
}
export function getUserAuth(username) {
  try { return db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim()) || null; } catch { return null; }
}
export function createUser({ username, password, display_name = '', role = 'sales', workspace_id = 'default' }) {
  const un = String(username || '').trim().toLowerCase();
  if (!/^[a-z0-9_.-]{2,32}$/.test(un)) throw new Error('用户名需为 2-32 位小写字母/数字/._-');
  if (String(password || '').length < 6) throw new Error('密码至少 6 位');
  if (!ROLES.includes(role)) throw new Error('角色不合法');
  if (getUserByName(un)) throw new Error('用户名已存在');
  const ws = workspace_id === '' ? '' : (getWorkspace(workspace_id) ? workspace_id : 'default');
  const r = db.prepare('INSERT INTO users(username, pass_hash, display_name, role, workspace_id, status, created_ts) VALUES(?,?,?,?,?,1,?)')
    .run(un, hashPassword(password), String(display_name || un).slice(0, 40), role, ws, Date.now());
  return getUserById(r.lastInsertRowid);
}
export function updateUser(id, fields = {}) {
  const u = getUserById(id);
  if (!u) throw new Error('用户不存在');
  const patch = {};
  if (fields.display_name !== undefined) patch.display_name = String(fields.display_name || '').slice(0, 40);
  if (fields.role !== undefined) { if (!ROLES.includes(fields.role)) throw new Error('角色不合法'); patch.role = fields.role; }
  if (fields.workspace_id !== undefined) patch.workspace_id = fields.workspace_id === '' ? '' : (getWorkspace(fields.workspace_id) ? fields.workspace_id : 'default');
  if (fields.status !== undefined) patch.status = Number(fields.status) ? 1 : 0;
  if (fields.password) {
    if (String(fields.password).length < 6) throw new Error('密码至少 6 位');
    patch.pass_hash = hashPassword(fields.password);
  }
  const keys = Object.keys(patch);
  if (keys.length) db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k]), u.id);
  return getUserById(u.id);
}
export function deleteUser(id) {
  const u = getUserById(id);
  if (!u) return false;
  const owners = db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'owner' AND status = 1").get().n;
  if (u.role === 'owner' && owners <= 1) throw new Error('至少保留一个老板账号');
  db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  db.prepare('DELETE FROM user_wa_accounts WHERE user_id = ?').run(u.id);
  deleteUserAuthSessions(u.id);
  return true;
}
export function touchUserLogin(id) {
  try { db.prepare('UPDATE users SET last_login_ts = ? WHERE id = ?').run(Date.now(), Number(id) || 0); } catch {}
}
/** 首次启动：users 表为空时，用 .env 的 ADMIN_PASSWORD 建一个老板账号 admin（老登录方式继续可用） */
export function ensureOwnerUser(adminPassword) {
  try {
    const n = db.prepare('SELECT COUNT(*) n FROM users').get().n || 0;
    if (n > 0) return null;
    return createUser({ username: 'admin', password: adminPassword, display_name: '老板', role: 'owner', workspace_id: '' });
  } catch (e) { console.warn('[db] ensureOwnerUser:', e.message); return null; }
}
export function userWaAccountIds(userId) {
  try { return db.prepare('SELECT account_id FROM user_wa_accounts WHERE user_id = ?').all(Number(userId) || 0).map((r) => r.account_id); } catch { return []; }
}
export function setUserWaAccounts(userId, accountIds = []) {
  try {
    db.prepare('DELETE FROM user_wa_accounts WHERE user_id = ?').run(Number(userId) || 0);
    const ins = db.prepare('INSERT OR IGNORE INTO user_wa_accounts(user_id, account_id) VALUES(?, ?)');
    for (const a of accountIds) ins.run(Number(userId) || 0, String(a));
  } catch {}
}

// ----- 登录会话持久化（服务重启/发版不再把全部用户踢下线） -----
export function saveAuthSession(token, userId, exp) {
  try {
    db.prepare('INSERT INTO auth_sessions(token, user_id, exp, created_ts) VALUES(?, ?, ?, ?) ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, exp = excluded.exp')
      .run(String(token), Number(userId) || 0, Number(exp) || 0, Date.now());
  } catch (e) { console.warn('[db] saveAuthSession:', e.message); }
}
export function getAuthSession(token) {
  try { return db.prepare('SELECT token, user_id, exp, created_ts FROM auth_sessions WHERE token = ?').get(String(token || '')) || null; }
  catch { return null; }
}
export function listAuthSessions() {
  try { return db.prepare('SELECT token, user_id, exp, created_ts FROM auth_sessions WHERE exp > ?').all(Date.now()); }
  catch { return []; }
}
export function deleteAuthSession(token) {
  try { db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(String(token || '')); } catch {}
}
export function deleteUserAuthSessions(userId) {
  try { db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(Number(userId) || 0); } catch {}
}
export function purgeExpiredAuthSessions(now = Date.now()) {
  try { db.prepare('DELETE FROM auth_sessions WHERE exp <= ?').run(Number(now) || Date.now()); } catch {}
}

// ----- 总开关批量语义：关闭/打开总开关时，所有已有对话都回到「关」；只有之后新产生的对话才按新总开关初始化 -----
export function resetAllContactsAiMasterOff() {
  try {
    return db.prepare(
      "UPDATE contacts SET status = CASE WHEN status = 'closed' THEN 'closed' ELSE 'human' END, needs_human = 0, ai_followup_on = 0, ai_next_followup_at = 0 WHERE COALESCE(status, '') != 'closed' OR COALESCE(ai_followup_on, 0) != 0 OR COALESCE(ai_next_followup_at, 0) != 0"
    ).run().changes || 0;
  } catch { return 0; }
}
export function resetAllContactsFollowupMasterOff() {
  try {
    return db.prepare('UPDATE contacts SET ai_followup_on = 0, ai_next_followup_at = 0 WHERE COALESCE(ai_followup_on, 0) != 0 OR COALESCE(ai_next_followup_at, 0) != 0').run().changes || 0;
  } catch { return 0; }
}

// ----- WhatsApp 账号（每账号独立登录态 + 独立代理） -----
const WA_ACC_FIELDS = ['workspace_id', 'name', 'phone', 'auth_dir', 'proxy_type', 'proxy_host', 'proxy_port', 'proxy_user', 'proxy_pass', 'enabled', 'ai_enabled', 'daily_cap', 'last_connected_ts'];
export function listWaAccounts(workspaceId = '') {
  try {
    const rows = workspaceId
      ? db.prepare('SELECT * FROM wa_accounts WHERE workspace_id = ? ORDER BY created_ts ASC').all(workspaceId)
      : db.prepare('SELECT * FROM wa_accounts ORDER BY created_ts ASC').all();
    return rows;
  } catch { return []; }
}
export function getWaAccount(id) {
  try { return db.prepare('SELECT * FROM wa_accounts WHERE id = ?').get(String(id || 'main')) || null; } catch { return null; }
}
export function createWaAccount({ id = '', workspace_id = 'default', name = '', phone = '', auth_dir = '', proxy_type = '', proxy_host = '', proxy_port = 0, proxy_user = '', proxy_pass = '', daily_cap = 0, enabled = 1, ai_enabled = 1 }) {
  let aid = String(id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24);
  if (!aid) aid = 'wa' + Date.now().toString(36);
  if (getWaAccount(aid)) throw new Error('账号 ID 已存在');
  const ws = getWorkspace(workspace_id) ? workspace_id : 'default';
  const pt = ['', 'socks5', 'http'].includes(proxy_type) ? proxy_type : '';
  const port = Math.max(0, Math.min(65535, Number(proxy_port) || 0));
  if (pt && (!proxy_host || !port)) throw new Error('启用代理时必须填写代理地址和端口');
  db.prepare(`INSERT INTO wa_accounts(id, workspace_id, name, phone, auth_dir, proxy_type, proxy_host, proxy_port, proxy_user, proxy_pass, enabled, ai_enabled, daily_cap, created_ts)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(aid, ws, String(name || aid).slice(0, 40), String(phone || '').replace(/\D/g, ''), String(auth_dir || ''), pt, String(proxy_host || '').trim(), port, String(proxy_user || ''), String(proxy_pass || ''), enabled ? 1 : 0, ai_enabled ? 1 : 0, Math.max(0, Number(daily_cap) || 0), Date.now());
  return getWaAccount(aid);
}
export function updateWaAccount(id, fields = {}) {
  const old = getWaAccount(id);
  if (!old) throw new Error('账号不存在');
  const patch = {};
  for (const k of WA_ACC_FIELDS) if (fields[k] !== undefined) patch[k] = fields[k];
  if (patch.workspace_id !== undefined) patch.workspace_id = getWorkspace(patch.workspace_id) ? patch.workspace_id : old.workspace_id;
  if (patch.proxy_type !== undefined) patch.proxy_type = ['', 'socks5', 'http'].includes(patch.proxy_type) ? patch.proxy_type : '';
  if (patch.proxy_port !== undefined) patch.proxy_port = Math.max(0, Math.min(65535, Number(patch.proxy_port) || 0));
  if (patch.daily_cap !== undefined) patch.daily_cap = Math.max(0, Number(patch.daily_cap) || 0);
  for (const k of ['enabled', 'ai_enabled']) if (patch[k] !== undefined) patch[k] = Number(patch[k]) ? 1 : 0;
  const merged = { ...old, ...patch };
  if (merged.proxy_type && (!merged.proxy_host || !merged.proxy_port)) throw new Error('启用代理时必须填写代理地址和端口');
  const keys = Object.keys(patch);
  if (keys.length) db.prepare(`UPDATE wa_accounts SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k]), old.id);
  return getWaAccount(old.id);
}
export function deleteWaAccount(id) {
  if (String(id) === 'main') throw new Error('默认主账号不能删除');
  db.prepare('DELETE FROM wa_accounts WHERE id = ?').run(String(id));
  db.prepare('DELETE FROM user_wa_accounts WHERE account_id = ?').run(String(id));
  return true;
}
export function touchWaAccountConnected(id) {
  try { db.prepare('UPDATE wa_accounts SET last_connected_ts = ? WHERE id = ?').run(Date.now(), String(id)); } catch {}
}

/** 新客户轮询分配：按工作空间内启用中的业务员/主管顺序轮流分配；没有可分配的人返回 0（公共池） */
export function pickAssignee(workspaceId) {
  try {
    const ws = workspaceId || 'default';
    const us = db.prepare("SELECT id FROM users WHERE status = 1 AND role IN ('sales','admin') AND workspace_id = ? ORDER BY id").all(ws);
    if (!us.length) return 0;
    const key = `rr:${ws}`;
    const cur = Number(getSetting(key) || 0);
    const u = us[cur % us.length];
    setSetting(key, String((cur + 1) % us.length));
    return u.id;
  } catch { return 0; }
}

/** 数据范围条件：工作空间隔离 + 业务员只看自己名下和公共池 */
export function scopeClause(scope = {}, alias = '') {
  const p = alias ? alias + '.' : '';
  const where = [];
  const args = [];
  const accountIds = Array.isArray(scope.accountIds) ? scope.accountIds.filter(Boolean) : [];
  if (scope.workspaceId) { where.push(`COALESCE(${p}workspace_id,'default') = ?`); args.push(scope.workspaceId); }
  if (scope.ownerId) {
    if (accountIds.length) {
      // 业务员/客服绑定账号后：自己名下客户 + 公共池中来自自己绑定账号的客户
      const ph = accountIds.map(() => '?').join(',');
      where.push(`((${p}owner_user_id = ?) OR (COALESCE(${p}owner_user_id,0) = 0 AND COALESCE(${p}source_account_id,'main') IN (${ph})))`);
      args.push(Number(scope.ownerId), ...accountIds);
    } else if (scope.poolOnlyBound) {
      // 业务员未绑定任何账号：只看到明确分配给自己的客户，不再看到全工作空间公共池
      where.push(`${p}owner_user_id = ?`);
      args.push(Number(scope.ownerId));
    } else {
      where.push(`(COALESCE(${p}owner_user_id,0) = 0 OR ${p}owner_user_id = ?)`);
      args.push(Number(scope.ownerId));
    }
  } else if (accountIds.length) {
    const ph = accountIds.map(() => '?').join(',');
    where.push(`COALESCE(${p}source_account_id,'main') IN (${ph})`);
    args.push(...accountIds);
  }
  return { sql: where.length ? where.join(' AND ') : '', args };
}

// ----- 审计日志 -----
export function addAudit(user, action, target = '', detail = '') {
  try {
    db.prepare('INSERT INTO audit_logs(user_id, username, action, target, detail, ts) VALUES(?,?,?,?,?,?)').run(
      Number(user?.id) || 0, String(user?.username || 'system').slice(0, 40), String(action || '').slice(0, 60), String(target || '').slice(0, 120), String(detail || '').slice(0, 500), Date.now());
  } catch {}
}
export function listAudit(limit = 200) {
  try { return db.prepare('SELECT * FROM audit_logs ORDER BY ts DESC LIMIT ?').all(Math.max(1, Math.min(1000, Number(limit) || 200))); } catch { return []; }
}

// ----- 默认工作空间与默认主账号（幂等种子；老数据自动归到 default / main） -----
try {
  if (!getWorkspace('default')) upsertWorkspace({ id: 'default', name: 'Orient Carry 箱包', industry: 'bags', site: 'orientcarry.com' });
  if (!getWaAccount('main')) {
    db.prepare(`INSERT INTO wa_accounts(id, workspace_id, name, phone, auth_dir, proxy_type, proxy_host, proxy_port, proxy_user, proxy_pass, enabled, ai_enabled, daily_cap, created_ts)
      VALUES('main','default',?,?,?,'','',0,'','',1,1,0,?)`).run('主账号', '', config.authDir, Date.now());
  }
} catch (e) { console.warn('[db] seed workspace/wa account:', e.message); }
