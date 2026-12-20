// SQLite 存储层（独立库文件 data/wsai.db，不与其他项目共用）
import Database from 'better-sqlite3';
import { config, ensureDirs } from './config.js';

ensureDirs();

export const db = new Database(config.dbFile);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');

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
  meta TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_messages_jid_ts ON messages(jid, ts);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT
);
`);

const DEFAULT_COMPANY = {
  name: 'Orient Carry',
  website: 'orientcarry.com',
  address: 'China',
  intro:
    'Bag manufacturer and export partner based in China. Supports OEM/ODM (logo, woven label, packaging), samples before bulk orders.',
  moqNote: '30 pcs per colour per style (MOQ negotiable for mixed styles)',
  payment: '100% before shipment',
  shipping: 'Worldwide shipping; freight quoted by the sales manager after details are confirmed',
};

export const DEFAULT_SETTINGS = {
  ai_global: '1',
  moq: '30',
  a_min_score: '5.5',
  company: JSON.stringify(DEFAULT_COMPANY),
  extra_prompt: '',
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
  return out;
}

// ---------- contacts ----------

export function phoneFromJid(jid) {
  return String(jid || '').split('@')[0].split(':')[0];
}

/** 粗略从国际区号推断国家（仅用于列表展示，聊的过程中由 AI 精修） */
const CALLING_CODES = [
  ['1', 'US/CA'], ['7', 'RU/KZ'], ['20', 'EG'], ['27', 'ZA'], ['30', 'GR'], ['31', 'NL'], ['32', 'BE'],
  ['33', 'FR'], ['34', 'ES'], ['39', 'IT'], ['44', 'UK'], ['49', 'DE'], ['52', 'MX'], ['54', 'AR'],
  ['55', 'BR'], ['56', 'CL'], ['57', 'CO'], ['58', 'VE'], ['60', 'MY'], ['62', 'ID'], ['63', 'PH'],
  ['64', 'NZ'], ['65', 'SG'], ['66', 'TH'], ['81', 'JP'], ['82', 'KR'], ['84', 'VN'], ['86', 'CN'],
  ['90', 'TR'], ['91', 'IN'], ['92', 'PK'], ['966', 'SA'], ['971', 'AE'], ['974', 'QA'], ['968', 'OM'],
  ['965', 'KW'], ['962', 'JO'], ['961', 'LB'], ['964', 'IQ'], ['212', 'MA'], ['213', 'DZ'], ['216', 'TN'],
  ['234', 'NG'], ['254', 'KE'], ['880', 'BD'], ['94', 'LK'], ['98', 'IR'], ['353', 'IE'], ['351', 'PT'],
  ['48', 'PL'], ['380', 'UA'], ['40', 'RO'], ['36', 'HU'], ['45', 'DK'], ['46', 'SE'], ['47', 'NO'],
  ['358', 'FI'], ['41', 'CH'], ['43', 'AT'], ['32', 'BE'], ['886', 'TW'], ['852', 'HK'],
];

export function countryFromPhone(phone) {
  const p = String(phone || '');
  for (const [code, name] of CALLING_CODES) {
    if (p.startsWith(code)) return name;
  }
  return '';
}

export function getContact(jid) {
  const row = db.prepare('SELECT * FROM contacts WHERE jid = ?').get(jid);
  if (!row) return null;
  return { ...row, slots: safeParse(row.slots, {}) };
}

function safeParse(s, fallback) {
  try { return JSON.parse(s); } catch { return fallback; }
}

/** 新消息到达时创建/更新联系人；返回 { contact, isNew } */
export function touchContact(jid, pushName, sourceAd) {
  const now = Date.now();
  const exists = db.prepare('SELECT jid FROM contacts WHERE jid = ?').get(jid);
  const phone = phoneFromJid(jid);
  if (!exists) {
    db.prepare(
      `INSERT INTO contacts(jid, phone, name, country, status, source_ad, created_ts, last_ts)
       VALUES(?, ?, ?, ?, 'ai', ?, ?, ?)`
    ).run(jid, phone, pushName || phone, countryFromPhone(phone), sourceAd || '', now, now);
    return { contact: getContact(jid), isNew: true };
  }
  if (pushName) db.prepare('UPDATE contacts SET name = ? WHERE jid = ?').run(pushName, jid);
  if (sourceAd) db.prepare("UPDATE contacts SET source_ad = CASE WHEN source_ad = '' THEN ? ELSE source_ad END WHERE jid = ?").run(sourceAd, jid);
  db.prepare('UPDATE contacts SET last_ts = ? WHERE jid = ?').run(now, jid);
  return { contact: getContact(jid), isNew: false };
}

export function updateContact(jid, fields) {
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

export function listContacts({ filter = 'all', q = '' } = {}) {
  let where = [];
  const args = [];
  if (filter === 'todo') where.push('needs_human = 1');
  else if (filter === 'A' || filter === 'B' || filter === 'C') { where.push('grade = ?'); args.push(filter); }
  else if (filter === 'human') where.push("status = 'human'");
  else if (filter === 'ai') where.push("status = 'ai'");
  if (q) { where.push('(name LIKE ? OR phone LIKE ? OR summary LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const sql = `SELECT * FROM contacts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY last_ts DESC LIMIT 300`;
  return db.prepare(sql).all(...args).map((r) => ({ ...r, slots: safeParse(r.slots, {}) }));
}

export function contactStats() {
  const rows = db.prepare('SELECT grade, status, needs_human, COUNT(*) AS n FROM contacts GROUP BY grade, status, needs_human').all();
  const out = { total: 0, A: 0, B: 0, C: 0, todo: 0, ai: 0, human: 0, closed: 0 };
  for (const r of rows) {
    out.total += r.n;
    if (r.grade === 'A' || r.grade === 'B' || r.grade === 'C') out[r.grade] += r.n;
    if (r.needs_human) out.todo += r.n;
    if (r.status in out) out[r.status] += r.n;
  }
  return out;
}

// ---------- messages ----------

export function hasMessage(id) {
  return !!db.prepare('SELECT id FROM messages WHERE id = ?').get(id);
}

export function addMessage(m) {
  const stmt = db.prepare(
    `INSERT INTO messages(id, jid, dir, sender, type, text, translated, media, wa_ts, ts, meta)
     VALUES(@id, @jid, @dir, @sender, @type, @text, @translated, @media, @wa_ts, @ts, @meta)
     ON CONFLICT(id) DO NOTHING`
  );
  stmt.run({
    id: m.id, jid: m.jid, dir: m.dir, sender: m.sender, type: m.type || 'text',
    text: m.text || '', translated: m.translated || '', media: m.media || '',
    wa_ts: m.wa_ts || 0, ts: m.ts || Date.now(), meta: m.meta || '',
  });
}

export function setTranslated(id, translated) {
  db.prepare('UPDATE messages SET translated = ? WHERE id = ?').run(translated, id);
}

export function getMessages(jid, limit = 200) {
  const rows = db.prepare('SELECT * FROM messages WHERE jid = ? ORDER BY ts DESC LIMIT ?').all(jid, limit);
  return rows.reverse();
}

export function getRecentMessages(jid, limit = 16) {
  return getMessages(jid, limit);
}

export function bumpUnread(jid) {
  db.prepare('UPDATE contacts SET unread = unread + 1 WHERE jid = ?').run(jid);
}

export function clearUnread(jid) {
  db.prepare('UPDATE contacts SET unread = 0 WHERE jid = ?').run(jid);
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