// LLM 客户端：智谱 BigModel（OpenAI 兼容 /chat/completions），与 tmbot 翻译软件同源
import { config } from './config.js';

const LANG_NAMES = {
  en: 'English', es: 'Spanish', fr: 'French', ar: 'Arabic', ru: 'Russian', pt: 'Portuguese',
  de: 'German', it: 'Italian', tr: 'Turkish', id: 'Indonesian', zh: 'Simplified Chinese',
  vi: 'Vietnamese', th: 'Thai', fa: 'Persian', ur: 'Urdu', nl: 'Dutch', pl: 'Polish', ja: 'Japanese', ko: 'Korean',
};

export function langName(code) {
  return LANG_NAMES[code] || 'English';
}

function stripReasoning(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^[\s\S]*?<\/think>/i, '')
    .trim();
}

async function callOnce(model, messages, { temperature = 0.3, maxTokens = 900, jsonMode = false } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), config.llm.timeoutMs);
  try {
    const body = { model, messages, temperature, max_tokens: maxTokens };
    if (jsonMode) body.response_format = { type: 'json_object' };
    const resp = await fetch(`${config.llm.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.llm.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const msg = data?.error?.message || `HTTP ${resp.status}`;
      throw new Error(msg);
    }
    const content = data?.choices?.[0]?.message?.content || '';
    return stripReasoning(content);
  } finally {
    clearTimeout(timer);
  }
}

/** 调模型，主模型失败自动切备用模型 */
export async function chat(messages, opts = {}) {
  if (!config.llm.apiKey) throw new Error('LLM_API_KEY 未配置');
  try {
    return await callOnce(config.llm.model, messages, opts);
  } catch (e1) {
    if (!config.llm.fallbackModel || config.llm.fallbackModel === config.llm.model) throw e1;
    console.warn(`[llm] 主模型 ${config.llm.model} 失败(${e1.message})，切备用 ${config.llm.fallbackModel}`);
    return await callOnce(config.llm.fallbackModel, messages, opts);
  }
}

/** 从模型文本里抠出第一个 JSON 对象 */
export function extractJson(text) {
  let t = String(text || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(t); } catch {}
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(t.slice(start, end + 1)); } catch {}
  }
  return null;
}

/** 客户消息 → 简体中文 */
export async function translateToZh(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  if (/^[\u4e00-\u9fff\s\d\p{P}]+$/u.test(t)) return t; // 本来就是中文
  const out = await chat(
    [
      { role: 'system', content: 'You are a professional translator. Translate the user message into Simplified Chinese. Output ONLY the translation, no quotes, no explanation.' },
      { role: 'user', content: t },
    ],
    { temperature: 0.1, maxTokens: 600 }
  );
  return out.trim();
}

/** 中文/英文 → 客户语言（用于你在后台打字后自动翻译发送） */
export async function translateToLang(text, langCode) {
  const t = String(text || '').trim();
  if (!t) return '';
  const target = langName(langCode);
  if (langCode === 'zh') return t;
  // 纯英文且目标英文 → 原样
  if (langCode === 'en' && !/[\u4e00-\u9fff]/.test(t)) return t;
  const out = await chat(
    [
      { role: 'system', content: `You are a professional business translator for a bag manufacturer. Translate the message into ${target}, keeping it natural, polite and concise for WhatsApp. Output ONLY the translated message, no quotes, no explanation.` },
      { role: 'user', content: t },
    ],
    { temperature: 0.2, maxTokens: 600 }
  );
  return out.trim();
}