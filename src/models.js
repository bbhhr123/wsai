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
      { id: 'glm-4.7', label: 'GLM-4.7（最新旗舰）' },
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
  const keys = getKeys();
  const k = String(keys[p.id] || '').trim();
  if (k) return k;
  if (p.id === 'zhipu') return String(process.env.LLM_API_KEY || config.llm.apiKey || '').trim();
  return String(process.env[p.envKey] || '').trim();
}

export function providerBase(p) {
  if (!p) return '';
  if (p.id === 'custom') return getCustom().baseUrl.replace(/\/+$/, '');
  return p.baseUrl;
}

export function providerModels(p) {
  if (!p) return [];
  if (p.id === 'custom') {
    return getCustom().models.map((id) => ({ id, label: id }));
  }
  return p.models;
}

function mask(k) {
  if (!k) return '';
  return k.length <= 8 ? `••••${k.slice(-2)}` : `••••${k.slice(-4)}`;
}

/** 给前端用的目录（绝不含明文 Key） */
export function catalog() {
  return PROVIDERS.map((p) => {
    const key = providerKey(p);
    const custom = p.id === 'custom' ? getCustom() : null;
    return {
      id: p.id,
      name: p.name,
      baseUrl: providerBase(p),
      hasKey: !!key,
      keyHint: mask(key),
      envManaged: p.id === 'zhipu' ? !getKeys().zhipu && !!key : !getKeys()[p.id] && !!key,
      keyUrl: p.keyUrl || '',
      models: providerModels(p),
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
  const apiKey = providerKey(p);
  if (!baseUrl || !apiKey) return null;
  return { spec: `${pid}|${model}`, providerId: pid, providerName: p.name, model, baseUrl, apiKey };
}

/** 主模型失败时的兜底：智谱备用模型（Key/地址与智谱供应商一致，后台填的 Key 也能兜底） */
export function fallbackSpec() {
  const fb = config.llm.fallbackModel;
  const p = getProvider('zhipu');
  const key = providerKey(p);
  if (!fb || !key) return null;
  return { spec: `zhipu|${fb}`, providerId: 'zhipu', providerName: p.name, model: fb, baseUrl: p.baseUrl || config.llm.baseUrl, apiKey: key };
}