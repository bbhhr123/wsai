// 模型服务目录：多供应商（智谱 / 火山方舟豆包 / DeepSeek / 通义千问 / 自定义 OpenAI 兼容）
// Key 只存在服务端（数据库 kv，后台接口只返回是否已配置与末 4 位），前端永远拿不到明文 Key。
import { config } from './config.js';
import * as db from './db.js';

export const PROVIDERS = [
  {
    id: 'zhipu',
    name: '智谱 BigModel（GLM）',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    envKey: 'LLM_API_KEY',
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    models: [
      { id: 'glm-5.4', label: 'GLM-5.4（旗舰·效果最好·强制思考）' },
      { id: 'glm-5-turbo', label: 'GLM-5-Turbo（快·推荐）' },
      { id: 'glm-5.3-flash', label: 'GLM-5.3-Flash（低价·强制思考）' },
      { id: 'glm-5.3', label: 'GLM-5.3（旗舰·强制思考）' },
      { id: 'glm-5.2', label: 'GLM-5.2' },
      { id: 'glm-5.1', label: 'GLM-5.1' },
      { id: 'glm-5', label: 'GLM-5' },
      { id: 'glm-4.7', label: 'GLM-4.7（旗舰·强制思考）' },
      { id: 'glm-4.6', label: 'GLM-4.6（旗舰）' },
      { id: 'glm-4.5', label: 'GLM-4.5（均衡·推荐）' },
      { id: 'glm-4.5-air', label: 'GLM-4.5-Air（轻量·快）' },
      { id: 'glm-4.5-flash', label: 'GLM-4.5-Flash（快速·省钱）' },
      { id: 'glm-4.5-x', label: 'GLM-4.5-X（高性能）' },
      { id: 'glm-4-plus', label: 'GLM-4-Plus' },
      { id: 'glm-4-flash', label: 'GLM-4-Flash（原默认·免费）' },
      { id: 'glm-4-flash-250414', label: 'GLM-4-Flash-250414（备用）' },
    ],
  },
  {
    id: 'ark',
    name: '火山方舟 · 豆包（Doubao Seed）',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    envKey: 'ARK_API_KEY',
    keyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
    models: [
      { id: 'doubao-seed-2-0-mini-260428', label: 'Doubao-Seed-2.0-mini（LTS·性价比）' },
      { id: 'doubao-seed-2-1-lite-260915', label: 'Doubao-Seed-2.1-lite（推荐·均衡）' },
      { id: 'doubao-seed-2-1-turbo-260628', label: 'Doubao-Seed-2.1-turbo' },
      { id: 'doubao-seed-2-1-pro-260628', label: 'Doubao-Seed-2.1-pro（旗舰）' },
      { id: 'doubao-seed-2-2-turbo-261215', label: 'Doubao-Seed-2.2-turbo（最新）' },
      { id: 'doubao-seed-2-0-lite-260428', label: 'Doubao-Seed-2.0-lite' },
    ],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 深度求索',
    baseUrl: 'https://api.deepseek.com/v1',
    envKey: 'DEEPSEEK_API_KEY',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    models: [
      { id: 'deepseek-chat', label: 'DeepSeek-Chat（通用对话）' },
      { id: 'deepseek-reasoner', label: 'DeepSeek-Reasoner（推理）' },
    ],
  },
  {
    id: 'qwen',
    name: '通义千问 · 阿里云百炼（DashScope）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    envKey: 'DASHSCOPE_API_KEY',
    keyUrl: 'https://bailian.console.aliyun.com/',
    models: [
      { id: 'qwen-plus', label: 'Qwen-Plus（均衡）' },
      { id: 'qwen-max', label: 'Qwen-Max（旗舰）' },
      { id: 'qwen-turbo', label: 'Qwen-Turbo（快）' },
      { id: 'qwen-flash', label: 'Qwen-Flash（最省）' },
    ],
  },
  {
    id: 'custom',
    name: '自定义（任意 OpenAI 兼容接口）',
    baseUrl: '',
    envKey: 'CUSTOM_LLM_API_KEY',
    keyUrl: '',
    models: [],
  },
];

function parseJsonSetting(key, fallback) {
  try {
    const v = db.getSetting(key);
    if (!v) return fallback;
    const o = JSON.parse(v);
    return o && typeof o === 'object' ? o : fallback;
  } catch { return fallback; }
}

export function getKeys() {
  return parseJsonSetting('llm_keys', {});
}

/** 校验 API Key 是否明显是误填（例如把后台登录密码贴进了 Key 输入框） */
export function isSaneKey(id, raw) {
  const k = String(raw || '').trim();
  if (!k || /\s/.test(k)) return false;
  if (k === String(config.adminPassword || '')) return false;
  if (k.length < 12) return false;
  if (id === 'zhipu' && k.length < 20) return false; // 智谱 Key 实际为 30~60 位
  return true;
}

function envKeyOf(p) {
  if (!p) return '';
  if (p.id === 'zhipu') return String(process.env.LLM_API_KEY || config.llm.apiKey || '').trim();
  return String(process.env[p.envKey] || '').trim();
}

/** 某供应商可用的全部候选 Key（去重；DB 中误填/异常 Key 会被忽略并回退 .env） */
export function keyCandidates(p) {
  if (!p) return [];
  const out = [];
  const add = (k) => { const s = String(k || '').trim(); if (s && isSaneKey(p.id, s) && !out.includes(s)) out.push(s); };
  const dbKey = getKeys()[p.id];
  if (dbKey && isSaneKey(p.id, dbKey)) add(dbKey);
  add(envKeyOf(p));
  return out;
}

/** 启动自愈：清掉 DB 里明显错误的自定义 Key（等于管理员密码/过短），让系统回退到 .env 的合法 Key */
export function sanitizeStoredKeys() {
  const keys = getKeys();
  let changed = false;
  for (const [pid, val] of Object.entries(keys)) {
    if (typeof val !== 'string') { delete keys[pid]; changed = true; continue; }
    if (!isSaneKey(pid, val)) {
      console.warn(`[models] 已忽略异常的自定义 Key（${pid}，长度 ${String(val).length}），回退到服务器 .env 配置`);
      delete keys[pid]; changed = true;
    }
  }
  if (changed) {
    try { db.setSetting('llm_keys', JSON.stringify(keys)); } catch {}
  }
  return changed;
}

export function getCustom() {
  const c = parseJsonSetting('llm_custom', {});
  return {
    baseUrl: String(c.baseUrl || process.env.CUSTOM_LLM_BASE_URL || '').trim(),
    models: String(c.models || process.env.CUSTOM_LLM_MODELS || '').split(/[,\n，]/).map((s) => s.trim()).filter(Boolean),
  };
}

export function getProvider(id) {
  return PROVIDERS.find((p) => p.id === id) || null;
}

export function providerKey(p) {
  if (!p) return '';
  return keyCandidates(p)[0] || '';
}

export function providerBase(p) {
  if (!p) return '';
  if (p.id === 'custom') return getCustom().baseUrl.replace(/\/+$/, '');
  return p.baseUrl;
}

// 常见模型的中文标注（自动获取到的模型 ID 命中就显示标注，未命中直接显示 ID）
const MODEL_LABELS = {
  zhipu: {
    'glm-5.4': 'GLM-5.4（旗舰·效果最好·强制思考）',
    'glm-5-turbo': 'GLM-5-Turbo（快·推荐）',
    'glm-5.3-flash': 'GLM-5.3-Flash（低价·强制思考）',
    'glm-5.3-flashx': 'GLM-5.3-FlashX（强制思考）',
    'glm-5.3': 'GLM-5.3（旗舰·强制思考）',
    'glm-5.2': 'GLM-5.2',
    'glm-5.1': 'GLM-5.1',
    'glm-5': 'GLM-5',
    'glm-4.7': 'GLM-4.7（旗舰·强制思考）',
    'glm-4.6': 'GLM-4.6（旗舰）',
    'glm-4.5': 'GLM-4.5（均衡·推荐）',
    'glm-4.5-air': 'GLM-4.5-Air（轻量·快）',
    'glm-4.5-flash': 'GLM-4.5-Flash（快速·省钱）',
    'glm-4.5-x': 'GLM-4.5-X（高性能）',
    'glm-4-plus': 'GLM-4-Plus',
    'glm-4-flash': 'GLM-4-Flash（免费）',
    'glm-4-flash-250414': 'GLM-4-Flash-250414（免费兜底）',
  },
  ark: {
    'doubao-seed-2-2-turbo-261215': 'Doubao-Seed-2.2-turbo（最新）',
    'doubao-seed-2-1-pro-260628': 'Doubao-Seed-2.1-pro（旗舰）',
    'doubao-seed-2-1-turbo-260628': 'Doubao-Seed-2.1-turbo',
    'doubao-seed-2-1-lite-260915': 'Doubao-Seed-2.1-lite（推荐·均衡）',
    'doubao-seed-2-0-lite-260428': 'Doubao-Seed-2.0-lite',
    'doubao-seed-2-0-mini-260428': 'Doubao-Seed-2.0-mini（LTS·性价比）',
  },
  deepseek: {
    'deepseek-chat': 'DeepSeek-Chat（通用对话）',
    'deepseek-reasoner': 'DeepSeek-Reasoner（推理）',
  },
  qwen: {
    'qwen-plus': 'Qwen-Plus（均衡）',
    'qwen-max': 'Qwen-Max（旗舰）',
    'qwen-turbo': 'Qwen-Turbo（快）',
    'qwen-flash': 'Qwen-Flash（最省）',
  },
};

export function modelLabel(pid, id) {
  return MODEL_LABELS[pid]?.[id] || id;
}

export function getModelsCache() {
  return parseJsonSetting('llm_models_cache', {});
}

/** 保存某供应商自动获取到的模型列表（只存 ID，体积小） */
export function setProviderModels(pid, ids, source = 'auto') {
  try {
    const clean = [];
    const seen = new Set();
    for (const x of Array.isArray(ids) ? ids : []) {
      const s = String(x || '').trim();
      if (!s || s.length > 120 || seen.has(s)) continue;
      seen.add(s); clean.push(s);
      if (clean.length >= 300) break;
    }
    if (!clean.length || !getProvider(pid)) return false;
    const cache = getModelsCache();
    cache[pid] = { ids: clean, at: Date.now(), source };
    // 只保留已知供应商，防脏数据堆积
    for (const k of Object.keys(cache)) if (!getProvider(k)) delete cache[k];
    db.setSetting('llm_models_cache', JSON.stringify(cache));
    return true;
  } catch { return false; }
}

/** 深度思考总开关（默认关闭；只影响 AI 对话/建议，翻译始终关闭） */
export function thinkingEnabled() {
  return String(db.getSetting('llm_thinking') || '0') === '1';
}

export function providerModels(p) {
  if (!p) return [];
  if (p.id === 'custom') {
    return getCustom().models.map((id) => ({ id, label: id }));
  }
  const c = getModelsCache()[p.id];
  if (c && Array.isArray(c.ids) && c.ids.length) {
    return c.ids.map((id) => ({ id, label: modelLabel(p.id, id) }));
  }
  return p.models;
}

function mask(k) {
  if (!k) return '';
  return k.length <= 8 ? `••••${k.slice(-2)}` : `••••${k.slice(-4)}`;
}

/** 给前端用的目录（绝不含明文 Key） */
export function catalog() {
  const keys = getKeys();
  const mcache = getModelsCache();
  return PROVIDERS.map((p) => {
    const key = providerKey(p);
    const custom = p.id === 'custom' ? getCustom() : null;
    const dbRaw = keys[p.id];
    const dbInvalid = !!dbRaw && !isSaneKey(p.id, dbRaw);
    const envManaged = !dbRaw || dbInvalid;
    const cacheEntry = p.id !== 'custom' ? mcache[p.id] : null;
    return {
      id: p.id,
      name: p.name,
      baseUrl: providerBase(p),
      hasKey: !!key,
      keyHint: mask(key),
      envManaged: envManaged && !!key,
      keyWarning: dbInvalid ? '已忽略自定义 Key（格式异常或误填了后台密码），当前使用服务器 .env 中的 Key' : '',
      keyUrl: p.keyUrl || '',
      models: providerModels(p),
      modelsSource: cacheEntry?.source === 'auto' ? 'auto' : 'builtin',
      modelsFetchedAt: cacheEntry?.at || 0,
      custom: custom ? { baseUrl: custom.baseUrl, models: custom.models.join(', ') } : undefined,
    };
  });
}

/** 默认模型 spec：zhipu|<LLM_MODEL> */
export function defaultSpec(purpose) {
  if (purpose === 'translate' && process.env.LLM_TRANSLATE_MODEL) return `zhipu|${process.env.LLM_TRANSLATE_MODEL}`;
  return `zhipu|${config.llm.model || 'glm-4-flash'}`;
}

export function settingSpec(purpose) {
  const raw = purpose === 'translate' ? db.getSetting('llm_model_translate') : db.getSetting('llm_model_chat');
  const v = String(raw || '').trim();
  return v || defaultSpec(purpose);
}

/** 把 "provider|model" 解析成实际调用参数；未配置 Key 返回 null */
export function resolveSpec(spec) {
  const s = String(spec || '').trim();
  if (!s) return null;
  const i = s.indexOf('|');
  if (i < 0) return null;
  const pid = s.slice(0, i);
  const model = s.slice(i + 1).trim();
  const p = getProvider(pid);
  if (!p || !model) return null;
  const baseUrl = providerBase(p);
  const keys = keyCandidates(p);
  if (!baseUrl || !keys.length) return null;
  return { spec: `${pid}|${model}`, providerId: pid, providerName: p.name, model, baseUrl, apiKey: keys[0], apiKeys: keys };
}

/** 主模型失败时的兜底：优先用后台设置里选择的备用模型；未设置过则沿用 .env 的翻译兜底（仅翻译） */
export function fallbackSpec(purpose = 'translate') {
  const key = purpose === 'chat' ? 'llm_model_chat_fallback' : 'llm_model_translate_fallback';
  const raw = db.getSetting(key);
  let spec = '';
  if (raw !== undefined && raw !== null) {
    spec = String(raw).trim();
  } else if (purpose !== 'chat' && config.llm.fallbackModel) {
    const k = keyCandidates(getProvider('zhipu'));
    if (k.length) spec = `zhipu|${config.llm.fallbackModel}`;
  }
  if (!spec) return null;
  const r = resolveSpec(spec);
  if (!r) return null;
  return r;
}