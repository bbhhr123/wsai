// 销售回复库数据层：独立表 + 仅从两个正式回复库 JSON 与独立内部动作 JSON 导入。
// 不读写旧 quick_replies 表，不修改现有产品库/客户表结构。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db } from './db.js';

const now = () => Date.now();
const J = (v, d = []) => { try { return JSON.parse(v); } catch { return d; } };
const S = (v, max = 20000) => String(v ?? '').slice(0, max);

export function replySourceDir() {
  if (process.env.WSAI_REPLY_SOURCE_DIR) return path.resolve(process.env.WSAI_REPLY_SOURCE_DIR);
  const candidates = [
    path.resolve(process.cwd(), '..', 'WSAI-人工快捷回复-本地推荐交付-v2.1'),
    path.resolve(process.cwd(), 'WSAI-人工快捷回复-本地推荐交付-v2.1'),
    'H:\\出海\\WSAI-人工快捷回复-本地推荐交付-v2.1',
    path.resolve(process.cwd(), '..', 'WSAI-销售回复库-GPT内容定稿-v2.0'),
    path.resolve(process.cwd(), 'WSAI-销售回复库-GPT内容定稿-v2.0'),
    'H:\\出海\\WSAI-销售回复库-GPT内容定稿-v2.0',
    path.resolve(process.cwd(), '..', 'WSAI-销售回复库-完整交付-v1.0'),
    path.resolve(process.cwd(), 'WSAI-销售回复库-完整交付-v1.0'),
    'H:\\出海\\WSAI-销售回复库-完整交付-v1.0',
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

// ---------- schema ----------
db.exec(`
CREATE TABLE IF NOT EXISTS reply_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reply_stages (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', ord INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS reply_scenes (
  id TEXT PRIMARY KEY, scope TEXT DEFAULT '', stage_id TEXT DEFAULT '', title_zh TEXT DEFAULT '',
  keywords TEXT DEFAULT '[]', customer_example TEXT DEFAULT '', selection_notes_zh TEXT DEFAULT '', source_refs TEXT DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS reply_cards (
  workspace_id TEXT NOT NULL DEFAULT 'default', id TEXT NOT NULL, scene_id TEXT DEFAULT '', scope TEXT DEFAULT '',
  stage_id TEXT DEFAULT '', title_zh TEXT DEFAULT '', direction_zh TEXT DEFAULT '', en TEXT DEFAULT '', zh TEXT DEFAULT '',
  keywords TEXT DEFAULT '[]', use_when_zh TEXT DEFAULT '', do_not_use_when_zh TEXT DEFAULT '',
  guards TEXT DEFAULT '[]', required_variables TEXT DEFAULT '[]', asset_request TEXT DEFAULT '',
  sendable INTEGER DEFAULT 1, source_refs TEXT DEFAULT '[]', revision INTEGER DEFAULT 1,
  status TEXT DEFAULT 'seed_review', language TEXT DEFAULT 'en', approval_scope TEXT DEFAULT '',
  task_on_confirm TEXT DEFAULT '', action_type TEXT DEFAULT '', origin TEXT DEFAULT 'seed',
  seed_revision INTEGER DEFAULT 1, created_by INTEGER DEFAULT 0, updated_by INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0,
  PRIMARY KEY(workspace_id, id)
);
CREATE INDEX IF NOT EXISTS idx_reply_cards_ws ON reply_cards(workspace_id, deleted_at, scope, stage_id, status);
CREATE INDEX IF NOT EXISTS idx_reply_cards_scene ON reply_cards(workspace_id, scene_id);
CREATE TABLE IF NOT EXISTS reply_card_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, card_id TEXT NOT NULL, revision INTEGER NOT NULL,
  snapshot TEXT NOT NULL, action TEXT NOT NULL, actor INTEGER DEFAULT 0, ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reply_history_card ON reply_card_history(workspace_id, card_id, ts DESC);
CREATE TABLE IF NOT EXISTS reply_favorites (
  workspace_id TEXT NOT NULL, operator_id INTEGER NOT NULL, card_id TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(workspace_id, operator_id, card_id)
);
CREATE TABLE IF NOT EXISTS reply_recent (
  workspace_id TEXT NOT NULL, operator_id INTEGER NOT NULL, card_id TEXT NOT NULL, used_at INTEGER NOT NULL,
  PRIMARY KEY(workspace_id, operator_id, card_id)
);
CREATE TABLE IF NOT EXISTS reply_settings (
  workspace_id TEXT PRIMARY KEY, payload TEXT NOT NULL, policy_version INTEGER NOT NULL DEFAULT 1,
  approved_fields TEXT DEFAULT '{}', updated_by INTEGER DEFAULT 0, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reply_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, customer_id TEXT NOT NULL, opportunity_id TEXT DEFAULT '',
  field_key TEXT NOT NULL, value TEXT DEFAULT '', unit TEXT DEFAULT '', state TEXT DEFAULT 'unknown',
  source_message_ids TEXT DEFAULT '[]', source_record_id TEXT DEFAULT '', verified_by INTEGER DEFAULT 0,
  verified_at INTEGER DEFAULT 0, valid_until INTEGER DEFAULT 0, revision INTEGER DEFAULT 1, updated_at INTEGER NOT NULL,
  UNIQUE(workspace_id, customer_id, opportunity_id, field_key)
);
CREATE INDEX IF NOT EXISTS idx_reply_evidence_customer ON reply_evidence(workspace_id, customer_id, opportunity_id);
CREATE TABLE IF NOT EXISTS reply_drafts (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, channel_account_id TEXT DEFAULT 'sim', customer_id TEXT NOT NULL,
  opportunity_id TEXT DEFAULT '', source_card_id TEXT DEFAULT '', source_card_revision INTEGER DEFAULT 0,
  original_language TEXT DEFAULT 'zh', original_text TEXT DEFAULT '', zh_text TEXT DEFAULT '', en_text TEXT DEFAULT '',
  zh_revision INTEGER DEFAULT 1, en_revision INTEGER DEFAULT 1, paired_revision INTEGER DEFAULT 1,
  sync_status TEXT DEFAULT 'in_sync', message_watermark TEXT DEFAULT '', policy_version INTEGER DEFAULT 1,
  product_revision TEXT DEFAULT '', asset_ids TEXT DEFAULT '[]', created_by INTEGER DEFAULT 0,
  baseline_zh TEXT DEFAULT '', baseline_en TEXT DEFAULT '', risk_ack TEXT DEFAULT '',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_reply_drafts_customer ON reply_drafts(workspace_id, customer_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS reply_recommendations (
  request_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, customer_id TEXT NOT NULL, opportunity_id TEXT DEFAULT '',
  channel_account_id TEXT DEFAULT '', context_hash TEXT DEFAULT '', policy_version INTEGER DEFAULT 1,
  result TEXT NOT NULL, model_id TEXT DEFAULT 'local-lexical', usage TEXT DEFAULT '{}', expires_at INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reply_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, customer_id TEXT NOT NULL, opportunity_id TEXT DEFAULT '',
  type TEXT NOT NULL, reason TEXT DEFAULT '', evidence TEXT DEFAULT '{}', status TEXT DEFAULT 'pending',
  assignee TEXT DEFAULT '', acknowledged_at INTEGER DEFAULT 0, resolved_at INTEGER DEFAULT 0,
  pause_auto_reply INTEGER DEFAULT 0, pause_followup INTEGER DEFAULT 0, draft_id TEXT DEFAULT '',
  created_by INTEGER DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reply_tasks_open ON reply_tasks(workspace_id, status, customer_id);
CREATE TABLE IF NOT EXISTS reply_outbox (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, channel_account_id TEXT DEFAULT 'sim', customer_id TEXT NOT NULL,
  draft_id TEXT DEFAULT '', draft_revision INTEGER DEFAULT 0, idempotency_key TEXT NOT NULL UNIQUE,
  state TEXT DEFAULT 'queued', channel_message_id TEXT DEFAULT '', error TEXT DEFAULT '', attempt_count INTEGER DEFAULT 0,
  en_text TEXT DEFAULT '', asset_ids TEXT DEFAULT '[]', payload TEXT DEFAULT '{}', created_by INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, sent_at INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_reply_outbox_customer ON reply_outbox(workspace_id, customer_id, state);
CREATE TABLE IF NOT EXISTS reply_import_jobs (
  import_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, source_hash TEXT DEFAULT '', summary TEXT DEFAULT '{}',
  detail TEXT DEFAULT '{}', status TEXT DEFAULT 'preview', actor INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL, committed_at INTEGER DEFAULT 0, rolled_back_at INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS reply_import_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, import_id TEXT NOT NULL, workspace_id TEXT NOT NULL, card_id TEXT NOT NULL,
  action TEXT NOT NULL, before_json TEXT DEFAULT '', after_json TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_reply_import_changes ON reply_import_changes(import_id);
CREATE TABLE IF NOT EXISTS reply_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, actor INTEGER DEFAULT 0, action TEXT NOT NULL,
  target TEXT DEFAULT '', detail TEXT DEFAULT '{}', ip TEXT DEFAULT '', ts INTEGER NOT NULL
);
`);
// 兼容已存在的数据库：为旧 reply_drafts 表补列（只增列，不删除任何数据）
for (const [col, ddl] of [['baseline_zh', "TEXT DEFAULT ''"], ['baseline_en', "TEXT DEFAULT ''"], ['risk_ack', "TEXT DEFAULT ''"], ['context_snapshot', "TEXT DEFAULT '{}'"], ['original_zh', "TEXT DEFAULT ''"], ['original_en', "TEXT DEFAULT ''"]]) {
  try { db.exec(`ALTER TABLE reply_drafts ADD COLUMN ${col} ${ddl}`); } catch {}
}
for (const [col, ddl] of [['business_key', "TEXT DEFAULT ''"], ['content_hash', "TEXT DEFAULT ''"], ['last_review', "TEXT DEFAULT ''"]]) {
  try { db.exec(`ALTER TABLE reply_outbox ADD COLUMN ${col} ${ddl}`); } catch {}
}
for (const [col, ddl] of [['content_version', "TEXT DEFAULT ''"], ['editorial_status', "TEXT DEFAULT ''"], ['editorial_author', "TEXT DEFAULT ''"], ['business_fact_status', "TEXT DEFAULT ''"], ['auto_send', 'INTEGER DEFAULT 0'], ['question_fields', "TEXT DEFAULT '[]'"], ['next_step_zh', "TEXT DEFAULT ''"], ['sales_purpose_zh', "TEXT DEFAULT ''"], ['asset_requirement_zh', "TEXT DEFAULT ''"], ['task_trigger_zh', "TEXT DEFAULT ''"], ['use_when_rules', "TEXT DEFAULT '{}'"]]) {
  try { db.exec(`ALTER TABLE reply_cards ADD COLUMN ${col} ${ddl}`); } catch {}
}
for (const [col, ddl] of [['source_type', "TEXT DEFAULT 'operator'"], ['trusted', 'INTEGER DEFAULT 1']]) {
  try { db.exec(`ALTER TABLE reply_evidence ADD COLUMN ${col} ${ddl}`); } catch {}
}
db.exec(`
CREATE TABLE IF NOT EXISTS reply_customer_state (
  workspace_id TEXT NOT NULL, customer_id TEXT NOT NULL, last_event TEXT DEFAULT '', last_event_ts INTEGER DEFAULT 0,
  resume_after_ts INTEGER DEFAULT 0, language TEXT DEFAULT '', updated_at INTEGER NOT NULL,
  PRIMARY KEY(workspace_id, customer_id)
);
CREATE INDEX IF NOT EXISTS idx_reply_outbox_business ON reply_outbox(workspace_id, customer_id, draft_id, draft_revision);
CREATE INDEX IF NOT EXISTS idx_reply_drafts_ws_cust ON reply_drafts(workspace_id, customer_id, opportunity_id, updated_at DESC);
`);

const cardCols = [
  'scene_id', 'scope', 'stage_id', 'title_zh', 'direction_zh', 'en', 'zh', 'keywords', 'use_when_zh',
  'do_not_use_when_zh', 'guards', 'required_variables', 'asset_request', 'sendable', 'source_refs', 'revision',
  'status', 'language', 'approval_scope', 'task_on_confirm', 'action_type', 'origin', 'seed_revision',
  'content_version', 'editorial_status', 'editorial_author', 'business_fact_status', 'auto_send', 'question_fields',
  'next_step_zh', 'sales_purpose_zh', 'asset_requirement_zh', 'task_trigger_zh', 'use_when_rules',
  'created_by', 'updated_by', 'created_at', 'updated_at', 'deleted_at', 'sort_order',
];

function audit(ws, actor, action, target, detail = {}, ip = '') {
  try { db.prepare('INSERT INTO reply_audit(workspace_id,actor,action,target,detail,ip,ts) VALUES(?,?,?,?,?,?,?)').run(ws, actor || 0, action, target, JSON.stringify(detail), ip, now()); } catch {}
}

function loadOfficialFiles(dir) {
  const base = path.resolve(dir || replySourceDir());
  const v21 = fs.existsSync(path.join(base, '01-完整回复内容')) && fs.existsSync(path.join(base, '02-本地推荐配置'));
  const v2 = !v21 && fs.existsSync(path.join(base, '01-定稿内容'));
  const cdir = v21 ? '01-完整回复内容' : v2 ? '01-定稿内容' : '01-回复内容';
  const kdir = v21 ? '02-本地推荐配置' : v2 ? '02-推荐与配置' : '02-数据与配置';
  const rawDir = v21 ? path.join(base, kdir, 'v2原始契约') : path.join(base, kdir);
  const files = {
    general: path.join(base, cdir, '通用行业回复库.json'),
    bags: path.join(base, cdir, '箱包行业回复库.json'),
    actions: path.join(base, cdir, '内部动作卡.json'),
    configDir: path.join(base, kdir),
  };
  for (const f of [files.general, files.bags, files.actions]) if (!fs.existsSync(f)) throw new Error(`缺少正式数据文件：${f}`);
  const general = JSON.parse(fs.readFileSync(files.general, 'utf8'));
  const bags = JSON.parse(fs.readFileSync(files.bags, 'utf8'));
  const actions = JSON.parse(fs.readFileSync(files.actions, 'utf8'));
  if (!Array.isArray(general) || !Array.isArray(bags) || !Array.isArray(actions)) throw new Error('正式回复库 JSON 必须是数组');
  const readCfg = (name, def, fromRaw = false) => { try { return JSON.parse(fs.readFileSync(path.join(fromRaw ? rawDir : files.configDir, name), 'utf8')); } catch { return def; } };
  // v2.1：先读三份 v2.0 原卡，再在内存应用 GPT 批准的三项逐字段修正（不改源文件）
  const corrections = v21 ? (() => { try { return JSON.parse(fs.readFileSync(path.join(base, cdir, 'GPT批准的v2.1修正.json'), 'utf8')); } catch { return []; } })() : [];
  if (v21) {
    const byId = new Map();
    for (const c of [...general, ...bags, ...actions]) byId.set(String(c.id), c);
    for (const fix of corrections) {
      const c = byId.get(String(fix.card_id || ''));
      if (!c || !fix.patch) continue;
      Object.assign(c, JSON.parse(JSON.stringify(fix.patch)));
      c.editorial_author = c.editorial_author || 'GPT';
    }
  }
  const v21Scenes = v21 ? readCfg('180场景本地匹配配置.json', []) : [];
  const baseStages = readCfg('阶段与场景.json', { stages: [], scenes: [] }, v21);
  // 180 场景配置补全标题与召回短语，阶段沿用 v2 契约
  const sceneMerge = new Map((baseStages.scenes || []).map((s) => [String(s.id), { ...s }]));
  for (const s of v21Scenes) {
    const id = String(s.scene_id || s.id || ''); if (!id) continue;
    const cur = sceneMerge.get(id) || { id, scope: s.scope, stage_id: s.stage_id };
    cur.title_zh = s.title_zh || cur.title_zh || '';
    cur.scope = s.scope || cur.scope; cur.stage_id = s.stage_id || cur.stage_id;
    cur.keywords = [...new Set([...(cur.keywords || []), ...(s.search_phrases || [])])];
    if (!cur.customer_example) cur.customer_example = s.customer_example || '';
    if (!cur.selection_notes_zh) cur.selection_notes_zh = s.direction_rules ? Object.entries(s.direction_rules).map(([k, v]) => `${k}:${v}`).join('；') : '';
    sceneMerge.set(id, cur);
  }
  const stages = { stages: baseStages.stages || [], scenes: [...sceneMerge.values()] };
  const cfg = {
    stages,
    variables: v21 ? readCfg('141变量来源映射.json', []) : readCfg('变量注册表.json', []),
    guards: v21 ? readCfg('245门槛来源映射.json', []) : readCfg('门槛字典.json', []),
    gates: readCfg('全局发送门槛.json', {}, v21),
    aliases: v21 ? readCfg('箱包分类中英与映射.json', []) : readCfg('行业别名与检索词.json', {}),
    settingsSample: v21 ? readCfg('基础设置-v2.1.json', null) : readCfg('基础设置示例.json', null),
    sceneRules: v21 ? v21Scenes : readCfg('逐场景选用规则.json', []),
    dedup: readCfg('相似意图展示去重.json', [], v21),
    assetReqs: readCfg('素材类型要求.json', [], v21),
    legacyFaq: (() => { try { return JSON.parse(fs.readFileSync(path.join(base, '04-来源与审校', '旧FAQ255条分流审校.json'), 'utf8')); } catch { return []; } })(),
    cardMeta: v21 ? readCfg('540卡逐卡接入元数据.json', []) : [],
    scoreRules: v21 ? readCfg('评分规则.json', null) : null,
    intentRules: v21 ? readCfg('意图短语与反向规则.json', []) : [],
    fieldContract: v21 ? readCfg('会话事实字段契约.json', null) : null,
    branchPriority: v21 ? readCfg('关键流程分支优先级.json', []) : [],
    categories: v21 ? readCfg('箱包分类中英与映射.json', []) : [],
    varSourceMap: v21 ? readCfg('141变量来源映射.json', []) : [],
    guardSourceMap: v21 ? readCfg('245门槛来源映射.json', []) : [],
    corrections: v21 ? corrections.map((x) => ({ card_id: x.card_id, patch: x.patch, reason_zh: x.reason_zh })) : [],
    ordinaryCandidates: v21 ? (() => { try { return fs.readFileSync(path.join(files.configDir, '普通问句与无经营事实候选审核清单.csv'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).slice(1).map((l) => String(l.split(',')[0] || '').trim()).filter(Boolean); } catch { return []; } })() : [],
  };
  // 记录 v2 配置中无法识别/未支持的字段，导入时明确报告而非静默忽略
  const knownCardFields = new Set(['id','scene_id','scope','stage_id','title_zh','direction_zh','en','zh','keywords','use_when_zh','do_not_use_when_zh','guards','required_variables','asset_request','sendable','source_refs','revision','status','language','approval_scope','task_on_confirm','action_type','content_version','editorial_status','editorial_author','business_fact_status','auto_send','question_fields','next_step_zh','sales_purpose_zh','asset_requirement_zh','task_trigger_zh']);
  const unknownFields = new Set();
  for (const c of [...general, ...bags, ...actions]) for (const k of Object.keys(c || {})) if (!knownCardFields.has(k)) unknownFields.add(k);
  const digest = (arr) => crypto.createHash('sha256').update(JSON.stringify(arr)).digest('hex');
  const hash = v21
    ? crypto.createHash('sha256').update(fs.readFileSync(files.general)).update(fs.readFileSync(files.bags)).update(fs.readFileSync(files.actions)).update(JSON.stringify(corrections)).update(JSON.stringify(sceneMerge)).digest('hex')
    : crypto.createHash('sha256').update(fs.readFileSync(files.general)).update(fs.readFileSync(files.bags)).update(fs.readFileSync(files.actions)).digest('hex');
  return { base, format: v21 ? 'v2.1' : v2 ? 'v2' : 'v1', version: v21 ? '2.1' : v2 ? '2.0' : '1.0', cards: [...general, ...bags], actions, cfg, hash, unknownFields: [...unknownFields], cardHash: digest };
}

function validateSources(src) {
  const errors = [];
  const warnings = [];
  const ids = new Set();
  const sceneMap = new Map((src.cfg.stages.scenes || []).map((s) => [s.id, s]));
  const sceneIds = new Set(sceneMap.keys());
  const guardKeys = new Set((Array.isArray(src.cfg.guards) ? src.cfg.guards : []).map((g) => g.key || g.id));
  const varKeys = new Set((Array.isArray(src.cfg.variables) ? src.cfg.variables : []).map((v) => v.key || v.id));
  for (const v of varKeys) if (!String(v || '').trim()) errors.push('变量注册表存在空变量键');
  const all = [{ kind: 'card', arr: src.cards }, { kind: 'action', arr: src.actions }];
  for (const { kind, arr } of all) {
    for (const c of arr) {
      const id = String(c && c.id || '');
      if (!id) { errors.push(`${kind}: 缺少 id`); continue; }
      if (ids.has(id)) errors.push(`重复 id: ${id}`);
      ids.add(id);
      if (kind === 'card') {
        if (!['general', 'bags'].includes(c.scope)) errors.push(`${id}: 未知分类 ${c.scope}`);
        if (!c.scene_id || !sceneIds.has(c.scene_id)) errors.push(`${id}: 未知场景 ${c.scene_id}`);
        else if (sceneMap.get(c.scene_id)?.scope && c.scope && sceneMap.get(c.scene_id).scope !== c.scope) errors.push(`${id}: 分类 ${c.scope} 与场景 ${c.scene_id} 所属行业 ${sceneMap.get(c.scene_id).scope} 不一致`);
        if (!String(c.en || '').trim() || !String(c.zh || '').trim()) errors.push(`${id}: 缺少英文或中文正文`);
        // 正文中出现的占位符必须已在 required_variables 中声明并注册
        const declared = new Set(c.required_variables || []);
        for (const [fld, txt] of [['zh', c.zh], ['en', c.en]]) {
          for (const m of String(txt || '').matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)) {
            const k = m[1].trim();
            if (!declared.has(k) || !varKeys.has(k)) errors.push(`${id}: ${fld} 正文占位符未声明或未注册变量 ${k}`);
          }
        }
        if (!String(c.title_zh || '').trim()) errors.push(`${id}: 缺少中文标题`);
        for (const g of c.guards || []) if (guardKeys.size && !guardKeys.has(g)) errors.push(`${id}: 未知门槛 ${g}`);
        for (const v of c.required_variables || []) if (varKeys.size && !varKeys.has(v)) errors.push(`${id}: 未注册变量 ${v}`);
        if (!ASSET_TYPES.has(c.asset_request || '')) errors.push(`${id}: 未知素材请求 ${c.asset_request}`);
        if (!['seed_review', 'active', 'disabled'].includes(c.status || 'seed_review')) errors.push(`${id}: 非法状态 ${c.status}`);
        if (c.sendable !== true) errors.push(`${id}: 正式回复卡 sendable 必须为 true`);
      } else {
        if (!String(c.action_type || '').trim()) errors.push(`${id}: 内部动作卡缺少 action_type`);
        if (c.sendable === true) errors.push(`${id}: 内部动作卡不可发送`);
      }
    }
  }
  if (src.cards.length === 0) errors.push('回复库为空');
  if (src.actions.length === 0) warnings.push('内部动作卡为空');
  if (src.unknownFields?.length) warnings.push('来源含未识别字段（已保留在原始文件，但当前表未存储）：' + src.unknownFields.join('、'));
  return { ok: errors.length === 0, errors, warnings, stats: { cards: src.cards.length, actions: src.actions.length, scenes: sceneIds.size, stages: (src.cfg.stages.stages || []).length, format: src.format || 'v1', unknownFields: src.unknownFields || [] } };
}

export function initReplyConfig(force = false) {
  const existing = db.prepare("SELECT value FROM reply_meta WHERE key='config_version'").get();
  let src;
  try { src = loadOfficialFiles(); } catch (e) { return { error: e.message }; }
  const oldVer = existing ? J(existing.value, {}) : null;
  if (oldVer && !force && oldVer.sourceHash === src.hash && oldVer.sourceVersion === src.version) return oldVer;
  const tx = db.transaction(() => {
    const put = (k, v) => db.prepare('INSERT OR REPLACE INTO reply_meta(key,value,updated_at) VALUES(?,?,?)').run(k, JSON.stringify(v || []), now());
    put('stages', src.cfg.stages.stages || []); put('variables', src.cfg.variables || []); put('guards', src.cfg.guards || []);
    put('gates', src.cfg.gates || {}); put('aliases', src.cfg.aliases || {}); put('settings_sample', src.cfg.settingsSample || {});
    put('scene_rules', src.cfg.sceneRules || []); put('dedup_rules', src.cfg.dedup || []); put('asset_requirements', src.cfg.assetReqs || []);
    put('legacy_faq_archive', src.cfg.legacyFaq || []); put('card_metadata', src.cfg.cardMeta || []); put('score_rules', src.cfg.scoreRules || {});
    put('intent_rules', src.cfg.intentRules || []); put('field_contract', src.cfg.fieldContract || {}); put('branch_priority', src.cfg.branchPriority || []);
    put('categories', src.cfg.categories || []); put('var_source_map', src.cfg.varSourceMap || []); put('guard_source_map', src.cfg.guardSourceMap || []);
    put('content_corrections', src.cfg.corrections || []); put('ordinary_candidates', src.cfg.ordinaryCandidates || []);
    put('config_version', { at: now(), sourceHash: src.hash, sourceVersion: src.version, format: src.format, migrated_from: oldVer && oldVer.sourceVersion !== src.version ? (oldVer.sourceVersion || 'v2.0/legacy') : '' });
    db.prepare('DELETE FROM reply_stages').run();
    const st = db.prepare('INSERT INTO reply_stages(id,name,ord) VALUES(?,?,?)');
    for (const s of src.cfg.stages.stages || []) st.run(s.id, s.name || '', s.order || 0);
    db.prepare('DELETE FROM reply_scenes').run();
    const sc = db.prepare('INSERT INTO reply_scenes(id,scope,stage_id,title_zh,keywords,customer_example,selection_notes_zh,source_refs) VALUES(?,?,?,?,?,?,?,?)');
    for (const s of src.cfg.stages.scenes || []) sc.run(s.id, s.scope || '', s.stage_id || '', s.title_zh || '', JSON.stringify(s.keywords || []), s.customer_example || '', s.selection_notes_zh || '', JSON.stringify(s.source_refs || []));
  });
  tx();
  return { ok: true, sourceVersion: src.version, migrated_from: oldVer && oldVer.sourceVersion !== src.version ? (oldVer.sourceVersion || 'v2.0/legacy') : '' };
}

export function getReplyMeta() {
  const rows = db.prepare('SELECT key,value FROM reply_meta').all();
  const m = Object.fromEntries(rows.map((r) => [r.key, J(r.value, null)]));
  return {
    stages: m.stages || [], variables: m.variables || [], guards: m.guards || [], gates: m.gates || {},
    aliases: m.aliases || {}, settingsSample: m.settings_sample || null, configVersion: m.config_version || null,
    sceneRules: m.scene_rules || [], dedupRules: m.dedup_rules || [], assetRequirements: m.asset_requirements || [], legacyFaqArchive: m.legacy_faq_archive || [],
    cardMetadata: m.card_metadata || [], scoreRules: m.score_rules || {}, intentRules: m.intent_rules || [], fieldContract: m.field_contract || {},
    branchPriority: m.branch_priority || [], categories: m.categories || [], varSourceMap: m.var_source_map || [], guardSourceMap: m.guard_source_map || [],
    contentCorrections: m.content_corrections || [], ordinaryCandidates: m.ordinary_candidates || [],
  };
}

// ---------- settings ----------
export function ensureSettings(ws = 'default') {
  let row = db.prepare('SELECT * FROM reply_settings WHERE workspace_id=?').get(ws);
  if (row) return row;
  const meta = getReplyMeta();
  const sample = meta.settingsSample || {};
  const payload = {
    schema_version: sample.schema_version || '2.1', mode: 'manual_sales', auto_send: false,
    company: sample.company || { name: null, public_intro_en: null, public_intro_zh: null, sales_name: null, identity_approved: false },
    industry: sample.industry || { active: 'bags', enabled: ['general', 'bags'] },
    language: sample.language || { operator: 'zh-CN', customer_default: 'en', customer_override: true, paired_revision_review_required: true },
    policy: sample.policy || {},
    costs: sample.costs || {},
    import_defaults: sample.import_defaults || { status: 'seed_review', allow_overwrite_existing: false, preserve_legacy_quick_reply: true, resolve_unknown_guard_as: false },
    unconfigured_fields_block_send: sample.unconfigured_fields_block_send || [],
    ui: sample.ui || { customer_outbound_language: 'confirmed_customer_language', operator_bubble_show_original_zh: true, show_confirmed_english: true, retranslation_on_send: false, editing_either_language_invalidates_pair: true, automatic_recommendation_refresh: true, selection_auto_send: false, show_english_with_chinese: true, score_label_zh: '匹配分', stale_response_drop: true, preserve_unsent_draft: true, reduce_motion: false },
    ai_optional: sample.ai_optional || { translation_enabled: false, polish_enabled: false, analysis_enabled: false, provider: 'simulator', real_service_connected: false, button_visible: true },
    local_recommendation: sample.local_recommendation || { engine: 'local_rules_bm25', default_limit: 3, expand_limit: 5, auto_model_fallback: false, token_cost: 0 },
    automatic_translation: false, automatic_polish: false, automatic_analysis: false, recommendation_model_fallback: false, ai_buttons: sample.ai_buttons || { translate: true, polish: true, analyze: false },
    assets: { approved: false, catalog_url: null, categories: {}, products: {}, updated_by: 0, updated_at: 0 },
  };
  db.prepare('INSERT OR IGNORE INTO reply_settings(workspace_id,payload,policy_version,approved_fields,updated_by,updated_at) VALUES(?,?,1,?,0,?)')
    .run(ws, JSON.stringify(payload), '{}', now());
  row = db.prepare('SELECT * FROM reply_settings WHERE workspace_id=?').get(ws);
  return row;
}

export function getSettings(ws = 'default') {
  const row = ensureSettings(ws);
  let payload;
  try { payload = JSON.parse(row.payload); } catch { payload = {}; }
  return { ...payload, policy_version: row.policy_version, approved_fields: J(row.approved_fields, {}), updated_at: row.updated_at, updated_by: row.updated_by };
}
export function getSettingsStamp(ws = 'default') {
  const row = ensureSettings(ws);
  return `${row.policy_version}|${row.updated_at}|${crypto.createHash('sha1').update(String(row.payload || '')).digest('hex').slice(0, 12)}|${String(row.approved_fields || '')}`;
}
export function getCardStamp(ws = 'default') {
  const rows = db.prepare('SELECT status, COUNT(*) AS n, COALESCE(MAX(updated_at),0) AS m, COALESCE(SUM(revision),0) AS r, COALESCE(SUM(deleted_at),0) AS d FROM reply_cards WHERE workspace_id=? GROUP BY status ORDER BY status').all(ws);
  return rows.map((x) => `${x.status}:${x.n}:${x.m}:${x.r}:${x.d}`).join('|');
}

const SETTINGS_ALLOWED_TOP = ['mode', 'company', 'industry', 'language', 'policy', 'costs', 'import_defaults', 'unconfigured_fields_block_send', 'assets', 'ui', 'ai_optional', 'local_recommendation', 'ai_buttons', 'automatic_translation', 'automatic_polish', 'automatic_analysis', 'recommendation_model_fallback', 'manual_sales'];
function mergeAllowed(oldV, patchV) {
  if (patchV === null || typeof patchV !== 'object' || Array.isArray(patchV)) return patchV;
  const out = (oldV && typeof oldV === 'object' && !Array.isArray(oldV)) ? { ...oldV } : {};
  for (const [k, v] of Object.entries(patchV)) {
    if (v === null) { delete out[k]; continue; }
    out[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? mergeAllowed(out[k], v) : v;
  }
  return out;
}
function mergeAssetsSettings(oldV, patchV) {
  if (patchV === null || typeof patchV !== 'object' || Array.isArray(patchV)) return mergeAllowed(oldV, patchV);
  const out = { ...(oldV && typeof oldV === 'object' ? oldV : {}) };
  for (const [k, v] of Object.entries(patchV)) {
    if (k === 'products' || k === 'categories') {
      if (v === null) { out[k] = {}; continue; }
      if (typeof v !== 'object' || Array.isArray(v)) throw Object.assign(new Error(`${k} 必须是对象`), { status: 400 });
      // 素材映射以本次提交为完整集合：允许真正清空或删除单个产品/分类（不做旧键递归残留）
      out[k] = { ...v };
    } else if (k === 'files') {
      out[k] = Array.isArray(v) ? [...v] : [];
    } else if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = mergeAllowed(out[k], v);
    else out[k] = v;
  }
  return out;
}

export function patchSettings(ws, patch = {}, { approve = [], actor = 0 } = {}) {
  const cur = getSettings(ws);
  const next = { ...cur };
  let policyChanged = false;
  const invalidated = new Set();
  for (const k of SETTINGS_ALLOWED_TOP) {
    if (patch[k] === undefined) continue;
    if (k === 'mode') { if (!['manual_sales', 'manual_copilot'].includes(patch.mode)) throw new Error('当前只允许人工销售模式 manual_sales'); next.mode = 'manual_sales'; continue; }
    if (k === 'automatic_translation' || k === 'automatic_polish' || k === 'automatic_analysis' || k === 'recommendation_model_fallback') { next[k] = false; continue; }
    if (k === 'company' || k === 'industry' || k === 'language' || k === 'policy' || k === 'costs' || k === 'import_defaults' || k === 'assets') {
      const before = JSON.stringify(cur[k] ?? null);
      next[k] = k === 'assets' ? mergeAssetsSettings(cur[k], patch[k]) : mergeAllowed(cur[k], patch[k]);
      if (JSON.stringify(next[k] ?? null) !== before) {
        if (k === 'policy' || k === 'company' || k === 'assets') policyChanged = true;
        // 修改关键经营字段后，相关批准标记自动失效（不代替人工批准）
        if (k === 'company') { next.company.identity_approved = false; invalidated.add('identity'); }
        if (k === 'policy') { next.policy.payment_terms_approved = false; invalidated.add('payment_terms'); }
        if (k === 'assets') { next.assets.approved = false; invalidated.add('assets'); }
      }
    } else if (k === 'unconfigured_fields_block_send') {
      if (!Array.isArray(patch[k])) throw new Error('unconfigured_fields_block_send 必须是数组');
      next[k] = [...new Set(patch[k].map((x) => S(x, 80)))];
    }
  }
  next.schema_version = cur.schema_version || '1.0'; next.auto_send = false;
  const approved = { ...(cur.approved_fields || {}) };
  for (const f of invalidated) delete approved[f];
  const wants = new Set(Array.isArray(approve) ? approve : []);
  if (wants.has('identity') && !(next.company?.name && (next.company?.public_intro_en || next.company?.public_intro_zh) && next.company?.sales_name)) throw new Error('批准身份对外口径前，请先填写公司名、公开介绍和销售称呼');
  if (wants.has('payment_terms') && !(next.policy?.payment_terms_en && next.policy?.payment_terms_zh)) throw new Error('批准付款条款前，请先填写中英文付款条款');
  if (wants.has('assets') && !(next.assets?.catalog_url || Object.keys(next.assets?.categories || {}).length || Object.keys(next.assets?.products || {}).length)) throw new Error('批准素材前，请先配置至少一个目录/分类/产品素材链接');
  for (const f of wants) {
    if (!['identity', 'payment_terms', 'assets', 'policy', 'company'].includes(f)) continue;
    approved[f] = { by: actor, at: now(), policy_version: policyChanged ? Number(cur.policy_version) + 1 : Number(cur.policy_version) };
  }
  if (approved.identity) next.company = { ...(next.company || {}), identity_approved: true };
  if (approved.payment_terms) next.policy = { ...(next.policy || {}), payment_terms_approved: true };
  if (approved.assets) next.assets = { ...(next.assets || {}), approved: true, updated_at: now(), updated_by: actor };
  const pv = policyChanged ? Number(cur.policy_version) + 1 : Number(cur.policy_version);
  db.prepare('UPDATE reply_settings SET payload=?, policy_version=?, approved_fields=?, updated_by=?, updated_at=? WHERE workspace_id=?')
    .run(JSON.stringify(next), pv, JSON.stringify(approved), actor || 0, now(), ws);
  audit(ws, actor, 'settings.patch', 'settings', { policyChanged, approve, pv });
  return getSettings(ws);
}

// ---------- import / export ----------
function normalizeCard(c, kind, order = 0) {
  const isAction = kind === 'action';
  return {
    id: S(c.id, 64), scene_id: S(c.scene_id, 32), scope: S(c.scope || (isAction ? 'general' : ''), 20), stage_id: S(c.stage_id, 16),
    title_zh: S(c.title_zh, 500), direction_zh: S(c.direction_zh, 500), en: S(c.en, 8000), zh: S(c.zh, 8000),
    keywords: JSON.stringify(Array.isArray(c.keywords) ? c.keywords.map((x) => S(x, 120)) : []),
    use_when_zh: S(c.use_when_zh, 1200), do_not_use_when_zh: S(c.do_not_use_when_zh, 1200),
    guards: JSON.stringify(Array.isArray(c.guards) ? [...new Set(c.guards.map((x) => S(x, 120)))] : []),
    required_variables: JSON.stringify(Array.isArray(c.required_variables) ? [...new Set(c.required_variables.map((x) => S(x, 120)))] : []),
    asset_request: S(c.asset_request || '', 80), sendable: isAction ? 0 : 1, source_refs: JSON.stringify(Array.isArray(c.source_refs) ? c.source_refs : []),
    revision: Number(c.revision || 1), status: S(c.status || 'seed_review', 24), language: S(c.language || 'en', 20),
    approval_scope: S(c.approval_scope || '', 120), task_on_confirm: S(c.task_on_confirm || '', 40), action_type: S(c.action_type || '', 40),
    content_version: S(c.content_version || '', 20), editorial_status: S(c.editorial_status || '', 24), editorial_author: S(c.editorial_author || '', 60),
    business_fact_status: S(c.business_fact_status || '', 80), auto_send: 0,
    question_fields: JSON.stringify(Array.isArray(c.question_fields) ? [...new Set(c.question_fields.map((x) => S(x, 120)))] : []),
    next_step_zh: S(c.next_step_zh || '', 500), sales_purpose_zh: S(c.sales_purpose_zh || '', 500),
    asset_requirement_zh: S(c.asset_requirement_zh || '', 800), task_trigger_zh: S(c.task_trigger_zh || '', 800),
    use_when_rules: '{}',
    origin: 'seed', seed_revision: Number(c.revision || 1), created_by: 0, updated_by: 0, created_at: now(), updated_at: now(), deleted_at: 0, sort_order: order,
  };
}

function cardFromRow(row, favs = null) {
  if (!row) return null;
  let qfParsed = J(row.question_fields, []); if (typeof qfParsed === 'string') { try { qfParsed = JSON.parse(qfParsed); } catch { qfParsed = []; } } if (!Array.isArray(qfParsed)) qfParsed = [];
  const out = { ...row, keywords: J(row.keywords), guards: J(row.guards), required_variables: J(row.required_variables), source_refs: J(row.source_refs), question_fields: qfParsed, use_when_rules: J(row.use_when_rules, {}), sendable: !!row.sendable, auto_send: false };
  if (favs) out.favorite = favs.has(row.id);
  return out;
}

export function previewImport(ws, { sourceDir = '', actor = 0 } = {}) {
  const src = loadOfficialFiles(sourceDir);
  const v = validateSources(src);
  if (!v.ok) return { ok: false, errors: v.errors, warnings: v.warnings, stats: v.stats };
  const importId = 'imp_' + crypto.randomUUID().slice(0, 12);
  const existing = new Map(db.prepare('SELECT id,revision,origin,seed_revision,deleted_at,updated_at FROM reply_cards WHERE workspace_id=?').all(ws).map((r) => [r.id, r]));
  const items = [];
  const counts = { new: 0, update: 0, unchanged: 0, conflict: 0, deletedLocally: 0 };
  const all = [...src.cards.map((c) => ({ c, kind: 'card' })), ...src.actions.map((c) => ({ c, kind: 'action' }))];
  let order = 0;
  for (const { c, kind } of all) {
    const n = normalizeCard(c, kind, order++);
    const ex = existing.get(n.id);
    if (!ex) { counts.new++; items.push({ id: n.id, action: 'insert', next: n }); continue; }
    if (ex.deleted_at) { counts.deletedLocally++; items.push({ id: n.id, action: 'skip_deleted', reason: '本地已删除，不自动恢复' }); continue; }
    const same = Number(ex.revision) === Number(ex.seed_revision) && Number(ex.revision) === 1;
    // 比较关键内容与种子是否一致
    const current = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, n.id);
    const diffs = ['scene_id','scope','stage_id','title_zh','direction_zh','en','zh','keywords','use_when_zh','do_not_use_when_zh','guards','required_variables','asset_request','sendable','source_refs','task_on_confirm','action_type','content_version','editorial_status','editorial_author','business_fact_status','question_fields','next_step_zh','sales_purpose_zh','asset_requirement_zh','task_trigger_zh'].filter((k) => String(current[k] ?? '') !== String(n[k] ?? ''));
    if (!diffs.length) { counts.unchanged++; items.push({ id: n.id, action: 'unchanged' }); continue; }
    if (ex.origin !== 'seed' || ex.revision !== ex.seed_revision) { counts.conflict++; items.push({ id: n.id, action: 'conflict', reason: '本地卡已被人工修改，不覆盖', diffs }); continue; }
    counts.update++; items.push({ id: n.id, action: 'update', next: n, diffs, base_revision: Number(ex.revision) });
  }
  const detail = { source: src.base, source_hash: src.hash, counts, stats: v.stats, items };
  db.prepare('INSERT INTO reply_import_jobs(import_id,workspace_id,source_hash,summary,detail,status,actor,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(importId, ws, src.hash, JSON.stringify({ ...counts, ...v.stats }), JSON.stringify(detail), 'preview', actor || 0, now());
  return { ok: true, import_id: importId, source_hash: src.hash, counts, stats: v.stats, warnings: v.warnings, preview: items.filter((x) => x.action !== 'unchanged').slice(0, 80) };
}

export function commitImport(ws, { importId = '', sourceDir = '', actor = 0 } = {}) {
  const job = importId ? db.prepare('SELECT * FROM reply_import_jobs WHERE import_id=? AND workspace_id=?').get(importId, ws) : null;
  if (!job) throw new Error('导入预览不存在或已过期，请先预览');
  if (job.status !== 'preview') throw new Error('该导入批次状态不允许提交：' + job.status);
  if (job.actor && actor && Number(job.actor) !== Number(actor)) throw new Error('导入预览与当前操作员不一致');
  const detail = J(job.detail, {});
  const src = loadOfficialFiles(sourceDir || detail.source);
  if (src.hash !== job.source_hash) throw new Error('正式回复库文件已变化，请重新预览');
  const tx = db.transaction(() => {
    const importCols = ['workspace_id','id','scene_id','scope','stage_id','title_zh','direction_zh','en','zh','keywords','use_when_zh','do_not_use_when_zh','guards','required_variables','asset_request','sendable','source_refs','revision','status','language','approval_scope','task_on_confirm','action_type','content_version','editorial_status','editorial_author','business_fact_status','auto_send','question_fields','next_step_zh','sales_purpose_zh','asset_requirement_zh','task_trigger_zh','use_when_rules','origin','seed_revision','created_by','updated_by','created_at','updated_at','deleted_at','sort_order'];
    const insert = db.prepare(`INSERT INTO reply_cards(${importCols.join(',')}) VALUES(${importCols.map((c) => '@' + c).join(',')})`);
    const updateCols = importCols.filter((c) => !['workspace_id','id','revision','origin','seed_revision','created_by','created_at'].includes(c));
    const update = db.prepare(`UPDATE reply_cards SET ${updateCols.map((c) => `${c}=@${c}`).join(',')}, revision=@revision, origin='seed', seed_revision=@seed_revision, deleted_at=0 WHERE workspace_id=@workspace_id AND id=@id`);
    const hist = db.prepare('INSERT INTO reply_card_history(workspace_id,card_id,revision,snapshot,action,actor,ts) VALUES(?,?,?,?,?,?,?)');
    const change = db.prepare('INSERT INTO reply_import_changes(import_id,workspace_id,card_id,action,before_json,after_json) VALUES(?,?,?,?,?,?)');
    let inserted = 0, updated = 0;
    for (const it of detail.items || []) {
      if (it.action === 'insert') {
        if (db.prepare('SELECT 1 FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, it.id)) throw Object.assign(new Error(`预览后卡片 ${it.id} 已被其他人创建，请重新预览`), { status: 409, code: 'IMPORT_CONFLICT' });
        const n = { ...it.next, workspace_id: ws, updated_by: actor || 0 };
        insert.run(n);
        change.run(job.import_id, ws, n.id, 'insert', '', JSON.stringify(n));
        hist.run(ws, n.id, n.revision || 1, JSON.stringify(n), 'import_insert', actor || 0, now());
        inserted++;
      } else if (it.action === 'update') {
        const before = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, it.id);
        if (!before || before.deleted_at) throw Object.assign(new Error(`预览后卡片 ${it.id} 已被删除，请重新预览`), { status: 409, code: 'IMPORT_CONFLICT' });
        if (Number(before.revision) !== Number(it.base_revision ?? -1) || before.origin !== 'seed' || Number(before.revision) !== Number(before.seed_revision)) throw Object.assign(new Error(`预览后卡片 ${it.id} 已被人工修改，请重新预览`), { status: 409, code: 'IMPORT_CONFLICT' });
        const n = { ...it.next, workspace_id: ws, updated_by: actor || 0 };
        update.run(n);
        const after = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, it.id);
        change.run(job.import_id, ws, it.id, 'update', JSON.stringify(before), JSON.stringify(after));
        hist.run(ws, it.id, after.revision, JSON.stringify(after), 'import_update', actor || 0, now());
        updated++;
      }
    }
    db.prepare("UPDATE reply_import_jobs SET status='committed', committed_at=?, actor=? WHERE import_id=?").run(now(), actor || 0, job.import_id);
    audit(ws, actor, 'reply.import.commit', job.import_id, { inserted, updated, source_hash: job.source_hash });
    return { inserted, updated };
  });
  const r = tx();
  return { ok: true, import_id: job.import_id, ...r, counts: J(job.summary, {}) };
}

export function rollbackImport(ws, importId, actor = 0) {
  const job = db.prepare('SELECT * FROM reply_import_jobs WHERE import_id=? AND workspace_id=?').get(importId, ws);
  if (!job) throw new Error('导入批次不存在');
  if (job.status !== 'committed') throw new Error('只有已提交的导入批次可以回滚：' + job.status);
  const changes = db.prepare('SELECT * FROM reply_import_changes WHERE import_id=? AND workspace_id=? ORDER BY id DESC').all(importId, ws);
  const tx = db.transaction(() => {
    let restored = 0, removed = 0, kept = 0;
    for (const ch of changes) {
      const cur = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, ch.card_id);
      if (ch.action === 'insert') {
        if (cur && cur.origin === 'seed' && Number(cur.revision) === Number(cur.seed_revision)) { db.prepare('DELETE FROM reply_cards WHERE workspace_id=? AND id=?').run(ws, ch.card_id); removed++; }
        else if (cur && cur.deleted_at) { kept++; }
        // 导入后经过人工编辑的卡保留当前版本，不因回滚首批而软删除人工成果
        else if (cur) { kept++; }
      } else if (ch.action === 'update' && ch.before_json) {
        const b = J(ch.before_json, null);
        const afterSnap = J(ch.after_json, null);
        // 批次导入后又被人工继续修改：保留更新版本，不强行回退覆盖
        if (cur && afterSnap && Number(cur.revision) > Number(afterSnap.revision || 0)) { kept++; continue; }
        if (b) {
          const after = cur;
          db.prepare(`UPDATE reply_cards SET scene_id=?,scope=?,stage_id=?,title_zh=?,direction_zh=?,en=?,zh=?,keywords=?,use_when_zh=?,do_not_use_when_zh=?,guards=?,required_variables=?,asset_request=?,sendable=?,source_refs=?,status=?,language=?,approval_scope=?,task_on_confirm=?,action_type=?,content_version=?,editorial_status=?,editorial_author=?,business_fact_status=?,question_fields=?,next_step_zh=?,sales_purpose_zh=?,asset_requirement_zh=?,task_trigger_zh=?,origin=?,seed_revision=?,revision=?,updated_by=?,updated_at=?,deleted_at=? WHERE workspace_id=? AND id=?`)
            .run(b.scene_id, b.scope, b.stage_id, b.title_zh, b.direction_zh, b.en, b.zh, b.keywords, b.use_when_zh, b.do_not_use_when_zh, b.guards, b.required_variables, b.asset_request, b.sendable, b.source_refs, b.status, b.language, b.approval_scope, b.task_on_confirm, b.action_type, b.content_version || '', b.editorial_status || '', b.editorial_author || '', b.business_fact_status || '', b.question_fields || '[]', b.next_step_zh || '', b.sales_purpose_zh || '', b.asset_requirement_zh || '', b.task_trigger_zh || '', b.origin, b.seed_revision, Math.max(1, Number(b.revision)), actor || 0, now(), b.deleted_at || 0, ws, ch.card_id);
          db.prepare('INSERT INTO reply_card_history(workspace_id,card_id,revision,snapshot,action,actor,ts) VALUES(?,?,?,?,?,?,?)').run(ws, ch.card_id, Math.max(1, Number(after?.revision || b.revision)) + 1, ch.before_json, 'import_rollback', actor || 0, now());
          restored++;
        }
      }
    }
    db.prepare("UPDATE reply_import_jobs SET status='rolled_back', rolled_back_at=? WHERE import_id=?").run(now(), importId);
    audit(ws, actor, 'reply.import.rollback', importId, { restored, removed, kept_after_edit: kept });
    return { restored, removed, kept_after_edit: kept };
  });
  const r = tx();
  return { ok: true, import_id: importId, ...r };
}

export const MANUAL_QUOTE_TEMPLATE_ID = 'U-MANUAL-QUOTE-TEXT';
const MANUAL_QUOTE_TITLE = '人工报价文字模板（手动填写）';
export const MANUAL_QUOTE_TEMPLATE = {
  id: MANUAL_QUOTE_TEMPLATE_ID,
  scene_id: '',
  scope: 'general',
  stage_id: '',
  title_zh: MANUAL_QUOTE_TITLE,
  direction_zh: '仅人工填写文字报价并核对中英文；不自动核价、不发送报价文件',
  zh: '您好，以下是人工核对的文字报价：\n产品：{{manual.product}}\n币种：{{manual.currency}}\n单价：{{manual.unit_price}} / {{manual.unit}}\n数量：{{manual.quantity}}\n运费口径：{{manual.freight_terms}}\n请人工核对以上信息后再确认。',
  en: 'Hello, here is the manually checked quote in text:\nProduct: {{manual.product}}\nCurrency: {{manual.currency}}\nUnit price: {{manual.unit_price}} per {{manual.unit}}\nQuantity: {{manual.quantity}}\nFreight terms: {{manual.freight_terms}}\nPlease review these details manually before confirming.',
  keywords: ['人工报价', '手工报价', '报价文字模板', 'manual quote', 'quote text', 'unit price', 'freight terms'],
  use_when_zh: '人工已经自行核算价格，需要填写文字报价时使用。所有产品、币种、单价、单位、数量、运费口径均由人工填写并核对。',
  do_not_use_when_zh: '未人工核算价格、需要自动计算总价、需要生成/发送报价单文件或报价PDF时不要使用。',
  guards: [],
  required_variables: [],
  asset_request: '',
  sendable: 1,
  status: 'active',
  source_refs: ['SYSTEM'],
};

// 只确保一个可检索、可编辑的人工报价文字模板存在；不生成报价文件、不核价、不建审批或任务。
export function ensureManualQuoteTemplate(ws = 'default', actor = 0) {
  const existing = db.prepare('SELECT id,deleted_at FROM reply_cards WHERE workspace_id=? AND (id=? OR title_zh=?) LIMIT 1').get(ws, MANUAL_QUOTE_TEMPLATE_ID, MANUAL_QUOTE_TITLE);
  if (existing) return { ok: true, skipped: true, id: existing.id, deleted: !!existing.deleted_at };
  const row = createCard(ws, MANUAL_QUOTE_TEMPLATE, actor);
  return { ok: true, skipped: false, id: row.id };
}

export function seedReplyIfEmpty(ws = 'default', actor = 0) {
  const n = db.prepare('SELECT COUNT(*) AS n FROM reply_cards WHERE workspace_id=?').get(ws).n;
  if (n > 0) {
    let template = null;
    try { template = ensureManualQuoteTemplate(ws, actor); } catch (e) { template = { error: e.message }; }
    return { ok: true, skipped: true, count: n, manual_quote_template: template };
  }
  const src = replySourceDir();
  const p = previewImport(ws, { sourceDir: src, actor });
  if (!p.ok) throw new Error('正式回复库校验失败：' + (p.errors || []).join('; '));
  const res = commitImport(ws, { importId: p.import_id, sourceDir: src, actor });
  let template = null;
  try { template = ensureManualQuoteTemplate(ws, actor); } catch (e) { template = { error: e.message }; }
  return { ...res, manual_quote_template: template };
}

// ---------- card search / CRUD ----------
const ASSET_TYPES = new Set(['', 'category', 'catalog', 'product_images', 'product_pair_images', 'product_pair', 'product_link', 'category_with_images', 'detail_image', 'inspection_report', 'pi_document', 'candidate_image', 'product_video', 'artwork_proof', 'case_asset', 'company_profile', 'compliance_document', 'contract_document', 'measurement_image', 'quote_document', 'requested_asset']);
const STATUSES = new Set(['seed_review', 'active', 'disabled']);
const ALLOWED_ASSET = ASSET_TYPES;

function parseCardInput(body = {}) {
  const out = {};
  const strFields = ['scene_id', 'scope', 'stage_id', 'title_zh', 'direction_zh', 'en', 'zh', 'use_when_zh', 'do_not_use_when_zh', 'asset_request', 'status', 'language', 'approval_scope', 'task_on_confirm', 'action_type', 'next_step_zh', 'sales_purpose_zh', 'asset_requirement_zh', 'task_trigger_zh'];
  for (const k of strFields) if (body[k] !== undefined) out[k] = S(body[k], k === 'en' || k === 'zh' ? 8000 : 1200);
  for (const k of ['keywords', 'guards', 'required_variables', 'source_refs', 'question_fields']) {
    if (body[k] !== undefined) {
      if (!Array.isArray(body[k])) throw new Error(`${k} 必须是数组`);
      out[k] = JSON.stringify([...new Set(body[k].map((x) => S(x, 160)))]);
    }
  }
  if (body.sendable !== undefined) out.sendable = body.sendable ? 1 : 0;
  if (out.scope && !['general', 'bags'].includes(out.scope)) throw new Error('分类只能是 general 或 bags');
  if (out.status && !STATUSES.has(out.status)) throw new Error('状态只能是 seed_review / active / disabled');
  if (out.asset_request !== undefined && !ALLOWED_ASSET.has(out.asset_request)) throw new Error('未知素材类型');
  const meta = getReplyMeta();
  const guardKeys = new Set((meta.guards || []).map((g) => g.key || g.id));
  const varKeys = new Set((meta.variables || []).map((v) => v.key || v.id));
  const sceneIds = new Set(db.prepare('SELECT id FROM reply_scenes').all().map((r) => r.id));
  if (out.scene_id && sceneIds.size && !sceneIds.has(out.scene_id)) throw new Error('未知场景 ID');
  if (out.guards) for (const g of JSON.parse(out.guards)) if (guardKeys.size && !guardKeys.has(g)) throw new Error('未知门槛：' + g);
  if (out.required_variables) for (const v of JSON.parse(out.required_variables)) if (varKeys.size && !varKeys.has(v)) throw new Error('未注册变量：' + v);
  return out;
}

function snapshot(row) {
  if (!row) return '';
  const o = {}; for (const k of cardCols) o[k] = row[k]; return JSON.stringify({ workspace_id: row.workspace_id, id: row.id, ...o });
}

export function getCard(ws, id) {
  const row = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, String(id));
  return cardFromRow(row);
}

function recordHistory(ws, id, revision, action, actor) {
  const row = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, id);
  db.prepare('INSERT INTO reply_card_history(workspace_id,card_id,revision,snapshot,action,actor,ts) VALUES(?,?,?,?,?,?,?)').run(ws, id, revision, snapshot(row), action, actor || 0, now());
}

export function createCard(ws, body, actor = 0) {
  const input = parseCardInput(body);
  const id = S(body.id || `U-${crypto.randomBytes(4).toString('hex').toUpperCase()}`, 64).toUpperCase();
  if (db.prepare('SELECT 1 FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, id)) throw Object.assign(new Error('卡片 ID 已存在'), { status: 409 });
  if (!input.title_zh || !input.zh || !input.en) throw Object.assign(new Error('标题、中文、英文正文必填'), { status: 400 });
  const scene = input.scene_id ? db.prepare('SELECT * FROM reply_scenes WHERE id=?').get(input.scene_id) : null;
  const row = {
    workspace_id: ws, id, scene_id: input.scene_id || '', scope: input.scope || scene?.scope || 'general', stage_id: input.stage_id || scene?.stage_id || '',
    title_zh: input.title_zh, direction_zh: input.direction_zh || '', en: input.en, zh: input.zh, keywords: input.keywords || '[]',
    use_when_zh: input.use_when_zh || '', do_not_use_when_zh: input.do_not_use_when_zh || '', guards: input.guards || '[]', required_variables: input.required_variables || '[]',
    asset_request: input.asset_request || '', sendable: input.sendable ?? 1, source_refs: input.source_refs || '["USER"]', revision: 1,
    status: input.status || 'active', language: input.language || 'en', approval_scope: input.approval_scope || '', task_on_confirm: input.task_on_confirm || '',
    action_type: input.action_type || '', origin: 'user', seed_revision: 0, created_by: actor || 0, updated_by: actor || 0, created_at: now(), updated_at: now(), deleted_at: 0, sort_order: 9999,
    content_version: '', editorial_status: '', editorial_author: '', business_fact_status: '', auto_send: 0,
    question_fields: input.question_fields || '[]', next_step_zh: input.next_step_zh || '', sales_purpose_zh: input.sales_purpose_zh || '',
    asset_requirement_zh: input.asset_requirement_zh || '', task_trigger_zh: input.task_trigger_zh || '', use_when_rules: '{}',
  };
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO reply_cards(${cols.join(',')}) VALUES(${cols.map((c) => '@' + c).join(',')})`).run(row);
  recordHistory(ws, id, 1, 'create', actor);
  audit(ws, actor, 'reply.card.create', id, {});
  return getCard(ws, id);
}

export function updateCard(ws, id, body = {}, actor = 0, expectedRevision = 0) {
  const cur = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, String(id));
  if (!cur || cur.deleted_at) throw Object.assign(new Error('卡片不存在'), { status: 404 });
  const exp = Number(expectedRevision || body.revision || 0);
  if (exp && exp !== Number(cur.revision)) throw Object.assign(new Error('卡片已被其他人修改，请刷新后再试'), { status: 409, current: cardFromRow(cur) });
  const input = parseCardInput(body);
  const fields = Object.keys(input);
  if (!fields.length) return cardFromRow(cur);
  const sets = fields.map((f) => `${f}=?`).join(',');
  db.prepare(`UPDATE reply_cards SET ${sets}, revision=revision+1, updated_by=?, updated_at=?, origin=CASE WHEN origin='seed' THEN 'seed' ELSE 'user' END WHERE workspace_id=? AND id=?`)
    .run(...fields.map((f) => input[f]), actor || 0, now(), ws, String(id));
  const row = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, String(id));
  recordHistory(ws, id, row.revision, 'update', actor);
  audit(ws, actor, 'reply.card.update', id, { fields });
  return cardFromRow(row);
}

export function deleteCard(ws, id, actor = 0, expectedRevision = 0) {
  const cur = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, String(id));
  if (!cur || cur.deleted_at) throw Object.assign(new Error('卡片不存在'), { status: 404 });
  if (expectedRevision && Number(expectedRevision) !== Number(cur.revision)) throw Object.assign(new Error('卡片已被修改，请刷新'), { status: 409 });
  db.prepare('UPDATE reply_cards SET deleted_at=?, revision=revision+1, updated_by=?, updated_at=? WHERE workspace_id=? AND id=?').run(now(), actor || 0, now(), ws, String(id));
  recordHistory(ws, id, Number(cur.revision) + 1, 'delete', actor);
  audit(ws, actor, 'reply.card.delete', id, {});
  return { ok: true, id: String(id) };
}

export function approveOrdinaryCards(ws, ids = [], actor = 0) {
  const allow = new Set(getReplyMeta().ordinaryCandidates || []);
  const picked = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
  const rejected = picked.filter((id) => !allow.has(id));
  if (rejected.length) throw Object.assign(new Error('只能批量审核清单内的普通问句卡；含经营事实或未列入清单的卡必须逐张核场景'), { status: 400, rejected });
  const changed = []; const skipped = [];
  const tx = db.transaction(() => {
    for (const id of picked) {
      const cur = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, id);
      if (!cur || cur.deleted_at) { skipped.push({ id, reason: '不存在' }); continue; }
      if (cur.status === 'active') { skipped.push({ id, reason: '已启用' }); continue; }
      if (cur.status === 'disabled') { skipped.push({ id, reason: '已停用，需逐张确认' }); continue; }
      db.prepare("UPDATE reply_cards SET status='active', revision=revision+1, updated_by=?, updated_at=? WHERE workspace_id=? AND id=?").run(actor || 0, now(), ws, id);
      const after = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, id);
      db.prepare('INSERT INTO reply_card_history(workspace_id,card_id,revision,snapshot,action,actor,ts) VALUES(?,?,?,?,?,?,?)').run(ws, id, after.revision, JSON.stringify(after), 'bulk_approve_ordinary', actor || 0, now());
      changed.push(id);
    }
    db.prepare('DELETE FROM reply_recommendations WHERE workspace_id=?').run(ws);
    audit(ws, actor, 'reply.cards.bulk_approve_ordinary', 'cards', { changed, skipped });
  });
  tx();
  return { ok: true, changed, skipped, count: changed.length, actor };
}

export function restoreCard(ws, id, actor = 0) {
  const cur = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, String(id));
  if (!cur) throw Object.assign(new Error('卡片不存在'), { status: 404 });
  if (!cur.deleted_at) return cardFromRow(cur);
  db.prepare('UPDATE reply_cards SET deleted_at=0, revision=revision+1, updated_by=?, updated_at=? WHERE workspace_id=? AND id=?').run(actor || 0, now(), ws, String(id));
  recordHistory(ws, id, Number(cur.revision) + 1, 'restore', actor);
  return getCard(ws, id);
}

export function duplicateCard(ws, id, actor = 0) {
  const cur = getCard(ws, id);
  if (!cur) throw Object.assign(new Error('卡片不存在'), { status: 404 });
  let n = 1, nid = `${cur.id}-C${n}`;
  while (db.prepare('SELECT 1 FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, nid)) { n++; nid = `${cur.id}-C${n}`; }
  const copy = { ...cur, id: nid, title_zh: cur.title_zh + '（副本）', status: 'disabled', origin: 'user' };
  return createCard(ws, copy, actor);
}

export function listHistory(ws, id, limit = 50) {
  return db.prepare('SELECT id,card_id,revision,action,actor,ts,snapshot FROM reply_card_history WHERE workspace_id=? AND card_id=? ORDER BY ts DESC, id DESC LIMIT ?').all(ws, String(id), Math.min(200, Number(limit) || 50))
    .map((r) => ({ ...r, snapshot: J(r.snapshot, null) }));
}

export function restoreVersion(ws, id, historyId, actor = 0) {
  const h = db.prepare('SELECT * FROM reply_card_history WHERE workspace_id=? AND card_id=? AND id=?').get(ws, String(id), Number(historyId));
  if (!h) throw Object.assign(new Error('历史版本不存在'), { status: 404 });
  const snap = J(h.snapshot, null);
  if (!snap) throw new Error('历史快照损坏');
  const cur = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, String(id));
  if (!cur) throw Object.assign(new Error('卡片不存在'), { status: 404 });
  const fields = ['scene_id','scope','stage_id','title_zh','direction_zh','en','zh','keywords','use_when_zh','do_not_use_when_zh','guards','required_variables','asset_request','sendable','source_refs','status','language','approval_scope','task_on_confirm','action_type','content_version','editorial_status','editorial_author','business_fact_status','question_fields','next_step_zh','sales_purpose_zh','asset_requirement_zh','task_trigger_zh'];
  db.prepare(`UPDATE reply_cards SET ${fields.map((f) => `${f}=?`).join(',')}, revision=revision+1, updated_by=?, updated_at=?, deleted_at=? WHERE workspace_id=? AND id=?`)
    .run(...fields.map((f) => snap[f] ?? (f === 'sendable' ? 1 : '')), actor || 0, now(), snap.deleted_at || 0, ws, String(id));
  const row = db.prepare('SELECT * FROM reply_cards WHERE workspace_id=? AND id=?').get(ws, String(id));
  recordHistory(ws, id, row.revision, 'restore_version', actor);
  return cardFromRow(row);
}

// ---------- search ----------
export function tokenize(text) {
  const s = String(text || '').toLowerCase();
  const words = s.match(/[a-z0-9][a-z0-9_.+-]*/g) || [];
  const zhBlocks = s.match(/[\u4e00-\u9fff]+/g) || [];
  const out = [...words];
  for (const z of zhBlocks) {
    if (z.length === 1) out.push(z);
    else for (let i = 0; i < z.length - 1; i++) out.push(z.slice(i, i + 2));
  }
  return out;
}

const searchCache = new Map();
function getSearchIndex(ws, includeDeleted = false) {
  const key = ws + '|' + (includeDeleted ? 'all' : 'live');
  const stamp = db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(updated_at),0) AS m FROM reply_cards WHERE workspace_id=?').get(ws);
  const hit = searchCache.get(key);
  if (hit && hit.n === stamp.n && hit.m === stamp.m) return hit;
  const scenes = Object.fromEntries(db.prepare('SELECT * FROM reply_scenes').all().map((s) => [s.id, s]));
  const stages = Object.fromEntries(db.prepare('SELECT * FROM reply_stages').all().map((s) => [s.id, s]));
  const rows = db.prepare(`SELECT * FROM reply_cards WHERE workspace_id=? ${includeDeleted ? '' : 'AND deleted_at=0'}`).all(ws);
  const docs = new Map(); const df = new Map(); let totalLen = 0;
  for (const r of rows) {
    const sc = scenes[r.scene_id] || {};
    const parts = [r.en, r.title_zh, r.direction_zh, r.zh, (J(r.keywords) || []).join(' '), sc.title_zh || '', (sc.keywords || J(sc.keywords, [])).join ? (sc.keywords || []).join(' ') : (sc.keywords || ''), sc.customer_example || '', sc.selection_notes_zh || ''];
    const toks = tokenize(parts.join(' '));
    const tf = new Map(); for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    docs.set(r.id, { tf, len: toks.length });
    totalLen += toks.length;
    for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  }
  const idx = { n: stamp.n, m: stamp.m, rows: new Map(rows.map((r) => [r.id, r])), docs, df, avg: rows.length ? totalLen / rows.length : 1, scenes, stages };
  searchCache.set(key, idx);
  return idx;
}

export function searchCards(ws, params = {}, operatorId = 0) {
  const idx = getSearchIndex(ws, false);
  const q = String(params.q || '').trim();
  const scope = params.scope && ['general', 'bags'].includes(params.scope) ? params.scope : '';
  const stage = params.stage || '';
  const scene = params.scene || '';
  const status = params.status || '';
  const kind = params.kind || '';
  const favOnly = params.favorite === '1' || params.favorite === true || params.favorite === 'true';
  const pageSize = Math.max(1, Math.min(200, Number(params.pageSize || params.page_size || 50) || 50));
  const page = Math.max(1, Number(params.page || params.page_no || 1) || 1);
  const favs = new Set(db.prepare('SELECT card_id FROM reply_favorites WHERE workspace_id=? AND operator_id=?').all(ws, operatorId || 0).map((r) => r.card_id));
  const qtoks = q ? [...new Set(tokenize(q))] : [];
  const qLower = q.toLowerCase();
  const N = idx.rows.size;
  const scored = [];
  for (const [id, r] of idx.rows) {
    if (scope && r.scope !== scope) continue;
    if (stage && r.stage_id !== stage) continue;
    if (scene && r.scene_id !== scene) continue;
    if (status && r.status !== status) continue;
    if (kind === 'action' && !r.action_type) continue;
    if (kind === 'card' && r.action_type) continue;
    if (favOnly && !favs.has(id)) continue;
    let score = 0;
    if (qtoks.length) {
      const doc = idx.docs.get(id);
      for (const t of qtoks) {
        const f = doc.tf.get(t) || 0;
        if (!f) continue;
        const idf = Math.log(1 + (N - (idx.df.get(t) || 0) + 0.5) / ((idx.df.get(t) || 0) + 0.5));
        score += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * doc.len / idx.avg));
      }
      if (id.toLowerCase() === qLower) score += 100;
      if (id.toLowerCase().includes(qLower) && qLower.length >= 2) score += 8;
      const hay = `${r.id} ${r.title_zh} ${r.zh} ${r.en} ${r.keywords} ${idx.scenes[r.scene_id]?.title_zh || ''}`.toLowerCase();
      if (qLower.length >= 2 && hay.includes(qLower)) score += 4;
      // 中文连续词直接包含加分
      for (const z of (q.match(/[\u4e00-\u9fff]{2,}/g) || [])) { if (hay.includes(z)) score += 3; }
    }
    if (!qtoks.length || score > 0) scored.push({ r, score });
  }
  scored.sort((a, b) => (b.score - a.score) || String(a.r.id).localeCompare(String(b.r.id)));
  const total = scored.length;
  const list = scored.slice((page - 1) * pageSize, page * pageSize).map(({ r, score }) => ({ ...cardFromRow(r, favs), scene_title: idx.scenes[r.scene_id]?.title_zh || '', stage_name: idx.stages[r.stage_id]?.name || '', _score: q ? Math.round(score * 100) / 100 : undefined }));
  return { total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), q, items: list };
}

export function toggleFavorite(ws, operatorId, cardId, on) {
  const c = getCard(ws, cardId);
  if (!c) throw Object.assign(new Error('卡片不存在'), { status: 404 });
  const want = on === undefined ? !db.prepare('SELECT 1 FROM reply_favorites WHERE workspace_id=? AND operator_id=? AND card_id=?').get(ws, operatorId, String(cardId)) : !!on;
  if (want) db.prepare('INSERT OR REPLACE INTO reply_favorites(workspace_id,operator_id,card_id,created_at) VALUES(?,?,?,?)').run(ws, operatorId, String(cardId), now());
  else db.prepare('DELETE FROM reply_favorites WHERE workspace_id=? AND operator_id=? AND card_id=?').run(ws, operatorId, String(cardId));
  return { ok: true, favorite: want };
}

export function markRecent(ws, operatorId, cardId) {
  db.prepare('INSERT INTO reply_recent(workspace_id,operator_id,card_id,used_at) VALUES(?,?,?,?) ON CONFLICT(workspace_id,operator_id,card_id) DO UPDATE SET used_at=excluded.used_at').run(ws, operatorId, String(cardId), now());
  db.prepare('DELETE FROM reply_recent WHERE workspace_id=? AND operator_id=? AND card_id NOT IN (SELECT card_id FROM reply_recent WHERE workspace_id=? AND operator_id=? ORDER BY used_at DESC LIMIT 24)').run(ws, operatorId, ws, operatorId);
  return { ok: true };
}

export function getFavoritesAndRecent(ws, operatorId) {
  const favs = db.prepare('SELECT card_id,created_at FROM reply_favorites WHERE workspace_id=? AND operator_id=? ORDER BY created_at DESC').all(ws, operatorId);
  const recent = db.prepare('SELECT card_id,used_at FROM reply_recent WHERE workspace_id=? AND operator_id=? ORDER BY used_at DESC LIMIT 12').all(ws, operatorId);
  const load = (ids) => ids.map((x) => getCard(ws, x.card_id)).filter((c) => c && !c.deleted_at);
  return { favorites: load(favs), recent: load(recent) };
}

// ---------- export ----------
function csvCell(v) {
  let s = v === null || v === undefined ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export function exportCards(ws, { format = 'csv', scope = '', stage = '', status = '', includeDeleted = false } = {}) {
  const where = ['workspace_id=?']; const args = [ws];
  if (!includeDeleted) where.push('deleted_at=0');
  if (scope) { where.push('scope=?'); args.push(scope); }
  if (stage) { where.push('stage_id=?'); args.push(stage); }
  if (status) { where.push('status=?'); args.push(status); }
  const rows = db.prepare(`SELECT * FROM reply_cards WHERE ${where.join(' AND ')} ORDER BY id ASC`).all(...args).map((r) => cardFromRow(r));
  if (format === 'json') return { mime: 'application/json; charset=utf-8', ext: 'json', body: JSON.stringify({ schema_version: 'reply-library-export/1.0', exported_at: now(), workspace_id: ws, cards: rows }, null, 2) };
  const cols = ['id','scene_id','scope','stage_id','title_zh','direction_zh','zh','en','keywords','use_when_zh','do_not_use_when_zh','guards','required_variables','asset_request','sendable','status','language','approval_scope','task_on_confirm','action_type','source_refs','revision','origin'];
  const lines = [cols.join(',')];
  for (const r of rows) lines.push(cols.map((k) => csvCell(Array.isArray(r[k]) ? r[k] : r[k])).join(','));
  return { mime: 'text/csv; charset=utf-8', ext: 'csv', body: '\uFEFF' + lines.join('\r\n') + '\r\n' };
}

// ---------- evidence / recommendations cache ----------
// 客户级可跨商机继承的字段白名单：订单量/报价/付款/授权等商务承诺绝不跨商机继承
const CUSTOMER_INHERITABLE_RE = /^(customer\.(language|requested_language|non_english_requested|timezone|country|preferences|communication_preference|name|company)|contact\.|context\.)/i;
export function isCustomerInheritableField(key) { return CUSTOMER_INHERITABLE_RE.test(String(key || '')); }
export function isCustomerScopedField(key) { return isCustomerInheritableField(key); }
const isExpiredEvidence = (r, at = now()) => !!(Number(r.valid_until || 0) > 0 && Number(r.valid_until) <= at);
export function upsertEvidence(ws, customerId, opportunityId, items = [], actor = 0) {
  const tx = db.transaction(() => {
    for (const it of items) {
      const key = S(it.field_key || it.key, 160); if (!key) continue;
      const state = ['true', 'false', 'unknown'].includes(it.state) ? it.state : (it.value === null || it.value === undefined || it.value === '' ? 'unknown' : 'true');
      const sourceType = S(it.source_type || 'operator', 40);
      const trusted = it.trusted === 0 || it.trusted === false ? 0 : 1;
      db.prepare(`INSERT INTO reply_evidence(workspace_id,customer_id,opportunity_id,field_key,value,unit,state,source_message_ids,source_record_id,verified_by,verified_at,valid_until,source_type,trusted,revision,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)
        ON CONFLICT(workspace_id,customer_id,opportunity_id,field_key) DO UPDATE SET value=excluded.value,unit=excluded.unit,state=excluded.state,source_message_ids=excluded.source_message_ids,source_record_id=excluded.source_record_id,verified_by=excluded.verified_by,verified_at=excluded.verified_at,valid_until=excluded.valid_until,source_type=excluded.source_type,trusted=excluded.trusted,revision=reply_evidence.revision+1,updated_at=excluded.updated_at`)
        .run(ws, String(customerId), String(opportunityId || ''), key, S(it.value ?? '', 4000), S(it.unit || '', 40), state, JSON.stringify(it.source_message_ids || []), S(it.source_record_id || '', 200), it.verified_by ? actor || 0 : 0, it.verified_at || now(), Number(it.valid_until || 0), sourceType, trusted, now());
    }
  });
  tx();
  return listEvidence(ws, customerId, opportunityId);
}

export function listEvidence(ws, customerId, opportunityId = '') {
  return db.prepare('SELECT * FROM reply_evidence WHERE workspace_id=? AND customer_id=? AND opportunity_id=? ORDER BY field_key').all(ws, String(customerId), String(opportunityId || '')).map((r) => ({ ...r, source_message_ids: J(r.source_message_ids, []) }));
}

export function evidenceMap(ws, customerId, opportunityId = '', at = now()) {
  // 客户级证据只继承语言/沟通偏好/联系状态等客户属性；订单量、报价就绪、付款与授权仅属于具体商机。
  // 过期证据按 valid_until 自动失效；停联保护不可被下层商机证据覆盖为 false。
  const out = {};
  const custRows = listEvidence(ws, customerId, '').filter((r) => isCustomerInheritableField(r.field_key) && !isExpiredEvidence(r, at));
  for (const r of custRows) out[r.field_key] = r;
  if (opportunityId) {
    const oppRows = listEvidence(ws, customerId, opportunityId).filter((r) => !isExpiredEvidence(r, at));
    for (const r of oppRows) {
      const base = out[r.field_key];
      if (r.field_key === 'contact.explicit_stop' && base && base.state === 'true' && r.state !== 'true') continue;
      out[r.field_key] = r;
    }
  }
  return out;
}

// ---------- 客户级状态 / 有效事件水位 ----------
export function getCustomerState(ws, customerId) {
  let r = db.prepare('SELECT * FROM reply_customer_state WHERE workspace_id=? AND customer_id=?').get(ws, String(customerId));
  if (!r) { r = { workspace_id: ws, customer_id: String(customerId), last_event: '', last_event_ts: 0, resume_after_ts: 0, language: '', updated_at: 0 }; }
  return r;
}
export function setCustomerState(ws, customerId, patch = {}) {
  const cur = getCustomerState(ws, customerId);
  const next = { ...cur, ...patch, updated_at: now() };
  db.prepare(`INSERT INTO reply_customer_state(workspace_id,customer_id,last_event,last_event_ts,resume_after_ts,language,updated_at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(workspace_id,customer_id) DO UPDATE SET last_event=excluded.last_event,last_event_ts=excluded.last_event_ts,resume_after_ts=excluded.resume_after_ts,language=excluded.language,updated_at=excluded.updated_at`)
    .run(ws, String(customerId), S(next.last_event, 60), Number(next.last_event_ts || 0), Number(next.resume_after_ts || 0), S(next.language, 20), now());
  return getCustomerState(ws, customerId);
}

const recKey = (ws, requestId) => `${ws}::${S(requestId, 180)}`;
export function getRecommendation(ws, requestId) {
  const k = recKey(ws, requestId);
  const r = db.prepare('SELECT * FROM reply_recommendations WHERE request_id=? AND workspace_id=?').get(k, ws);
  if (!r) return null;
  return { ...r, request_id: String(requestId), result: J(r.result, null), usage: J(r.usage, {}) };
}
export function saveRecommendation(ws, row) {
  const k = recKey(ws, row.request_id);
  db.prepare(`INSERT OR REPLACE INTO reply_recommendations(request_id,workspace_id,customer_id,opportunity_id,channel_account_id,context_hash,policy_version,result,model_id,usage,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(k, ws, String(row.customer_id), String(row.opportunity_id || ''), String(row.channel_account_id || ''), String(row.context_hash || ''), Number(row.policy_version || 1), JSON.stringify(row.result), String(row.model_id || 'local-lexical'), JSON.stringify(row.usage || {}), Number(row.expires_at || 0), Number(row.created_at || now()));
}
export function deleteRecommendation(ws, requestId) {
  db.prepare('DELETE FROM reply_recommendations WHERE workspace_id=? AND request_id=?').run(ws, recKey(ws, requestId));
}

// ---------- drafts / outbox / tasks ----------
export function createDraft(ws, data = {}, actor = 0) {
  const id = 'drf_' + crypto.randomUUID().slice(0, 14);
  const t = now();
  db.prepare(`INSERT INTO reply_drafts(id,workspace_id,channel_account_id,customer_id,opportunity_id,source_card_id,source_card_revision,original_language,original_text,zh_text,en_text,zh_revision,en_revision,paired_revision,sync_status,message_watermark,policy_version,product_revision,asset_ids,created_by,created_at,updated_at,updated_by,baseline_zh,baseline_en,risk_ack,context_snapshot,original_zh,original_en) VALUES(?,?,?,?,?,?,?,?,?,?,?,1,1,1,'in_sync',?,?,?,?,?,?,?,?,?,?,'',?,?,?)`)
    .run(id, ws, S(data.channel_account_id || 'sim', 64), S(data.customer_id, 200), S(data.opportunity_id || '', 120), S(data.source_card_id || '', 64), Number(data.source_card_revision || 0), S(data.original_language || 'zh', 10), S(data.original_text ?? '', 12000), S(data.zh_text ?? '', 12000), S(data.en_text ?? '', 12000), S(data.message_watermark || '', 200), Number(data.policy_version || 1), S(data.product_revision || '', 100), JSON.stringify(data.asset_ids || []), actor || 0, t, t, actor || 0, S(data.baseline_zh ?? data.zh_text ?? '', 12000), S(data.baseline_en ?? data.en_text ?? '', 12000), S(typeof data.context_snapshot === 'string' ? data.context_snapshot : JSON.stringify(data.context_snapshot || {}), 8000), S(data.original_zh ?? data.zh_text ?? '', 12000), S(data.original_en ?? data.en_text ?? '', 12000));
  return getDraft(ws, id);
}
export function getDraft(ws, id, scope = null) {
  const r = db.prepare('SELECT * FROM reply_drafts WHERE workspace_id=? AND id=?').get(ws, String(id));
  if (!r) return null;
  if (scope && scope.customer_id && String(r.customer_id) !== String(scope.customer_id)) return null;
  if (scope && scope.opportunity_id !== undefined && scope.opportunity_id !== null && String(r.opportunity_id || '') !== String(scope.opportunity_id || '') && scope.strictOpportunity) return null;
  return { ...r, asset_ids: J(r.asset_ids, []), context_snapshot: J(r.context_snapshot, {}) };
}
export function updateDraft(ws, id, patch = {}, actor = 0) {
  const cur = getDraft(ws, id);
  if (!cur) throw Object.assign(new Error('草稿不存在'), { status: 404 });
  if (patch.zh_revision !== undefined && Number(patch.zh_revision) !== Number(cur.zh_revision)) throw Object.assign(new Error('中文草稿已被其他人修改，请刷新'), { status: 409 });
  if (patch.en_revision !== undefined && Number(patch.en_revision) !== Number(cur.en_revision)) throw Object.assign(new Error('英文草稿已被其他人修改，请刷新'), { status: 409 });
  let { zh_text, en_text, sync_status, zh_revision, en_revision, paired_revision, asset_ids, message_watermark, product_revision } = { ...cur, ...patch };
  let risk_ack = cur.risk_ack || '';
  const textChanged = (patch.zh_text !== undefined && patch.zh_text !== cur.zh_text) || (patch.en_text !== undefined && patch.en_text !== cur.en_text);
  if (patch.zh_text !== undefined && patch.zh_text !== cur.zh_text) { zh_revision = Number(cur.zh_revision) + 1; sync_status = 'zh_changed'; }
  if (patch.en_text !== undefined && patch.en_text !== cur.en_text) { en_revision = Number(cur.en_revision) + 1; sync_status = 'en_changed'; }
  if (textChanged) risk_ack = '';
  else if (patch.risk_ack !== undefined) risk_ack = String(patch.risk_ack || '');
  if (patch.mark_paired) { sync_status = 'in_sync'; paired_revision = Math.max(Number(zh_revision), Number(en_revision)); }
  db.prepare('UPDATE reply_drafts SET zh_text=?,en_text=?,zh_revision=?,en_revision=?,paired_revision=?,sync_status=?,message_watermark=?,product_revision=?,asset_ids=?,risk_ack=?,updated_by=?,updated_at=? WHERE workspace_id=? AND id=?')
    .run(S(zh_text, 12000), S(en_text, 12000), Number(zh_revision), Number(en_revision), Number(paired_revision), sync_status, S(message_watermark || '', 200), S(product_revision || '', 100), JSON.stringify(asset_ids || []), S(risk_ack, 4000), actor || 0, now(), ws, String(id));
  return getDraft(ws, id);
}

export function createOutbox(ws, data = {}, actor = 0) {
  const id = 'out_' + crypto.randomUUID().slice(0, 14);
  const t = now();
  const key = S(data.idempotency_key || (id + ':' + t), 200);
  const exKey = db.prepare('SELECT * FROM reply_outbox WHERE idempotency_key=?').get(key);
  if (exKey) {
    const sameIntent = exKey.workspace_id === ws && String(exKey.customer_id) === String(data.customer_id) && String(exKey.draft_id || '') === String(data.draft_id || '');
    if (!sameIntent) throw Object.assign(new Error('幂等键已被其他客户/草稿/工作区使用，冲突拒绝'), { status: 409, code: 'IDEMPOTENCY_CONFLICT' });
    return { ...exKey, deduped: true };
  }
  if (data.draft_id) {
    const rows = db.prepare('SELECT * FROM reply_outbox WHERE workspace_id=? AND customer_id=? AND draft_id=? AND draft_revision=? ORDER BY created_at DESC').all(ws, String(data.customer_id), String(data.draft_id), Number(data.draft_revision || 0));
    const exDraft = rows.find((r) => (!data.content_hash || String(r.content_hash || '') === String(data.content_hash)) && (() => { try { const p = JSON.parse(r.payload || '{}'); return (data.payload && data.payload.paired_revision !== undefined) ? Number(p.paired_revision || 0) === Number(data.payload.paired_revision) : true; } catch { return false; } })());
    if (exDraft) return { ...exDraft, deduped: true, same_draft_version: true };
  }
  const businessKey = S(data.business_key || [ws, data.customer_id, data.channel_account_id || 'sim', data.draft_id || '', data.draft_revision || 0].join('|'), 300);
  db.prepare(`INSERT INTO reply_outbox(id,workspace_id,channel_account_id,customer_id,draft_id,draft_revision,idempotency_key,business_key,content_hash,state,en_text,asset_ids,payload,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, ws, S(data.channel_account_id || 'sim', 64), S(data.customer_id, 200), S(data.draft_id || '', 80), Number(data.draft_revision || 0), key, businessKey, S(data.content_hash || '', 64), 'queued', S(data.en_text || '', 12000), JSON.stringify(data.asset_ids || []), JSON.stringify(data.payload || {}), actor || 0, t, t);
  return db.prepare('SELECT * FROM reply_outbox WHERE id=?').get(id);
}
export function setOutboxState(id, state, extra = {}) {
  const cur = db.prepare('SELECT * FROM reply_outbox WHERE id=?').get(id);
  if (!cur) return null;
  const payload = extra.payload !== undefined ? JSON.stringify(extra.payload) : cur.payload;
  db.prepare('UPDATE reply_outbox SET state=?, channel_message_id=?, error=?, attempt_count=attempt_count+?, sent_at=CASE WHEN ?=\'sent\' THEN ? ELSE sent_at END, payload=?, updated_at=? WHERE id=?')
    .run(state, S(extra.channel_message_id || cur.channel_message_id || '', 200), S(extra.error || '', 1000), extra.attempt ? 1 : 0, state, now(), payload, now(), id);
  return db.prepare('SELECT * FROM reply_outbox WHERE id=?').get(id);
}
export function cancelOutboxForCustomer(ws, customerId, reason = 'stopped') {
  const r = db.prepare("UPDATE reply_outbox SET state='canceled', error=?, updated_at=? WHERE workspace_id=? AND customer_id=? AND state IN ('queued','scheduled')").run(reason, now(), ws, String(customerId));
  return r.changes;
}
export function listOutbox(ws, customerId = '', limit = 50) {
  if (customerId) return db.prepare('SELECT * FROM reply_outbox WHERE workspace_id=? AND customer_id=? ORDER BY created_at DESC LIMIT ?').all(ws, String(customerId), limit);
  return db.prepare('SELECT * FROM reply_outbox WHERE workspace_id=? ORDER BY created_at DESC LIMIT ?').all(ws, limit);
}

export function createTask(ws, data = {}, actor = 0) {
  const t = now();
  const reqRev = String(data.request_revision ?? data.evidence?.request_revision ?? '');
  const evidenceIn = { ...(data.evidence && typeof data.evidence === 'object' ? data.evidence : {}) };
  if (reqRev && evidenceIn.request_revision === undefined) evidenceIn.request_revision = reqRev;
  const rows = db.prepare("SELECT * FROM reply_tasks WHERE workspace_id=? AND customer_id=? AND opportunity_id=? AND type=? AND status IN ('pending','acknowledged') ORDER BY id DESC LIMIT 20").all(ws, String(data.customer_id), String(data.opportunity_id || ''), String(data.type));
  const ex = rows.find((r) => String((J(r.evidence, {}) || {}).request_revision || '') === reqRev);
  if (ex) {
    const prev = J(ex.evidence, {});
    const merged = { ...(prev && typeof prev === 'object' ? prev : {}), ...evidenceIn };
    db.prepare('UPDATE reply_tasks SET reason=?, evidence=?, pause_auto_reply=MAX(pause_auto_reply,?), pause_followup=MAX(pause_followup,?), draft_id=CASE WHEN ?<>\'\' THEN ? ELSE draft_id END, updated_at=? WHERE workspace_id=? AND id=?')
      .run(S(data.reason || ex.reason || '', 600), JSON.stringify(merged), data.pause_auto_reply ? 1 : 0, data.pause_followup ? 1 : 0, S(data.draft_id || '', 80), S(data.draft_id || '', 80), t, ws, ex.id);
    return { ...getTask(ws, ex.id), existing: true };
  }
  const r = db.prepare(`INSERT INTO reply_tasks(workspace_id,customer_id,opportunity_id,type,reason,evidence,status,assignee,pause_auto_reply,pause_followup,draft_id,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,'pending',?,?,?,?,?,?,?)`)
    .run(ws, String(data.customer_id), String(data.opportunity_id || ''), S(data.type, 40), S(data.reason || '', 600), JSON.stringify(evidenceIn), S(data.assignee || '', 80), data.pause_auto_reply ? 1 : 0, data.pause_followup ? 1 : 0, S(data.draft_id || '', 80), actor || 0, t, t);
  return db.prepare('SELECT * FROM reply_tasks WHERE id=?').get(r.lastInsertRowid);
}
export function getTask(ws, id) { const r = db.prepare('SELECT * FROM reply_tasks WHERE workspace_id=? AND id=?').get(ws, Number(id)); return r ? { ...r, evidence: J(r.evidence, {}) } : r; }
export function listTasks(ws, { status = '', customerId = '' } = {}) {
  const where = ['workspace_id=?']; const args = [ws];
  if (status) { where.push('status=?'); args.push(status); }
  if (customerId) { where.push('customer_id=?'); args.push(String(customerId)); }
  return db.prepare(`SELECT * FROM reply_tasks WHERE ${where.join(' AND ')} ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END, id DESC LIMIT 200`).all(...args).map((r) => ({ ...r, evidence: J(r.evidence, {}) }));
}
export function acknowledgeTask(ws, id, actor = 0, assignee = '') {
  const t = getTask(ws, id); if (!t) throw Object.assign(new Error('待办不存在'), { status: 404 });
  if (t.status === 'resolved') return t; // 已结案不可仅确认改状态
  db.prepare("UPDATE reply_tasks SET status='acknowledged', assignee=CASE WHEN ?<>'' THEN ? ELSE assignee END, acknowledged_at=COALESCE(NULLIF(acknowledged_at,0),?), updated_at=? WHERE workspace_id=? AND id=?")
    .run(String(assignee || ''), String(assignee || ''), now(), now(), ws, Number(id));
  return getTask(ws, id);
}
export function resolveTask(ws, id, actor = 0, note = '') {
  const t = getTask(ws, id); if (!t) throw Object.assign(new Error('待办不存在'), { status: 404 });
  const ev = t.evidence && typeof t.evidence === 'object' ? t.evidence : {};
  db.prepare("UPDATE reply_tasks SET status='resolved', evidence=?, resolved_at=?, updated_at=? WHERE workspace_id=? AND id=?")
    .run(JSON.stringify({ ...ev, resolved_note: S(note, 500), resolved_by: actor || 0 }), now(), now(), ws, Number(id));
  try { db.prepare('DELETE FROM reception_alerts WHERE task_id=?').run(2000000000 + Number(id)); } catch {}
  return getTask(ws, id);
}

export function addAudit(ws, actor, action, target, detail = {}) { audit(ws, actor, action, target, detail); }
export function recentAudit(ws, limit = 30) { return db.prepare('SELECT * FROM reply_audit WHERE workspace_id=? ORDER BY id DESC LIMIT ?').all(ws, limit).map((r) => ({ ...r, detail: J(r.detail, {}) })); }
export function replyStats(ws) {
  const cards = db.prepare('SELECT scope,COUNT(*) AS n FROM reply_cards WHERE workspace_id=? AND deleted_at=0 GROUP BY scope').all(ws);
  const status = db.prepare('SELECT status,COUNT(*) AS n FROM reply_cards WHERE workspace_id=? AND deleted_at=0 GROUP BY status').all(ws);
  return { total: cards.reduce((a, b) => a + b.n, 0), byScope: Object.fromEntries(cards.map((r) => [r.scope, r.n])), byStatus: Object.fromEntries(status.map((r) => [r.status, r.n])), stages: db.prepare('SELECT COUNT(*) AS n FROM reply_stages').get().n, scenes: db.prepare('SELECT COUNT(*) AS n FROM reply_scenes').get().n };
}
export { loadOfficialFiles, validateSources, parseCardInput, db };